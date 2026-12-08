/**
 * Data plane: one RTCDataChannel per opponent, signalled through the Worker.
 *
 * Shape: `connect` / `send` / `broadcast` / `latency` / `status` / `on`.
 *
 * Glare is avoided by role: the endpoint with the smaller peer id creates the
 * offer, the other one answers. Signalling messages ride the room WebSocket
 * (`net.signal`), which the Durable Object relays verbatim.
 *
 * ## Wire format
 *
 * Every message is wrapped by src/net/codec.js: a frame-type byte, then the
 * payload. Large application payloads are gzipped there; the latency probes
 * below are separate frame types and never touch JSON, so a probe costs 13
 * bytes and does not queue behind a compressed snapshot.
 *
 * ## Latency
 *
 * Each peer is probed once per second (plus one probe as soon as the channel
 * opens). The probe carries the sender's own `Date.now()` UTC timestamp; the
 * peer echoes the frame verbatim, so the sender computes
 *
 *     rtt = Date.now() - at      (one clock only: no clock-skew error)
 *     latency = rtt / 2          (one-way estimate)
 *
 * and keeps an EWMA plus jitter and loss. Results are exposed through
 * `rtc.latency(peerId)` / `rtc.latencies()` and the `latency` event.
 */
import { channelOpen, net, receivePacket, useDataPlane } from "./index.js";
import {
  FrameType,
  decodeFrame,
  encodeFrame,
  encodePing,
  encodePong,
  peekFrameType,
  readProbeFrame,
} from "./codec.js";

const listeners = new Map();

function on(name, listener) {
  if (typeof listener !== "function") throw new TypeError("listener must be a function.");
  if (!listeners.has(name)) listeners.set(name, new Set());
  listeners.get(name).add(listener);
  return () => off(name, listener);
}

function off(name, listener) {
  const set = listeners.get(name);
  if (set) set.delete(listener);
}

function emit(name, detail) {
  const set = listeners.get(name);
  if (!set) return;
  for (const listener of [...set]) {
    try {
      listener(detail);
    } catch (error) {
      // A failing listener is a bug in that listener, not a transport failure.
      // Routing it through `error` made UI exceptions look like network errors.
      console.error(`[transport] "${name}" listener failed:`, error);
    }
  }
}

/** peerId -> { pc, channel, pending, sendChain, decodeChain, latency } */
const peers = new Map();

// TURN credentials expire (the Worker advertises ~1h). Refreshing well before
// that avoids handing RTCPeerConnection a dead credential.
const ICE_TTL_MS = 50 * 60 * 1000;
let iceFetchedAt = 0;

/** Packets written before the channel opened, flushed on `open`. */
const queues = new Map();

function enqueue(peerId, data) {
  const queue = queues.get(peerId) || [];
  if (queue.length >= 64) queue.shift();
  queue.push(data);
  queues.set(peerId, queue);
}

function flushQueue(peerId) {
  const queue = queues.get(peerId);
  if (!queue || queue.length === 0) return;
  queues.delete(peerId);
  for (const item of queue) sendData(peerId, item);
}

let iceServers = null;

async function ensureIce() {
  const stale = !iceFetchedAt || Date.now() - iceFetchedAt > ICE_TTL_MS;
  if (iceServers && !stale) return iceServers;

  const config = await net.getIce();
  // Use the whole array: entry 0 is STUN, the TURN entry carries the credential
  // and is what makes symmetric-NAT peers connect at all.
  iceServers = config?.iceServers?.length
    ? config.iceServers
    : [{ urls: "stun:stun.cloudflare.com:3478" }];
  iceFetchedAt = Date.now();
  return iceServers;
}

/** `localStorage.forceRelay = "1"` proves relay candidates are being gathered. */
function relayPolicy() {
  return localStorage.getItem("forceRelay") === "1" ? "relay" : "all";
}

const LATENCY_INTERVAL_MS = 1000;
/** After this many unanswered probes, say so once instead of staying silent. */
const STALE_AFTER_PROBES = 5;
/** EWMAs converge in a few samples instead of a few seconds. */
const LATENCY_EWMA_ALPHA = 0.35;
/** A rollover keeps the loss percentage about the last half minute. */
const LATENCY_LOSS_WINDOW = 30;

function createLatencyState() {
  return {
    peerId: 0,
    rttMs: 0,
    latencyMs: 0,
    jitterMs: 0,
    worstRttMs: 0,
    bestRttMs: 0,
    samples: 0,
    sent: 0,
    received: 0,
    windowSent: 0,
    windowReceived: 0,
    lossPct: 0,
    lastRttMs: 0,
    lastAt: 0,
    staleWarned: false,
    timer: null,
  };
}

