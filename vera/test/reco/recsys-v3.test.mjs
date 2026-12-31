import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repoRoot, runWithApiKeys } from "../repo.mjs";

const DAY = 86400000;
const source = readFileSync(join(repoRoot, "dxbi.plugin.js"), "utf8");

function makePlugin({ aiKey = "", history = [], signals = null, viewer = { id: "v1", stremioId: "p1", kids: false }, clock = null } = {}) {
  const storage = new Map();
  const storeData = {};
  if (signals) storage.set("vera.forYouSignals", JSON.stringify({ v: 1, byViewer: { [`${viewer.id}:${viewer.stremioId}`]: signals } }));
  const FakeDate = clock ? class extends Date {
    constructor(...a) { if (a.length) super(...a); else super(clock.t); }
    static now() { return clock.t; }
  } : Date;
  const ctx = {
    URL, Date: FakeDate, Math, JSON, Promise, Number, Set, Map, Array, Object, String, RegExp, Symbol, AbortSignal, setTimeout, clearTimeout,
    log() {},
    settings: { tmdbKey: "tmdb-k", veraOpenRouterKey: aiKey, veraAiBillboard: true, watchStats: false },
    stats: { device: () => "devA" },
    restrict: { kidsAge: () => (viewer.kids ? 10 : 0) },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) },
    store: { data: storeData, get: (k, d) => (Object.prototype.hasOwnProperty.call(storeData, k) ? storeData[k] : d), set: (k, v) => { storeData[k] = v; } },
    viewers: { key: (k) => `${viewer.id}:${k}`, current: () => viewer },
    forYou: { history: () => history },
    fetch: async () => { throw new Error("unexpected fetch"); },
  };
  const a = source.indexOf("  const veraWatch = {");
  const b = source.indexOf("\n  const api = {", a);
  assert.ok(a >= 0 && b > a);
  const res = runWithApiKeys(
    source.slice(a, b) + "\n({ veraWatch, veraSearch, veraAi, reco: { taste: veraTaste, signals: veraSignals, recs: veraRecs, tags: veraTags, billboard: veraBillboardPool, moreLike: veraMoreLike, moods: veraMood } })",
    ctx,
  );
  res.reco.tags.warm = () => {};
  return { ...res, storage, storeData, ctx };
}

test("RecSys v3: multi-interest clustering separates dual-taste viewer (Korean Thriller + Cozy Anime) without centroid smearing", () => {
  const { reco } = makePlugin();
  const items = [
    // Cluster A: Korean Crime Thrillers
    ...Array.from({ length: 6 }, (_, i) => ({ weight: 1.0, name: `K-Thriller ${i}`, saved: false, genres: [80, 53], lang: "ko", year: 2021 + (i % 3), tags: ["revenge", "detective"], net: "tvN" })),
    // Cluster B: Cozy Japanese Anime
    ...Array.from({ length: 6 }, (_, i) => ({ weight: 1.0, name: `Cozy Anime ${i}`, saved: false, genres: [16, 10751], lang: "ja", year: 2018 + (i % 4), tags: ["slice of life", "cozy"], net: "Studio Ghibli" })),
    // 1 noisy one-off Horror film (must NOT become a major cluster)
    { weight: 0.4, name: "Random Horror", saved: false, genres: [27], lang: "en", year: 2015, tags: ["slasher"], net: "" },
  ];
  const clusters = reco.taste.tasteBuildClusters(items, "movie", { maxClusters: 4 });
  assert.equal(clusters.length, 2, "forms exactly 2 coherent clusters (one-off noise folded)");
  const langs = new Set(clusters.map((c) => c.topLang));
  assert.ok(langs.has("ko") && langs.has("ja"), "clusters cleanly separate Korean and Japanese interests");

  const koFit = reco.taste.tasteMultiInterestFit([101, "New K-Thriller", "", [80, 53], "2024-01-01", 0, 8.1, 400, 30, "ko"], { clusters, type: "movie" });
  const jaFit = reco.taste.tasteMultiInterestFit([102, "New Ghibli Film", "", [16, 10751], "2024-01-01", 0, 8.2, 400, 30, "ja"], { clusters, type: "movie" });
  const offFit = reco.taste.tasteMultiInterestFit([103, "Generic Western", "", [37], "2024-01-01", 0, 8.0, 400, 30, "en"], { clusters, type: "movie" });
  assert.ok(koFit.score > offFit.score * 3, "Korean thriller scores strongly on Cluster A");
  assert.ok(jaFit.score > offFit.score * 3, "Cozy anime scores strongly on Cluster B");
  assert.notEqual(koFit.clusterId, jaFit.clusterId, "each matches its own distinct cluster");
});

