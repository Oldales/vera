// Regression tests for Area 11 hand-written dxbi.plugin.js fixes (Findings 1–9).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import vm from "node:vm";
import { adultCtx } from "../adult-globals.mjs";
import { readBuiltPlugin, runWithApiKeys } from "../repo.mjs";
import { veraMadeIn } from "../../playback/subtitle-start.js";

const plugin = () => readBuiltPlugin().replace(/\r\n/g, "\n");
function between(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `missing source block: ${start.trim()} -> ${end.trim()}`);
  return source.slice(from, to);
}

describe("Area 11 #1: downloads match Play's stream, kids, and 18+ rules", () => {
  function makeDownloadsHarness({ addons, contentSettings = null, streamsByUrl, meta, kidsAge = null, kidsDecide = async () => true, allowAdult = false, torrentsOk = false }) {
    const src = plugin();
    const describeSrc = between(src, "  const FLAG_LANG = {", "\n  // ---------------------------------------------------------------------------\n  // Stremio's title page");
    const pickerSrc = between(src, "/* VERA:BEGIN vera/core/adult-safety.js */", "/* VERA:END vera/picker/index.js */");
    const addonServesSrc = between(src, "  function addonServes(", "\n  const addonBase =");
    const urlMethodSrc = between(src, "    url(addon, resource, type, id) {", "\n    async catalogs()");
    const dlBody = between(src, "    async addonsFor(resource, type, id) {", "\n    } : {}),\n\n    ...(typeof __VERA_TARGET__ === \"undefined\" || __VERA_TARGET__ === \"desktop\"");

    const adultCalls = [];
    const ctx = {
      Date, Math, Number, String, Array, Map, Set, Object, JSON, Promise, RegExp, Error, URL,
      AbortSignal, setTimeout, clearTimeout, console, encodeURIComponent, decodeURIComponent,
      IN_TV: false,
      NOT_LISTED: "Not listed (usually English)",
      LANG_WORDS: [],
      _DS_FLAG_RE: /([\u{1F1E6}-\u{1F1FF}])([\u{1F1E6}-\u{1F1FF}])/gu,
      QUALITY_LABEL: { 2160: "4K", 1440: "1440p", 1080: "1080p", 720: "720p", 480: "SD", 0: "" },
      settings: { quickPlayQuality: "best", quickPlayFallback: "best", veraTargetRes: 0, veraStreamHide: "", veraStreamPrefer: "", veraOriginalAudio: true, veraAiStreamCheck: false },
      store: { get: (_k, d) => d, set() {} },
      viewers: { current: () => ({ id: "v1" }), allowAdult: () => allowAdult },
      veraSearch: { allowAdult: () => allowAdult },
      restrict: { unlocked: false, kidsAge: () => kidsAge, decide: kidsDecide },
      watchParty: { streamHints: (st) => ({ infoHash: st.infoHash || null, filename: st.behaviorHints?.filename || null, bingeGroup: st.behaviorHints?.bingeGroup || null }) },
      streamRows: { isLink: () => false, SOURCES: { Remux: "Remux", BluRay: "Blu-ray", WEB: "WEB", HDTV: "HDTV", CAM: "CAM", Other: "" } },
      core: () => ({
        getState: async (k) => {
          if (k === "ctx") return { profile: { addons, settings: { subtitlesLanguage: "eng" } }, contentSettings };
          if (k === "meta_details") return meta ? { metaItem: { addon: { transportUrl: "https://meta.test/manifest.json" }, content: { type: "Ready", content: meta } } } : null;
          if (k === "streaming_server") return torrentsOk ? { settings: { type: "Ready" }, selected: { transportUrl: "http://127.0.0.1:11470" } } : null;
          return null;
        },
      }),
      fetch: async (url) => {
        const s = String(url);
        if (s in streamsByUrl) return { ok: true, status: 200, json: async () => ({ streams: streamsByUrl[s] }) };
        return { ok: true, status: 200, url: s, headers: { get: () => null }, body: { cancel() {} }, json: async () => ({}) };
      },
      veraMadeIn,
      log() {},
    };
    ctx.globalThis = ctx;
    const code = [
      describeSrc,
      pickerSrc,
      addonServesSrc,
      `const metadataSource = { ${urlMethodSrc} };`,
      `const _origVerdict = veraStreamAdultVerdict;`,
      `veraStreamAdultVerdict = (st, m, opts) => { adultCalls.push({ fn: "verdict", opts }); return _origVerdict(st, m, opts); };`,
      `const _origMarked = veraStreamAdultMarked;`,
      `veraStreamAdultMarked = (st, m, opts) => { adultCalls.push({ fn: "marked", opts }); return _origMarked(st, m, opts); };`,
      `const downloads = { ${dlBody} };`,
      `this.__out = { downloads, adultCalls };`,
    ].join("\n");
    ctx.adultCalls = adultCalls;
    vm.runInNewContext(code, ctx);
    return ctx.__out;
  }

  const addonA = { transportUrl: "https://a.test/manifest.json", manifest: { name: "AddonA", resources: ["stream"], types: ["series", "movie"] } };
  const addonHidden = { transportUrl: "https://hidden.test/manifest.json", manifest: { name: "HiddenAddon", resources: ["stream"], types: ["series", "movie"] } };
  const meta = { id: "tt0944947", type: "series", name: "Game of Thrones", videos: [{ id: "tt0944947:1:1", season: 1, episode: 1, title: "Winter Is Coming" }] };

  test("filters hidden stream addons, drops wrong-episode streams, tags multiEp for small downloads, and passes videoId to adult checks", async () => {
    const { downloads, adultCalls } = makeDownloadsHarness({
      addons: [addonHidden, addonA],
      contentSettings: { "Streams|https://hidden.test/manifest.json": { hidden: true, position: 0 }, "Streams|https://a.test/manifest.json": { hidden: false, position: 1 } },
      meta,
      streamsByUrl: {
        "https://hidden.test/stream/series/tt0944947%3A1%3A1.json": [
          { name: "[RD+] Hidden\n4K", title: "Game.of.Thrones.S01E01.Winter.Is.Coming.2160p.REMUX.mkv\n💾 20 GB", url: "https://cdn.test/hidden.mkv", behaviorHints: { filename: "Game.of.Thrones.S01E01.Winter.Is.Coming.2160p.REMUX.mkv" } },
        ],
        "https://a.test/stream/series/tt0944947%3A1%3A1.json": [
          { name: "[RD+] AddonA\n4K", title: "Game.of.Thrones.S01E02.The.Kingsroad.2160p.REMUX.mkv\n💾 25 GB", url: "https://cdn.test/wrong-ep.mkv", behaviorHints: { filename: "Game.of.Thrones.S01E02.The.Kingsroad.2160p.REMUX.mkv" } },
          { name: "[RD+] AddonA\n1080p", title: "Game.of.Thrones.S01E01.Winter.Is.Coming.1080p.WEB-DL.mkv\n💾 3 GB", url: "https://cdn.test/right-ep.mkv", behaviorHints: { filename: "Game.of.Thrones.S01E01.Winter.Is.Coming.1080p.WEB-DL.mkv" } },
        ],
      },
    });
    const best = await downloads.spec("series", "tt0944947", "tt0944947:1:1", "best");
    assert.ok(best.spec, best.error);
    assert.equal(best.spec.filename, "Game.of.Thrones.S01E01.Winter.Is.Coming.1080p.WEB-DL.mkv");
    assert.equal(best.spec.link.streamTransportUrl, "https://a.test/manifest.json");
    assert.ok(adultCalls.some((c) => c.fn === "verdict" && c.opts?.videoId === "tt0944947:1:1"));
    assert.ok(adultCalls.some((c) => c.fn === "marked" && c.opts?.videoId === "tt0944947:1:1"));

    // Small mode avoids multi-episode pack even when smaller
    const smallHarness = makeDownloadsHarness({
      addons: [addonA],
      meta,
      streamsByUrl: {
        "https://a.test/stream/series/tt0944947%3A1%3A1.json": [
          { name: "[RD+] AddonA\n720p", title: "Game.of.Thrones.S01E01E02.720p.WEB-DL.mkv\n💾 600 MB", url: "https://cdn.test/multi.mkv", behaviorHints: { filename: "Game.of.Thrones.S01E01E02.720p.WEB-DL.mkv" } },
          { name: "[RD+] AddonA\n720p", title: "Game.of.Thrones.S01E01.Winter.Is.Coming.720p.WEB-DL.mkv\n💾 900 MB", url: "https://cdn.test/single.mkv", behaviorHints: { filename: "Game.of.Thrones.S01E01.Winter.Is.Coming.720p.WEB-DL.mkv" } },
        ],
      },
    });
    const small = await smallHarness.downloads.spec("series", "tt0944947", "tt0944947:1:1", "small");
    assert.ok(small.spec, small.error);
    assert.equal(small.spec.filename, "Game.of.Thrones.S01E01.Winter.Is.Coming.720p.WEB-DL.mkv");
  });

  test("returns a plain error when only wrong-episode streams exist and blocks disallowed titles on Kids profiles", async () => {
    const mismatch = makeDownloadsHarness({
      addons: [addonA],
      meta,
      streamsByUrl: {
        "https://a.test/stream/series/tt0944947%3A1%3A1.json": [
          { name: "[RD+] AddonA\n4K", title: "Game.of.Thrones.S01E02.The.Kingsroad.2160p.REMUX.mkv\n💾 25 GB", url: "https://cdn.test/wrong-ep.mkv", behaviorHints: { filename: "Game.of.Thrones.S01E02.The.Kingsroad.2160p.REMUX.mkv" } },
        ],
      },
    });
    const r = await mismatch.downloads.spec("series", "tt0944947", "tt0944947:1:1", "best");
    assert.equal(r.spec, undefined);
    assert.match(r.error, /match this episode/i);

    // Kids check blocks both automatic and chosen downloads (and fails closed if decide throws)
    const kidsBlocked = makeDownloadsHarness({
      addons: [addonA],
      meta,
      kidsAge: 7,
      kidsDecide: async () => { throw new Error("lookup failed"); },
      streamsByUrl: {
        "https://a.test/stream/series/tt0944947%3A1%3A1.json": [
          { name: "[RD+] AddonA\n1080p", title: "Game.of.Thrones.S01E01.1080p.mkv", url: "https://cdn.test/right.mkv", behaviorHints: { filename: "Game.of.Thrones.S01E01.1080p.mkv" } },
        ],
      },
    });
    const k = await kidsBlocked.downloads.spec("series", "tt0944947", "tt0944947:1:1", "best");
    assert.equal(k.spec, undefined);
    assert.match(k.error, /Kids profile/i);
  });
});

