// Runs the 60 prompts through every way of answering them and measures what can be measured without a judge.
//
//   node tools/catalog-eval/run.mjs --python <venv python> --model <embedding-model folder> --work <scratch folder>
//
// Writes results/runs.json (what each system returned) and results/summary.json. The targets in prompts.jsonl were
// written before any system ran, but they're one author's expectations, not judgments: they say whether a title we
// know fits was found. Collect independent judgments with blind.mjs.

import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createMoodAi } from "../../vera/ai/moods.js";
import { createOpenRouterClient } from "../../vera/ai/openrouter.js";
import { createCatalog } from "../../vera/reco/catalog.js";
import { veraGenres } from "../../vera/reco/genres.js";
import {
  EMBED_MODEL, NEIGHBOUR_FLOOR, TEMPLATE_VERSION, VECTOR_TOP_K, documentInput, feelText, hydrateRanked, keywordTerms,
  normalizeText, normalizeVector, pksFromMatches, queryInput, rrfFuse, storyText, textRowOf, titleText, vectorizeFilter, vectorMetadata, wantedText,
} from "../catalog-shared/vector.mjs";
import { createVectorizeMock } from "../catalog-worker/vectorize-mock.mjs";
import { buildCatalogPredicates } from "../catalog-worker/worker.js";
import { localEmbedder } from "./local-embedder.mjs";
import { openPilot } from "./local-index.mjs";
import { appFilters, appPages } from "./app-page.mjs";
import { APP_OFF, APP_ON } from "./blind.mjs";
import { bootstrapDiff, mean, overlapAt, percentile, recallAt, reciprocalRank } from "./metrics.mjs";
import { brokenFilters, promptProblems, readPrompts } from "./prompts.mjs";

const LIMIT = 60;
const ROUTE = "the route: one vector + titles with every word";
const KINDS = ["plot", "tone", "exclusion", "runtime", "creator"];

const arg = (name) => {
  const at = process.argv.indexOf(`--${name}`);
  if (at < 0 || !process.argv[at + 1]) throw new Error(`Missing --${name}`);
  return process.argv[at + 1];
};

const titleId = (pk) => `${pk % 2 ? "tv" : "movie"}:${Math.floor(pk / 2)}`;
/** The app's rows are named by their IMDb ID; the lists here by the catalog's own. */
const rowId = (t) => t.catalogId;
const round = (v, by = 1000) => (v === null || v === undefined ? null : Math.round(v * by) / by);

/** Today's custom Mood without an OpenRouter key: the recipe Vera makes from the words, asked of the catalog. */
function moodRecipeQuery() {
  const client = createOpenRouterClient({
    settings: { veraOpenRouterKey: "" }, storage: null, nativeFetch: null, refreshSettings: () => {},
    fetch: () => { throw new Error("The evaluation must not call OpenRouter."); },
  });
  if (client.enabled()) throw new Error("This baseline is Moods without an OpenRouter key.");
  const ai = createMoodAi({ client, genres: veraGenres });
  const catalog = createCatalog({ search: {}, genres: veraGenres });
  return (prompt) => {
    const type = { movie: "movie", tv: "series" }[prompt.filters.media] || "all";
    const recipe = ai.buildCustomMoodOffline(prompt.text, { type });
    const params = catalog.moodQueryParams({ ...recipe, custom: true }, { type }, { kids: false }, { limit: LIMIT });
    const recipeParams = { ...params };
    // The viewer's own filters come on top of the recipe's guesses, as they do in the app.
    const { genres, excludeGenres, runtimeMax, media } = prompt.filters;
    if (media) params.media = media;
    if (genres) { params.genres = genres; delete params.anyGenres; }
    if (excludeGenres) params.excludeGenres = [...new Set(`${params.excludeGenres || ""},${excludeGenres}`.split(",").filter(Boolean))].join(",");
    if (runtimeMax) params.runtimeMax = String(Math.min(Number(params.runtimeMax || Infinity), Number(runtimeMax)));
    return { params, recipeParams };
  };
}

