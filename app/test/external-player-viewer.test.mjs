// A video open in mpv or VLC keeps the place of whoever opened it (vera/proofs/ExternalPlayerSpec.lean). The tracker runs
// its real page code against a made-up core that keeps each write with the profile it landed in.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadTsModule } from "./helpers.mjs";

const URL = "https://files.test/quiet-harbour.mkv";
const HOUR = 3600;
const settle = () => new Promise((r) => setTimeout(r, 5));

function world({ events = true, type = "series" } = {}) {
    const w = { viewer: "v1", stremio: "", turn: 0, was: {}, profile: "p1", asks: async () => {}, writes: [], saved: [], card: [], listeners: new Set() };
    const video = { id: "tt99999901:1:1", season: 1, episode: 1 };
    const found = {
        selected: { stream: { url: URL }, streamRequest: { path: { id: type === "series" ? video.id : "tt99999901" } } },
        stream: { content: { url: URL } },
        metaItem: { content: { id: "tt99999901", name: "Quiet Harbour", videos: type === "series" ? [video] : [] } },
    };
    let loaded = found; // (Stremio's player page, before Vera leaves it)
    const core = {
        getState: async () => { const said = structuredClone(loaded || { selected: null }); await w.asks(); return said; },
        dispatch: (action) => {
            const name = action.args?.action || action.action;
            if (action.action === "Load") loaded = found;
            if (action.action === "Unload") loaded = null;
            w.writes.push([w.profile, name]);
        },
    };
    const window = w.window = { __dxbi: { veraWatching: () => ({ id: w.viewer, profile: w.stremio, turn: w.turn, was: w.was }) } };
    if (events) window.__veraOnCoreEvent = (fn) => { w.listeners.add(fn); return () => w.listeners.delete(fn); };
    const evaluate = async (js) => new Function("window", "core", `return ${js}`)(window, core);
    const { externalPlayerTracker: tracker } = loadTsModule("src/preload/ui/externalPlayerTracker.ts", {
        "../../utils/logger": { getLogger: () => ({ info() {}, warn() {}, error() {} }) },
        "../../utils/Helpers": { default: { _eval: evaluate } },
        "./externalPlayerProgress": { externalPlayerProgress: { show: (f) => w.card.push(f.name), hide: () => w.card.push("hidden"), update: (st) => w.card.push(st.position), saved: (...a) => w.saved.push(a) } },
    }, { window, location: { hash: "#/" } });
    w.tracker = tracker;
    // (the watch diary: vera/stats/plays.js)
    w.diary = [];
    for (const what of ["diaryStart", "diaryProgress", "diaryClose"]) window.__dxbi[what] = (about) => { w.diary.push([what.slice(5), about]); };
    w.open = async () => {
        const { found: f } = await tracker.prepare(URL);
        assert.ok(f, "the stream is found");
        loaded = null;
        await tracker.start(f);
        w.writes.length = 0;
    };
    w.at = async (position, state = "playing") => { tracker.onStatus({ position, duration: HOUR, state }); await settle(); };
    w.close = async () => { tracker.finish(); await settle(); };
    /** Stremio's core changes profile, then Vera's viewer */
    w.core = (profile) => { w.profile = profile; for (const fn of w.listeners) fn({ name: "CoreEvent", args: { event: "ProfileSwitched", args: { uid: profile } } }); };
    /** Someone else chosen on Vera's own screen */
    w.choose = (viewer) => { w.viewer = viewer; w.turn++; };
    w.of = (profile) => w.writes.filter(([p]) => p === profile).map(([, name]) => name);
    return w;
}

test("the viewer who opened it keeps the place, and watched past the credits", async () => {
    const w = world();
    await w.open();
    await w.at(600);
    await w.at(601);
    await w.at(3500);
    await w.close();
    assert.deepEqual([...new Set(w.of("p1"))].sort(), ["MarkVideoAsWatched", "PausedChanged", "Seek", "TimeChanged", "Unload"]);
    assert.equal(w.saved.length, 1);
    assert.equal(w.listeners.size, 0, "nothing keeps listening");
});

