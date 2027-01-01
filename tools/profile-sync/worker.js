/* VERA:BEGIN vera/sync/log-redact.js */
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
/* VERA:END vera/sync/log-redact.js */

/* VERA:BEGIN vera/sync/worker.js */
/* VERA:SUBMODULE vera/sync/pack.js */
// Packed sync values: the big ones (For you, its signals, Watch stats, places) are packed by the app that sends them, stored
// as they came ({"$z": base64 of the value's JSON, deflated}) and unpacked by the app that reads them. The service
// unpacks one only for an app that doesn't say it can. Shared by the plugin and the Worker.
// Proved in vera/proofs/SyncPaceSpec.lean (everyone_reads_it, never_unreadable).

const SYNC_PACK_KEYS = /^(forYou|forYouSignals|statsShare|watchMarks|progress|cwDismissed):/;
const SYNC_PACK_FROM = 1024; // (a smaller value gains nothing)
const SYNC_PACK_MAX = 100 * 1024; // (the value's own size, SYNC_MAX_VALUE: a packed one can't be unpacked into more)

const syncPack = {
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

/* VERA:SUBMODULE vera/sync/worker/common.js */
// Vera sync hardening, based on dx.bi's GPL-3.0 tools/profile-sync/worker.js.
// Assembled into tools/profile-sync/worker.js by vera/sync-modules.mjs. Family-profile sharing is intentional.
const SHARED = new Set(["ratings","animeTitles","myList","forYou","videoRowsOnly","billboard","billboardSource","billboardInterval","newEpisodes","airingRow","whoIsWatching","watchedTitles","librarySort","streamRows","streamTools","addonTools","watchStats","reviews","tmdbKey","mdblistKey","tvdbKey","veraOpenRouterKey","veraAiModel","veraAiBillboard","veraAiPosterCheck","quickPlay","quickPlayMemory","quickPlayQuality","quickPlayFallback","skipButtons","autoSkip","veraSkipCredits","upNext","veraUpNextCard","fillerGuide","skipFiller","watchParty","partyFollow","partyActivity","veraStreamHide","veraStreamPrefer","veraAiStreamCheck","veraOriginalAudio"]);
const KEY = /^(viewers|libraryOwners|kidsAllow|settings|parentPin|(homeLayout|hidden|cwDismissed|avatarPhoto|veraMoods|forYou|forYouSignals|statsShare|watchMarks|libraryCategories|statsHidden|progress):[\w-]{1,40})$/;
// Existing rows that refuse unbased overwrites per-key via behind (kidsAllow/hidden:* enforce via b=0).
const REQUIRE_BASE = /^(viewers|veraMoods:[\w-]{1,40})$/;
const API_KEYS = ["tmdbKey", "mdblistKey", "tvdbKey", "veraOpenRouterKey"];
// API keys allowed in Share your setup (excludes OpenRouter, which bills its owner).
const SHARE_KEYS = ["tmdbKey", "mdblistKey", "tvdbKey"];
const MAX_BODY = 1536 * 1024, MAX_VALUE = 100 * 1024, MAX_ACCOUNT = 1024 * 1024, MAX_ACCOUNT_ROWS = 500, ROW_OVERHEAD = 64;
// A full account (clients sending partial: true): room kept back from everything else for these.
// Proved in vera/proofs/SyncEndpointSpec.lean (growth_leaves_reserve, urgent_fits_beside_growth).
const URGENT = /^(viewers|kidsAllow|parentPin|hidden:[\w-]{1,40})$/;
const URGENT_BYTES = 128 * 1024, URGENT_ROWS = 20;
// The shortest absence after which an account may have been cleared (scheduled(): 90 days or more without a sync).
const CLEARED_AFTER = 89 * 86400000;
const utf8 = new TextEncoder();
const bytes = value => utf8.encode(value).byteLength;
const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
const own = (v, k) => Object.prototype.hasOwnProperty.call(v, k);
const defined = v => Object.keys(v).filter(k => v[k] !== undefined);
// The same JSON, whatever the order of the keys (a key that is undefined isn't in the JSON).
function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (!object(a) || !object(b)) return false;
  const keys = defined(a);
  return keys.length === defined(b).length && keys.every(k => own(b, k) && same(a[k], b[k]));
}
const encrypted = v => object(v) && v.enc === 1;
const hasEncryptedKeys = settings => API_KEYS.some(k => encrypted(settings?.[k]?.v));
const hasPlaintextKeys = settings => object(settings) && API_KEYS.some(k => own(settings, k) && !encrypted(settings[k]?.v));
const hasNonEmptyShareKeys = keys => object(keys) && SHARE_KEYS.some(k => typeof keys[k] === "string" && keys[k].trim() !== "");
const envBool = (value, fallback) => {
  if (value === true || value === "true" || value === "1") return true;
  if (value === false || value === "false" || value === "0") return false;
  return fallback;
};
const IDLE_ACCOUNT_DAYS_DEFAULT = 120;
// A visit is noted once in this time (it costs two rows): the clean-up counts it on top.
const IDLE_SEEN_THROTTLE = 7 * 86400000;
// Cron gating & per-device key pruning (proved in vera/proofs/SyncPruneSpec.lean).
const HOURLY_CRON = "0 * * * *";
const DAILY_CRON_UTC_HOUR = 3;
const SIGNAL_PRUNE_AGE = 65 * 86400000; // 60d client SIGNAL_TTL + 5d margin
const MAX_SIGNAL_DEVICES = 10;
const DEVICE_TOMBSTONE_AGE = 90 * 86400000;
const runDailyCron = (event, now) => !event?.cron || event.cron !== HOURLY_CRON || new Date(now).getUTCHours() === DAILY_CRON_UTC_HOUR;
// Parse `<kind>:<viewer>_<device>` where `<device>` has no `_` (last `_` separates viewer from device).
// Returns exact PK range bounds `[prefix, end)` using ASCII `'_'` (95) -> ``'`'`` (96).
function devicePrefixOf(k) {
  const m = /^(forYouSignals|statsShare|watchMarks):(.+)$/.exec(k);
  if (!m) return null;
  const rest = m[2], u = rest.lastIndexOf("_");
  if (u <= 0 || u >= rest.length - 1) return null;
  const viewer = rest.slice(0, u);
  const prefix = `${m[1]}:${viewer}_`;
  return { kind: m[1], viewer, prefix, end: `${m[1]}:${viewer}\``, deviceOffset: prefix.length + 1 };
}
const activityStatement = (db, account, now) => db.prepare(
  "INSERT INTO account_activity(account, last_seen) VALUES (?, ?) " +
  "ON CONFLICT(account) DO UPDATE SET last_seen = excluded.last_seen " +
  "WHERE excluded.last_seen - account_activity.last_seen >= ?",
).bind(account, now, IDLE_SEEN_THROTTLE);
async function touchAccountActivity(db, account, now) {
  try { await activityStatement(db, account, now).run(); } catch { /* account_activity migration may not be applied yet */ }
}
/** Runs the statements and notes the account as active, in one call to D1: each call costs the Worker processing time.
 *  readOnly: the statements change nothing, so they may run again on their own whatever went wrong. */
async function batchWithActivity(db, statements, account, now, readOnly = false) {
  try { return await db.batch([...statements, activityStatement(db, account, now)]); }
  catch (error) {
    // The note may be what failed: its migration isn't applied yet, or D1's writes for the day are used up. A device can
    // still read then. Writes go again only when it is sure that none went in.
    if (!readOnly && !String(error?.message).includes("no such table: account_activity")) throw error;
    return db.batch(statements);
  }
}

async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", utf8.encode(text));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

const ALLOWED_ORIGINS = new Set([
  "https://web.stremio.com",
  "https://vera-web-cxg.pages.dev",
  "https://beta.vera-web-cxg.pages.dev",
]);

function normalizeRateLimitIp(raw, fallback = "unknown") {
  let s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return fallback;
  if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  if (!s.includes(":")) return s;
  let addr = s.toLowerCase();
  const lastColon = addr.lastIndexOf(":");
  const tail = addr.slice(lastColon + 1);
  if (tail.includes(".")) {
    const octets = tail.split(".");
    if (octets.length !== 4 || octets.some(o => !/^\d{1,3}$/.test(o) || Number(o) > 255)) return addr;
    const hi = ((Number(octets[0]) << 8) | Number(octets[1])).toString(16);
    const lo = ((Number(octets[2]) << 8) | Number(octets[3])).toString(16);
    addr = addr.slice(0, lastColon + 1) + hi + ":" + lo;
  }
  const halves = addr.split("::");
  if (halves.length > 2) return addr;
  let groups;
  if (halves.length === 2) {
    const left = halves[0] ? halves[0].split(":") : [];
    const right = halves[1] ? halves[1].split(":") : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 0) return addr;
    groups = [...left, ...Array(missing).fill("0"), ...right];
  } else {
    groups = addr.split(":");
  }
  if (groups.length !== 8 || groups.some(g => !/^[0-9a-f]{1,4}$/.test(g))) return addr;
  const nums = groups.map(g => parseInt(g, 16));
  // Preserve distinct IPv4-mapped IPv6 clients (::ffff:a.b.c.d) as IPv4 so they don't collide in 0:0:0:0::/64.
  if (nums[0] === 0 && nums[1] === 0 && nums[2] === 0 && nums[3] === 0 && nums[4] === 0 && nums[5] === 0xffff) {
    return `${nums[6] >> 8}.${nums[6] & 255}.${nums[7] >> 8}.${nums[7] & 255}`;
  }
  return `${nums.slice(0, 4).map(n => n.toString(16)).join(":")}::/64`;
}

function isPrivateIpv4Octets(a, b) {
  return a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168);
}

function isPrivateOrLoopbackHost(rawHost) {
  const host = String(rawHost || "").trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const octets = v4.slice(1).map(Number);
    if (octets.some(o => o > 255)) return true;
    return isPrivateIpv4Octets(octets[0], octets[1]);
  }
  if (!host.includes(":")) return false;
  let addr = host;
  const lastColon = addr.lastIndexOf(":");
  const tail = addr.slice(lastColon + 1);
  if (tail.includes(".")) {
    const octets = tail.split(".");
    if (octets.length !== 4 || octets.some(o => !/^\d{1,3}$/.test(o) || Number(o) > 255)) return true;
    const hi = ((Number(octets[0]) << 8) | Number(octets[1])).toString(16);
    const lo = ((Number(octets[2]) << 8) | Number(octets[3])).toString(16);
    addr = addr.slice(0, lastColon + 1) + hi + ":" + lo;
  }
  const halves = addr.split("::");
  if (halves.length > 2) return true;
  let groups;
  if (halves.length === 2) {
    const left = halves[0] ? halves[0].split(":") : [];
    const right = halves[1] ? halves[1].split(":") : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 0) return true;
    groups = [...left, ...Array(missing).fill("0"), ...right];
  } else {
    groups = addr.split(":");
  }
  if (groups.length !== 8 || groups.some(g => !/^[0-9a-f]{1,4}$/.test(g))) return true;
  const nums = groups.map(g => parseInt(g, 16));
  const allZeroPrefix = nums[0] === 0 && nums[1] === 0 && nums[2] === 0 && nums[3] === 0 && nums[4] === 0;
  if (allZeroPrefix && nums[5] === 0 && nums[6] === 0 && (nums[7] === 0 || nums[7] === 1)) return true; // :: and ::1
  if ((nums[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((nums[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if (allZeroPrefix && (nums[5] === 0xffff || nums[5] === 0)) {
    return isPrivateIpv4Octets(nums[6] >> 8, nums[6] & 255); // ::ffff:a.b.c.d & ::a.b.c.d
  }
  if (nums[0] === 0x0064 && nums[1] === 0xff9b && nums[2] === 0 && nums[3] === 0 && nums[4] === 0 && nums[5] === 0) {
    return isPrivateIpv4Octets(nums[6] >> 8, nums[6] & 255); // NAT64 64:ff9b::/96
  }
  return false;
}

function headers(request, status = 200) {
  const origin = request.headers.get("Origin") || "";
  const allowOrigin = ALLOWED_ORIGINS.has(origin) ? origin : "https://web.stremio.com";
  return {
    "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer",
    ...(request.url.startsWith("https:") ? { "Strict-Transport-Security": "max-age=31536000" } : {}),
    "Access-Control-Allow-Origin": allowOrigin, "Vary": "Origin",
    "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "X-Vera-Sync": "2", "Access-Control-Expose-Headers": "Retry-After, X-Vera-Sync", "Access-Control-Max-Age": "86400",
    ...(status === 429 ? { "Retry-After": "60" } : status === 503 ? { "Retry-After": "10" } : {}),
  };
}

const replyText = (req, status, text) => new Response(text, { status, headers: headers(req, status) });
const reply = (req, status, body) => replyText(req, status, JSON.stringify(body));

// A request without an Authorization header can carry the session first in its body ({"auth":"<key>",…, sent as text/plain:
// vera/sync/session.js), which a browser sends without asking first. The rest is read once Stremio knows the session.
const BODY_SESSION = /^\{"auth":"([^"\\]{1,200})"[,}]/, SESSION_WITHIN = 256;

const reading = request => ({ reader: request.body?.getReader(), chunks: [], size: 0, done: !request.body });
async function readMore(from) {
  const { value, done } = await from.reader.read();
  if (done) from.done = true;
  else { from.chunks.push(value); from.size += value.byteLength; }
}
function bytesOf({ chunks, size }) {
  if (chunks.length === 1) return chunks[0];
  const raw = new Uint8Array(size); let at = 0;
  for (const chunk of chunks) { raw.set(chunk, at); at += chunk.byteLength; }
  return raw;
}

/** As much of the body as can hold the session (start), and where the rest is read from. */
async function startOf(request) {
  const from = reading(request);
  try { while (!from.done && from.size < SESSION_WITHIN) await readMore(from); } catch { return { ...from, start: "", failed: true }; }
  return { ...from, start: new TextDecoder().decode(bytesOf(from).subarray(0, SESSION_WITHIN)) };
}

/** The request's JSON. request.sent: its body as startOf began to read it. */
async function bodyOf(request, max = MAX_BODY) {
  if (Number(request.headers.get("Content-Length")) > max) return { status: 413 };
  const from = request.sent || reading(request);
  try {
    if (from.failed) return { status: 400 };
    for (;;) {
      if (from.size > max) { if (!from.done) await from.reader.cancel(); return { status: 413 }; }
      if (from.done) break;
      await readMore(from);
    }
    const body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytesOf(from)) || "{}");
    if (request.sent && object(body)) delete body.auth;
    return { body };
  } catch { return { status: 400 }; }
}

function validSettings(v, now) {
  return object(v) && Object.entries(v).every(([k, r]) => SHARED.has(k) && object(r) && own(r, "v") &&
    Object.keys(r).every(x => x === "v" || x === "at") && typeof r.at === "number" && Number.isFinite(r.at) && r.at >= 0 && r.at <= now + 86400000 &&
    (API_KEYS.includes(k) ? typeof r.v === "string" ||
      (encrypted(r.v) && Object.keys(r.v).length === 3 && /^[A-Za-z0-9_-]{16}$/.test(r.v.iv) &&
        typeof r.v.ciphertext === "string" && /^[A-Za-z0-9_-]{22,21846}$/.test(r.v.ciphertext)) :
      r.v === null || ["boolean", "string", "number"].includes(typeof r.v)));
}

function newestEach(kept, sent, now) {
  const out = Object.create(null);
  // Repair invalid legacy revisions without discarding their values; never re-emit unknown fields.
  for (const [k, r] of Object.entries(kept)) if (SHARED.has(k) && object(r) && own(r, "v")) {
    out[k] = { v: r.v, at: typeof r.at === "number" && Number.isFinite(r.at) && r.at >= 0 && r.at <= now + 86400000 ? r.at : 0 };
  }
  for (const [k, r] of Object.entries(sent)) if (!own(out, k) || r.at > out[k].at ||
    (r.at === out[k].at && encrypted(r.v) && !encrypted(out[k].v))) out[k] = r;
  return out;
}

async function userOf(key) {
  // Validate every request: an isolate-local token cache delays logout/revocation.
  const r = await fetch("https://api.strem.io/api/getUser", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "GetUser", authKey: key }), signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error("Stremio unavailable");
  const answer = await r.json(), user = answer?.result;
  if (!user || typeof user._id !== "string" || !user._id) return null;
  const account = typeof user.parent_id === "string" && user.parent_id ? user.parent_id : user._id;
  const main = account === user._id;
  // (main: the account itself, not a Stremio profile of it)
  return { account, main, self: user._id, isSubProfile: !main, email: typeof user.email === "string" ? user.email : "" };
}

/* VERA:SUBMODULE vera/sync/worker/store.js */
// An account's synced entries are one row of sync_accounts: a save writes that row whatever it changed, and D1 counts rows
// (vera/sync/store.sql). Proved in vera/proofs/SyncStoreSpec.lean.
//   keys: [[k, t, s, bytes of the value], …] as JSON; vals: the values' JSON, one a line in the same order (JSON has no
//   line breaks in it); newest: the latest s; rev: a random number after every save, so never one the account had before.

/** What the account has: { rev, rows: Map k → { t, s, v, l } (l: what it counts for in the account's size) }, and the results
 *  of `extra`. from: the values are left out (v undefined) when nothing was stored after it. saving: the visit has to be
 *  noted, or this fails: what is saved on an account that looks idle would go with the next clean-up. */
async function readAccount(db, account, now, { from = -1, extra = [], saving = false } = {}) {
  const result = await batchWithActivity(db, [
    db.prepare("SELECT rev, keys, CASE WHEN newest > ? THEN vals END AS vals FROM sync_accounts WHERE account = ?").bind(from, account),
    ...extra,
  ], account, now, !saving);
  const row = result[0].results?.[0], rows = new Map();
  if (row) {
    const keys = JSON.parse(row.keys), vals = row.vals === null ? null : keys.length ? row.vals.split("\n") : [];
    if (vals && vals.length !== keys.length) throw new Error("Stored account is damaged.");
    for (const [i, [k, t, s, size]] of keys.entries()) rows.set(k, { t, s, v: vals?.[i], l: bytes(k) + size + ROW_OVERHEAD });
  }
  return { rev: row ? row.rev : null, rows, extra: result.slice(1, 1 + extra.length) };
}

const newRev = () => { const [a, b] = crypto.getRandomValues(new Uint32Array(2)); return (a % 2 ** 21) * 2 ** 32 + b; };

/** Puts rows in the place of what was read. False when the account changed in between: nothing is saved then. */
async function saveAccount(db, account, read, rows) {
  const list = [...rows], vals = list.map(([, r]) => r.v);
  if (vals.some(v => typeof v !== "string" || v.includes("\n"))) throw new Error("Not a stored value.");
  const newest = list.reduce((n, [, r]) => Math.max(n, r.s), 0);
  const keys = JSON.stringify(list.map(([k, r]) => [k, r.t, r.s, r.l - bytes(k) - ROW_OVERHEAD]));
  const saved = await (read.rev === null
    ? db.prepare("INSERT INTO sync_accounts(account, rev, newest, keys, vals) VALUES (?, ?, ?, ?, ?) ON CONFLICT(account) DO NOTHING")
      .bind(account, newRev(), newest, keys, vals.join("\n"))
    : db.prepare("UPDATE sync_accounts SET rev = ?, newest = ?, keys = ?, vals = ? WHERE account = ? AND rev = ?")
      .bind(newRev(), newest, keys, vals.join("\n"), account, read.rev)).run();
  return Number(saved.meta?.changes) === 1;
}
const sizeOf = rows => { let n = 0; for (const r of rows.values()) n += r.l; return n; };

/** The rows without what this save's per-device kinds no longer need (SyncPruneSpec.lean): forYouSignals past
 *  SIGNAL_PRUNE_AGE or the MAX_SIGNAL_DEVICES newest, live ones first; statsShare and watchMarks only `null` ones older than
 *  DEVICE_TOMBSTONE_AGE. The same Map when nothing goes. */
function pruneDevices(rows, writes, now) {
  const gone = new Set(), seen = new Set();
  for (const w of writes) {
    const p = devicePrefixOf(w.k);
    if (!p || seen.has(p.prefix)) continue;
    seen.add(p.prefix);
    const group = [...rows].filter(([k]) => k.length > p.prefix.length && k.startsWith(p.prefix) && !k.includes("_", p.prefix.length));
    if (p.kind !== "forYouSignals") {
      for (const [k, r] of group) if (r.v === "null" && r.s < now - DEVICE_TOMBSTONE_AGE) gone.add(k);
      continue;
    }
    const kept = new Set(group.filter(([, r]) => r.s >= now - SIGNAL_PRUNE_AGE)
      .sort(([ka, a], [kb, b]) => (a.v === "null") - (b.v === "null") || b.s - a.s || b.t - a.t || (ka < kb ? 1 : -1))
      .slice(0, MAX_SIGNAL_DEVICES).map(([k]) => k));
    for (const [k] of group) if (!kept.has(k)) gone.add(k);
  }
  return gone.size ? new Map([...rows].filter(([k]) => !gone.has(k))) : rows;
}

/* VERA:SUBMODULE vera/sync/worker/share.js */
// Share your setup v2 (proved in vera/proofs/ShareSetupSpec.lean):
// Zero-plaintext E2EE setup sharing with Vaudenay Commit-then-Reveal SAS:
// - Raw 8-character pairing code never leaves clients (server only sees weekly-salted PBKDF2 `codeId`).
// - Owner sends `ownerCommit = SHA-256("vera-share-commit-v2|" || ownerPub || ownerNonce)` before `memberPub` exists.
// - Owner pins `memberPub` before calling `reveal(ownerPub, ownerNonce)` so neither side's 6-digit SAS can be ground.
// - Owner verifies claimer's masked email + 6-digit SAS and taps Approve before uploading any AES-GCM ciphertext.
// - Links enforce monotonic `keep`, immutable `allow_home`/`allow_settings` scope, member-initiated disconnect,
//   SHA-256 borrowed-addon hashes, and zero API-key sharing.
const SHARE_CODE_ID = /^[0-9a-f]{32}$/;
const SHARE_CODE_AGE = 15 * 60000;
const SHARE_CODE_KEPT = 86400000;
const SHARE_ENVELOPE_AGE = 14 * 86400000;
const SHARE_LEGACY_URL_TTL = 14 * 86400000;
const SHARE_STOPPED_KEPT = 60 * 86400000;
const SHARE_STOPPED_HARD_TTL = 90 * 86400000;
const SHARE_MAX_CIPHERTEXT = 512 * 1024;
const SHARE_MAX_PREVIEW = 16 * 1024;
const SHARE_MAX_LINKS = 20;
const SHARE_MAX_FROM = 5;
const SHARE_TRIES_ACCOUNT = 10;
const SHARE_TRIES_IP = 25;
const SHARE_MAX_PEEKS = 8;
// 65-byte uncompressed P-256 ECDH public key in base64url (starts with 0x04 -> 'B').
const SHARE_PUBKEY = /^B[A-Za-z0-9_-]{86}$/;
const SHARE_COMMIT = /^[0-9a-f]{64}$/;
const SHARE_NONCE = /^[A-Za-z0-9_-]{43}$/;
const SHARE_IV = /^[A-Za-z0-9_-]{16}$/;
const SHARE_CIPHERTEXT = /^[A-Za-z0-9_-]{22,524288}$/;
const SHARE_HASH = /^[0-9a-f]{64}$/;
const SHARE_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

const shareText = (v, max) => typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max) : "";
function shareMask(email) {
  const at = typeof email === "string" ? email.lastIndexOf("@") : -1;
  return at > 0 ? email[0] + "••••" + email.slice(at).slice(0, 80) : "";
}
function shareCodeId(raw) {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return SHARE_CODE_ID.test(s) ? s : "";
}
async function shareSha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text)));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
function shareValidHost(raw) {
  if (typeof raw !== "string") return "";
  const host = raw.trim().toLowerCase().replace(/\.$/, "");
  if (!host || host.length > 120 || !SHARE_HOST.test(host)) return "";
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return "";
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return "";
  return host;
}

