// Vera's stream picker code (vera/picker/*.js), on its own: no dx.bi checkout needed.
//   node --test "vera/test/*.test.mjs"
// vera/picker-fix.ps1 puts these files into dx.bi's plugin; build.test.mjs tests them there.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { AI_MODULES, moduleScript } from "../../module-script.mjs";
import { isUsableStream } from "../../picker/core.js";
import { adultCtx, readyMeta } from "../adult-globals.mjs";
import { sliceBetween } from "../repo.mjs";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "picker");
const pluginText = readFileSync(join(dir, "..", "..", "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n");
function syncedBlock(rel) {
  const a = pluginText.indexOf(`/* VERA:BEGIN ${rel} */`);
  const b = pluginText.indexOf(`/* VERA:END ${rel} */`, a);
  assert.ok(a >= 0 && b > a, `missing synced block ${rel}`);
  return pluginText.slice(a, b);
}
const episodesSrc = syncedBlock("vera/core/episodes.js");
const coreSrc = syncedBlock("vera/picker/core.js");
const adultSafetySrc = syncedBlock("vera/core/adult-safety.js");
const normalizeSrc = syncedBlock("vera/picker/normalize.js");
const routeHealthSrc = syncedBlock("vera/picker/route-health.js");
const aliasesSrc = syncedBlock("vera/picker/aliases.js");
const streamCheckSrc = syncedBlock("vera/picker/stream-check.js");

// Runs the corresponding unified ES module(s) in a fresh sandbox (with the plugin's globals it reads) and returns the names asked for
function load(file, names, globals = {}) {
  let src;
  if (file === "fold.js" || file === "prefs.js" || file === "rules.js") {
    src = coreSrc;
  } else if (file === "play.js") {
    src = `${episodesSrc}\n${adultSafetySrc}\n${coreSrc}\n${normalizeSrc}\n${routeHealthSrc}\nconst veraLink = createLinkProber({});`;
  } else {
    src = readFileSync(join(dir, file), "utf8");
  }
  const ctx = {
    URL, Map, Set, Date, Math, Number, String, Array, Object, RegExp, JSON, Promise,
    ...globals,
  };
  return vm.runInNewContext(`${src}\n;({ ${names.join(", ")} })`, ctx);
}
function prefs({ maxRate = "25", hdr = "auto", decoders = null, hdrMedia = true } = {}) {
  const settings = { veraMaxRate: maxRate, veraHdrScreen: hdr };
  const window = { matchMedia: () => ({ matches: hdrMedia }), __dxbiTv: decoders ? { deviceInfo: () => ({ veraDecoders: decoders }) } : undefined };
  return { settings, ...load("prefs.js", ["veraRate", "veraPick"], { settings, window }) };
}

describe("fold.js: labels in small capitals, superscripts and styled letters", () => {
  const { veraFold } = load("fold.js", ["veraFold"]);
  test("small capitals", () => {
    assert.equal(veraFold("ʙʟᴜʀᴀʏ"), "BLURAY");
    assert.equal(veraFold("ʀᴇᴍᴜx"), "REMUx");
    assert.equal(veraFold("ᴡᴇʙ-ᴅʟ"), "WEB-DL");
  });
  test("superscripts and bold letters", () => {
    assert.equal(veraFold("15.8 ᴹᵇᵖˢ"), "15.8 Mbps");
    assert.equal(veraFold("⁴ᴷ"), "4K");
    assert.equal(veraFold("\u{1D401}\u{1D425}\u{1D42E}\u{1D411}\u{1D41A}\u{1D432}"), "BluRay");
  });
  test("plain text is left as it is", () => assert.equal(veraFold("Film.2160p.WEB-DL 4 GB"), "Film.2160p.WEB-DL 4 GB"));
});

describe("prefs.js veraRate: the bitrate a label states", () => {
  const { veraRate } = prefs();
  test("Mbit/s and Gbit/s", () => {
    assert.equal(veraRate("7.25 GB · 15.8 Mbps"), 15.8);
    assert.equal(veraRate("2 Gbps"), 2000);
    assert.equal(veraRate("12 Mb/s"), 12);
    assert.equal(veraRate("19,4 Mbit/s"), 19.4);
    assert.equal(veraRate("1,024 Mbps"), 1024);
  });
  test("the largest figure, never a smaller one", () => assert.equal(veraRate("6 Mbps | 18 Mbps"), 18));
  test("Kbit/s figures are audio", () => assert.equal(veraRate("640 Kbps"), 0));
  test("an audio figure is not the video's", () => {
    assert.equal(veraRate("Audio: 6 Mbps"), 0);
    assert.equal(veraRate("DTS 1.5 Mbps"), 0);
    assert.equal(veraRate("DTS 1.5 Mbps | 14 Mbps"), 14);
  });
  test("a rate that would mean over 6 hours of video with the file's size is not believed", () => {
    assert.equal(veraRate("0.5 Mbps", 5e9), 0);
    assert.equal(veraRate("10 Mbps", 5e9), 10);
  });
  test("no figure", () => assert.equal(veraRate("Film.1080p.WEB"), 0));
});

describe("prefs.js veraPick: limit, screen and device", () => {
  test("Biggest stream to pick", () => {
    const { veraPick, settings } = prefs({ maxRate: "25" });
    assert.equal(veraPick.cap(), 25);
    assert.equal(veraPick.fits({ rate: 20 }), true);
    assert.equal(veraPick.fits({ rate: 25 }), true);
    assert.equal(veraPick.fits({ rate: 30 }), false);
    assert.equal(veraPick.fits({ rate: 0 }), false, "not stating a bitrate counts as over");
    settings.veraMaxRate = "0";
    assert.equal(veraPick.cap(), 0);
    assert.equal(veraPick.fits({ rate: 0 }), true);
  });
  test("closest to the limit ranks first, over it ranks with nothing added", () => {
    const { veraPick } = prefs({ maxRate: "25" });
    assert.ok(veraPick.rate({ rate: 24 }) > veraPick.rate({ rate: 10 }));
    assert.ok(veraPick.rate({ rate: 10 }) > veraPick.rate({ rate: 40 }));
    assert.ok(veraPick.rate({ rate: 10 }) < 1e5, "never above ready to play");
  });
  test("My screen shows HDR", () => {
    assert.equal(prefs({ hdr: "no" }).veraPick.look({}), 10, "SDR first without HDR");
    assert.equal(prefs({ hdr: "yes" }).veraPick.look({}), 0);
    assert.equal(prefs({ hdr: "yes" }).veraPick.look({ hdr: true }), 2);
    assert.equal(prefs({ hdr: "auto", hdrMedia: false }).veraPick.look({}), 10);
    assert.equal(prefs({ hdr: "auto", hdrMedia: true }).veraPick.look({}), 0);
  });
  test("what the device can decode (Android reports it; elsewhere everything plays)", () => {
    const pc = prefs().veraPick;
    assert.equal(pc.playable({ dv: true, codec: "HEVC", res: 2160 }), true);
    const phone = prefs({ decoders: { dv: false, hevc4k10: false, av1: false } }).veraPick;
    assert.equal(phone.playable({ dv: true }), false);
    assert.equal(phone.playable({ codec: "HEVC", res: 2160 }), false);
    assert.equal(phone.playable({ codec: "HEVC", res: 1080 }), true);
    assert.equal(phone.playable({ codec: "AV1", res: 1080 }), false);
    assert.equal(phone.playable({ codec: "AVC", res: 2160 }), true);
    assert.ok(phone.rate({ dv: true, rate: 10 }) < phone.rate({ rate: 0 }), "after everything it can play");
  });
  test("within: playable, then ready, then within the limit", () => {
    const { veraPick } = prefs({ maxRate: "25", decoders: { dv: false } });
    const s = (name, d) => ({ name, d: { rate: 10, ...d } });
    const names = (l) => l.map((x) => x.name);
    assert.deepEqual(names(veraPick.within([s("dv", { dv: true, instant: true }), s("ok", { instant: true })])), ["ok"]);
    assert.deepEqual(names(veraPick.within([s("dv", { dv: true })])), ["dv"], "only what it can't decode: kept");
    assert.deepEqual(names(veraPick.within([s("slow", {}), s("ready", { instant: true }), s("big", { instant: true, rate: 60 })])), ["ready"]);
    assert.deepEqual(names(veraPick.within([s("big", { instant: true, rate: 60 }), s("big2", { instant: true, rate: 0 })])), ["big2"], "nothing within: no stated bitrate ahead of over the cap");
    assert.deepEqual(names(veraPick.within([s("big", { instant: true, rate: 60 }), s("big2", { instant: true, rate: 40 })])), ["big", "big2"], "all over the cap: all");
  });
});

describe("prefs.js veraPick.release: the release a file belongs to", () => {
  const { veraPick } = prefs();
  const rel = (f) => veraPick.release(f);
  test("group, streaming service and kind of copy", () => {
    assert.equal(rel("Succession S01E01 1080p AMZN WEB-DL DDP5 1 H 264-NTb.mkv"), "ntb|amzn|web");
    assert.equal(rel("Succession.S01E02.Sht.Show.at.the.Fk.Factory.1080p.AMZN.WEB-DL.DDP5.1.H.264-NTb.mkv"), "ntb|amzn|web");
    assert.equal(rel("Succession.S01E02.1080p.BluRay.x264-SHORTBREHD.mkv"), "shortbrehd||bluray");
    assert.equal(rel("Show.S01E02.1080p.BluRay.REMUX.AVC.DTS-HD.MA.5.1-EPSiLON.mkv"), "epsilon||remux");
    assert.equal(rel("Show.S01E02.1080p.AMZN.WEB-Rip-GRP.mkv"), "grp|amzn|webrip");
    assert.equal(rel("Show.S01E02.720p.HDTV.x264-GRP.mkv"), "grp||hdtv");
  });
  test("another service or kind is another release", () => {
    assert.notEqual(rel("Succession.S01E02.1080p.HMAX.WEB-DL.DDP5.1.H.264-NTb.mkv"), rel("Succession S01E01 1080p AMZN WEB-DL DDP5 1 H 264-NTb.mkv"));
    assert.notEqual(rel("Show.S01E02.NF.1080p.WEB-DL-NTb.mkv"), rel("Show.S01E01.AMZN.1080p.WEB-DL-NTb.mkv"));
    assert.notEqual(rel("Show.S01E02.1080p.BluRay-NTb.mkv"), rel("Show.S01E01.1080p.WEB-DL-NTb.mkv"));
  });
  test("site tags after the group are not part of it", () => {
    assert.equal(rel("Succession.S01E02.720p.WEB.H264-DEFLATE[eztv].mkv"), "deflate||web");
    assert.equal(rel("Show.S01E02.2160p.WEB-DL.DDP5.1.HDR.H.265-FLUX [rarbg].mkv"), "flux||web");
  });
  test("no group: null", () => {
    for (const f of ["Show.S01E02.1080p.WEB-DL.mkv", "Show.S01E02.1080p.BluRay.x264.mkv", "Show.S01E02.1080p.AMZN.WEB-DL.DD5.1.H.264.Amedia.PAL.mkv", "Show S01E02.mp4", null, undefined, ""]) {
      assert.equal(rel(f), null, String(f));
    }
  });
  test("format and audio words after the dash are not a group", () => {
    for (const f of ["Show.S01E01.1080p-TrueHD.mkv", "Show.S01E01.1080p.BluRay-DTS-HD.mkv", "Show.S01E01.1080p.WEB-Atmos.mkv", "Show.S01E01.1080p.WEB.DDPA5.1-DDPA5.mkv", "Show.S01E01.1080p-x265.mkv", "Show.S01E01.1080p-HEVC.mkv", "Show.S01E01-1080.mkv", "Show.S01E01.1080p.WEB-DL-DUAL.mkv", "Show.S01E01.1080p.WEB-DL-MULTI.mkv"]) {
      assert.equal(rel(f), null, f);
    }
  });
  test("a service named before the resolution", () => assert.equal(rel("Show.S01E01.AMZN.1080p.WEB-DL-NTb.mkv"), "ntb|amzn|web"));
  test("services that are everyday words count only right before WEB", () => {
    assert.equal(rel("Show.S01E02.1080p.MAX.WEB-DL.DDP5.1.H.264-NTb.mkv"), "ntb|max|web");
    assert.equal(rel("Show.S01E02.Max.Speed.1080p.WEB-DL-GRP.mkv"), "grp||web");
    assert.equal(rel("Show.S01E02.Do.It.Now.1080p.AMZN.WEB-DL-NTb.mkv"), "ntb|amzn|web");
    assert.equal(rel("Show.S01E04.Now.AMZN.WEB-DL-GRP.mkv"), "grp|amzn|web");
    assert.equal(rel("Show.1x04.It.AMZN.WEB-DL-GRP.mkv"), "grp|amzn|web");
    // (known limit: an episode title ending in "Now" right before WEB-DL reads as the NOW service)
    assert.equal(rel("Show.S01E02.Another.Day.NOW.WEB-DL-NTb.mkv"), "ntb|now|web");
  });
  test("the show's and episode's names are not read as a service or kind", () => {
    assert.equal(rel("Max.S01E02.1080p.AMZN.WEB-Rip-GRP.mkv"), "grp|amzn|webrip");
    assert.equal(rel("Stan.Against.Evil.S01E02.1080p.WEB-DL-GRP.mkv"), "grp||web");
    assert.equal(rel("Remux.Kings.S01E02.1080p.WEB-DL-GRP.mkv"), "grp||web");
    assert.equal(rel("Show.S01E03.Make.It.or.Break.It.1080p.HMAX.WEB-DL-NTb.mkv"), "ntb|hmax|web");
    assert.equal(rel("Show.S01E04.The.Web.1080p.BluRay.x264-GRP.mkv"), "grp||bluray");
  });
});

describe("prefs.js veraPick.sameRelease: the release chosen last time", () => {
  const { veraPick } = prefs();
  const NOT_LISTED = "(not listed)";
  const x = (filename, res = 1080, langs = ["English"]) => ({ d: { res, langs }, hint: { filename } });
  const first = (l) => l[0];
  const memory = { release: "Show.S01E01.1080p.AMZN.WEB-DL-NTb.mkv", res: 1080, langs: ["English"] };
  const ntb = x("Show.S01E02.1080p.AMZN.WEB-DL-NTb.mkv");
  test("found: similar, not same", () => {
    const r = veraPick.sameRelease([x("Show.S01E02.1080p.AMZN.WEB-DL-OTHER.mkv"), ntb], memory, first, Infinity, NOT_LISTED);
    assert.equal(r.item, ntb);
    assert.equal(r.how, "similar");
  });
  test("the best of several, as Best match orders them", () => {
    const other = x("Show.S01E02.Extended.1080p.AMZN.WEB-DL-NTb.mkv");
    assert.equal(veraPick.sameRelease([ntb, other], memory, (l) => l.at(-1), Infinity, NOT_LISTED).item, other);
  });
  test("the file name given as filename works too", () => {
    assert.equal(veraPick.sameRelease([ntb], { ...memory, release: undefined, filename: memory.release }, first, Infinity, NOT_LISTED).item, ntb);
  });
  test("only at the same resolution", () => assert.equal(veraPick.sameRelease([x("Show.S01E02.720p.AMZN.WEB-DL-NTb.mkv", 720)], memory, first, Infinity, NOT_LISTED), null));
  test("only within the quality limit", () => {
    assert.equal(veraPick.sameRelease([ntb], memory, first, 720, NOT_LISTED), null);
    assert.equal(veraPick.sameRelease([ntb], { ...memory, res: undefined }, first, 720, NOT_LISTED), null);
  });
  test("only in a language heard last time", () => {
    assert.equal(veraPick.sameRelease([x("Show.S01E02.1080p.AMZN.WEB-DL-NTb.mkv", 1080, ["Russian"])], memory, first, Infinity, NOT_LISTED), null);
    assert.ok(veraPick.sameRelease([x("Show.S01E02.1080p.AMZN.WEB-DL-NTb.mkv", 1080, ["Russian", "English"])], memory, first, Infinity, NOT_LISTED));
    assert.ok(veraPick.sameRelease([x("Show.S01E02.1080p.AMZN.WEB-DL-NTb.mkv", 1080, ["Russian"])], { ...memory, langs: [NOT_LISTED] }, first, Infinity, NOT_LISTED), "no language stated last time: any");
  });
  test("no group in last time's file: nothing to go by", () => {
    assert.equal(veraPick.sameRelease([ntb], { ...memory, release: "Show.S01E01.1080p.WEB-DL.mkv" }, first, Infinity, NOT_LISTED), null);
    assert.equal(veraPick.sameRelease([ntb], { res: 1080, langs: [] }, first, Infinity, NOT_LISTED), null);
  });
});

describe("play.js: which episode Play plays", () => {
  const { veraNextUp, veraFirstOut } = load("play.js", ["veraNextUp", "veraFirstOut"], { Date });
  const past = "2020-01-01T00:00:00.000Z";
  const future = new Date(Date.now() + 864e5 * 30).toISOString();
  const ep = (season, episode, more = {}) => ({ id: `tt1:${season}:${episode}`, season, episode, released: past, ...more });
  test("unfinished: that episode (null leaves dx.bi's choice)", () => {
    assert.equal(veraNextUp([ep(1, 1, { progress: 50 }), ep(1, 2)], "tt1:1:1"), null);
  });
  test("finished (90% or more): the next one", () => {
    assert.equal(veraNextUp([ep(1, 1, { progress: 95 }), ep(1, 2)], "tt1:1:1").id, "tt1:1:2");
    assert.equal(veraNextUp([ep(1, 2), ep(1, 1, { progress: 90 })], "tt1:1:1").id, "tt1:1:2", "in episode order");
  });
  test("marked watched and not started again: the next one", () => {
    assert.equal(veraNextUp([ep(1, 1, { watched: true, progress: 1 }), ep(1, 2)], "tt1:1:1").id, "tt1:1:2");
    assert.equal(veraNextUp([ep(1, 1, { watched: true, progress: 40 }), ep(1, 2)], "tt1:1:1"), null);
  });
  test("across seasons, skipping specials and episodes not out yet", () => {
    assert.equal(veraNextUp([ep(1, 10, { progress: 99 }), ep(0, 1), ep(2, 1)], "tt1:1:10").id, "tt1:2:1");
    assert.equal(veraNextUp([ep(1, 10, { progress: 99 }), ep(2, 1, { released: future })], "tt1:1:10"), null, "caught up");
    assert.equal(veraNextUp([ep(1, 10, { progress: 99 }), ep(2, 1, { upcoming: true })], "tt1:1:10"), null);
  });
  test("a special is played again", () => assert.equal(veraNextUp([ep(0, 1, { progress: 99 }), ep(0, 2)], "tt1:0:1"), null));
  test("a show numbered without seasons", () => {
    const v = (n, more = {}) => ({ id: `k:${n}`, episode: n, released: past, ...more });
    assert.equal(veraNextUp([v(1, { progress: 95 }), v(2)], "k:1").id, "k:2");
  });
  test("never watched: the first episode that is out", () => {
    assert.equal(veraFirstOut([ep(0, 1), ep(1, 2), ep(1, 1)]).id, "tt1:1:1");
    assert.equal(veraFirstOut([ep(1, 1, { released: future })]), null);
  });
});

describe("play.js veraLink: the picked link answers with the file", () => {
  const GB = 2 ** 30, MB = 2 ** 20;
  // a fake network: url -> { status, headers } | "error" (down) | "blocked" (doesn't let a page read
  // its answer: fails like "error", but a no-cors request reaches it) | "hang" (answers only when aborted)
  function link(answers, { timeoutNow = false } = {}) {
    const logs = [], asked = [], read = [];
    const fetch = (url, { headers, signal, mode } = {}) => {
      asked.push({ url, range: headers && headers.Range, mode });
      const a = answers[url];
      if (a === "error" || (a === "blocked" && mode !== "no-cors")) return Promise.reject(new TypeError("Failed to fetch"));
      if (a === "blocked") return Promise.resolve({ status: 0, type: "opaque", body: null, headers: { get: () => null } });
      if (a === "hang") return new Promise((_, no) => signal.addEventListener("abort", () => no(new DOMException("aborted", "AbortError"))));
      // body: text, or { chunks, size } (chunks of size bytes, counted as they are read)
      const body = a.body === undefined ? null : {
        getReader() {
          const chunks = typeof a.body === "string" ? [new TextEncoder().encode(a.body)] : Array.from({ length: a.body.chunks }, () => new Uint8Array(a.body.size));
          return { read: async () => (chunks.length ? (read.push(chunks[0].length), { done: false, value: chunks.shift() }) : { done: true }) };
        },
      };
      return Promise.resolve({ status: a.status, body, headers: { get: (k) => (a.headers || {})[k.toLowerCase()] ?? null } });
    };
    const setTimeout = timeoutNow ? (fn) => { queueMicrotask(fn); return 0; } : globalThis.setTimeout;
    const { veraLink } = load("play.js", ["veraLink"], { fetch, AbortController, setTimeout, clearTimeout, TextDecoder, log: (...a) => logs.push(a.join(" ")) });
    return { veraLink, logs, asked, read };
  }
  const item = (url, size = 0, filename = url) => ({ st: { url, behaviorHints: { filename } }, d: { size } });
  const file = { status: 200, headers: { "content-length": String(17 * GB), "content-type": "application/octet-stream" } };
  const clip = { status: 200, headers: { "content-length": "403214", "content-type": "video/mp4" } };

  test("the rules", () => {
    const { veraLink } = link({});
    assert.equal(veraLink.verdict({ status: 206, total: 17 * GB, type: "application/octet-stream" }), "");
    assert.equal(veraLink.verdict({ status: 200, total: 0, type: "video/x-matroska" }), "", "size not stated: fine");
    assert.equal(veraLink.verdict({ status: 200, total: 400000, type: "video/mp4" }), "a short clip, not the file");
    assert.equal(veraLink.verdict({ status: 200, total: 15 * MB, type: "video/mp4" }, { size: 16 * MB }), "", "about the size the label states");
    assert.equal(veraLink.verdict({ status: 200, total: 15 * MB, type: "video/mp4" }, { size: 4 * GB }), "a short clip, not the file");
    assert.equal(veraLink.verdict({ status: 404, total: 0 }), "dead (HTTP 404)");
    assert.equal(veraLink.verdict({ status: 0 }), "dead (no answer)");
    assert.equal(veraLink.verdict({ status: 200, total: 9000, type: "text/html; charset=utf-8" }), "a page, not a video");
    assert.equal(veraLink.verdict({ status: 200, total: 900, type: "application/json" }), "a page, not a video");
  });
  test("a link answering with the file: fine, one plain GET (no Range: a WebView would need the addon's permission)", async () => {
    const { veraLink, asked } = link({ "https://a/1": file, "https://a/206": { status: 206, headers: { "content-range": `bytes 0-65535/${17 * GB}`, "content-length": "65536" } } });
    assert.equal(await veraLink.check(item("https://a/1")), "");
    assert.deepEqual(asked, [{ url: "https://a/1", range: undefined, mode: undefined }]);
    assert.equal(await veraLink.check(item("https://a/206")), "", "a part of the file (its total read from Content-Range)");
  });
  test("a server that doesn't let a page read its answer (the apps' WebView): reached, so fine", async () => {
    const { veraLink, asked } = link({ "https://a/blocked": "blocked", "https://a/down": "error" });
    assert.equal(await veraLink.check(item("https://a/blocked")), "");
    assert.deepEqual(asked.map((x) => x.mode), [undefined, "no-cors"]);
    assert.equal(await veraLink.check(item("https://a/down")), "dead (no answer)");
  });
  test("the addon's short clip, an error or no answer: not the file", async () => {
    const { veraLink } = link({ "https://a/clip": clip, "https://a/gone": { status: 404 }, "https://a/down": "error" });
    assert.equal(await veraLink.check(item("https://a/clip", 4 * GB)), "a short clip, not the file");
    assert.equal(await veraLink.check(item("https://a/gone")), "dead (HTTP 404)");
    assert.equal(await veraLink.check(item("https://a/down")), "dead (no answer)");
  });
  test("over 6 s: fine (the player gets its turn)", async () => {
    const { veraLink } = link({ "https://a/slow": "hang" }, { timeoutNow: true });
    assert.equal(await veraLink.check(item("https://a/slow")), "");
  });
  test("HLS and DASH playlists are small and fine", async () => {
    const { veraLink } = link({
      "https://a/hls": { status: 200, headers: { "content-length": "900", "content-type": "application/vnd.apple.mpegurl" }, body: "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000\nv.m3u8\n" },
      "https://a/hls-text": { status: 200, headers: { "content-length": "900", "content-type": "text/plain" }, body: "#EXTM3U\n#EXTINF:6,\nseg1.ts\n" },
      "https://a/hls-octet": { status: 200, headers: { "content-length": "900", "content-type": "application/octet-stream" }, body: "#EXTM3U\n" },
      "https://a/dash": { status: 200, headers: { "content-length": "3000", "content-type": "application/dash+xml" }, body: '<?xml version="1.0"?>\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011">' },
      "https://a/dash-xml": { status: 200, headers: { "content-length": "3000", "content-type": "application/xml" }, body: '<?xml version="1.0"?>\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011">' },
      "https://a/hls-bom": { status: 200, headers: { "content-length": "900", "content-type": "text/plain" }, body: "﻿#EXTM3U\n#EXTINF:6,\nseg1.ts\n" },
      "https://a/dash-comment": { status: 200, headers: { "content-length": "3000", "content-type": "application/xml" }, body: '﻿<?xml version="1.0" encoding="UTF-8"?>\n<!-- made by a packager -->\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static">' },
      "https://a/dash-ns": { status: 200, headers: { "content-length": "3000", "content-type": "text/xml" }, body: '<?xml version="1.0"?><mpd:MPD xmlns:mpd="urn:mpeg:dash:schema:mpd:2011">' },
      "https://a/page": { status: 200, headers: { "content-length": "3000", "content-type": "text/html" }, body: "<!doctype html><title>Error</title>" },
    });
    for (const u of ["hls", "hls-text", "hls-octet", "hls-bom", "dash", "dash-xml", "dash-comment", "dash-ns"]) assert.equal(await veraLink.check(item(`https://a/${u}`, 4 * GB)), "", u);
    assert.equal(await veraLink.check(item("https://a/page", 4 * GB)), "a page, not a video");
  });
  test("a server ignoring Range: at most the first 4 KB are read", async () => {
    const { veraLink, read } = link({ "https://a/whole": { status: 200, headers: { "content-length": String(400000), "content-type": "video/mp4" }, body: { chunks: 100, size: 4000 } } });
    assert.equal(await veraLink.check(item("https://a/whole", 4 * GB)), "a short clip, not the file");
    assert.ok(read.length <= 2, `read ${read.length} chunks`);
  });
  test("a stream the player sends its own headers with isn't checked", async () => {
    const { veraLink, asked } = link({ "https://a/auth": { status: 403 } });
    assert.equal(await veraLink.check({ st: { url: "https://a/auth", behaviorHints: { proxyHeaders: { request: { Authorization: "Bearer x" } } } }, d: {} }), "");
    assert.equal(asked.length, 0);
    assert.equal(await veraLink.check({ st: { url: "https://a/auth", behaviorHints: { proxyHeaders: { request: {} } } }, d: {} }), "dead (HTTP 403)", "no headers given: checked");
  });
  test("torrents and links on this device aren't checked", async () => {
    const { veraLink, asked } = link({});
    assert.equal(await veraLink.check({ st: { infoHash: "abc" }, d: {} }), "");
    assert.equal(await veraLink.check(item("http://127.0.0.1:11470/abc/0")), "");
    assert.equal(await veraLink.check(item("http://localhost:11470/abc/0")), "");
    assert.equal(asked.length, 0);
  });
  test("first: the first that answers with the file; the others go in bad and the log", async () => {
    const { veraLink, logs } = link({ "https://a/clip": clip, "https://a/gone": { status: 410 }, "https://a/1": file, "https://a/2": file });
    const items = [item("https://a/clip", 4 * GB, "Film.2160p-WebVision.mkv"), item("https://a/gone"), item("https://a/1"), item("https://a/2")];
    const bad = new Set();
    assert.equal(await veraLink.first(items, bad), items[2]);
    assert.deepEqual([...bad], [items[0], items[1]]);
    assert.equal(logs.length, 2);
    assert.match(logs[0], /short clip.*Film\.2160p-WebVision\.mkv/);
  });
  test("first with a time budget: when it's up, the next one not found bad, unchecked", async () => {
    const { veraLink } = link({ "https://a/clip": clip, "https://a/slow": "hang", "https://a/1": file });
    const items = [item("https://a/clip", 4 * GB), item("https://a/slow"), item("https://a/1")];
    const bad = new Set();
    const t0 = Date.now();
    assert.equal(await veraLink.first(items, bad, null, 300), items[1], "the slow one, not the clip found before it");
    assert.ok(Date.now() - t0 < 2000, `within the budget (${Date.now() - t0} ms)`);
    assert.deepEqual([...bad], [items[0]]);
    const one = item("https://a/1");
    assert.equal(await veraLink.first([one], new Set(), null, 300), one, "in time: as without a budget");
    assert.equal(await veraLink.first([item("https://a/clip", 4 * GB)], new Set(), null, 300), null, "in time, none good: null");
  });
  test("ahead: the title page's pick is checked once, after the streams settle; first() reuses that answer", async () => {
    const { veraLink, asked } = link({ "https://a/clip": clip, "https://a/1": file });
    const dead = item("https://a/clip", 4 * GB), good = item("https://a/1");
    // (the streams change three times: only the last pick is checked, once)
    veraLink.ahead(good, 20); veraLink.ahead(good, 20); veraLink.ahead(dead, 20);
    await new Promise((r) => setTimeout(r, 80));
    assert.deepEqual(asked.map((a) => a.url), ["https://a/clip"]);
    const bad = new Set();
    assert.equal(await veraLink.first([dead, good], bad), good, "the clip found ahead is skipped without asking again");
    assert.deepEqual(asked.map((a) => a.url), ["https://a/clip", "https://a/1"]);
    assert.deepEqual([...bad], [dead]);
    // a minute on, it's asked again
    veraLink.known.get("https://a/clip").at -= 61000;
    await veraLink.first([dead], new Set());
    assert.equal(asked.filter((a) => a.url === "https://a/clip").length, 2);
  });
  test("first: none answers, or the answer isn't wanted any more: null", async () => {
    const { veraLink } = link({ "https://a/clip": clip, "https://a/1": file });
    assert.equal(await veraLink.first([item("https://a/clip")], new Set()), null);
    assert.equal(await veraLink.first([item("https://a/1")], new Set(), () => false), null);
  });
});

describe("play.js veraOnlyThisEpisode: drop low-confidence mismatched streams from pick and display", () => {
  const { veraOnlyThisEpisode, veraWrongStreamLinks } = load("play.js", ["veraOnlyThisEpisode", "veraWrongStreamLinks"]);
  const videos = [
    { id: "tt1:2:3", season: 2, episode: 3, title: "Auto Erotic Assimilation" },
    { id: "tt1:2:9", season: 2, episode: 9, title: "Mortynight Run" },
    { id: "tt1:2:10", season: 2, episode: 10, title: "The Wedding Squanchers" },
  ];
  const state = { metaItem: { content: { type: "Ready", content: { name: "Rick and Morty", type: "series", videos } } } };
  const file = (filename) => ({ st: { behaviorHints: filename === undefined ? {} : { filename } } });
  const keep = (names, videoId = "tt1:2:10", customState = state, type = "series") => {
    const items = names.map((n) => (typeof n === "object" && n !== null ? n : file(n)));
    veraOnlyThisEpisode(items, customState, { videoId, type });
    return items.map((x) => (x.st.behaviorHints && x.st.behaviorHints.filename) ?? x.st.title ?? x.st.description);
  };
  test("another episode's SxxEyy is left out", () => {
    assert.deepEqual(keep(["Show.S02E03.1080p.mkv", "Show.S02E10.1080p.mkv"]), ["Show.S02E10.1080p.mkv"]);
    assert.deepEqual(keep(["Show.2x03.mkv", "Show.2x10.mkv"]), ["Show.2x10.mkv"]);
    assert.deepEqual(keep(["Show.S01E10.mkv", "Show.S02E10.mkv"]), ["Show.S02E10.mkv"], "another season");
    assert.deepEqual(keep(["Show Season 2 Episode 3.mkv", "Show Season 2 Episode 10.mkv"]), ["Show Season 2 Episode 10.mkv"]);
  });
  test("a file covering this episode (range) stays", () => {
    assert.deepEqual(keep(["Show.S02E09-E10.mkv", "Show.S02E03.mkv"]), ["Show.S02E09-E10.mkv"]);
    assert.deepEqual(keep(["Show.S02E09E10.mkv", "Show.S02E01-E02.mkv"]), ["Show.S02E09E10.mkv"]);
    assert.deepEqual(keep(["Show.S02E09-S02E10.mkv", "Show.S02E03-S02E04.mkv"]), ["Show.S02E09-S02E10.mkv"]);
  });
  test("a season pack's file named by another episode's title is left out", () => {
    assert.deepEqual(keep(["14 - Auto Erotic Assimilation.mkv", "20 - The Wedding Squanchers.mkv"]), ["20 - The Wedding Squanchers.mkv"]);
  });
  test("files with no name or no episode title (title + year + SxxEyy) stay", () => {
    assert.deepEqual(keep([undefined, "Show.Season.2.1080p.mkv", "Show.S02E10.2015.1080p.WEB-DL.mkv", "Show.S02E03.mkv"]), [undefined, "Show.Season.2.1080p.mkv", "Show.S02E10.2015.1080p.WEB-DL.mkv"]);
  });
  test("when every file clearly points elsewhere, none are kept or displayed", () => {
    assert.deepEqual(keep(["Show.S02E03.mkv", "Show.S02E09.mkv"]), []);
  });
  test("mislabeled SxxEyy with another episode's title (including apostrophe differences) is dropped", () => {
    const atVideos = [
      { id: "tt1305826:4:6", season: 4, episode: 6, title: "Daddy's Little Monster" },
      { id: "tt1305826:4:11", season: 4, episode: 11, title: "Beyond This Earthly Realm" },
      { id: "tt1305826:4:12", season: 4, episode: 12, title: "Gotcha!" },
      { id: "tt1305826:4:16", season: 4, episode: 16, title: "Burning Low" },
    ];
    const atState = { metaItem: { content: { type: "Ready", content: { name: "Adventure Time", type: "series", videos: atVideos } } } };
    const kept = keep([
      "Adventure.Time.With.Finn.And.Jake.S04E11.Beyond.This.Earthly.Realm.1080p.BluRay.x264.mkv",
      "Adventure.Time.With.Finn.And.Jake.S04E11.1080p.BluRay.x264-DEiMOS.mkv",
      "tvr-at-amfuj-s04e11-1080p.mkv",
      "89 - Beyond This Earthly Realm.mkv",
      "Adventure Time (2008) - S04E11 - Beyond This Earthly Realm (1080p BluRay x265 ImE).mkv",
      "Adventure.Time.S04E11.Daddys.Little.Monster.1080p.AMZN.WEB-DL.mkv",
      "Adventure.Time.S04E11.1080p.HMAX.WEB-DL.x264.mkv",
      "Adventure.Time.S04E11.Burning.Low.PL.1080p.HMAX.WEB-DL.DDP2.0.H264-Ralf.mkv",
      "Adventure Time - S04-E11-E12 - Beyond This Earthly Realm - Gotcha! - 1080p WEB-DL.mkv",
      "Adventure.Time.S04E11.Some.Completely.Unrelated.Episode.1080p.WEB-DL.mkv",
      "Adventure.Time.S04E11.MULTI.1080p.Bluray.x265-NoFace696.mkv",
      "Adventure.Time.S04E11.Sample.1080p.mkv",
      "Hora.de.Aventura.S04E11.2010.1080p-Dual-Lat.mkv",
      "Pora Na Przygodę - S04E11 [odcinek 89] - Spacer w zaświatach.avi",
    ], "tt1305826:4:11", atState);
    assert.deepEqual(kept, [
      "Adventure.Time.With.Finn.And.Jake.S04E11.Beyond.This.Earthly.Realm.1080p.BluRay.x264.mkv",
      "Adventure.Time.With.Finn.And.Jake.S04E11.1080p.BluRay.x264-DEiMOS.mkv",
      "tvr-at-amfuj-s04e11-1080p.mkv",
      "89 - Beyond This Earthly Realm.mkv",
      "Adventure Time (2008) - S04E11 - Beyond This Earthly Realm (1080p BluRay x265 ImE).mkv",
      "Adventure.Time.S04E11.1080p.HMAX.WEB-DL.x264.mkv",
      "Adventure Time - S04-E11-E12 - Beyond This Earthly Realm - Gotcha! - 1080p WEB-DL.mkv",
      "Adventure.Time.S04E11.MULTI.1080p.Bluray.x265-NoFace696.mkv",
      "Hora.de.Aventura.S04E11.2010.1080p-Dual-Lat.mkv",
      "Pora Na Przygodę - S04E11 [odcinek 89] - Spacer w zaświatach.avi",
    ]);
  });
  test("falls back to st.title/st.description when behaviorHints.filename is absent", () => {
    const kept = keep([
      { st: { title: "Rick.and.Morty.S02E03.1080p.mkv\n👤 12 💾 500 MB", behaviorHints: {} } },
      { st: { title: "Rick.and.Morty.S02E10.1080p.mkv\n👤 8 💾 600 MB", behaviorHints: {} } },
    ], "tt1:2:10");
    assert.deepEqual(kept, ["Rick.and.Morty.S02E10.1080p.mkv\n👤 8 💾 600 MB"]);
  });
  test("movies drop wrong year, TV episode tags, and samples/trailers while keeping untitled or matching-year files", () => {
    const dune = { metaItem: { content: { type: "Ready", content: { name: "Dune", type: "movie", releaseInfo: "2021" } } } };
    assert.deepEqual(keep([
      "Dune.1984.1080p.BluRay.mkv",
      "Dune.2021.2160p.WEB-DL.mkv",
      "Dune.2022.1080p.BluRay.mkv",
      "Dune.1080p.BluRay.mkv",
      "Dune.S01E01.1080p.mkv",
      "Dune.1x01.1080p.mkv",
      "Dune.Season.1.Episode.1.1080p.mkv",
      "Dune.2021.Trailer.1080p.mkv",
      undefined,
    ], "tt1160419", dune, "movie"), [
      "Dune.2021.2160p.WEB-DL.mkv",
      "Dune.2022.1080p.BluRay.mkv",
      "Dune.1080p.BluRay.mkv",
      undefined,
    ]);
    const br = { metaItem: { content: { type: "Ready", content: { name: "Blade Runner 2049", type: "movie", releaseInfo: "2017" } } } };
    assert.deepEqual(keep([
      "Blade.Runner.2049.2017.2160p.mkv",
      "Blade.Runner.2049.1080p.mkv",
      "Blade.Runner.1982.1080p.mkv",
    ], "tt1856101", br, "movie"), [
      "Blade.Runner.2049.2017.2160p.mkv",
      "Blade.Runner.2049.1080p.mkv",
    ]);
  });
  test("valid ranged releases, numeric metadata and filenames inside pack folders stay", () => {
    const special = { id: "tt1:0:1", season: "0", episode: "1", title: "Special" };
    const specialState = { metaItem: { content: { type: "Ready", content: { videos: [...videos, special] } } } };
    assert.deepEqual(keep(["Show.S00E01.mkv", "Show.S01E01.mkv"], special.id, specialState), ["Show.S00E01.mkv"]);
    assert.deepEqual(keep([
      "Show.S02E09-E10.Mortynight.Run.mkv",
      "Sample/Show.S02E10.mkv",
      "Show.S02E09/Show.S02E10.mkv",
      "Rick.and.Morty.S02E10.1440p.Dolby.Vision.mkv",
    ]), [
      "Show.S02E09-E10.Mortynight.Run.mkv",
      "Sample/Show.S02E10.mkv",
      "Show.S02E09/Show.S02E10.mkv",
      "Rick.and.Morty.S02E10.1440p.Dolby.Vision.mkv",
    ]);
  });
  test("desktop stream links reject only links with no safe listing", () => {
    const stream = (title, key) => ({ title, deepLinks: { player: `https://app.strem.io/#/player/${key}` } });
    const desktopState = {
      ...state,
      selected: { metaPath: { type: "series" }, streamPath: { id: "tt1:2:10" } },
      streams: [{ content: { type: "Ready", content: [
        stream("🎬 Show.S02E09.mkv", "wrong"),
        stream("Show.S02E09.mkv", "shared"),
        stream("Show.S02E10.mkv", "shared"),
      ] } }],
    };
    assert.deepEqual([...veraWrongStreamLinks(desktopState)], ["/player/wrong"]);
  });
  test("unknown episodes: nothing changes", () => {
    assert.deepEqual(keep(["Show.S02E03.mkv", "Show.S02E10.mkv"], "tt9"), ["Show.S02E03.mkv", "Show.S02E10.mkv"]);
  });
});

describe("rules.js veraStreamRules: Hide streams with, Prefer streams with", () => {
  const rules = (hide = "", prefer = "") => load("rules.js", ["veraStreamRules"], { settings: { veraStreamHide: hide, veraStreamPrefer: prefer } }).veraStreamRules;
  const stream = (name, description, filename, addon = "Torrentio", instant = true, res = 1080) => ({ st: { name, description, behaviorHints: filename ? { filename } : {} }, addon, d: { instant, res, source: "BluRay" } });
  const cam = stream("Torrentio 1080p", "Film.2024.HD-CAM.x264", "Film.2024.HD-CAM.x264.mkv");
  const dts = stream("Torrentio 1080p", "Film.2024.BluRay.DTS-HD", "Film.2024.BluRay.DTS-HD.mkv");
  const hevc = stream("AIOStreams 4K", "Film 2160p HEVC Remux", "Film.2160p.Remux.HEVC.mkv", "AIOStreams");
  const remuxSlow = stream("Torrentio 4K", "Film 2160p Remux", "Film.2160p.Remux.mkv", "Torrentio", false);

  test("no words: nothing hidden, nothing preferred", () => {
    const r = rules();
    assert.equal(r.keep([cam, dts, hevc]).length, 3);
    assert.equal(r.preferred(hevc), false);
    const pool = [cam, dts];
    assert.equal(r.prefer(pool), pool);
  });
  test("a short word counts on its own, a longer one anywhere, in any case, in the name, description, file or addon", () => {
    const r = rules("cam, ts");
    assert.equal(r.hidden(cam), true, "cam in HD-CAM");
    assert.equal(r.hidden(dts), false, "TS isn't in DTS");
    const bd = stream("AIOStreams", "BDRemux 1080p", "Film.2024.BDRemux.1080p.mkv");
    assert.equal(rules("remux").hidden(bd), true, "remux in BDRemux");
    assert.equal(rules("3D").hidden(stream("x", "Film.2024.1080p.3DS.mkv", "")), false, "3D isn't in 3DS");
    assert.equal(rules("aiostreams").hidden(hevc), true, "the addon's name");
    assert.equal(rules("HEVC").hidden(hevc), true);
    assert.equal(rules("Remux.HEVC").hidden(hevc), true, "dots in a word are plain dots");
    assert.equal(rules("Remux.HEVC").hidden(dts), false);
  });
  test("keep leaves the hidden ones out; in place it changes that list", () => {
    const r = rules("CAM;HEVC");
    assert.deepEqual(r.keep([cam, dts, hevc]), [dts]);
    const list = [cam, dts, hevc];
    assert.equal(r.keep(list, true), list);
    assert.deepEqual(list, [dts]);
  });
  test("prefer: the preferred ones when one is ready whenever any is", () => {
    const r = rules("", "remux");
    assert.deepEqual(r.prefer([dts, hevc]), [hevc]);
    assert.deepEqual(r.prefer([dts, remuxSlow]), [dts, remuxSlow], "a preferred one that has to download doesn't beat a ready one");
    const slow = stream("Torrentio 1080p", "Film.2024.BluRay", "Film.mkv", "Torrentio", false);
    assert.deepEqual(r.prefer([slow, remuxSlow]), [remuxSlow], "none ready: the preferred one");
  });
  test("prefer: only preferred ones the pick could play (limit, torrents, not still being found)", () => {
    const r = rules("", "remux");
    const big = stream("AIOStreams 4K", "Film 2160p Remux", "Film.2160p.Remux.mkv", "AIOStreams", true, 2160);
    assert.deepEqual(r.prefer([dts, big], { limit: 1080 }), [dts, big], "over the quality limit");
    const torrent = { ...hevc, torrent: true };
    assert.deepEqual(r.prefer([dts, torrent], { torrents: false }), [dts, torrent], "a torrent with no streaming server");
    const finding = { ...hevc, d: { ...hevc.d, pending: true } };
    assert.deepEqual(r.prefer([dts, finding]), [dts, finding], "still being found");
  });
  test("prefer: only among what Vera's picker keeps (this device can decode it, within the bitrate cap)", () => {
    const win = { matchMedia: () => ({ matches: true }), __dxbiTv: { deviceInfo: () => ({ veraDecoders: { av1: false } }) } };
    const r = load("rules.js", ["veraStreamRules"], { settings: { veraMaxRate: "25", veraStreamHide: "", veraStreamPrefer: "remux" }, window: win }).veraStreamRules;
    const av1 = { ...hevc, d: { ...hevc.d, codec: "AV1" } };
    assert.deepEqual(r.prefer([dts, av1]), [dts, av1], "a preferred one this device can't decode doesn't win");
    const huge = { ...hevc, d: { ...hevc.d, rate: 80 } };
    const fitDts = { ...dts, d: { ...dts.d, rate: 10 } };
    assert.deepEqual(r.prefer([fitDts, huge]), [fitDts, huge], "nor one over the cap");
    assert.deepEqual(r.prefer([fitDts, { ...hevc, d: { ...hevc.d, rate: 20 } }]), [{ ...hevc, d: { ...hevc.d, rate: 20 } }], "a suitable preferred one does");
  });
  test("prefer: Vera's picker sees every stream before the quality limit, as the pick does", () => {
    const win = { matchMedia: () => ({ matches: true }), __dxbiTv: { deviceInfo: () => ({ veraDecoders: { av1: false } }) } };
    const r = load("rules.js", ["veraStreamRules"], { settings: { veraMaxRate: "25", veraStreamHide: "", veraStreamPrefer: "1080p" }, window: win }).veraStreamRules;
    const uhd = stream("AIOStreams 4K", "Film 2160p AVC", "Film.2160p.AVC.mkv", "AIOStreams", true, 2160);
    uhd.d.rate = 20;
    const av1 = stream("AIOStreams 1080p", "Film 1080p AV1", "Film.1080p.AV1.mkv", "AIOStreams", true, 1080);
    av1.d.codec = "AV1";
    av1.d.rate = 10;
    assert.deepEqual(r.prefer([av1, uhd], { limit: 1080 }), [av1, uhd], "a preferred 1080p this device can't decode doesn't win over a 4K it can");
    const heavy = stream("AIOStreams 1080p", "Film 1080p AVC", "Film.1080p.AVC.mkv", "AIOStreams", true, 1080);
    heavy.d.rate = 80;
    assert.deepEqual(r.prefer([heavy, uhd], { limit: 1080 }), [heavy], "under-limit 1080p stays eligible ahead of over-limit 4K (PickerSpec.lean)");
  });
  test("words are split on commas, semicolons and new lines, and blanks are dropped", () => {
    assert.deepEqual([...rules().words(" CAM ,, TS;3D\nHEVC ")], ["CAM", "TS", "3D", "HEVC"]);
  });
});

describe("REV 91: smart picker runtime estimation, saturation, codec efficiency and cascade", () => {
  const loadPrefs = ({ maxRate = "25", hdr = "yes", phone = false, decoders = null } = {}) => {
    const settings = { veraMaxRate: maxRate, veraHdrScreen: hdr, veraOriginalAudio: true };
    const info = { phone, ...(decoders ? { veraDecoders: decoders } : {}) };
    const window = { matchMedia: () => ({ matches: true }), __dxbiTv: { deviceInfo: () => info } };
    return load("prefs.js", ["veraRuntimeSec", "veraRateInfo", "veraExtra", "veraDesiredLangs", "veraPick"], { settings, window });
  };

  test("veraRuntimeSec parses hours+minutes accurately (never '1h 30m' -> 130 min)", () => {
    const { veraRuntimeSec } = loadPrefs();
    assert.deepEqual({ ...veraRuntimeSec({ runtime: "1h 30m" }) }, { runtimeSec: 5400, runtimeKnown: true });
    assert.deepEqual({ ...veraRuntimeSec({ runtime: "2h" }) }, { runtimeSec: 7200, runtimeKnown: true });
    assert.deepEqual({ ...veraRuntimeSec({ runtime: "140 min" }) }, { runtimeSec: 8400, runtimeKnown: true });
    assert.deepEqual({ ...veraRuntimeSec(null, { runtime: "58m" }, "series") }, { runtimeSec: 3480, runtimeKnown: true });
    assert.deepEqual({ ...veraRuntimeSec(null, null, "movie") }, { runtimeSec: 6600, runtimeKnown: false, film: true });
    assert.deepEqual({ ...veraRuntimeSec(null, null, "series") }, { runtimeSec: 2880, runtimeKnown: false });
  });

  test("veraRateInfo estimates missing Mbps, guards season packs, and overrides bogus addon math", () => {
    const { veraRateInfo } = loadPrefs();
    // Standalone Torrentio omitting Mbps: 10 GB over 2 hours = ~11.1 Mbps
    const est = veraRateInfo("1080p WEB-DL 10 GB", 10e9, { runtimeSec: 7200, runtimeKnown: true, res: 1080, filename: "Film.2024.1080p.WEB-DL-NTb.mkv" });
    assert.equal(est.rateEst, true);
    assert.equal(est.rate, 11.1);
    // Season pack without episode number: never estimate from full-season size
    const pack = veraRateInfo("1080p WEB-DL 80 GB", 80e9, { runtimeSec: 3600, runtimeKnown: true, res: 1080, filename: "Show.S01.Complete.1080p.WEB-DL.mkv" });
    assert.equal(pack.rate, 0);
    // Bogus addon Mbps (e.g. MediaFusion 3.35 Mbps on 6.33 GB 60-min episode -> ~14.1 Mbps)
    const bogus = veraRateInfo("6.33 GB · 3.35 Mbps", 6.33e9, { runtimeSec: 3600, runtimeKnown: true, res: 1080, filename: "Show.S01E01.1080p.AMZN.WEB-DL-NTb.mkv" });
    assert.equal(bogus.rateEst, true);
    assert.equal(bogus.rate, 14.1);
    // Double-length finale (ratio ~1.8x): stated Mbps is trusted
    const finale = veraRateInfo("10 GB · 12 Mbps", 10e9, { runtimeSec: 3600, runtimeKnown: true, res: 1080, filename: "Show.S01E10.1080p.WEB-DL-NTb.mkv" });
    assert.equal(finale.rateEst, false);
    assert.equal(finale.rate, 12);
  });

  test("phone vs desktop saturation: smaller clean 4K HEVC beats bloated 24 Mbps, while starved rips still lose", () => {
    const phone = loadPrefs({ phone: true }).veraPick;
    const item = (name, d, filename = "") => ({ name, d: { instant: true, res: 2160, hdr: true, dv: false, source: "WEB", webRip: false, codec: "HEVC", langs: ["English"], seeds: 10, ...d }, hint: { filename } });
    // On phone: 15 Mbps 4K HEVC (15 * 1.35 = 20.25 -> saturated at 20) beats 24 Mbps 4K HEVC (also saturated at 20)
    const sweet = item("15m", { rate: 15, size: 11e9 });
    const heavy = item("24m", { rate: 24, size: 18e9 });
    const starved = item("5m", { rate: 5, size: 3.5e9 });
    assert.equal(phone.order([heavy, sweet, starved])[0], sweet);
    assert.equal(phone.order([heavy, starved])[0], heavy, "proper encode still beats starved 4K rip");
    // Phone discounts lossless TrueHD audio bloat; desktop does not
    const dd = item("dd", { rate: 15.5, size: 11e9, losslessAudio: false });
    const thd = item("thd", { rate: 19, size: 14e9, losslessAudio: true });
    assert.equal(phone.order([thd, dd])[0], dd, "phone prefers clean DD+ over bloated TrueHD");
    // Unwanted foreign dub bloat loses even with higher total bitrate
    const clean = item("clean", { rate: 21.8, size: 10e9, langs: ["English"] });
    const dubBloat = item("ru", { rate: 22.9, size: 10.6e9, langs: ["English", "Russian"] });
    assert.equal(phone.order([dubBloat, clean])[0], clean);
    // Anime: Japanese+English dual audio has 0 unwanted languages when Japanese+English are desired
    const dualAnime = item("dual", { res: 1080, rate: 8, size: 1.4e9, langs: ["Japanese", "English"] });
    const enOnly = item("en", { res: 1080, rate: 8, size: 1.35e9, langs: ["English"] });
    assert.equal(phone.order([enOnly, dualAnime], { desiredLangs: ["Japanese"] })[0], dualAnime);
  });

  test("veraLink.ahead cascades at most one step on definite dead/clip verdict, never on timeout", async () => {
    const asked = [];
    const responses = {
      "https://a.test/clip": { status: 200, headers: { "content-length": "50000", "content-type": "video/mp4" } },
      "https://b.test/good": { status: 200, headers: { "content-length": String(5e9), "content-type": "video/mp4" } },
      "https://c.test/slow": "hang",
    };
    const fetch = (url, { signal } = {}) => {
      asked.push(url);
      const a = responses[url];
      if (a === "hang") return new Promise((_, no) => signal.addEventListener("abort", () => no(new DOMException("aborted", "AbortError"))));
      return Promise.resolve({ status: a.status, body: null, headers: { get: (k) => (a.headers || {})[k.toLowerCase()] ?? null } });
    };
    const { veraLink } = load("play.js", ["veraLink"], { fetch, AbortController, setTimeout, clearTimeout, TextDecoder, log: () => {} });
    const clip = { st: { url: "https://a.test/clip" }, d: { size: 5e9 } };
    const good = { st: { url: "https://b.test/good" }, d: { size: 5e9 } };
    veraLink.ahead(clip, 10, good);
    await new Promise((r) => setTimeout(r, 60));
    assert.deepEqual(asked, ["https://a.test/clip", "https://b.test/good"], "cascaded once from clip to fallback");
    assert.equal(await veraLink.checkKnown(good), "", "fallback result cached");
  });

  test("REV 92 / REV 144: adaptive connection budget (a soft limit after resolution), reads fresh on VPN/Wi-Fi switch, respects toggle on phone & TV, and stays off on desktop", () => {
    let budget = { cap: 9.5, bucket: "vpn", mbps: 15.8 };
    const settings = { veraMaxRate: "25", veraAdaptiveRate: true, veraHdrScreen: "yes" };
    const window = {
      matchMedia: () => ({ matches: true }),
      __dxbiTv: {
        deviceInfo: () => ({ phone: true, veraDecoders: { dv: true, hevc4k10: true, av1: true } }),
        veraNetBudget: () => budget,
      },
    };
    const { veraPick } = load("prefs.js", ["veraPick"], { settings, window });
    assert.equal(veraPick.manualCap(), 25);
    assert.equal(veraPick.adaptiveCap(), 9.5);
    assert.equal(veraPick.cap(), 25, "the hard limit is Biggest stream to pick alone (REV 144)");
    assert.equal(veraPick.net(), 9.5);

    const item = (name, res, rate, size) => ({ name, d: { instant: true, res, hdr: false, dv: false, source: "WEB", webRip: false, codec: "HEVC", langs: ["English"], seeds: 10, rate, size }, hint: {} });
    const uhd = item("4K-18", 2160, 18, 12e9);
    const fhd = item("1080p-8", 1080, 8, 5e9);
    const fhdBig = item("1080p-14", 1080, 14, 9e9);
    assert.equal(veraPick.order([uhd, fhd])[0], uhd, "REV 144: a 9.5 Mbit/s VPN no longer swaps 18 Mbit/s 4K for 1080p");
    assert.equal(veraPick.order([fhdBig, fhd])[0], fhd, "among 1080p: the 8 Mbit/s file within the VPN's 9.5 first");
    assert.equal(veraPick.whyAhead(fhd, fhdBig), "net");

    // Switching off VPN to fast Wi-Fi (40 Mbit/s budget) takes effect immediately with no stale cache
    budget = { cap: 40, bucket: "wifi", mbps: 57 };
    assert.equal(veraPick.cap(), 25, "never exceeds manual veraMaxRate");
    assert.equal(veraPick.net(), 40);
    assert.equal(veraPick.order([fhdBig, fhd])[0], fhd, "both fit: the smaller first, as before");
    assert.notEqual(veraPick.whyAhead(fhd, fhdBig), "net");

    // Toggle off ignores adaptive cap even when VPN is slow
    budget = { cap: 7.2, bucket: "vpn", mbps: 12 };
    settings.veraAdaptiveRate = false;
    assert.equal(veraPick.adaptiveCap(), 0);
    assert.equal(veraPick.net(), 0);
    assert.equal(veraPick.cap(), 25);

    // TV (phone: false, has __dxbiTv.veraNetBudget) uses adaptive cap when toggle is on
    settings.veraAdaptiveRate = true;
    const tvWindow = {
      matchMedia: () => ({ matches: true }),
      __dxbiTv: { deviceInfo: () => ({ phone: false }), veraNetBudget: () => ({ cap: 7.2, bucket: "vpn", mbps: 12 }) },
    };
    const tvPicker = load("prefs.js", ["veraPick"], { settings, window: tvWindow }).veraPick;
    assert.equal(tvPicker.adaptiveCap(), 7.2);
    assert.equal(tvPicker.net(), 7.2);
    assert.equal(tvPicker.cap(), 25);

    // Desktop/Web (no __dxbiTv) returns 0 and keeps manual cap
    const desktopWindow = { matchMedia: () => ({ matches: true }) };
    const desktop = load("prefs.js", ["veraPick"], { settings, window: desktopWindow }).veraPick;
    assert.equal(desktop.adaptiveCap(), 0);
    assert.equal(desktop.cap(), 25);
  });

  test("REV 101/156: veraLink uses native veraProbeStream, caches resolvedUrl, debounces 250ms/0ms, and hedge-probes candidate #2 at 600ms keeping priority", async () => {
    let fetchCalled = 0;
    const probeCalls = [];
    const windowMock = {
      __dxbiTv: {
        veraProbeStream: async (url) => {
          probeCalls.push(url);
          if (url === "https://resolver.example/redir") {
            return { reason: "", resolvedUrl: "https://cdn.example/file.mkv", status: 206 };
          }
          if (url === "https://slow-good.example/1.mkv") {
            await new Promise((r) => setTimeout(r, 1350));
            return { reason: "", resolvedUrl: null, status: 206 };
          }
          if (url === "https://hedge-fast.example/2.mkv") {
            return { reason: "", resolvedUrl: "https://cdn2.example/2.mkv", status: 206 };
          }
          if (url === "https://slow-dead.example/1.mkv") {
            await new Promise((r) => setTimeout(r, 1320));
            return { reason: "dead (HTTP 404)", resolvedUrl: null, status: 404 };
          }
          return { reason: "", resolvedUrl: null, status: 206 };
        },
      },
    };
    const { veraLink } = load("play.js", ["veraLink"], {
      window: windowMock,
      log() {},
      setTimeout,
      clearTimeout,
      fetch: async () => { fetchCalled++; throw new Error("fetch should not be called when native probe is present"); },
    });

    const itemRedir = { st: { url: "https://resolver.example/redir" } };
    assert.equal(await veraLink.check(itemRedir), "");
    assert.equal(fetchCalled, 0);
    assert.equal(veraLink.resolved("https://resolver.example/redir"), "https://cdn.example/file.mkv");

    // 0 ms immediate prime via ahead(..., 0)
    const immediateItem = { st: { url: "https://immediate.example/v.mkv" } };
    veraLink.ahead(immediateItem, 0);
    assert.equal(probeCalls.includes("https://immediate.example/v.mkv"), true);
    await new Promise((r) => setTimeout(r, 10));

    // Hedge probe at 600ms still keeps c1 first if c1 turns out healthy
    const slowGood = { st: { url: "https://slow-good.example/1.mkv" } };
    const fastHedge = { st: { url: "https://hedge-fast.example/2.mkv" } };
    const pick1 = await veraLink.first([slowGood, fastHedge], new Set(), () => true, 3000);
    assert.equal(pick1, slowGood);
    assert.equal(probeCalls.includes("https://hedge-fast.example/2.mkv"), true);

    // If c1 resolves dead after hedge started c2, c2 is already cached & chosen immediately
    const slowDead = { st: { url: "https://slow-dead.example/1.mkv" } };
    const fastSecond = { st: { url: "https://hedge-fast.example/2.mkv" } };
    veraLink.known.clear();
    const bad = new Set();
    const beforeCount = probeCalls.filter((u) => u === "https://hedge-fast.example/2.mkv").length;
    const pick2 = await veraLink.first([slowDead, fastSecond], bad, () => true, 3000);
    assert.equal(pick2, fastSecond);
    assert.equal(bad.has(slowDead), true);
    const afterCount = probeCalls.filter((u) => u === "https://hedge-fast.example/2.mkv").length;
    assert.equal(afterCount, beforeCount + 1);
  });

  test("REV 101 Phase 2: 416 verdict, raw native probe fields routed via verdict(), transient 429/5xx not cached, and known bounded to 200", async () => {
    let fetchCalled = 0;
    const probeCounts = new Map();
    const probeAnswers = new Map([
      ["https://probe.example/404", { status: 404, resolvedUrl: null, total: 0, type: "text/html", start: "" }],
      ["https://transient.example/404", { status: 404, resolvedUrl: null, total: 0, type: "text/html", start: "" }],
      ["https://probe.example/short206", { status: 206, total: 100, type: "video/mp4", start: "" }],
      ["https://probe.example/hls", { status: 200, resolvedUrl: "https://cdn.example/master.m3u8", total: 512, type: "application/vnd.apple.mpegurl", start: "#EXTM3U\n" }],
      ["https://probe.example/page", { status: 200, total: 512, type: "text/html; charset=utf-8", start: "<html>err</html>" }],
      ["https://probe.example/xhtml", { status: 200, total: 512, type: "application/xhtml+xml", start: "<html>xhtml</html>" }],
    ]);
    const windowMock = {
      __dxbiTv: {
        veraProbeStream: async (url) => {
          const n = (probeCounts.get(url) || 0) + 1;
          probeCounts.set(url, n);
          if (url === "https://transient.example/429") {
            return n === 1
              ? { status: 429, resolvedUrl: null, total: 0, type: "", start: "" }
              : { status: 206, resolvedUrl: null, total: 5e9, type: "video/mp4", start: "" };
          }
          if (url === "https://transient.example/503") {
            return n === 1
              ? { status: 503, resolvedUrl: null, total: 0, type: "", start: "" }
              : { status: 200, resolvedUrl: null, total: 5e9, type: "video/x-matroska", start: "" };
          }
          return probeAnswers.get(url) || { status: 206, resolvedUrl: null, total: 5e9, type: "video/mp4", start: "" };
        },
      },
    };
    const { veraLink } = load("play.js", ["veraLink"], {
      window: windowMock,
      log() {},
      setTimeout,
      clearTimeout,
      fetch: async () => { fetchCalled++; throw new Error("fetch should not be called when native probe is present"); },
    });

    // 1. 416 Range Not Satisfiable maps to short-clip verdict
    assert.equal(veraLink.verdict({ status: 416, total: 0, type: "video/mp4", start: "" }), "a short clip, not the file");

    // 2. Native probe raw HTTP fields (even without reason) route through veraLink.verdict()
    assert.equal(await veraLink.check({ st: { url: "https://probe.example/404" }, d: {} }), "dead (HTTP 404)");
    assert.equal(await veraLink.check({ st: { url: "https://probe.example/short206" }, d: {} }), "a short clip, not the file");
    assert.equal(await veraLink.check({ st: { url: "https://probe.example/short206" }, d: { size: 150 } }), "");
    assert.equal(await veraLink.check({ st: { url: "https://probe.example/hls" }, d: { size: 5e9 } }), "");
    assert.equal(veraLink.resolved("https://probe.example/hls"), "https://cdn.example/master.m3u8");
    assert.equal(veraLink.mime("https://probe.example/hls"), "application/x-mpegURL");
    assert.equal(await veraLink.check({ st: { url: "https://probe.example/page" }, d: {} }), "a page, not a video");
    assert.equal(await veraLink.check({ st: { url: "https://probe.example/xhtml" }, d: { size: 5e9 } }), "a page, not a video");
    assert.equal(veraLink.verdict({ status: 200, total: 5000, type: "application/xhtml+xml", start: "" }), "a page, not a video");
    assert.equal(veraLink.verdict({ status: 200, total: 5 * 1024 ** 3, type: "application/octet-stream", start: "  <!DOCTYPE html><html><body>wait</body></html>" }), "a page, not a video");
    assert.equal(veraLink.verdict({ status: 200, total: 5 * 1024 ** 3, type: "", start: "\uFEFF<html><body>blocked</body></html>" }), "a page, not a video");
    assert.equal(veraLink.verdict({ status: 200, total: 3000, type: "application/xml", start: '<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011">' }), "");
    assert.equal(fetchCalled, 0);

    // 3. Transient 429 and 5xx answers are not kept cached in veraLink.known across subsequent checks
    const item429 = { st: { url: "https://transient.example/429" }, d: {} };
    assert.equal(await veraLink.checkKnown(item429), "dead (HTTP 429)");
    assert.equal(veraLink.known.has("https://transient.example/429"), false);
    assert.equal(await veraLink.checkKnown(item429), "");
    assert.equal(probeCounts.get("https://transient.example/429"), 2);
    assert.equal(veraLink.known.has("https://transient.example/429"), true);

    const item503 = { st: { url: "https://transient.example/503" }, d: {} };
    assert.equal(await veraLink.checkKnown(item503), "dead (HTTP 503)");
    assert.equal(veraLink.known.has("https://transient.example/503"), false);
    assert.equal(await veraLink.checkKnown(item503), "");
    assert.equal(probeCounts.get("https://transient.example/503"), 2);
    assert.equal(veraLink.known.has("https://transient.example/503"), true);

    const item404 = { st: { url: "https://transient.example/404" }, d: {} };
    assert.equal(await veraLink.checkKnown(item404), "dead (HTTP 404)");
    assert.equal(veraLink.known.has("https://transient.example/404"), true);
    assert.equal(await veraLink.checkKnown(item404), "dead (HTTP 404)");
    assert.equal(probeCounts.get("https://transient.example/404"), 1);

    // 4. veraLink.known evicts oldest entries so known.size <= 200
    veraLink.known.clear();
    for (let i = 0; i < 205; i++) {
      await veraLink.prime({ st: { url: `https://cap.example/file-${i}.mkv` }, d: {} });
    }
    assert.ok(veraLink.known.size <= 200, `expected known.size <= 200, got ${veraLink.known.size}`);
    assert.equal(veraLink.known.size, 200);
    for (let i = 0; i < 5; i++) {
      assert.equal(veraLink.known.has(`https://cap.example/file-${i}.mkv`), false, `oldest entry ${i} evicted`);
    }
    assert.equal(veraLink.known.has("https://cap.example/file-5.mkv"), true);
    assert.equal(veraLink.known.has("https://cap.example/file-204.mkv"), true);
  });
});

describe("play.js veraLink: the app's probe failing without an HTTP answer", () => {
  function setup(answers) {
    let fetched = [];
    const asked = new Map();
    const window = {
      __dxbiTv: {
        veraProbeStream: async (url) => {
          asked.set(url, (asked.get(url) || 0) + 1);
          return answers[url];
        },
      },
    };
    const { veraLink } = load("play.js", ["veraLink"], {
      window, log() {}, setTimeout, clearTimeout, AbortController, TextDecoder,
      fetch: async (url, opts) => {
        fetched.push(url);
        if (opts && opts.mode === "no-cors") throw new TypeError("Failed to fetch");
        return { status: 206, headers: { get: (h) => (h === "content-range" ? "bytes 0-0/5000000000" : h === "content-type" ? "video/x-matroska" : null) }, body: null };
      },
    });
    return { veraLink, fetched, asked };
  }
  const item = (url) => ({ st: { url }, d: {} });

  test("a host not reached is dead, isn't remembered, and moves the check on to the next stream", async () => {
    const { veraLink, fetched, asked } = setup({
      "https://gone.example/a": { reason: "dead (no answer)", resolvedUrl: null, status: 0 },
      "https://ok.example/b": { reason: "", resolvedUrl: null, status: 206, total: 5e9, type: "video/mp4" },
    });
    assert.equal(await veraLink.check(item("https://gone.example/a")), "dead (no answer)");
    assert.equal(fetched.length, 0, "the app's answer is enough");
    const bad = new Set();
    const gone = item("https://gone.example/a"), ok = item("https://ok.example/b");
    assert.equal(await veraLink.first([gone, ok], bad), ok);
    assert.ok(bad.has(gone));
    assert.equal(veraLink.known.has("https://gone.example/a"), false, "asked again next time (the network may have changed)");
    veraLink.ahead(gone, 0, ok);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(asked.get("https://ok.example/b"), 1, "the spare was already known");
  });

  test("an app timeout counts as fine; a probe still waiting its turn counts as fine but isn't remembered", async () => {
    const { veraLink, fetched } = setup({
      "https://slow.example/a": { reason: "timeout", resolvedUrl: null, status: 0 },
      "https://queued.example/a": { reason: "", resolvedUrl: null, status: 0, queued: true },
    });
    assert.equal(await veraLink.checkKnown(item("https://slow.example/a")), "");
    assert.equal(veraLink.known.has("https://slow.example/a"), true);
    assert.equal(await veraLink.checkKnown(item("https://queued.example/a")), "");
    assert.equal(veraLink.known.has("https://queued.example/a"), false);
    assert.equal(fetched.length, 0);
  });

  test("a failure the app can't name: the page checks the link itself", async () => {
    const { veraLink, fetched } = setup({ "https://odd.example/a": { reason: "", resolvedUrl: null, status: 0 } });
    assert.equal(await veraLink.check(item("https://odd.example/a")), "");
    assert.deepEqual(fetched, ["https://odd.example/a"]);
  });
});

describe("Track 1: episode titles in any language, confirmed titles, double episodes, trusted groups", () => {
  const atVideos = [
    { id: "tt1305826:4:6", season: 4, episode: 6, title: "Daddy's Little Monster" },
    { id: "tt1305826:4:11", season: 4, episode: 11, title: "Beyond This Earthly Realm" },
    { id: "tt1305826:4:12", season: 4, episode: 12, title: "Gotcha!" },
  ];
  const veraAliases = {
    shows: ["Hora De Aventuras", "Pora na przygodę", "アドベンチャー・タイム", "Время приключений"],
    episodes: {
      "tt1305826:4:6": ["El monstruito de papá", "Tatusiowy potworek", "パパのちいさなモンスター", "Папин маленький монстр"],
      "tt1305826:4:11": ["Más allá de este reino terrenal", "Spacer w zaświatach", "この世の果てへ", "За пределами земного мира"],
    },
  };
  const atState = (aliases = veraAliases) => ({ metaItem: { content: { type: "Ready", content: { name: "Adventure Time", type: "series", videos: atVideos, ...(aliases ? { veraAliases: aliases } : {}) } } } });
  const item = (filename, d = {}) => ({ st: { behaviorHints: { filename } }, hint: { filename }, d: { res: 1080, instant: true, source: "BluRay", ...d } });
  const run = (files, opts = {}) => {
    const { veraOnlyThisEpisode } = load("play.js", ["veraOnlyThisEpisode"], opts.globals || {});
    const items = files.map((f) => (typeof f === "string" ? item(f) : f));
    veraOnlyThisEpisode(items, opts.state || atState(), { videoId: opts.videoId || "tt1305826:4:11", type: "series" });
    return items;
  };
  const names = (items) => items.map((x) => x.st.behaviorHints.filename);

  test("titles in other scripts aren't stripped to nothing, and localized names count", () => {
    const kept = run([
      "Hora De Aventuras_S04E11_El monstruito de papá.mp4",
      "Pora Na Przygodę - S04E11 [odcinek 89] - Spacer w zaświatach.avi",
      "アドベンチャー・タイム S04E11 パパのちいさなモンスター.mkv",
      "アドベンチャー・タイム S04E11 この世の果てへ.mkv",
      "Время приключений S04E11 Папин маленький монстр.mkv",
      "Время приключений S04E11 За пределами земного мира.mkv",
      "Hora De Aventuras_S04E11_Más allá de este reino terrenal.mp4",
    ]);
    assert.deepEqual(names(kept), [
      "Pora Na Przygodę - S04E11 [odcinek 89] - Spacer w zaświatach.avi",
      "アドベンチャー・タイム S04E11 この世の果てへ.mkv",
      "Время приключений S04E11 За пределами земного мира.mkv",
      "Hora De Aventuras_S04E11_Más allá de este reino terrenal.mp4",
    ]);
    assert.ok(kept.every((x) => x.d.epTitled === true), "each confirms this episode's localized title");
  });
  test("without aliases, the localized files stay as before (nothing to compare against)", () => {
    const kept = run(["Hora De Aventuras_S04E11_El monstruito de papá.mp4", "Pora Na Przygodę - S04E11 [odcinek 89] - Spacer w zaświatach.avi"], { state: atState(null) });
    assert.equal(kept.length, 2);
    assert.ok(kept.every((x) => x.d.epTitled === false && x.d.multiEp === false));
  });
  test("a localized show name with an unknown episode title is kept, with its fragment for a later check", () => {
    const [x] = run(["Hora De Aventuras_S04E11_Un titulo desconocido.1080p.WEB-DL.mp4"]);
    assert.equal(x.d.veraTitleFrag, "Un titulo desconocido");
    assert.equal(x.d.epTitled, false);
  });
  test("veraAi's cached verdict drops a fragment it judged bad, and only those", () => {
    const asked = [];
    const veraAi = { cachedStreamVerdict: (q) => { asked.push(q); return /desconocido/.test(q.frag) ? "bad" : ""; } };
    const kept = run([
      "Hora De Aventuras_S04E11_Un titulo desconocido.1080p.mp4",
      "Hora De Aventuras_S04E11_Otro titulo cualquiera.1080p.mp4",
      "Adventure.Time.S04E11.1080p.HMAX.WEB-DL.x264.mkv",
    ], { globals: { veraAi } });
    assert.deepEqual(names(kept), ["Hora De Aventuras_S04E11_Otro titulo cualquiera.1080p.mp4", "Adventure.Time.S04E11.1080p.HMAX.WEB-DL.x264.mkv"]);
    assert.equal(asked.length, 2, "asked only for streams with a fragment");
    assert.equal(asked[0].videoId, "tt1305826:4:11");
    assert.equal(asked[0].title, "Beyond This Earthly Realm");
  });
  test("the titles' signature is worked out once per pass and handed to every cached verdict (review L4)", () => {
    const asked = [];
    let sigs = 0;
    const veraAi = {
      streamCheckAliasSig: (aliases, others) => { sigs++; return `sig:${aliases.length}:${others.length}`; },
      cachedStreamVerdict: (q) => { asked.push(q); return ""; },
    };
    const files = [
      "Hora De Aventuras_S04E11_Un titulo desconocido.1080p.mp4",
      "Hora De Aventuras_S04E11_Otro titulo cualquiera.1080p.mp4",
      "Hora De Aventuras_S04E11_Tercer titulo distinto.720p.mp4",
      "Adventure.Time.S04E11.1080p.HMAX.WEB-DL.x264.mkv",
    ];
    run(files, { globals: { veraAi } });
    assert.equal(asked.length, 3, "three streams with a fragment");
    assert.equal(sigs, 1, "one signature for the whole pass");
    assert.ok(asked.every((q) => q.aliasSig === asked[0].aliasSig && /^sig:/.test(q.aliasSig)), "each verdict gets it");
    // A second pass (the list rebuilt) works it out once more, never once per stream.
    run(files, { globals: { veraAi } });
    assert.equal(sigs, 2);
    // Without streamCheckAliasSig, cachedStreamVerdict still gets the titles to work it out itself.
    const older = [];
    run(files.slice(0, 2), { globals: { veraAi: { cachedStreamVerdict: (q) => { older.push(q); return ""; } } } });
    assert.ok(older.every((q) => q.aliasSig === undefined && Array.isArray(q.aliases) && Array.isArray(q.otherTitles)));
  });
  test("veraAi's cached bad verdicts never empty the entire stream list", () => {
    const veraAi = { cachedStreamVerdict: () => "bad" };
    const kept = run([
      "Hora De Aventuras_S04E11_Un titulo desconocido.1080p.mp4",
      "Hora De Aventuras_S04E11_Otro titulo cualquiera.1080p.mp4",
    ], { globals: { veraAi } });
    assert.deepEqual(names(kept), [
      "Hora De Aventuras_S04E11_Un titulo desconocido.1080p.mp4",
      "Hora De Aventuras_S04E11_Otro titulo cualquiera.1080p.mp4",
    ]);
  });
  test("a single resumed stream the AI check judged bad is dropped; a Streams list still never empties (L6)", () => {
    const veraAi = { cachedStreamVerdict: () => "bad" };
    const file = "Hora De Aventuras_S04E11_Un titulo desconocido.1080p.mp4";
    // (a list of one, as the Streams list builds it: kept, as before)
    assert.deepEqual(names(run([file], { globals: { veraAi } })), [file], "a Streams list never empties for verdicts alone");
    // (the same stream checked on its own, as a resume checks it: allowAiEmpty empties it)
    const { veraOnlyThisEpisode, veraStreamMatchesVideo } = load("play.js", ["veraOnlyThisEpisode", "veraStreamMatchesVideo"], { veraAi });
    const one = [item(file)];
    veraOnlyThisEpisode(one, atState(), { videoId: "tt1305826:4:11", type: "series" }, { allowAiEmpty: true });
    assert.equal(one.length, 0, "allowAiEmpty: a bad verdict may empty it");
    const meta = atState().metaItem.content.content;
    assert.equal(veraStreamMatchesVideo({ behaviorHints: { filename: file } }, "tt1305826:4:11", meta), false, "a resume doesn't pick up a stream judged another episode's");
    // (no verdict, or a good one: the resume goes ahead)
    const { veraStreamMatchesVideo: noVerdict } = load("play.js", ["veraStreamMatchesVideo"], { veraAi: { cachedStreamVerdict: () => "" } });
    assert.equal(noVerdict({ behaviorHints: { filename: file } }, "tt1305826:4:11", meta), true);
    // (one bad among others in a single pass with allowAiEmpty: only it goes)
    const pair = [item(file), item("Adventure.Time.S04E11.1080p.HMAX.WEB-DL.x264.mkv")];
    veraOnlyThisEpisode(pair, atState(), { videoId: "tt1305826:4:11", type: "series" }, { allowAiEmpty: true });
    assert.deepEqual(names(pair), ["Adventure.Time.S04E11.1080p.HMAX.WEB-DL.x264.mkv"]);
  });
  test("separate tags for two episodes are a multi-episode file; the same episode twice isn't (L4)", () => {
    const { veraIsMultiEp } = load("play.js", ["veraIsMultiEp"]);
    assert.equal(veraIsMultiEp("Show.S01E01.S01E02.1080p.mkv"), true, "two tags, two episodes");
    assert.equal(veraIsMultiEp("Show.S01E01.S01E02.1080p.mkv", 1, 1), true, "for either episode it holds");
    assert.equal(veraIsMultiEp("Show.S01E01.S01E02.1080p.mkv", 1, 2), true);
    assert.equal(veraIsMultiEp("/media/Show/Show S02E03 S02E04 1080p WEB-DL.mkv", 2, 3), true, "spaces and a folder");
    assert.equal(veraIsMultiEp("Show.S01E01.S01E01.1080p.mkv", 1, 1), false, "the same tag twice is one episode");
    assert.equal(veraIsMultiEp("Show.S01E01.1080p.mkv", 1, 1), false, "one tag");
    assert.equal(veraIsMultiEp("Show - S01E02 - 7 Days Later [1080p].mkv", 1, 2), false, "a title starting with a number");
    assert.equal(veraIsMultiEp("Show.S01E01-E02.1080p.mkv", 1, 1), true, "a range, as before");
    // (and in the episode filter: kept but marked, so the pick puts a single-episode file first)
    const [x] = run(["Adventure.Time.S04E11.S04E12.1080p.WEB-DL.mkv"]);
    assert.equal(x.d.multiEp, true, "kept and marked multiEp, as a range is");
  });
  test("epTitled, multiEp and veraTitleFrag are set in the same pass", () => {
    const kept = run([
      "Adventure.Time.With.Finn.And.Jake.S04E11.Beyond.This.Earthly.Realm.1080p.BluRay.x264.mkv",
      "Adventure.Time.S04E11.1080p.HMAX.WEB-DL.x264.mkv",
      "Adventure Time - S04-E11-E12 - Beyond This Earthly Realm - Gotcha! - 1080p WEB-DL.mkv",
      "Adventure.Time.S04E11-E12.1080p.WEB-DL.mkv",
      "Adventure.Time.S04E11E12.1080p.WEB-DL.mkv",
      "Adventure.Time.S04E11-S04E12.1080p.WEB-DL.mkv",
      "Adventure.Time.S04E11.2010.1080p.WEB-DL.mkv",
    ]);
    const by = Object.fromEntries(kept.map((x) => [x.st.behaviorHints.filename, x.d]));
    assert.equal(kept.length, 7);
    assert.equal(by["Adventure.Time.With.Finn.And.Jake.S04E11.Beyond.This.Earthly.Realm.1080p.BluRay.x264.mkv"].epTitled, true);
    assert.equal(by["Adventure.Time.S04E11.1080p.HMAX.WEB-DL.x264.mkv"].epTitled, false);
    assert.equal(by["Adventure Time - S04-E11-E12 - Beyond This Earthly Realm - Gotcha! - 1080p WEB-DL.mkv"].multiEp, true);
    for (const f of ["Adventure.Time.S04E11-E12.1080p.WEB-DL.mkv", "Adventure.Time.S04E11E12.1080p.WEB-DL.mkv", "Adventure.Time.S04E11-S04E12.1080p.WEB-DL.mkv"]) {
      assert.equal(by[f].multiEp, true, f);
    }
    assert.equal(by["Adventure.Time.S04E11.1080p.HMAX.WEB-DL.x264.mkv"].multiEp, false);
    assert.ok(kept.every((x) => x.d.veraTitleFrag === ""), "untitled and title + year + SxxEyy files have no fragment");
  });
  test("numbered-only episodes: every stream ties at epTitled false", () => {
    const videos = [{ id: "kitsu:1:5", season: 1, episode: 5, title: "Episode 5" }, { id: "kitsu:1:6", season: 1, episode: 6, title: "Episode 6" }];
    const state = { metaItem: { content: { type: "Ready", content: { name: "Some Anime", type: "series", videos } } } };
    const kept = run(["[SubsPlease] Some Anime - S01E05 (1080p).mkv", "Some.Anime.S01E05.Episode.5.1080p.mkv"], { state, videoId: "kitsu:1:5" });
    assert.equal(kept.length, 2);
    assert.ok(kept.every((x) => x.d.epTitled === false));
  });

  const picker = (maxRate = "0") => {
    const settings = { veraMaxRate: maxRate, veraHdrScreen: "no", veraAdaptiveRate: false };
    const window = { matchMedia: () => ({ matches: false }) };
    return { settings, ...load("prefs.js", ["veraPick"], { settings, window }) };
  };
  const tagged = (files, extra = {}) => {
    const items = run(files.map((f) => (typeof f === "string" ? item(f) : f)));
    return items.map((x) => ({ ...x, d: { ...x.d, ...(extra[x.st.behaviorHints.filename] || {}) } }));
  };
  test("compare: confirmed 1080p BluRay > untitled 1080p WEB-DL > confirmed 720p > double episode (PickerSpec.lean)", () => {
    const { veraPick } = picker();
    const confirmed = "Adventure.Time.S04E11.Beyond.This.Earthly.Realm.1080p.BluRay.x264.mkv";
    const untitled = "Adventure.Time.S04E11.1080p.HMAX.WEB-DL.x264.mkv";
    const double = "Adventure.Time.S04E11-E12.1080p.BluRay.x264.mkv";
    const small = "Adventure.Time.S04E11.Beyond.This.Earthly.Realm.720p.BluRay.x264.mkv";
    const items = tagged([double, small, untitled, confirmed], { [untitled]: { source: "WEB" }, [small]: { res: 720 } });
    const order = [...veraPick.order(items, {})].map((x) => x.st.behaviorHints.filename);
    assert.deepEqual(order, [confirmed, untitled, small, double], "a double-episode file is last, even at a higher resolution");
  });
  test("trustedGroup reads the group after the dash, a leading [tag] and a trailing (... ImE) tag, never a format", () => {
    const { veraPick } = picker();
    const g = (f) => veraPick.trustedGroup({ hint: { filename: f } });
    assert.equal(g("Adventure.Time.S04E11.1080p.BluRay.x264-DEiMOS.mkv"), true);
    assert.equal(g("[SubsPlease] Frieren - 05 (1080p) [ABCD1234].mkv"), true);
    assert.equal(g("[Erai-raws] Frieren - 05 [1080p].mkv"), true);
    assert.equal(g("Adventure Time (2008) - S04E11 - Beyond This Earthly Realm (1080p BluRay x265 ImE).mkv"), true);
    assert.equal(g("Show (2019) - S01E01 (1080p BluRay x265 10bit EDGE2020).mkv"), true);
    assert.equal(g("Show.S01E01.1080p.WEB-DL.DDP5.1.H.264-NTb.mkv"), true);
    assert.equal(g("Show.S01E01.1080p.WEB-DL.H.264-Ralf.mkv"), false);
    assert.equal(g("Show.S01E01.1080p.WEB-DL.x265-HEVC.mkv"), false);
    assert.equal(g("Show.S01E01.1080p.HULU.WEB-DL.mkv"), false);
    assert.equal(g("Show.S01E01.1080p.WEB-DL.AAC-D3G.mkv"), false);
    assert.equal(g(""), false);
  });
  test("compare: a trusted group breaks a tie, but never beats a confirmed title or a higher resolution", () => {
    const { veraPick } = picker();
    const deimos = "Adventure.Time.S04E11.1080p.BluRay.x264-DEiMOS.mkv";
    const anon = "Adventure.Time.S04E11.1080p.BluRay.x264.mkv";
    const web = "Adventure.Time.S04E11.1080p.WEB-DL.x264.mkv";
    const confirmed = "Adventure.Time.S04E11.Beyond.This.Earthly.Realm.1080p.BluRay.x264.mkv";
    const uhd = "Adventure.Time.S04E11.2160p.WEB-DL.x264.mkv";
    const sized = { size: 2e9 };
    const items = tagged([anon, web, deimos], { [anon]: { size: 1e9 }, [web]: { size: 1e9, source: "WEB" }, [deimos]: sized });
    assert.equal(veraPick.order(items, {})[0].st.behaviorHints.filename, deimos, "over a smaller anonymous file of the same quality");
    const more = tagged([deimos, confirmed, uhd], { [uhd]: { res: 2160, source: "WEB" } });
    assert.deepEqual([...veraPick.order(more, {})].map((x) => x.st.behaviorHints.filename), [uhd, confirmed, deimos]);
  });
  test("compare: options.limit puts streams within it first, and does nothing when unlimited", () => {
    const { veraPick } = picker();
    const a = { d: { res: 2160, instant: true, source: "BluRay" } };
    const b = { d: { res: 1080, instant: true, source: "BluRay" } };
    assert.deepEqual([...veraPick.order([b, a], { limit: Infinity })], [a, b]);
    assert.deepEqual([...veraPick.order([b, a], {})], [a, b]);
    assert.deepEqual([...veraPick.order([a, b], { limit: 1080 })], [b, a]);
    assert.deepEqual([...veraPick.order([a, b], { limit: 0 })], [a, b], "0: no limit");
    assert.ok(veraPick.compare(b, a, { limit: 1080 }) < 0);
  });
  test("eligible: playable, then the limit, then ready, then the cap (an over-limit fit never wipes out the limit)", () => {
    const { veraPick } = picker("25");
    const heavy = { d: { res: 1080, instant: true, rate: 80 } };
    const uhd = { d: { res: 2160, instant: true, rate: 20 } };
    const light = { d: { res: 720, instant: true, rate: 10 } };
    const slow = { d: { res: 1080, instant: false, rate: 10 } };
    const cam = { d: { res: 1080, instant: true, rate: 10, source: "CAM" } };
    assert.deepEqual(veraPick.eligible([heavy, uhd], { limit: 1080 }), [heavy], "the 4K's fit doesn't drop the 1080p");
    assert.deepEqual(veraPick.eligible([heavy, uhd, light], { limit: 1080 }), [light]);
    assert.deepEqual(veraPick.eligible([uhd], { limit: 1080 }), [uhd], "nothing within: the lowest");
    assert.deepEqual(veraPick.eligible([slow, heavy]), [heavy], "ready ones when any");
    assert.deepEqual(veraPick.eligible([cam, slow], { torrents: true }), [slow]);
    assert.deepEqual(veraPick.eligible([{ ...slow, torrent: true }], { torrents: false }), []);
    assert.deepEqual(veraPick.eligible([heavy, light], { cap: 0 }), [heavy, light], "cap 0: no cap");
  });

  const rulesWith = (prefer, maxRate = "25") => {
    const settings = { veraMaxRate: maxRate, veraHdrScreen: "no", veraAdaptiveRate: false, veraStreamHide: "", veraStreamPrefer: prefer };
    const window = { matchMedia: () => ({ matches: false }) };
    return load("rules.js", ["veraStreamRules"], { settings, window }).veraStreamRules;
  };
  const s = (filename, d) => ({ st: { name: "AIOStreams", behaviorHints: { filename } }, hint: { filename }, addon: "AIOStreams", d: { res: 1080, instant: true, source: "BluRay", ...d } });
  test("prefer: a preferred stream with no stated bitrate doesn't beat one known to fit under the cap (L1)", () => {
    const r = rulesWith("remux");
    const known = s("Film.1080p.WEB-DL.mkv", { rate: 18 });
    const remux = s("Film.1080p.Remux.mkv", { rate: 0 });
    const list = [known, remux];
    assert.equal(r.prefer(list), list, "an unlabelled (maybe 60 Mbit/s) Remux isn't forced over an 18 Mbit/s fit under a 25 cap");
    const over = s("Film.1080p.WEB-DL.Big.mkv", { rate: 40 });
    assert.deepEqual(r.prefer([over, remux]), [remux], "nothing known to fit: the preferred one that can't tell wins");
    assert.deepEqual(rulesWith("remux", "0").prefer(list), [remux], "no cap: preferred as usual");
  });
  test("prefer: a preferred stream known to be over the cap is never forced", () => {
    const r = rulesWith("remux");
    const known = s("Film.1080p.BluRay.mkv", { rate: 12 });
    const remux = s("Film.1080p.Remux.mkv", { rate: 40 });
    const list = [known, remux];
    assert.equal(r.prefer(list), list);
  });
  test("prefer: a known fit wins over an unknown one; an unknown one stays within the limit and ready ones", () => {
    const r = rulesWith("remux");
    const fit = s("Film.1080p.Remux.Fit.mkv", { rate: 20 });
    const unknown = s("Film.1080p.Remux.Unknown.mkv", { rate: 0 });
    assert.deepEqual(r.prefer([unknown, fit]), [fit]);
    const known = s("Film.1080p.BluRay.mkv", { rate: 12 });
    const big = s("Film.2160p.Remux.mkv", { rate: 0, res: 2160 });
    const list = [known, big];
    assert.equal(r.prefer(list, { limit: 1080 }), list, "over the quality limit");
    const slowRemux = s("Film.1080p.Remux.Slow.mkv", { rate: 0, instant: false });
    const list2 = [known, slowRemux];
    assert.equal(r.prefer(list2), list2, "one that has to download doesn't beat a ready one");
  });
  test("prefer: under-limit preferred streams aren't wiped out by an over-limit stream's fit", () => {
    const r = rulesWith("1080p");
    const heavy = s("Film.1080p.AVC.mkv", { rate: 80 });
    const uhd = s("Film.2160p.AVC.mkv", { rate: 20, res: 2160 });
    assert.deepEqual(r.prefer([heavy, uhd], { limit: 1080 }), [heavy]);
  });

  test("veraStreamMatchesVideo: one resumed stream, from the id alone or with the meta", () => {
    const { veraStreamMatchesVideo } = load("play.js", ["veraStreamMatchesVideo", "veraOnlyThisEpisode"]);
    const st = (filename) => ({ url: "https://x/y", behaviorHints: { filename } });
    const id = "tt1305826:4:11";
    assert.equal(veraStreamMatchesVideo(st("Adventure.Time.S04E11.1080p.mkv"), id), true);
    assert.equal(veraStreamMatchesVideo(st("Adventure.Time.S04E12.1080p.mkv"), id), false, "another episode's SxxEyy");
    assert.equal(veraStreamMatchesVideo(st("Adventure.Time.S04E11.Sample.mkv"), id), false, "junk");
    assert.equal(veraStreamMatchesVideo(st("Adventure.Time.S04E11.Daddys.Little.Monster.1080p.mkv"), id), true, "without the meta no titles to go by");
    const meta = { name: "Adventure Time", type: "series", videos: atVideos, veraAliases };
    assert.equal(veraStreamMatchesVideo(st("Adventure.Time.S04E11.Daddys.Little.Monster.1080p.mkv"), id, meta), false);
    assert.equal(veraStreamMatchesVideo(st("Hora De Aventuras_S04E11_El monstruito de papá.mp4"), id, meta), false);
    assert.equal(veraStreamMatchesVideo(st("Adventure.Time.S04E11.Beyond.This.Earthly.Realm.mkv"), id, meta), true);
    assert.equal(veraStreamMatchesVideo(st("Dune.2021.Trailer.mkv"), "tt1160419"), false, "a film's trailer");
    assert.equal(veraStreamMatchesVideo(st("Dune.S01E01.mkv"), "tt1160419"), false, "an episode for a film");
    assert.equal(veraStreamMatchesVideo(st("Dune.2021.1080p.mkv"), "tt1160419"), true);
    assert.equal(veraStreamMatchesVideo({ url: "https://x/y" }, id), true, "no name: nothing against it");
    assert.equal(veraStreamMatchesVideo(null, id), false);
  });

  test("veraStreamMatchesVideo: with no name to go by, junk words in the title's own name don't reject the stream", () => {
    const { veraStreamMatchesVideo, veraIsMultiEp } = load("play.js", ["veraStreamMatchesVideo", "veraOnlyThisEpisode", "veraIsMultiEp"]);
    const st = (filename) => ({ url: "https://x/y", behaviorHints: { filename } });
    // (Continue Watching from Home: the title's page isn't loaded, so there's no meta, only the id)
    for (const meta of [null, undefined, { type: "series" }]) {
      assert.equal(veraStreamMatchesVideo(st("Trailer.Park.Boys.S04E11.1080p.WEB.mkv"), "tt0290988:4:11", meta), true, "Trailer Park Boys");
      assert.equal(veraStreamMatchesVideo(st("Trailer.Park.Boys.S04E12.1080p.WEB.mkv"), "tt0290988:4:11", meta), false, "another episode");
      assert.equal(veraStreamMatchesVideo(st("Trailer.Park.Boys.S04E11.Sample.mkv"), "tt0290988:4:11", meta), false, "junk after the episode tag still counts");
    }
    // (a range covering the episode is kept here; resuming rejects it by veraIsMultiEp, as veraLinkHidden does)
    assert.equal(veraIsMultiEp("Trailer.Park.Boys.S04E11-E12.1080p.WEB.mkv", 4, 11), true);
    for (const meta of [null, { type: "movie" }]) {
      assert.equal(veraStreamMatchesVideo(st("The.Making.of.a.Murderer.2015.1080p.mkv"), "tt5189670", meta), true, "The Making of a Murderer");
      assert.equal(veraStreamMatchesVideo(st("The.Making.of.a.Murderer.2015.Trailer.mkv"), "tt5189670", meta), false, "a trailer after the year");
      assert.equal(veraStreamMatchesVideo(st("The.Making.of.a.Murderer.S01E01.1080p.mkv"), "tt5189670", meta), false, "an episode for a film");
    }
    // With the name, junk words the name itself holds were already allowed; others still aren't.
    const named = { name: "Trailer Park Boys", type: "series", videos: [{ id: "tt0290988:4:11", season: 4, episode: 11 }] };
    assert.equal(veraStreamMatchesVideo(st("Trailer.Park.Boys.S04E11.1080p.WEB.mkv"), "tt0290988:4:11", named), true);
    assert.equal(veraStreamMatchesVideo(st("Trailer.Park.Boys.S04E11.Bloopers.mkv"), "tt0290988:4:11", named), false);
    assert.equal(veraStreamMatchesVideo(st("Sample.Show.S04E11.1080p.mkv"), "tt0290988:4:11", named), false, "a named title keeps the whole-name junk check");
  });
});

describe("Track 1 review fixes: ids, episode ranges, aligned aliases, shared AI context", () => {
  const atVideos = [
    { id: "tt1305826:4:6", season: 4, episode: 6, title: "Daddy's Little Monster" },
    { id: "tt1305826:4:11", season: 4, episode: 11, title: "Beyond This Earthly Realm" },
    { id: "tt1305826:4:12", season: 4, episode: 12, title: "Gotcha!" },
  ];
  const aliases = {
    shows: ["Hora De Aventuras", "Pora na przygodę"],
    episodes: {
      "tt1305826:4:6": ["El monstruito de papá", "Tatusiowy potworek"],
      "tt1305826:4:11": ["Más allá de este reino terrenal", "Spacer w zaświatach"],
    },
  };
  const stateOf = (veraAliases) => ({ metaItem: { content: { type: "Ready", content: { name: "Adventure Time", type: "series", videos: atVideos, ...(veraAliases ? { veraAliases } : {}) } } } });
  const item = (filename) => ({ st: { behaviorHints: { filename } }, hint: { filename }, d: { res: 1080, instant: true, source: "BluRay" } });
  const run = (files, { state = stateOf(aliases), videoId = "tt1305826:4:11", globals = {} } = {}) => {
    const { veraOnlyThisEpisode } = load("play.js", ["veraOnlyThisEpisode"], globals);
    const items = files.map(item);
    veraOnlyThisEpisode(items, state, { videoId, type: "series" });
    return items;
  };
  const names = (items) => items.map((x) => x.st.behaviorHints.filename);

  test("veraStreamMatchesVideo: kitsu and MAL ids are never read as a season and episode", () => {
    const { veraStreamMatchesVideo } = load("play.js", ["veraStreamMatchesVideo", "veraOnlyThisEpisode"]);
    const st = (filename) => ({ url: "https://x/y", behaviorHints: { filename } });
    assert.equal(veraStreamMatchesVideo(st("[SubsPlease] Some Anime - S01E05 (1080p).mkv"), "kitsu:7442:5"), true, "not season 7442");
    assert.equal(veraStreamMatchesVideo(st("Some.Anime.S01E05.1080p.mkv"), "kitsu:7442:5"), true);
    assert.equal(veraStreamMatchesVideo(st("One.Piece.S01E01.1080p.mkv"), "mal:21:1071"), true, "not season 21");
    const meta = { name: "Some Anime", type: "series", videos: [{ id: "kitsu:7442:4", season: 1, episode: 4 }] };
    assert.equal(veraStreamMatchesVideo(st("Some.Anime.S01E05.1080p.mkv"), "kitsu:7442:5", meta), true, "an episode the meta doesn't list: nothing to go by");
    const listed = { name: "Some Anime", type: "series", videos: [{ id: "kitsu:7442:5", season: 1, episode: 5 }] };
    assert.equal(veraStreamMatchesVideo(st("Some.Anime.S01E06.1080p.mkv"), "kitsu:7442:5", listed), false, "with the meta's own numbers it still checks");
    assert.equal(veraStreamMatchesVideo(st("Show.S04E12.1080p.mkv"), "tmdb:1234:4:11"), false, "TMDB ids still carry the episode");
    assert.equal(veraStreamMatchesVideo(st("Show.S04E11.1080p.mkv"), "tmdb:1234:4:11"), true);
    assert.equal(veraStreamMatchesVideo(st("Show.S04E12.1080p.mkv"), "tt1305826:4:11"), false);
  });

  test("a resolution after a dash is not the end of an episode range", () => {
    const at6 = run(["Adventure.Time.S04E06-720p.WEB.mkv", "Adventure.Time.4x06-720p.mkv"], { videoId: "tt1305826:4:6" });
    assert.equal(at6.length, 2);
    assert.ok(at6.every((x) => x.d.multiEp === false), "E06 alone");
    assert.deepEqual(names(run(["Adventure.Time.S04E06-720p.WEB.mkv", "Adventure.Time.4x06-720p.mkv", "Adventure.Time.Season.4.Episode.6-720p.mkv"])), [],
      "S04E06-720p doesn't cover E11");
    const at11 = run(["Adventure.Time.S04E11-720p.WEB.mkv", "Adventure.Time.S04E11 - 1080p.mkv", "Adventure.Time.S04E11-1080.mkv"]);
    assert.equal(at11.length, 3);
    assert.ok(at11.every((x) => x.d.multiEp === false), "S04E11-720p isn't a double episode");
    const real = run(["Adventure.Time.S04E11-E12.720p.mkv", "Adventure.Time.S04E11-12 [720p].mkv", "Adventure.Time.4x11-12.mkv"]);
    assert.equal(real.length, 3);
    assert.ok(real.every((x) => x.d.multiEp === true));
  });

  test("a Sonarr-style title starting with a number isn't the end of an episode range", () => {
    const { veraIsMultiEp } = load("play.js", ["veraIsMultiEp"]);
    for (const f of [
      "Lost - S02E03 - 24 Hours WEBDL-1080p.mkv",
      "Show - S01E02 - 7 Days Later [1080p].mkv",
      "Show.S01E02.-.7.Days.Later.1080p.mkv",
      "Show_S01E02_-_7_Days_Later.mkv",
      "Show Season 1 Episode 2 - 7 Days Later.mkv",
    ]) {
      assert.equal(veraIsMultiEp(f), false, f);
      assert.equal(veraIsMultiEp(f, f.startsWith("Lost") ? 2 : 1, f.startsWith("Lost") ? 3 : 2), false, f);
    }
    for (const f of [
      "Show.S01E01-02.mkv", "Show.S01E01-E02.mkv", "Show.S01E01E02.mkv", "Show.S02E09-E10.Mortynight.Run.mkv",
      "Show.S01E01 - 02 [1080p].mkv", "Show - S01E01 - 02.mkv", "Show - S01E01 - 02 WEBDL-1080p.mkv",
      "Show - S01E01-02 - Pilot + Two WEBDL-1080p.mkv", "Show - S01E01-E02 - 24 Hours.mkv", "Show.S01E01-02.Pilot.mkv",
      "Show Season 1 Episode 1 - 2 [720p].mkv",
    ]) {
      assert.equal(veraIsMultiEp(f), true, f);
    }
    const lost = run(["Lost - S02E03 - 24 Hours WEBDL-1080p.mkv"], {
      state: { metaItem: { content: { type: "Ready", content: { name: "Lost", type: "series", videos: [{ id: "tt0411008:2:3", season: 2, episode: 3, title: "Orientation" }] } } } },
      videoId: "tt0411008:2:3",
    });
    assert.equal(lost.length, 1, "kept for S02E03");
    assert.equal(lost[0].d.multiEp, false, "one episode, not 3 to 24");
    assert.deepEqual(names(run(["Lost - S02E03 - 24 Hours WEBDL-1080p.mkv"], {
      state: { metaItem: { content: { type: "Ready", content: { name: "Lost", type: "series", videos: [{ id: "tt0411008:2:10", season: 2, episode: 10, title: "The 23rd Psalm" }] } } } },
      videoId: "tt0411008:2:10",
    })), [], "doesn't cover E10");
  });

  test("ranges run forward by at most 25 episodes", () => {
    const kept = run(["Adventure.Time.S04E11-E40.mkv", "Adventure.Time.S04E11-E10.mkv", "Adventure.Time.S04E11-E37.mkv"]);
    assert.equal(kept.length, 3);
    assert.ok(kept.every((x) => x.d.multiEp === false), "read as E11 alone");
    assert.deepEqual(names(run(["Adventure.Time.S04E01-E26.mkv"])), ["Adventure.Time.S04E01-E26.mkv"], "26 episodes (25 forward) still a range");
    assert.deepEqual(names(run(["Adventure.Time.S04E01-E40.mkv"])), [], "too wide: E01 alone, so not E11");
  });

  test("veraIsMultiEp: the same rules from a file name alone", () => {
    const { veraIsMultiEp } = load("play.js", ["veraIsMultiEp"]);
    for (const f of ["Show.S04E11-E12.mkv", "Show.S04E11E12.1080p.mkv", "Show.S04E11-S04E12.mkv", "Show.4x11-12.mkv", "Show.S04E26-S05E01.mkv", "/data/Show/Show.S04E11-12.mkv"]) {
      assert.equal(veraIsMultiEp(f), true, f);
    }
    for (const f of ["Show.S04E11-720p.mkv", "Show.S04E06 - 1080p.mkv", "Show.4x06-720p.mkv", "Show.S04E11.mkv", "Show.S04E11-E40.mkv", "Show.S04E11-E10.mkv", "Show 2019.mkv", "", null, undefined]) {
      assert.equal(veraIsMultiEp(f), false, String(f));
    }
    assert.equal(veraIsMultiEp("Show.S04E11-E12.mkv", 4, 11), true);
    assert.equal(veraIsMultiEp("Show.S04E11-E12.mkv", 4, 12), true);
    assert.equal(veraIsMultiEp("Show.S04E11-E12.mkv", 4, 13), false, "a tag not covering that episode doesn't count");
    assert.equal(veraIsMultiEp("Show.S04E11.mkv", 4, 11), false);
    assert.equal(veraIsMultiEp("Show.S01E01E02E03.1080p.mkv", 1, 1), true, "3 consecutive episode tags: E01 is multiEp");
    assert.equal(veraIsMultiEp("Show.S01E01E02E03.1080p.mkv", 1, 2), true, "3 consecutive episode tags: E02 is multiEp");
    assert.equal(veraIsMultiEp("Show.S01E01E02E03.1080p.mkv", 1, 3), true, "3 consecutive episode tags: E03 is multiEp");
    const triple = run(["Show.S01E01E02E03.1080p.mkv"], {
      state: { metaItem: { content: { type: "Ready", content: { name: "Show", type: "series", videos: [{ id: "tt9:1:2", season: 1, episode: 2, title: "Second" }] } } } },
      videoId: "tt9:1:2",
    });
    assert.equal(triple.length, 1, "triple episode file covers E02");
    assert.equal(triple[0].d.multiEp, true);
    assert.equal(veraIsMultiEp("Example.Show.S01E01E03.1080p.mkv", 1, 1), true, "nonconsecutive list: E01 is multiEp");
    assert.equal(veraIsMultiEp("Example.Show.S01E01E03.1080p.mkv", 1, 2), false, "nonconsecutive list: E02 is NOT covered");
    assert.equal(veraIsMultiEp("Example.Show.S01E01E03.1080p.mkv", 1, 3), true, "nonconsecutive list: E03 is multiEp");
    const gap = run(["Example.Show.S01E01E03.1080p.mkv"], {
      state: { metaItem: { content: { type: "Ready", content: { name: "Example Show", type: "series", videos: [{ id: "tt9:1:2", season: 1, episode: 2, title: "Middle" }] } } } },
      videoId: "tt9:1:2",
    });
    assert.equal(gap.length, 0, "S01E01E03 must not match S01E02");
  });

  test("aligned false: unaligned TMDB episode aliases neither confirm this episode nor drop a stream", () => {
    const unaligned = { ...aliases, aligned: false };
    const files = [
      "Hora De Aventuras_S04E11_El monstruito de papá.mp4",
      "Pora Na Przygodę - S04E11 - Spacer w zaświatach.avi",
      "Adventure.Time.S04E11.Daddys.Little.Monster.1080p.mkv",
    ];
    const kept = run(files, { state: stateOf(unaligned) });
    assert.deepEqual(names(kept), files.slice(0, 2), "another episode's localized title is no reason to drop; its English title still is");
    assert.equal(kept[1].d.epTitled, false, "unaligned TMDB episode title must not confirm epTitled");
    assert.deepEqual(names(run(files, { state: stateOf({ ...aliases, aligned: true }) })), [files[1]], "aligned: dropped as before");
    assert.deepEqual(names(run(files)), [files[1]], "no aligned field (older entries, tests): as aligned");
  });

  test("the verdict is looked up with veraAi.streamCheckContext's inputs, the warmer's own", async () => {
    const aiSource = moduleScript(AI_MODULES);
    const storage = new Map();
    const settings = { veraOpenRouterKey: "sk-or-test", veraAiModel: "typesafe/jev-1.14", veraAiStreamCheck: true };
    const ctx = {
      URL, Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, AbortSignal, Buffer, Uint8Array, setTimeout, clearTimeout, settings,
      localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) },
      fetch: async (url, init) => {
        const body = JSON.parse(init.body);
        const answers = {};
        for (const [qk, q] of Object.entries(body.questions)) {
          answers[qk] = /desconocido/.test(q.instructions)
            ? { type: "score", score: 0.1, probabilities: { 0: 0.95 }, confidence: 0.9 }
            : { type: "score", score: 2.9, probabilities: { 0: 0.01 }, confidence: 0.9 };
        }
        return { ok: true, status: 200, json: async () => ({ answers }) };
      },
    };
    const veraAi = vm.runInNewContext(`${streamCheckSrc}\n${aiSource}\nveraAi`, ctx);
    const files = ["Hora De Aventuras_S04E11_Un titulo desconocido.1080p.mp4", "Hora De Aventuras_S04E11_Otro titulo cualquiera.1080p.mp4"];
    const first = run(files, { globals: { veraAi } });
    assert.equal(first.length, 2, "nothing judged yet");
    const meta = stateOf(aliases).metaItem.content.content;
    const context = veraAi.streamCheckContext(meta, atVideos[1], aliases);
    const res = await veraAi.warmStreamChecks({ ...context, candidates: first.map((x) => x.d.veraTitleFrag) });
    assert.equal(res.bad, 1);
    assert.deepEqual(names(run(files, { globals: { veraAi } })), [files[1]], "the warmed bad verdict is found by the reader");
  });
});

