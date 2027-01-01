// Vera TV2, Step 4: the film and series title pages (vera/tv2/title.js). Runs the real module, with the real TV2 core
// (vera/tv2/core.js) and the real Play rules (veraNextUp / veraFirstOut from vera/core/episodes.js), in a small fake page.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import vm from "node:vm";
import { veraOut, veraNextUp, veraFirstOut } from "../../core/episodes.js";
import { adultGlobals } from "../adult-globals.mjs";
import { repoRoot } from "../repo.mjs";
import { loadTv2Screen, readTv2Screen, tv2ScreenFiles } from "../tv2-dom.mjs";

const read = (rel) => readFileSync(join(repoRoot, rel), "utf8").replace(/\r\n/g, "\n");
const titleSrc = readTv2Screen("title");
const cssSrc = read("vera/tv2/title.css");
const DASH = "–";
const plain = (x) => JSON.parse(JSON.stringify(x));
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
// (every page made is torn down after its test: the module's refresh timers must not outlive it)
const live = [];
afterEach(() => { while (live.length) live.pop().teardown(); });

// ---- a tiny fake page: enough for the module's own DOM calls ----
class FakeClassList {
    constructor() { this.set = new Set(); }
    add(...c) { c.forEach((x) => this.set.add(x)); }
    remove(...c) { c.forEach((x) => this.set.delete(x)); }
    toggle(c, on) { const want = on === undefined ? !this.set.has(c) : !!on; if (want) this.set.add(c); else this.set.delete(c); return want; }
    contains(c) { return this.set.has(c); }
}
class FakeEl {
    constructor(name = "div") {
        this.tagName = name.toUpperCase();
        this.classList = new FakeClassList();
        this.dataset = {};
        this.attrs = {};
        this.children = [];
        this.listeners = [];
        this.innerHTML = "";
        this.isConnected = true;
        this.removed = false;
        this.focused = 0;
        this.offsetParent = {};
    }
    set className(v) { this.classList = new FakeClassList(); String(v).split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c)); }
    get className() { return [...this.classList.set].join(" "); }
    setAttribute(k, v) { this.attrs[k] = v; }
    appendChild(c) { this.children.push(c); return c; }
    addEventListener(t, f) { this.listeners.push([t, f]); }
    removeEventListener(t, f) { this.listeners = this.listeners.filter(([a, b]) => !(a === t && b === f)); }
    remove() { this.removed = true; this.isConnected = false; }
    focus() { this.focused++; }
    querySelector() { return null; }
    querySelectorAll() { return []; }
    closest() { return null; }
    contains(x) { return x === this; }
    getBoundingClientRect() { return { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 }; }
}

function page({ hash = "#/detail/movie/tt1", route = "detail", state = null, settings = {} } = {}) {
    const calls = { modals: [], toasts: [], dispatch: [], back: 0, navigate: [], replace: [], theatre: [], kids: [], hidden: [], list: [], browse: [] };
    const listeners = { window: [], removed: [] };
    const nav = new FakeEl("nav");
    const html = new FakeEl("html");
    const body = new FakeEl("body");
    const ctx = {
        console,
        setTimeout, clearTimeout, Promise, Date, JSON, Math, Map, Set, Number, String, Object, Array, encodeURIComponent, decodeURIComponent, parseFloat, parseInt,
        IN_TV: true,
        settings: { veraTvScreens: true, quickPlay: true, reviews: true, tmdbKey: "", liteMode: "off", ...settings },
        ICONS: { people: "<svg></svg>" },
        log() {},
        route,
        currentRoute: () => ctx.route,
        location: { hash, origin: "http://local" },
        history: {
            state: { idx: 3 },
            back() { calls.back++; },
            replaceState(_s, _t, h) { calls.replace.push(h); ctx.location.hash = h; },
        },
        window: {
            addEventListener(t, f, c) { listeners.window.push([t, f, c]); },
            removeEventListener(t, f, c) { listeners.removed.push([t, f, c]); },
            dispatchEvent() {},
            matchMedia: () => ({ matches: false }),
            innerWidth: 1280, innerHeight: 720,
        },
        PopStateEvent: class { constructor(type, init) { this.type = type; Object.assign(this, init); } },
        document: {
            documentElement: html,
            body,
            head: new FakeEl("head"),
            activeElement: null,
            createElement: (n) => new FakeEl(n),
            getElementById: () => null,
            querySelector: () => null,
            querySelectorAll: (sel) => (sel === '#app nav[class*="horizontal-nav-bar"]' ? [nav] : []),
            addEventListener() {},
        },
        core: () => ({
            getState: async (field) => (field === "meta_details" ? ctx.mdState : null),
            dispatch: async (action, field) => { calls.dispatch.push([action, field]); },
        }),
        mdState: state,
        navigate: (p) => { calls.navigate.push(p); },
        quickPlay: {
            on: true, intent: null, ensured: 0,
            veraIdx: () => 3,
            ensure() { this.ensured++; },
            label: (d) => d.label || "",
        },
        restrict: {
            allowed: new Set(), hiddenSet: new Set(),
            isAllowed(t, i) { return this.allowed.has(`${t}:${i}`); },
            toggleAllowed(t, i) { const k = `${t}:${i}`; calls.kids.push(k); if (this.allowed.has(k)) { this.allowed.delete(k); return false; } this.allowed.add(k); return true; },
            kidsAge: () => 0,
            isHidden(t, i) { return this.hiddenSet.has(`${t}:${i}`); },
            toggleHidden(info) { calls.hidden.push(info); this.hiddenSet.add(`${info.type}:${info.id}`); return true; },
        },
        viewers: { current: () => ({ id: "v1", name: "Sam" }) },
        reviews: {
            load: async () => ({ ids: { imdb: "tt1" }, scores: [{ source: "tomatoes", name: "Rotten Tomatoes", value: "92%" }], article: null }),
            wikipedia: async () => null,
            tmdb: async () => null,
        },
        veraSearch: {
            list: async (item, add, viewer) => { calls.list.push([item, add, viewer]); return { ok: true }; },
            watched: async () => ({ direct: true }),
        },
        theatre: { open: (o) => calls.theatre.push(o) },
        getInfo: async () => ({}),
        veraTvList: {
            take(state, items, options) { calls.taken = { state, items, options }; },
            build: (s) => (s.streams || []).flatMap((g) => g.content.content.map((st) => ({ st, addon: g.addon.manifest.name, d: { label: st.name } }))),
            options: async () => ({ limit: Infinity }),
        },
        veraOut, veraNextUp, veraFirstOut,
        // (P0-A: a picked row is checked against its title, as in the plugin)
        ...adultGlobals,
        veraPick: {
            order: (list) => [...list].sort((a, b) => String(a.st.name).localeCompare(String(b.st.name))),
            choose: (items) => ({ item: items.find((x) => /4K/.test(x.st.name)) || items[0], how: "best" }),
        },
        PopState: null,
    };
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    loadTv2Screen(ctx, "core");
    vm.runInContext(read("vera/core/title-model.js"), ctx);
    loadTv2Screen(ctx, "title");
    const T = vm.runInContext("VERA_TV2", ctx);
    // windows: recorded instead of drawn
    let open = [];
    T.openModal = (opts) => {
        const entry = {
            ...opts, closed: false, updates: [],
            backdrop: { isConnected: true },
            sheet: { contains: () => false },
            close(restore) { this.closed = true; this.restored = restore; this.backdrop.isConnected = false; open = open.filter((x) => x !== this); },
            update(h, sel) { this.html = h; this.updates.push([h, sel]); },
        };
        calls.modals.push(entry);
        open.push(entry);
        return entry;
    };
    T.hasModal = () => open.length > 0;
    T.closeAllModals = () => { [...open].forEach((e) => e.close(false)); };
    T.closeTopModal = () => { const e = open[open.length - 1]; if (e) e.close(true); return !!e; };
    T.toast = (m) => calls.toasts.push(m);
    T.register("browse", { open: (spec) => calls.browse.push(spec) });
    const mod = T.get("title");
    live.push(mod);
    return { ctx, T, mod, calls, nav, html, body, listeners };
}

