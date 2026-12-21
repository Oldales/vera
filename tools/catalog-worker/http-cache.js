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
const BROWSER_CACHE_TTL_SEC = 300;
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

export function baseHeaders(request, status = 200, cacheable = false) {
  return {
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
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

export function canonicalUrl(urlObj) {
  const u = new URL(urlObj.origin + urlObj.pathname);
  const entries = [...urlObj.searchParams.entries()].sort(([a, av], [b, bv]) =>
    a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0
  );
  for (const [k, v] of entries) if (k !== "__v") u.searchParams.append(k, v);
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
