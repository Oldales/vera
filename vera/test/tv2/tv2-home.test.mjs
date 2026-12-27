// Unit tests for Vera TV2 Step 3: Home screen (vera/tv2/home.js & vera/tv2/home.css)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import vm from "node:vm";
import { createTv2Dom as createMiniDom, loadTv2Screen, readTv2Screen } from "../tv2-dom.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const homeSrc = readTv2Screen("home");
const homeCss = readFileSync(join(root, "vera/tv2/home.css"), "utf8");

function makeFakeClock(startMs = 1_000_000) {
  let now = startMs;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout(fn, ms = 0) {
      const id = nextId++;
      timers.set(id, { fn, at: now + Math.max(0, Number(ms) || 0) });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let next = null;
        for (const [id, t] of timers) {
          if (t.at <= target && (!next || t.at < next.at)) next = { id, ...t };
        }
        if (!next) break;
        now = next.at;
        timers.delete(next.id);
        next.fn();
      }
      now = target;
    },
    pendingCount: () => timers.size,
  };
}

function buildBoardDom(doc, { withHero = true, rows = null } = {}) {
  const app = doc.createElement("div");
  app.id = "app";
  doc.body.appendChild(app);
  doc.body.setAttribute("data-dx-route", "board");

  // Header
  const navWrap = doc.createElement("div");
  navWrap.className = "main-nav-bars-container-1";
  const hnav = doc.createElement("nav");
  hnav.className = "horizontal-nav-bar-1";
  hnav.offsetWidth = 1280;
  hnav.offsetHeight = 61;
  const btns = doc.createElement("div");
  btns.className = "buttons-container-1";
  const av = doc.createElement("div");
  av.className = "nav-menu-popup-label-1";
  av.tabIndex = 0;
  av.offsetWidth = 44;
  av.offsetHeight = 44;
  btns.appendChild(av);
  hnav.appendChild(btns);

  const vnav = doc.createElement("nav");
  vnav.className = "vertical-nav-bar-1";
  vnav.offsetWidth = 520;
  vnav.offsetHeight = 44;
  const makeTab = (href, label, selected) => {
    const a = doc.createElement("a");
    a.setAttribute("href", href);
    a.className = "nav-tab-button-1" + (selected ? " selected" : "");
    a.offsetWidth = 90;
    a.offsetHeight = 40;
    const sp = doc.createElement("div");
    sp.className = "label-1";
    sp.textContent = label;
    a.appendChild(sp);
    return a;
  };
  vnav.appendChild(makeTab("#/", "Board", true));
  vnav.appendChild(makeTab("#/discover", "Discover", false));
  vnav.appendChild(makeTab("#/library", "Library", false));
  navWrap.appendChild(hnav);
  navWrap.appendChild(vnav);
  app.appendChild(navWrap);

  // Board content
  const boardContainer = doc.createElement("div");
  boardContainer.className = "board-container-1";
  const content = doc.createElement("div");
  content.className = "board-content-1";
  boardContainer.appendChild(content);
  app.appendChild(boardContainer);

  // Billboard
  if (withHero) {
    const heroEl = doc.createElement("section");
    heroEl.className = "dx-hero";
    heroEl.innerHTML =
      `<div class="dx-hero-slide is-active" data-i="0">`
      + `<div class="dx-hero-backdrop"></div>`
      + `<div class="dx-hero-content">`
      + `<div class="dx-hero-kicker"><b>VERA</b>Film</div>`
      + `<h1 class="dx-hero-title">Dune: Part Two</h1>`
      + `<div class="dx-hero-meta"><span class="dx-imdb"><i>IMDb</i>8.5</span><span>2024</span><span class="dx-pill">Film</span></div>`
      + `<p class="dx-hero-desc">Paul Atreides unites with the Fremen.</p>`
      + `<div class="dx-hero-actions"><button class="dx-btn dx-btn-primary" data-href="/detail/movie/tt15239678/tt15239678">Play</button><button class="dx-btn dx-btn-secondary" data-href="/detail/movie/tt15239678">More Info</button></div>`
      + `</div></div>`
      + `<div class="dx-hero-slide" data-i="1">`
      + `<div class="dx-hero-backdrop"></div>`
      + `<div class="dx-hero-content">`
      + `<div class="dx-hero-kicker"><b>VERA</b>Series</div>`
      + `<h1 class="dx-hero-title">Severance</h1>`
      + `<div class="dx-hero-actions"><button class="dx-btn dx-btn-primary" data-href="/detail/series/tt11280740">Play</button><button class="dx-btn dx-btn-secondary" data-href="/detail/series/tt11280740">More Info</button></div>`
      + `</div></div>`
      + `<div class="dx-hero-dots"><button class="dx-hero-dot is-active" data-i="0"></button><button class="dx-hero-dot" data-i="1"></button></div>`;
    content.appendChild(heroEl);
  }

  function makeCard(id, type, title, { watched = false } = {}) {
    const card = doc.createElement("div");
    card.className = "meta-item-container-1";
    const link = doc.createElement("a");
    link.className = "meta-item-link-1";
    link.setAttribute("href", `#/detail/${type}/${id}`);
    link.setAttribute("title", title);
    const poster = doc.createElement("div");
    poster.className = "poster-container-1";
    const layer = doc.createElement("div");
    layer.className = "poster-image-layer-1";
    const img = doc.createElement("img");
    img.className = "poster-image-1";
    img.setAttribute("src", `https://images.metahub.space/poster/small/${id}/img`);
    layer.appendChild(img);
    poster.appendChild(layer);
    if (watched) {
      const w = doc.createElement("div");
      w.className = "watched-icon-layer-1";
      poster.appendChild(w);
    }
    const bar = doc.createElement("div");
    bar.className = "title-bar-container-1";
    const lbl = doc.createElement("div");
    lbl.className = "title-label-1";
    lbl.textContent = title;
    bar.appendChild(lbl);
    link.appendChild(poster);
    link.appendChild(bar);
    card.appendChild(link);
    return card;
  }

  function makePosterRow(title, items, extraClass = "", seeAllHref = "#/discover/cinemeta/movie/top") {
    const row = doc.createElement("div");
    row.className = `board-row-poster-1 meta-row-container-1 ${extraClass}`.trim();
    const head = doc.createElement("div");
    head.className = "header-container-1";
    const tc = doc.createElement("div");
    tc.className = "title-container-1";
    const t = doc.createElement("div");
    t.className = "title-1";
    t.textContent = title;
    tc.appendChild(t);
    head.appendChild(tc);
    if (seeAllHref) {
      const sa = doc.createElement("a");
      sa.className = "see-all-container-1";
      sa.setAttribute("href", seeAllHref);
      sa.textContent = "See All";
      head.appendChild(sa);
    }
    const track = doc.createElement("div");
    track.className = "meta-items-container-1";
    track.clientWidth = 1234; // 1280 - 46px left margin
    for (const it of items) track.appendChild(makeCard(it.id, it.type || "movie", it.title, it));
    row.appendChild(head);
    row.appendChild(track);
    return row;
  }

  function makeCwRow(items) {
    const row = doc.createElement("div");
    row.className = "board-row-1 continue-watching-row-1 meta-row-container-1";
    const head = doc.createElement("div");
    head.className = "header-container-1";
    const tc = doc.createElement("div");
    tc.className = "title-container-1";
    const t = doc.createElement("div");
    t.className = "title-1";
    t.textContent = "Continue watching";
    tc.appendChild(t);
    head.appendChild(tc);
    const sa = doc.createElement("a");
    sa.className = "see-all-container-1";
    sa.setAttribute("href", "#/library");
    head.appendChild(sa);
    const track = doc.createElement("div");
    track.className = "meta-items-container-1";
    track.clientWidth = 1234;
    for (const it of items) track.appendChild(makeCard(it.id, it.type || "series", it.title, it));
    row.appendChild(head);
    row.appendChild(track);
    return row;
  }

  function makeAiringRow(items) {
    const row = doc.createElement("section");
    row.className = "dxe-airing";
    row.innerHTML = `<div class="dxe-airing-head"><h2>Airing this week</h2><span>New episodes</span></div>`
      + `<div class="dxe-airing-track">${items.map((it) =>
        `<button class="dxe-air" data-href="/detail/series/${it.id}"><span class="dxe-air-text"><b>${it.title}</b></span></button>`
      ).join("")}</div>`;
    row.querySelector(".dxe-airing-track").clientWidth = 1234;
    return row;
  }

  if (rows) {
    for (const r of rows({ makePosterRow, makeCwRow, makeAiringRow })) content.appendChild(r);
  } else {
    // Deliberately insert in scrambled DOM order to verify canonical ordering!
    content.appendChild(makePosterRow("Popular Films", [
      { id: "tt1", title: "Film 1" }, { id: "tt2", title: "Film 2" }, { id: "tt3", title: "Film 3" },
      { id: "tt4", title: "Film 4" }, { id: "tt5", title: "Film 5" }, { id: "tt6", title: "Film 6" },
      { id: "tt7", title: "Film 7" }, { id: "tt8", title: "Film 8" },
    ]));
    content.appendChild(makePosterRow("Anime Airing Now", [
      { id: "tt20", type: "series", title: "Frieren" }, { id: "tt21", type: "series", title: "Solo Leveling" },
    ]));
    content.appendChild(makePosterRow("Series for you", [
      { id: "tt30", type: "series", title: "Severance" }, { id: "tt31", type: "series", title: "Andor" },
    ], "dxe-foryou"));
    content.appendChild(makePosterRow("Films for you", [
      { id: "tt40", type: "movie", title: "Past Lives" }, { id: "tt41", type: "movie", title: "Interstellar" },
    ], "dxe-foryou"));
    content.appendChild(makePosterRow("My List", [
      { id: "tt50", type: "movie", title: "Arrival" }, { id: "tt51", type: "series", title: "Shogun" },
    ], "dxe-mylist", "#/library"));
    content.appendChild(makeCwRow([
      { id: "tt60", type: "series", title: "The Bear" },
      { id: "tt61", type: "movie", title: "Blade Runner 2049" },
      { id: "tt62", type: "series", title: "Arcane" },
    ]));
    content.appendChild(makeAiringRow([
      { id: "tt70", title: "Frieren" },
      { id: "tt71", title: "Severance" },
    ]));
    content.appendChild(makePosterRow("Custom Addon Catalog", [
      { id: "tt80", type: "movie", title: "Extra 1" },
    ]));
  }

  return { app, content, hnav, vnav };
}

