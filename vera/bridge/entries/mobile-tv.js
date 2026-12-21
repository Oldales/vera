// dx.bi TV — Copyright (C) 2026 dx.bi. GNU General Public License, version 3 or later (see LICENSE).
// Bundled mobile entry for dxbi-tv.js (Android Phone & iOS): omits tv-shell.js at the module-graph level.

import { bootBridgeRuntime } from "../bootstrap.js";

bootBridgeRuntime({
  token: "__DXBI_TV_TOKEN__",
  target: "mobile",
  createShell: null,
  includePhoneSettings: true,
});
