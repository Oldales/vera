# Vera for iOS / iPadOS

SwiftUI + MPVKit app for iPhone and iPad (iOS 18+, Liquid Glass on iOS 26+). Shares the same `dxbi-tv.js` + `dxbi-engine.js` WebView bridge and `dxbi.plugin.js` logic as Android phone (`vera/dist/mobile/`). See the root [AGENTS.md](../AGENTS.md).

## Architecture (`ios/Dxbi/`)

- **`Engine/`:** `Page.swift` hosts the hidden `WKWebView` pointing at `https://vera-web-cxg.pages.dev/` with a JS bridge matching Android's `DxbiTV` / `__veraBridge` contract (`vera/bridge/contract.js`); `Stremio.swift` and `Models.swift` expose reactive state to SwiftUI (each part of the app has its own file next to it, below); `SavedSettings.swift` keeps the plugin's settings in UserDefaults and its API keys in the Keychain (`Keychain.swift`), so a new API key's name goes in `SavedSettings.secretKeys` as well; no addon address is saved with the kept account, board or Continue Watching state (`Stremio.forDisk`); `Updates.swift` checks `Oldales/vera` releases once a day for `Vera-iOS.ipa`, offers a newer one once nothing else is on screen (`Updates.desk.clear`, which `WhatsNewSheet` keeps), and only opens release pages on `https://github.com`; `Updates.ask` is *Check for updates*, for a row that asks at once (Vera Beta never offers a release: there it only says that SideStore or AltStore updates it); `NetGuard.swift` has the rules for addresses and headers that come from addons or the page: which headers may be sent, what stays behind on a redirect to another site, no redirect from https to http, and which addresses are private; `StremioLink.swift` reads `stremio://` links (an addon's `https` manifest, which `App.swift` asks about before installing, or a title, which opens on Home). A sign-out is kept (`signingOut`) and asked of the page again until it says no one is signed in.
- **`Player/`:** `MPV.swift` (`Oldales/MPVKit` `1.1.1-av1-vera1`, Vera's fork of `streamyfin/MPVKit` — mpv 0.42.0 + FFmpeg 9.1, LGPL-3.0-or-later — wrapped in `ios/Packages/MPVKit/Package.swift` with AVFoundation video output for Picture-in-Picture, sanitized warn-level log capture, `vo-configured` render tracking, loopback-only `audio-add`/`audio-remove`, and HTTPS certificate verification against the bundled Mozilla CA roots in `Dxbi/Resources/cacert.pem`), `WatchProgress.swift` (pure viewer-ownership and watch-progress guards proved in `vera/proofs/PlaybackProgressSpec.lean`: every `Playback` keeps its starting profile id and `playbackId`, `PlayLane` binds play requests and destinations by outstanding monotonic `nextToken` and tears down active playback on viewer switch or sign-out, rejected handoffs park on `#/dxbi` without popping earlier player routes, queued progress/party/error-log/watched-elsewhere calls carry a page-side Vera viewer guard, and `pendingClose` carries `"viewer"` for WebView-restart recovery), `PlayAnswer.swift` (native `veraAdultVerdict` answer and `play` RPC `Launch` refusal parser matching Android `VeraPlayAnswer.kt` and `vera/proofs/AdultSafetySpec.lean`: keeps `deny` distinct from `unavailable` and never falls back with 18+ off), `StreamRetry.swift` (pure failure classification, inline reconnect / seek-preservation, offline wait, external-player offer, `veraManual` / `startMs` / `veraFromZero` `pendingClose` carry-over, and transition-cover rules proved in `vera/proofs/StreamRetrySpec.lean`; `Stremio+Play.swift` also sends `manual` on `play` RPCs, returns a discardable request token from `play(...)`, and exposes `cancelPendingPlay(_:)` to silently call off an in-flight play when leaving a title page), `Playback.swift` (a stream with its own headers has its redirects followed first, so its cookies and tokens aren't sent on to another site; adds `NWPathMonitor` offline wait, 15 s startup/reopen watchdogs, single mid-playback reopen, and spare-exhausted external-player offer), `PlayerHost.swift` (reactive `PlayerStage` with portrait/landscape orientation toggle, seamless `PlayerTransitionCover`, and empty-stage auto-dismiss), `PlayerControlsModel.swift` (pure Watch Party speed lock, sleep timer, gesture math, subtitle ranking/timing/scaling and what a title remembers of them, skipping and Up Next, sound modes, quality options, stream stats, and per-viewer `UserDefaults` preferences proved in `vera/proofs/PlayerControlsSpec.lean`), `LanguageMenu.swift` (the Subtitles and Audio menus as lists of languages: the same rules as Android's `VeraLanguageMenu.kt`, proved in `vera/proofs/LanguageMenuSpec.lean`), `PlayerScreen.swift` & `PlayerSheets.swift` (Android-parity controls, segmented seek bar, touch gestures, lock mode, skip capsule, Up Next countdown card, first-time gestures guide, and unified dark Settings sheet), `Downloads.swift` and `DownloadsRules.swift` (background `URLSession`, redirects followed first in the same way; pause/resume with in-memory-only resume data, whole-season queue, waiting/Wi-Fi-only/failed states, auto-delete watched, and storage summary; each download belongs to the account that made it, as on Windows, the others don't see or control it, and viewer/Kids guards re-run after every async step), `SavedDownload.swift` (what a download's `item.json` keeps: never the stream's address or headers; older ones are cleaned at start), `SubtitleFetch.swift` (subtitles from the web, fetched without the stream's headers and up to 5 MB, and from a private or local address only when the stream itself is on that same one; mpv only gets the local file), and `OtherApp.swift` (Infuse, VLC, Outplayer, SenPlayer; switching mid-playback pauses and waits for iOS to confirm the other app opened before closing, keeping Vera's saved position since iOS URL schemes neither accept nor return watch progress). **Night mode, Dialogue boost and Remove black bars need Vera's build of MPVKit** ([Oldales/MPVKit](https://github.com/Oldales/MPVKit), its `STREAMYFIN.md` lists what it adds). The sound modes are Windows' own filters (`vera/test/platform/ios-sound.test.mjs`); `lowshelf`, `acompressor` and `alimiter` aren't in Streamyfin's build, and a missing filter leaves the video silent, so `MPVTests` plays a tone through every mode. For Remove black bars that build's video output measures the bars (`avfoundation-measure-bars`, off unless it's used) and says them in `user-data/avfoundation/bars`; `PlayerControlsModel.BlackBars` decides what goes and how much higher the subtitles, drawn into the picture, have to be (styled and picture subtitles can't be moved so and may be cut), and a build that can't measure doesn't offer it (`MPV.canMeasureBars`). **Never set the layer's clock** (`controlTimebase`): mpv stamps its frames with it, so it runs from the start at normal speed, whatever plays, and `PiPClock` places picture in picture's time range on it. Because iOS cannot run a local torrent engine, torrents require a Stremio streaming server on the network or debrid streams.
- **`UI/`:** Native SwiftUI views. `App.swift` keeps a cover over the tabs at start until the page has said who may use them. Everything kept from kids (other apps, downloads, Sign In and Sign Out) also stays closed until then; only Downloads opens without the page, when `phone.veraProfiles` last said `instantHomeSafe`: an adult alone without a PIN (`phone.veraWho` never says it). On a Kids profile, Settings, Addons, AI & API keys, Sync server, Encrypted API-key sync, Delete my data, and Share your setup open behind a fail-closed parental PIN gate. Saved pictures are cleared when the viewer changes or signs out. Settings pages and search (`UI/Settings/`) read directly from what the page sends (`stremio.settings()`) and place keys in Android's section order, with any new key landing in *More*. The Library tab (`UI/Library/`, `Stremio+Library.swift`) matches Android's categories, inline search, tri-state filters, reversible sort, grouping, multi-select picking with range select, hold menu with Undo, and loading/empty/offline/`ReachFailure` states, enforcing Kids age limits, hidden titles, and 18+ rules on live and cached reads. Profile management (`UI/Profiles/`) covers the Profile tab with inline switcher, *Edit profile* (name, Stremio, Shows character catalog via `VeraShared`, illustrated with paced retries, colour/emoji, and device photo picture chooser, Kids age levels, parental & Stremio PINs, addon permission, autoplay, delete), upgraded *Who's watching?* (Edit mode, hold-to-edit, Kids age/Admin/lock badges, Add profile, locked `mustChoose` recovery), and *Sign in* with password visibility toggle and *Forgot password?*. The first-time Setup Wizard (`UI/Setup/`: `SetupRules.swift`, `SetupStore.swift`, `SetupWizardView.swift`, proved in `SetupWizardSpec.lean`) runs after a fresh sign-in or guest entry once the viewer gate clears (holding What's new, update offers, and Refresh reminders until setup finishes), skips automatically for existing installs, Kids profiles, and PIN-locked starts, shows a one-step *Welcome back* summary for returning Vera accounts, hashes per-account completion keys with SHA-256 in `UserDefaults`, routes database API keys through the Keychain, and can be reopened anytime from *Profile → Setup guide* (parental-PIN gated on Kids profiles).

