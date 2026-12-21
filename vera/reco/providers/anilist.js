// Vera: single-owner AniList GraphQL adapter with shared rate budget (20/min) and 429 cooldown.
// Shared across vera/reco/tags.js, vera/reco/moods/sources.js, and vera/reco/more-like.js (closing more-like's cooldown bypass).
import { resolveHost } from "../host.js";

export function createAnilistClient(deps = {}) {
  const host = resolveHost(deps.host);
  const endpoint = String(deps.endpoint || "https://graphql.anilist.co");
  const maxPerMin = Math.max(1, Number(deps.maxPerMin) || 20);
  const getFetch = () => (typeof deps.fetch === "function" ? deps.fetch : (host.hasFetch() ? (u, i) => host.fetch(u, i) : null));

  const makeSignal = (ms) => {
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
    if (typeof AbortController !== "undefined") {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), ms);
      if (t && typeof t.unref === "function") t.unref();
      return ac.signal;
    }
    return undefined;
  };

  const client = {
    MAX_PER_MIN: maxPerMin,
    cooldownUntil: 0,
    reqTimes: [],

    canRequest(now = Date.now()) {
      if (now < this.cooldownUntil) return false;
      this.reqTimes = this.reqTimes.filter((t) => now - t < 60000);
      return this.reqTimes.length < this.MAX_PER_MIN;
    },

    noteRequest(now = Date.now()) {
      this.reqTimes = this.reqTimes.filter((t) => now - t < 60000);
      this.reqTimes.push(now);
    },

    tripCooldown(ms = 60000, now = Date.now()) {
      this.cooldownUntil = Math.max(this.cooldownUntil, now + Math.max(5000, Number(ms) || 60000));
    },

    resetCooldown() {
      this.cooldownUntil = 0;
      this.reqTimes = [];
    },

    async query(graphqlQuery, variables = {}, { timeoutMs = 3500, signal = null, respectBudget = true, respectCooldown = true } = {}) {
      const fn = getFetch();
      if (!fn) return { ok: false, status: 0, data: null, unavailable: true };
      const now = Date.now();
      if (respectCooldown && now < this.cooldownUntil) {
        return { ok: false, status: 429, data: null, rateLimited: true, skipped: true };
      }
      if (respectBudget) {
        if (!this.canRequest(now)) {
          return { ok: false, status: 429, data: null, rateLimited: true, skipped: true };
        }
        this.noteRequest(now);
      }
      let res;
      try {
        res = await fn(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ query: graphqlQuery, variables }),
          signal: signal || makeSignal(timeoutMs),
        });
      } catch (_) {
        return { ok: false, status: 0, data: null, networkError: true };
      }
      if (!res) return { ok: false, status: 0, data: null };
      if (res.status === 429) {
        this.tripCooldown(60000);
        return { ok: false, status: 429, data: null, rateLimited: true };
      }
      if (res.status === 404) return { ok: false, status: 404, data: null, notFound: true };
      if (!res.ok) return { ok: false, status: res.status || 0, data: null };
      const json = await res.json().catch(() => null);
      if (!json || typeof json !== "object") return { ok: false, status: res.status || 0, data: null };
      return { ok: true, status: res.status, data: json.data || null, json };
    },
  };

  return client;
}