test("RecSys v3: negative taste contrast softens disliked genres without nuking strongly loved genres", () => {
  const { reco } = makePlugin();
  const posGenres = new Map([[878, 0.70], [18, 0.30]]);
  const negGenres = new Map([[27, 0.80], [878, 0.15]]); // heavily dislikes Horror, 1 stray Sci-Fi drop
  const horrorMult = reco.taste.tasteNegativeContrast(posGenres.get(27) || 0, negGenres.get(27));
  const scifiMult = reco.taste.tasteNegativeContrast(posGenres.get(878), negGenres.get(878));
  assert.ok(horrorMult >= 0.60 && horrorMult <= 0.72, `disliked Horror softened cleanly (${horrorMult})`);
  assert.ok(scifiMult >= 0.90 && scifiMult <= 1.0, `loved Sci-Fi resists 1 stray drop (${scifiMult})`);
});

test("RecSys v3: time-decayed impression fatigue, explicit like/dislike, trailer & earlyBounce sync cleanly via backward-compatible tuples", () => {
  const clock = { t: Date.UTC(2026, 11, 1, 12, 0, 0) };
  const { reco, storeData } = makePlugin({ clock });

  // 5 passive impressions today -> -0.24; after 14 days -> -0.12; after 42 days -> -0.06
  const todayAdj = reco.taste.tasteSignalAdjAt({ seen: 5, opens: 0, dwellMs: 0, seenAt: clock.t }, clock.t);
  const day14Adj = reco.taste.tasteSignalAdjAt({ seen: 5, opens: 0, dwellMs: 0, seenAt: clock.t - 14 * DAY }, clock.t);
  const day42Adj = reco.taste.tasteSignalAdjAt({ seen: 5, opens: 0, dwellMs: 0, seenAt: clock.t - 42 * DAY }, clock.t);
  assert.equal(todayAdj, -0.24);
  assert.equal(day14Adj, -0.12);
  assert.equal(day42Adj, -0.06);

  // Explicit like, dislike, trailer, earlyBounce + cross-device merge
  reco.signals.noteForYouSignal("v1", { kind: "like", type: "movie", id: "tt1001", name: "Loved Film" });
  reco.signals.noteForYouSignal("v1", { kind: "dislike", type: "movie", id: "tt1002", name: "Disliked Film" });
  reco.signals.noteForYouSignal("v1", { kind: "earlyBounce", type: "movie", id: "tt1003", name: "Bounced Film" });
  reco.signals.noteForYouSignal("v1", { kind: "trailer", type: "movie", id: "tt1004", name: "Trailer Film" });
  reco.signals.shareForYouSignals("v1", "v1:p1");

  const shared = storeData["forYouSignals:v1_devA"];
  assert.ok(shared && shared.items && shared.items.tt1001, "shared tuple written");
  // Legacy clients read a[0..6] unchanged
  assert.equal(shared.items.tt1001[0], "m");
  assert.equal(shared.items.tt1001[6], "Loved Film");
  assert.ok(shared.items.tt1001[9] > 0, "a[9] holds likedAt");
  assert.ok(shared.items.tt1002[10] > 0, "a[10] holds dislikedAt");
  assert.ok(shared.items.tt1003[11] > 0, "a[11] holds bouncedAt");

  const liked = reco.signals.activeLikedIds("v1", "p1");
  const excluded = reco.signals.activeDismissedIds("v1", "p1");
  assert.ok(liked.has("tt1001"), "liked title active");
  assert.ok(excluded.has("tt1002"), "explicitly disliked title excluded");
  assert.ok(!excluded.has("tt1001"));

  // Newer like overrides prior dislike
  clock.t += 5000;
  reco.signals.noteForYouSignal("v1", { kind: "like", type: "movie", id: "tt1002", name: "Disliked Film" });
  assert.ok(reco.signals.activeLikedIds("v1", "p1").has("tt1002"));
  assert.ok(!reco.signals.activeDismissedIds("v1", "p1").has("tt1002"));
  reco.signals.clearSignalShares();
});

test("A saved like, dislike or clear is told once, with what the title has now", () => {
  const clock = { t: Date.UTC(2026, 11, 20, 12) };
  const { reco, storage } = makePlugin({ clock }), told = [];
  reco.signals.setRatingListener((change) => { told.push(JSON.parse(JSON.stringify(change))); });
  const note = (kind, more = {}) => { clock.t += 1000; return reco.signals.noteForYouSignal("v1", { kind, id: "tt711", type: "series", name: "Quiet Harbour", ...more }); };
  const title = { id: "tt711", type: "series", name: "Quiet Harbour" };
  for (const kind of ["rating", "ratingIgnored", "dwell", "trailer"]) note(kind, { ms: 9000 });
  assert.deepEqual(told, [], "nothing else is a rating");
  note("like");
  note("clearLike", { name: "", type: "" });
  note("dislike");
  note("clearLike"); // (it has none: the dislike stays)
  assert.deepEqual(told.map(({ viewer, kind, rating, title: about }) => [viewer, kind, rating, about]), [
    ["v1", "like", "like", title], ["v1", "clearLike", "", title], ["v1", "dislike", "dislike", title], ["v1", "clearLike", "dislike", title],
  ]);
  assert.ok(told.every((one) => one.stamp <= clock.t && one.stamp > clock.t - 5000));
  const kept = JSON.parse(storage.get("vera.forYouSignals")).byViewer["v1:p1"].tt711;
  assert.equal(told[2].stamp, kept.dislikedAt);
  // One that throws doesn't take the rating with it
  reco.signals.setRatingListener(() => { throw new Error("no diary"); });
  assert.deepEqual([note("like").ok, note("rating").rating], [true, "like"]);
  reco.signals.setRatingListener(null);
  assert.equal(note("dislike").ok, true);
  reco.signals.clearSignalShares();
});

