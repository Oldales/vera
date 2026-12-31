import { veraDiaryContract } from "./contract.js";

// The one queue every stats lookup goes through: the recorder's cast and year, re-classification, the import, series
// merge, title facts and posters (vera/proofs/StatsFetchSpec.lean).
//
// createStatsMetaFetch(host, parts)
//   meta(type, id, { why, signal }) -> Promise<object | null>
//     The title's full meta, or null (not found, failed, or refused by a limit). Never a library item or a player stub.
//     Asked of the account's own addons one after the other, then of Cinemeta. An 18+ title comes back with adult: true, also
//     with 18+ off: the diary has to know, and nothing here is shown.
//   json(url, { why, signal, headers }) -> Promise<object | null>
//     Any other JSON the stats need (the series merge's lists, TMDB credits), under the same limits.
//   facts(meta) -> { year?, runtime?, cast?, directors?, genres? }     what a line keeps of it, in the line's own form
//   budget(why, signal) -> number      lookups `why` may still make now. "poster" counts for each signal: a page has its own
//   pageLoads(method, work) -> void    the app asks for something: when it is for Home, Search or a film's streams, nothing
//                                      starts until it is there
//   clear() -> void            account switch: drops what is waiting
// why: "record" | "reclassify" | "import" | "series" | "facts" | "poster"
// Limits (veraDiaryContract.NUMBERS): META_AT_ONCE and META_PER_MINUTE count requests, and one title can take a few. Nothing
// starts while Home or Search is loading, nor in the first seconds of the app. RECLASSIFY_PER_LAUNCH, POSTER_LOOKUPS per page
// open. Two callers asking for one title share it. The start times of the last minute are saved (store meta
// "recent-fetches"), or a reload would allow another full minute's worth. A saved start later than now (the clock was set
// back) is dropped, or it would hold every lookup until the clock got there.
// What can take its time (import, reclassify, series) lets the others go first.
export function createStatsMetaFetch(host, parts) {
  const { META_AT_ONCE, META_PER_MINUTE, RECLASSIFY_PER_LAUNCH, POSTER_LOOKUPS, CAST, DIRECTORS, GENRES } = veraDiaryContract.NUMBERS;
  const MINUTE = 60000, TIMEOUT = 8000, LOOK_AGAIN = 2000;
  const START_MS = 15000, AFTER_CALL_MS = 3000; // the rows and results that the app gets by itself come around its calls
  const STUCK_MS = 60000; // a page that says it loads for longer than this is one addon that never answers
  const SAVED = "recent-fetches", CINEMETA = "https://v3-cinemeta.strem.io";
  const PAGE_CALLS = /^phone\.(?:billboard|veraUpgradeBillboard|forYou|veraNewForYou|veraMoodRows|veraMoodSeeds|airing|veraSearch\w*|veraLibrarySearch|streams|play)$/;
  const canWait = (why) => why === "import" || why === "reclassify" || why === "series";

  const since = (at) => { const ms = host.now() - at; return ms < 0 ? Infinity : ms; };
  let waiting = [], starts = [], flying = 0, known = false, pumping = false, timer = null;
  let started = null, calls = 0, lastCall = -Infinity, pageSince = null, reclassified = 0;
  const posters = new WeakMap(), noPage = {};
  const asked = new Map(); // key → a lookup that is waiting or on its way

  // ---- Is a page loading? ----

  const pageLoading = async () => {
    let state = null;
    try { state = await host.pageState?.(); } catch (_) { /* not there yet */ }
    const loads = Array.isArray(state?.catalogs) && state.catalogs.some((one) => [one].flat().some((page) => page?.content?.type === "Loading"));
    if (!loads) { pageSince = null; return false; }
    pageSince ??= host.now();
    return since(pageSince) < STUCK_MS;
  };
  const busy = async () => calls > 0 || since(started) < START_MS || since(lastCall) < AFTER_CALL_MS || pageLoading();

  // ---- The queue ----

  const again = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(pump, ms);
    timer?.unref?.();
  };
  async function pump() {
    if (pumping) return;
    pumping = true;
    started ??= host.now(); // (nothing is asked for before the app is up)
    clearTimeout(timer);
    try {
      if (!known) {
        const saved = await parts.store.meta(SAVED);
        known = true;
        if (Array.isArray(saved)) starts.push(...saved.filter((at) => Number.isSafeInteger(at) && at <= host.now()));
      }
      while (waiting.length && flying < META_AT_ONCE) {
        if (await busy()) { again(LOOK_AGAIN); break; }
        const at = host.now();
        starts = starts.filter((one) => at < one + MINUTE);
        if (starts.length >= META_PER_MINUTE) { again(Math.max(50, Math.min(MINUTE, Math.min(...starts) + MINUTE - at))); break; }
        const job = waiting.shift();
        if (!job) break; // (its caller left while the page was looked at)
        starts.push(at);
        flying++;
        parts.store.setMeta(SAVED, starts.slice());
        job.go();
      }
    } catch (error) {
      host.log("diary: the lookups stopped:", error?.name, error?.message);
      again(MINUTE);
    } finally { pumping = false; }
  }
  // StatsFetchSpec, place
  const place = (job) => {
    const at = job.lookup.canWait ? -1 : waiting.findIndex((one) => one.lookup.canWait);
    waiting.splice(at < 0 ? waiting.length : at, 0, job);
  };
  /** A place in the queue: true once it is there, false when nobody wants it any more. */
  const turnOf = (lookup) => new Promise((resolve) => {
    if (lookup.signal.aborted) { resolve(false); return; }
    const job = { lookup, go: () => { lookup.signal.removeEventListener("abort", left); resolve(true); } };
    const left = () => { waiting = waiting.filter((one) => one !== job); resolve(false); };
    lookup.signal.addEventListener("abort", left, { once: true });
    place(job);
    pump();
  });
  const request = async (lookup, url, headers) => {
    if (!(await turnOf(lookup))) return null;
    const own = new AbortController(), stop = () => own.abort();
    const late = setTimeout(stop, TIMEOUT);
    lookup.signal.addEventListener("abort", stop, { once: true });
    try {
      if (lookup.signal.aborted) return null;
      const response = await host.fetch(url, { signal: own.signal, ...(headers && { headers }) });
      return response.ok ? await response.json() : null;
    } catch (_) {
      return null; // no answer is an answer here: the caller goes on without it
    } finally {
      clearTimeout(late);
      lookup.signal.removeEventListener("abort", stop);
      flying--;
      pump();
    }
  };

  /** One lookup for everyone who asks for it. It stops when the last of them has left. */
  const share = (key, { why, signal }, work) => {
    if (signal?.aborted) return Promise.resolve(null);
    let one = asked.get(key);
    if (!one) {
      const controller = new AbortController();
      one = { canWait: canWait(why), signal: controller.signal, stop: () => controller.abort(), callers: 0 };
      asked.set(key, one);
      one.answer = work(one).catch((error) => { host.log("diary: a lookup failed:", error?.name, error?.message); return null; })
        .finally(() => { if (asked.get(key) === one) asked.delete(key); });
    } else if (one.canWait && !canWait(why)) {
      one.canWait = false;
      const jobs = waiting.filter((job) => job.lookup === one);
      waiting = waiting.filter((job) => job.lookup !== one);
      jobs.forEach(place);
    }
    one.callers++;
    return new Promise((resolve) => {
      const done = (answer) => { signal?.removeEventListener("abort", left); resolve(answer); };
      const left = () => {
        if (--one.callers < 1) {
          one.stop();
          if (asked.get(key) === one) asked.delete(key);
        }
        done(null);
      };
      signal?.addEventListener("abort", left, { once: true });
      one.answer.then((answer) => done(one.signal.aborted ? null : answer));
    });
  };

  const budget = (why, signal) => {
    const minute = Math.max(0, META_PER_MINUTE - starts.filter((at) => host.now() < at + MINUTE).length);
    if (why === "reclassify") return Math.min(minute, Math.max(0, RECLASSIFY_PER_LAUNCH - reclassified));
    if (why === "poster") return Math.min(minute, Math.max(0, POSTER_LOOKUPS - (posters.get(signal || noPage) || 0)));
    return minute;
  };
  /** Whether the reason for this lookup allows one more, and then counts it. (The minute only makes it wait.) */
  const allowed = (why, signal) => {
    if (why === "reclassify") return reclassified < RECLASSIFY_PER_LAUNCH && !!++reclassified;
    if (why !== "poster") return true;
    const page = signal || noPage, count = posters.get(page) || 0;
    if (count < POSTER_LOOKUPS) posters.set(page, count + 1);
    return count < POSTER_LOOKUPS;
  };

  // ---- A title ----

  const lookUp = async (lookup, type, id) => {
    const search = host.search();
    let asksCinemeta = false;
    const look = async (url, marked) => {
      asksCinemeta ||= url.startsWith(CINEMETA);
      const meta = (await request(lookup, url))?.meta;
      if (!meta || meta.id !== id || meta.type !== type) return null;
      const title = marked ? { ...meta, adult: true } : meta;
      return host.adultTitleClass(title) === "unknown" ? null : title;
    };
    for (const addon of await search.metaAddons()) {
      if (lookup.signal.aborted) return null;
      if (!host.addonServes(addon?.manifest, "meta", type, id)) continue;
      const marked = !!search.isAdultItem(addon.manifest);
      if (marked && !search.allowAdult()) continue;
      const url = host.metaUrl(addon, type, id);
      const meta = url && await look(url, marked);
      if (meta) return meta;
    }
    if (asksCinemeta || lookup.signal.aborted || !/^tt\d+$/.test(id) || (type !== "movie" && type !== "series")) return null;
    return look(`${CINEMETA}/meta/${type}/${id}.json`, false);
  };

  // ---- What a line keeps ----

  const list = (value) => (typeof value === "string" ? value.split(",") : [value ?? []].flat())
    .map((one) => (typeof one === "string" ? one : one?.name)).filter((one) => typeof one === "string")
    .map((one) => one.trim()).filter((one) => one && one.length <= 100);
  const named = (meta, field, category, most) => {
    const own = list(field);
    const links = Array.isArray(meta.links) ? meta.links.filter((link) => category.test(link?.category || "")) : [];
    return [...new Set(own.length ? own : list(links))].slice(0, most);
  };
  const minutes = (value) => {
    if (typeof value === "number") return Math.round(value);
    const [, hours, rest] = /^\s*(?:(\d+)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*(?:m\w*)?)?/i.exec(String(value ?? "")) || [];
    return Number(hours || 0) * 60 + Number(rest || 0);
  };

  return {
    meta(type, id, { why, signal } = {}) {
      const key = `meta ${type} ${id}`;
      if (!type || !id || (!asked.has(key) && !allowed(why, signal))) return Promise.resolve(null);
      return share(key, { why, signal }, (lookup) => lookUp(lookup, type, id));
    },
    json(url, { why, signal, headers } = {}) {
      const key = `json ${url} ${JSON.stringify(headers || {})}`;
      if (!asked.has(key) && !allowed(why, signal)) return Promise.resolve(null);
      return share(key, { why, signal }, (lookup) => request(lookup, url, headers));
    },
    facts(meta) {
      const out = {}, year = Number(/\d{4}/.exec(String(meta.year || meta.releaseInfo || meta.released || ""))?.[0] || 0);
      const runtime = minutes(meta.runtime);
      if (year) out.year = year;
      if (runtime > 0 && runtime < 10000) out.runtime = runtime;
      const cast = named(meta, meta.cast, /^(?:cast|actors?)$/i, CAST);
      const directors = named(meta, meta.director ?? meta.directors, /^directors?$/i, DIRECTORS);
      const genres = named(meta, meta.genres ?? meta.genre, /^genres?$/i, GENRES);
      return { ...out, ...(cast.length && { cast }), ...(directors.length && { directors }), ...(genres.length && { genres }) };
    },
    budget,
    pageLoads(method, work) {
      if (!PAGE_CALLS.test(method)) return;
      calls++;
      let over = false;
      const done = () => {
        if (over) return;
        over = true;
        clearTimeout(late);
        calls--;
        lastCall = host.now();
      };
      const late = setTimeout(done, STUCK_MS);
      late?.unref?.();
      Promise.resolve(work).then(done, done);
    },
    clear() {
      for (const one of [...asked.values()]) one.stop();
      asked.clear();
      waiting = [];
    },
  };
}
