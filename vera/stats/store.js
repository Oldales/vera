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
//             skew               the answer's now - its request's sentAt, written with every answer (contract.js, TIMES: only
//                                to compare on this device). 0 before the first
//             viewer:<id>        { state, stateAt, deletedAt, emptiedSeq }: the Worker's record, and this device's own copy
//                                of deletedAt, so a device offline past the prune can't send old lines again. One for each
//                                id, merged ones too. deletedAt is in server time, so only an answer or a pull writes it: a
//                                Delete all that wasn't answered yet is in the outbox, with its time on this device's clock.
//                                Wherever an id's Delete all counts, it is the later of the two: a queued one with at
//                                counts as at + skew, one with serverAt as it is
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
//   A tombstone is sent when a server can have its line: it was clean, sent before or not, or it has a seq, whatever its
//   class is by now (a pull can add a clean copy to a row that isn't). So are those of the estimated ids that such a line's
//   delete covers, or another device would count the estimate again. Any other is local: true. An upload whose answer got
//   lost isn't known here; the next pull brings that line, and ends local.
// A line that was sent clean and turns out not to be: reclassify() makes its id a tombstone, which takes it off the server
//   and the other devices, and writes the line under rawAgain(rawId) with its real class. One transaction, so an app killed
//   halfway can't lose the line. Clean after all, it is sent under that id, as the old one is a tombstone for good.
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
//   patchSession(viewer, rawId, fields) -> Promise<boolean>    false: refused by a guard, or the row has a deletedAt
//   patchOpinion(viewer, rawId, fields) -> Promise<boolean>    Both are veraDiaryContract.written. It makes the
//                                           stamp, unless fields has an opinionAt for two rows (opinions.js).
//                                           rawId, here and in remove and reclassify: a row whose rawId is null is named by
//                                           its opaque id instead (64 hex digits; a raw id always has a ":")
//   apply(page) -> Promise<number>          a pull's whole answer, lines, viewers, aliases and markers as one list in seq
//                                           order, and its cursor, all in one transaction: a cursor saved without its rows
//                                           would skip them. How many rows changed. First of all every deletedAt on the
//                                           page, of its viewers and in wiped, is kept in the viewer's record, with
//                                           removeBefore: its lines are as the Worker has them after those. Then the
//                                           list:
//                                             a line     through veraDiaryMerge.mergeLines with pulled, its server times as
//                                                        they came. A row keeps the rawId it has; a new one gets the candidate
//                                                        that matches, or null, and goes through mergeLines(null, …): a
//                                                        Delete all that is still queued covers it too, or a merge after it
//                                                        takes the line to an id that the Delete all wasn't for. A line of
//                                                        a viewer that was merged away
//                                                        here already (the Worker hadn't heard) goes in under the kept
//                                                        one, with madeUnder, as in rekey
//                                             a viewer   its record is kept, then what emptiedSeq says went
//                                             an alias   what its emptiedSeq says went, then rekey(from, to)
//                                           What emptiedSeq says went: rows of that viewer with a seq at or before it. One
//                                           with a deletedAt leaves its tombstone. Rows with something unsent stay, and so do
//                                           rows without a seq: no server had them.
//                                           Last, when more is false and no rekeyViewer is queued: everything the Worker
//                                           has was pulled since it heard of the merges made here (sync.js, run), so an
//                                           unheard row with a seq, nothing unsent and no local is one it doesn't have,
//                                           and goes. The other rows lose unheard
//   settle(sent, results, { sentAt, now }) -> Promise<void>    the Worker's answers to the lines as they were sent. accepted:
//                                           the row keeps the seq and becomes veraDiaryContract.settled(row,
//                                           stamped(sent, { sentAt, now }), { device, skew }): a part written again meanwhile
//                                           stays unsent, and newer than the one that was sent. Then mergeLines(null, …): its
//                                           server time is only known now, and a Delete all can turn out to cover it.
//                                           rejected: the reason is kept,
//                                           unless a part was written since (its own stamp isn't the one sent)
//   remove(viewer, rawIds) -> Promise<boolean>    raw ids, like the patches: turns rows into tombstones, and writes one
//                                           for an id with no row yet. The first is the deleted line, the others what it
//                                           covers (the estimated ids: import.js, tombsForLine). Each is
//                                           veraDiaryContract.written(row, "delete", …), and judged on its own: its tombstone
//                                           is local only when no server can have the deleted line or the id's own row:
//                                           neither is clean, has a seq, or has a deletedAt without local
//   reclassify(viewer, rawId, adult) -> Promise<boolean>    a row that a server can have, clean or with a seq, and that isn't
//                                           clean after all: a tombstone that is sent
//                                           under its id, and the row as it was under rawAgain(rawId), with class adult, no
//                                           seq, and every part it has unsent. A row without a rawId only
//                                           leaves the tombstone: it is an opinion that came back on a deleted line, and
//                                           the title's own row has the rating. false: a guard, a tombstone, or no such
//                                           row: a row that no server can have only gets its class.
//                                           A row that turns clean loses local, in the same write as its class. Accepted:
//                                           a clean copy that a pull adds to a row that is "adult" already stays on the
//                                           server, until that row is deleted
//   removeBefore(id, deletedAt) -> Promise<number>    the lines made under that id (madeUnder, else viewer), wherever they
//                                           are now: sessions started at or before it and opinions given until then, all in
//                                           server time (contract.js, TIMES). deletedAt too: at the press this device's now +
//                                           skew, then again with the answer's and with every pulled record's. Tombstones
//                                           stay, without a clear given until then
//   rekey(from, to) -> Promise<void>        rows only, and each but a tombstone gets madeUnder = from unless it has one:
//                                           every id keeps its own markers and deletedAt. Two rows that meet: mergeLines
//                                           without pulled, and the row is unheard when the merge was made here, or when
//                                           one of the two was. Not for a merge that was pulled: that page brings the
//                                           Delete alls first, and the lines after its alias
//   rehash(salt) -> Promise<void>           every row under its new opaque id, old keys removed. The new server has nothing
//                                           yet: seq, rejected, unheard and every emptiedSeq go, the cursor goes back to 0,
//                                           and all parts a row has are unsent (no session on an opinion-only line). The
//                                           server times and …After stay: they are the true times, on any server. The page
//                                           that brought the new salt is never applied.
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
    async apply(_page) { return 0; },
    async settle(_sent, _results, _times) {},
    async remove(_viewer, _rawIds) { return false; },
    async reclassify(_viewer, _rawId, _adult) { return false; },
    async removeBefore(_id, _deletedAt) { return 0; },
    async rekey(_from, _to) {},
    async rehash(_salt) {},
    async meta(_key) { return null; },
    async setMeta(_key, _value) { return false; },
    reset() {},
    async sweep() {},
  };
}
