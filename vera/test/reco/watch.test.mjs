// REV 122: how much of a title was watched (vera/reco/watch.js): Stremio's own bitfield against a series' episodes
import assert from "node:assert/strict";
import { deflateSync, deflateRawSync, constants } from "node:zlib";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { repoRoot } from "../repo.mjs";
import { moduleScript } from "../../module-script.mjs";

const read = path => readFileSync(resolve(repoRoot, path), "utf8").replace(/\r\n/g, "\n");
const source = moduleScript(["vera/reco/watch.js"]);
const NOW = Date.parse("2026-11-30T12:00:00Z"), DAY = 86400000;
const iso = days => new Date(NOW - days * DAY).toISOString();

function load({ library = [], metas = {}, viewer = "v1", clock = { now: NOW }, account = { id: "acc" }, shared = null, theirs = null, device = "aaaaaaaaaa", memory = new Map(), data = {} } = {}) {
  const store = { data, get: (k, d) => (k in data ? data[k].v : d), set: (k, v) => { data[k] = { t: 1, v }; } };
  const timers = [], who = { id: viewer, stremioId: null };
  const asked = [], raw = new Map(library.map(i => [i._id, i]));
  const ctx = { atob, Date: Object.assign(function () {}, { now: () => clock.now, parse: Date.parse }), setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout() {},
    localStorage: { getItem: k => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v) },
    cloudSync: { auth: () => ({ id: account.id }) },
    store, stats: { device: () => device }, viewers: { current: () => who },
    viewerLibrary: { raw: () => raw, mine: id => !theirs?.has(id), on: () => !!shared, shared: id => !!shared?.has(id) },
    viewerProgress: { get: id => shared?.get(id), finished: r => !!r.done }, veraStremio: { on: () => true },
    veraSearch: { metaAddons: async () => [], metaItem: async (type, id) => { asked.push(id); return typeof metas[id] === "function" ? metas[id]() : metas[id] || null; } } };
  return { w: runInNewContext(source + "\nveraWatch", ctx), raw, asked, memory, data, who, clock, flush: () => timers.splice(0).forEach(fn => fn()) };
}

// A series as an addon gives it: seasons of so many episodes, one a week, the last [future] not out yet
function series(id, seasons, { future = 0, status = "Continuing", specials = 0, type = "series", oldest = 3000 } = {}) {
  const videos = [];
  for (let e = 1; e <= specials; e++) videos.push({ id: `${id}:0:${e}`, season: 0, episode: e, released: iso(oldest) });
  const total = seasons.reduce((a, b) => a + b, 0);
  let n = 0;
  seasons.forEach((count, s) => { for (let e = 1; e <= count; e++, n++)
    videos.push({ id: `${id}:${s + 1}:${e}`, season: s + 1, episode: e, released: n >= total - future ? iso(-7 * (n - (total - future) + 1)) : iso(oldest - n) }); });
  return { id, type, status, videos: videos.reverse() };
}
// Stremio's field for the watched ones of a series (its own order: season, episode)
function field(meta, watched, packed = v => deflateSync(v)) {
  const ids = [...meta.videos].sort((a, b) => a.season - b.season || a.episode - b.episode).map(v => v.id);
  const values = Buffer.alloc(Math.ceil(ids.length / 8));
  let last = 0;
  for (const id of watched) { const i = ids.indexOf(id); assert.ok(i >= 0, id); values[i >> 3] |= 1 << (i & 7); last = Math.max(last, i); }
  return `${ids[last]}:${last + 1}:${packed(values).toString("base64")}`;
}
const range = (id, s, from, to) => Array.from({ length: to - from + 1 }, (_, i) => `${id}:${s}:${from + i}`);
const item = (id, state = {}, type = "series") => ({ _id: id, type, name: id,
  state: { lastWatched: iso(1), duration: 2700000, overallTimeWatched: 0, timesWatched: 0, flaggedWatched: 0, timeOffset: 0, ...state } });
const short = p => [p.stage, p.watched, p.seen, p.out];

test("inflate reads what zlib writes, in each of its kinds of block, and refuses anything else", () => {
  const { w } = load();
  const samples = [Buffer.alloc(0), Buffer.from([1]), Buffer.alloc(900, 0xaa), Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 7919) % 251)),
    Buffer.from(Array.from({ length: 4000 }, (_, i) => (i % 97 ? 0 : i & 255)))];
  for (const sample of samples) for (const options of [{}, { level: 0 }, { level: 1 }, { level: 9 }, { strategy: constants.Z_FIXED }, { strategy: constants.Z_HUFFMAN_ONLY }, { strategy: constants.Z_RLE }])
    assert.deepEqual(Buffer.from(w.inflate(new Uint8Array(deflateSync(sample, options)))), sample);
  for (const bad of [[], [1, 2, 3], [...deflateSync(Buffer.alloc(50, 1)).subarray(0, 6)], [...deflateRawSync(Buffer.alloc(9))], [0x78, 0x9c, 0x07]])
    assert.throws(() => w.inflate(Uint8Array.from(bad)));
  const broken = [...deflateSync(Buffer.alloc(30, 7))];
  broken[broken.length - 1] ^= 1;
  assert.throws(() => w.inflate(Uint8Array.from(broken)), /bad check/);
  assert.throws(() => w.inflate(new Uint8Array(deflateSync(Buffer.alloc(70000)))), /too long/);
  for (const bad of ["", "x", "a:b", "tt1:1:1:1:@@@", "tt1:1:1:0:eJw=", ":5:eJwDAAAAAAE=", "tt1:1:1:99999999:eJwDAAAAAAE=", null, 5, {}]) assert.equal(w.decode(bad), null);
});

test("one episode of seven seasons isn't a watched series, and isn't a series liked", () => {
  const meta = series("tt7", [10, 10, 10, 10, 10, 10, 10], { status: "Ended" });
  const { w } = load();
  w.learn(meta, NOW);
  const one = item("tt7", { timesWatched: 1, flaggedWatched: 1, overallTimeWatched: 2600000, watched: field(meta, ["tt7:1:1"]) });
  assert.deepEqual(short(w.of(one, NOW)), ["partway", false, 1, 70]);
  assert.equal(w.label(one, NOW), "in-progress, 1 of 70 episodes");
  assert.ok(w.engaged(one, NOW) < 0.3, String(w.engaged(one, NOW)));
  // (two weren't "rewatched"; more of it counts for more)
  const two = item("tt7", { timesWatched: 2, overallTimeWatched: 5200000, watched: field(meta, range("tt7", 1, 1, 2)) });
  assert.equal(w.label(two, NOW), "in-progress, 2 of 70 episodes");
  const steps = [1, 2, 5, 10].map(n => w.engaged(item("tt7", { timesWatched: n, watched: field(meta, range("tt7", 1, 1, n)) }), NOW));
  assert.deepEqual([...steps].sort((a, b) => a - b), steps);
  assert.ok(steps[3] < 1);
  const all = meta.videos.map(v => v.id);
  const whole = item("tt7", { timesWatched: 70, overallTimeWatched: 70 * 2600000, watched: field(meta, all) });
  assert.deepEqual(short(w.of(whole, NOW)), ["finished", true, 70, 70]);
  assert.equal(w.label(whole, NOW), "finished");
  assert.equal(w.engaged(whole, NOW), 1);
  const twice = item("tt7", { timesWatched: 140, overallTimeWatched: 140 * 2600000, duration: 2600000, watched: field(meta, all) });
  assert.equal(w.label(twice, NOW), "rewatched", "2x full series pass with episode duration counts as rewatched");
  const singlePass = item("tt7", { timesWatched: 70, overallTimeWatched: 70 * 2600000, duration: 2600000, watched: field(meta, all) });
  assert.equal(w.label(singlePass, NOW), "finished", "single pass never triggers series rewatch");
  const oneEpLoop = item("tt7", { timesWatched: 10, overallTimeWatched: 10 * 2600000, duration: 2600000, watched: field(meta, ["tt7:1:1"]) });
  assert.equal(w.of(oneEpLoop, NOW).again, false, "single-episode loop never triggers series rewatch");
  // (all but the last)
  assert.deepEqual(short(w.of(item("tt7", { timesWatched: 69, watched: field(meta, all.filter(id => id !== "tt7:7:10")) }), NOW)), ["partway", false, 69, 70]);
});

