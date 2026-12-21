// The vector job: embeds what changed in a committed catalog snapshot, brings the idle Vectorize index up to
// date, checks it, and only then points the Worker at it. It runs after a catalog sync has succeeded and never
// touches D1, so a failure here leaves the daily sync and the last working index as they were.
//
// Two indexes (slots "a" and "b") take turns. `vectors/active.json` in R2 names the live one and keeps the one
// before it for a rollback. The order of steps is vera/proofs/CatalogVectorSpec.lean's, sections 6 and 7.
//
//   node tools/catalog-builder/vectors.mjs provision
//   node tools/catalog-builder/vectors.mjs plan     --db=catalog.sqlite --store=vectors.sqlite
//   node tools/catalog-builder/vectors.mjs embed    --db=… --store=… [--max-cost=0.50]
//   node tools/catalog-builder/vectors.mjs publish  --db=… --store=… --out=<dir> [--neighbors] [--expect-version=…]
//   node tools/catalog-builder/vectors.mjs status | rollback
//
// `embed`, `publish`, `status` and `rollback` need CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN
// (Workers AI: read, Vectorize: edit, R2: edit). See "Vector search" in tools/catalog-worker/README.md.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { titleId } from "../catalog-shared/taxonomy.mjs";
import {
  ACTIVE_MANIFEST_KEY,
  EMBED_DIMS,
  EMBED_MODEL,
  METADATA_INDEXES,
  TEMPLATE_VERSION,
  VECTOR_SCHEMA,
  VECTOR_TOP_K,
  activateManifest,
  beginBuild,
  buildSlot,
  documentInput,
  manifestUsable,
  mayActivate,
  rollbackManifest,
} from "../catalog-shared/vector.mjs";
import { cloudflareClient } from "./cloudflare-vectors.mjs";
import { writeShardedBlobs } from "./delta.mjs";
import { buildSemanticNeighbors } from "./semantic-neighbors.mjs";
import { checksumOf, embeddingPlan, openVectorStore, readSnapshot, slotTarget } from "./vector-store.mjs";

const EMBED_BATCH = 100;
const UPSERT_BATCH = 1000;
const DELETE_BATCH = 100;
const GET_BATCH = 20;
const SAMPLE = 40;
/** $ per million input tokens, https://developers.cloudflare.com/workers-ai/models/embeddinggemma-2/ (read 2026-12-13). */
const USD_PER_M_TOKENS = 0.0017;
/** The Worker keeps the manifest for a minute: until then it may still read the index that was live before. */
export const SETTLE_MS = 120000;

export const indexName = (slot) => `vera-titles-g2-${slot}`;
export const slotKey = (slot) => `vectors/slot-${slot}.json`;
const semanticPrefix = (slot) => `semantic/${slot}`;

const chunks = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const idOf = (pk) => titleId(pk & 1 ? "tv" : "movie", pk >> 1);
// About 4 characters a token for Latin text and 1 for Chinese, Japanese and Korean: an estimate, for the cost limit.
const tokensOf = (text) => Math.ceil(text.replace(/[぀-ヿ㐀-鿿가-힯]/g, "").length / 4)
  + (text.match(/[぀-ヿ㐀-鿿가-힯]/g) || []).length + 2;

// ============================================================================
// Embedding
// ============================================================================

export function planEmbeddings(store, snapshot) {
  const plan = embeddingPlan(snapshot.wanted, store.hashes());
  const tokens = plan.embed.reduce((n, pk) => n + tokensOf(documentInput(snapshot.wanted.get(pk).text)), 0);
  return { ...plan, tokens, usd: (tokens / 1e6) * USD_PER_M_TOKENS };
}

/**
 * Embeds what is new or changed and saves every batch as it arrives, so a run that stops goes on from there. One
 * batch failing doesn't stop the others; the run then fails as a whole, and the next one has only those left.
 * @param {(texts:string[]) => Promise<ArrayLike<number>[]>} embed
 */
