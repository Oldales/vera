import { veraDiaryContract } from "./contract.js";

// What still has to reach the Worker: lines and operations. The store has both (a row's unsent, the outbox), so a restart
// loses none; only kept in memory is when something came, for vera/sync/cloud-sync.js, and what the server had no room for.
//
// createDiaryQueue(host, parts)
//   add() -> void                                 something was written: looks whether there is something to send now, and lets
//                                                 cloud-sync.js know. Only what wireLine has an answer for counts, and only
//                                                 while one of the parts in it is unsent: clean lines, and deletes that aren't
//                                                 local
//   addOp({ op, … }) -> Promise<boolean>          the operation as the Worker takes it (contract.js), without v and sentAt:
//                                                 { op: "deleteAll", viewers, at } (or serverAt),
//                                                 { op: "rekeyViewer", from, to },
//                                                 { op: "hideViewer" | "restoreViewer", viewer },
//                                                 { op: "mark", viewer, marker, device?, at }. Idempotent, and it never
//                                                 changes once it is queued: a Delete all keeps the ids it was pressed for.
//                                                 The press itself and a merge made here don't come through addOp: the store
//                                                 queues them in one transaction with what they change on the device
//                                                 (store.js, deleteAll and merged)
//   next(most) -> Promise<{ ops, sent, left } | null>   the operations that wait, and at most `most` (UPLOAD_LINES, or
//                                                 ALONG_LINES with a /sync) of store.waiting()'s rows; left: how many more
//                                                 there are. More than ALONG_LINES of them go sorted by
//                                                 veraDiaryContract.partOf, so that a request touches few of the Worker's rows.
//                                                 sent is [{ viewer, line }]: the row's own viewer, and its line under the id it
//                                                 was made for: the Worker applies the alias, after checking that id's
//                                                 own Delete all. Lines are made by wireLine, and sentAt is stamped by
//                                                 sync.js: both again on every attempt. null: nothing waits
//   settle(sent, results, { sentAt, now, salt, prev, seq, current }) -> Promise<void>
//                                                 the Worker's answers, results[i] to sent[i] (two can have one id and viewer).
//                                                 It calls store.settle with the same, so sync.js only calls this one.
//                                                 accepted leaves, unless the row was written to meanwhile; rejected is not
//                                                 sent again (until: contract.js, rejected), unless it was written to
//                                                 meanwhile too; later goes with the next request. full stays, and is asked
//                                                 again after a day or a Delete all, or once the row was written to: a
//                                                 delete goes in where a line doesn't
//                                                 An operation's answer goes to store.opDone
//   waits() -> { first, last, retryAt } | null    since when something waits, for the pace of the /sync it goes with
//   check() -> Promise<boolean>                   whether something waits, looked up again. After a start, a run and heard
//   quiet() -> void                               nobody can take it now (a server without a diary): it waits for the next
//                                                 write or /sync, and brings none on by itself
//   failed(seconds?), worked() -> void            a request to /diary failed (seconds: its Retry-After), or was answered
//   quotaFull() -> boolean
//   retryAt() -> number                           backoff after a failed send; 0 when there is none
//   room() -> void                                a server with room again: what was full is asked once more
//   clear() -> void                               account switch: dropped, never sent to another account
export function createDiaryQueue(host, parts) {
  const C = veraDiaryContract, { ALONG_LINES } = C.NUMBERS, DAY = 86400000;
  let generation = 0, came = null, retry = 0, failures = 0;
  const full = new Map(); // "viewer id" -> { line: what it was, at }

  const keyOf = ({ viewer, line }) => `${viewer} ${line.id}`;
  const stamps = (line) => `${line.editedAt ?? ""} ${line.opinionAt ?? ""} ${line.deletedAt ?? ""}`;
  const noRoom = (one) => {
    const was = full.get(keyOf(one));
    return !!was && was.line === stamps(one.line) && Math.abs(host.now() - was.at) < DAY;
  };
  const list = async () => {
    const [ops, rows] = await Promise.all([parts.store.meta("outbox"), parts.store.waiting()]);
    // (a pull can have brought it, or it went)
    const there = new Set(rows.map((row) => `${row.viewer} ${row.id}`));
    for (const key of full.keys()) if (!there.has(key)) full.delete(key);
    return { ops: ops || [], sent: rows.map((row) => ({ viewer: row.viewer, line: C.wireLine(row) })).filter((one) => !noRoom(one)) };
  };

  const self = {
    add() { self.check({ fresh: true }).catch((error) => host.log("diary: the queue wasn't read:", error?.name)); },
    async addOp(op) {
      const there = await parts.store.addOp(op);
      if (there) self.add();
      return there;
    },
    async next(most) {
      const { ops, sent } = await list();
      if (!ops.length && !sent.length) return null;
      if (sent.length > ALONG_LINES) sent.sort((a, b) => C.partOf(a.line.id) - C.partOf(b.line.id));
      return { ops, sent: sent.slice(0, most), left: Math.max(0, sent.length - most) };
    },
    async settle(sent, results, times) {
      const mine = generation;
      await parts.store.settle(sent, results, times);
      if (generation !== mine || !times.current()) return;
      results.forEach((result, i) => {
        if (!sent[i]) return;
        if (result?.status === "full") full.set(keyOf(sent[i]), { line: stamps(sent[i].line), at: host.now() });
        else full.delete(keyOf(sent[i]));
      });
    },
    waits() { return came && { ...came, retryAt: self.retryAt() }; },
    async check({ fresh = false } = {}) {
      const mine = generation, had = came;
      const { ops, sent } = await list();
      if (generation !== mine) return false;
      const there = ops.length > 0 || sent.length > 0, now = host.now();
      if (!there) {
        // (written while this looked: that write looks again itself)
        if (came === had) came = null;
        return false;
      }
      if (fresh || !came) {
        came = { first: came ? came.first : now, last: now };
        host.cloudSync()?.diaryWaits?.();
      }
      return true;
    },
    quiet() { came = null; },
    failed(seconds) {
      failures++;
      const wait = seconds > 0 ? Math.max(5, Math.min(300, seconds)) : [1, 5, 15][Math.min(2, failures - 1)] * 60;
      retry = host.now() + wait * 1000;
    },
    worked() { failures = 0; retry = 0; },
    room() { full.clear(); },
    quotaFull() { return full.size > 0; },
    // (a clock that was set back would make it wait for hours)
    retryAt() { return retry - host.now() > 900000 ? 0 : retry; },
    clear() {
      generation++;
      came = null;
      retry = failures = 0;
      full.clear();
    },
  };
  return self;
}
