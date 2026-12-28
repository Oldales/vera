// vera/proofs/NetBudgetSpec.lean against the picker's cap (vera/picker/core.js: veraPick.adaptiveCap, cap, capTier),
// from the fixture the Lean file writes (lean --run vera/proofs/NetBudgetSpec.lean > vera/test/fixtures/netbudget-spec.json).
// The learner itself (VeraNetSpeedCore) is replayed against the same fixture by VeraNetBudgetSpecTest.kt.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { createStreamPicker } from "../../picker/core.js";
import { repoRoot } from "../repo.mjs";

const fixture = JSON.parse(readFileSync(join(repoRoot, "vera/test/fixtures/netbudget-spec.json"), "utf8"));
const coreSrc = readFileSync(join(repoRoot, "vera/picker/core.js"), "utf8");
const lean = readFileSync(join(repoRoot, "vera/proofs/NetBudgetSpec.lean"), "utf8");
const pickerLean = readFileSync(join(repoRoot, "vera/proofs/PickerSpec.lean"), "utf8");
const targetFixture = JSON.parse(readFileSync(join(repoRoot, "vera/test/fixtures/picker-target.json"), "utf8"));

// The phone's picker with a given "Biggest stream to pick", switch and bridge budget (null: the bridge's "{}")
function picker({ manual, adaptive, budget, bridge = true, target = "best", prefer = "", veraLog = null, log = null, logErrors = null }) {
  const settings = { veraMaxRate: String(manual), veraAdaptiveRate: adaptive, veraHdrScreen: "yes", veraTargetRes: target, veraStreamPrefer: prefer };
  const win = {
    matchMedia: () => ({ matches: true }),
    __dxbiTv: bridge ? { deviceInfo: () => ({ phone: true }), veraNetBudget: () => (budget === null ? {} : { cap: budget, bucket: "vpn", mbps: budget / 0.6 }) } : undefined,
  };
  return createStreamPicker({ settings, win, ...(veraLog ? { veraLog } : {}), ...(log ? { log } : {}), ...(logErrors ? { logErrors } : {}) }).veraPick;
}

