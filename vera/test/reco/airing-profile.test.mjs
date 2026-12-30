import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import { createScaledClock, repoRoot as _veraRepoRoot } from "../repo.mjs";
import { stremioSwift as readStremioSwift } from "../ios.mjs";

// Airing this week (and New episode badges) are built from the profile's own library, not the one switched away
// from (REV 48, vera/patch.mjs section 29). Runs dx.bi's episode index from the built plugin with Stremio's saved
// library, its profiles and the addons' answers faked.
const source = (process.env.VERA_BUILD || _veraRepoRoot) ? readFileSync(join((process.env.VERA_BUILD || _veraRepoRoot), 'dxbi.plugin.js'), 'utf8') : '';
const skip = !(process.env.VERA_BUILD || _veraRepoRoot);
const DAY = 86400000;

// Time that only moves to the next timer, once everything before it is done: a slow machine can't change what it measures (the
// scaled clock makes 8 ms of every late or early 1 ms, enough for one look more or less)
function exactClock() {
  let time = Date.now();
  const timers = new Map();
  let ids = 0;
  let going = false;
  const next = () => {
    const [first] = [...timers].sort(([a, x], [b, y]) => x.at - y.at || a - b);
    if (!first) { going = false; return; }
    timers.delete(first[0]);
    time = Math.max(time, first[1].at);
    first[1].fn();
    setImmediate(next);
  };
  return {
    now: () => time,
    Date: class extends Date {
      constructor(...args) { if (args.length) super(...args); else super(time); }
      static now() { return time; }
    },
    setTimeout(fn, ms = 0) {
      timers.set(++ids, { at: time + ms, fn });
      if (!going) { going = true; setImmediate(next); }
      return ids;
    },
    clearTimeout: (id) => timers.delete(id),
  };
}

function index({ premium = true, clock = createScaledClock(8) } = {}) {
  const store = new Map();
  const state = { current: { id: 'a', stremioId: 'p1' }, fetches: [], hold: null };
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  // (an addon answers each show with one episode out in two days; [hold] keeps the answers back until released)
  const fetch = async (url) => {
    state.fetches.push(url);
    if (state.hold) await state.hold;
    const id = decodeURIComponent(/series\/(.+)\.json$/.exec(url)[1]);
    return { ok: true, status: 200, json: async () => ({ meta: { id, videos: [{ id: id + ':1:1', season: 1, episode: 1, released: new Date(clock.now() + 2 * DAY).toISOString(), name: 'Pilot' }] } }) };
  };
  const ctx = {
    localStorage, fetch, Promise, JSON, Date: clock.Date, Map, Set, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, isFinite, String, Number, Object, Array, encodeURIComponent, decodeURIComponent, URL,
    AbortSignal: { timeout: () => undefined },
    settings: { newEpisodes: true, airingRow: true },
    core: () => ({ getState: async () => ({ profile: { addons: [] } }) }),
    scheduleSync: () => {},
    viewerLibrary: { mine: () => true },
    viewers: { current: () => state.current },
    veraStremio: { on: () => premium },
    // (signed in to 'acct': without Stremio's profiles only its own saved library is read, REV 195)
    cloudSync: { auth: () => ({ id: 'acct' }) },
    // (Stremio still bringing the profile's library, after a switch: vera/search/index.js)
    veraSearch: { libraryOnItsWay: () => !!state.onItsWay },
  };
  const a = source.indexOf('  const EP_TTL = ');
  const b = source.indexOf('\n  };\n', source.indexOf('  const episodes = {', a));
  const s = source.indexOf('  function stremioLibrary() {');
  const e = source.indexOf('\n  }\n', s);
  assert.ok(a >= 0 && b > a && s >= 0 && e > s, "dx.bi's episode index and stremioLibrary are in the plugin");
  const o = source.indexOf('  function veraLibraryOwner() {');
  const oe = source.indexOf('\n  }\n', o);
  assert.ok(o > 0 && oe > o, "veraLibraryOwner is in the plugin");
  // (the phone's late ask, phone.veraAiringLater, on a stand-in for the phone's API whose airing() lists the index)
  const m = source.indexOf('      async veraAiringLater() {');
  const n = source.indexOf('\n      },\n', m);
  assert.ok(m >= 0 && n > m, 'phone.veraAiringLater is in the plugin');
  const group = source.indexOf('    groups() {', source.indexOf('  const myList = {'));
  const groupEnd = source.indexOf('\n    },', group);
  assert.ok(group > 0 && groupEnd > group, 'My List groups are in the plugin');
  const { episodes, phone } = vm.runInNewContext(source.slice(s, e + 4) + source.slice(o, oe + 4) + source.slice(a, b + 5) +
    `\nconst myList = { MAX: 40, ${source.slice(group, groupEnd + 6)} };\n` +
    `({ episodes, phone: { myList() { return myList.groups(); }, airing() { return [...episodes.index.keys()]; },\n${source.slice(m, n + 8)} } })`, ctx);
  const library = (uid, ids) => store.set('library_recent', JSON.stringify({ uid, items: Object.fromEntries(ids.map((id) => [id, { _id: id, type: 'series', name: 'Show ' + id, state: { lastWatched: new Date().toISOString() } }])) }));
  const settle = async () => { while (episodes.loading) await episodes.loading; };
  // (the owner is read at most once a second: a test moves past that)
  const later = () => { episodes.veraUid = null; };
  return { episodes, phone, state, library, settle, later, clock };
}

