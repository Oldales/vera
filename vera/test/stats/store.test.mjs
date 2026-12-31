// The diary on the device (vera/stats/store.js): who may write when, and the rules of rows.js that random runs
// (store-same.test.mjs, D:/vera-stats/fuzz) hardly ever meet.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { veraDiaryContract as C } from "../../stats/contract.js";
import { createDiaryStore } from "../../stats/store.js";
import { diaryHost, dump } from "./diary-host.mjs";

const T = Date.UTC(2026, 11, 20, 20), M = 60000;
const FILM = { titleId: "tt1", type: "movie", name: "Film" };
const RAW = C.rawSession("phone", T, "tt1"), RATING = C.rawOpinion("tt1");
const played = (more = {}) => ({ ...FILM, day: "2026-12-20", start: T, end: T + 10 * M, seconds: 600, finished: false, adult: "clean", ...more });
const rated = (opinion, more = {}) => ({ ...FILM, opinion, adult: "clean", ...more });
const idOf = (raw, salt = "s") => C.opaqueId(salt, raw);

const device = async (options = {}) => {
  let clock = T + 20 * M;
  const it = diaryHost({ now: () => clock, ...options });
  const store = createDiaryStore(it.host, options.parts || {});
  await store.setMeta("salt", "s");
  return Object.assign(it, {
    store, at: (t) => { clock = t; },
    rows: async () => (await dump(it.databases))?.lines ?? [],
    meta: async (key) => (await dump(it.databases)).meta.get(key),
    // A line as a pull hands it out
    line: async (raw, more) => ({
      id: await idOf(raw), viewer: "main", ...FILM, day: "", start: 0, end: 0, seconds: 0, finished: false, editedAt: T, device: "tv", source: "opinion",
      adult: "clean", opinion: "like", opinionAt: T, serverOpinionAt: T, serverEditedAt: T, serverStart: 0, serverEnd: 0, seq: 1, ...more,
    }),
    pull: (page) => store.apply({ salt: "s", upto: 1, ...page }),
    send: async (answer, times = {}) => {
      const sent = (await store.waiting()).map((row) => ({ viewer: row.viewer, line: C.wireLine(row) }));
      await store.settle(sent, sent.map((one, i) => answer(one, i)), { sentAt: clock, now: clock, prev: 0, seq: 1, salt: "s", ...times });
      return sent;
    },
  });
};

