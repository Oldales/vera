// Vera TV2: what the full code review found on the web TV screens. The real modules (and dx.bi's real keyNav) on the
// shared small DOM: late answers after a page is left, the signed-out screen, lost selections, stuck holds and leaks.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { veraFirstOut, veraNextUp, veraOut } from "../../core/episodes.js";
import { repoRoot } from "../repo.mjs";
import { adultGlobals } from "../adult-globals.mjs";
import { createFakeTimers, createTv2Dom, loadTv2Screen, makeEvent } from "../tv2-dom.mjs";

const read = (rel) => readFileSync(join(repoRoot, rel), "utf8").replace(/\r\n/g, "\n");
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r)); };
const later = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
// (never assert.equal on two elements: a failure would print the whole page, and run out of memory)
const nameOf = (el) => (el ? `${el.tagName} ${el.dataset.k || el.dataset.act || el.dataset.nav || el.className}` : String(el));
const same = (a, b, why = "") => assert.ok(a === b, `${why ? `${why}: ` : ""}got ${nameOf(a)}, wanted ${nameOf(b)}`);
const RECT = { left: 0, top: 0, right: 100, bottom: 40, width: 100, height: 40 };

function boot(screens, { hash = "#/", globals = {} } = {}) {
  const { doc, win } = createTv2Dom({ activeElement: "body", defaultRect: RECT });
  const app = doc.createElement("div");
  app.id = "app";
  app.innerHTML = '<nav class="vertical-nav-bar-1"><a href="#/">Home</a><a href="#/discover">Discover</a><a href="#/library">Library</a></nav>';
  doc.body.appendChild(app);
  const timers = createFakeTimers();
  const calls = { back: 0, logged: [] };
  const page = { hash };
  const ctx = {
    ...adultGlobals,
    window: win, document: doc, console,
    location: { get hash() { return page.hash; }, set hash(v) { page.hash = v; }, replace(v) { page.hash = v; } },
    navigator: { language: "en-US" },
    CSS: { escape: (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, "\\$&") },
    IN_TV: true,
    settings: { veraTvScreens: true, reviews: true },
    ICONS: { people: "<svg></svg>" },
    log: (...a) => calls.logged.push(a),
    currentRoute: () => page.hash.replace(/^#\/?/, "").split("/")[0] || "board",
    bundledTv2Css: () => "",
    getComputedStyle: () => ({ display: "block", visibility: "visible", order: "0", overflowX: "visible", overflowY: "visible" }),
    history: { state: null, back() { calls.back++; }, replaceState(_s, _t, h) { page.hash = h; } },
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, setInterval: timers.setInterval, clearInterval: timers.clearInterval,
    apiKey: () => "",
    veraOut, veraNextUp, veraFirstOut,
    ...globals,
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  loadTv2Screen(ctx, "core");
  if (screens.includes("title")) vm.runInContext(read("vera/core/title-model.js"), ctx);
  for (const s of screens) loadTv2Screen(ctx, s);
  const T = vm.runInContext("VERA_TV2", ctx);
  T.ensure();
  return {
    ctx, doc, win, app, timers, calls, page, T,
    go(h) { page.hash = h; T.ensure(); },
    // a press as the TV sends it: every listener, from the window down to what's selected
    press(key, props = {}) {
      const at = doc.activeElement && doc.activeElement.isConnected ? doc.activeElement : doc.body;
      return at.dispatchEvent(makeEvent("keydown", { key, target: at, timeStamp: 0, ...props }));
    },
  };
}

// (the cast shelf makes the page draw itself whole once the title is in: the small DOM has no outerHTML)
const film = (id) => ({ id, type: "movie", name: `Film ${id}`, imdbRating: "8.5", links: [{ category: "Cast", name: "Someone" }] });
const ready = (meta) => ({ selected: { metaPath: { type: meta.type, id: meta.id }, streamPath: { id: meta.id } }, metaItem: { content: { type: "Ready", content: meta } }, libraryItem: null, streams: [{ content: { type: "Ready", content: [] } }] });
async function titlePage({ dispatch = async () => {}, globals = {} } = {}) {
  const reads = [];
  let env = null;
  env = boot(["title", "extras"], {
    hash: "#/detail/movie/tt1",
    globals: {
      core: () => ({
        getState: async (field) => { reads.push(field); const id = env ? env.page.hash.split("/")[3] : "tt1"; return ready(film(id || "tt1")); },
        dispatch,
      }),
      ...globals,
    },
  });
  await settle();
  const title = env.T.get("title");
  assert.ok(title.root && title.model, "the title page is up");
  return { ...env, reads, title };
}

test("direct TV entry checks the parent before showing details or requesting extras, including on opt-out", async () => {
  let on = false, extras = 0;
  const meta = { ...film("tt1"), description: "Hidden summary", trailerStreams: [{ ytId: "hidden12345", title: "Hidden trailer" }] };
  meta.links.push({ category: "Genres", name: "Adult" });
  const env = boot(["title", "extras"], {
    hash: "#/detail/movie/tt1",
    globals: {
      veraAdultOptIn: () => on,
      restrict: { kidsAge: () => on ? 0 : 12, verdict: () => true },
      core: () => ({ getState: async () => ready(meta) }),
      getInfo: async () => { extras++; return {}; },
    },
  });
  await settle();
  const title = env.T.get("title");
  const checkBlocked = () => {
    assert.equal(title.model, null);
    assert.doesNotMatch(title.root.innerHTML, /Hidden summary|Hidden trailer|hidden12345/);
    assert.match(title.root.innerHTML, /available on this profile/);
  };
  checkBlocked();
  assert.equal(extras, 0);
  on = true;
  title.ensure();
  await settle();
  assert.equal(title.model.summary, "Hidden summary");
  assert.equal(extras, 1);
  on = false;
  title.ensure();
  await settle();
  checkBlocked();
  assert.equal(extras, 1);
  title.press("back");
  assert.equal(env.calls.back, 1);
  title.teardown();
});

test("a late TV title restriction clears the already rendered details", async () => {
  const p = await titlePage();
  assert.ok(p.title.model);
  p.title.load(null, { tmdb: { adult: true } });
  assert.equal(p.title.model, null);
  assert.doesNotMatch(p.title.root.innerHTML, /Film tt1/);
  p.title.teardown();
});

// ---- 1, 2: answers that come in after the page was left ----

for (const [name, act] of [
  ["Mark watched", (t) => t.toggleWatched()],
  ["My List", (t) => t.toggleList()],
  ["an episode's Mark watched", (t) => t.markEpisode({ id: "tt1:1:1", season: 1, episode: 1 }, true)],
]) {
  test(`${name} answered after leaving the title page doesn't start its refresh again`, async () => {
    const answer = later();
    const p = await titlePage({ dispatch: () => answer.promise });
    const done = act(p.title);
    p.go("#/");
    same(p.title.root, null);
    p.timers.timeouts.clear();
    const before = p.reads.length;
    answer.resolve();
    await done;
    p.timers.runTimeouts();
    await settle();
    assert.equal(p.reads.length, before, "the page that's gone isn't read again");
    assert.equal(p.timers.timeouts.size, 0, "and nothing is left running");
  });
}

test("a refresh asked for after leaving the title page does nothing", async () => {
  const p = await titlePage();
  p.go("#/");
  p.timers.timeouts.clear();
  const before = p.reads.length;
  p.title.tick();
  await settle();
  assert.equal(p.reads.length, before);
  assert.equal(p.timers.timeouts.size, 0);
});

test("a failed My List change on one title leaves the next title's own change alone", async () => {
  const first = later();
  const second = later();
  const answers = [first.promise, second.promise];
  const p = await titlePage({ globals: { veraSearch: { list: () => answers.shift() } } });
  const a = p.title.toggleList();
  p.go("#/detail/movie/tt2");
  await settle();
  assert.equal(p.title.id, "tt2");
  const b = p.title.toggleList();
  first.resolve({ ok: false });
  await a;
  assert.equal(p.title.model.inList, true, "tt2 still shows as in My List");
  second.resolve({ ok: true });
  await b;
});

test("Trailer doesn't open over Home when its answer comes in after Back", async () => {
  const id = later();
  const opened = [];
  const p = await titlePage({ globals: { trailer: { idFor: () => id.promise }, theatre: { open: (o) => opened.push(o) } } });
  const done = p.title.trailer();
  await settle();
  p.go("#/");
  id.resolve("abc");
  await done;
  assert.equal(opened.length, 0);
});

test("Trailer still opens on the page it was asked from", async () => {
  const opened = [];
  const p = await titlePage({ globals: { trailer: { idFor: async () => "abc" }, theatre: { open: (o) => opened.push(o) } } });
  await p.title.trailer();
  assert.equal(opened.length, 1);
});

test("Streams of one film never put their state on the next film", async () => {
  const options = later();
  const p = await titlePage({
    globals: {
      veraTvList: { build: () => [{ st: { name: "CAM" }, d: { source: "CAM" } }], options: () => options.promise },
      veraPick: { order: (x) => x, choose: (x) => ({ item: x[0] }) },
      classifyStreamState: () => "cam_only",
    },
  });
  p.title.streamsWindow(null, p.title.elFor("top", 0));
  await settle();
  p.T.closeAllModals();
  p.go("#/detail/movie/tt2");
  await settle();
  options.resolve({});
  await settle();
  assert.equal(p.title.id, "tt2");
  assert.equal(p.title.extra.streamState, undefined);
});

test("a stream that plays for one episode stays known while another episode has none", async () => {
  let source = "WEB";
  const p = await titlePage({
    globals: {
      veraTvList: { build: () => [{ st: { name: source }, d: { source } }], options: async () => ({}) },
      veraPick: { order: (x) => x, choose: (x) => ({ item: x[0] }) },
      classifyStreamState: ([x]) => (x.source === "WEB" ? "hasUsable" : "noStreams"),
    },
  });
  p.title.model.series = true;
  p.title.streamsWindow({ id: "tt1", season: 1, episode: 1 }, p.title.elFor("top", 0));
  await settle();
  assert.equal(p.title.extra.streamState, "hasUsable");
  p.T.closeAllModals();
  source = "CAM";
  p.title.model.series = true;
  p.title.streamsWindow({ id: "tt1", season: 1, episode: 1 }, p.title.elFor("top", 0));
  await settle();
  assert.equal(p.title.extra.streamState, "hasUsable");
});

// ---- 3: signed out ----

test("the signed-out screen keeps the remote: arrows, both kinds of Back, and OK", async () => {
  const p = await titlePage();
  p.T.get("extras").showSignedOutScreen();
  const signIn = p.doc.querySelector('.vera-tv2-signedout [data-act="signin"]');
  for (const key of ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Escape", "Backspace"]) {
    const ev = p.press(key);
    same(p.doc.activeElement, signIn, key);
    assert.equal(ev.defaultPrevented, true, key);
  }
  p.doc.activeElement = p.doc.body;
  assert.equal(p.T.handleBack(), true);
  same(p.doc.activeElement, signIn, "the TV's own Back");
  assert.equal(p.calls.back, 0);
  p.press("Enter", { repeat: true });
  assert.ok(signIn.isConnected, "a held OK from the question before doesn't press it");
  p.press("Enter");
  assert.equal(p.page.hash, "#/intro");
  same(p.doc.querySelector(".vera-tv2-signedout"), null);
});

test("a title page loading behind the signed-out screen doesn't take the selection", async () => {
  const p = await titlePage();
  p.T.get("extras").showSignedOutScreen();
  const signIn = p.doc.querySelector('.vera-tv2-signedout [data-act="signin"]');
  p.go("#/detail/movie/tt2");
  await settle();
  assert.ok(!!p.title.model);
  same(p.doc.activeElement, signIn);
});

test("the signed-out screen goes away on Stremio's sign-in page", async () => {
  const p = await titlePage();
  p.T.get("extras").showSignedOutScreen();
  p.go("#/intro");
  same(p.doc.querySelector(".vera-tv2-signedout"), null);
});

// ---- 4, 5, 10: lost selections ----

test("Browse: a films-only Mood that waits for a key selects Filter, and Down from the top bar reaches it", async () => {
  const p = boot(["browse"], { hash: "#/discover", globals: { veraMood: { moodTypes: () => ["movie"] } } });
  const browse = p.T.get("browse");
  browse.open({ kind: "mood", id: "films-only", name: "Films Only", type: "movie" });
  await settle();
  const filter = browse.state.root.querySelector('[data-k="b-flt"]');
  same(browse.state.root.querySelector('[data-k="dt-0"]'), null, "it has no tabs");
  same(p.doc.activeElement, filter);
  browse.state.lastFocusKey = null;
  p.app.querySelector('a[href="#/discover"]').focus();
  assert.equal(p.press("ArrowDown").defaultPrevented, true);
  same(p.doc.activeElement, filter);
});

test("Browse and Library: Down from the top bar is let through when there's nothing to select", () => {
  for (const [name, hash] of [["browse", "#/discover"], ["library", "#/library"]]) {
    const p = boot([name], { hash });
    const mod = p.T.get(name);
    mod.state.root.innerHTML = "";
    const tab = p.app.querySelector(`a[href="${hash}"]`);
    tab.focus();
    const ev = makeEvent("keydown", { key: "ArrowDown" });
    assert.equal(mod.onKeyDown(ev), false, name);
    assert.equal(ev.defaultPrevented, false, name);
  }
});

function searchWithOneResult() {
  const p = boot(["moodsUi", "search"], { hash: "#/search", globals: { restrict: { isHidden: () => false, toggleHidden() {}, kidsAge: () => 0 } } });
  const search = p.T.get("search");
  const it = { id: "tt1", type: "movie", name: "The Matrix", year: "1999" };
  Object.assign(search.state, { q: "matrix", resultsFor: "matrix", rows: [{ key: "a", name: "Cinemeta", state: "Ready", rawState: "Ready", items: [it] }], results: [it], top: it, activeZone: "sres" });
  search._test.renderRight();
  const card = search.state.root.querySelector('[data-k="stop"]');
  card.focus();
  return { ...p, search, card };
}

test("Search: hiding the only result goes back to the keyboard, and typing goes on", async () => {
  const p = searchWithOneResult();
  p.search._test.openTitleHoldMenu(p.card, p.search.state.top, () => {});
  p.doc.querySelector('.vera-tv2-modal [data-act="hide"]').dispatchEvent(makeEvent("click"));
  await settle();
  same(p.search.state.root.querySelector('[data-zone="sres"][data-k="stop"]'), null);
  assert.ok(p.doc.activeElement.isConnected);
  assert.equal(p.doc.activeElement.dataset.zone, "kb");
  p.press("a");
  assert.equal(p.search.state.q, "matrixa");
});

test("Search: with nothing selected, arrows, typing and Back all work", () => {
  const p = searchWithOneResult();
  p.search.state.activeZone = "kb";
  p.doc.activeElement = p.doc.body;
  p.press("ArrowDown");
  assert.equal(p.doc.activeElement.dataset.zone, "kb");
  p.doc.activeElement = p.doc.body;
  p.press("Backspace");
  assert.equal(p.search.state.q, "matri");
  p.doc.activeElement = p.doc.body;
  assert.equal(p.press("Escape").defaultPrevented, true);
  assert.ok(p.doc.activeElement.classList.contains("vera-tv2-search"), "Back goes to its tab");
});

test("Search leaves the selection alone when it's in the top bar or a window is open", () => {
  const p = searchWithOneResult();
  const tab = p.app.querySelector("a.vera-tv2-search");
  tab.focus();
  Object.assign(p.search.state, { rows: [], results: [], top: null });
  p.search._test.renderRight();
  same(p.doc.activeElement, tab, "results that go away don't pull it down");
  const win = p.doc.createElement("div");
  win.className = "dxe-modal";
  p.doc.body.appendChild(win);
  p.doc.activeElement = p.doc.body;
  for (const key of ["ArrowDown", "a", "Escape"]) assert.equal(p.search.onKeyDown(makeEvent("keydown", { key })), false, key);
  same(p.doc.activeElement, p.doc.body);
});

test("Title: the remote's Back in the header goes back to Play first, then leaves", async () => {
  const p = await titlePage();
  p.title.move("up");
  assert.ok(p.doc.activeElement.closest(".vt-nav"));
  p.T.handleBack();
  assert.equal(p.calls.back, 0);
  assert.equal(p.doc.activeElement.dataset.k, "top:0");
  p.T.handleBack();
  assert.equal(p.calls.back, 1);
});

test("Title: an arrow with nothing selected brings the selection back", async () => {
  const p = await titlePage();
  p.doc.activeElement = p.doc.body;
  assert.equal(p.press("ArrowLeft").defaultPrevented, true);
  assert.equal(p.doc.activeElement.dataset.k, "top:0");
});

test("Title: while it loads an arrow reaches the header, and Back there leaves", async () => {
  const p = boot(["title"], { hash: "#/detail/movie/tt1", globals: { core: () => ({ getState: async () => null }) } });
  await settle();
  p.press("ArrowDown");
  assert.ok(p.doc.activeElement.closest(".vt-nav"));
  p.press("Escape");
  assert.equal(p.calls.back, 1);
});

// ---- at an edge the selection stays (dx.bi's keyNav looks for the nearest thing for any arrow let through) ----

function withKeyNav(p) {
  const src = read("dxbi.plugin.js");
  const from = src.indexOf("  const { wheelScroll, ringRoom, keyNav } =");
  const to = src.indexOf("};", src.indexOf("keyNav: { on: false, lastPress", from)) + 2;
  assert.ok(from > 0 && to > from, "keyNav is where it was");
  Object.assign(p.ctx, { performance: { now: () => 0 }, Element: class {}, preview: {}, carouselRows: () => [], homeLayout: { active: () => false }, ensureExtrasStyle() {}, SCROLL: "auto" });
  vm.runInContext(`${src.slice(from, to)}\nkeyNav.on = true; globalThis.testKeyNav = keyNav;`, p.ctx);
  let seen = 0;
  p.doc.addEventListener("keydown", (e) => { seen++; p.ctx.testKeyNav.onKey(e); }, true);
  const all = (n) => [n, ...n.children.flatMap(all)];
  for (const n of all(p.doc.documentElement)) Object.assign(n, { _rect: { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }, checkVisibility: () => true, scrollIntoView() {}, scrollBy() { this.scrolled = true; } });
  p.doc.elementFromPoint = (x, y) => all(p.doc.body).filter((n) => { const r = n.getBoundingClientRect(); return r.width && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; }).pop() || null;
  return () => seen;
}
const place = (el, left, top, width, height) => { el._rect = { left, top, width, height, right: left + width, bottom: top + height }; };

test("Browse: arrows at the grid's edges stay on the title", () => {
  const p = boot(["browse"], { hash: "#/discover" });
  const { state, _test } = p.T.get("browse");
  Object.assign(state, { items: Array.from({ length: 8 }, (_, i) => ({ id: `tt${i}`, type: "movie", name: `Film ${i}` })), loading: false, hasMore: false });
  _test.render("gp-7");
  const seen = withKeyNav(p);
  const cards = state.root.querySelectorAll(".vera-tv2-gp");
  cards.forEach((c, i) => place(c, 50 + (i % 6) * 195, 200 + Math.floor(i / 6) * 330, 180, 300));
  for (const [i, key] of [[7, "ArrowRight"], [7, "ArrowDown"], [0, "ArrowLeft"]]) {
    cards[i].focus();
    p.press(key);
    same(p.doc.activeElement, cards[i], `${key} on title ${i + 1}`);
  }
  assert.equal(seen(), 0);
  cards[0].focus();
  p.press("ArrowRight");
  same(p.doc.activeElement, cards[1], "inside the grid it moves");
});

test("Title: Down on the last shelf stays there, and the page doesn't scroll away", async () => {
  const p = await titlePage();
  p.title.load(p.title.snap, { more: { like: [{ id: "tt8", type: "movie", name: "Eight" }, { id: "tt9", type: "movie", name: "Nine" }] } });
  assert.equal(p.title.rows().at(-1).id, "mlt");
  const seen = withKeyNav(p);
  Object.assign(p.title.ui, { row: "mlt", col: 0 });
  p.title.applyFocus();
  const card = p.doc.activeElement;
  assert.equal(card.dataset.k, "mlt:0");
  const scroll = p.title.root.querySelector(".vt-scroll");
  Object.assign(scroll, { scrollTop: 0, clientHeight: 720, scrollHeight: 3000 });
  p.ctx.getComputedStyle = (n) => ({ display: "block", visibility: "visible", overflowX: "visible", overflowY: n === scroll ? "auto" : "visible" });
  for (const key of ["ArrowDown", "ArrowLeft"]) {
    p.press(key);
    same(p.doc.activeElement, card, key);
    assert.equal(scroll.scrolled, undefined, key);
  }
  assert.equal(seen(), 0);
});

// ---- 6, 7: holds ----

function whoScreen(over = {}) {
  const picked = [];
  const list = [{ id: "v1", name: "Alice" }, { id: "v2", name: "Bob" }];
  const p = boot(["who"], { globals: { viewers: { list: () => ({ current: "v1", list }), current: () => list[0], select: (id) => picked.push(id), anyKids: () => false }, ...over } });
  const who = p.T.get("who");
  who.open();
  return { ...p, who, picked, tile: (id) => p.doc.querySelector(`[data-who-tile="${id}"]`) };
}

test("Who's watching: a held profile can be picked again after its Edit window closes", async () => {
  const p = whoScreen();
  const bob = p.tile("v2");
  bob.dispatchEvent(makeEvent("contextmenu"));
  await settle();
  assert.equal(p.T.hasModal(), true);
  assert.ok(bob.classList.contains("vera-tv2-held"), "held while the window is open");
  p.T.closeTopModal();
  assert.equal(bob.classList.contains("vera-tv2-held"), false);
  bob.dispatchEvent(makeEvent("click"));
  await settle();
  assert.deepEqual(p.picked, ["v2"]);
});

test("Who's watching: a refused hold, and a cancelled PIN, let the profile go too", async () => {
  const refused = whoScreen({ veraStremio: { on: () => true, adminNow: () => false, locked: () => false } });
  refused.tile("v2").dispatchEvent(makeEvent("contextmenu"));
  await settle();
  assert.equal(refused.T.hasModal(), false);
  assert.equal(refused.tile("v2").classList.contains("vera-tv2-held"), false);

  const list = [{ id: "v1", name: "Alice" }, { id: "v2", name: "Bob", kids: 7 }];
  const pin = whoScreen({
    viewers: { list: () => ({ current: "v1", list }), current: () => list[0], anyKids: () => true },
    store: { get: (k, d) => (k === "parentPin" ? "hash" : d), set() {} },
    parentPin: { isSet: () => true, has: () => true, check: async () => false },
  });
  pin.tile("v2").dispatchEvent(makeEvent("contextmenu"));
  await settle();
  assert.equal(pin.T.hasModal(), true, "it asks for the PIN");
  assert.ok(pin.tile("v2").classList.contains("vera-tv2-held"));
  pin.T.closeTopModal();
  await settle();
  assert.equal(pin.tile("v2").classList.contains("vera-tv2-held"), false);
});

const holdListeners = (el) => ["keydown", "keyup", "blur", "contextmenu"].reduce((n, t) => n + (el._listeners.get(`${t}:0`) || []).length, 0);

test("Who's watching lets go of its profiles when it's drawn again or closed, and holds still work", async () => {
  const p = whoScreen();
  const first = p.tile("v1");
  assert.ok(first._veraHold);
  p.who.open();
  assert.ok(!first._veraHold);
  assert.equal(holdListeners(first), 0);
  const second = p.tile("v1");
  assert.ok(second !== first);
  second.dispatchEvent(makeEvent("contextmenu"));
  await settle();
  assert.equal(p.T.hasModal(), true, "the new one opens Edit");
  p.who.close();
  assert.ok(!second._veraHold);
});

function board(p, ids) {
  const content = p.doc.createElement("div");
  content.className = "board-content-1";
  content.innerHTML = `<section class="dx-hero"><div class="dx-hero-slide is-active"><button class="dx-btn dx-btn-primary">Play</button></div></section>
    <div class="board-row-poster-1 meta-row-container-1"><div class="header-container-1"><div class="title-container-1"><div class="title-1">Popular Films</div></div><a class="see-all-container-1" href="#/discover">See All</a></div>
    <div class="meta-items-container-1">${ids.map((id) => `<div class="meta-item-container-1"><a class="meta-item-link-1" href="#/detail/movie/${id}" title="${id}"><div class="poster-container-1"></div></a></div>`).join("")}</div></div>`;
  p.app.appendChild(content);
  return content;
}

test("Home lets go of the rows and billboard Stremio replaced, and the ones on screen keep working", () => {
  const p = boot(["home"]);
  const old = board(p, ["tt1", "tt2"]);
  p.T.ensure();
  const link = old.querySelector(".meta-item-link-1");
  const hero = old.querySelector(".dx-hero");
  assert.ok(link._veraHold && holdListeners(link) >= 5, "a hold and the Enter guard");
  p.T.ensure();
  assert.ok(link._veraHold, "a title still on screen keeps its hold");
  old.remove();
  const now = board(p, ["tt3"]);
  p.T.ensure();
  assert.ok(!link._veraHold);
  assert.equal(holdListeners(link), 0);
  assert.equal((hero._listeners.get("click:0") || []).length, 0);
  assert.ok(now.querySelector(".meta-item-link-1")._veraHold);
});

test("Home lets go of a pinned Mood's titles when the row is drawn again", async () => {
  let sort = "popular";
  const p = boot(["home"], {
    globals: {
      apiKey: () => "key",
      viewers: { current: () => ({ id: "v1", name: "Alice" }) },
      veraSearch: {
        moodsState: () => ({ viewer: "v1", pinnedHome: ["cozy"], pinnedConfig: { cozy: { sort } }, custom: [] }),
        moodRows: async () => ({ viewer: "v1", rows: [{ id: "cozy", name: "Cozy", items: [{ id: "tt1", type: "movie", name: "One" }] }] }),
      },
    },
  });
  const content = board(p, ["tt5"]);
  const pinned = () => content.querySelector(".vera-tv2-pinned-mood .meta-item-link-1");
  p.T.ensure();
  await settle();
  const first = pinned();
  assert.ok(first && first._veraHold);
  sort = "rating";
  p.T.ensure();
  await settle();
  assert.ok(pinned() !== first);
  assert.ok(!first._veraHold);
  assert.ok(pinned()._veraHold);
});

// ---- 8, 11 ----

test("Reviews shows one IMDb line however often it's opened, and leaves the saved answer alone", async () => {
  const saved = { ids: {}, scores: [{ name: "Rotten Tomatoes", value: "83%" }] };
  const p = await titlePage({ globals: { reviews: { load: async () => saved } } });
  for (let i = 0; i < 3; i++) {
    p.title.reviewsWindow(null);
    await settle();
    const lines = p.doc.querySelectorAll(".vt-facts-list span").map((n) => n.textContent);
    assert.deepEqual(lines, ["IMDb", "Rotten Tomatoes"]);
    p.T.closeAllModals();
  }
  assert.equal(saved.scores.length, 1);
});

test("Library's search box takes quotes and brackets from a real keyboard", () => {
  const p = boot(["library"], { hash: "#/library" });
  p.T.get("library").state.root.querySelector('[data-k="l-srch"]').dispatchEvent(makeEvent("click"));
  const sheet = p.doc.querySelector(".vera-tv2-modal .vera-tv2-sheet");
  const find = sheet.querySelector.bind(sheet);
  // (a browser refuses a selector with a stray quote, bracket or backslash; the small DOM doesn't)
  sheet.querySelector = (sel) => {
    if (!/^(\[[a-z-]+(="[^"\\\]]*")?\]|[.a-z0-9-]+)+$/i.test(sel)) throw new SyntaxError(`'${sel}' is not a valid selector`);
    return find(sel);
  };
  let typed = "";
  for (const key of ['"', "\\", "]", "a"]) {
    typed += key;
    p.press(key);
    assert.equal(find(".vera-tv2-entry").textContent, typed);
  }
  assert.equal(p.doc.activeElement.dataset.k, "lk-a");
  assert.deepEqual(p.calls.logged, []);
});

// ---- 9 ----

test("the Android bundle task declares every folder its bundles are built from, and the sync address", () => {
  const gradle = read("tv/app/build.gradle.kts");
  const inputs = gradle.slice(gradle.indexOf("sourceInputs.from("), gradle.indexOf("variant.sources.assets"));
  const declared = [...inputs.matchAll(/repoDir\.(?:dir|file)\("([^"]+)"\)/g)].map((m) => m[1]);
  const files = new Set();
  const walk = (rel) => {
    if (files.has(rel)) return;
    files.add(rel);
    for (const m of read(rel).matchAll(/^\s*(?:import|export)\b[^;]*?["'](\.[^"']+)["']/gm)) walk(relative(repoRoot, join(repoRoot, dirname(rel), m[1])).replaceAll("\\", "/"));
  };
  for (const e of readdirSync(join(repoRoot, "vera/bridge/entries"))) walk(`vera/bridge/entries/${e}`);
  assert.ok([...files].some((f) => f.startsWith("vera/playback/")) && statSync(join(repoRoot, "vera/playback")).isDirectory());
  const missing = [...files].filter((f) => !declared.some((d) => f === d || f.startsWith(`${d}/`)));
  assert.deepEqual(missing, []);
  assert.match(gradle, /@get:Input\s+abstract val syncEndpoint: Property<String>/);
  assert.match(gradle, /syncEndpoint\.set\(providers\.environmentVariable\("VERA_SYNC_ENDPOINT"\)/);
});