// Validate the public preview attached to a pairing code: display names, hostnames (no paths/tokens), and types only.
function sharePreviewPayload(p, fallbackName) {
  if (!object(p) || typeof p.keep !== "boolean" || typeof p.home !== "boolean" || typeof p.settings !== "boolean") return null;
  if (!Array.isArray(p.addons) || !p.addons.length || p.addons.length > 100) return null;
  const addons = [];
  for (const a of p.addons) {
    if (!object(a)) return null;
    const host = shareValidHost(a.host);
    if (!host) return null;
    const name = shareText(a.name, 80) || "Unnamed addon";
    const types = Array.isArray(a.types)
      ? a.types.filter(t => typeof t === "string").slice(0, 6).map(t => shareText(t, 30)).filter(Boolean)
      : [];
    addons.push({ name, host, types });
  }
  const name = shareText(p.name, 40) || fallbackName || "Someone";
  const out = { name, keep: p.keep, home: p.home, settings: p.settings, addons };
  if (bytes(JSON.stringify(out)) > SHARE_MAX_PREVIEW) return null;
  return out;
}

function shareValidEnvelope(body) {
  return typeof body.iv === "string" && SHARE_IV.test(body.iv) &&
    typeof body.ciphertext === "string" && SHARE_CIPHERTEXT.test(body.ciphertext) &&
    bytes(body.ciphertext) <= SHARE_MAX_CIPHERTEXT;
}

async function share(request, env, account, email, isSubProfile = false, clientIp = "unknown") {
  const { body, status } = await bodyOf(request, SHARE_MAX_CIPHERTEXT + 64 * 1024);
  if (status) return reply(request, status, { error: status === 413 ? "Your setup is too big to share." : "That isn't a Vera share request." });
  if (!object(body) || typeof body.op !== "string") return reply(request, 400, { error: "That isn't a Vera share request." });
  if (isSubProfile) {
    return reply(request, 403, { error: "Only the main Stremio account can manage Share your setup.", reason: "subProfileBlocked" });
  }
  if (body.op === "offerKeys" || body.op === "keysOff") {
    return reply(request, 410, { error: "API key sharing was removed. Use Encrypted API-key sync in Settings for your own devices.", reason: "shareCredentialsRemoved" });
  }
  if (body.op === "offer" || body.op === "take") {
    return reply(request, 426, { error: "Update Vera to use encrypted Share your setup.", reason: "upgradeRequired" });
  }

  const db = env.DB, now = Date.now(), hour = Math.floor(now / 3600000);
  await touchAccountActivity(db, account, now);
  const rows = async (sql, ...args) => (await db.prepare(sql).bind(...args).all()).results || [];
  const codeId = shareCodeId(body.codeId);
  const altCodeId = shareCodeId(body.altCodeId);
  const member = typeof body.member === "string" && body.member.length <= 64 ? body.member : "";
  const owner = typeof body.owner === "string" && body.owner.length <= 64 ? body.owner : "";
  const since = Number.isSafeInteger(body.since) && body.since > 0 ? body.since : 0;
  const rev = Number.isSafeInteger(body.rev) && body.rev > 0 ? body.rev : 0;
  const token = typeof body.token === "string" && body.token.length === 36 ? body.token : "";
  const viewer = typeof body.viewer === "string" && /^[\w-]{1,40}$/.test(body.viewer) ? body.viewer : "";
  const stale = () => reply(request, 409, { error: "Sharing changed. Open Share your setup and try again.", reason: "changed" });
  const busy = () => reply(request, 409, { error: "Vera is already updating your addons. Try again in a moment.", reason: "busy" });
  const ended = () => reply(request, 410, { error: "This code ran out or was already used. Ask them for a new one.", reason: "ended" });
  const denied = () => reply(request, 410, { error: "The owner declined this share request.", reason: "denied" });
  const hasLock = "EXISTS (SELECT 1 FROM share_addon_locks WHERE member = ? AND token = ? AND until > ?)";
  const addonList = (added) => added ? JSON.parse(added) : [];
  const validAdded = (added) => Array.isArray(added) && added.length <= 200 && added.every(h => typeof h === "string" && SHARE_HASH.test(h));
  const acctScope = "acct:" + account;
  const ipScope = "ip:" + (clientIp || "unknown");

  async function reserveTries() {
    const [aRes, iRes] = await db.batch([
      db.prepare("INSERT INTO share_tries(scope, hour, n) VALUES (?, ?, 1) ON CONFLICT(scope, hour) DO UPDATE SET n = n + 1 WHERE n < ?")
        .bind(acctScope, hour, SHARE_TRIES_ACCOUNT),
      db.prepare("INSERT INTO share_tries(scope, hour, n) VALUES (?, ?, 1) ON CONFLICT(scope, hour) DO UPDATE SET n = n + 1 WHERE n < ?")
        .bind(ipScope, hour, SHARE_TRIES_IP),
    ]);
    if (!aRes.meta.changes || !iRes.meta.changes) {
      const refunds = [];
      if (aRes.meta.changes) refunds.push(db.prepare("UPDATE share_tries SET n = MAX(0, n - 1) WHERE scope = ? AND hour = ?").bind(acctScope, hour));
      if (iRes.meta.changes) refunds.push(db.prepare("UPDATE share_tries SET n = MAX(0, n - 1) WHERE scope = ? AND hour = ?").bind(ipScope, hour));
      if (refunds.length) await db.batch(refunds);
      return false;
    }
    return true;
  }

  async function refundTries() {
    await db.batch([
      db.prepare("UPDATE share_tries SET n = MAX(0, n - 1) WHERE scope = ? AND hour = ?").bind(acctScope, hour),
      db.prepare("UPDATE share_tries SET n = MAX(0, n - 1) WHERE scope = ? AND hour = ?").bind(ipScope, hour),
    ]);
  }

  async function lookupCode(allowResumeBySelf = false) {
    if (!(await reserveTries())) {
      return { refusal: reply(request, 429, { error: "Too many codes tried. Wait an hour, then try again.", reason: "tries" }) };
    }
    const selectCols =
      "SELECT code, owner, made, expires, owner_commit, owner_pub, owner_nonce, preview, peeks, used_by, used_at, member_pub, member_name, member_email, member_viewer, status " +
      "FROM share_codes WHERE code = ?";
    let [c] = codeId ? await rows(selectCols, codeId) : [];
    if (!c && altCodeId && altCodeId !== codeId) [c] = await rows(selectCols, altCodeId);
    if (!c) return { refusal: reply(request, 404, { error: "That code doesn't match. Check it with them.", reason: "wrong" }) };
    if (c.owner === account) return { refusal: reply(request, 409, { error: "That's your own code: type it on the other person's device.", reason: "own" }) };
    if (c.status === "denied") return { refusal: denied() };
    if (c.used_by && c.used_by !== account) return { refusal: reply(request, 410, { error: "Someone used this code already. Ask them for a new one.", reason: "used" }) };
    // Already-approved invitations allow the same claimer to recover even past the 15-min claim window (within 24h retention).
    const selfResumingApproved = allowResumeBySelf && c.used_by === account && c.status === "approved";
    if (!selfResumingApproved) {
      if (c.expires <= now) return { refusal: ended() };
      const selfResumingPending = allowResumeBySelf && c.used_by === account && (c.status === "claimed" || c.status === "revealed");
      if (c.status !== "waiting" && !selfResumingPending) return { refusal: ended() };
    }
    await refundTries();
    return { codeId: c.code, c, preview: JSON.parse(c.preview) };
  }

  try {
    switch (body.op) {
      case "code": {
        const ownerCommit = typeof body.ownerCommit === "string" ? body.ownerCommit.trim().toLowerCase() : "";
        if (!codeId || !SHARE_COMMIT.test(ownerCommit)) {
          return reply(request, 400, { error: "Invalid pairing commitment or code." });
        }
        const preview = sharePreviewPayload(body.preview, shareMask(email) || "Someone");
        if (!preview) return reply(request, 400, { error: "That setup preview can't be shared." });
        const [links] = await rows("SELECT COUNT(*) AS n FROM share_links WHERE owner = ? AND stopped IS NULL", account);
        if (links.n >= SHARE_MAX_LINKS) {
          return reply(request, 409, { error: `You share with ${SHARE_MAX_LINKS} accounts already: stop sharing with one first.` });
        }
        const previewJson = JSON.stringify(preview);
        const result = await db.batch([
          db.prepare("INSERT OR IGNORE INTO share_codes(code, owner, made, expires, owner_commit, preview, peeks, status) VALUES (?, ?, ?, ?, ?, ?, 0, 'waiting')")
            .bind(codeId, account, now, now + SHARE_CODE_AGE, ownerCommit, previewJson),
          db.prepare("UPDATE share_codes SET status = 'denied', member_pub = NULL, owner_pub = NULL, owner_nonce = NULL WHERE owner = ? AND status IN ('claimed', 'revealed') AND code <> ? " +
            "AND EXISTS (SELECT 1 FROM share_codes WHERE code = ? AND owner = ? AND made = ?)")
            .bind(account, codeId, codeId, account, now),
          db.prepare("DELETE FROM share_codes WHERE owner = ? AND status = 'waiting' AND code <> ? " +
            "AND EXISTS (SELECT 1 FROM share_codes WHERE code = ? AND owner = ? AND made = ?)")
            .bind(account, codeId, codeId, account, now),
        ]);
        if (Number(result[0].meta.changes) !== 1) {
          return reply(request, 409, { error: "Code collision. Try again.", reason: "collision" });
        }
        return reply(request, 200, { ok: true, expires: now + SHARE_CODE_AGE, now });
      }
      case "reveal": {
        if (!codeId || typeof body.ownerPub !== "string" || !SHARE_PUBKEY.test(body.ownerPub) ||
            typeof body.ownerNonce !== "string" || !SHARE_NONCE.test(body.ownerNonce)) {
          return reply(request, 400, { error: "Invalid pairing key reveal." });
        }
        const [c] = await rows(
          "SELECT code, owner, expires, owner_commit, owner_pub, owner_nonce, status FROM share_codes WHERE code = ? AND owner = ?",
          codeId, account,
        );
        if (!c || c.expires <= now) return ended();
        if (c.status === "revealed") {
          if (c.owner_pub === body.ownerPub && c.owner_nonce === body.ownerNonce) return reply(request, 200, { ok: true, state: "revealed" });
          return reply(request, 409, { error: "Pairing reveal already committed.", reason: "changed" });
        }
        if (c.status !== "claimed") return ended();
        const computedCommit = await shareSha256Hex(`vera-share-commit-v2|${body.ownerPub}|${body.ownerNonce}`);
        if (computedCommit !== c.owner_commit) {
          return reply(request, 400, { error: "Pairing key does not match commitment." });
        }
        const updated = await db.prepare(
          "UPDATE share_codes SET status = 'revealed', owner_pub = ?, owner_nonce = ? WHERE code = ? AND owner = ? AND status = 'claimed' AND expires > ?",
        ).bind(body.ownerPub, body.ownerNonce, codeId, account, now).run();
        if (!updated.meta.changes) return stale();
        return reply(request, 200, { ok: true, state: "revealed" });
      }
      case "codeState": {
        const [c] = codeId ? await rows(
          "SELECT status, expires, used_by, used_at, member_pub, member_name, member_email FROM share_codes WHERE code = ? AND owner = ?",
          codeId, account,
        ) : [];
        if (!c) return reply(request, 200, { state: "ended", now });
        if (c.status === "denied") return reply(request, 200, { state: "denied", now });
        if (c.status === "approved") {
          return reply(request, 200, {
            state: "approved",
            member: { id: c.used_by, name: c.member_name || "", email: c.member_email || "", at: c.used_at },
            now,
          });
        }
        if (c.expires <= now) return reply(request, 200, { state: "ended", now });
        if (c.status === "claimed" || c.status === "revealed") {
          return reply(request, 200, {
            state: c.status,
            expires: c.expires,
            member: { id: c.used_by, name: c.member_name || "", email: c.member_email || "", pub: c.member_pub || "", at: c.used_at },
            now,
          });
        }
        return reply(request, 200, { state: "waiting", expires: c.expires, now });
      }
      case "cancel": {
        if (!codeId) return reply(request, 200, { ok: true });
        const [del, den] = await db.batch([
          db.prepare("DELETE FROM share_codes WHERE code = ? AND owner = ? AND status = 'waiting'").bind(codeId, account),
          db.prepare("UPDATE share_codes SET status = 'denied', member_pub = NULL, owner_pub = NULL, owner_nonce = NULL WHERE code = ? AND owner = ? AND status IN ('claimed', 'revealed')").bind(codeId, account),
        ]);
        if (!del.meta.changes && !den.meta.changes) {
          const [approved] = await rows("SELECT 1 AS ok FROM share_codes WHERE code = ? AND owner = ? AND status = 'approved'", codeId, account);
          if (approved) return reply(request, 409, { error: "You already approved this code. Open Share your setup to stop sharing with them.", reason: "used" });
        }
        return reply(request, 200, { ok: true });
      }
      case "deny": {
        if (!codeId) return stale();
        const res = await db.prepare("UPDATE share_codes SET status = 'denied', member_pub = NULL, owner_pub = NULL, owner_nonce = NULL WHERE code = ? AND owner = ? AND status IN ('claimed', 'revealed')")
          .bind(codeId, account).run();
        if (!res.meta.changes) {
          const [c] = await rows("SELECT status FROM share_codes WHERE code = ? AND owner = ?", codeId, account);
          if (c?.status === "approved") return reply(request, 409, { error: "You already approved this code.", reason: "used" });
          return reply(request, 200, { ok: true });
        }
        return reply(request, 200, { ok: true });
      }
      case "peek": {
        const got = await lookupCode(true);
        if (got.refusal) return got.refusal;
        if (got.c.status === "waiting") {
          const bumped = await db.prepare("UPDATE share_codes SET peeks = peeks + 1 WHERE code = ? AND status = 'waiting' AND expires > ? AND peeks < ?")
            .bind(got.codeId, now, SHARE_MAX_PEEKS).run();
          if (!bumped.meta.changes) return ended();
          // Return preview + ownerCommit (before memberPub is chosen); NEVER expose owner ID, ownerPub, or addon URLs.
          return reply(request, 200, { ...got.preview, ownerCommit: got.c.owner_commit, matchedCodeId: got.codeId });
        }
        // Same claimer resuming while waiting, revealed, or after approval (even post-expiry for approved).
        return reply(request, 200, { ...got.preview, ownerCommit: got.c.owner_commit, matchedCodeId: got.codeId, resumeStatus: got.c.status });
      }
      case "claim": {
        if (typeof body.memberPub !== "string" || !SHARE_PUBKEY.test(body.memberPub) || !viewer) {
          return reply(request, 400, { error: "Invalid share claim." });
        }
        const got = await lookupCode(true);
        if (got.refusal) return got.refusal;
        const { codeId: matchedId, c, preview } = got;
        const name = shareText(body.name, 40) || shareMask(email) || "Someone";
        const masked = shareMask(email);
        if (c.status === "waiting") {
          const [claimed, held] = await db.batch([
            db.prepare(
              "UPDATE share_codes SET status = 'claimed', used_by = ?, used_at = MAX(?, COALESCE((SELECT since + 1 FROM share_links WHERE owner = share_codes.owner AND member = ?), 0)), " +
              "member_pub = ?, member_name = ?, member_email = ?, member_viewer = ? " +
              "WHERE code = ? AND status = 'waiting' AND expires > ? " +
              "AND (SELECT COUNT(*) FROM share_links WHERE member = ? AND owner <> share_codes.owner AND stopped IS NULL) < ? " +
              "AND (SELECT COUNT(*) FROM share_links WHERE owner = share_codes.owner AND member <> ? AND stopped IS NULL) < ? " +
              "AND NOT EXISTS (SELECT 1 FROM share_addon_locks WHERE member = ? AND until > ?)",
            ).bind(account, now, account, body.memberPub, name, masked, viewer, matchedId, now, account, SHARE_MAX_FROM, account, SHARE_MAX_LINKS, account, now),
            db.prepare("SELECT 1 FROM share_addon_locks WHERE member = ? AND until > ?").bind(account, now),
          ]);
          if (!claimed.meta.changes) {
            return held.results.length ? busy() : stale();
          }
          return reply(request, 200, { status: "claimed", ownerCommit: c.owner_commit, name: preview.name, keep: preview.keep, expires: c.expires, now });
        }
        if ((c.status === "claimed" || c.status === "revealed") && c.used_by === account && c.member_pub === body.memberPub && c.member_viewer === viewer) {
          return reply(request, 200, {
            status: c.status,
            ownerCommit: c.owner_commit,
            ...(c.status === "revealed" ? { ownerPub: c.owner_pub, ownerNonce: c.owner_nonce } : {}),
            name: preview.name,
            keep: preview.keep,
            expires: c.expires,
            now,
          });
        }
        if (c.status === "approved" && c.used_by === account && c.member_pub === body.memberPub) {
          return reply(request, 200, {
            status: "approved",
            ownerCommit: c.owner_commit,
            ownerPub: c.owner_pub,
            ownerNonce: c.owner_nonce,
            name: preview.name,
            keep: preview.keep,
            expires: c.expires,
            now,
          });
        }
        return ended();
      }
      case "claimState": {
        if (!codeId) return ended();
        const [c] = await rows(
          "SELECT c.code, c.owner, c.expires, c.owner_commit, c.owner_pub, c.owner_nonce, c.preview, c.status, c.used_by, c.used_at, c.member_viewer, " +
          "l.since, l.rev, l.keep, l.allow_home, l.allow_settings, l.stopped, l.owner_name, e.iv, e.ciphertext " +
          "FROM share_codes c " +
          "LEFT JOIN share_links l ON l.owner = c.owner AND l.member = c.used_by AND l.since = c.used_at " +
          "LEFT JOIN share_envelopes e ON e.owner = l.owner AND e.member = l.member AND e.since = l.since " +
          "WHERE c.code = ? AND c.used_by = ?",
          codeId, account,
        );
        if (!c) return ended();
        if (c.status === "denied") return denied();
        if (c.status === "claimed") {
          if (c.expires <= now) return ended();
          return reply(request, 200, { status: "claimed", ownerCommit: c.owner_commit, expires: c.expires, now });
        }
        if (c.status === "revealed") {
          if (c.expires <= now) return ended();
          return reply(request, 200, {
            status: "revealed",
            ownerCommit: c.owner_commit,
            ownerPub: c.owner_pub,
            ownerNonce: c.owner_nonce,
            expires: c.expires,
            now,
          });
        }
        if (c.status === "approved") {
          if (!c.since || c.stopped != null || !c.iv || !c.ciphertext || !c.owner_pub || !c.owner_nonce) return ended();
          return reply(request, 200, {
            status: "approved",
            owner: c.owner,
            name: c.owner_name || JSON.parse(c.preview).name || "Someone",
            ownerCommit: c.owner_commit,
            ownerPub: c.owner_pub,
            ownerNonce: c.owner_nonce,
            since: c.since,
            rev: c.rev,
            keep: !!c.keep,
            allowHome: !!c.allow_home,
            allowSettings: !!c.allow_settings,
            viewer: c.member_viewer || "main",
            envelope: { iv: c.iv, ciphertext: c.ciphertext },
            now,
          });
        }
        return ended();
      }
      case "approve": {
        if (!codeId || !shareValidEnvelope(body)) {
          return reply(request, 400, { error: "Invalid encrypted share approval." });
        }
        const [c] = await rows(
          "SELECT code, owner, expires, preview, used_by, used_at, member_pub, member_name, member_email, member_viewer, status " +
          "FROM share_codes WHERE code = ? AND owner = ?",
          codeId, account,
        );
        if (!c || c.status !== "revealed" || c.expires <= now || !c.used_by) {
          return c?.status === "approved" ? reply(request, 200, { ok: true, member: c.used_by, since: c.used_at, rev: 1 }) : ended();
        }
        const preview = JSON.parse(c.preview);
        const ownerName = shareText(body.name, 40) || preview.name || shareMask(email) || "Someone";
        const [approved] = await db.batch([
          db.prepare(
            "UPDATE share_codes SET status = 'approved' WHERE code = ? AND owner = ? AND status = 'revealed' AND expires > ? " +
            "AND (SELECT COUNT(*) FROM share_links WHERE member = share_codes.used_by AND owner <> share_codes.owner AND stopped IS NULL) < ? " +
            "AND (SELECT COUNT(*) FROM share_links WHERE owner = share_codes.owner AND member <> share_codes.used_by AND stopped IS NULL) < ?",
          ).bind(codeId, account, now, SHARE_MAX_FROM, SHARE_MAX_LINKS),
          db.prepare(
            "INSERT INTO share_links(owner, member, name, email, owner_name, viewer, keep, allow_home, allow_settings, since, rev, pulled) " +
            "SELECT owner, used_by, member_name, member_email, ?, member_viewer, ?, ?, ?, used_at, 1, ? " +
            "FROM share_codes WHERE code = ? AND owner = ? AND status = 'approved' AND changes() = 1 " +
            "ON CONFLICT(owner, member) DO UPDATE SET name = excluded.name, email = excluded.email, owner_name = excluded.owner_name, " +
            "viewer = excluded.viewer, keep = excluded.keep, allow_home = excluded.allow_home, allow_settings = excluded.allow_settings, " +
            "since = excluded.since, rev = 1, pulled = excluded.pulled, pulled_rev = NULL, stopped = NULL",
          ).bind(ownerName, preview.keep ? 1 : 0, preview.home ? 1 : 0, preview.settings ? 1 : 0, now, codeId, account),
          db.prepare(
            "INSERT INTO share_envelopes(owner, member, since, rev, iv, ciphertext, at) " +
            "SELECT owner, used_by, used_at, 1, ?, ?, ? FROM share_codes WHERE code = ? AND owner = ? AND status = 'approved' AND changes() = 1 " +
            "ON CONFLICT(owner, member) DO UPDATE SET since = excluded.since, rev = 1, iv = excluded.iv, ciphertext = excluded.ciphertext, at = excluded.at",
          ).bind(body.iv, body.ciphertext, now, codeId, account),
        ]);
        if (!approved.meta.changes) return stale();
        return reply(request, 200, {
          ok: true,
          member: c.used_by,
          since: c.used_at,
          rev: 1,
          allowHome: !!preview.home,
          allowSettings: !!preview.settings,
        });
      }
      case "push": {
        if (!member || !since || rev < 2 || !shareValidEnvelope(body)) {
          return reply(request, 400, { error: "Invalid encrypted setup update." });
        }
        const ownerName = shareText(body.name, 40);
        const [updated] = await db.batch([
          db.prepare(
            "UPDATE share_links SET rev = ?, owner_name = CASE WHEN ? <> '' THEN ? ELSE owner_name END " +
            "WHERE owner = ? AND member = ? AND since = ? AND keep = 1 AND stopped IS NULL AND rev = ? - 1",
          ).bind(rev, ownerName, ownerName, account, member, since, rev),
          db.prepare(
            "INSERT INTO share_envelopes(owner, member, since, rev, iv, ciphertext, at) " +
            "SELECT ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1 " +
            "ON CONFLICT(owner, member) DO UPDATE SET since = excluded.since, rev = excluded.rev, iv = excluded.iv, ciphertext = excluded.ciphertext, at = excluded.at",
          ).bind(account, member, since, rev, body.iv, body.ciphertext, now),
        ]);
        return updated.meta.changes ? reply(request, 200, { ok: true, rev }) : stale();
      }
      case "pull": {
        if (!body.summary) {
          await db.prepare("UPDATE share_links SET pulled = ? WHERE member = ? AND stopped IS NULL").bind(now, account).run();
        }
        const list = await rows(
          "SELECT l.owner, l.owner_name, l.keep, l.allow_home, l.allow_settings, l.stopped, l.since, l.rev, l.pulled_rev, l.added, l.viewer, " +
          "e.rev AS env_rev, e.iv, e.ciphertext " +
          "FROM share_links l " +
          "LEFT JOIN share_envelopes e ON e.owner = l.owner AND e.member = l.member AND e.since = l.since " +
          "WHERE l.member = ? ORDER BY l.stopped IS NULL, l.since, l.owner",
          account,
        );
        const out = list.map(l => {
          const stopped = !!l.stopped;
          const added = addonList(l.added);
          const fresh = !stopped && l.iv && l.ciphertext && l.env_rev === l.rev &&
            (l.pulled_rev == null || (!!l.keep && l.rev > l.pulled_rev));
          return {
            owner: l.owner,
            name: l.owner_name || "Someone",
            since: l.since,
            rev: l.rev || 1,
            viewer: l.viewer || "main",
            keep: !!l.keep,
            allowHome: !!l.allow_home,
            allowSettings: !!l.allow_settings,
            stopped,
            added,
            ...(fresh && !body.summary ? { envelope: { iv: l.iv, ciphertext: l.ciphertext } } : {}),
          };
        });
        return reply(request, 200, { from: out, now });
      }
      case "lock": {
        const summary = body.summary === true;
        if (!summary && (!owner || !since)) return stale();
        const nextToken = crypto.randomUUID();
        const locked = await db.prepare(
          "INSERT INTO share_addon_locks(member, token, until) VALUES (?, ?, ?) " +
          "ON CONFLICT(member) DO UPDATE SET token = excluded.token, until = excluded.until WHERE share_addon_locks.until <= ?",
        ).bind(account, nextToken, Date.now() + 120000, Date.now()).run();
        if (!locked.meta.changes) return busy();
        const links = await rows(
          "SELECT owner, since, stopped, added, pulled_rev, keep, rev FROM share_links WHERE member = ?",
          account,
        );
        if (summary) return reply(request, 200, { token: nextToken, added: links.flatMap(l => addonList(l.added)) });
        const link = links.find(l => l.owner === owner && l.since === since);
        const work = link && (body.stopped ? link.stopped != null :
          link.stopped == null && link.rev === rev && (link.pulled_rev == null || (link.keep && link.pulled_rev < rev)));
        if (!work) {
          await db.prepare("DELETE FROM share_addon_locks WHERE member = ? AND token = ?").bind(account, nextToken).run();
          if (!body.stopped && link && link.stopped == null && rev > 0 && link.pulled_rev >= rev) {
            return reply(request, 200, { complete: true });
          }
          return stale();
        }
        const other = links.filter(l => l.owner !== owner);
        const active = other.filter(l => l.stopped == null).flatMap(l => addonList(l.added));
        const stopping = other.filter(l => l.stopped != null).flatMap(l => addonList(l.added));
        return reply(request, 200, { token: nextToken, added: addonList(link.added), other: [...new Set(active)], stopping: [...new Set(stopping)] });
      }
      case "unlock": {
        await db.prepare("DELETE FROM share_addon_locks WHERE member = ? AND token = ?").bind(account, token).run();
        return reply(request, 200, { ok: true });
      }
      case "stage":
      case "record": {
        if (!owner || !since || !token || !validAdded(body.added)) return stale();
        const staging = body.op === "stage";
        const [updated] = await rows(
          "UPDATE share_links SET added = ? WHERE owner = ? AND member = ? AND since = ? AND " + hasLock +
          (staging ? " AND stopped IS NULL" : "") + " RETURNING stopped",
          JSON.stringify(body.added), owner, account, since, account, token, Date.now(),
        );
        return updated ? reply(request, 200, { ok: true, stopped: updated.stopped != null }) : stale();
      }
      case "applied": {
        if (!owner || !since || !token || rev < 1) return stale();
        const [updated] = await db.batch([
          db.prepare(
            "UPDATE share_links SET pulled = ?, pulled_rev = ? WHERE owner = ? AND member = ? AND since = ? AND stopped IS NULL " +
            "AND rev = ? AND (pulled_rev IS NULL OR (keep = 1 AND pulled_rev < ?)) AND " + hasLock,
          ).bind(now, rev, owner, account, since, rev, rev, account, token, Date.now()),
          db.prepare(
            "DELETE FROM share_envelopes WHERE owner = ? AND member = ? AND since = ? AND rev <= ? AND changes() = 1",
          ).bind(owner, account, since, rev),
        ]);
        return updated.meta.changes ? reply(request, 200, { ok: true }) : stale();
      }
      case "leave": {
        if (!owner || !since || !token) return stale();
        const [removed] = await db.batch([
          db.prepare("DELETE FROM share_links WHERE owner = ? AND member = ? AND since = ? AND stopped IS NOT NULL AND " + hasLock)
            .bind(owner, account, since, account, token, Date.now()),
          db.prepare("DELETE FROM share_envelopes WHERE owner = ? AND member = ? AND changes() = 1").bind(owner, account),
        ]);
        return removed.meta.changes ? reply(request, 200, { ok: true }) : stale();
      }
      case "links": {
        const list = await rows(
          "SELECT member, name, email, keep, allow_home, allow_settings, since, rev, pulled, pulled_rev FROM share_links WHERE owner = ? AND stopped IS NULL ORDER BY since",
          account,
        );
        const [pending] = await rows(
          "SELECT code, status, expires, used_by, used_at, member_pub, member_name, member_email FROM share_codes " +
          "WHERE owner = ? AND status IN ('claimed', 'revealed') AND expires > ? ORDER BY made DESC LIMIT 1",
          account, now,
        );
        return reply(request, 200, {
          now,
          links: list.map(l => ({
            id: l.member,
            name: l.name,
            email: l.email,
            keep: !!l.keep,
            allowHome: !!l.allow_home,
            allowSettings: !!l.allow_settings,
            since: l.since,
            rev: l.rev,
            pulled: l.pulled || 0,
            latest: l.pulled_rev === l.rev,
          })),
          pending: pending ? {
            codeId: pending.code,
            status: pending.status,
            expires: pending.expires,
            member: {
              id: pending.used_by,
              name: pending.member_name || "",
              email: pending.member_email || "",
              pub: pending.member_pub || "",
              at: pending.used_at,
            },
          } : null,
        });
      }
      case "keep": {
        if (typeof body.keep !== "boolean") return reply(request, 400, { error: "Choose whether to keep up to date." });
        if (body.keep === true) {
          return reply(request, 403, { error: "To turn updates back on, share a new code so they can approve it.", reason: "keepEscalation" });
        }
        if (member) {
          await db.prepare("UPDATE share_links SET keep = 0 WHERE owner = ? AND member = ? AND stopped IS NULL").bind(account, member).run();
          return reply(request, 200, { ok: true });
        }
        if (owner) {
          await db.prepare("UPDATE share_links SET keep = 0 WHERE owner = ? AND member = ? AND stopped IS NULL").bind(owner, account).run();
          return reply(request, 200, { ok: true });
        }
        return reply(request, 400, { error: "Keep whom up to date?" });
      }
      case "stop": {
        if (!member) return reply(request, 400, { error: "Stop sharing with whom?" });
        await db.batch([
          db.prepare("UPDATE share_links SET stopped = ? WHERE owner = ? AND member = ? AND stopped IS NULL").bind(now, account, member),
          db.prepare("DELETE FROM share_envelopes WHERE owner = ? AND member = ?").bind(account, member),
        ]);
        return reply(request, 200, { ok: true });
      }
      case "disconnect": {
        if (!owner) return reply(request, 400, { error: "Disconnect from whom?" });
        const removeAddons = body.removeAddons !== false;
        const [link] = await rows(
          "SELECT since, added FROM share_links WHERE owner = ? AND member = ? AND stopped IS NULL",
          owner, account,
        );
        if (!link) return reply(request, 200, { ok: true, mode: "deleted" });
        const hasBorrowed = addonList(link.added).length > 0;
        if (!removeAddons || !hasBorrowed) {
          await db.batch([
            db.prepare("DELETE FROM share_links WHERE owner = ? AND member = ? AND stopped IS NULL").bind(owner, account),
            db.prepare("DELETE FROM share_envelopes WHERE owner = ? AND member = ?").bind(owner, account),
          ]);
          return reply(request, 200, { ok: true, mode: "deleted" });
        }
        await db.batch([
          db.prepare("UPDATE share_links SET stopped = ? WHERE owner = ? AND member = ? AND stopped IS NULL").bind(now, owner, account),
          db.prepare("DELETE FROM share_envelopes WHERE owner = ? AND member = ?").bind(owner, account),
        ]);
        return reply(request, 200, { ok: true, mode: "stopped" });
      }
      default:
        return reply(request, 400, { error: "That isn't a Vera share request." });
    }
  } catch (error) {
    if (String(error?.message).includes("VERA_SHARE_QUOTA")) {
      return reply(request, 413, { error: "Your shared setups are too big right now." });
    }
    return reply(request, 503, { error: "Sharing is unavailable right now. Try again." });
  }
}

