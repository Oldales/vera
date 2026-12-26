// Deep Host Adapter for the native WebView bridge (window.DxbiTV on Android Bridge.kt and iOS Page.swift).
// Encapsulates the per-launch security token, capability checks, safe JSON parsing, and a single
// correlated async request channel used by probeStream, veraFetch, veraVoiceSearch, and askTorrent.

/**
 * Correlated async request channel over a fire-and-callback native bridge.
 * Handles sequence IDs, deadlines, AbortSignal cancellation, and safe single-settlement.
 */
export function createPendingChannel({
  prefix = "r",
  defaultTimeoutMs = 10000,
  minTimeoutMs = 500,
  maxTimeoutMs = 60000,
  timeoutGraceMs = 0,
  timeoutValue = null,
  singleFlight = false,
  busyValue = null,
  setTimeout: setT = globalThis.setTimeout,
  clearTimeout: clearT = globalThis.clearTimeout,
} = {}) {
  const pending = new Map();
  let seq = 0;

  function clampTimeout(ms) {
    const raw = Number(ms);
    const base = Number.isFinite(raw) && raw > 0 ? raw : defaultTimeoutMs;
    return Math.max(minTimeoutMs, Math.min(base, maxTimeoutMs));
  }

  function settle(id, value) {
    const key = String(id);
    const entry = pending.get(key);
    if (!entry) return false;
    pending.delete(key);
    if (entry.timer && typeof clearT === "function") clearT(entry.timer);
    if (entry.offAbort) entry.offAbort();
    entry.resolve(value);
    return true;
  }

  function start(dispatchFn, { timeoutMs, signal, onCancel, errorValue = null, owner = null } = {}) {
    if (singleFlight && pending.size > 0) return Promise.resolve(busyValue);
    const abortSignal = signal && typeof signal.addEventListener === "function" ? signal : null;
    if (abortSignal && abortSignal.aborted) return Promise.resolve(null);

    const id = prefix + (++seq);
    const ms = clampTimeout(timeoutMs);

    return new Promise((resolve) => {
      const entry = { id, owner, resolve, timer: null, offAbort: null };
      if (typeof setT === "function") {
        entry.timer = setT(() => {
          settle(id, typeof timeoutValue === "function" ? timeoutValue() : timeoutValue);
        }, ms + timeoutGraceMs);
      }
      if (abortSignal) {
        const onAbort = () => {
          if (pending.get(id) !== entry) return;
          try { onCancel?.(id); } catch (_) { /* native side may already have finished */ }
          settle(id, null);
        };
        abortSignal.addEventListener("abort", onAbort, { once: true });
        entry.offAbort = () => {
          try { abortSignal.removeEventListener("abort", onAbort); } catch (_) { /* gone */ }
        };
      }
      pending.set(id, entry);
      try {
        dispatchFn(id, ms);
      } catch (_) {
        settle(id, typeof errorValue === "function" ? errorValue() : errorValue);
      }
    });
  }

  function cancelByOwner(owner, value, notify) {
    for (const [id, entry] of [...pending.entries()]) {
      if (entry.owner === owner) {
        settle(id, value);
        try { notify?.(id); } catch (_) { /* ignore */ }
      }
    }
  }

  function clear(value = null) {
    for (const id of [...pending.keys()]) settle(id, value);
  }

  return {
    start,
    settle,
    cancelByOwner,
    clear,
    size: () => pending.size,
  };
}

/**
 * Wraps window.DxbiTV behind a clean, token-encapsulated adapter.
 * Every bridge.<method>(...) call stays explicit so static contract checks remain exact.
 */
