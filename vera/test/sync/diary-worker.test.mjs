// The sync Worker's /diary by itself: who may ask, what happens when two devices save at once, a diary that is too big to open in
// one request, the hourly job, the clean-up, and what it costs. That it answers as the clients expect is in
// diary-worker-same.test.mjs.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import { repoRoot } from "../repo.mjs";
import { veraDiaryContract as contract } from "../../stats/contract.js";
import { syncPack } from "../../sync/pack.js";
import { diaryWorker } from "./diary-worker-env.mjs";

const T = Date.UTC(2026, 11, 20, 20), HOUR = 3600000, DAY = 24 * HOUR;
const { NUMBERS } = contract;
// Ids as spread as real ones, always the same
const id = (n) => {
  let out = "", x = (n + 1) * 2654435761 >>> 0;
  while (out.length < 64) { x = (Math.imul(x ^ (x >>> 15), 2246822519) + 0x9e3779b9) >>> 0; out += x.toString(16).padStart(8, "0"); }
  return out;
};
const inPart = (part, n) => (part * 8).toString(16).padStart(2, "0") + id(n).slice(2);
const line = (n, more = {}) => ({
  id: id(n), viewer: "main", titleId: `tt${1000 + n}`, type: "movie", name: `Film ${n}`, day: "2026-12-20", start: T - 7200000,
  end: T - 3600000, seconds: 3600, finished: true, editedAt: T - 3600000, device: "phone", source: "vera", adult: "clean", ...more,
});
const many = (from, to, more) => Array.from({ length: to - from }, (_, i) => line(from + i, more));
const byPart = (a, b) => contract.partOf(a.id) - contract.partOf(b.id);
const statuses = (answer) => answer.body.results.map((r) => r.reason || r.status);

const withWorker = (options, body) => async () => {
  let clock = T;
  const it = await diaryWorker({ now: () => clock, ...options });
  it.start();
  try { await body(it, { at: (t) => { clock = t; }, now: () => clock }); } finally { it.stop(); }
};
/** Uploads lines the way a device does: sorted by part, UPLOAD_LINES at most, "later" again. How many requests it took. */
async function uploadAll(it, lines, account) {
  let left = [...lines].sort(byPart), requests = 0;
  while (left.length) {
    const sent = left.slice(0, NUMBERS.UPLOAD_LINES), answer = await it.ask("upload", { lines: sent }, account);
    assert.equal(answer.status, 200);
    const again = sent.filter((_, i) => answer.body.results[i].status === "later");
    assert.ok(again.length < sent.length, "every request gets something done");
    assert.ok(answer.body.results.every((r) => ["accepted", "later"].includes(r.status)));
    left = [...again, ...left.slice(sent.length)];
    requests++;
  }
  return requests;
}
/** The packs the Worker unpacks while `ask` runs, in characters. */
async function unpackedBy(ask) {
  const Real = globalThis.DecompressionStream, sizes = [];
  globalThis.DecompressionStream = class {
    constructor(format) {
      const stream = new Real(format), writer = stream.writable.getWriter();
      this.readable = stream.readable;
      this.writable = { getWriter: () => ({ write: (bytes) => { sizes.push(Math.ceil(bytes.length / 3) * 4); return writer.write(bytes); }, close: () => writer.close() }) };
    }
  };
  try { return { answer: await ask(), sizes }; } finally { globalThis.DecompressionStream = Real; }
}
/** Something else happens once, between a diary's read and its save, as soon as there is something. */
const between = (db, first) => {
  let raced = false;
  return { ...db, async batch(list) {
    if (!raced && first() && /^(INSERT INTO|UPDATE) diary_heads/.test(list[0].sql)) { raced = true; await first()(); }
    return db.batch(list);
  } };
};

