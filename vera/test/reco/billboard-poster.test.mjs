// Home's card on the phone (vera/patch.mjs section 27): phone.billboard gives each title its best poster
// with no words on it, from TMDB, run here on the plugin as built (VERA_BUILD) with TMDB answered in the test.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createScaledClock, runWithApiKeys, repoRoot as _veraRepoRoot } from "../repo.mjs";
import { stremioSwift as readStremioSwift } from "../ios.mjs";

const root = (process.env.VERA_BUILD || _veraRepoRoot);
const source = root ? readFileSync(join(root, "dxbi.plugin.js"), "utf8") : "";

const POSTERS = {
  // a film with a textless poster many voted for, a better-rated one with one vote, a wide one, one with words
  101: [
    { file_path: "/many.jpg", iso_639_1: null, width: 2000, aspect_ratio: 0.667, vote_average: 5.5, vote_count: 12 },
    { file_path: "/one.jpg", iso_639_1: null, width: 2000, aspect_ratio: 0.667, vote_average: 10, vote_count: 1 },
    { file_path: "/wide.jpg", iso_639_1: null, width: 3000, aspect_ratio: 1.78, vote_average: 9, vote_count: 40 },
    { file_path: "/words.jpg", iso_639_1: "en", width: 2000, aspect_ratio: 0.667, vote_average: 9, vote_count: 40 },
    { file_path: "/small.jpg", iso_639_1: null, width: 300, aspect_ratio: 0.667, vote_average: 9, vote_count: 40 },
    // a second good one, and one nobody voted for
    { file_path: "/third.jpg", iso_639_1: null, width: 2000, aspect_ratio: 0.667, vote_average: 5, vote_count: 8 },
    { file_path: "/novotes.jpg", iso_639_1: null, width: 4000, aspect_ratio: 0.667, vote_average: 0, vote_count: 0 },
    // a small upload marked with no language, well voted (scans and copies, often with the title on them)
    { file_path: "/scan.jpg", iso_639_1: null, width: 736, aspect_ratio: 0.667, vote_average: 9, vote_count: 30 },
  ],
  // a series with only posters that have words on them
  202: [{ file_path: "/en.jpg", iso_639_1: "en", width: 2000, aspect_ratio: 0.667, vote_average: 6, vote_count: 9 }],
};

function setup({ token = "key", down = false, hang = false, items, interval = "9", stored = new Map(), images, looks, scaledClock = null } = {}) {
  const a = source.indexOf("      async veraPosters(items) {");
  const b = source.indexOf("      myList() {", a);
  assert.ok(a > 0 && b > a, "phone.veraPosters and phone.billboard are in the built plugin");
  const calls = [], cache = new Map();
  const hero = { items: items || [
    { id: "tt1", type: "movie", name: "Film", genres: ["Drama"] },
    { id: "tt2", type: "series", name: "Show", genres: ["Comedy"] },
    { id: "kitsu:3", type: "series", name: "Not IMDb" },
  ], load: async () => [], background: (m) => "bg-" + m.id };
  const clock = { now: 1_000_000 };
  const timerSet = scaledClock ? scaledClock.setTimeout : setTimeout;
  const timerClear = scaledClock ? scaledClock.clearTimeout : clearTimeout;
  const api = runWithApiKeys(`({${source.slice(a, b)}})`, {
    settings: { tmdbKey: token, billboard: true, billboardInterval: interval }, AbortSignal, hero, setTimeout: timerSet, clearTimeout: timerClear,
    Date: scaledClock ? scaledClock.Date : { now: () => clock.now },
    // (the WebView's pictures: each poster a grey picture, 16 × 24 when it's a plain list of greys, else
    // { w, h, grey }; a path not in looks doesn't load)
    ...(looks ? {
      createImageBitmap: async (blob) => {
        const l = looks[blob.path];
        return Array.isArray(l) ? { path: blob.path, width: 16, height: 24 } : { path: blob.path, width: l.w, height: l.h };
      },
      OffscreenCanvas: class {
        getContext() {
          return {
            drawImage(b) { this.path = b.path; },
            getImageData() {
              const l = looks[this.path];
              const grey = Array.isArray(l) ? l : l.grey;
              const data = new Uint8ClampedArray(grey.length * 4);
              grey.forEach((v, i) => { data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v; data[i * 4 + 3] = 255; });
              return { data };
            },
          };
        }
      },
    } : {}),
    localStorage: { getItem: (k) => (stored.has(k) ? stored.get(k) : null), setItem: (k, v) => stored.set(k, String(v)) },
    readCached: (k) => cache.get(k), writeCached: (k, v) => cache.set(k, v),
    artworkUrl: () => null, isImdb: (id) => /^tt/.test(id), metadataSource: { englishArtFits: () => false },
    art: { logo: () => null }, formatRuntime: () => "",
    fetch: async (url) => {
      calls.push(url);
      const small = url.match(/^https:\/\/image\.tmdb\.org\/t\/p\/w92(\/.+)$/);
      if (small) return looks && looks[small[1]] ? { ok: true, blob: async () => ({ path: small[1] }) } : { ok: false };
      if (hang) await (scaledClock ? scaledClock.sleep(6000) : new Promise((r) => setTimeout(r, 6000)));
      if (down || hang) return { ok: false };
      const data = url.includes("/find/tt1") ? { movie_results: [{ id: 101 }], tv_results: [] }
        : url.includes("/find/tt2") ? { movie_results: [], tv_results: [{ id: 202 }] }
        : { posters: (images || POSTERS)[url.match(/\/(?:movie|tv)\/(\d+)\/images/)[1]] };
      return { ok: true, json: async () => data };
    },
  });
  return { api, calls, cache, clock, stored };
}

test("the card's poster: textless, upright, big enough, most voted (one vote doesn't win)", { skip: !root }, async () => {
  const { api, calls } = setup();
  const out = await api.billboard();
  assert.equal(out[0].poster, "https://image.tmdb.org/t/p/w1280/many.jpg");
  assert.ok(calls.some((u) => u.includes("/movie/101/images?include_image_language=null")));
  assert.ok(calls.some((u) => u.includes("/tv/202/images?include_image_language=null")));
  // only posters with words: none (the app shows the backdrop)
  assert.equal(out[1].poster, null);
  assert.equal(out[1].background, "bg-tt2");
  // not an IMDb id: TMDB isn't asked
  assert.equal(out[2].poster, null);
  assert.ok(!calls.some((u) => u.includes("kitsu")));
});