/* VERA:SUBMODULE vera/sync/worker/logs.js */
// Problem log storage: D1 row budgets (20 rows/entry, 250k daily total / 200k ordinary; 6k account / 4.8k ordinary; 20 reports/day).
const LOG_AGE = 30 * 86400000;
const LOG_ROWS_PER_ENTRY = 20;
const LOG_DAILY_ROWS = 250000, LOG_ACCOUNT_ROWS = 6000, LOG_ACCOUNT_ORDINARY_ROWS = 4800;
// LOG_DAILY_ROWS in the Worker's settings lowers the day's total (never raises it): on Cloudflare's free plan a day has
// 100,000 written rows for everything, sync first. Four fifths of it is for ordinary entries, as with the usual total, and an
// account gets a quarter of it at most (ProblemLogSpec.lean).
const logDailyRows = env => {
  const set = Number(env?.LOG_DAILY_ROWS || NaN);
  return Number.isSafeInteger(set) && set >= 0 ? Math.min(set, LOG_DAILY_ROWS) : LOG_DAILY_ROWS;
};
const LOG_ACCOUNT_REPORT_ROWS = 20 * LOG_ROWS_PER_ENTRY;
const LOG_REPORT_TEXT = 29000;
const LOG_TIMINGS = 200;
const LOG_KINDS = new Set(["player", "crash", "search", "home", "library", "sync", "update", "page", "addons", "timing", "party", "report"]);
const LOG_APPS = new Set(["Windows", "Web", "Android phone", "Android TV", "iPhone", "iPad"]);
const LOG_INSERT = "INSERT INTO logs(account,device,app,version,at,received,kind,profile,text,count,event,first_at,fingerprint)";
const LOG_UPSERT = " ON CONFLICT(account,device,fingerprint) DO UPDATE SET " +
  "count = logs.count + excluded.count, at = MAX(logs.at, excluded.at), first_at = MIN(logs.first_at, excluded.first_at), " +
  "received = excluded.received, text = CASE WHEN excluded.at >= logs.at THEN excluded.text ELSE logs.text END, " +
  "profile = CASE WHEN excluded.at >= logs.at THEN excluded.profile ELSE logs.profile END, " +
  "version = CASE WHEN excluded.at >= logs.at THEN excluded.version ELSE logs.version END";
// An exceeded limit becomes a negative spend; the schema rejects it and rolls back the D1 batch.
const LOG_SPEND = " ON CONFLICT(day, scope) DO UPDATE SET rows = CASE " +
  "WHEN log_spend.rows + excluded.rows <= ? THEN log_spend.rows + excluded.rows ELSE -1 END";

const REPORT_FIELDS = {
  code: "text", corrects: "id", description: "text", version: "text", app: "text", platform: "text", screen: "text",
  online: "scalar", settings: "settings", addons: [{ name: "text", configured: "scalar", catalogs: "scalar" }],
  library: { total: "scalar" },
  viewers: { count: "scalar", parentPin: "scalar", hiddenTitles: "scalar",
    current: { kids: "scalar", getsUnclaimed: "scalar" },
    sync: { on: "scalar", signedIn: "scalar", minutesAgo: "scalar", failures: "scalar", waiting: "scalar", titlesClaimed: "scalar" } },
  episodes: { showsIndexed: "scalar", withDatedEpisodes: "scalar" },
  calendar: { stremioEpisodes: "scalar", addedByDxbi: "scalar" },
  streamingServer: { state: "text", version: "text" },
  player: { kind: "text", streamState: "text", nativePlayer: "text", converted: "textOrScalar",
    video: { time: "scalar", duration: "scalar", width: "scalar", height: "scalar", error: "scalar", readyState: "scalar" } },
  device: { model: "text", android: "text", webView: "text", phone: "scalar",
    memoryMB: { total: "scalar", available: "scalar", low: "scalar" } },
  recent: { errors: "scalar", logs: "scalar", mpv: "scalar" },
};

function reportFields(value, shape) {
  const scalar = value === null || typeof value === "boolean" || Number.isFinite(value);
  if (shape === "scalar") return scalar ? value : undefined;
  if (shape === "id") return typeof value === "string" && /^[a-f\d]{24}$/.test(value) ? value : undefined;
  if (shape === "text" || shape === "textOrScalar") {
    if (typeof value === "string") return veraLogReportText(value.slice(0, 1600)).slice(0, 1600);
    return shape === "textOrScalar" && scalar ? value : undefined;
  }
  if (Array.isArray(shape)) return Array.isArray(value)
    ? value.slice(0, 40).filter(object).map(item => reportFields(item, shape[0])) : undefined;
  if (!object(value)) return undefined;
  if (shape === "settings") return Object.fromEntries(Object.entries(value)
    .filter(([name, setting]) => veraLogSettingName(name) && (typeof setting === "boolean" || Number.isFinite(setting))).slice(0, 120));
  return Object.fromEntries(Object.entries(shape).filter(([key]) => Object.hasOwn(value, key))
    .map(([key, field]) => [key, reportFields(value[key], field)]));
}

function cleanReport(text) {
  let report;
  try { report = JSON.parse(text); }
  catch { return ""; }
  return object(report) ? JSON.stringify(reportFields(report, REPORT_FIELDS)) : "";
}

async function keepLogs(request, env, account) {
  if (!envBool(env?.ENABLE_REMOTE_LOG, false)) {
    return reply(request, 403, { error: "Remote problem logging is disabled on this sync server.", reason: "remoteLogDisabled" });
  }
  const { body, status } = await bodyOf(request, 32 * 1024);
  if (status) return reply(request, status, { error: "Invalid problem log body." });
  if (!object(body) || !LOG_APPS.has(body.app) || typeof body.device !== "string" || !body.device.startsWith(body.app + " ") ||
      !/^[a-f\d]{12}$/.test(body.device.slice(body.app.length + 1)) ||
      veraLogVersion(body.version) === undefined || !Array.isArray(body.entries))
    return reply(request, 400, { error: "Invalid problem log." });
  if (body.account !== undefined && body.account !== account)
    return reply(request, 409, { error: "Problem log account changed." });
  if (body.entries.length > VERA_LOG_BATCH) return reply(request, 413, { error: "Too many log entries." });
  const now = Date.now(), { entries, device, app, version } = body;
  if (entries.some(entry => entry?.kind === "timing") && entries.some(entry => entry?.kind !== "timing"))
    return reply(request, 400, { error: "Timings go in a request of their own." });
  const singleReport = entries.length === 1 && entries[0]?.kind === "report";
  const clamp = at => Math.max(now - LOG_AGE, Math.min(at, now));
  // An empty or invalid batch can verify the account without writing. Automatic text is built from fixed codes.
  const builtTexts = entries.map(entry => object(entry) && LOG_KINDS.has(entry.kind) && entry.kind !== "report" && entry.text === undefined
    ? veraLogText(entry.kind, entry.code, entry.details) : null);
  const valid = entries.map((entry, index) => object(entry) && LOG_KINDS.has(entry.kind) && Number.isSafeInteger(entry.at) &&
    (entry.kind === "report"
      ? singleReport && typeof entry.event === "string" && typeof entry.text === "string" && entry.text.trim() !== "" && entry.text.length <= LOG_REPORT_TEXT
      : builtTexts[index] !== null) &&
    !(entry.firstAt != null && !Number.isSafeInteger(entry.firstAt)) &&
    !(entry.profile != null && typeof entry.profile !== "string") &&
    !(entry.event != null && (typeof entry.event !== "string" || !/^[a-z\d-]{1,60}$/i.test(entry.event))) &&
    !(entry.count != null && (!Number.isSafeInteger(entry.count) || entry.count < 1 || entry.count > 10000)) &&
    !(entry.version != null && (entry.kind === "report" || veraLogVersion(entry.version) === undefined)));
  const usable = valid.filter(Boolean).length;
  try {
    // Only accounts that sync with Vera can store problem logs in the shared D1 database.
    if (!usable) {
      const syncs = (await env.DB.prepare("SELECT 1 AS here FROM sync_accounts WHERE account = ?").bind(account).all()).results?.length > 0;
      if (!syncs) return reply(request, 403, { error: "The problem log is for accounts that sync with Vera." });
      return reply(request, 200, { ok: true, account, kept: 0, skipped: entries.length, results: entries.map(() => "refused") });
    }
    const reportEvent = singleReport ? entries[0].event ?? null : null;
    const reportText = singleReport ? cleanReport(entries[0].text) : "";
    const textOf = index => entries[index]?.kind === "report" ? reportText : builtTexts[index];
    const keepable = valid.map((ok, index) => ok && !!textOf(index).trim() && textOf(index).length <= LOG_REPORT_TEXT);
    const events = [...new Set(entries.filter((entry, index) => keepable[index] && entry.kind !== "report" && entry.event).map(entry => entry.event))];
    const day = Math.floor(now / 86400000);
    const ordinary = entries.some((entry, index) => keepable[index] && entry.kind !== "crash" && entry.kind !== "report");
    // Timings only run while half of the ordinary budget remains, leaving room for failures.
    const timings = ordinary && entries.some(entry => entry?.kind === "timing");
    const dailyRows = logDailyRows(env), ordinaryRows = Math.floor(dailyRows * 0.8);
    const accountRows = Math.min(LOG_ACCOUNT_ROWS, Math.floor(dailyRows / 4));
    const accountOrdinaryRows = Math.min(LOG_ACCOUNT_ORDINARY_ROWS, Math.floor(accountRows * 0.8));
    const scopes = [["", timings ? Math.floor(ordinaryRows / 2) : ordinary ? ordinaryRows : dailyRows],
      singleReport ? ["report:" + account, LOG_ACCOUNT_REPORT_ROWS]
        : [account, timings ? Math.floor(accountOrdinaryRows / 2) : ordinary ? accountOrdinaryRows : accountRows]];
    let preSql = "SELECT 'sync' AS tag, NULL AS scope, 0 AS rows, NULL AS digest, NULL AS text FROM sync_accounts WHERE account = ? " +
      "UNION ALL SELECT 'spend', scope, rows, NULL, NULL FROM log_spend WHERE day = ? AND scope IN (?, ?)";
    const preArgs = [account, day, scopes[0][0], scopes[1][0]];
    if (events.length) {
      preSql += " UNION ALL SELECT 'seen', NULL, 0, event, NULL FROM log_receipts WHERE account = ? AND device = ? AND event IN (" +
        events.map(() => "?").join(",") + ")";
      preArgs.push(account, device, ...events);
    }
    if (reportEvent) {
      preSql += " UNION ALL SELECT 'receipt', NULL, 0, digest, NULL FROM log_report_receipts WHERE account = ? AND device = ? AND event = ? " +
        "UNION ALL SELECT 'legacy', NULL, 0, NULL, text FROM logs WHERE account = ? AND device = ? AND event = ? AND kind = 'report'";
      preArgs.push(account, device, reportEvent, account, device, reportEvent);
    }
    const preRows = (await env.DB.prepare(preSql).bind(...preArgs).all()).results || [];
    if (!preRows.some(r => r.tag === "sync")) return reply(request, 403, { error: "The problem log is for accounts that sync with Vera." });
    const reportDigest = reportEvent && reportText ? await sha256(reportText) : null;
    const priorRow = reportEvent && entries[0].at >= now - VERA_LOG_REPORT_RETRY
      ? (preRows.find(r => r.tag === "receipt") || preRows.find(r => r.tag === "legacy"))
      : null;
    if (priorRow) return (reportDigest && reportText === entries[0].text && (priorRow.digest ? priorRow.digest === reportDigest : cleanReport(priorRow.text) === reportText))
      ? reply(request, 200, { ok: true, account, kept: 0, skipped: 0, results: ["accepted"] })
      : reply(request, 409, { error: "This report's id was used for another report." });
    if (singleReport && (entries[0].at < now - VERA_LOG_REPORT_RETRY || !reportText || reportText !== entries[0].text))
      return reply(request, 200, { ok: true, account, kept: 0, skipped: 1, results: ["refused"] });
    async function priorReport() {
      if (!reportEvent) return null;
      const [receipt, legacy] = (await env.DB.prepare(
        "SELECT digest, NULL AS text FROM log_report_receipts WHERE account=? AND device=? AND event=? " +
        "UNION ALL SELECT NULL, text FROM logs WHERE account=? AND device=? AND event=? AND kind='report'")
        .bind(account, device, reportEvent, account, device, reportEvent).all()).results || [];
      const stored = receipt || legacy;
      if (stored) return (stored.digest ? stored.digest === reportDigest : cleanReport(stored.text) === reportText)
        ? reply(request, 200, { ok: true, account, kept: 0, skipped: 0, results: ["accepted"] })
        : reply(request, 409, { error: "This report's id was used for another report." });
      return null;
    }
    const seen = new Set(preRows.filter(r => r.tag === "seen").map(r => r.digest));
    const writing = entries.map((entry, index) => {
      if (!keepable[index] || entry.kind === "report" || !entry.event) return keepable[index];
      if (seen.has(entry.event)) return false;
      seen.add(entry.event);
      return true;
    });
    const cost = writing.filter(Boolean).length * LOG_ROWS_PER_ENTRY;
    const results = entries.map((_, index) => keepable[index] ? "accepted" : "refused");
    const skipped = results.filter(r => r === "refused").length;
    if (!cost) return reply(request, 200, { ok: true, account, kept: 0, skipped, results });
    const spent = new Map(preRows.filter(r => r.tag === "spend").map(row => [row.scope, row.rows]));
    // full: nothing more of this kind today. The app waits for the next day by the server's clock (log-client.js, dayIsFull), so
    // a full log costs a device one request a kind, not one every few minutes. An app from before that tried again all day on a
    // 429: what isn't a report is refused for good instead, and it drops it.
    const over = index => (spent.get(scopes[index][0]) || 0) + cost > scopes[index][1];
    const full = () => !singleReport
      ? reply(request, 200, { ok: true, account, kept: 0, skipped: entries.length, full: true, now, results: entries.map(() => "refused") })
      : reply(request, 429, { ...(over(0) || over(1) ? { full: true, now } : {}), error: over(1)
        ? "Vera's server takes 20 reports a day from an account." : "Try again in a minute or when the problem log has room." });
    if (scopes.some(([scope, limit]) => (spent.get(scope) || 0) + cost > limit)) return await priorReport() || full();
    const spend = "INSERT INTO log_spend(day, scope, rows) VALUES ";
    const writes = scopes.map(([scope, limit], index) => singleReport && index === 0
      ? env.DB.prepare(spend + "(?, ?, CASE WHEN " +
        "EXISTS (SELECT 1 FROM logs WHERE account=? AND kind='report' AND (received>? OR (device=? AND event=?))) OR " +
        "EXISTS (SELECT 1 FROM log_report_receipts WHERE account=? AND device=? AND event=?) THEN -1 ELSE ? END)" + LOG_SPEND)
        .bind(day, scope, account, now - 60000, device, reportEvent, account, device, reportEvent, cost, limit)
      : env.DB.prepare(spend + "(?,?,?)" + LOG_SPEND).bind(day, scope, cost, limit));
    const logWrites = [];
    for (const [index, entry] of entries.entries()) {
      const report = entry?.kind === "report";
      if (!writing[index]) continue;
      const text = textOf(index);
      const at = report ? now : clamp(entry.at), firstAt = report ? now : clamp(Math.min(entry.firstAt ?? entry.at, entry.at));
      const profile = report || entry.kind === "timing" ? "" : veraLogName(entry.profile);
      const happened = entry.version ?? version;
      const values = [account, device, app, happened, at, now, entry.kind, profile,
        text, entry.count ?? 1, entry.event ?? null, firstAt,
        report ? null : await sha256(veraLogFingerprint(entry.kind, text) + "\u0000" + profile + "\u0000" + happened)];
      const params = "?,?,?,?,?,?,?,?,?,?,?,?,?";
      logWrites.push(writes.length);
      if (report) {
        writes.push(env.DB.prepare(LOG_INSERT + " VALUES (" + params + ")").bind(...values));
        if (reportEvent) writes.push(env.DB.prepare("INSERT INTO log_report_receipts(account,device,event,digest,received) VALUES (?,?,?,?,?)")
          .bind(account, device, reportEvent, reportDigest, now));
      } else if (entry.event) {
        writes.push(env.DB.prepare(LOG_INSERT + " SELECT " + params +
          " WHERE NOT EXISTS (SELECT 1 FROM log_receipts WHERE account=? AND device=? AND event=?)" + LOG_UPSERT)
          .bind(...values, account, device, entry.event));
        writes.push(env.DB.prepare("INSERT OR IGNORE INTO log_receipts(account,device,event,received) VALUES (?,?,?,?)")
          .bind(account, device, entry.event, now));
      } else {
        writes.push(env.DB.prepare(LOG_INSERT + " VALUES (" + params + ")" + LOG_UPSERT).bind(...values));
      }
    }
    if (entries.some((entry, index) => writing[index] && entry.kind === "timing" && entry.code === "summary"))
      writes.push(env.DB.prepare("DELETE FROM logs WHERE account = ? AND kind = 'timing' AND text LIKE 'Operation timing%' AND id NOT IN " +
        "(SELECT id FROM logs WHERE account = ? AND kind = 'timing' AND text LIKE 'Operation timing%' ORDER BY at DESC, id DESC LIMIT ?)")
        .bind(account, account, LOG_TIMINGS));
    let result;
    try { result = await env.DB.batch(writes); }
    catch (err) {
      if (!String(err?.message).includes("vera log admission denied")) throw err;
      return await priorReport() || full();
    }
    const kept = logWrites.reduce((n, index) => n + Number(result[index].meta.changes), 0);
    return reply(request, 200, { ok: true, account, kept, skipped, results });
  } catch {
    return reply(request, 503, { error: "Problem log storage is unavailable." });
  }
}