for (const type of ["series", "movie"]) test(`after a switch the next viewer gets no place, no close and no watched mark (${type})`, async () => {
    const w = world({ type });
    await w.open();
    await w.at(600);
    w.core("p2");
    await w.at(601); // (Vera's viewer hasn't followed yet)
    w.viewer = "v2";
    await w.at(3500);
    await w.close();
    assert.deepEqual(w.of("p2"), []);
    assert.deepEqual(w.saved, [], "and nobody is told it was saved");
});

test("the watch diary hears what played, by the clock: not a pause, a skip or a sleeping PC", async (t) => {
    let ahead = 0;
    const real = Date.now;
    t.mock.method(Date, "now", () => real() + ahead);
    const w = world(), of = (what) => w.diary.filter(([one]) => one === what).map(([, about]) => about);
    await w.open();
    const [start] = of("Start");
    assert.deepEqual([start.viewer, start.selected.streamRequest.path.id, start.meta.name], ["v1", "tt99999901:1:1", "Quiet Harbour"]);
    let at = 600;
    const plays = async (seconds) => { for (let i = 0; i < seconds; i++) { ahead += 1000; at++; await w.at(at); } };
    await w.at(at);
    await plays(20);
    ahead += 60000;
    await w.at(at, "paused");
    ahead += 600000;
    await w.at(at, "paused");
    await w.at(at);
    at += 1500; // (skipped)
    await plays(10);
    ahead += 3600000; // (the PC slept)
    at += 1;
    await w.at(at);
    await plays(5);
    for (let i = 0; i < 3; i++) { // (stuck for 10 s, three times)
        for (let s = 0; s < 9; s++) { ahead += 1000; await w.at(at); }
        await plays(1);
    }
    await w.close();
    const [end, ...more] = of("Close");
    assert.deepEqual([more, end.playbackId, end.finished, end.retry], [[], start.playbackId, false, true]);
    assert.ok(Math.abs(end.playedMs - 41000) < 1500, `${end.playedMs} ms`);
    assert.ok(of("Progress").length >= 7 && of("Progress").every((one) => one.playbackId === start.playbackId && one.durationMs === HOUR * 1000));
});

test("the watch diary: closed past the credits is finished, and a switch only closes it", async () => {
    const w = world();
    await w.open();
    await w.at(3500);
    await w.close();
    assert.deepEqual(w.diary.at(-1)[1].finished, true);
    const x = world();
    await x.open();
    await x.at(600);
    x.core("p2");
    const before = x.diary.length;
    await x.at(601);
    await x.at(3500);
    await x.close();
    const [[what, end], ...more] = x.diary.slice(before);
    assert.deepEqual([what, Object.keys(end).sort(), more], ["Close", ["playbackId", "retry"], []]);
});

test("a viewer without a Stremio profile of their own: the switch counts the same", async () => {
    const w = world({ events: false });
    await w.open();
    await w.at(600);
    const before = w.writes.length;
    w.viewer = "v2";
    await w.at(601);
    w.viewer = "v1"; // back again: it was let go of
    await w.at(602);
    await w.close();
    assert.equal(w.writes.length, before);
});

test("a switch while the player opens: nothing is loaded for the next viewer", async () => {
    const w = world();
    const { found } = await w.tracker.prepare(URL);
    w.core("p2");
    w.viewer = "v2";
    await w.tracker.start(found);
    await w.at(600);
    await w.close();
    assert.deepEqual(w.of("p2"), []);
});

test("switched while its stream is being looked up: not found, and nothing keeps listening", async () => {
    const w = world();
    w.asks = async () => { w.asks = async () => {}; w.core("p2"); }; // (Vera's viewer hasn't followed, and both can be "main")
    const { found } = await w.tracker.prepare(URL);
    assert.equal(found, null);
    assert.equal(w.listeners.size, 0);
    assert.equal(w.window.__dxbiExternal, undefined);
});

test("there and back between two reports: it stays let go of", async () => {
    const w = world({ events: false });
    await w.open();
    await w.at(600);
    const before = w.writes.length;
    w.choose("v2");
    w.choose("v1");
    await w.at(3500);
    await w.close();
    assert.equal(w.writes.length, before);
});

