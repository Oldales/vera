// Direct ES module tests for the unified deep Stream Picker & Route-Health Pipeline
// (vera/core/episodes.js, vera/picker/{core,normalize,route-health,aliases,stream-check,index}.js).
// Exercises all core logic and injected adapter seams directly with zero vm/source slicing.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  veraOut, veraNextUp, veraFirstOut, veraNextCardWindowSec, veraNextTriggerSec, veraSameFile,
} from "../../core/episodes.js";
import {
  veraFold, isUsableStream, veraRate, veraRuntimeSec, veraClipOf, veraRateInfo, veraExtra,
  veraDesiredLangs, veraTraitsOf, createStreamPicker, veraPick,
} from "../../picker/core.js";
import {
  veraEpTags, veraSeparateEps, veraIsMultiEp, veraRawFragUnsafe, veraTokenLike,
  veraOnlyThisEpisode, veraStreamMatchesVideo, veraNormalizeStreams,
} from "../../picker/normalize.js";
import { createRouteHealth, createLinkProber } from "../../picker/route-health.js";
import { detectStreamAliasLangs, createEpisodeAliases } from "../../picker/aliases.js";
import { createStreamCheck } from "../../picker/stream-check.js";
import { createStreamPipeline } from "../../picker/index.js";

function makeMemoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function makeKvStore() {
  const map = new Map();
  return {
    map,
    get: (k, def) => (map.has(k) ? map.get(k) : def),
    set: (k, v) => map.set(k, v),
  };
}

function makeStream(file, d = {}, { url = "https://cdn.example/video.mkv", link = "#/player/1", addon = "Addon", infoHash = null, bingeGroup = null, torrent = false, fileIdx } = {}) {
  const st = {
    name: d.instant ? `[RD+] ${addon}` : addon,
    description: file,
    ...(torrent ? { infoHash: infoHash || "ih-default", ...(fileIdx !== undefined ? { fileIdx } : {}) } : { url }),
    behaviorHints: { filename: file, ...(bingeGroup ? { bingeGroup } : {}) },
    deepLinks: { player: link },
  };
  return {
    st,
    addon,
    torrent,
    hint: { filename: file, infoHash: infoHash || (torrent ? st.infoHash : null), bingeGroup },
    d: {
      res: 1080, instant: true, pending: false, clip: false, source: "WEB",
      hdr: false, dv: false, lesser: false, rate: 10, rateEst: false, size: 4e9,
      seeds: 20, langs: ["English"], provider: "RD", codec: "HEVC", veraTraits: veraTraitsOf(file),
      ...d,
    },
  };
}

