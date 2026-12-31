  // Vera (REV 122): how much of a title this profile has watched, for every kind of title.
  //
  // Stremio counts a title watched when its times watched is above 0, and adds one for each video: a series with one
  // episode of seventy finished was "watched", and For you took it as a whole series liked (two episodes: rewatched).
  // Stremio also keeps which of a series' videos were watched (state.watched, its bitfield). Here that's read against the
  // series' own list of videos, as the addon gives it: what's out, what's watched, and whether it has ended.
  //
  // - A film: watched as Stremio counts it; else how far its place is.
  // - A series (anything with videos of its own): watched only when every episode that's out is, specials left out.
  //   Nothing is called watched that Stremio doesn't call watched, so "not watched" stays what it was (REV 49).
  // - "Mark as watched" on a whole series changes only Stremio's count, never its bitfield. The mark is kept beside it
  //   (watchMarks:<viewer>_<device>, synced, one copy a device), with the count and the bits it was made at: it holds
  //   while the count has kept up with what was watched since, for the episodes out when it was made.
import { resolveHost } from "./host.js";

export function createWatch(deps = {}) {
  const host = resolveHost(deps.host);
  const getMeta = () => {
    const m = typeof deps.meta === "function" ? deps.meta() : deps.meta;
    return m || deps.search || null;
  };
  return {
    LISTS: "vera.watchLists",
    LISTS_MAX: 3000,
    LISTS_BYTES: 1500 * 1024,
    MARKS_MAX: 1200,
    CLEARED_MAX: 300,
    MARKS_FOLD_AGE: 60 * 86400000,
    ROWS_MAX: 200000,
    DAY: 86400000,
    MINUTE: 60000,
    // Precomputed RFC 1951 inflate tables, popcount LUT & shared empty marks Map (self-contained inside veraWatch).
    _inflateBase: [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258],
    _inflateMore: [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0],
    _inflateFar: [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577],
    _inflateOrder: [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15],
    _popcount: (() => { const t = new Uint8Array(256); for (let i = 1; i < 256; i++) t[i] = t[i >> 1] + (i & 1); return t; })(),
    _buildTable(lengths) {
      const count = new Int32Array(16), next = new Int32Array(16), codes = new Map();
      for (let i = 0; i < lengths.length; i++) if (lengths[i]) count[lengths[i]]++;
      for (let l = 1, code = 0; l < 16; l++) { code = (code + (l > 1 ? count[l - 1] : 0)) << 1; next[l] = code; }
      for (let sym = 0; sym < lengths.length; sym++) {
        const l = lengths[sym];
        if (l) codes.set(l * 65536 + next[l]++, sym);
      }
      return codes;
    },
    _fixedLit: null,
    _fixedDist: null,
    _emptyMarks: new Map(),
    _ofCache: new Map(),
    _anchorIdx: new WeakMap(),

    // ---- Stremio's bitfield: "<last watched video's id>:<its place, from 1>:<base64 of zlib-packed bits>" ----

    // (inflate, RFC 1950/1951: read at once, where DecompressionStream's answer would come later. At most 64 KB out)
    inflate(src, max = 65536) {
      if (src.length < 2 || (src[0] & 15) !== 8 || ((src[0] << 8) | src[1]) % 31 || src[1] & 32) throw new Error("not zlib");
      let at = 2, bit = 0;
      const out = [];
      const bits = (n) => {
        let v = 0;
        for (let i = 0; i < n; i++) {
          if (at >= src.length) throw new Error("cut short");
          v |= ((src[at] >> bit) & 1) << i;
          if (++bit === 8) { bit = 0; at++; }
        }
        return v;
      };
      const symbol = (codes) => {
        let code = 0;
        for (let l = 1; l < 16; l++) {
          code = (code << 1) | bits(1);
          const s = codes.get(l * 65536 + code);
          if (s !== undefined) return s;
        }
        throw new Error("bad code");
      };
      const put = (b) => { if (out.length >= max) throw new Error("too long"); out.push(b); };
      for (let last = 0; !last;) {
        last = bits(1);
        const type = bits(2);
        if (type === 0) {
          if (bit) { bit = 0; at++; }
          const n = src[at] | (src[at + 1] << 8);
          at += 4;
          if (at + n > src.length) throw new Error("cut short");
          for (let i = 0; i < n; i++) put(src[at++]);
          continue;
        }
        let literals, distances;
        if (type === 1) {
          if (!this._fixedLit) this._fixedLit = this._buildTable(Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)));
          if (!this._fixedDist) this._fixedDist = this._buildTable(new Array(30).fill(5));
          literals = this._fixedLit;
          distances = this._fixedDist;
        } else if (type === 2) {
          const nl = bits(5) + 257, nd = bits(5) + 1, nc = bits(4) + 4, first = new Array(19).fill(0), all = [];
          for (let k = 0; k < nc; k++) first[this._inflateOrder[k]] = bits(3);
          const codes = this._buildTable(first);
          while (all.length < nl + nd) {
            const s = symbol(codes);
            if (s < 16) { all.push(s); continue; }
            if (s === 16 && !all.length) throw new Error("bad lengths");
            const value = s === 16 ? all[all.length - 1] : 0;
            for (let n = s === 16 ? 3 + bits(2) : s === 17 ? 3 + bits(3) : 11 + bits(7); n > 0; n--) all.push(value);
          }
          literals = this._buildTable(all.slice(0, nl));
          distances = this._buildTable(all.slice(nl, nl + nd));
        } else throw new Error("bad block");
        for (;;) {
          const s = symbol(literals);
          if (s === 256) break;
          if (s < 256) { put(s); continue; }
          if (s > 285) throw new Error("bad length");
          const length = this._inflateBase[s - 257] + bits(this._inflateMore[s - 257]), d = symbol(distances);
          if (d > 29) throw new Error("bad distance");
          const far = this._inflateFar[d] + bits(d < 2 ? 0 : (d >> 1) - 1);
          if (far > out.length) throw new Error("too far back");
          for (let i = 0; i < length; i++) put(out[out.length - far]);
        }
      }
      // (zlib's own check of what came out, Adler-32, as Stremio's decoder makes it)
      if (bit) { bit = 0; at++; }
      let a = 1, b = 0;
      for (let i = 0; i < out.length; i++) { a = (a + out[i]) % 65521; b = (b + a) % 65521; }
      if (at + 4 > src.length || ((src[at] << 24) | (src[at + 1] << 16) | (src[at + 2] << 8) | src[at + 3]) >>> 0 !== ((b << 16) | a) >>> 0) throw new Error("bad check");
      return Uint8Array.from(out);
    },

    decoded: new Map(),
    // { anchor, length, values, count }, or null: none, or not readable
    decode(field) {
      if (typeof field !== "string" || !field || field.length > 20000) return null;
      const hit = this.decoded.get(field);
      if (hit !== undefined) return hit;
      let r = null;
      try {
        const lastCol = field.lastIndexOf(":");
        const prevCol = lastCol > 0 ? field.lastIndexOf(":", lastCol - 1) : -1;
        if (prevCol > 0) {
          const packed = field.slice(lastCol + 1);
          const length = Number(field.slice(prevCol + 1, lastCol));
          const anchor = field.slice(0, prevCol);
          if (anchor && Number.isInteger(length) && length > 0 && length < 100000) {
            const raw = atob(packed);
            const rawBytes = new Uint8Array(raw.length);
            for (let i = 0; i < raw.length; i++) rawBytes[i] = raw.charCodeAt(i);
            const values = this.inflate(rawBytes);
            let count = 0;
            const fullBytes = Math.min(values.length, length >> 3);
            const pop = this._popcount;
            for (let i = 0; i < fullBytes; i++) count += pop[values[i]];
            for (let i = fullBytes << 3; i < length; i++) if ((values[i >> 3] >> (i & 7)) & 1) count++;
            r = { anchor, length, values, count };
          }
        }
      } catch (_) { r = null; }
      if (this.decoded.size >= 2048) {
        const oldest = this.decoded.keys().next().value;
        if (oldest !== undefined) this.decoded.delete(oldest);
      }
      this.decoded.set(field, r);
      return r;
    },

    // ---- a series' videos, kept on this device, a profile's own (its addons can number them another way):
    // "<viewer>|<id>" → { at, u, ended, v: [[season, episode, minute out (0: not known), id?], …] } ----
    // (u: when it was last watched, as last known: the ones watched longest ago go first when there's no room. Saved with
    // a season's even run of dates as one entry: a few dozen bytes a season)

    lists: null,
    fullAt: 0,
    validRow(r) {
      return Array.isArray(r) && r.length >= 3 && r.length <= 4 && Number.isInteger(r[0]) && Number.isInteger(r[1]) &&
        Number.isInteger(r[2]) && r[2] >= 0 && (r.length === 3 || typeof r[3] === "string");
    },
    pack(rows) {
      const out = [];
      for (let i = 0; i < rows.length;) {
        const r = rows[i];
        if (r.length > 3) { out.push(r); i++; continue; }
        let j = i + 1;
        const steps = [];
        for (; j < rows.length && rows[j].length === 3 && rows[j][0] === r[0] && rows[j][1] === rows[j - 1][1] + 1; j++) {
          const step = rows[j][2] - rows[j - 1][2];
          if (steps.length && steps[steps.length - 2] === step) steps[steps.length - 1]++;
          else steps.push(step, 1);
        }
        out.push([r[0], r[1], r[2], j - i, steps]);
        i = j;
      }
      return out;
    },
    unpack(packed) {
      const rows = [];
      for (const p of Array.isArray(packed) ? packed : []) {
        if (!Array.isArray(p)) return null;
        if (p.length !== 5) { if (!this.validRow(p)) return null; rows.push(p); continue; }
        const [s, e, t, n, steps] = p;
        if (!this.validRow([s, e, t]) || !Number.isInteger(n) || n < 1 || n > 5000 || !Array.isArray(steps) || steps.length % 2) return null;
        let at = t, left = n - 1, episode = e;
        rows.push([s, e, t]);
        for (let k = 0; k < steps.length; k += 2) {
          if (!Number.isInteger(steps[k]) || !Number.isInteger(steps[k + 1]) || steps[k + 1] < 1 || steps[k + 1] > left) return null;
          for (let m = 0; m < steps[k + 1]; m++, left--) {
            at += steps[k];
            if (at < 0) return null;
            rows.push([s, ++episode, at]);
          }
        }
        if (left || rows.length > 5000) return null;
      }
      return rows.length && rows.length <= 5000 ? rows : null;
    },
    readLists() {
      if (this.lists) return this.lists;
      let d = null;
      try {
        const saved = host.local.getItem(this.LISTS) || "null";
        d = saved.length <= this.LISTS_BYTES * 2 ? JSON.parse(saved) : null;
      } catch (_) { /* none */ }
      this.lists = new Map();
      if (d && d.v === 3 && d.items && typeof d.items === "object" && !Array.isArray(d.items)) {
        // (this account's only: another tab can have written the one before's since)
        const mine = this.account() + "|";
        let rows = 0;
        for (const [key, l] of Object.entries(d.items)) {
          if (!key.startsWith(mine)) continue;
          const v = l && typeof l === "object" && Number.isFinite(l.at) ? this.unpack(l.p) : null;
          if (!v) continue;
          if ((rows += v.length) > this.ROWS_MAX) break;
          this.lists.set(key, { at: l.at, u: Number(l.u) || 0, ended: l.ended ? 1 : 0, v });
        }
      }
      return this.lists;
    },
    // The account signed in (read at most once a second: Stremio's whole profile is parsed for it)
    accountAt: 0,
    accountNow: "",
    account(fresh = false) {
      const now = Date.now();
      if (fresh || !this.accountAt || now - this.accountAt > 1000 || now < this.accountAt) {
        const id = host.account();
        // (another account: nothing of the one before's is kept in hand)
        if (this.accountAt && id !== this.accountNow) { this.lists = null; this.library = null; this.busy = null; this._ofCache.clear(); this._marksCache = null; }
        this.accountNow = id;
        this.accountAt = now;
      }
      return this.accountNow;
    },
    listKey(id) { const cur = host.viewer.current(); return `${this.account()}|${(cur && cur.id) || ""}|${id}`; },
    list(id) { const key = this.listKey(id); return this.readLists().get(key) || null; },
    saving: null,
    // (written once things settle: an answer at a time would write the whole of it again for each)
    saveLists() {
      if (this.saving) return;
      const write = () => { this.saving = null; this.writeLists(); };
      try { this.saving = setTimeout(write, 1500); } catch (_) { write(); }
    },
    writeLists() {
      const mine = this.account() + "|", lists = this.readLists(), items = {}, kept = [];
      let size = 0;
      for (const [key, l] of [...lists].sort((a, b) => (b[1].u || 0) - (a[1].u || 0))) {
        if (!key.startsWith(mine)) continue;
        const { v, ...rest } = l, saved = { ...rest, p: this.pack(v) };
        const bytes = key.length + JSON.stringify(saved).length + 4;
        if (kept.length >= this.LISTS_MAX || size + bytes > this.LISTS_BYTES) continue;
        size += bytes;
        items[key] = saved;
        kept.push([key, l]);
      }
      if (kept.length < lists.size) { this.lists = new Map(kept); this.fullAt = Date.now(); }
      try { host.local.setItem(this.LISTS, JSON.stringify({ v: 3, items })); } catch (_) { /* full */ }
    },

    number(...list) {
      for (const n of list) {
        if (n === null || n === undefined || n === "") continue;
        const x = Number(n);
        if (Number.isInteger(x) && x >= 0) return x;
      }
      return null;
    },
    // Whether the title has videos of its own (films, trailers and live channels don't)
    episodic(item) {
      const raw = item && item.type;
      if (!raw) return false;
      if (raw === "movie" || raw === "film" || raw === "tv" || raw === "channel") return false;
      if (raw === "series" || raw === "anime") return true;
      const type = String(raw).toLowerCase();
      if (!type || /movie|film/.test(type) || type === "tv" || type === "channel") return false;
      return true;
    },

    // A series' videos in Stremio's own order: [{ s, e, t, id }], or null when they aren't all usable
    videosOf(meta) {
      if (!Array.isArray(meta?.videos) || !meta.videos.length || meta.videos.length > 5000) return null;
      const v = [], ids = new Set();
      for (const x of meta.videos) {
        if (!x || typeof x.id !== "string" || !x.id || x.id.length > 200) return null;
        if (ids.has(x.id)) continue;
        ids.add(x.id);
        const named = /:(\d+):(\d+)$/.exec(x.id) || [];
        const season = this.number(x.season, x.seriesInfo && x.seriesInfo.season), episode = this.number(x.episode, x.number, x.seriesInfo && x.seriesInfo.episode);
        const out = Date.parse(x.released || x.firstAired || "");
        // ("available" isn't read: AIOMetadata says false of every episode it has no date for, as a whole anime's: seen on
        // the owner's, where two watched of 33 then read as all)
        // (what Stremio's core sorts by: a season and an episode given as numbers, both or neither, and "released")
        const told = Number.isInteger(x.season) && x.season >= 0 && Number.isInteger(x.episode) && x.episode >= 0, released = Date.parse(x.released || "");
        v.push({ s: season ?? this.number(named[1]), e: episode ?? this.number(named[2]), t: Number.isFinite(out) ? out : null, id: x.id,
          by: [told ? x.season : -Infinity, told ? x.episode : -Infinity, Number.isFinite(released) ? released : -Infinity] });
      }
      if (!v.length) return null;
      // (stremio-core, watched_bitfield: season, episode, date; none of one first)
      const before = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
      v.sort((a, b) => before(a.by[0], b.by[0]) || before(a.by[1], b.by[1]) || before(a.by[2], b.by[2]));
      return v;
    },
    // Which of these videos Stremio's bitfield has as watched, or null: none kept, or it can't be laid on them
    watchedOf(watched, videos) {
      const field = this.decode(watched), at = field ? videos.findIndex((one) => one.id === field.anchor) : -1;
      if (at < 0) return null;
      const offset = field.length - 1 - at, had = (p) => p >= 0 && p < field.length && ((field.values[p >> 3] >> (p & 7)) & 1) === 1;
      const own = videos.filter((_, i) => had(i + offset));
      return own.length === field.count ? own : null;
    },

    // A title's details from an addon or Stremio's page
    learn(meta, now = Date.now(), lastWatched = 0) {
      if (!meta || typeof meta.id !== "string" || !this.episodic(meta)) return false;
      if (meta.behaviorHints && meta.behaviorHints.hasScheduledVideos && meta.type === "channel") return false;
      const v = this.videosOf(meta);
      if (!v) return false;
      const status = String(meta.status || "").toLowerCase(), info = String(meta.releaseInfo || meta.year || "");
      const ended = /ended|cancel|completed|finished/.test(status) || (!status && /^\s*\d{4}\s*[-–—]\s*\d{4}\s*$/.test(info));
      const list = { at: now, ended: ended ? 1 : 0, v: v.map((x) => {
        const minute = x.t === null ? 0 : Math.max(1, Math.ceil(x.t / this.MINUTE));
        const row = [x.s ?? -1, x.e ?? -1, minute];
        if (x.id !== `${meta.id}:${x.s}:${x.e}`) row.push(x.id);
        return row;
      }) };
      // (nothing an addon sends takes the others' room)
      if (JSON.stringify(this.pack(list.v)).length > 60000) return false;
      const key = this.listKey(meta.id), lists = this.readLists(), old = lists.get(key);
      list.u = Math.max(lastWatched, (old && old.u) || 0) || now;
      // Preserve known episodes when a refresh omits them or postpones their release.
      if (old) {
        const minute = Math.floor(now / this.MINUTE), has = new Map(list.v.map((r) => [this.idOf(meta.id, r), r[2]]));
        const hasSeasons = old.v.some((row) => row[0] > 0);
        if (old.v.some((r) => {
          if ((r[0] === 0 && hasSeasons) || r[2] > minute) return false;
          const date = has.get(this.idOf(meta.id, r));
          return date === undefined || date > minute;
        })) return false;
      }
      lists.set(key, list);
      this._ofCache.delete(meta.id);
      // (the same videos as before: saved again only once a day, for its date)
      if (!old || now - old.at > this.DAY || JSON.stringify(old.v) !== JSON.stringify(list.v) || old.ended !== list.ended) this.saveLists();
      return true;
    },
    idOf(id, row) { return row[3] || `${id}:${row[0]}:${row[1]}`; },

    // ---- whole-series marks ----

    device() {
      return host.stats.device() || "";
    },
    markKey(viewerId) {
      const device = this.device(), k = viewerId && device ? `watchMarks:${viewerId}_${device}` : "";
      return /^watchMarks:[\w-]{1,40}$/.test(k) ? k : "";
    },
    validMark(m) { return Array.isArray(m) && m.length === 6 && m.every((n) => Number.isSafeInteger(n) && n >= 0); },
    // id → the newest mark any of the profile's devices kept: [time, 1 or 0, times, bits, seconds watched, episodes out]
    _marksCache: null,
    // When readOnly is true, returns a shared cached Map (or _emptyMarks); callers must never mutate it in place.
    _marksRead(viewerId, readOnly) {
      const data = host.storage.data();
      if (!viewerId || !data) return readOnly ? this._emptyMarks : new Map();
      const prefix = `watchMarks:${viewerId}_`;
      const pLen = prefix.length;
      const matchedKeys = [];
      const matchedVals = [];
      for (const k in data) {
        if (!Object.prototype.hasOwnProperty.call(data, k)) continue;
        // (the device's name has no underscore; another profile's id can begin with this one's)
        if (!k.startsWith(prefix) || k.indexOf("_", pLen) !== -1) continue;
        const map = host.storage.get(k, null);
        if (!map || typeof map !== "object" || Array.isArray(map)) continue;
        matchedKeys.push(k);
        matchedVals.push(map);
      }
      if (!matchedKeys.length) return readOnly ? this._emptyMarks : new Map();
      const prev = this._marksCache;
      if (prev && prev.viewerId === viewerId && prev.data === data && prev.keys.length === matchedKeys.length) {
        let same = true;
        for (let i = 0; i < matchedKeys.length; i++) {
          if (prev.keys[i] !== matchedKeys[i] || prev.vals[i] !== matchedVals[i]) { same = false; break; }
        }
        if (same) return readOnly ? prev.out : new Map(prev.out);
      }
      const out = new Map();
      for (let i = 0; i < matchedVals.length; i++) {
        const map = matchedVals[i];
        for (const id in map) {
          if (!Object.prototype.hasOwnProperty.call(map, id)) continue;
          const m = map[id];
          if (!this.validMark(m)) continue;
          const kept = out.get(id);
          if (!kept || m[0] > kept[0] || (m[0] === kept[0] && m[5] > kept[5])) out.set(id, m);
        }
      }
      this._marksCache = { viewerId, data, keys: matchedKeys, vals: matchedVals, out };
      return readOnly ? out : new Map(out);
    },
    marks(viewerId) {
      return this._marksRead(viewerId, false);
    },
    _boundMarks(map) {
      // (those taken back go first, then the oldest)
      const recent = [...map].sort((a, b) => b[1][0] - a[1][0]);
      const held = recent.filter(([, m]) => m[1] === 1).slice(0, this.MARKS_MAX);
      const cleared = recent.filter(([, m]) => m[1] !== 1).slice(0, this.CLEARED_MAX);
      // The sync Worker applies its per-value limit to the encoded JSON, including custom addon IDs.
      let bytes = 2;
      const bounded = [];
      for (const [k, m] of [...cleared, ...held]) {
        bytes += encodeURIComponent(JSON.stringify(k) + ":" + JSON.stringify(m)).replace(/%[0-9A-F]{2}/g, "x").length + 1;
        if (bytes > 100 * 1024) break;
        bounded.push([k, m]);
      }
      return Object.fromEntries(bounded);
    },
    _sameMarks(a, b) {
      if (!a || typeof a !== "object" || Array.isArray(a)) return false;
      const ka = Object.keys(a), kb = Object.keys(b);
      if (ka.length !== kb.length) return false;
      for (const k of ka) {
        const ma = a[k], mb = b[k];
        if (!Array.isArray(ma) || !Array.isArray(mb) || ma.length !== mb.length) return false;
        for (let i = 0; i < ma.length; i++) if (ma[i] !== mb[i]) return false;
      }
      return true;
    },
    // Lossless two-phase compaction of stale (>60d) other-device watchMarks (proved in SyncPruneSpec.lean):
    // Phase 1 folds missing/newer marks into this device's key without clearing the stale key (skipping writes if
    // _boundMarks cap eviction leaves ownKey unchanged so no infinite sync loop can occur).
    // Phase 2 clears a stale key to null at `old.t + 1` ONLY once ownKey is durably synced (`isSynced`, fail-closed)
    // and its persisted map covers every mark in the stale key (so offline edits at t' > old.t + 1 win under LWW).
    compactMarks(viewerId, now = Date.now()) {
      const ownKey = this.markKey(viewerId), data = host.storage.data();
      if (!ownKey || !data) return false;
      const prefix = `watchMarks:${viewerId}_`, pLen = prefix.length;
      const stale = [];
      for (const k in data) {
        if (!Object.prototype.hasOwnProperty.call(data, k)) continue;
        if (k === ownKey || !k.startsWith(prefix) || k.length <= pLen || k.indexOf("_", pLen) !== -1) continue;
        const entry = data[k];
        if (!entry || entry.v == null || typeof entry.v !== "object" || Array.isArray(entry.v)) continue;
        const t = Number(entry.t);
        if (!Number.isFinite(t) || t <= 0 || now - t <= this.MARKS_FOLD_AGE) continue;
        stale.push({ k, t, map: entry.v });
      }
      if (!stale.length) return false;
      const kept = host.storage.get(ownKey, null);
      const ownMap = new Map(Object.entries(kept && typeof kept === "object" && !Array.isArray(kept) ? kept : {})
        .filter(([k, m]) => k.length <= 200 && this.validMark(m)));
      const mergedMap = new Map(ownMap);
      const covers = (a, b) => !!a && (a[0] > b[0] || (a[0] === b[0] && a[5] >= b[5]));
      let folded = false;
      for (const { map } of stale) {
        for (const id in map) {
          if (!Object.prototype.hasOwnProperty.call(map, id) || id.length > 200) continue;
          const m = map[id];
          if (!this.validMark(m)) continue;
          if (!covers(mergedMap.get(id), m)) {
            mergedMap.set(id, m);
            folded = true;
          }
        }
      }
      if (folded) {
        const bounded = this._boundMarks(mergedMap);
        if (!this._sameMarks(kept, bounded)) {
          host.storage.set(ownKey, bounded);
          this._marksCache = null;
          return true;
        }
      }
      const ownSynced = typeof host.storage.isSynced === "function" && host.storage.isSynced(ownKey);
      let cleared = false;
      for (const { k, t, map } of stale) {
        let hasMarks = false, allCovered = true;
        for (const id in map) {
          if (!Object.prototype.hasOwnProperty.call(map, id) || id.length > 200) continue;
          const m = map[id];
          if (!this.validMark(m)) continue;
          hasMarks = true;
          if (!covers(ownMap.get(id), m)) { allCovered = false; break; }
        }
        if (!allCovered || (hasMarks && !ownSynced)) continue;
        if (typeof host.storage.setAt === "function") host.storage.setAt(k, null, t + 1);
        else host.storage.set(k, null);
        cleared = true;
      }
      if (cleared) this._marksCache = null;
      return cleared;
    },
    // ([out]: how far into its list the episodes out then go, for those without a date; 0: not known yet)
    mark(id, value, item, now = Date.now(), given = null) {
      const viewer = host.viewer.current(), key = this.markKey(viewer && viewer.id);
      if (!key || typeof id !== "string" || !id || id.length > 200) return;
      const st = (item && item.state) || {}, bits = this.decode(st.watched);
      const kept = host.storage.get(key, null);
      const map = new Map(Object.entries(kept && typeof kept === "object" && !Array.isArray(kept) ? kept : {})
        .filter(([k, m]) => k.length <= 200 && this.validMark(m)));
      map.set(id, given || [now, value ? 1 : 0, value ? (Number(st.timesWatched) || 0) + 1 : 0, bits ? bits.count : 0,
        Math.round(Math.max(0, Number(st.overallTimeWatched) || 0) / 1000), value && item && this.episodic(item) ? this.of(item, now, new Map()).reach : 0]);
      host.storage.set(key, this._boundMarks(map));
      this._marksCache = null;
      this.compactMarks(viewer && viewer.id, now);
    },
    open: null,
    // Every action Stremio's core is given: a whole series marked, from Vera or Stremio's own page
    observe(a) {
      if (!a || !a.args) return;
      const name = a.args.action, args = a.args.args;
      if (a.action === "Load" && a.args.model === "MetaDetails") {
        const path = args && args.metaPath;
        this.open = path && typeof path.id === "string" ? { id: path.id, type: path.type } : null;
        return;
      }
      // (another playback: the skip lookup's hash is for the one before)
      if (a.action === "Load" && a.args.model === "Player") {
        host.stremio.clearHashSent();
        return;
      }
      let id = null, type = null, value = false;
      if (a.action === "Ctx" && name === "LibraryItemMarkAsWatched" && args) { id = args.id; value = !!args.is_watched; }
      else if (a.action === "Ctx" && name === "MetaItemMarkAsWatched" && args && args.meta_item) { id = args.meta_item.id; type = args.meta_item.type; value = !!args.is_watched; }
      else if (a.action === "MetaDetails" && name === "MarkAsWatched" && this.open) { id = this.open.id; type = this.open.type; value = !!args; }
      if (typeof id !== "string" || !id) return;
      // (a film's is only for telling one marked not watched from one never watched)
      const item = host.library.raw(this.owner().profile).get(id);
      if (item || type) this.mark(id, value, item);
    },
    // Whether a whole-series mark still holds: Stremio's count is what it was made or more. One that's been played into a
    // video newly watched since has one more at least (an episode only marked has none)
    holds(mark, st, bits) {
      const n = (x) => Math.max(0, Number(x) || 0);
      if (!mark || mark[1] !== 1) return false;
      const times = n(st.timesWatched), played = n(st.flaggedWatched) > 0 && bits > mark[3] && n(st.overallTimeWatched) / 1000 - mark[4] >= 60;
      return times > 0 && times >= mark[2] + (played ? 1 : 0);
    },
    // Marked from a Stremio app that has never played it: a count, no time watched and no videos
    bare(st, field) {
      return Number(st.timesWatched) > 0 && (!st.watched || (field !== null && !field.count)) &&
        !(Number(st.overallTimeWatched) >= 60000) && !(Number(st.flaggedWatched) > 0);
    },
    // What the saved library says about the marks: one whose count was taken back, on an entry changed since it was made,
    // is cleared for good; another app's on a series never played is kept as Vera's own are, or the first minute of
    // playing it would lose it; one whose episodes weren't known yet gets how far the ones out go, so that one without a
    // date added later isn't covered
    settle(items, marks, now = Date.now()) {
      let changed = false;
      for (const [id, item] of items) {
        const st = item && item.state, m = marks.get(id);
        if (!st || !this.episodic(item) || (!m && st.watched) || !(m || Number(st.timesWatched) > 0)) continue;
        // (viewers sharing one account: only what's this one's alone says anything of its marks)
        if (!host.library.mine(id) || this.shared(id)) continue;
        if (m && m[1] === 1 && (Number(st.timesWatched) || 0) < m[2] && Date.parse(item._mtime || "") > m[0]) {
          this.mark(id, false, item, Math.max(now, m[0] + 1));
          changed = true;
          continue;
        }
        const last = Date.parse(st.lastWatched || "") || 0, field = this.decode(st.watched);
        const theirs = this.bare(st, field) && last > 0 && (!m || last > m[0] + 5000);
        if (!theirs && !(m && m[1] === 1 && !m[5])) continue;
        const reach = this.of(item, now, new Map()).reach;
        if (!theirs && !reach) continue;
        this.mark(id, true, item, now, theirs ? [last, 1, Number(st.timesWatched), 0, Math.round((Number(st.overallTimeWatched) || 0) / 1000), reach] : [...m.slice(0, 5), reach]);
        changed = true;
      }
      const cur = host.viewer.current();
      if (cur && cur.id && this.compactMarks(cur.id, now)) changed = true;
      return changed ? this.marks(cur && cur.id) : marks;
    },

    // ---- how much was watched ----

    // { kind: "film" | "series", stage, watched, seen, out, total, share, place, ended, again, sure }
    // stage: "none", "started" (in a film or the first episode), "partway", "caughtUp", "finished", "watched" (a film)
    // seen, out: episodes watched of those out (out 0: not known); share: 0 to 1; place: how far in what's playing
    of(item, now = Date.now(), marks = null) {
      const st = (item && item.state) || {};
      const dRaw = Number(st.duration), duration = dRaw > 0 ? dRaw : 0;
      const oRaw = Number(st.overallTimeWatched), overall = oRaw > 0 ? oRaw : 0;
      const tRaw = Number(st.timesWatched), times = tRaw > 0 ? tRaw : 0;
      // (P2-5b: Stremio's 1 ms advance_to_video sentinel is not a started place)
      const toRaw = Number(st.timeOffset), timeOffset = toRaw > 0 ? toRaw : 0;
      const place = duration && timeOffset >= 1000 ? Math.min(1, timeOffset / duration) : 0;
      if (!this.episodic(item)) {
        const watched = times > 0;
        // (both Stremio's count and the time say so: begun again and left, or marked twice, isn't a rewatch)
        const again = times >= 2 && duration > 0 && overall / duration >= 1.7;
        const part = watched ? 1 : duration ? Math.min(1, Math.max(place, st.flaggedWatched ? 0 : overall / duration)) : 0;
        return { kind: "film", stage: watched ? "watched" : part > 0 ? "started" : "none", watched, seen: watched ? 1 : 0, out: 1, total: 1,
          share: part, place, ended: true, again, sure: true };
      }
      const id = item._id;
      const list = this.list(id);
      const curV = host.viewer.current();
      const activeMarks = marks || this._marksRead(curV && curV.id, true);
      const mark = activeMarks.size ? activeMarks.get(id) : undefined;
      const rows = list ? list.v : null, nRows = rows ? rows.length : 0, minute = Math.floor(now / this.MINUTE);
      const listEnded = !!(list && list.ended);
      const stWatched = st.watched, stVid = st.video_id, stFlagged = st.flaggedWatched, stLast = st.lastWatched;
      if (id && nRows > 0) {
        const hit = this._ofCache.get(id);
        if (hit && hit.list === list && hit.rows === rows && hit.nRows === nRows && hit.listEnded === listEnded &&
            hit.mark === mark && (!mark || (hit.mark0 === mark[0] && hit.mark1 === mark[1] && hit.mark2 === mark[2] && hit.mark3 === mark[3] && hit.mark4 === mark[4] && hit.mark5 === mark[5])) &&
            hit.watched === stWatched && hit.times === times && hit.overall === overall && hit.duration === duration &&
            hit.timeOffset === timeOffset && hit.videoId === stVid && hit.flagged === stFlagged && hit.lastWatched === stLast &&
            minute >= hit.maxAired && minute < hit.minUnaired && (!hit.usesNow || hit.now === now)) {
          return { ...hit.res };
        }
      }
      const field = this.decode(stWatched);
      const bits = field ? field.count : 0;
      const marked = mark !== undefined && this.holds(mark, st, bits);
      const bare = times > 0 && this.bare(st, field);
      // (no seasons at all, or only season 0: they're its episodes)
      let skipZero = false;
      for (let i = 0; i < nRows; i++) { if (rows[i][0] > 0) { skipZero = true; break; } }
      let aligned = false, offset = 0;
      if (field && nRows) {
        const anchor = field.anchor;
        let at = -1;
        if (nRows >= 16) {
          let idxMap = this._anchorIdx.get(rows);
          if (!idxMap || idxMap._id !== id) {
            idxMap = new Map();
            idxMap._id = id;
            for (let i = 0; i < nRows; i++) {
              const r = rows[i];
              const k = r[3] || `${id}:${r[0]}:${r[1]}`;
              if (!idxMap.has(k)) idxMap.set(k, i);
            }
            this._anchorIdx.set(rows, idxMap);
          }
          const foundAt = idxMap.get(anchor);
          if (foundAt !== undefined) at = foundAt;
        } else {
          for (let i = 0; i < nRows; i++) {
            const r = rows[i];
            if ((r[3] || `${id}:${r[0]}:${r[1]}`) === anchor) { at = i; break; }
          }
        }
        if (at >= 0) { aligned = true; offset = field.length - 1 - at; }
      }
      // (a whole-series mark covers what was out when it was made: Vera's own by its time, another app's by Stremio's)
      const parsedLast = !marked && bare ? Date.parse(stLast) : 0;
      const usesNow = !marked && bare && !(parsedLast > 0);
      const whole = marked ? mark[0] : bare ? (parsedLast || now) : 0;
      // (watched videos the list doesn't have: it isn't the whole series)
      let outside = 0;
      if (aligned && (offset !== 0 || field.length > nRows)) {
        const vals = field.values, fLen = field.length;
        for (let p = 0; p < fLen; p++) {
          if (((vals[p >> 3] >> (p & 7)) & 1) && (p - offset < 0 || p - offset >= nRows)) outside++;
        }
      }
      let seen = 0, out = 0, total = 0, reach = 0, current = null, lastOut = -1;
      let undated = 0, all0 = 0;
      let maxAired = -Infinity, minUnaired = Infinity;
      for (let i = 0; i < nRows; i++) {
        const r = rows[i];
        if (skipZero && r[0] === 0) continue;
        all0++;
        const r2 = r[2];
        if (!r2) undated++;
        else if (r2 <= minute) {
          lastOut = i;
          if (r2 > maxAired) maxAired = r2;
        } else if (r2 < minUnaired) {
          minUnaired = r2;
        }
      }
      // (a list mostly without dates: they're out as far as anyone can tell. A few at its end: not announced yet)
      const loose = undated > all0 / 2;
      const fVals = aligned ? field.values : null;
      const fLen = aligned ? field.length : 0;
      const mark5 = marked ? mark[5] : 0;
      for (let i = 0; i < nRows; i++) {
        const r = rows[i];
        if (skipZero && r[0] === 0) continue;
        total++;
        const p = i + offset;
        const had = aligned && p >= 0 && p < fLen && ((fVals[p >> 3] >> (p & 7)) & 1) !== 0;
        const r2 = r[2];
        // (no date: out once the series has ended, or it was watched, or a later one is out)
        const isOut = had || (r2 ? r2 <= minute : loose || listEnded || i < lastOut);
        if (!isOut) continue;
        out++;
        reach = total;
        if (had || (whole && (r2 ? r2 * this.MINUTE <= whole : !marked || !mark5 || total <= mark5))) seen++;
        else if (stVid && (r[3] || `${id}:${r[0]}:${r[1]}`) === stVid) current = r;
      }
      // (no list, or one the bits can't be laid on: how many were watched is all that's known)
      const known = !!list && out > 0 && !outside && (aligned || !field || marked || bare);
      if (!known) seen = bits || (times ? Math.max(1, Math.min(times, duration ? Math.round(overall / duration) || 1 : times)) : 0);
      // (played without its bitfield kept: the count, at most what was really watched. It can't say which: never all)
      const guess = known && !field && !marked && !bare && times > 0;
      if (guess) seen = Math.min(out, Math.max(1, Math.min(times, duration ? Math.round(overall / duration) || 1 : times)));
      if (!known) { out = 0; total = 0; }
      const all = guess ? false : known ? seen >= out : marked || bare;
      const ended = listEnded;
      const part = known && !current && field ? 0 : place;
      const stage = all ? (known && !ended ? "caughtUp" : ended ? "finished" : "caughtUp") : seen > 0 ? "partway" : part > 0 || overall > 0 ? "started" : "none";
      const seriesAgain = !!field && !guess && bits >= 2 && seen >= 2 && out > 0 && times >= seen + 2 && duration >= 600000 && overall * 4 >= seen * duration * 7;
      const res = { kind: "series", stage, watched: times > 0 && all, seen, out, total, share: all ? 1 : known ? Math.min(seen / out, guess ? 0.9 : 1) : 0, place: part, ended,
        // (RecSys v3; RecommendationSpec.lean, seriesRewatch: ≥2 distinct episodes, ≥2 extra completions, ≥1.75× pass time)
        again: seriesAgain, reach, sure: (known && !guess) || marked || bare };
      if (id && nRows > 0) {
        if (this._ofCache.size >= 2048) {
          const oldest = this._ofCache.keys().next().value;
          if (oldest !== undefined) this._ofCache.delete(oldest);
        }
        this._ofCache.set(id, {
          list, rows, nRows, listEnded,
          mark, mark0: mark ? mark[0] : 0, mark1: mark ? mark[1] : 0, mark2: mark ? mark[2] : 0, mark3: mark ? mark[3] : 0, mark4: mark ? mark[4] : 0, mark5: mark ? mark[5] : 0,
          watched: stWatched, times, overall, duration, timeOffset, videoId: stVid, flagged: stFlagged, lastWatched: stLast,
          maxAired, minUnaired, usesNow, now, res,
        });
        return { ...res };
      }
      return res;
    },

    // Whose library this is: the account's, or the profile's
    owner(fresh = false) {
      const v = host.viewer.current() || { id: "", stremioId: null };
      const profile = host.stremio.on() ? v.stremioId : null;
      return { key: `${this.account(fresh)}|${v.id}|${profile || ""}`, viewer: v.id, profile };
    },
    learnState(state, owner) {
      const meta = state?.metaItem?.content;
      if (meta?.type !== "Ready" || this.owner(true).key !== owner) return false;
      return this.learn(meta.content);
    },
    // The profile's saved library, with its marks: read at most once a second
    library: null,
    mine(now = Date.now()) {
      const who = this.owner();
      if (!this.library || this.library.key !== who.key || now - this.library.at > 1000 || now < this.library.at) {
        const items = host.library.rawRead(who.profile);
        this.library = { key: who.key, at: now, items, marks: this.settle(items, this._marksRead(who.viewer, true), now) };
      }
      return this.library;
    },
    // A title dx.bi's viewers of one Stremio account share: Stremio's progress on it is whoever watched last
    shared(id) { return host.library.on() && host.library.shared(id); },
    // Whether this viewer has watched a title of the saved library
    watchedBy(item, now = Date.now(), marks = null) {
      if (!this.shared(item._id)) return this.of(item, now, marks).watched;
      // (a film they finished themselves. A series' episodes are kept for the account only: which are theirs can't be told)
      const own = host.progress.get(item._id);
      return !this.episodic(item) && Number(item.state && item.state.timesWatched) > 0 && !!own && host.progress.finished(own);
    },
    // Whether a title Stremio counts as watched is, by its id
    counts(id, type, now = Date.now()) {
      if (!this.episodic({ type }) && !this.shared(id)) return true;
      const { items, marks } = this.mine(now), item = items.get(id);
      return !!item && this.watchedBy(item, now, marks);
    },
    // ---- Continue Watching eligibility for newly aired episodes (proved 1:1 in vera/proofs/ContinueWatchingSpec.lean) ----

    notifs: null, // { key, map: Map<metaId, Set<videoId>> }
    cwLogSig: new Map(), // "<owner>|<model>" -> last logged decision signature (dedupes repeated reads)
    noteNotifications(s) {
      const items = s && s.notifications && s.notifications.items;
      if (!items || typeof items !== "object") return;
      const key = this.owner().key;
      const map = new Map();
      for (const [metaId, list] of Object.entries(items)) {
        if (!Array.isArray(list) || !list.length) continue;
        const set = new Set();
        for (const n of list) {
          const vid = n && (n.video_id || n.videoId || n.id);
          if (typeof vid === "string" && vid) set.add(vid);
        }
        if (set.size) map.set(metaId, set);
      }
      this.notifs = { key, map };
    },
    notifIds(id) {
      return this.notifs && this.notifs.key === this.owner().key ? (this.notifs.map.get(id) || null) : null;
    },
    // Pure 1:1 mirror of VeraContinueWatching.cwDecision / cwKeep in vera/proofs/ContinueWatchingSpec.lean
    cwSpecDecision(item) {
      if (item.activelyWatching) return { keep: true, decision: "keepActive" };
      if (!item.isSeries) return { keep: true, decision: "keepNonSeries" };
      if (!item.hasNewNotif) return { keep: true, decision: "keepNoNotif" };
      if (!item.everWatched) return { keep: false, decision: "dropNeverWatched" };
      if (!item.episodesKnown) return { keep: true, decision: "keepPendingMeta" };
      const regAired = (item.episodes || []).filter((e) => e && e.season > 0 && e.aired);
      let target = null;
      for (const e of regAired) {
        if (!e.watched && e.isNew) {
          if (!target || e.season < target.season || (e.season === target.season && e.episode < target.episode)) target = e;
        }
      }
      if (!target) return { keep: false, decision: "dropNoUnwatchedNew" };
      const earlier = regAired.filter((e) => e.season === target.season && e.episode < target.episode);
      if (earlier.length > 0) {
        return earlier.every((e) => e.watched)
          ? { keep: true, decision: "keepCaughtUpSeason", target }
          : { keep: false, decision: "dropBehindInSeason", target };
      }
      let prevS = null;
      for (const e of regAired) {
        if (e.season < target.season && (prevS === null || e.season > prevS)) prevS = e.season;
      }
      if (prevS === null) return { keep: false, decision: "dropPremiereUnwatched", target };
      const prevEps = regAired.filter((e) => e.season === prevS);
      return prevEps.length > 0 && prevEps.every((e) => e.watched)
        ? { keep: true, decision: "keepNewSeasonPrevWatched", target }
        : { keep: false, decision: "dropPrevSeasonIncomplete", target };
    },
    // Evaluates one Continue Watching entry against the viewer's saved library + watched bitfield + episode list
    continueEval(entry, now = Date.now()) {
      const inner = (entry && entry.libraryItem) || entry || {};
      const id = inner._id || entry._id || entry.id || "";
      const type = inner.type || entry.type || "";
      const isSeries = this.episodic({ type });
      const hasNewNotif = Number(entry && entry.notifications) > 0;
      const progress = Number(entry && entry.progress) || 0;
      if (!id || !isSeries) return { keep: true, decision: "keepNonSeries", id, needMeta: false };
      if (!hasNewNotif) return { keep: true, decision: "keepNoNotif", id, needMeta: false };
      const { items, marks } = this.mine(now);
      const lib = items.get(id) || (entry && entry.libraryItem && entry.libraryItem.state ? entry.libraryItem : null);
      if (!lib) {
        return progress > 0
          ? { keep: true, decision: "keepActive", id, needMeta: false }
          : { keep: true, decision: "keepPendingMeta", id, needMeta: false };
      }
      const st = lib.state || {};
      let activelyWatching = progress > 0;
      if (!activelyWatching) {
        if (this.shared(id)) {
          const own = host.progress.get(id);
          activelyWatching = !!(own && own.t > 0 && !host.progress.finished(own));
        } else {
          activelyWatching = Number(st.timeOffset) > 0;
        }
      }
      if (activelyWatching) return { keep: true, decision: "keepActive", id, needMeta: false };
      const field = this.decode(st.watched);
      const mark = marks.get(id);
      const bits = field ? field.count : 0;
      const marked = this.holds(mark, st, bits);
      const bare = this.bare(st, field);
      const everWatched = Number(st.timesWatched) > 0 || Number(st.overallTimeWatched) > 0 || bits > 0 || marked || bare;
      if (!everWatched) {
        const res = this.cwSpecDecision({ isSeries: true, activelyWatching: false, hasNewNotif: true, everWatched: false, episodesKnown: false, episodes: [] });
        return { ...res, id, needMeta: false };
      }
      const list = this.list(id);
      const rows = list ? list.v : [];
      const minute = Math.floor(now / this.MINUTE);
      let aligned = false, offset = 0, outside = 0;
      if (field && list) {
        const at = rows.findIndex((r) => this.idOf(id, r) === field.anchor);
        if (at >= 0) {
          aligned = true;
          offset = field.length - 1 - at;
          for (let p = 0; p < field.length; p++) {
            if (((field.values[p >> 3] >> (p & 7)) & 1) && (p - offset < 0 || p - offset >= rows.length)) outside++;
          }
        }
      }
      const hasKnownList = !!list && rows.length > 0 && !outside && (aligned || !field || marked || bare);
      if (!hasKnownList) {
        const res = this.cwSpecDecision({ isSeries: true, activelyWatching: false, hasNewNotif: true, everWatched: true, episodesKnown: false, episodes: [] });
        return { ...res, id, needMeta: true, lib };
      }
      const seenAt = (i) => { const p = i + offset; return aligned && p >= 0 && p < field.length && !!((field.values[p >> 3] >> (p & 7)) & 1); };
      const whole = marked ? mark[0] : bare ? Date.parse(st.lastWatched) || now : 0;
      const notifSet = this.notifIds(id);
      const lastWatchedMin = Math.floor((Date.parse(st.lastWatched || "") || 0) / this.MINUTE);
      let lastOut = -1, undated = 0, regCount = 0;
      rows.forEach((r, i) => {
        if (r[0] <= 0) return;
        regCount++;
        if (!r[2]) undated++;
        else if (r[2] <= minute) lastOut = i;
      });
      const loose = regCount > 0 && undated > regCount / 2;
      let totalReg = 0, anyNewMatch = false;
      const episodes = [];
      rows.forEach((r, i) => {
        if (r[0] <= 0) return;
        totalReg++;
        const had = seenAt(i);
        const aired = had || (r[2] ? r[2] <= minute : loose || !!list.ended || i < lastOut);
        const watched = had || (whole > 0 && (r[2] ? r[2] * this.MINUTE <= whole : !marked || !mark[5] || totalReg <= mark[5]));
        const epId = this.idOf(id, r);
        const isNew = notifSet && notifSet.size > 0
          ? notifSet.has(epId)
          : (r[2] > 0 && lastWatchedMin > 0 && r[2] > lastWatchedMin && r[2] <= minute);
        if (aired && isNew) anyNewMatch = true;
        episodes.push({ season: r[0], episode: r[1], aired, watched, isNew });
      });
      // If Stremio says there is a new episode but our cached list predates it (no matching new episode yet)
      // and the cache is older than 5 minutes, keep provisionally while refreshing metadata in the background.
      if (!anyNewMatch && now - (list.at || 0) > 5 * this.MINUTE) {
        const res = this.cwSpecDecision({ isSeries: true, activelyWatching: false, hasNewNotif: true, everWatched: true, episodesKnown: false, episodes: [] });
        return { ...res, id, needMeta: true, forceRefresh: true, lib };
      }
      const res = this.cwSpecDecision({ isSeries: true, activelyWatching: false, hasNewNotif: true, everWatched: true, episodesKnown: true, episodes });
      return { ...res, id, needMeta: false };
    },
    filterContinue(model, s, now = Date.now()) {
      const key = model === "continue_watching_preview" ? "items" : "catalog";
      const arr = s && Array.isArray(s[key]) ? s[key] : null;
      if (!arr || !arr.length) return;
      const kept = [];
      const pending = [];
      const forceIds = new Set();
      const trace = [];
      for (const entry of arr) {
        const r = this.continueEval(entry, now);
        if (r.keep) kept.push(entry);
        if (r.needMeta && r.lib) {
          pending.push(r.lib);
          if (r.forceRefresh) forceIds.add(r.id);
        }
        if (r.decision !== "keepNoNotif" && r.decision !== "keepNonSeries") {
          const ep = r.target ? `S${r.target.season}E${r.target.episode}` : "";
          trace.push(`${r.id}:${r.decision}${ep ? `@${ep}` : ""}`);
        }
      }
      if (kept.length !== arr.length) s[key] = kept;
      if (trace.length) {
        const sigKey = `${this.owner().key}|${model}`;
        const sig = `${arr.length}->${kept.length}|${trace.join(",")}`;
        if (this.cwLogSig.get(sigKey) !== sig) {
          this.cwLogSig.set(sigKey, sig);
          if (this.cwLogSig.size > 20) this.cwLogSig.clear();
          host.log("[vera:cw]", { model, total: arr.length, kept: kept.length, dropped: arr.length - kept.length, decisions: trace.slice(0, 12) });
        }
      }
      if (pending.length) void this.fill(pending, 20, forceIds).catch(() => {});
    },
    // The "watched" of every title in a state of Stremio's, as its page and the apps are given it
    fix(model, s) {
      if (model === "ctx") { this.noteNotifications(s); return; }
      if (!["library", "discover", "board", "search", "meta_details", "continue_watching", "continue_watching_preview", "local_search"].includes(model)) return;
      if (model === "continue_watching" || model === "continue_watching_preview") this.filterContinue(model, s);
      let any = false;
      const look = (o, depth) => {
        if (!o || typeof o !== "object" || depth > 6) return;
        if (Array.isArray(o)) { for (const x of o) look(x, depth + 1); return; }
        const id = o._id || o.id;
        if (typeof id === "string" && typeof o.type === "string" && typeof o.watched === "boolean") {
          if (o.watched && (this.episodic(o) || this.shared(id))) { any = true; if (!this.counts(id, o.type)) o.watched = false; }
          return;
        }
        if (o.content) look(o.content, depth + 1);
        if (o.libraryItem) look(o.libraryItem, depth + 1);
      };
      look(s.catalog, 0);
      look(s.catalogs, 0);
      look(s.items, 0);
      look(s.metaItem, 0);
      if (any) void this.fill([...this.mine().items.values()].filter((i) => host.library.mine(i._id))).catch(() => {});
    },
    // Another account
    forget() {
      this.lists = null;
      this.library = null;
      this.notifs = null;
      this.cwLogSig.clear();
      this.open = null;
      this.fullAt = 0;
      this.accountAt = 0;
      this.busy = null;
      if (this.saving) try { clearTimeout(this.saving); } catch (_) { /* none */ }
      this.saving = null;
      this.triedAt.clear();
      this.decoded.clear();
      this._ofCache.clear();
      this._marksCache = null;
    },

    // A film marked not watched: watched once (its flag stays), or marked so since it was last played
    unmarked(item, marks = null) {
      const st = (item && item.state) || {};
      if (this.episodic(item) || Number(st.timesWatched) > 0) return false;
      const curV = host.viewer.current();
      const activeMarks = marks || this._marksRead(curV && curV.id, true);
      const mark = activeMarks.size ? activeMarks.get(item._id) : undefined;
      return Number(st.flaggedWatched) > 0 || (!!mark && mark[1] === 0 && mark[0] + 1000 >= (Date.parse(st.lastWatched || "") || 0));
    },

    // How much it says about the profile's taste, 0 to 1. A whole film or series 1; a series by how many episodes and how
    // much of it, so one episode of seventy is little and thirty of seventy a lot; left after an episode or two, less
    engagedFrom(item, p, now = Date.now(), marks = null) {
      // (a film marked not watched keeps its flag: nothing is taken from it, its old place neither)
      if (p.kind === "film") return p.watched ? 1 : this.unmarked(item, marks) || p.share < 0.1 ? 0 : 0.3 + 0.6 * p.share;
      if (p.share >= 1) return 1;
      const st = (item && item.state) || {}, duration = Number(st.duration) || 0, overall = Number(st.overallTimeWatched) || 0;
      if (!p.seen) {
        const part = Math.max(p.place, duration ? Math.min(1, overall / duration) : 0);
        return part < 0.1 ? 0 : 0.08 + 0.1 * part;
      }
      const e = Math.min(0.95, 0.15 + 0.55 * Math.min(1, p.seen / 6) + (p.out ? 0.25 * p.share : 0.2 * Math.min(1, p.seen / 5)));
      return this.leftEarly(item, p, now) ? e * 0.5 : e;
    },
    engaged(item, now = Date.now(), marks = null) {
      return this.engagedFrom(item, this.of(item, now, marks), now, marks);
    },
    // An episode or two, six weeks or more ago, with three or more still there
    leftEarly(item, p, now = Date.now()) {
      if (!(p.kind === "series" && p.sure && p.out > 0 && p.seen > 0 && p.seen <= 2 && p.out - p.seen >= 3)) return false;
      const last = Date.parse((item && item.state && item.state.lastWatched) || 0) || 0;
      return last > 0 && now - last >= 45 * this.DAY;
    },
    // The same, as words for the AI's taste summary
    labelFrom(item, p, now = Date.now()) {
      if (p.kind === "film") return p.again ? "rewatched" : p.watched ? "finished" : "in-progress";
      if (p.again) return "rewatched";
      if (p.stage === "finished") return "finished";
      if (p.stage === "caughtUp") return "caught up";
      const of = p.out ? `${p.seen} of ${p.out} episodes` : p.seen ? `${p.seen} episode${p.seen === 1 ? "" : "s"}` : "";
      if (!of || !p.seen) return "in-progress";
      return (this.leftEarly(item, p, now) ? "stopped after " : "in-progress, ") + of;
    },
    label(item, now = Date.now(), marks = null) {
      return this.labelFrom(item, this.of(item, now, marks), now);
    },

    // ---- the lists, kept fresh ----

    busy: null,
    triedAt: new Map(),
    // Whether a title's list is wanted: none yet, its bits can't be laid on it, or it's old
    wants(item, now = Date.now(), force = false) {
      const st = item && item.state;
      if (!st || !this.episodic(item) || !st.lastWatched || typeof item._id !== "string") return false;
      if (!(Number(st.timesWatched) > 0 || st.watched || Number(st.overallTimeWatched) > 0)) return false;
      const list = this.list(item._id), tried = this.triedAt.get(this.listKey(item._id)) || 0;
      if (force) return now - tried >= 5 * this.MINUTE;
      if (now - tried < (list ? 12 : 1) * 3600e3) return false;
      // (no room for more today: those watched longest ago would only push others out)
      if (!list) return now - this.fullAt > this.DAY;
      const field = this.decode(st.watched);
      if (field && !list.v.some((r) => this.idOf(item._id, r) === field.anchor)) return true;
      return now - list.at > (list.ended ? 60 : 3) * this.DAY;
    },
    // Fills in the lists missing for these titles, the last watched first; at most [max] a run, three at a time. For one
    // profile, asked of its own addons: another one on screen ends it there
    fill(items, max = 60, forceIds = null) {
      const metaPort = getMeta();
      if (!metaPort || typeof metaPort.metaItem !== "function") return Promise.resolve();
      const who = this.owner(true).key;
      const now = Date.now(), t = (i) => Date.parse(i.state.lastWatched) || 0;
      const todo = [...items].filter((i) => i && i.state && i.state.lastWatched).sort((a, b) => t(b) - t(a)).slice(0, this.LISTS_MAX)
        .filter((i) => this.wants(i, now, !!(forceIds && forceIds.has(i._id)))).slice(0, max);
      // (one under way for this profile takes these too: another's list would be forgotten)
      if (this.busy && this.busy.who === who) {
        const job = this.busy;
        for (const i of todo) if (job.todo.length < max && !job.todo.some((x) => x._id === i._id)) job.todo.push(i);
        return job.run;
      }
      if (!todo.length) return Promise.resolve();
      const job = { who, todo };
      const still = () => this.busy === job && this.owner().key === who;
      let learned = false;
      const work = async (addons) => {
        for (let i; still() && (i = job.todo.shift());) {
          this.triedAt.set(this.listKey(i._id), Date.now());
          try {
            // (the first addon with its episodes: one can answer without them)
            const meta = await metaPort.metaItem(i.type, i._id, Date.now() + 10000, addons, still, (m) => Array.isArray(m.videos) && m.videos.length > 0);
            if (this.owner(true).key === who && still() && this.learn(meta, Date.now(), t(i))) learned = true;
          } catch (_) { /* asked again later */ }
        }
      };
      this.busy = job;
      job.run = (async () => {
        const addons = await metaPort.metaAddons();
        if (!still()) return;
        await Promise.all([work(addons), work(addons), work(addons)]);
      })().finally(() => {
        if (this.busy !== job) return;
        this.busy = null;
        // (the page's own screens ask Stremio for their state again)
        if (learned) try { host.library.refresh(); } catch (_) { /* the next change */ }
      });
      return job.run;
    },
    // The same, waited for a little while
    async ready(items, ms) {
      if (!(this.busy && this.busy.who === this.owner().key) && ![...items].some((i) => this.wants(i))) return;
      let timer;
      await Promise.race([this.fill(items).catch(() => {}), new Promise((r) => { timer = setTimeout(r, ms); })]);
      clearTimeout(timer);
    },
  };
}
