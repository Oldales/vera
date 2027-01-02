# Working on Vera

Notes for contributors and coding agents. Vera is a direct fork of dx.bi (a Stremio client) for Android phone and
tablet, Android TV / Fire TV, Windows and iPhone / iPad. All source lives in this repo; nothing is patched in at build
time. Use the terms in [CONTEXT.md](CONTEXT.md) (`Viewer`, `Franchise` vs `Collection`, `Catalog Layer 1–3`, …) and
the visual rules in [DESIGN.md](DESIGN.md). When a feature ships, update [README.md](README.md) and
[CHANGELOG.md](CHANGELOG.md) with it. The README is for someone deciding whether to install: a feature gets in only
if it fixes something that bothers people (one or two plain sentences), or as one line under *Also in there*, and it never
compares prices or takes digs at other apps. How it works goes in the changelog. Keep the heading *Profiles on your phone*:
the TV app links to it. The moving Lumi is drawn by the character reference itself, so don't edit `lumi.svg` by hand.

## Codebase map

| Path | What it is |
|---|---|
| `dxbi.plugin.js` | The shared plugin (Home, title pages, picker, sync, settings). Mixes dx.bi code with `VERA:BEGIN..END` blocks synced from `vera/` |
| `dxbi.theme.css` | Desktop and TV theme; bundled into the plugin by `node tools/bundle-theme.mjs` |
| `vera/` | Vera's modules: `ai`, `bridge`, `core`, `desktop`, `party`, `phone`, `picker`, `playback`, `profiles`, `reco`, `search`, `stats`, `sync`, `tv2`, plus `proofs/` (Lean 4) and `test/` |
| `tv/` | One Gradle project for the phone app (`mobile` flavor) and the TV app (`tv` flavor), Kotlin + Compose + Media3 |
| `app/` | Windows app: Electron + mpv |
| `ios/` | iPhone / iPad app: SwiftUI + MPVKit |
| `tools/` | Test scripts, the sync Worker (`profile-sync`), the catalog builder and Worker, icon generator (`icons`) |

Upstream dx.bi Kotlin keeps its `com.notdxbi.dxbi.tv` package and `phone/ui/` layout. Vera's Android code lives under
`main/.../{playback,ranking,diagnostics}/` and `phone/{net,ui/{home,detail,search,library,settings,shared}}/`. The
`phone/` tree is in two source sets: `main` has what the phone and the TV share (`Stremio.kt`, `Engine.kt`, `net/`,
models, caches, pickers, the theme), `mobile` has the touch screens, downloads and casting. Shared code never names a
`mobile` class: what differs per device goes through `VeraPlatform` (`DevicePlatform` in each flavor). The tests follow:
`test` runs on both flavors, `testMobile` on the phone only, and JS tests find a Kotlin file with `androidKtPath`.
**Shared with the iPhone app:** `tv/engine-ios/files.txt` lists the Kotlin files the iPhone app runs too (its Swift side
is `ios/Dxbi/Shared`, [ios/README.md](ios/README.md)). `tv/engine-ios` is a Gradle build of its own: it compiles those same files
with Kotlin/Native, on stand-ins for what they use of Java, OkHttp and org.json (`src/nativeMain`), and runs the Android tests in
`tests.txt` on them. `EngineStandInsTest` holds the stand-ins to the real ones: it runs on both. They have nothing of Android in them, no `@Synchronized` (it would lock
nothing there: write `= synchronized(this) { … }`), no `\p{N}` in a pattern (`\p{Nd}\p{Nl}\p{No}`) and no map entries kept while
the map changes (`map.toList()`: reading one afterwards closes the iPhone app). What needs a `Context` goes in a file next to it (`VeraNetAndroid.kt`: `veraNet(context)`). `vera/test/platform/shared-kotlin.test.mjs` checks this.
What the iPhone asks for by name is in `src/nativeMain/kotlin/front`, and `framework/` makes it the `VeraEngine.framework` the app
links. Its requests go through `vera/VeraHttp.kt` (`EngineHttpSpec.lean`, `HttpRulesTest`): the same rules as Android's client, over
iOS's own. A rule in a shared file that a screen needs goes in a plain function there, not in a composable, so both apps call it.
Phone networking is an acyclic `VeraNet` graph over `CoalescedCache`; viewer cleanup goes through
`SessionCleanupRegistry` (`phone/ViewerSession.kt`, `PhoneUiSessionAdapter.kt`); Search is five slices over the pure
`SearchSessionReducer`.

## Module sync and bundles

- After editing anything under `vera/{ai,bridge,core,desktop,party,phone,picker,playback,profiles,reco,search,stats,sync,tv2}/`,
  run `node vera/sync-modules.mjs`. It copies the modules into `dxbi.plugin.js`,
  `tools/profile-sync/{worker.js,schema.sql}`, `tv/app/src/main/assets/dxbi-tv.js` and
  `tv/app/src/main/assets/dxbi-engine.js`. `--check` verifies without writing.
- After editing `dxbi.theme.css`, run `node tools/bundle-theme.mjs` (`vera/tv2/*.css` is synced by `node vera/sync-modules.mjs`).
- `node vera/build-bundles.mjs` builds the `mobile`, `tv` and `desktop` targets (`__VERA_TARGET__` is folded away).
  `mobile` leaves out `tv-shell.js`. `desktop` also emits `dxbi-desktop.js`, loaded before Stremio's scripts by
  `app/src/preload/index.ts`. Each target also gets `whats-new.md`, its part of `vera/notes/<version>.md`, for the
  What's new sheet. Run `npm ci` at the repo root once first (esbuild, eslint).
- **Native TV screens** are behind `BuildConfig.NATIVE_TV`: on in Vera TV Beta, off in released TV apps, and
  `-PveraNativeTv=true|false` sets it for a local TV build. With it on, the TV app draws `src/tv/.../tvui/` over a
  hidden page and bundles the `mobile` target, engine included. With it off, it is the web TV app (`vera/tv2`) as before.
- **The remote on native TV screens** (`tvui/focus/`): the ring is `TvHost`'s own state, not Compose's focus. A page is a
  `TvPlace` of `TvCluster`s of `TvTarget`s, each with an id; no `Modifier.focusable`, `clickable` or `FocusRequester`.
  `TvNav` (pages, layers, what Back does) and `TvFocusRules` (where an arrow goes) are pure, proved in `TvNavSpec.lean`
  and tested in `src/testTv`. Ids are also resource ids, so a device test reads which control has the ring. Sizes come
  from the 1920×1080 mockup: `68.px`, `24.tx` inside `TvCanvas`.
- **Building a native TV screen** (`tvui/`): one folder per screen, shown by `TvApp`. `LocalTvShell` opens titles, plays,
  holds and says things; a menu, drawer or dialog is a `TvOver`; a page's own Back steps are a `TvBack`. A list that scrolls is a
  `TvColumn`, `TvRow` or `TvPosterRow` over `TvRowOf`, never a plain lazy list: they tell the ring all their names, also
  of what isn't drawn. The tabs keep a page's rows and scroll, except Discover. Shared rules the TV reads are in `main/`
  (`VeraSettingsState`, `VeraTitleActions`, `VeraLibraryCategories`, `VeraStreamSort`, …). A page that takes the arrows for
  itself (a row picked up to move) uses `TvPlace(steer = …)`; a logo that must stay readable is a `TvReadableLogo`. TV Settings has
  its own list, `TV_SETTINGS_SECTIONS`: a row the phone adds by hand (`go.…`) has to be added there too.
- **Native TV screens on the made-up account:** `./gradlew assembleTvLab -PveraNativeTv=true -PveraTvLab=true` builds
  `com.oldales.vera.tvlab`, the phone lab's page and answers (`src/lab`) under the TV screens. For looking at a screen beside its
  mockup; nothing builds or releases it. `adb shell setprop debug.vera.lab stats-empty` opens another of its accounts (`src/lab/assets`).
- Code that `dxbi-tv.js` runs is shared by phone and TV: gate it `!== "desktop"`, never `=== "mobile"`. A name one
  target block uses from another must be in both blocks' destructured `const { … }` and fallback objects
  (`vera/test/platform/bundle-undef.test.mjs` lints every built file).
- `vera/bridge/contract.js` is checked against Android `Bridge.kt` and iOS `Page.swift`. Playback handoff runs over the
  single `vera/bridge/playback-session.js` state machine.