describe("Track 1 review fixes: one precedence for Best match and Play, cap tiers, language before titles, groups", () => {
  const picker = (maxRate = "25", extra = {}) => {
    const settings = { veraMaxRate: maxRate, veraHdrScreen: "no", veraAdaptiveRate: false, ...extra };
    const window = { matchMedia: () => ({ matches: false }) };
    return load("prefs.js", ["veraPick"], { settings, window }).veraPick;
  };
  test("capTier: within the cap 2, no stated bitrate 1, known over it 0; no cap: all 2", () => {
    const p = picker();
    assert.equal(p.capTier({ rate: 10 }, 25), 2);
    assert.equal(p.capTier({ rate: 28, rateEst: true }, 25), 2, "estimated rates get 15% headroom, as fits() does");
    assert.equal(p.capTier({ rate: 0 }, 25), 1);
    assert.equal(p.capTier({}, 25), 1);
    assert.equal(p.capTier({ rate: 40 }, 25), 0);
    assert.equal(p.capTier({ rate: 40 }, 0), 2);
    assert.equal(p.fits({ rate: 10 }, 25), true);
    assert.equal(p.fits({ rate: 0 }, 25), false);
  });
  test("compare: unknown bitrate ahead of known over the cap, behind known within it", () => {
    const p = picker("25");
    const over = { d: { res: 1080, instant: true, rate: 80 } };
    const unknown = { d: { res: 1080, instant: true, rate: 0 } };
    const fit = { d: { res: 1080, instant: true, rate: 10 } };
    assert.deepEqual([...p.order([over, unknown, fit], {})], [fit, unknown, over]);
    assert.deepEqual(p.eligible([over, unknown]), [unknown]);
    assert.deepEqual(p.eligible([over, unknown, fit]), [fit]);
  });
  test("compare: the quality limit comes before ready-to-play, as in stages()", () => {
    const p = picker("0");
    const uhdReady = { d: { res: 2160, instant: true } };
    const hdSlow = { d: { res: 1080, instant: false, seeds: 50 } };
    assert.deepEqual([...p.order([uhdReady, hdSlow], { limit: 1080 })], [hdSlow, uhdReady]);
    assert.deepEqual(p.eligible([uhdReady, hdSlow], { limit: 1080 }), [hdSlow]);
    const uhdSlow = { d: { res: 2160, instant: false } };
    const fourK8 = { d: { res: 4320, instant: true } };
    assert.deepEqual([...p.order([fourK8, uhdSlow], { limit: 1080 })], [uhdSlow, fourK8], "nothing within: the lowest first, as stages() takes it");
  });
  test("Best match (#1 in the list) is what Play chooses from, whatever the limit and cap", () => {
    let seed = 12345;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const pick = (a) => a[Math.floor(rnd() * a.length)];
    for (const maxRate of ["0", "25"]) {
      const p = picker(maxRate);
      for (let n = 0; n < 400; n++) {
        const list = Array.from({ length: 2 + Math.floor(rnd() * 6) }, (_, i) => ({
          i,
          d: { res: pick([480, 720, 1080, 2160]), instant: rnd() < 0.5, rate: pick([0, 8, 20, 30, 80]), rateEst: rnd() < 0.3, source: pick(["BluRay", "WEB", "Remux"]), seeds: Math.floor(rnd() * 100), lesser: rnd() < 0.1 },
        }));
        const limit = pick([Infinity, 720, 1080]);
        const options = { limit };
        const best = p.order(list, options)[0];
        const chosen = p.order(p.eligible(list, options), options)[0];
        assert.equal(best, chosen, `maxRate ${maxRate}, limit ${limit}: ${JSON.stringify(list.map((x) => x.d))}`);
      }
    }
  });
  const rulesWith = (prefer, maxRate = "25") => {
    const settings = { veraMaxRate: maxRate, veraHdrScreen: "no", veraAdaptiveRate: false, veraStreamHide: "", veraStreamPrefer: prefer };
    const window = { matchMedia: () => ({ matches: false }) };
    return load("rules.js", ["veraStreamRules"], { settings, window }).veraStreamRules;
  };
  const s = (filename, d) => ({ st: { name: "AIOStreams", behaviorHints: { filename } }, hint: { filename }, addon: "AIOStreams", d: { res: 1080, instant: true, source: "BluRay", ...d } });
  test("prefer: unknown-bitrate preferred streams win over known over-cap ones, never over a known fit (L1)", () => {
    const r = rulesWith("remux");
    const unknownPlain = s("Film.1080p.BluRay.mkv", { rate: 0 });
    const overRemux = s("Film.1080p.Remux.mkv", { rate: 40 });
    const list = [unknownPlain, overRemux];
    assert.equal(r.prefer(list), list, "a preferred one over the cap doesn't beat one that can't tell");
    const overPlain = s("Film.1080p.BluRay.mkv", { rate: 60 });
    assert.deepEqual(r.prefer([overPlain, overRemux]), [overRemux], "everything over the cap: the preferred one");
    const unknownRemux = s("Film.1080p.Remux.mkv", { rate: 0 });
    assert.deepEqual(r.prefer([overPlain, unknownRemux]), [unknownRemux], "no fit anywhere: the preferred unknown one is in the pool");
    const fit = s("Film.1080p.BluRay.Fit.mkv", { rate: 12 });
    const both = [fit, unknownRemux];
    assert.equal(r.prefer(both), both, "a stream known to fit under the cap isn't passed over for one that can't tell");
    assert.equal(picker("25").order(both)[0], fit, "the pick follows the cap: the known fit first");
    const fitRemux = s("Film.1080p.Remux.Fit.mkv", { rate: 20 });
    assert.deepEqual(r.prefer([fit, unknownRemux, fitRemux]), [fitRemux], "a preferred one known to fit still wins");
    assert.equal(r.prefer([fit, overRemux]).length, 2, "never a known over-cap one");
  });
  test("language comes before a confirmed title or a single-episode file", () => {
    const p = picker("0");
    const opts = { desiredLangs: ["Polish"] };
    const englishTitled = { d: { res: 1080, instant: true, source: "BluRay", langs: ["English"], epTitled: true } };
    const polish = { d: { res: 1080, instant: true, source: "BluRay", langs: ["Polish"], epTitled: false } };
    assert.deepEqual([...p.order([englishTitled, polish], opts)], [polish, englishTitled]);
    const polishTitled = { d: { ...polish.d, epTitled: true } };
    assert.deepEqual([...p.order([polish, polishTitled], opts)], [polishTitled, polish], "same language: the confirmed title first");
    const polishDouble = { d: { ...polish.d, multiEp: true } };
    assert.deepEqual([...p.order([polishDouble, polish], opts)], [polish, polishDouble], "same language: one episode alone first");
    const webTitled = { d: { ...polishTitled.d, source: "HDTV" } };
    assert.deepEqual([...p.order([webTitled, polish], opts)], [polish, webTitled], "source before the title too");
  });
  test("trustedGroup: hyphenated groups whole, and read once per stream", () => {
    const p = picker();
    const g = (f) => p.trustedGroup({ hint: { filename: f } });
    assert.equal(g("Frieren.S01E05.1080p.WEB.x264-Erai-raws.mkv"), true);
    assert.equal(g("Frieren - 05 (1080p)-Erai-raws [1080p].mkv"), true);
    assert.equal(g("[Erai-raws] Frieren - 05 [1080p][Multiple Subtitle].mkv"), true);
    assert.equal(g("Frieren.S01E05.1080p.WEB.x264-Some-raws.mkv"), false);
    assert.equal(g("Show.S01E01.1080p.WEB-DL.DDP5.1.H.264-NTb.mkv"), true);
    const x = { hint: { filename: "Show.S01E01.1080p.BluRay.x264-DEiMOS.mkv" }, d: {} };
    assert.equal(p.trustedGroup(x), true);
    assert.equal(x.d.trustedGroup, true, "kept on x.d");
    x.hint.filename = "Show.S01E01.1080p.WEB-DL.H.264-Ralf.mkv";
    assert.equal(p.trustedGroup(x), true, "read from x.d, the file isn't parsed again");
    const y = { hint: { filename: "Show.S01E01.1080p.WEB-DL.H.264-Ralf.mkv" }, d: {} };
    assert.equal(p.trustedGroup(y), false);
    assert.equal(y.d.trustedGroup, false);
  });
});