### The base (`UI/Base/`)

Every screen takes its look from here, and writes out no colour, text style or animation time of its own
(`vera/test/platform/ios-base.test.mjs`). Only a symbol may have a size of its own.

| File | What's in it |
|---|---|
| `Theme.swift`, `Type.swift` | [DESIGN.md](../DESIGN.md)'s colours (`Dx`), spacing, corners, sizes, motion, haptics and type (`.veraFont(.header)`) |
| `Cards.swift`, `Rows.swift` | Poster and episode cards; row header, shelf, grid, list; `veraUniqueTitles` for a row or grid of titles, as an addon may send one twice |
| `Controls.swift`, `ViewerFace.swift` | Buttons, chips, badges, progress line, text field, loading; a viewer's face |
| `Overlays.swift`, `TitleMenu.swift` | Sheet, hold menu and the one every poster has, the message at the foot (`stremio.show("Removed") { undo }`), empty state |
| `Navigation.swift` | The tabs, and `Route`: every screen a tab can open |
| `Pictures.swift`, `Compat.swift` | Loading pictures and logos; glass on iOS 26 and what stands in for it before |
| `Gallery.swift` | All of the parts on made-up data, for their pictures. Only in a debug build for the simulator: `-VeraFixture <file> -VeraGallery type`, `controls`, `cards`, `overlays` or `lumi` |

