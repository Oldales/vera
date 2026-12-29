// P0-A adult safety, end to end (adult-content audit #2, #3, #6, #7, #8, #11–#14): every last
// playback decision, run from the plugin's own code, for five viewers: 18+ on, 18+ off, a kids profile, the same
// viewer turning 18+ off after the list was made, and another viewer taking over. Proved in AdultSafetySpec.lean.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import vm from "node:vm";
import { deflateSync } from "node:zlib";
import * as normalize from "../../picker/normalize.js";
import { createPluginAdapter } from "../../bridge/plugin-adapter.js";
import { createRetryCloseController } from "../../bridge/playback/retry-close.js";
import { createPayloadHelper, isAiredNext, nextLink } from "../../bridge/playback/payload.js";
import { adultCtx } from "../adult-globals.mjs";
import { veraAdultStartVerdict } from "../../core/adult-safety.js";
import { findStreamDeps } from "../stream-globals.mjs";
import { veraMadeIn } from "../../playback/subtitle-start.js";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const plugin = read("../../../dxbi.plugin.js");
const engine = read("../../../tv/app/src/main/assets/dxbi-engine.js");
const desktopTitle = read("../../desktop/title.js");
const plain = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
function between(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `missing source block: ${start}`);
  return source.slice(from, to);
}
// (the plugin's veraLinkVerdict is new in P0-A: without it, as before, a harness runs the rest so the gap shows as what plays)
const linkVerdictSrc = () => (plugin.includes("    veraLinkVerdict: async (link") ? between(plugin, "    veraLinkVerdict: async (link", "    veraTraitsOfLabel:") : "");

const DENIED = "That isn't available on this profile.";
const UNAVAILABLE = "Couldn't check that title. Try again.";
const deny = { veraDenied: "deny", message: DENIED };
const unavailable = { veraDenied: "unavailable", message: UNAVAILABLE };

const ARRIVAL = { id: "tt2543164", type: "movie", name: "Arrival", releaseInfo: "2016" };
const NIGHT = { id: "tt9990001", type: "movie", name: "Night Shift", releaseInfo: "2019", genres: ["Adult"] };
// (an addon's own adult flag only: an ordinary name, no adult genre or certificate. Search and Reco hide it; so must Play)
const FLAGGED = { id: "tt9990003", type: "movie", name: "Quiet Evening", releaseInfo: "2020", behaviorHints: { adult: true } };
const CLEAN_FILE = { [ARRIVAL.id]: "Arrival.2016.1080p.WEB.mkv", [NIGHT.id]: "Night.Shift.2019.1080p.WEB.mkv", [FLAGGED.id]: "Quiet.Evening.2020.1080p.WEB.mkv" };
const TR = "https://addon.test/manifest.json";

const stream = (file, extra = {}) => ({ name: "AIOStreams", description: file, url: `https://cdn.test/${encodeURIComponent(file)}`, behaviorHints: { filename: file }, ...extra });
const pack = (st, meta, videoId = meta.id) => {
  const enc = encodeURIComponent(deflateSync(JSON.stringify(st)).toString("base64"));
  return `#/player/${enc}/${encodeURIComponent(TR)}/${encodeURIComponent(TR)}/${meta.type}/${encodeURIComponent(meta.id)}/${encodeURIComponent(videoId)}`;
};
const listed = (file, meta, d = {}) => {
  const st = stream(file);
  st.deepLinks = { player: pack(st, meta) };
  return { st, d: { res: 1080, instant: true, ...d }, torrent: false, hint: { filename: file }, addon: { transportUrl: TR } };
};
const page = (meta) => ({
  selected: { metaPath: { type: meta.type, id: meta.id }, streamPath: { id: meta.id } },
  metaItem: { addon: { transportUrl: TR }, content: { type: "Ready", content: meta } },
});

// Viewers as vera/search/index.js allowAdult reads them: never for a kids profile, else the viewer's own setting
function viewerWorld(t) {
  const w = { current: "A", adult: {}, kids: new Set(["K"]) };
  const prev = globalThis.veraSearch;
  globalThis.veraSearch = { allowAdult: () => !w.kids.has(w.current) && w.adult[w.current] === true };
  t.after(() => { if (prev === undefined) delete globalThis.veraSearch; else globalThis.veraSearch = prev; });
  w.set = ([id, on]) => { w.current = id; w.adult[id] = on; };
  return w;
}
const STATES = [
  // [name, viewer when the list is made, viewer at Play, whether an adult title plays]
  ["18+ on", ["A", true], ["A", true], true],
  ["18+ off", ["A", false], ["A", false], false],
  ["kids profile (18+ saved on)", ["K", true], ["K", true], false],
  ["same viewer turns 18+ off after the list", ["A", true], ["A", false], false],
  ["another viewer (18+ off) takes over after the list", ["A", true], ["B", false], false],
];

// ---- Harnesses: each runs one plugin path as the app does; `arm` builds it under the list's viewer and returns the
// call made at Play time ----

function phonePlay(w, meta, file, { shown = false, items = null, lookup = null, noPage = false, probe = null } = {}) {
  const it = listed(file, meta);
  const list = items || [it];
  const qp = { played: null, play(x) { qp.played = x; }, spares: [] };
  const ps = { items: list, options: {}, library: [], state: noPage ? { selected: page(meta).selected } : page(meta), veraPick: list[0] };
  const api = vm.runInNewContext(`({ ${between(plugin, "      async play(index, veraManual, veraWant, nextToken) {", "      // Vera: a Play called off before the player opened")} veraFind, libraryLink: async () => null })`, {
    ...adultCtx(lookup ? { veraAdultTitleLookup: lookup } : {}),
    ...(probe ? { veraStreamPicker: { probeFirst: probe } } : {}),
    veraFind: () => (shown !== false ? null : { item: list[0] }),
    phoneStreams: ps, quickPlay: qp,
    veraPick: { spares: (pool, chosen) => pool.filter((x) => x !== chosen) },
    veraLast: { route: (u) => u, playing() {} },
    location: { hash: "#/detail" },
    window: { __dxbi: { veraViewer: () => w.current } },
    log() {},
  });
  const want = shown === true ? { play: it.st.deepLinks.player } : typeof shown === "string" ? { play: shown } : null;
  return { qp, it, play: () => api.play(0, !probe, want, 0) };
}

function resume(w, meta, file, { withPage = true, lookup = null, st = stream(file), videoId = meta.id, matches = normalize.veraStreamMatchesVideo } = {}) {
  const fn = vm.runInNewContext(`({ ${between(plugin, "      async veraLinkHidden(", "      veraSyncVault(")} }).veraLinkHidden`, {
    ...adultCtx(lookup ? { veraAdultTitleLookup: lookup } : {}),
    Blob, Response, DecompressionStream, atob, log() {},
    core: () => ({ getState: async (k) => (k === "ctx" ? { profile: { addons: [] } } : k === "meta_details" && withPage ? page(meta) : null) }),
    veraStreamRules: { hidden: () => false },
    veraIsMultiEp: normalize.veraIsMultiEp,
    veraStreamMatchesVideo: matches,
    veraLast: {},
  });
  return () => fn(pack(st, meta, videoId), videoId, { type: meta.type, id: meta.id });
}

function savedLink(w, meta, saved, next = [], { lookup = null, onEncode = null } = {}) {
  const api = vm.runInNewContext(`({ ${between(plugin, "      async veraSavedLink(saved, next) {", "      // Vera: tap-time lookup of this viewer's last played route")} })`, {
    ...adultCtx({ veraAdultTitleLookup: lookup || (async (type, id) => (id === meta.id ? meta : null)) }),
    core: () => ({ getState: async (k) => (k === "ctx" ? { profile: { addons: [{ transportUrl: TR, manifest: { resources: ["meta"], types: ["movie", "series"] } }] } } : null) }),
    downloads: { encode: async (s) => { onEncode?.(); return `enc-${s.behaviorHints.filename}`; } },
    quickPlay: {}, veraLast: {}, window: {},
  });
  return { call: () => api.veraSavedLink(saved, next), win: () => api.__win };
}
const savedOf = (meta, file, extra = {}) => ({ url: `file:///saved/${file}`, type: meta.type, metaId: meta.id, videoId: meta.id, filename: file, ...extra });