describe("writes on this device", () => {
  test("a session, saved again and again, and a rating next to it", async () => {
    const it = await device(), { store } = it;
    assert.equal(await store.patchSession("main", RAW, played()), "saved");
    assert.equal(await store.patchOpinion("main", RAW, rated("like")), true);
    assert.equal(await store.patchSession("main", RAW, played({ seconds: 1200, end: T + 20 * M, finished: true }), { again: true }), "saved");
    const [line, ...more] = await store.lines("main");
    assert.deepEqual([more.length, line.seconds, line.finished, line.opinion, line.device, line.rawId], [0, 1200, true, "like", "phone", RAW]);
    assert.deepEqual(await store.get("main", RAW), line);
    assert.deepEqual((await store.waiting()).map((row) => row.unsent), [["session", "opinion"]]);
    // Clearing what isn't there writes nothing, and only a raw id makes a row
    assert.equal(await store.patchOpinion("main", RATING, rated("")), true);
    assert.equal(await store.patchOpinion("main", "e".repeat(64), rated("like")), false);
    assert.equal((await it.rows()).length, 1);
  });

  test("a deleted line is over, and stays deleted", async () => {
    const it = await device(), { store } = it;
    await store.patchSession("main", RAW, played());
    assert.equal(await store.remove("main", [RAW, C.rawImport("tt1")]), true);
    assert.equal(await store.patchSession("main", RAW, played({ seconds: 900 }), { again: true }), "over");
    const rows = await it.rows();
    assert.deepEqual(rows.map((row) => [row.titleId, row.unsent, row.local]), [[undefined, ["delete"], undefined], [undefined, ["delete"], undefined]]);
    // A like brings it back as a rating, and that may be deleted and liked again
    for (let n = 0; n < 2; n++) {
      it.at(T + (30 + n) * M);
      await store.patchOpinion("main", RAW, rated("like"));
      assert.deepEqual([(await store.get("main", RAW)).source, (await store.get("main", RAW)).seconds], ["opinion", 0]);
      it.at(T + (30 + n) * M + 5);
      await store.remove("main", [RAW]);
      assert.equal(C.isTombstone(await store.get("main", RAW)), true);
    }
  });

  test("several lines go together or not at all, and what one of them shares with a server is told", async () => {
    const it = await device(), { store } = it, [clean, own, seen] = [RAW, `${RAW}x`, C.rawImport("tt1")];
    await store.patchSession("main", clean, played());
    await store.patchSession("main", own, played({ adult: "adult" }));
    for (const lines of [[[clean], [own, "nope"]], [[own, "nope"], [clean]]]) assert.equal(await store.remove("main", ...lines), false);
    assert.deepEqual((await it.rows()).map((row) => C.isTombstone(row)), [false, false]);
    // (what only this device has is deleted here alone; what both cover is not)
    assert.equal(await store.remove("main", [own, seen], [clean, seen]), true);
    assert.deepEqual((await it.rows()).filter((row) => row.local).map((row) => row.rawId), [own]);
  });

  test("a line that Delete all took isn't written again, one from after it is", async () => {
    const it = await device(), { store } = it;
    await store.patchSession("main", RAW, played());
    await store.patchOpinion("main", RATING, rated("like"));
    assert.equal(await store.deleteAll("main"), true);
    assert.deepEqual([await store.lines("main"), (await it.meta("outbox")).map((op) => [op.op, op.viewers, op.at])], [[], [["deleteAll", ["main"], T + 20 * M]]]);
    assert.equal(await store.patchSession("main", RAW, played({ seconds: 900 }), { again: true }), "over");
    assert.equal(await store.patchSession("main", C.rawSession("phone", T + 5, "tt1"), played({ start: T + 5 })), "over");
    assert.equal(await store.patchSession("main", C.rawSession("phone", T + 21 * M, "tt1"), played({ start: T + 21 * M, end: T + 22 * M })), "saved");
  });

  test("what isn't known to be clean stays, and what turns out 18+ leaves the server", async () => {
    const it = await device(), { store } = it;
    await store.patchSession("main", RAW, played({ adult: "legacy", streamStubs: [{ text: "one" }] }));
    await store.patchSession("main", RAW, played({ adult: "legacy", streamStubs: [{ text: "two" }, { text: "one", cut: true }] }), { again: true });
    assert.deepEqual((await store.pending()).map((row) => row.streamStubs), [[{ text: "one", cut: true }, { text: "two" }]]);
    assert.deepEqual(await store.waiting(), []);
    await store.reclassify("main", RAW, "clean");
    assert.deepEqual([(await store.waiting()).length, await store.pending()], [1, []]);
    await it.send(() => ({ status: "accepted", seq: 1 }));
    // Another stream, not looked up yet: it waits here again, and the row remembers that the server has the line
    await store.patchSession("main", RAW, played({ seconds: 900, adult: "legacy" }), { again: true });
    assert.deepEqual([(await store.waiting()).length, (await store.pending()).length], [0, 1]);
    await store.reclassify("main", RAW, "adult");
    const rows = await it.rows(), again = await idOf(C.rawAgain(RAW));
    const moved = rows.find((row) => row.id === again), gone = rows.find((row) => row.id !== again);
    assert.deepEqual([moved.adult, moved.seconds, moved.rawId, moved.seq], ["adult", 900, C.rawAgain(RAW), undefined]);
    assert.deepEqual([C.isTombstone(gone), gone.unsent, gone.local], [true, ["delete"], undefined]);
    assert.deepEqual((await store.waiting()).map((row) => row.id), [gone.id]);
    assert.equal(await store.patchSession("main", RAW, played({ seconds: 950 }), { again: true }), "over");
  });

  test("the stubs of more streams than fit leave the line undecided for good", async () => {
    const { store } = await device();
    const streamStubs = Array.from({ length: C.NUMBERS.STUBS + 1 }, (_, n) => ({ text: `file ${n}` }));
    await store.patchSession("main", RAW, played({ adult: "legacy", streamStubs }));
    const [row] = await store.pending();
    assert.deepEqual([row.streamStubs.length, row.streamStubs.at(-1)], [C.NUMBERS.STUBS, { text: "file 9", cut: true }]);
    await store.reclassify("main", RAW, "legacy");
    assert.deepEqual([await store.pending(), (await store.get("main", RAW)).adult], [[], "legacy"]);
  });

  test("a line the contract refuses is never stored", async () => {
    const it = await device();
    assert.equal(await it.store.patchSession("main", RAW, played({ seconds: 1.5 })), "refused");
    assert.equal(await it.store.patchOpinion("main", RATING, { opinion: "like" }), false);
    assert.deepEqual([await it.rows(), it.logged.length], [[], 2]);
  });

  test("the queue is told of what may have to go", async () => {
    const told = [];
    const { store } = await device({ parts: { queue: { add: (viewer) => told.push(viewer) } } });
    await store.patchSession("main", RAW, played());
    await store.patchOpinion("kid", RATING, rated("like"));
    await store.remove("main", [RAW]);
    assert.deepEqual(told, ["main", "kid", "main"]);
  });
});

