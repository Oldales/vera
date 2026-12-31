// Audio from another copy (vera/playback/borrow-audio.js, vera/proofs/BorrowAudioSpec.lean): what the Audio menu lists,
// whose sound may be borrowed, and what plays instead.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { veraSeekPreviewCopies } from "../../playback/seek-preview.js";
import vm from "node:vm";
import { veraAudioCopies, veraAudioKey, veraAudioLacking, veraAudioLanguages, veraAudioSwitch } from "../../playback/borrow-audio.js";
import { createStreamPicker } from "../../picker/index.js";
import { adultCtx } from "../adult-globals.mjs";

const plugin = readFileSync(new URL("../../../dxbi.plugin.js", import.meta.url), "utf8");
let n = 0;
const copy = (langs, more = {}, st = {}) => {
  const id = `s${++n}`;
  return {
    st: { url: `https://cdn.example/${id}.mkv`, deepLinks: { player: `#/player/${id}/a/b/series/tt1/tt1:1:1` }, ...st },
    torrent: false, ...(more.torrent ? { torrent: true } : {}),
    d: { langs, res: 1080, rate: 6, source: "WEB", instant: true, pending: false, lesser: false, ...more },
  };
};
const link = (x) => x.st.deepLinks.player;
const opts = (playing, more = {}) => ({ playing: link(playing), torrents: false, desired: ["English"], allowed: () => true, ...more });

describe("What the Audio menu lists", () => {
  test("languages of other copies, the viewer's first; the playing copy's own name says nothing", () => {
    const now = copy(["English", "Polish"]);
    const list = veraAudioLanguages([now, copy(["Spanish", "English"]), copy(["French"]), copy(["Spanish (Latino)"])], opts(now, { desired: ["Spanish"] }));
    assert.deepEqual(list, [
      { name: "Spanish", code: "spa", region: "" }, { name: "Spanish (Latino)", code: "spa", region: "latin" },
      { name: "English", code: "eng", region: "" }, { name: "French", code: "fra", region: "" },
    ]);
  });

  test("a name that says no language, or only that there are several, is nothing to offer", () => {
    const now = copy(["English"]);
    assert.deepEqual(veraAudioLanguages([now, copy(["Multi audio"]), copy(["Dual audio"]), copy(["Not listed (usually English)"])], opts(now)), []);
  });

  test("never from a copy that isn't ready, was filmed in a cinema, is a clip, is of another title, or isn't allowed", () => {
    const now = copy(["English"]);
    const adult = copy(["Hindi"]);
    const list = [now, copy(["Spanish"], { pending: true }), copy(["French"], { source: "CAM" }), copy(["German"], { clip: true }),
      copy(["Italian"], { offTitle: true }), copy(["Russian"], { torrent: true }), adult];
    const o = opts(now, { allowed: (x) => x !== adult });
    assert.deepEqual(veraAudioLanguages(list, o), []);
    for (const name of ["Spanish", "French", "German", "Italian", "Russian", "Hindi"]) {
      assert.deepEqual(veraAudioCopies(list, name, o), [], name);
      assert.equal(veraAudioSwitch(list, name, { ...o, choose: (l) => ({ item: l[0] }) }), null, name);
    }
  });
});

