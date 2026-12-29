import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import { createScaledClock, repoRoot as _veraRepoRoot, withAccountGlobals } from "../repo.mjs";
import { stremioSwift as readStremioSwift } from "../ios.mjs";

// A switch of Stremio's profiles waits for Stremio's own answer where the core's events reach the plugin (the phone
// and iPad apps' engine), as Stremio's own app does, instead of looking at the profiles for 5 s (vera/profiles/stremio.js)
const source = (process.env.VERA_BUILD || _veraRepoRoot) ? readFileSync(join((process.env.VERA_BUILD || _veraRepoRoot), 'dxbi.plugin.js'), 'utf8') : '';
const skip = !(process.env.VERA_BUILD || _veraRepoRoot);

function profiles({ engine = true, selectedAfter = 'p2', clock = createScaledClock(20) } = {}) {
  const sent = [];
  const listeners = [];
  const window = engine ? { __dxbiEngine: {} } : {};
  let profilesNow = [{ _id: 'p1', selected: true }, { _id: 'p2', selected: false }];
  const ctx = {
    window, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, Promise, JSON, Date: clock.Date,
    core: () => ({ dispatch: (a) => { sent.push(a); } }),
    log: () => {},
    viewers: { list: () => ({ current: 'a', list: [{ id: 'a', stremioId: 'p1' }, { id: 'b', stremioId: 'p2' }] }), current: () => ({ id: 'a', stremioId: 'p1' }) },
  };
  const a = source.indexOf('  const veraStremio = {');
  const b = source.indexOf('\n  };\n', a);
  assert.ok(a >= 0 && b > a, 'veraStremio is in the plugin');
  const p = vm.runInNewContext(source.slice(a, b + 5) + '\nveraStremio', ctx);
  // (Stremio's profiles as they read now: after the switch, the one asked for when [selectedAfter])
  p.read = async () => profilesNow;
  const answer = (event, args) => { for (const l of [...(window.__veraCoreEvents || [])]) l({ event, args }); };
  const switched = () => { profilesNow = profilesNow.map((x) => ({ ...x, selected: x._id === selectedAfter })); };
  return { p, sent, window, answer, switched, clock };
}

test("a switch waits for Stremio's ProfileSwitched, and stops listening after", { skip }, async () => {
  const { p, sent, window, answer, switched } = profiles();
  const going = p.switchTo('b', null);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sent.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(sent[0])), { action: 'Ctx', args: { action: 'SwitchProfile', args: { profile_id: 'p2', pin: null } } });
  assert.equal(window.__veraCoreEvents.length, 1, 'it listens while it waits');
  // (another profile's answer isn't this switch's)
  answer('ProfileSwitched', { uid: 'p9' });
  switched();
  answer('ProfileSwitched', { uid: 'p2' });
  assert.equal(await going, true);
  assert.equal(window.__veraCoreEvents.length, 0, 'and stops listening once answered');
});

test("a switch Stremio answers with an error (a wrong PIN) fails at once", { skip }, async () => {
  const { p, answer, window } = profiles({ selectedAfter: 'p1' });
  const going = p.switchTo('b', '1234');
  await new Promise((r) => setTimeout(r, 10));
  answer('Error', { error: { message: 'wrong pin' }, source: { event: 'ProfileSwitched', args: { uid: 'p2' } } });
  assert.equal(await going, false);
  assert.equal(window.__veraCoreEvents.length, 0);
});

test("no answer in time: what Stremio's profiles say then decides", { skip }, async () => {
  const late = profiles();
  late.p.SWITCH_WAIT = 30;
  const going = late.p.switchTo('b', null);
  late.switched();
  assert.equal(await going, true, 'it went through without a word');
  const never = profiles({ selectedAfter: 'p1' });
  never.p.SWITCH_WAIT = 30;
  const stuck = never.p.switchTo('b', null);
  never.switched();
  assert.equal(await stuck, false);
});

