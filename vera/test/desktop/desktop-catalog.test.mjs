import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { repoRoot } from "../repo.mjs";

const catalogJs = readFileSync(join(repoRoot, "vera/desktop/catalog.js"), "utf8");
const catalogCss = readFileSync(join(repoRoot, "vera/desktop/catalog.css"), "utf8");

function makeNode(tag = "div") {
  const listeners = new Map();
  const attrs = new Map();
  const node = {
    tagName: tag.toUpperCase(),
    id: "",
    className: "",
    dataset: {},
    children: [],
    parentElement: null,
    isConnected: false,
    _html: "",
    tabIndex: 0,
    style: {},
    set innerHTML(v) { this._html = String(v); },
    get innerHTML() { return this._html; },
    set textContent(v) { this._html = String(v); },
    get textContent() { return this._html; },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    append(...kids) {
      for (const k of kids) {
        if (k.parentElement) k.remove();
        k.parentElement = node;
        k.isConnected = node.isConnected;
        node.children.push(k);
      }
    },
    appendChild(k) { node.append(k); return k; },
    prepend(k) {
      if (k.parentElement) k.remove();
      k.parentElement = node;
      k.isConnected = node.isConnected;
      node.children.unshift(k);
    },
    after(k) {
      if (!node.parentElement) return;
      if (k.parentElement) k.remove();
      const sibs = node.parentElement.children;
      const i = sibs.indexOf(node);
      k.parentElement = node.parentElement;
      k.isConnected = node.isConnected;
      sibs.splice(i + 1, 0, k);
    },
    get nextElementSibling() {
      if (!node.parentElement) return null;
      const sibs = node.parentElement.children;
      const i = sibs.indexOf(node);
      return i >= 0 ? sibs[i + 1] || null : null;
    },
    get firstElementChild() { return node.children[0] || null; },
    remove() {
      if (node.parentElement) {
        const sibs = node.parentElement.children;
        const i = sibs.indexOf(node);
        if (i >= 0) sibs.splice(i, 1);
      }
      node.parentElement = null;
      node.isConnected = false;
    },
    attachShadow() {
      const shadow = makeNode("shadow");
      shadow.isConnected = true;
      node.shadowRoot = shadow;
      return shadow;
    },
    querySelector(sel) {
      if (sel === ".vc-top") return node._top || (node._top = makeNode("header"));
      if (sel === ".vc-body") return node._body || (node._body = makeNode("section"));
      if (sel === ".vc-scroll") return node._scroll || (node._scroll = makeNode("div"));
      if (sel === ".vc-moods") {
        const html = node._top?._html || "";
        if (!html.includes('class="vc-moods"')) return null;
        if (!node._moodsEl) {
          node._moodsEl = makeNode("div");
          node._moodsEl.scrollLeft = 0;
        }
        return node._moodsEl;
      }
      const dk = sel.match(/^\[data-k="(.+)"\]$/);
      if (dk) {
        const key = dk[1];
        const html = (node._top?._html || "") + (node._body?._html || "");
        if (html.includes(`data-k="${key}"`)) {
          if (!node._focusTargets) node._focusTargets = new Map();
          if (!node._focusTargets.has(key)) {
            const el = makeNode("button");
            el.setAttribute("data-k", key);
            el.focus = () => { el._focused = true; node.activeElement = el; };
            el.scrollIntoView = () => { el._scrolledIntoView = true; };
            node._focusTargets.set(key, el);
          }
          return node._focusTargets.get(key);
        }
      }
      return null;
    },
    querySelectorAll(sel) {
      if (sel === ":scope > .dxe-foryou") return node.children.filter((c) => c.className.split(" ").includes("dxe-foryou"));
      if (sel === ":scope > .dxe-mylist") return node.children.filter((c) => c.className.split(" ").includes("dxe-mylist"));
      return [];
    },
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      if (opts && opts.signal) opts.signal.addEventListener("abort", () => listeners.get(type)?.delete(fn));
    },
    dispatch(type, ev = {}) {
      for (const fn of [...(listeners.get(type) || [])]) fn(ev);
    },
    focus() { node._focused = true; },
  };
  return node;
}