test("Post-watch rating reads use the active profile and ignored visits never feed For you", () => {
  const viewer = { id: "v1", stremioId: "p1", kids: false };
  const { veraSearch, reco, storeData, storage } = makePlugin({ viewer });
  const note = (kind, id = "tt711", who = viewer.id) => veraSearch.noteForYouSignal(who, { kind, id, type: "series" });
  assert.deepEqual({ ...note("rating") }, { ok: true, changed: false, rating: "", ignored: 0 });
  assert.equal(storage.has("vera.forYouSignals"), false);
  for (const expected of [1, 2, 3, 3]) assert.equal(note("ratingIgnored").ignored, expected);
  assert.equal(note("ratingIgnored").changed, false);
  assert.equal(note("rating").ignored, 3);
  assert.equal(note("rating", "tt712").ignored, 0);
  assert.deepEqual(Object.keys(reco.signals.forYouSignalsFor("v1")), []);
  reco.signals.shareForYouSignals("v1", "v1:p1");
  assert.equal(storeData["forYouSignals:v1_devA"], undefined);
  assert.equal(note("like").rating, "like", "manual rating still works after the cap");
  viewer.stremioId = "p2";
  assert.equal(note("rating").ignored, 0);
  assert.equal(note("rating").rating, "");
  assert.equal(note("dislike").rating, "dislike");
  assert.equal(note("ratingIgnored").ignored, 0, "stale close after a vote doesn't count");
  viewer.stremioId = "p1";
  assert.equal(note("rating").rating, "like");
  for (const kind of ["rating", "ratingIgnored", "like", "dislike", "clearLike", "clearDislike"]) {
    assert.equal(note(kind, "tt711", "other").ok, false);
    assert.equal(note(kind, "tmdb:5").ok, false);
    viewer.kids = true;
    assert.equal(note(kind).ok, false);
    viewer.kids = false;
  }
  reco.signals.clearSignalShares();
});

test("Post-watch Undo beats an ahead clock, survives sync and accepts a new choice in the same tick", () => {
  const clock = { t: Date.UTC(2026, 11, 12) };
  const { veraSearch, reco, storeData } = makePlugin({ clock });
  const note = (kind) => veraSearch.noteForYouSignal("v1", { kind, id: "tt713", type: "movie", name: "Movie" });
  const ahead = clock.t + 120000;
  const remote = { sid: "p1", items: { tt713: ["m", 0, 0, 0, 0, 0, "Movie", 0, 0, ahead] } };
  storeData["forYouSignals:v1_devB"] = { v: remote };
  assert.equal(note("rating").rating, "like");
  assert.equal(note("clearLike").rating, "");
  reco.signals.shareForYouSignals("v1", "v1:p1");
  const undo = storeData["forYouSignals:v1_devA"];
  assert.equal(undo.items.tt713[14], ahead);
  assert.equal(undo.items._t[2], ahead);
  const other = makePlugin({ clock });
  other.storeData["forYouSignals:v1_devB"] = { v: remote };
  other.storeData["forYouSignals:v1_devC"] = { v: undo };
  assert.equal(other.veraSearch.noteForYouSignal("v1", { kind: "rating", id: "tt713" }).rating, "");
  assert.equal(other.reco.signals.activeLikedIds("v1").has("tt713"), false);
  for (const [kind, expected] of [
    ["like", "like"], ["dislike", "dislike"], ["clearDislike", ""],
    ["dislike", "dislike"], ["like", "like"], ["clearLike", ""],
  ]) {
    assert.equal(note(kind).rating, expected);
    assert.equal(note("rating").rating, expected);
    assert.equal(reco.signals.activeLikedIds("v1").has("tt713"), expected === "like");
    assert.equal(reco.signals.activeDismissedIds("v1").has("tt713"), expected === "dislike");
  }
  reco.signals.clearSignalShares();
});

