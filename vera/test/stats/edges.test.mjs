// What a device does when two things meet: a merge and what still plays, a pull and a class that still waits, a server that
// was told another merge, an answer that comes too late. Each of these once lost a line, or left an 18+ one on the server.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { veraAdultStored, veraAdultTitleClass } from "../../core/adult-safety.js";
import { veraStreamAdultMarked } from "../../picker/normalize.js";
import { veraDiaryContract as C } from "../../stats/contract.js";
import { createStatsMetaFetch } from "../../stats/meta-fetch.js";
import { createDiaryQueue } from "../../stats/queue.js";
import { createDiaryRecorder } from "../../stats/recorder.js";
import { createDiaryStore } from "../../stats/store.js";
import { createDiarySync } from "../../stats/sync.js";
import { diaryWorker } from "../sync/diary-worker-env.mjs";
import { diaryHost, dump } from "./diary-host.mjs";

const T = Date.UTC(2026, 11, 20, 20), S = 1000, M = 60 * S;
const RAW = C.rawSession("phone", T, "tt1");
const played = (more = {}) => ({
  titleId: "tt1", type: "movie", name: "Film", day: "2026-12-20", start: T, end: T + 10 * M, seconds: 600, finished: false, adult: "clean", ...more,
});

/** A device with a salt. title: what its lookups say of tt1. */
async function device({ title = null, ...more } = {}) {
  const dev = { clock: T, lookups: 0 };
  const io = diaryHost({
    now: () => dev.clock, adultTitleClass: veraAdultTitleClass, adultStored: veraAdultStored,
    streamAdultMarked: (stream, meta, videoId) => veraStreamAdultMarked(stream, meta, { videoId }), ...more,
  });
  const parts = { queue: { add() {} } };
  parts.store = createDiaryStore(io.host, parts);
  parts.metaFetch = { facts: createStatsMetaFetch(io.host, parts).facts, budget: () => 20, async meta() { dev.lookups++; return title; } };
  parts.recorder = createDiaryRecorder(io.host, parts);
  await parts.store.setMeta("salt", "s");
  return Object.assign(dev, io, parts, {
    parts, id: await C.opaqueId("s", RAW),
    async rows() { return (await dump(io.databases)).lines; },
    async quiet() { for (let i = 0; i < 10; i++) { await dev.recorder.idle(); await new Promise((r) => setImmediate(r)); } },
  });
}
/** kid was merged into main, and the server's line of [id] is main's now. */
const merges = (dev, seq, more = {}) => dev.store.apply({
  salt: "s", upto: seq, aliases: [{ from: "kid", to: "main", seq }],
  lines: [{
    id: dev.id, viewer: "main", madeUnder: "kid", ...played(), editedAt: T + 10 * M, serverEditedAt: T + 10 * M,
    serverStart: T, serverEnd: T + 10 * M, device: "phone", source: "vera", seq, ...more,
  }],
});

describe("a viewer who was merged into another one", () => {
  test("a line of theirs that turns out to be 18+ leaves the server too", async () => {
    const dev = await device({ title: { id: "tt1", type: "movie", name: "Film", genres: ["Adult"], adult: true } });
    await dev.store.patchSession("kid", RAW, played({ adult: "legacy", streamStubs: [{ text: "Film" }] }));
    await merges(dev, 1, { device: "tv" });
    await dev.recorder.closeStale();
    await dev.quiet();
    assert.equal(dev.lookups, 1);
    const main = (await dev.rows()).find((row) => row.viewer === "main" && row.id === dev.id);
    assert.ok(main.deletedAt, "the server's line is deleted");
    assert.deepEqual((await dev.store.waiting()).map((row) => row.id), [dev.id], "and that waits to be sent");
  });

  for (const streamMarked of [false, true]) test(`what plays goes on in the same line (${streamMarked ? "18+ after all" : "clean"})`, async () => {
    const dev = await device();
    dev.recorder.diaryStart({ playbackId: "p1", metaId: "tt1", type: "movie", name: "Film", videoId: "tt1", viewer: "kid", veraAdult: false, streamMarked: false });
    dev.clock += 10 * M;
    dev.recorder.diaryProgress({ playbackId: "p1", timeMs: 10 * M, durationMs: 100 * M, playedMs: 10 * M });
    dev.recorder.flush();
    await dev.quiet();
    const [waiting] = await dev.store.waiting();
    await dev.store.settle([{ viewer: "kid", line: C.wireLine(waiting) }], [{ status: "accepted", seq: 1 }], { sentAt: dev.clock, now: dev.clock, prev: 0, seq: 1, salt: "s" });
    await merges(dev, 2);
    dev.clock += 5 * M;
    dev.recorder.diaryClose({ playbackId: "p1", timeMs: 15 * M, durationMs: 100 * M, playedMs: 15 * M, finished: false, streamMarked });
    await dev.quiet();
    const live = (await dev.store.lines("main")).filter((row) => !C.isTombstone(row));
    assert.deepEqual(live.map((row) => [row.seconds, row.adult]), [[900, streamMarked ? "adult" : "clean"]]);
    const sent = (await dev.store.waiting()).map((row) => C.wireLine(row));
    assert.deepEqual(sent.map((line) => [line.id, !!line.deletedAt]), [[dev.id, streamMarked]]);
  });
});

