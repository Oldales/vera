// Formerly vera/test/rev58-android.test.mjs (REV 58)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { veraRetryStream } from "../../bridge/playback/retry-close.js";
import { androidKtPath, repoRoot as _veraRepoRoot } from "../repo.mjs";

const root = (process.env.VERA_ANDROID_BUILD || _veraRepoRoot);
const read = (name) => readFileSync(join(root, "tv/app/src", name), "utf8").replaceAll("\r\n", "\n");
const engine = () => read("main/assets/dxbi-engine.js");
const phone = (name) => readFileSync(androidKtPath(name), "utf8").replaceAll("\r\n", "\n");
const block = (source, start, end) => {
    const from = source.indexOf(start);
    assert.ok(from >= 0, "missing " + start);
    const to = source.indexOf(end, from + start.length);
    assert.ok(to > from, "missing " + end);
    return source.slice(from, to);
};

test("the page rechecks the viewer after awaiting the core profile before changing the library", { skip: !root }, async () => {
    const dx = block(engine(), "    async dx(", "\n    },") + "\n    }";
    let viewer = "A";
    let finish;
    let calls = 0;
    const window = { __dxbi: { veraViewer: () => viewer, phone: { veraSearchList: () => ++calls } } };
    const api = vm.runInNewContext("({" + dx + "})", {
        window, veraRulesChanged() {}, veraPhone: () => window.__dxbi.phone, VERA_LISTS: {},
        veraProfileSettled: () => new Promise((resolve) => { finish = resolve; }),
    });
    const stale = api.dx({ method: "phone.veraSearchList", viewer: "A" });
    viewer = "B";
    finish(true);
    await assert.rejects(stale, /profile changed/i);
    assert.equal(calls, 0);
    const active = api.dx({ method: "phone.veraSearchList", viewer: "B" });
    finish(true);
    assert.equal(await active, 1);
});

