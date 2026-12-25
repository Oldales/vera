# Tools & Backend Services

This folder houses Vera's backend Cloudflare Workers, offline catalog/vector pipelines, evaluation harness, icon generator, and upstream dx.bi test scripts.

## Services & Pipelines

| Directory | Purpose | Docs |
|---|---|---|
| `tools/profile-sync/` | `vera-sync` Cloudflare Worker + D1 (`/sync`, `/share`, `/log`; synced from `vera/sync/*`) | [tools/profile-sync/README.md](profile-sync/README.md) |
| `tools/catalog-worker/` | `vera-catalog` read-only Cloudflare Worker (D1 + R2 + Vectorize + Workers AI) | [tools/catalog-worker/README.md](catalog-worker/README.md) |
| `tools/catalog-builder/` | Offline multi-DB catalog, canonical franchise graph, neighbor shard & vector builder | — |
| `tools/catalog-shared/` | Pure JS scoring, taxonomy & vector helpers shared by builder and worker | — |
| `tools/catalog-eval/` | Blinded evaluation & replay harness for Mood, More Like This & For You vectors | [tools/catalog-eval/README.md](catalog-eval/README.md) |
| `tools/report-relay/` | Legacy dx.bi Discord webhook relay (superseded for Vera accounts by `vera-sync` `/log`) | [tools/report-relay/README.md](report-relay/README.md) |

## Theme Bundling & Upstream Tests

- **Built-in theme:** After editing `dxbi.theme.css`, embed it into `dxbi.plugin.js` with `node tools/bundle-theme.mjs`.
- **Upstream dx.bi test suite:** Run via `node vera/test/dxbi-tests.mjs` from the repo root (invokes the `tools/*-test.mjs` scripts).

## Pictures of Every Android Screen

`python tools/android-screens.py --fetch` gets the newest pictures of every phone screen (the `screens` branch) and says
whether the app has changed since. With `--serial <emulator>` or `--boot` it takes them from the code you have here, on
made-up data. `--help` lists the options. `tools/android-lab-data.mjs` writes the made-up account's Settings and Moods from
the plugin; the `lab` build runs it.

## Phone Check

`python tools/ios-check.py` fetches the pictures GitHub's Mac took of the iPhone app for this branch's pull request, and
lays the small iPhone, the new iPhone and the iPad side by side. It needs the GitHub CLI and Pillow.

`python tools/phone-check.py --device <agent-device.cmd> "Hacks" "Sicario"` opens titles in the dev phone app on the
emulator, prints one line per title and saves a sheet of pictures. It exits 1 if a title failed, the app crashed or the
player opened. `--help` lists the options. Needs Pillow; `--record` also needs `ffmpeg` and `numpy`.

## Icons & TV Banner

- **Search icons:** `tools/icons/vera-icons.js` holds the Mood & Genre icon paths (24-unit grid). After editing it,
  regenerate the Compose vectors with `python3 tools/icons/icons2kt.py` and verify with `--check`.
- **TV banner:** `python3 -I vera/branding/make-brand.py vera/branding/made` redraws the Android TV / Fire TV banner
  for the name in `vera/brand.json` (needs Pillow; uses the OFL Bricolage Grotesque font in `tv/app/src/main/res/font/`).
- **App icons:** `python3 vera/branding/make-mobile-icons.py` renders `vera/branding/ticket-icon.svg` into Desktop
  (`.png`, `.ico`, `.icns`, Discord presence), iOS (`icon-1024.png`), Android adaptive/legacy icons, and the
  Luminous Lumi and Wick–Porcelain Lumi picker icons (needs ImageMagick `magick`).
