import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { repoRoot } from "../repo.mjs";
import { createTv2Dom, loadTv2Screen } from "../tv2-dom.mjs";
import { veraAdultTitleMarked } from "../../core/adult-safety.js";

const makeFakeDom = () => createTv2Dom({ defaultRect: { left: 0, top: 0, right: 200, bottom: 300, width: 200, height: 300 } });

function bootTv2Modules(files, extras = {}) {
  const { doc, makeEl } = makeFakeDom();
  const storage = new Map(Object.entries(extras.storage || {}));
  const winListeners = new Map();
  let hash = extras.hash || "#/";
  const routeOf = () => {
    const h = String(hash || "#/").replace(/^#\/?/, "").split(/[/?]/)[0];
    return h || "board";
  };
  const sandbox = {
    IN_TV: true,
    settings: { veraTvScreens: true, liteMode: "off", tmdbKey: "", ...(extras.settings || {}) },
    ICONS: { people: "<svg/>", chart: "<svg/>", bug: "<svg/>", sliders: "<svg/>" },
    PLUGIN_VERSION: "2.38.525",
    currentRoute: routeOf,
    log: () => {},
    bundledTv2Css: () => "/* tv2 */",
    document: doc,
    window: {
      innerWidth: 1280,
      innerHeight: 720,
      addEventListener(t, fn) {
        if (!winListeners.has(t)) winListeners.set(t, []);
        winListeners.get(t).push(fn);
      },
      matchMedia: () => ({ matches: false }),
      StremioEnhancedAPI: extras.api || {},
      __dxbi: extras.dxbi || {},
      ...(extras.window || {}),
    },
    location: {
      get hash() { return hash; },
      set hash(v) { hash = v; },
    },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    CSS: { escape: (s) => String(s) },
    setTimeout,
    clearTimeout,
    Date,
    console,
    Math,
    Object,
    Array,
    Set,
    Map,
    WeakSet,
    Promise,
    Number,
    String,
    JSON,
    encodeURIComponent,
    decodeURIComponent,
    parseInt,
    parseFloat,
    URL,
    AbortController,
    AbortSignal,
    veraAdultTitleMarked,
    veraAdultOptIn: () => sandbox.veraSearch?.allowAdult?.() === true,
    ...extras.globals,
  };
  vm.createContext(sandbox);
  loadTv2Screen(sandbox, "core");
  for (const rel of files) {
    loadTv2Screen(sandbox, rel);
  }
  sandbox.VERA_TV2 = vm.runInContext("VERA_TV2", sandbox);
  return {
    sandbox,
    doc,
    makeEl,
    storage,
    setHash: (h) => { hash = h; },
    dispatchWindowKey(ev) {
      for (const fn of winListeners.get("keydown") || []) fn(ev);
    },
  };
}

test("TV Search rechecks projected add-on flags after waiting for Viewer rules", async () => {
  const metas = [{}, { adult: true }, { isAdult: true }, { behaviorHints: { adult: true } },
    { certification: "XXX" }, { links: [{ category: "Genres", name: "Adult" }] },
  ].map((m, i) => ({ ...m, id: "tt9999990" + i, type: "movie", name: "Testfilm " + i }));
  for (const mode of ["off", "kids", "on", "late"]) {
    let enabled = mode === "on" || mode === "late";
    const { sandbox } = bootTv2Modules(["vera/tv2/search.js"], { hash: "#/search", globals: {
      veraSearch: { allowAdult: () => enabled },
      restrict: { kidsAge: () => mode === "kids" ? 12 : 0, verdict: () => true },
      api: { phone: { veraKeep: async (items) => { if (mode === "late") enabled = false; return items; } } },
      core: () => ({ getState: async () => ({ profile: { addons: [{ transportUrl: "https://test.invalid/manifest.json",
        manifest: { id: "fake", name: "Fake", catalogs: [{ id: "m", type: "movie", name: "M", extra: [{ name: "search" }] }] } }] } }) }),
      fetch: async () => ({ ok: true, json: async () => ({ metas }) }),
    } });
    const s = sandbox.VERA_TV2.get("search");
    sandbox.VERA_TV2.ensure();
    s.state.q = "testfilm";
    await s._test.runSearch("testfilm");
    assert.equal(s.state.results.length, mode === "on" ? metas.length : 1, mode);
    assert.equal(s.state.root.querySelector(".vera-tv2-sr-right").innerHTML.includes("Testfilm 1"), mode === "on", mode);
    s.teardown();
  }
});

test("TV2 Core: holdBind prevents default on Enter keydown and teardown clears toast/rowMemory", () => {
  const { sandbox, makeEl } = bootTv2Modules([]);
  const tv2 = sandbox.VERA_TV2;
  tv2.ensure();
  assert.equal(tv2.on(), true);

  // Row memory 0.8s quick-return
  tv2.rowMemory.leave("row1", 4);
  assert.equal(tv2.rowMemory.enter("row1", 0), 4);
  assert.equal(tv2.rowMemory.enter("row2", 0), 0);

  // holdBind suppresses native Enter default action on keydown and fires onClick once on quick keyup
  const btn = makeEl("button");
  let clicks = 0;
  let holds = 0;
  tv2.holdBind(btn, () => { holds++; }, () => { clicks++; });
  let prevented = false;
  btn.dispatchEvent({ type: "keydown", key: "Enter", repeat: false, preventDefault() { prevented = true; }, stopPropagation() {} });
  assert.equal(prevented, true, "holdBind must preventDefault on initial Enter keydown");
  btn.dispatchEvent({ type: "keyup", key: "Enter", preventDefault() {}, stopPropagation() {} });
  assert.equal(clicks, 1);
  assert.equal(holds, 0);

  // Native Back closes top modal first
  tv2.openModal({ kind: "center", html: "<h2>Test</h2>" });
  assert.equal(tv2.hasModal(), true);
  assert.equal(tv2.handleBack(), true);
  assert.equal(tv2.hasModal(), false);

  // Toggle off clears rowMemory and toast
  tv2.toast("Hello");
  sandbox.settings.veraTvScreens = false;
  tv2.ensure();
  assert.equal(tv2.rowMemory.enter("row1", 0), 0);
  assert.equal(sandbox.document.getElementById("vera-tv2-style"), null);
});

test("TV2 Browse (Step 5): chips, filters, 20,000+ count, Reset to base vs Clear all", () => {
  const { sandbox } = bootTv2Modules(["vera/tv2/browse.js"]);
  const browse = sandbox.VERA_TV2.get("browse");
  assert.ok(browse);

  assert.equal(browse._test.countLabel(20001, 20), "20,000+ titles");
  assert.equal(browse._test.countLabel(1, 1), "About 1 title");
  assert.equal(browse._test.countLabel(42, 42), "About 42 titles");

  const plain = (v) => JSON.parse(JSON.stringify(v));
  browse.openContext({ kind: "mood", name: "Cozy", color: "#d99a5b", line: "Cozy picks", tab: 1, filters: { genres: { Animation: 1 } } });
  let chips = plain(browse._test.buildChips().map((c) => c.label));
  assert.deepEqual(chips, []);
  assert.equal(browse.state.filters.hideWatched, true);

  // Viewer overrides are removable while mood defaults stay applied.
  browse.state.filters.rating = 7;
  browse.state.filters.hideWatched = false;
  chips = plain(browse._test.buildChips().map((c) => c.label));
  assert.deepEqual(chips, ["7+", "Show watched"]);

  browse._test.resetToBase();
  assert.deepEqual(plain(browse._test.buildChips().map((c) => c.label)), []);

  // Local filtering (include/exclude genres, type, rating, hideWatched)
  const sample = [
    { id: "tt1", type: "movie", name: "A", year: "2023", rating: "8.2", genres: ["Animation", "Comedy"], watched: false },
    { id: "tt2", type: "movie", name: "B", year: "2020", rating: "6.5", genres: ["Animation", "Horror"], watched: false },
    { id: "tt3", type: "series", name: "C", year: "2024", rating: "8.8", genres: ["Animation"], watched: false },
  ];
  browse.state.filters.genres = { Animation: 1, Horror: -1 };
  const filtered = browse._test.filterLocalItems(sample);
  assert.deepEqual(plain(filtered.map((x) => x.id)), ["tt1"]);
});

test("TV2 Library (Step 6): filtering by tab/search/show/genre and sorting", () => {
  const { sandbox } = bootTv2Modules(["vera/tv2/library.js"]);
  const lib = sandbox.VERA_TV2.get("library");
  assert.ok(lib);
  const plain = (v) => JSON.parse(JSON.stringify(v));

  lib.state.allItems = [
    lib._test.normalizeLibItem({ id: "tt1", type: "movie", name: "Dune", year: "2021", imdbRating: "8.0", genres: ["Sci-Fi"], state: { timeOffset: 1000, duration: 5000, lastWatched: "2026-11-20T00:00:00Z" } }),
    lib._test.normalizeLibItem({ id: "tt2", type: "series", name: "Severance", year: "2022", imdbRating: "8.7", genres: ["Sci-Fi", "Drama"], state: { timesWatched: 2, lastWatched: "2026-11-25T00:00:00Z" } }),
    lib._test.normalizeLibItem({ id: "tt3", type: "movie", name: "Arrival", year: "2016", imdbRating: "7.9", genres: ["Sci-Fi"], state: { lastWatched: "2026-11-10T00:00:00Z" } }),
  ];

  assert.deepEqual(plain(lib._test.filteredItems().map((x) => x.id)), ["tt2", "tt1", "tt3"]);

  lib.state.show = "In progress";
  assert.deepEqual(plain(lib._test.filteredItems().map((x) => x.id)), ["tt1"]);

  lib.state.show = "Watched";
  assert.deepEqual(plain(lib._test.filteredItems().map((x) => x.id)), ["tt2"]);

  lib.state.show = "All";
  lib.state.sort = "A–Z";
  assert.deepEqual(plain(lib._test.filteredItems().map((x) => x.name)), ["Arrival", "Dune", "Severance"]);

  lib.state.q = "arr";
  assert.deepEqual(plain(lib._test.filteredItems().map((x) => x.id)), ["tt3"]);
});

test("TV2 Search (Step 7) & Extras (Step 8): accent-insensitive ranking, 10 brands, recent dedupe, sign-out modal", () => {
  const { sandbox } = bootTv2Modules(["vera/tv2/search.js", "vera/tv2/extras.js"]);
  const srch = sandbox.VERA_TV2.get("search");
  const ex = sandbox.VERA_TV2.get("extras");
  assert.ok(srch && ex);

  assert.equal(srch._test.BRANDS.length, 10);
  assert.equal(srch._test.MOODS.length, 6);
  assert.equal(srch._test.normalizeText("Amélie"), "amelie");

  const ranked = srch._test.rankResults([
    { id: "1", name: "Inside Dune", popularity: 80, rating: 7.0 },
    { id: "2", name: "Dune", popularity: 50, rating: 8.1 },
    { id: "3", name: "Dune: Part Two", popularity: 95, rating: 8.6 },
  ], "dune");
  assert.equal(ranked[0].id, "2", "Exact title match ranks first as Top result");

  srch._test.saveRecent("Dune");
  srch._test.saveRecent("Severance");
  srch._test.saveRecent("dune");
  assert.deepEqual(srch._test.readRecent(), ["dune", "Severance"]);

  ex.openSignOutConfirm(null, () => {});
  assert.equal(sandbox.VERA_TV2.hasModal(), true);
  assert.equal(sandbox.VERA_TV2.handleBack(), true);
  assert.equal(sandbox.VERA_TV2.hasModal(), false);
});

test("TV2 Browse: open/openMood/openRow contract, Older <= 1989, Clear restores base, needsTmdb & failed", async () => {
  const browseCalls = [];
  let fetchCalled = false;
  const { sandbox, setHash } = bootTv2Modules(["vera/tv2/browse.js"], {
    hash: "#/discover",
    settings: { tmdbKey: "key123" },
    globals: {
      fetch: async () => { fetchCalled = true; return { ok: true, json: async () => ({ metas: [{ id: "tt999", type: "movie", name: "Pop" }] }) }; },
      veraSearch: {
        async browse(raw, page) {
          browseCalls.push({ raw: JSON.parse(JSON.stringify(raw)), page });
          if (raw.company === 41077 && sandbox.settings.tmdbKey === "fail") {
            return { items: [], more: false, needsTmdb: true, failed: "Add a TMDB key" };
          }
          return { items: [{ id: "tt1", type: "movie", name: "Title 1", year: "1985" }], more: false, total: 1 };
        },
      },
    },
  });
  const tv2 = sandbox.VERA_TV2;
  const browse = tv2.get("browse");

  // 1. openMood with top-level genres/rating
  browse.openMood({ id: "feel-good", name: "Feel-good", color: "#f2b33d", genres: { Comedy: 1, Horror: -1 }, rating: 6.5 });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(browseCalls[0].raw.genres["35"], 1);
  assert.equal(browseCalls[0].raw.genres["27"], -1);
  assert.equal(browseCalls[0].raw.rating, 6.5);

  // 2. openRow parses Home See All href (addon catalog + genre + type)
  browse.openRow({ from: "Row", title: "Popular Films", href: "#/discover/https%3A%2F%2Fv3-cinemeta.strem.io%2Fmanifest.json/movie/top?genre=Drama" });
  await new Promise((r) => setTimeout(r, 10));
  const rowCall = browseCalls[browseCalls.length - 1].raw;
  assert.equal(rowCall.catalog, "https://v3-cinemeta.strem.io/manifest.json|movie|top");
  assert.equal(rowCall.type, "movie");
  assert.equal(rowCall.genres.Drama, 1);

  // 3. open extracts numeric network / company / person IDs even from objects
  browse.open({ from: "Production", kind: "company", name: "A24", company: { id: 41077, name: "A24" }, person: { id: 500, name: "Someone" } });
  await new Promise((r) => setTimeout(r, 10));
  const brandCall = browseCalls[browseCalls.length - 1].raw;
  assert.equal(brandCall.company, 41077);
  assert.deepEqual(brandCall.person, { id: 500, name: "Someone" });

  // 4. Older year range covers <= 1989 (decades include 1930..1980, not just 1900)
  browse.state.filters.from = 0;
  browse.state.filters.to = 1989;
  browse.state.filters.decades = [1900, 1930, 1940, 1950, 1960, 1970, 1980];
  assert.equal(browse._test.yearsLabel(browse.state.filters), "Older");
  // Reset and Clear both restore opening base context
  browse.state.filters.rating = 8;
  browse._test.clearAllFilters();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(browse.state.context.company, 41077);
  assert.equal(browse.state.filters.rating, 0);

  // 5. Scoped request without TMDB key or returning needsTmdb never falls back to Cinemeta Popular
  sandbox.settings.tmdbKey = "";
  browse.open({ from: "Network", kind: "network", name: "HBO", network: 49 });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(browse.state.error, "Add a TMDB key in Vera settings to browse this");
  assert.equal(browse.state.items.length, 0);
  assert.equal(fetchCalled, false);

  // Mood without TMDB key also shows needsTmdb message instead of falling back
  browse.openMood({ name: "Cozy", filters: { genres: { Animation: 1 } } });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(browse.state.error, "Add a TMDB key in Vera settings to browse this");
  assert.equal(fetchCalled, false);

  // Genre filter without TMDB key also shows needsTmdb message
  browse.open({ from: "Genre", kind: "genre", name: "Sci-Fi", genres: { "Sci-Fi": 1 } });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(browse.state.error, "Add a TMDB key in Vera settings to browse this");
  assert.equal(fetchCalled, false);
  setHash("#/");
});

test("TV2 Browse: pagination accuracy, empty filtered page advance, restoreSelector, teardown seq, dwell getInfo, Hold-OK", async () => {
  const modalOpts = [];
  const watchedCalls = [];
  const hiddenCalls = [];
  let dismissCalled = 0;
  let viewer = { id: "v1", name: "Alice" };
  let mode = "full_final";
  let resolveSlowFetch = null;

  const { sandbox, doc } = bootTv2Modules(["vera/tv2/browse.js"], {
    hash: "#/discover",
    settings: { tmdbKey: "key123" },
    globals: {
      viewers: { current: () => viewer },
      restrict: {
        hidden: [],
        isHidden: () => false,
        toggleHidden(info) { hiddenCalls.push(info); },
      },
      getInfo: async (type, id) => ({
        background: `https://img/bg/${id}.jpg`,
        logo: `https://img/logo/${id}.png`,
        description: "Enriched overview",
        runtime: "2h 10m",
      }),
      veraSearch: {
        async browse(_raw, page) {
          if (mode === "full_final") {
            const items = Array.from({ length: 20 }, (_, i) => ({ id: `tt${i}`, type: "movie", name: `M${i}`, year: "2024" }));
            return { items, more: false, total: 20 };
          }
          if (mode === "two_pages") {
            if (page === 1) return { items: [{ id: "tt_p1", type: "movie", name: "Page One" }], more: true, total: 2 };
            if (page === 2) return { items: [{ id: "tt_p2", type: "movie", name: "Page Two" }], more: false, total: 2 };
          }
          if (mode === "fail_page2") {
            if (page === 1) return { items: [{ id: "tt1", type: "movie", name: "One" }], more: true, total: 40 };
            throw new Error("Network failure");
          }
          if (mode === "empty_then_hit") {
            if (page === 1) return { items: [], more: true, total: 40 };
            if (page === 2) return { items: [{ id: "tt2", type: "movie", name: "Found on p2" }], more: false, total: 40 };
          }
          if (mode === "always_empty_more") {
            return { items: [], more: true, total: 40 };
          }
          if (mode === "slow") {
            return new Promise((r) => { resolveSlowFetch = r; });
          }
          return { items: [], more: false, total: 0 };
        },
        async watched(item, val, vid) {
          watchedCalls.push({ item, val, vid });
          return { direct: item.id !== "tt_indirect" };
        },
        async dismiss() {
          dismissCalled++;
        },
      },
    },
  });

  const tv2 = sandbox.VERA_TV2;
  const origOpenModal = tv2.openModal;
  tv2.openModal = (opts) => {
    modalOpts.push(opts);
    return origOpenModal(opts);
  };

  const browse = tv2.get("browse");
  tv2.ensure();
  await new Promise((r) => setTimeout(r, 20));

  // 1. res.more === false must never invent hasMore = true even with 20 items
  assert.equal(browse.state.items.length, 20);
  assert.equal(browse.state.hasMore, false);

  // 1b. Append-only pagination preserves page-1 card DOM nodes and D-pad focus when page 2 appends
  mode = "two_pages";
  await browse._test.reload(true);
  const p1Cards = browse.state.root.querySelectorAll(".vera-tv2-gp");
  assert.equal(p1Cards.length, 1);
  const firstCardRef = p1Cards[0];
  firstCardRef.focus();
  await browse._test.reload(false, 2);
  const p2Cards = browse.state.root.querySelectorAll(".vera-tv2-gp");
  assert.equal(p2Cards.length, 2, "page 2 appends its card to the grid");
  assert.ok(p2Cards[0] === firstCardRef, "page-1 card DOM node is preserved (not rebuilt)");
  assert.ok(doc.activeElement === firstCardRef, "focused card keeps D-pad focus across append");
  assert.equal(p2Cards[1].dataset.idx, "1");
  assert.equal(browse.state.items[1].id, "tt_p2");
  assert.equal(browse.state.root.querySelector('[data-k="d-more"]'), null, "Load more removed once hasMore=false");
  // Pressing Load more on the last page moves focus to the first newly appended card instead of dropping it
  await browse._test.reload(true);
  const loadMoreBtn = browse.state.root.querySelector('[data-k="d-more"]');
  assert.ok(loadMoreBtn);
  loadMoreBtn.focus();
  await browse._test.reload(false, 2);
  const p2CardsAfterMore = browse.state.root.querySelectorAll(".vera-tv2-gp");
  assert.ok(doc.activeElement === p2CardsAfterMore[1], "removing focused Load more moves D-pad focus to first appended card");

  // 2. state.page must NOT increment before fetch succeeds
  mode = "fail_page2";
  await browse._test.reload(true);
  assert.equal(browse.state.page, 1);
  assert.equal(browse.state.hasMore, true);
  await browse._test.reload(false, 2);
  assert.equal(browse.state.page, 1, "failed page 2 must leave state.page at 1");

  // 3. Empty filtered page when res.more === true auto-advances to page 2
  mode = "empty_then_hit";
  await browse._test.reload(true);
  assert.equal(browse.state.page, 2);
  assert.equal(browse.state.items.length, 1);
  assert.equal(browse.state.items[0].id, "tt2");

  // 4. Bounded empty pages with more === true still show focusable Load more button
  mode = "always_empty_more";
  await browse._test.reload(true);
  assert.equal(browse.state.hasMore, true);
  const moreBtn = browse.state.root.querySelector('[data-k="d-more"]');
  assert.ok(moreBtn, "Load more button rendered when pagination has more");

  // 5. Filter drawer uses data-k="b-flt" and passes restoreSelector: '[data-k="b-flt"]'
  const fltBtn = browse.state.root.querySelector('[data-k="b-flt"]');
  assert.ok(fltBtn);
  fltBtn.click();
  assert.equal(modalOpts[modalOpts.length - 1].restoreSelector, '[data-k="b-flt"]');
  tv2.closeAllModals();

  // 6. 1s dwell enriches missing fields via getInfo
  mode = "empty_then_hit";
  await browse._test.reload(true);
  const card = browse.state.root.querySelector(".vera-tv2-gp");
  assert.ok(card);
  card.focus();
  await new Promise((r) => setTimeout(r, 1080));
  assert.equal(browse.state.items[0].description, "Enriched overview");
  assert.equal(browse.state.items[0].runtime, "2h 10m");
  assert.ok(browse.state.dwellEl.innerHTML.includes("Enriched overview"));

  // 7. Hold-OK: watch verifies res.direct and captures viewerId; hide calls restrict.toggleHidden (never dismiss)
  card.dispatchEvent({ type: "contextmenu", preventDefault() {}, stopPropagation() {} });
  let sheet = doc.querySelector(".vera-tv2-hold .vera-tv2-sheet");
  assert.ok(sheet);
  sheet.querySelector('[data-act="watch"]').click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(watchedCalls[0].vid, "v1");
  assert.equal(browse.state.items[0].watched, true);
  assert.equal(doc.querySelector(".vera-tv2-toast").textContent, "Marked as watched");

  // Indirect watch returns { direct: false } -> toast Open <name> and do not flip watched
  browse.state.items.push({ id: "tt_indirect", type: "movie", name: "Indirect Film", watched: false, genres: [] });
  browse._test.render();
  const indirectCard = browse.state.root.querySelector('[data-k="gp-1"]');
  indirectCard.dispatchEvent({ type: "contextmenu", preventDefault() {}, stopPropagation() {} });
  sheet = doc.querySelector(".vera-tv2-hold .vera-tv2-sheet");
  sheet.querySelector('[data-act="watch"]').click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(browse.state.items[1].watched, false);
  assert.equal(doc.querySelector(".vera-tv2-toast").textContent, "Open Indirect Film to mark it watched");

  // Not interested calls restrict.toggleHidden, never veraSearch.dismiss
  const hideCard = browse.state.root.querySelector('[data-k="gp-0"]');
  hideCard.dispatchEvent({ type: "contextmenu", preventDefault() {}, stopPropagation() {} });
  sheet = doc.querySelector(".vera-tv2-hold .vera-tv2-sheet");
  sheet.querySelector('[data-act="hide"]').click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(hiddenCalls.length, 1);
  assert.equal(hiddenCalls[0].id, "tt2");
  assert.equal(dismissCalled, 0);

  // 8. teardown() increments reqSeq and prevents late async results from landing
  mode = "slow";
  const pending = browse._test.reload(true);
  const seqBefore = browse.state.reqSeq;
  browse.teardown();
  assert.ok(browse.state.reqSeq > seqBefore);
  resolveSlowFetch({ items: [{ id: "tt_late", type: "movie", name: "Late" }], more: false, total: 1 });
  await pending;
  assert.equal(browse.state.items.length, 0);
});

test("TV2 Library: profile isolation, res.loading retry, field mapping, Hold-OK watched, 2D keyboard & Backspace", async () => {
  let viewer = { id: "v1", stremioId: "prof_1", name: "Kids" };
  let libCalls = 0;
  let libRes = { loading: true, items: [], viewer: "v1" };
  const watchedCalls = [];
  const modalOpts = [];

  const { sandbox, doc } = bootTv2Modules(["vera/tv2/library.js"], {
    hash: "#/library",
    storage: {
      library: JSON.stringify({ uid: "prof_other", items: { tt999: { _id: "tt999", type: "movie", name: "Adult Secret" } } }),
      library_recent: JSON.stringify({ uid: "prof_other", items: { tt998: { _id: "tt998", type: "movie", name: "Adult Recent" } } }),
    },
    globals: {
      viewers: { current: () => viewer },
      veraSearch: {
        async library() {
          libCalls++;
          return libRes;
        },
        async watched(item, val, vid) {
          watchedCalls.push({ item, val, vid });
          return { direct: false };
        },
      },
    },
  });

  const tv2 = sandbox.VERA_TV2;
  const origOpenModal = tv2.openModal;
  tv2.openModal = (opts) => {
    modalOpts.push(opts);
    return origOpenModal(opts);
  };

  const lib = tv2.get("library");
  tv2.ensure();
  await new Promise((r) => setTimeout(r, 20));

  // 1. While res.loading is true, must NOT fall through to other profile's localStorage
  assert.equal(libCalls, 1);
  assert.equal(lib.state.loading, true);
  assert.equal(lib.state.allItems.length, 0);
  assert.ok(lib.state.root.innerHTML.includes("Loading your library"));

  // 2. Resolve with real veraSearch.library fields (started with 1% progress -> In progress)
  libRes = {
    viewer: "v1",
    items: [
      { id: "tt10", type: "movie", name: "Started Tiny", watched: false, inLibrary: true, started: true, progress: 0.01, last: 5000, added: 1000, times: 0 },
      { id: "tt11", type: "series", name: "Done Show", watched: true, inLibrary: true, started: false, progress: 0, last: 9000, added: 2000, times: 3 },
    ],
  };
  await lib._test.loadLibrary();
  assert.equal(lib.state.allItems.length, 2);
  assert.equal(lib.state.allItems[0].inProgress, true, "1% started item must show under In progress");
  assert.equal(lib.state.allItems[0].lastWatched, 5000);
  assert.equal(lib.state.allItems[1].timesWatched, 3);
  lib.state.show = "In progress";
  assert.deepEqual(JSON.parse(JSON.stringify(lib._test.filteredItems().map((x) => x.id))), ["tt10"]);
  lib.state.show = "All";

  // 3. Switching active viewer clears state.allItems immediately
  viewer = { id: "v2", stremioId: "prof_2", name: "Adult" };
  libRes = { loading: true, items: [], viewer: "v2" };
  lib.ensure();
  assert.equal(lib.state.allItems.length, 0);

  // Restore items for Hold-OK & modal tests
  viewer = { id: "v1", stremioId: "prof_1", name: "Kids" };
  libRes = {
    viewer: "v1",
    items: [{ id: "tt10", type: "movie", name: "Started Tiny", watched: false, inLibrary: true, started: true, progress: 0.01, last: 5000, added: 1000, times: 0 }],
  };
  await lib._test.loadLibrary();

  // 4. Hold-OK watched checks viewerId & res.direct
  const card = lib.state.root.querySelector(".vera-tv2-gp");
  card.dispatchEvent({ type: "contextmenu", preventDefault() {}, stopPropagation() {} });
  const holdSheet = doc.querySelector(".vera-tv2-hold .vera-tv2-sheet");
  holdSheet.querySelector('[data-act="watch"]').click();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(watchedCalls[0].vid, "v1");
  assert.equal(lib.state.allItems[0].watched, false);
  assert.equal(doc.querySelector(".vera-tv2-toast").textContent, "Open Started Tiny to mark it watched");

  // 5. Search keyboard modal: 2D grid onKeyDown, Backspace on empty closes & restores state.q, restoreSelector
  lib.state.q = "orig";
  const srchBtn = lib.state.root.querySelector('[data-k="l-srch"]');
  srchBtn.click();
  const kbModalOpts = modalOpts[modalOpts.length - 1];
  assert.equal(kbModalOpts.restoreSelector, '[data-k="l-srch"]');
  assert.equal(typeof kbModalOpts.onKeyDown, "function");

  // 2D ArrowDown from lk-a -> lk-h (row 1 col 0)
  doc.querySelector('[data-k="lk-a"]').focus();
  kbModalOpts.onKeyDown({ key: "ArrowDown", preventDefault() {}, stopPropagation() {} });
  assert.equal(doc.activeElement.dataset.k, "lk-h");

  // Clear draft then Backspace closes modal and restores state.q === "orig"
  doc.querySelector('[data-k="lk-clr"]').click();
  assert.equal(tv2.hasModal(), true);
  kbModalOpts.onKeyDown({ key: "Backspace", preventDefault() {}, stopPropagation() {} });
  assert.equal(tv2.hasModal(), false);
  assert.equal(lib.state.q, "orig");

  // Filter drawer passes restoreSelector: '[data-k="l-flt"]'
  const fltBtn = lib.state.root.querySelector('[data-k="l-flt"]');
  assert.ok(fltBtn);
  fltBtn.click();
  assert.equal(modalOpts[modalOpts.length - 1].restoreSelector, '[data-k="l-flt"]');
  tv2.closeAllModals();
  lib.teardown();
});

test("TV2 Search: veraKeep filtering before rank, stale query cancellation, 7-col keyboard, brands, voice, return focus", async () => {
  let viewer = { id: "v1", name: "Kid" };
  const openedSpecs = [];
  const modalOpts = [];
  let abortedRec = 0;
  let resolveSearchA = null;

  class MockSpeechRecognition {
    start() { this.started = true; }
    abort() { abortedRec++; }
  }

  const { sandbox, doc, setHash } = bootTv2Modules(["vera/tv2/search.js"], {
    hash: "#/search",
    settings: { tmdbKey: "key123" },
    window: { SpeechRecognition: MockSpeechRecognition },
    globals: {
      viewers: { current: () => viewer },
      api: {
        phone: {
          async veraKeep(items) {
            return items.filter((x) => x.id !== "tt666");
          },
        },
      },
      veraSearch: {
        async get(path, params) {
          if (params.query === "slowA") {
            return new Promise((r) => { resolveSearchA = r; });
          }
          return {
            results: [
              { media_type: "movie", id: 666, title: "Dune Restricted", popularity: 999, vote_average: 9.0 },
              { media_type: "movie", id: 101, title: "Dune", popularity: 50, vote_average: 8.1 },
            ],
          };
        },
        async resolveImdb(_media, tmdbId) {
          return tmdbId === 666 ? "tt666" : "tt101";
        },
      },
    },
  });

  const tv2 = sandbox.VERA_TV2;
  const origOpenModal = tv2.openModal;
  tv2.openModal = (opts) => {
    modalOpts.push(opts);
    return origOpenModal(opts);
  };
  tv2.register("browse", { open: (spec) => openedSpecs.push(spec) });

  const srch = tv2.get("search");
  tv2.ensure();

  // 1. 7-column keyboard: k-clr and k-voice are on the same bottom row
  const clrKey = srch.state.root.querySelector('[data-k="k-clr"]');
  clrKey.focus();
  srch.onKeyDown({ key: "ArrowRight", preventDefault() {}, stopPropagation() {} });
  assert.equal(doc.activeElement.dataset.k, "k-voice");
  srch.onKeyDown({ key: "ArrowRight", preventDefault() {}, stopPropagation() {} });
  assert.equal(doc.activeElement.dataset.zone, "sres", "Right from k-voice crosses to right column");

  // 2. Studios & Networks brand click passes numeric network/company ID (not object)
  srch.state.root.querySelector('[data-k="sb-1"]').click(); // HBO (n, 49)
  assert.equal(openedSpecs[0].from, "Network");
  assert.equal(openedSpecs[0].kind, "network");
  assert.equal(openedSpecs[0].network, 49);
  assert.equal(typeof openedSpecs[0].network, "number");

  // 3. Returning to Search preserves activeZone ("sres") and scroll position
  srch.state.root.querySelector(".vera-tv2-sr-right").scrollTop = 180;
  srch.state.mem.sres = "sb-1";
  srch.state.activeZone = "sres";
  setHash("#/discover");
  srch.ensure(); // unmount
  setHash("#/search");
  srch.ensure(); // remount
  assert.equal(doc.activeElement.dataset.k, "sb-1");
  assert.equal(srch.state.root.querySelector(".vera-tv2-sr-right").scrollTop, 180);

  // 4. Typed results filtered through veraKeep (tt666 removed before rank/render) & tt* ID resolved
  await srch._test.runSearch("dune");
  assert.deepEqual(JSON.parse(JSON.stringify(srch.state.results.map((r) => r.id))), ["tt101"]);

  // 5. Stale query cancellation: updateQuery increments reqSeq immediately so slowA resolves ignored
  const pSlow = srch._test.runSearch("slowA");
  srch._test.updateQuery("dune");
  clearTimeout(srch.state.debounceTimer);
  resolveSearchA({ results: [{ media_type: "movie", id: 202, title: "Slow A" }] });
  await pSlow;
  assert.deepEqual(JSON.parse(JSON.stringify(srch.state.results.map((r) => r.id))), ["tt101"]);

  // 6. openTitleItem checks viewerId after await so switching profile cancels navigation
  setHash("#/search");
  let resolveSlowImdb = null;
  sandbox.veraSearch.resolveImdb = () => new Promise((r) => { resolveSlowImdb = r; });
  const navPromise = srch._test.openTitleItem({ id: "tmdb:303", tmdbId: 303, type: "movie", name: "Late" });
  viewer = { id: "v2", name: "Other" };
  resolveSlowImdb("tt303");
  await navPromise;
  assert.equal(sandbox.location.hash, "#/search", "profile change during await cancels title navigation");

  // 7. Voice modal aborts active SpeechRecognition on close and sets restoreSelector: '[data-k="k-voice"]'
  srch.state.root.querySelector('[data-k="k-voice"]').click();
  assert.equal(modalOpts[modalOpts.length - 1].restoreSelector, '[data-k="k-voice"]');
  tv2.closeTopModal();
  assert.equal(abortedRec, 1);

  // 8. teardown cancels debounce timer and bumps reqSeq
  srch._test.updateQuery("abc");
  const seqBeforeTeardown = srch.state.reqSeq;
  srch.teardown();
  assert.ok(srch.state.reqSeq > seqBeforeTeardown);
  assert.equal(srch.state.debounceTimer, null);
});

test("TV2 Extras: onBack closes dxe-modal/party/trailer/preview and Addons/Settings Up uses minTop", () => {
  let trailerOpen = true;
  let partyOpen = true;
  let previewOpen = true;
  const { sandbox, doc, makeEl } = bootTv2Modules(["vera/tv2/extras.js"], {
    hash: "#/settings",
    dxbi: {
      closeTrailer() { if (!trailerOpen) return false; trailerOpen = false; return true; },
      closeParty() { if (!partyOpen) return false; partyOpen = false; return true; },
      closePreview() { if (!previewOpen) return false; previewOpen = false; return true; },
    },
  });
  const tv2 = sandbox.VERA_TV2;
  tv2.ensure();

  // 1. onBack closes .dxe-modal, trailer, party, preview in turn
  const dxeModal = makeEl("div");
  dxeModal.className = "dxe-modal";
  dxeModal.innerHTML = '<button data-act="close">X</button>';
  let closedModal = false;
  dxeModal.querySelector('[data-act="close"]').addEventListener("click", () => {
    closedModal = true;
    dxeModal.remove();
  });
  doc.body.appendChild(dxeModal);

  assert.equal(tv2.handleBack(), true);
  assert.equal(closedModal, true);
  assert.equal(tv2.handleBack(), true);
  assert.equal(trailerOpen, false);
  assert.equal(tv2.handleBack(), true);
  assert.equal(partyOpen, false);
  assert.equal(tv2.handleBack(), true);
  assert.equal(previewOpen, false);

  // 2. Addons/Settings Up-to-header uses actual minTop across visible focusables
  const app = makeEl("div");
  app.id = "app";
  const nav = makeEl("nav");
  nav.className = "horizontal-nav-bar";
  const avatar = makeEl("button");
  avatar.className = "nav-menu-popup-label";
  nav.appendChild(avatar);
  const page = makeEl("div");
  page.className = "settings-container";
  const topRow = makeEl("button");
  topRow._rect = { left: 20, top: 200, right: 120, bottom: 240, width: 100, height: 40 };
  const lowerRow = makeEl("button");
  lowerRow._rect = { left: 20, top: 260, right: 120, bottom: 300, width: 100, height: 40 };
  page.append(topRow, lowerRow);
  app.append(nav, page);
  doc.body.appendChild(app);

  const ex = tv2.get("extras");
  lowerRow.focus();
  assert.equal(ex.onKeyDown({ key: "ArrowUp", preventDefault() {}, stopPropagation() {} }), false, "lower row does not jump to avatar");
  topRow.focus();
  assert.equal(ex.onKeyDown({ key: "ArrowUp", preventDefault() {}, stopPropagation() {} }), true, "top row (even at top=200px) jumps to avatar");
  assert.equal(doc.activeElement, avatar);
});

test("TV2 Browse: custom mood preserves full recipe and uses veraSearch.moodToFilter (including kids stripping)", async () => {
  const browseCalls = [];
  const moodToFilterCalls = [];
  let viewer = { id: "v1", name: "Alex", kids: false };

  const { sandbox, setHash } = bootTv2Modules(["vera/tv2/browse.js"], {
    hash: "#/discover",
    settings: { tmdbKey: "key123" },
    globals: {
      viewers: { current: () => viewer },
      veraSearch: {
        moodToFilter(m, overrideType, overrideSort, rankForYou, kids) {
          moodToFilterCalls.push({ id: m.id, overrideType, overrideSort, rankForYou, kids });
          const adult = new Set([27, 53, 80, 10752, 10749]);
          const anyGenres = Array.isArray(m.anyGenres)
            ? (kids ? m.anyGenres.filter((g) => !adult.has(g)) : [...m.anyGenres])
            : undefined;
          return {
            type: overrideType || m.type || "all",
            sort: overrideSort || "popular",
            base: {
              genres: m.genres || {},
              rating: Number(m.rating) || 0,
              sort: overrideSort || "popular",
              mood: { id: m.id, name: m.name, line: m.line || m.name, light: m.light || "#9ad5ca", custom: !!m.custom },
              ...(anyGenres ? { anyGenres } : {}),
              ...(m.keywords ? { keywords: [...m.keywords] } : {}),
              ...(m.languages ? { languages: [...m.languages] } : {}),
              ...(m.decades ? { decades: [...m.decades] } : {}),
            },
          };
        },
        async browse(raw, page) {
          browseCalls.push({ raw: JSON.parse(JSON.stringify(raw)), page });
          return { items: [{ id: "tt1", type: "movie", name: "Memories of Murder", year: "2003" }], more: false, total: 1 };
        },
      },
    },
  });

  const browse = sandbox.VERA_TV2.get("browse");
  const customMood = {
    id: "custom_kr_noir",
    name: "Korean Noir",
    line: "90s Korean rainy thrillers",
    type: "movie",
    anyGenres: [9648, 80, 53],
    keywords: [10714, 9748],
    languages: ["ko"],
    decades: [1990],
    rating: 7.5,
    light: "#7a95f0",
    custom: true,
    kidsSafe: false,
  };

  browse.open({ from: "Mood", kind: "mood", mood: customMood });
  await new Promise((r) => setTimeout(r, 15));

  assert.ok(moodToFilterCalls.length >= 1, "moodToFilter invoked");
  assert.equal(browse.state.tab, 1, "type: movie sets Films tab");
  assert.deepEqual(JSON.parse(JSON.stringify(browse.state.filters.decades)), [1990]);
  assert.equal(browse._test.yearsLabel(browse.state.filters), "1990s");
  assert.ok(!browse._test.buildChips().some((c) => c.label === "1990s"));

  const req = browseCalls[0].raw;
  assert.equal(req.type, "movie");
  assert.equal(req.rating, 7.5);
  assert.deepEqual(req.anyGenres, [9648, 80, 53]);
  assert.deepEqual(req.keywords, [10714, 9748]);
  assert.deepEqual(req.languages, ["ko"]);
  assert.deepEqual(req.decades, [1990]);
  assert.deepEqual(req.mood, {
    id: "custom_kr_noir",
    name: "Korean Noir",
    line: "90s Korean rainy thrillers",
    light: "#7a95f0",
    custom: true,
  });

  // Kids profile strips adult genres (80, 53) via moodToFilter
  viewer = { id: "v_kid", name: "Kid", kids: true };
  browse.openMood({ ...customMood, kidsSafe: true });
  await new Promise((r) => setTimeout(r, 15));
  const kidReq = browseCalls[browseCalls.length - 1].raw;
  assert.deepEqual(kidReq.anyGenres, [9648]);
  assert.equal(moodToFilterCalls[moodToFilterCalls.length - 1].kids, true);
  setHash("#/");
});

test("TV2 Search: custom moods, + Create mood modal fallback, Hold-OK (fav/pin/delete+undo), and Browse handoff", async () => {
  const customList = [
    { id: "c_1", name: "Cosmic Swing", line: "Space & swing", type: "series", anyGenres: [878, 10402], keywords: [9882], languages: ["en"], decades: [2000], rating: 6.5, light: "#9a7bff", custom: true, kidsSafe: true },
  ];
  const favorites = ["cozy"];
  const pinnedHome = [];
  const openedSpecs = [];

  const { sandbox, doc } = bootTv2Modules(["vera/tv2/search.js"], {
    hash: "#/search",
    settings: { tmdbKey: "tmdb_ok" },
    globals: {
      viewers: { current: () => ({ id: "v1", name: "Alex" }) },
      veraMood: { BUILTIN_MOODS: [
        { id: "feel-good", name: "Feel-good", icon: "feelgood", light: "#e7bf67", genres: { 35: 1 }, kidsSafe: true },
        { id: "cozy", name: "Cozy", icon: "cozy", light: "#c6d28d", genres: { 16: 1 }, kidsSafe: true },
      ] },
      veraSearch: {
        moodsState: () => ({ viewer: "v1", custom: [...customList], favorites: [...favorites], pinnedHome: [...pinnedHome], aiEnabled: true }),
        async createCustomMood(prompt, _name, type) {
          const mood = { id: "c_created", name: "Midnight Heist", line: prompt, type, anyGenres: [80, 53], keywords: [10051], languages: [], decades: [], rating: 0, light: "#efa080", custom: true, kidsSafe: false };
          customList.unshift(mood);
          return { ok: true, mood };
        },
        toggleMoodFavorite(id) {
          const i = favorites.indexOf(id);
          if (i >= 0) { favorites.splice(i, 1); return { ok: true, favorited: false }; }
          favorites.unshift(id);
          return { ok: true, favorited: true };
        },
        toggleMoodPin(id) {
          const i = pinnedHome.indexOf(id);
          if (i >= 0) { pinnedHome.splice(i, 1); return { ok: true, pinned: false }; }
          pinnedHome.push(id);
          return { ok: true, pinned: true };
        },
        deleteCustomMood(id) {
          const idx = customList.findIndex((m) => m.id === id);
          if (idx < 0) return { ok: false };
          const [mood] = customList.splice(idx, 1);
          return { ok: true, undo: { mood, customIndex: idx } };
        },
        restoreCustomMood(undo) {
          customList.splice(undo.customIndex, 0, undo.mood);
          return { ok: true };
        },
      },
    },
  });

  const tv2 = sandbox.VERA_TV2;
  tv2.register("browse", { open: (spec) => openedSpecs.push(spec) });
  const srch = tv2.get("search");
  tv2.ensure();

  // 1. Favorites sorted first ("cozy"), custom mood rendered with sparkle, + Create mood appended
  const moodBtns = [...srch.state.root.querySelectorAll('[data-act="mood"]')];
  assert.equal(moodBtns[0].dataset.moodId, "cozy");
  assert.ok(moodBtns[0].querySelector(".vera-tv2-mood-fav"));
  const cBtn = srch.state.root.querySelector('[data-mood-id="c_1"]');
  assert.ok(cBtn && cBtn.classList.contains("is-custom"));
  assert.ok(cBtn.querySelector(".vera-tv2-mood-spark"));
  const createBtn = srch.state.root.querySelector('[data-k="smo-create"]');
  assert.ok(createBtn);

  // 2. Clicking custom mood opens Browse with full recipe
  cBtn.click();
  assert.equal(openedSpecs.length, 1);
  assert.equal(openedSpecs[0].id, "c_1");
  assert.equal(openedSpecs[0].type, "series");
  assert.deepEqual(JSON.parse(JSON.stringify(openedSpecs[0].anyGenres)), [878, 10402]);
  assert.deepEqual(JSON.parse(JSON.stringify(openedSpecs[0].keywords)), [9882]);

  // 3. Hold-OK on custom mood: Favorite, Pin, Delete + Undo
  cBtn.dispatchEvent({ type: "contextmenu", preventDefault() {}, stopPropagation() {} });
  let sheet = doc.querySelector(".vera-tv2-hold .vera-tv2-sheet");
  assert.ok(sheet);
  assert.deepEqual([...sheet.querySelectorAll("[data-mood-act]")].map((b) => b.dataset.moodAct), ["favorite", "pin", "delete"]);
  sheet.querySelector('[data-mood-act="pin"]').click();
  assert.deepEqual(pinnedHome, ["c_1"]);
  assert.equal(doc.querySelector(".vera-tv2-toast").textContent, "Pinned to Home");

  srch.state.root.querySelector('[data-mood-id="c_1"]').dispatchEvent({ type: "contextmenu", preventDefault() {}, stopPropagation() {} });
  doc.querySelector('.vera-tv2-hold [data-mood-act="delete"]').click();
  assert.equal(srch.state.root.querySelector('[data-mood-id="c_1"]'), null);
  const undoModal = doc.querySelector(".vera-tv2-modal.vera-tv2-undo");
  assert.ok(undoModal);
  undoModal.querySelector('[data-act="undo"]').click();
  assert.ok(srch.state.root.querySelector('[data-mood-id="c_1"]'), "Undo restores custom mood in Search");

  // 4. + Create mood fallback modal (when home module isn't loaded)
  srch.state.root.querySelector('[data-k="smo-create"]').click();
  const cmModal = doc.querySelector(".vera-tv2-modal.vera-tv2-cm");
  assert.ok(cmModal);
  cmModal.querySelector('[data-k="cm-k-h"]').click();
  cmModal.querySelector('[data-k="cm-k-e"]').click();
  cmModal.querySelector('[data-k="cm-k-i"]').click();
  cmModal.querySelector('[data-k="cm-k-s"]').click();
  cmModal.querySelector('[data-k="cm-k-t"]').click();
  cmModal.querySelector('[data-k="cm-t-movie"]').click();
  cmModal.querySelector('[data-k="cm-create"]').click();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(tv2.hasModal(), false);
  assert.equal(doc.querySelector(".vera-tv2-toast").textContent, "Created Midnight Heist");
  assert.equal(openedSpecs[openedSpecs.length - 1].id, "c_created");
  srch.teardown();
});

test("TV2 Search Native Voice (#5): veraVoiceSearch priority, success, cancel restore, unavailable fallback & stale guard", async () => {
  let voiceMode = "success";
  let voicePrompts = [];
  let resolveSlowVoice = null;
  let srStarted = 0;
  let searchQueries = [];
  let viewer = { id: "v1", name: "Alex" };
  let useSR = false;

  class MockSR {
    start() { srStarted++; }
    abort() {}
  }

  const { sandbox, doc } = bootTv2Modules(["vera/tv2/search.js"], {
    hash: "#/search",
    settings: { tmdbKey: "key123" },
    api: {
      veraVoiceSearch(prompt) {
        voicePrompts.push(prompt);
        if (voiceMode === "success") return Promise.resolve({ text: "Severance" });
        if (voiceMode === "cancelled") return Promise.resolve({ error: "cancelled" });
        if (voiceMode === "unavailable") return Promise.resolve({ error: "unavailable" });
        if (voiceMode === "slow") return new Promise((r) => { resolveSlowVoice = r; });
        return Promise.resolve({ text: "" });
      },
      voiceSearch() {
        throw new Error("legacy voiceSearch should not run when veraVoiceSearch exists");
      },
    },
    globals: {
      viewers: { current: () => viewer },
      veraSearch: {
        async get(_path, params) {
          searchQueries.push(params.query);
          return { results: [{ media_type: "tv", id: 1, name: params.query, popularity: 50, vote_average: 8.7 }] };
        },
        async resolveImdb() { return "tt11280740"; },
      },
    },
  });
  Object.defineProperty(sandbox.window, "SpeechRecognition", {
    get: () => (useSR ? MockSR : undefined),
    configurable: true,
  });

  const tv2 = sandbox.VERA_TV2;
  const srch = tv2.get("search");
  tv2.ensure();

  const voiceBtn = srch.state.root.querySelector('[data-k="k-voice"]');

  // 1. Success path: shows "Listening on your TV…", passes prompt, sets state.q, triggers search, closes modal
  voiceBtn.click();
  assert.equal(doc.querySelector(".vera-tv2-voice-status .vtxt").textContent, "Listening on your TV…");
  assert.equal(voicePrompts[0], "Search films, series, or people");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(tv2.hasModal(), false);
  assert.equal(srch.state.q, "Severance");
  assert.equal(searchQueries.includes("Severance"), true);
  assert.equal(doc.activeElement, voiceBtn);

  // 2. Cancel path: closes quietly and restores focus to [data-k="k-voice"] without changing state.q
  voiceMode = "cancelled";
  voiceBtn.click();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(tv2.hasModal(), false);
  assert.equal(srch.state.q, "Severance", "cancel leaves existing query untouched");
  assert.equal(doc.activeElement, voiceBtn);

  // 3. Unavailable without Web Speech API -> shows TV unavailable message
  voiceMode = "unavailable";
  useSR = false;
  voiceBtn.click();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(tv2.hasModal(), true);
  assert.equal(doc.querySelector(".vera-tv2-voice-status .vtxt").textContent, "Voice search isn't available on this TV");
  tv2.closeTopModal();

  // 4. Unavailable WITH Web Speech API -> falls back to SpeechRecognition
  useSR = true;
  voiceBtn.click();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(srStarted, 1, "fell back to Web Speech API");
  tv2.closeTopModal();

  // 5. Viewer switch while veraVoiceSearch is pending ignores late text
  voiceMode = "slow";
  voiceBtn.click();
  viewer = { id: "v2", name: "Other" };
  resolveSlowVoice({ text: "Late Query" });
  await new Promise((r) => setTimeout(r, 15));
  assert.notEqual(srch.state.q, "Late Query", "stale voice result ignored after viewer switch");
  tv2.closeAllModals();
  srch.teardown();
});

test("TV2 Core + Search + Browse: profile switch invalidates mounted screens and modal traps Tab", async () => {
  let viewer = { id: "v1", name: "Adult", kids: false };
  let browseCalls = 0;
  let searchCalls = 0;
  const { sandbox, doc, setHash, dispatchWindowKey } = bootTv2Modules(["vera/tv2/search.js", "vera/tv2/browse.js"], {
    hash: "#/search",
    settings: { tmdbKey: "key123" },
    globals: {
      viewers: { current: () => viewer },
      veraMood: { BUILTIN_MOODS: [
        { id: "feelgood", name: "Feel-good", kidsSafe: true, genres: [35] },
        { id: "scary", name: "Scary", kidsSafe: false, genres: [27] },
      ] },
      veraSearch: {
        moodsState: () => ({ viewer: viewer.id, custom: [], favorites: [], pinnedHome: [] }),
        async get() {
          searchCalls++;
          return { results: [{ media_type: "movie", id: searchCalls, title: `Res ${viewer.id}`, popularity: 10, vote_average: 7 }] };
        },
        async resolveImdb(_m, id) { return `tt${id}`; },
        async browse() {
          browseCalls++;
          return { items: [{ id: `ttb${browseCalls}`, type: "movie", name: `Item ${viewer.id}` }], more: false, total: 1 };
        },
      },
    },
  });

  const tv2 = sandbox.VERA_TV2;
  const srch = tv2.get("search");
  const browse = tv2.get("browse");
  tv2.ensure();

  // Search mounted with v1 query -> switch to v2 invalidates stale results AND clears adult query (no query leak into Kids)
  srch.state.q = "matrix";
  await srch._test.runSearch("matrix");
  assert.equal(srch.state.results[0].name, "Res v1");
  viewer = { id: "v2", name: "Kid", kids: true };
  srch.ensure();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(srch.state.q, "", "Switching profile clears previous viewer's search query");
  assert.equal(srch.state.results.length, 0, "Stale v1 results cleared on switch");
  srch.state.q = "paddington";
  await srch._test.runSearch("paddington");
  assert.equal(srch.state.results[0].name, "Res v2", "Search queries cleanly under new viewer");

  // Browse mounted on non-kids mood -> switch to kids profile resets mood and reloads
  viewer = { id: "v1", name: "Adult", kids: false };
  setHash("#/discover");
  browse.open({ kind: "mood", id: "scary", name: "Scary", genres: [27] });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(browse.state.context.name, "Scary");
  viewer = { id: "v2", name: "Kid", kids: true };
  browse.ensure();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(browse.state.context, null, "non-kids mood cleared on switch to kids profile");
  assert.equal(browse.state.items[0].name, "Item v2");

  // Modal Tab / Shift+Tab wraps inside sheet without escaping
  const m = tv2.openModal({
    kind: "center",
    html: '<button id="b1">One</button><button id="b2">Two</button>',
  });
  const b1 = m.sheet.querySelector("#b1");
  const b2 = m.sheet.querySelector("#b2");
  b2.focus();
  let prevented = false;
  dispatchWindowKey({ type: "keydown", key: "Tab", shiftKey: false, preventDefault() { prevented = true; }, stopPropagation() {} });
  assert.equal(prevented, true);
  assert.equal(doc.activeElement, b1, "Tab wraps from last modal button to first");
  dispatchWindowKey({ type: "keydown", key: "Tab", shiftKey: true, preventDefault() {}, stopPropagation() {} });
  assert.equal(doc.activeElement, b2, "Shift+Tab wraps from first modal button to last");
  tv2.closeAllModals();
  browse.teardown();
  srch.teardown();
});

test("TV2 Search M3A: multi-addon discovery, legacy extras, URL builder, REV 121 AI filter, pool & enrich/marks", async () => {
  const fetchedUrls = [];
  let maxOrdinaryConcurrent = 0;
  let curOrdinaryConcurrent = 0;
  let aiStartedWhilePoolFull = false;
  const enrichCalls = [];
  const marksCalls = [];

  const addons = [
    {
      transportUrl: "https://addon.example/cfg/abc/manifest.json?token=1#frag",
      manifest: {
        id: "addon.one",
        name: "Addon One",
        catalogs: [
          { id: "movies", type: "movie", name: "Movies", extra: [{ name: "search", isRequired: true }] },
          { id: "needs.genre", type: "movie", name: "Blocked", extra: [{ name: "search" }, { name: "genre", isRequired: true }] },
          { id: "gemini.search", type: "other", name: "AI Search", extra: [{ name: "search", isRequired: true }] },
        ],
      },
    },
    {
      transportUrl: "https://legacy.example/manifest.json",
      manifest: {
        id: "addon.legacy",
        name: "Legacy & Anime",
        catalogs: [
          { id: "series", type: "series", name: "Legacy Series", extraSupported: ["search", "skip"], extraRequired: ["search"] },
        ],
      },
    },
  ];

  const { sandbox } = bootTv2Modules(["vera/tv2/search.js"], {
    hash: "#/search",
    settings: { tmdbKey: "tmdb_ok", searchAi: false },
    globals: {
      viewers: { current: () => ({ id: "v1", name: "Alex" }) },
      core: () => ({
        getState: async (field) => (field === "ctx" ? { profile: { addons } } : null),
      }),
      fetch: async (url) => {
        fetchedUrls.push(url);
        if (url.includes("addon.example/cfg/abc/catalog/movie/movies/")) {
          return {
            ok: true,
            json: async () => ({
              metas: [
                { id: "tt31076325", type: "series", name: "Frieren", releaseInfo: "2023" },
                { id: "tt22248376", type: "series", name: "Frieren: Beyond Journey&#39;s End", releaseInfo: "2023-2026", genres: ["Anime", "Fantasy"] },
              ],
            }),
          };
        }
        if (url.includes("legacy.example/catalog/series/series/")) {
          // HTTP 200 with omitted metas -> Ready with 0 items (NOT an error)
          return { ok: true, json: async () => ({}) };
        }
        return { ok: false, status: 500 };
      },
      veraSearch: {
        async get() {
          return {
            results: [
              { media_type: "person", id: 9, name: "Keiichiro Saito", known_for_department: "Directing" },
              { media_type: "movie", id: 999, title: "Should Not Appear In Addon Results", popularity: 90, vote_average: 8 },
            ],
          };
        },
        async marks(ids) {
          marksCalls.push(ids);
          return { marks: { tt22248376: { watched: true, inList: true } } };
        },
        async enrich(items, token) {
          enrichCalls.push({ items, token });
          return {
            tmdb: true,
            details: {
              tt31076325: null,
              tt22248376: { votes: 1500, popularity: 62.4, rating: 8.9, anime: true, genres: ["Animation", "Fantasy"] },
            },
            failed: 0,
            late: 0,
            superseded: false,
          };
        },
      },
    },
  });

  const tv2 = sandbox.VERA_TV2;
  const srch = tv2.get("search");
  tv2.ensure();

  // 1. URL builder preserves path prefix & query params, strips /manifest.json & #frag, rejects non-HTTP(S)
  assert.equal(
    srch._test.buildCatalogSearchUrl("https://addon.example/cfg/abc/manifest.json?token=1#frag", "movie", "movies", "dune part 2"),
    "https://addon.example/cfg/abc/catalog/movie/movies/search=dune%20part%202.json?token=1"
  );
  assert.equal(srch._test.buildCatalogSearchUrl("javascript:alert(1)", "movie", "top", "x"), null);
  assert.equal(srch._test.buildCatalogSearchUrl("file:///etc/passwd", "movie", "top", "x"), null);

  const plain = (v) => JSON.parse(JSON.stringify(v));

  // 2. REV 121 AI filtering: drops AI unless searchAi === true or AI catalogs are all there is; caps at 20
  const filtered = srch._test.discoverSearchCatalogs(addons, false);
  assert.deepEqual(plain(filtered.map((r) => r.catalog.id)), ["movies", "series"]);
  const withAi = srch._test.discoverSearchCatalogs(addons, true);
  assert.deepEqual(plain(withAi.map((r) => r.catalog.id)), ["movies", "gemini.search", "series"]);
  const aiOnly = srch._test.discoverSearchCatalogs([{
    transportUrl: "https://ai.example/manifest.json",
    manifest: { id: "ai", name: "AI", catalogs: [{ id: "gemini.search", type: "other", name: "AI Search", extra: [{ name: "search" }] }] },
  }], false);
  assert.deepEqual(plain(aiOnly.map((r) => r.catalog.id)), ["gemini.search"]);

  // 3. Multi-addon search runs, decodes HTML entities, enriches via veraSearch.enrich (re-ranking Frieren), marks watched
  srch.state.q = "frieren";
  await srch._test.runSearch("frieren");
  const rightHtml = srch.state.root.querySelector(".vera-tv2-sr-right").innerHTML;
  assert.equal(fetchedUrls.length, 2, "only the 2 non-AI searchable catalogs queried; TMDB synthetic & Cinemeta skipped");
  assert.equal(srch.state.people.length, 1);
  assert.equal(srch.state.people[0].name, "Keiichiro Saito");
  assert.equal(srch.state.failedAddons.length, 0, "HTTP 200 omitted metas is Ready, not an error");
  assert.equal(enrichCalls.length, 1);
  assert.equal(marksCalls.length, 1);
  // Well-known Frieren series passes little-known exact short; no false Top Result
  assert.equal(srch.state.results[0].id, "tt22248376");
  assert.equal(srch.state.results[0].name, "Frieren: Beyond Journey's End");
  assert.equal(srch.state.results[0].watched, true);
  assert.equal(srch.state.top, null, "little-known exact match must not take Top Result when well-known match exists");
  assert.equal(srch.state.root.querySelector('[data-k="stop"]'), null);
  assert.ok(rightHtml.includes("ANIME"), "ANIME badge rendered");
  assert.ok(srch.state.root.querySelector(".vera-tv2-gp .tk"), "watched check badge rendered");
  srch.teardown();

  // 4. 6-permit pool for ordinary catalogs, retained AI catalog runs outside the pool
  const manyAddons = [{
    transportUrl: "https://pool.example/manifest.json",
    manifest: {
      id: "pool",
      name: "Pool",
      catalogs: [
        ...Array.from({ length: 8 }, (_, i) => ({ id: `cat${i}`, type: "movie", name: `Cat ${i}`, extra: [{ name: "search" }] })),
        { id: "gemini.search", type: "other", name: "AI Search", extra: [{ name: "search" }] },
      ],
    },
  }];
  const resolvers = [];
  const boot2 = bootTv2Modules(["vera/tv2/search.js"], {
    hash: "#/search",
    settings: { tmdbKey: "", searchAi: true },
    globals: {
      viewers: { current: () => ({ id: "v1", name: "Alex" }) },
      core: () => ({ getState: async () => ({ profile: { addons: manyAddons } }) }),
      fetch: (url) => new Promise((resolve) => {
        const isAi = url.includes("gemini.search");
        if (isAi) {
          if (curOrdinaryConcurrent === 6) aiStartedWhilePoolFull = true;
        } else {
          curOrdinaryConcurrent += 1;
          if (curOrdinaryConcurrent > maxOrdinaryConcurrent) maxOrdinaryConcurrent = curOrdinaryConcurrent;
        }
        resolvers.push(() => {
          if (!isAi) curOrdinaryConcurrent -= 1;
          resolve({ ok: true, json: async () => ({ metas: [] }) });
        });
      }),
    },
  });
  const srch2 = boot2.sandbox.VERA_TV2.get("search");
  boot2.sandbox.VERA_TV2.ensure();
  srch2.state.q = "test";
  const pPool = srch2._test.runSearch("test");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(maxOrdinaryConcurrent, 6, "ordinary catalogs bounded to 6 permits");
  assert.equal(aiStartedWhilePoolFull, true, "AI catalog runs outside the 6-permit pool");
  while (resolvers.length) {
    const batch = resolvers.splice(0, resolvers.length);
    batch.forEach((fn) => fn());
    await new Promise((r) => setTimeout(r, 5));
  }
  await pPool;
  srch2.teardown();
});

test("TV2 Search M3A: SEARCH_LATE_MS, kids veraKeep undecided hold, sanitized notices, noneAnswered & noneMatch", async () => {
  let resolveSlow = null;
  let retryCount = 0;
  let allFail = false;

  const addons = [
    {
      transportUrl: "https://fast.example/manifest.json",
      manifest: { id: "fast", name: "Fast Addon", catalogs: [{ id: "m", type: "movie", name: "Fast", extra: [{ name: "search" }] }] },
    },
    {
      transportUrl: "https://slow.example/manifest.json",
      manifest: { id: "slow", name: "Slow Addon", catalogs: [{ id: "s", type: "series", name: "Slow", extra: [{ name: "search" }] }] },
    },
    {
      transportUrl: "https://bad.example/manifest.json",
      manifest: { id: "bad", name: "https://secret.token/evil?k=12345678901234567890", catalogs: [{ id: "b", type: "movie", name: "Bad", extra: [{ name: "search" }] }] },
    },
  ];

  const { sandbox } = bootTv2Modules(["vera/tv2/search.js"], {
    hash: "#/search",
    settings: { tmdbKey: "" },
    globals: {
      viewers: { current: () => ({ id: "v1", name: "Alex" }) },
      core: () => ({ getState: async () => ({ profile: { addons } }) }),
      fetch: (url) => {
        if (allFail) {
          retryCount += 1;
          return Promise.resolve({ ok: false, status: 503 });
        }
        if (url.includes("fast.example")) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              metas: [
                { id: "err:1", type: "movie", name: "⚠ Rate limited" },
                { id: "tt10", type: "movie", name: "Dune: Part Two", year: "2024" },
              ],
            }),
          });
        }
        if (url.includes("bad.example")) {
          return Promise.resolve({ ok: false, status: 500 });
        }
        return new Promise((r) => { resolveSlow = r; });
      },
    },
  });

  const tv2 = sandbox.VERA_TV2;
  const srch = tv2.get("search");
  tv2.ensure();
  srch.state.lateMs = 25;
  srch.state.q = "dune";
  const p = srch._test.runSearch("dune");

  // Wait past lateMs (25ms) while slow.example is still pending
  await new Promise((r) => setTimeout(r, 45));
  const rightBox = srch.state.root.querySelector(".vera-tv2-sr-right");
  assert.equal(srch.state.waiting, false, "SEARCH_LATE_MS unblocks waiting once fast addon answered");
  assert.equal(srch.state.latePending, true);
  assert.equal(srch.state.results.length, 1, "⚠ notice stripped from results");
  assert.equal(srch.state.top, null, "non-exact 'dune' with only 'Dune: Part Two' has no Top Result");
  assert.ok(rightBox.innerHTML.includes("Still searching…"), "Still searching… footer shown while late row is in flight");
  assert.match(rightBox.innerHTML, /addons couldn(?:'|&#39;)t search/, "partial-failure notice rendered");
  assert.ok(!rightBox.innerHTML.includes("secret.token"), "unsanitized addon name never leaks into UI");
  assert.ok(rightBox.innerHTML.includes("an addon"), "unsafe addon name sanitized to 'an addon'");

  resolveSlow({ ok: true, json: async () => ({ metas: [{ id: "tt99", type: "series", name: "Dune: Prophecy", year: "2024" }] }) });
  await p;
  assert.equal(srch.state.latePending, false);
  assert.equal(srch.state.results.length, 2);
  assert.ok(!rightBox.innerHTML.includes("Still searching…"));

  // noneMatch banner when addons only returned unrelated titles
  srch.state.q = "zzzznonexistent";
  const p2 = srch._test.runSearch("zzzznonexistent");
  await new Promise((r) => setTimeout(r, 5));
  resolveSlow({ ok: true, json: async () => ({ metas: [] }) });
  await p2;
  assert.equal(srch.state.noneMatch, true);
  assert.ok(rightBox.innerHTML.includes("No titles called “zzzznonexistent”"));
  assert.ok(rightBox.innerHTML.includes("Other results from your addons"));

  // noneAnswered when all installed addons error -> "Couldn't reach your addons" + focusable sretry
  allFail = true;
  retryCount = 0;
  srch.state.q = "offline";
  await srch._test.runSearch("offline");
  assert.equal(srch.state.noneAnswered, true);
  assert.ok(rightBox.innerHTML.includes("Couldn't reach your addons"));
  const retryBtn = srch.state.root.querySelector('[data-k="sretry"]');
  assert.ok(retryBtn, "focusable Try again button data-k=sretry rendered");
  const countBefore = retryCount;
  retryBtn.click();
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(retryCount > countBefore, "clicking Try again re-runs search");
  srch.teardown();

  // Kids undecided verdict hold: row with verdict === null stays Loading until late
  let kidVerdict = null;
  const bootKids = bootTv2Modules(["vera/tv2/search.js"], {
    hash: "#/search",
    settings: { tmdbKey: "" },
    globals: {
      viewers: { current: () => ({ id: "vkid", name: "Kid", kids: true }) },
      core: () => ({
        getState: async () => ({
          profile: {
            addons: [{
              transportUrl: "https://kids.example/manifest.json",
              manifest: { id: "k", name: "Kids", catalogs: [{ id: "m", type: "movie", name: "M", extra: [{ name: "search" }] }] },
            }],
          },
        }),
      }),
      restrict: {
        kidsAge: () => 7,
        isHidden: () => false,
        isAllowed: () => false,
        verdict: () => kidVerdict,
      },
      api: {
        phone: {
          // Returns empty while verdict is still null (simulating undecided check)
          veraKeep: async (items) => (kidVerdict === true ? items : []),
        },
      },
      fetch: async () => ({ ok: true, json: async () => ({ metas: [{ id: "tt7", type: "movie", name: "Paddington" }] }) }),
    },
  });
  const srchKids = bootKids.sandbox.VERA_TV2.get("search");
  bootKids.sandbox.VERA_TV2.ensure();
  srchKids.state.lateMs = 60;
  srchKids.state.q = "paddington";
  await srchKids._test.runSearch("paddington");
  assert.equal(srchKids.state.waiting, true, "undecided kids row stays Loading before SEARCH_LATE_MS");
  assert.ok(srchKids.state.root.querySelector(".vera-tv2-sr-right").innerHTML.includes("Searching for “paddington”"));
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(srchKids.state.waiting, false, "row stops blocking once SEARCH_LATE_MS marks it late");
  srchKids.teardown();
});

