import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { createPlaybackSession } from "../../bridge/playback-session.js";
import { playbackBindings } from "../playback-vm.mjs";
import { androidKtPath, repoRoot as _veraRepoRoot } from "../repo.mjs";

const root = (process.env.VERA_ANDROID_BUILD || _veraRepoRoot);
const read = (name) => readFileSync(join(root, "tv/app/src", name), "utf8").replaceAll("\r\n", "\n");
const engine = () => read("main/assets/dxbi-engine.js");
const player = () => read("main/assets/dxbi-tv.js");
const phone = (name) => readFileSync(androidKtPath(name), "utf8").replaceAll("\r\n", "\n");
const native = (name) => read("main/java/com/notdxbi/dxbi/tv/" + name);
const block = (source, start, end) => {
    const from = source.indexOf(start);
    assert.ok(from >= 0, "missing " + start);
    const to = source.indexOf(end, from + start.length);
    assert.ok(to > from, "missing " + end);
    return source.slice(from, to);
};

test("Android search publishing uses the query, viewer and request of the returned rows", { skip: !root }, async () => {
    const code = block(engine(), "  async function veraReadSearch(", "\n  const watched");
    const request = { id: "1", viewer: "A", query: "Dune" };
    const state = { selected: { extra: [["search", "Dune"]] }, catalogs: ["Dune"] };
    let get;
    const ctx = vm.createContext({
        veraSearchReady: request,
        window: { __dxbi: { veraViewer: () => "A" } },
        core: () => ({ getState: () => get() }),
        view: (_field, data) => ({ catalogs: data.catalogs }),
        veraProfileSettled: async () => true,
    });
    get = () => state;
    const readSearch = vm.runInContext(code + "\nveraReadSearch", ctx);
    assert.deepEqual(JSON.parse(JSON.stringify(await readSearch())), { catalogs: ["Dune"], request: "1" });
    get = () => ({ ...state, selected: { extra: [["search", "Alien"]] } });
    assert.equal(await readSearch(), null);
    let reply;
    get = () => new Promise((resolve) => { reply = resolve; });
    const old = readSearch();
    ctx.veraSearchReady = { id: "2", viewer: "A", query: "Alien" };
    reply(state);
    assert.equal(await old, null);
    ctx.veraSearchReady = request;
    ctx.window.__dxbi.veraViewer = () => "B";
    get = () => state;
    assert.equal(await readSearch(), null);
    assert.match(phone("Stremio.kt"), /optString\("request"\) == request\.id/);
});

test("Library remove and hide, including Undo, carry the held profile into the page", { skip: !root }, async () => {
    const source = engine();
    const dx = block(source, "    async dx(", "\n    },") + "\n    }";
    const calls = [];
    const window = { __dxbi: { veraViewer: () => "B", phone: {
        veraSearchList: (...args) => { calls.push(args); return { ok: true }; },
        veraHide: (...args) => { calls.push(args); return { hidden: false }; },
    } } };
    let settled = true;
    const api = vm.runInNewContext("({" + dx + "})", {
        window, veraRulesChanged() {}, veraPhone: () => window.__dxbi.phone, VERA_LISTS: {},
        veraProfileSettled: async () => settled,
    });
    for (const method of ["phone.veraSearchList", "phone.veraHide"]) {
        await assert.rejects(api.dx({ method, args: ["title"], viewer: "A" }), /profile changed/i);
    }
    assert.equal(calls.length, 0);
    await api.dx({ method: "phone.veraSearchList", args: ["title", true], viewer: "B" });
    assert.deepEqual(calls, [["title", true]]);
    settled = false; // (Stremio still on the other profile, mid-switch)
    await assert.rejects(api.dx({ method: "phone.veraHide", args: ["title"], viewer: "B" }), /profile changed/i);
    assert.equal(calls.length, 1);
    const library = phone("ui/library/VeraLibrary.kt");
    for (const method of ["veraSearchList", "veraHide"]) {
        assert.equal(library.match(new RegExp('veraCallForViewer\\(who, "phone\\.' + method + '"', "g"))?.length, 2);
    }
});

