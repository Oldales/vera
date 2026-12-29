// REV 88: the phone's player, phase one: a lost connection retried instead of closing, bigger buffers, and how a streamed
// playback went in the problem log (vera/android/VeraPlayback.kt, vera/android/VeraCrashLog.kt, vera/sync/log-redact.js,
// the REV 88 section of vera/mobile.mjs)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { veraBandwidthOrder } from "../../bridge/playback-session.js";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { runInNewContext } from "node:vm";
import { androidKtPath, repoRoot as _veraRepoRoot } from "../repo.mjs";

const shared = readFileSync(new URL("../../sync/log-redact.js", import.meta.url), "utf8");
const log = runInNewContext(shared + "\n({ veraLogText, veraLogDetails, veraLogFingerprint })", { TextDecoder, atob });
const playback = readFileSync(androidKtPath("VeraPlayback.kt"), "utf8");
const loadControl = readFileSync(androidKtPath("VeraLoadControl.kt"), "utf8");
const healthEngine = readFileSync(resolve(_veraRepoRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/playback/PlaybackHealthEngine.kt"), "utf8");
const playbackAll = `${playback}\n${healthEngine}`;

describe("REV 88: what the problem log says of a streamed playback", () => {
  test("a playback with trouble: its numbers and fixed words, after where it was", () => {
    assert.equal(log.veraLogText("player", "trouble", { title: "tt0111161", position: 3723, length: 8520, startSeconds: 7,
      stalls: 3, stallSeconds: 14, stallMax: 9, retries: 4, recoveries: 1, recoverySeconds: 12, outcome: "recovered",
      cause: "timeout", network: "wifi", aheadSeconds: 8, mbps: 12, downMbps: 42, stallMbps: 9, ttfbMs: 650, streamKind: "http", traits: "hevc, 2160p" }),
    "Playback trouble | tt0111161 | at 1:02:03 of 2:22:00 | start 7 s | 3 stalls, 14 s, longest 9 s | 4 retries | " +
      "1 reconnect in 12 s | recovered | cause timeout | on wifi | 8 s buffered | 12 Mbit/s | down 42 Mbit/s | at stall 9 Mbit/s | ttfb 650 ms | http | hevc, 2160p");
    // (one of each)
    assert.equal(log.veraLogText("player", "trouble", { stalls: 1, retries: 1, recoveries: 2 }), "Playback trouble | 1 stall | 1 retry | 2 reconnects");
  });

  test("a failure says how it went before it", () => {
    assert.equal(log.veraLogText("player", "failed", { errorCode: 2001, retries: 9, outcome: "gave up", cause: "no network", network: "no network" }),
      "Player stream failed | 9 retries | gave up | cause no network | on no network | code 2001 (connection failed)");
  });

  test("words that aren't the fixed ones, and numbers out of range, stay out", () => {
    const d = log.veraLogDetails({ outcome: "recovered https://x.example", cause: "Connection reset by peer 1.2.3.4", network: "MyHomeWifi",
      stalls: -1, mbps: 99999, downMbps: -5, stallMbps: 3000, ttfbMs: 90000, startSeconds: 1.5, day: "2026-13-01", minutes: 5000, retries: "3" });
    assert.deepEqual(Object.keys(d), []);
    for (const word of ["recovered", "reopened", "gave up", "closed while reconnecting", "closed before start"])
      assert.equal(log.veraLogDetails({ outcome: word }).outcome, word);
  });

  test("the Kotlin side's causes are the log's", () => {
    const words = [...playback.matchAll(/^\s+[A-Z_0-9]+\("([^"]+)"/gm)].map(m => m[1]);
    assert.ok(words.length >= 19, String(words.length));
    for (const word of words) assert.equal(log.veraLogDetails({ cause: word }).cause, word, word);
    for (const word of ["wifi", "mobile data", "ethernet", "vpn", "no network", "other"]) {
      assert.ok(playback.includes(`"${word}"`), word);
      assert.equal(log.veraLogDetails({ network: word }).network, word);
    }
    for (const word of ["recovered", "reopened", "gave up", "closed while reconnecting", "closed before start"])
      assert.ok(playbackAll.includes(`"${word}"`), word);
  });

  test("REV 104: a day's play times, medians in ms", () => {
    const read = path => readFileSync(resolve(_veraRepoRoot, "tv/app/src", path), "utf8");
    const main = file => read("main/java/com/notdxbi/dxbi/tv/" + file);
    const text = log.veraLogText("player", "daily", { day: "2026-11-28", playbacks: 4, minutes: 95, timedPlays: 3, playMs: 2840,
      timedResumes: 1, resumeMs: 1910, pickMs: 1200, linkMs: 310, pageMs: 420, openMs: 150, frameMs: 760, ttfbMs: 230, slowestMs: 5100 });
    assert.equal(text, "Streamed playbacks | on 2026-11-28 | 4 playbacks | 95 min | ttfb 230 ms | play 2840 ms (3 timed) | " +
      "resume 1910 ms (1 timed) | pick 1200 ms | link 310 ms | page 420 ms | open 150 ms | first frame 760 ms | slowest 5100 ms");
    assert.equal(log.veraLogDetails({ playMs: 700000, pickMs: -1, frameMs: 12.5 }).playMs, undefined);
    // (every name the phone sends is one the log keeps)
    const keys = [...main("diagnostics/VeraCrashLog.kt").match(/VERA_TIMING_KEYS = setOf\(([^)]*)\)/)[1].matchAll(/"(\w+)"/g)].map(m => m[1]);
    assert.equal(keys.length, 11);
    for (const key of keys) assert.equal(log.veraLogDetails({ [key]: 5 })[key], 5, key);
    assert.match(read("main/java/com/notdxbi/dxbi/tv/Bridge.kt"), /VeraPlayTiming\.handedOver\(json\)/);
    assert.match(read("main/java/com/notdxbi/dxbi/tv/playback/VeraPlayback.kt"), /VeraPlayTiming\.opened\(\)/);
    assert.match(read("main/java/com/notdxbi/dxbi/tv/playback/VeraPlayback.kt"), /VeraPlayTiming\.firstFrame\(activity, throughput\.ttfbMs\(\), network\)/);
  });

  test("a day's count: one entry a day, never folded into another day's", () => {
    const day = d => log.veraLogText("player", "daily", { day: d, playbacks: 5, minutes: 212 });
    assert.equal(day("2026-11-26"), "Streamed playbacks | on 2026-11-26 | 5 playbacks | 212 min");
    assert.equal(log.veraLogText("player", "daily", { day: "2026-11-26", playbacks: 1, minutes: 0 }), "Streamed playbacks | on 2026-11-26 | 1 playback | 0 min");
    const fp = text => log.veraLogFingerprint("player", text);
    assert.notEqual(fp(day("2026-11-26")), fp(day("2026-11-27")));
    // (the numbers still fold: a resent day is the same entry)
    assert.equal(fp(day("2026-11-26")), fp(log.veraLogText("player", "daily", { day: "2026-11-26", playbacks: 6, minutes: 230 })));
    // (two troubled playbacks of a title stay two entries by where each closed)
    const at = position => fp(log.veraLogText("player", "trouble", { title: "tt1", position, stalls: 2 }));
    assert.notEqual(at(600), at(1200));
  });
});

describe("REV 88: the phone player's values (VeraPlayback.kt)", () => {
  test("buffers: 50/90/1/3 s, a share of the heap, 10 s behind when that takes under a quarter of it", () => {
    assert.match(loadControl, /\.setBufferDurationsMs\(50_000, 90_000, 1_000, 3_000\)/);
    assert.match(playback, /val backMs = VeraSlowStart\.backMs\(bytes\.toLong\(\), health\.fileMbps\(\), heavy\)/);
    assert.match(playback, /VeraLoadControl\(veraLoadControl\(bytes, backMs\), fresh = stream\.optBoolean\("veraSlowStart"\)\)/);
    assert.match(loadControl, /\.setBackBuffer\(backMs, true\)/);
    assert.match(playback, /contains\("2160p"\) \|\| REMUX_REGEX\.containsMatchIn\(/);
    assert.match(playback, /val REMUX_REGEX = Regex\("remux\\\\b", RegexOption\.IGNORE_CASE\)/);
    assert.match(playback, /isLowRamDevice != false \|\| heap < 384L \* MIB\) C\.LENGTH_UNSET/);
    assert.match(playback, /\(heap \* 0\.32\)\.toLong\(\)\.coerceIn\(144L \* MIB, 192L \* MIB\)/);
    assert.match(loadControl, /\.setPrioritizeTimeOverSizeThresholds\(false\)/);
    assert.match(playback, /sources\.setLoadOnlySelectedTracks\(true\)/);
    assert.match(playback, /exo\.setWakeMode\(C\.WAKE_MODE_NETWORK\)/);
  });

  test("retries: only the stream's own link; a minute, two offline; refused once; fatal at once", () => {
    // (a subtitle file keeps the player's own)
    assert.match(playback, /if \(info\.loadEventInfo\.dataSpec\.uri\.toString\(\) != url\) return super\.getRetryDelayMsFor\(info\)/);
    assert.match(healthEngine, /EPISODE_MS = 60_000L/);
    assert.match(healthEngine, /OFFLINE_MS = 120_000L/);
    assert.match(healthEngine, /longArrayOf\(500, 1000, 2000, 4000, 8000\)/);
    assert.match(healthEngine, /cause\.refused -> if \(\+\+refusals <= 1\) RetryDecision\.RetryAfter\(1000L\) else RetryDecision\.GiveUp/);
    // (not playing yet: 15 s, so the page's spare streams come as soon as before; playing: a minute, and only once little is left)
    assert.match(healthEngine, /!snapshot\.playing -> if \(now - maxOf\(since, snapshot\.backAt\) > START_MS\) RetryDecision\.GiveUp/);
    assert.match(healthEngine, /now - maxOf\(since, snapshot\.backAt\) > EPISODE_MS && snapshot\.aheadMs < LOW_AHEAD_MS -> RetryDecision\.GiveUp/);
    assert.match(healthEngine, /START_MS = 15_000L/);
    assert.match(healthEngine, /if \(!isOwnFatal \|\| !isFatalTransient \|\| reopened \|\| !playing\) \{/);
    assert.match(healthEngine, /cause\.fatal -> RetryDecision\.GiveUp/);
    assert.match(playback, /if \(retryTracker\.shouldKeepRetrying\(\)\) Int\.MAX_VALUE else super\.getMinimumLoadableRetryCount\(dataType\)/);
    // (an error Vera doesn't know keeps Media3's own handling: never stricter than before)
    assert.match(healthEngine, /!cause\.transient -> RetryDecision\.DelegateDefault/);
    assert.match(healthEngine, /known = cause != VeraCause\.OTHER && cause != VeraCause\.HTTP_OTHER/);
    assert.match(healthEngine, /coerceIn\(1, 30\)\?\.times\(1000\)/);
    // (OkHttp: 10 s to connect, 15 s for a cold debrid link's first byte; a server ignoring Range past 64 MiB fails)
    assert.match(playback, /connectTimeout\(10, TimeUnit\.SECONDS\)\s*\.readTimeout\(15, TimeUnit\.SECONDS\)/);
    assert.match(playback, /response\.code == 200 && from > RANGE_IGNORED_FROM/);
    assert.match(playback, /RANGE_IGNORED_FROM = 64L \* MIB/);
  });

  test("only a stream from the internet, played as one file", () => {
    assert.match(playback, /val streaming = !saved && !stream\.optBoolean\("torrent"\) && stream\.optString\("offline"\)\.isEmpty\(\) &&/);
    assert.match(playback, /Util\.inferContentType\(it\) == C\.CONTENT_TYPE_OTHER/);
  });

  test("REV 91: passive wire-throughput wrapper filters strictly to main URL and avoids backpressure bias", () => {
    assert.match(playback, /private class VeraCountingDataSource\(/);
    assert.match(playback, /tracked = dataSpec\.uri\.toString\(\) == trackedUrl/);
    assert.match(playback, /IDLE_RESET_MS = 80L/);
    assert.match(playback, /WARMUP_BYTES = 512L \* 1024/);
    assert.match(playback, /MIN_BURST_BYTES = 1024L \* 1024/);
    assert.match(healthEngine, /out\["downMbps"\] = it\.roundToInt\(\)\.coerceIn\(0, 2000\)/);
    assert.match(healthEngine, /out\["stallMbps"\] = it\.roundToInt\(\)\.coerceIn\(0, 2000\)/);
    assert.match(healthEngine, /out\["ttfbMs"\] = it\.toInt\(\)\.coerceIn\(0, 60000\)/);
  });
});

const root = (process.env.VERA_ANDROID_BUILD || _veraRepoRoot);
describe("REV 88: the patched apps", { skip: !root && "VERA_ANDROID_BUILD not set" }, () => {
  const read = path => readFileSync(resolve(root, "tv/app/src", path), "utf8");
  const main = file => read("main/java/com/notdxbi/dxbi/tv/" + file);

  test("the player hooks wire both phone and TV through VeraPlayback", () => {
    const player = main("PlayerActivity.kt");
    assert.match(player, /\.followRedirects\(true\)\n\s+\.addNetworkInterceptor\(VeraMediaGuard\(stream\)\)\n\s+\.addNetworkInterceptor\(streamHeaderInterceptor\)\n[^\n]*\n\s+\.let \{ extras\?\.http\(it\) \?: it\.build\(\) \}/);
    assert.match(player, /\.setMediaSourceFactory\(extras\?\.sources\(ownText\) \?: ownText\)\n[^\n]*\n\s+\.also \{ extras\?\.player\(it, veraSources\) \}/);
    assert.match(player, /override fun onPlayerError\(error: PlaybackException\) \{\n[^\n]*\n[^\n]*\n\s+if \(extras\?\.failed\(error\) \{ veraPlayerFailed\(it\) \} == true\) return\n\s+veraPlayerFailed\(error\)/);
    assert.match(player, /stats = extras\?\.failureStats\(\)\)/);
    assert.match(player, /extras\?\.closing\(position, duration\) \/\/ Vera \(REV 88\)\n\s+if \(extras\?\.keep\(position, duration, ended, creditsAt, closing = true, atZero = atZero\) == true\) return false\s+return PlaybackBus\.closed\(/);
    assert.match(player, /exo\.playbackState == Player\.STATE_BUFFERING \|\| extras\?\.waiting == true/);
    // (a closed or replaced player lets go of its buffer at once)
    assert.match(player, /private fun veraLetGo\(\) \{\n\s+val phoneExtras = extras \?: return/);
    assert.match(player, /if \(torrent\) TorrentEngine\.close\(\)\n\s+veraLetGo\(\)\n\s+PlaybackBus\.completeHandoff\(incomingHandoffToken, seamless = false\)[\s\S]{0,120}finish\(\)/);
    // (a replaced player lets go of its decoder on a TV too)
    assert.match(player, /if \(torrent && !nextIsTorrent\) TorrentEngine\.close\(\)\n\s+veraLetGo\(\)\n(?:\s*\/\/[^\n]*\n)?\s+if \(::controls\.isInitialized\) controls\.release\(\)\n\s+playerView\.player = null\n\s+player\?\.release\(\)\n\s+player = null\n\s+signStage\?\.release\(\)\n\s+if \(keepWindow && !inPip\)/);
    assert.match(player, /PlaybackBus\.onPlayerShown\(this, incomingHandoffToken, startingToken, veraPlaybackId\)\n\s+finishReplacedPlayer\(\)/);
    assert.match(player, /this \$\{if \(phone\) "phone" else "TV"\} can't decode/);
    const hooks = main("PhoneHooks.kt");
    assert.match(hooks, /fun http\(builder: okhttp3\.OkHttpClient\.Builder\): okhttp3\.OkHttpClient = builder\.build\(\)/);
    assert.match(hooks, /\): Boolean = false/);
    const tvPhone = read("tv/java/com/notdxbi/dxbi/tv/Phone.kt");
    assert.match(tvPhone, /fun player\(host: PlayerHost, stream: JSONObject\): PlayerHooks\? = TvPlayerHooks\(host, stream\)/);
    assert.match(tvPhone, /VeraPlayback\(host, stream, saved = false, tv = true\)/);
    assert.match(tvPhone, /override fun subtitleId\(source: String, index: Int\): String = "\$source:\$index"/);
    const phone = read("mobile/java/com/notdxbi/dxbi/tv/PhonePlayer.kt");
    assert.match(phone, /VeraPlayback\(host, stream, saved = veraSavedId != null(?:, prepareSwitch = ::prepareSwitchOffer)?\)/);
    assert.match(phone, /this\.exo = exo\n[\s\S]{0,300}veraSkipTimes\.start\(\)\n\s+veraPlayback\.controls = controls\n\s+veraPlayback\.started\(exo\)/);
    assert.match(phone, /override fun release\(\) \{\n\s+veraPlayback\.release\(\)/);
    assert.match(phone, /veraPlayback\.dataSource\(online\)/);
    const mainPlayback = read("main/java/com/notdxbi/dxbi/tv/playback/VeraPlayback.kt");
    assert.ok(mainPlayback.includes("internal class VeraPlayback("));
    assert.match(mainPlayback, /if \(!tv\) exo\.setWakeMode\(C\.WAKE_MODE_NETWORK\)/);
    assert.match(mainPlayback, /veraTvBufferBytes\(/);
    assert.match(mainPlayback, /veraTvDowngradeToast\(/);
    assert.match(mainPlayback, /"Press Back to close"/);
  });

  test("a native entry's numbers reach the page's log", () => {
    const page = read("main/assets/dxbi-tv.js");
    assert.match(page, /length, where, stats(?:, version)? \} = entry;[\s\S]{0,120}window\.veraLog\?\.add\(kind, code, \{ \.\.\.\(stats && typeof stats === "object" \? stats : \{\}\), at,/);
  });

  // (Kotlin behavioral checks for VeraNativeQueue.tally, VeraThroughput, and VeraNetSpeedCore now live in Gradle JUnit:
  // VeraCrashLogTest.kt, VeraThroughputTest.kt, and VeraNetSpeedTest.kt.)

  test("REV 92: adaptive budget bridge, bandwidth retry order, and TV+Phone setting wiring", async () => {
    assert.match(main("Bridge.kt"), /@JavascriptInterface\n\s+fun veraNetBudget\(token: String\): String = if \(!allowed\(token\)\) "\{\}" else Phone\.netBudget\(activity\)/);
    assert.match(read("mobile/java/com/notdxbi/dxbi/tv/Phone.kt"), /fun netBudget\(context: Context\): String = VeraNetSpeed\.budgetJson\(context\)/);
    assert.match(read("tv/java/com/notdxbi/dxbi/tv/Phone.kt"), /fun netBudget\(context: Context\): String = VeraNetSpeed\.budgetJson\(context\)/);
    assert.match(main("PlayerActivity.kt"), /extras\?\.bandwidthFailed\(\) == true && veraBlamesConnection\(error\.errorCode\) && hasVeraSpare\(stream\) &&\s+!veraServerSaidNo\(stream, error\.errorCode, error\.cause, veraOnline\(\)\)\) "ERROR_CODE_IO_VERA_BANDWIDTH"/);
    assert.ok(read("main/java/com/notdxbi/dxbi/tv/playback/VeraNetSpeed.kt").includes("internal object VeraNetSpeed"));
    assert.match(read("main/java/com/notdxbi/dxbi/tv/phone/ui/settings/VeraSettingsCatalog.kt"), /"veraMaxRate", "veraAdaptiveRate", "veraHdrScreen"[\s\S]{0,200}Group\("Torrents"[^\n]*\n\s*Group\("Reset", listOf\("go\.forgetSpeeds", "go\.forgetFails"\)\)\),/);

    // End-to-end VM check of dxbi-tv.js closeHandoff -> veraBandwidthOrder on ERROR_CODE_IO_VERA_BANDWIDTH
    const page = read("main/assets/dxbi-tv.js");
    const playbackObj = page.slice(page.indexOf("    const playback = {"), page.indexOf("    };\n", page.indexOf("    const playback = {")));
    assert.ok(!playbackObj.includes("veraNextRates"), "veraNextRates stays off playback / native.play");
    assert.ok(!playbackObj.includes("veraMaxRetryMbps"), "veraMaxRetryMbps stays off playback / native.play");

    assert.ok(page.includes("function veraBandwidthOrder("), "veraBandwidthOrder in dxbi-tv.js");
    const bwOrder = veraBandwidthOrder;
    const rates = { "#/player/a": 24, "#/player/b": 19, "#/player/c": 12, "#/player/d": 8 };
    // 24 Mbps failed -> 0.70 * 24 = 16.8 Mbps -> #/player/c (12) and #/player/d (8) move ahead of #/player/b (19)
    assert.deepEqual([...bwOrder(["#/player/b", "#/player/c", "#/player/d"], rates, 16.8)], ["#/player/c", "#/player/d", "#/player/b"]);
    // Without a bandwidth failure (maxMbps = 0), original order is preserved
    assert.deepEqual([...bwOrder(["#/player/b", "#/player/c", "#/player/d"], rates, 0)], ["#/player/b", "#/player/c", "#/player/d"]);
  });
});