test("every third time the app opens, the next good poster, round and round (posters nobody voted for stay out)", { skip: !root }, async () => {
  const stored = new Map(), cache = new Map();
  const shown = [];
  // (each setup is the plugin starting again with the app, its storage kept)
  for (let open = 0; open < 10; open++) {
    const { api, cache: c } = setup({ stored });
    for (const [k, v] of cache) c.set(k, v);
    const out = await api.billboard();
    // (the same poster for the rest of that open)
    assert.equal((await api.billboard())[0].poster, out[0].poster);
    for (const [k, v] of c) cache.set(k, v);
    shown.push(out[0].poster.split("/").pop());
  }
  assert.deepEqual(shown, ["many.jpg", "many.jpg", "many.jpg", "third.jpg", "third.jpg", "third.jpg", "one.jpg", "one.jpg", "one.jpg", "many.jpg"]);
  assert.equal(stored.get("vera.posterOpens"), "10");
});

test("two uploads of the same picture count once; a small upload (often with words on it) is left out", { skip: !root }, async () => {
  // (16 x 24 grey pictures: a gradient, the same one lighter and with more contrast, and its mirror)
  const ramp = Array.from({ length: 384 }, (_, i) => (i % 16) * 10 + 30);
  const lighter = ramp.map((v) => v * 1.2 + 12);
  const mirror = Array.from({ length: 384 }, (_, i) => (15 - (i % 16)) * 10 + 30);
  const images = { 101: [
    { file_path: "/a.jpg", iso_639_1: null, width: 2000, aspect_ratio: 0.667, vote_average: 6, vote_count: 9 },
    { file_path: "/a-again.jpg", iso_639_1: null, width: 2000, aspect_ratio: 0.667, vote_average: 6, vote_count: 8 },
    { file_path: "/b.jpg", iso_639_1: null, width: 2000, aspect_ratio: 0.667, vote_average: 6, vote_count: 7 },
    { file_path: "/words.jpg", iso_639_1: null, width: 736, aspect_ratio: 0.667, vote_average: 10, vote_count: 40 },
  ] };
  const looks = { "/a.jpg": ramp, "/a-again.jpg": lighter, "/b.jpg": mirror };
  const { api, cache } = setup({ images, looks });
  await api.billboard();
  const kept = [...cache.entries()].find(([k]) => k.includes(":tt1:"))[1];
  assert.deepEqual(Array.from(kept, (u) => u.split("/").pop()), ["a.jpg", "b.jpg"]);
});

test("a copy zoomed in and moved counts as the same picture; another picture doesn't", { skip: !root }, async () => {
  // (a 46 x 69 made-up picture of 20 soft shapes, a copy of 78% of it blown up to the same size: as a whole
  // about 0.52 from the first, too far without the crops, and another picture)
  const W = 46, H = 69;
  const seed = (n) => () => ((n = (n * 1103515245 + 12345) % 2147483648) / 2147483648);
  const blobs = (rnd) => {
    const c = Array.from({ length: 20 }, () => [rnd() * W, rnd() * H, 2 + rnd() * 4, 40 + rnd() * 200]);
    return Array.from({ length: W * H }, (_, i) => {
      const x = i % W, y = Math.floor(i / W);
      return Math.min(255, 20 + c.reduce((v, [cx, cy, r, b]) => v + b * Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * r * r)), 0));
    });
  };
  const a = blobs(seed(7));
  const zoom = Array.from({ length: W * H }, (_, i) => {
    const x = i % W, y = Math.floor(i / W);
    return a[Math.min(H - 1, Math.floor(H * 0.11 + y * 0.78)) * W + Math.min(W - 1, Math.floor(W * 0.11 + x * 0.78))];
  });
  const other = blobs(seed(99));
  const images = { 101: ["/a.jpg", "/a-zoomed.jpg", "/other.jpg"].map((f, i) => ({ file_path: f, iso_639_1: null, width: 2000, aspect_ratio: 0.667, vote_average: 6, vote_count: 9 - i })) };
  const looks = { "/a.jpg": { w: W, h: H, grey: a }, "/a-zoomed.jpg": { w: W, h: H, grey: zoom }, "/other.jpg": { w: W, h: H, grey: other } };
  const { api, cache } = setup({ images, looks });
  await api.billboard();
  const kept = [...cache.entries()].find(([k]) => k.includes(":tt1:"))[1];
  assert.deepEqual(Array.from(kept, (u) => u.split("/").pop()), ["a.jpg", "other.jpg"]);
});

test("a small copy that doesn't load: the posters are used but not kept, and asked again after 10 minutes", { skip: !root }, async () => {
  const ramp = Array.from({ length: 384 }, (_, i) => (i % 16) * 10 + 30);
  const images = { 101: [
    { file_path: "/a.jpg", iso_639_1: null, width: 2000, aspect_ratio: 0.667, vote_average: 6, vote_count: 9 },
    { file_path: "/broken.jpg", iso_639_1: null, width: 2000, aspect_ratio: 0.667, vote_average: 6, vote_count: 8 },
  ] };
  const { api, cache, calls, clock } = setup({ images, looks: { "/a.jpg": ramp } });
  const out = await api.billboard();
  assert.equal(out[0].poster.split("/").pop(), "a.jpg");
  assert.ok(![...cache.keys()].some((k) => k.includes(":tt1:") && !k.endsWith(":tries")));
  const n = calls.filter((u) => u.includes("/find/tt1")).length;
  await api.billboard();
  assert.equal(calls.filter((u) => u.includes("/find/tt1")).length, n);
  clock.now += 11 * 60 * 1000;
  await api.billboard();
  assert.equal(calls.filter((u) => u.includes("/find/tt1")).length, n + 1);
  // (the third time it doesn't load: kept as it is, and TMDB isn't asked again)
  assert.ok(![...cache.keys()].some((k) => k.includes(":tt1:") && !k.endsWith(":tries")));
  clock.now += 11 * 60 * 1000;
  await api.billboard();
  assert.equal(calls.filter((u) => u.includes("/find/tt1")).length, n + 2);
  const kept = [...cache.entries()].find(([k]) => k.includes(":tt1:") && !k.endsWith(":tries"))[1];
  assert.equal(Array.from(kept, (u) => u.split("/").pop()).join(","), "a.jpg,broken.jpg");
  clock.now += 11 * 60 * 1000;
  await api.billboard();
  assert.equal(calls.filter((u) => u.includes("/find/tt1")).length, n + 2);
});