function download(w, meta, { chosen = null, streams = [], redirect, disposition, subtitles = async () => [] } = {}) {
  const spec = between(plugin, "    async spec(type, metaId, videoId, quality, chosen) {", "    } : {}),");
  const api = vm.runInNewContext(`({ ${spec}
    meta: async () => ({ meta: M, transport: "${TR}" }),
    torrentsOk: async () => false,
    streams: async () => S,
    ${between(plugin, "    async check(st, verdictOf) {", "    // Everything the app (or the phone) needs to save one stream")}
    pick: (items) => items[0] || null,
    subtitlesFor: subtitles,
    label: () => "1080p",
  })`, { ...adultCtx(), M: meta, S: streams, core: () => ({ getState: async () => null }), IN_TV: false, veraMadeIn,
    subtitles, AbortSignal, fetch: async (url) => ({ url: redirect?.(url) || url, status: 206, headers: { get: (k) => k === "content-disposition" ? disposition : null } }) });
  return () => api.spec(meta.type, meta.id, meta.id, "best", chosen);
}

function library(w, meta, file, { withPage = true } = {}) {
  const api = vm.runInNewContext(`({ ${between(plugin, "      async libraryLink(file, state, veraTarget) {", "      // Vera: Resume after a finished episode is the next one")} })`, {
    ...adultCtx({ veraAdultTitleLookup: async (type, id) => (id === meta.id ? meta : null) }),
    metadataSource: { addons: [{ transportUrl: "https://lib.test/manifest.json", manifest: { name: "Store" } }], url: () => "https://lib.test/stream/other/f.json" },
    fetch: async () => ({ ok: true, json: async () => ({ streams: [stream(file)] }) }),
    AbortSignal, downloads: { encode: async () => "enc" },
  });
  const fileRow = { addon: "Store", library: { type: "other", metaId: "pack1", fileId: "pack1:f" } };
  return () => api.libraryLink(fileRow, withPage ? page(meta) : { selected: page(meta).selected });
}

function qualityApi(w, meta, items, { probe = null } = {}) {
  const ps = { items, options: { torrents: true, limit: 2160 }, state: page(meta) };
  const probes = [];
  const ctx = {
    ...adultCtx(),
    phoneStreams: ps,
    veraLink: {},
    veraLast: { switched() {} },
    veraPick: { playable: () => true, order: (l) => l, choose: (l) => ({ item: l[0] }), dedupeKey: () => null },
    veraStreamPicker: { probeFirst: async (list) => { probes.push(list); await probe?.(); return list[0] || null; } },
    isUsableStream: () => true,
    quickPlay: { label: (d) => `${d.res}p` },
    String,
  };
  const api = vm.runInNewContext(`({
    ${between(plugin, "    veraStreamChoices: (videoId, playing) => {", "    // Vera: how a stream did on this device")}
    ${linkVerdictSrc()}
    ${between(plugin, "    veraQualityLink: async (link", "    } : {}),\n    saveYear")}
  })`, ctx);
  return { api, probes };
}

// Play Next's last check (retry-close resolveNextEpisode) through the real adapter and the plugin's veraLinkVerdict
function playNext(w, meta, link, { veraSavedTo = null, listedMeta = meta } = {}) {
  const dx = qualityApi(w, listedMeta || ARRIVAL, []).api;
  if (!listedMeta) dx.__noPage = true;
  const win = { __dxbi: { veraLinkVerdict: listedMeta ? dx.veraLinkVerdict : vm.runInNewContext(`({ ${between(plugin, "    veraLinkVerdict: async (link", "    veraTraitsOfLabel:")} }).veraLinkVerdict`, { ...adultCtx(), phoneStreams: null, veraLast: { isFailedRoute: () => false } }) } };
  const adapter = createPluginAdapter({ win });
  const api = {
    viewer: { current: () => w.current },
    streams: adapter.streams,
    nextUp: { hasPeek: () => true, peek: () => ({ hash: link }) },
  };
  const { resolveNextEpisode } = createRetryCloseController({ api, isPhone: true, nextLink, isAiredNext, nav: { onLine: !veraSavedTo }, win });
  return async () => (await resolveNextEpisode({ closing: {}, hash: "#/player/ep1", playbackId: "p1", veraSavedTo, allowNext: true, current: () => true, cancelled: () => false })).link;
}

function findStream(w, meta, streams, { metaState = "Ready", hints = {} } = {}) {
  let reads = 0;
  const streamHints = (st) => ({ infoHash: st.infoHash || "", filename: (st.behaviorHints && st.behaviorHints.filename) || "", bingeGroup: "", quality: "1080p" });
  const fn = vm.runInNewContext(`${between(plugin, "    async function findStream(", "\n    // -------")}\nfindStream`, {
    ...adultCtx(),
    ...findStreamDeps({ streamHints }),
    navigate: () => {},
    location: { hash: `#/detail/${meta.type}/${meta.id}/${meta.id}` },
    history: { state: null, replaceState: () => {} },
    PopStateEvent: class {},
    window: { dispatchEvent: () => {} },
    core: () => ({ getState: async () => {
      reads++;
      return {
        selected: { streamPath: { id: meta.id } },
        metaItem: metaState === "Ready" ? { content: { type: "Ready", content: meta } } : metaState === "Loading" && reads > 2 ? { content: { type: "Ready", content: meta } } : { content: { type: metaState } },
        streams: [{ content: { type: "Ready", content: streams } }],
      };
    } }),
    streamHints,
    setTimeout: (f) => globalThis.setImmediate(f), clearTimeout() {},
  });
  return { call: () => fn({ type: meta.type, metaId: meta.id, videoId: meta.id, hints }, () => true, { replace: true, timeoutMs: 2000 }), reads: () => reads };
}

const rowState = (meta, streams, metaState = "Ready") => ({
  selected: { metaPath: { type: meta.type, id: meta.id }, streamPath: { id: meta.id } },
  metaItem: metaState === "Ready" ? { content: { type: "Ready", content: meta } } : { content: { type: metaState } },
  streams: [{ content: { type: "Ready", content: streams } }],
});
// (before P0-A the desktop rows had only veraWrongStreamLinks: every row not named wrong could be picked)
const rowCheck = (state, ...rest) => {
  if (typeof normalize.veraStreamRowCheck === "function") return normalize.veraStreamRowCheck(state, ...rest);
  const wrong = normalize.veraWrongStreamLinks(state, ...rest);
  const all = state.streams.flatMap((g) => g.content.content).map((st) => (st.deepLinks && st.deepLinks.player ? st.deepLinks.player.slice(1) : st.externalUrl));
  return { wrong, ok: new Set(all.filter((l) => !wrong.has(l))) };
};

// Each path, as what it answers for one file of one title: "plays" or why not
async function outcomes(w, atPlay, meta) {
  const file = CLEAN_FILE[meta.id];
  const it = listed(file, meta);
  const runs = {
    "phone Play (#8)": phonePlay(w, meta, file).play,
    "phone Play, stream no longer listed (#8)": phonePlay(w, meta, file, { shown: true }).play,
    "Continue Watching route (#3)": resume(w, meta, file),
    // (a link with the download's class found online is { link, veraAdult })
    "saved download (#7)": async () => { const r = await savedLink(w, meta, savedOf(meta, file)).call(); return r && typeof r.link === "string" ? r.link : r; },
    "new download (#11)": download(w, meta, { chosen: it }),
    "library file (#2)": library(w, meta, file),
    "Quality pick (#12)": (() => { const q = qualityApi(w, meta, [it]); return () => q.api.veraQualityLink(it.st.deepLinks.player); })(),
    "Quality list (#12)": (() => { const q = qualityApi(w, meta, [it]); return () => q.api.veraStreamChoices(meta.id, ""); })(),
    "Play Next (#6)": playNext(w, meta, it.st.deepLinks.player),
    "Watch Party match (#6)": findStream(w, meta, [it.st], { hints: { filename: file } }).call,
  };
  const orderOf = vm.runInNewContext(`({ ${between(plugin, "    veraStreamOrder: (videoId) => {", "    // Vera: how a stream did on this device")} }).veraStreamOrder`, {
    ...adultCtx(), phoneStreams: { items: [it], options: { torrents: true, limit: 2160 }, state: page(meta) },
    veraPick: { order: (l) => l, dedupeKey: () => null, playable: () => true }, isUsableStream: () => true,
  });
  runs["player retry order (#12)"] = () => orderOf(meta.id);
  runs["desktop row (#13)"] = () => rowCheck(rowState(meta, [it.st]));
  w.set(atPlay);
  const out = {};
  for (const [name, run] of Object.entries(runs)) {
    const r = await run();
    const link = it.st.deepLinks.player;
    out[name] =
      r === "settings" ? "deny" // veraLinkHidden's answers
      : r === "transient" ? "unavailable"
      : r === true ? "blocked"
      : typeof r === "string" ? "plays"
      : r === false ? "plays"
      : Array.isArray(r) ? (r.length ? "plays" : "blocked")
      : r && r.spec ? "plays"
      : r && r.link === link ? "plays"
      : r && r.ok instanceof Set ? (r.ok.has(link.slice(1)) ? "plays" : "blocked")
      : r && r.veraDenied ? r.veraDenied
      : "blocked";
  }
  return out;
}

