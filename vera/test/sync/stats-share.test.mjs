import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import { repoRoot as _veraRepoRoot } from "../repo.mjs";

// Watch stats follow the profile to every device (vera/patch.mjs section 17b): each device shares a compact copy
// of its own stats under a key of its own, and Your stats adds up every device's for the profile
const source = (process.env.VERA_BUILD || _veraRepoRoot) ? readFileSync(join((process.env.VERA_BUILD || _veraRepoRoot), 'dxbi.plugin.js'), 'utf8') : '';
const worker = (process.env.VERA_BUILD || _veraRepoRoot) ? readFileSync(join((process.env.VERA_BUILD || _veraRepoRoot), 'tools/profile-sync/worker.js'), 'utf8') : '';
const skip = !(process.env.VERA_BUILD || _veraRepoRoot);

const PROFILE = '6afb5141f2e953666a806630';

// One device: the plugin's stats object over a store of its own
function device(viewer = PROFILE) {
  const data = {};
  const store = {
    data,
    get: (k, fallback) => (data[k] && data[k].v !== undefined ? data[k].v : fallback),
    set: (k, v) => { data[k] = { t: Date.now(), v }; },
  };
  const now = { id: viewer };
  const ctx = {
    store, settings: { watchStats: true }, setTimeout: () => 0, crypto: globalThis.crypto, JSON, Date, Math, Object, Number, String, Array, Uint8Array, TextEncoder,
    viewers: { key: (s) => `${s}:${now.id}`, current: () => now },
    dayKey: (d) => d.toISOString().slice(0, 10),
    deviceClock: { wall: (d) => ({ h: d.getHours() }) },
    stremioLibrary: () => [],
    document: { querySelector: () => null }, location: { hash: '' }, performance, core: () => ({}),
  };
  const a = source.indexOf('  const stats = {');
  const b = source.indexOf('\n  };\n', a);
  assert.ok(a >= 0 && b > a, 'the stats are in the plugin');
  const stats = vm.runInNewContext(source.slice(a, b + 5) + '\nstats', ctx);
  return { stats, store, now };
}

function watched(stats, sec, media) {
  stats.load();
  stats.media = media || null;
  stats.add(sec);
  stats.unsaved = 30;
  stats.flush();
}

const today = new Date().toISOString().slice(0, 10);
const office = { id: 'tt0386676', type: 'series', name: 'The Office', poster: 'https://p/office.jpg', genres: ['Comedy'] };
const dune = { id: 'tt1160419', type: 'movie', name: 'Dune', poster: 'https://p/dune.jpg', genres: ['Sci-Fi'] };

test("one device's time shows on the profile's other devices, added to theirs", { skip }, () => {
  const phone = device();
  const computer = device();
  watched(phone.stats, 600, office);
  watched(computer.stats, 1200, office);
  watched(computer.stats, 300, dune);
  // (the computer's shared copy reaches the phone through sync)
  const key = Object.keys(computer.store.data).find((k) => k.startsWith(`statsShare:${PROFILE}_`));
  assert.ok(key, 'the computer shared a copy');
  assert.ok(key.length - 'statsShare:'.length <= 40, "the key fits the sync service's 40 characters");
  phone.store.data[key] = computer.store.data[key];
  const all = phone.stats.all();
  assert.equal(Math.round(all.days[today]), 2100);
  assert.equal(Math.round(all.titles[office.id].s), 1800);
  assert.equal(Math.round(all.titles[dune.id].s), 300);
  assert.equal(Math.round(all.genres.Comedy[String(new Date().getFullYear())]), 1800);
  const sum = phone.stats.summary();
  assert.equal(Math.round(sum.tiles[0][1]), 2100, 'Today counts both devices');
  assert.equal(Math.round(sum.total), 2100);
  assert.deepEqual(sum.top.map((t) => t.id), [office.id, dune.id]);
  // (the phone's own numbers stay its own: nothing of the computer's is saved into them)
  assert.equal(Math.round(phone.stats.data.days[today]), 600);
});

test("a device's own shared copy isn't counted twice, and another profile's copies aren't counted at all", { skip }, () => {
  const phone = device();
  watched(phone.stats, 600, office);
  assert.equal(Object.keys(phone.store.data).filter((k) => k.startsWith('statsShare:')).length, 1);
  assert.equal(Math.round(phone.stats.all().days[today]), 600);
  const other = device('0000aaaa0000aaaa0000aaaa');
  watched(other.stats, 900, dune);
  const key = Object.keys(other.store.data).find((k) => k.startsWith('statsShare:'));
  phone.store.data[key] = other.store.data[key];
  assert.equal(Math.round(phone.stats.all().days[today]), 600);
});

test('a shared copy stays under 40 KB, keeping the most watched titles; it is shared at most every 2 minutes', { skip }, () => {
  const { stats, store } = device();
  stats.load();
  for (let i = 0; i < 400; i++) {
    stats.media = { id: `tt${1000000 + i}`, type: 'movie', name: `A rather long film title number ${i}`, poster: `https://images.metahub.space/poster/medium/tt${1000000 + i}/img`, genres: ['Drama'] };
    stats.add(1000 + i);
  }
  stats.share(stats.data, true);
  const key = Object.keys(store.data).find((k) => k.startsWith('statsShare:'));
  const copy = store.get(key);
  assert.ok(JSON.stringify(copy).length <= 40000);
  const kept = Object.values(copy.titles).map((t) => t.s);
  assert.ok(kept.length > 20 && kept.length < 400);
  assert.equal(Math.min(...kept), Math.max(...kept) - kept.length + 1, 'the most watched ones');
  const at = copy.at;
  stats.share(stats.data);
  assert.equal(store.get(key).at, at, 'not again within 2 minutes');
});

