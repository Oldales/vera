// The one merge the plugin and the sync Worker share. One namespaced object, because the Worker's files are joined as
// plain script (vera/sync/worker/common.js already owns names like `same` and `bytes`).
// STUB: Stream A writes it, after WatchDiarySpec. Nothing calls it yet, on either side.
//
//   mergeLines(mine | null, theirs, { pulled, cutOf, skew, device }) -> line | null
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
//     An opinion-only line made of a session: source "opinion", device the opinion's writer (so no opinionBy), day "", start,
//     end, seconds and serverEnd 0, finished false, editedAt = opinionAt, serverEditedAt = serverOpinionAt when it has one,
//     serverStart as it was (0 without). It keeps titleId, type, name and adult, and what isn't merged: id, viewer,
//     madeUnder, seq, rawId, local, unheard. No other session field stays, and "session" is never unsent.
//     The Delete all of the id the line was made under (madeUnder, else viewer) covers a session when start <= deletedAt,
//     and an opinion when opinionAt <= deletedAt.
//     cutOf(id): that id's own Delete all in server time, 0 when it has none. Which id a tombstone was made under isn't
//     known, so none is checked against its clear, here or at an upload (only removeBefore and the Worker's deleteAll do).
//     mine null: a pulled line with no row here, or a row whose server time was only learned now (store.js, apply and
//     settle). Nothing is merged, only what a delete covers goes.
//     Two rows of one id that met in a viewer merge keep as madeUnder the id with the older Delete all (contract.js). On a
//     device there are two exceptions, or a later Delete all takes the line there and not here. "Nothing unsent" is asked of
//     the row as it is with that id, after what a delete covers has gone:
//       a pulled row after which nothing is unsent keeps the pulled madeUnder
//       two rows of the device after which nothing is unsent, when only one has a seq: that one's, because the Worker
//       won't hear of the other
//     What the Delete all of the id that is kept covers goes.
//     Times are always compared in server time: a part's own, or the guess that contract.js (TIMES) makes for one that has
//     none (on the Worker every part has it). The winner brings its stamps along, all kinds. serverStart is
//     the one accepted first: a pulled row's, else the one there is, else the earlier; 0 is none, so a rating without a
//     session never takes the start of one away. seq is never compared, the answer keeps the higher.
//     pulled: theirs is the Worker's answer, which has merged every part it accepted from here already. First of all
//     mine = veraDiaryContract.settled(mine, theirs, { device, skew }): the answer to an upload can have been lost, and then
//     the guess alone could take this device's older write for the newer one. It also makes sure that what wins here wins
//     on the Worker. After that a session or an opinion is compared only when mine.unsent names it; any other takes theirs,
//     also when theirs has none.
//     deletedAt is always compared, or a delete the server lost would be lost here too: when mine is the later one,
//     "delete" is unsent again. The answer's unsent names the parts where mine won.
//     Two rows of the device: first each is settled with the other as it was, for the same two reasons. Then every part is
//     compared, and is unsent when the winner's was, before settled: that takes it that the Worker has the other row, and
//     a new server has neither. Equal ones are unsent only when both were: else the server has that write, under one of
//     the two viewers. The Worker never calls settled (no device is given): it has every time.
//     adult: the row is "clean" only when both copies are, else "adult" beats "legacy". So a like that has to stay here
//     isn't sent because another device found the title clean. A tombstone has no class: the other copy's counts.
//     classPending and streamStubs stay as mine has them; two rows of the device: classPending when either has it, and all
//     the stubs of both (over STUBS: "legacy" for good). Nothing is moved to a new id for it (that is reclassify's).
//     rejected: with a pulled row it stays while something is still unsent. Two rows of the device: it goes.
//     unheard: never on the answer of two copies; the store sets it (store.js, rekey).
//     local (contract.js): the answer has it when it has a deletedAt and no server can have either row: neither is pulled
//     or clean, has a seq, or has a deletedAt without local. Otherwise the delete is unsent, and sent.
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
  mergeLines(mine, theirs, _how) { return mine || theirs; },
  overlaps(_a, _b, _skew) { return false; },
  countOnce(lines, _skew) { return lines; },
});