describe("5-state matrix: an adult title plays only for a viewer with 18+ on now; an ordinary one always", () => {
  for (const [name, atList, atPlay, adultPlays] of STATES) {
    test(name, async (t) => {
      const w = viewerWorld(t);
      w.set(atList);
      const adult = await outcomes(w, atPlay, NIGHT);
      const want = adultPlays ? "plays" : "blocked";
      for (const [path, got] of Object.entries(adult)) {
        // (a refusal answers "deny", never "unavailable": the title is known)
        assert.equal(got === "plays" ? "plays" : "blocked", want, `${path}: ${got}`);
        if (got !== "plays" && got !== "blocked") assert.equal(got, "deny", `${path} is a refusal, not a failed lookup`);
      }
      w.set(atList);
      const clean = await outcomes(w, atPlay, ARRIVAL);
      for (const [path, got] of Object.entries(clean)) assert.equal(got, "plays", `clean title, ${path}`);
    });
  }
});

describe("behaviorHints.adult: an addon-flagged title is adult on every playback path, as in Search and Reco", () => {
  for (const [name, atList, atPlay, adultPlays] of STATES) {
    test(name, async (t) => {
      const w = viewerWorld(t);
      w.set(atList);
      const got = await outcomes(w, atPlay, FLAGGED);
      for (const path of ["phone Play (#8)", "Continue Watching route (#3)", "Watch Party match (#6)"]) assert.ok(path in got, path);
      for (const [path, out] of Object.entries(got)) {
        assert.equal(out === "plays" ? "plays" : "blocked", adultPlays ? "plays" : "blocked", `${path}: ${out}`);
        if (out !== "plays" && out !== "blocked") assert.equal(out, "deny", `${path} is a refusal, not a failed lookup`);
      }
    });
  }
});

// quickPlay.next's spares through the real veraQuickPlayNext: rechecked under the viewer's setting and title now
function quickNext(spares, { meta = null, playerMeta = null, lookup = async () => null } = {}) {
  const played = [];
  const lookups = [];
  const qp = {
    spares: spares.slice(),
    next() { const x = this.spares.shift(); if (!x) return ""; played.push(x.st.behaviorHints.filename); return `label ${x.st.behaviorHints.filename}`; },
  };
  const api = vm.runInNewContext(`({ ${between(plugin, "    veraQuickPlayNext: async (videoId, expectedHash", "    veraStreamChoices: (videoId, playing) => {")} })`, {
    ...adultCtx({ veraAdultTitleLookup: async (type, id) => { lookups.push(id); return lookup(type, id); } }),
    IN_TV: false, window: {}, location: { hash: "#/player/x" },
    phoneStreams: meta ? { state: page(meta) } : null,
    core: () => ({ getState: async (k) => (k === "player" && playerMeta ? { metaItem: { type: "Ready", content: playerMeta } } : null) }),
    quickPlay: qp, veraLast: { again() {} },
  });
  return { next: () => api.veraQuickPlayNext(), played, lookups, qp };
}

describe("#12 quickPlay.next spares: rechecked at retry time, not when they were listed", () => {
  test("18+ turned off mid-playback: no spare of an adult title goes on", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", true]);
    const spares = () => [listed("Night.Shift.2019.720p.mkv", NIGHT), listed("Night.Shift.2019.480p.mkv", NIGHT)];
    const on = quickNext(spares(), { meta: NIGHT });
    assert.equal(await on.next(), "label Night.Shift.2019.720p.mkv");
    const off = quickNext(spares(), { meta: NIGHT });
    w.set(["A", false]);
    assert.equal(await off.next(), "");
    assert.deepEqual(off.played, []);
    assert.equal(off.qp.spares.length, 0, "the spares that may not play now are dropped");
    // (an addon-flagged title the same)
    const flagged = quickNext([listed("Quiet.Evening.2020.720p.mkv", FLAGGED)], { meta: FLAGGED });
    assert.equal(await flagged.next(), "");
  });
  test("a marked spare is skipped for the next clean one on an ordinary title", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", false]);
    const r = quickNext([listed("Arrival.2016.XXX.720p.mkv", ARRIVAL), listed("Arrival.2016.720p.mkv", ARRIVAL)], { meta: ARRIVAL });
    assert.equal(await r.next(), "label Arrival.2016.720p.mkv");
  });
  test("a title not known (no Ready details, lookup failed) with 18+ off: no spare goes on", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", false]);
    const unknown = quickNext([listed(CLEAN_FILE[ARRIVAL.id], ARRIVAL)]);
    assert.equal(await unknown.next(), "");
    assert.deepEqual(unknown.lookups, [ARRIVAL.id], "looked up once before refusing");
    // (a stub answer is no better than none)
    assert.equal(await quickNext([listed(CLEAN_FILE[ARRIVAL.id], ARRIVAL)], { lookup: async (type, id) => ({ id, type, name: "" }) }).next(), "");
    // (another title's details don't count for this one)
    assert.equal(await quickNext([listed(CLEAN_FILE[NIGHT.id], NIGHT)], { meta: ARRIVAL }).next(), "");
    // found: the player's details (TV, no stream list), or the lookup, let a clean one go on
    assert.equal(await quickNext([listed(CLEAN_FILE[ARRIVAL.id], ARRIVAL)], { playerMeta: ARRIVAL }).next(), `label ${CLEAN_FILE[ARRIVAL.id]}`);
    assert.equal(await quickNext([listed(CLEAN_FILE[ARRIVAL.id], ARRIVAL)], { lookup: async () => ARRIVAL }).next(), `label ${CLEAN_FILE[ARRIVAL.id]}`);
    // 18+ on: an unmarked spare of a title not known goes on, as Play's pick does
    w.set(["A", true]);
    assert.equal(await quickNext([listed(CLEAN_FILE[ARRIVAL.id], ARRIVAL)]).next(), `label ${CLEAN_FILE[ARRIVAL.id]}`);
  });
});

describe("#8 phone Play: the denial object, never the app's own copy of the link", () => {
  test("a stream no longer listed: an unreadable shown link or none is a failed check, not a refusal", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", false]);
    assert.deepEqual(plain(await phonePlay(w, ARRIVAL, CLEAN_FILE[ARRIVAL.id], { shown: "#/player/not-base64/x/y/movie/tt2543164/tt2543164" }).play()), unavailable);
    assert.deepEqual(plain(await phonePlay(w, ARRIVAL, CLEAN_FILE[ARRIVAL.id], { shown: "" }).play()), unavailable);
  });
  test("a title page not loaded and a failed lookup: unavailable with 18+ off; a marked spare is never kept", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", false]);
    const h = phonePlay(w, ARRIVAL, CLEAN_FILE[ARRIVAL.id], { noPage: true, lookup: async () => null });
    assert.deepEqual(plain(await h.play()), unavailable);
    const pick = listed("Arrival.2016.1080p.WEB.mkv", ARRIVAL);
    const spare = listed("Arrival.2016.XXX.1080p.mkv", ARRIVAL);
    const ok = phonePlay(w, ARRIVAL, "", { items: [pick, spare] });
    assert.equal(await ok.play(), pick.st.deepLinks.player);
    assert.deepEqual(plain(ok.qp.spares), []);
  });
});

