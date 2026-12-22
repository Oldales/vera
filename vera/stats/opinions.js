// Mirrors likes and dislikes into the diary. STUB: Stream I writes it; nothing registers the listener yet.
//
// createStatsOpinions(host, parts)
//   rated({ viewer, title: { id, type, name }, kind, rating, stamp }) -> void
//     veraSearch.setRatingListener's listener: called after vera/reco/signals.js saved a change. rating is what the title
//     has now ("like", "dislike" or "") and is what the diary gets; kind is only what was pressed. Goes on the title's
//     latest line, or on an opinion-only line. Nothing is written when the diary already says so, or while Watch stats
//     is off. The stamp is veraDiaryContract.nextOpinionAt's.
//   set({ viewer, id, type, kind }) -> Promise<{ ok, reason? }>
//     A change made in History: through veraSearch.noteForYouSignal, and straight to the diary for an opinion the 60-day
//     signal has forgotten. Only "tt…" ids can have one.
//   moveFrom(viewer, line) -> Promise<void>
//     The line carrying a title's opinion is being deleted: it moves to the line before, or to an opinion-only line that
//     keeps the title's class.
//   copyOnce(viewer) -> Promise<void>
//     The first launch: opinions still in the signal become opinion-only lines, once per viewer (MARKERS.OPINIONS).
export function createStatsOpinions(_host, _parts) {
  return {
    rated(_change) {},
    async set(_change) { return { ok: false, reason: "off" }; },
    async moveFrom(_viewer, _line) {},
    async copyOnce(_viewer) {},
  };
}
