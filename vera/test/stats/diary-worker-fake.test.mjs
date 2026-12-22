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
const deleted = (n, deletedAt, more = {}) => ({ id: id(n), viewer: "main", deletedAt, device: "phone", source: "vera", adult: "clean", ...more });
// Every order the uploads can arrive in
const orders = (list) => (list.length < 2 ? [list] : list.flatMap((one, i) => orders(list.toSpliced(i, 1)).map((rest) => [one, ...rest])));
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
    assert.equal(contract.isTombstone(server.lines("main", "a")[0]), true);
    ask("upload", { lines: [line(1, { opinion: "like", opinionAt: T + 4000 })] });
    const [back] = server.lines("main", "a");
    assert.deepEqual([back.serverDeletedAt, back.source, back.opinion, back.seconds], [T - 100, "opinion", "like", 0]);
    assert.equal(contract.validateLine(back).ok, true);
  });

  test("a delete, a newer like, a clear and late sessions end the same in every order", () => {
    const like = line(1, { opinion: "like", opinionAt: T - 50, opinionBy: "tv" });
    const session = line(1, { seconds: 99, editedAt: T - 10 });
    const clear = line(1, { opinion: "", opinionAt: T - 20 });
    const play = (list) => {
      const { ask, server } = setup();
      for (const one of list) ask("upload", { lines: [one] });
      const [{ seq: _, ...kept }] = server.lines("main", "a");
      return kept;
    };
    for (const list of orders([deleted(1, T - 100), like, session])) {
      const kept = play(list);
      assert.deepEqual(kept, play([deleted(1, T - 100), like, session]));
      assert.deepEqual([kept.source, kept.opinion, kept.seconds, kept.device], ["opinion", "like", 0, "tv"]);
    }
    for (const list of orders([deleted(1, T - 100), like, session, clear])) {
      const kept = play(list);
      assert.deepEqual(kept, play([deleted(1, T - 100), like, session, clear]));
      assert.deepEqual([contract.isTombstone(kept), kept.opinion], [true, ""], "the clear stays, so the like can't win later");
    }
    const same = line(1, { opinion: "like", opinionAt: T - 100 });
    assert.equal(contract.isTombstone(play([deleted(1, T - 100), same])), true, "an opinion at the delete's own time isn't newer");
  });

  test("equal stamps are settled by what was written, not by who came first", () => {
    const pairs = [
      [line(1, { seconds: 10 }), line(1, { seconds: 20 })],
      [line(1, { name: "Film" }), line(1, { name: "Film, the" })],
      [line(1, { opinion: "like", opinionAt: T }), line(1, { opinion: "dislike", opinionAt: T })],
      [line(1, { opinion: "like", opinionAt: T, opinionBy: "zz" }), line(1, { opinion: "", opinionAt: T })],
    ];
    const kept = pairs.map((pair) => orders(pair).map((list) => {
      const { ask, server } = setup();
      for (const one of list) ask("upload", { lines: [one] });
      const [{ seq: _, ...row }] = server.lines("main", "a");
      return row;
    }));
    for (const [one, two] of kept) assert.deepEqual(one, two);
    assert.deepEqual([kept[0][0].seconds, kept[2][0].opinion, kept[3][0].opinion], [20, "like", ""]);
  });

  test("a full diary keeps nothing new, but still deletes", () => {
    const { ask, server } = setup({ quotaBytes: 700 });
    assert.equal(ask("upload", { lines: [line(1)] }).body.quota, "ok");
    const answer = ask("upload", { lines: [line(2), line(3), line(4), deleted(1, T)] });
    assert.deepEqual([statuses(answer), answer.body.quota], [["full", "full", "full", "accepted"], "full"]);
    assert.deepEqual(server.lines("main", "a").map((l) => [l.id, contract.isTombstone(l)]), [[id(1), true]]);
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

  test("Delete all takes a line that started at that very moment, and keeps an opinion given later", () => {
    const { ask, server } = setup();
    const at = T - 1000;
    const liked = { opinion: "like", opinionAt: T - 500 };
    ask("upload", { lines: [line(1, { start: at, end: at }), line(2, liked), line(3, { opinion: "like", opinionAt: at })] });
    ask("deleteAll", { viewer: "main", at });
    const rows = () => server.lines("main", "a").map((l) => [l.id, l.source, l.opinion, l.seconds]);
    assert.deepEqual(rows(), [[id(2), "opinion", "like", 0]]);
    const late = [line(1, { start: at, end: at }), line(2, { editedAt: T }), line(4, liked), line(5, { start: T - 10, end: T - 5 }), deleted(6, T - 2000)];
    const { BEFORE_DELETE } = contract.REJECT;
    assert.deepEqual(statuses(ask("upload", { lines: late })), [BEFORE_DELETE, BEFORE_DELETE, "accepted", "accepted", "accepted"]);
    assert.deepEqual(rows(), [[id(2), "opinion", "like", 0], [id(4), "opinion", "like", 0], [id(5), "vera", undefined, 3600]]);
  });

  test("a start its own clock hadn't reached is refused only after a Delete all", () => {
    const { ask } = setup();
    const ahead = (n) => line(n, { start: T + 60000, end: T + 60000 });
    assert.deepEqual(statuses(ask("upload", { lines: [ahead(1)] })), ["accepted"]);
    ask("deleteAll", { viewer: "main", at: T - 1000 });
    assert.deepEqual(statuses(ask("upload", { lines: [ahead(2)] })), [contract.REJECT.BEFORE_DELETE]);
  });

  test("a merged viewer's lines move and late uploads follow, but not its import marker", () => {
    const { ask, server } = setup();
    ask("upload", { lines: [line(1, { viewer: "old" })] });
    ask("mark", { viewer: "old", marker: contract.MARKERS.IMPORT });
    const before = ask("pull").body.cursor;
    ask("rekeyViewer", { from: "old", to: "main" });
    assert.deepEqual(ask("pull", { cursor: before }).body.lines.map((l) => [l.viewer, l.id]), [["main", id(1)]], "every device pulls the move");
    const { cursor } = ask("pull").body;
    ask("rekeyViewer", { from: "old", to: "main" });
    ask("rekeyViewer", { from: "main", to: "old" });
    assert.equal(ask("pull").body.cursor, cursor, "doing it twice, or the other way round, changes nothing");
    const late = ask("upload", { lines: [line(2, { viewer: "old" })] });
    assert.deepEqual([late.body.results[0].viewer, late.body.results[0].status], ["old", "accepted"]);
    assert.deepEqual([server.lines("old", "a").length, server.lines("main", "a").length], [0, 2]);
    assert.equal(ask("mark", { viewer: "main", marker: contract.MARKERS.IMPORT }).body.first, true, "main's own library is still to come");
    assert.equal(ask("mark", { viewer: "old", marker: contract.MARKERS.IMPORT }).body.first, false);
    assert.deepEqual(ask("pull").body.aliases.map(({ from, to }) => [from, to]), [["old", "main"]]);
  });

  test("a late upload is checked against the Delete all of the id it was made under", () => {
    const { ask, server } = setup();
    ask("deleteAll", { viewer: "main" });
    ask("rekeyViewer", { from: "old", to: "main" });
    assert.deepEqual(statuses(ask("upload", { lines: [line(1, { viewer: "old" }), line(2)] })), ["accepted", contract.REJECT.BEFORE_DELETE]);
    ask("deleteAll", { viewer: "main" });
    assert.deepEqual(server.lines("main", "a"), []);
    assert.deepEqual(statuses(ask("upload", { lines: [line(1, { viewer: "old" })] })), [contract.REJECT.BEFORE_DELETE], "now both ids are covered");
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
    at(T + 2 * contract.NUMBERS.HARD_DELETE_MS - 1);
    ask("hideViewer", { viewer: "main" });
    assert.equal(server.lines("main", "a").length, 1);
    at(T + 2 * contract.NUMBERS.HARD_DELETE_MS);
    assert.equal(ask("pull").body.viewers[0].state, "deleted", "hiding it again doesn't start the 30 days over");
    assert.deepEqual(server.lines("main", "a"), []);
    const next = { lines: [line(2, { start: T, end: T, editedAt: T })] };
    assert.deepEqual(statuses(ask("upload", next)), [contract.REJECT.VIEWER_DELETED]);
    ask("restoreViewer", { viewer: "main" });
    assert.deepEqual(statuses(ask("upload", next)), ["accepted"], "it starts empty, and takes new lines");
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
