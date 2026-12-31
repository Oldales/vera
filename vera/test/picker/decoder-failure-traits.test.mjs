// Formerly vera/test/rev56.test.mjs (REV 56)
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { isDecoderFailure } from "../../bridge/playback-session.js";
import { createStreamPicker, veraTraitsOf } from "../../picker/core.js";
import { repoRoot as _veraRepoRoot } from "../repo.mjs";

// REV 56, the owner's choice: "remember which kind of release failed on your phone and skip those next time". The
// picker notes what each stream's label says (codec, bit depth, HDR kind, sound, 4K) as failing or playing on this
// device, and puts the kinds that fail here last; the player's hand-over goes down the episode's whole Best match order.
const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "picker");
// ([android]: the Android version the device reports; the kinds learned start over when it or the decoders change)
const load = (decoders = { dv: true, hevc4k10: true, av1: true }, { android = "15 (SDK 35)", mem = new Map() } = {}) => {
  const storage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const win = { matchMedia: () => ({ matches: true }), __dxbiTv: decoders ? { deviceInfo: () => ({ android, device: "Google Pixel 7", veraDecoders: decoders }) } : undefined };
  const settings = { veraMaxRate: "0", veraHdrScreen: "auto" };
  const { veraPick } = createStreamPicker({ settings, win, storage });
  return { mem, veraTraitsOf, veraPick };
};

test("a label's traits: picture, bit depth, HDR kind, sound, 4K", () => {
  const { veraTraitsOf } = load();
  assert.deepEqual([...veraTraitsOf("Lego.One.Piece.S01E01.MULTi.1080p.WEB.EAC3.5.1.x264-MTLQC.mkv")], ["h264", "eac3"]);
  assert.deepEqual([...veraTraitsOf("1080p NF WEB-DL DDP 5.1 Atmos H.264-BlackTV")], ["h264", "atmos", "eac3"]);
  assert.deepEqual([...veraTraitsOf("Tanuki.to.Kitsune.S01E01.1080p.YT.WEB-DL.JPN.AAC2.0.VP9.ESub")], ["vp9"]);
  assert.deepEqual([...veraTraitsOf("2160p UHD BluRay REMUX DV HDR10+ HEVC 10bit TrueHD 7.1 Atmos")].sort(),
    ["10bit", "2160p", "atmos", "dv", "hdr10+", "hevc", "truehd"]);
});

// (REV 144, vera/proofs/PickerSpec.lean Section 5: a kind is every trait but H.264 of the failed file's label, three
// decoder failures still counted skip only streams with all of its traits, one is forgiven every 3 days, all after 30)
const DAY = 86400000;
test("REV 144: a kind is skipped only after three failures, and only streams with all of its traits", () => {
  const { veraPick, veraTraitsOf, mem } = load();
  const t0 = 1e12;
  const label = "2160p WEB-DL DDP Atmos HEVC";
  const same = { veraTraits: veraTraitsOf("2160p WEB DDP5.1 Atmos HEVC-OTHER") };
  const fewer = { veraTraits: veraTraitsOf("1080p WEB DDP5.1 HEVC") };
  const plainH264 = { veraTraits: veraTraitsOf("1080p DDP Atmos H.264") };
  veraPick.note(veraTraitsOf(label), true, t0);
  veraPick.note(veraTraitsOf(label), true, t0 + 1000);
  assert.equal(veraPick.failsHere(same, t0 + 2000), false, "two failures never skip (two_failures_never_skip)");
  veraPick.note(veraTraitsOf(label), true, t0 + 2000);
  assert.equal(veraPick.failsHere(same, t0 + 3000), true, "three: skipped");
  assert.equal(veraPick.failsHere(fewer, t0 + 3000), false, "a stream without every trait of the kind: not skipped");
  assert.equal(veraPick.failsHere(plainH264, t0 + 3000), false, "H.264 Atmos without 2160p and HEVC: not skipped");
  assert.equal(veraPick.failsHere({ veraTraits: ["h264"] }, t0 + 3000), false, "H.264 alone never (h264_only_never_skipped)");
  const kept = JSON.parse(mem.get("vera.playFails2"));
  assert.equal(kept.v, veraPick.failVersion());
  assert.match(kept.v, /15 \(SDK 35\)/);
  assert.deepEqual(kept.kinds.map((e) => [e.c.join("+"), e.f]), [["2160p+atmos+eac3+hevc", 3]]);
  // (one forgiven every 3 days without a failure: failures_forgiven; all after 30 days: failures_expire)
  assert.equal(veraPick.failsHere(same, t0 + 2000 + 3 * DAY - 1), true);
  assert.equal(veraPick.failsHere(same, t0 + 2000 + 3 * DAY), false);
  assert.equal(veraPick.effFails(kept.kinds[0], t0 + 2000 + 31 * DAY), 0);
});

