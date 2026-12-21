// Deep Core Event Hub & Readiness Seam for Stremio's WASM Core (window.core / window.onCoreEvent).
// Shared by dxbi-tv.js, dxbi-engine.js, and future headless /engine.html (Track B Phase 2/3).
//
// Invariants preserved:
// - P1-2: prefer live (patched) window.core while keeping the last working getState/dispatch refs
// - P1-3: DOCUMENT_START window.onCoreEvent multicast hub that preserves Stremio's own handler,
//         exposes window.__veraOnCoreEvent(fn) => unsubscribe, and fans out CoreEvent to window.__veraCoreEvents
// - W-1: listens for __veraCoreReady hook AND falls back to polling for window.core.getState
// - Phase 3 seam: rate-limited, auth- and profile-settled-guarded resumeSync() dispatching the 5 Stremio focus Ctx actions

import { CORE_RESUME_SYNC_ACTIONS } from "./contract.js";

const DEFAULT_RESUME_INTERVAL_MS = 30000;
const RECONNECT_FLAP_MS = 10000;
const ACCOUNT_RESET_EVENTS = new Set(["UserLoggedOut", "SessionDeleted", "UserAuthenticated"]);

export function createCoreHub(window = globalThis, {
  pollMs = 100,
  setTimeout = globalThis.setTimeout,
  clearTimeout = globalThis.clearTimeout,
  now = () => Date.now(),
  console: log = globalThis.console,
} = {}) {
  // Stremio Web v6 exposes Core on window.core: prefer live (patched) window.core and keep the last working reference (P1-2)
  const permanent = (window.__permanentCore = window.__permanentCore || { getState: null, dispatch: null });
  const rememberCore = (value) => {
    if (typeof value?.getState === "function") permanent.getState = (...args) => value.getState(...args);
    if (typeof value?.dispatch === "function") permanent.dispatch = (...args) => value.dispatch(...args);
  };
  rememberCore(window.core);

  function core() {
    rememberCore(window.core);
    return { ...permanent };
  }

  function liveCore() {
    rememberCore(window.core);
    return window.core || null;
  }

  // Shared DOCUMENT_START window.onCoreEvent hub (P1-3): runs before concatenated dxbi-engine.js,
  // preserves pageHandler, exposes window.__veraOnCoreEvent(fn) => unsubscribe, and fans out CoreEvent
  // to window.__veraCoreEvents.
  if (typeof window.__veraOnCoreEvent !== "function") {
    const coreEventListeners = new Set();
    const existingCoreEventHandler = window.onCoreEvent;
    let pageCoreEventHandler = typeof existingCoreEventHandler === "function" ? existingCoreEventHandler : null;
    const coreEventHub = (event) => {
      if (event && event.name === "CoreEvent" && event.args &&
          event.args.event === "StorageRecovered" && Array.isArray(event.args.args?.keys) && event.args.args.keys.length) {
        window.__veraStorageRecovered = event.args.args.keys.filter((k) => typeof k === "string");
      }
      if (pageCoreEventHandler) {
        try { pageCoreEventHandler.call(window, event); } catch (err) { log?.warn?.("[Vera] page core event handler", err); }
      }
      for (const fn of [...coreEventListeners]) {
        try { fn(event); } catch (err) { log?.warn?.("[Vera] core event listener", err); }
      }
      if (event && event.name === "CoreEvent" && event.args) {
        const unwrapped = { event: event.args.event, args: event.args.args || null };
        for (const listener of [...(window.__veraCoreEvents || [])]) {
          try { listener(unwrapped); } catch (err) { log?.warn?.("[Vera] core event listener", err); }
        }
      }
    };
    window.__veraOnCoreEvent = (fn) => {
      if (typeof fn !== "function") return () => {};
      coreEventListeners.add(fn);
      return () => { coreEventListeners.delete(fn); };
    };
    try {
      Object.defineProperty(window, "onCoreEvent", {
        configurable: true,
        get() { return coreEventHub; },
        set(handler) { if (handler !== coreEventHub) pageCoreEventHandler = typeof handler === "function" ? handler : null; },
      });
    } catch (err) {
      log?.warn?.("[dx.bi TV] can't install core event hub", err);
    }
  }

  // W-1 + fallback readiness promise: resolves as soon as window.core.getState is available
  let readyResolved = false;
  let resolveReady;
  const coreReady = new Promise((resolve) => {
    resolveReady = () => {
      if (readyResolved) return;
      readyResolved = true;
      rememberCore(window.core);
      resolve();
    };
  });

  if (window.core && typeof window.core.getState === "function") {
    resolveReady();
  } else {
    const prevReadyHook = typeof window.__veraCoreReady === "function" ? window.__veraCoreReady : null;
    window.__veraCoreReady = (...args) => {
      if (prevReadyHook) {
        try { prevReadyHook(...args); } catch (_) { /* ignore */ }
      }
      if (window.core && typeof window.core.getState === "function") resolveReady();
    };
    const look = () => {
      if (readyResolved) return;
      if (window.core && typeof window.core.getState === "function") {
        resolveReady();
        return;
      }
      if (typeof setTimeout === "function") setTimeout(look, pollMs);
    };
    look();
  }

  const lastSyncByProfile = new Map();
  let lastSyncAt = 0;
  let lastAccountId = "";
  let resetEpoch = 0;
  let resumeInFlight = null;
  let pendingForced = false;
  let pendingForcedPromise = null;
  let onlineTimer = null;

  function resetResumeSync() {
    resetEpoch += 1;
    lastSyncByProfile.clear();
    lastSyncAt = 0;
    lastAccountId = "";
    pendingForced = false;
    pendingForcedPromise = null;
    if (onlineTimer != null) {
      try { if (typeof clearTimeout === "function") clearTimeout(onlineTimer); } catch (_) { /* ignore */ }
      onlineTimer = null;
    }
  }

  if (typeof window.__veraOnCoreEvent === "function") {
    window.__veraOnCoreEvent((event) => {
      if (event && event.name === "CoreEvent" && ACCOUNT_RESET_EVENTS.has(event.args?.event)) {
        resetResumeSync();
      }
    });
  }

  function isOnline() {
    return typeof window.navigator === "undefined" || window.navigator?.onLine !== false;
  }

  function selectedProfileOf(ctx) {
    return (Array.isArray(ctx?.userProfiles) ? ctx.userProfiles : []).find((p) => p?.selected) || null;
  }

  // (REV 53: Vera's viewer and Stremio's selected profile must agree before dispatching focus syncs.)
  function isProfileSettled(ctx) {
    const want = window.__dxbi?.veraViewerProfile?.() || "";
    if (!want) return true;
    const selected = selectedProfileOf(ctx);
    return !selected || selected._id === want;
  }

  function profileIdentityOf(ctx) {
    const accountId = String(ctx?.profile?.auth?.user?._id || "");
    const viewerId = String(window.__dxbi?.veraViewer?.() || "anon");
    const selected = selectedProfileOf(ctx);
    const stremioId = String(window.__dxbi?.veraViewerProfile?.() || selected?._id || "");
    return { accountId, viewerId, stremioId, key: `${accountId}:${viewerId}:${stremioId}` };
  }

  /**
   * Single foreground/reconnect sync implementation dispatching Stremio's 5 focus Ctx actions.
   * Mirrors `vera/proofs/ResumeSyncSpec.lean`:
   * - Repushes Continue Watching before the 30 s per-profile throttle so local progress appears promptly.
   * - Enforces signed-out, unsettled-profile, and in-flight guards; resets cooldowns on account change/sign-out.
   * - Skips PullNotifications while offline; opportunistically reloads an Err streaming server on non-iOS only.
   */
  async function resumeSync({ minIntervalMs = DEFAULT_RESUME_INTERVAL_MS, force = false, wait = false, isSettled = null } = {}) {
    // (REV 67: Home's Continue Watching read again from Stremio's core each time, even when rate-limited)
    try { window.__dxbiEngine?.veraRepush?.(["continue_watching_preview"]); } catch (_) { /* the sync below still runs */ }
    if (!wait) {
      const c = liveCore();
      if (!c || typeof c.getState !== "function" || typeof c.dispatch !== "function") {
        return { ok: false, skipped: "not-ready", dispatched: [], failed: [] };
      }
    }
    if (resumeInFlight) {
      if (!force) return resumeInFlight;
      // Forced reconnect arriving during an in-flight run queues a follow-up instead of joining a non-forced run;
      // attach to both fulfillment and rejection so a thrown in-flight run never wedges the queue.
      if (!pendingForcedPromise) {
        const queuedEpoch = resetEpoch;
        pendingForced = true;
        let queuedPromise = null;
        const followUp = () => {
          if (pendingForcedPromise === queuedPromise) pendingForcedPromise = null;
          if (!pendingForced || queuedEpoch !== resetEpoch) {
            return { ok: false, skipped: "signed-out", dispatched: [], failed: [] };
          }
          pendingForced = false;
          if (!isOnline()) return { ok: false, skipped: "offline", dispatched: [], failed: [] };
          return resumeSync({ minIntervalMs, force: true, wait, isSettled });
        };
        queuedPromise = resumeInFlight.then(followUp, followUp);
        pendingForcedPromise = queuedPromise;
      }
      return pendingForcedPromise;
    }
    const runEpoch = resetEpoch;
    const run = (async () => {
      if (wait) await coreReady;
      if (runEpoch !== resetEpoch) {
        return { ok: false, skipped: "signed-out", dispatched: [], failed: [] };
      }
      const c = liveCore();
      if (!c || typeof c.getState !== "function" || typeof c.dispatch !== "function") {
        return { ok: false, skipped: "not-ready", dispatched: [], failed: [] };
      }
      if (typeof isSettled === "function") {
        const settled = await Promise.resolve().then(() => isSettled()).catch(() => false);
        if (!settled) return { ok: false, skipped: "unsettled", dispatched: [], failed: [] };
      }
      let ctx;
      try {
        ctx = await c.getState("ctx");
      } catch (err) {
        return { ok: false, skipped: "ctx-error", error: String(err?.message || err), dispatched: [], failed: [] };
      }
      if (runEpoch !== resetEpoch) {
        return { ok: false, skipped: "signed-out", dispatched: [], failed: [] };
      }
      if (!ctx?.profile?.auth?.user) {
        resetResumeSync();
        return { ok: false, skipped: "signed-out", dispatched: [], failed: [] };
      }
      if (!isProfileSettled(ctx)) {
        return { ok: false, skipped: "unsettled", dispatched: [], failed: [] };
      }
      const { accountId, stremioId, key } = profileIdentityOf(ctx);
      if (lastAccountId && accountId !== lastAccountId) {
        resetResumeSync();
      }
      const ts = now();
      const lastAt = lastSyncByProfile.get(key) || 0;
      if (!force && lastAt > 0 && ts - lastAt < minIntervalMs) {
        return { ok: false, skipped: "rate-limited", dispatched: [], failed: [] };
      }
      lastSyncByProfile.set(key, ts);
      lastSyncAt = ts;
      lastAccountId = accountId;
      const online = isOnline();
      const dispatched = [];
      const failed = [];
      for (const entry of CORE_RESUME_SYNC_ACTIONS) {
        if (!online && entry.name === "PullNotifications") continue;
        try {
          await c.dispatch(entry.action);
          dispatched.push(entry.name);
        } catch (err) {
          failed.push({ name: entry.name, error: String(err?.message || err) });
        }
      }
      if (dispatched.includes("SyncLibraryWithAPI")) {
        try { window.__dxbi?.veraNoteLibrarySync?.(stremioId, ts); } catch (_) { /* best-effort */ }
      }
      // (P6-4c: opportunistically reload an Err streaming server on non-iOS devices when freshening;
      // fire-and-forget so it does not hold resumeInFlight open)
      if (!window.__dxbiIos) {
        try {
          Promise.resolve(c.getState("streaming_server")).then((ss) => {
            if (ss && ss.settings && ss.settings.type === "Err") {
              try { Promise.resolve(c.dispatch({ action: "StreamingServer", args: { action: "Reload" } })).catch(() => {}); } catch (_) { /* best-effort */ }
            }
          }).catch(() => {});
        } catch (_) { /* best-effort */ }
      }
      return { ok: failed.length === 0, skipped: null, dispatched, failed };
    })();
    const tracked = run.finally(() => {
      if (resumeInFlight === tracked) resumeInFlight = null;
    });
    resumeInFlight = tracked;
    return tracked;
  }

  // (REV 67: back online on phone or TV, re-sync with a 10 s flap guard and bypass the 30 s per-profile cooldown
  // so a reconnect 10-29 s after an offline freshen is never silently skipped. Browser "online" events stay
  // bounded by the 10 s flap window plus signed-out/unsettled guards; safeResumeSync itself strips all caller options.)
  if (!window.__veraOnlineResumeSync && typeof window.addEventListener === "function") {
    window.__veraOnlineResumeSync = true;
    const onOnline = () => {
      if (onlineTimer != null) return;
      const go = () => {
        onlineTimer = null;
        if (!isOnline()) return;
        const left = lastSyncAt > 0 ? RECONNECT_FLAP_MS - (now() - lastSyncAt) : 0;
        if (left > 0) {
          if (typeof setTimeout === "function") onlineTimer = setTimeout(go, left);
          return;
        }
        void resumeSync({ force: true }).catch((err) => log?.warn?.("[Vera] reconnect sync", err));
      };
      const wait = lastSyncAt > 0 ? RECONNECT_FLAP_MS - (now() - lastSyncAt) : 0;
      if (wait <= 0) go();
      else if (typeof setTimeout === "function") onlineTimer = setTimeout(go, wait);
    };
    window.addEventListener("online", onOnline);
  }

  // Public page-safe wrapper: ignores any caller-supplied options (cannot bypass rate limit or settled guard).
  const safeResumeSync = () => resumeSync();

  return {
    core,
    liveCore,
    coreReady,
    isReady: () => readyResolved,
    onCoreEvent: (fn) => window.__veraOnCoreEvent(fn),
    resumeSync,
    safeResumeSync,
    resetResumeSync,
    permanent,
  };
}
