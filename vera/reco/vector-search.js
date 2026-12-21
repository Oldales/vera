// The app's side of catalog vector search: when a Mood's description may leave the device, what a candidate's place
// in the fused list is worth, and what a semantic neighbour is worth next to explicit relationships.
// Pure rules, one for one with sections 5, 8, 9 and 10 of vera/proofs/CatalogVectorSpec.lean (change the proof first);
// the Worker and the builder have theirs in tools/catalog-shared/vector.mjs.
export const veraVectors = Object.freeze({
  TOP_K: 60,
  // What the Worker accepts (tools/catalog-shared/vector.mjs DESCRIPTION_MIN/MAX).
  TEXT_MIN: 3,
  TEXT_MAX: 300,

  // A description goes out only for a Mood the viewer wrote, in the default order, with the switch on and their
  // own consent, and never from a kids profile.
  maySend({ switchOn, custom, consented, kids, defaultSort, hasText }) {
    return !!switchOn && !!custom && !!consented && !kids && !!defaultSort && !!hasText;
  },

  // 2.5 for the first fused candidate down to 1.025 for the 60th; 1 for a title the search didn't return.
  fit(rank) {
    const r = Number(rank);
    if (!Number.isInteger(r) || r < 1) return 1;
    return (1000 + Math.floor((1500 * Math.max(0, this.TOP_K - (r - 1))) / this.TOP_K)) / 1000;
  },

  // The Mood's merged pool with the description's best matches in front, at most `half` of them: the Mood's other
  // sources keep the rest of the first batch. Only titles already in the pool move (it's checked and deduped).
  leadWith(half, described, pool) {
    const byKey = new Map(pool.map((row) => [row.key, row]));
    const lead = (described || []).filter((row) => byKey.has(row.key)).slice(0, half).map((row) => byKey.get(row.key));
    if (!lead.length) return pool;
    const first = new Set(lead.map((row) => row.key));
    return [...lead, ...pool.filter((row) => !first.has(row.key))];
  },

  // What More Like This adds for a semantic neighbour (sim 0..1000): up to 2.2 (ramping steeper at
  // sim >= 850), strictly below the same maker (2.5) and explicit collection/franchise (3.0).
  SEMANTIC_HIGH_SIM: 850,
  CATALOG_WEIGHT: 1.6,
  REMAKE_WEIGHT: 3.0,
  REMAKE_MIN_CATALOG_SIM: 300,
  REMAKE_MIN_SEMANTIC_SIM: 850,
  semanticWeight(sim) {
    const s = Math.min(1000, Math.floor(Number(sim) || 0));
    if (!(s > 0)) return 0;
    const base = Math.floor((1800 * s) / 1000);
    const hi = s >= this.SEMANTIC_HIGH_SIM
      ? Math.floor((400 * (s - this.SEMANTIC_HIGH_SIM)) / (1000 - this.SEMANTIC_HIGH_SIM))
      : 0;
    return (base + hi) / 1000;
  },

  // Explicit relation, catalog-maker, same-creator series franchise, and corroborated remake promotion
  // (1:1 with CatalogVectorSpec.lean `promoteMoreSignals`).
  promoteMoreSignals({
    isSeries = false,
    hasCollection = false,
    hasMaker = false,
    hasShowrunner = false,
    hasCatalogRel = false,
    hasCatalogMaker = false,
    sameStem = false,
    sameExactTitle = false,
    catalogSim = 0,
    semanticSim = 0,
    hasTmdbRecOrSim = false,
  } = {}) {
    const maker = !!hasMaker || !!hasCatalogMaker;
    const seriesFranchise = !!isSeries && !!sameStem && (maker || !!hasShowrunner);
    const collection = !!hasCollection || !!hasCatalogRel || seriesFranchise;
    const corroborated = Number(catalogSim) >= this.REMAKE_MIN_CATALOG_SIM
      || Number(semanticSim) >= this.REMAKE_MIN_SEMANTIC_SIM
      || !!hasTmdbRecOrSim;
    const remake = !collection && !!sameExactTitle && corroborated;
    return { collection, maker, remake };
  },

  // Up to `n` of the viewer's titles to ask neighbours for, across their interests: every interest's first, then
  // every interest's second. Within a turn the order given is kept.
  spread(n, seeds, interestOf) {
    const seen = new Map();
    return seeds
      .map((seed) => {
        const interest = interestOf(seed);
        const turn = seen.get(interest) || 0;
        seen.set(interest, turn + 1);
        return { turn, seed };
      })
      .sort((a, b) => a.turn - b.turn)
      .slice(0, n)
      .map((x) => x.seed);
  },

  // An answer belongs to the question that asked it: after an edit or a profile change it's dropped.
  accept(askedFor, now, rows) {
    return askedFor === now && Array.isArray(rows) ? rows : [];
  },

  // The description as it's sent: one line, cut to what the Worker accepts, "" when there's nothing to search for.
  text(value) {
    const s = String(value || "").replace(/\s+/g, " ").trim();
    return s.length < this.TEXT_MIN ? "" : s.slice(0, this.TEXT_MAX).trim();
  },

  // Section 11 of CatalogVectorSpec.lean: For You multi-cluster taste-vector retrieval.
  FORYOU_MAX_SEEDS: 24,
  FORYOU_MAX_NEG: 16,
  FORYOU_TOWER_CAP: 800,
  FORYOU_RANK_SCALE: 12,
  maySendForYou({ switchOn, kids, hasSeeds }) {
    return !!switchOn && !kids && !!hasSeeds;
  },
  tasteRankScore(rank) {
    const r = Number(rank);
    if (!Number.isInteger(r) || r < 0) return 0;
    return Math.floor((this.FORYOU_TOWER_CAP * this.FORYOU_RANK_SCALE) / (this.FORYOU_RANK_SCALE + r));
  },
  tasteCorroboration(rank) {
    return Math.floor(this.tasteRankScore(rank) / 4);
  },
});
