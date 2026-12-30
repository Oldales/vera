// PickerSpec §9: porn and VR copies never reach a title that isn't adult, even with 18+ on, and film copies whose
// names don't name the film rank below the ones that do (the Arrival case: a 4K porn file with "Arrival" in its
// name was the best stream). Also the ⋮ "Wrong video" rule: veraStreamRules.withWrong.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createTestHost } from "../../reco/host.js";
import { createMoods } from "../../reco/moods.js";
import { createStreamPipeline, createStreamPicker, veraNormalizeStreams, veraStreamMatchesVideo, veraOnlyThisEpisode, veraStreamRules } from "../../picker/index.js";

const mk = (fn, extra = {}) => ({ st: { name: "AIOStreams", description: fn, behaviorHints: { filename: fn }, ...extra }, d: {} });

// What happens to each file: "keep", "demote" (kept, ranked below) or "drop"
function fate(meta, files, video = { videoId: meta.id, type: meta.type }) {
  const list = files.map((f) => (typeof f === "string" ? mk(f) : f));
  const kept = list.slice();
  veraOnlyThisEpisode(kept, { metaItem: { content: { type: "Ready", content: meta } } }, video, { aiVerdictAdapter: null, aliasAdapter: {}, log() {} });
  return list.map((x) => (kept.includes(x) ? (x.d.offTitle ? "demote" : "keep") : "drop"));
}

const bridgeSource = (file) => readFileSync(new URL("../../phone/" + file + "-bridge.js", import.meta.url), "utf8");
const phoneBridge = (context) => vm.runInNewContext("({" + bridgeSource("controls").split("      } : {}),")[0] + bridgeSource("streams") + "})", context);

const ARRIVAL = { id: "tt2543164", name: "Arrival", type: "movie", releaseInfo: "2016" };