export function createHostAdapter(bridge, token, {
  setTimeout: setT = globalThis.setTimeout,
  clearTimeout: clearT = globalThis.clearTimeout,
  randomId = () => Math.random().toString(36).slice(2, 8),
} = {}) {
  if (!bridge) return null;

  const isPhone = (() => {
    try { return !!bridge.isPhone(); } catch (_) { return false; }
  })();

  const voiceSession = randomId();
  const voiceChannel = createPendingChannel({
    prefix: "v-" + voiceSession + "-",
    defaultTimeoutMs: 45000,
    minTimeoutMs: 1000,
    maxTimeoutMs: 60000,
    timeoutValue: () => ({ text: "", error: "timeout" }),
    singleFlight: true,
    busyValue: { text: "", error: "busy" },
    setTimeout: setT,
    clearTimeout: clearT,
  });

  const probeChannel = createPendingChannel({
    prefix: "a",
    defaultTimeoutMs: 5500,
    minTimeoutMs: 500,
    maxTimeoutMs: 15000,
    timeoutGraceMs: 500,
    timeoutValue: () => ({ reason: "", resolvedUrl: null, status: 0, queued: true }),
    setTimeout: setT,
    clearTimeout: clearT,
  });

  const fetchChannel = createPendingChannel({
    prefix: "f",
    defaultTimeoutMs: 20000,
    minTimeoutMs: 1000,
    maxTimeoutMs: 60000,
    timeoutGraceMs: 1500,
    timeoutValue: () => ({ status: 0, body: "" }),
    setTimeout: setT,
    clearTimeout: clearT,
  });

  let torrentPrompt = null;
  let torrentPromptId = 0;

  function torrentAnswer(id, choice) {
    if (torrentPrompt?.id !== id) return;
    const prompt = torrentPrompt;
    torrentPrompt = null;
    prompt.resolve(choice);
  }

  function dismissTorrentPrompt(owner) {
    if (torrentPrompt?.owner === owner) {
      const { id } = torrentPrompt;
      torrentAnswer(id, 2);
      bridge.dismissTorrent?.(token, id);
    }
  }

  const capabilities = Object.freeze({
    phone: isPhone,
    torrentEngine: !!bridge.torrentUrl,
    torrentDownloads: isPhone && !!bridge.torrentUrl,
    askTorrent: !!bridge.askTorrent,
    voiceSearch: !!bridge.veraVoiceSearch,
    rankSearch: !!bridge.rankSearch,
    probeStream: !!bridge.veraProbeStream,
    nativeFetch: !!bridge.veraFetch,
    resumeFallback: !!bridge.veraResumeFallback,
    nativeSkips: !!bridge.veraNativeSkips,
    serverUp: !!bridge.serverUp,
    engine: !!bridge.engine,
  });

  const native = {
    pluginSource: () => bridge.pluginSource(token),
    getSettings: (plugin) => bridge.getSettings(token, plugin),
    saveSetting: (plugin, key, valueJson) => bridge.saveSetting(token, plugin, key, valueJson),
    play: (json) => bridge.play(token, json),
    activePlayback: () => bridge.activePlayback(token),
    takePendingClose: () => bridge.takePendingClose(token),
    peekPendingClose: bridge.peekPendingClose ? () => bridge.peekPendingClose(token) : null,
    ackPendingClose: bridge.ackPendingClose ? (received) => bridge.ackPendingClose(token, received) : null,
    openExternal: (url) => bridge.openExternal(token, url),
    control: (command) => bridge.control(token, JSON.stringify(command)),
    findServers: () => bridge.findServers(token),
    torrentUrl: (json) => (bridge.torrentUrl ? bridge.torrentUrl(token, json) : ""),
    toast: (text) => { if (bridge.toast) bridge.toast(token, String(text)); },
    engine: (message) => {
      if (!bridge.engine) return false;
      bridge.engine(token, typeof message === "string" ? message : JSON.stringify(message));
      return true;
    },
    askTorrent: (owner) => {
      if (!bridge.askTorrent) return Promise.resolve(null);
      torrentPrompt?.resolve(2);
      return new Promise((resolve) => {
        torrentPrompt = { id: ++torrentPromptId, owner, resolve };
        bridge.askTorrent(token, torrentPrompt.id);
      });
    },
    deviceInfo: () => {
      try { return JSON.parse(bridge.deviceInfo ? bridge.deviceInfo(token) : "{}"); }
      catch (_) { return {}; }
    },
    // (REV 143: a failing bridge says so, { error }, for veraPick.adaptiveCap's log)
    veraNetBudget: () => { try { return JSON.parse(bridge.veraNetBudget ? bridge.veraNetBudget(token) : "{}"); } catch (e) { return { error: (e && e.name) || "Error" }; } },
    veraCheckUpdates: () => { if (bridge.veraCheckUpdates) bridge.veraCheckUpdates(token); },
    veraVoiceSearch: (reqId, prompt) => {
      if (bridge.veraVoiceSearch) bridge.veraVoiceSearch(token, String(reqId || ""), String(prompt || ""));
    },
    rankSearch: (query, rowsJson) => (
      bridge.rankSearch
        ? bridge.rankSearch(token, String(query || ""), typeof rowsJson === "string" ? rowsJson : JSON.stringify(rowsJson || []))
        : ""
    ),
    veraOfferOtherApp: (json, reason) => { if (bridge.veraOfferOtherApp) bridge.veraOfferOtherApp(token, json, reason); },
    veraNextEnd: (nextToken) => { if (bridge.veraNextEnd) bridge.veraNextEnd(token, Number(nextToken) || 0); },
    veraNextRefused: (nextToken, verdict) => {
      if (!bridge.veraNextRefused) return false;
      bridge.veraNextRefused(token, Number(nextToken) || 0, verdict);
      return true;
    },
    veraResumeFallback: bridge.veraResumeFallback
      ? (nextToken, info) => bridge.veraResumeFallback(token, nextToken, info.type, info.id, info.videoId ?? null, info.viewer ?? null, !!info.transient)
      : null,
    utcOffset: () => {
      try { return bridge.utcOffset ? bridge.utcOffset(token) : null; }
      catch (_) { return null; }
    },
    veraPendingProblems: (account) => bridge.veraPendingProblems?.(token, account) || "",
    veraProblemsQueued: (account, ids) => {
      if (!Array.isArray(ids) || !ids.length) return;
      if (bridge.veraProblemsQueued) bridge.veraProblemsQueued(token, account, JSON.stringify(ids));
      else if (bridge.veraProblemQueued) {
        for (const id of ids) bridge.veraProblemQueued(token, account, id);
      }
    },
    veraProblemAccount: (account) => { bridge.veraProblemAccount?.(token, account); },
    veraNativeSkips: () => {
      try { return !!(bridge.veraNativeSkips && bridge.veraNativeSkips()); }
      catch (_) { return false; }
    },
    serverUp: bridge.serverUp ? (url) => bridge.serverUp(token, url) : null,
  };

  const voiceSearch = bridge.veraVoiceSearch
    ? (prompt) => voiceChannel.start(
        (id) => native.veraVoiceSearch(id, prompt),
        { errorValue: () => ({ text: "", error: "unavailable" }) },
      )
    : null;

  const probeStream = bridge.veraProbeStream
    ? (url, headers, timeoutMs) => probeChannel.start(
        (id, ms) => bridge.veraProbeStream(token, id, String(url || ""), JSON.stringify(headers || {}), ms),
        { timeoutMs, errorValue: null },
      )
    : null;

  const nativeFetch = bridge.veraFetch
    ? (url, init, timeoutMs) => {
        const o = init || {};
        return fetchChannel.start(
          (id, ms) => bridge.veraFetch(
            token,
            id,
            String(o.method || "GET"),
            String(url || ""),
            JSON.stringify(o.headers || {}),
            o.body == null ? null : String(o.body),
            ms,
          ),
          {
            timeoutMs,
            signal: o.signal,
            onCancel: (id) => { bridge.veraFetchCancel?.(token, id); },
            errorValue: null,
          },
        );
      }
    : null;

  const rankSearch = bridge.rankSearch
    ? (query, rowsOrPayload) => {
        try {
          const raw = native.rankSearch(query, rowsOrPayload);
          return raw ? JSON.parse(raw) : null;
        } catch (_) {
          return null;
        }
      }
    : null;

  const callbacks = {
    torrentAnswer,
    dismissTorrentPrompt,
    onVoiceResult(reqId, text, error) {
      voiceChannel.settle(String(reqId || ""), { text: String(text || ""), error: String(error || "") });
    },
    probeDone(id, raw) {
      let res = raw;
      if (typeof raw === "string") {
        try { res = JSON.parse(raw); } catch (_) { res = null; }
      }
      probeChannel.settle(String(id), res && typeof res === "object" ? res : { reason: "", resolvedUrl: null, status: 0 });
    },
    fetchDone(id, raw) {
      let res = null;
      try { res = JSON.parse(raw); } catch (_) { res = null; }
      const ok = res && typeof res === "object" && typeof res.status === "number" && res.status >= 0;
      fetchChannel.settle(String(id), ok ? { status: res.status, body: String(res.body || "") } : null);
    },
  };

  return {
    capabilities,
    native,
    voiceSearch,
    probeStream,
    nativeFetch,
    rankSearch,
    callbacks,
    // Expose low-level bridge only for rare legacy feature checks
    raw: bridge,
  };
}
