// Vera's picker inside dx.bi's plugin as built (dx.bi's describeStream and veraPick with Vera's
// changes), on synthetic aggregator-addon streams (fixtures/succession.json) and made-up ones.
//   VERA_BUILD=<dx.bi checkout after vera/patch.mjs> node --test "vera/test/*.test.mjs"
// Without VERA_BUILD these tests are skipped. When the build skipped the picker changes (a WARNING in
// vera-report.txt: dx.bi changed its code), they are skipped too: that build has dx.bi's own picker.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { repoRoot as _veraRepoRoot } from "../repo.mjs";

const root = (process.env.VERA_BUILD || _veraRepoRoot) ? resolve((process.env.VERA_BUILD || _veraRepoRoot)) : null;
const pluginPath = root && join(root, "dxbi.plugin.js");
if (root) assert.ok(existsSync(pluginPath), `VERA_BUILD has no dxbi.plugin.js: ${pluginPath}`);
const source = root ? readFileSync(pluginPath, "utf8") : "";
const skip = !root ? "VERA_BUILD not set" : !source.includes("createStreamPicker") ? "this build has no Vera picker changes (see vera-report.txt)" : false;

// dx.bi's stream parser and picker, and its stream hints, as the build left them
function plugin(settings) {
  const part = (from, to) => {
    const a = source.indexOf(from), b = source.indexOf(to, a);
    assert.ok(a > 0 && b > a, `dx.bi changed its plugin: ${from.trim()} not found`);
    return source.slice(a, b);
  };
  return vm.runInNewContext(`${part("  const FLAG_LANG = {", "  const streamTools = {")}\n${part("    function streamHints(stream) {", "    const local = {")}\n({ describeStream, veraPick, streamHints, NOT_LISTED })`, { settings, window: {} });
}

