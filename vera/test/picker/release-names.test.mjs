// Real-looking release names against the title they were listed for (PickerSpec.lean numberFits, classifyNumber,
// tagCovers, classifySeasonPack, filmOffTitle): each is kept, dropped, a pack (multiEp) or, for a film, offTitle
// (kept, below the copies that name the film).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { veraEpTags, veraIsMultiEp, veraOnlyThisEpisode, veraStreamMatchesVideo } from "../../picker/normalize.js";

const show = (id, name, seasons, titles = {}, extra = {}) => ({
  id, type: "series", name, genres: ["Drama"], ...extra,
  videos: seasons.flatMap((n, i) => Array.from({ length: n }, (_, e) => ({
    id: `${id}:${i + 1}:${e + 1}`, season: i + 1, episode: e + 1, title: titles[`${i + 1}:${e + 1}`] || `Episode ${e + 1}`,
  }))),
});
const film = (name, year, extra = {}) => ({ id: "tt1000001", type: "movie", name, releaseInfo: String(year), ...extra });

// what the list makes of [file], alone or beside [others]
function verdict(meta, videoId, file, others = []) {
  const items = [file, ...others].map((f) => ({ st: { url: `https://x.test/${f}`, behaviorHints: { filename: f } }, d: {} }));
  const mine = items[0];
  veraOnlyThisEpisode(items, { metaItem: { content: { type: "Ready", content: meta } } }, { videoId, type: meta.type }, { aliasAdapter: {}, aiVerdictAdapter: {} });
  if (!items.includes(mine)) return "dropped";
  return mine.d.multiEp ? "pack" : mine.d.offTitle ? "offTitle" : "kept";
}
function table(title, meta, videoId, rows, others) {
  describe(title, () => {
    for (const [file, want] of rows) test(`${file}: ${want}`, () => assert.equal(verdict(meta, videoId, file, others), want));
  });
}

const FRIEREN = show("tt22248376", "Frieren: Beyond Journey's End", [28, 10], {}, { veraAliases: { shows: ["Frieren", "Sousou no Frieren"], episodes: {} } });
const BAD = show("tt0903747", "Breaking Bad", [7, 13, 13, 13, 16], { "1:2": "Cat's in the Bag..." });
// (One Piece as catalogs have it: 20 seasons before season 21, whose 180th episode is the show's 1071st)
const PIECE = show("tt0388629", "One Piece", [61, 16, 14, 39, 13, 52, 33, 35, 73, 45, 26, 14, 101, 58, 62, 50, 56, 55, 74, 14, 197]);

table("an anime's first season, by its number (S1E5)", FRIEREN, "tt22248376:1:5", [
  ["[SubsPlease] Sousou no Frieren - 05 (1080p) [ABCD1234].mkv", "kept"],
  ["[Group] Frieren - 05v2 [1080p].mkv", "kept"],
  ["[Group]_Frieren_-_05_[1080p].mkv", "kept"],
  ["Frieren.EP05.1080p.WEB.mkv", "kept"],
  ["Frieren - 05 - The Phantoms of the Dead [1080p].mkv", "kept"],
  ["Frieren - S01E05 - 1080p.mkv", "kept"],
  ["Frieren - 1080p WEB-DL.mkv", "kept"],
  ["Frieren 1080p WEB-DL AAC - 2.0.mkv", "kept"],
  ["Frieren - 3 Brothers.mkv", "kept"],
  ["Frieren - 2023 [1080p].mkv", "kept"],
  ["[SubsPlease] Sousou no Frieren - 06 (1080p) [ABCD1234].mkv", "dropped"],
  ["[Group] Frieren - 12v2 [1080p].mkv", "dropped"],
  ["[Group]_Frieren_-_06_[1080p].mkv", "dropped"],
  ["Frieren - E06 [1080p].mkv", "dropped"],
  ["Frieren.EP06.1080p.WEB.mkv", "dropped"],
  ["Frieren.Episode.06.1080p.mkv", "dropped"],
  ["Frieren S2 - 05 [1080p].mkv", "dropped"],
  ["[Group] Frieren - 01-28 [Batch][1080p]", "pack"],
  ["[Group] Frieren - 06-28 [Batch][1080p]", "dropped"],
  ["Frieren.S01.1080p.BluRay", "pack"],
  ["Frieren.S02.1080p.WEB", "dropped"],
  ["Frieren.S01-S02.1080p.WEB", "pack"],
]);

