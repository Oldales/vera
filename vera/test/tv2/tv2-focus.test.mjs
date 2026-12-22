// Vera TV2: the remote's selection. Home's return spot (vera/tv2/home/focus.js, the cases of
// vera/proofs/TvHomeFocusSpec.lean), the avatar menu, Settings' Left key, and Stremio's news pop-up.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { repoRoot } from "../repo.mjs";
import { createTv2Dom, loadTv2Screen, readTv2Screen } from "../tv2-dom.mjs";

const read = (rel) => readFileSync(join(repoRoot, rel), "utf8").replace(/\r\n/g, "\n");
const pluginSrc = read("dxbi.plugin.js");
const plain = (x) => JSON.parse(JSON.stringify(x));

// ---- the rule on its own ----

function loadFocus({ now = () => 0, setTimeout = () => 0, doc = null, okDown = () => false } = {}) {
  const VERA_TV2 = { on: () => true, isOkDown: okDown };
  const ctx = vm.createContext({ VERA_TV2, document: doc, Date: { now }, setTimeout, clearTimeout() {} });
  vm.runInContext(read("vera/tv2/home/focus.js"), ctx);
  return VERA_TV2._parts;
}

test("returnSpot: same title, else the nearest place in the row, else the billboard", () => {
  const { homeReturnSpot } = loadFocus();
  const back = (spot, rows, viewer = "v1") => plain(homeReturnSpot(spot, rows, viewer));
  const rows = [{ id: "cw", links: ["a", "b", "c"] }, { id: "films", links: ["d", "e"] }];
  const at = (row, index, link, viewer = "v1") => ({ viewer, row, index, link });

  assert.deepEqual(back(null, rows), { hero: true }, "nothing saved");
  assert.deepEqual(back({ viewer: "v1", hero: true }, rows), { hero: true }, "left from the billboard");
  assert.deepEqual(back(at("cw", 1, "b"), rows), { row: "cw", index: 1 }, "same place");
  assert.deepEqual(back(at("cw", 2, "a"), rows), { row: "cw", index: 0 }, "the title moved to the front");
  assert.deepEqual(back(at("cw", 1, "gone"), rows), { row: "cw", index: 1 }, "the title left the row");
  assert.deepEqual(back(at("films", 9, "gone"), rows), { row: "films", index: 1 }, "the row got shorter");
  assert.deepEqual(back(at("anime", 0, "x"), rows), { hero: true, missing: true }, "the row is gone");
  assert.deepEqual(back(at("cw", 0, "a"), [{ id: "cw", links: [] }]), { hero: true, missing: true }, "the row is empty");
  assert.deepEqual(back(at("cw", 1, "b", "v2"), rows), { hero: true }, "another viewer's spot is never used");
});

// ---- on a small Home ----

function smallHome() {
  const { doc } = createTv2Dom();
  doc.activeElement = doc.body;
  let now = 1_000_000;
  let timers = [];
  let held = false;
  const make = (cls, parent, href) => {
    const el = doc.createElement(href ? "a" : "div");
    el.className = cls;
    if (href) el.setAttribute("href", href);
    parent.appendChild(el);
    return el;
  };
  const content = make("board", doc.body);
  const hero = make("hero", content);
  let play = null;
  let rows = [];
  let viewer = "v1";
  let route = "board";
  const parts = loadFocus({
    doc,
    now: () => now,
    setTimeout: (fn, ms) => { timers.push({ fn, at: now + ms }); return timers.length; },
    okDown: () => held,
  });
  const homeFocus = parts.createHomeFocus({
    routeIsBoard: () => route === "board",
    boardContent: () => content,
    currentViewerSig: () => viewer,
    hasBlockingOverlay: () => false,
    getHomeRows: () => rows,
    trackOf: (row) => row,
    trackItems: (row) => [...row.children],
    itemOfFocus: (el) => el.closest(".card"),
    focusTargetOf: (item) => item,
    focusHomeItem: (el) => { el.focus(); homeFocus.note(el); },
    focusBillboardButton: (el) => { el.focus(); homeFocus.note(el); },
    heroElement: () => hero,
    activeHeroButton: () => play,
    getLastHeroBtnKind: () => "primary",
  });
  return {
    doc, homeFocus,
    addPlay() { play = make("play", hero); return play; },
    addRow(id, links) {
      const row = make("row", content);
      row.dataset.veraTv2Row = id;
      links.forEach((l) => make("card", row, l));
      rows.push(row);
      return row;
    },
    clearRows() { rows.forEach((r) => r.remove()); rows = []; },
    setViewer(v) { viewer = v; },
    setRoute(r) { route = r; },
    hold(v) { held = v; },
    lose() { doc.activeElement = doc.body; },
    wait(ms) {
      const end = now + ms;
      for (;;) {
        const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers = timers.filter((t) => t !== next);
        now = next.at;
        next.fn();
      }
      now = end;
    },
  };
}

