// What a cast asks of the Android app around it, where no unit test can go: the parts that need an Activity or the page.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { androidKtPath } from "../repo.mjs";

const kt = (name) => readFileSync(androidKtPath(name), "utf8").replaceAll("\r\n", "\n");
const block = (source, start, end) => {
  const from = source.indexOf(start);
  assert.ok(from >= 0, "missing " + start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(to > from, "missing " + end);
  return source.slice(from, to);
};

test("the cast's notification brings Vera to the front as its icon does, never as a second MainActivity", () => {
  const link = kt("VeraLink.kt");
  const toMain = block(link, "fun toMain(", "\n    }");
  assert.match(toMain, /Intent\.makeMainActivity\(main\)/);
  for (const flag of ["NEW_TASK", "CLEAR_TOP", "SINGLE_TOP"]) assert.ok(toMain.includes("FLAG_ACTIVITY_" + flag), flag);
  const service = kt("CastService.kt");
  assert.match(service, /PendingIntent\.getActivity\(this, 0, Intent\(this, CastControls::class\.java\), PendingIntent\.FLAG_IMMUTABLE\)/);
  const controls = kt("CastControls.kt");
  assert.match(controls, /if \(PlaybackBus\.player == null\) VeraLink\.toMain\(main\) else Intent\.makeMainActivity\(main\)/);
  for (const source of [service, controls]) assert.doesNotMatch(source, /MainActivity::class\.java/);
});

test("a cast has one notification, Vera's, whose buttons work without a screen", () => {
  const cast = kt("Cast.kt");
  assert.match(cast, /\.setNotificationOptions\(null\)/);
  const service = kt("CastService.kt");
  assert.match(service, /PendingIntent\.getService\(this, 0, Intent\(this, CastService::class\.java\)\.setAction\(does\), PendingIntent\.FLAG_IMMUTABLE\)/);
  const start = block(service, "override fun onStartCommand(", "\n    }\n");
  for (const [does, call] of [["PLAY", "setPlaying(true)"], ["PAUSE", "setPlaying(false)"], ["STOP", "stop()"]]) assert.ok(start.includes(`${does} -> Cast.${call}`), does);
});

test("a cast from before Vera was closed goes on once its viewer is past the picker, and its page is told", () => {
  const cast = kt("Cast.kt");
  assert.match(cast, /combine\(page\.engine\.ready, page\.veraBrowsing, page\.viewer\) \{ ready, browsing, viewer -> viewer\?\.id\.takeIf \{ ready && browsing \} \}/);
  assert.match(kt("PhoneApp.kt"), /LaunchedEffect\(stremio\) \{ com\.notdxbi\.dxbi\.tv\.Cast\.pickUps\(context, stremio\) \}/);
  // a connection that was back before Vera listened is seen at once, not at the next look
  assert.match(kt("Cast.kt"), /addSessionManagerListener\(sessions,[\s\S]{0,400}?if \(session\(\) != null\) pickUp\(\)/);
  assert.match(kt("MainActivity.kt"), /override fun onPickedUp\(\) \{\s*js\("window\.__dxbiTv\?\.restoreCastPlayback\?\.\(\)"\)/);
  // (B5: a cast that ends with Vera swiped away keeps its place, and its next page is told that and nothing else)
  const over = block(cast, "override fun over(end: CastRun.End)", "\n        }\n");
  assert.ok(over.indexOf("if (page != null) return") < over.indexOf("PlaybackBus.takePendingClose()"), "with a page there, that one hears it");
  assert.match(over, /keeper\(app\)\.leave\(account, stream, /);
  assert.match(block(kt("DevicePlatform.kt"), "override fun signedOut(", "\n    }\n"), /Cast\.forget\(context\)/);
});

test("a video called off after the look takes the one before off the TV, and one the viewer started outlives its screen", () => {
  const cast = kt("Cast.kt");
  const play = block(cast, "fun play(activity: MainActivity, json: String)", "\n    }\n");
  const follows = play.indexOf("look?.followedBy(mine)");
  assert.ok(follows > play.indexOf("comes(mine)"));
  assert.ok(follows < play.indexOf("refuse(mine"), "before anything can refuse it");
  assert.match(block(cast, "fun detach(activity: MainActivity)", "\n    }\n"), /coming\?\.askedOn === activity/);
  assert.match(block(cast, "private fun hasDevice(", "\n    }\n"), /mine\.askOn\(activity\)/);
});

test("a connection that stays gone isn't waited for again, and ends without ending the video that is on its way", () => {
  const cast = kt("Cast.kt");
  const sessions = block(cast, "private val sessions = object", "\n    }\n");
  assert.match(sessions, /fun onSessionResumeFailed\([^)]*\) = lost\.giveUp\(\)/);
  assert.match(sessions, /fun onSessionStarting\([^)]*\) = lost\.settled\(\)/);
  assert.match(sessions, /if \(chooser == null\) coming\?\.let \{ refuse\(/);
  const choose = block(cast, "private fun choose(", "\n    }\n");
  const ends = choose.indexOf("endLost()");
  assert.ok(ends > choose.indexOf("chooser = current") && ends < choose.indexOf("dialog.show()"));
  // (false: the TV plays on, as it did while the connection was gone)
  assert.match(block(cast, "private fun endLost()", "\n    }\n"), /isConnected == false \}\?\.endCurrentSession\(false\)/);
});

test("a download that plays by itself closes what the TV plays, and each keeps its own place", () => {
  const cast = kt("Cast.kt");
  const room = block(cast, "fun makeRoomForDownload()", "\n    }\n");
  assert.ok(room.includes("save()") && room.indexOf("save()") < room.indexOf("endVideo()"), "the place first, while it's still the page's");
  const play = block(kt("Downloads.kt"), "fun play(context: Context, item: Item", "\n    }\n");
  const makes = play.indexOf("Cast.makeRoomForDownload()");
  assert.ok(makes > play.indexOf('getLong("pos:${item.id}"'), "its start is what the phone kept for it");
  assert.ok(makes < play.indexOf("PlayerActivity.start("));
  const saved = block(kt("VeraSaved.kt"), "fun play(context: Context, item: Downloads.Item", "\n    }\n");
  const save = saved.indexOf("Cast.save()");
  assert.ok(save >= 0 && save < saved.indexOf("s.veraPlayLink("), "before the page leaves the video on the TV");
});

test("a download's place waits to be told while the next video for the TV is looked for", () => {
  const saved = kt("VeraSaved.kt");
  assert.match(saved, /fun replayMayRun\(s: Stremio\) = quiet\(s\) && !Cast\.busy/);
  assert.equal(block(saved, "private suspend fun replayAll(", "\n    }\n").match(/!replayMayRun\(s\)/g)?.length, 2);
  assert.match(block(saved, "fun report(json: String", "\n    }\n"), /!replayMayRun\(s\)/);
});

test("a profile switch saves the cast's place first, and stops the TV only once it went through", () => {
  const stremio = kt("Stremio.kt");
  const choose = block(stremio, "suspend fun veraChooseViewer(", "\n    }\n");
  const save = choose.indexOf("DevicePlatform.saveCast()");
  assert.ok(save >= 0 && save < choose.indexOf('dx("phone.veraChooseViewer"'), "saved before the page is asked");
  // (the cleanups run for a switch that went through, for one Stremio made by itself, and on signing out)
  assert.match(stremio, /registerViewerCleanup\("cast"\) \{ DevicePlatform\.viewerSwitched\(\) \}/);
  assert.ok(choose.indexOf("veraOnViewerSwitch()") > choose.indexOf('optBoolean("ok") == true'), "a wrong PIN stops nothing");
});

test("after a failure another stream is asked for, and only what the TV was asked is remembered", () => {
  const cast = kt("Cast.kt");
  // (what a failed look does then is CastLookingTest's; here nothing may stop it on the way there)
  assert.match(block(cast, "override fun chooseStream(", "\n    }\n"), /val run = onTv \?: return askAgain \{ it\.again\(link\) \}/);
  assert.match(cast, /override fun retry\(\) = askAgain \{ it\.again\(\) \}/);
  const again = block(cast, "private fun askAgain(", "\n    }\n");
  assert.ok(again.indexOf("session() == null") < again.indexOf("beginTransition"), "nothing is asked without the TV");
  assert.match(again, /page\.playAgain\(look\.ask\.stream\.optString\("hash"\), look\.token\)/);
  assert.match(cast, /looking\?\.seen\(lost\.down\)/);
  // (and once nobody waits for the connection any more, the failed look goes)
  assert.match(cast, /if \(lost\.givenUp && looking\?\.active == false\) endLook\(\)/);
  assert.match(block(cast, "override fun setSpeed(", "\n    }\n"), /if \(run\.setSpeed\(speed\)\) video\?\.let \{ prefsOf\(app, it\)\.speed = /);
  assert.match(block(cast, "override fun setSubtitleStyle(", "\n    }\n"), /if \(onTv\?\.setSubtitleStyle\(look, linePercent\) != true\) return\n/);
  assert.match(block(cast, "override fun chooseAudio(", "\n    }\n"), /if \(!run\.chooseAudio\(id\)\) return\n/);
});

test("a cast knows whether it's in a watch party, also one that begins while it plays or that it's picked up in", () => {
  const cast = kt("Cast.kt");
  assert.equal(cast.match(/party = stream\.optBoolean\("party"\)/g)?.length, 2, "sent, and picked up");
  assert.match(cast, /"party" -> \{\s*CastComing\.partyNow\(stream, command\)\s*app\?\.let \{ run\.party\(/);
});