function makeHarness({ route = "board", kids = false, moods = null, customMoods = null, browseImpl = null, tmdbKey = "", descriptionAvailable = false, descriptionOn = false, adultAvailable = false, adultOn = false } = {}) {
  const appEl = makeNode("div");
  appEl.id = "app";
  appEl.inert = false;
  appEl.isConnected = true;
  const board = makeNode("div");
  board.isConnected = true;
  const discoverCatalog = makeNode("div");
  discoverCatalog.className = "catalog-container-abc";
  discoverCatalog.isConnected = true;
  const head = makeNode("head");
  head.isConnected = true;
  const body = makeNode("body");
  body.isConnected = true;

  const state = {
    route,
    viewer: { id: "v1", stremioId: "s1", kids },
    settings: { moodsRow: true },
    hash: "#/",
    topModal: false,
    browseCalls: [],
    descriptionAvailable,
    descriptionOn,
    consentCalls: [],
    adultAvailable,
    adultOn,
    adultCalls: [],
  };

  const builtinList = moods || [
    { id: "feel-good", name: "Feel-good", line: "Warm comedies", light: "#e7bf67", kidsSafe: true },
    { id: "dark-thriller", name: "Dark Thriller", line: "Tense mysteries", light: "#d16363", kidsSafe: false },
    { id: "kids-adventures", name: "Kids Adventures", line: "Animated fun", light: "#77c3ec", kidsSafe: true, kidsOnly: true },
  ];

  const windowListeners = new Map();
  const win = {
    addEventListener(type, fn, opts) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
      if (opts && opts.signal) opts.signal.addEventListener("abort", () => windowListeners.get(type)?.delete(fn));
    },
    dispatch(type, ev = {}) {
      for (const fn of [...(windowListeners.get(type) || [])]) fn(ev);
    },
  };

  const doc = {
    head,
    body,
    documentElement: body,
    activeElement: null,
    createElement: (tag) => makeNode(tag),
    getElementById: (id) => (id === "app" ? appEl : head.children.find((c) => c.id === id) || null),
    querySelector: (sel) => {
      if (sel.includes("board-content")) return state.route === "board" ? board : null;
      if (sel.includes("discover-content") && sel.includes("catalog-container")) return state.route === "discover" ? discoverCatalog : null;
      if (sel.includes(".dxe-modal")) return state.topModal ? makeNode("div") : null;
      return null;
    },
  };

  const ctx = {
    IN_TV: false,
    document: doc,
    window: win,
    location: {
      get hash() { return state.hash; },
      set hash(v) { state.hash = v; },
    },
    AbortController,
    currentRoute: () => state.route,
    viewers: { current: () => state.viewer },
    restrict: { kidsAge: () => (state.viewer.kids ? 10 : 0) },
    apiKey: (k) => (k === "tmdbKey" ? tmdbKey : ""),
    settings: state.settings,
    lite: { on: false },
    veraMood: {
      BUILTIN_MOODS: builtinList,
      moodTypes: (m) => (m.id === "dark-thriller" ? ["movie"] : ["all", "movie", "series"]),
    },
    veraSearch: {
      moodsState: () => ({
        builtins: builtinList.filter((m) => (state.viewer.kids ? m.kidsSafe : !m.kidsOnly)),
        custom: customMoods || [{ id: "custom-cozy", name: "Rainy Night", line: "Cozy picks", light: "#a8c5ff", kidsSafe: true }],
        favorites: ["feel-good"],
        descriptionSearch: { available: !state.viewer.kids && state.descriptionAvailable, on: !state.viewer.kids && state.descriptionAvailable && state.descriptionOn },
        adultContent: { available: !state.viewer.kids && state.adultAvailable, on: !state.viewer.kids && state.adultAvailable && state.adultOn },
      }),
      setMoodSearchConsent: (yes) => {
        state.consentCalls.push(yes);
        state.descriptionOn = !!yes;
        return { descriptionSearch: { available: !state.viewer.kids && state.descriptionAvailable, on: !state.viewer.kids && state.descriptionAvailable && state.descriptionOn } };
      },
      setAdultContent: (yes) => {
        state.adultCalls.push(yes);
        state.adultOn = !!yes;
        return { adultContent: { available: !state.viewer.kids && state.adultAvailable, on: !state.viewer.kids && state.adultAvailable && state.adultOn } };
      },
      moodToFilter: (m, overrideType) => ({
        type: overrideType || "all",
        sort: "popular",
        mood: { id: m.id, name: m.name, custom: !!m.custom },
      }),
      browse: async (raw, page) => {
        state.browseCalls.push({ raw, page });
        if (browseImpl) return browseImpl(raw, page, state);
        return {
          items: [
            { id: "tt0245429", type: "movie", name: "Spirited Away", year: "2001", rating: 8.456, poster: "https://img/1.jpg", watched: false },
            { id: "tt0903747", type: "series", name: "Breaking Bad", year: "2008", rating: "9.5", poster: "https://img/2.jpg", watched: false },
          ],
          more: true,
          total: 240,
        };
      },
    },
    esc: (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
  };

  vm.runInNewContext(catalogJs + "\nthis.desktopCatalog = createDesktopCatalog({ css: " + JSON.stringify(catalogCss) + " });", ctx);
  return { catalog: ctx.desktopCatalog, state, appEl, board, discover: discoverCatalog, body, head, win };
}

