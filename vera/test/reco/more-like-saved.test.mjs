// The title page's saved answers and the late AI order (rules: vera/proofs/MoreLikeCacheSpec.lean).
import assert from "node:assert/strict";
import test from "node:test";

import { createDiscovery } from "../../reco/discovery.js";
import { createMoreLike } from "../../reco/more-like.js";
import { createSavedAnswers } from "../../reco/more-like/saved.js";

const tick = () => new Promise((r) => setTimeout(r, 0));
const settled = async () => { for (let i = 0; i < 10; i++) await tick(); };

function memoryLocal() {
  const data = new Map();
  return {
    data,
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { data.set(k, String(v)); },
    removeItem: (k) => { data.delete(k); },
  };
}

// One phone: `local` survives a restart, everything else is made again by app(). `whole`: with all of createDiscovery.
function app({ marked = "", local = memoryLocal(), ai = null, adult = { on: false }, keys = { tmdbKey: "k" }, down = { on: false }, whole = false } = {}) {
  const host = {
    local,
    settings: () => ({}),
    apiKey: (k) => keys[k] || "",
    hasKeep: () => false,
    hasHistory: () => false,
    viewer: { current: () => ({ id: "v1" }), isKids: () => false, kidsAge: () => 0, allowAdult: () => adult.on, key: (k) => k },
  };
  const calls = { get: 0, imdb: 0 };
  const film = (id) => ({ id, title: "T" + id, poster_path: "/p.jpg", release_date: "2020-01-01", genre_ids: [18], vote_count: 900, vote_average: 8 - (id - 900) / 10 });
  const search = {
    tmdbFind: async () => {
      calls.get++;
      if (down.on) throw new Error("offline");
      return { movie_results: [{ id: 5, adult: marked === "find" }] };
    },
    get: async (path) => {
      if (path === "movie/5/videos") return { results: [{ key: "abcdefghijk", site: "YouTube", type: "Trailer", name: "Trailer", official: true, published_at: "2020-01-01" }] };
      if (path === "movie/5") {
        return {
          id: 5, adult: marked === "details", title: "Seed", release_date: "2020-01-01", genres: [{ id: 18, name: "Drama" }],
          credits: { crew: [], cast: [] }, keywords: { keywords: [] }, similar: { results: [] },
          recommendations: { results: [film(901), film(902), film(903)] },
        };
      }
      return { results: [] };
    },
    imdb: async (_m, id) => { calls.imdb++; return "tt" + id; },
    libraryFlags: async () => new Map(),
  };
  const recs = { viewerTaste: () => ({}) };
  const discovery = whole ? createDiscovery({ host, search, catalog: {}, includeMoods: false, ...(ai ? { ai } : {}) }) : null;
  const more = whole ? discovery.moreLike : createMoreLike({ host, search, recs, ...(ai ? { ai } : {}) });
  return { more, discovery, local, calls, host, open: async () => (await more.more("movie", "tt5")).like.map((x) => x.id) };
}

test("marked parents suppress trailers on fresh, late and saved reads", async () => {
  for (const marked of ["find", "details"]) {
    const a = app({ marked });
    assert.equal((await a.more.more("movie", "tt5")).videos.length, 0);
    assert.equal((await app({ local: a.local, down: { on: true } }).more.more("movie", "tt5")).videos.length, 0);
    const adult = { on: true };
    const allowed = app({ marked, adult });
    assert.equal((await allowed.more.more("movie", "tt5")).videos.length, 1);
    const late = allowed.more.more("movie", "tt5");
    adult.on = false;
    assert.equal((await late).videos.length, 0);
    assert.equal((await app({ local: allowed.local, down: { on: true } }).more.more("movie", "tt5")).videos.length, 0);
  }
  const old = app();
  await old.open();
  const key = [...old.local.data.keys()].find((k) => k.startsWith("vera.more:"));
  const item = JSON.parse(old.local.getItem(key));
  old.local.setItem(key, JSON.stringify({ ...item, v: 1 }));
  const offline = app({ local: old.local, down: { on: true } });
  assert.equal((await offline.more.more("movie", "tt5")).videos.length, 0);
});

const plainOrder = ["tt901", "tt902", "tt903"];
const aiOrder = ["tt903", "tt902", "tt901"];
function fakeAi(answer) {
  const state = { asked: 0, saved: null, answer };
  return {
    state,
    enabled: () => true,
    rerankEnabled: () => true,
    cacheTag: () => "ai:x",
    cachedMoreLike: (_t, list) => (state.saved ? { list: [...list].reverse(), applied: true, cached: true } : null),
    rerankMoreLike: async (_t, list) => {
      state.asked++;
      const ok = await state.answer();
      if (!ok) return { list, applied: false, aiFailed: true };
      state.saved = true;
      return { list: [...list].reverse(), applied: true, aiFailed: false };
    },
  };
}

