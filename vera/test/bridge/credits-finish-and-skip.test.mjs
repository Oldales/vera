// Formerly vera/test/rev140.test.mjs (REV 140)
// REV 140: an episode left as its credits start is watched (and never started over unwatched by Stremio's core), Stremio's
// 1 ms "up next" place on the next episode isn't a start, and Skip credits is a button only for those who turn it on.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { veraFinished } from "../../bridge/playback-session.js";
import { veraPlace, veraProgress } from "../../bridge/views.js";
import { androidKtPath, repoRoot } from "../repo.mjs";

const read = (rel) => readFileSync(join(repoRoot, rel), "utf8").replace(/\r\n/g, "\n");
const tv = read("tv/app/src/main/assets/dxbi-tv.js");
const engine = read("tv/app/src/main/assets/dxbi-engine.js");
const plugin = read("dxbi.plugin.js");
const player = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/PlayerActivity.kt");

test("closed as the credits start, or a few seconds before, is finished; well before them isn't", () => {
  const dur = 2880000; // 48 min, credits at 41:00 (85%)
  assert.equal(veraFinished(2460000, dur, false, null, [2460, 0]), true, "right at the credits");
  assert.equal(veraFinished(2452000, dur, false, null, [2460, 0]), true, "8 s before them: the times are a few seconds off");
  assert.equal(veraFinished(2445000, dur, false, null, [2460, 0]), false, "15 s before them: still the episode");
  assert.equal(veraFinished(2300000, dur, false, null, [2460, 0]), false);
  // (the page's and the player's credits times: either counts, so the earlier one the viewer saw does)
  assert.equal(veraFinished(2380000, dur, false, null, [2460, 2385]), true);
  assert.equal(veraFinished(2380000, dur, false, null, [0, 2385]), true);
  assert.equal(veraFinished(2380000, dur, false, null, [2460, 600]), false, "a first-half time is ignored");
  assert.equal(veraFinished(680000, 1340000, false, null, 672), false, "two episodes in one file: the first one's credits aren't the end");
  // (90%: Stremio's own line, past which its core starts the episode over)
  assert.equal(veraFinished(dur * 0.9, dur, false, null, [0, 0]), true);
  assert.equal(veraFinished(dur * 0.9 - 1000, dur, false, null, [0, 0]), false);
  assert.equal(veraFinished(0, dur, false, null, [2460, 0]), false, "no place: never");
  assert.equal(veraFinished(dur, dur, true, "boom", [2460, 0]), false, "a failed stream never");
  // (a short clip: the slack is at most 2% of it, and the close past half way; credits before 60% don't count)
  assert.equal(veraFinished(100, 20000, false, null, [13, 0]), false, "a 20 s extra closed at once");
  assert.equal(veraFinished(12700, 20000, false, null, [13, 0]), true, "within its 2% (0.4 s)");
  assert.equal(veraFinished(12500, 20000, false, null, [13, 0]), false, "past its 2%");
  assert.equal(veraFinished(13000, 20000, false, null, [13, 0]), true);
  assert.equal(veraFinished(11500, 20000, false, null, [11, 0]), false, "credits at 55%");
});

