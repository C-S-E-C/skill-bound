/**
 * Control plane: Cloudflare Worker + Durable Object.
 *
 * The client holds exactly one credential — a session token. It never knows a
 * room id: the server owns matching, routing and rematches, so addressing a room
 * from the browser would leak internal topology and break the moment the server
 * moves a player to another room.
 *
 * The only room-ish value the client sees is the *player-facing* join code
 * (`0x` + 8 hex + 2 hex), which exists to be shared with friends.
 *
 * Business data never touches this socket. `send` / `broadcast` are forwarded to
 * the data plane (src/net/rtc.js), which uses one RTCDataChannel per peer.
 *
 * Peer ids are numbers because `pair.js` uses them as Map keys and formats them
 * into that join code.
 *
 * Contract: see cfworkers.md.
 */

export const PacketType = Object.freeze({
  DATA: 1,
  HANDSHAKE: 2,
  PING: 4,
  PONG: 5,
  RPC_REQUEST: 8,
  RPC_RESPONSE: 9,
});

export const PacketFlags = Object.freeze({
  ENCRYPTED: 1,
  LATENCY_FIRST: 2,
  EXIT_NODE: 4,
  NO_PROXY: 8,
  COMPRESSED: 16,
  NOT_SEND_TO_TUN: 64,
});

/** Override with localStorage.cfworker = "https://your-worker.example". */
const DEFAULT_BASE = "https://skillbound.api.syntropica.top";
const TOKEN_KEY = "cfToken";

function baseUrl() {
  return (localStorage.getItem("cfworker") || DEFAULT_BASE).replace(/\/+$/, "");
}

/** Structured tracing; timestamps are epoch ms so they line up with the Worker. */
function trace(name, detail) {
  try {
    console.info(`[net] ${name}`, { at: Date.now(), ...detail });
  } catch {
    /* console unavailable */
  }
}

function bytesToPacket(payload) {
  const view = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
  if (view.length === 0) return { type: 0, payload: new Uint8Array(0), encrypted: false };
  return { type: view[0], payload: view.subarray(1), encrypted: false };
}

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

/**
 * The data plane (src/net/rtc.js) registers itself here. Business data never
 * touches the room socket; see cfworkers.md.
 */
let dataPlane = null;

export function useDataPlane(plane) {
  dataPlane = plane;
  return plane;
}

/** Called by rtc.js when a DataChannel message arrives. */
export function receivePacket(from, data) {
  emit("packet", { ...bytesToPacket(data), from: Number(from), peerId: Number(from) });
}

/** Called by rtc.js when a channel opens. */
export function channelOpen(peerId) {
  emit("channel-open", { peerId: Number(peerId) });
}

const state = {
  connected: false,
  localPeerId: null,
  server: null,
  room: null,
  host: false,
  peers: new Map(),
};

let socket = null;
// sessionStorage, not localStorage: the token is a per-tab session identity.
// Sharing it across tabs makes two tabs look like the same player.
let token = sessionStorage.getItem(TOKEN_KEY) || null;
let pingTimer = null;
let connectPromise = null;
let findPromise = null;
let lastFindAt = 0;
// Set while an identity is being torn down. Any close event during this window is
// expected and must not schedule a reconnect or touch the token.
let resetting = false;
const MIN_FIND_INTERVAL_MS = 2000;

// The Worker announces a peer only once its socket is attached, but a peer can
// still drop mid-handshake. `peer_not_found` carries `to`, so hold off on that
// target for a moment instead of retrying it on every ICE candidate.
const PEER_RETRY_MS = 8000;
const PEER_RETRY_MAX = 4;
const peerRetryAt = new Map();
const peerRetryTimers = new Map();
const peerRetryCount = new Map();