// AdultSafetySpec.lean section 13
test("TV2 Search and Browse: titles their addon marks adult are cards only with 18+ on", async () => {
  const metas = [
    { id: "tt1", type: "movie", name: "Plain" },
    { id: "tt2", type: "movie", name: "Plain flag", adult: true },
    { id: "tt3", type: "movie", name: "Plain hint", behaviorHints: { adult: true } },
    { id: "tt4", type: "movie", name: "Plain cert", certification: "XXX" },
    { id: "tt5", type: "movie", name: "Plain genre", genres: ["Adult"], links: [{ category: "Genres", name: "Drama" }] },
  ];
  // (with the plugin's own list filter, and on Search's own rules when that isn't there)
  for (const [on, phone] of [[false, true], [true, true], [false, false], [true, false]]) {
    const wanted = on ? ["tt1", "tt2", "tt3", "tt4", "tt5"] : ["tt1"];
    const { sandbox } = bootTv2Modules(["vera/tv2/search.js"], {
      hash: "#/search",
      globals: {
        viewers: { current: () => ({ id: "v1", name: "V" }) },
        core: () => ({
          getState: async () => ({ profile: { addons: [{
            transportUrl: "https://cat.example/manifest.json",
            manifest: { id: "cat", name: "Cat", catalogs: [{ id: "m", type: "movie", name: "M", extra: [{ name: "search" }] }] },
          }] } }),
        }),
        // (as veraKeep does: vera/phone/controls-bridge.js)
        api: { phone: phone ? { veraKeep: async (items) => items.filter((x) => on || !veraAdultTitleMarked(x)) } : {} },
        veraSearch: { allowAdult: () => on },
        fetch: async () => ({ ok: true, json: async () => ({ metas }) }),
      },
    });
    const search = sandbox.VERA_TV2.get("search");
    sandbox.VERA_TV2.ensure();
    search.state.q = "plain";
    await search._test.runSearch("plain");
    const shown = search.state.rows.flatMap((r) => r.items.map((t) => t.id));
    assert.deepEqual([...new Set(shown)].sort(), wanted);
    search.teardown();

    const b = bootTv2Modules(["vera/tv2/browse.js"], { hash: "#/discover", globals: { veraSearch: { allowAdult: () => on } } });
    const browse = b.sandbox.VERA_TV2.get("browse");
    const items = metas.map((m) => ({ id: m.id, type: m.type, name: m.name, genres: [], raw: m }));
    assert.deepEqual(Array.from(browse._test.filterLocalItems(items), (x) => x.id).sort(), wanted);
  }
});