### Where things go

Each part of the app keeps to its own files, so work on two of them never meets. What a part asks of the page, and what it
keeps, goes in its own `Engine/Stremio+….swift`; its `…Lane` class there is told to `forget()` when another viewer opens Vera.

Two things go through one place for all parts. **A title that changed** (watched, My List, hidden, 18+) is told to
`Engine/TitleChanged.swift`, which changes it in every part and in the shared engine, and takes it back when saving fails.
Library reads again what was asked for before such a change (`LibraryLane.changes`), and only keeps on the phone what was checked
(`allVerified`). **What the page does for a viewer** goes through `dxForViewer`: it isn't done once somebody else is watching.

Playback ownership and manual picks match Android: `watched` and `videoWatched` (`Stremio+Title.swift`, `Stremio+Play.swift`)
send the tapping viewer as `viewer` (`WatchProgress.wireViewer`); `TitleView.swift` passes `manual: true` to
`Stremio.play(_:in:manual:fromStart:)` for a stream tapped in the list unless it's the one Play would take (`false`), and calls
`cancelPendingPlay(_:)` when leaving while Play is still looking; `Stremio+Play.swift` forwards `manual` and `fromStart` on
`play`, handles `{ veraDenied: "deny" | "unavailable", message }`, copies `veraManual`, `startMs`, and `veraFromZero` into
`pendingClose`, and dispatches `VeraPickFailed` to `Stremio.veraPickFailed(_:)`.

