// Formerly vera/test/rev60-android.test.mjs (REV 60)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createPlaybackSession } from "../../bridge/playback-session.js";
import { createPlaybackHandoff } from "../../bridge/playback.js";
import { veraRetryStream } from "../../bridge/playback/retry-close.js";
import { repoRoot as _veraRepoRoot } from "../repo.mjs";

// REV 60, the review of playing a stream on the phone. Android only: reads the phone app vera/mobile.mjs built.
const root = (process.env.VERA_ANDROID_BUILD || _veraRepoRoot);
const read = (name) => readFileSync(join(root, "tv/app/src", name), "utf8").replaceAll("\r\n", "\n");
const block = (source, start, end) => {
    const from = source.indexOf(start);
    assert.ok(from >= 0, "missing " + start);
    const to = source.indexOf(end, from + start.length);
    assert.ok(to > from, "missing " + end);
    return source.slice(from, to);
};

// The page's progress ticks and its player close, with a clock the test moves
function player(handoff, dx = {}) {
    const clock = { now: 1000000 };
    const realDateNow = Date.now;
    const calls = [];
    const location = { hash: handoff.hash, href: "https://vera.local/" + handoff.hash, replace: (link) => calls.push(["replace", link]) };
    let pendingClose = null;
    const win = {
        location,
        history: { back: () => calls.push(["back"]) },
        navigator: { onLine: true },
        document: { querySelectorAll: () => [] },
        addEventListener() {},
        __dxbi: { veraViewer: () => "", note: (text) => calls.push(["note", text]), ...dx },
        __dxbiEngine: undefined,
    };
    const native = { takePendingClose: () => { const r = pendingClose; pendingClose = null; return r; }, control() {} };
    const session = createPlaybackSession({ now: () => clock.now });
    session.promotePlaying({ ...handoff });
    const tv = {};
    const host = { raw: {}, capabilities: { phone: true }, callbacks: { dismissTorrentPrompt() {} }, native };
    const hub = { core: () => ({ getState: async () => ({}), dispatch() {} }) };
    createPlaybackHandoff({ host, hub, tv, readSettings: () => ({}), toast: (text) => calls.push(["toast", text]), session, win });
    const tick = (ms) => {
        Date.now = () => clock.now;
        try { tv.onProgress(ms, 3600000, false, handoff.playbackId); } finally { Date.now = realDateNow; }
    };
    const close = async (c) => {
        pendingClose = JSON.stringify({ hash: handoff.hash, playbackId: handoff.playbackId, durationMs: 3600000, ended: false, next: false, error: null, ...c });
        Date.now = () => clock.now;
        try {
            tv.playerClosed();
            await new Promise((r) => setTimeout(r, 20));
        } finally {
            Date.now = realDateNow;
        }
    };
    return { tick, close, switchedAt: () => session.getSwitched(), clock, calls };
}

const playback = { hash: "#/player/A", playbackId: "p1", viewer: "", videoId: "tt1", veraRelease: "Film 2160p DV HEVC", veraNext: [], veraTried: [] };

// (the note cleared a kind's failures: a Dolby Vision release Resumed at 30:00 and closed after 5 s counted as a
// two-minute play, so Dolby Vision, failed twice here, stopped counting as failing)
test("a stream counts as played here after two minutes played, not two minutes into the film", { skip: !root }, async () => {
    const notes = [];
    const resumed = player(playback, { veraPlayNote: (text, failed) => notes.push(failed) });
    resumed.tick(1800000);
    resumed.clock.now += 5000;
    resumed.tick(1805000);
    await resumed.close({ timeMs: 1806000 });
    assert.deepEqual(notes, [], "5 s played from 30:00");

    const watched = player(playback, { veraPlayNote: (text, failed) => notes.push(failed) });
    for (let s = 0; s <= 125; s += 5) { watched.clock.now = 1000000 + s * 1000; watched.tick(s * 1000); }
    await watched.close({ timeMs: 125000 });
    assert.deepEqual(notes, [false], "two minutes played");

    // (paused, or a long gap such as the phone asleep, doesn't count)
    notes.length = 0;
    const asleep = player(playback, { veraPlayNote: (text, failed) => notes.push(failed) });
    asleep.tick(0);
    asleep.clock.now += 600000;
    asleep.tick(10000);
    await asleep.close({ timeMs: 10000 });
    assert.deepEqual(notes, []);
});

