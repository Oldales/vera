// REV 146 (vera/proofs/PickerSpec.lean Section 6): a film's trailer, sample or extra is not the film. Its name (TLR,
// TSR, promo…) drops it as "trailer" always did; a believable stated rate that makes it run under a quarter of the
// film, or a size too small for its resolution over the whole film, makes it a clip: never Play's pick while a real
// copy is listed, behind every real copy in Best match, still in the Streams list. The Odyssey (2026) is the case.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { veraOnlyThisEpisode } from "../../picker/normalize.js";
import { repoRoot } from "../repo.mjs";

const read = (p) => readFileSync(join(repoRoot, p), "utf8").replace(/\r\n/g, "\n");
const plugin = read("dxbi.plugin.js");
const lean = read("vera/proofs/PickerSpec.lean");
const spec = JSON.parse(read("vera/test/fixtures/picker-target.json"));
const odyssey = JSON.parse(read("vera/test/fixtures/odyssey-2026.json"));
const part = (from, to) => {
  const a = plugin.indexOf(from), b = plugin.indexOf(to, a);
  assert.ok(a > 0 && b > a, `plugin block ${from.trim()}`);
  return plugin.slice(a, b);
};
const picker = ({ maxRate = "15", hdr = true, limit = "0" } = {}) => vm.runInNewContext(
  `${part("  const FLAG_LANG = {", "  const streamTools = {")}\n({ describeStream, veraPick, veraClipOf, veraRuntimeSec })`, {
    settings: { veraMaxRate: maxRate, veraHdrScreen: "auto", veraAdaptiveRate: false, quickPlayQuality: limit, veraTargetRes: "0", veraStreamPrefer: "", veraStreamHide: "" },
    window: { matchMedia: () => ({ matches: hdr }) },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    store: { get: () => ({}), set() {} }, viewers: { key: (k) => k, current: () => ({ id: "v" }) }, log() {},
  });
const P = picker();
const rt = P.veraRuntimeSec({ runtime: odyssey.runtime, type: "movie" }, null, "movie");
const describe1 = (p, st, extra = rt) => p.describeStream(String(st.name || ""), `${st.name || ""}\n${st.description || ""}`, { filename: st.behaviorHints.filename, ...extra });
const items = (p, extra) => odyssey.streams.map((st) => ({ st, torrent: false, addon: "Aggregator", hint: { filename: st.behaviorHints.filename }, d: describe1(p, st, extra) }));
const isTrailer = (x) => /TLR/.test(x.st.behaviorHints.filename);