function schedulePeerRetry(peerId) {
  const id = Number(peerId);
  if (!Number.isFinite(id)) return;

  const tried = (peerRetryCount.get(id) || 0) + 1;
  peerRetryCount.set(id, tried);
  if (tried > PEER_RETRY_MAX) {
    // A peer that never accepts a signal is a ghost; stop dialling it until the
    // server announces it again.
    peerRetryAt.set(id, Number.POSITIVE_INFINITY);
    return;
  }

  peerRetryAt.set(id, Date.now() + PEER_RETRY_MS);
  if (peerRetryTimers.has(id)) return;
  peerRetryTimers.set(
    id,
    setTimeout(() => {
      peerRetryTimers.delete(id);
      peerRetryAt.delete(id);
      if (state.peers.has(id) && dataPlane) void dataPlane.connect(id);
    }, PEER_RETRY_MS),
  );
}

async function request(path, { method = "GET", body } = {}) {
  const response = await fetch(baseUrl() + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  if (response.status === 204) return null;

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const code = data?.error?.code || `http_${response.status}`;
    const error = new Error(data?.error?.message || `request failed: ${code}`);
    error.code = code;
    throw error;
  }
  return data;
}

/**
 * Drop the current identity in the order the server expects: /leave (so the
 * member is removed now), then a clean close, and only then a new session.
 */
async function resetSession() {
  trace("session.reset", { peerId: state.localPeerId });
  // Raised *before* /leave: the server may close the socket (1000 "left") while
  // the request is still in flight.
  resetting = true;
  await request("/leave", { method: "POST" }).catch(() => {});
  const previous = socket;
  if (previous) {
    previous.close(1000, "session reset");
    await awaitSocketClose(previous);
  }
  socket = null;
  state.connected = false;
  state.room = null;
  state.peers = new Map();
  token = null;
  sessionStorage.removeItem(TOKEN_KEY);
}

function rememberToken(next) {
  if (!next) return;
  token = next;
  sessionStorage.setItem(TOKEN_KEY, next);
}

function applyRoom(payload) {
  if (payload.room) state.room = payload.room;
  if (Array.isArray(payload.peers)) {
    state.peers = new Map(payload.peers.map((peer) => [Number(peer.peerId), peer]));
  }
}

/**
 * The socket is addressed by token, not by room. The server resolves the token
 * to a room and forwards to that Durable Object.
 */
/** Resolves once the socket is closed (or after a timeout, to stay bounded). */
function awaitSocketClose(ws, timeoutMs = 1500) {
  if (!ws || ws.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      ws.removeEventListener("close", done);
      resolve();
    };
    ws.addEventListener("close", done);
    setTimeout(done, timeoutMs);
  });
}

let reconnectTimer = null;

/**
 * 1006 and friends: keep the token and try to resume. 401/404 means the session
 * is really gone, and only then is a fresh identity created.
 */
function scheduleReconnect(delayMs = 1200) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    if (state.connected || !token) return;
    try {
      const session = await request("/session");
      applyRoom(session);
      await openSocket();
    } catch (error) {
      const gone =
        error.code === "unauthorized" ||
        error.code === "http_401" ||
        error.code === "room_not_found" ||
        error.code === "http_404";
      if (!gone) return;
      token = null;
      sessionStorage.removeItem(TOKEN_KEY);
      await net.findPerson({ mode: "2vs2" }).catch(() => {});
    }
  }, delayMs);
}

