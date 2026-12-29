// Unified Deep Stream Picker & Route-Health Pipeline.
// Orchestrates stream normalization, episode alias & AI stream-check warming, route health,
// PickerSpec.lean ranking/selection, and HTTP link probing behind injected adapter seams.
// Directly importable in Node tests and synced into dxbi.plugin.js via `node vera/sync-modules.mjs`.
import { veraOut, veraNextUp, veraFirstOut, veraNextCardWindowSec, veraNextTriggerSec, veraSameFile } from "../core/episodes.js";
import {
  veraFold, isUsableStream, veraRate, veraRuntimeSec, veraClipOf, veraRateInfo, veraExtra,
  VERA_LANG_MAP, veraDesiredLangs, veraTraitsOf, veraSoundOf, TRUSTED_GROUPS,
  createStreamPicker, veraStreamRules, veraPick, selectPlaybackStreams,
} from "./core.js";
import {
  veraEpTags, veraSeparateEps, veraIsMultiEp, veraCredLabelled, veraPercentDecoded, veraTokenLike,
  veraRawFragUnsafe, veraMovieYearAllowed, veraAcceptedMovieYears, veraMovieHasYearMismatch,
  veraSeriesYearAllowed, veraYearConfirmsIdentity, veraSeriesYears,
  veraOnlyThisEpisode, veraStreamMatchesVideo, veraWrongStreamLinks, veraNormalizeStreams,
} from "./normalize.js";
import { createRouteHealth, createLinkProber } from "./route-health.js";
import { EP_ALIAS_LOCALES, detectStreamAliasLangs, createEpisodeAliases } from "./aliases.js";
import { STREAM_CHECK_CRED_LABEL, createStreamCheck } from "./stream-check.js";

