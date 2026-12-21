// Offline comparison of the two production recommendation paths on the frozen catalog pilot.
// Refresh the semantic fixture with --vectors <pilot/vectors.sqlite>. Omit it to replay without the model.
// --out <dir> writes vector-more-like.json for blind grading and vector-recommendations.json for inspection.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { buildNeighborGraph } from "../../tools/catalog-builder/neighbors.mjs";
import { buildSemanticNeighbors } from "../../tools/catalog-builder/semantic-neighbors.mjs";
import { readSnapshot, unpackVector } from "../../tools/catalog-builder/vector-store.mjs";
import { parseTitleId } from "../../tools/catalog-shared/taxonomy.mjs";
import { excludeForYou, rrfFuse } from "../../tools/catalog-shared/vector.mjs";
import { localCatalog, readSample } from "../../tools/catalog-eval/local-catalog.mjs";
import { readPrompts } from "../../tools/catalog-eval/prompts.mjs";
import { canonicalStem, createSandbox } from "./for-you-bench.mjs";

const fixture = new URL("./vector-neighbors.json", import.meta.url);
const now = Date.parse("2026-12-12T12:00:00Z");
const longSeries = "tv:30983"; // Detective Conan
// One line per seed or holdout, so a change to one list is easy to inspect.
const lines = (rows) => "[\n" + rows.map((r) => "  " + JSON.stringify(r)).join(",\n") + "\n]";

// Titles already marked as satisfying one held-out prompt are our proxy for a shared interest.
// Translations are one observation, and a singleton has no other seed once its title is held out.
export function groupsOf(prompts) {
  const groups = new Map();
  for (const p of prompts) {
    if (p.split !== "held") continue;
    for (const media of ["movie", "tv"]) {
      const ids = p.targets.filter((id) => id.startsWith(media + ":"));
      if (ids.length >= 2) groups.set((p.pair || p.id) + "/" + media, ids);
    }
  }
  return groups;
}

async function regenerate(path, db, seeds) {
  const { wanted, titles, version } = readSnapshot(db);
  const cache = new DatabaseSync(path, { readOnly: true });
  const input = [];
  try {
    assert.equal(cache.prepare("SELECT value FROM state WHERE key='provider'").get().value, "local");
    const get = cache.prepare("SELECT hash, v FROM vectors WHERE pk = ?");
    for (const [pk, title] of wanted) {
      const row = get.get(pk);
      assert.equal(row?.hash, title.hash, "Missing or stale pilot vector for " + pk);
      input.push({ pk, vector: unpackVector(row.v) });
    }
  } finally {
    cache.close();
  }
  const graph = await buildSemanticNeighbors(input, { threads: 2 });
  const lists = {};
  for (const [pk, { id }] of titles) {
    if (!seeds.has(id)) continue;
    lists[id] = (graph.get(pk) || []).filter((n) => n.pk % 2 === pk % 2)
      .map((n) => [titles.get(n.pk).id, n.sim]);
  }
  const entries = Object.entries(lists).map(([seed, list]) => "    " + JSON.stringify(seed) + ": " + JSON.stringify(list));
  writeFileSync(fixture, `{\n  "version": ${JSON.stringify(version)},\n  "vectorCount": ${input.length},\n  "lists": {\n${entries.join(",\n")}\n  }\n}\n`);
}

function layerTwo(db) {
  const tags = db.prepare("SELECT tag, source FROM title_tags WHERE title_pk=?");
  const people = db.prepare("SELECT person_id, name, role, ord FROM title_people WHERE title_pk=?");
  const rows = db.prepare("SELECT pk,id,media,genre_mask,year,is_anime,score,collection_id FROM titles ORDER BY pk").all();
  return buildNeighborGraph(rows.map((r) => ({
    ...r, tags: tags.all(r.pk), people: people.all(r.pk),
    relations: r.collection_id ? rows.filter((x) => x.collection_id === r.collection_id && x.pk !== r.pk)
      .map((x) => ({ toPk: x.pk, rel: "collection" })) : [],
  })));
}

// No TMDB recommendation or similar responses are in the snapshot. Keep both empty in both arms.
// Discover and the film page's metadata use only the 2,000 sampled titles.
function tmdbOf(rows) {
  const find = {}, externalIds = {}, discover = { movie: [], tv: [] };
  for (const t of rows) {
    if (!t.poster || !t.imdbId) continue;
    const movie = t.media === "movie";
    const row = {
      id: t.tmdbId, poster_path: "/" + t.catalogId + ".jpg",
      ...(movie ? { title: t.title, release_date: t.releaseDate } : { name: t.title, first_air_date: t.releaseDate }),
      genre_ids: t.genreIds, original_language: t.lang, vote_count: t.scores.tmdb?.v || 0,
      vote_average: t.scores.tmdb?.r || 0, popularity: t.pop * 0.12,
    };
    discover[t.media].push(row);
    find[t.imdbId] = { [t.media + "_results"]: [row] };
    externalIds[t.media + "/" + t.tmdbId] = t.imdbId;
  }
  return { find, externalIds, discover };
}