test("caught up: everything out is watched; a new episode makes it partway again; specials don't count", () => {
  const meta = series("tt8", [8, 8], { future: 3, specials: 4 });
  const { w } = load();
  w.learn(meta, NOW);
  const seen = [...range("tt8", 1, 1, 8), ...range("tt8", 2, 1, 5)];
  const it = item("tt8", { timesWatched: 13, watched: field(meta, seen) });
  assert.deepEqual(short(w.of(it, NOW)), ["caughtUp", true, 13, 13]);
  assert.equal(w.label(it, NOW), "caught up");
  assert.deepEqual(short(w.of(it, NOW + 9 * DAY)), ["partway", false, 13, 14]);
  // (only specials watched: none of the series)
  const special = w.of(item("tt8", { timesWatched: 1, overallTimeWatched: 2600000, watched: field(meta, ["tt8:0:1"]) }), NOW);
  assert.deepEqual([special.seen, special.watched], [0, false]);
  // (a series that's nothing but specials: they're its episodes)
  const only = { id: "ttS", type: "series", status: "Ended", videos: [1, 2].map(e => ({ id: "ttS:0:" + e, season: 0, episode: e, released: iso(90) })) };
  w.learn(only, NOW);
  assert.deepEqual(short(w.of(item("ttS", { timesWatched: 2, watched: field(only, ["ttS:0:1", "ttS:0:2"]) }), NOW)), ["finished", true, 2, 2]);
});

test("the bits are laid on the list by the last watched video, as Stremio does when the list changes", () => {
  const before = series("tt9", [6]), after = series("tt9", [6, 4], { specials: 3 });
  const { w } = load();
  const it = item("tt9", { timesWatched: 4, watched: field(before, range("tt9", 1, 1, 4)) });
  // (no list yet: the number only, and never "watched")
  assert.deepEqual([w.of(it, NOW).seen, w.of(it, NOW).watched, w.of(it, NOW).sure], [4, false, false]);
  w.learn(after, NOW);
  assert.deepEqual(short(w.of(it, NOW)), ["partway", false, 4, 10]);
  // (a list without that video can't be laid: the number only)
  w.learn(series("tt9b", [3]), NOW);
  const lost = item("tt9b", { timesWatched: 2, watched: field(series("other", [6]), range("other", 1, 1, 2)) });
  assert.deepEqual([w.of(lost, NOW).seen, w.of(lost, NOW).watched, w.of(lost, NOW).out], [2, false, 0]);
  assert.equal(w.wants(lost, NOW), true, "its list is asked for again");
});

test("other kinds: films, anime by its own ids, live channels, and a film begun again", () => {
  const { w } = load();
  const film = (state, type = "movie") => item("ttf", { duration: 6000000, ...state }, type);
  assert.deepEqual([w.of(film({}), NOW).stage, w.engaged(film({}), NOW)], ["none", 0]);
  assert.equal(w.engaged(film({ timeOffset: 300000, overallTimeWatched: 300000 }), NOW), 0, "under a tenth");
  const half = film({ timeOffset: 3000000, overallTimeWatched: 3000000 });
  assert.deepEqual([w.of(half, NOW).stage, w.of(half, NOW).share, w.engaged(half, NOW)], ["started", 0.5, 0.6]);
  const done = film({ timesWatched: 1, flaggedWatched: 1, overallTimeWatched: 5500000 });
  assert.deepEqual([w.of(done, NOW).stage, w.engaged(done, NOW), w.label(done, NOW)], ["watched", 1, "finished"]);
  // (marked twice isn't watched twice; watched twice is)
  assert.equal(w.label(film({ timesWatched: 2, overallTimeWatched: 5500000 }), NOW), "finished");
  assert.equal(w.label(film({ timesWatched: 1, overallTimeWatched: 5800000 + 2 * 2700000 }), NOW), "finished", "begun twice more and left");
  assert.equal(w.label(film({ timesWatched: 2, overallTimeWatched: 11500000 }), NOW), "rewatched");
  assert.equal(w.label(film({ timesWatched: 1, timeOffset: 3600000, overallTimeWatched: 5500000 + 3600000 }), NOW), "finished", "60% into a second time");
  // (marked not watched: its flag stays, its count doesn't)
  const unmarked = film({ timesWatched: 0, flaggedWatched: 1, overallTimeWatched: 5500000 });
  assert.deepEqual([w.of(unmarked, NOW).watched, w.engaged(unmarked, NOW)], [false, 0]);
  assert.equal(w.engaged(film({ timesWatched: 0, flaggedWatched: 1, timeOffset: 4000000, overallTimeWatched: 5500000 }), NOW), 0);
  for (const type of ["anime.movie", "Movie", "tv", "channel", "film"]) assert.equal(w.episodic({ type }), false, type);
  for (const type of ["series", "anime", "anime.series", "other"]) assert.equal(w.episodic({ type }), true, type);
  // (kitsu's videos: <id>:<episode>, no seasons in some addons)
  const anime = { id: "kitsu:1", type: "anime", status: "Finished Airing".toLowerCase(), videos: [1, 2, 3].map(e => ({ id: "kitsu:1:" + e, episode: e, released: iso(400 - e) })) };
  assert.equal(w.learn(anime, NOW), true);
  const ids = anime.videos.map(v => v.id), values = Buffer.from([0b011]);
  const it = item("kitsu:1", { timesWatched: 2, watched: `${ids[1]}:2:${deflateSync(values).toString("base64")}` }, "anime");
  assert.deepEqual(short(w.of(it, NOW)), ["partway", false, 2, 3]);
});

