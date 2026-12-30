// Formerly vera/test/rev77.test.mjs (REV 77)
// REV 77: a phone's Dolby Digital Plus (Atmos) plays with FFmpeg, and a retry after a decoding failure tries
// another kind of stream first (vera/mobile.mjs, vera/patch.mjs). Needs the Android sources in the build:
//   VERA_BUILD=<dx.bi checkout after vera/patch.mjs and vera/mobile.mjs> node --test vera/test/rev77.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import vm from "node:vm";
import { createPlaybackSession, veraFailOrder } from "../../bridge/playback-session.js";
import { createPlaybackHandoff } from "../../bridge/playback.js";
import { repoRoot as _veraRepoRoot } from "../repo.mjs";

const root = (process.env.VERA_BUILD || _veraRepoRoot) ? resolve((process.env.VERA_BUILD || _veraRepoRoot)) : null;
const app = root && join(root, "tv/app");
// (the Android apps' files as vera/mobile.mjs makes them: checked in the Android job, VERA_ANDROID_BUILD set there)
const android = !!(process.env.VERA_ANDROID_BUILD || _veraRepoRoot) || (!!root && existsSync(join(app, "src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/search/VeraSearch.kt")));
const skip = !root ? "VERA_BUILD not set" : !android ? "no Android patch in this build: checked in the Android job" : false;
const text = (file) => readFileSync(file, "utf8").replace(/\r\n/g, "\n");

test("on a phone, E-AC3 and E-AC3-JOC skip the phone's decoders (FFmpeg plays them); a TV keeps its own", { skip }, () => {
  const player = text(join(app, "src/main/java/com/notdxbi/dxbi/tv/PlayerActivity.kt"));
  const renderers = player.match(/private inner class Renderers[^]*?\n    }\n/)?.[0] ?? "";
  const audio = renderers.match(/override fun buildAudioRenderers\([^]*?\n        }\n/)?.[0] ?? "";
  assert.match(audio, /val selector = if \(!phone \|\| !androidx\.media3\.decoder\.ffmpeg\.FfmpegLibrary\.isAvailable\(\)\) mediaCodecSelector else /);
  assert.match(audio, /mimeType == MimeTypes\.AUDIO_E_AC3 \|\| mimeType == MimeTypes\.AUDIO_E_AC3_JOC\) emptyList\(\)/);
  assert.match(audio, /else mediaCodecSelector\.getDecoderInfos\(mimeType, secure, tunneling\)/);
  assert.match(audio, /super\.buildAudioRenderers\(context, extensionRendererMode, selector, enableDecoderFallback, audioSink, eventHandler, eventListener, own\)/);
  assert.match(audio, /VeraMediaCodecAudioRenderer\(context, codecAdapterFactory, selector, enableDecoderFallback, eventHandler, eventListener, audioSink\)/);
  assert.match(audio, /own\.mapTo\(out\) \{ extras\?\.held\(it\) \?: it \}/);
  // (FFmpeg stays a fallback after the phone's decoders, for the picture and every other sound)
  assert.match(player, /\.setExtensionRendererMode\(DefaultRenderersFactory\.EXTENSION_RENDERER_MODE_ON\)/);
});

