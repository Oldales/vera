// A Restart (from 0:00) whose stream won't play: the spare dx.bi tries next for that episode starts at 0:00
// too, not where the title was last left (vera/bridge/playback-session.js, playback.js, engine-rpc.js).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createPlaybackSession } from "../../bridge/playback-session.js";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const tvJs = read("tv/app/src/main/assets/dxbi-tv.js");
const engineJs = read("tv/app/src/main/assets/dxbi-engine.js");

function slice(src, start, end) {
  const s = src.indexOf(start);
  assert.notEqual(s, -1, `missing: ${start}`);
  const e = src.indexOf(end, s);
  assert.notEqual(e, -1, `missing: ${end}`);
  return src.slice(s, e);
}

describe("Restart's spare stream", () => {
  it("the Restart's own request starts at 0:00; a Restart's link left behind, or a Resume, never does (M5)", () => {
    const session = createPlaybackSession();
    assert.equal(session.shouldStartAtZero({ pending: { startZero: true, viewer: "v1" }, videoId: "tt1:1:2", viewer: "v1" }), true);
    // An unarmed request has no startZero
    assert.equal(session.shouldStartAtZero({ pending: { viewer: "v1" }, videoId: "tt1:1:2", viewer: "v1" }), false);
    // A Resume never starts at 0:00
    assert.equal(session.shouldStartAtZero({ pending: { startZero: true, resume: { link: "#/player/b" }, viewer: "v1" }, videoId: "tt1:1:2", viewer: "v1" }), false);
    session.carryStartOnSpare({ videoId: "tt1:1:2", viewer: "v1" }, 0);
    assert.equal(session.takeSpareStart({ pending: { resume: { link: "#/player/b" }, viewer: "v1" }, videoId: "tt1:1:2", viewer: "v1" }), null, "nor a Restart's spare 0:00 on a Resume");
  });

  it("the spare for the same episode and viewer starts there too, once", () => {
    const session = createPlaybackSession({ now: () => 1_000_000 });
    const take = () => session.takeSpareStart({ pending: { viewer: "v1" }, videoId: "tt1:1:2", viewer: "v1" })?.ms;
    for (const ms of [0, 90000, -1]) {
      session.carryStartOnSpare({ videoId: "tt1:1:2", viewer: "v1" }, ms);
      assert.equal(take(), ms);
      assert.equal(session.getSpareStart(), null);
      assert.equal(take(), undefined);
    }
  });

  it("not for another episode, another viewer, or once it's stale", () => {
    let clock = 1_000_000;
    const session = createPlaybackSession({ now: () => clock });
    session.carryStartOnSpare({ videoId: "tt1:1:2", viewer: "v1" }, 0);
    assert.equal(session.takeSpareStart({ pending: { viewer: "v1" }, videoId: "tt1:1:3", viewer: "v1" }), null);
    assert.equal(session.takeSpareStart({ pending: { viewer: "v2" }, videoId: "tt1:1:2", viewer: "v2" }), null);
    clock += 30001;
    assert.equal(session.takeSpareStart({ pending: { viewer: "v1" }, videoId: "tt1:1:2", viewer: "v1" }), null);
  });

  it("a play the app asks for says for itself through playRoute options (no window globals)", () => {
    const play = slice(engineJs, "async play({ link, fromStart, nextToken,", "    async veraResume(");
    assert.match(play, /window\.__dxbiTv\.playRoute\(link, nextToken, target, savedReplay, \{ fromStart: !!fromStart, resume: null, /);
    assert.doesNotMatch(engineJs, /__veraStartZero|__veraResume\b/);
  });
});
