// A small clip that says why there's no video ("downloading"), instead of the video: StandInSpec.lean, VeraStandIn.kt.
// The player closes as for a link that failed; what the page does then, for each way the stream was started.
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { endPlaybacks, pagePlayback } from "../page-playback.mjs";
import { failureKind, isGoneLinkError, isResumeLinkError } from "../../bridge/playback-session.js";
import { createLinkProber } from "../../picker/route-health.js";
import { veraRuntimeSec } from "../../picker/core.js";
import { readFileSync } from "node:fs";
import { androidKtPath } from "../repo.mjs";

const CLIP = "ERROR_CODE_IO_INVALID_HTTP_CONTENT_TYPE";
const kotlin = readFileSync(androidKtPath("VeraStandIn.kt"), "utf8").replaceAll("\r\n", "\n");
const words = [...kotlin.matchAll(/^ {8}[A-Z]+\("([^"]+)"\),$/gm)].map((m) => m[1]);
const DOWNLOADING = words[0];

afterEach(endPlaybacks);

describe("a notice clip instead of the video", () => {
  test("its words never make the link one that's gone for good, or a broken file", () => {
    assert.equal(words.length, 5);
    assert.ok(words.every((w) => w.length <= 32), "a toast shows two lines");
    for (const w of words) {
      assert.ok(isResumeLinkError(CLIP, w), w);
      assert.ok(!isGoneLinkError(CLIP, w), w);
      assert.equal(failureKind(CLIP, w), "", w);
    }
  });

  const clipOn = async ({ manual, next = ["#/player/a", "#/player/a2"] }) => {
    const reopened = [], told = [];
    const h = pagePlayback({
      engine: { veraPickFailed: (id) => reopened.push(id) },
      libraryMs: 1800000,
      dx: {
        veraStreamOrder: () => next,
        veraQualityLink: async (link) => link,
        veraPlayed: (...a) => { told.push(a); return { manual, videoId: "tt99999901" }; },
      },
    });
    const a = await h.play("#/player/a");
    const before = h.core.writes.length;
    await h.close(a, { error: DOWNLOADING, veraFailed: CLIP });
    await h.settle(700);
    return { h, a, reopened, told, writes: h.core.writes.slice(before) };
  };
  const finishes = (writes) => writes.filter((w) => /Ended|MarkVideoAsWatched|MarkAsWatched|TimeChanged|Seek/.test(JSON.stringify(w.action)));

  test("one Vera picked: the next stream plays, from the same place", async () => {
    const { h, told } = await clipOn({ manual: false });
    assert.deepEqual(h.native.played.map((p) => [p.hash, p.startMs]), [["#/player/a", 1800000], ["#/player/a2", 1800000]]);
    assert.match(h.toasts.at(-1), /isn't working right now\. Trying the next one/);
    assert.deepEqual(told[0], [false, true, { transient: true }], "skipped for a few minutes: it may be downloaded by then");
  });

  test("one the viewer tapped: the list opens again, and says why", async () => {
    const { h, reopened, writes } = await clipOn({ manual: true });
    assert.equal(h.native.played.length, 1, "no other one starts by itself");
    assert.deepEqual(reopened, ["tt99999901"]);
    assert.equal(h.toasts.at(-1), `That stream didn't play: ${DOWNLOADING}. Pick another one.`);
    assert.deepEqual(finishes(writes), [], "neither watched nor moved");
  });

  test("the last one there is: nothing is marked watched", async () => {
    const { h, writes } = await clipOn({ manual: false, next: ["#/player/a"] });
    assert.equal(h.native.played.length, 1);
    assert.match(h.toasts.at(-1), new RegExp(DOWNLOADING));
    assert.deepEqual(finishes(writes), []);
  });

  test("the player is told what the addon listed and how long the title runs", async () => {
    const asked = [];
    const h = pagePlayback({
      dx: { veraRuntimeOf: (meta, id, type) => { asked.push([meta.id, id, type]); return 2700; } },
      player: (hash) => (/^#\/player\//.test(hash) ? {
        selected: {
          stream: { url: "https://files.test/a.mkv", name: "1080p", behaviorHints: { videoSize: 5e9 } },
          metaRequest: { path: { type: "movie", id: "tt99999901" } },
          streamRequest: { base: "https://addon.test/manifest.json", path: { id: "tt99999901" } },
        },
        stream: { type: "Ready", content: { url: "https://files.test/a.mkv" } },
        metaItem: { type: "Ready", content: { id: "tt99999901", type: "movie", name: "Quiet Harbour", videos: [] } },
        libraryItem: null, subtitles: [],
      } : { selected: null }),
    });
    const a = await h.play("#/player/a");
    assert.equal(a.veraSize, 5e9);
    assert.equal(a.veraRuntime, 2700);
    assert.deepEqual(asked, [["tt99999901", "tt99999901", "movie"]]);
  });

  test("a special doesn't get the running time of the series", () => {
    const source = readFileSync(new URL("../../bridge/plugin-api.js", import.meta.url), "utf8");
    const at = source.indexOf("veraRuntimeOf(meta, videoId, type) {");
    const body = source.slice(at, source.indexOf("\n    },", at) + 6);
    const { veraRuntimeOf } = new Function("veraRuntimeSec", `return { ${body} };`)(veraRuntimeSec);
    const videos = [{ id: "tt99999902:0:1", season: 0 }, { id: "tt99999902:0:2", season: 0, runtime: "50 min" }, { id: "tt99999902:1:1", season: 1 }, { id: "tt99999902:1:2", season: 1, runtime: "7 min" }];
    const show = { id: "tt99999902", type: "series", runtime: "45 min", videos };
    assert.deepEqual(videos.map((v) => veraRuntimeOf(show, v.id, "series")), [0, 3000, 2700, 420]);
    for (const v of [{ id: "tt99999902:0:1", season: "0" }, { id: "x1", seriesInfo: { season: 0 } }, { id: "tt99999902:0:3" }, { id: "tt99999902:0:4", season: -1 }, { id: "tt99999902:0:5", season: "Specials" }]) {
      assert.equal(veraRuntimeOf({ ...show, videos: [v] }, v.id, "series"), 0, JSON.stringify(v));
    }
    assert.equal(veraRuntimeOf({ ...show, videos: [] }, "tt99999902:2:4", "series"), 2700);
    assert.equal(veraRuntimeOf({ type: "movie", runtime: "90 min" }, "tt99999901", "movie"), 5400);
    assert.equal(veraRuntimeOf({ type: "movie" }, "tt99999901", "movie"), 0, "a guess doesn't count");
    assert.equal(veraRuntimeOf(null, "tt99999901", "movie"), 0);
  });

  test("the link check before Play goes by the same size", () => {
    const { verdict } = createLinkProber({});
    const MIB = 2 ** 20;
    for (const [total, listed] of [[29947, 0], [29947, 5e9], [433923, 3e8], [2 * MIB - 1, 0], [2 * MIB, 0], [20 * MIB - 1, 5e9], [20 * MIB, 5e9], [1.5e6, 1.5e6]]) {
      const floor = listed > 0 ? Math.min(20 * MIB, listed / 2) : 2 * MIB;
      assert.equal(verdict({ status: 200, total, type: "video/mp4", start: "" }, { size: listed }) !== "", total < floor, `${total} of ${listed}`);
    }
    assert.match(kotlin, /total >= if \(listed > 0L\) minOf\(20L \* MIB, listed \/ 2\) else 2L \* MIB\) return false/);
    // (a playlist is small and real, whatever its server calls it)
    for (const start of ["#EXTM3U\n", "\n #EXTM3U", "<MPD >", '<?xml version="1.0"?><dash:MPD xmlns="x">']) {
      assert.equal(verdict({ status: 200, total: 900, type: "application/octet-stream", start }, { size: 5e9 }), "", start);
    }
    for (const pattern of ["^\\\\s*#EXTM3U", "<(?:[\\\\w-]+:)?MPD[\\\\s>]"]) assert.ok(kotlin.includes(`Regex("${pattern}")`), pattern);
  });
});
