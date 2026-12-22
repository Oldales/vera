// The one merge the plugin and the sync Worker share. One namespaced object, because the Worker's files are joined as
// plain script (vera/sync/worker/common.js already owns names like `same` and `bytes`).
// STUB: Stream A writes it, after WatchDiarySpec. Nothing calls it yet, on either side.
//
//   mergeLines(mine, theirs) -> line
//     Two copies of one [viewer, id], joined per field group:
//       session fields  the newest editedAt; a tie goes to the higher editedBy || device
//       opinion fields  the newest opinionAt; a tie goes to the clear (""), then to the device
//       deleted         final for the session fields. Only a strictly newer opinion brings the row back, as an
//                       opinion-only line
//     Compares serverEditedAt / serverOpinionAt when both copies have them, else the device times. Never seq.
//   overlaps(a, b) -> boolean
//     Same viewer, same video, and start..end overlap (two devices, or a retry the join missed).
//   countOnce(lines) -> lines
//     The lines to count: overlapping playback of one video by one viewer counts once.
export const veraDiaryMerge = Object.freeze({
  mergeLines(mine, _theirs) { return mine; },
  overlaps(_a, _b) { return false; },
  countOnce(lines) { return lines; },
});