function watched(t, i) {
  const duration = (t.runtime || 45) * 60000;
  const timesWatched = t.catalogId === longSeries ? 800 : t.media === "tv" ? 8 : 1;
  return {
    _id: t.imdbId, type: t.media === "tv" ? "series" : "movie", name: t.title,
    state: {
      duration, timesWatched, overallTimeWatched: timesWatched * duration,
      lastWatched: new Date(now - (2 + i * 4) * 86400000).toISOString(),
    },
  };
}

function detailRequests(search, t, rows, tmdb) {
  const standard = search.get;
  const movie = t.media === "movie";
  const role = movie ? "director" : "creator";
  const makers = t.people.filter((p) => p[2] === role).map(([id, name]) => ({ id, name, job: movie ? "Director" : "Creator" }));
  const eligible = rows.filter((x) => x.media === t.media && tmdb.find[x.imdbId]);
  const card = (x) => tmdb.find[x.imdbId][x.media + "_results"][0];
  search.get = async (path, params) => {
    if (path === t.media + "/" + t.tmdbId) {
      return {
        ...card(t), genres: t.genreIds.map((id) => ({ id })),
        keywords: { [movie ? "keywords" : "results"]: t.kwIds.map((id) => ({ id })) },
        belongs_to_collection: { id: t.collectionId }, credits: { crew: makers }, created_by: makers,
        recommendations: { results: [] }, similar: { results: [] },
      };
    }
    if (path.endsWith("/videos")) return { results: [] };
    if (path.startsWith("collection/")) return { parts: eligible.filter((x) => x.collectionId === t.collectionId).map(card) };
    if (path.startsWith("person/")) {
      const maker = makers.find((m) => m.id === path.split("/")[1]);
      return { crew: eligible.filter((x) => x.people.some(([id, , r]) => id === maker.id && r === role))
        .map((x) => ({ ...card(x), job: maker.job })) };
    }
    if (params?.with_keywords) {
      const results = eligible.filter((x) => x.kwIds.includes(params.with_keywords)).map(card)
        .sort((a, b) => b.vote_count - a.vote_count);
      return { results: results.slice(0, 20), total_results: results.length };
    }
    return standard(path, params);
  };
}

