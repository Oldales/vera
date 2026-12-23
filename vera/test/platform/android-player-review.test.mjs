import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The players and Downloads really go through the small rules the Kotlin tests check (VeraPlaySpeedTest,
// VeraKeepScreenTest, TorrentLookupsTest, DownloadMoveTest, ExternalPlayerRestartTest, VeraPluginSecretsVaultTest).
const source = path => readFileSync(new URL(`../../../tv/app/src/${path}`, import.meta.url), "utf8");
const main = path => source(`main/java/com/notdxbi/dxbi/tv/${path}`);
const mobile = path => source(`mobile/java/com/notdxbi/dxbi/tv/${path}`);

test("both players' speed goes through the party rule", () => {
  for (const controls of [main("PlayerControls.kt"), mobile("PhoneControls.kt")]) {
    assert.match(controls, /VeraPlaySpeed\(stream\.optBoolean\("party"\), \{ prefs\.speed \}, \{ prefs\.speed = it \}/);
    assert.match(controls, /speed\.party\(on\)/);
    assert.equal(controls.match(/prefs\.speed\b/g).length, 2, "the saved speed is read and written nowhere else");
  }
  assert.doesNotMatch(mobile("PlayerGestures.kt"), /setPlaybackSpeed/);
});

test("a phone's screen stays on for the player only", () => {
  const flag = /window\.addFlags\((?:WindowManager\.LayoutParams\.FLAG_KEEP_SCREEN_ON|flag)\)/g;
  assert.match(main("MainActivity.kt"), /if \(!BuildConfig\.PHONE_UI \|\| !bridge\.isPhone\(\)\) window\.addFlags\(WindowManager\.LayoutParams\.FLAG_KEEP_SCREEN_ON\)/);
  assert.equal(main("MainActivity.kt").match(flag).length, 1);
  const player = main("PlayerActivity.kt");
  assert.equal(player.match(flag).length, 1);
  assert.match(player, /if \(on\) window\.addFlags\(flag\) else window\.clearFlags\(flag\)/);
  assert.match(player, /override fun onPlayWhenReadyChanged\([^)]*\) \{[^}]*keepScreen\(\)/);
  assert.match(player, /override fun onPlaybackStateChanged\(state: Int\) \{\s+keepScreen\(\)/);
});

test("a torrent opens on its own lookup, not on the shared worker", () => {
  const engine = main("TorrentEngine.kt");
  assert.match(engine, /lookups\.open\(token\) \{ start\(/);
  assert.doesNotMatch(engine, /worker\.execute \{ start\(/);
  assert.match(engine, /lookups\.asking\(me\)\s+val bytes = s\.fetchMagnet\(/);
  assert.match(engine, /lookups\.timeLeft\(playKey, askedAt,/);
});

test("another app's answer still counts after Android closed Vera", () => {
  const phone = mobile("Phone.kt");
  assert.ok(phone.includes("ExternalPlayer.attach(activity)"));
  assert.match(mobile("ExternalPlayer.kt"), /registerSavedStateProvider\(SAVED\)/);
  const player = main("PlayerActivity.kt");
  assert.match(player, /outState\.putBoolean\("vera\.elsewhere", awaitingElsewhere \|\| extras\?\.elsewhere == true\)/);
  assert.match(player, /if \(savedInstanceState\.getBoolean\("vera\.elsewhere"\)\) \{\s+awaitingElsewhere = true\s+Phone\.awaitElsewhere\(/);
});

test("moving downloads never deletes the chosen place", () => {
  const downloads = mobile("Downloads.kt");
  const move = downloads.slice(downloads.indexOf("fun moveTo("), downloads.indexOf("private fun cleanMoves("));
  assert.doesNotMatch(move, /deleteRecursively/);
  assert.match(move, /DownloadMove\.copy\(from, place\.dir, free, progress\) \{ choose\(app, place\) \}\s+DownloadMove\.discard\(from\)/);
  assert.match(downloads, /cleanMoves\(app\)\s+val c = SimpleCache\(/);
});

test("a key that couldn't be saved is said", () => {
  assert.match(main("Bridge.kt"), /if \(!VeraPluginSecrets\.saveSecret\(activity, key, value\)\) keyNotSaved\(key, value\)/);
});