| Part | Screens | Engine |
|---|---|---|
| Home | `UI/Home/` | `Stremio+Home.swift` |
| Title page, streams | `UI/Title/`, `UI/Streams/` | `Stremio+Title.swift` |
| Search and Browse | `UI/Search/` | `Stremio+Search.swift` |
| Profiles, settings | `UI/Profiles/`, `UI/Settings/` | `Stremio+Profiles.swift` |
| Setup wizard | `UI/Setup/` | `Stremio+Profiles.swift` |
| Library, downloads | `UI/Library/`, `Player/Downloads.swift` | `Stremio+Library.swift` |
| Player | `Player/` | `Stremio+Play.swift` |
| Lumi, launch, app icons | `UI/Lumi/` | `Stremio+Lumi.swift` |
| Watch party, notices, stats | `UI/Party/`, `UI/Notices/`, `UI/Stats/` | `Stremio+Party.swift`, `Stremio+Stats.swift` |

Each part's screen tests are in its own `Tests/UI/ScreenTests+….swift`. A row or button that opens another part's screen
is added by the part whose list it's in: the rows for Customise Lumi and the app logo are in
`SettingsCatalog.swift`.

What Vera tells of itself (a new version, What's new) is a `NoticeSheet`: as tall as its words, with its buttons always in
reach. A screen with nothing on it because its sources failed shows `ReachFailure`, Android's *Couldn't reach your addons*.
Both are in `UI/Notices/`.

**Until when Vera opens** is in the profile it was signed with (`embedded.mobileprovision`, 7 days with a free Apple Account), which
`Engine/RefreshReminder.swift` reads. Its reminders are iOS notifications of the phone itself, planned again each time Vera opens; SideStore
may refresh Vera without opening it, so their words allow for that. `RefreshSheet` waits its turn behind What's new and a new
version. A fixture says when it runs out with `vera.signing` (`hours`, `days`, `notifications`); the simulator has no such profile
otherwise, so the real date and the real notification only show on an iPhone.

Wick–Porcelain Lumi is drawn in `UI/Lumi/` (`LumiArtwork.swift`, `LumiCostume.swift`, `LumiAppearance.swift`,
`LumiSpiralHop.swift`, `LumiLife.swift`, `LumiFlarePose.swift`, `LumiMarkLife.swift`, `LumiStageArt.swift`,
`LumiOnScreen.swift`, `LumiMark.swift`) from the same 136-unit model sheet, wardrobe rules and timings as Android.
`LumiMark` and `LumiCompanion` read the saved device-wide look from `VeraLumiLook` (`Engine/Stremio+Lumi.swift`),
freeze cleanly under Reduce Motion, stop their display link while resting or clipped, and follow `LumiLineup`
(`OneLumiSpec.lean`) so only the newest visible Lumi on screen shows.

### The title page (`UI/Title/`)

`TitleView.swift` asks and decides; the other files only draw what they're given. `TitleRules.swift` has its rules and words,
free of any view (`Tests/Unit/TitleTests.swift`).

- **Two answers fill it.** The page's (`stremio.details`) says what's watched, where they left off and which streams there
  are, so Play waits for it. The shared engine's may have the words and the episodes sooner. An answer is kept with the viewer
  and title it's for, and one for another is never shown.
- **Nothing on screen moves.** What the extras fill (the scores, who made it, the studios) has its place held from the start, and
  how tall the top is gets decided once, as the page opens.
- **Whether it may open** is `TitleAccess.block`: either no is a no, and a kids profile waits until someone has answered. So does a
  page opened before it's known who's watching. On both, nothing is kept once the page is left (`TitleMemory`): back on it, it's
  closed until this visit's answer.
- **What's changed is for whoever asked.** Each change goes to the page with their id (`dxForViewer`) and ends in a `TitleSaved`:
  done, failed (said), or gone, when someone else is watching by then (nothing is said).
- **The streams are read again** whenever the page comes back: Stremio's page keeps one list of them, and a tap only says which
  one of that list. No answer at all is said, with Try again.
- **Opened at one season** (`TitleRef.videoId`, from Search): that season's episodes show at once and Play starts there, wherever
  they are in the show. Opened to play, it plays that episode. One the show doesn't have changes nothing (`TitleOpening`).
- **Stremio holds one title at a time.** A page under another one keeps its last whole answer (`TitleMemory`) and stays as it was left;
  it asks again once it's alone on screen (`TitlePages`), so a swipe back that's let go halfway costs the page on top nothing.
  What changes "the title that's open" (My List, watched) waits for that answer (`whenLive`), says it worked only once it did, and
  says so when it didn't.
  A title hidden meanwhile leaves the rows and grids that are already there (`TitleLane.hidden`).
- **Into the page and back** is Apple's own zoom (`Stack` in `Base/Navigation.swift`): the poster grows into the page, a swipe
  puts it back, and Back, held, lists the pages by name, so a title always sets its `navigationTitle`. The poster stays at
  the top until the page's own picture is here.
- **The rows at the foot** (`TitleRowsView.swift`) come only once those over them are settled: the cast, then the trailers, the
  collection and More Like This. Until then one placeholder says something is on its way.
- **The thumbs** (`TitleThumbs.swift`): `ThumbVisit` is one visit to a page, by the same rules as Android's `RatingVisit`
  (`vera/proofs/RatingBarSpec.lean`). They come by themselves once at most, for something finished and not rated yet, never on a
  kids profile, and not again after they were let pass three times.
- **A person's and a studio's page** are a card over `TitleScopeGrid`: Browse's own grid (`SearchGridModel` and its parts), with
  its filters and order. A name TMDB has no id for is searched for instead (`PersonLink`). From Search: `PersonRef(found)`, and
  `StudioView(ref:grid:)` with `StudioRef(brand.grid)`, which keeps that studio's own list.
- **A show's two tabs** (`TitleSeriesTabs.swift`): `TitleTabs` knows which is chosen, how far a swipe is and how far the page is
  scrolled. The one that comes is drawn as much lower as the page has to go up for it, so nothing jumps when it's the one shown.
  The bar in the page goes on under a copy of itself once it's at the top. A swipe that ends on an episode is no tap (`quiet`).
- **A season pack** (type `other`, from a library addon): `VeraShared.pack` says where its files belong (`AddonFiles.kt`), and
  nothing of them shows before that. `TitleWords.packed` puts them there on every read.
- **One sheet at a time:** `TitleSheet`. A sheet never closes itself to open another.
- **Downloads** (`TitleDownloads.swift`): the page asks for a film, an episode or what's left of a season with `requestDownload`
  and shows the question about quality itself (`TitleSheet.quality`). That sheet does close itself, so "Choose the source myself"
  opens the streams only once it's gone (`choosing`).
- **A stream the viewer picked themselves** (another one than Play would take) is said to be so (`manual`): when it won't play,
  the page sends `VeraPickFailed` in place of trying the next one, and the list opens again.

Typed search (`UI/Search/SearchTypedView.swift`, `SearchTypedSheet.swift`, `Engine/Stremio+Search.swift`) binds to
`VeraShared.shared.search`, `searchPage`, and `closeTo` for Top Result, people/genre shortcuts, typo help, live Filter &
Sort (rating, decades slider, hide watched, tri-state genres, sort order), per-viewer recents with Undo, and offline
recovery via `ReachFailure` (hiding Downloads on Kids profiles), falling back to legacy addon-row search when
`VeraShared.shared.isHere` is `false`. The addons' AI lists are asked only while `SearchAiLists.shared.on`, read at each search.

What's marked watched or not reaches Search through the engine (`VeraShared.watched`, `Browsing.watched` in
`tv/engine-ios/…/front/Browse.kt`): the grid's watched titles are left out there and not by the page, so one that isn't watched
any more is put back where it was. A mood's are left out by the page, which picks them by what the viewer has seen.