const page = () => text(join(app, "src/main/assets/dxbi-tv.js"));
const block = (source, start, end) => {
  const from = source.indexOf(start);
  assert.ok(from >= 0, "missing " + start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(to > from, "missing " + end);
  return source.slice(from, to);
};
const failOrder = () => {
  assert.ok(page().includes("function veraFailOrder("), "veraFailOrder in dxbi-tv.js");
  return (...args) => [...veraFailOrder(...args)];
};

test("the retry puts streams with every trait the failed ones shared last, each group in its own order", { skip }, () => {
  const order = failOrder();
  const traits = {
    "#/player/a": ["hevc", "atmos", "eac3", "2160p"], "#/player/b": ["hevc", "dv", "atmos", "eac3", "2160p"],
    "#/player/c": ["h264", "atmos", "eac3"], "#/player/d": ["h264", "atmos", "eac3"], "#/player/e": ["h264", "eac3"],
    "#/player/f": ["h264"],
  };
  const next = ["#/player/a?x=1", "#/player/b", "#/player/c", "#/player/d", "#/player/e", "#/player/f", "#/player/unknown"];
  // after the first (4K Atmos) failed: the other 4K Atmos ones wait, 1080p Atmos is next
  assert.deepEqual(order(next, traits, ["hevc", "atmos", "eac3", "2160p"]),
    ["#/player/c", "#/player/d", "#/player/e", "#/player/f", "#/player/unknown", "#/player/a?x=1", "#/player/b"]);
  // after a 1080p Atmos one failed too (shared: atmos, eac3): every Atmos stream waits, plain DD+ is next
  assert.deepEqual(order(next, traits, ["atmos", "eac3"]),
    ["#/player/e", "#/player/f", "#/player/unknown", "#/player/a?x=1", "#/player/b", "#/player/c", "#/player/d"]);
  // nothing shared, or nothing known: Best match's order stays
  assert.deepEqual(order(next, traits, []), next);
  assert.deepEqual(order(next, traits, null), next);
  assert.deepEqual(order(next, null, ["atmos"]), next);
});

test("closeHandoff narrows traits only on decoding failures, ignores unlabeled failures, and keeps traits out of native.play and veraOfferOtherApp", { skip }, async () => {
  const js = page();
  // 1. playback passed to native.play must never carry veraNextTraits or veraFailedTraits
  const playbackObj = block(js, "    const playback = {", "    };\n");
  assert.ok(!playbackObj.includes("veraNextTraits"), "veraNextTraits is kept off playback / native.play");
  assert.ok(!playbackObj.includes("veraFailedTraits"), "veraFailedTraits is kept off playback / native.play");
  const handoffAssign = block(js, "    const nextHandoff = {", "    return { playback, nextHandoff };");
  assert.match(handoffAssign, /veraNextTraits: switched\?\.retry\?\.veraNextTraits \?\? api\.streams\.traits\(videoId, playback\.veraNext\),/);
  assert.match(handoffAssign, /veraFailedTraits: switched\?\.retry\?\.veraFailedTraits \|\| null,/);

  // 2. End-to-end run of closeHandoff -> veraRetryStream across unlabeled, 4K Atmos, HTTP IO, and 1080p Atmos failures
  const traitsByLink = {
    "#/player/a": ["hevc", "atmos", "eac3", "2160p"],
    "#/player/b": ["hevc", "dv", "atmos", "eac3", "2160p"],
    "#/player/c": ["h264", "atmos", "eac3"],
    "#/player/d": ["h264", "atmos", "eac3"],
    "#/player/e": ["h264", "eac3"],
  };
  const labelTraits = {
    "Unlabeled Release": [],
    "4K Atmos": ["hevc", "atmos", "eac3", "2160p"],
    "1080p Atmos": ["h264", "atmos", "eac3"],
    "Plain DD+": ["h264", "eac3"],
  };
  const replaced = [];
  const offers = [];
  let pendingClose = null;
  const location = {
    hash: "#/player/unlabeled",
    href: "https://vera.local/#/player/unlabeled",
    replace: (link) => { replaced.push(link); location.hash = link; },
  };
  const win = {
    location,
    history: { back() {} },
    navigator: { onLine: true },
    document: { querySelectorAll: () => [] },
    addEventListener() {},
    __dxbi: {
      veraViewer: () => "v1", note() {}, veraPlayNote() {},
      veraQualityLink: async (link) => link,
      veraTraitsOfLabel: (text) => labelTraits[text] || [],
    },
    __dxbiEngine: undefined,
  };
  const native = {
    takePendingClose: () => pendingClose,
    veraOfferOtherApp: (json, reason) => offers.push({ payload: JSON.parse(json), reason }),
    control() {},
  };
  const session = createPlaybackSession();
  const tv = {};
  const host = { raw: {}, capabilities: { phone: true }, callbacks: { dismissTorrentPrompt() {} }, native };
  const hub = { core: () => ({ getState: async () => ({}), dispatch() {} }) };
  createPlaybackHandoff({ host, hub, tv, readSettings: () => ({}), session, win });
  const runClose = async (handoffObj, errorCode) => {
    session.promotePlaying(handoffObj);
    location.hash = handoffObj.hash;
    pendingClose = JSON.stringify({
      hash: handoffObj.hash, playbackId: handoffObj.playbackId, durationMs: 3600000,
      timeMs: 0, ended: false, next: false, error: errorCode, veraFailed: errorCode,
    });
    tv.playerClosed();
    for (let i = 0; i < 40 && session.getActive(); i++) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 15));
  };
  const runner = { switchedAt: () => session.getSwitched() };
  const baseNext = ["#/player/a", "#/player/b", "#/player/c", "#/player/d", "#/player/e"];

  // Attempt 1: unlabeled decode failure must NOT lock veraFailedTraits to []
  await runClose({
    hash: "#/player/unlabeled", playbackId: "p1", viewer: "v1", videoId: "tt1",
    veraRelease: "Unlabeled Release", veraNext: baseNext, veraTried: [],
    veraNextTraits: traitsByLink, veraFailedTraits: null,
  }, "ERROR_CODE_DECODING_FAILED");
  assert.equal(replaced.at(-1), "#/player/a");
  assert.equal(runner.switchedAt().retry.veraFailedTraits, null, "unlabeled decode failure keeps veraFailedTraits null");

  // Attempt 2: 4K Atmos decode failure skips other 4K Atmos (#/player/b) and jumps to 1080p Atmos (#/player/c)
  await runClose({
    ...runner.switchedAt().retry, hash: "#/player/a", playbackId: "p2", veraRelease: "4K Atmos",
  }, "ERROR_CODE_DECODING_FAILED");
  assert.equal(replaced.at(-1), "#/player/c", "4K Atmos decode failure defers other 4K Atmos streams");
  assert.deepEqual([...runner.switchedAt().retry.veraFailedTraits], ["hevc", "atmos", "eac3", "2160p"]);

  // Attempt 3: HTTP IO failure on 1080p Atmos must NOT narrow veraFailedTraits (still 4K Atmos)
  await runClose({
    ...runner.switchedAt().retry, hash: "#/player/c", playbackId: "p3", veraRelease: "1080p Atmos",
  }, "ERROR_CODE_IO_BAD_HTTP_STATUS");
  assert.equal(replaced.at(-1), "#/player/d", "HTTP failure does not defer 1080p Atmos");
  assert.deepEqual([...runner.switchedAt().retry.veraFailedTraits], ["hevc", "atmos", "eac3", "2160p"]);

  // Attempt 4: AUDIO_TRACK failure on 1080p Atmos narrows shared traits to ["atmos", "eac3"] -> picks plain DD+ (#/player/e)
  await runClose({
    ...runner.switchedAt().retry, hash: "#/player/d", playbackId: "p4", veraRelease: "1080p Atmos",
  }, "ERROR_CODE_AUDIO_TRACK_INIT_FAILED");
  assert.equal(replaced.at(-1), "#/player/e", "second Atmos decode failure defers remaining Atmos and picks plain DD+");
  assert.deepEqual([...runner.switchedAt().retry.veraFailedTraits], ["atmos", "eac3"]);

  // Exhausting retries on a decode error strips veraNextTraits/veraFailedTraits before native.veraOfferOtherApp
  await runClose({
    ...runner.switchedAt().retry, hash: "#/player/e", playbackId: "p5", veraRelease: "Plain DD+",
    veraTried: [...runner.switchedAt().retry.veraTried, "#/player/b"],
  }, "ERROR_CODE_DECODING_FAILED");
  assert.equal(offers.length, 1, "offers external player when retries are exhausted");
  assert.equal("veraNextTraits" in offers[0].payload, false, "veraOfferOtherApp payload omits veraNextTraits");
  assert.equal("veraFailedTraits" in offers[0].payload, false, "veraOfferOtherApp payload omits veraFailedTraits");
});

