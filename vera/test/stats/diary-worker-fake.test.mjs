// The stand-in for the Worker's /diary answers the way vera/stats/contract.js says, so the client can be built on it.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { veraDiaryContract as contract } from "../../stats/contract.js";
import { createDiaryFake } from "./diary-worker-fake.mjs";

const T = Date.UTC(2026, 11, 20, 20);
const id = (n) => n.toString(16).padStart(64, "0");
const line = (n, more = {}) => ({
  id: id(n), viewer: "main", titleId: `tt${n}`, type: "movie", name: `Film ${n}`, day: "2026-12-20", start: T - 7200000,
  end: T - 3600000, seconds: 3600, finished: true, editedAt: T - 3600000, device: "phone", source: "vera", adult: "clean", ...more,
});
const deleted = (n, editedAt) => ({ id: id(n), viewer: "main", deleted: true, editedAt, device: "phone", source: "vera", adult: "clean" });
const setup = (options = {}) => {
  let clock = T;
  const server = createDiaryFake({ now: () => clock, ...options });
  const ask = (op, more = {}, account = "a") => server.request({ v: 1, op, sentAt: clock, ...more }, account);
  return { server, ask, at: (t) => { clock = t; } };
};
const statuses = (answer) => answer.body.results.map((r) => r.reason || r.status);