A mood, a spotlight, a genre, a studio and a Home row's See all all open Browse's grid, `UI/Search/SearchGridPage.swift`. Its
`SearchGridModel` owns the `BrowseSession` and shows a choice before the engine has answered it; what a choice is, its chip and
what a tap leads to are the pure rules in `SearchGridRules.swift` (`SearchGridTests`). Typed results' sheet and the grid's are
built from the same `SearchSheetParts.swift`, the tabs, count line, chips and poster from `SearchGridParts.swift`. To open a grid
from elsewhere: `Route.mood(id:)` with a mood's id, `spot:…`, `brand:…` or a `SearchGenreLink`, or `Route.browse(link:name:)`.
Home's pinned moods open it with `HomeMoodGrid.target`.

**A held poster's menu** (`.homeTitleMenu`, `UI/Home/HomeCards.swift`) is the same on Home and in Search's grids. iOS builds it
without waiting, so `ensureHomeMarks` asks the page what the viewer has of a title as its poster shows; until that is known the
menu says "Loading your library…" and doesn't guess. Everything it changes, and each Undo, takes a `TitleViewerStamp`
(`TitleChanged.swift`) and does nothing once that isn't who is on, or when nobody was known.

`LaunchIntro.swift` is the launch, `LumiLoadingStage` the three loading stages with their touch (`LumiTouch.swift`). `PlayerCurtain.swift`
is what the player shows until a stream's first picture (`Playback.hasEverRendered`): one of those stages or the Cinema backdrop,
as *Video loading screen* says. `PlayerScreen` puts it in once, under everything that can be over a video, and it takes itself
away. The player lives in a UIKit host, which SwiftUI tells nothing about the background: the curtain passes `scenePhase` on
itself. To see the stages play, open the gallery's page `-VeraGallery lumi`. The app's 13 icons are `VeraAppIcon.swift`, with Android's ids and names.