describe("two viewers read as one", () => {
  test("each keeps its rows, and one more write beats both", async () => {
    const it = await device(), { store } = it;
    await store.patchOpinion("kid", RATING, rated("like"));
    it.at(T + 21 * M);
    await store.patchOpinion("main", RATING, rated("dislike"));
    await store.merged("kid", "main");
    await store.merged("main", "kid"); // (that way round it does nothing any more)
    assert.deepEqual([(await it.meta("outbox")).length, (await it.rows()).length], [1, 2]);
    assert.equal((await store.lines("main"))[0].opinion, "dislike");
    it.at(T); // (the clock was put back)
    await store.patchOpinion("main", RATING, rated("like"));
    assert.equal((await store.get("main", RATING)).opinion, "like");
    assert.deepEqual((await it.rows()).map((row) => row.viewer), ["kid", "main"]);
    assert.equal(await store.remove("main", [RATING]), true);
    assert.ok((await it.rows()).every((row) => C.isTombstone(row)));
  });

  test("a Delete all of one id takes its lines wherever they are by now", async () => {
    const it = await device(), { store } = it;
    // In the middle of a pull: what an alias moves is only put right at its end
    await it.pull({ lines: [await it.line(RATING, { madeUnder: "kid" }), await it.line(C.rawOpinion("tt2"), { titleId: "tt2" })], more: true });
    const kid = { viewer: "kid", state: null, stateAt: null, deletedAt: T + M, emptiedSeq: null, seq: 2 };
    assert.equal((await it.pull({ viewers: [kid], more: true })).changed, 1);
    assert.deepEqual((await it.rows()).map((row) => row.titleId), ["tt2"]);
    // Pressed here: also the ids its rows were made under, and what those have under someone else
    await it.pull({ lines: [
      await it.line(C.rawOpinion("tt3"), { titleId: "tt3", madeUnder: "old", seq: 3 }), await it.line(C.rawOpinion("tt4"), { titleId: "tt4", viewer: "guest", madeUnder: "old", seq: 3 }),
    ], more: true });
    await store.deleteAll("main");
    assert.deepEqual([await it.rows(), (await it.meta("outbox"))[0].viewers], [[], ["main", "old"]]);
  });

  test("a row that goes to the kept viewer takes along what only this device knows", async () => {
    const it = await device(), { store } = it;
    await store.patchOpinion("kid", RATING, rated("like"));
    await store.merged("kid", "main");
    const [op] = await it.meta("outbox");
    await store.opDone(op, { salt: "s", now: T + 20 * M });
    const like = await it.line(RATING, { device: "phone", opinionAt: T + 20 * M, serverOpinionAt: T + 20 * M, editedAt: T + 20 * M, serverEditedAt: T + 20 * M, madeUnder: "kid", seq: 3 });
    await it.pull({ aliases: [{ from: "kid", to: "main", seq: 1 }], upto: 1 });
    assert.deepEqual((await it.rows()).map((row) => row.viewer), ["kid"], "it wasn't sent yet");
    // The answer has the line where the server put it
    await it.send(() => ({ status: "accepted", seq: 3, line: like }), { prev: 1, seq: 3 });
    const [row, ...more] = await it.rows();
    assert.deepEqual([more.length, row.viewer, row.rawId, row.unsent, await it.meta("cursor")], [0, "main", RATING, undefined, 3]);
  });
});