describe("who may ask, and what", () => {
  test("only a signed-in account, and only a diary request", withWorker({}, async (it) => {
    assert.equal((await it.post("/diary", { v: 1, op: "pull", sentAt: 1 }, "")).status, 401);
    assert.equal((await it.ask("pull", {}, "nobody")).status, 401);
    for (const more of [
      { v: 2 }, { sentAt: 0 }, { sentAt: "1" }, { op: "drop" }, { cursor: -1 }, { cursor: "0" }, { part: 1.5 }, { upto: null },
      { op: "upload" }, { op: "upload", lines: {} }, { op: "upload", lines: many(0, 201) }, { op: "deleteAll", viewers: [] },
      { op: "deleteAll", viewers: ["main", "a b"] }, { op: "deleteAll", viewers: ["main"], at: -5 }, { op: "rekeyViewer", from: "kid" },
      { op: "hideViewer" }, { op: "mark", viewer: "main", marker: "other" }, { op: "mark", viewer: "main", marker: "cutover", device: "A B" },
    ]) assert.equal((await it.ask("pull", more)).status, 400, JSON.stringify(more).slice(0, 80));
    assert.equal((await it.post("/diary", "[1", "a")).status, 400);
    assert.equal((await it.post("/diary", `{"v":1,"pad":"${"x".repeat(600 * 1024)}"}`, "a")).status, 413);
    assert.equal(await it.stored(), null, "nothing was kept");
  }));

  test("it has its own share of the account's request limit", withWorker({}, async (it) => {
    const keys = [];
    it.env.ACCOUNT_LIMIT = { limit: async ({ key }) => { keys.push(key); return { success: false }; } };
    assert.equal((await it.ask("pull")).status, 429);
    assert.ok(keys.length === 1 && keys[0].startsWith("diary:"), String(keys));
  }));

  test("an account gets its salt with the first call, and never meets another", withWorker({}, async (it) => {
    const first = (await it.ask("pull")).body;
    assert.match(first.salt, /^[0-9a-f]{32}$/);
    assert.deepEqual([first.ok, first.v, first.now, first.seq, first.upto], [true, 1, T, 0, 0]);
    assert.equal((await it.ask("upload", { lines: [line(1)] })).body.salt, first.salt);
    const other = await it.pull(0, { account: "b" });
    assert.notEqual(other.salt, first.salt);
    assert.deepEqual(other.lines, []);
    assert.equal((await it.post("/delete", { confirm: "delete" }, "a")).status, 200);
    assert.equal(await it.stored(), null);
    const after = await it.pull();
    assert.notEqual(after.salt, first.salt, "deleted data has no way back");
    assert.deepEqual(after.lines, []);
  }));

  test("before the migration /diary is a 503, and a sync goes on without it", withWorker({}, async (it) => {
    for (const table of ["diary_heads", "diary_parts"]) await it.db.prepare(`DROP TABLE ${table}`).run();
    assert.equal((await it.ask("pull")).status, 503);
    assert.equal((await it.ask("upload", { lines: [line(1)] })).status, 503);
    const entries = [{ k: "viewers", t: T, v: { list: [] } }];
    for (const lines of [[], [line(1)]]) {
      const answer = await it.along({ v: 1, salt: "", cursor: 0, sentAt: T, lines }, "a", entries);
      assert.equal(answer.api, 3);
      assert.equal("diary" in answer, false);
    }
    assert.equal(it.db.dump().length, 1);
  }));
});

