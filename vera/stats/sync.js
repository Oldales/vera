// Talks to the Worker's /diary (API in contract.js). STUB: Stream B writes it; until then it makes no request.
//
// createDiarySync(host, parts). Two ways to the Worker. vera/sync/cloud-sync.js decides when a device talks to it
// (vera/sync/pace.js), and nothing here has a timer of its own:
//   along() -> Promise<body | null>               the `diary` for the /sync that is about to go (contract.js, ALONG WITH
//                                                 /sync). null: Cloud sync is off, no account, or no store. No lines while an
//                                                 operation is queued, a run is on its way, the lines of an earlier
//                                                 /sync aren't settled yet (heard), more than ALONG_LINES
//                                                 wait, or the last two /syncs that had some failed: those lines
//                                                 go to /diary, so a diary can't keep the profiles from syncing. What
//                                                 waits counts for syncPace as what watching makes (a pause, the end)
//   heard(body, answer) -> Promise<void>          what the /sync that had `body` brought: its `diary`, undefined when it had none,
//                                                 null when the request failed. results: queue.settle. Then run() when
//                                                 there is something to pull (seq past the cursor, another salt, behind) or
//                                                 something is still waiting. undefined: nothing, everything waits.
//                                                 Its skew is saved first, as in run.
//                                                 cloud-sync.js calls it once for every body that along gave, in a finally,
//                                                 also when the /sync never went, and doesn't wait for it. It is done once
//                                                 the results are settled: the run it starts goes on by itself.
//                                                 along takes accountSession.snapshot() for its body. When that isn't
//                                                 current any more (store.js, Two guards), here at the start or after an
//                                                 await, nothing is saved, counted or started. Another account, session
//                                                 key or server, or Cloud sync switched off: all of them end it
//   run({ why }) -> Promise<boolean>              queued operations, then pulls (each a round, contract.js), then uploads.
//                                                 One request at a time, and a /sync that went with lines is one: the run
//                                                 starts once heard() is done with that body, whatever came of it (settled,
//                                                 nothing to settle, failed, not current), or its snapshot isn't current
//                                                 any more: reset, endpointChanged and syncToggled(false) end the wait.
//                                                 A Delete all pressed meanwhile would else be answered and off the outbox
//                                                 before those lines' answer, and nothing would tell that one of them got a
//                                                 later time than the press (below).
//                                                 Every answer's skew is saved before anything else in it is used.
//                                                 The pull comes before the lines, so a new salt is noticed before a line
//                                                 goes out under an old id, and an upload whose answer was lost before a
//                                                 newer write goes out (veraDiaryContract.settled). A round is kept here
//                                                 until its last answer is in: unpacked, through newestCopies, and given to
//                                                 store.apply at once. A request that fails drops it. An answer whose salt
//                                                 isn't the stored one is never used for more than that: store.rehash, and the
//                                                 run starts over. That queues all that a new server has to know, and is
//                                                 enough for an account that was pruned: endpointChanged isn't called then.
//                                                 An operation it answered stays queued, and is sent again
//                                                 An upload can be on its way when Delete all is pressed, and get a later
//                                                 time than the press. So when its answer comes and the Delete all is still
//                                                 queued, the lines that were sent under its ids are looked at as stamped():
//                                                 of the ones with an opinionAt or a start at or before its `at`, the
//                                                 latest serverOpinionAt or serverStart goes into a second Delete all for
//                                                 the same ids, { viewers, serverAt }, queued right after it (store.settle)
//                                                 When a Delete all is answered the cursor goes back to 0 (store.opDone).
//                                                 While it was queued it counted with a guessed skew, and can have taken a
//                                                 newer line of another device that was pulled in the meantime
//                                                 why: "sync" (heard) | "page" (Stats, or an edit there) | "sync-on" | "server"
//   marker(viewer, name, device?) -> Promise<number>
//                                                 when it was set, 0 when it wasn't: store meta, else the mark in the outbox.
//                                                 A viewer others were merged into: 0 until all of those ids have it.
//                                                 device: for the cutover, which is one per device
//   mark(viewer, name, device?) -> Promise<{ at, first }>
//                                                 while Cloud sync is off it waits in the outbox, which is enough for marker()
//   state() -> { on, quotaFull, lastAt }          for the page
// Called by vera/sync/cloud-sync.js through veraStats:
//   viewersSeen(ids)       every viewer id present after each `viewers` merge, the first pull included
//   viewersPurged(ids)     purgeDeleted's `sure` ids, after its early returns
//   viewersMerged(aliases) { from: to } when profiles merge: store.merged for each
//   endpointChanged()      migrateForEndpoint: store.rehash with the stored salt, so all of it is sent again even when the
//                          new server is a copy with the same salt. When its salt is another one, the first answer says so
//                          and run() re-hashes once more. Operations go before lines, as always
//   syncToggled(on)        Cloud sync switched
//   accountReady()         after reconcileAccount(): the sweep and the first run may start
//   reset()                account switch: synchronous
export function createDiarySync(_host, _parts) {
  return {
    async along() { return null; },
    async heard(_body, _answer) {},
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