/* VERA:SUBMODULE vera/stats/contract.js */
// The diary's contract: what one line looks like, its ids, the Worker's /diary API and the numbers every stats module
// uses. Runs in the plugin (all targets) and, as plain script, in the sync Worker, so it is one frozen object and
// adds no other name to either.
//
// THE LINE (on the wire, and in the local store)
//   id          opaque id: hex SHA-256 of the account's salt + the raw id
//   viewer      the viewer the playback started for. The key is [viewer, id]; raw ids hold no viewer
//   titleId     raw title id ("tt1160419", "kitsu:1"), at most 80 bytes
//   videoId     raw video id, series only, at most 120 bytes
//   season, episode
//   type        "movie", "series", …
//   name        at most 100 characters
//   day         local date the session started, "YYYY-MM-DD" ("" for an opinion-only line or an undated estimate)
//   start, end  the recording device's own clock in ms, never changed after the line is made (0 when undated)
//   seconds     time really played
//   duration    the player's length in seconds. Every number on a line is a whole one
//   year, runtime (minutes), cast (3), directors, genres (3)    each may be missing
//   finished    veraFinished's answer (vera/bridge/playback-session.js)
//   opinion, opinionAt    "like", "dislike" or "" (cleared), and when
//   opinionBy, editedBy   the device that wrote that field group, when it isn't `device` (the tie rule needs it). A
//               tombstone has no `device`, so a clear on one always names its own
//   editedAt    when the session fields were last written
//   deletedAt   when the row was deleted. Never removed again, or a late session write would bring the line back
//   device      stats.device() of the device that recorded it
//   source      "vera", "estimated" or "opinion"
//   adult       "clean", "adult" or "legacy" (veraAdultStored); only "clean" lines ever leave the device
// Two rows carry a deletedAt:
//   a tombstone             no titleId and only TOMBSTONE_FIELDS (isTombstone): nothing about what the line was, its class
//                           included. Its opinion can only be a clear newer than the delete, kept so that an older like
//                           can't win later. No Delete all or hard delete changes it, or the line could come back
//   an opinion-only line    source "opinion": a like or dislike newer than the delete brought the row back, without its
//                           session
// The Worker adds, on lines it hands out:
//   seq         the number of the save that changed it last: the pull cursor, and what emptiedSeq is compared with. Every save
//               has the next number, for all that it changes, and all lines of one id have the same one. Never used to merge.
//               0, only on a device: no server's, but one can have the line (store.js, Class and rehash)
//   serverStart, serverEditedAt, serverOpinionAt, serverDeletedAt    (SERVER_TIMES) the times in server time; merges compare
//               these. serverStart is the one accepted first. A device keeps them as they are and sends them along as they
//               are (TIMES, below)
//   serverEnd   serverStart + end - start, at most the server's now; 0 without a start. Never sent
//   madeUnder   the id the line was made under, when the Worker has merged that viewer into `viewer` since. The device
//               keeps it as it was pulled, never sets it, and sends the line under it again: a Delete all belongs to the
//               ids it was pressed for. Two lines of one id that the Worker makes one keep the id with the older Delete
//               all, and with equal ones the kept viewer. Not on a tombstone
// `name` and `type` are labels of the title, not part of the merge: from the session when the row has one, else from the
// opinion. Two devices may name one title differently, so a device takes the Worker's.
// Kept on the device, never sent:
//   rawId       so a new salt can re-hash the row. null for a pulled row whose id no candidate matches (rawIdCandidates): a
//               tombstone of a line this device never had, or an opinion that came back on one. A new salt drops such a row;
//               the device that has the raw id sends it, and the rating is on the title's own row too. A pull never takes
//               away a rawId the row has
//   classPending     waiting for a title lookup
//   streamStubs      [{ text, cut? }], one for each stream the line was played from before the title's class was known
//                    (at most 10, 300 characters each). All of them are checked. cut: it didn't fit, so without a marker
//                    in any of them the line stays "legacy" for good
//   rejected    the Worker's reason; the line stays here and is not sent again until something it was refused for can have
//               changed: a newer write to the line, a new salt, or for VIEWER_DELETED its viewer restored or merged into one
//               that isn't deleted
//   unsent      which parts have a write the Worker hasn't accepted yet: "session", "opinion", "delete" (UNSENT). A row is
//               sent when one of the parts in wireLine's line is among them: the opinion of a deleted 18+ line stays
//               unsent for good. Never "session" on a row that has none: a tombstone or an opinion-only line
//   local       true on a deleted row whose delete is never sent, because no server is known to have its line: a
//               tombstone, or an opinion that came back on one while its class isn't "clean". Only when no row that it was
//               made of is one that a server can have: a clean one, one with a seq (whatever its class is by now), or a
//               deleted one without local. It goes, for good, when the row turns clean or a pull brings the line; "delete"
//               is unsent then
//
// TWO VIEWERS MERGED. Only the Worker ever makes one line of two. A device keeps every row under the viewer it has it for,
// and reads the rows of one id as one line: those whose viewers lead to the same one through the aliases (store.js, THE ROWS
// OF ONE LINE). So a merge here loses nothing when the app is killed halfway, and guesses nothing about a Delete all that
// this device hasn't heard of. A write goes to one of those rows and has to beat what is on all of them (written, also).
//
// TIMES ON A DEVICE. A clock can be put right at any moment, and two requests never take equally long. So nothing is ever
// turned from server time into the device's or back. A line has three parts, each with a stamp of its own:
//   part       own stamp    in server time     newer than (AFTER)
//   session    editedAt     serverEditedAt     editedAfter     (and start, serverStart; end, serverEnd)
//   opinion    opinionAt    serverOpinionAt    opinionAfter
//   delete     deletedAt    serverDeletedAt    deletedAfter
//   The own stamp is the writer's clock. It is sent as it is and never changed, so one stamp and one writer are one write.
//   The server time is there once the part was accepted or pulled. A write here takes it off again; serverStart stays,
//   whatever is written. A serverStart of 0 (an opinion that never had a session) is none, everywhere.
//   …After, only on a part without a server time: the server time of the write that this one replaces. The Worker stamps
//   the part later than that, however long either request took. Never stored on the Worker, never handed out.
//   Four pure functions keep them, and nothing else should: written (a write on this device), wireLine (what is sent),
//   stamped (the times the Worker gives it) and settled (what the device learns from an answer or a pull).
//   skew is the answer's now - its request's sentAt, of the latest answer (0 before the first). It is a guess, off by what
//   the request took, and by more when the app slept before it read the answer. So it is used only to compare on the device
//   (merges, Delete all, overlaps, countOnce) and never for anything that is sent. A part without a server time counts
//   there as the later of its own stamp + skew and its …After + 1; a start without one as start + skew.
//   Two writes of one device need no guess: its own stamps go up, and an …After tells what it had heard (merge.js).
//   Still wrong, and accepted:
//     a stamp that no server has seen when the clock is put right
//     what is played or rated while a Delete all is on its way can go with it
//     a rating whose upload was on its way at the press of a Delete all, and whose answer got lost, can outlive it (sync.js)
//     a rating whose upload's answer got lost can also outlive another device's delete of that line, when the two clocks are
//     off by different amounts: a delete doesn't say who wrote it, so an own one can look newer than it is (settled)
//     a Delete all pressed where a merge isn't known yet, or that only an earlier server heard of, can leave the other id's
//     lines, on one device or on all. On a new server one that arrives after two lines became one there takes that line, and
//     the rating can be left on one device only
//     two devices merged one viewer into two different ones, and a new server hears the merge first that the one before
//     refused: what was rated on a line that the first server had made of theirs goes with it to the other viewer
//     a request that the device gave up on, and that arrives after its next pull
//     a line that the Worker refuses for a Delete all (BEFORE_DELETE), and that this device takes for a later one, stays here
//     and only here: its clock can have been set back, and then the watch is a real one
//     a rating stays on the device when one of the rows it is read with is 18+ or not known to be clean: it goes to that one.
//     When that one is clean after all, and was merged elsewhere by another device first, the rating goes there with it
//     a like or dislike given again on a deleted line gets the delete's server time + 1. When the delete's request was slow,
//     that can be later than a Delete all pressed seconds after the rating, which then outlives it
//     a clear on a tombstone outlives a Delete all: it names nothing, and which id it was made under isn't known
//
// THE WORKER API: POST /diary, next to /sync (workerTransport().post(PATH, …)), body { v: 1, op, sentAt, … }
//   How the Worker keeps it, and why a pull is the way it is: vera/sync/diary.sql, DiaryStoreSpec.
//   upload        { lines }              -> { results: [{ id, viewer, status, reason?, seq?, line? }], prev, quota: "ok" | "full" }
//                                           status "accepted" | "rejected" (reason: REJECT) | "full" (LINES, PART_LINES) |
//                                           "later": nothing was done with it, because the request had enough to open; send
//                                           it again as it is. The lines of at least one part are always done, so sending
//                                           the rest again comes to an end. Only a line
//                                           that is new to the Worker can be full; a tombstone still goes in until twice
//                                           LINES. A session write to a deleted line is "accepted" and changes nothing. viewer is the id the line was made under,
//                                           merged away or not: that id's own deletedAt is the one it is checked against.
//                                           results[i] answers lines[i]: two lines of one request can have the same id and
//                                           viewer, when a merge isn't heard of here yet.
//                                           line: what the Worker has now, as a pull hands it out, when that isn't what
//                                           stamped() makes of the line that was sent (another device's part won, a delete,
//                                           a merged viewer). prev: the newest seq before this save. When that is the
//                                           device's cursor, the answer has all that a pull would bring, and the cursor goes
//                                           to seq without one (own_save_is_known; store.js, settle)
//   pull          { cursor, upto?, part?, plain? } -> { upto, packs: [pack], part?,
//                                           viewers: [{ viewer, state, stateAt, deletedAt, emptiedSeq, seq }],
//                                           aliases: [{ from, to, seq }],
//                                           markers: [{ viewer, device, name, at, seq }] }
//                                           A pull is a round of requests. The first has only the cursor. Its answer has
//                                           upto, the newest seq at that moment, the lines changed last, and every viewer
//                                           record, alias and marker with a seq past the cursor. While an answer has a part,
//                                           the next request asks { cursor, upto, part } with it and gets more packs, about
//                                           PULL_BYTES an answer; those have no viewers, aliases or markers.
//                                           A pack is a list of copies [{ id, seq, lines }], packed as vera/sync/pack.js packs
//                                           a value (plain: true, from a device that can't unpack: the list itself). A copy is
//                                           every line of one id, whichever viewer it is under, without id and seq. Packs go
//                                           out as they are stored. So they also have copies from before the cursor, and one id
//                                           can come twice, with an older copy; that one always has a lower seq. A copy with a
//                                           seq past upto was changed since, and belongs to the next round, with the record or
//                                           alias it can depend on. newestCopies takes from a round what counts. An id without
//                                           any line left can come too, or not: what went is told by the viewer records.
//                                           Then the device applies the round (store.js, apply) and its cursor becomes upto.
//                                           Is the last answer's seq past upto, it starts the next round. A round that isn't
//                                           finished is dropped: nothing of it was used.
//                                           The order inside a round: first the deletedAt of every viewer record, because a
//                                           line can have been joined from another id since that Delete all
//                                           (deletes_before_lines). Then every emptiedSeq, because a line can have been made
//                                           again under an id that went (emptied_before_lines). Then everything by seq, and
//                                           with one seq aliases, lines, viewers, markers.
//                                           emptiedSeq: the seq of the viewer's last hard delete. It stays after a restore,
//                                           so a device that was away for both still drops what went: that viewer's rows with
//                                           a seq at or before it. A row with a deletedAt leaves its tombstone, and one with
//                                           something unsent stays. An alias needs none: the rows still held under from
//                                           go when the pull is done (store.js, apply)
//   deleteAll     { viewers, at? | serverAt? } -> { deletedAt }  (at: the device's time, for a delete made offline;
//                                           serverAt: the deletedAt another server gave it, taken as it is; deletedAt:
//                                           the time in server time). viewers is the list of ids it was pressed for: the
//                                           viewer and every id this device knew was merged into it, fixed at the press
//                                           and the same on every retry. The Worker adds none: an id merged in later, or
//                                           unknown here, keeps its lines. Each listed id's own deletedAt becomes the
//                                           later of the two, and the lines made under it lose the sessions that started
//                                           at or before `at` and the opinions given until then. A newer opinion on an
//                                           older line stays, as an opinion-only line. To a new server each id goes alone,
//                                           with its own deletedAt as serverAt. A tombstone stays as it is.
//                                           Nothing at all when no listed id's deletedAt becomes later
//   rekeyViewer   { from, to }           -> {}             (idempotent; the alias is kept for later uploads). The alias
//                                           and every line that moved get the seq of this save. Two lines that meet are
//                                           merged (merge.js). Each id keeps its own deletedAt and markers. When two devices merge a pair in opposite directions the
//                                           first one counts: the other device pulls that alias and drops its own
//   hideViewer    { viewer }             -> {}             (soft; the Worker deletes 30 days after it heard of it, so a new
//                                           server starts the 30 days over. Hiding a hidden one again keeps the first time.
//                                           Tombstones stay after that, as they are: they name nothing, and a line
//                                           deleted by hand must not come back with a restored viewer)
//   restoreViewer { viewer }             -> {}             (also after the hard delete: it starts empty then)
//   mark          { viewer, marker, device?, at? | serverAt? } -> { at, first }  (MARKERS; at, serverAt: as above;
//                                           first: this call wrote it). Belongs to the id it was set for: a kept viewer's
//                                           import is done when it and every id merged into it are marked. Sent again
//                                           after a lost answer or to a new server it gets first false, also when this
//                                           device wrote it: nothing may depend on first being true
//   An operation that needs one more alias, record or marker than SIDE_ROWS (a Delete all: than twice that) does nothing and
//   answers { full: true }. The device takes it off its outbox and changes nothing else.
// Every 2xx answer also has { ok: true, v: 1, now, salt, seq }: the server's clock, the account's salt (made on the first
// call), and the newest seq, this save's own included. A salt that differs from the stored one means another server or a
// pruned account: re-hash and send everything again, that is every row held here that wireLine has an answer for (pulled ones
// and tombstones too), each id's deletedAt, the aliases, which viewers are hidden, and the markers. The cursor belongs to the
// old server: it goes back to 0, and the round that brought the new salt isn't applied.
// An operation without a well-formed viewer (or viewers, from and to) is a 400. Any other status is { error } and, like
// a network error, keeps the lines and retries with backoff.
// Times (stamped does all of it for a line): a server time that is sent is taken as it is, at most the Worker's now. Any
// other time is the sender's: later than sentAt counts as sentAt, and it is shifted by (the Worker's now - sentAt), so it is
// never after its now. So sentAt is stamped again on every attempt. A part with an …After gets at least that + 1, and an
// opinion on a line with a deletedAt at least the delete's + 1; those two aren't capped, because the Worker's own clocks
// differ a little.
// The first accepted start of a line is the one that counts. A start later than its sentAt shows a clock that was set back:
// for an id with a deletedAt that session is refused (BEFORE_DELETE), unless the line has a serverStart, sent or accepted.
//
// ALONG WITH /sync. A device syncs anyway when something was watched, so its lines go in that request: an optional
//   diary: { v: 1, salt, cursor, sentAt, lines }     in the body, lines as in an upload, ALONG_LINES at most, or []
//   and in the answer { diary: { v: 1, now, salt, seq, … } }. That alone is the answer to no lines: past the cursor, or with
//   another salt, there is something to pull. With lines it is also either
//     { results, prev, quota }     as an upload's answer. Only when cursor was the newest seq and the salt the account's: then
//                                  the device had pulled everything, as it has to before it sends (sync.js, run)
//     { behind: true }             else, and nothing was kept: pull at /diary, and send the lines after that. An account
//                                  that has no diary yet, too: its salt is "", and the first call to /diary makes one
//   No diary in the answer: a server from before it, or its part of the sync failed. The lines wait; an older server has no
//   /diary either, so nothing is asked there. The Worker saves the sync's own entries first, and a diary never fails a sync.
//
// BRIDGE ANSWERS (vera/stats/api.js, the same names on window.__dxbi.phone). Frozen with the approved mockups; the expected
// answers for their sample diary are vera/test/fixtures/stats-answers.json, and what that can't show is in
// vera/test/stats/answers-rules.test.mjs. null: it failed, and the page offers Try again.
//   title    { id, type, name, poster? }: the title's id, the merged show's for a split series, and then its name, seasons and
//            episodes too, everywhere (shown in series-merge.js). A picture comes from the id; poster is its address when the
//            id isn't "tt…" and it is known by now (gather.js)
//   day      "YYYY-MM-DD" on this device's clock, as a line's day. Times are ms, durations whole seconds
//   count    how often a film was finished, or how many episodes of a show were: a second time counts again. 0: only its
//            time is known (begun and not finished, or an old total)
//   episodes counted as different ones are those with another videoOf (below), never just another season and episode: a
//            split's episode that the merged show doesn't have has neither
//   estimated: true    some of it is from before the diary, an import or an old total, so the page says "about". Of a person:
//            one of the titles is. Left out otherwise, as every "?" field
//   order    equal ones in a list go by name, compared as plain text (a < b, not localeCompare), then by id
//   an opinion's day and year are those of its opinionAt on this device's clock
//   state    { off?, loading?, full? }, each only when true. off: Watch stats is off; what there is still comes along.
//            loading: this device has nothing yet and its first pull isn't done. full: the server refused lines for space
//
//   statsV3({ v: 3, year?, weekStart })    year: a number, or "all"; without it this year. weekStart: 0 Sunday … 6
//     { v: 3, ...state, year, years, since, story?, totals, chart, topTitles, liked, people, genres, decades, habits, dropped }
//     years        this year, and every other one with a line or an old day (legacyDays in summary.js), newest first.
//                  since: the first day of those, or ""
//     story        the year whose December story is ready, on that year's page and on this year's. It can have fewer than ten
//                  slides, and how many isn't known here: the card doesn't say a number
//     totals       { seconds, estimatedSeconds?, films, episodes, streak?, longestStreak }. films and episodes: the counts of
//                  topTitles added up. seconds: the lines and the old days, and what the imports of that year, in
//                  "all" every one, add to them: that is estimatedSeconds. An old title is never added, the old days have its time. So once there are old
//                  days, topTitles and habits don't add up to seconds.
//                  streak, in days, not on a finished year: up to today, or yesterday while today has nothing, also over New
//                  Year. longestStreak: within the year, and never less than streak. A day counts from 60 s, an old one too
//     chart        { days: [{ day, seconds, before }] }, the last 30, oldest first; before: the same date a year earlier.
//                  A finished year: { months: [12 numbers] }. Lines and old days
//     topTitles    [{ ...title, count, seconds, estimated? }], all of them, most seconds first. seconds: its lines and
//                  the longer of its import and its old total, both of that year only (WatchDiarySpec, beforeDiary). Everything below that
//                  is only an id is in here, so the page takes its name from here and leaves out an id that isn't
//     liked        [title], newest first: the last opinion given that year is a like. A title doesn't need a line for it
//     people       { actors, directors }: [{ name, seconds, titles: [id], estimated? }], three each, those with the most
//                  titles first, then most seconds. titles: most seconds first
//     genres       [{ name, seconds, browse?: { type, genre } }], five, most seconds first. A title counts whole for each of
//                  its genres. browse: what a tap opens
//     decades      [{ decade: 1990, films }], oldest first. Films only, each once, finished or not
//     habits       { hours: [24], weekdays: [7], binge?, again }, in seconds, of lines only. weekdays starts at weekStart, and a
//                  line's weekday is its day's. hours: its seconds counted on from its start, as if it was never paused
//       binge      { id, day, episodes, seconds }: the most episodes of one show in one run, 3 or more. A run: its lines of
//                  one day, finished or not, each starting less than 30 minutes after all those before it ended. episodes: the
//                  different ones; seconds: of all its lines. Of equal runs the first
//       again      [id]: films finished more than once, in any year, the last time in this one. Oldest last time first
//     dropped      [{ ...title, last, seconds }] for a film, [{ ...title, last, watched, aired }] for a show, newest first, in
//                  the year of its last line (last: that line's day). seconds: of that line only. watched: how many different
//                  episodes were finished, in any year, the imports too, so one seen three times is one, and no specials.
//                  aired: as in summary.js
//     Imports and old titles count in "all" and in the year they were watched in, when it is known, and only in totals,
//     topTitles, people, genres and decades (and imports in dropped's watched). Never in the chart, a streak or habits.
//   statsHistory({ before? })              before: next of the answer above it. HISTORY_ROWS rows at a time
//     { ...state, rows, days, next }, and without before also { watches, since, imported, hidden }
//     rows         [{ ...title, day, seconds, opinion?, rating, lines }], one per title and day, newest day first, in a day the
//                  one with the latest start first, equal ones by id (a < b). A row is its day and id: the page puts it in place
//                  of one it has. A line that is deleted or comes in can move a row to where the page has been already: after
//                  every change here, and when the tab opens, it asks again from the start. rows can be empty with a next, when
//                  phone.veraKeep took them all: the page keeps asking
//       opinion    the newest one given on these lines, left out when that is a clear: the thumb. rating: the title's own now,
//                  "like", "dislike" or ""; null: it can't have one here (a Kids viewer, or an id that isn't "tt…"), and then
//                  there's no opinion
//       lines      [{ id, season, episode, start, end, seconds, finished }], oldest first; season and episode null for a film, and
//                  for an episode of a split that the merged show doesn't have
//     days         { day: seconds } for the days in rows, the whole day, also when its rows go on in the next answer
//     next         "" when there is no more. Only this file's callers read it as anything but a text to hand back
//     watches      how many lines Delete all would delete: every one with a start, also what the filters leave out
//     imported     [{ ...title, count, seconds }], the imports that no line covers, most seconds first. []: no banner. Not the
//                  old titles: those are Vera's own, and Remove leaves them
//     hidden       [title], the ids in statsHidden, by name, but none that another filter leaves out (api.js): an 18+ title's name
//                  isn't here with 18+ off. One for each show, also when two of its ids are stored.
//                  Only the id is stored: one that nothing here knows has name "" and type "movie",
//                  because phone.veraKeep drops a title without a type and then it could never be shown again. With 18+ off,
//                  and for a Kids viewer, such a one isn't here: nothing can judge it, and its id leads to a picture
//   statsStory({ year })
//     { year, ready, titles, plays, slides }      ready: STORY_MIN_WATCHES lines that year, finished or not, and today from
//                  STORY_FROM of that year to STORY_TO of the next, both days too.
//     titles       [{ ...title, year?, genres? }], each one that was played that year, most seconds first, and the one of "changed".
//                  Not ready: the three lists are empty. As in statsV3 the page leaves out an id that isn't here; the numbers stay
//     plays        [{ id, start, seconds, finished?, season?, episode? }], every line of that year, oldest first: the slides are
//                  drawn out of them
//     slides       in this order; one with nothing to say is left out
//       { kind: "year", watches }                                        how many lines
//       { kind: "hours", seconds }                                       as totals: old days too, so plays can be less
//       { kind: "week", weekday, films, of, odd?: { id, weekday } }      weekday: 0 is Monday, the one with the most finished films
//                                                                        (the first of equals), of all of them; odd: the only one that
//                                                                        was on another day. 5 films or more
//       { kind: "clock", hour, latest: { id, end } }                     hour: the one most lines start in. latest: the line that ended
//                                                                        latest in a night, and a night lasts until five
//       { kind: "top", id, count, seconds }                              as in topTitles
//       { kind: "binge", id, day, start, end, seconds, episodes: [{ season, episode, start }] }     each episode once, its first start
//       { kind: "genres", genres: [{ name, seconds, titles }] }          the page's five; titles: how many
//       { kind: "oldest", id, year }                                     of two finished films or more, when it is 2 years old or older;
//                                                                        of one year the one played last
//       { kind: "changed", id, opinions: [{ day, opinion }, { day, opinion }] }
//                  The last change between like and dislike of one title, the new one given in that year: what it was and what it
//                  became, each with the day it was first given. The same opinion again, or a clear in between, is no change
//                  (WatchDiarySpec, turns): every opinion is saved twice, on the title and on a line. Not for a title whose
//                  newest opinion of that year is a clear. Of more titles the latest change
//       { kind: "left", id, watched, aired, last }                       of dropped's shows the one with the most watched, 2 or more
//       { kind: "actor", name, seconds, count, titles: 5 }               people's first, with 2 titles or more
//       { kind: "director", name, count, titles: 8 }                     of people's the one with the most films, 3 or more; only films
//       { kind: "end", seconds, films, episodes }                        as totals
//   statsDecadeTitles({ decade })
//     { items, seen }                      items: [{ ...title, year }], not seen yet, best rated first. seen: [title],
//                                          that decade's films in "all", most seconds first
//   statsDeleteLine({ ids })               lines, all or none. The page asks when its Undo has gone
//   statsSetOpinion({ id, type, name, kind })                              kind: "like", "dislike", "clearLike", "clearDislike"
//                                          For the whole merged show: a clear also takes a like made on its split (opinions.js)
//   statsHide({ id, type, name, hidden }), statsDeleteAll(), statsRemoveImport()
//                                          hidden true stores id. false takes out every stored id of that show (idsOf in
//                                          series-merge.js): one can be of a split, hidden before it was known to be one
//     { ok, reason? }                      reason: "off" (nothing here can do it), "full" (HIDDEN_TITLES), "failed"
// Titles are only ever in topTitles, liked, dropped, rows, imported, hidden, titles, items and seen, so those are what
// phone.veraKeep judges (VERA_LISTS). That is a second look: vera/stats/api.js filters every answer itself, on every target,
// and before anything is counted.
const veraDiaryContract = (() => {
  const NUMBERS = Object.freeze({
    LINE_BYTES: 700,                      // as lineBytes counts
    UPLOAD_LINES: 200,
    ALONG_LINES: 20,                      // with a /sync; more go to /diary by themselves
    PULL_BYTES: 1024 * 1024,              // of packs in one answer, unless a single one is larger
    HISTORY_ROWS: 200,
    LINES: 16000,                         // an account. New ones are refused past it; deletes past twice that. While
                                          // a job hasn't reached every part (diary.sql) the count can be too high: then
                                          // new ones go in until twice that too, or a Delete all would leave no room yet
    SIDE_ROWS: 500,                       // aliases, viewer records and markers together; a Delete all: twice that
    PARTS: 32,                            // the Worker's rows for an account's lines (partOf)
    PART_LINES: 1500,                     // … and so many in one: LINES divides over them, but a row can't pass 2 MB
    RECENT_LINES: 60,                     // … and about as many as it keeps by themselves, the ones changed last
    IMPORT_TITLES: 300,                   // per run
    HIDDEN_TITLES: 2000,                  // statsHidden:<viewer>: refuses a new hide; merging two lists may go over it
    POSTER_LOOKUPS: 20,                   // per page open
    META_AT_ONCE: 2,
    META_PER_MINUTE: 30,
    RECLASSIFY_PER_LAUNCH: 20,
    MIN_WATCH_SECONDS: 5 * 60,
    JOIN_MS: 10 * 60 * 1000,              // a retry or restart of the same video continues its line
    GAVE_UP_MS: 7 * 86400000,
    DROPPED_MS: 30 * 86400000,
    HARD_DELETE_MS: 30 * 86400000,        // after hideViewer
    STORY_MIN_WATCHES: 10,
    STORY_FIRST: 2027,                    // the first year with one: 2026 had the diary for its last days only
    STORY_FROM: "12-01",
    STORY_TO: "01-15",
    NAME_CHARS: 100,
    TITLE_ID_BYTES: 80,                   // (as JSON) a line with ids this long still fits LINE_BYTES
    VIDEO_ID_BYTES: 120,
    STUB_CHARS: 300,
    STUBS: 10,
    CAST: 3,
    DIRECTORS: 3,
    GENRES: 3,
  });
  const SOURCES = Object.freeze(["vera", "estimated", "opinion"]);
  const OPINIONS = Object.freeze(["like", "dislike", ""]);
  const CLASSES = Object.freeze(["clean", "adult", "legacy"]);
  // removed: the import was taken away (Remove), so what another device was still adding goes there too. cutover: per device
  const MARKERS = Object.freeze({ IMPORT: "import", REMOVED: "removed", OPINIONS: "opinions", CUTOVER: "cutover" }); // (cutover: The apps don't set it: legacy.js, veraCutover, keeps it with the old stats)
  const VIEWER_STATES = Object.freeze(["hidden", "restored", "deleted"]);
  const OPS = Object.freeze(["upload", "pull", "deleteAll", "rekeyViewer", "hideViewer", "restoreViewer", "mark"]);
  const REJECT = Object.freeze({
    BAD: "bad-line",
    BIG: "too-big",
    NOT_CLEAN: "not-clean",
    BEFORE_DELETE: "before-delete",
    VIEWER_DELETED: "viewer-deleted",
  });
  // Times that are sent beside the device's own (TIMES)
  const SERVER_TIMES = Object.freeze(["serverStart", "serverEditedAt", "serverOpinionAt", "serverDeletedAt"]);
  const AFTER = Object.freeze(["editedAfter", "opinionAfter", "deletedAfter"]);
  const WIRE_FIELDS = Object.freeze([
    "id", "viewer", "titleId", "videoId", "season", "episode", "type", "name", "day", "start", "end", "seconds",
    "duration", "year", "runtime", "cast", "directors", "genres", "finished", "opinion", "opinionAt", "opinionBy",
    "editedAt", "editedBy", "deletedAt", "device", "source", "adult", ...SERVER_TIMES, ...AFTER,
  ]);
  const SERVER_FIELDS = Object.freeze(["seq", "serverEnd", "madeUnder"]); // only handed out
  const DEVICE_FIELDS = Object.freeze(["rawId", "classPending", "streamStubs", "rejected", "unsent", "local"]);
  const UNSENT = Object.freeze(["session", "opinion", "delete"]);
  const OPINION_FIELDS = ["opinion", "opinionAt", "opinionBy", "serverOpinionAt", "opinionAfter"];
  const TOMBSTONE_FIELDS = Object.freeze(["id", "viewer", "deletedAt", "serverDeletedAt", "deletedAfter", ...OPINION_FIELDS]);
  // newerThan: the parts whose stamps a new write of this one has to beat. A delete covers any session, however late
  const PARTS = {
    session: { own: "editedAt", server: "serverEditedAt", after: "editedAfter", by: "editedBy", newerThan: ["session"] },
    opinion: {
      own: "opinionAt", server: "serverOpinionAt", after: "opinionAfter", by: "opinionBy", newerThan: ["opinion", "delete"],
    },
    delete: { own: "deletedAt", server: "serverDeletedAt", after: "deletedAfter", newerThan: ["delete", "opinion"] },
  };

  // Raw ids. There is no parser: title ids hold colons themselves ("kitsu:1").
  const video = (titleId, season, episode) =>
    (season == null || episode == null ? `${titleId}` : `${titleId}:${season}:${episode}`);
  // Which film or episode a line is of. When wireLine leaves the videoId out, this gives the same one without it, but for
  // a line whose ids alone are too long
  const videoOf = (line) => line.videoId || video(line.titleId, line.season, line.episode);
  const rawSession = (device, start, titleId, season, episode) => `${device}:${start}:${video(titleId, season, episode)}`;
  const rawImport = (titleId, season, episode) => `import:${video(titleId, season, episode)}`;
  const rawLegacy = (titleId) => `legacy:${titleId}`;
  const rawOpinion = (titleId) => `opinion:${titleId}`;
  // The new id of a line that was deleted on the server for its class (store.js). No device id has a "-", so it can't be
  // another line's. A second time makes one that only this device can rebuild
  const rawAgain = (raw) => `again-${raw}`;

  // The raw ids a pulled line can have been made from; the one whose opaqueId is the line's id is its rawId.
  const rawIdCandidates = (line) => {
    if (!line || !line.titleId) return [];
    const raws = line.source === "opinion" ? [rawOpinion(line.titleId)]
      : line.source === "estimated" ? [rawImport(line.titleId, line.season, line.episode), rawLegacy(line.titleId)]
        : [rawSession(line.device, line.start, line.titleId, line.season, line.episode)];
    return [...raws, ...raws.map(rawAgain)];
  };

  // An empty salt is allowed: a device that never reached a server uses "" and re-hashes when it gets one.
  const opaqueId = async (salt, raw, subtle = crypto.subtle) => {
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(`${salt || ""}${raw}`));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  };

  // The part of the Worker's store that a line is in, by its id. An import goes up sorted by it
  const partOf = (id) => parseInt(id.slice(0, 2), 16) >> 3;

  // The lines of one round of a pull that the device has to apply, by seq: of each id the newest copy past the cursor, as
  // long as it isn't from after the round began
  const newestCopies = (copies, { cursor, upto }) => {
    const newest = new Map();
    for (const copy of copies) {
      if (copy.seq > cursor && copy.seq <= upto && !(newest.get(copy.id)?.seq >= copy.seq)) newest.set(copy.id, copy);
    }
    return [...newest.values()].sort((a, b) => a.seq - b.seq)
      .flatMap(({ id, seq, lines }) => lines.map((line) => ({ ...line, id, seq })));
  };

  const missing = (v) => v == null;
  const isTombstone = (line) => !missing(line.deletedAt) && missing(line.titleId);

  const jsonBytes = (value) => new TextEncoder().encode(JSON.stringify(value)).length;
  // What counts for LINE_BYTES and the quota: all but the server's times, which are only a few numbers
  const lineBytes = (line) => {
    const counted = Object.entries(line).filter(([key]) => !SERVER_TIMES.includes(key) && !AFTER.includes(key));
    return jsonBytes(Object.fromEntries(counted));
  };
  // What a part's server time is, or else the least that it will be: a write that replaces it has to beat that. 0: nothing
  // is known
  const least = (line, { own, server, after }) => {
    if (missing(line[own])) return 0;
    return line[server] ?? (missing(line[after]) ? 0 : line[after] + 1);
  };

  // What is sent for a stored line: only wire fields, under the id it was made under, and shortened to fit (cast first,
  // then directors, genres, a videoId that the title, season and episode give too, name). An addon's own videoId
  // ("kitsu:1:5" of season 1) stays: without it the line would be of another episode. Only when the line is too long with
  // no name at all, which takes ids of the greatest length, does it go too. null: the line may not leave this
  // device. A deleted line is sent as its tombstone, whatever the row still holds, unless an opinion that may be sent
  // brought it back; a tombstone goes under the row's viewer.
  const wireLine = (line) => {
    if (line.local) return null;
    const clean = line.adult === "clean";
    const gone = !missing(line.deletedAt) && !(clean && line.source === "opinion" && line.titleId && line.opinion);
    if (!gone && !clean) return null;
    const out = {};
    for (const key of gone ? TOMBSTONE_FIELDS : WIRE_FIELDS) if (line[key] != null) out[key] = line[key];
    if (!gone) out.viewer = line.madeUnder || line.viewer;
    else if (out.opinion === "") out.opinionBy = line.opinionBy || line.device;
    else for (const key of OPINION_FIELDS) delete out[key];
    const plain = out.videoId === video(out.titleId, out.season, out.episode);
    for (const key of ["cast", "directors", "genres", ...(plain ? ["videoId"] : [])]) {
      if (lineBytes(out) <= NUMBERS.LINE_BYTES) return out;
      delete out[key];
    }
    const cut = (row) => {
      while (row.name && lineBytes(row) > NUMBERS.LINE_BYTES) row.name = Array.from(row.name).slice(0, -1).join("");
      return row;
    };
    const short = cut({ ...out });
    if (lineBytes(short) <= NUMBERS.LINE_BYTES) return short;
    delete out.videoId;
    return cut(out);
  };

  // The line that was sent, with the times the Worker gives it. `first`: the serverStart it has for that line already. The
  // device calls it too, on the line it sent and with the answer's now, to know the times before the next pull.
  const stamped = (line, { sentAt, now, first = 0 }) => {
    const out = { ...line };
    const turned = (t) => (t ? Math.max(1, Math.min(t, sentAt) + now - sentAt) : 0);
    for (const part of Object.values(PARTS)) {
      const { own, server, after } = part;
      if (missing(line[own])) continue;
      out[server] = missing(line[server]) ? Math.max(turned(line[own]), least(line, part)) : Math.min(line[server], now);
      delete out[after];
    }
    if (!missing(line.deletedAt) && !missing(line.opinion)) {
      out.serverOpinionAt = Math.max(out.serverOpinionAt, out.serverDeletedAt + 1);
    }
    if (isTombstone(line)) return out;
    out.serverStart = first || (line.serverStart ? Math.min(line.serverStart, now) : turned(line.start));
    out.serverEnd = line.start && out.serverStart ? Math.min(now, out.serverStart + line.end - line.start) : 0;
    return out;
  };

  // The own stamp of a write made here at `now`: later than every write it replaces that no server has stamped, also when
  // the clock was set back in between, and never the stamp of the write that is there. also: the other rows that are read as
  // one line with this one.
  const nextStamp = (line, part, now, also = []) => Math.max(now, ...[line, ...also].flatMap((row) =>
    PARTS[part].newerThan.map((other) => {
      const { own, server } = PARTS[other];
      if (missing(row[own])) return 0;
      return missing(row[server]) || (other === part && row[own] === now) ? row[own] + 1 : 0;
    })));

  // The row after a write made on this device, `device`: `fields` (what was written), the part's stamp and writer, its
  // …After, unsent, and no rejected. also, as in nextStamp: the write has to beat what is on those rows too, and they stay
  // as they are. A delete leaves the tombstone, and so does a clear on a row with a deletedAt. An
  // opinion that brings a tombstone back needs all of an opinion-only line in fields; with class "clean" the row loses
  // local, and its delete is sent too. A stamp in fields is kept: one rating on two rows has one stamp (opinions.js).
  const written = (line, part, { now, device, fields = {}, also = [] }) => {
    const { own, server, after, by, newerThan } = PARTS[part];
    const floor = Math.max(...[line, ...also].flatMap((row) => newerThan.map((other) => least(row, PARTS[other]))));
    const cleared = part === "opinion" && !missing(line.deletedAt) && fields.opinion === "";
    const kept = part === "delete" ? ["id", "viewer"] : TOMBSTONE_FIELDS;
    const stays = ([key]) => !(cleared || part === "delete") || [...kept, "rawId", "seq", "local"].includes(key);
    const out = Object.fromEntries(Object.entries(line).filter(stays));
    for (const key of ["rejected", server, after, ...(part === "session" ? ["serverEnd"] : [])]) delete out[key];
    out[own] = nextStamp(line, part, now, also);
    if (floor) out[after] = floor;
    Object.assign(out, fields);
    const shared = out.local && out.adult === "clean";
    if (shared) delete out.local;
    if (by && device === out.device) delete out[by];
    else if (by) out[by] = device;
    out.unsent = part === "delete" ? [part] : [...new Set([...(line.unsent || []), ...(shared ? ["delete"] : []), part])];
    return out;
  };

  // The row once the Worker is known to have `theirs`: a line this device sent, as stamped by its answer, or a pulled one
  // (the answer to an upload can get lost), also one of another viewer that is read as one line with this row: the Worker
  // makes one of them. For each part of theirs:
  //   the row's own write     it is accepted: it gets the server time, and isn't unsent any more
  //   an older one, while a part of the row that has to beat it (newerThan) is still waiting: that part gets its server
  //                           time as …After. What this device wrote is older by its own stamp: nextStamp makes that true
  //                           for all that no server had stamped. What another one wrote is older when the waiting part,
  //                           compared as in TIMES, isn't before it. That is only a guess, but once this device has shown
  //                           its write as the newer one the Worker has to agree, or the two keep different rows for good
  // Waiting: unsent names it. The row's own delete counts for its waiting opinion too. Nothing else of the row changes, and
  // which parts of theirs the row takes is for mergeLines: the …After never changes that, but for a tie, which the waiting
  // part wins.
  const settled = (row, theirs, { device, skew }) => {
    const out = { ...row };
    const writer = (line, by) => line[by] || line.device;
    const raise = (part, floor) => {
      const { server, after } = PARTS[part];
      if (floor && out.unsent?.includes(part) && missing(out[server])) out[after] = Math.max(out[after] || 0, floor);
    };
    const beats = (part, other) => {
      const [{ own }, { own: theirOwn, server, by }] = [PARTS[part], PARTS[other]];
      if (missing(row[own])) return false;
      // A delete doesn't say who wrote it: between two of them either sign will do
      const mine = by ? writer(theirs, by) === device : part === other;
      return (mine && theirs[theirOwn] < row[own])
        || ((!mine || !by) && Math.max(row[own] + skew, least(row, PARTS[part])) >= theirs[server]);
    };
    for (const [part, { own, server, after, by }] of Object.entries(PARTS)) {
      if (missing(theirs[own]) || missing(theirs[server])) continue;
      if (row[own] === theirs[own] && (!by || writer(row, by) === writer(theirs, by))) {
        out[server] = theirs[server];
        delete out[after];
        if (part === "session") out.serverEnd = theirs.serverEnd;
        if (out.unsent) out.unsent = out.unsent.filter((one) => one !== part);
      } else {
        for (const mine of UNSENT) if (PARTS[mine].newerThan.includes(part) && beats(mine, part)) raise(mine, theirs[server]);
      }
    }
    if (out.unsent && !out.unsent.length) delete out.unsent;
    raise("opinion", least(out, PARTS.delete));
    if (!isTombstone(row) && !row.serverStart && theirs.serverStart) out.serverStart = theirs.serverStart;
    return out;
  };

  // Numbers and ids have a longest form, so the longest line there can be is known to fit
  const whole = (n, max = 9999999999999) => Number.isSafeInteger(n) && n >= 0 && n <= max;
  const amount = (n) => whole(n, 99999999);
  const text = (s, max) => typeof s === "string" && s.length <= max;
  const fits = (s, max) => typeof s === "string" && s !== "" && jsonBytes(s) - 2 <= max;
  const names = (list, max) => Array.isArray(list) && list.length <= max && list.every((s) => text(s, 100) && s !== "");
  const deviceId = (s) => typeof s === "string" && /^[a-z0-9]{1,16}$/.test(s);
  const viewerId = (s) => typeof s === "string" && /^[\w-]{1,40}$/.test(s);
  const stubs = (list) => Array.isArray(list) && list.length <= NUMBERS.STUBS && list.every((stub) =>
    stub && text(stub.text, NUMBERS.STUB_CHARS) && (missing(stub.cut) || typeof stub.cut === "boolean"));
  const unsent = (list) =>
    Array.isArray(list) && new Set(list).size === list.length && list.every((part) => UNSENT.includes(part));
  const day = (s) => s === "" || (typeof s === "string" && /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/.test(s));

  const shaped = (l) => {
    if (typeof l.id !== "string" || !/^[0-9a-f]{64}$/.test(l.id) || !viewerId(l.viewer)) return false;
    if ((!missing(l.madeUnder) && !viewerId(l.madeUnder)) || (!missing(l.deletedAt) && !whole(l.deletedAt))) return false;
    if (!missing(l.opinionBy) && !deviceId(l.opinionBy)) return false;
    if (missing(l.opinion) !== missing(l.opinionAt)) return false;
    if (!missing(l.opinion) && (!OPINIONS.includes(l.opinion) || !whole(l.opinionAt))) return false;
    // A time of the server's, or what a part is newer than, belongs to a part that is there, and never both
    for (const { own, server, after } of Object.values(PARTS)) {
      const given = [server, after].filter((key) => !missing(l[key]));
      if (given.length > (missing(l[own]) ? 0 : 1) || !given.every((key) => whole(l[key]))) return false;
    }
    for (const key of ["serverStart", "serverEnd"]) if (!missing(l[key]) && !whole(l[key])) return false;
    if (!missing(l.local) && l.local !== true) return false;
    if (isTombstone(l)) {
      return !l.opinion && missing(l.opinion) === missing(l.opinionBy) && missing(l.madeUnder) && missing(l.serverEnd)
        && WIRE_FIELDS.every((key) => missing(l[key]) || TOMBSTONE_FIELDS.includes(key));
    }
    if (l.local && (missing(l.deletedAt) || l.adult === "clean")) return false;
    if (!CLASSES.includes(l.adult) || !deviceId(l.device) || !SOURCES.includes(l.source)) return false;
    if (!missing(l.editedBy) && !deviceId(l.editedBy)) return false;
    if (!missing(l.deletedAt) && !(l.source === "opinion" && l.opinion)) return false;
    if (!whole(l.editedAt)) return false;
    if (!fits(l.titleId, NUMBERS.TITLE_ID_BYTES) || !fits(l.type, 20)) return false;
    if (Array.from(typeof l.name === "string" ? l.name : "").length > NUMBERS.NAME_CHARS || typeof l.name !== "string") return false;
    if (!missing(l.videoId) && !fits(l.videoId, NUMBERS.VIDEO_ID_BYTES)) return false;
    if (missing(l.season) !== missing(l.episode)) return false;
    if (!missing(l.season) && !(amount(l.season) && amount(l.episode))) return false;
    if (!day(l.day) || !whole(l.start) || !whole(l.end) || l.end < l.start || !amount(l.seconds)) return false;
    if (typeof l.finished !== "boolean") return false;
    for (const key of ["duration", "year", "runtime"]) if (!missing(l[key]) && !amount(l[key])) return false;
    if (!missing(l.cast) && !names(l.cast, NUMBERS.CAST)) return false;
    if (!missing(l.directors) && !names(l.directors, NUMBERS.DIRECTORS)) return false;
    if (!missing(l.genres) && !names(l.genres, NUMBERS.GENRES)) return false;
    // A session has a start and a day; a line that only carries an opinion must carry one
    if (l.source === "vera") return l.start > 0 && l.day !== "";
    return l.source !== "opinion" || !missing(l.opinion);
  };

  // { ok: true } or { ok: false, reason } (REJECT). `upload`: the Worker's reading of a line it was sent, which also
  // refuses fields that must not leave a device, SERVER_FIELDS and any class but "clean" (a tombstone has none).
  const validateLine = (line, { upload = false } = {}) => {
    const no = (reason) => ({ ok: false, reason });
    if (!line || typeof line !== "object" || Array.isArray(line)) return no(REJECT.BAD);
    const known = upload ? WIRE_FIELDS : [...WIRE_FIELDS, ...SERVER_FIELDS, ...DEVICE_FIELDS];
    if (!Object.keys(line).every((key) => known.includes(key))) return no(REJECT.BAD);
    if (!missing(line.streamStubs) && !stubs(line.streamStubs)) return no(REJECT.BAD);
    if (!missing(line.unsent) && !unsent(line.unsent)) return no(REJECT.BAD);
    if (line.unsent?.includes("session") && (isTombstone(line) || line.source === "opinion")) return no(REJECT.BAD);
    if (!shaped(line)) return no(REJECT.BAD);
    if (upload && !isTombstone(line) && line.adult !== "clean") return no(REJECT.NOT_CLEAN);
    if (upload && lineBytes(line) > NUMBERS.LINE_BYTES) return no(REJECT.BIG);
    return { ok: true };
  };

  return Object.freeze({
    VERSION: 1, PATH: "/diary", NUMBERS, SOURCES, OPINIONS, CLASSES, MARKERS, VIEWER_STATES, OPS, REJECT,
    WIRE_FIELDS, SERVER_TIMES, AFTER, SERVER_FIELDS, DEVICE_FIELDS, TOMBSTONE_FIELDS, UNSENT,
    videoOf, rawSession, rawImport, rawLegacy, rawOpinion, rawAgain, rawIdCandidates, opaqueId, partOf, newestCopies,
    isTombstone, lineBytes, wireLine, validateLine, stamped, nextStamp, written, settled,
  });
})();

