// Syncs Vera's modular source files (vera/{ai,bridge,core,desktop,party,phone,picker,playback,profiles,reco,search,stats,sync,tv2}/*)
// into the committed artifacts (dxbi.plugin.js, tools/profile-sync/worker.js, tools/profile-sync/schema.sql,
// tv/app/src/main/assets/dxbi-tv.js, tv/app/src/main/assets/dxbi-engine.js).
//
// Usage:
//   node vera/sync-modules.mjs           Update all synced targets in place
//   node vera/sync-modules.mjs --check   Exit 1 if any target is out of sync with its source modules
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { loadBrand } from "./brand.mjs";
import { CREDENTIAL_KEYS, SHAREABLE_CREDENTIAL_KEYS } from "./core/credentials.js";
import { SHARED_SETTINGS_JSON, SYNC_BASED_LITERAL, WORKER_REQUIRE_BASE_LITERAL } from "./core/settings-shared.js";
import { AI_MODULES, HOST_AND_PROVIDER_MODULES, MOOD_MODULES, MOODS_WIRING, RECO_MODULES, RECO_WIRING, stripEsmSyntax } from "./module-script.mjs";
import { STATS_BLOCKS, STATS_RATINGS_WIRING, STATS_WIRING, STATS_WORKER_FILES } from "./stats/manifest.mjs";
import { TV2_CSS_FILES, TV2_SCREEN_FILES } from "./tv2/manifest.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const checkOnly = process.argv.includes("--check");

const readLf = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const readRaw = (p) => readFileSync(p, "utf8");

function replaceBlock(text, marker, body, targetLabel, style = "js") {
    const start = style === "sql" ? `-- VERA:BEGIN ${marker}` : `/* VERA:BEGIN ${marker} */`;
    const end = style === "sql" ? `-- VERA:END ${marker}` : `/* VERA:END ${marker} */`;
    const a = text.indexOf(start);
    const b = text.indexOf(end, a);
    if (a < 0 || b < 0) throw new Error(`${targetLabel}: missing markers for ${marker}`);
    const before = text.slice(0, a + start.length);
    const after = text.slice(b);
    const clean = body.replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "");
    return `${before}\n${clean}\n${after}`;
}

const pluginPath = join(root, "dxbi.plugin.js");
const pluginOriginal = readLf(pluginPath);
let pluginNext = pluginOriginal;

const joinTv2Screen = (screen) => {
    const files = TV2_SCREEN_FILES[screen];
    if (!files || !files.length) throw new Error(`sync-modules: unknown TV2 screen "${screen}"`);
    if (files.length === 1) return readLf(join(root, files[0]));
    return files
        .map((rel) => `/* VERA:SUBMODULE ${rel} */\n${readLf(join(root, rel)).trim()}`)
        .join("\n\n");
};

// One VERA block made of several vera/stats files (vera/stats/manifest.mjs); the last one ends in the wiring.
const statsBlock = (marker) => {
    const parts = STATS_BLOCKS[marker].map((rel) => `/* VERA:SUBMODULE ${rel} */\n${stripEsmSyntax(readLf(join(root, rel))).trim()}`);
    if (marker === "vera/stats/api") parts.push(STATS_WIRING);
    return parts.join("\n\n");
};