// A page with the title already loaded (no mount), its buttons and cards as fake elements
function loaded(snap, extra, opts) {
    const p = page(opts);
    const els = new Map();
    p.mod.root = new FakeEl();
    p.mod.elFor = (r = p.mod.ui.row, c = p.mod.ui.col) => {
        const k = `${r}:${c}`;
        if (!els.has(k)) { const e = new FakeEl(); e.k = k; els.set(k, e); }
        return els.get(k);
    };
    p.mod.load(snap, extra);
    return { ...p, els };
}

const film = (over = {}) => ({
    id: "tt1", type: "movie", name: "Dune: Part Two",
    logo: "https://img.test/logo.png", background: "https://img.test/bg.jpg", poster: "https://img.test/poster.jpg",
    releaseInfo: "2024", runtime: "166 min", genres: ["Science Fiction", "Adventure", "Drama", "Action"],
    description: "Paul Atreides unites with the Fremen.", imdbRating: "8.5",
    links: [{ category: "Directors", name: "Denis Villeneuve" }, { category: "Cast", name: "Timothee Chalamet" }],
    ...over,
});
const ep = (season, episode, extra = {}) => ({ id: `tt2:${season}:${episode}`, season, episode, title: `S${season} episode ${episode}`, released: "2020-01-01T00:00:00Z", thumbnail: `https://img.test/${season}-${episode}.jpg`, ...extra });
const show = (videos, over = {}) => ({
    id: "tt2", type: "series", name: "Severance", logo: "", background: "https://img.test/sev.jpg", poster: "https://img.test/sev-poster.jpg",
    releaseInfo: "2022-", genres: ["Drama", "Mystery"], description: "Office workers split their memories.", imdbRating: "8.7",
    videos, ...over,
});
const sevVideos = () => [ep(1, 1, { watched: true }), ep(1, 2, { watched: true }), ep(1, 3, { watched: true }), ep(2, 1, { watched: true }), ep(2, 2, { progress: 20 }), ep(2, 3)];

test("title.js modules pass node --check, are TV-gated and have no import/export", () => {
    for (const rel of tv2ScreenFiles("title")) {
        execFileSync(process.execPath, ["--check", join(repoRoot, rel)]);
        const src = read(rel);
        assert.match(src, /^(?:\/\/.*\n)+if \(typeof __VERA_TARGET__ === "undefined" \|\| __VERA_TARGET__ === "tv"\) \{/, rel);
        assert.match(src, /\n}\n$/, rel);
        assert.doesNotMatch(src, /^\s*(import|export)\s/m, rel);
    }
    assert.match(titleSrc, /T\.register\("title", titleMod\)/);
});

test("film: logo sits bottom-left above the facts, ratings show a dash where missing, Play when never started", () => {
    const { mod } = loaded({ type: "movie", id: "tt1", meta: film(), lib: null }, { scores: [{ source: "tomatoes", value: "92%" }] });
    const top = mod.shown.parts.top;
    assert.ok(top.indexOf('class="vt-logo"') < top.indexOf('class="vt-facts"'), "logo box before the facts line");
    assert.match(top, /<div class="vt-logo"><img class="vt-logo-img" src="https:\/\/img\.test\/logo\.png" alt="Dune: Part Two"/);
    assert.match(top, /<span>2024<\/span><i class="dot"><\/i><span>2h 46m<\/span><i class="dot"><\/i><span>Science Fiction, Adventure, Drama<\/span>/);
    assert.match(top, /<i class="ib">IMDb<\/i>8\.5/);
    assert.match(top, /<i class="rt">RT<\/i>92%/);
    assert.ok(top.includes(`<i class="mc">MC</i>${DASH}`), "Metacritic missing: a dash");
    assert.ok(top.includes(`<i class="tm">TMDB</i>${DASH}`), "TMDB missing: a dash");
    assert.match(top, /Director <b>Denis Villeneuve<\/b>/);
    assert.match(top, /data-act="play">[\s\S]*?<span>Play<\/span><\/div>/);
    for (const label of ["My List", "Streams", "Mark watched", "Trailer", "More"]) assert.ok(top.includes(`<span class="l">${label}</span>`), label);
    assert.equal(mod.shown.parts.seasons, undefined, "a film has no Seasons shelf");
    assert.equal(mod.shown.parts.eps, undefined);
    assert.deepEqual(plain(mod.rows().map((r) => r.id)), ["top", "cast"]);
});

test("film: TMDB details fill certificate, TMDB rating, production and cast; no logo shows the name", () => {
    const tmdb = {
        runtime: 166, vote_average: 8.24, vote_count: 6000, overview: "x",
        release_dates: { results: [{ iso_3166_1: "US", release_dates: [{ certification: "" }, { certification: "PG-13" }] }] },
        production_companies: [{ id: 923, name: "Legendary Pictures", logo_path: "/leg.png" }],
        credits: { crew: [{ id: 1, name: "Denis Villeneuve", job: "Director", profile_path: "/dv.jpg" }], cast: [{ id: 2, name: "Zendaya", character: "Chani", profile_path: null }] },
    };
    const { mod } = loaded({ type: "movie", id: "tt1", meta: film({ logo: "" }), lib: null }, { tmdb });
    const top = mod.shown.parts.top;
    assert.match(top, /<span class="cert">PG-13<\/span>/);
    assert.match(top, /<i class="tm">TMDB<\/i>8\.2/);
    assert.match(top, /<div class="vt-logo"><h1 class="vt-name">Dune: Part Two<\/h1><\/div>/);
    assert.match(mod.shown.parts.brands, /<h2>Production<\/h2>[\s\S]*Legendary Pictures/);
    assert.match(mod.shown.parts.cast, /Denis Villeneuve[\s\S]*Director[\s\S]*Zendaya[\s\S]*Chani/);
    assert.match(mod.shown.parts.cast, /<span>Z<\/span>/, "no photo: initials");
});

test("film: Resume and its time left come from the saved position", () => {
    const lib = { _id: "tt1", removed: false, temp: false, state: { timeOffset: 3600000, duration: 9960000, video_id: "tt1" } };
    const { mod } = loaded({ type: "movie", id: "tt1", meta: film(), lib });
    assert.match(mod.shown.parts.top, /<span>Resume<\/span><span class="sm">· 1h 46m left<\/span>/);
    assert.match(mod.shown.parts.top, /<span class="l">In My List<\/span>/, "in the library: In My List");
    // finished (95% or more): Play again
    const done = loaded({ type: "movie", id: "tt1", meta: film(), lib: { ...lib, state: { timeOffset: 9900000, duration: 9960000, timesWatched: 1 } } }).mod;
    assert.match(done.shown.parts.top, /<span>Play<\/span><\/div>/);
    assert.match(done.shown.parts.top, /<span class="l">Mark as not watched<\/span>/);
});