describe("#3 Continue Watching route", () => {
  test("no page and a failed lookup: 'transient' with 18+ off (falls back, the route stays), plays with 18+ on", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", false]);
    assert.equal(await resume(w, ARRIVAL, CLEAN_FILE[ARRIVAL.id], { withPage: false, lookup: async () => null })(), "transient");
    w.set(["A", true]);
    assert.equal(await resume(w, ARRIVAL, CLEAN_FILE[ARRIVAL.id], { withPage: false, lookup: async () => null })(), false);
  });
  test("a marked file on an ordinary title is refused for every viewer", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", true]);
    assert.equal(await resume(w, ARRIVAL, "Arrival.2016.XXX.1080p.mkv")(), "settings");
  });
  test("an engine without the plugin's check never plays the route: the usual pick takes over", async () => {
    const routes = [];
    const failed = [];
    const window = {
      __dxbi: { veraViewer: () => "A", phone: {} },
      __dxbiTv: { playHash: (l) => l, playCalledOff: () => false, playRoute: (...a) => routes.push(a) },
    };
    const action = between(engine, "    async veraResume(", "    // dx.bi's own features");
    const api = vm.runInNewContext(`let veraPlaybackRequest = 0; ({ ${action} })`, { window, location: { hash: "#/board" } });
    window.__dxbiEngine = { veraResumeFailed: (r) => failed.push(r) };
    const r = await api.veraResume({ link: "#/player/x", type: "movie", id: "tt1", viewer: "A", videoId: "tt1" });
    assert.deepEqual(plain(r), { ok: false, routeBad: false, handled: true, transient: true });
    assert.deepEqual(routes, []);
    assert.equal(failed.length, 1);
  });
});

describe("the actual destination and the last opt-in", () => {
  const target = "https://cdn.test/XXX/video.mkv";
  test("a changed URL invalidates a pass on both profiles and an absent checker fails closed", async (t) => {
    const w = viewerWorld(t);
    const dx = vm.runInNewContext(`({ ${linkVerdictSrc()} })`, { ...adultCtx(), phoneStreams: null });
    for (const on of [false, true]) {
      w.set(["A", on]);
      const link = pack(stream(CLEAN_FILE[ARRIVAL.id], { name: "Provider " + on }), ARRIVAL);
      const check = (destinations) => veraAdultStartVerdict(dx, link, { meta: ARRIVAL, destinations });
      assert.equal(await check([]), "allow");
      assert.equal(dx.veraLinkHolds(link), !on);
      assert.equal(await check([target]), "deny");
      assert.equal(await check(["https://cdn.test/video.mkv"]), "allow");
      assert.equal(await veraAdultStartVerdict({ ...dx, veraLinkVerdict: undefined }, link), "unavailable");
      const saved = pack(stream("video.mkv", { behaviorHints: { veraStoredAdult: true } }), ARRIVAL);
      assert.equal(await veraAdultStartVerdict(dx, saved, { meta: ARRIVAL }), on ? "allow" : "deny");
    }
  });
  test("manual and automatic downloads check redirects and late opt-outs", async (t) => {
    const w = viewerWorld(t);
    const chosen = listed(CLEAN_FILE[ARRIVAL.id], ARRIVAL);
    const next = listed("Arrival.2016.720p.mkv", ARRIVAL);
    const redirect = (url) => url === chosen.st.url ? target : url;
    for (const on of [true, false]) {
      w.set(["A", on]);
      assert.equal((await download(w, ARRIVAL, { chosen, redirect })()).error, DENIED);
      const disposition = "attachment; filename=Other.%2558%2558%2558.1080p.mkv";
      assert.equal((await download(w, ARRIVAL, { chosen, disposition })()).error, DENIED);
      const answer = await download(w, ARRIVAL, { streams: [chosen, next], redirect })();
      assert.equal(answer.spec.url, next.st.url);
      assert.equal(answer.spec.veraAdultAllowed, false);
    }
    w.set(["A", true]);
    const adult = listed(CLEAN_FILE[NIGHT.id], NIGHT);
    const allowed = await download(w, NIGHT, { chosen: adult, redirect: () => target })();
    assert.equal(allowed.spec.veraAdultAllowed, true);
    const late = await download(w, NIGHT, { chosen: adult, subtitles: async () => { w.set(["A", false]); return []; } })();
    assert.equal(late.veraDenied, "deny");
  });
});

