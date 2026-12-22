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
const deleted = (n, deletedAt, more = {}) => ({ id: id(n), viewer: "main", deletedAt, ...more });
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
    const session = line(1, { seconds: 99, editedAt: T - 10, name: "Film, the" });
    // Another device's name for the title: only the label of an opinion-only row, so it isn't compared below
    const clear = line(1, { opinion: "", opinionAt: T - 20 });
    const play = (list) => {
      const { ask, server } = setup();
      for (const one of list) ask("upload", { lines: [one] });
      const [{ seq: _, name: __, ...kept }] = server.lines("main", "a");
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

  test("the first start a line was accepted with is never replaced", () => {
    const { ask, server, at } = setup();
    ask("upload", { lines: [line(1)] });
    at(T + 5000);
    // Sent again after the device's clock was corrected by an hour: its sentAt, and so the shift, is another
    ask("upload", { sentAt: T + 5000 + 3600000, lines: [line(1, { seconds: 99, editedAt: T + 3600000 })] });
    const [kept] = server.lines("main", "a");
    assert.deepEqual([kept.seconds, kept.serverStart], [99, T - 7200000]);
  });

  test("a pulled line reaches a new server with every time it had, whatever the clock says now", () => {
    const { ask, server } = setup();
    // Recorded by a device a day ahead, pulled by one an hour behind, which then sends it to a new server
    const ahead = T + 86400000;
    const lines = [line(1, { start: ahead - 7200000, end: ahead - 3600000, editedAt: ahead, opinion: "like", opinionAt: ahead - 5000 }), deleted(2, ahead - 4000)];
    ask("upload", { sentAt: ahead, lines });
    const strip = ({ seq: _, ...row }) => row;
    const held = ask("pull").body.lines.map(strip);
    for (const sentAt of [T - 3600000, T, T + 86400000]) {
      server.forget("a");
      assert.deepEqual(statuses(ask("upload", { sentAt, lines: held.map(contract.wireLine) })), ["accepted", "accepted"]);
      assert.deepEqual(ask("pull").body.lines.map(strip).sort((a, b) => (a.id < b.id ? -1 : 1)), held.toSorted((a, b) => (a.id < b.id ? -1 : 1)));
    }
  });

  test("a line sent again after its clock was set back or put right keeps the start a server accepted", () => {
    const { ask, server } = setup();
    const fast = 3600000;
    const mine = line(1, { start: T - 7200000 + fast, end: T - 5400000 + fast, editedAt: T - 5400000 + fast });
    ask("upload", { sentAt: T + fast, lines: [mine] });
    const [held] = ask("pull").body.lines;
    assert.equal(held.serverStart, T - 7200000);
    // A new server hears of a Delete all first, then of the line, from a clock that is right now or far behind
    const send = (deletedAt, one, sentAt = T) => {
      server.forget("a");
      ask("deleteAll", { viewers: ["main"], serverAt: deletedAt });
      return statuses(ask("upload", { sentAt, lines: [one] }));
    };
    assert.deepEqual(send(T - 7000000, contract.wireLine(held)), [contract.REJECT.BEFORE_DELETE]);
    for (const sentAt of [T, T - 86400000]) assert.deepEqual(send(T - 7300000, contract.wireLine(held), sentAt), ["accepted"]);
    // Written again here since: the session is new, its start still the one that was accepted
    const later = contract.written(held, "session", { now: T - 86400000, device: "phone" });
    assert.deepEqual(send(T - 7300000, contract.wireLine(later), T - 86400000), ["accepted"]);
    assert.equal(server.lines("main", "a")[0].serverStart, held.serverStart);
  });

  test("a new server gets each viewer's Delete all at the time the old one gave it", () => {
    const { ask, server } = setup();
    ask("deleteAll", { viewers: ["main"], sentAt: T - 60000, at: T - 65000 });
    const [{ deletedAt }] = ask("pull").body.viewers;
    assert.equal(deletedAt, T - 5000);
    server.forget("a");
    for (const [sentAt, serverAt, kept] of [[T + 3600000, deletedAt, deletedAt], [T - 3600000, deletedAt, deletedAt], [T, T + 5, T]]) {
      assert.equal(ask("deleteAll", { viewers: ["main"], sentAt, serverAt }).body.deletedAt, kept);
    }
    assert.equal(ask("mark", { viewer: "main", marker: contract.MARKERS.IMPORT, sentAt: 5, serverAt: deletedAt }).body.at, deletedAt);
  });

  // One device and its row: send() is the request as the Worker hears it `took` ms later, hear() its answer, or a pull
  const device = (options) => {
    const { ask, server, at } = setup(options);
    const send = (row, sentAt, took) => {
      const sent = contract.wireLine(row);
      at(sentAt + took);
      const { body } = ask("upload", { sentAt, lines: [sent] });
      assert.deepEqual(statuses({ body }), ["accepted"]);
      return contract.stamped(sent, { sentAt, now: body.now });
    };
    const pull = () => ask("pull").body.lines.at(-1);
    return { send, pull, server, hear: (row, theirs) => contract.settled(row, theirs, { device: "phone", skew: 0 }) };
  };
  const write = (row, part, now, fields) => contract.written(row, part, { now, device: "phone", fields });

  test("what is written while an older write is on its way wins, however slow that one was and even if its answer is lost", () => {
    const start = line(1, { unsent: ["session"] });
    const { unsent: _, ...whole } = start;
    const like = write(start, "opinion", T, { opinion: "like" });
    const cases = {
      "a clear": [like, (row) => write(row, "opinion", T + 1000, { opinion: "" }), (kept) => kept.opinion === ""],
      "a delete": [like, (row) => write(row, "delete", T + 1000), (kept) => contract.isTombstone(kept)],
      "a longer session": [start, (row) => write(row, "session", T - 3000000, { seconds: 99 }), (kept) => kept.seconds === 99],
      "a like after a delete": [
        write(start, "delete", T),
        (row) => write(row, "opinion", T + 1000, { ...whole, source: "opinion", day: "", start: 0, end: 0, seconds: 0, opinion: "like" }),
        (kept) => kept.opinion === "like" && !contract.isTombstone(kept),
      ],
    };
    for (const [name, [first, change, won]] of Object.entries(cases)) {
      for (const lost of [false, true]) {
        const { send, pull, hear, server } = device();
        const answer = send(first, T + 500, 20000);
        const newer = change(first);
        assert.equal(contract.validateLine(newer).ok, true, name);
        const waiting = hear(newer, lost ? pull() : answer);
        assert.ok(waiting.unsent.length, name);
        const second = send(waiting, T + 21000, 10);
        const [kept] = server.lines("main", "a");
        assert.ok(won(kept), `${name}, answer lost: ${lost}`);
        // And the device knows the times the Worker gave it, without a pull
        const settled = hear(waiting, second);
        assert.equal(settled.unsent, undefined, name);
        const times = ["serverOpinionAt", "serverDeletedAt", ...(kept.source === "vera" ? ["serverEditedAt", "serverEnd"] : [])];
        for (const key of times) assert.equal(settled[key], kept[key], `${name} ${key}`);
      }
    }
  });

  test("a write that this device takes for newer than another's is the newer one on the server too", () => {
    // The TV's like took 30 s to arrive. The phone rated later by its own clock, with a skew from that slow a request
    const { send, server } = device();
    const like = write(line(1), "opinion", T, { opinion: "like" });
    send(like, T, 30);
    const pulled = send({ ...like, opinionBy: "tv", opinion: "dislike", opinionAt: T + 100 }, T + 100, 30000);
    assert.equal(pulled.serverOpinionAt, T + 30100);
    const cleared = write(like, "opinion", T + 200, { opinion: "" });
    const plain = contract.stamped(contract.wireLine(cleared), { sentAt: T + 30200, now: T + 30210 });
    assert.ok(plain.serverOpinionAt < pulled.serverOpinionAt, "without what it has to beat it would lose there");
    const waiting = contract.settled(cleared, pulled, { device: "phone", skew: 30000 });
    send(waiting, T + 30200, 10);
    assert.equal(server.lines("main", "a")[0].opinion, "");
  });

  test("a rating that was on its way at the press of Delete all goes with a second one", () => {
    const { ask, at, server } = setup();
    const row = contract.written(line(1), "opinion", { now: T, device: "phone", fields: { opinion: "like" } });
    const sent = contract.wireLine(row);
    // Sent at T, pressed at T + 1000, heard by the server at T + 9000
    at(T + 9000);
    ask("upload", { sentAt: T, lines: [sent] });
    const { serverOpinionAt } = contract.stamped(sent, { sentAt: T, now: T + 9000 });
    at(T + 9100);
    ask("deleteAll", { viewers: ["main"], at: T + 1000 });
    assert.equal(server.lines("main", "a")[0].opinion, "like", "it got a later time than the press");
    ask("deleteAll", { viewers: ["main"], serverAt: serverOpinionAt });
    assert.deepEqual(server.lines("main", "a"), []);
  });

  test("a write after the clock was put back an hour still wins over the ones a server has", () => {
    const { send, hear, server } = device();
    const like = write(line(1), "opinion", T, { opinion: "like" });
    const held = hear(like, send(like, T, 0));
    const cleared = write(held, "opinion", T - 3600000, { opinion: "" });
    assert.equal(cleared.opinionAt, T - 3600000);
    const again = send(cleared, T - 3599000, 3600000 + 5);
    assert.equal(server.lines("main", "a")[0].opinion, "");
    assert.equal(hear(cleared, again).serverOpinionAt, server.lines("main", "a")[0].serverOpinionAt);
  });

  test("a delete is still sent when a rating that must stay here came after it", () => {
    const { send, hear, server } = device();
    const held = hear(line(1), send(line(1), T, 0));
    const gone = write(held, "delete", T + 1000);
    const back = write(gone, "opinion", T + 2000, {
      ...line(1), unsent: ["delete", "opinion"], source: "opinion", day: "", start: 0, end: 0, seconds: 0, finished: false, opinion: "like", adult: "adult",
    });
    assert.equal(contract.validateLine(back).ok, true);
    const after = hear(back, send(back, T + 3000, 0));
    assert.equal(contract.isTombstone(server.lines("main", "a")[0]), true);
    assert.deepEqual([after.opinion, after.unsent], ["like", ["opinion"]], "the rating stays, and stays unsent");
    assert.equal(after.serverDeletedAt, server.lines("main", "a")[0].serverDeletedAt);
  });

  test("a full diary keeps nothing new, but still deletes", () => {
    const { ask, server } = setup({ quotaBytes: 700 });
    assert.equal(ask("upload", { lines: [line(1)] }).body.quota, "ok");
    const answer = ask("upload", { lines: [line(2), line(3), line(4), deleted(1, T)] });
    assert.deepEqual([statuses(answer), answer.body.quota], [["full", "full", "full", "accepted"], "full"]);
    assert.deepEqual(server.lines("main", "a").map((l) => [l.id, contract.isTombstone(l)]), [[id(1), true]]);
    assert.equal(ask("upload", { lines: [deleted(2, T)] }).body.quota, "ok", "deletes alone never report it full");
  });

  test("Delete all takes what started before it, on the server's clock, and refuses it later", () => {
    const { ask, server } = setup();
    ask("upload", { lines: [line(1), line(2, { start: T - 100, end: T - 50 }), line(3, { viewer: "kid" })] });
    // Made offline an hour ago, by a device whose clock is a day behind
    const behind = T - 86400000;
    assert.equal(ask("deleteAll", { viewers: ["main"], sentAt: behind, at: behind - 3600000 }).body.deletedAt, T - 3600000);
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
    ask("deleteAll", { viewers: ["main"], at });
    const rows = () => server.lines("main", "a").map((l) => [l.id, l.source, l.opinion, l.seconds]);
    assert.deepEqual(rows(), [[id(2), "opinion", "like", 0]]);
    const late = [line(1, { start: at, end: at }), line(2, { editedAt: T }), line(4, liked), line(5, { start: T - 10, end: T - 5 }), deleted(6, T - 2000)];
    const { BEFORE_DELETE } = contract.REJECT;
    assert.deepEqual(statuses(ask("upload", { lines: late })), [BEFORE_DELETE, BEFORE_DELETE, "accepted", "accepted", "accepted"]);
    assert.deepEqual(rows(), [
      [id(2), "opinion", "like", 0], [id(6), undefined, undefined, undefined], [id(4), "opinion", "like", 0], [id(5), "vera", undefined, 3600],
    ], "a delete stays, whatever else covers the line");
  });

  test("a deleted line stays deleted through a Delete all and a new server", () => {
    const { ask, server } = setup();
    ask("upload", { lines: [deleted(1, T - 5000)] });
    ask("deleteAll", { viewers: ["main"], at: T - 1000 });
    assert.equal(contract.isTombstone(server.lines("main", "a")[0]), true);
    // The device that heard only of the delete sends it to a server that never heard of the Delete all
    const held = contract.wireLine(server.lines("main", "a")[0]);
    server.forget("a");
    ask("upload", { lines: [line(1)] });
    ask("upload", { lines: [held] });
    assert.equal(contract.isTombstone(server.lines("main", "a")[0]), true);
  });

  test("a clear on a deleted line is only taken off by a Delete all that comes after it", () => {
    // It can have been made under a viewer that was merged in, and a tombstone doesn't say so
    const gone = deleted(1, T - 9000, { opinion: "", opinionAt: T - 5000, opinionBy: "tv" });
    const { ask, server } = setup();
    ask("deleteAll", { viewers: ["main"], at: T - 1000 });
    assert.deepEqual(statuses(ask("upload", { lines: [gone] })), ["accepted"]);
    assert.deepEqual(server.lines("main", "a").map((l) => l.opinion), [""]);
    ask("deleteAll", { viewers: ["main"] });
    assert.deepEqual(server.lines("main", "a").map((l) => [l.deletedAt, l.opinion]), [[T - 9000, undefined]]);
  });

  test("a rating without a session never takes the start of one away", () => {
    const rated = { source: "opinion", day: "", start: 0, end: 0, seconds: 0, finished: false, opinion: "like", opinionAt: T - 10, editedAt: T - 10 };
    const { ask, server } = setup();
    ask("upload", { lines: [line(1, { ...rated, serverStart: 0 })] });
    ask("deleteAll", { viewers: ["main"], at: T - 1000 });
    // The session's clock was ahead: no server has had its start, so the 0 it was told is no proof that one had
    const ahead = line(1, { start: T + 5000, end: T + 9000, editedAt: T + 9000, serverStart: 0 });
    assert.deepEqual(statuses(ask("upload", { lines: [ahead] })), [contract.REJECT.BEFORE_DELETE]);
    ask("upload", { lines: [line(1, { start: T - 500, end: T - 100, editedAt: T - 100, serverStart: 0 })] });
    assert.deepEqual(server.lines("main", "a").map((l) => [l.serverStart, l.opinion]), [[T - 500, "like"]]);
  });

  test("a start its own clock hadn't reached is refused only after a Delete all", () => {
    const { ask, server } = setup();
    const ahead = (n) => line(n, { start: T + 60000, end: T + 60000 });
    assert.deepEqual(statuses(ask("upload", { lines: [ahead(1)] })), ["accepted"]);
    ask("deleteAll", { viewers: ["main"], at: T - 1000 });
    assert.deepEqual(statuses(ask("upload", { lines: [ahead(2)] })), [contract.REJECT.BEFORE_DELETE]);
    // Accepted before the clock was set back: the start accepted then still counts
    assert.deepEqual(statuses(ask("upload", { lines: [{ ...ahead(1), seconds: 9, editedAt: T }] })), ["accepted"]);
    assert.equal(server.lines("main", "a")[0].seconds, 9);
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
    ask("deleteAll", { viewers: ["main"] });
    ask("rekeyViewer", { from: "old", to: "main" });
    assert.deepEqual(statuses(ask("upload", { lines: [line(1, { viewer: "old" }), line(2)] })), ["accepted", contract.REJECT.BEFORE_DELETE]);
    ask("deleteAll", { viewers: ["main"] });
    assert.deepEqual(server.lines("main", "a").map((l) => l.madeUnder), ["old"], "pressed by a device that hadn't heard of the merge");
    ask("deleteAll", { viewers: ["main", "old"] });
    assert.deepEqual(server.lines("main", "a"), []);
    assert.deepEqual(statuses(ask("upload", { lines: [line(1, { viewer: "old" })] })), [contract.REJECT.BEFORE_DELETE], "now both ids are covered");
  });

  test("a merged line keeps the id it was made under, so a new server takes it whatever the kept viewer deleted", () => {
    const { ask, server } = setup();
    ask("upload", { lines: [line(1, { viewer: "old" }), deleted(2, T, { viewer: "old" }), line(3)] });
    ask("deleteAll", { viewers: ["main"] });
    ask("rekeyViewer", { from: "old", to: "main" });
    const pulled = ask("pull").body.lines;
    assert.deepEqual(pulled.map((l) => [l.id, l.viewer, l.madeUnder]), [[id(2), "main", undefined], [id(1), "main", "old"]]);
    assert.equal(contract.validateLine(pulled[1]).ok, true);
    const wire = contract.wireLine(pulled[1]);
    assert.deepEqual([wire.viewer, wire.madeUnder], ["old", undefined]);
    server.forget("a");
    ask("deleteAll", { viewers: ["main"] });
    ask("rekeyViewer", { from: "old", to: "main" });
    assert.deepEqual(statuses(ask("upload", { lines: [wire] })), ["accepted"]);
    assert.deepEqual(server.lines("main", "a").map((l) => [l.viewer, l.madeUnder]), [["main", "old"]]);
  });

  test("a page names the Delete alls that come on a later one, because its lines have been through them", () => {
    const { ask } = setup({ pullLines: 1 });
    ask("upload", { lines: [line(1)] });
    assert.deepEqual(ask("pull").body.wiped, []);
    const { deletedAt } = ask("deleteAll", { viewers: ["main", "kid"], at: T - 1000 }).body;
    const pages = [ask("pull").body];
    while (pages.at(-1).more) pages.push(ask("pull", { cursor: pages.at(-1).cursor }).body);
    const seen = new Set();
    for (const page of pages) {
      for (const { viewer } of page.viewers) seen.add(viewer);
      const known = [...seen, ...page.wiped.map((w) => w.viewer)];
      assert.deepEqual(known.sort(), ["kid", "main"], "both are known on every page, each once");
      assert.ok(page.wiped.every((w) => w.deletedAt === deletedAt && Object.keys(w).length === 2));
    }
    assert.ok(pages.length > 1);
    assert.deepEqual(pages.at(-1).wiped, []);
  });

  test("two rows of one id that meet in a merge keep the id with the older Delete all", () => {
    const both = ["old", "main"].map((viewer) => line(1, { viewer, source: "estimated", start: 0, end: 0, day: "" }));
    for (const [wiped, made] of [["main", "old"], ["old", undefined], [null, undefined]]) {
      const { ask, server } = setup();
      // An opinion newer than the Delete all keeps the row; an undated estimate alone would go
      if (wiped) ask("deleteAll", { viewers: [wiped], at: T - 1000 });
      ask("upload", { lines: both.map((l) => ({ ...l, opinion: "like", opinionAt: T - 10 })) });
      ask("rekeyViewer", { from: "old", to: "main" });
      assert.deepEqual(server.lines("main", "a").map((l) => l.madeUnder), [made], `${wiped}`);
    }
  });

  test("a merge hands out the alias first, then every line it moved, also one that changes nothing where it lands", () => {
    const { ask } = setup();
    const both = (viewer, seconds) => line(1, { viewer, seconds, editedAt: T - (viewer === "main" ? 100 : 900) });
    ask("upload", { lines: [both("main", 60), both("old", 30), line(2, { viewer: "old" }), line(3)] });
    const { cursor } = ask("pull").body;
    ask("rekeyViewer", { from: "old", to: "main" });
    const { aliases, lines } = ask("pull", { cursor }).body;
    // A device makes one row of its two at the alias, and has to hear after it which one the server kept
    assert.deepEqual(lines.map((l) => [l.id, l.seconds, l.madeUnder]).sort(), [[id(1), 60, undefined], [id(2), 3600, "old"]]);
    assert.equal(aliases.length, 1);
    assert.ok(lines.every((l) => l.seq > aliases[0].seq), "after the alias");
    assert.equal(new Set(lines.map((l) => l.seq)).size, 2);
  });

  test("a merge into a viewer that was merged itself follows it, and brings a hidden one back", () => {
    const { ask, server } = setup();
    ask("upload", { lines: [line(1, { viewer: "a" }), line(2, { viewer: "b" })] });
    ask("rekeyViewer", { from: "a", to: "b" });
    ask("hideViewer", { viewer: "main" });
    ask("rekeyViewer", { from: "b", to: "main" });
    const { aliases, viewers, lines } = ask("pull").body;
    assert.deepEqual(aliases.map(({ from, to }) => [from, to]).sort(), [["a", "main"], ["b", "main"]]);
    assert.equal(viewers.find((v) => v.viewer === "main").state, "restored");
    assert.deepEqual(lines.map((l) => [l.viewer, l.madeUnder]).sort(), [["main", "a"], ["main", "b"]]);
    assert.equal(new Set(lines.map((l) => l.seq)).size, 2, "each moved line has a seq of its own");
    ask("upload", { lines: [line(3, { viewer: "a" })] });
    assert.equal(server.lines("main", "a").length, 3);
  });

  test("a marker keeps its first time, and the cutover is one per device", () => {
    const { ask, at } = setup();
    const { CUTOVER, IMPORT } = contract.MARKERS;
    const mark = (marker, device) => { const { at: when, first } = ask("mark", { viewer: "main", marker, device }).body; return [when, first]; };
    assert.deepEqual([mark(CUTOVER, "phone"), mark(IMPORT)], [[T, true], [T, true]]);
    at(T + 5000);
    assert.deepEqual([mark(CUTOVER, "phone"), mark(CUTOVER, "tv"), mark(IMPORT, "tv")], [[T, false], [T + 5000, true], [T, false]]);
  });

  test("an operation without a proper viewer is refused whole", () => {
    const { ask } = setup();
    for (const viewer of [undefined, "", "a b", 3]) {
      for (const op of ["hideViewer", "restoreViewer", "mark"]) assert.equal(ask(op, { viewer, marker: "import" }).status, 400, op);
      assert.equal(ask("deleteAll", { viewers: [viewer] }).status, 400);
      assert.equal(ask("rekeyViewer", { from: "a", to: viewer }).status, 400);
    }
    for (const viewers of [undefined, [], "main"]) assert.equal(ask("deleteAll", { viewers, viewer: "main" }).status, 400);
  });

  test("a hidden viewer can come back for 30 days, then the lines are gone", () => {
    const { ask, server, at } = setup();
    ask("upload", { lines: [line(1)] });
    ask("hideViewer", { viewer: "main" });
    ask("restoreViewer", { viewer: "main" });
    at(T + contract.NUMBERS.HARD_DELETE_MS);
    assert.equal(ask("pull").body.viewers[0].state, "restored");
    assert.equal(server.lines("main", "a").length, 1);
    ask("hideViewer", { viewer: "main", at: T }); // a device's own time isn't used: 30 days from when it was heard of
    at(T + 2 * contract.NUMBERS.HARD_DELETE_MS - 1);
    ask("hideViewer", { viewer: "main", at: T });
    assert.equal(server.lines("main", "a").length, 1);
    at(T + 2 * contract.NUMBERS.HARD_DELETE_MS);
    assert.equal(ask("pull").body.viewers[0].state, "deleted", "hiding it again doesn't start the 30 days over");
    assert.deepEqual(server.lines("main", "a"), []);
    const next = { lines: [line(2, { start: T, end: T, editedAt: T })] };
    assert.deepEqual(statuses(ask("upload", next)), [contract.REJECT.VIEWER_DELETED]);
    ask("restoreViewer", { viewer: "main" });
    assert.deepEqual(statuses(ask("upload", next)), ["accepted"], "it starts empty, and takes new lines");
  });

  test("a line deleted by hand stays deleted when its viewer is emptied and comes back", () => {
    const { ask, server, at } = setup();
    ask("upload", { lines: [deleted(1, T - 100), deleted(2, T - 100), line(2, { opinion: "like", opinionAt: T - 50 }), line(3)] });
    const { cursor } = ask("pull").body;
    ask("hideViewer", { viewer: "main" });
    at(T + contract.NUMBERS.HARD_DELETE_MS);
    ask("restoreViewer", { viewer: "main" });
    const back = ask("pull", { cursor }).body;
    assert.deepEqual(back.lines.map((l) => [l.id, contract.isTombstone(l)]), [[id(2), true]], "only what changed is pulled");
    // A device that was away for all of it sends its copies
    ask("upload", { lines: [line(1), line(2)] });
    assert.deepEqual(server.lines("main", "a").map((l) => [l.id, contract.isTombstone(l), l.opinion]).sort(), [[id(1), true, undefined], [id(2), true, undefined]]);
  });

  test("an id merged into a viewer that was emptied says so once that viewer is merged on", () => {
    const { ask, server, at } = setup();
    ask("upload", { lines: [line(1, { viewer: "a" }), line(2, { viewer: "b" })] });
    const away = ask("pull").body; // holds line 1 under "a"
    ask("rekeyViewer", { from: "a", to: "b" });
    ask("hideViewer", { viewer: "b" });
    at(T + contract.NUMBERS.HARD_DELETE_MS);
    ask("restoreViewer", { viewer: "b" });
    ask("upload", { lines: [line(3, { viewer: "a" })] });
    ask("rekeyViewer", { from: "b", to: "main" });
    ask("deleteAll", { viewers: ["b"], at: T - 86400000 }); // moves b's record behind the aliases
    const back = ask("pull", { cursor: away.cursor }).body;
    for (const from of ["a", "b"]) {
      const { to, emptiedSeq } = back.aliases.find((alias) => alias.from === from);
      assert.equal(to, "main");
      assert.ok(away.lines.filter((l) => l.viewer === from).every((l) => l.seq <= emptiedSeq), from);
      assert.ok(back.lines.every((l) => l.seq > emptiedSeq), "what is there now is spared");
    }
    assert.deepEqual(server.lines("main", "a").map((l) => l.id), [id(3)]);
    ask("rekeyViewer", { from: "kid", to: "main" });
    assert.equal(ask("pull").body.aliases.find((alias) => alias.from === "kid").emptiedSeq, null);
  });

  test("a device that was away from the hide to the restore can tell which of its lines went", () => {
    const { ask, at } = setup();
    ask("upload", { lines: [line(1), line(2, { viewer: "kid" })] });
    const away = ask("pull").body;
    assert.equal(away.viewers.length, 0);
    ask("hideViewer", { viewer: "main" });
    at(T + contract.NUMBERS.HARD_DELETE_MS);
    ask("restoreViewer", { viewer: "main" });
    ask("upload", { lines: [line(3)] });
    ask("deleteAll", { viewers: ["main"], at: T - 86400000 }); // moves the record behind the new line
    const back = ask("pull", { cursor: away.cursor }).body;
    const [{ state, emptiedSeq }] = back.viewers;
    assert.equal(state, "restored", "the state alone says nothing");
    const held = [...away.lines, ...back.lines].filter((l) => l.viewer === "main");
    assert.deepEqual(held.filter((l) => l.seq > emptiedSeq).map((l) => l.id), [id(3)]);
    assert.deepEqual(held.filter((l) => l.seq <= emptiedSeq).map((l) => l.id), [id(1)]);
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