/* VERA:SUBMODULE vera/stats/merge.js */
// The one merge the plugin and the sync Worker share. One namespaced object, because the Worker's files are joined as
// plain script (vera/sync/worker/common.js already owns names like `same` and `bytes`).
// Proved in WatchDiarySpec (join, converges, counted_any_order).
//
//   mergeLines(mine | null, theirs, { pulled, cutOf, skew, device }) -> line | null
//     Two copies of one [viewer, id]: on the Worker (its line and one it is sent, or two that a viewer merge brings
//     together), and on a device its row and a pulled line (pulled: true). Never two rows of the device: those stay apart
//     (store.js, THE ROWS OF ONE LINE). First each field group is joined on its own, then what a delete covers goes (null:
//     nothing is left):
//       session fields  the newest editedAt; a tie goes to the higher editedBy || device, then to what was written (end,
//                       seconds, finished, the rest), so two devices never keep different copies
//       opinion fields  the newest opinionAt; a tie goes to the clear (""), then to the device, then to "like"
//       deletedAt       the latest, and it is never taken off again
//       then            a row with a deletedAt has no session, however late one arrives. A like or dislike strictly newer
//                       than the delete makes it an opinion-only line; else it is a tombstone (contract.js, isTombstone),
//                       which keeps a clear newer than the delete
//     An opinion-only line made of a session: source "opinion", device the opinion's writer (so no opinionBy), day "", start,
//     end, seconds and serverEnd 0, finished false, editedAt = opinionAt, serverEditedAt = serverOpinionAt when it has one,
//     serverStart as it was (0 without). It keeps titleId, type, name and adult, and what isn't merged: id, viewer,
//     madeUnder, seq, rawId, local. No other session field stays, and "session" is never unsent.
//     The Delete all of the id the line was made under (madeUnder, else viewer) covers a session when start <= deletedAt,
//     and an opinion when opinionAt <= deletedAt.
//     cutOf(id): that id's own Delete all in server time, 0 when it has none. A tombstone is never checked against one: which
//     id it was made under isn't known. Nor is what a row becomes next to a pulled tombstone: the row was checked before, and
//     the tombstone's clear stays on the Worker.
//     mine null: a pulled line with no row here, or a row whose server time was only learned now (store.js, apply and
//     settle). Nothing is merged, only what a delete covers goes.
//     madeUnder: a pulled line's always, also when it has none; mine stays only next to a pulled tombstone. On the Worker the
//     id with the older Delete all, with equal ones the kept viewer. What the Delete all of that id covers goes.
//     Times are always compared in server time: a part's own, or the guess that contract.js (TIMES) makes for one that has
//     none (on the Worker every part has it). The winner brings its stamps along, all kinds. serverStart is the one accepted
//     first: a pulled line's, else the row's; of two on the Worker the earlier. 0 is none, so a rating without a session never
//     takes the start of one away, and serverEnd follows it. seq is never compared, the answer keeps the higher.
//     pulled: theirs is the Worker's answer, which has merged every part it accepted from here already. First of all
//     mine = veraDiaryContract.settled(mine, theirs, { device, skew }): the answer to an upload can have been lost, and then
//     the guess alone could take this device's older write for the newer one. It also makes sure that what wins here wins
//     on the Worker. Then what a delete covers goes from mine, before anything is joined: with a new skew the guess for a
//     waiting like can fall under a Delete all, and it may not take the place of a clear that the Worker's tombstone still
//     has. After that a session or an opinion is compared only when mine.unsent names it; any other takes theirs,
//     also when theirs has none. Two writes of one device (the same editedBy || device, or opinionBy || device) need no
//     guess: mine wins when its …After is at or past their server time, else the later own stamp does.
//     deletedAt is always compared, or a delete the server lost would be lost here too: when mine is the later one,
//     "delete" is unsent again. The answer's unsent names the parts where mine won.
//     The Worker never calls settled (no device is given): it has every time.
//     adult: the row is "clean" only when both copies are, else "adult" beats "legacy". So a like that has to stay here
//     isn't sent because another device found the title clean. A tombstone has no class: the other copy's counts.
//     classPending and streamStubs stay as mine has them. Nothing is moved to a new id for a class (that is reclassify's).
//     rejected stays while something is still unsent.
//     local goes: a pulled line shows that a server has it. The delete is unsent then, when the row has one that wins.
//     name and type are labels, not merged: the session's, else the opinion's; a device takes the pulled ones. cast,
//     directors, genres and a plain videoId may have been left out to fit LINE_BYTES (wireLine), so a device keeps its own when
//     the pulled session has none.
//   asOne(viewer, rows, skew) -> line | null
//     The rows of one id that a device reads as one line of `viewer`, to show and to count. Never stored and never sent:
//     the Worker's own join of them can still turn out differently. Joined as above, with every part compared, sent or not,
//     and serverStart as on the Worker. What each row's own Delete all covers is gone from it already. A `local` row's delete
//     is only its own: next to another row it counts for nothing but its opinion, or one that no server hears of would hide
//     what the other devices show. The answer has the rows' rawId and no seq, unsent, local, rejected or madeUnder.
//   overlaps(a, b, skew) -> boolean
//     Same viewer, same video (veraDiaryContract.videoOf), and start..end overlap in server time (two devices, or a retry
//     the join missed). A line's end is its start in server time + end - start.
//   countOnce(lines, skew) -> lines
//     The lines to count: overlapping playback of one video by one viewer counts once. Sorted by start, then one sweep
//     that carries the latest end, because pairs alone miss A-B-C where only the neighbours touch. A group
//     comes back as its first line, with the time that all of them played together.
//   timeOf(line, "session" | "opinion" | "delete", skew) -> number | null
//     When that part was written, in server time, or the guess of contract.js (TIMES). null: the line has no such part.
const veraDiaryMerge = (() => {
  const C = veraDiaryContract;
  const OPINION = ["opinion", "opinionAt", "opinionBy", "serverOpinionAt", "opinionAfter"];
  const DELETE = ["deletedAt", "serverDeletedAt", "deletedAfter"];
  const ROW = ["id", "viewer", "rawId", "seq", "local"]; // what no part owns
  const PARTS = {
    session: ["editedAt", "serverEditedAt", "editedAfter"],
    opinion: ["opinionAt", "serverOpinionAt", "opinionAfter"],
    delete: ["deletedAt", "serverDeletedAt", "deletedAfter"],
  };
  const REST = ["name", "duration", "year", "runtime", "cast", "directors", "genres"]; // breaks the last tie of two sessions
  const MAY_BE_CUT = ["cast", "directors", "genres", "videoId"]; // (wireLine)
  const missing = (v) => v == null;
  const only = (line, keys) => Object.fromEntries(keys.filter((key) => !missing(line[key])).map((key) => [key, line[key]]));
  const without = (line, keys) => Object.fromEntries(Object.entries(line).filter(([key]) => !keys.includes(key)));
  const hasSession = (line) => line.source !== "opinion" && !C.isTombstone(line);
  const hasOpinion = (line) => !missing(line.opinion);
  const hasDelete = (line) => !missing(line.deletedAt);

  // Server time, or the guess of contract.js (TIMES) for a part that has none. The Worker's lines always have it
  const timeOf = (line, part, skew) => {
    const [own, server, after] = PARTS[part];
    if (missing(line[own])) return null;
    return line[server] ?? Math.max(line[own] + skew, missing(line[after]) ? 0 : line[after] + 1);
  };
  const startOf = (line, skew) => line.serverStart || (line.start ? line.start + skew : 0);
  const writerOf = (line, part) => (part === "session" ? line.editedBy : line.opinionBy) || line.device || "";
  const madeOf = (line) => line.madeUnder || line.viewer;

  const RANK = {
    // (serverEnd last: one write can have been stamped twice, the second time when more of it was over)
    session: (l, skew) => [timeOf(l, "session", skew), writerOf(l, "session"), l.end, l.seconds, l.finished,
      JSON.stringify(REST.map((key) => l[key] ?? null)), l.serverEnd || 0],
    opinion: (l, skew) => [timeOf(l, "opinion", skew), l.opinion === "", writerOf(l, "opinion"), l.opinion === "like"],
    delete: (l, skew) => [timeOf(l, "delete", skew)],
  };
  // > 0: a is the later write of this part. The first difference decides
  const compare = (part, a, b, skew) => {
    const [x, y] = [RANK[part](a, skew), RANK[part](b, skew)];
    const i = x.findIndex((value, at) => value !== y[at]);
    return i < 0 ? 0 : x[i] > y[i] ? 1 : -1;
  };
  const latest = (part, rows, skew) => (rows.length ? rows.reduce((a, b) => (compare(part, b, a, skew) > 0 ? b : a)) : null);

  // … and why the server refused those, if it did
  const stillUnsent = (line, parts) => {
    const unsent = (line.unsent || []).filter((part) => parts.includes(part));
    return unsent.length ? { unsent, ...only(line, ["rejected"]) } : {};
  };
  // What a delete covers is taken off: the row's own, and a Delete all at `wiped` (0: none). null: nothing is left
  const strip = (line, wiped, skew) => {
    const dead = hasDelete(line);
    const opinion = hasOpinion(line) && timeOf(line, "opinion", skew) > Math.max(dead ? timeOf(line, "delete", skew) : 0, wiped);
    if (hasSession(line) && !dead && (!wiped || startOf(line, skew) > wiped)) {
      return opinion || !hasOpinion(line) ? line
        : { ...without(line, [...OPINION, "unsent", "rejected"]), ...stillUnsent(line, ["session", "delete"]) };
    }
    if (opinion && (line.opinion || !dead)) {
      return {
        ...only(line, [...ROW, "madeUnder", "titleId", "type", "name", "adult", "classPending", "streamStubs", ...DELETE]),
        ...without(only(line, OPINION), ["opinionBy"]),
        device: line.opinionBy || line.device, source: "opinion", day: "", start: 0, end: 0, seconds: 0, finished: false,
        editedAt: line.opinionAt, ...(missing(line.serverOpinionAt) ? {} : { serverEditedAt: line.serverOpinionAt }),
        serverStart: line.serverStart || 0, serverEnd: 0, ...stillUnsent(line, ["opinion", "delete"]),
      };
    }
    if (!dead) return null;
    return {
      ...only(line, [...ROW, ...DELETE, ...(opinion ? OPINION : [])]),
      ...(opinion ? { opinionBy: line.opinionBy || line.device } : {}),
      ...stillUnsent(line, ["delete", ...(opinion ? ["opinion"] : [])]),
    };
  };
  // … with the Delete all of the id the line was made under. Which one a tombstone was made under isn't known
  const covered = (line, cutOf, skew) => (C.isTombstone(line) ? strip(line, 0, skew) : strip(line, cutOf(madeOf(line)), skew));

  const joinClass = (...classes) => ["adult", "legacy", "clean"].find((one) => classes.includes(one));

  // One line of the parts that won. The session brings its fields and labels, else the opinion does
  const put = (session, opinion, gone) => {
    const out = {
      ...without(session || opinion || gone, [...OPINION, ...DELETE, "unsent"]), ...only(opinion || {}, OPINION), ...only(gone || {}, DELETE),
    };
    // Only named when it isn't the line's own device
    const by = opinion && writerOf(opinion, "opinion");
    if (by && by !== out.device) out.opinionBy = by;
    else delete out.opinionBy;
    return out;
  };
  // The start that was accepted first; 0 is none
  const firstStart = (out, rows) => {
    const starts = rows.map((row) => row.serverStart).filter(Boolean);
    if (starts.length) out.serverStart = Math.min(...starts);
    if (out.serverEnd && out.serverStart) out.serverEnd = Math.min(out.serverEnd, out.serverStart + out.end - out.start);
  };

  // Two lines of the Worker
  const joined = (a, b, cutOf) => {
    const rows = [a, b];
    const out = put(latest("session", rows.filter(hasSession), 0), latest("opinion", rows.filter(hasOpinion), 0), latest("delete", rows.filter(hasDelete), 0));
    const live = rows.filter((row) => !C.isTombstone(row));
    delete out.madeUnder;
    if (live.length) {
      out.serverStart = 0;
      firstStart(out, live);
      out.adult = joinClass(...live.map((row) => row.adult));
      // The id with the older Delete all, so that none covers more than it was pressed for
      const rank = (id) => [cutOf(id), id === out.viewer ? 0 : 1, id];
      const [made] = live.map(madeOf).sort((x, y) => {
        const [p, q] = [rank(x), rank(y)];
        return p[0] - q[0] || p[1] - q[1] || (p[2] < q[2] ? -1 : p[2] > q[2] ? 1 : 0);
      });
      if (made !== out.viewer) out.madeUnder = made;
    }
    if (!missing(a.seq) || !missing(b.seq)) out.seq = Math.max(a.seq || 0, b.seq || 0);
    // A clear that ends up on a tombstone is never asked of a Delete all
    const left = strip(out, 0, 0);
    return left && covered(left, cutOf, 0);
  };

  // A waiting write of this device against a pulled one. Of two of its own writes the stamps tell
  const beats = (part, mine, theirs, skew) => {
    const [own, server, after] = PARTS[part];
    if (part !== "delete" && missing(mine[server]) && writerOf(mine, part) === writerOf(theirs, part)) {
      if (!missing(mine[after]) && mine[after] >= theirs[server]) return true;
      if (mine[own] !== theirs[own]) return mine[own] > theirs[own];
    }
    return compare(part, mine, theirs, skew) > 0;
  };
  // A device's row and the Worker's line
  const taken = (row, theirs, { cutOf, skew, device }) => {
    const mine = C.settled(row, theirs, { device, skew });
    const left = covered(mine, cutOf, skew);
    const unsent = [];
    const choose = (part, there) => {
      const m = left && there(left) && (part === "delete" || left.unsent?.includes(part)) ? left : null;
      const t = there(theirs) ? theirs : null;
      if (!m || (t && !beats(part, m, t, skew))) return t;
      unsent.push(part);
      return m;
    };
    const [session, opinion, gone] = [choose("session", hasSession), choose("opinion", hasOpinion), choose("delete", hasDelete)];
    if (!session && !opinion && !gone) return null;
    const out = {
      ...without(put(session, opinion, gone), ["local", "madeUnder", "rejected", "classPending", "streamStubs"]),
      viewer: row.viewer, rawId: row.rawId ?? theirs.rawId ?? null, seq: Math.max(row.seq || 0, theirs.seq || 0),
      // A refusal was for what waited then, not for a delete that has to go out again
      ...(unsent.length && { unsent }), ...(unsent.some((part) => left.unsent?.includes(part)) && only(left, ["rejected"])),
      ...only(row, ["classPending", "streamStubs"]),
    };
    if (C.isTombstone(out)) return strip(without(out, ["classPending", "streamStubs"]), 0, skew);
    out.adult = joinClass(row.adult, theirs.adult);
    if (!C.isTombstone(theirs)) Object.assign(out, only(theirs, ["name", "type"]));
    if (session === theirs) for (const key of MAY_BE_CUT) if (missing(out[key]) && !missing(row[key])) out[key] = row[key];
    delete out.serverStart;
    if (!missing(theirs.serverStart ?? mine.serverStart)) out.serverStart = theirs.serverStart || mine.serverStart || 0;
    // Whose Delete all counts is the Worker's to say
    const made = C.isTombstone(theirs) ? row.madeUnder : theirs.madeUnder;
    if (made && made !== out.viewer) out.madeUnder = made;
    // Mine was checked before it was joined, and the clear of a tombstone never is
    return C.isTombstone(theirs) ? strip(out, 0, skew) : covered(out, cutOf, skew);
  };

  const mergeLines = (mine, theirs, { pulled = false, cutOf = () => 0, skew = 0, device } = {}) => {
    if (!mine) return covered(theirs, cutOf, skew);
    return pulled ? taken(mine, theirs, { cutOf, skew, device }) : joined(mine, theirs, cutOf);
  };

  const asOne = (viewer, all, skew = 0) => {
    // A delete that no server hears of is only its own row's
    const rows = all.some((row) => !row.local) ? all.map((row) => (row.local ? without(row, DELETE) : row)) : all;
    const named = (row) => !missing(row.titleId);
    const session = latest("session", rows.filter((row) => named(row) && hasSession(row)), skew);
    const opinion = latest("opinion", rows.filter(hasOpinion), skew);
    const gone = latest("delete", rows.filter(hasDelete), skew);
    // (a clear on such a row has nothing to be on by itself)
    if (!session && !gone && !(opinion && named(opinion))) return null;
    const live = rows.filter(named);
    const out = put(session, opinion, gone);
    if (named(out)) {
      firstStart(out, live);
      out.adult = joinClass(...live.map((row) => row.adult));
      if (live.some((row) => row.classPending)) out.classPending = true;
    }
    const line = strip({ ...out, viewer, rawId: rows.find((row) => row.rawId)?.rawId ?? null }, 0, skew);
    return line && without(line, ["seq", "unsent", "local", "rejected", "madeUnder"]);
  };

  const spanOf = (line, skew) => {
    const from = startOf(line, skew);
    return [from, from + Math.max(0, line.end - line.start)];
  };
  const sameVideo = (line) => JSON.stringify([line.viewer, C.videoOf(line)]);
  const overlaps = (a, b, skew = 0) => {
    if (!hasSession(a) || !hasSession(b) || !a.start || !b.start || sameVideo(a) !== sameVideo(b)) return false;
    const [[from, to], [since, until]] = [spanOf(a, skew), spanOf(b, skew)];
    return from < until && since < to;
  };
  // One group of lines that overlap, as WatchDiarySpec's addSpan: each adds only what it played outside the part that is
  // covered already, and a group is never shorter than its longest line. It is shown as its first line
  const asGroup = ({ lines, from, to, played }, skew) => {
    if (lines.length === 1) return lines[0];
    const [first] = lines, opinion = latest("opinion", lines.filter(hasOpinion), skew);
    const by = opinion && writerOf(opinion, "opinion");
    return {
      ...without(first, OPINION), ...without(only(opinion || {}, OPINION), ["opinionBy"]), ...(by && by !== first.device ? { opinionBy: by } : {}), end: first.start + Math.round(to - from),
      seconds: Math.round(played / 1000), finished: lines.some((line) => line.finished),
    };
  };
  const countOnce = (lines, skew = 0) => {
    const videos = new Map(), out = [];
    for (const line of lines) {
      // An estimate or an opinion has no time that could overlap
      if (!hasSession(line) || !line.start) { out.push(line); continue; }
      const key = sameVideo(line);
      if (!videos.has(key)) videos.set(key, []);
      const [from, to] = spanOf(line, skew);
      videos.get(key).push({ line, from, to, played: line.seconds * 1000 });
    }
    for (const spans of videos.values()) {
      spans.sort((a, b) => a.from - b.from || a.to - b.to || a.played - b.played || (a.line.id < b.line.id ? -1 : 1));
      let group = null;
      for (const { line, from, to, played } of spans) {
        if (group && from < group.to) {
          group.lines.push(line);
          group.played = Math.max(group.played + Math.max(0, played - (Math.min(group.to, to) - from)), played);
          group.to = Math.max(group.to, to);
        } else {
          if (group) out.push(asGroup(group, skew));
          group = { lines: [line], from, to, played };
        }
      }
      out.push(asGroup(group, skew));
    }
    return out;
  };

  return Object.freeze({ mergeLines, asOne, overlaps, countOnce, timeOf });
})();