test("a whole-series mark is kept, holds while Stremio's count keeps up, and covers only what was out then", () => {
  const meta = series("tt5", [10], { future: 2 });
  const it = item("tt5", { timesWatched: 2, overallTimeWatched: 5200000, watched: field(meta, range("tt5", 1, 1, 2)) });
  const { w, raw, data } = load({ library: [it] });
  w.learn(meta, NOW);
  assert.equal(w.of(it, NOW).watched, false);
  w.observe({ action: "Ctx", args: { action: "LibraryItemMarkAsWatched", args: { id: "tt5", is_watched: true } } });
  // (Stremio's core adds one to the count and touches no bit)
  const marked = item("tt5", { ...it.state, timesWatched: 3 });
  raw.set("tt5", marked);
  assert.deepEqual(short(w.of(marked, NOW)), ["caughtUp", true, 8, 8]);
  assert.equal(w.of(it, NOW).watched, false, "the count never went up: the mark didn't take");
  // (one more watched since: the count and the bits both went up)
  assert.equal(w.of(item("tt5", { ...it.state, timesWatched: 4, watched: field(meta, range("tt5", 1, 1, 3)) }), NOW).watched, true);
  // (an episode out after the mark isn't covered)
  assert.deepEqual(short(w.of(marked, NOW + 8 * DAY)), ["partway", false, 8, 9]);
  // (unmarked in another app, then one episode: the count starts again)
  assert.equal(w.of(item("tt5", { ...it.state, timesWatched: 1, watched: field(meta, range("tt5", 1, 1, 3)) }), NOW).watched, false);
  // (its title page's own button, and unmarking)
  w.observe({ action: "Load", args: { model: "MetaDetails", args: { metaPath: { resource: "meta", type: "series", id: "tt5", extra: [] } } } });
  w.observe({ action: "MetaDetails", args: { action: "MarkAsWatched", args: false } });
  assert.equal(w.of(item("tt5", { ...it.state, timesWatched: 0 }), NOW).watched, false);
  const [key] = Object.keys(data);
  assert.match(key, /^watchMarks:v1_aaaaaaaaaa$/);
  assert.equal(data[key].v.tt5[1], 0);
  // (a film's is kept for telling one marked not watched)
  w.observe({ action: "Ctx", args: { action: "MetaItemMarkAsWatched", args: { meta_item: { id: "ttf", type: "movie" }, is_watched: true } } });
  assert.equal(data[key].v.ttf[1], 1);
});

test("another device's mark counts, the newest one, and another profile's doesn't", () => {
  const meta = series("tt5", [4], { status: "Ended" });
  const it = item("tt5", { timesWatched: 2, overallTimeWatched: 2600000, watched: field(meta, ["tt5:1:1"]) });
  const entry = v => ({ t: 1, v });
  const of = data => { const { w } = load({ data }); w.learn(meta, NOW); return w.of(it, NOW).watched; };
  assert.equal(of({ "watchMarks:v1_bbbbbbbbbb": entry({ tt5: [NOW - DAY, 1, 2, 1, 0, 4] }) }), true);
  assert.equal(of({ "watchMarks:v1_bbbbbbbbbb": entry({ tt5: [NOW - DAY, 1, 2, 1, 0, 4] }), "watchMarks:v1_cccccccccc": entry({ tt5: [NOW, 0, 0, 1, 0, 0] }) }), false);
  assert.equal(of({ "watchMarks:v1_2_bbbbbbbbbb": entry({ tt5: [NOW - DAY, 1, 2, 1, 0, 4] }) }), false);
  assert.equal(of({ "watchMarks:v1_bbbbbbbbbb": entry({ tt5: ["x", 1, 2, 1, 0, 0], tt6: 5 }), "watchMarks:v1_dddddddddd": entry(null), "watchMarks:v1_eeeeeeeeee": entry([1]) }), false);
});

test("marked watched in Stremio and never played: watched; played with no bitfield kept: what was played", () => {
  const meta = series("tt4", [5], { status: "Ended" });
  const { w } = load();
  const bare = item("tt4", { timesWatched: 1 });
  assert.equal(w.of(bare, NOW).watched, true, "before its list is known too");
  w.learn(meta, NOW);
  assert.deepEqual(short(w.of(bare, NOW)), ["finished", true, 5, 5]);
  const played = item("tt4", { timesWatched: 1, flaggedWatched: 1, overallTimeWatched: 2600000 });
  assert.deepEqual(short(w.of(played, NOW)), ["partway", false, 1, 5]);
  // (a count nothing like what was played, as when it was marked too, is kept to what was played)
  assert.equal(w.of(item("tt4", { timesWatched: 9, overallTimeWatched: 5200000 }), NOW).seen, 2);
  // (one episode played five times isn't five episodes: without the bits it's never all of them)
  const again = w.of(item("tt4", { timesWatched: 5, flaggedWatched: 1, overallTimeWatched: 13500000 }), NOW);
  assert.deepEqual([again.watched, again.sure], [false, false]);
  assert.ok(w.engaged(item("tt4", { timesWatched: 5, flaggedWatched: 1, overallTimeWatched: 13500000 }), NOW) < 1);
});

test("left after an episode or two counts less, and says so", () => {
  const meta = series("tt3", [10], { status: "Ended" });
  const { w } = load();
  w.learn(meta, NOW);
  const state = { timesWatched: 2, watched: field(meta, range("tt3", 1, 1, 2)) };
  const lately = item("tt3", state), long = item("tt3", { ...state, lastWatched: iso(90) });
  assert.equal(w.label(long, NOW), "stopped after 2 of 10 episodes");
  assert.equal(w.engaged(long, NOW), w.engaged(lately, NOW) / 2);
});

test("the lists: asked for once, the last watched first, kept on the device, bad answers kept out", async () => {
  const a = series("tta", [3]), b = series("ttb", [3]);
  const items = [item("ttb", { timesWatched: 1, lastWatched: iso(9) }), item("tta", { timesWatched: 1, lastWatched: iso(1) }), item("ttn", { timesWatched: 1, lastWatched: iso(2) }),
    item("ttf", { timesWatched: 1 }, "movie"), item("ttu", { lastWatched: undefined })];
  const { w, asked, memory, flush } = load({ metas: { tta: a, ttb: b, ttn: { id: "ttn", type: "series", videos: [] } } });
  await w.fill(items);
  assert.deepEqual(asked, ["tta", "ttn", "ttb"]);
  await w.fill(items);
  assert.equal(asked.length, 3, "not again within the hour");
  flush();
  const again = load({ memory });
  assert.equal(again.w.wants(items[1], NOW), false);
  assert.equal(again.w.wants(items[1], NOW + 4 * DAY), true, "a running series after three days");
  for (const bad of [null, {}, { id: 5 }, { id: "x", type: "series" }, { id: "x", type: "movie", videos: [{ id: "x" }] }, { id: "x", type: "series", videos: [null, { id: 4 }] }]) assert.equal(w.learn(bad, NOW), false);
  w.forget();
  assert.equal(w.library, null);
  // (what's kept holds no names, pictures or addresses)
  assert.doesNotMatch(memory.get("vera.watchLists"), /http|name|title/);
});

