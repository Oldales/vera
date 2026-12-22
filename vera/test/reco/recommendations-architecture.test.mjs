// The recommendation modules (vera/reco/*) and the AI client seam, imported directly: each module is a factory that
// reaches the others only through the deps it is given, veraSearch keeps TMDB Discover/Search and the library and
// only hands recommendation calls on, and dxbi.plugin.js wires them as vera/module-script.mjs says (Moods inside the
// phone-and-TV guard, so the desktop build strips them).
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { createTestHost } from "../../reco/host.js";
import { createWatch } from "../../reco/watch.js";
import { veraGenres } from "../../reco/genres.js";
import { createCatalog } from "../../reco/catalog.js";
import { createTaste } from "../../reco/taste.js";
import { createTags } from "../../reco/tags.js";
import { createSignalStore } from "../../reco/signals.js";
import { createRecommendations } from "../../reco/for-you.js";
import { createBillboardPool } from "../../reco/billboard.js";
import { createMoreLike } from "../../reco/more-like.js";
import { createMoods } from "../../reco/moods.js";
import { createDiscovery } from "../../reco/discovery.js";
import {
  AI_MODULES,
  HOST_AND_PROVIDER_MODULES,
  MOOD_MODULES,
  MOODS_WIRING,
  RECO_MODULES,
  RECO_WIRING,
  SEARCH_MODULES,
} from "../../module-script.mjs";