function measure(prompts, ranked, byId, app = false) {
  const scored = prompts.filter((p) => p.targets.length);
  const of = (list, pick) => round(mean(list.map(pick)));
  const one = (list) => ({
    prompts: list.length,
    recall10: of(list, (p) => recallAt(ranked[p.id], p.targets, 10)),
    recall20: of(list, (p) => recallAt(ranked[p.id], p.targets, 20)),
    ...(!app && { recall60: of(list, (p) => recallAt(ranked[p.id], p.targets, 60)) }),
    mrr: of(list, (p) => reciprocalRank(ranked[p.id], p.targets)),
  });
  const pairs = new Map();
  for (const p of prompts) if (p.pair) pairs.set(p.pair, { ...pairs.get(p.pair), [p.lang]: ranked[p.id] });
  return {
    dev: one(scored.filter((p) => p.split === "dev")),
    held: one(scored.filter((p) => p.split === "held")),
    heldByLanguage: Object.fromEntries(["en", "es", "fr"].map((lang) => [lang, one(scored.filter((p) => p.split === "held" && p.lang === lang))])),
    all: one(scored),
    byLanguage: Object.fromEntries(["en", "es", "fr"].map((l) => [l, one(scored.filter((p) => p.lang === l))])),
    // The same 12 ideas in each language: the only fair comparison between them.
    translatedByLanguage: Object.fromEntries(["en", "es", "fr"].map((l) => [l, one(scored.filter((p) => p.pair && p.lang === l))])),
    byKind: Object.fromEntries(KINDS.map((k) => [k, one(scored.filter((p) => p.kind === k))])),
    sameTop10AsEnglish: {
      es: round(mean([...pairs.values()].map((t) => overlapAt(t.en, t.es, 10)))),
      fr: round(mean([...pairs.values()].map((t) => overlapAt(t.en, t.fr, 10)))),
    },
    avoidInTop10: prompts.reduce((n, p) => n + (p.avoid || []).filter((id) => ranked[p.id].slice(0, 10).includes(id)).length, 0),
    emptyAnswers: prompts.filter((p) => !ranked[p.id].length).length,
    filterLeaks: prompts.reduce((n, p) => n + ranked[p.id].filter((id) => brokenFilters(byId.get(id), p.filters).length).length, 0),
    repeats: prompts.reduce((n, p) => n + ranked[p.id].length - new Set(ranked[p.id]).size, 0),
  };
}

const work = arg("work");
const out = process.argv.includes("--out") ? arg("out") : fileURLToPath(new URL("./results/", import.meta.url));
mkdirSync(work, { recursive: true });
mkdirSync(out, { recursive: true });

const modelPath = arg("model");
const modelId = process.argv.includes("--model-id") ? arg("model-id") : basename(modelPath);
const embedder = await localEmbedder({ python: arg("python"), model: modelPath });
console.log(`${EMBED_MODEL} (${modelId}) on ${embedder.device}`);
const pilot = await openPilot({ work, embedder, log: console.log });
const { rows } = pilot.sample;
const byId = new Map(rows.map((r) => [r.catalogId, r]));
const prompts = readPrompts();
const problems = promptProblems(prompts, rows);
if (problems.length) throw new Error(problems.join("\n"));

// ---- What the route doesn't use: a vector for the story, one for the feel, and one for both without the makers ---
const tagsOf = pilot.d1.db.prepare("SELECT tag, source, weight FROM title_tags WHERE title_pk = ? ORDER BY rowid");
const extra = { story: [], feel: [], combined: [] };
for (const title of pilot.d1.db.prepare("SELECT * FROM titles ORDER BY pk").all()) {
  const row = textRowOf(title, tagsOf.all(title.pk));
  const texts = { story: storyText(row), feel: feelText(row), combined: titleText({ ...row, makers: [] }) };
  for (const [name, text] of Object.entries(texts)) if (text) extra[name].push({ id: title.id, text, metadata: vectorMetadata(title) });
}
for (const [name, list] of Object.entries(extra)) {
  const index = createVectorizeMock();
  for (let i = 0; i < list.length; i += 64) {
    const part = list.slice(i, i + 64);
    const vectors = await embedder.embed(part.map((t) => documentInput(t.text)));
    await index.upsert(part.map((t, j) => ({ id: t.id, values: vectors[j], metadata: t.metadata })));
  }
  extra[name] = index;
}

