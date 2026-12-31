// The store loads only the rows that a change can touch. Here it does random things next to the same rules with every row
// loaded (vera/stats/rows.js by itself), against a server that another device uses too: after each step both have the same.
//   VERA_DIARY_RUNS=2000 VERA_DIARY_SEED=1 node --test vera/test/stats/store-same.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { veraDiaryContract as C } from "../../stats/contract.js";
import { createDiaryRows } from "../../stats/rows.js";
import { createDiaryStore } from "../../stats/store.js";
import { createDiaryFake } from "./diary-worker-fake.mjs";
import { diaryHost, dump } from "./diary-host.mjs";

const RUNS = Number(process.env.VERA_DIARY_RUNS || 60), SEED = Number(process.env.VERA_DIARY_SEED || 7);
const T = Date.UTC(2026, 11, 20, 20);
const VIEWERS = ["main", "kid", "guest"], TITLES = ["tt1", "tt2", "tt3"];
const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// A device whose rules have every row, in memory
class Whole {
  constructor(device, now) { Object.assign(this, { device, now, rows: new Map(), meta: new Map() }); }
  do(fn) {
    const c = createDiaryRows({ rows: [...this.rows.values()], meta: new Map([...this.meta].sort(([a], [b]) => (a < b ? -1 : 1))), device: this.device, now: this.now, log: (...a) => { throw new Error(a.join(" ")); } });
    const out = fn(c);
    for (const [key, row] of c.changedRows) if (row) this.rows.set(key, row); else this.rows.delete(key);
    for (const [key, value] of c.changedMeta) if (value === null) this.meta.delete(key); else this.meta.set(key, value);
    return out;
  }
  set(key, value) { this.do((c) => c.set(key, value)); }
  waiting() { return this.do((c) => [...this.rows.values()].filter((row) => c.waits(row))); }
}

