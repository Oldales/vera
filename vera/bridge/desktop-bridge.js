// The computer app's half of Vera's bridge: the same core event hub, reconnect sync and empty-addons
// retry as the phone and TV (core-hub.js, addon-retry.js), run by app/src/preload/index.ts before
// Stremio's own scripts. There is no native player or engine on a computer, so window.__veraBridge
// carries neither `tv` nor `engine`.
//
// Coming back to the window needs nothing here: the computer's page is a visible one, so Stremio's own
// `focus` listener (stremio-web src/App/App.js) already sends the five sync actions. Reconnecting does not.

import { createAddonRetry, isAddonsPullResult } from "./addon-retry.js";
import { BRIDGE_VERSION } from "./contract.js";
import { createCoreHub } from "./core-hub.js";
import { keepNewestPage } from "./page-history.js";
import { addonsSettled } from "./views.js";

export function bootDesktopBridge({
  win: window = globalThis,
  mini = false,
  setTimeout = globalThis.setTimeout,
  clearTimeout = globalThis.clearTimeout,
} = {}) {
  if (window.__veraBridge) return null;
  // The picture-in-picture window is a second page on the same account: the main window does the syncing
  if (mini) window.__veraOnlineResumeSync = true;
  keepNewestPage(window.document, window.location);
  const hub = createCoreHub(window, { setTimeout, clearTimeout });
  window.__veraBridge = { version: BRIDGE_VERSION, target: "desktop", coreReady: hub.coreReady, resumeSync: hub.safeResumeSync };
  window.__veraResumeSync = hub.safeResumeSync;
  if (mini) return { hub };

  const settledOf = (ctx) => addonsSettled(ctx, window.__dxbi?.veraViewerProfile?.() || "");
  let empty = true; // the last look found no addons: only then is every ctx change worth another look
  let looking = null;
  let again = false;
  // One look at a time: an event during one asks for one more after it
  function check() {
    if (looking) {
      again = true;
      return looking;
    }
    looking = (async () => {
      await hub.coreReady;
      do {
        again = false;
        const ctx = await hub.core().getState("ctx");
        empty = !ctx?.profile?.addons?.length;
        retry.observe(ctx, !!ctx && settledOf(ctx));
      } while (again);
    })().catch((err) => window.console?.warn?.("[Vera] addons check", err)).finally(() => { looking = null; });
    return looking;
  }
  const retry = createAddonRetry({
    core: hub.core,
    barrier: () => hub.coreReady,
    settledOf,
    recheck: check,
    onEmpty: (retries) => window.veraLog?.add?.("addons", "empty", { retries }),
    setTimeout,
    clearTimeout,
  });

  hub.onCoreEvent((event) => {
    if (event?.name === "NewState") {
      if (empty && Array.isArray(event.args) && event.args.includes("ctx")) void check();
      return;
    }
    if (event?.name !== "CoreEvent" || !event.args) return;
    const { event: name, args } = event.args;
    if (isAddonsPullResult(name, args)) {
      retry.clearInFlight();
      void check();
    } else if (name === "UserLoggedOut" || name === "SessionDeleted") {
      retry.reset();
    } else if (name === "ProfileSwitched" || name === "UserAuthenticated") {
      void check();
    }
  });
  void check();
  return { hub };
}