describe("vera/core/episodes.js: episode progression, timing, and same-file detection", () => {
  test("veraOut, veraFirstOut, and veraNextUp handle finished, upcoming, specials, and seasonless shows", () => {
    const past = "2020-01-01T00:00:00Z";
    const future = "2099-01-01T00:00:00Z";
    const videos = [
      { id: "tt1:0:1", season: 0, episode: 1, released: past, progress: 95 },
      { id: "tt1:1:1", season: 1, episode: 1, released: past, progress: 92 },
      { id: "tt1:1:2", season: 1, episode: 2, released: past, progress: 50 },
      { id: "tt1:1:3", season: 1, episode: 3, released: future },
      { id: "tt1:2:1", season: 2, episode: 1, released: past, watched: true, progress: 1 },
      { id: "tt1:2:2", season: 2, episode: 2, released: past },
    ];
    assert.equal(veraOut(videos[1]), true);
    assert.equal(veraOut(videos[3]), false);
    assert.equal(veraFirstOut(videos).id, "tt1:1:1");
    assert.equal(veraNextUp(videos, "tt1:1:1").id, "tt1:1:2");
    assert.equal(veraNextUp(videos, "tt1:1:2"), null, "in-progress stays on current");
    assert.equal(veraNextUp(videos, "tt1:0:1"), null, "special never advances");
    assert.equal(veraNextUp(videos, "tt1:2:1").id, "tt1:2:2", "watched with <2% advances");

    const seasonless = [
      { id: "k:1", episode: 1, released: past, progress: 95 },
      { id: "k:2", episode: 2, released: past },
    ];
    assert.equal(veraNextUp(seasonless, "k:1").id, "k:2");
  });

  test("veraNextCardWindowSec and veraNextTriggerSec scale cleanly from 30s shorts to 60m dramas", () => {
    assert.equal(veraNextCardWindowSec(25, 50), 0);
    assert.equal(veraNextCardWindowSec(60, 50, 10), 10);
    assert.equal(veraNextCardWindowSec(180, 50, 10), 11);
    assert.equal(veraNextCardWindowSec(600, 50, 10), 18);
    assert.equal(veraNextCardWindowSec(1200, 50, 10), 50);

    assert.equal(veraNextTriggerSec(20, 0), Infinity);
    assert.equal(veraNextTriggerSec(60, 0), 5);
    assert.ok(veraNextTriggerSec(2400, 2250, 50) <= 2100);
    assert.ok(veraNextTriggerSec(3600, 0, 50) >= 2500);
  });

  test("veraSameFile distinguishes URLs, torrent fileIdx, filenames, and debrid links", () => {
    const nowHttp = { url: "https://cdn.example/ep1.mkv" };
    assert.equal(veraSameFile(makeStream("Ep1.mkv", {}, { url: "https://cdn.example/ep1.mkv" }), nowHttp, { filename: "Ep1.mkv" }), true);
    assert.equal(veraSameFile(makeStream("Ep2.mkv", {}, { url: "https://cdn.example/ep2.mkv" }), nowHttp, { filename: "Ep1.mkv" }), false);

    const nowTor = { infoHash: "pack1", fileIdx: 0 };
    const sameIdx = makeStream("OtherName.mkv", {}, { torrent: true, infoHash: "pack1", fileIdx: 0 });
    const diffIdx = makeStream("Ep1.mkv", {}, { torrent: true, infoHash: "pack1", fileIdx: 1 });
    assert.equal(veraSameFile(sameIdx, nowTor, { infoHash: "pack1", filename: "Ep1.mkv" }), true);
    assert.equal(veraSameFile(diffIdx, nowTor, { infoHash: "pack1", filename: "Ep1.mkv" }), false);
  });
});