table("its second season, numbered either way (S2E5, 33rd of the show)", FRIEREN, "tt22248376:2:5", [
  ["Frieren.S02E05.1080p.mkv", "kept"],
  ["[Group] Frieren S2 - 05 [1080p].mkv", "kept"],
  ["[Group] Frieren 2nd Season - 05 [1080p].mkv", "kept"],
  ["[Group] Frieren - 33 [1080p].mkv", "kept"],
  ["Frieren.S02E33.1080p.mkv", "kept"],
  ["Frieren.S01E33.1080p.mkv", "kept"],
  ["[Group] Frieren S2 - 06 [1080p].mkv", "dropped"],
  ["Frieren.S01E05.1080p.mkv", "dropped"],
  ["Frieren.S02E34.1080p.mkv", "dropped"],
]);

describe("a number past the season's last", () => {
  test("is another episode when a listed file carries this one's own", () => {
    assert.equal(verdict(FRIEREN, "tt22248376:2:5", "Frieren - 34 [1080p].mkv", ["Frieren - 33 [720p].mkv"]), "dropped");
  });
  test("stays when none does: the addons may count otherwise", () => {
    assert.equal(verdict(FRIEREN, "tt22248376:2:5", "Frieren - 34 [1080p].mkv"), "kept");
  });
});

table("a long show, numbered through (S21E180, the 1071st)", PIECE, "tt0388629:21:180", [
  ["[Group] One Piece - 1071 [1080p].mkv", "kept"],
  ["One.Piece.S21E1071.1080p.WEB.mkv", "kept"],
  ["One.Piece.S01E1071.1080p.WEB.mkv", "kept"],
  ["One.Piece.E1071.1080p.WEB.mkv", "kept"],
  ["[Group] One Piece - 1072 [1080p].mkv", "dropped"],
  ["One.Piece.S21E1072.1080p.WEB.mkv", "dropped"],
  ["One.Piece.S21E107.1080p.WEB.mkv", "dropped"],
  ["One Piece - 0001-1088 [Batch]", "pack"],
], ["One.Piece.S21E180.720p.mkv", "One Piece - 1071 [720p].mkv"]);

table("a long show, put in another season than the catalog's (S21E180, the 1071st)", PIECE, "tt0388629:21:180", [
  ["One.Piece.S22E1071.1080p.WEB.mkv", "kept"],
  ["One.Piece.S20E1071.1080p.WEB.mkv", "kept"],
  ["One.Piece.S22E1072.1080p.WEB.mkv", "dropped"],
], ["One Piece - 1071 [720p].mkv"]);
table("a long show in one long season (Kitsu, E1089)", show("kitsu:12", "One Piece", [1100]), "kitsu:12:1:1089", [
  ["One.Piece.S21E1089.1080p.WEB.mkv", "kept"],
  ["One.Piece.S22E1089.1080p.WEB.mkv", "kept"],
  ["[Group] One Piece - 1089 [1080p].mkv", "kept"],
  ["One.Piece.S21E1090.1080p.WEB.mkv", "dropped"],
  ["One.Piece.S21E108.1080p.WEB.mkv", "dropped"],
]);

