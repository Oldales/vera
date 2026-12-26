// Vera sync hardening, based on dx.bi's GPL-3.0 tools/profile-sync/worker.js.
// Assembled into tools/profile-sync/worker.js by vera/sync-modules.mjs. Family-profile sharing is intentional.
const SHARED = new Set(__VERA_SHARED_SETTINGS__);
const KEY = /^(viewers|libraryOwners|kidsAllow|settings|parentPin|(homeLayout|hidden|cwDismissed|avatarPhoto|veraMoods|forYou|forYouSignals|statsShare|watchMarks|libraryCategories|statsHidden|progress):[\w-]{1,40})$/;
// Existing rows that refuse unbased overwrites per-key via behind (kidsAllow/hidden:* enforce via b=0).
const REQUIRE_BASE = __VERA_REQUIRE_BASE__;
const API_KEYS = __VERA_CREDENTIAL_KEYS__;
// API keys allowed in Share your setup (excludes OpenRouter, which bills its owner).
const SHARE_KEYS = __VERA_SHAREABLE_CREDENTIAL_KEYS__;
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