test("a class that still waits is looked up, also when a pull took what was unsent", async () => {
  const dev = await device(), raw = C.rawOpinion("tt1"), id = await C.opaqueId("s", raw);
  await dev.store.patchOpinion("main", raw, { opinion: "like", titleId: "tt1", type: "movie", name: "Film", adult: "legacy" });
  const at = T + 30 * M;
  await dev.store.apply({
    salt: "s", upto: 1,
    lines: [{
      id, viewer: "main", titleId: "tt1", type: "movie", name: "Film", day: "", start: 0, end: 0, seconds: 0, finished: false, editedAt: at, serverEditedAt: at,
      opinion: "dislike", opinionAt: at, serverOpinionAt: at, serverStart: 0, serverEnd: 0, device: "tv", source: "opinion", adult: "clean", seq: 1,
    }],
  });
  assert.deepEqual((await dev.store.pending()).map((row) => [row.id, row.unsent]), [[id, undefined]]);
});

test("closed, and only its save failed: the next start saves it, however soon", async () => {
  const dev = await device(), save = dev.store.patchSession;
  dev.store.patchSession = async () => "refused";
  dev.recorder.diaryStart({ playbackId: "p1", metaId: "tt1", type: "movie", name: "Film", videoId: "tt1", viewer: "main", veraAdult: false, streamMarked: false });
  dev.clock += 20 * M;
  dev.recorder.diaryClose({ playbackId: "p1", timeMs: 20 * M, durationMs: 100 * M, playedMs: 20 * M });
  await dev.quiet();
  dev.store.patchSession = save;
  dev.clock += 30 * S;
  const next = createDiaryRecorder(dev.host, dev.parts);
  await next.closeStale();
  await next.idle();
  assert.deepEqual([(await dev.store.lines("main")).map((row) => row.seconds), await dev.store.sessions()], [[1200], []]);
});

test("a Delete all takes the server's time only from lines the server took", async () => {
  const dev = await device();
  await dev.store.patchSession("main", RAW, played());
  const [row] = await dev.store.waiting(), sentAt = T + 11 * M;
  dev.clock = sentAt + S;
  await dev.store.deleteAll("main");
  dev.clock = sentAt + 2 * S;
  await dev.store.patchOpinion("main", C.rawOpinion("tt2"), { opinion: "like", titleId: "tt2", type: "movie", name: "Other", adult: "clean" });
  await dev.store.settle([{ viewer: "main", line: C.wireLine(row) }], [{ status: "later" }], { sentAt, now: sentAt + 60 * M, prev: 0, seq: 1, salt: "s" });
  assert.equal((await dev.store.meta("outbox")).length, 1);
  assert.deepEqual((await dev.store.lines("main")).filter((one) => !C.isTombstone(one)).map((one) => one.titleId), ["tt2"], "rated after it");
});

/** A device and its servers: use(worker) changes to another one. */
async function synced(body, count = 1) {
  const dev = { clock: T, waits: 0 }, workers = [];
  for (let i = 0; i < count; i++) { const it = await diaryWorker({ now: () => dev.clock }); it.start(); workers.push(it); }
  let active = workers[0];
  const io = diaryHost({
    now: () => dev.clock, cloudSync: () => ({ on: () => true, diaryWaits() { dev.waits++; } }),
    async fetch(url, init) {
      await dev.before?.();
      const res = await active.post(new URL(url).pathname, JSON.parse(init.body), "a");
      return new Response(JSON.stringify(res.body), { status: res.status });
    },
  });
  const parts = { recorder: { closeStale: async () => {} } };
  parts.store = createDiaryStore(io.host, parts);
  parts.queue = createDiaryQueue(io.host, parts);
  parts.sync = createDiarySync(io.host, parts);
  Object.assign(dev, io, parts, {
    use(worker) { active = worker; io.session.bumpEpoch(); parts.sync.endpointChanged(); },
    run: () => parts.sync.run({ why: "page" }),
  });
  try { await body(dev, workers); } finally { for (const it of workers) it.stop(); }
}

test("another server that knows the merge the other way round: the line stays here, under the id it has there", () => synced(async (dev, [, second]) => {
  await dev.store.patchSession("kid", RAW, played());
  await dev.store.merged("kid", "main");
  dev.clock = T + 20 * M;
  await dev.run();
  await second.post("/diary", { v: 1, op: "rekeyViewer", sentAt: dev.clock, from: "main", to: "kid" }, "a");
  dev.use(second);
  await dev.run();
  const there = (await second.pull()).lines;
  assert.deepEqual(there.map((line) => line.viewer), ["kid"]);
  const { lines } = await dump(dev.databases);
  assert.deepEqual(lines.map((row) => [row.viewer, row.id, row.madeUnder, row.unsent]), [["kid", there[0].id, undefined, undefined]]);
}, 2));

test("an answer with another server's salt, after the change to yet another one: nothing gets new ids", () => synced(async (dev) => {
  await dev.store.setMeta("salt", "mine");
  await dev.store.patchSession("main", RAW, played());
  const { rehash } = dev.store;
  dev.store.rehash = (salt, current) => {
    const done = rehash(salt, current);
    dev.session.bumpEpoch(); // (while it makes the ids)
    return done;
  };
  await dev.run();
  assert.equal(await dev.store.meta("salt"), "mine");
}));

test("a server that was emptied has room again", () => synced(async (dev) => {
  await dev.store.patchSession("main", RAW, played());
  dev.clock = T + 20 * M;
  const sent = await dev.queue.next(20);
  await dev.queue.settle(sent.sent, [{ status: "full" }], { sentAt: dev.clock, now: dev.clock, prev: 0, seq: 0, salt: "", current: () => true });
  assert.equal(dev.queue.quotaFull(), true);
  await dev.run(); // (its first answer: a salt that isn't the one here)
  assert.equal(dev.queue.quotaFull(), false);
}));