test("the same viewer under the id a sync gave them keeps the place", async () => {
    const w = world();
    w.stremio = "s1";
    await w.open();
    await w.at(600);
    w.viewer = "v9";
    await w.at(601);
    await w.close();
    assert.equal(w.of("p1").at(-1), "Unload");
    assert.equal(w.saved.length, 1);
});

test("two viewers of one name that a sync made one: the place is still theirs", async () => {
    const w = world();
    await w.open();
    await w.at(600);
    w.was = { v1: "v0" };
    w.viewer = "v0";
    await w.at(601);
    await w.close();
    assert.equal(w.of("p1").at(-1), "Unload");
    assert.equal(w.saved.length, 1);
});

test("a late answer about an earlier sign-out doesn't stop a video started since", async () => {
    const w = world();
    await w.open();
    for (const fn of w.listeners) fn({ name: "CoreEvent", args: { event: "SessionDeleted", args: { auth_key: "old" } } });
    await w.at(600);
    await w.close();
    assert.equal(w.saved.length, 1);
});

test("the last title's player closing while the next one opens leaves the next one alone", async () => {
    const w = world();
    const { found } = await w.tracker.prepare(URL);
    w.tracker.onClosed();
    await settle();
    await w.tracker.start(found);
    await w.at(600);
    w.tracker.onClosed();
    await settle();
    assert.equal(w.saved.length, 1);
    assert.equal(w.listeners.size, 0);
});

test("dropped: nothing is written, and nothing keeps listening", async () => {
    const w = world();
    const { found } = await w.tracker.prepare(URL);
    w.tracker.drop(found);
    await settle();
    assert.deepEqual(w.writes, []);
    assert.equal(w.listeners.size, 0);
    assert.equal(w.window.__dxbiExternal, undefined);
});

test("one refused late leaves the video opened after it alone", async () => {
    const w = world();
    const { found: late } = await w.tracker.prepare(URL);
    await w.open();
    await w.at(600);
    w.tracker.drop(late);
    await settle();
    await w.at(601);
    await w.close();
    assert.equal(w.saved.length, 1);
    assert.equal(w.listeners.size, 0);
});

test("one allowed late never gives its place to the video found after it", async () => {
    const w = world();
    const { found: late } = await w.tracker.prepare(URL);
    await w.tracker.prepare(URL);
    await w.tracker.start(late);
    await w.at(600);
    await w.close();
    assert.deepEqual(w.writes, []);
});

test("after a switch the card with the title goes at the next report, and isn't filled in again", async () => {
    const w = world();
    await w.open();
    await w.at(600);
    assert.deepEqual(w.card.slice(-2), ["Quiet Harbour", 600]);
    w.core("p2");
    w.card.length = 0;
    await w.at(601);
    assert.deepEqual(w.card, ["hidden"]);
    await w.at(602);
    assert.deepEqual(w.card, ["hidden"]);
    assert.equal(w.listeners.size, 0);
});

test("the card counts on while the stream isn't loaded into Stremio's player yet", async () => {
    const w = world();
    const { found } = await w.tracker.prepare(URL); // (Stremio's player page still has it: start() waits for that)
    const starting = w.tracker.start(found);
    await w.at(3);
    assert.deepEqual(w.card.slice(-2), ["Quiet Harbour", 3]);
    w.tracker.finish(false);
    await starting;
});

test("a look-up that ends after a newer one's leaves the newer one", async () => {
    const w = world();
    let answer;
    w.asks = () => { w.asks = async () => {}; return new Promise((r) => { answer = r; }); };
    const first = w.tracker.prepare(URL);
    await settle();
    const { found: second } = await w.tracker.prepare(URL);
    answer();
    assert.equal((await first).found, null);
    assert.equal(w.window.__dxbiExternal.opened, second.opened);
    assert.equal(w.listeners.size, 1, "only the newer one listens");
});

test("someone else chosen while the stream is still being loaded: the card goes at the next report", async () => {
    const w = world({ events: false });
    const { found } = await w.tracker.prepare(URL);
    const starting = w.tracker.start(found); // (waits for Stremio's player page)
    w.choose("v2");
    await w.at(3);
    assert.equal(w.card.at(-1), "hidden");
    await starting;
    assert.deepEqual(w.writes, []);
});