test("a title opened before is answered from the device after a restart, asking nothing", async () => {
  const first = app();
  assert.deepEqual(await first.open(), plainOrder);
  const again = app({ local: first.local });
  const r = await again.more.more("movie", "tt5");
  assert.deepEqual(r.like.map((x) => x.id), plainOrder);
  assert.equal(r.videos.length, 1, "with its trailers");
  await settled();
  assert.deepEqual(again.calls, { get: 0, imdb: 0 });
});

test("the row does not wait for the AI; its order comes with the next open, and after a restart", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const ai = fakeAi(() => gate);
  const a = app({ ai });
  assert.deepEqual(await a.open(), plainOrder, "answered while the AI is still thinking");
  assert.equal(ai.state.asked, 1);
  assert.deepEqual(await a.open(), plainOrder, "still thinking: the same row");
  release(true);
  await settled();
  assert.deepEqual(await a.open(), aiOrder);
  const b = app({ ai, local: a.local });
  assert.deepEqual(await b.open(), aiOrder);
  await settled();
  assert.equal(ai.state.asked, 1, "asked once in all");
  assert.equal(b.calls.get, 0);
});

test("an order the AI already gave is used on the first open", async () => {
  const ai = fakeAi(() => true);
  ai.state.saved = true;
  assert.deepEqual(await app({ ai }).open(), aiOrder);
  assert.equal(ai.state.asked, 0);
});

test("an AI that fails keeps the row, and is asked again ten minutes later without a wait", async () => {
  const ai = fakeAi(() => false);
  const a = app({ ai });
  assert.deepEqual(await a.open(), plainOrder);
  await settled();
  const slot = [...a.more.moreCache.values()][0];
  assert.ok(slot.expiresAt > Date.now(), "tried again later, not at once");
  assert.deepEqual(await a.open(), plainOrder);
  assert.equal(ai.state.asked, 1);
  slot.expiresAt = Date.now() - 1;
  ai.state.answer = () => true;
  assert.deepEqual(await a.open(), plainOrder, "the saved row at once");
  await settled();
  assert.equal(ai.state.asked, 2);
  assert.deepEqual(await a.open(), aiOrder);
});

test("yesterday's answer shows at once and is asked again in the background; offline it stays", async () => {
  const a = app();
  await a.open();
  const key = [...a.local.data.keys()].find((k) => k.startsWith("vera.more:"));
  const old = JSON.parse(a.local.data.get(key));
  old.day = "2000-01-01";
  old.answer.like.pop();
  a.local.data.set(key, JSON.stringify(old));
  const down = { on: true };
  const b = app({ local: a.local, down });
  assert.deepEqual(await b.open(), plainOrder.slice(0, 2));
  await settled();
  assert.equal(b.calls.get, 1);
  assert.deepEqual(await b.open(), plainOrder.slice(0, 2), "nothing came: the saved one stays");
  down.on = false;
  [...b.more.moreCache.values()][0].expiresAt = Date.now() - 1;
  assert.deepEqual(await b.open(), plainOrder.slice(0, 2));
  await settled();
  assert.deepEqual(await b.open(), plainOrder, "the fresh one, for the next open");
  assert.notEqual(JSON.parse(a.local.data.get(key)).day, "2000-01-01");
});

test("what is saved with 18+ on is never read with it off", async () => {
  const adult = { on: true };
  const a = app({ adult });
  await a.open();
  adult.on = false;
  const b = app({ adult, local: a.local });
  await b.open();
  assert.equal(b.calls.get, 1, "asked for itself");
});

test("a half answer is not saved, nor a TMDB-less one", async () => {
  const a = app({ down: { on: true } });
  await a.open();
  assert.equal(a.local.data.size, 0);
  const b = app({ keys: {} });
  await b.open();
  assert.equal(b.local.data.size, 0);
});