// ---- Every list a system can be built from ---------------------------------------------------------------------
const { db } = pilot.d1;
const passing = (pks, params) => {
  if (!pks.length) return new Set();
  const { where, args } = buildCatalogPredicates(params, Date.now());
  return new Set(db.prepare(`SELECT t.pk FROM titles t WHERE t.pk IN (${pks.join(",")})${where.map((w) => ` AND ${w}`).join("")}`).all(...args).map((r) => r.pk));
};
const keywordList = (text, params, ftsMode = "or") => {
  const terms = keywordTerms(text);
  if (!terms.length) return [];
  const withText = new URLSearchParams(params);
  withText.set("q", terms.join(" "));
  const { where, args, joins, ftsQuery } = buildCatalogPredicates(withText, Date.now(), { ftsMode });
  if (!ftsQuery) return [];
  return db.prepare(`SELECT t.pk FROM titles_fts CROSS JOIN titles t ON t.pk = titles_fts.rowid ${joins.join(" ")} WHERE ${where.join(" AND ")} ORDER BY bm25(titles_fts) ASC, t.pk ASC LIMIT ${VECTOR_TOP_K}`)
    .all(...args).map((r) => r.pk);
};
const nearest = async (index, vector, params) => {
  const filter = vectorizeFilter(params);
  const { matches } = await index.query(vector, { topK: VECTOR_TOP_K, ...(filter ? { filter } : {}) });
  return pksFromMatches(matches);
};
const page = (lists, params) => {
  const ranked = rrfFuse(lists).map((r) => r.pk);
  return hydrateRanked(passing(ranked, params), LIMIT, ranked).map(titleId);
};

const recipeQuery = moodRecipeQuery();
const runs = {};
const put = (system, prompt, list) => { (runs[system] ??= {})[prompt.id] = list; };
const latency = [];
const modes = {};
const recipes = {};
const unstable = [];
const pages = appPages(pilot);

for (const p of prompts) {
  const params = new URLSearchParams(p.filters);
  const wanted = wantedText(p.text);
  const whole = normalizeText(p.text);

  const { params: moodParams, recipeParams } = recipeQuery(p);
  recipes[p.id] = recipeParams;
  const mood = await pilot.ask(`/v1/query?${new URLSearchParams(moodParams)}`);
  if (mood.status !== 200) throw new Error(`${p.id}: /v1/query answered ${mood.status}: ${JSON.stringify(mood.json)}`);
  put("moods today (catalog, no AI)", p, mood.json.items.map(rowId));

  // One at a time, as the route does: a batch is padded, and at half precision that moves a vector by about 0.0001,
  // enough to swap two titles.
  const [wantedVector] = await embedder.embed([queryInput(wanted)]);
  const [wholeVector] = await embedder.embed([queryInput(whole)]);
  const lists = {
    keyword: keywordList(wanted, params),
    every: keywordList(wanted, params, "and"),
    story: await nearest(extra.story, wantedVector, params),
    feel: await nearest(extra.feel, wantedVector, params),
    combined: await nearest(extra.combined, wantedVector, params),
    makers: await nearest(pilot.index, wantedVector, params),
  };
  put("keywords", p, page([lists.keyword], params));
  put("one vector, without makers", p, page([lists.combined], params));
  put("one vector", p, page([lists.makers], params));
  put("one vector + titles with any word", p, page([lists.makers, lists.keyword], params));
  put("story", p, page([lists.story], params));
  put("feel", p, page([lists.feel], params));
  put("story + feel", p, page([lists.story, lists.feel], params));
  put("story + feel + titles with any word", p, page([lists.story, lists.feel, lists.keyword], params));
  put("the route, what is ruled out left in", p, page([await nearest(pilot.index, wholeVector, params), keywordList(whole, params, "and")], params));
  // The recipe's guessed genres as hard filters on top: does it help or cut off good titles?
  const guessed = new URLSearchParams(p.filters);
  if (!p.filters.genres && moodParams.anyGenres) guessed.set("anyGenres", moodParams.anyGenres);
  put("the route, recipe genres", p, page([await nearest(pilot.index, wantedVector, guessed), keywordList(wanted, guessed, "and")], guessed));

  // The route itself, twice: the second answer has to be the first one again.
  const first = await pilot.ask("/v1/moods/search", { v: 1, description: p.text, filters: p.filters, limit: LIMIT });
  const again = await pilot.ask("/v1/moods/search", { v: 1, description: p.text, filters: p.filters, limit: LIMIT });
  for (const r of [first, again]) {
    if (r.status !== 200 || !r.json.ok) throw new Error(`${p.id}: the route answered ${r.status} ${JSON.stringify(r.json)}`);
    latency.push(r.ms);
    modes[r.json.mode] = (modes[r.json.mode] || 0) + 1;
  }
  const list = first.json.items.map(rowId);
  if (JSON.stringify(list) !== JSON.stringify(again.json.items.map(rowId))) unstable.push(p.id);
  const direct = page([lists.makers, lists.every], params);
  if (JSON.stringify(direct) !== JSON.stringify(list)) throw new Error(`${p.id}: the route and the rules disagree`);
  put(ROUTE, p, list);
  put(APP_OFF, p, await pages(p, { on: false }));
  put(APP_ON, p, await pages(p, { on: true }));
}