describe("two saves at once", () => {
  test("nothing gets lost: the second is worked out again", async () => {
    let it = null;
    await withWorker({ wrap: (db) => between(db, () => it && (() => it.ask("upload", { lines: [line(1), line(2, { seconds: 5, editedAt: T })] }))) }, async (worker) => {
      it = worker;
      const answer = await it.ask("upload", { lines: [line(2), line(3)] });
      assert.deepEqual([statuses(answer), answer.body.prev, answer.body.seq], [["accepted", "accepted"], 1, 2]);
      assert.equal(answer.body.results[0].line.seconds, 5, "the newer one won");
      const { lines } = await it.pull();
      assert.deepEqual(lines.map((l) => l.id).sort(), [id(1), id(2), id(3)].sort());
      await it.stored();
    })();
  });

  test("lines that come along with a sync are 'behind' then, and wait", async () => {
    let it = null;
    await withWorker({ wrap: (db) => between(db, () => it && (() => it.ask("upload", { lines: [line(1)] }))) }, async (worker) => {
      const { salt } = await worker.pull();
      it = worker;
      const answer = (await worker.along({ v: 1, salt, cursor: 0, sentAt: T, lines: [line(2)] })).diary;
      assert.deepEqual(answer, { v: 1, now: T, salt, seq: 0, behind: true });
      assert.deepEqual((await worker.pull()).lines.map((l) => l.id), [id(1)]);
    })();
  });

  test("Delete my data in between: no part is left without its account", async () => {
    let it = null;
    await withWorker({ wrap: (db) => between(db, () => it && (() => it.post("/delete", { confirm: "delete" }, "a"))) }, async (worker) => {
      await worker.ask("upload", { lines: many(0, 100) });
      it = worker;
      assert.equal((await worker.ask("upload", { lines: many(200, 300) })).status, 200);
      assert.equal((await worker.stored()).info.count, 100, "only what came after it");
    })();
  });
});

