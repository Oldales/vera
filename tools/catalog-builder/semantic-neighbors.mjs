// Titles whose vectors are alike, worked out offline from the saved ones: exact cosines over the whole catalog,
// spread over threads. No text leaves the machine and nothing is embedded here.
// `semanticSim` (vera/proofs/CatalogVectorSpec.lean, section 9) decides what counts.

import { availableParallelism } from "node:os";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { EMBED_DIMS, semanticSim } from "../catalog-shared/vector.mjs";

export const SAME_MEDIA_K = 18;
export const CROSS_MEDIA_K = 6;

/** The best `k` so far, most alike first and by pk among equals. */
function keepBest(list, k, pk, sim) {
  if (list.length === k) {
    const worst = list[k - 1];
    if (sim < worst.sim || (sim === worst.sim && pk > worst.pk)) return;
  }
  let at = list.length;
  while (at > 0 && (list[at - 1].sim < sim || (list[at - 1].sim === sim && list[at - 1].pk > pk))) at -= 1;
  list.splice(at, 0, { pk, sim });
  if (list.length > k) list.pop();
}

function dot(m, a, b) {
  let x = a * EMBED_DIMS;
  let y = b * EMBED_DIMS;
  const end = x + EMBED_DIMS;
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
  for (; x < end; x += 4, y += 4) {
    s0 += m[x] * m[y];
    s1 += m[x + 1] * m[y + 1];
    s2 += m[x + 2] * m[y + 2];
    s3 += m[x + 3] * m[y + 3];
  }
  return s0 + s1 + s2 + s3;
}

const milli = (cosine) => Math.max(0, Math.floor(cosine * 1000 + 1e-6));

/** The neighbours of every `step`-th title from `from`. */
function neighboursOf({ pks, vectors }, from, step) {
  const out = [];
  for (let i = from; i < pks.length; i += step) {
    const tv = pks[i] & 1;
    const same = [];
    const cross = [];
    for (let j = 0; j < pks.length; j++) {
      if (j === i) continue;
      const sim = semanticSim(milli(dot(vectors, i, j)));
      if (!sim) continue;
      if ((pks[j] & 1) === tv) keepBest(same, SAME_MEDIA_K, pks[j], sim);
      else keepBest(cross, CROSS_MEDIA_K, pks[j], sim);
    }
    const all = [...same, ...cross].sort((a, b) => b.sim - a.sim || a.pk - b.pk);
    if (all.length) out.push([pks[i], all]);
  }
  return out;
}

if (!isMainThread && workerData && workerData.semanticNeighbors) {
  const { input, from, step } = workerData.semanticNeighbors;
  parentPort.postMessage(neighboursOf(input, from, step));
}

/**
 * @param {{pk:number, vector:Float32Array}[]} titles unit vectors
 * @param {{threads?:number}} [opts]
 * @returns {Promise<Map<number, {pk:number, sim:number}[]>>} in catalog order
 */
export async function buildSemanticNeighbors(titles, { threads = availableParallelism() } = {}) {
  const sorted = [...titles].sort((a, b) => a.pk - b.pk);
  const vectors = new Float32Array(new SharedArrayBuffer(sorted.length * EMBED_DIMS * 4));
  sorted.forEach((t, i) => vectors.set(t.vector, i * EMBED_DIMS));
  const input = { pks: Int32Array.from(sorted, (t) => t.pk), vectors };
  const step = Math.max(1, Math.min(threads, sorted.length));
  const parts = step === 1
    ? [neighboursOf(input, 0, 1)]
    : await Promise.all(Array.from({ length: step }, (_, from) => new Promise((done, fail) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: { semanticNeighbors: { input, from, step } } });
      let answer = null;
      worker.once("message", (m) => { answer = m; });
      worker.once("error", fail);
      worker.once("exit", (code) => (answer ? done(answer) : fail(new Error(`A neighbour thread stopped (${code}).`))));
    })));
  return new Map(parts.flat().sort((a, b) => a[0] - b[0]));
}
