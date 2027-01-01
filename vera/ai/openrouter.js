// Vera: the OpenRouter client adapter (the transport half of the old vera/ai.js).
// Owns the account's key and model, the per-lane request scheduler (interactive work jumps the queue), the 401/402
// breakers and 429 cooldowns, the per-model vision breaker, the bounded localStorage JSON stores, Settings status
// lines, the Decisions model catalog, and the two calls every AI feature makes: decide() (POST /api/alpha/decisions)
// and chat() (POST /api/v1/chat/completions, text or vision). Feature code (vera/ai/for-you.js, more-like.js,
// billboard.js, moods.js and vera/picker/stream-check.js) reaches OpenRouter only through this object.
//
// deps (each optional; the plugin passes none and gets the page's own):
//   fetch(url, init)            the HTTP transport (default: global fetch)
//   nativeFetch(url, init, ms)  the app's own request (default: window.__dxbiTv.veraFetch, REV 118)
//   getSettings() / settings    Vera's settings (veraOpenRouterKey, veraAiModel, veraAiPosterCheck, veraAiBillboard)
//   storage                     a localStorage-like store (default: localStorage)
//   clock: { now() }            time source for breakers, cooldowns, catalogs and deadlines (default: Date.now)
//   refreshSettings()           re-registers the Settings panel after a status change (default: the plugin's API)
import { aiFiniteNum, aiCleanText, aiSafeText } from "./scoring.js";