test("the TV marks a finished close watched too; only the phone's title page follows it", () => {
  assert.match(tv, /\/\/ \(REV 140: the TV too[^\n]*\n\s+if \(finished\) \{\n(?:\s+\/\/[^\n]*\n)*\s+if \(!ended && durationMs > 0 && timeMs <= durationMs \* 0\.9\) tv\.onProgress\(Math\.ceil\(durationMs \* 0\.95\)/);
  assert.match(tv, /if \(phone && api\.engine\.hasAfterPlaying\(\) && /);
});

test("moving on from the Up next card counts as the episode's end", () => {
  const calls = player.match(/finishWith\(ended = true, next = true\)/g) || [];
  assert.equal(calls.length, 4, "the card's button (phone and TV), its countdown");
  assert.doesNotMatch(player, /finishWith\(next = true\)/);
});

test("a close brought back to 0:00 while playing tells Stremio's core synchronously (no pre-onProgress await)", async () => {
  assert.doesNotMatch(tv, /veraReachMs/, "veraReachMs removed in Phase 0 (replaced by live ActionPlayer::Seek in A1)");
  assert.match(tv, /if \(active && active\.playbackId === c\.playbackId\) active\.veraAtZero = c\.veraAtZero === true;/);
  assert.match(player, /val atZero = !ended && error == null && veraFailed == null && positionMs == null && exo != null && veraRendered && posNow <= 0L/);
  assert.match(read("tv/app/src/main/java/com/notdxbi/dxbi/tv/PlaybackBus.kt"), /\.apply \{ if \(veraAtZero\) put\("veraAtZero", true\) \}/);
  // (run the close's synchronous veraAtZero Seek lines right before tv.onProgress)
  const a = tv.indexOf("      if (!error && durationMs > 0 && timeMs === 0 && closing.veraAtZero === true && !closing.coreLate) {"), b = tv.indexOf("      if (timeMs > 0 && !error) tv.onProgress(timeMs, durationMs, true, playbackId);\n", a);
  assert.ok(a > 0 && b > a);
  const body = tv.slice(a, b);
  assert.doesNotMatch(body, /\bawait\b/, "no await before tv.onProgress in closeHandoff");
  const run = ({ timeMs, durationMs = 1320000, error = null, closing }) => {
    const sent = [];
    const fn = vm.runInNewContext(`((timeMs, durationMs, error, closing, dispatch) => { ${body} })`, { Math });
    const all = [];
    fn(timeMs, durationMs, error, closing, (x) => all.push(JSON.parse(JSON.stringify(x.args))));
    all.forEach((x, i) => { if (x.action === "Seek") { assert.deepEqual(all[i + 1], { action: "PausedChanged", args: { paused: true } }); sent.push(x.args); } });
    return sent;
  };
  // (back to 0:00 while playing: told; a close before the start, or after a failure: never)
  assert.deepEqual(run({ timeMs: 0, closing: { veraAtZero: true } }), [{ time: 0, duration: 1320000, device: "dxbi-tv" }]);
  assert.equal(run({ timeMs: 0, closing: {} }).length, 0);
  assert.equal(run({ timeMs: 0, closing: { veraAtZero: true, coreLate: true } }).length, 0, "nor while the core has another episode");
  assert.equal(run({ timeMs: 0, error: "boom", closing: { veraAtZero: true } }).length, 0);
  assert.equal(run({ timeMs: 500000, closing: { veraAtZero: true } }).length, 0);
  // (P2-2: live ActionPlayer::Seek on explicit seek flag and backward/forward discontinuity, never Seek(0) on a normal 0:00 start)
  assert.match(player, /pendingSeekReport = true/);
  assert.match(player, /if \(flushSeek && !ended && error == null/);
  assert.match(tv, /if \(time > 0 \|\| isSeek\)/);
  assert.match(tv, /const jumped = isSeek \|\| delta < 0 \|\| delta > Math\.max\(15000, elapsed \* 2\);/);
});

test("Stremio's 1 ms up-next place isn't a start on the phone's title pages, Continue Watching or Library", () => {
  assert.equal(veraPlace(1), 0);
  assert.equal(veraPlace(999), 0);
  assert.equal(veraPlace(65000), 65000);
  assert.equal(veraProgress(100 / 1320000), 0, "1 ms of a 22 min episode, in percent");
  assert.equal(veraProgress(42.5), 42.5);
  assert.equal(veraProgress(undefined), 0);
  assert.match(engine, /timeOffset: veraPlace\(lib\.timeOffset\)/);
  assert.match(engine, /progress: veraProgress\(i\.progress\),\n\s+videoId:/, "Continue Watching");
  assert.match(engine, /progress: veraProgress\(v\.progress\) \|\| null,/, "episodes");
  assert.match(engine, /progress: veraProgress\(i\.progress\),\s*\n?\s*watched: !!i\.watched/, "Library");
  assert.match(plugin, /const place = Number\(s\.timeOffset\) >= 1000 \? Number\(s\.timeOffset\) : 0;/, "Search's library matches");
  // (no sliver for nothing begun, and Continue Watching's card says Play)
  const ui = (f) => readFileSync(androidKtPath(f), "utf8").replace(/\r\n/g, "\n");
  assert.match(ui("Components.kt"), /if \(progress > 0f\) Box\(Modifier\.fillMaxHeight\(\)\.fillMaxWidth\(progress\.coerceIn\(0\.02f, 1f\)\)/);
  assert.match(ui("HomeScreen.kt"), /openLabel = if \(c\.progress > 0f\) "Resume" else "Play"/);
});

test("Skip credits is opt-in: a setting off by default, the player hides the credits button without it", () => {
  assert.match(plugin, /    autoSkip: "off",\n    veraSkipCredits: false,/);
  assert.match(plugin, /\{ key: "veraSkipCredits", type: "toggle", label: "Skip credits button",[^\n]*defaultValue: DEFAULTS\.veraSkipCredits \}/);
  assert.match(plugin, /\["Episodes & skipping", \["skipButtons", "autoSkip", "veraSkipCredits",/);
  assert.match(plugin, /"skipButtons","autoSkip","veraSkipCredits",/, "SHARED_SETTINGS");
  assert.match(plugin, /newSettingFields: \[[^\]]*"veraUpNextCard", "veraSkipCredits", "veraAiStreamCheck"\]/, "an older sync service still syncs the rest");
  assert.match(read("tools/profile-sync/worker.js"), /"skipButtons","autoSkip","veraSkipCredits",/);
  assert.doesNotMatch(read("ios/Dxbi/UI/Settings/VeraSettingsView.swift"), /"veraSkipCredits"/, "not left out on the iPhone: its player follows it");
  assert.match(read("ios/Dxbi/UI/Settings/SettingsCatalog.swift"), /name: "Skipping", keys: \["skipButtons", "autoSkip", "veraSkipCredits"\]/);
  assert.match(read("tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/settings/VeraSettingsCatalog.kt"), /Group\("Skipping", listOf\("skipButtons", "autoSkip", "veraSkipCredits"\)\)/);
  assert.match(tv, /skipCredits: !!\(settings && settings\.veraSkipCredits === true\),/);
  assert.match(player, /skipCredits = stream\.optBoolean\("skipCredits", false\)\n/);
  // (skipping automatically is decided on every part; the button only shows credits with the switch on)
  assert.match(player, /val auto = !guestInParty && inside != null &&/);
  assert.match(player, /val seg = inside\?\.takeIf \{ it\.type != "credits" \|\| skipCredits \}/);
  // (the computer's own player too, and Stremio's own Skip Outro there)
  assert.match(plugin, /if \(seg\.type === "credits" && !settings\.veraSkipCredits\) \{\n\s+this\.hide\(\);/);
  assert.match(plugin, /const outro = currentRoute\(\) === "player" && !settings\.veraSkipCredits && dur > 0 && v\.currentTime > dur \/ 2;\n\s+document\.documentElement\.classList\.toggle\("dx-hide-outro", outro\);/);
  assert.match(plugin, /html\.dx-hide-outro \[class\*="intro-outro-layer"\] \{ display: none !important; \}/);
  assert.match(plugin, /this\.veraOutroWatch\(currentRoute\(\) === "player" \? /);
  // (before the line that leaves when dx.bi's own buttons are off: the class follows the video either way)
  const ens = plugin.indexOf("this.veraOutroWatch(currentRoute()");
  assert.ok(ens > 0 && ens < plugin.indexOf("if (!settings.skipButtons || currentRoute() !== \"player\") {", ens - 400));
  assert.match(plugin, /onOutroTime: \(\) => skip\.veraStremioOutro\(skip\.outroVideo\),/);
});

test("the 1 ms up-next place isn't begun on the TV and computer either, nor in the phone's Library", () => {
  const a = plugin.indexOf("  function veraUpNextPlace(model, state) {"), b = plugin.indexOf("\n  }\n", a) + 4;
  assert.ok(a > 0);
  const fix = vm.runInNewContext(`${plugin.slice(a, b)}; veraUpNextPlace`, { Array });
  const cw = { items: [{ progress: 100 / 1320000 }, { progress: 42 }] };
  fix("continue_watching_preview", cw);
  assert.deepEqual(cw.items.map((i) => i.progress), [0, 42]);
  const all = { catalog: [{ progress: 100 / 1320000 }, { progress: 42 }] };
  fix("continue_watching", all);
  assert.deepEqual(all.catalog.map((i) => i.progress), [0, 42], "Continue Watching's See all (catalog, as Library)");
  const lib = { catalog: [{ progress: 0.00005 }] };
  fix("library", lib);
  assert.equal(lib.catalog[0].progress, 0);
  const md = { metaItem: { content: { type: "Ready", content: { videos: [{ progress: 0.0001 }, { progress: 3 }] } } },
    libraryItem: { state: { timeOffset: 1, duration: 1320000 } }, streams: [{ content: { type: "Ready", content: [{ progress: 0.0001 }, { progress: 7 }] } }, { content: { type: "Loading" } }] };
  fix("meta_details", md);
  assert.deepEqual(md.metaItem.content.content.videos.map((v) => v.progress), [0, 3]);
  assert.equal(md.libraryItem.state.timeOffset, 0, "the title page's Resume and minutes left");
  assert.deepEqual(md.streams[0].content.content.map((s) => s.progress), [0, 7]);
  const md2 = { libraryItem: { state: { timeOffset: 65000 } } };
  fix("meta_details", md2);
  assert.equal(md2.libraryItem.state.timeOffset, 65000);
  assert.match(engine, /progress: veraProgress\(s\.progress\) \|\| null,\n\s+play:/, "the phone's streams");
  assert.match(read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/shared/VeraHoldMenu.kt"), /takeIf \{ it > 0 \}\?\.let \{ "\$it% in" \} \?: "Up next"/);
  const pl = { libraryItem: { state: { timeOffset: 1 } }, progress: 0.0001 };
  fix("player", pl);
  assert.equal(pl.progress, 0.0001, "the player's own state is left as it is");
  assert.match(plugin, /try \{ if \(state && typeof state === "object"\) veraUpNextPlace\(model, state\); \}/);
  assert.match(read("vera/tv2/title.js"), /!w && Number\(v\.progress\) >= 0\.01 && Number\(v\.progress\) < 90/);
  assert.match(read("vera/tv2/library.js"), /const offset = \(\(n\) => \(n >= 1000 \? n : 0\)\)\(/);
  const vl = read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/library/VeraLibrary.kt") + "\n" + read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/library/VeraLibraryComponents.kt");
  assert.match(vl, /if \(progress > 0f\) Box\(Modifier\.fillMaxHeight\(\)\.fillMaxWidth\(progress\.coerceAtLeast\(\.04f\)\)/);
  assert.match(vl, /takeIf \{ it > 0 \}\?\.let \{ "\$it% in" \} \?: "In progress"/);
});

test("a close kept while the page restarted waits for the title's details; a film isn't counted twice", () => {
  // (tv.onProgress runs synchronously before any await, then finished closes wait up to 4 s gated on !error && !veraSwitch before markFinished)
  const closeStart = tv.indexOf("  async function closeHandoff(");
  const onProg = tv.indexOf("      if (timeMs > 0 && !error) tv.onProgress(timeMs, durationMs, true, playbackId);", closeStart);
  const preProg = tv.slice(closeStart, onProg);
  // (the one exception: a next episode that started ahead of Stremio's core, next-prepared.test.mjs)
  const late = /if \(closing\.coreLate && !error\) \{\s+await coreArrived\(closing\);/;
  assert.match(preProg, late);
  assert.doesNotMatch(preProg.replace(late, ""), /\bawait\b/, "tv.onProgress dispatches synchronously before any await in closeHandoff");
  const finishedBlock = tv.slice(tv.indexOf("      if (finished) {", onProg), tv.indexOf("      session.finishSavingClose(closing);", onProg));
  const waitDetailsBlock = tv.slice(tv.indexOf("  async function waitForFinishedDetails("), tv.indexOf("  // Step 4 of closeHandoff:"));
  assert.match(waitDetailsBlock, /for \(let i = 0; i < 64 && Date\.now\(\) < deadline; i\+\+\) \{\s+waiter\.resetDirty\(\);\s+const st = await playerState\(deadline\);\s+if \(!current\(\)\) return \{ aborted: true, state: undefined \};/);
  assert.match(waitDetailsBlock, /if \(mt && mt !== "Loading" && \(!selectedVideo \|\| selectedVideo === videoId\) && \(st\.libraryItem \|\| mt !== "Ready"\)\) break;/);
  assert.match(tv, /window\.__veraOnCoreEvent/);
  assert.match(waitDetailsBlock, /finally \{\n\s+waiter\.stop\(\);/);
  assert.ok(finishedBlock.indexOf("tv.onProgress(Math.ceil(durationMs * 0.95)") < finishedBlock.indexOf("if (!error && !veraSwitch)"), "95% progress sent before 4 s wait");
  assert.ok(finishedBlock.indexOf("if (!error && !veraSwitch)") < finishedBlock.indexOf("await markFinished(videoId, current, finishedState);"), "4 s wait right before markFinished");
  assert.match(tv, /if \(state\?\.libraryItem\?\.state\?\.flaggedWatched\) return;/);
  assert.doesNotMatch(tv, /function veraSavedLibraryItem/);
  assert.match(tv, /if \(!ended && durationMs > 0 && timeMs <= durationMs \* 0\.9\) tv\.onProgress\(Math\.ceil\(durationMs \* 0\.95\)/);
});

test("a film with a default video uses the film's watched count and guards against another player's state", async () => {
  const start = tv.indexOf("  async function markFinished(");
  const end = tv.indexOf("\n  }\n", start) + 4;
  const actions = [];
  const mark = vm.runInNewContext(tv.slice(start, end) + "\nmarkFinished", {
    dispatch: (action) => actions.push(action),
    core: () => ({ dispatch: (action) => actions.push(action) }),
  });
  const state = { selected: { streamRequest: { path: { id: "film-video" } } },
    metaItem: { content: { id: "film", type: "movie", videos: [{ id: "film-video" }] } },
    libraryItem: { state: { flaggedWatched: 0 } } };
  await mark("stale-video", () => true, state);
  assert.equal(actions.length, 0);
  await mark("film-video", () => true, state);
  assert.equal(actions[0]?.args.action, "LibraryItemMarkAsWatched");
  const alreadyFlagged = { ...state, libraryItem: { state: { flaggedWatched: 1 } } };
  await mark("film-video", () => true, alreadyFlagged);
  assert.equal(actions.length, 1);
});

test("a download is marked watched only as the player closes, and the shared progress uses 90%", () => {
  assert.match(read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/Downloads.kt"), /val finished = closing && \(ended \|\| \(durationMs > 60_000 && positionMs >= durationMs \* 0\.9\)\)/);
  assert.match(player, /extras\?\.keep\(position, duration, ended, creditsAt, closing = true, atZero = atZero\)/);
  assert.match(player, /extras\?\.keep\(exo\.currentPosition, duration, ended = false\)/, "a 5 s tick isn't a close");
  assert.match(plugin, /finished\(r\) \{ return !!r && \(r\.done \|\| \(r\.d > 0 && r\.t \/ r\.d >= 0\.9\)\); \},/);
  assert.match(plugin, /name === "MarkVideoAsWatched" && Array\.isArray\(args\) && args\[1\] === true/);
  assert.match(plugin, /else if \(name === "Seek" && args && this\.playing\) \{/, "the close's Seek, and 0:00 forgets the place");
  // (a download brought back to 0:00 offline tells the page when it's ready)
  const saved = read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/library/VeraSaved.kt");
  assert.match(saved, /\.put\("atZero", atZero\)/);
  assert.match(saved, /veraAtZero = r\.rec\.optBoolean\("atZero"\)/);
  assert.match(read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/PhonePlayer.kt"), /VeraSaved\.leftAlone\(activity, id, stream, positionMs, durationMs, ended, creditsAt, atZero\)/);
});