// AdultSafetySpec.lean section 13
test("Windows and web TV: a title its addon marks adult is no card with 18+ off, but stays in the viewer's own lists", () => {
  const src = plugin();
  let on = false;
  let syncs = 0;
  const ctx = vm.createContext({
    Date, Math, Number, String, Array, Map, Set, Object, Promise, parseFloat,
    isImdb: (id) => /^tt\d+$/.test(id),
    scheduleSync: () => { syncs += 1; },
    setTimeout: () => 1, // (the late look has its own test)
    currentRoute: () => "board",
    location: { hash: "#/" },
    veraSearch: { allowAdult: () => on },
  });
  vm.runInContext([
    between(src, "/* VERA:BEGIN vera/core/adult-safety.js */", "/* VERA:END vera/core/adult-safety.js */"),
    between(src, "  const coreMeta = {", "\n  // Posters that already print a rating"),
    `const restrict = { verdict: () => true,\n${between(src, "    card(card, info, own = false) {", "\n    // A row with nothing left to show")} };`,
    "this.out = { coreMeta, restrict };",
  ].join("\n"), ctx);
  const { coreMeta, restrict } = ctx.out;
  const list = (name, links) => ({ id: name, type: "movie", name, poster: "p", links });
  // (as Stremio's core hands a row on: genres as links)
  const board = { catalogs: [{ content: { content: [
    list("tt1", [{ category: "Genres", name: "Drama" }]),
    list("tt2", [{ category: "Genres", name: "Adult" }]),
    { ...list("tt3", []), behaviorHints: { adult: true } },
  ] } }] };
  coreMeta.collect(board, 0);
  assert.equal(syncs, 2, "a mark that comes after the card has the page gone over again");
  coreMeta.collect(board, 0);
  assert.equal(syncs, 2, "and only once");
  const off = (id, own) => {
    const attrs = {};
    restrict.card({ dataset: {}, closest: () => null, toggleAttribute(k, v) { attrs[k] = v; } }, { type: "movie", id }, own);
    return attrs["data-dx-off"];
  };
  assert.deepEqual(["tt1", "tt2", "tt3", "tt4"].map((id) => off(id)), [false, true, true, false]);
  assert.equal(off("tt2", true), false);
  on = true;
  assert.deepEqual(["tt1", "tt2", "tt3"].map((id) => off(id)), [false, false, false]);
});