describe("answers of the server", () => {
  test("a refusal stays until something changed, a full account keeps it waiting", async () => {
    const it = await device(), { store } = it;
    await store.patchOpinion("kid", RATING, rated("like"));
    for (const status of ["full", "later"]) {
      await it.send(() => ({ status }));
      assert.equal((await store.waiting()).length, 1, status);
    }
    await it.send(() => ({ status: "rejected", reason: C.REJECT.VIEWER_DELETED }));
    assert.deepEqual([await store.waiting(), (await it.rows())[0].rejected], [[], C.REJECT.VIEWER_DELETED]);
    const kid = (state, seq) => ({ viewers: [{ viewer: "kid", state, stateAt: T, deletedAt: null, emptiedSeq: null, seq }], upto: seq });
    await it.pull(kid("deleted", 2));
    assert.deepEqual(await store.waiting(), []);
    await it.pull(kid("restored", 3));
    assert.equal((await store.waiting()).length, 1);
    // Written again before the refusal came
    const sent = (await store.waiting()).map((row) => ({ viewer: row.viewer, line: C.wireLine(row) }));
    it.at(T + 25 * M);
    await store.patchOpinion("kid", RATING, rated("dislike"));
    await store.settle(sent, [{ status: "rejected", reason: C.REJECT.BAD }], { sentAt: T, now: T, prev: 0, seq: 3, salt: "s" });
    assert.equal((await store.waiting()).length, 1);
  });

  test("a Delete all pressed while lines were on their way takes them too", async () => {
    const it = await device(), { store } = it;
    await store.patchOpinion("main", RATING, rated("like"));
    const sent = (await store.waiting()).map((row) => ({ viewer: row.viewer, line: C.wireLine(row) }));
    it.at(T + 20 * M + 1000);
    await store.deleteAll("main");
    it.at(T + 20 * M + 2000);
    await store.patchOpinion("main", C.rawOpinion("tt2"), rated("like", { titleId: "tt2" }));
    // (it took ten seconds to get there, so on the server it is later than the press)
    await store.settle(sent, [{ status: "accepted", seq: 1 }], { sentAt: T + 20 * M, now: T + 20 * M + 10000, prev: 0, seq: 1, salt: "s" });
    assert.deepEqual((await it.meta("outbox")).map(({ at, serverAt }) => ({ at, serverAt })), [
      { at: T + 20 * M + 1000, serverAt: undefined }, { at: undefined, serverAt: T + 20 * M + 10000 },
    ]);
    assert.deepEqual(await it.rows(), [], "what was rated meanwhile goes with it");
  });

  test("the time the server gives a Delete all counts, and all is pulled again", async () => {
    const it = await device(), { store } = it;
    await store.deleteAll("main");
    await store.setMeta("cursor", 9);
    it.at(T + 20 * M + 500);
    await store.patchOpinion("main", RATING, rated("like"));
    const [op] = await it.meta("outbox");
    await store.opDone(op, { salt: "other", deletedAt: T + 21 * M });
    assert.equal((await it.meta("outbox")).length, 1, "an answer with another salt changes nothing");
    await store.opDone(op, { salt: "s", now: T + 21 * M, deletedAt: T + 21 * M });
    assert.deepEqual([await it.rows(), await it.meta("outbox"), await it.meta("cursor"), (await it.meta("viewer:main")).deletedAt], [[], [], 0, T + 21 * M]);
  });

  test("markers, hiding, and an operation there was no room for", async () => {
    const it = await device(), { store } = it;
    const ops = [{ op: "mark", viewer: "main", marker: "cutover", device: "phone", at: T }, { op: "hideViewer", viewer: "kid" }, { op: "hideViewer", viewer: "guest" }];
    for (const op of [...ops, ops[1]]) await store.addOp(op);
    assert.equal((await it.meta("outbox")).length, 3);
    await store.opDone(ops[0], { salt: "s", now: T + 5, at: T + 5, first: true });
    await store.opDone(ops[1], { salt: "s", now: T + 5 });
    await store.opDone(ops[2], { salt: "s", now: T + 5, full: true });
    assert.deepEqual([await it.meta("marker:main:cutover:phone"), (await it.meta("viewer:kid")).state, await it.meta("viewer:guest"), await it.meta("outbox")], [T + 5, "hidden", undefined, []]);
  });
});