test("REV 144: different files of one kind add up (shared_kind_adds_up, three_dv_files_skip_dv)", () => {
  const { veraPick } = load();
  const t0 = 1e12;
  veraPick.note(["2160p", "dv", "hevc", "eac3"], true, t0);
  veraPick.note(["2160p", "dv", "hevc", "atmos", "eac3"], true, t0 + 1);
  veraPick.note(["2160p", "dv", "hevc", "truehd"], true, t0 + 2);
  assert.equal(veraPick.failsHere({ veraTraits: ["2160p", "dv", "hevc"] }, t0 + 3), true, "4K Dolby Vision HEVC: skipped");
  assert.equal(veraPick.failsHere({ veraTraits: ["2160p", "hevc", "eac3"] }, t0 + 3), false, "4K HEVC without Dolby Vision: not");
  // (one trait shared is never a kind by itself)
  const other = load().veraPick;
  other.note(["hevc", "eac3", "dv"], true, t0); other.note(["hevc", "truehd", "10bit"], true, t0 + 1); other.note(["hevc", "dts"], true, t0 + 2);
  assert.equal(other.failsHere({ veraTraits: ["hevc", "eac3"] }, t0 + 3), false, "HEVC alone: never skipped from one trait in common");
});

test("REV 144: two minutes played clears every kind the stream has all of; a new version starts over; Forget clears", () => {
  const mem = new Map();
  const { veraPick, veraTraitsOf } = load(undefined, { mem });
  const t0 = 1e12;
  for (let i = 0; i < 3; i++) veraPick.note(veraTraitsOf("2160p DV HEVC TrueHD"), true, t0 + i);
  for (let i = 0; i < 3; i++) veraPick.note(veraTraitsOf("1080p TrueHD Atmos"), true, t0 + i);
  assert.equal(veraPick.failsHere({ veraTraits: veraTraitsOf("2160p DV HEVC TrueHD Atmos") }, t0 + 10), true);
  veraPick.note(veraTraitsOf("2160p DV HDR HEVC TrueHD 7.1 Atmos"), false, t0 + 20); // (played_is_not_skipped)
  assert.equal(veraPick.failsHere({ veraTraits: veraTraitsOf("2160p DV HEVC TrueHD") }, t0 + 30), false);
  assert.equal(veraPick.failsHere({ veraTraits: veraTraitsOf("1080p TrueHD Atmos") }, t0 + 30), false, "a kind within it went too");
  for (let i = 0; i < 3; i++) veraPick.note(veraTraitsOf("2160p DV HEVC"), true, t0 + 40 + i);
  // (another Android version reads none of these kinds: new_version_starts_over; an app update alone keeps them)
  const next = load(undefined, { mem, android: "16 (SDK 36)" }).veraPick;
  assert.equal(next.failsHere({ veraTraits: veraTraitsOf("2160p DV HEVC") }, t0 + 50), false);
  // (Settings' "Forget failed stream kinds": how many were skipped, then none)
  const again = load(undefined, { mem }).veraPick;
  for (let i = 0; i < 3; i++) again.note(veraTraitsOf("2160p DV HEVC"), true, t0 + 60 + i);
  again.note(veraTraitsOf("1080p VP9"), true, t0 + 70);
  assert.equal(again.forgetFails(t0 + 80), 1);
  assert.equal(again.failsHere({ veraTraits: veraTraitsOf("2160p DV HEVC") }, t0 + 90), false);
  assert.equal(again.forgetFails(t0 + 90), 0);
});

test("REV 144: REV 56's per-label counts are dropped, never read as kinds", () => {
  const mem = new Map([["vera.playFails", JSON.stringify({ hevc: { f: 9, s: 0 }, eac3: { f: 9, s: 0 } })]]);
  const { veraPick, veraTraitsOf } = load(undefined, { mem });
  assert.equal(veraPick.failsHere({ veraTraits: veraTraitsOf("1080p HEVC DDP") }), false);
  assert.equal(mem.has("vera.playFails"), false);
});

test("REV 144: effFails and the memory's 30 days match PickerSpec.lean's fixture", () => {
  const fixture = JSON.parse(readFileSync(join(dir, "..", "test", "fixtures", "picker-target.json"), "utf8"));
  const { veraPick } = load();
  assert.ok(fixture.fails.length > 50 && fixture.memory.length > 10);
  for (const r of fixture.fails) assert.equal(veraPick.effFails({ f: r.fails, t: 1e12 }, 1e12 + r.age), r.counted, JSON.stringify(r));
  const plugin = readFileSync(join((process.env.VERA_BUILD || _veraRepoRoot), "dxbi.plugin.js"), "utf8");
  const a = plugin.indexOf("    MEMORY_TTL_MS:"), b = plugin.indexOf("    memory(id", a);
  const quickPlay = vm.runInNewContext(`({${plugin.slice(a, b)}})`);
  for (const r of fixture.memory) assert.equal(quickPlay.fresh({ t: r.savedAt }, r.now), r.fresh, JSON.stringify(r));
});

test("the computer, which reports no decoders, never skips by it", () => {
  const { veraPick, veraTraitsOf } = load(null);
  veraPick.note(["atmos"], true); veraPick.note(["atmos"], true);
  assert.equal(veraPick.playable({ veraTraits: veraTraitsOf("Atmos") }), true);
});

