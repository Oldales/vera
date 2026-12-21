// The pilot's whole back end on this computer: the frozen sample, local vectors, the real vector job and the
// real Worker. Only D1, R2, Vectorize and Workers AI are stood in for (SQLite, a map, exact cosine, the local model).

import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ACTIVE_MANIFEST_KEY } from "../catalog-shared/vector.mjs";
import { openVectorStore, readSnapshot } from "../catalog-builder/vector-store.mjs";
import { embedMissing, indexName, publishVectors } from "../catalog-builder/vectors.mjs";
import { createR2Mock } from "../catalog-worker/d1-mock.mjs";
import { createVectorizeMock } from "../catalog-worker/vectorize-mock.mjs";
import worker from "../catalog-worker/worker.js";
import { localCatalog, readSample } from "./local-catalog.mjs";

/**
 * @returns {{sample, d1, store, snapshot, env, timing, ask(path, body?) → {status, json, ms}}}
 * `work` keeps catalog.sqlite (rebuilt each time) and vectors.sqlite (kept: a second run embeds nothing).
 */
export async function openPilot({ work, embedder, log = () => {} }) {
  mkdirSync(work, { recursive: true });
  const sample = readSample();
  const catalogPath = join(work, "catalog.sqlite");
  if (existsSync(catalogPath)) rmSync(catalogPath);
  const d1 = localCatalog(sample, catalogPath);

  const store = openVectorStore(join(work, "vectors.sqlite"));
  store.claimProvider("local");
  const snapshot = readSnapshot(d1.db);
  const timing = {};
  let at = performance.now();
  const before = embedder.tokens();
  const embedded = await embedMissing(store, snapshot, { embed: embedder.embed, log });
  timing.embed = { ms: Math.round(performance.now() - at), vectors: embedded.embedded, tokens: embedder.tokens() - before };
  if (embedded.failed.length) throw new Error(`${embedded.failed.length} embedding batches failed`);

  // The stand-in indexes start empty every time, so the job writes all of them.
  for (const slot of ["a", "b"]) {
    store.clearSlot(slot);
    store.setState(`slot:${slot}`, "");
  }
  const indexes = new Map();
  const r2 = createR2Mock();
  const cloud = {
    index(name) {
      if (!indexes.has(name)) indexes.set(name, createVectorizeMock());
      return indexes.get(name);
    },
    blobs: { get: async (key) => r2.store.get(key) ?? null, put: r2.put },
  };
  at = performance.now();
  const published = await publishVectors({ store, snapshot, cloud, outDir: join(work, "semantic"), neighbors: true, log });
  timing.publish = { ms: Math.round(performance.now() - at) };
  const { slot } = JSON.parse(r2.store.get(ACTIVE_MANIFEST_KEY));

  const env = {
    DB: d1,
    BLOBS: r2,
    AI: {
      run: async (_model, payload) => ({
        data: (await embedder.embed(payload.input)).map((embedding, index) => ({ index, embedding })),
      }),
    },
    MOOD_LIMIT: { limit: async () => ({ success: true }) },
    [`VEC_TITLES_${slot.toUpperCase()}`]: cloud.index(indexName(slot)),
    VECTOR_MOODS: "1",
    SEMANTIC_NEIGHBORS: "1",
    VECTOR_DAILY_CAP: "100000",
  };
  const ask = async (path, body) => {
    const started = performance.now();
    const res = await worker.fetch(new Request(`https://catalog.local${path}`, body === undefined ? {} : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }), env, { waitUntil() {} });
    const json = await res.json();
    return { status: res.status, json, ms: performance.now() - started };
  };
  return {
    sample, d1, store, snapshot, env, timing, published, ask,
    index: cloud.index(indexName(slot)),
    close() { d1.close(); store.close(); },
  };
}
