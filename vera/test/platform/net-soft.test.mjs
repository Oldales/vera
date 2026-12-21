// REV 144, fix 3: the network's learned limit is a soft one (PickerSpec.lean's netTier, after resolution and Target
// resolution), "Biggest stream to pick" stays the hard one, and two smooth minutes of a file prove the network carries it
// (NetBudgetSpec.lean's played).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { createStreamPicker } from "../../picker/core.js";
import { repoRoot } from "../repo.mjs";

const read = (p) => readFileSync(join(repoRoot, p), "utf8").replace(/\r\n/g, "\n");
const pickerLean = read("vera/proofs/PickerSpec.lean");
const netLean = read("vera/proofs/NetBudgetSpec.lean");
const plugin = read("dxbi.plugin.js");
const playback = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/playback/VeraPlayback.kt");
const healthEngine = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/playback/PlaybackHealthEngine.kt");
const netSpeed = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/playback/VeraNetSpeed.kt");

function picker({ manual = 0, budget = null, target = "best", veraLog = null } = {}) {
  const settings = { veraMaxRate: String(manual), veraAdaptiveRate: true, veraHdrScreen: "yes", veraTargetRes: target, veraStreamPrefer: "" };
  const win = {
    matchMedia: () => ({ matches: true }),
    __dxbiTv: { deviceInfo: () => ({ phone: true }), veraNetBudget: () => (budget === null ? {} : { cap: budget, bucket: "vpn", mbps: budget / 0.6 }) },
  };
  return createStreamPicker({ settings, win, ...(veraLog ? { veraLog } : {}) }).veraPick;
}
const item = (name, res, rate, extra = {}) => ({
  name, hint: { filename: name }, st: { name },
  d: { instant: true, res, rate, rateEst: false, size: rate * 1e9, hdr: false, dv: false, source: "WEB", webRip: false, codec: "HEVC", langs: ["English"], seeds: 10, ...extra },
});

describe("REV 144 fix 3: the network's limit after resolution", () => {
  test("the proofs it rests on", () => {
    for (const name of ["network_after_resolution", "network_orders_same_resolution", "quick_start_top", "memory_pick_ties_top"]) {
      assert.match(pickerLean, new RegExp(`theorem ${name}\\b`));
    }
    for (const name of ["played_proves", "played_never_lowers", "playedNeed_allows", "played_lifts_the_floor"]) {
      assert.match(netLean, new RegExp(`theorem ${name}\\b`));
    }
  });

  test("a slow network never swaps 4K for 1080p; among 1080p files the one it carries comes first", () => {
    const p = picker({ manual: 25, budget: 6 });
    const uhd = item("4K-18", 2160, 18), heavy = item("1080p-14", 1080, 14), light = item("1080p-5", 1080, 5);
    const order = p.order([light, heavy, uhd]);
    assert.equal(order.map((x) => x.name).join(","), "4K-18,1080p-5,1080p-14");
    assert.equal(p.whyAhead(light, heavy), "net");
    assert.equal(p.whyAhead(uhd, light), "quality");
  });

  test("Biggest stream to pick stays hard: a stream over it comes after every one within it, whatever its resolution", () => {
    const p = picker({ manual: 15, budget: 40 });
    const uhd = item("4K-18", 2160, 18), fhd = item("1080p-8", 1080, 8);
    assert.equal(p.order([uhd, fhd])[0], fhd);
    assert.equal(p.whyAhead(fhd, uhd), "cap");
  });

  test("with a target, the network's limit comes after it too", () => {
    const p = picker({ budget: 6, target: "1080" });
    const uhd = item("4K-4", 2160, 4), heavy = item("1080p-14", 1080, 14);
    assert.equal(p.order([uhd, heavy])[0], heavy, "the 1080p target first, though only the 4K file is within 6 Mbit/s");
    assert.equal(p.whyAhead(heavy, uhd), "target");
  });

  test("a remembered choice must tie Best match on the network's step too (headKey ends with netTier)", () => {
    const p = picker({ budget: 6 });
    const heavy = item("1080p-14", 1080, 14), light = item("1080p-5", 1080, 5);
    const opts = p.rankOpts({});
    assert.equal(opts._net, 6);
    assert.equal(p.headTie(heavy, light, opts), false);
    assert.equal(p.headTie(light, item("1080p-4", 1080, 4), opts), true);
    assert.equal(p.headTie(heavy, light, { ...opts, _net: 0 }), true, "no network limit: same resolution ties");
  });

  test("Just press Play's early start waits for a file within the network's limit", () => {
    const p = picker({ budget: 6 });
    const opts = { desiredLangs: ["English"], _net: 6, _target: 0 };
    assert.equal(p.quickStart(item("4K-18", 2160, 18), Infinity, opts), false);
    assert.equal(p.quickStart(item("4K-5", 2160, 5), Infinity, opts), true);
    assert.equal(p.quickStart(item("4K-18", 2160, 18), Infinity, { ...opts, _net: 0 }), true);
  });

  test("the plugin reads the network's limit once per pick via selectStreams/rankOpts, beside the hard one, on the phone and the TV/computer", () => {
    assert.match(plugin, /if \(base\._net === undefined\) base = \{ \.\.\.base, _net: this\.net\(\) \};/);
    assert.match(plugin, /veraPickAt = \{ cap: sel\.cap, net: sel\.net, target: sel\.target \}/);
  });

  test("the problem log says when the network decided, and the limit it ranked under", () => {
    const shared = read("vera/sync/log-redact.js");
    const log = vm.runInNewContext(shared + "\n({ veraLogText, veraLogDetails })", { TextDecoder, atob });
    assert.equal(log.veraLogText("player", "pick", { pickHow: "best", pickReason: "net", res: 1080, cap: 250, net: 60 }),
      "Picked stream | how best | why net | 1080p | limit 25 Mbit/s | network limit 6 Mbit/s");
    const entries = [];
    const q = picker({ manual: 0, budget: 6, target: "best", veraLog: { add: (k, c, d) => entries.push([k, c, d]) } });
    const light = item("1080p-5", 1080, 5), heavy = item("1080p-14", 1080, 14);
    q.logPlay("phone.play", "tt1", "best", light, [light, heavy], q.rankOpts({}));
    assert.equal(entries.length, 1);
    assert.equal(entries[0][2].pickReason, "net");
    assert.equal(entries[0][2].net, 60);
  });
});