describe("vera/picker/core.js: PickerSpec.lean invariants and selection modes", () => {
  test("pure parsers: veraFold, veraRate, veraRuntimeSec, veraClipOf, veraExtra, veraDesiredLangs, veraTraitsOf", () => {
    assert.equal(veraFold("ᴡᴇʙ-ᴅʟ 15.8 ᴹᵇᵖˢ"), "WEB-DL 15.8 Mbps");
    assert.equal(veraRate("DTS 1.5 Mbps | 19.4 Mbps"), 19.4);
    assert.equal(veraRate("Audio: 6 Mbps"), 0);
    assert.equal(veraRuntimeSec({ runtime: "2h 53m", type: "movie" }, null, "movie").runtimeSec, 173 * 60);
    assert.equal(veraClipOf(true, true, 2160, 874, 455, 173 * 60), true);
    assert.equal(veraClipOf(true, true, 2160, 22000, 170, 173 * 60), false);
    assert.equal(veraExtra("WEBRip 1080p", 4e9, "WEB", 1080, { filename: "Show.S01E01.AMZN.WEB-DL-NTb.mkv", runtimeSec: 3600 }).webRip, false);
    assert.deepEqual(veraDesiredLangs({ audioLanguage: "spa" }, { id: "kitsu:1", genres: ["Anime"] }, { originalAudio: true }), ["Spanish", "Japanese"]);
    // (a film from Japan needn't be animated; one that Japan only had a part in is in its own first country's language)
    const from = (country, originalAudio = true) => veraDesiredLangs({ audioLanguage: "eng" }, { id: "tt1", genres: ["Drama"], country }, { originalAudio });
    assert.deepEqual(from("Japan"), ["English", "Japanese"]);
    assert.deepEqual(from("United States, Japan"), ["English"]);
    assert.deepEqual(from("Japan", false), ["English"]);
    assert.deepEqual(from("South Korea"), ["English", "Korean"]);
    assert.deepEqual(veraTraitsOf("2160p HEVC 10bit DV Atmos"), ["hevc", "10bit", "dv", "atmos", "2160p"]);
  });

  test("createStreamPicker enforces Decoder failure decay, cap tiers, soft netTier, memory head-tie, and downloads", () => {
    let now = 1_700_000_000_000;
    const storage = makeMemoryStorage();
    const settings = {
      veraMaxRate: "25", veraAdaptiveRate: true, veraTargetRes: "0",
      veraHdrScreen: "yes", veraStreamHide: "CAM, badgroup", veraStreamPrefer: "",
    };
    let netCap = 12;
    const win = {
      matchMedia: () => ({ matches: true }),
      __dxbiTv: {
        deviceInfo: () => ({ android: "15", device: "Pixel", phone: true, veraDecoders: { dv: true, hevc4k10: true, av1: false } }),
        veraNetBudget: () => ({ cap: netCap, bucket: "wifi:home", mbps: 15 }),
      },
    };
    const picker = createStreamPicker({ settings, storage, win, clock: { now: () => now } });
    const { veraPick, veraStreamRules } = picker;

    assert.equal(isUsableStream(makeStream("a.mkv", { clip: true })), false);
    assert.equal(veraPick.playable({ codec: "AV1", res: 1080 }), false);

    // 3 failures mark combo unplayable, 3-day forgiveness drops count below 3
    veraPick.note(["hevc", "dv", "2160p"], true, now);
    veraPick.note(["hevc", "dv", "2160p"], true, now);
    assert.equal(veraPick.failsHere({ veraTraits: ["hevc", "dv", "2160p"] }, now), false);
    veraPick.note(["hevc", "dv", "2160p"], true, now);
    assert.equal(veraPick.failsHere({ veraTraits: ["hevc", "dv", "2160p"] }, now), true);
    now += 3 * 86400000;
    assert.equal(veraPick.failsHere({ veraTraits: ["hevc", "dv", "2160p"] }, now), false);
    assert.equal(veraPick.forgetFails(now), 0);

    // Soft netTier orders within same resolution, never swaps 4K for 1080p
    const uhdHeavy = makeStream("Show.S01E01.2160p.WEB-DL-AAA.mkv", { res: 2160, rate: 20, size: 12e9 }, { link: "#/player/uhd-heavy" });
    const uhdLight = makeStream("Show.S01E01.2160p.WEB-DL-BBB.mkv", { res: 2160, rate: 10, size: 6e9 }, { link: "#/player/uhd-light" });
    const fhdLight = makeStream("Show.S01E01.1080p.WEB-DL-NTb.mkv", { res: 1080, rate: 6, size: 3e9 }, { link: "#/player/fhd-light" });
    assert.equal(veraPick.choose([fhdLight, uhdHeavy], null, { limit: Infinity }).item, uhdHeavy, "netTier never drops 4K to 1080p");
    assert.equal(veraPick.choose([uhdHeavy, uhdLight, fhdLight], null, { limit: Infinity }).item, uhdLight, "netTier prefers lighter 4K within net budget");

    // Memory never lowers Best match (headTie)
    assert.equal(
      veraPick.choose([uhdLight, fhdLight], { res: 1080, release: "Show.S01E01.1080p.WEB-DL-NTb.mkv" }, { limit: Infinity }).item,
      uhdLight,
    );

    // Hide rule excludes matching stream
    const hidden = makeStream("Show.S01E01.2160p.badgroup.mkv", { res: 2160, rate: 8 }, { link: "#/player/hidden" });
    assert.equal(veraStreamRules.hidden(hidden), true);
    const dlSmall = picker.selectPlaybackStreams({
      items: [hidden, uhdHeavy, fhdLight],
      hints: { mode: "download-small" },
    });
    assert.equal(dlSmall.item, fhdLight);
    assert.equal(dlSmall.hidden.length, 1);
  });
});