test("TV2 Search and Browse: switching 18+ asks again for what's on screen, and closes or clears nothing", async () => {
  let on = true;
  const metas = [{ id: "tt1", type: "movie", name: "Plain" }, { id: "tt2", type: "movie", name: "Plain flag", adult: true }];
  const boot = (file, hash, globals) => bootTv2Modules([file], { hash, globals: { veraSearch: { allowAdult: () => on, ...globals.veraSearch }, viewers: { current: () => ({ id: "v1", name: "V" }) }, ...globals.rest } });
  const s = boot("vera/tv2/search.js", "#/search", { rest: {
    core: () => ({
      getState: async () => ({ profile: { addons: [{
        transportUrl: "https://cat.example/manifest.json",
        manifest: { id: "cat", name: "Cat", catalogs: [{ id: "m", type: "movie", name: "M", extra: [{ name: "search" }] }] },
      }] } }),
    }),
    api: { phone: {} },
    fetch: async () => ({ ok: true, json: async () => ({ metas }) }),
  } });
  const tv2 = s.sandbox.VERA_TV2;
  const search = tv2.get("search");
  const ids = () => [...new Set(search.state.rows.flatMap((r) => r.items.map((t) => t.id)))].sort();
  const settled = () => new Promise((r) => setTimeout(r, 30));
  tv2.ensure();
  search.state.q = "plain";
  await search._test.runSearch("plain");
  assert.deepEqual(ids(), ["tt1", "tt2"]);
  let closed = 0;
  const closeAll = tv2.closeAllModals;
  tv2.closeAllModals = (...a) => { closed += 1; return closeAll(...a); };
  on = false;
  search.ensure();
  assert.deepEqual(ids(), [], "gone at once");
  await settled();
  assert.deepEqual(ids(), ["tt1"]);
  assert.equal(search.state.q, "plain");
  assert.equal(closed, 0, "the switch is in a sheet over Search");
  // switched while another screen was open
  s.setHash("#/");
  search.ensure();
  on = true;
  s.setHash("#/search");
  search.ensure();
  await settled();
  assert.deepEqual(ids(), ["tt1", "tt2"]);
  search.teardown();

  on = true;
  const b = boot("vera/tv2/browse.js", "#/discover", { rest: {} });
  const browse = b.sandbox.VERA_TV2.get("browse");
  browse.ensure();
  await settled();
  const card = { id: "tt2", type: "movie", name: "Plain flag", genres: [] };
  browse.state.items = [card];
  browse.ensure();
  assert.equal(browse.state.items.length, 1);
  on = false;
  browse.ensure();
  assert.equal(browse.state.items.length, 0);
  browse.state.items = [card];
  b.setHash("#/");
  browse.ensure();
  on = true;
  b.setHash("#/discover");
  browse.ensure();
  assert.equal(browse.state.items.length, 0);
  browse.teardown();
});

