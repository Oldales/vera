// Shared by the page and Worker. Redact before shortening any diagnostic.
const VERA_LOG_SECRET_FIELD = /(?:authorization|cookie|key|token|secret|password|passphrase|passwd|credentials?|config)$|^(?:pass|pwd|pw)$/i;

// Escapes a text can carry a secret in: JSON/JS \uXXXX and \xXX, HTML entities (named, decimal, hex).
const VERA_LOG_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", commat: "@", period: ".", sol: "/",
  colon: ":", equals: "=", quest: "?", num: "#", percnt: "%", lowbar: "_", hyphen: "-", nbsp: " " };
const VERA_LOG_RE_NON_ASCII = /[^\x00-\x7F]/;
const VERA_LOG_RE_UNESC_HEX = /\\u\{([0-9a-f]{1,6})\}|\\u([0-9a-f]{4})|\\x([0-9a-f]{2})/gi;
const VERA_LOG_RE_UNESC_ENT = /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));?/gi;
const VERA_LOG_RE_UNESC_SLASH = /\\\//g;
const VERA_LOG_RE_UNESC_QUOTE = /\\(["'])/g;
const VERA_LOG_RE_PCT = /(?:%[0-9a-f]{2})+/gi;
const VERA_LOG_RE_PCT_ONE = /%[0-9a-f]{2}/i;
const VERA_LOG_RE_LINKS = /\b[a-z][a-z\d+.-]{0,31}:\/\/[^\s"'<>]*|(?<![\w:/])\/\/[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:[/?#][^\s"'<>]*)?|(?<![\w@.:/%-])(?:[a-z\d-]{1,63}\.){1,8}[a-z]{2,24}(?::\d{1,5})?\/[^\s"'<>]*|(?<![\w.:/-])\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5}(?:[/?#][^\s"'<>]*)?|\/[^\s"'<>]*)|#\/(?:player|addons)\/[^\s"'<>]*|magnet:[^\s"'<>]*/gi;
const VERA_LOG_RE_LINKS_NO_SLASH = /(?<![\w.:/-])\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}(?:[?#][^\s"'<>]*)?|magnet:[^\s"'<>]*/gi;
const VERA_LOG_RE_MAGNET = /^magnet:/i;
const VERA_LOG_RE_MAGNET_HINT = /magnet:/i;
const VERA_LOG_RE_FIELDS1 = /(["']?\b[\w.-]{0,64}(?:authorization|cookie|key|token|secret|password|passphrase|passwd|credentials?|config)["']?[ \t]*[:=][ \t]*)[^\r\n]*/gi;
const VERA_LOG_RE_FIELDS2 = /(["']?\b(?:pass|pwd|pw)["']?[ \t]*[:=][ \t]*)[^\r\n]*/gi;
const VERA_LOG_RE_FIELDS_HINT = /authorization|cookie|key|token|secret|pass|pwd|pw|credential|config/i;
const VERA_LOG_RE_AUTH = /\b(?:Stremio|Bearer|Basic)\s+(?:[\w.+/=-]|\\[ux]|%[0-9a-f]{2}|&[#a-z])[^\s"'<>]*/gi;
const VERA_LOG_RE_AUTH_HINT = /stremio|bearer|basic/i;
const VERA_LOG_RE_JWT = /(?<![\w-])eyJ[\w-]*\.[\w-]+\.[^\s"'<>]*/g;
const VERA_LOG_RE_HEX_ESC = /(?:\\x[0-9a-f]{2}){3,}/gi;
const VERA_LOG_RE_HEX_RUN = /(?<![\w])[0-9a-f]{2}(?:[ :-][0-9a-f]{2}(?![0-9a-f])){2,}|(?<![\w])[0-9a-f]{6,}(?![\w])/gi;
const VERA_LOG_RE_HEX_SEP = /[ :-]/;
const VERA_LOG_RE_HEX_PAIR = /../g;
const VERA_LOG_RE_HEX_X = /\\x/i;
const VERA_LOG_RE_WS_SPLIT = /(\s+)/;
const VERA_LOG_RE_WS = /\s/;
const VERA_LOG_RE_DIGIT = /\d/;
const VERA_LOG_RE_ALPHA = /[A-Za-z]/;
const VERA_LOG_RE_ATTEMPT = /^[g-z]{5}$/;
const VERA_LOG_RE_COMMA = /,\s*/;
const VERA_LOG_TARGETS = new Set([0, 480, 720, 1080, 1440, 2160]);
const VERA_LOG_RE_EMAIL = /[\p{L}\p{N}\p{M}._%+-]{1,64}@[\p{L}\p{N}\p{M}-]{1,63}(?:\.[\p{L}\p{N}\p{M}-]{1,63}){1,8}/gu;
const VERA_LOG_RE_LONG_KEY = /(?<![\w+/-])[A-Za-z\d_+/-]{20,}={0,2}(?![\w+/-])/g;
const VERA_LOG_RE_B64_TOKEN = /(?<![\w+/-])[A-Za-z\d_+/-]{6,}={0,2}(?![\w+/-])/g;
const VERA_LOG_RE_REDACTED_TAG = /\[(?:key|link|magnet)\]/;
const VERA_LOG_RE_ESCAPES = /[\\&%]/;
const VERA_LOG_RE_CTRL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
const VERA_LOG_RE_FORMAT = /\p{Cf}+/gu;
const VERA_LOG_RE_OS_USER = /((?:[A-Za-z]:\\Users\\|\/(?:Users|home)\/))[^\\/\s"'<>]+/g;

function veraLogUnescape(text) {
  let s = text;
  if (s.includes("\\")) {
    s = s.replace(VERA_LOG_RE_UNESC_HEX, (match, braced, four, two) => {
      const code = parseInt(braced || four || two, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : match;
    });
  }
  if (s.includes("&")) {
    s = s.replace(VERA_LOG_RE_UNESC_ENT, (match, dec, hex, name) => {
      if (name) {
        const lower = name.toLowerCase();
        return Object.hasOwn(VERA_LOG_ENTITIES, lower) ? VERA_LOG_ENTITIES[lower] : match;
      }
      const code = dec ? parseInt(dec, 10) : parseInt(hex, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : match;
    });
  }
  if (s.includes("\\")) {
    s = s.replace(VERA_LOG_RE_UNESC_SLASH, "/")
      // (escaped JSON inside a text: {\"password\":\"…\"} is matched as {"password":"…"}, REV 65 review)
      .replace(VERA_LOG_RE_UNESC_QUOTE, "$1");
  }
  return s;
}

// Base64's bytes read as UTF-8 text: atob alone gives one character per byte, so an address in another script
// (α@β.γ) wasn't an address once decoded (round 7 review). Bytes that aren't UTF-8 text aren't looked into.
const veraLogUtf8 = new TextDecoder("utf-8", { fatal: true });
const VERA_LOG_B64_LUT = (() => {
  const lut = new Int8Array(128).fill(-1);
  for (let i = 0; i < 26; i++) { lut[65 + i] = i; lut[97 + i] = 26 + i; }
  for (let i = 0; i < 10; i++) lut[48 + i] = 52 + i;
  lut[43] = 62; lut[45] = 62; // '+' and '-'
  lut[47] = 63; lut[95] = 63; // '/' and '_'
  return lut;
})();
let _veraLogB64Buf = new Uint8Array(256);

function veraLogValidUtf8(buf, len) {
  let i = 0;
  while (i < len) {
    const b0 = buf[i];
    if (b0 < 0x80) { i++; continue; }
    if (b0 >= 0xc2 && b0 <= 0xdf) {
      if (i + 1 >= len || (buf[i + 1] & 0xc0) !== 0x80) return false;
      i += 2;
    } else if (b0 >= 0xe0 && b0 <= 0xef) {
      if (i + 2 >= len) return false;
      const b1 = buf[i + 1], b2 = buf[i + 2];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) return false;
      if ((b0 === 0xe0 && b1 < 0xa0) || (b0 === 0xed && b1 >= 0xa0)) return false;
      i += 3;
    } else if (b0 >= 0xf0 && b0 <= 0xf4) {
      if (i + 3 >= len) return false;
      const b1 = buf[i + 1], b2 = buf[i + 2], b3 = buf[i + 3];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) return false;
      if ((b0 === 0xf0 && b1 < 0x90) || (b0 === 0xf4 && b1 >= 0x90)) return false;
      i += 4;
    } else return false;
  }
  return true;
}

function veraLogDecodeUtf8(buf, len, asciiOnly) {
  if (asciiOnly) {
    if (len <= 64) {
      let s = "";
      for (let i = 0; i < len; i++) s += String.fromCharCode(buf[i]);
      return s;
    }
    let out = "";
    for (let i = 0; i < len; i += 4096) {
      out += String.fromCharCode.apply(null, buf.subarray(i, Math.min(len, i + 4096)));
    }
    return out;
  }
  if (!veraLogValidUtf8(buf, len)) return null;
  try { return veraLogUtf8.decode(buf.subarray(0, len)); } catch { return null; }
}

function veraLogBase64Text(token) {
  const len = token.length;
  let eq = 0;
  if (len > 0 && token.charCodeAt(len - 1) === 61) {
    eq = 1;
    if (len > 1 && token.charCodeAt(len - 2) === 61) eq = 2;
  }
  // Match WHATWG atob() padding rules: padded input must be a multiple of 4, unpadded len % 4 !== 1.
  if (eq > 0 && (len & 3) !== 0) return null;
  const uLen = len - eq;
  if ((uLen & 3) === 1 || uLen === 0) return null;
  const outLen = (uLen * 3) >> 2;
  if (_veraLogB64Buf.length < outLen) _veraLogB64Buf = new Uint8Array(Math.max(outLen, _veraLogB64Buf.length * 2));
  const buf = _veraLogB64Buf;
  const lut = VERA_LOG_B64_LUT;
  let o = 0, i = 0, asciiOnly = true;
  // Streaming UTF-8 validator (closure-free): rejects non-UTF-8 words on the first invalid byte.
  let need = 0, lo = 0x80, hi = 0xbf;
  const full = uLen & ~3;
  while (i < full) {
    const c0 = token.charCodeAt(i), c1 = token.charCodeAt(i + 1), c2 = token.charCodeAt(i + 2), c3 = token.charCodeAt(i + 3);
    if ((c0 | c1 | c2 | c3) > 127) return null;
    const v0 = lut[c0], v1 = lut[c1], v2 = lut[c2], v3 = lut[c3];
    if ((v0 | v1 | v2 | v3) < 0) return null;
    const b0 = (v0 << 2) | (v1 >> 4);
    const b1 = ((v1 & 15) << 4) | (v2 >> 2);
    const b2 = ((v2 & 3) << 6) | v3;
    if ((b0 | b1 | b2) < 0x80 && need === 0) {
      buf[o++] = b0; buf[o++] = b1; buf[o++] = b2;
    } else {
      for (let k = 0; k < 3; k++) {
        const b = k === 0 ? b0 : k === 1 ? b1 : b2;
        if (need === 0) {
          if (b < 0x80) { buf[o++] = b; continue; }
          asciiOnly = false;
          if (b >= 0xc2 && b <= 0xdf) { need = 1; lo = 0x80; hi = 0xbf; }
          else if (b >= 0xe0 && b <= 0xef) { need = 2; lo = b === 0xe0 ? 0xa0 : 0x80; hi = b === 0xed ? 0x9f : 0xbf; }
          else if (b >= 0xf0 && b <= 0xf4) { need = 3; lo = b === 0xf0 ? 0x90 : 0x80; hi = b === 0xf4 ? 0x8f : 0xbf; }
          else return null;
          buf[o++] = b;
        } else {
          if (b < lo || b > hi) return null;
          need--;
          lo = 0x80; hi = 0xbf;
          buf[o++] = b;
        }
      }
    }
    i += 4;
  }
  const rem = uLen - full;
  if (rem >= 2) {
    const c0 = token.charCodeAt(i), c1 = token.charCodeAt(i + 1);
    const c2 = rem === 3 ? token.charCodeAt(i + 2) : 65;
    if ((c0 | c1 | c2) > 127) return null;
    const v0 = lut[c0], v1 = lut[c1], v2 = rem === 3 ? lut[c2] : 0;
    if ((v0 | v1 | v2) < 0) return null;
    const nRem = rem === 3 ? 2 : 1;
    for (let k = 0; k < nRem; k++) {
      const b = k === 0 ? ((v0 << 2) | (v1 >> 4)) : (((v1 & 15) << 4) | (v2 >> 2));
      if (need === 0) {
        if (b < 0x80) { buf[o++] = b; continue; }
        asciiOnly = false;
        if (b >= 0xc2 && b <= 0xdf) { need = 1; lo = 0x80; hi = 0xbf; }
        else if (b >= 0xe0 && b <= 0xef) { need = 2; lo = b === 0xe0 ? 0xa0 : 0x80; hi = b === 0xed ? 0x9f : 0xbf; }
        else if (b >= 0xf0 && b <= 0xf4) { need = 3; lo = b === 0xf0 ? 0x90 : 0x80; hi = b === 0xf4 ? 0x8f : 0xbf; }
        else return null;
        buf[o++] = b;
      } else {
        if (b < lo || b > hi) return null;
        need--;
        lo = 0x80; hi = 0xbf;
        buf[o++] = b;
      }
    }
  }
  if (need !== 0) return null;
  if (asciiOnly) return veraLogDecodeUtf8(buf, o, true);
  try { return veraLogUtf8.decode(buf.subarray(0, o)); } catch { return null; }
}

function veraLogDecodePct(encoded) {
  try { return decodeURIComponent(encoded); }
  catch { return "[encoded]"; }
}
function veraLogDropLink(link) {
  return VERA_LOG_RE_MAGNET.test(link) ? "[magnet]" : "[link]";
}
function veraLogDropWritten(s, known) {
  let out = s;
  // Every branch of VERA_LOG_RE_LINKS requires '/' (with '.', '//', '#/' or 'magnet:') or ':' (with '.' or 'magnet:').
  if (out.includes("/")) {
    if (out.includes(".") || out.includes("//") || out.includes("#/") || (out.includes(":") && VERA_LOG_RE_MAGNET_HINT.test(out))) {
      out = out.replace(VERA_LOG_RE_LINKS, veraLogDropLink);
    }
  } else if (out.includes(":") && (out.includes(".") || VERA_LOG_RE_MAGNET_HINT.test(out))) {
    out = out.replace(VERA_LOG_RE_LINKS_NO_SLASH, veraLogDropLink);
  }
  if (out.includes("eyJ")) out = out.replace(VERA_LOG_RE_JWT, "[key]");
  if (VERA_LOG_RE_AUTH_HINT.test(out)) out = out.replace(VERA_LOG_RE_AUTH, "[key]");
  if ((out.includes(":") || out.includes("=")) && VERA_LOG_RE_FIELDS_HINT.test(out)) {
    out = out.replace(VERA_LOG_RE_FIELDS1, "$1[key]").replace(VERA_LOG_RE_FIELDS2, "$1[key]");
  }
  for (let i = 0; i < known.length; i++) {
    if (out.includes(known[i])) out = out.replaceAll(known[i], "[key]");
  }
  return out;
}
function veraLogEncodedSecret(token, decoded, known, depth) {
  if (decoded === null) return token;
  const clean = veraLogRedactCore(decoded, known, depth - 1);
  if (clean === decoded) return token;
  if (clean.includes("[email]")) return "[email]";
  return VERA_LOG_RE_REDACTED_TAG.test(clean) ? "[key]" : token;
}
function veraLogHexDecode(token, bytes, known, depth) {
  const n = bytes.length;
  const buf = new Uint8Array(n);
  let asciiOnly = true;
  for (let i = 0; i < n; i++) {
    const b = parseInt(bytes[i], 16);
    if (b >= 0x80) asciiOnly = false;
    buf[i] = b;
  }
  const decoded = veraLogDecodeUtf8(buf, n, asciiOnly);
  return decoded === null ? token : veraLogEncodedSecret(token, decoded, known, depth);
}
function veraLogRedactCore(raw, known, depth) {
  // Strip invisible Unicode format/zero-width chars before matching so bob\u200b@gmail.com or split secrets cannot evade redaction.
  const stripped = VERA_LOG_RE_NON_ASCII.test(raw) ? raw.replace(VERA_LOG_RE_FORMAT, "").normalize("NFKC") : raw;
  const normalized = stripped;
  let text = veraLogDropWritten(normalized, known);
  const beforeDecode = text;
  if (depth > 0 && text.length >= 6) {
    if (text.includes("\\x") || text.includes("\\X")) {
      text = text.replace(VERA_LOG_RE_HEX_ESC, token => veraLogHexDecode(token, token.slice(2).split(VERA_LOG_RE_HEX_X), known, depth));
    }
    text = text.replace(VERA_LOG_RE_HEX_RUN, token => {
      const bytes = VERA_LOG_RE_HEX_SEP.test(token) ? token.split(VERA_LOG_RE_HEX_SEP) : token.length % 2 === 0 ? token.match(VERA_LOG_RE_HEX_PAIR) : null;
      return bytes ? veraLogHexDecode(token, bytes, known, depth) : token;
    });
  }
  // Inspect each written token before decoded whitespace can split its hidden URL or credential.
  // Splitting once also avoids rescanning long words from every position.
  if (VERA_LOG_RE_ESCAPES.test(text)) {
    text = text.split(VERA_LOG_RE_WS_SPLIT).map(token => {
      if (!VERA_LOG_RE_ESCAPES.test(token)) return token;
      for (let i = 0; i < 6; i++) {
        const pct = token.includes("%") ? token.replace(VERA_LOG_RE_PCT, veraLogDecodePct) : token;
        const decoded = veraLogUnescape(pct);
        if (decoded === token) break;
        if (decoded.includes("/") || decoded.includes(":")) {
          const link = VERA_LOG_RE_LINKS.exec(decoded);
          VERA_LOG_RE_LINKS.lastIndex = 0;
          if (link) return veraLogDropLink(link[0]);
        }
        if (VERA_LOG_RE_WS.test(decoded) && veraLogDropWritten(decoded, known) !== decoded) return "[key]";
        token = decoded;
      }
      return token.includes("%") && VERA_LOG_RE_PCT_ONE.test(token) ? "[encoded]" : token;
    }).join("");
  }
  if (text !== beforeDecode || beforeDecode !== normalized) text = veraLogDropWritten(text, known);
  // (any script: viewer@exämple.test is an address too, REV 65 review)
  if (text.includes("@")) text = text.replace(VERA_LOG_RE_EMAIL, "[email]");
  if (text.includes("Users\\") || text.includes("/Users/") || text.includes("/home/")) {
    text = text.replace(VERA_LOG_RE_OS_USER, "$1[user]");
  }
  // (a key from 20 characters when it mixes letters and digits, as debrid keys do; a long plain word stays)
  if (text.length >= 20) {
    text = text.replace(VERA_LOG_RE_LONG_KEY, token => token.length >= 24 || (VERA_LOG_RE_DIGIT.test(token) && VERA_LOG_RE_ALPHA.test(token)) ? "[key]" : token);
  }
  if (depth <= 0 || text.length < 6) return text;
  return text.replace(VERA_LOG_RE_B64_TOKEN, token => veraLogEncodedSecret(token, veraLogBase64Text(token), known, depth));
}

// depth bounds the number of nested Base64 or hex encodings we inspect.
function veraLogRedact(value, secrets = [], depth = 3) {
  const known = [];
  if (Array.isArray(secrets)) {
    for (let i = 0; i < secrets.length; i++) {
      const s = secrets[i];
      if (typeof s === "string") {
        const t = s.trim();
        if (t.length >= 8) known.push(t);
      }
    }
  }
  return veraLogRedactCore(String(value ?? ""), known, depth);
}

// Keep line breaks and tabs in reports. Replace controls a terminal could act on.
function veraLogReportText(text, secrets) {
  const redacted = veraLogRedact(text, secrets);
  const plain = redacted.replace(VERA_LOG_RE_CTRL, " ").replace(VERA_LOG_RE_FORMAT, "");
  return plain === redacted ? plain : veraLogRedact(plain, secrets);
}

function veraLogFingerprint(kind, text) {
  // (REV 67 review: a title and the place in it are kept, so two viewings, or two places in one, stay two entries
  // instead of the later one replacing the earlier. Other numbers still fold)
  const normalized = text.toLowerCase().replace(/\b(?:tt\d{1,10}|kitsu:\d{1,9}|tmdb:\d{1,9})(?::\d{1,4}:\d{1,5})?\b|\bat \d{1,2}(?::\d\d){1,2}(?: of \d{1,2}(?::\d\d){1,2})?|\bin [\w$.-]{1,64}:\d{1,7}(?::\d{1,8})?(?: < [\w$.-]{1,64}:\d{1,7}(?::\d{1,8})?){0,2}|\bcode -?\d+\b|\bon 20\d\d-\d\d-\d\d\b|\b[\da-f]{8,}\b|\d+/g,
    match => /^(?:code |at |in |on |tt|kitsu:|tmdb:)/.test(match) ? match : "#").replace(/\s+/g, " ").trim();
  return kind + ":" + normalized;
}

// What an automatic entry may say: a fixed message for its kind and code, then details each checked against a fixed
// list or a range. The page builds its queue's text with these, and Vera's server builds the stored text again with
// the same ones from the codes alone: nothing an app, an addon or a server wrote reaches the log (round 7 review).
const VERA_LOG_MESSAGES = {
  player: { failed: "Player stream failed", mpv: "mpv stream failed", ios: "iOS player stream failed",
    trying: "Trying another stream", played: "Replacement played", retryFailed: "Replacement failed before playback",
    closed: "Replacement closed before playback", offered: "Offered another app after player failure",
    chooser: "External player chooser opened",
    // (REV 88: a streamed playback that started slowly, stalled or reconnected; a day's streamed playbacks on a phone)
    trouble: "Playback trouble", daily: "Streamed playbacks",
    // (Track A: what Vera decided, once per Play, direct resume or AI stream-check batch, never per list refresh:
    // fixed words and numbers only, never a file's name, a link or an addon's text)
    pick: "Picked stream", resume: "Direct resume", aiCheck: "AI stream check",
    // (REV 143: "Adapt to connection speed": a stall that lowered a network's limit, the learned speeds forgotten, and
    // the learner itself failing; never one per stall that changed nothing)
    netLowered: "Connection limit lowered", netForgot: "Learned speeds forgotten", netError: "Connection speed learning failed" },
  crash: { native: "Android uncaught exception", renderer: "WebView renderer crashed", webview: "WebView too old to start" },
  search: { addon: "Addon error", timeout: "Addon timed out", none: "No addon answered the search",
    slow: "Search still waiting", settled: "Search settled", request: "Search request failed" },
  home: { failed: "Home did not load", slow: "Home still loading",
    // (REV 67: a title just watched that Continue Watching doesn't show, with what the phone's library says of it)
    missing: "Continue Watching is missing the title just watched" },
  library: { load: "Library load failed", search: "Library search failed",
    // (REV 67: what changed a title's place, and Stremio's library sync)
    pulled: "Library updated from Stremio", syncFailed: "Library sync with Stremio failed",
    watched: "Marked as watched", unwatched: "Marked as not watched", dismissed: "Removed from Continue Watching",
    // (Stremio's core had the title on the check 3 s after a miss)
    refreshed: "Continue Watching had it a few seconds later" },
  sync: { failed: "Sync request failed", http: "Sync HTTP failure", offline: "Sync request did not reach the server" },
  update: { failed: "Update failed", check: "Update check failed", download: "Update download failed",
    noRelease: "Update check: no release response" },
  page: { rejection: "Unhandled rejection", console: "Console error", error: "Page error",
    // (REV 148 / Track B P2-4: corrupt localStorage key recovered at startup; fixed key names only, never stored values)
    storageRecovered: "Corrupt local storage reset on startup" },
  // (REV 148 / Track B P2-2: signed-in profile stayed settled with empty addons after bounded retries)
  addons: { empty: "Profile addons stayed empty after retries" },
  // (REV 120: how long things take, vera/sync/log-client.js startOperation and observePageTimings)
  timing: { summary: "Operation timing", waiting: "Operation still waiting", failed: "Operation failed" },
  // (REV 145: the watch party, dxbi.plugin.js watchParty's note(): joining, the relays, the host, following the host's
  // title, waits, the page not running, and the page closing a player. Never a name, the code or a message)
  party: { started: "Watch party started", joined: "Joined a watch party", left: "Left the watch party",
    removed: "Removed from the watch party", connected: "Watch party connected", relaysDown: "Watch party lost every relay",
    relaysBack: "Watch party relays back", hostChanged: "Watch party host changed", peerLost: "Watch party member went quiet",
    follow: "Followed the host's title", noStream: "No stream found for the host's title",
    overtaken: "Following the host called off", followFailed: "Following the host failed",
    closedPlayer: "Page closed the player during a watch party", leftTitle: "Left the watch party's title",
    paused: "Paused everyone for someone loading", gaveUp: "Stopped waiting for someone loading",
    late: "Watch party page didn't run" },
};
// (REV 120) What a timed operation may be called, fixed names only: never a link, an id or anything typed. The phone
// engine's bridge calls (dxbi-engine.js, ops), one of them on one of Stremio's models ("load board"), a dx.bi call by its
// method ("phone.billboard", every one the phone's Kotlin names), a kind of page request, and the app's own waits.
// Anything else is "other operation"
const VERA_LOG_OPERATIONS = new Set([
  "watch", "get", "load", "unload", "dispatch", "loadRange", "library", "watched", "videoWatched", "dismiss",
  "addonInstall", "addonUninstall", "addonFromUrl", "updateSettings", "signIn", "signOut", "play", "veraResume",
  "veraSearch", "veraTimings", "veraPing", "resumeSync", "dx", "route", "go", "settings", "saveSetting", "other operation",
  "sync request", "catalog request", "metadata request", "stream request", "subtitle request", "manifest request",
  "image load", "script load", "media load", "web request", "page load", "UI thread busy",
  "first stream", "streams ready",
  // (REV 121: the page didn't run for a while, paused or stuck, as the call under way waited)
  "page not running",
  // (measured by the phone's native code: VeraOpTimes.kt)
  "engine start", "bridge timeout", "plugin load timeout", "Home wait for addons", "Home first row", "Home rows", "title details",
  "search first result", "search results", "AI search lists", "profile switch", "native catalog request", "native metadata request",
  "native stream request", "native subtitle request", "native manifest request", "native TMDB request",
  "native web request", "native image load",
  "phone.airing", "phone.billboard", "phone.download", "phone.downloadOption", "phone.forYou", "phone.layout",
  "phone.party.join", "phone.party.leave", "phone.party.rejoin", "phone.party.say", "phone.party.start",
  "phone.party.state", "phone.play", "phone.stats", "phone.statsDecadeTitles", "phone.statsDeleteAll",
  "phone.statsDeleteLine", "phone.statsHide", "phone.statsHistory", "phone.statsRemoveImport", "phone.statsSetOpinion",
  "phone.statsStory", "phone.statsV3", "phone.streams", "phone.veraAddViewer",
  "phone.veraAiringLater", "phone.veraAllow", "phone.veraAvatarShows", "phone.veraBillboardEnabled",
  "phone.veraBillboardLater", "phone.veraBillboardSeconds", "phone.veraCalledOff", "phone.veraChooseViewer",
  "phone.veraContinueDismiss", "phone.veraDecide", "phone.veraForYouSignal", "phone.veraFreshen", "phone.veraHide",
  "phone.veraIllustrated", "phone.veraKnownAges", "phone.veraLastLink", "phone.veraLibrarySearch", "phone.veraLibraryCategories", "phone.veraSaveLibraryCategories", "phone.veraLocked",
  "phone.veraMoodCreate", "phone.veraMoodDelete", "phone.veraMoodFavorite", "phone.veraMoodPin",
  "phone.veraAdultContent", "phone.veraAudioElsewhere", "phone.veraAudioFrom", "phone.veraSeekPreviewCopies", "phone.veraSubtitleCopies", "phone.veraPrepareSwitch", "phone.veraMoodRestore", "phone.veraMoodRows", "phone.veraMoodSearchConsent", "phone.veraMoodSeeds",
  "phone.veraMoodSuggestions",
  "phone.veraMoodUpdate", "phone.veraMoodsState", "phone.veraMore", "phone.veraMoreOverlay", "phone.veraNewForYou",
  "phone.veraPinCheck", "phone.veraPinRight", "phone.veraProfiles", "phone.veraRemoveProfile", "phone.veraSaveLayout",
  "phone.veraSaveProfile", "phone.veraSaveProfilePhoto", "phone.veraSavedLink", "phone.veraSearchBrowse",
  "phone.veraSearchCancel", "phone.veraSearchConfig", "phone.veraSearchGenres", "phone.veraSearchList",
  "phone.veraSearchMarks", "phone.veraSearchPrefs", "phone.veraSearchSpotlight", "phone.veraSearchWatched",
  "phone.veraForgetPlayFails", "phone.veraContinueAsGuest", "phone.veraSetParentPin", "phone.veraSkipGaps", "phone.veraSoftRefresh", "phone.veraStreamWrong", "phone.veraStremioPin", "phone.veraSubtitleStart",
  "phone.veraDeleteData", "phone.veraSyncServer", "phone.veraSyncVault", "phone.veraUnlock", "phone.veraUpgradeBillboard", "phone.viewers", "report.preview",
  // (REV 123 / Share v2: Share your setup)
  "phone.veraShareState", "phone.veraShareOptions", "phone.veraShareCode", "phone.veraShareCodeState", "phone.veraShareApprove",
  "phone.veraShareDeny", "phone.veraShareCancel", "phone.veraShareKeep", "phone.veraShareStop", "phone.veraShareLeave",
  "phone.veraSharePeek", "phone.veraShareTake", "phone.veraShareClaim", "phone.veraShareClaimState", "phone.veraShareDisconnect",
  "phone.veraShareIncomingKeepOff", "phone.veraShareStep", "phone.veraShareSync",
  "report.send",
]);
const VERA_LOG_MODEL_OPS = ["get", "load", "unload", "dispatch", "loadRange"];
const VERA_LOG_MODELS = ["board", "discover", "library", "meta_details", "search", "ctx", "player", "installed_addons",
  "remote_addons", "addon_details", "streaming_server", "continue_watching_preview", "local_search", "data_export"];
function veraLogOperation(value) {
  if (typeof value !== "string" || value.length > 60) return false;
  if (VERA_LOG_OPERATIONS.has(value)) return true;
  const [op, model, more] = value.split(" ");
  return more === undefined && VERA_LOG_MODEL_OPS.includes(op) && VERA_LOG_MODELS.includes(model);
}
// (REV 120) Why a bridge call failed: the engine's own errors (dxbi-engine.js), each a fixed phrase here. One that ends
// in a name is kept without it
const VERA_LOG_REASONS = ["no title open", "that isn't this title's", "that addon isn't in the list any more",
  "that addon isn't installed", "dx.bi needs this addon", "That isn't an addon link", "Remote addons must use HTTPS",
  "Couldn't load an addon from that link", "The addon didn't answer", "not a player link", "not a page address",
  "dx.bi didn't load in time", "dx.bi has no", "unknown op", "Stremio didn't answer",
  // (REV 143: why the learned connection speeds were forgotten)
  "after an update", "from Settings", "unreadable",
  // (REV 145: why the page closed a player during a watch party)
  "route left"];
const veraLogReason = message => typeof message === "string" ? VERA_LOG_REASONS.find(reason => message === reason ||
  message.startsWith(reason + " ")) : undefined;
// (REV 120) What a Stremio video error's code means (stremio-video's error list, in web.stremio.com's main.js, checked
// 2026-11-30): Player's console error is the error the video gave, { code, message, critical }
const VERA_LOG_VIDEO_CODES = {
  1: "unknown error", 2: "stream not supported", 3: "stream failed to load", 60: "device can't convert the stream",
  70: "external subtitles failed to load", 80: "fetch aborted", 81: "download failed", 82: "decoding failed",
  83: "video not supported", 90: "YouTube player failed to load", 91: "YouTube invalid parameter",
  92: "YouTube can't play in HTML5", 93: "YouTube video not found", 94: "YouTube video not embeddable",
  100: "Chromecast message unreadable", 101: "Chromecast message not sent",
};
const VERA_LOG_ERRORS = new Set(["TypeError", "ReferenceError", "SyntaxError", "RangeError", "NetworkError", "AbortError",
  "IllegalStateException", "IllegalArgumentException", "NullPointerException", "OutOfMemoryError",
  "SecurityException", "IOException", "SocketTimeoutException", "UnknownHostException", "RuntimeException",
  // (round 6 review: an Android crash of these kinds said only "code …")
  "ClassCastException", "IndexOutOfBoundsException", "ArrayIndexOutOfBoundsException", "ConcurrentModificationException",
  "DeadObjectException", "ForegroundServiceStartNotAllowedException", "NumberFormatException", "UnsupportedOperationException",
  "KotlinNullPointerException", "UninitializedPropertyAccessException", "NoSuchElementException", "TransactionTooLargeException",
  "BadTokenException", "ActivityNotFoundException", "StackOverflowError", "ConnectException", "SSLException",
  // (a page error's own type, as an error passed to console.error or a rejection carries it, and the browser's
  // DOMException names; an addon's answer Stremio's core couldn't read: REV 85)
  "URIError", "EvalError", "AggregateError", "NotAllowedError", "InvalidStateError", "NotSupportedError", "NotFoundError",
  "SecurityError", "QuotaExceededError", "TimeoutError", "DataCloneError", "InvalidAccessError", "EncodingError",
  "NotReadableError", "UnexpectedResponse",
  // (REV 143: the fixed kind for a connection-learning error of any other name, and the learner's JSON failure)
  "UnknownError", "JSONException"]);
// (REV 85) What a console error said first, when it's one of these fixed labels: the ones Stremio's own web app
// (web.stremio.com's main.js, checked 2026-11-26) and dx.bi TV start their console.error calls with. dx.bi and Vera
// never call console.error, so a page's "Console error" entries are Stremio's. Anything else is left out.
const VERA_LOG_LABELS = ["Video", "Player", "HTMLVideo", "withHTMLSubtitles", "VVideo with HTML Subtitles",
  "Tizen player with HTML Subtitles", "Error destroying video", "SW update check failed", "SW registration failed",
  "Shell", "ChromecastTransport", "Failed to initialize core", "Failed to parse message", "Failed to parse external url",
  "Failed to parse addon url", "Failed to encode stream", "Failed to send command to iFrame", "Failed to load iFrame",
  "Error enabling fullscreen", "React Router caught the following error during render", "[dx.bi TV] plugin crashed",
  "[dxbi]"];
// (the traits a release can have: veraTraitsOf's, and the native app's copy of them, VeraCrashLog.kt, in their order)
const VERA_LOG_TRAITS = ["hevc", "av1", "vp9", "h264", "vc1", "mpeg2", "10bit", "dv", "hdr10+", "atmos", "truehd", "dts", "eac3", "opus", "2160p"];
const VERA_LOG_STREAMS = ["torrent", "local", "http", "url", "external"];
const veraLogInt = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max ? value : undefined;
// (REV 67) A title as Stremio names it: an IMDb, Kitsu or TMDB id, an episode's season and number after it. The id
// alone, never a name an addon wrote; the reader looks the name up.
const VERA_LOG_TITLE = /^(?:tt\d{1,10}|kitsu:\d{1,9}|tmdb:\d{1,9})(?::\d{1,4}:\d{1,5})?$/;
// (REV 67) Where in the code a crash or a page error came from: up to three file:line places, innermost first. A
// script only by the names Vera's pages run (a page error's text is anyone's: a name made up in it never gets in,
// REV 67 review); a Kotlin or Java file by a name of letters alone, as the app's own are
// (REV 189: dxbi-desktop.js, the computer's core hub its preload runs, by the name it now runs under)
const VERA_LOG_SCRIPTS = ["dxbi.plugin.js", "dxbi-tv.js", "dxbi-engine.js", "dxbi-desktop.js", "vera-brand.js", "main.js", "worker.js"];
// (REV 85) Stremio's own scripts are one line each (main.js is 10 MB): a place in them is a column too, file:line:column
const VERA_LOG_BUNDLES = ["main.js", "worker.js"];
// Vera's own scripts that each app runs its own build of (vera/build-bundles.mjs, since REV 105): a place in one is a
// line of that build (the entry's "build") with its column, as joined statements can share a line; one from an
// unbuilt copy is the source's line
const VERA_LOG_BUILT = ["dxbi.plugin.js", "dxbi-tv.js", "dxbi-engine.js", "dxbi-desktop.js"];
const VERA_LOG_BUILDS = ["mobile", "tv", "desktop"];
const VERA_LOG_SOURCE = /^[A-Z][A-Za-z]{0,48}\.(?:kt|java)$/;
// (REV 189) An app version, "2.38.18900": each entry carries the one it happened on, so repeats on two versions stay
// two rows (the page and the server fold only within one version)
const VERA_LOG_RE_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}$/;
function veraLogVersion(value) {
  return typeof value === "string" && VERA_LOG_RE_VERSION.test(value) ? value : undefined;
}
function veraLogWhere(value) {
  if (typeof value !== "string" || value.length > 200) return undefined;
  const places = value.split(" < ");
  return places.length <= 3 && places.every(place => {
    const at = /^(.+?):(\d{1,7})(?::(\d{1,8}))?$/.exec(place);
    return at && (at[3] !== undefined ? VERA_LOG_BUNDLES.includes(at[1]) || VERA_LOG_BUILT.includes(at[1])
      : VERA_LOG_SCRIPTS.includes(at[1]) || VERA_LOG_SOURCE.test(at[1]));
  }) ? value : undefined;
}
// (REV 189) What a page error was about, from the message the browser's script engine wrote. V8's reading/setting
// messages include the runtime key value, even for obj[key], so discard it. V8's "is not a function / iterable /
// constructor" names the value itself when a built-in calls it (new Int32Array(1).map("Name"), Reflect.construct),
// so those keep only the problem too. JavaScriptCore's "evaluating" and "(In '…')" messages show the source
// expression. Keep a source name only if it passes veraLogSymbol.
const VERA_LOG_PROBLEMS = {
  "not defined": s => s + " is not defined",
  "used before set": s => s + " used before it was set",
  "not a function": s => s + " is not a function",
  "not iterable": s => s + " is not iterable",
  "not a constructor": s => s + " is not a constructor",
  "read of undefined": s => "reading " + s + " of undefined",
  "read of null": s => "reading " + s + " of null",
  "set of undefined": s => "setting " + s + " of undefined",
  "set of null": s => "setting " + s + " of null",
};
// A name is kept only when the message came with a real engine error of the type the engine throws for it (the
// caller checks the error object, never the page's text), so a message some code wrote itself keeps only the problem.
// [pattern, fixed problem prefix, source name group, group to append to the problem, allow a path, engine's type]
const VERA_LOG_MISSING = [
  [/^Cannot read propert(?:y|ies) of (undefined|null) \(reading '.*'\)$/s, "read of ", 0, 1, false],
  [/^Cannot read property '.*' of (undefined|null)$/s, "read of ", 0, 1, false],
  [/^Cannot set propert(?:y|ies) of (undefined|null) \(setting '.*'\)$/s, "set of ", 0, 1, false],
  [/^Cannot set property '.*' of (undefined|null)$/s, "set of ", 0, 1, false],
  [/^(undefined|null) is not an object \(evaluating '(.*)'\)$/s, "read of ", 2, 1, true, "TypeError"],
  [/^(.+) is not defined$/s, "not defined", 1, 0, false, "ReferenceError"],
  [/^Can't find variable: (.+)$/s, "not defined", 1, 0, false, "ReferenceError"],
  [/^Cannot access '(.*)' before initialization\.?$/s, "used before set", 1, 0, false, "ReferenceError"],
  [/^Cannot access uninitialized variable\.?$/, "used before set", 0, 0, false],
  // (JavaScriptCore: the source expression comes first, then the value in "(In '…', '…' is …)": the first match)
  [/^(.+?) is (not a function|not iterable|not a constructor)\. \(In '.*\)$/s, "", 1, 2, true, "TypeError"],
  // (V8: a built-in that calls a value names the value, and the engine's own words end the message: the last match)
  [/^(.+) is (not a function|not iterable|not a constructor)\b/s, "", 0, 2, false],
];
const VERA_LOG_RE_CODE_PART = /^[A-Za-z_$][\w$]{0,47}$/;
const VERA_LOG_RE_HEX8 = /[0-9a-f]{8,}/i;
function veraLogSymbol(value, path = true) {
  if (typeof value !== "string" || value.length > 120) return undefined;
  const parts = value.split(".");
  if (parts.length > (path ? 5 : 1)) return undefined;
  for (const part of parts) {
    if (!VERA_LOG_RE_CODE_PART.test(part) || VERA_LOG_RE_HEX8.test(part)) return undefined;
    let digits = 0;
    for (const c of part) if (c >= "0" && c <= "9") digits++;
    if (digits > 3) return undefined;
  }
  return value;
}
// The problem and its name from an error's message: { problem, symbol }, either may be missing. `engine`: the type of
// the real error object the message came on ("TypeError", "ReferenceError"), else nothing and no name is kept
function veraLogMissing(message, engine) {
  if (typeof message !== "string") return {};
  const text = message.trim();
  for (const [pattern, problem, symbolAt, problemAt, path, type] of VERA_LOG_MISSING) {
    const m = pattern.exec(text);
    if (!m) continue;
    const named = problemAt ? problem + m[problemAt] : problem;
    const symbol = symbolAt && type && engine === type ? veraLogSymbol(m[symbolAt], path) : undefined;
    return symbol ? { problem: named, symbol } : { problem: named };
  }
  return {};
}
// (REV 67) What a title's entry in the phone's library said, for "missing": fixed words only
const VERA_LOG_STATES = ["not in library", "no place saved", "removed", "hidden", "watched", "other profile", "shown",
  // (REV 67 review: the row resumes another episode; Vera's own filters leave out a title Stremio has)
  "other episode", "filtered"];
// (REV 67) What a player's error code means: Android's player (ExoPlayer, 1000 and up) and a web page's video (1 to 4)
const VERA_LOG_PLAYER_CODES = {
  1: "aborted", 2: "network error", 3: "couldn't decode", 4: "format not supported",
  1000: "unspecified", 1001: "remote error", 1002: "behind live window", 1003: "timed out", 1004: "runtime check failed",
  2000: "input/output error", 2001: "connection failed", 2002: "connection timed out", 2003: "wrong content type",
  2004: "bad HTTP status", 2005: "file not found", 2006: "no permission", 2007: "cleartext not permitted",
  2008: "read past the end",
  // (a cast's own, Cast.kt: 2190 went on from the video's own link, maybe without its sound)
  2100: "the cast device refused it", 2104: "the cast device couldn't play it", 2190: "cast through the phone failed",
  3001: "container malformed", 3002: "manifest malformed", 3003: "container not supported", 3004: "manifest not supported",
  4001: "decoder failed to start", 4002: "decoder query failed", 4003: "decoding failed", 4004: "format beyond the device",
  4005: "format not supported", 4006: "decoder taken away",
  5001: "audio output failed to start", 5002: "audio output write failed",
  5003: "audio offload write failed", 5004: "audio offload failed to start",
  6000: "DRM error", 6001: "DRM scheme not supported", 6002: "DRM provisioning failed", 6003: "DRM content error",
  6004: "DRM license failed", 6005: "DRM not allowed", 6006: "DRM system error", 6007: "DRM device revoked",
  6008: "DRM license expired",
};
// (REV 88) How a streamed playback went (vera/android/VeraPlayback.kt): fixed words only
const VERA_LOG_CAUSES = ["timeout", "connection reset", "connection refused", "no DNS", "cut off", "HTTP 408", "HTTP 429",
  "HTTP 5xx", "HTTP 401", "HTTP 403", "HTTP 404", "HTTP 410", "HTTP 416", "HTTP other", "range ignored", "TLS", "unreadable",
  "notice clip", "no network", "other"];
const VERA_LOG_NETWORKS = ["wifi", "mobile data", "ethernet", "vpn", "no network", "other"];
const VERA_LOG_OUTCOMES = ["recovered", "reopened", "gave up", "closed while reconnecting", "closed before start"];
// (Track A) How a stream was picked, and what decided it (the step of veraPick.compare/stages that put it first, or why a
// direct resume or an AI check went the way it did): fixed words only
const VERA_LOG_PICK_HOWS = ["best", "same", "similar", "manual", "resume", "download", "fallback"];
const VERA_LOG_PICK_REASONS = ["singleEp", "lang", "cap", "limit", "prefer", "epTitled", "quality", "hide", "playable",
  "multiEp", "aiBad", "failedRoute", "corrupt", "withheld", "transient", "superseded", "timeout", "unanswered", "ok", "none",
  "mismatch", "target", "net", "clip", "identity", "offTitle"];
const VERA_LOG_PARTY_ROLES = ["owner", "host", "mod", "guest"];
const VERA_LOG_PARTY_MATCHES = ["exact", "fallback"];
// (REV 148 / Track B P2-4: fixed Stremio Core localStorage key names that may be reported on startup recovery; never values)
const VERA_LOG_STORAGE_KEYS = ["schema_version", "installation_id", "profile", "library_recent", "library", "streams",
  "content_settings", "stream_presets", "streaming_server_urls", "notifications", "search_history", "dismissed_events",
  "remote_config"];
const VERA_LOG_DAY = /^20\d\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const veraLogPlural = (n, one, many = one + "s") => n + " " + (n === 1 ? one : many);
// (REV 143) Tenths of a Mbit/s as text: 138 → "13.8", 60 → "6"
const veraLogTenths = n => (n % 10 ? (n / 10).toFixed(1) : String(n / 10));
// (REV 85 / Track B) What a search addon's error code means: Stremio's core, EnvError::code (src/runtime/env.rs)
const VERA_LOG_ADDON_CODES = { 1: "couldn't reach it", 2: "addon transport failed", 3: "answer unreadable", 9: "timed out", 1001: "other" };
// mm:ss, or h:mm:ss from an hour
function veraLogClock(seconds) {
  const h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60, s = seconds % 60;
  const two = n => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

// A name a person or an addon gave (a profile, an addon): kept only when it's plainly a name, never a link, an
// address or a key; anything else is left out ("").
function veraLogName(value, secrets = []) {
  if (typeof value !== "string") return "";
  const name = value.normalize("NFKC").replace(/\s+/g, " ").trim();
  return name.length <= 40 && /^[\p{L}\p{N}\p{M}\p{Extended_Pictographic}\u200d\ufe0f .'&()+!|:-]*$/u.test(name) &&
    !/\d{6,}/.test(name) && veraLogRedact(name, secrets) === name ? name : "";
}

const VERA_LOG_REPORT_RETRY = 7 * 86400000;
// Entries in one /log request. Each can take two D1 statements (the row and its receipt), and D1 runs at most 50 in
// one Worker request on the free plan: 20 leaves room for the spend counters and the reads. The Worker answers 413
// above it, and the page halves a batch on 413.
const VERA_LOG_BATCH = 20;
const veraLogSettingName = name => /^[a-z][a-z\d]{0,39}$/i.test(name) && !VERA_LOG_SECRET_FIELD.test(name) &&
  veraLogRedact(name) === name;

// (REV 121) Whose request failed and why, as fixed names: a public service Vera asks by its host (the phone's own copy of
// the list is VeraOpTimes.kt, SITES), "an addon", or "another site". Never the address.
const VERA_LOG_SITES = {
  "api.themoviedb.org": "TMDB", "image.tmdb.org": "TMDB pictures", "metahub.space": "metahub", "strem.io": "Stremio",
  "stremio.com": "Stremio", "vera-web-cxg.pages.dev": "Stremio", "openrouter.ai": "OpenRouter", "thetvdb.com": "TheTVDB",
  "tvmaze.com": "TVmaze", "kitsu.app": "Kitsu", "kitsu.io": "Kitsu", "anilist.co": "AniList", "jikan.moe": "Jikan",
  "imdb.com": "IMDb", "media-imdb.com": "IMDb", "media-amazon.com": "IMDb", "wikidata.org": "Wikidata",
  "wikipedia.org": "Wikipedia", "mdblist.com": "MDBList", "theintrodb.org": "TheIntroDB", "aniskip.com": "AniSkip",
  "haglund.dev": "ARM", "github.com": "GitHub", "githubusercontent.com": "GitHub", "youtube.com": "YouTube",
  "ytimg.com": "YouTube", "vera-catalog.vera-sync.workers.dev": "Vera Catalog",
  "vera-catalog-beta.vera-sync.workers.dev": "Vera Catalog Beta",
  "vera-catalog-static.vera-sync.workers.dev": "Vera Catalog Static",
  "vera-sync-public.workers.dev": "Vera Sync",
};
const VERA_LOG_SITE_NAMES = new Set([...Object.values(VERA_LOG_SITES), "an addon", "another site"]);
const VERA_LOG_WHY_CAUSES = ["timed out", "no address", "no connection", "not secure", "too large", "bad redirect", "no answer"];
// (12 in a summary; every one is kept while they're added up, so a common one isn't pushed out before it's common:
// fixed words, so there are only so many)
const VERA_LOG_WHYS = 12, VERA_LOG_WHYS_KEPT = 6000;
function veraLogSite(host, addon) {
  const name = String(host).toLowerCase();
  for (const [known, site] of Object.entries(VERA_LOG_SITES)) if (name === known || name.endsWith("." + known)) return site;
  if (name.startsWith("vera-sync-public.") && name.endsWith(".workers.dev")) return "Vera Sync";
  return addon ? "an addon" : "another site";
}
// (the most common ones; the same one twice is added up)
function veraLogWhys(list, most = VERA_LOG_WHYS) {
  const sums = new Map();
  for (const raw of Array.isArray(list) ? list.slice(0, 2 * VERA_LOG_WHYS_KEPT) : []) {
    if (raw === null || typeof raw !== "object" || !VERA_LOG_SITE_NAMES.has(raw.site)) continue;
    const cause = typeof raw.cause === "string" && (/^[45]\d\d$/.test(raw.cause) || VERA_LOG_WHY_CAUSES.includes(raw.cause)) ? raw.cause : null;
    const count = veraLogInt(raw.count, 1, 10000000);
    if (!cause || count === undefined) continue;
    const key = raw.site + "|" + cause, sum = sums.get(key) || { site: raw.site, cause, count: 0 };
    sum.count = Math.min(sum.count + count, 10000000);
    sums.set(key, sum);
  }
  return [...sums.values()].sort((a, b) => b.count - a.count).slice(0, most);
}
// (REV 120) A timing summary's operations: each a name veraLogOperation allows, its calls, total and longest time, and
// how many failed. Anything else in it is left out; none left, no list.
const VERA_LOG_OPS = 60;
const VERA_LOG_TIMING_FIELDS = ["operation", "reason", "error", "errorCode", "elapsedMs", "ops", "minutes", "attempt"];
function veraLogOps(list, whys = VERA_LOG_WHYS) {
  const ops = [];
  for (const raw of list.slice(0, VERA_LOG_OPS)) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw) || !veraLogOperation(raw.operation)) continue;
    const samples = veraLogInt(raw.samples, 1, 10000000), totalMs = veraLogInt(raw.totalMs, 0, 864000000);
    const longestMs = veraLogInt(raw.longestMs, 0, 86400000), failures = veraLogInt(raw.failures, 0, 10000000);
    if (samples === undefined || totalMs === undefined || longestMs === undefined) continue;
    // (no more reasons than failures)
    let left = failures || 0;
    const why = (failures ? veraLogWhys(raw.why, whys) : []).map(w => {
      const count = Math.min(w.count, left);
      left -= count;
      return { ...w, count };
    }).filter(w => w.count);
    ops.push(!failures ? { operation: raw.operation, samples, totalMs, longestMs }
      : why.length ? { operation: raw.operation, samples, totalMs, longestMs, failures, why }
        : { operation: raw.operation, samples, totalMs, longestMs, failures });
  }
  return ops.length ? ops : undefined;
}

function veraLogDetails(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
  const d = raw, out = {};
  const setInt = (key, min, max) => {
    const rawV = d[key];
    if (rawV === undefined) return;
    const v = veraLogInt(rawV, min, max);
    if (v !== undefined) out[key] = v;
  };
  if (d.error !== undefined && VERA_LOG_ERRORS.has(d.error)) out.error = d.error;
  // (REV 189: what the error was about, "veraSeed is not defined": a fixed problem, and the code's name if it passes)
  if (typeof d.problem === "string" && Object.hasOwn(VERA_LOG_PROBLEMS, d.problem)) {
    out.problem = d.problem;
    if (d.symbol !== undefined) {
      const v = veraLogSymbol(d.symbol);
      if (v !== undefined) out.symbol = v;
    }
  }
  setInt("errorCode", -2147483648, 2147483647);
  // (REV 120: a video error's severity, and how long an operation took)
  if (typeof d.critical === "boolean") out.critical = d.critical;
  if (d.operation !== undefined && veraLogOperation(d.operation)) out.operation = d.operation;
  setInt("elapsedMs", 0, 86400000);
  if (d.reason !== undefined) { const v = veraLogReason(d.reason); if (v !== undefined) out.reason = v; }
  // (a summary: the operations that failed or took the most time since the last one)
  if (Array.isArray(d.ops)) { const v = veraLogOps(d.ops); if (v !== undefined) out.ops = v; }
  setInt("seconds", 0, 86400);
  if (d.streamKind !== undefined && VERA_LOG_STREAMS.includes(d.streamKind)) out.streamKind = d.streamKind;
  if (typeof d.attempt === "string" && VERA_LOG_RE_ATTEMPT.test(d.attempt)) out.attempt = d.attempt;
  if (d.traits !== undefined) {
    const traits = Array.isArray(d.traits) ? d.traits : typeof d.traits === "string" ? d.traits.split(VERA_LOG_RE_COMMA) : null;
    if (traits && traits.length) {
      let s = "";
      for (let i = 0; i < VERA_LOG_TRAITS.length; i++) {
        if (traits.includes(VERA_LOG_TRAITS[i])) s = s ? s + ", " + VERA_LOG_TRAITS[i] : VERA_LOG_TRAITS[i];
      }
      if (s) out.traits = s;
    }
  }
  if (d.addon !== undefined) { const v = veraLogName(d.addon); if (v) out.addon = v; }
  setInt("addonCount", 0, 1000);
  // (REV 67)
  if (typeof d.title === "string" && VERA_LOG_TITLE.test(d.title)) out.title = d.title;
  setInt("position", 0, 86400);
  setInt("length", 1, 86400);
  if (d.where !== undefined) { const v = veraLogWhere(d.where); if (v !== undefined) out.where = v; }
  if (d.build !== undefined && VERA_LOG_BUILDS.includes(d.build)) out.build = d.build;
  setInt("items", 0, 100000);
  if (d.state !== undefined && VERA_LOG_STATES.includes(d.state)) out.state = d.state;
  // (REV 85)
  if (d.label !== undefined && VERA_LOG_LABELS.includes(d.label)) out.label = d.label;
  // (REV 88)
  if (typeof d.day === "string" && VERA_LOG_DAY.test(d.day)) out.day = d.day;
  setInt("playbacks", 0, 10000);
  setInt("minutes", 0, 1440);
  setInt("startSeconds", 0, 3600);
  setInt("stalls", 0, 10000);
  setInt("stallSeconds", 0, 86400);
  setInt("stallMax", 0, 86400);
  setInt("retries", 0, 100000);
  setInt("recoveries", 0, 10000);
  setInt("recoverySeconds", 0, 86400);
  if (d.outcome !== undefined && VERA_LOG_OUTCOMES.includes(d.outcome)) out.outcome = d.outcome;
  if (d.cause !== undefined && VERA_LOG_CAUSES.includes(d.cause)) out.cause = d.cause;
  if (d.network !== undefined && VERA_LOG_NETWORKS.includes(d.network)) out.network = d.network;
  setInt("aheadSeconds", 0, 3600);
  setInt("mbps", 0, 2000);
  // (REV 91) passive wire-throughput telemetry from VeraCountingDataSource
  setInt("downMbps", 0, 2000);
  setInt("stallMbps", 0, 2000);
  setInt("ttfbMs", 0, 60000);
  // (REV 104: a day's play times on a phone, medians in ms: tap to first picture for a new play and a resume,
  // and each step, VeraPlayTiming.kt)
  setInt("timedPlays", 0, 10000);
  setInt("playMs", 0, 600000);
  setInt("timedResumes", 0, 10000);
  setInt("resumeMs", 0, 600000);
  setInt("pickMs", 0, 600000);
  setInt("linkMs", 0, 600000);
  setInt("pageMs", 0, 600000);
  setInt("openMs", 0, 600000);
  setInt("frameMs", 0, 600000);
  setInt("slowestMs", 0, 600000);
  // (Track A: a pick, a direct resume or an AI stream check)
  if (d.pickHow !== undefined && VERA_LOG_PICK_HOWS.includes(d.pickHow)) out.pickHow = d.pickHow;
  if (d.pickReason !== undefined && VERA_LOG_PICK_REASONS.includes(d.pickReason)) out.pickReason = d.pickReason;
  setInt("res", 0, 8640);
  if (typeof d.multiEp === "boolean") out.multiEp = d.multiEp;
  if (typeof d.epTitled === "boolean") out.epTitled = d.epTitled;
  setInt("bad", 0, 100);
  // (REV 143: the limit applied and the one before, in tenths of a Mbit/s; "Target resolution"; the connection speed
  // a stall was judged against; a playback's stalls counted against the network and put down to the server; a
  // Just press Play that started without waiting for slower addons)
  setInt("cap", 0, 20000);
  setInt("capWas", 0, 20000);
  // (REV 144, fix 3: the network's learned limit a pick ranked under, a soft one, in tenths of a Mbit/s)
  setInt("net", 0, 20000);
  if (d.target !== undefined && VERA_LOG_TARGETS.has(d.target)) out.target = d.target;
  setInt("lineMbps", 0, 2000);
  setInt("netCounted", 0, 10000);
  setInt("netHost", 0, 10000);
  if (typeof d.early === "boolean") out.early = d.early;
  // (REV 145: a watch party's: this device's part, how many were in it, how the host's release was matched, and
  // whether a player stayed open under the lookup)
  if (d.role !== undefined && VERA_LOG_PARTY_ROLES.includes(d.role)) out.role = d.role;
  setInt("people", 1, 64);
  if (d.match !== undefined && VERA_LOG_PARTY_MATCHES.includes(d.match)) out.match = d.match;
  if (typeof d.kept === "boolean") out.kept = d.kept;
  // (REV 148 / Track B P2-4: recovered corrupt localStorage keys, allowlisted names only)
  if (d.storageKeys !== undefined) {
    const storageKeys = Array.isArray(d.storageKeys) ? d.storageKeys : typeof d.storageKeys === "string" ? d.storageKeys.split(VERA_LOG_RE_COMMA) : null;
    if (storageKeys && storageKeys.length) {
      let s = "";
      for (let i = 0; i < VERA_LOG_STORAGE_KEYS.length; i++) {
        if (storageKeys.includes(VERA_LOG_STORAGE_KEYS[i])) s = s ? s + ", " + VERA_LOG_STORAGE_KEYS[i] : VERA_LOG_STORAGE_KEYS[i];
      }
      if (s) out.storageKeys = s;
    }
  }
  return out;
}

// The entry's text, or null when its kind or code isn't one Vera logs.
function veraLogText(kind, code, details) {
  const messages = typeof kind === "string" && Object.hasOwn(VERA_LOG_MESSAGES, kind) ? VERA_LOG_MESSAGES[kind] : null;
  if (!messages || typeof code !== "string" || !Object.hasOwn(messages, code)) return null;
  // (REV 120: a timing says what took how long and no more: no title, addon or place, whatever it was sent with)
  const all = veraLogDetails(details);
  const d = kind === "timing" ? Object.fromEntries(Object.entries(all).filter(([name]) => VERA_LOG_TIMING_FIELDS.includes(name))) : all;
  // (a player's code with what it means: "code 2001 (connection failed)". A crash's code is where it happened, as a number)
  // (REV 85: a search addon's too, "code 1 (couldn't reach it)")
  const codes = kind === "player" ? VERA_LOG_PLAYER_CODES : kind === "search" && code === "addon" ? VERA_LOG_ADDON_CODES :
    // (REV 120: Stremio's player's own error, as its console error carried it)
    kind === "page" && (d.label === "Player" || d.label === "Video") ? VERA_LOG_VIDEO_CODES : {};
  const meaning = d.errorCode !== undefined && Object.hasOwn(codes, d.errorCode) ? ` (${codes[d.errorCode]})` : "";
  const place = d.position !== undefined
    ? "at " + veraLogClock(d.position) + (d.length !== undefined ? " of " + veraLogClock(d.length) : "")
    : d.length !== undefined && "length " + veraLogClock(d.length);
  // (REV 88: how a streamed playback went, after where it was)
  const playback = [d.day && "on " + d.day, d.playbacks !== undefined && veraLogPlural(d.playbacks, "playback"),
    d.minutes !== undefined && d.minutes + " min", d.startSeconds !== undefined && "start " + d.startSeconds + " s",
    d.stalls !== undefined && veraLogPlural(d.stalls, "stall") + (d.stallSeconds !== undefined ? ", " + d.stallSeconds + " s" : "") +
      (d.stallMax !== undefined ? ", longest " + d.stallMax + " s" : ""),
    d.retries !== undefined && veraLogPlural(d.retries, "retry", "retries"),
    d.recoveries !== undefined && veraLogPlural(d.recoveries, "reconnect") + (d.recoverySeconds !== undefined ? " in " + d.recoverySeconds + " s" : ""),
    d.outcome, d.cause && "cause " + d.cause, d.network && "on " + d.network,
    d.aheadSeconds !== undefined && d.aheadSeconds + " s buffered", d.mbps !== undefined && d.mbps + " Mbit/s",
    d.downMbps !== undefined && "down " + d.downMbps + " Mbit/s",
    d.stallMbps !== undefined && "at stall " + d.stallMbps + " Mbit/s",
    d.ttfbMs !== undefined && "ttfb " + d.ttfbMs + " ms",
    // (REV 104: "play 2840 ms (6 timed)", "resume 1910 ms (3 timed)", "pick 1200 ms"…)
    d.playMs !== undefined && "play " + d.playMs + " ms" + (d.timedPlays !== undefined ? " (" + d.timedPlays + " timed)" : ""),
    d.resumeMs !== undefined && "resume " + d.resumeMs + " ms" + (d.timedResumes !== undefined ? " (" + d.timedResumes + " timed)" : ""),
    d.pickMs !== undefined && "pick " + d.pickMs + " ms", d.linkMs !== undefined && "link " + d.linkMs + " ms",
    d.pageMs !== undefined && "page " + d.pageMs + " ms", d.openMs !== undefined && "open " + d.openMs + " ms",
    d.frameMs !== undefined && "first frame " + d.frameMs + " ms", d.slowestMs !== undefined && "slowest " + d.slowestMs + " ms"];
  // (Track A: "how best | why singleEp | 1080p | single episode | title confirmed | 2 bad")
  const decided = [d.pickHow && "how " + d.pickHow, d.pickReason && "why " + d.pickReason, d.res !== undefined && d.res > 0 && d.res + "p",
    d.multiEp !== undefined && (d.multiEp ? "double episode" : "single episode"),
    d.epTitled !== undefined && (d.epTitled ? "title confirmed" : "title not confirmed"), d.bad !== undefined && d.bad + " bad",
    // (REV 143: "target 1080p | started early | limit 13.8 → 6 Mbit/s | measured 22 Mbit/s | 2 stalls counted, 1 server's")
    d.target !== undefined && d.target > 0 && "target " + d.target + "p", d.early && "started early",
    d.cap !== undefined && "limit " + (d.capWas !== undefined ? veraLogTenths(d.capWas) + " → " : "") + veraLogTenths(d.cap) + " Mbit/s",
    d.net !== undefined && "network limit " + veraLogTenths(d.net) + " Mbit/s",
    d.lineMbps !== undefined && "measured " + d.lineMbps + " Mbit/s",
    d.netCounted !== undefined && veraLogPlural(d.netCounted, "stall") + " counted against the network",
    d.netHost !== undefined && veraLogPlural(d.netHost, "stall") + " put down to the server"];
  // (REV 145: "as guest | 3 people | same release | player kept open")
  const party = [d.role && "as " + d.role, d.people !== undefined && veraLogPlural(d.people, "person", "people"),
    d.match && (d.match === "exact" ? "same release" : "another release"),
    d.kept !== undefined && (d.kept ? "player kept open" : "no player open")];
  return [messages[code], d.label, d.title, place, ...party, ...decided, ...playback, d.state, d.error,
    d.problem && (d.symbol ? VERA_LOG_PROBLEMS[d.problem](d.symbol) : d.problem), d.errorCode !== undefined && "code " + d.errorCode + meaning,
    d.critical === undefined ? undefined : d.critical ? "critical" : "not critical",
    // (REV 120: "load board | elapsed 12000 ms"; a summary, "load board: 14 calls, total 9100 ms, longest 2400 ms; …")
    d.operation, d.reason, d.elapsedMs !== undefined && "elapsed " + d.elapsedMs + " ms",
    d.ops && d.ops.map(op => op.operation + ": " + veraLogPlural(op.samples, "call") + ", total " + op.totalMs + " ms, longest " +
      op.longestMs + " ms" + (op.failures ? ", " + op.failures + " failed" +
        (op.why ? " (" + op.why.map(w => w.site + " " + w.cause + ": " + w.count).join(", ") + ")" : "") : "")).join("; "),
    d.seconds !== undefined && d.seconds + " s", d.streamKind, d.attempt && (kind === "timing" ? "part " : "try ") + d.attempt, d.traits, d.storageKeys && "keys " + d.storageKeys, d.addon,
    d.addonCount !== undefined && d.addonCount + " catalogs", d.items !== undefined && d.items + (kind === "player" && (code === "pick" || code === "aiCheck")
      ? (d.items === 1 ? " stream" : " streams") : (d.items === 1 ? " title" : " titles")),
    d.where && "in " + d.where + (d.build ? " (" + d.build + " build)" : "")].filter(part => typeof part === "string" && part).join(" | ");
}