function latencySnapshot(state) {
  if (!state) return null;
  return {
    peerId: state.peerId,
    rttMs: state.rttMs,
    latencyMs: state.latencyMs,
    jitterMs: state.jitterMs,
    worstRttMs: state.worstRttMs,
    bestRttMs: state.bestRttMs,
    lossPct: state.lossPct,
    samples: state.samples,
    sent: state.sent,
    received: state.received,
    // "I keep probing and this peer never answers": almost always a client
    // still running the previous build, which drops frames it does not know.
    stale: state.samples === 0 && state.sent >= STALE_AFTER_PROBES,
    lastAt: state.lastAt,
  };
}

function probe(peerId) {
  const entry = peers.get(peerId);
  if (!entry?.channel || entry.channel.readyState !== "open") return false;
  const state = entry.latency;
  const at = Date.now();
  const seq = (state.sent + 1) >>> 0;
  try {
    // Written straight to the channel: a probe must never wait behind the
    // compressed-send chain, or it would measure our own queueing delay.
    entry.channel.send(encodePing(at, seq));
  } catch {
    return false;
  }
  // Counted only once the probe is really on the wire, or the loss figure
  // would blame the network for a local send failure.
  state.sent += 1;
  state.windowSent += 1;
  if (!state.staleWarned && state.samples === 0 && state.sent >= STALE_AFTER_PROBES) {
    state.staleWarned = true;
    console.warn(
      `[rtc] peer ${peerId} has not answered ${state.sent} latency probes; ` +
      "it is probably still running an older build.",
    );
    emit("latency", latencySnapshot(state));
  }
  return true;
}

function startLatencyProbe(peerId) {
  const state = peers.get(peerId)?.latency;
  if (!state || state.timer) return;
  probe(peerId);
  state.timer = setInterval(() => probe(peerId), LATENCY_INTERVAL_MS);
}

function stopLatencyProbe(peerId) {
  const entry = peers.get(peerId);
  const state = entry?.latency;
  if (!state?.timer) return;
  clearInterval(state.timer);
  state.timer = null;
}

function receiveProbe(peerId, raw) {
  const entry = peers.get(peerId);
  if (!entry) return;
  const probeFrame = readProbeFrame(raw);
  if (!probeFrame) return;

  if (probeFrame.type === FrameType.PING) {
    // Echo the exact payload: the sender needs its own timestamp, untouched.
    if (entry.channel?.readyState === "open") {
      entry.channel.send(encodePong(probeFrame.at, probeFrame.seq));
    }
    return;
  }

  if (probeFrame.type !== FrameType.PONG) return;

  const now = Date.now();
  const rtt = now - probeFrame.at;
  // A negative or absurd RTT means a broken/forged frame; ignore it rather
  // than poisoning the average.
  if (!Number.isFinite(rtt) || rtt < 0 || rtt > 60000) return;

  const state = entry.latency;
  const previousRtt = state.lastRttMs;
  state.lastAt = now;
  state.samples += 1;
  state.received += 1;
  state.windowReceived += 1;
  state.staleWarned = false;
  state.rttMs = state.samples === 1
    ? rtt
    : state.rttMs + (rtt - state.rttMs) * LATENCY_EWMA_ALPHA;
  state.latencyMs = state.rttMs / 2;
  // RFC 3550 style interarrival jitter: the smoothed mean deviation between
  // consecutive round trips, which is what interpolation delay must absorb.
  const delta = previousRtt ? Math.abs(rtt - previousRtt) : 0;
  state.jitterMs += (delta - state.jitterMs) / 16;
  state.bestRttMs = state.samples <= 1 ? rtt : Math.min(state.bestRttMs, rtt);
  state.worstRttMs = Math.max(state.worstRttMs, rtt);
  state.lastRttMs = rtt;

  if (state.windowSent >= LATENCY_LOSS_WINDOW) {
    state.lossPct = Math.round(
      (1 - state.windowReceived / state.windowSent) * 100,
    );
    state.windowSent = 0;
    state.windowReceived = 0;
  }

  emit("latency", latencySnapshot(state));
}

/** Hand a decoded application frame to the layers above. */
function dispatch(peerId, frame) {
  if (!frame) return;
  if (frame.kind === "json") {
    emit("message", {
      peerId,
      data: frame.data,
      payload: frame.data,
      bytes: frame.data,
      compressed: frame.compressed,
    });
    return;
  }
  if (frame.kind !== "binary") return;
  emit("message", {
    peerId,
    data: frame.data,
    payload: frame.data,
    bytes: frame.data,
    compressed: frame.compressed,
  });
  if (frame.packet) receivePacket(peerId, frame.data);
}

/**
 * Decode order is arrival order. That matters because decompression is async:
 * without the chain a small position frame could overtake the match snapshot
 * that was sent before it.
 */