test("a whole-series mark from another app covers what was out then, not what came after", () => {
  const meta = series("tt4", [6], { future: 2 });
  const { w } = load();
  w.learn(meta, NOW);
  const bare = item("tt4", { timesWatched: 1, lastWatched: iso(0) });
  assert.deepEqual(short(w.of(bare, NOW)), ["caughtUp", true, 4, 4]);
  assert.deepEqual(short(w.of(bare, NOW + 8 * DAY)), ["partway", false, 4, 5]);
});

test("an episode is out at its time, not its day", () => {
  const { w } = load();
  const videos = [1, 2, 3].map(e => ({ id: "ttd:1:" + e, season: 1, episode: e, released: e < 3 ? iso(10 - e) : new Date(NOW + 5 * 3600000).toISOString() }));
  const meta = { id: "ttd", type: "series", status: "Continuing", videos };
  w.learn(meta, NOW);
  const it = item("ttd", { timesWatched: 2, watched: field(meta, range("ttd", 1, 1, 2)) });
  assert.deepEqual(short(w.of(it, NOW)), ["caughtUp", true, 2, 2]);
  assert.deepEqual(short(w.of(it, NOW + 5 * 3600000 + 60000)), ["partway", false, 2, 3]);
});

test("a bad or short list doesn't make a series watched, and stored rubbish breaks nothing", () => {
  const meta = series("ttx", [10, 10]);
  const { w, memory, flush } = load();
  w.learn(meta, NOW);
  const it = item("ttx", { timesWatched: 1, watched: field(meta, ["ttx:1:1"]) });
  const tiny = { ...meta, videos: meta.videos.filter(v => v.id === "ttx:1:1") };
  w.learn(tiny, NOW + 1000);
  assert.deepEqual(short(w.of(it, NOW)), ["partway", false, 1, 20]);
  // (the first list ever is the bad one: watched videos it doesn't have)
  const fresh = load().w;
  const three = item("ttx", { timesWatched: 3, watched: field(meta, range("ttx", 1, 1, 3)) });
  fresh.learn({ ...meta, videos: meta.videos.filter(v => /:1:[23]$/.test(v.id)) }, NOW);
  assert.equal(fresh.of(three, NOW).watched, false);
  // A repeatedly truncated response still leaves the known episodes unwatched.
  w.learn(tiny, NOW + 2 * DAY);
  assert.equal(w.list("ttx").v.length, 20);
  w.learn(tiny, NOW + 15 * DAY);
  assert.equal(w.list("ttx").v.length, 20);
  assert.equal(w.of(it, NOW + 15 * DAY).watched, false);
  flush();
  for (const rubbish of ["{", "[]", "{\"v\":3,\"items\":[]}", JSON.stringify({ v: 3, items: { "acc|v1|ttx": { at: 1, p: [null] }, "acc|b": 5, "acc|c": { at: 1, p: [[1, 1, "x"]] }, "acc|d": { at: "z", p: [[1, 1, 1, 1, []]] }, "acc|e": { at: 1, p: [[1, 1, 1, 99999999, []]] },
    "acc|f": { at: 1, p: [[1, 1, 1, 3, [5, 1]]] }, "acc|g": { at: 1, p: [[1, 1, 1, 2, [-9, 1]]] }, "acc|h": { at: 1, p: [[1, 1, 1, 2, [1, 1e9]]] }, "acc|i": { at: 1, p: [] } } })]) {
    memory.set("vera.watchLists", rubbish);
    const l = load({ memory }).w;
    assert.equal(l.readLists().size, 0);
    assert.equal(l.of(it, NOW).watched, false);
  }
});

test("one profile's answer is never another's, and its titles aren't asked of another's addons", async () => {
  const meta = series("ttp", [2], { status: "Ended" });
  const done = item("ttp", { timesWatched: 2, watched: field(meta, range("ttp", 1, 1, 2)) });
  const part = item("ttp", { timesWatched: 1, watched: field(meta, ["ttp:1:1"]) });
  const a = load({ library: [done] });
  a.w.learn(meta, NOW);
  assert.equal(a.w.counts("ttp", "series"), true);
  a.who.id = "v2";
  a.raw.set("ttp", part);
  assert.equal(a.w.counts("ttp", "series"), false, "within the same second");
  // (a run under way stops when the profile changes)
  let release;
  const gate = new Promise(ok => { release = ok; });
  const metas = Object.fromEntries([1, 2, 3, 4, 5, 6].map(n => ["tt" + n, () => gate.then(() => series("tt" + n, [2]))]));
  const b = load({ metas });
  const run = b.w.fill([1, 2, 3, 4, 5, 6].map(n => item("tt" + n, { timesWatched: 1 })));
  await new Promise(r => setImmediate(r));
  assert.equal(b.asked.length, 3);
  b.who.id = "v2";
  release();
  await run;
  assert.equal(b.asked.length, 3);
  assert.equal(b.w.readLists().size, 0);
});

test("Stremio's own states say it too: library, rows, Discover, a title's page", () => {
  const meta = series("tts", [3], { status: "Ended" });
  const part = item("tts", { timesWatched: 1, watched: field(meta, ["tts:1:1"]) }), done = item("ttw", { timesWatched: 3 });
  const { w } = load({ library: [part, done] });
  w.learn(meta, NOW);
  const t = (id, type = "series", watched = true) => ({ id, type, watched });
  const states = {
    library: { catalog: [{ _id: "tts", type: "series", watched: true, state: part.state }, { _id: "ttw", type: "series", watched: true }, { _id: "ttf", type: "movie", watched: true }] },
    board: { catalogs: [{ content: { type: "Ready", content: [t("tts"), t("ttw"), t("ttf", "movie")] } }, [{ content: { type: "Ready", content: [t("tts")] } }]] },
    discover: { catalog: [{ content: { type: "Ready", content: [t("tts")] } }] },
    meta_details: { metaItem: { content: { type: "Ready", content: { ...t("tts"), videos: [{ id: "tts:1:1", watched: true }] } } } },
  };
  for (const [model, s] of Object.entries(states)) w.fix(model, s);
  assert.deepEqual(states.library.catalog.map(i => i.watched), [false, true, true]);
  assert.deepEqual(states.board.catalogs[0].content.content.map(i => i.watched), [false, true, true]);
  assert.equal(states.board.catalogs[1][0].content.content[0].watched, false);
  assert.equal(states.discover.catalog[0].content.content[0].watched, false);
  assert.equal(states.meta_details.metaItem.content.content.watched, false);
  assert.equal(states.meta_details.metaItem.content.content.videos[0].watched, true, "an episode's own mark is Stremio's");
  for (const odd of [null, 5, [], { catalog: null }, { catalogs: [null, 5, { content: null }] }]) if (odd && typeof odd === "object") w.fix("board", odd);
});