describe("PickerSpec §9: adult and VR copies on titles that aren't adult", () => {
  test("Arrival: the VR porn file that ranked first is dropped; real copies stay", () => {
    assert.deepEqual(fate(ARRIVAL, [
      "VRinAsia_Fuze_Thai Province Girl Gets Banged On Her Arrival In Bangkok_4096p_LR_180.mp4",
      "Arrival (2016) UHDRip 2160p HEVC HDR ITA DTS-HD MA 5.1 ENG DTS-HD MA 7.1 PirateMKV.mkv",
      "Arrival.2016.2160p.4K.BluRay.x265.10bit.AAC5.1-[YTS.MX].mkv",
      "www.1TamilMV.mx - Arrival (2016) 1080p BluRay x264.mkv",
      "[TGx] Arrival 2016 1080p.mkv",
      "Arrival.2016.1080p.3D.HSBS.BluRay.x264.mkv",
    ]), ["drop", "keep", "keep", "keep", "keep", "keep"]);
  });
  test("a clean file name with a porn description is dropped too", () => {
    assert.deepEqual(fate(ARRIVAL, [mk("Arrival 2016 1080p.mkv", { description: "Hot MILF gets fucked\nArrival 2016 1080p.mkv" })]), ["drop"]);
  });
  test("titles whose own name has such a word keep their copies (xXx, Stepmom)", () => {
    assert.deepEqual(fate({ id: "tt0295701", name: "xXx", type: "movie", releaseInfo: "2002" }, ["xXx.2002.1080p.BluRay.x264.mkv"]), ["keep"]);
    assert.deepEqual(fate({ id: "tt0120686", name: "Stepmom", type: "movie", releaseInfo: "1998" }, ["Stepmom.1998.1080p.WEB-DL.mkv"]), ["keep"]);
  });
  test("adult metadata needs an opt-in and that opt-in never unlocks a normal title's adult streams", (t) => {
    const adult = { ...ARRIVAL, genres: ["Adult"] };
    const files = ["Arrival.2016.XXX.1080p.mp4", "Arrival.2016.1080p.mkv"];
    assert.deepEqual(fate(adult, files), ["drop", "drop"]);
    assert.deepEqual(fate({ ...ARRIVAL, rated: "R18+" }, files), ["drop", "keep"]);
    globalThis.veraSearch = { allowAdult: () => true };
    t.after(() => { delete globalThis.veraSearch; });
    assert.deepEqual(fate(adult, files), ["keep", "keep"]);
    assert.deepEqual(fate(ARRIVAL, files), ["drop", "keep"]);
    assert.deepEqual(fate({ ...ARRIVAL, name: "360" }, ["360.LR_180.mp4"]), ["drop"]);
    assert.deepEqual(fate({ ...ARRIVAL, rated: "NC-17" }, files), ["drop", "keep"]);
  });
  test("Settings bridge defaults off, isolates viewers, and refuses kids and age caps", () => {
    const host = createTestHost();
    const veraSearch = createMoods({ host, ai: {} });
    const phone = phoneBridge({ veraSearch });
    const state = () => phone.veraMoodsState().adultContent;
    assert.deepEqual(state(), { available: true, on: false });
    assert.equal(phone.veraAdultContent(true).adultContent.on, true);
    host._setViewer({ id: "v2" });
    assert.deepEqual(state(), { available: true, on: false });
    for (const [kids, age] of [[true, 0], [false, 13]]) {
      host._setViewer({ id: "v2", kids }, age);
      assert.deepEqual(phone.veraAdultContent(true).adultContent, { available: false, on: false });
    }
    host._setViewer({ id: "v2" });
    assert.equal(state().on, false);
    host._setViewer({ id: "v1" });
    assert.equal(state().on, true);
    assert.equal(phone.veraAdultContent(false).adultContent.on, false);
  });
  test("unknown titles, incomplete series, folder names, labels and resume all get the same gate", () => {
    const label = { name: "XXX", url: "https://example.invalid/file" };
    assert.equal(veraStreamMatchesVideo(label, "unknown"), false);
    assert.equal(veraStreamMatchesVideo(label, "tt123:1:1", { type: "series", videos: [] }), false);
    assert.equal(veraStreamMatchesVideo({ ...label, name: "English" }, "unknown"), true);
    assert.equal(veraNormalizeStreams([{ st: label }], { state: { metaItem: { content: { type: "Loading" } } } }).length, 0);
    assert.deepEqual(fate({ type: "series" }, ["XXX/movie.mp4", "Series.S01E01.mkv"]), ["drop", "keep"]);
  });
  test("a 4K impostor cannot beat a named 1080p release or survive as a spare", () => {
    const { veraPick } = createStreamPicker({ settings: {} });
    const raw = ["VRinAsia.Arrival.LR_180.mp4", "Other.Film.2016.mkv", "Arrival.2016.1080p.mkv"].map((name) =>
      mk(name, { url: "https://example.invalid/" + name }));
    const items = veraNormalizeStreams(raw, { meta: ARRIVAL, type: "movie", describeStream: (_, text) =>
      ({ res: text.includes("1080p") ? 1080 : 2160, instant: true, langs: [] }) });
    assert.equal(items.length, 2);
    assert.equal(veraPick.choose([items[0]], null), null, "a lone mismatch needs a manual choice");
    assert.equal(veraPick.choose(items, null).item.st, raw[2].st);
    assert.equal(veraPick.order(items)[0].st, raw[2].st);
    assert.equal(veraPick.whyAhead(items[1], items[0]), "offTitle");
    assert.deepEqual(veraPick.spares(items, items[1]), []);
    items[1].d.instant = false;
    assert.equal(veraPick.choose(items, null).item, items[1]);
    assert.equal(veraPick.order(items)[0], items[1]);
    assert.equal(veraPick.compareHead(items[1], items[0]) < 0, true);
    assert.equal(veraPick.whyAhead(items[1], items[0]), "offTitle");
    assert.deepEqual(veraPick.spares(items, items[1]), []);
    assert.deepEqual(createStreamPipeline().buildProbeCandidates(items, items[1]), [items[1]]);
    assert.equal(veraPick.select({ items, isMovie: true, resuming: true, videoId: ARRIVAL.id,
      routeHealth: { find: (list) => list.find((x) => x.d.offTitle) } }).item, items[1]);
  });
});