describe("vera/picker/normalize.js: episode tags, filtering, and canonical normalization", () => {
  test("veraEpTags, veraIsMultiEp, veraRawFragUnsafe, and veraOnlyThisEpisode work via direct ES import", () => {
    assert.equal(veraIsMultiEp("Show.S04E11-E12.1080p.mkv", 4, 11), true);
    assert.equal(veraIsMultiEp("Show.S04E11 - 24 Hours.1080p.mkv", 4, 11), false);
    assert.equal(veraSeparateEps(veraEpTags("Show.S01E01.S01E02.mkv")), true);
    assert.equal(veraTokenLike("7Hk2pQ9xLm3vN8rT"), true);
    assert.equal(veraRawFragUnsafe("api_key=abc123456"), true);

    const meta = {
      id: "tt1305826",
      type: "series",
      name: "Adventure Time",
      videos: [
        { id: "tt1305826:4:6", season: 4, episode: 6, title: "Daddy's Little Monster" },
        { id: "tt1305826:4:11", season: 4, episode: 11, title: "Beyond This Earthly Realm" },
      ],
    };
    const aiVerdictAdapter = {
      cachedStreamVerdict: ({ fragment }) => (fragment.includes("El monstruito de papa") ? "bad" : null),
      streamCheckSafeText: (s) => s,
    };
    const raw = [
      { st: { name: "[RD+] 1080p", behaviorHints: { filename: "Adventure.Time.S04E11.Beyond.This.Earthly.Realm.1080p.mkv" }, url: "https://a/ok.mkv", deepLinks: { player: "#/player/ok" } }, addon: "A1" },
      { st: { name: "[RD+] 1080p", behaviorHints: { filename: "Adventure.Time.S04E11.Daddys.Little.Monster.1080p.mkv" }, url: "https://a/wrong.mkv", deepLinks: { player: "#/player/wrong" } }, addon: "A1" },
      { st: { name: "[RD+] 1080p", behaviorHints: { filename: "Adventure.Time.S04E11.El.monstruito.de.papa.Spanish.1080p.mkv" }, url: "https://a/ai-bad.mkv", deepLinks: { player: "#/player/ai-bad" } }, addon: "A1" },
    ];
    const items = veraNormalizeStreams(raw, {
      meta, video: meta.videos[1], type: "series", videoId: "tt1305826:4:11",
      requirePlayerLink: true, aiVerdictAdapter,
      describeStream: () => ({ res: 1080, instant: true, source: "WEB" }),
      streamHints: (st) => ({ filename: st.behaviorHints?.filename || null }),
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].d.epTitled, true);
    assert.equal(veraStreamMatchesVideo(raw[0].st, "tt1305826:4:11", meta, "series", { aiVerdictAdapter }), true);
    assert.equal(veraStreamMatchesVideo(raw[1].st, "tt1305826:4:11", meta, "series", { aiVerdictAdapter }), false);

    // Ensure veraOnlyThisEpisode preserves list if all streams are AI-bad (allowAiEmpty = false)
    const onlyAiBad = [{ st: raw[2].st, d: {} }];
    veraOnlyThisEpisode(onlyAiBad, { metaItem: { content: { type: "Ready", content: meta } } }, { videoId: "tt1305826:4:11", type: "series" }, { aiVerdictAdapter });
    assert.equal(onlyAiBad.length, 1);
  });
});