describe("search.js: TMDB episode aliases (warm, align, store, detect)", () => {
  const searchSrc = readFileSync(join(dir, "..", "search", "index.js"), "utf8");
  // (values made in the sandbox, as plain ones of this realm, for deepEqual)
  const plain = (v) => JSON.parse(JSON.stringify(v));
  const loadSearch = ({ storage = new Map() } = {}) => {
    const ctx = {
      URL, Date, Math, JSON, Object, Array, Map, Set, Number, String, Promise, RegExp, AbortSignal, setTimeout, clearTimeout,
      apiKey: () => "test-key",
      settings: {},
      localStorage: { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) },
      fetch: async () => ({ ok: false, status: 500 }),
    };
    const s = vm.runInNewContext(`${aliasesSrc}\n${searchSrc}\nveraSearch`, ctx);
    return { s, storage };
  };
  const day = 86400000;
  const base = Date.parse("2012-04-02T00:00:00Z");
  const metaVideos = Array.from({ length: 3 }, (_, i) => ({ id: `tt1305826:4:${i + 1}`, season: 4, episode: i + 1, title: ["Hot Diggity Doom", "The Other Tarts", "To Cut a Woman's Hair"][i], released: new Date(base + i * 7 * day).toISOString() }));
  const tmdbSeason = (lang, { shift = 0, count = 3, dates = true } = {}) => ({
    episodes: Array.from({ length: count }, (_, i) => ({
      episode_number: i + 1,
      air_date: dates ? new Date(base + i * 7 * day + shift).toISOString().slice(0, 10) : null,
      name: lang === "en-US" ? metaVideos[i] ? metaVideos[i].title : `Extra ${i}` : `${lang} title ${i + 1}`,
    })),
  });
  const mock = (s, routes) => {
    const calls = [];
    s.get = async (path, params = {}) => {
      calls.push(`${path}${params.language ? "?" + params.language : ""}`);
      const r = routes(path, params);
      if (r instanceof Error) throw r;
      return typeof r === "function" ? r() : r;
    };
    return calls;
  };
  const translations = {
    translations: [
      { iso_639_1: "es", data: { name: "Hora de aventuras" } },
      { iso_639_1: "pl", data: { name: "Pora na przygodę" } },
      { iso_639_1: "en", data: { name: "Adventure Time" } },
      { iso_639_1: "de", data: { name: "Adventure Time – Abenteuerzeit mit Finn und Jake" } },
      { iso_639_1: "ko", data: { name: "어드벤처 타임" } },
    ],
  };
  const standard = (opts = {}) => (path, params) => {
    if (path.startsWith("find/")) return { tv_results: [{ id: 15260, name: "Adventure Time", original_name: "Adventure Time", original_language: "en" }] };
    if (path === "tv/15260/translations") return translations;
    if (path === "tv/15260/season/4") return tmdbSeason(params.language, opts);
    return new Error("TMDB request failed (404)");
  };

  test("aligned only when TMDB's season matches the addon's: count and air dates within 3 days", async () => {
    let { s } = loadSearch();
    mock(s, standard());
    let e = await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"], metaVideos);
    assert.equal(e.aligned, true);
    assert.deepEqual(plain(e.episodes["tt1305826:4:2"]), ["pl-PL title 2"]);
    ({ s } = loadSearch());
    mock(s, standard({ shift: 10 * day }));
    e = await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"], metaVideos);
    assert.equal(e.aligned, false, "air dates 10 days apart");
    ({ s } = loadSearch());
    mock(s, standard({ count: 4 }));
    e = await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"], metaVideos);
    assert.equal(e.aligned, false, "another episode count");
    ({ s } = loadSearch());
    mock(s, standard());
    e = await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"]);
    assert.equal(e.aligned, false, "no meta videos: unverified");
    assert.deepEqual(plain(e.episodes["tt1305826:4:2"]), ["pl-PL title 2"], "the titles are still saved");
  });

  test("with no air dates, English titles decide, fetched only then", async () => {
    let { s } = loadSearch();
    let calls = mock(s, standard({ dates: false }));
    const undated = metaVideos.map(({ released, ...v }) => v);
    let e = await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"], undated);
    assert.equal(e.aligned, true);
    assert.ok(calls.includes("tv/15260/season/4?en-US"), "en-US asked for the names");
    ({ s } = loadSearch());
    calls = mock(s, standard());
    await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"], metaVideos);
    assert.ok(!calls.includes("tv/15260/season/4?en-US"), "dates were enough: no en-US");
    ({ s } = loadSearch());
    mock(s, standard({ dates: false }));
    e = await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"], undated.map((v, i) => ({ ...v, title: `Something else entirely ${i}` })));
    assert.equal(e.aligned, false, "other English titles");
  });

  test("only the requested languages' show names (plus English and original) are kept; failed translations aren't cached", async () => {
    const { s, storage } = loadSearch();
    let fail = true;
    const calls = mock(s, (path, params) => (path === "tv/15260/translations" && fail ? new Error("TMDB could not be reached. Try again.") : standard()(path, params)));
    let e = await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"], metaVideos);
    assert.deepEqual(plain(e.shows), ["Adventure Time"]);
    assert.equal(s.showTranslationsCache.size, 0, "a failed answer isn't remembered as none");
    fail = false;
    e = await s.warmEpisodeAliases("tt1305826", 4, ["es-ES"], metaVideos);
    assert.deepEqual([...e.shows].sort(), ["Adventure Time", "Hora de aventuras"]);
    assert.ok(!e.shows.includes("어드벤처 타임") && !e.shows.includes("Adventure Time – Abenteuerzeit mit Finn und Jake"));
    assert.equal(calls.filter((c) => c === "tv/15260/translations").length, 2);
    await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL", "es-ES", "fr-FR"], metaVideos);
    assert.equal(calls.filter((c) => c === "tv/15260/translations").length, 2, "an answer is remembered");
    const saved = JSON.parse(storage.get("vera.epAliases")).items["tt1305826:4"];
    assert.ok(saved.shows.includes("Pora na przygodę"), "pl added once its turn came");
  });

  test("concurrent languages merge instead of overwriting each other", async () => {
    const { s, storage } = loadSearch();
    let release;
    const gate = new Promise((r) => { release = r; });
    mock(s, (path, params) => (path === "tv/15260/season/4" && params.language === "pl-PL"
      ? () => gate.then(() => tmdbSeason("pl-PL"))
      : standard()(path, params)));
    const pl = s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"], metaVideos);
    const es = await s.warmEpisodeAliases("tt1305826", 4, ["es-ES"], metaVideos);
    assert.deepEqual(plain(es.langs), ["es-ES"]);
    release();
    const both = await pl;
    assert.deepEqual([...both.langs].sort(), ["es-ES", "pl-PL"]);
    assert.deepEqual([...both.episodes["tt1305826:4:1"]].sort(), ["es-ES title 1", "pl-PL title 1"]);
    const saved = JSON.parse(storage.get("vera.epAliases")).items["tt1305826:4"];
    assert.deepEqual([...saved.langs].sort(), ["es-ES", "pl-PL"]);
    assert.deepEqual([...s.cachedEpisodeAliases("tt1305826", 4).langs].sort(), ["es-ES", "pl-PL"]);
  });

  test("a 404 or empty season is remembered as asked; a failed request isn't", async () => {
    const { s } = loadSearch();
    let down = true;
    const calls = mock(s, (path, params) => {
      if (path === "tv/15260/season/4" && params.language === "pl-PL") return new Error("TMDB request failed (404)");
      if (path === "tv/15260/season/4" && params.language === "es-ES") return { episodes: [] };
      if (path === "tv/15260/season/4" && params.language === "fr-FR" && down) return new Error("TMDB could not be reached. Try again.");
      return standard()(path, params);
    });
    const e = await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL", "es-ES", "fr-FR"]);
    assert.deepEqual([...e.attempted].sort(), ["es-ES", "pl-PL"]);
    assert.deepEqual(plain(e.langs), []);
    const before = calls.length;
    await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL", "es-ES"]);
    assert.equal(calls.length, before, "not asked again");
    down = false;
    await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL", "es-ES", "fr-FR"]);
    assert.equal(calls.length, before, "the failed one waits out its backoff");
    for (const k of s.aliasFail.keys()) s.aliasFail.set(k, 0); // (the 10 minutes are up)
    const again = await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL", "es-ES", "fr-FR"]);
    assert.ok(again.langs.includes("fr-FR"), "the failed one is asked again");
    assert.ok(!calls.slice(before).some((c) => /pl-PL|es-ES/.test(c)));
  });

  test("a TMDB request that got no answer isn't sent again for 10 minutes, or until the account changes", async () => {
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
      // (find fails: nothing else is asked; every addon answer or TV poll after it sends nothing)
      let { s } = loadSearch();
      let findDown = true;
      let calls = mock(s, (path, params) => (path.startsWith("find/") && findDown ? new Error("TMDB could not be reached. Try again.") : standard()(path, params)));
      for (let i = 0; i < 5; i++) await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"], metaVideos);
      assert.deepEqual(calls, ["find/tt1305826"], "one request in the backoff window");
      findDown = false;
      now += 9 * 60000;
      await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"], metaVideos);
      assert.equal(calls.length, 1, "still backing off after 9 minutes");
      now += 2 * 60000;
      const e = await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"], metaVideos);
      assert.ok(e.langs.includes("pl-PL") && e.aligned === true, "asked again once the 10 minutes are up");
      assert.equal(s.aliasFail.size, 0);

      // (find answers null: the same)
      ({ s } = loadSearch());
      calls = mock(s, (path, params) => (path.startsWith("find/") ? null : standard()(path, params)));
      await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"], metaVideos);
      await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"], metaVideos);
      assert.deepEqual(calls, ["find/tt1305826"]);

      // (a season that got no answer: that language waits, others are still asked; an account switch resets it)
      ({ s } = loadSearch());
      let seasonDown = true;
      calls = mock(s, (path, params) => (path === "tv/15260/season/4" && params.language === "pl-PL" && seasonDown
        ? new Error("TMDB could not be reached. Try again.") : standard()(path, params)));
      await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"], metaVideos);
      const plAsked = () => calls.filter((c) => c === "tv/15260/season/4?pl-PL").length;
      assert.equal(plAsked(), 1);
      await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"], metaVideos);
      await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"], metaVideos);
      assert.equal(plAsked(), 1, "not asked again while backing off");
      const es = await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL", "es-ES"], metaVideos);
      assert.ok(es.langs.includes("es-ES"), "another language is still asked");
      assert.equal(plAsked(), 1);
      seasonDown = false;
      s.clearEpisodeAliases();
      assert.equal(s.aliasFail.size, 0, "an account switch forgets the backoff");
      const pl = await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"], metaVideos);
      assert.equal(plAsked(), 2);
      assert.ok(pl.langs.includes("pl-PL"));

      // (an alignment check that got no answer: not checked again for this provider's list until the backoff ends)
      ({ s } = loadSearch());
      const undated = metaVideos.map(({ released, ...v }) => v);
      let enDown = true;
      calls = mock(s, (path, params) => (path === "tv/15260/season/4" && params.language === "en-US" && enDown
        ? new Error("TMDB could not be reached. Try again.") : standard({ dates: false })(path, params)));
      const first = await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"], undated);
      assert.equal(first.alignChecked, false);
      const enAsked = () => calls.filter((c) => c === "tv/15260/season/4?en-US").length;
      assert.equal(enAsked(), 1);
      await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"], undated);
      assert.equal(enAsked(), 1, "the alignment isn't retried in the window");
      enDown = false;
      now += 10 * 60000 + 1;
      const second = await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"], undated);
      assert.equal(enAsked(), 2);
      assert.equal(second.aligned, true);

      // (bounded)
      ({ s } = loadSearch());
      for (let i = 0; i < 520; i++) s._aliasBackoff(`tt${i}:1|find`);
      assert.equal(s.aliasFail.size, 500);
    } finally {
      Date.now = realNow;
    }
  });

  test("numbered-only localized names aren't titles", async () => {
    const { s } = loadSearch();
    mock(s, (path, params) => (path === "tv/15260/season/4"
      ? { episodes: [{ episode_number: 1, name: "Odcinek 1" }, { episode_number: 2, name: "第2話" }, { episode_number: 3, name: "Pora na ciasto" }] }
      : standard()(path, params)));
    const e = await s.warmEpisodeAliases("tt1305826", 4, ["pl-PL"]);
    assert.deepEqual(plain(Object.keys(e.episodes)), ["tt1305826:4:3"]);
  });

  test("cachedEpisodeAliases: TTL in memory too, and misses remembered without parsing storage again", () => {
    const storage = new Map();
    const { s } = loadSearch({ storage });
    let reads = 0;
    const real = storage.has.bind(storage);
    storage.has = (k) => { if (k === "vera.epAliases") reads++; return real(k); };
    assert.equal(s.cachedEpisodeAliases("tt1305826", 4), null);
    assert.equal(s.cachedEpisodeAliases("tt1305826", 4), null);
    assert.equal(reads, 1, "the miss is remembered");
    s.aliasCache.set("tt1305826:5", { at: Date.now() - 15 * day, shows: [], episodes: {}, langs: ["pl-PL"], attempted: [], aligned: true });
    assert.equal(s.cachedEpisodeAliases("tt1305826", 5), null, "an expired entry in memory isn't used");
    storage.set("vera.epAliases", JSON.stringify({ v: 1, items: { "tt1305826:6": { at: Date.now(), shows: ["X"], episodes: {}, langs: ["pl-PL"] } } }));
    const e = s.cachedEpisodeAliases("tt1305826", 6);
    assert.deepEqual(plain(e.shows), ["X"]);
    assert.equal(e.aligned, false, "an entry with no alignment check counts as not aligned");
  });

  test("storage keeps at most 40 seasons; trim and clear", async () => {
    const { s, storage } = loadSearch();
    assert.equal(s.EP_ALIAS_MAX, 40);
    const items = {};
    for (let i = 0; i < 50; i++) items[`tt${1000 + i}:1`] = { at: Date.now() - (50 - i) * 1000, shows: [], episodes: {}, langs: [] };
    const st = { v: 1, items };
    s._writeAliasStore(st);
    let saved = JSON.parse(storage.get("vera.epAliases")).items;
    assert.equal(Object.keys(saved).length, 40);
    assert.ok(!saved["tt1000:1"] && saved["tt1049:1"], "the oldest went");
    s.cachedEpisodeAliases("tt1049", 1);
    assert.equal(s.trimEpisodeAliases(), 20);
    saved = JSON.parse(storage.get("vera.epAliases")).items;
    assert.equal(Object.keys(saved).length, 20);
    assert.ok(saved["tt1049:1"] && !saved["tt1029:1"]);
    assert.equal(s.aliasCache.size, 0);
    s.showTranslationsCache.set(1, []);
    s.cachedEpisodeAliases("tt1049", 1);
    s.clearEpisodeAliases();
    assert.equal(storage.has("vera.epAliases"), false);
    assert.equal(s.aliasCache.size, 0);
    assert.equal(s.showTranslationsCache.size, 0);
  });

  test("detectStreamAliasLangs: raw or normalized entries, by labels, words, flags and letters", () => {
    const { s } = loadSearch();
    const raw = (filename, extra = {}) => ({ st: { name: "Torrentio", behaviorHints: { filename }, ...extra }, addon: { manifest: { name: "Torrentio" } } });
    assert.deepEqual(plain(s.detectStreamAliasLangs([raw("Pora Na Przygodę - S04E11 - Spacer w zaświatach.avi")])), ["pl-PL"]);
    assert.deepEqual(plain(s.detectStreamAliasLangs([raw("Hora De Aventuras_S04E11_El niño.mp4")])), ["es-ES", "es-MX"]);
    assert.deepEqual(plain(s.detectStreamAliasLangs([raw("Hora de aventuras S04E11 Más allá del reino.mp4")])), ["es-ES", "es-MX"], "Spanish accents with Spanish words");
    assert.deepEqual(plain(s.detectStreamAliasLangs([raw("Café Society 2016.mkv")])), [], "an accent alone isn't Spanish");
    assert.deepEqual(plain(s.detectStreamAliasLangs([raw("Adventure.Time.S04E11.De.Quest.mkv")])), [], "never a bare \"de\" as German");
    assert.deepEqual(plain(s.detectStreamAliasLangs([raw("Abenteuerzeit S04E11 Größer.mkv")])), ["de-DE"]);
    assert.deepEqual(plain(s.detectStreamAliasLangs([raw("L'Heure d'aventure S04E11 Au-delà du château.mkv")])), ["fr-FR"]);
    assert.deepEqual(plain(s.detectStreamAliasLangs([raw("Hora de Aventura S04E11 Além do reino terrestre e a missão.mkv")])), ["pt-BR", "pt-PT"]);
    assert.deepEqual(plain(s.detectStreamAliasLangs([raw("Время приключений S04E11.mkv")])), ["ru-RU"]);
    assert.deepEqual(plain(s.detectStreamAliasLangs([raw("어드벤처 타임 S04E11.mkv")])), ["ko-KR"]);
    assert.deepEqual(plain(s.detectStreamAliasLangs([raw("アドベンチャー・タイム S04E11 この世の果てへ.mkv")])), ["ja-JP"]);
    assert.deepEqual(plain(s.detectStreamAliasLangs([raw("探险活宝 S04E11.mkv")])), ["zh-CN", "zh-TW"]);
    assert.deepEqual(plain(s.detectStreamAliasLangs([raw("Adventure.Time.S04E11.1080p.mkv", { description: "Multi Audio / 🇵🇱 / 🇬🇧" })])), ["pl-PL"], "flags in the description");
    assert.deepEqual(plain(s.detectStreamAliasLangs([raw("Adventure.Time.S04E11.LATINO.1080p.mkv")])), ["es-MX", "es-ES"]);
    assert.deepEqual(plain(s.detectStreamAliasLangs([raw("[SubsPlease] Frieren - 05 (1080p) JPN.mkv")])), [], "Japanese audio says nothing about titles");
    const normalized = { st: {}, hint: { filename: "Adventure.Time.S04E11.mkv" }, d: { langs: ["Italian"] } };
    assert.deepEqual(plain(s.detectStreamAliasLangs([normalized])), ["it-IT"], "normalized entries' labels");
    const many = [raw("Pora.S04E11.PL.mkv"), raw("Pora.S04E11.PLDUB.mkv"), raw("Hora.S04E11.ESP.mkv"), raw("X.S04E11.ITA.mkv"), raw("X.S04E11.GER.mkv")];
    assert.deepEqual(plain(s.detectStreamAliasLangs(many)), ["pl-PL", "es-ES", "es-MX", "it-IT"], "the most named first, at most 4");
    assert.deepEqual(plain(s.detectStreamAliasLangs(null)), []);
    assert.doesNotMatch(sliceBetween(aliasesSrc, "detectStreamAliasLangs(entries)", "_readAliasStore()"), /monstruito|hora de aventura/i, "no show's own words");
  });

  test("season alignment requires 1-to-1 episode numbers, checks provider signature, and aborts en-US fetch on account switch", async () => {
    const mv123 = [
      { id: "tt1305826:4:1", season: 4, episode: 1, title: "One", released: "2012-04-02T00:00:00Z" },
      { id: "tt1305826:4:2", season: 4, episode: 2, title: "Two", released: "2012-04-09T00:00:00Z" },
      { id: "tt1305826:4:3", season: 4, episode: 3, title: "Three", released: "2012-04-16T00:00:00Z" },
    ];
    const { s: s1 } = loadSearch();
    const okPartial = await s1._seasonAligned(mv123, [
      { episode_number: 1, air_date: "2012-04-02", name: "One" },
      { episode_number: 4, air_date: "2012-04-23", name: "Four" },
      { episode_number: 5, air_date: "2012-04-30", name: "Five" },
    ], async () => null);
    assert.equal(okPartial, false, "1,2,3 vs 1,4,5 must not align even if episode 1 date matches");

    const { s: s2 } = loadSearch();
    mock(s2, (path) => {
      if (path === "find/tt1305826") return { tv_results: [{ id: 15260, name: "Adventure Time", original_language: "en" }] };
      if (path === "tv/15260/translations") return { translations: [] };
      if (path === "tv/15260/season/4") return {
        episodes: [
          { episode_number: 1, air_date: "2012-04-02", name: "Uno" },
          { episode_number: 2, air_date: "2012-04-09", name: "Dos" },
          { episode_number: 3, air_date: "2012-04-16", name: "Tres" },
        ],
      };
      return null;
    });
    const aligned = await s2.warmEpisodeAliases("tt1305826", 4, ["es-ES"], mv123);
    assert.equal(aligned.aligned, true);
    assert.equal(s2.cachedEpisodeAliases("tt1305826", 4, mv123).aligned, true);
    const reordered = [
      { id: "tt1305826:4:1", season: 4, episode: 1, title: "Other A", released: "2012-05-01T00:00:00Z" },
      { id: "tt1305826:4:2", season: 4, episode: 2, title: "Other B", released: "2012-05-08T00:00:00Z" },
      { id: "tt1305826:4:3", season: 4, episode: 3, title: "Other C", released: "2012-05-15T00:00:00Z" },
    ];
    assert.equal(s2.cachedEpisodeAliases("tt1305826", 4, reordered).aligned, false, "different provider order invalidates alignment");

    let releaseEs;
    const { s: s3 } = loadSearch();
    const calls = mock(s3, (path, params) => {
      if (path === "find/tt1305826") return { tv_results: [{ id: 15260, name: "Adventure Time", original_language: "en" }] };
      if (path === "tv/15260/translations") return { translations: [] };
      if (path === "tv/15260/season/4" && params?.language === "es-ES") {
        return async () => {
          await new Promise((r) => { releaseEs = r; });
          return { episodes: [{ episode_number: 1, name: "Uno" }, { episode_number: 2, name: "Dos" }, { episode_number: 3, name: "Tres" }] };
        };
      }
      return { episodes: [{ episode_number: 1, name: "One" }, { episode_number: 2, name: "Two" }, { episode_number: 3, name: "Three" }] };
    });
    const undated = mv123.map(({ released, ...rest }) => rest);
    const p = s3.warmEpisodeAliases("tt1305826", 4, ["es-ES"], undated);
    await new Promise((r) => setTimeout(r, 15));
    s3.clearEpisodeAliases();
    releaseEs();
    assert.equal(await p, null);
    assert.ok(!calls.includes("tv/15260/season/4?en-US"), "account switch aborts before en-US follow-up request");

    // Same-day swapped episodes: dates match both slots, so English titles must be checked and reject swapped order
    const sameDayMeta = [
      { id: "tt99:1:1", season: 1, episode: 1, title: "Alpha Story", released: "2024-05-01T00:00:00Z" },
      { id: "tt99:1:2", season: 1, episode: 2, title: "Beta Journey", released: "2024-05-01T00:00:00Z" },
    ];
    const { s: s4 } = loadSearch();
    const swappedTmdb = [
      { episode_number: 1, air_date: "2024-05-01", name: "Beta Journey" },
      { episode_number: 2, air_date: "2024-05-01", name: "Alpha Story" },
    ];
    assert.equal(await s4._seasonAligned(sameDayMeta, swappedTmdb, async () => swappedTmdb), false, "same-day swapped episodes must not align");
    const matchedTmdb = [
      { episode_number: 1, air_date: "2024-05-01", name: "Alpha Story" },
      { episode_number: 2, air_date: "2024-05-01", name: "Beta Journey" },
    ];
    assert.equal(await s4._seasonAligned(sameDayMeta, matchedTmdb, async () => matchedTmdb), true, "same-day matching episodes align");

    // 4 same-day episodes with only 2 swapped must NOT align even though 2/4 match
    const fourSameDay = [
      { id: "tt99:1:1", season: 1, episode: 1, title: "Alpha Story", released: "2024-05-01T00:00:00Z" },
      { id: "tt99:1:2", season: 1, episode: 2, title: "Beta Journey", released: "2024-05-01T00:00:00Z" },
      { id: "tt99:1:3", season: 1, episode: 3, title: "Gamma Quest", released: "2024-05-01T00:00:00Z" },
      { id: "tt99:1:4", season: 1, episode: 4, title: "Delta Finale", released: "2024-05-01T00:00:00Z" },
    ];
    const twoSwappedTmdb = [
      { episode_number: 1, air_date: "2024-05-01", name: "Beta Journey" },
      { episode_number: 2, air_date: "2024-05-01", name: "Alpha Story" },
      { episode_number: 3, air_date: "2024-05-01", name: "Gamma Quest" },
      { episode_number: 4, air_date: "2024-05-01", name: "Delta Finale" },
    ];
    assert.equal(await s4._seasonAligned(fourSameDay, twoSwappedTmdb, async () => twoSwappedTmdb), false, "2 swapped out of 4 same-day episodes must reject alignment");

    // Transient en-US failure does not lock alignChecked=true; next warm retries en-US and aligns on recovery
    let enFail = true;
    const { s: s5 } = loadSearch();
    mock(s5, (path, params) => {
      if (path === "find/tt1305826") return { tv_results: [{ id: 15260, name: "Show", original_language: "en" }] };
      if (path === "tv/15260/translations") return { translations: [] };
      if (path === "tv/15260/season/1" && params?.language === "es-ES") {
        return { episodes: [{ episode_number: 1, air_date: "2024-05-01", name: "Uno" }, { episode_number: 2, air_date: "2024-05-01", name: "Dos" }] };
      }
      if (path === "tv/15260/season/1" && params?.language === "en-US") {
        if (enFail) return new Error("network timeout");
        return { episodes: [{ episode_number: 1, air_date: "2024-05-01", name: "Alpha Story" }, { episode_number: 2, air_date: "2024-05-01", name: "Beta Journey" }] };
      }
      return null;
    });
    const firstTry = await s5.warmEpisodeAliases("tt1305826", 1, ["es-ES"], sameDayMeta);
    assert.equal(firstTry.aligned, false);
    assert.equal(firstTry.alignChecked, false, "transient en-US failure leaves alignChecked false");
    enFail = false;
    for (const k of s5.aliasFail.keys()) s5.aliasFail.set(k, 0); // (its backoff is over)
    const secondTry = await s5.warmEpisodeAliases("tt1305826", 1, ["es-ES"], sameDayMeta);
    assert.equal(secondTry.aligned, true, "second warm retries en-US and aligns once TMDB recovers");
    assert.equal(secondTry.alignChecked, true);
  });

  test("order() matches choose() for preferred non-instant under-limit streams and unavailable torrents", () => {
    const env = vm.runInNewContext(`${coreSrc}\n({ veraPick, veraStreamRules })`, {
      settings: { veraStreamPrefer: "FLUX", veraMaxRate: 0 },
      veraPickDevice: null,
      URL, Map, Set, Date, Math, Number, String, Array, Object, RegExp, JSON, Promise,
    });
    const mk = (filename, d, torrent = false) => ({ st: { behaviorHints: { filename } }, hint: { filename }, addon: "A", torrent, d });
    const plain1080 = mk("Show.S01E01.1080p.WEB.mkv", { res: 1080, instant: false, seeds: 50, rate: 8 });
    const flux1080 = mk("Show.S01E01.1080p.WEB.FLUX.mkv", { res: 1080, instant: false, seeds: 50, rate: 8 });
    const uhd4k = mk("Show.S01E01.2160p.WEB.mkv", { res: 2160, instant: true, seeds: 50, rate: 18 });
    const ord1 = env.veraPick.order([plain1080, flux1080, uhd4k], { limit: 1080, torrents: true });
    assert.equal(ord1[0], flux1080, "preferred non-instant 1080p ranks #1 even with an instant 4K stream over limit");

    const tor1080 = mk("Show.S01E01.1080p.WEB.mkv", { res: 1080, instant: false, seeds: 100, rate: 8 }, true);
    const http720 = mk("Show.S01E01.720p.WEB.mkv", { res: 720, instant: true, seeds: 0, rate: 4 }, false);
    const ord2 = env.veraPick.order([tor1080, http720], { limit: 1080, torrents: false });
    assert.equal(ord2[0], http720, "playable HTTP 720p beats unavailable 1080p torrent when torrents=false");
  });

  test("one matching air date never vouches for undated episodes: their English titles are checked slot-for-slot (M3)", async () => {
    const { s } = loadSearch();
    const meta = [
      { id: "tt77:1:1", season: 1, episode: 1, title: "Alpha Story", released: "2024-05-01T00:00:00Z" },
      { id: "tt77:1:2", season: 1, episode: 2, title: "Beta Journey" },
      { id: "tt77:1:3", season: 1, episode: 3, title: "Gamma Quest" },
    ];
    const tmdb = (names) => names.map((name, i) => ({ episode_number: i + 1, air_date: i === 0 ? "2024-05-01" : "", name }));
    let asked = 0;
    const en = (list) => async () => { asked++; return list; };
    // (episode 1's date matches; 2 and 3, undated, are swapped: not aligned)
    const swapped = tmdb(["Alpha Story", "Gamma Quest", "Beta Journey"]);
    assert.equal(await s._seasonAligned(meta, swapped, en(swapped)), false, "swapped undated slots rejected");
    assert.equal(asked, 1, "the English titles were asked for");
    // (the same with matching titles: aligned)
    const same = tmdb(["Alpha Story", "Beta Journey", "Gamma Quest"]);
    assert.equal(await s._seasonAligned(meta, same, en(same)), true, "matching undated slots align");
    // (an undated episode named another one's title in a single swap: rejected)
    const named = tmdb(["Alpha Story", "Alpha Story", "Gamma Quest"]);
    assert.equal(await s._seasonAligned(meta, named, en(named)), false, "an undated slot with another's title");
    // (an English fetch that failed for a while: retry later; no English list at all: not aligned. Never on one date)
    assert.equal(await s._seasonAligned(meta, same, async () => ({ transient: true })), null, "transient English failure");
    assert.equal(await s._seasonAligned(meta, same, async () => null), false, "no English list");
    // (every episode dated and a week apart: dates speak for all, no English titles needed, as before)
    const dated = meta.map((v, i) => ({ ...v, released: `2024-05-${String(1 + i * 7).padStart(2, "0")}T00:00:00Z` }));
    const datedTmdb = ["One", "Two", "Three"].map((name, i) => ({ episode_number: i + 1, air_date: `2024-05-${String(1 + i * 7).padStart(2, "0")}`, name }));
    asked = 0;
    assert.equal(await s._seasonAligned(dated, datedTmdb, en(datedTmdb)), true);
    assert.equal(asked, 0, "fully dated, spread-out seasons skip the English check");
  });

  test("weekly episodes swapped in TMDB with half the dates matching are checked by their English titles (Track A M7)", async () => {
    const { s } = loadSearch();
    const meta = ["Alpha Story", "Beta Journey", "Gamma Quest", "Delta Finale"].map((title, i) => ({
      id: `tt88:1:${i + 1}`, season: 1, episode: i + 1, title, released: `2024-05-${String(1 + i * 7).padStart(2, "0")}T00:00:00Z`,
    }));
    const tmdb = (days, names) => days.map((d, i) => ({ episode_number: i + 1, air_date: `2024-05-${String(d).padStart(2, "0")}`, name: names[i] }));
    let asked = 0;
    const en = (list) => async () => { asked++; return list; };
    // (episodes 1 and 2 match; TMDB has 3 and 4 the other way round: two dates disagree, no close-date cluster)
    const swapped = tmdb([1, 8, 22, 15], ["Alpha Story", "Beta Journey", "Delta Finale", "Gamma Quest"]);
    assert.equal(await s._seasonAligned(meta, swapped, en(swapped)), false, "swapped weekly episodes rejected");
    assert.equal(asked, 1, "the English titles were asked for, though half the dates match");
    // (a regional airing 5 days later for 3 and 4, with their own English titles: aligned)
    const shifted = tmdb([1, 8, 20, 27], ["Alpha Story", "Beta Journey", "Gamma Quest", "Delta Finale"]);
    assert.equal(await s._seasonAligned(meta, shifted, en(shifted)), true, "a date shift its titles corroborate");
    // (a disagreeing date with no title to vouch for it: not aligned; an English fetch failing for now: asked again)
    const generic = tmdb([1, 8, 20, 27], ["Alpha Story", "Beta Journey", "Episode 3", "Episode 4"]);
    assert.equal(await s._seasonAligned(meta, generic, en(generic)), false, "uncorroborated date mismatch");
    assert.equal(await s._seasonAligned(meta, shifted, async () => ({ transient: true })), null, "transient English failure");
    // (every date agrees and a week apart: no English titles needed, as before)
    const dated = tmdb([1, 8, 15, 22], ["One", "Two", "Three", "Four"]);
    asked = 0;
    assert.equal(await s._seasonAligned(meta, dated, en(dated)), true);
    assert.equal(asked, 0);
  });

  // (L11) Best match (#1 in the Streams list) is the stream Play picks: the plugin's own veraPick.choose, with no
  // memory, against veraPick.order(...)[0], on random lists across CAM, pending, torrents on and off, quality
  // limits, bitrate caps, decoders, Hide and Prefer
  test("Play's pick is always the Streams list's first stream, on random lists (L11)", () => {
    const plugin = readFileSync(join(dir, "..", "..", "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n");
    const part = (from, to) => {
      const a = plugin.indexOf(from), b = plugin.indexOf(to, a + from.length);
      assert.ok(a >= 0 && b > a, `plugin block ${from.trim()}`);
      return plugin.slice(a, b);
    };
    const pickerSrc = part("  const FLAG_LANG =", "  const streamTools =");
    const make = ({ maxRate, decoders, hide, prefer }) => {
      const settings = { quickPlayQuality: "0", veraMaxRate: maxRate, veraAdaptiveRate: false, veraHdrScreen: "auto", veraStreamHide: hide, veraStreamPrefer: prefer, veraOriginalAudio: true };
      return vm.runInNewContext(`${episodesSrc}\n${pickerSrc}\n({ describeStream, veraPick, veraStreamRules })`, {
        settings,
        localStorage: { getItem: () => null, setItem() {} },
        window: { matchMedia: () => ({ matches: false }), __dxbiTv: { deviceInfo: () => ({ phone: true, veraDecoders: decoders }) } },
        store: { get: () => ({}), set() {} },
        viewers: { key: (k) => k, current: () => ({ id: "v1" }) },
        log() {},
      });
    };
    let seed = 20261204;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const any = (a) => a[Math.floor(rnd() * a.length)];
    const seen = { cam: 0, pending: 0, torrent: 0, hidden: 0, preferred: 0, unplayable: 0, overCap: 0, overLimit: 0, none: 0, multiEp: 0, foreignOnly: 0, desired: 0 };
    for (let run = 0; run < 1500; run++) {
      const maxRate = any(["0", "8", "15", "25"]);
      const api = make({
        maxRate,
        decoders: any([null, { dv: false, hevc4k10: false, av1: false }, { dv: true, hevc4k10: true, av1: true }]),
        hide: any(["", "HEVC", "GRPB", "Remux"]),
        prefer: any(["", "GRPA", "Atmos", "WEB-DL"]),
      });
      // (Track A: the viewer's languages and double-episode files too, as PickerSpec.lean's parity theorem covers)
      const opts = { limit: api.veraPick.limit(any([0, 720, 1080, 2160])), fallback: "best", torrents: rnd() < 0.5, desiredLangs: any([[], ["English"], ["Polish"], ["Russian", "English"]]) };
      const list = Array.from({ length: 2 + Math.floor(rnd() * 8) }, (_, i) => {
        const res = any([480, 720, 1080, 2160]);
        const name = `${any(["[RD+]", "[RD]", "", "⏳"])} Addon ${res}p`;
        const file = `Show.S01E01.${res}p.${any(["WEB-DL", "BluRay", "Remux", "CAM", "HDTV", "WEBRip"])}${rnd() < 0.3 ? ".Atmos" : ""}.${any(["x264", "HEVC", "AV1"])}${rnd() < 0.2 ? ".DV" : ""}-${any(["GRPA", "GRPB", "NTb", "FLUX"])}.mkv`;
        const desc = `${file}\n💾 ${(1 + rnd() * 30).toFixed(2)} GB${rnd() < 0.6 ? ` 📊 ${(2 + rnd() * 40).toFixed(1)} Mbps` : ""}${rnd() < 0.3 ? ` 👤 ${Math.floor(rnd() * 200)}` : ""}`;
        const torrent = rnd() < 0.25;
        const st = { name, description: desc, ...(torrent ? { infoHash: `h${run}x${i}` } : { url: `https://cdn.test/${i}` }), behaviorHints: { filename: file } };
        const d = api.describeStream(name, `${name}\n${desc}`);
        d.multiEp = rnd() < 0.3;
        d.epTitled = rnd() < 0.3;
        d.langs = any([[], ["English"], ["Russian"], ["English", "Russian"], ["Polish"], ["Multi audio"]]);
        return { st, addon: "Addon", torrent, hint: { infoHash: torrent ? st.infoHash : null, filename: file }, d };
      });
      const cap = api.veraPick.cap();
      for (const x of list) {
        if (x.d.source === "CAM") seen.cam++;
        if (x.d.pending) seen.pending++;
        if (x.torrent) seen.torrent++;
        if (api.veraStreamRules.hidden(x)) seen.hidden++;
        if (api.veraStreamRules.preferred(x)) seen.preferred++;
        if (!api.veraPick.playable(x.d)) seen.unplayable++;
        if (cap && x.d.rate > cap) seen.overCap++;
        if (x.d.res > opts.limit) seen.overLimit++;
        if (x.d.multiEp) seen.multiEp++;
        if (api.veraPick.langFit(x.d, opts).tier === 0) seen.foreignOnly++;
        if (opts.desiredLangs.length) seen.desired++;
      }
      // (the Streams list shows what Hide leaves; Play reads the whole list and leaves the hidden out itself)
      const shown = api.veraStreamRules.keep(list);
      const first = api.veraPick.order(shown, opts)[0];
      const choice = api.veraPick.choose(list, null, opts);
      const usable = (x) => x.d.source !== "CAM" && !x.d.pending && (opts.torrents || !x.torrent);
      if (!choice) {
        seen.none++;
        assert.ok(!shown.some(usable), `run ${run}: Play found nothing though the list has a stream it may play`);
        continue;
      }
      assert.equal(choice.how, "best", `run ${run}`);
      assert.equal(choice.item, first, `run ${run}: Play picked ${choice.item.st.description.split("\n")[0]}, the list's first is ${first.st.description.split("\n")[0]}`);
    }
    // (every case came up, many times)
    for (const [k, n] of Object.entries(seen)) assert.ok(n > 50, `${k} came up ${n} times`);
  });
});

