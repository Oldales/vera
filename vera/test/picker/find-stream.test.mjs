// A watch party's follow and Play Next's fallback (dxbi.plugin.js findStream): the host's exact file first, then a
// stand-in read and picked as Play does. Another episode, a trailer or another film never stands in.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import vm from "node:vm";
import { createPluginAdapter } from "../../bridge/plugin-adapter.js";
import { createRetryCloseController } from "../../bridge/playback/retry-close.js";
import { isAiredNext, nextLink } from "../../bridge/playback/payload.js";
import { veraPlayerLinkRoute, veraStreamMatchesVideo } from "../../picker/normalize.js";
import { adultCtx } from "../adult-globals.mjs";
import { readBuiltPlugin, sliceBetween } from "../repo.mjs";
import { findStreamDeps } from "../stream-globals.mjs";

const plugin = readBuiltPlugin();
const BAD = {
  id: "tt0903747", type: "series", name: "Breaking Bad", releaseInfo: "2008-2013", genres: ["Drama"],
  videos: [1, 2, 3, 4, 5].map((e) => ({ id: `tt0903747:1:${e}`, season: 1, episode: e, title: e === 2 ? "Cat's in the Bag..." : `Episode ${e}` })),
};
const ROCKY = { id: "tt0075148", type: "movie", name: "Rocky", releaseInfo: "1976", genres: ["Drama"] };
const E2 = "tt0903747:1:2";
const st = (file, extra = {}) => ({ name: "Addon\n1080p", description: file, url: `https://x.test/${file}`, behaviorHints: { filename: file }, deepLinks: { player: `#/player/${file}` }, ...extra });

async function find(meta, streams, hints = {}, { state = "Ready", settings = {}, videoId = meta === BAD ? E2 : meta.id, lookup = async () => null } = {}) {
  const model = {
    selected: { metaPath: { type: meta.type, id: meta.id }, streamPath: { id: videoId } },
    metaItem: { content: state === "Ready" ? { type: "Ready", content: meta } : { type: state } },
    streams: [{ addon: { transportUrl: "https://x.test/manifest.json", manifest: { name: "Addon" } }, content: { type: "Ready", content: streams } }],
  };
  const { streamHints } = vm.runInNewContext(`${sliceBetween(plugin, "    function streamHints(stream) {", "    const local = {")}\n({ streamHints })`);
  const fn = vm.runInNewContext(`${sliceBetween(plugin, "    async function findStream(", "\n    // -------")}\nfindStream`, {
    ...adultCtx({ veraAdultTitleLookup: lookup }), ...findStreamDeps({ streamHints, settings }), streamHints,
    navigate() {}, location: { hash: "" }, history: {}, window: {}, setTimeout, clearTimeout,
    core: () => ({ getState: async (name) => (name === "meta_details" ? model : null) }),
  });
  const r = await fn({ type: meta.type, metaId: meta.id, videoId, hints }, () => true, { timeoutMs: 1500 });
  return r && { file: r.link.replace("#/player/", ""), fallback: r.fallback, quality: r.quality };
}
const file = async (...a) => (await find(...a))?.file ?? null;
const GOOD = "Breaking.Bad.S01E02.1080p.WEB.mkv";
const HOST = { quality: "1080p", filename: "Host.File.mkv" };