test("Home opens on the billboard, also when the billboard comes in late", () => {
  const h = smallHome();
  h.addRow("cw", ["#a", "#b"]);
  h.homeFocus.settle();
  assert.equal(h.doc.activeElement, h.doc.body, "nothing is selected while the billboard loads");
  h.wait(500);
  const play = h.addPlay();
  h.wait(200);
  assert.equal(h.doc.activeElement, play);
});

test("With no billboard, Home selects the first title after two seconds", () => {
  const h = smallHome();
  const row = h.addRow("cw", ["#a", "#b"]);
  h.homeFocus.settle();
  h.wait(1800);
  assert.equal(h.doc.activeElement, h.doc.body);
  h.wait(400);
  assert.equal(h.doc.activeElement, row.children[0]);
});

test("Back to Home selects the same title, also when its row is rebuilt later", () => {
  const h = smallHome();
  h.addPlay();
  const cw = h.addRow("cw", ["#a", "#b", "#c"]);
  cw.children[1].focus();
  h.homeFocus.note(cw.children[1]);
  h.clearRows();
  h.lose();
  h.homeFocus.settle();
  h.wait(600);
  assert.equal(h.doc.activeElement, h.doc.body, "waits for the row and doesn't jump to the billboard");
  const again = h.addRow("cw", ["#new", "#a", "#b", "#c"]);
  h.wait(200);
  assert.equal(h.doc.activeElement, again.children[2]);
});

test("A row that never comes back gives the billboard, and another viewer starts there", () => {
  const h = smallHome();
  const play = h.addPlay();
  const cw = h.addRow("cw", ["#a", "#b"]);
  h.homeFocus.note(cw.children[1]);
  h.clearRows();
  h.lose();
  h.homeFocus.settle();
  h.wait(2500);
  assert.equal(h.doc.activeElement, play);

  const row = h.addRow("cw", ["#a", "#b"]);
  h.homeFocus.note(row.children[1]);
  h.setViewer("v2");
  h.lose();
  h.homeFocus.settle();
  assert.equal(h.doc.activeElement, play);
});

test("A selection that is fine is left alone, and OK still held from the last screen presses nothing", () => {
  const h = smallHome();
  const play = h.addPlay();
  const cw = h.addRow("cw", ["#a", "#b"]);
  cw.children[1].focus();
  h.homeFocus.settle();
  h.wait(6000);
  assert.equal(h.doc.activeElement, cw.children[1]);

  h.lose();
  h.hold(true);
  h.homeFocus.settle();
  h.wait(800);
  assert.equal(h.doc.activeElement, h.doc.body);
  h.hold(false);
  h.wait(200);
  assert.equal(h.doc.activeElement, play);
});

test("A billboard that comes in after the first title was selected gets the selection, unless a key was pressed", () => {
  for (const pressed of [false, true]) {
    const h = smallHome();
    const row = h.addRow("cw", ["a", "b"]);
    h.homeFocus.settle();
    h.wait(2500);
    assert.equal(h.doc.activeElement, row.children[0]);
    if (pressed) h.homeFocus.pressed();
    const play = h.addPlay();
    h.homeFocus.settle();
    assert.equal(h.doc.activeElement, pressed ? row.children[0] : play);
  }
});

test("A key while Home is loading waits for the saved title instead of replacing it", () => {
  const h = smallHome();
  h.addPlay();
  h.homeFocus.note(h.addRow("films", ["d", "e"]).children[1]);
  h.clearRows();
  h.lose();
  h.homeFocus.settle();
  assert.equal(h.homeFocus.goToSpot(), false);
  assert.equal(h.doc.activeElement, h.doc.body);
  const back = h.addRow("films", ["d", "e"]);
  h.wait(200);
  assert.equal(h.doc.activeElement, back.children[1]);
});

test("Leaving Home stops the search for a selection", () => {
  const h = smallHome();
  h.homeFocus.settle();
  h.setRoute("search");
  const play = h.addPlay();
  h.wait(6000);
  assert.notEqual(h.doc.activeElement, play);
});

// ---- the row order Customise Home writes ----