function setupEnv(opts = {}) {
  const { doc, win, dispatchEvent } = createMiniDom();
  const clock = makeFakeClock(opts.startMs ?? 1_000_000);
  const { app, content, hnav, vnav } = buildBoardDom(doc, opts);

  let route = opts.route ?? "board";
  const navigated = [];
  const dispatched = [];
  const dismissed = [];
  const listCalls = [];
  const hiddenSet = new Set();
  const libraryIds = new Set(opts.inList || ["tt50", "tt51"]);
  const watchedFlags = new Map(opts.watched || []);
  let heroShows = 0;

  const heroMock = {
    index: 0,
    items: [{ id: "tt15239678", name: "Dune: Part Two" }, { id: "tt11280740", name: "Severance" }],
    timer: null,
    show(i) {
      heroShows++;
      this.index = (i + this.items.length) % this.items.length;
      const slides = [...doc.querySelectorAll(".dx-hero-slide")];
      const dots = [...doc.querySelectorAll(".dx-hero-dot")];
      slides.forEach((s, n) => s.classList.toggle("is-active", n === this.index));
      dots.forEach((d, n) => d.classList.toggle("is-active", n === this.index));
    },
  };

  const settings = {
    veraTvScreens: true,
    liteMode: "off",
    billboardInterval: "9",
    watchedTitles: "show",
    ...(opts.settings || {}),
  };

  const homeLayoutMock = opts.homeLayout || {
    active: () => false,
    data: () => ({ order: [], hidden: [], names: {} }),
  };

  const sandbox = {
    __VERA_TARGET__: opts.target,
    IN_TV: opts.inTv !== false,
    settings,
    ICONS: { people: "<svg/>" },
    log: () => {},
    bundledTv2Css: () => homeCss,
    currentRoute: () => route,
    setRoute: (r) => { route = r; doc.body.setAttribute("data-dx-route", r); },
    navigate: (p) => { navigated.push(p); },
    location: { hash: "#/" },
    document: doc,
    window: win,
    Date: { now: () => clock.now() },
    setTimeout: (fn, ms) => clock.setTimeout(fn, ms),
    clearTimeout: (id) => clock.clearTimeout(id),
    getComputedStyle: () => ({ columnGap: "11px", gap: "11px", paddingLeft: "5px", paddingRight: "51px" }),
    hero: heroMock,
    homeLayout: homeLayoutMock,
    myList: { built: "sig" },
    viewers: { current: () => ({ id: "v1", name: "Alex" }) },
    stremioLibrary: () => [...libraryIds].map((id) => ({ _id: id, type: "movie", removed: false, temp: false, state: {} })),
    core: () => ({
      dispatch: (a) => { dispatched.push(a); },
    }),
    veraSearch: {
      dismiss: (id, viewer) => { dismissed.push({ id, viewer }); return Promise.resolve({ ok: true }); },
      list: (item, add, viewer) => {
        listCalls.push({ item, add, viewer });
        if (add) libraryIds.add(item.id); else libraryIds.delete(item.id);
        return Promise.resolve({ ok: true });
      },
    },
    restrict: {
      kidsAge: () => opts.kidsAge || 0,
      isHidden: (t, id) => hiddenSet.has(`${t}:${id}`),
      toggleHidden: (info) => {
        const k = `${info.type}:${info.id}`;
        if (hiddenSet.has(k)) hiddenSet.delete(k); else hiddenSet.add(k);
        return hiddenSet.has(k);
      },
    },
    hideButton: { toast: null },
    libraryWatched: { flags: watchedFlags },
    veraWatch: { mark: () => {} },
    scheduleSync: () => {},
    homeRows: { ahead: () => {} },
    preview: { close: () => {}, library: { ids: libraryIds } },
    quickPlay: { on: true, intent: null },
    ...(opts.extra || {}),
  };
  win.document = doc;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  loadTv2Screen(ctx, "core");
  loadTv2Screen(ctx, "home");
  if (opts.autoEnsure !== false) {
    vm.runInContext("VERA_TV2.ensure()", ctx);
  }
  const VERA_TV2 = vm.runInContext('typeof VERA_TV2 !== "undefined" ? VERA_TV2 : null', ctx);
  // (off the TV the core is null, or an inert stub with nothing registered)
  const home = VERA_TV2 ? VERA_TV2.get("home") : null;

  const pressKey = (key, extra = {}) => {
    const target = doc.activeElement || doc.body;
    return dispatchEvent(target, { type: "keydown", key, ...extra });
  };
  const releaseKey = (key, extra = {}) => {
    const target = doc.activeElement || doc.body;
    return dispatchEvent(target, { type: "keyup", key, ...extra });
  };

  return {
    doc, win, app, content, hnav, vnav, clock, VERA_TV2, home,
    settings, heroMock, navigated, dispatched, dismissed, listCalls,
    hiddenSet, libraryIds, watchedFlags,
    getHeroShows: () => heroShows,
    pressKey, releaseKey, dispatchEvent,
    setRoute: sandbox.setRoute,
    sandbox,
  };
}

const flushMicrotasks = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

// ---------------------------------------------------------------------------
// 1. Target gating
// ---------------------------------------------------------------------------
test("target gating: registers on tv/undefined, skips on mobile and desktop", () => {
  const tvEnv = setupEnv({ target: "tv" });
  assert.ok(tvEnv.home, "registered on tv target");

  const undefEnv = setupEnv({ target: undefined });
  assert.ok(undefEnv.home, "registered when __VERA_TARGET__ is undefined");

  const mobileEnv = setupEnv({ target: "mobile", autoEnsure: false });
  assert.equal(mobileEnv.home, null, "not registered on mobile");

  const desktopEnv = setupEnv({ target: "desktop", autoEnsure: false });
  assert.equal(desktopEnv.home, null, "not registered on desktop");
});

// ---------------------------------------------------------------------------
// 2. placeTrack math (beginning, mid-row 462px expansion, end clamping, off-screen snap)
// ---------------------------------------------------------------------------
test("placeTrack: beginning alignment, mid-row 462px expansion, and full row ends with no empty space after See All", () => {
  const { content, home } = setupEnv();
  const popRow = [...content.children].find((r) => r.dataset.veraTv2Row === "popular-films");
  assert.ok(popRow, "Popular Films row found");
  const track = popRow.querySelector(".vera-tv2-track");
  const items = [...track.children];
  // 8 posters + 1 See All tile = 9 items
  assert.equal(items.length, 9);
  assert.ok(items[8].classList.contains("vera-tv2-seeall"), "See All tile is last");

  // Track visible width: clientWidth 1234 - padLeft 5 - padRight 51 = 1178
  const visible = 1234 - 5 - 51;
  const gap = 11;
  const closedW = 173;
  const openW = 462;
  const seeAllW = 120;

  // Index 0 -> target 0
  const t0 = home.placeTrack(track, items[0], true);
  assert.equal(t0, 0);
  assert.equal(track.scrollLeft, 0);
  assert.ok(items[0].classList.contains("vera-tv2-open"));

  // Index 2 -> sits at start: 2 * (173 + 11) = 368
  const t2 = home.placeTrack(track, items[2], true);
  assert.equal(t2, 2 * (closedW + gap));
  assert.equal(track.scrollLeft, 368);
  assert.ok(items[2].classList.contains("vera-tv2-open"));
  assert.ok(!items[0].classList.contains("vera-tv2-open"));

  // Index 7 (last poster, open to 462px): total settled width = 7*173 + 462 + 120 + 8*11 = 1881
  // Clamped maxScroll = 1881 - 1178 = 703
  const expectedTotalPoster = 7 * closedW + openW + seeAllW + 8 * gap;
  const expectedMaxPoster = expectedTotalPoster - visible;
  const t7 = home.placeTrack(track, items[7], true);
  assert.equal(t7, expectedMaxPoster);
  assert.equal(Number(track.dataset.target), expectedMaxPoster);

  // Verify expanded 462px card is completely within [t7, t7 + visible] AND See All ends flush at t7 + visible!
  const card7Start = 7 * (closedW + gap);
  const card7End = card7Start + openW;
  const seeAllEnd = card7End + gap + seeAllW;
  assert.ok(card7Start >= t7, "expanded card left edge stays inside viewport");
  assert.ok(card7End <= t7 + visible, "expanded card right edge stays inside viewport");
  assert.equal(seeAllEnd, t7 + visible, "See All ends flush at right margin with zero empty space");

  // Index 8 (See All tile, 120px): all 8 posters closed (173px), total = 8*173 + 120 + 8*11 = 1592
  // Clamped maxScroll = 1592 - 1178 = 414
  const expectedTotalSeeAll = 8 * closedW + seeAllW + 8 * gap;
  const t8 = home.placeTrack(track, items[8], true);
  assert.equal(t8, expectedTotalSeeAll - visible);
  assert.ok(!items[7].classList.contains("vera-tv2-open"));
});

test("placeTrack: off-screen card snaps to edge before smooth scroll, and Right on last item does nothing", () => {
  const { content, home, pressKey, doc } = setupEnv();
  const popRow = [...content.children].find((r) => r.dataset.veraTv2Row === "popular-films");
  const track = popRow.querySelector(".vera-tv2-track");
  const items = [...track.children];

  // Track viewport rect [46, 1280]
  track._rect = { left: 46, right: 1280, top: 200, bottom: 460, width: 1234, height: 260 };
  // Simulate card 3 currently off-screen to the right (left 1320)
  items[3]._rect = { left: 1320, right: 1493, top: 200, bottom: 460, width: 173, height: 260 };

  const writes = [];
  let rawScrollLeft = 0;
  Object.defineProperty(track, "scrollLeft", {
    get: () => rawScrollLeft,
    set: (v) => { writes.push({ v, behavior: track.style.scrollBehavior }); rawScrollLeft = v; },
    configurable: true,
  });

  const target = home.placeTrack(track, items[3], false);
  assert.equal(writes.length, 2, "snaps off-screen card first with auto, then slides smoothly to target");
  assert.equal(writes[0].behavior, "auto");
  assert.ok(writes[0].v > 0, "snap brought off-screen card to edge");
  assert.equal(writes[1].behavior, "smooth");
  assert.equal(writes[1].v, target);

  // Right on last item (See All) stays put
  items[8].focus();
  pressKey("ArrowRight");
  assert.equal(doc.activeElement, items[8], "Right on last item does nothing");
});

// ---------------------------------------------------------------------------
// 3. Up/Down rules & 0.8s quick-return via VERA_TV2.rowMemory
// ---------------------------------------------------------------------------
test("Up/Down enters rows at index 0, except returning within 0.8s restores card index", () => {
  const { doc, home, clock, pressKey, hnav } = setupEnv();
  const rows = home.getHomeRows();
  assert.ok(rows.length >= 4);

  // Start on billboard Play button
  const playBtn = doc.querySelector(".dx-hero-slide.is-active .dx-btn-primary");
  playBtn.focus();
  assert.equal(doc.documentElement.classList.contains("vera-tv2-inrows"), false);

  // Down from billboard -> row 0 (Airing), index 0, sets inrows & solid header
  pressKey("ArrowDown");
  assert.equal(doc.documentElement.classList.contains("vera-tv2-inrows"), true);
  assert.equal(hnav.classList.contains("vera-tv2-nav-solid"), true);
  assert.equal(doc.activeElement, rows[0].querySelector(".dxe-air"));

  // Down to Continue Watching (row 1), move right twice to index 2
  pressKey("ArrowDown");
  const cwItems = [...rows[1].querySelectorAll('[class*="meta-item-container"]')];
  assert.equal(doc.activeElement, cwItems[0].querySelector("a"));
  pressKey("ArrowRight");
  pressKey("ArrowRight");
  assert.equal(doc.activeElement, cwItems[2].querySelector("a"));

  // Down to Moods (row 2) -> enters at index 0 (Feel-good)
  pressKey("ArrowDown");
  const moodBtns = [...rows[2].querySelectorAll(".vera-tv2-mood")];
  assert.equal(doc.activeElement, moodBtns[0]);

  // Quick-return Up within 0.8s (+400ms) -> restores CW index 2!
  clock.advance(400);
  pressKey("ArrowUp");
  assert.equal(doc.activeElement, cwItems[2].querySelector("a"), "returning within 0.8s restores index 2");

  // Go down again, wait > 0.8s (+950ms), return Up -> resets to index 0!
  pressKey("ArrowDown");
  assert.equal(doc.activeElement, moodBtns[0]);
  clock.advance(950);
  pressKey("ArrowUp");
  assert.equal(doc.activeElement, cwItems[0].querySelector("a"), "returning after >0.8s resets to start (index 0)");

  // Up to row 0, then Up to billboard restores transparent header
  pressKey("ArrowUp");
  pressKey("ArrowUp");
  assert.equal(doc.activeElement, playBtn);
  assert.equal(doc.documentElement.classList.contains("vera-tv2-inrows"), false);
  assert.equal(hnav.classList.contains("vera-tv2-nav-solid"), false);
});

