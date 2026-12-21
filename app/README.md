# Vera Desktop App (Windows)

Electron desktop wrapper for Vera (forked from [dx.bi](https://github.com/notdxbi/dxbi-stremio) / Stremio Enhanced, MIT/GPL-3.0). Loads Vera's hosted Stremio Web + WASM stack (`https://vera-web-cxg.pages.dev/`) with `dxbi-desktop.js` and `dxbi.plugin.js` preloaded, embedded `mpv` playback, optional Discord Rich Presence, and public GitHub release auto-updates.

For architecture and plugin conventions, see the root [AGENTS.md](../AGENTS.md).

## Key Details

- **App data & migration:** Keeps user data in `%APPDATA%\dxbi` so upgrades from dx.bi or older Vera builds preserve profiles, plugins, and settings.
- **Auto-updates:** Checks public `Oldales/vera` GitHub releases and downloads full x64 installers (`Vera-Setup-x64.exe`).
- **Desktop title & catalog pages:** Film/series pages (`vera/desktop/title.{js,css}`) and Moods/Catalog Browse (`vera/desktop/catalog.{js,css}`) mount as Shadow DOM overlays over Stremio while sharing Quick Play, viewer restrictions, and stream filtering with the plugin.
- **Version sync:** Managed from the repo root via `vera/UPSTREAM` + `vera/REV` (`node vera/version.mjs`). Do not hand-edit `app/package.json` or `app/version`.

## Building & Testing Locally

Requires Node.js 22+ and root bundler dependencies (`npm ci` at the repository root).

```sh
# From repo root: build the desktop bundle into app/static
node vera/build-bundles.mjs --target desktop --out app/static

# Build Windows x64 installer (unsigned local test build)
cd app
npm ci
bash scripts/fetch-mpv.sh
npm run build:win:x64 -- --publish never
```

### Electron Smoke Test (Isolated Profile)

From the repo root (with `ELECTRON_RUN_AS_NODE` unset):

```sh
app/node_modules/.bin/electron vera/tools/desktop-title-smoke.cjs
```

Pass `--packaged` after an unpacked build to test the packaged executable with custom window controls. Always test against an isolated `userData` / `DXBI_DATA_DIR`, never your live profile.