- **The watch diary** (`vera/stats/`, `WatchDiarySpec.lean`) keeps a line for every playback of five minutes or more, on the
  device first (`store.js`: IndexedDB, one per account) and along with `/sync` (`sync.js`, never a timer of its own). A player only
  tells `vera/bridge/playback/diary.js`: started, progress, closed, with the time it really played (`veraNativePlayedMs`).
  Every other rule (`contract.js` has them) sits in `rows.js`, `recorder.js` and `plays.js`. Each file gets `(host, parts)` from
  `vera/stats/manifest.mjs`, which also says where it goes in the plugin; read a host value when it's used, never while the
  plugin loads. Only a line whose title and stream are known not to be 18+ leaves the device. `import.js` makes estimated lines
  from the Stremio library, once per viewer (its markers are on the server too); `summary.js`, `history.js` and `story.js` only count
  what they're given, with no clock or network of their own. The old numbers (`legacy.js`) go on
  beside it: *Your stats* on Windows, the web TV app and the iPhone still shows those (`statsPanel`, `phone.stats`).
- **A playback belongs to its viewer:** Stremio's core changes profile before Vera's viewer does, so each write from the page
  (place, "watched") asks `mayWrite` (`vera/bridge/playback.js`) or `veraMarker` (`vera/bridge/engine-rpc.js`) right before
  it, after the last `await`. That answer is there at once: the write is dropped only when the core is known to be on
  someone else's profile, and never waits or is kept for later (a slow or silent core writes as if it had no profiles).
  Go back with `goBack()` there, never `history.back()`: the history has a player address for every video played over
  another, and landing on one starts it (`PlaybackProgressSpec.lean` section 8, `vera/test/bridge/playback-owner.test.mjs`,
  on the page in `vera/test/page-playback.mjs`).
- **The next episode is prepared while this one plays** (`vera/bridge/playback/next-prepared.js`,
  `NextEpisodePreloadSpec.lean`, `vera/test/bridge/next-prepared.test.mjs`; Android phone and TV, not the iPhone, a cast, a
  watch party, a torrent or a stream that goes through a streaming server). Only facts are kept: the decoded stream and its
  title's details. Viewer, 18+, settings, qualities and `mayStart` are asked again in `prepareHandoff`, the same code as any
  start; a preparation that no longer counts falls back to the usual way, a refusal is told as always. Never start from it
  without that check, and add anything new it depends on to `preparedUsable` and the proof. It plays before Stremio's core has
  the episode (`coreLate`): until then nothing is told there. A close keeps what is its own at once, then waits up to 4 s before it tells the core:
  every write to the core in `closeHandoff` asks `!closing.coreLate` and `current()` first. Addon subtitles come after
  the start, through the standby slots. `adb logcat -s VeraTiming` shows each next episode from the close to the first picture:
  `from=next-prepared` or `from=next`, with `page payload open ttfb frame total` in ms (`VeraPlayTiming.kt`).
- Title page extras (`vera/reco/more-like.js`): the page gets the plain More Like This row at once, and the AI order only
  goes into the saved answer for the next open. Saved answers (`vera/reco/more-like/saved.js`) hold nothing about the
  viewer, so viewer rules run on every read. The phone also loads the videos on their own (`Stremio.veraVideos`).
- Sync asks and sends by the pure rules in `vera/sync/pace.js` (`SyncPaceSpec.lean`): start an exchange with
  `cloudSync.look(moment)` or `changed(key)`, never with a timer of your own calling `run()`. A key added to
  `SYNC_PACK_KEYS` (`vera/sync/pack.js`, in the plugin and the Worker) needs the Worker deployed before the apps.
- Settings shared by every platform live in `vera/core/settings-shared.js`; TV2 screens are assembled from
  `vera/tv2/manifest.mjs`.

## Tests

From the repo root, no env vars needed:

```bash
node vera/sync-modules.mjs --check && node vera/version.mjs --check && node vera/build-bundles.mjs --check
npm test                          # vera/test/**/*.test.mjs; pass paths or --test-name-pattern=... to narrow
node vera/test/dxbi-tests.mjs
cd tv && ./gradlew testMobileDebugUnitTest testTvDebugUnitTest
./gradlew -p engine-ios mingwX64Test   # after a change to a file the iPhone shares (linuxX64Test on Linux)
```

`./gradlew assembleMobilePreview` builds a quick universal phone APK (`com.oldales.vera.dev`). Release builds use full
R8 optimization; pass `-PveraR8Optimize=true` to check that locally.

### Checking the iPhone app without a Mac

A pull request that touches `ios/` is built and tested on GitHub's Mac (`.github/workflows/ios.yml` runs
`ios/Tests/lab.sh`). A draft gets the quick run: the unit tests, the screens of the parts that changed and the tests that failed
last time, on the iPhone. Marking it ready runs every screen on the iPhone, a small iPhone (the largest text too) and an iPad,
and a clip. So keep a pull request a draft while working on it, and make it one again to fix what a ready run found. A line
`iPhone-tests: search testGallery` in the last commit picks the tests of a quick run by hand. What passed on exactly the same
files isn't run again, and a change to the page or the shared engine alone runs the unit tests without pictures
(`ios/Tests/plan.mjs`). The Macs are few and shared: push when there's something to look at, not after every edit.

- `python tools/ios-check.py` waits for this branch's run and lays the pictures side by side. Look at them: a green run
  only says the words are there.
- The screens open on made-up accounts in `ios/Tests/Fixtures` (what the hidden page would answer). A new screen or state
  gets a fixture, and a test in its part's own `ios/Tests/UI/ScreenTests+….swift` (an extension of `ScreenTests`: the run
  only opens that class). No real titles, pictures or web addresses go in them.
- Shared parts, colours and type are in `ios/Dxbi/UI/Base` (its gallery is in the pictures); each part of the app has its
  own folder and `Stremio+….swift` ([ios/README.md](ios/README.md)).
- The simulator can't prove video, picture-in-picture, background downloads or real scrolling: those need an iPhone.

### Every Android screen, as pictures

