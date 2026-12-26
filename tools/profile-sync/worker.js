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
  "phone.veraAdultContent", "phone.veraMoodRestore", "phone.veraMoodRows", "phone.veraMoodSearchConsent", "phone.veraMoodSeeds",
  "phone.veraMoodSuggestions",
  "phone.veraMoodUpdate", "phone.veraMoodsState", "phone.veraMore", "phone.veraNewForYou",
  "phone.veraPinCheck", "phone.veraPinRight", "phone.veraProfiles", "phone.veraRemoveProfile", "phone.veraSaveLayout",
  "phone.veraSaveProfile", "phone.veraSaveProfilePhoto", "phone.veraSavedLink", "phone.veraSearchBrowse",
  "phone.veraSearchCancel", "phone.veraSearchConfig", "phone.veraSearchGenres", "phone.veraSearchList",
  "phone.veraSearchMarks", "phone.veraSearchPrefs", "phone.veraSearchSpotlight", "phone.veraSearchWatched",
  "phone.veraForgetPlayFails", "phone.veraContinueAsGuest", "phone.veraSetParentPin", "phone.veraSkipGaps", "phone.veraSoftRefresh", "phone.veraStreamWrong", "phone.veraStremioPin", "phone.veraSubtitleStart",
  "phone.veraDeleteData", "phone.veraSyncServer", "phone.veraSyncVault", "phone.veraUnlock", "phone.veraUpgradeBillboard", "phone.viewers", "report.preview",
  // (REV 123: Share your setup)
  "phone.veraShareState", "phone.veraShareOptions", "phone.veraShareCode", "phone.veraShareCodeState", "phone.veraShareCancel",
  "phone.veraShareKeep", "phone.veraShareStop", "phone.veraShareLeave", "phone.veraSharePeek", "phone.veraShareTake", "phone.veraShareStep",
  "phone.veraShareSync",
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
  "no network", "other"];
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

  // The JSON of a packed value. Throws on one that is damaged or too big.
  async text(v) {
    if (!this.valid(v)) throw new Error("Packed sync value is damaged.");
    const bytes = Uint8Array.from(atob(v.$z), (c) => c.charCodeAt(0));
    const json = new TextDecoder("utf-8", { fatal: true }).decode(await this.through(new DecompressionStream("deflate"), bytes, SYNC_PACK_MAX));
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
// The shortest absence after which an account may have been cleared (scheduled(): 90 days or more, last_seen up to a day behind).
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
const IDLE_SEEN_THROTTLE = 86400000;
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
  // (main: the account itself, not a Stremio profile of it)
  return { account, main: account === user._id, email: typeof user.email === "string" ? user.email : "" };
}

/* VERA:SUBMODULE vera/sync/worker/share.js */
// Share your setup: one account shares addons, Home, settings, and optionally non-billed API keys via a 15-minute code.
const SHARE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 chars (no I, O, 0, 1)
const SHARE_CODE = /^[A-HJ-NP-Z2-9]{6}$/;
const SHARE_CODE_AGE = 15 * 60000, SHARE_CODE_KEPT = 86400000, SHARE_STOPPED_KEPT = 60 * 86400000;
const SHARE_STOPPED_ADDED_KEPT = 365 * 86400000, SHARE_COPY_AGE = 30 * 86400000;
const SHARE_MAX_OFFER = 512 * 1024, SHARE_MAX_LINKS = 20, SHARE_MAX_FROM = 5, SHARE_TRIES = 10;
const SHARE_MAX_TOTAL_LINKS = 40, SHARE_MAX_TOTAL_FROM = 20, SHARE_MAX_CODES_DAY = 60;
const SHARE_MAX_ADDED = 100, SHARE_MAX_ADDED_URL = 4096, SHARE_MAX_ADDED_BYTES = 256 * 1024;
// Settings kept per-account (vera/sync/share.js PERSONAL): AI settings bill the member's OpenRouter key.
const SHARE_PERSONAL = ["veraAiStreamCheck", "veraAiModel", "veraAiBillboard", "veraAiPosterCheck", "veraAiRerank"];

const shareText = (v, max) => typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max) : "";
function shareMask(email) {
  const at = typeof email === "string" ? email.lastIndexOf("@") : -1;
  return at > 0 ? email[0] + "••••" + email.slice(at).slice(0, 80) : "";
}
function shareNewCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), b => SHARE_ALPHABET[b & 31]).join("");
}
const shareStrings = (list, max) => Array.isArray(list) && list.length <= max && list.every(s => typeof s === "string" && s.length <= 300);

// Validate and normalize an offer payload; sets why.reason to "unknown-setting" or "invalid-offer".
function shareOffer(p, why = {}) {
  why.reason = "invalid-offer";
  if (!object(p) || p.v !== 1 || !Array.isArray(p.addons) || !p.addons.length || p.addons.length > 100) return null;
  const addons = [];
  for (const a of p.addons) {
    if (!object(a) || typeof a.transportUrl !== "string" || a.transportUrl.length > 4096 || !/^https?:\/\//i.test(a.transportUrl) ||
        !object(a.manifest) || typeof a.manifest.id !== "string" || !a.manifest.id || (a.flags !== undefined && !object(a.flags))) return null;
    let parsedUrl;
    try { parsedUrl = new URL(a.transportUrl); } catch { return null; }
    if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") return null;
    if (parsedUrl.username || parsedUrl.password) return null;
    if (!parsedUrl.hostname) return null;
    // Skip local/private addons (e.g. Stremio's Local Files on 127.0.0.1) instead of breaking the whole setup.
    if (isPrivateOrLoopbackHost(parsedUrl.hostname)) continue;
    addons.push({ transportUrl: parsedUrl.href, manifest: a.manifest, flags: a.flags || {} });
  }
  if (!addons.length) return null;
  let home = null, settings = null, keys = null;
  if (p.home != null) {
    if (!object(p.home) || !shareStrings(p.home.order, 500) || !shareStrings(p.home.hidden, 500) || !object(p.home.names) ||
        !Object.values(p.home.names).every(n => typeof n === "string" && n.length <= 100)) return null;
    if (p.home.order.length || p.home.hidden.length || Object.keys(p.home.names).length) {
      home = { order: p.home.order, hidden: p.home.hidden, names: p.home.names };
    }
  }
  if (p.settings != null) {
    if (!object(p.settings)) return null;
    const list = Object.entries(p.settings);
    if (list.length > 100 || !list.every(([, v]) => v === null || typeof v === "boolean" || Number.isFinite(v) || (typeof v === "string" && v.length <= 2000))) return null;
    if (list.some(([k]) => API_KEYS.includes(k))) return null;
    if (!list.every(([k]) => SHARED.has(k))) { why.reason = "unknown-setting"; return null; }
    // Drop personal opt-ins instead of refusing older clients that still include them; empty settings stays null.
    const filtered = list.filter(([k]) => !SHARE_PERSONAL.includes(k));
    if (filtered.length) settings = Object.fromEntries(filtered);
  }
  if (p.keys != null) {
    if (!object(p.keys) || !Object.entries(p.keys).every(([k, v]) => SHARE_KEYS.includes(k) && typeof v === "string" && v.length <= 2000)) return null;
    const present = Object.entries(p.keys).filter(([, v]) => v.trim());
    if (present.length) keys = Object.fromEntries(present);
  }
  if (typeof p.keep !== "boolean") return null;
  return { v: 1, addons, home, settings, keys, keep: p.keep };
}

function shareCredentials(body, last, now, { blocked, fingerprint }) {
  const enabled = body.keyChoice ?? last?.shareKeys;
  if (typeof enabled !== "boolean") return { keys: null };
  const keys = enabled && last?.shareKeys === true ? { ...last.keys } : {};
  const keyVersions = { ...last?.keyVersions };
  const keyDigests = { ...last?.keyDigests };
  for (const key of SHARE_KEYS) {
    const value = body.keys?.[key];
    const at = body.versions?.[key];
    const versioned = Number.isSafeInteger(at) && at >= 0 && at <= now + 86400000;
    const version = versioned ? at : 1;
    const previous = keyVersions[key] ?? (last?.keys?.[key] ? 1 : -1);
    if (!enabled) {
      // Keep the version and digest so a stale device can't republish a previous key after re-enabling.
      if (last?.keys?.[key]) {
        keyVersions[key] = previous;
        keyDigests[key] = fingerprint(key, last.keys[key]);
      }
      continue;
    }
    if (blocked(key, keys[key])) {
      delete keys[key];
      delete keyDigests[key];
    }
    if (version < previous) continue;
    const digest = fingerprint(key, value);
    if (version === previous && (keys[key] || !digest || digest !== keyDigests[key])) continue;
    if (!versioned && version > previous && (body.keyChoice !== true && (!value || last?.addons))) continue;
    if (value !== undefined && (typeof value !== "string" || value.length > 2000)) return null;
    if (digest && !blocked(key, value)) {
      keys[key] = value.trim();
      keyDigests[key] = digest;
    } else {
      delete keys[key];
      delete keyDigests[key];
    }
    keyVersions[key] = version;
  }
  return { keys: Object.keys(keys).length ? keys : null, shareKeys: enabled, keyVersions, keyDigests };
}

const shareLiveKeys = offer => offer?.shareKeys === true ? offer.keys || null : null;
const shareSetup = offer => {
  const { keyPublisher, keyVersions, keyDigests, shareKeys, keys, ...setup } = offer || {};
  return setup;
};
const shareHasKeysSQL = "json_extract(v, '$.shareKeys') IS 1 AND json_type(v, '$.keys') IS 'object'";

async function shareKeyFingerprints(keys) {
  return Promise.all(SHARE_KEYS.flatMap(key => {
    const value = typeof keys?.[key] === "string" && keys[key].trim();
    if (!value) return [];
    return [sha256(value).then(hash => ({ key, value, hash }))];
  }));
}

