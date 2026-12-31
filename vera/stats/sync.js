import { veraDiaryContract } from "./contract.js";
import { syncPack } from "../sync/pack.js";

// Talks to the Worker's /diary (API in contract.js).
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
//                                                 something is still waiting. undefined: nothing, everything waits, and until a
//                                                 /sync brings one again only the page asks /diary.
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
//                                                 why: "sync" (heard) | "edit" (on Stats) | "page" (Stats opens). "page" doesn't wait
//                                                 for the backoff. true: all of it is done. Called during a run it is that run
//   marker(viewer, name, device?) -> Promise<number>
//                                                 when it was set, 0 when it wasn't: store meta, else the mark in the outbox
//                                                 (its time + skew). A viewer others were merged into: 0 until all of those ids
//                                                 have it, then the latest of them.
//                                                 device: for the cutover, which is one per device
//   ownMarker(viewer, name) -> Promise<number>    the same for this id alone, whoever was merged into it
//   mark(viewer, name, device?) -> Promise<{ at, first }>
//                                                 one operation for the outbox, which is enough for marker(). first: this device
//                                                 didn't know of one (another can have set it earlier). at 0: it wasn't kept
//   state() -> { on, quotaFull, lastAt }          for the page
// Called by vera/sync/cloud-sync.js through veraStats:
//   viewersSeen(ids)       every viewer id present after each `viewers` merge, the first pull included. One that the diary
//                          has as hidden or deleted is restored, and one that a later pull says was hidden before
//                          this list was merged
//   viewersPurged(ids)     purgeDeleted's `sure` ids, after its early returns, on every sync: hidden once
//   viewersMerged(aliases) { from: to } when profiles merge: store.merged for each
//   endpointChanged()      migrateForEndpoint: store.rehash with the stored salt, so all of it is sent again even when the
//                          new server is a copy with the same salt. When its salt is another one, the first answer says so
//                          and run() re-hashes once more. Operations go before lines, as always
//   syncToggled(on)        Cloud sync switched. The /sync that goes then takes along what waited
//   accountReady()         after every reconcileAccount(), and when nobody is signed in and this device is no account's: once for
//                          an account or a guest, what waits from an earlier start. For an account the sweep before it
//   reset()                account switch: synchronous
export function createDiarySync(host, parts) {
  const C = veraDiaryContract, { ALONG_LINES, UPLOAD_LINES } = C.NUMBERS;
  const TIMEOUT = 20000, SOON = 5000, UNPACKED = 64 * 1024 * 1024;
  const MOST_REQUESTS = 400; // more than a full diary takes both ways: a server that never gets there is left alone
  const FAILED = Symbol("failed"), AGAIN = Symbol("again");
  const log = (...args) => host.log(...args);
  const session = () => host.accountSession();
  const isCurrent = (snapshot) => session().isCurrent(snapshot);
  const on = () => !!host.cloudSync()?.on?.();
  const meta = async (key, none) => (await parts.store.meta(key)) ?? none;
  const whole = (n) => Number.isSafeInteger(n) && n >= 0;
  const answered = (a) => !!a && a.v === C.VERSION && whole(a.now) && whole(a.seq) && typeof a.salt === "string";

  let bodies = new WeakMap(); // what along gave: { snapshot, sent, sentAt, salt, trip }
  let trip = null; // the lines that went with a /sync and aren't settled: { snapshot, over, done }
  let running = null; // { snapshot, over }
  let server = null; // whether the last /sync's answer had a diary; null: not known
  let failedTrips = 0, lastAt = 0, swept = "";
  let seen = { ids: new Set(), at: 0 }; // the viewers of the last merged list, and when it was merged
  const free = () => { trip?.done(); trip = null; };

  // What cloud-sync.js tells, one after the other and before the next request. Never for another account than it was told for
  let era = 0, told = Promise.resolve();
  const then = (body) => {
    const mine = era, alive = () => era === mine;
    told = told.then(() => (alive() ? body(alive) : null)).catch((error) => log("diary:", error?.name, error?.message));
  };

  // ---- Requests ----

  // One request. FAILED: nothing came of it, or it isn't this account's any more. AGAIN: another salt, so another server or a
  // diary that was started anew: every row has its new id now, and all of it goes again
  const ask = async (snapshot, op, fields) => {
    const current = () => isCurrent(snapshot), sentAt = host.now();
    let response = null, answer = null;
    try {
      const body = JSON.stringify({ v: C.VERSION, op, sentAt, ...fields });
      response = await host.workerTransport().post(C.PATH, { session: snapshot, body, timeoutMs: TIMEOUT });
      if (response.ok) answer = await response.json();
    } catch (error) { log("diary: no answer:", error?.name); }
    if (!current()) return FAILED;
    if (!answered(answer) || !answer.salt) {
      parts.queue.failed(Number(response?.headers?.get("Retry-After")));
      return FAILED;
    }
    parts.queue.worked();
    if (!(await parts.store.setMeta("skew", answer.now - sentAt, current))) return FAILED;
    const salt = await meta("salt", "");
    if (!current()) return FAILED;
    if (answer.salt !== salt) {
      await parts.store.rehash(answer.salt, current);
      if (!current()) return FAILED;
      parts.queue.room(); // (nothing is there yet, and what was full had another id)
      return AGAIN;
    }
    return { ...answer, sentAt };
  };

  // When a viewer was hidden, in server time. Deleted: at the latest then
  const hiddenAt = ({ state, stateAt }) => (state === "hidden" ? stateAt : state === "deleted" ? stateAt - C.NUMBERS.HARD_DELETE_MS : Infinity);

  const broken = () => { parts.queue.failed(); return FAILED; };
  // A round of a pull: { more }, once all of it is in and applied
  const pullRound = async (snapshot) => {
    const cursor = await meta("cursor", 0), copies = [];
    for (let first = null, part, n = 0; n < MOST_REQUESTS; n++) {
      const a = await ask(snapshot, "pull", { cursor, ...(first && { upto: first.upto, part }), ...(syncPack.able() ? {} : { plain: true }) });
      if (a === FAILED || a === AGAIN) return a;
      first ??= a;
      if (!Array.isArray(a.packs) || !whole(first.upto)) return broken();
      try {
        for (const pack of a.packs) {
          for (const copy of Array.isArray(pack) ? pack : JSON.parse(await syncPack.json(pack, UNPACKED))) copies.push(copy);
        }
      } catch (error) {
        log("diary: a damaged answer:", error?.message);
        return broken();
      }
      part = a.part;
      if (part !== undefined) continue;
      const { viewers = [], aliases = [], markers = [], upto } = first;
      const done = await parts.store.apply({
        lines: C.newestCopies(copies, { cursor, upto }), viewers, aliases, markers, upto, more: a.seq > upto,
        salt: a.salt, current: () => isCurrent(snapshot),
      });
      if (done.refused) return FAILED;
      if (viewers.some((one) => one.deletedAt || one.emptiedSeq)) parts.queue.room();
      // Hidden by another device, and in a list that this one merged after that, before it could know. An older list says nothing
      const heardAt = seen.at + await meta("skew", 0);
      const back = viewers.filter((one) => seen.ids.has(one.viewer) && hiddenAt(one) <= heardAt).map((one) => one.viewer);
      if (back.length && isCurrent(snapshot)) {
        viewersAre(back, false);
        await told;
      }
      // (Delete all on another device takes this one's old stats along: legacy.js, only what they counted before it)
      const skew = await meta("skew", 0);
      if (isCurrent(snapshot)) for (const { viewer, deletedAt } of viewers) if (deletedAt) {
        host.stats().veraForget(viewer, { until: deletedAt - skew });
        await parts.recorder.deleted([viewer], deletedAt - skew);
      }
      return done;
    }
    return broken();
  };

  // Operations, then pulls, then lines, until nothing waits. Whatever fails ends it, and all of it is still there then
  const work = async (snapshot) => {
    const current = () => isCurrent(snapshot);
    await told;
    if (trip && isCurrent(trip.snapshot)) await trip.over;
    if (!current() || !(await parts.store.open())) return false;
    let pull = true, salts = 0;
    const last = {}; // (an operation or an upload that comes again as it was: its answer couldn't be saved here)
    for (let n = 0; n < MOST_REQUESTS; n++) {
      const next = await parts.queue.next(UPLOAD_LINES);
      if (!current() || !on()) return false;
      if (!next && !pull) { upToDate(); return true; }
      const op = next?.ops[0], kind = op ? "op" : pull ? "pull" : "lines";
      const what = JSON.stringify(op || next?.sent);
      if (kind !== "pull" && last[kind] === what) { broken(); return false; }
      last[kind] = what;
      let a;
      if (op) {
        const { op: name, ...fields } = op;
        a = await ask(snapshot, name, fields);
        if (a !== FAILED && a !== AGAIN) {
          await parts.store.opDone(op, a, current);
          if (name === "deleteAll") parts.queue.room();
          pull = true;
        }
      } else if (pull) {
        a = await pullRound(snapshot);
        pull = a === AGAIN || a.more;
      } else {
        a = await ask(snapshot, "upload", { lines: next.sent.map((one) => one.line) });
        if (a !== FAILED && a !== AGAIN) {
          if (!Array.isArray(a.results)) { broken(); return false; }
          await parts.queue.settle(next.sent, a.results, { ...a, current });
          failedTrips = 0;
          pull = (await meta("cursor", 0)) !== a.seq;
        }
      }
      if (a === FAILED) return false;
      if (a === AGAIN) {
        last.op = last.lines = "";
        pull = true;
        if (++salts > 3) { broken(); return false; }
      }
    }
    return false;
  };

  // Nothing waits, here or there. What other devices did for a viewer once is known now
  const upToDate = () => {
    lastAt = host.now();
    parts.opinions.copyOnce(host.viewers().current()?.id);
    parts.imports.importTitles();
  };

  // ---- Markers ----

  const markOf = async (viewer, name, device) => {
    const saved = await meta(`marker:${viewer}:${name}${device ? `:${device}` : ""}`, 0);
    if (saved) return saved;
    const op = (await meta("outbox", [])).find((one) => one.op === "mark" && one.viewer === viewer && one.marker === name && (one.device || "") === (device || ""));
    return op ? op.serverAt ?? op.at + await meta("skew", 0) : 0;
  };

  // Viewers that were deleted, or that are there (again): the diary hears of it when it has them the other way
  const isViewer = (id) => typeof id === "string" && /^[\w-]{1,40}$/.test(id); // (as the Worker asks)
  const viewersAre = (ids, gone) => then(async (alive) => {
    for (const viewer of new Set(ids.filter(isViewer))) {
      const queued = (await meta("outbox", [])).filter((op) => ["hideViewer", "restoreViewer"].includes(op.op) && op.viewer === viewer).pop();
      const hidden = queued ? queued.op === "hideViewer" : ["hidden", "deleted"].includes((await meta(`viewer:${viewer}`, {})).state);
      if (!alive()) return;
      if (hidden !== gone) await parts.queue.addOp({ op: gone ? "hideViewer" : "restoreViewer", viewer });
    }
  });

  const self = {
    async along() {
      const snapshot = session().snapshot();
      if (!snapshot || !on()) return null;
      // (a /sync doesn't wait long for it: thousands of rows can be getting new ids)
      let late = null;
      const read = told.then(async () => ((await parts.store.open())
        ? Promise.all([parts.queue.next(ALONG_LINES), meta("salt", ""), meta("cursor", 0)]) : null));
      const ready = await Promise.race([read, new Promise((resolve) => { late = setTimeout(resolve, SOON, null); })]).finally(() => clearTimeout(late));
      if (!ready || !isCurrent(snapshot)) return null;
      const [next, salt, cursor] = ready;
      const free = !(running && isCurrent(running.snapshot)) && !(trip && isCurrent(trip.snapshot));
      const sent = next && salt && free && server !== false && !next.ops.length && !next.left && failedTrips < 2 ? next.sent : [];
      const body = { v: C.VERSION, salt, cursor, sentAt: host.now(), lines: sent.map((one) => one.line) };
      let mine = null;
      if (sent.length) {
        mine = { snapshot };
        mine.over = new Promise((resolve) => { mine.done = resolve; });
        trip = mine;
      }
      bodies.set(body, { snapshot, sent, sentAt: body.sentAt, salt, trip: mine });
      return body;
    },

    async heard(body, answer) {
      const one = bodies.get(body);
      if (!one) return;
      bodies.delete(body);
      const { snapshot, sent, sentAt, salt } = one, current = () => isCurrent(snapshot);
      let go = false;
      try {
        if (!current()) return;
        if (answer === null) {
          if (sent.length) failedTrips++;
          return;
        }
        server = answered(answer);
        if (!server) { parts.queue.quiet(); return; }
        if (!(await parts.store.setMeta("skew", answer.now - sentAt, current))) return;
        if (sent.length && answer.salt === salt && Array.isArray(answer.results)) {
          failedTrips = 0;
          await parts.queue.settle(sent, answer.results, { ...answer, sentAt, current });
        }
        const [cursor, waits] = [await meta("cursor", 0), await parts.queue.check()];
        if (!current()) return;
        go = waits || answer.behind === true || answer.salt !== salt || answer.seq > cursor;
        if (!go) upToDate();
      } catch (error) {
        log("diary: a sync's answer:", error?.name, error?.message);
      } finally {
        one.trip?.done();
        if (trip === one.trip) trip = null;
      }
      if (go) self.run({ why: "sync" });
    },

    run({ why = "sync" } = {}) {
      const snapshot = session().snapshot();
      if (!snapshot || !on()) return Promise.resolve(false);
      if (running && isCurrent(running.snapshot)) return running.over;
      if (why !== "page" && (server === false || host.now() < parts.queue.retryAt())) return Promise.resolve(false);
      const mine = running = { snapshot };
      mine.over = work(snapshot).catch((error) => {
        log("diary: the run ended:", error?.name, error?.message);
        parts.queue.failed();
        return false;
      }).then(async (done) => {
        if (running === mine) running = null;
        if (isCurrent(snapshot)) await parts.queue.check();
        return done;
      });
      return mine.over;
    },

    async marker(viewer, name, device) {
      const times = await Promise.all((await parts.store.family(viewer)).map((id) => markOf(id, name, device)));
      return times.every(Boolean) ? Math.max(0, ...times) : 0;
    },
    ownMarker(viewer, name) { return markOf(viewer, name); },
    async mark(viewer, name, device) {
      const there = await markOf(viewer, name, device);
      if (there) return { at: there, first: false };
      const at = host.now(), skew = await meta("skew", 0);
      const kept = await parts.queue.addOp({ op: "mark", viewer, marker: name, ...(device ? { device } : {}), at });
      return kept ? { at: at + skew, first: true } : { at: 0, first: false };
    },
    state() { return { on: !!session().auth() && on(), quotaFull: parts.queue.quotaFull(), lastAt }; },

    viewersSeen(ids) {
      seen = { ids: new Set(ids), at: host.now() };
      viewersAre(ids, false);
    },
    viewersPurged(ids) {
      for (const id of ids) seen.ids.delete(id);
      viewersAre(ids, true);
    },
    viewersMerged(aliases) {
      then(async (alive) => {
        for (const [from, to] of Object.entries(aliases)) if (alive() && isViewer(from) && isViewer(to)) await parts.store.merged(from, to);
        if (alive()) await parts.queue.check({ fresh: true });
      });
    },
    endpointChanged() {
      free();
      server = null;
      failedTrips = 0;
      parts.queue.worked();
      parts.queue.room();
      then(async (alive) => {
        const salt = await meta("salt", "");
        if (alive()) await parts.store.rehash(salt, alive);
        if (alive()) await parts.queue.check();
      });
    },
    syncToggled(isOn) {
      free();
      if (!isOn) return;
      failedTrips = 0;
      parts.queue.worked();
      then(() => parts.queue.check());
    },
    accountReady() {
      const id = session().auth()?.id || "";
      if (swept === (id || "guest")) return;
      swept = id || "guest";
      then(async (alive) => {
        if (id) await parts.store.sweep();
        if (alive()) await parts.recorder.closeStale();
        if (alive() && id) await parts.queue.check();
        if (alive() && !on()) parts.opinions.copyOnce(host.viewers().current()?.id);
      });
    },
    reset() {
      era++;
      free();
      bodies = new WeakMap();
      running = null;
      server = null;
      seen = { ids: new Set(), at: 0 };
      failedTrips = lastAt = 0;
      swept = "";
    },
  };
  return self;
}