function handleChannelMessage(peerId, raw) {
  const entry = peers.get(peerId);
  if (!entry) return;

  // Probes are handled synchronously so the measured RTT excludes any decode
  // backlog on this side.
  const type = peekFrameType(raw);
  if (type === FrameType.PING || type === FrameType.PONG) {
    receiveProbe(peerId, raw);
    return;
  }

  entry.decodeChain = entry.decodeChain
    .then(() => decodeFrame(raw))
    .then((frame) => dispatch(peerId, frame))
    .catch((error) => {
      emit("error", Object.assign(error, { peerId }));
    });
}

function writeFrame(entry, frame) {
  const channel = entry?.channel;
  if (!channel || channel.readyState !== "open") return false;
  try {
    channel.send(frame);
    return true;
  } catch (error) {
    emit("error", Object.assign(error, { peerId: entry.latency.peerId }));
    return false;
  }
}

/**
 * Queue one already-encoded frame for a peer.
 *
 * The uncompressed path is synchronous — a position frame reaches the socket in
 * the same call. Only payloads big enough to be gzipped become asynchronous,
 * and those are chained per peer so they keep their relative order.
 */
function sendEncoded(peerId, frame) {
  const entry = peers.get(peerId);
  if (!entry?.channel || entry.channel.readyState !== "open") return false;

  if (!entry.sendChain && !(frame instanceof Promise)) {
    return writeFrame(entry, frame);
  }

  const run = async () => {
    const bytes = frame instanceof Promise ? await frame : frame;
    writeFrame(entry, bytes);
  };
  const previous = entry.sendChain;
  const next = (previous ? previous.then(run, run) : run())
    .catch(() => {})
    .finally(() => {
      if (entry.sendChain === next) entry.sendChain = null;
    });
  entry.sendChain = next;
  return true;
}

/**
 * Encode and send one payload to one peer.
 *
 * A closed channel keeps the payload queued (bounded) so the handshake bytes
 * written before `open` still arrive.
 */
function sendData(peerId, data) {
  const entry = peers.get(peerId);
  if (!entry?.channel || entry.channel.readyState !== "open") {
    enqueue(peerId, data);
    return false;
  }

  let frame;
  try {
    frame = encodeFrame(data);
  } catch {
    return false;
  }
  return sendEncoded(peerId, frame);
}

function attachChannel(peerId, channel) {
  const entry = peers.get(peerId);
  if (!entry) return;
  entry.channel = channel;

  channel.binaryType = "arraybuffer";

  channel.addEventListener("open", () => {
    entry.latency.peerId = peerId;
    emit("open", { peerId, channel });
    channelOpen(peerId);
    startLatencyProbe(peerId);
    flushQueue(peerId);
  });
  channel.addEventListener("close", () => {
    stopLatencyProbe(peerId);
    emit("close", { peerId });
  });
  channel.addEventListener("error", (event) => {
    // RTCErrorEvent carries the actual reason; without it the log only shows a
    // stack, because Firefox's Error.stack does not include the message.
    const reason = event?.error?.message || event?.error?.name || "unknown";
    emit("error", Object.assign(new Error(`data channel error: ${reason}`), {
      peerId,
      code: "channel_error",
    }));
  });
  channel.addEventListener("message", (event) => {
    handleChannelMessage(peerId, event.data);
  });
}

async function createPeer(peerId, initiator) {
  if (peers.has(peerId)) return peers.get(peerId);

  const pc = new RTCPeerConnection({
    iceServers: await ensureIce(),
    iceTransportPolicy: relayPolicy(),
  });
  const entry = {
    pc,
    channel: null,
    initiator,
    sendChain: null,
    decodeChain: Promise.resolve(),
    latency: createLatencyState(),
  };
  entry.latency.peerId = peerId;
  peers.set(peerId, entry);

  pc.addEventListener("icecandidate", (event) => {
    if (event.candidate) net.signal(peerId, { candidate: event.candidate.toJSON() });
  });

  // ICE tells us WHY a connection never opens: `checking` forever means the
  // NAT punch failed (needs TURN), `failed` means it gave up, `connected` means
  // the problem is above ICE (DTLS/SCTP).
  pc.addEventListener("iceconnectionstatechange", () => {
    emit("ice", {
      peerId,
      ice: pc.iceConnectionState,
      connection: pc.connectionState,
      gathering: pc.iceGatheringState,
    });
    if (pc.iceConnectionState === "failed") {
      emit("error", Object.assign(new Error("ICE failed: no route between peers (TURN required?)"), { peerId }));
    }
  });

  pc.addEventListener("connectionstatechange", () => {
    emit("state", { peerId, connection: pc.connectionState });
    if (pc.connectionState === "failed" || pc.connectionState === "closed") {
      // Only clear the entry if it is still this connection; a retry may have
      // replaced it already.
      if (peers.get(peerId)?.pc === pc) {
        // Without this the one-second probe interval outlives the connection.
        stopLatencyProbe(peerId);
        peers.delete(peerId);
      }
      emit("close", { peerId, reason: pc.connectionState });
    }
  });

  if (initiator) {
    const channel = pc.createDataChannel("battle", { ordered: false, maxRetransmits: 0 });
    attachChannel(peerId, channel);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    net.signal(peerId, { sdp: pc.localDescription });
  } else {
    pc.addEventListener("datachannel", (event) => attachChannel(peerId, event.channel));
  }

  return entry;
}