describe("film copies whose names don't name the film rank lower", () => {
  test("Arrival: names that never say Arrival, or don't start with it, are demoted, not dropped", () => {
    assert.deepEqual(fate(ARRIVAL, [
      "Thai Girl Arrival.mp4",
      "luriva.mp4",
      "A.Chegada.2017.2160p.4K.BluRay.6CH.x265.DUAL-WWW.BLUDV.COM.mkv",
    ]), ["demote", "demote", "demote"]);
  });
  test("only safe off-title words reach the optional AI check", () => {
    const other = mk("Another.Movie.Arrival.2016.mkv");
    const unsafe = mk("Another.Movie.user@example.com.Arrival.2016.mkv");
    const noFile = { st: { name: "2160p" }, d: {} };
    assert.deepEqual(fate(ARRIVAL, [other, unsafe, noFile, "Arrival.%58%58%58.2016.mkv"]),
      ["demote", "demote", "demote", "drop"]);
    assert.equal(other.d.veraFilmFrag, "another movie");
    assert.equal(unsafe.d.veraFilmFrag, "");
    assert.deepEqual(fate({ ...ARRIVAL, name: "Lost in Translation" }, ["Lost.In.Translation.1080p.mkv"]), ["keep"]);
  });
  test("a long title's short form counts as naming it; a leftover piece doesn't", () => {
    assert.deepEqual(fate({ id: "tt0076759", name: "Star Wars: Episode IV - A New Hope", type: "movie", releaseInfo: "1977" }, [
      "Star.Wars.A.New.Hope.1977.1080p.BluRay.x264.mkv",
      "Star.Wars.Episode.IV.A.New.Hope.1977.2160p.mkv",
      "A.New.Hope.1977.720p.mkv",
    ]), ["keep", "keep", "demote"]);
  });
  test("The Mist: a name without the leading The still names it", () => {
    assert.deepEqual(fate({ id: "tt0884328", name: "The Mist", type: "movie", releaseInfo: "2007" }, ["The.Mist.2007.1080p.mkv", "Mist.2007.720p.mkv", "Fog.2007.720p.mkv"]), ["keep", "keep", "demote"]);
  });
});

