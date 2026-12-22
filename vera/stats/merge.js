// The one merge the plugin and the sync Worker share. One namespaced object, because the Worker's files are joined as
// plain script (vera/sync/worker/common.js already owns names like `same` and `bytes`).
// STUB: Stream A writes it, after WatchDiarySpec. Nothing calls it yet, on either side.
//
//   mergeLines(mine, theirs, { pulled, cutOf, skew, device }) -> line | null
//     Two copies of one [viewer, id]: on the Worker, on a device with a pulled one (pulled: true), or two of the device's
//     own rows that meet when it merges two viewers (store.js, rekey). First each field group is joined on its own, then
//     what a delete covers goes (null: nothing is left):
//       session fields  the newest editedAt; a tie goes to the higher editedBy || device, then to what was written (end,
//                       seconds, finished, the rest), so two devices never keep different copies
//       opinion fields  the newest opinionAt; a tie goes to the clear (""), then to the device, then to "like"
//       deletedAt       the latest, and it is never taken off again
//       then            a row with a deletedAt has no session, however late one arrives. A like or dislike strictly newer
//                       than the delete makes it an opinion-only line; else it is a tombstone (contract.js, isTombstone),
//                       which keeps a clear newer than the delete
//     The Delete all of the id the line was made under (madeUnder, else viewer) covers a session when start <= deletedAt,
//     and an opinion when opinionAt <= deletedAt.
//     cutOf(id): that id's own Delete all in server time, 0 when it has none. Two rows of one id that met in a viewer
//     merge keep as madeUnder the id with the older one (contract.js).
//     Times are always compared in server time: a part's own, or the guess that contract.js (TIMES) makes for one that has
//     none (on the Worker every part has it). The winner brings its stamps along, all kinds. serverStart is
//     the one accepted first: a pulled row's, else the one there is, else the earlier. seq is never compared, the answer
//     keeps the higher.
//     pulled: theirs is the Worker's answer, which has merged every part it accepted from here already. First of all
//     mine = veraDiaryContract.settled(mine, theirs, device): the answer to an upload can have been lost, and then the
//     guess alone could take this device's older write for the newer one. After that a session or an
//     opinion is compared only when mine.unsent names it; any other takes theirs, also when theirs has none.
//     deletedAt is always compared, or a delete the server lost would be lost here too: when mine is the later one,
//     "delete" is unsent again. The answer's unsent names the parts where mine won.
//     Two rows of the device: every part is compared, and is unsent when the winner's was. Equal ones are unsent only when
//     both were: the server has that write then, under one of the two viewers.
//     local (contract.js) stays only when no server can have either row: neither is pulled or clean, and neither has a
//     deletedAt without local. Otherwise the delete is unsent, and sent.
//     name and type are labels, not merged: the session's, else the opinion's; a device takes the pulled ones. cast,
//     directors, genres and videoId may have been left out to fit LINE_BYTES (wireLine), so a device keeps its own when
//     the pulled session has none.
//   overlaps(a, b, skew) -> boolean
//     Same viewer, same video, and start..end overlap in server time (two devices, or a retry the join missed). A line's
//     end is its start in server time + end - start.
//   countOnce(lines, skew) -> lines
//     The lines to count: overlapping playback of one video by one viewer counts once. Sorted by start, then one sweep
//     that carries the latest end, because pairs alone miss A-B-C where only the neighbours touch.
export const veraDiaryMerge = Object.freeze({
  mergeLines(mine, _theirs, _how) { return mine; },
  overlaps(_a, _b, _skew) { return false; },
  countOnce(lines, _skew) { return lines; },
});