/** One statement that remembers the keys in all of `copies` ({ member, v, owner }), or null when they have none. */
async function shareRememberCopies(db, copies, now) {
  const seen = (await Promise.all(copies.map(async ({ member, v, owner }) =>
    (await shareKeyFingerprints(v && JSON.parse(v).keys)).map(({ key, hash }) => [member, key, hash, now, owner || ""])))).flat();
  return seen.length ? db.prepare(
    "INSERT INTO share_key_history(member, field, fingerprint, seen_at, owner) " +
    "SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4 FROM json_each(?) WHERE true " +
    "ON CONFLICT(member, field, fingerprint) DO UPDATE SET seen_at = MAX(share_key_history.seen_at, excluded.seen_at)",
  ).bind(JSON.stringify(seen)) : null;
}
async function shareRememberCopy(db, member, v, now = Date.now(), owner = "") {
  await (await shareRememberCopies(db, [{ member, v, owner }], now))?.run();
}

// Preview returned before taking a code: names, types, host (including non-default port; never path/query/tokens), and setting keys.
function sharePreview(name, offer, rev) {
  return {
    name, rev, keep: offer.keep, home: !!offer.home, settings: !!offer.settings, keys: !!shareLiveKeys(offer),
    settingKeys: offer.settings ? Object.keys(offer.settings).filter(k => !SHARE_PERSONAL.includes(k)).slice(0, 50) : [],
    addons: offer.addons.map(a => {
      let host = "", insecure = false;
      try {
        const u = new URL(a.transportUrl);
        host = (u.host || u.hostname || "").slice(0, 120);
        insecure = u.protocol === "http:";
      } catch { /* fallback empty */ }
      return {
        name: shareText(a.manifest.name, 80) || "Unnamed addon",
        host,
        insecure,
        types: Array.isArray(a.manifest.types) ? a.manifest.types.filter(t => typeof t === "string").slice(0, 6).map(t => t.slice(0, 30)) : [],
      };
    }),
  };
}

const shareRows = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).all()).results || [];
const shareCredentialsAllowed = env => envBool(env?.ALLOW_SHARE_CREDENTIALS, true);
const shareAddonList = added => added ? JSON.parse(added) : [];

// Older clients could save borrowed values as ordinary settings; check current copies and history.
async function borrowedKeyFilter(db, member, input, last) {
  const candidates = [...await shareKeyFingerprints(input), ...await shareKeyFingerprints(last)];
  const blocked = new Map(SHARE_KEYS.map(key => [key, new Set()]));
  if (candidates.length) {
    const sources = await shareRows(db, "SELECT json_extract(o.v, '$.keys') AS offered, json_extract(p.v, '$.keys') AS pending " +
      "FROM share_links l LEFT JOIN share_offers o ON o.owner = l.owner " +
      "LEFT JOIN share_copy p ON p.owner = l.owner AND p.member = l.member WHERE l.member = ?", member);
    for (const source of sources) {
      for (const raw of [source.offered, source.pending]) {
        const keys = raw && JSON.parse(raw);
        for (const key of SHARE_KEYS) if (typeof keys?.[key] === "string") blocked.get(key).add(keys[key].trim());
      }
    }
    const matches = await shareRows(db, "SELECT field, fingerprint FROM share_key_history WHERE member = ? " +
      "AND (field, fingerprint) IN (VALUES " + candidates.map(() => "(?, ?)").join(", ") + ")",
      member, ...candidates.flatMap(({ key, hash }) => [key, hash]));
    for (const { key, value, hash } of candidates) {
      if (matches.some(match => match.field === key && match.fingerprint === hash)) blocked.get(key).add(value);
    }
  }
  return {
    blocked: (key, value) => typeof value === "string" && blocked.get(key).has(value.trim()),
    fingerprint: (key, value) => typeof value === "string"
      ? candidates.find(candidate => candidate.key === key && candidate.value === value.trim())?.hash : undefined,
  };
}

/** The setups shared with this account, as "pull" answers them. summary: without the setups themselves, for a look. The
 *  sync answer carries the summary with its keys, so a device asks once for both. */
async function sharedWith(env, account, now, { summary, borrowedKeys }) {
  const db = env.DB, allowShareCredentials = shareCredentialsAllowed(env);
  const pulled = summary ? [] : [db.prepare("UPDATE share_links SET pulled = ? WHERE member = ? AND stopped IS NULL").bind(now, account)];
  const list = (await batchWithActivity(db, [...pulled, db.prepare("SELECT l.owner, l.keep, l.allow_keep, l.allow_home, l.allow_settings, l.stopped, l.since, l.pulled_rev, l.added, o.name, o.rev, o.v, " +
    "p.rev AS pending_rev, p.v AS pending_v, p.viewer, g.since AS key_grant FROM share_links l " +
    "LEFT JOIN share_offers o ON o.owner = l.owner LEFT JOIN share_copy p ON p.owner = l.owner AND p.member = l.member " +
    "LEFT JOIN share_key_grants g ON g.owner = l.owner AND g.member = l.member AND g.since = l.since " +
    "WHERE l.member = ? ORDER BY l.stopped IS NULL, l.since, l.owner").bind(account)], account, now, summary))[pulled.length].results || [];
  const out = await Promise.all(list.map(async l => {
    const stopped = !!l.stopped || !l.v;
    const added = shareAddonList(l.added);
    const allowKeep = !!l.keep && !!l.allow_keep;
    const fresh = !stopped && (l.pulled_rev == null || (allowKeep && l.rev > l.pulled_rev));
    const current = stopped ? null : JSON.parse(l.v);
    let keys = allowShareCredentials && l.key_grant ? shareLiveKeys(current) : null;
    if (keys) {
      const { blocked } = await borrowedKeyFilter(db, l.owner, keys);
      keys = Object.fromEntries(Object.entries(keys).filter(([key, value]) => !blocked(key, value)));
      if (!Object.keys(keys).length) keys = null;
    }
    const setup = fresh && !summary ? JSON.parse(l.pending_v || l.v) : null;
    const allowedSettings = setup && l.allow_settings && setup.settings
      ? Object.fromEntries(Object.entries(setup.settings).filter(([k]) => !SHARE_PERSONAL.includes(k)))
      : null;
    const offer = setup && {
      v: setup.v,
      addons: setup.addons,
      home: l.allow_home ? setup.home : null,
      settings: allowedSettings && Object.keys(allowedSettings).length ? allowedSettings : null,
      keys: null,
      keep: allowKeep,
    };
    return { owner: l.owner, name: l.name || "", since: l.since, rev: l.pending_rev || l.rev || 0, viewer: l.viewer,
      keep: allowKeep, stopped, added, ...(!stopped && borrowedKeys ? { keys } : { hasKeys: !!keys }), ...(offer ? { offer } : {}) };
  }));
  if (borrowedKeys) {
    const seen = (await Promise.all(out.map(async link =>
      (await shareKeyFingerprints(link.keys)).map(item => ({ ...item, owner: link.owner }))
    ))).flat();
    if (seen.length) await db.batch(seen.map(({ owner: keyOwner, key, hash }) =>
      db.prepare(
        "INSERT INTO share_key_history(member, field, fingerprint, seen_at, owner) VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT(member, field, fingerprint) DO UPDATE SET seen_at = MAX(share_key_history.seen_at, excluded.seen_at)"
      ).bind(account, key, hash, now, keyOwner)));
  }
  return out;
}

