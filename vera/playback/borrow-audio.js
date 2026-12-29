// Languages the playing video doesn't have but another copy of the same episode or film does: what the phone player's
// Audio menu lists under More languages, and the copies whose sound it may borrow (vera/proofs/BorrowAudioSpec.lean; the
// player's part is BorrowRules.kt). What a copy speaks is only what its name says: the player looks inside before using it.

// The language names streams go by (describeStream) and their three-letter codes. region: said apart from the language's
// other kinds, which a file's own track name can tell.
export const VERA_AUDIO_NAMES = {
  English: ["eng"], Italian: ["ita"], French: ["fra"], German: ["deu"], Spanish: ["spa"], "Spanish (Latino)": ["spa", "latin"],
  Russian: ["rus"], Ukrainian: ["ukr"], Hindi: ["hin"], Japanese: ["jpn"], Korean: ["kor"], Chinese: ["zho"],
  Portuguese: ["por"], "Portuguese (Brazil)": ["por", "brazil"], Polish: ["pol"], Dutch: ["nld"], Turkish: ["tur"],
  Swedish: ["swe"], Norwegian: ["nor"], Danish: ["dan"], Finnish: ["fin"], Czech: ["ces"], Slovak: ["slk"], Hungarian: ["hun"],
  Greek: ["ell"], Romanian: ["ron"], Bulgarian: ["bul"], Serbian: ["srp"], Croatian: ["hrv"], Slovenian: ["slv"], Hebrew: ["heb"],
  Arabic: ["ara"], Thai: ["tha"], Vietnamese: ["vie"], Indonesian: ["ind"], Malay: ["msa"], Filipino: ["fil"], Persian: ["fas"],
  Lithuanian: ["lit"], Latvian: ["lav"], Estonian: ["est"],
  Tamil: ["tam"], Telugu: ["tel"], Malayalam: ["mal"], Kannada: ["kan"], Bengali: ["ben"], Marathi: ["mar"], Punjabi: ["pan"],
  Gujarati: ["guj"], Urdu: ["urd"],
};
// Those describeStream has no word for: read from the copy's own text here, so that the order of the streams stays as it is.
// A name of subtitles says nothing about the sound.
const VERA_AUDIO_WORDS = ["Tamil", "Telugu", "Malayalam", "Kannada", "Bengali", "Marathi", "Punjabi", "Gujarati", "Urdu"]
  .map((name) => [name, new RegExp(`\\b${name}\\b(?![\\s._-]*(?:e?subs?|subtitles?|subbed)\\b)`, "i")]);
