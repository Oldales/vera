// Unified bootstrap for dxbi-tv.js across Android TV, Android Phone, and iOS.
// Composes host adapter, core event hub, plugin loader, optional TV shell, and playback handoff,
// publishing both the unified window.__veraBridge handle and backwards-compatible window.__dxbiTv.

import { BRIDGE_VERSION } from "./contract.js";
import { createCoreHub } from "./core-hub.js";
import { createHostAdapter } from "./host.js";
import { keepNewestPage, markEpisodePages } from "./page-history.js";
import { createPlaybackHandoff } from "./playback.js";
import { createPluginHost } from "./plugin-loader.js";

export function bootBridgeRuntime({
  token,
  target = "universal",
  createShell = null,
  includePhoneSettings = true,
  win: window = globalThis,
  doc: document = globalThis.document,
} = {}) {
  if (window.__dxbiTv) return null;
  const host = createHostAdapter(window.DxbiTV, token);
  if (!host) return null;

  const { native, capabilities, callbacks } = host;
  const PHONE = capabilities.phone;
  const tv = (window.__dxbiTv = {});

  tv.torrentAnswer = callbacks.torrentAnswer;
  tv.onVoiceResult = callbacks.onVoiceResult;
  tv.veraVoiceSearch = host.voiceSearch;
  tv.probeDone = callbacks.probeDone;
  tv.veraProbeStream = host.probeStream;
  tv.probeStream = host.probeStream;
  tv.fetchDone = callbacks.fetchDone;
  tv.veraFetch = host.nativeFetch;
  tv.deviceInfo = () => native.deviceInfo();
  tv.veraNetBudget = () => native.veraNetBudget();
  tv.utcOffset = () => native.utcOffset();
  tv.rankSearch = host.rankSearch;
  tv.phone = PHONE;
  tv.torrentDownloads = capabilities.torrentDownloads;

  window.__veraLogApp ||= PHONE ? "Android phone" : "Android TV";
  window.__veraPendingProblems = (account) => {
    const raw = native.veraPendingProblems(account);
    if (!raw) return;
    const queued = [];
    for (const entry of JSON.parse(raw)) {
      // (REV 189: and the app version it happened on, so a problem staged before an update is counted against it)
      const { kind, code, at, firstAt, count, error, errorCode, id, traits, streamKind, attempt, title, position, length, where, stats, version } = entry;
      if (window.veraLog?.add(kind, code, { ...(stats && typeof stats === "object" ? stats : {}), at, firstAt, count, error, errorCode, traits, streamKind, attempt, title, position, length, where, profile: "", nativeId: id, version })) {
        queued.push(id);
      }
    }
    native.veraProblemsQueued(account, queued);
  };
  window.__veraProblemAccount = (account) => native.veraProblemAccount(account);

  // (before the wrap below, so the page it tells is the entry as Stremio's router reads it)
  keepNewestPage(document, window.location);
  markEpisodePages(window);

  // Stremio's router changes the address with pushState, which fires no event: dx.bi listens for hashchange
  if (window.history) {
    for (const method of ["pushState", "replaceState"]) {
      const original = window.history[method];
      if (typeof original === "function") {
        window.history[method] = function (...args) {
          const result = original.apply(this, args);
          window.dispatchEvent(new Event("hashchange"));
          return result;
        };
      }
    }
  }

  // Track B (W-3): tell Oldales/stremio-video to use NativeVideo + withVideoParams directly
  // instead of initializing a hidden HTMLVideo element on Android TV / Phone / iOS.
  window.__veraNativePlayer = true;

  const hub = createCoreHub(window);

  let pluginHost = null;
  const shell = createShell
    ? createShell({
        isPhone: PHONE,
        native,
        core: hub.core,
        tv,
        getPluginHost: () => pluginHost,
        win: window,
        doc: document,
      })
    : null;

  if (shell) {
    shell.installViewport();
    shell.installRemoteInputLock();
    tv.back = shell.back;
  } else {
    tv.back = () => false;
  }

  pluginHost = createPluginHost({
    native,
    voiceSearch: host.voiceSearch,
    showAlert: shell
      ? (type, title, message, buttons) => shell.dialog({ title, message, buttons: buttons && buttons.length ? buttons : ["OK"] })
      : () => Promise.resolve(-1),
    showPrompt: shell
      ? (plugin, title, message, defaultValue) => shell.dialog({ title, message, buttons: ["OK", "Cancel"], input: defaultValue == null ? "" : String(defaultValue) })
          .then((r) => (r && r.button === 0 ? r.value : null))
      : () => Promise.resolve(null),
    isPhone: PHONE,
    win: window,
    doc: document,
  });

  if (includePhoneSettings) {
    tv.settings = pluginHost.listPhoneSettings;
    tv.saveSetting = pluginHost.savePhoneSetting;
  }

  const toast = shell
    ? shell.toast
    : (text) => {
        if (window.__dxbiEngine && native.toast) native.toast(text);
      };

  const playback = createPlaybackHandoff({
    host,
    hub,
    tv,
    readSettings: pluginHost.readSettings,
    dialog: shell ? shell.dialog : async () => -1,
    toast,
    findServer: shell ? shell.findServer : async () => false,
    closeOwnedModal: shell ? shell.closeOwnedModal : () => {},
    onBeforeRoute: () => { if (shell) shell.ensureSettingsEntry(); },
    onAfterRoute: () => {
      if (shell && /^#\/search\?search=./.test(window.location.hash) && document.activeElement && document.activeElement.tagName !== "INPUT") {
        shell.resultsFirst();
      }
    },
    win: window,
  });

  // Publish only the narrow, non-privileged public bridge handle on window.
  // Token-bound host/native closures, raw DxbiTV, core hub, and playback internals stay closure-private.
  const bridgeHandle = Object.assign(window.__veraBridge || {}, {
    version: BRIDGE_VERSION,
    target,
    capabilities,
    tv,
    coreReady: hub.coreReady,
    resumeSync: hub.safeResumeSync,
  });
  window.__veraBridge = bridgeHandle;
  window.__veraResumeSync = hub.safeResumeSync;

  let started = false;
  const start = () => {
    if (started) return;
    started = true;
    if (shell) shell.startShell();
    pluginHost.loadPlugin(() => {
      playback.resumePlayback();
      playback.onRoute();
    });
  };

  if (document.readyState === "complete" || document.readyState === "interactive") start();
  else {
    document.addEventListener("DOMContentLoaded", start, { once: true });
    window.addEventListener("load", start, { once: true });
  }

  return {
    bridge: bridgeHandle,
    host,
    core: hub,
    tv,
    playback,
  };
}
