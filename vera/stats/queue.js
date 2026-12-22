// What still has to reach the Worker: lines and operations. STUB: Stream B writes it; until then it is always empty.
//
// createDiaryQueue(host, parts). Backed by the store, so it survives a restart.
//   add(viewer, ids) -> void                      lines to send; only "clean" ones are ever handed out
//   addOp({ op, viewer, at?, to? }) -> void       deleteAll, hideViewer, restoreViewer, rekeyViewer or mark; idempotent
//   next() -> Promise<{ ops, lines } | null>      operations first, then at most UPLOAD_LINES lines, each under the viewer
//                                                 it was made for: the Worker applies the alias, after checking that id's
//                                                 own Delete all. sentAt is stamped by sync.js, again on every attempt
//   settle(results) -> Promise<void>              the Worker's per-line answer: accepted leaves, rejected is not sent
//                                                 again, full stays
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