// ---------------------------------------------------------------------------
// 4. Moods row injection & canonical row ordering
// ---------------------------------------------------------------------------
test("Moods row injection, 6 approved moods, browse dispatch/fallback, and canonical Home row order", () => {
  const { content, home, VERA_TV2, navigated } = setupEnv();

  // Verify canonical row order (even though DOM started scrambled)
  const orderedIds = Array.from(home.getHomeRows(), (r) => r.dataset.veraTv2Row);
  assert.deepEqual(orderedIds.slice(0, 8), [
    "air",
    "cw",
    "moods",
    "mylist",
    "films-for-you",
    "series-for-you",
    "anime-airing",
    "popular-films",
  ]);
  assert.equal(orderedIds.length, 9, "remaining addon row placed after canonical 8");

  // Continue Watching has NO See All tile; poster rows DO
  const cwRow = home.getHomeRows()[1];
  assert.equal(cwRow.querySelector(".vera-tv2-seeall"), null, "Continue Watching has no See All tile");
  const myListRow = home.getHomeRows()[3];
  assert.ok(myListRow.querySelector(".vera-tv2-seeall"), "My List has a See All tile");

  // Verify all 6 approved moods and colours
  const moodRow = content.querySelector(".vera-tv2-moods-row");
  assert.ok(moodRow && moodRow.classList.contains("vera-tv2-added"));
  const pills = [...moodRow.querySelectorAll(".vera-tv2-mood")];
  assert.deepEqual(
    pills.map((p) => [p.dataset.moodId, p.textContent.trim(), p.style.getPropertyValue("--mood-color")]),
    [
      ["feel-good", "Feel-good", "#f2b33d"],
      ["mind-bending", "Mind-bending", "#9a7bff"],
      ["adrenaline", "Adrenaline", "#ff5a3c"],
      ["date-night", "Date night", "#ff5c93"],
      ["cozy", "Cozy", "#d99a5b"],
      ["scary", "Scary", "#6bc06b"],
    ],
  );

  // Click without browse module -> hash fallback
  pills[0].click();
  assert.equal(navigated.at(-1), "/discover?mood=feel-good");

  // Click with browse module exposing openMood -> calls browse.openMood
  let openedMood = null;
  VERA_TV2.register("browse", { openMood: (m) => { openedMood = m; } });
  pills[1].click();
  assert.equal(openedMood?.id, "mind-bending");
  assert.equal(openedMood?.color, "#9a7bff");

  // Click with browse module exposing openContext (Browse Step 5 API) -> calls browse.openContext
  let openedCtx = null;
  VERA_TV2.register("browse", { openContext: (ctx) => { openedCtx = ctx; } });
  pills[2].click();
  assert.equal(openedCtx?.kind, "mood");
  assert.equal(openedCtx?.id, "adrenaline");
  assert.equal(openedCtx?.color, "#ff5a3c");
  assert.equal(openedCtx?.filters?.genres?.Action, 1);
});

test("Customise Home active order is preserved on catalog rows", () => {
  const { content } = setupEnv({
    homeLayout: {
      active: () => true,
      data: () => ({ order: ["cinemeta/movie/top"], hidden: [], names: {} }),
    },
  });
  const popRow = [...content.children].find((r) => r.dataset.veraTv2Row === "popular-films");
  assert.equal(popRow.style.order, "", "does not overwrite catalog row order when Customise Home is active");
  const moodsRow = content.querySelector(".vera-tv2-moods-row");
  assert.equal(moodsRow.style.order, "-7", "Moods row still sits right after Continue Watching");
});

// ---------------------------------------------------------------------------
// 5. Billboard 9s auto-rotation & kicker hiding
// ---------------------------------------------------------------------------
test("Billboard hides kicker text, rotates every 9s when active, pauses in rows/modal", () => {
  const { doc, clock, heroMock, getHeroShows, pressKey, home } = setupEnv();
  const kicker = doc.querySelector(".dx-hero-kicker");
  assert.equal(kicker.getAttribute("aria-hidden"), "true");

  // Focus Play button on slide 0
  const play0 = doc.querySelector('.dx-hero-slide[data-i="0"] .dx-btn-primary');
  play0.focus();

  // Before 9s -> no rotation yet
  clock.advance(8999);
  assert.equal(getHeroShows(), 0);
  assert.equal(heroMock.index, 0);

  // At 9s -> rotates to slide 1 and preserves focus on Play button!
  clock.advance(1);
  assert.equal(getHeroShows(), 1);
  assert.equal(heroMock.index, 1);
  const play1 = doc.querySelector('.dx-hero-slide[data-i="1"] .dx-btn-primary');
  assert.equal(doc.activeElement, play1, "focus moves to Play button on new slide");

  // Going down into rows pauses rotation
  pressKey("ArrowDown");
  clock.advance(20_000);
  assert.equal(getHeroShows(), 1, "rotation paused while focus is in rows");

  // Going back up to billboard restarts 9s timer cleanly
  pressKey("ArrowUp");
  clock.advance(8999);
  assert.equal(getHeroShows(), 1);
  clock.advance(1);
  assert.equal(getHeroShows(), 2, "resumed 9s rotation after returning to billboard");

  // Clean up timer
  home.teardown();
});

// ---------------------------------------------------------------------------
// 6. Hold-OK menu actions, .vera-tv2-held persistence, and neighbour focus on remove
// ---------------------------------------------------------------------------
test("Hold-OK menu on regular poster vs Continue Watching, keeps .vera-tv2-held until close, focuses neighbour on remove", async () => {
  const { doc, home, VERA_TV2, dispatched, dismissed, listCalls, hiddenSet, navigated } = setupEnv();
  const rows = home.getHomeRows();
  const cwRow = rows[1];
  const popRow = rows[7];

  // --- Regular poster Hold-OK ---
  const popCards = [...popRow.querySelectorAll('[class*="meta-item-container"]')];
  const card0 = popCards[0];
  const modal1 = home.openHoldMenu(card0, () => {});
  assert.ok(modal1, "hold menu opened");
  assert.ok(card0.classList.contains("vera-tv2-held"), "held card keeps .vera-tv2-held");
  assert.ok(card0.classList.contains("vera-tv2-open"), "held poster stays wide");

  const posterActions = [...modal1.sheet.querySelectorAll("[data-hold-action]")].map((b) => b.dataset.holdAction);
  assert.deepEqual(posterActions, ["toggle-watched", "toggle-list", "like-vibe", "not-interested", "details"]);

  // Click Add to My List
  modal1.sheet.querySelector('[data-hold-action="toggle-list"]').click();
  await flushMicrotasks();
  assert.equal(listCalls.length, 1);
  assert.equal(listCalls[0].add, true);
  assert.equal(listCalls[0].item.id, "tt1");
  assert.ok(!card0.classList.contains("vera-tv2-held"), ".vera-tv2-held removed after close");

  // Re-open on same poster -> now shows "Remove from My List", test "Mark as watched"
  const modal2 = home.openHoldMenu(card0, () => {});
  assert.match(modal2.sheet.querySelector('[data-hold-action="toggle-list"]').textContent, /Remove from My List/);
  modal2.sheet.querySelector('[data-hold-action="toggle-watched"]').click();
  await flushMicrotasks();
  assert.ok(dispatched.some((a) => a.action === "Ctx" && a.args?.action === "LibraryItemMarkAsWatched" && a.args?.args?.id === "tt1" && a.args?.args?.is_watched === true));
  assert.equal(card0.dataset.veraTv2Watched, "1");

  // Re-open on card0 -> click "Not interested" -> hides title & moves focus to neighbour card1!
  const modal3 = home.openHoldMenu(card0, () => {});
  modal3.sheet.querySelector('[data-hold-action="not-interested"]').click();
  assert.ok(hiddenSet.has("movie:tt1"), "title hidden via restrict.toggleHidden");
  assert.ok(card0.hasAttribute("data-dx-off"));
  assert.equal(doc.activeElement, popCards[1].querySelector("a"), "focus moved to next neighbour");

  // Test Details action
  const modal4 = home.openHoldMenu(popCards[1], () => {});
  modal4.sheet.querySelector('[data-hold-action="details"]').click();
  assert.equal(navigated.at(-1), "/detail/movie/tt2");

  // --- Continue Watching Hold-OK ---
  const cwCards = [...cwRow.querySelectorAll('[class*="meta-item-container"]')];
  const cwModal = home.openHoldMenu(cwCards[1], () => {});
  const cwActions = [...cwModal.sheet.querySelectorAll("[data-hold-action]")].map((b) => b.dataset.holdAction);
  assert.deepEqual(cwActions, ["resume", "remove-cw", "toggle-watched", "toggle-list", "like-vibe", "not-interested", "details"]);

  // Remove middle CW card -> calls veraSearch.dismiss & moves focus to next neighbour cwCards[2]
  cwModal.sheet.querySelector('[data-hold-action="remove-cw"]').click();
  assert.equal(dismissed.length, 1);
  assert.equal(dismissed[0].id, "tt61");
  assert.equal(doc.activeElement, cwCards[2].querySelector("a"), "focus moved to next CW neighbour");

  // Remove last CW card -> moves focus to previous neighbour cwCards[0]
  const cwModalLast = home.openHoldMenu(cwCards[2], () => {});
  cwModalLast.sheet.querySelector('[data-hold-action="remove-cw"]').click();
  assert.equal(doc.activeElement, cwCards[0].querySelector("a"), "last item removed -> focus falls back to previous neighbour");

  assert.equal(VERA_TV2.hasModal(), false);
});

// ---------------------------------------------------------------------------
// 7. Back ladder: rows -> billboard Play -> header Home tab -> Leave Vera?
// ---------------------------------------------------------------------------
test("Back ladder: rows -> billboard Play -> header Home tab -> Leave Vera? confirm", () => {
  const { doc, home, VERA_TV2, pressKey, hnav } = setupEnv();
  const rows = home.getHomeRows();
  const playBtn = doc.querySelector(".dx-hero-slide.is-active .dx-btn-primary");
  const homeTab = doc.querySelector('nav[class*="vertical-nav-bar"] a[href="#/"]');

  // Start in row 3 (My List)
  const firstMyList = rows[3].querySelector('[class*="meta-item-container"] a');
  firstMyList.focus();
  assert.equal(doc.documentElement.classList.contains("vera-tv2-inrows"), true);

  // Back #1: rows -> billboard Play button & transparent header
  pressKey("Escape");
  assert.equal(doc.activeElement, playBtn);
  assert.equal(doc.documentElement.classList.contains("vera-tv2-inrows"), false);
  assert.equal(hnav.classList.contains("vera-tv2-nav-solid"), false);

  // Back #2: billboard -> header Home tab
  pressKey("Escape");
  assert.equal(doc.activeElement, homeTab);

  // Back #3: header -> "Leave Vera?" confirmation modal
  pressKey("Escape");
  assert.equal(VERA_TV2.hasModal(), true);
  const leaveModal = doc.querySelector(".vera-tv2-modal.vera-tv2-leave");
  assert.ok(leaveModal, "Leave Vera? modal opened");
  assert.match(leaveModal.textContent, /Leave Vera\?/);

  // Back #4: closes Leave Vera? modal and returns focus to Home tab
  pressKey("Escape");
  assert.equal(VERA_TV2.hasModal(), false);
  assert.equal(doc.activeElement, homeTab);
});

test("A billboard that comes in late leaves the selection where Down or Back put it", () => {
  const start = () => {
    const env = setupEnv({ autoEnsure: false });
    const hero = env.doc.querySelector(".dx-hero");
    hero.remove();
    const lateHero = () => {
      env.content.children[0].before(hero);
      env.VERA_TV2.ensure();
      env.clock.advance(500);
      return hero.querySelector(".dx-hero-slide.is-active .dx-btn-primary");
    };
    return { ...env, lateHero, homeTab: env.doc.querySelector('nav[class*="vertical-nav-bar"] a[href="#/"]') };
  };

  // nobody pressed anything: the billboard gets the selection
  let e = start();
  e.VERA_TV2.ensure();
  e.clock.advance(2500);
  assert.equal(e.home.getHomeRows()[0].contains(e.doc.activeElement), true, "the first title stands in");
  assert.ok(e.lateHero() === e.doc.activeElement, "Play");

  // Android's Back sends no key
  e = start();
  e.VERA_TV2.ensure();
  e.clock.advance(2500);
  assert.equal(e.VERA_TV2.handleBack(), true);
  assert.ok(e.doc.activeElement === e.homeTab);
  e.lateHero();
  assert.ok(e.doc.activeElement === e.homeTab);

  // Down from the header selects the first title itself
  e = start();
  e.homeTab.focus();
  e.VERA_TV2.ensure();
  e.clock.advance(2500);
  e.pressKey("ArrowDown");
  const title = e.doc.activeElement;
  assert.equal(e.home.getHomeRows()[0].contains(title), true);
  e.lateHero();
  assert.ok(e.doc.activeElement === title);
});