async function run(seed) {
  const rnd = random(seed), int = (n) => Math.floor(rnd() * n), one = (list) => list[int(list.length)];
  let clock = T;
  const now = () => clock;
  let server = createDiaryFake({ now, pullBytes: 0, salt: `s${seed}`, tidy: () => one(["close", "catch up", "", ""]) });
  const it = diaryHost({ now });
  const store = createDiaryStore(it.host, {});
  const [mine, other] = [new Whole("phone", now), new Whole("tv", now)];
  const log = [];
  const saltOf = (d) => d.meta.get("salt") || "";
  const rawIds = async (d, lines) => {
    const known = new Map();
    for (const line of lines) {
      for (const raw of C.rawIdCandidates(line)) if (await C.opaqueId(saltOf(d), raw) === line.id) known.set(line.id, raw);
    }
    return (line) => known.get(line.id) ?? null;
  };
  const rehash = async (d, salt) => {
    const ids = new Map();
    for (const { rawId } of d.rows.values()) if (rawId) ids.set(rawId, await C.opaqueId(salt, rawId));
    d.do((c) => c.rehash(salt, (raw) => ids.get(raw)));
    if (d === mine) await store.rehash(salt);
  };
  const same = async (what) => {
    log.push(what);
    const there = await dump(it.databases);
    const sorted = (rows) => [...rows].map((row) => JSON.stringify(Object.entries(row).sort())).sort();
    const about = (meta) => sorted([...meta].map(([key, value]) => ({ key, value })).filter(({ value }) => value !== null));
    assert.deepEqual(sorted(there?.lines || []), sorted(mine.rows.values()), log.join("\n"));
    assert.deepEqual(about(there?.meta || new Map()), about(mine.meta), log.join("\n"));
    assert.deepEqual(it.logged, [], log.join("\n"));
  };
  // What a device does that this one never heard of, and what a month does
  const elsewhere = async () => {
    const [viewer, to, id] = [one(VIEWERS), one(VIEWERS), await C.opaqueId(server.request({ v: 1, op: "pull", sentAt: clock, plain: true }).body.salt, C.rawOpinion(one(TITLES)))];
    const body = one([
      { op: "deleteAll", viewers: [viewer], at: clock }, { op: "hideViewer", viewer }, { op: "restoreViewer", viewer }, { op: "rekeyViewer", from: viewer, to },
      { op: "upload", lines: [{ id, viewer, deletedAt: clock }] }, { op: "mark", viewer, marker: "import", at: clock },
    ]);
    log.push(`elsewhere ${JSON.stringify(body)}`);
    server.request({ v: 1, sentAt: clock, ...body });
    if (rnd() < 0.4) { clock += 31 * 86400000; log.push("31 days"); server.request({ v: 1, op: "pull", sentAt: clock }); }
  };
  const sync = async (d) => {
    const ask = (body) => { const sentAt = clock; const answer = server.request({ v: 1, sentAt, ...body }).body; clock += int(500); return { ...answer, sentAt }; };
    const skew = async (value) => { d.set("skew", value); if (d === mine) await store.setMeta("skew", value); };
    while (d.meta.get("outbox")?.length) {
      const [op] = d.meta.get("outbox"), answer = ask(op);
      if (answer.salt !== saltOf(d)) { await rehash(d, answer.salt); continue; }
      await skew(answer.now - answer.sentAt);
      d.do((c) => c.opDone(op, answer));
      if (d === mine) await store.opDone(op, answer);
    }
    for (let more = true; more;) {
      const cursor = d.meta.get("cursor") || 0, answers = [ask({ op: "pull", cursor, plain: true })];
      if (answers[0].salt !== saltOf(d)) { await rehash(d, answers[0].salt); return sync(d); }
      while (answers.at(-1).part !== undefined) {
        if (rnd() < 0.02) await elsewhere();
        answers.push(ask({ op: "pull", cursor, upto: answers[0].upto, part: answers.at(-1).part, plain: true }));
      }
      const [{ upto, viewers, aliases, markers, salt }] = answers;
      const lines = C.newestCopies(answers.flatMap((answer) => answer.packs.flat()), { cursor, upto });
      const page = { lines, viewers, aliases, markers, upto, more: answers.at(-1).seq > upto };
      const rawIdOf = await rawIds(d, lines);
      const here = d.do((c) => c.apply(page, rawIdOf));
      if (d === mine) assert.equal((await store.apply({ ...page, salt })).more, here.more);
      more = here.more;
    }
    const waiting = d.waiting();
    if (d === mine) assert.deepEqual((await store.waiting()).map((row) => row.id).sort(), waiting.map((row) => row.id).sort());
    const sent = waiting.map((row) => ({ viewer: row.viewer, line: C.wireLine(row) }));
    if (!sent.length) return undefined;
    const answer = ask({ op: "upload", lines: sent.map(({ line }) => line) });
    if (d === mine && rnd() < 0.3) { log.push("(written meanwhile)"); await act(mine); }
    if (rnd() < 0.2) return undefined; // (the answer got lost)
    const times = { sentAt: answer.sentAt, now: answer.now, prev: answer.prev, seq: answer.seq };
    const rawIdOf = await rawIds(d, answer.results.map((r) => r.line).filter(Boolean));
    d.do((c) => c.settle(sent, answer.results, times, rawIdOf));
    if (d === mine) await store.settle(sent, answer.results, { ...times, salt: answer.salt });
    return undefined;
  };
  const act = async (d) => {
    clock += 1 + int(60000);
    const viewer = one(VIEWERS.filter((v) => !d.meta.has(`alias:${v}`))), title = one(TITLES), name = `Film ${title}`;
    const both = async (fn, call) => { const out = d.do(fn); if (d === mine) assert.deepEqual(await call(), out, log.join("\n")); };
    const [film, seen, rating] = [d.device, "phone"].map((by) => C.rawSession(by, T - 7200000, title)).concat(C.rawOpinion(title));
    const idOf = (raw) => C.opaqueId(saltOf(d), raw);
    const raw = one([seen, rating, C.rawImport(title)]), id = await idOf(raw);
    const what = int(11);
    if (what < 3) {
      const fields = {
        titleId: title, type: "movie", name, day: "2026-12-20", start: T - 7200000, end: T, seconds: 1 + int(5000), finished: rnd() < 0.5,
        adult: rnd() < 0.8 ? "clean" : "legacy", ...(rnd() < 0.2 ? { streamStubs: [{ text: `file ${int(14)}` }] } : {}),
      };
      const film1 = await idOf(film), again = [...d.rows.values()].some((row) => row.id === film1);
      log.push(`${d.device} ${viewer} session ${title}`);
      await both((c) => c.patchSession(viewer, film1, film, fields, { again }), () => store.patchSession(viewer, film, fields, { again }));
    } else if (what < 6) {
      const fields = { opinion: one(["like", "dislike", ""]), titleId: title, type: "movie", name, adult: rnd() < 0.8 ? "clean" : "legacy" };
      log.push(`${d.device} ${viewer} ${fields.opinion || "clear"} ${raw}`);
      await both((c) => c.patchOpinion(viewer, id, raw, fields), () => store.patchOpinion(viewer, raw, fields));
    } else if (what === 6) {
      const covered = await idOf(C.rawImport(title));
      log.push(`${d.device} ${viewer} remove ${raw}`);
      await both((c) => c.remove(viewer, [{ id, rawId: raw }, { id: covered, rawId: C.rawImport(title) }]), () => store.remove(viewer, [raw, C.rawImport(title)]));
    } else if (what === 7) {
      const adult = one(["clean", "adult", "legacy"]), again = { id: await idOf(C.rawAgain(raw)), rawId: C.rawAgain(raw) };
      log.push(`${d.device} ${viewer} ${raw} is ${adult}`);
      await both((c) => c.reclassify(viewer, id, adult, again), () => store.reclassify(viewer, raw, adult));
    } else if (what === 8) {
      log.push(`${d.device} Delete all ${viewer}`);
      await both((c) => c.deleteAll(viewer), () => store.deleteAll(viewer));
    } else if (what === 9) {
      const op = { op: one(["hideViewer", "restoreViewer"]), viewer };
      log.push(`${d.device} ${op.op} ${viewer}`);
      await both((c) => { c.addOp(op); }, async () => { await store.addOp(op); });
    } else {
      const to = one(VIEWERS);
      log.push(`${d.device} ${viewer} into ${to}`);
      await both((c) => { c.merged(viewer, to); }, () => store.merged(viewer, to));
    }
  };

  for (const viewer of ["main"]) { await store.open(); mine.do((c) => c.kept(viewer)); }
  for (let step = 0; step < 20; step++) {
    const d = rnd() < 0.65 ? mine : other, what = rnd();
    if (what < 0.54) await act(d);
    else if (what < 0.62) await elsewhere();
    else if (what < 0.96) { await sync(d); log.push(`${d.device} synced`); }
    else { server = createDiaryFake({ now, pullBytes: 0, salt: `new${step}` }); log.push("another server"); }
    if (d === mine) await same(log.at(-1));
  }
  for (const d of [mine, other, mine]) await sync(d);
  await same("the end");
  for (const viewer of VIEWERS.filter((v) => !mine.meta.has(`alias:${v}`))) {
    const byId = (a, b) => (a.id < b.id ? -1 : 1);
    assert.deepEqual((await store.lines(viewer)).sort(byId), mine.do((c) => c.readAll(viewer)).sort(byId));
  }
}

test("the store does what its rules do with every row loaded", async () => {
  for (let i = 0; i < RUNS; i++) {
    try { await run(SEED * 1000 + i); } catch (error) { error.message = `run ${SEED * 1000 + i}: ${error.message}`; throw error; }
  }
});