describe("the in-memory /diary", () => {
  test("every answer has the clock and the account's own salt", () => {
    const { ask, server } = setup();
    const first = ask("pull").body;
    assert.deepEqual([first.ok, first.v, first.now], [true, 1, T]);
    assert.equal(ask("pull").body.salt, first.salt);
    assert.notEqual(ask("pull", {}, "b").body.salt, first.salt);
    server.forget("a");
    assert.notEqual(ask("pull").body.salt, first.salt, "a pruned account gets a new one");
  });

  test("a pull hands out what changed, a page at a time, and accounts never meet", () => {
    const { ask } = setup({ pullLines: 2 });
    assert.deepEqual(statuses(ask("upload", { lines: [line(1), line(2), line(3)] })), ["accepted", "accepted", "accepted"]);
    const one = ask("pull", { cursor: 0 }).body;
    const two = ask("pull", { cursor: one.cursor }).body;
    assert.deepEqual([one.lines.map((l) => l.id), one.more, two.lines.map((l) => l.id), two.more], [[id(1), id(2)], true, [id(3)], false]);
    assert.equal(one.lines[0].serverStart, T - 7200000);
    assert.equal(contract.validateLine(one.lines[0]).ok, true);
    ask("upload", { lines: [line(3)] });
    assert.deepEqual(ask("pull", { cursor: two.cursor }).body.lines, [], "the same line again changes nothing");
    assert.deepEqual(ask("pull", {}, "b").body.lines, []);
  });

  test("bad lines are refused one by one, with a reason", () => {
    const { ask, server } = setup();
    const answer = ask("upload", { lines: [line(1, { adult: "adult" }), line(2, { rawId: "x" }), line(3)] });
    assert.deepEqual(statuses(answer), [contract.REJECT.NOT_CLEAN, contract.REJECT.BAD, "accepted"]);
    assert.equal(server.lines("main", "a").length, 1);
    assert.equal(ask("upload", { lines: Array.from({ length: 201 }, (_, i) => line(i)) }).status, 400);
    assert.equal(ask("nothing").status, 400);
  });

  test("a device's wrong clock is moved to the server's", () => {
    const { ask, server } = setup();
    const ahead = 86400000;
    ask("upload", { sentAt: T + ahead, lines: [line(1, { start: T + ahead - 1000, end: T + ahead + 5000, editedAt: T + ahead })] });
    const [kept] = server.lines("main", "a");
    assert.deepEqual([kept.serverStart, kept.serverEnd, kept.serverEditedAt, kept.start], [T - 1000, T, T, T + ahead - 1000]);
  });

  test("an opinion and a session on one line are merged apart, in any order", () => {
    const early = line(1, { opinion: "like", opinionAt: T - 1000 });
    const late = line(1, { seconds: 9, editedAt: T - 500, editedBy: "tv" });
    for (const order of [[early, late], [late, early]]) {
      const { ask, server } = setup();
      for (const l of order) ask("upload", { lines: [l] });
      const [kept] = server.lines("main", "a");
      assert.deepEqual([kept.seconds, kept.opinion], [9, "like"]);
    }
  });

  test("a deleted line stays deleted; only a newer opinion brings it back, as an opinion", () => {
    const { ask, server, at } = setup();
    ask("upload", { lines: [line(1)] });
    assert.deepEqual(statuses(ask("upload", { lines: [deleted(1, T - 100)] })), ["accepted"]);
    assert.equal(server.lines("main", "a")[0].titleId, undefined, "it names no title");
    at(T + 5000);
    assert.deepEqual(statuses(ask("upload", { lines: [line(1, { seconds: 99, editedAt: T + 4000 })] })), ["accepted"]);
    assert.equal(server.lines("main", "a")[0].deleted, true);
    ask("upload", { lines: [line(1, { opinion: "like", opinionAt: T + 4000 })] });
    const [back] = server.lines("main", "a");
    assert.deepEqual([back.deleted, back.source, back.opinion, back.seconds], [undefined, "opinion", "like", 0]);
    assert.equal(contract.validateLine(back).ok, true);
  });

  test("a full diary keeps nothing new, but still deletes", () => {
    const { ask, server } = setup({ quotaBytes: 700 });
    assert.equal(ask("upload", { lines: [line(1)] }).body.quota, "ok");
    const answer = ask("upload", { lines: [line(2), line(3), line(4), deleted(1, T)] });
    assert.deepEqual([statuses(answer), answer.body.quota], [["full", "full", "full", "accepted"], "full"]);
    assert.deepEqual(server.lines("main", "a").map((l) => [l.id, l.deleted]), [[id(1), true]]);
  });

  test("Delete all takes what started before it, on the server's clock, and refuses it later", () => {
    const { ask, server } = setup();
    ask("upload", { lines: [line(1), line(2, { start: T - 100, end: T - 50 }), line(3, { viewer: "kid" })] });
    // Made offline an hour ago, by a device whose clock is a day behind
    const behind = T - 86400000;
    assert.equal(ask("deleteAll", { viewer: "main", sentAt: behind, at: behind - 3600000 }).body.deletedAt, T - 3600000);
    assert.deepEqual(server.lines("main", "a").map((l) => l.id), [id(2)]);
    assert.equal(server.lines("kid", "a").length, 1);
    assert.deepEqual(statuses(ask("upload", { lines: [line(1)] })), [contract.REJECT.BEFORE_DELETE]);
    assert.equal(ask("pull").body.viewers[0].deletedAt, T - 3600000);
  });

  test("a merged viewer's lines and marker move, and late uploads follow", () => {
    const { ask, server } = setup();
    ask("upload", { lines: [line(1, { viewer: "old" })] });
    ask("mark", { viewer: "old", marker: contract.MARKERS.IMPORT });
    ask("rekeyViewer", { from: "old", to: "main" });
    const { cursor } = ask("pull").body;
    ask("rekeyViewer", { from: "old", to: "main" });
    assert.equal(ask("pull").body.cursor, cursor, "doing it twice changes nothing");
    const late = ask("upload", { lines: [line(2, { viewer: "old" })] });
    assert.deepEqual([late.body.results[0].viewer, late.body.results[0].status], ["old", "accepted"]);
    assert.deepEqual([server.lines("old", "a").length, server.lines("main", "a").length], [0, 2]);
    assert.equal(ask("mark", { viewer: "main", marker: contract.MARKERS.IMPORT }).body.first, false);
    assert.deepEqual(ask("pull").body.aliases.map(({ from, to }) => [from, to]), [["old", "main"]]);
  });

  test("a hidden viewer can come back for 30 days, then the lines are gone", () => {
    const { ask, server, at } = setup();
    ask("upload", { lines: [line(1)] });
    ask("hideViewer", { viewer: "main" });
    ask("restoreViewer", { viewer: "main" });
    at(T + contract.NUMBERS.HARD_DELETE_MS);
    assert.equal(ask("pull").body.viewers[0].state, "restored");
    assert.equal(server.lines("main", "a").length, 1);
    ask("hideViewer", { viewer: "main" });
    at(T + 2 * contract.NUMBERS.HARD_DELETE_MS);
    assert.equal(ask("pull").body.viewers[0].state, "deleted");
    assert.deepEqual(server.lines("main", "a"), []);
    assert.deepEqual(statuses(ask("upload", { lines: [line(2, { start: T, end: T, editedAt: T })] })), [contract.REJECT.VIEWER_DELETED]);
  });

  test("over HTTP the key is the account, and a failure lasts one request", async () => {
    const { server } = setup();
    const post = (init = {}) => server.fetch("https://sync.example/sync/diary", {
      method: "POST", headers: { Authorization: "Stremio key-u1" }, body: JSON.stringify({ v: 1, op: "pull", sentAt: T }), ...init,
    });
    assert.equal((await post()).status, 200);
    assert.equal((await post({ headers: {} })).status, 401);
    server.failNext(503);
    assert.equal((await post()).status, 503);
    server.failNext(new Error("offline"));
    await assert.rejects(post(), /offline/);
    assert.equal((await post()).status, 200);
  });
});