### The shared engine (`Shared/`)

`VeraShared.shared` is the way to the Android app's own rules and lookups (Kotlin, `tv/`): search ranking, series merge,
More Like This, reviews, moods and the rest. Its functions are listed by part of the app.

| File | For |
|---|---|
| `SharedTitle.swift` | The title page and the stream list |
| `SharedSearch.swift` | Search and Browse |
| `SharedMore.swift` | A Kids profile's rules for a list, the player's skip times, profile pictures, Library categories |
| `SharedSync.swift` | The listener for one video's subtitles, an object of its own (below) |
| `VeraShared.swift` | How a function is asked, and what answers |
| `SharedPage.swift` | What the hidden page tells the engine: addons, rules, account, settings |
| `SharedEngine.swift`, `SharedWire.swift` | The Kotlin engine behind it, and its requests (`URLSession`). No other file sees Kotlin |

- **The list is frozen.** A function keeps its name, what it takes and what it gives: `SharedTests.testTheListIsFrozen` stops
  compiling otherwise, and `vera/test/platform/shared-kotlin.test.mjs` checks the names. New ones may be added.
- **On a made-up account** the engine isn't started: the fixture's `shared` answers in its place, so a screen's pictures don't
  need the web:
  `"shared": {"about": {"tt99999901": {"awards": "…"}}, "search": {"": [{…}, {…}]}}`, by the function, then the title's id or the
  words asked for (`""` for any other). A function that answers as it goes has a list of its answers.