describe("veraStreamRules.withWrong: ⋮ Wrong video adds one copy's own name to Hide streams with", () => {
  const FILE = "VRinAsia_Fuze_Thai Province Girl Gets Banged On Her Arrival In Bangkok_4096p_LR_180.mp4";
  test("a file name joins the viewer's own words", () => {
    assert.equal(veraStreamRules.withWrong("CAM, HEVC", FILE), "CAM, HEVC, file=" + FILE);
    assert.equal(veraStreamRules.withWrong("", "video.mkv"), null);
    assert.equal(veraStreamRules.withWrong("", "https://example.invalid/auth.mkv"), null);
  });
  test("already there (any case): the list stays as it is", () => {
    assert.equal(veraStreamRules.withWrong("CAM, file=" + FILE.toUpperCase(), FILE), "CAM, file=" + FILE.toUpperCase());
  });
  test("a name too general to mean one copy is refused: it would hide the real film too", () => {
    assert.equal(veraStreamRules.withWrong("CAM", "Arrival 2016"), null);
    assert.equal(veraStreamRules.withWrong("CAM", ""), null);
    assert.equal(veraStreamRules.withWrong("", "A long release name without a file ending"), null);
  });
  test("a name the list can't hold whole is refused (comma, semicolon, line break, over 200 letters)", () => {
    assert.equal(veraStreamRules.withWrong("", "Film, Part 1.mkv"), null);
    assert.equal(veraStreamRules.withWrong("", "Film; Part 1.mkv"), null);
    assert.equal(veraStreamRules.withWrong("", "Film\nPart 1.mkv"), null);
    assert.equal(veraStreamRules.withWrong("", "a".repeat(197) + ".mkv"), null);
  });
  test("a full list preserves every rule, including manually entered files", () => {
    const words = Array.from({ length: 39 }, (_, i) => "word" + i);
    const full = ["old.copy.mkv", ...words].join(", ");
    assert.equal(veraStreamRules.withWrong(full, "new.copy.mkv"), null);
  });
  test("file rules survive the download fallback and leave unrelated library files alone", async () => {
    const settings = { veraStreamHide: "File=Wrong.mkv, HEVC" };
    const picker = createStreamPicker({ settings });
    const blocked = mk("WRONG.mkv", { url: "https://example.invalid/wrong" });
    for (const mode of ["download", "download-small"]) {
      const result = picker.selectPlaybackStreams({ items: [blocked], hints: { mode } });
      assert.equal(result.choice, null);
      assert.deepEqual(result.shown, []);
    }
    const phone = phoneBridge({
      phoneStreams: null, settings, IN_TV: false, quickPlay: {},
      core: () => ({ getState: async () => null }),
      veraStreamPicker: createStreamPipeline({ picker }),
      veraStreamRules: picker.veraStreamRules, veraPick: picker.veraPick,
    });
    phone.libraryStreams = async () => [{ filename: "wrong.mkv" }, { filename: "My.HEVC.mkv" }];
    const result = await phone.streams();
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].filename, "My.HEVC.mkv");
  });
  test("two overlapping reports cannot silently overwrite each other", async () => {
    const settings = { veraStreamHide: "CAM" };
    const items = ["First.mkv", "Second.mkv"].map((file, i) => mk(file, { deepLinks: { player: "#/player/" + i } }));
    const { veraStreamRules: rules } = createStreamPicker({ settings });
    const phone = phoneBridge({
      settings, sharedSettings: { applying: false }, veraStreamRules: rules, phoneStreams: { items },
      API: { getSetting: async (k) => settings[k], saveSetting: async (k, v) => { settings[k] = v; } },
    });
    const report = (i) => phone.veraStreamWrong(i, { filename: rules.fileName(items[i]), play: items[i].st.deepLinks.player });
    assert.deepEqual(await Promise.all([report(0), report(1)]), [true, false]);
    assert.equal(settings.veraStreamHide, "CAM, file=First.mkv");
    assert.equal(await report(1), true);
    assert.equal(settings.veraStreamHide, "CAM, file=First.mkv, file=Second.mkv");
  });
  test("the phone saves only the selected file, checks persistence, and filters future lists", async () => {
    const settings = { veraStreamHide: "CAM" };
    const { veraStreamRules: rules } = createStreamPicker({ settings });
    const item = mk("Arrival.2016.mkv", { deepLinks: { player: "#/player/1" } });
    const want = { filename: item.st.behaviorHints.filename, play: item.st.deepLinks.player };
    const API = { saveSetting: (key, v) => { settings[key] = v; }, getSetting: (key) => settings[key] };
    const sharedSettings = { applying: true };
    const phone = phoneBridge({
      settings, API, sharedSettings, veraStreamRules: rules, phoneStreams: { items: [item] },
    });
    assert.equal(await phone.veraStreamWrong(0, want), false);
    assert.equal(settings.veraStreamHide, "CAM");
    sharedSettings.applying = false;
    assert.equal(await phone.veraStreamWrong(0, { ...want, play: "#/player/other" }), false);
    assert.equal(await phone.veraStreamWrong(0, want), true);
    assert.equal(settings.veraStreamHide, "CAM, file=Arrival.2016.mkv");
    assert.equal(rules.hidden(mk("arrival.2016.MKV")), true);
    const other = mk("New.Arrival.2016.mkv");
    assert.deepEqual(rules.keep([item, other, mk("Another.CAM.mp4")]), [other]);
    API.getSetting = () => "";
    assert.equal(await phone.veraStreamWrong(0, want), false);
  });
});