const pluginModules = [
    ["vera/core/episodes.js", stripEsmSyntax],
    ["vera/playback/subtitle-start.js", stripEsmSyntax],
    ["vera/playback/borrow-audio.js", stripEsmSyntax],
    ["vera/playback/seek-preview.js", stripEsmSyntax],
    ["vera/core/title-metadata.js", stripEsmSyntax],
    ["vera/party/rules.js", stripEsmSyntax],
    ["vera/core/settings-shared.js", () => `  const SHARED_SETTINGS = ${SHARED_SETTINGS_JSON};`],
    ["vera/core/adult-safety.js", stripEsmSyntax],
    ["vera/picker/core.js", stripEsmSyntax],
    ["vera/picker/normalize.js", stripEsmSyntax],
    ["vera/picker/route-health.js", stripEsmSyntax],
    ["vera/picker/play-watch.js", stripEsmSyntax],
    ["vera/picker/aliases.js", stripEsmSyntax],
    ["vera/picker/stream-check.js", stripEsmSyntax],
    ["vera/picker/index.js", stripEsmSyntax],
    ...HOST_AND_PROVIDER_MODULES.map((rel) => [rel, stripEsmSyntax]),
    ["vera/reco/watch.js", stripEsmSyntax],
    ...AI_MODULES.map((rel) => [rel, stripEsmSyntax]),
    ["vera/search/tmdb.js", stripEsmSyntax],
    ["vera/search/library.js", stripEsmSyntax],
    ["vera/search/index.js"],
    ...RECO_MODULES.map((rel) => [rel, stripEsmSyntax]),
    ["vera/reco/wiring", () => `${RECO_WIRING}\n${STATS_RATINGS_WIRING}`],
    ...MOOD_MODULES.map((rel) => [rel, stripEsmSyntax]),
    ["vera/reco/moods-wiring", () => MOODS_WIRING],
    ["vera/sync/share.js"],
    ["vera/profiles/stremio.js"],
    ["vera/core/credentials.js", stripEsmSyntax],
    ["vera/sync/vault.mjs", stripEsmSyntax],
    ["vera/sync/session.js", stripEsmSyntax],
    ["vera/sync/pace.js", stripEsmSyntax],
    ["vera/sync/pack.js", stripEsmSyntax],
    ["vera/sync/shared-settings.js"],
    ["vera/sync/cloud-sync.js"],
    ["vera/profiles/avatars.js"],
    ["vera/core/episode-pictures.js"],
    ["vera/sync/log-redact.js"],
    ["vera/sync/log-client.js"],
    ...Object.keys(STATS_BLOCKS).map((marker) => [marker, () => statsBlock(marker)]),
    ["vera/stats/legacy.js"],
    ["vera/stats/desktop.js"],
    ["vera/tv2/core.js", () => joinTv2Screen("core")],
    ...(TV2_SCREEN_FILES.moodsUi ? [["vera/tv2/moods-ui.js", () => joinTv2Screen("moodsUi")]] : []),
    ["vera/tv2/who.js", () => joinTv2Screen("who")],
    ["vera/tv2/home.js", () => joinTv2Screen("home")],
    ["vera/core/title-model.js"],
    ["vera/desktop/title.js"],
    ["vera/desktop/assets", () => {
        const resource = (file) => readFileSync(join(root, "tv/app/src/main/res", file)).toString("base64");
        const assets = { css: readLf(join(root, "vera/desktop/title.css")), font: resource("font/anton.ttf") };
        for (const key of ["imdb", "tmdb", "rt_fresh", "rt_rotten"]) {
            assets[key] = "data:image/png;base64," + resource("drawable-nodpi/vera_rating_" + key + ".png");
        }
        return "return " + JSON.stringify(assets) + ";";
    }],
    ["vera/desktop/catalog.js"],
    ["vera/desktop/whats-new.js"],
    ["vera/desktop/catalog-assets", () => "return " + JSON.stringify({ css: readLf(join(root, "vera/desktop/catalog.css")) }) + ";"],
    ["vera/tv2/title.js", () => joinTv2Screen("title")],
    ["vera/tv2/browse.js", () => joinTv2Screen("browse")],
    ["vera/tv2/library.js", () => joinTv2Screen("library")],
    ["vera/tv2/search.js", () => joinTv2Screen("search")],
    ["vera/tv2/extras.js", () => joinTv2Screen("extras")],
    ["vera/reco/for-you-row.js"],
    ["vera/reco/passive-signals.js"],
    ["vera/profiles/library-categories.js"],
    ["vera/playback/up-next.js"],
    ["vera/stats/phone-bridge.js"],
    ["vera/phone/posters.js"],
    ["vera/phone/home-bridge.js"],
    ["vera/phone/controls-bridge.js"],
    ["vera/phone/streams-bridge.js"],
    ["vera/phone/about.js"],
    ["vera/phone/profiles-bridge.js"],
    ["vera/bridge/plugin-api.js"],
];

for (const [rel, transform] of pluginModules) {
    let body = transform && transform.length === 0 ? "" : readLf(join(root, rel));
    if (transform) body = transform(body);
    pluginNext = replaceBlock(pluginNext, rel, body, "dxbi.plugin.js");
}

const tv2CssJoined = TV2_CSS_FILES.map((rel) => readLf(join(root, rel)).trim()).filter(Boolean).join("\n\n");
pluginNext = replaceBlock(pluginNext, "vera/tv2/css", `return ${JSON.stringify(tv2CssJoined)};`, "dxbi.plugin.js");

