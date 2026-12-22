// "Before Vera": estimated lines from the viewer's Stremio library, once per viewer. STUB: Stream D writes it; until
// then nothing is read or imported.
//
// createStatsImport(host, parts)
//   importTitles() -> Promise<{ added, done }>
//     The current viewer, at most IMPORT_TITLES a run, carried on at the next launch. It reads viewerLibrary.raw(uid):
//     with Stremio profiles on, only with a stremioId; without, raw() narrowed by viewerLibrary.mine(id). It starts
//     only once Stremio's library has finished loading (veraSearch's librarySince / libraryOnItsWay), so an empty cold
//     start never writes the marker. A bare library item has no class: "legacy" and classPending until a full meta says.
//     It never writes over a row tombstone.
//   banner(viewer) -> Promise<{ titles } | null>      null: nothing imported, or removed
//   remove(viewer) -> Promise<boolean>                the estimated lines go; the marker stays
//   legacyLines(viewer, days) -> line[]
//     The old per-title totals (statsShare) as estimated lines, made while reading and never stored. Ids with a row
//     tombstone are left out.
//   reset() -> void                                   account switch
export function createStatsImport(_host, _parts) {
  return {
    async importTitles() { return { added: 0, done: false }; },
    async banner(_viewer) { return null; },
    async remove(_viewer) { return false; },
    legacyLines(_viewer, _days) { return []; },
    reset() {},
  };
}
