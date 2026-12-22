// The one queue every stats lookup goes through: the recorder's cast and year, re-classification, the import, series
// merge, title facts and posters. STUB: Stream B writes it; until then every lookup answers null at once.
//
// createStatsMetaFetch(host, parts)
//   meta(type, id, { why, signal }) -> Promise<object | null>
//     The title's full meta, or null (not found, failed, or refused by a limit). Never a library item or a player stub.
//   json(url, { why, signal, headers }) -> Promise<object | null>
//     Any other JSON the stats need (the series merge's lists, TMDB credits), under the same limits.
//   budget(why) -> number      lookups `why` may still make now
//   clear() -> void            account switch: drops what is waiting
// why: "record" | "reclassify" | "import" | "series" | "facts" | "poster"
// Limits (veraDiaryContract.NUMBERS): META_AT_ONCE, META_PER_MINUTE, waits while Home or Search is loading,
// RECLASSIFY_PER_LAUNCH, POSTER_LOOKUPS per page open. Two callers asking for one title share it. The start times of the
// last minute are saved (store meta "recent-fetches"), or a reload would allow another full minute's worth. A saved start
// later than now (the clock was set back) is dropped, or it would hold every lookup until the clock got there.
export function createStatsMetaFetch(_host, _parts) {
  return {
    async meta(_type, _id, _options) { return null; },
    async json(_url, _options) { return null; },
    budget(_why) { return 0; },
    clear() {},
  };
}