test("Windows and web TV: an addon's row that comes just after the last look still has its marked titles hidden", async () => {
  const src = plugin();
  let on = false;
  let route = "board";
  let query = "";
  let fails = false;
  let content = [];
  const reads = [];
  const timers = [];
  const ctx = vm.createContext({
    Date, Math, Number, String, Array, Map, Set, Object, Promise, parseFloat, IN_TV: false,
    isImdb: (id) => /^tt\d+$/.test(id),
    setTimeout: (fn, ms) => { timers.push([fn, ms]); return timers.length; },
    metadataSource: { generation: 1, refresh() {} },
    currentRoute: () => route,
    location: { get hash() { return `#/${route}${query}`; } },
    core: () => ({ getState: async (model) => { reads.push(model); if (fails) throw new Error("not loaded"); return model === "board" ? { catalogs: [{ content: { content } }] } : {}; } }),
    scheduleSync: () => {},
    veraSearch: { allowAdult: () => on },
  });
  vm.runInContext([
    between(src, "/* VERA:BEGIN vera/core/adult-safety.js */", "/* VERA:END vera/core/adult-safety.js */"),
    between(src, "  const coreMeta = {", "\n  // Posters that already print a rating"),
    `const restrict = { verdict: () => true,\n${between(src, "    card(card, info, own = false) {", "\n    // A row with nothing left to show")} };`,
    "this.out = { coreMeta, restrict };",
  ].join("\n"), ctx);
  const { coreMeta, restrict } = ctx.out;
  const title = (id, more) => ({ id, type: "movie", name: id, poster: "p", links: [], ...more });
  const off = (id, own, row = "") => {
    const attrs = {};
    restrict.card({ dataset: {}, closest: (rows) => (row && rows.includes(row) ? {} : null), toggleAttribute(k, v) { attrs[k] = v; } }, { type: "movie", id }, own);
    return attrs["data-dx-off"];
  };
  content = [title("tt1")];
  await coreMeta.refresh();
  // the addon answers now, inside the 4 seconds
  content = [title("tt1"), title("tt2", { links: [{ category: "Genres", name: "Adult" }] }), title("tt3")];
  await coreMeta.refresh();
  reads.length = 0;
  assert.equal(off("tt1"), false);
  assert.equal(timers.length, 0, "a known title asks nothing");
  assert.equal(off("tt9", true), false);
  assert.equal(timers.length, 0, "nor does the viewer's own");
  assert.deepEqual([off("tt2"), off("tt3")], [false, false]);
  assert.equal(timers.length, 1, "once for the cards that came together");
  assert.ok(timers[0][1] < 1000);
  const look = async (n) => { timers[n][0](); await new Promise((done) => setImmediate(done)); };
  await look(0);
  assert.deepEqual(reads, ["board"], "only the page's own model");
  assert.deepEqual([off("tt2"), off("tt3")], [true, false]);
  // Vera's own rows aren't in the core: nothing to ask there
  off("tt8", false, ".dxe-foryou");
  assert.equal(timers.length, 1);
  // a title the core never tells of is asked for once, not on every sync
  off("tt4");
  await look(1);
  off("tt4");
  assert.equal(timers.length, 2);
  // with 18+ on nobody asks, and a switch back does
  on = true;
  off("tt5");
  assert.equal(timers.length, 2);
  on = false;
  off("tt5");
  assert.equal(timers.length, 3);
  // turned to a title's page before the read: nothing is read there, and back on the page it asks again
  content = [title("tt5", { links: [{ category: "Genres", name: "Adult" }] })];
  route = "detail";
  reads.length = 0;
  await look(2);
  off("tt5");
  assert.deepEqual([reads.length, timers.length], [0, 3]);
  route = "board";
  assert.equal(off("tt5"), false);
  // a read that fails doesn't count either
  fails = true;
  await look(3);
  fails = false;
  assert.equal(off("tt5"), false);
  await look(4);
  assert.equal(off("tt5"), true);
  // cards the usual look is already bringing (a page just opened) aren't read a second time
  content = [title("tt6")];
  coreMeta.at = 0;
  reads.length = 0;
  coreMeta.refresh();
  off("tt6");
  await look(5);
  assert.deepEqual(reads.filter((m) => m === "board"), ["board"]);
  // another filter on the same page: the read finds the new list still empty, and the title asks again there
  content = [];
  off("tt7");
  query = "?genre=b";
  await look(6);
  content = [title("tt7", { links: [{ category: "Genres", name: "Adult" }] })];
  assert.equal(off("tt7"), false);
  await look(7);
  assert.equal(off("tt7"), true);
  // what comes while a read runs waits for the next one, and what that read was for isn't asked twice
  off("tt10");
  reads.length = 0;
  timers[8][0]();
  await Promise.resolve();
  off("tt10");
  off("tt11");
  assert.equal(timers.length, 9);
  await new Promise((done) => setImmediate(done));
  assert.equal(timers.length, 10);
  await look(9);
  assert.deepEqual([reads.length, timers.length], [2, 10]);
  // another account or language: what waited is dropped with the rest
  off("tt12");
  coreMeta.waiting.clear();
  reads.length = 0;
  await look(10);
  assert.deepEqual([reads.length, timers.length], [0, 11]);
});

test("Switching 18+ has the cards already on the page gone over again", () => {
  const src = plugin();
  let applied = 0;
  let kidsAge = 0;
  const kept = new Map();
  const document = {};
  const host = vm.runInNewContext(
    `${between(src, "      allowAdult() {\n        if (this.isKids() || this.kidsAge() > 0) return false;", "      audienceKey() {").replace(/^/, "({ isKids: () => false, kidsAge: () => age(), key: (n) => n,\n")} })`,
    {
      document,
      age: () => kidsAge,
      host: { storage: { get: (k, d) => (kept.has(k) ? kept.get(k) : d), set: (k, v) => kept.set(k, v) } },
      restrict: { apply: () => { applied += 1; } },
    },
  );
  assert.equal(host.setAllowAdult(true), true);
  assert.equal(host.allowAdult(), true);
  assert.equal(applied, 0, "no page yet");
  document.body = {};
  assert.equal(host.setAllowAdult(true), true);
  assert.equal(applied, 1);
  assert.equal(host.setAllowAdult(false), true);
  assert.equal(applied, 2);
  kidsAge = 12;
  assert.equal(host.setAllowAdult(true), false);
  assert.equal(applied, 2, "refused: nothing changed");
});

