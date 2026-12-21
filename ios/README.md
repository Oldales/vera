# Vera for iOS / iPadOS

SwiftUI + MPVKit app for iPhone and iPad (iOS 18+, Liquid Glass on iOS 26+). Shares the same `dxbi-tv.js` + `dxbi-engine.js` WebView bridge and `dxbi.plugin.js` logic as Android phone (`vera/dist/mobile/`). See the root [AGENTS.md](../AGENTS.md).

## Architecture (`ios/Dxbi/`)

- **`Engine/`:** `Page.swift` hosts the hidden `WKWebView` pointing at `https://vera-web-cxg.pages.dev/` with a JS bridge matching Android's `DxbiTV` / `__veraBridge` contract (`vera/bridge/contract.js`); `Stremio.swift` and `Models.swift` expose reactive state to SwiftUI; `Updates.swift` checks `Oldales/vera` releases once a day for `Vera-iOS.ipa`.
- **`Player/`:** `MPV.swift` (MPVKit with AVFoundation video output for Picture-in-Picture), `Playback.swift`, `PlayerHost.swift`, `Downloads.swift` (background `URLSession`), and `OtherApp.swift` (Infuse, VLC, Outplayer, SenPlayer). Because iOS cannot run a local torrent engine, torrents require a Stremio streaming server on the network or debrid streams.
- **`UI/`:** Native SwiftUI views including `VeraWho.swift` ("Who's watching?") and `VeraSyncVault.swift` (encrypted API-key sync).

## Building

The Xcode project is generated from `ios/project.yml` using [XcodeGen](https://github.com/yonaskolb/XcodeGen).

```sh
# From repo root: build the mobile JS bundle into vera/dist/mobile/
npm ci
node vera/build-bundles.mjs --target mobile

# On macOS with Xcode & XcodeGen
cd ios
xcodegen generate
open Dxbi.xcodeproj
```

CI (`.github/workflows/build.yml`) builds an unsigned `Vera-iOS.ipa` with `MARKETING_VERSION` computed from `vera/UPSTREAM` + `vera/REV` (`ios/project.yml` intentionally keeps a static version so CI's SPM cache stays warm). Sideload via SideStore, AltStore, or Sideloadly.