test("series: opens on the season Resume points at, and the button, bar and time left agree", () => {
    const lib = { _id: "tt2", state: { video_id: "tt2:2:2", timeOffset: 600000, duration: 3000000 } };
    const { mod } = loaded({ type: "series", id: "tt2", meta: show(sevVideos()), lib });
    assert.equal(mod.ui.season, 2);
    assert.match(mod.shown.parts.top, /<span>Resume S2 · E2<\/span><span class="sm">· 40 min left<\/span>/);
    assert.match(mod.shown.parts.top, /<div class="vt-logo"><h1 class="vt-name">Severance<\/h1><\/div>/);
    assert.match(mod.shown.parts.top, /<span>2022–<\/span><i class="dot"><\/i><span>2 Seasons<\/span>/);
    assert.match(mod.shown.parts.seasons, /<h2>2 Seasons<\/h2>/);
    assert.match(mod.shown.parts.seasons, /data-k="seasons:1" data-season="2"/);
    assert.match(mod.shown.parts.seasons, /vt-season sel" tabindex="-1" data-k="seasons:1"/, "season 2 chosen (red)");
    const eps = mod.shown.parts.eps;
    assert.match(eps, /<h2>Season 2<\/h2><span>3 episodes<\/span>/);
    assert.match(eps, /data-video="tt2:2:2">[\s\S]*?<div class="pr"><i style="width:20%"><\/i><\/div>/, "bar = saved position (600/3000)");
    assert.match(eps, /Season 2 · 40 min left/, "card's time left = button's");
    assert.match(eps, /vt-ep watched" tabindex="-1" data-k="eps:0"[\s\S]*?class="tk"/, "watched tick");
    assert.deepEqual(plain(mod.rows().map((r) => r.id)), ["top", "seasons", "eps"]);
});

test("series: a finished episode means Play on the next one (Vera's veraNextUp), on that one's season", () => {
    const videos = sevVideos();
    videos[2] = ep(1, 3, { watched: true, progress: 100 });
    const lib = { _id: "tt2", state: { video_id: "tt2:1:3", timeOffset: 0, duration: 3000000 } };
    const { mod } = loaded({ type: "series", id: "tt2", meta: show(videos), lib });
    assert.equal(mod.model.resume.kind, "next");
    assert.equal(mod.model.resume.video.id, "tt2:2:1");
    assert.equal(mod.ui.season, 2);
    assert.match(mod.shown.parts.top, /<span>Play S2 · E1<\/span><\/div>/);
    // never watched: plain Play, season 1
    const fresh = loaded({ type: "series", id: "tt2", meta: show(sevVideos().map((v) => ({ ...v, watched: false, progress: 0 }))), lib: null }).mod;
    assert.equal(fresh.ui.season, 1);
    assert.match(fresh.shown.parts.top, /<span>Play<\/span><\/div>/);
});

test("series: OK on a season switches the episode shelf and keeps the season selected", () => {
    const { mod } = loaded({ type: "series", id: "tt2", meta: show(sevVideos()), lib: null });
    assert.equal(mod.ui.season, 1);
    mod.press("down");
    assert.equal(mod.ui.row, "seasons");
    assert.equal(mod.ui.col, 0, "enters on the chosen season");
    mod.press("right");
    mod.press("ok");
    assert.equal(mod.ui.season, 2);
    assert.equal(mod.ui.row, "seasons", "focus stays on the season");
    assert.equal(mod.ui.col, 1);
    assert.match(mod.shown.parts.eps, /<h2>Season 2<\/h2><span>3 episodes<\/span>/);
    assert.match(mod.shown.parts.eps, /data-video="tt2:2:1"/);
    assert.doesNotMatch(mod.shown.parts.eps, /data-video="tt2:1:1"/);
    assert.equal(mod.rows().find((r) => r.id === "eps").n, 3);
});

test("Play / Resume goes through Vera's Quick Play on Stremio's page (same history entry)", () => {
    const lib = { _id: "tt2", state: { video_id: "tt2:2:2", timeOffset: 600000, duration: 3000000 } };
    const { mod, ctx, calls, T, body } = loaded({ type: "series", id: "tt2", meta: show(sevVideos()), lib }, null, { hash: "#/detail/series/tt2" });
    assert.equal(mod.press("ok"), true);
    assert.equal(ctx.quickPlay.intent.hash, "#/detail/series/tt2/tt2%3A2%3A2");
    assert.equal(ctx.quickPlay.intent.idx, 3);
    assert.deepEqual(calls.replace, ["#/detail/series/tt2/tt2%3A2%3A2"], "replaceState, so Back still leaves the title");
    assert.equal(ctx.quickPlay.ensured, 1);
    assert.equal(T.isFinding(), true, "opens non-blocking Finding overlay immediately");
    const overlay = body.children.find((c) => c.classList.contains("vera-tv2-finding"));
    assert.ok(overlay, "Finding overlay appended to body");
    const overlayHtml = (n) => (n.innerHTML || "") + (n.children || []).map(overlayHtml).join("");
    const overlayTxt = (n) => (n.textContent || "") + (n.children || []).map(overlayTxt).join("");
    const full = overlayHtml(overlay) + overlayTxt(overlay);
    assert.match(full, /Severance/);
    assert.match(full, /S2 · E2/);
    assert.match(full, /Choose stream/);
    assert.match(full, /Cancel/);
    T.hideFinding();
    // Quick Play off: the Streams window instead
    const off = loaded({ type: "movie", id: "tt1", meta: film(), lib: null });
    off.ctx.quickPlay.on = false;
    off.mod.press("ok");
    assert.equal(off.calls.modals.at(-1).kind, "anchored");
    assert.match(off.calls.modals.at(-1).className, /vt-streams/);
});

test("Play Finding overlay: Choose stream opens Streams window, Back cancels quickPlay and handoff", () => {
    const { mod, ctx, calls, T, body } = loaded({ type: "movie", id: "tt1", meta: film(), lib: null }, null, { hash: "#/detail/movie/tt1" });
    let cancelledQp = 0;
    let cancelledHandoff = 0;
    ctx.quickPlay.veraCancel = () => { cancelledQp++; };
    ctx.window.__dxbiTv = { cancelHandoff: () => { cancelledHandoff++; } };

    mod.press("ok");
    assert.equal(T.isFinding(), true);
    const overlay = body.children.find((c) => c.classList.contains("vera-tv2-finding"));
    const btns = [];
    const walk = (n) => {
        if (!n) return;
        if (n.tagName === "BUTTON") btns.push(n);
        for (const c of n.children || []) walk(c);
    };
    walk(overlay);
    const chooseBtn = btns.find((b) => b.classList.contains("vf-choose"));
    assert.ok(chooseBtn, "Choose stream button exists");
    const chooseClick = chooseBtn.listeners.find(([t]) => t === "click")?.[1];
    assert.ok(chooseClick);
    chooseClick({ stopPropagation() {} });
    assert.equal(T.isFinding(), false);
    assert.equal(cancelledQp, 1);
    assert.equal(cancelledHandoff, 1);
    assert.equal(calls.modals.at(-1).className.includes("vt-streams"), true, "opens streamsWindow");

    // Back while Finding is open cancels quickPlay + handoff, and only calls history.back() on player route
    T.closeAllModals();
    mod.press("ok");
    assert.equal(T.isFinding(), true);
    assert.equal(T.handleBack(), true);
    assert.equal(T.isFinding(), false);
    assert.equal(cancelledQp, 2);
    assert.equal(cancelledHandoff, 2);
    assert.equal(calls.back, 0, "does not back out of detail page if not yet on player");

    mod.press("ok");
    ctx.route = "player";
    ctx.location.hash = "#/player/abc";
    assert.equal(T.handleBack(), true);
    assert.equal(calls.back, 1, "backs out of player route on cancel");
});

test("Streams: a window growing from the button, Best match first, a row plays through the TV's list", async () => {
    const state = {
        selected: { metaPath: { type: "movie", id: "tt1" }, streamPath: { id: "tt1" } },
        metaItem: { content: { type: "Ready", content: film() } },
        streams: [{ addon: { manifest: { name: "Torrentio" } }, content: { type: "Ready", content: [
            { name: "1080p WEB", deepLinks: { player: "#/player/a" }, behaviorHints: { filename: "Dune.1080p.mkv" } },
            { name: "4K HDR", deepLinks: { player: "#/player/b" }, behaviorHints: { filename: "Dune.2160p.mkv" } },
        ] } }],
    };
    const { mod, calls, ctx } = loaded({ type: "movie", id: "tt1", meta: film(), lib: null }, null, { state, hash: "#/detail/movie/tt1" });
    mod.ui.col = 2;
    mod.press("ok");
    const win = calls.modals.at(-1);
    assert.equal(win.kind, "anchored");
    assert.equal(win.anchorEl.k, "top:2", "grows from the Streams button");
    assert.deepEqual(calls.replace, ["#/detail/movie/tt1/tt1"]);
    await tick(10);
    const [h] = win.updates.at(-1);
    assert.ok(h.indexOf("4K HDR") < h.indexOf("1080p WEB"), "Best match first");
    assert.match(h, /data-i="0" data-autofocus><span class="lf"><span>4K HDR<small>Torrentio · Dune\.2160p\.mkv<\/small><\/span><\/span><b>Best match<\/b>/);
    mod.act("stream", { dataset: { i: "0" } }, win);
    assert.deepEqual(calls.navigate, ["#/player/b"]);
    assert.equal(calls.taken.items[0].st.name, "4K HDR", "the TV's list knows what's playing (REV 124)");
    assert.equal(ctx.quickPlay.from, "#/detail/movie/tt1/tt1");
    assert.equal(win.closed, true);
});

test("My List and Mark watched change at once, with Stremio's own actions", async () => {
    const { mod, calls } = loaded({ type: "movie", id: "tt1", meta: film(), lib: null });
    mod.ui.col = 1;
    mod.press("ok");
    assert.match(mod.shown.parts.top, /<span class="l">In My List<\/span>/);
    assert.match(calls.toasts.at(-1), /is in My List/);
    await tick();
    assert.deepEqual(plain(calls.list[0][0]), { id: "tt1", type: "movie", name: "Dune: Part Two", poster: "https://img.test/poster.jpg", posterShape: "poster" });
    assert.equal(calls.list[0][1], true);
    assert.equal(calls.list[0][2], "v1");
    mod.ui.col = 3;
    mod.press("ok");
    assert.match(mod.shown.parts.top, /<span class="l">Mark as not watched<\/span>/);
    await tick();
    assert.deepEqual(JSON.parse(JSON.stringify(calls.dispatch.at(-1))), [{ action: "MetaDetails", args: { action: "MarkAsWatched", args: true } }, "meta_details"]);
});

test("Trailer plays the first video in Vera's trailer player, or says there's none", async () => {
    const { mod, calls } = loaded({ type: "movie", id: "tt1", meta: film(), lib: null }, { more: { like: [], videos: [{ key: "Way9Dexny3w", name: "Official Trailer", type: "Trailer" }] } });
    assert.match(mod.shown.parts.vids, /<h2>Trailers &amp; Extras<\/h2>[\s\S]*i\.ytimg\.com\/vi\/Way9Dexny3w\/hqdefault\.jpg[\s\S]*class="pcx"/);
    mod.ui.col = 4;
    mod.press("ok");
    await tick();
    assert.equal(calls.theatre[0].id, "Way9Dexny3w");
    const none = loaded({ type: "movie", id: "tt1", meta: film(), lib: null });
    none.mod.ui.col = 4;
    none.mod.press("ok");
    await tick();
    assert.match(none.calls.toasts.at(-1), /There's no trailer for Dune: Part Two/);
});

test("More: a small menu growing from the button with Reviews, Allow for kids, Info & Credits, Share, Hide", async () => {
    const { mod, calls, ctx } = loaded({ type: "movie", id: "tt1", meta: film(), lib: null }, { scores: [{ source: "tomatoes", name: "Rotten Tomatoes", value: "92%" }] });
    mod.ui.col = 5;
    mod.press("ok");
    const pop = calls.modals.at(-1);
    assert.equal(pop.kind, "pop");
    assert.equal(pop.anchorEl.k, "top:5");
    const acts = [...pop.html.matchAll(/data-act="([\w-]+)"/g)].map((m) => m[1]);
    assert.deepEqual(acts, ["reviews", "kids", "credits", "share", "hide"]);
    assert.match(pop.html, /Allow for kids<\/span><\/span><b>Off<\/b>/);

    // Allow for kids: toggles in place
    mod.act("kids", null, pop);
    assert.deepEqual(calls.kids, ["movie:tt1"]);
    assert.match(pop.updates.at(-1)[0], /Allow for kids<\/span><\/span><b>On<\/b>/);
    assert.equal(pop.updates.at(-1)[1], '[data-act="kids"]');

    // Reviews: the menu gives way to a window from More
    mod.act("reviews", null, pop);
    assert.equal(pop.closed, true);
    const rev = calls.modals.at(-1);
    assert.equal(rev.kind, "anchored");
    assert.equal(rev.anchorEl.k, "top:5");
    assert.match(rev.html, /<h2>Reviews<\/h2>[\s\S]*Gathering reviews/);
    await tick(5);
    assert.match(rev.updates.at(-1)[0], /IMDb<\/span><b>8\.5 \/ 10[\s\S]*Rotten Tomatoes<\/span><b>92%/);

    // Info & Credits
    mod.moreMenu(mod.elFor("top", 5));
    mod.act("credits", null, calls.modals.at(-1));
    assert.match(calls.modals.at(-1).html, /<h2>Info &amp; Credits<\/h2>[\s\S]*Director<\/span><b>Denis Villeneuve/);

    // Share
    mod.moreMenu(mod.elFor("top", 5));
    mod.act("share", null, calls.modals.at(-1));
    assert.match(calls.modals.at(-1).html, /<h2>Share<\/h2>[\s\S]*https:\/\/web\.stremio\.com\/#\/detail\/movie\/tt1/);

    // Hide: asks first, then hides for this profile and goes back
    mod.moreMenu(mod.elFor("top", 5));
    mod.act("hide", null, calls.modals.at(-1));
    const confirm = calls.modals.at(-1);
    assert.match(confirm.html, /<h2>Hide Dune: Part Two\?<\/h2><p>This hides the title for Sam\.<\/p>/);
    assert.match(confirm.html, /data-act="close" data-autofocus>Cancel[\s\S]*data-act="hide-yes">Hide/);
    mod.act("hide-yes", null, confirm);
    assert.equal(calls.hidden[0].id, "tt1");
    assert.equal(ctx.restrict.isHidden("movie", "tt1"), true);
    assert.equal(calls.back, 1);
    assert.equal(confirm.closed, true);
});

test("Episodes: OK plays that episode, hold OK opens Mark as watched and Streams from the card", async () => {
    const { mod, calls, ctx, T } = loaded({ type: "series", id: "tt2", meta: show(sevVideos()), lib: null }, null, { hash: "#/detail/series/tt2" });
    mod.press("down");
    mod.press("down");
    assert.equal(mod.ui.row, "eps");
    mod.press("right");
    // a hold, the remote's way: OK down for 600 ms
    const ev = (key, extra = {}) => ({ key, keyCode: 0, repeat: false, preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; }, ...extra });
    const down = ev("Enter");
    mod.keyDown(down);
    assert.ok(down.stopped);
    await tick(650);
    const menu = calls.modals.at(-1);
    assert.equal(menu.kind, "anchored");
    assert.equal(menu.anchorEl.k, "eps:1");
    assert.deepEqual([...menu.html.matchAll(/data-act="([\w-]+)"/g)].map((m) => m[1]), ["ep-watched", "ep-streams"]);
    assert.match(menu.html, /<h2>S1 · E2<\/h2>[\s\S]*Mark as not watched/);
    const repeat = ev("Enter", { repeat: true });
    mod.keyDown(repeat);
    assert.ok(repeat.stopped, "OK still held: its repeats don't press the menu's rows");
    const up = ev("Enter");
    mod.keyUp(up);
    assert.ok(up.stopped);
    assert.equal(ctx.quickPlay.ensured, 0, "a hold doesn't play");

    mod.act("ep-watched", null, menu);
    assert.equal(mod.model.epWatched(ep(1, 2)), false);
    assert.doesNotMatch(mod.shown.parts.eps.split('data-k="eps:1"')[1].split('data-k="eps:2"')[0], /class="tk"/);
    await tick();
    const [action, field] = calls.dispatch.at(-1);
    assert.equal(action.args.action, "MarkVideoAsWatched");
    assert.equal(action.args.args[0].id, "tt2:1:2");
    assert.equal(action.args.args[1], false);
    assert.equal(field, "meta_details");

    mod.episodeMenu(ep(1, 2), mod.elFor("eps", 1));
    mod.act("ep-streams", null, calls.modals.at(-1));
    assert.match(calls.modals.at(-1).className, /vt-streams/);
    assert.equal(calls.modals.at(-1).anchorEl.k, "eps:1");
    assert.deepEqual(calls.replace.at(-1), "#/detail/series/tt2/tt2%3A1%3A2");

    // a short OK plays it
    T.closeAllModals();
    mod.keyDown(ev("Enter"));
    mod.keyUp(ev("Enter"));
    assert.equal(ctx.quickPlay.intent.hash, "#/detail/series/tt2/tt2%3A1%3A2");
});

test("Shelves dim and blur the picture and make the header solid; Up and Down return within 0.8 s", async () => {
    const extra = { more: { videos: [], like: [{ id: "tt9", type: "movie", name: "Arrival", year: "2016", poster: "https://img.test/a.jpg" }, { id: "tt8", type: "movie", name: "Sicario", year: "2015", poster: "https://img.test/s.jpg" }] } };
    const { mod, nav, calls } = loaded({ type: "movie", id: "tt1", meta: film(), lib: null }, extra);
    assert.equal(mod.root.classList.contains("shelves"), false);
    mod.press("down");
    assert.equal(mod.ui.row, "cast");
    assert.equal(mod.root.classList.contains("shelves"), true);
    assert.ok(nav.classList.contains("solid"));
    mod.press("down");
    assert.equal(mod.ui.row, "mlt");
    mod.press("right");
    assert.equal(mod.ui.col, 1);
    mod.press("right");
    assert.equal(mod.ui.col, 1, "Right on the last does nothing");
    mod.press("up");
    mod.press("down");
    assert.equal(mod.ui.col, 1, "straight back: where it was");
    mod.press("up");
    await tick(850);
    mod.press("down");
    assert.equal(mod.ui.col, 0, "later: the row's start");
    assert.match(mod.shown.parts.mlt, /<h2>More Like This<\/h2>[\s\S]*images\.metahub\.space\/background\/medium\/tt9\/img/);
    mod.press("ok");
    assert.deepEqual(calls.navigate, ["/detail/movie/tt9"]);
    // CSS: dim and blur, none with Reduce motion / lite
    assert.match(cssSrc, /\.vera-tv2-title\.shelves \.vt-bd \{ filter: blur\(10px\); opacity: 0\.24; \}/);
    assert.match(cssSrc, /html\.vera-tv2-reduce-motion \.vera-tv2-title\.shelves \.vt-bd \{ filter: none;/);
    assert.match(cssSrc, /\.vt-poster:is\(\.on, :focus\) \{ width: 462px;/);
});

test("Back: a window first (core), then the shelves back to Play, then the page before", () => {
    const { mod, calls, T, nav } = loaded({ type: "series", id: "tt2", meta: show(sevVideos()), lib: null });
    const ev = (key) => ({ key, keyCode: 0, preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; } });
    mod.press("down");
    mod.press("down");
    mod.press("right");
    mod.moreMenu(mod.elFor("top", 5));
    assert.equal(T.hasModal(), true);
    const first = ev("Escape");
    mod.keyDown(first);
    assert.equal(first.stopped, undefined, "left to the core, which closes the window");
    assert.equal(mod.ui.row, "eps");
    T.closeTopModal();
    const second = ev("Escape");
    mod.keyDown(second);
    assert.ok(second.stopped);
    assert.equal(mod.ui.row, "top");
    assert.equal(mod.ui.col, 0, "on Play");
    assert.equal(mod.root.classList.contains("shelves"), false);
    assert.equal(nav.classList.contains("solid"), false);
    assert.equal(calls.back, 0);
    mod.keyDown(ev("GoBack"));
    assert.equal(calls.back, 1, "the top: back to the page before");
});

test("mounts on #/detail/<type>/<id> from Stremio's meta_details, and tears down cleanly", async () => {
    const state = { selected: { metaPath: { type: "movie", id: "tt1" } }, metaItem: { content: { type: "Ready", content: film() } }, libraryItem: null };
    const p = page({ state });
    p.T.ensure();
    const root = p.body.children[0];
    assert.ok(root, "mounted");
    assert.ok(root.classList.contains("vera-tv2-title"));
    assert.ok(root.classList.contains("loading"), "Loading until Stremio's title is in");
    assert.ok(p.html.classList.contains("vera-tv2-title-on"));
    const own = ([, f]) => f === p.mod._keyDown || f === p.mod._keyUp;
    assert.deepEqual(plain(p.listeners.window.filter(own).map(([t, , c]) => [t, c])), [["keydown", true], ["keyup", true]], "the remote, on window in capture");
    await tick(5);
    assert.equal(p.mod.model.name, "Dune: Part Two");
    assert.equal(root.classList.contains("loading"), false);
    assert.match(root.innerHTML, /data-sec="top"[\s\S]*Dune: Part Two/);
    p.mod.press("down");
    assert.ok(p.nav.classList.contains("solid"));

    // leaving the title page
    p.ctx.route = "board";
    p.ctx.location.hash = "#/";
    p.T.ensure();
    assert.equal(root.removed, true);
    assert.equal(p.mod.root, null);
    assert.equal(p.html.classList.contains("vera-tv2-title-on"), false);
    assert.equal(p.nav.classList.contains("solid"), false, "header back as it was");
    assert.equal(p.listeners.removed.filter(own).length, 2);
    assert.equal(p.mod.timers.size, 0);
    assert.equal(p.mod.tickTimer, null);

    // New TV screens turned off: the core tears it down too
    p.ctx.route = "detail";
    p.ctx.location.hash = "#/detail/movie/tt1";
    p.T.ensure();
    const again = p.body.children[1];
    assert.ok(again && !again.removed);
    p.ctx.settings.veraTvScreens = false;
    p.T.ensure();
    assert.equal(again.removed, true);
    assert.equal(p.mod.root, null);
    // other detail types (channels, tv) stay Stremio's own page
    p.ctx.settings.veraTvScreens = true;
    p.ctx.location.hash = "#/detail/channel/yt1";
    p.T.ensure();
    assert.equal(p.body.children.length, 2);
});

// ---- Codex Review A regressions ----
test("Back under a trailer, a dx.bi window or Who's watching is theirs: onBack never calls history.back()", () => {
    for (const sel of [".dxe-theatre", ".dxe-modal", ".vera-tv2-who"]) {
        const { mod, calls, ctx } = loaded({ type: "movie", id: "tt1", meta: film(), lib: null });
        ctx.document.querySelector = (s) => (String(s).split(",").map((x) => x.trim()).includes(sel) ? new FakeEl() : null);
        assert.equal(mod.onBack(), false, `${sel}: declines`);
        assert.equal(calls.back, 0, `${sel}: no history.back()`);
        const ev = { key: "Escape", keyCode: 0, preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; } };
        mod.keyDown(ev);
        assert.equal(calls.back, 0, `${sel}: the Back key leaves it alone too`);
        assert.equal(ev.stopped, undefined);
        ctx.document.querySelector = () => null;
        assert.equal(mod.onBack(), true, `${sel}: gone, Back is the page's again`);
        assert.equal(calls.back, 1);
    }
});

test("the avatar menu runs the header menu's own handlers, and Sign out asks first", async () => {
    const { mod, calls, ctx, T } = loaded({ type: "movie", id: "tt1", meta: film(), lib: null });
    const seen = [];
    ctx.statsPanel = { open: () => seen.push("stats") };
    ctx.report = { open: () => seen.push("report") };
    ctx.watchParty = { open: () => seen.push("party") };
    ctx.window.StremioEnhancedAPI = { veraCheckUpdates: () => seen.push("updates-api") };
    const avatar = new FakeEl();
    const menu = () => { mod.navAction("avatar", avatar); return calls.modals.at(-1); };
    const logouts = () => calls.dispatch.filter(([a]) => a && a.args && a.args.action === "Logout").length;

    mod.act("nav-party", null, menu());
    const partyBtn = new FakeEl();
    partyBtn.click = () => seen.push("party-btn");
    ctx.document.querySelector = (s) => (s === ".dxp-nav-btn" ? partyBtn : null);
    mod.act("nav-party", null, menu());
    ctx.document.querySelector = () => null;
    mod.act("nav-stats", null, menu());
    mod.act("nav-updates", null, menu());
    mod.act("nav-report", null, menu());
    assert.deepEqual(seen, ["party", "party-btn", "stats", "updates-api", "report"]);
    assert.equal(T.hasModal(), false, "the menu closes");

    // extras' Check for updates and Sign out confirmation, from the avatar
    const confirms = [];
    T.register("extras", { openCheckUpdates: (a) => seen.push(["updates", a]), openSignOutConfirm: (a, fn) => confirms.push([a, fn]) });
    mod.act("nav-updates", null, menu());
    assert.equal(seen.at(-1)[0], "updates");
    assert.equal(seen.at(-1)[1], avatar);
    mod.act("nav-signout", null, menu());
    assert.equal(confirms.length, 1);
    assert.equal(confirms[0][0], avatar);
    await tick();
    assert.equal(logouts(), 0, "not signed out before the confirmation");
    confirms[0][1]();
    await tick();
    assert.equal(logouts(), 1);

    // without extras: Title's own confirmation window
    T.register("extras", {});
    mod.act("nav-signout", null, menu());
    const win = calls.modals.at(-1);
    assert.match(win.html, /Sign out\?[\s\S]*data-act="signout-yes"/);
    await tick();
    assert.equal(logouts(), 1, "still only the first");
    mod.act("signout-yes", null, win);
    await tick();
    assert.equal(logouts(), 2);
    assert.doesNotMatch(titleSrc, /statsModal|openUpdates|problemReport/, "no handlers that don't exist");
});

test("the avatar menu has Share your setup, and opens extras' TV2 windows from the avatar when extras has them", () => {
    const { mod, calls, ctx, T } = loaded({ type: "movie", id: "tt1", meta: film(), lib: null });
    const avatar = new FakeEl();
    const menu = () => { mod.navAction("avatar", avatar); return calls.modals.at(-1); };
    const html = menu().html;
    const order = ["nav-party", "nav-stats", "nav-share", "nav-addons", "nav-settings", "nav-updates", "nav-report", "nav-signout"].map((a) => html.indexOf(`data-act="${a}"`));
    assert.ok(order.every((i) => i >= 0), "every entry is there");
    assert.deepEqual(order, [...order].sort((a, b) => a - b), "Share your setup after Your stats, before Addons");
    assert.match(html, /data-act="nav-share"[\s\S]*?Share your setup/);

    // without extras' windows: legacy panels, and Share your setup says it isn't here
    const legacy = [];
    ctx.statsPanel = { open: () => legacy.push("stats") };
    ctx.report = { open: () => legacy.push("report") };
    ctx.watchParty = { open: () => legacy.push("party") };
    mod.act("nav-party", null, menu());
    mod.act("nav-stats", null, menu());
    mod.act("nav-report", null, menu());
    mod.act("nav-share", null, menu());
    assert.deepEqual(legacy, ["party", "stats", "report"]);
    assert.match(calls.toasts.at(-1), /Share your setup isn't available/);
    assert.equal(T.hasModal(), false);

    // with extras: each window opens from the avatar, the legacy panels stay shut
    const opened = [];
    T.register("extras", {
        openWatchParty: (a) => opened.push(["party", a]),
        openStats: (a) => opened.push(["stats", a]),
        openShareSetup: (a) => opened.push(["share", a]),
        openReport: (a) => opened.push(["report", a]),
    });
    for (const act of ["nav-party", "nav-stats", "nav-share", "nav-report"]) mod.act(act, null, menu());
    assert.deepEqual(opened.map(([n]) => n), ["party", "stats", "share", "report"]);
    assert.ok(opened.every(([, a]) => a === avatar), "anchored on the avatar, where focus goes back");
    assert.deepEqual(legacy, ["party", "stats", "report"], "no legacy panel opened");
    assert.equal(T.hasModal(), false, "the menu closes first");
});

test("an episode card's picture goes into its CSS only as a safe http(s) address", () => {
    const styles = (bg) => {
        const { mod } = loaded({ type: "series", id: "tt2", meta: show(sevVideos(), { background: bg }), lib: null }, null, { hash: "#/detail/series/tt2" });
        return [...mod.shown.parts.eps.matchAll(/style="--episode-bg:([^"]*)"/g)].map((m) => m[1]);
    };
    const ok = styles("https://img.test/sev.jpg");
    assert.ok(ok.length > 0);
    for (const s of ok) assert.equal(s, "url('https://img.test/sev.jpg')");

    const evil = styles("https://img.test/a'b).jpg\") ; background:url(x" + String.fromCharCode(92) + "y");
    assert.ok(evil.length > 0);
    for (const s of evil) {
        assert.match(s, /^url\('https:\/\/img\.test\/[^'"()\\\s]*'\)$/, "quotes, brackets, backslashes and spaces encoded");
        assert.match(s, /%27/);
        assert.match(s, /%29/);
        assert.match(s, /%22/);
        assert.match(s, /%5C/);
    }
    for (const bad of ["javascript:alert(1)", "//evil.test/x.jpg", "data:image/png;base64,AAAA", "https://img.test/x\n.jpg", "expression(alert(1))"]) {
        for (const s of styles(bad)) assert.equal(s, "none", `${JSON.stringify(bad)} left out`);
    }
});

test("Gate 1 Medium 2: Choose stream from player route returns to title and opens Streams once remounted", async () => {
    const { mod, calls, ctx, T } = loaded({ type: "movie", id: "tt1", meta: film(), lib: null });
    let findingOpts = null;
    T.showFinding = (opts) => { findingOpts = opts; };
    let canceled = 0;
    ctx.quickPlay = { on: true, ensure() {}, veraIdx: () => 1, veraCancel() { canceled++; } };
    ctx.window.__dxbiTv = { cancelHandoff() { canceled++; } };
    mod.play(null, new FakeEl());
    assert.ok(findingOpts && typeof findingOpts.onChoose === "function");
    ctx.route = "player";
    ctx.location.hash = "#/player/abc";
    mod.teardown();
    assert.equal(mod.model, null);
    findingOpts.onChoose();
    assert.equal(canceled, 2, "cancelled quickPlay and native handoff");
    assert.equal(calls.back, 1, "stepped back off player route");
    ctx.route = "detail";
    ctx.location.hash = "#/detail/movie/tt1";
    mod.mount({ type: "movie", id: "tt1" });
    mod.snap = { type: "movie", id: "tt1", meta: film(), lib: null };
    mod.rebuild();
    assert.ok(calls.modals.some((m) => m.className && m.className.includes("vt-streams")), "Streams window opens once title remounts");

    // Gate 2 M2: survives slow return (>6 s), clears if user leaves to another route or switches viewer
    let vSig = "1||main||0|0";
    T.viewerSig = () => vSig;
    mod.pendingStreams = { key: "movie:tt1", target: null, viewerSig: vSig };
    ctx.route = "player";
    mod.ensure();
    assert.ok(mod.pendingStreams, "stays pending while on player route");
    ctx.route = "board";
    mod.ensure();
    assert.equal(mod.pendingStreams, null, "clears when navigating away to another route");

    mod.pendingStreams = { key: "movie:tt1", target: null, viewerSig: vSig };
    vSig = "2||main||0|0";
    ctx.route = "detail";
    ctx.location.hash = "#/detail/movie/tt1";
    mod.ensure();
    assert.equal(mod.pendingStreams, null, "clears when viewer or account changes");

    // Viewer changes while Finding overlay is open -> onChoose cancels without setting pendingStreams
    vSig = "3||adult||0|0";
    mod.mount({ type: "movie", id: "tt1" });
    mod.snap = { type: "movie", id: "tt1", meta: film(), lib: null };
    mod.rebuild();
    findingOpts = null;
    mod.play(null, new FakeEl());
    ctx.route = "player";
    mod.teardown();
    vSig = "3||kid||7|0";
    findingOpts.onChoose();
    assert.equal(mod.pendingStreams, null, "viewer switch during Finding overlay discards Choose stream");
});

test("REV 163: Title wakes immediately on __veraOnCoreEvent meta_details and coalesces same-tick fetchExtras rebuilds", async () => {
    let coreListener = null;
    let unsubbed = 0;
    let metaReady = false;
    const p = page({});
    p.ctx.core = () => ({
        getState: async (model) => {
            if (model !== "meta_details") return null;
            return {
                selected: { metaPath: { type: "movie", id: "tt1" } },
                metaItem: { content: metaReady ? { type: "Ready", content: film() } : { type: "Loading" } },
                libraryItem: null,
            };
        },
        dispatch: async () => {},
    });
    p.ctx.window.__veraOnCoreEvent = (fn) => {
        coreListener = fn;
        return () => { unsubbed++; coreListener = null; };
    };
    p.ctx.getInfo = async () => ({ name: "Info Name", genres: ["Sci-Fi"] });
    p.ctx.reviews = { load: async () => ({ scores: [{ source: "tomatoes", value: "91%" }] }) };

    p.ctx.location.hash = "#/detail/movie/tt1";
    p.mod.mount({ type: "movie", id: "tt1" });
    await tick(3);
    assert.equal(p.mod.snap, null, "not ready yet on initial loading state");
    assert.ok(typeof coreListener === "function", "subscribed to __veraOnCoreEvent");

    let rebuildCount = 0;
    const origRebuild = p.mod.rebuild.bind(p.mod);
    p.mod.rebuild = () => { rebuildCount++; origRebuild(); };

    // Meta becomes ready -> NewState meta_details wakes tick() immediately without waiting 600ms
    metaReady = true;
    coreListener({ name: "NewState", args: ["meta_details"] });
    await tick(5);
    assert.ok(p.mod.snap && p.mod.snap.meta.id === "tt1", "woke immediately on meta_details NewState");
    assert.equal(p.mod.extra.scores[0].value, "91%", "reviews extra applied");
    assert.equal(p.mod.extra.info.name, "Info Name", "info extra applied");
    // 1 rebuild for initial snap + 1 coalesced rebuild for both info & scores (not 3)
    assert.equal(rebuildCount, 2, "same-tick fetchExtras coalesced into one rebuild");

    p.mod.teardown();
    assert.equal(unsubbed, 1, "teardown unsubscribed __veraOnCoreEvent listener");
});

test("REV 184: TV fetchExtras uses veraCatalog.fetchTitleIntel to skip TMDB /find, falls back on 404, and fills keyless buildModel safely", async () => {
    const { extractMovieRelease, classifyMovieRelease, formatReleaseBadge } = await import("../../core/title-metadata.js");
    const runTv = async ({ tmdbKey, catTmdbId, getFailStatus = 0, reviewsOn = true, catOverride = null, released = "2008-07-18T00:00:00.000Z" }) => {
        const calls = [];
        const p = page({ settings: { tmdbKey, reviews: reviewsOn } });
        p.ctx.extractMovieRelease = extractMovieRelease;
        p.ctx.classifyMovieRelease = classifyMovieRelease;
        p.ctx.formatReleaseBadge = formatReleaseBadge;
        p.ctx.apiKey = (k) => (k === "tmdbKey" ? tmdbKey : "");
        p.ctx.getInfo = async () => ({ name: "The Dark Knight", released });
        p.ctx.reviews = { load: async () => ({ scores: [] }) };
        p.ctx.veraCatalog = {
            fetchTitleIntel: async (media, tt) => {
                calls.push(`cat:${media}:${tt}`);
                return catOverride || {
                    id: tt, media, tmdbId: catTmdbId, cert: "PG-13", status: "Released",
                    releaseDate: null, digitalDate: "2008-12-09", theatricalConfirmed: true, country: "US",
                    scores: { tmdb: { r: 8.5, v: 30000 }, rt: { critic: 94 }, mc: 84 },
                    people: [{ id: "c:174", name: "Warner Bros.", role: "company" }, { id: "p:525", name: "Christopher Nolan", role: "director" }],
                };
            },
        };
        p.ctx.veraSearch = {
            tmdbFind: async (tt) => {
                calls.push(`find:${tt}`);
                return { movie_results: [{ id: 155 }] };
            },
            get: async (path) => {
                calls.push(`get:${path}`);
                if (path === "movie/999999" && getFailStatus) throw new Error(`TMDB request failed (${getFailStatus})`);
                return {
                    id: 155, vote_average: 8.6, vote_count: 30000,
                    production_companies: [{ id: 999, name: "Syncopy" }],
                    credits: { cast: [], crew: [] },
                    release_dates: { results: [{ iso_3166_1: "US", release_dates: [{ certification: "PG-13", type: 3, release_date: "2008-07-18T00:00:00.000Z" }] }] },
                };
            },
            more: async () => ({ like: [], videos: [] }),
        };
        const meta = { id: "tt0468569", type: "movie", name: "The Dark Knight", released };
        p.mod.type = "movie";
        p.mod.id = "tt0468569";
        p.mod.snap = { type: "movie", id: "tt0468569", meta, lib: null };
        p.mod.extra = {};
        p.mod.fetchExtras(meta);
        await p.mod.extrasDone;
        await tick(4);
        p.mod.rebuild();
        const built = p.mod.model;
        return { calls, extra: p.mod.extra, built };
    };

    const direct = await runTv({ tmdbKey: "k", catTmdbId: 155 });
    assert.ok(direct.calls.includes("cat:movie:tt0468569"));
    assert.ok(direct.calls.includes("get:movie/155"));
    assert.equal(direct.calls.some((c) => c.startsWith("find:")), false, "TV skipped TMDB /find on catalog hit");
    assert.equal(direct.built.ratings.tmdb, "8.6", "TMDB rating takes precedence over catalog");
    assert.deepEqual(direct.built.brands.map((b) => b.name), ["Syncopy"], "TMDB companies are never mixed with catalog");

    const stale = await runTv({ tmdbKey: "k", catTmdbId: 999999, getFailStatus: 404 });
    assert.ok(stale.calls.includes("find:tt0468569"), "TV stale catalog tmdbId 404 falls back to /find");
    assert.equal(stale.extra.tmdb.id, 155);

    const keyless = await runTv({ tmdbKey: "", catTmdbId: 155, reviewsOn: true });
    assert.equal(keyless.built.cert, "PG-13");
    assert.equal(keyless.built.ratings.tmdb, "8.5");
    assert.equal(keyless.built.ratings.rt, "94%");
    assert.equal(keyless.built.ratings.mc, "84");
    assert.deepEqual([...keyless.built.brands.map((b) => b.name)], ["Warner Bros."]);
    assert.deepEqual([...keyless.built.credit.names], ["Christopher Nolan"]);

    // Digital-only catalog date without releaseDate still preserves Cinemeta's released date as theatricalDate
    const recentTheatrical = new Date(Date.now() - 10 * 86400e3).toISOString().slice(0, 10);
    const futureOnline = new Date(Date.now() + 45 * 86400e3).toISOString().slice(0, 10);
    const futureDigital = await runTv({
        tmdbKey: "", catTmdbId: 155, reviewsOn: false, released: recentTheatrical + "T00:00:00.000Z",
        catOverride: { id: "tt0468569", media: "movie", tmdbId: 155, status: "Released", releaseDate: null, digitalDate: futureOnline, theatricalConfirmed: true },
    });
    assert.ok(futureDigital.built.releaseBadge, "digital-only catalog release preserves Cinemeta theatricalDate and renders badge");

    // Reviews disabled: RT/MC stay hidden even when catalog returns them
    const noReviews = await runTv({ tmdbKey: "", catTmdbId: 155, reviewsOn: false });
    assert.equal(noReviews.built.ratings.rt, "–");
    assert.equal(noReviews.built.ratings.mc, "–");
    assert.equal(noReviews.built.ratings.tmdb, "8.5");

    // Mismatched media from /v1/title/tt... is ignored and falls back to TMDB /find
    const wrongMedia = await runTv({
        tmdbKey: "k", catTmdbId: 777,
        catOverride: { id: "tt0468569", media: "tv", tmdbId: 777, cert: "TV-MA" },
    });
    assert.equal(wrongMedia.extra.catalog, undefined, "TV ignores mismatched catalog media");
    assert.equal(wrongMedia.calls.includes("get:movie/777"), false, "TV never uses mismatched catalog tmdbId");
    assert.ok(wrongMedia.calls.includes("find:tt0468569"), "TV falls back to TMDB /find on catalog media mismatch");
    assert.equal(wrongMedia.extra.tmdb.id, 155);
});

test("REV 187: More Like This row keeps up to 20 items", () => {
    const like = Array.from({ length: 25 }, (_, i) => ({
        id: `tt${9000 + i}`,
        type: "movie",
        name: `Pick ${i}`,
        year: "2020",
        poster: `https://img.test/p${i}.jpg`,
    }));
    const { mod } = loaded({ type: "movie", id: "tt1", meta: film(), lib: null }, { more: { like, videos: [] } });
    assert.equal(mod.model.like.length, 20);
    assert.equal(mod.model.like[0].id, "tt9000");
    assert.equal(mod.model.like[19].id, "tt9019");
    assert.ok(mod.shown.parts.mlt.includes('data-k="mlt:19"'), "renders 20th poster card");
    assert.ok(!mod.shown.parts.mlt.includes('data-k="mlt:20"'), "caps at 20 items");
});

test("collection shelf renders directly above More Like This, formats upcoming release dates, excludes duplicates from mlt, and skips opening current", () => {
    const col = {
        name: "Dune Collection",
        items: [
            { id: "tt1160419", type: "movie", name: "Dune", year: "2021", releaseDate: "2021-09-15", poster: "https://img.test/d1.jpg", current: false, upcoming: false },
            { id: "tt1", type: "movie", name: "Dune: Part Two", year: "2024", releaseDate: "2024-02-27", poster: "https://img.test/d2.jpg", current: true, upcoming: false },
            { id: "tt29268110", type: "movie", name: "Dune: Part Three", year: "2099", releaseDate: "2099-12-18", poster: "https://img.test/d3.jpg", current: false, upcoming: true },
        ],
    };
    const like = [
        { id: "tt1160419", type: "movie", name: "Dune", year: "2021", poster: "https://img.test/d1.jpg" },
        { id: "tt0816692", type: "movie", name: "Interstellar", year: "2014", poster: "https://img.test/int.jpg" },
    ];
    const { mod, calls } = loaded({ type: "movie", id: "tt1", meta: film(), lib: null }, { more: { collection: col, like, videos: [] } });
    assert.deepEqual(plain(mod.rows().map((r) => r.id)), ["top", "cast", "col", "mlt"]);
    assert.ok(mod.shown.parts.col.includes("<h2>Dune Collection</h2>"), "collection heading rendered");
    assert.ok(mod.shown.parts.col.includes('vt-col cur" tabindex="-1" data-k="col:1"'), "current title marked .cur");
    assert.ok(mod.shown.parts.col.includes('class="m up">Releases Dec 18, 2099</div>'), "upcoming release date highlighted");
    assert.deepEqual(plain(mod.model.like.map((x) => x.id)), ["tt0816692"], "collection item excluded from More Like This");

    // Subtitle helper parity: tomorrow, weekday (2..6 days), same year, future year, released
    assert.deepEqual(plain(mod.collectionSubtitle({ releaseDate: "2026-12-14", year: "2026" }, "2026-12-13")), { text: "Releases Tomorrow", upcoming: true });
    assert.deepEqual(plain(mod.collectionSubtitle({ releaseDate: "2026-12-15", year: "2026" }, "2026-12-13")), { text: "Releases Tuesday", upcoming: true });
    assert.deepEqual(plain(mod.collectionSubtitle({ releaseDate: "2026-12-25", year: "2026" }, "2026-12-13")), { text: "Releases Dec 25", upcoming: true });
    assert.deepEqual(plain(mod.collectionSubtitle({ releaseDate: "2027-06-04", year: "2027" }, "2026-12-13")), { text: "Releases Jun 4, 2027", upcoming: true });
    assert.deepEqual(plain(mod.collectionSubtitle({ releaseDate: "2021-09-15", year: "2021" }, "2026-12-13")), { text: "2021", upcoming: false });
    // Release-day & post-release with stale cached upcoming:true must show plain year, not amber "Releases YYYY"
    assert.deepEqual(plain(mod.collectionSubtitle({ releaseDate: "2026-12-15", year: "2026", upcoming: true }, "2026-12-15")), { text: "2026", upcoming: false });
    assert.deepEqual(plain(mod.collectionSubtitle({ releaseDate: "2026-12-15", year: "2026", upcoming: true }, "2026-12-20")), { text: "2026", upcoming: false });

    // Navigate to collection row: enters directly on current item (OK is a no-op); Left opens Dune
    mod.press("down"); // cast
    mod.press("down"); // col:1 (current)
    assert.equal(mod.ui.row, "col");
    assert.equal(mod.ui.col, 1, "entering col focuses the current title");
    assert.equal(mod.press("ok"), false, "OK on current collection item does not navigate");
    assert.equal(calls.navigate.length, 0);
    mod.press("left"); // col:0 (Dune)
    mod.press("ok");
    assert.equal(calls.navigate[0], "/detail/movie/tt1160419");
});

test("collection shelf handles posterless stubs (.no-art), aria-current, and keeps focus on mlt when hiding collapses a 2-item collection", async () => {
    const col = {
        name: "Avatar Franchise",
        items: [
            { id: "tt1", type: "movie", name: "Dune: Part Two", year: "2024", releaseDate: "2024-02-27", poster: "https://img.test/d2.jpg", current: true, upcoming: false },
            { id: "tt29268110", type: "movie", name: "Upcoming No Poster", year: "2099", releaseDate: "2099-12-18", poster: null, current: false, upcoming: true },
        ],
    };
    const like = [{ id: "tt0816692", type: "movie", name: "Interstellar", year: "2014", poster: "https://img.test/int.jpg" }];
    const { mod } = loaded({ type: "movie", id: "tt1", meta: film(), lib: null }, { more: { collection: col, like, videos: [] } });
    assert.ok(mod.shown.parts.col.includes('aria-current="true"'), "current card exposes aria-current");
    assert.ok(mod.shown.parts.col.includes('<div class="im no-art">'), "posterless stub sets explicit .no-art fallback without :has()");
    mod.press("down"); // cast
    mod.press("down"); // col:0 (current)
    mod.press("right"); // col:1
    assert.equal(mod.ui.row, "col");
    mod.heldLike = col.items[1];
    await mod.likeAct("like-hide", null);
    assert.equal(mod.model.collection, null, "2-item collection collapses when 1 item is hidden");
    assert.equal(mod.ui.row, "mlt", "focus moves to mlt instead of snapping back to top");
});

test("a title that isn't out has its date where Play is, and OK on it starts nothing", async () => {
    const rules = await import("../../core/title-metadata.js");
    const p = page({ hash: "#/detail/series/mal%3A1" });
    for (const k of ["extractMovieRelease", "classifyMovieRelease", "formatReleaseBadge", "comingWhen", "comingLabel"]) p.ctx[k] = rules[k];
    const next = String(new Date().getFullYear() + 1);
    const show = (videos, lib = null) => p.mod.buildModel({ type: "series", id: "mal:1", meta: { id: "mal:1", type: "series", name: "Later", videos }, lib }, {}, {});
    const soon = show([{ id: "mal:1:1", season: 1, episode: 1, released: `${next}-03-05T00:00:00.000Z`, upcoming: true }]);
    assert.equal(soon.coming, `Coming Mar 5, ${next}`);
    const html = p.mod.html(soon, { season: 1 });
    assert.match(html, /vt-play vt-soon"[^>]*aria-disabled="true"[^>]*data-k="top:0" data-act="play"><span>Coming Mar 5/);
    assert.equal(show([{ id: "mal:1:1", season: 1, episode: 1, released: "2020-01-01T00:00:00.000Z" }]).coming, "");
    assert.equal(show([{ id: "mal:1:1", season: 1, episode: 1, released: `${next}-03-05`, upcoming: true, watched: true }]).coming, "", "seen already");

    assert.equal(show([{ id: "mal:1:1", season: 1, episode: 1, released: `${next}-03-05`, upcoming: true, progress: 0.4 }]).coming, "", "begun");
    const at = (progress) => p.mod.signature({ id: "mal:1", videos: [{ id: "mal:1:1", progress }] }, null);
    assert.notEqual(at(0), at(0.4), "the page is built again for it");
    const out = (upcoming) => p.mod.signature({ id: "mal:1", videos: [{ id: "mal:1:1", upcoming }] }, null);
    assert.notEqual(out(true), out(false), "and when its first episode comes out");
    const film = (released, lib = null, extra = {}) => p.mod.buildModel({ type: "movie", id: "tt1", meta: { id: "tt1", type: "movie", name: "Film", released }, lib }, extra, {});
    assert.equal(film(`${next}-03-05`, { state: { timeOffset: 20000, duration: 7200000 } }).coming, "", "20 seconds of it");
    assert.equal(film(`${next}-03-05`, null, { streamState: "hasUsable" }).coming, "", "there's something to play");
    assert.equal(film(`${next}-03-05`).coming, `Coming Mar 5, ${next}`);
    assert.equal(film(`${next}-03-05`).releaseBadge, null, "not said twice");
    assert.equal(film("2008-07-18").coming, "");

    p.mod.model = soon;
    assert.equal(p.mod.topAction("play", null), true);
    assert.equal(p.ctx.quickPlay.ensured, 0);
    assert.match(String(p.calls.toasts.at(-1)), /Not out yet/);
});
