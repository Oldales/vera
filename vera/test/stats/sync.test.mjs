// The diary between devices and the real Worker (tools/profile-sync/worker.js on SQLite): vera/stats/store.js, queue.js and
// sync.js as they are, with a /sync that takes the diary along as vera/sync/cloud-sync.js does. What the rows become is in
// store.test.mjs; here it is what is asked, when, and that nothing gets lost on the way.
//   VERA_DIARY_RUNS=300 VERA_DIARY_SEED=1 node --test vera/test/stats/sync.test.mjs     a long run of the random test
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { veraDiaryContract as C } from "../../stats/contract.js";
import { createDiaryQueue } from "../../stats/queue.js";
import { createDiaryStore } from "../../stats/store.js";
import { createDiarySync } from "../../stats/sync.js";
import { diaryWorker } from "../sync/diary-worker-env.mjs";
import { diaryHost } from "./diary-host.mjs";

const T = Date.UTC(2026, 11, 20, 20), S = 1000, M = 60 * S, DAY = 86400 * S;
const RUNS = Number(process.env.VERA_DIARY_RUNS || 12), FIRST = Number(process.env.VERA_DIARY_SEED || 1);
const played = (start, more = {}) => ({
  titleId: "tt1", type: "movie", name: "Film", day: "2026-12-20", start, end: start + 10 * M, seconds: 600, finished: false, adult: "clean", ...more,
});
const rated = (opinion, titleId = "tt1") => ({ opinion, titleId, type: "movie", name: "Film", adult: "clean" });

/** The server, a clock, and devices of one account. */
async function world(body, options = {}) {
  let clock = T;
  const it = await diaryWorker({ now: () => clock, ...options });
  it.start();
  const server = { it, get now() { return clock; }, pass: (ms) => { clock += ms; }, at: (t) => { clock = t; } };
  const devices = [];
  server.device = (name, { off = 0, account = "a", diary = true } = {}) => {
    const asked = [], dev = { name, asked, on: true, fail: null, waits: 0, timers: 0 };
    const io = diaryHost({
      device: name, account, now: () => clock + off,
      cloudSync: () => ({ on: () => dev.on && !!io.session.auth(), diaryWaits: () => { dev.waits++; } }),
      async fetch(url, init) {
        const { pathname: path } = new URL(url), sent = JSON.parse(init.body);
        asked.push(path === "/diary" ? sent.op : path);
        const fails = await dev.fail?.(path, sent);
        if (fails === "lost") throw new TypeError("Failed to fetch");
        if (fails?.status) return new Response(JSON.stringify({ error: "no" }), fails);
        const res = await it.post(path, sent, init.headers.Authorization.replace("Stremio key-", ""));
        if (fails === "answer lost") throw new TypeError("Failed to fetch");
        await dev.between?.(path, sent);
        return new Response(JSON.stringify(dev.change?.(path, sent, res.body) ?? res.body), { status: res.status });
      },
    });
    const parts = {};
    parts.opinions = { copyOnce() {} };
    parts.imports = { importTitles() {} };
    parts.recorder = { closeStale: async () => { dev.stale = (dev.stale || 0) + 1; }, deleted: async (...about) => { (dev.deleted ||= []).push(about); } };
    parts.store = createDiaryStore(io.host, parts);
    parts.queue = createDiaryQueue(io.host, parts);
    parts.sync = createDiarySync(io.host, parts);
    const { run } = parts.sync;
    parts.sync.run = (why) => { dev.run = run(why); return dev.run; };
    Object.assign(dev, io, parts, {
      // As cloud-sync.js does it
      async sync() {
        const snapshot = io.session.snapshot(), sent = await dev.sync1.along();
        let answer = null;
        try {
          if (!snapshot || !dev.on) return;
          const entries = [], request = { protocol: 2, partial: true, pack: 1, since: 0, entries, ...(sent && diary !== "never" ? { diary: sent } : {}) };
          const res = await io.host.workerTransport().post("/sync", { session: snapshot, body: JSON.stringify(request) });
          if (res.ok) answer = dev.oldServer ? undefined : (await res.json()).diary;
        } catch { /* (cloud-sync.js tries again later) */ } finally {
          if (sent) dev.heard = dev.sync1.heard(sent, answer);
        }
        await dev.idle();
        return sent;
      },
      sync1: parts.sync,
      // Until nothing it started goes on any more
      async idle() {
        await dev.heard;
        await dev.run;
      },
      // A sync, and only what that brings about
      async only() {
        const sent = await dev.sync1.along();
        const res = await io.host.workerTransport().post("/sync", { session: io.session.snapshot(), body: JSON.stringify({ protocol: 2, partial: true, pack: 1, since: 0, entries: [], diary: sent }) });
        await dev.sync1.heard(sent, (await res.json()).diary);
        await dev.run;
        return sent;
      },
      play: (start, more, viewer = "main") => parts.store.patchSession(viewer, C.rawSession(name, start, more?.titleId || "tt1"), played(start, more)),
      rate: (opinion, viewer = "main", titleId = "tt1") => parts.store.patchOpinion(viewer, C.rawOpinion(titleId), rated(opinion, titleId)),
      requests() { return asked.splice(0); },
    });
    devices.push(dev);
    return dev;
  };
  try { await body(server); } finally { it.stop(); }
}
const within = (body, options) => () => world(body, options);
const seen = async (dev, viewer = "main") => (await dev.store.lines(viewer)).filter((line) => !C.isTombstone(line))
  .map((line) => `${line.titleId} ${line.seconds} ${line.opinion ?? "-"}`).sort();

