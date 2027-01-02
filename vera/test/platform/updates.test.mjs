// The update popup across Android phone/TV, iOS/iPad, and Windows:
// "Update available" (and the Vera bottom sheet on Android phone) with the two versions ("<have> → <latest>"),
// checking once a day on mobile/TV and once a week on Windows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { androidRoot, buildRoot, iosRoot, repoRoot, sliceBetween } from "../repo.mjs";

const readme = readFileSync(join(repoRoot, "README.md"), "utf8");
const updatesKt = readFileSync(join(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/Updates.kt"), "utf8").replace(/\r\n/g, "\n");
const autoUpdateTs = readFileSync(join(buildRoot, "app/src/core/AutoUpdate.ts"), "utf8").replace(/\r\n/g, "\n");
const updateModalTs = readFileSync(join(buildRoot, "app/src/components/update-modal/updateModal.ts"), "utf8").replace(/\r\n/g, "\n");
const iosOffer = readFileSync(join(iosRoot, "ios/Dxbi/UI/Notices/UpdateOffer.swift"), "utf8").replace(/\r\n/g, "\n");
const iosUpdates = readFileSync(join(iosRoot, "ios/Dxbi/Engine/Updates.swift"), "utf8").replace(/\r\n/g, "\n");

function loadReleaseNotesRenderer() {
    const start = updateModalTs.indexOf("function escapeHtml(");
    const end = updateModalTs.indexOf("\nexport async function getUpdateModalTemplate(");
    assert.ok(start >= 0 && end > start, "Could not locate renderReleaseNotes helpers in updateModal.ts");
    const js = updateModalTs
        .slice(start, end)
        .replace(/^export\s+/gm, "")
        .replace(/\(([^)]*)\):\s*string\s*\{/g, (_, params) => `(${params.replace(/:\s*string\b/g, "")}) {`)
        .replace(/:\s*string\[\]\s*=/g, " =")
        .replace(/\s+as string\b/g, "");
    return vm.runInNewContext(`${js}\n({ escapeHtml, formatInline, renderReleaseNotes })`);
}

test('the phone uses VeraUpdateSheet and TV falls back to "Update available", then the two versions, with two buttons', () => {
    assert.match(updatesKt, /if \(Phone\.offerUpdate\(activity, current, found\)\) return@runOnUiThread/);
    assert.match(updatesKt, /\.setTitle\("Update available"\)/);
    assert.match(updatesKt, /\.setMessage\(formatTvDialogMessage\(current, latest, found\.notes\)\)/);
    assert.match(updatesKt, /val header = "\$current → \$latest"/);
    assert.match(updatesKt, /setPositiveButton\("Update now"\) \{ _, _ -> download\(activity, found\.url, found\.size, latest\) \}/);
    assert.match(updatesKt, /setNegativeButton\("Not now", null\)/);
    assert.doesNotMatch(updatesKt, /setNeutralButton/);
    assert.match(updatesKt, /if \(!asked\(\) && veraOffered == latest\) return/);
    assert.match(updatesKt, /dialog\.getButton\(AlertDialog\.BUTTON_POSITIVE\)\?\.requestFocus\(\)/);
});

test("the phone and TV look for a release once a day, and write the clock only after a look that worked", () => {
    assert.match(updatesKt, /private const val VERA_CHECK_MS = 24 \* 60 \* 60 \* 1000L/);
    assert.doesNotMatch(updatesKt, /VERA_WEEK_MS/, "the week wait is gone");
    assert.match(updatesKt, /if \(isBeta\) \(if \(isColdStart\) BETA_COLD_CHECK_MS else BETA_CHECK_MS\) else VERA_CHECK_MS/);
    assert.match(updatesKt, /if \(!asked\(\) && !shouldRunAutoCheck\(now, lastPersisted, BuildConfig\.IS_BETA, isColdStart\)\) \{/);
    assert.match(updatesKt, /fun checkApp\(activity: MainActivity, veraAsked: Boolean = false, inRow: Boolean = false\)/);
    assert.match(updatesKt, /val isSkipped = prefs\.getString\("skipped", null\) == latest/);
    assert.match(updatesKt, /if \(!asked\(\) && isSkipped\) return/);
    assert.match(updatesKt, /val live = try \{ fromApi\(\) \}[^\n]*\n\s*if \(live != null\) prefs\.edit\(\)\.putLong\("veraLastCheck", System\.currentTimeMillis\(\)\)\.apply\(\)/);
});

test("the iPhone and iPad look once a day too, and offer it on a sheet that opens GitHub's page", () => {
    assert.match(iosUpdates, /return last == 0 \|\| age < 0 \|\| age >= 24 \* 60 \* 60/);
    assert.doesNotMatch(iosUpdates, /age >= 7 \* 24 \* 60 \* 60/);
    assert.match(iosUpdates, /private static let asset = "Vera-iOS\.ipa"/);
    assert.match(iosOffer, /title: "Vera \\\(release\.version\) is ready"/);
    assert.match(iosOffer, /Text\("\\\(Page\.version\) → \\\(release\.version\)"\)/);
    assert.match(iosOffer, /UIApplication\.shared\.open\(release\.page\)/);
    assert.match(iosOffer, /label: "Not now", wide: true\) \{ dismiss\(\) \}/);
    assert.match(iosOffer, /Updates\.skip\(release\)\n\s*dismiss\(\)/);
});

test("the iPhone's offer waits until nothing else is on screen, and the day's look counts only once it's offered", () => {
    const check = sliceBetween(iosUpdates, "static func check(", "static func ask(");
    assert.match(check, /if wanted \{ await untilClear\(\) \}\n\s*defaults\.set\(Date\(\)\.timeIntervalSince1970, forKey: "vera\.lastCheck"\)/);
    assert.match(iosUpdates, /while !\(\(desk\.clear && bare\) \|\| \(desk\.overCover && coverBare\)\) \{/);
    assert.match(iosUpdates, /static var bare: Bool \{ PlayerHost\.front\(\)\.map \{ \$0\.presentingViewController == nil \} \?\? false \}/);
    assert.match(iosUpdates, /static var coverBare: Bool \{/);
    const news = readFileSync(join(iosRoot, "ios/Dxbi/UI/Notices/WhatsNewView.swift"), "utf8").replace(/\r\n/g, "\n");
    // (What's new waits for an open sheet too, and stays queued until then)
    assert.match(news, /while !Task\.isCancelled, !Updates\.bare \{[^\n]*\n\s*guard !Task\.isCancelled else \{ return \}\n\s*news = waiting/);
    // (the welcome screen of a Stremio that never starts may offer it too, after a while)
    assert.match(news, /welcome: Bool \{ \(stremio\.ready \|\| late\) && stremio\.account\?\.signedIn != true && !stremio\.guest \}/);
    assert.match(news, /news == nil && \(welcome \|\| \(quiet && waiting == nil\)\), initial: true\) \{ _, clear in Updates\.desk\.clear = clear \}/);
});

test("Check for updates says the same on the iPhone as on Android", () => {
    for (const words of ["Looking for an update…", "Couldn't check for updates right now. Try again in a moment.", "You have the latest: Vera "]) {
        assert.ok(updatesKt.includes(words) && iosUpdates.includes(words), words);
    }
});

test("Step 0.1 transition: iOS and Android updaters fall back cleanly when private token is revoked", () => {
    // iOS: fallback repo is Oldales/vera, retries unauthenticated on 401/403, and falls back to fromPage()
    assert.doesNotMatch(iosUpdates, /notdxbi\/dxbi-stremio/, "iOS fallback repo must not point at upstream dxbi");
    assert.match(iosUpdates, /"Oldales\/vera"/);
    assert.match(iosUpdates, /if authToken != nil, status == 401 \|\| status == 403/);
    assert.match(iosUpdates, /var found = await fromApi\(\)\n\s*if found == nil \{ found = await fromPage\(\) \}/);
    assert.match(iosUpdates, /page\.path\.hasPrefix\("\/\\\(repo\)\/releases\/tag\/"\)/);

    // Android: VERA_PRIVATE is false for public repo updates, while PLUGIN_SELF_UPDATE stays false
    // (keeping checkPlugin disabled), fromPage() is unblocked, and both get() and fetchApk() retry once without Authorization on HTTP 401/403
    assert.match(updatesKt, /private const val VERA_PRIVATE = false/);
    assert.match(updatesKt, /private const val PLUGIN_SELF_UPDATE = false/);
    assert.match(updatesKt, /if \(!ENABLED \|\| !PLUGIN_SELF_UPDATE\) return@thread/);
    const fromPageSection = sliceBetween(updatesKt, "fun fromPage(", "private val veraLock");
    assert.doesNotMatch(fromPageSection, /if \(VERA_PRIVATE\) return null/);
    assert.match(updatesKt, /firstRes\.code == 401 \|\| firstRes\.code == 403/);
});

test("Windows offers the update as ready in the same words", () => {
    assert.match(autoUpdateTs, /title: "Update available",/);
    assert.match(autoUpdateTs, /message: `\$\{app\.getVersion\(\)\} → \$\{info\.version\}`/);
    assert.doesNotMatch(autoUpdateTs, /is ready to install\./);
});

test("README says once a day for the Android apps, the iPhone and the iPad, once a week for Windows, and quotes the popup", () => {
    assert.match(readme, /The Android phone, Android TV, iPhone and iPad look for a new release at most once a day, and Windows at most once a week\./);
    assert.match(readme, /\*\*"Update available"\*\* prompt/);
    assert.match(readme, /To check right away: \*Profile → Check for updates\* on the phone,\nthe profile menu on TV, or \*Settings → Check for updates\* on Windows\./);
    assert.doesNotMatch(readme, /every app looks for an update by itself at most once a week/);
    assert.doesNotMatch(readme, /update[- ]token|VERA_UPDATE_TOKEN|private repo/i, "the public README has no update-token steps");
});

test("renderReleaseNotes escapes untrusted HTML/XSS while rendering headings, lists, bold, and code", () => {
    const { renderReleaseNotes } = loadReleaseNotesRenderer();
    const untrusted = [
        "# Heading <script>alert(1)</script>",
        "",
        "- list item with **bold**, `code`, and <script>alert(1)</script>",
        "2. second item with `x < y` & **strong**",
        "",
        'Plain <img src=x onerror="alert(\'xss\')"> line 1',
        "line 2 & <script>alert(1)</script>",
    ].join("\n");

    const html = renderReleaseNotes(untrusted);
    assert.doesNotMatch(html, /<script>/i);
    assert.doesNotMatch(html, /<\/script>/i);
    assert.doesNotMatch(html, /<img\b/i);
    assert.equal(
        html,
        [
            "<h1>Heading &lt;script&gt;alert(1)&lt;/script&gt;</h1>",
            "<ul>",
            "<li>list item with <strong>bold</strong>, <code>code</code>, and &lt;script&gt;alert(1)&lt;/script&gt;</li>",
            "<li>second item with <code>x &lt; y</code> &amp; <strong>strong</strong></li>",
            "</ul>",
            "<p>Plain &lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt; line 1<br>line 2 &amp; &lt;script&gt;alert(1)&lt;/script&gt;</p>",
        ].join("\n"),
    );

    assert.equal(renderReleaseNotes(""), "<p>No release notes available.</p>");

    const titled = renderReleaseNotes("- **Smarter subtitles** — Works for **foreign** <audio>.");
    assert.equal(
        titled,
        [
            "<ul>",
            '<li class="vera-note-item"><div class="vera-note-title">Smarter subtitles</div><div class="vera-note-body">Works for <strong>foreign</strong> &lt;audio&gt;.</div></li>',
            "</ul>",
        ].join("\n"),
    );
});