export function createStreamPipeline(deps = {}) {
  const picker = deps.picker || createStreamPicker(deps);
  const routeHealth = deps.routeHealth || createRouteHealth({
    ...deps,
    isUsable: picker.isUsableStream,
    isMultiEp: deps.isMultiEp || veraIsMultiEp,
  });
  const linkProber = deps.linkProber || createLinkProber(deps);
  const getAliasAdapter = () => {
    if (deps.aliasAdapter) return deps.aliasAdapter;
    return typeof veraSearch !== "undefined" ? veraSearch : null;
  };
  const getAiAdapter = () => {
    if (deps.aiVerdictAdapter) return deps.aiVerdictAdapter;
    if (deps.aiAdapter) return deps.aiAdapter;
    return typeof veraAi !== "undefined" ? veraAi : null;
  };

  // (H2) Who a stream list is read for, taken before awaiting Stremio's meta_details: { viewerId, accountId, kids }
  function captureOrigin() {
    if (typeof deps.getOrigin === "function") {
      try { return deps.getOrigin(); } catch (_) { return { viewerId: "", accountId: "", kids: true }; }
    }
    const ai = getAiAdapter();
    if (ai && typeof ai.streamCheckOrigin === "function") {
      try { return ai.streamCheckOrigin(); } catch (_) { /* below */ }
    }
    let viewerId = "", accountId = "", kids = true;
    try { if (typeof viewers !== "undefined" && viewers) viewerId = String((viewers.current() || {}).id || ""); } catch (_) { /* none */ }
    try { if (typeof cloudSync !== "undefined" && cloudSync && typeof cloudSync.auth === "function") accountId = String((cloudSync.auth() || {}).id || ""); } catch (_) { /* none */ }
    try { kids = typeof restrict !== "undefined" && restrict ? !!restrict.kidsAge() : false; } catch (_) { kids = true; }
    return { viewerId, accountId, kids };
  }

  // (H2) Whether the list read for [origin] may still be warmed: the same profile and account still on, and (unless
  // kidsOk: aliases only, never OpenRouter) a grown-up one.
  function isOriginOk(origin, { kidsOk = false } = {}) {
    if (!origin || typeof origin !== "object") return true;
    const now = captureOrigin();
    if (String(origin.viewerId || "") !== String(now.viewerId || "") || String(origin.accountId || "") !== String(now.accountId || "")) return false;
    if (kidsOk) return true;
    if (origin.kids || now.kids) return false;
    const ai = getAiAdapter();
    return !ai || typeof ai.streamCheckSameOrigin !== "function" || ai.streamCheckSameOrigin(origin);
  }

  // Flatten Ready addon stream groups from Stremio's meta_details state with display name and local addonKey.
  function extractRawEntries(state) {
    const groups = state && Array.isArray(state.streams) ? state.streams : [];
    return groups.flatMap((g, gi) => (g && g.content && g.content.type === "Ready" && Array.isArray(g.content.content)
      ? g.content.content.map((st) => ({
          st,
          addon: (g.addon && g.addon.manifest && g.addon.manifest.name) || "",
          ...(g.addon?.manifest ? { providerManifest: g.addon.manifest } : {}),
          addonKey: (g.addon && g.addon.transportUrl) || `group:${gi}`,
        }))
      : []));
  }

  // Warm localized episode names from the raw releases, including those the current names couldn't match,
  // and fire-and-forget AI stream checks for unplaced title fragments (never blocking Play).
  function warmStreamChecks(rawEntries, filterStreams, meta, video, aliases, origin) {
    const episode = !!(meta && meta.id && video && video.season > 0);
    const switched = () => !!origin && typeof origin === "object" && !isOriginOk(origin, { kidsOk: true });
    if (switched()) return filterStreams(rawEntries);
    const aliasAdapter = getAliasAdapter();
    let aliasWarm = null;
    if (episode && aliasAdapter && typeof aliasAdapter.detectStreamAliasLangs === "function" &&
        typeof aliasAdapter.warmEpisodeAliases === "function") {
      const wantLangs = aliasAdapter.detectStreamAliasLangs(rawEntries);
      if (wantLangs.length) {
        const missingLangs = wantLangs.some((l) => !aliases || (!Array.isArray(aliases.langs) || !aliases.langs.includes(l)) && (!Array.isArray(aliases.attempted) || !aliases.attempted.includes(l)));
        const p = aliasAdapter.warmEpisodeAliases(meta.id, video.season, wantLangs, meta.videos).catch(() => null);
        if (missingLangs) aliasWarm = p;
      }
    }
    const items = filterStreams(rawEntries);
    const ai = getAiAdapter();
    const film = !episode && !!(meta && meta.id && meta.type === "movie");
    if (film) {
      try {
        const filmImdb = String(meta.id || "");
        if (/^tt\d+$/.test(filmImdb) && aliasAdapter && typeof aliasAdapter.cachedFilmYear === "function" &&
            typeof aliasAdapter.warmFilmYear === "function" && !aliasAdapter.cachedFilmYear(filmImdb) &&
            veraMovieHasYearMismatch(rawEntries, meta, null, null, null, aliasAdapter)) {
          aliasAdapter.warmFilmYear(filmImdb).catch(() => 0);
        }
        const candidates = (Array.isArray(items) ? items : []).filter((x) => x?.d?.veraFilmFrag)
          .map((x) => ({ fragment: x.d.veraFilmFrag, addon: String(x.addon || ""), ...(x.addonKey ? { addonKey: String(x.addonKey) } : {}) }));
        if (!candidates.length || !ai || typeof ai.warmStreamChecks !== "function" ||
            typeof ai.streamCheckFilmContext !== "function") return items;
        if (typeof ai.streamCheckEnabled === "function" && !ai.streamCheckEnabled()) {
          if (typeof ai.streamCheckTrace === "function") ai.streamCheckTrace(meta.id, { skip: typeof ai.streamCheckWhyOff === "function" ? ai.streamCheckWhyOff() : "off" });
          return items;
        }
        if (origin && typeof origin === "object" && !isOriginOk(origin)) return items;
        const context = ai.streamCheckFilmContext(meta);
        if (context) ai.warmStreamChecks({ ...context, candidates }, origin && typeof origin === "object" ? { origin } : undefined).catch(() => {});
      } catch (_) { /* the check never stands in the way of the list */ }
      return items;
    }
    if (!episode || !ai || typeof ai.streamCheckEnabled !== "function" ||
        !ai.streamCheckEnabled() || typeof ai.warmStreamChecks !== "function") {
      if (episode && ai && typeof ai.streamCheckTrace === "function" && Array.isArray(items) && items.some((x) => x?.d?.veraTitleFrag)) {
        ai.streamCheckTrace(video.id, { skip: typeof ai.streamCheckWhyOff === "function" ? ai.streamCheckWhyOff() : "off" });
      }
      return items;
    }
    if (origin && typeof origin === "object" && !isOriginOk(origin)) return items;
    const fragmentsOf = (list) => (Array.isArray(list) ? list : []).filter((x) => x?.d?.veraTitleFrag)
      .map((x) => ({ fragment: x.d.veraTitleFrag, addon: String(x.addon || ""), ...(x.addonKey ? { addonKey: String(x.addonKey) } : {}) }));
    const firstCandidates = fragmentsOf(items);
    if (!firstCandidates.length) return items;
    const aiGen = ai.streamCheckGen;
    const runAi = (useAliases) => {
      if (aiGen !== undefined && ai.streamCheckGen !== aiGen) return;
      if (typeof ai.streamCheckEnabled === "function" && !ai.streamCheckEnabled()) return;
      if (origin && typeof origin === "object" && !isOriginOk(origin)) return;
      let candidates = firstCandidates;
      if (useAliases && typeof useAliases === "object" && useAliases !== aliases) {
        let again = null;
        try { again = filterStreams(rawEntries, useAliases); } catch (_) { again = null; }
        if (Array.isArray(again)) candidates = fragmentsOf(again);
      }
      if (!candidates.length) return;
      const context = typeof ai.streamCheckContext === "function" ? ai.streamCheckContext(meta, video, useAliases) : {
        episodeId: video.id,
        showTitle: meta.name || "",
        season: video.season,
        episode: video.episode,
        episodeTitle: video.title || video.name || "",
        aliases: [video.title || video.name, ...(useAliases?.aligned !== false ? useAliases?.episodes?.[video.id] || [] : [])].filter(Boolean),
        otherTitles: (meta.videos || []).filter((v) => v && v.id !== video.id && Number(v.season) === Number(video.season))
          .map((v) => v.title || v.name).filter(Boolean),
      };
      if (context) ai.warmStreamChecks({ ...context, candidates }, origin && typeof origin === "object" ? { origin } : undefined).catch(() => {});
    };
    const settled = (fresh) => {
      if (aliasAdapter && typeof aliasAdapter.cachedEpisodeAliases === "function") {
        try { return aliasAdapter.cachedEpisodeAliases(meta.id, video.season, meta.videos); } catch (_) { /* below */ }
      }
      return fresh && typeof fresh === "object" ? fresh : aliases;
    };
    if (aliasWarm) aliasWarm.then((fresh) => runAi(settled(fresh)), () => runAi(aliases));
    else runAi(aliases);
    return items;
  }

  // Normalize raw stream entries, resolve cached aliases, filter wrong-episode/clip entries,
  // and optionally warm episode aliases & AI stream checks in the background.
  function prepareStreams({
    rawEntries = null,
    state = null,
    meta = null,
    video = null,
    type = "",
    videoId = "",
    metaId = "",
    aliases,
    origin,
    keepHidden = true,
    onlyThisEpisode = true,
    requirePlayerLink = false,
    excludeExternal = false,
    postFilter = null,
    warm = true,
  } = {}) {
    const raw = Array.isArray(rawEntries) ? rawEntries : (state ? extractRawEntries(state) : []);
    const effMeta = meta !== undefined && meta !== null
      ? meta
      : (state && state.metaItem && state.metaItem.content && state.metaItem.content.type === "Ready" ? state.metaItem.content.content : null);
    const effVideoId = videoId || (state && state.selected && state.selected.streamPath && state.selected.streamPath.id) || "";
    const effType = type || (state && state.selected && state.selected.metaPath && state.selected.metaPath.type) || (effMeta && effMeta.type) || "";
    const effMetaId = metaId || (effMeta && effMeta.id) || (state && state.selected && state.selected.metaPath && state.selected.metaPath.id) || "";
    const effVideo = video !== undefined && video !== null
      ? video
      : (effMeta && Array.isArray(effMeta.videos) && effVideoId ? effMeta.videos.find((v) => v.id === effVideoId) || null : null);
    const aliasAdapter = getAliasAdapter();
    const resolvedAliases = aliases !== undefined
      ? aliases
      : (effType !== "movie" && effMetaId && effVideo && effVideo.season > 0 && aliasAdapter && typeof aliasAdapter.cachedEpisodeAliases === "function"
          ? aliasAdapter.cachedEpisodeAliases(effMetaId, effVideo.season, effMeta && effMeta.videos)
          : null);
    const baseNormMeta = effMeta && resolvedAliases ? { ...effMeta, veraAliases: resolvedAliases } : effMeta;
    const baseNormState = state && resolvedAliases ? { ...state, veraAliases: resolvedAliases } : state;
    const filterFn = (entries, useAliases = resolvedAliases) => {
      const own = useAliases === resolvedAliases;
      const input = excludeExternal ? (entries || []).filter(({ st }) => st && !st.externalUrl) : entries;
      const list = veraNormalizeStreams(input, {
        state: own ? baseNormState : (state && useAliases ? { ...state, veraAliases: useAliases } : state),
        meta: own ? baseNormMeta : (effMeta && useAliases ? { ...effMeta, veraAliases: useAliases } : effMeta),
        video: effVideo,
        type: effType,
        videoId: effVideoId,
        keepHidden,
        onlyThisEpisode,
        requirePlayerLink,
        describeStream: deps.describeStream,
        streamHints: deps.streamHints,
        streamRules: picker.veraStreamRules,
        aliasAdapter,
        aiVerdictAdapter: getAiAdapter(),
        log: deps.log,
      });
      return typeof postFilter === "function" ? postFilter(list) : list;
    };
    if (!warm) return filterFn(raw, resolvedAliases);
    return warmStreamChecks(raw, filterFn, effMeta, effVideo, resolvedAliases, origin);
  }

  // Bounded warm for movies whose raw stream filenames disagree with the catalog's regional release year
  // (e.g. Cinemeta's 2003 US year vs 2001 original release year for Spirited Away). Zero wait when already
  // cached or when no filename year disagrees with meta's year.
  async function warmFilmYearIfNeeded({
    rawEntries = null,
    state = null,
    meta = null,
    type = "",
    metaId = "",
    timeoutMs = 800,
  } = {}) {
    const effMeta = meta !== undefined && meta !== null
      ? meta
      : (state && state.metaItem && state.metaItem.content && state.metaItem.content.type === "Ready" ? state.metaItem.content.content : null);
    const effType = type || (state && state.selected && state.selected.metaPath && state.selected.metaPath.type) || (effMeta && effMeta.type) || "";
    const effMetaId = String(metaId || (effMeta && effMeta.id) || (state && state.selected && state.selected.metaPath && state.selected.metaPath.id) || "");
    if (effType !== "movie" || !/^tt\d+$/.test(effMetaId) || !effMeta) return 0;
    const aliasAdapter = getAliasAdapter();
    if (!aliasAdapter || typeof aliasAdapter.cachedFilmYear !== "function" || typeof aliasAdapter.warmFilmYear !== "function") return 0;
    const cached = aliasAdapter.cachedFilmYear(effMetaId);
    if (cached) return cached;
    const raw = Array.isArray(rawEntries) ? rawEntries : (state ? extractRawEntries(state) : []);
    if (!veraMovieHasYearMismatch(raw, effMeta, state, null, null, aliasAdapter)) return 0;
    let timer = null;
    try {
      const p = Promise.resolve(aliasAdapter.warmFilmYear(effMetaId)).catch(() => 0);
      if (!(timeoutMs > 0) || typeof setTimeout !== "function") return await p;
      return await Promise.race([
        p,
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(0), timeoutMs);
          if (timer && typeof timer.unref === "function") timer.unref();
        }),
      ]);
    } finally {
      if (timer != null && typeof clearTimeout === "function") clearTimeout(timer);
    }
  }

  // Bounded warm for title identity & namesake collisions from Vera Catalog (/v1/title/:id).
  // Zero wait when cached in RAM/localStorage (14d TTL) or when the title has no valid IMDb ID.
  async function warmTitleIdentityIfNeeded({
    state = null,
    meta = null,
    type = "",
    metaId = "",
    timeoutMs = 800,
  } = {}) {
    const effMeta = meta !== undefined && meta !== null
      ? meta
      : (state && state.metaItem && state.metaItem.content && state.metaItem.content.type === "Ready" ? state.metaItem.content.content : null);
    const effType = type || (state && state.selected && state.selected.metaPath && state.selected.metaPath.type) || (effMeta && effMeta.type) || "";
    const effMetaId = String(metaId || (effMeta && effMeta.id) || (state && state.selected && state.selected.metaPath && state.selected.metaPath.id) || "").split(":")[0];
    if (!/^tt\d+$/.test(effMetaId)) return null;
    const aliasAdapter = getAliasAdapter();
    if (!aliasAdapter || typeof aliasAdapter.cachedTitleIdentity !== "function" || typeof aliasAdapter.warmTitleIdentity !== "function") return null;
    const cached = aliasAdapter.cachedTitleIdentity(effMetaId);
    if (cached) return cached;
    const media = effType === "movie" ? "movie" : "tv";
    let timer = null;
    try {
      const p = Promise.resolve(aliasAdapter.warmTitleIdentity(effMetaId, media)).catch(() => null);
      if (!(timeoutMs > 0) || typeof setTimeout !== "function") return await p;
      return await Promise.race([
        p,
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(null), timeoutMs);
          if (timer && typeof timer.unref === "function") timer.unref();
        }),
      ]);
    } finally {
      if (timer != null && typeof clearTimeout === "function") clearTimeout(timer);
    }
  }

  // Cohesive playback/download selection entrypoint delegating to core's selectPlaybackStreams
  // with this pipeline's routeHealth wired by default.
  function selectStreams(params = {}) {
    return picker.selectPlaybackStreams({
      routeHealth,
      ...params,
    });
  }

  // Build up to [max] deduplicated link-probe candidates (picked item, spares, then Best match order
  // within the quality limit and picker.veraPick.within()), used by Play Next.
  function buildProbeCandidates(eligible, pickedItem, options = {}, { max = 6 } = {}) {
    const list = Array.isArray(eligible) ? eligible : [];
    const torrents = !options || options.torrents !== false;
    const isOk = (x) => isUsableStream(x, torrents);
    const dedupeKeyOf = (x) => picker.veraPick.dedupeKey(x) || (x && x.hint && x.hint.infoHash ? "ih:" + x.hint.infoHash : null);
    const limit = Number.isFinite(options && options.limit) && options.limit > 0 ? options.limit : Infinity;
    const probeIn = list.filter((x) => ((x && x.d && x.d.res) || 0) <= limit);
    const probeLowest = list.length ? Math.min(...list.map((x) => (x && x.d && x.d.res) || 0)) : 0;
    const probeBase = probeIn.length ? probeIn : list.filter((x) => ((x && x.d && x.d.res) || 0) === probeLowest);
    const probeOk = new Set(picker.veraPick.within(probeBase));
    const candidates = [];
    const candRaw = new Set();
    const candKeys = new Set();
    const pushCand = (x) => {
      if (!x || candRaw.has(x) || !isOk(x) || candidates.length >= max) return;
      if (x !== pickedItem && (x.d?.offTitle || !probeOk.has(x))) return;
      const dk = dedupeKeyOf(x);
      if (dk && candKeys.has(dk)) return;
      candRaw.add(x);
      if (dk) candKeys.add(dk);
      candidates.push(x);
    };
    if (pickedItem) pushCand(pickedItem);
    if (pickedItem) for (const s of picker.veraPick.spares(list, pickedItem, options)) pushCand(s);
    for (const x of picker.veraPick.order(list, options)) {
      if (candidates.length >= max) break;
      pushCand(x);
    }
    return candidates;
  }

  async function probeFirst(candidates, { bad = new Set(), live = null, budgetMs = 12000, accel = null, info = null } = {}) {
    return linkProber.first(candidates, bad, live, budgetMs, accel, info);
  }

  function probeAhead(item, delayMs = 250, fallback = null) {
    return linkProber.ahead(item, delayMs, fallback);
  }

  // End-to-end select + optional HTTP link probing across the winner and its spares.
  async function selectAndProbe({
    probe = true,
    live = null,
    budgetMs = 12000,
    accel = null,
    probeInfo = null,
    maxProbeCandidates = 0,
    ...selectParams
  } = {}) {
    const sel = selectStreams(selectParams);
    const bad = new Set();
    if (!probe || !sel.choice) {
      return { ...sel, bad, probed: false };
    }
    const candidates = maxProbeCandidates > 0
      ? buildProbeCandidates(sel.healthy, sel.item, sel.options, { max: maxProbeCandidates })
      : [sel.item, ...sel.spares];
    const good = await linkProber.first(candidates, bad, live, budgetMs, accel, probeInfo);
    if (live && !live()) {
      return { ...sel, choice: null, item: null, how: null, spares: [], bad, probed: true, cancelled: true };
    }
    const choice = good ? { ...sel.choice, item: good } : null;
    const spares = good ? picker.veraPick.spares(sel.healthy.filter((x) => !bad.has(x)), good, sel.options) : [];
    return {
      ...sel,
      choice,
      item: good || null,
      how: choice ? choice.how : null,
      spares,
      bad,
      probed: true,
    };
  }

  return {
    picker,
    rules: picker.veraStreamRules,
    pick: picker.veraPick,
    routeHealth,
    linkProber,
    getAliasAdapter,
    getAiAdapter,
    captureOrigin,
    isOriginOk,
    extractRawEntries,
    warmStreamChecks,
    warmFilmYearIfNeeded,
    warmTitleIdentityIfNeeded,
    prepareStreams,
    selectStreams,
    select: selectStreams,
    buildProbeCandidates,
    probeFirst,
    probeAhead,
    selectAndProbe,
  };
}

