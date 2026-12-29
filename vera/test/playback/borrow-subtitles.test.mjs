// Subtitles borrowed from another copy (vera/playback/borrow-audio.js, vera/proofs/BorrowSubtitleSpec.lean).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { veraSubtitleCopies } from "../../playback/borrow-audio.js";

function item(id, url, d = {}, st = {}) {
  return {
    d: { source: "WEB", rate: 6, res: 1080, instant: true, ...d },
    st: {
      url,
      deepLinks: { player: `#${id}` },
      behaviorHints: { filename: st.filename || `${id}.mkv`, ...(st.behaviorHints || {}) },
      ...st,
    },
  };
}

const opts = (playing, more = {}) => ({
  playing: playing.st.deepLinks.player,
  torrents: false,
  allowed: () => true,
  dedupe: (x) => x.st.url,
  ...more,
});

describe("veraSubtitleCopies", () => {
  it("excludes playing copy, non-MKV, torrent, HLS/DASH, CAM, clip, offTitle, and denied 18+ copies", () => {
    const now = item("now", "https://a.example/now.mkv");
    const mp4 = item("mp4", "https://a.example/movie.mp4", {}, { filename: "movie.mp4" });
    const avi = item("avi", "https://a.example/movie.avi", {}, { filename: "movie.avi" });
    const hls = item("hls", "https://a.example/master.m3u8", {}, { filename: "master.m3u8" });
    const dash = item("dash", "https://a.example/manifest.mpd", {}, { filename: "manifest.mpd" });
    const torrent = { ...item("tor", "https://a.example/tor.mkv"), torrent: true };
    const cam = item("cam", "https://a.example/cam.mkv", { source: "CAM" });
    const clip = item("clip", "https://a.example/clip.mkv", { clip: true });
    const offTitle = item("off", "https://a.example/off.mkv", { offTitle: true });
    const denied = item("den", "https://a.example/den.mkv");
    const good = item("good", "https://a.example/good.mkv");
    const got = veraSubtitleCopies(
      [now, mp4, avi, hls, dash, torrent, cam, clip, offTitle, denied, good],
      opts(now, { allowed: (x) => x !== denied }),
    );
    assert.deepEqual(got.map((x) => x.url), [good.st.url]);
  });

  it("never returns uncached copies when the list marks cached ones", () => {
    const now = item("now", "https://a.example/now.mkv", { instant: true });
    const uncached = item("unc", "https://a.example/unc.mkv", { instant: false });
    const cached = item("ok", "https://a.example/ok.mkv", { instant: true });
    assert.deepEqual(veraSubtitleCopies([now, uncached, cached], opts(now)).map((x) => x.url), [cached.st.url]);
    assert.deepEqual(veraSubtitleCopies([now, uncached], opts(now)), []);
    // Lists where no addon marks cached status still allow plain links.
    const plainNow = item("pnow", "https://a.example/pnow.mkv", { instant: false });
    assert.deepEqual(veraSubtitleCopies([plainNow, uncached], opts(plainNow)).map((x) => x.url), [uncached.st.url]);
  });

  it("prefers same release source, subtitle hints, MKV hint, and moderate bitrate, deduplicating by key", () => {
    const now = item("now", "https://a.example/now.mkv", { source: "WEB" });
    const bluray = item("bd", "https://a.example/bd.mkv", { source: "BluRay", rate: 6 }, { filename: "show.MultiSub.mkv" });
    const webPlain = item("wp", "https://a.example/wp.mkv", { source: "WEB", rate: 6 }, { filename: "show.mkv" });
    const webMulti = item("wm", "https://a.example/wm.mkv", { source: "WEB", rate: 6 }, { filename: "show.WEB-DL.MultiSub.mkv" });
    const dup = item("dup", "https://b.example/wm-mirror.mkv", { source: "WEB", rate: 4 }, { filename: "show.WEB-DL.MultiSub.mkv" });
    const got = veraSubtitleCopies(
      [now, bluray, webPlain, webMulti, dup],
      opts(now, { dedupe: (x) => (x.st.url.includes("wm") ? "same-file" : x.st.url) }),
    );
    // dup wins the rate tie-break (4 vs 6) and deduplicates webMulti under the same key.
    assert.deepEqual(got.map((x) => x.url), [dup.st.url, webPlain.st.url, bluray.st.url]);
  });

  it("puts copies that were opened for their sound first, also before the same file elsewhere", () => {
    const now = item("now", "https://a.example/now.mkv");
    const best = item("best", "https://a.example/best.mkv", {}, { filename: "show.WEB-DL.MultiSub.mkv" });
    const mirror = item("mirror", "https://b.example/same.mkv", {}, { filename: "same.MultiSub.mkv" });
    const opened = item("opened", "https://a.example/same", { source: "BluRay", rate: 30 }, { filename: "same" });
    const more = { dedupe: (x) => (x.st.url.includes("same") ? "same-file" : x.st.url) };
    const urls = (extra) => veraSubtitleCopies([now, best, mirror, opened], opts(now, { ...more, ...extra })).map((x) => x.url);
    assert.deepEqual(urls({ opened: [opened.st.url] }), [opened.st.url, best.st.url]);
    assert.deepEqual(urls({}), [best.st.url, mirror.st.url]);
    // One that may no longer be watched isn't given back for having been opened.
    assert.deepEqual(urls({ opened: [opened.st.url], allowed: (x) => x !== opened }), [best.st.url, mirror.st.url]);
  });

  it("forwards proxyHeaders per donor copy", () => {
    const now = item("now", "https://a.example/now.mkv");
    const donor = item("d", "https://b.example/d.mkv", {}, {
      behaviorHints: { filename: "d.mkv", proxyHeaders: { request: { Referer: "https://b.example/" } } },
    });
    const got = veraSubtitleCopies([now, donor], opts(now));
    assert.deepEqual(got[0].headers, { Referer: "https://b.example/" });
  });
});
