// Skip intro for anime on IMDb ids (vera/patch.mjs section 18): the plugin's own skip lookup (skip.fetchSegments)
// with TheIntroDB, arm.haglund.dev, Jikan and AniSkip answered here (no network). Answers are shaped like the
// real ones fetched on 2026-11-15 (Jujutsu Kaisen S2 had nothing on TheIntroDB; ARM maps its TVDB seasons).
//   VERA_BUILD=<dx.bi checkout after vera/patch.mjs> node --test "vera/test/*.test.mjs"
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { createScaledClock, repoRoot as _veraRepoRoot } from "../repo.mjs";

const root = (process.env.VERA_BUILD || _veraRepoRoot) ? resolve((process.env.VERA_BUILD || _veraRepoRoot)) : null;
const source = root && existsSync(join(root, "dxbi.plugin.js")) ? readFileSync(join(root, "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n") : "";
const skip = !root ? "VERA_BUILD not set" : !source.includes("async veraAnime(media, out)") ? "this build has no Vera anime skip times (see vera-report.txt)" : false;

const JJK = "tt12343534", AOT = "tt2560140", RICK = "tt2861424", ONE = "tt9900001", TWO = "tt9900002";
const NARUTO = "tt0409591", PIECE = "tt0388629", BLEACH = "tt0434665";
const ARM = {
  [ONE]: [[60001, undefined]], // (one MyAnimeList entry, no TVDB season on it)
  [TWO]: [[60002, undefined], [60003, undefined]],
  // (recorded 2027-01-01: the long ones are filed without a season, their specials under 0)
  [NARUTO]: [[20, null, "TV"], [7367, 0, "SPECIAL"], [1074, 0, "OVA"]],
  [PIECE]: [[21, null, "TV"], [459, 0, "MOVIE"]],
  [BLEACH]: [[269, null, "TV"], [41467, 17, "TV"]],
  [JJK]: [[40748, 1], [51009, 2], [57658, 3]],
  [AOT]: [[16498, 1], [18397, 0], [25777, 2], [35760, 3], [38524, 3], [40028, 4], [48583, 4], [51535, 4]],
};
const EPISODES = { 35760: 12, 38524: 10, 40028: 16, 48583: 12 }; // 51535: still airing, no count
// Cinemeta's seasons, and how many of the episodes are out
const SHOWN = {
  [NARUTO]: [[35, 48, 48, 48, 41]],
  [PIECE]: [[1154, 30], 1179],
  [BLEACH]: [[20, 21, 22, 28, 18, 22, 20, 16, 22, 16, 7, 17, 36, 51, 26, 24, 13]],
};
const ANILIST = { 20: [220, null], 21: [null, 1181], 269: [366, null] };
const INTRODB = {
  [`${JJK}:2:4`]: null, // nothing
  [`${RICK}:3:1`]: { intro: [{ start_ms: 82000, end_ms: 113000 }], credits: [{ start_ms: 1337000, end_ms: 1367000 }] },
  [`${AOT}:3:15`]: { credits: [{ start_ms: 1400000, end_ms: null }] }, // credits only
  [`${JJK}:2:5`]: { intro: [{ start_ms: 140000, end_ms: 230000 }] }, // intro only
};
const ANISKIP = {
  "51009/4": [["op", 140, 230], ["ed", 1290, 1380]],
  "51009/5": [["op", 140, 230], ["ed", 1295, 1385]],
  "38524/3": [["op", 60, 150], ["ed", 1320, 1410]],
  "51535/3": [["op", 30, 120]],
  "35760/15": [["op", 999, 1080]], // (part one has 12: a guess past its end would land here)
  "60001/3": [["op", 50, 140], ["ed", 1300, 1390]],
  "60002/3": [["op", 1, 90]],
  "20/36": [["op", 20, 110]],
  "21/1182": [["op", 30, 120]],
  "269/64": [["op", 40, 130]],
};

// (per host: how long it takes to answer, or that it can't be reached, or answers busy)
function plugin({ delay = {}, down = [], busy = [], clock = createScaledClock(10) } = {}) {
  const calls = [];
  const cache = new Map();
  const fetch = async (url, init) => {
    const u = new URL(String(url));
    calls.push(u.host);
    if (down.includes(u.host)) throw new TypeError("fetch failed");
    if (delay[u.host]) await clock.sleep(delay[u.host]);
    const json = (status, body) => new Response(status === 200 ? JSON.stringify(body) : "", { status });
    if (busy.includes(u.host)) return json(429);
    if (u.host === "api.theintrodb.org") {
      const key = `${u.searchParams.get("imdb_id")}:${u.searchParams.get("season")}:${u.searchParams.get("episode")}`;
      return INTRODB[key] ? json(200, INTRODB[key]) : json(404);
    }
    if (u.host === "arm.haglund.dev") {
      const id = u.searchParams.get("id");
      return ARM[id] ? json(200, ARM[id].map(([mal, s, media]) => ({ myanimelist: mal, "thetvdb-season": s, media, imdb: id }))) : json(404);
    }
    if (u.host === "v3-cinemeta.strem.io") {
      const [sizes, aired = Infinity] = SHOWN[u.pathname.match(/tt\d+/)[0]] || [[]];
      let n = 0;
      const videos = sizes.flatMap((size, i) => Array.from({ length: size }, (_, e) => ({ season: i + 1, episode: e + 1, released: ++n <= aired ? "2005-01-01T00:00:00.000Z" : "2999-01-01T00:00:00.000Z" })));
      return json(200, { meta: { videos: videos.reverse() } });
    }
    if (u.host === "graphql.anilist.co") {
      const { ids } = JSON.parse(init.body).variables;
      return json(200, { data: { Page: { media: ids.filter((id) => ANILIST[id]).map((id) => ({ idMal: id, episodes: ANILIST[id][0], nextAiringEpisode: ANILIST[id][1] && { episode: ANILIST[id][1] } })) } } });
    }
    if (u.host === "api.jikan.moe") {
      const mal = u.pathname.split("/").pop();
      return json(200, { data: { episodes: EPISODES[mal] ?? null } });
    }
    if (u.host === "api.aniskip.com") {
      const [, , , mal, ep] = u.pathname.split("/");
      const r = ANISKIP[`${mal}/${ep}`];
      return r ? json(200, { results: r.map(([t, a, b]) => ({ skipType: t, interval: { startTime: a, endTime: b } })) }) : json(404);
    }
    throw new Error(`the test reached the network: ${url}`);
  };
  const ctx = {
    fetch, Response, Error, URL, AbortSignal, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, JSON, Object, Array, Map, Set, Date: clock.Date, Number, String, Math, Promise, RegExp, parseInt, encodeURIComponent,
    settings: { skipButtons: true }, currentRoute: () => "board", log() {}, core: () => ({}),
    readCached: (k) => (cache.has(k) ? cache.get(k) : undefined), writeCached: (k, v) => cache.set(k, v),
    document: { querySelector: () => null },
  };
  const a = source.indexOf("  const skip = {"), b = source.indexOf("\n  };\n", a);
  assert.ok(a > 0 && b > a, "dx.bi changed its plugin: skip not found");
  const s = vm.runInNewContext(`${source.slice(a, b)}\n  };\nskip`, ctx);
  return { skip: s, calls, cache, clock };
}
// (arrays made in the vm context compare as plain ones once copied out)
const show = (segs) => [...segs].map((x) => `${x.type} ${Math.round(x.start)}-${x.end == null ? "end" : Math.round(x.end)}`);
const series = (metaId, s, e) => ({ type: "series", metaId, videoId: `${metaId}:${s}:${e}` });

describe("Skip intro for anime on IMDb ids (patch section 18)", { skip }, () => {
  test("Jujutsu Kaisen S2E4: nothing on TheIntroDB, AniSkip's times for MAL 51009 episode 4", async () => {
    const { skip: s } = plugin();
    assert.deepEqual(show(await s.fetchSegments(series(JJK, 2, 4))), ["intro 140-230", "credits 1290-1380"]);
  });
  test("Attack on Titan S3E15: the season's second part (12 episodes in part one), only the intro TheIntroDB lacked", async () => {
    const { skip: s } = plugin();
    assert.deepEqual(show(await s.fetchSegments(series(AOT, 3, 15))), ["credits 1400-end", "intro 60-150"]);
  });
  test("a part still airing (no episode count) takes the rest of the season", async () => {
    const { skip: s } = plugin();
    // S4: 16 + 12 counted, episode 31 is the third of the last part
    assert.deepEqual(show(await s.fetchSegments(series(AOT, 4, 31))), ["intro 30-120"]);
  });
  test("a part with no episode count before the last: nothing rather than another episode's times", async () => {
    const { skip: s } = plugin();
    const saved = EPISODES[35760];
    delete EPISODES[35760];
    try {
      assert.deepEqual(show(await s.fetchSegments(series(AOT, 3, 15))), ["credits 1400-end"]);
    } finally {
      EPISODES[35760] = saved;
    }
  });
  test("a show TheIntroDB has both for (Rick and Morty) asks nobody else", async () => {
    const { skip: s, calls } = plugin();
    assert.deepEqual(show(await s.fetchSegments(series(RICK, 3, 1))), ["intro 82-113", "credits 1337-1367"]);
    assert.deepEqual([...calls], ["api.theintrodb.org"]);
  });
  test("TheIntroDB can't be reached: AniSkip's times all the same", async () => {
    const { skip: s } = plugin({ down: ["api.theintrodb.org"] });
    assert.deepEqual(show(await s.fetchSegments(series(JJK, 2, 4))), ["intro 140-230", "credits 1290-1380"]);
  });
  test("a slow anime lookup: TheIntroDB's intro in time for the player, AniSkip's credits kept for next time", async () => {
    const { skip: s, clock } = plugin({ delay: { "arm.haglund.dev": 3500 } });
    const t0 = clock.now();
    const segs = await s.fetchSegments(series(JJK, 2, 5));
    const took = clock.now() - t0;
    assert.deepEqual(show(segs), ["intro 140-230"]);
    assert.ok(took < 3500, `answered in ${took} ms: under the player's 4 s with TheIntroDB's time`);
    await clock.sleep(1500);
    assert.deepEqual(show(s.cache.get(`${JJK}:2:5`) || []), ["intro 140-230", "credits 1295-1385"], "the late answer is kept");
  });
  test("TheIntroDB slow too: 3 s in all, so the player (4 s) still gets the intro", async () => {
    const { skip: s, clock } = plugin({ delay: { "api.theintrodb.org": 2000, "arm.haglund.dev": 3500 } });
    const t0 = clock.now();
    const segs = await s.fetchSegments(series(JJK, 2, 5));
    const took = clock.now() - t0;
    assert.deepEqual(show(segs), ["intro 140-230"]);
    assert.ok(took >= 2000 && took < 3500, `answered in ${took} ms`);
  });
  test("REV 131: { async: true } (the TV's and iPad's late times) waits for AniSkip's whole answer, past 3 s", async () => {
    const { skip: s, clock } = plugin({ delay: { "arm.haglund.dev": 3500 } });
    const t0 = clock.now();
    const segs = await s.fetchSegments(series(JJK, 2, 5), { async: true });
    assert.deepEqual(show(segs), ["intro 140-230", "credits 1295-1385"]);
    assert.ok(clock.now() - t0 >= 3500);
  });
  test("REV 131: one MyAnimeList entry with no TVDB season is the show's season 1, never another season's", async () => {
    const { skip: s, cache } = plugin();
    assert.deepEqual(show(await s.fetchSegments(series(ONE, 1, 3))), ["intro 50-140", "credits 1300-1390"]);
    assert.ok(cache.has(`veramal3:${ONE}`), "kept under the new key");
    assert.ok(!cache.has(`veramal2:${ONE}`));
    assert.deepEqual(show(await s.fetchSegments(series(ONE, 2, 3))), [], "season 2 isn't guessed");
    assert.deepEqual(show(await s.fetchSegments(series(TWO, 1, 3))), [], "two entries without seasons: no guess");
  });
  test("a season inside an entry that runs on: the episode's number there (SkipNumberSpec.lean)", async () => {
    const { skip: s, cache, calls } = plugin();
    assert.deepEqual(show(await s.fetchSegments(series(NARUTO, 2, 1))), ["intro 20-110"], "Naruto S2 E1 is episode 36");
    const asked = calls.filter((h) => h === "graphql.anilist.co").length;
    await s.fetchSegments(series(NARUTO, 2, 2));
    assert.equal(calls.filter((h) => h === "graphql.anilist.co").length, asked, "its count is kept");
    assert.deepEqual(show(await s.fetchSegments(series(BLEACH, 4, 1))), ["intro 40-130"], "counted up to season 17, which has its own");
    assert.deepEqual(show(await s.fetchSegments(series(PIECE, 2, 28))), ["intro 30-120"], "still airing, a little ahead");
    assert.deepEqual({ ...(await s.veraMal(NARUTO, 5, 41)) }, { id: 20, episode: 220 });
    assert.equal(await s.veraMal(NARUTO, 5, 42), null, "no such episode");
    assert.equal(await s.veraMal(PIECE, 2, 29), null, "too far ahead");
    SHOWN[NARUTO][0][4]++;
    try {
      assert.equal(await s.veraMal(NARUTO, 2, 1), null, "one episode more than the entry has: no guess");
    } finally {
      SHOWN[NARUTO][0][4]--;
    }
    assert.ok(cache.size);
  });
  test("while a show airs, its planned total matching by chance settles nothing", async () => {
    const { skip: s } = plugin();
    const was = [SHOWN[NARUTO], ANILIST[20]];
    try {
      [SHOWN[NARUTO], ANILIST[20]] = [[[12, 12], 14], [24, 11]];
      assert.equal(await s.veraMal(NARUTO, 2, 1), null, "14 out here, 10 there");
    } finally {
      [SHOWN[NARUTO], ANILIST[20]] = was;
    }
  });
  test("a count that can't be had isn't kept as nothing found", async () => {
    // (TheIntroDB answering "nothing" doesn't settle it: which episode it is isn't known)
    for (const host of ["arm.haglund.dev", "v3-cinemeta.strem.io", "graphql.anilist.co"]) {
      const p = plugin({ busy: [host] });
      assert.equal((await p.skip.veraFetch(series(NARUTO, 2, 2))).keep, false, host);
    }
    for (const host of ["v3-cinemeta.strem.io", "graphql.anilist.co"]) {
      const p = plugin({ down: ["api.theintrodb.org"], busy: [host] });
      const got = await p.skip.veraFetch(series(NARUTO, 2, 1));
      assert.equal(got.keep, false, host);
    }
  });
  test("REV 131: nothing found because no source could be reached isn't kept; nothing found from answers is", async () => {
    let p = plugin({ down: ["api.theintrodb.org", "arm.haglund.dev"] });
    let media = series(JJK, 2, 4);
    assert.deepEqual(show(await p.skip.fetchSegments(media)), [], "still an empty list, never null");
    assert.equal(media.veraTransient, true);
    let got = await p.skip.veraFetch(series(JJK, 2, 4));
    assert.deepEqual(show(got.segs), []);
    assert.equal(got.keep, false);
    // (busy counts as unreachable)
    p = plugin({ busy: ["api.theintrodb.org", "arm.haglund.dev"] });
    got = await p.skip.veraFetch(series(JJK, 2, 4));
    assert.equal(got.keep, false);
    assert.equal(p.cache.has(`veramal3:${JJK}`), false, "ARM busy isn't kept as \"not anime\"");
    // (TheIntroDB down and AniSkip, the one with the times, busy: ARM's mapping alone isn't an answer, not kept)
    p = plugin({ down: ["api.theintrodb.org"], busy: ["api.aniskip.com"] });
    got = await p.skip.veraFetch(series(JJK, 2, 4));
    assert.equal(got.keep, false);
    // (TheIntroDB answered nothing and AniSkip was busy: TheIntroDB's answer is kept)
    p = plugin({ busy: ["api.aniskip.com"] });
    got = await p.skip.veraFetch(series(JJK, 2, 4));
    assert.equal(got.keep, true);
    // (a film with TheIntroDB unreachable: its only source)
    p = plugin({ down: ["api.theintrodb.org"] });
    got = await p.skip.veraFetch({ type: "movie", metaId: "tt0000002", videoId: "tt0000002" });
    assert.equal(got.keep, false);
    // (sources that answered "nothing": kept)
    p = plugin();
    media = series("tt0000001", 1, 1);
    got = await p.skip.veraFetch(media);
    assert.deepEqual(show(got.segs), []);
    assert.equal(got.keep, true);
    // (some found, the rest unreachable: kept)
    p = plugin({ down: ["api.theintrodb.org"] });
    got = await p.skip.veraFetch(series(JJK, 2, 4));
    assert.deepEqual(show(got.segs), ["intro 140-230", "credits 1290-1380"]);
    assert.equal(got.keep, true);
  });
  test("not anime (no MAL entry) and films: as before", async () => {
    const { skip: s } = plugin();
    assert.deepEqual(show(await s.fetchSegments(series("tt0000001", 1, 1))), []);
    assert.deepEqual(show(await s.fetchSegments({ type: "movie", metaId: "tt0000002", videoId: "tt0000002" })), []);
  });
});
