// Dolby Vision in the picker (vera/proofs/PickerSpec.lean Section 10): what its name says besides that, and which of them a
// device's profiles let through. The whole table is the Lean file's own (`dolbyVision` in picker-target.json).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { createStreamPicker, veraExtra } from "../../picker/core.js";
import { repoRoot } from "../repo.mjs";

const read = (p) => readFileSync(join(repoRoot, p), "utf8").replace(/\r\n/g, "\n");
const table = JSON.parse(read("vera/test/fixtures/picker-target.json")).dolbyVision;
const lean = read("vera/proofs/PickerSpec.lean");
const plugin = read("dxbi.plugin.js");

const pick = (veraDecoders) => createStreamPicker({
  settings: { veraMaxRate: "0", veraHdrScreen: "yes" },
  win: { matchMedia: () => ({ matches: true }), __dxbiTv: veraDecoders === undefined ? undefined : { deviceInfo: () => ({ phone: true, device: "Phone", ...(veraDecoders ? { veraDecoders } : {}) }) } },
}).veraPick;
const has = (dv5, dv7, dv8, more = {}) => ({ dv: dv5 || dv7 || dv8, dv5, dv7, dv8, hevc4k10: true, av1: true, vc1: true, mpeg2: true, ...more });
const NONE = has(false, false, false);

// The plugin's own describeStream, on made-up names
const { describeStream } = (() => {
  const a = plugin.indexOf("  const FLAG_LANG = {"), b = plugin.indexOf("  const streamTools = {", a);
  assert.ok(a > 0 && b > a);
  return vm.runInNewContext(`${plugin.slice(a, b)}\n({ describeStream })`, {
    settings: {}, window: {}, localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, store: { get: () => ({}), set() {} }, viewers: { key: (k) => k, current: () => null }, log() {},
  });
})();
const stream = (file, card = file) => ({ d: describeStream("Addon", `Addon\n${card}`, { filename: file }), hint: { filename: file }, st: { url: `https://cdn.example/${file}` } });
const DV = "Film.2020.2160p.WEB-DL.DV.H.265-AAA.mkv";
const DVHDR = "Film.2020.2160p.WEB-DL.DV.HDR.H.265-AAA.mkv";
const REMUX = "Film.2020.2160p.UHD.BluRay.REMUX.DV.HEVC.TrueHD.7.1-AAA.mkv";
const HDR = "Film.2020.2160p.WEB-DL.HDR.H.265-AAA.mkv";