describe("another server", () => {
  test("every row gets its new id, and what the server has to know goes first", async () => {
    const it = await device(), { store } = it;
    await store.patchSession("main", RAW, played());
    await it.pull({
      lines: [{ id: "e".repeat(64), viewer: "main", deletedAt: T, serverDeletedAt: T, seq: 1 }],
      viewers: [{ viewer: "kid", state: "hidden", stateAt: T, deletedAt: T, emptiedSeq: 1, seq: 1 }],
      aliases: [{ from: "old", to: "main", seq: 1 }], markers: [{ viewer: "main", device: "", name: "import", at: T, seq: 1 }],
    });
    await store.addOp({ op: "restoreViewer", viewer: "kid" });
    await store.rehash("s"); // (a copy of the server)
    assert.deepEqual([(await it.rows()).length, (await store.waiting()).length], [2, 2], "all of it is sent again");
    const queue = [
      { op: "deleteAll", viewers: ["kid"], serverAt: T }, { op: "rekeyViewer", from: "old", to: "main" }, { op: "hideViewer", viewer: "kid" },
      { op: "mark", viewer: "main", marker: "import", serverAt: T }, { op: "restoreViewer", viewer: "kid" },
    ];
    assert.deepEqual(await it.meta("outbox"), queue);
    await store.rehash("new");
    const [row, ...more] = await it.rows();
    assert.deepEqual([more.length, row.id, row.rawId, row.unsent], [0, await idOf(RAW, "new"), RAW, ["session"]], "a tombstone that nobody here can name went");
    assert.deepEqual([await it.meta("outbox"), await it.meta("salt"), await it.meta("cursor"), (await it.meta("alias:old")).heard], [queue, "new", 0, false]);
    assert.equal((await store.lines("main"))[0].seconds, 600);
  });

  test("a write that was on its way meanwhile is there under its new id", async () => {
    const it = await device(), { store } = it;
    await store.patchSession("main", RAW, played());
    const writes = [
      store.patchSession("main", RAW, played({ seconds: 900 }), { again: true }), store.rehash("new"), store.patchOpinion("main", RATING, rated("like")),
      store.patchSession("main", C.rawSession("phone", T + 5, "tt1"), played({ start: T + 5 })), store.rehash("newer"), store.patchOpinion("main", RAW, rated("like")),
    ];
    it.session.bumpEpoch(); // (as a server change and a Cloud sync switch do)
    assert.deepEqual(await Promise.all(writes), ["saved", undefined, true, "saved", undefined, true]);
    const rows = await it.rows();
    assert.equal(rows.length, 3);
    for (const row of rows) assert.equal(row.id, await idOf(row.rawId, await store.meta("salt")));
    assert.deepEqual([(await store.get("main", RAW)).seconds, (await store.get("main", RAW)).opinion], [900, "like"]);
  });

  test("a reply of the server before changes nothing", async () => {
    const it = await device(), { store } = it;
    const snapshot = it.session.snapshot(), current = () => it.session.isCurrent(snapshot);
    await store.addOp({ op: "hideViewer", viewer: "kid" });
    await store.patchOpinion("main", RATING, rated("like"));
    const before = await dump(it.databases);
    it.session.bumpEpoch();
    assert.equal((await store.apply({ lines: [await it.line(C.rawOpinion("tt2"))], upto: 5, salt: "s", current })).refused, true);
    await store.opDone({ op: "hideViewer", viewer: "kid" }, { salt: "s", now: T }, current);
    const [row] = await store.waiting();
    await store.settle([{ viewer: "main", line: C.wireLine(row) }], [{ status: "accepted", seq: 1 }], { sentAt: T, now: T, prev: 0, seq: 1, salt: "s", current });
    assert.equal(await store.setMeta("skew", 5, current), false);
    assert.equal((await it.pull({ lines: [await it.line(RATING)], salt: "other" })).refused, true);
    assert.deepEqual(await dump(it.databases), before);
  });
});

