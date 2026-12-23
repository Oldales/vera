// REV 229: while a TV is connected, Play picks a stream whose sound the TV plays (PickerSpec.lean, point 12): DTS and
// TrueHD only when nothing else plays, Dolby after sound every cast device plays, at the same resolution only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { createStreamPicker, veraExtra, veraSoundOf } from "../../picker/core.js";
import { repoRoot } from "../repo.mjs";

const load = (settings = {}) => createStreamPicker({ settings: { veraMaxRate: "0", veraHdrScreen: "auto", ...settings }, win: { matchMedia: () => ({ matches: true }) } });

const stream = (file, d = {}) => ({
  st: { name: "Addon", url: "https://cdn.example/" + file, behaviorHints: { filename: file }, deepLinks: { player: "#/player/" + encodeURIComponent(file) } },
  addon: "Addon", torrent: false, hint: { filename: file },
  d: {
    res: /2160p/.test(file) ? 2160 : /720p/.test(file) ? 720 : 1080, instant: true, pending: false, clip: false, source: "WEB",
    hdr: false, dv: false, lesser: false, rate: 10, rateEst: false, size: 4e9, seeds: 0, langs: ["English"], provider: "RD",
    codec: "H.264", veraTraits: [], sound: veraSoundOf(file), ...d,
  },
});
const DTS4K = stream("Film.2160p.BluRay.REMUX.DTS-HD.MA.5.1.mkv");
const TRUEHD = stream("Film.1080p.BluRay.TrueHD.7.1.Atmos.mkv");
const DDP4K = stream("Film.2160p.WEB-DL.DDP5.1.Atmos.mkv");
const DDP = stream("Film.1080p.WEB-DL.DDP5.1.mkv");
const AAC = stream("Film.1080p.WEBRip.AAC2.0.mkv", { webRip: true, rate: 3 });
const QUIET = stream("Film.1080p.WEB-DL.mkv");
const pick = (veraPick, items, memory = null) => veraPick.choose(items, memory, {})?.item;

describe("what a stream says its sound is", () => {
  for (const [text, want] of [
    ["Film.2023.1080p.BluRay.DTS.x264-GRP.mkv", "dts"], ["DTS-HD MA 7.1", "dts"], ["DTS5.1", "dts"], ["DTS:X", "dts"], ["DTSX", "dts"],
    ["DTS-ES", "dts"], ["TrueHD.7.1.Atmos", "dts"], ["TrueHD7.1", "dts"], ["DTS and AAC", "dts"],
    ["1080p NF WEB-DL DDP5.1 H.264", "dolby"], ["DDPA5.1", "dolby"], ["DD+ 5.1", "dolby"], ["DD5.1", "dolby"], ["DD 5.1", "dolby"],
    ["EAC3", "dolby"], ["E-AC-3", "dolby"], ["AC3", "dolby"], ["AC-3", "dolby"], ["Dolby Digital Plus", "dolby"], ["Atmos", "dolby"],
    ["AAC2.0", "plain"], ["HE-AAC", "plain"], ["AAC", "plain"], ["Opus", "plain"], ["FLAC2.0", "plain"], ["MP3", "plain"],
    ["Film.2160p.WEB-DL.Dolby.Vision.HEVC", ""], ["Film.1080p.WEB.h264-GRP", ""], ["Dodgeball.2004.1080p", ""], ["Addts", ""], ["", ""],
  ]) test(`${JSON.stringify(text)}: ${want || "doesn't say"}`, () => assert.equal(veraSoundOf(text), want));
  test("read from the file's name too, with the rest of the stream's details", () => {
    assert.equal(veraExtra("1080p", 0, "WEB", 1080, { filename: "Film.1080p.WEB.DDP5.1.mkv" }).sound, "dolby");
  });
});

