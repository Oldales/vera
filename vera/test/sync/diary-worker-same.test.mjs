// The Worker's /diary and the stand-in that the clients are built on (vera/test/stats/diary-worker-fake.mjs) answer the same,
// whatever is asked in whatever order. VERA_DIARY_RUNS=400 for a long run; a failure names its seed (VERA_DIARY_SEED).
import assert from "node:assert/strict";
import { test } from "node:test";
import { veraDiaryContract as contract } from "../../stats/contract.js";
import { createDiaryFake } from "../stats/diary-worker-fake.mjs";
import { diaryWorker } from "./diary-worker-env.mjs";

const RUNS = Number(process.env.VERA_DIARY_RUNS || 25), FIRST = Number(process.env.VERA_DIARY_SEED || 1);
const T = Date.UTC(2026, 11, 20, 20), MINUTE = 60000, DAY = 86400000;
const VIEWERS = ["main", "kid", "guest", "__proto__"], DEVICES = ["phone", "tv", "pc"];

const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

async function run(seed) {
  const next = random(seed);
  const some = (n) => Math.floor(next() * n), pick = (list) => list[some(list.length)], chance = (p) => next() < p;
  let clock = T;
  const fake = createDiaryFake({ now: () => clock });
  const real = await diaryWorker({ now: () => clock, small: seed % 4 > 0 });
  const spread = pick([24, 256]); // (3 parts, or all)
  const ids = Array.from({ length: pick([4, 30, 160]) }, (_, n) => (some(spread).toString(16).padStart(2, "0") + n.toString(16).padStart(62, "0")));
  const off = Object.fromEntries(DEVICES.map((d) => [d, pick([0, 0, -40 * MINUTE, 50 * MINUTE])]));
  const known = []; // lines a device has pulled, server times and all
  let cursor = 0, salts = null;

  const line = (device, local) => {
    if (known.length && chance(0.3)) {
      const { seq: _, serverEnd: _end, madeUnder, ...old } = pick(known);
      if (chance(0.3)) return { ...old, ...(madeUnder ? { viewer: madeUnder } : {}) };
      if (contract.isTombstone(old) || chance(0.3)) return { id: old.id, viewer: old.viewer, deletedAt: local - some(5) * MINUTE };
      const { opinionBy: _by, serverOpinionAt, ...rest } = old;
      return {
        ...rest, viewer: madeUnder || old.viewer, opinion: pick(["like", "dislike", ""]), opinionAt: local - some(3) * MINUTE, opinionBy: device,
        ...(serverOpinionAt && chance(0.7) ? { opinionAfter: serverOpinionAt } : {}),
        ...(rest.deletedAt && !(rest.source === "opinion") ? { deletedAt: undefined } : {}),
      };
    }
    const start = local - some(400) * MINUTE + (chance(0.05) ? 500 * MINUTE : 0), end = start + some(100) * MINUTE;
    const n = some(6);
    const base = {
      id: pick(ids), viewer: pick(VIEWERS), titleId: `tt${n}`, type: "movie", name: `Film ${n}`, device, adult: chance(0.02) ? "adult" : "clean",
      day: "2026-12-20", start, end, seconds: some(5000), finished: chance(0.5), editedAt: end, source: "vera",
      ...(chance(0.3) ? { opinion: pick(["like", "dislike", ""]), opinionAt: end + some(9) * MINUTE } : {}),
      ...(chance(0.1) ? { cast: ["Someone"] } : {}),
    };
    if (chance(0.15)) return { id: base.id, viewer: base.viewer, deletedAt: local - some(300) * MINUTE };
    if (chance(0.15)) return { ...base, source: "opinion", day: "", start: 0, end: 0, seconds: 0, finished: false, opinion: "like", opinionAt: end, editedAt: end };
    return base;
  };
  const same = (got, want, what) => assert.deepEqual(got, JSON.parse(JSON.stringify(want)), what);
  const answers = async (body, what) => {
    const want = fake.request(body), got = await real.request(body);
    assert.equal(got.status, want.status, what);
    if (got.status !== 200) return null;
    const { salt, ...g } = got.body, { salt: s, ...w } = want.body;
    salts ??= [salt, s];
    assert.deepEqual([salt, s], salts, "one salt for good");
    same(g, w, what);
    return got.body;
  };
  const byId = (list) => [...list].sort((a, b) => (a.id + a.viewer < b.id + b.viewer ? -1 : 1));
  const pulled = async (from, what) => {
    const body = { v: 1, op: "pull", sentAt: clock, cursor: from, plain: true };
    const want = fake.request(body).body, got = await real.pull(from, { plain: chance(0.5) });
    assert.equal(want.part, undefined);
    same([got.cursor, got.viewers, got.aliases, got.markers], [want.upto, want.viewers, want.aliases, want.markers], what);
    same(byId(got.lines), byId(contract.newestCopies(want.packs.flat(), { cursor: from, upto: want.upto })), what);
    return got;
  };

  real.start();
  try {
    for (let step = 0; step < 45; step++) {
      const away = chance(0.04);
      clock += away ? 31 * DAY : some(20) * MINUTE + some(5000);
      // (the stand-in empties a viewer at any request, the Worker not for a device that is behind)
      if (away) { await real.hourly(); fake.along({ v: 1, lines: [] }); }
      const device = pick(DEVICES), local = clock + off[device] - some(3000);
      const what = `seed ${seed}, step ${step}`;
      const op = next();
      const lines = Array.from({ length: pick([1, 2, 5, 40]) }, () => line(device, local));
      if (op < 0.4) await answers({ v: 1, op: "upload", sentAt: local, lines }, `${what}: upload`);
      else if (op < 0.55) {
        const diary = { v: 1, salt: salts?.[0] ?? "", cursor: chance(0.8) ? cursor : 0, sentAt: local, lines: lines.slice(0, chance(0.1) ? 40 : 20) };
        const [got, want] = [(await real.along(diary)).diary, fake.along({ ...diary, salt: salts?.[1] ?? "" })];
        same({ ...got, salt: "" }, { ...want, salt: "" }, `${what}: along`);
      } else if (op < 0.63) {
        const viewers = VIEWERS.filter(() => chance(0.5));
        await answers({ v: 1, op: "deleteAll", sentAt: local, viewers: viewers.length ? viewers : ["main"], ...(chance(0.5) ? { at: local - some(300) * MINUTE } : chance(0.3) ? { serverAt: clock - some(300) * MINUTE } : {}) }, `${what}: deleteAll`);
      } else if (op < 0.68) await answers({ v: 1, op: "rekeyViewer", sentAt: local, from: pick(VIEWERS), to: pick(VIEWERS) }, `${what}: rekeyViewer`);
      else if (op < 0.76) await answers({ v: 1, op: pick(["hideViewer", "hideViewer", "restoreViewer"]), sentAt: local, viewer: pick(VIEWERS) }, `${what}: hide or restore`);
      else if (op < 0.8) await answers({ v: 1, op: "mark", sentAt: local, viewer: pick(VIEWERS), marker: pick(["import", "opinions", "cutover"]), device, at: local - some(9) * MINUTE }, `${what}: mark`);
      else if (op < 0.84) await real.hourly();
      else {
        const got = await pulled(chance(0.7) ? cursor : 0, `${what}: pull`);
        cursor = got.cursor;
        known.push(...got.lines);
      }
      await real.stored();
    }
    await pulled(0, `seed ${seed}: at the end`);
  } finally { real.stop(); }
}

test(`the Worker and the stand-in answer the same, ${RUNS} runs`, async () => {
  for (let seed = FIRST; seed < FIRST + RUNS; seed++) await run(seed);
});