describe("what a sync takes along", () => {
  test("the first lines start the account's diary, later ones cost no request", within(async (server) => {
    const phone = server.device("phone"), tv = server.device("tv");
    await phone.play(T - 20 * M);
    await phone.queue.check();
    assert.ok(phone.queue.waits() && phone.waits > 0, "the next sync is told of it");
    const body = await phone.only();
    assert.deepEqual([body.salt, body.lines], ["", []], "without a salt no line has its id yet");
    assert.deepEqual(phone.requests(), ["/sync", "pull", "pull", "upload"]);
    assert.deepEqual([phone.queue.waits(), await seen(phone)], [null, ["tt1 600 -"]]);
    // From now on it goes along
    server.pass(10 * M);
    await phone.play(T - 20 * M, { end: T, seconds: 1200 });
    assert.equal((await phone.only()).lines.length, 1);
    assert.deepEqual(phone.requests(), ["/sync"]);
    assert.deepEqual([phone.queue.waits(), (await phone.store.waiting()).length], [null, 0]);
    // Another device hears of it with its own sync, and then has nothing to ask either
    await tv.only();
    assert.deepEqual([tv.requests(), await seen(tv)], [["/sync", "pull", "pull"], ["tt1 1200 -"]]);
    await tv.only();
    await phone.only();
    assert.deepEqual([tv.requests(), phone.requests()], [["/sync"], ["/sync"]]);
  }));

  test("nothing at all for an account without a diary", within(async (server) => {
    const phone = server.device("phone");
    await phone.only();
    await phone.play(T - 20 * M, { adult: "legacy" });
    await phone.queue.check();
    assert.deepEqual([phone.queue.waits(), phone.requests()], [null, ["/sync"]]);
    assert.equal((await server.it.rows("SELECT COUNT(*) AS n FROM diary_heads"))[0].n, 0);
  }));

  test("more than a few lines, or an operation, go by themselves", within(async (server) => {
    const phone = server.device("phone");
    await phone.only();
    for (let n = 0; n < C.NUMBERS.ALONG_LINES + 1; n++) await phone.play(T - (n + 2) * 20 * M, { titleId: `tt${n}` });
    await phone.sync();
    phone.requests();
    await phone.rate("like");
    await phone.sync1.mark("main", "import");
    assert.deepEqual((await phone.only()).lines, []);
    assert.deepEqual(phone.requests(), ["/sync", "mark", "pull", "upload"]);
  }));

  test("two syncs that fail with lines, and the lines go to /diary", within(async (server) => {
    const phone = server.device("phone");
    await phone.play(T - 60 * M);
    await phone.sync();
    await phone.play(T - 20 * M, { titleId: "tt2" });
    phone.fail = (path, sent) => (path === "/sync" && sent.diary?.lines.length ? { status: 413 } : null);
    for (let n = 0; n < 2; n++) {
      const sent = await phone.sync1.along();
      assert.equal(sent.lines.length, 1);
      await phone.sync1.heard(sent, null);
    }
    phone.requests();
    assert.deepEqual((await phone.only()).lines, []);
    assert.deepEqual(phone.requests(), ["/sync", "pull", "upload"]);
    // … and the next ones go along again
    await phone.play(T - 5 * M, { titleId: "tt3" });
    assert.equal((await phone.sync1.along()).lines.length, 1);
  }));

  test("a server without a diary is asked nothing, and gets all of it once it has one", within(async (server) => {
    const phone = server.device("phone");
    await phone.play(T - 20 * M);
    await phone.queue.check();
    phone.oldServer = true;
    for (let n = 0; n < 3; n++) await phone.sync();
    assert.deepEqual([phone.requests(), phone.queue.waits()], [["/sync", "/sync", "/sync"], null]);
    await phone.store.setMeta("salt", "s"); // (it had one before: a server that went back)
    assert.deepEqual((await phone.sync1.along()).lines, []);
    await phone.store.setMeta("salt", "");
    phone.oldServer = false;
    await phone.sync();
    assert.equal((await server.it.pull()).lines.length, 1);
  }));

  test("while a run is on its way, or a sync's lines are, the next sync has none", within(async (server) => {
    const phone = server.device("phone");
    await phone.play(T - 60 * M);
    await phone.sync();
    await phone.play(T - 20 * M, { titleId: "tt2" });
    const first = await phone.sync1.along(), second = await phone.sync1.along();
    assert.deepEqual([first.lines.length, second.lines.length], [1, 0]);
    // A run waits for the first one's answer
    phone.requests();
    const run = phone.sync1.run({ why: "page" });
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    assert.deepEqual(phone.requests(), []);
    await phone.sync1.heard(second, null);
    assert.deepEqual(phone.requests(), []);
    await phone.sync1.heard(first, null);
    assert.equal(await run, true);
    assert.deepEqual([phone.requests(), (await phone.store.waiting()).length], [["pull", "upload"], 0]);
  }));

  test("two runs at once are one", within(async (server) => {
    const phone = server.device("phone");
    await phone.play(T - 20 * M);
    assert.deepEqual(await Promise.all([phone.sync1.run({ why: "page" }), phone.sync1.run({ why: "page" })]), [true, true]);
    assert.deepEqual(phone.requests(), ["pull", "pull", "upload"]);
  }));

  test("more than go along with one: none do, and the run takes them all", within(async (server) => {
    const phone = server.device("phone");
    await phone.play(T - 60 * M);
    await phone.sync();
    for (let n = 0; n < 21; n++) await phone.play(T - (n + 9) * 20 * M, { titleId: `tt${n + 2}` });
    assert.deepEqual((await phone.only()).lines, []);
    assert.equal((await server.it.pull()).lines.length, 22);
  }));

  test("what comes up while it runs goes with it: an operation, and a pull after it", within(async (server) => {
    const phone = server.device("phone");
    await phone.play(T - 60 * M, {}, "kid");
    await phone.sync();
    phone.requests();
    let told = false;
    phone.between = async (path, sent) => {
      if (sent.op !== "pull" || told) return;
      told = true;
      await phone.store.merged("kid", "main");
    };
    await phone.sync1.run({ why: "page" });
    assert.deepEqual(phone.requests(), ["pull", "rekeyViewer", "pull"]);
    assert.deepEqual((await phone.store.waiting()).length, 0);
    // What was told before the run is waited for
    phone.sync1.viewersPurged(["guest"]);
    await phone.sync1.run({ why: "page" });
    assert.deepEqual(phone.requests(), ["hideViewer", "pull"]);
  }));

  test("Cloud sync that goes off while it runs ends it", within(async (server) => {
    const phone = server.device("phone");
    await phone.play(T - 20 * M);
    phone.between = async () => { phone.on = false; };
    assert.equal(await phone.sync1.run({ why: "page" }), false);
    assert.deepEqual(phone.requests(), ["pull"]);
  }));

  test("an answer that is damaged moves nothing on", within(async (server) => {
    const phone = server.device("phone"), tv = server.device("tv");
    await tv.play(T - 60 * M);
    await tv.sync();
    await phone.sync1.run({ why: "page" });
    await tv.play(T - 20 * M, { titleId: "tt2" });
    await tv.sync();
    const at = await phone.store.meta("cursor");
    phone.change = (path, sent, body) => (sent.op === "pull" ? { ...body, packs: body.packs.map(() => "no pack") } : null);
    assert.equal(await phone.sync1.run({ why: "page" }), false);
    assert.deepEqual([await phone.store.meta("cursor"), phone.queue.retryAt()], [at, server.now + M]);
    phone.change = null;
    await phone.sync1.run({ why: "page" });
    assert.deepEqual([await seen(phone), await phone.store.meta("skew")], [["tt1 600 -", "tt2 600 -"], 0]);
  }));

  test("what another device sends during a pull in parts comes with the same run", within(async (server) => {
    const phone = server.device("phone"), tv = server.device("tv");
    for (let n = 0; n < 60; n++) await tv.play(T - (n + 2) * 20 * M, { titleId: `tt${n}` });
    for (let n = 0; n < 5 && (await tv.store.waiting()).length; n++) await tv.sync();
    let pulls = 0;
    phone.between = async (path, sent) => {
      if (sent.op !== "pull" || ++pulls !== 2) return;
      await tv.play(T - 5 * M, { titleId: "late" });
      await tv.sync();
    };
    await phone.sync1.run({ why: "page" });
    assert.ok(pulls > 3 && (await seen(phone)).some((line) => line.startsWith("late")), `${pulls} pulls`);
  }, { small: true }));

  test("the lines of a sync count when Delete all is pressed before its answer", within(async (server) => {
    const phone = server.device("phone", { off: -90 * S }), tv = server.device("tv");
    await phone.rate("dislike", "main", "tt9");
    await phone.sync();
    server.pass(M);
    await phone.rate("like");
    const sent = await phone.sync1.along();
    server.pass(20 * S); // (a slow request: the rating gets a later time than the press)
    const { diary } = await server.it.along(sent);
    await phone.store.deleteAll("main");
    server.pass(S);
    await phone.sync1.heard(sent, diary);
    await phone.idle();
    await tv.sync();
    assert.deepEqual([await seen(phone), await seen(tv), (await server.it.pull()).lines.filter((l) => !C.isTombstone(l))], [[], [], []]);
    assert.deepEqual(tv.deleted.map(([viewers, until]) => [viewers, server.now - until < M]), [[["main"], true]]);
  }));
});

