// The one merge the plugin and the sync Worker share. One namespaced object, because the Worker's files are joined as
// plain script (vera/sync/worker/common.js already owns names like `same` and `bytes`).
// STUB: Stream A writes it, after WatchDiarySpec. Nothing calls it yet, on either side.
//
//   mergeLines(mine, theirs) -> line
//     Two copies of one [viewer, id]. First each field group is joined on its own, then what a delete covers goes:
//       session fields  the newest editedAt; a tie goes to the higher editedBy || device, then to what was written (end,
//                       seconds, finished, the rest), so two devices never keep different copies
//       opinion fields  the newest opinionAt; a tie goes to the clear (""), then to the device, then to "like"
//       deletedAt       the latest, and it is never taken off again
//       then            a row with a deletedAt has no session, however late one arrives. A like or dislike strictly newer
//                       than the delete makes it an opinion-only line; else it is a tombstone (contract.js, isTombstone),
//                       which keeps a clear newer than the delete
//     The Worker does the same with the deletedAt of the id the line was made under (madeUnder): a session goes when
//     start <= deletedAt, an opinion when opinionAt <= deletedAt. start is the one accepted first.
//     Two rows of one id that met in a viewer merge: madeUnder is the id with the older deletedAt (contract.js).
//     The Worker compares server times. A device compares its own clock's, for which store.apply turns the pulled stamps
//     over first, and only for a register with a write that hasn't been sent: any other takes the pulled one, as the
//     Worker has merged it already. Two clocks are never compared, nor is seq.
//     name and type are labels, not merged: the session's, else the opinion's; a device takes the pulled ones.
//   overlaps(a, b) -> boolean
//     Same viewer, same video, and start..end overlap (two devices, or a retry the join missed).
//   countOnce(lines) -> lines
//     The lines to count: overlapping playback of one video by one viewer counts once. Sorted by start, then one sweep
//     that carries the latest end, because pairs alone miss A-B-C where only the neighbours touch.
export const veraDiaryMerge = Object.freeze({
  mergeLines(mine, _theirs) { return mine; },
  overlaps(_a, _b) { return false; },
  countOnce(lines) { return lines; },
});