test("TV2 Search on a Kids profile: a marked title is neither looked up nor waited for", async () => {
  const asked = [];
  const { sandbox } = bootTv2Modules(["vera/tv2/search.js"], {
    hash: "#/search",
    globals: {
      viewers: { current: () => ({ id: "k", name: "Kid", kids: true }) },
      core: () => ({ getState: async () => ({ profile: { addons: [{
        transportUrl: "https://cat.example/manifest.json",
        manifest: { id: "cat", name: "Cat", catalogs: [{ id: "m", type: "movie", name: "M", extra: [{ name: "search" }] }] },
      }] } }) }),
      restrict: { kidsAge: () => 7, isHidden: () => false, isAllowed: () => false, verdict: (t, id) => (id === "tt1" ? true : null), decide: async (t, id) => { asked.push(id); return true; } },
      api: { phone: {} },
      fetch: async () => ({ ok: true, json: async () => ({ metas: [{ id: "tt1", type: "movie", name: "Plain" }, { id: "tt2", type: "movie", name: "Plain flag", adult: true }] }) }),
    },
  });
  const search = sandbox.VERA_TV2.get("search");
  sandbox.VERA_TV2.ensure();
  search.state.q = "plain";
  await search._test.runSearch("plain");
  assert.deepEqual(asked, []);
  assert.deepEqual(Array.from(search.state.rows, (r) => [r.undecided, r.items.map((x) => x.id).join()]), [[false, "tt1"]]);
  assert.equal(search._test.hasUndecidedKidsVerdict([{ id: "tt3", type: "movie" }]), true);
  search.teardown();
});