test("the small upload is never the poster, however well voted", { skip: !root }, async () => {
  const { api } = setup();
  const out = await api.billboard();
  assert.notEqual(out[0].poster.split("/").pop(), "scan.jpg");
});

test("each title says which poster comes at the next change (for the app to download ahead); none with one poster", { skip: !root }, async () => {
  const { api } = setup();
  const out = await api.billboard();
  // (open 0: the best, many.jpg; three openings on: third.jpg)
  assert.equal(out[0].poster.split("/").pop(), "many.jpg");
  assert.equal(out[0].veraNext.split("/").pop(), "third.jpg");
  assert.equal(out[1].veraNext, null);
  assert.equal(out[2].veraNext, null);
});

test("at most 4 posters a title", { skip: !root }, async () => {
  const lots = { 101: Array.from({ length: 10 }, (_, i) => ({ file_path: `/p${i}.jpg`, iso_639_1: null, width: 2000, aspect_ratio: 0.667, vote_average: 6, vote_count: 10 + i })) };
  const stored = new Map([["vera.posterOpens", "12"]]);
  const { api, cache } = setup({ stored, images: lots });
  const out = await api.billboard();
  const kept = [...cache.entries()].find(([k]) => k.includes(":tt1:"))[1];
  assert.equal(kept.length, 4);
  // (4 posters, 3 opens each: the 13th open is the first poster again)
  assert.equal(out[0].poster, kept[0]);
});

test("posters are kept: the next billboard asks TMDB nothing", { skip: !root }, async () => {
  const { api, calls } = setup();
  await api.billboard();
  const n = calls.length;
  assert.equal(n, 4);
  const again = await api.billboard();
  assert.equal(calls.length, n);
  assert.equal(again[0].poster, "https://image.tmdb.org/t/p/w1280/many.jpg");
  assert.equal(again[1].poster, null);
});

test("without a TMDB key nothing is asked; with TMDB down nothing is kept, and it's asked again after 10 minutes", { skip: !root }, async () => {
  const none = setup({ token: "" });
  assert.ok((await none.api.billboard()).every((x) => x.poster === null));
  assert.equal(none.calls.length, 0);
  const down = setup({ down: true });
  assert.ok((await down.api.billboard()).every((x) => x.poster === null));
  assert.equal(down.cache.size, 0);
  const n = down.calls.length;
  assert.equal(n, 2);
  // (Home refreshes often: TMDB isn't asked again for a while)
  down.clock.now += 9 * 60 * 1000;
  await down.api.billboard();
  assert.equal(down.calls.length, n);
  down.clock.now += 2 * 60 * 1000;
  await down.api.billboard();
  assert.equal(down.calls.length, n * 2);
});

test("a TMDB that doesn't answer holds Home's card back 4 s at most, and one lookup per title runs at a time", { skip: !root }, async () => {
  const scaled = createScaledClock(15);
  const { api, calls } = setup({ hang: true, scaledClock: scaled });
  const started = scaled.now();
  const [first, second] = await Promise.all([api.billboard(), api.billboard()]);
  const took = scaled.now() - started;
  assert.ok(took >= 3900 && took < 5500, `took ${took} ms`);
  assert.ok(first.every((x) => x.poster === null) && second.every((x) => x.poster === null));
  // two billboards at once: each title's find asked once
  assert.equal(calls.filter((u) => u.includes("/find/tt1")).length, 1);
  assert.equal(calls.filter((u) => u.includes("/find/tt2")).length, 1);
});

test("a long billboard is asked six titles at a time", { skip: !root }, async () => {
  const items = Array.from({ length: 24 }, (_, i) => ({ id: "tt1" + i, type: "movie", name: "F" + i }));
  // (how many requests are out at once)
  let open = 0, most = 0;
  const a = source.indexOf("      async veraPosters(items) {");
  const b = source.indexOf("      async billboard() {", a);
  const only = runWithApiKeys(`({${source.slice(a, b)}})`, {
    settings: { tmdbKey: "key" }, AbortSignal, setTimeout, readCached: () => undefined, writeCached: () => {},
    fetch: async (url) => {
      open++; most = Math.max(most, open);
      await new Promise((r) => setTimeout(r, 5));
      open--;
      return { ok: true, json: async () => (url.includes("/find/") ? { movie_results: [{ id: 1 }] } : { posters: POSTERS[101] }) };
    },
  });
  const out = await only.veraPosters(items);
  assert.equal(Object.keys(out).length, 24);
  assert.equal(most, 6);
});