async function openSocket() {
  // The previous socket has to be *closed* before a new one opens. Two live
  // sockets for one identity make the server replace one of them (4001) and the
  // session flaps.
  const previous = socket;
  if (previous && previous.readyState <= WebSocket.OPEN) {
    // Deliberate replacement: the close handler must not treat this 1000 as
    // "session gone" and wipe the token we just received from /findperson.
    resetting = true;
    previous.close(1000, "replaced");
    await awaitSocketClose(previous);
  }
  socket = null;

  return new Promise((resolve, reject) => {
    const url = new URL("/ws", baseUrl());
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    if (token) url.searchParams.set("token", token);

    const ws = new WebSocket(url);
    // Remember which token this socket was opened with: when /findperson
    // rotates the session, the server closes the *old* socket with 1000 and
    // that close must not wipe the token we just received.
    ws.sessionToken = token;
    socket = ws;

    ws.addEventListener("open", () => {
      state.connected = true;
      state.server = url.host;
      resetting = false;
      setPingInterval();
      emit("connected", { server: url.host });
    });

    ws.addEventListener("message", (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      handleServerMessage(message, { resolve, reject });
    });

    ws.addEventListener("close", (event) => {
      // A newer socket may already own the session (reconnect, rejoin). Resetting
      // here unconditionally would null out the *new* socket, stop the heartbeat
      // and make every later write() silently fail.
      if (socket !== ws) return;
      state.connected = false;
      clearInterval(pingTimer);
      pingTimer = null;
      socket = null;
      trace("ws.close", { peerId: state.localPeerId, code: event.code, wasClean: event.wasClean });
      emit("disconnected", { code: event.code, wasClean: event.wasClean });

      // Deliberate teardown: the caller decides what happens next. Reconnecting
      // here is what used to create a second identity on every reset.
      if (resetting) return;

      if (event.code === 4001) {
        // Replaced by another connection of the same peer. Reconnecting here
        // would make the two sockets kick each other forever.
        emit("error", Object.assign(new Error("socket replaced by another connection"), { code: "replaced" }));
        return;
      }

      if (event.code === 1000 || event.code === 1001) {
        // A stale socket (opened with an older token) closing after the session
        // was rotated must not clear the newer token.
        if (ws.sessionToken && ws.sessionToken !== token) return;
        // Deliberate close: this token must not be reused.
        token = null;
        sessionStorage.removeItem(TOKEN_KEY);
        return;
      }

      scheduleReconnect();
    });

    ws.addEventListener("error", () => {
      emit("error", new Error("room socket failed"));
      reject(new Error("room socket failed"));
    });
  });
}

function handleServerMessage(message, pending = {}) {
  switch (message.type) {
    case "hello":
      trace("ws.attach", {
        peerId: Number(message.peerId),
        peers: (message.peers || []).length,
        roomCode: message.room?.code,
      });
      state.localPeerId = Number(message.peerId);
      state.host = Boolean(message.host);
      applyRoom(message);
      emit("state", { connected: true, localPeerId: state.localPeerId });
      emit("room", {
        room: state.room,
        you: { peerId: state.localPeerId },
        peers: [...state.peers.values()],
      });
      emit("peer-observed", [...state.peers.keys()]);
      for (const peerId of state.peers.keys()) {
        if (dataPlane) void dataPlane.connect(peerId);
      }
      if (pending.resolve) pending.resolve();
      break;

    case "peer-join":
      peerRetryCount.delete(Number(message.peer.peerId));
      peerRetryAt.delete(Number(message.peer.peerId));
      state.peers.set(Number(message.peer.peerId), message.peer);
      emit("peer-join", message);
      emit("peer-observed", [...state.peers.keys()]);
      if (dataPlane) void dataPlane.connect(Number(message.peer.peerId));
      break;

    case "peer-leave": {
      const id = Number(message.peerId);
      state.peers.delete(id);
      peerRetryCount.delete(id);
      peerRetryAt.delete(id);
      const timer = peerRetryTimers.get(id);
      if (timer) {
        clearTimeout(timer);
        peerRetryTimers.delete(id);
      }
      // Tear the connection down: a stale RTCPeerConnection would keep ICE alive
      // and the retry bookkeeping would stay poisoned for the next join.
      if (dataPlane) dataPlane.close(id);
      emit("peer-leave", message);
      break;
    }

    case "peer-update":
      state.peers.set(Number(message.peer.peerId), message.peer);
      emit("peer-update", message);
      break;

    case "room":
      state.room = message.room;
      emit("room", message);
      break;

    case "signal":
      emit("signal", message);
      break;

    case "error": {
      const error = Object.assign(new Error(message.message || message.code), {
        code: message.code,
        peerId: message.to === undefined ? undefined : Number(message.to),
      });
      if (message.code === "peer_not_found" && error.peerId !== undefined) {
        schedulePeerRetry(error.peerId);
      }
      emit("error", error);
      break;
    }

    case "pong":
      break;

    default:
      emit("state", message);
  }
}

