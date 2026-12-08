/**
 * DataChannel wire format.
 *
 * Every message on a peer connection is one *frame*: a one-byte frame type,
 * then the payload. The type byte lets the transport (rtc.js) tell control
 * traffic from application traffic without parsing JSON:
 *
 * ```
 * +------+--------------------------------------------------+
 * | type |                     payload                      |
 * +------+--------------------------------------------------+
 *   0x80  DATA_JSON        UTF-8 JSON text            (battle envelopes)
 *   0x81  DATA_BINARY      opaque bytes                (pairing packets)
 *   0x82  DATA_JSON_GZIP   gzip(UTF-8 JSON)
 *   0x83  DATA_BINARY_GZIP gzip(opaque bytes)
 *   0x84  PING             8-byte float64 UTC ms + 4-byte u32 sequence
 *   0x85  PONG             same payload, echoed
 * ```
 *
 * Frame types live at 0x80+ so they can never be confused with the payload's
 * own `net.PacketType` byte (0..15), and so a peer that still speaks the old
 * protocol — raw JSON strings, or a bare `PacketType` byte — is recognised and
 * accepted during a rolling deploy.
 *
 * ## Why the frame is not always compressed
 *
 * gzip is an *async* browser API (`CompressionStream`): compressing a 30Hz
 * position packet costs a microtask round-trip plus a worker hop, and the
 * 18-byte container overhead can exceed what a small JSON object saves. So
 * compression is size-gated: payloads below `gzipThreshold()` (256 bytes by
 * default) go out verbatim, larger ones — match snapshots, pairing rooms, team
 * rosters — are compressed, where they routinely shrink to 20-35% and the CPU
 * cost is paid once instead of once per frame.
 *
 * The latency-critical battle position frames never reach gzip: battle.js
 * encodes them as a 7-byte binary frame instead of a 400+ byte JSON envelope,
 * which is both smaller and synchronous.
 *
 * Runtime switches (handy when measuring on a real link):
 *
 *   localStorage.netGzip = "0"                 disable compression entirely
 *   localStorage.netGzipThreshold = "512"      only compress payloads >= 512 B
 */

export const FrameType = Object.freeze({
  JSON: 0x80,
  BINARY: 0x81,
  JSON_GZIP: 0x82,
  BINARY_GZIP: 0x83,
  PING: 0x84,
  PONG: 0x85,
});

/**
 * Payloads at least this large are worth compressing: below it the gzip
 * container (18 B) plus the async hop usually costs more than it saves.
 * Override per device with `localStorage.netGzipThreshold`.
 */
export const DEFAULT_GZIP_THRESHOLD = 256;

/** `net.PacketType` values live in 0..15 (see src/net/index.js). */
const MAX_PACKET_TYPE = 0x0f;

/** PING/PONG payload: float64 UTC ms + uint32 sequence. */
export const PROBE_BYTES = 13;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** localStorage access throws in some sandboxed/blocked contexts. */
function storage() {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function gzipAvailable() {
  return (
    typeof CompressionStream === "function" &&
    typeof DecompressionStream === "function"
  );
}

/**
 * The option lookup runs on every frame, and 50Hz position frames made two
 * synchronous `localStorage` reads look wasteful. Cache for a second; toggling
 * `localStorage.netGzip` still takes effect within a second.
 */
let cachedOptions = null;
let cachedOptionsAt = 0;

function options() {
  const now = Date.now();
  if (cachedOptions && now - cachedOptionsAt < 1000) return cachedOptions;
  const store = storage();
  // `Number(localStorage.getItem(...))` is 0 when the key is unset, not NaN —
  // which would silently make every payload, including a 9-byte position
  // frame, go through the async gzip path.
  const raw = store?.getItem("netGzipThreshold");
  const parsed = raw === null || raw === undefined || raw === "" ? NaN : Number(raw);
  cachedOptions = {
    enabled: gzipAvailable() && (!store || store.getItem("netGzip") !== "0"),
    threshold:
      Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_GZIP_THRESHOLD,
  };
  cachedOptionsAt = now;
  return cachedOptions;
}

export function gzipEnabled() {
  return options().enabled;
}

export function gzipThreshold() {
  return options().threshold;
}

function asBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return null;
}

function toBytes(data) {
  if (typeof data === "string") {
    return { kind: FrameType.JSON, bytes: textEncoder.encode(data) };
  }
  const bytes = asBytes(data);
  if (!bytes) {
    throw new TypeError("data channel payload must be a string, ArrayBuffer or ArrayBufferView.");
  }
  return { kind: FrameType.BINARY, bytes };
}

function wrap(type, bytes) {
  const frame = new Uint8Array(bytes.byteLength + 1);
  frame[0] = type;
  frame.set(bytes, 1);
  return frame;
}