test("Post-watch storage failures don't acknowledge a vote or overwrite unreadable data", () => {
  const { ctx, storage, veraSearch } = makePlugin();
  const note = (kind) => veraSearch.noteForYouSignal("v1", { kind, id: "tt111", type: "movie" });
  storage.set("vera.forYouSignals", "{");
  assert.equal(note("rating").ok, false);
  assert.equal(note("like").ok, false);
  assert.equal(storage.get("vera.forYouSignals"), "{");
  storage.clear();
  ctx.localStorage.setItem = () => { throw new Error("quota"); };
  assert.equal(note("like").ok, false);
  assert.equal(note("ratingIgnored").ok, false);
  assert.equal(note("rating").rating, "");
  assert.equal(note("rating").ignored, 0);
});

test("Post-watch Undo removes the AI Billboard like boost", () => {
  const { veraAi } = makePlugin();
  const films = ["tt81", "tt82"].map((id) => ({ type: "movie", id, key: id, name: id }));
  const scores = new Map(films.map(({ id }) => [id, { score: 2, conf: 1 }]));
  const first = (rec) => veraAi.blendBillboard(films, scores, { signals: { tt82: rec } }).list[0].id;
  assert.equal(first({ likedAt: 1 }), "tt82");
  assert.equal(first({ likedAt: 1, clearedLikeAt: 1 }), "tt81");
});

test("RecSys v3: zero-key Billboard curation personalizes, excludes watched/hidden/disliked, and caches under :det", async () => {
  const now = Date.UTC(2026, 11, 1);
  const history = [
    { _id: "tt10", type: "movie", name: "Watched Sci-Fi", state: { lastWatched: new Date(now - 3 * DAY).toISOString(), timesWatched: 1, duration: 7200000, overallTimeWatched: 7200000 } },
  ];
  const signals = {
    tt20: { type: "movie", name: "Disliked Pick", seen: 0, seenAt: 0, opens: 0, dwellMs: 0, openAt: 0, dislikedAt: now - 1000 },
  };
  const { reco, veraSearch, storage } = makePlugin({ aiKey: "", history, signals });
  storage.set("vera.forYouTmdb", JSON.stringify({ v: 5, ids: { tt10: [10, [878, 9648], "en", 2022] }, recs: {}, imdb: {}, disc: {} }));
  veraSearch.resolveImdb = async (_m, id) => `tt${id}`;
  const stock = [
    { id: "tt10", type: "movie", name: "Watched Sci-Fi", genres: ["Sci-Fi"], imdbRating: "8.5", year: "2022" },
    { id: "tt20", type: "movie", name: "Disliked Pick", genres: ["Sci-Fi"], imdbRating: "8.8", year: "2026" },
    { id: "tt30", type: "movie", name: "Fresh Sci-Fi Hit", genres: ["Sci-Fi", "Mystery"], imdbRating: "8.3", released: "2026-10-15", year: "2026" },
    { id: "tt31", type: "series", name: "Mystery Series", genres: ["Mystery"], imdbRating: "8.1", released: "2026-10-01", year: "2026" },
    { id: "tt32", type: "movie", name: "Old Comedy", genres: ["Comedy"], imdbRating: "6.4", released: "2010-01-01", year: "2010" },
    { id: "tt33", type: "series", name: "Sci-Fi Show", genres: ["Sci-Fi"], imdbRating: "8.2", released: "2026-11-01", year: "2026" },
  ];
  const out = await reco.billboard.curateBillboardPool(stock, { source: "mixed", viewerId: "v1", stremioId: "p1", recentTask: Promise.resolve([]) });
  assert.ok(Array.isArray(out) && out.length >= 3, "zero-key curateBillboardPool returns curated slides");
  const ids = out.map((x) => x.id);
  assert.ok(!ids.includes("tt10"), "watched title excluded without AI key");
  assert.ok(!ids.includes("tt20"), "disliked title excluded without AI key");
  assert.equal(ids[0], "tt30", "fresh high-fit Sci-Fi/Mystery pick ranks first without AI key");
  const cache = JSON.parse(storage.get("vera.billboardAi") || "{}");
  assert.ok(cache.items && cache.items["v1:p1:mixed:det"], "caches deterministic Billboard under :det key");
});

