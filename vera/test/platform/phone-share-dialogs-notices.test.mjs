// Formerly vera/test/polish-share.test.mjs (polish-share / Group 4)
// Phone polish, group 4 (2026-12-08 audit): Share your setup's notices and dialogs use Vera's own pieces
// (VeraNotice, VeraDialog, the red of a destructive confirm) instead of Toasts and bare AlertDialogs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "../repo.mjs";

const share = readFileSync(join(repoRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/settings/VeraShare.kt"), "utf8")
  .replace(/\r\n/g, "\n");

test("Share your setup shows no Toasts", () => {
  assert.doesNotMatch(share, /Toast\b/);
  assert.doesNotMatch(share, /import android\.widget\.Toast/);
});

test("Stop sharing is a VeraDialog with a red confirm, and its failure is the app's snackbar", () => {
  const stop = share.slice(share.indexOf("if (stopping) VeraDialog("), share.indexOf("} else {", share.indexOf("if (stopping) VeraDialog(")));
  assert.ok(stop.length > 0, "the Stop sharing dialog is a VeraDialog");
  assert.match(stop, /title = "Stop sharing with \$who\?"/);
  assert.match(stop, /confirmLabel = "Stop sharing"/);
  assert.match(stop, /confirmColor = VeraTokens\.Destructive/);
  // (both dialogs are closed before the request, so the snackbar isn't under a scrim)
  assert.match(stop, /stopping = false\n\s+person = null\n\s+scope\.launch \{/);
  assert.match(stop, /VeraNotice\.say\(context, r\?\.optString\("error"\) \?: "Couldn't stop sharing\. Try again\."\)/);
});

test("The person dialog keeps AlertDialog (outside tap = Done) but wears VeraDialog's look", () => {
  const at = share.indexOf("onDismissRequest = { person = null }");
  assert.ok(at > 0);
  const stop = share.indexOf("dismissButton = { TextButton(modifier = Modifier.veraPress(0.95f), onClick = { stopping = true })", at);
  assert.ok(stop > at);
  const dialog = share.slice(at, stop + 200);
  assert.match(dialog, /containerColor = Dx\.Surface/);
  assert.match(dialog, /titleContentColor = Dx\.Text/);
  assert.match(dialog, /textContentColor = VeraTokens\.TextSecondary/);
  assert.match(dialog, /shape = RoundedCornerShape\(VeraRadius\.Sheet\)/);
  assert.match(dialog, /Text\(who, color = Dx\.Text, fontWeight = FontWeight\.SemiBold\)/);
  assert.match(dialog, /Text\("Done", color = VeraTokens\.Ivory, fontWeight = FontWeight\.SemiBold\)/);
  assert.match(dialog, /Text\("Stop sharing", color = VeraTokens\.Destructive\)/);
});

test("Cancel code's failure is the app's snackbar, same words", () => {
  assert.match(share, /else VeraNotice\.say\(context, result\?\.optString\("error"\)\?\.takeIf \{ it\.isNotEmpty\(\) \}\n\s+\?: "Vera couldn't confirm the cancellation\. Try again\."\)/);
});

test("The scanner's problems go on the code field's line", () => {
  assert.match(share, /private fun veraScan\(context: android\.content\.Context, onProblem: \(String\) -> Unit, onCode: \(String\) -> Unit\)/);
  assert.match(share, /onProblem\("Couldn't open the scanner\. Type the code instead\."\)/);
  assert.match(share, /if \(code\.length == 8\) onCode\(code\) else onProblem\("That isn't a Vera code\."\)/);
  assert.match(share, /veraScan\(context, onProblem = \{ problem = it \}\) \{ scanned -> typed = scanned; problem = null; look\(scanned\) \}/);
  // (the line under the field shows `problem` in the soft error red, not the accent)
  assert.match(share, /Text\(problem \?: "8 letters and numbers", color = if \(problem != null\) VeraTokens\.DestructiveSoft else Dx\.Muted/);
});