// ---------------------------------------------------------------------------
// 8. Teardown cleans up everything
// ---------------------------------------------------------------------------
test("Teardown removes all added nodes, classes, inline orders, timers, and listeners", () => {
  const { doc, content, hnav, VERA_TV2, settings, clock, pressKey, getHeroShows } = setupEnv();
  assert.ok(content.querySelector(".vera-tv2-moods-row"), "Moods row present before teardown");
  assert.ok(content.querySelector(".vera-tv2-seeall"), "See All tile present before teardown");
  assert.ok(content.querySelector(".vera-tv2-wide"), "Wide poster overlay present before teardown");
  assert.ok(clock.pendingCount() > 0, "9s billboard timer running");

  // Focus a row so inrows & solid nav are active
  const firstCard = content.querySelector('.dxe-mylist [class*="meta-item-container"] a');
  firstCard.focus();
  assert.equal(doc.documentElement.classList.contains("vera-tv2-inrows"), true);

  // Disable "New TV screens" and trigger VERA_TV2.ensure()
  settings.veraTvScreens = false;
  VERA_TV2.ensure();

  assert.equal(content.querySelectorAll(".vera-tv2-added").length, 0, "all .vera-tv2-added nodes removed");
  assert.equal(content.querySelector(".vera-tv2-moods-row"), null);
  assert.equal(content.querySelector(".vera-tv2-seeall"), null);
  assert.equal(content.querySelector(".vera-tv2-wide"), null);
  assert.equal(doc.documentElement.classList.contains("vera-tv2-inrows"), false);
  assert.equal(hnav.classList.contains("vera-tv2-nav-solid"), false);
  assert.equal(content.classList.contains("vera-tv2-home"), false);
  assert.equal(content.querySelectorAll("[data-vera-tv2-order]").length, 0, "all TV2 row orders cleared");
  assert.equal(content.querySelectorAll(".vera-tv2-track, .vera-tv2-open, .vera-tv2-held").length, 0);

  // Timers stopped
  const before = getHeroShows();
  clock.advance(20_000);
  assert.equal(getHeroShows(), before, "hero rotation timer stopped after teardown");

  // Keydown listener unbound (pressing Escape does not open Leave Vera)
  const homeTab = doc.querySelector('nav[class*="vertical-nav-bar"] a[href="#/"]');
  homeTab.focus();
  pressKey("Escape");
  assert.equal(VERA_TV2.hasModal(), false, "unbound keydown no longer opens TV2 modals");
});

// ---------------------------------------------------------------------------
// 8b. Codex Review A regressions
// ---------------------------------------------------------------------------
const plainJson = (x) => JSON.parse(JSON.stringify(x));
const toastText = (doc) => {
  const t = doc.querySelector(".vera-tv2-toast");
  return t ? t.textContent : "";
};

test("Back never runs Home's ladder behind Who's watching, a trailer or another window", () => {
  for (const cls of ["vera-tv2-who", "dxe-theatre", "dxe-modal", "modal-container-x1"]) {
    const { doc, home, VERA_TV2, pressKey } = setupEnv();
    const rows = home.getHomeRows();
    const first = rows[3].querySelector('[class*="meta-item-container"] a');
    first.focus();
    const overlay = doc.createElement("div");
    overlay.className = cls;
    doc.body.appendChild(overlay);

    assert.equal(home.onBack(), false, `${cls}: Home's onBack declines`);
    assert.equal(doc.activeElement, first, `${cls}: focus stays where it was`);
    VERA_TV2.handleBack();
    assert.equal(doc.activeElement, first, `${cls}: native Back doesn't move Home's focus`);
    pressKey("Escape");
    assert.equal(doc.activeElement, first, `${cls}: the Back key doesn't either`);
    assert.equal(doc.querySelector(".vera-tv2-leave"), null, `${cls}: no Leave Vera? behind it`);

    // From the header too: never "Leave Vera?" while the overlay is up
    const homeTab = doc.querySelector('nav[class*="vertical-nav-bar"] a[href="#/"]');
    homeTab.focus();
    assert.equal(home.onBack(), false);
    assert.equal(doc.querySelector(".vera-tv2-leave"), null);

    // Once it's gone, the ladder is Home's again
    overlay.remove();
    first.focus();
    assert.equal(home.onBack(), true);
    assert.notEqual(doc.activeElement, first);
  }
});

test("teardown takes Hold-OK, the Enter guard, tabindex and the hero's listener off Stremio's nodes", () => {
  const { doc, content, home, VERA_TV2, navigated, pressKey, releaseKey, clock } = setupEnv();
  const link = content.querySelector('.dxe-mylist [class*="meta-item-container"] a');
  const headerAll = content.querySelector('.dxe-mylist [class*="header-container"] [class*="see-all-container"]');
  const heroEl = doc.querySelector(".dx-hero");
  const heroClicks = () => (heroEl._listeners.get("click:0") || []).length;
  assert.equal(link.dataset.veraTv2Hold, "1", "Hold-OK bound");
  assert.equal(headerAll.getAttribute("tabindex"), "-1", "header See All taken out of the remote's way");
  assert.equal(heroEl.dataset.veraTv2HeroWired, "1");
  const heroBefore = heroClicks();

  // While on: Enter is TV2's (no native link click; a short press opens the title)
  link.focus();
  let ev = pressKey("Enter");
  assert.equal(ev.defaultPrevented, true);
  releaseKey("Enter");
  assert.equal(navigated.at(-1), "/detail/movie/tt50");
  const navCount = navigated.length;

  home.teardown();
  assert.equal(link.dataset.veraTv2Hold, undefined, "holdBind's unbind ran");
  assert.equal(link.dataset.veraTv2EnterGuard, undefined, "Enter guard removed");
  assert.equal(headerAll.getAttribute("tabindex"), null, "tabindex back as it was (none)");
  assert.equal(heroEl.dataset.veraTv2HeroWired, undefined);
  assert.equal(heroClicks(), heroBefore - 1, "the exact hero listener was removed");

  // After teardown: Stremio's own Enter, no TV2 callback, no Hold-OK menu
  link.focus();
  ev = pressKey("Enter");
  assert.equal(ev.defaultPrevented, false, "Enter no longer prevented");
  clock.advance(1000);
  releaseKey("Enter");
  assert.equal(navigated.length, navCount, "TV2's click callback no longer runs");
  assert.equal(VERA_TV2.hasModal(), false, "no Hold-OK menu either");

  // Wiring again works (no stale "already bound" marks left behind)
  home.ensure();
  assert.equal(link.dataset.veraTv2Hold, "1");
  assert.equal(heroClicks(), heroBefore);
});

test("My List from Hold OK: the menu's own profile, and nothing changes unless Stremio took it", async () => {
  let current = "v1";
  let answer = { ok: false };
  const calls = [];
  const env = setupEnv({
    extra: {
      viewers: { current: () => ({ id: current, name: "Alex" }) },
      veraSearch: {
        dismiss: async () => ({ ok: true }),
        list: (item, add, viewer) => { calls.push([item.id, add, viewer]); return typeof answer === "function" ? answer() : Promise.resolve(answer); },
      },
    },
  });
  const { doc, home, libraryIds } = env;
  const myListRow = home.getHomeRows()[3];
  const cards = [...myListRow.querySelectorAll('[class*="meta-item-container"]')];
  cards[0].querySelector("a").focus();

  // Refused ({ ok: false }), and asked for the profile the menu was opened for even after a switch
  const modal = home.openHoldMenu(cards[0], () => {});
  assert.match(modal.sheet.querySelector('[data-hold-action="toggle-list"]').textContent, /Remove from My List/);
  current = "v2";
  modal.sheet.querySelector('[data-hold-action="toggle-list"]').click();
  await flushMicrotasks();
  assert.deepEqual(plainJson(calls), [["tt50", false, "v1"]]);
  assert.equal(cards[0].hasAttribute("data-dx-off"), false, "card stays in My List");
  assert.ok(libraryIds.has("tt50"), "nothing marked as removed");
  assert.equal(toastText(doc), "My List couldn't be changed. Try again.");

  // Rejected
  current = "v1";
  answer = () => Promise.reject(new Error("offline"));
  home.openHoldMenu(cards[0], () => {}).sheet.querySelector('[data-hold-action="toggle-list"]').click();
  await flushMicrotasks();
  assert.equal(cards[0].hasAttribute("data-dx-off"), false);
  assert.ok(libraryIds.has("tt50"));
  assert.equal(toastText(doc), "My List couldn't be changed. Try again.");

  // Taken: only now the card leaves the row and focus moves on
  answer = { ok: true };
  home.openHoldMenu(cards[0], () => {}).sheet.querySelector('[data-hold-action="toggle-list"]').click();
  await flushMicrotasks();
  assert.equal(cards[0].hasAttribute("data-dx-off"), true);
  assert.equal(libraryIds.has("tt50"), false);
  assert.equal(toastText(doc), "Removed from My List");
  assert.equal(doc.activeElement, cards[1].querySelector("a"));
});

test("Mark as watched from Hold OK goes through veraSearch.watched and is never faked", async () => {
  let answer = { direct: false };
  const calls = [];
  const env = setupEnv({
    extra: {
      veraSearch: {
        dismiss: async () => ({ ok: true }),
        list: async () => ({ ok: true }),
        watched: async (item, value, viewer) => { calls.push([item, value, viewer]); return answer; },
      },
    },
  });
  const { doc, home, dispatched, watchedFlags } = env;
  const card = home.getHomeRows()[7].querySelector('[class*="meta-item-container"]');

  // { direct: false }: the title's page has to do it; nothing is marked here
  home.openHoldMenu(card, () => {}).sheet.querySelector('[data-hold-action="toggle-watched"]').click();
  await flushMicrotasks();
  assert.deepEqual(plainJson(calls), [[{ id: "tt1", type: "movie" }, true, "v1"]]);
  assert.equal(card.dataset.veraTv2Watched, undefined, "no watched mark faked");
  assert.equal(watchedFlags.has("tt1"), false);
  assert.equal(dispatched.length, 0, "no direct core dispatch around veraSearch");
  assert.equal(toastText(doc), "Open Film 1 to mark it watched");

  // Done
  answer = { direct: true };
  home.openHoldMenu(card, () => {}).sheet.querySelector('[data-hold-action="toggle-watched"]').click();
  await flushMicrotasks();
  assert.equal(card.dataset.veraTv2Watched, "1");
  assert.equal(watchedFlags.get("tt1"), true);
  assert.equal(toastText(doc), "Marked as watched");

  // Continue Watching: leaves the row only once it's really marked
  const cwCard = home.getHomeRows()[1].querySelector('[class*="meta-item-container"]');
  cwCard.querySelector("a").focus();
  answer = { direct: false };
  home.openHoldMenu(cwCard, () => {}).sheet.querySelector('[data-hold-action="toggle-watched"]').click();
  await flushMicrotasks();
  assert.equal(cwCard.hasAttribute("data-dx-off"), false);
  answer = { direct: true };
  home.openHoldMenu(cwCard, () => {}).sheet.querySelector('[data-hold-action="toggle-watched"]').click();
  await flushMicrotasks();
  assert.equal(cwCard.hasAttribute("data-dx-off"), true);
  assert.equal(toastText(doc), "Marked as watched");
});

test("Moods and See All hand off to Browse's open() with what it needs", () => {
  const { content, home, VERA_TV2 } = setupEnv();
  const opened = [];
  VERA_TV2.register("browse", {
    open: (spec) => { opened.push(spec); },
    openMood: () => assert.fail("open() first"),
    openContext: () => assert.fail("open() first"),
  });

  content.querySelector('.vera-tv2-mood[data-mood-id="feel-good"]').click();
  const mood = opened[0];
  assert.equal(mood.from, "Mood");
  assert.equal(mood.mood.id, "feel-good");
  assert.equal(mood.name, "Feel-good");
  assert.equal(mood.line, "Light, warm films and series");
  assert.equal(mood.color, "#f2b33d");
  assert.deepEqual(plainJson(mood.genres), { Comedy: 1, Horror: -1 });
  assert.equal(mood.rating, 6.5);
  assert.deepEqual(plainJson(mood.filters), { genres: { Comedy: 1, Horror: -1 }, rating: 6.5 });

  const popRow = home.getHomeRows()[7];
  popRow.querySelector(".vera-tv2-seeall").click();
  const row = opened[1];
  assert.equal(row.from, "Row");
  assert.equal(row.title, "Popular Films");
  assert.equal(row.href, "#/discover/cinemeta/movie/top");
  assert.equal(row.rowEl, popRow);
  assert.equal(opened.length, 2);
  assert.doesNotMatch(homeSrc, /openRow/, "no call to Browse's nonexistent openRow");
});