- **The engine itself** is `tv/engine-ios`, which builds the Android app's own files (`files.txt`) for the iPhone. What they use
  of Java is written for it in `src/nativeMain` (a lock for each object, web addresses read as OkHttp reads them, JSON,
  files), and what an iPhone does its own way in `src/appleMain` (Unicode, dates and numbers in the phone's language).
  `./gradlew -p engine-ios mingwX64Test` (or `linuxX64Test`) in `tv/` runs Android's tests on it, without a Mac.
- **Its requests** (`src/nativeMain/kotlin/vera/VeraHttp.kt`, over `SharedWire.swift`) keep Android's rules, each with a test
  (`HttpRulesTest`, `EngineHttpSpec.lean`): a request's own headers stay behind on a redirect to another site, https never goes to
  http, an answer over the size limit is dropped, and one from an addon address with settings in it isn't kept on disk. API keys
  come from the Keychain.
- A Browse ends when another viewer opens Vera: make a new `BrowseSession`. Its `more` ends after three empty pages in a row.
- `nil` is "couldn't be found out", an empty list is "nothing there". Every function works off the main thread.

### Sound from another copy (`Player/`)

A language only another stream of the same episode or film has plays under this picture, as on Android (`BorrowAudioSpec.lean`).

- **`BorrowedAudio.swift`** asks the page which languages there are and which copies to try, and has mpv play what was found. The
  Audio menu lists them with the video's own (`LanguageMenu.audio`). It asks whether the viewer may still have it, and 18+, after
  every wait.
- **`BorrowLink.swift`** reads parts of the other file: `NetGuard`'s rules and the player's own check of each address and file name
  (`MediaDestination`), and `BorrowPace` keeps a host from being asked too often.
- **`BorrowFile.swift`, `BorrowMkv.swift`, `BorrowMp4.swift`** find the sound in it, and `BorrowTrack.swift` serves it to mpv on this
  device's own address. mpv never gets the other copy's link.
- Auto-sync goes on listening to the video's own sound while a borrowed one plays.

### Subtitles that sync themselves (`Player/`)

An addon's subtitle, or one next to the stream, moves to where the voices are, as on Android ([tv/README.md](../tv/README.md): how it
decides and how well it does). The listener and its rules are Android's own files; the iPhone's part is getting the sound and
showing the timing.

- **`SubtitleAutoSync.swift`** joins them: which file should show, at which timing, and in which words. `Playback` tells it what
  shows, calls `look` once a second and has mpv show what it says. `close()` ends its request, its second player and its files.
- **The timing** is mpv's own `sub-delay` and `sub-speed`, so a change needs no seek (`mpv_shows_the_timing` in
  `SubtitleSyncSpec.lean`). `subtitleDelayMs` is only what the viewer added with − and +. After − or + nothing Vera finds is shown
  until *Reset*.
- **`SoundEars.swift`** decodes the sound. mpv doesn't give away what it plays, so a second mpv without a picture opens the video and
  writes 20 seconds at a time as 16 kHz mono. Which pieces is up to `SyncHearing`, as for Android's casts.
- **`SoundBytes.swift`** reads the stream for it: one request at a time, at least 0.3 s apart (TorBox locks an address out that asks too
  much), with `NetGuard`'s rules at every redirect and the player's own check of each address and file name (`MediaDestination`).
  A download is read from the phone.
- **It stays off** on a connection that counts data, while the video is paused, waiting or has under 10 seconds loaded, and for the rest of the
  video once that waited for the network twice while the sound was read. Streams in parts (HLS, DASH), torrents and servers that can't
  send a part of a file aren't heard at all: the switch then says so.
- A made-up account has no listener: a fixture says what the switch shows with `_veraAutoSync`.
- Everything but the switch runs on Linux too: `SoundBytes`, `SoundEars` and `SubtitleAutoSync` need only Foundation and libmpv.

A screen that isn't built yet already has its file and its `Route`, and says `ComingScreen`. Nothing in the app may open one
until it's built.

## Building