/* VERA:SUBMODULE vera/sync/worker/diary.js */
// The watch diary: POST /diary, and `diary` along with a /sync (the API is in vera/stats/contract.js, the merge of two lines in
// vera/stats/merge.js, the tables in vera/sync/diary.sql). Proved in DiaryStoreSpec.lean: `recent` has the lines that changed
// last, a part the rest, and a job is what is done to every line and reaches a part when it is next opened.
//
// Unpacking and packing is what costs processing time here (10 ms a request on the free plan), so a request opens only so
// many parts, and always one. Lines of the others are answered "later". A save works everything out in memory and goes
// in only when nothing changed since it was read (rev, as in store.js).
const DIARY = veraDiaryContract, DIARY_N = DIARY.NUMBERS;
const DIARY_BODY = 512 * 1024;
const DIARY_OPEN = 32 * 1024; // characters of packed lines a request opens, or one part that has more
const DIARY_UNPACKED = 4 * 1024 * 1024; // a part never holds more
const DIARY_CROWDED = 4 * DIARY_N.RECENT_LINES; // so many recent lines, and the parts that are open take theirs too
const DIARY_TICK = 20; // accounts the hourly job looks at
const DIARY_ALL = JSON.stringify(Array.from({ length: DIARY_N.PARTS }, (_, part) => part));

// ---- What is stored, read ----

const diaryHead = (db, account) => db.prepare("SELECT rev, salt, seq, due, info, recent FROM diary_heads WHERE account = ?").bind(account);
/** The parts in `parts`, as many of them with their lines as fit in `open` (always: the first one does anyway), those that have
 *  waited longest for a job first. With something waiting (due) every part comes, those without their lines. */
const diaryParts = (db, account, parts, open = DIARY_OPEN, always = true) => db.prepare(
  "SELECT part, seq, done, CASE WHEN wanted AND ((before = 0 AND ?5) OR before + LENGTH(lines) <= ?3) THEN lines END AS lines FROM (" +
  "SELECT *, SUM(wanted * LENGTH(lines)) OVER (ORDER BY done, part) - LENGTH(lines) AS before FROM (" +
  "SELECT part, seq, done, lines, part IN (SELECT value FROM json_each(?2)) AS wanted FROM diary_parts WHERE account = ?1 AND part IN (" +
  "SELECT value FROM json_each(CASE WHEN EXISTS (SELECT 1 FROM diary_heads WHERE account = ?1 AND due IS NOT NULL) THEN ?4 ELSE ?2 END)" +
  "))) ORDER BY part",
).bind(account, JSON.stringify(parts), open, DIARY_ALL, always ? 1 : 0);
/** What a pull hands out: the parts from `from` on that were saved past the cursor or have a job waiting. */
const diaryPull = (db, account, { cursor = 0, part = 0 }) => db.prepare(
  "SELECT part, seq, done, CASE WHEN before < ?4 THEN lines END AS lines FROM (" +
  "SELECT part, seq, done, lines, SUM(LENGTH(lines)) OVER (ORDER BY part) - LENGTH(lines) AS before FROM diary_parts " +
  "WHERE account = ?1 AND part >= ?2 AND (seq > ?3 OR EXISTS (SELECT 1 FROM diary_heads WHERE account = ?1 AND due IS NOT NULL))" +
  ") ORDER BY part",
).bind(account, part, cursor, DIARY_N.PULL_BYTES);

// A pack is stored as the JSON of what vera/sync/pack.js makes of it, and goes out as it is
const diaryUnpack = async (text) => {
  const pack = JSON.parse(text);
  return Array.isArray(pack) ? pack : JSON.parse(await syncPack.json(pack, DIARY_UNPACKED));
};
const diaryList = (copies) => [...copies].map(([id, { seq, lines }]) => ({ id, seq, lines }));
const diaryPack = async (copies) => JSON.stringify(await syncPack.pack(diaryList(copies)));
const diaryCopies = async (text) => new Map((await diaryUnpack(text)).map(({ id, seq, lines }) => [id, { seq, lines }]));

const diaryBy = (rows, key) => new Map(rows.map((row) => [key(row), row]));
const diaryMarkKey = (m) => `${m.viewer} ${m.name} ${m.device}`;

/** An account's diary in memory. head: its row, or none yet. rows: of diaryParts, which was asked for `asked`.
 *  parts: part → null (it has none), { seq, done, text } or, once opened, { done, copies: id → { seq, lines }, had: id → the
 *  lines it had as stored }. One that isn't in there wasn't asked for. opened: the characters of packed lines opened so far. */
async function diaryState(db, account, head, rows, asked) {
  const info = head ? JSON.parse(head.info) : { viewers: [], aliases: [], markers: [], count: 0, jobs: [] };
  const known = !head || head.due !== null ? JSON.parse(DIARY_ALL) : asked;
  const found = new Map(rows.map(({ part, seq, done, lines }) => [part, { seq, done, text: lines }]));
  return {
    db, account, rev: head ? head.rev : null, salt: head ? head.salt : newDiarySalt(), seq: head ? head.seq : 0,
    viewers: diaryBy(info.viewers, (v) => v.viewer), aliases: diaryBy(info.aliases, (a) => a.from), markers: diaryBy(info.markers, diaryMarkKey),
    count: info.count, jobs: info.jobs, recent: head ? await diaryCopies(head.recent) : new Map(),
    parts: new Map(known.map((part) => [part, found.get(part) || null])),
    changed: !head, opened: 0, room: DIARY_OPEN, always: true,
  };
}
const newDiarySalt = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

// ---- Jobs: what is done to the lines of every id ----