describe("REV 146: a film's clips (PickerSpec.lean Section 6)", () => {
  test("the proofs it rests on", () => {
    for (const name of ["full_length_never_clip", "unknown_size_never_clip", "clip_only_for_films", "clip_needs_known_runtime",
      "odyssey_trailers_are_clips", "odyssey_films_are_not_clips", "understated_rate_never_clip", "clip_unusable",
      "stages_all_usable", "clip_never_played_with_a_real_copy", "real_copy_beats_clip", "film_ai_never_empties", "film_ai_keeps_the_rest", "film_ai_within"]) {
      assert.match(lean, new RegExp(`theorem ${name}\\b`));
    }
  });

  test("veraClipOf = Lean's clipOf on every case of the grid, boundaries included", () => {
    assert.ok(spec.clips.length >= 7000 && spec.clips.some((c) => c.clip) && spec.clips.some((c) => !c.clip));
    for (const c of spec.clips) {
      assert.equal(P.veraClipOf(c.film, c.runtimeKnown, c.res, c.sizeMB, c.stated, c.runtime), c.clip, JSON.stringify(c));
    }
  });

  test("a film's runtime is its own: veraRuntimeSec marks films, never a series' episodes", () => {
    assert.equal(rt.runtimeSec, 173 * 60);
    assert.equal(rt.runtimeKnown, true);
    assert.equal(rt.film, true);
    assert.equal(P.veraRuntimeSec({ runtime: "45 min" }, null, "series").film, undefined);
  });

  test("The Odyssey: exactly its three trailers are clips, with their stated rates kept", () => {
    const list = items(P);
    const clips = list.filter((x) => x.d.clip);
    assert.equal(clips.length, 3);
    assert.ok(clips.every(isTrailer));
    assert.deepEqual(clips.map((x) => x.d.rate).sort((a, b) => a - b), [40.5, 45.5, 68.7]);
    assert.equal(list.length, 60);
  });

  test("…and no setting makes Play or Best match pick one (it was Best match's pick on a screen without HDR)", () => {
    for (const hdr of [true, false]) for (const maxRate of ["0", "15", "25", "5"]) for (const limit of ["0", "1080", "2160"]) {
      const p = picker({ maxRate, hdr, limit });
      const list = items(p);
      const opts = { limit: limit === "0" ? Infinity : +limit, fallback: "best", torrents: true, desiredLangs: ["English"] };
      const r = p.veraPick.choose(list, null, opts);
      const at = `HDR ${hdr}, Biggest ${maxRate}, limit ${limit}`;
      assert.ok(r && !r.item.d.clip, at);
      const order = p.veraPick.order(list, p.veraPick.rankOpts(opts));
      assert.ok(order.slice(-3).every((x) => x.d.clip), `${at}: the clips last in Best match`);
    }
  });

  test("a clip is Play's only when nothing else is usable; whyAhead says \"clip\"", () => {
    const list = items(P);
    const trailer = list.find(isTrailer), film = list.find((x) => !x.d.clip && x.d.res === 2160);
    assert.equal(P.veraPick.whyAhead(film, trailer, {}), "clip");
    assert.equal(P.veraPick.choose([trailer], null, { limit: Infinity, fallback: "best", torrents: true }), null, "the list opens");
  });

  test("not a film, or no runtime: nothing is a clip (episodes vary in length)", () => {
    const series = items(P, { runtimeSec: 173 * 60, runtimeKnown: true });
    assert.equal(series.filter((x) => x.d.clip).length, 0);
    const unknown = items(P, P.veraRuntimeSec({}, null, "movie"));
    assert.equal(unknown.filter((x) => x.d.clip).length, 0);
  });

  test("every place Vera judges a stream usable treats a clip as it does a CAM (via isUsableStream)", () => {
    assert.match(plugin, /function isUsableStream\(x, torrents = true, opts = null\)[\s\S]{0,260}return d\.source !== "CAM" && !d\.pending && !d\.clip;/);
    const cam = plugin.match(/\.source !== "CAM" && ![\w.]+\.pending(?: && ![\w.]+\.clip)?/g) || [];
    assert.ok(cam.length >= 1);
    assert.ok(cam.every((m) => /\.clip$/.test(m)), cam.filter((m) => !/\.clip$/.test(m)).join("\n"));
    const calls = plugin.match(/\bisUsableStream\(/g) || [];
    assert.ok(calls.length >= 8, `expected unified isUsableStream call sites, got ${calls.length}`);
  });

  test("the phone's list marks a clip, and the problem log keeps \"why clip\"", () => {
    const models = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/Models.kt");
    const ticket = read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/StreamTicket.kt");
    assert.match(models, /clip = o\.optBoolean\("clip"\)/);
    assert.match(ticket, /"Clip"\.takeIf \{ clip \}\?\.let \{ it to look\.bad \}/);
    const log = vm.runInNewContext(read("vera/sync/log-redact.js") + "\n({ veraLogText })", { TextDecoder, atob });
    assert.equal(log.veraLogText("player", "pick", { pickHow: "best", pickReason: "clip", res: 2160 }), "Picked stream | how best | why clip | 2160p");
  });
});

describe("REV 146: a trailer's short names (normalize.js junkRe)", () => {
  const film = (name) => ({ metaItem: { content: { type: "Ready", content: { name, type: "movie", releaseInfo: "2026" } } } });
  const keep = (names, title = "The Odyssey") => {
    const list = names.map((filename) => ({ st: { behaviorHints: { filename } } }));
    veraOnlyThisEpisode(list, film(title), { videoId: "tt33764258", type: "movie" });
    return list.map((x) => x.st.behaviorHints.filename);
  };

  test("The Odyssey's trailers go, its films stay", () => {
    const names = odyssey.streams.map((s) => s.behaviorHints.filename);
    const kept = keep(names);
    assert.equal(kept.filter((n) => /TLR/.test(n)).length, 0);
    assert.equal(kept.length, names.length - 3);
  });

  test("TLR, TSR, trailer2, teaser3, promo, sneak peek, TV spot; a word of the title itself never counts", () => {
    assert.deepEqual(keep(["Film.2026.TSR-1.2160p.mkv", "Film_TRAILER2_4K.mkv", "Film.2026.Teaser3.mkv", "Film.2026.Promo.1080p.mkv",
      "Film.2026.Sneak.Peek.mkv", "Film.2026.TV.Spot.mkv", "Film.2026.1080p.WEB-DL.mkv"], "Film"), ["Film.2026.1080p.WEB-DL.mkv"]);
    assert.deepEqual(keep(["The.Promo.2026.1080p.WEB-DL.mkv"], "The Promo"), ["The.Promo.2026.1080p.WEB-DL.mkv"]);
    assert.deepEqual(keep(["Film.2026.1080p.BluRay.x264-TLRS.mkv", "Film.2026.Settlers.1080p.mkv"], "Film"),
      ["Film.2026.1080p.BluRay.x264-TLRS.mkv", "Film.2026.Settlers.1080p.mkv"], "a group or word that only contains the letters");
  });
});
