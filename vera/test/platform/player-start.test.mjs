// What the Android player may not wait for before its video loads, and which of its jumps are exact.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = (set, file) => readFileSync(new URL(`../../../tv/app/src/${set}/java/com/notdxbi/dxbi/tv/${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const player = source("main", "PlayerActivity.kt");
const phone = source("mobile", "PhonePlayer.kt");

test("Google Cast starts once the first picture shows, and the player never waits for it", () => {
  // (Cast.context, connected and watch all wait for the first start)
  assert.doesNotMatch(phone, /Cast\.(context|connected|watch)\(/);
  assert.match(phone, /can && Cast\.ready/);
  assert.match(phone, /stopCastWait = Cast\.whenReady\(activity\)/);
  // (a quiet moment of the main thread comes long before that picture)
  assert.doesNotMatch(phone, /addIdleHandler/);
  assert.equal(phone.split("Cast.start(").length, 2);
  assert.match(phone, /override fun prepared\(\) \{[\s\S]{0,400}?CastWithPicture\([^\n]*\) \{ Cast\.start\(activity\) \}[\s\S]{0,200}?onRenderedFirstFrame\(\) = cast\.picture\(\)/);
  assert.match(phone, /override fun release\(\) \{[\s\S]*?stopCastStart\?\.invoke\(\)/);
  const loads = player.indexOf("notifyFirstDraw()\n        exo.prepare()");
  assert.ok(loads > 0);
  assert.ok(player.indexOf("extras?.prepared()") > loads);
  assert.equal(player.split("extras?.prepared()").length, 2);
  // (a player that closed doesn't listen any more, whether Cast came or not)
  assert.match(phone, /override fun release\(\) \{[\s\S]*?stopCastWait\?\.invoke\(\)[\s\S]*?stopCastListener\?\.invoke\(\)/);
});

test("libass is loaded on its own thread, for the first sign", () => {
  const stage = source("main", "playback/VeraSignStage.kt");
  assert.equal(stage.split("loadLibrary(").length, 2);
  assert.match(stage, /private fun library\(\): Ass\? \{\n\s+if \(ass != null \|\| broken\) return ass\n\s+try \{\n\s+System\.loadLibrary\("asskt"\)/);
  // (a device that can't load it goes on without)
  assert.match(stage, /catch \(e: UnsatisfiedLinkError\) \{\n\s+return broke\(e\)/);
  assert.doesNotMatch(player, /loadLibrary\("asskt"\)/);
  // (every way there is from the thread's own work)
  for (const caller of ["fun font(", "override fun line("]) assert.match(stage.slice(stage.indexOf(caller), stage.indexOf(caller) + 120), /work\.post \{/);
});

test("the player's connections are the link check's", () => {
  assert.match(player, /val http = VeraHttp\.streamClientBuilder\(\)/);
  assert.doesNotMatch(player, /ConnectionPool\(|OkHttpClient\.Builder\(\)/);
});

test("the viewer's jumps may land on a keyframe, all others are exact", () => {
  assert.match(player, /"seek" -> exo\.seekTo\(c\.optLong\("ms"\)\)/);
  assert.match(player, /exo\.veraJump\(target, VeraSeekMode\.PART_MS\)/);
  assert.match(player, /private fun seek\(direction: Int\) \{[^}]*exo\.veraStep\(direction\)/);
  for (const [set, file] of [["main", "PlayerControls.kt"], ["mobile", "PhoneControls.kt"], ["mobile", "PlayerGestures.kt"]]) {
    const code = source(set, file);
    assert.doesNotMatch(code, /\.(seekTo|seekBack|seekForward)\(/, file);
    assert.match(code, /\.vera(Jump|Step)\(/, file);
  }
  assert.doesNotMatch(phone, /\.(seekTo|seekBack|seekForward)\(/, "PhonePlayer.kt");
  assert.match(phone, /"back" -> host\.seek\(-1\)/);
  assert.match(phone, /"forward" -> host\.seek\(\+1\)/);
  assert.match(player, /override fun seek\(direction: Int\) = this@PlayerActivity\.seek\(direction\)/);
  // (only one place changes how exact the player is, and it changes it back)
  for (const file of ["PlayerActivity.kt", "playback/VeraPlayback.kt"]) assert.doesNotMatch(source("main", file), /setSeekParameters/);
});