describe("Whose sound is tried", () => {
  test("the same kind of release first, then a middling size, at most four", () => {
    const now = copy(["English"]);
    const bluray = copy(["Spanish"], { source: "BluRay" }), big = copy(["Spanish"], { rate: 40, res: 2160 });
    const tiny = copy(["Spanish"], { rate: 0.7 }), good = copy(["Spanish"], { rate: 5 }), more = copy(["Spanish"], { rate: 9 });
    const urls = veraAudioCopies([now, bluray, big, tiny, more, good], "Spanish", opts(now)).map((x) => x.url);
    assert.deepEqual(urls, [good, more, big, tiny].map((x) => x.st.url));
  });

  test("a copy the list doesn't say is ready isn't opened, unless it says so of none", () => {
    const now = copy(["English"]), ready = copy(["Spanish"]), unsaid = copy(["Spanish"], { instant: false });
    assert.deepEqual(veraAudioCopies([now, unsaid, ready], "Spanish", opts(now)).map((x) => x.url), [ready.st.url]);
    assert.deepEqual(veraAudioCopies([now, unsaid], "Spanish", opts(now)), []);
    const plainNow = copy(["English"], { instant: false });
    assert.deepEqual(veraAudioCopies([plainNow, unsaid], "Spanish", opts(plainNow)).map((x) => x.url), [unsaid.st.url]);
  });

  test("a torrent or HLS copy can be switched to, never read from", () => {
    const now = copy(["English"]);
    const torrent = copy(["Spanish"], { torrent: true }, { url: undefined, infoHash: "a" });
    const hls = copy(["Spanish"], {}, { url: "https://cdn.example/x.m3u8?a=1" });
    const o = opts(now, { torrents: true });
    assert.deepEqual(veraAudioCopies([now, torrent, hls], "Spanish", o), []);
    assert.equal(veraAudioSwitch([now, torrent], "Spanish", { ...o, choose: (l) => ({ item: l[0] }) }), torrent);
  });

  test("an addon's headers for its link go with it", () => {
    const now = copy(["English"]);
    const asks = copy(["Spanish"], {}, { behaviorHints: { proxyHeaders: { request: { Referer: "https://a.example/", X: 1, Y: null } } } });
    assert.deepEqual(veraAudioCopies([now, asks], "Spanish", opts(now))[0].headers, { Referer: "https://a.example/", X: "1" });
  });

  test("switching keeps the quality when a copy in it speaks the language", () => {
    const now = copy(["English"]);
    const uhd = copy(["Spanish"], { res: 2160 }), same = copy(["Spanish"]);
    const o = { ...opts(now), choose: (l) => ({ item: l[0] }) };
    assert.equal(veraAudioSwitch([now, uhd, same], "Spanish", o), same);
    assert.equal(veraAudioSwitch([now, uhd], "Spanish", o), uhd);
  });

  test("never to one that was opened and doesn't have the language, whatever its name says", () => {
    const now = copy(["English"]), says = copy(["Spanish"]), other = copy(["Spanish"]);
    const twin = copy(["Spanish"]);
    const dedupe = (x) => (x === says || x === twin ? "one file" : "");
    const pick = (...list) => veraAudioSwitch(list, "Spanish", { ...opts(now), choose: (l) => ({ item: l[0] }), lacking: veraAudioLacking(list, [says.st.url], dedupe) });
    assert.equal(pick(now, says, other), other);
    assert.equal(pick(now, says), null);
    assert.equal(pick(now, says, twin), null, "the same file from another addon");
    assert.equal(pick(now, twin, says, other), other);
  });
});

