// Vera's ES modules as plain scripts: the one ESM-to-script rule `node vera/sync-modules.mjs` splices into
// dxbi.plugin.js with, and the same text for tests that run a module group inside a node:vm context.
import { readFileSync } from "node:fs";
import { dirname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// The OpenRouter client and the AI features, in the order the plugin declares them (vera/ai/index.js last).
const TMDB_KEYWORDS_MODULE = "vera/reco/tmdb-keywords.js";

// Host & external provider adapters spliced before vera/reco/watch.js and vera/search/* so every reco and
// search module shares one host port, one TMDB image builder, one AniList budget/cooldown, and one TVDB client.
export const HOST_AND_PROVIDER_MODULES = [
    "vera/reco/host.js",
    "vera/reco/providers/tmdb-img.js",
    "vera/reco/providers/anilist.js",
    "vera/reco/providers/tvdb.js",
];

// Search helpers + main facade, in plugin declaration order.
export const SEARCH_MODULES = [
    "vera/search/tmdb.js",
    "vera/search/library.js",
    "vera/search/index.js",
];

export const AI_MODULES = [
    TMDB_KEYWORDS_MODULE,
    "vera/ai/scoring.js",
    "vera/ai/openrouter.js",
    "vera/ai/for-you.js",
    "vera/ai/more-like.js",
    "vera/ai/billboard.js",
    "vera/ai/moods.js",
    "vera/ai/index.js",
];

// The recommendation modules, in the order the plugin declares them (vera/reco/watch.js comes before the AI modules,
// MOOD_MODULES inside the plugin's target guard). Each is a factory wired by createDiscovery in vera/reco/discovery.js.
export const RECO_MODULES = [
    "vera/reco/genres.js",
    "vera/reco/vector-search.js",
    "vera/reco/catalog.js",
    "vera/reco/taste.js",
    "vera/reco/tags.js",
    "vera/reco/signals.js",
    "vera/reco/for-you/snapshot.js",
    "vera/reco/for-you.js",
    "vera/reco/billboard.js",
    "vera/reco/more-like/collections.js",
    "vera/reco/more-like/saved.js",
    "vera/reco/more-like.js",
    "vera/reco/discovery.js",
];

// Moods submodules (private to moods: catalog presets, discovery sources, persisted state, main orchestrator).
export const MOOD_MODULES = [
    "vera/reco/moods/catalog.js",
    "vera/reco/moods/sources.js",
    "vera/reco/moods/state.js",
    "vera/reco/moods.js",
];

// How the plugin wires them (spliced into dxbi.plugin.js after vera/reco/discovery.js; veraWatch, veraSearch and
// veraAi come before). veraDiscovery owns the composition graph & lifecycle verbs; the destructured bindings
// keep dxbi.plugin.js, vera/tv2/*, vera/desktop/*, vera/phone/*, and vera/search/index.js 100% caller-compatible.
export const RECO_WIRING = `const catalogVectors = veraVectors;
const veraDiscovery = createDiscovery({
  host: createPluginHost(),
  watch: typeof veraWatch !== "undefined" ? veraWatch : undefined,
  search: veraSearch,
  ai: veraAi,
  genres: veraGenres,
  vectors: catalogVectors,
  includeMoods: false,
});
const { catalog: veraCatalog, taste: veraTaste, tags: veraTags, signals: veraSignals, recs: veraRecs, billboard: veraBillboardPool, moreLike: veraMoreLike } = veraDiscovery;
let veraMood = null;`;
export const MOODS_WIRING = `  veraMood = veraDiscovery.attachMoods(createMoods);`;

// Backwards-compatible aliases for moved internal modules used by external test harnesses.
const MODULE_ALIASES = {
    "vera/reco/mood-sources.js": "vera/reco/moods/sources.js",
};

/** vera/reco/* as one script, wired as the plugin wires it (moods included unless opts.moods === false),
 *  for tests that run it in a node:vm context after vera/reco/watch.js and vera/search/index.js. */
export function recoScript({ moods = true } = {}) {
    const seen = new Set();
    const skip = new Set(MOOD_MODULES);
    const parts = [
        moduleScript([TMDB_KEYWORDS_MODULE, ...HOST_AND_PROVIDER_MODULES, ...RECO_MODULES], { seen, skip }),
        RECO_WIRING,
    ];
    if (moods !== false) {
        parts.push(moduleScript(MOOD_MODULES, { seen }), MOODS_WIRING);
    }
    return parts.join("\n");
}

export function stripEsmSyntax(source) {
    return source
        .replace(/^import\s+(?:[\s\S]*?\s+from\s+)?["'][^"']+["'];?\s*\n/gm, "")
        .replace(/^export\s+(?:\*|\{[\s\S]*?\})(?:\s+from\s+["'][^"']+["'])?;?\s*\n?/gm, "")
        .replace(/^(\s*)export\s+(?=(?:async\s+)?function\b|const\b|let\b|var\b|class\b)/gm, "$1");
}

/** The script text of one or more repo-relative ES modules, transitive local imports resolved in topological
 *  order and ESM syntax removed, joined in order. */
export function moduleScript(rels, opts = {}) {
    const list = [].concat(rels).map((r) => MODULE_ALIASES[r] || r);
    const seen = opts.seen instanceof Set ? opts.seen : new Set();
    const skip = opts.skip instanceof Set ? opts.skip : new Set();
    const resolveImports = opts.resolveImports !== false;
    const chunks = [];

    const visit = (rel) => {
        const canonical = (MODULE_ALIASES[rel] || rel).replace(/\\/g, "/");
        if (seen.has(canonical) || skip.has(canonical)) return;
        seen.add(canonical);
        const raw = readFileSync(join(root, canonical), "utf8").replace(/\r\n/g, "\n");
        if (resolveImports && canonical.startsWith("vera/reco/")) {
            const baseDir = dirname(canonical);
            for (const m of raw.matchAll(/^import\s+(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["'];?/gm)) {
                const dep = normalize(join(baseDir, m[1])).replace(/\\/g, "/");
                if (dep.startsWith("vera/reco/")) visit(dep);
            }
        }
        chunks.push(stripEsmSyntax(raw));
    };

    for (const rel of list) visit(rel);

    // Backwards-compatible binding when a VM test loads vera/reco/watch.js directly (without discovery.js).
    if (list.includes("vera/reco/watch.js") && !list.includes("vera/reco/discovery.js")) {
        chunks.push('const veraWatch = createWatch({ meta: () => (typeof veraSearch !== "undefined" ? veraSearch : null) });');
    }
    return chunks.join("\n");
}