table("a show's episode in its many spellings (S1E2)", BAD, "tt0903747:1:2", [
  ["Breaking.Bad.S01E02.1080p.WEB.mkv", "kept"],
  ["Breaking.Bad.S01.EP02.1080p.mkv", "kept"],
  ["Breaking.Bad.S1.Ep.2.1080p.mkv", "kept"],
  ["Breaking.Bad.T01E02.1080p.mkv", "kept"],
  ["Breaking Bad Temporada 1 Capitulo 2 1080p.mkv", "kept"],
  ["Breaking Bad Temporada 1 Cap\u00edtulo 2 1080p.mkv", "kept"],
  ["Breaking Bad [HDTV 720p][Cap.102].mkv", "kept"],
  ["Breaking.Bad.102.720p.HDTV.mkv", "kept"],
  ["Breaking.Bad.S01E02.DD5.1x264.mkv", "kept"],
  ["Breaking.Bad.S01E02.AAC5.1x265.mkv", "kept"],
  ["Breaking.Bad.S01E02.DDP7.1x265.mkv", "kept"],
  ["Breaking.Bad.2160p.WEB.mkv", "kept"],
  ["Breaking.Bad.S01E0102.720p.mkv", "pack"],
  ["Breaking.Bad.S01.EP03.1080p.mkv", "dropped"],
  ["Breaking.Bad.S1.Ep.3.1080p.mkv", "dropped"],
  ["Breaking.Bad.T01E03.1080p.mkv", "dropped"],
  ["Breaking Bad Temporada 1 Capitulo 3 1080p.mkv", "dropped"],
  ["Breaking Bad [HDTV 720p][Cap.103].mkv", "dropped"],
  ["Breaking.Bad.103.720p.HDTV.mkv", "dropped"],
  ["Breaking.Bad.1x03.720p.mkv", "dropped"],
  ["Breaking.Bad.Season.1.Complete.1080p.BluRay", "pack"],
  ["Breaking.Bad.S01-S05.Complete.1080p", "pack"],
  ["Breaking.Bad.Temporada.1.Completa.720p", "pack"],
  ["Breaking.Bad.Season.3.Complete.1080p", "dropped"],
]);

// (a "Part 2" counts from its own start, somewhere after the season's first episode)
const TITAN = show("tt2560140", "Attack on Titan", [25, 12, 22, 30], {}, { veraAliases: { shows: ["Shingeki no Kyojin"], episodes: {} } });
table("a season sold in parts (S4E18, the 77th)", TITAN, "tt2560140:4:18", [
  ["[Group] Shingeki no Kyojin - The Final Season Part 2 - 02 (1080p).mkv", "kept"],
  ["[Group] Attack on Titan S4 2nd Cour - 02 [1080p].mkv", "kept"],
  ["[Group] Attack on Titan S4 Part II - 02 [1080p].mkv", "kept"],
  ["[Group] Shingeki no Kyojin - The Final Season Part 2 - 01-12 [Batch]", "pack"],
  ["[Group] Shingeki no Kyojin (The Final Season) - 77 (1080p).mkv", "kept"],
  ["[Group] Attack on Titan S4 Part 2 - 20 [1080p].mkv", "dropped"],
  ["[Group] Attack on Titan S4 Part 1 - 02 [1080p].mkv", "dropped"],
  ["[Group] Attack on Titan S3 Part 2 - 02 [1080p].mkv", "dropped"],
  ["[Group] Attack on Titan S4 - 02 [1080p].mkv", "dropped"],
  ["[Group] Attack on Titan S4 - 02 - The Fall Part 2 [1080p].mkv", "dropped"],
  ["[Group] Attack on Titan S4 Part Two - 02 [1080p].mkv", "kept"],
  ["[Group] Attack on Titan S4 Second Cour - 02 [1080p].mkv", "kept"],
  ["[Group] Attack on Titan S4 P2 - 02 [1080p].mkv", "kept"],
  ["[Group] Attack on Titan S04P2 - 02 [1080p].mkv", "kept"],
  ["[Group] Attack on Titan S4B - 02 [1080p].mkv", "kept"],
  ["[Group] Shingeki no Kyojin - The Final Season - Kanketsu Hen - 01 [1080p].mkv", "kept"],
  ["[Group] Attack on Titan S4 Part One - 02 [1080p].mkv", "dropped"],
  ["[Group] Attack on Titan S4 First Cour - 02 [1080p].mkv", "dropped"],
  ["[Group] Attack on Titan S04P1 - 02 [1080p].mkv", "dropped"],
  ["[Group] Attack on Titan S4A - 02 [1080p].mkv", "dropped"],
  ["[Group] Attack on Titan S03P2 - 02 [1080p].mkv", "dropped"],
  ["[Group] Attack on Titan S3B - 02 [1080p].mkv", "dropped"],
  ["[Group] Attack on Titan S4 P2 - 20 [1080p].mkv", "dropped"],
  ["[Group] Attack on Titan S4 Pt. 2 - 02 [1080p].mkv", "kept"],
  ["[Group] Attack on Titan S4 Parte 2 - 02 [1080p].mkv", "kept"],
  ["[Group] Attack on Titan 4th Season Latter Half - 02 [1080p].mkv", "kept"],
  ["[Group] Attack on Titan - The Final Season - The Final Chapters - 01 [1080p].mkv", "kept"],
  ["Attack.on.Titan.S04.Vol2.E02.1080p.mkv", "kept"],
  ["Attack.on.Titan.S04.Vol1.E02.1080p.mkv", "dropped"],
  ["[Group] Attack on Titan S4 PV - 02 [1080p].mkv", "dropped"],
  ["[Group] Attack on Titan S4 PV2 - 03 [1080p].mkv", "dropped"],
]);
// (Kitsu's title for a second season: its files may number it from the show's first episode)
table("a season that is its own title (E5 of 23)", show("kitsu:45613", "Jujutsu Kaisen 2nd Season", [23], {}, { veraAliases: { shows: ["Jujutsu Kaisen"], episodes: {} } }), "kitsu:45613:1:5", [
  ["[Group] Jujutsu Kaisen - 29 (1080p).mkv", "kept"],
  ["[Group] Jujutsu Kaisen S2 - 05.mkv", "kept"],
  ["[Group] Jujutsu Kaisen - 25-47 [Batch]", "pack"],
  ["[Group] Jujutsu Kaisen - 06 (1080p).mkv", "dropped"],
  ["Jujutsu Kaisen - 106 - Name.mkv", "dropped"],
], ["[Group] Jujutsu Kaisen S2 - 05 [720p].mkv"]);
table("season and episode with a dot (S2E3)", show("tt0436992", "Doctor Who", [13, 14]), "tt0436992:2:3", [
  ["Doctor Who - 2.03 - School Reunion.mkv", "kept"],
  ["Doctor Who - 03 - School Reunion.mkv", "kept"],
  ["Doctor Who - 02 - School Reunion.mkv", "dropped"],
]);

