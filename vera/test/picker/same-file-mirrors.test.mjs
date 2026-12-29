import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { describe, test } from "node:test";
import { repoRoot } from "../repo.mjs";
import { createStreamPicker } from "../../picker/core.js";
import { createLinkProber, createRouteHealth } from "../../picker/route-health.js";
import { buildTargetInMemory } from "../../build-bundles.mjs";
import { createPlaybackHandoff } from "../../bridge/playback.js";
import {
  VERA_MIRROR_ROUNDS,
  VERA_MIRROR_WAIT_MS,
  isMirrorRetryCode,
  mirrorRetryLinks,
  createPlaybackSession,
} from "../../bridge/playback-session.js";
import { createRetryCloseController, veraRetryStream } from "../../bridge/playback/retry-close.js";
import { createPayloadHelper } from "../../bridge/playback/payload.js";

const HASH_A = "ABCDEF0123456789ABCDEF0123456789ABCDEF01";
const HASH_B = "9999999999999999999999999999999999999999";

function mkItem({
  id = "x",
  infoHash = HASH_A,
  fileIdx = 0,
  url = "https://host-a.example/video.mkv",
  torrent = false,
  instant = true,
  res = 1080,
  filename = "Show.S01E01.1080p.WEB-DL-GRP.mkv",
  offTitle = false,
  source = "WEB",
  pending = false,
  clip = false,
  size = 4e9,
  rate = 10,
  addon = "AddonA",
  headers = null,
  videoSize,
} = {}) {
  const st = {
    name: `⚡ ${res}p`,
    description: filename,
    url,
    behaviorHints: {
      filename,
      ...(videoSize ? { videoSize } : {}),
      ...(headers ? { proxyHeaders: { request: headers } } : {}),
    },
    deepLinks: { player: `#/player/${id}/addon/meta/series/tt99999901/tt99999901:1:1` },
  };
  return {
    addon,
    torrent,
    hint: { infoHash: String(infoHash).toLowerCase(), fileIdx: Number.isInteger(fileIdx) ? fileIdx : null, filename },
    d: {
      res,
      instant,
      source,
      pending,
      clip,
      offTitle,
      size,
      rate,
      langs: ["English"],
      veraTraits: ["h264"],
    },
    st,
  };
}

function makePicker({ logLines = [], settings = {} } = {}) {
  return createStreamPicker({
    settings: { veraStreamHide: "", veraStreamPrefer: "", veraMaxRate: 0, veraAdaptiveRate: false, ...settings },
    log: (...args) => logLines.push(args),
  });
}

describe("streams as Stremio's core hands them over: no infoHash or fileIdx on an http link", () => {
  const plugin = readFileSync(join(repoRoot, "dxbi.plugin.js"), "utf8");
  const from = plugin.indexOf("    function streamHints(stream) {");
  const streamHints = vm.runInNewContext(`(${plugin.slice(from, plugin.indexOf("\n    }\n", from) + 6)})`);
  const asInApp = (id, url, filename) => {
    const x = mkItem({ id, url, filename });
    return { ...x, hint: { ...streamHints(x.st) } };
  };
  const hash = HASH_A.toLowerCase(), name = "Show.S01E01.1080p.WEB-DL-GRP.mkv";

  test("the hash in the address, with the file's name, finds the same file on another server", () => {
    const { veraPick } = makePicker();
    const picked = asInApp("a", `https://host-a.example/play/${hash}/1/v.mkv`, name);
    const same = asInApp("b", `https://host-b.example/play/${hash.toUpperCase()}/1/v.mkv`, name);
    const otherEpisode = asInApp("c", `https://host-c.example/play/${hash}/2/v.mkv`, "Show.S01E02.1080p.WEB-DL-GRP.mkv");
    assert.equal(picked.hint.fileIdx, null);
    assert.deepEqual([...veraPick.mirrors([picked, same, otherEpisode], picked)], [same]);
  });

  test("a key of 40 hex digits in every address of an addon makes no two files the same", () => {
    const { veraPick } = makePicker();
    const picked = asInApp("a", `https://host-a.example/${hash}/v/1`, name);
    const other = asInApp("b", `https://host-b.example/${hash}/v/2`, "Show.S01E01.720p.WEB-DL-OTHER.mkv");
    assert.deepEqual([...veraPick.mirrors([picked, other], picked)], []);
  });

  test("without a hash in the address there is no mirror, whatever the names", () => {
    const { veraPick } = makePicker();
    const picked = asInApp("a", "https://host-a.example/play/1/v.mkv", name);
    const same = asInApp("b", "https://host-b.example/play/1/v.mkv", name);
    assert.deepEqual([...veraPick.mirrors([picked, same], picked)], []);
  });
});

