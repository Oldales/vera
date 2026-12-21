// Vera Layer 2 TVDB v4 Official Franchise Ingester, Curated Overrides, and Canonical Franchise Builder
// Facade re-exporting TVDB client helpers, fetchers, and canonical franchise graph assembly.

export {
  DEFAULT_OVERRIDES_PATH,
  collectionBaseName,
  isTvdbEditorialList,
  loadFranchiseOverrides,
  normalizeReleaseDate,
  parseDateNum,
  preferMorePreciseDate,
} from "./tvdb-client.mjs";
export { fetchTmdbCollectionExtraParts, loadTvdbFranchises } from "./tvdb-fetch.mjs";
export { buildCanonicalFranchises } from "./franchise-graph.mjs";
