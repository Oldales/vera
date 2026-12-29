// The stream that last played a film or episode in the phone app (vera/patch.mjs section 24), in dx.bi's
// plugin as built: kept once it played 10 s or more, found again among the streams listed next time,
// forgotten when it couldn't play; a stream the viewer picked that played is the series' choice too.
//   VERA_BUILD=<dx.bi checkout after vera/patch.mjs> node --test "vera/test/*.test.mjs"
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { createPlaybackHandoff } from "../../bridge/playback.js";
import { classifyCloseOutcome, createPlaybackSession } from "../../bridge/playback-session.js";
import { createPluginAdapter } from "../../bridge/plugin-adapter.js";
import { createRetryCloseController } from "../../bridge/playback/retry-close.js";
import { repoRoot as _veraRepoRoot } from "../repo.mjs";

const root = (process.env.VERA_BUILD || _veraRepoRoot) ? resolve((process.env.VERA_BUILD || _veraRepoRoot)) : null;
const pluginPath = root && join(root, "dxbi.plugin.js");
if (root) assert.ok(existsSync(pluginPath), `VERA_BUILD has no dxbi.plugin.js: ${pluginPath}`);
const source = root ? readFileSync(pluginPath, "utf8") : "";
const skip = !root ? "VERA_BUILD not set" : false;
// The Android apps' files as vera/mobile.mjs makes them: the Windows build doesn't run it, so these checks run
// in the Android job (VERA_ANDROID_BUILD set there: a missing Android patch fails, not skips)
const android = !!(process.env.VERA_ANDROID_BUILD || _veraRepoRoot) || (!!root && existsSync(join(root, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/search/VeraSearch.kt")));
if (root) assert.ok(source.includes("const veraLast = veraStreamPicker.routeHealth;"), `VERA_BUILD has no section 24: ${pluginPath}`);

function nativeStarts(waitAt) {
  const location = { hash: "#/player/first", href: "https://vera.local/#/player/first" };
  const plays = [];
  let release, enter;
  const waiting = new Promise(resolve => { enter = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const pauseFirst = at => {
    if (at === waitAt && location.hash === "#/player/first") { enter(); return held; }
  };
  const win = {
    location,
    history: { back() {} },
    navigator: { onLine: true },
    document: { querySelectorAll: () => [] },
    addEventListener() {},
    __dxbi: {
      veraLinkVerdict: async () => "allow",
      titleColourOf: () => pauseFirst("accent"),
    },
  };
  const session = createPlaybackSession();
  const tv = {};
  const host = {
    raw: {},
    capabilities: { phone: false },
    callbacks: { dismissTorrentPrompt() {} },
    native: { play: raw => plays.push(JSON.parse(raw).hash), control() {} },
  };
  const hub = {
    core: () => ({
      getState: async (model) => {
        if (model === "ctx") return { profile: { settings: {} } };
        if (model === "streaming_server") {
          const p = pauseFirst("server");
          if (p) await p;
          return { settings: { type: "Err" } };
        }
        return {
          selected: {
            stream: waitAt === "server" && location.hash === "#/player/first"
              ? { infoHash: "0123456789abcdef0123456789abcdef01234567" }
              : { url: "https://media.example/video" },
          },
          metaItem: { type: "Ready", content: {} }, libraryItem: null,
        };
      },
      dispatch() {},
    }),
  };
  const ctrl = createPlaybackHandoff({ host, hub, tv, readSettings: () => ({}), session, win });
  const start = async () => {
    ctrl.onRoute();
    for (let i = 0; i < 60 && session.getPhase() === "preparing"; i++) {
      if (waitAt === "accent" || waitAt === "server") {
        await new Promise((r) => setTimeout(r, 10));
      } else {
        await new Promise((r) => setTimeout(r, 5));
      }
    }
  };
  return { start, waiting, release, location, plays, cleanup: () => tv.cancelHandoff() };
}

test("the old Android player setup cannot play after a new route takes over", { skip: !android }, async () => {
  const { start, waiting, release, location, plays, cleanup } = nativeStarts("accent");
  try {
    const first = start();
    await Promise.race([waiting, first.then(() => assert.fail("player did not wait for its accent"))]);
    location.hash = "#/player/second";
    await start();
    release();
    await first;
    assert.deepEqual(plays, ["#/player/second"]);
  } finally {
    cleanup();
  }
});

test("an abandoned Android player setup leaves the newer handoff in place", { skip: !android }, async () => {
  const { start, waiting, release, location, plays, cleanup } = nativeStarts("server");
  try {
    const first = start();
    await Promise.race([waiting, first.then(() => assert.fail("player did not wait for the server"))]);
    location.hash = "#/player/second";
    await start();
    release();
    await first;
    await start();
    assert.deepEqual(plays, ["#/player/second"]);
  } finally {
    cleanup();
  }
});

function nativeCloses({ quality, nextLink: customNextLink, playerState } = {}) {
  const calls = [];
  const location = { hash: "#/player/first", replace: link => calls.push(["replace", link]) };
  const win = { __dxbi: { veraQualityLink: quality, veraLinkVerdict: async () => "allow" }, __dxbiEngine: {} };
  const native = { control() {} };
  const session = createPlaybackSession();
  session.promotePlaying({ hash: location.hash, videoId: "tt1", playbackId: "first", viewer: "" });
  const api = createPluginAdapter({ win });
  const { closeHandoff } = createRetryCloseController({
    tv: { playHash: (link) => link, onProgress: time => calls.push(["progress", time]) },
    native,
    api,
    session,
    core: () => ({ dispatch: () => calls.push(["watched"]) }),
    dispatch: action => calls.push(["dispatch", action.args.action]),
    playerState: playerState || (async () => ({})),
    note() {},
    toast() {},
    isPhone: true,
    stopPartyPoll() {},
    discardNextRoute() { session.discardLaunch(); },
    startHandoff() {},
    nextLink: customNextLink || (() => null),
    isAiredNext: () => true,
    loc: location,
    hist: { back: () => calls.push(["back"]) },
    nav: { onLine: true },
    win,
  });
  function close(hash, options = {}) {
    return closeHandoff(2000, 10000, !!options.ended, null, !!options.next, options.quality || null, null, hash, "first", null, true, null, 0);
  }
  return {
    close,
    current: () => session.getActive()?.hash,
    newer: hash => { location.hash = hash; session.promotePlaying({ hash, videoId: "tt2", playbackId: "second", viewer: "" }); },
    calls,
  };
}

test("a native close from the old Android player leaves the current one alone", { skip: !android }, async () => {
  const { close, newer, current, calls } = nativeCloses();
  newer("#/player/second");
  await close("#/player/first");
  assert.equal(current(), "#/player/second");
  assert.deepEqual(calls, []);
  newer("#/player/first");
  await close("#/player/first");
  assert.equal(current(), "#/player/first");
  assert.deepEqual(calls, []);
});

for (const kind of ["Quality", "Up next", "watched state"]) {
  test(`an Android player close waiting for ${kind} leaves later navigation alone`, { skip: !android }, async () => {
    let release, enter;
    const waiting = new Promise(resolve => { enter = resolve; });
    const held = new Promise(resolve => { release = resolve; });
    const wait = () => { enter(); return held; };
    const { close, newer, current, calls } = nativeCloses(
      kind === "Quality" ? { quality: wait } : kind === "Up next" ? { nextLink: wait } : { playerState: wait },
    );
    const finish = close("#/player/first", {
      quality: kind === "Quality" ? "#/player/quality" : undefined,
      next: kind === "Up next",
      ended: kind === "watched state",
    });
    await Promise.race([waiting, finish.then(() => assert.fail("close did not wait"))]);
    newer("#/player/second");
    const before = calls.slice();
    release(kind === "watched state" ? { metaItem: { content: { id: "tt2", type: "movie" } } } : "#/player/late");
    await finish;
    assert.equal(current(), "#/player/second");
    assert.deepEqual(calls, before);
  });
}

test("a current Android player close can still move to the next episode", { skip: !android }, async () => {
  const { close, current, calls } = nativeCloses({ nextLink: () => "#/player/next" });
  await close("#/player/first", { next: true });
  assert.equal(current(), undefined);
  assert.deepEqual(calls, [["progress", 2000], ["replace", "#/player/next"]]);
});

// [saved]: what an app started before kept; [clock]: { now }, the time in the plugin
function plugin({ saved = new Map(), clock = null, viewers = { key: (k) => `viewer1.${k}` } } = {}) {
  const a = source.indexOf("  const FLAG_LANG = {"), b = source.indexOf("  const streamTools = {", a);
  assert.ok(a > 0 && b > a, "dx.bi changed its plugin");
  const remembered = [];
  const ctx = {
    settings: { veraMaxRate: "25", veraHdrScreen: "no" },
    window: {},
    store: { get: (k, d) => (saved.has(k) ? JSON.parse(saved.get(k)) : d), set: (k, v) => saved.set(k, JSON.stringify(v)) },
    viewers,
    quickPlay: { remember: (id, entry) => remembered.push({ id, entry }) },
    ...(clock ? { Date: class extends Date { static now() { return clock.now; } } } : {}),
  };
  const api = vm.runInNewContext(`${source.slice(a, b)}\n({ veraLast, veraStreamPicker, describeStream })`, ctx);
  return { ...api, saved, remembered };
}

// a listed stream as phone.streams builds it
const stream = (describeStream, link, { infoHash = null, filename = "", addon = "AIOStreams", torrent = false, name = "1080p" } = {}) => ({
  st: { deepLinks: { player: link }, name },
  addon,
  torrent,
  hint: { infoHash, filename, bingeGroup: "g" },
  d: describeStream(name, name),
});
const psFor = (videoId, type = "movie", metaId = "tt1") => ({ state: { selected: { streamPath: { id: videoId }, metaPath: { id: metaId, type } } } });

describe("the stream that last played (phone)", { skip }, () => {
  test("kept after 10 s or more, then found again among the streams listed", () => {
    const { veraLast, describeStream } = plugin();
    const a = stream(describeStream, "#/player/A?x=1", { filename: "Film.2160p.mkv" });
    const b = stream(describeStream, "#/player/B", { filename: "Film.1080p.mkv" });
    veraLast.playing(psFor("tt1"), b, true);
    assert.deepEqual(JSON.parse(JSON.stringify(veraLast.closed(true, false))), { videoId: "tt1", manual: true });
    // the same player address (its query left out)
    assert.equal(veraLast.find([a, b], "tt1", true), b);
    // another video has none
    assert.equal(veraLast.find([a, b], "tt2", true), null);
  });

  test("found by torrent and file, or by file and addon, when its address changed", () => {
    const { veraLast, describeStream } = plugin();
    const old = stream(describeStream, "#/player/OLD", { infoHash: "abc", filename: "Ep.mkv" });
    veraLast.playing(psFor("tt9:1:2", "series", "tt9"), old, false);
    veraLast.closed(true, false);
    const sameTorrent = stream(describeStream, "#/player/NEW", { infoHash: "abc", filename: "Ep.mkv" });
    const other = stream(describeStream, "#/player/OTHER", { infoHash: "def", filename: "Other.mkv" });
    assert.equal(veraLast.find([other, sameTorrent], "tt9:1:2", true), sameTorrent);
    const sameFile = stream(describeStream, "#/player/NEW2", { filename: "Ep.mkv" });
    assert.equal(veraLast.find([other, sameFile], "tt9:1:2", true), sameFile);
    const otherAddon = stream(describeStream, "#/player/NEW3", { filename: "Ep.mkv", addon: "Torrentio" });
    assert.equal(veraLast.find([other, otherAddon], "tt9:1:2", true), null);
  });

  test("a torrent isn't found when torrents can't play", () => {
    const { veraLast, describeStream } = plugin();
    const t = stream(describeStream, "#/player/T", { infoHash: "abc", filename: "F.mkv", torrent: true });
    veraLast.playing(psFor("tt1"), t, true);
    veraLast.closed(true, false);
    assert.equal(veraLast.find([t], "tt1", false), null);
    assert.equal(veraLast.find([t], "tt1", true), t);
  });

  test("a stream that couldn't play is forgotten; a short play without an error keeps what was there", () => {
    const { veraLast, describeStream } = plugin();
    const a = stream(describeStream, "#/player/A", { filename: "A.mkv" });
    const b = stream(describeStream, "#/player/B", { filename: "B.mkv" });
    veraLast.playing(psFor("tt1"), a, true);
    veraLast.closed(true, false);
    // B played 3 s and was closed: A is still the one
    veraLast.playing(psFor("tt1"), b, true);
    veraLast.closed(false, false);
    assert.equal(veraLast.find([a, b], "tt1", true), a);
    // A now fails: forgotten
    veraLast.playing(psFor("tt1"), a, false);
    assert.equal(veraLast.closed(false, true).manual, false);
    assert.equal(veraLast.find([a, b], "tt1", true), null);
  });

  test("the player's Quality switching streams: the new one is kept", () => {
    const { veraLast, describeStream } = plugin();
    const a = stream(describeStream, "#/player/A", { filename: "A.mkv" });
    const b = stream(describeStream, "#/player/B", { filename: "B.mkv" });
    veraLast.playing(psFor("tt1"), a, false);
    veraLast.switched(b);
    veraLast.closed(true, false);
    assert.equal(veraLast.find([a, b], "tt1", true), b);
  });

  test("a stream kept under its old address is forgotten when it fails under a new one", () => {
    const { veraLast, describeStream } = plugin();
    const old = stream(describeStream, "#/player/OLD", { infoHash: "abc", filename: "F.mkv" });
    veraLast.playing(psFor("tt1"), old, true);
    veraLast.closed(true, false);
    const renamed = stream(describeStream, "#/player/NEW", { infoHash: "abc", filename: "F.mkv" });
    assert.equal(veraLast.find([renamed], "tt1", true), renamed);
    veraLast.playing(psFor("tt1"), renamed, false);
    veraLast.closed(false, true);
    assert.equal(veraLast.find([renamed], "tt1", true), null);
  });

  test("the spare that plays after a failure is kept for the same video", () => {
    const { veraLast, describeStream } = plugin();
    const a = stream(describeStream, "#/player/A", { filename: "A.mkv" });
    const b = stream(describeStream, "#/player/B", { filename: "B.mkv" });
    veraLast.playing(psFor("tt9:1:2", "series", "tt9"), a, false);
    veraLast.closed(false, true);
    veraLast.again(b);
    veraLast.closed(true, false);
    assert.equal(veraLast.find([a, b], "tt9:1:2", true), b);
    // only once: a later spare with nothing failed before it isn't tracked
    veraLast.again(a);
    assert.equal(veraLast.pending, null);
  });

  test("the next episode Vera picked is kept once it plays", () => {
    const { veraLast, describeStream } = plugin();
    const n = stream(describeStream, "#/player/N", { filename: "Show.S01E03.mkv" });
    veraLast.track("tt9:1:3", "tt9", false, n, false);
    veraLast.closed(true, false);
    assert.equal(veraLast.find([n], "tt9:1:3", true), n);
  });

  test("a close with nothing playing does nothing", () => {
    const { veraLast } = plugin();
    assert.equal(veraLast.closed(true, false), null);
  });

  test("a series stream the viewer picked is its choice for next episodes; Vera's own pick and films aren't", () => {
    const { veraLast, describeStream, remembered } = plugin();
    const s = stream(describeStream, "#/player/S", { infoHash: "h", filename: "Show.S01E02.mkv" });
    veraLast.playing(psFor("tt9:1:2", "series", "tt9"), s, true);
    veraLast.closed(true, false);
    assert.equal(remembered.length, 1);
    assert.equal(remembered[0].id, "tt9");
    assert.equal(remembered[0].entry.filename, "Show.S01E02.mkv");
    veraLast.playing(psFor("tt9:1:3", "series", "tt9"), s, false);
    veraLast.closed(true, false);
    veraLast.playing(psFor("tt1"), s, true);
    veraLast.closed(true, false);
    assert.equal(remembered.length, 1);
  });

  test("kept per viewer, the newest 300", () => {
    const { veraLast, describeStream, saved } = plugin();
    const a = stream(describeStream, "#/player/A", { filename: "A.mkv" });
    for (let i = 0; i < 305; i++) { veraLast.playing(psFor(`tt${i}`), a, false); veraLast.closed(true, false); }
    const all = JSON.parse(saved.get("viewer1.veraLast"));
    assert.equal(Object.keys(all).length, 300);
  });

  test("the phone's player close is recorded before the next episode's pick replaces it (dxbi-tv.js as built)", { skip: !android && "no Android patch in this build: checked in the Android job" }, () => {
    const tvPath = join(root, "tv", "app", "src", "main", "assets", "dxbi-tv.js");
    const tv = readFileSync(tvPath, "utf8");
    const start = tv.indexOf("  async function closeHandoff(");
    assert.ok(start > 0, "closeHandoff not found");
    const body = tv.slice(start, tv.indexOf("\n  }\n", start));
    const played = body.indexOf("recordCloseOutcome(");
    const nextPick = body.indexOf("resolveNextEpisode(");
    assert.ok(played > 0 && nextPick > 0, "both calls are in closeHandoff");
    assert.ok(played < nextPick, "recordCloseOutcome (veraPlayed) runs before resolveNextEpisode (veraNextLink)");
    assert.ok(tv.includes("api.streams.played("), "recordCloseOutcome delegates to veraPlayed");
    assert.ok(tv.includes("api.nextUp.link("), "resolveNextEpisode delegates to veraNextLink");
    // the order as the plugin sees it: the episode that played is kept, then the next one is tracked
    const { veraLast, describeStream } = plugin();
    const a = stream(describeStream, "#/player/A", { filename: "Show.S01E01.mkv" });
    const b = stream(describeStream, "#/player/B", { filename: "Show.S01E02.mkv" });
    veraLast.playing(psFor("tt9:1:1", "series", "tt9"), a, true);
    veraLast.closed(true, false);
    veraLast.track("tt9:1:2", "tt9", false, b, false);
    assert.equal(veraLast.find([a, b], "tt9:1:1", true), a);
    assert.equal(veraLast.pending.item, b);
  });

  test("the phone's play and streams use it (the built plugin's text)", () => {
    assert.match(source, /async play\(index, veraManual, veraWant, nextToken\)/);
    assert.match(source, /quickPlay\.spares = veraManual \? \[\] : spares\.slice\(0, 1\);/);
    assert.match(source, /const sel = veraStreamPicker\.selectStreams\(\{[\s\S]{0,400}hints: \{ useLastStream: true \}/);
    assert.match(source, /if \(mineOk && veraPick\.mineFitsCap\(mine, healthy, \{ limit, torrents: useTorrents, cap: opts\._cap \}\)\)/);
    // (and the Watch stats it counted are shared with the profile's other devices first: patch.mjs section 17b)
    assert.match(source, /veraPlayed: \(played, failed, opts\) => \{ try \{ stats\.flush\(\); \} catch \(_\) \{ \/\* no stats here \*\/ \} return veraLast\.closed\(!!played, !!failed, opts\); \}/);
    assert.match(source, /\/\/ \(Vera: a library file plays as it is[^\n]*\n[^\n]*\n\s+quickPlay\.spares = \[\]; veraLast\.pending = null;/);
    assert.match(source, /if \(veraLabel && veraNextItem\) veraLast\.again\(veraNextItem\);/);
    assert.match(source, /quickPlay\.spares = r\.spares\.filter\(\(x\) => !veraLast\.isFailedRoute\(r\.videoId, x\.st\.deepLinks\.player\)\)\.slice\(0, 1\);\n\s+veraLast\.track\(r\.videoId, r\.metaId, false, r\.item, false\);/);
  });
});

// A link that failed is skipped until its time is over, and never for ever: StreamRetrySpec.lean, section 7. The better copy
// (1080p) fails, the backup (720p) plays, and the link works again: when does Play go back to it?
describe("a failed link's time (StreamRetrySpec section 7)", { skip }, () => {
  const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
  const GOOD = "#/player/good", BACKUP = "#/player/backup", ID = "tt99999901", KEY = "veraLast:viewer1";
  const START = 1_800_000_000_000;

  function world({ record } = {}) {
    const clock = { now: START };
    const saved = new Map(record ? [[KEY, JSON.stringify({ [ID]: record })]] : []);
    let app, good, backup;
    const start = () => {
      app = plugin({ saved, clock, viewers: { current: () => ({ id: "viewer1" }), key: (k) => `${k}:viewer1` } });
      good = stream(app.describeStream, GOOD, { filename: "Quiet.Harbour.1080p.WEB-DL.mkv", name: "1080p" });
      backup = stream(app.describeStream, BACKUP, { filename: "Quiet.Harbour.720p.WEB-DL.mkv", name: "720p" });
    };
    start();
    const pick = (resuming) => app.veraStreamPicker.selectStreams({
      items: [backup, good], videoId: ID, metaId: ID, isMovie: true, options: { torrents: true },
      resuming, fromStart: !resuming, hints: { useLastStream: true },
    }).item.st.deepLinks.player;
    const w = {
      clock, saved, restart: start,
      after(ms) { clock.now += ms; return w; },
      // as the page tells it (retry-close.js): the outcome of what the player said
      fails(link, code, error, resumed) {
        const item = link === GOOD ? good : backup;
        const o = classifyCloseOutcome({ error, veraFailed: code, veraResumed: resumed ? {} : null, veraRendered: false, playedMs: 0 });
        const more = { ...(o.closeTransient ? { transient: true } : {}), ...(o.kind ? { kind: o.kind } : {}) };
        if (resumed) {
          app.veraLast.trackResume(ID, link, { playbackId: "p1", viewer: "viewer1", state: { selected: { stream: item.st } } });
          app.veraLast.closed(false, true, { playbackId: "p1", viewer: "viewer1", linkFailed: o.linkError && !o.transient, ...more });
        } else {
          app.veraLast.track(ID, ID, true, item, false);
          app.veraLast.closed(false, true, ...(Object.keys(more).length ? [more] : []));
        }
        return w;
      },
      plays(link) {
        app.veraLast.track(ID, ID, true, link === GOOD ? good : backup, false);
        app.veraLast.closed(true, false);
        return w;
      },
      picks: () => ({ startingOver: pick(false), resuming: pick(true) }),
      record: () => JSON.parse(saved.get(KEY))[ID],
      last: () => app.veraLast,
    };
    return w;
  }
  const waits = { startingOver: BACKUP, resuming: BACKUP };
  const over = { startingOver: GOOD, resuming: BACKUP }; // (resuming mid-film stays on the copy that was playing)

  const KINDS = [
    ["HTTP 403", "ERROR_CODE_IO_BAD_HTTP_STATUS", "the server refused it (HTTP 403)", DAY],
    ["HTTP 404", "ERROR_CODE_IO_BAD_HTTP_STATUS", "the server refused it (HTTP 404)", DAY],
    ["HTTP 410", "ERROR_CODE_IO_BAD_HTTP_STATUS", "the server refused it (HTTP 410)", DAY],
    ["a broken file", "ERROR_CODE_PARSING_CONTAINER_MALFORMED", "parsing container malformed", 30 * DAY],
    ["a decoder that failed", "ERROR_CODE_DECODING_FAILED", "this phone can't decode its picture or sound", 30 * DAY],
    ["a failure that says nothing", null, "unspecified", DAY],
  ];
  for (const [name, code, error, limit] of KINDS) for (const resumed of [false, true]) {
    test(`${name}${resumed ? ", resumed from Continue Watching" : ""}: skipped for ${limit / DAY} day(s), then Play goes back to it`, () => {
      const w = world().fails(GOOD, code, error, resumed).plays(BACKUP);
      assert.deepEqual(w.picks(), waits, "right after");
      w.after(6 * MINUTE);
      assert.deepEqual(w.picks(), waits, "after 6 minutes");
      w.restart();
      assert.deepEqual(w.picks(), waits, "after a restart");
      w.clock.now = START + limit - 1;
      assert.deepEqual(w.picks(), waits, "just before its limit");
      w.after(1);
      assert.deepEqual(w.picks(), over, "at its limit, in an app that was closed in between");
      // (and in the list in memory, with no restart)
      const open = world().fails(GOOD, code, error, resumed).plays(BACKUP).after(limit - 1);
      assert.deepEqual(open.picks(), waits);
      open.after(1);
      assert.deepEqual(open.picks(), over, "at its limit, in an app that stayed open");
    });
  }

  test("a dropped connection still clears after 5 minutes, and is never saved", () => {
    const w = world().fails(GOOD, "ERROR_CODE_IO_NETWORK_CONNECTION_FAILED", "the connection failed").plays(BACKUP);
    assert.deepEqual(w.picks(), waits, "right after");
    assert.equal("failedRoutes" in w.record(), false);
    w.after(6 * MINUTE);
    assert.deepEqual(w.picks(), over);
  });

  test("failing again starts the time over", () => {
    for (const restart of [false, true]) {
      const w = world().fails(GOOD, ...KINDS[1].slice(1, 3)).plays(BACKUP).after(DAY);
      assert.deepEqual(w.picks(), over);
      w.fails(GOOD, ...KINDS[1].slice(1, 3)).plays(BACKUP);
      if (restart) w.restart();
      w.after(DAY - 1);
      assert.deepEqual(w.picks(), waits, "a day from the second time");
      w.after(1);
      assert.deepEqual(w.picks(), over);
    }
  });

  test("tapped and failing again before its time: over from then, and a broken file stays one", () => {
    const gone = world().fails(GOOD, ...KINDS[1].slice(1, 3)).plays(BACKUP).after(DAY / 2).fails(GOOD, ...KINDS[1].slice(1, 3)).plays(BACKUP);
    gone.restart();
    gone.after(DAY - 1);
    assert.deepEqual(gone.picks(), waits);
    gone.after(1);
    assert.deepEqual(gone.picks(), over);
    const broken = world().fails(GOOD, ...KINDS[3].slice(1, 3)).plays(BACKUP).after(DAY).fails(GOOD, ...KINDS[1].slice(1, 3)).plays(BACKUP);
    broken.after(29 * DAY);
    assert.deepEqual(broken.picks(), waits, "a 404 a day later doesn't free it sooner than it would have been");
    broken.after(DAY);
    assert.deepEqual(broken.picks(), over);
  });

  test("a repeat after a clock rollback keeps the later deadline across restart", () => {
    const w = world().fails(GOOD, ...KINDS[1].slice(1, 3)).plays(BACKUP).after(-HOUR);
    w.fails(GOOD, ...KINDS[1].slice(1, 3)).plays(BACKUP);
    w.restart();
    w.after(DAY);
    assert.deepEqual(w.picks(), waits, "the original deadline is still an hour away");
    w.after(HOUR);
    assert.deepEqual(w.picks(), over);
  });

  test("a broken route survives five newer short failures across restart", () => {
    const w = world().fails(GOOD, ...KINDS[3].slice(1, 3)).plays(BACKUP).after(HOUR);
    for (let i = 1; i <= 5; i++) w.last().invalidateRoute(ID, `#/player/other${i}`, "", "gone");
    w.restart();
    assert.deepEqual(w.picks(), waits);
    assert.equal(w.record().failedRoutes.length, 5);
    assert.ok(w.record().failedRoutes.includes(GOOD), "the old-format list still has the longer cooldown");
    assert.equal(w.record().failedRoute, "#/player/other5");
  });

  test("the backup played every hour doesn't put it off, saved by this version or an older one", () => {
    const old = { key: "/player/backup", route: BACKUP, filename: "Quiet.Harbour.720p.WEB-DL.mkv", addon: "AIOStreams", failedRoutes: [GOOD], failedRoute: GOOD, t: START };
    for (const w of [world().fails(GOOD, ...KINDS[1].slice(1, 3)).plays(BACKUP), world({ record: old })]) {
      for (let h = 1; h < 24; h++) {
        w.after(HOUR).plays(BACKUP);
        assert.deepEqual(w.picks(), waits, `after ${h} h`);
      }
      w.after(HOUR);
      assert.deepEqual(w.picks(), over);
      w.plays(BACKUP);
      assert.equal("failedRoutes" in w.record(), false, "and nothing of it is kept any more");
    }
  });

  test("saved by an older version, with no time of its own: a day from the title's own", () => {
    const record = (t, more = { failedRoutes: [GOOD], failedRoute: GOOD }) => ({ key: "/player/backup", route: BACKUP, ...more, ...(t === undefined ? {} : { t }) });
    assert.deepEqual(world({ record: record(START - 68 * DAY) }).picks(), over, "those already stuck are freed");
    assert.deepEqual(world({ record: record(START - HOUR) }).picks(), waits, "one that failed just before the update waits");
    assert.deepEqual(world({ record: record(START - HOUR, { failedRoute: GOOD }) }).picks(), waits, "from before the list");
    // (no time to be found anywhere, or one that makes no sense: it's over)
    for (const t of [undefined, null, 0, -5, "soon", START + 400 * DAY]) assert.deepEqual(world({ record: record(t) }).picks(), over, String(t));
  });

  test("a clock that was wrong: it still ends", () => {
    // (the phone's clock was an hour ahead when it failed)
    const w = world().fails(GOOD, ...KINDS[1].slice(1, 3)).plays(BACKUP).after(-HOUR);
    assert.deepEqual(w.picks(), waits, "not tried again at once");
    w.after(DAY + HOUR);
    assert.deepEqual(w.picks(), over);
    // (years ahead)
    const far = world().fails(GOOD, ...KINDS[3].slice(1, 3)).plays(BACKUP).after(-900 * DAY);
    assert.deepEqual(far.picks(), over);
  });

  test("the saved record is still one an older version reads, and gives it up once it's over", () => {
    const w = world().fails(GOOD, ...KINDS[1].slice(1, 3)).plays(BACKUP);
    const r = w.record();
    assert.deepEqual(r.failedRoutes, [GOOD], "plain links, as before");
    assert.equal(r.failedRoute, GOOD);
    assert.deepEqual(r.failedTimes, { [GOOD]: { t: START, kind: "gone" } });
    // (an older version keeps what it doesn't know when another link fails, and has no time for that one)
    const mixed = { ...r, failedRoutes: [GOOD, "#/player/other"], failedRoute: "#/player/other", t: START };
    const back = world({ record: mixed });
    assert.equal(back.last().isFailedRoute(ID, "#/player/other"), true);
    back.after(DAY);
    assert.equal(back.last().isFailedRoute(ID, "#/player/other"), false);
    assert.deepEqual(back.picks(), over);
  });

  test("an expired link leaves room in the list for one that still waits", () => {
    const w = world();
    const last = w.last();
    last.invalidateRoute(ID, "#/player/f0", "", "broken");
    for (let i = 1; i <= 4; i++) last.invalidateRoute(ID, `#/player/f${i}`, "", "gone");
    w.after(DAY);
    for (let i = 5; i <= 8; i++) last.invalidateRoute(ID, `#/player/f${i}`, "", "gone");
    w.restart();
    assert.equal(w.last().isFailedRoute(ID, "#/player/f0"), true, "the four that were over went first");
    assert.deepEqual(w.record().failedRoutes, ["f0", "f5", "f6", "f7", "f8"].map((f) => `#/player/${f}`));
  });
});