The Xcode project is generated from `ios/project.yml` using [XcodeGen](https://github.com/yonaskolb/XcodeGen).

```sh
# From repo root: build the mobile JS bundle into vera/dist/mobile/
npm ci
node vera/build-bundles.mjs --target mobile

# On macOS with Xcode & XcodeGen (and Java 21, for the shared engine)
bash ios/engine.sh simulator    # or device; after a change to the shared Kotlin too
cd ios
xcodegen generate
open Dxbi.xcodeproj
```

## Tests

`ios/Tests/lab.sh` (on a Mac, after the bundles above) builds the app for the simulator, runs the unit tests in
`Tests/Unit`, then opens every screen on a simulator and leaves pictures in `ios/build/lab`. Pull requests run it on GitHub
(`.github/workflows/ios.yml`).
`python tools/ios-check.py` fetches the pictures from any computer.

GitHub gives five Macs for every pull request together, so a run only tests what still has to pass (`Tests/plan.mjs`):

- **A draft** gets the quick run, on the iPhone: the screens of the parts that changed since they last passed, and every test that
  failed, on the device it failed on. A test's part is its file's name (`ScreenTests+Search.swift`: `UI/Search`,
  `Stremio+Search.swift` and the fixtures it opens). Shared files (`UI/Base`, `Engine`, `App.swift`) only run `ScreenTests.swift`.
- **Ready for review** runs every test on the iPhone, a small iPhone (in the largest text too) and an iPad, and films the clip.
  A test only counts as passed before when the app, the shared parts and the test itself are the same as then.
- `iPhone-tests: search testGallery` as a line in a draft's last commit says what to run instead: parts, tests, `all`, and `full`
  for the largest text too.
- **Unit tests** depend on the page's bundles and the shared engine too. When only those changed, they run by themselves.

What each test said last is kept between a pull request's runs (`Tests/said.mjs`), with its time, so the Macs get equal shares.
So fix failures in a draft: marking it ready runs everything the fix could have changed.

`Tests/made-from.mjs` knows what each is made from; `vera/test/platform/ios-lab.test.mjs` fails when a screen gets at the page
or the engine past the made-up account. The shared engine and Kotlin's compilers are kept by `main` (`.github/workflows/ios-engine.yml`). The
tests run without the app's animations (`-VeraFixtureStill`), except those that film them (`MotionTests`).

Those runs start from a simulator that has already set iOS up, which halves the wait for it. `.github/workflows/ios-simulator.yml`
checks daily that there is one for the iOS GitHub's Macs have now (`Tests/simulator.sh`); without it a run only takes longer.
If a kept one ever makes good tests fail, delete it (`gh cache list --key simulator- --repo Oldales/vera`, then `gh cache delete
<name>`) and run that workflow again.

The screens open on a made-up account: `Engine/Fixture.swift` answers in place of the hidden page from a file in
`Tests/Fixtures`. A fixture's `dx` can also hold a new version (`vera.release`, as GitHub tells of one), notes to show
(`vera.whatsNew`), or `vera.setupJustEntered` to open the first-time Setup Wizard (`UI/Setup/`). It's only in a debug
build for the simulator, and starting with one wipes the app's settings there.

## The install guide

`install/` is a small website that helps someone put Vera on an iPhone or iPad with SideStore: `index.html` is the install page,
`setup.html` the step-by-step setup (`setup.js` works out the steps for their computer and VPN). It's plain files with no build
step, isn't part of the app, and starts no Mac runs. [INSTALL-PLAN.md](INSTALL-PLAN.md) has how it works, where the pictures come from and
what still has to be tried on a real device. It's on trial only, at https://trial.vera-install.pages.dev/. Merging changes nothing there;
to put it online, from the repo root:

```bash
npx wrangler@4.177.0 pages deploy ios/install --project-name vera-install --branch trial
```

## Releases

CI (`.github/workflows/build.yml`) builds an unsigned `Vera-iOS.ipa` with `MARKETING_VERSION` computed from `vera/UPSTREAM` + `vera/REV` (`ios/project.yml` intentionally keeps a static version so CI's SPM cache stays warm). Sideload via SideStore, AltStore, or Sideloadly.