const workerPath = join(root, "tools/profile-sync/worker.js");
const workerOriginal = readLf(workerPath);
let workerNext = workerOriginal;
workerNext = replaceBlock(workerNext, "vera/sync/log-redact.js", readLf(join(root, "vera/sync/log-redact.js")), "tools/profile-sync/worker.js");
const workerFiles = [
    "vera/sync/pack.js",
    "vera/sync/worker/common.js",
    "vera/sync/worker/store.js",
    "vera/sync/worker/share.js",
    "vera/sync/worker/logs.js",
    ...STATS_WORKER_FILES,
    "vera/sync/worker/diary.js",
    "vera/sync/worker/erase.js",
    "vera/sync/worker/index.js",
];
// (the Worker files are joined as plain script: the modules the plugin shares, vera/stats' and pack.js, lose their exports)
const workerPart = (rel) => (STATS_WORKER_FILES.includes(rel) || rel === "vera/sync/pack.js" ? stripEsmSyntax(readLf(join(root, rel))) : readLf(join(root, rel)));
const workerSrc = workerFiles
    .map((rel) => `/* VERA:SUBMODULE ${rel} */\n${workerPart(rel).trim()}`)
    .join("\n\n");
// The Worker is a standalone script: the shared settings and credential lists are written into it as literals
// (the credential lists spaced, so tools/sync-older-service-test.mjs's edits of SHARED's text never match them).
const listLiteral = (list) => `[${list.map((k) => JSON.stringify(k)).join(", ")}]`;
const workerMarkers = [
    ["__VERA_SHARED_SETTINGS__", SHARED_SETTINGS_JSON],
    ["__VERA_REQUIRE_BASE__", WORKER_REQUIRE_BASE_LITERAL],
    ["__VERA_SHAREABLE_CREDENTIAL_KEYS__", listLiteral(SHAREABLE_CREDENTIAL_KEYS)],
    ["__VERA_CREDENTIAL_KEYS__", listLiteral(CREDENTIAL_KEYS)],
];
if (!pluginNext.includes(`const SYNC_BASED = ${SYNC_BASED_LITERAL};`)) {
    throw new Error(`dxbi.plugin.js: SYNC_BASED must match ${SYNC_BASED_LITERAL} (vera/core/settings-shared.js)`);
}
let workerBody = workerSrc;
for (const [marker, value] of workerMarkers) {
    if (workerBody.split(marker).length !== 2) throw new Error(`vera/sync/worker/*: ${marker} marker must appear exactly once`);
    workerBody = workerBody.replace(marker, () => value);
}
workerNext = replaceBlock(workerNext, "vera/sync/worker.js", workerBody, "tools/profile-sync/worker.js");

const schemaPath = join(root, "tools/profile-sync/schema.sql");
const schemaOriginal = readLf(schemaPath);
let schemaNext = schemaOriginal;
schemaNext = replaceBlock(schemaNext, "vera/sync/store.sql", readLf(join(root, "vera/sync/store.sql")), "tools/profile-sync/schema.sql", "sql");
schemaNext = replaceBlock(schemaNext, "vera/sync/logs.sql", readLf(join(root, "vera/sync/logs.sql")), "tools/profile-sync/schema.sql", "sql");
schemaNext = replaceBlock(schemaNext, "vera/sync/share.sql", readLf(join(root, "vera/sync/share.sql")), "tools/profile-sync/schema.sql", "sql");
schemaNext = replaceBlock(schemaNext, "vera/sync/diary.sql", readLf(join(root, "vera/sync/diary.sql")), "tools/profile-sync/schema.sql", "sql");
// tools/profile-sync/migrations/ is written by hand: 0001_initial.sql is frozen (servers have applied it), and each later
// change is a new numbered file. sync-public-hardening.test.mjs checks that all of them together make schema.sql.

// Generate committed bridge assets directly from vera/bridge/ ES modules while preserving
// comments and 2-space indentation for direct source/VM regression tests.
// Shipped app bundles (`vera/build-bundles.mjs`) bundle `vera/bridge/entries/*` directly via esbuild.build.

