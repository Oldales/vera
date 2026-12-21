// Explicit, metered test. Uses the app's offline recipe and real beta catalog.
// Simulate TMDB discovery from the matching snapshot. Send only fixed public prompts.
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { appPages, appFilters } from "./app-page.mjs";
import { readPrompts, brokenFilters } from "./prompts.mjs";
import { mean, recallAt } from "./metrics.mjs";

const base = "https://vera-catalog-beta.vera-sync.workers.dev";
const headers = { Origin: "https://beta.vera-web-cxg.pages.dev", "Content-Type": "application/json" };
const db = new DatabaseSync(process.argv[2], { readOnly: true });
const health = await (await fetch(base + "/v1/health", { headers })).json();
const version = db.prepare("SELECT value FROM meta WHERE key = 'catalog_version'").get().value;
if (health.catalogVersion !== version || health.vectors?.generation !== version) throw new Error("Need matching snapshot and index");
const rows = db.prepare(`SELECT id AS catalogId, imdb_id AS imdbId, tmdb_id AS tmdbId, media, title, lang, runtime,
  release_date AS releaseDate, poster_path AS poster, overview, pop, genre_ids, kw_ids, tmdb_r, tmdb_v FROM titles`)
  .all().map((t) => ({
    ...t, genreIds: JSON.parse(t.genre_ids || "[]"), kwIds: JSON.parse(t.kw_ids || "[]"),
    scores: { tmdb: t.tmdb_r == null ? null : { r: t.tmdb_r / 100, v: t.tmdb_v || 0 } },
  }));
db.close();
const titles = new Map(rows.map((t) => [t.catalogId, t]));
const timings = [];
let next = 0;
const pages = appPages({ sample: { rows }, async ask(path, body) {
  if (body) {
    await wait(Math.max(0, next - Date.now()));
    next = Date.now() + 6500;
  }
  const start = Date.now();
  const res = await fetch(base + path, { headers, ...(body && { method: "POST", body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000) });
  const json = await res.json();
  if (!res.ok || (body && (json.mode !== "hybrid" || json.generation !== version))) {
    throw new Error(`${path} returned ${res.status} ${json.reason || json.mode || "unexpected answer"} for ${JSON.stringify(body?.filters)}`);
  }
  if (body) timings.push(Date.now() - start);
  return { status: res.status, json };
} });
const results = [];
for (const p of readPrompts().filter((p) => p.split === "held")) {
  const result = { id: p.id, lang: p.lang };
  for (const on of [false, true]) {
    const ids = await pages(p, { on });
    if (new Set(ids).size !== ids.length) throw new Error(`${p.id} has duplicate IDs`);
    for (const id of ids) {
      if (!titles.has(id) || brokenFilters(titles.get(id), appFilters(p.filters)).length) throw new Error(`${p.id} invalid result ${id}`);
    }
    result[on ? "on" : "off"] = recallAt(ids, p.targets, 10);
  }
  results.push(result);
  console.log(result);
}
console.log({ version, titles: rows.length, searches: timings.length, elapsedMs: timings });
for (const lang of ["en", "es", "fr", "all"]) {
  const group = results.filter((r) => r.off != null && (lang === "all" || r.lang === lang));
  console.log({ lang, n: group.length, off: mean(group.map((r) => r.off)), on: mean(group.map((r) => r.on)) });
}