async function share(request, env, account, email) {
  const { body, status } = await bodyOf(request, SHARE_MAX_OFFER + 64 * 1024);
  if (status) return reply(request, status, { error: status === 413 ? "Your setup is too big to share." : "That isn't a Vera share request." });
  if (!object(body) || typeof body.op !== "string") return reply(request, 400, { error: "That isn't a Vera share request." });
  if (["offer", "offerKeys"].includes(body.op) && own(body, "keyChoice") && typeof body.keyChoice !== "boolean") {
    return reply(request, 400, { error: "Choose whether to share API keys." });
  }
  const db = env.DB, now = Date.now(), hour = Math.floor(now / 3600000);
  if (body.op !== "pull") await touchAccountActivity(db, account, now); // (pull: with its own statements)
  const allowShareCredentials = shareCredentialsAllowed(env);
  const credentialsDisabled = () => reply(request, 403, { error: "Sharing API keys is disabled on this sync server. Addon-only setup sharing is still available.", reason: "shareCredentialsDisabled" });
  const rows = (sql, ...args) => shareRows(db, sql, ...args);
  const member = typeof body.member === "string" && body.member.length <= 64 ? body.member : "";
  const owner = typeof body.owner === "string" && body.owner.length <= 64 ? body.owner : "";
  const since = Number.isSafeInteger(body.since) ? body.since : 0;
  const rev = Number.isSafeInteger(body.rev) ? body.rev : 0;
  const token = typeof body.token === "string" && body.token.length === 36 ? body.token : "";
  const viewer = typeof body.viewer === "string" && /^[\w-]{1,40}$/.test(body.viewer) ? body.viewer : "";
  const stale = () => reply(request, 409, { error: "Sharing changed. Open Share your setup and try again.", reason: "changed" });
  const busy = () => reply(request, 409, { error: "Vera is already updating your addons. Try again in a moment.", reason: "busy" });
  const stoppedCode = () => reply(request, 410, { error: "This code ran out or was already used. Ask them for a new one.", reason: "ended" });
  const hasLock = "EXISTS (SELECT 1 FROM share_addon_locks WHERE member = ? AND token = ? AND until > ?)";
  const validAdded = (added) => Array.isArray(added) && added.length <= SHARE_MAX_ADDED &&
    added.every(u => typeof u === "string" && u.length <= SHARE_MAX_ADDED_URL && /^https?:\/\//i.test(u)) &&
    bytes(JSON.stringify(added)) <= SHARE_MAX_ADDED_BYTES;

  async function archiveChangedKeys(last, next) {
    if (same(last, next)) return;
    for (const { key, value, hash } of await shareKeyFingerprints(last)) {
      if (next?.[key] === value) continue;
      await db.prepare(
        "INSERT INTO share_key_history(member, field, fingerprint, seen_at, owner) " +
        "SELECT l.member, ?, ?, ?, ? FROM share_links l " +
        "JOIN share_key_grants g ON g.owner = l.owner AND g.member = l.member AND g.since = l.since " +
        "WHERE l.owner = ? AND l.stopped IS NULL " +
        "ON CONFLICT(member, field, fingerprint) DO UPDATE SET seen_at = MAX(share_key_history.seen_at, excluded.seen_at)"
      ).bind(key, hash, now, account, account).run();
    }
  }

  async function archivePending(owner, member) {
    const [copy] = await rows("SELECT p.v FROM share_copy p JOIN share_key_grants g ON g.owner = p.owner AND g.member = p.member WHERE p.owner = ? AND p.member = ?", owner, member);
    if (copy) await shareRememberCopy(db, member, copy.v, now, owner);
  }

  async function archiveLink(owner, member) {
    const [offer] = await rows("SELECT o.v FROM share_links l JOIN share_offers o ON o.owner = l.owner " +
      "JOIN share_key_grants g ON g.owner = l.owner AND g.member = l.member AND g.since = l.since " +
      "WHERE l.owner = ? AND l.member = ?", owner, member);
    if (offer) await shareRememberCopy(db, member, offer.v, now, owner);
  }

  async function typed() {
    const reserved = await db.prepare("INSERT INTO share_tries(account, hour, n) VALUES (?, ?, 1) " +
      "ON CONFLICT(account, hour) DO UPDATE SET n = n + 1 WHERE n < ?").bind(account, hour, SHARE_TRIES).run();
    if (!reserved.meta.changes) return { refusal: reply(request, 429, { error: "Too many codes tried. Wait an hour, then try again.", reason: "tries" }) };
    const code = typeof body.code === "string" ? body.code.toUpperCase().replace(/[\s-]/g, "") : "";
    const [c] = SHARE_CODE.test(code) ? await rows("SELECT c.owner, c.expires, c.used_by, c.used_at, o.name, " +
      "CASE WHEN c.used_by IS NULL THEN o.v ELSE p.v END AS v, " +
      "CASE WHEN c.used_by IS NULL THEN o.rev ELSE p.rev END AS rev, l.added, kc.enabled AS can_grant, " +
      "g.since IS NOT NULL AND json_extract(o.v, '$.shareKeys') = 1 AND json_type(o.v, '$.keys') = 'object' AS has_keys FROM share_codes c " +
      "LEFT JOIN share_offers o ON o.owner = c.owner " +
      "LEFT JOIN share_key_codes kc ON kc.code = c.code " +
      "LEFT JOIN share_links l ON l.owner = c.owner AND l.member = c.used_by AND l.since = c.used_at AND l.stopped IS NULL " +
      "LEFT JOIN share_key_grants g ON g.owner = l.owner AND g.member = l.member AND g.since = l.since " +
      "LEFT JOIN share_copy p ON p.owner = l.owner AND p.member = l.member WHERE c.code = ?", code) : [];
    if (!c) {
      return { refusal: reply(request, 404, { error: "That code doesn't match. Check it with them.", reason: "wrong" }) };
    }
    if (c.owner === account) return { refusal: reply(request, 409, { error: "That's your own code: type it on the other person's phone.", reason: "own" }) };
    if (c.used_by && c.used_by !== account) return { refusal: reply(request, 410, { error: "Someone used this code already. Ask them for a new one.", reason: "used" }) };
    if (c.expires <= now || !c.v) return { refusal: stoppedCode() };
    await db.prepare("UPDATE share_tries SET n = n - 1 WHERE account = ? AND hour = ?").bind(account, hour).run();
    return { code, c, offer: JSON.parse(c.v) };
  }

  try {
    switch (body.op) {
      case "offer": {
        if (!allowShareCredentials && (body.keyChoice === true || hasNonEmptyShareKeys(body.keys) || hasNonEmptyShareKeys(body.offer?.keys))) {
          return credentialsDisabled();
        }
        const why = {};
        const offer = shareOffer(body.offer, why);
        if (!offer) return reply(request, 400, { error: "That setup can't be shared.", reason: why.reason });
        const [previous] = await rows("SELECT v, rev, name FROM share_offers WHERE owner = ?", account);
        const last = previous ? JSON.parse(previous.v) : null;
        // Legacy uploads included keys in the setup without an explicit account-wide choice; ignore that field.
        const credentialsFilter = await borrowedKeyFilter(db, account, body.keys, last?.keys);
        const credentials = shareCredentials({
          ...body, keyChoice: previous ? undefined : (!allowShareCredentials ? false : body.keyChoice),
          keys: allowShareCredentials ? body.keys : undefined,
        }, last, now, credentialsFilter);
        if (!credentials) return reply(request, 400, { error: "Those API keys can't be shared." });
        if (previous && body.keyChoice === true && last.shareKeys !== true) return stale();
        const setup = { ...offer, ...credentials };
        const v = same(setup, last) ? previous.v : JSON.stringify(setup);
        if (bytes(v) > SHARE_MAX_OFFER) return reply(request, 413, { error: "Your setup is too big to share." });
        const name = shareText(body.name, 40) || shareMask(email) || "Someone";
        await archiveChangedKeys(last?.keys, credentials.keys);
        await db.prepare("INSERT INTO share_offers(owner, name, v, rev, at) VALUES (?, ?, ?, 1, ?) ON CONFLICT(owner) DO UPDATE SET " +
          "name = excluded.name, v = excluded.v, at = excluded.at, rev = share_offers.rev + ? " +
          "WHERE share_offers.rev = ? AND share_offers.v = ? AND share_offers.name = ? " +
          "AND (share_offers.v <> excluded.v OR share_offers.name <> excluded.name)")
          .bind(account, name, v, now, name !== previous?.name || !same(shareSetup(setup), shareSetup(last)) ? 1 : 0,
            previous?.rev || 0, previous?.v ?? "", previous?.name ?? "").run();
        const [row] = await rows("SELECT rev FROM share_offers WHERE owner = ? AND name = ? AND v = ?", account, name, v);
        return row ? reply(request, 200, { ok: true, rev: row.rev, hasKeys: allowShareCredentials && !!shareLiveKeys(setup), shareKeys: allowShareCredentials && !!setup.shareKeys }) : stale();
      }
      case "code": {
        if (!allowShareCredentials && body.hasKeys === true) return credentialsDisabled();
        const [offer] = await rows("SELECT " + (allowShareCredentials ? shareHasKeysSQL : "0") + " AS has_keys FROM share_offers WHERE owner = ? AND rev = ? " +
          "AND json_array_length(v, '$.addons') > 0", account, rev);
        if (!offer) return reply(request, 409, { error: "Your setup wasn't saved for sharing. Try again.", reason: "changed" });
        if (typeof body.hasKeys === "boolean" && body.hasKeys !== !!offer.has_keys) {
          return reply(request, 409, { error: "Your API key sharing setting changed on another device. Check the switch and try again.", reason: "staleKeys" });
        }
        const [links] = await rows("SELECT COUNT(*) AS n, SUM(CASE WHEN stopped IS NULL THEN 1 ELSE 0 END) AS active FROM share_links WHERE owner = ?", account);
        if ((links.active || 0) >= SHARE_MAX_LINKS) return reply(request, 409, { error: `You share with ${SHARE_MAX_LINKS} accounts already: stop sharing with one first.` });
        if ((links.n || 0) >= SHARE_MAX_TOTAL_LINKS) return reply(request, 409, { error: "Too many pending or recent share links. Try again later." });
        const [recentCodes] = await rows("SELECT COUNT(*) AS n FROM share_codes WHERE owner = ? AND made > ?", account, now - SHARE_CODE_KEPT);
        if ((recentCodes.n || 0) >= SHARE_MAX_CODES_DAY) return reply(request, 429, { error: "Too many share codes created today. Try again tomorrow." });
        for (let attempt = 0; attempt < 4; attempt++) {
          const code = shareNewCode();
          const stmts = [
            db.prepare("INSERT OR IGNORE INTO share_codes(code, owner, made, expires) SELECT ?, owner, ?, ? FROM share_offers " +
              "WHERE owner = ? AND rev = ? AND json_array_length(v, '$.addons') > 0 AND (" + (allowShareCredentials ? shareHasKeysSQL : "0") + ") = ?")
              .bind(code, now, now + SHARE_CODE_AGE, account, rev, offer.has_keys),
            ...(allowShareCredentials ? [
              db.prepare("INSERT INTO share_key_codes(code, enabled) SELECT ?, " +
                "CASE WHEN json_extract(v, '$.shareKeys') = 1 AND json_type(v, '$.keys') = 'object' THEN 1 ELSE 0 END " +
                "FROM share_offers WHERE owner = ? AND changes() = 1").bind(code, account),
            ] : []),
            db.prepare("DELETE FROM share_codes WHERE owner = ? AND used_by IS NULL AND code <> ? AND changes() = 1")
              .bind(account, code),
          ];
          const result = await db.batch(stmts);
          if (Number(result[0].meta.changes) === 1) return reply(request, 200, { code, expires: now + SHARE_CODE_AGE, now });
          const [still] = await rows("SELECT " + (allowShareCredentials ? shareHasKeysSQL : "0") + " AS has_keys FROM share_offers WHERE owner = ? AND rev = ? " +
            "AND json_array_length(v, '$.addons') > 0", account, rev);
          if (!still) return reply(request, 409, { error: "Your setup changed. Open Share your setup and try again.", reason: "changed" });
          if (still.has_keys !== offer.has_keys || (typeof body.hasKeys === "boolean" && body.hasKeys !== !!still.has_keys)) {
            return reply(request, 409, { error: "Your API key sharing setting changed on another device. Check the switch and try again.", reason: "staleKeys" });
          }
        }
        return reply(request, 503, { error: "Couldn't make a code. Try again." });
      }
      case "keysOff":
      case "offerKeys": {
        const choice = body.op === "keysOff" ? false : body.keyChoice;
        if (!allowShareCredentials && (choice === true || hasNonEmptyShareKeys(body.keys))) {
          return credentialsDisabled();
        }
        for (let attempt = 0; attempt < 3; attempt++) {
          const [previous] = await rows("SELECT v, rev FROM share_offers WHERE owner = ?", account);
          if (!previous) {
            if (typeof choice !== "boolean") return stale();
            const saved = await db.prepare("INSERT OR IGNORE INTO share_offers(owner, name, v, rev, at) VALUES (?, '', ?, 1, ?)")
              .bind(account, JSON.stringify({ shareKeys: choice }), now).run();
            return saved.meta.changes ? reply(request, 200, { ok: true }) : stale();
          }
          const last = JSON.parse(previous.v);
          const setup = shareSetup(last);
          const credentials = setup.addons
            ? shareCredentials({ ...body, keyChoice: choice }, last, now, await borrowedKeyFilter(db, account, body.keys, last.keys))
            : { shareKeys: choice ?? last.shareKeys };
          if (!credentials) return reply(request, 400, { error: "Those API keys can't be shared." });
          const updated = { ...setup, ...credentials };
          if (same(updated, last)) return reply(request, 200, { ok: true });
          const v = JSON.stringify(updated);
          if (bytes(v) > SHARE_MAX_OFFER) return reply(request, 413, { error: "Your setup is too big to share." });
          await archiveChangedKeys(last.keys, credentials.keys);
          // A credential change must not start a new addon, Home, or settings copy.
          const saved = await db.prepare("UPDATE share_offers SET v = ?, at = ? WHERE owner = ? AND rev = ? AND v = ?")
            .bind(v, now, account, previous.rev, previous.v).run();
          if (saved.meta.changes) return reply(request, 200, { ok: true });
          if (choice !== undefined) return stale();
        }
        return stale();
      }
      case "codeState": {
        const code = typeof body.code === "string" ? body.code : "";
        const [c] = SHARE_CODE.test(code) ? await rows("SELECT c.used_by, c.used_at, c.expires, l.name, l.email FROM share_codes c " +
          "LEFT JOIN share_links l ON l.owner = c.owner AND l.member = c.used_by WHERE c.code = ? AND c.owner = ?", code, account) : [];
        // ('': whoever used it deleted their data since, see erase.js)
        if (!c || c.used_by === "") return reply(request, 200, { state: "ended", now });
        if (c.used_by) return reply(request, 200, { state: "used", member: { id: c.used_by, name: c.name || "", email: c.email || "", at: c.used_at }, now });
        return reply(request, 200, { state: c.expires > now ? "waiting" : "ended", expires: c.expires, now });
      }
      case "cancel": {
        const code = typeof body.code === "string" ? body.code : "";
        const result = await db.prepare("DELETE FROM share_codes WHERE code = ? AND owner = ? AND used_by IS NULL").bind(code, account).run();
        if (!result.meta.changes) {
          const [used] = await rows("SELECT 1 AS used FROM share_codes WHERE code = ? AND owner = ? AND used_by IS NOT NULL", code, account);
          if (used) return reply(request, 409, { error: "Someone already used this code. Open Share your setup to stop sharing with them.", reason: "used" });
        }
        return reply(request, 200, { ok: true });
      }
      case "peek": {
        const got = await typed();
        if (got.refusal) return got.refusal;
        const preview = sharePreview(got.c.name, got.offer, got.c.rev);
        preview.keys = allowShareCredentials && (got.c.used_by ? !!got.c.has_keys : !!got.c.can_grant && preview.keys);
        return reply(request, 200, { owner: got.c.owner, ...preview });
      }
      case "take": {
        const got = await typed();
        if (got.refusal) return got.refusal;
        const { code, c, offer } = got;
        if (owner !== c.owner || rev !== c.rev || !viewer) return stale();
        const name = shareText(body.name, 40) || shareMask(email) || "Someone";
        let blocked = false;
        if (!c.used_by) {
          const grant = allowShareCredentials && !!c.can_grant && !!shareLiveKeys(offer);
          if (typeof body.hasKeys === "boolean" && body.hasKeys !== grant) return stale();
          await archivePending(owner, account);
          const [claimed, , , , held] = await db.batch([
            db.prepare("UPDATE share_codes SET used_by = ?, used_at = MAX(?, COALESCE((SELECT since + 1 FROM share_links WHERE owner = ? AND member = ?), 0)) " +
              "WHERE code = ? AND owner = ? AND used_by IS NULL AND expires > ? " +
              "AND EXISTS (SELECT 1 FROM share_offers WHERE owner = ? AND rev = ? AND v = ?) " +
              "AND (SELECT COUNT(*) FROM share_links WHERE member = ? AND owner <> ? AND stopped IS NULL) < ? " +
              "AND (SELECT COUNT(*) FROM share_links WHERE member = ? AND owner <> ?) < ? " +
              "AND (SELECT COUNT(*) FROM share_links WHERE owner = ? AND member <> ? AND stopped IS NULL) < ? " +
              "AND (SELECT COUNT(*) FROM share_links WHERE owner = ? AND member <> ?) < ? " +
              "AND NOT EXISTS (SELECT 1 FROM share_addon_locks WHERE member = ? AND until > ?)")
              .bind(account, now, owner, account, code, owner, now, owner, rev, c.v,
                account, owner, SHARE_MAX_FROM, account, owner, SHARE_MAX_TOTAL_FROM,
                owner, account, SHARE_MAX_LINKS, owner, account, SHARE_MAX_TOTAL_LINKS, account, now),
            db.prepare("INSERT INTO share_links(owner, member, name, email, keep, allow_keep, allow_home, allow_settings, since, pulled) " +
              "SELECT owner, used_by, ?, ?, ?, ?, ?, ?, used_at, ? " +
              "FROM share_codes WHERE code = ? AND changes() = 1 ON CONFLICT(owner, member) DO UPDATE SET " +
              "name = excluded.name, email = excluded.email, keep = excluded.keep, allow_keep = excluded.allow_keep, " +
              "allow_home = excluded.allow_home, allow_settings = excluded.allow_settings, since = excluded.since, pulled = excluded.pulled, " +
              "pulled_rev = NULL, stopped = NULL")
              .bind(name, shareMask(email), offer.keep ? 1 : 0, offer.keep ? 1 : 0, offer.home ? 1 : 0, offer.settings ? 1 : 0, now, code),
            db.prepare("INSERT INTO share_copy(owner, member, viewer, rev, v) SELECT ?, ?, ?, ?, ? WHERE changes() = 1 " +
              "ON CONFLICT(owner, member) DO UPDATE SET viewer = excluded.viewer, rev = excluded.rev, v = excluded.v")
              .bind(owner, account, viewer, rev, JSON.stringify({ ...shareSetup(offer), keys: null })),
            db.prepare("INSERT INTO share_key_grants(owner, member, since) SELECT l.owner, l.member, l.since " +
              "FROM share_links l JOIN share_codes c ON c.owner = l.owner AND c.used_by = l.member AND c.used_at = l.since " +
              "WHERE c.code = ? AND l.owner = ? AND l.member = ? AND l.stopped IS NULL AND ? = 1 AND changes() = 1 " +
              "ON CONFLICT(owner, member) DO UPDATE SET since = excluded.since")
              .bind(code, owner, account, grant ? 1 : 0),
            db.prepare("SELECT 1 FROM share_addon_locks WHERE member = ? AND until > ?").bind(account, now),
          ]);
          blocked = !claimed.meta.changes && held.results.length > 0;
        }
        // The same member can recover a lost reply while this invitation is still live and pending.
        const [accepted] = await rows("SELECT c.used_by, c.expires, l.since, p.rev, p.viewer, g.since AS key_grant, o.v AS current_v FROM share_codes c " +
          "LEFT JOIN share_links l ON l.owner = c.owner AND l.member = c.used_by AND l.since = c.used_at AND l.stopped IS NULL " +
          "LEFT JOIN share_copy p ON p.owner = l.owner AND p.member = l.member " +
          "LEFT JOIN share_offers o ON o.owner = l.owner " +
          "LEFT JOIN share_key_grants g ON g.owner = l.owner AND g.member = l.member AND g.since = l.since " +
          "WHERE c.code = ? AND c.owner = ?", code, owner);
        if (!accepted || accepted.expires <= now) return stoppedCode();
        if (accepted.used_by && accepted.used_by !== account) return reply(request, 410, { error: "Someone used this code already. Ask them for a new one.", reason: "used" });
        if (!accepted.used_by) return blocked ? busy() : stale();
        if (!accepted.since || accepted.rev !== rev || accepted.viewer !== viewer) return stoppedCode();
        const hasKeys = allowShareCredentials && !!(accepted.key_grant && accepted.current_v && shareLiveKeys(JSON.parse(accepted.current_v)));
        return reply(request, 200, { owner, name: c.name, rev, since: accepted.since, hasKeys, offer: { ...shareSetup(offer), keys: null } });
      }
      case "pull": {
        return reply(request, 200, { from: await sharedWith(env, account, now, { summary: !!body.summary, borrowedKeys: body.borrowedKeys === true }), now });
      }
      // Serialize Stremio read/modify/write; recheck the share after acquiring the lock and before staging writes.
      case "lock": {
        const summary = body.summary === true;
        if (!summary && (!owner || !since)) return stale();
        const nextToken = crypto.randomUUID();
        const locked = await db.prepare("INSERT INTO share_addon_locks(member, token, until) VALUES (?, ?, ?) " +
          "ON CONFLICT(member) DO UPDATE SET token = excluded.token, until = excluded.until WHERE share_addon_locks.until <= ?")
          .bind(account, nextToken, Date.now() + 120000, Date.now()).run();
        if (!locked.meta.changes) return busy();
        const links = await rows("SELECT l.owner, l.since, l.stopped, l.added, l.pulled_rev, l.keep, l.allow_keep, COALESCE(p.rev, o.rev) AS rev " +
          "FROM share_links l LEFT JOIN share_copy p ON p.owner = l.owner AND p.member = l.member " +
          "LEFT JOIN share_offers o ON o.owner = l.owner WHERE l.member = ?", account);
        if (summary) return reply(request, 200, { token: nextToken, added: links.flatMap(l => shareAddonList(l.added)) });
        const link = links.find(l => l.owner === owner && l.since === since);
        const work = link && (body.stopped ? link.stopped != null :
          link.stopped == null && link.rev === rev && (link.pulled_rev == null || (link.keep && link.allow_keep && link.pulled_rev < rev)));
        if (!work) {
          await db.prepare("DELETE FROM share_addon_locks WHERE member = ? AND token = ?").bind(account, nextToken).run();
          if (!body.stopped && link && link.stopped == null && rev > 0 && link.pulled_rev >= rev) {
            return reply(request, 200, { complete: true });
          }
          return stale();
        }
        const other = links.filter(l => l.owner !== owner);
        const active = other.filter(l => l.stopped == null).flatMap(l => shareAddonList(l.added));
        const stopped = other.filter(l => l.stopped != null).flatMap(l => shareAddonList(l.added));
        return reply(request, 200, { token: nextToken, added: shareAddonList(link.added), other: [...new Set(active)], stopping: [...new Set(stopped)] });
      }
      case "unlock": {
        await db.prepare("DELETE FROM share_addon_locks WHERE member = ? AND token = ?").bind(account, token).run();
        return reply(request, 200, { ok: true });
      }
      case "stage":
      case "record": {
        if (!owner || !since || !token || !validAdded(body.added)) return stale();
        const staging = body.op === "stage";
        const [updated] = await rows("UPDATE share_links SET added = ? WHERE owner = ? AND member = ? AND since = ? AND " + hasLock +
          (staging ? " AND stopped IS NULL" : "") + " RETURNING stopped",
          JSON.stringify(body.added), owner, account, since, account, token, Date.now());
        return updated ? reply(request, 200, { ok: true, stopped: updated.stopped != null }) : stale();
      }
      // Home and settings only acknowledge the same active invitation, after its addon copy has been recorded.
      case "applied": {
        if (!owner || !since || !token || rev < 1) return stale();
        await archivePending(owner, account);
        const [updated] = await db.batch([
          db.prepare("UPDATE share_links SET pulled = ?, pulled_rev = ? WHERE owner = ? AND member = ? AND since = ? AND stopped IS NULL " +
            "AND (pulled_rev IS NULL OR (keep = 1 AND allow_keep = 1 AND pulled_rev < ?)) AND ? = COALESCE((SELECT rev FROM share_copy WHERE owner = ? AND member = ?), " +
            "(SELECT rev FROM share_offers WHERE owner = ?), 0) AND " + hasLock)
            .bind(now, rev, owner, account, since, rev, rev, owner, account, owner, account, token, Date.now()),
          db.prepare("UPDATE share_copy SET rev = NULL, v = NULL WHERE owner = ? AND member = ? AND rev = ? AND changes() = 1").bind(owner, account, rev),
        ]);
        return updated.meta.changes ? reply(request, 200, { ok: true }) : stale();
      }
      case "leave": {
        if (!owner || !since || !token) return stale();
        await archiveLink(owner, account);
        const removed = await db.prepare("DELETE FROM share_links WHERE owner = ? AND member = ? AND since = ? AND stopped IS NOT NULL AND " + hasLock)
          .bind(owner, account, since, account, token, Date.now()).run();
        return removed.meta.changes ? reply(request, 200, { ok: true }) : stale();
      }
      case "disconnect": {
        if (!owner) return reply(request, 400, { error: "Leave whose setup?" });
        await archivePending(owner, account);
        await archiveLink(owner, account);
        const [res] = await db.batch([
          db.prepare("UPDATE share_links SET stopped = ? WHERE owner = ? AND member = ? AND stopped IS NULL").bind(now, owner, account),
          db.prepare("DELETE FROM share_copy WHERE owner = ? AND member = ?").bind(owner, account),
          db.prepare("DELETE FROM share_key_grants WHERE owner = ? AND member = ?").bind(owner, account),
        ]);
        return res.meta.changes ? reply(request, 200, { ok: true }) : stale();
      }
      case "links": {
        const list = await rows("SELECT member, name, email, keep, allow_keep, since, pulled, pulled_rev FROM share_links WHERE owner = ? AND stopped IS NULL ORDER BY since", account);
        const [o] = await rows("SELECT rev, v FROM share_offers WHERE owner = ?", account);
        const setup = o && JSON.parse(o.v);
        return reply(request, 200, {
          rev: o?.rev || 0, now, shareKeys: allowShareCredentials && setup?.shareKeys === true,
          allowShareCredentials,
          links: list.map(l => ({ id: l.member, name: l.name, email: l.email, keep: !!l.keep && !!l.allow_keep, allowKeep: !!l.allow_keep, since: l.since, pulled: l.pulled || 0, latest: !!o && l.pulled_rev === o.rev })),
        });
      }
      case "keep": {
        if (!member || typeof body.keep !== "boolean") return reply(request, 400, { error: "Keep whom up to date?" });
        if (body.keep) {
          return reply(request, 403, { error: "Turning ongoing updates on requires a new share code approved by this person.", reason: "consentRequired" });
        }
        await db.prepare("UPDATE share_links SET keep = 0, allow_keep = 0 WHERE owner = ? AND member = ? AND stopped IS NULL").bind(account, member).run();
        return reply(request, 200, { ok: true });
      }
      case "stop": {
        if (!member) return reply(request, 400, { error: "Stop sharing with whom?" });
        await archivePending(account, member);
        await archiveLink(account, member);
        await db.batch([
          db.prepare("UPDATE share_links SET stopped = ? WHERE owner = ? AND member = ? AND stopped IS NULL").bind(now, account, member),
          db.prepare("DELETE FROM share_copy WHERE owner = ? AND member = ?").bind(account, member),
          db.prepare("DELETE FROM share_key_grants WHERE owner = ? AND member = ?").bind(account, member),
        ]);
        return reply(request, 200, { ok: true });
      }
      default:
        return reply(request, 400, { error: "That isn't a Vera share request." });
    }
  } catch {
    return reply(request, 503, { error: "Sharing is unavailable right now. Try again." });
  }
}

/* VERA:SUBMODULE vera/sync/worker/logs.js */
// Problem log storage: D1 row budgets (20 rows/entry, 250k daily total / 200k ordinary; 6k account / 4.8k ordinary; 20 reports/day).
const LOG_AGE = 30 * 86400000;
const LOG_ROWS_PER_ENTRY = 20;
const LOG_DAILY_ROWS = 250000, LOG_ORDINARY_ROWS = 200000, LOG_ACCOUNT_ROWS = 6000, LOG_ACCOUNT_ORDINARY_ROWS = 4800;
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
      const syncs = (await env.DB.prepare("SELECT 1 AS here FROM entries WHERE account = ? LIMIT 1").bind(account).all()).results?.length > 0;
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
    const scopes = [["", timings ? LOG_ORDINARY_ROWS / 2 : ordinary ? LOG_ORDINARY_ROWS : LOG_DAILY_ROWS],
      singleReport ? ["report:" + account, LOG_ACCOUNT_REPORT_ROWS]
        : [account, timings ? LOG_ACCOUNT_ORDINARY_ROWS / 2 : ordinary ? LOG_ACCOUNT_ORDINARY_ROWS : LOG_ACCOUNT_ROWS]];
    let preSql = "SELECT 'sync' AS tag, NULL AS scope, 0 AS rows, NULL AS digest, NULL AS text FROM (SELECT 1 FROM entries WHERE account = ? LIMIT 1) " +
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
    const full = () => reply(request, 429, { error: singleReport && (spent.get(scopes[1][0]) || 0) + cost > scopes[1][1]
      ? "Vera's server takes 20 reports a day from an account."
      : singleReport ? "Try again in a minute or when the problem log has room." : "The problem log is full for today." });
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
//   seq         its accept order: the pull cursor, and what emptiedSeq is compared with. Never used to merge. 0, only on a
//               device: no server's, but one can have the line (store.js, Class and rehash)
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
//   upload        { lines }              -> { results: [{ id, viewer, status, reason?, seq? }], quota: "ok" | "full" }
//                                           status "accepted" | "rejected" (reason: REJECT) | "full". Tombstones are
//                                           applied even over the quota. A session write to a deleted line is
//                                           "accepted" and changes nothing. viewer is the id the line was made under,
//                                           merged away or not: that id's own deletedAt is the one it is checked against.
//                                           results[i] answers lines[i]: two lines of one request can have the same id and
//                                           viewer, when a merge isn't heard of here yet
//   pull          { cursor }             -> { lines, viewers: [{ viewer, state, stateAt, deletedAt, emptiedSeq, seq }],
//                                           aliases: [{ from, to, seq }],
//                                           markers: [{ viewer, device, name, at, seq }],
//                                           cursor, more }. Every changed row has a seq of its own, or a page that ends
//                                           between two equal ones would skip the second. A page is the next changes of all
//                                           four lists together, in seq order, and cursor the last one's. Every page also has
//                                           all other viewer records past the cursor it was asked for, also those with a seq
//                                           after the page's own cursor, which come again on their own page. For a device needs
//                                           every Delete all before the first line: a hide gives a record a new seq, behind the
//                                           lines that were joined since its Delete all (deletes_before_lines). After those a
//                                           device applies the page in seq order too, as one list (store.js, apply).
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
//                                           with its own deletedAt as serverAt. A tombstone stays as it is
//   rekeyViewer   { from, to }           -> {}             (idempotent; the alias is kept for later uploads). The alias
//                                           gets its seq first, then every line that moved and is new or different where
//                                           it went. Two lines that meet are merged (merge.js). Each id keeps its own
//                                           deletedAt and markers. When two devices merge a pair in opposite directions the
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
// Every 2xx answer also has { ok: true, v: 1, now, salt }: the server's clock, and the account's salt (made on the first
// call). A salt that differs from the stored one means another server or a pruned account: re-hash and send everything
// again, that is every row held here that wireLine has an answer for (pulled ones and tombstones too), each id's deletedAt,
// the aliases, which viewers are hidden, and the markers. The cursor belongs to the old server: it goes back to 0, and the
// page that brought the new salt isn't applied.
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
// BRIDGE ANSWERS (vera/stats/api.js, the same names on window.__dxbi.phone). Frozen with the approved mockups; the expected
// answers for their sample diary are vera/test/fixtures/stats-answers.json, and what that can't show is in
// vera/test/stats/answers-rules.test.mjs. null: it failed, and the page offers Try again.
//   title    { id, type, name }: the title's id, the merged show's for a split series, and then its name, seasons and
//            episodes too, everywhere (shown in series-merge.js). A picture comes from the id
//   day      "YYYY-MM-DD" on this device's clock, as a line's day. Times are ms, durations whole seconds
//   count    how often a film was finished, or how many episodes of a show were: a second time counts again. 0: only its
//            time is known (begun and not finished, or an old total)
//   episodes counted as different ones are those with another videoOf (below), never just another season and episode: a
//            split's episode that the merged show doesn't have keeps its own numbers, and those can be another one's there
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
//                  topTitles added up. seconds: the lines and the old days, and in "all" what the imports add to them:
//                  that is estimatedSeconds. An old title is never added, the old days have its time. So once there are old
//                  days, topTitles and habits don't add up to seconds.
//                  streak, in days, not on a finished year: up to today, or yesterday while today has nothing, also over New
//                  Year. longestStreak: within the year, and never less than streak. A day counts from 60 s, an old one too
//     chart        { days: [{ day, seconds, before }] }, the last 30, oldest first; before: the same date a year earlier.
//                  A finished year: { months: [12 numbers] }. Lines and old days
//     topTitles    [{ ...title, count, seconds, estimated? }], all of them, most seconds first. seconds: its lines, and in
//                  "all" the longer of its import and its old total too (WatchDiarySpec, beforeDiary). Everything below that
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
//                  one day, finished or not, each starting less than 30 minutes after the one before ended. episodes: the
//                  different ones; seconds: of all its lines. Of equal runs the first
//       again      [id]: films finished more than once, in any year, the last time in this one. Oldest last time first
//     dropped      [{ ...title, last, seconds }] for a film, [{ ...title, last, watched, aired }] for a show, newest first, in
//                  the year of its last line (last: that line's day). seconds: of that line only. watched: how many different
//                  episodes were finished, in any year, the imports too, so one seen three times is one, and no specials.
//                  aired: as in summary.js
//     Imports and old titles count in "all" only, and there in topTitles, people, genres and decades (and dropped's watched).
//     Never in a year, the chart, a streak or habits.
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
//       lines      [{ id, season, episode, start, end, seconds, finished }], oldest first; season and episode null for a film
//     days         { day: seconds } for the days in rows, the whole day, also when its rows go on in the next answer
//     next         "" when there is no more. Only this file's callers read it as anything but a text to hand back
//     watches      how many lines Delete all would delete: every one with a start, also what the filters leave out
//     imported     [{ ...title, count, seconds }], the imports that no line covers, most seconds first. []: no banner. Not the
//                  old titles: those are Vera's own, and Remove leaves them
//     hidden       [title], the ids in statsHidden, by name, but none that another filter leaves out (api.js): an 18+ title's name
//                  isn't here with 18+ off. One for each show, also when two of its ids are stored.
//                  Only the id is stored: one that nothing here knows has name "" and type "movie",
//                  because phone.veraKeep drops a title without a type and then it could never be shown again. A Kids viewer
//                  doesn't get such a one: nothing can judge it
//   statsStory({ year })
//     { year, ready, titles, slides }      ready: STORY_MIN_WATCHES lines that year, finished or not, and today from STORY_FROM
//                  of that year to STORY_TO of the next, both days too.
//     titles       [title], each one the slides name by id. Not ready: both lists are empty. As in statsV3 the page leaves out
//                  an id that isn't here; the numbers stay
//     slides       in this order; one with nothing to say is left out. Lists of ids are cut at the number given here
//       { kind: "cover", titles: 16 }                                    the top titles
//       { kind: "total", seconds, films, episodes, days: { day: seconds } }      old days too, so days add up to seconds
//       { kind: "top", titles: [{ id, count, seconds }] }                five
//       { kind: "people", actor?, director? }                            each { name, seconds, count, titles: 5 }, count: of all
//       { kind: "decade", decade, films, titles: 8, decades }            the one with the most films, the newest of equals
//       { kind: "binge", id, day, start, end, seconds, episodes: [{ season, episode }] }     each episode once
//       { kind: "streak", days: [{ day, seconds }], titles: [id] }       3 days or more, all in that year; of equal ones the
//                                                                        first. titles: in the order they were first played in it,
//                                                                        [] when it is all old days
//       { kind: "liked", count, titles: 16, genre?: { name, count } }    genre: the one most of them have. An opinion doesn't
//                                                                        know a title's genres, its other rows do
//       { kind: "changed", id, opinions: [{ day, opinion }, { day, opinion }] }
//                  The last change between like and dislike of one title, the new one given in that year: what it was and what it
//                  became, each with the day it was first given. The same opinion again, or a clear in between, is no change
//                  (WatchDiarySpec, turns): every opinion is saved twice, on the title and on a line. Not for a title whose
//                  newest opinion of that year is a clear. Of more titles the latest change
//       { kind: "closing", seconds, titles: 5, actor?, director?, binge? }   names, and the number of episodes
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
    PULL_LINES: 2000,
    HISTORY_ROWS: 200,
    QUOTA_BYTES: 20 * 1024 * 1024,        // DIARY_QUOTA_BYTES on the main Worker
    PUBLIC_QUOTA_BYTES: 5 * 1024 * 1024,  // … and on env.public
    SIDE_ROWS: 1000,                      // aliases, viewer records and markers, each, per account
    UPLOAD_EVERY_MS: 2 * 60 * 1000,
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
  const MARKERS = Object.freeze({ IMPORT: "import", OPINIONS: "opinions", CUTOVER: "cutover" }); // (cutover: per device)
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
    videoOf, rawSession, rawImport, rawLegacy, rawOpinion, rawAgain, rawIdCandidates, opaqueId,
    isTombstone, lineBytes, wireLine, validateLine, stamped, nextStamp, written, settled,
  });
})();

