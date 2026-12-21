// dx.bi TV — Copyright (C) 2026 dx.bi. GNU General Public License, version 3 or later (see LICENSE).
// Universal entry used to generate tv/app/src/main/assets/dxbi-tv.js (keeps target-conditional branches for direct inspection/tests).

import { bootBridgeRuntime } from "../bootstrap.js";
import { createTvShell } from "../tv-shell.js";

bootBridgeRuntime({
  token: "__DXBI_TV_TOKEN__",
  target: typeof __VERA_TARGET__ !== "undefined" ? __VERA_TARGET__ : "universal",
  createShell: typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ !== "mobile" ? createTvShell : null,
  includePhoneSettings: typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ !== "tv",
});
