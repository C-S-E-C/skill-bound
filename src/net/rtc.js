/**
 * Data plane: one RTCDataChannel per opponent, signalled through the Worker.
 *
 * Shape: `connect` / `send` / `broadcast` / `status` / `on`.
 *
 * Glare is avoided by role: the endpoint with the smaller peer id creates the
 * offer, the other one answers. Signalling messages ride the room WebSocket
 * (`net.signal`), which the Durable Object relays verbatim.
 */
import { channelOpen, net, receivePacket, useDataPlane } from "./index.js";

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

/** peerId -> { pc, channel, pending } */
const peers = new Map();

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
  const entry = peers.get(peerId);
  if (entry?.channel?.readyState !== "open") return;
  for (const item of queue) entry.channel.send(item);
}
let iceServers = null;

async function ensureIce() {
  if (iceServers) return iceServers;
  const config = await net.getIce();
  iceServers = config?.iceServers?.length
    ? config.iceServers
    : [{ urls: "stun:stun.cloudflare.com:3478" }];
  return iceServers;
}

function attachChannel(peerId, channel) {
  const entry = peers.get(peerId);
  if (!entry) return;
  entry.channel = channel;

  channel.binaryType = "arraybuffer";

  channel.addEventListener("open", () => {
    emit("open", { peerId, channel });
    channelOpen(peerId);
    flushQueue(peerId);
  });
  channel.addEventListener("close", () => emit("close", { peerId }));
  channel.addEventListener("error", () => emit("error", Object.assign(new Error("data channel error"), { peerId })));
  channel.addEventListener("message", (event) => {
    // battle.js reads `payload`, `data` or `bytes` defensively; give it all three.
    emit("message", { peerId, payload: event.data, data: event.data, bytes: event.data });
    receivePacket(peerId, event.data);
  });
}

async function createPeer(peerId, initiator) {
  if (peers.has(peerId)) return peers.get(peerId);

  const pc = new RTCPeerConnection({ iceServers: await ensureIce() });
  const entry = { pc, channel: null, initiator };
  peers.set(peerId, entry);

  pc.addEventListener("icecandidate", (event) => {
    if (event.candidate) net.signal(peerId, { candidate: event.candidate.toJSON() });
  });

  pc.addEventListener("connectionstatechange", () => {
    if (pc.connectionState === "failed" || pc.connectionState === "closed") {
      peers.delete(peerId);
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
    if (peers.has(id)) return;
    if (net.status().localPeerId === id) return;

    const initiator = Number(net.status().localPeerId) < id;
    await createPeer(id, initiator);

    // Wait until the channel actually opens (or 10s).
    await new Promise((resolve) => {
      const entry = peers.get(id);
      if (entry?.channel?.readyState === "open") return resolve();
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
  },

  status() {
    const openPeerIds = [];
    for (const [peerId, entry] of peers) {
      if (entry.channel?.readyState === "open") openPeerIds.push(peerId);
    }
    return { openPeerIds };
  },

  send(data, peerId) {
    const id = Number(peerId);
    const entry = peers.get(id);
    if (entry?.channel?.readyState === "open") {
      entry.channel.send(data);
      return true;
    }
    enqueue(id, data);
    return false;
  },

  broadcast(data) {
    let sent = 0;
    for (const entry of peers.values()) {
      if (entry.channel?.readyState === "open") {
        entry.channel.send(data);
        sent += 1;
      }
    }
    return sent;
  },

  on,
  off,
};

window.rtc = rtc;

// Hand the data plane to the control plane: `net.send()` writes to a channel.
useDataPlane(rtc);