describe("a diary too big to open in one request", () => {
  test("comes in and goes out in parts, a Delete all counts at once and is done bit by bit", withWorker({}, async (it, clock) => {
    const lines = many(0, 3000);
    const requests = await uploadAll(it, lines);
    assert.ok(requests < 40, `${requests} requests`);
    let stored = await it.stored();
    assert.deepEqual([stored.info.count, stored.parts.length > 30, stored.due], [3000, true, null]);
    const all = await it.pull();
    assert.equal(all.lines.length, 3000);
    assert.equal(all.answers.length, 1);

    clock.at(T + HOUR);
    const { body } = await it.ask("deleteAll", { viewers: ["main"] });
    assert.equal(body.deletedAt, T + HOUR);
    stored = await it.stored();
    assert.ok(stored.info.jobs.length === 1 && stored.parts.length > 0 && stored.parts.length < 32, `${stored.parts.length} parts still have to be opened`);
    assert.ok(stored.due <= T + HOUR);
    // Nothing of it is handed out any more, not to a device that has them all and not to a new one
    for (const cursor of [0, all.cursor]) {
      const after = await it.pull(cursor);
      assert.deepEqual(after.lines, []);
      assert.equal(after.viewers[0].deletedAt, T + HOUR);
      assert.ok(after.answers.length > 1, "each answer opens only so much");
    }
    // An old line again, while its part still waits, and a new one
    clock.at(T + HOUR + 5);
    assert.deepEqual(statuses(await it.ask("upload", { lines: [line(1), line(5000, { start: T + HOUR + 1, end: T + HOUR + 2 })] })), ["before-delete", "accepted"]);
    for (let hours = 0; (await it.stored()).info.jobs.length; hours++) {
      assert.ok(hours < 12, "the hourly job gets there by itself");
      clock.at(clock.now() + HOUR);
      await it.hourly();
    }
    stored = await it.stored();
    assert.deepEqual([stored.parts.length, stored.due, stored.info.count], [0, null, 1]);
  }));

  test("an upload that would open too much answers 'later' for the rest", withWorker({}, async (it) => {
    await uploadAll(it, many(0, 3000));
    // One new line in every part
    const lines = Array.from({ length: 32 }, (_, part) => line(9000 + part, { id: inPart(part, 9000 + part) }));
    const first = await it.ask("upload", { lines });
    const later = lines.filter((_, i) => first.body.results[i].status === "later");
    assert.ok(later.length > 0 && later.length < 32, `${later.length} later`);
    assert.equal(first.body.quota, "ok");
    assert.deepEqual(Object.keys(first.body.results.at(-1)), ["id", "viewer", "status"]);
    await uploadAll(it, later);
    assert.equal((await it.pull()).lines.length, 3032);
  }));

  test("no request opens two parts that are too big together", withWorker({}, async (it, clock) => {
    const big = (sizes) => sizes.filter((size) => size > 20 * 1024); // (what is still recent is less)
    const once = async (what, ask) => {
      const { answer, sizes } = await unpackedBy(ask);
      assert.ok(big(sizes).length <= 1, `${what}: ${sizes}`);
      return answer;
    };
    const fill = (account) => uploadAll(it, [0, 1, 2].flatMap((part) =>
      Array.from({ length: 800 }, (_, n) => line(n, { id: inPart(part, part * 1000 + n), viewer: n % 2 ? "kid" : "main" }))), account);
    for (const account of ["a", "b"]) await fill(account);
    const [{ size }] = await it.rows("SELECT MIN(LENGTH(lines)) AS size FROM diary_parts");
    assert.ok(size > 20 * 1024 && 2 * size > 32 * 1024, `${size} characters`);
    // New lines of one part after another: more and more is recent, of parts that aren't open
    let n = 10000;
    for (let round = 0; round < 12; round++) {
      const part = round % 3, lines = Array.from({ length: 40 }, () => line(n, { id: inPart(part, n++) }));
      assert.deepEqual([...new Set(statuses(await once("upload", () => it.ask("upload", { lines }))))], ["accepted"]);
      await it.stored();
    }
    // For a device that can't unpack, every part is opened here
    const whole = async (what, plain) => {
      const answers = [];
      do {
        assert.ok(answers.length < 8, "the pull gets to its end");
        const next = answers.length ? { upto: answers[0].upto, part: answers.at(-1).part } : {};
        answers.push((await once(what, () => it.ask("pull", { cursor: 0, ...next, ...(plain && { plain }) }))).body);
      } while (answers.at(-1).part !== undefined);
      return answers.flatMap((answer) => answer.packs);
    };
    const parts = async (packs) => new Map((await Promise.all(packs.map(async (pack) => (Array.isArray(pack) ? pack : JSON.parse(await syncPack.json(pack, Infinity)))))).flat().map((copy) => [copy.id, copy]));
    const [plain, packed] = [await parts(await whole("a plain pull", true)), await parts(await whole("a pull"))];
    assert.deepEqual([plain.size, plain], [2880, packed]);
    // A Delete all reaches them one at a time, whoever asks for something meanwhile
    clock.at(T + HOUR);
    await once("Delete all", () => it.ask("deleteAll", { viewers: ["main"] }));
    await once("an upload after it", () => it.ask("upload", { lines: [line(n, { id: inPart(1, n), viewer: "kid" })] }));
    // A viewer that has to be emptied by now, in a pull
    await it.ask("hideViewer", { viewer: "kid" });
    clock.at(T + 31 * DAY);
    await whole("a pull with an overdue viewer", true);
    // Two accounts in one hour, each with parts that wait
    await it.ask("deleteAll", { viewers: ["main"] }, "b");
    await it.ask("deleteAll", { viewers: ["kid"] }, "a");
    for (let hours = 0; (await it.rows("SELECT 1 FROM diary_heads WHERE due IS NOT NULL")).length; hours++) {
      assert.ok(hours < 12, "every account gets its turn");
      clock.at(clock.now() + HOUR);
      await once("hourly", () => it.hourly());
    }
    assert.deepEqual([(await it.stored("a")).info.count, (await it.stored("b")).info.count], [0, 1200]);
  }));

  test("one full part refuses new lines, and takes a delete", withWorker({}, async (it) => {
    const lines = Array.from({ length: NUMBERS.PART_LINES }, (_, n) => line(n, { id: inPart(7, n) }));
    await uploadAll(it, lines);
    const answer = await it.ask("upload", { lines: [
      line(9000, { id: inPart(7, 9000) }), { ...lines[3], seconds: 9, editedAt: T }, line(9001, { id: inPart(8, 9001) }),
      { id: inPart(7, 9002), viewer: "main", deletedAt: T },
    ] });
    assert.deepEqual([statuses(answer), answer.body.quota], [["full", "accepted", "accepted", "accepted"], "full"]);
    const [{ size }] = await it.rows("SELECT MAX(LENGTH(lines)) AS size FROM diary_parts");
    assert.ok(size < 400 * 1024, `${size} characters: a row can have 2 MB`);
  }));

  test("a full part stays full when another viewer has the same ids", withWorker({}, async (it) => {
    await uploadAll(it, Array.from({ length: NUMBERS.PART_LINES }, (_, n) => line(n, { id: inPart(7, n) })));
    const { recent } = await it.stored();
    const free = recent.map((copy) => copy.id);
    if (!free.length) { // (all of it was moved into its part: a change of a line makes it a recent one)
      await it.ask("upload", { lines: [0, 1, 2].map((n) => line(n, { id: inPart(7, n), seconds: 5, editedAt: T })) });
      free.push(...(await it.stored()).recent.map((copy) => copy.id));
    }
    const held = free.slice(0, 5);
    assert.ok(held.length > 0 && held.every((key) => contract.partOf(key) === 7), "some of it is still recent");
    const answer = await it.ask("upload", { lines: held.map((key, n) => line(n, { id: key, viewer: "kid" })) });
    assert.deepEqual([...new Set(statuses(answer))], ["full"]);
  }));

  test("what deletes leave empty doesn't pile up", withWorker({}, async (it, clock) => {
    for (let round = 0; round < 12; round++) {
      clock.at(clock.now() + HOUR);
      const fresh = { start: clock.now() - 2, end: clock.now() - 1, editedAt: clock.now() };
      assert.deepEqual([...new Set(statuses(await it.ask("upload", { lines: many(round * 60, round * 60 + 60, fresh) })))], ["accepted"]);
      clock.at(clock.now() + HOUR);
      await it.ask("deleteAll", { viewers: ["main"] });
    }
    const { recent, info } = await it.stored();
    assert.equal(info.count, 0);
    assert.ok(recent.length <= 4 * NUMBERS.RECENT_LINES, `${recent.length} empty ones`);
  }));

  test("Delete all pressed again and again reaches every part", withWorker({}, async (it, clock) => {
    await uploadAll(it, [0, 1, 2].flatMap((part) => Array.from({ length: 800 }, (_, n) => line(n, { id: inPart(part, part * 1000 + n), viewer: "kid" }))));
    for (let n = 0; n < 8; n++) {
      clock.at(clock.now() + 1000);
      await it.ask("deleteAll", { viewers: ["main"] });
    }
    const { info } = await it.stored();
    assert.ok(info.jobs.length <= 3, `${info.jobs.length} still wait`);
  }));

  test("LINES counts, twice over while a Delete all is still being done", withWorker({}, async (it) => {
    await it.ask("upload", { lines: many(0, 3) });
    const count = async (n, jobs = []) => {
      const { info } = await it.stored();
      const [head] = await it.rows("SELECT info FROM diary_heads");
      await it.db.prepare("UPDATE diary_heads SET info = ?, due = ?").bind(JSON.stringify({ ...JSON.parse(head.info), count: n, jobs }), jobs.length ? T : null).run();
      return info;
    };
    await count(NUMBERS.LINES);
    const sent = [line(10), { ...line(1), seconds: 7, editedAt: T }, { id: id(11), viewer: "main", deletedAt: T }];
    assert.deepEqual(statuses(await it.ask("upload", { lines: sent })), ["full", "accepted", "accepted"]);
    // (a part that a job hasn't reached)
    await it.db.prepare("INSERT INTO diary_parts(account, part, seq, done, lines) VALUES ('a', 31, 1, 0, '[]')").run();
    await it.db.prepare("UPDATE diary_heads SET info = json_set(info, '$.jobs', json('[{\"seq\":2,\"wipe\":[\"kid\"],\"at\":1}]')), due = 1").run();
    assert.deepEqual(statuses(await it.ask("upload", { lines: [line(10)] })), ["accepted"]);
  }));

  test("viewers, aliases and markers have a limit, a Delete all twice that", withWorker({}, async (it) => {
    const ids = Array.from({ length: 200 }, (_, n) => `v${n}`);
    for (let k = 0; k < 3; k++) assert.equal((await it.ask("deleteAll", { viewers: ids.map((v) => `${v}-${k}`) })).body.full, undefined);
    assert.equal((await it.ask("mark", { viewer: "main", marker: "import" })).body.full, true);
    assert.equal((await it.ask("rekeyViewer", { from: "kid", to: "main" })).body.full, true);
    assert.equal((await it.ask("hideViewer", { viewer: "kid" })).body.full, true);
    assert.equal((await it.ask("deleteAll", { viewers: ids })).body.full, undefined);
    assert.equal((await it.ask("deleteAll", { viewers: Array.from({ length: 300 }, (_, n) => `w${n}`) })).body.full, true);
    assert.equal((await it.pull()).viewers.length, 800);
  }));
});