test("a library with more series than there's room for keeps the last watched, and asks for no more", async () => {
  const items = Array.from({ length: 30 }, (_, n) => item("tt" + (100 + n), { timesWatched: 1, lastWatched: iso(n + 1) }));
  const metas = Object.fromEntries(items.map(i => [i._id, series(i._id, [10])]));
  const { w, asked, flush, clock } = load({ metas });
  w.LISTS_MAX = 10;
  await w.fill(items);
  flush();
  assert.equal(asked.length, 10, "only those there's room for");
  assert.deepEqual([...w.readLists().keys()].sort(), items.slice(0, 10).map(i => "acc|v1|" + i._id).sort());
  clock.now += 2 * 3600000;
  await w.fill(items);
  flush();
  assert.equal(asked.length, 10, "those without room aren't asked for over and over");
});

test("missing dates don't end a series: mostly undated is all out, a few undated at the end aren't announced yet", () => {
  const { w } = load();
  const videos = n => Array.from({ length: n }, (_, i) => ({ id: "ttm:1:" + (i + 1), season: 1, episode: i + 1 }));
  const seen = (meta, n) => w.of(item("ttm", { timesWatched: n, watched: field(meta, range("ttm", 1, 1, n)) }), NOW);
  const none = { id: "ttm", type: "series", videos: videos(70) };
  w.learn(none, NOW);
  assert.deepEqual(short(seen(none, 1)), ["partway", false, 1, 70]);
  assert.equal(seen(none, 70).watched, true);
  const one = { id: "ttm", type: "series", videos: videos(70).map((v, i) => (i ? v : { ...v, released: iso(400) })) };
  w.learn(one, NOW);
  assert.deepEqual(short(seen(one, 1)), ["partway", false, 1, 70]);
  const end = { id: "ttm", type: "series", videos: videos(70).map((v, i) => (i > 66 ? v : { ...v, released: iso(400 - i) })) };
  w.learn(end, NOW);
  assert.deepEqual(short(seen(end, 67)), ["caughtUp", true, 67, 67]);
});

test("a whole-series mark cleared in another app doesn't come back, whatever is watched after", () => {
  const meta = series("tt5", [7], { status: "Ended" });
  const one = item("tt5", { timesWatched: 1, overallTimeWatched: 2700000, watched: field(meta, ["tt5:1:1"]) });
  const { w, raw, data, clock } = load({ library: [one] });
  w.learn(meta, NOW);
  w.observe({ action: "Ctx", args: { action: "LibraryItemMarkAsWatched", args: { id: "tt5", is_watched: true } } });
  raw.set("tt5", { ...item("tt5", { ...one.state, timesWatched: 2 }), _mtime: new Date(NOW).toISOString() });
  assert.equal(w.counts("tt5", "series"), true);
  clock.now += 3600000;
  // (seen cleared: gone, though the count passes it later)
  const b = load({ library: [one] });
  b.w.learn(meta, NOW);
  b.w.observe({ action: "Ctx", args: { action: "LibraryItemMarkAsWatched", args: { id: "tt5", is_watched: true } } });
  // (another device, Stremio's own library not there yet: not taken for a clear)
  b.raw.set("tt5", { ...one, _mtime: iso(3) });
  b.w.counts("tt5", "series");
  assert.equal(Object.values(b.data)[0].v.tt5[1], 1);
  b.clock.now += 60000;
  b.raw.set("tt5", { ...item("tt5", { ...one.state, timesWatched: 0 }), _mtime: new Date(b.clock.now).toISOString() });
  b.w.counts("tt5", "series");
  assert.equal(Object.values(b.data)[0].v.tt5[1], 0);
  // (watched on after the mark, as usual: it holds)
  const c = load({ library: [one] });
  c.w.learn(meta, NOW);
  c.w.observe({ action: "Ctx", args: { action: "LibraryItemMarkAsWatched", args: { id: "tt5", is_watched: true } } });
  for (const n of [2, 3, 5]) assert.equal(c.w.of(item("tt5", { ...one.state, timesWatched: 1 + n, overallTimeWatched: n * 2700000, watched: field(meta, range("tt5", 1, 1, n)) }), NOW).watched, true, String(n));
});

test("viewers sharing one Stremio account: a shared title's progress isn't another viewer's", () => {
  const meta = series("tth", [2], { status: "Ended" });
  const done = item("tth", { timesWatched: 2, watched: field(meta, range("tth", 1, 1, 2)) }), film = item("ttg", { timesWatched: 1 }, "movie"), mine = item("tti", { timesWatched: 1 }, "movie");
  const shared = new Map([["tth", null], ["ttg", null]]);
  const { w } = load({ library: [done, film, mine], shared });
  w.learn(meta, NOW);
  assert.deepEqual([w.counts("tth", "series"), w.counts("ttg", "movie"), w.counts("tti", "movie")], [false, false, true]);
  shared.set("ttg", { done: true });
  assert.equal(w.counts("ttg", "movie"), true);
  const s = { catalog: [{ _id: "tth", type: "series", watched: true }, { _id: "tti", type: "movie", watched: true }] };
  w.fix("library", s);
  assert.deepEqual(s.catalog.map(i => i.watched), [false, true]);
});

test("a list is one profile's: another's addons can number it another way; a video listed twice is one", () => {
  const meta = series("ttz", [3], { status: "Ended" });
  const { w, who } = load();
  w.learn(meta, NOW);
  who.id = "v2";
  assert.equal(w.list("ttz"), null);
  const twice = { ...meta, videos: [...meta.videos.filter(v => v.id !== "ttz:1:3"), meta.videos.find(v => v.id === "ttz:1:1")] };
  who.id = "v1";
  w.learn(twice, NOW + 1000);
  assert.equal(w.of(item("ttz", { timesWatched: 3, watched: field(meta, range("ttz", 1, 1, 3)) }), NOW).watched, true, "the full list stays");
});

test("what's saved of a long series is small, and comes back as it was", () => {
  const seasons = Array.from({ length: 20 }, () => 24), meta = series("ttl", seasons, { specials: 5 });
  meta.videos.push({ id: "odd-id", season: 3, episode: 99, released: iso(5) }, { id: "ttl:21:1", season: 21, episode: 1 });
  const { w, memory, flush } = load();
  w.learn(meta, NOW);
  const before = JSON.stringify(w.list("ttl").v);
  flush();
  assert.ok(memory.get("vera.watchLists").length < 2500, String(memory.get("vera.watchLists").length));
  assert.equal(JSON.stringify(load({ memory }).w.list("ttl").v), before);
});

test("a film only marked, then marked not watched, isn't one that was watched", () => {
  const film = item("ttf", {}, "movie");
  const { w } = load({ library: [film] });
  assert.equal(w.unmarked(film), false, "opened in another player: not known");
  w.observe({ action: "Ctx", args: { action: "LibraryItemMarkAsWatched", args: { id: "ttf", is_watched: true } } });
  w.observe({ action: "Ctx", args: { action: "LibraryItemMarkAsWatched", args: { id: "ttf", is_watched: false } } });
  assert.equal(w.unmarked(item("ttf", { lastWatched: iso(0) }, "movie")), true);
  assert.equal(w.engaged(item("ttf", { lastWatched: iso(0) }, "movie"), NOW), 0);
  // (played since)
  assert.equal(w.unmarked(item("ttf", { lastWatched: iso(-1), overallTimeWatched: 900000, timeOffset: 900000 }, "movie")), false);
});