test("late billboard posters: fast lookups leave nothing pending; slow lookups past 4 s deliver via veraBillboardLater and supersede cleanly", { skip: !root }, async () => {
  // 1. Fast lookup (< 4 s) -> veraBillboardLater returns null immediately
  const fast = setup();
  const initial = await fast.api.billboard();
  assert.equal(initial[0].poster, "https://image.tmdb.org/t/p/w1280/many.jpg");
  assert.equal(await fast.api.veraBillboardLater(), null);

  // 2. Slow lookup finishing after billboard()'s 4 s wait -> billboard() returns poster: null at 4 s,
  //    then veraBillboardLater() returns the crisp w1280 poster once ready and clears pending state
  const scaled = createScaledClock(15);
  const a = source.indexOf("      async veraPosters(items) {");
  const b = source.indexOf("      myList() {", a);
  let releaseFind;
  const cache = new Map();
  const slowApi = runWithApiKeys(`({${source.slice(a, b)}})`, {
    settings: { tmdbKey: "key", billboard: true, billboardInterval: "9" },
    AbortSignal, setTimeout: scaled.setTimeout, clearTimeout: scaled.clearTimeout, Date: scaled.Date,
    hero: {
      items: [{ id: "tt1", type: "movie", name: "Slow Film", genres: ["Drama"] }],
      load: async () => [],
      background: (m) => "bg-" + m.id,
    },
    localStorage: { getItem: () => null, setItem() {} },
    readCached: (k) => cache.get(k),
    writeCached: (k, v) => cache.set(k, v),
    artworkUrl: () => null, isImdb: (id) => /^tt/.test(id),
    metadataSource: { englishArtFits: () => false },
    art: { logo: () => null }, formatRuntime: () => "",
    fetch: async (url) => {
      if (url.includes("/find/tt1")) {
        await new Promise((r) => { releaseFind = r; });
        return { ok: true, json: async () => ({ movie_results: [{ id: 101 }], tv_results: [] }) };
      }
      if (url.includes("/movie/101/images")) {
        return { ok: true, json: async () => ({ posters: [POSTERS[101][0]] }) };
      }
      return { ok: false };
    },
  });
  const first = await slowApi.billboard();
  assert.equal(first[0].poster, null, "4 s initial race returns backdrop fallback without blocking Home");
  const laterPromise = slowApi.veraBillboardLater();
  await scaled.sleep(30);
  releaseFind();
  const later = await laterPromise;
  assert.ok(later && Array.isArray(later.items), "veraBillboardLater returns updated items once poster arrives");
  assert.equal(later.items[0].poster, "https://image.tmdb.org/t/p/w1280/many.jpg");
  assert.equal(later.done, true);
  assert.equal(await slowApi.veraBillboardLater(), null, "pending state cleared after done");

  // 3. Real overlapping billboard() calls: a newer billboard() immediately wakes and cancels an in-flight
  //    veraBillboardLater() (< 200 ms, not 6 s), and an older slow call finishing later never resurrects pending
  let releaseOldFind;
  let callMode = "slow";
  const overlapCache = new Map();
  const overlapApi = runWithApiKeys(`({${source.slice(a, b)}})`, {
    settings: { tmdbKey: "key", billboard: true, billboardInterval: "9" },
    AbortSignal, setTimeout: scaled.setTimeout, clearTimeout: scaled.clearTimeout, Date: scaled.Date,
    hero: {
      items: [{ id: "tt1", type: "movie", name: "Overlap Film", genres: ["Drama"] }],
      load: async () => [],
      background: (m) => "bg-" + m.id,
    },
    localStorage: { getItem: () => null, setItem() {} },
    readCached: (k) => overlapCache.get(k),
    writeCached: (k, v) => overlapCache.set(k, v),
    artworkUrl: () => null, isImdb: (id) => /^tt/.test(id),
    metadataSource: { englishArtFits: () => false },
    art: { logo: () => null }, formatRuntime: () => "",
    fetch: async (url) => {
      if (callMode === "slow" && url.includes("/find/tt1")) {
        await new Promise((r) => { releaseOldFind = r; });
        return { ok: true, json: async () => ({ movie_results: [{ id: 101 }], tv_results: [] }) };
      }
      if (url.includes("/find/tt1")) return { ok: true, json: async () => ({ movie_results: [{ id: 101 }], tv_results: [] }) };
      return { ok: true, json: async () => ({ posters: [POSTERS[101][0]] }) };
    },
  });
  await overlapApi.billboard(); // times out at 4 s -> sets veraBillboardPending (gen 1)
  const staleLaterPromise = overlapApi.veraBillboardLater(); // suspended on 6 s wait
  await scaled.sleep(20);
  callMode = "fast";
  overlapCache.set("veraPoster:v7:movie:tt1:tmdb" + ((() => { let p = 0; for (let i = 0; i < 3; i++) p = (p * 31 + "key".charCodeAt(i)) >>> 0; return p.toString(36); })()), ["https://image.tmdb.org/t/p/w1280/many.jpg"]);
  const tCancel = scaled.now();
  await overlapApi.billboard(); // gen 2 finishes immediately, cancelling gen 1!
  assert.equal(await staleLaterPromise, null, "superseded veraBillboardLater resolves to null immediately");
  assert.ok(scaled.now() - tCancel < 500, "superseded waiter wakes immediately instead of waiting 6 s");
  releaseOldFind();
  await scaled.sleep(20);
  assert.equal(overlapApi.veraBillboardPending, null, "older slow call finishing later never resurrects veraBillboardPending");

  // 4. Stale billboard() Call 1 resuming from a slow hero.load() after Call 2 published veraBillboardPending (gen 2)
  //    must NOT cancel or null Call 2's veraBillboardPending
  let releaseHeroLoad1, releaseCall2Find;
  let loadCount = 0;
  const raceApi = runWithApiKeys(`({${source.slice(a, b)}})`, {
    settings: { tmdbKey: "key", billboard: true, billboardInterval: "9" },
    AbortSignal, setTimeout: scaled.setTimeout, clearTimeout: scaled.clearTimeout, Date: scaled.Date,
    hero: {
      items: [],
      load: async () => {
        loadCount++;
        if (loadCount === 1) {
          await new Promise((r) => { releaseHeroLoad1 = r; });
          return [];
        }
        return [{ id: "tt1", type: "movie", name: "Call 2 Film", genres: ["Drama"] }];
      },
      background: (m) => "bg-" + m.id,
    },
    localStorage: { getItem: () => null, setItem() {} },
    readCached: () => undefined,
    writeCached: () => {},
    artworkUrl: () => null, isImdb: (id) => /^tt/.test(id),
    metadataSource: { englishArtFits: () => false },
    art: { logo: () => null }, formatRuntime: () => "",
    fetch: async (url) => {
      if (url.includes("/find/tt1")) {
        await new Promise((r) => { releaseCall2Find = r; });
        return { ok: true, json: async () => ({ movie_results: [{ id: 101 }], tv_results: [] }) };
      }
      return { ok: true, json: async () => ({ posters: [POSTERS[101][0]] }) };
    },
  });
  const call1Promise = raceApi.billboard(); // gen 1 suspends in hero.load()
  await scaled.sleep(15);
  const res2 = await raceApi.billboard(); // gen 2 times out at 4 s -> publishes veraBillboardPending (gen 2)
  assert.equal(res2[0].poster, null);
  assert.equal(raceApi.veraBillboardPending && raceApi.veraBillboardPending.gen, 2);
  const later2Promise = raceApi.veraBillboardLater();
  // Now stale Call 1 finishes hero.load() and calls veraPosters([], 1) -> must NOT touch gen 2's pending!
  releaseHeroLoad1();
  await call1Promise;
  assert.equal(raceApi.veraBillboardPending && raceApi.veraBillboardPending.gen, 2, "stale Call 1 resuming after hero.load() preserves Call 2 pending");
  releaseCall2Find();
  const later2 = await later2Promise;
  assert.ok(later2 && later2.items && later2.items[0].poster === "https://image.tmdb.org/t/p/w1280/many.jpg", "Call 2 veraBillboardLater still delivers crisp poster");
});

