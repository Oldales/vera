// StreamSafetySpec.lean. All links and network responses are local fixtures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { deflateSync } from "node:zlib";
import { createEngineViews, projectAddonsSnapshot } from "../../bridge/views.js";
import { veraNormalizeStreams, veraPlayerLinkVerdict } from "../../picker/normalize.js";
import { adultCtx } from "../adult-globals.mjs";
import { veraAdultStreamText, veraOnlyThisEpisode, veraStreamAdultVerdict, veraStreamRowCheck } from "../../picker/normalize.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r/g, "");
const plugin = read("../../../dxbi.plugin.js");
const desktop = read("../../desktop/title.js");
const cut = (s, a, b) => {
  const from = s.indexOf(a), to = s.indexOf(b, from + 1);
  assert.ok(from >= 0 && to > from, a);
  return s.slice(from, to);
};

test("Downloads rechecks 18+ for the list, actions and watched cleanup without erasing hidden records", () => {
  let on = true;
  const removed = [];
  const ui = vm.runInNewContext("({" +
    cut(plugin, "    visibleList(", "    percent: (x)") +
    cut(plugin, "    onPageClick(e, el) {", "    size(bytes) {") +
    cut(plugin, "    act(a, id) {", "    // ---- The Downloads page") + "})", { veraAdultOptIn: () => on });
  ui.list = ["adult", "clean", "legacy"].map((id) => ({ id, metaId: id, videoId: id, veraAdult: id, watchedAt: 5, state: "done" }));
  ui.api = { action: (action, id) => removed.push([action, id]) };
  assert.equal(ui.entry("adult").id, "adult");
  on = false;
  assert.equal(ui.entry("adult"), null);
  assert.deepEqual(ui.visibleList().map((x) => x.id), ["clean", "legacy"]);
  ui.act("remove", "adult");
  ui.onPageClick({ target: { closest: (q) => q === "[data-a]" ? { dataset: { a: "removeWatched" } } : null } }, {});
  assert.deepEqual(removed, [["remove", "clean"], ["remove", "legacy"]]);
  on = true;
  assert.equal(ui.visibleList().length, 3);
});