test("a running series with one episode out is caught up after it", () => {
  const { w } = load();
  const meta = { id: "tt1e", type: "series", status: "Continuing", videos: [1, 2, 3].map(e => ({ id: "tt1e:1:" + e, season: 1, episode: e, released: iso(7 - 7 * e) })) };
  const alone = { ...meta, videos: meta.videos.slice(0, 1) };
  for (const m of [meta, alone]) {
    const x = load().w;
    x.learn(m, NOW);
    assert.deepEqual(short(x.of(item("tt1e", { timesWatched: 1, watched: field(m, ["tt1e:1:1"]) }), NOW)), ["caughtUp", true, 1, 1]);
  }
});

test("the videos are in Stremio's own order: a number only in an id isn't one it sorts by", () => {
  const { w } = load();
  // (1 and 3 told, 2 not: Stremio's order is 2, 1, 3)
  const meta = { id: "tto", type: "series", status: "Ended", videos: [{ id: "tto:1:1", season: 1, episode: 1, released: iso(30) }, { id: "tto:1:2", released: iso(20) }, { id: "tto:1:3", season: 1, episode: 3, released: iso(10) }] };
  w.learn(meta, NOW);
  assert.deepEqual([...w.list("tto").v.map(r => r[1])], [2, 1, 3]);
  // (text numbers and "number" aren't told either; a date it doesn't know isn't sorted by)
  w.learn({ id: "ttq", type: "series", status: "Ended", videos: [{ id: "ttq:1:1", season: "1", episode: "1", firstAired: iso(1) }, { id: "ttq:1:2", season: 1, number: 2, released: iso(9) }, { id: "ttq:1:3", released: iso(50) }] }, NOW);
  assert.deepEqual([...w.list("ttq").v.map(r => r[1])], [1, 3, 2]);
});

test("a whole-series mark stays through an episode only marked, here or elsewhere", () => {
  const meta = series("tt5", [3], { status: "Ended" });
  const one = item("tt5", { timesWatched: 1, flaggedWatched: 1, overallTimeWatched: 2600000, watched: field(meta, ["tt5:1:1"]) });
  const { w, raw, data, clock } = load({ library: [one] });
  w.learn(meta, NOW);
  w.observe({ action: "Ctx", args: { action: "LibraryItemMarkAsWatched", args: { id: "tt5", is_watched: true } } });
  clock.now += 3600000;
  raw.set("tt5", { ...item("tt5", { ...one.state, timesWatched: 2, watched: field(meta, range("tt5", 1, 1, 2)) }), _mtime: new Date(clock.now).toISOString() });
  assert.equal(w.counts("tt5", "series"), true);
  assert.equal(Object.values(data)[0].v.tt5[1], 1);
  // (never played, marked, cleared elsewhere, one episode watched: it's gone)
  const bare = item("tt5", {});
  const b = load({ library: [bare] });
  b.w.learn(meta, NOW);
  b.w.observe({ action: "Ctx", args: { action: "LibraryItemMarkAsWatched", args: { id: "tt5", is_watched: true } } });
  assert.equal(b.w.of(one, NOW).watched, false);
});

test("an oversized answer isn't kept, and what doesn't fit doesn't push the rest out", () => {
  const { w, flush, memory } = load();
  w.learn(series("ttk", [3]), NOW);
  const huge = { id: "tthuge", type: "series", videos: Array.from({ length: 5000 }, (_, i) => ({ id: "x".repeat(150) + i, season: 1, episode: i })) };
  assert.equal(w.learn(huge, NOW + 1000), false);
  assert.equal(w.learn({ ...huge, videos: huge.videos.map(v => ({ ...v, id: "y".repeat(5000) + v.id })) }, NOW), false);
  w.LISTS_BYTES = 400;
  w.learn({ id: "ttbig", type: "series", videos: Array.from({ length: 40 }, (_, i) => ({ id: "odd" + i, season: 1, episode: i })) }, NOW + 5000, NOW + 5000);
  flush();
  assert.deepEqual(Object.keys(JSON.parse(memory.get("vera.watchLists")).items), ["acc|v1|ttk"]);
});

test("a mark isn't lost by playing on, in episodes of any length", () => {
  const meta = series("tt5", [8], { status: "Ended" });
  const one = item("tt5", { timesWatched: 1, flaggedWatched: 1, overallTimeWatched: 2700000, watched: field(meta, ["tt5:1:1"]) });
  const { w, raw, data, clock } = load({ library: [one] });
  w.learn(meta, NOW);
  w.observe({ action: "Ctx", args: { action: "LibraryItemMarkAsWatched", args: { id: "tt5", is_watched: true } } });
  const step = state => {
    clock.now += 3600000;
    raw.set("tt5", { ...item("tt5", { ...one.state, ...state }), _mtime: new Date(clock.now).toISOString() });
    assert.equal(w.counts("tt5", "series"), true, JSON.stringify(state));
  };
  step({ timesWatched: 2 });
  // (a 45-minute one finished, a 10-minute one begun; several left part way)
  step({ timesWatched: 3, flaggedWatched: 1, overallTimeWatched: 5400000, watched: field(meta, range("tt5", 1, 1, 2)) });
  step({ timesWatched: 3, flaggedWatched: 0, duration: 600000, overallTimeWatched: 5700000, watched: field(meta, range("tt5", 1, 1, 2)) });
  step({ timesWatched: 3, flaggedWatched: 0, overallTimeWatched: 12000000, watched: field(meta, range("tt5", 1, 1, 2)) });
  assert.equal(Object.values(data)[0].v.tt5[1], 1);
});

test("an episode without a date that's added after a mark isn't covered by it, Vera's or another app's", () => {
  const list = n => ({ id: "ttu", type: "series", status: "Continuing", videos: Array.from({ length: n }, (_, i) => ({ id: "ttu:1:" + (i + 1), season: 1, episode: i + 1 })) });
  const bare = item("ttu", {});
  const a = load({ library: [bare] });
  a.w.learn(list(3), NOW);
  a.w.observe({ action: "Ctx", args: { action: "LibraryItemMarkAsWatched", args: { id: "ttu", is_watched: true } } });
  a.raw.set("ttu", item("ttu", { timesWatched: 1 }));
  assert.equal(a.w.counts("ttu", "series"), true);
  a.w.learn(list(4), NOW + 5000);
  a.clock.now += 5000;
  assert.equal(a.w.counts("ttu", "series"), false);
  // (made before its episodes were known: the first list is what was out)
  const b = load({ library: [bare] });
  b.w.observe({ action: "Ctx", args: { action: "LibraryItemMarkAsWatched", args: { id: "ttu", is_watched: true } } });
  b.raw.set("ttu", item("ttu", { timesWatched: 1 }));
  b.w.learn(list(3), NOW);
  assert.equal(b.w.counts("ttu", "series"), true);
  b.w.learn(list(4), NOW + 5000);
  b.clock.now += 5000;
  assert.equal(b.w.counts("ttu", "series"), false);
  // (another app's)
  const c = load({ library: [item("ttu", { timesWatched: 1 })] });
  c.w.learn(list(3), NOW);
  assert.equal(c.w.counts("ttu", "series"), true);
  c.w.learn(list(4), NOW + 5000);
  c.clock.now += 5000;
  assert.equal(c.w.counts("ttu", "series"), false);
});

