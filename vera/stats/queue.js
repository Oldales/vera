// What still has to reach the Worker: lines and operations. STUB: Stream B writes it; until then it is always empty.
//
// createDiaryQueue(host, parts). Backed by the store, so it survives a restart.
//   add(viewer, ids) -> void                      rows to send, by their own viewer and opaque id. Only what wireLine has an
//                                                 answer for is handed out, and only while one of the parts in it is
//                                                 unsent: clean lines, and deletes that aren't local
//   addOp({ op, … }) -> void                      the operation as the Worker takes it (contract.js), without v and sentAt:
//                                                 { op: "deleteAll", viewers, at } (or serverAt),
//                                                 { op: "rekeyViewer", from, to },
//                                                 { op: "hideViewer" | "restoreViewer", viewer },
//                                                 { op: "mark", viewer, marker, device?, at }. Idempotent, and it never
//                                                 changes once it is queued: a Delete all keeps the ids it was pressed for.
//                                                 The press itself and a merge made here don't come through addOp: the store
//                                                 queues them in one transaction with what they change on the device
//                                                 (store.js, deleteAll and merged)
//   next(most) -> Promise<{ ops, sent } | null>   operations first, then at most `most` (UPLOAD_LINES, or ALONG_LINES with a
//                                                 /sync) of store.waiting()'s rows. More than ALONG_LINES of them go sorted by
//                                                 veraDiaryContract.partOf, so that a request touches few of the Worker's rows.
//                                                 As [{ viewer, line }]: the row's own viewer, and its line under the id it
//                                                 was made for: the Worker applies the alias, after checking that id's
//                                                 own Delete all. Lines are made by wireLine, and sentAt is stamped by
//                                                 sync.js: both again on every attempt
//   settle(sent, results, { sentAt, now, salt, prev, seq, current }) -> Promise<void>
//                                                 the Worker's answers, results[i] to sent[i] (two can have one id and viewer).
//                                                 It calls store.settle with the same, so sync.js only calls this one.
//                                                 accepted leaves, unless the row was written to meanwhile; rejected is not
//                                                 sent again (until: contract.js, rejected), unless it was written to
//                                                 meanwhile too; full and later stay, and later goes with the next request
//                                                 An operation's answer goes to store.opDone
//   quotaFull() -> boolean
//   retryAt() -> number                           backoff after a failed send; 0 when there is none
//   clear() -> void                               account switch: dropped, never sent to another account
export function createDiaryQueue(_host, _parts) {
  return {
    add(_viewer, _ids) {},
    addOp(_operation) {},
    async next() { return null; },
    async settle(_sent, _results, _times) {},
    quotaFull() { return false; },
    retryAt() { return 0; },
    clear() {},
  };
}
