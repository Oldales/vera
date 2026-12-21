// Formerly vera/test/polish-downloads.test.mjs (polish-downloads / Group 2)
// Phone polish, Downloads (2026-12-08 audit, group 2): DownloadUi.kt and VeraSaved.kt say things through Vera's
// snackbar (VeraNotice), their dialogs are VeraDialogs, and Downloads / Settings switch with a sideways swipe as
// Addons' tabs do.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "../repo.mjs";

const ui = join(repoRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui");
const text = (file) => readFileSync(join(ui, file), "utf8").replace(/\r\n/g, "\n");

test("Downloads' notices go through VeraNotice, wording kept", () => {
  const dl = text("DownloadUi.kt");
  assert.doesNotMatch(dl, /Toast/);
  assert.match(dl, /VeraNotice\.say\(context, "Already downloaded"\)/);
  assert.match(dl, /VeraNotice\.say\(context, message\)/);
  // (the storage move's failure, said once its dialog has closed, not under the dialog's scrim)
  assert.match(dl, /progress = null\n\s+onMoving\(null\)\n\s+VeraNotice\.say\(context, msg\)/);
  const saved = text("library/VeraSaved.kt");
  assert.doesNotMatch(saved, /Toast/);
  assert.equal(saved.match(/VeraNotice\.say\(app, "This title isn't allowed on a kids profile\."\)/g)?.length, 2);
});

test("the quality and storage dialogs are VeraDialogs", () => {
  const dl = text("DownloadUi.kt");
  assert.doesNotMatch(dl, /AlertDialog/);
  const quality = dl.slice(dl.indexOf("private fun QualityDialog("), dl.indexOf("fun DownloadIcon("));
  assert.match(quality, /VeraDialog\(\n\s+title = "Download \$\{ask\.title\}",/);
  assert.match(quality, /confirmLabel = "Cancel",\n\s+onConfirm = onDismiss,\n\s+dismissLabel = null,/);
  assert.match(quality, /if \(ask\.detail\.isNotEmpty\(\)\) item \{ Text\(ask\.detail/);
  const storage = dl.slice(dl.indexOf("private fun DownloadSettings("), dl.indexOf("private fun SettingPick("));
  assert.match(storage, /VeraDialog\(\n\s+title = "Save downloads to \$\{p\.label\.lowercase\(\)\}\?",/);
  // (while moving: can't be closed, no Cancel, the button greyed)
  assert.match(storage, /onDismiss = \{ if \(progress == null\) onMoving\(null\) \}/);
  assert.match(storage, /dismissLabel = if \(progress == null\) "Cancel" else null,/);
  assert.match(storage, /confirmEnabled = progress == null,/);
});

test("Downloads and Settings switch with a sideways swipe, off while a dialog is open", () => {
  const dl = text("DownloadUi.kt");
  const screen = dl.slice(dl.indexOf("fun DownloadsScreen("), dl.indexOf("private fun DownloadRowMenu("));
  assert.match(dl, /private val DOWNLOAD_TABS = listOf\("0", "1"\)/);
  // (Library's swipe, the shared VeraTabPager: REV 154; the pill moves with the pages)
  assert.match(screen, /val tabPager = rememberVeraTabPager\(DOWNLOAD_TABS, tab\.toString\(\)\) \{ tab = it\.toInt\(\) \}/);
  // (main quest #9: the underline tabs Library and Search use, moving with the pages)
  assert.match(screen, /VeraTypeTabs\([\s\S]*?Modifier\.padding\(horizontal = VeraSpace\.tabsInset\),\s+pagerProgress = tabPager\.progress,/);
  assert.match(screen, /VeraTabPager\(tabPager, Modifier\.fillMaxWidth\(\)\.weight\(1f\), enabled = removing == null && !veraAsk && moving == null\)/);
  // (the dialogs' state lives on the screen, so the swipe can see it)
  assert.match(screen, /var veraAsk by remember \{ mutableStateOf\(false\) \}/);
  assert.match(screen, /var moving by remember \{ mutableStateOf<Downloads\.Place\?>\(null\) \}/);
  assert.match(screen, /DownloadSettings\(moving\) \{ moving = it \}/);
  assert.doesNotMatch(dl.slice(dl.indexOf("private fun DownloadSettings(")), /var moving by/);
  // (the swipe covers everything under the pills, not the pills themselves)
  assert.ok(screen.indexOf("VeraTypeTabs(") < screen.indexOf("VeraTabPager(tabPager"));
  assert.doesNotMatch(screen, /Choices\(/);
});