test("saved answers: other TVDB key, age, clock set back, damage, size, count and full storage", () => {
  const local = memoryLocal();
  const s = createSavedAnswers({ host: { local } });
  const answer = { tmdb: true, like: [{ id: "tt1" }], videos: [], complete: true, aiFailed: false };
  s.write("k", "fp", "2026-01-02", answer, false);
  assert.deepEqual(s.read("k", "fp", "2026-01-02"), { answer, stale: false });
  assert.equal(s.read("k", "fp", "2026-01-03").stale, true);
  assert.equal(s.read("k", "other", "2026-01-02"), null);
  const at = (ms) => {
    const d = JSON.parse(local.getItem("vera.more:k"));
    d.at = Date.now() + ms;
    local.setItem("vera.more:k", JSON.stringify(d));
  };
  at(-s.SAVED_AGE - 1000);
  assert.equal(s.read("k", "fp", "2026-01-02"), null, "too old");
  assert.equal(local.getItem("vera.more:k"), null, "and gone");
  s.write("k", "fp", "2026-01-02", answer, true);
  assert.equal(s.read("k", "fp", "2026-01-02").stale, true, "the AI order still to come");
  at(3600e3);
  assert.equal(s.read("k", "fp", "2026-01-02"), null, "from the future");
  s.write("k", "fp", "2026-01-02", answer, false);
  local.setItem("vera.more:k", "{cut sho");
  assert.equal(s.read("k", "fp", "2026-01-02"), null, "cut short");

  s.write("big", "", "d", { ...answer, like: [{ id: "x".repeat(s.SAVED_CHARS) }] }, false);
  assert.equal(local.getItem("vera.more:big"), null);
  for (let i = 0; i < s.SAVED_MAX + 5; i++) s.write("n" + i, "", "d", answer, false);
  assert.equal([...local.data.keys()].filter((k) => k.startsWith("vera.more:n")).length, s.SAVED_MAX);
  assert.ok(local.getItem("vera.more:n" + (s.SAVED_MAX + 4)), "the newest stays");

  local.data.set("other", "1");
  const set = local.setItem;
  local.setItem = () => { throw new Error("QuotaExceededError"); };
  s.write("last", "", "d", answer, false);
  local.setItem = set;
  assert.deepEqual([...local.data.keys()], ["other"], "full: ours make room, others stay");
});

test("a Collection saved before a release day says it is out on that day", () => {
  const local = memoryLocal();
  const s = createSavedAnswers({ host: { local } });
  const items = [{ id: "tt1", releaseDate: "2026-01-03", upcoming: true }, { id: "tt2", releaseDate: "2026-02-01", upcoming: true }];
  s.write("k", "", "2026-01-02", { tmdb: true, like: [], videos: [], collection: { name: "C", items }, complete: true }, false);
  assert.deepEqual(s.read("k", "", "2026-01-03").answer.collection.items.map((x) => x.upcoming), [false, true]);
});

test("a long Collection shows the same titles after a restart: what it pins is saved too", () => {
  const local = memoryLocal();
  const more = createMoreLike({ host: { local, settings: () => ({}) }, search: {} });
  // 60 films, watching the last: without its pins the window is only the films around it
  const items = Array.from({ length: 60 }, (_, i) => ({
    id: "tt" + (1000 + i), type: "movie", name: "F" + i, year: String(1960 + i), releaseDate: `${1960 + i}-01-01`, current: i === 59, upcoming: false,
  }));
  const collection = { name: "C", items, _pinnedKeys: new Set(["movie:tt1000", "movie:tt1001"]) };
  const shown = (c) => more.filterCollectionForViewer(c, items).items.map((x) => x.id);
  const fresh = shown(collection);
  assert.ok(fresh.includes("tt1000") && fresh.includes("tt1001") && fresh.length < items.length);
  more.savedAnswers.write("k", "", "2026-01-02", { tmdb: true, like: [], videos: [], collection, complete: true }, false);
  assert.ok(collection._pinnedKeys instanceof Set, "the answer in memory is left as it was");
  for (const day of ["2026-01-02", "2026-01-03"]) {
    assert.deepEqual(shown(more.savedAnswers.read("k", "", day).answer.collection), fresh, day);
  }
});

test("signing out while a title page loads, or while the AI thinks, saves nothing afterwards", async () => {
  const saved = (a) => [...a.local.data.keys()].filter((k) => k.startsWith("vera.more:") || k === "vera.moreSaved");
  const signOut = (a) => {
    a.local.data.clear(); // cloudSync.forgetAccountStorage
    a.discovery.onAccountSwitch();
  };
  const a = app({ whole: true });
  const opening = a.open();
  signOut(a);
  await opening;
  await settled();
  assert.deepEqual(saved(a), []);

  let release;
  const gate = new Promise((r) => { release = r; });
  const b = app({ whole: true, ai: fakeAi(() => gate) });
  await b.open();
  await settled();
  assert.equal(saved(b).length, 2, "saved before signing out");
  signOut(b);
  release(true);
  await settled();
  assert.deepEqual(saved(b), []);
});