describe("a player link's file against its episode, with little or nothing known of the title", () => {
  const match = (file, id, meta = null) => veraStreamMatchesVideo({ url: "https://x.test/1", behaviorHints: { filename: file } }, id, meta);
  const listed = (...eps) => ({ id: "tt1", type: "series", name: "Show", videos: eps.map(([s, e]) => ({ id: `tt1:${s}:${e}`, season: s, episode: e })) });
  for (const [title, meta] of [["no title", null], ["a title with no episodes", listed()], ["a title with two of its episodes", listed([1, 5], [1, 6])]]) {
    test(title, () => {
      assert.equal(match("Show.S01E05.1080p.mkv", "tt1:1:5", meta), true);
      for (const e of ["01", "02", "04", "07"]) assert.equal(match(`Show.S01E${e}.1080p.mkv`, "tt1:1:5", meta), false, e);
      assert.equal(match("Show.S01E02.mkv", "tt1:1:6", meta), false);
      assert.equal(match("Show.S01E01.mkv", "tt1:2:5", meta), false);
    });
  }
  test("a hole in the list before the episode: its number in the whole show can't be counted", () => {
    const meta = listed([1, 1], [1, 2], [1, 4], [2, 1], [2, 2]);
    assert.equal(match("Show.S01E05.mkv", "tt1:2:2", meta), false);
    assert.equal(match("Show.S02E02.mkv", "tt1:2:2", meta), true);
  });
  test("a plain number isn't the first episode's when nothing says how many there are", () => {
    assert.equal(match("Show - 01.mkv", "tt1:1:1"), true);
    for (const file of ["Show - 05.mkv", "Show.E07.mkv"]) for (const id of ["tt1:1:1", "tt1:1:2"]) assert.equal(match(file, id), false, `${file} ${id}`);
  });
  test("a long show's number, whatever the season", () => {
    for (const file of ["One.Piece.S22E1089.mkv", "One.Piece.S01E1089.mkv"]) assert.equal(match(file, "tt1:1:1089"), true, file);
    assert.equal(match("One.Piece.S22E1090.mkv", "tt1:1:1089"), false);
  });
  test("a second season that goes on counting from the first", () => {
    const meta = listed([1, 1], [1, 2], [1, 3], [2, 4], [2, 5]);
    assert.equal(match("Show.S02E05.mkv", "tt1:2:5", meta), true);
    assert.equal(match("Show.S02E04.mkv", "tt1:2:5", meta), false);
  });
});