describe("a run", () => {
  test("what fails waits longer each time, and the page can ask anyway", within(async (server) => {
    const phone = server.device("phone");
    await phone.play(T - 20 * M);
    await phone.queue.check();
    phone.fail = (path) => (path === "/diary" ? { status: 503 } : null);
    await phone.sync();
    assert.deepEqual(phone.requests(), ["/sync", "pull"]);
    assert.equal(phone.queue.retryAt(), server.now + M);
    await phone.sync();
    assert.deepEqual([phone.requests(), phone.queue.waits().retryAt], [["/sync"], server.now + M]);
    server.pass(2 * M);
    await phone.sync();
    assert.equal(phone.queue.retryAt(), server.now + 5 * M);
    phone.fail = null;
    assert.equal(await phone.sync1.run({ why: "page" }), true);
    assert.deepEqual([phone.queue.retryAt(), phone.queue.waits(), (await phone.store.waiting()).length], [0, null, 0]);
    // The server says for how long
    phone.fail = (path) => (path === "/diary" ? { status: 429, headers: { "Retry-After": "30" } } : null);
    await phone.rate("like");
    await phone.sync1.run({ why: "page" });
    assert.equal(phone.queue.retryAt(), server.now + 30 * S);
  }));

  test("a pull in parts counts when all of it is in", within(async (server) => {
    const phone = server.device("phone"), tv = server.device("tv");
    for (let n = 0; n < 60; n++) await phone.play(T - (n + 2) * 20 * M, { titleId: `tt${n}` });
    for (let n = 0; n < 5 && (await phone.store.waiting()).length; n++) await phone.sync();
    let pulls = 0;
    tv.fail = (path, sent) => (sent.op === "pull" && ++pulls === 4 ? "lost" : null);
    await tv.sync();
    assert.ok(pulls >= 4, `${pulls} answers`);
    assert.deepEqual([await seen(tv), await tv.store.meta("cursor") ?? 0], [[], 0]);
    server.pass(20 * M);
    await tv.sync();
    assert.equal((await seen(tv)).length, 60);
  }, { small: true }));

  test("a page of an import goes up part by part, and a full account keeps the rest here", within(async (server) => {
    const phone = server.device("phone");
    await phone.play(T - 20 * M);
    await phone.sync();
    const [{ info }] = await server.it.rows("SELECT info FROM diary_heads");
    await server.it.db.prepare("UPDATE diary_heads SET info = ?").bind(JSON.stringify({ ...JSON.parse(info), count: C.NUMBERS.LINES })).run();
    for (let n = 0; n < 30; n++) await phone.play(T - (n + 9) * 20 * M, { titleId: `tt${n + 2}` });
    phone.requests();
    await phone.sync();
    assert.deepEqual([phone.requests(), phone.sync1.state().quotaFull, phone.queue.waits()], [["/sync", "pull", "upload"], true, null]);
    // It isn't asked all the time, but a delete goes in, and so does a line that was written again
    await phone.sync();
    assert.deepEqual(phone.requests(), ["/sync"]);
    // A Delete all makes room, so all of it goes again
    await phone.store.deleteAll("kid");
    await phone.sync1.run({ why: "page" });
    assert.deepEqual(phone.requests(), ["deleteAll", "pull", "upload"]);
    await phone.store.remove("main", [C.rawSession("phone", T - 20 * M, "tt1")]);
    assert.equal((await phone.sync1.along()).lines.length, 1);
    await phone.sync1.reset();
    server.pass(DAY + 1);
    assert.equal((await phone.queue.next(200)).sent.length, 31);
  }));

  test("an answer that can't be saved doesn't make it ask for ever", within(async (server) => {
    const phone = server.device("phone");
    await phone.play(T - 60 * M);
    await phone.sync();
    phone.requests();
    await phone.rate("like");
    Object.assign(phone.store, { settle: async () => {}, apply: async () => ({ changed: 0, more: false }) });
    assert.equal(await phone.sync1.run({ why: "page" }), false);
    assert.deepEqual(phone.requests(), ["pull", "upload", "pull"]);
    Object.assign(phone.store, { opDone: async () => {} });
    await phone.sync1.mark("main", "import");
    assert.equal(await phone.sync1.run({ why: "page" }), false);
    assert.deepEqual(phone.requests(), ["mark"]);
  }));

  test("Cloud sync off sends nothing, and on again everything", within(async (server) => {
    const phone = server.device("phone");
    phone.on = false;
    phone.session.bumpEpoch();
    phone.sync1.syncToggled(false);
    await phone.play(T - 20 * M);
    await phone.rate("like");
    assert.deepEqual([await phone.sync1.along(), await phone.sync1.run({ why: "page" }), phone.requests()], [null, false, []]);
    assert.equal(phone.sync1.state().on, false);
    phone.on = true;
    phone.sync1.syncToggled(true);
    await phone.sync();
    assert.deepEqual((await server.it.pull()).lines.length, 2);
  }));
});