describe("Dolby Vision (PickerSpec.lean Section 10)", () => {
  test("the proofs it rests on", () => {
    for (const name of ["dv_allowed_iff_shown", "dv_without_profiles_as_before", "dv_never_first_on_a_tv", "dv_on_a_device_without",
      "dv_alone_needs_p5", "dv_plain_picture_needs_hevc", "dv_more_is_no_less", "no_p7_decoder_falls_back", "p7_decoder_kept"]) {
      assert.match(lean, new RegExp(`theorem ${name}\\b`));
    }
  });

  test("decodes = Lean's decodesDv, on every device and name", () => {
    assert.equal(table.length, 8 * 9 * 8);
    for (const c of table) {
      const [dv5, dv7, dv8] = c.profiles || [];
      const p = pick({ dv: c.dv, hevc4k10: c.hevc4k10, ...(c.profiles ? { dv5, dv7, dv8 } : {}) });
      const d = { dv: true, hdr: true, res: c.uhd ? 2160 : 1080, nameSaysHdr: c.hdr, nameSaysRemux: c.remux };
      assert.equal(p.withCasting(c.casting, () => p.decodes(d)), c.ok, JSON.stringify(c));
    }
  });

  test("a device without Dolby Vision: DV with HDR and a DV remux, never DV alone", () => {
    const p = pick(NONE), ok = (f) => p.decodes(stream(f).d);
    assert.deepEqual([DV, DVHDR, REMUX, HDR].map(ok), [false, true, true, true]);
    assert.deepEqual([DV, DVHDR, REMUX, HDR].map((f) => pick(has(false, false, false, { hevc4k10: false })).decodes(stream(f).d)), [false, false, false, false]);
    assert.equal(pick(has(false, false, false, { hevc4k10: false })).decodes(stream("Film.2020.1080p.WEB-DL.DV.HDR.H.265-AAA.mkv").d), true, "only 4K needs a decoder for 4K");
  });

  test("an older app, one that can't tell, the computer and the iPhone answer as before", () => {
    const all = [DV, DVHDR, REMUX, HDR].map((f) => stream(f).d);
    for (const more of [{}, { dv5: false }, { dv5: false, dv7: false }]) {
      assert.deepEqual(all.map((d) => pick({ dv: false, hevc4k10: true, ...more }).decodes(d)), [false, false, false, true]);
      assert.deepEqual(all.map((d) => pick({ dv: true, hevc4k10: true, ...more }).decodes(d)), [true, true, true, true]);
    }
    for (const none of [undefined, null, {}]) assert.deepEqual(all.map((d) => pick(none).decodes(d)), [true, true, true, true]);
  });

  test("a list for a TV: what this phone shows, plain picture or Dolby Vision, isn't what the TV shows", () => {
    for (const phone of [NONE, has(true, true, true), undefined]) {
      const q = pick(phone);
      assert.deepEqual([DV, DVHDR, REMUX, HDR].map((f) => q.withCasting(true, () => q.decodes(stream(f).d))), [false, false, false, true]);
    }
    const p = pick(NONE);
    assert.equal(p.decodes(stream(REMUX).d), true, "and only that list");
  });

  test("a plain HDR copy still comes first, and Dolby Vision alone last", () => {
    const p = pick(NONE), list = [DV, REMUX, DVHDR, HDR].map((f) => stream(f));
    const order = p.order(list, {}).map((x) => x.hint.filename);
    assert.equal(order[0], HDR);
    assert.equal(order.at(-1), DV);
    assert.equal(p.order([stream(DVHDR), stream("Film.2020.1080p.WEB-DL.H.264-AAA.mkv")], {})[0].hint.filename, DVHDR, "4K instead of 1080p");
  });

  test("what a kind that failed here adds up to still counts", () => {
    const p = pick(NONE);
    p.failsHere = () => true;
    assert.equal(p.decodes(stream(REMUX).d), false);
  });

  test("the name says HDR, apart from Dolby Vision", () => {
    const says = (text, filename) => veraExtra(text, 0, "WEB", 2160, filename ? { filename } : null).nameSaysHdr;
    for (const t of ["DV.HDR", "DV HDR10", "DoVi.HDR10+", "DV.HDR10Plus", "DV HDR10P", "DV.HLG", "dv | hdr"]) assert.equal(says(t), true, t);
    for (const t of ["DV", "DoVi", "Dolby Vision", "DV.HDRip", "DV.SDR", ""]) assert.equal(says(t), false, t);
    assert.equal(says("4K DV", DVHDR), true, "a short card, the file's name");
  });

  test("the name says remux", () => {
    const says = (text, filename) => veraExtra(text, 0, "BluRay", 2160, filename ? { filename } : null).nameSaysRemux;
    for (const t of ["BluRay.REMUX.DV", "BDRemux DV", "UHDRemux"]) assert.equal(says(t), true, t);
    for (const t of ["BluRay DV", "WEB-DL", "premux", ""]) assert.equal(says(t), false, t);
    assert.equal(says("4K DV", REMUX), true);
  });

  test("only the file's own name is asked, when it says Dolby Vision", () => {
    const ok = (file, card) => pick(NONE).decodes(stream(file, card).d);
    // (a pack's folder, an addon's badge, who made it, a "no", a DVD: none of them is about this file's picture)
    for (const [file, card] of [
      [DV, `Film.2020.2160p.HDR.DV.Pack/\n${DV}`],
      [DV, `Film.Collection.2160p.REMUX/\n${DV}`],
      [DV, `4K HDR DV WEB-DL\n${DV}`],
      [`Films.2160p.REMUX.HDR/${DV}`],
      [DV.replace("-AAA", "-HDR")], [DV.replace("-AAA", "-REMUX")], [DV.replace("-AAA", "-HLG")],
      [DV.replace("DV.", "DV.Non-HDR.")], [DV.replace("DV.", "DV.NoHDR10.")],
      ["Film.2020.2160p.DVD.Remux.DV.H.265-AAA.mkv"],
    ]) assert.equal(ok(file, card), false, `${file} | ${card}`);
    // (a file that doesn't say it is Dolby Vision itself: then what's said about it counts)
    assert.equal(ok("film-aaa.mkv", "4K DV HDR WEB-DL"), true);
    assert.equal(ok("film-aaa.mkv", "4K DV WEB-DL"), false);
    assert.equal(ok(`Films.2160p/${DVHDR}`), true);
    assert.equal(ok(REMUX, `4K DV\n${REMUX}`), true);
  });

  test("what the lists show and rank by is what it was", () => {
    const d = stream("Film.2160p.BDRemux.DV.HLG.mkv").d;
    assert.deepEqual([d.dv, d.hdr, d.source, d.nameSaysHdr, d.nameSaysRemux], [true, true, "BluRay", true, true]);
    assert.equal(stream("Film.2160p.WEB-DL.HLG.mkv").d.hdr, false);
  });
});