describe("REV 144 fix 3: two smooth minutes prove the network (NetBudgetSpec.lean's played)", () => {
  test("VeraPlayback proves it once a playback, after 120 s with no stall since and on this network", () => {
    assert.match(healthEngine, /const val PLAYED_PROOF_MS = 120_000L/);
    const fn = healthEngine.slice(healthEngine.indexOf("private fun maybeRecordPlayed"), healthEngine.indexOf("private fun recovered("));
    assert.match(fn, /if \(playedProved \|\| !streaming \|\| !online \|\| stallSince > 0 \|\| bandwidthStalls > 0\) return/);
    assert.match(fn, /if \(playedNow\(now\) - smoothFromMs < PLAYED_PROOF_MS\) return/);
    assert.match(fn, /learner\.recordPlayed\(network, networkHandle, f\)/);
    assert.match(playback, /VeraNetSpeed\.recordPlayed\(activity, bucket, handle, fileMbps\)/);
    // (the count starts again at a network change and at each stall)
    const setNet = healthEngine.slice(healthEngine.indexOf("fun setNetwork("), healthEngine.indexOf("fun onCapabilitiesChanged("));
    assert.match(setNet, /smoothFromMs = playedNow\(clock\(\)\)/);
    assert.match(healthEngine, /stallSince = now\n\s+smoothFromMs = playedNow\(now\)/);
    assert.match(healthEngine, /maybeRecordHealthy\(now, forceClosing = false, effects = effects\)\n\s+maybeRecordPlayed\(now, effects = effects\)/);
  });

  test("the learner's recordPlayed is the spec's played: playedNeed rounded up, never lower, dated now", () => {
    const fn = netSpeed.slice(netSpeed.indexOf("fun recordPlayed(bucket: String"), netSpeed.indexOf("/** The budget a stored estimate gives"));
    assert.match(fn, /val need = clampV\(\(fl \* 100 \+ headroom - 1\) \/ headroom\)/);
    assert.match(fn, /if \(prior == null\) need else maxOf\(prior\.tenths, need\), nowMs/);
    assert.match(netLean, /def playedNeed \(b : Bucket\) \(fl : Nat\) : Nat := clampV \(ceilDiv \(fl \* 100\) \(headroom b\)\)/);
  });
});