describe("along with a sync", () => {
  const diary = (more) => ({ v: 1, salt: "", cursor: 0, sentAt: T, lines: [], ...more });

  test("an account without a diary, a device that is behind, and one that isn't", withWorker({}, async (it) => {
    assert.deepEqual((await it.along(diary())).diary, { v: 1, now: T, salt: "", seq: 0 });
    assert.deepEqual((await it.along(diary({ lines: [line(1)] }))).diary, { v: 1, now: T, salt: "", seq: 0, behind: true });
    const { salt } = await it.pull();
    const taken = (await it.along(diary({ salt, lines: [line(1)] }))).diary;
    assert.deepEqual([taken.seq, taken.prev, taken.results[0].status, taken.quota, "behind" in taken], [1, 0, "accepted", "ok", false]);
    for (const more of [{ cursor: 0 }, { cursor: 1, salt: "other" }, { cursor: 1, v: 2 }, { cursor: 1, sentAt: "x" }, { cursor: 1, lines: many(0, 21) }]) {
      const answer = (await it.along(diary({ salt, lines: [line(2)], ...more }))).diary;
      assert.deepEqual([answer.behind, answer.seq, "results" in answer], [true, 1, false], JSON.stringify(more).slice(0, 60));
    }
    assert.equal((await it.pull()).lines.length, 1);
    // A sync that says nothing of a diary hears nothing of one, and one that is no object isn't answered
    assert.equal("diary" in await it.along(undefined), false);
    for (const odd of [null, "x", [1], 5]) assert.equal("diary" in await it.along(odd), false);
  }));

  test("the entries are kept whatever happens to the diary, and sharing is still answered", withWorker({}, async (it) => {
    const { salt } = await it.pull();
    await it.db.prepare("UPDATE diary_heads SET info = 'broken'").run();
    const { status, body } = await it.post("/sync", {
      protocol: 2, partial: true, pack: 1, share: 1, since: 0, entries: [{ k: "viewers", t: T, v: { list: [] } }], diary: diary({ salt, lines: [line(1)] }),
    }, "a");
    assert.deepEqual([status, "diary" in body, body.share], [200, false, { owner: false, member: false }]);
    assert.equal(it.db.dump().length, 1);
  }));

  test("a device can still sync when D1 takes no more writes today", async () => {
    let full = false;
    await withWorker({ wrap: (db) => ({ ...db, async batch(list) {
      if (full && list.some((s) => /^(INSERT|UPDATE|DELETE)/.test(s.sql))) throw new Error("D1_ERROR: too many writes today");
      return db.batch(list);
    } }) }, async (it, clock) => {
      await it.along(undefined, "a", [{ k: "viewers", t: T, v: { list: [] } }]);
      const { salt } = await it.pull();
      clock.at(T + 30 * DAY); // (the visit is noted again)
      full = true;
      const { status, body } = await it.post("/sync", { protocol: 2, partial: true, pack: 1, since: 0, entries: [], diary: diary({ salt, lines: [line(1)] }) }, "a");
      assert.deepEqual([status, body.entries?.length, "diary" in body], [200, 1, false]);
    })();
  });

  test("a viewer to be emptied by now comes first, and the lines wait", withWorker({}, async (it, clock) => {
    await it.ask("upload", { lines: [line(1), line(2, { viewer: "kid" })] });
    await it.ask("hideViewer", { viewer: "kid" });
    const { salt, cursor } = await it.pull();
    clock.at(T + 31 * DAY);
    const answer = (await it.along(diary({ salt, cursor, sentAt: clock.now(), lines: [line(3)] }))).diary;
    assert.deepEqual([answer.behind, "results" in answer], [true, false]);
    const after = await it.pull(cursor);
    assert.equal(after.viewers[0].state, "deleted");
    assert.ok((await it.along(diary({ salt, cursor: after.cursor, sentAt: clock.now(), lines: [line(3)] }))).diary.results);
  }));

  test("a film costs no request of its own and hardly a row", withWorker({}, async (it, clock) => {
    // An account that has watched for a while
    await uploadAll(it, many(0, 1000));
    let { salt, cursor } = await it.pull();
    const day = async (withDiary) => {
      const [before, calls] = [it.spent.writes, it.spent.calls];
      let saves = 0;
      for (let film = 0; film < 12; film++) {
        // Every ten minutes of it, with the place that syncs anyway
        for (let part = 1; part <= 9; part++) {
          clock.at(clock.now() + 600000);
          const now = clock.now(), start = now - part * 600000, n = 20000 + saves - part;
          const lines = [line(20000 + film * 100, { start, end: now, seconds: part * 600, editedAt: now, titleId: `tt${n}`, name: `Film ${film}` })];
          const answer = await it.along(withDiary ? diary({ salt, cursor, sentAt: now, lines }) : undefined, "a", [{ k: "progress:main", t: now, v: { [n]: part } }]);
          if (withDiary) { assert.equal(answer.diary.prev, cursor); cursor = answer.diary.seq; }
          saves++;
        }
      }
      return { rows: (it.spent.writes - before) / saves, calls: (it.spent.calls - calls) / saves };
    };
    const [plain, both] = [await day(false), await day(true)];
    assert.equal(plain.rows, 1);
    const extra = both.rows - plain.rows;
    assert.ok(extra <= 1.2, `${extra.toFixed(2)} more rows a save`);
    assert.ok(both.calls - plain.calls <= 1.2, `${(both.calls - plain.calls).toFixed(2)} more calls to D1 a save`);
  }));
});

