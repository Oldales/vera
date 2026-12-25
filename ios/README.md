# Vera for iOS / iPadOS

SwiftUI + MPVKit app for iPhone and iPad (iOS 18+, Liquid Glass on iOS 26+). Shares the same `dxbi-tv.js` + `dxbi-engine.js` WebView bridge and `dxbi.plugin.js` logic as Android phone (`vera/dist/mobile/`). See the root [AGENTS.md](../AGENTS.md).

## Architecture (`ios/Dxbi/`)

- **`Engine/`:** `Page.swift` hosts the hidden `WKWebView` pointing at `https://vera-web-cxg.pages.dev/` with a JS bridge matching Android's `DxbiTV` / `__veraBridge` contract (`vera/bridge/contract.js`); `Stremio.swift` and `Models.swift` expose reactive state to SwiftUI; `SavedSettings.swift` keeps the plugin's settings in UserDefaults and its API keys in the Keychain (`Keychain.swift`), so a new API key's name goes in `SavedSettings.secretKeys` as well; no addon address is saved with the kept account, board or Continue Watching state (`Stremio.forDisk`); `Updates.swift` checks `Oldales/vera` releases once a day for `Vera-iOS.ipa`, and only opens release pages on `https://github.com`; `NetGuard.swift` has the rules for addresses and headers that come from addons or the page: which headers may be sent, what stays behind on a redirect to another site, no redirect from https to http, and which addresses are private; `StremioLink.swift` reads `stremio://` links (an addon's `https` manifest, which `App.swift` asks about before installing, or a title, which opens on Home). A sign-out is kept (`signingOut`) and asked of the page again until it says no one is signed in.
- **`Player/`:** `MPV.swift` (`streamyfin/MPVKit` `1.1.1-av1` — mpv 0.42.0 + FFmpeg 9.1, LGPL-3.0-or-later — wrapped in `ios/Packages/MPVKit/Package.swift` with AVFoundation video output for Picture-in-Picture and HTTPS certificate verification against the bundled Mozilla CA roots in `Dxbi/Resources/cacert.pem`), `Playback.swift` (a stream with its own headers has its redirects followed first, so its cookies and tokens aren't sent on to another site), `PlayerHost.swift`, `Downloads.swift` (background `URLSession`, redirects followed first in the same way; each download belongs to the account that made it, as on Windows, and the others don't see it), `SavedDownload.swift` (what a download's `item.json` keeps: never the stream's address or headers; older ones are cleaned at start), `SubtitleFetch.swift` (subtitles from the web, fetched without the stream's headers and up to 5 MB, and from a private or local address only when the stream itself is on that same one; mpv only gets the local file), and `OtherApp.swift` (Infuse, VLC, Outplayer, SenPlayer). Because iOS cannot run a local torrent engine, torrents require a Stremio streaming server on the network or debrid streams.
- **`UI/`:** Native SwiftUI views. `App.swift` keeps a cover over the tabs at start until the page has said who may use them. Everything kept from kids (other apps, downloads, Sign In and Sign Out) also stays closed until then; only Downloads opens without the page, when the last viewer it was opened for wasn't a kid. Saved pictures are cleared when the viewer changes or signs out. Includes `VeraWho.swift` ("Who's watching?", and the PIN for opening or adding a profile) and `VeraSyncVault.swift` (encrypted API-key sync).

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

## Tests

`ios/Tests/lab.sh` (on a Mac, after the bundles above) builds the app for the simulator, runs the unit tests in
`Tests/Unit`, then opens every screen on a simulator and leaves pictures in `ios/build/lab`. Pull requests run it on GitHub
(`.github/workflows/ios.yml`): one iPhone for a draft, two iPhones and an iPad once it's ready for review.
`python tools/ios-check.py` fetches the pictures from any computer.

Those runs start from a simulator that has already set iOS up, which halves the wait for it. `.github/workflows/ios-simulator.yml`
checks daily that there is one for the iOS GitHub's Macs have now (`Tests/simulator.sh`); without it a run only takes longer.
If a kept one ever makes good tests fail, delete it (`gh cache list --key simulator- --repo Oldales/vera`, then `gh cache delete
<name>`) and run that workflow again.

The screens open on a made-up account: `Engine/Fixture.swift` answers in place of the hidden page from a file in
`Tests/Fixtures`. It's only in a debug build for the simulator, and starting with one wipes the app's settings there.

## Releases

CI (`.github/workflows/build.yml`) builds an unsigned `Vera-iOS.ipa` with `MARKETING_VERSION` computed from `vera/UPSTREAM` + `vera/REV` (`ios/project.yml` intentionally keeps a static version so CI's SPM cache stays warm). Sideload via SideStore, AltStore, or Sideloadly.