describe("vera/picker/route-health.js: route health lifecycle and HTTP/native link probing", () => {
  test("createRouteHealth tracks played, transient cooldown, failed links until their time is over, and account reset", () => {
    let now = 1_700_000_000_000;
    const store = makeKvStore();
    const rh = createRouteHealth({
      store,
      getViewer: () => "v1",
      getViewerKey: (k) => `${k}:v1`,
      clock: { now: () => now },
    });
    const itemA = makeStream("Show.S01E01.1080p.mkv", {}, { link: "#/player/A" });
    const itemB = makeStream("Show.S01E01.1080p.alt.mkv", {}, { link: "#/player/B" });

    rh.track("tt1:1:1", "tt1", false, itemA, false);
    rh.closed(true, false);
    assert.deepEqual(rh.resumeRoute("tt1:1:1"), { link: "#/player/A", withheld: false });
    assert.equal(rh.find([itemA, itemB], "tt1:1:1", true), itemA);

    // Transient failure holds route for TRANSIENT_MS then recovers
    rh.track("tt1:1:1", "tt1", false, itemA, false);
    rh.closed(false, true, { transient: true });
    assert.equal(rh.isFailedRoute("tt1:1:1", "#/player/A"), true);
    assert.equal(rh.isTransientRoute("tt1:1:1", "#/player/A"), true);
    now += rh.TRANSIENT_MS + 1;
    assert.equal(rh.isFailedRoute("tt1:1:1", "#/player/A"), false);

    // A failed link invalidates the saved route, and is skipped until its time is over
    rh.invalidateRoute("tt1:1:1", "#/player/A", undefined, "gone");
    assert.deepEqual(rh.resumeRoute("tt1:1:1"), { link: null, withheld: true });
    assert.equal(rh.withheldWhy("tt1:1:1"), "failedRoute");
    assert.deepEqual(rh.healthyPool([itemA, itemB], "tt1:1:1"), [itemB]);
    now += rh.GONE_MS - 1;
    assert.deepEqual(rh.healthyPool([itemA, itemB], "tt1:1:1"), [itemB], "a moment before");
    now += 1;
    assert.deepEqual(rh.healthyPool([itemA, itemB], "tt1:1:1"), [itemA, itemB], "a day later");
    assert.equal(rh.failedRouteOf("tt1:1:1"), null);
    assert.deepEqual(rh.resumeRoute("tt1:1:1"), { link: null, withheld: true }, "the title page picks, not the old route by itself");
    rh.invalidateRoute("tt1:1:1", "#/player/A", undefined, "broken");
    now += rh.BROKEN_MS - 1;
    assert.equal(rh.isFailedRoute("tt1:1:1", "#/player/A"), true, "a broken file waits longer");
    now += 1;
    assert.equal(rh.isFailedRoute("tt1:1:1", "#/player/A"), false);
    assert.equal(rh.BROKEN_MS, veraPick.FAIL_EXPIRE_MS, "as long as a kind of stream this device failed to play");
    rh.recordFailedRoute("tt1:1:1", "#/player/A");

    const genBefore = rh.accountGen;
    rh.resetForAccount();
    assert.equal(rh.accountGen, genBefore + 1);
    assert.equal(rh.failedRoutes.size, 0);
  });

  test("createLinkProber handles native probe, resolved URLs, short clips, dead links, and fallback", async () => {
    let now = 1_700_000_000_000;
    const responses = {
      "https://cdn.example/dead.mkv": { status: 404, total: 0, type: "text/plain", start: "" },
      "https://cdn.example/clip.mkv": { status: 200, total: 300_000, type: "video/mp4", start: "" },
      "https://cdn.example/good.mkv": { status: 200, total: 4_000_000_000, type: "video/x-matroska", start: "", resolvedUrl: "https://edge1.example/good.mkv" },
    };
    const prober = createLinkProber({
      probeAdapter: async (url) => responses[url],
      clock: { now: () => now },
    });
    const dead = makeStream("A.mkv", {}, { url: "https://cdn.example/dead.mkv", link: "#/player/dead" });
    const clip = makeStream("B.mkv", { size: 4e9 }, { url: "https://cdn.example/clip.mkv", link: "#/player/clip" });
    const good = makeStream("C.mkv", { size: 4e9 }, { url: "https://cdn.example/good.mkv", link: "#/player/good" });
    const bad = new Set();
    const winner = await prober.first([dead, clip, good], bad, () => true, 5000);
    assert.equal(winner, good);
    assert.equal(bad.has(dead), true);
    assert.equal(bad.has(clip), true);
    assert.equal(prober.resolved("https://cdn.example/good.mkv"), "https://edge1.example/good.mkv");
  });
});