function collectLocalImports(entryRel) {
    const visited = new Set();
    const visit = (rel) => {
        if (visited.has(rel)) return;
        visited.add(rel);
        const src = readLf(join(root, rel));
        const baseDir = dirname(rel);
        for (const m of src.matchAll(/^import\s+(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["'];?/gm)) {
            const resolved = join(baseDir, m[1]).replace(/\\/g, "/");
            visit(resolved);
        }
    };
    visit(entryRel);
    return visited;
}

function assembleBridgeIife(moduleRels, banner) {
    const entryRel = moduleRels[moduleRels.length - 1];
    const importedGraph = collectLocalImports(entryRel);
    const declaredSet = new Set(moduleRels);
    const missing = [...importedGraph].filter((r) => !declaredSet.has(r));
    const extra = [...declaredSet].filter((r) => !importedGraph.has(r));
    if (missing.length || extra.length) {
        throw new Error(`bridge module list drift for ${entryRel}: missing=[${missing.join(", ")}] extra=[${extra.join(", ")}]`);
    }
    const parts = [banner, "(function () {", '  "use strict";'];
    for (const rel of moduleRels) {
        const body = stripEsmSyntax(readLf(join(root, rel))).trim();
        parts.push(`  /* VERA:MODULE ${rel} */`, body);
    }
    parts.push("})();", "");
    const out = parts.join("\n");
    new vm.Script(out, { filename: entryRel });
    return out;
}

const GENERATED_BANNER = "// GENERATED from vera/bridge/* by `node vera/sync-modules.mjs` — edit vera/bridge/*, not this file.";
const tvAssetPath = join(root, "tv/app/src/main/assets/dxbi-tv.js");
const tvAssetOriginal = readLf(tvAssetPath);
const tvAssetNext = assembleBridgeIife([
    "vera/bridge/contract.js",
    "vera/bridge/host.js",
    "vera/bridge/page-history.js",
    "vera/bridge/core-hub.js",
    "vera/bridge/plugin-loader.js",
    "vera/stats/finished.js",
    "vera/bridge/playback-session.js",
    "vera/core/adult-safety.js",
    "vera/bridge/plugin-adapter.js",
    "vera/bridge/playback/media-intercept.js",
    "vera/playback/subtitle-start.js",
    "vera/bridge/playback/subtitles.js",
    "vera/bridge/playback/stream-resolve.js",
    "vera/bridge/playback/payload.js",
    "vera/bridge/playback/party-video.js",
    "vera/bridge/playback/core-profile.js",
    "vera/bridge/playback/next-prepared.js",
    "vera/bridge/playback/diary.js",
    "vera/bridge/playback/retry-close.js",
    "vera/bridge/playback.js",
    "vera/core/credentials.js",
    "vera/bridge/tv-shell.js",
    "vera/bridge/bootstrap.js",
    "vera/bridge/entries/universal-tv.js",
], GENERATED_BANNER);

const engineAssetPath = join(root, "tv/app/src/main/assets/dxbi-engine.js");
const engineAssetOriginal = readLf(engineAssetPath);
const engineAssetNext = assembleBridgeIife([
    "vera/bridge/contract.js",
    "vera/bridge/views.js",
    "vera/bridge/addon-retry.js",
    "vera/bridge/playback/core-profile.js",
    "vera/core/adult-safety.js",
    "vera/bridge/engine-rpc.js",
    "vera/bridge/entries/mobile-engine.js",
], GENERATED_BANNER);

// Fails if vera/brand.json holds an invalid name or the TV banner was made for another name
loadBrand(here);

const changes = [
    ["dxbi.plugin.js", pluginPath, pluginOriginal, pluginNext],
    ["tools/profile-sync/worker.js", workerPath, workerOriginal, workerNext],
    ["tools/profile-sync/schema.sql", schemaPath, schemaOriginal, schemaNext],
    ["tv/app/src/main/assets/dxbi-tv.js", tvAssetPath, tvAssetOriginal, tvAssetNext],
    ["tv/app/src/main/assets/dxbi-engine.js", engineAssetPath, engineAssetOriginal, engineAssetNext],
];

const stale = [];
for (const [label, filePath, before, after] of changes) {
    if (before === after) continue;
    if (checkOnly) {
        stale.push(label);
    } else {
        mkdirSync(dirname(filePath), { recursive: true });
        const crlf = existsSync(filePath) && readRaw(filePath).includes("\r\n");
        writeFileSync(filePath, crlf ? after.replace(/\n/g, "\r\n") : after, "utf8");
        console.log(`updated ${label}`);
    }
}

if (checkOnly) {
    if (stale.length) {
        console.error(`out of sync (port any direct/upstream edits inside VERA:BEGIN..END blocks to their source file under vera/ before running \`node vera/sync-modules.mjs\`): ${stale.join(", ")}`);
        process.exit(1);
    }
    console.log("ok: all Vera modules are in sync");
} else if (!changes.some(([, , a, b]) => a !== b)) {
    console.log("already in sync");
}