test("describeStream carries the traits; the plugin gives the player the whole order and takes its notes", () => {
  const plugin = readFileSync(join((process.env.VERA_BUILD || _veraRepoRoot), "dxbi.plugin.js"), "utf8");
  assert.match(plugin, /\.\.\.veraExtra\(all, size, source, res, veraMeta\), veraTraits: veraTraitsOf\(all\) \};/);
  assert.match(plugin, /veraStreamOrder: \(videoId\) => \{[\s\S]{0,1300}veraPick\.order\(pool, ps\.options\)[\s\S]{0,600}\.slice\(0, 15\)/);
  assert.match(plugin, /veraPlayNote: \(text, failed\) => veraPick\.note\(veraTraitsOf\(/);
});

const android = (process.env.VERA_ANDROID_BUILD || _veraRepoRoot);
const askip = !android || !existsSync(join(android, "tv/app/src/main/assets/dxbi-tv.js")) ? "no Android patch in this build: checked in the Android job" : false;
test("the phone: the player says it failed, the page notes it, the hand-over goes down the whole order", { skip: askip }, () => {
  const read = (n) => readFileSync(join(android, "tv/app/src", n), "utf8").replaceAll("\r\n", "\n");
  const t = read("main/assets/dxbi-tv.js");
  // (REV 124: the TV too, from the title page's list veraTvList keeps)
  assert.match(t, /veraNext: switched\?\.retry\?\.veraNext \?\? api\.streams\.order\(videoId\),/);
  assert.match(t, /veraRelease: \[stream\.name, stream\.description \|\| stream\.title, pending\.resume && stream\.behaviorHints\?\.filename\]\.filter\(Boolean\)/);
  // (REV 144: only a decoder's or the audio output's failure counts against a kind: isDecoderFailure)
  // (the label the traits are read from is describeStream's, without a resumed stream's file name: veraTraitLabel)
  assert.match(t, /const veraLabel = closing\.veraTraitLabel \|\| closing\.veraRelease;\n\s+if \(!onTv && isDecoderFailure\(veraFailed, error, veraResumed\)\) api\.streams\.playNote\(veraLabel, true\);\n\s+else if \(!error && \(closing\.veraPlayedMs \|\| 0\) - \(closing\.veraTvMs \|\| 0\) >= 120000\) api\.streams\.playNote\(veraLabel, false\);/);
  assert.match(t, /veraTraitLabel: \[stream\.name, stream\.description \|\| stream\.title\]\.filter\(Boolean\)\.join\("\\n"\),/);
  assert.match(t, /function isDecoderFailure\(code, err, resumed\) \{\n\s+const kind = String\(code \|\| ""\)\.toUpperCase\(\);\n\s+if \(kind\) return \/\^ERROR_CODE_\(\?:DECOD\|AUDIO_TRACK\)\/\.test\(kind\);/);
  assert.match(t, /closeHandoff\(c\.timeMs[^\n]+c\.playbackId, c\.veraFailed, c\.veraRendered, c\.veraLogCode, c\.nextToken \|\| 0, c\.veraTarget, veraOfferOf\(c\), c\.veraNativePlayedMs\)/);
  const bus = read("main/java/com/notdxbi/dxbi/tv/PlaybackBus.kt");
  assert.match(bus, /\.put\("veraFailed", veraFailed \?: JSONObject\.NULL\)/);
  assert.match(bus, /\.put\("veraTried", stream\.optJSONArray\("veraTried"\)\)/);
  const p = read("main/java/com/notdxbi/dxbi/tv/PlayerActivity.kt");
  assert.match(p, /PlaybackBus\.closed\(position, duration, ended, error, next, veraPlaybackId, veraFailed, veraRendered, veraLogCode, creditsAt, nextToken, atZero, veraHeard = extras\?\.heard\)/);
});

test("REV 144: only a decoder's or the audio output's failure counts (isDecoderFailure)", { skip: askip }, () => {
  assert.equal(isDecoderFailure("ERROR_CODE_DECODING_FAILED", "", false), true);
  assert.equal(isDecoderFailure("ERROR_CODE_DECODER_INIT_FAILED", "", false), true);
  assert.equal(isDecoderFailure("ERROR_CODE_AUDIO_TRACK_INIT_FAILED", "", false), true);
  for (const code of ["ERROR_CODE_IO_NETWORK_CONNECTION_FAILED", "ERROR_CODE_IO_BAD_HTTP_STATUS", "ERROR_CODE_PARSING_CONTAINER_MALFORMED",
    "ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED", "ERROR_CODE_IO_VERA_BANDWIDTH", "ERROR_CODE_UNSPECIFIED"]) {
    assert.equal(isDecoderFailure(code, "decoder", true), false, code);
  }
  assert.equal(isDecoderFailure(null, "the file format isn't supported", true), true);
  assert.equal(isDecoderFailure(null, "MediaCodecVideoRenderer error, decoder init failed", true), true);
  assert.equal(isDecoderFailure(null, "the file format isn't supported", false), false, "a fresh start's error has a code");
  assert.equal(isDecoderFailure(null, "UnrecognizedInputFormatException: None of the available extractors could read the stream", true), false);
  assert.equal(isDecoderFailure(null, "ParserException: malformed container format", true), false);
});
