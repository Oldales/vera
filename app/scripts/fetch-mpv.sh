#!/usr/bin/env bash
# Puts mpv for Windows in app/mpv, where electron-builder bundles it (resources/mpv/mpv.exe).
# Pinned build from shinchiro/mpv-winbuild-cmake. mpv is GPLv2+: its licence and a source link go along.
set -euo pipefail
TAG=20261021
ASSET=mpv-x86_64-20261021-git-e471496c56.7z
EXPECTED_SHA256=4a355f3e89c83fabc730d33fb4e759dfec747806ed2287b61a90d1681b83e8d3
cd "$(dirname "$0")/.."
rm -rf mpv mpv.7z
trap 'rm -f mpv.7z' EXIT
gh release download "$TAG" -R shinchiro/mpv-winbuild-cmake -p "$ASSET" -O mpv.7z
printf '%s  mpv.7z\n' "$EXPECTED_SHA256" | sha256sum -c -
7z x -ompv mpv.7z > /dev/null
rm -f mpv.7z
cat > mpv/ABOUT-MPV.txt <<NOTE
Vera plays videos with mpv (https://mpv.io), included here unchanged.
mpv is free software under the GNU General Public License v2 or later (see the licence files here).
Source code: https://github.com/mpv-player/mpv
This build: https://github.com/shinchiro/mpv-winbuild-cmake/releases/tag/$TAG ($ASSET)
NOTE
ls mpv