describe("Vera's picker in the built plugin", { skip }, () => {
  const { describeStream, veraPick, streamHints } = skip ? {} : plugin({ veraMaxRate: "25", veraHdrScreen: "no" });
  const opts = { limit: Infinity, fallback: "best", torrents: true };
  const desc = (s) => describeStream(String(s.name || ""), `${s.name || ""}\n${s.description || ""}`);

  describe("next episode of Succession on an aggregator addon (fixture streams)", () => {
    const data = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "succession.json"), "utf8"));
    const e1 = data.lists["tt7660850:1:1"], e2 = data.lists["tt7660850:1:2"];
    // episode 1 played: the 1080p AMZN WEB-DL by NTb (6.33 GB, DD+)
    const playing = e1.find((s) => /6\.33 GB/.test(s.description) && /DD\+/.test(s.description) && /ᴡᴇʙ-ᴅʟ/.test(s.name));
    const dn = desc(playing);
    // what veraNext.prepare (patch.mjs section 11) remembers of the stream playing now
    const now = { infoHash: null, filename: null, release: playing.behaviorHints.filename, bingeGroup: playing.behaviorHints.bingeGroup, res: dn.res, provider: dn.provider, langs: dn.langs };
    // The aggregator's binge group: addon, resolution, kind and debrid service (it sometimes leaves it out)
    const groupOf = (st, x) => `addon.example.test|${x.res}p|${/ʀᴇᴍᴜx/.test(st.name) ? "REMUX" : /ʙʟᴜʀᴀʏ/.test(st.name) ? "BluRay" : /ᴡᴇʙʀɪᴘ/.test(st.name) ? "WEBRip" : /ᴡᴇʙ-ᴅʟ/.test(st.name) ? "WEB-DL" : "Other"}|debrid`;
    const run = (withGroups, memory, o = {}) => {
      const items = e2.map((st) => {
        const x = desc(st);
        return { st, torrent: false, d: x, hint: streamHints({ ...st, behaviorHints: { ...st.behaviorHints, bingeGroup: withGroups ? groupOf(st, x) : undefined } }) };
      });
      // (REV 144: a 1080p limit, so Best match is 1080p and the memory chooses among the equally good: with none, the
      // 2160p streams come first and a remembered 1080p release gives way, memory_pick_ties_top)
      const c = veraPick.choose(items, memory, { ...opts, limit: o.limit ?? 1080 });
      return { how: c.how, i: e2.indexOf(c.item.st), file: c.item.st.behaviorHints.filename, rate: c.item.d.rate, res: c.item.d.res };
    };

    test("REV 144: with no quality limit, a remembered 1080p release never lowers Best match's 2160p", () => {
      for (const groups of [false, true]) {
        const r = run(groups, now, { limit: Infinity });
        assert.equal(r.res, 2160);
        assert.equal(r.how, "best");
      }
    });
    test("the fixture is the one the cases were written for", () => {
      assert.equal(playing.behaviorHints.filename, "Succession S01E01 1080p AMZN WEB-DL DDP5 1 H 264-NTb.mkv");
      assert.equal(e2.length, 27);
    });
    test("the same release (NTb, AMZN WEB-DL) when the addon gives no binge group", () => {
      const r = run(false, now);
      assert.equal(r.how, "similar");
      assert.equal(veraPick.release(r.file), "ntb|amzn|web");
      assert.ok(r.rate > 0 && r.rate <= 25, `within the limit: ${r.rate}`);
    });
    test("the same release with binge groups too (several releases share one)", () => {
      const r = run(true, now);
      assert.equal(r.how, "similar");
      assert.equal(veraPick.release(r.file), "ntb|amzn|web");
    });
    test("no group in the playing file's name: as before (binge group, else the same kind)", () => {
      // REV 91: clean English NTb (i=3, 6.28 GB) beats Russian-dubbed Fossa.PAL (i=8, 6.33 GB)
      assert.equal(run(true, { ...now, release: null }).i, 3);
      assert.equal(run(false, { ...now, release: null }).i, 3);
    });
    test("a group not listed for this episode: as before", () => {
      assert.equal(run(false, { ...now, release: "Succession S01E01 1080p WEB-DL-NOSUCHGRP.mkv" }).i, 3);
    });
    test("the same group over the limit is never picked", () => {
      const r = run(false, { ...now, release: "Succession.S01E01.1080p.BluRay.REMUX.AVC.DTS-HD.MA.5.1-EPSiLON.mkv", res: 1080 });
      assert.ok(r.rate > 0 && r.rate <= 25, `within the limit: ${r.rate}`);
    });
    test("the same resolution only: a 720p NTb last time takes the 720p NTb under a 720p limit", () => {
      assert.equal(run(false, { ...now, res: 720 }, { limit: 720 }).i, 21);
    });
    test("REV 144: a 720p NTb last time never lowers a 1080p Best match: Best match's own pick", () => {
      const r = run(false, { ...now, res: 720 });
      assert.equal(r.res, 1080);
      assert.equal(r.how, "best");
    });
    test("REV 91: clean smaller 4K WEB-DL (playWEB) beats Russian-dubbed Narwhal and larger Jerboa", () => {
      const hdr = plugin({ veraMaxRate: "25", veraHdrScreen: "yes" });
      const items = e1.map((st) => ({
        st, torrent: false,
        d: hdr.describeStream(String(st.name || ""), `${st.name || ""}\n${st.description || ""}`, { filename: st.behaviorHints.filename, runtimeSec: 3600, runtimeKnown: true }),
        hint: hdr.streamHints(st),
      }));
      const picked = hdr.veraPick.choose(items, null, opts);
      assert.match(picked.item.st.behaviorHints.filename, /-playWEB\.mkv$/);
    });
    test("REV 91: Scraper D mislabeled WEBRip & bogus 3.35 Mbps are corrected via filename + runtime", () => {
      const mf = e1.find((s) => /Scraper D/.test(s.description) && /3\.35/.test(s.description));
      assert.ok(mf, "Scraper D NTb entry in fixture");
      const d = describeStream(String(mf.name || ""), `${mf.name || ""}\n${mf.description || ""}`, { filename: mf.behaviorHints.filename, runtimeSec: 3600, runtimeKnown: true });
      assert.equal(d.source, "WEB");
      assert.equal(d.webRip, false, "AMZN.WEB-DL filename overrides mislabeled WEBRip badge");
      assert.ok(d.rate > 12 && d.rate < 16 && d.rateEst === true, `bogus 3.35 Mbps replaced with ~14.1 Mbps (got ${d.rate})`);
    });
    test("REV 91: spares() deduplicates identical release copies across scrapers", () => {
      const items = e1.map((st) => ({
        st, torrent: false,
        d: describeStream(String(st.name || ""), `${st.name || ""}\n${st.description || ""}`, { filename: st.behaviorHints.filename, runtimeSec: 3600, runtimeKnown: true }),
        hint: streamHints(st),
      }));
      const first = veraPick.choose(items, null, { ...opts, limit: 1080 }).item;
      const sp = veraPick.spares(items, first, { ...opts, limit: 1080 });
      assert.equal(sp.length, 2);
      const keys = [first, ...sp].map((x) => veraPick.dedupeKey(x)).filter(Boolean);
      assert.equal(new Set(keys).size, keys.length, "picked and spares are distinct releases");
    });
  });

  describe("made-up streams", () => {
    const mk = (file, rate, flag, res = "1080p") => {
      const st = { name: `⚡ ${res}`, description: `${file}\n\u{1F4E6} 5 GB · ${rate} Mbps \u{1F50A} ${flag}`, behaviorHints: { filename: file } };
      return { st, torrent: false, d: describeStream(st.name, `${st.name}\n${st.description}`), hint: streamHints(st) };
    };
    const GB = "\u{1F1EC}\u{1F1E7}", RU = "\u{1F1F7}\u{1F1FA}";
    const memEn = { release: "Show S01E01 1080p AMZN WEB-DL DDP5 1 H 264-NTb.mkv", res: 1080, langs: ["English"], provider: "x" };
    const pick = (items, memory, o = opts) => veraPick.choose(items, memory, o);
    test("same group, another service and language: not the same release", () => {
      assert.equal(pick([mk("Show.S01E02.1080p.HMAX.WEB-DL-NTb.mkv", 20, RU), mk("Show.S01E02.1080p.AMZN.WEB-DL-OTHER.mkv", 10, GB)], memEn).item.hint.filename, "Show.S01E02.1080p.AMZN.WEB-DL-OTHER.mkv");
    });
    test("same release only in a language not heard: not taken", () => {
      assert.equal(pick([mk("Show.S01E02.1080p.AMZN.WEB-DL-NTb.mkv", 20, RU), mk("Show.S01E02.1080p.AMZN.WEB-DL-OTHER.mkv", 10, GB)], memEn).item.hint.filename, "Show.S01E02.1080p.AMZN.WEB-DL-OTHER.mkv");
    });
    test("an audio word after the dash is not a group", () => {
      assert.equal(pick([mk("Show.S01E02.1080p-TrueHD.mkv", 20, RU), mk("Show.S01E02.1080p.WEB-DL-OTHER.mkv", 10, GB)], { ...memEn, release: "Show.S01E01.1080p-TrueHD.mkv" }).item.hint.filename, "Show.S01E02.1080p.WEB-DL-OTHER.mkv");
    });
    test("the quality limit holds", () => {
      const r = pick([mk("Show.S01E02.2160p.AMZN.WEB-DL-NTb.mkv", 10, GB, "2160p"), mk("Show.S01E02.720p.AMZN.WEB-DL-OTHER.mkv", 10, GB, "720p")], { ...memEn, release: "Other.S03E01.2160p.AMZN.WEB-DL-NTb.mkv", res: 2160 }, { ...opts, limit: 720 });
      assert.equal(r.item.hint.filename, "Show.S01E02.720p.AMZN.WEB-DL-OTHER.mkv");
    });
    test("the same release is similar; the same file is same (Play waits differently)", () => {
      assert.equal(pick([mk("Show.S01E02.1080p.AMZN.WEB-DL-NTb.mkv", 10, GB)], memEn).how, "similar");
      const r = pick([mk("Show.S01E02.1080p.AMZN.WEB-DL-NTb.mkv", 10, GB), mk("Show.S01E01.1080p.AMZN.WEB-DL-NTb.mkv", 9, GB)], { ...memEn, filename: "Show.S01E01.1080p.AMZN.WEB-DL-NTb.mkv" });
      assert.equal(r.how, "same");
      assert.equal(r.item.hint.filename, "Show.S01E01.1080p.AMZN.WEB-DL-NTb.mkv");
    });
    test("Biggest stream to pick: closest under 25 Mbit/s, ahead of bigger ones", () => {
      const r = pick([mk("A.2160p.WEB-DL-X.mkv", 40, GB, "2160p"), mk("B.1080p.WEB-DL-Y.mkv", 22, GB), mk("C.1080p.WEB-DL-Z.mkv", 8, GB)], null);
      assert.equal(r.item.hint.filename, "B.1080p.WEB-DL-Y.mkv");
    });
    test("small-capital labels are read (aggregator addons)", () => {
      const name = "⚡ FHD\n⌜ʙʟᴜʀᴀʏ⌟";
      const d = describeStream(name, `${name}\n\u{1F4E6} 7.25 GB · 15.8 ᴹᵇᵖˢ`);
      assert.equal(d.source, "BluRay");
      assert.equal(d.rate, 15.8);
    });
  });
});

