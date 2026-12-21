// Series merge (REV 205): streams asked with a split series' own episode id for the merged show's episode. The plugin
// rewrites every listed link to the show's episode and keeps the list under that id, so the player saves the show's
// own video_id and the player's lookups by its video id (Quality, the retry order, traits, rates, the spares) find it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { adultCtx } from "../adult-globals.mjs";

const plugin = readFileSync(new URL("../../../dxbi.plugin.js", import.meta.url), "utf8");

function between(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `missing source block: ${start}`);
  return source.slice(from, to);
}

const SHOW = "tt0106064";
const SPLIT_EP = "tt0175059:1:1";
const SHOW_EP = "tt0106064:7:1";
const enc = encodeURIComponent;
const link = (video, stream, tail = "") =>
  `#/player/${stream}/${enc("https://a.example/manifest.json")}/${enc("https://v3-cinemeta.strem.io/manifest.json")}/series/${SHOW}/${enc(video)}${tail}`;

function harness(lib = async () => []) {
  const streamsBlock = between(plugin, "      async streams(field = ", "      // Vera: a Play called off");
  const sideBlock = between(plugin, "    veraQuickPlayNext: async (videoId, expectedHash", "    veraPlayNote:");
  const traitsBlock = between(plugin, "    veraStreamTraits: (videoId, links) => {", "    veraTraitsOfLabel:");
  const state = {
    selected: { metaPath: { id: SHOW, type: "series" }, streamPath: { id: SPLIT_EP } },
    libraryItem: { state: { video_id: SHOW_EP, timeOffset: 0, duration: 0 } },
    metaItem: { content: { type: "Ready", content: { id: SHOW, type: "series", name: "Power Rangers", videos: [{ id: SHOW_EP }] } } },
    streams: [],
  };
  const fresh = () => [
    { st: { deepLinks: { player: link(SPLIT_EP, "s1") } }, addon: "A", d: { res: 1080, rate: 8, veraTraits: ["x265"] } },
    { st: { deepLinks: { player: link(SPLIT_EP, "s2", "?x=1") } }, addon: "A", d: { res: 720, rate: 4, veraTraits: [] } },
    // (another episode's link is left as it is)
    { st: { deepLinks: { player: link("tt0175059:1:2", "s3") } }, addon: "A", d: { res: 480, rate: 2, veraTraits: [] } },
  ];
  const quickPlay = { memory: () => null, label: (d) => `${d.res}p`, play() {}, next: () => "next stream", spares: [] };
  const ctx = {
    ...adultCtx(),
    IN_TV: false,
    settings: { quickPlay: false, quickPlayQuality: "1080", quickPlayFallback: "next" },
    window: { __dxbi: { veraViewer: () => "B" }, __dxbiTv: { playCalledOff: () => false } },
    location: { hash: `#/detail/series/${SHOW}` },
    core: () => ({ getState: async (f) => (f === "meta_details" ? state : null) }),
    veraStreamPicker: {
      captureOrigin: () => ({}),
      prepareStreams: ({ videoId }) => { assert.equal(videoId, SPLIT_EP, "the core's own list is read by the asked id"); return fresh(); },
      selectStreams: ({ items, videoId }) => {
        ctx.selectedFor = videoId;
        return { choice: { item: items[0], how: "best" }, options: { limit: 1080, torrents: false }, ordered: items, spares: [], cap: 0, target: null, canQuickStart: false };
      },
      probeAhead() {},
    },
    veraPick: {
      limit: () => 1080, trace() {}, rank: () => 1, order: (p) => p, playable: () => true,
      choose: (list) => (list.length ? { item: list[0] } : null), spares: (pool, item) => pool.filter((x) => x !== item),
    },
    isUsableStream: () => true,
    veraStreamRules: { fileName: () => "", withWrong: () => null, blockedFiles: () => [], hidden: () => false, preferred: () => false },
    veraLast: { healthyPool: (p) => p, isFailedRoute: () => false, playing() {}, again() {} },
    quickPlay,
    log() {},
    __lib: lib,
  };
  const api = vm.runInNewContext(
    `let phoneStreams = null; const phone = ({ ${streamsBlock} libraryStreams: (s, i) => __lib(s, i) }); const side = ({ ${sideBlock} ${traitsBlock} }); ({ phone, side })`,
    ctx,
  );
  return { ...api, ctx, quickPlay };
}

