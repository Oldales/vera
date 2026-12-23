// AdultSafetySpec.lean Section 9: a marker word in the wanted episode's own title is no marker, by one rule for the
// stream list, Play's last check, Quality, retries and desktop rows; and never for anything else.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { deflateSync } from "node:zlib";
import {
  veraItemAdultVerdict, veraOnlyThisEpisode, veraPlayerLinkVerdict, veraStreamAdultMarked, veraStreamAdultVerdict, veraStreamRowCheck,
} from "../../picker/normalize.js";

const ROCK = {
  id: "tt0496424", type: "series", name: "30 Rock", genres: ["Comedy"],
  videos: [{ id: "tt0496424:2:11", season: 2, episode: 11, title: "MILF Island" }, { id: "tt0496424:2:12", season: 2, episode: 12, title: "Subway Hero" }],
};
const [E11, E12] = ROCK.videos.map((v) => v.id);
const FILE = "30.Rock.S02E11.MILF.Island.1080p.WEB.mkv";
const st = (file) => ({ url: `https://x.test/${file}`, behaviorHints: { filename: file } });
const listed = (meta, videoId, file, opts = {}) => {
  const items = [{ st: st(file), d: {} }];
  veraOnlyThisEpisode(items, { metaItem: { content: { type: "Ready", content: meta } } }, { videoId, type: "series" }, { aliasAdapter: {}, aiVerdictAdapter: {}, ...opts });
  return items.length === 1;
};
const off = (videoId) => ({ videoId, allowAdult: false });
const link = (file, id) => `#/player/${encodeURIComponent(deflateSync(JSON.stringify(st(file))).toString("base64"))}/a/b/series/${ROCK.id}/${encodeURIComponent(id)}`;

describe("the wanted episode's own title", () => {
  test("listed and played alike", async () => {
    assert.equal(listed(ROCK, E11, FILE), true);
    assert.equal(veraStreamAdultVerdict(st(FILE), ROCK, off(E11)), "allow");
    assert.equal(veraItemAdultVerdict({ st: st(FILE) }, ROCK, off(E11)), "allow");
    assert.equal((await veraPlayerLinkVerdict(link(FILE, E11), { meta: ROCK, allowAdult: false })).verdict, "allow");
    const row = { ...st(FILE), deepLinks: { player: link(FILE, E11) } };
    const state = { selected: { metaPath: { type: "series", id: ROCK.id }, streamPath: { id: E11 } }, metaItem: { content: { type: "Ready", content: ROCK } }, streams: [{ content: { type: "Ready", content: [row] } }] };
    assert.equal(veraStreamRowCheck(state).ok.size, 1);
  });
  test("excuses only the words it holds", () => {
    const more = "30.Rock.S02E11.MILF.Island.XXX.1080p.mkv";
    assert.equal(listed(ROCK, E11, more), false);
    assert.equal(veraStreamAdultVerdict(st(more), ROCK, off(E11)), "deny");
    assert.equal(veraStreamAdultVerdict(st("30.Rock.S02E11.LR_180.mkv"), ROCK, off(E11)), "deny");
  });
  test("only for that episode, and never with no episode named", async () => {
    assert.equal(veraStreamAdultVerdict(st(FILE), ROCK, off(E12)), "deny");
    assert.equal(veraStreamAdultVerdict(st(FILE), ROCK, { allowAdult: false }), "deny");
    assert.equal(veraStreamAdultVerdict(st(FILE), ROCK, off("tt0496424:9:9")), "deny");
    assert.equal((await veraPlayerLinkVerdict(link(FILE, E12), { meta: ROCK, allowAdult: false })).verdict, "deny");
    assert.equal(listed(ROCK, E12, "30.Rock.S02E12.MILF.1080p.mkv"), false);
  });
  test("not on an adult title, nor one nothing is known of", () => {
    const adult = { ...ROCK, genres: ["Adult"] };
    assert.equal(listed(adult, E11, FILE), false);
    assert.equal(veraStreamAdultVerdict(st(FILE), adult, off(E11)), "deny");
    const stub = { ...ROCK, name: "", genres: [] };
    assert.equal(veraStreamAdultMarked(st(FILE), stub, { videoId: E11 }), true);
    assert.equal(veraStreamAdultVerdict(st(FILE), null, off(E11)), "deny");
  });
  test("its localized titles too, when they line up with this episode", () => {
    const file = "30.Rock.S02E11.Isla.MILF.1080p.mkv";
    const plain = { ...ROCK, videos: [{ ...ROCK.videos[0], title: "Episode 11" }] };
    const adapter = (aligned) => ({ cachedEpisodeAliases: () => ({ shows: [], episodes: { [E11]: ["Isla MILF"] }, aligned }) });
    for (const [aligned, want] of [[true, "allow"], [false, "deny"]]) {
      assert.equal(veraStreamAdultVerdict(st(file), plain, { ...off(E11), aliasAdapter: adapter(aligned) }), want);
      assert.equal(listed(plain, E11, file, { aliasAdapter: adapter(aligned) }), aligned);
    }
  });
});