test("PC Home Moods row filters kids-only/adult moods, puts favorites first, and exposes Browse Highest Rated", () => {
  const { catalog, board, state } = makeHarness({ route: "board", kids: false });
  const adultMoods = catalog.visibleMoods();
  assert.deepEqual(JSON.parse(JSON.stringify(adultMoods.map((m) => m.id))), ["feel-good", "custom-cozy", "dark-thriller"]);

  catalog.ensure();
  assert.equal(board.children.length, 1);
  assert.equal(board.children[0].className, "dxe-moods");
  assert.match(board.children[0].innerHTML, /Browse · Highest Rated/);
  assert.match(board.children[0].innerHTML, /data-mood-id="feel-good"/);
  assert.doesNotMatch(board.children[0].innerHTML, /kids-adventures/);

  state.viewer = { id: "v-kids", stremioId: "s1", kids: true };
  const kidsMoods = catalog.visibleMoods();
  assert.deepEqual(JSON.parse(JSON.stringify(kidsMoods.map((m) => m.id))), ["feel-good", "custom-cozy", "kids-adventures"]);
  catalog.ensure();
  assert.match(board.children[0].innerHTML, /kids-adventures/);
  assert.doesNotMatch(board.children[0].innerHTML, /dark-thriller/);
});

test("PC Discover mounts quick-browse bar for Highest Rated, Hidden Gems, New Releases, and Moods", () => {
  const { catalog, board, discover, state } = makeHarness({ route: "discover" });
  catalog.ensure();
  assert.equal(board.children.length, 0);
  assert.equal(discover.children.length, 1);
  assert.equal(discover.children[0].className, "dxe-discover-bar");
  assert.match(discover.children[0].innerHTML, /data-open-mode="rated"/);
  assert.match(discover.children[0].innerHTML, /data-open-mode="gems"/);
  assert.match(discover.children[0].innerHTML, /data-open-mode="mood"/);

  state.route = "library";
  catalog.ensure();
  assert.equal(discover.children.length, 0);
});

