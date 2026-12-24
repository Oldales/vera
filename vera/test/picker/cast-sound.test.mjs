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
    ["1080p NF WEB-DL DDP5.1 H.264", "dolby"], ["DDPA5.1", "dolby"], ["DD+ 5.1", "dolby"], ["DD5.1", "dolby"], ["DD 5.1", "dolby"], ["DD-5.1", "dolby"],
    ["EAC3", "dolby"], ["E-AC-3", "dolby"], ["AC3", "dolby"], ["AC-3", "dolby"], ["Dolby Digital Plus", "dolby"], ["Atmos", "dolby"],
    ["Film_2019_1080p_DTS_x264", "dts"], ["1080p_DDP5.1", "dolby"], ["DDPlus5.1", "dolby"], ["DD51", "dolby"], ["DD.EX.5.1", "dolby"],
    ["Dolby 5.1", "dolby"], ["AC4", "dolby"], ["OPUS5.1", "plain"], ["AAC2.0", "plain"], ["HE-AAC", "plain"], ["AAC", "plain"], ["Opus", "plain"], ["FLAC2.0", "plain"], ["MP3", "plain"],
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
    const go = (resuming, casting) => selectPlaybackStreams({ items: [DDP, AAC], videoId: "tt1", isMovie: true, options: {}, routeHealth, resuming, hints: { useLastStream: true }, casting }).item;
    assert.equal(go(true, false), DDP);
    assert.equal(go(true, true), AAC);
    assert.equal(go(false, true), AAC);
    veraPick.casting = true;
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
  test("only the list asked for a TV is picked for one: nothing is left on after it, or after an error", () => {
    const { veraPick, selectPlaybackStreams } = load();
    const go = (casting) => selectPlaybackStreams({ items: [AAC, DTS4K], videoId: "tt1", options: {}, casting }).item;
    assert.equal(go(true), AAC);
    assert.equal(veraPick.casting, false);
    assert.equal(go(false), DTS4K);
    assert.throws(() => veraPick.withCasting(true, () => { throw new Error("x"); }));
    assert.equal(veraPick.casting, false);
  });
  test("a torrent, which only the phone can play, never takes the TV's place", () => {
    const { selectPlaybackStreams } = load();
    const torrent = (x) => ({ ...x, torrent: true, st: { ...x.st, url: undefined, infoHash: "a" }, hint: { ...x.hint, infoHash: "a" } });
    const go = (items, casting = true) => selectPlaybackStreams({ items, videoId: "tt1", options: { torrents: true }, casting });
    const T1080 = torrent(AAC);
    assert.equal(go([DTS4K, T1080]).item, DTS4K, "cast, with its warning, as before");
    assert.equal(go([DDP, torrent(stream("Film.2160p.WEB-DL.AAC.mkv"))]).item, DDP);
    assert.ok(!go([DTS4K, DDP, T1080]).spares.includes(T1080));
    assert.equal(go([T1080]).item, T1080, "nothing the TV can reach: the torrent, on the phone");
    const WRONG = stream("Other.Film.2160p.WEB-DL.AAC.mkv", { offTitle: true });
    assert.equal(go([WRONG, T1080]).item, T1080, "another film is no reason to leave it out");
    const HINDI = stream("Film.2160p.WEB-DL.AAC.Hindi.mkv", { langs: ["Hindi"] });
    assert.equal(go([HINDI, T1080]).item, T1080, "nor one in another language");
    const KOREAN = stream("Film.1080p.WEB-DL.AAC.Korean.mkv", { langs: ["Korean"] });
    const T4KOREAN = torrent(stream("Film.2160p.WEB-DL.AAC.Korean.mkv", { langs: ["Korean"] }));
    assert.equal(go([KOREAN, T4KOREAN]).item, KOREAN, "a film only in Korean: the TV's copy is in as good a language");
    assert.equal(go([KOREAN, T4KOREAN], false).item, T4KOREAN, "not casting: as ever");
    const show = (items) => selectPlaybackStreams({ items, videoId: "tt1:1:1", isMovie: false, options: { torrents: true }, casting: true, memory: { langs: ["Japanese"], res: 1080 } }).item;
    const JAPANESE = stream("Show.S01E01.1080p.WEB-DL.AAC.Japanese.mkv", { langs: ["Japanese"] });
    const T4JAPANESE = torrent(stream("Show.S01E01.2160p.WEB-DL.AAC.Japanese.mkv", { langs: ["Japanese"] }));
    assert.equal(show([JAPANESE, T4JAPANESE]), JAPANESE, "a series remembered in Japanese");
    assert.equal(show([AAC, T4JAPANESE]), T4JAPANESE, "the remembered language only as a torrent: on the phone");
    assert.equal(show([AAC, JAPANESE, T4JAPANESE]), JAPANESE);
    const JAPDTS = stream("Show.S01E01.1080p.BluRay.DTS.Japanese.mkv", { langs: ["Japanese"] });
    assert.equal(show([AAC, JAPDTS, T4JAPANESE]), T4JAPANESE, "never English for want of a Japanese sound the TV plays");
    assert.equal(show([JAPDTS, T4JAPANESE]), JAPDTS, "cast, with its warning");
    const quiet = stream("Film.1080p.WEB-DL.mkv", { instant: false }), top = torrent(stream("Film.2160p.WEB-DL.AAC.mkv", { instant: false }));
    assert.equal(go([quiet, top], false).item, top, "not casting: torrents as ever");
    assert.equal(go([quiet, top], true).item, quiet);
  });
});