describe("veraPick.mirrorKey & veraPick.mirrors (Step 1)", () => {
  test("groups exact infoHash (case-insensitive) + fileIdx on a different HTTP(S) host", () => {
    const { veraPick } = makePicker();
    const picked = mkItem({ id: "a", infoHash: HASH_A.toUpperCase(), fileIdx: 2, url: "https://cdn-a.example/file.mkv" });
    const sameLower = mkItem({ id: "b", infoHash: HASH_A.toLowerCase(), fileIdx: 2, url: "https://cdn-b.example/file.mkv", instant: false });
    const sameLocalhost = mkItem({ id: "c", infoHash: HASH_A.toLowerCase(), fileIdx: 2, url: "http://localhost:7010/file.mkv", instant: true });
    const diffPort = mkItem({ id: "d", infoHash: HASH_A.toLowerCase(), fileIdx: 2, url: "http://127.0.0.1:7011/file.mkv", instant: true });
    const sameHostCase = mkItem({ id: "e", infoHash: HASH_A.toLowerCase(), fileIdx: 2, url: "https://CDN-A.EXAMPLE:443/other.mkv" });
    const diffIdx = mkItem({ id: "f", infoHash: HASH_A.toLowerCase(), fileIdx: 3, url: "https://cdn-f.example/file.mkv" });
    const missingIdx = mkItem({ id: "g", infoHash: HASH_A.toLowerCase(), fileIdx: undefined, url: "https://cdn-g.example/file.mkv" });
    const diffHash = mkItem({ id: "h", infoHash: HASH_B, fileIdx: 2, url: "https://cdn-h.example/file.mkv" });
    const relOnly = mkItem({ id: "i", infoHash: "", fileIdx: 2, url: "https://cdn-i.example/file.mkv" });
    const torrent = mkItem({ id: "j", infoHash: HASH_A.toLowerCase(), fileIdx: 2, url: "https://cdn-j.example/file.mkv", torrent: true });
    const magnet = mkItem({ id: "k", infoHash: HASH_A.toLowerCase(), fileIdx: 2, url: "magnet:?xt=urn:btih:abc" });
    const offTitle = mkItem({ id: "l", infoHash: HASH_A.toLowerCase(), fileIdx: 2, url: "https://cdn-l.example/file.mkv", offTitle: true });
    const cam = mkItem({ id: "m", infoHash: HASH_A.toLowerCase(), fileIdx: 2, url: "https://cdn-m.example/file.mkv", source: "CAM" });
    const uncached = mkItem({ id: "n", infoHash: HASH_A.toLowerCase(), fileIdx: 2, url: "https://cdn-n.example/file.mkv", pending: true });
    const dupHostB = mkItem({ id: "o", infoHash: HASH_A.toLowerCase(), fileIdx: 2, url: "https://cdn-b.example/alt.mkv", instant: true });
    const extraHost = mkItem({ id: "p", infoHash: HASH_A.toLowerCase(), fileIdx: 2, url: "https://cdn-p.example/file.mkv", instant: true });

    const all = [picked, sameLower, sameLocalhost, diffPort, sameHostCase, diffIdx, missingIdx, diffHash, relOnly, torrent, magnet, offTitle, cam, uncached, dupHostB, extraHost];
    const mirrors = veraPick.mirrors(all, picked);
    assert.equal(mirrors.length, 3, "capped at 3");
    const ids = mirrors.map((x) => x.st.deepLinks.player.split("/")[2]);
    // Instant copies on distinct hosts come first (dupHostB replaces sameLower on cdn-b.example; capped at 3)
    assert.ok(ids.includes("o"), "prefers instant copy on cdn-b.example");
    assert.ok(!ids.includes("b"), "deduplicates by host");
    assert.ok(!ids.includes("e"), "excludes same host differing only in case/default port");
    assert.ok(!ids.includes("f"), "excludes different fileIdx");
    assert.ok(!ids.includes("g"), "excludes missing fileIdx when picked has integer fileIdx");
    assert.ok(!ids.includes("h"), "excludes different infoHash");
    assert.ok(!ids.includes("i"), "never matches by release name or filename alone");
    assert.ok(!ids.includes("j"), "excludes torrents");
    assert.ok(!ids.includes("k"), "excludes magnet URLs");
    assert.ok(!ids.includes("l"), "excludes offTitle copies");
    assert.ok(!ids.includes("m"), "excludes CAM copies");
    assert.ok(!ids.includes("n"), "excludes pending copies");
    assert.ok(mirrors.every((x) => x.d.instant), "instant mirrors rank ahead of non-instant");
  });

  test("respects isCastable when casting and viewer hidden rules (file=)", () => {
    const { veraPick } = makePicker({ settings: { veraStreamHide: "file=blocked.mkv" } });
    const picked = mkItem({ id: "a", url: "https://a.example/a.mkv" });
    const blocked = mkItem({ id: "b", url: "https://b.example/b.mkv", filename: "blocked.mkv" });
    const withHdrs = mkItem({ id: "c", url: "https://c.example/c.mkv", headers: { Authorization: "Bearer secret" } });
    const ok = mkItem({ id: "d", url: "https://d.example/d.mkv" });

    const castMirrors = veraPick.mirrors([picked, blocked, withHdrs, ok], picked, {
      casting: true,
      isCastable: (x) => !(x.st.behaviorHints?.proxyHeaders?.request && Object.keys(x.st.behaviorHints.proxyHeaders.request).length),
    });
    assert.deepEqual(castMirrors.map((x) => x.st.deepLinks.player.split("/")[2]), ["d"]);
  });

  const isMirror = (a, b) => {
    const { veraPick } = makePicker();
    const picked = mkItem({ id: "a", url: "https://a.example/a", ...a });
    const other = mkItem({ id: "b", url: "https://b.example/b", ...b });
    const one = veraPick.mirrors([picked, other], picked).length === 1;
    assert.equal(veraPick.mirrors([picked, other], other).length === 1, one, "the same both ways");
    return one;
  };

  test("a season pack's episodes aren't one file, with or without the file's number", () => {
    const e1 = "Show.S01E01.1080p.WEB-DL-GRP.mkv", e2 = "Show.S01E02.1080p.WEB-DL-GRP.mkv";
    assert.equal(isMirror({ fileIdx: null, filename: e1 }, { fileIdx: null, filename: e1.toUpperCase() }), true);
    assert.equal(isMirror({ fileIdx: null, filename: e1 }, { fileIdx: null, filename: e2 }), false, "one hash, no numbers, two episodes");
    assert.equal(isMirror({ fileIdx: 0, filename: e1 }, { fileIdx: 0, filename: e2 }), false, "addons that count differently");
    assert.equal(isMirror({ fileIdx: 0, filename: e1 }, { fileIdx: null, filename: e1 }), false, "0 is a number, not a missing one");
    assert.equal(isMirror({ fileIdx: null, filename: "" }, { fileIdx: null, filename: "" }), false, "no name: no telling");
    assert.equal(isMirror({ fileIdx: 0, filename: e1 }, { fileIdx: 0, filename: "" }), false, "a file= rule couldn't hide that one");
  });

  test("a made-up or wrong hash makes no mirror", () => {
    for (const infoHash of ["", "0".repeat(40), "none", "a".repeat(39) + "z", HASH_A.slice(1), "MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U"]) {
      assert.equal(isMirror({ infoHash }, { infoHash }), false, infoHash);
    }
    assert.equal(isMirror({ videoSize: 4_000_000_000 }, { videoSize: 4_010_000_000 }), true);
    assert.equal(isMirror({ videoSize: 4_000_000_000 }, { videoSize: 2_500_000_000 }), false, "two sizes are two files");
    assert.equal(isMirror({ videoSize: 4_000_000_000 }, {}), true, "a size only one addon states says nothing");
  });

  test("a file hidden with Wrong video has no mirror on any server", () => {
    const { veraPick } = makePicker({ settings: { veraStreamHide: "file=Show.S01E01.1080p.WEB-DL-GRP.mkv" } });
    const picked = mkItem({ id: "a", url: "https://a.example/a" });
    assert.deepEqual(veraPick.mirrors([picked, mkItem({ id: "b", url: "https://b.example/b" })], picked), []);
  });

  test("mirrorStats emits only numbers and booleans (no URLs, hashes, titles, or addon names)", () => {
    const { veraPick } = makePicker();
    const picked = mkItem({ id: "a", url: "https://secret-host.example/tok123.mkv", addon: "SecretAddon" });
    const m1 = mkItem({ id: "b", url: "https://other-host.example/tok456.mkv", addon: "OtherAddon" });
    const stats = veraPick.mirrorStats([picked, m1], picked, [m1]);
    assert.deepEqual(stats, {
      res: 1080,
      instant: true,
      totalCopies: 2,
      distinctHosts: 2,
      mirrorCount: 1,
      hostsDiff: true,
    });
    const text = JSON.stringify(stats);
    assert.ok(!/secret|tok123|tok456|http|Addon/i.test(text));
    assert.ok(!text.includes(HASH_A.toLowerCase()));
  });
});