const diaryMade = (line) => line.madeUnder || line.viewer;
/** The lines with one more, under a viewer that may have a line there already. */
function diaryPut(lines, line, cutOf) {
  const i = lines.findIndex((one) => one.viewer === line.viewer);
  if (i < 0) return [...lines, line];
  return lines.with(i, veraDiaryMerge.mergeLines(lines[i], line, { cutOf }));
}
const diaryJobs = {
  /** Delete all, for the ids it was pressed for: { wipe: [id], at }. */
  wipe: ({ wipe, at }, lines) => lines.flatMap((line) =>
    (wipe.includes(diaryMade(line)) ? veraDiaryMerge.mergeLines(null, line, { cutOf: () => at }) ?? [] : [line])),
  /** A viewer 30 days after it was hidden: { empty: id }. A tombstone names nothing and stays. */
  empty: ({ empty }, lines) => lines.flatMap((line) =>
    (line.viewer === empty ? veraDiaryMerge.mergeLines(null, line, { cutOf: () => Infinity }) ?? [] : [line])),
  /** One viewer merged into another: { move: id, to, cuts: [[id, its Delete all then]] }. */
  move({ move, to, cuts }, lines) {
    const moved = lines.find((line) => line.viewer === move);
    if (!moved) return lines;
    const at = new Map(cuts);
    const line = { ...moved, viewer: to, ...(DIARY.isTombstone(moved) ? {} : { madeUnder: diaryMade(moved) }) };
    return diaryPut(lines.filter((one) => one !== moved), line, (id) => at.get(id) || 0);
  },
};
function diaryDo(job, copy) {
  const kind = Object.keys(diaryJobs).find((name) => own(job, name));
  const lines = diaryJobs[kind](job, copy.lines);
  return same(lines, copy.lines) ? copy : { seq: job.seq, lines };
}
const diaryWaiting = (state, part) => state.jobs.filter((job) => job.seq > part.done);

/** The next save's number, for all that it changes. */
function diaryNext(state) {
  state.changed = true;
  return ++state.seq;
}
/** One change of every line, now for the recent ones. */
function diarySweep(state, job) {
  for (const [id, copy] of state.recent) {
    const after = diaryDo(job, copy);
    state.count += after.lines.length - copy.lines.length;
    state.recent.set(id, after);
  }
  state.jobs.push(job);
}

// ---- Parts ----

const diaryLast = (state) => state.jobs.at(-1)?.seq || 0;
/** A part with its lines, and its jobs done. */
async function diaryOpen(state, n) {
  let part = state.parts.get(n);
  if (part?.copies) return part;
  if (part === undefined || (part && part.text === null)) {
    const { results } = await state.db.prepare("SELECT done, lines AS text FROM diary_parts WHERE account = ? AND part = ?").bind(state.account, n).all();
    part = results[0] || null;
  }
  state.opened += part?.text.length || 0;
  const copies = part ? await diaryCopies(part.text) : new Map();
  const had = new Map([...copies].map(([id, copy]) => [id, copy.lines.length]));
  if (part) {
    const jobs = diaryWaiting(state, part);
    for (const [id, copy] of copies) copies.set(id, jobs.reduce((c, job) => diaryDo(job, c), copy));
  }
  const opened = { done: part ? part.done : 0, copies, had };
  state.parts.set(n, opened);
  return opened;
}
/** The same for a part that the request itself has no use for: null when that would be too much on top of what is open. */
async function diaryMore(state, n) {
  const first = state.always && !state.opened;
  let part = state.parts.get(n);
  if (part === undefined || (part && !part.copies && part.text === null)) {
    const { results: [row] } = await state.db.prepare(
      "SELECT seq, done, CASE WHEN LENGTH(lines) <= ? THEN lines END AS text FROM diary_parts WHERE account = ? AND part = ?",
    ).bind(first ? DIARY_UNPACKED : state.room - state.opened, state.account, n).all();
    state.parts.set(n, part = row || null);
  }
  const fits = !part || part.copies || (part.text !== null && (first || state.opened + part.text.length <= state.room));
  return fits ? diaryOpen(state, n) : null;
}
const diaryOpenNow = (part) => part === null || (part !== undefined && (!!part.copies || part.text !== null));

/** An open part as it is saved: its jobs done, and without what `recent` has, for that copy is an older one. The count of lines
 *  is of what is stored, so it follows here. */
function diaryCatchUp(state, part) {
  for (const [id, copy] of [...part.copies]) {
    if (!state.recent.has(id)) state.count += copy.lines.length - part.had.get(id);
    if (state.recent.has(id) || !copy.lines.length) { part.copies.delete(id); part.had.delete(id); }
    else part.had.set(id, copy.lines.length);
  }
  part.done = diaryLast(state);
  part.save = true;
}
/** The recent lines of a part moved into it. */
function diaryClose(state, n) {
  const part = state.parts.get(n);
  diaryCatchUp(state, part);
  for (const [id, copy] of [...state.recent]) {
    if (DIARY.partOf(id) !== n) continue;
    state.recent.delete(id);
    if (copy.lines.length) { part.copies.set(id, copy); part.had.set(id, copy.lines.length); }
  }
}

/** Before a save. Parts that have a job waiting get it: all that were read, else one. Then `recent` past RECENT_LINES gives the
 *  lines of its fullest part away; far past it, those of every open part. */
async function diaryTidy(state) {
  if (state.jobs.length) {
    const behind = [...state.parts].filter(([, part]) => part && part.done < diaryLast(state))
      .sort(([, a], [, b]) => a.done - b.done).map(([n]) => n);
    const read = behind.filter((n) => diaryOpenNow(state.parts.get(n)));
    for (const n of read.length ? read : behind.slice(0, 1)) {
      const part = await diaryMore(state, n);
      if (part) diaryCatchUp(state, part);
    }
  }
  // (one that a delete left empty stays for the older copy in its part, and takes room too)
  const room = (copy) => Math.max(1, copy.lines.length), lines = () => [...state.recent.values()].reduce((n, copy) => n + room(copy), 0);
  if (lines() > DIARY_N.RECENT_LINES) {
    const fresh = new Map();
    for (const [id, copy] of state.recent) fresh.set(DIARY.partOf(id), (fresh.get(DIARY.partOf(id)) || 0) + room(copy));
    const [fullest] = [...fresh].reduce((a, b) => (b[1] > a[1] ? b : a));
    if (await diaryMore(state, fullest)) diaryClose(state, fullest);
    // (a line only gets into `recent` with its part open, so this holds it there)
    if (lines() > DIARY_CROWDED) for (const [n, part] of state.parts) if (part?.copies) diaryClose(state, n);
  }
  const parts = [...state.parts.values()].filter((part) => part && !(part.save && !part.copies.size));
  state.jobs = state.jobs.filter((job) => parts.some((part) => part.done < job.seq));
}

/** False when the account's diary changed since it was read: nothing is saved then. */
async function diarySave(state, now) {
  const { db, account } = state, rev = newRev();
  const times = [
    ...(state.jobs.length ? [now] : []), ...diaryHidden(state.viewers, state.aliases).map((v) => v.stateAt + DIARY_N.HARD_DELETE_MS),
  ];
  const due = times.length ? Math.min(...times) : null;
  const info = JSON.stringify({
    viewers: [...state.viewers.values()], aliases: [...state.aliases.values()], markers: [...state.markers.values()],
    count: state.count, jobs: state.jobs,
  });
  const recent = await diaryPack(state.recent);
  const saves = [state.rev === null
    ? db.prepare("INSERT INTO diary_heads(account, rev, salt, seq, due, info, recent) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(account) DO NOTHING")
      .bind(account, rev, state.salt, state.seq, due, info, recent)
    : db.prepare("UPDATE diary_heads SET rev = ?, seq = ?, due = ?, info = ?, recent = ? WHERE account = ? AND rev = ?")
      .bind(rev, state.seq, due, info, recent, account, state.rev)];
  // A part only together with its head
  const mine = "EXISTS (SELECT 1 FROM diary_heads WHERE account = ?1 AND rev = ?2)";
  for (const [n, part] of state.parts) {
    if (!part?.save) continue;
    if (!part.copies.size) {
      saves.push(db.prepare(`DELETE FROM diary_parts WHERE account = ?1 AND part = ?3 AND ${mine}`).bind(account, rev, n));
      continue;
    }
    const seq = Math.max(...[...part.copies.values()].map((copy) => copy.seq));
    saves.push(db.prepare(
      `INSERT INTO diary_parts(account, part, seq, done, lines) SELECT ?1, ?3, ?4, ?5, ?6 WHERE ${mine} ` +
      "ON CONFLICT(account, part) DO UPDATE SET seq = excluded.seq, done = excluded.done, lines = excluded.lines",
    ).bind(account, rev, n, seq, part.done, await diaryPack(part.copies)));
  }
  const [saved] = await db.batch(saves);
  return Number(saved.meta?.changes) === 1;
}

// ---- The operations ----

const diaryKept = (state, viewer) => state.aliases.get(viewer)?.to ?? viewer;
const diaryCut = (state, viewer) => state.viewers.get(viewer)?.deletedAt || 0;
/** Of these viewer records the hidden ones that still have their lines. (One that was merged away has none to go.) */
const diaryHidden = (viewers, aliases) => [...viewers.values()].filter((v) => v.state === "hidden" && !aliases.has(v.viewer));
const diaryOverdue = (v, now) => now - v.stateAt >= DIARY_N.HARD_DELETE_MS;
const diaryRecord = (state, viewer, change, seq) => state.viewers.set(viewer, { ...state.viewers.get(viewer), viewer, ...change, seq });
const diaryGone = (state, viewer) => ["hidden", "deleted"].includes(state.viewers.get(viewer)?.state);
const diarySide = (state) => state.viewers.size + state.aliases.size + state.markers.size;
/** A time of the sender's in server time (contract.js, Times). */
const diaryPressed = ({ serverAt, at, sentAt }, now) =>
  (serverAt ? Math.min(serverAt, now) : at ? Math.max(0, Math.min(at, sentAt) + now - sentAt) : now);

/** Viewers hidden 30 days ago lose their lines, each in a save's number of its own. */
function diaryEmpty(state, now) {
  for (const { viewer } of diaryHidden(state.viewers, state.aliases).filter((v) => diaryOverdue(v, now))) {
    const seq = diaryNext(state);
    diarySweep(state, { seq, empty: viewer });
    diaryRecord(state, viewer, { state: "deleted", stateAt: now, emptiedSeq: seq }, seq);
  }
}

const diaryOps = {
  async upload(state, { lines, sentAt }, now) {
    const prev = state.seq, cutOf = (viewer) => diaryCut(state, viewer);
    const results = lines.map((line) => ({ id: line?.id, viewer: line?.viewer }));
    const read = async (id) => state.recent.get(id) ?? (await diaryOpen(state, DIARY.partOf(id))).copies.get(id) ?? { seq: 0, lines: [] };
    const good = [];
    for (const [i, sent] of lines.entries()) {
      const answer = (status, reason) => Object.assign(results[i], { status, ...(reason ? { reason } : {}) });
      const checked = DIARY.validateLine(sent, { upload: true });
      if (!checked.ok) { answer("rejected", checked.reason); continue; }
      const viewer = diaryKept(state, sent.viewer), tombstone = DIARY.isTombstone(sent);
      if (state.viewers.get(viewer)?.state === "deleted") { answer("rejected", DIARY.REJECT.VIEWER_DELETED); continue; }
      // One that is new needs its part too, to know how many lines are in it
      const recent = state.recent.get(sent.id)?.lines.some((line) => line.viewer === viewer);
      if (!recent && !diaryOpenNow(state.parts.get(DIARY.partOf(sent.id)))) { answer("later"); continue; }
      const first = (await read(sent.id)).lines.find((line) => line.viewer === viewer)?.serverStart;
      const { id, ...line } = { ...DIARY.stamped(sent, { sentAt, now, first }), viewer };
      if (viewer !== sent.viewer && !tombstone) line.madeUnder = sent.viewer;
      const wiped = cutOf(sent.viewer); // the Delete all of the id the line was made under
      // A start its own clock hadn't reached can't be trusted, unless a server accepted it before
      if (wiped && !first && !sent.serverStart && sent.start > sentAt) line.serverStart = wiped;
      const left = veraDiaryMerge.mergeLines(null, line, { cutOf: () => wiped });
      if (left) good.push({ id, left, result: results[i], sent }); else answer("rejected", DIARY.REJECT.BEFORE_DELETE);
    }
    // Only a line that is new here can be one too many. While a job waits the count can be too high (LINES)
    const changed = new Map(), held = new Map();
    let count = state.count;
    const inPart = async (n) => {
      if (!held.has(n)) {
        const copies = [...(await diaryOpen(state, n)).copies].filter(([id]) => !state.recent.has(id));
        const recent = [...state.recent].filter(([id]) => DIARY.partOf(id) === n);
        held.set(n, [...copies, ...recent].reduce((sum, [, copy]) => sum + copy.lines.length, 0));
      }
      return held.get(n);
    };
    for (const { id, left, result } of good) {
      const before = changed.get(id) ?? (await read(id)).lines, after = diaryPut(before, left, cutOf);
      if (after.length > before.length) {
        const part = DIARY.partOf(id), tombstone = DIARY.isTombstone(left);
        if (count >= DIARY_N.LINES * (tombstone || state.jobs.length ? 2 : 1) || await inPart(part) >= DIARY_N.PART_LINES * (tombstone ? 2 : 1)) {
          result.status = "full";
          continue;
        }
        count++;
        held.set(part, await inPart(part) + 1);
      }
      result.status = "accepted";
      changed.set(id, after);
    }
    for (const [id, after] of changed) if (same(after, (await read(id)).lines)) changed.delete(id);
    if (changed.size) {
      const seq = diaryNext(state);
      for (const [id, after] of changed) {
        // (as stored: a part that has a job waiting still counts what the job takes)
        const stored = state.recent.get(id)?.lines.length ?? state.parts.get(DIARY.partOf(id)).had.get(id) ?? 0;
        state.count += after.length - stored;
        state.recent.set(id, { seq, lines: after });
      }
    }
    for (const { id, result, sent } of good) {
      if (result.status !== "accepted") continue;
      const copy = await read(id), line = { id, ...copy.lines.find((one) => one.viewer === diaryKept(state, sent.viewer)) };
      result.seq = copy.seq;
      if (!same(line, DIARY.stamped(sent, { sentAt, now }))) result.line = { ...line, seq: copy.seq };
    }
    return { results, prev, quota: results.some((one) => one.status === "full") ? "full" : "ok" };
  },
  deleteAll(state, body, now) {
    const at = diaryPressed(body, now), listed = [...new Set(body.viewers)];
    const later = listed.filter((id) => diaryCut(state, id) < at);
    const adds = later.filter((id) => !state.viewers.has(id)).length;
    if (adds && diarySide(state) + adds > 2 * DIARY_N.SIDE_ROWS) return { full: true };
    if (later.length) {
      const seq = diaryNext(state);
      for (const id of later) diaryRecord(state, id, { deletedAt: at }, seq);
      diarySweep(state, { seq, wipe: listed, at });
    }
    return { deletedAt: at };
  },
  rekeyViewer(state, { from, to: asked }, now) {
    const to = diaryKept(state, asked);
    if (state.aliases.has(from) || from === to) return {};
    if (diarySide(state) + 1 > DIARY_N.SIDE_ROWS) return { full: true };
    const seq = diaryNext(state);
    for (const [viewer, alias] of state.aliases) if (alias.to === from) state.aliases.set(viewer, { from: viewer, to, seq });
    state.aliases.set(from, { from, to, seq });
    // By the Delete alls of now, whenever a part gets to it. Only of the ids that a line of these two can be made under
    const ids = [to, ...[...state.aliases.values()].filter((alias) => alias.to === to).map((alias) => alias.from)];
    diarySweep(state, { seq, move: from, to, cuts: ids.map((id) => [id, diaryCut(state, id)]).filter(([, cut]) => cut) });
    // The kept viewer is in use, so a record hiding it is undone
    if (diaryGone(state, to)) diaryRecord(state, to, { state: "restored", stateAt: now }, seq);
    return {};
  },
  hideViewer(state, { viewer }, now) {
    if (state.aliases.has(viewer) || diaryGone(state, viewer)) return {};
    if (!state.viewers.has(viewer) && diarySide(state) + 1 > DIARY_N.SIDE_ROWS) return { full: true };
    diaryRecord(state, viewer, { state: "hidden", stateAt: now }, diaryNext(state));
    return {};
  },
  restoreViewer(state, body, now) {
    const viewer = diaryKept(state, body.viewer);
    if (diaryGone(state, viewer)) diaryRecord(state, viewer, { state: "restored", stateAt: now }, diaryNext(state));
    return {};
  },
  mark(state, body, now) {
    const mark = { viewer: body.viewer, device: body.marker === DIARY.MARKERS.CUTOVER ? body.device || "" : "", name: body.marker };
    const key = diaryMarkKey(mark), first = !state.markers.has(key);
    if (first && diarySide(state) + 1 > DIARY_N.SIDE_ROWS) return { full: true };
    if (first) state.markers.set(key, { ...mark, at: diaryPressed(body, now), seq: diaryNext(state) });
    return { at: state.markers.get(key).at, first };
  },
};
/** Something is done to every line then, so every part is read (as far as DIARY_OPEN goes). */
const DIARY_SWEEPS = ["deleteAll", "rekeyViewer"];
/** The parts that these lines are in. */
const diaryPartsOf = (lines) => [...new Set(lines.filter((line) => typeof line?.id === "string" && /^[0-9a-f]{64}$/.test(line.id)).map((line) => DIARY.partOf(line.id)))];

// ---- A pull ----

/** The answer as text: packs go out as they are stored. opened: what this request had to open before. */
async function diaryPulled(head, info, rows, { cursor = 0, part: from, upto, plain }, opened) {
  const last = info.jobs.at(-1)?.seq || 0;
  const packs = [], out = async (text) => packs.push(plain ? JSON.stringify(await diaryUnpack(text)) : text);
  const made = async (copies) => packs.push(plain ? JSON.stringify(diaryList(copies)) : await diaryPack(copies));
  let recent, next;
  if (from === undefined) await out(head.recent);
  for (const row of rows) {
    const waits = row.done < last;
    if (!waits && row.seq <= cursor) continue;
    // One with a job waiting has to be opened, and all of them for a device that can't unpack: only so many in an answer
    const opens = waits || plain;
    if (row.lines === null || (opens && opened > 0 && opened + row.lines.length > DIARY_OPEN)) { next = row.part; break; }
    if (opens) opened += row.lines.length;
    if (!waits) { await out(row.lines); continue; }
    recent ??= await diaryCopies(head.recent);
    const jobs = info.jobs.filter((job) => job.seq > row.done);
    const copies = [...await diaryCopies(row.lines)].filter(([id]) => !recent.has(id))
      .map(([id, copy]) => [id, jobs.reduce((c, job) => diaryDo(job, c), copy)]).filter(([, copy]) => copy.lines.length);
    if (copies.some(([, copy]) => copy.seq > cursor)) await made(copies);
  }
  const news = (list) => JSON.stringify(list.filter((one) => one.seq > cursor));
  return `"upto":${Math.min(upto ?? head.seq, head.seq)},"packs":[${packs.join(",")}]` + (next === undefined ? "" : `,"part":${next}`) +
    (from !== undefined ? "" : `,"viewers":${news(info.viewers.map((v) => ({ state: null, stateAt: null, deletedAt: null, emptiedSeq: null, ...v })))}` +
      `,"aliases":${news(info.aliases)},"markers":${news(info.markers)}`);
}

// ---- Requests ----

const diaryBad = (body) => {
  const whole = (n) => Number.isSafeInteger(n) && n >= 0, maybe = (n) => n === undefined || whole(n);
  const viewer = (id) => typeof id === "string" && /^[\w-]{1,40}$/.test(id);
  if (!object(body) || body.v !== DIARY.VERSION || !DIARY.OPS.includes(body.op) || !whole(body.sentAt) || !body.sentAt) return true;
  if (!maybe(body.at) || !maybe(body.serverAt)) return true;
  switch (body.op) {
    case "upload": return !Array.isArray(body.lines) || body.lines.length > DIARY_N.UPLOAD_LINES;
    case "pull": return !maybe(body.cursor) || !maybe(body.upto) || !maybe(body.part);
    case "deleteAll": return !Array.isArray(body.viewers) || !body.viewers.length || !body.viewers.every(viewer);
    case "rekeyViewer": return !viewer(body.from) || !viewer(body.to);
    case "mark": return !viewer(body.viewer) || !Object.values(DIARY.MARKERS).includes(body.marker) ||
      !(body.device === undefined || (typeof body.device === "string" && /^[a-z0-9]{1,16}$/.test(body.device)));
    default: return !viewer(body.viewer);
  }
};

/** What nobody has to ask for: viewers to empty, and parts with a job waiting. It opens as many as fit in `room` (always: one at
 *  least), and answers how much that was. */
async function diaryCare(db, account, now, { room = DIARY_OPEN, always = true } = {}) {
  const all = JSON.parse(DIARY_ALL);
  const [{ results: [head] }, { results: rows }] = await db.batch([diaryHead(db, account), diaryParts(db, account, all, room, always)]);
  if (!head) return 0;
  const state = Object.assign(await diaryState(db, account, head, rows, all), { room, always });
  diaryEmpty(state, now);
  await diaryTidy(state);
  // (with jobs waiting for parts that didn't fit there is nothing to save; something else was saved meanwhile: the next time)
  if (state.changed || !state.jobs.length || [...state.parts.values()].some((part) => part?.save)) await diarySave(state, now);
  return state.opened + head.recent.length;
}

async function diaryAnswer(db, account, body, now) {
  const about = ({ salt, seq }) => ({ ok: true, v: DIARY.VERSION, now, salt, seq });
  const pull = body.op === "pull", asked = DIARY_SWEEPS.includes(body.op) ? JSON.parse(DIARY_ALL) : diaryPartsOf(body.lines || []);
  let opened = 0;
  for (let attempt = 0; attempt < 8; attempt++) {
    const [{ results: [head] }, { results: rows }] = await batchWithActivity(db, [
      diaryHead(db, account), pull ? diaryPull(db, account, body) : diaryParts(db, account, asked),
    ], account, now, pull);
    if (pull && head) {
      const info = JSON.parse(head.info), aliases = diaryBy(info.aliases, (a) => a.from);
      if (diaryHidden(diaryBy(info.viewers, (v) => v.viewer), aliases).some((v) => diaryOverdue(v, now))) {
        opened += await diaryCare(db, account, now);
        continue;
      }
      return `${JSON.stringify(about(head)).slice(0, -1)},${await diaryPulled(head, info, rows, body, opened)}}`;
    }
    const state = await diaryState(db, account, head, rows, asked);
    if (pull) { // an account's first: it gets its salt
      await diarySave(state, now);
      continue;
    }
    diaryEmpty(state, now);
    const answer = await diaryOps[body.op](state, body, now);
    if (state.changed) await diaryTidy(state);
    if (!state.changed || await diarySave(state, now)) return JSON.stringify({ ...about(state), ...answer });
  }
  return null;
}

async function keepDiary(request, env, account) {
  const parsed = await bodyOf(request, DIARY_BODY);
  if (parsed.status === 413) return reply(request, 413, { error: "Too much at once." });
  if (parsed.status || diaryBad(parsed.body)) return reply(request, 400, { error: "That isn't a Vera diary request." });
  try {
    const answer = await diaryAnswer(env.DB, account, parsed.body, Date.now());
    return answer ? replyText(request, 200, answer) : reply(request, 503, { error: "Too many changes at once: try again." });
  } catch { return reply(request, 503, { error: "The watch diary is unavailable. Try again." }); }
}

// ---- Along with a /sync ----

/** `diary` of a /sync body, as what to read with the sync's own entries (reads) and what makes the answer's `diary` from the
 *  results (answer). It never fails the sync: undefined is no answer. */
function diaryAlong(db, account, sent, now) {
  if (!object(sent)) return null;
  const lines = Array.isArray(sent.lines) ? sent.lines : [];
  const known = sent.v === DIARY.VERSION && Number.isSafeInteger(sent.sentAt) && sent.sentAt > 0 && lines.length <= DIARY_N.ALONG_LINES;
  const asked = known ? diaryPartsOf(lines) : [];
  if (!lines.length || !known) return {
    reads: [db.prepare("SELECT salt, seq FROM diary_heads WHERE account = ?").bind(account)],
    answer: async ([{ results: [head] }]) => ({ v: DIARY.VERSION, now, salt: head?.salt ?? "", seq: head?.seq ?? 0, ...(lines.length ? { behind: true } : {}) }),
  };
  return {
    reads: [diaryHead(db, account), diaryParts(db, account, asked)],
    saving: true,
    async answer([{ results: [head] }, { results: rows }]) {
      const about = { v: DIARY.VERSION, now, salt: head?.salt ?? "", seq: head?.seq ?? 0 };
      if (!head || sent.salt !== head.salt || sent.cursor !== head.seq) return { ...about, behind: true };
      const state = await diaryState(db, account, head, rows, asked);
      diaryEmpty(state, now);
      if (state.seq !== head.seq) return { ...about, behind: true }; // (its pull does that)
      const answer = await diaryOps.upload(state, { lines, sentAt: sent.sentAt }, now);
      if (state.changed) {
        await diaryTidy(state);
        // (then the cursor isn't the newest any more)
        if (!(await diarySave(state, now))) return { ...about, behind: true };
      }
      return { ...about, seq: state.seq, ...answer };
    },
  };
}

