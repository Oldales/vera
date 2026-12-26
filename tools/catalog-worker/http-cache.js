// Isolate-local LRU cache, Cloudflare Edge Cache wrapper, and CORS/JSON response helpers.

import { SCHEMA_VERSION } from "../catalog-shared/taxonomy.mjs";
import { FORYOU_SEARCH_PATH, MOOD_SEARCH_PATH, clearVectorCaches } from "./vector-search.js";
import { isAudienceRestricted } from "./query-builder.js";

export const ALLOWED_ORIGINS = new Set([
  "https://web.stremio.com",
  "https://vera-web-cxg.pages.dev",
  "https://beta.vera-web-cxg.pages.dev",
]);

const EDGE_CACHE_TTL_SEC = 6 * 3600;
// The catalog updates once a day; 1 hour keeps older apps off the Worker on repeat visits without going stale.
const BROWSER_CACHE_TTL_SEC = 3600;
// "Not in the catalog": the catalog changes once a day, and apps asked about the same missing titles on every visit.
const MISSING_CACHE_TTL_SEC = 6 * 3600;
export const META_LRU_TTL_MS = 60 * 1000;
export const QUERY_LRU_TTL_MS = 5 * 60 * 1000;
const MAX_LRU_ENTRIES = 200;

// Isolate-local LRU keeps hot presets & /v1/meta fast on *.workers.dev where caches.default is a no-op.
export const isolateLru = new Map();
let cachedCatalogVersion = null;
let cachedCatalogVersionExp = 0;

export async function readCatalogVersion(env, now = Date.now()) {
  if (cachedCatalogVersion !== null && now < cachedCatalogVersionExp) return cachedCatalogVersion;
  try {
    const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'catalog_version'").first();
    const val = row && row.value ? String(row.value).trim() : "";
    cachedCatalogVersion = val;
    cachedCatalogVersionExp = now + META_LRU_TTL_MS;
    return val;
  } catch {
    return cachedCatalogVersion ?? "";
  }
}

function lruGet(key, now = Date.now()) {
  const hit = isolateLru.get(key);
  if (!hit) return null;
  if (now >= hit.expiresAt) {
    isolateLru.delete(key);
    return null;
  }
  isolateLru.delete(key);
  isolateLru.set(key, hit);
  return hit.body;
}

function lruSet(key, body, ttlMs, now = Date.now()) {
  if (isolateLru.has(key)) isolateLru.delete(key);
  isolateLru.set(key, { body, expiresAt: now + ttlMs });
  while (isolateLru.size > MAX_LRU_ENTRIES) {
    isolateLru.delete(isolateLru.keys().next().value);
  }
}

export function clearWorkerCaches() {
  isolateLru.clear();
  cachedCatalogVersion = null;
  cachedCatalogVersionExp = 0;
  clearVectorCaches();
}

export function isMoodSearch(request) {
  return new URL(request.url).pathname.replace(/\/+$/, "") === MOOD_SEARCH_PATH;
}

export function isForYouSearch(request) {
  return new URL(request.url).pathname.replace(/\/+$/, "") === FORYOU_SEARCH_PATH;
}

export function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "";
  const allowOrigin = ALLOWED_ORIGINS.has(origin) ? origin : "https://vera-web-cxg.pages.dev";
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Vary": "Origin",
    "Access-Control-Allow-Methods": (isMoodSearch(request) || isForYouSearch(request)) ? "POST, OPTIONS" : "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "X-Vera-Catalog": String(SCHEMA_VERSION),
  };
}

function isHttpsRequest(request) {
  try { return new URL(request.url).protocol === "https:"; } catch { return false; }
}

export function normalizeRateLimitIp(raw, fallback = "local") {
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
    if (octets.length !== 4 || octets.some((o) => !/^\d{1,3}$/.test(o) || Number(o) > 255)) return addr;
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
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return addr;
  const nums = groups.map((g) => parseInt(g, 16));
  if (nums[0] === 0 && nums[1] === 0 && nums[2] === 0 && nums[3] === 0 && nums[4] === 0 && nums[5] === 0xffff) {
    return `${nums[6] >> 8}.${nums[6] & 255}.${nums[7] >> 8}.${nums[7] & 255}`;
  }
  return `${nums.slice(0, 4).map((n) => n.toString(16)).join(":")}::/64`;
}

export function baseHeaders(request, status = 200, cacheable = false) {
  return {
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": cacheable
      ? `public, max-age=${BROWSER_CACHE_TTL_SEC}, s-maxage=${EDGE_CACHE_TTL_SEC}`
      : "no-store",
    ...(isHttpsRequest(request) ? { "Strict-Transport-Security": "max-age=31536000" } : {}),
    ...(status === 429 ? { "Retry-After": "60" } : status === 503 ? { "Retry-After": "10" } : {}),
  };
}

export function jsonResponse(request, status, payload, { cacheable = false } = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...baseHeaders(request, status, cacheable),
      ...corsHeaders(request),
    },
  });
}

export function jsonRawWithCors(request, status, rawJson, cacheable = true) {
  return new Response(rawJson, {
    status,
    headers: {
      ...baseHeaders(request, status, cacheable),
      ...corsHeaders(request),
    },
  });
}