describe("#7 saved downloads", () => {
  test("a lost adult flag on the open page cannot clear an existing download or a queued episode", async (t) => {
    const w = viewerWorld(t);
    const show = { id: "tt7000002", type: "series", name: "Show" };
    const ep = (number, veraAdult) => savedOf(show, `Show.S01E0${number}.mkv`, { videoId: `${show.id}:1:${number}`, season: 1, number, veraAdult });
    const win = {};
    let turnOff = false;
    const api = vm.runInNewContext(`({ ${between(plugin, "      async veraSavedLink(saved, next) {", "      // Vera: tap-time lookup of this viewer's last played route")} })`, {
      ...adultCtx(), core: () => ({ getState: async () => page(show) }),
      downloads: { encode: async (s) => {
        if (turnOff && s.behaviorHints.veraStoredAdult) w.set(["A", false]);
        return s.behaviorHints.filename;
      } },
      quickPlay: {}, veraLast: {}, window: win,
    });
    for (const viewer of [["A", false], ["K", true]]) {
      w.set(viewer);
      assert.equal((await api.veraSavedLink(ep(2, "adult"), [])).veraDenied, "deny");
      const first = await api.veraSavedLink(ep(1, "clean"), [ep(2, "adult"), ep(3, "clean")]);
      assert.deepEqual(plain(win.__veraSaved[first.link]), {});
    }
    w.set(["A", true]);
    const first = await api.veraSavedLink(ep(1, "clean"), [ep(2, "adult")]);
    assert.equal(win.__veraSaved[first.link].veraAdult, "adult");
    turnOff = true;
    await api.veraSavedLink(ep(1, "clean"), [ep(2, "adult")]);
    assert.deepEqual(plain(win.__veraSaved[first.link]), {});
  });
  test("Play Next's queue stops before the first saved episode that may not play, and keeps what each was saved as", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", false]);
    const show = { id: "tt7000001", type: "series", name: "Show", videos: [] };
    const ep = (n, file, veraAdult) => ({ ...savedOf(show, file), videoId: `tt7000001:1:${n}`, season: 1, number: n, veraAdult });
    const win = {};
    const api = vm.runInNewContext(`({ ${between(plugin, "      async veraSavedLink(saved, next) {", "      // Vera: tap-time lookup of this viewer's last played route")} })`, {
      ...adultCtx({ veraAdultTitleLookup: async () => show }),
      core: () => ({ getState: async (k) => (k === "ctx" ? { profile: { addons: [{ transportUrl: TR, manifest: { resources: ["meta"], types: ["series"] } }] } } : null) }),
      downloads: { encode: async (s) => `enc-${s.behaviorHints.filename}` },
      quickPlay: {}, veraLast: {}, window: win,
    });
    const firstAnswer = await api.veraSavedLink(ep(1, "Show.S01E01.mkv", "clean"), [ep(2, "Show.S01E02.mkv", "clean"), ep(3, "Show.S01E03.XXX.mkv", "adult"), ep(4, "Show.S01E04.mkv", "clean")]);
    assert.equal(firstAnswer.veraAdult, "clean");
    const first = firstAnswer.link;
    assert.equal(typeof first, "string");
    assert.ok(first.includes(encodeURIComponent("enc-Show.S01E01.mkv")));
    const after = plain(win.__veraSaved);
    const second = after[first];
    assert.ok(second.link.includes(encodeURIComponent("enc-Show.S01E02.mkv")));
    assert.equal(second.veraAdult, "clean", "Play Next knows episode 2 was saved clean");
    assert.deepEqual(after[second.link], {}, "the queue ends before the marked episode 3 (and never reaches 4)");
    assert.equal(Object.keys(after).length, 2);
    // (a marked first file: the denial, never a link)
    // (stored adult already: no lookup, so nothing found to report, only the refusal)
    assert.deepEqual(plain(await api.veraSavedLink(ep(3, "Show.S01E03.XXX.mkv", "adult"), [])), deny);
  });
  test("a failed title lookup with 18+ off is 'unavailable', not a refusal; an adult title with 18+ on plays", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", false]);
    assert.deepEqual(plain(await savedLink(w, ARRIVAL, savedOf(ARRIVAL, CLEAN_FILE[ARRIVAL.id]), [], { lookup: async () => null }).call()), unavailable);
    w.set(["A", true]);
    assert.deepEqual(plain(await savedLink(w, NIGHT, savedOf(NIGHT, CLEAN_FILE[NIGHT.id])).call()).veraAdult, "adult");
    assert.equal(typeof (await savedLink(w, NIGHT, savedOf(NIGHT, CLEAN_FILE[NIGHT.id])).call()).link, "string");
  });
  test("online, a download saved before P0 learns its class (AdultSafetySpec foundStored): never from a failed lookup", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", false]);
    // legacy -> clean: the link, with the class to store
    const clean = plain(await savedLink(w, ARRIVAL, savedOf(ARRIVAL, CLEAN_FILE[ARRIVAL.id])).call());
    assert.equal(clean.veraAdult, "clean");
    assert.ok(clean.link.startsWith("#/player/"));
    // legacy -> adult: the refusal, with the class to store (an adult title, or a marked file on a clean one)
    assert.deepEqual(plain(await savedLink(w, NIGHT, savedOf(NIGHT, CLEAN_FILE[NIGHT.id])).call()), { ...deny, veraAdult: "adult" });
    assert.deepEqual(plain(await savedLink(w, ARRIVAL, savedOf(ARRIVAL, "Arrival.2016.XXX.mkv")).call()), { ...deny, veraAdult: "adult" });
    // an addon's own adult flag counts as the title's (MEDIUM 2)
    const flagged = { id: "tt9990002", type: "movie", name: "Quiet Evening", behaviorHints: { adult: true } };
    assert.deepEqual(plain(await savedLink(w, flagged, savedOf(flagged, "Quiet.Evening.2020.mkv")).call()), { ...deny, veraAdult: "adult" });
    // a failed lookup, or a stub with nothing known: unavailable, and no class
    assert.deepEqual(plain(await savedLink(w, ARRIVAL, savedOf(ARRIVAL, CLEAN_FILE[ARRIVAL.id]), [], { lookup: async () => null }).call()), unavailable);
    assert.deepEqual(plain(await savedLink(w, ARRIVAL, savedOf(ARRIVAL, CLEAN_FILE[ARRIVAL.id]), [], { lookup: async (type, id) => ({ id, type, name: "" }) }).call()), unavailable);
    // 18+ on: a legacy download is looked up too, so it's classified while connected; a classified one isn't
    w.set(["A", true]);
    let lookups = 0;
    const counted = async (type, id) => { lookups++; return id === NIGHT.id ? NIGHT : null; };
    const on = plain(await savedLink(w, NIGHT, savedOf(NIGHT, CLEAN_FILE[NIGHT.id]), [], { lookup: counted }).call());
    assert.equal(on.veraAdult, "adult");
    assert.ok(on.link.startsWith("#/player/"));
    assert.equal(lookups, 1);
    const kept = await savedLink(w, NIGHT, savedOf(NIGHT, CLEAN_FILE[NIGHT.id], { veraAdult: "adult" }), [], { lookup: counted }).call();
    assert.equal(typeof kept, "string", "nothing found, nothing to report: the plain link");
    assert.equal(lookups, 1, "a download with a class isn't looked up with 18+ on");
    // 18+ on and the lookup failed: a plain link, no class
    assert.equal(typeof await savedLink(w, NIGHT, savedOf(NIGHT, CLEAN_FILE[NIGHT.id]), [], { lookup: async () => null }).call(), "string");
    // saved as clean before genre links were read: online check with 18+ off finds adult and returns veraAdult: "adult" to reclassify
    w.set(["A", false]);
    const adultByLinks = { id: "tt9990003", type: "movie", name: "Quiet Night", links: [{ name: "Adult", category: "Genres" }] };
    assert.deepEqual(
      plain(await savedLink(w, adultByLinks, savedOf(adultByLinks, "Quiet.Night.2020.mkv", { veraAdult: "clean" })).call()),
      { ...deny, veraAdult: "adult" },
    );
    // failed lookup on a clean download returns unavailable with no veraAdult, leaving the stored class alone
    assert.deepEqual(
      plain(await savedLink(w, adultByLinks, savedOf(adultByLinks, "Quiet.Night.2020.mkv", { veraAdult: "clean" }), [], { lookup: async () => null }).call()),
      unavailable,
    );
  });
  test("no addon gives the title's details: the class still comes back ({ veraAdult }), never a link", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", false]);
    const api = vm.runInNewContext(`({ ${between(plugin, "      async veraSavedLink(saved, next) {", "      // Vera: tap-time lookup of this viewer's last played route")} })`, {
      ...adultCtx({ veraAdultTitleLookup: async (type, id) => (id === ARRIVAL.id ? ARRIVAL : null) }),
      core: () => ({ getState: async (k) => (k === "ctx" ? { profile: { addons: [] } } : null) }),
      downloads: { encode: async () => "enc" },
      quickPlay: {}, veraLast: {}, window: {},
    });
    assert.deepEqual(plain(await api.veraSavedLink(savedOf(ARRIVAL, CLEAN_FILE[ARRIVAL.id]), [])), { veraAdult: "clean" });
    const none = vm.runInNewContext(`({ ${between(plugin, "      async veraSavedLink(saved, next) {", "      // Vera: tap-time lookup of this viewer's last played route")} })`, {
      ...adultCtx({ veraAdultTitleLookup: async () => null }),
      core: () => ({ getState: async (k) => (k === "ctx" ? { profile: { addons: [] } } : null) }),
      downloads: { encode: async () => "enc" },
      quickPlay: {}, veraLast: {}, window: {},
    });
    w.set(["A", true]);
    assert.equal(await none.veraSavedLink(savedOf(ARRIVAL, CLEAN_FILE[ARRIVAL.id]), []), null);
  });
  test("Play Next offline: a saved episode stored clean plays without a lookup; one saved adult or before P0 doesn't", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", false]);
    const show = { id: "tt7000001", type: "series", name: "Show" };
    const link = pack(stream("Show.S01E02.mkv"), show, "tt7000001:1:2");
    const run = (veraAdult) => playNext(w, show, link, { veraSavedTo: { link, ...(veraAdult ? { veraAdult } : {}) }, listedMeta: null })();
    assert.equal(await run("clean"), link);
    assert.equal(await run("adult"), null);
    assert.equal(await run(undefined), null, "saved before P0: nothing known, nothing plays with 18+ off");
  });
});

describe("#11 new downloads", () => {
  test("Best never picks a copy the viewer may not play, and the download keeps its class", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", false]);
    const xxx = listed("Arrival.2016.XXX.2160p.mkv", ARRIVAL, { res: 2160 });
    const ok = listed("Arrival.2016.1080p.WEB.mkv", ARRIVAL);
    const r = await download(w, ARRIVAL, { streams: [xxx, ok] })();
    assert.equal(r.spec.filename, "Arrival.2016.1080p.WEB.mkv");
    assert.equal(r.spec.veraAdult, "clean");
    assert.deepEqual(plain(await download(w, ARRIVAL, { streams: [xxx] })()), { error: DENIED, veraDenied: "deny" });
    w.set(["A", true]);
    assert.equal((await download(w, NIGHT, { streams: [listed(CLEAN_FILE[NIGHT.id], NIGHT)] })()).spec.veraAdult, "adult");
  });
  test("a title that couldn't be looked up: refused as unavailable with 18+ off, saved as legacy with 18+ on", async (t) => {
    const w = viewerWorld(t);
    const stub = { id: "tt5", type: "movie", name: "" };
    const it = listed("Some.Film.2020.1080p.mkv", stub);
    w.set(["A", false]);
    assert.deepEqual(plain(await download(w, stub, { chosen: it })()), { error: UNAVAILABLE, veraDenied: "unavailable" });
    w.set(["A", true]);
    assert.equal((await download(w, stub, { chosen: it })()).spec.veraAdult, "legacy");
  });
});