describe("another server, another account", () => {
  test("a diary that was started anew gets all of it again", within(async (server) => {
    const phone = server.device("phone"), tv = server.device("tv");
    await phone.play(T - 60 * M);
    await phone.play(T - 60 * M, {}, "kid");
    await phone.play(T - 30 * M, { titleId: "tt2" });
    await phone.sync1.mark("main", "import");
    await phone.sync();
    await phone.store.remove("main", [C.rawSession("phone", T - 30 * M, "tt2")]);
    phone.sync1.viewersPurged(["kid"]);
    await phone.sync();
    await phone.sync();
    for (const table of ["diary_heads", "diary_parts"]) await server.it.db.prepare(`DELETE FROM ${table}`).run();
    await phone.sync();
    const now = await server.it.pull();
    assert.deepEqual(now.lines.map((l) => [l.viewer, C.isTombstone(l)]).sort(), [["kid", false], ["main", false], ["main", true]]);
    assert.deepEqual([now.viewers.map((v) => [v.viewer, v.state]), now.markers.map((m) => m.name)], [[["kid", "hidden"]], ["import"]]);
    await tv.sync();
    assert.deepEqual([await seen(tv), await tv.sync1.marker("main", "import") > 0], [["tt1 600 -"], true]);
  }));

  test("a copy of the server has the same salt, and is told everything too", within(async (server) => {
    const phone = server.device("phone");
    await phone.play(T - 60 * M);
    await phone.sync();
    const salt = await phone.store.meta("salt");
    await server.it.db.prepare("DELETE FROM diary_parts").run();
    await server.it.db.prepare("UPDATE diary_heads SET seq = 0, recent = '[]', info = ?").bind(JSON.stringify({ viewers: [], aliases: [], markers: [], count: 0, jobs: [] })).run();
    phone.session.bumpEpoch();
    phone.sync1.endpointChanged();
    await phone.sync();
    assert.deepEqual([(await server.it.pull()).lines.length, await phone.store.meta("salt")], [1, salt]);
  }));

  test("no answer from the last account or server is held against the next one", within(async (server) => {
    const phone = server.device("phone");
    await phone.play(T - 60 * M);
    const sent = await phone.sync1.along();
    phone.session.bumpEpoch();
    phone.sync1.endpointChanged();
    await phone.sync1.heard(sent, undefined); // (that server had no diary)
    phone.requests();
    await phone.sync();
    assert.equal((await server.it.pull()).lines.length, 1);
    // A request that fails after the switch
    phone.fail = async (path) => {
      if (path !== "/diary") return null;
      phone.session.bumpEpoch();
      return "lost";
    };
    await phone.sync1.run({ why: "page" });
    assert.equal(phone.queue.retryAt(), 0);
  }));

  test("the start of an account is one start", within(async (server) => {
    const phone = server.device("phone");
    let sweeps = 0;
    const { sweep } = phone.store;
    phone.store.sweep = () => { sweeps++; return sweep(); };
    for (let n = 0; n < 3; n++) phone.sync1.accountReady();
    await phone.sync();
    assert.deepEqual([sweeps, phone.stale], [1, 1]);
    phone.sync1.reset();
    phone.sync1.accountReady();
    await phone.sync();
    assert.deepEqual([sweeps, phone.stale], [2, 2]);
    // A guest: what waits from an earlier start too, but no sweep (it could take an account's diary)
    phone.signIn(null);
    phone.sync1.reset();
    phone.requests();
    for (let n = 0; n < 3; n++) phone.sync1.accountReady();
    await phone.sync();
    assert.deepEqual([sweeps, phone.stale, phone.requests()], [2, 3, []]);
  }));

  test("an answer for the last account or server is never used", within(async (server) => {
    const phone = server.device("phone");
    await phone.play(T - 60 * M);
    await phone.sync();
    await phone.play(T - 20 * M, { titleId: "tt2" });
    const sent = await phone.sync1.along(), { diary } = await server.it.along(sent);
    phone.session.bumpEpoch();
    phone.sync1.endpointChanged();
    phone.requests();
    await phone.sync1.heard(sent, diary);
    await phone.store.meta("cursor");
    assert.deepEqual([phone.requests(), await phone.store.meta("cursor"), (await phone.store.waiting()).length], [[], 0, 2]);
    // Signed out in the middle of a run: what was told for the last account isn't done to the next one
    phone.between = async (path) => {
      if (path !== "/diary") return;
      phone.between = null;
      phone.sync1.viewersPurged(["kid"]);
      phone.signIn("b");
      phone.session.reset();
      for (const part of [phone.queue, phone.sync1, phone.store]) (part.clear || part.reset)();
    };
    phone.fail = () => (phone.between ? null : "lost");
    assert.equal(await phone.sync1.run({ why: "page" }), false);
    phone.fail = null;
    await phone.sync();
    assert.deepEqual([await phone.store.waiting(), await phone.store.meta("outbox")], [[], null]);
    assert.equal((await server.it.rows("SELECT COUNT(*) AS n FROM diary_heads WHERE account = 'b'"))[0].n, 0);
  }));
});

