/**
 * Control plane: Cloudflare Worker + Durable Object.
 *
 * One WebSocket per room carries membership, WebRTC signalling and the pairing
 * packets that used to go through EasyTier. Peer ids are numbers assigned by the
 * Worker because `pair.js` uses them as Map keys and formats them into the room
 * code (`0x` + 8 hex + 2 hex).
 *
 * The public shape deliberately matches the old `window.easytier` so `pair.js`
 * and `battle.js` keep working: `PacketType`, `send`, `broadcast`, `status`,
 * `scanPeerIds`, `on("packet")`. What changed is the backend and the transport.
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
const DEFAULT_BASE = "https://skillbound.<your-subdomain>.workers.dev";
const ROOM_ID_KEY = "skillbound";
const TOKEN_KEY = "skillbound-token";

function baseUrl() {
  return (localStorage.getItem("cfworker") || DEFAULT_BASE).replace(/\/+$/, "");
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
      if (name !== "error") emit("error", error);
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

/** Called by rtc.js when a channel opens, so the lobby can flush queued packets. */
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
let token = localStorage.getItem(TOKEN_KEY) || null;
let pingTimer = null;

function bytesToPacket(payload) {
  const view = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
  if (view.length === 0) return { type: 0, payload: new Uint8Array(0), encrypted: false };
  return { type: view[0], payload: view.subarray(1), encrypted: false };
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

function remember(roomId, newToken) {
  if (newToken) {
    token = newToken;
    localStorage.setItem(TOKEN_KEY, newToken);
  }
  if (roomId) sessionStorage.setItem(ROOM_ID_KEY, roomId);
}

function applyRoom(payload) {
  if (payload.room) state.room = payload.room;
  if (Array.isArray(payload.peers)) {
    state.peers = new Map(payload.peers.map((peer) => [Number(peer.peerId), peer]));
  }
}

function openSocket(roomId) {
  return new Promise((resolve, reject) => {
    const url = new URL(`/rooms/${encodeURIComponent(roomId)}/ws`, baseUrl());
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    if (token) url.searchParams.set("token", token);

    const ws = new WebSocket(url);
    socket = ws;

    ws.addEventListener("open", () => {
      state.connected = true;
      state.server = url.host;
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
      emit("room", { room: state.room, you: { peerId: state.localPeerId }, peers: [...state.peers.values()] });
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

    case "error":
      emit("error", Object.assign(new Error(message.message || message.code), { code: message.code }));
      break;

    case "pong":
      break;

    default:
      emit("state", message);
  }
}

function send(message) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(message));
  return true;
}

export const net = {
  PacketType,
  PacketFlags,

  /**
   * Re-open the room socket after a page navigation. `pair.js` had a live socket;
   * `battle.html` is a new document, so it has to resume from the stored room.
   *
   * With no stored room it allocates one, so the pairing page can call
   * `connect()` the way it used to call `easytier.connect()` and still end up
   * with a room to talk in. The lobby then narrows the group client-side.
   */
  async connect() {
    if (state.connected) return;

    const roomId = sessionStorage.getItem(ROOM_ID_KEY);
    if (!roomId) {
      await net.findPerson({
        mode: "2vs2",
        teamMode: "random",
        battlefield: localStorage.getItem("lastBattlefield") || "air.map",
        name: localStorage.getItem("username") || "Player",
      });
      return;
    }

    const snapshot = await request(`/rooms/${encodeURIComponent(roomId)}`);
    applyRoom(snapshot);
    await openSocket(roomId);
  },

  async disconnect() {
    if (socket) socket.close();
    socket = null;
    state.connected = false;
    state.room = null;
    state.peers = new Map();
    sessionStorage.removeItem(ROOM_ID_KEY);
  },

  /** Find a room with a free slot, or create one. */
  async findPerson({ mode, teamMode = "random", battlefield = "air.map", name, capacity } = {}) {
    const result = await request("/findperson", {
      method: "POST",
      body: { mode, teamMode, battlefield, name, capacity },
    });
    state.localPeerId = Number(result.you?.peerId ?? 0);
    remember(result.room?.id, result.token);
    applyRoom({ room: result.room, peers: result.peers || [] });
    await openSocket(result.room.id);
    // The hello frame carries the authoritative peer list; wait for it.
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

  async joinRoom(roomId, code) {
    const result = await request(`/rooms/${encodeURIComponent(roomId)}/join`, {
      method: "POST",
      body: { code },
    });
    state.localPeerId = Number(result.you?.peerId ?? 0);
    remember(result.room?.id, result.token);
    applyRoom({ room: result.room, peers: result.peers || [] });
    await openSocket(result.room.id);
    return result;
  },

  async leaveRoom() {
    const roomId = state.room?.id;
    if (roomId) await request(`/rooms/${encodeURIComponent(roomId)}/leave`, { method: "POST" }).catch(() => {});
    await net.disconnect();
  },

  async getRoom(roomId) {
    return request(`/rooms/${encodeURIComponent(roomId)}`);
  },

  async getIce() {
    return request("/ice").catch(() => ({ iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }] }));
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
    return send({ type: "signal", to: Number(to), data });
  },

  ready(ready) {
    return send({ type: "ready", ready: Boolean(ready) });
  },

  on,
  off,
};

export function setPingInterval(ms = 25000) {
  clearInterval(pingTimer);
  pingTimer = setInterval(() => send({ type: "ping" }), ms);
}

// `public/js/runtime.js` forwards globals into the iframe, and the page scripts
// read them by bare name, so they have to live on `window`.
window.net = net;
