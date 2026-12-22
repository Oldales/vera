// The one merge the plugin and the sync Worker share. One namespaced object, because the Worker's files are joined as
// plain script (vera/sync/worker/common.js already owns names like `same` and `bytes`).
// STUB: Stream A writes it, after WatchDiarySpec. Nothing calls it yet, on either side.
//
//   mergeLines(mine | null, theirs, { pulled, cutOf, skew, device }) -> line | null
//     Two copies of one [viewer, id]: on the Worker (its line and one it is sent, or two that a viewer merge brings
//     together), and on a device its row and a pulled line (pulled: true). Never two rows of the device: those stay apart
//     (store.js, THE ROWS OF ONE LINE). First each field group is joined on its own, then what a delete covers goes (null:
//     nothing is left):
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
//     madeUnder, seq, rawId, local. No other session field stays, and "session" is never unsent.
//     The Delete all of the id the line was made under (madeUnder, else viewer) covers a session when start <= deletedAt,
//     and an opinion when opinionAt <= deletedAt.
//     cutOf(id): that id's own Delete all in server time, 0 when it has none. A tombstone is never checked against one: which
//     id it was made under isn't known. Nor is what a row becomes next to a pulled tombstone: the row was checked before, and
//     the tombstone's clear stays on the Worker.
//     mine null: a pulled line with no row here, or a row whose server time was only learned now (store.js, apply and
//     settle). Nothing is merged, only what a delete covers goes.
//     madeUnder: a pulled line's always, also when it has none; mine stays only next to a pulled tombstone. On the Worker the
//     id with the older Delete all, with equal ones the kept viewer. What the Delete all of that id covers goes.
//     Times are always compared in server time: a part's own, or the guess that contract.js (TIMES) makes for one that has
//     none (on the Worker every part has it). The winner brings its stamps along, all kinds. serverStart is the one accepted
//     first: a pulled line's, else the row's; of two on the Worker the earlier. 0 is none, so a rating without a session never
//     takes the start of one away, and serverEnd follows it. seq is never compared, the answer keeps the higher.
//     pulled: theirs is the Worker's answer, which has merged every part it accepted from here already. First of all
//     mine = veraDiaryContract.settled(mine, theirs, { device, skew }): the answer to an upload can have been lost, and then
//     the guess alone could take this device's older write for the newer one. It also makes sure that what wins here wins
//     on the Worker. Then what a delete covers goes from mine, before anything is joined: with a new skew the guess for a
//     waiting like can fall under a Delete all, and it may not take the place of a clear that the Worker's tombstone still
//     has. After that a session or an opinion is compared only when mine.unsent names it; any other takes theirs,
//     also when theirs has none. Two writes of one device (the same editedBy || device, or opinionBy || device) need no
//     guess: mine wins when its …After is at or past their server time, else the later own stamp does.
//     deletedAt is always compared, or a delete the server lost would be lost here too: when mine is the later one,
//     "delete" is unsent again. The answer's unsent names the parts where mine won.
//     The Worker never calls settled (no device is given): it has every time.
//     adult: the row is "clean" only when both copies are, else "adult" beats "legacy". So a like that has to stay here
//     isn't sent because another device found the title clean. A tombstone has no class: the other copy's counts.
//     classPending and streamStubs stay as mine has them. Nothing is moved to a new id for a class (that is reclassify's).
//     rejected stays while something is still unsent.
//     local goes: a pulled line shows that a server has it. The delete is unsent then, when the row has one that wins.
//     name and type are labels, not merged: the session's, else the opinion's; a device takes the pulled ones. cast,
//     directors, genres and a plain videoId may have been left out to fit LINE_BYTES (wireLine), so a device keeps its own when
//     the pulled session has none.
//   asOne(viewer, rows, skew) -> line | null
//     The rows of one id that a device reads as one line of `viewer`, to show and to count. Never stored and never sent:
//     the Worker's own join of them can still turn out differently. Joined as above, with every part compared, sent or not,
//     and serverStart as on the Worker. What each row's own Delete all covers is gone from it already. A `local` row's delete
//     is only its own: next to another row it counts for nothing but its opinion, or one that no server hears of would hide
//     what the other devices show. The answer has the rows' rawId and no seq, unsent, local, rejected or madeUnder.
//   overlaps(a, b, skew) -> boolean
//     Same viewer, same video (veraDiaryContract.videoOf), and start..end overlap in server time (two devices, or a retry
//     the join missed). A line's end is its start in server time + end - start.
//   countOnce(lines, skew) -> lines
//     The lines to count: overlapping playback of one video by one viewer counts once. Sorted by start, then one sweep
//     that carries the latest end, because pairs alone miss A-B-C where only the neighbours touch.
export const veraDiaryMerge = Object.freeze({
  mergeLines(mine, theirs, _how) { return mine || theirs; },
  asOne(_viewer, rows, _skew) { return rows[0] || null; },
  overlaps(_a, _b, _skew) { return false; },
  countOnce(lines, _skew) { return lines; },
});