// ---------------------------------------------------------------------------
// 9. CSS scaling & scoping contract (1920x1080 ÷ 1.5 -> 1280x720)
// ---------------------------------------------------------------------------
test("home.css uses exact ÷1.5 scaled dimensions and scopes Home rules under html.vera-tv2", () => {
  assert.match(homeCss, /width:\s*173px\s*!important/, "closed poster width 173px");
  assert.match(homeCss, /height:\s*260px\s*!important/, "poster height 260px");
  assert.match(homeCss, /width:\s*462px\s*!important/, "expanded poster width 462px");
  assert.match(homeCss, /width:\s*317px\s*!important/, "CW card width 317px");
  assert.match(homeCss, /height:\s*179px\s*!important/, "CW card height 179px");
  assert.match(homeCss, /width:\s*265px\s*!important/, "Airing card width 265px");
  assert.match(homeCss, /height:\s*149px\s*!important/, "Airing card height 149px");
  assert.match(homeCss, /height:\s*49px;/, "Mood pill height 49px");
  assert.match(homeCss, /width:\s*120px\s*!important/, "See All width 120px");
  assert.match(homeCss, /height:\s*30px\s*!important/, "Billboard kicker preserves 30px vertical room");
  assert.match(homeCss, /visibility:\s*hidden\s*!important/, "Billboard kicker text hidden");
  assert.match(homeCss, /continue-watching-row[^\n]*see-all-container[\s\S]*?display:\s*none\s*!important/, "Continue Watching hides See All");
});

// ---------------------------------------------------------------------------
// 10. Custom AI Moods, Create Mood modal, Mood Hold-OK (Fav/Pin/Delete+Undo),
//     and Pinned Mood rows on Home
// ---------------------------------------------------------------------------
function makeMoodSearchMock(opts = {}) {
  const customMoods = [...(opts.custom || [])];
  const favorites = [...(opts.favorites || [])];
  const pinnedHome = [...(opts.pinnedHome || [])];
  const builtins = [
    { id: "feel-good", name: "Feel-good", line: "Comedy and family films", icon: "feelgood", light: "#e7bf67", type: "all", genres: { 35: 1, 10751: 1, 27: -1 }, rating: 0, kidsSafe: true },
    { id: "mind-bending", name: "Mind-bending", line: "Sci-fi and mystery films", icon: "mindbending", light: "#8bc4dc", type: "all", genres: { 878: 1, 9648: 1 }, rating: 0, kidsSafe: true },
    { id: "adrenaline", name: "Adrenaline", line: "Action and thrillers", icon: "adrenaline", light: "#efa080", type: "all", anyGenres: [28, 53], rating: 6.5, kidsSafe: true },
    { id: "date-night", name: "Date night", line: "Romance and comedy", icon: "datenight", light: "#e2a5bf", type: "all", genres: { 10749: 1, 35: 1 }, rating: 0, kidsSafe: false },
    { id: "together", name: "Together", line: "Family adventure", icon: "datenight", light: "#e2a5bf", type: "all", genres: { 10751: 1, 12: 1 }, rating: 0, kidsSafe: true, kidsOnly: true },
    { id: "cozy", name: "Cozy", line: "Animated family films", icon: "cozy", light: "#c6d28d", type: "all", genres: { 16: 1, 10751: 1 }, rating: 0, kidsSafe: true },
    { id: "scary", name: "Scary", line: "Horror films", icon: "scary", light: "#bbb6cf", type: "all", genres: { 27: 1 }, rating: 6.0, kidsSafe: false },
  ];
  const createdCalls = [];
  let resolveCreate = null;
  let resolveRows = null;

  const stateObj = (kids) => ({
    viewer: opts.viewerId || "v1",
    custom: kids ? customMoods.filter((m) => m.kidsSafe) : [...customMoods],
    favorites: [...favorites],
    pinnedHome: [...pinnedHome],
    pinnedConfig: Object.fromEntries(pinnedHome.map((id) => [id, { type: null, sort: "popular" }])),
    aiEnabled: true,
  });

  const api = {
    BUILTIN_MOODS: builtins,
    customMoods,
    favorites,
    pinnedHome,
    createdCalls,
    moodsState: () => stateObj(!!opts.isKids?.()),
    createCustomMood: async (prompt, name, type, kids) => {
      createdCalls.push({ prompt, name, type, kids });
      if (opts.deferredCreate) {
        return new Promise((r) => { resolveCreate = r; });
      }
      const mood = {
        id: `custom_${customMoods.length + 1}`,
        name: name || "Rainy Noir",
        line: prompt,
        type: type || "all",
        anyGenres: [9648, 80],
        keywords: [10714],
        languages: ["en"],
        decades: [1990],
        rating: 6.5,
        icon: "mystery",
        light: "#7a95f0",
        custom: true,
        kidsSafe: !kids ? false : true,
      };
      customMoods.unshift(mood);
      return { ok: true, mood, state: api.moodsState() };
    },
    resolveCreate: (val) => resolveCreate && resolveCreate(val),
    toggleMoodFavorite: (id) => {
      const idx = favorites.indexOf(id);
      let favorited = false;
      if (idx >= 0) favorites.splice(idx, 1);
      else { favorites.unshift(id); favorited = true; }
      return { ok: true, favorited, state: api.moodsState() };
    },
    toggleMoodPin: (id) => {
      const idx = pinnedHome.indexOf(id);
      if (idx >= 0) {
        pinnedHome.splice(idx, 1);
        return { ok: true, pinned: false, state: api.moodsState() };
      }
      if (pinnedHome.length >= 4) return { ok: false, reason: "limit", max: 4, state: api.moodsState() };
      pinnedHome.push(id);
      return { ok: true, pinned: true, state: api.moodsState() };
    },
    deleteCustomMood: (id) => {
      const customIndex = customMoods.findIndex((m) => m.id === id);
      if (customIndex < 0) return { ok: false, state: api.moodsState() };
      const [mood] = customMoods.splice(customIndex, 1);
      const favIndex = favorites.indexOf(id);
      if (favIndex >= 0) favorites.splice(favIndex, 1);
      const pinIndex = pinnedHome.indexOf(id);
      if (pinIndex >= 0) pinnedHome.splice(pinIndex, 1);
      return {
        ok: true,
        undo: { viewerId: opts.viewerId || "v1", mood, customIndex, favIndex, pinIndex },
        state: api.moodsState(),
      };
    },
    restoreCustomMood: (undo) => {
      if (!undo || !undo.mood) return { ok: false, state: api.moodsState() };
      if (!customMoods.some((m) => m.id === undo.mood.id)) {
        customMoods.splice(Math.max(0, Math.min(undo.customIndex || 0, customMoods.length)), 0, undo.mood);
      }
      if (undo.favIndex >= 0 && !favorites.includes(undo.mood.id)) favorites.splice(undo.favIndex, 0, undo.mood.id);
      if (undo.pinIndex >= 0 && !pinnedHome.includes(undo.mood.id)) pinnedHome.splice(undo.pinIndex, 0, undo.mood.id);
      return { ok: true, state: api.moodsState() };
    },
    moodRows: async () => {
      if (opts.deferredRows) {
        return new Promise((r) => { resolveRows = r; });
      }
      return {
        viewer: opts.viewerId || "v1",
        rows: pinnedHome.map((id) => {
          const m = customMoods.find((x) => x.id === id) || builtins.find((x) => x.id === id) || { id, name: id, line: `${id} picks`, light: "#7a95f0" };
          return {
            id: m.id,
            name: m.name,
            line: m.line || m.name,
            light: m.light || "#7a95f0",
            items: [
              { id: "tt901", type: "movie", name: `${m.name} Hit 1`, poster: "https://img/p1.jpg", year: "1994" },
              { id: "tt902", type: "series", name: `${m.name} Hit 2`, poster: "https://img/p2.jpg", year: "1998" },
            ],
          };
        }),
        partial: false,
      };
    },
    resolveRows: (val) => resolveRows && resolveRows(val),
    dismiss: async () => ({ ok: true }),
    list: async () => ({ ok: true }),
  };
  return api;
}

test("Home Custom AI Moods: dynamic ordering (favorites first, kids safe), + Create mood modal, Voice & Browse handoff", async () => {
  let kidsAgeVal = 0;
  const mockSearch = makeMoodSearchMock({
    isKids: () => kidsAgeVal > 0,
    custom: [
      { id: "c_adult", name: "Midnight Noir", line: "Gritty 90s noir", type: "movie", anyGenres: [9648, 80], keywords: [10714], languages: ["en"], decades: [1990], rating: 7.0, icon: "mystery", light: "#7a95f0", custom: true, kidsSafe: false },
      { id: "c_kids", name: "Robot Pals", line: "Cozy animated robots", type: "all", anyGenres: [16, 10751], keywords: [10683], languages: [], decades: [2010], rating: 0, icon: "animation", light: "#66d2c3", custom: true, kidsSafe: true },
    ],
    favorites: ["cozy"],
    deferredCreate: true,
  });

  const openedBrowse = [];
  const env = setupEnv({
    settings: { tmdbKey: "" },
    extra: {
      veraSearch: mockSearch, veraMood: { BUILTIN_MOODS: mockSearch.BUILTIN_MOODS },
      restrict: { kidsAge: () => kidsAgeVal, isHidden: () => false, toggleHidden: () => false },
    },
  });
  const { doc, content, VERA_TV2, settings, sandbox } = env;
  sandbox.window.StremioEnhancedAPI = {
    veraVoiceSearch: async () => ({ text: "90s rainy noir" }),
  };
  VERA_TV2.register("browse", { open: (spec) => openedBrowse.push(spec) });

  // Re-ensure with rich veraSearch
  VERA_TV2.get("home").ensure();

  // 1. Favorites sorted first ("cozy"), then custom moods with .is-custom & sparkle, then built-ins, ending with + Create mood
  const pills = [...content.querySelectorAll(".vera-tv2-mood[data-mood-id]")];
  assert.equal(pills[0].dataset.moodId, "cozy", "favorited mood sorted first");
  assert.ok(pills[0].classList.contains("is-fav"));
  assert.ok(pills[0].querySelector(".vera-tv2-mood-fav"));
  const customPill = content.querySelector('.vera-tv2-mood[data-mood-id="c_adult"]');
  assert.ok(customPill && customPill.classList.contains("is-custom"));
  assert.ok(customPill.querySelector(".vera-tv2-mood-spark"));
  const createBtn = content.querySelector('[data-act="create-mood"]');
  assert.ok(createBtn, "+ Create mood pill appended");
  assert.match(createBtn.textContent, /Create mood/i);

  // 2. Kids profile filters out non-kidsSafe custom & built-in moods
  kidsAgeVal = 8;
  VERA_TV2.get("home").ensure();
  const kidsIds = [...content.querySelectorAll(".vera-tv2-mood[data-mood-id]")].map((p) => p.dataset.moodId);
  assert.equal(kidsIds.includes("c_adult"), false, "non-kidsSafe custom mood filtered out");
  assert.equal(kidsIds.includes("date-night"), false, "non-kidsSafe built-in mood filtered out");
  assert.equal(kidsIds.includes("scary"), false);
  assert.equal(kidsIds.includes("c_kids"), true);
  assert.equal(kidsIds.includes("together"), true);
  kidsAgeVal = 0;
  VERA_TV2.get("home").ensure();

  // 3. Clicking + Create mood without TMDB key shows friendly toast and opens no modal
  content.querySelector('[data-act="create-mood"]').click();
  assert.equal(VERA_TV2.hasModal(), false);
  assert.equal(toastText(doc), "Add a TMDB key in Vera settings to create custom moods");

  // 4. With TMDB key: opens Create Mood modal with 7-col 2D keyboard, physical typing, Voice, type selector & Create
  settings.tmdbKey = "tmdb_ok";
  content.querySelector('[data-act="create-mood"]').click();
  assert.equal(VERA_TV2.hasModal(), true);
  const modal = doc.querySelector(".vera-tv2-modal.vera-tv2-cm");
  assert.ok(modal, "Create Mood modal opened");

  // 2D keyboard ArrowDown from cm-k-a -> cm-k-h
  modal.querySelector('[data-k="cm-k-a"]').focus();
  env.dispatchEvent(doc.activeElement, { type: "keydown", key: "ArrowDown" });
  assert.equal(doc.activeElement.dataset.k, "cm-k-h");

  // Voice button fills prompt
  modal.querySelector('[data-k="cm-voice"]').click();
  await flushMicrotasks();
  assert.equal(modal.querySelector(".vera-tv2-entry").textContent, "90s rainy noir");

  // Select Films type & click Create -> shows "Creating mood…" busy state
  modal.querySelector('[data-k="cm-t-movie"]').click();
  modal.querySelector('[data-k="cm-create"]').click();
  assert.equal(modal.querySelector(".vera-tv2-cm-status").textContent, "Creating mood…");
  assert.equal(modal.querySelector('[data-k="cm-create"]').textContent, "Creating mood…");
  assert.deepEqual(plainJson(mockSearch.createdCalls[0]), { prompt: "90s rainy noir", name: "", type: "movie", kids: false });

  // Resolve createCustomMood -> refreshes Moods row, closes modal, toasts, and opens in Browse
  const newMood = {
    id: "custom_new",
    name: "Rainy Noir",
    line: "90s rainy noir",
    type: "movie",
    anyGenres: [9648, 80],
    keywords: [10714],
    languages: ["en"],
    decades: [1990],
    rating: 6.5,
    icon: "mystery",
    light: "#7a95f0",
    custom: true,
    kidsSafe: false,
  };
  mockSearch.customMoods.unshift(newMood);
  mockSearch.resolveCreate({ ok: true, mood: newMood });
  await flushMicrotasks();

  assert.equal(VERA_TV2.hasModal(), false);
  assert.equal(toastText(doc), "Created Rainy Noir");
  assert.ok(content.querySelector('.vera-tv2-mood[data-mood-id="custom_new"]'), "new custom mood rendered on Home");
  assert.equal(openedBrowse.length, 1);
  assert.equal(openedBrowse[0].id, "custom_new");
  assert.equal(openedBrowse[0].type, "movie");
  assert.deepEqual(plainJson(openedBrowse[0].anyGenres), [9648, 80]);
  assert.deepEqual(plainJson(openedBrowse[0].keywords), [10714]);
  assert.deepEqual(plainJson(openedBrowse[0].decades), [1990]);
});

