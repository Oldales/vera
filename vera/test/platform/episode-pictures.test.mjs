// Episode pictures Cinemeta lacks (vera/patch.mjs section 21): the plugin's veraPictures run on Stremio's
// meta_details and player states, with pictures that load or not, and other addons answered here (no
// network). Shaped like what Cinemeta and AIOMetadata answered on 2026-11-15 (Jujutsu Kaisen S2 on: 404).
//   VERA_BUILD=<dx.bi checkout after vera/patch.mjs> node --test "vera/test/*.test.mjs"
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { veraAdultTitleMarked } from "../../core/adult-safety.js";
import { repoRoot as _veraRepoRoot } from "../repo.mjs";

const root = (process.env.VERA_BUILD || _veraRepoRoot) ? resolve((process.env.VERA_BUILD || _veraRepoRoot)) : null;
const source = root && existsSync(join(root, "dxbi.plugin.js")) ? readFileSync(join(root, "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n") : "";
const skip = !root ? "VERA_BUILD not set" : !source.includes("const veraPictures = {") ? "this build has no Vera episode pictures (see vera-report.txt)" : false;

const JJK = "tt12343534";
const metahub = (s, e) => `https://episodes.metahub.space/${JJK}/${s}/${e}/w780.jpg`;
const tvdb = (s, e) => `https://artworks.thetvdb.com/banners/v4/episode/${s}${e}/screencap/x.jpg`;
const other1 = (s, e) => `https://other.example/pics/${s}/${e}.jpg`;
const SEASONS = { 1: 24, 2: 23, 3: 12 };

function videosOf(id, seasons, pic) {
  const videos = [];
  for (const [s, n] of Object.entries(seasons)) for (let e = 1; e <= n; e++) videos.push({ id: `${id}:${s}:${e}`, season: +s, episode: e, thumbnail: pic(s, e) });
  return videos;
}
// the title page's state, and the player's (its metaItem is the Ready loadable itself)
const page = (id = JJK, type = "series", seasons = SEASONS) => ({ metaItem: { addon: { manifest: { id: "com.linvo.cinemeta" } }, content: { type: "Ready", content: { id, type, videos: videosOf(id, seasons, metahub) } } } });
const player = (id = JJK) => ({ metaItem: { type: "Ready", content: { id, type: "series", videos: videosOf(id, SEASONS, metahub) } } });
const videosIn = (s) => (s.metaItem.content.content || s.metaItem.content).videos;

const meta = (id, base, resources = [{ name: "meta", types: ["movie", "series"], idPrefixes: ["tt", "kitsu"] }]) => ({ transportUrl: `${base}/manifest.json`, manifest: { id, resources, types: ["movie", "series"] } });
const AIOM = meta("aio-metadata", "https://aiometadata.example/abc");
const CINEMETA = { transportUrl: "https://v3-cinemeta.strem.io/manifest.json", manifest: { id: "com.linvo.cinemeta", resources: ["catalog", "meta"], types: ["movie", "series"], idPrefixes: ["tt"] } };
const STREAMS = { transportUrl: "https://streams.example/manifest.json", manifest: { id: "streams", resources: ["stream"], types: ["series"] } };

// answers: addon base -> { seasons, pic } | "down"; broken: seasons whose Cinemeta pictures fail; slow: never answer
function plugin({ addons = [CINEMETA, STREAMS, AIOM], answers = { "https://aiometadata.example/abc": { seasons: SEASONS, pic: tvdb } }, broken = [2, 3], slow = [] } = {}) {
  const calls = [], redraws = [];
  class Image {
    set src(url) {
      const s = +String(url).split("/")[4];
      if (slow.includes(s)) return;
      setTimeout(() => (broken.includes(s) ? this.onerror() : this.onload()), 5);
    }
  }
  const fetch = async (url) => {
    calls.push(String(url));
    const u = new URL(String(url));
    const base = Object.keys(answers).find((b) => String(url).startsWith(b + "/meta/series/"));
    if (!base) throw new Error(`the test reached the network: ${url}`);
    if (answers[base] === "down") throw new TypeError("fetch failed");
    const { seasons, pic } = answers[base];
    return new Response(JSON.stringify({ meta: { id: JJK, videos: videosOf(JJK, seasons, pic) } }), { status: 200 });
  };
  const ctx = {
    veraAdultTitleMarked,
    fetch, Response, URL, AbortSignal, clearTimeout, JSON, Object, Array, Map, Set, Promise, String, encodeURIComponent, Image,
    setTimeout: (f, ms) => setTimeout(f, ms === 10000 ? 40 : ms), // (the 10 s picture check, shortened)
    log() {}, core: () => ({ getState: async (m) => (m === "ctx" ? { profile: { addons } } : null) }),
    window: { onCoreEvent: (e) => redraws.push(e) },
  };
  const u0 = source.indexOf("    url(addon, resource, type, id) {"), u1 = source.indexOf("\n    },\n", u0);
  const a = source.indexOf("  const veraPictures = {"), b = source.indexOf("\n  };\n", a);
  assert.ok(u0 > 0 && u1 > u0, "metadataSource.url not found");
  assert.ok(a > 0 && b > a, "veraPictures not found");
  const p = vm.runInNewContext(`const metadataSource = {\n${source.slice(u0, u1)}\n    },\n  };\n${source.slice(a, b)}\n  };\nveraPictures`, ctx);
  return { p, calls, redraws };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Waits for what the plugin is doing, not a fixed time: a busy CI runner can take far longer than this PC
// (a fixed 330 ms failed the 2.38.127 build once). Gives up after 5 s, and the asserts then say what's missing.
async function until(ok, ms = 5000) {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await wait(10);
}
const settled = (p) => ![...p.seasons.values()].includes("checking") && ![...p.others.values()].includes("pending");
// show it, let the checks and the other addons answer, show it again (as the redraw makes the app do)
async function shown(p, make = page) {
  p.fix(make === player ? "player" : "meta_details", make());
  await until(() => settled(p));
  p.fix(make === player ? "player" : "meta_details", make());
  await until(() => settled(p));
  const s = make();
  p.fix(make === player ? "player" : "meta_details", s);
  return videosIn(s);
}
const pic = (videos, s, e) => videos.find((v) => v.season === s && v.episode === e).thumbnail;

describe("Episode pictures Cinemeta lacks (patch section 21)", { skip }, () => {
  test("Jujutsu Kaisen: seasons 2 and 3 take AIOMetadata's pictures; season 1 keeps Cinemeta's", async () => {
    const { p, calls, redraws } = plugin();
    const v = await shown(p);
    assert.equal(pic(v, 1, 5), metahub(1, 5));
    assert.equal(pic(v, 2, 1), tvdb(2, 1));
    assert.equal(pic(v, 2, 23), tvdb(2, 23));
    assert.equal(pic(v, 3, 12), tvdb(3, 12));
    assert.deepEqual(calls, [`https://aiometadata.example/abc/meta/series/${JJK}.json`], "one request, to the addon that has meta (not Cinemeta, not a stream addon)");
    await until(() => redraws.length >= 1); // (the redraw waits 200 ms for more answers)
    assert.ok(redraws.length >= 1 && redraws.every((e) => e.name === "NewState"), "the screens read it again");
  });
  test("the player's state (Ready<meta> itself) gets them too", async () => {
    const { p } = plugin();
    const v = await shown(p, player);
    assert.equal(pic(v, 2, 4), tvdb(2, 4));
    assert.equal(pic(v, 1, 4), metahub(1, 4));
  });
  test("an addon with only season 1's pictures doesn't stop the next one from giving season 2's", async () => {
    const PARTIAL = meta("partial", "https://other.example/x");
    const { p, calls } = plugin({
      addons: [CINEMETA, PARTIAL, AIOM],
      answers: { "https://other.example/x": { seasons: { 1: 24 }, pic: other1 }, "https://aiometadata.example/abc": { seasons: SEASONS, pic: tvdb } },
    });
    const v = await shown(p);
    assert.equal(pic(v, 2, 1), tvdb(2, 1));
    assert.equal(calls.length, 2);
  });
  test("an addon with only some of a season's pictures: the rest come from the next one", async () => {
    const SPARSE = meta("sparse", "https://other.example/y");
    const { p } = plugin({
      addons: [CINEMETA, SPARSE, AIOM],
      answers: { "https://other.example/y": { seasons: SEASONS, pic: (s, e) => (+e === 1 ? other1(s, e) : null) }, "https://aiometadata.example/abc": { seasons: SEASONS, pic: tvdb } },
    });
    const v = await shown(p);
    assert.equal(pic(v, 2, 1), other1(2, 1));
    assert.equal(pic(v, 2, 2), tvdb(2, 2));
    assert.equal(pic(v, 2, 23), tvdb(2, 23));
  });
  test("a season the other addon numbers differently keeps Cinemeta's (no wrong pictures)", async () => {
    const { p } = plugin({ answers: { "https://aiometadata.example/abc": { seasons: { 1: 24, 2: 20, 3: 12 }, pic: tvdb } } });
    const v = await shown(p);
    assert.equal(pic(v, 2, 1), metahub(2, 1));
    assert.equal(pic(v, 3, 1), tvdb(3, 1));
  });
  test("an addon link with a query (a key) keeps it, with the resource in the path", async () => {
    const KEYED = { transportUrl: "https://keyed.example/cfg/manifest.json?token=abc", manifest: AIOM.manifest };
    const { p, calls } = plugin({ addons: [CINEMETA, KEYED], answers: { "https://keyed.example/cfg": { seasons: SEASONS, pic: tvdb } } });
    await shown(p);
    assert.deepEqual(calls, [`https://keyed.example/cfg/meta/series/${JJK}.json?token=abc`]);
  });
  test("a picture check that takes over 10 s is done again the next time, not taken as fine", async () => {
    const { p, calls } = plugin({ slow: [2] });
    p.fix("meta_details", page());
    await until(() => settled(p)); // (the 10 s wait is 40 ms here)
    assert.equal(p.seasons.has(`${JJK}:2`), false, "season 2 isn't settled as fine");
    assert.equal(p.seasons.get(`${JJK}:1`), "ok");
    assert.equal(p.seasons.get(`${JJK}:3`), "broken");
    p.fix("meta_details", page());
    assert.equal(p.seasons.get(`${JJK}:2`), "checking", "checked again");
    await wait(20);
    assert.ok(calls.length <= 1);
  });
  test("every season loads: no other addon is asked", async () => {
    const { p, calls } = plugin();
    const v = await shown(p, () => page(JJK, "series", { 1: 24 }));
    assert.equal(pic(v, 1, 1), metahub(1, 1));
    assert.deepEqual(calls, []);
  });
  test("the other addon can't be reached: Cinemeta's stay, nothing breaks, it isn't asked again", async () => {
    const { p, calls } = plugin({ answers: { "https://aiometadata.example/abc": "down" } });
    const v = await shown(p);
    assert.equal(pic(v, 2, 1), metahub(2, 1));
    await shown(p);
    assert.equal(calls.length, 1);
  });
  test("films, other ids and other models are left alone", async () => {
    const { p, calls } = plugin();
    for (const s of [page(JJK, "movie"), page("kitsu:42", "series")]) {
      p.fix("meta_details", s);
      assert.ok(videosIn(s).every((v) => v.thumbnail.startsWith("https://episodes.metahub.space/")));
    }
    p.fix("library", { metaItem: null });
    await wait(80);
    assert.equal(p.seasons.size, 0);
    assert.deepEqual(calls, []);
  });
});
