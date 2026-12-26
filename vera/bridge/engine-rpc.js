// Deep Mobile Engine RPC Module for Android Phone and iOS native screens.
// Owns native->JS RPC dispatch, debounced Stremio model watching, Kids/addon side channels,
// search/home/stream telemetry, direct resume orchestration, and foreground resumeSync.

import { createAddonRetry, isAddonsPullResult, profileOwnerOf } from "./addon-retry.js";
import { BRIDGE_VERSION, VERA_ACCOUNT_EVENT_LIST } from "./contract.js";
import { createEngineViews, loadable, projectAddonsSnapshot } from "./views.js";
import { createCoreProfile } from "./playback/core-profile.js";
import { veraAdultDenial } from "../core/adult-safety.js";

// An answer with more than one list of titles: each goes through keep(), the rest stays as it is.
  const keepLists = async (r, keys, keep) => {
    if (!r) return r;
    const lists = await Promise.all(keys.map(async (key) => (Array.isArray(r[key]) ? [[key, await keep(r[key])]] : [])));
    return Object.assign({}, r, Object.fromEntries(lists.flat()));
  };

// The plugin lists the app asks for through `dx`, filtered by Kids/hidden title rules.
  export const VERA_LISTS = {
    "phone.billboard": (r, keep) => keep(r),
    "phone.veraUpgradeBillboard": (r, keep) => (Array.isArray(r) ? keep(r) : r),
    "phone.veraBillboardLater": async (r, keep) => (r && Array.isArray(r.items) ? Object.assign({}, r, { items: await keep(r.items) }) : r),
    "phone.myList": async (r, keep) => (Array.isArray(r) ? (await Promise.all(r.map(async (g) => Object.assign({}, g, { items: await keep(g.items) })))).filter((g) => g.items.length) : r),
    "phone.airing": (r, keep) => keep(r, "series"),
    "phone.veraAiringLater": (r, keep) => (Array.isArray(r) ? keep(r, "series") : r),
    "phone.forYou": async (r, keep) => (r && Array.isArray(r.items) ? Object.assign({}, r, { items: await keep(r.items) }) : r),
    // (New for you is built with For you and kept up to 6 h: a title hidden since must still leave it, REV 105 review)
    "phone.veraNewForYou": async (r, keep) => (r && Array.isArray(r.items) ? Object.assign({}, r, { items: await keep(r.items) }) : r),
    "phone.veraMoodRows": async (r, keep) => (r && Array.isArray(r.rows) ? Object.assign({}, r, { rows: (await Promise.all(r.rows.map(async (row) => Object.assign({}, row, { items: await keep(row.items || []) })))).filter((row) => row.items.length) }) : r),
    "phone.veraMoodSeeds": async (r, keep) => (r && Array.isArray(r.items) ? Object.assign({}, r, { items: await keep(r.items) }) : r),
    // Only arrays of titles (vera/stats/contract.js): a person or a genre has no title id, so keep() would drop every one
    "phone.statsV3": (r, keep) => keepLists(r, ["topTitles", "liked", "dropped"], keep),
    "phone.statsHistory": (r, keep) => keepLists(r, ["rows", "imported", "hidden"], keep),
    "phone.statsStory": (r, keep) => keepLists(r, ["titles"], keep),
    "phone.statsDecadeTitles": (r, keep) => keepLists(r, ["items", "seen"], keep),
  };