test("Mood editor: Search by description is offered only when its setting is on, never to kids, and takes effect at once", () => {
  const open = (search, { kids = 0 } = {}) => {
    const env = setupEnv({
      settings: { tmdbKey: "tmdb_ok" },
      extra: {
        veraSearch: search, veraMood: { BUILTIN_MOODS: search.BUILTIN_MOODS },
        restrict: { kidsAge: () => kids, isHidden: () => false, toggleHidden: () => false },
      },
    });
    env.VERA_TV2.get("home").ensure();
    env.content.querySelector('[data-act="create-mood"]').click();
    return { env, modal: env.doc.querySelector(".vera-tv2-modal.vera-tv2-cm") };
  };
  const withSearch = (available, on) => {
    const search = makeMoodSearchMock();
    const state = search.moodsState;
    const said = [];
    search.moodsState = () => ({ ...state(), descriptionSearch: { available, on } });
    search.setMoodSearchConsent = (yes) => { said.push(yes); on = yes; return search.moodsState(); };
    return { search, said };
  };

  assert.equal(open(makeMoodSearchMock()).modal.querySelector('[data-k="cm-desc"]'), null, "no such setting");
  assert.equal(open(withSearch(false, false).search).modal.querySelector('[data-k="cm-desc"]'), null, "the setting is off");
  const kid = open(withSearch(true, false).search, { kids: 8 });
  assert.equal(kid.env.doc.querySelector('[data-k="cm-desc"]'), null, "a kids profile");

  const { search, said } = withSearch(true, false);
  const { env, modal } = open(search);
  const button = modal.querySelector('[data-k="cm-desc"]');
  assert.equal(button.getAttribute("role"), "switch");
  assert.equal(button.getAttribute("aria-checked"), "false", "off until this profile says yes");
  assert.match(button.textContent, /Sends your Moods' descriptions to Vera's server and Cloudflare/);

  // Reached with the remote, between the type buttons and the keyboard.
  modal.querySelector('[data-k="cm-t-movie"]').focus();
  env.dispatchEvent(env.doc.activeElement, { type: "keydown", key: "ArrowDown" });
  assert.equal(env.doc.activeElement.dataset.k, "cm-desc");
  env.dispatchEvent(env.doc.activeElement, { type: "keydown", key: "ArrowDown" });
  assert.match(env.doc.activeElement.dataset.k, /^cm-k-/);

  button.click();
  assert.deepEqual(said, [true]);
  assert.equal(button.getAttribute("aria-checked"), "true");
  assert.equal(button.querySelector("b").textContent, "On");
  button.click();
  assert.deepEqual(said, [true, false]);
  assert.equal(button.getAttribute("aria-checked"), "false");
  assert.equal(search.createdCalls.length, 0, "it isn't Create");
});

test("TV2 Create Mood: Adult (18+) switch is adult-only, toggles setAdultContent, and passes includeAdult on create", async () => {
  const open = (search, { kids = 0 } = {}) => {
    const env = setupEnv({
      settings: { tmdbKey: "tmdb_ok" },
      extra: {
        veraSearch: search,
        veraMood: { BUILTIN_MOODS: search.BUILTIN_MOODS },
        restrict: { kidsAge: () => kids, isHidden: () => false, toggleHidden: () => false },
      },
    });
    env.VERA_TV2.get("home").ensure();
    env.content.querySelector('[data-act="create-mood"]').click();
    return { env, modal: env.doc.querySelector(".vera-tv2-modal.vera-tv2-cm") };
  };
  const withAdult = (available, on) => {
    const search = makeMoodSearchMock();
    const state = search.moodsState;
    const origCreate = search.createCustomMood;
    const calls = [];
    const createdOpts = [];
    search.moodsState = () => ({ ...state(), adultContent: { available, on } });
    search.setAdultContent = (yes) => { calls.push(yes); on = yes; return search.moodsState(); };
    search.createCustomMood = (prompt, name, type, kids, opts) => {
      createdOpts.push(opts);
      return origCreate(prompt, name, type, kids, opts);
    };
    return { search, calls, createdOpts };
  };

  assert.equal(open(withAdult(true, false).search, { kids: 8 }).env.doc.querySelector('[data-k="cm-adult"]'), null, "kids profile hides cm-adult");
  assert.equal(open(withAdult(true, false).search, { kids: 8 }).env.doc.querySelector('[data-k="cm-adult-only"]'), null, "kids profile hides cm-adult-only");

  // 1. Turning profile-wide Adult (18+) ON keeps a normal Mood's includeAdult unset (M1)
  const { search, calls, createdOpts } = withAdult(true, false);
  const { modal } = open(search);
  const btn = modal.querySelector('[data-k="cm-adult"]');
  const onlyBtn = modal.querySelector('[data-k="cm-adult-only"]');
  assert.ok(btn && onlyBtn);
  assert.equal(btn.getAttribute("role"), "switch");
  assert.equal(btn.getAttribute("aria-checked"), "false");
  assert.equal(onlyBtn.getAttribute("aria-checked"), "false");

  btn.click();
  assert.deepEqual(calls, [true]);
  assert.equal(btn.getAttribute("aria-checked"), "true");
  assert.equal(btn.querySelector("b").textContent, "On");
  assert.equal(onlyBtn.getAttribute("aria-checked"), "false", "profile opt-in does not force Adult-only on normal moods");

  modal.querySelector('[data-k="cm-k-a"]').click();
  modal.querySelector('[data-k="cm-k-n"]').click();
  modal.querySelector('[data-k="cm-k-i"]').click();
  modal.querySelector('[data-k="cm-create"]').click();
  await flushMicrotasks();
  assert.equal(search.createdCalls.length, 1);
  assert.equal(createdOpts[0] && createdOpts[0].includeAdult, undefined, "normal mood created with profile opt-in on must not be adult-only");

  // 2. Explicitly toggling Adult (18+) only sets includeAdult: true on the created mood
  const second = withAdult(true, true);
  const { modal: modal2 } = open(second.search);
  const onlyBtn2 = modal2.querySelector('[data-k="cm-adult-only"]');
  onlyBtn2.click();
  assert.equal(onlyBtn2.getAttribute("aria-checked"), "true");
  modal2.querySelector('[data-k="cm-k-a"]').click();
  modal2.querySelector('[data-k="cm-k-n"]').click();
  modal2.querySelector('[data-k="cm-create"]').click();
  await flushMicrotasks();
  assert.equal(second.createdOpts[0] && second.createdOpts[0].includeAdult, true, "explicit Adult-only switch sets includeAdult: true");
});

test("Home Mood Hold-OK: Favorite, Pin to Home (4-pin limit), and Delete custom mood with Undo", async () => {
  const mockSearch = makeMoodSearchMock({
    custom: [
      { id: "c_1", name: "Neon Sci-Fi", line: "Cyberpunk thrillers", type: "all", anyGenres: [878, 53], rating: 6.5, icon: "scifi", light: "#8bc4dc", custom: true, kidsSafe: true },
    ],
    favorites: [],
    pinnedHome: ["feel-good", "mind-bending", "adrenaline", "cozy"],
  });

  const env = setupEnv({
    settings: { tmdbKey: "tmdb_ok" },
    extra: { veraSearch: mockSearch, veraMood: { BUILTIN_MOODS: mockSearch.BUILTIN_MOODS } },
  });
  const { doc, content, VERA_TV2 } = env;
  await flushMicrotasks();

  // Built-in mood Hold-OK has Favorite & Pin, NOT Delete
  const feelGoodPill = content.querySelector('.vera-tv2-mood[data-mood-id="feel-good"]');
  env.dispatchEvent(feelGoodPill, { type: "contextmenu" });
  let sheet = doc.querySelector(".vera-tv2-hold .vera-tv2-sheet");
  assert.ok(sheet);
  assert.deepEqual([...sheet.querySelectorAll("[data-mood-act]")].map((b) => b.dataset.moodAct), ["favorite", "pin"]);
  VERA_TV2.closeTopModal();

  // Custom mood Hold-OK: Favorite
  const customPill = content.querySelector('.vera-tv2-mood[data-mood-id="c_1"]');
  env.dispatchEvent(customPill, { type: "contextmenu" });
  sheet = doc.querySelector(".vera-tv2-hold .vera-tv2-sheet");
  assert.deepEqual([...sheet.querySelectorAll("[data-mood-act]")].map((b) => b.dataset.moodAct), ["favorite", "pin", "delete"]);
  sheet.querySelector('[data-mood-act="favorite"]').click();
  assert.equal(toastText(doc), "Added to favorites");
  assert.equal(content.querySelectorAll(".vera-tv2-mood[data-mood-id]")[0].dataset.moodId, "c_1");

  // Pin at 4-pin limit shows friendly toast
  env.dispatchEvent(content.querySelector('.vera-tv2-mood[data-mood-id="c_1"]'), { type: "contextmenu" });
  doc.querySelector('.vera-tv2-hold [data-mood-act="pin"]').click();
  assert.equal(toastText(doc), "You can pin up to 4 moods on Home");

  // Delete custom mood -> removes pill & offers Undo via restoreCustomMood
  env.dispatchEvent(content.querySelector('.vera-tv2-mood[data-mood-id="c_1"]'), { type: "contextmenu" });
  doc.querySelector('.vera-tv2-hold [data-mood-act="delete"]').click();
  assert.equal(content.querySelector('.vera-tv2-mood[data-mood-id="c_1"]'), null, "custom mood removed");
  assert.equal(toastText(doc), "Deleted Neon Sci-Fi");
  const undoModal = doc.querySelector(".vera-tv2-modal.vera-tv2-undo");
  assert.ok(undoModal, "Undo prompt opened");

  undoModal.querySelector('[data-act="undo"]').click();
  assert.equal(VERA_TV2.hasModal(), false);
  assert.equal(toastText(doc), "Restored Neon Sci-Fi");
  assert.ok(content.querySelector('.vera-tv2-mood[data-mood-id="c_1"]'), "custom mood restored");
  env.home.teardown();
});