The pictures on the [`screens` branch](https://github.com/Oldales/vera/tree/screens) are the design reference for what
the phone app looks like now ([DESIGN.md](DESIGN.md)). `.github/workflows/android-screens.yml` takes them again at every
change to the phone app or its generated lab data on `main`; a pull request gets the same of its own code (the run's
`android-screens` file), and can't be merged when a screen no longer opens. That takes about 10 minutes; the check passes
at once when nothing the phone lab build uses changed (`APP` and `LAB_DATA` `plugin.json` diff in
`tools/android-screens.py`; sync, catalog/Worker, Android TV, iPhone/shared-engine, unit-test, and non-Settings/Moods JS
changes don't count).
A draft takes none: marking it ready does, so wait for that run before merging. To see them sooner, run the workflow by hand
on the branch.

- `python tools/android-screens.py --fetch` gets the newest into `design/android-screens/` (not in Git). It exits 1 and
  says so when they are older than the app on `main`, or when some are missing.
- The app in them is the `lab` build: the real screens on a made-up account (`tv/app/src/lab`, over `ios/Tests/Fixtures`).
  Settings and Moods come from the plugin itself (`tools/android-lab-data.mjs`), so a new setting shows up by itself.
- **A new screen, sheet or state gets its step** in `tv/app/src/androidTestMobile/…/lab/ScreenTests.kt`, and what it
  asks for goes in `tv/app/src/lab/assets/android.json`: the run lists what the app asked for in vain.
  `vera/test/platform/android-screens.test.mjs` fails for a page of `PhoneApp.kt` without one.
- A step looks for words on the screen: when you rename a button, rename it there. `--serial <emulator> home film` runs
  only those, and `--explore "tap:Search; words; shot:a"` tries steps without writing them. Look at the pictures: a green run only
  says the words are there.
- Nothing real goes in the made-up account: ids are `tt999999xx`, pictures are drawn. The repo is public.
- The README's pictures (`.github/readme-images`) show only films in the public domain, named with their source in its credits.

### Checking the phone app on an emulator

Always check a phone change in the running app: some crashes only show up there. Keep it to few runs:

- Use `python tools/phone-check.py --device <agent-device.cmd> "Hacks" "Sicario" …` instead of a new script. One app
  start covers every title, and `--help` lists the options (second visit, restart, Streams, sideways, clips, install).
  It opens titles only through Search → More Info and never taps Play.
- Batch the fixes, then do one before/after run at the end, not one per fix.
- Don't measure scrolling or dropped frames on the emulator: the numbers vary too much to compare builds. Use a real
  phone, or say it wasn't measured.
- If a case doesn't show up in two tries, stop and report it as not seen. Cover it with a unit test if you can.
- Run reviews, `npm test` and the Gradle tests in the background while you keep working. Never run Gradle and an
  emulator check at the same time: the app stops responding and the result means nothing.

## Proofs first (Lean 4)

Ordering, eligibility, parity and state-machine rules are specified in `vera/proofs/*.lean` (`PickerSpec`,
`AdultSafetySpec`, `SeriesMergeSpec`, `PartySpec`, `ProfileIsolationSpec`, `DeleteDataSpec`, `ViewerSafetySpec`, `SubtitleAutoSpec`, `SubtitleSignSpec`, `SubtitleReadSpec`, `SubtitleStageSpec`, `SubtitleKeptSpec`, `AudioKeptSpec`, `SubtitleSyncSpec`, `ReplaySubtitlesSpec`, `BorrowAudioSpec`, `SoundShapeSpec`, `BorrowSyncSpec`, `BorrowPiecesSpec`, `SeekPreviewSpec`, `BorrowSubtitleSpec`, `SeekSpec`, `ChaptersSpec`,
`RecommendationSpec`, `MoreLikeCacheSpec`, `CalmFadeSpec`, `TvHomeFocusSpec`, `CatalogScoringSpec`, `UpdateSheetSpec`, `UpdateInstallSpec`,
`WhatsNewSpec`, `ReleaseNotesSpec`, `RefreshReminderSpec`, `SetupWizardSpec`, `LanguageMenuSpec`, `SlowStartSpec`, `StandInSpec`, `PreparedSwitchSpec`, `TvNavSpec`, `TvHomeSpec`, `TvSearchSpec`, `TvSettingsSpec`, `TvStatsSpec`, `TvFrameRateSpec`, `CastRelaySpec`, `PageHistorySpec`, `NextEpisodePreloadSpec`, `EngineLockSpec`, `EngineHttpSpec`, `SyncPaceSpec`, `SyncQuotaSpec`, `CatalogStaticSpec`, `BillboardCatalogSpec`, `SyncPruneSpec`, `SyncStoreSpec`, `DiaryStoreSpec`, `ProblemLogSpec`, `StreamRetrySpec`, `StatsHeldSpec`, `StorySpec`, `EndingTuneSpec`, …). Change the proof before the code, and keep each file clean:
`lean vera/proofs/<File>.lean` with zero `sorry`s, errors or warnings.

## Stream safety

- Adult and VR marker checks stay in `vera/picker/normalize.js`, ahead of ranking and the optional AI check.
- Every last playback decision goes through `vera/core/adult-safety.js` (`veraAdultVerdict`: allow / deny /
  unavailable, proved in `AdultSafetySpec.lean`). A failed lookup never plays with 18+ off, and the native apps keep a
  denial apart from a failed check (`VeraPlayAnswer.kt`). The 18+ opt-in applies only to titles marked adult.
- Read 18+ after the last wait, including for YouTube and other apps. A pass lasts ten seconds and applies only to the same link. Check every changed destination and keep the original verdict too (AdultSafetySpec.lean sections 11 and 12).
- Off-title releases require manual selection, even when no other copy is available. Keep the native redirect checks in sync with the picker and run the native-destination and stream-safety tests when changing markers.
- A list of cards goes by the mark of the addon's whole answer: whatever cuts a title down to a card (`previewJson`,
  `preview` in `views.js`, `normalizeMetaItem`) keeps `adult: true` on it (`titleMarkedAdult`, `veraAdultTitleMarked`;
  `AdultSafetySpec.lean` section 13). On Windows and the web TV app Stremio draws the cards itself: `coreMeta` keeps the
  mark and `restrict.card` hides them, but only as far as Stremio's core passes it on. A card it doesn't know yet has the
  page's model read once more (`coreMeta.late`), since `refresh()` waits 4 seconds.
- Stremio's core turns an addon's `genres` into `links` of the category "Genres" and drops most of its own flags: read
  genres through `veraAdultGenres(meta)`, never `meta.genres` alone.
- Carry addon and catalog adult flags into previews, player links and the native snapshot. A flagged stream
  provider alone never makes a movie eligible for 18+.
- Check the actual genre sent to a catalog, including the default chosen from required options. Keep scalar and
  list genres in sync across the plugin and shared engine. Alternate audio and Cast subtitle timing open their
  own HTTP connections and need the same destination guard as playback.
- Downloads keep their account ownership across Viewer changes. Filter marked records again for display and
  bulk cleanup, including storage sheets. Keep redirect and release marker tests in
  `vera/test/picker/native-destination.test.mjs` in sync with the shared engine.
- Test with `node --test vera/test/picker/adult-safety-flows.test.mjs vera/test/picker/adult-safety-p0.test.mjs
  vera/test/picker/adult-off-title.test.mjs` and `lean vera/proofs/PickerSpec.lean`. Use fixtures for **Wrong video**,
  since the phone saves a synced `file=` rule.

## Android notes

- **Notice clips:** an addon without the file sends a small clip that says so ("downloading"). The link check skips it before Play (`verdict` in
  `vera/picker/route-health.js`), and the player stops it however it was started (`VeraStandIn.kt`, `StandInSpec.lean`): keep the two size rules equal. It closes as a failed link
  that's tried again after a few minutes, so its words must never read as a link that's gone (`isGoneLinkError`). Opening a link can start a debrid download: never check the whole list ahead of time.
- **Your stats and History** (phone: `mobile/.../phone/ui/stats/`, routes in `StatsRoutes.kt`): one `StatsModel` (`main`), kept with Your stats on
  the back stack, asks the page (`phone.statsV3`, `phone.statsHistory`, …: shapes in `vera/stats/contract.js`). Reading an answer and
  every sentence are plain functions in `main/` that the iPhone runs too (`VeraStatsAnswer.kt`, `VeraStatsLines.kt`). A delete or Hide
  is off the page at once and sent only when its Undo has gone, or the page is left (`VeraStatsHeld.kt`, `StatsHeldSpec.lean`,
  `VeraNotice.offer(onGone = …)`): the server never takes a delete back. The pages take the time from `VeraLab.now`, so the lab's
  pictures stay the same every day; its made-up numbers are the approved sample (`tools/android-lab-stats.mjs`).
  On native TV the page is `tvui/stats/` with the same model, sentences and answers; which month the list is at, where the ring lands
  and what Back does is `TvStatsRules.kt` (`TvStatsSpec.lean`). A TV says things without an Undo button, so what's deleted or hidden
  there turns into *Undo* in the menu it was done from, and is sent when that menu closes.
- **The December story** (`mobile/.../phone/ui/story/`): the page says which slides there are (`vera/stats/story.js`, `phone.statsStory`),
  `main/.../ui/VeraStory.kt` has their words, blocks and what a tap does (`StorySpec.lean`, `VeraStoryTest`), and the slides are drawn on a plain
  canvas in units of 412 × 860. Each slide is a `StoryArt` (`StorySlides.kt`, `StoryEndSlides.kt`) that follows from the time alone: `move` says
  where block `i` is at `t`, and `StoryScene` flies it there from the slide before. So nothing in there may remember a frame. The saved
  picture is the same slide drawn on a bitmap at its `settled` moment, which is also what *Remove animations* shows and what the
  lab's pictures are of. The slides about a title or a person take their two hues from its poster, always as calm
  and as light as `StoryLook` says (`StoryColours.kt`, `StoryColoursTest`): use `ink` and `grounds()` there, not a colour of your own. A new slide needs its kind in `contract.js`, its words, its art and a step in `statsStory` of `ScreenTests.kt`. Lumi's outfit
  for a slide is `LumiPart.wear`; the last slide always has the viewer's own. The emulator's software graphics crash on it at tablet size: start
  that one with `-gpu host`.
- **Notices** (`VeraSnackbar.kt`, looks in [DESIGN.md](DESIGN.md)): say one with `VeraNotice.say` or `offer`; a screen with a `SnackbarHostState` of its own draws it with
  `VeraSnackbarHost` at `Modifier.veraNoticeRoom(LocalBarSpace.current)`, which has its own margins: add none. An answer a row has room for goes in the row (`Line(state = …)`, `VeraUpdatePrompt.check`).
- **Split series:** some catalogs keep a whole franchise under one id while per-series ids are half empty. The pure
  merge rule is `main/.../ranking/VeraSeriesMerge.kt` (proved in `SeriesMergeSpec.lean`). A merged card still matches
  the typed words through `Title.searchName`. The watch diary has the same rule in
  `vera/stats/series-merge.js`: change both, `verdicts.json` has the answers of the two. Continue Watching resumes a split as saved; Library opens the merged show
  at the saved episode. Nothing is written to the account.
- **Ids from other databases:** an addon can answer a `mal:` or `kitsu:` id with another show. Pick between addons' answers, and read the core's
  title, through `main/.../ranking/VeraTitleIdentity.kt` (`TitleIdentitySpec.lean`; iPhone: `TitleIdentity` in `TitleRules.swift`).
- **Calls:** phone playback during calls lives in `mobile/.../playback/CallAudioFocus.kt`; TV keeps the player's
  normal audio focus. Check with `CallAudioFocusTest` and `lean vera/proofs/CallAudioFocusSpec.lean`.
- **The TV at the film's own frame rate** (TV only): `VeraFilmMode.kt` has the rules, `VeraFilmDisplay.kt` the player's side
  (`TvFrameRateSpec.lean`). The window asks with `preferredDisplayModeId` as soon as the file says its rate: `VeraMkv.kt` tells an
  MKV's before its tracks are known, other files give theirs with the tracks. Until the TV has the mode and shows a picture again,
  `VeraHeldRenderer` says "not ready" and the sound does nothing at all: HDMI is gone meanwhile, a sound that starts then fails
  and Vera would go on to another stream. The same wait comes after Home or sleep. While the TV changes, `sound(changing)` keeps Media3 from
  pausing for "headphones pulled out" and has it choose the sound again, or Dolby through a receiver would stay plain stereo.
  Mode numbers change when a TV reconnects: compare size and rate (`numberNow`). Never have Media3 ask
  (`CHANGE_FRAME_RATE_ALWAYS`): it lets go at each pause, a black screen each time. Android's own setting decides since 12;
  before that `veraMatchRate`, on this TV only. An emulator has one mode, so it never switches: only a TV over HDMI shows it.
- **Subtitles on one spot:** Media3 draws each line on its own, over any other on its spot. `VeraSubtitleStack.kt` joins
  such lines into one block just before they're drawn (`PlayerActivity`'s `Renderers`, after `VeraSubtitleClean`), and
  remembers each line's row until it ends, for every format, in the file or from an addon (`SubtitleStackSpec.lean`).