export async function compareRecommendations({ vectors } = {}) {
  const sample = readSample();
  const { rows } = sample;
  const byId = new Map(rows.map((t) => [t.catalogId, t]));
  const imdb = new Map(rows.map((t) => [t.imdbId, t]));
  const groups = groupsOf(readPrompts());
  const seeds = new Set([...groups.values()].flat());
  const d1 = localCatalog(sample);
  let baseline;
  try {
    if (vectors) await regenerate(vectors, d1.db, new Set([...seeds, longSeries]));
    baseline = layerTwo(d1.db);
  } finally {
    d1.close();
  }
  const semantic = JSON.parse(readFileSync(fixture));
  assert.equal(semantic.version, sample.version);
  for (const seed of [...seeds, longSeries]) {
    assert.ok(semantic.lists[seed], "Missing semantic fixture for " + seed);
    for (const [id, sim] of semantic.lists[seed]) {
      assert.equal(byId.get(id)?.media, byId.get(seed).media);
      assert.ok(id !== seed && sim > 0 && sim <= 1000);
    }
  }
  const tmdb = tmdbOf(rows);
  const source = readFileSync(new URL("../../dxbi.plugin.js", import.meta.url), "utf8");
  const app = (on, history) => {
    const calls = [];
    const fetch = async (url, init) => {
      const u = new URL(url);
      const hydrate = ([id, sim]) => ({ ...byId.get(id), posterPath: byId.get(id).poster ? "/" + id + ".jpg" : null, sim });
      // Smoke replay without raw 768-dim vectors: approximates /v1/for-you/search via RRF over the frozen
      // per-seed neighbor fixture (true multi-cluster centroid recall is measured against full Gemma 2 vectors).
      if (u.pathname === "/v1/for-you/search") {
        const body = JSON.parse(init?.body || "{}");
        const media = body.media;
        const limit = Number(body.limit) || 40;
        const seedIds = (body.seeds || []).map((s) => s.id);
        const drop = new Set([
          ...seedIds,
          ...(body.negIds || []),
          ...(body.exclude || []),
        ].map((id) => parseTitleId(id)?.pk).filter(Boolean));
        const lists = seedIds.map((id) => (semantic.lists[id] || [])
          .filter(([nid]) => byId.get(nid)?.media === media)
          .map(([nid]) => parseTitleId(nid)?.pk)
          .filter(Boolean));
        const byPk = new Map(rows.map((t) => [parseTitleId(t.catalogId).pk, t.catalogId]));
        const ranked = excludeForYou(drop, rrfFuse(lists).map((r) => r.pk)).slice(0, limit);
        const items = ranked.map((pk) => hydrate([byPk.get(pk), 850])).filter((x) => x.catalogId);
        calls.push({ forYou: true, media, seeds: seedIds, withVectors: true });
        return { status: 200, ok: true, json: async () => ({ ok: true, clusters: 1, items }) };
      }
      const seed = u.pathname.split("/").at(-1);
      const limit = Number(u.searchParams.get("limit"));
      const withVectors = u.searchParams.get("semantic") === "1";
      const neighbors = baseline.get(seed).filter((n) => byId.get(n.id).media === u.searchParams.get("media"))
        .slice(0, limit).map((n) => hydrate([n.id, n.sim]));
      const data = { neighbors };
      if (withVectors) data.semantic = semantic.lists[seed].slice(0, limit).map(hydrate);
      calls.push({ seed, withVectors });
      return { status: 200, ok: true, json: async () => data };
    };
    const library = history.map((id, i) => watched(byId.get(id), i));
    const { veraSearch } = createSandbox(source, { now, library, tmdb }, {
      veraVectorForYou: on, veraVectorMoreLike: on,
    }, fetch);
    return { veraSearch, library, calls };
  };
  const moreLike = [];
  for (const seed of seeds) {
    const pair = { seed };
    for (const on of [false, true]) {
      const t = byId.get(seed);
      const { veraSearch, calls } = app(on, []);
      detailRequests(veraSearch, t, rows, tmdb);
      const { like } = await veraSearch.more(t.media === "tv" ? "series" : "movie", t.imdbId);
      assert.deepEqual(calls, [{ seed, withVectors: on }]);
      pair[on ? "on" : "off"] = Array.from(like, (x) => imdb.get(x.id).catalogId);
    }
    moreLike.push(pair);
  }
  const forYou = [];
  for (const [group, ids] of groups) {
    for (const target of ids) {
      for (const stress of [false, true]) {
        const history = ids.filter((x) => x !== target);
        if (stress) history.unshift(longSeries);
        const pair = { group, target, history, stress };
        for (const on of [false, true]) {
          const { veraSearch, library, calls } = app(on, history);
          const result = await veraSearch.forYou(library, [], 30, 20, []);
          const top = Array.from(result.list.slice(0, 20), (x) => imdb.get(x._id));
          const nbCalls = calls.filter((c) => !c.forYou);
          const fyCalls = calls.filter((c) => c.forYou);
          assert.equal(nbCalls.length, history.length);
          assert.deepEqual(new Set(nbCalls.map((c) => c.seed)), new Set(history));
          assert.equal(nbCalls.some((c) => c.withVectors), false, "For You uses /v1/for-you/search, not ?semantic=1");
          assert.equal(fyCalls.length > 0, on);
          pair[on ? "on" : "off"] = top.map((t) => t.catalogId);
        }
        forYou.push(pair);
      }
    }
  }
  function summarize(pairs, arm) {
    const hits = pairs.filter((p) => p[arm].includes(p.target)).length;
    const lists = pairs.map((p) => p[arm].map((id) => byId.get(id)));
    const avg = (fn) => +((lists.reduce((sum, list) => sum + fn(list), 0)) / lists.length).toFixed(3);
    return {
      cases: pairs.length, hits, recall20: +(hits / pairs.length).toFixed(4),
      meanLength: avg((list) => list.length),
      meanGenres: avg((list) => new Set(list.flatMap((t) => t.genreIds)).size),
      meanRepeatedStems: avg((list) => list.length - new Set(list.map((t) => canonicalStem(t.title))).size),
    };
  }
  const summary = { catalogVersion: sample.version, groups: groups.size, titles: rows.length };
  for (const stress of [false, true]) {
    const pairs = forYou.filter((p) => p.stress === stress);
    summary[stress ? "longSeries" : "sparse"] = {
      off: summarize(pairs, "off"),
      on: summarize(pairs, "on"),
      gained: pairs.filter((p) => p.on.includes(p.target) && !p.off.includes(p.target)).length,
      lost: pairs.filter((p) => !p.on.includes(p.target) && p.off.includes(p.target)).length,
    };
  }
  return { summary, moreLike, forYou };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { vectors: { type: "string" }, out: { type: "string" } } });
  const { summary, moreLike, forYou } = await compareRecommendations(values);
  if (values.out) {
    mkdirSync(values.out, { recursive: true });
    writeFileSync(join(values.out, "vector-more-like.json"), lines(moreLike) + "\n");
    writeFileSync(join(values.out, "vector-recommendations.json"), `{\n"summary": ${JSON.stringify(summary, null, 2)},\n"forYou": ${lines(forYou)}\n}\n`);
  }
  console.log(JSON.stringify(summary, null, 2));
}