// Settings -> Streams: Hide streams with / Prefer streams with (vera/picker/core.js, veraStreamRules), in
// the built plugin's veraPick: every pick and its spares follow them
describe("Vera's stream rules in the built plugin", { skip }, () => {
  const data = skip ? null : JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "succession.json"), "utf8"));
  const opts = { limit: Infinity, fallback: "best", torrents: true };
  const pick = (settings, memory = null) => {
    const { describeStream, veraPick, streamHints } = plugin({ veraMaxRate: "25", veraHdrScreen: "no", ...settings });
    const items = data.lists["tt7660850:1:2"].map((st) => ({ st, torrent: false, addon: "Aggregator", d: describeStream(String(st.name || ""), `${st.name || ""}\n${st.description || ""}`), hint: streamHints(st) }));
    const c = veraPick.choose(items, memory, opts);
    return { file: c.item.st.behaviorHints.filename, d: c.item.d, how: c.how, spares: veraPick.spares(items, c.item, opts).map((x) => x.st.behaviorHints.filename), items };
  };
  test("the rules are in the build", () => assert.ok(source.includes("const veraStreamRules = {") && source.includes("items = veraStreamRules.keep(items);")));
  test("no rules: the usual pick", () => assert.ok(pick({}).file));
  test("the smaller copy cannot replace a ranked stream if it exceeds the bitrate cap", () => {
    const { veraPick } = plugin({ veraMaxRate: "30", veraHdrScreen: "no" });
    const copy = (size, rate) => ({
      hint: { filename: "Show.S01E01.1080p.AMZN.WEB-DL.H264-NTb.mkv" },
      d: { size, rate, instant: true, res: 1080, codec: "H264" },
    });
    const fit = copy(8e9, 28);
    assert.equal(veraPick.best([copy(7e9, 32), fit]), fit);
  });
  test("a hidden word is never picked, nor a spare", () => {
    const usual = pick({}).file;
    const group = /-([A-Za-z0-9]+)\.mkv$/.exec(usual)[1];
    const r = pick({ veraStreamHide: group });
    assert.ok(!new RegExp(`-${group}\\.mkv$`).test(r.file), `${r.file} is by ${group}`);
    for (const s of r.spares) assert.ok(!new RegExp(`-${group}\\.mkv$`).test(String(s)), `${s} is by ${group}`);
  });
  test("a preferred word is picked when it's ready", () => {
    const usual = pick({}).file;
    const other = pick({}).items.find((x) => x.d.instant && x.st.behaviorHints.filename && x.st.behaviorHints.filename !== usual && /-([A-Za-z0-9]+)\.mkv$/.test(x.st.behaviorHints.filename) && /-([A-Za-z0-9]+)\.mkv$/.exec(x.st.behaviorHints.filename)[1] !== /-([A-Za-z0-9]+)\.mkv$/.exec(usual)[1]);
    assert.ok(other, "another ready release to prefer");
    const group = /-([A-Za-z0-9]+)\.mkv$/.exec(other.st.behaviorHints.filename)[1];
    const r = pick({ veraStreamPrefer: group });
    assert.ok(new RegExp(`-${group}\\.mkv$`).test(r.file), `${r.file} isn't by ${group}`);
    // (and over the release remembered from last time, which the pick would otherwise keep)
    const usualPick = pick({});
    const usualGroup = /-([A-Za-z0-9]+)\.mkv$/.exec(usual)[1];
    // (episode 1's file of the same release, as section 11 remembers it)
    const remembered = { release: usual.replace(/E02/, "E01"), filename: null, infoHash: null, res: usualPick.d.res, langs: usualPick.d.langs };
    const kept = pick({}, remembered);
    assert.equal(kept.how, "similar", "the remembered release is found");
    assert.ok(new RegExp(`-${usualGroup}\\.mkv$`).test(kept.file), "without a preference the remembered release stays");
    assert.ok(new RegExp(`-${group}\\.mkv$`).test(pick({ veraStreamPrefer: group }, remembered).file), "a preferred one beats it");
  });
  test("a preferred one over Biggest stream to pick isn't picked while one within it is ready", () => {
    const all = pick({}).items;
    const over = all.find((x) => x.d.instant && x.d.rate > 25 && x.st.behaviorHints.filename);
    assert.ok(over, "the fixture has a ready stream over 25 Mbit/s");
    assert.ok(all.some((x) => x.d.instant && x.d.rate > 0 && x.d.rate <= 25), "and one within it");
    const word = /-([A-Za-z0-9]+)\.mkv$/.exec(over.st.behaviorHints.filename)?.[1] || "remux";
    const r = pick({ veraStreamPrefer: word });
    assert.ok(!(r.d.rate > 25), `${r.file} (${r.d.rate} Mbit/s) is over the limit`);
  });
  test("REV 92: adaptive setting is TV/phone-only & local, veraStreamChoices carries res/mbps, veraStreamRates works, and veraLast respects active cap", () => {
    assert.match(source, /key: "veraAdaptiveRate"[^}]+tvOnly: true/);
    assert.match(source, /veraAdaptiveRate: true/);
    const sharedLine = source.match(/const SHARED_SETTINGS = \[[^\]]*\];/)?.[0] || "";
    assert.ok(!sharedLine.includes("veraAdaptiveRate"), "veraAdaptiveRate stays device-local, not synced");
    assert.match(source, /veraStreamChoices: \(videoId, playing\) => \{[\s\S]{0,1800}res: pick\.d\.res \|\| 0,\n\s+mbps: pick\.d\.rate > 0 \? Math\.round\(pick\.d\.rate \* 10\) \/ 10 : 0,/);
    assert.match(source, /veraStreamRates: \(videoId, links\) => \{/);
    assert.match(source, /const mineOk = !!mine\n\s+&& \(\(\(mine\.d && mine\.d\.res\) \|\| 0\) <= limit \|\| !healthy\.some\(\(x\) => \(\(x\.d && x\.d\.res\) \|\| 0\) <= limit\)\)\n\s+&& \(veraPick\.playable\(mine\.d\) \|\| !healthy\.some\(\(x\) => veraPick\.playable\(x\.d\)\)\);\n\s+if \(mineOk && veraPick\.mineFitsCap\(mine, healthy, \{ limit, torrents: useTorrents, cap: opts\._cap \}\)\) \{/);
  });
  test("REV 160: describeStream memoization returns consistent results across veraMeta and isolates callers from mutation", () => {
    const { describeStream: ds } = plugin({ veraMaxRate: "25", veraHdrScreen: "no" });
    const name = "[RD+] Scraper A\n4k";
    const all = "[RD+] Scraper A\n4k\nFilm.2024.2160p.WEB-DL.DV.Atmos.x265.mkv 💾 18.4 GB 👤 42 🇬🇧 🇯🇵";
    const metaA = { filename: "Film.2024.2160p.WEB-DL.mkv", runtimeSec: 7200, runtimeKnown: true, film: true };
    const metaB = { filename: "Film.2024.2160p.WEBRip.mkv", runtimeSec: 7200, runtimeKnown: true, film: true };
    const a1 = ds(name, all, metaA);
    // Mutate returned arrays & fields to prove the cached entry is never poisoned
    a1.langs.push("Mutated");
    a1.veraTraits.push("mutated");
    a1.res = 480;
    const a2 = ds(name, all, metaA);
    assert.equal(a2.res, 2160);
    assert.ok(!a2.langs.includes("Mutated"));
    assert.ok(!a2.veraTraits.includes("mutated"));
    assert.equal(a2.webRip, false);
    const b1 = ds(name, all, metaB);
    assert.equal(b1.webRip, true);
    // Length-prefixed cache key never collides even when inputs contain NUL bytes or delimiters
    const n1 = ds("A\u0000B", "1080p");
    const n2 = ds("A", "B\u00001080p");
    assert.equal(n1.provider, "A\u0000B");
    assert.equal(n2.provider, "A");
    const d1 = ds("A|1:B", "C");
    const d2 = ds("A", "B|1:C");
    assert.equal(d1.provider, "A|1:B");
    assert.equal(d2.provider, "A");
    // Empty bracket prefixes still strip cleanly (REV 161)
    assert.equal(ds("[] Scraper A", "1080p").provider, "Scraper A");
    assert.equal(ds("  [] X", "1080p").provider, "X");
  });
  test("REV 161: choose() via rankOpts() preserves memory spoken languages over precomputed _desired", () => {
    const { veraPick: vp } = plugin({ veraMaxRate: "0", veraHdrScreen: "yes" });
    const jp4k = { st: { name: "JP4K" }, torrent: false, hint: {}, d: { res: 2160, instant: true, source: "WEB", langs: ["Japanese"], size: 10e9, rate: 15, veraTraits: [] } };
    const en720 = { st: { name: "EN720" }, torrent: false, hint: {}, d: { res: 720, instant: true, source: "WEB", langs: ["English", "Japanese"], size: 2e9, rate: 4, veraTraits: [] } };
    const preRanked = vp.rankOpts({ desiredLangs: ["English"], limit: Infinity, torrents: true });
    const picked = vp.choose([en720, jp4k], { langs: ["Japanese"] }, preRanked);
    assert.equal(picked && picked.item, jp4k, "Japanese 2160p wins when memory has Japanese even with pre-computed rankOpts");
  });
});