test("TV2 Search M3A: __dxbiTv.rankSearch bridge parity, Top Result exclusion, streaming focus stability & Hold-OK", async () => {
  let bridgeCalls = 0;
  let bridgeMode = "mirror";
  const watchedCalls = [];
  const listCalls = [];
  const hiddenCalls = [];

  const addons = [{
    transportUrl: "https://cat.example/manifest.json",
    manifest: { id: "cat", name: "Cat", catalogs: [{ id: "m", type: "movie", name: "M", extra: [{ name: "search" }] }] },
  }];

  const { sandbox, doc } = bootTv2Modules(["vera/tv2/search.js"], {
    hash: "#/search",
    settings: { tmdbKey: "" },
    window: {
      __dxbiTv: {
        rankSearch(query, payload) {
          bridgeCalls += 1;
          if (bridgeMode === "throw") throw new Error("bridge boom");
          if (bridgeMode === "null") return null;
          // Mirror exact fallback output to confirm bridge consumption & re-hydration
          return sandbox.VERA_TV2.get("search")._test.rankResultsFallback(query, payload);
        },
      },
    },
    globals: {
      viewers: { current: () => ({ id: "v1", name: "Alex" }) },
      core: () => ({ getState: async () => ({ profile: { addons } }) }),
      restrict: {
        isHidden: () => false,
        toggleHidden: (info) => hiddenCalls.push(info),
      },
      veraSearch: {
        async watched(item, val, vid) {
          watchedCalls.push({ item, val, vid });
          return { direct: true };
        },
        async list(item, val, vid) {
          listCalls.push({ item, val, vid });
          return { ok: true };
        },
      },
      fetch: async () => ({
        ok: true,
        json: async () => ({
          metas: [
            { id: "tt1", type: "movie", name: "Dune", year: "2021", imdbRating: "8.0", poster: "https://img/1.jpg" },
            { id: "tt2", type: "movie", name: "Dune: Part Two", year: "2024", imdbRating: "8.5", poster: "https://img/2.jpg" },
            { id: "tt3", type: "series", name: "Dune: Prophecy", year: "2024", poster: "https://img/3.jpg" },
          ],
        }),
      }),
    },
  });

  const tv2 = sandbox.VERA_TV2;
  const srch = tv2.get("search");
  tv2.ensure();

  // 1. Bridge invoked, Top Result rendered as data-k="stop" and excluded from grid, total count = 3
  srch.state.q = "dune";
  await srch._test.runSearch("dune");
  const rightBox = srch.state.root.querySelector(".vera-tv2-sr-right");
  assert.ok(bridgeCalls >= 1, "window.__dxbiTv.rankSearch bridge called");
  assert.equal(srch.state.top.id, "tt1");
  const topEl = srch.state.root.querySelector('[data-k="stop"]');
  assert.ok(topEl, "Top Result hero card rendered");
  const gridCards = srch.state.root.querySelectorAll(".vera-tv2-sr-grid .vera-tv2-gp");
  assert.equal(gridCards.length, 2, "Top Result excluded from 4-col grid");
  assert.ok(rightBox.innerHTML.includes("3 titles · Best match"), "heading count reflects full rankResult.rows.length");
  assert.ok(rightBox.innerHTML.includes("SERIES"), "SERIES media badge rendered");

  // 2. Parity check: fallback when bridge throws or returns null produces identical ranking
  const plain = (v) => JSON.parse(JSON.stringify(v));
  const sampleRows = srch.state.rows;
  const viaBridge = srch._test.rankSearch("dune", sampleRows, {});
  bridgeMode = "throw";
  const viaThrowFallback = srch._test.rankSearch("dune", sampleRows, {});
  bridgeMode = "null";
  const viaNullFallback = srch._test.rankSearch("dune", sampleRows, {});
  assert.deepEqual(plain(viaThrowFallback.rows.map((x) => x.id)), plain(viaBridge.rows.map((x) => x.id)));
  assert.deepEqual(plain(viaNullFallback.rows.map((x) => x.id)), plain(viaBridge.rows.map((x) => x.id)));
  assert.equal(viaThrowFallback.top.id, viaBridge.top.id);
  bridgeMode = "mirror";

  // 3. Streaming focus stability during renderRight(): preserves focus & box.scrollTop with preventScroll: true
  const secondGridCard = srch.state.root.querySelector('[data-k="sr-1"]');
  secondGridCard.focus();
  rightBox.scrollTop = 140;
  srch._test.renderRight();
  assert.equal(doc.activeElement.dataset.k, "sr-1", "focus restored to exact remembered key");
  assert.deepEqual(plain(doc.activeElement._lastFocusOpts), { preventScroll: true });
  assert.equal(rightBox.scrollTop, 140, "scrollTop preserved on same-query streaming re-render");

  // Streaming rerank follows exact title identity even when its grid slot changes
  const origResults = [...srch.state.results];
  srch.state.results = [srch.state.top, origResults[2], origResults[1]];
  srch._test.renderRight();
  assert.equal(doc.activeElement.dataset.titleKey, "series:tt3", "focus follows exact title across rerank");
  assert.equal(doc.activeElement.dataset.k, "sr-0", "focus moves with tt3 from sr-1 to sr-0");
  srch.state.results = origResults;

  // Fallback to same data-row when remembered title disappears
  srch.state.mem.sres = "sr-99";
  srch.state.mem.sresTitleKey = "movie:gone";
  srch.state.mem.rows.r0 = "sr-0";
  srch._test.renderRight();
  assert.equal(doc.activeElement.dataset.k, "sr-0", "fallback restores focus to first valid item in sres/row");

  // 4. Hold-OK menu on Top Result & grid card: Watch, My List, Not interested, Details
  const liveTop = srch.state.root.querySelector('[data-k="stop"]');
  liveTop.dispatchEvent({ type: "contextmenu", preventDefault() {}, stopPropagation() {} });
  let sheet = doc.querySelector(".vera-tv2-hold .vera-tv2-sheet");
  assert.ok(sheet, "Hold-OK modal opens on Top Result");
  sheet.querySelector('[data-act="watch"]').click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(watchedCalls.length, 1);
  assert.equal(watchedCalls[0].item.id, "tt1");
  assert.equal(srch.state.top.watched, true);
  assert.ok(srch.state.root.querySelector('[data-k="stop"] .tk'), "Top Result shows watched badge");

  // My List on grid card
  srch.state.root.querySelector('[data-k="sr-0"]').dispatchEvent({ type: "contextmenu", preventDefault() {}, stopPropagation() {} });
  doc.querySelector('.vera-tv2-hold [data-act="list"]').click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(listCalls.length, 1);
  assert.equal(listCalls[0].item.id, "tt2");
  assert.equal(srch.state.results.find((x) => x.id === "tt2").inList, true);

  // Not interested hides item and removes it from displayed results
  srch.state.root.querySelector('[data-k="sr-0"]').dispatchEvent({ type: "contextmenu", preventDefault() {}, stopPropagation() {} });
  doc.querySelector('.vera-tv2-hold [data-act="hide"]').click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(hiddenCalls.length, 1);
  assert.equal(hiddenCalls[0].id, "tt2");
  assert.equal(srch.state.results.some((x) => x.id === "tt2"), false);

  srch.teardown();
});

