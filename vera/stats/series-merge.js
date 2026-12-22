// Split series, the pure rule: a JS port of tv/app/src/main/java/com/notdxbi/dxbi/tv/ranking/VeraSeriesMerge.kt
// (SeriesMergeSpec.lean). STUB: Stream S writes it, all but asMerged and shown; until then no show is a split of another.
//
//   showOf(meta, id) -> { id, name, startYear, eps: [{ id, season, episode, day, title }] }
//   judge(split, parent) -> verdict | null
//     { splitId, parentId, parentName, season, videoId, map: { splitVideoId: parentVideoId } }: the split is one of the
//     parent's seasons. null: they are two shows, or there isn't enough to tell. parentName is parent.name, which the Kotlin
//     verdict doesn't have.
//   isParentCandidate(splitName, splitYear, parentName, parentYear) -> boolean
//   shortQueries(name, max = 2) -> string[]     names to search the parent by
//   parentVideoFor(verdict, videoId) -> string
//   asMerged(row, verdict) -> row
//     A copy of a line or an opinion as the merged show's: its id and name, and the video, season and episode it is there. An
//     episode the map doesn't have keeps its own three, so it still counts as another one. Its own id (a line's) stays.
//   shown(rows, known, refused) -> rows
//     Lines, imports, old titles or opinions for one viewer, splits merged. A row is out when refused(id, type, row) is true for
//     its own id or for the merged show's (WatchDiarySpec, refused_under_either_id): a Hide from stats made before the show was
//     known to be a split has the one, a later one the other. known: series-merge-client.js.
// The answers must equal the Kotlin rule's on the shared fixtures. Lines are never rewritten: a merge is read-time only.
export const veraSeriesMerge = (() => {
  const idKey = (row) => (row.titleId ? "titleId" : "id"); // an opinion has only an id
  const asMerged = (row, verdict) => {
    const videoId = row.videoId && verdict.map?.[row.videoId];
    const at = videoId && /:(\d+):(\d+)$/.exec(videoId);
    return {
      ...row, [idKey(row)]: verdict.parentId, name: verdict.parentName || row.name,
      ...(videoId ? { videoId } : {}), ...(at ? { season: Number(at[1]), episode: Number(at[2]) } : {}),
    };
  };
  const shown = (rows, known, refused) => rows.flatMap((row) => {
    const id = row[idKey(row)];
    if (refused(id, row.type, row)) return [];
    const verdict = known(id);
    if (!verdict || !verdict.parentId || verdict.parentId === id) return [row];
    return refused(verdict.parentId, row.type, row) ? [] : [asMerged(row, verdict)];
  });
  return Object.freeze({
    showOf(_meta, id) { return { id, name: "", startYear: null, eps: [] }; },
    judge(_split, _parent) { return null; },
    isParentCandidate(_splitName, _splitYear, _parentName, _parentYear) { return false; },
    shortQueries(_name, _max) { return []; },
    parentVideoFor(_verdict, videoId) { return videoId; },
    asMerged,
    shown,
  });
})();