async function handleSignal({ from, data }) {
  const peerId = Number(from);
  if (!data) return;

  let entry = peers.get(peerId);

  if (data.sdp) {
    // The offer arrives for the non-initiator; the answer for the initiator.
    if (data.sdp.type === "offer") {
      if (!entry) entry = await createPeer(peerId, false);
      await entry.pc.setRemoteDescription(data.sdp);
      const answer = await entry.pc.createAnswer();
      await entry.pc.setLocalDescription(answer);
      net.signal(peerId, { sdp: entry.pc.localDescription });
      return;
    }
    if (entry) await entry.pc.setRemoteDescription(data.sdp);
    return;
  }

  if (data.candidate && entry) {
    try {
      await entry.pc.addIceCandidate(data.candidate);
    } catch (error) {
      emit("error", Object.assign(error, { peerId }));
    }
  }
}

net.on("signal", (message) => {
  void handleSignal(message);
});

export const rtc = {
  /** Open a data channel to `peerId`. Idempotent. */
  async connect(peerId) {
    const id = Number(peerId);
    if (!Number.isFinite(id) || id === 0) throw new Error("peerId must be a number.");
    if (Number(net.status().localPeerId) === id) return;

    const existing = peers.get(id);
    if (existing) {
      if (existing.channel?.readyState === "open") return;
      // hello.peers / peer-join / peer-update can all arrive for the same peer in
      // one tick. Share the in-flight attempt instead of rebuilding the connection.
      if (existing.pending) return existing.pending;
      stopLatencyProbe(id);
      try {
        existing.pc.close();
      } catch {
        /* already closed */
      }
      peers.delete(id);
    }

    const initiator = Number(net.status().localPeerId) < id;
    const entry = await createPeer(id, initiator);

    entry.pending = new Promise((resolve) => {
      if (entry.channel?.readyState === "open") return resolve();
      const stop = on("open", (event) => {
        if (Number(event.peerId) !== id) return;
        stop();
        resolve();
      });
      setTimeout(() => {
        stop();
        resolve();
      }, 10000);
    });

    await entry.pending;
    entry.pending = null;
  },

  /** Drop a peer's channel and connection (peer left, or we are resetting). */
  close(peerId) {
    const id = Number(peerId);
    const entry = peers.get(id);
    if (!entry) return;
    // Stop the timer while the entry is still reachable: stopLatencyProbe()
    // looks the peer up again.
    stopLatencyProbe(id);
    peers.delete(id);
    queues.delete(id);
    try {
      entry.channel?.close();
    } catch {
      /* already closed */
    }
    try {
      entry.pc.close();
    } catch {
      /* already closed */
    }
    emit("close", { peerId: id, reason: "peer-left" });
  },

  /** Latest latency snapshot for one peer, or null when it was never probed. */
  latency(peerId) {
    return latencySnapshot(peers.get(Number(peerId))?.latency);
  },

  /**
   * peerId -> latency snapshot, for HUDs and the debug panel. Peers that were
   * probed but never answered are included with `stale: true`, so a mixed
   * deployment shows up as "?" instead of silently disappearing.
   */
  latencies() {
    const out = [];
    for (const entry of peers.values()) {
      if (!entry.latency?.sent) continue;
      out.push(latencySnapshot(entry.latency));
    }
    return out;
  },

  /** Probe now instead of waiting for the next interval. */
  probe(peerId) {
    return probe(Number(peerId));
  },

  status() {
    const openPeerIds = [];
    for (const [peerId, entry] of peers) {
      if (entry.channel?.readyState === "open") openPeerIds.push(peerId);
    }
    return { openPeerIds, latencies: rtc.latencies() };
  },

  send(data, peerId) {
    return sendData(Number(peerId), data);
  },

  broadcast(data) {
    // Encode once, not once per peer: a gzipped 1KB snapshot used to be
    // compressed seven times for a seven-peer mesh.
    let frame;
    try {
      frame = encodeFrame(data);
    } catch {
      return 0;
    }
    let sent = 0;
    for (const [peerId, entry] of peers) {
      if (entry.channel?.readyState !== "open") continue;
      sendEncoded(peerId, frame);
      sent += 1;
    }
    return sent;
  },

  on,
  off,
};

window.rtc = rtc;

// Hand the data plane to the control plane: `net.send()` writes to a channel.
useDataPlane(rtc);
