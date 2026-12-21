// Mirrors vera/proofs/SubgenreMatchSpec.lean: aliases match as whole words, "based on ..." tags only exactly;
// one strong term tags a title, weak concepts need two different ones (REV 173).
import test from "node:test";
import assert from "node:assert/strict";
import { veraGenres } from "../../reco/genres.js";
import { createMoodSources } from "../../reco/moods/sources.js";

const has = (tags, key) => veraGenres.matchSubgenres(tags).includes(key);

test("substrings inside other words no longer name a subgenre", () => {
  assert.equal(has(["illegal drugs"], "courtroom"), false);
  assert.equal(has(["extraterrestrial"], "courtroom"), false);
  assert.equal(has(["industrialist"], "courtroom"), false);
  assert.equal(has(["semi autobiographical"], "biopic"), false);
  assert.equal(has(["propaganda"], "folk-horror"), false);
  assert.equal(has(["atheist"], "heist"), false);
  assert.equal(has(["car mechanic"], "mecha"), false);
  assert.equal(has(["gentleman thief"], "cozy"), false);
  assert.equal(has(["hospitality"], "medical"), false);
  assert.equal(has(["spacecraft"], "space-opera"), false);
  assert.equal(has(["kickboxing"], "sports"), false);
  assert.equal(has(["esports"], "sports"), false);
});

test("whole-word aliases still match", () => {
  assert.equal(has(["legal thriller"], "courtroom"), true);
  assert.equal(has(["murder trial", "lawyer"], "courtroom"), true);
  assert.equal(has(["post-apocalyptic future"], "post-apocalyptic"), true);
  assert.equal(has(["space western"], "space-opera"), true);
  assert.equal(has(["historical drama"], "period-piece"), true);
  assert.equal(has(["central intelligence agency (cia)"], "espionage"), true);
});

test("source-material tags match only exactly", () => {
  assert.equal(has(["based on play or musical"], "musical"), false);
  assert.equal(has(["based on myths, legends or folklore"], "folk-horror"), false);
  assert.equal(has(["biographical drama"], "biopic"), true);
  assert.equal(has(["musical"], "musical"), true);
});

test("dropped loose aliases", () => {
  assert.equal(has(["criminal lawyer"], "courtroom"), false);
  assert.equal(has(["ensemble cast"], "found-family"), false);
  assert.equal(has(["artificial intelligence"], "espionage"), false);
  assert.equal(has(["police detective"], "noir"), false);
});

test("letters outside the BMP count as word characters", () => {
  assert.equal(has(["\u{10400}legal"], "courtroom"), false);
  assert.equal(has(["legal\u{10400}"], "courtroom"), false);
  assert.equal(has(["\u{1F3AC} legal thriller"], "courtroom"), true);
});

test("short terms match only exactly; the key and label are strong terms", () => {
  assert.equal(has(["jazz age"], "musical"), false);
  assert.equal(has(["noir"], "noir"), true);
  assert.equal(has(["noir fiction"], "noir"), false);
  assert.equal(has(["Time-bending"], "time-loop"), true);
  assert.equal(has(["neo-noir"], "noir"), true);
  assert.equal(has(["Creature feature"], "monster"), true);
});

test("one weak concept never tags a title, however many of its words it has", () => {
  // Breaking Bad (2026-12-11 catalog): a lawyer is not a courtroom drama.
  assert.equal(has(["criminal lawyer", "lawyer", "attorney", "drug dealer"], "courtroom"), false);
  assert.equal(has(["space", "outer space", "spaceship"], "space-opera"), false);
  assert.equal(has(["philosophy"], "slow-burn"), false);
  assert.equal(has(["friendship", "friends"], "found-family"), false);
  assert.equal(has(["based on a true story"], "biopic"), false);
  assert.equal(has(["atmospheric"], "slow-burn"), false);
});

test("one tag string never counts as two weak concepts (SubgenreMatchSpec one_tag_insufficient)", () => {
  // "space war" hits "space" and "space war", "song and dance" hits "song and dance" and "dance".
  assert.equal(has(["space war"], "space-opera"), false);
  assert.equal(has(["space war", "space war"], "space-opera"), false);
  assert.equal(has(["space war", "space station"], "space-opera"), true);
  assert.equal(has(["song and dance"], "musical"), false);
  assert.equal(has(["song and dance", "broadway"], "musical"), true);
});

