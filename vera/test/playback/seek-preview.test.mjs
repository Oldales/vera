// Zero-server seek previews (vera/playback/seek-preview.js, vera/proofs/SeekPreviewSpec.lean):
// donor eligibility, 8-bit SDR / <= 720p / <= 5 Mb/s limits, cached-only, 18+ guard, and ranking.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { veraSeekPreviewCopies } from "../../playback/seek-preview.js";

const plugin = readFileSync(new URL("../../../dxbi.plugin.js", import.meta.url), "utf8");
const logRedact = readFileSync(new URL("../../sync/log-redact.js", import.meta.url), "utf8");

let n = 0;
const copy = (more = {}, st = {}) => {
  const id = `s${++n}`;
  const { torrent = false, ...d } = more;
  return {
    st: {
      url: `https://cdn.example/${id}.mkv`,
      deepLinks: { player: `#/player/${id}/a/b/series/tt999/tt999:1:1` },
      name: "Test",
      title: "Sample.2026.480p.WEB-DL.x264",
      ...st,
    },
    torrent,
    d: {
      res: 480,
      rate: 1.5,
      source: "WEB",
      instant: true,
      pending: false,
      lesser: false,
      ...d,
    },
  };
};
const link = (x) => x.st.deepLinks.player;
const opts = (playing, more = {}) => ({ playing: link(playing), torrents: false, allowed: () => true, ...more });

describe("Seek preview donor selection", () => {
  test("ranks 480p H.264 before 480p HEVC before 720p HEVC before 720p H.264, self first when small", () => {
    const main4k = copy({ res: 2160, rate: 25 }, { title: "Movie.2160p.WEB.x265" });
    const p720h264 = copy({ res: 720, rate: 2.8 }, { title: "Movie.720p.WEB.H.264" });
    const p720hevc = copy({ res: 720, rate: 2.0 }, { title: "Movie.720p.WEB.HEVC" });
    const p480hevc = copy({ res: 480, rate: 0.9 }, { title: "Movie.480p.WEB.x265" });
    const p480h264 = copy({ res: 480, rate: 1.3 }, { title: "Movie.480p.WEB.x264" });
    const out = veraSeekPreviewCopies([main4k, p720h264, p720hevc, p480hevc, p480h264], opts(main4k));
    assert.deepEqual(
      out.map((x) => x.url),
      [p480h264, p480hevc, p720hevc, p720h264].map((x) => x.st.url),
    );
    assert.ok(out.every((x) => x.self === false));

    const selfSmall = copy({ res: 720, rate: 2.5 }, { title: "Movie.720p.WEB.x264" });
    const withSelf = veraSeekPreviewCopies([p480h264, selfSmall], opts(selfSmall));
    assert.equal(withSelf[0].url, selfSmall.st.url);
    assert.equal(withSelf[0].self, true);
  });

  test("rejects >720p, >5 Mb/s, unknown rate, HDR/DV/10-bit, unsupported codecs, and unsafe copies", () => {
    const now = copy({ res: 2160, rate: 24 }, { title: "Movie.2160p" });
    const adult = copy({ res: 480, rate: 1.2 }, { title: "Adult.480p.x264" });
    const list = [
      now,
      copy({ res: 1080, rate: 4.0 }),
      copy({ res: 720, rate: 5.1 }),
      copy({ res: 480, rate: 0 }),
      copy({ res: 480, rate: 1.2, hdr: true }),
      copy({ res: 480, rate: 1.2, dv: true }),
      copy({ res: 480, rate: 1.2 }, { title: "Movie.720p.HDR10.x265" }),
      copy({ res: 480, rate: 1.2 }, { title: "Movie.480p.10bit.HEVC" }),
      copy({ res: 480, rate: 1.2 }, { title: "Movie.720p.DoVi.HEVC" }),
      copy({ res: 480, rate: 1.2 }, { title: "Movie.480p.AV1.WEB" }),
      copy({ res: 480, rate: 1.2 }, { title: "Movie.480p.VP9.WEB" }),
      copy({ res: 480, rate: 1.2, source: "CAM" }),
      copy({ res: 480, rate: 1.2, clip: true }),
      copy({ res: 480, rate: 1.2, offTitle: true }),
      copy({ res: 480, rate: 1.2, pending: true }),
      copy({ res: 480, rate: 1.2, torrent: true }),
      copy({ res: 480, rate: 1.2 }, { url: "https://cdn.example/master.m3u8" }),
      copy({ res: 480, rate: 1.2 }, { url: "https://cdn.example/manifest.mpd" }),
      adult,
    ];
    const out = veraSeekPreviewCopies(list, opts(now, { allowed: (x) => x !== adult }));
    assert.deepEqual(out, []);
  });

  test("never opens a copy that doesn't say it's cached, also when no copy in the list does", () => {
    const now = copy({ res: 2160, rate: 24, instant: true });
    const uncached = copy({ res: 480, rate: 1.2, instant: false });
    assert.deepEqual(veraSeekPreviewCopies([now, uncached], opts(now)), []);
    now.d.instant = false;
    assert.deepEqual(veraSeekPreviewCopies([now, uncached], opts(now)), []);
    // The one that plays is open already
    assert.deepEqual(veraSeekPreviewCopies([uncached], opts(uncached)).map((x) => x.self), [true]);
  });

  test("preserves each donor's own request headers and is capped at 4", () => {
    const now = copy({ res: 2160, rate: 24 });
    const c1 = copy({ res: 480, rate: 1.0 }, { behaviorHints: { proxyHeaders: { request: { "X-Donor": "1" } } } });
    const rest = [1.1, 1.2, 1.3, 1.4].map((r) => copy({ res: 480, rate: r }));
    const out = veraSeekPreviewCopies([now, c1, ...rest], opts(now));
    assert.equal(out.length, 4);
    assert.deepEqual(out[0].headers, { "X-Donor": "1" });
    assert.deepEqual(out[1].headers, {});
  });

  test("synced into dxbi.plugin.js and allowed in log-redact.js", () => {
    assert.ok(plugin.includes("VERA:BEGIN vera/playback/seek-preview.js"));
    assert.ok(plugin.includes("veraSeekPreviewCopies("));
    assert.ok(logRedact.includes('"phone.veraSeekPreviewCopies"'));
  });
});
