// dx.bi TV — Copyright (C) 2026 dx.bi. GNU General Public License, version 3 or later (see LICENSE).
// Bundled TV entry for dxbi-tv.js (Android TV / Google TV / Fire TV): includes tv-shell.js, omits phone-only settings RPC.

import { bootBridgeRuntime } from "../bootstrap.js";
import { createTvShell } from "../tv-shell.js";

bootBridgeRuntime({
  token: "__DXBI_TV_TOKEN__",
  target: "tv",
  createShell: createTvShell,
  includePhoneSettings: false,
});
