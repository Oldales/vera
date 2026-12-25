// Formerly vera/test/polish-motion-group6.test.mjs (polish-motion-group6 / REV 180)
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "../repo.mjs";

const read = (rel) => readFileSync(join(repoRoot, rel), "utf8");

test("REV 180 (REV 155 review note #3): VeraShare SettingUpRing stops infinite transition when finished or calm", () => {
  const src = read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/settings/VeraShare.kt");
  const idx = src.indexOf("private fun SettingUpRing");
  assert.ok(idx > 0, "SettingUpRing exists");
  const fn = src.slice(idx, idx + 1200);
  assert.match(fn, /if\s*\(\s*!finished\s*&&\s*!calm\s*\)\s*\{[\s\S]*?rememberInfiniteTransition/, "infinite transition must only run while !finished && !calm");
});

test("REV 180 (REV 155 review note #2): iOS HomeView Billboard respects accessibilityReduceMotion on drag and transitions", () => {
  const src = read("ios/Dxbi/UI/Home/HomeView.swift");
  const idx = src.indexOf("private struct Billboard");
  assert.ok(idx > 0, "Billboard struct exists");
  const block = src.slice(idx, idx + 2400);
  assert.match(block, /@Environment\(\\\.accessibilityReduceMotion\)\s+private var reduceMotion/);
  assert.match(block, /\.offset\(x:\s*reduceMotion\s*\?\s*0\s*:\s*drag\s*\*\s*0\.15\)/);
  assert.match(block, /!reduceMotion\s*&&\s*abs\(v\.translation\.width\)\s*>\s*abs\(v\.translation\.height\)/);
  assert.match(block, /reduceMotion\s*\?\s*\.opacity\s*:\s*\.opacity\.combined\(with:\s*\.scale/);
  assert.match(block, /private func go\(_ i: Int\)[\s\S]*?if reduceMotion \{[\s\S]*?index = next/);
});

test("REV 180 (Group 6 motion polish): Android VeraBillboard, VeraRatingBar, and VeraHoldMenu respect VeraCalm", () => {
  const bb = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/home/VeraLogoPick.kt");
  const bbIdx = bb.indexOf("label = \"logo\"");
  assert.ok(bbIdx > 0);
  assert.match(bb.slice(bbIdx - 220, bbIdx + 40), /val calm = VeraCalm\.current\(\)[\s\S]*?if \(calm\) .*snap\(\)/);

  const rb = read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/detail/VeraRatingBar.kt");
  assert.match(rb, /LaunchedEffect\(active, calm\)\s*\{\s*if \(calm\)\s*\{\s*appear\.snapTo/);
  assert.match(rb, /if \(calm\) snap\(\) else tween\(VeraMotion\.Dur\.Exit, easing = VeraMotion\.Standard\), label = "Thumb fill"/);
  assert.match(rb, /if \(calm\) snap\(\) else tween\(VeraMotion\.Dur\.Exit, easing = VeraMotion\.Standard\), label = "Thumb ink"/);

  const hm = read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/shared/VeraHoldMenu.kt");
  assert.match(hm, /suspend fun move\(by: Float\)[\s\S]*?if \(calm\)\s*\{[\s\S]*?scrollBy\(by\)/);
  assert.match(hm, /if \(!animate \|\| calm\) scroll\.state\.dispatchRawDelta\(-back\)/);
});