test("RecSys v3: zero-key Mood Browse activates multi-slice blending and deterministic viewer-taste ranking", async () => {
  const { reco, veraSearch } = makePlugin({ aiKey: "" });
  veraSearch.config = async () => ({ genres: [{ id: 878, name: "Sci-Fi" }, { id: 9648, name: "Mystery" }] });
  veraSearch.get = async (path) => {
    if (path === "genre/tv/list") return { genres: [{ id: 10765, name: "Sci-Fi & Fantasy" }, { id: 9648, name: "Mystery" }] };
    if (path.startsWith("discover/")) {
      return {
        total_results: 40,
        total_pages: 2,
        results: [
          { id: 501, title: "Acclaimed Mind-Bender", genre_ids: [878, 9648], vote_average: 8.5, vote_count: 1200, popularity: 45, release_date: "2024-01-01", poster_path: "/501.jpg", original_language: "en" },
          { id: 502, title: "Mediocre Filler", genre_ids: [878], vote_average: 5.8, vote_count: 100, popularity: 80, release_date: "2024-01-01", poster_path: "/502.jpg", original_language: "en" },
        ],
      };
    }
    return { results: [] };
  };
  const f = { type: "movie", sort: "popular", reverse: false, genres: { 878: 1 }, mood: { id: "mind-bending", name: "Mind-bending" }, hideWatched: false };
  const s = { items: [], pending: true, more: false, total: 0 };
  const res = await reco.moods.runMoodBrowse({
    f, page: 1, request: null, s, viewer: "v1", stremioId: "p1", sides: [f],
    valid: () => true, check: () => {},
    resolveRows: async (rows) => rows.map((r) => ({ id: `tt${r.t.id}`, name: r.t.title })),
  });
  assert.ok(res && res.handled, "zero-key runMoodBrowse handles Mood browse instead of returning null");
  assert.equal(res.items[0].id, "tt501", "higher-quality acclaimed pick beats popular mediocre filler");
});

test("RecSys v3: magnitude-anchored AI calibration prevents weak-batch inflation in For You, More Like This, Billboard & Moods", () => {
  const { veraAi } = makePlugin({ aiKey: "sk-or-test" });
  const weakList = [
    [1, "Weak A", "", [18], "2020-01-01", 0, 6.5, 200, 20, "en"],
    [2, "Weak B", "", [35], "2020-01-01", 0, 6.5, 200, 20, "en"],
  ];
  // Uniformly low scores (0.9/3 = 0.30 and 0.6/3 = 0.20): maxRaw = 0.30
  assert.ok(veraAi.anchoredCalibrate(0.30, 1.0, 0.30) <= 0.300001, "weak batch max never inflates above 0.30");
  assert.ok(veraAi.anchoredCalibrate(0.20, 0.0, 0.30) < veraAi.anchoredCalibrate(0.30, 1.0, 0.30), "preserves strict ordering");
  // Confirm blendAndDiversifyForYou works cleanly on weak scores
  const scores = new Map([[1, { score: 0.9, p0: 0, conf: 0.9 }], [2, { score: 0.6, p0: 0, conf: 0.9 }]]);
  const res = veraAi.blendAndDiversifyForYou(weakList, scores, null, 2);
  assert.equal(res.applied, true);
  assert.equal(res.list[0][0], 1);
});