test("Hiding or renaming a row keeps the TV's row order; a saved order wins for the rows it knows", () => {
  const line = pluginSrc.match(/const at = (order\.length && key \?.*?);/);
  assert.ok(line, "homeLayout.apply() sets each row's place");
  const at = (order, key, tv) => vm.runInNewContext(line[1], {
    order, key, place: new Map(order.map((k, i) => [k, i + 1])), row: { dataset: tv ? { veraTv2Order: tv } : {} },
  });
  assert.equal(at([], "top", "30"), "30", "no saved order: the TV's place");
  assert.equal(at([], "top", ""), "", "off the TV: Stremio's own order");
  assert.equal(at(["new", "top"], "top", "30"), "2", "a saved order wins");
  assert.equal(at(["new", "top"], "", "-8"), "-8", "a row Stremio's list doesn't have");
});

// ---- avatar menu, Settings, pop-ups ----

function boot(route, hash) {
  const { doc } = createTv2Dom();
  const listeners = new Map();
  const docListeners = new Map();
  doc.addEventListener = (t, fn) => docListeners.set(t, [...(docListeners.get(t) || []), fn]);
  const timers = [];
  const sandbox = {
    CSS: { escape: String },
    IN_TV: true, settings: { veraTvScreens: true, liteMode: "off" }, ICONS: { people: "<svg/>" }, PLUGIN_VERSION: "1",
    currentRoute: () => route, log() {}, bundledTv2Css: () => "", document: doc,
    window: {
      innerWidth: 1280, innerHeight: 720, matchMedia: () => ({ matches: false }), StremioEnhancedAPI: {},
      addEventListener(t, fn) { listeners.set(t, [...(listeners.get(t) || []), fn]); },
    },
    location: { hash },
    getComputedStyle: (el) => ({ order: el.dataset.order || "0", visibility: "visible" }),
    viewers: { current: () => ({ id: "v1", name: "Sam" }), list: () => ({ list: [] }) },
    setTimeout: (fn) => timers.push(fn), clearTimeout() {}, setInterval() {}, clearInterval() {}, Date, console,
  };
  vm.createContext(sandbox);
  loadTv2Screen(sandbox, "core");
  loadTv2Screen(sandbox, "extras");
  const T = vm.runInContext("VERA_TV2", sandbox);
  const add = (tag, cls, parent, rect = [0, 0, 10, 10]) => {
    const el = doc.createElement(tag);
    el.className = cls;
    const [left, top, width, height] = rect;
    el._rect = { left, top, width, height, right: left + width, bottom: top + height };
    el.offsetWidth = width;
    el.offsetHeight = height;
    parent.appendChild(el);
    return el;
  };
  const app = add("div", "", doc.body);
  app.id = "app";
  const send = (type, key) => {
    const ev = {
      type, key, keyCode: 0, target: doc.activeElement, defaultPrevented: false, stopped: false,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, stopImmediatePropagation() { this.stopped = true; },
    };
    for (const fn of listeners.get(type) || []) { fn(ev); if (ev.stopped) break; }
    return ev;
  };
  const focusIn = (el) => {
    el.focus();
    for (const fn of docListeners.get("focusin") || []) fn({ type: "focusin", target: el });
  };
  return { doc, app, add, T, send, focusIn, sandbox, runTimers: () => timers.splice(0).forEach((fn) => fn()) };
}

test("The avatar menu opens on its first option and closes back to the avatar", () => {
  const p = boot("board", "#/");
  const bar = p.add("nav", "horizontal-nav-bar-1", p.app);
  const avatar = p.add("div", "nav-menu-popup-label-1", bar);
  p.T.ensure();
  const open = () => {
    const menu = p.add("div", "nav-menu-container-1 vera-tv2-menu", avatar);
    const second = p.add("div", "vera-tv2-item", menu);
    second.dataset.order = "2";
    const hidden = p.add("div", "vera-tv2-item vera-tv2-hide", menu);
    hidden.dataset.order = "0";
    const first = p.add("div", "vera-tv2-item", menu);
    first.dataset.order = "1";
    return { menu, first, second };
  };

  avatar.focus();
  p.send("keydown", "Enter");
  let m = open();
  p.T.ensure();
  assert.equal(p.doc.activeElement, avatar, "OK is still down: its repeats would press the option");
  p.send("keyup", "Enter");
  p.runTimers();
  assert.equal(p.doc.activeElement, m.first);
  m.second.focus();
  p.T.ensure();
  assert.equal(p.doc.activeElement, m.second, "moving in the menu is left alone");
  m.menu.remove();
  p.T.ensure();
  assert.equal(p.doc.activeElement, avatar);

  // an option pressed on its own page: the menu closes with OK still down
  m = open();
  p.T.ensure();
  p.send("keydown", "Enter");
  m.menu.remove();
  p.T.ensure();
  assert.equal(p.doc.activeElement, p.doc.body, "OK's repeats would open the menu again");
  p.send("keyup", "Enter");
  p.runTimers();
  assert.equal(p.doc.activeElement, avatar);

  m = open();
  p.T.ensure();
  p.sandbox.location.hash = "#/settings";
  m.menu.remove();
  p.T.ensure();
  assert.equal(p.doc.activeElement, p.doc.body, "an option that opened a page doesn't pull the selection back");
});