describe("#2 library files", () => {
  test("the file the addon resolves now is checked too: a marked file on an ordinary title is refused", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", true]);
    assert.deepEqual(plain(await library(w, ARRIVAL, "Arrival.2016.XXX.1080p.mkv")()), deny);
  });
  test("a listing is checked by its whole path, folders included", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", true]);
    const run = async (path) => {
      const ctx = {
        ...adultCtx(),
        metadataSource: {
          refresh: async () => {}, generation: 1,
          addons: [{ transportUrl: "https://lib.test/manifest.json", manifest: { name: "Store", resources: ["meta", "stream", "catalog"], types: ["other"], catalogs: [{ type: "other", id: "store", extra: [{ name: "search" }] }] } }],
          url: (_a, res, type, id) => `https://lib.test/${res}/${type}/${id}.json`,
        },
        fetch: async (u) => ({
          ok: true,
          json: async () => (String(u).includes("/catalog/")
            ? { metas: [{ id: "pack1", type: "other", name: "Arrival" }] }
            : { meta: { id: "pack1", name: "Arrival", videos: [{ id: "pack1:f1", title: path }] } }),
        }),
        AbortSignal, URL, console: { warn() {} },
      };
      const api = vm.runInNewContext(`({ ${between(plugin, "      libraryCache: new Map(),", "      async streams(field = \"meta_details\") {")} })`, ctx);
      return api.libraryStreams(page(ARRIVAL), []);
    };
    assert.equal((await run("Movies/Arrival.2016.1080p.mkv")).length, 1);
    assert.equal((await run("XXX Collection/Arrival.2016.1080p.mkv")).length, 0);
  });
});

describe("#6 Play Next and Watch Party matching", () => {
  test("the exact release named by the party is skipped when marked; the clean copy is matched", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", true]);
    const xxx = listed("Arrival.2016.XXX.1080p.mkv", ARRIVAL).st;
    const ok = listed("Arrival.2016.1080p.WEB.mkv", ARRIVAL).st;
    const r = await findStream(w, ARRIVAL, [xxx, ok], { hints: { filename: "Arrival.2016.XXX.1080p.mkv" } }).call();
    assert.equal(r && r.link, ok.deepLinks.player);
  });
  test("a title page still loading is waited for, never matched as an unknown title", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", false]);
    const ok = listed("Arrival.2016.1080p.WEB.mkv", ARRIVAL).st;
    const h = findStream(w, ARRIVAL, [ok], { metaState: "Loading", hints: { filename: "Arrival.2016.1080p.WEB.mkv" } });
    const r = await h.call();
    assert.equal(r && r.link, ok.deepLinks.player);
    assert.ok(h.reads() > 2, "read again once the page was Ready");
  });
  test("Stremio's own next-episode link is the last fallback, and plays only when allowed", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", false]);
    const show = { id: "tt7000001", type: "series", name: "Show", videos: [] };
    const make = (file) => pack(stream(file), show, "tt7000001:1:2");
    const run = async (link, verdictFn) => {
      const win = { __dxbi: { veraLinkVerdict: verdictFn } };
      const { nextLinkFor } = createRetryCloseController({ api: { ...createPluginAdapter({ win }), viewer: { current: () => "A" } }, isPhone: true, nextLink, isAiredNext, win });
      return nextLinkFor({ selected: { metaRequest: { path: { type: "series", id: show.id } } }, nextVideo: { id: "tt7000001:1:2", released: "2020-01-01T00:00:00Z", deepLinks: { player: link } } });
    };
    let cooling = false;
    const verdict = vm.runInNewContext(`({ ${between(plugin, "    veraLinkVerdict: async (link", "    veraTraitsOfLabel:")} }).veraLinkVerdict`, {
      ...adultCtx(), phoneStreams: { state: { metaItem: { content: { type: "Ready", content: show } } } },
      veraLast: { isFailedRoute: (videoId) => cooling && videoId === "tt7000001:1:2" },
    });
    assert.equal(await run(make("Show.S01E02.mkv"), verdict), make("Show.S01E02.mkv"));
    assert.equal(await run(make("Show.S01E02.XXX.mkv"), verdict), null);
    cooling = true;
    assert.equal(await run(make("Show.S01E02.mkv"), verdict), null, "the core fallback also skips a cooling route");
    assert.equal(await run(make("Show.S01E02.mkv"), undefined), null, "an older plugin without the check: never played");
  });
});

describe("#12 Quality list, retries and same-quality stand-ins", () => {
  test("a marked tier never appears; a copy that doesn't name the title is no retry when one that does is listed", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", true]);
    const named = listed("Arrival.2016.1080p.WEB.mkv", ARRIVAL);
    const other = listed("Some.Other.Film.1080p.mkv", ARRIVAL, { offTitle: true });
    const marked = listed("Arrival.2016.XXX.2160p.mkv", ARRIVAL, { res: 2160 });
    const q = qualityApi(w, ARRIVAL, [named, other, marked]);
    assert.deepEqual(plain(q.api.veraStreamChoices(ARRIVAL.id, "")).map((c) => c.res), [1080]);
    assert.equal(await q.api.veraQualityLink(other.st.deepLinks.player, { exact: true }), null);
    assert.equal(await q.api.veraQualityLink(marked.st.deepLinks.player), null);
    await q.api.veraQualityLink(named.st.deepLinks.player);
    assert.equal(q.probes.at(-1).length, 1, "no off-title stand-in");
    assert.equal(q.probes.at(-1)[0], named);
    const order = vm.runInNewContext(`({ ${between(plugin, "    veraStreamOrder: (videoId) => {", "    // Vera: how a stream did on this device")} }).veraStreamOrder`, {
      ...adultCtx(), phoneStreams: { items: [other, named, marked], options: { torrents: true, limit: 2160 }, state: page(ARRIVAL) },
      veraPick: { order: (l) => l, dedupeKey: () => null, playable: () => true }, isUsableStream: () => true,
    });
    assert.deepEqual(plain(order(ARRIVAL.id)), [named.st.deepLinks.player]);
  });
  test("a sole off-title copy stays out of automatic retries", (t) => {
    const w = viewerWorld(t);
    w.set(["A", false]);
    const a = listed("Film.A.1080p.mkv", ARRIVAL, { offTitle: true });
    const order = vm.runInNewContext(`({ ${between(plugin, "    veraStreamOrder: (videoId) => {", "    // Vera: how a stream did on this device")} }).veraStreamOrder`, {
      ...adultCtx(), phoneStreams: { items: [a], options: { torrents: true, limit: 2160 }, state: page(ARRIVAL) },
      veraPick: { order: (l) => l, dedupeKey: () => null, playable: () => true }, isUsableStream: () => true,
    });
    assert.deepEqual(plain(order(ARRIVAL.id)), []);
  });
});

describe("#13 and #14 desktop rows", () => {
  test("external rows are checked by their own link; a page still loading leaves every row unchecked", (t) => {
    const w = viewerWorld(t);
    w.set(["A", true]);
    const ext = (file) => ({ name: "Ext", description: file, externalUrl: `https://ext.test/${file}`, behaviorHints: { filename: file } });
    const ok = ext("Arrival.2016.1080p.mkv");
    const bad = ext("Arrival.2016.XXX.1080p.mkv");
    const r = rowCheck(rowState(ARRIVAL, [ok, bad]));
    assert.equal(r.ok.has(ok.externalUrl), true);
    assert.equal(r.ok.has(bad.externalUrl), false);
    assert.equal(r.wrong.has(bad.externalUrl) || !r.ok.has(bad.externalUrl), true);
    const loading = rowCheck(rowState(ARRIVAL, [ok], "Loading"));
    w.set(["A", false]);
    assert.equal(rowCheck(rowState(ARRIVAL, [ok], "Loading")).ok.size, 0, "unknown title, 18+ off: nothing allowed yet");
    void loading;
  });
  test("the title page's Play only takes a row the check allowed", () => {
    const fn = vm.runInNewContext(`${between(desktopTitle, "        function available(row) {", "\n        // Choosing an episode")}\navailable`, { id: "tt1", sourceId: "tt1" });
    const row = (attrs) => ({ isConnected: true, getClientRects: () => [1], hasAttribute: (k) => k in attrs, getAttribute: (k) => attrs[k] ?? null, querySelector: () => null });
    assert.equal(fn(row({ href: "https://ext.test/a.mkv" })), false, "unchecked external row");
    assert.equal(fn(row({ href: "https://ext.test/a.mkv", "data-vera-checked": "" })), true);
  });
});

