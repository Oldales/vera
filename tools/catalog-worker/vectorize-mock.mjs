// A Vectorize index held in memory: exact cosine, the metadata filters the Worker uses, and the limits Cloudflare
// documents (topK up to 100 without values or metadata, 50 with them; only indexed metadata can be filtered on).
// The real index is approximate, so scores and order from here are the best case, not a live result.

import { EMBED_DIMS, METADATA_INDEXES, normalizeVector, validVector } from "../catalog-shared/vector.mjs";

const OPS = {
  $eq: (v, want) => v === want,
  $ne: (v, want) => v !== want,
  $in: (v, want) => want.includes(v),
  $nin: (v, want) => !want.includes(v),
  $lt: (v, want) => typeof v === typeof want && v < want,
  $lte: (v, want) => typeof v === typeof want && v <= want,
  $gt: (v, want) => typeof v === typeof want && v > want,
  $gte: (v, want) => typeof v === typeof want && v >= want,
};

function checkFilter(filter) {
  if (JSON.stringify(filter).length >= 2048) throw new Error("VECTOR_QUERY_ERROR: filter too large");
  for (const [key, rule] of Object.entries(filter)) {
    if (!Object.hasOwn(METADATA_INDEXES, key)) throw new Error(`VECTOR_QUERY_ERROR: no metadata index for ${key}`);
    for (const op of Object.keys(rule)) if (!OPS[op]) throw new Error(`VECTOR_QUERY_ERROR: unknown operator ${op}`);
  }
}

const passes = (metadata, filter) => Object.entries(filter).every(([key, rule]) =>
  Object.entries(rule).every(([op, want]) => OPS[op](metadata ? metadata[key] : undefined, want)));

export function createVectorizeMock(entries = []) {
  const store = new Map();
  let mutation = 0;
  const index = {
    store,
    queries: [],
    async upsert(list) {
      for (const { id, values, metadata } of list) {
        if (!validVector(values)) throw new Error(`VECTOR_UPSERT_ERROR: invalid vector ${id}`);
        if (new TextEncoder().encode(id).length > 64) throw new Error("VECTOR_UPSERT_ERROR: id too long");
        store.set(id, { id, values: normalizeVector(values), metadata });
      }
      mutation += 1;
      return { mutationId: String(mutation) };
    },
    async deleteByIds(ids) {
      for (const id of ids) store.delete(id);
      mutation += 1;
      return { mutationId: String(mutation) };
    },
    async getByIds(ids) {
      if (ids.length > 20) throw new Error(`VECTOR_GET_ERROR: max 20 ids (got ${ids.length})`);
      return ids.filter((id) => store.has(id)).map((id) => store.get(id));
    },
    async *listIds() {
      yield [...store.keys()];
    },
    async describe() {
      return { dimensions: EMBED_DIMS, vectorCount: store.size, processedUpToMutation: String(mutation) };
    },
    async query(vector, { topK = 5, returnValues = false, returnMetadata = "none", filter } = {}) {
      const max = returnValues || returnMetadata === "all" ? 50 : 100;
      if (topK > max) throw new Error(`VECTOR_QUERY_ERROR: topK ${topK} over ${max}`);
      if (!validVector(vector)) throw new Error("VECTOR_QUERY_ERROR: invalid vector");
      if (filter) checkFilter(filter);
      index.queries.push({ topK, filter });
      const q = normalizeVector(vector);
      const scored = [];
      for (const entry of store.values()) {
        if (filter && !passes(entry.metadata, filter)) continue;
        let dot = 0;
        for (let i = 0; i < q.length; i++) dot += q[i] * entry.values[i];
        scored.push({ id: entry.id, score: dot });
      }
      scored.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
      return { count: Math.min(topK, scored.length), matches: scored.slice(0, topK) };
    },
  };
  for (const e of entries) store.set(e.id, { ...e, values: normalizeVector(e.values) });
  return index;
}
