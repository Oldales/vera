// Records what the account's addons answer for each query in queries.json, and TMDB's votes and popularity for
// the IMDb ids among them, into answers.json: what the phone's Search ranks (CatalogsWithExtra with "search", one
// row per addon list that searches, then veraSearchEnrich's details). VeraSearchRankingTest.kt ranks them with the
// app's own code (cd tv && ./gradlew testMobileDebugUnitTest).
//
//   VERA_TMDB_KEY=... node vera/test/search-set/record.mjs <addon-collection.json> [--failed] [query ...]
//
// The collection is the account's addons (addonCollectionGet's `addons`); their URLs carry the addons' settings, so
// it stays outside the repo and only the answers are written. Read only: catalog and TMDB lookups, nothing is changed.
// With queries named, only those are recorded again (the others are kept); with --failed, those with a list that failed. A query's expected title gets its IMDb id
// from TMDB once (`want.id`, written back to queries.json; check it before trusting a score).
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const here = new URL(".", import.meta.url);
const QUERIES = new URL("queries.json", here), ANSWERS = new URL("answers.json", here);
const tmdbKey = (process.env.VERA_TMDB_KEY || "").trim();
const argv = process.argv.slice(2);
const failedOnly = argv.includes("--failed");
const [collectionPath, ...only] = argv.filter((a) => a !== "--failed");
if (!collectionPath || !tmdbKey) {
  console.error("usage: VERA_TMDB_KEY=... node vera/test/search-set/record.mjs <addon-collection.json> [query ...]");
  process.exit(2);
}
const addons = JSON.parse(readFileSync(collectionPath, "utf8"));
const queries = JSON.parse(readFileSync(QUERIES, "utf8"));
const old = existsSync(ANSWERS) ? JSON.parse(readFileSync(ANSWERS, "utf8")) : { queries: {}, details: {} };

async function getJson(url, ms = 30000) {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
      // (AIOMetadata answered 404 for a few minutes on end during the first recording, then 200 for the same words)
      if ((r.status === 429 || r.status === 404 || r.status >= 500) && attempt < 4) { await new Promise((ok) => setTimeout(ok, 3000 * attempt)); continue; }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (err) {
      if (attempt >= 2 || err.name === "TimeoutError") throw err;
    }
  }
}
const tmdb = (path, params = {}) =>
  getJson(`https://api.themoviedb.org/3/${path}?${new URLSearchParams({ api_key: tmdbKey, ...params })}`, 15000);

// (a few at a time)
async function each(list, n, fn) {
  const out = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < list.length) { const i = next++; out[i] = await fn(list[i], i); }
  }));
  return out;
}

// The lists that search, in the account's order: Stremio's core asks each catalog with a "search" extra and no other
// required one (stremio-core, CatalogsWithExtra)
const lists = addons.flatMap((a) => {
  const base = a.transportUrl.replace(/\/manifest\.json$/, "");
  return (a.manifest.catalogs || [])
    .filter((c) => {
      const extra = c.extra || (c.extraSupported || []).map((name) => ({ name, isRequired: (c.extraRequired || []).includes(name) }));
      return extra.some((e) => e.name === "search") && !extra.some((e) => e.isRequired && e.name !== "search");
    })
    .map((c) => ({ base, key: `${a.manifest.id}/${c.type}/${c.id}`, name: c.name || c.id, addon: a.manifest.name, type: c.type, id: c.id }));
});
console.log(`${lists.length} search lists: ${lists.map((l) => l.key).join(", ")}`);

// The expected titles' IMDb ids, looked up once
for (const item of queries) {
  const w = item.want;
  if (w.id) continue;
  const kind = w.type === "movie" ? "movie" : "tv";
  const params = { query: w.name };
  if (w.year) params[kind === "movie" ? "primary_release_year" : "first_air_date_year"] = String(w.year);
  const hit = ((await tmdb(`search/${kind}`, params)).results || [])[0];
  if (!hit) { console.log(`! no TMDB match for "${w.name}" (${item.q})`); continue; }
  const ext = await tmdb(`${kind}/${hit.id}/external_ids`);
  if (ext.imdb_id) w.id = ext.imdb_id;
  w.tmdb = `${kind}/${hit.id}`;
  console.log(`${item.q} -> ${hit.title || hit.name} (${(hit.release_date || hit.first_air_date || "").slice(0, 4)}) ${w.id || "no IMDb id"}`);
}
// (one query a line)
writeFileSync(QUERIES, `[\n${queries.map((x) => `  ${JSON.stringify(x)}`).join(",\n")}\n]\n`);

const todo = queries.filter((x) => (!only.length || only.includes(x.q)) &&
  (!failedOnly || !old.queries[x.q] || old.queries[x.q].rows.some((r) => r.state !== "Ready")));
console.log(`recording ${todo.length} queries`);
const recorded = { ...old.queries };
const details = { ...old.details };
// (saved after each query, so a run stopped part way keeps what it got)
const sorted = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));
const save = () => writeFileSync(ANSWERS, JSON.stringify({ recorded: new Date().toISOString(), lists: lists.map((l) => l.key), queries: sorted(recorded), details: sorted(details) }) + "\n");
await each(todo, failedOnly ? 1 : 3, async (item) => {
  const rows = await each(lists, 9, async (l) => {
    const url = `${l.base}/catalog/${l.type}/${encodeURIComponent(l.id)}/search=${encodeURIComponent(item.q)}.json`;
    const row = { key: l.key, name: l.name, addon: l.addon, type: l.type };
    try {
      const j = await getJson(url, 45000);
      row.state = "Ready";
      row.items = (Array.isArray(j.metas) ? j.metas : []).filter((m) => m && m.id && m.type)
        .map((m) => ({ id: String(m.id), type: String(m.type), name: String(m.name || ""), year: m.releaseInfo != null ? String(m.releaseInfo) : null }));
    } catch (err) {
      row.state = "Err";
      row.error = err.name === "TimeoutError" ? "timeout" : String(err.message || err);
      row.items = [];
    }
    return row;
  });
  recorded[item.q] = { at: new Date().toISOString(), rows };
  console.log(`${item.q}: ${rows.map((r) => (r.state === "Ready" ? r.items.length : r.error)).join(" ")}`);
  save();
});

// TMDB's details for the IMDb ids, as veraSearchEnrich gives them (find by IMDb id, the title's own kind first)
const wanted = new Map();
for (const q of Object.values(recorded)) for (const r of q.rows) for (const t of r.items)
  if (/^tt\d+$/.test(t.id) && !(t.id in details)) wanted.set(t.id, t.type);
console.log(`TMDB details for ${wanted.size} titles`);
let failed = 0;
await each([...wanted], 8, async ([id, type]) => {
  try {
    const r = await tmdb(`find/${id}`, { external_source: "imdb_id" });
    const mine = type === "movie" ? r.movie_results : r.tv_results, other = type === "movie" ? r.tv_results : r.movie_results;
    const hit = [...(mine || []), ...(other || [])][0];
    details[id] = hit ? { votes: Number(hit.vote_count) || 0, popularity: Number(hit.popularity) || 0 } : null;
  } catch { failed++; }
});
if (failed) console.log(`! ${failed} TMDB lookups failed (left out: the phone counts them as not looked up)`);

save();
console.log(`wrote ${Object.keys(recorded).length} queries, ${Object.keys(details).length} details`);
