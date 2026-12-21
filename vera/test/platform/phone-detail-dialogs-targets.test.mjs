// Formerly vera/test/polish-detail.test.mjs (polish-detail / Group 1)
// Phone polish, group 1 (2026-12-08 audit handoffs): the title page's notices, review dialog, stream sheet and
// title bar, and the stream picker's tokens and touch targets. Source-shape checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "../repo.mjs";

const ui = join(repoRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui");
const read = (name) => readFileSync(join(ui, name), "utf8").replace(/\r\n/g, "\n");
const detail = read("DetailScreen.kt");
const picker = read("StreamPicker.kt");
const fn = (src, start) => {
  const at = src.indexOf(start);
  assert.ok(at >= 0, `${start} is still there`);
  const next = src.indexOf("\n@Composable", at + start.length);
  return src.slice(at, next < 0 ? undefined : next);
};

test("the title page uses no raw Toast or AlertDialog", () => {
  assert.doesNotMatch(detail, /Toast\.makeText/);
  assert.doesNotMatch(detail, /material3\.AlertDialog\(/);
});

test("Mark Watched triggers ratings directly and reversible title buttons stay quiet", () => {
  const film = read("detail/VeraFilmPage.kt");
  const actions = film.slice(film.indexOf("fun CircleActionsRow("), film.indexOf("fun StoryBlock("));
  // (main quest D7: Watched left the action row for the top of the More sheet; the sheet closes, then it's marked)
  assert.doesNotMatch(actions, /setWatched|\bsay\(|showSnackbar\(/);
  const more = film.slice(film.indexOf("if (moreSheet)"), film.indexOf("if (reviewsOpen)"));
  assert.match(more, /MoreRow\.Watched -> VeraDetailSheetRow\(/);
  assert.match(more, /moreSheet = false\s+val target = !watched[\s\S]*?stremio\.setWatched\(target\)\s+rating\?\.markWatched\(target\)/);
  assert.doesNotMatch(more.slice(more.indexOf("MoreRow.Watched"), more.indexOf("MoreRow.Rating")), /\bsay\(|showSnackbar\(/);
  assert.match(more, /MoreRow\.Rating -> if \(rating != null && rating\.editorVisible\) \{[\s\S]*?RatingEditor\(rating, inline = true\)/);
  assert.doesNotMatch(more, /Watch Trailer|youtube\(/);
  assert.match(film, /RatingEditor\(rating, itemMod/);
});

test("Allow with PIN: a problem shows inside the open PIN dialog, else as Vera's notice, same words", () => {
  const notFor = fn(detail, "private fun VeraNotFor(");
  assert.match(notFor, /fun problem\(text: String\) \{ if \(asking\) pinError = text else VeraNotice\.say\(context, text\) \}/);
  assert.match(notFor, /r == null -> problem\("That didn't work\. Try again\."\)/);
  assert.match(notFor, /r\.optBoolean\("wrongPin"\) -> problem\("That isn't the parental PIN\."\)/);
  assert.match(notFor, /r\.optBoolean\("needPin"\) -> \{ pinError = null; asking = true \}/);
  assert.match(notFor, /else -> \{ asking = false; pinError = null \}/);
  assert.match(notFor, /if \(asking\) PinDialog\("Let \$\{v\.viewer\} watch this\?", error = pinError, onCancel = \{ asking = false; pinError = null \}\)/);
  assert.doesNotMatch(detail, /fun VeraAllowPinDialog\(/);
  const who = read("settings/VeraWho.kt");
  const dialog = fn(who, "internal fun PinDialog(");
  assert.match(dialog, /error: String\? = null/);
  assert.match(dialog, /isError = error != null && pin == sent,/);
  assert.match(dialog, /error\?\.takeIf \{ pin == sent \}\?\.let \{\n\s+Text\(it, color = VeraTokens\.DestructiveSoft/);
});

test("a review opens in VeraDialog with one Close button", () => {
  assert.match(detail, /VeraDialog\(\n\s+title = review\.author \+ /);
  assert.match(detail, /confirmLabel = "Close",\n\s+onConfirm = \{ reading = null \},\n\s+dismissLabel = null,/);
});

test("the stream sheet is like the app's other sheets: Surface, fully open, Vera's handle", () => {
  assert.match(detail, /rememberModalBottomSheetState\(skipPartiallyExpanded = true\)\n\s+ModalBottomSheet\(onDismissRequest = \{ sheet = false; waitingFor = null; downloadMode = false \}, sheetState = state, containerColor = Dx\.Surface, dragHandle = \{ com\.notdxbi\.dxbi\.tv\.phone\.ui\.shared\.VeraSheetHandle\(\) \}\)/);
  assert.doesNotMatch(detail, /containerColor = Dx\.Background/);
});

test("the title bar's fade snaps under reduced motion", () => {
  assert.match(detail, /val veraCalm = VeraCalm\.current\(\)\n\s+val barAlpha by androidx\.compose\.animation\.core\.animateFloatAsState\(\n\s+if \(pastHeader && !wide\) 1f else 0f,\n\s+if \(veraCalm\) androidx\.compose\.animation\.core\.snap<Float>\(\) else VeraMotion\.softSpring,/);
});

test("the stream picker draws with tokens: VeraRadius corners, the theme's text colour, no raw white or black", () => {
  assert.doesNotMatch(picker, /Color\.White|Color\.Black/);
  assert.doesNotMatch(picker, /RoundedCornerShape\(1[02]\.dp\)/);
  assert.match(picker, /clip\(RoundedCornerShape\(VeraRadius\.Control\)\)\.background\(Dx\.Text\)\.clickable \{[\s\S]*?onPlay\(best\)/);
  assert.match(picker, /val ink = VeraTokens\.onColour\(Dx\.Text\)/);
  assert.match(picker, /strong -> VeraTokens\.onColour\(Dx\.Text\)/);
  // (proved order and filters untouched: vera/proofs/PickerSpec.lean)
  assert.match(picker, /Sort\.Match -> if \(kept\.any \{ it\.veraRank != 0\.0 \}\) kept\.sortedByDescending \{ it\.veraRank \}/);
});

test("chips, menus and the ⋮ are 48 dp to touch, drawn at their old size", () => {
  const chip = fn(picker, "private fun Chip(");
  assert.match(chip, /Modifier\.height\(48\.dp\)\.clickable\(interactionSource = touch, indication = null\)/);
  assert.match(chip, /Modifier\.height\(34\.dp\)\.veraPress\(0\.94f\)\.clip\(CircleShape\)/);
  assert.match(chip, /\.indication\(touch, androidx\.compose\.material3\.ripple\(\)\)/);
  const menu = fn(picker, "private fun <T> Menu(");
  assert.match(menu, /Modifier\.height\(48\.dp\)\.clickable\(interactionSource = touch, indication = null\)/);
  assert.match(menu, /Modifier\.height\(34\.dp\)\.veraPress\(0\.94f\)\.clip\(CircleShape\)\.background\(Dx\.Raised\)/);
  const row = fn(picker, "private fun StreamRow(");
  assert.match(row, /Spacer\(Modifier\.width\(26\.dp\)\.height\(22\.dp\)\)/);
  assert.match(row, /Box\(Modifier\.align\(Alignment\.TopEnd\)\) \{\n\s+Box\(\n\s+Modifier\.size\(48\.dp\)\.veraPress\(0\.95f\)\.clip\(CircleShape\)\.clickable \{ menu = true \},/);
  assert.match(row, /contentDescription = "More ways to play", tint = Dx\.Muted, modifier = Modifier\.size\(22\.dp\)/);
});
