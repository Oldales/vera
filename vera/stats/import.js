// "Before Vera": estimated lines from the viewer's Stremio library, once per viewer. STUB: Stream D writes it; until
// then nothing is read or imported.
//
// createStatsImport(host, parts)
//   importTitles() -> Promise<{ added, done }>
//     The current viewer, at most IMPORT_TITLES a run, carried on at the next launch. It reads viewerLibrary.raw(uid):
//     with Stremio profiles on, only with a stremioId; without, raw() narrowed by viewerLibrary.mine(id). It starts
//     only once Stremio's library has finished loading (veraSearch's librarySince / libraryOnItsWay), so an empty cold
//     start never writes the marker. A bare library item has no class: "legacy" and classPending until a full meta says.
//     It never writes over a row tombstone. The marker belongs to the viewer it ran for and doesn't move in a merge, so
//     the kept viewer's own library is still imported.
//   imported(viewer) -> Promise<{ counted: line[], covered: line[] }>
//     The imported lines, as they are stored: counted are those that no "vera" line covers (History's banner and its list),
//     covered the others. Both empty: nothing imported, or removed. A line covers an import of its title when both have the same
//     video (veraDiaryContract.videoOf), or the import has no videoId and no episode, after parts.series put them under one
//     show (series-merge.js, asMerged).
//   remove(viewer) -> Promise<boolean>                the estimated lines go; the marker stays
//   legacyLines(viewer, days) -> Promise<line[]>
//     The old per-title totals (statsShare) as estimated lines, made while reading and never stored. Ids with a row
//     tombstone are left out, and all titles of a device whose old stats began on the day of deletedAt or before it.
//     The totals don't say what is 18+, so adult is (WatchDiarySpec, oldTitleClass) "adult" when a row of the title here or
//     its details say so, else "clean" when one of those does, else "legacy": with 18+ off such a title is left out, though
//     its days still count. Details of the last kind are looked up for a later answer (parts.metaFetch, why "import", without
//     waiting for them) and what they say is kept in the store's meta, class:<titleId>. A lookup that failed says nothing.
//   tombsForLine(line, last) -> Promise<rawId[]>
//     The estimated ids a deleted line covers, of any source: the import of its video and of its title (their rawAgain too),
//     and with last (the title's last line) the old total. Of a split series also every import here that it covers under the
//     merged show, and the import of the merged show's video. last is then the last line of the whole show, under any of its
//     ids, and the old totals of all of them go (veraSeriesMerge.idsOf, and the merged show's id itself). History deletes them
//     together in one store.remove, the line's own raw id first, or the estimate would come back, here or on another device.
//     Totals leave out an import once a "vera" line covers its title or video; an old total is never covered by one, as it
//     holds only days before the cutover.
//   reset() -> void                                   account switch
export function createStatsImport(_host, _parts) {
  return {
    async importTitles() { return { added: 0, done: false }; },
    async imported(_viewer) { return { counted: [], covered: [] }; },
    async remove(_viewer) { return false; },
    async legacyLines(_viewer, _days) { return []; },
    async tombsForLine(_line, _last) { return []; },
    reset() {},
  };
}