describe("mirrorRetryLinks: after which failures, and how often", () => {
  const link = (id) => `#/player/${id}/a/m/series/tt99999901/tt99999901:1:1`;
  const all = ["m1", "m2", "m3", "m4"].map(link);

  test("a server's failure asks three untried ones at most, whatever their query", () => {
    for (const code of ["ERROR_CODE_IO_BAD_HTTP_STATUS", "ERROR_CODE_IO_FILE_NOT_FOUND", "ERROR_CODE_IO_INVALID_HTTP_CONTENT_TYPE",
      "ERROR_CODE_IO_NETWORK_CONNECTION_FAILED", "ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT"]) {
      assert.deepEqual(mirrorRetryLinks(all, { failureCode: code }), all.slice(0, 3), code);
      assert.deepEqual(mirrorRetryLinks([`${all[0]}?from=1`, all[1], all[1], "https://x.example"], { failureCode: code, tried: new Set([all[0]]) }), [all[1]]);
      assert.deepEqual(mirrorRetryLinks(all, { failureCode: code, rounds: VERA_MIRROR_ROUNDS }), [], "spent for this Play");
    }
  });

  test("a broken file, a decoder's failure, a slow line or an unknown one asks none", () => {
    for (const code of ["ERROR_CODE_PARSING_CONTAINER_MALFORMED", "ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED", "ERROR_CODE_PARSING_MANIFEST_MALFORMED",
      "ERROR_CODE_DECODING_FAILED", "ERROR_CODE_DECODER_INIT_FAILED", "ERROR_CODE_AUDIO_TRACK_INIT_FAILED", "ERROR_CODE_IO_VERA_BANDWIDTH", "", null]) {
      assert.equal(isMirrorRetryCode(code), false, String(code));
      assert.deepEqual(mirrorRetryLinks(all, { failureCode: code }), [], String(code));
    }
    assert.deepEqual(mirrorRetryLinks(undefined, { failureCode: "ERROR_CODE_IO_FILE_NOT_FOUND" }), []);
  });
});

describe("route-health (#183) keeps mirror healthy when primary host fails", () => {
  test("403 on Host A skips only Host A for 24 h; 503 marks only Host A transient for 5 min", () => {
    let now = 1_700_000_000_000;
    const storeMap = new Map();
    const health = createRouteHealth({
      store: {
        get: (k, d) => (storeMap.has(k) ? storeMap.get(k) : d),
        set: (k, v) => storeMap.set(k, v),
      },
      getViewer: () => "v1",
      getViewerKey: (k) => `${k}:v1`,
      clock: { now: () => now },
    });
    const hostA = "#/player/hostA/a/m/series/tt99999901/tt99999901:1:1";
    const hostB = "#/player/hostB/b/m/series/tt99999901/tt99999901:1:1";
    const hostC = "#/player/hostC/c/m/series/tt99999901/tt99999901:1:1";

    health.invalidateRoute("tt99999901:1:1", hostA, "v1", "gone");
    assert.equal(health.isFailedRoute("tt99999901:1:1", hostA, "v1"), true);
    assert.equal(health.isFailedRoute("tt99999901:1:1", hostB, "v1"), false);
    assert.equal(health.isFailedRoute("tt99999901:1:1", hostC, "v1"), false);

    health.recordTransientRoute("tt99999901:1:1", hostC, "v1");
    assert.equal(health.isFailedRoute("tt99999901:1:1", hostC, "v1"), true);
    assert.equal(health.isFailedRoute("tt99999901:1:1", hostB, "v1"), false);

    now += 5 * 60000 + 1;
    assert.equal(health.isFailedRoute("tt99999901:1:1", hostC, "v1"), false, "5 min transient expired");
    assert.equal(health.isFailedRoute("tt99999901:1:1", hostA, "v1"), true, "24 h gone still held");
    assert.equal(health.isFailedRoute("tt99999901:1:1", hostB, "v1"), false, "mirror stays healthy");
  });
});