describe("every hour, and every day", () => {
  test("a viewer hidden 30 days ago is emptied without anybody asking", withWorker({}, async (it, clock) => {
    await it.ask("upload", { lines: [line(1), line(2, { viewer: "kid" }), { id: id(3), viewer: "kid", deletedAt: T }] });
    await it.ask("hideViewer", { viewer: "kid" });
    assert.equal((await it.stored()).due, T + 30 * DAY);
    clock.at(T + 30 * DAY - 1);
    await it.hourly();
    assert.equal((await it.pull()).lines.length, 3);
    clock.at(T + 30 * DAY);
    await it.hourly();
    assert.equal((await it.stored()).due, null);
    const { lines, viewers } = await it.pull();
    assert.deepEqual(lines.map((l) => [l.id, l.viewer, contract.isTombstone(l)]).sort(), [[id(1), "main", false], [id(3), "kid", true]].sort());
    assert.deepEqual([viewers[0].state, viewers[0].emptiedSeq], ["deleted", 3]);
  }));

  test("one account that can't be read keeps nobody waiting", withWorker({}, async (it, clock) => {
    for (const account of ["a", "b"]) {
      await it.ask("upload", { lines: [line(1, { viewer: "kid" })] }, account);
      await it.ask("hideViewer", { viewer: "kid" }, account);
    }
    await it.db.prepare("UPDATE diary_heads SET recent = 'broken', due = due - 5 WHERE account = 'a'").run();
    clock.at(T + 31 * DAY);
    await it.hourly();
    assert.equal((await it.stored("b")).info.viewers[0].state, "deleted");
    assert.equal((await it.rows("SELECT due FROM diary_heads WHERE account = 'a'"))[0].due, T + 32 * DAY);
  }));

  test("an account nobody uses goes with its diary, and never without it", withWorker({}, async (it, clock) => {
    const entries = [{ k: "viewers", t: T, v: { list: [] } }];
    for (const account of ["gone", "here"]) {
      await it.along(undefined, account, entries);
      await it.ask("upload", { lines: many(0, 100) }, account);
    }
    clock.at(T + 100 * DAY);
    await it.ask("pull", {}, "here"); // (reading is enough)
    clock.at(T + 130 * DAY);
    const kept = async () => Object.fromEntries(await Promise.all(["sync_accounts", "diary_heads", "diary_parts"].map(async (table) =>
      [table, (await it.rows(`SELECT DISTINCT account FROM ${table} ORDER BY account`)).map((r) => r.account)])));
    // Something that fails for once: everything stays, and tomorrow is another day
    const batch = it.env.DB.batch;
    it.env.DB.batch = async (list) => { if (list.some((s) => /DELETE FROM diary_heads/.test(s.sql))) throw new Error("D1 is overloaded"); return batch(list); };
    await it.hourly(undefined);
    const both = ["gone", "here"];
    assert.deepEqual(await kept(), { sync_accounts: both, diary_heads: both, diary_parts: both });
    it.env.DB.batch = batch;
    await it.hourly(undefined);
    assert.deepEqual(await kept(), { sync_accounts: ["here"], diary_heads: ["here"], diary_parts: ["here"] });
  }));

  test("the clean-up works before the migration too", withWorker({}, async (it, clock) => {
    await it.along(undefined, "gone", [{ k: "viewers", t: T, v: { list: [] } }]);
    for (const table of ["diary_heads", "diary_parts"]) await it.db.prepare(`DROP TABLE ${table}`).run();
    clock.at(T + 140 * DAY);
    await it.hourly(undefined);
    assert.equal(it.db.dump().length, 0);
  }));
});

