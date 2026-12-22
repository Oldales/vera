// Vera Pre-Pooled Multi-DB Catalog Worker (`vera-catalog`)
// Thin Cloudflare Worker entrypoint over D1 (`env.DB`) + R2 (`env.BLOBS`) + optional Vectorize.

import { EMBED_MODEL, TEMPLATE_VERSION } from "../catalog-shared/vector.mjs";
import { handleForYouSearch, handleMoodSearch, semanticSlot } from "./vector-search.js";
import {
  META_LRU_TTL_MS,
  QUERY_LRU_TTL_MS,
  cachedJson,
  clearWorkerCaches,
  corsHeaders,
  isForYouSearch,
  isMoodSearch,
  jsonResponse,
  normalizeRateLimitIp,
  readCatalogVersion,
} from "./http-cache.js";
import {
  SELECT_COLS,
  buildCatalogPredicates,
  buildCatalogQuery,
  formatTitleRow,
  invalidAudienceParam,
  isAudienceRestricted,
  parseBoolParam,
  safeDecodeParam,
  sanitizeFtsQuery,
} from "./query-builder.js";
import {
  handleHealth,
  handleMeta,
  handleNeighbors,
  handlePerson,
  handleQuery,
  handleTitle,
  handleTitlesBatch,
  handleVibe,
} from "./handlers/routes.js";
import { handleFranchise } from "./handlers/franchise.js";

export {
  clearWorkerCaches,
  sanitizeFtsQuery,
  buildCatalogPredicates,
  buildCatalogQuery,
  invalidAudienceParam,
  isAudienceRestricted,
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const isLocalHost = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]" || url.hostname === "::1";
    if (url.protocol !== "https:" && !isLocalHost) {
      return jsonResponse(request, 426, { error: "HTTPS required" });
    }
    const origin = request.headers.get("Origin");
    if (env?.BETA_ONLY === "1" && origin && origin !== "https://beta.vera-web-cxg.pages.dev") {
      return new Response(null, { status: 403, headers: { "Cache-Control": "no-store", Vary: "Origin" } });
    }
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }
    const moodSearch = isMoodSearch(request);
    const forYouSearch = isForYouSearch(request);
    if (request.method !== ((moodSearch || forYouSearch) ? "POST" : "GET")) {
      return jsonResponse(request, 405, { error: "Method not allowed" });
    }

    if (env && env.IP_LIMIT && typeof env.IP_LIMIT.limit === "function") {
      const ip = normalizeRateLimitIp(request.headers.get("CF-Connecting-IP"), "local");
      try {
        const lim = await env.IP_LIMIT.limit({ key: ip });
        if (!lim || !lim.success) return jsonResponse(request, 429, { error: "Rate limit exceeded" });
      } catch {
        return jsonResponse(request, 503, { error: "Rate limiter unavailable" });
      }
    }

    if (invalidAudienceParam(url.searchParams)) {
      return jsonResponse(request, 400, { error: "maxAge must be an integer from 0 to 21" });
    }

    if (!env || !env.DB) {
      return jsonResponse(request, 503, { error: "Catalog database unavailable" });
    }

    const path = url.pathname.replace(/\/+$/, "") || "/";

    try {
      if (moodSearch) {
        const r = await handleMoodSearch(request, env, { buildCatalogPredicates, formatTitleRow, selectCols: SELECT_COLS });
        return jsonResponse(request, r.status, r.body);
      }
      if (forYouSearch) {
        const r = await handleForYouSearch(request, env, { buildCatalogPredicates, formatTitleRow, selectCols: SELECT_COLS });
        return jsonResponse(request, r.status, r.body);
      }
      if (path === "/v1/health") {
        const r = await handleHealth(env);
        return jsonResponse(request, r.status, r.body);
      }
      if (path === "/v1/meta") {
        return await cachedJson(request, url, ctx, META_LRU_TTL_MS, () => handleMeta(env));
      }
      if (path === "/v1/query") {
        return await cachedJson(request, url, ctx, QUERY_LRU_TTL_MS, () => handleQuery(env, url.searchParams));
      }
      if (path === "/v1/titles") {
        return await cachedJson(request, url, ctx, QUERY_LRU_TTL_MS, () => handleTitlesBatch(env, url.searchParams));
      }
      if (path === "/v1/vibe") {
        return await cachedJson(request, url, ctx, QUERY_LRU_TTL_MS, () => handleVibe(env, url.searchParams, Date.now(), request));
      }

      const titleMatch = /^\/v1\/title\/([^/]+)$/.exec(path);
      if (titleMatch) {
        const id = safeDecodeParam(titleMatch[1]);
        if (!id) return jsonResponse(request, 400, { error: "Invalid title ID" });
        return await cachedJson(request, url, ctx, QUERY_LRU_TTL_MS, () => handleTitle(env, id, url.searchParams));
      }

      const neighborMatch = /^\/v1\/neighbors\/([^/]+)$/.exec(path);
      if (neighborMatch) {
        const id = safeDecodeParam(neighborMatch[1]);
        if (!id) return jsonResponse(request, 400, { error: "Invalid title ID" });
        let cacheSalt = "";
        if (parseBoolParam(url.searchParams.get("semantic"))) {
          try {
            const slot = await semanticSlot(env);
            cacheSalt = slot ? `s:${EMBED_MODEL}:${TEMPLATE_VERSION}:${slot.slot}:${slot.generation}` : "s:off";
          } catch {
            const fresh = await handleNeighbors(env, id, url.searchParams);
            return jsonResponse(request, (fresh && fresh.status) || 500, (fresh && fresh.body) || { error: "Internal error" });
          }
        }
        return await cachedJson(request, url, ctx, QUERY_LRU_TTL_MS, () => handleNeighbors(env, id, url.searchParams), cacheSalt);
      }

      const franchiseMatch = /^\/v1\/franchise\/([^/]+)$/.exec(path);
      if (franchiseMatch) {
        const cid = safeDecodeParam(franchiseMatch[1]);
        if (!cid) return jsonResponse(request, 400, { error: "Invalid collection ID" });
        const ver = await readCatalogVersion(env);
        const cacheSalt = ver ? `f:${ver}` : "";
        return await cachedJson(request, url, ctx, QUERY_LRU_TTL_MS, () => handleFranchise(env, cid, url.searchParams), cacheSalt);
      }

      const personMatch = /^\/v1\/person\/([^/]+)$/.exec(path);
      if (personMatch) {
        const pid = safeDecodeParam(personMatch[1]);
        if (!pid) return jsonResponse(request, 400, { error: "Invalid person ID" });
        return await cachedJson(request, url, ctx, QUERY_LRU_TTL_MS, () => handlePerson(env, pid, url.searchParams));
      }

      return jsonResponse(request, 404, { error: "Not found" });
    } catch {
      return jsonResponse(request, 500, { error: "Catalog query failed" });
    }
  },
};