describe("viewers", () => {
  const state = async (server) => Object.fromEntries((await server.it.pull()).viewers.map((v) => [v.viewer, v.state]));

  test("a deleted viewer is hidden once, and restored when it is back", within(async (server) => {
    const phone = server.device("phone"), tv = server.device("tv");
    await phone.play(T - 60 * M, {}, "kid");
    await phone.sync();
    for (let n = 0; n < 3; n++) { phone.sync1.viewersPurged(["kid"]); await phone.sync(); } // (as purgeDeleted: at every sync)
    assert.deepEqual([await state(server), phone.requests().filter((op) => op === "hideViewer").length], [{ kid: "hidden" }, 1]);
    // The other device never deleted it, and says who is there with its next merge
    await tv.sync();
    tv.sync1.viewersSeen(["main", "kid"]);
    await tv.sync();
    assert.deepEqual(await state(server), { kid: "restored" });
    // Deleted, back, and deleted again before anything goes
    phone.requests();
    await phone.sync();
    phone.sync1.viewersPurged(["kid"]);
    phone.sync1.viewersSeen(["main", "kid"]);
    phone.sync1.viewersPurged(["kid", "not a viewer's id"]);
    await phone.sync();
    assert.deepEqual([await state(server), phone.requests().filter((op) => op.endsWith("Viewer"))], [{ kid: "hidden" }, ["hideViewer"]]);
  }));

  test("hidden by one device, and in the list another one merged before it could know: restored", within(async (server) => {
    const phone = server.device("phone"), tv = server.device("tv");
    await phone.play(T - 60 * M, {}, "kid");
    await phone.sync();
    phone.sync1.viewersPurged(["kid"]);
    await phone.sync();
    // (as cloud-sync.js: the list is merged first, and the answer's diary is heard after it)
    tv.sync1.viewersSeen(["main", "kid"]);
    await tv.sync();
    assert.deepEqual(await state(server), { kid: "restored" });
    // Not by a list from before: hidden again later on, it stays hidden
    server.pass(M);
    await phone.sync();
    phone.sync1.viewersPurged(["kid"]);
    await phone.sync();
    await tv.sync();
    assert.deepEqual(await state(server), { kid: "hidden" });
  }));

  test("two that are merged on one device are one on the other", within(async (server) => {
    const phone = server.device("phone"), tv = server.device("tv");
    await phone.play(T - 60 * M, {}, "kid");
    await tv.play(T - 90 * M, { titleId: "tt2" });
    await phone.sync();
    await tv.sync();
    phone.sync1.viewersMerged({ kid: "main" });
    await phone.sync();
    await tv.sync();
    await phone.sync();
    for (const dev of [phone, tv]) assert.deepEqual(await seen(dev), ["tt1 600 -", "tt2 600 -"], dev.name);
  }));

  test("a marker is there at once, and needs every id that was merged in", within(async (server) => {
    const phone = server.device("phone"), tv = server.device("tv");
    assert.equal(await phone.sync1.marker("main", "import"), 0);
    assert.deepEqual(await phone.sync1.mark("main", "import"), { at: T, first: true });
    assert.deepEqual(await phone.sync1.mark("main", "import"), { at: T, first: false });
    assert.equal(await phone.sync1.marker("main", "import"), T);
    await phone.sync1.mark("main", "cutover", "phone");
    assert.deepEqual([await phone.sync1.marker("main", "cutover", "phone"), await phone.sync1.marker("main", "cutover", "tv")], [T, 0]);
    await phone.sync();
    await tv.sync();
    assert.equal(await tv.sync1.marker("main", "import"), T);
    tv.sync1.viewersMerged({ kid: "main" });
    await tv.sync();
    assert.equal(await tv.sync1.marker("main", "import"), 0);
    await tv.sync1.mark("kid", "import");
    assert.equal(await tv.sync1.marker("main", "import"), T);
  }));
});