test("TV2 Search Gate 1 fixes: off-screen profile switch clears results, serialized enrich, exact record hydration, and 'The Constructor' fallback", async () => {
  let curViewer = { id: "adult", name: "Alex", kids: 0 };
  let curKidsAge = 0;
  const addons = [
    { transportUrl: "https://a1.example/manifest.json", manifest: { id: "a1", name: "A1", catalogs: [{ id: "m", type: "movie", name: "M", extra: [{ name: "search" }] }] } },
    { transportUrl: "https://a2.example/manifest.json", manifest: { id: "a2", name: "A2", catalogs: [{ id: "m2", type: "movie", name: "M2", extra: [{ name: "search" }] }] } },
  ];
  const enrichResolvers = [];
  const enrichCalls = [];
  let a2Resolve;
  const { sandbox } = bootTv2Modules(["vera/tv2/search.js"], {
    hash: "#/search",
    settings: { tmdbKey: "tmdb_ok" },
    globals: {
      viewers: { current: () => curViewer },
      restrict: { kidsAge: () => curKidsAge, unlocked: false, isHidden: () => false, verdict: () => true },
      core: () => ({ getState: async () => ({ profile: { addons } }) }),
      fetch: async (url) => {
        if (url.includes("a1.example")) {
          return {
            ok: true,
            json: async () => ({
              metas: [
                { id: "tt100", type: "movie", name: "The Constructor", year: "2024", poster: "https://a1/p1.jpg" },
                { id: "tt200", type: "movie", name: "Constructor Wrong Copy", year: "2020", poster: "https://a1/p2.jpg" },
              ],
            }),
          };
        }
        return new Promise((resolve) => {
          a2Resolve = () => resolve({
            ok: true,
            json: async () => ({
              metas: [
                { id: "tt200", type: "movie", name: "The Constructor", year: "2024", poster: "https://a2/exact.jpg" },
                { id: "tt300", type: "movie", name: "Constructor Returns", year: "2025" },
              ],
            }),
          });
        });
      },
      veraSearch: {
        async get() { return { results: [] }; },
        async marks() { return { marks: { tt100: { watched: true } } }; },
        enrich(items, token) {
          enrichCalls.push({ ids: items.map((x) => x.id), token });
          return new Promise((resolve) => enrichResolvers.push(resolve));
        },
      },
    },
  });

  const tv2 = sandbox.VERA_TV2;
  const srch = tv2.get("search");
  tv2.ensure();

  // Exact round-robin record hydration (Medium 6) + "The Constructor" (Low 2)
  const rankedExact = srch._test.rankSearch("the constructor", [
    { key: "a1/m", name: "A1", state: "Ready", items: [
      { id: "tt100", type: "movie", name: "Other Film" },
      { id: "tt200", type: "movie", name: "Wrong Copy", poster: "https://a1/wrong.jpg" },
    ] },
    { key: "a2/m2", name: "A2", state: "Ready", items: [
      { id: "tt200", type: "movie", name: "The Constructor", poster: "https://a2/exact.jpg" },
    ] },
  ], {});
  assert.equal(rankedExact.top.name, "The Constructor", "hydrates exact round-robin record ranked as Top Result");
  assert.equal(rankedExact.top.poster, "https://a2/exact.jpg");

  // Serialized enrichment (Medium 5): late addon fires after lateMs while batch 1 is in flight
  srch.state.lateMs = 20;
  srch.state.q = "the constructor";
  const searchPromise = srch._test.runSearch("the constructor");
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(enrichCalls.length, 1, "first enrichment batch started for a1 items");
  a2Resolve();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(enrichCalls.length, 1, "late addon does not launch overlapping enrichment while batch 1 is in flight");
  enrichResolvers[0]({ details: { tt100: { votes: 500, popularity: 20 }, tt200: { votes: 1000, popularity: 40 } }, superseded: false });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(enrichCalls.length, 2, "follow-up batch runs for newly arrived tt300 after batch 1 completes");
  assert.deepEqual(JSON.parse(JSON.stringify(enrichCalls[1].ids)), ["tt300"]);
  enrichResolvers[1]({ details: { tt300: { votes: 50, popularity: 5 } }, superseded: false });
  await searchPromise;

  // Off-screen profile switch (High 2)
  assert.ok(srch.state.results.length > 0);
  sandbox.location.hash = "#/board";
  srch.ensure();
  assert.equal(srch.state.mounted, false, "unmounted when leaving search");
  curViewer = { id: "kid", name: "Kid", kids: 7 };
  curKidsAge = 7;
  a2Resolve = null;
  sandbox.location.hash = "#/search";
  srch.ensure();
  assert.equal(srch.state.results.length, 0, "cached adult results cleared before rendering kids profile");
  assert.deepEqual(JSON.parse(JSON.stringify(srch.state.marks)), {}, "cached adult marks cleared");
  assert.equal(srch.state.rankResult, null, "rankResult cleared on remount viewer change");
  assert.equal(srch.state.resultsFor, "", "resultsFor cleared on remount viewer change");
  assert.equal(srch.state.notices, 0, "notices cleared on remount viewer change");
  srch.teardown();
});