const root = new URL("../../../", import.meta.url);
const rootPath = fileURLToPath(root);
const read = (rel) => readFileSync(new URL(rel, root), "utf8").replace(/\r\n/g, "\n");
const noComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
const noStrings = (s) => s
  .replace(/`(?:\\.|[^`\\])*`/g, '""')
  .replace(/"(?:\\.|[^"\\])*"/g, '""')
  .replace(/'(?:\\.|[^'\\])*'/g, "''");

function walkJs(relDir) {
  const out = [];
  const absDir = join(rootPath, relDir);
  for (const name of readdirSync(absDir)) {
    const rel = `${relDir}/${name}`;
    const abs = join(absDir, name);
    if (statSync(abs).isDirectory()) out.push(...walkJs(rel));
    else if (name.endsWith(".js")) out.push(rel);
  }
  return out.sort();
}

const FACTORIES = {
  "vera/reco/watch.js": { make: createWatch, name: "createWatch" },
  "vera/reco/catalog.js": { make: createCatalog, name: "createCatalog" },
  "vera/reco/taste.js": { make: createTaste, name: "createTaste" },
  "vera/reco/tags.js": { make: createTags, name: "createTags" },
  "vera/reco/signals.js": { make: createSignalStore, name: "createSignalStore" },
  "vera/reco/for-you.js": { make: createRecommendations, name: "createRecommendations" },
  "vera/reco/billboard.js": { make: createBillboardPool, name: "createBillboardPool" },
  "vera/reco/more-like.js": { make: createMoreLike, name: "createMoreLike" },
  "vera/reco/moods.js": { make: createMoods, name: "createMoods" },
};

function fakeWatch() {
  return { of: () => ({ watched: false, progress: 0 }), engaged: () => 0, owner: () => ({ key: "o" }), ready: async () => {} };
}

function build() {
  const host = createTestHost();
  const watch = fakeWatch();
  const search = { TMDB_GENRE_NAMES: veraGenres.TMDB_GENRE_NAMES };
  const ai = { enabled: () => false };
  const d = createDiscovery({ host, watch, search, ai, genres: veraGenres });
  return {
    watch: d.watch, search, ai, catalog: d.catalog, taste: d.taste, tags: d.tags,
    signals: d.signals, recs: d.recs, billboard: d.billboard, moreLike: d.moreLike, moods: d.moods,
    discovery: d,
  };
}

test("reco: every module is a factory that builds a plain object from fake seams", () => {
  const m = build();
  for (const k of ["catalog", "taste", "tags", "signals", "recs", "billboard", "moreLike", "moods"]) {
    assert.equal(typeof m[k], "object", k);
    assert.ok(m[k] && Object.keys(m[k]).length >= 3, `${k} has members`);
  }
  // Two builds share no state: the factories hold nothing at module level.
  const again = build();
  assert.notEqual(again.recs, m.recs);
  assert.notEqual(again.moods, m.moods);
  for (const rel of Object.keys(FACTORIES)) {
    assert.ok(
      RECO_MODULES.includes(rel) || MOOD_MODULES.includes(rel) || rel === "vera/reco/watch.js",
      `${rel} is listed for the plugin`,
    );
  }
});

test("reco: zero bare host globals inside vera/reco/* factories (except host.js & DOM-row adapters)", () => {
  const ALLOWED_HOST_READERS = new Set([
    "vera/reco/host.js",
    "vera/reco/for-you-row.js",
    "vera/reco/passive-signals.js",
  ]);
  const BARE_HOST_GLOBALS = [
    { name: "viewers", re: /(?<![.\w$])viewers\b(?!\s*:)/g },
    { name: "store", re: /(?<![.\w$])store\b(?!\s*:)/g },
    { name: "localStorage", re: /(?<![.\w$])localStorage\b(?!\s*:)/g },
    { name: "settings", re: /(?<![.\w$])settings\b(?!\s*:)/g },
    { name: "apiKey", re: /(?<![.\w$])apiKey\b(?!\s*:)/g },
    { name: "core()", re: /(?<![.\w$])core\s*\(/g },
  ];
  const files = walkJs("vera/reco").filter((rel) => !ALLOWED_HOST_READERS.has(rel));
  assert.ok(files.length >= 14, `expected reco modules to inspect, found ${files.length}`);
  const violations = [];
  for (const rel of files) {
    const code = noStrings(noComments(read(rel)));
    for (const { name, re } of BARE_HOST_GLOBALS) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(code))) {
        const line = code.slice(0, m.index).split("\n").length;
        const lineText = code.split("\n")[line - 1] || "";
        // Allow local parameter declarations like `function foo(store)` or `const { apiKey } = ...`
        if (new RegExp(`\\b(?:const|let|var|function)\\b[^;\\n]*\\b${name.replace("()", "")}\\b`).test(lineText)) continue;
        // Allow `deps.apiKey` / `opts.apiKey` / property shorthand `{ settings }`
        if (/^\s*[,}]/.test(code.slice(m.index + m[0].length)) && /[{,]\s*$/.test(code.slice(Math.max(0, m.index - 40), m.index))) continue;
        violations.push(`${rel}:${line} bare ${name} (${lineText.trim().slice(0, 100)})`);
      }
    }
  }
  assert.deepEqual(violations, [], `bare host globals found in vera/reco/*:\n${violations.join("\n")}`);

  // Single-owner provider boundaries & broken cycles (ADR-0004):
  assert.ok(!/veraRecs\.genres/.test(noComments(read("vera/reco/tags.js"))), "vera/reco/tags.js must not reach back into veraRecs.genres");
  for (const rel of files) {
    const code = noComments(read(rel));
    if (rel !== "vera/reco/providers/tvdb.js") {
      assert.ok(!/_tvdbJwt/.test(code), `${rel} must not reach into private _tvdbJwt`);
    }
    if (rel !== "vera/reco/providers/anilist.js") {
      assert.ok(!/graphql\.anilist\.co/.test(code), `${rel} must query AniList through vera/reco/providers/anilist.js`);
    }
  }
});

test("reco: a module names another only through the deps it is given (no plugin globals, no mixins)", () => {
  for (const [rel, { name }] of Object.entries(FACTORIES)) {
    const src = read(rel);
    assert.match(src, new RegExp(`^export function ${name}\\(deps = \\{\\}\\) \\{$`, "m"), `${rel} exports ${name}`);
    const declared = new Set([...src.matchAll(/^  const (vera[A-Z]\w*) = deps\.\w+;$/gm)].map((x) => x[1]));
    const code = noComments(src);
    // Bare identifiers only: properties (.veraKeep), object keys (veraHidden:) and setting names in quotes are data.
    const used = new Set([...code.matchAll(/(?<![.\w$"'`])(vera[A-Z]\w*)\b/g)]
      .filter((x) => !(/^\s*:/.test(code.slice(x.index + x[1].length)) && /(?:^|[{,])\s*$/.test(code.slice(Math.max(0, x.index - 200), x.index))))
      .map((x) => x[1]));
    const strays = [...used].filter((id) => !declared.has(id));
    assert.deepEqual(strays, [], `${rel} reaches ${strays.join(", ")} without a seam`);
    assert.ok(!/\bObject\.assign\(/.test(code), `${rel} has no Object.assign`);
  }
  const genres = noComments(read("vera/reco/genres.js"));
  assert.deepEqual([...new Set([...genres.matchAll(/(?<![.\w$"'`])(vera[A-Z]\w*)\b/g)].map((x) => x[1]))], ["veraGenres"]);
  const search = noComments(read("vera/search/index.js"));
  assert.ok(!/Object\.assign\(\s*(?:veraSearch|this)\b/.test(search), "nothing is mixed into veraSearch");
  const plugin = read("dxbi.plugin.js");
  assert.ok(!/Object\.assign\(\s*veraSearch\b/.test(plugin), "the plugin mixes nothing into veraSearch");
});

test("reco: the AI features reach OpenRouter only through the client seam", () => {
  for (const rel of AI_MODULES.filter((r) => !/openrouter|scoring|index|tmdb-keywords/.test(r))) {
    const code = noComments(read(rel));
    assert.ok(!/openrouter\.ai|veraOpenRouterKey|Authorization|\.(?:decide|chat|orPost)\(/.test(code.replace(/\bclient\.(?:decide|chat)\(/g, "")), `${rel} sends nothing to OpenRouter except through the client`);
    assert.ok(!/(?<![.\w])fetch\(/.test(code.replace(/deps\.fetch\(url, init\) : fetch\(url, init\)/, "")), `${rel} fetches only through an injectable transport`);
    assert.match(code, /deps\.client/, `${rel} takes the client as a dep`);
  }
});

test("reco: genres are one table, and genreKey folds every database's words", () => {
  assert.equal(veraGenres.TMDB_GENRE_NAMES[28], "Action");
  assert.equal(veraGenres.TMDB_GENRE_NAMES[878], "Sci-Fi");
  assert.equal(typeof veraGenres.genreKey, "function");
  const sf = veraGenres.genreKey("Science Fiction");
  assert.equal(veraGenres.genreKey("Sci-Fi"), sf, "TMDB's short name and the long one fold together");
  assert.ok(sf, "a TMDB genre has a key");
  assert.equal(veraGenres.genreKey("science fiction"), sf, "case folds");
  assert.equal(veraGenres.genreKey(""), veraGenres.genreKey(null));
});

test("reco: viewerTaste is the one port the AI features read", () => {
  const seen = [];
  const tags = { tagFor: (t, id) => { seen.push([t, id]); return { tags: ["heist"] }; }, formatTagHint: (e) => `tags: ${e.tags.join(",")}` };
  const recs = createRecommendations({ search: {}, tags, signals: {}, taste: {}, ai: {}, genres: veraGenres, watch: fakeWatch() });
  const port = recs.viewerTaste();
  assert.deepEqual(Object.keys(port).sort(), ["formatTagHint", "genreNames", "qualityFn", "tagFor", "tasteSeconds"]);
  assert.equal(port.genreNames, veraGenres.TMDB_GENRE_NAMES);
  assert.deepEqual(port.tagFor("movie", "tt1"), { tags: ["heist"] });
  assert.deepEqual(seen, [["movie", "tt1"]]);
  assert.equal(port.formatTagHint({ tags: ["a", "b"] }), "tags: a,b");
  assert.deepEqual(port.tasteSeconds(), {}, "no watch stats on this device: no seconds");
  const row = [0, "", "", 0, 0, 0, 8.2, 5000, 40];
  assert.equal(port.qualityFn(row), recs.forYouQuality(row));
  const own = () => "snapshot";
  assert.equal(recs.viewerTaste({ tagFor: own }).tagFor, own, "For you can hand in one tag snapshot for a rerank");
  // Billboard, More like this and Moods spread the port instead of building their own bag.
  for (const rel of ["vera/reco/billboard.js", "vera/reco/more-like.js", "vera/reco/moods.js"]) {
    assert.match(read(rel), /\.\.\.veraRecs\.viewerTaste\(/, rel);
  }
});

test("reco: taste scoring is pure and reads watch time only through the watch seam", () => {
  const taste = createTaste({ watch: fakeWatch() });
  assert.equal(taste.tasteWeight(1, 0), 1);
  assert.ok(Math.abs(taste.tasteWeight(1, 200, 200) - 0.5) < 1e-9, "200 days is one half-life");
  const lists = taste.tasteSignalLists({}, new Set());
  assert.equal(typeof lists, "object");
  assert.equal(taste.tasteStem("The Matrix Reloaded"), taste.tasteStem("the matrix reloaded"));
});

test("reco: veraSearch's facade hands every recommendation call to its module, with its arguments", () => {
  const src = read("vera/search/index.js");
  const facade = [...src.matchAll(/^\s+(\w+)\(\.\.\.a\) \{ return (vera\w+)\.(\w+)\(\.\.\.a\); \},$/gm)].map((x) => ({ name: x[1], mod: x[2], method: x[3] }));
  assert.deepEqual(facade.map((f) => `${f.mod}.${f.name}`), [
    "veraSignals.noteForYouSignal", "veraSignals.setRatingListener", "veraSignals.flushForYouSignals", "veraSignals.clearSignalShares", "veraSignals.forYouSignalsFor",
    "veraSignals.activeDismissedIds", "veraSignals.activeLikedIds", "veraSignals.withoutDismissed",
    "veraRecs.forYou", "veraRecs.trimTmdbCache", "veraRecs.demoteCrossRow", "veraRecs.activeBillboardIds",
    "veraRecs.tasteSnapshot", "veraRecs.genres",
    "veraBillboardPool.recentBillboardCandidates", "veraBillboardPool.curateBillboardPool",
    "veraTaste.tasteIsDismissed", "veraMoreLike.more",
    "veraMood.moodsState", "veraMood.moodToFilter", "veraMood.moodRows", "veraMood.createCustomMood",
    "veraMood.updateCustomMood", "veraMood.setMoodSearchConsent", "veraMood.setAdultContent", "veraMood.searchMoodSeeds", "veraMood.moodSuggestions",
    "veraMood.toggleMoodFavorite", "veraMood.toggleMoodPin", "veraMood.deleteCustomMood", "veraMood.restoreCustomMood",
  ], "every call the app makes on veraSearch for recommendations is handed on as written");
  const real = build();
  const handles = { veraSignals: real.signals, veraRecs: real.recs, veraBillboardPool: real.billboard, veraTaste: real.taste, veraMoreLike: real.moreLike, veraMood: real.moods };
  for (const f of facade) {
    assert.equal(f.name, f.method, `${f.name} keeps its name`);
    assert.ok(handles[f.mod], `${f.mod} is a reco module`);
    assert.equal(typeof handles[f.mod][f.method], "function", `${f.mod}.${f.method} exists`);
  }

  const run = (target) => {
    const calls = [];
    const recorder = (mod) => new Proxy({}, { get: (_, method) => (...args) => { calls.push([mod, method, args]); return `${mod}.${String(method)}`; } });
    const ctx = vm.createContext({ console, Date, Promise, Map, Set, JSON, Math });
    for (const mod of Object.keys(handles)) ctx[mod] = recorder(mod);
    if (target) ctx.__VERA_TARGET__ = target;
    const veraSearch = vm.runInContext(`${src}\n;veraSearch`, ctx);
    return { veraSearch, calls };
  };
  const phone = run("mobile");
  for (const f of facade) {
    phone.calls.length = 0;
    assert.equal(phone.veraSearch[f.name]("a", 2), `${f.mod}.${f.method}`, f.name);
    assert.deepEqual(phone.calls, [[f.mod, f.method, ["a", 2]]], f.name);
  }
  const desktop = run("desktop");
  for (const f of facade) {
    if (f.mod === "veraMood") assert.equal(desktop.veraSearch[f.name], undefined, `${f.name} is not on the desktop`);
    else assert.equal(typeof desktop.veraSearch[f.name], "function", f.name);
  }
  // What stays in veraSearch is TMDB Discover/Search and the library: none of the moved members are its own.
  for (const moved of ["tasteSignalLists", "fetchTitleTags", "forYouRerank", "billboardCurating", "moodPools", "moreOf", "readForYouSignals", "BUILTIN_MOODS"]) {
    assert.equal(phone.veraSearch[moved], undefined, `${moved} moved out of veraSearch`);
  }
  for (const kept of ["defaults", "browse", "librarySync", "libraryHeard", "freshen"]) {
    assert.ok(kept in phone.veraSearch, `veraSearch keeps ${kept}`);
  }
});

test("reco: dxbi.plugin.js splices the modules, the wiring, and Moods inside the target guard (phone, TV & desktop)", () => {
  const plugin = read("dxbi.plugin.js");
  const at = (marker) => {
    const i = plugin.indexOf(`/* VERA:BEGIN ${marker} */`);
    assert.ok(i >= 0, marker);
    return i;
  };
  const block = (marker) => plugin.slice(plugin.indexOf(`/* VERA:BEGIN ${marker} */`), plugin.indexOf(`/* VERA:END ${marker} */`));
  // Order: host & providers, watch, AI modules, search modules, reco modules, discovery wiring, then Moods.
  const order = [
    ...HOST_AND_PROVIDER_MODULES,
    "vera/reco/watch.js",
    ...AI_MODULES,
    ...SEARCH_MODULES,
    ...RECO_MODULES,
    "vera/reco/wiring",
    ...MOOD_MODULES,
    "vera/reco/moods-wiring",
  ];
  const places = order.map(at);
  assert.deepEqual(places, [...places].sort((a, b) => a - b), "declared in dependency order");
  assert.ok(block("vera/reco/wiring").includes(RECO_WIRING), "RECO_WIRING is spliced as written");
  assert.ok(block("vera/reco/moods-wiring").includes(MOODS_WIRING.trim()));
  const guard = 'if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "mobile" || __VERA_TARGET__ === "tv" || __VERA_TARGET__ === "desktop") {';
  const g = plugin.lastIndexOf(guard, at(MOOD_MODULES[0]));
  assert.ok(g > at("vera/reco/wiring"), "the guard opens after the wiring");
  const between = plugin.slice(g + guard.length, at(MOOD_MODULES[0]));
  assert.equal(between.trim(), "", "Moods start right inside the guard");
  const end = plugin.indexOf("/* VERA:END vera/reco/moods-wiring */");
  assert.match(plugin.slice(end, end + 80), /^\/\* VERA:END vera\/reco\/moods-wiring \*\/\n\}/, "the guard closes right after the Moods wiring");
  // The TV and desktop screens read the built-in Moods from the Moods module.
  for (const rel of ["vera/tv2/home.js", "vera/tv2/browse.js", "vera/tv2/search.js", "vera/desktop/catalog.js"]) {
    const s = read(rel);
    assert.ok(!/veraSearch\.BUILTIN_MOODS/.test(s), `${rel} no longer reads BUILTIN_MOODS from veraSearch`);
  }
  assert.ok(Array.isArray(build().moods.BUILTIN_MOODS) && build().moods.BUILTIN_MOODS.length > 0);
});
