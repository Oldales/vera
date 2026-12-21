// Formerly vera/test/polish-customise-home.test.mjs (polish-customise-home / Group 5)
// Phone polish, group 5 (2026-12-08 audit handoffs): Customise Home's rows slide to their new places, the dragged
// row keeps following the finger, and the row colour snaps under reduced motion. Source-shape checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "../repo.mjs";

const file = join(repoRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/home/VeraCustomiseHome.kt");
const src = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
const items = src.slice(src.indexOf("itemsIndexed(activeRows, key = { _, r -> r.key })"));

test("the rows animate with veraItem(), keyed by the row's key", () => {
  assert.ok(items.length < src.length, "the rows' itemsIndexed is still keyed by r.key");
  assert.match(items, /val itemMotion = veraItem\(\)/);
});

test("the dragged row gets no placement animation; its translationY and the first-row pin stay", () => {
  // veraItem() is called every time (no composable call under a condition); only the dragged row drops it
  assert.match(items, /Modifier\n\s+\.then\(if \(isDragging\) Modifier else itemMotion\)\n\s+\.fillMaxWidth\(\)/);
  assert.match(items, /translationY = if \(isDragging\) dragOffsetY else 0f/);
  assert.match(src, /dragOffsetY -= delta/);
  assert.match(src, /if \(curIdx == firstIdx \|\| toIdx == firstIdx\) \{\n\s+listState\.requestScrollToItem\(firstIdx, firstOff\)/);
});

test("the row colour snaps under VeraCalm", () => {
  assert.match(items, /val calm = VeraCalm\.current\(\)/);
  assert.match(items, /if \(calm\) snap\(\) else tween\(VeraMotion\.Dur\.Exit\)/);
  assert.doesNotMatch(items, /Color\.Transparent,\n\s+tween\(/);
  assert.match(src, /^import androidx\.compose\.animation\.core\.snap$/m);
});