// ---- Every hour ----

/** Accounts with something due: the longest waiting first, no more in all than a request may open. A part too big for what is
 *  left waits for the next hour, when its account is first. */
async function diaryTick(db, now) {
  const { results } = await db.prepare("SELECT account FROM diary_heads WHERE due <= ? ORDER BY due LIMIT ?").bind(now, DIARY_TICK).all();
  let room = DIARY_OPEN, always = true;
  for (const { account } of results) {
    if (room <= 0) return;
    // One that can't be read is asked again tomorrow, or it would keep the others waiting
    try {
      room -= await diaryCare(db, account, now, { room, always });
      always = false;
    }
    catch { await db.prepare("UPDATE diary_heads SET due = ? WHERE account = ?").bind(now + 86400000, account).run(); }
  }
}

/* VERA:SUBMODULE vera/sync/worker/erase.js */
// "Delete my data" (POST /delete, body { confirm: "delete" }): everything this server stores for the account, in one
// transaction. Proved in vera/proofs/DeleteDataSpec.lean (erase_leaves_only_kept, erase_keeps_others, erase_twice).
// Kept on purpose, and listed in PRIVACY.md:
// - a stopped share link whose addons are still in the member's Stremio account: their Vera takes them off, then the
//   row goes (90 days at most, see scheduled). The account's own name and e-mail are taken out of it.
// - share_tries and log_spend: counters for hours or days. Deleting them would reset the limits they are for.
// - share_addon_locks: held for two minutes by a device that is changing this account's addons right now. Without it
//   this device could take addons off while the other one is still putting them in.
const ERASE_OWN = ["sync_accounts", "account_activity", "logs", "log_receipts", "log_report_receipts", "log_retention",
  "diary_heads", "diary_parts"];
const ERASE_SHARE = ["share_codes", "share_links", "share_envelopes"];

async function eraseAccount(request, env, account, main) {
  // (every Stremio profile of an account syncs into the same rows, so one of them could wipe everybody's)
  if (!main) return reply(request, 403, { error: "Only the account's main Stremio profile can delete its data.", reason: "mainProfile" });
  const { body, status } = await bodyOf(request, 1024);
  if (status) return reply(request, status, { error: "That isn't a Vera delete request." });
  if (!object(body) || body.confirm !== "delete") return reply(request, 400, { error: "That isn't a Vera delete request." });
  // (it may have been done when this fails, so the app reads a 5xx as "not sure")
  try { return reply(request, 200, { ok: true, deleted: true, pending: await eraseRows(env.DB, account, Date.now()) }); }
  catch { return reply(request, 503, { error: "Deleting is unavailable right now. Try again." }); }
}

/** Deletes them, and answers how many setups from others still have addons in this account. */
async function eraseRows(db, account, now) {
  // (a server that hasn't had every migration yet lacks some tables: it stores nothing in those)
  const found = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  const has = new Set(found.results.map((t) => t.name));
  // (without its own table the entries are still in the one from before: "deleted" wouldn't be true)
  if (!has.has("sync_accounts")) throw new Error("sync_accounts is missing");
  const work = ERASE_OWN.filter((t) => has.has(t)).map((t) => db.prepare(`DELETE FROM ${t} WHERE account = ?`).bind(account));
  const share = ERASE_SHARE.filter((t) => has.has(t));
  // (they came in one migration. With only some of them the rules below can't run, and "deleted" wouldn't be true)
  if (share.length && share.length < ERASE_SHARE.length) throw new Error("share tables are missing");
  if (share.length) {
    work.push(
      db.prepare("DELETE FROM share_codes WHERE owner = ?").bind(account),
      // ('' and not NULL: NULL would make a used code work again; clear claimed member identity and key too)
      db.prepare("UPDATE share_codes SET used_by = '', member_pub = NULL, member_name = NULL, member_email = NULL, member_viewer = NULL, status = 'denied' WHERE used_by = ?").bind(account),
      db.prepare("DELETE FROM share_envelopes WHERE owner = ? OR member = ?").bind(account, account),
      db.prepare("DELETE FROM share_links WHERE (owner = ? OR member = ?) AND (added IS NULL OR added = '[]')").bind(account, account),
      db.prepare("UPDATE share_links SET stopped = ? WHERE (owner = ? OR member = ?) AND stopped IS NULL").bind(now, account, account),
      db.prepare("UPDATE share_links SET name = '', email = '' WHERE member = ?").bind(account),
      db.prepare("UPDATE share_links SET owner_name = '' WHERE owner = ?").bind(account),
    );
  }
  await db.batch(work);
  if (!has.has("share_links")) return 0;
  const left = await db.prepare("SELECT COUNT(*) AS n FROM share_links WHERE member = ?").bind(account).all();
  return Number(left.results[0].n);
}

/* VERA:SUBMODULE vera/sync/worker/index.js */
export default {
  async scheduled(event, env) {
    const cutoff = event.scheduledTime - LOG_AGE, now = event.scheduledTime;
    // Short-TTL cleanup runs every cron tick; multi-day retention runs once per UTC day on the hourly cron
    // (or always on manual/test/dedicated triggers). Proved in vera/proofs/SyncPruneSpec.lean.
    const work = [
      env.DB.prepare("DELETE FROM share_addon_locks WHERE until <= ?").bind(now),
      env.DB.prepare("DELETE FROM share_tries WHERE hour < ?").bind(Math.floor(now / 3600000) - 2),
    ];
    const daily = runDailyCron(event, now);
    if (daily) {
      work.push(
        env.DB.prepare("DELETE FROM logs WHERE at < ?").bind(cutoff),
        env.DB.prepare("DELETE FROM log_receipts WHERE received < ?").bind(cutoff),
        env.DB.prepare("DELETE FROM log_report_receipts WHERE received < ?").bind(event.scheduledTime - VERA_LOG_REPORT_RETRY - 86400000),
        env.DB.prepare("DELETE FROM log_spend WHERE day < ?").bind(Math.floor(event.scheduledTime / 86400000) - 2),
        env.DB.prepare("DELETE FROM share_codes WHERE expires < ?").bind(now - SHARE_CODE_KEPT),
        env.DB.prepare(
          "DELETE FROM share_envelopes WHERE at < ? OR NOT EXISTS (" +
          "SELECT 1 FROM share_links l WHERE l.owner = share_envelopes.owner AND l.member = share_envelopes.member AND l.stopped IS NULL)",
        ).bind(now - SHARE_ENVELOPE_AGE),
        env.DB.prepare(
          "DELETE FROM share_links WHERE stopped IS NOT NULL AND stopped < ? AND (" +
          "stopped < ? OR " +
          "(stopped < ? AND added LIKE '%://%') OR " +
          "(stopped < ? AND (added IS NULL OR added = '[]')))",
        ).bind(now - SHARE_LEGACY_URL_TTL, now - SHARE_STOPPED_HARD_TTL, now - SHARE_LEGACY_URL_TTL, now - SHARE_STOPPED_KEPT),
      );
    }
    await env.DB.batch(work);
    try { await diaryTick(env.DB, now); } catch { /* the diary's tables aren't there yet, or D1's writes are used up: next hour */ }
    if (!daily) return;
    // Activity-based idle-account pruning (never by when something was stored: a device may only read).
    // Accounts are only backfilled when `account_activity` is completely empty (1 row read otherwise, no scan). Those
    // without an `account_activity` row are never pruned until they sync.
    const rawDays = Number(env?.IDLE_ACCOUNT_DAYS);
    const idleDays = Number.isFinite(rawDays) && rawDays >= 90 && rawDays <= 180 ? rawDays : IDLE_ACCOUNT_DAYS_DEFAULT;
    // (last_seen may be IDLE_SEEN_THROTTLE behind. SyncStoreSpec.lean, pruned_was_away)
    const idleCutoff = now - idleDays * 86400000 - IDLE_SEEN_THROTTLE;
    const idle = "account IN (SELECT account FROM account_activity WHERE last_seen < ?)";
    const clearIdle = (tables) => env.DB.batch([
      env.DB.prepare(
        "INSERT OR IGNORE INTO account_activity(account, last_seen) " +
        "SELECT account, ? FROM sync_accounts WHERE NOT EXISTS (SELECT 1 FROM account_activity)",
      ).bind(now),
      ...tables.map((table) => env.DB.prepare(`DELETE FROM ${table} WHERE ${idle}`).bind(idleCutoff)),
      env.DB.prepare(
        "DELETE FROM account_activity WHERE last_seen < ? " +
        "AND NOT EXISTS (SELECT 1 FROM share_links l WHERE (l.owner = account_activity.account OR l.member = account_activity.account) " +
        "AND (l.stopped IS NULL OR (l.added IS NOT NULL AND l.added <> '[]')))",
      ).bind(idleCutoff),
    ]);
    // An account's diary only goes together with its entries (SyncPruneSpec.lean, diary_goes_with_the_entries)
    try {
      await clearIdle(["sync_accounts", "diary_parts", "diary_heads"]).catch((error) => {
        if (!String(error?.message).includes("no such table: diary_")) throw error;
        return clearIdle(["sync_accounts"]);
      });
    } catch { /* a table isn't there yet on a server that wasn't migrated */ }
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.protocol !== "https:") return reply(request, 426, { error: "Sync requires HTTPS." });
    if (url.pathname !== "/sync" && url.pathname !== "/log" && url.pathname !== "/share" && url.pathname !== "/delete" && url.pathname !== veraDiaryContract.PATH) return reply(request, 404, { error: "not found" });
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: headers(request) });
    if (request.method !== "POST") return reply(request, 405, { error: "POST only" });
    if (!env.DB || typeof env.IP_LIMIT?.limit !== "function" || typeof env.ACCOUNT_LIMIT?.limit !== "function")
      return reply(request, 503, { error: "Sync security bindings are missing." });
    const limitPrefix = url.pathname === "/log" ? "log:" : url.pathname === "/share" ? "share:" : url.pathname === "/delete" ? "delete:" : url.pathname === veraDiaryContract.PATH ? "diary:" : "";
    const clientIp = normalizeRateLimitIp(request.headers.get("CF-Connecting-IP"), "unknown");
    try {
      if (!(await env.IP_LIMIT.limit({ key: limitPrefix + clientIp })).success)
        return reply(request, 429, { error: "Too many requests: try again in a minute." });
    } catch { return reply(request, 503, { error: "Sync protection is unavailable." }); }
    if (url.pathname === "/log" && !envBool(env?.ENABLE_REMOTE_LOG, false)) {
      return reply(request, 403, { error: "Remote problem logging is disabled on this sync server.", reason: "remoteLogDisabled" });
    }
    const auth = request.headers.get("Authorization") || "";
    let key = auth.startsWith("Stremio ") ? auth.slice(8).trim() : "";
    if (!auth && /^text\/plain\b/i.test(request.headers.get("Content-Type") || "")) {
      const sent = await startOf(request);
      key = BODY_SESSION.exec(sent.start)?.[1].trim() || "";
      request = { url: request.url, method: request.method, headers: request.headers, sent };
    }
    if (!key || key.length > 200) return reply(request, 401, { error: "Sign in to Stremio to sync profiles." });
    let user;
    try { user = await userOf(key); } catch { return reply(request, 503, { error: "Stremio can't be reached right now." }); }
    if (!user) return reply(request, 401, { error: "Stremio doesn't know this session: sign in again." });
    const account = user.account;
    try {
      if (!(await env.ACCOUNT_LIMIT.limit({ key: limitPrefix + account })).success) return reply(request, 429, { error: "Too many requests: try again in a minute." });
    } catch { return reply(request, 503, { error: "Sync protection is unavailable." }); }
    if (url.pathname === "/log") return keepLogs(request, env, account);
    if (url.pathname === "/share") return share(request, env, account, user.email, !user.main, clientIp);
    if (url.pathname === veraDiaryContract.PATH) return keepDiary(request, env, account);
    if (url.pathname === "/delete") return eraseAccount(request, env, account, user.main);
    const parsed = await bodyOf(request);
    if (parsed.status) return reply(request, parsed.status, { error: parsed.status === 413 ? "Too much at once." : "That isn't a Vera sync." });
    const body = parsed.body, now = Date.now();
    if (!object(body) || (body.entries !== undefined && !Array.isArray(body.entries))) return reply(request, 400, { error: "That isn't a Vera sync." });
    // Protocol version lives in the body (not a custom header) to stay compatible with older CORS allowlists.
    const v2 = body.protocol === 2;
    const since = body.since === undefined ? 0 : Number(body.since), incoming = body.entries || [];
    if (!Number.isFinite(since) || since < 0) return reply(request, 400, { error: "Invalid sync cursor." });
    if (incoming.length > 200) return reply(request, 413, { error: "Too much at once." });
    const requireEncryptedKeys = envBool(env?.REQUIRE_ENCRYPTED_KEYS, false);
    // partial: this client reads `refused`, so what doesn't fit is refused key by key (older ones: the whole request, 413).
    const partial = body.partial === true;
    const entries = [], seen = new Set();
    for (const e of incoming) {
      if (!object(e) || typeof e.k !== "string" || !KEY.test(e.k)) return reply(request, 400, { error: `Not something dx.bi syncs: ${String(e?.k).slice(0, 200)}` });
      if (seen.has(e.k)) return reply(request, 400, { error: "Duplicate sync key." });
      seen.add(e.k);
      const raw = e.v === undefined ? null : e.v;
      const t = Number(e.t), v = JSON.stringify(raw), vBytes = bytes(v);
      if (SYNC_PACK_KEYS.test(e.k) && syncPack.isPacked(raw) && !syncPack.valid(raw)) return reply(request, 400, { error: "That isn't a Vera sync." });
      if (!Number.isFinite(t) || t <= 0 || t > now + 86400000) return reply(request, 400, { error: "Invalid sync revision." });
      if (vBytes > MAX_VALUE) return reply(request, 413, { error: `Too big to sync: ${e.k}` });
      if (e.k === "settings" && !validSettings(e.v, now)) return reply(request, 400, { error: "Invalid settings schema or revision." });
      if (e.k === "settings" && requireEncryptedKeys && hasPlaintextKeys(e.v)) {
        return reply(request, 403, { error: "This sync server requires encrypted API keys. Set up encrypted API-key sync in Settings.", reason: "encryptedKeysRequired" });
      }
      const b = e.b === undefined || e.k === "settings" ? undefined : Number(e.b);
      if (b !== undefined && (!Number.isFinite(b) || b < 0)) return reply(request, 400, { error: "Invalid sync revision." });
      entries.push({ k: e.k, t: Math.floor(t), v, vBytes, raw, b: b === undefined ? undefined : Math.floor(b) });
    }
    try {
      // share: whether this account shares its setup or has one from someone (a stopped one too, until its addons are
      // off), in the same call: an app with neither asks nothing of /share (vera/sync/share.js, heard)
      const extra = body.share === 1 ? [env.DB.prepare("SELECT EXISTS(SELECT 1 FROM share_links WHERE owner = ?1 AND stopped IS NULL) AS owner, " +
        "EXISTS(SELECT 1 FROM share_links WHERE member = ?1) AS member").bind(account)] : [];
      let diary = diaryAlong(env.DB, account, body.diary, now), diaryRead = null;
      const window = Math.max(0, since - 60000);
      let sharing = null, reset = false, rows, written, echoSettings, behind, refused;
      // Everything is worked out from the account as it was read, and saved only if it still is that (SyncStoreSpec.lean,
      // save_on_what_is_there). A device that sends nothing gets the values only when there is something new for it.
      for (let attempt = 0; ; attempt++) {
        if (attempt === 8) return reply(request, 503, { error: "Too many changes at once: try again." });
        const readWith = (more) => readAccount(env.DB, account, now, { from: entries.length || !v2 ? -1 : window, extra: more, saving: entries.length > 0 || diary?.saving });
        let read;
        try { read = await readWith(attempt ? [] : [...extra, ...(diary?.reads || [])]); }
        catch (error) {
          // A server that wasn't migrated: no answer about it. Nor when it is all there is to save: a device can still read
          // when D1's writes for the day are used up
          if (!diary || attempt || (entries.length && !String(error?.message).includes("no such table: diary_"))) throw error;
          diary = null;
          read = await readWith(extra);
        }
        if (extra.length && !attempt) sharing = read.extra[0].results?.[0];
        if (diary && !attempt) diaryRead = read.extra.slice(extra.length);
        const stored = read.rows.get("settings");
        const kept = stored && (!v2 || entries.some(e => e.k === "settings")) ? JSON.parse(stored.v) : {};
        if (hasEncryptedKeys(kept) && !v2) return reply(request, 426, { error: "Update Vera to use this account's encrypted API-key sync." });
        const submitted = entries.find(e => e.k === "settings")?.raw;
        if (hasEncryptedKeys(kept) && submitted && API_KEYS.some(k => submitted[k] && !encrypted(submitted[k].v)))
          return reply(request, 409, { error: "Encrypted API keys cannot be replaced by plaintext. Enter the recovery key." });
        if (submitted && hasEncryptedKeys(submitted) && !v2) return reply(request, 426, { error: "Encrypted API keys require Vera sync protocol 2." });
        // The account was cleared after this device's last exchange: it sends all it has again (older clients ignore it).
        // Rows another returning device just put back don't hide that. Proved in SyncEndpointSpec.lean (wasCleared).
        if (since > 0 && now - since >= CLEARED_AFTER && [...read.rows.values()].every(r => r.s > since)) {
          reset = true;
          // What its entries were made from went with it: a row another device put back is echoed for a merge, never written
          // over as if this device had seen it. (Older clients would merge it with the copy that is gone.)
          if (partial) for (const e of entries) if (e.b) e.b = 0;
        }
        rows = read.rows;
        // First everything as sent. Only when that doesn't fit is it done item by item, to say what is refused. Same
        // answer: SyncQuotaSpec.lean, quick_refuses_nothing.
        for (const careful of [false, true]) {
          let writes = []; written = new Map(); echoSettings = false; behind = new Set(); refused = [];
          for (const e of entries) {
            const old = rows.get(e.k);
            if (e.k === "settings") {
              if (!object(kept)) return reply(request, 503, { error: "Stored settings need repair." });
              const merged = newestEach(kept, e.raw, now), v = JSON.stringify(merged);
              if (bytes(v) > MAX_VALUE) return reply(request, 413, { error: "Merged settings are too big to sync." });
              // (never happens: newestEach keeps an encrypted key over a plain one, and those are turned away above)
              if (API_KEYS.some(k => encrypted(kept[k]?.v) && !encrypted(merged[k]?.v)))
                return reply(request, 409, { error: "Encrypted API keys cannot be replaced by plaintext." });
              const changed = !old || !same(merged, kept);
              const t = old && changed ? Math.max(e.t, old.t + 1) : old?.t || e.t;
              if (changed) writes.push({ k: e.k, t, v, l: bytes(e.k) + bytes(v) + ROW_OVERHEAD });
              if (same(merged, e.raw)) written.set(e.k, t); else echoSettings = true;
            } else {
              // Skip stale/unbased mergeable keys and echo the stored row via behind so the rest of the batch still writes.
              if (old && (e.b !== undefined ? old.t > e.b : REQUIRE_BASE.test(e.k))) { behind.add(e.k); continue; }
              if (old && old.t >= e.t) continue;
              writes.push({ k: e.k, t: e.t, v: e.v, l: bytes(e.k) + e.vBytes + ROW_OVERHEAD });
              written.set(e.k, e.t);
            }
          }
          for (const w of writes) { w.added = !rows.has(w.k); w.delta = w.l - (rows.get(w.k)?.l || 0); }
          let room = sizeOf(rows), count = rows.size;
          if (careful && partial) {
            // What frees space first, then the urgent ones, then the smallest.
            const rank = w => w.delta <= 0 ? 0 : URGENT.test(w.k) ? 1 : 2;
            writes = writes.sort((a, b) => rank(a) - rank(b) || a.delta - b.delta).filter(w => {
              const keep = URGENT.test(w.k) ? 0 : 1;
              if ((w.delta > 0 && room + w.delta > MAX_ACCOUNT - keep * URGENT_BYTES) || (w.added && count >= MAX_ACCOUNT_ROWS - keep * URGENT_ROWS)) {
                refused.push(w.k);
                written.delete(w.k);
                if (w.k === "settings") echoSettings = false;
                return false;
              }
              room += w.delta;
              if (w.added) count++;
              return true;
            });
          } else if (careful) {
            const added = writes.filter(w => w.added).length;
            if (room + writes.reduce((n, w) => n + w.delta, 0) > MAX_ACCOUNT || (added > 0 && count + added > MAX_ACCOUNT_ROWS))
              return reply(request, 413, { error: "These profiles are too big to sync." });
          }
          if (!writes.length) break;
          let next = new Map(rows);
          for (const w of writes) next.set(w.k, { t: w.t, s: now, v: w.v, l: w.l });
          next = pruneDevices(next, writes, now);
          if (!careful) {
            // What ordinary items leave free is for the urgent ones (partial).
            const keep = list => partial && list.some(w => !URGENT.test(w.k)) ? 1 : 0;
            const grown = writes.filter(w => w.delta > 0), added = writes.filter(w => w.added);
            if (sizeOf(next) > MAX_ACCOUNT - keep(grown) * URGENT_BYTES || (added.length && next.size > MAX_ACCOUNT_ROWS - keep(added) * URGENT_ROWS)) {
              // (old rows of the devices written for make room first)
              rows = pruneDevices(rows, writes, now);
              continue;
            }
          }
          rows = next;
          break;
        }
        if (rows === read.rows || await saveAccount(env.DB, account, read, rows)) break;
      }
      // The diary after the entries, and whatever goes wrong with it is no reason to fail them: its lines wait.
      let diaryAnswer;
      if (diary) try { diaryAnswer = await diary.answer(diaryRead); } catch { /* (no answer: contract.js, ALONG WITH /sync) */ }
      // What this device doesn't have yet, less what it just sent.
      const again = new Set([...behind].slice(0, 60));
      let out = [...rows].filter(([k, r]) => written.get(k) !== r.t && (r.s > window || again.has(k) || (echoSettings && k === "settings")))
        .map(([k, r]) => ({ k, t: r.t, v: r.v }));
      // An app that doesn't say it can unpack gets the value itself; one that is damaged is left out.
      if (body.pack !== 1 && out.some(r => SYNC_PACK_KEYS.test(r.k) && r.v.startsWith('{"$z":'))) {
        out = (await Promise.all(out.map(async r => {
          if (!SYNC_PACK_KEYS.test(r.k) || !r.v.startsWith('{"$z":')) return r;
          try { return { ...r, v: await syncPack.text(JSON.parse(r.v)) }; } catch { return null; }
        }))).filter(Boolean);
      }
      if (!v2 && out.some(r => r.k === "settings" && hasEncryptedKeys(JSON.parse(r.v))))
        return reply(request, 426, { error: "Update Vera to use this account's encrypted API-key sync." });
      // v is stored as JSON: it goes out as it is.
      return replyText(request, 200, `{"now":${now},"entries":[` +
        out.map(r => `{"k":${JSON.stringify(r.k)},"t":${r.t},"v":${r.v}}`).join(",") + "]" +
        (refused.length ? `,"refused":${JSON.stringify(refused)}` : "") + (reset ? ',"reset":true' : "") +
        // api 3: takes the session in the body and packed values. log: whether it keeps problem logs.
        `,"api":3,"log":${envBool(env?.ENABLE_REMOTE_LOG, false)}` +
        (sharing ? `,"share":${JSON.stringify({ owner: !!sharing.owner, member: !!sharing.member })}` : "") +
        (diaryAnswer ? `,"diary":${JSON.stringify(diaryAnswer)}` : "") + "}");
    } catch (error) {
      if (String(error?.message).includes("no such table: sync_accounts")) return reply(request, 503, { error: "Sync storage migration is required." });
      return reply(request, 503, { error: "Sync storage is unavailable. Try again." });
    }
  },
};
/* VERA:END vera/sync/worker.js */