test("My List waits for the active Stremio profile's saved library", { skip }, () => {
  const { phone, state, library } = index();
  library('p1', ['tt1']);
  assert.equal(phone.myList()[0][1][0]._id, 'tt1');
  state.current = { id: 'b', stremioId: 'p2' };
  assert.equal(phone.myList().length, 0);
  library('p2', ['tt2']);
  assert.equal(phone.myList()[0][1][0]._id, 'tt2');
});

test("an Airing request started by one profile never returns the next profile's row", { skip }, async () => {
  const { episodes, phone, state, library, settle, later } = index();
  library('p1', ['tt1']);
  let release;
  state.hold = new Promise((r) => { release = r; });
  const asked = phone.veraAiringLater();
  await new Promise((r) => setImmediate(r));
  state.current = { id: 'b', stremioId: 'p2' };
  library('p2', ['tt2']);
  later();
  episodes.refresh();
  await new Promise((r) => setImmediate(r));
  release();
  await settle();
  assert.equal(await asked, null);
  assert.deepEqual(Array.from(await phone.veraAiringLater()), ['tt2']);
});

test("right after a switch, the last profile's saved library builds nothing", { skip }, async () => {
  const { episodes, state, library, settle, later } = index();
  library('p1', ['tt1']);
  episodes.refresh();
  await settle();
  assert.deepEqual([...episodes.index.keys()], ['tt1'], "p1's show");
  // (switched to p2; Stremio's saved library is still p1's for a while)
  state.current = { id: 'b', stremioId: 'p2' };
  later();
  episodes.refresh();
  await settle();
  assert.equal(episodes.index.size, 0, "none of p1's shows for p2");
  // (p2's library comes: built at once, no 10-minute wait)
  library('p2', ['tt2']);
  later();
  episodes.refresh();
  await settle();
  assert.deepEqual([...episodes.index.keys()], ['tt2'], "only p2's show");
});

test("a build still running from before the switch writes nothing into the new profile's", { skip }, async () => {
  const { episodes, state, library, settle, later } = index();
  library('p1', ['tt1']);
  let release;
  state.hold = new Promise((r) => { release = r; });
  episodes.refresh();
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(episodes.loading, "p1's build is under way");
  state.current = { id: 'b', stremioId: 'p2' };
  library('p2', ['tt2']);
  later();
  episodes.refresh();
  release();
  await settle();
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual([...episodes.index.keys()], ['tt2'], "p1's late answer stays out");
});

test("an empty library (one on its way) is looked at again, not left for 10 minutes", { skip }, async () => {
  const { episodes, library, settle, later } = index();
  library('p1', []);
  episodes.refresh();
  await settle();
  assert.equal(episodes.index.size, 0);
  library('p1', ['tt3']);
  later();
  episodes.at -= 6000;
  episodes.refresh();
  await settle();
  assert.deepEqual([...episodes.index.keys()], ['tt3']);
});

test("an Airing build retired by A → B → A cannot add a removed show to the new build", { skip }, async () => {
  const { episodes, state, library, settle, later } = index();
  library('p1', ['tt1']);
  let release;
  state.hold = new Promise(resolve => { release = resolve; });
  episodes.refresh();
  const retired = episodes.loading;
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(state.fetches.some(url => url.endsWith('/tt1.json')));
  state.hold = null;

  state.current = { id: 'b', stremioId: 'p2' };
  library('p2', ['tt2']);
  later();
  episodes.refresh();
  await settle();
  state.current = { id: 'a', stremioId: 'p1' };
  library('p1', ['tt3']);
  later();
  episodes.refresh();
  await settle();

  release();
  await retired;
  assert.deepEqual([...episodes.index.keys()], ['tt3']);
});

test("an empty library's look again doesn't redraw everything every 5 s", { skip }, async () => {
  const { episodes, library, settle, later } = index();
  library('p1', []);
  episodes.refresh();
  await settle();
  const v = episodes.version;
  for (let i = 0; i < 3; i++) { later(); episodes.at -= 6000; episodes.refresh(); await settle(); }
  assert.equal(episodes.version, v, 'nothing to redraw');
});

