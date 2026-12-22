// Talks to the Worker's /diary (API in contract.js). STUB: Stream B writes it; until then it makes no request.
//
// createDiarySync(host, parts). Requests go through host.workerTransport().post("/diary", …) with a session snapshot.
//   run({ why }) -> Promise<boolean>              queued operations, a pull until `more` is false, then uploads. One request
//                                                 at a time. Every answer's skew is saved before anything else in it is used.
//                                                 The pull comes before the lines, so a new salt is noticed before a line
//                                                 goes out under an old id, and an upload whose answer was lost before a
//                                                 newer write goes out (veraDiaryContract.settled)
//                                                 An upload can be on its way when Delete all is pressed, and get a later
//                                                 time than the press. So when its answer comes and the Delete all is still
//                                                 queued, the lines that were sent under its ids are looked at as stamped():
//                                                 of the ones with an opinionAt or a start at or before its `at`, the
//                                                 latest serverOpinionAt or serverStart goes into a second Delete all for
//                                                 the same ids, { viewers, serverAt }, queued right after it
//                                                 When a rekeyViewer from here is answered the cursor goes back to 0: two
//                                                 rows were made one here, maybe before a Delete all of one id was heard
//                                                 of, and the Worker's may be the other one, with a seq already passed, or
//                                                 it has neither (store.js, apply: unheard). The same transaction takes the
//                                                 operation off the queue and puts the cursor back
//                                                 why: "start" | "video-end" | "timer" | "page" | "sync-on" | "server"
//                                                 At most one upload every UPLOAD_EVERY_MS, except on "video-end"
//   marker(viewer, name, device?) -> Promise<number>
//                                                 when it was set, 0 when it wasn't (server's, else this device's copy).
//                                                 A viewer others were merged into: 0 until all of those ids have it.
//                                                 device: for the cutover, which is one per device
//   mark(viewer, name, device?) -> Promise<{ at, first }>
//                                                 only this device's copy while Cloud sync is off
//   state() -> { on, quotaFull, lastAt }          for the page
// Called by vera/sync/cloud-sync.js through veraStats:
//   viewersSeen(ids)       every viewer id present after each `viewers` merge, the first pull included
//   viewersPurged(ids)     purgeDeleted's `sure` ids, after its early returns
//   viewersMerged(aliases) { from: to } when profiles merge
//   endpointChanged()      migrateForEndpoint: forget the cursor, re-hash, then send all of it again: every row held here
//                          that wireLine has an answer for, pulled ones and tombstones too, each id's deletedAt (a
//                          deleteAll for that id alone, serverAt: deletedAt), the aliases, which viewers are hidden,
//                          and the markers. Deletes and aliases go before lines
//   syncToggled(on)        Cloud sync switched
//   accountReady()         after reconcileAccount(): the sweep and the first run may start
//   reset()                account switch: synchronous
export function createDiarySync(_host, _parts) {
  return {
    async run(_options) { return false; },
    async marker(_viewer, _name, _device) { return 0; },
    async mark(_viewer, _name, _device) { return { at: 0, first: false }; },
    state() { return { on: false, quotaFull: false, lastAt: 0 }; },
    viewersSeen(_ids) {},
    viewersPurged(_ids) {},
    viewersMerged(_aliases) {},
    endpointChanged() {},
    syncToggled(_on) {},
    accountReady() {},
    reset() {},
  };
}