test("The page comes in front of Discover, Library and Search while the avatar menu or a pop-up is open", () => {
  const css = read("vera/tv2/core.css");
  assert.match(css, /:is\(\.vera-tv2-on-browse, \.vera-tv2-on-lib, \.vera-tv2-on-search\) #app:has\(:is\(\[class\*="nav-menu-container"\], \[class\*="modal-container"\]\):not\(\.route-container:not\(:last-child\) \*\)\) \{\s*z-index: 90010 !important;/);
  assert.match(read("vera/tv2/library.css"), /\[class\*="library-content"\] \*,/, "Stremio's empty Library stays hidden");
});

test("Settings: Left goes to the open section, but not past an option further left or out of typed text", () => {
  const p = boot("settings", "#/settings");
  const box = p.add("div", "settings-container-1", p.app, [0, 61, 1280, 600]);
  const side = p.add("nav", "menu-1", box, [0, 61, 250, 600]);
  const other = p.add("button", "button-1", side, [10, 80, 200, 40]);
  const open = p.add("button", "button-1 selected", side, [10, 130, 200, 40]);
  const pane = p.add("div", "sections-container-1", box, [260, 61, 1000, 600]);
  p.add("button", "scrolled-off", pane, [700, -300, 40, 40]);
  const toggle = p.add("button", "toggle", pane, [900, 200, 60, 30]);
  const left = p.add("button", "minus", pane, [700, 300, 40, 40]);
  const right = p.add("button", "plus", pane, [800, 300, 40, 40]);
  const field = p.add("input", "field", pane, [700, 400, 200, 40]);
  field.value = "typed";
  const empty = p.add("input", "empty", pane, [700, 450, 200, 40]);
  empty.value = "";
  p.T.ensure();

  for (const el of [toggle, left, empty]) {
    el.focus();
    const ev = p.send("keydown", "ArrowLeft");
    assert.equal(p.doc.activeElement, open);
    assert.ok(ev.defaultPrevented);
  }
  for (const el of [right, field]) {
    el.focus();
    p.send("keydown", "ArrowLeft");
    assert.equal(p.doc.activeElement, el, `${el.className} keeps Left`);
  }

  // Stremio's news pop-up on Home, which is hidden underneath
  const hidden = p.add("div", "modal-container-1", p.app, [0, 0, 0, 0]);
  toggle.focus();
  p.send("keydown", "ArrowLeft");
  assert.equal(p.doc.activeElement, open);
  hidden._rect = { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 };
  toggle.focus();
  p.send("keydown", "ArrowLeft");
  assert.equal(p.doc.activeElement, toggle, "a pop-up in front keeps its keys");
  hidden.remove();

  // Right: back to the option Left came from, or the first one on screen once another section is open
  left.focus();
  p.send("keydown", "ArrowLeft");
  assert.equal(p.doc.activeElement, open);
  assert.ok(p.send("keydown", "ArrowRight").defaultPrevented);
  assert.equal(p.doc.activeElement, left);
  p.send("keydown", "ArrowLeft");
  open.className = "button-1";
  other.className = "button-1 selected";
  other.focus();
  p.send("keydown", "ArrowRight");
  assert.equal(p.doc.activeElement, toggle);
});

test("Library, signed out: one message and a Log in button the remote can reach", () => {
  const js = read("vera/tv2/library.js");
  assert.match(js, /Log in to see your library<\/p><button class="vera-tv2-btn" data-row="lempty" data-k="l-login" data-act="llogin">/);
  assert.match(js, /chipBtns\[0\] \|\| cards\[0\] \|\| state\.root\.querySelector\('\[data-row="lempty"\]'\)/, "Down from the bar reaches it");
  assert.match(js, /act === "llogin"\) \{\s*location\.hash = "#\/intro\?form=login";/);
  assert.match(read("vera/tv2/library.css"), /\[class\*="placeholder"\] \* \{\s*visibility: hidden !important;/);
});

test("Who's watching and Vera's windows keep the selection from Stremio's news pop-up", () => {
  // react-focus-lock (Stremio's pop-ups) leaves anything inside data-no-focus-lock alone. It looks after the
  // focus event, so the older windows get the mark as the selection enters them
  assert.match(readTv2Screen("who"), /root\.setAttribute\("data-no-focus-lock", "true"\)/);
  const p = boot("board", "#/");
  p.T.ensure();
  p.T.openModal({ kind: "center", html: "<button>OK</button>" });
  assert.equal(p.doc.querySelector(".vera-tv2-modal").getAttribute("data-no-focus-lock"), "true");
  p.T.closeAllModals();

  assert.equal(p.T.showFinding({ title: "Dune" }).getAttribute("data-no-focus-lock"), "true", "Finding a stream");

  const old = p.add("div", "dxe-modal", p.doc.body);
  p.focusIn(p.add("button", "ok", old));
  assert.equal(old.getAttribute("data-no-focus-lock"), "true");
});

test("Closing one of Stremio's pop-ups gives the selection back, once OK is up", () => {
  const p = boot("discover", "#/discover");
  p.T.ensure();
  const screen = p.add("div", "vera-tv2-browse vera-tv2-added", p.doc.body);
  p.add("button", "first", screen).dataset.k = "dt-0";
  const card = p.add("button", "card", screen);
  card.dataset.k = "c-4";
  const popUp = () => {
    const el = p.add("div", "modal-container-1", p.app);
    p.focusIn(p.add("button", "close-button", el));
    p.T.ensure();
    return () => { el.remove(); p.doc.activeElement = p.doc.body; p.T.ensure(); };
  };
  p.focusIn(card);
  popUp()();
  assert.equal(p.doc.activeElement, card);

  // closed with OK, which is still down
  const close = popUp();
  p.send("keydown", "Enter");
  close();
  assert.equal(p.doc.activeElement, p.doc.body);
  p.send("keyup", "Enter");
  p.runTimers();
  assert.equal(p.doc.activeElement, card);

  // the screen was drawn again behind the pop-up
  const closeAgain = popUp();
  card.remove();
  const again = p.add("button", "card", screen);
  again.dataset.k = "c-4";
  closeAgain();
  assert.equal(p.doc.activeElement, again);
});

test("A pop-up left open on the page before doesn't pull the selection on the next one", () => {
  const p = boot("board", "#/");
  p.T.ensure();
  const el = p.add("div", "modal-container-1", p.app);
  p.T.ensure();
  // Stremio hides the page that was left, with its pop-up still in it
  el._rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  p.sandbox.currentRoute = () => "discover";
  const screen = p.add("div", "vera-tv2-browse vera-tv2-added", p.doc.body);
  p.add("button", "first", screen).dataset.k = "dt-0";
  p.doc.activeElement = p.doc.body;
  p.T.ensure();
  assert.equal(p.doc.activeElement, p.doc.body);
});

test("Closing a pop-up goes back to the button it was opened from, else to its own spare", () => {
  const p = boot("board", "#/");
  p.T.ensure();
  const spare = p.add("button", "spare", p.app, [0, 0, 40, 40]);
  const opener = p.add("button", "opener", p.app, [0, 100, 40, 40]);
  const openFrom = (el) => {
    el.focus();
    const w = p.T.openModal({ kind: "center", html: "<button>OK</button>", restoreSelector: ".spare" });
    p.doc.body.focus();
    p.doc.activeElement = p.doc.body;
    return w;
  };
  openFrom(opener).close(true);
  assert.equal(p.doc.activeElement, opener);

  // the button left the page while the pop-up was open (the avatar menu closes itself)
  const w = openFrom(opener);
  opener.remove();
  w.close(true);
  assert.equal(p.doc.activeElement, spare);
});

test("Home: a row hidden in Customise Home (or by Video rows only) stays hidden on TV", () => {
  // `.dx-row-off { display: none !important }` loses to any TV2 rule that also says !important
  const css = read("vera/tv2/home.css").replace(/\/\*[\s\S]*?\*\//g, "");
  let checked = 0;
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/display:\s*(?!none)[\w-]+\s*!important/.test(body)) continue;
    for (const sel of selectors.split(",").map((x) => x.trim())) {
      if (!/\[class\*="(board|meta)-row"\][^ >]*$/.test(sel)) continue;
      checked += 1;
      assert.match(sel, /:not\(\.dx-row-off\)$/, sel);
    }
  }
  assert.equal(checked, 2);
});