export function createEngineRpc({
  win: window = globalThis,
  send,
  hub,
  coreReady: sharedCoreReady,
  setTimeout = globalThis.setTimeout,
  clearTimeout = globalThis.clearTimeout,
  playCheckMs = 17000,
  console: log = globalThis.console,
} = {}) {
  const core = () => window.core;
  const markProfile = createCoreProfile({ core, onCoreEvent: window.__veraOnCoreEvent });
  const coreReady = sharedCoreReady || hub?.coreReady || new Promise((resolve) => {
    const look = () => (core() && core().getState ? resolve() : setTimeout(look, 100));
    look();
  });

  // Vera: kids profiles and hidden titles (the plugin's phone.veraVerdict, by the computer's rules)
  const veraPhone = () => {
    const p = window.__dxbi && window.__dxbi.phone;
    return p && typeof p.veraVerdict === "function" ? p : null;
  };

  // (dx.bi's plugin loads with the page: lists wait for it, however long, so a kids profile never gets
  // them unfiltered. It says it's there by setting window.__dxbi, heard here without a timer.)
  let resolveDxbiReady = null;
  const veraDxbiReady = window.__dxbi ? Promise.resolve() : new Promise((r) => { resolveDxbiReady = r; });
  const veraPlugin = veraPhone()
    ? Promise.resolve()
    : new Promise((resolve) => {
        let value = window.__dxbi;
        Object.defineProperty(window, "__dxbi", {
          configurable: true,
          enumerable: true,
          get() { return value; },
          set(v) {
            value = v;
            if (v && resolveDxbiReady) { const r = resolveDxbiReady; resolveDxbiReady = null; r(); }
            if (!veraPhone()) return;
            Object.defineProperty(window, "__dxbi", { configurable: true, enumerable: true, writable: true, value: v });
            resolve();
          },
        });
      });

  const veraAsked = new Map(); // "type:id" being looked up -> the fields to send again once it's known
  let veraField = null; // the field whose view is being worked out
  let veraRulesNow = null;

  function veraAsk(phone, type, id) {
    const key = type + ":" + id;
    const fields = veraAsked.get(key);
    if (fields) {
      if (veraField) fields.add(veraField);
      return;
    }
    veraAsked.set(key, new Set(veraField ? [veraField] : []));
    new Promise((resolve) => resolve(phone.veraDecide(type, id))).catch(() => false).then(() => {
      const again = veraAsked.get(key) || new Set();
      veraAsked.delete(key);
      again.forEach(push);
    });
  }

  // whether any of these titles is still being decided (asked for by veraKeep); no plugin yet: none decided
  function veraUndecided(items) {
    const phone = veraPhone();
    if (!Array.isArray(items) || !items.length) return false;
    if (!phone) return true;
    return items.some((i) => i && i.id && i.type && phone.veraVerdict(i.type, i.id) === null);
  }

  // only what may show (a title with no id or type is left as it is)
  function veraKeep(items) {
    const phone = veraPhone();
    if (!Array.isArray(items)) return items;
    if (!phone) return [];
    return items.filter((i) => {
      if (!i || !i.id || !i.type) return true;
      const v = phone.veraVerdict(i.type, i.id);
      if (v === null) veraAsk(phone, i.type, i.id);
      return v === true;
    });
  }

  // a title's page: "Not for <name>" on a kids profile, Hide and Allow for kids
  function veraTitle(path) {
    const phone = veraPhone();
    if (!path || !path.type || !path.id) return null;
    if (!phone || typeof phone.veraTitle !== "function") return { block: "pending", viewer: "", hidden: false, allowed: false, canAllow: false };
    const t = phone.veraTitle(path.type, path.id);
    if (t && t.block === "pending") veraAsk(phone, path.type, path.id);
    return t;
  }

  const views = createEngineViews({
    keep: veraKeep,
    undecided: veraUndecided,
    titleState: veraTitle,
    nextUp: (videos, savedId) => {
      const phone = window.__dxbi && window.__dxbi.phone;
      return phone && typeof phone.veraNextUp === "function" ? phone.veraNextUp(videos, savedId) : null;
    },
    getViewer: () => (window.__dxbi && typeof window.__dxbi.veraViewer === "function" && window.__dxbi.veraViewer()) || "",
    getViewerProfile: () => (window.__dxbi && typeof window.__dxbi.veraViewerProfile === "function" && window.__dxbi.veraViewerProfile()) || "",
  });

  // Side-channel snapshots (Kids rules & addon manifests for native HTTP)
  let veraRulesSnapLast = null;
  let veraAddonsSnapLast = null;

  // Track B P2-2: empty-addons-after-settled retry (addon-retry.js), fed by pushAddons below.
  const addonRetry = createAddonRetry({
    core,
    barrier: () => veraCoreBarrier,
    settledOf: (ctxState) => snapshotAddons(ctxState).settled,
    recheck: () => pushAddonsFromCore(),
    onEmpty: (retries) => window.veraLog?.add?.("addons", "empty", { retries }),
    setTimeout,
    clearTimeout,
  });

  function snapshotAddons(ctxState) {
    const want = window.__dxbi && typeof window.__dxbi.veraViewerProfile === "function" ? window.__dxbi.veraViewerProfile() : "";
    const viewer = (window.__dxbi && typeof window.__dxbi.veraViewer === "function" && window.__dxbi.veraViewer()) || "";
    return projectAddonsSnapshot(ctxState, { viewer, want });
  }

  function pushRules(force) {
    try {
      const phone = veraPhone();
      if (!phone || typeof phone.veraRulesSnapshot !== "function") return;
      const data = phone.veraRulesSnapshot();
      const raw = JSON.stringify(data);
      if (!force && raw === veraRulesSnapLast) return;
      veraRulesSnapLast = raw;
      send({ type: "rules", data });
    } catch (_) { /* plugin not settled */ }
  }

  function pushAddons(ctxState, force) {
    try {
      if (!ctxState) return;
      const data = snapshotAddons(ctxState);
      addonRetry.observe(ctxState, !!data.settled);
      const raw = JSON.stringify(data);
      if (!force && raw === veraAddonsSnapLast) return;
      veraAddonsSnapLast = raw;
      send({ type: "addons", data });
    } catch (_) { /* ignore */ }
  }

  // P1-1: shared barrier ensuring viewerLibrary.patch(live) runs before any dxbi-engine.js read in both init orders
  const veraCoreBarrier = Promise.all([coreReady, veraPlugin]).then(() => {
    try { window.__dxbi?.veraEnsureCore?.(); } catch (_) { /* keep going */ }
  });

  // (P3-5 + Track B F-3: if a prior AddonCollectionGet/PullAddonsFromAPI failed, Core latches
  // profile.addonsLocked = true; if a ProfileSwitched pull is in flight, Core holds
  // profile.addonsLoading = true. Core rejects InstallAddon/UpgradeAddon/UninstallAddon while either
  // flag is set. Wait for the active pull (dispatching PullAddonsFromAPI only when addonsLocked is
  // set), guarding against account/profile switches during the async wait.)
  const addonsMutBlocked = (c) => !!(c && c.profile && (c.profile.addonsLocked || c.profile.addonsLoading));
  async function ensureAddonsUnlocked(expectedOwner = null) {
    await veraCoreBarrier;
    let ctx = await core().getState("ctx");
    const owner = expectedOwner != null ? expectedOwner : profileOwnerOf(ctx);
    if (profileOwnerOf(ctx) !== owner) throw new Error("Profile changed");
    if (!addonsMutBlocked(ctx)) return ctx;
    const shouldDispatchPull = !!(ctx && ctx.profile && ctx.profile.addonsLocked);
    let off = null;
    let timer = null;
    try {
      const subscribe = typeof window.__veraOnCoreEvent === "function" ? window.__veraOnCoreEvent : null;
      const wait = subscribe
        ? new Promise((resolve) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              if (timer && typeof clearTimeout === "function") clearTimeout(timer);
              timer = null;
              if (off) { const u = off; off = null; try { u(); } catch (_) {} }
              resolve();
            };
            try {
              off = subscribe((ev) => {
                if (!ev) return;
                if (ev.name === "CoreEvent" && ev.args) {
                  const name = ev.args.event;
                  const src = ev.args.args && ev.args.args.source && ev.args.args.source.event;
                  if (name === "AddonsPulledFromAPI" || name === "UserAddonsLocked" || name === "UserAuthenticated" || name === "UserLoggedOut" || name === "ProfileSwitched" || (name === "Error" && (src === "AddonsPulledFromAPI" || src === "UserAddonsLocked"))) {
                    finish();
                  }
                } else if (ev.name === "NewState" && (!Array.isArray(ev.args) || ev.args.includes("ctx"))) {
                  core().getState("ctx").then((c) => {
                    if (profileOwnerOf(c) !== owner || !addonsMutBlocked(c)) finish();
                  }).catch(() => {});
                }
              });
            } catch (_) {
              finish();
            }
            if (!done && typeof setTimeout === "function") timer = setTimeout(finish, 5000);
          })
        : Promise.resolve();
      if (shouldDispatchPull) {
        await core().dispatch({ action: "Ctx", args: { action: "PullAddonsFromAPI" } });
      }
      await wait;
    } finally {
      if (timer && typeof clearTimeout === "function") clearTimeout(timer);
      if (off) { try { off(); } catch (_) {} }
    }
    ctx = await core().getState("ctx");
    if (profileOwnerOf(ctx) !== owner) throw new Error("Profile changed");
    if (addonsMutBlocked(ctx)) throw new Error("Stremio didn't answer");
    return ctx;
  }

  async function pushAddonsFromCore(force) {
    try {
      await veraCoreBarrier;
      const ctxState = await core().getState("ctx");
      pushAddons(ctxState, force);
    } catch (_) { /* core not ready */ }
  }

  veraPlugin.then(() => { pushRules(); pushAddonsFromCore(); }).catch(() => {});

  function veraRulesChanged() {
    const phone = veraPhone();
    const nowRules = phone && typeof phone.veraRules === "function" ? phone.veraRules() : null;
    const changed = veraRulesNow !== null && nowRules !== veraRulesNow;
    veraRulesNow = nowRules;
    if (changed || veraRulesSnapLast === null) pushRules();
    if (changed) watched.forEach(push);
  }

  const view = (field, state) => {
    if (!views[field]) return state;
    veraField = field;
    try {
      veraRulesChanged();
      return views[field](state || {});
    } finally {
      veraField = null;
    }
  };

  // ---------------------------------------------------------------------------
  // Watching models: Stremio's worker says which fields changed (NewState);
  // each watched one is read and sent, at most every 150 ms
  // ---------------------------------------------------------------------------
  let veraSearchLatest = null;
  let veraSearchReady = null;
  let veraSearchQueue = Promise.resolve();
  let veraPlaybackRequest = 0;

  // (Vera's viewer and Stremio's selected profile agree: during a switch one leads the other for a moment.
  // Asked of both each time, nothing remembered about a viewer->profile mapping; only Core's currently
  // selected profile id is cached on veraProfileSettled._c while onCoreEvent is active, guarded by a
  // monotonic generation counter so a stale getState("ctx") resolving after an invalidation can never
  // write an old profile id back. Stored on the function so sliced unit tests stay self-contained. REV 53)
  function noteCoreSelectedProfile(ctx, genBefore) {
    const c = veraProfileSettled._c;
    if (!c || !c.events || c.gen !== genBefore || !ctx || typeof ctx !== "object") return;
    const selected = (Array.isArray(ctx.userProfiles) ? ctx.userProfiles : []).find((p) => p?.selected);
    c.id = selected?._id || "";
  }
  function invalidateCoreSelectedProfile() {
    const c = veraProfileSettled._c;
    if (!c) return;
    c.gen += 1;
    c.id = undefined;
  }
  async function veraProfileSettled() {
    const want = window.__dxbi?.veraViewerProfile?.() || "";
    if (!want) return true;
    const c = veraProfileSettled._c;
    if (c && c.events && c.id !== undefined) return !c.id || c.id === want;
    const genBefore = c ? c.gen : 0;
    const ctx = await core().getState("ctx");
    const selected = (Array.isArray(ctx?.userProfiles) ? ctx.userProfiles : []).find((p) => p?.selected);
    if (c && c.events && c.gen === genBefore) c.id = selected?._id || "";
    return !selected || selected._id === want;
  }
  veraProfileSettled._c = { events: false, id: undefined, gen: 0 };

  async function veraWaitSettled(current) {
    while (current()) {
      if (await veraProfileSettled()) return current();
      await new Promise((r) => setTimeout(r, 250));
    }
    return false;
  }

  let veraHomeLog;
  function veraResetHomeLog() {
    clearTimeout(veraHomeLog?.timer);
    veraHomeLog = null;
  }
  function veraFinishHomeLog(home, code, details) {
    if (home.finished) return;
    home.finished = true;
    clearTimeout(home.timer);
    if (code) window.veraLog?.add("home", code, details);
  }
  function veraStartHomeLog() {
    veraResetHomeLog();
    const home = (veraHomeLog = { rows: null, range: null });
    home.timer = setTimeout(() => {
      // A hung read leaves no counts. With a snapshot, count only unfinished rows in the requested range.
      const stuck = home.rows?.filter((row) => row.state !== "Ready" && row.state !== "Err").length;
      veraFinishHomeLog(home, "slow", { seconds: 30, addonCount: stuck });
    }, 30000);
  }
  function veraReadHomeLog(home, data) {
    const { start, end } = home.range;
    home.rows = (data?.catalogs || []).slice(start, end);
    if (home.rows.length && home.rows.every((row) => row.state === "Err")) {
      veraFinishHomeLog(home, "failed", { addonCount: home.rows.length });
    } else if (home.rows.every((row) => row.state === "Ready" || row.state === "Err")) {
      veraFinishHomeLog(home);
    }
  }

  function veraSearchProblems(request, state, timedOut) {
    const vLog = window.veraLog;
    if (!vLog?.enabled() || request !== veraSearchLatest || request.viewer !== window.__dxbi?.veraViewer?.()) return;
    if (!timedOut && state) request.lastState = state;
    if (timedOut && !request.range) {
      if (!request.problems.has("slow") && vLog.add("search", "slow", { seconds: 10 })) request.problems.add("slow");
      return;
    }
    const { start, end } = request.range || { start: 0, end: 0 };
    const catalogs = (state?.catalogs || []).slice(start, end);
    const waiting = catalogs.filter((row) => ["None", "Loading"].includes(loadable(row.content)));
    function once(key, code, details) {
      if (!request.problems.has(key) && vLog.add("search", code, details)) request.problems.add(key);
    }
    const failure = (row) => (row.content?.type === "Err" ? row.content.content || {} : null);
    const answered = (row) => row.content?.type === "Ready" || failure(row)?.type === "EmptyContent";
    for (const [index, row] of catalogs.entries()) {
      const named = String(row.addon?.manifest?.name || "");
      const addon = named.length <= 40 && [...named].every((ch) => /[a-z0-9 .|&()'+:-]/i.test(ch)) && named.trim() ? named : "an addon";
      const err = failure(row);
      if (err && err.type !== "EmptyContent") {
        once("err" + index, "addon", {
          addon,
          errorCode: err.type === "Env" ? err.content?.code : undefined,
          error: err.type === "UnexpectedResponse" ? "UnexpectedResponse" : undefined,
        });
      } else if (timedOut && waiting.includes(row)) once("time" + index, "timeout", { addon, seconds: 10 });
    }
    const noLists = !!state && !catalogs.length;
    if (catalogs.length && (timedOut || !waiting.length) && !catalogs.some(answered)) once("none", "none");
    if (timedOut && !noLists && (!catalogs.length || waiting.length)) once("slow", "slow", { seconds: 10 });
    if (noLists) clearTimeout(request.problemTimer);
    if (!timedOut && catalogs.length && !waiting.length) {
      clearTimeout(request.problemTimer);
      if (Date.now() - request.started >= 10000) once("settled", "settled", { seconds: Math.round((Date.now() - request.started) / 1000) });
    }
  }

  async function veraReadSearch() {
    const request = veraSearchReady;
    if (!request) return null;
    const state = await core().getState("search");
    if (!(await veraProfileSettled())) return null;
    const query = state?.selected?.extra?.find(([name]) => name === "search")?.[1];
    if (request !== veraSearchReady || request.query !== query || window.__dxbi?.veraViewer?.() !== request.viewer) return null;
    if (window.veraLog) veraSearchProblems(request, state, false);
    return { ...view("search", state), request: request.id };
  }

  // Vera (REV 120): how long the open title's streams take, for the problem log
  let veraStreams = null;
  function veraTimeStreams(id) {
    veraStreams?.first?.(undefined, true);
    veraStreams?.all?.(undefined, true);
    const start = window.veraLog?.startOperation;
    veraStreams = id && start ? { id, first: start("first stream"), all: start("streams ready") } : null;
  }
  // The title just played, shown again: not something the viewer opened, so a play they asked for since goes on
  async function veraShowAfterPlaying(args) {
    veraTimeStreams(args.streamPath?.id);
    await core().dispatch({ action: "Load", args: { model: "MetaDetails", args } }, "meta_details");
    push("meta_details");
  }
  function veraReadStreams(state) {
    const groups = Array.isArray(state?.streams) ? state.streams : [];
    if (!veraStreams || state?.selected?.streamPath?.id !== veraStreams.id) return;
    if (!groups.length) { veraTimeStreams(null); return; }
    if (groups.some((g) => g.content?.type === "Ready" && g.content.content?.length)) veraStreams.first?.();
    if (groups.some((g) => ["None", "Loading"].includes(loadable(g.content)))) return;
    veraStreams.first?.(undefined, true);
    const failed = groups.every((g) => g.content?.type === "Err" && g.content.content?.type !== "EmptyContent");
    veraStreams.all?.(failed ? {} : undefined);
    veraStreams = null;
  }

  const watched = new Set();
  const due = new Map();
  const lastPushAt = new Map();
  let veraRawSearch = null; // { request, viewer } for non-veraSearch (iOS) Search staleness gating (P5-1)
  let veraRawSearchSeq = 0;

  // Leading-edge + 150 ms trailing-edge throttle: the first push for a quiet field fires immediately (0 ms)
  // while rapid bursts coalesce into a single trailing read at 150 ms.
  function push(field) {
    if (!watched.has(field) || due.has(field)) return;
    const now = Date.now();
    const elapsed = now - (lastPushAt.get(field) || 0);
    const delayMs = elapsed >= 150 ? 0 : 150 - elapsed;
    due.set(field, setTimeout(async () => {
      due.delete(field);
      lastPushAt.set(field, Date.now());
      try {
        await veraCoreBarrier;
        if (field === "search" && veraSearchLatest) {
          const data = await veraReadSearch();
          if (data && data.request === veraSearchReady?.id) send({ type: "state", field, data });
        } else {
          const rawSearch = field === "search" ? veraRawSearch : null;
          const home = field === "board" ? veraHomeLog : null;
          const range = home?.range;
          const ctxGenBefore = field === "ctx" && veraProfileSettled._c ? veraProfileSettled._c.gen : 0;
          let state;
          try { state = await core().getState(field); }
          catch (err) {
            if (home && home === veraHomeLog) veraFinishHomeLog(home, "failed", { error: err?.name });
            throw err;
          }
          if (field === "search" && rawSearch && rawSearch !== veraRawSearch) return;
          const data = view(field, state);
          if (field === "search" && rawSearch && data && typeof data === "object") {
            data.request = rawSearch.request;
            data.viewer = rawSearch.viewer;
          }
          if (field === "ctx") {
            noteCoreSelectedProfile(state, ctxGenBefore);
            pushAddons(state);
            pushRules();
          }
          if (state && home && home === veraHomeLog && range && home.range === range) veraReadHomeLog(home, data);
          send({ type: "state", field, data });
          if (field === "meta_details") veraReadStreams(state);
        }
      } catch (err) {
        log?.warn?.("[dx.bi engine] state failed", field, err);
      }
    }, delayMs));
  }

  // Subscribes to dxbi-tv.js's shared DOCUMENT_START window.onCoreEvent hub (P1-3)
  const VERA_ACCOUNT_EVENTS = new Set(VERA_ACCOUNT_EVENT_LIST);
  const onCoreEvent = (event) => {
    if (!event) return;
    if (event.name === "NewState" && Array.isArray(event.args)) {
      if (event.args.includes("ctx")) invalidateCoreSelectedProfile();
      event.args.forEach(push);
    } else if (event.name === "CoreEvent" && event.args) {
      if (event.args.event === "ProfileSwitched" || event.args.event === "UserAuthenticated") {
        veraResetHomeLog();
        invalidateCoreSelectedProfile();
        window.veraLog?.tellNative?.();
        if (event.args.event === "UserAuthenticated") { try { window.__dxbi?.phone?.veraSignedIn?.(); } catch (_) {} }
        veraSearchReady = null;
        veraRawSearchSeq += 1;
        veraRawSearch = null;
        send({ type: "state", field: "search", data: null });
        pushRules(true);
        pushAddonsFromCore(true);
        if (veraSearchLatest) ops.veraSearch(veraSearchLatest);
      }
      if (isAddonsPullResult(event.args.event, event.args.args)) {
        addonRetry.clearInFlight();
        pushAddonsFromCore();
      }
      if (VERA_ACCOUNT_EVENTS.has(event.args.event)) {
        invalidateCoreSelectedProfile();
        if (event.args.event === "UserLoggedOut" || event.args.event === "SessionDeleted") {
          addonRetry.reset();
          veraRawSearchSeq += 1;
          veraRawSearch = null;
        }
        veraRulesSnapLast = null;
        veraAddonsSnapLast = null;
        setTimeout(() => { try { window.__dxbi?.phone?.veraWatchAccount?.(); } catch (err) { log?.warn?.("[Vera] account watch", err); } }, 0);
      }
      send({ type: "event", event: event.args.event, args: event.args.args || null });
    }
  };
  if (typeof window.__veraOnCoreEvent === "function") {
    veraProfileSettled._c.events = true;
    window.__veraOnCoreEvent(onCoreEvent);
  } else {
    log?.warn?.("[dx.bi engine] can't hear Stremio's events (missing hub)");
  }

  const initialSharedResumeSync = typeof window.__veraBridge?.resumeSync === "function" ? window.__veraBridge.resumeSync : null;

  async function runResumeSync() {
    if (hub && typeof hub.safeResumeSync === "function") return hub.safeResumeSync();
    if (initialSharedResumeSync) return initialSharedResumeSync();
    const lateShared = typeof window.__veraBridge?.resumeSync === "function" && window.__veraBridge.resumeSync !== safeResumeSync
      ? window.__veraBridge.resumeSync
      : null;
    if (lateShared) return lateShared();
    return { ok: false, skipped: "unavailable", dispatched: [], failed: [] };
  }

  // ---------------------------------------------------------------------------
  // What native can ask for
  // ---------------------------------------------------------------------------
  const ops = {
    veraSearch(request) {
      clearTimeout(veraSearchLatest?.problemTimer);
      veraSearchLatest = request;
      veraSearchReady = null;
      request.started = Date.now();
      request.range = null;
      request.problems ||= new Set();
      if (window.veraLog?.enabled()) {
        request.problemTimer = setTimeout(async () => {
          if (!window.veraLog.enabled()) return;
          const asked = veraSearchReady === request
            ? await Promise.race([core().getState("search").catch(() => null), new Promise((ok) => setTimeout(() => ok(null), 2000))])
            : null;
          veraSearchProblems(request, asked || request.lastState || null, true);
        }, 10000);
      }
      const run = veraSearchQueue.then(async () => {
        await veraPlugin;
        const current = () => veraSearchLatest === request && window.__dxbi?.veraViewer?.() === request.viewer;
        if (!(await veraWaitSettled(current))) return;
        await ops.unload({ field: "search" });
        if (!current()) return;
        await ops.load({ field: "search", model: "CatalogsWithExtra", args: { extra: [["search", request.query]] } });
        if (!current()) return;
        veraSearchReady = request;
        request.range = { start: 0, end: 20 };
        await ops.loadRange({ field: "search", ...request.range });
        push("search");
      });
      veraSearchQueue = run.catch(() => {
        if (veraSearchLatest === request) window.veraLog?.add("search", "request");
      });
      return run;
    },
    watch({ fields }) {
      for (const f of fields || []) {
        if (!watched.has(f)) { watched.add(f); push(f); }
      }
    },
    async get({ field }) { await veraCoreBarrier; return view(field, await core().getState(field)); },
    async load({ field, model, args, veraSearchRequest, veraSearchViewer }) {
      if (field === "board") veraStartHomeLog();
      if (field === "meta_details") { ++veraPlaybackRequest; veraTimeStreams(args?.streamPath?.id); }
      try { window.__dxbi?.veraEnsureCore?.(); } catch (_) { /* keep going */ }
      let rawSeq = 0;
      if (field === "search") {
        rawSeq = ++veraRawSearchSeq;
        const queued = due.get("search");
        if (queued) { clearTimeout(queued); due.delete("search"); }
        veraRawSearch = null;
      }
      await core().dispatch({ action: "Load", args: args === undefined ? { model } : { model, args } }, field);
      if (field === "search" && rawSeq === veraRawSearchSeq) {
        veraRawSearch = veraSearchRequest != null ? { request: veraSearchRequest, viewer: String(veraSearchViewer || "") } : null;
      }
      push(field);
    },
    async unload({ field }) {
      if (field === "meta_details") veraTimeStreams(null);
      await core().dispatch({ action: "Unload" }, field);
    },
    async dispatch({ action, field }) { await core().dispatch(action, field); },
    async loadRange({ field, start, end }) {
      if (field === "board" && veraHomeLog && !veraHomeLog.range) {
        veraHomeLog.range = { start, end };
        veraHomeLog.rows = null;
      }
      await core().dispatch({ action: "CatalogsWithExtra", args: { action: "LoadRange", args: { start, end } } }, field);
    },
    async library({ add }) {
      const s = await core().getState("meta_details");
      const meta = s && s.metaItem && s.metaItem.content;
      if (!meta || meta.type !== "Ready") throw new Error("no title open");
      const item = meta.content;
      await core().dispatch({ action: "Ctx", args: add ? { action: "AddToLibrary", args: item } : { action: "RemoveFromLibrary", args: item.id } });
      push("meta_details");
    },
    async watched({ value, viewer }) {
      const veraViewer = veraOwner();
      const veraMayMark = veraMarker(viewer);
      const veraOpen = Promise.resolve(core().getState("meta_details")).catch(() => null);
      await markProfile.wait();
      veraMayMark();
      await core().dispatch({ action: "MetaDetails", args: { action: "MarkAsWatched", args: !!value } }, "meta_details");
      void Promise.race([veraOpen, new Promise((ok) => setTimeout(() => ok(null), 3000))]).then((o) => veraLogMark(value, o?.metaItem?.content?.content?.id, veraViewer));
      push("meta_details");
      return { ok: true, watched: !!value };
    },
    async videoWatched({ id, value, upTo, viewer }) {
      const veraViewer = veraOwner();
      const veraMayMark = veraMarker(viewer);
      const s = await core().getState("meta_details");
      const meta = s && s.metaItem && s.metaItem.content;
      if (!meta || meta.type !== "Ready") throw new Error("no title open");
      const videos = meta.content.videos || [];
      const video = videos.find((v) => v.id === id);
      let titleWatched = !!value;
      if (!video) {
        if (id !== meta.content.id) throw new Error("that isn't this title's");
        await markProfile.wait();
        veraMayMark();
        await core().dispatch({ action: "MetaDetails", args: { action: "MarkAsWatched", args: !!value } }, "meta_details");
      } else {
        const list = upTo ? videos.filter((v) => v.season === video.season && v.episode != null && v.episode <= video.episode) : [video];
        for (const v of list) {
          await markProfile.wait();
          veraMayMark();
          await core().dispatch({ action: "MetaDetails", args: { action: "MarkVideoAsWatched", args: [v, !!value] } }, "meta_details");
        }
        if (meta.content.type === "series" || id !== meta.content.id) {
          const changed = new Set(list.map((v) => v.id));
          const released = videos.filter((v) => (v.season == null || v.season > 0) && !v.upcoming);
          if (released.length > 0) {
            titleWatched = released.every((v) => (changed.has(v.id) ? !!value : !!v.watched));
          }
        }
      }
      veraLogMark(value, id, veraViewer);
      push("meta_details");
      return {
        ok: true,
        titleId: meta.content.id || id,
        titleType: meta.content.type || "",
        watched: titleWatched,
      };
    },
    async dismiss({ id }) {
      const veraViewer = veraOwner();
      await core().dispatch({ action: "Ctx", args: { action: "RewindLibraryItem", args: id } });
      await core().dispatch({ action: "Ctx", args: { action: "DismissNotificationItem", args: id } });
      if (veraStill(veraViewer)) window.veraLog?.add("library", "dismissed", { title: id, account: veraViewer.account });
    },
    async addonInstall({ transportUrl }) {
      const startCtx = await ensureAddonsUnlocked();
      const owner = profileOwnerOf(startCtx);
      const remote = await core().getState("remote_addons");
      const content = remote && remote.catalog && remote.catalog.content;
      const found = content && content.type === "Ready" ? content.content.find((a) => a.transportUrl === transportUrl) : null;
      if (!found) throw new Error("that addon isn't in the list any more");
      await ensureAddonsUnlocked(owner);
      await core().dispatch({ action: "Ctx", args: { action: "InstallAddon", args: { manifest: found.manifest, transportUrl: found.transportUrl, flags: found.flags } } });
      push("installed_addons");
      push("remote_addons");
      pushAddonsFromCore(true);
    },
    async addonUninstall({ transportUrl }) {
      const ctx = await ensureAddonsUnlocked();
      const found = ((ctx && ctx.profile && ctx.profile.addons) || []).find((a) => a.transportUrl === transportUrl);
      if (!found) throw new Error("that addon isn't installed");
      if (found.flags && found.flags.protected) throw new Error("dx.bi needs this addon");
      await core().dispatch({ action: "Ctx", args: { action: "UninstallAddon", args: found } });
      push("installed_addons");
      push("remote_addons");
      pushAddonsFromCore(true);
    },
    async addonFromUrl({ url }) {
      const transportUrl = String(url || "").trim().replace(/^stremio:\/\//, "https://");
      if (!/^https?:\/\/.+/.test(transportUrl)) throw new Error("That isn't an addon link");
      if (/^http:\/\//i.test(transportUrl)) {
        const authority = (transportUrl.slice(7).split(/[/?#]/, 1)[0] || "");
        if (!authority || authority.includes("@")) throw new Error("Remote addons must use HTTPS");
        const m = /^(\[[0-9a-f:.]+\]|[^:]+)(?::\d{1,5})?$/i.exec(authority);
        const h = (m ? m[1] : "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
        const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
        const v4Valid = !!(v4 && v4.slice(1).every((o) => Number(o) <= 255));
        const isPrivateV4 = v4Valid && (
          Number(v4[1]) === 127 ||
          Number(v4[1]) === 10 ||
          (Number(v4[1]) === 192 && Number(v4[2]) === 168) ||
          (Number(v4[1]) === 172 && Number(v4[2]) >= 16 && Number(v4[2]) <= 31) ||
          (Number(v4[1]) === 100 && Number(v4[2]) >= 64 && Number(v4[2]) <= 127)
        );
        const isLocalV6 = h === "::1" || /^f[cd][0-9a-f]{2}:/i.test(h) || /^fe[89ab][0-9a-f]:/i.test(h);
        const isSingleLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(h) && !/^\d+$/.test(h) && !/^0x[0-9a-f]+$/i.test(h);
        const isLocal = h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || isPrivateV4 || isLocalV6 || isSingleLabel;
        if (!h || !isLocal) throw new Error("Remote addons must use HTTPS");
      }
      const startCtx = await ensureAddonsUnlocked();
      const owner = profileOwnerOf(startCtx);
      await core().dispatch({ action: "Load", args: { model: "AddonDetails", args: { transportUrl } } }, "addon_details");
      for (let i = 0; i < 60; i++) {
        const s = await core().getState("addon_details");
        const remote = s && s.remoteAddon && s.remoteAddon.content;
        if (remote && remote.type === "Ready") {
          await ensureAddonsUnlocked(owner);
          await core().dispatch({ action: "Ctx", args: { action: "InstallAddon", args: remote.content } });
          push("installed_addons");
          pushAddonsFromCore(true);
          return remote.content.manifest && remote.content.manifest.name;
        }
        if (remote && remote.type === "Err") throw new Error("Couldn't load an addon from that link");
        await new Promise((r) => setTimeout(r, 250));
      }
      throw new Error("The addon didn't answer");
    },
    async updateSettings({ changes }) {
      const ctx = await core().getState("ctx");
      const settings = (ctx && ctx.profile && ctx.profile.settings) || {};
      await core().dispatch({ action: "Ctx", args: { action: "UpdateSettings", args: Object.assign({}, settings, changes) } });
      push("ctx");
    },
    // (token: what link.stremio.com hands the TV once a phone has said yes to its code)
    async signIn({ email, password, token }) {
      const who = token ? { type: "LoginWithToken", token } : { type: "Login", email, password };
      await core().dispatch({ action: "Ctx", args: { action: "Authenticate", args: who } });
    },
    async signOut() {
      // (Vera: from now nothing the app records belongs to the account signing out, REV 65 review)
      try { window.__veraProblemAccount?.(""); } catch (_) { /* an older app */ }
      try { window.__dxbi?.phone?.veraSignOut?.(); } catch (_) { /* Vera: REV 88 */ }
      ++veraPlaybackRequest;
      veraSearchReady = veraSearchLatest = null;
      veraRulesSnapLast = null;
      veraAddonsSnapLast = null;
      send({ type: "state", field: "search", data: null });
      send({ type: "addons", data: null });
      send({ type: "rules", data: null });
      try {
        await core().dispatch({ action: "Ctx", args: { action: "Logout" } });
      } catch (err) {
        try { window.__veraProblemAccount?.(window.veraLog?.account?.() || ""); } catch (_) { /* an older app */ }
        throw err;
      }
    },
    // (veraCastAuto: Vera picked the stream for the TV, so the viewer isn't asked for the subtitles either)
    async play({ link, fromStart, nextToken, target, viewer, savedReplay, veraCastAuto, manual }) {
      if (!/^#\/player\//.test(link || "")) throw new Error("not a player link");
      if (viewer != null && viewer !== window.__dxbi?.veraViewer?.()) return false;
      if (window.__dxbiTv.playCalledOff(nextToken)) return false;
      if (savedReplay && !window.__dxbiTv.canReplaySaved()) return false;
      const asked = link;
      link = window.__dxbiTv.playHash(link);
      const request = ++veraPlaybackRequest;
      const start = () => {
        window.__dxbiTv.playRoute(link, nextToken, target, savedReplay, { fromStart: !!fromStart, resume: null, ...(typeof manual === "boolean" ? { manual } : {}), ...(target === "Cast" && veraCastAuto === true ? { veraCastAuto: true } : {}) });
        return true;
      };
      // (AdultSafetySpec.lean, start: at once while the page's own yes to this link still holds, for this viewer and their
      // 18+ setting now; else the link is checked again. A plugin without the check: as before)
      const dx = window.__dxbi;
      if (typeof dx?.veraLinkVerdict !== "function" || dx.veraLinkHolds?.(asked) === true) return start();
      const who = dx.veraViewer?.();
      const account = dx.veraResumeGeneration?.();
      let timer;
      let verdict;
      try {
        verdict = await Promise.race([
          Promise.resolve().then(() => dx.veraLinkVerdict(asked)),
          new Promise((resolve) => { timer = setTimeout(() => resolve("unavailable"), playCheckMs); }),
        ]);
      } catch (_) { verdict = "unavailable"; }
      finally { clearTimeout(timer); }
      if (request !== veraPlaybackRequest || who !== window.__dxbi?.veraViewer?.() ||
          account !== window.__dxbi?.veraResumeGeneration?.() || window.__dxbiTv.playCalledOff(nextToken) ||
          (savedReplay && !window.__dxbiTv.canReplaySaved())) return false;
      if (verdict === "allow" && dx.veraLinkHolds?.(asked) !== false) return start();
      return veraAdultDenial(verdict === "deny" ? "deny" : "unavailable");
    },
    async veraResume({ link, type, id, nextToken, viewer = window.__dxbi?.veraViewer?.(), videoId }) {
      const superseded = { ok: false, routeBad: false, superseded: true };
      const trace = (answer, why, remote = false) => {
        try {
          const vid = String(videoId || id || "").slice(0, 60);
          const outcome = answer.ok ? "launch" : answer.superseded ? "superseded" : answer.handled ? "fallback" : "routeBad";
          window.__dxbi?.note?.(`[vera:resume] ${JSON.stringify({ step: "engine", id: vid, outcome, why })}`);
          if (remote) window.veraLog?.add?.("player", "resume", { title: vid, pickHow: "resume", pickReason: why });
        } catch (_) { /* a diagnostic never stands in the way */ }
        return answer;
      };
      if (!/^#\/player\//.test(link || "")) return trace({ ok: false, routeBad: true }, "corrupt");
      if (viewer == null || viewer !== window.__dxbi?.veraViewer?.()) return trace(superseded, "superseded", true);
      if (window.__dxbiTv.playCalledOff(nextToken)) return trace(superseded, "superseded", true);
      if (typeof window.__dxbiTv.playRoute !== "function") return trace({ ok: false, routeBad: true }, "none");
      link = window.__dxbiTv.playHash(link);
      const request = ++veraPlaybackRequest;
      window.__dxbiTv.clearResume?.();
      const accountGen = window.__dxbi?.veraResumeGeneration?.();
      try { window.__dxbi?.phone?.veraCalledOff?.(); } catch (_) { /* nothing was kept */ }
      const from = (window.location || location).hash;
      // (P0-A #3: a plugin without the check never plays a route unchecked: the app falls back to the usual pick)
      const hidden = typeof window.__dxbi?.phone?.veraLinkHidden === "function"
        ? await window.__dxbi.phone.veraLinkHidden(link, videoId, { type, id })
        : "transient";
      if (request !== veraPlaybackRequest || viewer !== window.__dxbi?.veraViewer?.() ||
          accountGen !== window.__dxbi?.veraResumeGeneration?.() || from !== (window.location || location).hash) return trace(superseded, "superseded");
      if (window.__dxbiTv.playCalledOff(nextToken)) return trace(superseded, "superseded");
      const resume = { link, type, id, videoId, nextToken, viewer, ...(accountGen == null ? {} : { accountGen }) };
      if (hidden === "settings" || hidden === "transient") {
        window.__dxbiEngine.veraResumeFailed({ ...resume, transient: true });
        return trace({ ok: false, routeBad: false, handled: true, ...(hidden === "transient" ? { transient: true } : {}) }, hidden);
      }
      if (hidden) { window.__dxbiEngine.veraResumeFailed(resume); return trace({ ok: false, routeBad: true, handled: true }, "routeBad"); }
      window.__dxbiTv.playRoute(link, nextToken, undefined, undefined, { fromStart: false, resume });
      return trace({ ok: true }, "ok");
    },
    // dx.bi's own features (window.__dxbi)
    async dx({ method, args, viewer }) {
      const path = String(method || "").split(".");
      const veraUntil = Date.now() + 15000;
      const signedIn = () => { try { return JSON.parse(localStorage.getItem("profile")).auth.user._id || ""; } catch (_) { return ""; } };
      const asker = viewer != null && !window.__dxbi ? signedIn() : "";
      if (!window.__dxbi) {
        // Guard typeof so legacy sliced VM tests that eval `dx` alone still fall back to polling.
        if (typeof veraDxbiReady !== "undefined") {
          let timer;
          await Promise.race([
            veraDxbiReady,
            new Promise((r) => { timer = setTimeout(r, Math.max(0, veraUntil - Date.now())); }),
          ]);
          clearTimeout(timer);
        } else {
          while (!window.__dxbi && Date.now() < veraUntil) await new Promise((r) => setTimeout(r, 50));
        }
      }
      if (!window.__dxbi || Date.now() > veraUntil) throw new Error(`dx.bi didn't load in time for ${method}`);
      let owner = window.__dxbi;
      for (const part of path.slice(0, -1)) owner = owner && owner[part];
      const fn = owner && owner[path[path.length - 1]];
      if (typeof fn !== "function") throw new Error(`dx.bi has no ${method}`);
      const checkViewer = () => {
        if (viewer != null && window.__dxbi?.veraViewer?.() !== viewer) throw new Error("Profile changed");
      };
      checkViewer();
      // (two accounts can both have a viewer "main")
      if (asker && signedIn() !== asker) throw new Error("Profile changed");
      const account = window.__dxbi.veraResumeGeneration?.();
      if (viewer != null && !(await veraProfileSettled())) throw new Error("Profile changed");
      checkViewer();
      if (viewer != null && account !== window.__dxbi.veraResumeGeneration?.()) throw new Error("Profile changed");
      const result = await fn.apply(owner, args || []);
      checkViewer();
      veraRulesChanged();
      const phone = veraPhone();
      const list = VERA_LISTS[method];
      const visible = list && phone && typeof phone.veraKeep === "function" && result != null ? await list(result, (items, type) => phone.veraKeep(items, type)) : result;
      checkViewer();
      return visible;
    },
    route() { return window.location.hash; },
    veraPing({ ms }) { return { paused: window.veraLog?.pausedOf?.(Number(ms) || 0) || 0 }; },
    veraTimings({ list, account, id, notes }) { return !!window.veraLog?.timedBatch?.(list, account, id, notes); },
    resumeSync() { return runResumeSync(); },
    go({ hash }) {
      if (!/^#\//.test(hash || "")) throw new Error("not a page address");
      // Vera: as the page starts, the app parks it. A playback being picked up (playback.js resumePlayback: Android closed
      // Vera or restarted the page meanwhile) has it at the player's address by then: moved away, its place was lost
      if (hash === "#/dxbi" && window.__veraBridge?.tv?.holdsPage?.()) return;
      ++veraPlaybackRequest;
      window.location.hash = hash;
    },
    async settings() { await veraPlugin; return window.__dxbiTv && window.__dxbiTv.settings ? window.__dxbiTv.settings() : []; },
    async saveSetting({ key, value }) { await window.__dxbiTv.saveSetting(key, value); },
  };

  // Vera (REV 67): a title marked watched or not, for the problem log
  function veraOwner() { return { viewer: window.__dxbi?.veraViewer?.() || "", account: window.veraLog?.account?.() ?? "" }; }
  function veraStill(owner) { const cur = veraOwner(); return cur.viewer === owner.viewer && cur.account === owner.account; }
  // Asked right before each write to the library: still the viewer who asked ([viewer], from an app that names one), on the
  // same account, with Stremio on their profile. Throws when not: nothing after it is written (PlaybackProgressSpec, markEach)
  function veraMarker(viewer) {
    const now = () => window.__dxbi?.veraViewer?.() || "";
    const account = () => window.__dxbi?.veraResumeGeneration?.();
    const who = viewer ?? now(), whose = account();
    const same = () => now() === who && account() === whose;
    if (same() && window.__dxbi?.veraViewerProfile?.()) markProfile.watch();
    return () => {
      if (!same() || !markProfile.settled(window.__dxbi?.veraViewerProfile?.())) throw new Error("Profile changed");
    };
  }
  function veraLogMark(value, id, owner) {
    try {
      if (id && veraStill(owner)) window.veraLog?.add("library", value ? "watched" : "unwatched", { title: id, account: owner.account });
    } catch (_) { /* only the log */ }
  }
  const engine = (window.__dxbiEngine = {
    veraRepush(fields) { for (const f of Array.isArray(fields) ? fields : [...watched]) push(f); },
    veraViewOf(field, state) { return view(field, state); },
    veraVerdict(type, id) { const phone = veraPhone(); return phone ? phone.veraVerdict(type, id) : null; },
    veraPushRules: pushRules,
    veraSynced(keys) {
      const list = (Array.isArray(keys) ? keys : []).filter((k) => typeof k === "string" && /^(forYou|veraMoods):[\w-]{1,40}$/.test(k)).slice(0, 20);
      if (list.length) send({ type: "event", event: "VeraSynced", args: { keys: list } });
    },
    veraPushAddons: pushAddonsFromCore,
    veraResendSideChannels() {
      veraRulesSnapLast = null;
      veraAddonsSnapLast = null;
      pushRules(true);
      pushAddonsFromCore(true);
    },
    resumeSync: runResumeSync,
    async handle({ id, op, args, at }) {
      try { window.veraLog?.arrived?.(at); } catch (_) { /* only the log */ }
      const timed = op !== "veraTimings" && op !== "veraPing";
      const startedAt = globalThis.performance?.now?.();
      let finishTiming;
      try { if (timed) finishTiming = window.veraLog?.startOperation?.(op, args); } catch (_) { /* only the log */ }
      let failure;
      try {
        if (op !== "veraPing") await coreReady;
        if (!ops[op]) throw new Error(`unknown op ${op}`);
        const data = await ops[op](args || {});
        if (id) send({ type: "reply", id, ok: true, data: data === undefined ? null : data });
      } catch (err) {
        failure = err || {};
        if (id) send({ type: "reply", id, ok: false, error: String((err && err.message) || err) });
      } finally {
        try { if (finishTiming) finishTiming(failure); else if (timed) window.veraLog?.endedOperation?.(op, args, startedAt, failure); } catch (_) { /* only the log */ }
      }
    },
    views,
    veraPickFailed(videoId) { send({ type: "event", event: "VeraPickFailed", args: { videoId: videoId || "" } }); },
    veraResumeFailed(r) {
      send({
        type: "event",
        event: "VeraResumeFailed",
        args: {
          type: r?.type || "",
          id: r?.id || "",
          videoId: r?.videoId,
          viewer: r?.viewer,
          nextToken: r?.nextToken || 0,
          link: r?.link,
          ...(r?.transient ? { transient: true } : {}),
        },
      });
    },
    // The player closed (dxbi-tv.js): the title's page moves on to the episode it was on, or to the one after it
    async afterPlaying(videoId, finished, title) {
      try {
        await coreReady;
        let s = await core().getState("meta_details");
        // (Play Next finds its stream on the title's page, and Stremio unloads that title once the page is left: its
        // details are asked for again, or the phone's page would have none. A film has no next one, and its video is
        // the title itself.)
        if (title?.type && title.id && title.id !== videoId && s && !s.selected) {
          const request = (resource, id) => ({ resource, type: title.type, id, extra: [] });
          await veraShowAfterPlaying({ metaPath: request("meta", title.id), streamPath: finished ? null : request("stream", videoId), guessStream: false });
          for (let i = 0; finished && i < 40; i++) {
            s = await core().getState("meta_details");
            const type = s?.metaItem?.content?.type;
            if (s?.selected?.metaPath?.id !== title.id || type === "Ready" || type === "Err") break;
            await new Promise((r) => setTimeout(r, 250));
          }
        }
        const meta = s && s.metaItem && s.metaItem.content;
        const sel = s && s.selected;
        if (!meta || meta.type !== "Ready" || !sel || !sel.metaPath) return;
        const videos = meta.content.videos || [];
        const i = videos.findIndex((v) => v.id === videoId);
        if (i < 0 || videos[i].season == null) return;
        const ts = Date.now();
        const out = (v) => !v.released || Date.parse(v.released) <= ts;
        const target = finished ? videos.slice(i + 1).find((v) => v.season > 0 && out(v)) : videos[i];
        log?.info?.("[dx.bi engine] after playing", videoId, finished, "→", target && target.id, "(picked:", sel.streamPath && sel.streamPath.id, ")");
        if (!target || (sel.streamPath && sel.streamPath.id === target.id)) return;
        const streamPath = { resource: "stream", type: sel.metaPath.type, id: target.id, extra: [] };
        await veraShowAfterPlaying({ metaPath: sel.metaPath, streamPath, guessStream: false });
      } catch (err) {
        log?.warn?.("[dx.bi engine] couldn't pick the next episode", err);
      }
    },
  });

  const safeResumeSync = initialSharedResumeSync || (() => runResumeSync());
  window.__veraBridge = Object.assign(window.__veraBridge || { version: BRIDGE_VERSION }, {
    engine,
    resumeSync: safeResumeSync,
  });
  window.__veraResumeSync = safeResumeSync;

  coreReady.then(() => send({ type: "ready" }));

  return engine;
}