const androidRoot = (process.env.VERA_ANDROID_BUILD || _veraRepoRoot);
test("Android phone wires veraBillboardLater through VERA_LISTS (filtering items), viewer-guards it in Stremio.kt, and preloads safely", { skip: !androidRoot }, async () => {
  const engine = readFileSync(join(androidRoot, "tv/app/src/main/assets/dxbi-engine.js"), "utf8");
  const stremio = readFileSync(join(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/Stremio.kt"), "utf8") + "\n" + readFileSync(join(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/PhoneUiSessionAdapter.kt"), "utf8");
  const card = readFileSync(join(androidRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/home/VeraBillboard.kt"), "utf8") + "\n" + readFileSync(join(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/home/VeraBillboardState.kt"), "utf8") + "\n" + readFileSync(join(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/home/VeraLogoPick.kt"), "utf8");
  const listsMatch = engine.match(/const VERA_LISTS = (\{[\s\S]*?\n  \});/);
  assert.ok(listsMatch, "dxbi-engine.js defines VERA_LISTS");
  const veraLists = runWithApiKeys(`(${listsMatch[1]})`);
  assert.equal(typeof veraLists["phone.veraBillboardLater"], "function", "VERA_LISTS handles phone.veraBillboardLater");
  const keepOnly = async (xs) => xs.filter((x) => !x.hidden);
  const filtered = await veraLists["phone.veraBillboardLater"]({ items: [{ id: "tt1" }, { id: "tt2", hidden: true }], done: false }, keepOnly);
  assert.deepEqual(JSON.parse(JSON.stringify(filtered)), { items: [{ id: "tt1" }], done: false }, "VERA_LISTS filters kids/hidden titles out of veraBillboardLater items");
  const waiting = await veraLists["phone.veraBillboardLater"]({ items: null, done: false }, keepOnly);
  assert.deepEqual(JSON.parse(JSON.stringify(waiting)), { items: null, done: false }, "VERA_LISTS preserves waiting { items: null, done: false }");
  assert.ok(stremio.includes('dx("phone.veraBillboardLater", veraViewer = who)'), "Stremio.kt viewer-guards veraBillboardLater");
  assert.ok(stremio.includes("if (it.length() > 0) veraBillboardLaterJob = launch {"), "Stremio.kt only launches veraBillboardLater when billboard succeeded with items and tracks it for cancellation");
  assert.ok(stremio.includes("VeraBillboard.warmPosters(app, fresh)"), "Stremio.kt preloads newly arrived posters before crossfading");
  assert.ok(card.includes("suspend fun warmPosters(") && card.includes("titles.take(2)"), "VeraBillboard.kt bounds warmPosters memory decode to first 2 titles");
  assert.ok(card.includes("ConcurrentHashMap.newKeySet<String>()"), "VeraBillboard.kt uses thread-safe fetched set across Main and Dispatchers.Default");
  assert.ok(card.includes("synchronized(prefsLock)"), "VeraBillboard.kt synchronizes SharedPreferences load/keep across threads");
  assert.ok(card.includes("remember(t.type, t.id, t.logo, picture, wide)"), "VeraBillboardTitle re-checks logo contrast when poster or orientation changes");
  assert.ok(card.includes("LaunchedEffect(next.id, next.poster, wide)"), "VeraBillboardCard re-enqueues next slide when its poster arrives late");
  // REV 86: profile-specific billboard upgrade + Home pull-down-to-refresh + AtomicLong/@Volatile guards
  assert.equal(typeof veraLists["phone.veraUpgradeBillboard"], "function", "VERA_LISTS filters phone.veraUpgradeBillboard through kids/hidden rules");
  const upFiltered = await veraLists["phone.veraUpgradeBillboard"]([{ id: "tt1" }, { id: "tt2", hidden: true }], keepOnly);
  assert.deepEqual(JSON.parse(JSON.stringify(upFiltered)), [{ id: "tt1" }]);
  assert.ok(stremio.includes('dx("phone.billboard", veraViewer = bWho)') && stremio.includes('putString("x.billboardViewer", bWho)') && stremio.includes('private fun veraOnViewerSwitch()') && stremio.includes('private fun veraUpgradeBillboard(who: String)') && stremio.includes('fun veraPullRefresh()') && stremio.includes('veraBillboardGen.get() != bGen') && stremio.includes('veraPullGen.get() == myPullGen') && stremio.includes('AtomicLong(0L)'), "Stremio.kt persists billboard viewer, clears immediately on switch, generation-guards billboard/pull refresh, and uses AtomicLong");
  const homeScreen = readFileSync(join(androidRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/HomeScreen.kt"), "utf8");
  assert.ok(homeScreen.includes("PullToRefreshBox(") && homeScreen.includes("stremio.veraPullRefresh()") && homeScreen.includes("padding(top = 92.dp)"), "HomeScreen wraps LazyColumn in Material3 PullToRefreshBox with top-layered indicator clear of TopBar");
  // REV 94: cold-start billboard resilience & fitted VeraBillboardPlaceholder (18dp VeraRadius.Hero per DESIGN.md §5)
  assert.ok(card.includes("fun VeraBillboardPlaceholder()") && card.includes("VeraBillboard.fit(inset)") && card.includes("RoundedCornerShape(VeraRadius.Hero)"), "VeraBillboard defines VeraBillboardPlaceholder with VeraBillboard.fit and VeraRadius.Hero");
  assert.ok(homeScreen.includes("veraBillboardReady") && homeScreen.includes("VeraBillboardPlaceholder()"), "HomeScreen gates empty billboard slot on veraBillboardReady and uses VeraBillboardPlaceholder");
  assert.ok(stremio.includes("veraBillboardReady") && stremio.includes("veraBillboardFetchJob") && stremio.includes('dx("phone.veraBillboardEnabled", veraViewer = bWho)') && stremio.includes("var veraBbDisabled = false") && stremio.includes("veraBbDisabled = true") && stremio.includes("if (veraBbDisabled || bChanged ||"), "Stremio.kt retries cold-start billboard independently of extrasJob, checks veraBillboardEnabled, and clears existing billboard when disabled");
  assert.ok(engine.includes("veraBillboardEnabled()") || source.includes("veraBillboardEnabled()"), "plugin exposes veraBillboardEnabled()");
  // REV 87 (Bundle A): full Android phone profile-isolation hardening
  assert.ok(
    stremio.includes('putString("x.cacheViewer"') &&
    stremio.includes("veraSwitchLock") &&
    stremio.includes("veraRefreshViewersNow()") &&
    stremio.includes("if (switched && veraBrowsingStarted) { loadHome(); veraReadAgain(viewer.value?.id) }") &&
    stremio.includes("CompletableDeferred") &&
    stremio.includes('dx("phone.layout", veraViewer = eWho)') &&
    stremio.includes('dx("phone.airing", veraViewer = eWho)') &&
    stremio.includes('dx("phone.veraAiringLater", veraViewer = eWho)') &&
    stremio.includes("VeraBillboard.onViewerSwitch()") &&
    stremio.includes("VeraSearchFocus.clear()") &&
    stremio.includes("fun veraNotifyViewerChanged()") &&
    stremio.includes("if (pass < 5) delay(2500)"),
    "Stremio.kt tags Home caches with x.cacheViewer, refreshes viewers before loadHome, runs profile switch on scope with Mutex, delays partial mood retries, guards refreshExtras, and clears singletons on switch",
  );
  const profileScreen = readFileSync(join(androidRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/ProfileScreen.kt"), "utf8");
  assert.ok(profileScreen.includes('onClick = { veraGate(onDownloads) }'), "ProfileScreen gates Downloads behind parental PIN");
  const savedKt = readFileSync(join(androidRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/library/VeraSaved.kt"), "utf8");
  assert.ok(savedKt.includes('"phone.veraDecide"') && savedKt.includes('put("viewer", who)') && savedKt.includes('"lastKids"'), "VeraSaved enforces Kids verdict including offline lastKids and stamps viewer onto offline download streams");
  const lookKt = readFileSync(join(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/shared/VeraLook.kt"), "utf8");
  assert.ok(lookKt.includes('"stremioTheme.$viewer"') && lookKt.includes('forViewer == "__unsettled__"'), "VeraLook stores stremioTheme per viewer without cross-profile fallback or unsettled ctx bleed");
  const searchKt = readFileSync(join(androidRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/search/VeraSearch.kt"), "utf8");
  const searchEngineKt = readFileSync(join(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/search/SearchSessionEngine.kt"), "utf8");
  const searchReducerKt = readFileSync(join(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/search/SearchSessionReducer.kt"), "utf8");
  assert.ok(searchKt.includes('stremio.veraCallForViewer(who, "phone.$method", *args)') && searchEngineKt.includes("SearchGridKept.syncKids(state.viewerId, kids)") && searchReducerKt.includes("action.kids != state.viewerKids || action.cacheFlipped"), "VeraSearch routes calls through veraCallForViewer with retry and invalidates kept grids on live kids toggle");
  const searchHomeKt = readFileSync(join(androidRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/search/VeraSearchHome.kt"), "utf8");
  const searchMemoryKt = readFileSync(join(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/search/VeraSearchMemory.kt"), "utf8");
  assert.ok(searchHomeKt.includes("val genresKey = remember(config, type)") && searchHomeKt.includes('answer.optBoolean("loading")') && searchMemoryKt.includes("fun clear()"), "VeraSearchHome fixes genres recomposition flicker, retries loading genres, and exposes VeraSearchFocus.clear()");
  const customiseKt = readFileSync(join(androidRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/home/VeraCustomiseHome.kt"), "utf8");
  assert.ok(customiseKt.includes("var dragStartViewer by remember(viewerId)") && customiseKt.includes("stremio.viewer.value?.id == startedFor"), "VeraCustomiseHome guards drag-and-drop against mid-drag viewer switch");
  const filmKt = readFileSync(join(androidRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/detail/VeraFilmPage.kt"), "utf8");
  assert.ok(filmKt.includes('remember(viewerId, viewerKids, title.type, title.id)') && filmKt.includes('stremio.veraMore(who, title.type, title.id)'), "VeraFilmPage keys More Like This by viewer & kids state and routes through native/AI veraMore");
  const libKt = readFileSync(join(androidRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/library/VeraLibrary.kt"), "utf8");
  assert.ok(libKt.includes("val savedFor = rememberSavedViewer(viewerId)") && libKt.includes("var query by rememberSaveable(savedFor)") && libKt.includes('veraCallForViewer(who, "phone.veraSearchPrefs", next)'), "VeraLibrary keys search/UI state by viewer and guards Search handoff");
});

test("REV 88: Android sign-out, multi-account cleanup, and VeraSaved account scoping", { skip: !androidRoot }, () => {
  const stremio = readFileSync(join(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/Stremio.kt"), "utf8") + "\n" + readFileSync(join(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/PhoneUiSessionAdapter.kt"), "utf8");
  const devicePlatform = readFileSync(join(androidRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/DevicePlatform.kt"), "utf8");
  assert.ok(
    stremio.includes("private fun veraClearAccountState(signingOut: Boolean)") &&
    stremio.includes("veraClearAccountState(signingOut = true)") &&
    stremio.includes("veraClearAccountState(signingOut = false)") &&
    stremio.includes("veraBrowsingStarted = false") &&
    stremio.includes("veraHomeStart = 0") &&
    stremio.includes('ctxState.value = JSONObject().put("signedIn", false)') &&
    stremio.includes('cache.edit().remove("ctx").apply()') &&
    stremio.includes("VeraSettingsMemory.clear()") &&
    stremio.includes("VeraMe.clear()") &&
    stremio.includes("VeraWelcome.reset()") &&
    stremio.includes("VeraLook.onSignOut()") &&
    stremio.includes("DevicePlatform.signedOut(app)") && devicePlatform.includes("VeraSaved.onSignOut(context)") && devicePlatform.includes("Cast.forget(context)") &&
    stremio.includes("VeraSearchMemory.clear()") &&
    stremio.includes("VeraRecent.clearAll(app)") &&
    stremio.includes("VeraLibraryPrefs.clearAll(app)") &&
    stremio.includes("VeraPlayerPrefs.clearAll(app)") &&
    stremio.includes("VeraLastArt.clearAll(app)") &&
    stremio.includes("veraClearPreviews()") &&
    stremio.includes("veraSeenAt.clear()") &&
    stremio.includes("engine.clearSideChannels()") &&
    stremio.includes("net.clearAccountCaches()"),
    "Stremio.veraClearAccountState wipes all account/viewer state, prefs, caches, side channels, and startup gates on sign-out and account switch"
  );
  assert.ok(
    stremio.includes('suspend fun veraSavedLink(saved: JSONObject, next: JSONArray, wait: Boolean = true, veraViewer: String? = null)') &&
    stremio.includes('if (veraViewer != null) args.put("viewer", veraViewer)'),
    "Stremio.veraSavedLink forwards viewer so dxbi-engine enforces veraProfileSettled()"
  );
  const playerPrefsKt = readFileSync(join(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/playback/VeraPlayerPrefs.kt"), "utf8");
  assert.ok(playerPrefsKt.includes('if (k.startsWith("v:")) ed.remove(k)'), "VeraPlayerPrefs.clearAll only removes v:-prefixed keys and preserves device-local VeraGestures");
  const engineJs = readFileSync(join(androidRoot, "tv/app/src/main/assets/dxbi-engine.js"), "utf8");
  assert.ok(engineJs.includes("window.__dxbi?.phone?.veraSignOut?.()") && engineJs.includes("window.__dxbi?.phone?.veraSignedIn?.()"), "dxbi-engine.js wires veraSignOut on signOut and veraSignedIn on UserAuthenticated");
  const previewsKt = readFileSync(join(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/VeraPreviews.kt"), "utf8");
  assert.ok(previewsKt.includes("internal fun veraClearPreviews() { previews.clear() }"), "VeraPreviews exposes veraClearPreviews");
  const savedKt = readFileSync(join(androidRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/library/VeraSaved.kt"), "utf8");
  assert.ok(
    savedKt.includes('fun onSignOut(context: Context)') &&
    savedKt.includes('replaying?.cancelled = true') &&
    savedKt.includes('putString("lastAccount", it)') &&
    savedKt.includes('.put("account", account ?: JSONObject.NULL)') &&
    savedKt.includes('val recAcct = rec.optString("account")') &&
    savedKt.includes('s.veraSavedLink(stream, JSONArray(), veraViewer = whose)'),
    "VeraSaved scopes offline replays by account, cancels active replay safely on sign-out, and enforces veraViewer on replay"
  );
  const lookKt = readFileSync(join(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/shared/VeraLook.kt"), "utf8");
  assert.ok(lookKt.includes("fun onSignOut()") && lookKt.includes('k.startsWith("mode.") || k.startsWith("stremioTheme.")'), "VeraLook.onSignOut wipes per-viewer theme keys while preserving device-local look prefs");
  const settingsMemoryKt = readFileSync(join(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/settings/VeraSettingsMemory.kt"), "utf8");
  assert.ok(settingsMemoryKt.includes("internal object VeraSettingsMemory") && settingsMemoryKt.includes("fun clear()"), "VeraSettingsMemory exposes clear() to wipe cached API keys in RAM");
});

const iosRoot = (process.env.VERA_IOS_BUILD || _veraRepoRoot) || (process.env.VERA_BUILD || _veraRepoRoot) || "";
const iosPatched = !!iosRoot && (() => { try { readFileSync(join(iosRoot, "ios/Dxbi/UI/Profiles/WhoIsWatchingView.swift")); return true; } catch { return false; } })();
const skipIos = !iosRoot || (!iosPatched && !(process.env.VERA_IOS_BUILD || _veraRepoRoot));
test("REV 90 (Bundle C): iOS/iPad switch cleanup, Kids gates, sign-out/sign-in hygiene, and per-viewer recent searches", { skip: skipIos }, () => {
  const stremio = readStremioSwift(iosRoot);
  assert.ok(!stremio.includes("nextAccount.signedIn"), "Account(data) is failable Account? and must be safely unwrapped");
  assert.ok(
    stremio.includes("let signedIn = nextAccount?.signedIn == true") &&
    stremio.includes("func veraTag(_ v: Viewer?) -> String?") &&
    stremio.includes("func veraOnViewerSwitch(to next: Viewer? = nil)") &&
    stremio.includes("func veraClearAccountState(signingOut: Bool)") &&
    stremio.includes("LibraryLane.clearCached(defaults: cache)") &&
    stremio.includes("LibraryChoice.clearAll(defaults: cache)") &&
    stremio.includes("TitleLane.clearEpisodePrefs(defaults: cache)") &&
    stremio.includes('cache.removeObject(forKey: "x.billboardSeconds")') &&
    stremio.includes("if veraBillboardViewer != nil && veraBillboardViewer == veraCacheViewer") &&
    stremio.includes("if !mapped.isEmpty || billboard.isEmpty || veraBillboardViewer != whoTag") &&
    stremio.includes('cache.set(whoTag, forKey: "x.cacheViewer")') &&
    stremio.includes('cache.set(whoTag, forKey: "x.billboardViewer")') &&
    stremio.includes('_ = await dx("phone.veraSignOut")') &&
    stremio.includes('_ = await dx("phone.veraSignedIn")') &&
    stremio.includes("veraSwitchDepth += 1") &&
    stremio.includes("if veraSigningOut { return }") &&
    stremio.includes("if switched { veraOnViewerSwitch(to: target) }") &&
    stremio.includes("if switched { await loadHome() }") &&
    stremio.includes('ask("get", ["field": "continue_watching_preview"])') &&
    stremio.includes("guard viewer?.kids == false else { return }"),
    "Stremio.swift safely unwraps Account?, updates viewer before loadHome, reloads continueWatching, guards switches/sign-out/Kids external player, and fixes Adult->Kids billboard leak"
  );
  const browse = readFileSync(join(iosRoot, "ios/Dxbi/UI/Search/SearchView.swift"), "utf8");
  const library = readFileSync(join(iosRoot, "ios/Dxbi/UI/Library/LibraryView.swift"), "utf8");
  assert.ok(
    browse.includes('private var recentKey: String? { guard let id = stremio.viewer?.id, !id.isEmpty else { return nil }; return "recentSearches.\\(id)" }') &&
    browse.includes('if old.tag != nil && old.tag != new.tag { query = ""; searched = "" }') &&
    library.includes('if stremio.veraMayOpenDownloads {\n                    NavigationLink(value: Route.downloads)') &&
    library.includes(".onChange(of: stremio.veraCacheViewer) { oldTag, newTag in") &&
    library.includes("stremio.syncLibraryViewer()") &&
    library.includes("stremio.loadLibraryAll()"),
    "Search and Library: isolates recent searches without anonymous bucket, gates Library Downloads on Kids/lock, and reloads Library on switch"
  );
  const app = readFileSync(join(iosRoot, "ios/Dxbi/App.swift"), "utf8");
  const gate = readFileSync(join(iosRoot, "ios/Dxbi/UI/Lumi/LaunchIntro.swift"), "utf8");
  assert.ok(
    app.includes(".onChange(of: stremio.veraSignOutSeq)") &&
    app.includes("stremio.veraSignOutSeq == seq, stremio.account?.signedIn == true") &&
    app.includes("guard !veraWhoAsked, count > 0 else { return }"),
    "App.swift resets veraWhoAsked on sign-out, guards async veraWho, and checks single PIN-locked profiles"
  );
  const account = readFileSync(join(iosRoot, "ios/Dxbi/UI/Profiles/ProfileView.swift"), "utf8");
  const playback = readFileSync(join(iosRoot, "ios/Dxbi/UI/Settings/PlaybackSettingsView.swift"), "utf8");
  assert.ok(
    account.includes("if stremio.viewer?.kids == false") &&
    !account.includes("stremio.account?.signedIn == true && stremio.viewer?.kids != true") &&
    account.includes('if stremio.account?.signedIn == true {\n                    if stremio.viewer?.kids == false {\n                        Button("Sign Out"') &&
    playback.includes('if stremio.viewer?.kids == false {\n                Section {\n                    Picker("Play videos in"'),
    "Profile hides adult-only Profile items, Sign Out (without falling into Sign In), and Playback external player/server on Kids profiles (fail-closed)"
  );
  const player = ["PlayerScreen", "PlayerSheets"].map((f) => readFileSync(join(iosRoot, `ios/Dxbi/Player/${f}.swift`), "utf8")).join("\n");
  assert.match(
    player,
    /if stremio\.viewer\?\.kids == false \{\n\s*sheetRow\(icon: "[^"]+", label: "Play in another app"[^\n]*\{\n\s*dismissSheet\(\)\n\s*stremio\.playExternally\(playback\)/,
    "The player's settings hide Play in another app on Kids (fail-closed)"
  );
  assert.equal(player.split("playExternally(").length - 1, 1, "the player has no other way to another app than the guarded row");
  const titleView = readFileSync(join(iosRoot, "ios/Dxbi/UI/Title/TitleView.swift"), "utf8");
  assert.ok(titleView.includes("if stremio.viewer?.kids == false, let pick = current?.picked"), "TitleView hides external player & download on Kids (fail-closed)");
  const streamsSheet = readFileSync(join(iosRoot, "ios/Dxbi/UI/Streams/StreamsSheet.swift"), "utf8");
  assert.ok(streamsSheet.includes("@Environment(Stremio.self) private var stremio") && streamsSheet.includes("if stremio.viewer?.kids == false"), "StreamsSheet hides external player & download on Kids (fail-closed)");
  const homeView = readFileSync(join(iosRoot, "ios/Dxbi/UI/Home/HomeView.swift"), "utf8");
  assert.ok(homeView.includes("if oldId != nil && oldId != newId { kind = nil; opened = nil; party = false }"), "HomeView resets filter chip and closes what is open on viewer switch");
  const who = readFileSync(join(iosRoot, "ios/Dxbi/UI/Profiles/WhoIsWatchingView.swift"), "utf8");
  assert.ok(who.includes("stremio.viewer?.kids == false { addTile }") && who.includes(".disabled(busy)"), "VeraWho hides addTile on Kids (fail-closed) and disables Done/addTile while busy");
  // REV 195 (ViewerSafetySpec items 1 and 6): Done only once loaded and the viewer in use isn't locked; Try Again and
  // Sign Out as the ways on; the startup check retries and fails closed (no answer shows the picker)
  assert.ok(
    who.includes("if loaded && !mustChoose {") && who.includes("if mustChoose || loadFailed {") &&
    who.includes("stremio.signOut()") && who.includes('Button("Try Again")') && !who.includes("if !mustChoose {"),
    "VeraWho keeps a locked viewer's picker open until loaded and chosen, with Try Again and Sign Out"
  );
  assert.ok(
    app.includes("while who == nil, tries < 3") &&
    app.includes('answered: who != nil,') && app.includes('show: who?.bool("show") == true,') && app.includes('mustChoose: who?.bool("mustChoose") == true,') &&
    app.includes("alreadyOpen: veraWhoClear,") && app.includes("veraWhoClear = !closes") &&
    // (the rule itself, tested in LumiLaunchTests.swift: once open, only a viewer who turns out to be locked closes the app)
    gate.includes("return !answered || show || mustChoose") && gate.includes("if alreadyOpen { return answered && mustChoose && sameViewer ? true : nil }"),
    "App.swift retries the startup check and shows the picker when it has no answer or the viewer in use is locked"
  );
  const models = readFileSync(join(iosRoot, "ios/Dxbi/Engine/Models.swift"), "utf8");
  assert.ok(models.includes("var kids: Bool = false"), "Models.swift Viewer carries kids flag");
});
