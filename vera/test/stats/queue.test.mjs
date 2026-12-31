// What waits to be sent (vera/stats/queue.js), on a store that only says what is in it. How it goes with the Worker is in
// sync.test.mjs.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { veraDiaryContract as C } from "../../stats/contract.js";
import { createDiaryQueue } from "../../stats/queue.js";

const T = Date.UTC(2026, 11, 20, 20), M = 60000, DAY = 86400000;
const row = (n, more = {}) => ({
  id: (n * 2654435761 >>> 0).toString(16).padStart(8, "0").repeat(8), viewer: "main", titleId: `tt${n}`, type: "movie", name: "Film", day: "2026-12-20",
  start: T, end: T + M, seconds: 60, finished: false, editedAt: T, device: "phone", source: "vera", adult: "clean", unsent: ["session"], ...more,
});
function device() {
  const it = { clock: T, rows: [], ops: [], waits: 0, wait: null };
  const store = {
    meta: async () => it.ops, async waiting() { const { rows } = it; await it.wait; return rows; }, settle: async () => { await it.settling; },
    addOp: async (op) => { it.ops = [...it.ops, op]; return true; },
  };
  const host = { now: () => it.clock, log: () => assert.fail("logged"), cloudSync: () => ({ diaryWaits: () => { it.waits++; } }) };
  return Object.assign(it, { queue: createDiaryQueue(host, { store }) });
}
const times = { current: () => true };
const settled = async (it, status, how = times) => { const { sent } = await it.queue.next(200); await it.queue.settle(sent, sent.map(() => ({ status })), how); };

describe("a line there was no room for", () => {
  test("isn't asked again for a day, unless it was written to or there is room", async () => {
    const it = device();
    it.rows = [row(1), row(2)];
    await settled(it, "full");
    assert.deepEqual([await it.queue.next(200), it.queue.quotaFull(), await it.queue.check()], [null, true, false]);
    it.rows = [row(1), row(2, { editedAt: T + 1 })];
    assert.deepEqual((await it.queue.next(200)).sent.map((one) => one.line.titleId), ["tt2"]);
    it.clock += DAY;
    assert.equal((await it.queue.next(200)).sent.length, 2);
    it.clock = T;
    it.queue.room();
    assert.deepEqual([(await it.queue.next(200)).sent.length, it.queue.quotaFull()], [2, false]);
  });

  test("an answer for another account says nothing of this one's", async () => {
    const it = device();
    it.rows = [row(1)];
    await settled(it, "full", { current: () => false });
    assert.equal(it.queue.quotaFull(), false);
    let go;
    it.settling = new Promise((resolve) => { go = resolve; });
    const answer = settled(it, "full");
    await new Promise((r) => setImmediate(r));
    it.queue.clear();
    go();
    await answer;
    assert.equal(it.queue.quotaFull(), false);
  });
});

test("a long list goes sorted by the server's parts, a short one as it is", async () => {
  const it = device();
  it.rows = Array.from({ length: 60 }, (_, n) => row(n + 1));
  const parts = (await it.queue.next(50)).sent.map((one) => C.partOf(one.line.id));
  assert.deepEqual([parts.length, parts], [50, [...parts].sort((a, b) => a - b)]);
  assert.equal((await it.queue.next(50)).left, 10);
  it.rows = it.rows.slice(0, 20);
  assert.deepEqual((await it.queue.next(50)).sent.map((one) => one.line.titleId), it.rows.map((one) => one.titleId));
});

describe("since when something waits", () => {
  test("the first write stays, the last one moves, and each is told", async () => {
    const it = device();
    it.rows = [row(1)];
    await it.queue.check({ fresh: true });
    it.clock += M;
    await it.queue.check({ fresh: true });
    it.clock += M;
    await it.queue.check();
    assert.deepEqual([it.queue.waits(), it.waits], [{ first: T, last: T + M, retryAt: 0 }, 2]);
    it.rows = [];
    await it.queue.check();
    assert.equal(it.queue.waits(), null);
  });

  test("a write while it was looked up isn't forgotten", async () => {
    const it = device();
    it.rows = [row(1)];
    await it.queue.check({ fresh: true });
    it.rows = [];
    let go;
    it.wait = new Promise((resolve) => { go = resolve; });
    const slow = it.queue.check(); // sees nothing
    it.wait = null;
    it.rows = [row(2)];
    it.clock += M;
    await it.queue.check({ fresh: true });
    go();
    await slow;
    assert.equal(it.queue.waits()?.last, T + M);
  });

  test("another account starts with nothing, whatever was being looked up", async () => {
    const it = device();
    it.rows = [row(1)];
    await it.queue.check({ fresh: true });
    it.queue.failed();
    const slow = it.queue.check({ fresh: true });
    it.queue.clear();
    assert.equal(it.queue.waits(), null);
    await slow;
    assert.deepEqual([it.queue.waits(), it.queue.retryAt()], [null, 0]);
  });
});

test("a clock that was set back doesn't keep it waiting", () => {
  const it = device();
  it.queue.failed();
  assert.equal(it.queue.retryAt(), T + M);
  it.clock -= DAY;
  assert.equal(it.queue.retryAt(), 0);
});