test("Overlay loads Highest Rated via veraSearch.browse(sort:'rated'), switches to Mood, navigates on card click, and closes on Esc", async () => {
  const { catalog, state, body, win } = makeHarness({ route: "board" });
  catalog.open({ mode: "rated" });
  await new Promise((r) => setImmediate(r));

  assert.equal(body.children.length, 1);
  assert.equal(body.children[0].id, "vera-catalog-host");
  assert.equal(state.browseCalls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(state.browseCalls[0])), {
    raw: { type: "all", sort: "rated", hideWatched: true },
    page: 1,
  });

  const shadow = body.children[0].shadowRoot;
  assert.match(shadow.querySelector(".vc-body").innerHTML, /Spirited Away/);
  assert.match(shadow.querySelector(".vc-body").innerHTML, /Highest Rated/);

  // Switch to Mood mode
  shadow.dispatch("click", {
    target: { closest: () => ({ getAttribute: (k) => (k === "data-act" ? "mode" : k === "data-mode" ? "mood" : null) }) },
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(state.browseCalls.length, 2);
  assert.equal(state.browseCalls[1].raw.mood.id, "feel-good");

  // Click card 0 -> closes overlay and navigates to detail page
  shadow.dispatch("click", {
    target: { closest: () => ({ getAttribute: (k) => (k === "data-act" ? "open" : k === "data-idx" ? "0" : null) }) },
  });
  assert.equal(body.children.length, 0);
  assert.equal(state.hash, "#/detail/movie/tt0245429");

  // Reopen and close via Escape (checking inert toggle, stopImmediatePropagation, and top-modal guard)
  catalog.open({ mode: "gems" });
  await new Promise((r) => setImmediate(r));
  assert.equal(body.children.length, 1);
  assert.equal(state.browseCalls[2].raw.gems, true);
  let stoppedImmediate = false;
  state.topModal = true;
  win.dispatch("keydown", { key: "Escape", preventDefault() {}, stopImmediatePropagation() { stoppedImmediate = true; } });
  assert.equal(body.children.length, 1, "Esc does not close catalog while another modal is on top");
  state.topModal = false;
  win.dispatch("keydown", { key: "Escape", preventDefault() {}, stopImmediatePropagation() { stoppedImmediate = true; } });
  assert.equal(body.children.length, 0);
  assert.equal(stoppedImmediate, true);
});

test("Round 1 fixes: CSS specificity reset, My List anchor order, rounded star ratings, inert + focus restore, empty-page Load more, installed fallback", async () => {
  // 1. CSS reset uses :where(#vera-catalog) so .vc-* class rules are never overridden by ID specificity
  assert.doesNotMatch(catalogCss, /^#vera-catalog\s+(?:button|h1|p|svg)/m);
  assert.match(catalogCss, /:where\(#vera-catalog\)\s+button/);

  // 2. Moods row anchors AFTER .dxe-mylist when no .dxe-foryou exists (preventing infinite sync loop)
  const { catalog, board, appEl, body } = makeHarness({ route: "board" });
  const cw = makeNode("div"); cw.className = "continue-watching-row-1";
  const myListRow = makeNode("div"); myListRow.className = "meta-row dxe-mylist";
  board.append(cw, myListRow);
  catalog.ensure();
  assert.equal(board.children[0], cw);
  assert.equal(board.children[1], myListRow);
  assert.equal(board.children[2].className, "dxe-moods");

  // 3. Ratings round to 1 decimal and do not mislabel TMDB scores as IMDb; #app becomes inert while open and focus restores
  catalog.open({ mode: "rated" });
  await new Promise((r) => setImmediate(r));
  assert.equal(appEl.inert, true);
  const shadow = body.children[0].shadowRoot;
  const html = shadow.querySelector(".vc-body").innerHTML;
  assert.match(html, /★ 8\.5/);
  assert.doesNotMatch(html, /IMDb 8\.456/);
  const focusBtn = makeNode("button");
  focusBtn.setAttribute("data-k", "type:movie");
  shadow.activeElement = focusBtn;
  shadow.dispatch("click", {
    target: { closest: () => ({ getAttribute: (k) => (k === "data-act" ? "type" : k === "data-type" ? "movie" : null) }) },
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(shadow.querySelector('[data-k="type:movie"]')._focused, true);
  catalog.close(false);
  assert.equal(appEl.inert, false);

  // 4. Empty pages with more:true after hop cap still offer Load more, and installed:true shows honest addon subtitle
  const emptyH = makeHarness({
    route: "board",
    browseImpl: async (_raw, page) => ({ items: [], more: page < 6, total: 100, installed: true }),
  });
  emptyH.catalog.open({ mode: "rated" });
  await new Promise((r) => setImmediate(r));
  const emptyHtml = emptyH.body.children[0].shadowRoot.querySelector(".vc-body").innerHTML;
  assert.match(emptyHtml, /data-act="more"/, "Load more must stay available after MAX_EMPTY_PAGE_HOPS when more:true");
  assert.match(emptyHtml, /add a TMDB key/, "installed fallback without key suggests adding key");

  // 5. Round 2 fixes: Load more moves focus to first newly loaded card, Retry resumes failed page (not page 1),
  //    installed fallback with TMDB key says TMDB is temporarily unavailable, and empty text checks hideWatched
  const r2 = makeHarness({
    route: "board",
    tmdbKey: "test-key",
    browseImpl: async (_raw, page) => {
      if (page === 1) return { items: [{ id: "tt1", type: "movie", name: "Film 1" }, { id: "tt2", type: "movie", name: "Film 2" }], more: true, total: 10, installed: true };
      if (page === 2) return { items: [{ id: "tt3", type: "movie", name: "Film 3" }], more: true, total: 10 };
      if (page === 3) throw new Error("network down");
      return { items: [], more: true, total: 10 };
    },
  });
  r2.catalog.open({ mode: "rated" });
  await new Promise((r) => setImmediate(r));
  const sh = r2.body.children[0].shadowRoot;
  assert.match(sh.querySelector(".vc-body").innerHTML, /TMDB is temporarily unavailable/);
  assert.doesNotMatch(sh.querySelector(".vc-body").innerHTML, /add a TMDB key/);

  // Focus Load more and trigger page 2 -> focus moves to newly appended card index 2 (open:2)
  const moreFocus = makeNode("button");
  moreFocus.setAttribute("data-k", "more");
  sh.activeElement = moreFocus;
  sh.dispatch("click", { target: { closest: () => ({ getAttribute: (k) => (k === "data-act" ? "more" : null) }) } });
  await new Promise((r) => setImmediate(r));
  assert.equal(sh.querySelector('[data-k="open:2"]')._focused, true, "Load more moves focus to first new card");

  // Retry from empty state after page 5 failure retries page 5 (not page 1)
  let failedOnce = false;
  const retryH = makeHarness({
    route: "board",
    browseImpl: async (_raw, page) => {
      if (page <= 4) return { items: [], more: true, total: 50 };
      if (page === 5 && !failedOnce) { failedOnce = true; throw new Error("blip"); }
      return { items: [{ id: "tt5", type: "movie", name: "Page 5 Film" }], more: false, total: 50 };
    },
  });
  retryH.catalog.open({ mode: "rated" });
  await new Promise((r) => setImmediate(r));
  const rsh = retryH.body.children[0].shadowRoot;
  // Click Load more -> hits page 5 -> fails -> shows Retry (and NOT Load more)
  rsh.dispatch("click", { target: { closest: () => ({ getAttribute: (k) => (k === "data-act" ? "more" : null) }) } });
  await new Promise((r) => setImmediate(r));
  const afterFail = rsh.querySelector(".vc-body").innerHTML;
  assert.match(afterFail, /data-act="retry"/);
  assert.doesNotMatch(afterFail, /data-act="more"/);
  // Click Retry -> must request page 5 directly, NOT restart at page 1, and focus moves to open:0
  const retryBtn = rsh.querySelector('[data-k="retry"]');
  retryBtn.focus();
  const callsBefore = retryH.state.browseCalls.length;
  rsh.dispatch("click", { target: { closest: () => ({ getAttribute: (k) => (k === "data-act" ? "retry" : null) }) } });
  await new Promise((r) => setImmediate(r));
  assert.equal(retryH.state.browseCalls[callsBefore].page, 5);
  assert.match(rsh.querySelector(".vc-body").innerHTML, /Page 5 Film/);
  assert.equal(rsh.activeElement?.getAttribute("data-k"), "open:0", "Retry moves focus to newly loaded card");

  // 6. Round 3 fixes: mid-load focus move is NOT pulled back, hideWatched:false empty message is accurate,
  //    and mood strip scrollIntoView runs on mood change but NOT on page 2 load
  let resolvePage2;
  const midH = makeHarness({
    route: "board",
    browseImpl: async (raw, page) => {
      if (page === 1 && !raw.hideWatched) return { items: [], more: true, total: 10 };
      if (page === 1) return { items: [{ id: "tt1", type: "movie", name: "Film 1" }, { id: "tt2", type: "movie", name: "Film 2" }], more: true, total: 10 };
      return new Promise((r) => { resolvePage2 = r; });
    },
  });
  midH.catalog.open({ mode: "mood", moodId: "feel-good" });
  await new Promise((r) => setImmediate(r));
  const msh = midH.body.children[0].shadowRoot;
  // Scroll mood strip away, focus a mood pill, then trigger Load more (page 2)
  msh.querySelector(".vc-moods").scrollLeft = 240;
  msh.querySelector('[data-k="mood:feel-good"]').focus();
  msh.querySelector('[data-k="mood:feel-good"]')._scrolledIntoView = false;
  msh.dispatch("click", { target: { closest: () => ({ getAttribute: (k) => (k === "data-act" ? "more" : null) }) } });
  // While page 2 is still in flight, user moves focus to type:movie
  msh.querySelector('[data-k="type:movie"]').focus();
  resolvePage2({ items: [{ id: "tt3", type: "movie", name: "Film 3" }], more: false, total: 3 });
  await new Promise((r) => setImmediate(r));
  assert.equal(msh.activeElement?.getAttribute("data-k"), "type:movie", "mid-load focus move must not be pulled back");
  assert.equal(msh.querySelector(".vc-moods").scrollLeft, 240, "mood strip scrollLeft preserved across page load");
  assert.equal(msh.querySelector('[data-k="mood:feel-good"]')._scrolledIntoView, false, "page load does not scrollIntoView mood pill");

  // Toggle hideWatched off on empty pages -> must NOT say "Watched titles hid these pages."
  const unwatchedEmpty = makeHarness({
    route: "board",
    browseImpl: async () => ({ items: [], more: true, total: 10 }),
  });
  unwatchedEmpty.catalog.open({ mode: "rated" });
  await new Promise((r) => setImmediate(r));
  const ush = unwatchedEmpty.body.children[0].shadowRoot;
  assert.match(ush.querySelector(".vc-body").innerHTML, /Watched titles hid these pages/);
  ush.querySelector('[data-k="show-watched"]').focus();
  ush.dispatch("click", { target: { closest: () => ({ getAttribute: (k) => (k === "data-act" ? "watched" : null) }) } });
  await new Promise((r) => setImmediate(r));
  assert.match(ush.querySelector(".vc-body").innerHTML, /No matching titles on these pages yet/);
  assert.equal(ush.activeElement?.getAttribute("data-k"), "watched", "Show watched falls back focus to watched toggle when still empty");
});

test("Stale browse reply after viewer switch is discarded and destroy() cleans all injected DOM", async () => {
  let resolveSlow;
  const { catalog, state, board, body, head } = makeHarness({
    route: "board",
    browseImpl: () => new Promise((r) => { resolveSlow = r; }),
  });
  catalog.ensure();
  catalog.open({ mode: "rated" });
  assert.equal(body.children.length, 1);

  // Viewer switches mid-flight
  state.viewer = { id: "v2", stremioId: "s2", kids: false };
  catalog.ensure();
  assert.equal(body.children.length, 0, "viewer switch closes active overlay");

  // Late reply from previous viewer must not crash or remount
  resolveSlow({ items: [{ id: "tt1", type: "movie", name: "Old Viewer Title" }], more: false, total: 1 });
  await new Promise((r) => setImmediate(r));
  assert.equal(body.children.length, 0);

  catalog.destroy();
  assert.equal(board.children.length, 0);
  assert.equal(head.children.length, 0);
});

test("Desktop custom Moods expose per-profile Match description consent toggle for adult non-kidsSafe custom moods only", async () => {
  // Adult with veraVectorMoods available: hidden on built-in mood and kidsSafe custom mood, shown on adult custom mood
  const customMoods = [
    { id: "custom-noir", name: "Rainy Noir", line: "Slow-burn detective mysteries in the rain", light: "#a8c5ff", kidsSafe: false },
    { id: "custom-cozy", name: "Rainy Night", line: "Cozy picks", light: "#a8c5ff", kidsSafe: true },
  ];
  const adult = makeHarness({ route: "board", customMoods, descriptionAvailable: true, descriptionOn: false });
  adult.catalog.open({ mode: "mood", moodId: "feel-good" });
  await new Promise((r) => setImmediate(r));
  let sh = adult.body.children[0].shadowRoot;
  assert.doesNotMatch(sh.querySelector(".vc-top").innerHTML, /data-act="describe"/, "built-in mood never shows Match description toggle");

  adult.catalog.open({ mode: "mood", moodId: "custom-cozy" });
  await new Promise((r) => setImmediate(r));
  sh = adult.body.children[0].shadowRoot;
  assert.doesNotMatch(sh.querySelector(".vc-top").innerHTML, /data-act="describe"/, "kidsSafe custom mood hides Match description toggle (blocked by moods.js _describes)");

  adult.catalog.open({ mode: "mood", moodId: "custom-noir" });
  await new Promise((r) => setImmediate(r));
  sh = adult.body.children[0].shadowRoot;
  assert.match(sh.querySelector(".vc-top").innerHTML, /Match description \(all moods\): Off/, "adult custom mood shows explicit all-moods scope");
  const callsBefore = adult.state.browseCalls.length;
  sh.dispatch("click", { target: { closest: () => ({ getAttribute: (k) => (k === "data-act" ? "describe" : null) }) } });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(adult.state.consentCalls, [true], "clicking calls setMoodSearchConsent(true)");
  assert.equal(adult.state.browseCalls.length, callsBefore + 1, "toggling consent re-fetches page 1");
  assert.match(sh.querySelector(".vc-top").innerHTML, /Match description \(all moods\): On/, "button reflects active consent");

  // Revoking consent flips back to Off
  sh.dispatch("click", { target: { closest: () => ({ getAttribute: (k) => (k === "data-act" ? "describe" : null) }) } });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(adult.state.consentCalls, [true, false]);
  assert.match(sh.querySelector(".vc-top").innerHTML, /Match description \(all moods\): Off/);

  // Kids profile never shows the toggle
  const kid = makeHarness({ route: "board", kids: true, descriptionAvailable: true, descriptionOn: true });
  kid.catalog.open({ mode: "mood", moodId: "custom-cozy" });
  await new Promise((r) => setImmediate(r));
  assert.doesNotMatch(kid.body.children[0].shadowRoot.querySelector(".vc-top").innerHTML, /data-act="describe"/, "kids profile never sees Match description");

  // Device switch off (descriptionAvailable = false) hides toggle
  const off = makeHarness({ route: "board", customMoods, descriptionAvailable: false, descriptionOn: false });
  off.catalog.open({ mode: "mood", moodId: "custom-noir" });
  await new Promise((r) => setImmediate(r));
  assert.doesNotMatch(off.body.children[0].shadowRoot.querySelector(".vc-top").innerHTML, /data-act="describe"/, "switch off hides Match description");
});

test("Desktop overlay exposes per-profile Adult (18+) toggle for adult profiles only and refreshes on toggle", async () => {
  const adult = makeHarness({ route: "board", adultAvailable: true, adultOn: false });
  adult.catalog.open({ mode: "rated" });
  await new Promise((r) => setImmediate(r));
  const sh = adult.body.children[0].shadowRoot;
  assert.match(sh.querySelector(".vc-top").innerHTML, /Adult \(18\+\): Off/);
  const callsBefore = adult.state.browseCalls.length;
  sh.dispatch("click", { target: { closest: () => ({ getAttribute: (k) => (k === "data-act" ? "adult" : null) }) } });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(adult.state.adultCalls, [true]);
  assert.equal(adult.state.browseCalls.length, callsBefore + 1);
  assert.match(sh.querySelector(".vc-top").innerHTML, /Adult \(18\+\): On/);

  const kid = makeHarness({ route: "board", kids: true, adultAvailable: true, adultOn: true });
  kid.catalog.open({ mode: "rated" });
  await new Promise((r) => setImmediate(r));
  assert.doesNotMatch(kid.body.children[0].shadowRoot.querySelector(".vc-top").innerHTML, /data-act="adult"/, "kids profile never sees Adult (18+) toggle");
});