- **Signs (ASS lines with `\pos` or `\move`):** Media3's parser drops a line's own size and colours, so
  `VeraSubtitleSigns.kt` writes them in front of the sign's words before parsing (`parserFactory(signs = true)`, the
  player only: the cast converter must stay without). `VeraSubtitleLayer.kt` takes them off again, draws signs in a view
  of its own at the file's size and colours, and moves dialogue off them (`VeraSubtitlePlace.kt`,
  `SubtitleSignSpec.lean`). Set the dialogue's size through `VeraSubtitleLayer.setTextSize`, never on the
  `SubtitleView`: it has to be measured too. A `\move` sign is drawn where it is at that moment; dialogue keeps off its whole
  way, so it moves once (`sweep` in the proof). A line in a video file learns its start time only at the renderer
  (`TimedSigns` in `DelayedText.kt`). Hidden words (`\alpha&HFF&`) go, but in a sign they keep their room: files draw one
  sign's halves as two lines. Not followed: rotation, fades, `\clip`, fonts and drawn shapes. Copies of a sign on one spot
  become one (`VeraSubtitleSigns.layers`). Signs near each other can overlap. A moving sign goes by the frame on screen
  (`VeraFrameClock.kt`), not the player's position, which is a few frames off when paused.
- **Jumps in the player** (`VeraSeekMode.kt`, `SeekSpec.lean`): the viewer's own (±10 s, the bar, a slide, Skip intro, the small
  window's buttons) go through `veraJump` or `veraStep`, which may land on a keyframe nearby; a plain `exo.seekTo` is exact (watch
  party, subtitles, reopening, `MediaSession`). With no keyframe that near, `VeraOwnText` makes it exact too, also in HLS and DASH: Media3 alone
  goes to the edge of what it may, 5 s off and just as slow. Never call `setSeekParameters` anywhere else, and don't use bare
  `CLOSEST_SYNC` for ±10 s: with keyframes over 20 s apart, forward goes back. The remote player's bar only jumps when the finger lifts (`SeekDrag`).
- **Before a video loads, nothing may wait** in `PlayerActivity.onCreate`. `PlayerHooks.prepared()` comes right after
  `exo.prepare()`: what can be late starts from there. The main thread is quiet long before the first picture, so what takes
  time on it waits for `onRenderedFirstFrame` and the 180 ms the loading screen fades over it, as Google Cast does
  (`CastWithPicture`).
- **The link check's connection is the player's** (`VeraHttp.streamClientBuilder`): OkHttp shares a connection only between clients
  with an equal `Dns`, so never set one on a stream client. The check's guard against this device's own addresses is in `StreamDns` and,
  for connections the player already has, `localGuard`. A short answer is read to its end, for 150 ms at most:
  `call.cancel()` closes the connection.
- **Slow connections** (`SlowStartSpec.lean`): the numbers and rules are in `VeraSlowStart.kt`, `PlaybackHealthEngine` measures and
  asks them, `VeraLoadControl.kt` waits by them (it wraps Media3's own: forward every method, a test checks). The page
  sends `veraLighter` (`veraLighterStreams`): lighter copies in the picker's order, each lighter than all before it, so the
  first that fits is the best that fits. `qualities` stays one row a resolution. The loading screen's switch is *lent*
  (`veraLast.lend`): not kept, nobody blamed, and the next episode goes by `lentFrom`. An offer's switch carries its
  bitrate cap (`veraSwitchMaxMbps`), a pick from Quality has none.
- **The loading screen's button** (`PreparedSwitchSpec.lean`; the phone only): `VeraSlowStart.classifyStartup` says why a start is
  slow, and no button shows before a copy answered. `phone.veraPrepareSwitch` asks them one by one with `veraLink` (`route-health.js`:
  3 for a button, 6 for a playback; asking a copy that isn't ready can start a download, so those never are) and `stillSo` looks
  again when the answer comes. The tap plays that very copy (`exact`), never a stand-in. *Try another source* is offered once:
  `veraSourceTries` goes along with whatever replaces a playback, except a pick from Quality. A saved speed counts as this
  network's only when it was measured in this run on this Wi-Fi or cable (`measuredOn`), else for half an hour.
- **Many subtitle lines at once:** Media3's renderer reads one line each time it draws, too few after a jump into a scene
  with a sign per frame. `DelayedText.kt` reads on until it's in time, 64 lines at most while it plays (`SubtitleReadSpec.lean`).
- **Tracks that don't play aren't loaded** (`setLoadOnlySelectedTracks` in `VeraPlayback.kt`), so Media3 has nothing of an
  unselected track for the part that is loaded. `VeraOwnText.kt` therefore serves both the video's own embedded subtitles
  (`VeraTextTracks.kt`, `SubtitleKeptSpec.lean`) and its own progressive audio tracks (`VeraAudioTracks.kt`, `AudioKeptSpec.lean`,
  tapped alongside `SubtitleSync` in `VeraSoundTap.kt`) directly from bounded memory caps without cancelling the HTTP connection
  or flushing buffered video: inactive audio tracks trim to 2 s behind playback under a cap of 64 MiB on a phone (32 when the app gets less than 480 MiB) / 12 MiB on a non-low-RAM TV, the one left last dropped last,
  and the active audio track pauses `continueLoading` once ahead (unread) bytes reach 24 MiB phone / 16 MiB TV with ≥10 s ahead
  (single-audio TV files pass through to Media3 directly). Only when a track was evicted over its cap (or an in-buffer seek lands
  outside retained audio) does the video reload (`onReload()`). Reload-free standby track slots (`VeraStandbySlots.kt` +
  `VeraTrackSelector`) also let `BorrowSource` (2 FFmpeg + 2 MediaCodec slots) and `VeraLateSubs` (2 text slots) activate borrowed
  audio and addons' subtitles via `TrackSelectionOverride` without `exo.setMediaItem` reloads; the emulator's own H.264 decoder
  can still hang on a reload right at a start: use the software one.
- **Subtitles change and move without a seek** (`VeraTextSwitch.kt`, `SubtitleKeptSpec.lean`): next to a progressive video every
  addon subtitle, there from the start or come later, is a `LateSubtitle` in a `VeraLateSubs` slot, never in the `MediaItem`;
  `PlayerTrackController` turns on the one the page marked `start` once it knows the video's own (`startsWith`,
  `SubtitleAutoSpec.lean`). With − and + `DelayedText` moves only the lines (`VeraTextLines`) and has the renderer start over, on
  the playback thread; every place those lines are read from is the video's less the delay. HLS and DASH (`VeraOwnText.hosts`
  says no, `textSwitch` is null) keep their files in the `MediaItem` and the seek, and so do lines Media3 serves itself, like
  closed captions (`DelayedText.needsSeek`). A slot gets other files later, so what's made for a file (`VeraSubtitleLead`) goes by
  that file's own id, never the slot's. The viewer's own picks drop a file still on its way (`host::userSubtitleAction`, phone and
  TV); one Vera picked that can't be had makes way for the next (`onLateSubtitleFailed`).