function write(message) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(message));
  return true;
}

export const net = {
  PacketType,
  PacketFlags,

  /**
   * Resume the session after a page navigation, or start one if there is none.
   * `pair.js` calls this when it needs a room to talk in.
   */
  /**
   * @param {{ allowCreate?: boolean }} options
   *   allowCreate=false (default) only resumes an existing session. Creating a
   *   room is a product decision, not a side effect of opening a page.
   */
  async connect({ allowCreate = false } = {}) {
    if (state.connected) return;
    // Two callers racing here would each run /findperson and the player would end
    // up in the room twice: the first identity lingers as a ghost nobody can dial.
    if (connectPromise) return connectPromise;

    connectPromise = (async () => {
      if (!token) {
        if (!allowCreate) return;
        // Pairing only: the room server never learns the map or the player name.
        await net.findPerson({ mode: "2vs2" });
        return;
      }

      let session = null;
      let status = 200;
      try {
        session = await request("/session");
      } catch (error) {
        if (error.code === "unauthorized" || error.code === "http_401") status = 401;
        else if (error.code === "room_not_found" || error.code === "http_404") status = 404;
        // Anything else is a network problem: keep the token and surface it
        // instead of silently forking into a second identity.
        else throw error;
      }

      if (status === 200) {
        applyRoom(session);
        await openSocket();
        return;
      }

      trace("session.miss", { status, peerId: state.localPeerId });
      await resetSession();
      // Same rule as the no-token branch: only create when we were asked to.
      if (allowCreate) await net.findPerson({ mode: "2vs2" });
    })()
      .catch((error) => {
        resetting = false;
        throw error;
      })
      .finally(() => {
        connectPromise = null;
      });

    return connectPromise;
  },

  async disconnect() {
    if (socket) socket.close(1000, "disconnect");
    socket = null;
    state.connected = false;
    state.room = null;
    state.peers = new Map();
  },

  /**
   * Find a room with a free slot, or create one.
   *
   * The room server only pairs peers: it receives the mode (and optionally a
   * capacity), never the map, team mode or player name. Those are game data and
   * travel over the pairing packets once the DataChannel is open.
   *
   * Single-flight and rate limited: each call creates a *new* identity, so two
   * calls in quick succession put the same player in the room twice and the first
   * one becomes a ghost nobody can dial.
   */
  async findPerson({ mode, capacity, create } = {}) {
    if (findPromise) return findPromise;

    findPromise = (async () => {
      const wait = Math.max(0, MIN_FIND_INTERVAL_MS - (Date.now() - lastFindAt));
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
      lastFindAt = Date.now();

      trace("findperson.start", { hasToken: Boolean(token), mode });

      const startedAt = Date.now();
      let result;
      try {
        result = await request("/findperson", {
          method: "POST",
          body: { mode, capacity, create },
        });
      } catch (error) {
        const tokenExpired =
          error.code === "unauthorized" || error.code === "http_401";
        if (!tokenExpired) throw error;
        // A remembered token can be stale (old room released, server rotated).
        // Drop it and retry anonymously instead of failing NEW ROOM / matching.
        token = null;
        sessionStorage.removeItem(TOKEN_KEY);
        result = await request("/findperson", {
          method: "POST",
          body: { mode, capacity, create },
        });
      }
      trace("findperson.result", {
        durationMs: Date.now() - startedAt,
        peerId: result.you?.peerId,
        roomCode: result.room?.code,
        peerCount: (result.peers || []).length,
      });
      rememberToken(result.token);
      state.localPeerId = Number(result.you?.peerId ?? 0);
      applyRoom({ room: result.room, peers: result.peers || [] });
      await openSocket();
      await new Promise((resolve) => {
        if (state.connected && state.localPeerId) return resolve();
        const stop = on("room", () => {
          stop();
          resolve();
        });
        setTimeout(() => {
          stop();
          resolve();
        }, 2000);
      });
      return result;
    })().finally(() => {
      findPromise = null;
    });

    return findPromise;
  },

  /**
   * Join by the player-facing code (`0x...`), not by an internal room id.
   *
   * The room mapping can take a moment to become visible, so a 404 is retried a
   * few times. It is never retried by creating a new room — that would silently
   * drop the guest into a room of their own, which looks exactly like "connected
   * but no peers".
   */
  async join(code, { retryDelays = [1500, 2500, 3500] } = {}) {
    // The room server only needs the code; the player name travels over the
    // pairing packets after the DataChannel opens.
    const payload = { code: String(code).trim().toUpperCase() };
    let attempt = 0;

    for (;;) {
      try {
        trace("join.start", { code: payload.code });
        const result = await request("/join", { method: "POST", body: payload });
        trace("join.result", { peerId: result.you?.peerId, name: result.you?.name });
        rememberToken(result.token);
        state.localPeerId = Number(result.you?.peerId ?? 0);
        applyRoom({ room: result.room, peers: result.peers || [] });
        await openSocket();
        return result;
      } catch (error) {
        const retriable = error.code === "room_not_found" || error.code === "http_404";
        if (!retriable || attempt >= retryDelays.length) throw error;
        await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
        attempt += 1;
      }
    }
  },

  /**
   * Leave the room and forget its token, so the next /findperson really creates
   * a new room instead of resuming this one.
   */
  async leave() {
    await resetSession();
  },

  /** Session snapshot, used to resume after a reload. */
  async session() {
    return request("/session");
  },

  async getIce() {
    return request("/ice").catch(() => ({
      iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }],
    }));
  },

  /** Compatibility: the pairing page only needs the ids it can talk to. */
  async scanPeerIds() {
    return [...state.peers.keys()];
  },

  async ping() {
    return true;
  },

  currentServer() {
    return state.server;
  },

  status() {
    return {
      host: Boolean(state.host),
      connected: state.connected,
      localPeerId: state.localPeerId,
      server: state.server,
      room: state.room,
      peerCount: state.peers.size,
    };
  },

  listPeers() {
    return [...state.peers.values()];
  },

  /** Business data: DataChannel only. First byte is the PacketType. */
  send(bytes, peerId) {
    return dataPlane ? dataPlane.send(bytes, Number(peerId)) : false;
  },

  broadcast(bytes) {
    return dataPlane ? dataPlane.broadcast(bytes) : 0;
  },

  /** WebRTC signalling, used by src/net/rtc.js. */
  signal(to, data) {
    const id = Number(to);
    const until = peerRetryAt.get(id);
    if (until !== undefined && Date.now() < until) return false;
    return write({ type: "signal", to: id, data });
  },

  ready(ready) {
    return write({ type: "ready", ready: Boolean(ready) });
  },

  on,
  off,
};

// Browsers throttle timers in hidden tabs (often to once a minute), which can
// exceed the server's 60s heartbeat deadline. Top the heartbeat up on return and
// resume the session if it was already dropped.
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (socket && socket.readyState === WebSocket.OPEN) {
      write({ type: "ping" });
      return;
    }
    if (!resetting && token) scheduleReconnect(0);
  });
}

export function setPingInterval(ms = 25000) {
  clearInterval(pingTimer);
  pingTimer = setInterval(() => write({ type: "ping" }), ms);
}

// `public/js/runtime.js` forwards globals into the iframe, and the page scripts
// read them by bare name, so they have to live on `window`.
window.net = net;