describe("Track A review round 3: L9, M1", () => {
  test("a number followed by a title word in any script ends no episode range (L9)", () => {
    const { veraEpTags, veraIsMultiEp } = load("play.js", ["veraEpTags", "veraIsMultiEp"], { settings: {}, veraAi: null });
    const eps = (f) => JSON.parse(JSON.stringify(veraEpTags(f).map((t) => [t.e1, t.e2, t.multi])));
    for (const f of ["Example.Show.S01E01 - 24時間.1080p.mkv", "Show.S01E01 - 7 Часов.1080p.mkv", "Show.S01E01 - 24 時間.mkv", "Show.1x01-24話.mkv"]) {
      assert.deepEqual(eps(f), [[1, 1, false]], f);
      assert.equal(veraIsMultiEp(f, 1, 1), false, f);
    }
    // (real ranges still are)
    assert.deepEqual(eps("Show.S01E01-E03.1080p.mkv"), [[1, 3, true]]);
    assert.deepEqual(eps("Show 1x01-03.mkv"), [[1, 3, true]]);
    assert.deepEqual(eps("Show.S01E01 - 24.mkv"), [[1, 24, true]]);
  });

  test("a percent-encoded link or an alphabetic password never becomes the AI check's fragment (M1)", () => {
    const meta = { name: "Example Show", type: "series", videos: [
      { id: "tt1:1:1", season: 1, episode: 1, title: "The Long Night" }, { id: "tt1:1:2", season: 1, episode: 2, title: "Second Chances" },
    ] };
    const aiSrc = moduleScript(AI_MODULES);
    for (const withAi of [false, true]) {
      const ai = withAi ? vm.runInNewContext(`${streamCheckSrc}\n${aiSrc}\nveraAi`, {}) : null;
      const { veraOnlyThisEpisode } = load("play.js", ["veraOnlyThisEpisode"], { settings: {}, veraAi: ai });
      const frag = (filename) => {
        const items = [{ st: { behaviorHints: { filename } }, hint: { filename }, d: {} }];
        veraOnlyThisEpisode(items, { metaItem: { content: { type: "Ready", content: meta } } }, { videoId: "tt1:1:1", type: "series" });
        return items[0].d.veraTitleFrag;
      };
      const how = withAi ? "with veraAi" : "on its own";
      assert.equal(frag("Example.Show.S01E01.https%3A%2F%2Fevil.test%2Fpath.Le.Debut.FRENCH.mkv"), "", `percent-encoded link, ${how}`);
      assert.equal(frag("Example.Show.S01E01.https%253A%252F%252Fevil.test.Le.Debut.FRENCH.mkv"), "", `twice-encoded link, ${how}`);
      assert.equal(frag("Example.Show.S01E01.password.mysecretword.Le.Debut.FRENCH.mkv"), "", `password label, ${how}`);
      assert.equal(frag("Example.Show.S01E01.Le.Grand.Debut.FRENCH.mkv"), "Le Grand Debut FRENCH", `an ordinary localized title is still checked, ${how}`);
    }
  });
});