describe("a show whose name is or holds a number", () => {
  const row = (name, file, id = "1:2") => verdict(show("tt2", name, [13, 13]), `tt2:${id}`, file);
  test("The 100", () => { assert.equal(row("The 100", "The.100.720p.WEB.mkv"), "kept"); assert.equal(row("The 100", "The.100.S01E02.mkv"), "kept"); });
  test("Space: 1999", () => assert.equal(row("Space: 1999", "Space - 1999 [1080p].mkv"), "kept"));
  test("a season the catalog doesn't have says nothing (each season its own title)", () => assert.equal(verdict(show("kitsu:1", "Frieren 2nd Season", [10]), "kitsu:1:1:5", "Frieren S02 1080p"), "pack"));
});

test("5.1x264 and the like are sound and codec, never season 1 episode 264", () => {
  for (const f of ["A.DD5.1x264.mkv", "A.AAC5.1x265.mkv", "A.7.1x265.mkv", "A.2.0x264.mkv", "A DDP5 1x264"]) assert.deepEqual(veraEpTags(f), [], f);
  assert.equal(veraEpTags("Show.12x264.mkv").length, 1);
});

const YEARLESS = [
  [film("Rocky", 1976), [["Rocky.1976.1080p.mkv", "kept"], ["Rocky.1080p.BluRay.x264-GROUP.mkv", "kept"], ["Rocky-SPARKS.mkv", "kept"], ["Rocky.5.1.1080p.mkv", "kept"],
    ["Rocky.II.1080p.BluRay.mkv", "offTitle"], ["Rocky.IV.1080p.mkv", "offTitle"], ["Rocky.Balboa.1080p.mkv", "offTitle"], ["Rocky.DD5.1x264.mkv", "kept"], ["Rocky.S01.EP03.mkv", "dropped"]]],
  [film("Toy Story", 1995), [["Toy.Story.1080p.mkv", "kept"], ["Toy.Story.2.1080p.mkv", "offTitle"], ["Toy.Story.3.1080p.mkv", "offTitle"], ["Toy.Story.1.1080p.mkv", "kept"]]],
  [film("Toy Story 2", 1999), [["Toy.Story.2.1080p.mkv", "kept"], ["Toy.Story.2.Extended.1080p.mkv", "kept"], ["Toy.Story.3.1080p.mkv", "offTitle"]]],
  [film("Alien", 1979), [["Alien.Directors.Cut.1080p.mkv", "kept"], ["Alien.1979.Covenant.1080p.mkv", "kept"], ["Alien.3.1080p.mkv", "offTitle"], ["Alien.Covenant.1080p.mkv", "offTitle"], ["Alien.vs.Predator.1080p.mkv", "offTitle"],
    ["Alien.40th.Anniversary.2160p.mkv", "kept"], ["Alien.Ultimate.Edition.mkv", "kept"], ["Alien.Telugu.720p.mkv", "kept"], ["Alien.VFF.1080p.mkv", "kept"], ["Alien [YTS].mkv", "kept"], ["Alien.12bit.mkv", "kept"]]],
  [film("Kill Bill: Vol. 1", 2003), [["Kill.Bill.Volume.1.1080p.mkv", "kept"], ["Kill.Bill.Vol.1.mkv", "kept"], ["Kill.Bill.1.mkv", "kept"], ["Kill.Bill.Volume.2.1080p.mkv", "offTitle"], ["Kill.Bill.Vol.2.mkv", "offTitle"]]],
  [film("Harry Potter and the Deathly Hallows: Part 2", 2011), [["Harry.Potter.and.the.Deathly.Hallows.Part.2.1080p.mkv", "kept"], ["Harry.Potter.And.The.Deathly.Hallows.Part.II.mkv", "kept"], ["Harry.Potter.and.the.Deathly.Hallows.Part.2.2011.Part.1.1080p.mkv", "kept"],
    ["Harry.Potter.and.the.Deathly.Hallows.Part.1.1080p.mkv", "offTitle"], ["Harry.Potter.and.the.Deathly.Hallows.Part.1.2010.1080p.mkv", "offTitle"], ["Harry.Potter.and.the.Deathly.Hallows.Part.2.2010.1080p.mkv", "kept"]]],
  [film("The Hunger Games: Mockingjay - Part 2", 2015), [["The.Hunger.Games.Mockingjay.Part.2.2015.1080p.mkv", "kept"], ["The.Hunger.Games.Mockingjay.Part.2.1080p.mkv", "kept"],
    ["Hunger.Games.Mockingjay.Pt2.2015.1080p.mkv", "kept"], ["The.Hunger.Games.Mockingjay.Part.1.2014.1080p.mkv", "offTitle"], ["The.Hunger.Games.Mockingjay.Part.1.1080p.mkv", "offTitle"],
    ["The.Hunger.Games.Mockingjay.Part1.2014.1080p.mkv", "offTitle"], ["The.Hunger.Games.3.Mockingjay.Part.1.2014.1080p.mkv", "offTitle"], ["The.Hunger.Games.Mockingjay.2014.Part.1.1080p.mkv", "offTitle"],
    ["The.Hunger.Games.4.Mockingjay.Part.2.2015.1080p.mkv", "kept"], ["The.Hunger.Games.Mockingjay.2015.Part.2.1080p.mkv", "kept"]]],
  [film("The Twilight Saga: Breaking Dawn - Part 2", 2012), [["The.Twilight.Saga.Breaking.Dawn.Part.2.2012.1080p.mkv", "kept"], ["The.Twilight.Saga.Breaking.Dawn.Part.1.2011.1080p.mkv", "offTitle"],
    ["Twilight.Breaking.Dawn.Part.1.2011.1080p.mkv", "offTitle"]]],
  [film("Horizon: An American Saga - Chapter 1", 2024), [["Horizon.An.American.Saga.Chapter.1.2024.1080p.mkv", "kept"], ["Horizon.An.American.Saga.Chapter.2.2024.1080p.mkv", "offTitle"]]],
  [film("Kill Bill: Vol. 2", 2004), [["Kill.Bill.Vol2.2004.1080p.mkv", "kept"], ["Kill.Bill.Vol2.mkv", "kept"], ["Kill.Bill.Vol1.2003.1080p.mkv", "offTitle"], ["Kill.Bill.Vol1.mkv", "offTitle"],
    ["Kill.Bill.Vol.01.2003.1080p.mkv", "offTitle"], ["Kill.Bill.Vol.02.2004.1080p.mkv", "kept"]]],
  [film("Guardians of the Galaxy Vol. 2", 2017), [["Guardians.of.the.Galaxy.Vol2.2017.1080p.mkv", "kept"], ["Guardians.of.the.Galaxy.Vol2.mkv", "kept"], ["Guardians.of.the.Galaxy.Vol.2.2017.mkv", "kept"], ["Guardians.of.the.Galaxy.Vol3.2023.mkv", "dropped"]]],
  [film("The Godfather Part II", 1974), [["The.Godfather.Part2.1974.1080p.mkv", "kept"], ["The.Godfather.Part.II.1974.1080p.mkv", "kept"]]],
  [film("Guardians of the Galaxy", 2014), [["Guardians.of.the.Galaxy.1080p.mkv", "kept"], ["Guardians.of.the.Galaxy.Vol1.1080p.mkv", "kept"], ["Guardians.of.the.Galaxy.Vol2.1080p.mkv", "offTitle"]]],
  [film("Gladiator", 2000), [["Gladiator.HDLight.1080p.mkv", "kept"], ["Gladiator.mHD.x264.mkv", "kept"], ["Gladiator.4KLight.mkv", "kept"], ["Gladiator.USA.BluRay.mkv", "kept"], ["Gladiator.SUBITA.1080p.mkv", "kept"],
    ["Gladiator.Digitally.Remastered.1080p.mkv", "kept"], ["Gladiator.Producers.Cut.mkv", "kept"], ["Gladiator.DVD5.mkv", "kept"], ["Gladiator.CD1.avi", "kept"], ["Gladiator.HDR10Plus.2160p.mkv", "kept"],
    ["Gladiator.Digital.Remaster.1080p.mkv", "kept"], ["Gladiator.Subtitled.1080p.mkv", "kept"], ["Gladiator.PAL.DVDR.mkv", "kept"], ["Gladiator.Disc1.mkv", "kept"], ["Gladiator.Mastered.in.4K.1080p.mkv", "kept"], ["Gladiator.35mm.Scan.mkv", "kept"],
    ["Gladiator.II.1080p.mkv", "offTitle"], ["Gladiator.Subway.1080p.mkv", "offTitle"]]],
  [film("Halloween", 1978), [["Halloween.REMASTERED.1080p.mkv", "kept"], ["Halloween.Ends.1080p.mkv", "offTitle"]]],
  [film("Arrival", 2016), [["Arrival.1080p.mkv", "kept"], ["Arrival.10.bit.1080p.mkv", "kept"], ["The.Arrival.1080p.mkv", "offTitle"], ["The.Arrival.2016.1080p.mkv", "kept"]]],
  [film("The Matrix", 1999), [["The.Matrix.1080p.mkv", "kept"], ["Matrix.1080p.mkv", "kept"], ["The.Matrix.Reloaded.1080p.mkv", "offTitle"]]],
  [film("Se7en", 1995), [["Se7en.1080p.mkv", "kept"]]],
  [film("2 Fast 2 Furious", 2003), [["2.Fast.2.Furious.1080p.mkv", "kept"], ["2.Fast.2.Furious.UHD.2160p.mkv", "kept"]]],
  [film("Mission: Impossible - Fallout", 2018), [["Mission.Impossible.Fallout.1080p.mkv", "kept"], ["Mission.Impossible.6.Fallout.1080p.mkv", "kept"], ["Mission.Impossible.2.1080p.mkv", "offTitle"], ["Mission.Impossible.Rogue.Nation.1080p.mkv", "offTitle"]]],
  [film("Star Wars: Episode IV - A New Hope", 1977), [["Star.Wars.Episode.IV.A.New.Hope.1080p.mkv", "kept"], ["Star.Wars.4.A.New.Hope.1080p.mkv", "kept"], ["Star.Wars.The.Empire.Strikes.Back.1080p.mkv", "offTitle"]]],
  [film("Dune: Part Two", 2024), [["Dune.Part.Two.1080p.mkv", "kept"], ["Dune.Part.2.1080p.mkv", "kept"], ["Dune.Part.One.1080p.mkv", "offTitle"]]],
  [film("Dune", 2021), [["Dune.Part.One.1080p.mkv", "kept"], ["Dune.Part.Two.1080p.mkv", "offTitle"], ["Dune.Part.2.1080p.mkv", "offTitle"]]],
  [film("The Lord of the Rings: The Two Towers", 2002, { veraAliases: { shows: ["Der Herr der Ringe: Die zwei T\u00fcrme", "El se\u00f1or de los anillos: Las dos torres"] } }),
    [["Der.Herr.der.Ringe.Die.zwei.Tuerme.1080p.mkv", "offTitle"], ["Der.Herr.der.Ringe.Die.zwei.T\u00fcrme.1080p.mkv", "kept"], ["El.senor.de.los.anillos.Las.dos.torres.1080p.mkv", "kept"], ["The.Lord.of.the.Rings.The.Two.Towers.Extended.1080p.mkv", "kept"]]],
];
for (const [meta, rows] of YEARLESS) table(`film: ${meta.name} (${meta.releaseInfo})`, meta, meta.id, rows);

