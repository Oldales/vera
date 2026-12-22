// Talks to the Worker's /diary (API in contract.js). STUB: Stream B writes it; until then it makes no request.
//
// createDiarySync(host, parts). Requests go through host.workerTransport().post("/diary", …) with a session snapshot.
//   run({ why }) -> Promise<boolean>              queued operations, uploads, then a pull until `more` is false
//                                                 why: "start" | "video-end" | "timer" | "page" | "sync-on" | "server"
//                                                 At most one upload every UPLOAD_EVERY_MS, except on "video-end"
//   marker(viewer, name) -> Promise<number>       when it was set, 0 when it wasn't (server's, else this device's copy).
//                                                 A viewer others were merged into: 0 until all of those ids have it
//   mark(viewer, name) -> Promise<{ at, first }>  only this device's copy while Cloud sync is off
//   state() -> { on, quotaFull, lastAt }          for the page
// Called by vera/sync/cloud-sync.js through veraStats:
//   viewersSeen(ids)       every viewer id present after each `viewers` merge, the first pull included
//   viewersPurged(ids)     purgeDeleted's `sure` ids, after its early returns
//   viewersMerged(aliases) { from: to } when profiles merge
//   endpointChanged()      migrateForEndpoint: forget the cursor, re-hash, then send all of it again: every clean row held
//                          here, pulled ones too, and each viewer's deletedAt, the aliases, the hidden viewers with their
//                          times, and the markers. Deletes and aliases go before lines
//   syncToggled(on)        Cloud sync switched
//   accountReady()         after reconcileAccount(): the sweep and the first run may start
//   reset()                account switch: synchronous
export function createDiarySync(_host, _parts) {
  return {
    async run(_options) { return false; },
    async marker(_viewer, _name) { return 0; },
    async mark(_viewer, _name) { return { at: 0, first: false }; },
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
