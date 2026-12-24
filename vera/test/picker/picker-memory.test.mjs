import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { repoRoot } from "../repo.mjs";

// REV 144 (vera/proofs/PickerSpec.lean Section 4): a remembered choice picks only among the streams tied with Best
// match's own pick on headKey (every eligibility step and the target/resolution), never a lower quality
// (memory_pick_ties_top); "For each series" remembers each series' own choice only (memoryFor), for 30 days (fresh).
const plugin = readFileSync(join(repoRoot, "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n");
const part = (from, to) => {
  const a = plugin.indexOf(from), b = plugin.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, `plugin block ${from.trim()}`);
  return plugin.slice(a, b);
};
const pickerSrc = part("  const FLAG_LANG =", "  const streamTools =");
const make = ({ maxRate = "0" } = {}) => vm.runInNewContext(`${pickerSrc}\n({ veraPick })`, {
  settings: { quickPlayQuality: "0", veraMaxRate: maxRate, veraAdaptiveRate: false, veraHdrScreen: "yes", veraStreamHide: "", veraStreamPrefer: "", veraOriginalAudio: true },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  window: { matchMedia: () => ({ matches: true }) },
  store: { get: () => ({}), set() {} },
  viewers: { key: (k) => k, current: () => ({ id: "v1" }) },
  log() {},
});
const s = (file, d, extra = {}) => ({
  st: { name: "Addon", description: file, behaviorHints: { filename: file, bingeGroup: extra.bingeGroup } }, addon: "Addon", torrent: false,
  hint: { filename: file, infoHash: extra.infoHash || null, bingeGroup: extra.bingeGroup || null },
  d: { instant: true, source: "WEB", langs: ["English"], seeds: 10, provider: "TB", ...d },
});
const opts = { limit: Infinity, fallback: "best", torrents: true };

describe("REV 144: a remembered choice never lowers Best match", () => {
  const { veraPick } = make();
  const uhd = () => s("Show.S01E02.2160p.WEB-DL.DDP5.1.HEVC-AAA.mkv", { res: 2160, rate: 15 }, { bingeGroup: "aio|2160p|WEB-DL|torbox" });
  const fhdA = () => s("Show.S01E02.1080p.WEB-DL.DDP5.1.H.264-NTb.mkv", { res: 1080, rate: 8 }, { bingeGroup: "aio|1080p|WEB-DL|torbox" });
  const fhdB = () => s("Show.S01E02.1080p.BluRay.x264-OTHER.mkv", { res: 1080, source: "BluRay", rate: 10 }, { bingeGroup: "aio|1080p|BluRay|torbox" });
  const hd = () => s("Show.S01E02.720p.WEB-DL.H.264-NTb.mkv", { res: 720, rate: 4 }, { bingeGroup: "aio|720p|WEB-DL|torbox" });

  test("the 720p binge group remembered from another title: Best match's 2160p (the owner's 2.38.543 report)", () => {
    const m = { bingeGroup: "aio|720p|WEB-DL|torbox", res: 720, provider: "TB", langs: ["English"] };
    const r = veraPick.choose([hd(), fhdA(), uhd()], m, opts);
    assert.equal(r.item.d.res, 2160);
    assert.equal(r.how, "best");
  });

  test("among streams tied with Best match, the remembered one still wins", () => {
    const m = { bingeGroup: "aio|1080p|WEB-DL|torbox", res: 1080, provider: "TB", langs: ["English"] };
    const a = fhdA(), b = fhdB();
    const r = veraPick.choose([b, a, hd()], m, opts);
    assert.equal(r.item, a);
    assert.equal(r.how, "same");
    assert.equal(veraPick.choose([b, a, hd()], null, opts).item, b, "with no memory, Best match's own (BluRay)");
  });

  test("the remembered resolution under a limit that allows it, and the remembered release", () => {
    const m = { release: "Show.S01E01.1080p.WEB-DL.DDP5.1.H.264-NTb.mkv", res: 1080, provider: "TB", langs: ["English"] };
    const a = fhdA();
    const r = veraPick.choose([fhdB(), a, uhd()], m, { ...opts, limit: 1080 });
    assert.equal(r.item, a);
    assert.equal(r.how, "similar");
    assert.equal(veraPick.choose([fhdB(), a, uhd()], m, opts).item.d.res, 2160, "no limit: 2160p");
  });

  test("Show me the list only when the usual quality isn't listed at all", () => {
    const ask = { ...opts, fallback: "ask" };
    assert.equal(veraPick.choose([fhdA(), uhd()], { res: 480 }, ask), null, "480p not listed: the list opens");
    const r = veraPick.choose([hd(), fhdA(), uhd()], { res: 720 }, ask);
    assert.equal(r.item.d.res, 2160, "720p listed but below Best match: Best match's pick, not the list");
  });

  test("any memory, any list: the pick ties Best match on headKey (memory_pick_ties_top)", () => {
    let seed = 7;
    const rnd = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648) % n);
    const ress = [480, 720, 1080, 2160], groups = ["g1", "g2", "g3"], langs = [["English"], ["Russian"], []];
    for (let round = 0; round < 400; round++) {
      const list = Array.from({ length: 2 + rnd(7) }, (_, i) => s(`Show.S01E02.${i}.mkv`, {
        res: ress[rnd(4)], instant: rnd(4) > 0, rate: 1 + rnd(30), langs: langs[rnd(3)], multiEp: rnd(8) === 0, lesser: rnd(10) === 0,
        source: rnd(2) ? "WEB" : "BluRay", provider: rnd(2) ? "TB" : "RD",
      }, { bingeGroup: groups[rnd(3)], infoHash: String(rnd(5)) }));
      const m = { bingeGroup: groups[rnd(3)], infoHash: rnd(2) ? String(rnd(5)) : null, res: ress[rnd(4)], provider: rnd(2) ? "TB" : "RD", langs: langs[rnd(3)] };
      const o = { ...opts, limit: [Infinity, 1080, 720][rnd(3)], desiredLangs: ["English"] };
      // (a language heard last time counts as a wanted one for this pick, REV 132: Best match under the same; one that
      // isn't the viewer's own narrows the list to the streams in it, when any is listed: heardPool)
      const heard = { ...o, desiredLangs: [...new Set([...o.desiredLangs, ...m.langs])] };
      const foreign = m.langs.filter((l) => l !== "English");
      const inIt = foreign.length ? list.filter((x) => x.d.langs.some((l) => foreign.includes(l))) : [];
      const top = veraPick.choose(inIt.length ? inIt : list, null, heard);
      const got = veraPick.choose(list, m, o);
      if (inIt.length && got) assert.ok(inIt.includes(got.item), `round ${round}: kept the language heard last time`);
      if (!top) { assert.equal(got, null); continue; }
      assert.ok(got && veraPick.headTie(got.item, top.item, veraPick.rankOpts(heard)), `round ${round}: ${got && got.item.hint.filename} vs ${top.item.hint.filename}`);
    }
  });

  test("a foreign language chosen last time comes before the resolution; the viewer's own narrows nothing", () => {
    const it4k = s("Film.2160p.WEB-DL.mkv", { res: 2160, rate: 15, langs: ["Not listed (usually English)"] });
    const it1080 = s("Film.1080p.WEB-DL.ITA.mkv", { res: 1080, rate: 8, langs: ["Italian"] });
    const en1080 = s("Film.1080p.WEB-DL.ENG.mkv", { res: 1080, rate: 8, langs: ["English"] });
    assert.equal(veraPick.choose([it4k, it1080], { res: 1080, langs: ["Italian"] }, opts).item, it1080);
    assert.equal(veraPick.choose([it4k, en1080], { res: 1080, langs: ["English"] }, opts).item, it4k);
    assert.equal(veraPick.choose([it4k, en1080, it1080], { res: 1080, langs: ["English", "Italian"] }, opts).item, it4k,
      "multi-audio last time with English in it: English, as spokenLangs narrows it");
  });

  test("on a fresh start, last time's stream for the episode must tie Play's pick too (every app, via selectPlaybackStreams)", () => {
    assert.match(plugin, /&& \(effResuming \|\| !choice \|\| veraPick\.headTie\(mineRaw, choice\.item, opts\)\)/);
    assert.equal(plugin.match(/hints: \{ useLastStream: true \}/g).length, 3, "the computer's Play (REV 178) and the TV's, the phone's, and the phone's for each quality on a TV");
    assert.doesNotMatch(plugin, /useLastStream: IN_TV/);
  });
});