test("Windows: Continue Watching, Library and My List are the viewer's own cards; For you and an addon's row aren't", () => {
  let route = "board";
  const own = vm.runInNewContext(
    `${between(plugin(), "  function isOwnCard(card) {", "\n  function isWideRow(")}; isOwnCard`,
    { currentRoute: () => route },
  );
  // (closest() of a card in a row with these classes, for the two selectors isOwnCard asks for)
  const card = (...classes) => ({
    closest(sel) {
      return sel.split(",").some((one) => {
        const s = one.trim();
        const part = /^\[class\*="(.+)"\]$/.exec(s);
        if (part) return classes.some((c) => c.includes(part[1]));
        const [, yes, no] = /^\.([\w-]+):not\(\.([\w-]+)\)$/.exec(s);
        return classes.includes(yes) && !classes.includes(no);
      }) ? {} : null;
    },
  });
  assert.equal(own(card("board-row", "continue-watching-row-x1")), true);
  assert.equal(own(card("board-row", "dxe-mylist")), true);
  assert.equal(own(card("board-row", "dxe-mylist", "dxe-foryou")), false);
  assert.equal(own(card("board-row")), false);
  route = "library";
  assert.equal(own(card("x")), true);
  assert.match(plugin(), /restrict\.card\(card, info, isOwnCard\(card\)\);/);
});

describe("Area 11 #2 & #6: restrict.guard() and ages.flush()", () => {
  function makeKidsEnv({ answer }) {
    const src = plugin();
    const code = [
      between(src, "  const KID_GENRES", "  const restrict = {"),
      between(src, "  const restrict = {", "\n  accountSession.onAccountSwitch(\"restrict\""),
      "this.__out = { ages, restrict };",
    ].join("\n");
    const bodyChildren = [];
    const fetched = [];
    let currentViewer = { id: "kid1", name: "Kid", kids: 7 };
    let route = "player";
    let hash = "#/player/s/a/m/movie/tt0000001/tt0000001";
    let paused = 0;
    let mpvStopped = 0;
    const onPlay = new Set();
    const video = {
      paused: false, isConnected: true,
      pause() { paused++; this.paused = true; },
      play() { this.paused = false; for (const fn of [...onPlay]) fn({ target: this }); return Promise.resolve(); },
    };

    const doc = {
      addEventListener(type, fn) { if (type === "play") onPlay.add(fn); },
      removeEventListener(type, fn) { if (type === "play") onPlay.delete(fn); },
      body: { dataset: {}, append(el) { bodyChildren.push(el); } },
      querySelector(sel) { return sel === ".dxe-kids-block" ? bodyChildren.find((e) => e.className === "dxe-kids-block") || null : null; },
      querySelectorAll(sel) {
        if (sel === ".dxe-kids-block") return bodyChildren.filter((e) => e.className === "dxe-kids-block");
        if (sel === "#app video") return [video];
        return [];
      },
      createElement(tag) {
        return {
          tag, className: "", dataset: {}, innerHTML: "",
          addEventListener() {},
          querySelector() { return { focus() {} }; },
          remove() { const i = bodyChildren.indexOf(this); if (i >= 0) bodyChildren.splice(i, 1); },
        };
      },
    };
    const ctx = {
      Date, Math, Number, String, Array, Map, Set, Object, JSON, Promise, RegExp, Error,
      setTimeout, clearTimeout, encodeURIComponent, decodeURIComponent, AbortSignal,
      isImdb: (id) => /^tt\d+$/.test(id),
      settings: { tmdbKey: "" },
      store: { get: (_k, d) => d, set() {} },
      viewers: { current: () => currentViewer, key: (k) => `${k}:${currentViewer.id}` },
      coreMeta: { get: () => null },
      getInfo: async () => ({ genres: ["Horror"] }),
      currentRoute: () => route,
      location: { get hash() { return hash; }, set hash(v) { hash = v; } },
      document: doc,
      window: { __dxbiMpv: { command: (c) => { if (c === "stop") mpvStopped++; } } },
      ensureExtrasStyle() {}, esc: (s) => String(s), scheduleSync() {}, navigate() {},
      carouselRows: () => [], parentPin: { check: async () => false },
      localStorage: { getItem: () => null, setItem() {}, length: 0, key: () => null },
      fetch: (url) => { fetched.push(String(url)); return answer(String(url)); },
    };
    runWithApiKeys(code, ctx);
    return {
      ...ctx.__out,
      bodyChildren, fetched, video,
      get paused() { return paused; },
      get mpvStopped() { return mpvStopped; },
      resetCounts() { paused = 0; mpvStopped = 0; },
      setViewer(v) { currentViewer = v; },
      setRoute(r, h) { route = r; hash = h; },
    };
  }

  test("#6: ages.flush() deduplicates in-flight keys and releases failed keys for retry", async () => {
    const resolvers = [];
    let fail = false;
    const env = makeKidsEnv({
      answer: () => fail
        ? Promise.resolve({ ok: false, status: 429 })
        : new Promise((resolve) => resolvers.push(() => resolve({
            ok: true,
            json: async () => ({ results: { bindings: [{ imdb: { value: "tt0000001" }, mpa: { value: "R" } }, { imdb: { value: "tt0000003" }, mpa: { value: "G" } }] } }),
          }))),
    });
    const p1 = env.ages.get("movie", "tt0000001");
    await new Promise((r) => setTimeout(r, 150));
    const p2 = env.ages.get("movie", "tt0000002");
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(env.fetched.length, 2);
    assert.ok(decodeURIComponent(env.fetched[0]).includes('"tt0000001"'));
    assert.equal(decodeURIComponent(env.fetched[1]).includes('"tt0000001"'), false, "in-flight tt0000001 must not be re-queried");
    while (resolvers.length) resolvers.shift()();
    await Promise.all([p1, p2]);

    // Failed lookup must not remain stuck in inFlight
    fail = true;
    assert.equal(await env.ages.get("movie", "tt0000003"), null);
    assert.equal(env.ages.failed("movie", "tt0000003"), true);
    env.ages.retry.set("movie:tt0000003", Date.now() - 1);
    fail = false;
    const retryP = env.ages.get("movie", "tt0000003");
    await new Promise((r) => setTimeout(r, 150));
    while (resolvers.length) resolvers.shift()();
    assert.equal(await retryP, 0, "failed key can be retried after FAILED_TTL");
  });

  test("#2: restrict.guard() fails closed while checking, keeps at most one block, and re-checks PIN unlock and viewer switch", async () => {
    const resolvers = [];
    const env = makeKidsEnv({
      answer: () => new Promise((resolve) => resolvers.push(() => resolve({
        ok: true,
        json: async () => ({ results: { bindings: [
          { imdb: { value: "tt0000001" }, mpa: { value: "R" } },
          { imdb: { value: "tt0000002" }, mpa: { value: "G" } },
          { imdb: { value: "tt0000003" }, mpa: { value: "R" } },
          { imdb: { value: "tt0000004" }, mpa: { value: "R" } },
          { imdb: { value: "tt0000005" }, mpa: { value: "G" } },
        ] } }),
      }))),
    });

    // 1. Concurrent guard() calls on player fail closed immediately and stack at most 1 block
    const g1 = env.restrict.guard();
    const g2 = env.restrict.guard();
    const g3 = env.restrict.guard();
    assert.equal(env.bodyChildren.length, 1, "fails closed immediately while lookup is running");
    assert.equal(env.bodyChildren[0].dataset.checking, "1");
    assert.equal(env.video.paused, true, "held while the rating is looked up");
    assert.equal(env.mpvStopped, 0, "held, not stopped: a stopped video couldn't carry on");
    env.video.play();
    assert.equal(env.video.paused, true, "a video that starts during the check is held too");
    await new Promise((r) => setTimeout(r, 150));
    while (resolvers.length) resolvers.shift()();
    await Promise.all([g1, g2, g3]);
    assert.equal(env.bodyChildren.length, 1, "at most one final block overlay");
    assert.equal(env.bodyChildren[0].dataset.checking, undefined);
    assert.equal(env.video.paused, true);
    assert.ok(env.mpvStopped >= 1, "not allowed: stopped");

    // 2. Allowed title clears the checking block once lookup completes
    env.bodyChildren.length = 0;
    env.setRoute("player", "#/player/s/a/m/movie/tt0000002/tt0000002");
    env.video.play();
    const gOk = env.restrict.guard();
    assert.equal(env.bodyChildren.length, 1);
    assert.equal(env.video.paused, true);
    await new Promise((r) => setTimeout(r, 150));
    while (resolvers.length) resolvers.shift()();
    await gOk;
    assert.equal(env.bodyChildren.length, 0, "checking block cleared when rating allows");
    assert.equal(env.video.paused, false, "an allowed title carries on by itself");

    // 2b. A video the viewer paused stays paused
    env.setRoute("player", "#/player/s/a/m/movie/tt0000005/tt0000005");
    env.video.pause();
    const gPaused = env.restrict.guard();
    await new Promise((r) => setTimeout(r, 150));
    while (resolvers.length) resolvers.shift()();
    await gPaused;
    assert.equal(env.bodyChildren.length, 0);
    assert.equal(env.video.paused, true);

    // 3. PIN unlock while lookup awaits clears block and does not pause after await
    env.bodyChildren.length = 0;
    env.setRoute("detail", "#/detail/movie/tt0000003");
    env.resetCounts();
    const gUnlock = env.restrict.guard();
    await new Promise((r) => setTimeout(r, 150));
    env.restrict.unlocked = true;
    while (resolvers.length) resolvers.shift()();
    await gUnlock;
    assert.equal(env.bodyChildren.length, 0, "no block after PIN unlock");
    assert.equal(env.paused, 0);

    // 4. Switching to a different viewer while lookup awaits does not apply old viewer's block
    env.restrict.unlocked = false;
    env.bodyChildren.length = 0;
    env.setRoute("detail", "#/detail/movie/tt0000004");
    env.resetCounts();
    const gSwitch = env.restrict.guard();
    await new Promise((r) => setTimeout(r, 150));
    env.setViewer({ id: "kid2", name: "OlderKid", kids: 13 });
    while (resolvers.length) resolvers.shift()();
    await gSwitch;
    assert.equal(env.bodyChildren.length, 0, "stale viewer result ignored after viewer switch");
  });
});

