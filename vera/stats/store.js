import { veraDiaryContract } from "./contract.js";
import { createDiaryRows } from "./rows.js";

// The diary on this device: IndexedDB, who may write when, and what is loaded for a write. What a write does to the rows is in
// rows.js, which knows nothing of a database; every rule below that is about rows is there.
//
// THE LOCAL STORE
// One IndexedDB database per account, "veraDiary:<name>", where <name> is a hash of the account's id:
//   accountSession.auth()?.id (the main account's id, shared by its Stremio profiles), or the dxbi.syncAccount marker
//   while Stremio's profile is still loading on a cold start. Never the session key: a new key must open the same
//   diary. With neither, the "guest" database, which is deleted on sign-in.
// Object stores (version 1, and no upgrade per viewer):
//   lines   keyPath ["viewer", "id"]. Rows are contract lines plus the device-only fields. Indexes, so that a write loads only
//           what it can touch: "viewer", "madeUnder", "rejected", and "unsent" with an entry for each part in it
//   meta    { key, value }:
//             salt               the account's salt from the last answer. "" before the first one and while Cloud sync
//                                has never been on: rows are keyed with it, and rehash() gives them their real ids later
//             cursor             the seq up to which this device has everything: the upto of the last pull, or of a save
//                                of its own that came right after it (settle)
//             skew               the answer's now - its request's sentAt, written with every answer (contract.js, TIMES: only
//                                to compare on this device). 0 before the first
//             viewer:<id>        { state, stateAt, deletedAt, emptiedSeq }: the Worker's record, and this device's own copy
//                                of deletedAt, so a device offline past the prune can't send old lines again. One for each
//                                id, merged ones too. deletedAt is in server time, so only an answer or a pull writes it: a
//                                Delete all that wasn't answered yet is in the outbox, with its time on this device's clock.
//                                Wherever an id's Delete all counts, it is the later of the two: a queued one with at
//                                counts as at + skew, one with serverAt as it is
//             marker:<viewer>:<name>[:<device>]    when an import, opinion-copy or cutover marker was set. Like deletedAt: in
//                                server time, written by an answer or a pull; one that wasn't answered yet is in the outbox
//             open:<playbackId>  a session still playing, so a WebView restart can finish it
//             alias:<from>       { to, heard }: the viewer it was merged into. heard: a pull brought it, so the Worker has made
//                                its lines the kept viewer's. A merge made here isn't heard until then
//             outbox             queued operations: Delete all with its ids and device time, rekeyViewer, hide, restore
//                                and mark
//             recent-fetches     when meta-fetch.js made its last lookups, so a reload can't start the minute over
//             series-merge       which shows are seasons of another one: id -> { verdict, until } (series-merge-client.js)
//             poster:<titleId>   the poster cache
//             old-titles         { titleId: { adult: "clean" or "adult", year, cast, … } }: what the details of the titles with
//                                an old total said (import.js, legacyLines)
//             import:<viewer>    { titleId: "done", or how many runs couldn't look it up }, while an import isn't finished
//
// THE ROWS OF ONE LINE
// Two viewers that are merged stay two sets of rows here. The aliases say which are read together: the rows of one id whose
// viewers lead, alias by alias, to the same one. Nothing is joined in the store, because this device can't know what the
// Worker will make of them: a Delete all of one of the ids can be on its way, or one of the rows be gone there.
//   Read    veraDiaryMerge.asOne over all of them, on every read.
//   Write   on one row of them. A session goes to a row that has the session, if there is one, and of two to one whose
//           class isn't "clean" first. Anything else to a live one (not a tombstone) whose class isn't "clean" first, so
//           that nothing leaves the device next to it; else the asked viewer's own; else a new row under the asked viewer.
//           Never another clean one: another device can have merged that id into someone else, and this Worker or a new one
//           can hear of that first and give the write to them. The others go into written and nextStamp as `also`: the write
//           has to beat what is on them. A delete is written on every row, each time with the others as `also`. So is a class
//           (reclassify), on every live one.
//   Class   a patch never makes a row's class cleaner. A new row gets the joined class (merge.js) of the live rows it is
//           read with and of fields.adult; with neither it is "legacy". "legacy" is classPending: it waits for the title's
//           details. On a row that is there only a session counts: when that joined class isn't "clean", a clean row becomes
//           "legacy" and stays here. When the joined class is "adult" the row's classPending goes, or a lookup of the title
//           could make a line with a marked stream clean again. A row that stops being clean without a seq gets seq 0: a
//           server can have it, because an upload can be on its way. "adult" is reclassify's to write, for it has to take
//           such a line off the server.
//   Sent    each by itself, under madeUnder, else the viewer it is held under. The Worker knows the alias, and joins them.
//   Pulled  a line merges with the row of its own [viewer, id] only. The others with something unsent only learn from it
//           (veraDiaryContract.settled), because the Worker will join them with that line.
//   Dropped when a pull is done (more is false), a row that isn't where the Worker has its line. That place is, for the id
//           it was made under (madeUnder, else viewer), what a heard alias of it says, else that id itself. If it isn't the
//           row's own viewer the row goes, unless something in it is unsent, it is local, or its seq is past the cursor (an
//           upload's answer: its line is still to be pulled). By then the Worker's line has been pulled, or there is none.
//           What only this device knows goes to the row there, if there is one: a missing rawId, the joined class (merge.js),
//           classPending and streamStubs (over STUBS: "legacy" for good), and the fields wireLine left out.
//
// Two guards, not one:
//   Local writes (recorder, opinions, deletes, applied pulls) check the account's identity and a reset generation, both read
//   when the write starts and again inside the transaction's turn. Only the account-switch hook bumps the generation.
//   So a write begun before sign-out can't land after signing back in, while turning Cloud sync off or changing the
//   server (both bump the session epoch) never drops a recorder or opinion write.
//   Network replies and queue sends check accountSession.isCurrent(snapshot): snapshot before the first await, check
//   after each one. A reply from the old server is never applied.
// The salt is no guard. An id is hashed before the transaction (crypto.subtle would end it), so every local write that names
//   its line by a raw id reads the salt again inside: is it another one by now, the write starts over with the new id. It is
//   never refused for that and never leaves a row with an old id. rehash() does the same for a row written while it hashed.
//   apply and settle change nothing when their answer's salt isn't the stored one.
//   A copy of the server has the same salt, so what an answer changes (apply, settle, opDone, a skew, a marker) is also
//   checked inside its transaction: current() is accountSession.isCurrent for the request's snapshot, and when it says no
//   nothing is written. The epoch goes up before endpointChanged's rehash, so one of the two sees the other.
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
//   get(viewer, id) -> Promise<line | null>, lines(viewer) -> Promise<line[]>
//                                           read as one line for each id (above), tombstones included. viewer: one that isn't
//                                           merged away here
//   waiting() -> Promise<row[]>             the rows as they are stored, each under its own viewer, that have something to
//                                           send: unsent names a part of their wireLine, and no rejected. For the queue
//   pending() -> Promise<row[]>             the rows that wait for their title's details (classPending). For the recorder
//   family(viewer) -> Promise<string[]>     the viewer and every id that was merged into it, here or elsewhere
//   addOp(op) -> Promise<boolean>           one more operation in the outbox, unless it is there as it is. A viewer hidden or
//                                           restored takes the place of the other one that still waits for it
//   patchSession(viewer, rawId, fields, { again }) -> Promise<"saved" | "over" | "refused">
//                                           fields: all of the session's, with the title's labels and adult, since there may
//                                           be no row yet. again: this line was saved before.
//                                           over: nothing is written, and never will be (recorder.js, flush): one of its rows
//                                           has a deletedAt, or none has a session and either again is set or
//                                           fields.start + skew is at or before the Delete all of `viewer`. Written again it
//                                           would have its old start, and the Worker would refuse it for good.
//                                           refused: nothing is written, but the line isn't over: a guard, no IndexedDB, or
//                                           the transaction failed.
//                                           On a row that is there adult isn't written as it is (Class, above). streamStubs
//                                           are added to the ones it has, each once, never put in their place
//   patchOpinion(viewer, rawId, fields) -> Promise<boolean>    fields: { opinion, opinionAt?, titleId, type, name, adult? }.
//                                           opinionAt: only for one rating on two lines (opinions.js), else the stamp is made
//                                           here. What is written:
//                                             a live row     opinion and its stamp, nothing else of fields
//                                             a new row, or a like or dislike on a tombstone     a whole opinion-only line:
//                                                            source "opinion", this device, day "", start, end and seconds 0,
//                                                            finished false, editedAt now, its labels from a live row it is
//                                                            read with, else from fields, and its class (Class, above)
//                                             a clear on a tombstone     opinion and its stamp
//                                             a clear, and no row of the line has an opinion     nothing: true
//                                           false: nothing is written: a guard, no IndexedDB, the transaction failed, or an
//                                           opaque id (below) that no row has
//                                           Both patches are veraDiaryContract.written, on the row that THE ROWS OF ONE LINE
//                                           says. A row without a rawId gets this one.
//                                           rawId, here and in remove and reclassify: a row whose rawId is null is named by
//                                           its opaque id instead (64 hex digits; a raw id always has a ":"). A new salt
//                                           drops such a row, so that id is never hashed again and never makes a row
//   apply({ lines, viewers, aliases, markers, upto, more, salt, current }) -> Promise<{ changed, more, refused? }>    a whole round of a pull
//                                           (contract.js): lines is what newestCopies gives, upto the cursor to save, more
//                                           whether the last answer's seq was past it. All in one transaction: a cursor saved without its rows would skip them. First the deletedAt
//                                           of every viewer record in it, then their emptiedSeq, then all four as one list by
//                                           seq, with one seq aliases, lines, viewers, markers. changed: how many rows. more: pull again from the saved
//                                           cursor, because the round says so or because the cursor went back to 0.
//                                             a deletedAt    kept, and removeBefore with it, before any line: a line can have
//                                                        been joined from another id since, and a waiting rating would go
//                                                        under that id with it, where this Delete all doesn't count. When it
//                                                        takes a session or an opinion that was unsent off a row with a
//                                                        seq, the cursor goes back to 0 instead of to upto: what
//                                                        waited had won from the pulled one, which isn't here any more, and
//                                                        the Worker can still have that. The next time nothing is left to
//                                                        take, so this ends
//                                             an emptiedSeq    before any line too: a line made again under an id that
//                                                        went would join the old row, and give it its own new seq. The
//                                                        rows of that viewer with a seq at or before it go. One with a
//                                                        deletedAt leaves its tombstone. Rows with something unsent stay,
//                                                        and so do rows without a seq: no server had them
//                                             a line     through veraDiaryMerge.mergeLines with pulled, its server times as
//                                                        they came. A row keeps the rawId it has; a new one gets the candidate
//                                                        that matches, or null, and goes through mergeLines(null, …): a
//                                                        Delete all that is still queued covers it too. Then the other rows
//                                                        that are read with it: each with something unsent becomes
//                                                        settled(row, line, …), and when that leaves nothing unsent it gets
//                                                        the higher of the two seqs
//                                             a viewer   the rest of its record is kept.
//                                                        A record that isn't deleted takes the rejected VIEWER_DELETED off the
//                                                        rows made under that id (madeUnder, else viewer), or under one
//                                                        whose heard aliases lead to it: they are sent again
//                                             an alias   kept, as heard, over the one there is. When its `to` leads back to
//                                                        its `from` here (merged the other way round on this device), the
//                                                        alias of `to` goes: the Worker's direction counts. No row moves.
//                                                        When the id it leads to isn't deleted, VIEWER_DELETED goes off the
//                                                        rows made under `from`, or under one that leads to it, as above
//                                           Last, when more is false: the rows to drop (THE ROWS OF ONE LINE)
//   settle(sent, results, { sentAt, now, salt, prev, seq, current }) -> Promise<void>    the Worker's answers to the lines as they were sent. sent:
//                                           [{ viewer, line }], viewer being the row's own; results[i] answers sent[i].
//                                           accepted: the row keeps the seq and becomes veraDiaryContract.settled(row,
//                                           stamped(line, { sentAt, now }), { device, skew }): a part written again meanwhile
//                                           stays unsent, and newer than the one that was sent. Then mergeLines(null, …): its
//                                           server time is only known now, and a Delete all can turn out to cover it. When that
//                                           takes a session or an opinion off the row, the cursor goes back to 0, as in apply:
//                                           what went can have hidden an older one that the Worker still has
//                                           rejected: the reason is kept, unless a part was written since: every part's own
//                                           stamp in the row's wireLine of now has to be the sent line's
//                                           In the same transaction, with a Delete all still queued: the second one that
//                                           sync.js (run) describes, right after it, and removeBefore with its time: only
//                                           for lines that the Worker took.
//                                           Then, still in it, when the stored cursor is prev and nothing here sent it back
//                                           to 0: this save is all that changed, and the answer has it. So the lines in the
//                                           results are applied as a last round with only lines and seq for upto would be, and
//                                           the cursor becomes seq. In any other case a line in the results is left alone, as
//                                           is the cursor: the next pull brings it
//   opDone(op, answer, current) -> Promise<void>     the Worker's 2xx answer to an operation of the outbox, all in one transaction.
//                                           Nothing changes when the answer's salt isn't the stored one. Else the operation
//                                           goes off the outbox. With { full: true } that is all. Else: a Delete all: for each of its ids its record gets
//                                           answer.deletedAt, the later of the two, and removeBefore(id, answer.deletedAt),
//                                           and the cursor goes back to 0. The record is what rehash tells a new server,
//                                           which can come before the next pull. A hide or restore: the id's
//                                           record says hidden or restored, until a pull brings the Worker's. A mark: the
//                                           marker gets answer.at. An app killed before it sends the operation again
//   remove(viewer, ...deletes) -> Promise<boolean>    all of them in one transaction, or none. Each is a list of raw ids, like
//                                           the patches: turns rows into tombstones, and writes one
//                                           for an id with no row yet. The first is the deleted line, which can have
//                                           several rows, the others what it covers (the estimated ids: import.js,
//                                           tombsForLine). Each row of those ids is veraDiaryContract.written(row,
//                                           "delete", …), and judged on its own: its tombstone is local only when no
//                                           server can have the deleted line or the id's own row: neither is clean, has a
//                                           seq, or has a deletedAt without local. An id that several lines cover: of any
//                                           of them, whatever their order (WatchDiarySpec, deletes_together)
//   reclassify(viewer, rawId, adult) -> Promise<boolean>    each live row of the line. One that a server can have, clean or
//                                           with a seq, and that isn't clean after all: a tombstone that is sent
//                                           under its id, and the row as it was under rawAgain(rawId), with class adult, no
//                                           seq, and every part it has unsent. A row without a rawId only
//                                           leaves the tombstone: it is an opinion that came back on a deleted line, and
//                                           the title's own row has the rating. false: a guard, a tombstone, or no such
//                                           row: a row that no server can have only gets its class.
//                                           Rows of the line that no server can have go along to that other id. clean and
//                                           legacy only settle a class that still waits (classPending). clean leaves out
//                                           another viewer's row with stream names of its own, and legacy every other
//                                           viewer's: those get their own lookup. When a row of the line is adult, clean
//                                           and legacy are adult too: it is one title.
//                                           A row that turns clean loses local, in the same write as its class. Accepted:
//                                           a clean copy that a pull adds to a row that is "adult" already stays on the
//                                           server, until that row is deleted
//   deleteAll(viewer) -> Promise<boolean>   Delete all, pressed on this device: the queued { op: "deleteAll", viewers, at }
//                                           and removeBefore(id, at + skew) for each of its ids, in one transaction. An app
//                                           killed in between would have deleted here only, or have sent a Delete all that
//                                           nobody saw happen. viewers: `viewer`, every id merged into it here and the
//                                           madeUnder of its rows. false: refused by a guard
//   removeBefore(id, deletedAt) -> Promise<number>    the lines made under that id (madeUnder, else viewer), wherever they
//                                           are now: sessions started at or before it and opinions given until then, all
//                                           in server time (contract.js, TIMES). deletedAt too: at the press this
//                                           device's now + skew (deleteAll), then again with the answer's and with every
//                                           pulled record's. A tombstone stays as it is, a clear on it too. Whenever it
//                                           takes a session or an opinion that was unsent off a row with a seq, the
//                                           cursor goes back to 0 (apply says why)
//   cutOf(viewer) -> Promise<number>        until when everything of the viewer was deleted (Delete all), in server time; 0: never
//   merged(from, to) -> Promise<void>       two viewers merged on this device: the alias, not heard, and the queued
//                                           rekeyViewer, in one transaction. No row changes. Nothing at all when from is
//                                           merged already, or when to leads to it: the Worker does nothing then either
//   rehash(salt, current) -> Promise<void>  a new server, or a pruned account: all of this in one transaction, so an app
//                                           killed halfway does it again. Every row under its new opaque id, old keys
//                                           removed. With the stored salt (sync.js, endpointChanged) the ids are the same:
//                                           then no key is removed, and a row without a rawId stays and is sent too. Only a
//                                           new salt drops that one. The new server has nothing yet: rejected and every
//                                           emptiedSeq go, and seq too, but it is 0 on a live row that isn't clean and had
//                                           one: another device can send its clean copy there, and found 18+ this one has to
//                                           delete it. No alias is heard, the cursor goes back to 0, and all parts a row
//                                           has are unsent (no session on an opinion-only line). The server times and …After
//                                           stay: they are the true times, on any server. The page that brought the new salt
//                                           is never applied.
//                                           The salt is saved in the same transaction, and it is no new generation: a local
//                                           write begun under the old one is kept, under its new id (Two guards, above).
//                                           What else the server has to know goes in front of the outbox, in this order,
//                                           because what is queued there already is newer. For each viewer:<id> with a
//                                           deletedAt, a deleteAll for that id alone with it as serverAt; each alias, as a
//                                           rekeyViewer; a hideViewer for each id whose record says hidden or deleted; each
//                                           marker, as a mark with its time as serverAt. None that is queued as it is, and
//                                           no alias whose rekeyViewer still is. Without the Delete alls the new server
//                                           would take deleted lines from a device that never heard of them
//   meta(key) -> Promise<any>, setMeta(key, value, current?) -> Promise<boolean>
//   account() -> string                     whose diary this is, "" for the guest's
//   sessions() -> Promise<[playbackId, entry][]>    every open:<playbackId>
//   saveSession(playbackId, entry, instead?, trace?) -> Promise<boolean>    writes one, or takes it away (null). instead: the
//                                           playbackId whose entry goes in the same transaction, or becomes trace
//   reset() -> void                         the account-switch hook: synchronous
//   sweep() -> Promise<void>                the startup sweep
export function createDiaryStore(host, parts) {
  const C = veraDiaryContract;
  const PREFIX = "veraDiary:", LIST = "dxbi.diaryDbs", MARKER = "dxbi.syncAccount";
  const REFUSED = Symbol("refused"), AGAIN = Symbol("again");
  const PREFIXES = ["alias:", "viewer:", "marker:"], KEYS = ["salt", "cursor", "skew", "outbox"], OPEN = "open:";
  const MOST_GETS = 400; // more rows than this by themselves take longer than all of them at once
  const log = (...args) => host.log(...args);

  let generation = 0;
  let connection = null; // { name, db: a promise, open: the database once it is there }
  const deleting = new Map(); // name -> until it is gone
  const names = new Map();

  // ---- Whose diary ----
  const saved = (key, value) => {
    try {
      const storage = host.localStorage();
      if (value === undefined) return storage?.getItem(key) ?? null;
      if (value === null) storage?.removeItem(key);
      else storage?.setItem(key, value);
    } catch { /* (no localStorage: the sweep goes by indexedDB.databases()) */ }
    return null;
  };
  const accountId = () => host.accountSession().auth()?.id || saved(MARKER) || "";
  const nameOf = async (id) => {
    if (!id) return `${PREFIX}guest`;
    if (!names.has(id)) names.set(id, `${PREFIX}${(await C.opaqueId("vera-diary:", id)).slice(0, 32)}`);
    return names.get(id);
  };
  const guard = () => ({ id: accountId(), generation });
  const holds = (one) => one.generation === generation && one.id === accountId();
  const listed = () => {
    try { return JSON.parse(saved(LIST) || "[]").filter((name) => typeof name === "string" && name.startsWith(PREFIX)); } catch { return []; }
  };
  const list = (name, there) => {
    const others = listed().filter((one) => one !== name);
    saved(LIST, JSON.stringify(there ? [...others, name] : others));
  };

  // ---- The database ----
  const ask = (request) => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const forget = (one) => {
    if (connection === one) connection = null;
    one.closed = true;
    one.open?.close();
  };
  const wipe = (name) => {
    if (deleting.has(name)) return deleting.get(name);
    const factory = host.indexedDB();
    if (!factory) return Promise.resolve();
    const gone = ask(factory.deleteDatabase(name)).then(() => list(name, false), (error) => log("diary: a database is still there:", error?.name))
      .finally(() => deleting.delete(name));
    deleting.set(name, gone);
    return gone;
  };
  const opened = (factory, name) => {
    const request = factory.open(name, 1);
    request.onupgradeneeded = () => {
      const lines = request.result.createObjectStore("lines", { keyPath: ["viewer", "id"] });
      for (const key of ["viewer", "madeUnder", "rejected", "adult"]) lines.createIndex(key, key);
      lines.createIndex("unsent", "unsent", { multiEntry: true });
      request.result.createObjectStore("meta", { keyPath: "key" });
    };
    return ask(request);
  };
  const connect = async (by) => {
    const name = await nameOf(by.id);
    while (deleting.has(name)) await deleting.get(name);
    const factory = host.indexedDB();
    if (!factory || !holds(by)) return null;
    if (connection?.name === name) return connection.db;
    if (connection) forget(connection);
    list(name, true);
    const one = { name, open: null, closed: false };
    one.db = opened(factory, name).then((db) => {
      if (one.closed) { db.close(); return null; }
      one.open = db;
      db.onversionchange = () => forget(one);
      db.onclose = () => forget(one);
      return db;
    }, (error) => { forget(one); throw error; });
    connection = one;
    return one.db;
  };

  // One transaction. Nothing but its own requests may be waited for in `body`, or it ends
  const transaction = async (by, mode, body) => {
    for (let attempt = 0; ; attempt++) {
      const db = await connect(by);
      if (!db) return REFUSED;
      let tx;
      try { tx = db.transaction(["lines", "meta"], mode); } catch (error) {
        // (the browser closed it)
        if (connection?.open === db) forget(connection);
        if (attempt) throw error;
        continue;
      }
      const done = new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error || new Error("The diary's transaction ended."));
      });
      done.catch(() => {});
      let out;
      try { out = await body(tx); } catch (error) {
        try { tx.abort(); } catch { /* (it had ended) */ }
        throw error;
      }
      if (out === REFUSED || out === AGAIN) { try { tx.abort(); } catch { /* (nothing was asked of it) */ } return out; }
      await done;
      return out;
    }
  };

  const readMeta = async (tx) => {
    const store = tx.objectStore("meta");
    const range = (prefix) => IDBKeyRange.bound(prefix, `${prefix}\uffff`);
    const found = await Promise.all([...KEYS.map((key) => ask(store.get(key))), ...PREFIXES.map((prefix) => ask(store.getAll(range(prefix))))]);
    return new Map(found.flat().filter(Boolean).map(({ key, value }) => [key, value]));
  };

  // What a change needs of the rows, before it is made
  const loader = (tx, rows) => {
    const store = tx.objectStore("lines");
    let whole = false;
    const add = async (requests) => { for (const found of await Promise.all(requests)) rows.add([found].flat().filter(Boolean)); };
    const by = (index, value) => ask(store.index(index).getAll(value));
    const load = {
      async all() {
        if (!whole) await add([ask(store.getAll())]);
        whole = true;
      },
      // [viewer, id] pairs, each with the rows that can be read with it. more: ids of aliases that are only being heard of
      async ids(pairs, more = []) {
        const linked = [...rows.linked(), ...more];
        const keys = new Map(pairs.flatMap(([viewer, id]) => [...new Set([viewer, ...linked])].map((one) => [`${one} ${id}`, [one, id]])));
        if (whole) return;
        if (keys.size > MOST_GETS) await load.all();
        else await add([...keys.values()].map((key) => ask(store.get(key))));
      },
      async viewers(ids) { if (!whole) await add([...new Set(ids)].map((id) => by("viewer", id))); },
      async made(ids) { if (!whole) await add([...new Set(ids)].flatMap((id) => [by("viewer", id), by("madeUnder", id)])); },
      async refused() { if (!whole) await add([by("rejected", C.REJECT.VIEWER_DELETED)]); },
      // The rows that a pull which ends here can drop, and those there. aliases: as they will be
      async astray(aliases) {
        await load.viewers(aliases.keys());
        if (!whole) await add([by("madeUnder")]);
        const pairs = [...rows.rows.values()].filter((row) => (aliases.get(row.madeUnder || row.viewer) ?? row.madeUnder ?? row.viewer) !== row.viewer)
          .map((row) => [row.viewer, row.id]);
        if (pairs.length) await load.ids(pairs, [...aliases.values()]);
      },
    };
    return load;
  };
  const aliasesWith = (rows, heard = []) => new Map([
    ...rows.aliasList().filter(([, { heard: known }]) => known).map(([from, { to }]) => [from, to]), ...heard.map(({ from, to }) => [from, to]),
  ]);

  // A change of the diary: body gets the rules (rows.js) and what loads the rows, and all it changed is written at once.
  // current: for what an answer changes. salt: the one its ids were made with
  const change = async (body, { by = guard(), current, salt } = {}) => {
    try {
      return await transaction(by, "readwrite", async (tx) => {
        const meta = await readMeta(tx);
        if (!holds(by) || (current && !current())) return REFUSED;
        if (salt !== undefined && (meta.get("salt") || "") !== salt) return AGAIN;
        const rows = createDiaryRows({ meta, device: host.stats().device(), now: host.now, log });
        const out = await body(rows, loader(tx, rows));
        if (out === AGAIN || out === REFUSED) return out;
        // (the server or the account can have changed while the rows were read)
        if (current && !current()) return REFUSED;
        const [lines, keys] = [tx.objectStore("lines"), tx.objectStore("meta")];
        for (const [key, row] of rows.changedRows) {
          if (row) lines.put(row);
          else lines.delete(key.split(" "));
        }
        for (const [key, value] of rows.changedMeta) {
          if (value === null) keys.delete(key);
          else keys.put({ key, value });
        }
        return out;
      });
    } catch (error) {
      log("diary: not saved:", error?.name, error?.message);
      return REFUSED;
    }
  };
  const look = async (body, none) => {
    const by = guard();
    try {
      const out = await transaction(by, "readonly", async (tx) => {
        const rows = createDiaryRows({ meta: await readMeta(tx), device: "", now: host.now, log });
        return body(rows, loader(tx, rows), tx);
      });
      return out === REFUSED || !holds(by) ? none : out;
    } catch (error) {
      log("diary: not read:", error?.name, error?.message);
      return none;
    }
  };

  const meta = (key) => look(async (_rows, _load, tx) => (await ask(tx.objectStore("meta").get(key)))?.value ?? null, null);
  // A raw id always has a ":", an opaque one never
  const lineOf = async (salt, raw) => (raw.includes(":") ? { id: await C.opaqueId(salt, raw), rawId: raw } : { id: raw, rawId: null });
  /** A write that names its lines by raw ids: with another salt by now it starts over with the new ids. */
  const named = async (raws, body) => {
    const by = guard();
    for (let attempt = 0; attempt < 5; attempt++) {
      const salt = (await meta("salt")) || "";
      const lines = await Promise.all(raws.map((raw) => lineOf(salt, raw)));
      const out = await change((rows, load) => body(rows, load, lines), { by, salt });
      if (out !== AGAIN) return out;
    }
    return REFUSED;
  };
  /** A change that takes pulled lines: what they were made from is only looked up for lines that are new here. */
  const pulling = async (salt, lines, body, current) => {
    const by = guard(), known = new Map();
    for (;;) {
      const wanted = new Set();
      const rawIdOf = ({ id }) => {
        if (!known.has(id)) wanted.add(id);
        return known.get(id) ?? null;
      };
      const out = await change(async (rows, load) => {
        const done = await body(rows, load, rawIdOf);
        return wanted.size ? AGAIN : done;
      }, { by, current, salt });
      if (out !== AGAIN || !wanted.size) return out;
      for (const id of wanted) known.set(id, null);
      // (two viewers can have the id, and only one of them the session it was made from)
      for (const line of lines) {
        if (!wanted.has(line.id) || known.get(line.id)) continue;
        for (const raw of C.rawIdCandidates(line)) if (await C.opaqueId(salt, raw) === line.id) { known.set(line.id, raw); break; }
      }
    }
  };
  // Something here has to go to the Worker
  const told = (out, viewer) => { if (out !== REFUSED) parts.queue?.add(viewer); return out; };

  return {
    async open() {
      try { return !!(await connect(guard())); } catch (error) { log("diary: can't be opened:", error?.name); return false; }
    },
    async get(viewer, id) {
      const { id: one } = await lineOf(id.includes(":") ? (await meta("salt")) || "" : "", id);
      return look(async (rows, load) => { await load.ids([[viewer, one]]); return rows.read(viewer, one); }, null);
    },
    lines(viewer) {
      return look(async (rows, load) => { await load.viewers(rows.family(viewer)); return rows.readAll(viewer); }, []);
    },
    // (every row that waits for something names it in unsent)
    waiting() { return look(async (rows, _load, tx) => (await unsentRows(tx)).filter((row) => rows.waits(row)), []); },
    // (not by unsent: a pull can take the last of it off a row whose class still waits)
    pending() { return look(async (_rows, _load, tx) => (await ask(tx.objectStore("lines").index("adult").getAll("legacy"))).filter((row) => row.classPending), []); },
    async patchSession(viewer, rawId, fields, { again = false } = {}) {
      const out = await named([rawId], async (rows, load, [{ id }]) => {
        await load.ids([[viewer, id]]);
        return rows.patchSession(viewer, id, rawId, fields, { again });
      });
      return out === REFUSED ? "refused" : told(out, viewer);
    },
    async patchOpinion(viewer, rawId, fields) {
      const out = await named([rawId], async (rows, load, [line]) => {
        await load.ids([[viewer, line.id]]);
        return rows.patchOpinion(viewer, line.id, line.rawId, fields);
      });
      return told(out, viewer) === true;
    },
    async apply({ current, salt, ...page }) {
      const out = await pulling(salt, page.lines || [], async (rows, load, rawIdOf) => {
        const { lines = [], viewers = [], aliases = [] } = page;
        const heard = aliases.flatMap(({ from, to }) => [from, to]);
        await load.ids(lines.map((line) => [line.viewer, line.id]), heard);
        await load.made(viewers.filter((one) => one.deletedAt).map((one) => one.viewer));
        await load.viewers(viewers.filter((one) => one.emptiedSeq).map((one) => one.viewer));
        if (viewers.length || aliases.length) await load.refused();
        if (!page.more) await load.astray(aliasesWith(rows, aliases));
        return rows.apply(page, rawIdOf);
      }, current);
      return out === REFUSED || out === AGAIN ? { changed: 0, more: false, refused: true } : out;
    },
    async settle(sent, results, { current, salt, ...times }) {
      const lines = results.filter((one) => one?.line).map((one) => one.line);
      await pulling(salt, lines, async (rows, load, rawIdOf) => {
        await load.ids([...sent.map(({ viewer, line }) => [viewer, line.id]), ...lines.map((line) => [line.viewer, line.id])]);
        await load.made(rows.ops().filter((op) => op.op === "deleteAll" && op.at != null).flatMap((op) => op.viewers));
        if (rows.cursor() === times.prev) await load.astray(aliasesWith(rows));
        return rows.settle(sent, results, times, rawIdOf);
      }, current);
    },
    async opDone(op, answer, current) {
      await change(async (rows, load) => {
        if (op.op === "deleteAll") await load.made(op.viewers);
        rows.opDone(op, answer);
      }, { current, salt: answer.salt });
    },
    family(viewer) { return look((rows) => rows.family(viewer), [viewer]); },
    async addOp(op) { return (await change((rows) => { rows.addOp(op); return true; })) === true; },
    async remove(viewer, ...deletes) {
      const out = await named(deletes.flat(), async (rows, load, lines) => {
        await load.ids(lines.map(({ id }) => [viewer, id]));
        let from = 0;
        for (const { length } of deletes) if (!rows.remove(viewer, lines.slice(from, from += length))) return REFUSED;
        return true;
      });
      return told(out, viewer) === true;
    },
    async reclassify(viewer, rawId, adult) {
      const again = rawId.includes(":") ? [C.rawAgain(rawId)] : [];
      const out = await named([rawId, ...again], async (rows, load, [line, copy]) => {
        await load.ids([line, copy].filter(Boolean).map(({ id }) => [viewer, id]));
        return rows.reclassify(viewer, line.id, adult, copy);
      });
      return told(out, viewer) === true;
    },
    async deleteAll(viewer) {
      return told(await change(async (rows, load) => {
        await load.made(rows.family(viewer)); // (one made under these can be another viewer's by now)
        await load.made([...rows.rows.values()].map((row) => row.madeUnder).filter(Boolean));
        return rows.deleteAll(viewer);
      }), viewer) === true;
    },
    async removeBefore(id, deletedAt) {
      const out = await change(async (rows, load) => {
        await load.made([id]);
        const { count, waited } = rows.removeBefore(id, deletedAt);
        if (waited) rows.set("cursor", 0);
        return count;
      });
      return out === REFUSED ? 0 : out;
    },
    /** Everything of the viewer until then was deleted, in server time; 0: never. */
    cutOf(viewer) { return look((rows) => Math.max(0, ...rows.family(viewer).map((id) => rows.cutOf(id))), 0); },
    async merged(from, to) { await change((rows) => { rows.merged(from, to); }); },
    async rehash(salt, current) {
      const by = guard(), ids = new Map();
      for (;;) {
        const wanted = new Set();
        const out = await change(async (rows, load) => {
          await load.all();
          if (salt !== (rows.get("salt") || "")) {
            for (const { rawId } of rows.rows.values()) if (rawId && !ids.has(rawId)) wanted.add(rawId);
          }
          if (wanted.size) return AGAIN;
          rows.rehash(salt, (rawId) => ids.get(rawId));
          return true;
        }, { by, current });
        if (out !== AGAIN) return;
        const raws = [...wanted];
        for (let i = 0; i < raws.length; i += 500) {
          await Promise.all(raws.slice(i, i + 500).map(async (raw) => { ids.set(raw, await C.opaqueId(salt, raw)); }));
        }
      }
    },
    meta,
    async setMeta(key, value, current) {
      return (await change((rows) => { rows.set(key, value); return true; }, { current })) === true;
    },
    account() { return accountId(); },
    sessions() {
      return look(async (_rows, _load, tx) => (await ask(tx.objectStore("meta").getAll(IDBKeyRange.bound(OPEN, `${OPEN}\uffff`))))
        .map(({ key, value }) => [key.slice(OPEN.length), value]), []);
    },
    async saveSession(playbackId, entry, instead, trace = null) {
      return (await change((rows) => {
        if (instead) rows.set(OPEN + instead, trace);
        rows.set(OPEN + playbackId, entry);
        return true;
      })) === true;
    },
    reset() {
      generation++;
      if (!connection) return;
      const { name } = connection;
      forget(connection);
      wipe(name);
    },
    async sweep() {
      const factory = host.indexedDB();
      if (!factory) return;
      const keep = new Set(await Promise.all([accountId(), saved(MARKER) || accountId()].map(nameOf)));
      let there = [];
      try { there = (await factory.databases?.() || []).map(({ name }) => name); } catch { /* (the list has them) */ }
      const all = [...new Set([...there, ...listed()])].filter((name) => name?.startsWith(PREFIX) && !keep.has(name) && name !== connection?.name);
      await Promise.all(all.map(wipe));
    },
  };

  async function unsentRows(tx) {
    const found = await ask(tx.objectStore("lines").index("unsent").getAll());
    return [...new Map(found.map((row) => [`${row.viewer} ${row.id}`, row])).values()];
  }
}