describe("a server lost halfway: the mirror is what's kept for next time", () => {
  function setup() {
    const saved = new Map();
    let now = 1_700_000_000_000;
    const health = createRouteHealth({
      store: { get: (k, d) => structuredClone(saved.get(k) ?? d), set: (k, v) => saved.set(k, structuredClone(v)) },
      getViewer: () => "v1", getViewerKey: (k) => `${k}:v1`, clock: { now: () => now },
    });
    const a = mkItem({ id: "hostA", url: "https://a.example/a" }), b = mkItem({ id: "hostB", url: "https://b.example/b" });
    health.track("tt99999901:1:1", "tt99999901", false, a, false);
    return { health, a, b, pass: (ms) => { now += ms; } };
  }
  const video = "tt99999901:1:1";

  test("next Play starts with the mirror, not with the server that went away", () => {
    const { health, a, b, pass } = setup();
    health.closed(true, false, { goesOn: true });
    health.again(b);
    assert.equal(health.isFailedRoute(video, a.st.deepLinks.player), true, "passed over right after");
    assert.equal(health.isFailedRoute(video, b.st.deepLinks.player), false);
    health.closed(true, false);
    assert.equal(health.routeFor(video), b.st.deepLinks.player);
    assert.equal(health.find([a, b], video, false), b);
    pass(5 * 60000 + 1);
    assert.equal(health.isFailedRoute(video, a.st.deepLinks.player), false, "five minutes only");
  });

  test("nothing took its place: the link keeps what it played, and isn't marked", () => {
    const { health, a } = setup();
    health.closed(true, false, { goesOn: true });
    assert.equal(health.isFailedRoute(video, a.st.deepLinks.player), false);
    assert.equal(health.routeFor(video), a.st.deepLinks.player);
  });

  test("a plain late drop, as on the iPhone, is as it was", () => {
    const { health, a, b } = setup();
    health.closed(true, false);
    health.again(b);
    assert.equal(health.pending, null);
    assert.equal(health.isFailedRoute(video, a.st.deepLinks.player), false);
  });
});

describe("veraStreamMirrors in plugin-api.js", () => {
  const pluginSrc = readFileSync(join(repoRoot, "vera/bridge/plugin-api.js"), "utf8").replace(/\r\n/g, "\n");
  const start = pluginSrc.indexOf("    veraStreamMirrors:");
  const end = pluginSrc.indexOf("    } : {}),", start);
  assert.ok(start >= 0 && end > start, "mirror API methods exist in plugin-api.js");
  const snippet = pluginSrc.slice(start, end);

  function makeApi({ items, adultAllow = () => true, kidsHidden = false, failed = () => false, logs = [] }) {
    const { veraPick, isUsableStream } = makePicker();
    const ctx = {
      phoneStreams: {
        state: { selected: { streamPath: { id: "tt99999901:1:1" }, metaPath: { type: "series", id: "tt99999901" } } },
        items,
        options: { torrents: false, limit: 1080 },
      },
      veraPick,
      isUsableStream,
      veraNamedPool: (list) => list,
      veraReadyMeta: () => ({ id: "tt99999901", type: "series" }),
      veraItemAdultVerdict: adultAllow,
      veraLast: { failedNow: (videoId) => (l) => failed(videoId, l) },
      isCastableStream: () => true,
      restrict: { kidsAge: () => (kidsHidden ? 10 : 0), unlocked: false, isHidden: () => kidsHidden },
      log: (...args) => logs.push(args),
      Set,
      Array,
      Object,
      String,
      Number,
      Boolean,
    };
    return vm.runInNewContext(`({ ${snippet} })`, ctx);
  }

  test("returns mirrors, honors live 18+, Kids hidden, failed routes, and logs numbers only", () => {
    const logs = [];
    let adultOn = true;
    const p = mkItem({ id: "p", url: "https://host-a.example/v.mkv", addon: "HostA" });
    const m1 = mkItem({ id: "m1", infoHash: HASH_A.toLowerCase(), url: "https://host-b.example/v.mkv", addon: "HostB" });
    const m2 = mkItem({ id: "m2", infoHash: HASH_A.toLowerCase(), url: "https://host-c.example/v.mkv", addon: "HostC" });

    const api = makeApi({
      items: [p, m1, m2],
      adultAllow: () => (adultOn ? "allow" : "deny"),
      failed: (_, link) => link.includes("/m2/"),
      logs,
    });
    const list = [...api.veraStreamMirrors("tt99999901:1:1", p.st.deepLinks.player, { log: true })];
    assert.deepEqual(list, [m1.st.deepLinks.player], "excludes failed mirror m2, keeps healthy m1");
    assert.equal(logs.length, 1);
    // (one line of text: an object is only "[object Object]" in the device's log)
    assert.equal(logs[0].length, 1);
    assert.deepEqual(JSON.parse(logs[0][0].replace("[vera:mirrors] ", "")), {
      event: "eligible",
      res: 1080,
      instant: true,
      totalCopies: 3,
      distinctHosts: 3,
      mirrorCount: 1,
      hostsDiff: true,
    });
    assert.ok(!/host-|HostA|HostB|tt99999901|ABCDEF/i.test(logs[0][0]));

    adultOn = false;
    assert.deepEqual([...api.veraStreamMirrors("tt99999901:1:1", p.st.deepLinks.player)], [], "18+ off removes mirrors");

    const kidsApi = makeApi({ items: [p, m1], kidsHidden: true });
    assert.deepEqual([...kidsApi.veraStreamMirrors("tt99999901:1:1", p.st.deepLinks.player)], [], "Kids hidden removes mirrors");
  });
});

