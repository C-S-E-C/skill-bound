/**
 * Transport seam — currently a stub.
 *
 * The app talks to the network through exactly two globals, both created here:
 *
 *   window.easytier        control channel: connect to a server, list peers,
 *                          send raw packets, observe events
 *   window.easytierWebRTC  per-peer data channels: open to a peer id, send bytes
 *
 * `public/js/runtime.js` copies both into every iframe page, and the bootstrapper
 * loads this module in the top window, so anything that assigns these two globals
 * before the iframe starts is a drop-in replacement.
 *
 * ── What a real implementation must provide ────────────────────────────────
 *
 * easytier.connect(scheme, host, port, app, token) -> Promise
 *     Resolve once the control channel is usable. Must be idempotent: the app
 *     retries and treats /already connected/i as success.
 * easytier.disconnect() -> void
 * easytier.status() -> { connected, localPeerId, server }
 *     localPeerId is a number/string identifying this client.
 * easytier.listPeers() -> Array
 * easytier.send(bytes|ArrayBuffer, peerId) -> void
 * easytier.broadcast(bytes|ArrayBuffer) -> void
 * easytier.scanPeerIds(timeoutMs?) -> Promise<Array>
 * easytier.ping(peerId) -> Promise
 * easytier.on(name, listener) -> unsubscribe
 * easytier.off(name, listener) -> void
 *     Events the UI subscribes to: "connected", "disconnected", "state",
 *     "error", "packet", "peer-observed", "scan-peer".
 * easytier.PacketType / easytier.PacketFlags
 *     The pairing protocol reads PacketType.RPC_REQUEST / RPC_RESPONSE.
 *
 * easytierWebRTC.connect(peerId, options) -> Promise
 * easytierWebRTC.status() -> { openPeerIds: Array }
 * easytierWebRTC.send(data, peerId) -> void
 * easytierWebRTC.broadcast(data) -> void
 * easytierWebRTC.on(name, listener) / .off(name, listener)
 *     Events: "open", "message", "close", "error".
 *     "message" receives whatever shape you choose; battle.js reads
 *     `event.payload` / `event.data` / `event.bytes` defensively.
 *
 * ── Current behaviour ──────────────────────────────────────────────────────
 *
 * Everything is inert. `connect` rejects so a missing transport shows up as an
 * error instead of a silent no-op; the rest default to "no peers, no data".
 * Replace the bodies below (or assign these globals yourself) and nothing else
 * in the app has to change.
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

const NOT_IMPLEMENTED =
  "Transport is not implemented yet. See src/transport/index.js.";

function createEmitter() {
  const listeners = new Map();
  return {
    on(name, listener) {
      if (typeof listener !== "function") {
        throw new TypeError("listener must be a function.");
      }
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(listener);
      return () => this.off(name, listener);
    },
    off(name, listener) {
      const set = listeners.get(name);
      if (set) set.delete(listener);
    },
    emit(name, detail) {
      const set = listeners.get(name);
      if (!set) return;
      for (const listener of [...set]) {
        try {
          listener(detail);
        } catch (error) {
          if (name !== "error") this.emit("error", error);
        }
      }
    },
  };
}

/** State kept by the stub so `status()` has something truthful to report. */
const state = { connected: false, localPeerId: null, server: null };

const controlEvents = createEmitter();

export const easytier = Object.freeze({
  PacketType,
  PacketFlags,

  /** TODO(transport): open the control channel. */
  async connect(scheme, host, port, app, token) {
    void scheme;
    void host;
    void port;
    void app;
    void token;
    throw new Error(NOT_IMPLEMENTED);
  },

  /** TODO(transport): close the control channel and reset `state`. */
  disconnect() {
    state.connected = false;
    state.localPeerId = null;
    state.server = null;
  },

  currentServer() {
    return state.server;
  },

  status() {
    return { ...state };
  },

  listPeers() {
    return [];
  },

  /** TODO(transport): deliver `bytes` to one peer. */
  send(bytes, peerId) {
    void bytes;
    void peerId;
  },

  /** TODO(transport): deliver `bytes` to every known peer. */
  broadcast(bytes) {
    void bytes;
  },

  /** TODO(transport): ask the server which peers are currently reachable. */
  async scanPeerIds() {
    return [];
  },

  /** TODO(transport): round-trip a probe and report the latency. */
  async ping(peerId) {
    void peerId;
    return null;
  },

  on: controlEvents.on.bind(controlEvents),
  off: controlEvents.off.bind(controlEvents),
});

const rtcEvents = createEmitter();

export const easytierWebRTC = Object.freeze({
  /** TODO(transport): open a data channel to `peerId`. */
  async connect(peerId, options) {
    void peerId;
    void options;
    throw new Error(NOT_IMPLEMENTED);
  },

  status() {
    return { openPeerIds: [] };
  },

  /** TODO(transport): send `data` over the channel for `peerId`. */
  send(data, peerId) {
    void data;
    void peerId;
  },

  /** TODO(transport): send `data` to every open channel. */
  broadcast(data) {
    void data;
  },

  on: rtcEvents.on.bind(rtcEvents),
  off: rtcEvents.off.bind(rtcEvents),
});

// The app discovers these through `window`, and `public/js/runtime.js` forwards
// them into the iframe. Assign them here rather than relying on module exports.
window.easytier = easytier;
window.easytierWebRTC = easytierWebRTC;