describe("Track A review round 4: H1, M1, L1", () => {
  const meta = { name: "Example Show", type: "series", videos: [
    { id: "tt1:1:1", season: 1, episode: 1, title: "Pilot" }, { id: "tt1:1:2", season: 1, episode: 2, title: "Second Chances" },
  ] };
  const fragOf = (veraOnlyThisEpisode, filename) => {
    const items = [{ st: { behaviorHints: { filename } }, hint: { filename }, d: {} }];
    veraOnlyThisEpisode(items, { metaItem: { content: { type: "Ready", content: meta } } }, { videoId: "tt1:1:2", type: "series" });
    return items.length ? items[0].d.veraTitleFrag : null;
  };

  test("H1: a capitalized word after a secret's label never becomes the AI check's fragment", () => {
    const { veraOnlyThisEpisode } = load("play.js", ["veraOnlyThisEpisode"], { settings: {}, veraAi: null });
    // (the stream itself is still listed: only its fragment is withheld)
    assert.equal(fragOf(veraOnlyThisEpisode, "Example Show S01E02 Password Rosebud 1080p French.mkv"), "");
    for (const f of [
      "Example Show S01E02 Passwd Rosebud 1080p French.mkv", "Example Show S01E02 Passphrase Rosebud 1080p French.mkv",
      "Example Show S01E02 Token Rosebud 1080p French.mkv", "Example Show S01E02 Bearer Rosebud 1080p French.mkv",
      "Example Show S01E02 Api Key Rosebud 1080p French.mkv", "Example Show S01E02 Secret_Key Rosebud 1080p French.mkv",
    ]) assert.equal(fragOf(veraOnlyThisEpisode, f), "", f);
    // (a title's small word after the label is still no value: the fragment is kept)
    assert.equal(fragOf(veraOnlyThisEpisode, "Example Show S01E02 The Password Is Swordfish 1080p French.mkv"), "The Password Is Swordfish");
  });

  test("L1: a tmdb: film with no meta is read by a film's rules when the route says it's a film", () => {
    const { veraStreamMatchesVideo } = load("play.js", ["veraStreamMatchesVideo", "veraOnlyThisEpisode"], { settings: {}, veraAi: null });
    const trailer = { behaviorHints: { filename: "Example.2024.Trailer.mkv" } };
    const film = { behaviorHints: { filename: "Example.2024.1080p.WEB-DL.mkv" } };
    assert.equal(veraStreamMatchesVideo(trailer, "tt123"), false, "an IMDb film, as before");
    assert.equal(veraStreamMatchesVideo(trailer, "tmdb:123", null, "movie"), false, "a TMDB film, by the route's type");
    assert.equal(veraStreamMatchesVideo(film, "tmdb:123", null, "movie"), true);
    // (a series route's type never turns an episode id into a film)
    assert.equal(veraStreamMatchesVideo({ behaviorHints: { filename: "Show.S01E02.mkv" } }, "tmdb:123:1:2", null, "movie"), true);
    assert.equal(veraStreamMatchesVideo({ behaviorHints: { filename: "Show.S01E03.mkv" } }, "tmdb:123:1:2", null, "movie"), false);
  });

  test("M1: veraPick.mineFitsCap: a remembered stream over the cap never beats one within it or one of no stated rate", () => {
    const { veraPick } = prefs({ maxRate: "25" });
    const s = (rate, extra = {}) => ({ d: { res: 1080, source: "WEB", instant: true, rate, ...extra } });
    const r18 = s(18), r28 = s(28), unknown = s(0);
    assert.equal(veraPick.mineFitsCap(r28, [r18, r28], { cap: 25 }), false, "a stated 28 under 25, with 18 listed");
    assert.equal(veraPick.mineFitsCap(r28, [unknown, r28], { cap: 25 }), false, "nor over one that can't tell");
    assert.equal(veraPick.mineFitsCap(r28, [r28, s(30)], { cap: 25 }), true, "nothing listed fits: still last time's");
    assert.equal(veraPick.mineFitsCap(r18, [r18, r28], { cap: 25 }), true);
    assert.equal(veraPick.mineFitsCap(s(28, { rateEst: true }), [r18], { cap: 25 }), true, "an estimate gets its 15% headroom");
    assert.equal(veraPick.mineFitsCap(r28, [r18, r28], { cap: 0 }), true, "no cap");
    // (only what Play may pick from counts: an 18 Mbit/s 2160p over a 1080p limit doesn't hold back last time's 1080p)
    assert.equal(veraPick.mineFitsCap(r28, [{ d: { res: 2160, source: "WEB", instant: true, rate: 18 } }, r28], { cap: 25, limit: 1080 }), true);
  });
});