// Two devices that write, press, merge and lose requests in any order, and sync until nothing waits: both show the same, and
// that is what the server has
test("whatever gets lost on the way, both devices end with the same", async () => {
  for (let run = FIRST; run < FIRST + RUNS; run++) {
    let seed = run * 2654435761 >>> 0;
    const random = () => { seed = (Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x9e3779b9) >>> 0; return seed / 2 ** 32; };
    const pick = (list) => list[Math.floor(random() * list.length)], steps = [];
    await world(async (server) => {
      const devices = [server.device("phone", { off: 40 * S }), server.device("tv", { off: -70 * S })];
      let losing = true, merged = false;
      for (const dev of devices) dev.fail = () => (losing && random() < 0.2 ? pick(["lost", "answer lost", { status: 503 }]) : null);
      const viewers = () => (merged ? ["main"] : ["main", "kid"]);
      for (let n = 0; n < 14; n++) {
        server.pass(Math.floor(random() * 3 * M) + 30 * S);
        const dev = pick(devices), viewer = pick(viewers()), film = pick(["tt1", "tt2", "tt3"]);
        const what = pick(["play", "play", "rate", "rate", "sync", "sync", "sync", "both", "delete", "wipe", "merge", "hide", "server"]);
        steps.push(`${dev.name} ${what} ${viewer} ${film}`);
        if (what === "play") await dev.play(server.now - 20 * M, { titleId: film }, viewer);
        else if (what === "rate") await dev.rate(pick(["like", "dislike", ""]), viewer, film);
        else if (what === "sync") await dev.sync();
        else if (what === "both") await Promise.all(devices.map((one) => one.sync()));
        else if (what === "delete") {
          const [line] = await dev.store.lines(viewer);
          if (line?.rawId && !C.isTombstone(line)) await dev.store.remove(viewer, [line.rawId]);
        } else if (what === "wipe" && random() < 0.5) await dev.store.deleteAll(viewer);
        else if (what === "merge" && !merged) { merged = true; for (const one of devices) one.sync1.viewersMerged({ kid: "main" }); }
        else if (what === "hide" && !merged) dev.sync1[pick(["viewersPurged", "viewersSeen"])](["kid"]);
        else if (what === "server" && random() < 0.3) for (const table of ["diary_heads", "diary_parts"]) await server.it.db.prepare(`DELETE FROM ${table}`).run();
      }
      losing = false;
      for (let n = 0; n < 6; n++) for (const dev of devices) { server.pass(16 * M); await dev.sync(); }
      const why = `run ${run}: ${steps.join(", ")}`;
      for (const viewer of viewers()) assert.deepEqual(await seen(devices[0], viewer), await seen(devices[1], viewer), why);
      for (const dev of devices) assert.deepEqual([(await dev.store.waiting()).length, dev.queue.waits(), dev.logged], [0, null, dev.logged.filter((l) => /no answer|damaged/.test(l))], why);
      const has = (await server.it.pull()).lines.filter((line) => !C.isTombstone(line));
      for (const viewer of viewers()) {
        assert.deepEqual(has.filter((l) => l.viewer === viewer).map((l) => `${l.titleId} ${l.seconds} ${l.opinion ?? "-"}`).sort(), await seen(devices[0], viewer), why);
      }
    }, { small: run % 2 === 0 });
  }
});