const MOST_COPIES = 4;
const MOST_SUBTITLE_COPIES = 8;
const NON_MKV_EXT = /\.(?:mp4|m4v|mov|avi|webm|ts|m2ts|wmv|flv|mpg|mpeg)(?:[?#]|$)/i;
const MKV_HINT = /\.mkv(?:[?#]|$)|\bmkv\b/i;
const SUB_HINT = /\b(?:multi[\s._-]*subs?|subs?|subtitled?|ass|ssa|fansub|web[\s._-]*dl|nf|dsnp|atvp|amzn|hmax)\b/i;

// What a copy says it speaks
export function veraAudioSpoken(x) {
  const st = (x && x.st) || {};
  const text = [st.behaviorHints && st.behaviorHints.filename, st.name, st.title, st.description].filter((t) => typeof t === "string").join("\n");
  return [...(x && x.d && Array.isArray(x.d.langs) ? x.d.langs : []), ...VERA_AUDIO_WORDS.filter(([, re]) => re.test(text)).map(([name]) => name)];
}
export const veraAudioSpeaks = (x, name) => veraAudioSpoken(x).includes(name);
export const veraAudioKey = (link) => String(link || "").replace(/^#/, "").split("?")[0];
const veraAudioLink = (x) => (x && x.st && x.st.deepLinks && x.st.deepLinks.player) || "";

// A copy the player may switch to: one it could play, of this very title, that the viewer may watch. [allowed]: the 18+
// check for one copy.
function veraAudioPlays(x, { allowed, torrents }) {
  return !!(x && x.d && veraAudioLink(x)) && (torrents || !x.torrent) && x.d.source !== "CAM" && !x.d.pending && !x.d.clip && !x.d.offTitle && allowed(x);
}

// One whose sound can be read on its own (BorrowAudioSpec `lends`): also a plain link to one file. [marked]: the list says of
// some that they're ready, so one it doesn't say it of may first have to be downloaded by the debrid service, which opening
// its link would start.
function veraAudioLends(x, opts, marked) {
  const url = x && x.st && x.st.url;
  return veraAudioPlays(x, opts) && (x.d.instant || !marked) && !x.torrent && typeof url === "string" && /^https?:\/\//i.test(url) && !/\.(?:m3u8|mpd)(?:[?#]|$)/i.test(url);
}

// [{ name, code, region }], the viewer's own languages first, then by name
export function veraAudioLanguages(items, opts) {
  const { playing, desired = [] } = opts;
  const here = veraAudioKey(playing);
  const found = new Set();
  for (const x of items || []) {
    if (veraAudioKey(veraAudioLink(x)) === here || !veraAudioPlays(x, opts)) continue;
    for (const name of veraAudioSpoken(x)) if (VERA_AUDIO_NAMES[name]) found.add(name);
  }
  const rank = (name) => {
    const at = desired.findIndex((want) => name === want || name.startsWith(want + " ("));
    return at < 0 ? desired.length : at;
  };
  return [...found].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1))
    .map((name) => ({ name, code: VERA_AUDIO_NAMES[name][0], region: VERA_AUDIO_NAMES[name][1] || "" }));
}

// The copies to try for their sound, the likeliest first: from the same kind of release as the video (web releases of one
// length line up, a Blu-ray often runs at another speed), then a middling size: the sound of a very small file is poor, and
// more of a very large one is read when the player is in a hurry.
export function veraAudioCopies(items, name, opts) {
  const here = veraAudioKey(opts.playing);
  const now = (items || []).find((x) => veraAudioKey(veraAudioLink(x)) === here);
  const source = now && now.d ? now.d.source : "WEB";
  const size = (d) => (d.rate > 16 ? 1 : d.rate >= 2 ? 0 : 2);
  const order = (x) => [x.d.source === source ? 0 : 1, size(x.d), x.d.lesser ? 1 : 0, x.d.rate || 99];
  const marked = (items || []).some((x) => x && x.d && x.d.instant);
  const seen = new Set();
  return (items || [])
    .filter((x) => veraAudioKey(veraAudioLink(x)) !== here && veraAudioSpeaks(x, name) && veraAudioLends(x, opts, marked))
    .map((x) => ({ x, by: order(x) }))
    .sort((a, b) => { for (let i = 0; i < a.by.length; i++) if (a.by[i] !== b.by[i]) return a.by[i] - b.by[i]; return 0; })
    .filter(({ x }) => { const key = (opts.dedupe && opts.dedupe(x)) || x.st.url; if (seen.has(key)) return false; seen.add(key); return true; })
    .slice(0, MOST_COPIES)
    .map(({ x }) => {
      const asks = x.st.behaviorHints && x.st.behaviorHints.proxyHeaders && x.st.behaviorHints.proxyHeaders.request;
      const headers = {};
      for (const [k, v] of Object.entries(asks && typeof asks === "object" ? asks : {})) if (v != null) headers[k] = String(v);
      const out = { url: x.st.url, headers };
      if (typeof x.st.infoHash === "string" && /^[0-9a-f]{40}$/i.test(x.st.infoHash) && Number.isInteger(x.st.fileIdx) && x.st.fileIdx >= 0) {
        out.infoHash = x.st.infoHash.toLowerCase();
        out.fileIdx = x.st.fileIdx;
      }
      return out;
    });
}

// Whether a copy is one of [without], the links the player opened and found not to have the language, or the same file
// from another addon
export function veraAudioLacking(items, without, dedupe) {
  const key = (x) => (dedupe && dedupe(x)) || x.st.url;
  const links = Array.isArray(without) ? without : [];
  const keys = new Set((items || []).filter((x) => x && x.st && links.includes(x.st.url)).map(key));
  return (x) => !!(x && x.st) && (links.includes(x.st.url) || keys.has(key(x)));
}

// The copy to play instead when none can lend its sound: in the quality that plays now when there's one, picked as Play
// picks. [choose]: veraPick.choose for a list and options. [lacking]: veraAudioLacking, those that don't have it
// whatever their names say.
export function veraAudioSwitch(items, name, opts) {
  const here = veraAudioKey(opts.playing);
  const now = (items || []).find((x) => veraAudioKey(veraAudioLink(x)) === here);
  const pool = (items || []).filter((x) => !(opts.lacking && opts.lacking(x)) && veraAudioKey(veraAudioLink(x)) !== here && veraAudioSpeaks(x, name) && veraAudioPlays(x, opts) && (!opts.playable || opts.playable(x.d)));
  const same = now && now.d ? pool.filter((x) => x.d.res === now.d.res) : [];
  const list = same.length ? same : pool;
  const picked = list.length ? opts.choose(list) : null;
  return (picked && picked.item) || null;
}

// MKV copies eligible to lend indexed text subtitles and ASS fonts (BorrowSubtitleSpec.lean).
// Excludes known non-MKV containers, uncached copies (when the list marks cached ones), torrents, HLS/DASH,
// CAM/clip/offTitle releases, and anything failing the live 18+ verdict. Returns up to MOST_SUBTITLE_COPIES
// ranked best first: the phone opens at most two that nobody opened yet. [opts.opened]: links it has already read the index
// of (for their sound), which cost it nothing, so they go in front, also of the same file from another addon.
export function veraSubtitleCopies(items, opts) {
  const here = veraAudioKey(opts.playing);
  const now = (items || []).find((x) => veraAudioKey(veraAudioLink(x)) === here);
  const source = now && now.d ? now.d.source : "WEB";
  const marked = (items || []).some((x) => x && x.d && x.d.instant);
  const links = Array.isArray(opts.opened) ? opts.opened : [];
  const opened = (x) => links.includes(x.st.url);
  const seen = new Set();
  const isNotMkv = (x) => {
    const url = (x.st && x.st.url) || "";
    const file = (x.st && x.st.behaviorHints && x.st.behaviorHints.filename) || "";
    if (MKV_HINT.test(file) || MKV_HINT.test(url)) return false;
    return NON_MKV_EXT.test(file) || NON_MKV_EXT.test(url);
  };
  const labelText = (x) => [
    x.st && x.st.behaviorHints && x.st.behaviorHints.filename,
    x.st && x.st.title,
    x.st && x.st.name,
  ].filter(Boolean).join(" ");
  const order = (x) => {
    const text = labelText(x);
    const d = x.d || {};
    const size = d.rate > 16 ? 1 : d.rate >= 1 ? 0 : 2;
    return [
      opened(x) ? 0 : 1,
      d.source === source ? 0 : 1,
      SUB_HINT.test(text) ? 0 : 1,
      MKV_HINT.test(text) || MKV_HINT.test(x.st.url || "") ? 0 : 1,
      size,
      d.lesser ? 1 : 0,
      d.rate || 99,
    ];
  };
  return (items || [])
    .filter((x) => veraAudioKey(veraAudioLink(x)) !== here && veraAudioLends(x, opts, marked) && (opened(x) || !isNotMkv(x)))
    .map((x) => ({ x, by: order(x) }))
    .sort((a, b) => { for (let i = 0; i < a.by.length; i++) if (a.by[i] !== b.by[i]) return a.by[i] - b.by[i]; return 0; })
    .filter(({ x }) => { const key = (opts.dedupe && opts.dedupe(x)) || x.st.url; if (seen.has(key)) return false; seen.add(key); return true; })
    .slice(0, MOST_SUBTITLE_COPIES)
    .map(({ x }) => {
      const asks = x.st.behaviorHints && x.st.behaviorHints.proxyHeaders && x.st.behaviorHints.proxyHeaders.request;
      const headers = {};
      for (const [k, v] of Object.entries(asks && typeof asks === "object" ? asks : {})) if (v != null) headers[k] = String(v);
      return { url: x.st.url, headers };
    });
}