describe("findStream's stand-in", () => {
  for (const wrong of ["Breaking.Bad.S01E05.1080p.WEB.mkv", "Breaking.Bad.Official.Trailer.1080p.mkv", "Breaking.Bad.S01E02.HDCAM.1080p.mkv", "Breaking.Bad.EP05.1080p.WEB.mkv", "Breaking.Bad.S01.Complete.1080p.WEB"]) {
    test(`${wrong} listed first: the episode's own copy`, async () => {
      assert.deepEqual(await find(BAD, [st(wrong), st(GOOD)], HOST), { file: GOOD, fallback: true, quality: "1080p" });
    });
  }
  test("only other episodes and clips: nothing", async () => {
    assert.equal(await find(BAD, [st("Breaking.Bad.S01E05.1080p.WEB.mkv"), st("Breaking.Bad.S01E02.Sample.mkv")], HOST), null);
  });
  test("a sequel never stands in for the film", async () => {
    assert.equal(await file(ROCKY, [st("Rocky.II.1080p.BluRay.mkv"), st("Rocky.1976.720p.BluRay.mkv", { name: "Addon\n720p" })], { quality: "1080p" }), "Rocky.1976.720p.BluRay.mkv");
  });
  test("the host's release group, then their quality", async () => {
    const low = st("Breaking.Bad.S01E02.720p.WEB.mkv", { name: "Addon\n720p" });
    assert.equal(await file(BAD, [st(GOOD), low], { quality: "720p" }), "Breaking.Bad.S01E02.720p.WEB.mkv");
    const group = st("Breaking.Bad.S01E02.720p.HDTV.mkv", { name: "Addon\n720p", behaviorHints: { filename: "Breaking.Bad.S01E02.720p.HDTV.mkv", bingeGroup: "g1" } });
    assert.equal(await file(BAD, [st(GOOD), low, group], { quality: "1080p", bingeGroup: "g1" }), "Breaking.Bad.S01E02.720p.HDTV.mkv");
    // (another episode in the host's group is no match)
    const other = st("Breaking.Bad.S01E03.1080p.mkv", { behaviorHints: { filename: "Breaking.Bad.S01E03.1080p.mkv", bingeGroup: "g1" } });
    assert.equal(await file(BAD, [other, st(GOOD)], { bingeGroup: "g1" }), GOOD);
  });
  test("the language heard before is weighed as Play weighs it: the same release in it, else the picker's own choice", async () => {
    const copy = (lang, res, group, rate = "") => {
      const name = `Breaking.Bad.S01E02.${lang}.${res}.WEB.x264-${group}.mkv`;
      return st(name, { name: `Addon\n${res}`, description: `${name}${rate}`, behaviorHints: { filename: name, bingeGroup: group } });
    };
    const name = (x) => x.behaviorHints.filename;
    const same = copy("FRENCH", "1080p", "AAA"), other = copy("FRENCH", "1080p", "BBB"), both = copy("FRENCH.ENGLISH", "1080p", "BBB"), english = copy("ENGLISH", "1080p", "AAA");
    const hints = { quality: "1080p", bingeGroup: "AAA", heard: "French" };
    // (the show's own language, English, is the viewer's too: a copy with both doesn't push out the same release in French)
    for (const list of [[same, both], [both, same]]) assert.equal(await file(BAD, list, hints), name(same));
    for (const list of [[same, other], [other, same]]) assert.equal(await file(BAD, list, hints), name(same));
    assert.equal(await file(BAD, [english, both], hints), name(both));
    assert.equal(await file(BAD, [english], hints), name(english));
    // (over the viewer's speed limit: not for its language)
    const slow = copy("ENGLISH", "1080p", "CCC", " 6 Mbps"), fast = copy("FRENCH", "1080p", "DDD", " 45 Mbps");
    assert.equal(await file(BAD, [fast, slow], hints, { settings: { veraMaxRate: "10" } }), name(slow));
  });
  test("within the viewer's own Highest quality to pick", async () => {
    const low = st("Breaking.Bad.S01E02.720p.WEB.mkv", { name: "Addon\n720p" });
    assert.equal(await file(BAD, [st(GOOD), low], HOST, { settings: { quickPlayQuality: "720" } }), "Breaking.Bad.S01E02.720p.WEB.mkv");
  });
  test("a title page that failed: the episode is still told by its number, with 18+ on", async (t) => {
    const prev = globalThis.veraSearch;
    globalThis.veraSearch = { allowAdult: () => true };
    t.after(() => { if (prev === undefined) delete globalThis.veraSearch; else globalThis.veraSearch = prev; });
    assert.equal(await file(BAD, [st("Breaking.Bad.S01E05.1080p.WEB.mkv"), st(GOOD)], HOST, { state: "Err" }), GOOD);
    assert.equal(await find(BAD, [st("Breaking.Bad.S01E05.1080p.WEB.mkv")], HOST, { state: "Err" }), null);
    // (season 2 episode 1 as the show's 8th: only the title's own list can tell, so it's looked up)
    const late = { state: "Err", videoId: "tt0903747:2:1", lookup: async () => BAD };
    const whole = Number(BAD.videos.filter((v) => v.season === 1).length) + 1;
    const named = (n) => `Breaking.Bad.S01E${String(n).padStart(2, "0")}.1080p.WEB.mkv`;
    assert.equal(await file(BAD, [st(named(1)), st(named(whole))], HOST, late), named(whole));
    assert.equal(await file(BAD, [st(named(1)), st(named(whole))], HOST, { ...late, lookup: async () => null }), null);
  });
});

