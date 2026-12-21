// Track B P2-2: retries PullAddonsFromAPI when a signed-in profile settles with no addons
// (mirrors vera/proofs/TrackBSpec.lean §6). Shared by the phone engine (engine-rpc.js) and the
// computer's bridge (desktop-bridge.js): each reads Core its own way and hands the state in.
// Bounded to ADDON_RETRY_DELAYS_MS.length tries; stops immediately on addons arriving, sign-out,
// or profileOwnerOf(ctx) change.

// Bounded backoff schedule (e.g. flaky mobile data drop during ProfileSwitched or cold start).
export const ADDON_RETRY_DELAYS_MS = [2000, 8000, 30000];
// Watchdog clearing the in-flight mark if Core drops a PullAddonsFromAPI result without emitting
// an event (exceeds Core's 60 s WebEnv::fetch timeout).
export const ADDON_RETRY_INFLIGHT_TIMEOUT_MS = 65000;

const hasAuthOf = (c) => !!(c && c.profile && c.profile.auth && c.profile.auth.key);
const addonsEmptyOf = (c) => !Array.isArray(c?.profile?.addons) || c.profile.addons.length === 0;

// Who the addons belong to: the account and the Stremio profile chosen in it
export const profileOwnerOf = (c) => {
  const auth = c?.profile?.auth;
  const selected = Array.isArray(c?.userProfiles) ? c.userProfiles.find((p) => p?.selected) : null;
  return `${auth?.key || ""}|${auth?.user?._id || ""}|${selected?._id || ""}`;
};

// The core event saying a PullAddonsFromAPI ended, one way or the other
export const isAddonsPullResult = (event, args) =>
  event === "AddonsPulledFromAPI" || event === "UserAddonsLocked" ||
  (event === "Error" && args?.source?.event === "AddonsPulledFromAPI");

/**
 * @param core      () => Stremio's core ({ getState, dispatch })
 * @param barrier   () => promise that settles once Core may be read
 * @param settledOf (ctxState) => boolean: the profile Vera wants is the one loaded
 * @param recheck   () => read ctx again and hand it to observe()
 * @param onEmpty   (attempts) => void: every retry came back empty (once per owner)
 */
export function createAddonRetry({ core, barrier, settledOf, recheck, onEmpty, setTimeout, clearTimeout }) {
  const state = { owner: null, attempts: 0, timer: null, inFlight: false, inFlightTimer: null, loggedOwner: null };

  function cancelTimer() {
    if (state.timer != null) {
      try { clearTimeout(state.timer); } catch (_) { /* ignore */ }
      state.timer = null;
    }
  }

  function clearInFlight() {
    state.inFlight = false;
    if (state.inFlightTimer != null) {
      try { clearTimeout(state.inFlightTimer); } catch (_) { /* ignore */ }
      state.inFlightTimer = null;
    }
  }

  function reset() {
    cancelTimer();
    clearInFlight();
    state.owner = null;
    state.attempts = 0;
  }

  function observe(ctxState, settled) {
    if (!ctxState) return;
    const hasAuth = hasAuthOf(ctxState);
    const addonsEmpty = addonsEmptyOf(ctxState);
    const currentOwner = profileOwnerOf(ctxState);
    if (!hasAuth || !addonsEmpty) {
      reset();
      state.loggedOwner = null;
      return;
    }
    if (!settled) {
      if (state.owner === currentOwner) {
        cancelTimer();
      } else {
        reset();
      }
      return;
    }
    if (state.owner !== currentOwner) {
      cancelTimer();
      clearInFlight();
      state.owner = currentOwner;
      state.attempts = 0;
    }
    if (state.timer != null || state.inFlight) return;
    if (state.attempts >= ADDON_RETRY_DELAYS_MS.length) {
      if (state.loggedOwner !== currentOwner) {
        state.loggedOwner = currentOwner;
        try { onEmpty?.(state.attempts); } catch (_) { /* ignore */ }
      }
      return;
    }
    const scheduledOwner = currentOwner;
    const delay = ADDON_RETRY_DELAYS_MS[state.attempts];
    if (typeof setTimeout === "function") {
      state.timer = setTimeout(() => {
        state.timer = null;
        void fire(scheduledOwner);
      }, delay);
    }
  }

  async function fire(scheduledOwner) {
    try {
      await barrier();
      const c = core();
      if (!c || typeof c.getState !== "function" || typeof c.dispatch !== "function") {
        reset();
        return;
      }
      const ctxState = await c.getState("ctx");
      const currentOwner = profileOwnerOf(ctxState);
      const hasAuth = hasAuthOf(ctxState);
      const addonsEmpty = addonsEmptyOf(ctxState);
      const settled = !!ctxState && !!settledOf(ctxState);
      const canDispatch = state.owner === scheduledOwner &&
        !state.inFlight &&
        currentOwner === scheduledOwner &&
        hasAuth &&
        settled &&
        addonsEmpty &&
        state.attempts < ADDON_RETRY_DELAYS_MS.length;
      if (!canDispatch) {
        if (!hasAuth || !addonsEmpty || currentOwner !== scheduledOwner || state.owner !== scheduledOwner) {
          reset();
        }
        return;
      }
      state.attempts += 1;
      clearInFlight();
      state.inFlight = true;
      if (typeof setTimeout === "function") {
        state.inFlightTimer = setTimeout(() => {
          state.inFlightTimer = null;
          if (!state.inFlight || state.owner !== scheduledOwner) return;
          state.inFlight = false;
          void recheck();
        }, ADDON_RETRY_INFLIGHT_TIMEOUT_MS);
      }
      try {
        await c.dispatch({ action: "Ctx", args: { action: "PullAddonsFromAPI" } });
      } catch (_) {
        clearInFlight();
        // Re-evaluate backoff if dispatch threw synchronously/rejected before Core emitted an event.
        await recheck();
      }
    } catch (_) {
      clearInFlight();
    }
  }

  return { observe, clearInFlight, reset };
}
