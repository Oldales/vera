// dx.bi — Copyright (C) 2026 dx.bi. GNU General Public License, version 3 or later (see LICENSE).
// Bundled entry for mobile/dxbi-engine.js (Android Phone & iOS).
// Source of truth lives in vera/bridge/{contract,views,engine-rpc}.js.
// Subscribes to dxbi-tv.js's DOCUMENT_START window.__veraOnCoreEvent hub without redefining window.onCoreEvent.

import { createEngineRpc } from "../engine-rpc.js";

(function () {
  "use strict";
  if (window.__dxbiEngine) return;
  const TOKEN = "__DXBI_TV_TOKEN__";
  const bridge = window.DxbiTV;
  if (!bridge || !bridge.engine) return;

  const send = (message) => {
    try {
      bridge.engine(TOKEN, JSON.stringify(message));
    } catch (err) {
      console.warn("[dx.bi engine] send failed", err);
    }
  };

  const coreReady = window.__veraBridge && window.__veraBridge.coreReady ? window.__veraBridge.coreReady : null;
  createEngineRpc({ win: window, send, coreReady });
})();
