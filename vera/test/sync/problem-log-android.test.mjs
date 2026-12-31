import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { runInNewContext } from "node:vm";
import { createHostAdapter } from "../../bridge/host.js";
import { veraTraitsOf } from "../../picker/core.js";
import { playbackBindings } from "../playback-vm.mjs";
import { repoRoot as _veraRepoRoot } from "../repo.mjs";

const root = (process.env.VERA_ANDROID_BUILD || _veraRepoRoot);
describe("Android problem log", { skip: !root && "VERA_ANDROID_BUILD not set" }, () => {
  const read = path => readFileSync(resolve(root, "tv/app/src", path), "utf8");
  const main = file => read("main/java/com/notdxbi/dxbi/tv/" + file);
  const page = () => read("main/assets/dxbi-tv.js");

  test("pre-sign-in native entries are claimed before the bridge drains", () => {
    const crash = main("diagnostics/VeraCrashLog.kt");
    assert.match(crash, /fun current\(context: Context, account: String\)[\s\S]*?staged\.claim\(account\)[\s\S]*?write\(context, staged\)/);
  });

  test("native logging checks the switch before scheduling a disk write", () => {
    const crash = main("diagnostics/VeraCrashLog.kt");
    assert.match(crash, /fun record\(context: Context,[\s\S]*?if \(!enabled\(context\)\) return[\s\S]*?io\.execute/);
    assert.match(crash, /private fun recordNow\([\s\S]*?if \(!enabled\(context\)\) return/);
    assert.match(crash, /val revision = generation[\s\S]*?if \(revision != generation\) return/);
    assert.match(crash, /fun saveSwitch\([\s\S]*?if \(!enabled\(context\)\) \{\s*generation\+\+/);
    assert.match(main("Bridge.kt"), /if \(plugin == "dxbi" && key == "veraProblemLog"\) VeraCrashLog\.saveSwitch/);
  });

  test("the Home deadline starts before the board dispatch can hang", () => {
    const engine = read("main/assets/dxbi-engine.js");
    const load = engine.slice(engine.indexOf("    async load("), engine.indexOf("    async unload("));
    const deadline = load.indexOf('if (field === "board") veraStartHomeLog();');
    assert.ok(deadline >= 0 && deadline < load.indexOf("await core().dispatch"));
  });

  // (Android 7 can't say whether the page's process crashed: didCrash() is Android 8's)
  test("installs before provider and activity startup and logs a renderer crash before recovery", () => {
    assert.match(read("main/AndroidManifest.xml"), /<application\s+android:name="\.VeraApplication"/);
    assert.match(main("MainActivity.kt"), /onRenderProcessGone[^\n]+\n\s*val crashed = Build\.VERSION\.SDK_INT >= Build\.VERSION_CODES\.O && detail\.didCrash\(\)\s*if \(crashed\) VeraCrashLog.record\(this@MainActivity, "crash", "renderer"\)\s*Phone.pageGone\(\)\s*recoverFromCrash/);
    const app = main("VeraApplication.kt");
    assert.match(app, /class VeraApplication : Application\(\)[\s\S]*override fun attachBaseContext[\s\S]*VeraCrashLog.install\(base\)/);
    const crash = main("diagnostics/VeraCrashLog.kt");
    assert.match(crash, /if \(installed\) return/);
    assert.match(crash, /getDefaultUncaughtExceptionHandler\(\)[\s\S]*setDefaultUncaughtExceptionHandler[\s\S]*finally \{\s*previous\?\.uncaughtException/);
    assert.match(crash, /file\.finishWrite\(stream\)/);
    assert.match(crash, /error\.stackTrace\.take\(25\)/);
    assert.match(crash, /val where = try \{ veraCrashWhere\(error\) \} catch \(_: Throwable\) \{ null \}\s*record\(context, "crash", "native", error\.javaClass\.simpleName, site, where = where\)/);
    // (REV 67 review: nothing in collecting the details lets the handler throw)
    assert.match(crash, /\} catch \(_: Throwable\) \{[^}]*\} finally \{\s*previous\?\.uncaughtException/);
    // (REV 67: where it crashed, as file:line places only, never the message)
    assert.match(crash, /joinToString\(" < "\) \{ "\$\{it\.fileName\}:\$\{it\.lineNumber\}" \}/);
    assert.doesNotMatch(crash, /error\.message|getString\("account"/);
    assert.match(crash, /filesDir, "vera-native-problems.json"/);
    assert.match(crash, /staged.acknowledge\(account, id\)/);
    assert.match(main("MainActivity.kt"), /Updates\.checkApp\(this\)/);
    const updates = main("Updates.kt");
    assert.match(updates, /VeraCrashLog\.record\(activity, "update", "noRelease", lastApiError, lastApiCode\)/);
    assert.match(updates, /VeraCrashLog\.record\(activity, "update", "download", e\.javaClass\.simpleName, extractHttpCode\(e\.message\)\)/);
    assert.match(main("Bridge.kt"), /if \(allowed\(token\)\) VeraCrashLog\.acknowledge/);
  });

  // Native queue staging and veraNativeTraits parity are tested directly in Gradle JUnit (VeraCrashLogTest.kt);
  // keep vera/picker/core.js's veraTraitsOf aligned with the shared native-traits fixture here.
  test("veraTraitsOf matches the shared native-traits fixture (paired with VeraCrashLogTest.kt)", () => {
    const fixtures = JSON.parse(readFileSync(new URL("../fixtures/native-traits.json", import.meta.url), "utf8"));
    assert.equal(fixtures.length, 10);
    for (const { sample, traits } of fixtures) {
      assert.equal(veraTraitsOf(sample).join(", "), traits, sample);
    }
  });

  test("the page acknowledges and removes staged crashes and updates only after durable queue acceptance", () => {
    const hook = page().match(/  window\.__veraPendingProblems = \(account\) => \{[\s\S]*?\n  \};/)?.[0];
    assert.ok(hook);
    const window = {}, calls = [], added = [];
    let staged = [{ id: "crash-1", kind: "crash", code: "native", at: 23, firstAt: 19, count: 6 },
      { id: "update-1", kind: "update", code: "check", at: 24, firstAt: 24, count: 1 }];
    const bridge = {
      veraPendingProblems: (token, account) => {
        assert.equal(token, "bridge");
        assert.equal(account, "family");
        return JSON.stringify(staged);
      },
      veraProblemQueued(token, account, id) {
        calls.push([token, account, id]);
        staged = staged.filter(entry => entry.id !== id);
      },
    };
    runInNewContext(hook, { window, native: createHostAdapter(bridge, "bridge").native });
    window.veraLog = { add: () => false };
    window.__veraPendingProblems("family");
    assert.deepEqual(calls, []);
    window.veraLog.add = (kind, code, extra) => {
      added.push([kind, code, extra.at, extra.firstAt, extra.count, extra.nativeId]);
      return true;
    };
    window.__veraPendingProblems("family");
    window.__veraPendingProblems("family");
    assert.deepEqual(added, [["crash", "native", 23, 19, 6, "crash-1"], ["update", "check", 24, 24, 1, "update-1"]]);
    assert.deepEqual(calls, [["bridge", "family", "crash-1"], ["bridge", "family", "update-1"]]);
    assert.deepEqual(staged, []);
  });

  test("replacement playback is decided by the first native frame even without progress ticks", () => {
    // (round 4: a retry's first frame is kept as "played" by the player itself, once, with the retry's id)
    assert.match(main("PlayerActivity.kt"), /override fun onRenderedFirstFrame\(\) \{[\s\S]*?if \(!veraRendered && stream\.optBoolean\("veraLogRetry"\)\) VeraCrashLog\.record\(this@PlayerActivity, "player", "played", null, null,[\s\S]*?stream\.optString\("veraLogAttempt"\)\.ifEmpty \{ null \},\n\s+title = stream\.optString\("veraLogTitle"\)\.ifEmpty \{ null \}, startedUnder = stream\.optString\("veraLogAccount"\)\)\n\s+veraRendered = true/);
    assert.match(main("PlayerActivity.kt"), /PlaybackBus\.closed\(position, duration, ended, error, next, veraPlaybackId, veraFailed, veraRendered, veraLogCode, creditsAt, nextToken, atZero, veraHeard = extras\?\.heard\)/);
    assert.match(main("PlaybackBus.kt"), /\.put\("veraRendered", veraRendered\)/);
    assert.match(page(), /c\.veraFailed, c\.veraRendered, c\.veraLogCode, c\.nextToken \|\| 0, c\.veraTarget, veraOfferOf\(c\), c\.veraNativePlayedMs\)/);
    assert.match(page(), /api\.diagnostics\.logAdd\("player", "trying", \{/);
    const hook = page().match(/  function veraLogPlayerClose\(closing, rendered, failed, code\) \{[\s\S]*?\n  \}/)?.[0];
    assert.ok(hook);
    const logs = [], window = { veraLog: { add: (...args) => logs.push(args) } };
    const close = runInNewContext(hook + "\nveraLogPlayerClose", { ...playbackBindings(window), window });
    const playback = { veraLogRetry: true, veraLogKind: "http", veraRelease: "HEVC" };
    close(playback, true, false, null);
    close(playback, false, false, null);
    close(playback, false, true, 4003);
    close(playback, false, true, null);
    assert.deepEqual(JSON.parse(JSON.stringify(logs)), [
      // (round 4: a retry that showed a picture is logged by the player at its first frame, not here)
      ["player", "closed", { errorCode: null, streamKind: "http", release: "HEVC" }],
      // (round 3: the player kept this failure itself, VeraCrashLog; only the replacement's outcome here)
      ["player", "retryFailed", { errorCode: 4003, streamKind: "http", release: "HEVC" }],
      // (a cast's failure has no player code: logged here)
      ["player", "failed", { errorCode: null, streamKind: "http", release: "HEVC" }],
      ["player", "retryFailed", { errorCode: null, streamKind: "http", release: "HEVC" }],
    ]);
  });

  // (round 3: a failure waited for the player's close, lost when the app closed with the offer open, and a download
  // played without the page was never logged; a crash went to the account signed in before)
  test("the player keeps its failure at once, and native entries go to the account signed in now", () => {
    const player = main("PlayerActivity.kt");
    const onError = player.slice(player.indexOf("override fun onPlayerError(error: PlaybackException) {"), player.indexOf("override fun onVideoSizeChanged"));
    const staged = onError.indexOf('VeraCrashLog.record(this@PlayerActivity, "player", "failed", null, error.errorCode,');
    assert.ok(staged > 0, "staged in onPlayerError");
    assert.ok(staged < onError.indexOf("Phone.offerOtherApp("), "before the offer can open");
    // (round 5: a download's failure is "local")
    assert.match(onError, /stream\.optString\("veraRelease"\)\.ifEmpty \{ null \}, if \(stream\.optString\("offline"\)\.isNotEmpty\(\)\) "local" else if \(torrent\) "torrent" else "http", stream\.optString\("veraLogAttempt"\)\.ifEmpty \{ null \},/);
    // (REV 67: which title, and where in it)
    assert.match(onError, /title = stream\.optString\("veraLogTitle"\)\.ifEmpty \{ null \}, position = \(exo\.currentPosition \/ 1000\)\.toInt\(\)[\s\S]*?startedUnder = stream\.optString\("veraLogAccount"\)[),]/);
    // (round 4: the release's name never reaches the file, only its traits)
    assert.match(main("diagnostics/VeraCrashLog.kt"), /val traits = release\?\.let\(::veraNativeTraits\)\?\.ifEmpty \{ null \}/);
    assert.doesNotMatch(main("diagnostics/VeraCrashLog.kt"), /\.put\("release"/);
    // (round 4: at sign-out the app is told at once; a WebView too old to start is kept)
    assert.match(read("main/assets/dxbi-engine.js"), /async signOut\(\) \{\n\s+\/\/[^\n]*\n\s+try \{ window\.__veraProblemAccount\?\.\(""\); \}/);
    assert.match(main("MainActivity.kt"), /if \(major >= MIN_WEBVIEW\) return true\n[^\n]*\n\s+VeraCrashLog\.record\(this, "crash", "webview", null, major\)/);
    // (round 4: each retry's id)
    assert.match(page(), /playback\.veraLogAttempt = nextHandoff\.veraLogAttempt = api\.diagnostics\.logAttemptId\(\);/);
    // (REV 88: and a playback's numbers, spread first so they can't replace these)
    assert.match(page(), /const \{ kind, code, at, firstAt, count, error, errorCode, id, traits, streamKind, attempt, title, position, length, where(?:, stats)?(?:, version)? \} = entry;/);
    assert.match(page(), /add\(kind, code, \{ (?:\.\.\.\(stats && typeof stats === "object" \? stats : \{\}\), )?at, firstAt, count, error, errorCode, traits, streamKind, attempt, title, position, length, where, profile: "", nativeId: id(?:, version)? \}\)/);
    assert.match(main("Bridge.kt"), /fun veraProblemAccount\(token: String, account: String\) \{\n\s+if \(allowed\(token\)\) VeraCrashLog\.current\(activity, account\)/);
    assert.match(page(), /veraProblemAccount: \(account\) => \{ bridge\.veraProblemAccount\?\.\((?:TOKEN|token), account\); \}/);
    assert.match(page(), /window\.__veraProblemAccount = \(account\) => (?:bridge\.veraProblemAccount\?\.\(TOKEN, account\)|native\.veraProblemAccount\(account\));/);
    assert.match(main("diagnostics/VeraCrashLog.kt"), /fun current\(context: Context, account: String\) \{/);
  });

  // (round 3: the deadline waited on the core with no limit of its own)
  test("the search deadline doesn't wait on a core that stopped answering", () => {
    const engine = read("main/assets/dxbi-engine.js");
    assert.match(engine, /await Promise\.race\(\[core\(\)\.getState\("search"\)\.catch\(\(\) => null\), new Promise\(\(ok\) => setTimeout\(\(\) => ok\(null\), 2000\)\)\]\)/);
    assert.match(engine, /veraSearchProblems\(request, asked \|\| request\.lastState \|\| null, true\);/);
    assert.match(engine, /if \(!timedOut && state\) request\.lastState = state;/);
  });

  test("Home counts stuck rows even with one ready, and logs a hung first read once per load", () => {
    const engine = read("main/assets/dxbi-engine.js");
    const block = engine.match(/  let veraHomeLog;[\s\S]*?(?=  function veraSearchProblems)/)?.[0];
    assert.ok(block);
    const logs = [], timers = new Map(), window = { veraLog: { add: (...args) => logs.push(args) } };
    let seq = 0;
    const { start, update, range } = runInNewContext(block + `({
      start: veraStartHomeLog, update: data => veraReadHomeLog(veraHomeLog, data),
      range: (start, end) => { veraHomeLog.range = { start, end }; },
    })`, { window, setTimeout: (fn, ms) => { timers.set(++seq, { fn, ms }); return seq; },
      clearTimeout: id => timers.delete(id) });
    const rows = (...states) => ({ catalogs: states.map(state => ({ state })) });
    const deadline = () => {
      assert.deepEqual([...timers.values()].map(timer => timer.ms), [30000]);
      [...timers.values()][0].fn();
      assert.equal(timers.size, 0);
    };
    start();
    deadline();
    range(0, 3);
    update(rows("Err", "Err", "Err"));
    start();
    range(0, 4);
    update(rows("Ready", "Err", "Loading", "None", "None"));
    deadline();
    start();
    range(0, 30);
    update(rows(...Array(30).fill("Err"), "None"));
    update(rows(...Array(30).fill("Err"), "None"));
    assert.equal(timers.size, 0);
    start();
    range(0, 2);
    update(rows("Ready", "Loading"));
    update(rows("Ready", "Err", "None"));
    assert.equal(timers.size, 0);
    assert.deepEqual(JSON.parse(JSON.stringify(logs)), [
      ["home", "slow", { seconds: 30 }],
      ["home", "slow", { seconds: 30, addonCount: 2 }],
      ["home", "failed", { addonCount: 30 }],
    ]);
    assert.match(engine, /catch \(err\) \{\s*if \(home && home === veraHomeLog\) veraFinishHomeLog\(home, "failed", \{ error: err\?\.name \}\)/);
  });

  // (round 5: "no list answered" logged while nothing had been asked yet, or for a profile with no lists that search;
  // a search run again after a profile switch logged its errors twice)
  // (REV 85: Stremio's core gives a list that found nothing as an error, EmptyContent: on 2026-11-26 AIOMetadata's
  // empty lists were logged as "Addon error", with no code since the code was read from the wrong place)
  test("a search list that found nothing isn't an addon error", () => {
    const engine = read("main/assets/dxbi-engine.js");
    const fn = engine.slice(engine.indexOf("  function veraSearchProblems(request, state, timedOut) {"), engine.indexOf("  async function veraReadSearch() {"));
    const logs = [];
    const window = { veraLog: { enabled: () => true, add: (...args) => { logs.push(args); return true; } }, __dxbi: { veraViewer: () => "v1" } };
    const run = runInNewContext(fn + "\n(request, state, timedOut) => { veraSearchLatest = request; veraSearchProblems(request, state, timedOut); }", {
      window, loadable: l => (!l ? "None" : l.type), clearTimeout() {}, Date, veraSearchLatest: null,
    });
    const request = () => ({ viewer: "v1", range: { start: 0, end: 20 }, problems: new Set(), started: Date.now(), problemTimer: 7 });
    const row = (name, content) => ({ addon: { manifest: { name } }, type: "movie", content });
    const empty = { type: "Err", content: { type: "EmptyContent" } };
    // (every list answered, some with nothing: nothing to say, not even "no addon answered")
    run(request(), { catalogs: [row("AIOMetadata", empty), row("AIOMetadata", empty), row("Cinemeta", { type: "Ready", content: [] })] }, false);
    run(request(), { catalogs: [row("AIOMetadata", empty), row("Cinemeta", empty)] }, true);
    assert.deepEqual(logs, []);
    // (a real failure: its kind)
    run(request(), { catalogs: [row("AIOMetadata", { type: "Err", content: { type: "Env", content: { code: 1, message: "Failed to fetch" } } }),
      row("Other", { type: "Err", content: { type: "UnexpectedResponse", content: "missing field metas" } })] }, false);
    assert.deepEqual(JSON.parse(JSON.stringify(logs)), [
      ["search", "addon", { addon: "AIOMetadata", errorCode: 1 }],
      ["search", "addon", { addon: "Other", error: "UnexpectedResponse" }],
      ["search", "none", null],
    ]);
    assert.doesNotMatch(JSON.stringify(logs), /Failed to fetch|missing field/);
  });

  test("the search deadline says only what happened", () => {
    const engine = read("main/assets/dxbi-engine.js");
    const fn = engine.slice(engine.indexOf("  function veraSearchProblems(request, state, timedOut) {"), engine.indexOf("  async function veraReadSearch() {"));
    const logs = [], cleared = [];
    const window = { veraLog: { enabled: () => true, add: (...args) => { logs.push(args); return true; } }, __dxbi: { veraViewer: () => "v1" } };
    const run = runInNewContext(fn + "\n(request, state, timedOut) => { veraSearchLatest = request; veraSearchProblems(request, state, timedOut); }", {
      window, loadable: l => (!l ? "None" : l.type), clearTimeout: id => cleared.push(id), Date, veraSearchLatest: null,
    });
    const request = (range) => ({ viewer: "v1", range, problems: new Set(), started: Date.now(), problemTimer: 7 });
    // (still waiting for the profile: nothing asked)
    run(request(null), null, true);
    assert.deepEqual(logs.map(l => l[1]), ["slow"]);
    // (a profile with no lists that search: settled, nothing logged)
    logs.length = 0;
    const none = request({ start: 0, end: 20 });
    run(none, { catalogs: [] }, false);
    run(none, { catalogs: [] }, true);
    assert.deepEqual(logs, []);
    assert.ok(cleared.includes(7));
    // (lists asked, one failed, one still loading at the deadline)
    const asked = request({ start: 0, end: 20 });
    const state = { catalogs: [{ addon: { manifest: { name: "A" } }, type: "movie", content: { type: "Err", content: { type: "Env", content: { code: 3, message: "x" } } } },
      { addon: { manifest: { name: "B" } }, type: "series", content: { type: "Loading" } }] };
    run(asked, state, true);
    run(asked, state, true);
    assert.deepEqual(logs.map(l => l[1]).sort(), ["addon", "none", "slow", "timeout"]);
    // (REV 85: the core's code, from where Stremio's core puts it)
    assert.equal(logs.find(l => l[1] === "addon")[2].errorCode, 3);
    // (the same search run again keeps what it logged)
    // (round 6: its clock starts again, what it logged is kept)
    assert.match(read("main/assets/dxbi-engine.js"), /request\.started = Date\.now\(\);[\s\S]*?request\.problems \|\|= new Set\(\);/);
    // (round 6: a profile switch lets Home's failure count again; only a plain addon name goes in)
    assert.match(read("main/assets/dxbi-engine.js"), /event\.args\.event === "ProfileSwitched" \|\| event\.args\.event === "UserAuthenticated"\) \{\n(?:\s*\/\/[^\n]*\n)?\s+veraResetHomeLog\(\);[\s\S]*?window\.veraLog\?\.tellNative\?\.\(\);/);
    const odd = { catalogs: [{ addon: { manifest: { name: "https://secret.example/key=abc" } }, type: "movie", content: { type: "Err", content: {} } }] };
    logs.length = 0;
    run(request({ start: 0, end: 20 }), odd, true);
    assert.ok(logs.some(l => l[2]?.addon === "an addon") && !JSON.stringify(logs).includes("secret"));
  });

  // (round 5: a file that couldn't be read stopped native logging for good; one write per acknowledged entry, with the
  // page waiting; disk writes on the player's thread; the phone's preview lost why it failed and the note)
  test("the native file recovers, writes off the player's thread, and is acknowledged in one write", () => {
    const log = main("diagnostics/VeraCrashLog.kt");
    assert.match(log, /return try \{\n\s+parse\(raw\.toString\(Charsets\.UTF_8\)\)\n\s+\} catch \(e: Exception\) \{[\s\S]*?file\(context\)\.delete\(\)\n\s+VeraNativeQueue\(\)/);
    assert.match(log, /if \(kind == "crash"\) recordNow\(context, kind, code, error, errorCode, release, streamKind, attempt, owner, now, revision, more\)\n\s+else \{[\s\S]*?io\.execute \{ recordNow\(app,/);
    // (round 7: its account and time taken on the calling thread, before the background write)
    assert.match(log, /val owner = told\n[\s\S]*?val now = System\.currentTimeMillis\(\)\n[^\n]*\n\s+if \(kind == "crash"\)/);
    assert.match(log, /fun current\(context: Context, account: String\) \{[\s\S]*?told = Owner\(account\)/);
    assert.match(log, /fun acknowledgeAll\(context: Context, account: String, ids: List<String>\) \{/);
    assert.match(main("Bridge.kt"), /fun veraProblemsQueued\(token: String, account: String, idsJson: String\) \{[\s\S]*?VeraCrashLog\.acknowledgeAll\(activity, account, ids\.filter \{ it\.isNotEmpty\(\) \}\)/);
    assert.match(page(), /if \(bridge\.veraProblemsQueued\) bridge\.veraProblemsQueued\((?:TOKEN|token), account, JSON\.stringify\((?:queued|ids)\)\);/);
    const phone = read("mobile/java/com/notdxbi/dxbi/tv/phone/ui/ProfileScreen.kt");
    assert.match(phone, /if \(got == null \|\| failed\.isNotEmpty\(\)\) problem = failed\.ifEmpty \{ "Couldn't preview the report\." \}/);
    assert.match(phone, /if \(code == null && preview != null\) TextButton\(modifier = Modifier\.veraPress\(0\.95f, enabled = !sending\), enabled = !sending, onClick = \{ preview = null \}\) \{ Text\("Edit note"/);
    assert.match(page(), /playback\.veraLogKind = nextHandoff\.veraLogKind = torrent \? "torrent" : "http";/);
  });

  test("external fallback records the offer and chooser launch without claiming an app opened", () => {
    const phone = read("mobile/java/com/notdxbi/dxbi/tv/Phone.kt");
    assert.match(phone, /VeraCrashLog\.record\(activity, "player", "offered"\)/);
    assert.match(phone, /activity\.startActivity\(chooser\)\s+VeraCrashLog\.record\(activity, "player", "chooser"\)/);
    assert.doesNotMatch(phone, /Opened the failed stream/);
  });

  test("search only reports errors and timeouts for catalogs in its requested range", () => {
    const engine = read("main/assets/dxbi-engine.js");
    const hook = engine.match(/  function veraSearchProblems\(request, state, timedOut\) \{[\s\S]*?\n  \}/)?.[0];
    assert.ok(hook);
    const logs = [], request = { viewer: "one", range: { start: 0, end: 20 }, problems: new Set(), started: Date.now() - 11000 };
    const window = { veraLog: { enabled: () => true, add: (...args) => (logs.push(args), true) }, __dxbi: { veraViewer: () => "one" } };
    const check = runInNewContext(hook + "\nveraSearchProblems", { window, veraSearchLatest: request, loadable: c => c?.type || "None", clearTimeout });
    const bad = { type: "movie", id: "test", addon: { manifest: { name: "Sample" } }, content: { type: "Err", content: { type: "Env", content: { code: 12, message: "network error" } } } };
    const waiting = { ...bad, content: { type: "Loading" } };
    const ready = { ...waiting, content: { type: "Ready" } };
    const untouched = { ...waiting, addon: { manifest: { name: "Unrequested" } }, content: { type: "None" } };
    check(request, { catalogs: [bad, waiting, ...Array(18).fill(ready), untouched] }, true);
    check(request, { catalogs: [bad, ...Array(19).fill(ready), untouched] }, false);
    assert.deepEqual(JSON.parse(JSON.stringify(logs.slice(0, 3))), [
      ["search", "addon", { addon: "Sample", errorCode: 12 }],
      ["search", "timeout", { addon: "Sample", seconds: 10 }],
      ["search", "slow", { seconds: 10 }],
    ]);
    assert.equal(logs.length, 4);
    assert.equal(logs[3][1], "settled");
    assert.doesNotMatch(JSON.stringify(logs), /Unrequested|network error/);
    assert.match(engine, /request\.range = \{ start: 0, end: 20 \};\s*await ops\.loadRange\(\{ field: "search", \.\.\.request.range \}\)/);
  });

  test("phone and TV show the warning and preview before sending the redacted note", () => {
    const phone = read("mobile/java/com/notdxbi/dxbi/tv/phone/ui/ProfileScreen.kt");
    assert.match(phone, /OutlinedTextField\(value = text,[\s\S]*?\n\s*Text\("Don't include passwords or keys\. Sent to your configured sync server if remote logging is enabled\."/);
    assert.match(phone, /veraReportPreview\(text, veraDraftId\)[\s\S]*stremio\.report\(text, draft\.optString\("draftId"\)\)/);
    assert.match(read("main/java/com/notdxbi/dxbi/tv/phone/Stremio.kt"), /suspend fun report\(description: String, draftId: String = ""\)[\s\S]*?JSONArray\(\)\.put\(description\)\.put\(draftId\)/);
    // (round 6: the TV goes back to the note, kept, and the dialog keeps one draft)
    assert.match(page(), /const preview = await dx\.report\.preview\(note, draftId\)[\s\S]*if \(preview\.failed\) \{ toast\(preview\.failed, 6000\); return; \}[\s\S]*buttons: \["Send report", "Edit note", "Cancel"\][\s\S]*if \(choice === 1\) \{[\s\S]*input: note,[\s\S]*continue;[\s\S]*dx\.report\.send\(note, draftId\)/);
    assert.match(page(), /inputHint: "Don't include passwords or keys\. Sent to your configured sync server if remote logging is enabled\."/);
    // (round 6: the close keeps a retry's id and kind for a page rebuilt from it; an audio-only retry plays)
    assert.match(main("PlaybackBus.kt"), /\.put\("veraLogAttempt", stream\.optString\("veraLogAttempt"\)\)\n\s+\.put\("veraLogKind", stream\.optString\("veraLogKind"\)\)/);
    assert.match(main("PlayerActivity.kt"), /override fun onIsPlayingChanged\(isPlaying: Boolean\) \{\n[^\n]*\n\s+if \(isPlaying && !veraRendered && exo\.videoFormat == null && exo\.currentTracks\.groups\.none \{ it\.type == C\.TRACK_TYPE_VIDEO \} && stream\.optBoolean\("veraLogRetry"\)\) onRenderedFirstFrame\(\)/); // (REV 131: no video track at all, not one this device can't decode)
  });
});
