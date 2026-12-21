// Vera sync hardening, based on dx.bi's GPL-3.0 tools/profile-sync/worker.js.
// Assembled into tools/profile-sync/worker.js by vera/sync-modules.mjs. Family-profile sharing is intentional.
const SHARED = new Set(__VERA_SHARED_SETTINGS__);
const KEY = /^(viewers|libraryOwners|kidsAllow|settings|parentPin|(homeLayout|hidden|cwDismissed|avatarPhoto|veraMoods|forYou|forYouSignals|statsShare|watchMarks|libraryCategories|progress):[\w-]{1,40})$/;
// Existing rows that refuse unbased overwrites per-key via behind (kidsAllow/hidden:* enforce via b=0).
const REQUIRE_BASE = __VERA_REQUIRE_BASE__;
const API_KEYS = __VERA_CREDENTIAL_KEYS__;
// API keys allowed in Share your setup (excludes OpenRouter, which bills its owner).
const SHARE_KEYS = __VERA_SHAREABLE_CREDENTIAL_KEYS__;
const MAX_BODY = 1536 * 1024, MAX_VALUE = 100 * 1024, MAX_ACCOUNT = 1024 * 1024;
const utf8 = new TextEncoder();
const bytes = value => utf8.encode(value).byteLength;
const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
const own = (v, k) => Object.prototype.hasOwnProperty.call(v, k);
const canonical = (_, v) => object(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : v;
const same = (a, b) => JSON.stringify(a, canonical) === JSON.stringify(b, canonical);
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
async function touchAccountActivity(db, account, now) {
  try {
    await db.prepare(
      "INSERT INTO account_activity(account, last_seen) VALUES (?, ?) " +
      "ON CONFLICT(account) DO UPDATE SET last_seen = excluded.last_seen " +
      "WHERE excluded.last_seen - account_activity.last_seen >= ?",
    ).bind(account, now, IDLE_SEEN_THROTTLE).run();
  } catch { /* account_activity migration may not be applied yet */ }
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

function headers(request, status = 200) {
  const origin = request.headers.get("Origin") || "";
  const allowOrigin = ALLOWED_ORIGINS.has(origin) ? origin : "https://web.stremio.com";
  return {
    "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    ...(new URL(request.url).protocol === "https:" ? { "Strict-Transport-Security": "max-age=31536000" } : {}),
    "Access-Control-Allow-Origin": allowOrigin, "Vary": "Origin",
    "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "X-Vera-Sync": "2", "Access-Control-Expose-Headers": "Retry-After, X-Vera-Sync", "Access-Control-Max-Age": "86400",
    ...(status === 429 ? { "Retry-After": "60" } : status === 503 ? { "Retry-After": "10" } : {}),
  };
}

const reply = (req, status, body) => new Response(JSON.stringify(body), { status, headers: headers(req, status) });

async function bodyOf(request, max = MAX_BODY) {
  if (Number(request.headers.get("Content-Length")) > max) return { status: 413 };
  const reader = request.body?.getReader();
  if (!reader) return { body: {} };
  const chunks = []; let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > max) { await reader.cancel(); return { status: 413 }; }
      chunks.push(value);
    }
    const raw = new Uint8Array(size); let at = 0;
    for (const chunk of chunks) { raw.set(chunk, at); at += chunk.byteLength; }
    return { body: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw) || "{}") };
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
  return { account: typeof user.parent_id === "string" && user.parent_id ? user.parent_id : user._id, email: typeof user.email === "string" ? user.email : "" };
}