describe("vera/picker/aliases.js & vera/picker/stream-check.js: injected adapters", () => {
  test("createEpisodeAliases detects languages, aligns TMDB seasons, caches, and respects metaSig", async () => {
    const langs = detectStreamAliasLangs([
      { st: { title: "Show.S01E01.Polski.Lektor.1080p.mkv" }, d: { langs: ["Polish"] } },
      { st: { title: "Show.S01E01.Castellano.1080p.mkv" } },
    ]);
    assert.deepEqual(langs.slice(0, 2), ["pl-PL", "es-ES"]);

    const storage = makeMemoryStorage();
    const aliases = createEpisodeAliases({
      store: storage,
      tmdbGet: async (path, params = {}) => {
        if (path === "find/tt100") return { tv_results: [{ id: 42, name: "Example Show", original_name: "Example Show", original_language: "en" }] };
        if (path === "tv/42/translations") return { translations: [{ iso_639_1: "pl", data: { name: "Przykladowy Serial" } }] };
        if (path === "tv/42/season/1" && params.language === "pl-PL") {
          return { episodes: [{ episode_number: 1, name: "Pierwszy Odcinek", air_date: "2024-01-01" }, { episode_number: 2, name: "Drugi Odcinek", air_date: "2024-01-08" }] };
        }
        return {};
      },
    });
    const metaVideos = [
      { id: "tt100:1:1", season: 1, episode: 1, title: "First Episode", released: "2024-01-01" },
      { id: "tt100:1:2", season: 1, episode: 2, title: "Second Episode", released: "2024-01-08" },
    ];
    const warmed = await aliases.warmEpisodeAliases("tt100", 1, ["pl-PL"], metaVideos);
    assert.equal(warmed.aligned, true);
    assert.deepEqual(warmed.episodes["tt100:1:1"], ["Pierwszy Odcinek"]);
    assert.equal(aliases.cachedEpisodeAliases("tt100", 1, metaVideos).aligned, true);
    // Different provider episode list invalidates alignment
    const otherVideos = [
      { id: "tt100:1:1", season: 1, episode: 1, title: "Different Order", released: "2024-05-01" },
    ];
    assert.equal(aliases.cachedEpisodeAliases("tt100", 1, otherVideos).aligned, false);
  });

  test("createStreamCheck calibrates verdicts, enforces privacy/opt-in, and caches per model/aliasSig", async () => {
    const storage = makeMemoryStorage();
    const settings = { veraAiStreamCheck: true, veraOpenRouterKey: "sk-or-test", veraAiModel: "typesafe/jev-1.14" };
    const aiClient = {
      enabled: () => !!settings.veraOpenRouterKey,
      key: () => settings.veraOpenRouterKey,
      model: () => settings.veraAiModel,
      isDecisionModel: async () => true,
      decide: async ({ questions }) => {
        const answers = {};
        for (const [k, q] of Object.entries(questions)) {
          answers[k] = q.instructions.includes("Wrong Ep Title")
            ? { type: "score", score: 0.1, probabilities: { 0: 0.92 }, confidence: 0.9 }
            : { type: "score", score: 2.8, probabilities: { 0: 0.02 }, confidence: 0.9 };
        }
        return { ok: true, answers };
      },
    };
    const sc = createStreamCheck({
      aiClient, settings, store: storage,
      viewer: { id: "v1", kids: false },
      account: () => "acc1",
    });
    assert.equal(sc.streamCheckSafeText("https://evil.example/token=12345"), "");
    const res = await sc.warmStreamChecks({
      episodeId: "tt100:1:1", showTitle: "Example", season: 1, episode: 1, episodeTitle: "Pilot",
      candidates: [{ fragment: "Wrong Ep Title", addonKey: "a1" }, { fragment: "Translated Pilot", addonKey: "a1" }],
    }, { origin: sc.streamCheckOrigin() });
    assert.equal(res.checked, 2);
    assert.equal(res.bad, 1);
    assert.equal(sc.cachedStreamVerdict({ episodeId: "tt100:1:1", fragment: "Wrong Ep Title" }), "bad");
    assert.equal(sc.cachedStreamVerdict({ episodeId: "tt100:1:1", fragment: "Translated Pilot" }), "ok");
  });
});

