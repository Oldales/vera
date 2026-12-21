// The vector job against in-memory Vectorize and R2, with made-up vectors: what it embeds, what it writes, when it
// refuses to go live. These are mocks: they say the job follows its rules, not that Cloudflare behaves like this.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { ACTIVE_MANIFEST_KEY, EMBED_DIMS, NEIGHBOUR_FLOOR, manifestUsable, normalizeVector } from "../../catalog-shared/vector.mjs";
import { shardOf } from "../../catalog-shared/taxonomy.mjs";
import { createVectorizeMock } from "../../catalog-worker/vectorize-mock.mjs";
import { cloudflareClient } from "../cloudflare-vectors.mjs";
import { buildSemanticNeighbors } from "../semantic-neighbors.mjs";
import { openVectorStore, packVector, readSnapshot, unpackVector } from "../vector-store.mjs";
import { SETTLE_MS, embedMissing, indexName, planEmbeddings, provisionCommands, publishVectors, rollbackVectors, slotKey } from "../vectors.mjs";

/** A made-up embedding: the same text always gives the same vector, and texts that share words come out alike. */
function fakeVector(text) {
  const v = new Float64Array(EMBED_DIMS);
  for (const word of text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
    let h = 2166136261;
    for (const c of word) h = Math.imul(h ^ c.codePointAt(0), 16777619) >>> 0;
    for (let i = 0; i < 24; i++) {
      h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0;
      v[h % EMBED_DIMS] += h & 1024 ? 1 : -1;
    }
  }
  return Array.from(v);
}