test("0010 changes nothing but the diary's tables, and can be taken back and done again", () => {
  const dir = join(repoRoot, "tools/profile-sync/migrations");
  const files = readdirSync(dir).sort();
  const db = new DatabaseSync(":memory:");
  // (wrangler's own list of what was applied)
  db.exec("CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)");
  const apply = (name) => {
    db.exec(readFileSync(join(dir, name), "utf8"));
    db.prepare("INSERT INTO d1_migrations(name) VALUES (?)").run(name);
  };
  const shape = () => db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all().map((r) => ({ ...r }));
  const [diary, others] = [(r) => /diary/.test(r.name), (r) => !/diary/.test(r.name)];
  const last = files.indexOf("0010_diary_packed.sql");
  files.slice(0, last).forEach(apply);
  db.prepare("INSERT INTO sync_accounts(account, rev, newest, keys, vals) VALUES ('u1', 1, 5, '[]', '')").run();
  const before = shape();
  apply(files[last]);
  const after = shape();
  assert.deepEqual(after.filter(others), before.filter(others));
  assert.deepEqual(after.filter((r) => diary(r) && r.sql).map((r) => r.name), ["diary_heads_due", "diary_heads", "diary_parts"]);
  db.exec(readFileSync(join(repoRoot, "tools/profile-sync/rollback/0010_diary_before.sql"), "utf8"));
  assert.deepEqual(shape(), before.filter(others));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM d1_migrations WHERE name LIKE '0010%'").get().n, 0, "npm run deploy makes them again");
  apply(files[last]);
  assert.deepEqual(shape(), after);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sync_accounts").get().n, 1);
});
