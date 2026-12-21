// dx.bi — Copyright (C) 2026 dx.bi. GNU General Public License, version 3 or later (see LICENSE).
// Bundled entry for the computer app's dxbi-desktop.js: app/src/preload/index.ts runs it in the page at
// document start, and sets window.__veraMiniPlayer first in the picture-in-picture window.

import { bootDesktopBridge } from "../desktop-bridge.js";

bootDesktopBridge({ win: window, mini: window.__veraMiniPlayer === true });
