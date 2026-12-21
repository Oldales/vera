// Replays the cases vera/proofs/CatalogVectorSpec.lean prints (`lean --run … > fixtures/catalog-vector-spec.json`)
// against the code the Worker, the builder and the apps run, then checks the parts the proof has no words for:
// texts, vectors, filters and descriptions.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import * as V from "../../../tools/catalog-shared/vector.mjs";
import { veraVectors } from "../../reco/vector-search.js";

const spec = JSON.parse(fs.readFileSync(new URL("../fixtures/catalog-vector-spec.json", import.meta.url), "utf8"));

test("every group of the proof's cases is here", () => {
  const floor = {
    fuse: 9, hydrate: 20, outcome: 128, work: 9, activate: 64, send: 64, sim: 11, morePromote: 8, fit: 62, lead: 6, spread: 6, spend: 6,
    forYouSend: 8, forYouCluster: 9, forYouRank: 7, forYouExclude: 5,
  };
  for (const [key, count] of Object.entries(floor)) assert.equal(spec[key].length, count, key);
});

test("fusion: scores, order, ties by catalog ID", () => {
  for (const c of spec.fuse) {
    const got = V.rrfFuse(c.lists);
    assert.deepEqual(got.map((r) => r.pk), c.pks, JSON.stringify(c.lists));
    assert.deepEqual(got.map((r) => r.score), c.scores, JSON.stringify(c.lists));
  }
});

test("hydration: only rows that passed, in order, never filled up", () => {
  for (const c of spec.hydrate) {
    const passing = new Set(c.good.filter((pk) => !c.gone.includes(pk)));
    assert.deepEqual(V.hydrateRanked(passing, c.limit, c.ranked), c.page, JSON.stringify(c));
  }
});

test("outcome: every combination", () => {
  for (const c of spec.outcome) assert.equal(V.searchOutcome(c), c.outcome, JSON.stringify(c));
});

test("embedding work", () => {
  for (const c of spec.work) assert.equal(V.vectorWork(c.want, c.have), c.work, JSON.stringify(c));
});

test("activation checks", () => {
  for (const c of spec.activate) assert.equal(V.mayActivate(c), c.ok, JSON.stringify(c));
});

test("daily cap", () => {
  for (const c of spec.spend) assert.equal(V.spendOne(c.used, c.cap), c.next, JSON.stringify(c));
});

test("semantic similarity and its weight", () => {
  for (const c of spec.sim) {
    assert.equal(V.semanticSim(c.cosine), c.sim, JSON.stringify(c));
    assert.equal(Math.floor(veraVectors.semanticWeight(c.sim) * 1000 + 1e-6), c.weight, JSON.stringify(c));
  }
});

test("More Like This explicit relation, catalog-maker, series-franchise, and remake promotion", () => {
  for (const c of spec.morePromote) {
    const got = veraVectors.promoteMoreSignals(c);
    assert.deepEqual(got, { collection: c.collection, maker: c.maker, remake: c.remake }, JSON.stringify(c));
  }
});

test("the app's side: when a description may be sent, and what a rank is worth", () => {
  for (const c of spec.send) assert.equal(veraVectors.maySend(c), c.send, JSON.stringify(c));
  for (const c of spec.fit) assert.equal(Math.round(veraVectors.fit(c.rank) * 1000), c.fit, JSON.stringify(c));
  for (const c of spec.lead) {
    const rows = (keys) => keys.map((key) => ({ key }));
    assert.deepEqual(veraVectors.leadWith(c.half, rows(c.described), rows(c.pool)).map((r) => r.key), c.out, JSON.stringify(c));
  }
  for (const c of spec.spread) {
    const interest = new Map(c.ids.map((id, i) => [id, c.interests[i]]));
    assert.deepEqual(veraVectors.spread(c.n, c.ids, (id) => interest.get(id)), c.out, JSON.stringify(c));
  }
  assert.deepEqual(veraVectors.accept(1, 1, [5]), [5]);
  assert.deepEqual(veraVectors.accept(1, 2, [5]), []);
});

const MAN = (slot, generation) => ({
  schema: V.VECTOR_SCHEMA, generation, slot, model: V.EMBED_MODEL, template: V.TEMPLATE_VERSION, dims: V.EMBED_DIMS,
  coverageMilli: 990, index: { count: 10 },
});
const OK = { countsMatch: true, samplesFound: true, deletedGone: true, selfFirst: true, coverageMilli: 990 };

test("generations: build beside the live one, switch, go back", () => {
  assert.equal(V.buildSlot(null), "a");
  const one = V.activateManifest(null, MAN("a", "one"), OK);
  assert.equal(one.previous, null);
  assert.equal(V.buildSlot(one), "b");
  const two = V.activateManifest(one, MAN("b", "two"), OK);
  assert.equal(two.generation, "two");
  assert.equal(two.previous.generation, "one");
  assert.equal(two.previous.previous, undefined, "one step back, not a chain");
  const back = V.rollbackManifest(two);
  assert.equal(back.generation, "one");
  assert.equal(back.previous.generation, "two");
  assert.ok(V.manifestUsable(back));
  // A job about to write slot a can't leave a rollback pointing at it.
  const building = V.beginBuild(two);
  assert.equal(building.generation, "two");
  assert.equal(building.previous, null);
  assert.equal(V.rollbackManifest(building), building);
  assert.equal(V.activateManifest(two, MAN("a", "three"), { ...OK, selfFirst: false }), two, "refused: the live one stays");
});

