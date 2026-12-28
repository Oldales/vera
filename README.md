<div align="center">

<a href="https://github.com/Oldales/vera/releases/latest">
  <img width="180" height="180" src="./vera/branding/icon-512.png" alt="Vera" />
</a>

<h1 align="center">Vera</h1>

| Releases | Beta |
| --- | --- |
| <div align="center"> [![Latest Downloads](https://img.shields.io/github/downloads/Oldales/vera/latest/total?label=Latest%20Downloads&labelColor=27303D&color=0D1117&logo=github&logoColor=FFFFFF&style=flat)](https://github.com/Oldales/vera/releases/latest) [![Total Downloads](https://img.shields.io/github/downloads/Oldales/vera/total?label=Total%20Downloads&labelColor=27303D&color=0D1117&logo=github&logoColor=FFFFFF&style=flat)](https://github.com/Oldales/vera/releases) [![Release Build](https://img.shields.io/github/actions/workflow/status/Oldales/vera/build.yml?label=Release&labelColor=06599d&color=043b69)](https://github.com/Oldales/vera/actions/workflows/build.yml) </div> | <div align="center"> [![Pre-release](https://img.shields.io/github/v/release/Oldales/vera?include_prereleases&label=Beta&labelColor=2c2c47&color=1c1c39)](https://github.com/Oldales/vera/releases) [![Beta Build](https://img.shields.io/github/actions/workflow/status/Oldales/vera/beta.yml?label=Beta%20Build&labelColor=2c2c47&color=1c1c39)](https://github.com/Oldales/vera/actions/workflows/beta.yml) </div> |

*Requires Android 7.0+ (phone, tablet & TV), Windows 10/11, or iOS / iPadOS 18+.*

[![CI](https://img.shields.io/github/actions/workflow/status/Oldales/vera/ci.yml?labelColor=27303D&label=CI)](https://github.com/Oldales/vera/actions/workflows/ci.yml)
[![License: GPL-3.0](https://img.shields.io/github/license/Oldales/vera?labelColor=27303D&color=0877d2)](./LICENSE)
[![Latest Release](https://img.shields.io/github/v/release/Oldales/vera?label=Version&labelColor=27303D&color=0D1117)](https://github.com/Oldales/vera/releases/latest)
[![Ko-fi](https://img.shields.io/badge/Ko--fi-Support%20Vera-FF5E5B?labelColor=27303D&logo=kofi&logoColor=FFFFFF)](https://ko-fi.com/oldales)

## Download

[![Stable](https://img.shields.io/github/v/release/Oldales/vera?maxAge=3600&label=Stable&labelColor=06599d&color=043b69&style=for-the-badge)](https://github.com/Oldales/vera/releases/latest)
[![All Releases](https://img.shields.io/github/v/release/Oldales/vera?include_prereleases&maxAge=3600&label=Beta&labelColor=2c2c47&color=1c1c39&style=for-the-badge)](https://github.com/Oldales/vera/releases)

*Active development is focused on the **Android phone / tablet** app right now. Android TV, Windows, and iOS builds still ship with every release, with bigger updates for them coming later.*

</div>

<div align="left">

Vera is a faster, cleaner Stremio client for Android phones and tablets, Android TV / Fire TV, Windows, and iPhone / iPad, built as an unofficial GPL-3.0 fork of [dx.bi](https://github.com/notdxbi/dxbi-stremio). It signs in with your Stremio account and plays through the addons you already use, with a stream picker that chooses the right source for you, isolated profiles for everyone at home, and search and recommendations that learn what you like.

<p align="center">
  <img src="./.github/readme-images/screens.png" alt="Vera Android screenshots" width="100%" />
</p>

<details open>
<summary><b>Which file do I download?</b></summary>

Get the newest release from [Releases](https://github.com/Oldales/vera/releases/latest).

| Device | File | Notes |
| --- | --- | --- |
| **Android phone / tablet** | `Vera-Android-arm64-v8a.apk` | Most phones. Use `Vera-Android-armeabi-v7a.apk` on older 32-bit phones, or `Vera-Android.apk` (universal) if you're not sure. |
| **Android TV / Google TV / Fire TV** | `Vera-TV-arm64-v8a.apk` | Use `Vera-TV-armeabi-v7a.apk` on older or cheaper boxes and sticks, or `Vera-TV.apk` (universal). |
| **Windows 10 / 11** | `Vera-Setup-x64.exe` | The installer isn't code-signed, so SmartScreen may warn: choose **More info → Run anyway**. |
| **iPhone / iPad** | `Vera-iOS.ipa` | Unsigned. Install it with SideStore, AltStore or Sideloadly, which sign it with your own Apple ID. |

Each release also includes `SHA256SUMS.txt` and GitHub SLSA build provenance attestations so you can verify that a download came from this repository's CI and wasn't modified.

</details>

## Features

### Vera's standout features
- `Just press Play` — stream picker weighs your languages, exact episode, device decode capabilities (Dolby Vision, HDR, 4K, AV1, Atmos), bitrate cap, and quality preferences while skipping dead links and trailers.
- `Wrong-video & 18+ protection` — adult and VR releases are filtered before ranking, and titles an addon marks adult stay out of Home and Search. The 18+ option is off by default and never available to Kids profiles. The opt-in applies to titles marked adult. Vera skips adult catalog options with 18+ off and checks other copies used for audio. Switching it off hides marked downloads without deleting them. Android hides these downloads when offline until it can confirm the profile. iPhone uses the current profile’s cached setting. Links that redirect skip preloading and may take longer to start. Vera still checks ordinary titles for mismatched files, including filenames in redirected links it can see. If no copy names the film, you may need to choose one manually. Wrong video hides a mislabeled file across synced devices. These checks use labels and metadata and cannot identify every misleading video. On iPhone and iPad, play starts keep denials distinct from failed checks (`PlayAnswer`), validate the selected link via `veraLinkVerdict` at the launch boundary, never fall back with 18+ off, and automatically replace streams that fail or stall at startup while waiting for the connection offline (bridge-side `veraNextEnd` / `veraOfferOtherApp` and manual-pick spare guards complete with the integrator follow-up).
- `Auto subtitles` — subtitles in your language start on their own when the audio is in another one, full tracks ahead of signs-only ones. Or have them always on, or always off.
- `Subtitles that sync themselves` — on Android phones and tablets, Vera listens to the video as it loads and moves an addon's subtitles to where the voices are. When another file in your language fits better it shows that one, and it tells you when subtitles seem to be for another episode. − and + still work, and one switch in the player turns it off. It works while casting too: the phone then gets the video's sound itself, which takes extra data, so only on a connection that doesn't count it. The sound never leaves your phone.
- `Audio from another copy & instant audio switching` — on Android phones, tablets and TV, switching between a file's own audio tracks (or back from borrowed audio) happens straight from buffered audio without flushing video or reconnecting. On Android phones and tablets, *Audio → More languages* lists languages other streams of the same episode or film have; when the two are the same length, Vera keeps your picture and switches in the borrowed sound in place without reloading the video, usually 3 to 17% of that file. Otherwise it switches to the other file at the same place. The next episode does the same with the sound by itself.
- `Signs as they were made` — on Android phones, tablets and TV, translated signs in anime show in their subtitle file's own fonts, shapes, colours and effects, on their spot, and move with the picture. What people say moves out of their way.
- `Subtitles that are easy on the eyes` — on Android phones, tablets and TV, what people say has a thin edge and a soft shade instead of a thick outline. Size, colours and Bold are yours to choose.
- `Play Next & skip segments` — preloads the next episode before you get there and skips intros and credits. On iPhone and iPad, the built-in player now matches Android's controls, gestures (single tap toggles controls, double tap sides to skip, hold for 2x–4x, slide brightness/volume/seek, pinch to fill, screen lock, first-time gesture guide, each gesture switched on or off in Settings → Player), segmented seek bar, skip capsule, Up Next countdown card, and unified Settings sheet (Subtitles with Best match, S/M/L/XL size, timing stepper and All subtitles, Audio with Dialogue boost, Speed locked to Normal in Watch Party, Quality switching, Picture fit & zoom, Episodes, Sleep timer, Watch party, and Stream info).
- `Quick title pages` — trailers appear first on the phone, and More Like This and the Collection shelf are saved on your device, so a title you open again is usually ready at once.
- `Ready when you are` — on the phone and tablet, Home and titles you opened before show at once from saved content, then update without moving the rows you're looking at (pull to refresh shows everything new at once). Streams you just looked up are kept for 10 minutes (up to an hour when the addon allows it). It does less on mobile data and nothing early in battery saver.
- `Posters open into their page` — on phones, the poster you tap grows into its title page and Back puts it away in the same place. Swipe down from the top of a title page to leave it. Several titles deep, hold the Back arrow until its ring closes to return to where you started.
- `Calm with Remove animations` — with that Android setting on, phone screens fade into each other in 0.12 s and nothing moves.
- `Titles you can read` — on Android phones and tablets, iPhone and iPad, a title page swaps a dark logo for a white one, so it stands out from the artwork.
- `Search, Moods & For you` — typo-tolerant search (with Top Result, shortcuts, typo help, and live Filter & Sort on Android and iPhone / iPad), built-in and custom Moods and the filters in Browse, franchise shelves in order, More Like This, and recommendations shaped by what each profile watches.
- `Profiles that stay apart` — each viewer keeps their own history, Home, moods, and recommendations; Kids profiles enforce age limits and optional PIN locks across every device. On iPhone and iPad, the player now tags watch progress, play starts, handoffs, and close records with the starting profile id.
- `Watch party` — watch in sync with friends on any Vera device.
- `Cast with sound` — on phones and tablets, a video whose sound your TV can't play (Dolby, DTS), or that the TV would start in another language than yours, is cast through the phone, which leaves the picture as it is and turns the sound into stereo. Keep the phone on the same Wi-Fi as the TV.
- `Cast controls that belong to Vera` — change subtitles, sound, stream, speed and volume on the TV from the phone or tablet. Go back and the cast folds into a small bar over the tabs while the TV plays on.
- `Pick the quality for the TV` — with a TV connected, Play asks for 4K, 1080p or 720p and Vera finds the best stream and the subtitles for it. Tick **Choose the stream myself** to pick the file from the list instead. The next episode keeps the quality.
- `Subtitles on the TV` — addon subtitles (SRT, ASS, TTML, WebVTT) show when casting, with their timing, size and height changed from the phone. The timing changes without a stop. Subtitles inside the video file itself don't.
- `Casting that keeps going` — the next episode, a replacement for a stream that fails, or another sound starts on the TV by itself. Move a video from the phone to the TV and back without losing your place.
- `Choose your home screen icon` — on Android, iPhone and iPad, open *Settings → Look & sound → App logo* to preview the default Amber / Charcoal paper ticket, Luminous Lumi, Lumi, or five single-ticket and connected-roll colour pairs. Stays on this device; select *Default (Ticket · Amber / Charcoal)* to switch back.
- `Customise Lumi` — on Android, iPhone and iPad (*Settings → Look & sound → Customise Lumi*), pick a size, colours, eyes, and smile, and mix headwear, ears or wings, and glasses. Your look appears in the launch animation, on Little Lumi, and on all three Lumi loading screens. Pick what shows while a stream starts under *Look & sound → Video loading screen*.
- `Made for each screen` — a native phone app, a remote-first TV app, a Windows app with mpv, and an iPhone / iPad app with Lumi, Library categories and filters, and Downloads you can pause, queue by the season and clear up, as on Android.

<p align="center">
  <img src="./.github/readme-images/personalization.png" alt="Customise Lumi and Android app logo picker" width="58%" />
</p>

## Setup & Sync

<details>
<summary>Sign in & pick a profile</summary>

1. **Sign in** with your Stremio account (or continue without one). Your addons, library, and Continue Watching come along as they are. **Playback needs your own installed Stremio addons** — Vera adds no stream sources of its own.
2. **First-time setup guide (Android phone and tablet):** after signing in for the first time, Vera walks you through checking your stream addons (or using a friend's Share setup code), setting up your profiles, Kids age limit and optional PIN, adding optional free database API keys (TMDB, TVDB, MDBList), and customising Lumi. Signing in to an existing Vera account on a new device shows a one-step *Welcome back* summary instead. You can reopen it anytime under *Profile → Setup guide*.
3. **Pick a profile** to choose who's watching. Each profile keeps its own Home, Continue Watching, moods, and recommendations. Mark a profile as **Kids** (with an age limit) when sharing an account, and lock profiles with a PIN if you like.

</details>

### Profiles on your phone

Profiles are added and edited on a phone or tablet. Your TV shows them once they're saved.

1. Open **Vera** on your phone or tablet, signed in to the same Stremio account as your TV.
2. Open **Profile** (your picture at the bottom right), touch your picture there, then **Manage**.
3. Touch **Add profile**, or **Edit** and then a profile, to choose its name, picture, colour, PIN and Kids age limit.

<details>
<summary>Optional API keys & Share your setup</summary>

None of these are needed; each one only adds extras. On the phone they're all in *Settings → AI & API keys*; elsewhere they're in Vera's settings:

- **TMDB key** (free): richer Search, Browse, cast and crew pages, and **For you** recommendations.
- **MDBList key** (free): more ratings on title pages.
- **TVDB key**: a second source for artwork, cast photos and episode names.
- **OpenRouter key** (paid): optional AI reranking of For you and a personal Home billboard.
- **Share your setup**: give a friend your addons (and, if you like, your Home and safe settings) using an end-to-end encrypted 8-character code with explicit owner approval, 6-digit security code verification, and member-controlled disconnect. API keys are never shared — sync them privately across your own devices using **Encrypted API-key sync**.

</details>

<details>
<summary>Cloud sync, self-hosting & privacy</summary>

Vera can sync profiles, settings, moods, and watch stats between your devices. It asks the server only when there can be something new: about once a day on an only device, within seconds to minutes while several are in use. Read [PRIVACY.md](PRIVACY.md) for exactly what is stored and where.

- **Local only:** *Settings → Privacy & sync* → turn off **Cloud sync**. Nothing goes to a Vera server.
- **Your own server:** deploy the sync Worker to your Cloudflare account, then enter its URL under *Settings → Privacy & sync → Sync server*.

  [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Oldales/vera/tree/main/tools/profile-sync)

  Manual steps are in [tools/profile-sync/README.md](tools/profile-sync/README.md).
- **Delete my data:** deletes what the sync server keeps for your Stremio account and turns Cloud sync off on that device. On Android, iPhone and iPad it's in *Settings → Privacy & sync*, on Windows on *Who's watching?*, and on TV in *Who's watching? → Manage profiles*. With Stremio profiles, only the account's main one can use it.
- **Encrypted API keys:** API keys never sync unless you turn on **Encrypted API-key sync**, which encrypts them on your device first.

</details>

## FAQ

<details>
<summary>Do I need API keys?</summary>

No. Vera works with just your Stremio account and addons. TMDB, MDBList, and OpenRouter keys only add extras.

</details>

<details>
<summary>Are my keys and my Stremio session safe?</summary>

API keys stay on your device unless you turn on Encrypted API-key sync. The sync server checks your Stremio session with Stremio on each request and never stores it. If you set a custom sync server, use only one you run or trust. Details are in [PRIVACY.md](PRIVACY.md); report security problems as described in [SECURITY.md](SECURITY.md).

</details>

<details>
<summary>Why does Windows SmartScreen warn me?</summary>

The installer isn't code-signed (signing certificates cost money every year). Choose **More info → Run anyway**, and verify the file against `SHA256SUMS.txt` (or its GitHub SLSA build provenance attestation) if you want to be sure it's the real one. The desktop app runs its web renderer inside Chromium's sandbox with `webSecurity` and a Content-Security-Policy enabled.

</details>

<details>
<summary>Will my existing Stremio addons work?</summary>

Yes. Vera reads the addons on your Stremio account. Catalog, metadata, subtitle, and stream addons all work as they do in Stremio.

</details>

<details>
<summary>How do updates work?</summary>

The Android phone, Android TV, iPhone and iPad look for a new release at most once a day, and Windows at most once a week.
When one is out you see an **"Update available"** prompt showing what changed for your device (with download progress on Android phone),
your version and the new one. Android installs the right APK for your device, Windows downloads in the background and asks to restart, and the iPhone / iPad opens the release page so you can install the new `.ipa` over the old one. To check right away: *Profile → Check for updates* on the phone,
the profile menu on TV, or *Settings → Check for updates* on Windows.

The first time you open the new version, a **What's new** note lists what changed for your device — grouped into **New**, **Improved**, and **Fixed**. It shows once (and updates each build on Vera Beta).

</details>

<details>
<summary>Is Vera a fork? Can I use both?</summary>

Yes, Vera is a fork of dx.bi. On Android and iPhone / iPad it installs next to dx.bi and stock Stremio. On Windows it replaces dx.bi and keeps its settings.

</details>

## Support Vera

Vera is free and has no ads. If you like it and want to help keep it going, you can leave a tip on [Ko-fi](https://ko-fi.com/oldales). The Android and iPhone / iPad apps have the same link at the bottom of **Profile → Support Vera**.

<a href="https://ko-fi.com/oldales"><img src="https://ko-fi.com/img/githubbutton_sm.svg" alt="Support Vera on Ko-fi" height="36" /></a>

## Issues, Feature Requests and Contributing

Pull requests are welcome. For major changes, please open an issue first to discuss what you would like to change.

<details>
<summary>Issues & Bugs</summary>

1. Before reporting a new issue, check the FAQ above, [CHANGELOG.md](CHANGELOG.md), and [existing issues](https://github.com/Oldales/vera/issues).
2. Include your app version, device/OS, steps to reproduce, and screenshots if relevant.
3. Use the [issue forms](https://github.com/Oldales/vera/issues/new/choose) to submit a bug.

</details>

<details>
<summary>Feature Requests</summary>

- Write a detailed issue explaining what the feature should do and how it should behave.
- Include mockups or screenshots if helpful.

</details>

<details>
<summary>Building from source</summary>

```bash
npm ci                                   # once per checkout (esbuild, eslint)
node vera/sync-modules.mjs --check       # modular code is synced into the bundles
node vera/version.mjs --check
node vera/build-bundles.mjs --check
npm test                                 # JS test suites under vera/test/
node vera/test/dxbi-tests.mjs

cd tv && ./gradlew testMobileDebugUnitTest testTvDebugUnitTest   # Android unit tests (JDK 21 + Android SDK)
cd tv && ./gradlew assembleMobileRelease assembleTvRelease       # Android APKs
cd app && npm ci && bash scripts/fetch-mpv.sh && npm run build:win:x64 -- --publish never   # Windows installer
```

</details>

<details>
<summary>Contributing & Documentation</summary>

- [CONTRIBUTING.md](CONTRIBUTING.md): how to run the checks and send a change
- [AGENTS.md](AGENTS.md): codebase map and conventions
- [CONTEXT.md](CONTEXT.md): domain terms Vera uses
- [DESIGN.md](DESIGN.md): visual system and Lumi guidelines
- [CHANGELOG.md](CHANGELOG.md): what changed in each release
- [PRIVACY.md](PRIVACY.md): what Vera stores and sends
- [SECURITY.md](SECURITY.md): how to report a security problem
- [tools/profile-sync/README.md](tools/profile-sync/README.md): self-hosting the sync server
- [NOTICE.md](NOTICE.md): copyright, third-party code, and fonts

</details>

</div>

<div align="center">

### Credits

Built on [dx.bi](https://github.com/notdxbi/dxbi-stremio). Thank you to everyone who has contributed!

<a href="https://github.com/Oldales/vera/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=Oldales/vera" alt="Vera contributors" title="Vera contributors" />
</a>

### Disclaimer

Vera is an unofficial fork of dx.bi and is not affiliated with Stremio or dx.bi. It is a UI and player client only: it hosts zero content and bundles no media or stream scrapers.

</div>

<div align="left">

## License

```text
Copyright (C) 2026 Vera contributors (Vera, a fork of dx.bi)
Copyright (C) 2026 dx.bi

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program.  If not, see <https://www.gnu.org/licenses/>.
```

See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md) for full details.

</div>