describe("whose diary", () => {
  const names = async (it) => (await it.databases.databases()).map((one) => one.name).sort();
  const switchTo = (it, id) => { it.signIn(id); it.session.reset(); };
  const watched = async (options) => {
    const it = await device(options);
    it.session.onAccountSwitch("diary", () => it.store.reset());
    return it;
  };

  test("a write begun before an account switch lands nowhere", async () => {
    const it = await watched(), { store } = it;
    await store.patchSession("main", RAW, played());
    const [a] = await names(it);
    const late = [store.patchSession("main", RAW, played({ seconds: 900 }), { again: true }), store.patchOpinion("main", RATING, rated("like")), store.deleteAll("main")];
    switchTo(it, "b");
    assert.deepEqual(await Promise.all(late), ["refused", false, false]);
    assert.deepEqual(await store.lines("main"), []);
    assert.equal(await store.patchOpinion("main", RATING, rated("like")), true);
    assert.equal((await names(it)).includes(a), false, "the last account's is gone");
    assert.equal((await names(it)).length, 1);
    // … nor when the same account comes back at once
    const again = store.patchSession("main", RAW, played());
    switchTo(it, null);
    switchTo(it, "b");
    assert.equal(await again, "refused");
    assert.deepEqual(await store.lines("main"), []);
  });

  test("a new session key, and a cold start before Stremio's profile is there, open the same diary", async () => {
    const it = await watched(), { store } = it;
    it.local.set("dxbi.syncAccount", "a");
    await store.patchSession("main", RAW, played());
    it.signIn(null);
    const cold = createDiaryStore(it.host, {});
    assert.equal((await cold.lines("main")).length, 1);
    it.signIn("a");
    assert.equal(await cold.patchOpinion("main", RAW, rated("like")), true);
    assert.equal((await names(it)).length, 1);
  });

  test("the sweep takes what a killed app left behind, and never the marked account's", async () => {
    for (const listed of [true, false]) {
      const it = await watched();
      it.local.set("dxbi.syncAccount", "a");
      await it.store.patchSession("main", RAW, played());
      const [kept] = await names(it);
      for (const other of ["b", ""]) {
        it.local.delete("dxbi.syncAccount");
        it.signIn(other || null);
        await createDiaryStore(it.host, {}).open();
      }
      assert.equal((await names(it)).length, 3);
      it.local.set("dxbi.syncAccount", "a");
      if (listed) it.databases.databases = undefined; // (an old WebView)
      else it.local.delete("dxbi.diaryDbs");
      const next = createDiaryStore(it.host, {});
      await next.sweep();
      delete it.databases.databases;
      assert.deepEqual(await names(it), [kept]);
      assert.equal((await next.lines("main")).length, 1);
    }
  });

  test("without a database nothing is kept and nothing breaks", async () => {
    const it = await watched();
    it.without();
    const store = createDiaryStore(it.host, {});
    assert.equal(await store.open(), false);
    assert.equal(await store.patchSession("main", RAW, played()), "refused");
    assert.deepEqual([await store.lines("main"), await store.waiting(), await store.get("main", RAW), await store.meta("salt"), await store.deleteAll("main")], [[], [], null, null, false]);
    await store.sweep();
    store.reset();
  });

  test("a database that is taken away is made again", async () => {
    const it = await watched(), { store } = it;
    await store.patchSession("main", RAW, played());
    const [name] = await names(it);
    await new Promise((resolve, reject) => Object.assign(it.databases.deleteDatabase(name), { onsuccess: resolve, onerror: reject, onblocked: () => reject(new Error("it holds on to it")) }));
    assert.deepEqual([await store.lines("main"), await store.meta("cursor")], [[], null]);
    assert.equal(await store.patchSession("main", RAW, played(), { again: false }), "saved");
  });
});

test("a full account's first pull", async () => {
  const it = await device(), { store } = it;
  const lines = await Promise.all(Array.from({ length: 4000 }, (_, n) => it.line(C.rawOpinion(`tt${n}`), { titleId: `tt${n}`, seq: n + 1 })));
  const from = process.cpuUsage(); // (not the clock: that also counts what else the computer does)
  assert.deepEqual(await it.pull({ lines, upto: 4000 }), { changed: 4000, more: false });
  const { user, system } = process.cpuUsage(from), ms = Math.round((user + system) / 1000);
  assert.ok(ms < 8000, `${ms} ms`);
  assert.ok((await store.lines("main")).every((line) => line.rawId === C.rawOpinion(line.titleId)));
});
