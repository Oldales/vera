#!/usr/bin/env node
/**
 * Build-time target bundler for Vera (`mobile`, `tv`, `desktop`).
 *
 * - Bundles the modular JS <-> Native bridge (`vera/bridge/entries/*`) with `esbuild.build`
 *   so `mobile` excludes `tv-shell.js` at the module-graph level and emits both `dxbi-tv.js`
 *   and `dxbi-engine.js` from real ES modules. `desktop` gets `dxbi-desktop.js`, which the app's preload runs.
 * - Transforms `dxbi.plugin.js` with `esbuild.transform` (`minifySyntax: true` + `define: { __VERA_TARGET__ }`)
 *   keeping stack-trace line structure (`minifyWhitespace: false`) and identifier names (`minifyIdentifiers: false`).
 *
 * Usage:
 *   node vera/build-bundles.mjs [--target mobile|tv|desktop | --all] [--out <dir>] [--check]
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const VALID_TARGETS = ["mobile", "tv", "desktop"];

export function loadEsbuild() {
  const req = createRequire(import.meta.url);
  const pkgPath = join(ROOT, "node_modules", "esbuild");
  try {
    return req(pkgPath);
  } catch (err) {
    console.error(
      `[build-bundles] Could not load esbuild from ${pkgPath}.\n` +
      `Run \`npm ci\` in the repository root (${ROOT}) before building bundles.\n` +
      `Original error: ${err && err.message ? err.message : err}`
    );
    process.exit(1);
  }
}

/** Read upstream dx.bi version string from `vera/UPSTREAM` (e.g. `2.38.4`). */
function readUpstreamVersion() {
  const upstream = readFileSync(join(ROOT, "vera", "UPSTREAM"), "utf8").trim().replace(/^[vV]/, "");
  if (!/^\d+\.\d+\.\d+$/.test(upstream)) {
    throw new Error(`Invalid UPSTREAM (${upstream})`);
  }
  return upstream;
}

/** Read current Vera version string from `vera/UPSTREAM` and `vera/REV` (matches `vera/version.mjs`). */
function readCurrentVersion() {
  const upstream = readUpstreamVersion();
  const revRaw = readFileSync(join(ROOT, "vera", "REV"), "utf8").trim();
  const parts = upstream.split(".");
  const rev = Number.parseInt(revRaw, 10);
  if (!/^\d+$/.test(revRaw) || !Number.isFinite(rev)) {
    throw new Error(`Invalid UPSTREAM (${upstream}) or REV (${revRaw})`);
  }
  return `${parts[0]}.${parts[1]}.${Number(parts[2]) * 100 + rev}`;
}

/** Extract the leading Stremio metadata JSDoc block from `dxbi.plugin.js`. */
function extractPluginBanner(pluginSource) {
  const m = /^\/\*\*[\s\S]*?\*\//.exec(pluginSource);
  if (!m) {
    throw new Error("dxbi.plugin.js is missing its leading /** ... */ metadata banner");
  }
  return m[0];
}

