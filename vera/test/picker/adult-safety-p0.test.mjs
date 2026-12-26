// AdultSafetySpec.lean: the P0 adult-content audit findings (#1–#3, #6–#8,
// #11–#14). With 18+ off (kids or not) nothing marked adult reaches a player, a download or a Best match, and a
// failed or pending lookup never counts as allowed.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { veraOnlyThisEpisode, veraStreamAdultVerdict, veraStreamMatchesVideo, veraWrongStreamLinks } from "../../picker/normalize.js";
import { isAdultMetaRow } from "../../reco/host.js";
import { veraAdultDenial, veraAdultTitleClass, veraAdultVerdict, VERA_ADULT_VERIFY_MESSAGE } from "../../core/adult-safety.js";

const mk = (fn, extra = {}) => ({ st: { name: "AIOStreams", description: fn, behaviorHints: { filename: fn }, ...extra }, d: {} });
const ARRIVAL = { id: "tt2543164", name: "Arrival", type: "movie", releaseInfo: "2016" };
const ADULT = { id: "tt9990001", name: "Night Shift", type: "movie", genres: ["Adult"] };

function withOptIn(t, on) {
  const prev = globalThis.veraSearch;
  globalThis.veraSearch = { allowAdult: () => on };
  t.after(() => { if (prev === undefined) delete globalThis.veraSearch; else globalThis.veraSearch = prev; });
}

function fate(meta, files) {
  const list = files.map((f) => (typeof f === "string" ? mk(f) : f));
  const kept = list.slice();
  veraOnlyThisEpisode(kept, { metaItem: { content: { type: "Ready", content: meta } } }, { videoId: meta.id, type: meta.type }, { aiVerdictAdapter: null, aliasAdapter: {}, log() {} });
  return list.map((x) => (kept.includes(x) ? (x.d.offTitle ? "demote" : "keep") : "drop"));
}

describe("shared verdict (AdultSafetySpec.verdict)", () => {
  const cases = [
    // [allowAdult, title, marked, verdict]
    [true, "adult", true, "allow"], [true, "adult", false, "allow"],
    [false, "adult", false, "deny"], [false, "adult", true, "deny"],
    [true, "clean", true, "deny"], [false, "clean", true, "deny"],
    [true, "clean", false, "allow"], [false, "clean", false, "allow"],
    [true, "unknown", false, "allow"], [true, "unknown", true, "unavailable"],
    [false, "unknown", false, "unavailable"], [false, "unknown", true, "deny"],
  ];
  for (const [allowAdult, title, marked, want] of cases) {
    test(`18+ ${allowAdult ? "on" : "off"}, ${title} title, ${marked ? "marked" : "clean"} stream → ${want}`, () => {
      assert.equal(veraAdultVerdict({ allowAdult, title, marked }), want);
    });
  }
  test("title class: flags, genres and certs; an empty stub is unknown, never clean", () => {
    assert.equal(veraAdultTitleClass(ARRIVAL), "clean");
    assert.equal(veraAdultTitleClass(ADULT), "adult");
    assert.equal(veraAdultTitleClass({ ...ARRIVAL, rated: "XXX" }), "adult");
    assert.equal(veraAdultTitleClass({ ...ARRIVAL, genres: [{ id: 40, name: "Adult" }] }), "adult");
    assert.equal(veraAdultTitleClass({ ...ARRIVAL, genres: [{ id: 18, name: "Drama" }] }), "clean");
    assert.equal(veraAdultTitleClass({ id: "tt1", type: "movie", name: "" }), "unknown");
    assert.equal(veraAdultTitleClass(null), "unknown");
  });
  test("Stremio's core hands genres on as links: the title keeps its class (AdultSafetySpec through_core_same_class)", () => {
    const { genres: _, ...bare } = ARRIVAL;
    const core = (...names) => ({ ...bare, links: names.map((name) => ({ name, category: "Genres", url: "stremio:///discover" })) });
    assert.equal(veraAdultTitleClass(core("Adult")), "adult");
    assert.equal(veraAdultTitleClass(core("Drama", " hentai ")), "adult");
    assert.equal(veraAdultTitleClass({ ...core("Adult"), genres: ["Drama"] }), "adult");
    assert.equal(veraAdultTitleClass(core("Drama", "Adult Animation")), "clean");
    assert.equal(veraAdultTitleClass({ ...core("Drama"), name: "" }), "clean");
    assert.equal(veraAdultTitleClass({ ...bare, name: "", links: [{ name: "Adult", category: "Cast" }] }), "unknown");
    assert.equal(veraAdultTitleClass({ ...bare, links: [{ name: "Adult", category: "Cast" }, null] }), "clean");
    assert.equal(isAdultMetaRow(core("Adult")), true);
    assert.equal(isAdultMetaRow(core("Drama")), false);
    assert.equal(fate(core("Adult"), ["Night.Shift.2019.1080p.WEB-DL.mkv"])[0], "drop");
  });
  test("denial objects tell a refusal from a failed lookup", () => {
    assert.equal(veraAdultDenial("allow"), null);
    assert.equal(veraAdultDenial("deny").veraDenied, "deny");
    assert.equal(veraAdultDenial("unavailable").veraDenied, "unavailable");
    assert.equal(VERA_ADULT_VERIFY_MESSAGE, "Connect once to verify this download");
  });
});

describe("#1 the picker catches glued, spelled-out, VR and URL-only markers", () => {
  for (const on of [false, true]) {
    test(`18+ ${on ? "on" : "off"}: XXX2160p, Pornography, LR 180 and a URL-only XXX file are dropped on Arrival`, (t) => {
      withOptIn(t, on);
      assert.deepEqual(fate(ARRIVAL, [
        "Arrival.2016.XXX2160p.mkv",
        "Arrival.2016.Pornography.2160p.mkv",
        "Arrival 2016 LR 180 4K.mp4",
        mk("Arrival 2016 2160p", { behaviorHints: {}, description: "Arrival 2016 2160p", url: "https://cdn.example.invalid/a/Arrival.2016.XXX.2160p.mkv?token=abc" }),
        "Arrival.2016.1080p.BluRay.mkv",
      ]), ["drop", "drop", "drop", "drop", "keep"]);
    });
  }
  test("controls still pass: XXX.2160p and LR_180 stay blocked; xXx and 180-degree words in a title stay", () => {
    assert.deepEqual(fate(ARRIVAL, ["Arrival.XXX.2160p.mkv", "Arrival.LR_180.mp4"]), ["drop", "drop"]);
    assert.deepEqual(fate({ id: "tt0295701", name: "xXx", type: "movie", releaseInfo: "2002" }, ["xXx.2002.2160p.mkv"]), ["keep"]);
    assert.deepEqual(fate({ id: "tt1", name: "Apollo 18", type: "movie", releaseInfo: "2011" }, ["Apollo.18.2011.1080p.mkv"]), ["keep"]);
  });
  test("the URL's host and query never count, and the URL's credentials are not stored on the item", () => {
    const item = mk("Arrival 2016 1080p", { behaviorHints: {}, description: "Arrival 2016 1080p", url: "https://xxx.example.invalid/Arrival.2016.1080p.mkv?porn=1" });
    assert.notEqual(fate(ARRIVAL, [item])[0], "drop");
    assert.equal(JSON.stringify(item.d).includes("porn=1"), false);
  });
});

export { mk, ARRIVAL, ADULT, withOptIn, fate };