test("an index of another model, template, size or coverage is not used", () => {
  assert.ok(V.manifestUsable(MAN("a", "g")));
  for (const bad of [
    null, {}, { ...MAN("a", "g"), schema: 2 }, { ...MAN("a", "g"), model: "other" }, { ...MAN("a", "g"), template: 99 },
    { ...MAN("a", "g"), dims: 1024 }, { ...MAN("c", "g") }, { ...MAN("a", "") }, { ...MAN("a", "g"), coverageMilli: 899 },
    { ...MAN("a", "g"), index: undefined }, { ...MAN("a", "g"), index: { count: 0 } },
  ]) assert.equal(V.manifestUsable(bad), false, JSON.stringify(bad));
});

test("vectors: size, numbers, not zero", () => {
  const good = Array.from({ length: V.EMBED_DIMS }, (_, i) => (i === 3 ? 1 : 0));
  assert.ok(V.validVector(good));
  assert.equal(V.validVector(good.slice(1)), false);
  assert.equal(V.validVector(good.map(() => 0)), false);
  assert.equal(V.validVector(good.map((v, i) => (i === 9 ? NaN : v))), false);
  assert.equal(V.validVector(good.map((v, i) => (i === 9 ? Infinity : v))), false);
  assert.equal(V.validVector(good.map((v, i) => (i === 9 ? "1" : v))), false);
  assert.equal(V.validVector(null), false);
});

test("embedding payloads, task prefixes, and response unwrapping", () => {
  assert.equal(V.documentInput("Plot."), "title: none | text: Plot.");
  assert.equal(V.queryInput("cozy mystery"), "task: search result | query: cozy mystery");
  assert.deepEqual(V.embedPayload(["a", "b"]), { input: ["a", "b"] });
  assert.deepEqual(V.extractEmbeddings({ data: [{ index: 1, embedding: [2] }, { index: 0, embedding: [1] }] }), [[1], [2]]);
  assert.equal(V.extractEmbeddings({ data: [{ index: 0, embedding: [1] }, { index: 0, embedding: [2] }] }), null);
  assert.equal(V.extractEmbeddings({ data: [{ index: 1, embedding: [2] }, { embedding: [1] }] }), null);
  assert.equal(V.extractEmbeddings({ data: [{ index: 1, embedding: [2] }] }), null);
  assert.equal(V.extractEmbeddings({ data: [[1]] }), null);
  assert.equal(V.extractEmbeddings(null), null);
});

const ROW = {
  overview: "A cook opens a tiny restaurant in a fishing village.",
  year: 1994, isAnime: false, genreIds: [35, 18], subgenres: [],
  tags: [
    { tag: "cooking", source: "tmdb" }, { tag: "Heartwarming", source: "tmdb" }, { tag: "small town", source: "tmdb" },
    { tag: "kw:999", source: "tmdb_kw" }, { tag: "sub:romcom", source: "compiled" }, { tag: "comedy", source: "imdb" },
    { tag: "aftercreditsstinger", source: "tmdb" }, { tag: "based on novel or book", source: "tmdb" },
  ],
};

test("texts: plot, tone and makers, nothing else", () => {
  assert.equal(V.storyText(ROW), "A cook opens a tiny restaurant in a fishing village. Themes: cooking, small town.");
  assert.equal(V.feelText(ROW), "Mood: heartwarming. Genre: Comedy, Drama. From the 1990s.");
  const shuffled = { ...ROW, tags: [...ROW.tags].reverse(), score: 999, pop: 1000, ageRating: 18 };
  assert.equal(V.storyText(shuffled), V.storyText(ROW), "the order tags come in changes nothing");
  assert.equal(V.feelText(shuffled), V.feelText(ROW), "scores and ages are not in the text");
  assert.equal(V.storyText({ tags: [] }), "");
  assert.equal(V.feelText({ year: 1994, tags: [], genreIds: [] }), "", "an era alone isn't a feel");
  const both = `${V.storyText(ROW)} ${V.feelText(ROW)}`;
  assert.equal(V.titleText(ROW), both);
  assert.equal(V.titleText({ ...ROW, makers: ["Agnès Varda", " "] }), `${both} By Agnès Varda.`);
  assert.equal(V.titleText({ tags: [], makers: ["Agnès Varda"] }), "", "a name alone says nothing about a title");
  const row = V.textRowOf({ overview: "A story.", genre_ids: "[18]", creators_json: "[\"A B\"]", subgenre_lo: 0, subgenre_hi: 0 }, []);
  assert.equal(V.titleText(row), "A story. Genre: Drama. By A B.");
});