test("RecSys v3 review fixes: cross-profile More Like This cache isolation, Chat cache parity, kids guard, Undo clearDislike, trailer sync, top-K exploration, bitfield rewatch & Billboard TTL", async () => {
  const clock = { t: Date.UTC(2026, 11, 2, 12, 0, 0) };
  let activeViewer = { id: "vA", stremioId: "pA", kids: false };
  const storage = new Map();
  const storeData = {};
  const FakeDate = class extends Date {
    constructor(...a) { if (a.length) super(...a); else super(clock.t); }
    static now() { return clock.t; }
  };
  const ctx = {
    URL, Date: FakeDate, Math, JSON, Promise, Number, Set, Map, Array, Object, String, RegExp, Symbol, AbortSignal, setTimeout, clearTimeout,
    log() {},
    settings: { tmdbKey: "tmdb-k", veraOpenRouterKey: "", veraAiBillboard: true, watchStats: false },
    stats: { device: () => "devA" },
    restrict: { kidsAge: () => (activeViewer.kids ? 10 : 0) },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) },
    store: { data: storeData, get: (k, d) => (Object.prototype.hasOwnProperty.call(storeData, k) ? storeData[k] : d), set: (k, v) => { storeData[k] = v; } },
    viewers: { key: (k) => `${activeViewer.id}:${k}`, current: () => activeViewer },
    forYou: { history: () => [] },
    api: { phone: { veraKeep: async (items) => items } },
    fetch: async () => { throw new Error("unexpected fetch"); },
  };
  const a = source.indexOf("  const veraWatch = {");
  const b = source.indexOf("\n  const api = {", a);
  const { veraWatch, veraSearch, veraAi, reco } = runWithApiKeys(
    source.slice(a, b) + "\n({ veraWatch, veraSearch, veraAi, reco: { taste: veraTaste, signals: veraSignals, recs: veraRecs, tags: veraTags, billboard: veraBillboardPool, moreLike: veraMoreLike } })",
    ctx,
  );
  reco.tags.warm = () => {};
  try {

  // 1. Kids profile signal rejection
  activeViewer = { id: "vKids", stremioId: "pK", kids: true };
  assert.equal(reco.signals.noteForYouSignal("vKids", { kind: "like", type: "movie", id: "tt1111", name: "Kid Film" }).ok, false);

  // 2. Dislike + clearDislike (Undo) + trailer-only sync survival
  activeViewer = { id: "vA", stremioId: "pA", kids: false };
  reco.signals.noteForYouSignal("vA", { kind: "dislike", type: "movie", id: "tt2001", name: "Disliked" });
  assert.ok(reco.signals.activeDismissedIds("vA", "pA").has("tt2001"));
  reco.signals.noteForYouSignal("vA", { kind: "clearDislike", type: "movie", id: "tt2001" });
  assert.ok(!reco.signals.activeDismissedIds("vA", "pA").has("tt2001"));

  reco.signals.noteForYouSignal("vA", { kind: "trailer", type: "movie", id: "tt2002", name: "Trailer Only" });
  reco.signals.shareForYouSignals("vA", "vA:pA");
  const sharedA = storeData["forYouSignals:vA_devA"];
  assert.ok(sharedA && sharedA.items && sharedA.items.tt2002 && sharedA.items.tt2002[12] === clock.t, "trailerAt persisted at a[12]");
  assert.ok(sharedA.items._t && sharedA.items._t[2] === clock.t, "trailer-only record writes _t keepalive");
  storeData["forYouSignals:vA_devB"] = { v: { sid: "pA", items: { tt2003: ["m", 0, 0, 0, 0, 0, "Remote Trailer", 0, 0, 0, 0, 0, clock.t] } } };
  const merged = reco.signals.forYouSignalsFor("vA", "pA");
  assert.equal(merged.tt2003.trailerAt, clock.t, "remote trailerAt merges across devices");

  // 3. Cross-profile More Like This cache isolation (profile A dislikes tt901 -> profile B still sees tt901)
  reco.signals.noteForYouSignal("vA", { kind: "dislike", type: "movie", id: "tt901", name: "Cand 1" });
  veraSearch.tmdbFind = async () => ({ movie_results: [{ id: 50 }] });
  veraSearch.get = async (path) => {
    if (path === "movie/50") {
      return {
        id: 50, title: "Origin", release_date: "2020-01-01", genres: [{ id: 878, name: "Sci-Fi" }],
        credits: { crew: [{ job: "Director", id: 7, name: "Dir" }], cast: [] },
        keywords: { keywords: [] },
        recommendations: {
          results: [
            { id: 901, title: "Cand 1", poster_path: "/1.jpg", genre_ids: [878], vote_average: 8.4, vote_count: 2000, release_date: "2019-01-01", original_language: "en" },
            { id: 902, title: "Cand 2", poster_path: "/2.jpg", genre_ids: [878], vote_average: 8.0, vote_count: 1500, release_date: "2018-01-01", original_language: "en" },
          ],
        },
        similar: { results: [] },
      };
    }
    return { results: [] };
  };
  veraSearch.imdb = async (_m, id) => `tt${id}`;
  veraSearch.libraryFlags = async () => new Map();
  const resA = await reco.moreLike.more("movie", "tt0050");
  assert.deepEqual(Array.from(resA.like, (x) => x.id), ["tt902"], "profile A excludes its disliked tt901");
  activeViewer = { id: "vB", stremioId: "pB", kids: false };
  const resB = await reco.moreLike.more("movie", "tt0050");
  assert.deepEqual(Array.from(resB.like, (x) => x.id), ["tt901", "tt902"], "profile B inherits shared TMDB work WITHOUT profile A's exclusion");

  // 4. Exploration tagging never demotes a merited candidate inside protected top-K
  const three = [
    { r: [1, "First", "", [878], "2024-01-01", 0, 8.5, 500, 30, "en"], rel: 1.0, isExplore: false },
    { r: [2, "Second Explore", "", [9648], "2024-01-01", 0, 8.3, 400, 25, "en"], rel: 0.9, isExplore: true },
    { r: [3, "Third", "", [18], "2024-01-01", 0, 7.5, 300, 20, "en"], rel: 0.5, isExplore: false },
  ];
  const opt = reco.taste.tasteOptimizeSlate(three, { klLambda: 0, clusterLambda: 0, langLambda: 0, mmrLambda: 0, exploreSlots: 1, exploreProtectK: 2 });
  assert.deepEqual(Array.from(opt, (x) => x.r[0]), [1, 2, 3], "merited exploration-eligible pick keeps rank 2 inside top-K");

  // 5. Estimated episode count without bitfield cannot qualify as series rewatch
  veraWatch.list = () => ({ v: [[1, 1, 1000], [1, 2, 2000]], ended: true });
  const noBitfield = veraWatch.of({
    _id: "tt7777", type: "series",
    state: { timesWatched: 4, overallTimeWatched: 4 * 2400000, duration: 2400000, watched: "" },
  }, clock.t, new Map());
  assert.equal(noBitfield.again, false, "estimated seen without bitfield never sets again=true");

  // 6. Zero-key Billboard cache write uses (max=20, ttl=6h) and does NOT evict other profiles' valid entries
  storage.set("vera.billboardAi", JSON.stringify({ v: 1, items: { "other:p:mixed:det": { at: clock.t - 60000, items: [{ id: "tt1" }, { id: "tt2" }, { id: "tt3" }] } } }));
  const stock = [
    { id: "tt30", type: "movie", name: "Hit 1", genres: ["Sci-Fi"], imdbRating: "8.3", released: "2026-10-15", year: "2026" },
    { id: "tt31", type: "series", name: "Hit 2", genres: ["Mystery"], imdbRating: "8.1", released: "2026-10-01", year: "2026" },
    { id: "tt32", type: "movie", name: "Hit 3", genres: ["Drama"], imdbRating: "8.0", released: "2026-09-01", year: "2026" },
  ];
  await reco.billboard.curateBillboardPool(stock, { source: "mixed", viewerId: "vB", stremioId: "pB", recentTask: Promise.resolve([]) });
  const bbStore = JSON.parse(storage.get("vera.billboardAi") || "{}");
  assert.ok(bbStore.items["other:p:mixed:det"], "other profile's 60s-old Billboard cache entry is preserved");
  assert.ok(bbStore.items["vB:pB:mixed:det"], "new profile's deterministic Billboard entry is written");

  // 7. More Like This Chat rerank produces identical order on first call and cache hit
  ctx.settings.veraOpenRouterKey = "sk-or-chat-test";
  veraAi.isDecisionModel = async () => false;
  veraAi.chat = async () => ({ ok: true, json: { ids: [5, 4] } });
  const cands = [1, 2, 3, 4, 5].map((id, idx) => ({
    x: { id, title: `Film ${id}`, genre_ids: [878], release_date: "2020-01-01" },
    score: 5 - idx,
    why: {},
    own: [],
  }));
  const firstChat = await veraAi.rerankMoreLike({ type: "movie", tmdbId: 99, name: "Target", genres: ["Sci-Fi"] }, cands);
  const cachedChat = await veraAi.rerankMoreLike({ type: "movie", tmdbId: 99, name: "Target", genres: ["Sci-Fi"] }, cands);
  assert.equal(cachedChat.cached, true);
  assert.deepEqual(Array.from(cachedChat.list, (c) => c.x.id), Array.from(firstChat.list, (c) => c.x.id), "Chat cache hit matches first call ordering exactly");

  // 8. TV Creator Tower C queries person/<id>/tv_credits (never discover/tv?with_people=)
  const askedPaths = [];
  ctx.settings.veraOpenRouterKey = "";
  storage.set("vera.forYouTags", JSON.stringify({ v: 1, items: { "tv/10": { at: clock.t, tags: ["neo-noir"], creators: [[42, "Vince Gilligan"]], net: "AMC" } } }));
  storage.set("vera.forYouTmdb", JSON.stringify({ v: 5, ids: { tt0010: [10, [18, 80], "en", 2010] }, recs: {}, imdb: {}, disc: {} }));
  veraSearch.get = async (path, q) => {
    askedPaths.push([path, q]);
    if (path.endsWith("/external_ids")) return { imdb_id: `tt${path.split("/")[1]}` };
    if (path === "person/42/tv_credits") {
      return {
        crew: [
          { id: 4201, name: "Verified Creator Show", job: "Executive Producer", department: "Production", poster_path: "/c1.jpg", genre_ids: [18, 80], vote_average: 8.7, vote_count: 1500, popularity: 40, first_air_date: "2015-02-08", original_language: "en" },
          { id: 4202, name: "Talk Guest Spot", job: "Creator", department: "Writing", poster_path: "/c2.jpg", genre_ids: [10767], vote_average: 8.0, vote_count: 500, popularity: 30, first_air_date: "2016-01-01", original_language: "en" },
        ],
      };
    }
    return { results: [] };
  };
  veraSearch.imdb = async (_m, id) => `tt${id}`;
  const tvRes = await reco.recs.forYou([
    { _id: "tt0010", type: "series", name: "Breaking Bad", state: { lastWatched: new Date(clock.t - 2 * DAY).toISOString(), timesWatched: 10, duration: 2700000, overallTimeWatched: 27000000 } },
  ], [], 10, 5);
  assert.ok(askedPaths.some(([p]) => p === "person/42/tv_credits"), "TV creator tower uses person/<id>/tv_credits");
  assert.ok(!askedPaths.some(([p, q]) => p === "discover/tv" && q && (q.with_people || q.with_crew)), "never sends with_people/with_crew to discover/tv");
  assert.ok(tvRes && tvRes.list.some((x) => x._id === "tt4201" && x.reason === "From Vince Gilligan"), "verified creator TV credit carries creator provenance");
  assert.ok(!tvRes.list.some((x) => x._id === "tt4202"), "Talk show guest spot filtered out");

  // 9. Round 2 & 3 regression: synced dislike cleared across devices via a[13] tombstone, INCLUDING when remote device clock is ahead (+60s)
  activeViewer = { id: "vC", stremioId: "pC", kids: false };
  storeData["forYouSignals:vC_devRemote"] = {
    v: { sid: "pC", items: { tt8888: ["m", 0, 0, 0, 0, 0, "Remote Disliked", 0, 0, 0, clock.t + 60000] } },
  };
  assert.ok(reco.signals.activeDismissedIds("vC", "pC").has("tt8888"), "ahead-clock remote dislike initially excludes tt8888");
  reco.signals.noteForYouSignal("vC", { kind: "clearDislike", type: "movie", id: "tt8888" });
  reco.signals.shareForYouSignals("vC", "vC:pC");
  const sharedC = storeData["forYouSignals:vC_devA"];
  assert.ok(sharedC && sharedC.items && sharedC.items.tt8888 && sharedC.items.tt8888[13] === clock.t + 60000, "clearedDislikeAt tombstone >= ahead remote clock at a[13]");
  assert.ok(!reco.signals.activeDismissedIds("vC", "pC").has("tt8888"), "Undo/clearDislike clears synced remote dislike even with ahead clock");

  // 9b. Round 3 regression: clearBounce cancels prior earlyBounce on slow stream retry
  reco.signals.noteForYouSignal("vC", { kind: "earlyBounce", type: "movie", id: "tt8889", name: "Retried Film" });
  assert.ok(reco.signals.forYouSignalsFor("vC", "pC").tt8889.bouncedAt > 0);
  reco.signals.noteForYouSignal("vC", { kind: "clearBounce", type: "movie", id: "tt8889" });
  assert.equal(Number(reco.signals.forYouSignalsFor("vC", "pC").tt8889?.bouncedAt) || 0, 0, "clearBounce removes false bounce on slower stream retry");

  // 10. Round 2 regression: More Like This preserves AI ordering under personalization overlay AND honors library history clearing dismissals
  reco.moreLike.moreCache.clear();
  let libHistory = [];
  ctx.forYou.history = () => libHistory;
  // Dismiss tt901 earlier, then watch tt901 later -> library history clears the dismissal
  reco.signals.noteForYouSignal("vC", { kind: "dismiss", type: "movie", id: "tt901", name: "Cand 1" });
  clock.t += 60000;
  libHistory = [{ _id: "tt901", type: "movie", name: "Cand 1", state: { lastWatched: new Date(clock.t).toISOString(), timesWatched: 1, duration: 7200000, overallTimeWatched: 7200000 } }];
  // Give viewer a cluster & AI rerank reversing [901, 902] -> [902, 901]
  ctx.settings.veraOpenRouterKey = "sk-or-ml-test";
  veraAi.rerankMoreLike = async (_target, ranked) => ({ list: [...ranked].reverse(), applied: true, aiFailed: false });
  reco.recs.tasteSnapshot = () => ({ clusters: [{ id: 0, share: 1, total: 1, genreScores: new Map([[878, 1]]), langs: new Map([["en", 1]]) }], multiLangs: [] });
  veraSearch.tmdbFind = async () => ({ movie_results: [{ id: 51 }] });
  veraSearch.get = async (path) => {
    if (path === "movie/51") {
      return {
        id: 51, title: "Origin 2", release_date: "2020-01-01", genres: [{ id: 878, name: "Sci-Fi" }],
        credits: { crew: [], cast: [] }, keywords: { keywords: [] },
        recommendations: {
          results: [
            { id: 901, title: "Cand 1", poster_path: "/1.jpg", genre_ids: [878], vote_average: 8.8, vote_count: 5000, release_date: "2020-01-01", original_language: "en" },
            { id: 902, title: "Cand 2", poster_path: "/2.jpg", genre_ids: [878], vote_average: 7.4, vote_count: 500, release_date: "2020-01-01", original_language: "en" },
          ],
        },
        similar: { results: [] },
      };
    }
    return { results: [] };
  };
  veraSearch.imdb = async (_m, id) => `tt${id}`;
  veraSearch.libraryFlags = async () => new Map();
  const mlFirst = await reco.moreLike.more("movie", "tt0051");
  assert.deepEqual(Array.from(mlFirst.like, (x) => x.id), ["tt901", "tt902"], "the first open does not wait for the AI order");
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
  const mlAi = await reco.moreLike.more("movie", "tt0051");
  assert.deepEqual(Array.from(mlAi.like, (x) => x.id), ["tt902", "tt901"], "AI order [tt902, tt901] is preserved under personalization AND watched tt901 is not excluded");
  } finally {
    reco.signals.clearSignalShares();
  }
});