/* VERA:SUBMODULE vera/stats/merge.js */
// The one merge the plugin and the sync Worker share. One namespaced object, because the Worker's files are joined as
// plain script (vera/sync/worker/common.js already owns names like `same` and `bytes`).
// STUB: Stream A writes it, after WatchDiarySpec. Nothing calls it yet, on either side.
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
//     that carries the latest end, because pairs alone miss A-B-C where only the neighbours touch.
const veraDiaryMerge = Object.freeze({
  mergeLines(mine, theirs, _how) { return mine || theirs; },
  asOne(_viewer, rows, _skew) { return rows[0] || null; },
  overlaps(_a, _b, _skew) { return false; },
  countOnce(lines, _skew) { return lines; },
});

/* VERA:SUBMODULE vera/sync/worker/diary.js */
// The watch diary: POST /diary (the API is in vera/stats/contract.js, the merge in vera/stats/merge.js, the tables in
// vera/sync/diary.sql). STUB: Stream A writes it. A 503 is what any client reads as "not here, keep the lines".
async function keepDiary(request, _env, _account) {
  return reply(request, 503, { error: "The watch diary isn't on this sync server yet." });
}

/* VERA:SUBMODULE vera/sync/worker/erase.js */
// "Delete my data" (POST /delete, body { confirm: "delete" }): everything this server stores for the account, in one
// transaction. Proved in vera/proofs/DeleteDataSpec.lean (erase_leaves_only_kept, erase_keeps_others, erase_twice).
// Kept on purpose, and listed in PRIVACY.md:
// - a stopped share link whose addons are still in the member's Stremio account: their Vera takes them off, then the
//   row goes (a year at most, see scheduled). The account's own name and e-mail are taken out of it.
// - share_key_history: one-way fingerprints of keys a share brought (180 days at most).
// - share_tries and log_spend: counters for hours or days. Deleting them would reset the limits they are for.
// - share_addon_locks: held for two minutes by a device that is changing this account's addons right now. Without it
//   this device could take addons off while the other one is still putting them in.
const ERASE_OWN = ["entries", "account_activity", "logs", "log_receipts", "log_report_receipts", "log_retention",
  "diary_lines", "diary_accounts", "diary_viewers", "diary_alias", "diary_markers"];
