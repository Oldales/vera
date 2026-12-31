// Deep Stream Picker — implements all PickerSpec.lean sections 1–6 in one cohesive ES module.
// Directly importable in Node tests and synced into dxbi.plugin.js via `node vera/sync-modules.mjs`.

const PICKER_NOT_LISTED = "Not listed (usually English)";
// (a name that ends as a video file does: one copy's own name, for "Wrong video")
const PICKER_VIDEO_FILE = /\.(?:mkv|mp4|avi|m4v|mov|ts|m2ts|webm|wmv|flv|mpg|mpeg)$/i;

const PICKER_NON_ASCII = /[^\x00-\x7F]/;
const PICKER_SMALL_CAPS = /[\u1D00\u0299\u1D04\u1D05\u1D07\uA730\u0262\u029C\u026A\u1D0A\u1D0B\u029F\u1D0D\u0274\u1D0F\u1D18\u0280\uA731\u1D1B\u1D1C\u1D20\u1D21\u028F\u1D22]/g;
const PICKER_SMALL_STR = "\u1D00\u0299\u1D04\u1D05\u1D07\uA730\u0262\u029C\u026A\u1D0A\u1D0B\u029F\u1D0D\u0274\u1D0F\u1D18\u0280\uA731\u1D1B\u1D1C\u1D20\u1D21\u028F\u1D22";
const PICKER_PLAIN_STR = "ABCDEFGHIJKLMNOPRSTUVWYZ";

// Vera: stream labels written in small capitals, superscripts or styled letters are read as plain letters
export function veraFold(text) {
  const s = String(text);
  if (!PICKER_NON_ASCII.test(s)) return s;
  return s.normalize("NFKC").replace(PICKER_SMALL_CAPS, (c) => PICKER_PLAIN_STR[PICKER_SMALL_STR.indexOf(c)]);
}

// Canonical stream usability check (single source of truth across picker, route-health, list view, and downloads).
// A stream is usable if it is not a CAM, not pending/uncached, not a film clip/trailer, and (if torrent) torrents are allowed.
export function isUsableStream(x, torrents = true, opts = null) {
  if (!x) return false;
  if (!torrents && x.torrent) return false;
  const d = x.d;
  if (!d) return !!(opts && opts.allowMissingD);
  return d.source !== "CAM" && !d.pending && !d.clip;
}