- **Picture subtitles (PGS, VobSub, DVB) stay packed until their track is on** (`VeraPictures.kt`, `SubtitleKeptSpec.lean`). By itself
  Media3 draws every picture of every track as the file loads and keeps it as a PNG (`CueEncoder`, never as a raw bitmap).
  `VeraExtractors` gives its readers a parser factory that says it doesn't know these kinds, so they hand on what is in the file;
  `VeraTextTap` keeps that deflated in `VeraTextTracks` and tells Media3 of the track only. Deflated on purpose: a PGS packet as it
  is takes about twice as much as its PNG. The track that is on is unpacked by one thread, four pictures ahead of the player, never
  on the player's own thread. The player reads on as long as there is something, so all that has loaded is soon unpacked: it stays so
  for the track that is on, within a quarter of the packed room (`Track.keep`), and a jump back unpacks nothing twice. Don't hold
  pictures back by where the video is instead: the subtitle delay has no limit, so the renderer can be far ahead of it. A DVB packet may
  only say what changes on the page, so after a jump the ones from the last fresh packet on are unpacked again first (`Track.before`),
  and `passed` keeps those. The screen size and the ancillary page's colours and shapes outlive a fresh packet, but not
  `parser.reset()`: each line has the last of them from before it (`Line.setup`), and those go in first. `VeraPictures` catches
  `OutOfMemoryError` itself: on the loader's thread Media3 did. A stopped video hardly draws, so there the player waits for the
  pictures that have started (`Track.due`), also for the empty one that takes the last away, 200 ms at most for all of them after a
  turn (`Track.until`); what isn't there by then comes with a later drawing. One that plays never waits.
- **Signs are drawn by libass** (`VeraSignStage.kt`, `SubtitleStageSpec.lean`), on a thread of its own. A sign's line travels
  behind the words of its cue (`VeraSignLines.kt`), `DelayedText.kt` takes it off, `VeraMkv.kt` hands over the file's
  fonts. `VeraFrameClock` tells of each frame about 50 ms early and `VeraFramePace.kt` guesses the next one; a drawing
  made for a guess only stays when the frame that comes has the same lines. `VeraSubtitleLayer.kt` still works out where signs
  are, to keep dialogue off them, and draws them itself where libass isn't used (Android 7, or it can't load or has no room left for its font settings: `broken`). Its library loads there too, for the first sign, so
  other videos never pay for it. Dialogue never goes to libass: it keeps the
  viewer's look. The emulator is too slow to judge a sign's timing by; the ARM build there also can't see the font settings.
- **The credits by their music** (phone player, `EndingTuneSpec.lean`, how it works in [tv/README.md](tv/README.md)): `EndingTune` (pure, in `main`) finds the ending two episodes share, `EndingEar` feeds it from the
  sound that's loaded. It only says when the Up Next card comes (`veraUpNextAt`). Never put it in `veraCreditsStart`: that marks episodes watched.
- **Subtitles that sync themselves** (the phone's player and its casts, `SubtitleSyncSpec.lean`, how it works and its results in
  [tv/README.md](tv/README.md)): `SyncSpeech`, `SyncEar`, `SyncMatch`, `SyncRules`, `SyncDirector` and `SyncHearing` are in `main` and the
  iPhone app runs them too (`front/Sync.kt`, [ios/README.md](ios/README.md)), `SubtitleSync.kt` joins them to Android's player. `VeraSubtitleLead` shows a file at Vera's timing: the renderer goes on
  reading its own track and what it draws is dropped, so a change needs no seek. What the viewer adds with − and + stays the
  player's own delay, on top. The numbers in `SyncMatch` were set by tests on real episodes: don't tune them on one video.
  It starts from `PhonePlayer`'s `listener`; the TV app has none, so nothing of it runs there.
  While casting, `CastSync.kt` does what `SubtitleSync` does: `CastEars.kt` reads the sound from the video's link with the relay's
  own reader, and `SyncHearing.kt` says which pieces are needed. A guess for a piece past what was heard spoils a
  `SyncMatch` for good: `SyncHearing` takes a new look instead (`SyncDirector.look`).
- **The Subtitles and Audio menus** (phone player, cast sheet, TV player, iPhone) list languages, not files (`VeraLanguageMenu.kt`, pure, `LanguageMenuSpec.lean`,
  `VeraLanguageMenuTest`): what is grouped, its order, its names and which version a tap plays belong there, not in
  `PhoneControls.kt`, `phone/ui/cast/CastLanguages.kt` or `PlayerControls.kt`, which only draw it. The order is by the viewer's settings (`subtitleMenuLanguages`, `audioMenuLanguages`, a cast's `CastLanguages`), never by the last
  pick, and a language keeps the row it got when it was first seen (`MenuRows`): what comes in late only adds rows.
  The TV player draws its open menu again after each pick and each change of tracks (`redrawTracks`), and finds the remote's row by its key.
  The iPhone has the same rules in Swift (`ios/Dxbi/Player/LanguageMenu.swift`, `LanguageMenuTests.swift`): change both.
  A part of the sheet that reads the player and is given nothing that changes has to read `changes` itself, or Compose leaves it as it was (the subtitle switch stayed off).
- **Sound that changes its channels on the way** (`VeraSoundShape.kt`, `SoundShapeSpec.lean`): Media3's FFmpeg decoder sets itself up
  for the first sound only, and with fewer or more channels later it reads from nowhere: a native crash (`swri_audio_convert`), also in Media3's newest.
  Two things keep it out. `cpp/veraffmpeg.c` takes the place of that step for every such decoder (`VeraFfmpeg.ready`, asked before the first one is
  made): it looks at each piece FFmpeg decoded and makes the same channels of it as before. And where the samples say it themselves,
  `VeraShapedRenderer` and `CastFfmpegDecoder` go on with a new decoder, so a film that turns to 5.1 plays as 5.1. The headers in `cpp/ffmpeg`
  are of the FFmpeg inside Jellyfin's `media3-ffmpeg-decoder`: when that moves on, change them and `VeraFfmpeg.VERSION` with it.