test("a party asked for while the page was loading, or as the account changed, isn't started for who is here by then", { skip: !root }, async () => {
    const dx = block(engine(), "    async dx(", "\n    },") + "\n    }";
    let account = 1, finish, starts = 0, user = "u1";
    const plugin = { veraViewer: () => "main", veraResumeGeneration: () => account, phone: { party: { start: () => ++starts, join: () => ++starts } } };
    const window = {};
    const api = vm.runInNewContext("({" + dx + "})", {
        window, setTimeout, Date, veraRulesChanged() {}, veraPhone: () => null, VERA_LISTS: {},
        localStorage: { getItem: (key) => (key === "profile" ? JSON.stringify({ auth: { user: { _id: user } } }) : null) },
        veraProfileSettled: () => new Promise((resolve) => { finish = resolve; }),
    });
    const early = api.dx({ method: "phone.party.start", args: ["Sam"], viewer: "sam" });
    window.__dxbi = plugin;
    await assert.rejects(early, /profile changed/i);
    // (another account by the time the page has loaded, with the same id for its viewer)
    delete window.__dxbi;
    const before = api.dx({ method: "phone.party.join", args: ["ABCDEFGH2345", "Sam"], viewer: "main" });
    user = "u2";
    window.__dxbi = plugin;
    await assert.rejects(before, /profile changed/i);
    const across = api.dx({ method: "phone.party.join", args: ["ABCDEFGH2345", "Sam"], viewer: "main" });
    await new Promise((r) => setTimeout(r, 0));
    account = 2;
    finish(true);
    await assert.rejects(across, /profile changed/i);
    assert.equal(starts, 0);
    // both apps say who pressed
    const kotlin = phone("Stremio.kt"), swift = readFileSync(join(root, "ios/Dxbi/Engine/Stremio+Party.swift"), "utf8");
    for (const method of ["start", "join"]) {
        assert.match(kotlin, new RegExp(`intoParty\\("phone\\.party\\.${method}"`));
        assert.match(swift, new RegExp(`intoParty\\("phone\\.party\\.${method}"`));
    }
    assert.match(kotlin, /fun intoParty[\s\S]{0,300}viewer\.value\?\.id \?: return[\s\S]{0,200}put\("viewer", who\)/);
    assert.match(swift, /func intoParty[\s\S]{0,300}viewer\?\.id else \{ return[\s\S]{0,200}"viewer": who/);
});

test("typed search stays pending during a slow Stremio profile switch and still starts once settled", { skip: !root }, async () => {
    const code = block(engine(), "  async function veraProfileSettled(", "\n  const watched");
    let now = 0, active = "B";
    const state = { selected: { extra: [["search", "Dune"]] } };
    const api = vm.runInNewContext(code + "\n;({ veraWaitSettled, veraReadSearch })", {
        Date: { now: () => now },
        setTimeout(resolve, delay) { now += delay; if (now >= 20000) active = "A"; resolve(); },
        window: { __dxbi: { veraViewerProfile: () => "A", veraViewer: () => "A" } },
        core: () => ({ getState: (field) => field === "ctx" ? { userProfiles: [{ _id: active, selected: true }] } : state }),
        veraSearchReady: { id: "1", viewer: "A", query: "Dune" }, view: () => ({}),
    });
    assert.equal(await api.veraReadSearch(), null, "a matching query from B does not belong to A");
    assert.equal(await api.veraWaitSettled(() => true), true);
    assert.equal(active, "A", "did not proceed after the old 15-second deadline");
    assert.equal((await api.veraReadSearch()).request, "1");
});

test("Home recommendation requests and displayed rows both carry their viewer", { skip: !root }, () => {
    const stremio = phone("Stremio.kt");
    const home = phone("ui/home/VeraHomeRows.kt");
    assert.match(phone("ui/HomeScreen.kt"), /veraHomeRows\(who, forYou, veraFresh, veraMoodRows,/);
    assert.doesNotMatch(stremio, /saved\("x\.(veraForYou|veraFresh)"\)/);
    for (const [method, row] of [["forYou", "forYou"], ["veraNewForYou", "veraFresh"]]) {
        assert.match(stremio, new RegExp('veraCallForViewer\\(who, "phone\\.' + method + '"'));
        assert.match(stremio, new RegExp(row + '\\.value = who to'));
    }
    assert.match(home, /forYou\.takeIf \{ it\?\.first == who \}\?\.second/);
    assert.match(home, /fresh\.takeIf \{ it\?\.first == who \}\?\.second/);
});

test("Best match carries the name's place and uses literal names to break ties", { skip: !root }, () => {
    const search = read("main/java/com/notdxbi/dxbi/tv/ranking/VeraSearchRankingCore.kt");
    assert.match(search, /val p = searchPlacePrepared\(t, nt, qt, ai\)/);
    assert.match(search, /compareBy<BestEntry> \{ it\.bestPlace \}\s+\.thenBy \{ it\.place \}\s+\.thenBy \{ it\.withJoins \}\s+\.thenBy \{ it\.notExact \}/);
    assert.match(search, /notExact = !searchExactNamePrepared\(t, nt, qt\)/);
});

test("a typed result can open the hold menu and My List offers the inverse action as Undo", { skip: !root }, () => {
    const search = phone("ui/search/VeraSearchTyped.kt") + "\n" + phone("ui/search/SearchGridUi.kt");
    // (REV 66: held through the shared poster, VeraHoldMenu.kt)
    assert.match(search, /VeraHoldBox\(Modifier\.fillMaxWidth\(\)\.aspectRatio\(2f \/ 3f\), RoundedCornerShape\(VeraRadius\.Poster\), onOpen = \{ onOpen\(art\.preview\(t\)\) \}, onHold = \{ onHold\(t\) \}, page = t\)/);
    const list = block(search, 'val changed = callFor(who, "veraSearchList"', '    VeraHoldMenu(');
    assert.match(list, /"Undo",[\s\S]*SnackbarResult\.ActionPerformed[\s\S]*callFor\(who, "veraSearchList", arrayOf\(o, t\.inLibrary\)\)/);
});

test("automatic playback retry skips rejected links and same-quality redirects to already tried streams", { skip: !root }, async () => {
    const retry = veraRetryStream;
    const [a, b, c, d] = ["a", "b", "c", "d"].map((n) => "#/player/" + n);
    const checked = [];
    const playback = { hash: a, veraNext: [a, b, c, d], veraTried: [] };
    const check = async (link) => { checked.push(link); return link === b ? a : link === c ? null : link; };
    assert.equal(await retry(playback, check, () => true), d);
    assert.deepEqual(checked, [b, c, d]);
    assert.deepEqual([...playback.veraTried], [a, b, c, d]);
    assert.equal(await retry({ ...playback, hash: d }, check, () => true), null);
    assert.equal(await retry({ ...playback, veraTried: [], hash: a }, async (link) => link, () => true), b, "fresh replay starts over");
    let finish;
    let current = true;
    const stale = retry({ ...playback, veraTried: [], hash: a }, () => new Promise((resolve) => { finish = resolve; }), () => current);
    current = false;
    finish(b);
    assert.equal(await stale, null);
});

test("late Continue Watching validation leaves a newer playback request alone", { skip: !root }, async () => {
    const code = block(engine(), "    async play({ link, fromStart, nextToken,", "\n    // dx.bi's own features");
    let finish;
    const errors = [];
    const window = { __dxbi: { veraViewer: () => "A", phone: {
        veraLinkHidden: () => new Promise((resolve) => { finish = resolve; }),
    } }, __dxbiEngine: { veraResumeFailed: (r) => errors.push(r) } };
    const location = { hash: "#/board" };
    window.__dxbiTv = { playHash: (link) => link, playCalledOff: () => false, playRoute: (link) => { location.hash = link; } };
    const api = vm.runInNewContext("let veraPlaybackRequest = 0; ({" + code + "})", { location, window, veraAdultStartVerdict: async () => "allow", playCheckMs: 100 });
    const old = { link: "#/player/old", type: "series", id: "old" };
    assert.equal(await api.play({ link: old.link, viewer: "B", target: "Cast" }), false);
    assert.deepEqual(JSON.parse(JSON.stringify(await api.veraResume({ ...old, viewer: "B" }))), { ok: false, routeBad: false, superseded: true });
    assert.equal(location.hash, "#/board");
    for (const hidden of [false, true]) {
        const waiting = api.veraResume(old);
        await api.play({ link: "#/player/new" });
        finish(hidden);
        // (a newer play took over: superseded, never the route's fault)
        assert.deepEqual(JSON.parse(JSON.stringify(await waiting)), { ok: false, routeBad: false, superseded: true });
        assert.equal(location.hash, "#/player/new");
        assert.deepEqual(errors, []);
    }
});

test("the typed genre shortcut checks for a changed search after loading genres", { skip: !root }, () => {
    const search = phone("ui/search/VeraSearch.kt");
    assert.match(search, /val c = call\("veraSearchConfig", type\)\s+if \(activeWatchedContext !== watchedContext \|\| stremio\.viewer\.value\?\.id != viewerId\) return@launch\s+val genre/);
});
