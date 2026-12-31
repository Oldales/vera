# Vera and dx.bi: copyright and licence

Copyright (C) 2026 Vera contributors (Vera, a fork of dx.bi)
Copyright (C) 2026 dx.bi

Vera is a fork of dx.bi and keeps dx.bi's licence: everything below about dx.bi applies to Vera too.

dx.bi (the plugin, the theme, the desktop app, dx.bi TV and the phone apps) is free software: you can
redistribute it and/or modify it under the terms of the GNU General Public License as
published by the Free Software Foundation, either version 3 of the License, or (at your
option) any later version. See [LICENSE](LICENSE).

dx.bi is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without
even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU General Public License for more details.

In short: you may use, study, change and share dx.bi. If you share a copy or a changed
version, you must keep this notice and publish your full source code under the same licence.

## Contributions from other forks

Viewer sync, the FFmpeg audio decoder set-up and parts of dx.bi TV's Home loading come from
[Nathflix](https://github.com/Lavagnou/dxbi-stremio-android) by Lavagnou (GPL-3.0). mpv on Linux
under Hyprland comes from [cgngtr's fork](https://github.com/cgngtr/dxbi-stremio) (GPL-3.0). dx.bi TV's
FFmpeg decoder is [Jellyfin's build](https://github.com/jellyfin/jellyfin-androidx-media) of Media3's
FFmpeg extension.

Showing the HDR10 picture under Dolby Vision's Profile 7 is an idea from DodoStream (GPL-3.0-only) and from Media3's own later fix
([androidx/media#3486](https://github.com/androidx/media/issues/3486), Apache 2.0). Vera's code for it is its own; none was copied.

## Earlier versions

dx.bi 2.15.9 and earlier were released under the MIT licence, and copies of those versions
remain available under it. Everything from the version after 2.15.9 is GPL-3.0-or-later.

## Name and logo

The GPL covers the code, not the name. "dx.bi" and the DX.BI logo identify this project:
please don't use them for a modified or redistributed version, or in a way that suggests it
comes from or is endorsed by dx.bi, without permission. Give your fork its own name.

## Parts by others (keep their own licences)

- The desktop app (`app/`) is built on [Stremio Enhanced](https://github.com/REVENGE977/stremio-enhanced)
  by REVENGE977, MIT licence: see [app/LICENSE.md](app/LICENSE.md).
- [Anime4K](https://github.com/bloc97/Anime4K) shaders by bloc97, MIT licence: see
  [LICENSE-ANIME4K](LICENSE-ANIME4K).
- The sharpening shader follows AMD FidelityFX CAS (MIT).
- Comparing two sounds by how twelve bands get louder (`BorrowSyncMatch.kt`) follows
  [Harbor](https://github.com/HarborCommunity/Harbor), MIT licence: see [LICENSE-HARBOR](LICENSE-HARBOR).
- Fonts (SIL Open Font License 1.1, licence text next to them in `tv/app/src/main/res/raw/`):
  [Anton](https://github.com/googlefonts/AntonFont) (`ofl_anton.txt`),
  [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) (`ofl_bricolage_grotesque.txt`),
  [Fraunces](https://github.com/undercasetype/Fraunces) (`ofl_fraunces.txt`) and
  [Inter](https://github.com/rsms/inter) (`ofl_inter.txt`). The desktop and TV pages load Bebas Neue and
  Inter from Google Fonts (OFL); they aren't bundled. Country flags: Twemoji (CC-BY 4.0) via
  Twemoji Country Flags by TalkJS (MIT).
- dx.bi for iPhone plays video with [mpv](https://mpv.io) and [FFmpeg](https://ffmpeg.org) through
  [MPVKit](https://github.com/mpvkit/MPVKit), in
  [Vera's fork](https://github.com/Oldales/MPVKit) of
  [Streamyfin's build](https://github.com/streamyfin/MPVKit) with its AVFoundation video output
  (LGPL-3.0-or-later; third-party notices and licence texts ship inside the framework release zip).
  TLS certificates for mpv on iOS are verified against Mozilla's CA root bundle
  (`ios/Dxbi/Resources/cacert.pem`, extracted from Mozilla's `certdata.txt` via
  [curl.se/ca/cacert.pem](https://curl.se/docs/caextract.html), MPL-2.0, dated `2026-12-03`).
  Its picture-in-picture and lock screen controls follow the approach of
  [Seanime Tenji](https://github.com/5rahim/seanime-tenji) (MPL-2.0); no code was copied from it.
- dx.bi for Android uses [Haze](https://github.com/chrisbanes/haze) by Chris Banes and
  [Coil](https://github.com/coil-kt/coil) (both Apache 2.0), and casts with Google's Cast SDK (Google's
  terms; it's only started when something is cast).
- Vera for Android draws the signs in anime subtitles with [libass](https://github.com/libass/libass) (ISC licence), in
  peerless2012's build and Kotlin wrapper [libass-android](https://github.com/peerless2012/libass-android) (MIT licence).
  That build holds [FreeType](https://freetype.org) (FreeType licence: portions of this software are copyright © The
  FreeType Project, all rights reserved), [HarfBuzz](https://github.com/harfbuzz/harfbuzz) (MIT),
  [FriBidi](https://github.com/fribidi/fribidi) (LGPL-2.1-or-later),
  [Fontconfig](https://www.freedesktop.org/wiki/Software/fontconfig/) (MIT-style),
  [Expat](https://github.com/libexpat/libexpat) (MIT) and [libunibreak](https://github.com/adah1972/libunibreak) (zlib).
- Vera for Android and Vera for iPhone find speech with the numbers of [Silero VAD](https://github.com/snakers4/silero-vad) v6 by the Silero Team
  (MIT licence, copyright (c) 2020-present Silero Team), in Vera's own code (`SyncSpeech.kt`).
- Cast photos in the phone apps come from [TMDB](https://www.themoviedb.org) (with a TMDB key) or from
  Wikipedia and [Wikimedia Commons](https://commons.wikimedia.org), each under its own licence; they're
  shown, never bundled.
- dx.bi TV plays torrents with [libtorrent](https://libtorrent.org) by Arvid Norberg (BSD licence)
  through [libtorrent4j](https://github.com/aldenml/libtorrent4j) by Alden Torres (MIT licence), and
  serves them to its player with [NanoHTTPD](https://github.com/NanoHttpd/nanohttpd) (BSD 3-Clause).

## Corresponding source for GPL parts

Every release is built from the tagged commit of this repository; its source is the source of that
release. Binaries built by others and shipped with Vera come from these pinned sources:

- **Windows mpv** (`app/scripts/fetch-mpv.sh`): shinchiro/mpv-winbuild-cmake release
  [`20261021`](https://github.com/shinchiro/mpv-winbuild-cmake/releases/tag/20261021)
  (`mpv-x86_64-20261021-git-e471496c56.7z`), built from mpv commit
  [`e471496c56`](https://github.com/mpv-player/mpv/commit/e471496c56) (GPLv2+). The build scripts that
  make it are in that repository at the same tag.
- **iOS mpv and FFmpeg** (`ios/Packages/MPVKit/Package.swift`, referenced by `ios/project.yml`):
  the combined `MPVKit.xcframework.zip` (`sha256:692ff67f53a4e629de0cbab84144507f09a4832b6de0fc734671c2f849ad411e`,
  mpv 0.42.0 + FFmpeg 9.1, LGPL-3.0-or-later) from
  [Oldales/MPVKit `1.1.1-av1-vera1`](https://github.com/Oldales/MPVKit/releases/tag/1.1.1-av1-vera1).
  Mozilla CA root bundle (`ios/Dxbi/Resources/cacert.pem`, `2026-12-03`, MPL-2.0,
  `sha256:e356a5219f234da64b8589947e3a6f1ed9fc0906358c8d354d804bf3c0ff2f12`).
- **Android FFmpeg audio decoder** (`tv/app/build.gradle.kts`):
  `org.jellyfin.media3:media3-ffmpeg-decoder:1.9.0+1`, source at
  [jellyfin/jellyfin-androidx-media](https://github.com/jellyfin/jellyfin-androidx-media).
- `tv/app/src/main/cpp/veraffmpeg.c` is written after one function of Media3's FFmpeg decoder (Apache-2.0) and builds with FFmpeg 6.0's
  headers, which are in `tv/app/src/main/cpp/ffmpeg` (LGPL-2.1-or-later, with their licence).
- **Hosted web player** (`vera-web-cxg.pages.dev`, used by the phone apps): built from Vera's forks of
  Stremio's web stack, each GPL or compatible and published with its licence:
  [Oldales/stremio-web](https://github.com/Oldales/stremio-web),
  [Oldales/stremio-core](https://github.com/Oldales/stremio-core),
  [Oldales/stremio-video](https://github.com/Oldales/stremio-video) and
  [Oldales/local-search](https://github.com/Oldales/local-search). Each deployment's commit in those
  repositories is listed in the release notes of the Vera release that uses it.
