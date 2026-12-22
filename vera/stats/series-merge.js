// Split series, the pure rule: a JS port of tv/app/src/main/java/com/notdxbi/dxbi/tv/ranking/VeraSeriesMerge.kt
// (SeriesMergeSpec.lean). STUB: Stream S writes it; until then no show is a split of another.
//
//   showOf(meta, id) -> { id, name, startYear, eps: [{ id, season, episode, day, title }] }
//   judge(split, parent) -> verdict | null
//     { splitId, parentId, season, videoId, map: { splitVideoId: parentVideoId } }: the split is one of the parent's
//     seasons. null: they are two shows, or there isn't enough to tell.
//   isParentCandidate(splitName, splitYear, parentName, parentYear) -> boolean
//   shortQueries(name, max = 2) -> string[]     names to search the parent by
//   parentVideoFor(verdict, videoId) -> string
// The answers must equal the Kotlin rule's on the shared fixtures. Lines are never rewritten: a merge is read-time only.
export const veraSeriesMerge = Object.freeze({
  showOf(_meta, id) { return { id, name: "", startYear: null, eps: [] }; },
  judge(_split, _parent) { return null; },
  isParentCandidate(_splitName, _splitYear, _parentName, _parentYear) { return false; },
  shortQueries(_name, _max) { return []; },
  parentVideoFor(_verdict, videoId) { return videoId; },
});