describe("Area 11 #3: prefetch.run() validates 40-char hex infoHash", () => {
  function runPrefetch(infoHash) {
    const src = plugin();
    const prefetchSrc = between(src, "  const prefetch = ", "\n/* VERA:BEGIN vera/playback/up-next.js */");
    const fetched = [];
    const ctx = {
      ...adultCtx(),
      Date, Math, Number, String, Array, Map, Set, Object, JSON, Promise, RegExp, Error,
      AbortController, AbortSignal, setTimeout, clearTimeout,
      settings: { preloadNext: true },
      streamingServerUrl: () => "http://127.0.0.1:11470",
      core: () => ({ getState: async () => ({ profile: { addons: [] }, metaItem: { type: "Ready", content: { id: "tt1", type: "series", name: "Show" } } }) }),
      addonServes: () => true,
      metadataSource: { url: () => null },
      fetch: async (url, init) => { fetched.push({ url: String(url), method: init?.method || "GET" }); return { ok: true, body: null }; },
      log() {},
    };
    vm.runInNewContext(`${prefetchSrc}\nthis.__prefetch = prefetch;`, ctx);
    const cur = { type: "series", hints: { bingeGroup: "g1" } };
    const next = { id: "tt1:1:2", streams: [{ infoHash, fileIdx: 0, behaviorHints: { bingeGroup: "g1" } }] };
    return ctx.__prefetch.run(cur, next).then(() => fetched);
  }

  test("rejects path traversal and non-40-hex hashes, accepts 40-char hex", async () => {
    assert.deepEqual(await runPrefetch("../settings?"), []);
    assert.deepEqual(await runPrefetch("MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U"), [], "base32 rejected");
    assert.deepEqual(await runPrefetch("deadbeef"), [], "short hex rejected");
    const okHash = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
    const calls = await runPrefetch(okHash);
    assert.equal(calls[0].url, `http://127.0.0.1:11470/${okHash}/create`);
    assert.equal(calls[0].method, "POST");
  });
});

