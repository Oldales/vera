// Packed sync values: the big ones (For you, its signals, Watch stats, places) are packed by the app that sends them, stored
// as they came ({"$z": base64 of the value's JSON, deflated}) and unpacked by the app that reads them. The service
// unpacks one only for an app that doesn't say it can. Shared by the plugin and the Worker.
// Proved in vera/proofs/SyncPaceSpec.lean (everyone_reads_it, never_unreadable).

export const SYNC_PACK_KEYS = /^(forYou|forYouSignals|statsShare|watchMarks|progress|cwDismissed):/;
const SYNC_PACK_FROM = 1024; // (a smaller value gains nothing)
const SYNC_PACK_MAX = 100 * 1024; // (the value's own size, SYNC_MAX_VALUE: a packed one can't be unpacked into more)

export const syncPack = {
  able() {
    return typeof CompressionStream === "function" && typeof DecompressionStream === "function";
  },

  isPacked(v) {
    return v !== null && typeof v === "object" && Object.prototype.hasOwnProperty.call(v, "$z");
  },

  valid(v) {
    return Object.keys(v).length === 1 && typeof v.$z === "string" && v.$z.length % 4 === 0 && /^[A-Za-z0-9+/]{8,}={0,2}$/.test(v.$z);
  },

  async through(stream, bytes, max) {
    const writer = stream.writable.getWriter();
    // (a failure is reported by the reading side)
    writer.write(bytes).then(() => writer.close()).catch(() => {});
    const reader = stream.readable.getReader(), chunks = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        throw new Error("Packed sync value is too big.");
      }
      chunks.push(value);
    }
    const out = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) { out.set(chunk, at); at += chunk.byteLength; }
    return out;
  },

  // The value as it goes up: packed when that makes it smaller
  async pack(v) {
    const json = JSON.stringify(v);
    if (json === undefined || json.length < SYNC_PACK_FROM) return v;
    const bytes = await this.through(new CompressionStream("deflate"), new TextEncoder().encode(json), Infinity);
    let text = "";
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    const packed = { $z: btoa(text) };
    return packed.$z.length + 8 < json.length ? packed : v;
  },

  // What was packed, as text. max: how long it may be (the watch diary's are longer). Throws on one that is damaged or too big
  async json(v, max = SYNC_PACK_MAX) {
    if (!this.valid(v)) throw new Error("Packed sync value is damaged.");
    // (a plain loop: Uint8Array.from with a function takes ten times as long, and the service pays for that)
    const raw = atob(v.$z), bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return new TextDecoder("utf-8", { fatal: true }).decode(await this.through(new DecompressionStream("deflate"), bytes, max));
  },

  // The JSON of a packed value. Throws on one that is damaged, too big or no JSON.
  async text(v) {
    const json = await this.json(v);
    JSON.parse(json);
    return json;
  },
};
