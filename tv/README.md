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

- **`main/` (shared):** `MainActivity.kt` (`singleTop`), `Bridge.kt`, `PlayerActivity.kt` (Media3/ExoPlayer + `PlaybackHealthEngine` + `PlaybackTransitionCoordinator` + `PlayerTrackController`), `TorrentEngine.kt`, `Updates.kt`, `VeraCrashLog.kt`, `VeraOpTimes.kt`, `VeraSearchRankingCore.kt`, `VeraTitleMetadata.kt`, and `assets/dxbi-tv.js`.
- **`mobile/` (phone & tablet):** Native Jetpack Compose UI (`phone/ui/`: Home, Billboard, Welcome, Film/Series pages, Rating bar, Search, Library, Hold menu, Settings, Share, Who's watching, `VeraTabPager`) driven by a hidden WebView engine (`Engine.kt`, `Stremio.kt`, `assets/dxbi-engine.js`) and native OkHttp/disk-cached Tier-1 networking (`phone/net/`: `VeraCatalogClient`, `VeraTmdbClient`, `VeraAboutClient`, `VeraReviewsClient`, `VeraAddonClient`, `VeraSkipClient`, `VeraAgeLookup`, `VeraCollectionRules`, `VeraRestrict`).
- **`tv/` (Android TV / Fire TV):** `PhoneHooks` no-op stub and `vera-brand.js`; renders the `vera/tv2/*` D-pad overlay screens inside the WebView.
- **`test/` & `testMobile/`:** Pure JVM JUnit 4 tests covering search ranking (`VeraSearchRankingTest` against 111 real queries in `vera/test/search-set/`), collection rules, crash staging, wire throughput, HTTP probing, and pack-episode parsing.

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
```

`assembleMobilePreview` and `-PveraBetaBuild` use `proguard-android.txt` by default for faster iteration; `main` releases use full `proguard-android-optimize.txt` (pass `-PveraR8Optimize=true` to test full optimization locally).