// ---- TV parity: the TV's own stream window pick and its (and the computer's) Quick Play ----

const tvWindows = read("../../tv2/title/windows.js");
function tvPick(meta, file, { withPage = true } = {}) {
  const gate = between(tvWindows, "          // (P0-A: a picked row is checked", "          if (typeof veraTvList");
  const toasts = [];
  const fn = vm.runInNewContext(`(function (item, state) {\n${gate}\n return "plays"; })`, { ...adultCtx(), T: { toast: (m) => toasts.push(m) } });
  const state = withPage ? page(meta) : { selected: page(meta).selected };
  return () => { const r = fn(listed(file, meta), state); return r === "plays" ? "plays" : toasts[0] === DENIED ? "deny" : toasts[0] === UNAVAILABLE ? "unavailable" : `toast ${toasts[0]}`; };
}
function quickPlayGate(meta, file, { withPage = true, lookup = null, spares = [] } = {}) {
  const gate = between(plugin, "      // (P0-A: Play's pick is checked against its title", "      if ((typeof __VERA_TARGET__ === \"undefined\" || __VERA_TARGET__ === \"tv\") && IN_TV && typeof VERA_TV2 !== \"undefined\" && VERA_TV2 && VERA_TV2.on()) {\n        VERA_TV2.showFinding?.({ status: \"Starting playback…\" });");
  const toasts = [];
  const self = { covered: true, veraCover(on) { self.covered = on; } };
  const run = vm.runInNewContext(`(async function (lastState, picked, video, pickItems) {\n${gate}\n return { played: picked.item, pickItems }; })`, {
    ...adultCtx({ veraAdultTitleLookup: lookup || (async () => null) }),
    live: () => true, IN_TV: true, __VERA_TARGET__: "tv",
    VERA_TV2: { on: () => true, hideFinding() {}, toast: (m) => toasts.push(m) },
    window: {},
  });
  const item = listed(file, meta);
  const state = withPage ? page(meta) : { selected: page(meta).selected };
  return async () => {
    const r = await run.call(self, state, { item }, { type: meta.type, id: meta.id, videoId: meta.id }, [item, ...spares]);
    if (r) return { out: "plays", spares: r.pickItems.filter((x) => x !== item) };
    return { out: toasts[0] === DENIED ? "deny" : toasts[0] === UNAVAILABLE ? "unavailable" : `toast ${toasts[0]}`, covered: self.covered };
  };
}

describe("TV parity: stream window pick and Quick Play", () => {
  for (const [name, , atPlay, adultPlays] of STATES) {
    test(`${name}: the adult title ${adultPlays ? "plays" : "is refused"}, the clean one plays, on both TV paths`, async (t) => {
      const w = viewerWorld(t);
      w.set(atPlay);
      assert.equal(tvPick(NIGHT, CLEAN_FILE[NIGHT.id])(), adultPlays ? "plays" : "deny");
      assert.equal(tvPick(ARRIVAL, CLEAN_FILE[ARRIVAL.id])(), "plays");
      const night = await quickPlayGate(NIGHT, CLEAN_FILE[NIGHT.id])();
      assert.equal(night.out, adultPlays ? "plays" : "deny");
      if (!adultPlays) assert.equal(night.covered, false);
      assert.equal((await quickPlayGate(ARRIVAL, CLEAN_FILE[ARRIVAL.id])()).out, "plays");
    });
  }
  test("no title details and a failed lookup: refused as unavailable with 18+ off, never played", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", false]);
    assert.equal(tvPick(ARRIVAL, CLEAN_FILE[ARRIVAL.id], { withPage: false })(), "unavailable");
    assert.equal((await quickPlayGate(ARRIVAL, CLEAN_FILE[ARRIVAL.id], { withPage: false })()).out, "unavailable");
    // (a lookup that finds the title lets the clean one play)
    assert.equal((await quickPlayGate(ARRIVAL, CLEAN_FILE[ARRIVAL.id], { withPage: false, lookup: async () => ARRIVAL })()).out, "plays");
  });
  test("Quick Play keeps no marked spare to stand in after a clean pick", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", false]);
    const marked = listed("Arrival.2016.XXX.1080p.mkv", ARRIVAL);
    const clean = listed("Arrival.2016.720p.WEB.mkv", ARRIVAL);
    const r = await quickPlayGate(ARRIVAL, CLEAN_FILE[ARRIVAL.id], { spares: [marked, clean] })();
    assert.equal(r.out, "plays");
    assert.deepEqual(r.spares.map((x) => x.st.behaviorHints.filename), ["Arrival.2016.720p.WEB.mkv"]);
  });
});

// P0-A HIGH 1: a new iPhone download keeps the play payload as it is: the payload carries what the download keeps
// about itself (AdultSafetySpec storedAtSave), from the plugin's own check through the real adapter
describe("the play payload carries a download's class (iPhone downloads save it)", () => {
  const storedOf = vm.runInNewContext(`({ ${between(plugin, "    veraAdultStoredOf: (stream, meta", "    // Vera: the stream Quality picked")} }).veraAdultStoredOf`, adultCtx());
  const payloadOf = async (st, state, { win = { __dxbi: { veraAdultStoredOf: storedOf } } } = {}) => {
    const adapter = createPluginAdapter({ win });
    const api = {
      ...adapter,
      viewer: { ...adapter.viewer, phoneAccent: () => "" },
      diagnostics: { settings: () => ({ veraOriginalAudio: false }), logAccount: () => "", logAttemptId: () => "", logAdd() {} },
      streams: { ...adapter.streams, resolvedUrl: () => "", streamMime: () => "", choices: () => [], order: () => [], traits: () => ({}), rates: () => ({}) },
      party: { info: () => null },
      nextUp: { savedNext: () => null, delay: () => 0 },
    };
    const helper = createPayloadHelper({ api, isPhone: true, nav: { onLine: true } });
    const meta = state.metaItem && state.metaItem.content && state.metaItem.type === "Ready" ? state.metaItem.content : {};
    const { playback, nextHandoff } = await helper.buildPlaybackPayload({
      hash: "#/player/x", pending: {}, state, stream: st, url: st.url, torrent: null, meta, videoId: meta.id || "tt0",
      episode: "", startZero: false, veraStart: -1, resumeMs: 0, headers: {}, profile: {}, subtitles: [], skips: [],
      metaPath: state.selected && state.selected.metaRequest && state.selected.metaRequest.path, skipType: meta.type || "movie",
    });
    assert.equal(nextHandoff.veraAdult, playback.veraAdult);
    return playback.veraAdult;
  };
  const player = (meta, path = meta) => ({ metaItem: { type: "Ready", content: meta }, selected: { metaRequest: { path: { type: path.type, id: path.id } } } });

  test("a clean title and file are kept clean; an adult title, a flagged one or a marked file adult", async () => {
    assert.equal(await payloadOf(stream(CLEAN_FILE[ARRIVAL.id]), player(ARRIVAL)), "clean");
    assert.equal(await payloadOf(stream(CLEAN_FILE[NIGHT.id]), player(NIGHT)), "adult");
    assert.equal(await payloadOf(stream(CLEAN_FILE[FLAGGED.id]), player(FLAGGED)), "adult");
    assert.equal(await payloadOf(stream("Arrival.2016.XXX.1080p.mkv"), player(ARRIVAL)), "adult");
  });

  test("details not ready, another title's, or a plugin without the check: legacy (checked when connected)", async () => {
    assert.equal(await payloadOf(stream(CLEAN_FILE[ARRIVAL.id]), { metaItem: { type: "Loading" }, selected: { metaRequest: { path: { type: "movie", id: ARRIVAL.id } } } }), "legacy");
    assert.equal(await payloadOf(stream(CLEAN_FILE[ARRIVAL.id]), player(ARRIVAL, NIGHT)), "legacy");
    assert.equal(await payloadOf(stream(CLEAN_FILE[ARRIVAL.id]), player({ id: ARRIVAL.id, type: "movie", name: "" })), "legacy");
    assert.equal(await payloadOf(stream(CLEAN_FILE[ARRIVAL.id]), player(ARRIVAL), { win: { __dxbi: {} } }), "legacy");
    assert.equal(await payloadOf(stream(CLEAN_FILE[ARRIVAL.id]), player(ARRIVAL), { win: { __dxbi: { veraAdultStoredOf: () => { throw new Error("x"); } } } }), "legacy");
    assert.equal(await payloadOf(stream(CLEAN_FILE[ARRIVAL.id]), player(ARRIVAL), { win: { __dxbi: { veraAdultStoredOf: () => "maybe" } } }), "legacy");
  });

  test("empty-genres unnamed stub fails closed as unknown (never clean)", async () => {
    const { veraAdultTitleClass, veraAdultVerdict } = await import("../../core/adult-safety.js");
    for (const stub of [
      { id: "tt1", type: "movie", name: "", genres: [] },
      { id: "tt2", type: "movie", name: "   ", genres: ["", "   "] },
      { name: "", genres: [] },
    ]) {
      assert.equal(veraAdultTitleClass(stub), "unknown");
      assert.equal(veraAdultVerdict({ allowAdult: false, title: veraAdultTitleClass(stub), marked: false }), "unavailable");
    }
    assert.equal(veraAdultTitleClass({ name: "", genres: ["Drama"] }), "clean");
    assert.equal(veraAdultTitleClass({ name: "", genres: ["Adult"] }), "adult");
  });
});