// (PickerSpec.lean withoutName) Titles with numbers in them: the title's own are never the episode, one after it is
table("a title that starts with a number (S2E11)", show("tt0496424", "30 Rock", [21, 15, 22]), "tt0496424:2:11", [
  ["30.Rock.EP11.1080p.mkv", "kept"],
  ["30 Rock - 11 (720p).mkv", "kept"],
  ["30.Rock.211.720p.HDTV.mkv", "kept"],
  ["30.Rock.1080p.mkv", "kept"],
  ["30.Rock.EP12.1080p.mkv", "dropped"],
  ["30 Rock - 12 (720p).mkv", "dropped"],
  ["30.Rock.212.720p.HDTV.mkv", "dropped"],
  ["30.Rock.Season.1.Complete.1080p", "dropped"],
  ["30.Rock.Season.2.Complete.1080p", "pack"],
]);
table("a title that is a number (S1E5)", show("tt13718450", "Eighty-Six", [11, 12], {}, { veraAliases: { shows: ["86"], episodes: {} } }), "tt13718450:1:5", [
  ["86 - 05 (1080p).mkv", "kept"],
  ["86 - 05.mkv", "kept"],
  ["05 - 86.mkv", "kept"],
  ["[Group] 86 - 05 [1080p].mkv", "kept"],
  ["[Group] Eighty-Six - 05 [1080p].mkv", "kept"],
  ["86 - 06 (1080p).mkv", "dropped"],
  ["86 - 06.mkv", "dropped"],
  ["86 - 01-11 [Batch]", "pack"],
  ["86.Season.2.Complete.1080p", "dropped"],
]);
table("a title that ends with a number (S1E5)", show("tt7053188", "Station 19", [10, 17, 16]), "tt7053188:1:5", [
  ["[Group] Station 19 - 05 (1080p).mkv", "kept"],
  ["Station.19.1080p.WEB.mkv", "kept"],
  ["[Group] Station 19 - 06 (1080p).mkv", "dropped"],
  ["[Group] Station 19 - 19 (1080p).mkv", "dropped"],
]);
table("the title's own numbers after it (S1E1, S1E5)", show("tt7235466", "9-1-1", [10, 18]), "tt7235466:1:5", [
  ["[Group] 9-1-1 - 05 (1080p).mkv", "kept"],
  ["[Group] 9-1-1 - 01 (1080p).mkv", "dropped"],
  ["9-1-1.EP01.1080p.mkv", "dropped"],
  ["05 - 9-1-1.mkv", "kept"],
]);
table("an accent, an apostrophe and an & in the title (S1E5)", show("tt9", "Pok\u00e9mon & Friends' 7", [12]), "tt9:1:5", [
  ["[Group] Pokemon and Friends 7 - 05 (1080p).mkv", "kept"],
  ["[Group] Pok\u00e9mon & Friends' 7 - 07 (1080p).mkv", "dropped"],
]);
// (a second name's number still isn't an episode: "Overlord 2" may be written "Overlord - 2")
table("a number only another of its names has (S1E5)", show("tt10", "Overlord", [13, 13], {}, { veraAliases: { shows: ["Overlord 2"], episodes: {} } }), "tt10:1:5", [
  ["[Group] Overlord - 2 [1080p].mkv", "kept"],
  ["[Group] Overlord (TV) - 2 [1080p].mkv", "kept"],
  ["[Group] Overlord 2 - 05 [1080p].mkv", "kept"],
  ["[Group] Overlord - 06 [1080p].mkv", "dropped"],
]);