function catalogDb(rows, { version = "full-1", pending = [] } = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE titles (pk INTEGER PRIMARY KEY, id TEXT, media TEXT, year INTEGER, runtime INTEGER, lang TEXT,
      is_anime INTEGER, overview TEXT, genre_ids TEXT, subgenre_lo INTEGER, subgenre_hi INTEGER, score INTEGER, creators_json TEXT NOT NULL);
    CREATE TABLE title_tags (title_pk INTEGER, tag TEXT, source TEXT, weight INTEGER);
    CREATE TABLE pending_titles (pk INTEGER PRIMARY KEY, record TEXT NOT NULL);`);
  db.prepare("INSERT INTO meta VALUES ('catalog_version', ?)").run(version);
  const put = db.prepare("INSERT INTO titles VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)");
  const tag = db.prepare("INSERT INTO title_tags VALUES (?, ?, ?, 100)");
  for (const r of rows) {
    const media = r.media || "movie";
    const pk = r.n * 2 + (media === "tv" ? 1 : 0);
    put.run(pk, `${media}:${r.n}`, media, r.year ?? 2001, r.runtime ?? 100, r.lang ?? "en", r.anime ? 1 : 0, r.overview ?? null,
      JSON.stringify(r.genres ?? [18]), r.score ?? 700, JSON.stringify(r.makers ?? []));
    for (const t of r.tags || []) tag.run(pk, t, "tmdb");
  }
  for (const n of pending) db.prepare("INSERT INTO pending_titles VALUES (?, '{}')").run(n * 2);
  return db;
}

const ROWS = [
  { n: 1, overview: "A lighthouse keeper finds a whale and learns to sing again by the sea.", tags: ["whale", "melancholic"] },
  { n: 2, overview: "Two thieves plan one last robbery of a museum in Paris.", tags: ["heist", "playful"], genres: [80] },
  { n: 3, overview: "A robot raises a human child on an empty world.", tags: ["robot", "tender"], genres: [878] },
  { n: 4, media: "tv", overview: "A lighthouse keeper and a whale, in eight parts by the sea.", tags: ["whale", "melancholic"], year: 2015 },
  { n: 5, overview: "", tags: [], genres: [] },
];
// Enough that one title without a text keeps the coverage over 90%.
const MANY = [...ROWS, ...Array.from({ length: 20 }, (_, i) => ({
  n: 100 + i, media: i % 3 ? "movie" : "tv", overview: `Story number ${i} about the ${["sea", "city", "moon"][i % 3]} and a stranger called N${i}.`,
  tags: [["whale", "heist", "robot"][i % 3], "tense"], year: 1980 + i,
}))];

function memoryCloud() {
  const indexes = new Map();
  const objects = new Map();
  const embedded = [];
  return {
    indexes, objects, embedded,
    embed: async (texts) => { embedded.push(...texts); return texts.map(fakeVector); },
    index(name) {
      if (!indexes.has(name)) indexes.set(name, createVectorizeMock());
      return indexes.get(name);
    },
    blobs: {
      get: async (key) => objects.get(key) ?? null,
      put: async (key, body) => { objects.set(key, body); },
    },
    active: () => JSON.parse(objects.get(ACTIVE_MANIFEST_KEY) ?? "null"),
  };
}

const noWait = async () => {};

/** One whole run: embed, then publish. `clock` moves on well past the settling time after each. */
function runner(cloud, store = openVectorStore()) {
  const clock = { t: Date.parse("2026-12-12T12:00:00Z") };
  const outDir = mkdtempSync(join(tmpdir(), "vera-vectors-"));
  return {
    cloud, store, clock, outDir,
    async embed(rows, opts = {}) {
      return embedMissing(store, readSnapshot(catalogDb(rows, opts)), { embed: opts.embed || cloud.embed, batchSize: opts.batchSize });
    },
    async publish(rows, opts = {}) {
      clock.t += SETTLE_MS + 1;
      return publishVectors({
        store, snapshot: readSnapshot(catalogDb(rows, opts)), cloud: opts.cloud || cloud, outDir, neighbors: !!opts.neighbors,
        now: () => clock.t, pause: opts.pause ?? noWait, waitMs: opts.waitMs, threads: 1,
      });
    },
    async run(rows, opts = {}) {
      const embedded = await this.embed(rows, opts);
      assert.deepEqual(embedded.failed, []);
      return { embedded, published: await this.publish(rows, opts) };
    },
    done() { store.close(); rmSync(outDir, { recursive: true, force: true }); },
  };
}

test("16-bit vectors keep every cosine within 0.0001", () => {
  let worst = 0;
  const list = Array.from({ length: 40 }, (_, i) => normalizeVector(fakeVector(`title ${i} with a story about thing ${i * 7} and ${i % 5}`)));
  const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
  const packed = list.map((v) => unpackVector(packVector(v)));
  for (let i = 0; i < list.length; i++) {
    for (let j = 0; j < list.length; j++) worst = Math.max(worst, Math.abs(dot(list[i], list[j]) - dot(packed[i], packed[j])));
  }
  assert.ok(worst < 1e-4, `worst ${worst}`);
  assert.equal(packVector(list[0]).byteLength, EMBED_DIMS * 2);
});

test("the snapshot is what D1 holds: queued titles are left out, and empty texts have no vector", () => {
  const snapshot = readSnapshot(catalogDb([...ROWS, { n: 6, overview: "", genres: [35] }, { n: 7, overview: "", genres: [], makers: ["Ada B."] }], { pending: [77] }));
  assert.equal(snapshot.titles.has(154), false);
  assert.equal(snapshot.titles.has(10), true);
  assert.equal(snapshot.wanted.has(10), false, "no overview, no tags, no genre: no text");
  assert.equal(snapshot.wanted.has(12), true, "a genre still says something");
  assert.equal(snapshot.wanted.has(14), false, "a name alone says nothing about the title");
  assert.throws(() => readSnapshot((() => { const db = catalogDb(ROWS); db.exec("DELETE FROM meta"); return db; })()), /catalog_version/);
});

test("only changed texts are embedded again; a new score, year or runtime costs nothing", async () => {
  const r = runner(memoryCloud());
  const first = await r.run(MANY);
  assert.equal(first.embedded.embedded, MANY.length - 1);
  assert.equal(first.published.written, MANY.length - 1);

  const scored = MANY.map((t) => ({ ...t, score: 999 }));
  r.cloud.embedded.length = 0;
  assert.equal((await r.run(scored, { version: "daily-2" })).embedded.embedded, 0);
  assert.equal(r.cloud.embedded.length, 0);

  // Slots a and b both hold everything now. A runtime is a fact in the index, not in the text.
  const longer = MANY.map((t) => (t.n === 2 ? { ...t, runtime: 101 } : t));
  const meta = await r.run(longer, { version: "daily-3" });
  assert.equal(meta.embedded.embedded, 0);
  assert.equal(meta.published.written, 1, "its vector goes up again with the new fact");
  assert.equal(r.cloud.index(indexName("a")).store.get("movie:2").metadata.runtime, 101);

  const told = MANY.map((t) => (t.n === 2 ? { ...t, overview: "Three thieves plan a robbery of a casino." } : t));
  const text = await r.run(told, { version: "daily-4" });
  assert.equal(text.embedded.embedded, 1);

  const signed = told.map((t) => (t.n === 3 ? { ...t, makers: ["Ada B."] } : t));
  const makers = await r.run(signed, { version: "daily-5" });
  assert.equal(makers.embedded.embedded, 1, "who made it is part of the text");
  assert.match(r.cloud.embedded.at(-1), /By Ada B\.\.?$/);
  r.done();
});

test("a deleted title leaves the store and both slots in turn", async () => {
  const r = runner(memoryCloud());
  await r.run(MANY);
  await r.run(MANY, { version: "daily-2" });
  const less = MANY.filter((t) => t.n !== 1);
  const { embedded, published } = await r.run(less, { version: "daily-3" });
  assert.equal(embedded.dropped, 1);
  assert.equal(published.removed, 1);
  assert.equal(r.cloud.index(indexName(published.slot)).store.has("movie:1"), false);
  assert.equal(r.cloud.index(indexName("b")).store.has("movie:1"), true, "the one kept for a rollback is as it was");
  await r.run(less, { version: "daily-4" });
  assert.equal(r.cloud.index(indexName("b")).store.has("movie:1"), false);
  r.done();
});

test("a failed batch is the only one tried again, and nothing is published without it", async () => {
  const r = runner(memoryCloud());
  let calls = 0;
  const flaky = async (texts) => { calls += 1; if (calls === 2) throw new Error("503"); return texts.map(fakeVector); };
  const first = await r.embed(MANY, { embed: flaky, batchSize: 5 });
  assert.equal(first.failed.length, 1);
  assert.equal(first.failed[0].count, 5);
  await assert.rejects(r.publish(MANY), /5 embeddings are missing/);
  assert.equal(r.cloud.objects.size, 0, "nothing was written");
  const second = await r.embed(MANY, { batchSize: 5 });
  assert.equal(second.embedded, 5);
  await r.publish(MANY);
  r.done();
});

test("bad vectors never reach the store", async () => {
  const r = runner(memoryCloud());
  const bad = [
    ["too short", (t) => t.map(() => [1, 2, 3])],
    ["a NaN", (t) => t.map((x) => { const v = fakeVector(x); v[5] = NaN; return v; })],
    ["all zero", (t) => t.map(() => new Array(EMBED_DIMS).fill(0))],
    ["one missing", (t) => t.slice(1).map(fakeVector)],
  ];
  for (const [what, make] of bad) {
    const out = await r.embed(MANY, { embed: async (t) => make(t) });
    assert.equal(out.embedded, 0, what);
    assert.ok(out.failed.length, what);
    assert.equal(r.store.hashes().size, 0, what);
  }
  r.done();
});

test("the cost limit stops a run before its first call", async () => {
  const cloud = memoryCloud();
  const store = openVectorStore();
  await assert.rejects(embedMissing(store, readSnapshot(catalogDb(MANY)), { embed: cloud.embed, maxUsd: 0.0000001 }), /over the limit/);
  assert.equal(cloud.embedded.length, 0);
  store.close();
});

test("the live slot is never written to, and a rollback goes back without rebuilding", async () => {
  const r = runner(memoryCloud());
  await r.run(MANY);
  const one = r.cloud.active();
  assert.equal(one.slot, "a");
  assert.ok(manifestUsable(one));
  const before = [...r.cloud.index(indexName("a")).store.keys()];
  await r.run(MANY.slice(0, 24), { version: "daily-2" });
  const two = r.cloud.active();
  assert.equal(two.slot, "b");
  assert.equal(two.previous.generation, "full-1");
  assert.deepEqual([...r.cloud.index(indexName("a")).store.keys()], before);

  const back = await rollbackVectors({ blobs: r.cloud.blobs, now: () => r.clock.t });
  assert.equal(back.generation, "full-1");
  assert.equal(r.cloud.active().previous.generation, "daily-2");
  await assert.rejects(rollbackVectors({ blobs: memoryCloud().blobs }), /no earlier index/);
  r.done();
});

test("model changes refuse incompatible rollbacks and never carry old neighbour shards forward", async () => {
  const r = runner(memoryCloud());
  const oldBge = {
    schema: 1, generation: "bge-1", slot: "a", model: "@cf/baai/bge-m3", template: 1, dims: 1024,
    coverageMilli: 1000, titles: MANY.length,
    index: { name: "vera-titles-a", count: MANY.length - 1, checksum: "old" },
    neighbors: { slot: "a", generation: "bge-1", titles: 10 },
    activatedAt: new Date(r.clock.t - 600000).toISOString(),
  };
  await r.cloud.blobs.put(ACTIVE_MANIFEST_KEY, JSON.stringify(oldBge));
  await r.run(MANY, { version: "g2-1" });
  const live = r.cloud.active();
  assert.equal(live.slot, "b");
  assert.equal(live.neighbors, null, "publishing across models without --neighbors must drop old model shards");
  assert.equal(live.previous.model, "@cf/baai/bge-m3");
  await assert.rejects(rollbackVectors({ blobs: r.cloud.blobs, now: () => r.clock.t }), /doesn't match this code/);
  assert.equal(r.cloud.active().generation, "g2-1", "refused rollback leaves the live manifest intact");
  r.done();

  // Publishing across models WITH --neighbors must write to the other R2 slot, leaving the old live slot untouched.
  const r2 = runner(memoryCloud());
  await r2.cloud.blobs.put(ACTIVE_MANIFEST_KEY, JSON.stringify(oldBge));
  await r2.cloud.blobs.put("semantic/a/000.json", '{"old":"bge"}');
  await r2.run(MANY, { version: "g2-2", neighbors: true });
  assert.equal(r2.cloud.active().neighbors.slot, "b", "cross-model publish writes neighbors to the idle R2 slot");
  assert.equal(await r2.cloud.blobs.get("semantic/a/000.json"), '{"old":"bge"}', "old live neighbor slot stays untouched");
  r2.done();
});

test("a build that stops half way leaves the live index, is not offered for a rollback, and goes on next time", async () => {
  const r = runner(memoryCloud());
  await r.run(MANY);
  await r.run(MANY, { version: "daily-2" });
  const changed = MANY.map((t) => ({ ...t, overview: t.overview && `${t.overview} Retold.` }));
  await r.embed(changed, { version: "daily-3" });
  const index = r.cloud.index(indexName("a"));
  const { upsert, getByIds } = index;
  let upserts = 0;
  index.upsert = async (list) => { upserts += list.length; return upsert(list); };
  index.getByIds = async () => { throw new Error("gone"); };
  await assert.rejects(r.publish(changed, { version: "daily-3" }), /gone/);
  assert.equal(upserts, MANY.length - 1, "control: the first try wrote them all");
  const during = r.cloud.active();
  assert.equal(during.slot, "b");
  assert.equal(during.generation, "daily-2");
  assert.equal(during.previous, null);
  await assert.rejects(rollbackVectors({ blobs: r.cloud.blobs }), /no earlier index/);

  index.getByIds = getByIds;
  upserts = 0;
  const { manifest } = await r.publish(changed, { version: "daily-3" });
  assert.equal(upserts, 0, "what the first try wrote isn't written again");
  assert.equal(manifest.slot, "a");
  assert.equal(manifest.generation, "daily-3");
  r.done();
});

test("losing the reply to an accepted replacement cannot hide a reverted title", async () => {
  const r = runner(memoryCloud());
  await r.run(MANY);
  await r.run(MANY, { version: "daily-2" });
  const index = r.cloud.index(indexName("a"));
  const upsert = index.upsert;
  const old = index.store.get("movie:1");
  index.upsert = async (batch) => { await upsert(batch); throw new Error("lost reply"); };
  const changed = MANY.map((t) => t.n === 1 ? { ...t, overview: "A different story on Mars" } : t);
  await assert.rejects(r.run(changed), /lost reply/);
  assert.notDeepEqual(index.store.get("movie:1"), old);
  index.upsert = upsert;
  const { published } = await r.run(MANY);
  assert.equal(published.written, 1);
  assert.deepEqual(index.store.get("movie:1"), old);
  r.done();
});

test("a retry after a settle timeout waits before reconciling the incomplete count", async () => {
  const r = runner(memoryCloud());
  const index = r.cloud.index(indexName("a"));
  const describe = index.describe;
  index.describe = async () => ({ vectorCount: 0, processedUpToMutation: "0" });
  await assert.rejects(r.run(MANY, { waitMs: 0 }), /hadn't processed/);
  let waits = 0;
  const report = await r.publish(MANY, { pause: async () => { waits++; index.describe = describe; } });
  assert.equal(waits, 1);
  assert.equal(report.written, 0);
  assert.equal(report.checks.countsMatch, true);
  r.done();
});

test("a lost mutation receipt cannot wedge an idle slot across retries", async () => {
  const r = runner(memoryCloud());
  const index = r.cloud.index(indexName("a"));
  const upsert = index.upsert;
  index.upsert = async (batch) => { await upsert(batch); return { mutationId: "never-processed" }; };
  await assert.rejects(r.run(MANY, { waitMs: 0 }), /hadn't processed/);
  assert.equal(r.cloud.active(), null);
  index.upsert = upsert;
  const report = await r.publish(MANY, { waitMs: 0 });
  assert.equal(report.written, MANY.length - 1);
  assert.equal(report.checks.samplesFound, true);
  assert.equal(r.store.state("settling:a"), "");
  r.done();
});

test("a title returning after an unacknowledged delete is written again", async () => {
  const r = runner(memoryCloud());
  await r.run(MANY);
  await r.run(MANY, { version: "daily-2" });
  const index = r.cloud.index(indexName("a"));
  const { upsert, deleteByIds } = index;
  let queued;
  index.deleteByIds = async (ids) => { queued = ids; throw new Error("lost delete reply"); };
  await assert.rejects(r.run(MANY.filter((t) => t.n !== 1)), /lost delete reply/);
  assert.deepEqual(queued, ["movie:1"]);
  index.upsert = async (batch) => { await deleteByIds(queued); return upsert(batch); };
  const { published } = await r.run(MANY);
  assert.equal(published.written, 1);
  assert.equal(index.store.has("movie:1"), true);
  r.done();
});

test("an accepted but stale same-ID replacement gets sent again on retry", async () => {
  const r = runner(memoryCloud());
  await r.run(MANY);
  await r.run(MANY, { version: "daily-2" });
  const changed = MANY.map((row) => row.n === 1 ? { ...row, overview: "New story about a village on Mars" } : row);
  const index = r.cloud.index(indexName("a"));
  const old = index.store.get("movie:1");
  const writes = [];
  const upsert = index.upsert;
  index.upsert = async (batch) => {
    writes.push(batch.map((v) => v.id));
    const result = await upsert(batch);
    if (writes.length === 1) index.store.set("movie:1", old);
    return result;
  };
  await assert.rejects(r.run(changed, { version: "daily-3" }), /"samplesFound":false/);
  assert.equal(r.cloud.active().generation, "daily-2");
  await r.publish(changed, { version: "daily-3" });
  assert.deepEqual(writes, [["movie:1"], ["movie:1"]]);
  assert.equal(r.cloud.active().generation, "daily-3");
  r.done();
});

test("an index that doesn't read back as written never goes live", async () => {
  const cases = {
    "vectors missing from the count": (index) => { const d = index.describe; index.describe = async () => ({ ...(await d()), vectorCount: 3 }); },
    "another vector under the ID": (index) => { const g = index.getByIds; index.getByIds = async (ids) => (await g(ids)).map((v) => ({ ...v, values: fakeVector("something else") })); },
    "facts lost": (index) => { const g = index.getByIds; index.getByIds = async (ids) => (await g(ids)).map(({ metadata, ...v }) => v); },
    "filters finding nothing": (index) => { const q = index.query; index.query = async (v, o) => (o.filter ? { count: 0, matches: [] } : q(v, o)); },
  };
  for (const [what, breakIt] of Object.entries(cases)) {
    const r = runner(memoryCloud());
    await r.run(MANY);
    await r.embed(MANY, { version: "daily-2" });
    breakIt(r.cloud.index(indexName("b")));
    await assert.rejects(r.publish(MANY, { version: "daily-2" }), /Not activated/, what);
    assert.equal(r.cloud.active().generation, "full-1", what);
    r.done();
  }
  // A delete that Vectorize reports done but hasn't made.
  const r = runner(memoryCloud());
  await r.run(MANY);
  await r.run(MANY, { version: "daily-2" });
  const a = r.cloud.index(indexName("a"));
  const gone = MANY.filter((t) => t.n !== 1);
  a.deleteByIds = async () => ({ mutationId: (await a.describe()).processedUpToMutation });
  await r.embed(gone, { version: "daily-3" });
  await assert.rejects(r.publish(gone, { version: "daily-3" }), /"deletedGone":false/);
  assert.equal(r.cloud.active().generation, "daily-2");
  r.done();
});

test("too few titles with a vector: refused", async () => {
  const r = runner(memoryCloud());
  const rows = [...MANY, ...Array.from({ length: 5 }, (_, i) => ({ n: 500 + i, overview: "", genres: [] }))];
  await r.embed(rows);
  await assert.rejects(r.publish(rows), /"coverageMilli":800/);
  assert.equal(r.cloud.active(), null);
  r.done();
});

test("a change that isn't processed in time stops the run", async () => {
  const r = runner(memoryCloud());
  await r.embed(MANY);
  const index = r.cloud.index(indexName("a"));
  const d = index.describe;
  index.describe = async () => ({ ...(await d()), processedUpToMutation: "older" });
  await assert.rejects(r.publish(MANY), /hadn't processed/);
  assert.equal(r.cloud.active(), null);
  r.done();
});

test("no build starts while Workers may still read the slot it would write", async () => {
  const r = runner(memoryCloud());
  await r.run(MANY);
  r.clock.t -= SETTLE_MS;
  await assert.rejects(r.publish(MANY), /less than 2 minutes ago/);
  r.done();
});

test("a lost or older store writes its slot again without embedding for the index, and drifted IDs are put right", async () => {
  const cloud = memoryCloud();
  const r = runner(cloud);
  await r.run(MANY);
  // The same embeddings in a store that never saw slot a or b: everything goes up again.
  const other = runner(cloud);
  other.clock.t = r.clock.t;
  await other.embed(MANY, { version: "daily-2" });
  const { published } = { published: await other.publish(MANY, { version: "daily-2" }) };
  assert.equal(published.written, MANY.length - 1);

  // Slot a loses a vector and gains a stranger behind the job's back.
  const a = cloud.index(indexName("a"));
  r.clock.t = other.clock.t;
  a.store.delete("movie:2");
  a.store.delete("movie:3");
  a.store.set("movie:999", { id: "movie:999", values: normalizeVector(fakeVector("stray")), metadata: {} });
  const fixed = await r.publish(MANY, { version: "daily-3" });
  assert.equal(fixed.slot, "a");
  assert.equal(a.store.has("movie:2"), true);
  assert.equal(a.store.has("movie:999"), false);
  assert.ok(cloud.objects.has(slotKey("a")));
  r.done();
  other.done();
});

test("one store never mixes providers", () => {
  const store = openVectorStore();
  store.claimProvider("local");
  assert.throws(() => store.claimProvider("workers-ai"), /its own file/);
  store.close();
});

test("semantic neighbours: close ones only, never itself, other media apart, the same over one thread or three", async () => {
  const unit = (pairs) => { const v = new Float32Array(EMBED_DIMS); for (const [i, x] of pairs) v[i] = x; return normalizeVector(v); };
  const at = (c, axis) => unit([[0, c], [axis, Math.sqrt(1 - c * c)]]);
  const titles = [
    { pk: 2, vector: at(1, 1) },
    { pk: 4, vector: at(0.95, 2) },
    { pk: 6, vector: at((NEIGHBOUR_FLOOR + 20) / 1000, 3) },
    { pk: 8, vector: at((NEIGHBOUR_FLOOR - 20) / 1000, 4) }, // no closer than chance
    { pk: 11, vector: at(0.9, 5) }, // a series
  ];
  const one = await buildSemanticNeighbors(titles, { threads: 1 });
  assert.deepEqual(one.get(2).map((n) => n.pk), [4, 11, 6]);
  assert.ok(one.get(2)[0].sim > one.get(2)[1].sim);
  for (const [pk, list] of one) assert.ok(!list.some((n) => n.pk === pk));
  assert.deepEqual([...(await buildSemanticNeighbors(titles.slice().reverse(), { threads: 3 }))], [...one]);
  const crowd = Array.from({ length: 40 }, (_, i) => ({ pk: (i + 1) * 2 + (i % 2), vector: at(0.99, i + 6) }));
  const list = (await buildSemanticNeighbors(crowd, { threads: 2 })).get(2);
  assert.equal(list.filter((n) => n.pk % 2 === 0).length, 18);
  assert.equal(list.filter((n) => n.pk % 2 === 1).length, 6);
  assert.deepEqual(list.map((n) => n.pk), [...list].sort((a, b) => b.sim - a.sim || a.pk - b.pk).map((n) => n.pk));
});

test("the neighbour list goes to the slot that isn't live, and old shards are emptied", async () => {
  const r = runner(memoryCloud());
  await r.run(MANY, { neighbors: true });
  const one = r.cloud.active();
  assert.deepEqual({ slot: one.neighbors.slot, generation: one.neighbors.generation }, { slot: "a", generation: "full-1" });
  const key = `semantic/a/${shardOf("movie:1")}.json`;
  assert.deepEqual(JSON.parse(r.cloud.objects.get(key))["movie:1"].map((n) => n.pk), [9], "the lighthouse series");

  await r.run(MANY, { version: "daily-2" });
  assert.deepEqual(r.cloud.active().neighbors, one.neighbors, "a daily run keeps the list");
  await r.run(MANY, { version: "full-3", neighbors: true });
  assert.equal(r.cloud.active().neighbors.slot, "b");
  assert.equal(r.cloud.active().previous.neighbors.slot, "a");

  // Slot a comes round again without the two lighthouses and with a fresh store.
  const fresh = runner(r.cloud);
  fresh.clock.t = r.clock.t;
  await fresh.run(MANY.filter((t) => t.n !== 1), { version: "full-4", neighbors: true });
  fresh.done();
  assert.equal(r.cloud.active().neighbors.slot, "a");
  assert.equal(JSON.parse(r.cloud.objects.get(key))["movie:1"], undefined);
  r.done();
});

test("the REST client tries 429 and 5xx again, passes 4xx on, and keeps the token out of its errors", async () => {
  const calls = [];
  const answers = [[500, "busy"], [429, "slow"], [200, JSON.stringify({ success: true, result: { data: [{ index: 0, embedding: [1] }] } })]];
  const client = cloudflareClient({
    accountId: "acc", token: "secret-token", pause: noWait,
    fetchImpl: async (url, init) => { calls.push({ url, init }); const [status, body] = answers.shift(); return new Response(body, { status }); },
  });
  assert.deepEqual(await client.embed(["x"]), [[1]]);
  assert.equal(calls.length, 3);
  assert.match(calls[0].url, /\/accounts\/acc\/ai\/run\/@cf\/google\/embeddinggemma-2$/);
  assert.deepEqual(JSON.parse(calls[0].init.body), { input: ["x"] });
  answers.push([403, "no"]);
  const err = await client.index("vera-titles-g2-a").describe().then(() => null, (e) => e);
  assert.match(err.message, /403/);
  assert.ok(!err.message.includes("secret-token"));
  assert.equal(calls.length, 4);
  answers.push([404, "none"]);
  assert.equal(await client.blobs("b").get("vectors/active.json"), null);
  assert.throws(() => cloudflareClient({ accountId: "", token: "x" }), /needed/);
});

test("every index gets its metadata indexes when it is made", () => {
  const lines = provisionCommands();
  assert.equal(lines.filter((l) => l.includes("vectorize create ")).length, 2);
  assert.equal(lines.filter((l) => l.includes("create-metadata-index")).length, 10);
  assert.ok(lines[0].includes("vera-titles-g2-a --dimensions=768 --metric=cosine"));
});

test("the plan counts without changing anything", async () => {
  const store = openVectorStore();
  const snapshot = readSnapshot(catalogDb(MANY));
  const plan = planEmbeddings(store, snapshot);
  assert.equal(plan.embed.length, MANY.length - 1);
  assert.ok(plan.usd > 0 && plan.usd < 0.001);
  assert.equal(store.hashes().size, 0);
  store.close();
});