test('time the 2 minutes held back is shared when the video ends, with nothing new to save (REV 48)', { skip }, () => {
  const { stats, store } = device();
  watched(stats, 600, office);
  const key = Object.keys(store.data).find((k) => k.startsWith('statsShare:'));
  assert.equal(Math.round(store.get(key).days[today]), 600);
  // (more watched, saved by the periodic flush inside the 2 minutes: held back)
  stats.add(300);
  stats.unsaved = 30;
  stats.flush(true);
  assert.equal(stats.unsaved, 0);
  assert.equal(Math.round(store.get(key).days[today]), 600, 'held back');
  // (the video ends: flush() with nothing unsaved still shares it)
  stats.flush();
  assert.equal(Math.round(store.get(key).days[today]), 900, 'shared at the end');
  const at = store.get(key).at;
  stats.flush();
  assert.equal(store.get(key).at, at, 'and only once');
});

test('the 40 KB cap counts UTF-8 bytes, as the sync service does (REV 48)', { skip }, () => {
  const { stats, store } = device();
  stats.load();
  for (let i = 0; i < 200; i++) {
    stats.media = { id: `tt${2000000 + i}`, type: 'series', name: '進撃の巨人 The Final Season 完結編 前編 後編 ' + i, poster: `https://images.metahub.space/poster/medium/tt${2000000 + i}/img`, genres: ['Animation'] };
    stats.add(1000 + i);
  }
  stats.share(stats.data, true);
  const copy = store.get(Object.keys(store.data).find((k) => k.startsWith('statsShare:')));
  assert.ok(new TextEncoder().encode(JSON.stringify(copy)).length <= 40000);
});

test("through the sync service: two devices' copies for a profile are both kept, and each gets the other's", { skip }, async () => {
  const { pathToFileURL } = await import('node:url');
  const root = (process.env.VERA_BUILD || _veraRepoRoot);
  const { default: service } = await import(pathToFileURL(join(root, 'tools/profile-sync/worker.js')));
  const { d1 } = await import(pathToFileURL(join(root, 'tools/profile-sync/d1-sqlite.mjs')));
  const env = { DB: d1(), IP_LIMIT: { limit: async () => ({ success: true }) }, ACCOUNT_LIMIT: { limit: async () => ({ success: true }) } };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => (String(url) === 'https://api.strem.io/api/getUser' ? new Response(JSON.stringify({ result: { _id: 'u1', email: 'u1@example.com' } })) : realFetch(url));
  try {
    const sync = (entries, since = 0) => service.fetch(new Request('https://sync.example/sync', { method: 'POST', headers: { Authorization: 'Stremio key-u1', 'Content-Type': 'application/json', Origin: 'https://web.stremio.com' }, body: JSON.stringify({ protocol: 2, since, entries }) }), env).then((r) => r.json().then((b) => ({ status: r.status, ...b })));
    const t = Date.now();
    const phone = { k: `statsShare:${PROFILE}_phone00001`, t, v: { v: 1, at: t, days: { [today]: 600 } } };
    const computer = { k: `statsShare:${PROFILE}_comput0001`, t: t + 1, v: { v: 1, at: t + 1, days: { [today]: 1500 } } };
    const a = await sync([phone]);
    assert.equal(a.status, 200, JSON.stringify(a));
    const b = await sync([computer]);
    assert.equal(b.status, 200, JSON.stringify(b));
    assert.deepEqual(b.entries.map((e) => e.k), [phone.k], "the computer gets the phone's copy");
    const c = await sync([], 0);
    assert.deepEqual(c.entries.map((e) => e.k).sort(), [phone.k, computer.k].sort(), 'both kept');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('the shared copies sync on the client and the sync service; the device id and each device\'s own stats do not', { skip }, () => {
  const synced = source.match(/const SYNCED = (\/.*\/);/);
  const key = worker.match(/const KEY = (\/.*\/);/);
  assert.ok(synced && key);
  for (const re of [eval(synced[1]), eval(key[1])]) {
    assert.ok(re.test(`statsShare:${PROFILE}_abcdefghij`));
    assert.ok(!re.test(`stats:${PROFILE}`));
    assert.ok(!re.test('statsDevice'));
  }
});

test('a 0-second sub-threshold watch never creates an empty statsShare row or throttles a real watch right after', { skip }, () => {
  const { stats, store } = device();
  stats.load();
  stats.media = office;
  stats.add(0.2); // rounds to 0 seconds
  stats.flush();
  assert.equal(Object.keys(store.data).filter((k) => k.startsWith('statsShare:')).length, 0, 'no empty statsShare row created');
  assert.ok(!stats.sharedAt, 'sharedAt not stamped when nothing was shared');
  // A periodic flush (force = false) seconds later is NOT throttled by the skipped 0-second preview
  stats.add(35);
  stats.flush(true);
  assert.equal(Object.keys(store.data).filter((k) => k.startsWith('statsShare:')).length, 1, 'real watch shared immediately');
});