// AdultSafetySpec Sections 11 and 12: the setting that counts is the one at the end of a check, and the yes to a link
// only lets it start while it still holds.
describe("18+ switched off while a check is running", () => {
  const off = (w) => w.set(["A", false]);

  test("a player link: the setting is read after its title was looked up", async (t) => {
    const w = viewerWorld(t);
    const link = pack(stream(CLEAN_FILE[NIGHT.id]), NIGHT);
    w.set(["A", true]);
    assert.equal((await normalize.veraPlayerLinkVerdict(link, { meta: NIGHT })).verdict, "allow");
    // (while the link is read)
    const reading = normalize.veraPlayerLinkVerdict(link, { meta: NIGHT });
    off(w);
    assert.equal((await reading).verdict, "deny");
    // (while the title is looked up: a marked file is looked up with 18+ on too)
    const marked = pack(stream("Night.Shift.XXX.2019.1080p.mkv"), NIGHT);
    w.set(["A", true]);
    assert.equal((await normalize.veraPlayerLinkVerdict(marked, { lookup: async () => NIGHT })).verdict, "allow");
    assert.equal((await normalize.veraPlayerLinkVerdict(marked, { lookup: async () => { off(w); return NIGHT; } })).verdict, "deny");
    w.set(["A", true]);
    assert.equal((await normalize.veraPlayerLinkVerdict(marked, { lookup: async () => { off(w); return null; } })).verdict, "deny");
  });

  test("a caller's own allowAdult: false is as with 18+ off, true opens nothing the viewer has off", async (t) => {
    const w = viewerWorld(t);
    const link = pack(stream(CLEAN_FILE[NIGHT.id]), NIGHT);
    const ask = async (allowAdult) => (await normalize.veraPlayerLinkVerdict(link, { meta: NIGHT, allowAdult })).verdict;
    w.set(["A", true]);
    assert.deepEqual([await ask(undefined), await ask(true), await ask(false)], ["allow", "allow", "deny"]);
    w.set(["A", false]);
    assert.deepEqual([await ask(undefined), await ask(true), await ask(false)], ["deny", "deny", "deny"]);
    w.set(["K", true]);
    assert.equal(await ask(true), "deny", "nor for a kids profile");
  });

  test("Play's own pick: its links are being checked", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", true]);
    const stays = phonePlay(w, NIGHT, CLEAN_FILE[NIGHT.id], { probe: async (list) => list[0] });
    assert.equal(await stays.play(), stays.it.st.deepLinks.player);
    const h = phonePlay(w, NIGHT, CLEAN_FILE[NIGHT.id], { probe: async (list) => { off(w); return list[0]; } });
    assert.deepEqual(plain(await h.play()), deny);
    assert.equal(h.qp.played, null);
  });

  test("a stream for another quality, and a download's own link", async (t) => {
    const w = viewerWorld(t);
    w.set(["A", true]);
    const items = [listed(CLEAN_FILE[NIGHT.id], NIGHT)];
    const link = items[0].st.deepLinks.player;
    assert.equal(await qualityApi(w, NIGHT, items).api.veraQualityLink(link), link);
    assert.equal(await qualityApi(w, NIGHT, items, { probe: () => off(w) }).api.veraQualityLink(link), null);

    w.set(["A", true]);
    const saved = savedOf(NIGHT, CLEAN_FILE[NIGHT.id], { veraAdult: "adult" });
    let asked = 0;
    const call = savedLink(w, NIGHT, saved, [], { lookup: async () => NIGHT, onEncode: () => { asked++; off(w); } }).call;
    assert.equal((await call()).veraDenied, "deny"); // The saved class is enough, even without a lookup.
    assert.equal(asked, 1);
  });

  test("Resume: the route is held back, not failed", async (t) => {
    const w = viewerWorld(t);
    // (a later season's file numbered through the whole show: the title is looked up a second time for that)
    const SHOW = { id: "tt9990005", type: "series", name: "Night Shift", genres: ["Adult"], videos: [{ id: "tt9990005:2:1", season: 2, episode: 1 }] };
    const st = stream("Night.Shift.S03E09.1080p.WEB.mkv");
    w.set(["A", true]);
    let lookups = 0;
    const fn = resume(w, SHOW, "", { withPage: false, st, videoId: "tt9990005:2:1", lookup: async () => { lookups++; off(w); return SHOW; }, matches: (s, id, m) => !!m });
    assert.equal(await fn(), "transient");
    assert.equal(lookups, 1);
  });

  test("a yes given with 18+ off holds whatever the setting is then, one given with it on never does; no other link", (t) => {
    const w = viewerWorld(t);
    const { veraAdultPass, veraAdultPassHolds } = adultCtx();
    const link = `#/player/holds${Math.random()}`;
    assert.equal(veraAdultPassHolds(link), false);
    for (const [given, now, holds] of [[true, true, false], [true, false, false], [false, false, true], [false, true, true]]) {
      w.set(["A", given]);
      veraAdultPass(link, "allow");
      w.set(["A", now]);
      assert.equal(veraAdultPassHolds(link.slice(1)), holds, JSON.stringify({ given, now }));
    }
    assert.equal(veraAdultPassHolds(`${link}x`), false);
  });

  test("as a video starts, details that mark it adult come before a pass and before a missing check", async () => {
    const adult = { name: "Night Shift", links: [{ category: "Genres", name: "Adult" }] };
    const clean = { name: "Night Shift", links: [{ category: "Genres", name: "Drama" }] };
    const start = (dx, meta) => veraAdultStartVerdict(dx, "#/player/a", { meta });
    const passed = { veraAdultOn: () => false, veraLinkHolds: () => true, veraLinkVerdict: async () => assert.fail("a pass needs no check") };
    assert.equal(await start(passed, adult), "deny");
    assert.equal(await start(passed, clean), "allow");
    assert.equal(await start({ veraAdultOn: () => false }, adult), "deny");
    assert.equal(await start({ ...passed, veraAdultOn: () => true }, adult), "allow");
  });
});