describe("closeHandoff & veraRetryStream integration", () => {
  function makeHarness({
    mirrorsEnabled = true,
    veraNext = [],
    veraMirrors = [],
    manual = false,
    isKids = false,
    kidsAllowed = async () => true,
    qualityCheck = async (l) => l,
    viewer = "v1",
    currentViewer = () => viewer,
    hasPickFailed = true,
    onLine = true,
    quickPlayNext = null,
    played = [],
  } = {}) {
    const replaced = [];
    const notes = [];
    const toasts = [];
    const offers = [];
    const checked = [];
    const retried = [];
    const session = createPlaybackSession();
    const loc = {
      hash: "#/player/primary/a/m/series/tt99999901/tt99999901:1:1",
      replace: (h) => { replaced.push(h); loc.hash = h; },
    };
    const api = {
      viewer: {
        current: currentViewer,
        resumeGeneration: () => 0,
        isKids: () => isKids,
        kidsAllowed,
      },
      streams: {
        traitsOfLabel: () => [],
        playNote: () => {},
        hasPlayed: () => true,
        played: (...args) => { played.push(args); return null; },
        hasQualityLink: () => true,
        qualityLink: async (l, opts) => { checked.push({ l, opts }); return qualityCheck(l, opts); },
        retried: (l) => retried.push(l),
        linkVerdict: async () => "allow",
        hasQuickPlayNext: () => !!quickPlayNext,
        quickPlayNext: async () => quickPlayNext(),
        hasScopedQuickPlayNext: () => false,
        hasFindStream: () => false,
        adultOn: () => false,
      },
      nextUp: { savedNext: () => null, hasPeek: () => false, link: () => null, linkAsync: async () => null },
      party: { isGuest: () => false },
      engine: {
        present: () => true,
        repush: () => {},
        hasResumeFailed: () => false,
        hasPickFailed: () => hasPickFailed,
        pickFailed: () => {},
        hasAfterPlaying: () => false,
      },
      diagnostics: { logAdd: () => {}, logEnabled: () => false },
    };
    const ctrl = createRetryCloseController({
      tv: { playHash: (h) => h, onProgress: () => {}, cancelNext: () => {} },
      native: { veraOfferOtherApp: (json) => offers.push(JSON.parse(json)), veraNextEnd: () => {} },
      api,
      session,
      core: () => ({ dispatch: () => {} }),
      dispatch: () => {},
      playerState: async () => null,
      note: (t) => notes.push(t),
      toast: (t) => toasts.push(t),
      isPhone: true,
      mirrorsEnabled,
      stopPartyPoll: () => {},
      discardNextRoute: () => {},
      startHandoff: () => {},
      nextLink: () => null,
      isAiredNext: () => false,
      mayWrite: (p) => p.viewer === currentViewer(),
      loc,
      hist: { back: () => {}, arrived: () => {} },
      nav: { onLine },
    });
    const active = {
      playbackId: "pb1",
      hash: loc.hash,
      videoId: "tt99999901:1:1",
      viewer,
      veraManual: manual,
      veraNext,
      veraMirrors,
      veraTried: [],
      veraNextTraits: {},
      veraNextRates: {},
      startMs: 5000,
    };
    session.promotePlaying(active);
    return { ctrl, active, session, replaced, notes, toasts, offers, checked, retried, played };
  }

  const mirror = "#/player/mirror1/b/m/series/tt99999901/tt99999901:1:1";
  const spare = "#/player/spare1/c/m/series/tt99999901/tt99999901:1:1";

  const close = (h, code, { at = 0, error = "the server refused it (HTTP 404)", rendered = false } = {}) =>
    h.ctrl.closeHandoff(at, 300000, false, error, false, null, null, h.active.hash, "pb1", code, rendered, 2004, 0);

  test("a server that can't be reached: the mirror goes on where the film was", async () => {
    const h = makeHarness({ veraNext: [spare], veraMirrors: [mirror] });
    await close(h, "ERROR_CODE_IO_NETWORK_CONNECTION_FAILED", { at: 754000, error: "the connection failed", rendered: true });
    assert.deepEqual(h.replaced, [mirror]);
    const launch = h.session.peekLaunch();
    const from = h.session.consumeSwitched(mirror, "v1");
    assert.equal(from.ms, 754000);
    assert.equal(from.fromZero, false);
    assert.equal(launch.viewer, "v1");
  });

  test("with the phone's own internet gone nothing is asked, and nothing else is marked", async () => {
    const h = makeHarness({ veraNext: [spare], veraMirrors: [mirror], onLine: false });
    await close(h, "ERROR_CODE_IO_BAD_HTTP_STATUS");
    assert.deepEqual(h.replaced, []);
    assert.deepEqual(h.checked, []);
    assert.deepEqual(h.retried, []);
  });

  test("a server lost after ten seconds of playing says so, only when a mirror may go on", async () => {
    for (const [veraMirrors, want] of [[[mirror], true], [[], undefined]]) {
      const h = makeHarness({ veraNext: [spare], veraMirrors });
      h.active.veraPlayedMs = 60000;
      await close(h, "ERROR_CODE_IO_BAD_HTTP_STATUS", { at: 60000, error: "the server refused it (HTTP 503)", rendered: true });
      assert.equal(h.played[0][0], true);
      assert.equal(h.played[0][2]?.goesOn, want);
    }
  });

  test("only mirrors to ask and none answers: Play's own spare is next, as without them", async () => {
    let asked = 0;
    const h = makeHarness({ veraMirrors: [mirror], qualityCheck: async () => null, quickPlayNext: () => { asked++; return "720p"; } });
    await close(h, "ERROR_CODE_IO_BAD_HTTP_STATUS");
    assert.equal(asked, 1);
    assert.deepEqual(h.replaced, []);
  });

  test("a mirror is asked as one, so a file hidden meanwhile stays hidden; other copies are asked as before", async () => {
    const h = makeHarness({ veraNext: [spare], veraMirrors: [mirror], qualityCheck: async (l) => (l === spare ? l : null) });
    await close(h, "ERROR_CODE_IO_BAD_HTTP_STATUS");
    assert.deepEqual(h.checked.map((c) => [c.l, c.opts]), [[mirror, { exact: true, mirror: true }], [spare, { exact: true }]]);
    assert.deepEqual(h.replaced, [spare]);
  });

  test("Android retries mirror first on Class A error even when veraNext is empty, and logs numbers only", async () => {
    const h = makeHarness({ mirrorsEnabled: true, veraNext: [], veraMirrors: [mirror] });
    assert.equal(h.checked.length, 0, "no probe before failure");
    await h.ctrl.closeHandoff(12000, 300000, false, "the server refused it (HTTP 404)", false, null, null, h.active.hash, "pb1", "ERROR_CODE_IO_BAD_HTTP_STATUS", false, 2004, 0);
    assert.deepEqual(h.replaced, [mirror]);
    assert.deepEqual(h.retried, [mirror]);
    assert.equal(h.checked[0].opts.exact, true);
    const mirrorNote = h.notes.find((n) => n.startsWith("[vera:mirrors] "));
    assert.ok(mirrorNote, "device-only mirror retry log recorded");
    const data = JSON.parse(mirrorNote.slice("[vera:mirrors] ".length));
    assert.deepEqual(data, { event: "retry", usedMirror: true, httpStatus: 404, mirrorCount: 1 });
  });

  test("Android skips mirror on Class B (malformed), Class C (decoder), and Class D (bandwidth)", async () => {
    for (const code of [
      "ERROR_CODE_PARSING_CONTAINER_MALFORMED",
      "ERROR_CODE_DECODING_FAILED",
      "ERROR_CODE_IO_VERA_BANDWIDTH",
    ]) {
      const h = makeHarness({ mirrorsEnabled: true, veraNext: [spare], veraMirrors: [mirror] });
      await h.ctrl.closeHandoff(0, 300000, false, "failed", false, null, null, h.active.hash, "pb1", code, false, 3001, 0);
      assert.deepEqual(h.replaced, [spare], `${code} skips mirror and tries spare`);
      assert.ok(!h.notes.some((n) => n.startsWith("[vera:mirrors] ")), `${code} emits no mirror retry`);
    }
  });

  test("iPhone (mirrorsEnabled: false) keeps exact existing retry order on Class A error", async () => {
    const h = makeHarness({ mirrorsEnabled: false, veraNext: [spare], veraMirrors: [mirror] });
    await h.ctrl.closeHandoff(0, 300000, false, "the server refused it (HTTP 403)", false, null, null, h.active.hash, "pb1", "ERROR_CODE_IO_BAD_HTTP_STATUS", false, 2004, 0);
    assert.deepEqual(h.replaced, [spare], "iPhone ignores veraMirrors");
    assert.ok(!h.notes.some((n) => n.startsWith("[vera:mirrors] ")));
  });

  test("ownPick keeps today's rule: no automatic mirror replacement", async () => {
    const h = makeHarness({ mirrorsEnabled: true, veraNext: [spare], veraMirrors: [mirror], manual: true });
    await h.ctrl.closeHandoff(0, 300000, false, "the server refused it (HTTP 404)", false, null, null, h.active.hash, "pb1", "ERROR_CODE_IO_BAD_HTTP_STATUS", false, 2004, 0);
    assert.deepEqual(h.replaced, []);
    assert.equal(h.checked.length, 0);
  });

  test("Kids rule denial blocks mirror retry and viewer switch aborts retry", async () => {
    const hKids = makeHarness({
      mirrorsEnabled: true,
      veraNext: [spare],
      veraMirrors: [mirror],
      isKids: true,
      kidsAllowed: async () => false,
    });
    await hKids.ctrl.closeHandoff(0, 300000, false, "the server refused it (HTTP 404)", false, null, null, hKids.active.hash, "pb1", "ERROR_CODE_IO_BAD_HTTP_STATUS", false, 2004, 0);
    assert.deepEqual(hKids.replaced, [spare], "blocked mirror skipped, distinct spare checked normally");

    const hSwitch = makeHarness({
      mirrorsEnabled: true,
      veraNext: [spare],
      veraMirrors: [mirror],
      viewer: "v1",
      currentViewer: () => "v2",
    });
    await hSwitch.ctrl.closeHandoff(0, 300000, false, "the server refused it (HTTP 404)", false, null, null, hSwitch.active.hash, "pb1", "ERROR_CODE_IO_BAD_HTTP_STATUS", false, 2004, 0);
    assert.deepEqual(hSwitch.replaced, []);
  });

  test("veraRetryStream falls back cleanly to spare when mirror check fails and tracks veraUsedMirror", async () => {
    const pb = { hash: "#/player/p/a/m/series/tt1/tt1:1:1", veraNext: [spare], veraMirrors: [mirror], veraTried: [] };
    const picked = await veraRetryStream(pb, async (l) => (l === spare ? spare : null), () => true, {
      failureCode: "ERROR_CODE_IO_BAD_HTTP_STATUS",
      checkMirror: async () => null,
    });
    assert.equal(picked, spare);
    assert.equal(pb.veraUsedMirror, false);
    assert.ok(pb.veraTried.includes(mirror));
  });

  test("servers that never answer cost 4 s together, then a different copy plays", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const mirrors = ["m1", "m2", "m3"].map((m) => `#/player/${m}/b/m/series/tt1/tt1:1:1`);
    const asked = [];
    const pb = { hash: "#/player/p/a/m/series/tt1/tt1:1:1", veraNext: [spare], veraMirrors: mirrors, veraTried: [] };
    const opts = { failureCode: "ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT", checkMirror: (l) => { asked.push(l); return new Promise(() => {}); } };
    let picked;
    const run = veraRetryStream(pb, async (l) => l, () => true, opts).then((l) => { picked = l; });
    const tick = async (ms) => { t.mock.timers.tick(ms); for (let i = 0; i < 10; i++) await Promise.resolve(); };
    assert.equal(asked.length, 1);
    await tick(500);
    assert.equal(asked.length, 2);
    await tick(500);
    assert.deepEqual(asked, mirrors);
    await tick(VERA_MIRROR_WAIT_MS - 1001);
    assert.equal(picked, undefined, "still waiting");
    await tick(1);
    await run;
    assert.equal(picked, spare);
    assert.equal(pb.veraUsedMirror, false);
    assert.deepEqual(mirrors.filter((m) => !pb.veraTried.includes(m)), [], "none of them is asked again");
  });

  test("the first server that answers plays, and one that says no isn't waited for", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const [dead, slow, good] = ["m1", "m2", "m3"].map((m) => `#/player/${m}/b/m/series/tt1/tt1:1:1`);
    const pb = { hash: "#/player/p/a/m/series/tt1/tt1:1:1", veraNext: [spare], veraMirrors: [dead, slow, good], veraTried: [] };
    const run = veraRetryStream(pb, async (l) => l, () => true, {
      failureCode: "ERROR_CODE_IO_BAD_HTTP_STATUS",
      checkMirror: (l) => (l === dead ? Promise.reject(new Error("HTTP 404")) : l === slow ? new Promise(() => {}) : Promise.resolve(l)),
    });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    t.mock.timers.tick(500);
    assert.equal(await run, good);
    assert.equal(pb.veraUsedMirror, true);
    assert.ok(pb.veraTried.includes(dead) && pb.veraTried.includes(good) && !pb.veraTried.includes(slow));
  });

  test("every server and every copy dead: it ends, after three rounds of mirrors", async () => {
    const link = (id) => `#/player/${id}/b/m/series/tt1/tt1:1:1`;
    const copies = Array.from({ length: 6 }, (_, i) => link(`c${i}`));
    let pb = { hash: copies[0], veraNext: copies, veraTried: [] };
    let mirrorAsks = 0, starts = 0;
    for (;;) {
      // (every copy has two more servers, which answer when asked and then fail as they play)
      pb.veraMirrors = [link(`${pb.hash.split("/")[2]}x`), link(`${pb.hash.split("/")[2]}y`)];
      const next = await veraRetryStream(pb, async (l) => l, () => true, {
        failureCode: "ERROR_CODE_IO_BAD_HTTP_STATUS", checkMirror: async (l) => { mirrorAsks++; return l; },
      });
      if (!next) break;
      starts++;
      pb = { ...pb, hash: next };
      assert.ok(starts < 20, "it never ends");
    }
    assert.equal(mirrorAsks, VERA_MIRROR_ROUNDS);
    assert.equal(starts, copies.length - 1 + VERA_MIRROR_ROUNDS);
  });

  test("a link that never answered counts as unknown for the prober, but a mirror has to answer", async () => {
    // (createLinkProber.check: "" for a probe that timed out after 5.5 s, which is later than the 4 s a mirror gets)
    const prober = createLinkProber({ probeAdapter: async (_url, _headers, ms) => { assert.ok(ms > VERA_MIRROR_WAIT_MS); return { status: 0, reason: "timeout" }; } });
    assert.equal(await prober.check(mkItem({ url: "https://slow.example/v.mkv" })), "");
  });

  test("buildPlaybackPayload has the mirrors on Android only, and the rounds spent go on with a retry", async () => {
    const baseArgs = {
      hash: "#/player/p/a/m/series/tt99999901/tt99999901:1:1",
      pending: { viewer: "v1", nextToken: 0, manual: false },
      state: { metaItem: { type: "Ready", content: { id: "tt99999901", name: "Show", type: "series" } } },
      stream: { name: "1080p", url: "https://host-a.example/v.mkv" },
      url: "https://host-a.example/v.mkv",
      readyUrl: "https://host-a.example/v.mkv",
      torrent: false,
      meta: { id: "tt99999901", name: "Show", type: "series" },
      videoId: "tt99999901:1:1",
      episode: "S1 E1",
      startZero: false,
      veraStart: 0,
      resumeMs: 0,
      headers: {},
      profile: {},
      subtitleLanguage: "",
      veraSubtitleLanguage2: "",
      subtitles: [],
      skips: [],
      accentSoon: Promise.resolve(""),
      veraAudioSoon: Promise.resolve({ audioLanguage: "", audioLanguage2: "" }),
      veraOriginalSoon: Promise.resolve(""),
      metaPath: { id: "tt99999901", type: "series" },
      skipType: "series",
    };
    const api = {
      viewer: { phoneAccent: () => "", current: () => "v1" },
      party: { info: () => null },
      nextUp: { savedNext: () => null, delay: () => "10" },
      streams: {
        resolvedUrl: () => "",
        streamMime: () => "",
        adultStored: () => "clean",
        adultTitle: () => "Show",
        adultOn: () => false,
        choices: () => [],
        order: () => [spare],
        traits: () => ({}),
        rates: () => ({}),
        mirrors: () => [mirror],
      },
      diagnostics: { settings: () => ({}), logAccount: () => "", logAttemptId: () => "abcde", logAdd: () => {} },
    };
    const androidPayload = await createPayloadHelper({ api, session: createPlaybackSession(), isPhone: true, mirrorsEnabled: true }).buildPlaybackPayload(baseArgs);
    assert.deepEqual(androidPayload.playback.veraMirrors, [mirror]);
    const retried = await createPayloadHelper({ api, session: createPlaybackSession(), isPhone: true, mirrorsEnabled: true }).buildPlaybackPayload({
      ...baseArgs, pending: { ...baseArgs.pending, switched: { usedMirror: true, retry: { veraNext: [spare], veraTried: [mirror], veraMirrorRounds: 2 } } },
    });
    assert.equal(retried.nextHandoff.veraMirrorRounds, 2);
    assert.equal(retried.nextHandoff.veraLogMirror, true);
    assert.equal("veraMirrorRounds" in retried.playback, false, "the player doesn't need it");

    const iosPayload = await createPayloadHelper({ api, session: createPlaybackSession(), isPhone: true, mirrorsEnabled: false }).buildPlaybackPayload(baseArgs);
    assert.equal("veraMirrors" in iosPayload.playback, false, "iOS payload unchanged");
    assert.equal("veraMirrors" in iosPayload.nextHandoff, false, "iOS handoff unchanged");
  });

  test("veraOfferOtherApp strips mirror fields on exhausted decoder failure", async () => {
    const h = makeHarness({
      mirrorsEnabled: true,
      veraNext: [],
      veraMirrors: [mirror],
      hasPickFailed: false,
    });
    h.active.veraLogMirror = true;
    // Decoder error with no veraNext -> no retry, and if VERA_OFFER_ELSEWHERE hits, mirror fields stripped
    h.active.veraNext = [spare];
    const h2 = makeHarness({
      mirrorsEnabled: true,
      veraNext: [spare],
      veraMirrors: [mirror],
      qualityCheck: async () => null,
      hasPickFailed: false,
    });
    h2.active.veraLogMirror = true;
    await h2.ctrl.closeHandoff(0, 300000, false, "decode error", false, null, null, h2.active.hash, "pb1", "ERROR_CODE_DECODING_FAILED", false, 4003, 0);
    assert.equal(h2.offers.length, 1);
    for (const k of ["veraMirrors", "veraMirrorRounds", "veraUsedMirror", "veraLogMirror"]) {
      assert.equal(k in h2.offers[0], false, `${k} stripped from veraOfferOtherApp`);
    }
    const retryNote = h2.notes.find((n) => n.startsWith("[vera:mirrors] "));
    assert.ok(retryNote);
    assert.deepEqual(JSON.parse(retryNote.slice("[vera:mirrors] ".length)), {
      event: "played",
      mirrorSucceeded: false,
      httpStatus: 0,
    });
  });
});