test("marks don't run out with other titles' marks", () => {
  const meta = series("tt5", [3], { status: "Ended" });
  const one = item("tt5", { timesWatched: 1, watched: field(meta, ["tt5:1:1"]) });
  const { w, data, clock } = load({ library: [one] });
  w.mark("tt5", true, one, NOW);
  for (let i = 0; i < 900; i++) w.mark("ttm" + i, i % 2 === 0, null, NOW + 1 + i);
  const map = Object.values(data)[0].v;
  assert.equal(map.tt5[1], 1);
  assert.ok(Object.values(map).filter(m => m[1] === 0).length <= 300);
  assert.ok(JSON.stringify(map).length < 100 * 1024);
});

test("custom title IDs cannot make the entire device's marks too large to sync", () => {
  const key = "watchMarks:v1_aaaaaaaaaa";
  const v = Object.fromEntries(Array.from({ length: 380 }, (_, i) => ["custom:" + "界".repeat(180) + i, [NOW - i, 1, 1, 0, 0, 0]]));
  const { w, data } = load({ data: { [key]: { v } } });
  w.mark("__proto__", false, item("__proto__", {}), NOW + 1);
  assert.ok(Buffer.byteLength(JSON.stringify(data[key].v)) <= 100 * 1024);
  assert.equal(w.marks("v1").get("__proto__")?.[1], 0);
});

test("one account's lists are never another's, though its viewer has the same name and another tab wrote them back", () => {
  const meta = series("tta", [2], { status: "Ended" }), account = { id: "acc" }, memory = new Map();
  const a = load({ account, memory });
  a.w.learn(meta, NOW);
  a.flush();
  account.id = "other";
  a.clock.now += 2000;
  assert.equal(a.w.list("tta"), null);
  assert.equal(load({ account, memory }).w.list("tta"), null);
  a.w.learn(series("ttb", [2]), NOW);
  a.flush();
  assert.deepEqual(Object.keys(JSON.parse(memory.get("vera.watchLists")).items), ["other|v1|ttb"]);
});

test("a stored cache that would unfold into millions of rows is read only so far", () => {
  const items = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => ["acc|v1|tt" + i, { at: 1, p: [[1, 1, 1, 5000, [1, 4999]]] }]));
  const memory = new Map([["vera.watchLists", JSON.stringify({ v: 3, items })]]);
  const { w } = load({ memory });
  assert.ok([...w.readLists().values()].reduce((n, l) => n + l.v.length, 0) <= 200000);
});

test("a late title-page response cannot seed another account's cache with the same viewer ID", () => {
  const account = { id: "acc" }, { w } = load({ account });
  const owner = w.owner(true).key;
  const meta = series("tta", [2]);
  const state = { metaItem: { content: { type: "Ready", content: meta } } };
  account.id = "other";
  assert.equal(w.learnState(state, owner), false);
  assert.equal(w.list(meta.id), null);
  assert.equal(w.learnState(state, w.owner(true).key), true);
  assert.equal(w.list(meta.id).v.length, 2);
});

test("a series marked in another app stays marked once it's played, for what was out then", () => {
  const meta = series("tt4", [6], { future: 2 });
  const bare = item("tt4", { timesWatched: 1, lastWatched: iso(0) });
  const { w, raw, clock } = load({ library: [bare] });
  w.learn(meta, NOW);
  assert.equal(w.counts("tt4", "series"), true);
  // (a new episode is out, and a minute of it played)
  clock.now += 8 * DAY;
  raw.set("tt4", { ...item("tt4", { timesWatched: 1, timeOffset: 120000, overallTimeWatched: 120000, video_id: "tt4:1:5", lastWatched: new Date(clock.now).toISOString() }), _mtime: new Date(clock.now).toISOString() });
  assert.deepEqual([w.of(raw.get("tt4"), clock.now).seen, w.of(raw.get("tt4"), clock.now).out], [4, 5]);
  // (and finished)
  raw.set("tt4", { ...item("tt4", { timesWatched: 2, flaggedWatched: 1, overallTimeWatched: 2600000, watched: field(meta, ["tt4:1:5"]), lastWatched: new Date(clock.now).toISOString() }), _mtime: new Date(clock.now).toISOString() });
  assert.equal(w.of(raw.get("tt4"), clock.now).watched, true);
});

test("repeated refreshes cannot remove or postpone an episode that was out", () => {
  const meta = series("ttr", [5]);
  const it = item("ttr", { timesWatched: 4, watched: field(meta, range("ttr", 1, 1, 4)) });
  const swapped = { ...meta, videos: meta.videos.map(v => (v.id === "ttr:1:5" ? { ...v, id: "ttr:1:6", episode: 6, released: new Date(NOW + 30 * DAY).toISOString() } : v)) };
  const later = { ...meta, videos: meta.videos.map(v => (v.id === "ttr:1:5" ? { ...v, released: new Date(NOW + 30 * DAY).toISOString() } : v)) };
  for (const odd of [swapped, later]) {
    const { w } = load();
    w.learn(meta, NOW);
    w.learn(odd, NOW + 1000);
    assert.equal(w.of(it, NOW + 2000).watched, false);
    for (const d of [1, 4, 7]) w.learn(odd, NOW + d * DAY);
    assert.equal(w.of(it, NOW + 8 * DAY).watched, false);
    w.learn(odd, NOW + 15 * DAY);
    assert.equal(w.of(it, NOW + 16 * DAY).watched, false);
  }
  // (what's added, or given a date, is taken at once)
  const { w } = load();
  w.learn(meta, NOW);
  w.learn(series("ttr", [6]), NOW + 1000);
  assert.equal(w.list("ttr").v.length, 6);
});

test("incomplete addon data cannot establish that a series is caught up", () => {
  const { w } = load();
  const meta = series("tt40", [2]);
  const seen = item(meta.id, { timesWatched: 1, watched: field(meta, [meta.videos[0].id]) });
  assert.equal(w.learn({ ...meta, videos: [meta.videos[0], {}] }, NOW), false);
  assert.equal(w.of(seen, NOW).watched, false);
  const big = series("tt41", [5001]);
  assert.equal(w.learn(big, NOW), false);
});

test("an unreadable bitfield cannot be mistaken for a whole-series mark", () => {
  const broken = item("tt40", { timesWatched: 1, watched: "bad" });
  const { w } = load({ library: [broken] });
  assert.equal(w.counts("tt40", "series"), false);
  assert.equal(w.marks("v1").size, 0);
});

