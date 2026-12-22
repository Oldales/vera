// Mirrors likes and dislikes into the diary. STUB: Stream I writes it; nothing registers the listener yet.
//
// createStatsOpinions(host, parts)
//   rated({ viewer, title: { id, type, name }, kind, rating, stamp }) -> void
//     veraSearch.setRatingListener's listener: called after vera/reco/signals.js saved a change. rating is what the title
//     has now ("like", "dislike" or "") and is what the diary gets; kind is only what was pressed, and anything but like,
//     dislike, clearLike and clearDislike is ignored ("Not interested" reports a change too).
//     Written twice with one stamp (one veraDiaryContract.nextStamp over all the rows of both lines): on the title's own row
//     (rawOpinion), which is the rating that lasts, and on the title's latest line, if there is one, as history. The
//     title's opinion is the newest over both. A clear also goes on the line that has the title's newest opinion, when that
//     is newer than the own row's or the own row has none: patchOpinion clears nothing on a row without one, and that like
//     would stay. Older lines keep theirs, as history. Deleting a line never moves its opinion anywhere: the title's row
//     already has it.
//     Both through store.patchOpinion, with the title's id, type and name, and adult when the title's class is known here:
//     its own row may not be there yet, or be a tombstone. A row that is there keeps its class, so when the title is known
//     to be 18+ and a row of either line is clean, store.reclassify comes first. A line that was found 18+ lives on under
//     rawAgain: when there is a live row under that id, the rating goes there and not to the id before.
//     Nothing is written when the diary already says so, or while Watch stats is off.
//   set({ viewer, id, type, kind }) -> Promise<{ ok, reason? }>
//     A change made in History: through veraSearch.noteForYouSignal, and straight to the diary for an opinion the 60-day
//     signal has forgotten. Only "tt…" ids can have one.
//     id is the merged show's for a split series, and the opinion that History shows is the newest over all of its ids
//     (veraSeriesMerge.idsOf over the diary's). So it is that one the change is compared with, not the one saved under id. A
//     like or dislike is written on id's own row and the show's latest line. A clear goes to the signal of every one of its
//     ids, and in the diary, with one stamp, for every id that has an opinion on the rows that rated clears for it, and on
//     the show's latest line. On id alone nothing would be written, and a like made on the split would stay, here, on the
//     split's title page and in For You (WatchDiarySpec, clearShow).
//   copyOnce(viewer) -> Promise<void>
//     The first launch: opinions still in the signal go on the titles' own rows, once per viewer (MARKERS.OPINIONS).
export function createStatsOpinions(_host, _parts) {
  return {
    rated(_change) {},
    async set(_change) { return { ok: false, reason: "off" }; },
    async copyOnce(_viewer) {},
  };
}
