import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { describe, test } from "node:test";
import { repoRoot } from "../repo.mjs";
import { createStreamPicker } from "../../picker/core.js";
import { createRouteHealth } from "../../picker/route-health.js";
import {
  isMirrorRetryCode,
  orderRetryStreams,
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
} = {}) {
  const st = {
    name: `⚡ ${res}p`,
    description: filename,
    url,
    behaviorHints: {
      filename,
      ...(headers ? { proxyHeaders: { request: headers } } : {}),
    },
    deepLinks: { player: `#/player/${id}/addon/meta/series/tt99999901/tt99999901:1:1` },
  };
  return {
    addon,
    torrent,
    hint: { infoHash, fileIdx, filename },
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

  test("dedupeKey keeps original case-sensitive infoHash behavior; spares stay distinct", () => {
    const { veraPick } = makePicker();
    const upper = mkItem({ id: "a", infoHash: HASH_A.toUpperCase(), url: "https://a.example/a.mkv" });
    const lower = mkItem({ id: "b", infoHash: HASH_A.toLowerCase(), url: "https://b.example/b.mkv" });
    const other = mkItem({ id: "c", infoHash: HASH_B, url: "https://c.example/c.mkv", filename: "Show.S01E01.720p.WEB-DL-OTH.mkv", res: 720 });
    assert.equal(veraPick.dedupeKey(upper), `ih:${HASH_A.toUpperCase()}:0`);
    assert.equal(veraPick.dedupeKey(lower), `ih:${HASH_A.toLowerCase()}:0`);
    assert.notEqual(veraPick.dedupeKey(upper), veraPick.dedupeKey(lower), "dedupeKey itself is unchanged");
    assert.equal(veraPick.mirrorKey(upper), veraPick.mirrorKey(lower), "mirrorKey lowercases infoHash");

    const sp = veraPick.spares([upper, mkItem({ id: "b2", infoHash: HASH_A.toUpperCase(), url: "https://b.example/a.mkv" }), other], upper);
    assert.deepEqual(sp.map((x) => x.st.deepLinks.player.split("/")[2]), ["c"], "spares exclude same-file mirror");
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

describe("orderRetryStreams failure-class ordering", () => {
  const m1 = "#/player/m1/a/m/series/tt99999901/tt99999901:1:1";
  const m2 = "#/player/m2/a/m/series/tt99999901/tt99999901:1:1";
  const m3 = "#/player/m3/a/m/series/tt99999901/tt99999901:1:1";
  const m4 = "#/player/m4/a/m/series/tt99999901/tt99999901:1:1";
  const s1 = "#/player/s1/a/m/series/tt99999901/tt99999901:1:1";
  const s2 = "#/player/s2/a/m/series/tt99999901/tt99999901:1:1";

  test("Class A errors try up to 3 untried mirrors before distinct releases", () => {
    for (const code of [
      "ERROR_CODE_IO_BAD_HTTP_STATUS",
      "ERROR_CODE_IO_FILE_NOT_FOUND",
      "ERROR_CODE_IO_INVALID_HTTP_CONTENT_TYPE",
      "ERROR_CODE_IO_NETWORK_CONNECTION_FAILED",
      "ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT",
    ]) {
      assert.equal(isMirrorRetryCode(code), true, code);
      assert.deepEqual(
        orderRetryStreams([s1, s2], { mirrors: [m1, m2, m3, m4], failureCode: code, tried: new Set([m2]) }),
        [m1, m3, m4, s1, s2],
        `${code} puts up to 3 untried mirrors ahead of spares`,
      );
    }
  });

  test("Class B, C, D, and unknown errors skip mirrors and keep existing order", () => {
    for (const code of [
      "ERROR_CODE_PARSING_CONTAINER_MALFORMED",
      "ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED",
      "ERROR_CODE_PARSING_MANIFEST_MALFORMED",
      "ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED",
      "ERROR_CODE_DECODING_FAILED",
      "ERROR_CODE_DECODER_INIT_FAILED",
      "ERROR_CODE_DECODING_FORMAT_UNSUPPORTED",
      "ERROR_CODE_AUDIO_TRACK_INIT_FAILED",
      "ERROR_CODE_IO_VERA_BANDWIDTH",
      "",
      null,
    ]) {
      assert.equal(isMirrorRetryCode(code), false, String(code));
      assert.deepEqual(
        orderRetryStreams([s1, s2], { mirrors: [m1, m2], failureCode: code }),
        [s1, s2],
        `${code} leaves order unchanged`,
      );
    }
  });

  test("without mirrors option (iPhone / Windows / web TV), order is unchanged even for Class A", () => {
    assert.deepEqual(
      orderRetryStreams([s1, s2], { failureCode: "ERROR_CODE_IO_BAD_HTTP_STATUS" }),
      [s1, s2],
    );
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

describe("veraStreamMirrors & veraStreamMirrorMap in plugin-api.js", () => {
  const pluginSrc = readFileSync(join(repoRoot, "vera/bridge/plugin-api.js"), "utf8");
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
      veraLast: { isFailedRoute: failed },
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
    assert.equal(logs[0][0], "[vera:mirrors]");
    assert.deepEqual({ ...logs[0][1] }, {
      event: "eligible",
      res: 1080,
      instant: true,
      totalCopies: 3,
      distinctHosts: 3,
      mirrorCount: 1,
      hostsDiff: true,
    });
    assert.ok(!/host-|HostA|HostB|tt99999901|ABCDEF/i.test(JSON.stringify(logs[0][1])));

    adultOn = false;
    assert.deepEqual([...api.veraStreamMirrors("tt99999901:1:1", p.st.deepLinks.player)], [], "18+ off removes mirrors");
    assert.deepEqual({ ...api.veraStreamMirrorMap("tt99999901:1:1", [p.st.deepLinks.player]) }, {});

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
        hasPlayed: () => false,
        played: () => null,
        hasQualityLink: () => true,
        qualityLink: async (l, opts) => { checked.push({ l, opts }); return qualityCheck(l, opts); },
        retried: (l) => retried.push(l),
        linkVerdict: async () => "allow",
        hasQuickPlayNext: () => false,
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
      nav: { onLine: true },
    });
    const active = {
      playbackId: "pb1",
      hash: loc.hash,
      videoId: "tt99999901:1:1",
      viewer,
      veraManual: manual,
      veraNext,
      veraMirrors,
      veraMirrorMap: { "#/player/primary/a/m/series/tt99999901/tt99999901:1:1": veraMirrors },
      veraTried: [],
      veraNextTraits: {},
      veraNextRates: {},
      startMs: 5000,
    };
    session.promotePlaying(active);
    return { ctrl, active, replaced, notes, toasts, offers, checked, retried };
  }

  const mirror = "#/player/mirror1/b/m/series/tt99999901/tt99999901:1:1";
  const spare = "#/player/spare1/c/m/series/tt99999901/tt99999901:1:1";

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
    assert.deepEqual(data, { event: "retry", usedMirror: true, mirrorAttempted: true, httpStatus: 404, mirrorCount: 1 });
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
      mirrorsEnabled: true,
    });
    assert.equal(picked, spare);
    assert.equal(pb.veraUsedMirror, false);
    assert.ok(pb.veraTried.includes(mirror));
  });

  test("buildPlaybackPayload keeps veraMirrorMap off playback and omits veraMirrors when mirrorsEnabled is false", async () => {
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
        mirrorMap: () => ({ [baseArgs.hash]: [mirror] }),
      },
      diagnostics: { settings: () => ({}), logAccount: () => "", logAttemptId: () => "abcde", logAdd: () => {} },
    };
    const androidPayload = await createPayloadHelper({ api, session: createPlaybackSession(), isPhone: true, mirrorsEnabled: true }).buildPlaybackPayload(baseArgs);
    assert.deepEqual(androidPayload.playback.veraMirrors, [mirror]);
    assert.equal("veraMirrorMap" in androidPayload.playback, false, "veraMirrorMap stays off native Intent payload");
    assert.deepEqual(androidPayload.nextHandoff.veraMirrorMap, { [baseArgs.hash]: [mirror] });

    const iosPayload = await createPayloadHelper({ api, session: createPlaybackSession(), isPhone: true, mirrorsEnabled: false }).buildPlaybackPayload(baseArgs);
    assert.equal("veraMirrors" in iosPayload.playback, false, "iOS payload unchanged");
    assert.equal("veraMirrorMap" in iosPayload.nextHandoff, false, "iOS handoff unchanged");
  });

  test("veraOfferOtherApp strips mirror fields on exhausted decoder failure", async () => {
    const h = makeHarness({
      mirrorsEnabled: true,
      veraNext: [],
      veraMirrors: [mirror],
      hasPickFailed: false,
    });
    h.active.veraLogMirror = true;
    h.active.veraLogMirrorCount = 1;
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
    h2.active.veraLogMirrorCount = 1;
    await h2.ctrl.closeHandoff(0, 300000, false, "decode error", false, null, null, h2.active.hash, "pb1", "ERROR_CODE_DECODING_FAILED", false, 4003, 0);
    assert.equal(h2.offers.length, 1);
    for (const k of ["veraMirrors", "veraMirrorMap", "veraUsedMirror", "veraLogMirror", "veraLogMirrorCount"]) {
      assert.equal(k in h2.offers[0], false, `${k} stripped from veraOfferOtherApp`);
    }
    const retryNote = h2.notes.find((n) => n.startsWith("[vera:mirrors] "));
    assert.ok(retryNote);
    assert.deepEqual(JSON.parse(retryNote.slice("[vera:mirrors] ".length)), {
      event: "retry",
      usedMirror: true,
      mirrorSucceeded: false,
      httpStatus: 0,
      mirrorCount: 1,
    });
  });
});

describe("up-next.js reserves mirror slots outside the cap", () => {
  test("addMirrors helper keeps up to 2 mirrors without changing buildPool cap logic", () => {
    const upNext = readFileSync(join(repoRoot, "vera/playback/up-next.js"), "utf8");
    assert.match(upNext, /const addMirrors = async \(out, seenRaw\) => \{/);
    assert.match(upNext, /veraPick\.mirrors\(eligible\.filter\(\(x\) => !bad\.has\(x\)\), good, \{ \.\.\.options, torrents: false, casting: castOnly, isCastable: isCastableStream, max: 2 \}\)/);
    assert.match(upNext, /return addMirrors\(out, seenRaw\);/);
    assert.match(upNext, /await addMirrors\(quick, quickSeen\);/);
  });
});