test("two different weak concepts tag a title", () => {
  assert.equal(has(["defense attorney", "jury"], "courtroom"), true);
  assert.equal(has(["atmospheric", "character study"], "slow-burn"), true);
  assert.equal(has(["based on a true story", "historical figure"], "biopic"), true);
  assert.equal(has(["spaceship", "galactic"], "space-opera"), true);
  assert.equal(has(["serial killer", "based on true story"], "true-crime"), true);
});

test("loose pairs the catalog showed stay out", () => {
  assert.equal(has(["dystopia", "artificial intelligence (a.i.)", "space"], "cyberpunk"), false); // Interstellar
  assert.equal(has(["murder investigation", "serial killer"], "true-crime"), false); // Dexter: one concept
  assert.equal(has(["female friendship", "slice of life"], "cozy"), false); // Lycoris Recoil
  assert.equal(has(["baseball bat", "baseball stadium"], "sports"), false);
  assert.equal(has(["karate class"], "martial-arts"), false);
  assert.equal(has(["school of witchcraft", "summer camp"], "coming-of-age"), false);
  assert.equal(has(["traveling circus", "motorcycle chase"], "road-trip"), false);
  assert.equal(has(["satirical"], "satire"), false);
  assert.equal(has(["horror", "rural"], "folk-horror"), false);
  assert.equal(has(["parallel universe"], "time-loop"), false);
});

test("strong terms the audit added", () => {
  assert.equal(has(["anthology"], "miniseries"), true);
  assert.equal(has(["time travel"], "time-loop"), true);
  assert.equal(has(["folk horror"], "folk-horror"), true);
  assert.equal(has(["political satire"], "satire"), true);
});

test("the key and label match only a whole tag, never inside a longer one (SubgenreMatchSpec exactHit)", () => {
  assert.equal(has(["human nature"], "nature"), false);
  assert.equal(has(["nature"], "nature"), true);
  assert.equal(has(["Nature!"], "nature"), true);
  assert.equal(has(["monster truck"], "monster"), false);
  assert.equal(has(["monster"], "monster"), true);
  // A term that is also an alias ("courtroom") still matches as whole words.
  assert.equal(has(["courtroom drama series"], "courtroom"), true);
});

test("two spellings of one tag are one weak cue (tagKey)", () => {
  assert.equal(has(["song and dance!", "song and dance"], "musical"), false);
  assert.equal(has(["Song and Dance", "song-and-dance"], "musical"), false);
  assert.equal(has(["song and dance", "broadway"], "musical"), true);
});

test("a keyword ID is strong; a retrieval-only keyword's name is only a weak cue", () => {
  const ids = (tags, kwIds) => veraGenres.matchSubgenres(tags, kwIds);
  assert.ok(ids([], [9902]).includes("nature"), "wildlife ID tags Nature with no tag text");
  assert.ok(!ids(["nature"], [18330]).includes("nature"), "the nature keyword's own name alone is weak");
  assert.ok(ids(["nature", "animals"], [18330]).includes("nature"), "plus a second concept it tags");
  assert.ok(ids(["nature"], []).includes("nature"), "a tag 'nature' from another source is the key");
});

test("Mood tag fit follows the same rule (mood-sources computeTagFit)", () => {
  const src = createMoodSources({ genres: veraGenres });
  const mood = { subgenres: ["nature"] };
  assert.equal(src.computeTagFit({ tags: ["nature"], kwIds: [18330] }, mood), 1);
  assert.equal(src.computeTagFit({ tags: ["nature", "animals"], kwIds: [18330] }, mood), 1.15);
  assert.equal(src.computeTagFit({ tags: ["human nature"] }, mood), 1);
  assert.equal(src.computeTagFit({ tags: ["wildlife"] }, mood), 1.15);
  assert.equal(src.computeTagFit({ tags: [], kwIds: [9902] }, mood), 1.15, "a defining ID with no cached tag text");
});

test("a buddy cop film on a motorcycle is not a road trip", () => {
  assert.equal(has(["buddy cop", "motorcycle"], "road-trip"), false);
  assert.equal(has(["buddy comedy", "motorcycle"], "road-trip"), false, "a vehicle and a buddy premise is no trip");
  assert.equal(has(["on the road", "van"], "road-trip"), true);
  assert.equal(has(["roadtrip"], "road-trip"), true);
});