describe("Area 11 #4: hero.load() 18+ nowOwner & hero.ensure() det redraw", () => {
  test("late curation applies when allowAdult is true and ensure() redraws deterministic upgrades", async () => {
    const src = plugin();
    const heroSrc = between(src, "  const hero = {", "\n  // ---------------------------------------------------------------------------\n  // Carousels");
    let redraws = 0, resolveCurate, aiEnabled = true, adultOn = true;
    const fakeEl = { isConnected: true };
    const fakeHost = { firstElementChild: fakeEl, contains: () => false, insertBefore() {} };
    const ctx = {
      Date, Math, Number, String, Array, Map, Set, Object, JSON, Promise, RegExp, Error,
      setTimeout: (fn, ms) => setTimeout(fn, ms === 2500 ? 15 : ms),
      clearTimeout, IN_TV: false,
      settings: { billboard: true, billboardSource: "mixed", billboardInterval: 9, tmdbKey: "k" },
      viewers: { current: () => ({ id: "v1", stremioId: "s1" }) },
      restrict: { kidsAge: () => null, decide: async () => true },
      metadataSource: {
        generation: 1, key: "k", refresh: async () => {}, english: () => true,
        catalogs: async () => [[
          { id: "tt1", type: "movie", name: "M1", description: "d", background: "https://a/1.jpg" },
          { id: "tt2", type: "movie", name: "M2", description: "d", background: "https://a/2.jpg" },
          { id: "tt3", type: "movie", name: "M3", description: "d", background: "https://a/3.jpg" },
        ]],
      },
      getInfo: async (_t, id) => ({ id, description: "desc", background: `https://a/${id}.jpg` }),
      artworkUrl: (u) => u, isImdb: (id) => /^tt\d+$/.test(id),
      art: { background: (id) => `https://a/${id}.jpg`, logo: () => null },
      preload: async () => true, scheduleSync() {},
      core: () => ({ getState: async () => null }),
      document: { querySelector: () => fakeHost }, window: {},
      veraAi: { billboardAiEnabled: () => aiEnabled, readBillboardCache: () => null, readStore: () => ({ items: {} }) },
      veraSearch: {
        allowAdult: () => adultOn, libraryState: () => "mine", libraryOnItsWay: () => false,
        canCurateBillboard: () => true, tasteSnapshot: () => null, recentBillboardCandidates: async () => [],
        curateBillboardPool: () => new Promise((r) => { resolveCurate = r; }),
      },
    };
    runWithApiKeys(`${heroSrc}\nthis.__hero = hero;`, ctx);
    const hero = ctx.__hero;
    hero.el = fakeEl;
    hero.veraRedraw = () => { redraws++; };
    hero.resumeIfStalled = () => {};

    await hero.load();
    assert.equal(hero.veraMeta.source, "stock");
    resolveCurate([
      { id: "tt10", type: "movie", name: "C1", description: "d", background: "https://a/10.jpg" },
      { id: "tt11", type: "movie", name: "C2", description: "d", background: "https://a/11.jpg" },
      { id: "tt12", type: "movie", name: "C3", description: "d", background: "https://a/12.jpg" },
    ]);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(hero.veraMeta.source, "ai");
    assert.equal(redraws, 1);

    // Deterministic upgrade via ensure()
    aiEnabled = false; adultOn = false; redraws = 0;
    hero.veraUpgradeTried = "";
    hero.veraMeta = { owner: "v1:s1:mixed", source: "stock", needsUpgrade: true };
    ctx.veraSearch.curateBillboardPool = async () => [
      { id: "tt20", type: "movie", name: "D1", description: "d", background: "https://a/20.jpg" },
      { id: "tt21", type: "movie", name: "D2", description: "d", background: "https://a/21.jpg" },
      { id: "tt22", type: "movie", name: "D3", description: "d", background: "https://a/22.jpg" },
    ];
    await hero.ensure();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(hero.veraMeta.source, "det");
    assert.equal(redraws, 1);
  });
});

describe("Area 11 #5: viewerLibrary.switched() clears preview.library.ids and coreMeta inLibrary", () => {
  test("switching local Viewers strips stale inLibrary state and ignores in-flight refreshLibrary from prior Viewer", async () => {
    const src = plugin();
    const coreMetaSrc = between(src, "  const coreMeta = {", "\n  async function getInfo(");
    const previewRefreshSrc = between(src, "    async refreshLibrary() {", "\n    toggleList(button)");
    const switchedSrc = between(src, "    switched() {", "\n  };\n  viewerLibrary._stdMine");

    let resolveLib;
    const ctx = {
      Date, Math, Number, String, Array, Map, Set, Object, JSON, Promise, RegExp, Error,
      IN_TV: false, isImdb: (id) => /^tt\d+$/.test(id),
      metadataSource: { generation: 1, refresh() {} },
      core: () => ({ getState: () => new Promise((r) => { resolveLib = r; }) }),
      currentRoute: () => "board",
      scheduleSync() {},
      ...adultCtx(),
    };
    const code = [
      coreMetaSrc,
      `const preview = { library: { ids: new Set(["tt1234567"]), at: 0, gen: 0 }, ${previewRefreshSrc} };`,
      `const libraryWatched = { at: Date.now() };`,
      `const episodes = { index: new Map(), at: 1, version: 1 };`,
      `const viewerLibrary = { paged: {}, _buckets: {}, _rawCache: {}, refresh() {}, ${switchedSrc} };`,
      `this.__out = { coreMeta, preview, viewerLibrary };`,
    ].join("\n");
    vm.runInNewContext(code, ctx);
    const { coreMeta, preview, viewerLibrary } = ctx.__out;

    coreMeta.remember("tt1234567", { type: "movie", name: "Inception", poster: "p", inLibrary: true });
    const inflight = preview.refreshLibrary();
    viewerLibrary.switched();
    assert.equal(preview.library.ids.size, 0, "preview.library.ids cleared immediately");
    assert.equal(coreMeta.get("movie", "tt1234567").name, "Inception", "non-viewer metadata preserved");
    assert.equal("inLibrary" in coreMeta.get("movie", "tt1234567"), false, "inLibrary stripped");
    resolveLib({ catalog: [{ _id: "tt1234567" }] });
    await inflight;
    assert.equal(preview.library.ids.size, 0, "stale refreshLibrary from prior viewer ignored");
  });
});