- **Audio from another copy** (phone and native TV beta; shared in `src/main/.../playback/`, `BorrowAudioSpec.lean`, `BorrowMixSpec.lean`, how it works in [tv/README.md](tv/README.md)):
  `BorrowedAudio.kt` decides, `BorrowPool.kt` opens up to four copies side by side (on a small TV two are held at a time, and a bad one makes room for the next), `BorrowRules.kt` has the pure rules (which one
  plays, which is the spare), `BorrowTrack.kt` loads. On Android TV `VeraMediaCodecAudioRenderer` (`VeraStandbySlots.kt`) keeps
  `BORROW_FF_IDS` off `MediaCodecAudioRenderer` so HDMI passthrough never steals a standby slot, while the TV's own tracks stay untouched.
  It takes the place of Media3's as that is made (`VeraAudioRenderers`): each audio renderer makes itself the sound output's listener, and the
  last one made stays it, so one made after FFmpeg's would silence that.
  What a TV may hold is `BorrowLimits` (`tvLimits`, `tvHeld`), added up in the proof: anything new that keeps bytes needs its place there.
  `DevicePlatform.stremio()` returns `VeraSaved.stremio` on phone and `Phone.stremio` on native TV (`null` on web TV).
  `DevicePlatform.indexBorrowSubtitles(...)` stays phone-only so `BorrowSubtitles.kt` remains in `src/mobile/`.
  `PlayerControls.kt` draws `TvAudioMenu` again only when what it shows changed. A row's key must stay the same while its sound is looked for,
  comes and goes (`versionId`), or the ring jumps to the top. A copy that isn't the winner is closed at once; of the spare only the index
  is kept, with the file's length, since its link can lead to another file by then. When the sound is lost, what's loaded plays on
  (`stop`, not `close`) while the spare gets ready, once, after 18+, the viewer and the place it led to are asked again. When the player
  itself fails while a borrowed sound plays, `BorrowedAudio.failed` goes on with the video's own (`itsFault`); after a crash of the app
  (`VeraExit.crashedSince`) it doesn't come back by itself (`comesBack`).
  The player only sees a stand-in's format when it picks a borrowed sound, so whether this phone can play the real one is asked before, in
  `BorrowedAudio.plays` (`BorrowRules.opens`): a new kind of sound needs its decoder and what that reads from the header there.
  A host that is gone never says so: `BorrowRules.givenUp` goes by the clock, not by the player, which says READY and BUFFERING in turns while its sound has run out.
  `VeraMediaGuard`'s `stillAllowed` is asked at every hop; only what's borrowed passes one. `BorrowLog.kt` writes numbers to logcat's
  `VeraBorrow`: never a connection's own message, which names the host. Every request goes through
  `BorrowPace` (one for all names of a service), including redirects and reopened responses. Use a local Range server for measurements.
  The loader reads the current picture position and buffered video duration through `follow`. Only initial loading calls
  `prime`, and Media3 discontinuities call `seek` only for real seeks, seek adjustments, or moves of at least 500 ms.
  MKV cluster lengths can create parallel walks. A later walk's samples wait for the preceding walk to reach that boundary.
  When the host has request allowance (`left >= RESERVE`), the reader hops from the start so it does not compete with the film
  for half the line. Whole-file streaming is only for low request allowance (`left < RESERVE`), and when the film has less
  than 10 s buffered a stream stops at 5.5 s ahead or 8 s elapsed, and opens again below 3.5 s;
  an open one goes on until 40 requests are left again. A buffered tail that arrived with EOF is drained once
  before refusing. A round takes only places up to `window` past the last sound (8 s at first), so the first sound comes with
  little else; with 15 s there, or 5.5 s when the film is about to stop, a film with little buffered has the line to itself
  (`restAt`). A film that isn't loading (`isLoading`) needs no line. The loader releases any open stream after a seek, track change, hopping fallback, or enough sound.
  A host that sends one piece at a time (`BorrowSinglePiece`; a 429, 403, 503 or 200 isn't that) lends only the sound of an MKV of at
  most 5 Mb/s, read whole by `BorrowSeqReader`. It ranks below every copy that sends pieces, and one doesn't end the wait for those
  (`BorrowPool`). The line has to have room for both when it's chosen (`hasSequentialHeadroom`), and `BorrowFilmWatch` gives it up
  when the film has under 10 s loaded and gains nothing for 6 s. It stops at 30 s of sound and goes on below 15 s; beside a film with
  little loaded that's 5.5 and 3.5 s. Keep those gaps: each time it goes on is a request. `BorrowTrack` keeps heard sound by size, 64
  bytes counted extra for each piece of it: change `behindBytes` wherever `at` moves (`BorrowBehindSpec.lean`). While it plays, the video's own track left for it (`home` in
  `VeraAudioTracks`) is never dropped from memory and has the playing track's limit, so going back needs no reload.
  `BorrowSource` must not lower the buffered position: Media3 calls a player stuck that has under 500 ms and loads nothing.
  The track holds back its own readiness instead.
  **On the phone it's mixed in** (`BorrowMixSpec.lean`): `BorrowMixer.sink` wraps the player's sound output, `MixBlend` is the sum (no Android in it),
  `BorrowDonor` decodes. The player then never selects the borrowed slot: ask `BorrowedAudio.mixed`, not `currentTracks`, for what is heard,
  and tell whoever goes by the tracks through `onMixed`. As many samples must come out of `mix` as went in, and one the output
  didn't take has to be offered again as the same buffer. A new language or timing is one more voice that rises while the last sinks: never change a voice's place.
  `MixRing` goes by frames of the copy's own file; `laterUs` is only added where it's read. With the mixer the page's
  answer SWITCH only sets `offer`: nothing but `takeOffer` closes the player. What loads before it's asked for passes `early`, and the page then looks nothing up.
  A borrowed track has one reader: call `BorrowMix.close()` before the player selects its slot, `own()` only mutes it.
- **Subtitles on jump back** (`ReplaySubtitles.kt`, `PlayerTrackController.replayJump`, `ReplaySubtitlesSpec.lean`): only the ±10 s
  step starts one, and it ends at a place in the video. Nothing in it may save a choice or load the video again
  (`mayReloadText`). `subtitleFileOn` leaves a replay's file out, so sync and casting don't take it for the viewer's
  choice. A file that comes late asks `canShowReplay` before it shows.
- **Subtitles from another copy** (phone only, `BorrowSubtitleSpec.lean`): `BorrowedSubtitles.kt` says when a copy is asked: only with the
  Subtitles menu open, at most two copies nobody opened yet, and never while the film buffers or borrowed sound gets ready
  (`BorrowPatience` stops a request halfway and sends it again). It reads the player on the main thread only. Its tracks have the
  address `borrow-sub://<copy>/<track>`: no host or file name in it, and only one the viewer picked is ever fetched.
  `BorrowSubtitles.kt` reads the MKV. Every size and count a file gives has its cap before memory is taken, summed too: a new
  field that's read needs one. `BorrowSubtitlesMkvTest` compares its text with ffmpeg's of the same file (`testMobile/resources/borrow`).