// (A failed and the hand-over went on to B; Quality then picked C, which failed too: A was tried again)
test("a Quality switch keeps the streams already tried for the next hand-over", { skip: !root }, async () => {
    const tried = ["#/player/A", "#/player/B"];
    const b = player({ ...playback, hash: "#/player/B", veraNext: ["#/player/A", "#/player/B", "#/player/C", "#/player/D"], veraTried: tried },
        { veraQualityLink: async (link) => link });
    await b.close({ timeMs: 60000, veraSwitch: "#/player/C" });
    assert.deepEqual(b.calls.filter((c) => c[0] === "replace"), [["replace", "#/player/C"]]);
    const switched = b.switchedAt();
    assert.deepEqual([...(switched.tried || [])], tried, "the switch carries what was tried");

    // the new playback starts with them
    const plays = [];
    const reports = [];
    const location2 = { hash: "#/player/C", href: "https://vera.local/#/player/C" };
    const win2 = {
        location: location2,
        history: { back() {} },
        navigator: { onLine: true },
        document: { querySelectorAll: () => [] },
        addEventListener() {},
        __dxbi: { veraLinkVerdict: async () => "allow", veraStreamOrder: () => ["#/player/A", "#/player/B", "#/player/C", "#/player/D"], note: (text) => reports.push(text) },
    };
    const session2 = createPlaybackSession();
    session2.setSwitched(switched);
    const tv2 = {};
    const host2 = {
        raw: {},
        capabilities: { phone: true },
        callbacks: { dismissTorrentPrompt() {} },
        native: { play: (raw) => plays.push(JSON.parse(raw)), control() {} },
    };
    const hub2 = {
        core: () => ({
            getState: async (model) => model === "ctx"
                ? { profile: { settings: {} } }
                : { selected: { stream: { url: "https://media.example/c" } }, metaItem: { type: "Ready", content: {} }, libraryItem: null },
            dispatch() {},
        }),
    };
    const ctrl2 = createPlaybackHandoff({ host: host2, hub: hub2, tv: tv2, readSettings: () => ({}), session: session2, win: win2 });
    ctrl2.onRoute();
    for (let i = 0; i < 40 && plays.length < 1; i++) await new Promise((r) => setTimeout(r, 10));
    tv2.cancelHandoff();
    assert.equal(plays.length, 1);
    assert.equal(plays[0].startMs, 60000);
    assert.deepEqual(plays[0].veraTried, tried);
    // (REV 64: the kind of stream, not the server it came from)
    assert.deepEqual(reports, ["[TV] playing in dx.bi's player: http, file .?"]);
    assert.doesNotMatch(reports[0], /media.example/);

    // and when C fails, the hand-over goes on to D, not back to A
    assert.equal(await veraRetryStream({ ...plays[0], hash: "#/player/C" }, async (link) => link, () => true), "#/player/D");
});

// (the stream that played after the hand-over wasn't kept: Play next time went back to the one that failed)
test("the stream the hand-over goes on to is told to the plugin, to be kept once it plays", { skip: !root }, async () => {
    const retried = [];
    const a = player({ ...playback, veraNext: ["#/player/A", "#/player/B"] },
        { veraQualityLink: async (link) => link, veraRetried: (link) => retried.push(link) });
    await a.close({ playbackId: "previous", timeMs: 1000, error: "old error", veraFailed: "ERROR_CODE_DECODING_FAILED" });
    assert.deepEqual(a.calls, [["note", "[TV] player closed (page had moved on), error: old error"]]);
    await a.close({ timeMs: 1000, error: "this device can't decode it", veraFailed: "ERROR_CODE_DECODING_FAILED" });
    assert.deepEqual(retried, ["#/player/B"]);
    assert.deepEqual(a.calls.filter((c) => c[0] === "replace"), [["replace", "#/player/B"]]);
    assert.deepEqual(a.calls.at(1), ["note", "[TV] player closed at 1/3600 s, error: this device can't decode it"]);
});

// (Play on the phone while a Chromecast played loaded the new stream into the same session: the old load's
// callback, still registered and sharing `casting`, saw its file "interrupted" and closed the new playback)
test("a cast's progress and close belong to its own load and playback", { skip: !root }, () => {
    // (CastLoad says what each answer and status means, and for which load: CastLoadSpec.lean, CastLoadTest, CastRunTest)
    const run = read("mobile/java/com/notdxbi/dxbi/tv/playback/CastRun.kt");
    assert.match(run, /private fun isNewest\(s: Sent\) = !over && s === sent\n/);
    assert.match(run, /\) \{ if \(isNewest\(s\)\) answered\(s, it\) \}\n/);
    assert.match(run, /val mine = told != null && told\.tag == s\.tag\n/);
    // (a place reported before the device answers is still the video before's)
    assert.match(run, /if \(!over && listens\) report\(\)\n/);
    // (once it's over, or another playback takes its place, nothing is heard any more, and only the first tells the page)
    assert.match(run, /private fun close\(\) \{\n\s+over = true\n\s+callOffAll\(\)\n\s+tv\.listen\(null\)\n/);
    assert.doesNotMatch(block(run, "    fun makeRoom()", "\n    }\n"), /host\.|finish\(/);
    assert.doesNotMatch(block(run, "    fun leave()", "\n    }\n"), /host\.|finish\(/);
    // (Vera: a cast counts as having shown a picture once the device was seen playing it)
    assert.match(run, /End\([^\n]+sent\.load\.played, logCode,[^\n]+\)\n/);
    assert.match(run, /private fun finish\([^\n]+\) \{\n\s+if \(over\) return\n\s+close\(\)\n[\s\S]{0,200}host\.over\(end\(ended, error, logCode\)\)\n/);
    assert.match(read("mobile/java/com/notdxbi/dxbi/tv/CastSdkTv.kt"), /setCustomData\(load\.tag\.json\(\)\)/);
    const cast = read("mobile/java/com/notdxbi/dxbi/tv/Cast.kt");
    assert.match(cast, /onProgress\(placeMs, durationMs, paused, playbackId, creditsAtSec, seek\)\n/);
    assert.match(cast, /PlaybackBus\.closed\(\n[^\n]+playbackId = playbackId\.ifEmpty \{ null \},\n\s+veraRendered = end\.played, veraLogCode = end\.logCode,[^\n]+veraTarget = target,\n/);
    // (PlaybackBus drops a close for another playback)
    const bus = read("main/java/com/notdxbi/dxbi/tv/PlaybackBus.kt");
    assert.match(bus, /if \(playbackId != null && playbackId != stream\.optString\("playbackId"\)\) return false\n/);
});