describe("NetBudgetSpec.lean: the cap the picker applies", () => {
  test("the fixture is the Lean file's (theorems it rests on are present)", () => {
    for (const name of ["effectiveCap_le_manual", "effectiveCap_lowers_iff", "query_floor", "doc_slow_host_poisons", "smart_ignores_host_stall", "smart_sinks_to_line", "smart_refines_doc_without_line", "smart_never_below_line", "smart_repeat_floor", "gate_writes_le_begins", "gate_one_per_episode", "line_new_network_empty", "line_window_only"]) {
      assert.match(lean, new RegExp(`theorem ${name}\\b`));
    }
    assert.equal(fixture.spec, "vera/proofs/NetBudgetSpec.lean");
    assert.ok(fixture.caps.length >= 40 && fixture.tiers.length >= 90 && fixture.traces.length >= 400);
    assert.ok(fixture.traces.filter((t) => t.ties).length >= 50, "rounding ties are kept, not filtered out");
    assert.ok(fixture.gate.length >= 100 && fixture.line.length >= 100);
  });

  // (REV 144, fix 3: the hard limit is Biggest stream to pick alone; the network's is net(), a soft one ranked after
  // resolution, PickerSpec.lean's netTier. The two together are still effectiveCap: the lowest either allows)
  test("cap() = Biggest stream to pick, net() = the budget while the switch is on; together effectiveCap (effectiveCap_le_manual, effectiveCap_off)", () => {
    for (const c of fixture.caps) {
      const p = picker({ manual: c.manual, adaptive: c.adaptive, budget: c.budget });
      const at = `manual ${c.manual}, switch ${c.adaptive}, budget ${c.budget}`;
      assert.equal(p.cap(), c.manual > 0 ? c.manual : 0, at);
      assert.equal(p.net(), c.adaptive && c.budget > 0 ? c.budget : 0, at);
      const m = p.cap(), n = p.net();
      assert.equal(m && n ? Math.min(m, n) : m || n || 0, c.cap, at);
    }
  });

  test("no bridge (the computer): the manual limit alone, as effectiveCap with no budget", () => {
    for (const c of fixture.caps.filter((x) => x.budget === null)) {
      const p = picker({ manual: c.manual, adaptive: c.adaptive, budget: null, bridge: false });
      assert.equal(p.cap(), c.cap);
      assert.equal(p.net(), 0);
    }
  });

  // (REV 143: compared in whole thousandths, so the exact boundary agrees too: PickerSpec.lean's capTier_exact_boundary)
  test("capTier(rate, cap) = Lean's capTier for every case, the exact boundary included", () => {
    const p = picker({ manual: 0, adaptive: false, budget: null });
    for (const c of fixture.tiers) {
      assert.equal(p.capTier({ rate: c.rate, rateEst: c.rateEst }, c.cap), c.tier, `rate ${c.rate}${c.rateEst ? " (est)" : ""} cap ${c.cap}`);
    }
    assert.equal(p.capTier({ rate: 6.9, rateEst: true }, 6), 2, "6.9 = 6 x 1.15 is within");
    assert.equal(p.capTier({ rate: 7, rateEst: true }, 6), 0);
    // (finer than tenths: compared in millionths, not rounded into the cap)
    assert.equal(p.capTier({ rate: 8.0004, rateEst: false }, 8), 0, "8.0004 is over an 8 Mbit/s cap");
    assert.equal(p.capTier({ rate: 8, rateEst: false }, 8), 2);
    assert.equal(p.capTier({ rate: 9.2004, rateEst: true }, 8), 0, "9.2004 > 8 x 1.15");
    // (not finite: a cap that isn't a number is no cap; a rate that isn't finite is over any cap)
    assert.equal(p.capTier({ rate: Infinity, rateEst: false }, 8), 0);
    assert.equal(p.capTier({ rate: 1e300, rateEst: true }, 1e300), 0);
    assert.equal(p.capTier({ rate: 5, rateEst: false }, Infinity), 2);
    assert.equal(p.capTier({ rate: 5, rateEst: false }, NaN), 2);
    assert.equal(p.capTier({ rate: NaN, rateEst: false }, 8), 1);
  });

  // andor_doc / andor_smart: the screenshots' list, ranked by the real picker with each model's budget
  // (REV 144, fix 3: the network's limit no longer beats resolution, so even REV 142's poisoned budget keeps the 4K one;
  // it only puts the lighter 1080p files ahead of the heavy one: network_after_resolution, network_orders_same_resolution)
  test("Andor S01E01: REV 142's budget picked the 953 MB file, REV 143's the 4K one, and REV 144 the 4K one under either", () => {
    const runtime = 39 * 60;
    const item = (name, res, size, extra = {}) => ({
      name, hint: { filename: name },
      d: { instant: true, res, size, rate: Math.round((size * 8) / (runtime * 1e6) * 10) / 10, rateEst: true, hdr: false, dv: false, source: "Other", webRip: false, codec: "AVC", langs: ["English"], seeds: 0, ...extra },
    });
    const list = [
      item("Andor S01E01.mp4", 1080, 953e6),
      item("andor.S01e01.1080P-Dual-Lat.mp4", 1080, 755e6, { langs: ["English", "Spanish"] }),
      item("Andor.2022.S01E01.MULTi.2160p.DSNP.WEB-DL.DV.HDR10+.DDP.5.1.Atmos.H265-HeavyWeight.mkv", 2160, 3.9e9, { dv: true, hdr: true, source: "WEB", codec: "HEVC", langs: ["English", "French"] }),
      item("Star.Wars.Andor.S01E01.Kassa.1080p.DSNP.WEB-DL.H.264.RGzsRutracker.mkv", 1080, 2.7e9, { source: "WEB", langs: ["English", "Russian"] }),
    ];
    const poison = fixture.traces.find((t) => t.id === "slow host on a fast VPN (the Andor pick)");
    const docBudget = poison.doc.at(-1).budget.cap, goalBudget = poison.smart.at(-1).budget.cap;
    assert.equal(docBudget, 6);
    assert.equal(goalBudget, 138);
    const doc = picker({ manual: 15, adaptive: true, budget: docBudget });
    const goal = picker({ manual: 15, adaptive: true, budget: goalBudget });
    assert.equal(doc.cap(), 15);
    assert.equal(doc.net(), 6);
    assert.equal(goal.net(), goalBudget);
    assert.equal(doc.order(list)[0].name, list[2].name, "resolution first: the 4K one, whatever the network's limit");
    assert.equal(goal.order(list)[0].name, list[2].name);
    assert.equal(doc.order(list).at(-1).name, list[3].name, "under 6 Mbit/s, the 9.2 Mbit/s 1080p file after the lighter 1080p ones");
    assert.equal(doc.whyAhead(list[0], list[3]), "net");
    assert.notEqual(goal.order(list).at(-1).name, list[3].name, "under the learned budget all fit: the 2.7 GB WEB-DL is no longer last");
  });

  // The learner, VeraStallGate and VeraLineWindow are replayed against the fixture by VeraNetBudgetSpecTest.kt; here,
  // that VeraPlayback / PlaybackHealthEngine writes a stall only through the gate, with this network's last minute of bursts (sections 13, 14)
  test("VeraPlayback writes each stall once, through the gate, with the recent connection speed", () => {
    const playback = readFileSync(join(repoRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/playback/VeraPlayback.kt"), "utf8");
    const health = readFileSync(join(repoRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/playback/PlaybackHealthEngine.kt"), "utf8");
    const calls = playback.match(/.*VeraNetSpeed\.recordStall\(.*/g) || [];
    assert.equal(calls.length, 1, "one call site");
    assert.match(calls[0], /VeraNetSpeed\.recordStall\(activity, bucket, handle, stallMbps, fileMbps, lineMbps\)/);
    // (inside the gate, which only a stall the learner counts closes: gate_refused_keeps_open)
    const learn = health.slice(health.indexOf("private fun learnStall"), health.indexOf("private fun maybeRecordHealthy"));
    assert.match(learn, /val line = throughput\.lineMbps\(now\)/);
    assert.match(learn, /stallGate\.attempt \{[\s\S]*learner\.recordStall[\s\S]*== VeraStallVerdict\.COUNTS\s*\}/);
    assert.equal((health.match(/learnStall\(now, /g) || []).length, 2, "a long stall's tick and a short stall's end");
    assert.match(health, /val down = throughput\.networkMedianMbps\(\)/, "healthy speeds only from this network");
    assert.match(playback, /epoch = throughput\.onOpen\(/);
    assert.match(playback, /throughput\.onRead\(t0, SystemClock\.elapsedRealtime\(\), n, epoch\)/);
    assert.match(playback, /throughput\.onClose\(epoch\)/);
    assert.equal((health.match(/stallGate\.begin\(\)/g) || []).length, 1, "a stall begins at STATE_BUFFERING");
    assert.equal((health.match(/stallGate\.finish\(\)/g) || []).length, 1, "and ends in endStall");
    // (every network change goes through setNetwork, which starts the window again)
    assert.doesNotMatch(health, /^\s*networkHandle = (?!handle$)/m);
    assert.match(health, /if \(!first && \(bucket != network \|\| handle != networkHandle\)\) \{\s*throughput\.networkChanged\(nanoClock\(\), handle\)/);
    assert.match(health, /if \(first\) throughput\.firstNetwork\(handle\)/);
    // (Codex round 5: a pooled socket from before a change counts for neither network: NetBudgetSpec.lean's admits)
    assert.match(playback, /epoch = throughput\.onOpen\(SystemClock\.elapsedRealtime\(\) - t0, asked, conn\)/);
    assert.match(playback, /if \(!veraAdmits\(epoch, askedIn, connectedIn\)\) return -1/);
    // (Codex round 6: the shared pool's sockets carry the network they were made on, whichever client made them:
    // NetBudgetSpec.lean's connEpoch; an unknown one counts for none)
    assert.match(playback, /VeraHttp\.withConnEpochs\(b, \{ throughput\.epochNow\(\) \}, \{ mine, stamp -> throughput\.connEpochOf\(mine, stamp\) \}\)/);
    assert.match(playback, /\.toIntOrNull\(\) \?: -1\n\s*epoch = throughput\.onOpen/);
    assert.match(playback, /VeraHttp\.noteContext\(activity\)/);
    const http = readFileSync(join(repoRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/diagnostics/VeraHttp.kt"), "utf8");
    assert.match(http, /fun streamClientBuilder\(\): OkHttpClient\.Builder =\s*client\.newBuilder\(\)\.connectionPool\(streamPool\)\.dns\(StreamDns\(guarded = false\)\)\.eventListenerFactory \{ VeraStreamStamper\(\) \}/);
    assert.match(http, /object : VeraStreamStamper\(\)/, "a playback's own listener keeps stamping");
    for (const name of ["connEpoch_same_network", "connEpoch_unstamped", "probe_socket_other_network", "stamped_before_change", "stamped_back_and_forth", "smart_le_target", "smart_server_drop_ignored"]) {
      assert.match(lean, new RegExp(`theorem ${name}\\b`));
    }
    assert.match(health, /if \(!veraHealthyOk\(throughput\.epochNow\(\), totalPlayed, stallToldEpoch, stallToldPlayedMs\)\)/);
  });
});

// PickerSpec.lean's "Target resolution" (targetGroup, targetDist), checked through the real veraPick.compare and order
describe("PickerSpec.lean: Target resolution", () => {
  const twin = (res, extra = {}) => ({ name: `${res}p`, hint: {}, d: { instant: true, res, size: 2e9, rate: 6, rateEst: true, hdr: false, dv: false, source: "WEB", webRip: false, codec: "AVC", langs: ["English"], seeds: 0, ...extra } });

  test("the theorems the JS follows are in PickerSpec.lean", () => {
    for (const name of ["target_none_is_resolution", "target_first", "target_above_before_below", "target_closest_above", "target_highest_below", "capTier_exact_boundary", "bestMatch_eq_justPressPlay_rankKey"]) {
      assert.match(pickerLean, new RegExp(`theorem ${name}\\b`));
    }
    assert.equal(targetFixture.target.length, 144);
  });

  test("compare(a, b) has Lean's sign for every target and pair of resolutions (all else equal)", () => {
    for (const c of targetFixture.target) {
      const p = picker({ manual: 0, adaptive: false, budget: null, target: c.target ? String(c.target) : "best" });
      const got = Math.sign(p.compare(twin(c.a), twin(c.b)));
      assert.equal(got, c.order, `target ${c.target}: ${c.a}p vs ${c.b}p`);
    }
  });

  test("a 1080p target orders 1080p, then 1440p, 4K, then 720p, 480p", () => {
    const p = picker({ manual: 0, adaptive: false, budget: null, target: "1080" });
    const list = [480, 2160, 720, 1080, 1440].map((r) => twin(r));
    assert.deepEqual([...p.order(list)].map((x) => x.d.res), [1080, 1440, 2160, 720, 480]);
  });

  test("Best available is the old order: highest first", () => {
    const p = picker({ manual: 0, adaptive: false, budget: null, target: "best" });
    assert.deepEqual([...p.order([720, 2160, 1080].map((r) => twin(r)))].map((x) => x.d.res), [2160, 1080, 720]);
  });

  test("Just press Play's early start: settledRes = Lean's for every target, limit and resolution", () => {
    assert.match(pickerLean, /theorem settled_is_top\b/);
    assert.ok(targetFixture.settled.length >= 80);
    for (const c of targetFixture.settled) {
      const p = picker({ manual: 0, adaptive: false, budget: null, target: c.target ? String(c.target) : "best" });
      const limit = c.limit >= 4320 ? Infinity : c.limit;
      assert.equal(p.settledRes(c.res, limit), c.settled, `target ${c.target}, limit ${c.limit}, ${c.res}p`);
    }
  });

  test("quickStart = Lean's for every combination of language, episodes, lesser copy, Prefer, target and limit", () => {
    assert.match(pickerLean, /theorem quick_start_top\b/);
    assert.match(pickerLean, /theorem quick_start_waits_for_remembered\b/);
    assert.equal(targetFixture.quick.length, 1152);
    for (const c of targetFixture.quick) {
      const p = picker({ manual: 0, adaptive: false, budget: null, bridge: false, target: c.target ? String(c.target) : "best", prefer: c.rules ? "REMUX" : "" });
      const x = { name: "x", hint: { filename: c.preferred ? "Film.REMUX.mkv" : "Film.mkv" }, st: { name: "x" },
        d: { instant: true, res: c.res, rate: 0, langs: c.lang ? ["English"] : ["Spanish"], multiEp: c.multiEp, lesser: c.lesser } };
      const limit = c.limit || Infinity;
      assert.equal(p.quickStart(x, limit, { desiredLangs: ["English"] }, c.remembered), c.quick, JSON.stringify(c));
    }
  });

  test("both apps' early starts use quickStart via selectPlaybackStreams, and downloads ignore the target", () => {
    const plugin = readFileSync(join(repoRoot, "dxbi.plugin.js"), "utf8");
    assert.match(coreSrc, /const canQuickStart = !!d && !!d\.instant && \(d\.res \|\| 0\) <= limit && veraPick\.fits\(d, opts\._cap\)\n\s+&& veraPick\.quickStart\(choice\.item, limit, opts, remembered \|\| \(choice && choice\.how === "similar"\)\);/);
    assert.match(coreSrc, /const remembered = !!effMemory \|\| !!\(routeHealth && typeof routeHealth\.remembers === "function" && videoId && routeHealth\.remembers\(videoId\)\);/);
    assert.match(plugin, /const veraNow = !IN_TV && sel\.canQuickStart;/);
    assert.match(plugin, /const veraNow = sel\.canQuickStart;/);
    assert.match(coreSrc, /veraPick\.rankOpts\(\{ \.\.\.baseOpts, _target: 0 \}\)/);
  });

  test("an early start uses the cap and target the ranking used, never a second read", () => {
    const plugin = readFileSync(join(repoRoot, "dxbi.plugin.js"), "utf8");
    assert.match(coreSrc, /veraPick\.fits\(d, opts\._cap\)/);
    assert.doesNotMatch(plugin, /veraPick\.fits\(veraD\)/);
    // (Codex round 7's case: ranked under a 6 Mbit/s budget, a second read falls back to the 15 Mbit/s manual limit)
    let reads = 0;
    const settings = { veraMaxRate: "15", veraAdaptiveRate: true, veraHdrScreen: "yes", veraTargetRes: "1080", veraStreamPrefer: "" };
    const win = { matchMedia: () => ({ matches: true }),
      __dxbiTv: { deviceInfo: () => ({ phone: true }), veraNetBudget: () => (reads++ === 0 ? { cap: 6, bucket: "vpn", mbps: 10 } : {}) } };
    const p = createStreamPicker({ settings, win }).veraPick;
    const options = { desiredLangs: ["English"], _cap: p.cap(), _net: p.net(), _target: 1080 };
    assert.equal(options._cap, 15);
    assert.equal(options._net, 6);
    assert.equal(p.net(), 0, "the bridge's second answer");
    const d = { instant: true, res: 1080, rate: 12, langs: ["English"] };
    const xd = { name: "d", hint: { filename: "Film.mkv" }, st: { name: "d" }, d };
    assert.equal(p.quickStart(xd, Infinity, options), false, "12 Mbit/s is over the 6 Mbit/s network limit the ranking used");
    assert.equal(p.quickStart(xd, Infinity, { ...options, _net: undefined }), true, "(what a second read would have let through)");
    assert.equal(p.fits(d, options._cap), true, "within Biggest stream to pick: only the network's limit holds it back");
    assert.equal(p.fits({ ...d, rate: 16 }, options._cap), false);
    // (the target too: a 2160p target changed to 1080p after ranking doesn't start the 1080p stream early)
    settings.veraTargetRes = "1080";
    const x = { name: "x", hint: { filename: "Film.mkv" }, st: { name: "x" }, d: { instant: true, res: 1080, rate: 0, langs: ["English"] } };
    assert.equal(p.quickStart(x, Infinity, { desiredLangs: ["English"], _target: 2160 }), false);
    assert.equal(p.quickStart(x, Infinity, { desiredLangs: ["English"], _target: 1080 }), true);
    assert.equal(p.quickStart(x, Infinity, { desiredLangs: ["English"] }), true, "no snapshot: the target now");
  });

  test("a 1080p target: a ready 4K stream doesn't start early, a ready 1080p one does", () => {
    const p = picker({ manual: 0, adaptive: false, budget: null, target: "1080" });
    assert.equal(p.settledRes(2160, Infinity), false);
    assert.equal(p.settledRes(1080, Infinity), true);
    assert.equal(p.settledRes(720, 720), true, "with Highest quality to pick at 720p, 720p is the best allowed");
    const best = picker({ manual: 0, adaptive: false, budget: null, target: "best" });
    assert.equal(best.settledRes(2160, Infinity), true);
    assert.equal(best.settledRes(1080, Infinity), false);
  });

  test("a target never beats an eligibility step: a 4K target keeps a 4K stream over the cap behind a 1080p within it", () => {
    const p = picker({ manual: 15, adaptive: false, budget: null, target: "2160" });
    const uhd = twin(2160, { rate: 30, rateEst: false }), fhd = twin(1080, { rate: 8, rateEst: false });
    assert.equal(p.order([uhd, fhd])[0], fhd);
    const both = picker({ manual: 40, adaptive: false, budget: null, target: "1080" });
    assert.equal(both.order([uhd, fhd])[0], fhd, "with both within the cap, the 1080p target wins over 4K");
  });
});

// REV 143's problem-log entries: what the learner and the picker send, as the page and the Worker build the text
// (vera/sync/log-redact.js), and every field the Android side sends is one the rules keep
describe("REV 143: logging Adapt to connection speed and Target resolution", () => {
  const shared = readFileSync(join(repoRoot, "vera/sync/log-redact.js"), "utf8");
  const log = vm.runInNewContext(shared + "\n({ veraLogText, veraLogDetails })", { TextDecoder, atob });
  const netSpeed = readFileSync(join(repoRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/playback/VeraNetSpeed.kt"), "utf8");
  const playback = readFileSync(join(repoRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/playback/VeraPlayback.kt"), "utf8") + "\n" +
    readFileSync(join(repoRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/playback/PlaybackHealthEngine.kt"), "utf8");

  test("a stall that lowered a network's limit", () => {
    assert.equal(log.veraLogText("player", "netLowered", { network: "vpn", cap: 60, capWas: 1380, stallMbps: 1, lineMbps: 4 }),
      "Connection limit lowered | limit 138 → 6 Mbit/s | measured 4 Mbit/s | on vpn | at stall 1 Mbit/s");
    assert.equal(log.veraLogText("player", "netLowered", { network: "wifi", cap: 105 }), "Connection limit lowered | limit 10.5 Mbit/s | on wifi");
  });

  test("speeds forgotten, and why; the learner failing", () => {
    assert.equal(log.veraLogText("player", "netForgot", { reason: "after an update" }), "Learned speeds forgotten | after an update");
    assert.equal(log.veraLogText("player", "netForgot", { reason: "from Settings" }), "Learned speeds forgotten | from Settings");
    assert.equal(log.veraLogText("player", "netForgot", { reason: "unreadable" }), "Learned speeds forgotten | unreadable");
    assert.equal(log.veraLogText("player", "netError", { error: "ClassCastException" }), "Connection speed learning failed | ClassCastException");
    assert.equal(log.veraLogText("player", "netError", { error: "TypeError" }), "Connection speed learning failed | TypeError");
  });

  test("a pick says its target, the limit applied and an early start; a playback what the learner made of its stalls", () => {
    assert.equal(log.veraLogText("player", "pick", { pickHow: "best", pickReason: "target", res: 1080, target: 1080, cap: 150, early: true }),
      "Picked stream | how best | why target | 1080p | target 1080p | started early | limit 15 Mbit/s");
    assert.equal(log.veraLogText("player", "trouble", { stalls: 2, lineMbps: 22, netCounted: 1, netHost: 1 }),
      "Playback trouble | measured 22 Mbit/s | 1 stall counted against the network | 1 stall put down to the server | 2 stalls");
    // (out of range or not a resolution: left out)
    assert.deepEqual({ ...log.veraLogDetails({ target: 1000, cap: 30000, lineMbps: -1, early: "yes" }) }, {});
  });

  test("started early goes with the Play that launched, never by title", () => {
    const plugin = readFileSync(join(repoRoot, "dxbi.plugin.js"), "utf8");
    assert.doesNotMatch(coreSrc, /startedEarly/);
    assert.match(coreSrc, /early: early === true \|\| undefined/);
    // (computer: quickStart alone is why the wait stopped, not the timeout; the limit and target of that pick go with it)
    assert.match(plugin, /veraEarly = !!veraNow && choice\.how !== "same" && choice\.how !== "similar" && !settled && !veraTimedOut;/);
    assert.match(plugin, /\{ early: veraEarly && picked\.item === veraFirstPick, \.\.\.veraPickAt \}/);
    // (phone: the answer says early; only the screen's own Just press Play, from that answer, hands it back with its Play)
    assert.match(plugin, /const veraEarly = !!veraNow && !!choice && choice\.how !== "same" && choice\.how !== "similar" && !settled;/);
    assert.doesNotMatch(plugin, /if \(veraEarly && typeof veraPick !== "undefined" && typeof veraPick\.noteEarly === "function"\) veraPick\.noteEarly\("phone"/, "noted with the Play, not every answer");
    assert.match(plugin, /early: veraEarly,\n/);
    assert.match(plugin, /const veraEarly = arguments\[4\] === true;/);
    assert.match(plugin, /const veraPlayedEarly = veraEarly === true && veraHowPlayed !== "manual" && veraHowPlayed !== "fallback";/);
    assert.match(plugin, /\{ early: veraPlayedEarly, cap: veraAt \? veraAt\.cap : veraPs\.veraCap, target: veraAt \? veraAt\.target : veraPs\.veraTarget \}/);
    // (an older answer's pick is still that answer's: its how, options, limit and target, by the answer's own number,
    // never the newest answer that picked the same link)
    assert.match(plugin, /const veraAnswer = quickPlay\.veraPhoneAnswer = \(quickPlay\.veraPhoneAnswer \|\| 0\) \+ 1;/);
    assert.match(plugin, /veraPicks\.set\(veraAnswer, \{ key: veraShownId \+ "\|" \+ String\(choice\.item\.st\.deepLinks\.player \|\| ""\), how: choice\.how, options, cap: veraCapNow, target: options\._target \}\);/);
    assert.match(plugin, /answer: veraAnswer,\n/);
    assert.match(plugin, /quickPlay\.veraPhonePicks\.get\(veraWant\.answer\)/);
    assert.match(plugin, /const veraAt = veraFromAnswer && veraKeyOf && veraFromAnswer\.key === veraKeyOf \? veraFromAnswer/);
    assert.doesNotMatch(plugin, /veraPhonePicks\.get\(veraVid/);
    const models = readFileSync(join(repoRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/Models.kt"), "utf8");
    assert.match(models, /mapIndexed\(StreamOption::from\)\.map \{ it\.copy\(veraAnswer = o\.optInt\("answer"\)\) \}/);
    assert.doesNotMatch(plugin, /veraPs\.veraEarly/);
    const detail = readFileSync(join(repoRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/DetailScreen.kt"), "utf8");
    const waiting = readFileSync(join(repoRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/detail/VeraDetailPlayback.kt"), "utf8");
    assert.match(waiting, /onPlay\(pick, waitingFromStart, c\.early && !c\.sameAsLastTime && !veraLate\)/);
    assert.match(detail, /\{ option, fromStart, early -> play\(option, fromStart = fromStart, veraEarly = early\) \}/);
    assert.match(detail, /veraEarly = veraEarly && !veraManual, onPhone = tvConnected && !onTv, /);
    const stremio = readFileSync(join(repoRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/Stremio.kt"), "utf8");
    assert.match(stremio, /dx\("phone\.play", option\.index, veraManual, option\.veraWant\(\), veraToken, veraEarly,/);
    assert.match(stremio, /\.apply \{ if \(veraAnswer > 0\) put\("answer", veraAnswer\) \}/);
    const tvjs = readFileSync(join(repoRoot, "tv/app/src/main/assets/dxbi-tv.js"), "utf8");
    assert.match(tvjs, /veraNetBudget: \(\) => \{ try \{[^\n]*catch \(e\) \{ return \{ error:/);
    // (logPlay with { early }: a pick entry says so; without, it doesn't)
    const added = [];
    const p = picker({ manual: 0, adaptive: false, budget: null, bridge: false, target: "1080", veraLog: { add: (kind, code, d) => added.push([kind, code, d]) } });
    const x = { name: "x", hint: {}, d: { instant: true, res: 1080, rate: 6, rateEst: true, langs: ["English"] } };
    p.logPlay("phone.play", "tt1", "best", x, [x], {}, { early: true });
    p.logPlay("phone.play", "tt1", "manual", x, [x], {});
    assert.equal(added[0][2].early, true);
    assert.equal(added[0][2].target, 1080);
    assert.equal(added[1][2].early, undefined);
    // (the limit and target the pick was made under, not what they are by the time it launches)
    p.logPlay("phone.play", "tt1", "best", x, [x], {}, { cap: 15, target: 0 });
    assert.equal(added[2][2].cap, 150);
    assert.equal(added[2][2].target, undefined);
  });

  test("every stat the Android side sends for these is one the rules keep", () => {
    const keys = new Set();
    const lowered = netSpeed.slice(netSpeed.indexOf("val stats = mutableMapOf"), netSpeed.indexOf('"player", "netLowered"'));
    const sent = lowered + netSpeed.split("\n").filter((l) => /VeraCrashLog\.record\(/.test(l)).join("\n");
    for (const m of sent.matchAll(/"(\w+)" to |stats\["(\w+)"\]/g)) keys.add(m[1] || m[2]);
    for (const m of playback.matchAll(/out\["(lineMbps|netCounted|netHost)"\]/g)) keys.add(m[1]);
    for (const k of ["reason", "network", "cap", "capWas", "stallMbps", "lineMbps", "netCounted", "netHost"]) assert.ok(keys.has(k), k);
    const sample = { reason: "from Settings", network: "vpn", cap: 60, capWas: 138, stallMbps: 1, lineMbps: 4, netCounted: 1, netHost: 2 };
    for (const k of keys) assert.ok(Object.hasOwn(log.veraLogDetails(sample), k), `${k} is kept by veraLogDetails`);
    for (const code of ["netLowered", "netForgot", "netError"]) assert.match(netSpeed, new RegExp(`"player", "${code}"`));
  });

  test("the picker's own log lines: [vera:cap] when the limit changes, [vera:pick] with the target and early starts", () => {
    const lines = [];
    const settings = { veraMaxRate: "15", veraAdaptiveRate: true, veraHdrScreen: "yes", veraTargetRes: "1080", veraStreamPrefer: "" };
    let budget = { cap: 13.8, bucket: "vpn", mbps: 23 };
    const window = { matchMedia: () => ({ matches: true }), __dxbiTv: { deviceInfo: () => ({ phone: true }), veraNetBudget: () => budget } };
    // (the problem log's own allowlist, as the built plugin has it: log-redact.js's VERA_LOG_ERRORS)
    const VERA_LOG_ERRORS = new Set(["TypeError", "SyntaxError"]);
    const p = createStreamPicker({ settings, win: window, logErrors: VERA_LOG_ERRORS, log: (tag, info) => lines.push([tag, info]) }).veraPick;
    assert.equal(p.cap(), 15);
    assert.equal(p.net(), 13.8);
    assert.equal(p.net(), 13.8);
    budget = { cap: 6, bucket: "vpn", mbps: 10 };
    assert.equal(p.net(), 6);
    const caps = lines.filter((l) => l[0] === "[vera:cap]");
    assert.equal(caps.length, 2, "once per change");
    assert.equal(caps[1][1].net, 6);
    assert.equal(caps[1][1].cap, 15);
    assert.equal(caps[1][1].soft, true);
    // (REV 144, fix 3: a budget above the manual limit still changes the soft one, so it's logged)
    budget = { cap: 20, bucket: "vpn", mbps: 40 };
    assert.equal(p.net(), 20);
    assert.equal(p.net(), 20);
    assert.equal(lines.filter((l) => l[0] === "[vera:cap]").length, 3, "once per change, not per read");
    // (switched off: no stale network fields)
    settings.veraAdaptiveRate = false;
    assert.equal(p.net(), 0);
    assert.equal(p.budgetSeen, null);
    settings.veraAdaptiveRate = true;
    // (the bridge's own catch answers { error }, as dxbi-tv.js does: logged once per kind, like a throw)
    window.__dxbiTv.veraNetBudget = () => ({ error: "SyntaxError" });
    assert.equal(p.net(), 0, "the bridge failing: no network limit");
    assert.equal(p.cap(), 15, "Biggest stream to pick still");
    assert.equal(p.net(), 0);
    assert.equal(lines.filter((l) => l[0] === "[vera:cap]" && l[1].error === "SyntaxError").length, 1);
    window.__dxbiTv.veraNetBudget = () => { throw new TypeError("bridge gone"); };
    assert.equal(p.net(), 0);
    assert.ok(lines.some((l) => l[0] === "[vera:cap]" && l[1].error === "TypeError"));
    // (Codex round 5: a kind the problem log doesn't keep is "UnknownError", once, however it's named)
    window.__dxbiTv.veraNetBudget = () => ({ error: "WeirdBridgeFailure" });
    assert.equal(p.net(), 0);
    window.__dxbiTv.veraNetBudget = () => ({ error: "OtherOddFailure" });
    assert.equal(p.net(), 0);
    assert.equal(lines.filter((l) => l[0] === "[vera:cap]" && l[1].error === "UnknownError").length, 1);
    assert.ok(!lines.some((l) => l[0] === "[vera:cap]" && /Weird|Odd/.test(String(l[1].error))));
    p.noteEarly("phone", "tt1", { d: { res: 1080 } });
    p.noteEarly("phone", "tt1", { d: { res: 1080 } });
    assert.equal(lines.filter((l) => l[0] === "[vera:pick]" && l[1].early).length, 1, "once per place and title");
    const twin = (res) => ({ name: `${res}p`, hint: {}, d: { instant: true, res, size: 2e9, rate: 6, rateEst: true, langs: ["English"] } });
    assert.equal(p.whyAhead(twin(1080), twin(2160), {}), "target");
    const info = p.trace("phone", "tt1", "best", [twin(2160), twin(1080)], twin(1080), {});
    assert.equal(info.chosen.target, 1080);
  });
});
