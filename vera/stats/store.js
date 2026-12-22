// The diary on this device. STUB: Stream B writes it to the design below; until then nothing is opened or kept.
//
// THE LOCAL STORE
// One IndexedDB database per account, "veraDiary:<name>", where <name> is a hash of the account's id:
//   accountSession.auth()?.id (the main account's id, shared by its Stremio profiles), or the dxbi.syncAccount marker
//   while Stremio's profile is still loading on a cold start. Never the session key: a new key must open the same
//   diary. With neither, the "guest" database, which is deleted on sign-in.
// Object stores (version 1, and no upgrade per viewer):
//   lines   keyPath ["viewer", "id"], index "viewer". Rows are contract lines plus the device-only fields
//   meta    key -> value:
//             salt               the account's salt from the last answer. "" before the first one and while Cloud sync
//                                has never been on: rows are keyed with it, and rehash() gives them their real ids later
//             cursor             the change cursor of the last pull
//             viewer:<id>        { state, stateAt, deletedAt, emptiedSeq }: the Worker's record, and this device's own copy
//                                of deletedAt, so a device offline past the prune can't send old lines again. One for each
//                                id, merged ones too. deletedAt is on this device's clock, a pulled one turned over like
//                                a line's stamps
//             marker:<viewer>:<name>[:<device>]    import, opinion-copy and cutover markers
//             open:<playbackId>  a session still playing, so a WebView restart can finish it
//             alias:<from>       the viewer it was merged into
//             rekey              [{ from, to }] written before the lines are, so a kill halfway is finished at start.
//                                A list: one pull can bring several merges
//             outbox             queued operations: Delete all with its ids and device time, rekeyViewer, hide, restore
//                                and mark
//             recent-fetches     when meta-fetch.js made its last lookups, so a reload can't start the minute over
//             poster:<titleId>   the poster cache
//
// Two guards, not one:
//   Local writes (recorder, opinions, applied pulls) check the account's identity and a reset generation, both read
//   when the write starts and again inside the transaction's turn. Only the account-switch hook bumps the generation.
//   So a write begun before sign-out can't land after signing back in, while turning Cloud sync off or changing the
//   server (both bump the session epoch) never drops a recorder or opinion write.
//   Network replies and queue sends check accountSession.isCurrent(snapshot): snapshot before the first await, check
//   after each one. A reply from the old server is never applied.
//
// Account switch: the hooks are synchronous (vera/sync/session.js), so the hook bumps the generation, closes the
//   connection and starts deleteDatabase without waiting. Close comes first, or the delete stays blocked. open() waits for
//   a pending delete of the same name. Every connection also closes itself on "versionchange".
// Startup sweep: a killed app can leave another account's database behind. After cloudSync's reconcileAccount(), and
//   never before, delete every "veraDiary:" database but the current account's and the dxbi.syncAccount marker's.
//   Names come from indexedDB.databases(), and from a small localStorage list (dxbi.diaryDbs) for WebViews without it:
//   a name goes on the list before the database is opened and off it after the delete succeeds.
// Field groups: patchSession writes only session fields and patchOpinion only opinion fields, each in one read-write
//   transaction, so a late recorder flush can't erase an opinion given at the end of a video.
// Deletes: a deleted row stays as a tombstone with its rawId, so a new server can be told about it. A pulled tombstone
//   for a line this device never held has no rawId: a new salt drops it, and the device that deleted it sends its own.
//   A tombstone is sent when its line was clean, sent before or not, and so are those of the estimated ids that a clean
//   line's delete covers, or another device would count the estimate again. Any other is local: true.
// A line that was sent clean and turns out not to be: remove() takes its id off the server and the other devices first, then
//   the line is written again under rawAgain(rawId) with its real class, so it stays here. Clean after all, it is sent
//   under that id, as the old one is a tombstone for good.
//
// Eviction: this store is a cache that sync can refill, and must survive being emptied. Browsers document that storage
//   is "best effort" (the least recently used origin goes first when the disk is short) and WebKit's 7-day rule; how each
//   app shell applies them isn't documented, so the lines below are assumptions to test on a device:
//   Android WebView  no quota prompt, "best effort" storage: Chromium may evict the whole origin (localStorage's
//                    neighbours included) when the disk is nearly full; Clear data removes it
//   WKWebView        the app's own data store. Script-writable storage of a site can be removed under Safari's rules
//                    after 7 days without use; assume that applies here too
//   Electron         best effort as well, and kept with the user data folder
//   navigator.storage.persist() may be asked where it exists; the answer changes nothing the code relies on.
//   So: lines are sent as soon as the limits allow, a missing cursor means a full pull, and an evicted device-only line
//   (18+, legacy or Cloud sync off) is lost.
//
// createDiaryStore(host, parts)
//   open() -> Promise<boolean>              false: no IndexedDB, or it failed; the diary is off for this run
//   get(viewer, id) -> Promise<line | null>
//   lines(viewer) -> Promise<line[]>        tombstones included
//   patchSession(viewer, rawId, fields) -> Promise<boolean>    false: refused by a guard, or the row is a tombstone
//   patchOpinion(viewer, rawId, fields) -> Promise<boolean>    Both add their part to unsent and clear rejected
//   apply(lines, now) -> Promise<number>    pulled lines, through veraDiaryMerge.mergeLines. opinionAt, editedAt and
//                                           deletedAt are first turned into this device's clock (now: the answer's), and
//                                           every dated line gets its shift, this device's own too (contract.js). A row
//                                           keeps the rawId it has; a new one gets the candidate that matches, or null
//   settle(sent, results) -> Promise<void>  the Worker's answers to the lines as they were sent. accepted: the row keeps
//                                           the seq, and unsent loses the parts whose stamp is still the one sent (a write
//                                           made meanwhile stays unsent). rejected: the reason is kept
//   remove(viewer, rawIds) -> Promise<boolean>    raw ids, like the patches: turns rows into tombstones, and writes one
//                                           for an id with no row yet (the estimated ids a deleted line covers:
//                                           import.js, tombsForLine). One call is one deleted line with what it covers:
//                                           if any row in it is clean none is local, and a local one there already stops
//                                           being so; else all of them are
//   removeBefore(id, deletedAt) -> Promise<number>    the lines made under that id (madeUnder, else viewer), wherever they
//                                           are now: sessions started at or before it (start + shift) and opinions given
//                                           until then. deletedAt is on this device's clock. Tombstones stay
//   removeEmptied(viewer, seq) -> Promise<number>    a hard delete this device wasn't there for (emptiedSeq): the viewer's
//                                           rows with a seq at or before it, except tombstones and rows with something
//                                           unsent. Not one without a seq: no server had it
//   rekey(from, to) -> Promise<void>        rows only, and each but a tombstone gets madeUnder = from unless it has one:
//                                           every id keeps its own markers and deletedAt
//   rehash(salt) -> Promise<void>           every row under its new opaque id, old keys removed. The new server has nothing
//                                           yet: seq, rejected and every emptiedSeq go, and all parts a row has are unsent.
//                                           Also a new generation, so a write begun under the old salt can't leave a row
//                                           with an old id
//   meta(key) -> Promise<any>, setMeta(key, value) -> Promise<boolean>
//   reset() -> void                         the account-switch hook: synchronous
//   sweep() -> Promise<void>                the startup sweep
export function createDiaryStore(_host, _parts) {
  return {
    async open() { return false; },
    async get(_viewer, _id) { return null; },
    async lines(_viewer) { return []; },
    async patchSession(_viewer, _rawId, _fields) { return false; },
    async patchOpinion(_viewer, _rawId, _fields) { return false; },
    async apply(_lines, _now) { return 0; },
    async settle(_sent, _results) {},
    async remove(_viewer, _rawIds) { return false; },
    async removeBefore(_id, _deletedAt) { return 0; },
    async removeEmptied(_viewer, _seq) { return 0; },
    async rekey(_from, _to) {},
    async rehash(_salt) {},
    async meta(_key) { return null; },
    async setMeta(_key, _value) { return false; },
    reset() {},
    async sweep() {},
  };
}