test("an error from another profile's switch isn't this one's", { skip }, async () => {
  const { p, answer, switched } = profiles();
  const going = p.switchTo('b', null);
  await new Promise((r) => setTimeout(r, 10));
  answer('Error', { error: { message: 'wrong pin' }, source: { event: 'ProfileSwitched', args: { uid: 'p9' } } });
  switched();
  answer('ProfileSwitched', { uid: 'p2' });
  assert.equal(await going, true);
});

test('a switch to the profile Stremio is already on (no word from Stremio) ends as soon as its profiles say so', { skip }, async () => {
  const { p, switched } = profiles();
  switched();
  const t0 = Date.now();
  assert.equal(await p.switchTo('b', null), true);
  assert.ok(Date.now() - t0 < 2000, 'not the 30 s wait');
});

test("Stremio's own unlock isn't sent while a switch waits, and an unlock waits as long as a switch on the phone", { skip }, async () => {
  const { p, clock } = profiles();
  p.profiles = [{ _id: 'p1' }];
  p.locked = () => true;
  const unlocked = [];
  const realUnlock = p.unlock;
  p.unlock = async (id) => { unlocked.push(id); return true; };
  p.switching = 1;
  p.autoUnlock();
  assert.deepEqual(unlocked, [], 'not during a switch');
  p.switching = 0;
  p.autoUnlock();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(unlocked, ['a']);
  // (on the phone an unlock waits past 5 s: Stremio's page unlocks after 6 s here)
  p.unlock = realUnlock;
  p.SWITCH_WAIT = 8000;
  let lockedUntil = clock.now() + 6000;
  p.locked = () => clock.now() < lockedUntil;
  assert.equal(await p.unlock('a', null), true);
  assert.equal(p.switching, 0);
  // (for 15 s after a switch ended, a late switch isn't undone by Stremio's own unlock)
  p.unlock = async (id) => { unlocked.push(id); return true; };
  p.locked = () => true;
  p.tries = null;
  p.switchEnded = clock.now();
  p.autoUnlock();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(unlocked, ['a'], 'not right after a switch');
});

test("a wrong PIN for the profile in use: Stremio's error ends the wait at once", { skip }, async () => {
  const { p, window, answer } = profiles();
  p.locked = () => true;
  const t0 = Date.now();
  const going = p.unlock('a', '1234');
  await new Promise((r) => setTimeout(r, 50));
  answer('Error', { error: { message: 'wrong pin' }, source: { event: 'SwitchProfile', args: { uid: 'p1' } } });
  assert.equal(await going, false);
  assert.ok(Date.now() - t0 < 2000, 'not the 30 s wait');
  assert.equal(window.__veraCoreEvents.length, 0, 'it stops listening');
  assert.equal(p.switching, 0);
});

test('without the engine (the computer) it looks at the profiles, as before', { skip }, async () => {
  const { p, window, switched } = profiles({ engine: false });
  switched();
  assert.equal(await p.switchTo('b', null), true);
  assert.equal(window.__veraCoreEvents, undefined, 'nothing to listen to there');
});