test("without Stremio's profiles (no Premium), another viewer gets their own index too", { skip }, async () => {
  const { episodes, state, library, settle, later } = index({ premium: false });
  library('acct', ['tt1']);
  state.current = { id: 'a' };
  episodes.refresh();
  await settle();
  assert.equal(episodes.index.size, 1);
  state.current = { id: 'b' };
  later();
  episodes.refresh();
  assert.equal(episodes.index.size, 0, "a's index went with a");
  await settle();
  assert.equal(episodes.index.size, 1, "b's own build, from the account's library");
});

test("the phone's late ask: just after a switch it waits for the new profile's library and its build", { skip }, async () => {
  const { episodes, phone, state, library, settle, later, clock } = index();
  library('p1', ['tt1']);
  episodes.refresh();
  await settle();
  // (switched to p2: Stremio's saved library is still p1's when the phone asks)
  state.current = { id: 'b', stremioId: 'p2' };
  state.onItsWay = true;
  later();
  episodes.refresh();
  const asked = phone.veraAiringLater();
  // (p2's empty library saved first, then its titles a moment later)
  await clock.sleep(300);
  library('p2', []);
  later();
  await clock.sleep(1200);
  library('p2', ['tt2']);
  state.onItsWay = false;
  later();
  // (no shortcut past the 5 s an empty library waits: the late ask builds as soon as the titles come)
  const t = clock.now();
  assert.deepEqual(Array.from(await asked), ['tt2'], "p2's row, not p1's and not the empty one");
  assert.ok(clock.now() - t < 2500, `the row came ${clock.now() - t} ms after the titles`);
});

test("the late ask waiting on an empty library on its way doesn't hold the page (it pauses between looks)", { skip }, async () => {
  const { phone, state, library, clock } = index();
  library('p2', []);
  state.current = { id: 'b', stremioId: 'p2' };
  state.onItsWay = true;
  let ticks = 0;
  const iv = clock.setInterval(() => ticks++, 100);
  const asked = phone.veraAiringLater();
  await clock.sleep(3000);
  clock.clearInterval(iv);
  // (a page that is held gets next to none. The clock runs faster than real time and Windows wakes a timer 64 times a second, so
  // 24 is the most there: 16 on a busy PC)
  assert.ok(ticks >= 10, `the page's timers ran ${ticks} times in 3 s`);
  state.onItsWay = false;
  assert.deepEqual(Array.from(await asked), [], 'and once Stremio says the library is in, its empty row');
});

test("the iPad asks again too, up to 8 times", () => {
  const ios = (process.env.VERA_IOS_BUILD || _veraRepoRoot) || join(new URL('../../..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  const swift = readStremioSwift(ios);
  assert.match(swift, /veraAiringTask = Task \{\n {12,20}for _ in 0\.\.<8 \{/);
  assert.match(swift, /await dx\("phone\.veraAiringLater"\) as\? \[Any\]/);
});

test("the phone's late ask gives up in 6 s with null, inside the bridge's 20 s", { skip }, async () => {
  const { phone, state, library, clock } = index({ clock: exactClock() });
  library('p1', ['tt1']);
  state.current = { id: 'b', stremioId: 'p2' };
  const t = clock.now();
  assert.equal(await phone.veraAiringLater(), null);
  assert.equal(clock.now() - t, 6000, 'a look each second, none after 6 s');
});

test("a profile with no series: the late ask answers its empty row at once, not after 5 tries", { skip }, async () => {
  const { episodes, phone, library, settle } = index();
  library('p1', []);
  episodes.refresh();
  await settle();
  const t = Date.now();
  assert.deepEqual(Array.from(await phone.veraAiringLater()), []);
  assert.ok(Date.now() - t < 1000);
});

test('the phone asks again, up to 8 times, for the row once the build is done', { skip }, () => {
  assert.match(source, /async veraAiringLater\(\) \{/);
  const android = (process.env.VERA_ANDROID_BUILD || _veraRepoRoot);
  const kt = android && join(android, 'tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/Stremio.kt');
  if (!kt || !existsSync(kt)) return;
  assert.match(readFileSync(kt, 'utf8'), /launch \{\n {16}repeat\(8\) \{\n {20}\(dx\("phone\.veraAiringLater"(?:, veraViewer = \w+)?\) as\? JSONArray\)\?\.let \{\n(?: {24}if \(viewer\.value\?\.id != \w+\) return@launch\n)?(?: {24}airingLive\.set\(true\)\n)? {24}airing\.value = [^\n]+\n[^\n]+\n {24}return@launch\n/);
});
