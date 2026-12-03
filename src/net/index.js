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
  peers: new Map(),
};

let socket = null;
// sessionStorage, not localStorage: the token is a per-tab session identity.
// Sharing it across tabs makes two tabs look like the same player.
let token = sessionStorage.getItem(TOKEN_KEY) || null;
let pingTimer = null;

// The Worker announces a peer only once its socket is attached, but a peer can
// still drop mid-handshake. `peer_not_found` carries `to`, so hold off on that
// target for a moment instead of retrying it on every ICE candidate.
const PEER_RETRY_MS = 8000;
const peerRetryAt = new Map();
const peerRetryTimers = new Map();

function schedulePeerRetry(peerId) {
  const id = Number(peerId);
  if (!Number.isFinite(id)) return;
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
function openSocket() {
  return new Promise((resolve, reject) => {
    const url = new URL("/ws", baseUrl());
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    if (token) url.searchParams.set("token", token);

    // Never leave the previous socket open: two live sockets to the same room
    // make the server kick one and the session flaps.
    if (socket && socket.readyState <= WebSocket.OPEN) socket.close();

    const ws = new WebSocket(url);
    socket = ws;

    ws.addEventListener("open", () => {
      state.connected = true;
      state.server = url.host;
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

    ws.addEventListener("close", () => {
      // A newer socket may already own the session (reconnect, rejoin). Resetting
      // here unconditionally would null out the *new* socket, stop the heartbeat
      // and make every later write() silently fail.
      if (socket !== ws) return;
      state.connected = false;
      clearInterval(pingTimer);
      pingTimer = null;
      socket = null;
      emit("disconnected", {});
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
      state.localPeerId = Number(message.peerId);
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
      state.peers.set(Number(message.peer.peerId), message.peer);
      emit("peer-join", message);
      emit("peer-observed", [...state.peers.keys()]);
      if (dataPlane) void dataPlane.connect(Number(message.peer.peerId));
      break;

    case "peer-leave":
      state.peers.delete(Number(message.peerId));
      emit("peer-leave", message);
      break;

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
  async connect() {
    if (state.connected) return;

    if (!token) {
      await net.findPerson({
        mode: "2vs2",
        teamMode: "random",
        battlefield: localStorage.getItem("lastBattlefield") || "air.map",
        name: localStorage.getItem("username") || "Player",
      });
      return;
    }

    const session = await request("/session").catch(() => null);
    if (!session) {
      // Token expired or the room is gone: fall back to a fresh match.
      token = null;
      sessionStorage.removeItem(TOKEN_KEY);
      await net.findPerson({ mode: "2vs2" });
      return;
    }
    applyRoom(session);
    await openSocket();
  },

  async disconnect() {
    if (socket) socket.close();
    socket = null;
    state.connected = false;
    state.room = null;
    state.peers = new Map();
  },

  /** Find a room with a free slot, or create one. */
  async findPerson({ mode, teamMode = "random", battlefield = "air.map", name, capacity } = {}) {
    const result = await request("/findperson", {
      method: "POST",
      body: { mode, teamMode, battlefield, name, capacity },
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
    const payload = { code: String(code).trim().toUpperCase() };
    let attempt = 0;

    for (;;) {
      try {
        const result = await request("/join", { method: "POST", body: payload });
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

  async leave() {
    await request("/leave", { method: "POST" }).catch(() => {});
    await net.disconnect();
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

export function setPingInterval(ms = 25000) {
  clearInterval(pingTimer);
  pingTimer = setInterval(() => write({ type: "ping" }), ms);
}

// `public/js/runtime.js` forwards globals into the iframe, and the page scripts
// read them by bare name, so they have to live on `window`.
window.net = net;