const QUERY_CACHE_PARAMS = new Set([
  "include", "genres", "anyGenres", "excludeGenres", "excludeTvGenres",
  "subgenres", "allSubgenres", "excludeSubgenres",
  "keywords", "excludeKeywords", "tags", "excludeTags",
  "person", "company", "network", "studio",
  "media", "q", "maxAge", "kidsSafe", "includeAdult",
  "isAnime", "hasImdb", "languages", "decades",
  "yearMin", "yearMax", "releasedAfter", "releasedBefore", "digitalOnly",
  "minScore", "minConf", "maxPop", "runtimeMin", "runtimeMax", "maxTotalRuntime",
  "status", "awards", "sourceMaterial", "gems", "sort", "dir", "allowLowConf",
  "page", "limit",
]);
const TITLES_CACHE_PARAMS = new Set(["ids", "include"]);
const TITLE_CACHE_PARAMS = new Set(["episodes"]);
const NEIGHBORS_CACHE_PARAMS = new Set(["semantic", "kidsSafe", "maxAge", "includeAdult", "media", "limit"]);
const FRANCHISE_CACHE_PARAMS = new Set(["kidsSafe", "maxAge", "includeAdult"]);
const PERSON_CACHE_PARAMS = new Set(["limit", "page", "kidsSafe", "maxAge", "includeAdult"]);
const EMPTY_CACHE_PARAMS = new Set();

function allowedParamsForPath(path) {
  if (path === "/v1/meta") return EMPTY_CACHE_PARAMS;
  if (path === "/v1/query" || path === "/v1/vibe") return QUERY_CACHE_PARAMS;
  if (path === "/v1/titles") return TITLES_CACHE_PARAMS;
  if (/^\/v1\/title\/[^/]+$/.test(path)) return TITLE_CACHE_PARAMS;
  if (/^\/v1\/neighbors\/[^/]+$/.test(path)) return NEIGHBORS_CACHE_PARAMS;
  if (/^\/v1\/franchise\/[^/]+$/.test(path)) return FRANCHISE_CACHE_PARAMS;
  if (/^\/v1\/person\/[^/]+$/.test(path)) return PERSON_CACHE_PARAMS;
  return EMPTY_CACHE_PARAMS;
}

export function canonicalUrl(urlObj) {
  const path = urlObj.pathname.replace(/\/+$/, "") || "/";
  const allowed = allowedParamsForPath(path);
  const u = new URL(urlObj.origin + path);
  // Keep only the first occurrence per allowed key to match URLSearchParams.get() semantics.
  const firstByKey = new Map();
  for (const [k, v] of urlObj.searchParams.entries()) {
    if (k !== "__v" && allowed.has(k) && !firstByKey.has(k)) firstByKey.set(k, v);
  }
  const entries = [...firstByKey.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [k, v] of entries) u.searchParams.set(k, v);
  return u.toString();
}

function edgeCacheAvailable() {
  return typeof caches !== "undefined" && caches && caches.default && typeof caches.default.match === "function";
}

export async function cachedJson(request, urlObj, ctx, ttlMs, producer, cacheSalt = "") {
  if (isAudienceRestricted(urlObj.searchParams)) {
    const fresh = await producer();
    if (!fresh || fresh.status !== 200) {
      return jsonResponse(request, (fresh && fresh.status) || 500, (fresh && fresh.body) || { error: "Internal error" });
    }
    return jsonResponse(request, 200, fresh.body);
  }
  const baseKey = canonicalUrl(urlObj);
  const key = cacheSalt ? `${baseKey}${baseKey.includes("?") ? "&" : "?"}__v=${encodeURIComponent(cacheSalt)}` : baseKey;

  const localHit = lruGet(key);
  if (localHit !== null) {
    return jsonRawWithCors(request, 200, localHit, true);
  }

  // Edge Cache entries omit CORS / Vary: Origin headers to prevent cross-origin cache poisoning.
  const cacheReq = new Request(key, { method: "GET" });
  if (edgeCacheAvailable()) {
    try {
      const edgeHit = await caches.default.match(cacheReq);
      if (edgeHit) {
        const text = await edgeHit.text();
        lruSet(key, text, ttlMs);
        return jsonRawWithCors(request, 200, text, true);
      }
    } catch { /* edge cache unavailable */ }
  }

  const result = await producer();
  if (result && result.status === 404) {
    const missing = jsonResponse(request, 404, result.body);
    missing.headers.set("Cache-Control", `public, max-age=${MISSING_CACHE_TTL_SEC}`);
    return missing;
  }
  if (!result || result.status !== 200) {
    return jsonResponse(request, (result && result.status) || 500, (result && result.body) || { error: "Internal error" });
  }

  if (result.noStore) return jsonResponse(request, 200, result.body);

  const rawJson = JSON.stringify(result.body);
  lruSet(key, rawJson, ttlMs);

  if (edgeCacheAvailable()) {
    const cacheRes = new Response(rawJson, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": `public, max-age=${BROWSER_CACHE_TTL_SEC}, s-maxage=${EDGE_CACHE_TTL_SEC}`,
      },
    });
    const putP = caches.default.put(cacheReq, cacheRes).catch(() => {});
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(putP);
  }

  return jsonRawWithCors(request, 200, rawJson, true);
}