// (the Android apps' engine as vera/mobile.mjs made it: the Windows stage has none)
const android = (process.env.VERA_ANDROID_BUILD || _veraRepoRoot);
const engineFile = android && join(android, 'tv/app/src/main/assets/dxbi-engine.js');
test("the phone's engine hands Stremio's core events to the plugin, and the app waits long enough for a switch", { skip: !engineFile || !existsSync(engineFile) }, () => {
  const engine = readFileSync(engineFile, 'utf8');
  const tvJs = readFileSync(join(android, 'tv/app/src/main/assets/dxbi-tv.js'), 'utf8');
  assert.match(tvJs, /window\.__veraOnCoreEvent = \(fn\) => \{/);
  assert.match(tvJs, /for \(const listener of \[\.\.\.\(window\.__veraCoreEvents \|\| \[\]\)\]\) \{/);
  assert.match(engine, /send\(\{ type: "event", event: event\.args\.event, args: event\.args\.args \|\| null \}\);/);
  assert.match(engine, /window\.__veraOnCoreEvent\(onCoreEvent\);/);
  const stremio = readFileSync(join(android, 'tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/Stremio.kt'), 'utf8');
  assert.ok(stremio.includes('"phone.veraChooseViewer" -> 40_000'));
});

test("the phone's player takes skip times that come later, and its player starts Stremio's", { skip: !engineFile || !existsSync(engineFile) }, () => {
  const kt = 'tv/app/src/main/java/com/notdxbi/dxbi/tv/PlayerActivity.kt';
  const activity = readFileSync(join(android, kt), 'utf8');
  assert.ok(activity.includes('"skips" -> {') && activity.includes('veraMergeSkips(segments, veraSkipSources, incoming, source)'));
  const phone = readFileSync(join(android, 'tv/app/src/mobile/java/com/notdxbi/dxbi/tv/PhonePlayer.kt'), 'utf8');
  assert.ok(phone.includes('veraSkipTimes.start()') && phone.includes('veraSkipTimes.stop()'));
  const times = readFileSync(join(android, 'tv/app/src/mobile/java/com/notdxbi/dxbi/tv/playback/VeraSkipTimes.kt'), 'utf8');
  assert.ok(times.includes('gaps.start()') && times.includes('gaps.stop()'));
  const gapsKt = join(android, 'tv/app/src/main/java/com/notdxbi/dxbi/tv/playback/VeraSkipGaps.kt');
  assert.ok(existsSync(gapsKt));
  const gaps = readFileSync(gapsKt, 'utf8');
  // (REV 48: the hash goes to the plugin on the one ask it's worked out for, not on every ask after it)
  assert.ok(gaps.includes('val hashed = if (i == 1) withContext(Dispatchers.IO) { runCatching { osHash(url, headers) }.getOrNull() } else null'));
  assert.match(gaps, /val route = stream\.optString\("hash"\)\s+val videoId = stream\.optString\("videoId"\)/);
  assert.ok(gaps.includes('veraCall("phone.veraSkipGaps", toSend?.first, toSend?.second, filename, route, videoId)'));
  assert.ok(source.includes('veraStremio.skipGaps(hash, size, filename, route, videoId)'));
});

// Stremio's own skip intro and credits: the plugin hands the core the video's hash and reads its answer (profiles.js)
const PLAYER_ROUTE = '#/player/a';
const VIDEO_ID = 'tt1:1:1';

const GAP_CLOCK_SCALE = 20;
function gaps(playerStates, hung = false, refuses = false, slowMs = 0) {
  const sent = [];
  let i = 0;
  const location = { hash: PLAYER_ROUTE };
  const realBase = Date.now();
  const fakeNow = () => realBase + Math.round((Date.now() - realBase) * GAP_CLOCK_SCALE);
  const FakeDate = { now: fakeNow };
  const fakeSetTimeout = (fn, ms) => setTimeout(fn, Math.max(1, Math.ceil((Number(ms) || 0) / GAP_CLOCK_SCALE)));
  const ctx = {
    window: { __dxbiEngine: {} }, location, setTimeout: fakeSetTimeout, clearTimeout, Promise, JSON, Date: FakeDate, Number, String,
    core: () => ({ dispatch: async (a) => { if (slowMs) { sent.push(a); await new Promise((r) => fakeSetTimeout(r, slowMs)); return; } if (refuses) throw new Error('refused'); sent.push(JSON.parse(JSON.stringify(a))); }, getState: async (m) => {
      if (m !== 'player') return null;
      if (hung) await new Promise(() => {});
      const player = await playerStates(i++, sent, location);
      if (player?.selected && !player.selected.streamRequest) player.selected.streamRequest = { path: { id: VIDEO_ID } };
      return player;
    } }),
    log: () => {},
    viewers: { list: () => ({ list: [] }), current: () => ({ id: 'a' }) },
  };
  const a = source.indexOf('  const veraStremio = {');
  const b = source.indexOf('\n  };\n', a);
  const p = vm.runInNewContext(source.slice(a, b + 5) + '\nveraStremio', ctx);
  return { sent, now: fakeNow, reload: () => { p.hashSent = null; }, read: (hash, size, name) => p.skipGaps(hash, size, name, PLAYER_ROUTE, VIDEO_ID) };
}
const HASH = '8e245d9679d31e12';

test("skip gaps: the hash goes to Stremio's player, and its answer comes back in seconds", { skip }, async () => {
  const { read, sent } = gaps((n, sent) => (sent.length ? { selected: {}, videoParams: { hash: HASH }, introOutro: { intro: { from: 61000, to: 151500, duration: null }, outro: 1320000 } } : { selected: {}, videoParams: null }));
  const r = await read(HASH.toUpperCase(), 12909756, 'ep.mkv');
  assert.deepEqual(JSON.parse(JSON.stringify(r)), { intro: { start: 61, end: 151.5 }, outro: 1320 });
  assert.deepEqual(sent, [{ action: 'Player', args: { action: 'VideoParamsChanged', args: { videoParams: { hash: HASH, size: 12909756, filename: 'ep.mkv' } } } }]);
});

test('skip gaps: an answer with neither is nothing; no answer yet is pending; a bad hash or no player asks nothing', { skip }, async () => {
  let { read, now } = gaps(() => ({ selected: {}, videoParams: { hash: HASH }, introOutro: { intro: null, outro: null } }));
  assert.equal((await read(HASH, 1, null)).none, true);
  ({ read, now } = gaps(() => ({ selected: {}, videoParams: { hash: HASH } })));
  const t0 = now();
  assert.equal((await read(HASH, 1, null)).pending, true);
  assert.ok(now() - t0 < 9800, 'before the 10 s the problem log calls stuck');
  // (REV 121: a core that never answers is let go too)
  const refused = gaps(() => ({ selected: {} }), false, true);
  await assert.rejects(refused.read(HASH, 1, null), /Stremio refused the video hash/);
  const hung = gaps(() => ({ selected: {} }), true), t1 = hung.now();
  await assert.rejects(hung.read(HASH, 1, null), /Stremio didn't answer/, 'the log names it, and the phone asks again');
  assert.ok(hung.now() - t1 < 9800);
  let sent;
  ({ read, sent } = gaps((n) => (n < 2 ? { selected: {} } : { selected: {}, introOutro: { intro: null, outro: null } })));
  assert.equal((await read('not-a-hash', 1, null)).none, true);
  assert.equal(sent.length, 0, 'not a hash: nothing sent');
  // (REV 131: no video selected yet on the same route is Stremio's player still loading this episode: waited for, then
  // "pending" to be asked again, and nothing sent meanwhile)
  ({ read, sent, now } = gaps(() => ({ selected: null })));
  const t2 = now(), none = await read(HASH, 1, null);
  assert.equal(none.pending, true);
  assert.equal(none.none, undefined);
  assert.ok(now() - t2 < 9800);
  assert.equal(sent.length, 0);
});

test("skip gaps: times the core already has come back without sending anything; a hash is sent once at most", { skip }, async () => {
  let { read, sent } = gaps(() => ({ selected: {}, introOutro: { intro: null, outro: 900000 } }));
  assert.equal((await read(null, null, null)).outro, 900);
  assert.equal((await read(HASH, 1, null)).outro, 900);
  assert.equal(sent.length, 0, 'nothing sent when the core has its answer');
  ({ read, sent } = gaps((n) => (n < 4 ? { selected: {} } : { selected: {}, introOutro: { intro: { from: 0, to: 30000 }, outro: null } })));
  assert.deepEqual(JSON.parse(JSON.stringify(await read(HASH, 1, null))), { intro: { start: 0, end: 30 } });
  assert.equal(sent.length, 1, 'the hash once, however long it waits');
  ({ read, sent } = gaps((n) => (n < 2 ? { selected: {} } : { selected: {}, introOutro: { intro: null, outro: 600000 } })));
  assert.equal((await read(null, null, null)).outro, 600);
  assert.equal(sent.length, 0, 'no hash, nothing sent');
});

test('skip gaps: a hash the core is slow to take is waited for by the next ask, never sent twice (REV 122)', { skip }, async () => {
  const slow = gaps(() => ({ selected: {} }), false, false, 9000);
  assert.equal((await slow.read(HASH, 1, null)).unsent, true);
  assert.deepEqual(JSON.parse(JSON.stringify(await slow.read(HASH, 1, null))), { pending: true });
  assert.equal(slow.sent.length, 1);
});

test("skip gaps: a core that can't say is a failure too, and each hash goes once however the asks come", { skip }, async () => {
  const broken = gaps(() => { throw new Error('gone'); });
  await assert.rejects(broken.read(HASH, 1, null), /Stremio didn't answer/);
  const other = '0123456789abcdef', slow = gaps(() => ({ selected: {} }), false, false, 0);
  await Promise.all([slow.read(HASH, 1, null), slow.read(other, 1, null)]);
  await slow.read(HASH, 1, null);
  assert.equal(slow.sent.length, 2);
});

test("skip gaps: a hash the core never takes nor refuses is a failure from the second ask on", { skip }, async () => {
  const never = gaps(() => ({ selected: {} }), false, false, 60000);
  assert.equal((await never.read(HASH, 1, null)).unsent, true);
  await assert.rejects(never.read(HASH, 1, null), /Stremio didn't answer/);
  assert.equal(never.sent.length, 1);
});

test('skip gaps stops when the route or the selected episode changes', { skip }, async () => {
  const changed = gaps((_, __, location) => {
    location.hash = '#/player/b';
    return { selected: {}, introOutro: { outro: 900000 } };
  });
  assert.equal((await changed.read(HASH, 1, 'old.mkv')).none, true);
  // (REV 131: the same route with Stremio's player still on another episode is it moving on, as after Next: waited
  // for within the 8 s and "pending", never "none", and that episode is never handed this one's hash)
  const next = gaps((n, sent) => ({
    selected: { streamRequest: { path: { id: 'tt1:1:2' } } },
    introOutro: n > 0 || sent.length ? { outro: 900000 } : undefined,
  }));
  const t0 = next.now(), r = await next.read(HASH, 1, 'old.mkv');
  assert.equal(r.pending, true);
  assert.equal(r.none, undefined);
  assert.ok(next.now() - t0 < 9800);
  assert.deepEqual(next.sent, []);
});

test('skip gaps waits for Stremio\'s player to move on to this episode, then sends the hash and reads its times (REV 131)', { skip }, async () => {
  const settling = gaps((n, sent) => (n < 2
    ? { selected: n === 0 ? null : { streamRequest: { path: { id: 'tt1:1:0' } } }, introOutro: { outro: 1200000 } }
    : { selected: {}, ...(sent.length ? { introOutro: { intro: null, outro: 900000 } } : {}) }));
  const r = await settling.read(HASH, 1, 'ep.mkv');
  assert.equal(r.outro, 900, 'the last episode\'s credits are never taken for this one');
  assert.equal(settling.sent.length, 1);
  assert.equal(settling.sent[0].args.args.videoParams.hash, HASH);
});

test('skip gaps from a previous playback cannot send a hash into a same-route replay', { skip }, async () => {
  let finish;
  const oldPlayer = new Promise(resolve => { finish = resolve; });
  const { sent, reload, read } = gaps((n, sent) => n === 0 ? oldPlayer : {
    selected: {}, ...(sent.length ? { introOutro: { outro: 900000 } } : {}),
  });
  const old = read('0123456789abcdef', 1, null);
  reload();
  finish({ selected: {} });
  assert.equal((await old).none, true);
  assert.equal((await read(HASH, 1, null)).outro, 900);
  assert.deepEqual(sent.map(a => a.args.args.videoParams.hash), [HASH]);
});

test('skip hash requests only send the stream headers to its own origin', { skip: !engineFile || !existsSync(engineFile) }, () => {
  const skipCode = readFileSync(join(android, 'tv/app/src/main/java/com/notdxbi/dxbi/tv/playback/VeraSkipGaps.kt'), 'utf8');
  assert.match(skipCode, /VeraHttp\.sameOriginGet\(/);
  const httpCode = readFileSync(join(android, 'tv/app/src/main/java/com/notdxbi/dxbi/tv/diagnostics/VeraHttp.kt'), 'utf8');
  assert.match(httpCode, /val origin = startUrl\.toHttpUrlOrNull\(\)/);
  assert.match(httpCode, /followRedirects\(false\)/);
  assert.match(httpCode, /if \(cur\.scheme == origin\.scheme && cur\.host\.equals\(origin\.host, ignoreCase = true\) && cur\.port == origin\.port\) \{\s+headers\.forEach/);
});

test("the phone bridge checks for cancellation before treating an exception as a failed reply", { skip: !engineFile }, () => {
  const code = readFileSync(join(android, 'tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/Stremio.kt'), 'utf8');
  const ask = code.slice(code.indexOf('private suspend fun ask('), code.indexOf('private suspend fun dx('));
  assert.match(ask.replace(/^\s*\/\/.*$/gm, ''), /catch \(e: Exception\) \{\s+currentCoroutineContext\(\)\.ensureActive\(\)/);
});

test("the phone's skip hash checks the range's start and end before reading", { skip: !engineFile }, () => {
  const code = readFileSync(join(android, 'tv/app/src/main/java/com/notdxbi/dxbi/tv/playback/VeraSkipGaps.kt'), 'utf8');
  assert.match(code, /val range = c\.header\("Content-Range"\) \?: return@use null/);
  assert.match(code, /if \(!range\.substringBefore\('\/'\)\.equals\("bytes \$from-\$end", ignoreCase = true\)\) return@use null/);
});

function builtSearch(ctx) {
  const a = source.indexOf('  const veraWatch = {');
  const b = source.indexOf('/* VERA:END vera/sync/share.js */', a);
  assert.ok(a >= 0 && b > a);
  return vm.runInNewContext(source.slice(a, b) + '\nveraSearch', withAccountGlobals(ctx));
}

test("Not interested and Undo set the same state even when another device did it first", { skip }, () => {
  const start = source.indexOf("\n    hidden() {");
  const end = source.indexOf("\n    // Titles a parent", start);
  const hide = source.indexOf("\n      veraHide(");
  const hideEnd = source.indexOf("\n      },", hide);
  assert.ok(start >= 0 && end > start && hide >= 0 && hideEnd > hide);
  const stored = new Map();
  let writes = 0;
  const phone = vm.runInNewContext(
    "const restrict = { apply() {}," + source.slice(start, end) + "}; ({" + source.slice(hide, hideEnd + "\n      },".length) + "})",
    {
      viewers: { key: k => "pA:" + k },
      store: { get: k => stored.get(k), set: (k, v) => { writes++; stored.set(k, v); } },
    },
  );
  const plain = value => JSON.parse(JSON.stringify(value));
  const args = ["movie", "tt1", "One", "one.jpg"];
  assert.equal(phone.veraHide(...args).hidden, true);
  assert.equal(phone.veraHide(...args, true).hidden, true);
  assert.equal(writes, 1);
  assert.equal(phone.veraHide(...args).hidden, false);
  assert.equal(phone.veraHide(...args, false).hidden, false);
  assert.equal(writes, 2);
  assert.equal(phone.veraHide(...args, true).hidden, true);
  assert.deepEqual(plain(stored.get("pA:hidden")), [{ key: "movie:tt1", type: "movie", id: "tt1", name: "One", poster: "one.jpg" }]);
  assert.equal(phone.veraHide(...args, false).hidden, false);
  assert.deepEqual(plain(stored.get("pA:hidden")), []);
  assert.equal(writes, 4);
});

test("Remove from row (the plugin's dismiss) changes only the profile that held the card", { skip }, async () => {
  const plain = value => JSON.parse(JSON.stringify(value));
  const run = async ({ viewer, on = "A", selected = "pA", switchAfter = 0, switchWhileReading = false }) => {
    const sent = [];
    let now = { viewer: on, selected };
    const ctx = {
      URL, Date, Math, JSON, Promise, settings: {}, store: { get: (k, d) => d, set() {} },
      viewers: { key: (k) => k, current: () => ({ id: now.viewer, stremioId: now.viewer === "A" ? "pA" : "pB" }) },
      core: () => ({
        getState: async () => {
          const answer = { userProfiles: [{ _id: "pA", selected: now.selected === "pA" }, { _id: "pB", selected: now.selected === "pB" }] };
          if (switchWhileReading) now = { viewer: "B", selected: now.selected };
          return answer;
        },
        dispatch: async (m) => { sent.push(m.args.action); if (sent.length === switchAfter) now = { viewer: "B", selected: "pB" }; },
      }),
    };
    const p = builtSearch(ctx);
    return plain({ answer: await p.dismiss("tt1", viewer), sent });
  };
  assert.deepEqual(await run({ viewer: "A" }), { answer: { ok: true }, sent: ["RewindLibraryItem", "DismissNotificationItem"] });
  assert.deepEqual(await run({ viewer: "A", on: "B", selected: "pB" }), { answer: { ok: false }, sent: [] });
  assert.deepEqual(await run({ viewer: "A", selected: "pB" }), { answer: { ok: false }, sent: [] });
  assert.deepEqual(await run({ viewer: "A", switchAfter: 1 }), { answer: { ok: false }, sent: ["RewindLibraryItem"] });
  assert.deepEqual(await run({ viewer: "A", switchWhileReading: true }), { answer: { ok: false }, sent: [] });
});

test("A mixed library asks Stremio to sync once the profile's first pull ends", { skip }, async () => {
  const plain = value => JSON.parse(JSON.stringify(value));
  const saved = {
    library_recent: { uid: "pA", items: { tt2: {} } },
    library: { uid: "pB", items: { tt1: { watched: true } } },
  };
  const sent = [];
  const p = builtSearch({
    viewers: { current: () => ({ id: "A", stremioId: "pA" }) },
    localStorage: { getItem: key => JSON.stringify(saved[key]) },
    veraStremio: { on: () => true, dispatch: (field, args) => { sent.push([field, args.action]); return true; } },
    viewerLibrary: {
      raw: uid => Object.entries(saved.library.uid === uid ? saved.library.items : {}),
      mine: () => true,
      on: () => false,
    },
  });
  p.libraryHeard({ event: "ProfileSwitched", args: { uid: "pA" } });
  assert.deepEqual(plain(await p.marks(["tt1"])), { marks: {}, loading: true });
  assert.deepEqual(sent, []);
  p.libraryHeard({ event: "Error", args: { source: { event: "LibraryItemsPulledFromAPI", args: { uid: "pA" } } } });
  assert.deepEqual(plain(await p.marks(["tt1"])), { marks: {}, loading: true });
  assert.deepEqual(plain(await p.marks(["tt1"])), { marks: {}, loading: true });
  assert.deepEqual(sent, [["Ctx", "SyncLibraryWithAPI"]]);
  saved.library = { uid: "pA", items: { tt1: { state: { timesWatched: 1 } } } };
  assert.deepEqual(plain(await p.marks(["tt1"])), { marks: { tt1: { watched: true, inList: true } } });
});

test("cold-start phone.veraChooseViewer hydrates veraStremio before switching and native account watch keys on parent account ID", { skip: !engineFile }, async () => {
  const plugin = readFileSync(join(android, 'dxbi.plugin.js'), 'utf8');
  const start = plugin.indexOf('async veraChooseViewer(id, pin) {');
  const end = plugin.indexOf('veraSkipGaps:', start);
  assert.ok(start > 0 && end > start, 'found phone.veraChooseViewer in dxbi.plugin.js');
  const body = plugin.slice(start, end);
  let readCalls = 0;
  let switchedTo = null;
  let localSelected = null;
  const veraStremio = {
    readOnce: false,
    profiles: null,
    on() { return !!this.profiles; },
    async read() {
      readCalls++;
      this.readOnce = true;
      this.profiles = [{ _id: 'p1', selected: true }, { _id: 'p2', selected: false }];
    },
    locked() { return false; },
    async switchTo(id) { switchedTo = id; return true; },
  };
  const viewers = {
    list: () => ({ list: [{ id: 'p1', name: 'Main' }, { id: 'p2', name: 'Sub' }], current: 'p1' }),
    current: () => ({ id: 'p1', name: 'Main' }),
    select: (id) => { localSelected = id; },
    pinLocked: () => false,
    stremioLockedAway: () => false,
    markOpened: () => {},
  };
  const phone = vm.runInNewContext(`({ ${body} })`, {
    veraStremio,
    viewers,
    parentPin: { isSet: () => false, mark: () => ({ epoch: 0, id: "a" }), still: () => true },
    store: { get: () => null },
  });
  const res = await phone.veraChooseViewer('p2', null);
  assert.deepEqual({ ...res }, { ok: true });
  assert.equal(readCalls, 1, 'hydrated veraStremio.read() once on cold start');
  assert.equal(switchedTo, 'p2', 'routed through Stremio SwitchProfile instead of local viewers.select');
  assert.equal(localSelected, null, 'did not fall through to local viewer switch');

  const modelsKt = readFileSync(join(android, 'tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/Models.kt'), 'utf8');
  assert.match(modelsKt, /accountId = it\.text\("veraShareAccount"\)/);
  assert.match(modelsKt, /val accountKey: String get\(\) = if \(!signedIn\) "" else accountId\?\.takeIf \{ it\.isNotEmpty\(\) \} \?: email\.orEmpty\(\)/);
  const stremioKt = readFileSync(join(android, 'tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/Stremio.kt'), 'utf8');
  assert.match(stremioKt, /classifyAccountTransition\(prev, a, fromGuest = veraFromGuest\)/);
  assert.match(stremioKt, /veraStartupMatchesAccount\(saved\.optString\("_account"\), account\.value\)/);
  const savedKt = readFileSync(join(android, 'tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/library/VeraSaved.kt'), 'utf8');
  assert.match(savedKt, /private fun currentAccount\(s: Stremio\?\): String\? = s\?\.account\?\.value\?\.accountKey\?\.takeIf \{ it\.isNotEmpty\(\) \}/);
  assert.match(savedKt, /matchesAccount\(recAcct, s\)/);
  const modelsSwift = readFileSync(join(android, 'ios/Dxbi/Engine/Models.swift'), 'utf8');
  assert.match(modelsSwift, /accountId = o\.text\("veraShareAccount"\)/);
  assert.match(modelsSwift, /var accountKey: String/);
  const stremioSwift = readStremioSwift(android);
  assert.match(stremioSwift, /let nextKey = nextAccount\?\.accountKey \?\? ""/);
  assert.match(stremioSwift, /let upgradingKey = !prevHasId && !prevKey\.isEmpty && nextHasId/);
});