const ERASE_SHARE = ["share_offers", "share_codes", "share_links", "share_key_grants", "share_key_history", "share_copy"];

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
  const work = ERASE_OWN.filter((t) => has.has(t)).map((t) => db.prepare(`DELETE FROM ${t} WHERE account = ?`).bind(account));
  const share = ERASE_SHARE.filter((t) => has.has(t));
  // (they came in one migration. With only some of them the rules below can't run, and "deleted" wouldn't be true)
  if (share.length && share.length < ERASE_SHARE.length) throw new Error("share tables are missing");
  if (share.length) {
    // The keys that went through a share are remembered before its copies go, as when a share is stopped
    const copies = await db.prepare(
      "SELECT p.owner, p.member, p.v FROM share_copy p JOIN share_key_grants g ON g.owner = p.owner AND g.member = p.member " +
      "WHERE p.owner = ?1 OR p.member = ?1 " +
      "UNION ALL SELECT l.owner, l.member, o.v FROM share_links l JOIN share_offers o ON o.owner = l.owner " +
      "JOIN share_key_grants g ON g.owner = l.owner AND g.member = l.member AND g.since = l.since " +
      "WHERE l.owner = ?1 OR l.member = ?1").bind(account).all();
    // (one statement: D1 only allows so many in a request, and an owner can have 20 members with 3 keys each)
    const remember = await shareRememberCopies(db, copies.results, now);
    if (remember) work.push(remember);
    work.push(
      db.prepare("DELETE FROM share_offers WHERE owner = ?").bind(account),
      db.prepare("DELETE FROM share_codes WHERE owner = ?").bind(account), // (share_key_codes go with them)
      // ('' and not NULL: NULL would make a used code work again)
      db.prepare("UPDATE share_codes SET used_by = '' WHERE used_by = ?").bind(account),
      db.prepare("DELETE FROM share_copy WHERE owner = ? OR member = ?").bind(account, account),
      db.prepare("DELETE FROM share_key_grants WHERE owner = ? OR member = ?").bind(account, account),
      db.prepare("DELETE FROM share_links WHERE (owner = ? OR member = ?) AND (added IS NULL OR added = '[]')").bind(account, account),
      db.prepare("UPDATE share_links SET stopped = ? WHERE (owner = ? OR member = ?) AND stopped IS NULL").bind(now, account, account),
      db.prepare("UPDATE share_links SET name = '', email = '' WHERE member = ?").bind(account),
      // (0: from before fingerprints had a date, and those never ran out)
      db.prepare("UPDATE share_key_history SET seen_at = ? WHERE seen_at = 0 AND (member = ? OR owner = ?)").bind(now, account, account),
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
    const [, , , , oldCopies] = await env.DB.batch([
      env.DB.prepare("DELETE FROM logs WHERE at < ?").bind(cutoff),
      env.DB.prepare("DELETE FROM log_receipts WHERE received < ?").bind(cutoff),
      env.DB.prepare("DELETE FROM log_report_receipts WHERE received < ?").bind(event.scheduledTime - VERA_LOG_REPORT_RETRY - 86400000),
      env.DB.prepare("DELETE FROM log_spend WHERE day < ?").bind(Math.floor(event.scheduledTime / 86400000) - 2),
      // Preserve fingerprints before removing legacy copies or the last record of a stopped share that actually had key grants.
      env.DB.prepare("SELECT p.owner, p.member, p.v FROM share_copy p " +
      "JOIN share_key_grants g ON g.owner = p.owner AND g.member = p.member " +
      "WHERE json_type(p.v, '$.keys') = 'object' " +
      "UNION ALL SELECT l.owner, l.member, o.v FROM share_links l JOIN share_offers o ON o.owner = l.owner " +
      "JOIN share_key_grants g ON g.owner = l.owner AND g.member = l.member AND g.since = l.since " +
      "WHERE l.stopped IS NOT NULL AND ((l.stopped < ? AND (l.added IS NULL OR l.added = '[]')) OR l.stopped < ?) AND json_type(o.v, '$.keys') = 'object'")
      .bind(now - SHARE_STOPPED_KEPT, now - SHARE_STOPPED_ADDED_KEPT),
    ]);
    for (const copy of oldCopies.results) await shareRememberCopy(env.DB, copy.member, copy.v, now, copy.owner || "");
    const unusedOffer = "NOT EXISTS (SELECT 1 FROM share_links l WHERE l.owner = share_offers.owner AND l.stopped IS NULL) " +
      "AND NOT EXISTS (SELECT 1 FROM share_codes c WHERE c.owner = share_offers.owner AND c.used_by IS NULL AND c.expires > ?) AND at < ?";
    await env.DB.batch([
      env.DB.prepare("DELETE FROM share_codes WHERE expires < ?").bind(now - SHARE_CODE_KEPT),
      env.DB.prepare("DELETE FROM share_links WHERE stopped IS NOT NULL AND ((stopped < ? AND (added IS NULL OR added = '[]')) OR stopped < ?)")
        .bind(now - SHARE_STOPPED_KEPT, now - SHARE_STOPPED_ADDED_KEPT),
      env.DB.prepare("DELETE FROM share_addon_locks WHERE until <= ?").bind(now),
      env.DB.prepare("DELETE FROM share_offers WHERE json_type(v, '$.shareKeys') IS NULL AND " + unusedOffer).bind(now, now - SHARE_CODE_AGE),
      env.DB.prepare("UPDATE share_offers SET name = '', v = json_object('shareKeys', json(v -> '$.shareKeys')), rev = rev + 1 " +
        "WHERE json_type(v, '$.addons') = 'array' AND json_type(v, '$.shareKeys') IN ('true', 'false') AND " + unusedOffer).bind(now, now - SHARE_CODE_AGE),
      env.DB.prepare("UPDATE share_copy SET v = json_remove(v, '$.keys') WHERE json_type(v, '$.keys') = 'object'"),
      env.DB.prepare("UPDATE share_copy SET rev = NULL, v = NULL WHERE v IS NOT NULL AND EXISTS (SELECT 1 FROM share_links l WHERE l.owner = share_copy.owner AND l.member = share_copy.member AND l.since < ?)")
        .bind(now - SHARE_COPY_AGE),
      env.DB.prepare("DELETE FROM share_copy WHERE NOT EXISTS (SELECT 1 FROM share_links l WHERE l.owner = share_copy.owner AND l.member = share_copy.member)"),
      env.DB.prepare("DELETE FROM share_tries WHERE hour < ?").bind(Math.floor(now / 3600000) - 2),
      env.DB.prepare("DELETE FROM share_key_history WHERE seen_at > 0 AND seen_at < ?").bind(now - 180 * 86400000),
    ]);
    // Activity-based idle-account pruning (never prune on entries.s, which tracks writes, not reads).
    // Backfill accounts that predate account_activity with `now` so active users get a full grace window,
    // prune only accounts inactive for idleDays (default 120, within 90-180 days), and preserve pending share_links cleanup records.
    const rawDays = Number(env?.IDLE_ACCOUNT_DAYS);
    const idleDays = Number.isFinite(rawDays) && rawDays >= 90 && rawDays <= 180 ? rawDays : IDLE_ACCOUNT_DAYS_DEFAULT;
    const idleCutoff = now - idleDays * 86400000;
    try {
      await env.DB.batch([
        env.DB.prepare("INSERT OR IGNORE INTO account_activity(account, last_seen) SELECT DISTINCT account, ? FROM entries").bind(now),
        env.DB.prepare("DELETE FROM entries WHERE account IN (SELECT account FROM account_activity WHERE last_seen < ?)").bind(idleCutoff),
        env.DB.prepare(
          "DELETE FROM account_activity WHERE last_seen < ? " +
          "AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.account = account_activity.account) " +
          "AND NOT EXISTS (SELECT 1 FROM share_links l WHERE (l.owner = account_activity.account OR l.member = account_activity.account) " +
          "AND (l.stopped IS NULL OR (l.added IS NOT NULL AND l.added <> '[]')))",
        ).bind(idleCutoff),
      ]);
    } catch { /* account_activity table not present on unmigrated DB */ }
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
    if (url.pathname === "/share") return share(request, env, account, user.email);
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
      const t = Number(e.t), v = JSON.stringify(raw);
      if (SYNC_PACK_KEYS.test(e.k) && syncPack.isPacked(raw) && !syncPack.valid(raw)) return reply(request, 400, { error: "That isn't a Vera sync." });
      if (!Number.isFinite(t) || t <= 0 || t > now + 86400000) return reply(request, 400, { error: "Invalid sync revision." });
      if (bytes(v) > MAX_VALUE) return reply(request, 413, { error: `Too big to sync: ${e.k}` });
      if (e.k === "settings" && !validSettings(e.v, now)) return reply(request, 400, { error: "Invalid settings schema or revision." });
      if (e.k === "settings" && requireEncryptedKeys && hasPlaintextKeys(e.v)) {
        return reply(request, 403, { error: "This sync server requires encrypted API keys. Set up encrypted API-key sync in Settings.", reason: "encryptedKeysRequired" });
      }
      const b = e.b === undefined || e.k === "settings" ? undefined : Number(e.b);
      if (b !== undefined && (!Number.isFinite(b) || b < 0)) return reply(request, 400, { error: "Invalid sync revision." });
      entries.push({ k: e.k, t: Math.floor(t), v, raw, b: b === undefined ? undefined : Math.floor(b) });
    }
    try {
      // Protocol-2 read-only requests go straight to indexed deltas; clients decode envelopes and cannot write/downgrade.
      let current = null, initialStored = null;
      // What the account has of these keys (and its settings), or all of it.
      const inventory = async (all) => (await env.DB.prepare(
        "SELECT k, t, LENGTH(CAST(k AS BLOB)) + LENGTH(CAST(v AS BLOB)) + 64 AS l, CASE WHEN k = 'settings' THEN v ELSE NULL END AS v FROM entries WHERE account = ?" +
        (all ? "" : " AND k IN (SELECT value FROM json_each(?))"),
      ).bind(account, ...(all ? [] : [JSON.stringify(["settings", ...entries.map(e => e.k).filter(k => k !== "settings")])])).all()).results || [];
      if (entries.length) {
        initialStored = await inventory(false);
        current = initialStored.find(r => r.k === "settings") || null;
        const currentSettings = current ? JSON.parse(current.v) : {};
        if (hasEncryptedKeys(currentSettings)) {
          if (!v2) return reply(request, 426, { error: "Update Vera to use this account's encrypted API-key sync." });
          const submitted = entries.find(e => e.k === "settings");
          if (submitted) {
            const next = submitted.raw;
            if (API_KEYS.some(k => next[k] && !encrypted(next[k].v))) return reply(request, 409, { error: "Encrypted API keys cannot be replaced by plaintext. Enter the recovery key." });
          }
        }
        if (entries.some(e => e.k === "settings" && hasEncryptedKeys(e.raw)) && !v2)
          return reply(request, 426, { error: "Encrypted API keys require Vera sync protocol 2." });
      } else if (!v2) {
        current = (await env.DB.prepare("SELECT v FROM entries WHERE account = ? AND k = 'settings'").bind(account).all()).results?.[0] || null;
        const currentSettings = current ? JSON.parse(current.v) : {};
        if (hasEncryptedKeys(currentSettings)) return reply(request, 426, { error: "Update Vera to use this account's encrypted API-key sync." });
      }
      // The account was cleared after this device's last exchange: it sends all it has again (older clients ignore it).
      // Rows another returning device just put back don't hide that. Proved in SyncEndpointSpec.lean (wasCleared).
      let reset = false;
      if (since > 0 && now - since >= CLEARED_AFTER) {
        const oldest = (await env.DB.prepare("SELECT MIN(s) AS s FROM entries WHERE account = ?").bind(account).all()).results?.[0]?.s ?? null;
        reset = oldest === null || oldest > since;
        // What its entries were made from went with it: a row another device put back is echoed for a merge, never written
        // over as if this device had seen it. (Older clients would merge it with the copy that is gone.)
        if (reset && partial) for (const e of entries) if (e.b) e.b = 0;
      }
      // share: whether a setup is shared with this account or by it, in the same call (vera/sync/share.js, heard)
      const extra = body.share === 1 ? [env.DB.prepare("SELECT EXISTS(SELECT 1 FROM share_offers WHERE owner = ?1) AS owner, " +
        "EXISTS(SELECT 1 FROM share_links WHERE member = ?1) AS member").bind(account)] : [];
      let changed = null, sharing = null;
      let echoSettings = false, written = new Map(), behind = new Set(), refused = [];
      // What this device doesn't have yet. landed: its own writes, already in the table when this is read.
      const changedSince = (landed = []) => {
        const again = [...behind].slice(0, 60);
        const window = echoSettings || again.length
          ? "(s > ?" + (echoSettings ? " OR k = 'settings'" : "") + (again.length ? " OR k IN (" + again.map(() => "?").join(",") + ")" : "") + ")"
          : "s > ?";
        return env.DB.prepare("SELECT k,t,v FROM entries WHERE account = ? AND " + window +
          (landed.length ? " AND NOT EXISTS (SELECT 1 FROM json_each(?) w WHERE w.value ->> 0 = k AND w.value ->> 1 = t)" : ""))
          .bind(account, Math.max(0, since - 60000), ...again, ...(landed.length ? [JSON.stringify(landed)] : []));
      };
      // First everything is written and the account's size checked once, at the end of the same transaction. Only when it
      // doesn't fit is the whole account read, to say what is refused. Same answer: SyncQuotaSpec.lean, quick_refuses_nothing.
      let careful = false;
      for (let attempt = 0; entries.length; attempt++) {
        if (attempt === 8) return reply(request, 503, { error: "Too many changes at once: try again." });
        const stored = attempt === 0 ? initialStored : await inventory(careful);
        const have = new Map(stored.map(r => [r.k, r]));
        let size = stored.reduce((n, r) => n + r.l, 0);
        let rowCount = stored.length;
        let addedRows = 0;
        let writes = []; written = new Map(); echoSettings = false; behind = new Set(); refused = [];
        for (const e of entries) {
          const old = have.get(e.k);
          if (e.k === "settings") {
            const kept = old ? JSON.parse(old.v) : {};
            if (!object(kept)) return reply(request, 503, { error: "Stored settings need repair." });
            const sent = e.raw;
            if (hasEncryptedKeys(kept)) {
              if (!v2) return reply(request, 426, { error: "Update Vera to use this account's encrypted API-key sync." });
              if (API_KEYS.some(k => sent[k] && !encrypted(sent[k].v))) {
                return reply(request, 409, { error: "Encrypted API keys cannot be replaced by plaintext. Enter the recovery key." });
              }
            }
            const merged = newestEach(kept, sent, now), value = JSON.stringify(merged);
            if (bytes(value) > MAX_VALUE) return reply(request, 413, { error: "Merged settings are too big to sync." });
            const nextRowSize = bytes(e.k) + bytes(value) + ROW_OVERHEAD;
            const delta = nextRowSize - (old?.l || 0);
            size += delta;
            if (!old) { rowCount++; addedRows++; }
            const changed = !old || !same(merged, kept);
            const t = old && changed ? Math.max(e.t, old.t + 1) : old?.t || e.t;
            if (changed) {
              const statement = old
                ? env.DB.prepare("UPDATE entries SET t = ?, v = ?, s = ? WHERE account = ? AND k = 'settings' AND t = ? AND v = ?").bind(t, value, now, account, old.t, old.v)
                : env.DB.prepare(`INSERT INTO entries(account,k,t,v,s)
                    SELECT ?, 'settings', ?, ?, ?
                    WHERE NOT EXISTS (SELECT 1 FROM entries WHERE account = ? AND k = 'settings')`)
                    .bind(account, t, value, now, account);
              writes.push({ k: e.k, t, delta, added: !old, statement });
            }
            if (same(merged, sent)) written.set(e.k, t); else echoSettings = true;
          } else {
            // Skip stale/unbased mergeable keys and echo the stored row via behind so the rest of the batch still writes.
            if (old && (e.b !== undefined ? old.t > e.b : REQUIRE_BASE.test(e.k))) { behind.add(e.k); continue; }
            if (old && old.t >= e.t) continue;
            const nextRowSize = bytes(e.k) + bytes(e.v) + ROW_OVERHEAD;
            const delta = nextRowSize - (old?.l || 0);
            size += delta;
            if (!old) { rowCount++; addedRows++; }
            // Guard against a concurrent newer revision committed after the inventory read before BEFORE INSERT triggers run.
            const statement = env.DB.prepare(
              "INSERT INTO entries(account,k,t,v,s) SELECT ?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM entries WHERE account=? AND k=? AND (t>=? OR t>?)) " +
              "ON CONFLICT(account,k) DO UPDATE SET t=excluded.t,v=excluded.v,s=excluded.s WHERE excluded.t > entries.t",
            ).bind(account, e.k, e.t, e.v, now, account, e.k, e.t, e.b ?? (REQUIRE_BASE.test(e.k) ? -1 : e.t));
            writes.push({ k: e.k, t: e.t, b: e.b, delta, added: !old, statement });
          }
        }
        if (partial) {
          // What frees space first, then the urgent ones, then the smallest.
          let room = stored.reduce((n, r) => n + r.l, 0), rows = stored.length;
          const rank = w => w.delta <= 0 ? 0 : URGENT.test(w.k) ? 1 : 2;
          writes = writes.sort((a, b) => rank(a) - rank(b) || a.delta - b.delta).filter(w => {
            if (!careful) return true;
            const keep = URGENT.test(w.k) ? 0 : 1;
            if ((w.delta > 0 && room + w.delta > MAX_ACCOUNT - keep * URGENT_BYTES) || (w.added && rows >= MAX_ACCOUNT_ROWS - keep * URGENT_ROWS)) {
              refused.push(w.k);
              if (w.k === "settings") { written.delete(w.k); echoSettings = false; }
              return false;
            }
            room += w.delta;
            if (w.added) rows++;
            return true;
          });
        } else if (careful && (size > MAX_ACCOUNT || (addedRows > 0 && rowCount > MAX_ACCOUNT_ROWS))) return reply(request, 413, { error: "These profiles are too big to sync." });
        if (writes.length) {
          // What ordinary items leave free is for the urgent ones (partial, above).
          const keep = (list) => partial && !careful && list.some(w => !URGENT.test(w.k)) ? 1 : 0;
          const grown = writes.filter(w => w.delta > 0), added = writes.filter(w => w.added);
          const limit = env.DB.prepare("INSERT INTO vera_sync_limit(account, max_bytes, max_rows) VALUES(?,?,?)")
            .bind(account, MAX_ACCOUNT - keep(grown) * URGENT_BYTES, added.length ? MAX_ACCOUNT_ROWS - keep(added) * URGENT_ROWS : null);
          const settingsIndex = writes.findIndex(e => e.k === "settings");
          // Writes and answer in one call to D1. The answer leaves out what was just written; if a write lost to another
          // device after all, it is read again below. Proved in SyncEndpointSpec.lean (one_call_same_answer).
          const landed = writes.filter(e => e.k !== "settings" || written.has(e.k)).map(e => [e.k, e.t]);
          let result;
          try { result = await batchWithActivity(env.DB, [...writes.map(e => e.statement), limit, changedSince(landed), ...extra], account, now); }
          catch (error) {
            if (careful || !String(error?.message).includes("VERA_SYNC_QUOTA")) throw error;
            careful = true;
            continue;
          }
          if (settingsIndex >= 0 && Number(result[settingsIndex]?.meta?.changes) !== 1) continue;
          if (writes.every((_, index) => Number(result[index]?.meta?.changes) === 1)) changed = result[writes.length + 1].results || [];
          if (extra.length) sharing = result[writes.length + 2].results?.[0];
          for (const [index, e] of writes.entries()) {
            if (e.k !== "settings" && Number(result[index]?.meta?.changes) === 1) written.set(e.k, e.t);
            else if (e.k !== "settings" && (e.b !== undefined || REQUIRE_BASE.test(e.k))) behind.add(e.k);
          }
        }
        break;
      }
      if (!changed) {
        const result = await batchWithActivity(env.DB, [changedSince(), ...extra], account, now, true);
        changed = result[0].results || [];
        if (extra.length) sharing = result[1].results?.[0];
      }
      let out = changed.filter(r => written.get(r.k) !== r.t);
      // An app that doesn't say it can unpack gets the value itself; one that is damaged is left out.
      if (body.pack !== 1 && out.some(r => SYNC_PACK_KEYS.test(r.k) && r.v.startsWith('{"$z":'))) {
        out = (await Promise.all(out.map(async r => {
          if (!SYNC_PACK_KEYS.test(r.k) || !r.v.startsWith('{"$z":')) return r;
          try { return { ...r, v: await syncPack.text(JSON.parse(r.v)) }; } catch { return null; }
        }))).filter(Boolean);
      }
      if (!v2 && out.some(r => r.k === "settings" && hasEncryptedKeys(JSON.parse(r.v))))
        return reply(request, 426, { error: "Update Vera to use this account's encrypted API-key sync." });
      // What is shared with this account. What it sent is saved by now: when this can't be read it is left out, and the app
      // asks /share for it.
      let shared = null;
      if (sharing) {
        try {
          shared = { owner: !!sharing.owner, from: sharing.member ? await sharedWith(env, account, now, { summary: true, borrowedKeys: true }) : [] };
        } catch (error) { console.error("shared setups left out of a sync:", error?.name); }
      }
      // v is stored as JSON: it goes out as it is.
      return replyText(request, 200, `{"now":${now},"entries":[` +
        out.map(r => `{"k":${JSON.stringify(r.k)},"t":${r.t},"v":${r.v}}`).join(",") + "]" +
        (refused.length ? `,"refused":${JSON.stringify(refused)}` : "") + (reset ? ',"reset":true' : "") +
        // api 3: takes the session in the body and packed values. log: whether it keeps problem logs.
        `,"api":3,"log":${envBool(env?.ENABLE_REMOTE_LOG, false)}` +
        (shared ? `,"share":${JSON.stringify(shared)}` : "") + "}");
    } catch (error) {
      if (String(error?.message).includes("VERA_SYNC_QUOTA")) return reply(request, 413, { error: "These profiles are too big to sync." });
      if (String(error?.message).includes("no such table: vera_sync_limit")) return reply(request, 503, { error: "Sync quota migration is required." });
      if (String(error?.message).includes("VERA_SYNC_ENCRYPTION")) return reply(request, 409, { error: "Encrypted API keys cannot be replaced by plaintext." });
      return reply(request, 503, { error: "Sync storage is unavailable. Try again." });
    }
  },
};
/* VERA:END vera/sync/worker.js */