test("Gate 2 Search fixes: same-id account switch resets state and query, rerank reveals off-screen focused card, partial enrich retries omitted IDs", async () => {
  const sharedSettings = { generation: 1 };
  let curAuth = { id: "acct-a" };
  const storeMap = new Map();
  const mockStore = {
    get(k, fallback) { return storeMap.has(k) ? storeMap.get(k) : fallback; },
    set(k, v) { storeMap.set(k, v); },
  };
  const enrichBatches = [];
  const { sandbox } = bootTv2Modules(["vera/tv2/search.js"], {
    hash: "#/search",
    settings: { veraTvScreens: true, tmdbKey: "TEST_TMDB" },
    globals: {
      sharedSettings,
      cloudSync: { auth: () => curAuth },
      store: mockStore,
      viewers: { current: () => ({ id: "main", name: "Me" }) },
      restrict: { kidsAge: () => 0, unlocked: false, isHidden: () => false, verdict: () => true },
      core: () => ({
        async getState(key) {
          if (key === "ctx") {
            return {
              profile: {
                addons: [
                  {
                    transportUrl: "https://a1.example/manifest.json",
                    manifest: { id: "a1", name: "A1", catalogs: [{ id: "m", type: "movie", extra: [{ name: "search" }] }] },
                  },
                ],
              },
            };
          }
          return null;
        },
      }),
      fetch: async () => ({
        ok: true,
        status: 200,
        async json() {
          return {
            metas: [
              { id: "tt101", type: "movie", name: "Alpha One" },
              { id: "tt202", type: "movie", name: "Alpha Two" },
              { id: "tt303", type: "movie", name: "Alpha Three" },
            ],
          };
        },
      }),
      veraSearch: {
        async get() { return { results: [] }; },
        async marks() { return { marks: { tt101: { watched: true } } }; },
        async enrich(items) {
          const ids = items.map((x) => x.id);
          enrichBatches.push(ids);
          if (enrichBatches.length === 1) {
            // Return tt101 with data, tt202 as explicit null (must NOT retry), omit tt303 (MUST retry once)
            return { details: { tt101: { votes: 500, popularity: 20 }, tt202: null }, late: 1, failed: 0, superseded: false };
          }
          return { details: { tt303: { votes: 900, popularity: 50 } }, late: 0, failed: 0, superseded: false };
        },
      },
    },
  });

  const tv2 = sandbox.VERA_TV2;
  const srch = tv2.get("search");
  tv2.ensure();

  srch.state.q = "alpha";
  await srch._test.runSearch("alpha");
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(enrichBatches.length, 2, "partial enrich retries omitted tt303 while skipping explicit-null tt202");
  assert.deepEqual(JSON.parse(JSON.stringify(enrichBatches[1])), ["tt303"]);

  // Rerank moving focused card out of viewport scrolls rightPane to reveal it
  const rightBox = srch.state.root.querySelector(".vera-tv2-sr-right");
  rightBox._rect = { top: 0, bottom: 400, height: 400, left: 0, right: 800, width: 800 };
  rightBox.scrollTop = 300;
  srch.state.activeZone = "sres";
  srch.state.mem.sresTitleKey = "movie:tt101";
  const origQS = rightBox.querySelector.bind(rightBox);
  rightBox.querySelector = (sel) => {
    const el = origQS(sel);
    if (el && sel.includes("movie:tt101")) {
      el._rect = { top: -120, bottom: -20, height: 100, left: 0, right: 200, width: 200 };
    }
    return el;
  };
  srch._test.renderRight();
  assert.ok(rightBox.scrollTop < 300, "scrolls rightPane up when focused card moves above viewport");

  // Same-id 'main' viewer across account switch (acct-a -> acct-b) clears cached results, marks, AND query on remount
  srch._test.saveRecent("alpha");
  assert.ok(storeMap.has("tv2Recent:acct-a:main"), "live store path persists stable account-scoped tv2Recent key");
  assert.deepEqual(JSON.parse(JSON.stringify(srch._test.readRecent())), ["alpha"]);
  // Restarting on the SAME account (generation resets to 0) keeps recent searches
  sharedSettings.generation = 0;
  assert.deepEqual(JSON.parse(JSON.stringify(srch._test.readRecent())), ["alpha"], "same-account restart at generation 0 preserves recent searches");
  sharedSettings.generation = 1;

  sandbox.location.hash = "#/board";
  srch.ensure();
  curAuth = { id: "acct-b" };
  sharedSettings.generation = 2;
  sandbox.location.hash = "#/search";
  srch.ensure();
  assert.equal(srch.state.q, "", "account switch clears previous account query");
  assert.equal(srch.state.results.length, 0, "account switch with same main viewer clears results");
  assert.deepEqual(JSON.parse(JSON.stringify(srch.state.marks)), {}, "account switch clears marks");
  assert.equal(srch.state.rankResult, null);
  assert.deepEqual(JSON.parse(JSON.stringify(srch._test.readRecent())), [], "live store recent searches isolated per account");
  // Save on acct-b after switching (generation 2), then simulate restart (generation 0) -> recent survives
  srch._test.saveRecent("beta");
  sharedSettings.generation = 0;
  assert.deepEqual(JSON.parse(JSON.stringify(srch._test.readRecent())), ["beta"], "post-switch recent survives app restart at generation 0");

  // Exercise the actual account-switch store-cleanup loop from dxbi.plugin.js against tv2Recent:* keys (cloudSync's
  // storage-phase reset, forgetAccountStorage, which switchAccount runs first)
  const pluginSrc = readFileSync(join(repoRoot, "dxbi.plugin.js"), "utf8");
  const localKeyMatch = pluginSrc.match(/const LOCAL_VIEWER_KEY = (\/[^;]+\/);/);
  assert.ok(localKeyMatch, "LOCAL_VIEWER_KEY defined in dxbi.plugin.js");
  assert.ok(pluginSrc.includes('accountSession.onAccountSwitch("cloudSync", () => cloudSync.forgetAccountStorage(), { phase: "storage" });'), "switchAccount runs the store cleanup first");
  const switchStart = pluginSrc.indexOf("forgetAccountStorage() {");
  const switchLoopEnd = pluginSrc.indexOf("this.dirty.clear();", switchStart);
  assert.ok(switchStart > 0 && switchLoopEnd > switchStart, "account switch store cleanup loop present");
  const cleanupBody = pluginSrc.slice(pluginSrc.indexOf(") {", switchStart) + 3, switchLoopEnd);
  const fakeStoreData = { "tv2Recent:acct-a:main": { t: 100, v: ["alpha"] }, "tv2Recent:anon:main": { t: 100, v: ["anonq"] } };
  const tombstoned = {};
  vm.runInNewContext(
    `const SYNCED = /^__none__$/; const LOCAL_VIEWER_KEY = ${localKeyMatch[1]};\n${cleanupBody}`,
    {
      Date,
      Object,
      store: {
        data: fakeStoreData,
        put(k, v) { tombstoned[k] = v; fakeStoreData[k] = v; },
        markReset(at) { fakeStoreData["vera.accountCleared"] = { t: at, v: at }; },
      },
    },
  );
  assert.ok(tombstoned["tv2Recent:acct-a:main"] && tombstoned["tv2Recent:acct-a:main"].v === undefined, "switchAccount tombstones tv2Recent:* in store.data");
  assert.ok(tombstoned["tv2Recent:anon:main"] && tombstoned["tv2Recent:anon:main"].v === undefined, "switchAccount tombstones anon tv2Recent:* in store.data");
  assert.match(pluginSrc, /lk\.startsWith\("tv2Recent:"\)/, "plugin account cleanup wipes tv2Recent:* localStorage keys");
  srch.teardown();
});

