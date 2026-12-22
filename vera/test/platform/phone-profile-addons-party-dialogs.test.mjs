// Formerly vera/test/polish-profile-more-party.test.mjs (polish-profile-more-party / Group 3)
// Phone polish, group 3 (2026-12-08 audit): Profile, Addons and the watch party sheet. A wrong parental PIN shows
// inside the PIN dialog (it stays open), the dialogs use VeraDialog or its look, and "Code copied" is left to
// Android 13+'s own clipboard confirmation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "../repo.mjs";

const ui = join(repoRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui");
const read = (file) => readFileSync(join(ui, file), "utf8").replace(/\r\n/g, "\n");
const profile = read("ProfileScreen.kt");
const more = read("MoreScreens.kt");
const party = read("PartySheet.kt");

test("a wrong parental PIN stays inside the open PIN dialog, never a Toast", () => {
  for (const [file, src] of [["ProfileScreen.kt", profile], ["MoreScreens.kt", more]]) {
    assert.doesNotMatch(src, /Toast\.makeText/, `${file} still shows a Toast`);
    assert.match(src, /var veraPinWrong by remember \{ mutableStateOf<String\?>\(null\) \}/, file);
    assert.match(src, /PinDialog\(\s*"[^"]+",\s*error = veraPinWrong,\s*onCancel = \{[\s\S]{0,250}veraPinWrong = null[\s\S]{0,250}\},?\s*\) \{ pin ->\n\s+veraPinWrong = null\n/, file);
    assert.match(src, /else\s*\{?\s*veraPinWrong = "That isn't the parental PIN\."/, file);
  }
});

test("Sign out's confirm is the destructive red", () => {
  const signOut = profile.slice(profile.indexOf("if (veraSignOut) VeraDialog("), profile.indexOf("This signs the whole Stremio account"));
  assert.match(signOut, /confirmColor = VeraTokens\.Destructive/);
});

test("Report a problem keeps AlertDialog (Edit note vs outside tap) but wears VeraDialog's look", () => {
  const at = profile.indexOf("private fun ReportDialog(");
  const dialog = profile.slice(at, profile.indexOf("fun Line(", at));
  assert.match(dialog, /containerColor = Dx\.Surface/);
  assert.match(dialog, /titleContentColor = Dx\.Text/);
  assert.match(dialog, /textContentColor = VeraTokens\.TextSecondary/);
  assert.match(dialog, /shape = RoundedCornerShape\(VeraRadius\.Sheet\)/);
  assert.match(dialog, /onDismissRequest = \{ if \(!sending\) onClose\(\) \}/);
  assert.match(dialog, /TextButton\(modifier = Modifier\.veraPress\(0\.95f, enabled = !sending\), enabled = !sending, onClick = \{ preview = null \}\) \{ Text\("Edit note"/);
  assert.match(dialog, /color = VeraTokens\.DestructiveSoft/);
});

test("Add an addon is a VeraDialog that waits while installing", () => {
  assert.doesNotMatch(more, /\bAlertDialog\(/);
  const at = more.indexOf("VeraDialog(\n            title = \"Add an addon\"");
  assert.ok(at > 0, "Add an addon is a VeraDialog");
  const dialog = more.slice(at, more.indexOf("removing?.let", at));
  assert.match(dialog, /onDismiss = \{ if \(!working\) adding = false \}/);
  assert.match(dialog, /confirmLabel = if \(working\) "Installing…" else "Install"/);
  assert.match(dialog, /confirmEnabled = !working && link\.isNotBlank\(\)/);
  assert.match(dialog, /if \(failed == null\) \{ adding = false; say\("Addon installed"\) \} else problem = failed/);
});

test("Code copied is a Toast only below Android 13", () => {
  assert.match(party, /import android\.os\.Build\n/);
  assert.match(party, /if \(Build\.VERSION\.SDK_INT < Build\.VERSION_CODES\.TIRAMISU\) Toast\.makeText\(context, "Code copied", Toast\.LENGTH_SHORT\)\.show\(\)/);
});