// AdultSafetySpec.showSaved. The desktop branch above runs the real list with all three saved classes.
test("native lists keep the same marked-only visibility rule and scope cleanup to visible items", () => {
  const ios = read("../../../ios/Dxbi/Player/Downloads.swift");
  const phone = "../../../tv/app/src/";
  const pkg = "/java/com/notdxbi/dxbi/tv/";
  const kotlin = read(phone + "main" + pkg + "phone/VeraPlayAnswer.kt");
  const saved = read(phone + "mobile" + pkg + "phone/ui/library/VeraSaved.kt");
  assert.match(kotlin, /fun showSaved\(.* = optedIn \|\| storedOf\(stream\) != Stored.ADULT/);
  assert.ok(saved.includes("items.filter { VeraPlayAnswer.showSaved(on, it.stream) }"));
  assert.ok(ios.includes("stremio?.libraryCachedAllowAdult == true ? items : items.filter { $0.adultClass != .adult }"));
  const bulk = cut(ios, "    func removeWatched()", "    func remove(_ item:");
  assert.equal(bulk.match(/for item in visibleItems/g)?.length, 3);
  assert.ok(read(phone + "mobile" + pkg + "phone/ui/DownloadUi.kt").includes("Downloads.removeWatched(context, items)"));
});

const film = { id: "tt99999901", name: "Arrival", type: "movie", releaseInfo: "2016" };
const clean = "Arrival.2016.2160p.WEB.mkv";
const ready = (content) => ({ content: { type: "Ready", content } });
const page = (streams, meta = film) => ({
  selected: { metaPath: meta, streamPath: { id: meta.id } }, streams: [ready(streams)], metaItem: ready(meta),
});
const item = (filename, extra = {}) => ({ st: { behaviorHints: { filename }, ...extra }, d: {} });
function filter(items, meta = film, aiVerdictAdapter = {}) {
  veraOnlyThisEpisode(items, page([], meta), { videoId: meta.id, type: meta.type }, { aiVerdictAdapter, aliasAdapter: {}, log() {} });
  return items;
}

test("a provider mark follows neutral copies through catalogs, the picker and direct playback", async (t) => {
  const transportUrl = "https://provider.invalid/manifest.json";
  const manifest = { name: "Fixture", id: "fixture", behaviorHints: { adult: true } };
  const addon = { transportUrl, manifest };
  const ctx = { profile: { addons: [addon] } };
  const old = globalThis.core, search = globalThis.veraSearch;
  t.after(() => {
    if (old === undefined) delete globalThis.core; else globalThis.core = old;
    if (search === undefined) delete globalThis.veraSearch; else globalThis.veraSearch = search;
  });
  globalThis.core = () => ({ getState: async () => ctx });
  const st = { url: "https://cdn.invalid/v/17", behaviorHints: { filename: clean } };
  const link = "#/player/" + encodeURIComponent(deflateSync(JSON.stringify(st)).toString("base64")) + "/" +
    encodeURIComponent(transportUrl) + "/meta/movie/" + film.id + "/" + film.id;
  st.deepLinks = { player: link };
  const state = page([], film);
  state.streams = [{ ...ready([st]), addon }];
  const projected = { id: "private", type: "movie", name: "Private", addon: { manifest: {
    catalogs: [{ id: "private", type: "movie", behaviorHints: { adult: true } }],
  } } };
  const stateWithoutFlags = { catalog: { ...projected, ...ready([film]) }, selectable: { catalogs: [
    projected, { ...projected, type: "series" },
  ] } };
  const discover = createEngineViews().discover(stateWithoutFlags);
  assert.equal(discover.catalogs.length, 1);
  assert.deepEqual(discover.items, []);
  assert.equal(createEngineViews({ allowAdult: () => true }).discover(stateWithoutFlags).items[0].adult, true);
  const adultPage = page([], { ...film, adult: true });
  adultPage.streams = state.streams;
  const hidden = createEngineViews().meta_details(adultPage);
  assert.equal(hidden.meta, null);
  assert.deepEqual(hidden.streams, []);
  assert.equal(createEngineViews({ allowAdult: () => true }).meta_details(adultPage).meta.adult, true);
  const board = { catalogs: [{ ...ready([film]), addon }] };
  const selectable = { catalogs: [{ name: "Open" }, { name: "Private", behaviorHints: { adult: true } }, { name: "Restricted", addon }] };
  assert.deepEqual(createEngineViews().discover({ selectable }).catalogs.map(c => c.name), ["Open"]);
  assert.equal(createEngineViews({ allowAdult: () => true }).discover({ selectable }).catalogs.length, 3);
  assert.equal(projectAddonsSnapshot(ctx).addons[0].manifest.adult, true);
  assert.deepEqual(createEngineViews().board(board).catalogs, []);
  assert.equal(createEngineViews({ allowAdult: () => true }).board(board).catalogs[0].items[0].adult, true);
  for (const on of [false, true]) {
    globalThis.veraSearch = { allowAdult: () => on };
    assert.ok(veraStreamRowCheck(state).wrong.has(link.slice(1)));
    assert.equal(veraNormalizeStreams([{ st, addon }], { meta: film, type: "movie", log() {} }).length, 0);
    assert.equal((await veraPlayerLinkVerdict(link, { meta: film })).verdict, "deny");
    assert.equal((await veraPlayerLinkVerdict(link, { meta: { ...film, adult: true } })).verdict, on ? "allow" : "deny");
  }
  manifest.behaviorHints.adult = false;
  assert.equal((await veraPlayerLinkVerdict(link, { meta: film })).verdict, "allow");
});

test("the same markers are rejected next to a quality, in folders and on the stream itself", () => {
  const markers = ["XXX", "Pornography", "Pornhub", "Hentai", "NSFW", "OnlyFans", "Blowjob", "Brazzers", "Spankbang", "Gets.Banged"];
  for (const token of ["AB7XXX9QZ", "k2porn4", "9AB7XXX9QZ", "AB123XXX9"]) {
    assert.equal(veraStreamAdultVerdict({ url: "https://cdn.test/d/" + token + "/" + clean }, film), "allow");
    assert.equal(veraStreamAdultVerdict({ url: "https://cdn.test/d/" + token }, film), "deny");
  }
  const bad = [
    ...["VR-180", "VR_180", "VR.180", "VR 180", "VR-360", "LR180°", "180°_SBS",
      "Only.Fans", "Only-Fans", "Sex.Like.Real", "VR.in.Asia", "X.X.X", "P.O.R.N", "XXXVR", "VRXXX", "pornVR", "P\u200Born"].map((tag) => item("Arrival.2016." + tag + ".2160p.WEB.mkv")),
    item(clean, { url: "https://cdn.test/v1porn2/" }), item(clean, { url: "https://cdn.test/v1porn2%2F//" }),
    ...["xxx1clips2", "hentai2ep1", "onlyfans1set2", "porn1hd2", "xxx1porn2", "AB720pXXX9"].map((folder) => item(clean, { url: "https://cdn.test/" + folder + "/" + clean })),
    ...["4KPorn", "UHDxxx", "HDRporn", "WEBxxx", "BluRayPorn", "HEVCxxx",
      "HDporn", "FHDxxx", "HDTVxxx", "DVDRipporn", "BDRipxxx", "REMUXporn", "10bitxxx", "PornHD", "XXXUHD", "pornWEBDL", "ArrivalUHDxxx"].map((tag) => item("Arrival.2016." + tag + ".mkv")),
    ...markers.flatMap((m) => [item("Arrival.2016." + m + "2160p.mkv"), item("Arrival.2016.1080p" + m + ".mkv")]),
    item("Arrival.2016.VR1802160p.mkv"), item("Arrival.2016.VR360.mp4"),
    item(clean, { url: "https://cdn.invalid/f/%2558%2558%2558/Arrival.mkv" }),
    item(clean, { externalUrl: "https://cdn.invalid/f/XXX%2FArrival.mkv" }),
    item(clean, { deepLinks: { externalPlayer: { web: "https://external.invalid/XXX/Arrival" } } }),
    item(clean, { deepLinks: { externalPlayer: { href: "https://external.invalid/Arrival.XXX" } } }),
    ...["rarUrls", "zipUrls", "7zipUrls", "tgzUrls", "tarUrls", "nzbUrls"].map((field) =>
      item(clean, { [field]: ["https://cdn.invalid/XXX/copy.rar"] })),
    item(clean, { fileMustInclude: ["XXX"] }),
    item(clean, { adult: true }), item(clean, { isAdult: true }), item(clean, { behaviorHints: { filename: clean, adult: true } }),
  ];
  for (const allowAdult of [true, false]) {
    for (const { st } of bad) assert.equal(veraStreamAdultVerdict(st, film, { allowAdult }), "deny", JSON.stringify(st));
  }
  const good = item(clean, { url: "https://user:password@xxx.invalid/films/Arrival.mkv?token=XXX#adult" });
  assert.deepEqual(filter([...bad, good]), [good]);
  assert.doesNotMatch(veraAdultStreamText(good.st), /xxx|password|token|adult/i);
  for (const [name, filename] of [["xXx", "X.X.X.2002.mkv"], ["X.X.X", "xxx.2002.mkv"], ["360", "360.2011.mkv"],
    ["VR-180", "VR180.2016.mkv"], ["Arrival", "Arrival.2016.180.1080p.mkv"]]) {
    assert.equal(veraStreamAdultVerdict({ name: filename }, { ...film, name }), "allow", filename);
  }
  assert.equal(veraStreamAdultVerdict({ name: "xXx2160p" }, { ...film, name: "xXx" }), "allow");
});

test("release labels and known translations count, unrelated AI rejects never return as the sole film", () => {
  const label = { st: { title: "Arrival 2016 1080p BluRay x264-SPARKS" }, d: {} };
  const translated = item("Premier.Contact.2016.FRENCH.1080p.mkv");
  const credited = item(clean, { description: "Pussy Riot fan sub group" });
  const marked = item(clean, { description: "Pussy Riot fan sub group\nXXX2160p" });
  assert.deepEqual(filter([label, translated, credited, marked]), [label, translated, credited]);
  assert.equal(!!label.d.offTitle, false);
  assert.equal(translated.d.offTitle, true, "a year and a language alone cannot identify a title");
  assert.deepEqual(filter([translated], { ...film, alternativeTitles: ["Premier Contact"] }), [translated]);
  assert.equal(!!translated.d.offTitle, false);
  const seen = [];
  const ai = { cachedFilmVerdict: ({ fragment }) => { seen.push(fragment); return "bad"; } };
  assert.deepEqual(filter([item("Unrelated.Trip.2016.2160p.WEB.mkv"), marked], film, ai), []);
  assert.deepEqual(seen, ["unrelated trip"]);
});

test("one rejected duplicate vetoes a shared desktop destination and the menu never copies unchecked text", () => {
  const href = "https://external.invalid/stream";
  const a = { externalUrl: href, description: clean };
  const b = { externalUrl: href, description: "Arrival.2016.XXX.mkv" };
  for (const pair of [[a, b], [b, a], [a, { ...a, deepLinks: { externalPlayer: { web: href + "/XXX" } } }]]) {
    const check = veraStreamRowCheck(page(pair));
    assert.ok(check.wrong.has(href));
    assert.equal(check.ok.size, 0);
  }
  const panel = {};
  const refresh = cut(desktop, "        function refreshSources() {", "        async function video(i) {");
  vm.runInNewContext("let sourceRows=[];" + refresh + "\nrefreshSources()", {
    available: () => false, live: () => true, sourceId: film.id, sourceReady: film.id,
    quickPlay: { videoOf: () => ({ videoId: film.id }) }, location: { hash: "detail" }, root: {}, $: () => panel,
    dpage: { streamItems: () => [b], streamPanel: () => { throw Error("read unchecked text"); } },
  });
  assert.match(panel.innerHTML, /No verified streams/);
});

test("desktop approval expires on a changed label, new anchor or opt-out even on the same page", async (t) => {
  let on = true;
  globalThis.veraSearch = { allowAdult: () => on };
  t.after(() => { delete globalThis.veraSearch; });
  const href = "https://external.invalid/stream";
  const makeAnchor = () => {
    const attrs = new Set();
    return {
      label: clean, getAttribute: () => href, hasAttribute: (k) => attrs.has(k), setAttribute: (k) => attrs.add(k),
      toggleAttribute: (k, v) => v ? attrs.add(k) : attrs.delete(k), removeAttribute: (k) => attrs.delete(k), append() {},
      querySelector(key) { return key === ".desc" ? { textContent: this.label } : null; },
    };
  };
  const anchors = [makeAnchor()];
  const methods = cut(plugin, '    confidenceRoute: "",', "    // (M6) The link of the stream Just press Play") +
    cut(plugin, "    ensure(refreshConfidence = true) {", "    } : {}),\n  };");
  const rows = vm.runInNewContext("({" + methods + " html:()=>'', isLink:()=>false, veraListView:async()=>null })", {
    settings: { streamRows: true }, location: { hash: "detail" }, clearTimeout, setTimeout, veraStreamRowCheck,
    document: { documentElement: makeAnchor(), createElement: () => ({}) }, ensureExtrasStyle() {},
    dpage: { DESC: ".desc", streamList: () => ({ querySelectorAll: () => anchors }), streamItems: () => anchors },
    streamTools: { data: () => ({}) }, isUsableStream: () => true, veraPick: { rank: () => 1 },
    core: () => ({ getState: async () => page([{ externalUrl: href, description: clean }], { ...film, adult: true }) }),
  });
  const approved = () => anchors.map((el) => el.hasAttribute("data-vera-checked"));
  rows.ensure();
  assert.deepEqual(approved(), [false]);
  await new Promise(setImmediate);
  assert.deepEqual(approved(), [true]);
  anchors.push(makeAnchor());
  rows.ensure(false);
  assert.deepEqual(approved(), [true, false]);
  anchors[0].label = "XXX";
  rows.ensure(false);
  assert.deepEqual(approved(), [false, false]);
  anchors[0].label = clean;
  on = false;
  rows.ensure(false);
  assert.deepEqual(approved(), [false, false]);
});

test("fallback preloading checks the episode before a range or torrent request and again after peer discovery", async (t) => {
  const source = cut(plugin, "    async run(cur, next) {", "  } : { check() {}, run: async");
  const show = { type: "series", name: "Test", id: "tt99999902", videos: [] };
  const id = show.id + ":1:2";
  let on = false;
  globalThis.veraSearch = { allowAdult: () => on };
  t.after(() => { delete globalThis.veraSearch; });
  async function requests(filename, { torrent = false, embedded = false, adult = false } = {}) {
    const stream = {
      name: "[RD+] Addon", behaviorHints: { filename, bingeGroup: "g1" },
      ...(torrent ? { infoHash: "a".repeat(40), fileIdx: 2 } : { url: "https://cdn.invalid/film" }),
    };
    const calls = [];
    const player = { metaItem: { type: "Ready", content: { ...show, adult } } };
    const prefetch = vm.runInNewContext("({" + source + "})", {
      ...adultCtx(), core: () => ({ getState: async (key) => key === "player" ? player : { profile: { addons: [{}] } } }),
      addonServes: () => true, metadataSource: { url: () => "addon" }, streamingServerUrl: () => "https://server.invalid",
      AbortController, AbortSignal, setTimeout, clearTimeout, log() {},
      fetch: async (url, opts) => {
        if (url === "addon") return { ok: true, json: async () => ({ streams: [stream] }) };
        if (opts.headers.Range) assert.equal(opts.redirect, "error");
        calls.push(opts.headers.Range || opts.method);
        if (opts.method === "POST") on = false;
        return { ok: true };
      },
    });
    await prefetch.run({ type: show.type, metaId: show.id, hints: { bingeGroup: "g1" } }, { id, streams: embedded ? [stream] : [] });
    return calls;
  }
  for (const embedded of [true, false]) {
    assert.deepEqual(await requests("Test.S01E02.XXX.1080p.mkv", { embedded }), []);
    assert.deepEqual(await requests("Test.S01E02.Pornhub2160p.mkv", { embedded, torrent: true }), []);
    assert.deepEqual(await requests("Test.S01E03.1080p.mkv", { embedded }), []);
    assert.deepEqual(await requests("Test.S01E02.1080p.mkv", { embedded }), ["bytes=0-1048575"]);
  }
  assert.deepEqual(await requests("Test.S01E02.1080p.mkv", { torrent: true }), ["POST", "bytes=0-8388607"]);
  on = true;
  assert.deepEqual(await requests("Test.S01E02.1080p.mkv", { torrent: true, adult: true }), ["POST"]);
});