export function createOpenRouterClient(deps = {}) {
  const getSettings = typeof deps.getSettings === "function"
    ? deps.getSettings
    : deps.settings !== undefined
      ? () => deps.settings
      : () => (typeof settings !== "undefined" && settings ? settings : null);
  const storage = () => (deps.storage !== undefined ? deps.storage : typeof localStorage !== "undefined" ? localStorage : null);
  const clockNow = deps.clock && typeof deps.clock.now === "function" ? () => deps.clock.now() : () => Date.now();
  const hasFetch = () => typeof deps.fetch === "function" || typeof fetch === "function";
  const doFetch = (url, init) => (typeof deps.fetch === "function" ? deps.fetch(url, init) : fetch(url, init));
  const nativeFetch = () => {
    if (deps.nativeFetch !== undefined) return typeof deps.nativeFetch === "function" ? deps.nativeFetch : null;
    const tv = typeof window !== "undefined" ? window.__dxbiTv : null;
    return tv && typeof tv.veraFetch === "function" ? (url, init, ms) => tv.veraFetch(url, init, ms) : null;
  };
  const refreshSettings = typeof deps.refreshSettings === "function" ? deps.refreshSettings : () => {
    if (typeof API === "undefined" || !API || typeof API.registerSettings !== "function" || typeof SCHEMA === "undefined") return;
    const info = typeof window !== "undefined" && window.__dxbiTv && window.__dxbiTv.deviceInfo ? window.__dxbiTv.deviceInfo() : null;
    const isPhone = !!(info && info.phone);
    const sdk = Number((/\(SDK\s+(\d+)\)/.exec(String(info && info.android || "")) || [])[1]) || 0;
    const items = SCHEMA.filter((o) => ((typeof IN_TV !== "undefined" && IN_TV) || !o.tvOnly) && (!o.phoneOnly || isPhone) && (!o.beforeApi31 || (!isPhone && sdk > 0 && sdk < 31))).map((o) => ({ ...o }));
    if (typeof PLUGIN_KEY !== "undefined" && typeof window !== "undefined" && window.StremioEnhancedAPI && typeof window.StremioEnhancedAPI.clearRegisteredSettings === "function") {
      Promise.resolve(window.StremioEnhancedAPI.clearRegisteredSettings(PLUGIN_KEY)).catch(() => {})
        .finally(() => Promise.resolve(API.registerSettings(items)).catch(() => {}));
    } else {
      Promise.resolve(API.registerSettings(items)).catch(() => {});
    }
  };

  return {
    DEFAULT_MODEL: "typesafe/jev-1.14",
    FREE_FALLBACK_MODEL: "perplexity/pplx-decider-flash-v1.3:free",
    DECISION_MODEL_RE: /(?:^|\/)(?:pplx-decider|jev-)/i,
    DECISION_VISION_RE: /(?:^|\/)(?:pplx-decider|jev-)/i,
    DECISION_BATCH_MAX: 150,
    DECISION_LIST_MAX: 300,
    DECISION_FRESH_MAX: 60,
    DECISION_FREE_LIST_MAX: 120,
    DECISION_FREE_FRESH_MAX: 30,
    RATE_LIMIT_TTL: 60e3,
    BREAKER_TTL: 6 * 3600e3,
    CATALOG_TTL: 86400000,
    decisionModelsReq: null,
    breakers: new Map(),
    cooldowns: new Map(),
    lastRuns: [],
    statusRefreshTimer: null,
    statusRefreshPending: false,
    statusRefreshAt: 0,
    lanes: {
      decisions: { max: 4, active: 0, q: [] },
      decisionsFree: { max: 1, active: 0, q: [] },
      vision: { max: 2, active: 0, q: [] },
    },

    key() {
      return String((getSettings() || {}).veraOpenRouterKey || "").trim();
    },
    enabled() {
      return !!this.key() && this.hasFetch();
    },
    hasFetch() {
      return hasFetch();
    },
    model() {
      return String((getSettings() || {}).veraAiModel || "").trim() || this.DEFAULT_MODEL;
    },
    posterCheckEnabled() {
      return this.enabled() && (getSettings() || {}).veraAiPosterCheck !== false;
    },
    billboardAiEnabled() {
      return this.enabled() && (getSettings() || {}).veraAiBillboard !== false;
    },
    tasteMatchOff() {
      return (getSettings() || {}).veraVectorForYou === false;
    },
    rerankEnabled() {
      return this.enabled() && (getSettings() || {}).veraAiRerank !== false;
    },
    hashKey(k = this.key()) {
      const s = String(k || "");
      let h = 0;
      for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
      return h.toString(36);
    },
    cacheTag() {
      const k = this.key();
      return k ? `ai:${this.hashKey(k)}:${this.model()}` : "";
    },
    headers(key = this.key()) {
      return {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${key}`,
        "HTTP-Referer": "https://github.com/Oldales/vera",
        "X-Title": "Vera",
      };
    },
    finiteNum(v) {
      return aiFiniteNum(v);
    },
    cleanText(s) {
      return aiCleanText(s);
    },
    safeText(s) {
      return aiSafeText(s);
    },

    // Bounded localStorage JSON store helper ({ v, items: { [key]: { at, ... } } }) with TTL & LRU eviction
    readStore(storageKey, version = 1) {
      try {
        const d = JSON.parse(storage().getItem(storageKey) || "null");
        if (d && d.v === version && d.items && typeof d.items === "object" && !Array.isArray(d.items)) return d;
      } catch (_) { /* ignore corrupt or unavailable storage */ }
      return { v: version, items: {} };
    },
    writeStore(storageKey, storeObj, maxEntries = 500, ttlMs = 0) {
      if (!storeObj || !storeObj.items) return;
      const now = clockNow();
      if (ttlMs > 0) {
        for (const [k, v] of Object.entries(storeObj.items)) {
          if (!v || now - Number(v.at || 0) > ttlMs) delete storeObj.items[k];
        }
      }
      const keys = Object.keys(storeObj.items);
      if (maxEntries > 0 && keys.length > maxEntries) {
        keys.sort((a, b) => (Number(storeObj.items[a] && storeObj.items[a].at) || 0) - (Number(storeObj.items[b] && storeObj.items[b].at) || 0))
          .slice(0, keys.length - maxEntries)
          .forEach((k) => delete storeObj.items[k]);
      }
      try { storage().setItem(storageKey, JSON.stringify(storeObj)); } catch (_) { /* storage full */ }
    },

    // Per-lane concurrency scheduler (interactive requests jump ahead of background work;
    // queued items respect their deadline so saturated lanes never stall interactive UI). A task whose deadline
    // passes while it waits for a slot resolves { ok: false, reason: "timeout", queued: true }: nothing was sent.
    schedule(laneName, fn, priority = false, deadline = 0, onTimeout = null) {
      const lane = this.lanes[laneName];
      if (!lane) return Promise.resolve().then(fn);
      return new Promise((resolve, reject) => {
        let settled = false;
        let timer = null;
        const entry = {
          run: () => {
            if (settled) return;
            settled = true;
            if (timer) { clearTimeout(timer); timer = null; }
            lane.active++;
            Promise.resolve().then(fn).then(resolve, reject).finally(() => {
              lane.active--;
              while (lane.q.length && lane.active < lane.max) {
                lane.q.shift().run();
              }
            });
          },
        };
        if (lane.active < lane.max) {
          entry.run();
          return;
        }
        if (deadline && typeof setTimeout === "function") {
          const waitMs = deadline - clockNow() - 800;
          if (waitMs <= 0) {
            settled = true;
            resolve(typeof onTimeout === "function" ? onTimeout() : { ok: false, reason: "timeout", queued: true });
            return;
          }
          timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            timer = null;
            const idx = lane.q.indexOf(entry);
            if (idx >= 0) lane.q.splice(idx, 1);
            resolve(typeof onTimeout === "function" ? onTimeout() : { ok: false, reason: "timeout", queued: true });
          }, waitMs);
        }
        if (priority) lane.q.unshift(entry);
        else lane.q.push(entry);
      });
    },

    // Per-lane 401/402 circuit breaker + per-model vision-unsupported breaker (6h pause, auto-reset when key/model changes)
    breakerKey(laneName, key = this.key()) {
      return `${laneName}:${this.hashKey(key)}`;
    },
    breakerFor(laneName, key = this.key()) {
      const k = this.breakerKey(laneName, key);
      const b = this.breakers.get(k);
      if (!b) return null;
      if (clockNow() - b.at > this.BREAKER_TTL) {
        this.breakers.delete(k);
        return null;
      }
      return b;
    },
    tripBreaker(laneName, status, key = this.key()) {
      if (status !== 401 && status !== 402) return;
      const reason = status === 402 ? "no credits" : "invalid key";
      this.breakers.set(this.breakerKey(laneName, key), { at: clockNow(), status, reason });
    },
    // Soft 60 s per-lane cooldown on HTTP 429 (separate from 6 h 401/402 breakers & visionPaused)
    cooldownFor(laneName, key = this.key()) {
      const k = this.breakerKey(laneName, key);
      const c = this.cooldowns.get(k);
      if (!c) return null;
      if (clockNow() - c.at > this.RATE_LIMIT_TTL) {
        this.cooldowns.delete(k);
        return null;
      }
      return c;
    },
    tripCooldown(laneName, status, key = this.key()) {
      if (status !== 429) return;
      this.cooldowns.set(this.breakerKey(laneName, key), { at: clockNow(), status: 429, reason: "rate limited" });
    },
    visionBreakerKey(model = this.model(), key = this.key()) {
      return `visionModel:${model}:${this.hashKey(key)}`;
    },
    tripVisionModelBreaker(model, status, key = this.key()) {
      if (status !== 400 && status !== 404) return;
      this.breakers.set(this.visionBreakerKey(model, key), { at: clockNow(), status, reason: "model lacks vision" });
    },
    visionBreaker(key = this.key(), model = this.model()) {
      const visLane = /:free$/i.test(model) ? "decisionsFree" : "vision";
      const laneBr = this.breakerFor(visLane, key);
      if (laneBr) return laneBr;
      const mk = this.visionBreakerKey(model, key);
      const mb = this.breakers.get(mk);
      if (!mb) return null;
      if (clockNow() - mb.at > this.BREAKER_TTL) {
        this.breakers.delete(mk);
        return null;
      }
      return mb;
    },
    visionPaused(key = this.key(), model = this.model()) {
      return !!this.visionBreaker(key, model);
    },

    // Secret-free diagnostics ring buffer + live Settings status refresh (leading + trailing 500 ms debounce)
    debug() {
      return this.lastRuns.slice();
    },
    refreshRegisteredSettings() {
      refreshSettings();
    },
    scheduleSettingsRefresh(immediate = false) {
      const now = clockNow();
      if (immediate || now - this.statusRefreshAt >= 500 || typeof setTimeout !== "function") {
        this.statusRefreshAt = now;
        this.statusRefreshPending = false;
        if (this.statusRefreshTimer) { clearTimeout(this.statusRefreshTimer); this.statusRefreshTimer = null; }
        this.refreshRegisteredSettings();
        return;
      }
      this.statusRefreshPending = true;
      if (!this.statusRefreshTimer) {
        this.statusRefreshTimer = setTimeout(() => {
          this.statusRefreshTimer = null;
          if (this.statusRefreshPending) {
            this.statusRefreshPending = false;
            this.statusRefreshAt = clockNow();
            this.refreshRegisteredSettings();
          }
        }, 500);
      }
    },
    saveStatus(info, slot = "forYou") {
      const entry = { at: clockNow(), slot, ...info };
      this.lastRuns.push(entry);
      if (this.lastRuns.length > 15) this.lastRuns.shift();
      try {
        const prev = JSON.parse(storage().getItem("vera.aiStatus") || "null");
        const base = prev && typeof prev === "object" ? prev : {};
        const slots = base.slots && typeof base.slots === "object" ? { ...base.slots } : {};
        if (slot === "forYou") {
          const next = { ...info, at: entry.at, slots };
          storage().setItem("vera.aiStatus", JSON.stringify(next));
        } else {
          slots[slot] = { at: entry.at, ...info };
          storage().setItem("vera.aiStatus", JSON.stringify({ ...base, slots }));
        }
      } catch (_) { /* full */ }
      this.scheduleSettingsRefresh(slot === "forYou");
    },
    statusLine() {
      const parts = [];
      let s = null;
      try { s = JSON.parse(storage().getItem("vera.aiStatus") || "null"); } catch (_) { s = null; }
      if (s && s.model) {
        const model = this.safeText(s.model);
        if (model) {
          const sec = Number.isFinite(s.ms) ? ` in ${(s.ms / 1000).toFixed(1)} s` : "";
          const tagged = s.tagged ? `, ${Number(s.tagged) || 0} tagged` : "";
          if (s.ok) parts.push(`Last run: ${model} · scored ${Number(s.scored) || 0}/${Number(s.pool) || 0} titles${tagged}${sec}.`);
          else {
            const partial = s.scored ? ` (${Number(s.scored) || 0}/${Number(s.pool) || 0} scored)` : "";
            parts.push(`Last run: ${model} failed (${this.safeText(s.reason) || "error"})${partial}.`);
          }
        }
      }
      if (this.posterCheckEnabled()) {
        const visBreaker = this.visionBreaker();
        if (visBreaker) {
          parts.push(`Poster check paused (${this.safeText(visBreaker.reason)}).`);
        }
      }
      return parts.length ? " " + parts.join(" ") : "";
    },

    // OpenRouter Decisions model catalog (24h localStorage cache, tracks both text and image-capable decision models)
    async decisionCatalog() {
      const now = clockNow();
      let cached = null;
      try { cached = JSON.parse(storage().getItem("vera.orDecisionModels") || "null"); } catch (_) { cached = null; }
      if (cached && Array.isArray(cached.ids) && Array.isArray(cached.visionIds) && now - Number(cached.at || 0) < this.CATALOG_TTL) {
        return { ids: cached.ids, visionIds: cached.visionIds };
      }
      if (!hasFetch()) return null;
      if (!this.decisionModelsReq) {
        const init = { method: "GET" };
        if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") init.signal = AbortSignal.timeout(2500);
        this.decisionModelsReq = doFetch("https://openrouter.ai/api/v1/models?output_modalities=decisions", init)
          .then((r) => (r && r.ok ? r.json() : null))
          .then((j) => {
            if (!Array.isArray(j && j.data)) return null;
            const ids = j.data.map((m) => m && m.id).filter((id) => typeof id === "string");
            const visionIds = j.data
              .filter((m) => m && typeof m.id === "string" && Array.isArray(m.architecture && m.architecture.input_modalities) && m.architecture.input_modalities.includes("image"))
              .map((m) => m.id);
            try { storage().setItem("vera.orDecisionModels", JSON.stringify({ at: clockNow(), ids, visionIds })); } catch (_) { /* full */ }
            return { ids, visionIds };
          })
          .catch(() => null)
          .finally(() => { this.decisionModelsReq = null; });
      }
      return this.decisionModelsReq;
    },
    async isDecisionModel(model) {
      if (!model) return false;
      if (this.DECISION_MODEL_RE.test(model)) return true;
      const cat = await this.decisionCatalog();
      return !!(cat && Array.isArray(cat.ids) && cat.ids.includes(model));
    },
    async isDecisionVisionModel(model) {
      if (!model) return false;
      if (this.DECISION_VISION_RE.test(model)) return true;
      const cat = await this.decisionCatalog();
      return !!(cat && Array.isArray(cat.visionIds) && cat.visionIds.includes(model));
    },

    // Reusable OpenRouter Decisions API client (POST /api/alpha/decisions)
    // An OpenRouter POST: sent by the app where it can (REV 118, window.__dxbiTv.veraFetch). From the page each waited
    // on the browser's permission check first, which OpenRouter doesn't let it remember: about one more trip to
    // OpenRouter per question, often longer than Jev took to answer. The page's own fetch elsewhere (the computer), or
    // when the app couldn't take it.
    async orPost(path, init, timeoutMs) {
      const url = "https://openrouter.ai" + path;
      const native = nativeFetch();
      if (native) {
        const h = (init && init.headers) || {};
        const headers = { Authorization: h.Authorization || "", "Content-Type": h["Content-Type"] || "application/json" };
        // (M2: the signal goes to the app, whose request is called off with it, Bridge.veraFetchCancel; an older app
        // can't: the race below still stops waiting for it, and its answer is dropped)
        const sig = init && init.signal;
        if (sig && sig.aborted) return null;
        const asked = Promise.resolve(native(url, { method: "POST", headers, body: init.body, ...(sig ? { signal: sig } : {}) }, timeoutMs)).catch(() => null);
        const res = sig && typeof sig.addEventListener === "function"
          ? await Promise.race([asked, new Promise((r) => sig.addEventListener("abort", () => r(null), { once: true }))])
          : await asked;
        if (sig && sig.aborted) return null;
        if (res) {
          if (!res.status) return null;
          const body = String(res.body || "");
          const resp = { ok: res.status >= 200 && res.status < 300, status: res.status, json: async () => JSON.parse(body), text: async () => body };
          resp.clone = () => resp;
          return resp;
        }
      }
      return Promise.resolve().then(() => doFetch(url, init)).catch(() => null);
    },

    // (L8) The signal an OpenRouter POST is sent with: its [ms] timeout, and [signal] (a caller's own abort) when
    // given, combined with AbortSignal.any or, where that's missing (older WebViews), a controller of its own. null
    // when neither can be made (then the POST runs to its end as before).
    orSignal(signal, ms) {
      const timeout = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(Math.max(0, ms)) : null;
      if (!signal) return timeout;
      if (!timeout) return signal;
      if (typeof AbortSignal.any === "function") return AbortSignal.any([signal, timeout]);
      if (typeof AbortController === "undefined") return signal;
      const both = new AbortController();
      const stop = () => { try { both.abort(); } catch (_) { /* aborted already */ } };
      if (signal.aborted || timeout.aborted) stop();
      else {
        signal.addEventListener("abort", stop, { once: true });
        timeout.addEventListener("abort", stop, { once: true });
      }
      return both.signal;
    },

    async decide({ key = this.key(), model = this.model(), state, questions, deadline = clockNow() + 20000, lane = null, priority = false, guard = null, signal = null }) {
      const isFree = /:free$/i.test(model);
      const laneName = lane || (isFree ? "decisionsFree" : "decisions");
      const br = this.breakerFor(laneName, key) || this.cooldownFor(laneName, key);
      if (br) return { ok: false, status: br.status, reason: br.reason };
      const send = (useModel) => this.schedule(laneName, async () => {
        if ((typeof guard === "function" && !guard()) || (signal && signal.aborted)) return { ok: false, reason: "cancelled" };
        const activeBr = this.breakerFor(laneName, key) || this.cooldownFor(laneName, key);
        if (activeBr) return { ok: false, status: activeBr.status, reason: activeBr.reason };
        const left = deadline - clockNow();
        // (its slot came too late: nothing was sent)
        if (left < 800) return { ok: false, reason: "timeout", queued: true };
        const init = {
          method: "POST",
          headers: this.headers(key),
          body: JSON.stringify({ model: useModel, state, questions }),
        };
        const sig = this.orSignal(signal, left);
        if (sig) init.signal = sig;
        const r = await this.orPost("/api/alpha/decisions", init, left);
        if (signal && signal.aborted) return { ok: false, reason: "cancelled" };
        if (!r) return { ok: false, reason: "network/timeout" };
        if (!r.ok) {
          this.tripBreaker(laneName, r.status, key);
          return { ok: false, status: r.status, reason: `http ${r.status}` };
        }
        const j = await r.json().catch(() => null);
        const answers = j && j.answers && typeof j.answers === "object" ? j.answers : null;
        if (!answers) return { ok: false, reason: "invalid response" };
        return { ok: true, answers, modelUsed: useModel };
      }, priority, deadline);
      let res = await send(model);
      if (!res.ok && model === "perplexity/pplx-decider-v1.3:free" && [404, 429, 502, 503, 504].includes(res.status) && deadline - clockNow() >= 2500 && (typeof guard !== "function" || guard())) {
        res = await send(this.FREE_FALLBACK_MODEL);
      }
      if (!res.ok && res.status === 429) this.tripCooldown(laneName, 429, key);
      return res;
    },

    // Reusable OpenRouter Chat / Vision Completions client (POST /api/v1/chat/completions)
    async chat({ key = this.key(), model = this.model(), messages, deadline = clockNow() + 14000, maxTokens = 2048, temperature = 0.2, jsonObject = true, reasoning = true, lane = "decisions", priority = false, guard = null, signal = null }) {
      const br = this.breakerFor(lane, key) || this.cooldownFor(lane, key);
      if (br) return { ok: false, status: br.status, reason: br.reason };
      return this.schedule(lane, async () => {
        if ((typeof guard === "function" && !guard()) || (signal && signal.aborted)) return { ok: false, reason: "cancelled" };
        const activeBr = this.breakerFor(lane, key) || this.cooldownFor(lane, key);
        if (activeBr) return { ok: false, status: activeBr.status, reason: activeBr.reason };
        // (its slot came too late: nothing was sent)
        if (deadline - clockNow() < 800) return { ok: false, reason: "timeout", queued: true };
        const send = (withExtras) => {
          const left = deadline - clockNow();
          if (left < 800) return Promise.resolve(null);
          const body = { model, temperature, max_tokens: maxTokens, messages };
          if (withExtras) {
            if (jsonObject) body.response_format = { type: "json_object" };
            if (reasoning) body.reasoning = { effort: "low" };
          }
          const init = { method: "POST", headers: this.headers(key), body: JSON.stringify(body) };
          const sig = this.orSignal(signal, left);
          if (sig) init.signal = sig;
          return this.orPost("/api/v1/chat/completions", init, left);
        };
        const hasExtras = Boolean(jsonObject || reasoning);
        let r = await send(hasExtras);
        if (signal && signal.aborted) return { ok: false, reason: "cancelled" };
        if (hasExtras && r && (r.status === 400 || r.status === 422)) {
          const errTxt = typeof r.clone === "function"
            ? await r.clone().text().catch(() => "")
            : (typeof r.text === "function" ? await r.text().catch(() => "") : "");
          if ((typeof guard === "function" && !guard()) || (signal && signal.aborted)) return { ok: false, reason: "cancelled" };
          if (!/image|vision|multimodal|media|not a valid model/i.test(errTxt)) {
            r = await send(false);
            if (signal && signal.aborted) return { ok: false, reason: "cancelled" };
          }
        }
        if (!r) return { ok: false, reason: "network/timeout" };
        if (!r.ok) {
          this.tripBreaker(lane, r.status, key);
          if (r.status === 429) this.tripCooldown(lane, 429, key);
          return { ok: false, status: r.status, reason: `http ${r.status}` };
        }
        const j = await r.json().catch(() => null);
        const content = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
        const raw = typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content.map((p) => (p && typeof p.text === "string" ? p.text : "")).join("")
            : "";
        if (!raw.trim()) return { ok: false, reason: "empty reply" };
        if (!jsonObject) return { ok: true, raw };
        let parsed = null;
        try { parsed = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "").trim()); } catch (_) {
          const m = raw.match(/\{[\s\S]*\}/);
          if (m) try { parsed = JSON.parse(m[0]); } catch (_) { parsed = null; }
        }
        if (!parsed || typeof parsed !== "object") return { ok: false, reason: "invalid json" };
        return { ok: true, raw, json: parsed };
      }, priority, deadline);
    },
  };
}