const veraStreamPicker = createStreamPipeline({
  picker: {
    isUsableStream,
    veraStreamRules,
    veraPick,
    selectPlaybackStreams,
    select: selectPlaybackStreams,
  },
});
export const veraLast = veraStreamPicker.routeHealth;
export const veraLink = veraStreamPicker.linkProber;
export function veraStreamCheckOrigin() {
  return veraStreamPicker.captureOrigin();
}
export function veraStreamCheckOriginOk(origin, opts) {
  return veraStreamPicker.isOriginOk(origin, opts);
}
export function veraWarmStreamChecks(rawEntries, filterStreams, meta, video, aliases, origin) {
  return veraStreamPicker.warmStreamChecks(rawEntries, filterStreams, meta, video, aliases, origin);
}

export {
  veraStreamPicker,
  veraOut, veraNextUp, veraFirstOut, veraNextCardWindowSec, veraNextTriggerSec, veraSameFile,
  veraFold, isUsableStream, veraRate, veraRuntimeSec, veraClipOf, veraRateInfo, veraExtra,
  VERA_LANG_MAP, veraDesiredLangs, veraTraitsOf, veraSoundOf, TRUSTED_GROUPS,
  createStreamPicker, veraStreamRules, veraPick, selectPlaybackStreams,
  veraEpTags, veraSeparateEps, veraIsMultiEp, veraCredLabelled, veraPercentDecoded, veraTokenLike,
  veraRawFragUnsafe, veraMovieYearAllowed, veraAcceptedMovieYears, veraMovieHasYearMismatch,
  veraSeriesYearAllowed, veraYearConfirmsIdentity, veraSeriesYears,
  veraOnlyThisEpisode, veraStreamMatchesVideo, veraWrongStreamLinks, veraNormalizeStreams,
  createRouteHealth, createLinkProber,
  EP_ALIAS_LOCALES, detectStreamAliasLangs, createEpisodeAliases,
  STREAM_CHECK_CRED_LABEL, createStreamCheck,
};