test("a split fallback's streams are listed, kept and looked up as the merged show's episode", async () => {
  const { phone, side, ctx, quickPlay } = harness();
  const res = await phone.streams("meta_details", { alias: { id: SHOW, from: SPLIT_EP, to: SHOW_EP } });
  assert.equal(res.videoId, SHOW_EP);
  assert.equal(ctx.selectedFor, SHOW_EP, "the pick reads failed routes and memory under the show's episode");
  assert.deepEqual([...res.items.map((x) => x.play)], [link(SHOW_EP, "s1"), link(SHOW_EP, "s2", "?x=1"), link("tt0175059:1:2", "s3")]);
  // the player's video id is the show's episode: every lookup finds the list
  const order = [...side.veraStreamOrder(SHOW_EP)];
  assert.deepEqual(order, [link(SHOW_EP, "s1"), link(SHOW_EP, "s2", "?x=1"), link("tt0175059:1:2", "s3")]);
  assert.equal(side.veraStreamChoices(SHOW_EP, link(SHOW_EP, "s1")).find((c) => c.current).link, link(SHOW_EP, "s1"));
  assert.deepEqual([...side.veraStreamTraits(SHOW_EP)[link(SHOW_EP, "s1")]], ["x265"]);
  assert.equal(side.veraStreamRates(SHOW_EP)[link(SHOW_EP, "s2")], 4);
  assert.deepEqual([...side.veraStreamOrder(SPLIT_EP)], [], "the split's own id is no longer this list's");
  // Play: the link and the spares' video id are the show's episode, so the player's retry is handed the next one
  const played = await phone.play(0, true, { play: link(SHOW_EP, "s1") });
  assert.equal(played, link(SHOW_EP, "s1"));
  assert.equal(quickPlay.veraSparesVideoId, SHOW_EP);
  assert.equal(await side.veraQuickPlayNext(SHOW_EP, null, { replaceWith: "x" }), "next stream");
});

test("no alias, or one for another episode or show: the list is the core's as it is", async () => {
  for (const alias of [undefined, { id: SHOW, from: "tt0175059:1:9", to: SHOW_EP }, { id: "tt1", from: SPLIT_EP, to: SHOW_EP }]) {
    const { phone, side } = harness();
    const res = await phone.streams("meta_details", { alias });
    assert.equal(res.videoId, SPLIT_EP);
    assert.equal(res.items[0].play, link(SPLIT_EP, "s1"));
    assert.equal(side.veraStreamOrder(SPLIT_EP).length, 3);
    assert.deepEqual([...side.veraStreamOrder(SHOW_EP)], []);
  }
});

test("a split fallback finds a library addon's file for the show's episode (REV 206)", async () => {
  const asked = [];
  // (as dx.bi's libraryStreams: the selected episode is looked up in the title's own meta, else no files)
  const lib = async (st, items) => {
    asked.push(st.selected.streamPath.id);
    const meta = st.metaItem.content.content;
    if (!meta.videos.some((v) => v.id === st.selected.streamPath.id)) return [];
    return [{ index: items.length, play: "", addon: "Lib", filename: "PR S07E01.mkv", label: "S07E01 · Library file", library: { fileId: "f1" } }];
  };
  const { phone } = harness(lib);
  const res = await phone.streams("meta_details", { alias: { id: SHOW, from: SPLIT_EP, to: SHOW_EP } });
  assert.deepEqual(asked, [SHOW_EP], "the library is asked for the show's episode, the one the show's meta lists");
  const file = res.items.find((x) => x.filename === "PR S07E01.mkv");
  assert.ok(file, "the library file is listed");
  assert.equal(file.library, undefined, "its file list stays in the plugin");
  // without an alias the core's own episode is asked, as before
  const plain = [];
  const { phone: p2 } = harness(async (st) => { plain.push(st.selected.streamPath.id); return []; });
  await p2.streams("meta_details", {});
  assert.deepEqual(plain, [SPLIT_EP]);
});
