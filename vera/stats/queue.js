// What still has to reach the Worker: lines and operations. STUB: Stream B writes it; until then it is always empty.
//
// createDiaryQueue(host, parts). Backed by the store, so it survives a restart.
//   add(viewer, ids) -> void                      lines to send, by their opaque id. Only what wireLine has an answer for is
//                                                 handed out, and only while one of the parts in it is unsent: clean lines,
//                                                 and deletes that aren't local
//   addOp({ op, … }) -> void                      the operation as the Worker takes it (contract.js), without v and sentAt:
//                                                 { op: "deleteAll", viewers, at } (or serverAt),
//                                                 { op: "rekeyViewer", from, to },
//                                                 { op: "hideViewer" | "restoreViewer", viewer },
//                                                 { op: "mark", viewer, marker, device?, at }. Idempotent, and it never
//                                                 changes once it is queued: a Delete all keeps the ids it was pressed for,
//                                                 which are the viewer, every id merged into it and the madeUnder of its rows
//   next() -> Promise<{ ops, lines } | null>      operations first, then at most UPLOAD_LINES lines, each under the id it
//                                                 was made for: the Worker applies the alias, after checking that id's
//                                                 own Delete all. Lines are made by wireLine, and sentAt is stamped by
//                                                 sync.js: both again on every attempt
//   settle(results) -> Promise<void>              the Worker's per-line answer: accepted leaves, unless the row was written
//                                                 to meanwhile; rejected is not sent again (until: contract.js, rejected),
//                                                 unless it was written to meanwhile too;
//                                                 full stays. A result's viewer is the one the line was sent under
//                                                 (madeUnder), not always the row's
//   quotaFull() -> boolean
//   retryAt() -> number                           backoff after a failed send; 0 when there is none
//   clear() -> void                               account switch: dropped, never sent to another account
export function createDiaryQueue(_host, _parts) {
  return {
    add(_viewer, _ids) {},
    addOp(_operation) {},
    async next() { return null; },
    async settle(_results) {},
    quotaFull() { return false; },
    retryAt() { return 0; },
    clear() {},
  };
}
