// Area 8 review fixes: Android settings, shared components, Lumi, Share consent & lifecycle guards.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { buildRoot } from "../repo.mjs";

const read = (rel) => readFileSync(join(buildRoot, rel), "utf8").replace(/\r\n/g, "\n");

function extractBridgeMethod(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, `expected ${startMarker}`);
  const end = src.indexOf(endMarker, start);
  assert.ok(end > start, `expected ${endMarker} after ${startMarker}`);
  return src.slice(start, end);
}

test("Finding 1: veraShareCode forwards expectedKeys and defaults omitted/null callers to false (never keys on)", () => {
  const bridge = read("vera/phone/controls-bridge.js");
  const slice = extractBridgeMethod(bridge, "veraShareCode(", "veraShareCodeState(");
  const seen = [];
  const api = vm.runInNewContext(`({ ${slice} })`, {
    veraShare: {
      makeCode(expectedKeys) {
        seen.push(expectedKeys);
        return { code: "ABC234", expectedKeys };
      },
    },
  });

  api.veraShareCode(true);
  api.veraShareCode(false);
  api.veraShareCode();
  api.veraShareCode(null);
  assert.deepEqual(seen, [true, false, false, false]);

  const app = read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/PhoneApp.kt");
  assert.match(app, /onCode = \{ keys -> nav\.push\("share\/code\?keys=\$keys"\) \}/);
  assert.match(app, /composable\(\s*"share\/code\?keys=\{keys\}"[\s\S]*?expectedKeys = e\.arguments\?\.getBoolean\("keys"\) == true/);

  const share = read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/settings/VeraShare.kt");
  assert.match(share, /onClick = \{ onCode\(keysAllowed && option\("keys"\)\) \}/);
  assert.match(share, /stremio\.veraShare\("Code", expectedKeys\)/);
  assert.match(share, /r\?\.optString\("reason"\) in setOf\("staleKeys", "noKeys"\)/);
});

test("Finding 2: off-screen Lumi does not report shows=true and pauses its frame loop cleanly", () => {
  const onScreen = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/shared/LumiOnScreen.kt");
  assert.match(onScreen, /fun shows\(spot: LumiSpot\): Boolean \{\s*val i = line\.indexOf\(spot\)\s*return i >= 0 && \(i \+ 1\.\.line\.lastIndex\)\.all \{ spot\.swaps\(line\[it\]\) \}/);
  assert.match(onScreen, /val onScreen: Boolean get\(\) = LumiLineup\.app\.has\(spot\)/);
  assert.match(onScreen, /LumiFadeAction\.SnapOff -> fade\.snapTo\(0f\)/);

  const lumi = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/shared/VeraLumi.kt");
  assert.match(lumi, /if \(!presence\.here && \(!presence\.onScreen \|\| \(presence\.value <= 0f && \(waitS > 0f \|\| !starStays\)\)\)\)/);

  const testKt = read("tv/app/src/test/java/com/notdxbi/dxbi/tv/phone/ui/shared/LumiLineupTest.kt");
  assert.match(testKt, /private fun LumiLineup\.shown\(\) = all\.filter \{ shows\(it\) \}/);
});

test("Finding 3: VeraWho unlocks Edit/Add profile via veraPinCheck so PIN lockout metadata is preserved", async () => {
  const bridge = read("vera/phone/profiles-bridge.js");
  const slice = extractBridgeMethod(bridge, "async veraPinCheck(", "// editing needs the PIN");
  const api = vm.runInNewContext(`({ ${slice} })`, {
    store: { get: () => "saved-hash" },
    parentPin: {
      verify: async () => ({ ok: false, locked: true, retryAfterMs: 25_000 }),
    },
  });

  const checkRes = await api.veraPinCheck("1234");
  assert.deepEqual(checkRes, { ok: false, locked: true, retryAfterMs: 25_000 });
  const rightRes = await api.veraPinRight("1234");
  assert.equal(rightRes, false);

  const who = read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/settings/VeraWho.kt");
  assert.doesNotMatch(who, /phone\.veraPinRight/);
  const matches = who.match(/stremio\.veraCall\("phone\.veraPinCheck", pin\)/g) || [];
  assert.equal(matches.length, 2, "both askEditPin and askAddPin must call phone.veraPinCheck");
});

test("Finding 4: VeraShare reverts failed option toggles and surfaces Keep turn-off errors", () => {
  const share = read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/settings/VeraShare.kt");
  // (which value a switch goes back to: ShareOptionTriesTest.kt)
  assert.match(share, /if \(err != null\) problem = err\s*val now = optionTries\.end\(key, id, if \(err != null\) null/);
  assert.match(share, /val r = stremio\.veraShare\("Keep", p\.optString\("id"\), false\)[\s\S]*?if \(r == null \|\| r\.has\("error"\)\) \{\s*keep = true\s*VeraNotice\.say/);
});

test("Finding 5: VeraPics bounds image downloads and evicts pruned files from in-memory cache", () => {
  const avatars = read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/settings/VeraProfileAvatars.kt");
  assert.match(avatars, /internal const val MAX_DOWNLOAD_BYTES = 10 \* 1024 \* 1024/);
  assert.match(avatars, /internal fun readBoundedBytes\(/);
  assert.match(avatars, /mem\.entries\.removeIf \{ it\.value\.path in deleted \}/);
  assert.match(avatars, /if \(cached\.isFile && cached\.length\(\) > 0L\) return@withContext cached\s*mem\.remove\(k, cached\)/);
  assert.doesNotMatch(avatars, /r\.body\?\.bytes\(\)/);
});

test("Finding 6: VaultSheet and SyncServerSheet wait for the saved value, stay closable, and never overwrite user edits", () => {
  const settings = read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/settings/VeraSettings.kt");
  assert.match(settings, /"go\.syncServer" -> \{[\s\S]*?syncServerEdited = false\s*syncServerLoading = true[\s\S]*?if \(!syncServerEdited\) syncServerDraft = syncServerStored/);
  assert.match(settings, /"go\.syncVault" -> \{[\s\S]*?vaultEdited = false\s*vaultLoading = true[\s\S]*?if \(!vaultEdited\) vaultKey = result\?\.optString\("key"\)\.orEmpty\(\)/);
  assert.match(settings, /onCreate = \{\s*if \(vaultBusy \|\| vaultLoading\) return@VaultSheet\s*vaultBusy = true/);
});

test("Finding 8: VeraShareCodeScreen gates countdown and CodeState polling on Lifecycle.State.STARTED", () => {
  const share = read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/settings/VeraShare.kt");
  const idx = share.indexOf("private fun VeraShareCodeScreenUnlocked");
  assert.ok(idx > 0);
  const fn = share.slice(idx, idx + 3200);
  const gates = fn.match(/lifecycle\.repeatOnLifecycle\(Lifecycle\.State\.STARTED\)/g) || [];
  assert.equal(gates.length, 2, "both countdown and CodeState poll must pause when backgrounded");
});

test("Finding 9: VeraUpdateSheet indeterminate progress bars respect reduced motion (calm)", () => {
  const sheet = read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/shared/VeraUpdateSheet.kt");
  assert.match(sheet, /private fun UpdateIndeterminateBar\(calm: Boolean, barShape: RoundedCornerShape\)\s*\{\s*if \(calm\)/);
  const calls = sheet.match(/UpdateIndeterminateBar\(calm = calm, barShape = barShape\)/g) || [];
  assert.equal(calls.length, 3, "unknown-size Downloading, Verifying, and Installing must all use UpdateIndeterminateBar");
});

test("Finding 10: VaultSheet copies the recovery key with EXTRA_IS_SENSITIVE", () => {
  const sheets = read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/settings/VeraSettingsSheets.kt");
  assert.match(sheets, /internal fun copySensitiveText\([\s\S]*?EXTRA_IS_SENSITIVE[\s\S]*?setPrimaryClip\(clip\)/);
  assert.match(sheets, /copySensitiveText\(context, "Recovery key", key\)/);
  assert.doesNotMatch(sheets, /clipboard\.setText\(AnnotatedString\(key\)\)/);
});