/** Normalize build-time VERA_SYNC_ENDPOINT env var (empty string disables built-in default). */
function readBuildSyncEndpoint() {
  const raw = String(process.env.VERA_SYNC_ENDPOINT || "").trim();
  if (!raw) return "";
  const m = /^https:\/\/([^/?#\s]+)(\/[^?#\s]*)?$/i.exec(raw);
  if (!m || m[1].includes("@")) {
    throw new Error(`Invalid VERA_SYNC_ENDPOINT (${raw}): must be an https:// URL without credentials or query`);
  }
  const path = (m[2] || "").replace(/\/+$/, "");
  const normalizedPath = /\/sync$/i.test(path) ? path.replace(/\/sync$/i, "/sync") : `${path}/sync`;
  return `https://${m[1]}${normalizedPath}`;
}

/** Run `esbuild.transform` with Vera's target bundle settings. */
async function transformScript(esbuild, source, { target, banner, syncEndpoint = readBuildSyncEndpoint() }) {
  const opts = {
    loader: "js",
    define: {
      __VERA_TARGET__: JSON.stringify(target),
      __VERA_SYNC_ENDPOINT__: JSON.stringify(syncEndpoint),
    },
    minifySyntax: true,
    minifyWhitespace: false,
    minifyIdentifiers: false,
    legalComments: "none",
    charset: "utf8",
    target: "es2022",
  };
  if (banner) opts.banner = banner;
  const result = await esbuild.transform(source, opts);
  return result.code;
}

/** Bundle a real ES module entry under `vera/bridge/entries/` with `esbuild.build`. */
export async function bundleBridgeEntry(esbuild, entryRelPath, { target = null, minifySyntax = true, banner = "" } = {}) {
  const opts = {
    entryPoints: [join(ROOT, entryRelPath)],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2022",
    minifySyntax,
    minifyWhitespace: false,
    minifyIdentifiers: false,
    legalComments: minifySyntax ? "none" : "inline",
    charset: "utf8",
  };
  if (target) opts.define = { __VERA_TARGET__: JSON.stringify(target) };
  if (banner) opts.banner = { js: banner };
  const result = await esbuild.build(opts);
  if (!result.outputFiles || result.outputFiles.length !== 1) {
    throw new Error(`Expected 1 bundled output for ${entryRelPath}, got ${result.outputFiles?.length || 0}`);
  }
  return result.outputFiles[0].text;
}

/** Build all files belonging to a single target in memory. */
export async function buildTargetInMemory(target, esbuild = loadEsbuild()) {
  if (!VALID_TARGETS.includes(target)) {
    throw new Error(`Unknown target "${target}" (expected one of: ${VALID_TARGETS.join(", ")})`);
  }
  const pluginSrc = readFileSync(join(ROOT, "dxbi.plugin.js"), "utf8");
  const banner = extractPluginBanner(pluginSrc);
  const files = {
    "dxbi.plugin.js": await transformScript(esbuild, pluginSrc, { target, banner }),
  };
  if (target === "mobile") {
    files["dxbi-tv.js"] = await bundleBridgeEntry(esbuild, "vera/bridge/entries/mobile-tv.js", { target });
    files["dxbi-engine.js"] = await bundleBridgeEntry(esbuild, "vera/bridge/entries/mobile-engine.js", { target });
  } else if (target === "tv") {
    files["dxbi-tv.js"] = await bundleBridgeEntry(esbuild, "vera/bridge/entries/tv.js", { target });
  } else if (target === "desktop") {
    files["dxbi-desktop.js"] = await bundleBridgeEntry(esbuild, "vera/bridge/entries/desktop.js", { target });
  }
  return files;
}

/**
 * This version's release notes, which every app carries as `whats-new.md` for the What's new sheet it opens with
 * after an update. A beta build passes its generated notes via `VERA_WHATS_NEW_FILE`; a local build whose notes
 * aren't written yet carries an empty file (no sheet).
 */
export function readWhatsNew(version = readCurrentVersion(), overrideFile = process.env.VERA_WHATS_NEW_FILE) {
  const override = String(overrideFile || "").trim();
  if (override && existsSync(override)) {
    return readFileSync(override, "utf8");
  }
  const notes = join(ROOT, "vera", "notes", `${version}.md`);
  return existsSync(notes) ? readFileSync(notes, "utf8") : "";
}

/** Write built files for a target (and the release notes that go with them) and report their byte sizes. */
function writeTargetFiles(target, files, outDir) {
  mkdirSync(outDir, { recursive: true });
  for (const [name, content] of Object.entries({ ...files, "whats-new.md": readWhatsNew() })) {
    const dest = join(outDir, name);
    writeFileSync(dest, content, "utf8");
    const bytes = Buffer.byteLength(content, "utf8");
    console.log(`[build-bundles] ${target}/${name}: ${bytes.toLocaleString("en-US")} bytes -> ${dest}`);
  }
}

/** Verify syntax, determinism, metadata headers, stack line count, DCE, and worker compatibility. */
async function runCheck(esbuild) {
  const upstreamVersion = readUpstreamVersion();
  const currentVersion = readCurrentVersion();
  const pass1 = {};
  const pass2 = {};

  for (const target of VALID_TARGETS) {
    pass1[target] = await buildTargetInMemory(target, esbuild);
    pass2[target] = await buildTargetInMemory(target, esbuild);

    for (const [name, code] of Object.entries(pass1[target])) {
      // 1. Valid JS syntax
      new vm.Script(code, { filename: `${target}/${name}` });
      // 2. Determinism across two passes
      assert.equal(code, pass2[target][name], `${target}/${name} output is not deterministic across passes`);
      // 3. All __VERA_TARGET__ and __VERA_SYNC_ENDPOINT__ compile-time guards folded away
      assert.equal(code.includes("__VERA_TARGET__"), false, `${target}/${name} still contains unexpanded __VERA_TARGET__`);
      assert.equal(code.includes("__VERA_SYNC_ENDPOINT__"), false, `${target}/${name} still contains unexpanded __VERA_SYNC_ENDPOINT__`);
    }

    const pluginCode = pass1[target]["dxbi.plugin.js"];
    const head = Buffer.from(pluginCode, "utf8").subarray(0, 2048).toString("utf8");
    assert.ok(head.includes("@name Vera"), `${target}/dxbi.plugin.js missing @name Vera in first 2048 bytes`);
    assert.ok(head.includes(`@version ${upstreamVersion}`), `${target}/dxbi.plugin.js missing @version ${upstreamVersion} in first 2048 bytes`);
    assert.match(
      pluginCode,
      new RegExp(`VERA_LOG_VERSION\\s*=\\s*"${currentVersion.replace(/\./g, "\\.")}"`),
      `${target}/dxbi.plugin.js missing stamped VERA_LOG_VERSION "${currentVersion}"`
    );

    const lineCount = pluginCode.split("\n").length;
    assert.ok(lineCount > 1000, `${target}/dxbi.plugin.js line count (${lineCount}) must exceed 1000 for multi-line VERA_LOG_SCRIPTS stack traces`);

    // webSettings must be eliminated on all three bundled app targets
    assert.equal(pluginCode.includes("dxw-settings-style"), false, `${target}/dxbi.plugin.js still contains webSettings CSS/DOM`);
    assert.equal(pluginCode.includes("Saved in this browser"), false, `${target}/dxbi.plugin.js still contains webSettings UI string`);
  }

  // Target-specific DCE checks on dxbi.plugin.js
  const mobilePlugin = pass1.mobile["dxbi.plugin.js"];
  const tvPlugin = pass1.tv["dxbi.plugin.js"];
  const desktopPlugin = pass1.desktop["dxbi.plugin.js"];

  assert.equal(mobilePlugin.includes("/*@bundled-theme*/"), false, "mobile/dxbi.plugin.js must strip bundledThemeCss()");
  assert.ok(tvPlugin.includes("/*@bundled-theme*/"), "tv/dxbi.plugin.js must keep bundledThemeCss()");
  assert.ok(desktopPlugin.includes("/*@bundled-theme*/"), "desktop/dxbi.plugin.js must keep bundledThemeCss()");

  assert.equal(mobilePlugin.includes("#version 300 es"), false, "mobile/dxbi.plugin.js must strip WebGL/Anime4K shaders");
  assert.equal(tvPlugin.includes("#version 300 es"), false, "tv/dxbi.plugin.js must strip WebGL/Anime4K shaders");
  assert.equal(mobilePlugin.includes("//!DESC Anime4K"), false, "mobile/dxbi.plugin.js must strip anime4kShaders()");
  assert.equal(tvPlugin.includes("//!DESC Anime4K"), false, "tv/dxbi.plugin.js must strip anime4kShaders()");
  assert.ok(desktopPlugin.includes("//!DESC Anime4K"), "desktop/dxbi.plugin.js must keep anime4kShaders()");
  assert.ok(desktopPlugin.includes("#version 300 es"), "desktop/dxbi.plugin.js must keep GLSL shaders");

  for (const sym of ["BUILTIN_MOODS", "MOOD_AI_MAX_BUFFERED"]) {
    assert.ok(mobilePlugin.includes(sym), `mobile/dxbi.plugin.js must keep vera/moods.js (${sym})`);
    assert.ok(tvPlugin.includes(sym), `tv/dxbi.plugin.js must keep vera/moods.js (${sym})`);
    assert.ok(desktopPlugin.includes(sym), `desktop/dxbi.plugin.js must keep vera/moods.js (${sym})`);
  }

  assert.equal(mobilePlugin.includes("createDesktopCatalog"), false, "mobile/dxbi.plugin.js must strip createDesktopCatalog");
  assert.equal(tvPlugin.includes("createDesktopCatalog"), false, "tv/dxbi.plugin.js must strip createDesktopCatalog");
  assert.ok(desktopPlugin.includes("createDesktopCatalog"), "desktop/dxbi.plugin.js must keep createDesktopCatalog");

  // Target-specific checks on dxbi-tv.js and mobile/dxbi-engine.js
  for (const target of ["mobile", "tv"]) {
    const tvCode = pass1[target]["dxbi-tv.js"];
    assert.ok(tvCode.includes("__DXBI_TV_TOKEN__"), `${target}/dxbi-tv.js missing __DXBI_TV_TOKEN__`);
    assert.ok(tvCode.includes("__veraBridge"), `${target}/dxbi-tv.js missing unified __veraBridge handle`);
  }
  const mobileTv = pass1.mobile["dxbi-tv.js"];
  const mobileEngine = pass1.mobile["dxbi-engine.js"];
  const tvTv = pass1.tv["dxbi-tv.js"];
  assert.ok(mobileEngine && mobileEngine.includes("__DXBI_TV_TOKEN__"), "mobile/dxbi-engine.js missing __DXBI_TV_TOKEN__");
  assert.ok(mobileEngine.includes("__veraResumeSync"), "mobile/dxbi-engine.js missing __veraResumeSync hook");
  assert.equal(mobileTv.includes("dxtv-modal"), false, "mobile/dxbi-tv.js must exclude tv-shell (dxtv-modal)");
  assert.equal(mobileTv.includes(".dxtv-modal"), false, "mobile/dxbi-tv.js must exclude modal/settings CSS");
  assert.equal(mobileTv.includes("createTvShell"), false, "mobile/dxbi-tv.js must exclude tv-shell module");
  assert.ok(tvTv.includes("dxtv-modal"), "tv/dxbi-tv.js must keep tv-shell (dxtv-modal)");
  assert.ok(tvTv.includes(".dxtv-modal"), "tv/dxbi-tv.js must keep modal/settings CSS");
  assert.ok(mobileTv.includes("ERROR_CODE_DECODER_INIT_FAILED"), "mobile/dxbi-tv.js must keep phone playback failure retry codes");
  assert.equal(tvTv.includes("ERROR_CODE_DECODER_INIT_FAILED"), false, "tv/dxbi-tv.js must strip phone playback failure retry codes");

  // The computer's bridge: the shared hub, reconnect sync and retry, and nothing of a native app's
  const desktopBridge = pass1.desktop["dxbi-desktop.js"];
  for (const sym of ["__veraOnCoreEvent", "__veraResumeSync", "__veraStorageRecovered", "PullAddonsFromAPI"]) {
    assert.ok(desktopBridge?.includes(sym), `desktop/dxbi-desktop.js missing ${sym}`);
  }
  for (const sym of ["__DXBI_TV_TOKEN__", "__dxbiTv", "__veraNativePlayer", "createTvShell"]) {
    assert.equal(desktopBridge.includes(sym), false, `desktop/dxbi-desktop.js must not contain ${sym}`);
  }

  // Verify Worker transforms cleanly via esbuild ESM transform without breaking sync KEY regex
  const workerPath = join(ROOT, "tools", "profile-sync", "worker.js");
  if (!existsSync(workerPath)) {
    throw new Error(`Missing sync worker: ${workerPath}`);
  }
  const workerSrc = readFileSync(workerPath, "utf8");
  const workerOut = await esbuild.transform(workerSrc, {
    loader: "js",
    format: "esm",
    minifySyntax: true,
    minifyWhitespace: false,
    minifyIdentifiers: false,
    charset: "utf8",
    target: "es2022",
  });
  assert.match(workerOut.code, /(?:const\s+|,\s*)KEY\s*=\s*\/[^/\n]*\|progress\):[^/\n]*\//, "tools/profile-sync/worker.js KEY regex must survive esbuild minifySyntax intact");

  console.log(
    `ok: bundles checked (version ${currentVersion}; ` +
    `mobile plugin=${Buffer.byteLength(mobilePlugin)}B tv=${Buffer.byteLength(mobileTv)}B engine=${Buffer.byteLength(mobileEngine)}B, ` +
    `tv plugin=${Buffer.byteLength(tvPlugin)}B tv=${Buffer.byteLength(tvTv)}B, ` +
    `desktop plugin=${Buffer.byteLength(desktopPlugin)}B bridge=${Buffer.byteLength(desktopBridge)}B)`
  );
}

function parseArgs(argv) {
  let target = null;
  let all = false;
  let out = null;
  let check = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--all") all = true;
    else if (a === "--check") check = true;
    else if (a === "--target") {
      target = argv[++i];
      if (!target) throw new Error("--target requires a value (mobile, tv, or desktop)");
    } else if (a.startsWith("--target=")) {
      target = a.slice("--target=".length);
    } else if (a === "--out") {
      out = argv[++i];
      if (!out) throw new Error("--out requires a directory path");
    } else if (a.startsWith("--out=")) {
      out = a.slice("--out=".length);
    } else {
      throw new Error(`Unknown option: ${a}`);
    }
  }
  if (target && all) throw new Error("Cannot combine --target and --all");
  if (target && !VALID_TARGETS.includes(target)) {
    throw new Error(`Invalid target "${target}" (expected: ${VALID_TARGETS.join(", ")})`);
  }
  const targets = target ? [target] : VALID_TARGETS;
  return { targets, singleTarget: !!target, out: out ? resolve(out) : null, check };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const esbuild = loadEsbuild();
  if (args.check) {
    await runCheck(esbuild);
    return;
  }
  for (const target of args.targets) {
    const files = await buildTargetInMemory(target, esbuild);
    const outDir = args.out
      ? (args.singleTarget ? args.out : join(args.out, target))
      : join(ROOT, "vera", "dist", target);
    writeTargetFiles(target, files, outDir);
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
  });
}