describe("The page's answers to the player", () => {
  const between = (a, b) => { const i = plugin.indexOf(a); const j = plugin.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return plugin.slice(i, j); };
  const META = { id: "tt1", type: "series", name: "Show", videos: [{ id: "tt1:1:1" }] };
  function harness(items, { open = null, shown = true } = {}) {
    const picker = createStreamPicker({ settings: { veraMaxRate: "0", veraStreamHide: "", veraStreamPrefer: "" }, win: { matchMedia: () => ({ matches: true }) } });
    const state = open || { selected: { metaPath: { type: "series", id: "tt1" }, streamPath: { id: "tt1:1:1" } }, metaItem: { content: { type: "Ready", content: META } }, streams: [{ content: { type: "Ready" } }] };
    const loads = [], hidden = new Set();
    const ctx = {
      ...adultCtx(), IN_TV: false, settings: { quickPlayQuality: "2160", quickPlayFallback: "best" },
      window: { __dxbi: { veraViewer: () => "v1" } }, location: { hash: "" }, quickPlay: {},
      veraPick: picker.veraPick, veraDesiredLangs: () => ["English"], veraAudioCopies, veraAudioKey, veraAudioLacking, veraAudioLanguages, veraAudioSwitch, veraSeekPreviewCopies,
      veraStreamPicker: { prepareStreams: () => items }, veraStreamRules: { keep: (l) => l.filter((x) => !hidden.has(x)) },
      core: () => ({
        getState: async (f) => (f === "meta_details" ? state : null),
        dispatch: async (a) => { loads.push(a.args.args); state.selected = { metaPath: a.args.args.metaPath, streamPath: a.args.args.streamPath }; state.metaItem = { content: { type: "Ready", content: META } }; state.streams = [{ content: { type: "Ready" } }]; },
      }),
      setTimeout, Date, Promise, Array, Object, String, Number, Set, Map,
    };
    ctx.phoneStreams = shown ? { videoId: "tt1:1:1", items, state, options: { torrents: false, limit: 2160, desiredLangs: ["English"] } } : null;
    vm.createContext(ctx);
    const src = between("      async veraAudioList(", "      // Playing one of those: like Just press Play");
    return { phone: vm.runInContext(`({${src}})`, ctx), loads, hidden, ctx };
  }
  const what = (now) => ({ type: "series", metaId: "tt1", videoId: "tt1:1:1", hash: link(now) });
  const plain = (x) => JSON.parse(JSON.stringify(x));

  test("the title page's list answers at once, and a picked language gets copies and a link", async () => {
    const now = copy(["English"]), es = copy(["Spanish"]);
    const h = harness([now, es]);
    assert.deepEqual(plain(await h.phone.veraAudioElsewhere(what(now))), [{ name: "Spanish", code: "spa", region: "" }]);
    assert.deepEqual(plain(await h.phone.veraAudioFrom(what(now), "Spanish")), { copies: [{ url: es.st.url, headers: {} }], link: link(es) });
    assert.equal(h.ctx.quickPlay.veraAudioWish.name, "Spanish");
    assert.equal(h.loads.length, 0);
  });

  test("started from Continue watching: the page looks the streams up, once", async () => {
    const now = copy(["English"]), es = copy(["Spanish"]);
    const h = harness([now, es], { open: { selected: null, streams: [] }, shown: false });
    assert.equal((await h.phone.veraAudioElsewhere(what(now))).length, 1);
    assert.equal((await h.phone.veraAudioFrom(what(now), "Spanish")).copies.length, 1);
    assert.equal(h.loads.length, 1);
    assert.equal(h.loads[0].streamPath.id, "tt1:1:1");
    // (marked Wrong video since: never handed out, though the list is an older one)
    h.hidden.add(es).add(now);
    assert.deepEqual(plain(await h.phone.veraAudioElsewhere(what(now))), []);
    assert.deepEqual(plain(await h.phone.veraAudioFrom(what(now), "Spanish")), { copies: [], link: "" });
    assert.equal(h.loads.length, 1);
  });

  test("got ready before it's asked for: only from a list that's there, only what says it's ready, and nothing is remembered", async () => {
    const now = copy(["English"]), ready = copy(["Spanish"]), unsaid = copy(["Spanish"], { instant: false });
    const early = { ...what(now), early: true };
    const h = harness([now, unsaid, ready]);
    assert.deepEqual(plain(await h.phone.veraAudioElsewhere(early)), [{ name: "Spanish", code: "spa", region: "" }]);
    assert.deepEqual(plain(await h.phone.veraAudioFrom(early, "Spanish")), { copies: [{ url: ready.st.url, headers: {} }], link: "" });
    assert.equal(h.ctx.quickPlay.veraAudioWish, undefined);
    const plainNow = copy(["English"], { instant: false });
    const none = harness([plainNow, unsaid]);
    assert.deepEqual(plain(await none.phone.veraAudioFrom({ ...what(plainNow), early: true }, "Spanish")), { copies: [], link: "" });
    assert.equal(plain(await none.phone.veraAudioFrom(what(plainNow), "Spanish")).copies.length, 1, "asked for, it's opened");
    const away = harness([now, ready], { open: { selected: null, streams: [] }, shown: false });
    assert.equal(await away.phone.veraAudioElsewhere(early), null);
    assert.equal(away.loads.length, 0);
  });

  test("another title's page that's open isn't loaded over", async () => {
    const now = copy(["English"]);
    const h = harness([now], { open: { selected: { metaPath: { id: "tt2", type: "movie" } }, streams: [] }, shown: false });
    assert.equal(await h.phone.veraAudioElsewhere(what(now)), null, "nothing was looked in, which isn't the same as finding none");
    assert.equal(h.loads.length, 0);
  });

  test("the pictures over the seek bar: small copies, whether the title is marked 18+ by now, and null while there's no list", async () => {
    const now = copy(["English"]), small = copy(["English"], {}, { url: "https://cdn.example/small.mkv" });
    Object.assign(small.d, { res: 480, rate: 1.2, instant: true });
    const h = harness([now, small]);
    const said = plain(await h.phone.veraSeekPreviewCopies(what(now)));
    assert.deepEqual(said.copies.map((c) => c.url), ["https://cdn.example/small.mkv"]);
    assert.equal(said.adult, false);
    h.ctx.phoneStreams.state.metaItem.content.content = { ...META, genres: ["Adult"] };
    h.ctx.veraItemAdultVerdict = () => "allow";
    assert.equal((await h.phone.veraSeekPreviewCopies(what(now))).adult, true);
    const other = harness([now], { open: { selected: { metaPath: { id: "tt2", type: "movie" } }, streams: [] }, shown: false });
    assert.equal(await other.phone.veraSeekPreviewCopies(what(now)), null);
  });

  test("18+ turned off between the list and the tap: nothing is handed out", async () => {
    const now = copy(["English"]), es = copy(["Spanish"]);
    const h = harness([now, es]);
    assert.equal((await h.phone.veraAudioElsewhere(what(now))).length, 1);
    h.ctx.veraItemAdultVerdict = () => "deny";
    assert.deepEqual(plain(await h.phone.veraAudioFrom(what(now), "Spanish")), { copies: [], link: "" });
  });
});
