# Vera for Android (Phone & TV)

Single multi-flavor Gradle project building both **Vera** (Android phone & tablet) and **Vera TV** (Android TV, Google TV, and Fire TV). For the codebase map, see the root [AGENTS.md](../AGENTS.md).

## Product Flavors & Application IDs

| Flavor | Release ID | Beta ID (`-PveraBetaBuild`) | Preview ID (`assembleMobilePreview`) |
|---|---|---|---|
| `mobile` (Phone / Tablet) | `com.oldales.vera` | `com.oldales.vera.beta` | `com.oldales.vera.dev` |
| `tv` (Android TV / Fire TV) | `com.oldales.vera.tv` | `com.oldales.vera.tv.beta` | — |

- Release builds load `https://vera-web-cxg.pages.dev/`; beta builds (`BuildConfig.IS_BETA`) isolate onto `https://beta.vera-web-cxg.pages.dev/` and `vera-catalog-beta`.
- Signing uses Vera's own keystore (independent of dx.bi, so Vera installs alongside dx.bi).

## Source Layout (`tv/app/src/`)

- **`main/` (shared):** `MainActivity.kt` (`singleTop`), `Bridge.kt`, `PlayerActivity.kt` (Media3/ExoPlayer + `PlaybackHealthEngine` + `PlaybackTransitionCoordinator` + `PlayerTrackController`), `TorrentEngine.kt`, `Updates.kt`, `VeraCrashLog.kt`, `VeraOpTimes.kt`, `VeraSearchRankingCore.kt`, `VeraTitleMetadata.kt`, and `assets/dxbi-tv.js`. Also what the phone's screens and the TV's native ones share under `phone/`: the hidden page's engine (`Engine.kt`, `Stremio.kt`, `assets/dxbi-engine.js`), native OkHttp/disk-cached Tier-1 networking (`phone/net/`: `VeraCatalogClient`, `VeraTmdbClient`, `VeraAboutClient`, `VeraReviewsClient`, `VeraAddonClient`, `VeraSkipClient`, `VeraAgeLookup`, `VeraCollectionRules`, `VeraRestrict`), models, caches, the theme, fonts and icons. `VeraPlatform.kt` is what this code asks of the device (casting, downloads, the app icon); each flavor answers in its own `DevicePlatform.kt`.
- **`mobile/` (phone & tablet):** Native Jetpack Compose UI (`phone/ui/`: Home, Billboard, Welcome, Film/Series pages, Rating bar, Search, Library, Hold menu, Settings, Share, Who's watching, `VeraTabPager`) over the shared engine, plus downloads and casting.
- **`tv/` (Android TV / Fire TV):** `PhoneHooks` no-op stub and `vera-brand.js`; renders the `vera/tv2/*` D-pad overlay screens inside the WebView. `tvui/` holds the native TV screens (one test screen so far), shown only when `BuildConfig.NATIVE_TV` is on.
- **`test/` (both flavors) & `testMobile/` (phone only):** Pure JVM JUnit 4 tests covering search ranking (`VeraSearchRankingTest` against 111 real queries in `vera/test/search-set/`), collection rules, crash staging, wire throughput, HTTP probing, and pack-episode parsing.

## Building & Testing

Requires JDK 21, Android SDK (API 35), and root `npm ci` (for `esbuild` bundle generation).

```sh
# Unit tests (phone + TV)
cd tv
./gradlew testMobileDebugUnitTest testTvDebugUnitTest

# Search-set ranking score/miss report
./gradlew testMobileDebugUnitTest -Dvera.searchSetReport=true

# Debug / preview / release APKs (outputs in tv/app/build/outputs/apk/)
./gradlew assembleMobileDebug
./gradlew assembleMobilePreview       # shrunk non-debuggable com.oldales.vera.dev (fast proguard-android.txt)
./gradlew assembleMobileRelease assembleTvRelease
./gradlew assembleTvDebug -PveraNativeTv=true   # the TV app with its native screens
```

`-PveraNativeTv` defaults to on for a TV beta (`-PveraBetaBuild`) and off for every other TV build.

`assembleMobilePreview` and `-PveraBetaBuild` use `proguard-android.txt` by default for faster iteration; `main` releases use full `proguard-android-optimize.txt` (pass `-PveraR8Optimize=true` to test full optimization locally).