// (Track A) vera/proofs/PickerSpec.lean, the picker's proved specification, checked against the JS itself: the language
// tier and one-episode-alone before every quality tiebreak, Best match = Just press Play with or without memory, and a
// total order (no three streams beating one another in a circle).
describe("Track A: PickerSpec.lean (language, single episode, transitivity, parity)", () => {
  const plugin = readFileSync(join(dir, "..", "..", "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n");
  const part = (from, to) => {
    const a = plugin.indexOf(from), b = plugin.indexOf(to, a + from.length);
    assert.ok(a >= 0 && b > a, `plugin block ${from.trim()}`);
    return plugin.slice(a, b);
  };
  const pickerSrc = part("  const FLAG_LANG =", "  const streamTools =");
  const make = ({ maxRate = "0", prefer = "", hide = "", phone = false } = {}) => {
    const settings = { quickPlayQuality: "0", veraMaxRate: maxRate, veraAdaptiveRate: false, veraHdrScreen: "yes", veraStreamHide: hide, veraStreamPrefer: prefer, veraOriginalAudio: true };
    return vm.runInNewContext(`${episodesSrc}\n${pickerSrc}\n({ describeStream, veraPick, veraStreamRules })`, {
      settings,
      localStorage: { getItem: () => null, setItem() {} },
      window: { matchMedia: () => ({ matches: true }), __dxbiTv: phone ? { deviceInfo: () => ({ phone: true, veraDecoders: null }) } : undefined },
      store: { get: () => ({}), set() {} },
      viewers: { key: (k) => k, current: () => ({ id: "v1" }) },
      log() {},
    });
  };
  const s = (file, d, extra = {}) => ({ st: { name: "Addon", description: file, behaviorHints: { filename: file, bingeGroup: extra.bingeGroup } }, addon: "Addon", torrent: false,
    hint: { filename: file, infoHash: extra.infoHash || null, bingeGroup: extra.bingeGroup || null }, d: { instant: true, source: "WEB", langs: [], seeds: 10, ...d } });
  const dbl = () => s("Show.S04E11-E12.Beyond.This.Earthly.Realm.1080p.WEB-DL.HDR.DDP5.1-GRPA.mkv",
    { res: 1080, source: "WEB", webRip: false, hdr: true, epTitled: true, multiEp: true, provider: "RD" }, { bingeGroup: "grpa-1080p" });
  const single = () => s("Show.S04E11.720p.WEBRip.x264-GRPB.mkv", { res: 720, source: "WEB", webRip: true, epTitled: false, multiEp: false, provider: "PM" }, { bingeGroup: "grpb-720p" });

  test("a double-episode file (titled, WEB-DL, 1080p, HDR, preferred) loses to a single-episode 720p WEBRip: Best match and Play", () => {
    const api = make({ prefer: "GRPA" });
    const a = dbl(), b = single();
    const opts = { limit: Infinity, torrents: true, desiredLangs: ["English"] };
    assert.ok(api.veraPick.compare(b, a, opts) < 0);
    assert.equal(api.veraPick.order([a, b], opts)[0], b, "Best match");
    assert.equal(api.veraPick.choose([a, b], null, opts).item, b, "Just press Play");
    assert.deepEqual(api.veraPick.eligible([a, b], opts), [b]);
    // (with memory: the double file's binge group, or its provider at its resolution, never brings it back)
    const memBg = { bingeGroup: "grpa-1080p", res: 1080, langs: [] };
    assert.equal(api.veraPick.choose([a, b], memBg, opts).item, b, "memory: binge group");
    const memProv = { provider: "RD", res: 1080, langs: [] };
    assert.equal(api.veraPick.choose([a, b], memProv, opts).item, b, "memory: provider");
    const memFile = { filename: a.hint.filename, res: 1080, langs: [] };
    assert.equal(api.veraPick.choose([a, b], memFile, opts).item, b, "memory: the file itself");
    // (a remembered double file can't stand in for the pick on the phone or the TV either)
    assert.equal(api.veraPick.mineFitsEligible(a, [a, b], opts), false);
    assert.equal(api.veraPick.mineFitsEligible(b, [a, b], opts), true);
    assert.equal(api.veraPick.mineFitsEligible(a, [a], opts), true, "nothing else listed: last time's still");
  });

  test("the language the viewer wants beats a foreign-only file: English 1080p WEBRip over Russian 4K BluRay", () => {
    const api = make();
    const opts = { limit: Infinity, torrents: true, desiredLangs: ["English"] };
    const en = s("Show.S04E11.1080p.WEBRip.mkv", { res: 1080, webRip: true, langs: ["English"] });
    const ru = s("Show.S04E11.2160p.BluRay.RUS.mkv", { res: 2160, source: "BluRay", hdr: true, epTitled: true, langs: ["Russian"] });
    assert.equal(api.veraPick.order([ru, en], opts)[0], en);
    assert.equal(api.veraPick.choose([ru, en], null, opts).item, en);
    // (and an English double-episode file still beats a Russian-only single one: language first)
    const enDouble = s("Show.S04E11-E12.1080p.WEBRip.mkv", { res: 1080, webRip: true, langs: ["English"], multiEp: true });
    const ruSingle = s("Show.S04E11.2160p.BluRay.RUS.mkv", { res: 2160, source: "BluRay", langs: ["Russian"] });
    assert.equal(api.veraPick.order([ruSingle, enDouble], opts)[0], enDouble);
    assert.equal(api.veraPick.choose([ruSingle, enDouble], null, opts).item, enDouble);
    // (a remembered Russian-only file never stands in for a listed English one; for a Russian viewer it does)
    assert.equal(api.veraPick.mineFitsEligible(ru, [ru, en], opts), false);
    assert.equal(api.veraPick.mineFitsEligible(ru, [ru, en], { ...opts, desiredLangs: ["Russian"] }), true);
    // (an unlabeled stream is never counted as foreign)
    const bare = s("Show.S04E11.720p.mkv", { res: 720 });
    assert.equal(api.veraPick.order([ru, bare], opts)[0], bare);
  });

  test("no three streams beat one another in a circle (the size/rate counterexample, then 600 random triples)", () => {
    const api = make();
    const opts = { limit: Infinity, torrents: true };
    const base = { res: 1080, source: "WEB", instant: true };
    const A = { d: { ...base, size: 1000, rate: 10, seeds: 5 } };
    const B = { d: { ...base, size: 0, rate: 10, seeds: 50 } };
    const C = { d: { ...base, size: 2000, rate: 10, seeds: 100 } };
    const cmp = (x, y) => Math.sign(api.veraPick.compare(x, y, opts));
    assert.equal(cmp(A, B), -1, "a known size ahead of an unknown one");
    assert.equal(cmp(B, C), 1, "C (known size) ahead of B (unknown)");
    assert.equal(cmp(A, C), -1, "the smaller known size first");
    const sorted = [C, B, A].sort((x, y) => api.veraPick.compare(x, y, opts));
    assert.deepEqual(sorted, [A, C, B]);
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const any = (a) => a[Math.floor(rnd() * a.length)];
    const mk = () => ({ torrent: rnd() < 0.2, d: {
      res: any([720, 1080, 2160]), instant: rnd() < 0.6, size: any([0, 1000, 2000, 3000]), rate: any([0, 8, 10, 30]), rateEst: rnd() < 0.3,
      seeds: any([0, 5, 50, 100]), source: any(["WEB", "BluRay", "HDTV", "CAM"]), webRip: rnd() < 0.3, hdr: rnd() < 0.3, lesser: rnd() < 0.1,
      multiEp: rnd() < 0.3, epTitled: rnd() < 0.3, langs: any([[], ["English"], ["Russian"], ["English", "Russian"]]), pending: rnd() < 0.05,
    } });
    let checked = 0;
    for (const maxRate of ["0", "25"]) {
      const p = make({ maxRate, phone: maxRate === "25" }).veraPick;
      for (let n = 0; n < 300; n++) {
        const o = { limit: any([Infinity, 1080]), torrents: rnd() < 0.7, desiredLangs: any([[], ["Russian"]]) };
        const [x, y, z] = [mk(), mk(), mk()];
        const c = (a, b) => Math.sign(p.compare(a, b, o));
        assert.equal(c(x, x), 0, "irreflexive");
        assert.equal(c(x, y), -c(y, x), "antisymmetric");
        for (const [a, b, d] of [[x, y, z], [x, z, y], [y, x, z], [y, z, x], [z, x, y], [z, y, x]]) {
          if (c(a, b) < 0 && c(b, d) < 0) { assert.equal(c(a, d), -1, `transitive: ${JSON.stringify([a.d, b.d, d.d])}`); checked++; }
          if (c(a, b) === 0 && c(b, d) === 0) assert.equal(c(a, d), 0, "ties are transitive");
        }
      }
    }
    assert.ok(checked > 500, `${checked} chains checked`);
  });

  test("double-episode names: & and + between episodes, NxNN lists, and seasonless E11-E12", () => {
    const { veraIsMultiEp, veraEpTags } = load("play.js", ["veraIsMultiEp", "veraEpTags"]);
    for (const f of [
      "Adventure.Time.S04E11 & E12.1080p.mkv", "Adventure.Time.S04E11&E12.1080p.mkv", "Adventure Time S04E11 & 12.mkv",
      "Adventure.Time.S04E11&12.720p.mkv", "Adventure Time Season 4 Episode 11 & 12.mkv", "Adventure Time 4x11 & 12.mkv",
      "Adventure Time 4x11+12.mkv", "Adventure Time 4x11-4x12.mkv", "Adventure Time 4x11 & 4x12.mkv",
      "Adventure.Time.E11-E12.mkv", "Adventure Time Ep11-12.mkv", "Adventure Time Ep.11 & 12.mkv",
    ]) {
      assert.equal(veraIsMultiEp(f), true, f);
      assert.equal(veraIsMultiEp(f, 4, 11), true, `${f} (S04E11)`);
    }
    // (Sonarr's numbered titles stay one episode)
    for (const f of ["Show.S02E03 - 24 Hours.mkv", "Show.S01E01 - 24時間.mkv", "Show.S01E01 - 7 Часов.mkv", "Show 4x11 - 24 Hours.mkv", "Show Ep 3 - 24 Hours.mkv", "Show.S04E06-720p.mkv"]) {
      assert.equal(veraIsMultiEp(f), false, f);
    }
    assert.equal(JSON.stringify(veraEpTags("Show 4x11 & 12.mkv").map((t) => t.eps)), "[[11,12]]");
    assert.equal(veraEpTags("Show.E11-E12.mkv")[0].s1, null, "seasonless");
  });

  test("veraOnlyThisEpisode: two episodes' titles in one name are a double episode; seasonless double files stay", () => {
    const videos = [
      { id: "tt1305826:4:11", season: 4, episode: 11, title: "Beyond This Earthly Realm" },
      { id: "tt1305826:4:12", season: 4, episode: 12, title: "Gotcha!" },
      { id: "tt1305826:4:13", season: 4, episode: 13, title: "Princess Cookie" },
    ];
    const state = { metaItem: { content: { type: "Ready", content: { name: "Adventure Time", type: "series", videos } } } };
    const { veraOnlyThisEpisode } = load("play.js", ["veraOnlyThisEpisode"]);
    const it = (f) => ({ st: { behaviorHints: { filename: f } }, hint: { filename: f }, d: { res: 1080, instant: true, source: "WEB" } });
    const items = [
      it("Adventure Time - S04E11 - Beyond This Earthly Realm - Gotcha!.mkv"),
      it("Beyond This Earthly Realm & Gotcha!.mkv"),
      it("Adventure.Time.S04E11 & E12.1080p.WEB-DL.mkv"),
      it("Adventure.Time.E11-E12.1080p.mkv"),
      it("Adventure.Time.S04E11.Beyond.This.Earthly.Realm.1080p.mkv"),
      it("Adventure.Time.S04E11.1080p.mkv"),
    ];
    veraOnlyThisEpisode(items, state, { videoId: "tt1305826:4:11", type: "series" });
    const by = Object.fromEntries(items.map((x) => [x.st.behaviorHints.filename, x.d]));
    assert.equal(items.length, 6, "none dropped");
    assert.equal(by["Adventure Time - S04E11 - Beyond This Earthly Realm - Gotcha!.mkv"].multiEp, true);
    assert.equal(by["Beyond This Earthly Realm & Gotcha!.mkv"].multiEp, true);
    assert.equal(by["Adventure.Time.S04E11 & E12.1080p.WEB-DL.mkv"].multiEp, true);
    assert.equal(by["Adventure.Time.E11-E12.1080p.mkv"].multiEp, true);
    assert.equal(by["Adventure.Time.S04E11.Beyond.This.Earthly.Realm.1080p.mkv"].multiEp, false);
    assert.equal(by["Adventure.Time.S04E11.Beyond.This.Earthly.Realm.1080p.mkv"].epTitled, true);
    assert.equal(by["Adventure.Time.S04E11.1080p.mkv"].multiEp, false);
    // (and the picker then plays the single one: the titled single file, not the titled double)
    const api = make();
    const opts = { limit: Infinity, torrents: true };
    assert.equal(api.veraPick.order(items, opts)[0].st.behaviorHints.filename, "Adventure.Time.S04E11.Beyond.This.Earthly.Realm.1080p.mkv");
    assert.equal(api.veraPick.choose(items, null, opts).item.st.behaviorHints.filename, "Adventure.Time.S04E11.Beyond.This.Earthly.Realm.1080p.mkv");
  });

  test("bare numeric wrong-episode files (07-08.avi), desired language over bitrate cap, and h264 never poisoned in failsHere", () => {
    const videos = [
      { id: "tt1305826:1:1", season: 1, episode: 1, title: "Slumber Party Panic" },
      { id: "tt1305826:7:7", season: 7, episode: 7, title: "Everything Stays" },
      { id: "tt1305826:7:8", season: 7, episode: 8, title: "The Dark Cloud" },
      { id: "tt1305826:7:22", season: 7, episode: 22, title: "Scamps" },
    ];
    const state = { metaItem: { content: { type: "Ready", content: { name: "Adventure Time", type: "series", videos } } } };
    const { veraOnlyThisEpisode } = load("play.js", ["veraOnlyThisEpisode"]);
    const it = (f, d = {}) => ({ st: { behaviorHints: { filename: f } }, hint: { filename: f }, d: { res: 1080, instant: true, source: "WEB", ...d } });
    const list = [
      it("07-08.avi", { res: 480, rate: 5.1, rateEst: true }),
      it("08.avi", { res: 480, rate: 5.0, rateEst: true }),
      it("07-22.avi", { res: 480, rate: 5.0, rateEst: true }),
      it("21-22.avi", { res: 480, rate: 5.0, rateEst: true }),
      it("Pora Na Przygodę - S07E22 [odcinek 221] - Rozrabiaki.mkv", { rate: 5.4, rateEst: true, langs: ["Polish"] }),
      it("Adventure.Time.S07E22.1080p.HMAX.WEB-DL.x264.mkv", { rate: 9.2, rateEst: true, langs: ["English", "Spanish"], veraTraits: ["h264"] }),
      it("Adventure.Time.With.Finn.And.Jake.S07E22.1080p.BluRay.x264-PRESENT.mkv", { source: "BluRay", rate: 7.1, rateEst: true, langs: ["English"], veraTraits: ["h264"] }),
    ];
    veraOnlyThisEpisode(list, state, { videoId: "tt1305826:7:22", type: "series" });
    const keptNames = list.map((x) => x.hint.filename);
    assert.ok(!keptNames.includes("07-08.avi"), "07-08.avi dropped for S07E22");
    assert.ok(!keptNames.includes("08.avi"), "08.avi dropped for S07E22");
    assert.ok(keptNames.includes("07-22.avi"), "07-22.avi kept as S07E22 single");
    assert.equal(list.find((x) => x.hint.filename === "07-22.avi").d.multiEp, false);
    assert.equal(list.find((x) => x.hint.filename === "21-22.avi").d.multiEp, true, "21-22.avi kept and marked multiEp");

    // Under a 6 Mbps cap, English 1080p still beats Polish-only 1080p (langTier before capTier)
    const capped = make({ maxRate: "6" });
    const opts = { limit: Infinity, torrents: true, desiredLangs: ["English"] };
    const enVsPl = list.filter((x) => /S07E22/.test(x.hint.filename));
    assert.match(capped.veraPick.order(enVsPl, opts)[0].hint.filename, /Adventure\.Time/, "English beats Polish-only under 6 Mbps cap");
    assert.match(capped.veraPick.choose(enVsPl, null, opts).item.hint.filename, /Adventure\.Time/, "Play picks English over Polish-only under 6 Mbps cap");

    // Poisoned h264 counter never marks H.264 unplayable (REV 144: vera.playFails2, kinds by every trait but h264)
    const now = Date.now();
    let ver = "";
    const poisoned = load("prefs.js", ["veraPick"], {
      settings: { veraMaxRate: "0", veraAdaptiveRate: false, veraHdrScreen: "auto" },
      localStorage: { getItem: (k) => k === "vera.playFails2" ? JSON.stringify({ v: ver, kinds: [{ c: ["h264"], f: 5, t: now }, { c: ["dv"], f: 3, t: now }] }) : null, setItem() {}, removeItem() {} },
      window: { __dxbiTv: { deviceInfo: () => ({ phone: true, veraDecoders: { dv: true, hevc4k10: true, av1: true, vc1: true, mpeg2: true } }) } },
    }).veraPick;
    ver = poisoned.failVersion();
    assert.equal(poisoned.failsHere({ veraTraits: ["h264"] }), false, "h264 never poisoned");
    assert.equal(poisoned.playable({ codec: "H.264", res: 1080, veraTraits: ["h264"] }), true);
    assert.equal(poisoned.failsHere({ veraTraits: ["dv"] }), true, "device-dependent traits still tracked");
  });
});

describe("Plugin hand-over, instant-first season boundaries & downloads picker", () => {
  test("hand-over stream order keeps to the Play quality limit (REV 59)", () => {
    const start = pluginText.indexOf("    veraStreamOrder: (videoId) => {");
    assert.ok(start >= 0, "veraStreamOrder is in the plugin");
    const end = pluginText.indexOf("\n    },\n", start);
    const orderSrc = pluginText.slice(start, end) + "\n    },";
    const stream = (link, res, instant = true) => ({ st: { deepLinks: { player: link } }, d: { res, instant, source: "WEB" } });
    const run = (items, limit) => {
      const phoneStreams = { items, options: { limit, torrents: true }, state: { selected: { streamPath: { id: "tt1:1:1" } }, metaItem: readyMeta({ id: "tt1" }) } };
      const veraPick = { rank: (d) => (d.instant ? 1e5 : 0) + d.res * 10 };
      const api = vm.runInNewContext(`({${orderSrc}})`, adultCtx({ phoneStreams, veraPick, isUsableStream }));
      return api.veraStreamOrder("tt1:1:1");
    };
    const items = [stream("a4k", 2160), stream("b1080", 1080), stream("c720", 720), stream("d4k", 2160, false), stream("e1080", 1080, false)];
    assert.deepEqual(run(items, 1080), ["#b1080", "#c720", "#e1080"]);
    assert.deepEqual(run(items, Infinity), ["#a4k", "#b1080", "#c720", "#d4k", "#e1080"]);
    assert.deepEqual(run([stream("a4k", 2160), stream("b1080", 1080), stream("c1080", 1080, false)], 720), ["#b1080", "#c1080"]);
  });

  test("the stream the phone's hand-over went on to is kept once it plays (REV 60)", () => {
    const a = pluginText.indexOf("  const FLAG_LANG = {"), b = pluginText.indexOf("  const streamTools = {", a);
    assert.ok(a > 0 && b > a, "dx.bi changed its plugin");
    const line = /\n    veraRetried: \(link\) => [^\n]+\n/.exec(pluginText);
    assert.ok(line, "the plugin has veraRetried");
    const saved = new Map();
    const ctx = {
      settings: { veraMaxRate: "0", veraHdrScreen: "yes" }, window: {},
      store: { get: (k, d) => (saved.has(k) ? JSON.parse(saved.get(k)) : d), set: (k, v) => saved.set(k, JSON.stringify(v)) },
      viewers: { key: (k) => `viewer1.${k}` }, quickPlay: { remember() {} },
    };
    const api = vm.runInNewContext(`${pluginText.slice(a, b)}\nlet phoneStreams = null;\n({ veraLast, describeStream, use: (ps) => { phoneStreams = ps; }, dx: {${line[0]}} })`, ctx);
    const item = (link, file) => ({ st: { deepLinks: { player: link }, name: "1080p" }, addon: "AIOStreams", torrent: false, hint: { infoHash: null, filename: file }, d: api.describeStream("1080p", "1080p") });
    const first = item("/player/A", "A.mkv"), next = item("/player/B", "B.mkv");
    const ps = { items: [first, next], state: { selected: { streamPath: { id: "tt9:1:2" }, metaPath: { id: "tt9", type: "series" } } } };
    api.use(ps);
    api.veraLast.playing(ps, first, false);
    api.veraLast.closed(false, true);
    api.dx.veraRetried("#/player/B?x=1");
    api.veraLast.closed(true, false);
    assert.equal(api.veraLast.find(ps.items, "tt9:1:2", true), next);
  });

  const block = (from, to) => {
    const a = pluginText.indexOf(from);
    const b = pluginText.indexOf(to, a + from.length);
    assert.ok(a >= 0 && b > a, `block ${from.trim()} … ${to.trim()}`);
    return pluginText.slice(a, b);
  };
  function makeDownloadPicker({ maxRate = "0", decoders = { dv: false, hevc4k10: true, av1: true, vc1: false, mpeg2: false }, hide = "", prefer = "" } = {}) {
    const ctx = {
      settings: {
        quickPlay: true, quickPlayQuality: "2160", quickPlayFallback: "best",
        veraMaxRate: maxRate, veraAdaptiveRate: false, veraHdrScreen: "auto",
        veraStreamHide: hide, veraStreamPrefer: prefer, veraOriginalAudio: true,
      },
      localStorage: { getItem: () => null, setItem() {} },
      window: {
        matchMedia: () => ({ matches: true }),
        __dxbiTv: { deviceInfo: () => ({ phone: true, veraDecoders: decoders }) },
      },
      store: { get: () => ({}), set() {} },
      viewers: { key: (k) => k, current: () => ({ id: "v1" }) },
      quickPlay: { remember() {}, memory: () => null, label: () => "" },
      watchParty: { streamHints: (st) => ({ infoHash: st.infoHash || null, filename: st.behaviorHints?.filename || null, bingeGroup: st.behaviorHints?.bingeGroup || null }) },
      log() {},
      URL, Map, Set, Date, Math, Number, String, Array, Object, RegExp, JSON, Promise,
    };
    const pickerSrc = block("  const FLAG_LANG =", "  const streamTools =");
    const pickMethod = block("    pick(items, quality, torrents, desiredLangs, metaCtx = null) {", "\n    // The viewer's subtitle language");
    return vm.runInNewContext(`${pickerSrc}\nconst downloads = {\n${pickMethod}\n};\n({ describeStream, veraPick, veraStreamRules, downloads })`, ctx);
  }
  const makeDlItem = (api, { name, desc, url = "https://cdn.example/video.mkv", infoHash = null, bingeGroup = null, filename = null }) => {
    const st = {
      name,
      description: desc,
      ...(url ? { url } : {}),
      ...(infoHash ? { infoHash } : {}),
      behaviorHints: { ...(filename ? { filename } : {}), ...(bingeGroup ? { bingeGroup } : {}) },
    };
    return {
      st,
      torrent: !!infoHash && !url,
      hint: { infoHash, filename: filename || desc.split("\n")[0], bingeGroup },
      d: api.describeStream(name, `${name}\n${desc}`),
    };
  };

  test("REV 133: describeStream flags ⏳ and 'uncached' debrid labels as pending (not ready)", () => {
    const { describeStream } = makeDownloadPicker();
    assert.equal(describeStream("⏳ 720P", "⏳ 720P\nShow.S02E01.720p.WEB-DL.mkv").pending, true);
    assert.equal(describeStream("AIOStreams Uncached", "AIOStreams Uncached\nShow.S02E01.1080p.WEB-DL.mkv").pending, true);
    assert.equal(describeStream("⚡ 720P", "⚡ 720P\nShow.S02E01.720p.WEB-DL.mkv").pending, false);
    assert.equal(describeStream("⚡ 720P", "⚡ 720P\nShow.S02E01.720p.WEB-DL.mkv").instant, true);
    assert.equal(describeStream("WebStreamr 720p", "WebStreamr 720p\nShow.S02E01.720p.WEB-DL.mkv").pending, false);
  });

  test("REV 133: veraPick.within keeps over-cap fallback on instant streams without dropping non-instant when cap = 0", () => {
    const capped = makeDownloadPicker({ maxRate: "15" }).veraPick;
    const s = (name, d) => ({ name, d: { rate: 10, ...d } });
    const names = (l) => l.map((x) => x.name);
    assert.deepEqual(names(capped.within([s("p2p-light", { instant: false, rate: 5 }), s("cached-heavy", { instant: true, rate: 40 })])), ["cached-heavy"]);
    const uncapped = makeDownloadPicker({ maxRate: "0" }).veraPick;
    assert.deepEqual(names(uncapped.within([s("http-720", { instant: false }), s("rd-2160", { instant: true })])), ["http-720", "rd-2160"]);
  });

  test("REV 133: Season 1 finale -> Season 2 Episode 1 prefers instant S2 stream over P2P or ⏳ S1-matching stream within limit", () => {
    const api = makeDownloadPicker({ maxRate: "0" });
    const s1Memory = { res: 720, provider: "Torrentio", bingeGroup: "torrentio|720p|NTb", filename: "Show.S01E26.720p.AMZN.WEB-DL.x264-NTb.mkv", langs: ["English"] };
    const p2pSameRelease = makeDlItem(api, { name: "Torrentio\n720p", desc: "Show.S02E01.720p.AMZN.WEB-DL.x264-NTb.mkv\n👤 25 💾 350 MB 🇬🇧", url: null, infoHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", bingeGroup: "torrentio|720p|NTb", filename: "Show.S02E01.720p.AMZN.WEB-DL.x264-NTb.mkv" });
    const hourglassUncached = makeDlItem(api, { name: "⏳ 720P", desc: "Show.S02E01.720p.AMZN.WEB-DL.x264-NTb.mkv\n💾 350 MB 🇬🇧", url: "https://debrid.example/hourglass-ntb", bingeGroup: "torrentio|720p|NTb", filename: "Show.S02E01.720p.AMZN.WEB-DL.x264-NTb.mkv" });
    const instantOtherSeasonPack = makeDlItem(api, { name: "⚡ FHD", desc: "Show.S02E01.1080p.WEB-DL.H.264-FLUX.mkv\n💾 900 MB 🇬🇧", url: "https://debrid.example/instant-flux", bingeGroup: "aio|1080p|FLUX", filename: "Show.S02E01.1080p.WEB-DL.H.264-FLUX.mkv" });
    assert.equal(p2pSameRelease.d.pending, false);
    assert.equal(p2pSameRelease.d.instant, false);
    assert.equal(hourglassUncached.d.pending, true);
    assert.equal(instantOtherSeasonPack.d.instant, true);
    const pick = api.veraPick.choose([p2pSameRelease, hourglassUncached, instantOtherSeasonPack], s1Memory, { limit: 2160, desiredLangs: ["English"] });
    assert.equal(pick && pick.item.st.url, instantOtherSeasonPack.st.url);
  });

  test("REV 133: quality limit (720p) is NEVER overridden by an instant 2160p stream for Play or Downloads", () => {
    const api = makeDownloadPicker({ maxRate: "0" });
    const p2p720 = makeDlItem(api, { name: "Torrentio\n720p", desc: "Show.S01E01.720p.WEB-DL.x264-GRP.mkv\n👤 40 💾 400 MB 🇬🇧", url: null, infoHash: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" });
    const http720 = makeDlItem(api, { name: "WebStreamr\n720p", desc: "Show.S01E01.720p.WEB-DL.x264-HTTP.mkv\n💾 400 MB 🇬🇧", url: "https://http.example/720.mp4" });
    const rd2160 = makeDlItem(api, { name: "[RD+] Torrentio\n2160p", desc: "Show.S01E01.2160p.WEB-DL.x265-BIG.mkv\n💾 12 GB 🇬🇧", url: "https://debrid.example/2160.mkv" });
    assert.equal(api.veraPick.choose([p2p720, rd2160], null, { limit: 720, torrents: true, desiredLangs: ["English"] })?.item.d.res, 720);
    assert.equal(api.veraPick.choose([http720, rd2160], null, { limit: 720, torrents: false, desiredLangs: ["English"] })?.item.st.url, http720.st.url);
    assert.equal(api.downloads.pick([http720, rd2160], "720", false, ["English"])?.st.url, http720.st.url);
    assert.equal(api.downloads.pick([http720, rd2160], "small", false, ["English"])?.st.url, http720.st.url);
  });

  test("REV 133: downloads.pick skips ⏳ uncached, VC-1, hidden, P2P, and wrong-language streams (including 'small')", () => {
    const api = makeDownloadPicker({ maxRate: "0", hide: "BADGRP" });
    const hourglassSmall = makeDlItem(api, { name: "⏳ 720P", desc: "Show.S02E01.720p.WEB-DL.x264-TINY.mkv\n💾 150 MB 🇬🇧", url: "https://debrid.example/hourglass-small" });
    const p2pSmall = makeDlItem(api, { name: "Torrentio\n720p", desc: "Show.S02E01.720p.WEB-DL.x264-P2P.mkv\n👤 20 💾 160 MB 🇬🇧", url: null, infoHash: "cccccccccccccccccccccccccccccccccccccccc" });
    const instantVc1Small = makeDlItem(api, { name: "⚡ FHD", desc: "Show.S02E01.1080p.BluRay.REMUX.VC-1.DD2.0-EPSiLON.mkv\n💾 200 MB 🇬🇧", url: "https://debrid.example/instant-vc1" });
    const instantHiddenSmall = makeDlItem(api, { name: "⚡ 720P", desc: "Show.S02E01.720p.WEB-DL.x264-BADGRP.mkv\n💾 180 MB 🇬🇧", url: "https://debrid.example/instant-hidden" });
    const instantFrenchSmall = makeDlItem(api, { name: "⚡ 720P", desc: "Show.S02E01.720p.WEB-DL.x264-FR.mkv\n💾 220 MB 🇫🇷", url: "https://debrid.example/instant-fr" });
    const instantGoodEnglishSmall = makeDlItem(api, { name: "⚡ 720P", desc: "Show.S02E01.720p.WEB-DL.x264-GOOD.mkv\n💾 300 MB 🇬🇧", url: "https://debrid.example/instant-en-720" });
    const instantBigEnglish = makeDlItem(api, { name: "⚡ FHD", desc: "Show.S02E01.1080p.WEB-DL.x264-BIG.mkv\n💾 1.4 GB 🇬🇧", url: "https://debrid.example/instant-en-1080" });
    const all = [hourglassSmall, p2pSmall, instantVc1Small, instantHiddenSmall, instantFrenchSmall, instantGoodEnglishSmall, instantBigEnglish];
    assert.equal(api.downloads.pick(all, "small", true, ["English"])?.st.url, instantGoodEnglishSmall.st.url);
    assert.equal(api.downloads.pick(all, "best", true, ["English"])?.st.url, instantBigEnglish.st.url);
    assert.equal(api.downloads.pick(all, "720", true, ["English"])?.st.url, instantGoodEnglishSmall.st.url);
  });
});
