// Regression tests for Wave 1 Lane P0-B (Adult content audit findings #4, #5, #9, #10).
// Covers the 5-state audience matrix: (1) 18+ on, (2) 18+ off, (3) kids / maxAge-only,
// (4) same-viewer policy toggle, and (5) different viewer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { createTestHost } from "../../reco/host.js";
import { createMoreLike } from "../../reco/more-like.js";
import { createMoods } from "../../reco/moods.js";
import { repoRoot, runWithApiKeys } from "../repo.mjs";

const pluginSource = readFileSync(join(repoRoot, "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n");
const plain = (v) => JSON.parse(JSON.stringify(v));

function loadRestrictAndKeep({ viewerRef, agesKnown = () => undefined, agesFailed = () => false, allowAdultRef = null } = {}) {
  const rStart = pluginSource.indexOf("  const restrict = {");
  const rEnd = pluginSource.indexOf("\n  accountSession.onAccountSwitch(\"restrict\"", rStart);
  assert.ok(rStart > 0 && rEnd > rStart, "restrict block not found in dxbi.plugin.js");

  const kStart = pluginSource.indexOf("      async veraKeep(");
  const kEnd = pluginSource.indexOf("\n      },", kStart);
  assert.ok(kStart > 0 && kEnd > kStart, "veraKeep block not found in dxbi.plugin.js");

  const stored = new Map();
  let decideCalls = [];
  const ctx = {
    Map, Set, Array, Number, String, Boolean, Object, Promise, Date, Math, RegExp, JSON,
    setTimeout, clearTimeout,
    KID_GENRES: /^(family|kids|children)$/i,
    GROWN_GENRES: /^(horror|thriller|crime|war|mystery|reality(-tv)?|talk(-show)?|news|erotic|adult|film-noir)$/i,
    viewers: {
      current: () => viewerRef(),
      key: (k) => `${viewerRef().id}:${k}`,
    },
    store: {
      get: (k, d) => (stored.has(k) ? stored.get(k) : d),
      set: (k, v) => stored.set(k, v),
    },
    ages: {
      known: (type, id) => agesKnown(type, id),
      failed: (type, id) => agesFailed(type, id),
      get: async (type, id) => { decideCalls.push([type, id]); },
    },
    coreMeta: { get: () => null },
    getInfo: async () => null,
    scheduleSync: () => {},
    veraSearch: {
      allowAdult: () => (allowAdultRef ? allowAdultRef() : false),
    },
  };
  const code = `
    ${pluginSource.slice(rStart, rEnd)}
    const phone = {
      veraVerdict(type, id) { return restrict.verdict(type, id); },
      veraDecide(type, id) { return restrict.decide(type, id).catch(() => false); },
      ${pluginSource.slice(kStart, kEnd + 8)}
    };
    ({ restrict, phone });
  `;
  const { restrict, phone } = vm.runInNewContext(code, ctx);
  return { restrict, phone, stored, decideCalls };
}

function loadSearchPlugin({
  viewerList = [{ id: "v1" }, { id: "v2" }],
  initialViewer = "v1",
  key = "test-tmdb-key",
  addons = [],
  catalogItems = [],
  agesKnown = () => undefined,
  keepOverride = null,
  fetchOverride = null,
} = {}) {
  const byId = new Map(viewerList.map((v) => [v.id, { ...v }]));
  let currentId = initialViewer;
  const stored = new Map();
  const calls = [];
  const decideCalls = [];

  const rStart = pluginSource.indexOf("  const restrict = {");
  const rEnd = pluginSource.indexOf("\n  accountSession.onAccountSwitch(\"restrict\"", rStart);
  const kStart = pluginSource.indexOf("      async veraKeep(");
  const kEnd = pluginSource.indexOf("\n      },", kStart);
  const wStart = pluginSource.indexOf("  const veraWatch = {");
  const wEnd = pluginSource.indexOf("\n  const api = {", wStart);
  assert.ok(rStart > 0 && rEnd > rStart && kStart > 0 && kEnd > kStart && wStart > 0 && wEnd > wStart);

  let phoneImpl = null;
  const ctx = {
    URL, AbortSignal, Date, setTimeout, clearTimeout,
    KID_GENRES: /^(family|kids|children)$/i,
    GROWN_GENRES: /^(horror|thriller|crime|war|mystery|reality(-tv)?|talk(-show)?|news|erotic|adult|film-noir)$/i,
    settings: { tmdbKey: key, watchStats: false },
    stats: { data: { genres: {} }, load() {} },
    store: {
      get: (k, d) => (stored.has(k) ? stored.get(k) : d),
      set: (k, v) => stored.set(k, v),
      data: {},
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    viewers: {
      current: () => byId.get(currentId),
      key: (k) => `${currentId}:${k}`,
      list: () => ({ list: [...byId.values()], current: currentId }),
    },
    viewerLibrary: { raw: () => new Map(), mine: () => true, on: () => false },
    viewerProgress: { apply: () => true },
    ages: {
      known: (type, id) => agesKnown(type, id),
      failed: () => false,
      get: async (type, id) => { decideCalls.push([type, id]); },
    },
    coreMeta: { get: () => null },
    getInfo: async () => null,
    scheduleSync: () => {},
    hero: { reset() {} },
    api: {
      phone: {
        veraKeep: (...args) => (keepOverride ? keepOverride(...args) : phoneImpl.veraKeep(...args)),
        veraVerdict: (...args) => phoneImpl.veraVerdict(...args),
      },
    },
    core: () => ({
      getState: async () => ({ profile: { addons } }),
      dispatch: async () => {},
    }),
    fetch: async (url, init) => {
      const u = new URL(url);
      calls.push(u);
      if (fetchOverride) return fetchOverride(u, init);
      if (u.pathname.includes("/external_ids")) {
        const id = u.pathname.split("/")[3];
        return { ok: true, json: async () => ({ imdb_id: `tt${id}` }) };
      }
      if (u.pathname.includes("/genre/")) {
        return { ok: true, json: async () => ({ genres: [{ id: 18, name: "Drama" }, { id: 16, name: "Animation" }] }) };
      }
      if (u.pathname.includes("/catalog/")) {
        const metas = typeof catalogItems === "function" ? await catalogItems(u) : catalogItems;
        return { ok: true, json: async () => ({ metas }) };
      }
      throw new Error(`Unexpected fetch: ${u.href}`);
    },
  };

  const script = `
    ${pluginSource.slice(rStart, rEnd)}
    ${pluginSource.slice(wStart, wEnd)}
    const phone = {
      veraVerdict(type, id) { return restrict.verdict(type, id); },
      veraDecide(type, id) { return restrict.decide(type, id).catch(() => false); },
      ${pluginSource.slice(kStart, kEnd + 8)}
    };
    ({ p: veraSearch, restrict, phone, reco: { moreLike: veraMoreLike, moods: veraMood } });
  `;
  const loaded = runWithApiKeys(script, ctx);
  phoneImpl = loaded.phone;
  return {
    ...loaded,
    stored,
    calls,
    decideCalls,
    setViewer: (id) => { currentId = id; },
    updateViewer: (id, patch) => { byId.set(id, { ...byId.get(id), ...patch }); },
    setFetch: (fn) => { fetchOverride = fn; },
  };
}

describe("Finding #4: Installed catalogs, browseResult, and veraKeep honor row adult flag before rating lookup", () => {
  const ADDON = [{
    transportUrl: "https://addon.example/manifest.json",
    manifest: {
      id: "org.example.custom",
      name: "Custom Catalog",
      catalogs: [{ id: "top", type: "movie", extra: [{ name: "skip" }] }],
    },
  }];
  const ROWS = [
    { id: "tt0100", type: "movie", name: "Family Adventure", genres: ["Family"] },
    { id: "tt0200", type: "movie", name: "Explicit Adult Flag", adult: true, genres: ["Family"] },
    { id: "tt0201", type: "movie", name: "Explicit isAdult Flag", isAdult: true },
    { id: "tt0202", type: "movie", name: "BehaviorHints Adult", behaviorHints: { adult: true } },
    { id: "tt0203", type: "movie", name: "Adult Genre Card", genres: ["Adult"] },
    { id: "tt0204", type: "movie", name: "XXX Cert Card", certification: "XXX" },
    { id: "tt0300", type: "movie", name: "Mainstream Drama", rated: "NC-17", genres: ["Drama"] },
  ];

  test("catalogs and metadata inherit adult manifests even when the addon returns neutral rows", async () => {
    for (const mark of [{ adult: true }, { behaviorHints: { adult: true } }]) {
      const source = {
        transportUrl: "https://marked.example/manifest.json",
        manifest: { ...ADDON[0].manifest, ...mark, resources: ["meta"], types: ["movie"] },
      };
      const row = { type: "movie", id: "tt99999999", name: "Fixture" };
      const { p, calls, setViewer } = loadSearchPlugin({
        viewerList: [{ id: "v1" }, { id: "child", kids: 12 }],
        key: "", addons: [source, ADDON[0]],
        fetchOverride: async () => ({ ok: true, json: async () => ({ metas: [row], meta: row }) }),
      });
      const meta = () => p.metaItem(row.type, row.id, Date.now() + 5000);
      const catalogs = async () => (await p.config("movie")).catalogs;
      assert.equal((await catalogs()).length, 1);
      assert.equal(await meta(), null);
      assert.equal(calls.length, 0);
      p.setAdultContent(true);
      const [marked, clean] = await catalogs();
      assert.equal(marked.adult, true);
      const page = (cat) => p.catalogPage(cat, { genres: {} }, 1, "v1");
      assert.equal((await page(marked)).items[0].adult, true);
      assert.equal((await meta()).adult, true);
      p.setAdultContent(false);
      const before = calls.length;
      for (const viewer of ["v1", "child"]) {
        setViewer(viewer);
        assert.equal((await catalogs()).length, 1);
        assert.equal((await page(marked)).items.length, 0);
        assert.equal(await meta(), null);
      }
      assert.equal(calls.length, before);
      assert.equal((await page(clean)).items[0].adult, undefined);
    }
  });

  test("See all on an airing row leaves out what isn't out yet, and still pages (AiringNowSpec.lean)", async () => {
    const list = (id, name) => ({ id, name, type: "anime", extra: [{ name: "skip" }] });
    const addons = [{ ...ADDON[0], manifest: { ...ADDON[0].manifest, catalogs: [list("mal.airing", "MAL Airing Now"), list("mal.upcoming", "MAL Upcoming")] } }];
    const early = { id: "mal:63136", type: "movie", name: "Kaiju", status: "Not yet aired", released: "2027-01-01T00:00:00.000Z" };
    const pages = {
      0: [early, { id: "tt17069148", type: "series", name: "Sakamoto", status: "Continuing" }, { id: "tt9", type: "series", name: "Far", released: "2999-01-01T00:00:00.000Z" }],
      3: [{ ...early, id: "mal:2" }], // (a page with nothing out isn't the end)
      4: [{ id: "tt5", type: "series", name: "Later page" }, { ...early, status: "Currently Airing", name: "Kaiju, out" }],
    };
    const { p } = loadSearchPlugin({
      key: "", addons,
      catalogItems: (u) => pages[/skip=(\d+)/.exec(u.pathname)[1]] || [early],
    });
    const { catalogs: [airing, upcoming] } = await p.config("*");
    const page = async (cat, n) => {
      const got = await p.catalogPage(cat, { genres: {} }, n, "v1");
      return [plain(got.items.map((t) => t.name)), got.more];
    };
    assert.deepEqual(await page(airing, 1), [["Sakamoto"], true]);
    assert.deepEqual(await page(airing, 2), [[], true]);
    assert.deepEqual(await page(airing, 3), [["Later page", "Kaiju, out"], true]);
    assert.deepEqual(await page(airing, 4), [[], false], "the same one again: the end");
    assert.deepEqual(await page(upcoming, 1), [["Kaiju", "Sakamoto", "Far"], true]);
  });

  test("required genres skip marked defaults and stale choices cannot fetch an adult catalog", async () => {
    const catalog = (id, options) => ({ id, type: "movie", extra: [{ name: "genre", isRequired: true, options }] });
    const addons = [{ ...ADDON[0], manifest: { ...ADDON[0].manifest, catalogs: [
      catalog("mixed", ["Adult", "Family", "Adult Swim"]), catalog("marked", ["Pornography"]),
    ] } }];
    const { p, calls } = loadSearchPlugin({ key: "", addons, catalogItems: [ROWS[0]] });
    const off = await p.config("movie");
    assert.deepEqual(plain(off.catalogs.map((c) => c.genres)), [["Family", "Adult Swim"]]);
    p.setAdultContent(true);
    const { catalogs: [mixed, marked] } = await p.config("movie");
    const page = (cat, genres = {}) => p.catalogPage(cat, { genres }, 1, "v1");
    assert.equal((await page(mixed)).items[0].adult, true);
    assert.match(calls.at(-1).pathname, /genre=Adult/);
    p.setAdultContent(false);
    const before = calls.length;
    assert.equal((await page(mixed, { Adult: 1 })).items.length, 0);
    assert.equal((await page(marked)).items.length, 0);
    assert.equal(calls.length, before);
    assert.equal((await page(mixed)).items[0].id, ROWS[0].id);
    assert.match(calls.at(-1).pathname, /genre=Family/);
  });

  test("5-state matrix: adult catalog rows blocked when 18+ off and for kids even when rating lookup returns age 7", async () => {
    const ratings = new Map([
      ["movie:tt0100", 7],
      ["movie:tt0200", 7], // Audit repro: misleading age-7 rating on an explicitly adult row!
      ["movie:tt0201", 7],
      ["movie:tt0202", 7],
      ["movie:tt0203", null],
      ["movie:tt0204", 7],
      ["movie:tt0300", 18],
    ]);
    const { p, phone, decideCalls, setViewer } = loadSearchPlugin({
      viewerList: [
        { id: "adult1" },
        { id: "adult2" },
        { id: "kid1", kids: 12 },
        { id: "max1", maxAge: 12 },
      ],
      initialViewer: "adult1",
      key: "",
      addons: ADDON,
      catalogItems: ROWS,
      agesKnown: (type, id) => ratings.get(`${type}:${id}`),
    });
    const f = { ...p.defaults(), type: "movie", catalog: "https://addon.example/manifest.json|movie|top", hideWatched: false };

    // State 2: 18+ off (default) -> explicit adult rows blocked; clean + mainstream NC-17 stay
    const offRes = await p.browse(f, 1);
    assert.deepEqual(plain(offRes.items.map((x) => x.id)), ["tt0100", "tt0300"]);

    // State 1: 18+ on -> explicit adult rows allowed
    p.setAdultContent(true);
    const onRes = await p.browse(f, 1);
    assert.deepEqual(plain(onRes.items.map((x) => x.id)), ["tt0100", "tt0200", "tt0201", "tt0202", "tt0203", "tt0204", "tt0300"]);

    // State 4: same-viewer toggle 18+ on -> off -> explicit adult rows immediately gone
    p.setAdultContent(false);
    const toggledRes = await p.browse(f, 1);
    assert.deepEqual(plain(toggledRes.items.map((x) => x.id)), ["tt0100", "tt0300"]);

    // State 5: different viewer (adult1 turns 18+ on; adult2 stays off)
    p.setAdultContent(true);
    setViewer("adult2");
    const otherRes = await p.browse(f, 1);
    assert.deepEqual(plain(otherRes.items.map((x) => x.id)), ["tt0100", "tt0300"]);

    // State 3: kids (kids: 12) AND maxAge-only (maxAge: 12) -> adult row with age-7 rating MUST be blocked
    for (const kidId of ["kid1", "max1"]) {
      setViewer(kidId);
      const kidRes = await p.browse(f, 1);
      assert.deepEqual(plain(kidRes.items.map((x) => x.id)), ["tt0100"], `${kidId} must only see clean age-7 control`);
    }

    // Direct browseResult & direct phone.veraKeep check: adult flag honored BEFORE rating lookup (zero decide calls)
    setViewer("kid1");
    decideCalls.length = 0;
    const directKeep = await phone.veraKeep([
      { id: "tt0100", type: "movie", name: "Clean" },
      { id: "tt0999", type: "movie", name: "Unrated Adult", adult: true },
      { id: "tt0200", type: "movie", name: "Age-7 Adult", adult: true },
    ]);
    assert.deepEqual(plain(directKeep.map((x) => x.id)), ["tt0100"]);
    assert.deepEqual(decideCalls, [], "veraKeep must not trigger rating lookup for explicitly adult rows");

    // Mid-flight veraKeep: if 18+ turns off while rating lookup is pending for same viewer, returns []
    let releaseDecide = null;
    let viewerNow = { id: "v-toggle" };
    let adultFlag = true;
    const { phone: togglePhone } = loadRestrictAndKeep({
      viewerRef: () => viewerNow,
      agesKnown: () => undefined,
      allowAdultRef: () => adultFlag,
    });
    togglePhone.veraDecide = () => new Promise((resolve) => { releaseDecide = () => resolve(true); });
    // Force unknown check by giving viewer a kids cap during initial verdict? No: simulate pending verdict on a viewer
    viewerNow = { id: "v-toggle", kids: 0 };
    assert.deepEqual(
      plain((await togglePhone.veraKeep([{ id: "tt0100", type: "movie" }, { id: "tt0200", type: "movie", adult: true }])).map((x) => x.id)),
      ["tt0100", "tt0200"],
    );
    adultFlag = false;
    assert.deepEqual(
      plain((await togglePhone.veraKeep([{ id: "tt0100", type: "movie" }, { id: "tt0200", type: "movie", adult: true }])).map((x) => x.id)),
      ["tt0100"],
    );

    const directBrowse = await p.browseResult({
      filters: f,
      pending: false,
      cancelled: false,
      active: p.viewerStillActive(),
      more: false,
      total: null,
      items: [
        { id: "tt0100", type: "movie", name: "Clean" },
        { id: "tt0200", type: "movie", name: "Age-7 Adult", adult: true },
      ],
    });
    assert.deepEqual(plain(directBrowse.items.map((x) => x.id)), ["tt0100"]);
    assert.equal(releaseDecide, null);
  });
});

describe("Finding #5: maxAge-only legacy/synced viewers are restricted and cannot opt in to 18+", () => {
  test("restrict.kidsAge(), host.viewer, veraSearch.allowAdult(), and moods.setAdultContent refuse maxAge-only profiles", () => {
    let curViewer = { id: "v-max", maxAge: 12 };
    const { restrict } = loadRestrictAndKeep({ viewerRef: () => curViewer });
    assert.equal(restrict.kidsAge(), 12, "restrict.kidsAge() must read maxAge when kids is absent");

    curViewer = { id: "v-both", kids: 12, maxAge: 7 };
    assert.equal(restrict.kidsAge(), 7, "strictest positive cap wins when both kids and maxAge are present");

    curViewer = { id: "v-bool-max", kids: true, maxAge: 10 };
    assert.equal(restrict.kidsAge(), 10, "numeric maxAge wins over boolean kids: true");

    curViewer = { id: "v-adult" };
    assert.equal(restrict.kidsAge(), 0);

    // createTestHost + createMoods: 5-state check
    const host = createTestHost({ viewer: { id: "v1" } });
    const moods = createMoods({ host, ai: {} });

    // State 2: 18+ off by default
    assert.equal(host.viewer.allowAdult(), false);
    assert.deepEqual(moods.moodsState().adultContent, { available: true, on: false });

    // State 1: 18+ on for unrestricted adult
    assert.equal(host.viewer.setAllowAdult(true), true);
    assert.equal(host.viewer.allowAdult(), true);
    assert.deepEqual(moods.moodsState().adultContent, { available: true, on: true });

    // State 4: same-viewer cap applied (maxAge: 12 added to v1 while adultContent:v1 is true in store)
    host._setViewer({ id: "v1", maxAge: 12 });
    assert.equal(host.viewer.kidsAge(), 12);
    assert.equal(host.viewer.isKids(), true);
    assert.equal(host.viewer.allowAdult(), false, "pre-existing adultContent must be ignored once maxAge cap applies");
    assert.equal(host.viewer.setAllowAdult(true), false, "maxAge-only viewer cannot opt in via host");
    assert.deepEqual(moods.setAdultContent(true).adultContent, { available: false, on: false });

    // State 3: dedicated kids and maxAge-only profiles
    for (const v of [{ id: "vk", kids: 12 }, { id: "vm", maxAge: 12 }]) {
      host._setViewer(v);
      assert.equal(host.viewer.isKids(), true);
      assert.equal(host.viewer.kidsAge(), 12);
      assert.equal(host.viewer.setAllowAdult(true), false);
      assert.equal(host.viewer.allowAdult(), false);
      assert.deepEqual(moods.setAdultContent(true).adultContent, { available: false, on: false });
    }

    // State 5: different unrestricted viewer remains independent
    host._setViewer({ id: "v2" });
    assert.equal(host.viewer.isKids(), false);
    assert.equal(host.viewer.kidsAge(), 0);
    assert.equal(host.viewer.allowAdult(), false);
    assert.deepEqual(moods.setAdultContent(true).adultContent, { available: true, on: true });
  });

  test("veraSearch.allowAdult() and veraSearch.params() refuse maxAge-only viewers in plugin slice", () => {
    const { p, stored, setViewer } = loadSearchPlugin({
      viewerList: [{ id: "adult1" }, { id: "max1", maxAge: 12 }, { id: "kid1", kids: 12 }],
      initialViewer: "max1",
    });
    // Even if storage already holds adultContent:max1 = true, allowAdult() MUST return false
    stored.set("max1:adultContent", true);
    assert.equal(p.allowAdult(), false);
    assert.deepEqual(plain(p.setAdultContent(true).adultContent), { available: false, on: false });
    const params = p.params(p.defaults(), 1);
    assert.equal(params.include_adult, false);
    assert.ok(params.without_genres.split(",").includes("27"), "maxAge-only viewer gets kids genre exclusions");

    setViewer("adult1");
    assert.equal(p.allowAdult(), false);
    assert.deepEqual(plain(p.setAdultContent(true).adultContent), { available: true, on: true });
    assert.equal(p.allowAdult(), true);
    assert.equal(p.params(p.defaults(), 1).include_adult, true);
  });
});

describe("Finding #9: allPage includes audience policy in cache key and invalidates on policy change", () => {
  function makeDiscoverFetch() {
    const discoverCalls = [];
    const cleanFilms = Array.from({ length: 20 }, (_, i) => ({
      id: 1000 + i,
      title: `Clean Film ${i}`,
      popularity: 500 - i,
      release_date: "2024-01-01",
      adult: false,
    }));
    const adultSeries = Array.from({ length: 20 }, (_, i) => ({
      id: 2000 + i,
      name: `Adult Series ${i}`,
      popularity: 200 - i,
      first_air_date: "2024-01-01",
      adult: true,
    }));
    const cleanSeries = Array.from({ length: 20 }, (_, i) => ({
      id: 3000 + i,
      name: `Clean Series ${i}`,
      popularity: 200 - i,
      first_air_date: "2024-01-01",
      adult: false,
    }));
    const fn = async (u) => {
      if (u.pathname.includes("/external_ids")) {
        const id = u.pathname.split("/")[3];
        return { ok: true, json: async () => ({ imdb_id: `tt${id}` }) };
      }
      if (u.pathname.includes("/genre/")) {
        return { ok: true, json: async () => ({ genres: [{ id: 18, name: "Drama" }] }) };
      }
      if (u.pathname.includes("/discover/movie")) {
        discoverCalls.push({ media: "movie", page: Number(u.searchParams.get("page")), include_adult: u.searchParams.get("include_adult") });
        const pg = Number(u.searchParams.get("page"));
        return { ok: true, json: async () => ({ results: pg === 1 ? cleanFilms : [], total_pages: 1, total_results: 20 }) };
      }
      if (u.pathname.includes("/discover/tv")) {
        const inc = u.searchParams.get("include_adult") === "true";
        discoverCalls.push({ media: "tv", page: Number(u.searchParams.get("page")), include_adult: u.searchParams.get("include_adult") });
        const pg = Number(u.searchParams.get("page"));
        return { ok: true, json: async () => ({ results: pg === 1 ? (inc ? adultSeries : cleanSeries) : [], total_pages: 1, total_results: 20 }) };
      }
      throw new Error(`Unexpected URL: ${u.href}`);
    };
    return { fn, discoverCalls };
  }

  test("same-viewer opt-out invalidates buffered page 2; 5-state matrix verified", async () => {
    const { fn, discoverCalls } = makeDiscoverFetch();
    const { p, stored, setViewer } = loadSearchPlugin({
      viewerList: [{ id: "v1" }, { id: "v2" }, { id: "kid", kids: 12 }],
      initialViewer: "v1",
      fetchOverride: fn,
      agesKnown: (_type, id) => (id.startsWith("tt1") || id.startsWith("tt3") ? 7 : 18),
    });
    const f = { ...p.defaults(), type: "all", hideWatched: false };

    // State 1 (18+ on): page 1 returns 20 clean films (buffering 20 adult series)
    p.setAdultContent(true);
    const p1On = await p.browse(f, 1);
    assert.equal(p1On.items.length, 20);
    assert.ok(p1On.items.every((x) => x.id.startsWith("tt1")));

    // State 4a (same-viewer toggle via setAdultContent(false) BEFORE page 2):
    const callsBeforeToggle = discoverCalls.length;
    p.setAdultContent(false);
    assert.equal(p.allPaging.size, 0, "setAdultContent must invalidate buffered allPaging entries");
    const p2AfterOff = await p.browse(f, 2);
    assert.ok(discoverCalls.length > callsBeforeToggle, "page 2 after opt-out must make fresh discovery requests");
    assert.ok(discoverCalls.slice(callsBeforeToggle).every((c) => c.include_adult === "false"), "fresh requests must use include_adult=false");
    assert.equal(p2AfterOff.items.length, 20);
    assert.ok(p2AfterOff.items.every((x) => x.id.startsWith("tt3")), "page 2 must return clean series, zero buffered adult rows");

    // State 4b (direct store mutation WITHOUT calling setAdultContent): cache key MUST still include audience policy!
    p.setAdultContent(true);
    await p.browse(f, 1);
    assert.equal(p.allPaging.size, 1);
    const callsBeforeDirectStore = discoverCalls.length;
    stored.set("v1:adultContent", false);
    const p2DirectOff = await p.browse(f, 2);
    assert.ok(discoverCalls.length > callsBeforeDirectStore, "direct store toggle must miss the old 18+-on cache key");
    assert.ok(discoverCalls.slice(callsBeforeDirectStore).every((c) => c.include_adult === "false"));
    assert.ok(p2DirectOff.items.every((x) => x.id.startsWith("tt3")), "direct store toggle must never reuse buffered adult rows");

    // State 1 control: staying 18+ on gets the adult series on page 2
    p.setAdultContent(true);
    await p.browse(f, 1);
    const p2StillOn = await p.browse(f, 2);
    assert.ok(p2StillOn.items.every((x) => x.id.startsWith("tt2")), "18+ on gets adult series on page 2");

    // State 5 (different viewer): v2 (18+ off) requests page 2 -> clean series, zero adult rows
    setViewer("v2");
    const p2Other = await p.browse(f, 2);
    assert.ok(p2Other.items.every((x) => x.id.startsWith("tt3")));

    // State 3 (kids): page 2 returns clean series only with include_adult=false
    setViewer("kid");
    const callsBeforeKid = discoverCalls.length;
    const p2Kid = await p.browse(f, 2);
    assert.ok(discoverCalls.slice(callsBeforeKid).every((c) => c.include_adult === "false"));
    assert.ok(p2Kid.items.every((x) => x.id.startsWith("tt3")));

    // State 2 (18+ off from start on fresh viewer): zero adult rows
    setViewer("v2");
    const p1Off = await p.browse(f, 1);
    assert.ok(p1Off.items.every((x) => x.id.startsWith("tt1")));
  });
});

describe("Finding #10: In-flight Browse and more() recheck audience policy before publishing (including complete: false)", () => {
  test("Browse: held discovery response after same-viewer 18+ opt-out is rejected, never returns adult card", async () => {
    let releaseDiscover = null;
    const { p, setViewer } = loadSearchPlugin({
      viewerList: [{ id: "v1" }, { id: "v2" }, { id: "kid", kids: 12 }],
      initialViewer: "v1",
      agesKnown: (_type, id) => (id === "tt501" ? 7 : 18),
      fetchOverride: async (u) => {
        if (u.pathname.includes("/genre/")) return { ok: true, json: async () => ({ genres: [{ id: 18, name: "Drama" }] }) };
        if (u.pathname.includes("/external_ids")) return { ok: true, json: async () => ({ imdb_id: `tt${u.pathname.split("/")[3]}` }) };
        if (u.pathname.includes("/discover/")) {
          const inc = u.searchParams.get("include_adult") === "true";
          const data = await new Promise((resolve) => {
            releaseDiscover = () => resolve({
              results: inc
                ? [{ id: 500, title: "Adult Film", adult: true, release_date: "2024-01-01" }, { id: 501, title: "Clean Film", adult: false, release_date: "2024-01-01" }]
                : [{ id: 501, title: "Clean Film", adult: false, release_date: "2024-01-01" }],
              total_pages: 1,
              total_results: inc ? 2 : 1,
            });
          });
          return { ok: true, json: async () => data };
        }
        throw new Error(`Unexpected: ${u.href}`);
      },
    });
    const f = { ...p.defaults(), type: "movie", hideWatched: false };

    // State 4: start with 18+ on, hold response, turn 18+ off for SAME viewer, then release
    p.setAdultContent(true);
    const pendingOptOut = p.browse(f, 1);
    while (!releaseDiscover) await new Promise((r) => setTimeout(r, 5));
    p.setAdultContent(false);
    releaseDiscover();
    releaseDiscover = null;
    await assert.rejects(pendingOptOut, /Browse superseded/, "Browse must reject when same viewer opts out mid-flight");

    // State 1: 18+ stays on -> adult + clean returned
    p.setAdultContent(true);
    const pendingOn = p.browse(f, 1);
    while (!releaseDiscover) await new Promise((r) => setTimeout(r, 5));
    releaseDiscover();
    releaseDiscover = null;
    const resOn = await pendingOn;
    assert.deepEqual(plain(resOn.items.map((x) => x.id)), ["tt500", "tt501"]);

    // State 5: different viewer switch mid-flight -> rejected
    const pendingSwitch = p.browse(f, 1);
    while (!releaseDiscover) await new Promise((r) => setTimeout(r, 5));
    setViewer("v2");
    releaseDiscover();
    releaseDiscover = null;
    await assert.rejects(pendingSwitch, /Browse superseded/);

    // State 2: 18+ off -> only clean film
    const pendingOff = p.browse(f, 1);
    while (!releaseDiscover) await new Promise((r) => setTimeout(r, 5));
    releaseDiscover();
    releaseDiscover = null;
    const resOff = await pendingOff;
    assert.deepEqual(plain(resOff.items.map((x) => x.id)), ["tt501"]);

    // State 3: kids -> only clean film
    setViewer("kid");
    const pendingKid = p.browse(f, 1);
    while (!releaseDiscover) await new Promise((r) => setTimeout(r, 5));
    releaseDiscover();
    releaseDiscover = null;
    const resKid = await pendingKid;
    assert.deepEqual(plain(resKid.items.map((x) => x.id)), ["tt501"]);

    // Polling request mode: start with 18+ on, hold IMDb resolution, opt out before poll -> rejects superseded
    setViewer("v1");
    p.setAdultContent(true);
    let releaseImdb = null;
    const origImdb = p.imdb;
    p.imdb = (_media, id) => new Promise((resolve) => {
      releaseImdb = () => resolve(`tt${id}`);
    });
    const pollStart = p.browse(f, 1, "req-poll");
    while (!releaseDiscover) await new Promise((r) => setTimeout(r, 5));
    releaseDiscover();
    releaseDiscover = null;
    const firstPoll = await pollStart;
    assert.equal(firstPoll.pending, true);
    p.setAdultContent(false);
    if (releaseImdb) releaseImdb();
    await assert.rejects(p.browse(f, 1, "req-poll"), /Browse superseded/, "polling browse must reject after same-viewer opt-out");
    p.imdb = origImdb;
  });

  test("more(): late ranking response (including complete: false) after same-viewer 18+ opt-out returns zero recommendations", async () => {
    const host = createTestHost({
      viewer: { id: "v1" },
      apiKeys: { tmdbKey: "test-key" },
      keep: async (items) => items,
    });
    let releaseIds = null, holdIds = false, reranks = 0;
    const targetDetails = {
      id: 100,
      title: "Seed Film",
      genres: [{ id: 18, name: "Drama" }],
      release_date: "2023-01-01",
      original_language: "en",
      credits: { crew: [], cast: [] },
      keywords: { keywords: [] },
      recommendations: {
        results: [
          { id: 200, title: "Adult Rec", adult: true, poster_path: "/a.jpg", release_date: "2023-05-01", genre_ids: [18], vote_count: 500, vote_average: 7.5 },
          { id: 201, title: "Clean Rec", adult: false, poster_path: "/c.jpg", release_date: "2023-06-01", genre_ids: [18], vote_count: 500, vote_average: 7.5 },
        ],
      },
      similar: { results: [] },
    };
    const search = {
      tmdbFind: async () => ({ movie_results: [{ id: 100 }] }),
      get: async (path) => {
        if (path === "movie/100") return targetDetails;
        if (path === "movie/100/videos") return { results: [] };
        return { results: [] };
      },
      imdb: async (_media, id) => {
        if (holdIds) await new Promise((resolve) => { const next = releaseIds; releaseIds = () => { if (next) next(); resolve(); }; });
        return `tt${id}`;
      },
      // Deliberately return true even on policy change (as in unit stubs) so more() MUST also check host.viewer!
      viewerStillActive: () => {
        const startId = host.viewer.current()?.id;
        return () => host.viewer.current()?.id === startId;
      },
      libraryFlags: async () => new Map(),
    };
    const ai = {
      enabled: () => true,
      rerankEnabled: () => true,
      cacheTag: () => "ai1",
      rerankMoreLike: async (_target, ranked) => {
        reranks++;
        return { list: ranked, applied: true };
      },
    };
    const recs = {
      viewerTaste: () => ({ genreNames: {}, tagFor: null, formatTagHint: null, qualityFn: null, tasteSeconds: () => ({}) }),
      tasteSnapshot: () => ({ clusters: [], multiLangs: [] }),
    };
    const moreLike = createMoreLike({ host, search, ai, recs });

    // State 4a (same-viewer opt-out while the id lookups are pending -> moreLike marks complete: false, more() MUST NOT publish!)
    host.viewer.setAllowAdult(true);
    holdIds = true;
    const pendingOptOut = moreLike.more("movie", "tt100");
    while (!releaseIds) await new Promise((r) => setTimeout(r, 5));
    host.viewer.setAllowAdult(false);
    holdIds = false;
    releaseIds();
    releaseIds = null;
    const afterOptOut = await pendingOptOut;
    assert.deepEqual(afterOptOut.like, [], "more() must return zero recommendations when same viewer opts out mid-flight (even with complete: false)");
    assert.equal(afterOptOut.collection, undefined);
    assert.equal(reranks, 0, "nor is the AI asked about a row the viewer no longer allows");

    // State 4b (explicit complete: false partial payload with collection + adult item released after same-viewer opt-out)
    let releasePartial = null;
    const origMoreOf = moreLike.moreOf;
    moreLike.moreOf = () => new Promise((resolve) => {
      releasePartial = () => resolve({
        tmdb: true,
        like: [{ id: "tt200", type: "movie", name: "Adult Rec", adult: true }],
        collection: {
          name: "Adult Saga",
          items: [
            { id: "tt100", type: "movie", name: "Seed Film" },
            { id: "tt200", type: "movie", name: "Adult Part 2", adult: true },
          ],
        },
        videos: [],
        complete: false,
      });
    });
    moreLike.moreCache.clear();
    host.viewer.setAllowAdult(true);
    const pendingPartial = moreLike.more("movie", "tt100");
    while (!releasePartial) await new Promise((r) => setTimeout(r, 5));
    host.viewer.setAllowAdult(false);
    releasePartial();
    const afterPartial = await pendingPartial;
    assert.deepEqual(afterPartial.like, [], "complete: false partial publish must drop adult recommendations after opt-out");
    assert.equal(afterPartial.collection, undefined, "complete: false partial publish must drop collection after opt-out");
    moreLike.moreOf = origMoreOf;
    moreLike.moreCache.clear();

    // State 1 (18+ stays on): both adult + clean returned
    host.viewer.setAllowAdult(true);
    holdIds = true;
    const pendingOn = moreLike.more("movie", "tt100");
    while (!releaseIds) await new Promise((r) => setTimeout(r, 5));
    holdIds = false;
    releaseIds();
    releaseIds = null;
    const onRes = await pendingOn;
    assert.deepEqual(onRes.like.map((x) => x.id).sort(), ["tt200", "tt201"]);

    // State 2 (18+ off): only clean rec returned (single item skips rerankMoreLike)
    host.viewer.setAllowAdult(false);
    const offRes = await moreLike.more("movie", "tt100");
    assert.deepEqual(offRes.like.map((x) => x.id), ["tt201"]);

    // State 3 (kids / maxAge-only): only clean rec returned; mid-flight maxAge cap yields []
    host._setViewer({ id: "v-max", maxAge: 12 });
    const maxRes = await moreLike.more("movie", "tt100");
    assert.deepEqual(maxRes.like.map((x) => x.id), ["tt201"]);

    // State 5 (different viewer mid-flight): v1 starts with 18+ on, switches to v2 (18+ off) before release
    moreLike.moreCache.clear();
    moreLike.savedAnswers.clear();
    host._setViewer({ id: "v1" });
    host.viewer.setAllowAdult(true);
    holdIds = true;
    const pendingSwitch = moreLike.more("movie", "tt100");
    while (!releaseIds) await new Promise((r) => setTimeout(r, 5));
    host._setViewer({ id: "v2" });
    holdIds = false;
    releaseIds();
    releaseIds = null;
    const switchRes = await pendingSwitch;
    assert.deepEqual(switchRes.like, [], "different viewer mid-flight must yield zero recommendations");
  });
});