describe("which apps do this", () => {
  const enabled = (raw) => {
    const win = { __dxbiTv: {}, location: { hash: "" }, history: {}, navigator: { onLine: true }, document: { addEventListener() {}, documentElement: {} }, addEventListener() {}, localStorage: null };
    const host = {
      native: { activePlayback: () => "", takePendingClose: () => "" }, raw,
      capabilities: { phone: true, serverUp: !!raw.serverUp, nativeFetch: !!raw.veraFetch, resumeFallback: !!raw.veraResumeFallback },
      callbacks: { dismissTorrentPrompt() {} },
    };
    createPlaybackHandoff({ host, hub: { core: () => ({}), subscribe() {}, on() {} }, tv: win.__dxbiTv, readSettings: () => ({}), win });
    return win.__dxbiTv.sameFileMirrors;
  };

  test("Android's native screens do, the iPhone doesn't, nor an older app without its own requests", () => {
    assert.equal(enabled({ veraFetch() {}, veraResumeFallback() {} }), true);
    assert.equal(enabled({ veraFetch() {}, veraResumeFallback() {}, serverUp() {} }), false);
    assert.equal(enabled({}), false);
  });

  test("the web TV app is built without them, and Windows never loads this page", async () => {
    const [tv, mobile, desktop] = await Promise.all(["tv", "mobile", "desktop"].map((target) => buildTargetInMemory(target)));
    assert.match(mobile["dxbi-tv.js"], /mirrorsEnabled\w* = !\w+\.capabilities\.serverUp && \w+\.capabilities\.nativeFetch/);
    assert.match(tv["dxbi-tv.js"], /mirrorsEnabled\w* = (?:false|!1)/);
    assert.equal("dxbi-tv.js" in desktop, false);
    assert.ok(!desktop["dxbi.plugin.js"].includes("veraStreamMirrors"));
  });

  test("Play Next keeps mirrors of its pick only where they're used", () => {
    const upNext = readFileSync(join(repoRoot, "vera/playback/up-next.js"), "utf8").replace(/\r\n/g, "\n");
    const from = upNext.indexOf("const addMirrors = async");
    const body = upNext.slice(from, upNext.indexOf("\n      };", from) + 9);
    const run = async (sameFileMirrors) => {
      const { veraPick } = makePicker();
      const good = mkItem({ id: "a", url: "https://a.example/a" });
      const eligible = [good, ...["b", "c", "d"].map((id) => mkItem({ id, url: `https://${id}.example/x` })), mkItem({ id: "z", infoHash: HASH_B, url: "https://z.example/x" })];
      const ctx = { window: { __dxbiTv: { sameFileMirrors } }, veraPick, eligible, bad: new Set([eligible[1]]), good, options: {}, castOnly: false,
        isCastableStream: () => true, forTarget: (fn) => fn(), encode: async (x) => x, Set };
      const out = await vm.runInNewContext(`(async () => { ${body}; return addMirrors([good], new Set([good])); })()`, ctx);
      return out.map((x) => x.st.deepLinks.player.split("/")[2]);
    };
    return Promise.all([run(true), run(false)]).then(([on, off]) => {
      assert.deepEqual([...on], ["a", "c", "d"], "two more at most, none that failed its check");
      assert.deepEqual([...off], ["a"]);
    });
  });
});
