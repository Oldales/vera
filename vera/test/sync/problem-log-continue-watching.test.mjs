// Formerly vera/test/rev67-android.test.mjs (REV 67)
// REV 67 on the phone: a check that Continue Watching shows the title just watched (and Home's row read again), what
// changed a title's place, the title and place of a failed stream, and a crash's place in the code. Needs the Android
// build (VERA_ANDROID_BUILD, vera/mobile.mjs); the shared words are in rev67.test.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { runInNewContext } from "node:vm";
import { createPlaybackSession } from "../../bridge/playback-session.js";
import { createPluginAdapter } from "../../bridge/plugin-adapter.js";
import { createRetryCloseController } from "../../bridge/playback/retry-close.js";
import { playbackBindings } from "../playback-vm.mjs";
import { repoRoot as _veraRepoRoot } from "../repo.mjs";
import { createCoreHub } from "../../bridge/core-hub.js";

const root = (process.env.VERA_ANDROID_BUILD || _veraRepoRoot);
describe("REV 67: the phone's problem log and Continue Watching", { skip: !root && "VERA_ANDROID_BUILD not set" }, () => {
  const read = path => readFileSync(resolve(root, "tv/app/src", path), "utf8");
  const page = () => read("main/assets/dxbi-tv.js");
  const engine = () => read("main/assets/dxbi-engine.js");
  const crashLog = () => read("main/java/com/notdxbi/dxbi/tv/diagnostics/VeraCrashLog.kt");
  const plugin = () => readFileSync(resolve(root, "dxbi.plugin.js"), "utf8");
  const between = (text, from, to) => {
    const a = text.indexOf(from), b = text.indexOf(to, a + from.length);
    assert.ok(a >= 0 && b > a, `${from.trim()} … ${to.trim()}`);
    return text.slice(a, b);
  };

  // The page's check, run with a fake core, engine, library and log. fixedBy: Stremio's core has the title from that
  // read on (Infinity: never); veraRepush changes nothing in the core, it only resends what the core has. row: what
  // the engine's own view makes of a read that has the title (null: Vera's filters leave it out); verdict: the
  // filter's verdict for it (null: still being decided)
  function sandbox({ inCore = false, item, uid = "p1", viewer = "v1", fixedBy = Infinity, switchOnRead = 0,
    row = { id: "tt3513498", videoId: "tt3513498" }, verdict = false, logOn = true, account = "a1", switchAccountOnRead = 0, noAnswer = false }) {
    const logs = [], repushed = [], timers = [];
    let reads = 0, current = viewer, signedIn = account;
    const library = JSON.stringify({ uid, items: item ? { [item._id]: item } : {} });
    const has = () => inCore || reads >= fixedBy;
    const win = {
      localStorage: { getItem: (k) => (k === "library_recent" ? library : null) },
      veraLog: { add: (...a) => logs.push(a), enabled: () => logOn, account: () => signedIn,
        libraryState: (i) => (i ? (i.state?.timesWatched > 0 && !(i.state?.timeOffset > 0) ? "watched" : i.state?.timeOffset > 0 ? "hidden" : "no place saved") : "not in library") },
      __dxbi: { veraViewer: () => current },
      __dxbiEngine: {
        veraRepush: (f) => { repushed.push(f); },
        veraViewOf: (field, state) => ({ items: state.items.length && row ? [row] : [] }),
        veraVerdict: () => verdict,
      },
      core: { getState: async (field) => {
        if (field === "ctx") return { profile: { auth: { user: { _id: uid } } } };
        reads++;
        if (reads === switchOnRead) current = "v2";
        if (reads === switchAccountOnRead) signedIn = "a2";
        if (noAnswer) return null;
        return { items: has() ? [{ _id: "tt3513498", type: "movie" }] : [] };
      } },
    };
    const { veraContinueCheck } = createRetryCloseController({
      tv: {}, native: {}, api: createPluginAdapter({ win }), session: createPlaybackSession(),
      core: () => win.core, dispatch() {}, playerState: async () => ({}),
      note() {}, toast() {}, isPhone: true, stopPartyPoll() {}, discardNextRoute() {},
      startHandoff() {}, nextLink: () => null, isAiredNext: () => false,
      loc: { hash: "#/board" }, hist: { back() {} }, nav: { onLine: true }, win,
    });
    const run = async () => {
      const realSetTimeout = globalThis.setTimeout;
      globalThis.setTimeout = (fn, ms) => timers.push({ fn, ms });
      try {
        while (timers.length) { await timers.shift().fn(); await new Promise(r => setImmediate(r)); }
      } finally {
        globalThis.setTimeout = realSetTimeout;
      }
    };
    const close = (closing, time, duration, { ended = false, error = null, next = false } = {}) => {
      const realSetTimeout = globalThis.setTimeout;
      globalThis.setTimeout = (fn, ms) => timers.push({ fn, ms });
      try {
        return veraContinueCheck(closing, time, duration, ended, error, next);
      } finally {
        globalThis.setTimeout = realSetTimeout;
      }
    };
    return { close, logs, repushed, run, timers };
  }
  const closing = { veraLogTitle: "tt3513498", veraTitle: "tt3513498", viewer: "v1", veraLogAccount: "a1", veraPlayedMs: 600000 };
  const lego = { _id: "tt3513498", removed: true, temp: true, state: { timeOffset: 3155869, duration: 6429472 } };
  const plainLogs = logs => logs.map(([k, c, d]) => [k, c, JSON.parse(JSON.stringify(d))]);
  const kinds = logs => logs.map(([k, c, d]) => k + "." + c + (d?.state ? " " + d.state : ""));

  test("shown: nothing logged (an ordinary viewing isn't logged at all)", async () => {
    const s = sandbox({ inCore: true });
    s.close(closing, 3155869, 6429472, { error: "network" });
    assert.equal(s.timers[0].ms, 10000);
    await s.run();
    assert.equal(s.logs.length, 0);
  });

  test("the title missing from Continue Watching is logged with what the library said of it, and read again", async () => {
    const s = sandbox({ item: lego });
    s.close(closing, 3155869, 6429472, { error: "network" });
    await s.run();
    assert.deepEqual(plainLogs(s.logs), [["home", "missing", { title: "tt3513498", state: "hidden", account: "a1", position: 3156, length: 6429 }]]);
    assert.deepEqual(JSON.parse(JSON.stringify(s.repushed)), [["continue_watching_preview"]]);
  });

  test("a miss that Stremio's core has a few seconds later says so", async () => {
    const s = sandbox({ item: lego, fixedBy: 2 });
    s.close(closing, 3155869, 6429472);
    await s.run();
    assert.deepEqual(kinds(s.logs), ["home.missing hidden", "library.refreshed"]);
  });

  test("what the app is sent counts: left out by Vera's filters, or resuming another episode", async () => {
    const filtered = sandbox({ inCore: true, item: lego, row: null, verdict: false });
    filtered.close(closing, 3155869, 6429472);
    await filtered.run();
    assert.deepEqual(kinds(filtered.logs), ["home.missing filtered"]);
    const show = { ...closing, veraTitle: "tt3513498", veraLogTitle: "tt3513498:2:4" };
    const other = sandbox({ inCore: true, row: { id: "tt3513498", videoId: "tt3513498:2:3" } });
    other.close(show, 1200000, 2900000);
    await other.run();
    assert.deepEqual(kinds(other.logs), ["home.missing other episode"]);
    const right = sandbox({ inCore: true, row: { id: "tt3513498", videoId: "tt3513498:2:4" } });
    right.close(show, 1200000, 2900000);
    await right.run();
    assert.equal(right.logs.length, 0);
  });

  // (REV 67 review, round 3: what can't be told isn't logged either way)
  test("can't tell: a filter's verdict still pending, or a series row that names no episode", async () => {
    const pending = sandbox({ inCore: true, row: null, verdict: null });
    pending.close(closing, 3155869, 6429472);
    await pending.run();
    assert.equal(pending.logs.length, 0);
    const noEpisode = sandbox({ inCore: true, row: { id: "tt3513498", videoId: null } });
    noEpisode.close({ ...closing, veraLogTitle: "tt3513498:2:4" }, 1200000, 2900000);
    await noEpisode.run();
    assert.equal(noEpisode.logs.length, 0);
  });

  // (REV 67 review, round 4: another account's viewer can have the same id)
  test("another account signed in while Stremio answers, no answer from Stremio, Up next, or a minute not really played: nothing", async () => {
    const acct = sandbox({ item: lego, switchAccountOnRead: 1 });
    acct.close(closing, 3155869, 6429472);
    await acct.run();
    assert.equal(acct.logs.length, 0);
    const silent = sandbox({ item: lego, noAnswer: true });
    silent.close(closing, 3155869, 6429472);
    await silent.run();
    assert.equal(silent.logs.length, 0);
    const upNext = sandbox({ item: lego });
    upNext.close(closing, 3155869, 6429472, { next: true });
    assert.equal(upNext.timers.length, 0);
    // (a close with no account recorded at its start, as an older one: checked by its viewer alone)
    const older = sandbox({ item: lego });
    older.close({ ...closing, veraLogAccount: undefined }, 3155869, 6429472);
    await older.run();
    assert.deepEqual(kinds(older.logs), ["home.missing hidden"]);
    const resumed = sandbox({ item: lego });
    resumed.close({ ...closing, veraPlayedMs: 5000 }, 3155869, 6429472);
    assert.equal(resumed.timers.length, 0, "5 s played from a resume at 52 min");
    // (round 5: played time unknown, a playback started signed out, or no library to read: no false word)
    const unknown = sandbox({ item: lego });
    unknown.close({ ...closing, veraPlayedMs: undefined }, 3155869, 6429472);
    assert.equal(unknown.timers.length, 0, "played time unknown: not checked");
    const signedOut = sandbox({ item: lego });
    signedOut.close({ ...closing, veraLogAccount: "" }, 3155869, 6429472);
    await signedOut.run();
    assert.equal(signedOut.logs.length, 0, "started signed out: nothing under the account signed in now");
  });

  test("another viewer by the close, or while Stremio answers the check; or the log off: nothing", async () => {
    const other = sandbox({ item: lego, viewer: "v2" });
    other.close(closing, 3155869, 6429472);
    await other.run();
    assert.equal(other.logs.length + other.timers.length, 0);
    const s = sandbox({ item: lego, switchOnRead: 1 });
    s.close(closing, 3155869, 6429472);
    await s.run();
    assert.equal(s.logs.length, 0);
    const off = sandbox({ item: lego, logOn: false });
    off.close(closing, 3155869, 6429472);
    assert.equal(off.timers.length, 0, "no reads at all with the log off");
  });

  test("finished (to the end, past 90% or into the credits) or under a minute: no check", async () => {
    for (const [what, time, extra, opts] of [["ended", 6400000, {}, { ended: true }], ["past 90%", 6000000, {}, {}],
      ["in the credits", 6100000, { creditsAt: 6050 }, {}], ["under a minute", 30000, { veraPlayedMs: 30000 }, {}]]) {
      const s = sandbox({ item: lego });
      s.close({ ...closing, ...extra }, time, 6429472, opts);
      assert.equal(s.timers.length, 0, what);
    }
    // (past 90% but closed by an error isn't finished: checked)
    const s = sandbox({ item: lego });
    s.close(closing, 6000000, 6429472, { error: "network" });
    assert.equal(s.timers.length, 1);
  });

  // (REV 67 review, round 3: decided where the close has decided)
  test("the check is scheduled after the close has settled on no other stream and no Quality switch", () => {
    const close = between(page(), "  async function closeHandoff(", "\n  return {");
    const check = close.indexOf("veraContinueCheck(closing, timeMs, durationMs, ended, error, next);");
    assert.ok(check > close.indexOf("if (qr.veraTo &&"), "after the move to another stream returns");
    assert.ok(check < close.indexOf("const finished = !veraSwitch && veraFinished("), "before the close marks a finished one watched");
    assert.ok(close.includes("veraContinueCheck(closing, timeMs, durationMs, ended, error, next);"));
    assert.match(close, /if \(PHONE && logPlayback && typeof setTimeout === "function"\) setTimeout\(\(\) => api\.engine\.repush\(\["continue_watching_preview"\]\), 1500\);/);
    assert.doesNotMatch(page(), /veraLog\?\.add\("player", "(?:stopped|ended)"/, "an ordinary viewing isn't logged");
  });

  test("a close after a switch isn't logged as the new viewer's", () => {
    const hook = between(page(), "  function veraLogPlayerClose(", "  // Step 1 of closeHandoff:");
    const logs = [], window = { veraLog: { add: (...a) => logs.push(a) }, __dxbi: { veraViewer: () => "v2" } };
    runInNewContext(hook + "\nveraLogPlayerClose({ viewer: 'v1', veraLogRetry: true, veraLogTitle: 'tt1' }, false, true, 4003);", { ...playbackBindings(window), window, Number });
    assert.equal(logs.length, 0);
  });

  // (REV 67 review, rounds 3 and 4: run on the engine's own ops)
  function engineOps({ open = "tt0903747", answer = true } = {}) {
    const e = engine();
    const helpers = between(e, "  function veraOwner()", "  const engine = (window.__dxbiEngine = {");
    const methods = between(e, "    async watched({ value, viewer }) {", "    async addonInstall({");
    const state = { viewer: "v1", account: "a1", open, sent: [], logs: [], timers: [] };
    const core = () => ({
      getState: () => answer ? Promise.resolve({ metaItem: { content: { type: "Ready", content: { id: state.open, videos: [{ id: "tt0903747:2:4", season: 2, episode: 4 }] } } } }) : new Promise(() => {}),
      dispatch: async (a) => { state.sent.push(a.args.action); state.after?.(); },
    });
    const ctx = { window: { __dxbi: { veraViewer: () => state.viewer }, veraLog: { add: (...a) => state.logs.push(a), account: () => state.account } },
      core, push: () => {}, markProfile: { wait: async () => {}, settled: () => true }, Promise, setTimeout: (f, ms) => { state.timers.push({ f, ms }); return 1; } };
    runInNewContext(helpers + "\nthis.ops = {\n" + methods + "\n};", ctx);
    return { ops: ctx.ops, state, flush: () => new Promise(r => setImmediate(r)) };
  }

  test("a mark or a removal made before a switch of viewer or account isn't logged as the new one's", async () => {
    for (const change of [(st) => { st.viewer = "v2"; }, (st) => { st.account = "a2"; }]) {
      for (const run of [(o) => o.videoWatched({ id: "tt0903747:2:4", value: true }), (o) => o.watched({ value: true }), (o) => o.dismiss({ id: "tt0903747" })]) {
        const { ops, state, flush } = engineOps();
        state.after = () => change(state);
        await run(ops);
        await flush();
        assert.equal(state.logs.length, 0);
      }
    }
    // (and with no switch, each is logged)
    const { ops, state, flush } = engineOps();
    await ops.videoWatched({ id: "tt0903747:2:4", value: true });
    await ops.dismiss({ id: "tt0903747" });
    await flush();
    assert.deepEqual(state.logs.map(([k, c, d]) => c + " " + d.title + " " + d.account), ["watched tt0903747:2:4 a1", "dismissed tt0903747 a1"]);
  });

  test("Mark as watched is sent at once, even while the title's read for the log hasn't answered; the log names the title marked", async () => {
    const slow = engineOps({ answer: false });
    const slowRes = await slow.ops.watched({ value: true });
    assert.deepEqual(JSON.parse(JSON.stringify(slowRes)), { ok: true, watched: true }, "watched returns explicit ok reply for Kotlin callers");
    assert.deepEqual(slow.state.sent, ["MarkAsWatched"], "sent without waiting for the read");
    const { ops, state, flush } = engineOps();
    state.after = () => { state.open = "tt0133093"; };
    const res = await ops.watched({ value: true });
    assert.deepEqual(JSON.parse(JSON.stringify(res)), { ok: true, watched: true });
    await flush();
    assert.deepEqual(JSON.parse(JSON.stringify(state.logs)), [["library", "watched", { title: "tt0903747", account: "a1" }]]);
  });

  test("REV 179: videoWatched returns explicit ok reply with recalculated series watched state", async () => {
    const e = engine();
    const helpers = between(e, "  function veraOwner()", "  const engine = (window.__dxbiEngine = {");
    const methods = between(e, "    async watched({ value, viewer }) {", "    async addonInstall({");
    function runWith(metaContent) {
      const core = () => ({
        getState: () => Promise.resolve({ metaItem: { content: { type: "Ready", content: metaContent } } }),
        dispatch: async () => {},
      });
      const ctx = {
        window: { __dxbi: { veraViewer: () => "v1" }, veraLog: { add: () => {}, account: () => "a1" } },
        core, push: () => {}, markProfile: { wait: async () => {}, settled: () => true }, Promise, setTimeout: () => 1,
      };
      runInNewContext(helpers + "\nthis.ops = {\n" + methods + "\n};", ctx);
      return ctx.ops;
    }
    const seriesOps = runWith({
      id: "tt0903747",
      type: "series",
      videos: [
        { id: "tt0903747:0:1", season: 0, episode: 1, watched: false },
        { id: "tt0903747:1:1", season: 1, episode: 1, watched: true },
        { id: "tt0903747:1:2", season: 1, episode: 2, watched: false },
        { id: "tt0903747:1:3", season: 1, episode: 3, watched: false, upcoming: true },
      ],
    });
    const finished = await seriesOps.videoWatched({ id: "tt0903747:1:2", value: true, upTo: false });
    assert.deepEqual(JSON.parse(JSON.stringify(finished)), { ok: true, titleId: "tt0903747", titleType: "series", watched: true });
    const unfinished = await seriesOps.videoWatched({ id: "tt0903747:1:1", value: false, upTo: false });
    assert.deepEqual(JSON.parse(JSON.stringify(unfinished)), { ok: true, titleId: "tt0903747", titleType: "series", watched: false });

    const partialOps = runWith({
      id: "tt0903747",
      type: "series",
      videos: [
        { id: "tt0903747:1:1", season: 1, episode: 1, watched: false },
        { id: "tt0903747:1:2", season: 1, episode: 2, watched: false },
      ],
    });
    const partial = await partialOps.videoWatched({ id: "tt0903747:1:1", value: true, upTo: false });
    assert.deepEqual(JSON.parse(JSON.stringify(partial)), { ok: true, titleId: "tt0903747", titleType: "series", watched: false });
    const upToAll = await partialOps.videoWatched({ id: "tt0903747:1:2", value: true, upTo: true });
    assert.deepEqual(JSON.parse(JSON.stringify(upToAll)), { ok: true, titleId: "tt0903747", titleType: "series", watched: true });
  });

  test("native entries carry the title, place and crash location to the page", () => {
    assert.match(page() + engine(), /title, position, length, where, profile: "", nativeId: id/);
    const crash = crashLog();
    assert.match(crash, /\.put\("title", event\.more\.title\)\.put\("position", event\.more\.position\)/);
    // (the same ids as the shared VERA_LOG_TITLE)
    const shared = readFileSync(new URL("../../sync/log-redact.js", import.meta.url), "utf8").match(/const VERA_LOG_TITLE = \/(.+)\/;/)[1];
    const kotlin = crash.match(/internal val VERA_TITLE = Regex\("(.+)"\)/)[1].replaceAll("\\\\", "\\");
    assert.equal(kotlin, shared);
    assert.match(crash, /own\.ifEmpty \{ frames \}\)\.take\(3\)/);
  });

  test("the plugin is named on the phone, so its errors say where", () => {
    assert.match(page(), /\}\)\(\);\n\/\/# sourceURL=\$\{PLUGIN\}`;/);
    assert.match(page(), /playback\.veraLogTitle = nextHandoff\.veraLogTitle = typeof videoId === "string" \? videoId : "";/);
    assert.match(page(), /playback\.veraLogAccount = nextHandoff\.veraLogAccount = api\.diagnostics\.logAccount\(\);/);
  });

  test("a failed stream's title is logged only under the account it was started for", () => {
    const player = read("main/java/com/notdxbi/dxbi/tv/PlayerActivity.kt");
    // (both the failure and a retry's first frame; checked inside record() against the owner it files the entry under)
    assert.equal(player.match(/startedUnder = stream\.optString\("veraLogAccount"\)/g)?.length, 2);
    assert.match(crashLog(), /val owner = told\n[^\n]*\n[^\n]*\n\s*val ownTitle = startedUnder == null \|\| \(startedUnder\.isNotEmpty\(\) && \(owner\.claimed \?: owner\.account\) == startedUnder\)/);
    assert.match(crashLog(), /else VeraNativeMore\(where = where(?:, stats = numbers)?\)/);
    // (a close kept for a restarted page keeps the title)
    assert.match(read("main/java/com/notdxbi/dxbi/tv/PlaybackBus.kt"), /\.put\("veraLogTitle", stream\.optString\("veraLogTitle"\)\)\s*\.put\("veraTitle", stream\.optString\("veraTitle"\)\)\s*\.put\("veraLogAccount"/);
  });

  test("coming back to the front reads Continue Watching again; a reconnect syncs, at most every 10 s, never dropped", async () => {
    const p = plugin();
    assert.match(page(), /window\.__dxbiEngine\?\.veraRepush\?\.\(\["continue_watching_preview"\]\)/);
    let listener, now = 100000, curViewer = "v1", curProfile = "p1";
    const timers = [], dispatchedAt = [], repushed = [];
    const win = {
      navigator: { onLine: true },
      __dxbi: { veraViewer: () => curViewer, veraViewerProfile: () => curProfile },
      __dxbiEngine: { veraRepush: (fields) => repushed.push(fields) },
      addEventListener: (k, f) => { if (k === "online") listener = f; },
      core: {
        getState: async (field) => field === "ctx" ? { profile: { auth: { user: { _id: "u1" } } }, userProfiles: [{ _id: curProfile, selected: true }] } : {},
        dispatch: async (action) => { if (action.args?.action === "SyncLibraryWithAPI") dispatchedAt.push(now); },
      },
    };
    const hub = createCoreHub(win, {
      now: () => now,
      setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; },
      clearTimeout: () => {},
    });
    // Initial sync at t=95000 (then rate-limited foreground return still repushes Continue Watching)
    now = 95000;
    await hub.safeResumeSync();
    assert.deepEqual(dispatchedAt, [95000]);
    now = 100000;
    assert.equal((await hub.safeResumeSync()).skipped, "rate-limited");
    assert.equal(repushed.length, 2, "Continue Watching repush runs before the 30 s throttle");
    // Reconnect 5 s after last sync: deferred by 5 s, never dropped
    listener();
    assert.deepEqual(dispatchedAt, [95000], "5 s after the last: put off, not dropped");
    assert.equal(timers[0].ms, 5000);
    listener();
    assert.equal(timers.length, 1, "one waiting at a time");
    // Another sync ran at 104000 (e.g. profile switch): deferred timer waits again instead of flapping
    now = 104000;
    curViewer = "v2";
    curProfile = "p2";
    await hub.safeResumeSync();
    assert.deepEqual(dispatchedAt, [95000, 104000]);
    now = 105000; timers[0].f();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(dispatchedAt, [95000, 104000]);
    assert.equal(timers[1].ms, 9000);
    now = 114000; timers[1].f();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(dispatchedAt, [95000, 104000, 114000]);
    now = 130000; listener();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(dispatchedAt, [95000, 104000, 114000, 130000]);
    // (no "pulled" entries: a pull names no profile)
    assert.doesNotMatch(p, /add\("library", "pulled"/);
  });
});