test("veraStreamTraits scopes to requested links, ignores other videoIds, and strips query strings", { skip: !root ? "VERA_BUILD not set" : false }, () => {
  const plugin = text(join(root, "dxbi.plugin.js"));
  const fnSrc = plugin.match(/veraStreamTraits:\s*\(videoId,\s*links\)\s*=>\s*\{[^]*?\n    \},/)?.[0];
  assert.ok(fnSrc, "veraStreamTraits(videoId, links) in dxbi.plugin.js");
  assert.match(plugin, /veraTraitsOfLabel: \(text\) => veraTraitsOf\(typeof veraFold === "function" \? veraFold\(String\(text \|\| ""\)\) : String\(text \|\| ""\)\),/);
  const makeTraits = (phoneStreams) => vm.runInNewContext(`({ ${fnSrc} }).veraStreamTraits`, { phoneStreams });
  const fn = makeTraits({
    state: { selected: { streamPath: { id: "tt1:1:1" } } },
    items: [
      { st: { deepLinks: { player: "/player/keep1?sig=abc" } }, d: { veraTraits: ["hevc", "atmos"] } },
      { st: { deepLinks: { player: "#/player/keep2" } }, d: {} },
      { st: { deepLinks: { player: "#/player/unlisted" } }, d: { veraTraits: ["h264"] } },
    ],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(fn("tt1:1:2", ["#/player/keep1"]))), {}, "different videoId returns empty map");
  assert.deepEqual(
    JSON.parse(JSON.stringify(fn("tt1:1:1", ["#/player/keep1?other=1", "#/player/keep2"]))),
    { "#/player/keep1": ["hevc", "atmos"], "#/player/keep2": [] },
    "returns only requested links normalized without query strings",
  );
});
