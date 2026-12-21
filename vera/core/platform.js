// Unified platform/bridge seam for the Vera plugin.
// Concentrates reads of window.__veraBridge, window.__dxbiTv, window.__dxbiEngine, window.__dxbiMpv,
// and window.__veraOnCoreEvent behind one small, directly-testable interface.

export function createPlatformBridge(win = globalThis) {
  const tv = () => win?.__veraBridge?.tv || win?.__dxbiTv || null;
  const engine = () => win?.__veraBridge?.engine || win?.__dxbiEngine || null;
  const mpv = () => win?.__dxbiMpv || null;

  return {
    tv,
    engine,
    mpv,
    isPhone: () => !!(tv()?.phone || engine()),
    isNativePlayer: () => !!(win?.__dxbiNativePlayer || win?.services?.shell?.active),
    deviceInfo: () => {
      const fn = tv()?.deviceInfo;
      return typeof fn === "function" ? fn() : null;
    },
    utcOffset: () => {
      const fn = tv()?.utcOffset;
      return typeof fn === "function" ? fn() : null;
    },
    netBudget: () => {
      const fn = tv()?.veraNetBudget;
      return typeof fn === "function" ? fn() : null;
    },
    rankSearch: (query, rows) => {
      const fn = tv()?.rankSearch;
      return typeof fn === "function" ? fn(query, rows) : null;
    },
    probeStream: (url, headers, timeoutMs) => {
      const fn = tv()?.veraProbeStream || tv()?.probeStream;
      return typeof fn === "function" ? fn(url, headers, timeoutMs) : null;
    },
    nativeFetch: (url, init, timeoutMs) => {
      const fn = tv()?.veraFetch;
      return typeof fn === "function" ? fn(url, init, timeoutMs) : null;
    },
    notifySyncedKeys: (keys) => {
      const fn = engine()?.veraSynced;
      if (typeof fn === "function") fn(keys);
    },
    notifyRulesChanged: () => {
      const fn = engine()?.veraPushRules;
      if (typeof fn === "function") fn();
    },
    resumeSync: () => {
      const fn = win?.__veraBridge?.resumeSync || win?.__veraResumeSync || engine()?.resumeSync;
      return typeof fn === "function" ? fn() : Promise.resolve({ ok: false, skipped: "unavailable", dispatched: [], failed: [] });
    },
    onCoreEvent: (listener) => {
      if (typeof win?.__veraOnCoreEvent === "function") return win.__veraOnCoreEvent(listener);
      return () => {};
    },
  };
}
