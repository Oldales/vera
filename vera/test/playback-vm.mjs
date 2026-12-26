// Shared VM bindings for legacy bridge tests that slice functions out of dxbi-tv.js.
import * as sessionMod from "../bridge/playback-session.js";
import { createPluginAdapter } from "../bridge/plugin-adapter.js";

export function playbackBindings(win, { session = sessionMod.createPlaybackSession(), native = null, extra = {} } = {}) {
  const targetWin = win || {};
  const api = createPluginAdapter({ win: targetWin });
  return {
    ...sessionMod,
    session,
    api,
    veraViewerAt: () => api.viewer.current(),
    veraSavedNext: (hash) => api.nextUp.savedNext(hash),
    createCoreWaiter(modelName) {
      const subscribe = typeof targetWin.__veraOnCoreEvent === "function" ? targetWin.__veraOnCoreEvent : null;
      let wake = null;
      let dirty = false;
      let off = null;
      if (subscribe) {
        try {
          off = subscribe((ev) => {
            if (ev && ev.name === "NewState" && (!Array.isArray(ev.args) || ev.args.includes(modelName))) {
              dirty = true;
              if (wake) {
                const w = wake;
                wake = null;
                w();
              }
            }
          });
        } catch (_) {}
      }
      return {
        resetDirty: () => { dirty = false; },
        isDirty: () => dirty,
        wait(maxMs) {
          if (dirty) { dirty = false; return Promise.resolve(); }
          return new Promise((resolve) => {
            let done = false;
            let t = null;
            const finish = () => {
              if (done) return;
              done = true;
              if (t !== null && typeof clearTimeout === "function") clearTimeout(t);
              if (wake === finish) wake = null;
              resolve();
            };
            wake = finish;
            if (typeof setTimeout === "function") t = setTimeout(finish, maxMs);
            else finish();
          });
        },
        stop() {
          wake = null;
          if (off) { try { off(); } catch (_) {} }
        },
      };
    },
    discardNextRoute() {
      const pending = session.discardLaunch();
      if (pending?.nextToken) native?.veraNextEnd?.(pending.nextToken);
    },
    closeRoutePlayback(route) {
      if (route?.playbackId && !route.veraClosed) native?.control?.({ cmd: "close", playbackId: route.playbackId });
      if (route?.previousPlaybackId && route.previousPlaybackId !== route.playbackId) {
        native?.control?.({ cmd: "close", playbackId: route.previousPlaybackId });
      }
    },
    // (who may write, and going back to what still plays: vera/test/bridge/playback-owner.test.mjs has the real ones)
    coreProfile: { watch() {}, checking: () => false, settled: () => true },
    mayWrite: (playback) => playback.viewer === api.viewer.current(),
    ownsPlayback: (playback) => playback.viewer === api.viewer.current(),
    profilePending: () => false,
    settleWrites() {},
    behind: new WeakMap(),
    nativePlaybackId: () => undefined,
    nativePredecessor: () => null,
    takeUpAgain: () => false,
    goBack() {},
    stopPartyPoll() {},
    startPartyPoll() {},
    checkLateNext() {},
    partyClosing() {},
    ...extra,
  };
}