describe("Area 11 #7: destroy() cleans up AbortController listeners, timers, and observers; second start() leaves 1 of each", () => {
  test("start() -> destroy() -> start() leaves exactly 1 of every global listener, timer, and observer", () => {
    const src = plugin();
    const topLifecycle = between(src, "  const log = (...args) => {", "\n  for (const level of [\"error\", \"warn\"])");
    const scrubSrc = between(src, "  let lastConverter = null;", "\n  // ---------------------------------------------------------------------------\n  // Picture enhancement");
    const starterBlock = between(src, "  const starterAddons = {", "\n  // ---------------------------------------------------------------------------\n  // Saved data");
    const starterStartStop = between(starterBlock, "    start() {", "\n  };");
    const deviceClockSrc = between(src, "  const deviceClock = {", "\n  function whenText(");
    const webTorrentsBlock = between(src, "  const webTorrents =", "\n  // ---------------------------------------------------------------------------\n  // Just press Play:");
    const webTorrentsEnsure = between(webTorrentsBlock, "    ensure() {", "\n    onClick(e) {");
    const libSortEnsure = between(src, "      if (!this.listening) {", "\n      this.apply(lib, tools);");
    const startTail = between(src, "  function onHiddenFlush() {", "\n  // ---------------------------------------------------------------------------\n  // Downloads:");
    const startSrc = startTail.slice(startTail.indexOf("  function start() {"));
    const dlStartStop = between(src, "    start() {\n      const api = this.api;", "\n    entry(metaId");
    const destroyTail = between(src, "/* VERA:END vera/bridge/plugin-api.js */", "\n  };\n  // (a billboard on its way");
    const destroySrc = destroyTail.slice(destroyTail.indexOf("    destroy() {"));

    const makeTarget = () => {
      const active = new Set();
      return {
        active,
        addEventListener(type, fn, opts) {
          const sig = opts && typeof opts === "object" ? opts.signal : null;
          if (sig?.aborted) return;
          const rec = { type, fn, capture: typeof opts === "boolean" ? opts : !!opts?.capture };
          active.add(rec);
          if (sig) sig.addEventListener("abort", () => active.delete(rec), { once: true });
        },
        removeEventListener(type, fn, opts) {
          const cap = typeof opts === "boolean" ? opts : !!opts?.capture;
          for (const rec of active) if (rec.type === type && rec.fn === fn && rec.capture === cap) active.delete(rec);
        },
      };
    };

    const winTarget = makeTarget();
    const docTarget = makeTarget();
    const intervals = new Set();
    let nextId = 1;
    const activePerfObs = new Set();
    let dlOnChangeListeners = 0;

    class FakePerfObserver {
      constructor(cb) { this.cb = cb; }
      observe() { activePerfObs.add(this); }
      disconnect() { activePerfObs.delete(this); }
    }
    const obsCounter = () => {
      let count = 0;
      return {
        get count() { return count; },
        observe() { count++; },
        disconnect() { count = 0; },
      };
    };
    const mo = obsCounter(), io = obsCounter(), onTitle = obsCounter(), portalSizer = obsCounter(), themeLinkWatch = obsCounter();
    let subWatchCalls = [];
    const noop = () => {};
    const ctx = {
      AbortController, Date, Math, Number, String, Array, Map, Set, Object, JSON, Promise, RegExp, Error,
      PerformanceObserver: FakePerfObserver,
      setInterval: (fn, ms) => { const id = nextId++; intervals.add(id); return id; },
      clearInterval: (id) => { intervals.delete(id); },
      setTimeout: () => 0, clearTimeout: noop,
      IN_TV: true, IN_APP: false,
      navigator: { userAgent: "Linux" },
      recent: { logs: [], errors: [] }, veraErrorAbout: null, remember: noop, console: { log: noop, warn: noop, error: noop },
      currentRoute: () => "detail",
      core: () => ({}),
      settings: { uiSounds: false },
      loadSettings: () => Promise.resolve(),
      store: { load: () => Promise.resolve(), ready: Promise.resolve(), get: () => null },
      sharedSettings: { start: noop }, cloudSync: { start: noop, stop: noop, pullSharedKeys: noop, dirty: new Set() },
      veraLog: { start: noop }, stats: { load: noop },
      miniPlayer: { init: noop, info: null },
      forYouSignals: { start: noop, destroy: noop }, forYou: { remove: noop },
      splash: noop, scheduleSync: noop, sync: noop,
      mo, io, onTitle, portalSizer, themeLinkWatch,
      onScroll: noop, crisp: { lean: true }, onCardFocus: noop, onOver: noop, onCardOpen: noop,
      onSubtitleDrop: noop, onOut: noop, onHash: noop, onResize: noop, onMinimised: noop,
      onSoundClick: noop, onDiscoverPick: noop, onStreamDocClick: noop, externalDefault: { onClick: noop },
      onSoundKey: noop, onSoundFocus: noop, keyNav: { onKey: noop, onFocus: noop, looks: noop, exit: noop },
      ringRoom: { onFocus: noop }, onPortalPress: noop, onPortalClick: noop,
      ensureExtrasStyle: noop, applyAccent: noop, subtitlesStart: { apply: async () => {}, watch: (v) => subWatchCalls.push(v) },
      whoIsWatching: { maybeShow: async () => {}, close: noop }, whatsNew: null, restrict: { apply: noop },
      keys: { onKey: noop, close: noop }, streamInfo: { onKey: noop, close: noop },
      volumeTip: { start: noop, stop: noop }, hwConvert: { start: noop },
      trailer: { onMessage: noop, stop: noop }, theatre: { close: noop },
      onLeave: noop, onHiddenFlush: noop, fixThemeLink: noop, builtInTheme: { ensure: noop },
      addonTools: { offerPack: async () => {}, close: noop }, sfx: { ensure: noop },
      onStorageError: null, upNext: { hide: noop }, tune: { close: noop }, sub2: { stop: noop },
      applyNativeSubtitleStyle: noop, frame: { ensure: noop }, playerClock: { stop: noop },
      skip: { reset: noop }, veraNext: { uninstall: noop }, desktopTitle: null, desktopCatalog: null,
      quickPlay: { onClick: noop, veraCover: noop, watching: null },
      player: { detach: noop }, enhance: { stop: noop },
      statsPanel: { close: noop }, reviews: { close: noop }, homeLayout: { close: noop },
      myList: { remove: noop }, airing: { remove: noop }, hero: { remove: noop },
      preview: { close: noop }, watchParty: { stop: noop }, streamTools: { reset: noop },
      window: {
        ...winTarget,
        __veraCoreEvents: [],
      },
      document: {
        ...docTarget,
        hidden: false,
        documentElement: { classList: { add: noop, remove: noop } },
        body: { classList: { remove: noop } },
        head: {},
        getElementById: () => null,
        querySelector: (s) => (s === "title" ? {} : null),
        querySelectorAll: () => [],
      },
    };
    const fakeDlApi = {
      list: async () => [],
      settings: async () => ({}),
      onChange: () => { dlOnChangeListeners++; return () => { dlOnChangeListeners--; }; },
    };
    const code = [
      topLifecycle,
      scrubSrc,
      `const starterAddons = { apply: async () => true, ${starterStartStop} };`,
      deviceClockSrc,
      `const webTorrents = { on: true, wired: false, checked: Date.now(), mark() {}, refresh: async () => {}, onClick() {}, ${webTorrentsEnsure} };`,
      `const librarySort = { listening: false, onStremioSort() {}, reset() {}, ensure() { ${libSortEnsure} } };`,
      startSrc,
      `const downloads = { api: fakeDlApi, list: [], started: false, el: null, playing: null, playTimer: null, hookProbe() {}, refreshPage() {}, ensure() {}, close() {}, onClick() {}, ${dlStartStop} };`,
      `const api = { ${destroySrc} };`,
      `this.__out = { start, api, webTorrents, librarySort, downloads, starterAddons, scrub, quickPlay };`,
    ].join("\n");
    ctx.fakeDlApi = fakeDlApi;
    vm.runInNewContext(code, ctx);
    const { start, api, webTorrents, librarySort, downloads, quickPlay } = ctx.__out;

    // Initial start + lazy hooks
    start();
    webTorrents.ensure();
    librarySort.ensure();
    downloads.start();
    downloads.playTimer = ctx.setInterval(noop, 2000);
    quickPlay.watching = ctx.setInterval(noop, 1000);

    const winCount1 = winTarget.active.size;
    const docCount1 = docTarget.active.size;
    assert.ok(winCount1 > 10, `expected window listeners (${winCount1})`);
    assert.ok(docCount1 > 15, `expected document listeners (${docCount1})`);
    assert.equal(intervals.size, 3, "starterAddons.timer + downloads.playTimer + quickPlay.watching");
    assert.equal(activePerfObs.size, 1, "one scrub PerformanceObserver");
    assert.equal(dlOnChangeListeners, 1, "one downloads onChange listener");

    // destroy() clears everything
    api.destroy();
    assert.equal(winTarget.active.size, 0, "all window listeners removed by AbortController");
    assert.equal(docTarget.active.size, 0, "all document listeners removed by AbortController");
    assert.equal(intervals.size, 0, "all intervals cleared");
    assert.equal(activePerfObs.size, 0, "scrub PerformanceObserver disconnected");
    assert.equal(dlOnChangeListeners, 0, "downloads onChange unsubscribed");
    assert.equal(mo.count + onTitle.count + portalSizer.count + themeLinkWatch.count, 0, "all MutationObservers disconnected");
    assert.equal(subWatchCalls.at(-1), null, "subtitlesStart.watch(null) called");

    // Second start() after destroy() leaves exactly 1 of each
    start();
    webTorrents.ensure();
    librarySort.ensure();
    downloads.start();
    downloads.playTimer = ctx.setInterval(noop, 2000);
    quickPlay.watching = ctx.setInterval(noop, 1000);

    assert.equal(winTarget.active.size, winCount1, "exact same window listener count after second start()");
    assert.equal(docTarget.active.size, docCount1, "exact same document listener count after second start()");
    assert.equal(intervals.size, 3, "exactly one of each interval after second start()");
    assert.equal(activePerfObs.size, 1, "exactly one scrub PerformanceObserver after second start()");
    assert.equal(dlOnChangeListeners, 1, "exactly one downloads onChange listener after second start()");
    assert.equal(mo.count, 1);
    assert.equal(onTitle.count, 1);
    assert.equal(portalSizer.count, 1);
    assert.equal(themeLinkWatch.count, 1);

    api.destroy();
  });
});

