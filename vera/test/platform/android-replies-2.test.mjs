import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { deflateSync } from "node:zlib";
import { createHostAdapter } from "../../bridge/host.js";
import { createPlaybackSession } from "../../bridge/playback-session.js";
import { linkedStream, selectsLinkedStream, selectsLinkedTitle } from "../../bridge/playback/stream-resolve.js";
import { playbackBindings } from "../playback-vm.mjs";
import { androidKtPath, repoRoot as _veraRepoRoot, sliceBetween } from "../repo.mjs";

// REV 53's second round of reply checks on the phone (the review's findings): Search's hold menu acts for the profile
// that held the title; a playback is the viewer's who started it; "Searching…" ends when no addon can search; Library's
// mark opens a title only over the same wall; an offline replay's close is its own playback's.
const root = (process.env.VERA_ANDROID_BUILD || _veraRepoRoot);
const skip = !root ? "no Android patch in this build: checked in the Android job" : false;
const read = (name) => readFileSync(join(root, "tv/app/src", name), "utf8").replaceAll("\r\n", "\n");
const phone = (name) => readFileSync(androidKtPath(name), "utf8").replaceAll("\r\n", "\n");

test("Search's Hide, its Undo and My List go to the profile that held the title, and say when they failed", { skip }, () => {
    const s = phone("ui/search/VeraSearch.kt");
    const gridUi = phone("ui/search/SearchGridUi.kt");
    assert.match(s, /suspend fun callFor\(who: String\?, method: String, vararg args: Any\?\): JSONObject =\n\s+stremio\.veraCallForViewer\(who, "phone\.\$method", \*args\)/);
    assert.doesNotMatch(s + "\n" + gridUi, /\bcall\("veraHide"|\bcall\("veraSearchList"/, "no hold-menu change without its profile");
    assert.match(gridUi, /val hiddenRes = callFor\(who, "veraHide", arrayOf<Any\?>\(t\.type, t\.id, t\.name, t\.poster, true\)\)/);
    assert.match(gridUi, /val undone = callFor\(who, "veraHide", arrayOf<Any\?>\(t\.type, t\.id, t\.name, t\.poster, false\)\)/);
    assert.match(gridUi, /check\(hiddenRes\.optBoolean\("hidden"\)\)/);
    assert.match(gridUi, /check\(!undone\.optBoolean\("hidden", true\)\)/);
    assert.match(gridUi, /val changed = callFor\(who, "veraSearchList", arrayOf\(o, !t\.inLibrary\)\)\n\s+if \(stremio\.viewer\.value\?\.id != who\) return@launch\n\s+check\(changed\.optBoolean\("ok"\)\)/);
});

test("a playback is the viewer's who started it: a change while it's set up drops it", { skip }, async () => {
    const t = read("main/assets/dxbi-tv.js");
    const start = sliceBetween(t, "  async function buildPlaybackPayload(", "native.play(JSON.stringify(playback));");
    assert.match(start, /viewer: pending\.viewer,/);
    assert.doesNotMatch(start, /viewer: \(dx && dx\.veraViewer/);
    let viewer = "A";
    const ended = [];
    const win = { __dxbi: { veraViewer: () => viewer } };
    const session = createPlaybackSession();
    session.armLaunch({ hash: "#/player/x", nextToken: 27 });
    const native = { veraNextEnd: (token) => ended.push(token) };
    const ctx = {
        ...playbackBindings(win, { session, native }),
        location: { hash: "#/player/x" },
        tv: {}, PHONE: true,
        native,
        window: win,
        prepareHandoff: async (_hash, _pending, current) => {
            assert.equal(current(), true);
            viewer = "B";
            assert.equal(current(), false);
        },
    };
    const api = vm.runInNewContext(
        t.slice(t.indexOf("  async function startHandoff(reopen = false) {"), t.indexOf("  async function prepareHandoff(")) +
        '\n({ startHandoff, current: () => session.getActive() })', ctx,
    );
    await api.startHandoff();
    assert.equal(api.current(), null);
    assert.deepEqual(ended, [27]);
});

test("an explicit request can reopen the same route and only its cover and destination are used", { skip }, async () => {
    const t = read("main/assets/dxbi-tv.js");
    const code = t.slice(t.indexOf("  tv.playHash ="), t.indexOf("  async function prepareHandoff("));
    const calls = [];
    const location = new URL("https://web.stremio.com/#/player/x");
    let viewer = "A";
    const win = { __dxbi: { veraViewer: () => viewer } };
    const session = createPlaybackSession();
    session.promotePlaying({ hash: location.hash, playbackId: "old", nextToken: 24 });
    session.markCalledOff(23);
    session.armLaunch({ hash: location.hash, nextToken: 25, viewer: "A" });
    const native = { veraNextEnd: (token) => calls.push(["end", token]) };
    const ctx = {
        ...playbackBindings(win, { session, native }),
        location, URL, tv: {}, window: win, PHONE: true,
        native,
        prepareHandoff: async (_hash, pending, current) => {
            assert.equal(current(), true);
            calls.push(["play", pending.nextToken, pending.target, pending.previousPlaybackId, pending.savedReplay]);
            pending.launched = true;
        },
    };
    const api = vm.runInNewContext(`
        ${code}
        ({ ...tv, startHandoff })
    `, ctx);
    api.playRoute(location.hash, 23, "Cast");
    api.playRoute(location.hash, 26, "External");
    api.playRoute(location.hash, 26, "External");
    assert.deepEqual(calls, [["end", 25], ["play", 26, "External", "old", undefined]]);
    assert.equal(api.canReplaySaved(), false, "a background replay cannot replace this handoff");
    api.playRoute("#/player/x?title=A &name=É", 0, "Download");
    assert.equal(location.hash, "#/player/x?title=A%20&name=%C3%89");
    await api.startHandoff();
    api.playRoute(location.hash, 0, undefined, "replay-1");
    assert.deepEqual(calls.slice(-2), [
        ["play", 0, "Download", "old", undefined],
        ["play", 0, undefined, "old", "replay-1"],
    ]);
    api.playRoute("#/player/before-profile-change", 27, "Cast");
    viewer = "B";
    await api.startHandoff();
    assert.deepEqual(calls.at(-1), ["end", 27]);
    assert.equal(calls.filter(([kind]) => kind === "play").length, 3);
});

test("a rejected download replay clears only the route that asked for it", { skip }, () => {
    const t = read("main/assets/dxbi-tv.js");
    const code = t.slice(t.indexOf("  tv.discardSavedReplay ="), t.indexOf("  async function startHandoff("));
    const session = createPlaybackSession();
    session.promotePlaying({ playbackId: "replay", hash: "#/player/download", veraSavedReplay: "request" });
    const calls = [];
    const ctx = { ...playbackBindings({}, { session }), tv: {}, location: { hash: "#/player/download" }, history: { back: () => calls.push("back") } };
    const current = vm.runInNewContext(`
        ${code}
        ({ state: () => session.getActive(), setPending: (pending) => { session.armLaunch({ hash: pending.hash }); } })
    `, ctx);
    ctx.tv.discardSavedReplay("stale");
    assert.equal(current.state().playbackId, "replay");
    current.setPending({ hash: "#/player/user-play" });
    ctx.tv.discardSavedReplay("replay");
    assert.equal(current.state(), null);
    assert.deepEqual(calls, []);
});

test("leaving Watch Party while its replacement is being prepared cancels the launch", { skip }, async () => {
    const t = read("main/assets/dxbi-tv.js");
    const code = t.slice(t.indexOf("  async function startHandoff("), t.indexOf("  async function prepareHandoff("));
    const calls = [];
    let joined = true;
    const win = {};
    const native = { control: (message) => calls.push([message.cmd, message.playbackId]) };
    const session = createPlaybackSession();
    session.promotePlaying({ playbackId: "guest", hash: "#/player/old" });
    const ctx = {
        ...playbackBindings(win, { session, native }),
        location: { hash: "#/player/new" },
        history: { back: () => calls.push(["back"]) },
        tv: { partyRouteRequest: { hash: "#/player/new", wanted: () => joined } },
        window: win, PHONE: true,
        native,
        prepareHandoff: async (_hash, _pending, current) => {
            assert.equal(current(), true);
            joined = false;
            assert.equal(current(), false);
        },
    };
    const run = vm.runInNewContext(`
        ${code}
        startHandoff
    `, ctx);
    await run();
    assert.deepEqual(calls, [["back"], ["close", "guest"]]);
});

test("a Quality route rejects stale stream state for the same episode", { skip }, async () => {
    const selected = { url: "https://example.test/show-720.mkv" };
    const expected = { url: "https://example.test/show-1080.mkv" };
    const segment = encodeURIComponent(deflateSync(JSON.stringify(expected)).toString("base64"));
    const linked = await linkedStream(`#/player/${segment}/streams/meta/series/tt1/tt1%3A1%3A1`);
    assert.equal(selectsLinkedStream(selected, linked), false);
    assert.equal(selectsLinkedStream(expected, linked), true);
    assert.deepEqual(await linkedStream(`#/player/${segment}?request=2`), linked);
    assert.equal(selectsLinkedStream({ infoHash: "ABC", fileIdx: 3 }, { infoHash: "abc" }), false);
    const withHeaders = { ...expected, behaviorHints: { proxyHeaders: { request: { "User-Agent": "player" } } } };
    assert.equal(selectsLinkedStream(expected, withHeaders), false);
    assert.equal(selectsLinkedStream({ ...expected, url: "https://EXAMPLE.test:443/show-1080.mkv" }, expected), true);
    assert.equal(selectsLinkedStream({ ...expected, url: expected.url + "?token=one%2Ftwo" }, { url: expected.url + "?token=one/two" }), false);
    const withPaths = {
        metaRequest: { path: { type: "series", id: "pack:1" } },
        streamRequest: { path: { id: "episode:2" } },
    };
    assert.equal(selectsLinkedTitle(withPaths, ["series", "pack:2", "episode:2"]), false);
    assert.equal(selectsLinkedTitle(withPaths, ["series", "pack:1", "episode:3"]), false);
    assert.equal(selectsLinkedTitle(withPaths, ["series", "pack:1", "episode:2"]), true);
    assert.equal(selectsLinkedTitle(withPaths, []), true, "a standalone player link has no title yet");
});

test("abandoning a torrent prompt dismisses only its own Android dialog", { skip }, async () => {
    const calls = [];
    const host = createHostAdapter({
        askTorrent: (_token, id) => calls.push(["ask", id]),
        dismissTorrent: (_token, id) => calls.push(["dismiss", id]),
    }, "token");
    const api = {
        native: host.native,
        tv: { torrentAnswer: host.callbacks.torrentAnswer },
        dismissTorrentPrompt: host.callbacks.dismissTorrentPrompt,
    };
    const old = {};
    const current = {};
    const first = api.native.askTorrent(old);
    const second = api.native.askTorrent(current);
    api.tv.torrentAnswer(1, 1);
    api.dismissTorrentPrompt(old);
    api.tv.torrentAnswer(2, 0);
    assert.deepEqual(await Promise.all([first, second]), [2, 0]);
    const third = api.native.askTorrent(current);
    api.dismissTorrentPrompt(current);
    api.tv.torrentAnswer(3, 1);
    assert.equal(await third, 2);
    assert.deepEqual(calls, [["ask", 1], ["ask", 2], ["ask", 3], ["dismiss", 3]]);
});

test("an answer with no rows at all is done: no \"Searching…\" for good", { skip }, () => {
    const s = phone("ui/search/VeraSearch.kt") + "\n" + phone("ui/search/VeraSearchTyped.kt");
    // (REV 118: searchWaiting, which an AI search list holds up only while nothing else has answered)
    assert.match(s, /val liveSearching = !resultsCurrent \|\| searchWaiting\(results\)/);
    assert.match(s, /val searching = !current \|\| searchWaiting\(results\)/);
    assert.doesNotMatch(s, /val (live)?[sS]earching = results\.isEmpty\(\) \|\|/);
    // (main quest phase 2: the answer's phases; answered with no rows at all is its own message, not "Nothing called")
    assert.match(s, /TypedPhase\.Empty ->[\s\S]{0,200}if \(results\.isEmpty\(\) && current\)\s+SearchNoneMessage\(VeraUiIcons\.Search, "No search addons here\.", "None of this profile's addons can search\."\)/);
});

test("Library's mark opens the title's page only over the same wall", { skip }, () => {
    const l = phone("ui/library/VeraLibrary.kt");
    assert.match(l, /val watchedContext = remember\(viewerId, tabKey, q, choice\) \{ Any\(\) \}/);
    assert.match(l, /if \(r\?\.optBoolean\("direct"\) != true\) \{ if \(activeWatchedContext === at\) onOpen\(h\.t\); return@launch \}/);
    assert.match(l, /if \(stremio\.viewer\.value\?\.id == who && activeWatchedContext === at\) onOpen\(h\.t\)/);
});

test("an offline replay's close goes to its own playback only", { skip }, () => {
    const v = phone("ui/library/VeraSaved.kt");
    const main = read("main/java/com/notdxbi/dxbi/tv/MainActivity.kt");
    assert.match(main, /if \(Phone\.reportSavedPlayback\(this, json\)\) return[\s\S]*?cancelPendingPlayerLaunch\(\)[\s\S]*?Phone\.preparePlayback\(json\)\s+PlaybackBus\.started\(json\)/);
    assert.match(v, /val id = handed\.optString\("playbackId"\)/);
    assert.match(v, /val replayId = handed\.optString\("veraSavedReplay"\)\.takeIf \{ it\.isNotEmpty\(\) \} \?: return false/);
    assert.match(v, /replaying\?\.takeIf \{ it\.id == replayId \}/);
    assert.match(v, /!replayMayRun\(s\) \|\| id\.isEmpty\(\)[\s\S]*?reject\(id\)\s+return true[\s\S]*?PlaybackBus\.started\(json\)/);
    assert.equal(v.match(/PlaybackBus\.closed\([\s\S]*?playbackId = id,/g)?.length, 1);
    const bus = read("main/java/com/notdxbi/dxbi/tv/PlaybackBus.kt");
    assert.match(bus, /if \(playbackId != null && playbackId != stream\.optString\("playbackId"\)\) return/);
});