test("Home Pinned Mood rows are filled again when 18+ is switched", async () => {
  let on = true;
  let asked = 0;
  const mockSearch = makeMoodSearchMock({
    custom: [{ id: "c_pin", name: "Cozy Robots", line: "Warm sci-fi", type: "movie", custom: true }],
    pinnedHome: ["c_pin"],
  });
  mockSearch.moodRows = async () => {
    asked += 1;
    const items = [{ id: "tt901", type: "movie", name: "Plain", poster: "p" }, ...(on ? [{ id: "tt902", type: "movie", name: "Marked", poster: "p" }] : [])];
    return { viewer: "v1", rows: [{ id: "c_pin", name: "Cozy Robots", line: "", light: "#66d2c3", items }] };
  };
  const env = setupEnv({
    settings: { tmdbKey: "tmdb_ok" },
    extra: { veraSearch: mockSearch, veraMood: { BUILTIN_MOODS: mockSearch.BUILTIN_MOODS }, veraAdultOptIn: () => on },
  });
  const row = () => env.content.querySelector('.vera-tv2-pinned-mood[data-vera-tv2-mood-pin="c_pin"]');
  await flushMicrotasks();
  assert.equal(row().querySelectorAll(".vera-tv2-poster").length, 2);
  const before = asked;
  env.home.ensure();
  await flushMicrotasks();
  assert.equal(asked, before, "nothing changed: nothing asked");
  on = false;
  env.home.ensure();
  await flushMicrotasks();
  assert.equal(asked, before + 1);
  assert.equal(row().querySelectorAll(".vera-tv2-poster").length, 1);
  env.home.teardown();
});

test("Home Pinned Mood rows: injection, canonical order, See All -> Browse, poster Hold-OK, stale guard & teardown", async () => {
  const mockSearch = makeMoodSearchMock({
    custom: [
      { id: "c_pin", name: "Cozy Robots", line: "Warm sci-fi", type: "movie", anyGenres: [16, 878], rating: 6.5, icon: "animation", light: "#66d2c3", custom: true, kidsSafe: true },
    ],
    pinnedHome: ["c_pin"],
    deferredRows: true,
  });

  const openedBrowse = [];
  const env = setupEnv({
    settings: { tmdbKey: "tmdb_ok" },
    extra: { veraSearch: mockSearch, veraMood: { BUILTIN_MOODS: mockSearch.BUILTIN_MOODS } },
  });
  const { doc, content, home, VERA_TV2 } = env;
  VERA_TV2.register("browse", { open: (spec) => openedBrowse.push(spec) });

  // Resolve moodRows asynchronously
  mockSearch.resolveRows({
    viewer: "v1",
    rows: [
      {
        id: "c_pin",
        name: "Cozy Robots",
        line: "Warm sci-fi",
        light: "#66d2c3",
        items: [
          { id: "tt901", type: "movie", name: "Wall-E", poster: "https://img/walle.jpg", year: "2008" },
          { id: "tt902", type: "movie", name: "The Wild Robot", poster: "https://img/wild.jpg", year: "2024" },
        ],
      },
    ],
  });
  await flushMicrotasks();

  const pinnedRow = content.querySelector('.vera-tv2-pinned-mood[data-vera-tv2-mood-pin="c_pin"]');
  assert.ok(pinnedRow && pinnedRow.classList.contains("vera-tv2-added"), "pinned mood row injected with .vera-tv2-added");
  assert.ok(pinnedRow.querySelector(".vera-tv2-poster .vera-tv2-wide"), "posters enhanced for 462px expansion");
  assert.ok(pinnedRow.querySelector(".vera-tv2-seeall"), "See All tile added");

  // Canonical order puts pinned mood right after Moods (index 3, right after air, cw, moods)
  const orderedIds = home.getHomeRows().map((r) => r.dataset.veraTv2Row);
  assert.equal(orderedIds[2], "moods");
  assert.equal(orderedIds[3], "mood-c_pin");

  // See All opens the pinned mood in Browse
  pinnedRow.querySelector(".vera-tv2-seeall").click();
  assert.equal(openedBrowse.length, 1);
  assert.equal(openedBrowse[0].id, "c_pin");
  assert.equal(openedBrowse[0].type, "movie");
  assert.deepEqual(plainJson(openedBrowse[0].anyGenres), [16, 878]);

  // Hold-OK on pinned mood poster works
  const posterTarget = pinnedRow.querySelector(".vera-tv2-poster a");
  env.dispatchEvent(posterTarget, { type: "contextmenu" });
  assert.ok(doc.querySelector(".vera-tv2-hold"), "Hold-OK menu opens on pinned mood poster");
  VERA_TV2.closeTopModal();

  // Teardown removes pinned mood rows and unbinds mood pill Hold-OK
  const moodPill = content.querySelector('.vera-tv2-mood[data-mood-id="c_pin"]');
  home.teardown();
  assert.equal(content.querySelector(".vera-tv2-pinned-mood"), null, "pinned mood row removed by teardown");
  assert.equal(content.querySelector(".vera-tv2-moods-row"), null);
  assert.equal(moodPill.dataset.veraTv2Hold, undefined, "mood pill Hold-OK unbound on teardown");
});

test("Home Pinned Mood rows: viewer switch clears same-ID pinned row, partial/error retries, refused delete does not toast Deleted", async () => {
  let viewer = { id: "v1", name: "Alex" };
  let rowsCall = 0;
  const mockSearch = makeMoodSearchMock({
    custom: [
      { id: "c_gone", name: "Ghost Mood", line: "Gone", type: "movie", genres: [18], rating: 6, icon: "drama", light: "#aaa", custom: true, kidsSafe: true },
    ],
    pinnedHome: ["feelgood"],
  });
  mockSearch.moodsState = () => ({
    viewer: viewer.id,
    favorites: [],
    pinnedHome: ["feelgood"],
    pinnedConfig: {},
    custom: [{ id: "c_gone", name: "Ghost Mood", line: "Gone", type: "movie", genres: [18], rating: 6, icon: "drama", light: "#aaa", custom: true, kidsSafe: true }],
    aiEnabled: false,
  });
  mockSearch.deleteCustomMood = () => ({ ok: false });
  mockSearch.moodRows = async () => {
    rowsCall++;
    if (rowsCall === 1) return { viewer: viewer.id, rows: [], partial: true };
    return {
      viewer: viewer.id,
      partial: false,
      rows: [{ id: "feelgood", name: "Feel-good", line: "Warm", light: "#ff0", items: [{ id: "tt1", type: "movie", name: "Paddington" }] }],
    };
  };

  const env = setupEnv({
    settings: { tmdbKey: "tmdb_ok" },
    extra: {
      veraSearch: mockSearch, veraMood: { BUILTIN_MOODS: mockSearch.BUILTIN_MOODS },
      viewers: { current: () => viewer },
    },
  });
  const { doc, content, clock, home, VERA_TV2 } = env;
  await flushMicrotasks();
  assert.equal(rowsCall, 1);

  // Partial response schedules a retry instead of permanently locking empty pinned rows
  clock.advance(2600);
  await flushMicrotasks();
  assert.equal(rowsCall, 2);
  assert.ok(content.querySelector('.vera-tv2-pinned-mood[data-vera-tv2-mood-pin="feelgood"]'), "retry populates pinned row");

  // Switching viewer clears stale pinned row immediately even though v2 also pins "feelgood"
  viewer = { id: "v2", name: "Kid" };
  mockSearch.moodRows = () => new Promise(() => {}); // pending
  home.ensure();
  assert.equal(content.querySelector('.vera-tv2-pinned-mood[data-vera-tv2-mood-pin="feelgood"]'), null, "stale v1 row removed immediately on viewer switch");

  // Refused delete does NOT report "Deleted"
  const ghostPill = content.querySelector('.vera-tv2-mood[data-mood-id="c_gone"]');
  home.openMoodHoldMenu(ghostPill, { id: "c_gone", name: "Ghost Mood", custom: true }, () => {});
  doc.querySelector('[data-mood-act="delete"]').click();
  assert.equal(doc.querySelector(".vera-tv2-toast").textContent, "Couldn't delete Ghost Mood");
  VERA_TV2.closeAllModals();
  home.teardown();
});

test("CW instant-play: resumeCard normalizes movie href, opens Finding overlay immediately, and Back cancels quickPlay + handoff", () => {
  let veraCancelled = 0;
  let handoffCancelled = 0;
  let backCalls = 0;
  const qp = {
    on: true,
    intent: null,
    veraIdx: () => 5,
    veraCancel: () => { veraCancelled++; },
  };
  const env = setupEnv({
    extra: {
      quickPlay: qp,
      history: { back: () => { backCalls++; } },
    },
  });
  const { doc, home, sandbox, navigated, VERA_TV2 } = env;
  sandbox.window.__dxbiTv = { cancelHandoff: () => { handoffCancelled++; } };
  sandbox.location.hash = "#/";

  // CW movie card without play-icon-layer: href #/detail/movie/tt61 -> normalized /detail/movie/tt61/tt61
  const cwRow = home.getHomeRows()[1];
  const cwCards = [...cwRow.querySelectorAll('[class*="meta-item-container"]')];
  const movieCard = cwCards[1]; // tt61
  assert.ok(movieCard);
  const link = movieCard.querySelector("a");
  link.setAttribute("href", "#/detail/movie/tt61");
  link.focus();

  const holdMenu = home.openHoldMenu(movieCard, () => {});
  holdMenu.sheet.querySelector('[data-hold-action="resume"]').click();

  assert.equal(qp.intent.hash, "#/detail/movie/tt61/tt61", "movie href normalized with videoId segment so quickPlay.videoOf matches");
  assert.equal(navigated.at(-1), "/detail/movie/tt61/tt61");
  assert.equal(VERA_TV2.isFinding(), true, "Finding overlay opened on the frame OK was pressed");
  const overlay = doc.querySelector(".vera-tv2-finding");
  assert.ok(overlay);
  assert.match(overlay.querySelector(".vf-brand").innerHTML, /Blade Runner 2049/);
  assert.match(overlay.textContent, /Finding streams…/);

  // Simulate having navigated away from Home, then pressing Back on Finding overlay
  sandbox.location.hash = "#/detail/movie/tt61/tt61";
  assert.equal(VERA_TV2.handleBack(), true);
  assert.equal(VERA_TV2.isFinding(), false);
  assert.equal(veraCancelled, 1);
  assert.equal(handoffCancelled, 1);
  assert.equal(backCalls, 1, "Back returns from navigated detail route to Home");
  home.teardown();
});

test("Customise Home parity in home.js: clears canonical style.order on customOrder, invokes homeLayout.apply/filterRows, and classifies renamed rows via dataset.dxName", () => {
  let layoutActive = false;
  let applyCalls = 0;
  let filterCalls = 0;
  let orderVal = [];
  const homeLayout = {
    active: () => layoutActive,
    data: () => ({ order: orderVal, hidden: [], names: {} }),
    apply: () => { applyCalls++; },
  };
  const env = setupEnv({
    homeLayout,
    extra: {
      filterRows: () => { filterCalls++; },
    },
  });
  const { content, home } = env;

  // Initially canonical order sets style.order + dataset.veraTv2Order and classifies Popular Films
  const popRow = [...content.children].find((r) => /Popular Films/.test(r.textContent));
  assert.ok(popRow);
  assert.equal(popRow.dataset.veraTv2Row, "popular-films");
  assert.equal(popRow.style.order, "80");
  assert.equal(popRow.dataset.veraTv2Order, "80");

  // Even when a row is renamed in DOM, dataset.dxName keeps canonicalRowSlot classification
  const titleEl = popRow.querySelector('[class*="title-container"] > [class*="title-"]');
  titleEl.dataset.dxName = "Popular Films";
  titleEl.textContent = "Weekend Picks";
  delete popRow.dataset.veraTv2Row;
  home.ensure();
  assert.equal(popRow.dataset.veraTv2Row, "popular-films", "prefers dataset.dxName over renamed textContent");

  // Another row is named after its title, not its place, and a second row with the same name gets its own
  const rowLike = (name) => {
    const row = popRow.cloneNode(true);
    delete row.dataset.veraTv2Row;
    const title = row.querySelector('[class*="title-container"] > [class*="title-"]');
    title.dataset.dxName = name;
    content.appendChild(row);
    return row;
  };
  const [first, second] = [rowLike("Top Picks"), rowLike("Top Picks")];
  home.ensure();
  assert.equal(first.dataset.veraTv2Row, "cat-top-picks");
  assert.equal(second.dataset.veraTv2Row, "cat-top-picks-2");
  first.remove();
  second.remove();

  // Enabling custom home order clears canonical style.order and veraTv2Order, and invokes apply + filterRows
  layoutActive = true;
  orderVal = ["cinemeta/movie/top"];
  home.ensure();
  assert.equal(popRow.style.order, "", "clears canonical style.order when customOrder takes over");
  assert.equal(popRow.dataset.veraTv2Order, undefined, "deletes veraTv2Order when customOrder takes over");
  assert.ok(applyCalls >= 1, "ensure() invokes homeLayout.apply()");
  assert.ok(filterCalls >= 1, "ensure() invokes filterRows()");
  home.teardown();
});