test("a search typed at any moment runs: right after start, mid-switch, and after a profile event", { skip: !root }, async () => {
    // (REV 53: the first version asked for a viewer-to-profile record made only when Home's extras loaded, and a
    // profile event dropped the search waiting: "Searching…" for good. Now: Vera's viewer and Stremio's profile agree)
    const source = engine();
    assert.doesNotMatch(source, /veraViewerProfiles|veraCoreProfile/);
    const helpers = block(source, "  async function veraProfileSettled(", "\n  async function veraReadSearch(");
    let selected = "core-B", want = "core-A", viewer = "A";
    const ctx = vm.createContext({
        window: { __dxbi: { veraViewerProfile: () => want, veraViewer: () => viewer } },
        core: () => ({ getState: async () => ({ userProfiles: [{ _id: "core-A", selected: selected === "core-A" }, { _id: "core-B", selected: selected === "core-B" }] }) }),
        setTimeout, Date,
    });
    vm.runInContext(helpers, ctx);
    assert.equal(await vm.runInContext("veraProfileSettled()", ctx), false, "mid-switch: Stremio still on B");
    setTimeout(() => { selected = "core-A"; }, 300);
    assert.equal(await vm.runInContext("veraWaitSettled(() => true)", ctx), true, "waits, then runs once they agree");
    want = "";
    assert.equal(await vm.runInContext("veraProfileSettled()", ctx), true, "Stremio's profiles off: nothing to wait for");
    want = "core-A"; selected = "core-B";
    let current = true;
    setTimeout(() => { current = false; }, 300);
    ctx.isCurrent = () => current;
    assert.equal(await vm.runInContext("veraWaitSettled(isCurrent)", ctx), false, "a newer search takes over: this one stops");
    const events = block(source, '      if (event.args.event === "ProfileSwitched" || event.args.event === "UserAuthenticated") {', "\n      send({ type: \"event\"");
    assert.match(events, /if \(veraSearchLatest\) ops\.veraSearch\(veraSearchLatest\);/);
    assert.doesNotMatch(events, /veraSearchLatest = null/);
    assert.match(source, /if \(!\(await veraWaitSettled\(current\)\)\) return;/);
});

test("late native progress is dropped even after reopening the same route", { skip: !root }, () => {
    const source = player();
    const code = block(source, "  tv.onProgress = ", "\n  };") + "\n  };";
    const actions = [];
    let viewer = "A";
    const win = { __dxbi: { veraViewer: () => viewer } };
    const session = createPlaybackSession();
    session.promotePlaying({ hash: "#/player/episode", playbackId: "second", viewer: "A" });
    const ctx = {
        ...playbackBindings(win, { session }),
        tv: {},
        location: { hash: "#/player/episode" }, window: win, PHONE: false,
        playingSince: 0, silenceWebPlayer() {}, dispatch: (action) => actions.push(action), diary: { progress() {} },
    };
    vm.runInNewContext(code, ctx);
    ctx.tv.onProgress(1000, 2000, false, "first");
    assert.equal(actions.length, 0);
    ctx.tv.onProgress(1000, 2000, false, "second");
    assert.deepEqual(actions.map((action) => action.args.action), ["TimeChanged", "Seek", "PausedChanged"]);
    viewer = "B";
    ctx.tv.onProgress(1500, 2000, false, "second");
    assert.equal(actions.length, 3);
    assert.match(native("PlayerActivity.kt"), /onProgress\(exo\.currentPosition, duration, !exo\.isPlaying, veraPlaybackId, creditsAtSec, isSeek\)/);
    assert.match(native("MainActivity.kt"), /onProgress\(\$positionMs, \$durationMs, \$paused, \$\{JSONObject.quote\(playbackId\)\}, \$credits, \$seek\)/);
});

test("a watched reply can open a title only if Search still shows the same results context", { skip: !root }, () => {
    const search = phone("ui/search/VeraSearch.kt");
    const gridUi = phone("ui/search/SearchGridUi.kt");
    assert.match(search, /val watchedContext = remember\(viewerId, query\.trim\(\), f, likeOf, shelf\) \{ Any\(\) \}/);
    assert.match(search, /val activeWatchedContext by rememberUpdatedState\(watchedContext\)/);
    const watched = block(gridUi, 'val r = call("veraSearchWatched", arrayOf(o, !t.watched, viewerId))', 'val myList = VeraHoldAction(');
    assert.match(watched, /if \(activeWatchedContext\(\) !== watchedContext\) return@launch\s+if \(!r\.optBoolean\("direct"\)\) onOpen\(t\)/);
});