test("an anime without dates, as AIOMetadata gives it: its own ids, and none of them said to be available", () => {
  const { w } = load();
  const meta = { id: "mal:1", type: "series", status: "current", releaseInfo: "2023-", videos: Array.from({ length: 12 }, (_, i) => ({ id: "kitsu:9:" + (i + 1), season: 1, episode: i + 1, released: null, available: false })) };
  w.learn(meta, NOW);
  const seen = n => item("mal:1", { timesWatched: n, watched: `kitsu:9:${n}:${n}:${deflateSync(Buffer.from([(1 << Math.min(n, 8)) - 1, (1 << Math.max(0, n - 8)) - 1])).toString("base64")}` });
  assert.deepEqual(short(w.of(seen(2), NOW)), ["partway", false, 2, 12]);
  assert.deepEqual(short(w.of(seen(12), NOW)), ["caughtUp", true, 12, 12]);
});

test("titles wanted while a run is under way join it", async () => {
  let release;
  const gate = new Promise(ok => { release = ok; }), ids = ["tt1", "tt2", "tt3", "tt4", "mal:5"];
  const metas = Object.fromEntries(ids.map(id => [id, () => gate.then(() => series(id, [2]))]));
  const { w, asked } = load({ metas });
  const of = list => list.map(id => item(id, { timesWatched: 1 }));
  const first = w.fill(of(["tt1", "tt2", "tt3", "tt4"]));
  await new Promise(r => setImmediate(r));
  const second = w.fill(of(["tt3", "tt4", "mal:5"]));
  release();
  await Promise.all([first, second]);
  assert.deepEqual([...asked].sort(), [...ids].sort());
});

test("a malformed stored mark doesn't stop the next ones", () => {
  const data = { "watchMarks:v1_aaaaaaaaaa": { t: 1, v: { bad: null, worse: 5, tt9: [1, 2] } } };
  const { w } = load({ data });
  w.mark("tt5", true, item("tt5"), NOW);
  assert.deepEqual(Object.keys(data["watchMarks:v1_aaaaaaaaaa"].v), ["tt5"]);
  data["watchMarks:v1_aaaaaaaaaa"].v = [1];
  w.mark("tt6", true, item("tt6"), NOW);
  assert.deepEqual(Object.keys(data["watchMarks:v1_aaaaaaaaaa"].v), ["tt6"]);
});

test("another viewer's marked series doesn't become this one's mark", () => {
  const bare = item("tt4", { timesWatched: 1 });
  for (const extra of [{ theirs: new Set(["tt4"]) }, { shared: new Map([["tt4", null]]) }]) {
    const { w, data } = load({ library: [bare], ...extra });
    w.learn(series("tt4", [3]), NOW);
    w.counts("tt4", "series");
    w.settle(new Map([["tt4", bare]]), new Map(), NOW);
    assert.deepEqual(Object.keys(data), []);
  }
});

test("an unmark seen right after the mark clears it for good", () => {
  const meta = series("tt5", [4], { status: "Ended" });
  const one = item("tt5", { timesWatched: 1, watched: field(meta, ["tt5:1:1"]) });
  const { w, raw, data, clock } = load({ library: [one] });
  w.learn(meta, NOW);
  w.observe({ action: "Ctx", args: { action: "LibraryItemMarkAsWatched", args: { id: "tt5", is_watched: true } } });
  clock.now += 2000;
  raw.set("tt5", { ...item("tt5", { ...one.state, timesWatched: 0 }), _mtime: new Date(clock.now).toISOString() });
  w.counts("tt5", "series");
  assert.equal(Object.values(data)[0].v.tt5[1], 0);
});

test("a film half watched, marked and unmarked says nothing until it's played again", () => {
  const half = { timeOffset: 3000000, overallTimeWatched: 3000000, duration: 6000000 };
  const { w } = load({ library: [item("ttf", half, "movie")] });
  w.observe({ action: "Ctx", args: { action: "LibraryItemMarkAsWatched", args: { id: "ttf", is_watched: true } } });
  w.observe({ action: "Ctx", args: { action: "LibraryItemMarkAsWatched", args: { id: "ttf", is_watched: false } } });
  assert.equal(w.engaged(item("ttf", { ...half, lastWatched: iso(0) }, "movie"), NOW), 0);
  assert.ok(w.engaged(item("ttf", { ...half, lastWatched: iso(-1) }, "movie"), NOW) > 0);
});

test("the sync service and the app take the marks' key, one copy a device", () => {
  const plugin = read("dxbi.plugin.js"), worker = read("tools/profile-sync/worker.js");
  const synced = new Function("return " + plugin.match(/const SYNCED = (\/.*\/);/)[1])(), key = new Function("return " + worker.match(/const KEY = (\/.*\/);/)[1])();
  for (const re of [synced, key]) {
    assert.ok(re.test("watchMarks:0123456789abcdef_aaaaaaaaaa"));
    assert.ok(!re.test("watchMarks:"));
  }
  assert.match(worker, /\|progress\):/);
  assert.match(plugin, /const SYNC_PER_DEVICE = \/\^\(statsShare\|forYouSignals\|watchMarks\):\//);
});

test("REV 164: saved watchLists entries never serialize in-memory anchor index metadata", () => {
  const memory = new Map();
  const meta = series("ttbig", [24], { status: "Ended" });
  const { w, flush } = load({ memory });
  w.learn(meta, NOW);
  const it = item("ttbig", { timesWatched: 10, watched: field(meta, range("ttbig", 1, 1, 10)) });
  const p1 = w.of(it, NOW);
  assert.equal(p1.seen, 10);
  // Trigger another save after of() has populated the WeakMap anchor index
  w.learn(series("ttother", [2]), NOW);
  flush();
  const saved = JSON.parse(memory.get("vera.watchLists"));
  const entry = saved.items["acc|v1|ttbig"];
  assert.ok(entry, "series list was saved");
  assert.deepEqual(Object.keys(entry).sort(), ["at", "ended", "p", "u"], "saved list must contain only at, ended, p, u (no _anchorIdx)");
});

test("which videos Stremio has as watched, for the import of the stats", () => {
  const { w } = load(), meta = series("tt5", [3, 2], { specials: 1 });
  const videos = w.videosOf(meta), ids = (list) => list && Array.from(list, (one) => one.id);
  assert.deepEqual(ids(videos), ["tt5:0:1", ...range("tt5", 1, 1, 3), ...range("tt5", 2, 1, 2)]);
  assert.deepEqual([videos[4].s, videos[4].e], [2, 1]);
  assert.deepEqual(ids(w.watchedOf(field(meta, ["tt5:1:2", "tt5:2:1"]), videos)), ["tt5:1:2", "tt5:2:1"]);
  const later = w.videosOf(series("tt5", [3, 4], { specials: 1 }));
  assert.deepEqual(ids(w.watchedOf(field(meta, ["tt5:1:1", "tt5:2:2"]), later)), ["tt5:1:1", "tt5:2:2"], "more episodes since");
  for (const bad of [undefined, "", "broken", field(meta, ["tt5:1:1"]).replace("tt5:1:1", "tt9:1:1")]) assert.equal(w.watchedOf(bad, videos), null);
  for (const none of [null, {}, { id: "tt5", videos: [] }, { id: "tt5", videos: [{ id: 5 }] }]) assert.equal(w.videosOf(none), null);
});