export async function embedMissing(store, snapshot, { embed, maxUsd = 0.5, batchSize = EMBED_BATCH, concurrency = 1, log = () => {} }) {
  const plan = planEmbeddings(store, snapshot);
  if (plan.usd > maxUsd) {
    throw new Error(`Embedding ${plan.tokens} tokens would cost about $${plan.usd.toFixed(3)}, over the limit of $${maxUsd}.`);
  }
  const done = { embedded: 0, kept: plan.kept, dropped: plan.drop.length, batches: 0, tokens: plan.tokens, failed: [] };
  log(`${plan.embed.length} titles to embed, ${plan.kept} unchanged, ${plan.drop.length} gone`);
  if (plan.drop.length) store.dropVectors(plan.drop);
  const batches = chunks(plan.embed, batchSize);
  const workers = Math.max(1, Math.min(8, Number.isInteger(concurrency) ? concurrency : 1));
  let next = 0;
  async function runWorker() {
    while (next < batches.length) {
      const batch = batches[next++];
      const wanted = batch.map((pk) => ({ pk, ...snapshot.wanted.get(pk) }));
      done.batches += 1;
      try {
        const vectors = await embed(wanted.map((w) => documentInput(w.text)));
        if (!Array.isArray(vectors) || vectors.length !== wanted.length) {
          throw new Error(`${wanted.length} texts came back as ${vectors && vectors.length} vectors`);
        }
        store.saveVectors(wanted.map((w, i) => ({ pk: w.pk, hash: w.hash, values: vectors[i] })));
        done.embedded += wanted.length;
      } catch (err) {
        done.failed.push({ first: idOf(batch[0]), count: batch.length, error: err.message });
        log(`${batch.length} titles from ${idOf(batch[0])} failed: ${err.message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(workers, batches.length || 1) }, runWorker));
  return done;
}

// ============================================================================
// Publishing
// ============================================================================

class MutationTimeout extends Error {}

async function settled(index, mutationId, { pause, waitMs }) {
  if (!mutationId) return index.describe();
  for (let waited = 0; ; waited += 5000) {
    const info = await index.describe();
    if (info.processedUpToMutation === mutationId) return info;
    if (waited >= waitMs) throw new MutationTimeout(`Vectorize hadn't processed the last change after ${Math.round(waitMs / 1000)} s.`);
    await pause(5000);
  }
}

/**
 * An index and what the store says it holds can drift apart (a lost store, a batch Vectorize took and then
 * dropped). The counts show it; the IDs then say what to write again and what to remove.
 */
async function reconcile(store, index, slot, log) {
  const recorded = store.slotSigs(slot);
  const { vectorCount } = await index.describe();
  if (vectorCount === recorded.size) return [];
  const there = new Set();
  for await (const ids of index.listIds()) for (const id of ids) there.add(id);
  const missing = [...recorded.keys()].filter((pk) => !there.has(idOf(pk)));
  store.forgetSlot(slot, missing);
  const known = new Set([...recorded.keys()].map(idOf));
  const strays = [...there].filter((id) => !known.has(id));
  log(`${indexName(slot)}: ${vectorCount} vectors, ${recorded.size} on record; ${missing.length} to write again, ${strays.length} unknown`);
  return strays;
}

/** An even spread of `n` keys, the same ones every time for the same keys. */
const spread = (keys, n) => (keys.length <= n ? keys : Array.from({ length: n }, (_, i) => keys[Math.floor((i * keys.length) / n)]));

/**
 * Reads the index back. Every check asks the index itself, never the store's record of what was sent:
 * the count, every changed vector with its facts, the deleted IDs, and whether each sampled title comes first for
 * its own vector under a filter on all its own facts (a filter on a fact without a metadata index finds nothing).
 */
export async function verifyIndex(store, index, target, { written, deleted, snapshot, info, slot }) {
  const pks = [...target.keys()];
  const half = Math.floor(SAMPLE / 2);
  const sample = [...new Set([...spread(written, half), ...spread(pks, SAMPLE - Math.min(half, written.length))])];
  const checks = { countsMatch: info.vectorCount === target.size, samplesFound: sample.length > 0, deletedGone: true, selfFirst: sample.length > 0 };
  const cosine = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
  // A successful submission is not a successful replacement. Read pending
  // IDs even after a restart, including replacements with unchanged counts.
  const pending = new Set(written);
  for (const part of chunks([...new Set([...sample, ...written])], GET_BATCH * 4)) {
    const pages = await Promise.all(chunks(part, GET_BATCH).map((ids) => index.getByIds(ids.map(idOf))));
    const found = new Map(pages.flat().map((v) => [v.id, v]));
    const verified = [];
    const stale = [];
    for (const pk of part) {
      const got = found.get(idOf(pk));
      const facts = snapshot.titles.get(pk).metadata;
      const same = got && got.values?.length === EMBED_DIMS && cosine(store.vector(pk), got.values) > 0.999
        && Object.keys(facts).every((k) => got.metadata && got.metadata[k] === facts[k]);
      if (!same) stale.push(pk);
      else if (pending.has(pk)) verified.push({ pk, sig: target.get(pk) });
    }
    if (stale.length) {
      checks.samplesFound = false;
      store.forgetSlot(slot, stale);
    }
    if (verified.length) store.recordSlot(slot, verified);
  }
  for (const part of chunks(spread(deleted, 100), GET_BATCH)) {
    if ((await index.getByIds(part)).length) checks.deletedGone = false;
  }
  for (const pk of spread(sample, half)) {
    const facts = snapshot.titles.get(pk).metadata;
    const filter = Object.fromEntries(Object.entries(facts).map(([k, v]) => [k, typeof v === "number" ? { $gte: v, $lte: v } : { $eq: v }]));
    const { matches } = await index.query([...store.vector(pk)], { topK: VECTOR_TOP_K, filter });
    const self = matches.find((m) => m.id === idOf(pk));
    if (!self || self.score < matches[0].score - 0.002) checks.selfFirst = false;
  }
  return checks;
}

async function publishIndex(store, index, slot, snapshot, { pause, waitMs, log }) {
  // After a timeout the remote count may still be moving. Resume the wait
  // before deciding that a pending upload is missing or stale.
  const waitKey = `settling:${slot}`;
  const prior = store.state(waitKey);
  if (prior) {
    try {
      await settled(index, prior, { pause, waitMs });
    } catch (err) {
      if (!(err instanceof MutationTimeout)) throw err;
      // A dropped mutation or recreated index may never report that ID.
      // Rebuild the idle slot and verify every row against a new receipt.
      log(`${indexName(slot)}: previous mutation still missing, rewriting the entire slot.`);
      store.clearSlot(slot);
    }
    store.setState(waitKey, "");
  }
  const strays = await reconcile(store, index, slot, log);
  const target = slotTarget(snapshot, store.hashes());
  const have = store.slotSigs(slot);
  const pending = [...target.keys()].filter((pk) => have.get(pk) === "?" + target.get(pk));
  const write = [...target.keys()].filter((pk) => have.get(pk) !== target.get(pk) && have.get(pk) !== "?" + target.get(pk));
  const remove = [...have.keys()].filter((pk) => !target.has(pk));
  const wanted = new Set([...target.keys()].map(idOf));
  const strayIds = strays.filter((id) => !wanted.has(id));
  let last = null;
  for (const batch of chunks(write, UPSERT_BATCH)) {
    // Losing the response does not mean Vectorize rejected the write. Never
    // trust the old signature again, even if the title reverts on the next run.
    store.recordSlot(slot, batch.map((pk) => ({ pk, sig: "!" })));
    const answer = await index.upsert(batch.map((pk) => ({
      id: idOf(pk),
      values: Array.from(store.vector(pk), (v) => Math.round(v * 1e6) / 1e6),
      metadata: snapshot.titles.get(pk).metadata,
    })));
    last = answer.mutationId;
    // '?' makes the next run verify an interrupted batch before trusting it.
    store.recordSlot(slot, batch.map((pk) => ({ pk, sig: "?" + target.get(pk) })));
  }
  const gone = [...remove.map(idOf), ...strayIds];
  if (remove.length) store.recordSlot(slot, remove.map((pk) => ({ pk, sig: "!" })));
  for (const batch of chunks(gone, DELETE_BATCH)) last = (await index.deleteByIds(batch)).mutationId;
  store.forgetSlot(slot, remove);
  if (last) store.setState(waitKey, last);
  const info = await settled(index, last, { pause, waitMs });
  if (last) store.setState(waitKey, "");
  const checks = await verifyIndex(store, index, target, { slot, written: [...pending, ...write], deleted: gone, snapshot, info });
  log(`${indexName(slot)}: ${write.length} written, ${gone.length} removed, ${target.size} in all; ${JSON.stringify(checks)}`);
  return { checks, written: write.length, removed: gone.length, entry: { name: indexName(slot), count: target.size, checksum: checksumOf(target) } };
}

async function publishNeighbors(store, snapshot, blobs, { slot, outDir, generation, threads, log }) {
  const titles = [...slotTarget(snapshot, store.hashes()).keys()].map((pk) => ({ pk, vector: store.vector(pk) }));
  const startedAt = Date.now();
  const lists = await buildSemanticNeighbors(titles, { threads });
  const prefix = semanticPrefix(slot);
  rmSync(join(outDir, prefix), { recursive: true, force: true });
  const { manifest } = writeShardedBlobs(outDir, prefix, new Map([...lists].map(([pk, list]) => [idOf(pk), list])));
  // A shard the last list had and this one doesn't is written empty, or its old neighbours would stay.
  // Keep the inventory alongside the objects. A fresh vectors.sqlite knows
  // nothing about the previous contents of this R2 slot.
  const inventoryKey = `semantic/slot-${slot}.json`;
  const previous = await readJson(blobs, inventoryKey);
  const had = new Map(Object.entries(previous?.hashes ?? {}));
  if (previous && !previous.hashes) {
    // Old slot markers contained only the build ID.
    for (let i = 0; i < 4096; i++) had.set(`${prefix}/${i.toString(16).padStart(3, "0")}.json`, null);
  }
  for (const key of had.keys()) {
    if (!key.startsWith(prefix + "/") || !/^[a-f0-9]{3}\.json$/.test(key.slice(prefix.length + 1))) throw new Error("Invalid semantic shard key");
  }
  const files = new Map(Object.entries(manifest).map(([key, hash]) => [key, { hash, body: readFileSync(join(outDir, key), "utf8") }]));
  const empty = createHash("sha256").update("{}").digest("hex").slice(0, 16);
  for (const key of had.keys()) if (!files.has(key)) files.set(key, { hash: empty, body: "{}" });
  const changed = [...files].filter(([key, { hash }]) => had.get(key) !== hash);
  // An interrupted run may have touched any changed key, including a new
  // shard. Mark the whole batch unknown before the first write.
  for (const [key] of changed) had.set(key, null);
  await blobs.put(inventoryKey, JSON.stringify({ hashes: Object.fromEntries(had) }));
  for (const batch of chunks(changed, 8)) {
    await Promise.all(batch.map(([key, { body }]) => blobs.put(key, body)));
  }
  for (const [key, { body }] of spread(changed, 8)) {
    if (await blobs.get(key) !== body) throw new Error(`${key} doesn't read back as written.`);
  }
  await blobs.put(inventoryKey, JSON.stringify({ hashes: manifest }));
  log(`Semantic neighbours: ${lists.size} of ${titles.length} titles have some, ${changed.length} shards written, ${Math.round((Date.now() - startedAt) / 1000)} s`);
  return { slot, generation, titles: lists.size };
}

const readJson = async (blobs, key) => {
  const raw = await blobs.get(key);
  return raw ? JSON.parse(raw) : null;
};

/**
 * Brings the idle slot up to the snapshot and makes it live. Throws, with the live one untouched, when anything
 * fails or a check doesn't hold.
 */
export async function publishVectors({
  store, snapshot, cloud, outDir, neighbors = false, now = Date.now, pause = sleep, waitMs = 900000, threads, log = () => {},
}) {
  const { blobs } = cloud;
  const waiting = planEmbeddings(store, snapshot).embed.length;
  if (waiting) throw new Error(`${waiting} embeddings are missing: run "embed" first.`);

  const active = await readJson(blobs, ACTIVE_MANIFEST_KEY);
  const age = active ? now() - Date.parse(active.activatedAt) : Infinity;
  if (age < SETTLE_MS) throw new Error("The live index changed less than 2 minutes ago, and Workers may still read the other one. Try again shortly.");
  const slot = buildSlot(active);

  // From here the idle slot is neither the old index nor the new one, so a rollback must not offer it.
  const begun = beginBuild(active);
  if (begun !== active) await blobs.put(ACTIVE_MANIFEST_KEY, JSON.stringify(begun));

  // The store only speaks for a slot it wrote last. Otherwise every vector goes up again (nothing is embedded again).
  const remote = await readJson(blobs, slotKey(slot));
  const mine = store.state(`slot:${slot}`);
  if (!mine || !remote || remote.build !== mine) {
    log(`Slot ${slot} was last written by another store: writing all of it.`);
    store.clearSlot(slot);
    store.setState(`settling:${slot}`, "");
  }
  const build = `${snapshot.version}~${now()}`;
  await blobs.put(slotKey(slot), JSON.stringify({ build }));
  store.setState(`slot:${slot}`, build);

  const result = await publishIndex(store, cloud.index(indexName(slot)), slot, snapshot, { pause, waitMs, log });
  const coverageMilli = snapshot.titles.size ? Math.floor((1000 * result.entry.count) / snapshot.titles.size) : 0;
  const checks = { ...result.checks, coverageMilli };
  const report = { slot, checks, written: result.written, removed: result.removed };
  if (!mayActivate(checks)) throw Object.assign(new Error(`Not activated: ${JSON.stringify(checks)}`), { report });

  const generation = snapshot.version;
  const prevNeighbors = active ? active.neighbors ?? null : null;
  let list = manifestUsable(active) ? prevNeighbors : null;
  if (neighbors) {
    const other = prevNeighbors && prevNeighbors.slot === "a" ? "b" : "a";
    list = await publishNeighbors(store, snapshot, blobs, { slot: other, outDir, generation, threads, log });
  }

  const next = {
    schema: VECTOR_SCHEMA,
    generation,
    slot,
    model: EMBED_MODEL,
    template: TEMPLATE_VERSION,
    dims: EMBED_DIMS,
    coverageMilli,
    titles: snapshot.titles.size,
    index: result.entry,
    neighbors: list,
    activatedAt: new Date(now()).toISOString(),
  };
  const live = activateManifest(begun, next, checks);
  await blobs.put(ACTIVE_MANIFEST_KEY, JSON.stringify(live));
  const back = await readJson(blobs, ACTIVE_MANIFEST_KEY);
  if (JSON.stringify(back) !== JSON.stringify(live)) throw new Error("The manifest doesn't read back as written.");
  log(`Live: slot ${slot}, ${generation}, ${coverageMilli / 10}% of ${snapshot.titles.size} titles`);
  return { ...report, manifest: live };
}

/** Points the Worker back at the index before this one. Nothing is rebuilt. */
export async function rollbackVectors({ blobs, now = Date.now }) {
  const active = await readJson(blobs, ACTIVE_MANIFEST_KEY);
  if (!active || !active.previous) throw new Error("There is no earlier index to go back to.");
  const back = { ...rollbackManifest(active), activatedAt: new Date(now()).toISOString() };
  if (!manifestUsable(back)) {
    throw new Error(`The earlier index (${back.model}, template ${back.template}, ${back.dims} dims) doesn't match this code (${EMBED_MODEL}, template ${TEMPLATE_VERSION}, ${EMBED_DIMS} dims). Redeploy the matching Worker first and run rollback from that revision.`);
  }
  await blobs.put(ACTIVE_MANIFEST_KEY, JSON.stringify(back));
  return back;
}

// ============================================================================
// Command line
// ============================================================================

/** The commands that create both indexes. Vectorize only filters on facts indexed before vectors arrive. */
export function provisionCommands() {
  const out = [];
  for (const slot of ["a", "b"]) {
    const name = indexName(slot);
    out.push(`npx wrangler@4.154.0 vectorize create ${name} --dimensions=${EMBED_DIMS} --metric=cosine`);
    for (const [key, type] of Object.entries(METADATA_INDEXES)) {
      out.push(`npx wrangler@4.154.0 vectorize create-metadata-index ${name} --propertyName=${key} --type=${type}`);
    }
  }
  return out;
}

function parseArgs(argv) {
  const opts = { command: argv[0] || "", db: "", store: "", out: "", bucket: "vera-catalog-blobs", maxCost: 0.5, concurrency: 1, neighbors: false, expectVersion: "" };
  for (const arg of argv.slice(1)) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    if (!m) throw new Error(`Unknown argument: ${arg}`);
    const [, key, value = "true"] = m;
    if (key === "db" || key === "store" || key === "out") opts[key] = resolve(value);
    else if (key === "bucket") opts.bucket = value;
    else if (key === "expect-version") opts.expectVersion = value;
    else if (key === "neighbors") opts.neighbors = value === "true";
    else if (key === "max-cost" && Number.isFinite(Number(value)) && Number(value) >= 0) opts.maxCost = Number(value);
    else if (key === "concurrency" && Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 8) opts.concurrency = Number(value);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const log = (line) => console.log(line);
  const cloud = () => {
    const client = cloudflareClient({ accountId: (process.env.CLOUDFLARE_ACCOUNT_ID || "").trim(), token: (process.env.CLOUDFLARE_API_TOKEN || "").trim() });
    return { embed: client.embed, index: client.index, blobs: client.blobs(opts.bucket) };
  };
  if (opts.command === "provision") return log(provisionCommands().join("\n"));
  if (opts.command === "status") return log(JSON.stringify(await readJson(cloud().blobs, ACTIVE_MANIFEST_KEY), null, 2));
  if (opts.command === "rollback") return log(`Live again: ${JSON.stringify(await rollbackVectors({ blobs: cloud().blobs }))}`);
  if (!["plan", "embed", "publish"].includes(opts.command)) throw new Error("Commands: provision, plan, embed, publish, status, rollback.");
  if (!opts.db || !existsSync(opts.db) || !opts.store) throw new Error("--db=<catalog.sqlite> and --store=<vectors.sqlite> are needed.");

  const catalog = new DatabaseSync(opts.db, { readOnly: true });
  const snapshot = readSnapshot(catalog);
  catalog.close();
  if (opts.expectVersion && opts.expectVersion !== snapshot.version) {
    throw new Error(`The snapshot is ${snapshot.version}, but the live catalog is ${opts.expectVersion}.`);
  }
  const store = openVectorStore(opts.store);
  try {
    if (opts.command === "plan") {
      const plan = planEmbeddings(store, snapshot);
      return log(JSON.stringify({
        version: snapshot.version, titles: snapshot.titles.size, withoutText: snapshot.titles.size - snapshot.wanted.size,
        embed: plan.embed.length, keep: plan.kept, drop: plan.drop.length, tokens: plan.tokens, usd: Number(plan.usd.toFixed(4)),
      }, null, 2));
    }
    // Viewers' descriptions are embedded by Workers AI, so the published titles have to be too.
    store.claimProvider("workers-ai");
    if (opts.command === "embed") {
      const { failed, ...done } = await embedMissing(store, snapshot, { embed: cloud().embed, maxUsd: opts.maxCost, concurrency: opts.concurrency, log });
      log(JSON.stringify(done));
      if (failed.length) throw new Error(`${failed.length} batches failed. What worked is saved; run it again for the rest.`);
      return undefined;
    }
    if (opts.neighbors && !opts.out) throw new Error("--neighbors needs --out=<dir>.");
    if (opts.out) mkdirSync(opts.out, { recursive: true });
    return await publishVectors({ store, snapshot, cloud: cloud(), outDir: opts.out, neighbors: opts.neighbors, log });
  } finally {
    store.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