describe("findStream's exact match", () => {
  test("the host's own file is right whatever its name, but not past the adult check", async () => {
    assert.deepEqual(await find(BAD, [st(GOOD), st("bb-odd-name-05.mkv")], { filename: "bb-odd-name-05.mkv" }).then((r) => [r.file, r.fallback]), ["bb-odd-name-05.mkv", false]);
    assert.equal(await file(BAD, [st("bb.XXX.mkv"), st(GOOD)], { filename: "bb.XXX.mkv" }), GOOD);
  });
});

describe("Play Next when findStream has nothing", () => {
  const verdictSrc = sliceBetween(plugin, "    veraLinkVerdict: async (link", "    veraIsKids:");
  const next = async (name, videoId = E2, meta = BAD, lookup = async () => assert.fail("nothing to look up")) => {
    const played = `#/player/${encodeURIComponent(name)}/a/b/series/${BAD.id}/${encodeURIComponent(videoId)}`;
    const dx = vm.runInNewContext(`({ ${verdictSrc} })`, {
      ...adultCtx({ veraPlayerLinkVerdict: async () => ({ verdict: "allow", st: st(name), meta }), veraAdultTitleLookup: lookup }),
      veraPlayerLinkRoute, veraStreamMatchesVideo, phoneStreams: null, veraLast: { isFailedRoute: () => false },
    });
    const win = { __dxbi: { veraLinkVerdict: dx.veraLinkVerdict, findStream: async () => null, streamHints: () => ({}) } };
    const { nextLinkFor } = createRetryCloseController({ api: { ...createPluginAdapter({ win }), viewer: { current: () => "A" } }, isPhone: true, nextLink, isAiredNext, win });
    const got = await nextLinkFor({ selected: { metaRequest: { path: { type: "series", id: BAD.id } }, stream: {} }, nextVideo: { id: videoId, released: "2020-01-01T00:00:00Z", deepLinks: { player: played } } });
    return got === played;
  };
  test("Stremio's own link plays only when its file is that episode's", async () => {
    assert.equal(await next(GOOD), true);
    assert.equal(await next("Breaking.Bad.S01E05.1080p.WEB.mkv"), false);
    assert.equal(await next("Breaking.Bad.S01E05.1080p.WEB.mkv", E2, null), false);
  });
  test("one numbered through the whole show plays with no details at hand: they're looked up", async () => {
    const whole = BAD.videos.filter((v) => v.season === 1).length + 1, name = `Breaking.Bad.S01E${String(whole).padStart(2, "0")}.mkv`;
    assert.equal(await next(name, "tt0903747:2:1", null, async () => BAD), true);
    assert.equal(await next(name, "tt0903747:2:1", null, async () => null), false);
    assert.equal(await next("Breaking.Bad.S01E02.mkv", "tt0903747:2:1", null, async () => BAD), false);
  });
});