// ---- How close are titles to each other, and to the prompts? ---------------------------------------------------
const spread = (index) => {
  const vectors = [...index.store.values()].map((e) => normalizeVector(e.values));
  const any = [], best = [];
  for (let i = 0; i < vectors.length; i += 4) {
    let top = -1;
    for (let j = 0; j < vectors.length; j++) {
      if (i === j) continue;
      let dot = 0;
      for (let d = 0; d < vectors[i].length; d++) dot += vectors[i][d] * vectors[j][d];
      if (dot > top) top = dot;
      if (j % 16 === 1) any.push(dot);
    }
    best.push(top);
  }
  const at = (list) => Object.fromEntries([5, 25, 50, 75, 95, 99].map((p) => [`p${p}`, round(percentile(list, p))]));
  return { anyTwoTitles: at(any), nearestTitle: at(best) };
};

// The app has one "short" control, at 89 minutes, rather than a numeric runtime field.
const appPrompts = prompts.map((p) => ({ ...p, filters: appFilters(p.filters) }));
const systems = Object.fromEntries(Object.entries(runs).map(([name, ranked]) => {
  const app = name === APP_OFF || name === APP_ON;
  return [name, measure(app ? appPrompts : prompts, ranked, byId, app)];
}));
const compare = (from, to, split) => {
  const list = prompts.filter((p) => p.targets.length && (!split || p.split === split));
  const b = bootstrapDiff(list.map((p) => ({ group: p.pair || p.id, a: recallAt(runs[from][p.id], p.targets, 10), b: recallAt(runs[to][p.id], p.targets, 10) })));
  return { from, to, split: split || "all", measure: "recall10", diff: round(b.diff), low: round(b.low), high: round(b.high), ideas: b.groups };
};

const summary = {
  catalogVersion: pilot.sample.version,
  sampleTitles: rows.length,
  embedding: { model: EMBED_MODEL, local: modelId, device: embedder.device, template: TEMPLATE_VERSION },
  neighbourFloor: NEIGHBOUR_FLOOR,
  storage: "stand-ins: SQLite for D1, a map for R2, exact cosine for Vectorize (the real index is approximate)",
  systems,
  comparisons: ["moods today (catalog, no AI)", "keywords", "one vector", "one vector, without makers", "one vector + titles with any word", "story + feel", "story + feel + titles with any word"]
    .flatMap((from) => ["dev", "held"].map((split) => compare(from, ROUTE, split)))
    .concat(["dev", "held"].map((split) => compare(APP_OFF, APP_ON, split))),
  route: { modes, unstable, localMs: { p50: round(percentile(latency, 50), 10), p95: round(percentile(latency, 95), 10) } },
  cosines: { route: spread(pilot.index), story: spread(extra.story), feel: spread(extra.feel) },
  neighbours: pilot.published.manifest?.neighbors ?? null,
};

writeFileSync(join(out, "runs.json"), `${JSON.stringify({ catalogVersion: pilot.sample.version, recipes, runs: Object.fromEntries(Object.entries(runs).map(([name, r]) => [name, Object.fromEntries(Object.entries(r).map(([id, list]) => [id, list.slice(0, 20)]))])) })}\n`);
writeFileSync(join(out, "summary.json"), `${JSON.stringify(summary, null, 1)}\n`);

console.table(Object.fromEntries(Object.entries(systems).map(([name, m]) => [name, {
  "dev r@10": m.dev.recall10, "dev mrr": m.dev.mrr, "held r@10": m.held.recall10, "held r@20": m.held.recall20, "held mrr": m.held.mrr,
  en: m.translatedByLanguage.en.recall10, es: m.translatedByLanguage.es.recall10, fr: m.translatedByLanguage.fr.recall10,
  avoid: m.avoidInTop10, leaks: m.filterLeaks, repeats: m.repeats, empty: m.emptyAnswers,
}])));
console.table(summary.comparisons);
console.log(JSON.stringify({ route: summary.route, cosines: summary.cosines }, null, 1));
pilot.close();
await embedder.close();
if (unstable.length || Object.values(systems).some((s) => s.filterLeaks || s.repeats)) {
  throw new Error("Unstable results, filter leaks or duplicates. Inspect summary.json.");
}