test("an overview cut at 280 characters loses the half word", () => {
  const long = `${"word ".repeat(55)}half`.slice(0, 279);
  assert.equal(V.wholeOverview(long).endsWith("word"), true);
  assert.equal(V.wholeOverview("Short one"), "Short one");
  const full = `${"word ".repeat(55)}end.`;
  assert.equal(V.wholeOverview(full), full, "a finished sentence stays");
});

test("descriptions: what is ruled out isn't searched for", () => {
  assert.equal(V.wantedText("cozy mystery without gore or jump scares, set in a village"), "cozy mystery, set in a village");
  assert.equal(V.wantedText("algo tierno sin violencia"), "algo tierno");
  assert.equal(V.wantedText("un film d'espionnage, pas de romance"), "un film d'espionnage");
  assert.equal(V.wantedText("no gore"), "no gore", "nothing else left: the whole text is kept");
  assert.equal(V.wantedText("snowy noir"), "snowy noir");
  assert.equal(V.wantedText("northern noir about nobles"), "northern noir about nobles", "words that only begin with no");
});

test("descriptions: words worth looking up", () => {
  assert.deepEqual(V.keywordTerms("I want a movie about a heist that goes wrong"), ["heist", "goes", "wrong"]);
  assert.deepEqual(V.keywordTerms("una película de atracos"), ["atracos"]);
  assert.deepEqual(V.keywordTerms("the a of"), []);
  assert.equal(V.keywordTerms("one two three four five six seven eight nine ten eleven twelve").length, 8);
});

test("a Vectorize filter only says what the D1 rules also say", () => {
  const f = (q) => V.vectorizeFilter(new URLSearchParams(q));
  assert.equal(f(""), null);
  assert.equal(f("minScore=700&genres=35&excludeKeywords=1"), null, "scores, genres and keywords stay with D1");
  assert.deepEqual(f("media=tv&isAnime=1"), { media: { $eq: "tv" }, anime: { $eq: true } });
  assert.deepEqual(f("decades=1980,2000"), { year: { $gte: 1980, $lte: 2009 } });
  assert.deepEqual(f("decades=1900,1950"), { year: { $lte: 1959 } });
  assert.deepEqual(f("decades=1990&yearMin=1995"), { year: { $gte: 1995, $lte: 1999 } });
  assert.deepEqual(f("languages=fr,es"), { lang: { $in: ["fr", "es"] } });
  assert.deepEqual(f("languages=other"), { lang: { $nin: ["en", "ja", "ko"] } });
  assert.equal(f("languages=other,en"), null);
  assert.deepEqual(f("runtimeMax=95"), { runtime: { $lte: 95 } });
});

test("matches: catalog IDs only", () => {
  assert.deepEqual(V.pksFromMatches([{ id: "movie:5" }, { id: "nope" }, {}, { id: "tv:5" }]), [10, 11]);
  assert.deepEqual(V.pksFromMatches(undefined), []);
});

test("For You taste centroids: Lean spec replay (send, cluster, rank, corroboration) and centroid math", () => {
  assert.equal(V.FORYOU_MAX_SEEDS, veraVectors.FORYOU_MAX_SEEDS);
  assert.equal(V.FORYOU_MAX_NEG, veraVectors.FORYOU_MAX_NEG);
  for (const c of spec.forYouSend) assert.equal(veraVectors.maySendForYou(c), c.send, JSON.stringify(c));
  for (const c of spec.forYouCluster) {
    assert.equal(V.pickCluster(c.sims), c.cluster, JSON.stringify(c));
  }
  for (const c of spec.forYouRank) {
    assert.equal(veraVectors.tasteRankScore(c.rank), c.score, JSON.stringify(c));
    assert.equal(veraVectors.tasteCorroboration(c.rank), c.bonus, JSON.stringify(c));
  }
  // excludeForYou replays all Lean fixture cases
  for (const c of spec.forYouExclude) {
    assert.deepEqual(V.excludeForYou(c.excluded, c.ranked), c.out, JSON.stringify(c));
  }
  // buildTasteCentroids splits dissimilar interests into separate centroids and applies Rocchio negative repulsion
  const axis = (dim, val = 1) => {
    const v = new Array(V.EMBED_DIMS).fill(0);
    v[dim] = val;
    return v;
  };
  const pos = [
    { pk: 10, w: 900, vector: axis(0) },
    { pk: 12, w: 700, vector: axis(1) },
    { pk: 14, w: 600, vector: axis(0) },
  ];
  const neg = [axis(2)];
  const centroids = V.buildTasteCentroids(pos, neg);
  assert.equal(centroids.length, 2, "two orthogonal interests form two centroids");
  assert.ok(centroids[0][0] > 0.9, "cluster 0 points along axis 0");
  assert.ok(centroids[0][2] < -0.1, "cluster 0 repels negative axis 2");
  assert.ok(centroids[1][1] > 0.9, "cluster 1 points along axis 1");
  // Safety: if negative repulsion would zero out a centroid, fall back cleanly to the unrepelled positive centroid
  const safe = V.buildTasteCentroids([{ pk: 20, w: 500, vector: axis(3) }], [axis(3)], { negBetaMilli: 1000 });
  assert.equal(safe.length, 1);
  assert.ok(V.validVector(safe[0]));
  assert.ok(safe[0][3] > 0.99);
});