// (spanEnd, readNumber) Numbers beside the episode's that aren't one
table("a year, a height, a codec, a network and sound channels beside the number (S1E5)", show("tt1548850", "Misfits", [28, 7]), "tt1548850:1:5", [
  ["Misfits - 05 - 2011 [1080p].mkv", "kept"],
  ["Misfits.E05-2009.1080p.mkv", "kept"],
  ["Misfits - 05 - 1080 [WEB].mkv", "kept"],
  ["Misfits - 05 [E4 720p].mkv", "kept"],
  ["Misfits [E4] EP05 720p.mkv", "kept"],
  ["Misfits.H.264.1080p.WEB-DL.mkv", "kept"],
  ["Misfits - 1.0 AAC.mkv", "kept"],
  ["Misfits - 02 - 2011 [1080p].mkv", "dropped"],
  ["Misfits.E02-2009.1080p.mkv", "dropped"],
  ["Misfits - 06 [E5 720p].mkv", "dropped"],
  ["Misfits.E4.1080p.mkv", "dropped"],
  ["01 - Misfits - EP06.mkv", "dropped"],
  ["01 - Misfits - EP05.mkv", "kept"],
]);

// (pairCovers) "S01E0102" is two episodes, unless the show has an episode 102
table("a long season's three digits with a zero (S1E102)", show("tt0131179", "Detective Conan", [300]), "tt0131179:1:102", [
  ["Detective.Conan.S01E0102.1080p.mkv", "kept"],
  ["Detective.Conan.S01E0103.1080p.mkv", "dropped"],
]);
table("the same name for its second episode (S1E2)", show("tt0131179", "Detective Conan", [300]), "tt0131179:1:2", [
  ["Detective.Conan.S01E0102.1080p.mkv", "dropped"],
]);
test("Resume doesn't call that episode a pack either", () => {
  assert.equal(veraIsMultiEp("Detective.Conan.S01E0102.mkv", 1, 102), false);
  assert.equal(veraIsMultiEp("Breaking.Bad.S01E0102.mkv", 1, 2), true);
});