// The bitrate a stream states (AIOStreams writes e.g. "19.4 Mbps"), in Mbit/s; 0 = not known.
// The largest Mbit/s or Gbit/s figure stated (never a smaller one, so it can't read too low; Kbit/s
// figures are audio). Unknown when that largest figure is in an audio part of the text ("Audio: 6 Mbps",
// "DTS 1.5 Mbps": an audio word in the same segment, between newlines, |, commas, semicolons or dots),
// or when, with the file's size, it would mean over 6 hours of video.
export function veraRate(text, size) {
  const str = String(text);
  const cut = /[\n|,;\u{B7}\u{2022}]/u;
  let best = 0, audio = false;
  // (not starting inside a bigger number such as "1 024"; "1,024" or "1.024" reads as the larger 1024)
  for (const m of str.matchAll(/(?<![0-9][ .,']?)([0-9]+)(?:[.,]([0-9]+))? *([GMgm])(?:bps|b[/]s|bit[/]s)/g)) {
    const n = m[2] === undefined ? Number(m[1]) : m[2].length === 3 ? Number(m[1] + m[2]) : parseFloat(m[1] + "." + m[2]);
    const v = m[3].toUpperCase() === "G" ? n * 1000 : n;
    if (v <= best) continue;
    const segment = str.slice(0, m.index).split(cut).pop() + m[0] + str.slice(m.index + m[0].length).split(cut)[0];
    best = v;
    audio = /(?:audio|aac|e?ac-?3|dts|truehd|atmos|flac|opus|pcm|dd\+|ddp|dolby digital|\u{1F3B5}|\u{1F3A7})/iu.test(segment);
  }
  if (audio) return 0;
  if (best > 0 && size > 0 && (size * 8) / (best * 1e6) > 6 * 3600) return 0;
  return best;
}

// Parse a Stremio runtime string ("1h 30m", "2h", "140 min", "0.5 min", "30s", "1:30", "58m", or a number of minutes) into seconds.
// Returns { runtimeSec, runtimeKnown, film? } with safe type fallbacks when metadata omits runtime.
export function veraRuntimeSec(meta, video, type) {
  const t = type || (meta && meta.type) || "";
  const parse = (raw) => {
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return Math.round(raw * 60);
    const s = String(raw || "").trim();
    if (!s) return 0;
    const clock = /^(\d+):(\d{1,2})(?::(\d{1,2}))?$/.exec(s);
    if (clock) {
      if (clock[3] !== undefined) return Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
      return t === "movie"
        ? Number(clock[1]) * 3600 + Number(clock[2]) * 60
        : Number(clock[1]) * 60 + Number(clock[2]);
    }
    const hm = /(\d+)\s*h(?:ours?|rs?)?(?:\s*(\d+(?:\.\d+)?)\s*m(?:in(?:utes?)?)?)?/i.exec(s);
    if (hm) return Math.round(Number(hm[1]) * 3600 + (hm[2] ? Number(hm[2]) * 60 : 0));
    const ss = /^(\d+(?:\.\d+)?)\s*(?:s|sec(?:onds?)?)\b/i.exec(s);
    if (ss) return Math.round(Number(ss[1]));
    const mm = /(\d+(?:\.\d+)?)\s*m(?:in(?:utes?)?)?\b/i.exec(s) || /^(\d+(?:\.\d+)?)$/.exec(s);
    return mm ? Math.round(Number(mm[1]) * 60) : 0;
  };
  const valid = (n) => (n >= 30 && n <= 24 * 3600 ? n : 0);
  const sec = valid(parse(video && video.runtime)) || valid(parse(meta && meta.runtime));
  // (REV 146: { film } for veraRateInfo's clip, which only judges a film: its runtime is its own)
  if (sec) return t === "movie" ? { runtimeSec: sec, runtimeKnown: true, film: true } : { runtimeSec: sec, runtimeKnown: true };
  if (t === "movie") return { runtimeSec: 110 * 60, runtimeKnown: false, film: true };
  if (t === "series" || t === "anime") return { runtimeSec: 48 * 60, runtimeKnown: false };
  return { runtimeSec: 0, runtimeKnown: false };
}

// (REV 146) { clip }: a film's trailer, sample or extra, not the film (vera/proofs/PickerSpec.lean Section 6, clipOf):
// a believable stated rate that makes the file run under a quarter of the film, or a size too small for its resolution
// over the whole film. Such a file isn't usable, like a CAM: Play never picks it while a real copy is listed.
export function veraClipOf(film, runtimeKnown, res, sizeMB, stated, runtime) {
  if (!film || !runtimeKnown || !(runtime > 0)) return false;
  const floor = res >= 2160 ? 15 : res >= 1080 ? 5 : res >= 720 ? 3 : 0;
  const statedMax = res >= 2160 ? 1800 : 1200;
  const short = stated > 0 && stated <= statedMax && sizeMB > 0 && sizeMB * 320 < stated * runtime;
  const small = sizeMB > 0 && sizeMB * 80 < floor * runtime;
  return short || small;
}

// Sanity-check an addon's stated bitrate against size/runtime, and estimate when omitted (e.g. a plain torrent addon).
// Never estimates from season-pack sizes without an episode tag.
export function veraRateInfo(text, size, extra) {
  const stated = veraRate(text, size);
  const ex = extra && typeof extra === "object" ? extra : null;
  // (in PickerSpec.lean's units: MB, tenths of a Mbit/s, whole seconds)
  const clip = !!ex && veraClipOf(!!ex.film, !!ex.runtimeKnown, ex.res || 0, size > 0 ? Math.round(size / 1e6) : 0,
    stated > 0 ? Math.round(stated * 10) : 0, ex.runtimeSec > 0 ? Math.round(ex.runtimeSec) : 0);
  const fname = ex && ex.filename ? String(ex.filename) : "";
  const pack = !!(fname && /\b(?:s\d{1,2}(?:[ ._-]*-[ ._-]*s?\d{1,2})?|season[ ._-]?\d+|complete)\b/i.test(fname) &&
    !/\b(?:s\d{1,2}[ ._-]?e\d{1,3}|\d{1,2}x\d{2,3})\b/i.test(fname));
  if (!pack && ex && ex.runtimeSec > 0 && size > 0) {
    const est = (size * 8) / (ex.runtimeSec * 1e6);
    const maxEst = (ex.res || 0) >= 2160 ? 180 : 120;
    if (est > 0.2 && est <= maxEst) {
      if (stated === 0) return { rate: Math.round(est * 10) / 10, rateEst: true, clip };
      // (a clip keeps its stated rate: it is right, the file is short)
      if (ex.runtimeKnown && !clip && (stated < est * 0.45 || stated > est * 2.5)) return { rate: Math.round(est * 10) / 10, rateEst: true, clip };
    }
  }
  return { rate: stated, rateEst: false, clip };
}

// (REV 229) What a stream says its sound is, for a cast device (PickerSpec.lean's Sound): "dts" (DTS or TrueHD, not in
// Google's list for cast devices), "dolby" (only where the TV or its receiver decodes it), "plain" (every cast device
// plays it) or "" when it doesn't say. The hardest to play wins when it names several.
export function veraSoundOf(text) {
  const t = String(text || "").replace(/_/g, " ");
  if (/\bdts(?![a-z])|\bdts[ .:-]?(?:hd|x|ma|es)(?![a-z])|\btrue[ .-]?hd/i.test(t)) return "dts";
  if (/\be?-?ac-?[34](?![a-z0-9])|\bddp(?:a|lus)?(?![a-z])|\bdd\+|\bdd(?:[ .-]?ex)?[ .-]?[257][ .]?[01](?![0-9])|\bdolby[ .-]?(?:digital|atmos|audio|[257][ .][01])|\batmos\b/i.test(t)) return "dolby";
  if (/\b(?:he-?)?aac(?![a-z])|\bopus(?![a-z])|\bmp3\b|\bflac(?![a-z])|\bvorbis\b/i.test(t)) return "plain";
  return "";
}

// What a Dolby Vision stream's name says besides that, for decodesDv. A file's own name that says Dolby Vision is the only one
// asked: a folder, a season pack or an addon's badge may tell of other files. Its last part, after the dash, is who made it.
function veraBesideDv(text, fname) {
  const file = fname.split(/[\\/]/).pop();
  const own = /\b(?:dv|dovi|dolby[ ._-]?vision)\b/i.test(file) ? file.replace(/-[a-z0-9]+(?:\.[a-z0-9]{2,4})?$/i, "") : text;
  const says = own.replace(/\bno[nt]?[ ._-]?hdr\w*|\bdvd[ ._-]?remux\b/gi, " ");
  return { nameSaysHdr: /\b(?:hdr(?:10(?:p(?:lus)?)?)?|hlg)\b/i.test(says), nameSaysRemux: /\b(?:bd|uhd)?remux\b/i.test(says) };
}

// Extra stream traits read with optional filename + runtime metadata (REV 91):
// - webRip: distinguishes re-encoded WEBRip from untouched WEB-DL while letting explicit filename WEB-DL override
//   mislabeled addon badges (e.g. MediaFusion/Peerflix tagging AMZN.WEB-DL-NTb as WEBRip).
// - losslessAudio: TrueHD or DTS-HD MA/X (downmixed on phones, adds 3-6 Mbit/s with no phone benefit).
// - rate / rateEst: runtime-estimated or sanity-checked bitrate.
// - nameSaysHdr / nameSaysRemux: said besides Dolby Vision, for decodesDv (`hdr` and `source` are what the lists show and rank by).
export function veraExtra(text, size, source, res, extra) {
  const ex = extra && typeof extra === "object" ? extra : null;
  const rawFname = ex && ex.filename ? String(ex.filename) : "";
  const fname = rawFname ? veraFold(rawFname) : rawFname;
  let webRip = false;
  if (source === "WEB") {
    if (fname && /\bweb[ ._-]?dl\b/i.test(fname)) webRip = false;
    else if (fname && /\bweb[ ._-]?rip\b/i.test(fname)) webRip = true;
    else if (fname && /\bweb\b/i.test(fname)) webRip = false;
    else webRip = !/\bweb[ ._-]?dl\b/i.test(text) && /\bweb[ ._-]?rip\b/i.test(text);
  }
  const audioText = fname ? text + "\n" + fname : text;
  const losslessAudio = /\b(?:true[ .-]?hd|dts[ .-]?hd|dts[ .-]?(?:ma|x))\b/i.test(audioText);
  const info = veraRateInfo(text, size, ex ? { ...ex, res } : { res });
  return { rate: info.rate, rateEst: info.rateEst, webRip, losslessAudio, sound: veraSoundOf(audioText), clip: info.clip, ...veraBesideDv(audioText, fname) };
}

// Map ISO audio language codes (Stremio profile settings) or language names to describeStream's canonical names
export const VERA_LANG_MAP = {
  en: "English", eng: "English", english: "English",
  ja: "Japanese", jpn: "Japanese", japanese: "Japanese",
  ko: "Korean", kor: "Korean", korean: "Korean",
  es: "Spanish", spa: "Spanish", spanish: "Spanish",
  fr: "French", fra: "French", fre: "French", french: "French",
  de: "German", deu: "German", ger: "German", german: "German",
  it: "Italian", ita: "Italian", italian: "Italian",
  pt: "Portuguese", por: "Portuguese", portuguese: "Portuguese",
  ru: "Russian", rus: "Russian", russian: "Russian",
  hi: "Hindi", hin: "Hindi", hindi: "Hindi",
  zh: "Chinese", zho: "Chinese", chi: "Chinese", chinese: "Chinese",
  ar: "Arabic", ara: "Arabic", arabic: "Arabic",
  pl: "Polish", pol: "Polish", polish: "Polish",
  tr: "Turkish", tur: "Turkish", turkish: "Turkish",
  nl: "Dutch", nld: "Dutch", dut: "Dutch", dutch: "Dutch",
  sv: "Swedish", swe: "Swedish", swedish: "Swedish",
  no: "Norwegian", nor: "Norwegian", norwegian: "Norwegian",
  da: "Danish", dan: "Danish", danish: "Danish",
  fi: "Finnish", fin: "Finnish", finnish: "Finnish",
  cs: "Czech", ces: "Czech", cze: "Czech", czech: "Czech",
  hu: "Hungarian", hun: "Hungarian", hungarian: "Hungarian",
  el: "Greek", ell: "Greek", gre: "Greek", greek: "Greek",
  ro: "Romanian", ron: "Romanian", rum: "Romanian", romanian: "Romanian",
  uk: "Ukrainian", ukr: "Ukrainian", ukrainian: "Ukrainian",
  he: "Hebrew", heb: "Hebrew", hebrew: "Hebrew",
  th: "Thai", tha: "Thai", thai: "Thai",
  vi: "Vietnamese", vie: "Vietnamese", vietnamese: "Vietnamese",
  id: "Indonesian", ind: "Indonesian", indonesian: "Indonesian",
  ta: "Tamil", tam: "Tamil", tamil: "Tamil",
  te: "Telugu", tel: "Telugu", telugu: "Telugu",
  ml: "Malayalam", mal: "Malayalam", malayalam: "Malayalam",
  kn: "Kannada", kan: "Kannada", kannada: "Kannada",
  bn: "Bengali", ben: "Bengali", bengali: "Bengali",
  mr: "Marathi", mar: "Marathi", marathi: "Marathi",
  pa: "Punjabi", pan: "Punjabi", punjabi: "Punjabi",
  gu: "Gujarati", guj: "Gujarati", gujarati: "Gujarati",
  ur: "Urdu", urd: "Urdu", urdu: "Urdu",
};

export function veraDesiredLangs(profile, meta, opts = null) {
  const out = [];
  const add = (raw) => {
    const k = String(raw || "").trim().toLowerCase().split(/[-_]/)[0];
    const name = VERA_LANG_MAP[k];
    if (name && !out.includes(name)) out.push(name);
  };
  const ps = profile && profile.settings ? profile.settings : profile;
  if (ps) { add(ps.audioLanguage); add(ps.secondaryAudioLanguage); }
  const origAudio = opts && opts.originalAudio !== undefined
    ? !!opts.originalAudio
    : (typeof settings !== "undefined" && !!settings && !!settings.veraOriginalAudio);
  if (origAudio && meta) {
    // (Stremio's own title data has no country: the plugin keeps Cinemeta's)
    const country = String(meta.country || (typeof veraCachedCountry === "function" && veraCachedCountry(meta.type, meta.id)) || "").toLowerCase();
    const genres = Array.isArray(meta.genres) ? meta.genres.map((g) => String(g).toLowerCase()) : [];
    const id = String(meta.id || "");
    if (id.startsWith("kitsu:") || id.startsWith("mal:") || genres.includes("anime") || (/\bjapan\b/.test(country) && genres.includes("animation")) || /^\W*japan\b/.test(country)) add("jpn");
    else if (/\bkorea\b/.test(country)) add("kor");
    if (meta.language) for (const part of String(meta.language).split(/[,/]+/)) add(part);
  }
  return out.length ? out : ["English"];
}

// What a stream's label says about how it's made, for what a device fails to play (REV 56): the picture's codec,
// bit depth and HDR kind, the sound's format, 4K. Read from the same folded text describeStream reads.
export function veraTraitsOf(text) {
  const t = String(text || "");
  const out = [];
  const add = (k, re) => { if (re.test(t)) out.push(k); };
  add("hevc", /\b(?:x265|h\.?265|hevc)\b/i);
  add("av1", /\bav1\b/i);
  add("vp9", /\bvp9\b/i);
  add("h264", /\b(?:x264|h\.?264|avc)\b/i);
  add("vc1", /\bvc[ ._-]?1\b/i);
  add("mpeg2", /\b(?:mpeg[ ._-]?2|mpg2)\b/i);
  add("10bit", /\b(?:10[ .-]?bits?|hi10p?|main ?10)\b/i);
  add("dv", /\b(?:dv|dovi|dolby[ .-]?vision)\b/i);
  add("hdr10+", /\bhdr10(?:\+|plus)/i);
  add("atmos", /\batmos\b/i);
  add("truehd", /\btrue[ .-]?hd\b/i);
  add("dts", /\bdts\b/i);
  add("eac3", /(?:\be-?ac-?3\b|\bddp|\bdd\+|dolby digital plus)/i);
  add("opus", /\bopus\b/i);
  add("2160p", /\b(?:2160p|4k|uhd)\b/i);
  return out;
}

// (Track 1) Release groups with a long record of clean, well-made encodes (TRaSH Guides' tiers for films, series and
// anime; only real groups, never a service or a format). A soft tiebreak in compare(), never above resolution, HDR,
// a confirmed episode title or the viewer's own "Prefer streams with".
export const TRUSTED_GROUPS = new Set([
  "framestor", "3l", "cinephiles", "epsilon", "bizkit", "wildcat", "ntb", "flux", "smurf", "mzabi", "kitsune",
  "monolith", "tepes", "deimos", "qxr", "tigole", "ime", "edge2020", "vyndros", "taoe", "sparks", "geckos", "rovers",
  "amiable", "subsplease", "erai-raws", "judas", "ember", "asw", "varyg", "don", "ctrlhd", "hifi", "zq", "cmrg",
  "playweb", "kings", "trolluhd", "beyondhd", "decibel", "sic", "cakes", "ggez", "ggwp", "ethel", "gnome", "rawr",
]);

export function createStreamPicker(deps = {}) {
  const getSettings = typeof deps.getSettings === "function"
    ? deps.getSettings
    : deps.settings
      ? () => deps.settings
      : () => (typeof settings !== "undefined" && settings ? settings : {});
  const getStorage = typeof deps.getStorage === "function"
    ? deps.getStorage
    : deps.storage !== undefined
      ? () => deps.storage
      : () => (typeof localStorage !== "undefined" ? localStorage : null);
  const getWin = typeof deps.getWin === "function"
    ? deps.getWin
    : deps.win !== undefined
      ? () => deps.win
      : () => (typeof window !== "undefined" ? window : null);
  const getLog = typeof deps.log === "function"
    ? () => deps.log
    : () => (typeof log === "function" ? log : null);
  const getVeraLog = typeof deps.getVeraLog === "function"
    ? deps.getVeraLog
    : deps.veraLog !== undefined
      ? () => deps.veraLog
      : () => (typeof globalThis !== "undefined" ? globalThis.veraLog : undefined);
  const getLogName = typeof deps.logName === "function"
    ? () => deps.logName
    : () => (typeof veraLogName === "function" ? veraLogName : null);
  const getLogErrors = typeof deps.getLogErrors === "function"
    ? deps.getLogErrors
    : deps.logErrors !== undefined
      ? () => deps.logErrors
      : () => (typeof VERA_LOG_ERRORS !== "undefined" ? VERA_LOG_ERRORS : null);
  const nowFn = deps.clock && typeof deps.clock.now === "function" ? () => deps.clock.now() : () => Date.now();

  // Vera: the viewer's stream rules (Settings -> Streams), saved and synced like their other choices.
  const _ruleReCache = new Map();
  const veraStreamRules = {
    words(value) {
      if (!value) return [];
      return String(value).split(/[,;\n]+/).map((w) => w.trim()).filter(Boolean).slice(0, 40);
    },
    _regex(word) {
      let re = _ruleReCache.get(word);
      if (re) return re;
      const esc = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      re = word.length >= 4
        ? new RegExp(esc, "iu")
        : new RegExp(`(?:^|[^\\p{L}\\p{N}])${esc}(?=$|[^\\p{L}\\p{N}])`, "iu");
      if (_ruleReCache.size >= 256) _ruleReCache.delete(_ruleReCache.keys().next().value);
      _ruleReCache.set(word, re);
      return re;
    },
    has(word, text) {
      return this._regex(word).test(text);
    },
    text(x) {
      const st = (x && x.st) || {};
      const hints = st.behaviorHints || {};
      return [st.name, st.description, st.title, hints.filename, x && x.hint && x.hint.filename, x && x.addon].filter(Boolean).join("\n");
    },
    // Keep the phone label, local list, picker and resume checks on the same file identity.
    fileName(x) {
      const st = x?.st || {};
      return String(st.behaviorHints?.filename || x?.hint?.filename ||
        String(st.description || st.title || "").split("\n").map((l) => l.trim()).find((l) => l && !/^[👤💾⚙🔎]/u.test(l)) || "").trim();
    },
    blockedFiles() {
      return this.words(getSettings().veraStreamHide).filter((w) => /^file=/i.test(w));
    },
    hidden(x, words = this.words(getSettings().veraStreamHide)) {
      if (!words.length) return false;
      const text = this.text(x);
      const file = this.fileName(x).toLowerCase();
      return words.some((w) => /^file=/i.test(w) ? w.slice(5).toLowerCase() === file : this.has(w, text));
    },
    preferred(x) {
      const s = getSettings();
      const words = this.words(s.veraStreamPrefer);
      if (!words.length) return false;
      const text = this.text(x);
      return words.some((w) => this.has(w, text));
    },
    // A literal file rule avoids hiding unrelated releases that contain the same substring.
    withWrong(value, name) {
      const n = String(name || "").trim();
      if (/[,;\r\n\\/:?]/.test(n) || n.length > 200 || !PICKER_VIDEO_FILE.test(n) ||
          /^(?:video|stream|movie|film|file|episode|index|playlist|master|\d+)$/i.test(n.replace(PICKER_VIDEO_FILE, ""))) return null;
      const rule = "file=" + n;
      const words = this.words(value);
      if (words.some((w) => w.toLowerCase() === rule.toLowerCase())) return value;
      if (words.length >= 40) return null;
      return value ? value + ", " + rule : rule;
    },
    // The streams left once the hidden ones are out ([inPlace]: that list itself, for a list others hold)
    keep(list, inPlace) {
      const words = this.words(getSettings().veraStreamHide);
      if (!words.length) return inPlace ? list : list.slice();
      const kept = list.filter((x) => !this.hidden(x, words));
      if (!inPlace) return kept;
      list.splice(0, list.length, ...kept);
      return list;
    },
    // What the pick may choose from: the preferred ones among stages().eligible when one is ready whenever any is; else [list].
    prefer(list, options = {}) {
      const words = this.words(getSettings().veraStreamPrefer);
      if (!words.length) return list;
      const regexes = words.map((w) => this._regex(w));
      const { limit = Infinity, torrents = true } = options || {};
      const ready = (x) => !!(x && x.d && x.d.instant);
      const pool = veraPick.stages(list, { ...(options || {}), limit, torrents }).eligible;
      const mine = pool.filter((x) => {
        const text = this.text(x);
        for (let i = 0; i < regexes.length; i++) if (regexes[i].test(text)) return true;
        return false;
      });
      if (!mine.length) return list;
      return mine.some(ready) || !pool.some(ready) ? mine : list;
    },
  };

  const veraPick = {
    // What this device failed to play, by what the streams' labels say (REV 56 / REV 144, PickerSpec.lean Section 5, 1:1).
    FAILS_KEY: "vera.playFails2",
    OLD_FAILS_KEY: "vera.playFails",
    FAIL_COUNT: 3,
    FORGIVE_MS: 3 * 86400000,
    FAIL_EXPIRE_MS: 30 * 86400000,
    isUsable: isUsableStream,
    SOURCE: { BluRay: 3, WEB: 3, Remux: 2, HDTV: 1, Other: 0 },
    limit(value) {
      return Number(value) > 0 ? Number(value) : Infinity;
    },
    hasNamesakeOf(options, list) {
      if (options && options.hasNamesake !== undefined) return !!options.hasNamesake;
      return Array.isArray(list) && list.some((x) => !!(x && x.d && x.d.hasNamesake));
    },
    rank(d) {
      return (d.instant ? 1e5 : 0) + d.res * 10 + this.look(d) + this.sourceScore(d) - (d.lesser ? 15000 : 0) + this.rate(d);
    },
    best(list, options) {
      if (!list || !list.length) return undefined;
      if (list.length === 1) return list[0];
      const withNs = options && options.hasNamesake !== undefined ? options : { ...(options || {}), hasNamesake: this.hasNamesakeOf(options, list) };
      if (veraStreamRules.words(getSettings().veraStreamPrefer).length) return this.order(list, withNs)[0];
      const opts = this.rankOpts(withNs);
      const ctx = this._rankCtx(opts);
      let bestItem = list[0];
      let bestKey = this._rankKey(bestItem, ctx);
      for (let i = 1; i < list.length; i++) {
        const cur = list[i];
        const key = this._rankKey(cur, ctx);
        if (this._cmpKeys(key, bestKey, ctx) < 0) {
          bestItem = cur;
          bestKey = key;
        }
      }
      return bestItem;
    },
    // PickerSpec film_pool_solo. A missing alias may need a manual selection.
    filmPool(list) {
      if (!list.some((x) => x?.d?.offTitle)) return list;
      return list.filter((x) => !x?.d?.offTitle);
    },
    // items: [{ hint, d, torrent }]. memory: what this viewer chose last. Returns { item, how } or null.
    choose(items, memory, rawOpts = {}) {
      const optsArg = rawOpts || {};
      const { limit = Infinity, fallback = "best", torrents = true } = optsArg;
      const veraBase = { ...optsArg, limit, torrents, hasNamesake: this.hasNamesakeOf(optsArg, items) };
      const m = memory || null;
      const spoken = m ? this.spokenLangs(m.langs, veraBase, PICKER_NOT_LISTED) : [];
      const veraOpts = spoken.length
        ? { ...veraBase, _desired: undefined, _desiredFor: undefined, desiredLangs: [...new Set([...this.desiredLangs(veraBase), ...spoken])] } : veraBase;
      const langHits = (list) => (spoken.length
        ? list.filter((x) => (x.d.langs || []).some((l) => spoken.some((s) => this.langMatch(l, s))))
        : []);
      items = this.filmPool(veraStreamRules.keep(items));
      // (REV 144, PickerSpec.lean's heardPool and memory_pick_heard)
      const ownLangs = this.desiredLangs(veraBase);
      const foreign = spoken.filter((l) => !ownLangs.some((w) => this.langMatch(l, w)));
      const heard = foreign.length
        ? items.filter((x) => (x.d.langs || []).some((l) => foreign.some((f) => this.langMatch(l, f))))
        : [];
      const heardCap = veraOpts._cap !== undefined ? veraOpts._cap : this.cap();
      if (heard.some((x) => isUsableStream(x, torrents) && this.playable(x.d) && this.capTier(x.d, heardCap) === 2)) items = heard;
      items = veraStreamRules.prefer(items, veraOpts);
      let usable = items.filter((x) => isUsableStream(x, torrents));
      if (!usable.length) return null;
      usable = this.eligible(usable, veraOpts);
      const allowed = usable.filter((x) => x.d.res <= limit);
      const lowest = Math.min(...usable.map((x) => x.d.res));
      let pool = allowed.length ? allowed : usable.filter((x) => x.d.res === lowest);
      if (pool.some((x) => x.d.instant)) pool = pool.filter((x) => x.d.instant);
      // (REV 144, PickerSpec.lean's memoryPick)
      const rankOpts = this.rankOpts(veraOpts);
      const top = this.best(pool, rankOpts);
      if (m && top) {
        const tied = (list) => list.filter((x) => this.headTie(x, top, rankOpts));
        const veraMem = tied(usable);
        const veraRel = this.sameRelease(veraMem, m, (l) => this.best(l, rankOpts), limit, PICKER_NOT_LISTED, veraOpts);
        const ihMatches = m.infoHash ? veraMem.filter((x) => x.hint.infoHash === m.infoHash) : [];
        const fnMatches = !ihMatches.length && m.filename ? veraMem.filter((x) => x.hint.filename === m.filename) : [];
        const bgAll = !ihMatches.length && !fnMatches.length && !veraRel && m.bingeGroup
          ? veraMem.filter((x) => x.hint.bingeGroup === m.bingeGroup) : [];
        const bgLang = bgAll.length && spoken.length ? langHits(bgAll) : [];
        const bgMatches = spoken.length ? (bgLang.length ? bgLang : (langHits(veraMem).length ? [] : bgAll)) : bgAll;
        const same = ihMatches.length ? this.best(ihMatches, rankOpts)
          : fnMatches.length ? this.best(fnMatches, rankOpts)
          : bgMatches.length ? this.best(bgMatches, rankOpts) : null;
        if (same) return { item: same, how: "same" };
        if (veraRel) return veraRel;
        if (m.res > 0) {
          const quality = tied(pool).filter((x) => x.d.res === m.res);
          const provider = m.provider && m.provider !== "Unknown" ? quality.filter((x) => x.d.provider === m.provider) : [];
          if (provider.length) return { item: this.best(provider, rankOpts), how: "similar" };
          if (quality.length) return { item: this.best(quality, rankOpts), how: "similar" };
          if (fallback === "ask" && !usable.some((x) => x.d.res === m.res)) return null;
        }
      }
      return top ? { item: top, how: "best" } : null;
    },
    // What to try if the pick won't play: at most two, each a different release, Dolby Vision last-resort.
    spares(items, picked, options = {}) {
      items = veraStreamRules.keep(items);
      const { limit = Infinity, torrents = true } = options || {};
      const rest = items.filter((x) => x !== picked && isUsableStream(x, torrents) && !x.d.offTitle && x.d.res <= limit);
      const out = [];
      const seen = new Set();
      const keyOf = (x) => this.dedupeKey(x) || (x && x.hint && x.hint.infoHash ? "ih:" + x.hint.infoHash : null);
      const pk = keyOf(picked);
      if (pk) seen.add(pk);
      while (rest.length && out.length < 2) {
        const plain = rest.filter((x) => !x.d.dv);
        const next = this.best(plain.length ? plain : rest, options);
        rest.splice(rest.indexOf(next), 1);
        const nk = keyOf(next);
        if (nk && seen.has(nk)) continue;
        if (nk) seen.add(nk);
        out.push(next);
      }
      return out;
    },
    select(params) {
      return selectPlaybackStreams(params);
    },

    failVersion() {
      const info = this.info();
      if (!info || typeof info !== "object") return "";
      try { return JSON.stringify([info.android || "", info.device || "", info.veraDecoders || null]); } catch (_) { return ""; }
    },
    comboOf(traits) {
      return [...new Set((Array.isArray(traits) ? traits : []).map(String).filter((k) => k && k !== "h264"))].sort();
    },
    // (PickerSpec.lean's effFails: 0 once expired, else the failures less one for every 3 days since the last)
    effFails(e, now = nowFn()) {
      const age = Math.max(0, now - (Number(e && e.t) || 0));
      if (age > this.FAIL_EXPIRE_MS) return 0;
      return Math.max(0, (Number(e && e.f) || 0) - Math.floor(age / this.FORGIVE_MS));
    },
    // (PickerSpec.lean's current: the kinds this version learned; any other version's, or REV 56's labels, start over)
    fails() {
      const ver = this.failVersion();
      const storage = getStorage();
      let v = null;
      try { v = storage ? JSON.parse(storage.getItem(this.FAILS_KEY) || "null") : null; } catch (_) { v = null; }
      try { if (storage && storage.getItem(this.OLD_FAILS_KEY) !== null) storage.removeItem(this.OLD_FAILS_KEY); } catch (_) { /* works without */ }
      const list = v && typeof v === "object" && v.v === ver && Array.isArray(v.kinds) ? v.kinds : [];
      return { v: ver, kinds: list.filter((e) => e && Array.isArray(e.c)).map((e) => ({ ...e, c: this.comboOf(e.c) })).filter((e) => e.c.length) };
    },
    saveFails(store) {
      const storage = getStorage();
      try { if (storage) storage.setItem(this.FAILS_KEY, JSON.stringify(store)); } catch (_) { /* full: works without it */ }
      this.seen = null;
    },
    // (PickerSpec.lean's recordFailure / recordPlayed)
    note(traits, failed, now = nowFn()) {
      const c = this.comboOf(traits);
      const store = this.fails();
      if (failed) {
        if (!c.length) return;
        const live = store.kinds.filter((e) => this.effFails(e, now) > 0);
        const kinds = new Map([[c.join("+"), c]]);
        for (const e of live) {
          const i = e.c.filter((k) => c.includes(k));
          if (i.length >= 2 && !kinds.has(i.join("+"))) kinds.set(i.join("+"), i);
        }
        const credit = (k) => live.reduce((m, e) => (k.every((t) => e.c.includes(t)) ? Math.max(m, this.effFails(e, now)) : m), 0);
        store.kinds = [...[...kinds.values()].map((k) => ({ c: k, f: credit(k) + 1, t: now })), ...live.filter((e) => !kinds.has(e.c.join("+")))];
      } else {
        store.kinds = store.kinds.filter((e) => !e.c.every((k) => c.includes(k)));
      }
      this.saveFails(store);
    },
    // (PickerSpec.lean's failsHere: a kind it has all the traits of, failed three times still counted)
    failsHere(d, now = nowFn()) {
      const store = this.seen || (this.seen = this.fails());
      const kinds = store && Array.isArray(store.kinds) ? store.kinds : [];
      if (!kinds.length || !d || !Array.isArray(d.veraTraits)) return false;
      const traits = d.veraTraits;
      return kinds.some((e) => e.c.every((k) => traits.includes(k)) && this.effFails(e, now) >= this.FAIL_COUNT);
    },
    // "Forget failed stream kinds" (phone Settings): how many kinds were skipped here, then none
    forgetFails(now = nowFn()) {
      const store = this.fails();
      const skipped = store.kinds.filter((e) => this.effFails(e, now) >= this.FAIL_COUNT).length;
      this.saveFails({ v: this.failVersion(), kinds: [] });
      return skipped;
    },
    // "Biggest stream to pick" in Mbit/s; 0 = no limit
    manualCap() { const v = Number(getSettings().veraMaxRate); return v > 0 ? v : 0; },
    // Adaptive connection budget in Mbit/s (REV 92, TV & phone); always read fresh so VPN/Wi-Fi switches take effect at once
    adaptiveCap() {
      if (getSettings().veraAdaptiveRate === false) { this.budgetSeen = null; return 0; }
      try {
        const win = getWin();
        const b = win && win.__dxbiTv && typeof win.__dxbiTv.veraNetBudget === "function" ? win.__dxbiTv.veraNetBudget() : null;
        if (b && typeof b === "object" && typeof b.error === "string") throw { name: b.error };
        const v = Number(b && b.cap);
        this.budgetSeen = b && typeof b === "object" && Number.isFinite(v) && v > 0 ? { cap: v, bucket: String(b.bucket || ""), mbps: Number(b.mbps) || 0 } : null;
        return Number.isFinite(v) && v > 0 ? v : 0;
      } catch (e) {
        this.budgetSeen = null;
        let kind = (e && typeof e.name === "string" && /^[A-Za-z]{1,40}$/.test(e.name) && e.name) || "UnknownError";
        try {
          const errs = getLogErrors();
          if (!errs || !errs.has(kind)) kind = "UnknownError";
        } catch (_) { kind = "UnknownError"; }
        const seen = this.budgetErrors || (this.budgetErrors = new Set());
        if (!seen.has(kind)) {
          seen.add(kind);
          try { const fn = getLog(); if (fn) fn("[vera:cap]", { error: kind, what: "veraNetBudget failed: Biggest stream to pick alone" }); } catch (_) { /* logging only */ }
          try {
            const vl = getVeraLog();
            if (vl && typeof vl.add === "function") vl.add("player", "netError", { error: kind });
          } catch (_) { /* a diagnostic never stands in the way of a pick */ }
        }
        return 0;
      }
    },
    budgetSeen: null,
    budgetErrors: null,
    capSeen: "",
    // (REV 144, fix 3) The hard limit: "Biggest stream to pick" alone.
    cap() { return this.manualCap(); },
    // (REV 144, fix 3) The network's learned limit (Mbit/s, 0 = none): soft, PickerSpec.lean's netTier.
    net() {
      const m = this.manualCap(), a = this.adaptiveCap();
      try {
        const b = this.budgetSeen;
        const sig = [m, a, a && b ? b.bucket : ""].join("|");
        const fn = getLog();
        if (sig !== this.capSeen && fn) {
          this.capSeen = sig;
          fn("[vera:cap]", {
            cap: m, net: a, adaptive: getSettings().veraAdaptiveRate !== false,
            network: b ? b.bucket : null, learnedMbps: b ? b.mbps : null,
            soft: true,
          });
        }
      } catch (_) { /* logging only */ }
      return a;
    },
    // What this device's own decoders can play, as the Android apps report it (deviceInfo().veraDecoders)
    info() {
      if (this.devInfo === undefined) {
        let info = null;
        try {
          const win = getWin();
          info = win && win.__dxbiTv && win.__dxbiTv.deviceInfo ? win.__dxbiTv.deviceInfo() : null;
        } catch (_) { info = null; }
        this.devInfo = info;
      }
      return this.devInfo;
    },
    device() {
      if (this.dev === undefined) {
        const info = this.info();
        this.dev = (info && info.veraDecoders) || null;
      }
      return this.dev;
    },
    isPhone() {
      const info = this.info();
      return !!(info && info.phone === true);
    },
    // (REV 229) On only while a list for a cast device is picked (withCasting): what plays there counts then, not here
    casting: false,
    withCasting(on, pick) {
      const was = this.casting;
      this.casting = !!on;
      try { return pick(); } finally { this.casting = was; }
    },
    // PickerSpec.lean's castTier: 2 for every stream with nothing cast
    castTier(d) {
      if (!this.casting) return 2;
      const s = (d && d.sound) || "";
      return s === "plain" ? 2 : s ? 0 : 1;
    },
    // (PickerSpec.lean's castShows) A picture to pick for a TV. Google's receiver doesn't say what its TV decodes, so this goes by
    // Google's list for cast devices (developers.google.com/cast/docs/media): AV1 is there for the Google TV Streamer alone, which
    // has HEVC too, Dolby Vision for the Chromecast Ultra alone, VC-1 and MPEG-2 for none.
    castShows(d) {
      return !d.dv && !["AV1", "VC-1", "MPEG-2"].includes(d.codec);
    },
    // Whether the stream's picture and, while casting, its sound play where it's to be watched (PickerSpec's playableOn)
    playable(d) {
      return !(this.casting && d.sound === "dts") && this.decodes(d);
    },
    // (PickerSpec.lean's castChoose: how good a pick's language is, 0 for another film, for leaving torrents out)
    castLang(x, memory, options) {
      if (x.d.offTitle) return 0;
      const spoken = memory ? this.spokenLangs(memory.langs, options, PICKER_NOT_LISTED) : [];
      const own = this.desiredLangs(options);
      const foreign = spoken.filter((l) => !own.some((w) => this.langMatch(l, w)));
      if ((x.d.langs || []).some((l) => foreign.some((f) => this.langMatch(l, f)))) return 3;
      return this.langFit(x.d, options).tier + 1;
    },
    // (PickerSpec.lean's decodesDv) A Dolby Vision stream: a remux (Profile 7) or one that says HDR too (mostly Profile 8) has a
    // plain HDR picture under it, which the Android player shows without Dolby Vision. Dolby Vision alone (mostly Profile 5) hasn't.
    // Apps from before dv5, dv7 and dv8 can't do that: for those, as before.
    decodesDv(d, dev) {
      if (![dev.dv5, dev.dv7, dev.dv8].every((x) => typeof x === "boolean")) return dev.dv !== false;
      if (!d.nameSaysHdr && !d.nameSaysRemux) return dev.dv5;
      return (d.nameSaysRemux ? dev.dv7 : dev.dv8) || !(d.res >= 2160 && dev.hevc4k10 === false);
    },
    // (PickerSpec.lean's decodesOn) Whether this device itself can decode it; while casting, only what the TV shows counts:
    // neither this phone's decoders nor what failed on it say anything about that
    decodes(d) {
      if (this.casting) return this.castShows(d);
      const dev = this.device();
      if (!dev) return true;
      if (this.failsHere(d)) return false;
      if (d.dv && !this.decodesDv(d, dev)) return false;
      if (d.codec === "HEVC" && d.res >= 2160 && dev.hevc4k10 === false) return false;
      if (d.codec === "AV1" && dev.av1 === false) return false;
      if (d.codec === "VC-1" && dev.vc1 === false) return false;
      if (d.codec === "MPEG-2" && dev.mpeg2 === false) return false;
      return true;
    },
    // Within the limit (estimated rates get 15% headroom for double-length finales), and playable here
    fits(d, capOverride) {
      const cap = capOverride !== undefined ? capOverride : this.cap();
      return this.playable(d) && this.capTier(d, cap) === 2;
    },
    // (Track 1 / REV 143) PickerSpec.lean's capTier: 2 = within cap (or no cap), 1 = no stated rate, 0 = over cap.
    capTier(d, cap) {
      if (!(cap > 0) || cap === Infinity) return 2;
      const rate = d && d.rate > 0 ? d.rate : 0;
      if (!rate) return 1;
      if (!Number.isFinite(rate) || rate > 1e6) return 0;
      return Math.round(rate * 1e6) * 100 <= Math.round(Math.min(cap, 1e6) * 1e6) * (d.rateEst ? 115 : 100) ? 2 : 0;
    },
    // (REV 143) "Target resolution" (this device only): 0 = Best available, no target
    target() { const v = Number(getSettings().veraTargetRes); return v > 0 ? v : 0; },
    // PickerSpec.lean's targetGroup and targetDist
    targetGroup(t, res) { return !t ? 0 : res === t ? 2 : res > t ? 1 : 0; },
    targetDist(t, res) { return t && res > t ? -res : res; },
    // PickerSpec.lean's settledRes (settled_is_top)
    settledRes(res, limit, target) {
      const t = target !== undefined ? target : this.target();
      return t && t <= limit ? res === t : res >= Math.min(limit, 2160);
    },
    // PickerSpec.lean's quickStart (quick_start_top)
    quickStart(x, limit, options, remembered = false) {
      const d = x && x.d;
      if (remembered || !d || (d.res || 0) > limit || d.multiEp || d.offTitle || d.lesser || this.langFit(d, options).tier !== 1) return false;
      const hasNs = options && options.hasNamesake !== undefined ? !!options.hasNamesake : !!d.hasNamesake;
      if (hasNs && !d.idConfirmed) return false;
      let rules = false, preferred = false;
      try {
        rules = veraStreamRules.words(getSettings().veraStreamPrefer).length > 0;
        preferred = rules && veraStreamRules.preferred(x);
      } catch (_) { rules = false; }
      if (rules && !preferred) return false;
      if (this.capTier(d, this.netOf(options)) !== 2 || this.castTier(d) !== 2) return false;
      return this.settledRes(d.res || 0, limit, options && options._target !== undefined ? options._target : undefined);
    },
    earlySeen: null,
    noteEarly(where, id, x) {
      try {
        const key = where + "|" + this.traceId(id);
        const seen = this.earlySeen || (this.earlySeen = new Set());
        if (seen.has(key)) return;
        seen.add(key);
        while (seen.size > 40) seen.delete(seen.values().next().value);
        const fn = getLog();
        if (fn) fn("[vera:pick]", { where, id: this.traceId(id), early: true, res: (x && x.d && x.d.res) || 0, target: this.target() });
      } catch (_) { /* logging only */ }
    },
    // "My screen shows HDR": Auto asks the system whether the screen is showing HDR
    hdrScreen() {
      const v = getSettings().veraHdrScreen;
      if (v === "yes") return true;
      if (v === "no") return false;
      try {
        const win = getWin();
        return win && typeof win.matchMedia === "function" ? win.matchMedia("(dynamic-range: high)").matches : true;
      } catch (_) { return true; }
    },
    look(d) { return d.dv ? 1 : d.hdr ? 2 : this.hdrScreen() ? 0 : 10; },
    sourceScore(d) {
      const s = d && d.source;
      if (s === "WEB") return d.webRip ? 2.5 : 3;
      return ({ BluRay: 3, Remux: 2, HDTV: 1, Other: 0, CAM: -10 }[s] ?? 0);
    },
    desiredLangs(options) {
      if (options && Array.isArray(options._desired) && options._desiredFor === options.desiredLangs) return options._desired;
      const raw = options && Array.isArray(options.desiredLangs) && options.desiredLangs.length ? options.desiredLangs : null;
      if (!raw) return ["English"];
      const out = [];
      for (const item of raw) {
        const mapped = VERA_LANG_MAP[String(item || "").trim().toLowerCase().split(/[-_]/)[0]] || String(item || "").trim();
        if (mapped && !out.includes(mapped)) out.push(mapped);
      }
      return out.length ? out : ["English"];
    },
    langMatch(a, b) {
      return !!a && !!b && (a === b || a.startsWith(b + " (") || b.startsWith(a + " ("));
    },
    spokenLangs(langs, options, notListed) {
      const explicit = (Array.isArray(langs) ? langs : []).filter((l) => l && l !== notListed && l !== PICKER_NOT_LISTED && l !== "Multi audio" && l !== "Dual audio");
      if (!explicit.length) return [];
      const desired = this.desiredLangs(options);
      const wanted = explicit.filter((l) => desired.some((w) => this.langMatch(l, w)));
      return wanted.length ? wanted : explicit;
    },
    langFit(d, options) {
      const desired = this.desiredLangs(options);
      const explicit = (d && Array.isArray(d.langs) ? d.langs : []).filter((l) => l && l !== PICKER_NOT_LISTED && l !== "Multi audio" && l !== "Dual audio");
      if (!explicit.length) return { tier: 1, extra: 0 };
      const match = (l) => desired.some((w) => this.langMatch(l, w));
      if (explicit.some(match)) return { tier: 1, extra: explicit.filter((l) => !match(l)).length };
      return { tier: 0, extra: explicit.length };
    },
    satBucket(d, options) {
      const r = d && d.rate > 0 ? d.rate : 0;
      if (!r) return 0;
      const phone = this.isPhone();
      const extra = this.langFit(d, options).extra;
      const bloat = (phone && d.losslessAudio ? 3.5 : 0) + extra * 0.6;
      const vRate = Math.max(r * 0.5, r - bloat);
      const mult = d.codec === "AV1" ? 1.45 : d.codec === "HEVC" ? 1.35 : 1;
      const eff = vRate * mult;
      const res = (d && d.res) || 0;
      const ceil = phone
        ? (res >= 2160 ? 20 : res >= 1440 ? 15 : (!res || res >= 1080) ? 11 : res >= 720 ? 5 : 3)
        : (res >= 2160 ? 28 : res >= 1440 ? 20 : (!res || res >= 1080) ? 14 : res >= 720 ? 6 : 3.5);
      return Math.round(Math.min(eff, ceil) / 1.5);
    },
    dedupeKey(x) {
      if (!x) return null;
      const h = x.hint || {};
      if (h.infoHash) return "ih:" + h.infoHash + (Number.isInteger(h.fileIdx) ? ":" + h.fileIdx : "");
      if (h.filename) {
        const rel = this.release(h.filename);
        if (rel) return "rel:" + rel + "|" + ((x.d && x.d.res) || 0) + "|" + ((x.d && x.d.codec) || "") + "|" + Math.round(((x.d && x.d.size) || 0) / 5e8);
        const clean = String(h.filename).toLowerCase().replace(/[^a-z0-9]+/g, "");
        if (clean) return "fn:" + clean;
      }
      return null;
    },
    // The very same file (StreamRetrySpec.lean, section 8, sameFile): its torrent's hash, its number and its name. The hash
    // alone is a whole season pack's, and Stremio's core drops an http link's own infoHash and fileIdx: what is left is the 40
    // hex digits streamHints finds in the address, with no number, and only where an addon writes them there. So without a
    // name there's no telling. A file= rule goes by that name too ("Wrong video").
    mirrorKey(x) {
      if (!x || x.torrent) return null;
      const h = x.hint || {};
      const ih = String(h.infoHash || "").trim().toLowerCase();
      const name = String(x.st?.behaviorHints?.filename || h.filename || "").trim().toLowerCase();
      if (!/^[0-9a-f]{40}$/.test(ih) || /^(.)\1*$/.test(ih) || !name) return null;
      return `ih:${ih}:${Number.isInteger(h.fileIdx) ? h.fileIdx : ""}:${name}`;
    },
    // (sizesAgree: two stated sizes over 1% apart are two files, whatever else is the same)
    mirrorSizesAgree(a, b) {
      const [x, y] = [a, b].map((i) => Number(i?.st?.behaviorHints?.videoSize) || 0);
      return !(x > 0 && y > 0) || 100 * Math.abs(x - y) <= Math.max(x, y);
    },
    mirrorHost(x) {
      const url = x && x.st && x.st.url;
      if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return "";
      try { return new URL(url).host.toLowerCase(); } catch (_) { return ""; }
    },
    // The same file at other hosts, 3 at most: the best copy of each host, those that start at once first.
    mirrors(items, picked, options = {}) {
      if (!picked || picked.torrent) return [];
      const pk = this.mirrorKey(picked);
      const ph = this.mirrorHost(picked);
      if (!pk || !ph) return [];
      const opts = options || {};
      const cap = Math.min(3, Math.max(0, Number.isInteger(opts.max) ? opts.max : 3));
      if (!cap) return [];
      const castOnly = !!(opts.casting || this.casting);
      const castOk = typeof opts.isCastable === "function" ? opts.isCastable : null;
      const pool = veraStreamRules.keep((Array.isArray(items) ? items : []).filter((x) => {
        if (!x || x === picked || x.torrent) return false;
        if (!isUsableStream(x, false) || (x.d && x.d.offTitle)) return false;
        if (this.mirrorKey(x) !== pk || !this.mirrorSizesAgree(picked, x)) return false;
        const mh = this.mirrorHost(x);
        if (!mh || mh === ph) return false;
        if (castOnly && castOk && !castOk(x)) return false;
        return true;
      }));
      if (!pool.length) return [];
      const instant = pool.filter((x) => x.d && x.d.instant);
      const rest = pool.filter((x) => !(x.d && x.d.instant));
      const rankOpts = { ...opts, torrents: false, limit: Infinity };
      const ranked = [...this.order(instant, rankOpts), ...this.order(rest, rankOpts)];
      const out = [];
      const seenHosts = new Set([ph]);
      for (const x of ranked) {
        const mh = this.mirrorHost(x);
        if (!mh || seenHosts.has(mh)) continue;
        seenHosts.add(mh);
        out.push(x);
        if (out.length >= cap) break;
      }
      return out;
    },
    // Device-only diagnostic counts (numbers and booleans only: never URLs, hashes, titles, or addon names).
    mirrorStats(items, picked, mirrorList) {
      const pk = this.mirrorKey(picked);
      const ph = this.mirrorHost(picked);
      const copies = pk ? (Array.isArray(items) ? items : []).filter((x) => x && !x.torrent && this.mirrorKey(x) === pk && this.mirrorHost(x)) : [];
      const hosts = new Set(copies.map((x) => this.mirrorHost(x)).filter(Boolean));
      if (ph) hosts.add(ph);
      const count = Array.isArray(mirrorList) ? mirrorList.length : 0;
      return {
        res: Number(picked && picked.d && picked.d.res) || 0,
        instant: !!(picked && picked.d && picked.d.instant),
        totalCopies: copies.length,
        distinctHosts: hosts.size,
        mirrorCount: count,
        hostsDiff: count > 0,
      };
    },
    trustedGroup(x) {
      const d = x && x.d && typeof x.d === "object" ? x.d : null;
      if (d && typeof d.trustedGroup === "boolean") return d.trustedGroup;
      const found = this.trustedGroupOf(x);
      if (d) d.trustedGroup = found;
      return found;
    },
    trustedGroupOf(x) {
      const h = (x && x.hint) || {};
      const st = (x && x.st) || {};
      const file = String(h.filename || (st.behaviorHints && st.behaviorHints.filename) || "").split(/[\\/]/).pop();
      if (!file) return false;
      const base = file.replace(/\.(?:mkv|mp4|m4v|avi|ts|webm|mov|wmv)$/i, "").trim();
      const names = [];
      const rel = this.release(file);
      if (rel) names.push(rel.split("|")[0]);
      const bare = base.replace(/(?:\s*\[[^\]]*\])+$/, "").trim();
      const dashed = /-([A-Za-z0-9]{1,20}-[A-Za-z0-9]{1,20})$/.exec(bare);
      if (dashed) names.push(dashed[1]);
      const lead = /^\[([^\]]{2,24})\]/.exec(base);
      if (lead) names.push(lead[1].trim());
      const trail = /[[(]([^[\]()]{2,80})[\])]\s*$/.exec(base);
      if (trail) {
        const words = trail[1].trim().split(/[\s.]+/);
        names.push(words[words.length - 1], trail[1].trim());
      }
      return names.some((n) => TRUSTED_GROUPS.has(String(n || "").toLowerCase()));
    },
    // Canonical lexicographic comparator (PickerSpec.lean's rankKey): negative when a ranks ahead of b.
    compare(a, b, options) {
      const head = this.compareHead(a, b, options);
      if (head) return head;
      return this.compareTail(a, b, options);
    },
    // (REV 144) PickerSpec.lean's headKey: every eligibility step, not a lesser copy, target/resolution, netTier, castTier.
    compareHead(a, b, options) {
      const da = (a && a.d) || {}, db = (b && b.d) || {};
      const torrents = !options || options.torrents !== false;
      const ua = isUsableStream(a, torrents, { allowMissingD: true });
      const ub = isUsableStream(b, torrents, { allowMissingD: true });
      let diff = (ub ? 1 : 0) - (ua ? 1 : 0);
      if (diff) return diff;
      // (REV 229, castFilmKey: the right film before a sound the TV plays; with nothing cast the third step always ties)
      diff = (this.decodes(db) ? 1 : 0) - (this.decodes(da) ? 1 : 0);
      if (diff) return diff;
      diff = (da.offTitle ? 1 : 0) - (db.offTitle ? 1 : 0);
      if (diff) return diff;
      diff = (this.playable(db) ? 1 : 0) - (this.playable(da) ? 1 : 0);
      if (diff) return diff;
      const la = this.langFit(da, options), lb = this.langFit(db, options);
      if (lb.tier !== la.tier) return lb.tier - la.tier;
      const limit = options && Number.isFinite(options.limit) && options.limit > 0 ? options.limit : 0;
      if (limit) {
        const ina = (da.res || 0) <= limit, inb = (db.res || 0) <= limit;
        diff = (inb ? 1 : 0) - (ina ? 1 : 0);
        if (diff) return diff;
        if (!ina && !inb) {
          diff = (da.res || 0) - (db.res || 0);
          if (diff) return diff;
        }
      }
      diff = (db.instant ? 1 : 0) - (da.instant ? 1 : 0);
      if (diff) return diff;
      const cap = options && options._cap !== undefined ? options._cap : options && options.cap !== undefined ? options.cap : this.cap();
      if (cap) {
        diff = this.capTier(db, cap) - this.capTier(da, cap);
        if (diff) return diff;
      }
      diff = (da.multiEp ? 1 : 0) - (db.multiEp ? 1 : 0);
      if (diff) return diff;
      const hasNs = options && options.hasNamesake !== undefined ? !!options.hasNamesake : !!(da.hasNamesake || db.hasNamesake);
      if (hasNs) {
        diff = (db.idConfirmed ? 1 : 0) - (da.idConfirmed ? 1 : 0);
        if (diff) return diff;
      }
      diff = (da.lesser ? 1 : 0) - (db.lesser ? 1 : 0);
      if (diff) return diff;
      const target = options && options._target !== undefined ? options._target : this.target();
      diff = this.targetGroup(target, db.res || 0) - this.targetGroup(target, da.res || 0);
      if (diff) return diff;
      diff = this.targetDist(target, db.res || 0) - this.targetDist(target, da.res || 0);
      if (diff) return diff;
      const net = this.netOf(options);
      diff = net ? this.capTier(db, net) - this.capTier(da, net) : 0;
      return diff || this.castTier(db) - this.castTier(da);
    },
    netOf(options) { return options && options._net !== undefined ? options._net : this.net(); },
    headTie(x, top, options) {
      return !!x && !!top && (x === top || this.compareHead(x, top, options) === 0);
    },
    // The tiebreaks after the head (PickerSpec.lean's suffixKey after its target steps)
    compareTail(a, b, options) {
      const da = (a && a.d) || {}, db = (b && b.d) || {};
      const la = this.langFit(da, options), lb = this.langFit(db, options);
      let diff = this.look(db) - this.look(da);
      if (diff) return diff;
      diff = this.sourceScore(db) - this.sourceScore(da);
      if (diff) return diff;
      diff = (db.epTitled ? 1 : 0) - (da.epTitled ? 1 : 0);
      if (diff) return diff;
      if (!da.instant) {
        diff = (db.seeds || 0) - (da.seeds || 0);
        if (diff) return diff;
      }
      diff = this.satBucket(db, options) - this.satBucket(da, options);
      if (diff) return diff;
      if (la.extra !== lb.extra) return la.extra - lb.extra;
      if (this.isPhone()) {
        diff = (da.losslessAudio ? 1 : 0) - (db.losslessAudio ? 1 : 0);
        if (diff) return diff;
      }
      diff = (this.trustedGroup(b) ? 1 : 0) - (this.trustedGroup(a) ? 1 : 0);
      if (diff) return diff;
      if (da.instant) {
        const sa = da.size > 0 ? da.size : 0, sb = db.size > 0 ? db.size : 0;
        diff = (sb ? 1 : 0) - (sa ? 1 : 0);
        if (diff) return diff;
        if (sa && sb && sa !== sb) return sa - sb;
        const ra = da.rate > 0 ? da.rate : 0, rb = db.rate > 0 ? db.rate : 0;
        diff = (rb ? 1 : 0) - (ra ? 1 : 0);
        if (diff) return diff;
        if (ra && rb && ra !== rb) return ra - rb;
      }
      return (db.seeds || 0) - (da.seeds || 0);
    },
    rankOpts(options) {
      let base = options && options._cap !== undefined ? options : { ...(options || {}), _cap: this.cap() };
      if (base._net === undefined) base = { ...base, _net: this.net() };
      if (base._target === undefined) base = { ...base, _target: this.target() };
      return Array.isArray(base._desired) && base._desiredFor === base.desiredLangs
        ? base
        : { ...base, _desired: this.desiredLangs(base), _desiredFor: base.desiredLangs };
    },
    _rankCtx(opts) {
      return {
        opts,
        torrents: !opts || opts.torrents !== false,
        limit: opts && Number.isFinite(opts.limit) && opts.limit > 0 ? opts.limit : 0,
        cap: opts && opts._cap !== undefined ? opts._cap : opts && opts.cap !== undefined ? opts.cap : this.cap(),
        target: opts && opts._target !== undefined ? opts._target : this.target(),
        net: this.netOf(opts),
        isPhone: this.isPhone(),
        hasNamesake: !!(opts && opts.hasNamesake),
      };
    },
    _rankKey(x, ctx) {
      const d = (x && x.d) || {};
      const res = d.res || 0;
      const lf = this.langFit(d, ctx.opts);
      const instant = d.instant ? 1 : 0;
      const size = d.size > 0 ? d.size : 0;
      const rate = d.rate > 0 ? d.rate : 0;
      return {
        usable: isUsableStream(x, ctx.torrents, { allowMissingD: true }) ? 1 : 0,
        decodes: this.decodes(d) ? 1 : 0,
        playable: this.playable(d) ? 1 : 0,
        langTier: lf.tier,
        inLimit: ctx.limit ? (res <= ctx.limit ? 1 : 0) : 1,
        res,
        instant,
        capTier: ctx.cap ? this.capTier(d, ctx.cap) : 0,
        multiEp: d.multiEp ? 1 : 0,
        idConfirmed: ctx.hasNamesake && d.idConfirmed ? 1 : 0,
        offTitle: d.offTitle ? 1 : 0,
        lesser: d.lesser ? 1 : 0,
        tGroup: this.targetGroup(ctx.target, res),
        tDist: this.targetDist(ctx.target, res),
        netTier: ctx.net ? this.capTier(d, ctx.net) : 0,
        castTier: this.castTier(d),
        look: this.look(d),
        srcScore: this.sourceScore(d),
        epTitled: d.epTitled ? 1 : 0,
        seeds: d.seeds || 0,
        sat: this.satBucket(d, ctx.opts),
        langExtra: lf.extra,
        lossless: ctx.isPhone && d.losslessAudio ? 1 : 0,
        trusted: this.trustedGroup(x) ? 1 : 0,
        hasSize: size ? 1 : 0,
        size,
        hasRate: rate ? 1 : 0,
        rate,
      };
    },
    _cmpKeys(a, b, ctx) {
      let diff = b.usable - a.usable; if (diff) return diff;
      diff = b.decodes - a.decodes; if (diff) return diff;
      diff = a.offTitle - b.offTitle; if (diff) return diff;
      diff = b.playable - a.playable; if (diff) return diff;
      diff = b.langTier - a.langTier; if (diff) return diff;
      if (ctx.limit) {
        diff = b.inLimit - a.inLimit; if (diff) return diff;
        if (!a.inLimit && !b.inLimit) { diff = a.res - b.res; if (diff) return diff; }
      }
      diff = b.instant - a.instant; if (diff) return diff;
      if (ctx.cap) { diff = b.capTier - a.capTier; if (diff) return diff; }
      diff = a.multiEp - b.multiEp; if (diff) return diff;
      if (ctx.hasNamesake) { diff = b.idConfirmed - a.idConfirmed; if (diff) return diff; }
      diff = a.lesser - b.lesser; if (diff) return diff;
      diff = b.tGroup - a.tGroup; if (diff) return diff;
      diff = b.tDist - a.tDist; if (diff) return diff;
      if (ctx.net) { diff = b.netTier - a.netTier; if (diff) return diff; }
      diff = b.castTier - a.castTier; if (diff) return diff;
      diff = b.look - a.look; if (diff) return diff;
      diff = b.srcScore - a.srcScore; if (diff) return diff;
      diff = b.epTitled - a.epTitled; if (diff) return diff;
      if (!a.instant) { diff = b.seeds - a.seeds; if (diff) return diff; }
      diff = b.sat - a.sat; if (diff) return diff;
      diff = a.langExtra - b.langExtra; if (diff) return diff;
      if (ctx.isPhone) { diff = a.lossless - b.lossless; if (diff) return diff; }
      diff = b.trusted - a.trusted; if (diff) return diff;
      if (a.instant) {
        diff = b.hasSize - a.hasSize; if (diff) return diff;
        if (a.size && b.size && a.size !== b.size) return a.size - b.size;
        diff = b.hasRate - a.hasRate; if (diff) return diff;
        if (a.rate && b.rate && a.rate !== b.rate) return a.rate - b.rate;
      }
      return b.seeds - a.seeds;
    },
    order(list, options) {
      if (!list || !list.length) return [];
      const withNs = options && options.hasNamesake !== undefined ? options : { ...(options || {}), hasNamesake: this.hasNamesakeOf(options, list) };
      const opts = this.rankOpts(withNs);
      const ctx = this._rankCtx(opts);
      const wrapped = new Array(list.length);
      for (let i = 0; i < list.length; i++) {
        wrapped[i] = { item: list[i], key: this._rankKey(list[i], ctx) };
      }
      wrapped.sort((a, b) => this._cmpKeys(a.key, b.key, ctx));
      const sorted = new Array(wrapped.length);
      for (let i = 0; i < wrapped.length; i++) sorted[i] = wrapped[i].item;
      const pref = veraStreamRules.prefer(sorted, opts);
      if (pref !== sorted && pref.length) {
        const prefSet = new Set(pref);
        return [...pref, ...sorted.filter((x) => !prefSet.has(x))];
      }
      return sorted;
    },
    rate(d) {
      const cap = this.cap();
      const sat = this.satBucket(d);
      return (this.playable(d) ? 0 : -2e5) + (cap && this.fits(d, cap) ? 50000 + sat / 32 : 0);
    },
    within(usable) {
      const playable = usable.filter((x) => this.playable(x.d));
      if (playable.length) usable = playable;
      const cap = this.cap();
      if (!cap) return usable;
      const ready = usable.some((x) => x.d.instant) ? usable.filter((x) => x.d.instant) : usable;
      return this.capPool(ready, cap);
    },
    capPool(list, cap) {
      if (!cap || !list.length) return list;
      const top = Math.max(...list.map((x) => this.capTier(x.d, cap)));
      return list.filter((x) => this.capTier(x.d, cap) === top);
    },
    // (PickerSpec.lean's stages)
    stages(list, options = {}) {
      const opts = options || {};
      const torrents = opts.torrents !== false;
      let usable = (list || []).filter((x) => isUsableStream(x, torrents));
      const decoded = usable.filter((x) => this.decodes(x.d));
      if (decoded.length) usable = decoded;
      usable = this.filmPool(usable);
      const playable = usable.filter((x) => this.playable(x.d));
      if (playable.length) usable = playable;
      const tiers = usable.map((x) => this.langFit(x.d, opts).tier);
      const topLang = tiers.length ? Math.max(...tiers) : 0;
      const langPool = usable.filter((_, i) => tiers[i] === topLang);
      const lim = Number.isFinite(opts.limit) && opts.limit > 0 ? opts.limit : Infinity;
      const allowed = langPool.filter((x) => (x.d.res || 0) <= lim);
      const lowest = langPool.length ? Math.min(...langPool.map((x) => x.d.res || 0)) : 0;
      const pool = allowed.length ? allowed : langPool.filter((x) => (x.d.res || 0) === lowest);
      const ready = pool.some((x) => x.d.instant) ? pool.filter((x) => x.d.instant) : pool;
      const c = opts.cap !== undefined ? opts.cap : opts._cap !== undefined ? opts._cap : this.cap();
      const capped = c ? this.capPool(ready, c) : ready;
      const single = capped.filter((x) => !x.d.multiEp);
      const afterMulti = single.length ? single : capped;
      const hasNs = this.hasNamesakeOf(opts, list);
      const confirmed = hasNs ? afterMulti.filter((x) => x && x.d && x.d.idConfirmed) : [];
      return { ready, eligible: confirmed.length ? confirmed : afterMulti, cap: c || 0 };
    },
    eligible(usable, options = {}) {
      return this.stages(usable, options || {}).eligible;
    },
    mineFitsCap(mine, pool, { limit = Infinity, torrents = true, cap } = {}) {
      const c = cap !== undefined ? cap : this.cap();
      if (!c || !mine || !mine.d) return true;
      const { ready } = this.stages(pool, { limit, torrents, cap: c });
      if (!ready.length) return true;
      const top = Math.max(...ready.map((x) => this.capTier(x.d, c)));
      return this.capTier(mine.d, c) >= top;
    },
    mineFitsEligible(mine, pool, options = {}) {
      if (!mine || !mine.d) return true;
      const opts = options || {};
      const { eligible, cap } = this.stages(pool, opts);
      if (!eligible.length) return true;
      const hasNs = this.hasNamesakeOf(opts, pool);
      const key = (d) => [this.langFit(d, opts).tier, cap ? this.capTier(d, cap) : 2, d.multiEp ? 0 : 1, hasNs ? (d.idConfirmed ? 1 : 0) : 0];
      const mk = key(mine.d), top = key(eligible[0].d);
      for (let i = 0; i < mk.length; i++) if (mk[i] !== top[i]) return mk[i] > top[i];
      return true;
    },
    traceOf(x, options) {
      if (!x || !x.d) return null;
      const d = x.d;
      const cap = options && options._cap !== undefined ? options._cap : options && options.cap !== undefined ? options.cap : this.cap();
      const source = ["BluRay", "WEB", "Remux", "HDTV", "CAM"].includes(d.source) ? (d.source === "WEB" && d.webRip ? "WEBRip" : d.source) : "Other";
      let prefer = false, addon = "";
      try { prefer = !!veraStreamRules.preferred(x); } catch (_) { prefer = false; }
      try { const ln = getLogName(); addon = ln ? ln(String(x.addon || "")) : ""; } catch (_) { addon = ""; }
      return {
        res: d.res || 0, source, rate: d.rate > 0 ? Math.round(d.rate * 10) / 10 : 0, cap: cap || 0, net: this.netOf(options) || 0,
        target: options && options._target !== undefined ? options._target : this.target(),
        playable: this.playable(d), instant: !!d.instant,
        capTier: this.capTier(d, cap), langTier: this.langFit(d, options).tier, multiEp: !!d.multiEp, epTitled: !!d.epTitled,
        trusted: this.trustedGroup(x), prefer, addon, clip: !!d.clip,
      };
    },
    whyAhead(a, b, options) {
      if (!a || !a.d || !b || !b.d) return "none";
      const da = a.d, db = b.d;
      if (this.compare(a, b, options) > 0) {
        try { if (veraStreamRules.preferred(a) && !veraStreamRules.preferred(b)) return "prefer"; } catch (_) { /* by compare() */ }
      }
      const torrents = !options || options.torrents !== false;
      const ua = isUsableStream(a, torrents), ub = isUsableStream(b, torrents);
      if (!!da.clip !== !!db.clip && ua !== ub) return "clip";
      if (ua !== ub || this.decodes(da) !== this.decodes(db)) return "playable";
      if (!!da.offTitle !== !!db.offTitle) return "offTitle";
      if (this.playable(da) !== this.playable(db)) return "playable";
      if (this.langFit(da, options).tier !== this.langFit(db, options).tier) return "lang";
      const limit = options && Number.isFinite(options.limit) && options.limit > 0 ? options.limit : 0;
      if (limit && ((da.res || 0) > limit || (db.res || 0) > limit) && (da.res || 0) !== (db.res || 0)) return "limit";
      if (!!da.instant !== !!db.instant) return "quality";
      const cap = options && options._cap !== undefined ? options._cap : options && options.cap !== undefined ? options.cap : this.cap();
      if (cap && this.capTier(da, cap) !== this.capTier(db, cap)) return "cap";
      if (!!da.multiEp !== !!db.multiEp) return "singleEp";
      const hasNs = options && options.hasNamesake !== undefined ? !!options.hasNamesake : !!(da.hasNamesake || db.hasNamesake);
      if (hasNs && !!da.idConfirmed !== !!db.idConfirmed) return "identity";
      if (!!da.lesser !== !!db.lesser) return "quality";
      if ((da.res || 0) !== (db.res || 0)) {
        const target = options && options._target !== undefined ? options._target : this.target();
        return target ? "target" : "quality";
      }
      const net = this.netOf(options);
      if (net && this.capTier(da, net) !== this.capTier(db, net)) return "net";
      if (this.castTier(da) !== this.castTier(db)) return "playable";
      if (this.look(da) !== this.look(db) || this.sourceScore(da) !== this.sourceScore(db)) return "quality";
      if (!!da.epTitled !== !!db.epTitled) return "epTitled";
      return this.compare(a, b, options) ? "quality" : "none";
    },
    traceId(id) {
      const s = String(id || "");
      return /^(?:tt\d{1,10}|kitsu:\d{1,9}|tmdb:\d{1,9})(?::\d{1,4}:\d{1,5})?$/.test(s) ? s : s ? "other" : "";
    },
    traceSeen: null,
    trace(where, id, how, list, chosen, options, { force = false, ordered = false, pickIdx } = {}) {
      try {
        const all = Array.isArray(list) ? list : [];
        const rest = chosen ? all.filter((x) => x !== chosen) : all;
        const runner = chosen && rest.length ? (ordered ? rest[0] : this.order(rest, options)[0]) : null;
        const info = {
          where, id: this.traceId(id), how: how || null, total: all.length,
          pickIdx: pickIdx !== undefined ? pickIdx : chosen ? all.indexOf(chosen) : -1,
          why: chosen ? (runner ? this.whyAhead(chosen, runner, options) : "none") : null,
          chosen: this.traceOf(chosen, options), runnerUp: this.traceOf(runner, options),
        };
        const fn = getLog();
        if (!fn) return info;
        const sig = JSON.stringify(info);
        const seen = this.traceSeen || (this.traceSeen = new Map());
        const k = where + "|" + info.id;
        if (!force && seen.get(k) === sig) return info;
        seen.delete(k);
        seen.set(k, sig);
        while (seen.size > 40) seen.delete(seen.keys().next().value);
        fn("[vera:pick]", info);
        return info;
      } catch (_) { return null; }
    },
    logPlay(where, id, how, chosen, list, options, { ordered = false, early = false, cap: capAt, net: netAt, target: targetAt } = {}) {
      const info = this.trace(where, id, how, list, chosen, options, { force: true, ordered });
      try {
        const vl = getVeraLog();
        if (!vl || typeof vl.add !== "function" || !chosen || !chosen.d) return info;
        const d = chosen.d;
        const pickHow = ["best", "same", "similar", "manual", "resume", "download", "fallback"].includes(how) ? how : "best";
        const pickReason = how === "same" || how === "similar" ? "ok" : how === "manual" ? "none" : (info && info.why) || "none";
        const file = (chosen.hint && chosen.hint.filename) || (chosen.st && chosen.st.behaviorHints && chosen.st.behaviorHints.filename) || "";
        const target = targetAt !== undefined ? targetAt : options && options._target !== undefined ? options._target : this.target();
        const cap = capAt !== undefined ? capAt : options && options._cap !== undefined ? options._cap : options && options.cap !== undefined ? options.cap : this.cap();
        const net = netAt !== undefined ? netAt : this.netOf(options);
        vl.add("player", "pick", {
          target: target || undefined, cap: cap > 0 ? Math.min(20000, Math.round(cap * 10)) : undefined,
          net: net > 0 ? Math.min(20000, Math.round(net * 10)) : undefined,
          early: early === true || undefined,
          title: String(id || ""), pickHow, pickReason, res: Number.isSafeInteger(d.res) ? d.res : 0, multiEp: !!d.multiEp, epTitled: !!d.epTitled,
          mbps: d.rate > 0 ? Math.min(2000, Math.round(d.rate)) : undefined, items: Array.isArray(list) ? list.length : undefined,
          addon: String(chosen.addon || ""), release: String(file),
        });
      } catch (_) { /* a diagnostic never stands in the way of playing */ }
      return info;
    },
    release(file) {
      const f = String(file || "").replace(/\.(?:mkv|mp4|m4v|avi|ts|webm|mov|wmv)$/i, "").replace(/(?:\s*\[[^\]]*\])+$/, "");
      const g = /-([A-Za-z0-9]{2,20})$/.exec(f);
      if (!g || /^(?:\d+|dl|rip|hd|dv|sdr|hdr\d*|ma|x26[45]|h26[45]|hevc|avc|av1|aac\d*|e?ac3|dts|dtshd|truehd|atmos|flac|opus|l?pcm|ddp?a?\d*|web|webdl|webrip|bluray|remux|hdtv|multi|dual)$/i.test(g[1])) return null;
      const all = ` ${f.slice(0, g.index).replace(/[._()[\]-]+/g, " ")} `;
      const ep = / s\d{1,2} ?e\d{1,3} | \d{1,2}x\d{2,3} /i.exec(all);
      const words = (ep ? all.slice(ep.index + ep[0].length - 1) : all).replace(/ /g, "  ");
      const tag = (re) => ([...words.matchAll(re)].pop() || [])[1] || "";
      const service = tag(/ (AMZN|NF|HMAX|DSNP|ATVP|HULU|PCOK|PMTP|PMNT|STAN|CRAV|SKST|BCORE|FUNI|VRV) /gi) ||
        tag(/ (MAX|iT|NOW|CR)  (?=web)/gi);
      const w = words.replace(/ +/g, " ");
      const kind = / remux /i.test(w) ? "remux" : / (?:blu ?ray|bdrip|brrip) /i.test(w) ? "bluray" : / web ?rip /i.test(w) ? "webrip" : / web(?: ?dl)? /i.test(w) ? "web" : / hdtv /i.test(w) ? "hdtv" : "";
      return `${g[1]}|${service}|${kind}`.toLowerCase();
    },
    sameRelease(usable, m, best, limit, notListed, options) {
      const want = this.release(m.release || m.filename);
      if (!want || (m.res && m.res > limit)) return null;
      const spoken = this.spokenLangs(m.langs, options, notListed);
      const hits = usable.filter((x) => x.d.res <= limit && (!m.res || x.d.res === m.res) &&
        (!spoken.length || (x.d.langs || []).some((l) => spoken.some((s) => this.langMatch(l, s)))) && this.release(x.hint.filename) === want);
      return hits.length ? { item: best(hits), how: "similar" } : null;
    },
  };

  // Cohesive stream selection entrypoint shared by Phone streams, TV/Desktop Quick Play, List View, and Downloads.
  function selectPlaybackStreams({
    items = [],
    videoId = "",
    metaId = "",
    isMovie = false,
    options = {},
    memory = null,
    routeHealth = null,
    resuming = false,
    fromStart = false,
    torrents,
    hints = {},
    casting = false,
  } = {}) {
    const list = Array.isArray(items) ? items : [];
    const h = hints && typeof hints === "object" ? hints : {};
    const mode = h.mode || "playback";
    if (casting && !veraPick.casting) {
      const asked = arguments[0];
      return veraPick.withCasting(true, () => {
        const all = selectPlaybackStreams(asked);
        if (!all.item) return all;
        // (a torrent plays on the phone, never on the TV: the pick without them, when it's no worse, PickerSpec's castChoose)
        const tv = selectPlaybackStreams({ ...asked, torrents: false });
        const memo = asked.isMovie ? null : asked.memory;
        const langOf = (x) => veraPick.castLang(x, memo, all.options);
        return tv.item && (veraPick.decodes(tv.item.d) || !veraPick.decodes(all.item.d)) && langOf(all.item) <= langOf(tv.item) ? tv : all;
      });
    }
    const useTorrents = typeof torrents === "boolean" ? torrents : (options && options.torrents !== undefined ? !!options.torrents : true);
    const hasNamesake = veraPick.hasNamesakeOf(options, list);
    const baseOpts = { ...(options || {}), torrents: useTorrents, hasNamesake };

    if (mode === "download" || mode === "download-small") {
      const base = list.filter((x) => isUsableStream(x, useTorrents) && /^https?:/.test((x.st && x.st.url) || "https:"));
      if (!base.length) {
        const opts = veraPick.rankOpts({ ...baseOpts, _target: 0 });
        return {
          choice: null, item: null, how: null, spares: [], ordered: [], healthyOrdered: [],
          healthy: [], failed: [], shown: [], hidden: [], options: opts,
          cap: opts._cap || 0, net: opts._net || 0, target: 0, canQuickStart: false,
        };
      }
      const hidden = [];
      const kept = [];
      for (const x of base) {
        if (veraStreamRules.hidden(x)) hidden.push(x);
        else kept.push(x);
      }
      // The download fallback may relax word preferences, never an explicit Wrong video rule.
      const blockedFiles = veraStreamRules.blockedFiles();
      const usable = veraPick.filmPool(kept.length ? kept : base.filter((x) => !veraStreamRules.hidden(x, blockedFiles)));
      const opts = veraPick.rankOpts({ ...baseOpts, _target: 0 });
      if (mode === "download-small") {
        let pool = usable;
        const playable = pool.filter((x) => veraPick.playable(x.d));
        if (playable.length) pool = playable;
        const direct = pool.filter((x) => !x.torrent);
        if (direct.length) pool = direct;
        const sharp = pool.filter((x) => x.d.res >= 720);
        if (sharp.length) pool = sharp;
        if (opts.desiredLangs) {
          const tiers = pool.map((x) => veraPick.langFit(x.d, opts).tier);
          const top = Math.max(...tiers);
          const langPool = pool.filter((_, i) => tiers[i] === top);
          if (langPool.length) pool = langPool;
        }
        const single = pool.filter((x) => !x.d.multiEp);
        if (single.length) pool = single;
        const sized = pool.filter((x) => x.d.size > 0);
        const small = sized.length
          ? [...sized].sort((a, b) => a.d.size - b.d.size || veraPick.compare(a, b, opts))[0]
          : [...pool].sort((a, b) => a.d.res - b.d.res || veraPick.compare(a, b, opts))[0];
        const choice = small ? { item: small, how: "download" } : null;
        const ordered = veraPick.order(usable, opts);
        return {
          choice, item: small || null, how: choice ? choice.how : null, spares: [],
          ordered, healthyOrdered: ordered, healthy: usable, failed: [], shown: usable, hidden,
          options: opts, cap: opts._cap || 0, net: opts._net || 0, target: 0, canQuickStart: false,
        };
      }
      const choice = veraPick.choose(usable, null, { ...opts, fallback: "best", torrents: useTorrents });
      const ordered = veraPick.order(usable, opts);
      return {
        choice, item: choice ? choice.item : null, how: choice ? choice.how : null,
        spares: choice ? veraPick.spares(usable, choice.item, opts) : [],
        ordered, healthyOrdered: ordered, healthy: usable, failed: [], shown: usable, hidden,
        options: opts, cap: opts._cap || 0, net: opts._net || 0, target: 0, canQuickStart: false,
      };
    }

    const hidden = [];
    const shown = [];
    for (const x of list) {
      if (veraStreamRules.hidden(x)) hidden.push(x);
      else shown.push(x);
    }
    const isDead = (x) => {
      if (!routeHealth || !videoId) return false;
      const link = x && x.st && x.st.deepLinks && x.st.deepLinks.player;
      if (typeof routeHealth.isFailedRoute === "function") return !!routeHealth.isFailedRoute(videoId, link);
      if (typeof routeHealth.failedRouteOf === "function" && typeof routeHealth.route === "function") {
        const f = routeHealth.failedRouteOf(videoId);
        return !!(f && routeHealth.route(link) === f);
      }
      return false;
    };
    const healthy = [];
    const failed = [];
    for (const x of shown) {
      if (isDead(x)) failed.push(x);
      else healthy.push(x);
    }

    const opts = veraPick.rankOpts(baseOpts);
    const effMemory = isMovie ? null : memory;
    const automatic = veraPick.filmPool(shown);
    const candidates = automatic === shown ? healthy : healthy.filter((x) => !x.d.offTitle);
    let choice = candidates.length ? veraPick.choose(candidates, effMemory, opts) : null;

    const useLastStream = h.useLastStream !== undefined ? !!h.useLastStream : !!routeHealth;
    const effResuming = !fromStart && !!resuming;
    if (useLastStream && routeHealth && typeof routeHealth.find === "function" && videoId) {
      const mineRaw = routeHealth.find(automatic, videoId, useTorrents);
      const mine = mineRaw
        && (effResuming || !choice || !veraStreamRules.preferred(choice.item) || veraStreamRules.preferred(mineRaw) || (mineRaw.d && mineRaw.d.instant && choice.item.d && !choice.item.d.instant))
        && veraPick.mineFitsEligible(mineRaw, healthy, opts)
        && (effResuming || !choice || veraPick.headTie(mineRaw, choice.item, opts))
        // (while casting, resuming too: last time's stream may only have been heard on the phone)
        && (!choice || veraPick.castTier(mineRaw.d) >= veraPick.castTier(choice.item.d))
        ? mineRaw : null;
      const limit = Number.isFinite(opts.limit) && opts.limit > 0 ? opts.limit : Infinity;
      const mineOk = !!mine
        && (((mine.d && mine.d.res) || 0) <= limit || !healthy.some((x) => ((x.d && x.d.res) || 0) <= limit))
        && (veraPick.playable(mine.d) || !healthy.some((x) => veraPick.playable(x.d)));
      if (mineOk && veraPick.mineFitsCap(mine, healthy, { limit, torrents: useTorrents, cap: opts._cap })) {
        choice = { item: mine, how: "same" };
      }
    }

    const healthyOrdered = veraPick.order(healthy, opts);
    const ordered = failed.length ? [...healthyOrdered, ...veraPick.order(failed, opts)] : healthyOrdered;
    const spares = choice ? veraPick.spares(healthy, choice.item, opts) : [];

    const d = choice && choice.item && choice.item.d;
    const limit = Number.isFinite(opts.limit) && opts.limit > 0 ? opts.limit : Infinity;
    const remembered = !!effMemory || !!(routeHealth && typeof routeHealth.remembers === "function" && videoId && routeHealth.remembers(videoId));
    const canQuickStart = !!d && !!d.instant && (d.res || 0) <= limit && veraPick.fits(d, opts._cap)
      && veraPick.quickStart(choice.item, limit, opts, remembered || (choice && choice.how === "similar"));

    return {
      choice,
      item: choice ? choice.item : null,
      how: choice ? choice.how : null,
      spares,
      ordered,
      healthyOrdered,
      healthy,
      failed,
      shown,
      hidden,
      options: opts,
      cap: opts._cap || 0,
      net: opts._net || 0,
      target: opts._target || 0,
      canQuickStart,
    };
  }

  return {
    isUsableStream,
    veraStreamRules,
    veraPick,
    selectPlaybackStreams,
    select: selectPlaybackStreams,
  };
}

const _defaultStreamPicker = createStreamPicker();
export const veraStreamRules = _defaultStreamPicker.veraStreamRules;
export const veraPick = _defaultStreamPicker.veraPick;
export const selectPlaybackStreams = _defaultStreamPicker.selectPlaybackStreams;