describe("leaving torrents out never lets another film in", () => {
  const WRONG = stream("Other.Film.1080p.WEB-DL.AAC2.0.mkv", { offTitle: true });
  const T = { ...AAC, torrent: true, st: { ...AAC.st, url: undefined, infoHash: "a", deepLinks: { player: "#/player/torrent" } }, hint: { ...AAC.hint, infoHash: "a" } };
  const go = (picker, items, extra = {}) => picker.selectPlaybackStreams({ items, videoId: "tt1", isMovie: true, options: { torrents: true }, casting: true, ...extra }).item;
  test("the right film's direct stream is one this phone can't decode", () => {
    const picker = createStreamPicker({ settings: { veraMaxRate: "0", veraHdrScreen: "auto" }, win: { matchMedia: () => ({ matches: true }), __dxbiTv: { deviceInfo: () => ({ phone: true, veraDecoders: { dv: false } }) } } });
    const DV = stream("Film.2160p.WEB-DL.DV.AAC.mkv", { dv: true });
    assert.equal(picker.veraPick.decodes(DV.d), false);
    assert.equal(go(picker, [DV, T, WRONG]), T);
    assert.equal(go(picker, [DV, T]), T);
  });
  test("the right film's torrent already failed", () => {
    const routeHealth = { find: () => null, remembers: () => false, isFailedRoute: (_id, link) => link === "#/player/torrent" };
    for (const casting of [true, false]) assert.equal(go(load(), [T, WRONG], { routeHealth, casting }), null);
  });
});

describe("another film never takes the right one's place because of its sound", () => {
  const { veraPick, selectPlaybackStreams } = load();
  const WRONG = stream("Other.Film.1080p.WEB-DL.AAC2.0.mkv", { offTitle: true });
  const WRONG4K = stream("Other.Film.2160p.WEB-DL.AAC2.0.mkv", { offTitle: true });
  for (const casting of [true, false]) test(casting ? "casting" : "not casting", () => {
    const sel = selectPlaybackStreams({ items: [WRONG4K, TRUEHD, WRONG], videoId: "tt1", isMovie: true, options: {}, casting });
    assert.equal(sel.item, TRUEHD);
    assert.equal(sel.ordered[0], TRUEHD);
    assert.ok(sel.spares.every((x) => !x.d.offTitle));
  });
  test("order, compare(), stages and the reason agree", () => veraPick.withCasting(true, () => {
    assert.ok(veraPick.compare(TRUEHD, WRONG4K, {}) < 0);
    assert.equal(veraPick.order([WRONG4K, TRUEHD, WRONG], {})[0], TRUEHD);
    assert.deepEqual(veraPick.stages([WRONG4K, TRUEHD], {}).eligible, [TRUEHD]);
    assert.equal(veraPick.whyAhead(TRUEHD, WRONG4K, {}), "offTitle");
  }));
});

test("the phone says whether a TV is connected with each list it asks for, and the cast says its sound", () => {
  const read = (p) => readFileSync(join(repoRoot, p), "utf8");
  const bridge = read("vera/phone/streams-bridge.js");
  assert.match(bridge, /const veraCasting = !!\(arguments\[1\] && arguments\[1\]\.casting\);/);
  assert.match(bridge, /casting: veraCasting,\r?\n\s+\}\);/);
  assert.doesNotMatch(bridge, /veraPick\.casting\s*=/, "never left on");
  assert.match(read("tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/Stremio.kt"), /\.put\("casting", casting\)/);
  assert.match(read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/DetailScreen.kt"), /val tvConnected = rememberCasting\(\)[\s\S]{0,400}val casting = tvConnected && !downloadMode && !onPhone/);
  assert.match(read("vera/bridge/playback/payload.js"), /veraSound: typeof api\.streams\.soundOfLabel/);
});
