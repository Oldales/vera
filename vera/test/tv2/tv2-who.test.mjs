import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { repoRoot } from "../repo.mjs";
import { createFakeTimers, createTv2Dom, loadTv2Screen } from "../tv2-dom.mjs";

const whoCssPath = join(repoRoot, "vera/tv2/who.css");
const whoCss = readFileSync(whoCssPath, "utf8");

function createFakeDom() {
  const { doc, win, makeEvent } = createTv2Dom({
    activeElement: "body",
    defaultRect: { left: 100, top: 100, right: 200, bottom: 140, width: 100, height: 40 },
  });
  const { setTimeout, clearTimeout, flushTimers } = createFakeTimers();
  return { doc, win, makeEvent, setTimeout, clearTimeout, flushTimers };
}

function createSandbox(opts = {}) {
  const { doc, win, makeEvent, setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout, flushTimers } = createFakeDom();
  const storeMap = new Map(Object.entries(opts.store || {}));
  const sessionMap = new Map(Object.entries(opts.session || {}));

  const viewersList = opts.viewers || [
    { id: "v1", name: "Alice", colour: "#e50914" },
    { id: "v2", name: "Bob", colour: "#2f80ff", veraPin: "1" },
    { id: "v3", name: "Kiddo", colour: "#1db954", kids: 7 },
  ];
  let currentViewerId = opts.currentViewer || viewersList[0].id;
  const calls = { select: [], add: [], remove: [], rename: [], setKids: [], setLook: [], origOpen: 0, origMaybeShow: 0, stremioSwitch: [], stremioUnlock: [], stremioCreate: [], stremioUpdate: [], stremioRemove: [], vaultPrompt: 0 };

  const store = {
    ready: Promise.resolve(),
    get: (k, d = null) => (storeMap.has(k) ? storeMap.get(k) : d),
    set: (k, v) => { if (v === null) storeMap.delete(k); else storeMap.set(k, v); },
  };

  const settings = {
    veraTvScreens: true,
    whoIsWatching: true,
    liteMode: "off",
    ...(opts.settings || {}),
  };

  const viewers = {
    list: () => ({ list: viewersList, current: currentViewerId }),
    current: () => viewersList.find((x) => x.id === currentViewerId) || viewersList[0],
    select(id) { calls.select.push(id); currentViewerId = id; },
    add(name) {
      const v = { id: "v_new_" + (viewersList.length + 1), name, colour: "#f5a524" };
      viewersList.push(v);
      calls.add.push(v);
      return v;
    },
    rename(id, name) {
      calls.rename.push([id, name]);
      const v = viewersList.find((x) => x.id === id);
      if (v) v.name = name;
    },
    setLook(id, change) {
      calls.setLook.push([id, change]);
      const v = viewersList.find((x) => x.id === id);
      if (v) Object.assign(v, change);
    },
    setKids(id, age) {
      calls.setKids.push([id, age]);
      const v = viewersList.find((x) => x.id === id);
      if (v) {
        if (age) v.kids = age;
        else delete v.kids;
      }
    },
    remove(id) {
      calls.remove.push(id);
      const idx = viewersList.findIndex((x) => x.id === id);
      if (idx >= 0) viewersList.splice(idx, 1);
      if (currentViewerId === id && viewersList[0]) currentViewerId = viewersList[0].id;
    },
    anyKids: () => viewersList.some((x) => Number(x.kids) > 0),
  };

  const parentPin = {
    async hash(pin) { return "hash:" + pin; },
    isSet: () => !!store.get("parentPin", null),
  };

  const veraStremio = opts.veraStremio || {
    on: () => false,
    adminNow: () => false,
    max: 6,
    locked: () => false,
    needsPin: () => false,
    avatars: () => [],
    avatarOf: () => null,
    readOnce: true,
    read: async () => null,
  };

  const whoIsWatching = {
    el: null,
    open() { calls.origOpen++; },
    close() { this.el = null; },
    render() {},
    back() { this.close(); },
    async maybeShow() { calls.origMaybeShow++; },
  };

  const ctx = {
    __VERA_TARGET__: opts.target !== undefined ? opts.target : "tv",
    IN_TV: opts.inTv !== undefined ? opts.inTv : true,
    settings,
    store,
    viewers,
    parentPin,
    veraStremio,
    whoIsWatching,
    restrict: { kidsAge: () => Number(viewers.current().kids) || 0 },
    hero: opts.hero || { items: [] },
    stremioLibrary: opts.stremioLibrary || (() => []),
    veraSyncVaultPrompt: async () => { calls.vaultPrompt++; },
    KID_LEVELS: [{ age: 7, label: "up to 7" }, { age: 12, label: "up to 12" }, { age: 15, label: "up to 15" }],
    VERA_COLOURS: ["#e50914", "#2f80ff", "#1db954", "#f5a524"],
    VERA_PICTURES: ["🦊", "🐼", "🐯", "🦁"],
    veraColour: (x) => (x && (x.avatarColour || x.colour)) || "#e50914",
    veraPicture: (x) => (x && x.icon) || "",
    veraImage: (x) => (x && x.avatarImage) || "",
    veraAvatar: (x) => {
      if (x && x.avatarImage) return `${x.name[0]}<img class="vera-avatar-img" src="${x.avatarImage}">`;
      if (x && x.icon) return `<span class="vera-pic-big">${x.icon}</span>`;
      return String((x && x.name && x.name[0]) || "?").toUpperCase();
    },
    bundledTv2Css: () => whoCss,
    currentRoute: () => opts.route || "board",
    ICONS: { people: "<svg></svg>" },
    CSS: { escape: (s) => String(s).replace(/"/g, '\\"') },
    document: doc,
    window: win,
    location: { hash: "#/" },
    sessionStorage: {
      getItem: (k) => (sessionMap.has(k) ? sessionMap.get(k) : null),
      setItem: (k, v) => sessionMap.set(k, String(v)),
    },
    log: () => {},
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    Date,
    Math,
    Array,
    Object,
    Set,
    Map,
    WeakSet,
    Promise,
    Number,
    String,
  };

  vm.createContext(ctx);
  loadTv2Screen(ctx, "core");
  loadTv2Screen(ctx, "who");
  vm.runInContext('this.__exported = { VERA_TV2: typeof VERA_TV2 !== "undefined" ? VERA_TV2 : null, veraTvScreens: typeof VERA_TV2 !== "undefined" ? VERA_TV2 : null, whoIsWatching };', ctx);
  return {
    ...ctx.__exported,
    doc,
    win,
    makeEvent,
    flushTimers,
    storeMap,
    sessionMap,
    calls,
    settings,
    viewersList,
    getCurrentViewer: () => currentViewerId,
  };
}

const flushMicrotasks = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

describe("Vera TV2 Step 2: Who's watching + Welcome", () => {
  test("who.css scales mockup dimensions ÷ 1.5 and keeps all fonts >= 12px", () => {
    assert.match(whoCss, /width:\s*153px;\s*height:\s*153px;\s*border-radius:\s*20px;/);
    assert.match(whoCss, /font-size:\s*42px;/);
    assert.match(whoCss, /font:\s*37px\/1 'Bebas Neue'/);
    assert.match(whoCss, /left:\s*51px;\s*top:\s*23px;/);
    assert.match(whoCss, /font:\s*160px\/1 'Bebas Neue'/);
    assert.match(whoCss, /blur\(24px\)\s+brightness\(0\.38\)/);
    assert.match(whoCss, /box-shadow:\s*0 0 0 4px #ffffff;/);
    const fontSizes = [...whoCss.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]));
    assert.ok(fontSizes.length > 0);
    for (const sz of fontSizes) assert.ok(sz >= 12, `font-size ${sz}px must be >= 12px`);
  });

  test("renders Who's watching screen with tiles, badges, dashed Add profile, hint, and Manage profiles", () => {
    const sb = createSandbox({
      stremioLibrary: () => [{ _id: "tt1234567", state: { lastWatched: "2026-11-30T10:00:00Z" } }],
    });
    sb.whoIsWatching.open();

    const who = sb.doc.querySelector(".vera-tv2-who");
    assert.ok(who, "Who's watching overlay is mounted");
    assert.equal(sb.whoIsWatching.el, who, "whoIsWatching.el points to TV2 overlay");

    const blur = who.querySelector(".vera-tv2-who-blur");
    assert.ok(blur && blur.getAttribute("src").includes("tt1234567"), "renders blurred backdrop image");
    assert.equal(who.querySelector(".vera-tv2-who-wm").textContent, "VERA");
    assert.equal(who.querySelector("h1").textContent, "Who's watching?");

    const tiles = who.querySelectorAll("[data-who-tile]");
    assert.equal(tiles.length, 3);
    assert.equal(tiles[0].querySelector(".vera-tv2-who-nm").textContent, "Alice");
    assert.equal(tiles[0].querySelector(".vera-tv2-who-lk").textContent, "");
    assert.equal(tiles[1].querySelector(".vera-tv2-who-nm").textContent, "Bob");
    assert.equal(tiles[1].querySelector(".vera-tv2-who-lk").textContent, "PIN");
    assert.equal(tiles[2].querySelector(".vera-tv2-who-nm").textContent, "Kiddo");
    assert.equal(tiles[2].querySelector(".vera-tv2-who-lk").textContent, "Kids");

    const add = who.querySelector("[data-who-add]");
    assert.ok(add && add.classList.contains("vera-tv2-who-add"));
    assert.equal(add.querySelector(".vera-tv2-who-nm").textContent, "Add profile");

    assert.equal(who.querySelector(".vera-tv2-who-hint").textContent, "Hold OK on a profile to edit it");
    assert.equal(who.querySelectorAll("[data-edit]").length, 0, "no inline Edit button");
    assert.equal(who.querySelector("[data-who-manage]").textContent, "Manage profiles");
    assert.equal(sb.calls.origOpen, 0, "did not fall back to legacy picker");
  });

  test("respects veraStremio.adminNow() and profile limits for Add profile & Manage profiles, and liteMode skips blur", () => {
    const sbNonAdmin = createSandbox({
      settings: { liteMode: "on" },
      viewers: [
        { id: "m1", name: "Main", stremioId: "m1", stremioMaster: "1", stremioPin: "1" },
        { id: "m2", name: "Guest", stremioId: "m2" },
      ],
      currentViewer: "m2",
      veraStremio: {
        on: () => true,
        adminNow: () => false,
        max: 6,
        locked: () => false,
        needsPin: () => false,
        avatars: () => [],
        avatarOf: () => null,
        readOnce: true,
      },
      hero: { items: [{ background: "https://example.test/bg.jpg" }] },
    });
    sbNonAdmin.whoIsWatching.open();
    const who = sbNonAdmin.doc.querySelector(".vera-tv2-who");
    assert.ok(who.classList.contains("no-blur"), "no-blur class set in liteMode");
    assert.equal(who.querySelector("[data-who-add]"), null, "Add profile hidden for non-admin");
    assert.equal(who.querySelector("[data-who-manage]"), null, "Manage profiles hidden for non-admin");
    assert.equal(who.querySelector("[data-who-tile=\"m1\"] .vera-tv2-who-lk").textContent, "Admin · PIN");
  });

  test("D-pad navigation moves across tiles, Add profile, and Manage profiles", () => {
    const sb = createSandbox();
    sb.whoIsWatching.open();
    const who = sb.doc.querySelector(".vera-tv2-who");
    const tiles = who.querySelectorAll("[data-who-tile]");
    const add = who.querySelector("[data-who-add]");
    const mg = who.querySelector("[data-who-manage]");

    assert.equal(sb.doc.activeElement, tiles[0], "current profile starts focused");
    sb.win.dispatchEvent(sb.makeEvent("keydown", { key: "ArrowRight" }));
    assert.equal(sb.doc.activeElement, tiles[1]);
    sb.win.dispatchEvent(sb.makeEvent("keydown", { key: "ArrowRight" }));
    assert.equal(sb.doc.activeElement, tiles[2]);
    sb.win.dispatchEvent(sb.makeEvent("keydown", { key: "ArrowRight" }));
    assert.equal(sb.doc.activeElement, add);
    sb.win.dispatchEvent(sb.makeEvent("keydown", { key: "ArrowDown" }));
    assert.equal(sb.doc.activeElement, mg);
    sb.win.dispatchEvent(sb.makeEvent("keydown", { key: "ArrowUp" }));
    assert.equal(sb.doc.activeElement, add, "Up returns to last focused tile in row");
    sb.win.dispatchEvent(sb.makeEvent("keydown", { key: "ArrowLeft" }));
    assert.equal(sb.doc.activeElement, tiles[2]);
  });

  test("PIN pad verifies wrong vs right PIN before switching profile and plays 2s Welcome", async () => {
    const sb = createSandbox({
      store: { parentPin: "hash:4321" },
    });
    sb.whoIsWatching.open();

    // Pick Bob (PIN-protected)
    const bobTile = sb.doc.querySelector('[data-who-tile="v2"]');
    bobTile.click();
    await flushMicrotasks();

    const pinModal = sb.doc.querySelector(".vera-tv2-who-pin");
    assert.ok(pinModal, "PIN pad modal opened");
    assert.equal(pinModal.querySelectorAll(".vera-tv2-digits span").length, 4);
    assert.equal(pinModal.querySelectorAll("[data-pin-digit]").length, 10);

    // Enter wrong PIN 1111 via keypad + OK
    for (const d of ["1", "1", "1", "1"]) pinModal.querySelector(`[data-pin-digit="${d}"]`).click();
    pinModal.querySelector("[data-pin-ok]").click();
    await flushMicrotasks();

    assert.equal(pinModal.querySelector(".vera-tv2-pin-status").textContent, "Wrong PIN. Try again.");
    assert.equal(sb.calls.select.length, 0, "does not switch on wrong PIN");
    assert.ok(sb.doc.querySelector(".vera-tv2-who-pin"), "PIN pad stays open");

    // Enter right PIN 4321 via physical keyboard digits + OK
    for (const d of ["4", "3", "2", "1"]) sb.win.dispatchEvent(sb.makeEvent("keydown", { key: d }));
    pinModal.querySelector("[data-pin-ok]").click();
    await flushMicrotasks();

    assert.deepEqual(sb.calls.select, ["v2"]);
    assert.equal(sb.doc.querySelector(".vera-tv2-who"), null, "Who's watching closed after switch");
    assert.equal(sb.doc.querySelector(".vera-tv2-who-pin"), null, "PIN modal closed");

    const welcome = sb.doc.querySelector(".vera-tv2-welcome");
    assert.ok(welcome, "Welcome overlay mounted");
    assert.equal(welcome.querySelector(".vera-tv2-welcome-v").textContent, "VERA");
    assert.equal(welcome.querySelector(".vera-tv2-welcome-t b").textContent, "Bob");

    sb.flushTimers(2200);
    assert.equal(sb.doc.querySelector(".vera-tv2-welcome"), null, "Welcome removed after animation");
  });

  test("reduced motion skips Welcome animation and shows toast on switch", async () => {
    const sb = createSandbox({
      settings: { liteMode: "on" },
      viewers: [
        { id: "v1", name: "Alice", colour: "#e50914" },
        { id: "v2", name: "Guest", colour: "#2f80ff" },
      ],
    });
    sb.whoIsWatching.open();
    sb.doc.querySelector('[data-who-tile="v2"]').click();
    await flushMicrotasks();

    assert.deepEqual(sb.calls.select, ["v2"]);
    assert.equal(sb.doc.querySelector(".vera-tv2-welcome"), null, "Welcome animation skipped in reduced motion");
    const toast = sb.doc.querySelector(".vera-tv2-toast");
    assert.ok(toast && toast.textContent.includes("Switched to Guest"));
  });

  test("Hold OK (600ms) opens Edit profile after PIN check, allows rename/colour/kids/delete", async () => {
    const sb = createSandbox({
      store: { parentPin: "hash:1234" },
    });
    sb.whoIsWatching.open();

    const aliceTile = sb.doc.querySelector('[data-who-tile="v1"]');
    aliceTile.focus();
    aliceTile.dispatchEvent(sb.makeEvent("keydown", { key: "Enter", target: aliceTile }));
    sb.flushTimers(600);
    await flushMicrotasks();

    // Since Kiddo is a kids profile and parentPin is set, PIN pad appears first
    const pinModal = sb.doc.querySelector(".vera-tv2-who-pin");
    assert.ok(pinModal, "PIN asked before editing when kids profile + parentPin exist");
    for (const d of ["1", "2", "3", "4"]) sb.win.dispatchEvent(sb.makeEvent("keydown", { key: d }));
    pinModal.querySelector("[data-pin-ok]").click();
    await flushMicrotasks();

    const editModal = sb.doc.querySelector(".vera-tv2-who-edit");
    assert.ok(editModal, "Edit profile modal opened after PIN verification");

    // Rename via keyboard modal (physical keyboard preserves case)
    editModal.querySelector("[data-edit-name]").click();
    const kbModal = sb.doc.querySelector(".vera-tv2-who-namekb");
    assert.ok(kbModal, "Name keyboard modal opened");
    kbModal.querySelector('[data-kb-key="clr"]').click();
    for (const ch of ["S", "a", "m"]) sb.win.dispatchEvent(sb.makeEvent("keydown", { key: ch }));
    kbModal.querySelector("[data-kb-done]").click();

    // Change colour and Kids limit
    editModal.querySelector('[data-edit-colour="#2f80ff"]').click();
    editModal.querySelector("[data-edit-kids]").click();
    editModal.querySelector("[data-edit-save]").click();
    await flushMicrotasks();

    assert.equal(sb.viewersList[0].name, "Sam");
    assert.equal(sb.viewersList[0].avatarColour, "#2f80ff");
    assert.equal(sb.viewersList[0].kids, 7);
    assert.equal(sb.doc.querySelector('[data-who-tile="v1"] .vera-tv2-who-nm').textContent, "Sam");
  });

  test("Menu key ('m') opens Edit profile and Back closes top modal before Who's watching", async () => {
    const sb = createSandbox({
      viewers: [
        { id: "v1", name: "Alice", colour: "#e50914" },
        { id: "v2", name: "Bob", colour: "#2f80ff" },
      ],
    });
    sb.whoIsWatching.open();
    const tile = sb.doc.querySelector('[data-who-tile="v1"]');
    tile.focus();
    tile.dispatchEvent(sb.makeEvent("keydown", { key: "m", target: tile }));
    await flushMicrotasks();
    assert.ok(sb.doc.querySelector(".vera-tv2-who-edit"), "m key opens Edit profile");

    // Back closes Edit modal first, keeping Who's watching open
    sb.win.dispatchEvent(sb.makeEvent("keydown", { key: "Escape" }));
    assert.equal(sb.doc.querySelector(".vera-tv2-who-edit"), null);
    assert.ok(sb.doc.querySelector(".vera-tv2-who"));

    // Second Back closes Who's watching
    sb.win.dispatchEvent(sb.makeEvent("keydown", { key: "Escape" }));
    assert.equal(sb.doc.querySelector(".vera-tv2-who"), null);
  });

  test("Stremio Premium PIN profile asks PIN via PIN pad and calls veraStremio.switchTo", async () => {
    let switchCalls = [];
    const sb = createSandbox({
      viewers: [
        { id: "m1", name: "Main", stremioId: "m1", stremioMaster: "1" },
        { id: "m2", name: "Dad", stremioId: "m2", stremioPin: "1" },
      ],
      currentViewer: "m1",
      veraStremio: {
        on: () => true,
        adminNow: () => true,
        max: 6,
        locked: () => false,
        needsPin: () => false,
        avatars: () => [],
        avatarOf: () => null,
        readOnce: true,
        async switchTo(id, pin) {
          switchCalls.push([id, pin]);
          return pin === "9876";
        },
      },
    });
    sb.whoIsWatching.open();
    sb.doc.querySelector('[data-who-tile="m2"]').click();
    await flushMicrotasks();

    const pinModal = sb.doc.querySelector(".vera-tv2-who-pin");
    assert.ok(pinModal);
    for (const d of ["0", "0", "0", "0"]) pinModal.querySelector(`[data-pin-digit="${d}"]`).click();
    pinModal.querySelector("[data-pin-ok]").click();
    await flushMicrotasks();
    assert.equal(pinModal.querySelector(".vera-tv2-pin-status").textContent, "Wrong PIN. Try again.");

    for (const d of ["9", "8", "7", "6"]) pinModal.querySelector(`[data-pin-digit="${d}"]`).click();
    pinModal.querySelector("[data-pin-ok]").click();
    await flushMicrotasks();
    assert.deepEqual(switchCalls, [["m2", "0000"], ["m2", "9876"]]);
    assert.equal(sb.doc.querySelector(".vera-tv2-who"), null);
    assert.equal(sb.doc.querySelector(".vera-tv2-welcome .vera-tv2-welcome-t b").textContent, "Dad");
  });

  test("Add profile and Manage profiles modals work and Delete respects confirmation + last-profile guard", async () => {
    const sb = createSandbox({
      viewers: [
        { id: "v1", name: "Alice", colour: "#e50914" },
        { id: "v2", name: "Bob", colour: "#2f80ff" },
      ],
    });
    sb.whoIsWatching.open();

    // Add profile
    sb.doc.querySelector("[data-who-add]").click();
    const addModal = sb.doc.querySelector(".vera-tv2-who-create");
    assert.ok(addModal);
    addModal.querySelector("[data-add-name]").click();
    const kb = sb.doc.querySelector(".vera-tv2-who-namekb");
    for (const ch of ["l", "e", "o"]) kb.querySelector(`[data-kb-key="${ch}"]`).click();
    kb.querySelector("[data-kb-done]").click();
    addModal.querySelector('[data-add-colour="#1db954"]').click();
    addModal.querySelector("[data-add-kids]").click();
    addModal.querySelector("[data-add-save]").click();
    await flushMicrotasks();

    assert.equal(sb.viewersList.length, 3);
    assert.equal(sb.viewersList[2].name, "leo");
    assert.equal(sb.viewersList[2].kids, 7);

    // Manage profiles -> anchored modal -> pick Leo -> Delete with confirmation
    sb.doc.querySelector("[data-who-manage]").click();
    await flushMicrotasks();
    const mgModal = sb.doc.querySelector(".vera-tv2-who-manage");
    assert.ok(mgModal && mgModal.classList.contains("vera-tv2-modal-anchored"));
    assert.ok(mgModal.querySelector("[data-mg-vault]"));
    mgModal.querySelector(`[data-mg-pick="${sb.viewersList[2].id}"]`).click();
    await flushMicrotasks();

    const editModal = sb.doc.querySelector(".vera-tv2-who-edit");
    assert.ok(editModal);
    editModal.querySelector("[data-edit-delete]").click();
    const confirmModal = sb.doc.querySelector(".vera-tv2-who-confirm");
    assert.ok(confirmModal);
    confirmModal.querySelector("[data-del-yes]").click();
    await flushMicrotasks();
    assert.equal(sb.viewersList.length, 2);
  });

  test("startup maybeShow shows once per session (sessionStorage guard) and Back/teardown clean up", async () => {
    const sb = createSandbox();
    await sb.whoIsWatching.maybeShow();
    assert.ok(sb.doc.querySelector(".vera-tv2-who"), "opens on initial start with multiple profiles");
    assert.equal(sb.sessionMap.get("vera.tv2.whoShown"), "1");

    // Back closes Who's watching
    sb.win.dispatchEvent(sb.makeEvent("keydown", { key: "Escape" }));
    assert.equal(sb.doc.querySelector(".vera-tv2-who"), null, "Back closes Who's watching");

    // Subsequent maybeShow (e.g. resuming from background) does NOT reopen
    await sb.whoIsWatching.maybeShow();
    assert.equal(sb.doc.querySelector(".vera-tv2-who"), null, "sessionStorage prevents reopening on resume");

    // Toggle New TV screens off -> teardown cleans up active overlay and delegates back to legacy whoIsWatching
    sb.whoIsWatching.open();
    assert.ok(sb.doc.querySelector(".vera-tv2-who"));
    sb.settings.veraTvScreens = false;
    sb.VERA_TV2.ensure();
    assert.equal(sb.doc.querySelector(".vera-tv2-who"), null, "teardown removes overlay");
    assert.equal(sb.whoIsWatching.el, null);

    sb.whoIsWatching.open();
    assert.equal(sb.calls.origOpen, 1, "falls back to original whoIsWatching.open when TV2 is off");
  });

  // ---- Codex Review A regressions ----
  const premium = (extra = {}) => ({
    on: () => true,
    adminNow: () => true,
    max: 6,
    locked: () => false,
    needsPin: () => false,
    avatars: () => [],
    avatarOf: () => null,
    readOnce: true,
    ...extra,
  });
  const premiumViewers = () => [
    { id: "m1", name: "Main", stremioId: "m1", stremioMaster: "1" },
    { id: "m2", name: "Dad", stremioId: "m2", stremioPin: "1" },
  ];
  const toastText = (sb) => {
    const t = sb.doc.querySelector(".vera-tv2-toast");
    return t ? t.textContent : "";
  };
  const holdOk = async (sb, id) => {
    const tile = sb.doc.querySelector(`[data-who-tile="${id}"]`);
    tile.focus();
    tile.dispatchEvent(sb.makeEvent("keydown", { key: "m", target: tile }));
    await flushMicrotasks();
  };
  const manageAndPick = async (sb, id) => {
    sb.doc.querySelector("[data-who-manage]").click();
    await flushMicrotasks();
    const pick = sb.doc.querySelector(`.vera-tv2-who-manage [data-mg-pick="${id}"]`);
    assert.ok(pick, `Manage profiles lists ${id}`);
    pick.click();
    await flushMicrotasks();
  };
  const typePin = async (sb, digits) => {
    const pad = sb.doc.querySelector(".vera-tv2-who-pin");
    for (const d of digits) pad.querySelector(`[data-pin-digit="${d}"]`).click();
    pad.querySelector("[data-pin-ok]").click();
    await flushMicrotasks();
    return pad;
  };
  const captureModals = (sb) => {
    const seen = [];
    const orig = sb.VERA_TV2.openModal;
    sb.VERA_TV2.openModal = (opts) => {
      const entry = orig(opts);
      seen.push({ opts, entry });
      return entry;
    };
    return seen;
  };

  test("Manage profiles exposes Set/Change parental PIN even when Stremio Premium is active", async () => {
    const sb = createSandbox({ viewers: premiumViewers(), currentViewer: "m1", veraStremio: premium() });
    sb.whoIsWatching.open();
    sb.doc.querySelector("[data-who-manage]").click();
    await flushMicrotasks();

    const mg = sb.doc.querySelector(".vera-tv2-who-manage");
    assert.ok(mg, "Manage profiles modal opened");
    const pinRow = mg.querySelector("[data-mg-pin]");
    assert.ok(pinRow, "Set parental PIN row shown under Stremio Premium");
    assert.match(pinRow.textContent, /Set parental PIN/);
    assert.match(pinRow.textContent, /Off/);

    // Clicking Set parental PIN sets a Vera parental PIN from TV
    pinRow.click();
    await flushMicrotasks();
    const pad = sb.doc.querySelector(".vera-tv2-who-pin");
    assert.ok(pad, "PIN pad opened");
    assert.equal(pad.querySelector("h2").textContent, "Set parental PIN");
    await typePin(sb, "5678");
    assert.equal(sb.storeMap.get("parentPin"), "hash:5678");

    // Reopening Manage profiles now shows Change parental PIN / On
    sb.doc.querySelector("[data-who-manage]").click();
    await flushMicrotasks();
    const mg2 = sb.doc.querySelector(".vera-tv2-who-manage");
    const pinRow2 = mg2.querySelector("[data-mg-pin]");
    assert.ok(pinRow2);
    assert.match(pinRow2.textContent, /Change parental PIN/);
    assert.match(pinRow2.textContent, /On/);
  });

  test("Hold OK and Manage profiles share one check: unlocked Admin editing a Stremio PIN profile without parental PIN or verifier gets choice modal", async () => {
    for (const path of ["hold", "manage"]) {
      // 1. Cancel aborts edit and restores focus cleanly
      const sbCancel = createSandbox({ viewers: premiumViewers(), currentViewer: "m1", veraStremio: premium() });
      const seen = captureModals(sbCancel);
      sbCancel.whoIsWatching.open();
      if (path === "hold") await holdOk(sbCancel, "m2");
      else await manageAndPick(sbCancel, "m2");

      const choice = sbCancel.doc.querySelector(".vera-tv2-who-stremio-pin");
      assert.ok(choice, `${path}: choice modal opened (no dead-end)`);
      assert.equal(sbCancel.doc.querySelector(".vera-tv2-who-edit"), null, `${path}: edit waits for choice`);
      assert.equal(sbCancel.doc.querySelector(".vera-tv2-who-pin"), null, `${path}: no PIN pad yet`);
      assert.equal(
        choice.querySelector("p").textContent,
        "Dad has a Stremio PIN. Set a Vera parental PIN to lock profile editing on this TV, or continue editing as the main profile."
      );
      const modalRec = seen.find((x) => x.opts.className === "vera-tv2-who-stremio-pin");
      assert.equal(typeof modalRec.opts.onKeyDown, "function", `${path}: choice modal wires 2D onKeyDown`);

      // Verify arrow navigation across Set parental PIN -> Continue as main profile -> Cancel
      const setBtn = choice.querySelector("[data-spin-setpin]");
      const contBtn = choice.querySelector("[data-spin-continue]");
      const cancelBtn = choice.querySelector("[data-spin-cancel]");
      assert.equal(sbCancel.doc.activeElement, setBtn, `${path}: Set parental PIN focused first`);
      sbCancel.win.dispatchEvent(sbCancel.makeEvent("keydown", { key: "ArrowDown", target: setBtn }));
      assert.equal(sbCancel.doc.activeElement, contBtn, `${path}: Down moves to Continue as main profile`);
      sbCancel.win.dispatchEvent(sbCancel.makeEvent("keydown", { key: "ArrowDown", target: contBtn }));
      assert.equal(sbCancel.doc.activeElement, cancelBtn, `${path}: Down moves to Cancel`);
      sbCancel.win.dispatchEvent(sbCancel.makeEvent("keydown", { key: "ArrowUp", target: cancelBtn }));
      assert.equal(sbCancel.doc.activeElement, contBtn, `${path}: Up returns from Cancel`);

      cancelBtn.click();
      await flushMicrotasks();
      assert.equal(sbCancel.doc.querySelector(".vera-tv2-who-stremio-pin"), null, `${path}: choice modal closed on Cancel`);
      assert.equal(sbCancel.doc.querySelector(".vera-tv2-who-edit"), null, `${path}: Cancel aborts edit`);
      const expectedAnchor = path === "hold"
        ? sbCancel.doc.querySelector('[data-who-tile="m2"]')
        : sbCancel.doc.querySelector("[data-who-manage]");
      assert.equal(sbCancel.doc.activeElement, expectedAnchor, `${path}: Cancel restores focus cleanly`);
      assert.equal(typeof sbCancel.VERA_TV2.get("who").authorizeEdit, "function");

      // 2. Continue as main profile proceeds straight to Edit profile
      const sbCont = createSandbox({ viewers: premiumViewers(), currentViewer: "m1", veraStremio: premium() });
      sbCont.whoIsWatching.open();
      if (path === "hold") await holdOk(sbCont, "m2");
      else await manageAndPick(sbCont, "m2");
      sbCont.doc.querySelector(".vera-tv2-who-stremio-pin [data-spin-continue]").click();
      await flushMicrotasks();
      assert.equal(sbCont.doc.querySelector(".vera-tv2-who-stremio-pin"), null);
      assert.ok(sbCont.doc.querySelector(".vera-tv2-who-edit"), `${path}: Continue as main profile opens Edit profile`);

      // 3. Set parental PIN -> cancelling PIN pad aborts edit; completing PIN pad saves PIN and opens Edit profile
      const sbSet = createSandbox({ viewers: premiumViewers(), currentViewer: "m1", veraStremio: premium() });
      sbSet.whoIsWatching.open();
      if (path === "hold") await holdOk(sbSet, "m2");
      else await manageAndPick(sbSet, "m2");
      sbSet.doc.querySelector(".vera-tv2-who-stremio-pin [data-spin-setpin]").click();
      await flushMicrotasks();
      const padCancel = sbSet.doc.querySelector(".vera-tv2-who-pin");
      assert.ok(padCancel, `${path}: Set parental PIN opens PIN pad`);
      padCancel.querySelector("[data-pin-cancel]").click();
      await flushMicrotasks();
      assert.equal(sbSet.doc.querySelector(".vera-tv2-who-edit"), null, `${path}: cancelling Set parental PIN aborts edit`);
      assert.equal(sbSet.storeMap.get("parentPin"), undefined);

      // Now complete Set parental PIN -> proceeds directly to Edit profile
      if (path === "hold") await holdOk(sbSet, "m2");
      else await manageAndPick(sbSet, "m2");
      sbSet.doc.querySelector(".vera-tv2-who-stremio-pin [data-spin-setpin]").click();
      await flushMicrotasks();
      await typePin(sbSet, "2468");
      assert.equal(sbSet.storeMap.get("parentPin"), "hash:2468", `${path}: parental PIN saved`);
      assert.ok(sbSet.doc.querySelector(".vera-tv2-who-edit"), `${path}: Edit profile opens immediately after setting PIN`);

      // Subsequent edit now requires the new Vera parental PIN (no choice modal)
      sbSet.VERA_TV2.closeAllModals();
      await holdOk(sbSet, "m2");
      assert.equal(sbSet.doc.querySelector(".vera-tv2-who-stremio-pin"), null, `${path}: choice modal not shown once parental PIN is set`);
      const verifyPad = sbSet.doc.querySelector(".vera-tv2-who-pin");
      assert.ok(verifyPad && verifyPad.querySelector("h2").textContent === "Parental PIN", `${path}: requires parental PIN now`);
    }
  });

  test("non-Admin profiles and locked Admin sessions still cannot bypass restrictions to edit other profiles", async () => {
    // Non-Admin holding OK on another profile (with or without Stremio PIN) is refused
    const sbNonAdmin = createSandbox({
      viewers: [
        { id: "m1", name: "Main", stremioId: "m1", stremioMaster: "1", stremioPin: "1" },
        { id: "m2", name: "Guest", stremioId: "m2" },
        { id: "m3", name: "Dad", stremioId: "m3", stremioPin: "1" },
      ],
      currentViewer: "m2",
      veraStremio: premium({ adminNow: () => false }),
    });
    sbNonAdmin.whoIsWatching.open();
    assert.equal(sbNonAdmin.doc.querySelector("[data-who-manage]"), null, "Manage profiles hidden for non-Admin");
    await holdOk(sbNonAdmin, "m1");
    assert.equal(sbNonAdmin.doc.querySelector(".vera-tv2-who-edit"), null, "non-Admin cannot edit Admin");
    assert.equal(sbNonAdmin.doc.querySelector(".vera-tv2-who-stremio-pin"), null, "no choice modal for non-Admin");
    assert.match(toastText(sbNonAdmin), /Only the main profile can edit other profiles/);

    await holdOk(sbNonAdmin, "m3");
    assert.equal(sbNonAdmin.doc.querySelector(".vera-tv2-who-edit"), null, "non-Admin cannot edit other PIN profile");
    assert.equal(sbNonAdmin.doc.querySelector(".vera-tv2-who-stremio-pin"), null);

    // Non-Admin CAN still edit their own look when their own profile has no PIN
    await holdOk(sbNonAdmin, "m2");
    const ownEdit = sbNonAdmin.doc.querySelector(".vera-tv2-who-edit");
    assert.ok(ownEdit, "non-Admin can open own look editor");
    assert.equal(ownEdit.querySelector("[data-edit-name]"), null, "non-Admin own editor is look-only");
    assert.equal(ownEdit.querySelector("[data-edit-pin]"), null, "non-Admin cannot change PIN");

    // Admin whose session is still locked CANNOT use choice modal to edit another Stremio PIN profile
    const sbLockedAdmin = createSandbox({
      viewers: premiumViewers(),
      currentViewer: "m1",
      veraStremio: premium({ locked: () => true }),
    });
    sbLockedAdmin.whoIsWatching.open();
    await holdOk(sbLockedAdmin, "m2");
    assert.equal(sbLockedAdmin.doc.querySelector(".vera-tv2-who-stremio-pin"), null, "locked Admin gets no bypass choice modal");
    assert.equal(sbLockedAdmin.doc.querySelector(".vera-tv2-who-edit"), null, "locked Admin cannot edit another PIN profile");
    assert.match(toastText(sbLockedAdmin), /Dad has a Stremio PIN/);
  });

  test("a Stremio PIN profile is edited only after veraStremio.verifyPin accepts its PIN, from both Hold OK and Manage profiles", async () => {
    for (const path of ["hold", "manage"]) {
      const checked = [];
      const sb = createSandbox({
        viewers: premiumViewers(),
        currentViewer: "m1",
        veraStremio: premium({
          async verifyPin(id, pin) { checked.push([id, pin]); return pin === "2468"; },
          async switchTo() { throw new Error("must not switch profiles to check a PIN"); },
        }),
      });
      sb.whoIsWatching.open();
      if (path === "hold") await holdOk(sb, "m2");
      else await manageAndPick(sb, "m2");
      const pad = sb.doc.querySelector(".vera-tv2-who-pin");
      assert.ok(pad, `${path}: Dad's PIN asked`);
      assert.equal(pad.querySelector("h2").textContent, "Dad's PIN");
      await typePin(sb, "1111");
      assert.equal(pad.querySelector(".vera-tv2-pin-status").textContent, "Wrong PIN. Try again.");
      assert.equal(sb.doc.querySelector(".vera-tv2-who-edit"), null, `${path}: wrong PIN, no edit`);
      await typePin(sb, "2468");
      assert.ok(sb.doc.querySelector(".vera-tv2-who-edit"), `${path}: right PIN, Edit profile`);
      assert.deepEqual(checked, [["m2", "1111"], ["m2", "2468"]]);
    }
  });

  test("with a parental PIN set, a Stremio PIN profile asks the parental PIN; Manage's own parental PIN covers the pick", async () => {
    const sb = createSandbox({ viewers: premiumViewers(), currentViewer: "m1", veraStremio: premium(), store: { parentPin: "hash:1357" } });
    sb.whoIsWatching.open();
    await holdOk(sb, "m2");
    const pad = sb.doc.querySelector(".vera-tv2-who-pin");
    assert.equal(pad.querySelector("h2").textContent, "Parental PIN");
    await typePin(sb, "9999");
    assert.equal(sb.doc.querySelector(".vera-tv2-who-edit"), null);
    await typePin(sb, "1357");
    assert.ok(sb.doc.querySelector(".vera-tv2-who-edit"));

    // Local profiles: Manage profiles asks the parental PIN once, then a locked profile opens without a second ask
    const local = createSandbox({ store: { parentPin: "hash:1234" } });
    local.whoIsWatching.open();
    local.doc.querySelector("[data-who-manage]").click();
    await flushMicrotasks();
    await typePin(local, "1234");
    local.doc.querySelector('.vera-tv2-who-manage [data-mg-pick="v2"]').click();
    await flushMicrotasks();
    assert.equal(local.doc.querySelector(".vera-tv2-who-pin"), null, "no second PIN pad");
    assert.ok(local.doc.querySelector(".vera-tv2-who-edit"), "Bob's Edit profile opens");

    // A locked local profile with no parental PIN on the device can't be edited from Hold OK
    const noPin = createSandbox();
    noPin.whoIsWatching.open();
    await holdOk(noPin, "v2");
    assert.equal(noPin.doc.querySelector(".vera-tv2-who-edit"), null);
    assert.match(toastText(noPin), /Bob is locked/);
  });

  test("the profile in use, Stremio's page locked: its PIN is checked by unlocking it", async () => {
    const unlocks = [];
    const sb = createSandbox({
      viewers: [{ id: "m1", name: "Main", stremioId: "m1", stremioMaster: "1", stremioPin: "1" }, { id: "m2", name: "Kid", stremioId: "m2" }],
      currentViewer: "m1",
      veraStremio: premium({ locked: () => true, async unlock(id, pin) { unlocks.push([id, pin]); return pin === "1111"; } }),
    });
    sb.whoIsWatching.open();
    await holdOk(sb, "m1");
    await typePin(sb, "0000");
    assert.equal(sb.doc.querySelector(".vera-tv2-who-edit"), null);
    await typePin(sb, "1111");
    assert.ok(sb.doc.querySelector(".vera-tv2-who-edit"));
    assert.deepEqual(unlocks, [["m1", "0000"], ["m1", "1111"]]);
  });

  test("PIN pad, name keyboard, swatches and picture grid move in 2D through the modal's onKeyDown", async () => {
    const sb = createSandbox({ store: { parentPin: "hash:4321" } });
    const seen = captureModals(sb);
    sb.whoIsWatching.open();
    sb.doc.querySelector('[data-who-tile="v2"]').click();
    await flushMicrotasks();
    const pinModal = seen.find((x) => x.opts.className === "vera-tv2-who-pin");
    assert.equal(typeof pinModal.opts.onKeyDown, "function", "PIN pad hands the core its onKeyDown");
    const pad = pinModal.entry.sheet;
    const digit = (d) => pad.querySelector(`[data-pin-digit="${d}"]`);
    digit("1").focus();
    // the modal's own handler, as the core calls it (event, entry)
    assert.equal(pinModal.opts.onKeyDown(sb.makeEvent("keydown", { key: "ArrowDown" }), pinModal.entry), true);
    assert.equal(sb.doc.activeElement, digit("4"), "Down: the row below");
    assert.equal(pinModal.opts.onKeyDown(sb.makeEvent("keydown", { key: "ArrowRight" }), pinModal.entry), true);
    assert.equal(sb.doc.activeElement, digit("5"), "Right: the next column");
    assert.equal(pinModal.opts.onKeyDown(sb.makeEvent("keydown", { key: "Enter" }), pinModal.entry), false, "only arrows");
    // through the core's window listener (needs core.js giving the top modal's onKeyDown first refusal)
    sb.win.dispatchEvent(sb.makeEvent("keydown", { key: "ArrowDown", target: sb.doc.activeElement }));
    assert.equal(sb.doc.activeElement, digit("8"), "Down from 5 is 8, not the next button");
    sb.win.dispatchEvent(sb.makeEvent("keydown", { key: "ArrowUp", target: sb.doc.activeElement }));
    assert.equal(sb.doc.activeElement, digit("5"));
    sb.VERA_TV2.closeAllModals();

    // Add profile: requires parental PIN when kids profile exists + PIN is set, then opens swatches and name keyboard
    sb.doc.querySelector("[data-who-add]").click();
    await flushMicrotasks();
    const addPin = seen.filter((x) => x.opts.className === "vera-tv2-who-pin").at(-1);
    assert.ok(addPin, "Add profile prompts for parental PIN when kids exist");
    for (const d of "4321") addPin.entry.sheet.querySelector(`[data-pin-digit="${d}"]`).click();
    addPin.entry.sheet.querySelector("[data-pin-ok]").click();
    await flushMicrotasks();
    const create = seen.find((x) => x.opts.className === "vera-tv2-who-create");
    assert.equal(typeof create.opts.onKeyDown, "function");
    const swatches = [...create.entry.sheet.querySelectorAll("[data-add-colour]")];
    swatches[0].focus();
    sb.win.dispatchEvent(sb.makeEvent("keydown", { key: "ArrowRight", target: swatches[0] }));
    assert.equal(sb.doc.activeElement, swatches[1]);
    sb.win.dispatchEvent(sb.makeEvent("keydown", { key: "ArrowDown", target: swatches[1] }));
    assert.equal(sb.doc.activeElement, create.entry.sheet.querySelector("[data-add-kids]"), "Down leaves the swatch row");

    create.entry.sheet.querySelector("[data-add-name]").click();
    const kb = seen.find((x) => x.opts.className === "vera-tv2-who-namekb");
    assert.equal(typeof kb.opts.onKeyDown, "function");
    const key = (c) => kb.entry.sheet.querySelector(`[data-kb-key="${c}"]`);
    key("a").focus();
    sb.win.dispatchEvent(sb.makeEvent("keydown", { key: "ArrowDown", target: key("a") }));
    assert.equal(sb.doc.activeElement, key("h"), "7 keys a row: Down from A is H");
    sb.win.dispatchEvent(sb.makeEvent("keydown", { key: "ArrowRight", target: key("h") }));
    assert.equal(sb.doc.activeElement, key("i"));
    sb.VERA_TV2.closeAllModals();

    // Edit profile: its swatches, and the picture grid
    const tile = sb.doc.querySelector('[data-who-tile="v1"]');
    tile.focus();
    tile.dispatchEvent(sb.makeEvent("keydown", { key: "m", target: tile }));
    await flushMicrotasks();
    await typePin(sb, "4321");
    const edit = seen.find((x) => x.opts.className === "vera-tv2-who-edit");
    assert.equal(typeof edit.opts.onKeyDown, "function");
    edit.entry.sheet.querySelector("[data-edit-pic]").click();
    const pics = seen.find((x) => x.opts.className === "vera-tv2-who-pics");
    assert.equal(typeof pics.opts.onKeyDown, "function");
    const initialsBtn = pics.entry.sheet.querySelector("[data-pic-initials]");
    initialsBtn.focus();
    sb.win.dispatchEvent(sb.makeEvent("keydown", { key: "ArrowRight", target: initialsBtn }));
    assert.equal(sb.doc.activeElement, pics.entry.sheet.querySelector('[data-pic-emoji="🦊"]'));
    sb.win.dispatchEvent(sb.makeEvent("keydown", { key: "ArrowDown", target: sb.doc.activeElement }));
    assert.equal(sb.doc.activeElement, pics.entry.sheet.querySelector("[data-pic-close]"), "one row of pictures: Down leaves the grid");
  });

  test("Who's watching takes native Back while it's open: top modal first, then itself", () => {
    const sb = createSandbox({
      viewers: [
        { id: "v1", name: "Alice", colour: "#e50914" },
        { id: "v2", name: "Bob", colour: "#2f80ff" },
      ],
    });
    const who = sb.VERA_TV2.get("who");
    assert.equal(typeof who.onBack, "function");
    assert.equal(who.onBack(), false, "closed: not its Back");
    sb.whoIsWatching.open();
    assert.equal(who.isOpen(), true);
    sb.doc.querySelector("[data-who-add]").click();
    assert.ok(sb.doc.querySelector(".vera-tv2-who-create"));
    assert.equal(who.onBack(), true);
    assert.equal(sb.doc.querySelector(".vera-tv2-who-create"), null, "the modal closes first");
    assert.ok(sb.doc.querySelector(".vera-tv2-who"), "Who's watching stays");
    assert.equal(who.onBack(), true);
    assert.equal(sb.doc.querySelector(".vera-tv2-who"), null);
    assert.equal(who.isOpen(), false);
    assert.equal(who.onBack(), false);

    // Through the core's native Back: Who's watching answers, a screen behind it never runs its own Back
    let behind = 0;
    sb.VERA_TV2.register("zz-screen", { onBack: () => { behind++; return true; } });
    sb.whoIsWatching.open();
    assert.equal(sb.VERA_TV2.handleBack(), true);
    assert.equal(sb.doc.querySelector(".vera-tv2-who"), null);
    assert.equal(behind, 0);
  });

  test("locked Stremio Admin cannot bypass Stremio lock via Vera parental PIN on Hold OK or Manage profiles", async () => {
    for (const path of ["hold", "manage"]) {
      let locked = true;
      const sb = createSandbox({
        viewers: premiumViewers(),
        currentViewer: "m1",
        store: { parentPin: "hash:4321" },
        veraStremio: premium({ locked: () => locked }),
      });
      sb.whoIsWatching.open();
      if (path === "hold") await holdOk(sb, "m2");
      else {
        sb.doc.querySelector("[data-who-manage]").click();
        await flushMicrotasks();
        const pad = sb.doc.querySelector(".vera-tv2-who-pin");
        if (pad) await typePin(sb, "4321");
        const pick = sb.doc.querySelector('.vera-tv2-who-manage [data-mg-pick="m2"]');
        if (pick) {
          pick.click();
          await flushMicrotasks();
        }
      }
      assert.equal(sb.doc.querySelector(".vera-tv2-who-edit"), null, `${path}: locked Admin blocked from PIN editor even with Vera parental PIN`);
      assert.equal(sb.doc.querySelector(".vera-tv2-who-stremio-pin"), null, `${path}: choice modal not offered while Admin is locked`);
    }
  });

  test("target gating skips registration when __VERA_TARGET__ is mobile", () => {
    const sb = createSandbox({ target: "mobile", inTv: false });
    // (the core is null off the TV, or an inert stub with nothing registered)
    if (sb.VERA_TV2 !== null) {
      assert.equal(sb.VERA_TV2.get("who"), null);
      assert.equal(sb.VERA_TV2.on(), false);
    }
    assert.equal(sb.doc.querySelector(".vera-tv2-who"), null);
  });
});
