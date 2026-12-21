# Vera

Vera is a faster, cleaner Stremio client for Android phones and tablets, Android TV / Fire TV, Windows, and iPhone / iPad.
It signs in with your Stremio account and plays through the addons you already use, with a picker that chooses the
right stream for you, profiles for everyone at home, and search and recommendations that learn what you like.

> Unofficial GPL-3.0 fork of [dx.bi](https://github.com/notdxbi/dxbi-stremio) for Stremio. Not affiliated with Stremio
> or dx.bi. Vera is a UI and player client only: it bundles no media and no stream scrapers.
>
> **Current focus:** Active development is focused on the **Android phone / tablet** app right now. Android TV, Windows, and iOS builds still ship with every release, with bigger updates for them coming later.

---

## Quick start

### 1. Which file do I download?

Get the newest release from [Releases](https://github.com/Oldales/vera/releases/latest).

| Device | File | Notes |
|---|---|---|
| **Android phone / tablet** | `Vera-Android-arm64-v8a.apk` | Most phones. Use `Vera-Android-armeabi-v7a.apk` on older 32-bit phones, or `Vera-Android.apk` (universal) if you're not sure. |
| **Android TV / Google TV / Fire TV** | `Vera-TV-arm64-v8a.apk` | Use `Vera-TV-armeabi-v7a.apk` on older or cheaper boxes and sticks, or `Vera-TV.apk` (universal). |
| **Windows 10 / 11** | `Vera-Setup-x64.exe` | The installer isn't code-signed, so SmartScreen may warn: choose **More info → Run anyway**. |
| **iPhone / iPad** | `Vera-iOS.ipa` | Unsigned. Install it with SideStore, AltStore or Sideloadly, which sign it with your own Apple ID. |

Each release also includes `SHA256SUMS.txt` and GitHub SLSA build provenance attestations so you can verify that a download came from this repository's CI and wasn't modified.

### 2. Sign in

Sign in with your Stremio account. Your addons, library and Continue Watching come along as they are.
**Playback needs your own installed Stremio addons**: Vera adds no stream sources of its own.

### 3. Pick a profile

Choose who's watching. Each profile keeps its own Home, Continue Watching, moods and recommendations. Mark a profile
as **Kids** (with an age limit) when you share the account, and lock profiles with a PIN if you like.

### 4. Optional extras

None of these are needed. Each one only adds something:

- **TMDB key** (free): richer Search, Browse, cast and crew pages, and **For you** recommendations.
  *Settings → Reviews & ratings*.
- **MDBList key** (free): more ratings on title pages. *Settings → Reviews & ratings*.
- **OpenRouter key** (paid): optional AI reranking of For you and a personal Home billboard.
  *Settings → Home → For you*.
- **Share your setup**: give a friend your addons (and, if you like, your Home and settings) with a one-time code.

### 5. Sync and privacy

Vera can sync profiles, settings, moods and watch stats between your devices. Read [PRIVACY.md](PRIVACY.md) for exactly
what is stored and where.

- **Local only:** *Settings → Privacy & sync* → turn off **Cloud sync**. Nothing goes to a Vera server.
- **Your own server:** deploy the sync Worker to your Cloudflare account, then enter its URL under
  *Settings → Privacy & sync → Sync server*.

  [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Oldales/vera/tree/main/tools/profile-sync)

  Manual steps are in [tools/profile-sync/README.md](tools/profile-sync/README.md).
- API keys never sync unless you turn on **Encrypted API-key sync**, which encrypts them on your device first.

---

## Features

- **Just press Play.** The stream picker weighs your languages, the exact episode, what your device can decode
  (Dolby Vision, HDR, 4K, AV1, Atmos), your bitrate cap and quality preferences, and skips dead links and trailers.
- **Wrong-video and 18+ protection.** Adult and VR releases are filtered before ranking. The 18+ option is off by
  default and never available to Kids profiles. A mislabeled file can be hidden on all your synced devices.
- **Subtitles in your language,** started automatically, with full tracks ranked before signs-only ones.
- **Play Next and skip segments.** The next episode is ready before you get there; intros and credits can be skipped.
- **Search, Moods and For you.** Typo-tolerant search, built-in and custom Moods, franchise shelves in order,
  More Like This, and recommendations shaped by what each profile watches.
- **Profiles that stay apart.** Each viewer has their own history, Home and recommendations; Kids profiles keep their
  limits on every device.
- **Watch party.** Watch in sync with friends on any Vera device.
- **Choose your Android home screen icon.** On phones and tablets, open *Settings → Look & sound → App logo*
  to preview the default Amber / Charcoal paper ticket, Lumi, or five single-ticket and connected-roll colour pairs.
  The choice stays on this device. Select *Default (Ticket · Amber / Charcoal)* to switch back.
- **Customise Lumi on Android phones and tablets.** Under *Settings → Look & sound → Customise Lumi*, choose a
  size, colours, eyes and smile. Mix headwear, ears or wings, and glasses. The picker tells you when a piece will
  replace another. Your look appears in the launch animation, on Little Lumi and on all three Lumi loading screens.
- **Made for each screen.** A native phone app, a remote-first TV app, a Windows app with mpv, and an iPhone / iPad app.

---

## FAQ

**Do I need API keys?**
No. Vera works with just your Stremio account and addons. TMDB, MDBList and OpenRouter keys only add extras.

**Are my keys and my Stremio session safe?**
API keys stay on your device unless you turn on Encrypted API-key sync. The sync server checks your Stremio session
with Stremio on each request and never stores it. If you set a custom sync server, use only one you run or trust.
Details are in [PRIVACY.md](PRIVACY.md); report security problems as described in [SECURITY.md](SECURITY.md).

**Why does Windows SmartScreen warn me?**
The installer isn't code-signed (signing certificates cost money every year). Choose **More info → Run anyway**, and
verify the file against `SHA256SUMS.txt` (or its GitHub SLSA build provenance attestation) if you want to be sure it's
the real one. The desktop app runs its web renderer inside Chromium's sandbox with `webSecurity` and a
Content-Security-Policy enabled.

**Will my existing Stremio addons work?**
Yes. Vera reads the addons on your Stremio account. Catalog, metadata, subtitle and stream addons all work as they do
in Stremio.

**How do updates work?**
The Android phone, Android TV and iPad look for a new release at most once a day, and Windows at most once a week.
When one is out you see an **"Update available"** prompt showing what changed for your device (with download progress on Android phone),
your version and the new one. Android installs the right
APK for your device, Windows downloads in the background and asks to restart, and the iPhone / iPad opens the release page
so you can install the new `.ipa` over the old one. To check right away: *Profile → Check for updates* on the phone,
the profile menu on TV, or *Settings → Check for updates* on Windows.

**Is Vera a fork? Can I use both?**
Yes, Vera is a fork of dx.bi. On Android and iPhone / iPad it installs next to dx.bi and stock Stremio. On Windows
it replaces dx.bi and keeps its settings.

---

## Building from source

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

See [AGENTS.md](AGENTS.md) for the codebase map and conventions, [CONTEXT.md](CONTEXT.md) for the terms Vera uses,
and [DESIGN.md](DESIGN.md) for the visual system.

---

## More

- [CONTRIBUTING.md](CONTRIBUTING.md): how to run the checks and send a change
- [CHANGELOG.md](CHANGELOG.md): what changed in each release
- [PRIVACY.md](PRIVACY.md): what Vera stores and sends
- [SECURITY.md](SECURITY.md): how to report a security problem
- [tools/profile-sync/README.md](tools/profile-sync/README.md): self-hosting the sync server
- [NOTICE.md](NOTICE.md): copyright, third-party code and fonts
- [LICENSE](LICENSE): GPL-3.0