describe("the pick while casting", () => {
  test("nothing is cast: the sound changes nothing (not_casting_changes_nothing)", () => {
    const { veraPick } = load();
    assert.equal(veraPick.casting, false);
    for (const x of [DTS4K, TRUEHD, DDP, AAC, QUIET]) {
      assert.equal(veraPick.playable(x.d), true);
      assert.equal(veraPick.castTier(x.d), 2);
    }
    assert.equal(pick(veraPick, [AAC, DDP, DTS4K]), DTS4K);
    assert.equal(pick(veraPick, [AAC, DDP]), DDP, "the better source, as ever");
  });
  test("DTS and TrueHD only when nothing else is listed (cast_pick_is_heard)", () => {
    const { veraPick } = load();
    veraPick.casting = true;
    assert.equal(pick(veraPick, [DTS4K, TRUEHD, AAC]), AAC);
    assert.equal(pick(veraPick, [DTS4K, DDP]), DDP);
    assert.equal(pick(veraPick, [DTS4K, QUIET]), QUIET);
    assert.equal(pick(veraPick, [DTS4K, TRUEHD]), DTS4K, "still something to play");
  });
  test("Dolby after AAC at the same resolution, never below a lower one", () => {
    const { veraPick } = load();
    veraPick.casting = true;
    assert.equal(pick(veraPick, [DDP, AAC]), AAC);
    assert.equal(pick(veraPick, [DDP, QUIET]), QUIET);
    assert.equal(pick(veraPick, [QUIET, AAC]), AAC);
    assert.equal(pick(veraPick, [DDP4K, AAC]), DDP4K, "4K Dolby before 1080p AAC: many TVs play it");
    assert.equal(veraPick.whyAhead(AAC, DDP, {}), "playable");
  });
  test("Best match's order and Just press Play agree, and compare() agrees with the sort", () => {
    const { veraPick } = load();
    for (const casting of [false, true]) {
      veraPick.casting = casting;
      const all = [DTS4K, TRUEHD, DDP4K, DDP, AAC, QUIET];
      const order = veraPick.order(all, {});
      assert.equal(order[0], pick(veraPick, all));
      for (let i = 1; i < order.length; i++) assert.ok(veraPick.compare(order[i - 1], order[i], {}) <= 0, `${casting} ${i}`);
    }
  });
  test("last time's Dolby stream gives way to one the TV plays, resuming too", () => {
    const { veraPick, selectPlaybackStreams } = load();
    const routeHealth = { find: () => DDP, remembers: () => true, isFailedRoute: () => false };
    const go = (resuming) => selectPlaybackStreams({ items: [DDP, AAC], videoId: "tt1", isMovie: true, options: {}, routeHealth, resuming, hints: { useLastStream: true } }).item;
    assert.equal(go(true), DDP);
    veraPick.casting = true;
    assert.equal(go(true), AAC);
    assert.equal(go(false), AAC);
    assert.equal(pick(veraPick, [DDP, AAC], { filename: DDP.hint.filename, langs: ["English"], res: 1080 }), AAC, "a series' remembered file");
  });
  test("Play doesn't start early on a sound the TV may not play", () => {
    const { veraPick } = load();
    const quick = (x) => veraPick.quickStart(x, Infinity, { _target: 0, _net: 0 });
    const top = (x) => ({ ...x, d: { ...x.d, res: 2160 } });
    assert.equal(quick(top(DDP)), true);
    veraPick.casting = true;
    assert.equal(quick(top(DDP)), false);
    assert.equal(quick(top(AAC)), true);
  });
  test("a download is picked for the phone, and casting is still on after it", () => {
    const { veraPick, selectPlaybackStreams } = load();
    veraPick.casting = true;
    assert.equal(selectPlaybackStreams({ items: [AAC, DTS4K], options: {}, hints: { mode: "download" } }).item, DTS4K);
    assert.equal(veraPick.casting, true);
  });
});

test("the phone says whether a TV is connected with each list it asks for, and the cast says its sound", () => {
  const read = (p) => readFileSync(join(repoRoot, p), "utf8");
  assert.match(read("vera/phone/streams-bridge.js"), /veraPick\.casting = !!\(arguments\[1\] && arguments\[1\]\.casting\);\r?\n\s+const sel = veraStreamPicker\.selectStreams/);
  assert.match(read("tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/Stremio.kt"), /\.put\("casting", DevicePlatform\.castConnected\(app\)\)/);
  assert.match(read("vera/bridge/playback/payload.js"), /veraSound: typeof api\.streams\.soundOfLabel/);
});