/**
 * Encode one application payload.
 *
 * @param {string|ArrayBuffer|ArrayBufferView} data
 * @returns {Uint8Array|Promise<Uint8Array>} a frame; a Promise only when the
 *   payload is large enough to be worth compressing.
 */
export function encodeFrame(data) {
  const { kind, bytes } = toBytes(data);
  if (bytes.byteLength >= gzipThreshold() && gzipEnabled()) {
    return gzipFrame(kind, bytes);
  }
  return wrap(kind, bytes);
}

/**
 * Compress, but keep the smaller of the two: a payload that does not shrink is
 * sent uncompressed, so a lucky decompressor never costs more than it saves.
 */
async function gzipFrame(kind, bytes) {
  try {
    const compressed = await gzip(bytes);
    if (compressed.byteLength >= bytes.byteLength) return wrap(kind, bytes);
    return wrap(
      kind === FrameType.JSON ? FrameType.JSON_GZIP : FrameType.BINARY_GZIP,
      compressed,
    );
  } catch {
    // Compression is an optimisation; never let it break the channel.
    return wrap(kind, bytes);
  }
}

/**
 * Decode one received frame.
 *
 * @param {string|ArrayBuffer|ArrayBufferView} payload raw `event.data`
 * @returns {Promise<
 *   { kind: "json", data: string, compressed: boolean }
 * | { kind: "binary", data: Uint8Array, compressed: boolean, packet: boolean }
 * | { kind: "control", type: number, at: number, seq: number }
 * >}
 *   `packet: true` means the body starts with a `net.PacketType` byte, so it
 *   must also be handed to `net.receivePacket`.
 */
export async function decodeFrame(payload) {
  // A peer that predates this codec sends raw JSON strings.
  if (typeof payload === "string") {
    return { kind: "json", data: payload, compressed: false, packet: false };
  }

  const bytes = asBytes(payload);
  if (!bytes || bytes.byteLength === 0) {
    return { kind: "binary", data: new Uint8Array(0), compressed: false, packet: false };
  }

  switch (bytes[0]) {
    case FrameType.JSON:
      return {
        kind: "json",
        data: textDecoder.decode(bytes.subarray(1)),
        compressed: false,
        packet: false,
      };
    case FrameType.JSON_GZIP:
      return {
        kind: "json",
        data: textDecoder.decode(await gunzip(bytes.subarray(1))),
        compressed: true,
        packet: false,
      };
    case FrameType.BINARY:
      return binaryResult(bytes.subarray(1), false);
    case FrameType.BINARY_GZIP:
      return binaryResult(await gunzip(bytes.subarray(1)), true);
    case FrameType.PING:
    case FrameType.PONG:
      return { kind: "control", ...readProbe(bytes) };
    default:
      // Old peer: a bare packet (first byte is a net.PacketType) or a frame
      // type newer than this build. Either way the raw bytes are the payload.
      return binaryResult(bytes, false);
  }
}

function binaryResult(data, compressed) {
  return {
    kind: "binary",
    data,
    compressed,
    packet: data.byteLength > 0 && data[0] <= MAX_PACKET_TYPE,
  };
}

function readProbe(bytes) {
  if (bytes.byteLength < PROBE_BYTES) {
    return { type: bytes[0], at: 0, seq: 0 };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    type: bytes[0],
    at: view.getFloat64(1, true),
    seq: view.getUint32(9, true),
  };
}

/**
 * Frame type without decoding the body. Returns 0 for a legacy raw JSON
 * string or an empty payload. Used to route latency probes synchronously,
 * ahead of the async decode queue.
 */
export function peekFrameType(payload) {
  if (typeof payload === "string") return 0;
  const bytes = asBytes(payload);
  if (!bytes || bytes.byteLength === 0) return 0;
  return bytes[0];
}

/** Decode a PING/PONG frame synchronously; null for anything else. */
export function readProbeFrame(payload) {
  const bytes = asBytes(payload);
  if (!bytes || bytes.byteLength < PROBE_BYTES) return null;
  if (bytes[0] !== FrameType.PING && bytes[0] !== FrameType.PONG) return null;
  return readProbe(bytes);
}

/**
 * Latency probe. `at` is the sender's own `Date.now()` in UTC — the peer echoes
 * the frame verbatim, so the sender subtracts it from its *own* clock when the
 * echo comes back. Only one clock is involved, which is what makes the result
 * immune to clock skew between the two devices.
 */
export function encodeProbe(type, at, seq) {
  const frame = new Uint8Array(PROBE_BYTES);
  frame[0] = type;
  const view = new DataView(frame.buffer);
  view.setFloat64(1, at, true);
  view.setUint32(9, seq >>> 0, true);
  return frame;
}

export function encodePing(at, seq) {
  return encodeProbe(FrameType.PING, at, seq);
}

export function encodePong(at, seq) {
  return encodeProbe(FrameType.PONG, at, seq);
}

export async function gzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function gunzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
