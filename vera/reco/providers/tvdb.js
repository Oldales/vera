// Vera: single-owner TheTVDB v4 adapter (JWT login coalescing, 20h cache, native veraFetch fallback, and 401 invalidation).
// Shared across vera/reco/tags.js and vera/reco/more-like.js (eliminating cross-module access to private _tvdbJwt).
import { resolveHost } from "../host.js";

export function createTvdbClient(deps = {}) {
  const host = resolveHost(deps.host);
  const base = String(deps.base || "https://api4.thetvdb.com/v4").replace(/\/+$/, "");
  const artworkBase = String(deps.artworkBase || "https://artworks.thetvdb.com").replace(/\/+$/, "");
  const getKey = () => (typeof deps.apiKey === "function" ? deps.apiKey() : host.apiKey("tvdbKey"));
  const getFetch = () => (typeof deps.fetch === "function" ? deps.fetch : (host.hasFetch() ? (u, i) => host.fetch(u, i) : null));

  const makeTimeout = (ms) => {
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
    if (typeof AbortController !== "undefined") {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), ms);
      if (t && typeof t.unref === "function") t.unref();
      return ac.signal;
    }
    return undefined;
  };

  // Sent by the native app where available (window.__dxbiTv.veraFetch) to skip uncacheable CORS preflights;
  // falls back to standard fetch elsewhere.
  const defaultFetch = async (url, init = {}, ms = 4000) => {
    if (typeof host.tvFetch === "function") {
      const res = await host.tvFetch(url, init, ms);
      if (res) {
        if (!res.status) throw new Error("TheTVDB didn't answer");
        const body = String(res.body || "");
        return { ok: res.status >= 200 && res.status < 300, status: res.status, json: async () => JSON.parse(body) };
      }
    }
    const fn = getFetch();
    if (!fn) throw new Error("fetch unavailable");
    return fn(url, { ...init, signal: init.signal });
  };

  return {
    BASE: base,
    _jwt: null,
    _login: null,

    key: getKey,

    invalidateJwt() {
      this._jwt = null;
    },

    fetch: defaultFetch,

    async jwt(timeout = makeTimeout) {
      const key = this.key();
      if (!key || (this.fetch === defaultFetch && !getFetch())) return null;
      const cached = this._jwt && this._jwt.key === key && Date.now() < this._jwt.exp ? this._jwt.token : null;
      if (cached) return { token: cached };
      if (!this._login || this._login.key !== key) {
        const login = { key };
        login.promise = (async () => {
          const lr = await this.fetch(`${base}/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({ apikey: key }),
            signal: timeout(4000),
          }, 4000);
          if (lr && lr.status === 429) return { rateLimited: true };
          if (lr && (lr.status === 401 || lr.status === 403)) return { refused: true };
          const lj = lr && lr.ok ? await lr.json().catch(() => null) : null;
          const token = lj && lj.data && typeof lj.data.token === "string" ? lj.data.token : null;
          if (token) this._jwt = { key, token, exp: Date.now() + 20 * 3600 * 1000 };
          return { token };
        })();
        login.promise.catch(() => {}).finally(() => { if (this._login === login) this._login = null; });
        this._login = login;
      }
      return this._login.promise;
    },

    async getJson(path, { token, timeoutMs = 3500, signal = null } = {}) {
      const hdrs = { Authorization: `Bearer ${token}`, Accept: "application/json" };
      const cleanPath = String(path || "").replace(/^\/+/, "");
      const r = await this.fetch(`${base}/${cleanPath}`, { headers: hdrs, signal: signal || makeTimeout(timeoutMs) }, timeoutMs).catch(() => null);
      if (!r) return { ok: false, status: 0, data: null, failed: true };
      if (r.status === 429) return { ok: false, status: 429, data: null, rateLimited: true };
      if (r.status === 401) {
        this.invalidateJwt();
        return { ok: false, status: 401, data: null, failed: true };
      }
      if (r.status === 404) return { ok: true, status: 404, data: null, notFound: true };
      if (!r.ok) return { ok: false, status: r.status || 0, data: null, failed: true };
      const j = await r.json().catch(() => null);
      if (!j) return { ok: false, status: r.status || 0, data: null, failed: true };
      return { ok: true, status: r.status, data: j.data || null, raw: j };
    },

    posterUrl(raw) {
      const s = String(raw || "").trim();
      if (!s) return null;
      if (s.startsWith("https://")) return s;
      if (s.startsWith("/")) return artworkBase + s;
      return null;
    },

    imdbOf(d) {
      const ids = Array.isArray(d && d.remoteIds) ? d.remoteIds : [];
      const preferred = ids.find((r) => r && (r.type === 2 || /^imdb$/i.test(String(r.sourceName || ""))) && /^tt\d+$/.test(String(r.id || "")));
      if (preferred) return String(preferred.id);
      const any = ids.find((r) => r && /^tt\d+$/.test(String(r.id || "")));
      return any ? String(any.id) : null;
    },
  };
}