// ---------------------------------------------------------------------------
// 11. Live-DOM For You & New for you rows (.dxe-mylist + .dxe-foryou + data-vera-for-you)
// ---------------------------------------------------------------------------
test("Live-DOM For You row (.dxe-mylist + .dxe-foryou + data-vera-for-you='list') is never misclassified as My List or Series for you", async () => {
  let layoutActive = false;
  let orderVal = [];
  let forYouList;
  let forYouFresh;
  let myListRow;
  const env = setupEnv({
    inList: ["tt50", "tt51", "tt101"],
    homeLayout: {
      active: () => layoutActive,
      data: () => ({ order: orderVal, hidden: [], names: {} }),
    },
    rows: ({ makePosterRow, makeCwRow, makeAiringRow }) => {
      myListRow = makePosterRow("My List", [
        { id: "tt50", type: "movie", title: "Arrival" },
        { id: "tt51", type: "series", title: "Shogun" },
      ], "dxe-mylist", "#/library");
      forYouList = makePosterRow("Because you watched The Morning Show", [
        { id: "tt101", type: "series", title: "Succession" },
        { id: "tt102", type: "series", title: "The Newsroom" },
      ], "dxe-mylist dxe-foryou", "");
      forYouList.dataset.veraForYou = "list";
      forYouFresh = makePosterRow("New for you", [
        { id: "tt201", type: "movie", title: "Fresh Film" },
        { id: "tt202", type: "series", title: "Fresh Series" },
      ], "dxe-mylist dxe-foryou", "");
      forYouFresh.dataset.veraForYou = "fresh";
      return [
        makePosterRow("Popular Films", [{ id: "tt1", title: "Film 1" }]),
        forYouFresh,
        forYouList,
        myListRow,
        makeCwRow([{ id: "tt60", type: "series", title: "The Bear" }]),
        makeAiringRow([{ id: "tt70", title: "Frieren" }]),
      ];
    },
  });
  const { content, home, VERA_TV2, navigated, listCalls, libraryIds } = env;

  // Canonical slots: For You ("list") -> 50 / "for-you", New for you ("fresh") -> 65 / "new-for-you", My List -> 40 / "mylist"
  assert.equal(myListRow.dataset.veraTv2Row, "mylist");
  assert.equal(myListRow.style.order, "40");
  assert.equal(forYouList.dataset.veraTv2Row, "for-you", "does not misclassify as mylist or series-for-you");
  assert.equal(forYouList.style.order, "50");
  assert.equal(forYouFresh.dataset.veraTv2Row, "new-for-you");
  assert.equal(forYouFresh.style.order, "65");
  assert.deepEqual(
    Array.from(home.getHomeRows(), (r) => r.dataset.veraTv2Row),
    ["air", "cw", "moods", "mylist", "for-you", "new-for-you", "popular-films"],
  );

  // Hold-OK "Remove from My List" on For You row updates library but does NOT hide the card from the For You row
  const fyCard0 = forYouList.querySelector('[class*="meta-item-container"]');
  const fyModal = home.openHoldMenu(fyCard0, () => {});
  assert.match(fyModal.sheet.querySelector('[data-hold-action="toggle-list"]').textContent, /Remove from My List/);
  fyModal.sheet.querySelector('[data-hold-action="toggle-list"]').click();
  await flushMicrotasks();
  assert.equal(listCalls.at(-1).item.id, "tt101");
  assert.equal(listCalls.at(-1).add, false);
  assert.equal(libraryIds.has("tt101"), false);
  assert.equal(fyCard0.hasAttribute("data-dx-off"), false, "For You card stays visible after Remove from My List");

  // Contrast: genuine My List row STILL hides its card on Remove from My List
  const mlCard0 = myListRow.querySelector('[class*="meta-item-container"]');
  home.openHoldMenu(mlCard0, () => {}).sheet.querySelector('[data-hold-action="toggle-list"]').click();
  await flushMicrotasks();
  assert.equal(mlCard0.hasAttribute("data-dx-off"), true, "genuine My List card is removed from row");

  // See All on For You row does NOT route to /library (without browse -> /discover; with browse -> browse.open)
  forYouList.querySelector(".vera-tv2-seeall").click();
  assert.notEqual(navigated.at(-1), "/library", "See All without browse must not route to /library");
  assert.equal(navigated.at(-1), "/discover");

  const openedBrowse = [];
  VERA_TV2.register("browse", { open: (spec) => openedBrowse.push(spec) });
  forYouList.querySelector(".vera-tv2-seeall").click();
  assert.equal(openedBrowse.length, 1);
  assert.equal(openedBrowse[0].id, "for-you");
  assert.equal(openedBrowse[0].title, "Because you watched The Morning Show");
  assert.notEqual(navigated.at(-1), "/library");

  // Genuine My List See All still routes to /library even when browse is registered
  myListRow.querySelector(".vera-tv2-seeall").click();
  assert.equal(navigated.at(-1), "/library");

  // Customise Home active: moods -7, mylist -6, For You list & fresh -5 (not -6), list before fresh in live DOM order
  forYouList.parentElement.appendChild(forYouList);
  forYouList.parentElement.appendChild(forYouFresh);
  layoutActive = true;
  orderVal = ["cinemeta/movie/top"];
  home.ensure();
  const moodsRow = content.querySelector(".vera-tv2-moods-row");
  assert.equal(moodsRow.style.order, "-7");
  assert.equal(myListRow.style.order, "-6");
  assert.equal(forYouList.style.order, "-5", "For You list gets customOrder -5, not My List -6");
  assert.equal(forYouFresh.style.order, "-5", "New for you gets customOrder -5, not My List -6");
  const customIds = home.getHomeRows().map((r) => r.dataset.veraTv2Row);
  assert.ok(customIds.indexOf("mylist") < customIds.indexOf("for-you"), "My List sits before For You in customOrder");
  assert.ok(customIds.indexOf("for-you") < customIds.indexOf("new-for-you"), "For You list sits before New for you in customOrder");
  home.teardown();
});

test("New for you (.dxe-mylist + .dxe-foryou + data-vera-for-you='fresh') has distinct rowMemory ID from for-you and series-for-you", () => {
  let forYouList;
  let seriesForYou;
  let forYouFresh;
  const env = setupEnv({
    rows: ({ makePosterRow }) => {
      forYouFresh = makePosterRow("New for you", [
        { id: "tt301", type: "movie", title: "Fresh 1" },
        { id: "tt302", type: "movie", title: "Fresh 2" },
        { id: "tt303", type: "movie", title: "Fresh 3" },
      ], "dxe-mylist dxe-foryou", "");
      forYouFresh.dataset.veraForYou = "fresh";
      seriesForYou = makePosterRow("Series for you", [
        { id: "tt201", type: "series", title: "Series 1" },
        { id: "tt202", type: "series", title: "Series 2" },
        { id: "tt203", type: "series", title: "Series 3" },
      ], "dxe-foryou");
      forYouList = makePosterRow("Because you watched The Morning Show", [
        { id: "tt101", type: "series", title: "Pick 1" },
        { id: "tt102", type: "series", title: "Pick 2" },
        { id: "tt103", type: "series", title: "Pick 3" },
      ], "dxe-mylist dxe-foryou", "");
      forYouList.dataset.veraForYou = "list";
      return [forYouFresh, seriesForYou, forYouList];
    },
  });
  const { doc, home, clock, pressKey, VERA_TV2 } = env;

  assert.equal(forYouList.dataset.veraTv2Row, "for-you");
  assert.equal(forYouList.style.order, "50");
  assert.equal(seriesForYou.dataset.veraTv2Row, "series-for-you");
  assert.equal(seriesForYou.style.order, "60");
  assert.equal(forYouFresh.dataset.veraTv2Row, "new-for-you");
  assert.equal(forYouFresh.style.order, "65");
  assert.deepEqual(
    Array.from(home.getHomeRows(), (r) => r.dataset.veraTv2Row),
    ["moods", "for-you", "series-for-you", "new-for-you"],
  );

  const listLinks = [...forYouList.querySelectorAll('[class*="meta-item-container"] a')];
  const seriesLinks = [...seriesForYou.querySelectorAll('[class*="meta-item-container"] a')];
  const freshLinks = [...forYouFresh.querySelectorAll('[class*="meta-item-container"] a')];

  // Move to distinct indices in each row: for-you=2, series-for-you=1, new-for-you=2
  listLinks[0].focus();
  pressKey("ArrowRight");
  pressKey("ArrowRight");
  assert.equal(doc.activeElement, listLinks[2]);

  // Entering series-for-you from for-you starts at 0 (distinct rowMemory IDs)
  pressKey("ArrowDown");
  assert.equal(doc.activeElement, seriesLinks[0]);
  assert.equal(VERA_TV2.rowMemory.last("for-you"), 2);
  pressKey("ArrowRight");
  assert.equal(doc.activeElement, seriesLinks[1]);

  // Entering new-for-you from series-for-you starts at 0 (no collision with series-for-you!)
  pressKey("ArrowDown");
  assert.equal(doc.activeElement, freshLinks[0], "new-for-you starts at 0 instead of colliding with series-for-you");
  assert.equal(VERA_TV2.rowMemory.last("series-for-you"), 1);
  pressKey("ArrowRight");
  pressKey("ArrowRight");
  assert.equal(doc.activeElement, freshLinks[2]);

  // Quick-return Up within 0.8s restores series-for-you index 1 while recording new-for-you index 2 separately
  clock.advance(200);
  pressKey("ArrowUp");
  assert.equal(doc.activeElement, seriesLinks[1], "series-for-you restores index 1");
  assert.equal(VERA_TV2.rowMemory.last("new-for-you"), 2);
  assert.equal(VERA_TV2.rowMemory.last("series-for-you"), 1);
  assert.equal(VERA_TV2.rowMemory.last("for-you"), 2);

  // Quick-return Down within 0.8s restores new-for-you index 2
  clock.advance(200);
  pressKey("ArrowDown");
  assert.equal(doc.activeElement, freshLinks[2], "new-for-you restores its own index 2");
  home.teardown();
});

test("Legacy heading-only fallback slots New for you (65), Films for you (50), Series for you (60), and class-only dxe-foryou (50)", () => {
  let newRow;
  let filmsRow;
  let seriesRow;
  let classOnlyRow;
  const env = setupEnv({
    rows: ({ makePosterRow }) => {
      newRow = makePosterRow("New for you", [{ id: "tt1", title: "N1" }]);
      seriesRow = makePosterRow("Series for you", [{ id: "tt2", type: "series", title: "S1" }]);
      filmsRow = makePosterRow("Films for you", [{ id: "tt3", title: "F1" }]);
      classOnlyRow = makePosterRow(
        "Because you watched The Morning Show",
        [{ id: "tt4", type: "series", title: "B1" }],
        "dxe-mylist dxe-foryou",
        "",
      );
      return [newRow, seriesRow, filmsRow, classOnlyRow];
    },
  });
  const { home } = env;

  assert.equal(filmsRow.dataset.veraTv2Row, "films-for-you");
  assert.equal(filmsRow.style.order, "50");
  assert.equal(classOnlyRow.dataset.veraTv2Row, "for-you");
  assert.equal(classOnlyRow.style.order, "50");
  assert.equal(seriesRow.dataset.veraTv2Row, "series-for-you");
  assert.equal(seriesRow.style.order, "60");
  assert.equal(newRow.dataset.veraTv2Row, "new-for-you");
  assert.equal(newRow.style.order, "65");

  assert.deepEqual(
    Array.from(home.getHomeRows(), (r) => r.dataset.veraTv2Row),
    ["moods", "films-for-you", "for-you", "series-for-you", "new-for-you"],
  );
  home.teardown();
});
