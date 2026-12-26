// A video open in mpv or VLC keeps the place of whoever opened it (vera/proofs/ExternalPlayerSpec.lean). The tracker runs
// its real page code against a made-up core that keeps each write with the profile it landed in.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadTsModule } from "./helpers.mjs";

const URL = "https://files.test/quiet-harbour.mkv";
const HOUR = 3600;
const settle = () => new Promise((r) => setTimeout(r, 5));

function world({ events = true, type = "series" } = {}) {
    const w = { viewer: "v1", profile: "p1", writes: [], saved: [], listeners: new Set() };
    const video = { id: "tt99999901:1:1", season: 1, episode: 1 };
    const found = {
        selected: { stream: { url: URL }, streamRequest: { path: { id: type === "series" ? video.id : "tt99999901" } } },
        stream: { content: { url: URL } },
        metaItem: { content: { id: "tt99999901", name: "Quiet Harbour", videos: type === "series" ? [video] : [] } },
    };
    let loaded = found; // (Stremio's player page, before Vera leaves it)
    const core = {
        getState: async () => structuredClone(loaded || { selected: null }),
        dispatch: (action) => {
            const name = action.args?.action || action.action;
            if (action.action === "Load") loaded = found;
            if (action.action === "Unload") loaded = null;
            w.writes.push([w.profile, name]);
        },
    };
    const window = { __dxbi: { veraViewer: () => w.viewer } };
    if (events) window.__veraOnCoreEvent = (fn) => { w.listeners.add(fn); return () => w.listeners.delete(fn); };
    const evaluate = async (js) => new Function("window", "core", `return ${js}`)(window, core);
    const { externalPlayerTracker: tracker } = loadTsModule("src/preload/ui/externalPlayerTracker.ts", {
        "../../utils/logger": { getLogger: () => ({ info() {}, warn() {}, error() {} }) },
        "../../utils/Helpers": { default: { _eval: evaluate } },
        "./externalPlayerProgress": { externalPlayerProgress: { show() {}, hide() {}, update() {}, saved: (...a) => w.saved.push(a) } },
    }, { window, location: { hash: "#/" } });
    w.tracker = tracker;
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