- **Seek previews (phone only, `SeekPreviewSpec.lean`, `SeekPreview*.kt`, `vera/playback/seek-preview.js`, how it works in
  [tv/README.md](tv/README.md)):** single keyframes of a small copy of the same length (or the film itself), read over `BorrowLink` and decoded in software.
  `SeekPreviewRules.envBlockReason` says when nothing may be read, also while a read is under way (`guardRead`). Only a copy that says it's cached
  is opened, since nobody asked for it. No picture and none coming means the plain time, never an empty box (`mayWait`).
  The saved pictures show what someone watched: `SeekPreviewCache.clearAll` and `clearViewer` go with every way to delete data.
  **Its − and +** (`BorrowSyncSpec.lean`): `BorrowTrack` has what the viewer wants (`wantUs`) and what is in the times the player is told
  (`usedUs`, set only in `go`); `BorrowShift`, an audio processor before `SoundMode`, does the rest on decoded sound. Never turn to another standby
  slot for a small step: Media3 buffers until the new decoder gives sound, and the picture stops. `turn` tells the processor that `go` ran, so
  nothing is moved twice. The player resets its line of sound after `BorrowSource` said which sound it reads, and flushes it whenever its clock begins
  again: `onReset` may not forget the sound, `onFlush` starts at nothing. The number on the screen says nothing about what is heard: record the
  sound inside Android (scrcpy's `--audio-source=output`), as the emulator's own recorder is often silent. The offset belongs to two files (`BorrowTiming.files`), so another copy starts at 0.
  **Whether it fits** (phone, `BorrowSyncSpec.lean` sections 5, 7 and 8, table in [tv/README.md](tv/README.md)): a manual pick can mix a checked stretch early
  (`BorrowPreview`) only with a matching distant sample, one in the middle third. Keep it bounded in `MixBlend` until the full check passes.
  `followPreview` may extend it only from the current end, using buffered sound in video time. A `BorrowBufferCheck` belongs to that preview, boundary and
  preferred track. Only the need for a longer quiet-scene check survives a wait. Never accumulate the measured difference, save it as a verdict
  or treat it as *Play anyway*. `BorrowTrack.map` is what was found and `move` the viewer's part: keep them apart. An exception, a timeout or silence is `Unsure`, never `Another`.
  What's `Unsure` is listened to further (`BorrowListen`, section 6): each third of the video needs a shift that a second place has too. Fewer is a shared opening. Only `BorrowedAudio.listen` and `listenOn` start it, and every new pick ends it (`stop`).
  In the menus, a tap may only be ignored when rows really moved (`BorrowSubtitleRules.movedAt`), never because something arrived.
  **In pieces** (`BorrowPiecesSpec.lean`): `BorrowMap` says which place of the copy belongs to which place of the video. The track keeps the file's times and everything in
  `MixRing` has the video's. A map that isn't `simple` can only be mixed, and what isn't `known` in it plays the video's own sound: never fill it with a guess.
  Begin loading a copy only once a place agreed (`likely`): all copies can be on one host, and `BorrowPace` runs out. `BorrowFitRules`' numbers are from 25 files: don't tune them on one.
  `sameLength` stays 500 ms for subtitles, seek previews and TV; only `lengthFits` lets more in.
  The TV has none of these: its `soundShift` is null, and only `PhonePlayer` hands `BorrowedAudio` a `BorrowCheck` and a `BorrowProof`.
  `BorrowSyncCheck` only writes numbers down (`borrow-sync.jsonl`): nothing may read them to move or choose a sound, and a line may hold nothing that
  could tell which film it was. `BorrowSyncMatch`'s numbers come from a prototype on 122 pairs: don't tune them on one film.
- **The dialogue's edge** is a hairline and a soft shade, parts of the text's size (`VeraSubtitleEdge.kt`); Media3's own
  is a hard 2dp whatever the size.
- **Dolby Vision's Profile 7** (`VeraDolbyVision.kt`, `PickerSpec.lean` section 10): `VeraDolbyVisionTap` around the file's reader hands the
  player the HDR10 picture under it when the device can't show it. The format keeps a codecs string, from the picture's own SPS, so decoders are still
  chosen by profile and level. What the device doesn't tell changes nothing. The picker's `decodesDv` needs all of `dv5`, `dv7` and `dv8`
  from `veraDecoders`; without them the old rule holds. A list for a TV asks nothing of this phone's decoders or failures: `castShows`,
  by Google's list for cast devices, as the receiver doesn't tell. A cast of such a video is `onlyThroughPhone`: `CastLoad.withoutLink`.
  The test files in `test/resources/dolby` are drawn, not from a film. An emulator can't show whether a real decoder skips the second picture.
- **Casting:** Google Cast's first start takes 0.15–0.25 s, so a title page starts it once drawn, mostly in the
  background (`CastStart.kt`, `CastStartSpec.lean`). `Cast.context`, `Cast.connected` and `Cast.watch` wait for that
  start: use them for Play, and `rememberCasting()` or `Cast.ready` while a screen is drawn. The phone's player never waits:
  `Cast.whenReady` tells it, and it sends the start 0.25 s after its first picture (2 s without one at most).
  One playback on the TV is a `CastRun` (no SDK in it, so `CastRunTest` plays the TV through `CastTv`); screens read
  `Cast.state` and call `Cast`. Each load carries its playback and number (`customData`), and a status about another one says
  nothing. **A TV can't move a subtitle's lines**, so it gets the file that shows as 57 copies (`CastCopies.kt`), and a new timing is
  a switch between them; `CastTrack.file` says which subtitle a track is a copy of, and what the server tells of goes by that. What Vera finds goes
  through `CastRun.fit`, which loads the video anew three times at most for one subtitle.
  A TV's word PLAYING isn't playing: that takes a place that has moved on a second (`CastMoving.kt`). Subtitles come from
  the phone (`CastSubtitleServer.kt`), else from the addons' links. `CastService` runs for every cast, or Android freezes Vera.
  The cast screen, its sheets and the bar over the tabs (`phone/ui/cast/`) draw a `CastUiState` and call `CastActions`,
  never the SDK; `CastPlug.kt` is the one place that says which. What a state shows is `CastRules.kt` (pure,
  `CastRulesTest`), sizes are `CastSizes.kt`. The screen is a layer in `PhoneApp`, not an Activity, so its picture can fold
  into the bar (`CastHost.kt`); `CastControls` only sends our notification there (Google's is off, its media session isn't: that's what the volume keys use). To see every state
  without a TV, open the lab in a debug or preview build: `veralab://cast/03a` (`src/castLab`, ids in
  `CastLabFrames.kt`, `motion` runs, `app` puts the fake TV in the whole app). The lab is never in a release.
  Play with a TV connected first asks for a quality (`CastChooser.kt`): the title page owns the question, `CastLayer` draws it.
  What each quality plays comes from the plugin (`castQualities` in `vera/phone/streams-bridge.js`, `castQualityPick` in
  `PickerSpec.lean`), and `quickPlay.veraCastQuality` keeps it for the next episode. With "Choose the stream myself" ticked a tap
  opens the list in that quality instead (`StreamPicker`'s `startQuality`); the tick isn't remembered.
  What comes after a video is asked of the page: `CastLooking` holds the wait for the next episode, a spare or another stream
  through `PlaybackBus`'s transition tokens, and `CastComing` is a cast that hasn't been sent yet. `CastKeeper` (`CastKept.kt`)
  keeps the running cast and its viewer in the app's own storage, so `Cast.pickUps` can go on with it after a restart, and only
  for that viewer; anything else on the TV gets plain controls (`CastFound`). All of it is specified in `CastSessionSpec.lean`.
  Sound a TV may stay silent for, or in another language than the TV would start with, goes through the phone: `CastRelay.kt` serves the video as HLS on the Wi-Fi, its picture
  repacked (`CastFmp4.kt`) and its sound made AAC (`CastRelayStream.kt`, cuts and fallbacks in `CastRelayPlan.kt` and
  `CastLoad.kt`; `CastRelaySpec.lean`, `CastLoadSpec.lean`). A receiver starts an MKV's first sound, whatever the file marks as
  default; only an MP4's mark counts. A TV reports no error for sound it can't decode, so check a
  change on a TV or in Google's receiver page (`webkitAudioDecodedByteCount` stays 0 when it's silent).
- **Stremio's page changes late:** its router pushes and replaces pages through view transitions, whose callbacks run
  frames later. `vera/bridge/page-history.js` drops one that comes after a newer page (`PageHistorySpec.lean`).
- **`MainActivity`** is `singleTop`. External links route through `VeraLink.kt` (`CLEAR_TOP | SINGLE_TOP`); a direct
  VIEW filter can open a second copy.
- **Icons:** Search Mood and Genre icon art lives in `tools/icons/vera-icons.js`. Run `python3 tools/icons/icons2kt.py`
  after editing it (`--check` verifies `SearchIconArtwork.kt`).
- **Lumi** (the mascot) and its loading screens follow [DESIGN.md](DESIGN.md). `LumiLaunchTest` and `LumiPeekTest`
  pin the timings. Keep `LumiArtwork.kt`, `VeraLaunchIntro.kt`, `vera_splash_lumi.xml`, `ic_lumi_foreground.xml`,
  `ic_lumi_monochrome.xml`, and `vera/branding/make-mobile-icons.py` (`ic_lumi.png` / `lumi-banner-mark.png`) in step.
  Touch on the three loading screens is shared: `LumiTouch.kt` (the finger), `LumiStagePlay.kt` (star, petting, nap,
  goodbye), all owned by `LumiStagePhysics` so it survives the handover to the player. Rules in `LumiTouchSpec.lean`,
  checked by `LumiTouchTest`; Flare's numbers by `LumiFlarePoseTest`. `LumiLife.kt` has the landing blow, the loose tuft
  and the leading eyes (`LumiLifeSpec.lean`, `LumiLifeTest`). After a touch change, check all three screens.
  Little Lumi's looks, tosses, sighs and springs are in `LumiMarkLife.kt`, under `LumiMarkPhysics` (`LumiMarkLifeTest`).
  It asks for no frames while it rests: anything new that moves must keep it awake (`idleWaitS`). The TV shares this code
  and the launch, and passes `lively = false` to keep its simple loops.
  `LumiAppearance` reads both five-field and eight-field looks, and `LumiCatalog.currentId` maps removed options to
  the ones that replaced them. Use `withHeadwear` and `withEars` to resolve
  overlaps. Eyewear stays independent. `LumiPortrait` shares the loading artwork with launch and Little Lumi.
  Check the five sizes and the compact gestures with `LumiWardrobeTest`, `LumiMarkPhysicsTest` and the matching
  proofs in `vera/proofs/LumiWardrobeSpec.lean` and `vera/proofs/LumiMarkSpec.lean`.
  Only the newest Lumi on screen shows (`LumiOnScreen.kt`, `OneLumiSpec.lean`, `LumiLineupTest`). `LumiMark` and
  `LumiCompanion` follow this by themselves. Sheets and dialogs count as in front of the page without
  help. A new full-screen Lumi stage calls `LumiCoversScreen()`, a new pager wraps each page in `LumiPageOf`.
- **Poster to title page** (`ui/shared/TitleFlight.kt` has the numbers, `VeraTitlePage.kt` the drawing;
  `TitleFlightSpec.lean`, `TitleFlightTest`): a new poster that opens a title page takes `rememberVeraPoster(title)`,
  `Modifier.veraPoster(it)` before its clip, `veraPosterWords(it)` around anything drawn over the picture, and opens
  with `it.open { … }` (`VeraHoldBox(page = title)` does all but the words). The page is popped only once it has landed.
  `VeraNav.kt`'s split wait and `SeriesMergeSpec.lean` count on the 720 ms hold in `veraHoldIn`/`veraHoldOut`: change
  them together. Back handlers inside the NavHost listen to the page's own dispatcher, not the activity's; one in a sheet or dialog
  listens to that window's. A sheet whose Back does more than close it also needs `shouldDismissOnBackPress = false`.
- **Back held on a title page** (`VeraHoldBack.kt`, `HoldBackSpec.lean`, `VeraNavTest`): `veraHoldBackSteps` counts the
  screens from the first title page up, and `VeraTitleMotion.leaveAll` pops them one by one, never by route: the same
  search can be on the stack twice.
- **Stream tickets** (`StreamTicket.kt` the row, `TicketRip.kt` the numbers, `VeraTicketPaper.kt` the drawing, `VeraTicketFlight.kt` the
  rip; `TicketRipSpec.lean`, `TicketRipTest`, `VeraTicketTest`): all of the rip is worked out from the ms since it began, so the
  player's loading screen (`VeraStarting.HandoffSnapshot.ticket`) goes on with it where the app's left off: keep no state of its
  own in it. The list's sheet is a window over the loading screen, so the rip runs on a still of both windows (`PixelCopy`, made off
  the main thread, which is busy drawing the loading screen); without one in `STILL_MOST` the loading screen fades in. The sheet
  is made invisible once the still is drawn, then closed: its own way out would show over the ticket. While it's still there
  (`ripping`) it takes no other tap, closing it calls the stream off, and whatever opens the list again lets the flight go first
  (`letGo`), or the sheet stays invisible. Material's sheet can also drop its opening when the list is laid out again halfway: the page opens it once more. Which ticket is torn comes from `VeraStarting.outcomes`, by the request's token (torn when it is given up without a picture, whole once it shows one): the page's
  `VeraPickFailed` comes only for a stream the viewer picked, never for Vera's own pick. In the lab a tap opens `android-player.json`;
  `fails` in a fixture lists the streams whose player finds nothing (`android-torn.json`: each the first time; `failTimes`), and `android-ticket.json`
  never gets past the loading screen.
- **Very large composables:** R8 can write a huge function in a way Android refuses to load. Unit tests and debug builds
  don't show it; the app closes when the screen opens (`DetailScreen`, 2026-12). Before shipping, install the optimised
  APK and open the screen, or push its `classes*.dex` to an emulator and run, as root,
  `/apex/com.android.art/bin/dex2oat64 --dex-file=<dex> --oat-file=/data/local/tmp/o.odex --compiler-filter=verify
  --abort-on-hard-verifier-error --instruction-set=x86_64` (exit 1 = rejected; `cmd package compile` says Success
  either way). The fix is to split the function: it passed at 214 registers and failed at 250 and 276.

### Compose traps seen here

- With *Remove animations* on, the animation scale is 0 and every tween and spring ends in its first frame, so a
  `tween(VeraMotion.Dur.Calm)` is never seen. Whole screens fade through `VeraCalmFade` (the NavHost, Settings' sections);
  an `AnimatedContent` under it needs `SizeTransform(clip = false)`, since its clip is a layer that outlives the old
  screen and already draws the new one.
- `GraphicsLayer.toImageBitmap()` blocks the main thread: 20 ms and more on the emulator at any size, at times 200.
- A text field inside a box shrunk to an icon still takes tap and focus before the box's click.
- At the top of a list, Android's stretch eats the pull: `onPostScroll` gets nothing, `onPreScroll` only the first
  moment.
- `pointerInput(Unit)` captures initial values: read changing state through `rememberUpdatedState`.
- Passing a local function as `::name` can freeze values from the first composition. Pass `@DontMemoize { name(it) }`
  and read `remember`ed state, not a plain `val` copy.
- Declare local `@Composable fun`s before calling them.
- Returning to a scrolled screen must restore the folded header so it doesn't overlap content.
- Material defaults (bottom-sheet handle area, `Switch`, `TextButton`) are bigger than the designs: use the design's
  sizes, and animate a control's text colour together with its background.

## Versions and releases

- The version is `vera/UPSTREAM` (`X.Y.Z`) plus `vera/REV` (`R`): `X.Y.(Z*100+R)`. A release-worthy change bumps
  `vera/REV`, runs `node vera/version.mjs`, and adds `vera/notes/<version>.md` in the same commit.
- Release notes in `vera/notes/<version>.md` are written for someone opening the app to watch something, not a developer
  (plain language, no file/class/internal/security-plumbing jargon). `vera/release-notes.mjs --check` enforces this for
  `2.38.624+`: every bullet uses `- **Area:** One short plain sentence.` (preferred compact format) or the legacy
  `- **Short title** — One short plain sentence.` format (title ≤ 45 chars, body ≤ 220 chars, no backticks or
  technical/security-plumbing jargon), and each device's combined view (`All devices` + that device) stays within 15
  bullets and 1800 chars; roll behind-the-scenes security/plumbing fixes into one plain line unless the viewer needs to
  do something. Files must start with `## What's new` followed only by the device headings that have changes:
  `### All devices`, `### Android phone and tablet`, `### TV`, `### Windows`, `### iPhone and iPad` (omit empty
  headings). Inside each device section, group bullets under optional `#### New`, `#### Improved`, and `#### Fixed`
  category headings (merged across `All devices` + the current device in `New → Improved → Fixed` order, proved in
  `ReleaseNotesSpec.lean`). Check with `node vera/release-notes.mjs --check <version>` or preview the published body
  (which appends `## Which file do I download?` and checksums) with `node vera/release-notes.mjs --render <version>`.
- Pushing to `main` runs `.github/workflows/build.yml`, which validates `vera/notes/<version>.md` before building,
  tests, builds every platform and publishes a release with the files listed in `vera/FILES` (including
  `SHA256SUMS.txt`). `beta/<name>` branches publish pre-releases through `beta.yml`, generating per-build categorized
  notes from commits since the previous beta or release tag (`vera/beta-notes.mjs`; commits that touch only docs, tests
  or the `ios/install` website are left out: `NON_APP_PATHS`) for the GitHub pre-release, the
  bundled `whats-new.md` (`VERA_WHATS_NEW_FILE`), and SideStore's `vera-beta.json`.
- **A beta builds on the last one.** Vera Beta installs the highest build number, whatever branch it came from, so a beta
  has to hold all of `main` and all of the beta before it, also one still being built. `vera/beta-lineage.mjs` checks it
  before anything is built (`BetaLineageSpec.lean`) and names the commits that are missing. Before pushing to
  `beta/<name>`, merge `origin/main` and the newest `beta-*` tag (`git merge`, not cherry-pick: a commit is followed to
  its pull request by its SHA). To leave something out on purpose, put `Beta-drops: <sha> <why>` in a commit message.
- **Work only in a beta isn't done.** What the owner keeps gets a pull request to `main`, from the same commits.
- **Look before you build:** run `git fetch` and `python tools/unlanded.py <words>` before starting a feature. It lists
  branches and folders with work `main` doesn't have, so nothing gets built twice. Say so when it finds something.
- Upstream dx.bi is tracked in `vera/UPSTREAM` and the `upstream` remote
  (`https://github.com/notdxbi/dxbi-stremio`). Merge or cherry-pick upstream changes on purpose, and port any upstream
  edit inside a `VERA:BEGIN..END` block into its module under `vera/` before syncing.

## Changing the app's name

`vera/brand.json` (`"name"`) drives the branding plugins and release titles. Redraw the TV banner with
`python3 -I vera/branding/make-brand.py vera/branding/made` (see [tools/README.md](tools/README.md)), update native
display strings in `app/`, `tv/` and `ios/`, then sync and bump `vera/REV`. **Actions → Preview a name**
(`brand-preview.yml`) renders a banner without publishing. App IDs, release file names and the Windows data folder stay
the same so installed apps keep updating.

## Services

- **Sync (`tools/profile-sync/`):** Cloudflare Worker + D1 for profiles, settings, moods, watch stats, Share your setup
  and encrypted key sync. Before changing sync request headers, body fields, D1 queries, or adding version/platform
  counts, read [tools/profile-sync/README.md](tools/profile-sync/README.md) (an account is one row of `sync_accounts` and a
  save writes only that row: `SyncStoreSpec.lean`; the watch diary is packed into few rows: `DiaryStoreSpec.lean`; keep client requests CORS-simple via
  `text/plain` JSON body fields and keep any aggregate counts out of D1); what it stores is in [PRIVACY.md](PRIVACY.md).
- **Catalog (`tools/catalog-builder/`, `tools/catalog-worker/`):** the multi-database catalog behind Browse, Highest
  Rated, Hidden Gems, Collections and vector Moods, plus daily static edge shards (`vera-catalog-static`,
  `wrangler.static.toml`, `CatalogStaticSpec.lean`) for default-audience titles, neighbors, franchises, top Browse
  pages and the billboard's recent titles (`RECENT_LISTS` in `static-assets.mjs` and `vera/reco/catalog.js`: change both). See [tools/catalog-worker/README.md](tools/catalog-worker/README.md).