describe("vera/picker/index.js: unified deep Stream Pipeline orchestration", () => {
  test("createStreamPipeline runs prepare -> select -> probe end-to-end with injected seams", async () => {
    const store = makeKvStore();
    const storage = makeMemoryStorage();
    const settings = { veraMaxRate: "25", veraAdaptiveRate: false, veraTargetRes: "0", veraHdrScreen: "yes", veraStreamHide: "", veraStreamPrefer: "" };
    const probed = [];
    const pipeline = createStreamPipeline({
      settings,
      store,
      storage,
      getViewer: () => "v1",
      getViewerKey: (k) => `${k}:v1`,
      describeStream: (name, all) => ({
        res: /2160p/.test(all) ? 2160 : 1080,
        instant: /\[RD\+\]/.test(name),
        pending: false,
        clip: false,
        source: "WEB",
        rate: /2160p/.test(all) ? 16 : 8,
        size: /2160p/.test(all) ? 10e9 : 4e9,
        langs: ["English"],
        seeds: 30,
        hdr: false,
        dv: false,
        lesser: false,
        veraTraits: veraTraitsOf(all),
      }),
      streamHints: (st) => ({ filename: st.behaviorHints?.filename || null, infoHash: st.infoHash || null, bingeGroup: st.behaviorHints?.bingeGroup || null }),
      probeAdapter: async (url) => {
        probed.push(url);
        if (url.includes("dead")) return { status: 404, total: 0, type: "text/plain", start: "" };
        return { status: 200, total: 8_000_000_000, type: "video/x-matroska", start: "" };
      },
    });

    const state = {
      selected: { metaPath: { id: "tt200", type: "series" }, streamPath: { id: "tt200:1:1" } },
      metaItem: { content: { type: "Ready", content: { id: "tt200", type: "series", name: "My Show", videos: [{ id: "tt200:1:1", season: 1, episode: 1, title: "Beginning" }] } } },
      streams: [{
        addon: { transportUrl: "https://addon.example/manifest.json", manifest: { name: "AIO" } },
        content: {
          type: "Ready",
          content: [
            { name: "[RD+] AIO", description: "My.Show.S01E01.2160p.WEB-DL-DEAD.mkv", url: "https://cdn.example/dead-4k.mkv", behaviorHints: { filename: "My.Show.S01E01.2160p.WEB-DL-DEAD.mkv" }, deepLinks: { player: "#/player/dead4k" } },
            { name: "[RD+] AIO", description: "My.Show.S01E01.2160p.WEB-DL-GOOD.mkv", url: "https://cdn.example/good-4k.mkv", behaviorHints: { filename: "My.Show.S01E01.2160p.WEB-DL-GOOD.mkv" }, deepLinks: { player: "#/player/good4k" } },
            { name: "[RD+] AIO", description: "My.Show.S01E02.2160p.WEB-DL-WRONG.mkv", url: "https://cdn.example/wrong-ep.mkv", behaviorHints: { filename: "My.Show.S01E02.2160p.WEB-DL-WRONG.mkv" }, deepLinks: { player: "#/player/wrong" } },
          ],
        },
      }],
    };

    const items = pipeline.prepareStreams({ state, requirePlayerLink: true, warm: false });
    assert.equal(items.length, 2, "wrong-episode stream filtered out");

    const result = await pipeline.selectAndProbe({
      items,
      videoId: "tt200:1:1",
      metaId: "tt200",
      isMovie: false,
      options: { limit: Infinity, torrents: true },
      hints: { useLastStream: true },
    });
    assert.equal(result.probed, true);
    assert.equal(result.item.st.deepLinks.player, "#/player/good4k");
    assert.equal(result.bad.size, 1);
    assert.deepEqual(probed, ["https://cdn.example/dead-4k.mkv", "https://cdn.example/good-4k.mkv"]);

    // A failed link isn't the next selectStreams pick
    pipeline.routeHealth.invalidateRoute("tt200:1:1", "#/player/good4k");
    const afterFail = pipeline.selectStreams({ items, videoId: "tt200:1:1", options: { limit: Infinity, torrents: true } });
    assert.equal(afterFail.failed.length, 1);
    assert.equal(afterFail.item.st.deepLinks.player, "#/player/dead4k");
  });
});