describe("REV 144: each series' own memory, for 30 days", () => {
  const src = part("    MEMORY_TTL_MS:", "    label: (d) =>");
  const DAY = 86400000;
  const load = (saved, mode = "series") => {
    let kept = saved;
    const qp = vm.runInNewContext(`({${src}})`, {
      settings: { quickPlayMemory: mode },
      store: { get: () => kept, set: (k, v) => { kept = v; } },
      viewers: { key: (k) => k },
    });
    return { qp, kept: () => kept };
  };
  const now = Date.now();

  test("a series without its own choice has none, whatever was chosen elsewhere (no_memory_without_own_entry)", () => {
    const { qp } = load({ global: { res: 720, t: now }, series: { tt1: { res: 1080, t: now } } });
    assert.equal(qp.memory("tt2"), null);
    assert.equal(qp.memory("tt1").res, 1080);
  });

  test("Everywhere: the last choice anywhere, while fresh", () => {
    const { qp } = load({ global: { res: 720, t: now }, series: {} }, "global");
    assert.equal(qp.memory("tt9").res, 720);
    const undated = load({ global: { res: 720 }, series: {} }, "global");
    assert.equal(undated.qp.memory("tt9", now).res, 720, "undated (before REV 144): dated now, once, not lost");
    assert.equal(undated.kept().global.t, now);
    assert.equal(undated.qp.memory("tt9", now + 30 * DAY + 1), null, "then forgotten after 30 days like any other");
  });

  test("older than 30 days: forgotten (old_memory_forgotten)", () => {
    const { qp } = load({ series: { tt1: { res: 1080, t: now - 30 * DAY - 1 }, tt2: { res: 1080, t: now - 30 * DAY + 1000 } } });
    assert.equal(qp.memory("tt1", now), null);
    assert.equal(qp.memory("tt2", now).res, 1080);
  });

  test("remember dates the global choice too", () => {
    const { qp, kept } = load({});
    qp.remember("tt1", { res: 1080 });
    assert.ok(kept().global.t > 0 && kept().series.tt1.t > 0);
    assert.equal(qp.memory("tt1").res, 1080);
  });
});