test("TV2 Browse (REV 174 review 4): a pinned studio grid pages on without the key with page 1's genres; a failed later page shows its error and Retry", async () => {
  const calls = [];
  let mode = "ok";
  let hold = null;
  const { sandbox, doc, setHash } = bootTv2Modules(["vera/tv2/browse.js"], {
    hash: "#/discover",
    settings: { tmdbKey: "key123" },
    globals: {
      veraSearch: {
        async browse(raw, page) {
          calls.push({ raw: JSON.parse(JSON.stringify(raw)), page });
          if (mode === "hold" && page > 1) return new Promise((r) => { hold = r; });
          if (mode === "fail" && page > 1) return { items: [], more: false, total: null, failed: "Vera's catalog could not be reached. Try again." };
          if (mode === "needsKey" && page > 1) return { items: [], more: false, needsTmdb: true, failed: "Add a TMDB key" };
          return { items: [{ id: `tt${page}`, type: "movie", name: `P${page}` }], more: true, total: null };
        },
      },
    },
  });
  const tv2 = sandbox.VERA_TV2;
  const browse = tv2.get("browse");
  browse.open({ from: "Production", kind: "company", name: "A24", company: 41077 });
  await new Promise((r) => setTimeout(r, 10));
  browse.state.filters.genres = { Drama: 1 };
  await browse._test.reload(true);
  assert.equal(calls.at(-1).raw.genres["18"], 1, "page 1 sends TMDB genre ids");

  // the key goes; page 2 still asks the plugin (which decides from its pin), with page 1's genre form
  sandbox.settings.tmdbKey = "";
  await browse._test.reload(false, 2);
  assert.equal(calls.at(-1).page, 2);
  assert.equal(calls.at(-1).raw.company, 41077);
  assert.equal(calls.at(-1).raw.genres["18"], 1);
  assert.equal(calls.at(-1).raw.genres.Drama, undefined);
  assert.equal(browse.state.items.length, 2);
  assert.equal(browse.state.error, "");

  // page 3 fails: the cards stay, the error and Retry sit under them, focus stays on the button
  mode = "fail";
  browse.state.root.querySelector('[data-k="d-more"]').focus();
  await browse._test.reload(false, 3);
  assert.equal(browse.state.items.length, 2);
  assert.equal(browse.state.retryPage, 3);
  const retry = browse.state.root.querySelector('[data-act="dretry"]');
  assert.ok(retry, "Retry rendered under the cards");
  assert.equal(browse.state.error, "Vera's catalog could not be reached. Try again.");
  assert.match(browse.state.root.innerHTML, /<p>Vera(&#39;|')s catalog could not be reached\. Try again\.<\/p><button class="vera-tv2-btn" data-k="d-more" data-act="dretry">Retry<\/button>/);
  assert.equal(retry.dataset.k, "d-more", "same focus key as Load more");
  assert.ok(doc.activeElement === retry, "D-pad focus lands on Retry");

  // Retry asks for page 3 again; on success the cards append and Load more comes back
  mode = "ok";
  retry.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.at(-1).page, 3);
  assert.equal(browse.state.items.length, 3);
  assert.equal(browse.state.retryPage, 0);
  assert.equal(browse.state.root.querySelector('[data-act="dretry"]'), null);
  const more = browse.state.root.querySelector('[data-act="dmore"]');
  assert.ok(more, "Load more back");
  assert.equal(browse.state.root.querySelector(".vera-tv2-gridempty"), null, "the error box is gone");

  // a later page that needs the key shows the message under the cards, and keeps Retry for once the key is back
  mode = "needsKey";
  await browse._test.reload(false, 4);
  assert.equal(browse.state.items.length, 3);
  assert.equal(browse.state.retryPage, 4);
  assert.match(browse.state.root.innerHTML, /<div class="vera-tv2-loadmore vera-tv2-gridempty"><p>Add a TMDB key in Vera settings to browse this<\/p><button class="vera-tv2-btn" data-k="d-more" data-act="dretry">Retry<\/button><\/div>/);

  // leaving Browse while Retry is on its way cancels it; coming back still shows the error and Retry for page 4
  mode = "hold";
  browse.state.root.querySelector('[data-act="dretry"]').click();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.at(-1).page, 4);
  assert.equal(browse.state.loading, true);
  setHash("#/detail/movie/tt1");
  browse.ensure();
  assert.equal(browse.state.mounted, false);
  hold({ items: [{ id: "tt99", type: "movie", name: "late" }], more: true, total: null });
  await new Promise((r) => setTimeout(r, 0));
  setHash("#/discover");
  browse.ensure();
  assert.equal(browse.state.mounted, true);
  assert.equal(browse.state.items.length, 3, "the cancelled answer is dropped");
  assert.equal(browse.state.retryPage, 4);
  assert.ok(browse.state.root.querySelector('[data-act="dretry"]'), "Retry offered again after coming back");

  // with the key back, Retry resumes from page 4
  mode = "ok";
  sandbox.settings.tmdbKey = "key123";
  browse.state.root.querySelector('[data-act="dretry"]').click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.at(-1).page, 4);
  assert.equal(browse.state.items.length, 4);
  assert.equal(browse.state.retryPage, 0);
  assert.equal(browse.state.needsTmdb, false);
  assert.ok(browse.state.root.querySelector('[data-act="dmore"]'));

  // page 1 without the key still stops before the plugin, as before
  sandbox.settings.tmdbKey = "";
  const n = calls.length;
  await browse._test.reload(true);
  assert.equal(calls.length, n);
  assert.equal(browse.state.needsTmdb, true);
});

test("TV2 Browse (REV 174 review 6): Retry stays offered when every card shown was hidden, also after leaving and coming back", async () => {
  const calls = [];
  let fail = false;
  const { sandbox, setHash } = bootTv2Modules(["vera/tv2/browse.js"], {
    hash: "#/discover",
    settings: { tmdbKey: "key123" },
    globals: {
      veraSearch: {
        async browse(raw, page) {
          calls.push(page);
          if (fail && page > 1) throw new Error("Vera's catalog could not be reached. Try again.");
          return { items: [{ id: `tt${page}`, type: "movie", name: `P${page}` }], more: true, total: null };
        },
      },
    },
  });
  const browse = sandbox.VERA_TV2.get("browse");
  browse.open({ from: "Production", kind: "company", name: "A24", company: 41077 });
  await new Promise((r) => setTimeout(r, 10));
  fail = true;
  await browse._test.reload(false, 2);
  assert.equal(browse.state.retryPage, 2);
  // the one card shown is hidden (as the hold menu's Hide does: drop it from items, render)
  browse.state.items = [];
  browse._test.render();
  const retry = browse.state.root.querySelector('[data-act="dretry"]');
  assert.ok(retry, "Retry in the empty grid");
  assert.equal(retry.dataset.k, "d-more");
  // leave and come back: no page-1 reload, Retry still there
  const n = calls.length;
  setHash("#/detail/movie/tt1");
  browse.ensure();
  setHash("#/discover");
  browse.ensure();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.length, n, "coming back doesn't restart at page 1");
  assert.equal(browse.state.retryPage, 2);
  // Retry asks for page 2 and shows its cards with Load more
  fail = false;
  browse.state.root.querySelector('[data-act="dretry"]').click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.at(-1), 2);
  assert.equal(browse.state.items.length, 1);
  assert.equal(browse.state.retryPage, 0);
  assert.ok(browse.state.root.querySelector(".vera-tv2-gp"));
  assert.ok(browse.state.root.querySelector('[data-act="dmore"]'));
});

test("TV2 Browse (REV 174 review 7): D-pad goes back down to an empty grid's Retry; a profile switch while Browse was closed drops the old viewer's failed page", async () => {
  const calls = [];
  let viewer = { id: "v1", name: "Adult", kids: false };
  let needsKey = false;
  const { sandbox, doc, setHash } = bootTv2Modules(["vera/tv2/browse.js"], {
    hash: "#/discover",
    settings: { tmdbKey: "key123" },
    globals: {
      viewers: { current: () => viewer },
      veraSearch: {
        async browse(raw, page) {
          calls.push({ page, viewer: viewer.id });
          if (needsKey && page > 1) return { items: [], more: false, needsTmdb: true, failed: "Add a TMDB key" };
          return { items: [{ id: `tt${page}${viewer.id}`, type: "movie", name: `P${page}` }], more: true, total: null };
        },
      },
    },
  });
  const browse = sandbox.VERA_TV2.get("browse");
  browse.open({ from: "Production", kind: "company", name: "A24", company: 41077 });
  await new Promise((r) => setTimeout(r, 10));
  needsKey = true;
  await browse._test.reload(false, 2);
  // the one card is hidden (as Hide does): the empty grid's only action is Retry (no Clear filters while it needs the key)
  browse.state.items = [];
  browse._test.render();
  const retry = browse.state.root.querySelector('[data-act="dretry"]');
  assert.ok(retry);
  assert.equal(browse.state.root.querySelector('[data-k="d-clear"]'), null);
  const key = (k) => browse.onKeyDown({ key: k, preventDefault() {}, stopPropagation() {} });
  retry.focus();
  key("ArrowUp");
  assert.notEqual(doc.activeElement, retry, "Up leaves Retry");
  assert.ok(["dbar", "dchips"].includes(doc.activeElement.dataset.row), "Up lands on the filter bar or chips");
  key("ArrowDown");
  if (doc.activeElement.dataset.row === "dchips") key("ArrowDown");
  assert.equal(doc.activeElement.dataset.act, "dretry", "Down comes back to Retry");

  // leave Browse, switch profile, come back: page 1 for the new viewer, not the old viewer's Retry
  setHash("#/detail/movie/tt1");
  browse.ensure();
  viewer = { id: "v2", name: "Kid", kids: true };
  needsKey = false;
  const n = calls.length;
  setHash("#/discover");
  browse.ensure();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(browse.state.retryPage, 0);
  assert.equal(browse.state.error, "");
  assert.ok(calls.length > n, "reloaded for the new viewer");
  assert.deepEqual({ ...calls.at(-1) }, { page: 1, viewer: "v2" });
  assert.equal(browse.state.root.querySelector('[data-act="dretry"]'), null);
  assert.equal(browse.state.items.length, 1);
  assert.equal(browse.state.items[0].id, "tt1v2");
});

test("TV2 Browse (REV 174 review 8): opening on Discover asks page 1 once; a profile switch while closed drops the old count", async () => {
  const calls = [];
  let viewer = { id: "v1", name: "Adult", kids: false };
  let hold = null;
  const { sandbox, setHash } = bootTv2Modules(["vera/tv2/browse.js"], {
    hash: "#/discover",
    settings: { tmdbKey: "key123" },
    globals: {
      viewers: { current: () => viewer },
      veraSearch: {
        async browse(raw, page) {
          calls.push({ page, viewer: viewer.id });
          if (viewer.id === "v2") return new Promise((r) => { hold = r; });
          return { items: [{ id: `tt${page}`, type: "movie", name: `P${page}` }], more: true, total: 1234 };
        },
      },
    },
  });
  const browse = sandbox.VERA_TV2.get("browse");
  assert.equal(browse.state.mounted, false);
  browse.open({ from: "Production", kind: "company", name: "A24", company: 41077 });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.length, 1, "one page-1 request when opening a closed Browse");
  assert.equal(browse.state.total, 1234);
  // opening again while mounted still reloads, once
  browse.open({ from: "Production", kind: "company", name: "Neon", company: 90733 });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.length, 2);

  setHash("#/detail/movie/tt1");
  browse.ensure();
  viewer = { id: "v2", name: "Kid", kids: true };
  setHash("#/discover");
  browse.ensure();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(browse.state.loading, true, "new viewer's page 1 on its way");
  assert.equal(browse.state.total, 0);
  assert.ok(!/1,234/.test(browse.state.root.innerHTML), "the old viewer's count is gone");
  hold({ items: [], more: false, total: 0 });
});