describe("Area 11 #8: addonTools.apply() survives QuotaExceededError on backup", () => {
  test("saves addons to Stremio API even when localStorage.setItem throws QuotaExceededError", async () => {
    const src = plugin();
    const atSrc = between(src, "  const addonTools = {", "\n  const STARTER_ADDONS =");
    let apiCalled = false;
    let lastSay = null;
    const ctx = {
      Date, Math, Number, String, Array, Map, Set, Object, JSON, Promise, RegExp, Error, AbortSignal,
      localStorage: { getItem: () => null, setItem: () => { throw new Error("QuotaExceededError"); } },
      fetch: async () => { apiCalled = true; return { ok: true, status: 200, json: async () => ({ result: { success: true } }) }; },
      core: () => ({
        getState: async () => ({ profile: { auth: { key: "k" }, addons: [{ transportUrl: "https://a/manifest.json", manifest: { id: "a" } }] } }),
        dispatch() {},
      }),
    };
    vm.runInNewContext(`${atSrc}\nthis.__at = addonTools;`, ctx);
    ctx.__at.say = (msg, kind) => { lastSay = { msg, kind }; };
    ctx.__at.render = () => {};
    await ctx.__at.apply([{ transportUrl: "https://a/manifest.json", manifest: { id: "a" } }], "Saved", false);
    assert.equal(apiCalled, true);
    assert.deepEqual(lastSay, { msg: "Saved", kind: "good" });
  });
});

describe("Review scores are saved per site and per kind", () => {
  test("a film, a show and an anime with the same number never share saved scores", async () => {
    const src = plugin();
    const sources = between(src, "  const WIKIDATA = {", "\n  const reviews = {");
    const methods = between(src, "    async wikidata(ids) {", "\n    // Wikipedia (CC BY-SA)");
    const saved = new Map();
    const asked = [];
    const ctx = {
      Date, Math, Number, String, Array, Map, Set, Object, JSON, Promise, RegExp, Error, AbortSignal, encodeURIComponent,
      parseFloat, parseInt,
      apiKey: () => "k",
      readCached: (key) => (saved.has(key) ? saved.get(key) : undefined),
      writeCached: (key, value) => { saved.set(key, value); },
      fetch: async (url) => {
        const u = decodeURIComponent(String(url));
        asked.push(u);
        const score = u.includes("P4947") || u.includes("/movie/") ? 11 : u.includes("P4983") || u.includes("/show/") ? 22 : 33;
        const wd = (value) => ({ value });
        return {
          ok: true, status: 200,
          json: async () => (u.includes("wikidata.org")
            ? { results: { bindings: [{ by: wd("Q105584"), method: wd("Q108403393"), score: wd(`${score}%`) }] } }
            : { ratings: [{ source: "tomatoes", value: score }] }),
        };
      },
    };
    vm.runInNewContext(`${sources}\nthis.__r = {\n${methods}\n};`, ctx);
    const titles = [{ type: "movie", tmdb: "1399" }, { type: "series", tmdb: "1399" }, { type: "series", mal: "1399" }];
    for (const site of ["wikidata", "mdblist"]) {
      asked.length = 0;
      const got = [];
      for (const ids of titles) got.push((await ctx.__r[site](ids)).scores[0].value);
      assert.deepEqual(got, ["11%", "22%", "33%"], site);
      for (const ids of titles) await ctx.__r[site](ids);
      assert.equal(asked.length, 3, `${site} asks once per title`);
    }
  });
});
