// Per-device release notes generator, validator, workflow wiring, and Windows Updater/modal filtering tests.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import vm from "node:vm";
import * as esbuild from "esbuild";
import { buildRoot, repoRoot } from "../repo.mjs";
import {
    ALLOWED_CATEGORIES,
    ALLOWED_SECTIONS,
    MAX_BODY_CHARS,
    MAX_BULLETS_PER_DEVICE,
    MAX_CHARS_PER_DEVICE,
    extractDeviceNotes,
    readNotesForVersion,
    renderReleaseBody,
    validateReleaseNotes,
} from "../../release-notes.mjs";
import {
    classifyCommit,
    formatBetaWhatsNew,
    readCommitSubjects,
    renderBetaReleaseBody,
    renderIosBetaSummary,
} from "../../beta-notes.mjs";

const OLD_RELEASE_238618 = [
    "Vera 2.38.618 (forked from dx.bi v2.38.4).",
    "",
    "Which file do I download?",
    "",
    "- Android phones and tablets: Vera-Android-arm64-v8a.apk (most devices), Vera-Android-armeabi-v7a.apk (older 32-bit), or Vera-Android.apk (universal)",
    "- Fire TV, Android TV, Google TV: Vera-TV-arm64-v8a.apk, Vera-TV-armeabi-v7a.apk, or Vera-TV.apk (universal)",
    "- Windows: Vera-Setup-x64.exe (installed copies update themselves). The installer isn't code-signed, so SmartScreen may warn: choose More info, then Run anyway.",
    "- iPhone and iPad: Vera-iOS.ipa. It isn't signed: install it with SideStore, AltStore or Sideloadly, which sign it with your own Apple ID.",
    "",
    "Check a download against SHA256SUMS.txt (`sha256sum -c SHA256SUMS.txt --ignore-missing` on Linux, `shasum -a 256 <file>` on macOS, `Get-FileHash <file>` in PowerShell).",
    "",
].join("\n");

function compileTs(relPath) {
    const absPath = join(buildRoot, relPath);
    const src = readFileSync(absPath, "utf8");
    const { code } = esbuild.transformSync(src, {
        loader: "ts",
        format: "cjs",
        target: "node20",
        sourcefile: absPath,
    });
    return { code, absPath };
}

function loadTs(relPath, mocks, globals = {}) {
    const { code, absPath } = compileTs(relPath);
    const mod = { exports: {} };
    const req = (spec) => {
        if (Object.prototype.hasOwnProperty.call(mocks, spec)) return mocks[spec];
        throw new Error(`Unexpected require(${spec}) from ${relPath}`);
    };
    const sandbox = {
        module: mod,
        exports: mod.exports,
        require: req,
        __filename: absPath,
        __dirname: join(absPath, ".."),
        console,
        Buffer,
        URL,
        Set,
        Map,
        Date,
        Promise,
        Error,
        Array,
        Object,
        String,
        Number,
        Boolean,
        RegExp,
        process,
        ...globals,
    };
    vm.runInNewContext(code, sandbox, { filename: absPath });
    return mod.exports;
}

describe("vera/release-notes.mjs generator and validator", () => {
    test("validates and renders vera/notes/2.38.621.md without fork text", () => {
        const { rel, content } = readNotesForVersion("2.38.621");
        const rendered = renderReleaseBody(content, rel);

        assert.ok(rendered.startsWith("## What's new\n"), "release body opens with ## What's new");
        assert.match(rendered, /### All devices\n- /);
        assert.match(rendered, /### Android phone and tablet\n- /);
        assert.doesNotMatch(rendered, /^### TV$/m, "omits empty TV heading");
        assert.doesNotMatch(rendered, /^### Windows$/m, "omits empty Windows heading");
        assert.doesNotMatch(rendered, /^### iPhone and iPad$/m, "omits empty iOS heading");
        assert.match(rendered, /\n\n## Which file do I download\?\n/);
        assert.match(rendered, /SHA256SUMS\.txt/);
        assert.doesNotMatch(rendered, /forked from/i);
    });

    test("validates all existing 2.38.621+ vera/notes/*.md files cleanly", () => {
        const files = readdirSync(join(repoRoot, "vera/notes"))
            .filter((f) => f.endsWith(".md") && f !== "2.38.548.md")
            .sort();
        assert.ok(files.length >= 10, "expected historical release notes files");
        for (const file of files) {
            const version = file.replace(/\.md$/, "");
            const { rel, content } = readNotesForVersion(version);
            const rendered = renderReleaseBody(content, rel, { version });
            assert.ok(rendered.startsWith("## What's new\n"), `${version} renders cleanly`);
        }
    });

    test("supports New/Improved/Fixed categories and compact **Area:** bullets on 2.38.624+", () => {
        const grouped = [
            "## What's new",
            "",
            "### All devices",
            "#### New",
            "- **Release notes:** Grouped updates into New, Improved, and Fixed sections.",
            "#### Fixed",
            "- **Subtitles:** Fixed timing drift after jumping ahead.",
            "",
            "### Android phone and tablet",
            "#### Improved",
            "- **Title pages:** Posters and recommendations load sooner.",
            "#### Fixed",
            "- **Casting:** Volume keys now adjust the TV right away.",
        ].join("\n");

        const rendered = renderReleaseBody(grouped, "vera/notes/2.38.634.md", { version: "2.38.634" });
        assert.match(rendered, /#### New\n- \*\*Release notes:\*\*/);
        assert.match(rendered, /#### Fixed\n- \*\*Casting:\*\*/);

        assert.equal(
            extractDeviceNotes(rendered, "Android phone and tablet"),
            [
                "#### New",
                "- **Release notes:** Grouped updates into New, Improved, and Fixed sections.",
                "",
                "#### Improved",
                "- **Title pages:** Posters and recommendations load sooner.",
                "",
                "#### Fixed",
                "- **Subtitles:** Fixed timing drift after jumping ahead.",
                "- **Casting:** Volume keys now adjust the TV right away.",
            ].join("\n"),
        );

        assert.equal(
            extractDeviceNotes(rendered, "Windows"),
            [
                "#### New",
                "- **Release notes:** Grouped updates into New, Improved, and Fixed sections.",
                "",
                "#### Fixed",
                "- **Subtitles:** Fixed timing drift after jumping ahead.",
            ].join("\n"),
        );
    });

    test("rejects invalid, duplicate, empty, or mixed category headings", () => {
        assert.throws(
            () => validateReleaseNotes("## What's new\n\n### All devices\n#### Misc\n- **App:** Note.\n", "vera/notes/2.38.634.md"),
            new RegExp(`unknown category heading "#### Misc".*${ALLOWED_CATEGORIES.join(", ")}`, "i"),
        );
        assert.throws(
            () => validateReleaseNotes("## What's new\n\n### All devices\n#### Fixed\n- **App:** One.\n#### Fixed\n- **App:** Two.\n", "vera/notes/2.38.634.md"),
            /duplicate category "#### Fixed"/i,
        );
        assert.throws(
            () => validateReleaseNotes("## What's new\n\n### All devices\n#### New\n\n#### Fixed\n- **App:** One.\n", "vera/notes/2.38.634.md"),
            /category "#### New" under "### All devices" has no bullets/i,
        );
        assert.throws(
            () => validateReleaseNotes("## What's new\n\n### All devices\n- **App:** Flat.\n#### Fixed\n- **App:** Grouped.\n", "vera/notes/2.38.634.md"),
            /cannot mix uncategorized bullets/i,
        );
        assert.throws(
            () => validateReleaseNotes("## What's new\n\n### All devices\n##### Too deep\n- **App:** Note.\n", "vera/notes/2.38.634.md"),
            /unsupported heading level/i,
        );
    });

    test("enforces scannable format, relaxed per-device limits, and plain language on 2.38.624+", () => {
        assert.throws(
            () => validateReleaseNotes("## What's new\n\n### All devices\n- Just a plain untitled sentence.\n", "vera/notes/2.38.625.md"),
            /must use "- \*\*Area:\*\* One short plain sentence\." or "- \*\*Short title\*\* — One short plain sentence\." format/,
        );
        assert.throws(
            () => validateReleaseNotes(
                "## What's new\n\n### All devices\n- **This title is way too long to scan quickly on a phone screen** — Short body.\n",
                "vera/notes/2.38.625.md",
            ),
            /max 45/i,
        );
        assert.throws(
            () => validateReleaseNotes(
                `## What's new\n\n### All devices\n- **Long note:** ${"a".repeat(MAX_BODY_CHARS + 5)}.\n`,
                "vera/notes/2.38.625.md",
            ),
            new RegExp(`max ${MAX_BODY_CHARS}`, "i"),
        );
        assert.throws(
            () => validateReleaseNotes(
                "## What's new\n\n### All devices\n- **Safer keys** — Encrypted with Android Keystore.\n",
                "vera/notes/2.38.625.md",
            ),
            /technical or security-plumbing jargon \("Keystore"\)/i,
        );
        assert.throws(
            () => validateReleaseNotes(
                "## What's new\n\n### All devices\n- **Bug fix:** Fixed crash in `Updates.kt`.\n",
                "vera/notes/2.38.625.md",
            ),
            /inline code backticks/i,
        );
        const tooManyForPhone = [
            "## What's new",
            "",
            "### All devices",
            ...Array.from({ length: 8 }, (_, i) => `- **Shared ${i + 1}:** Short note.`),
            "",
            "### Android phone and tablet",
            ...Array.from({ length: MAX_BULLETS_PER_DEVICE - 7 }, (_, i) => `- **Phone ${i + 1}:** Short note.`),
        ].join("\n");
        assert.throws(
            () => validateReleaseNotes(tooManyForPhone, "vera/notes/2.38.634.md"),
            new RegExp(`Android phone and tablet gets ${MAX_BULLETS_PER_DEVICE + 1} bullets.*max of ${MAX_BULLETS_PER_DEVICE}`, "i"),
        );
        const tooManyChars = [
            "## What's new",
            "",
            "### All devices",
            ...Array.from({ length: 12 }, (_, i) => `- **Item ${i + 1}:** ${"word ".repeat(35).trim()}.`),
        ].join("\n");
        assert.throws(
            () => validateReleaseNotes(tooManyChars, "vera/notes/2.38.634.md"),
            new RegExp(`max ${MAX_CHARS_PER_DEVICE}`, "i"),
        );
    });

    test("rejects missing, empty, unknown-heading, duplicate, or empty-section notes", () => {
        assert.throws(() => readNotesForVersion("9.99.999"), /Missing release notes file/);
        assert.throws(() => validateReleaseNotes(""), /empty/i);
        assert.throws(() => validateReleaseNotes("### All devices\n- hi\n"), /must start with "## What's new"/);
        assert.throws(
            () => validateReleaseNotes("## What's new\n\n### Android\n- hi\n"),
            new RegExp(`unknown device heading "### Android".*${ALLOWED_SECTIONS.join(", ")}`, "i"),
        );
        assert.throws(
            () => validateReleaseNotes("## What's new\n\n### TV\n\n### Windows\n- fix\n"),
            /section "### TV" has no bullets/i,
        );
        assert.throws(
            () => validateReleaseNotes("## What's new\n\n### Windows\n- one\n\n### Windows\n- two\n"),
            /duplicate section "### Windows"/i,
        );
        assert.throws(
            () => validateReleaseNotes("## What's new\n\n### Windows\n- one\n\n## Which file do I download?\n- a\n"),
            /unexpected heading "## Which file do I download\?"/i,
        );
        assert.throws(
            () => validateReleaseNotes("## What's new\n\n- stray bullet\n"),
            /expected a device heading/i,
        );
    });

    test("workflows omit forked-from text and unused upstream vars, and build.yml validates notes", () => {
        const buildYml = readFileSync(join(repoRoot, ".github/workflows/build.yml"), "utf8");
        const betaYml = readFileSync(join(repoRoot, ".github/workflows/beta.yml"), "utf8");

        assert.doesNotMatch(buildYml, /forked from/i);
        assert.doesNotMatch(betaYml, /forked from/i);
        assert.doesNotMatch(buildYml, /\bUPSTREAM\b/);
        assert.doesNotMatch(betaYml, /\bUPSTREAM\b/);
        assert.doesNotMatch(buildYml, /outputs\.upstream|echo "upstream=/);
        assert.doesNotMatch(betaYml, /outputs\.upstream|echo "upstream=/);
        assert.match(buildYml, /node vera\/release-notes\.mjs --check "\$version"/);
        assert.match(buildYml, /node "\$GITHUB_WORKSPACE\/vera\/release-notes\.mjs" --render "\$VERSION" > notes\.md/);
        assert.match(betaYml, /node vera\/beta-notes\.mjs/);
        assert.match(betaYml, /VERA_WHATS_NEW_FILE:/);
        assert.match(betaYml, /--notes-file beta-notes\/beta-ios-summary\.txt/);
    });
});

describe("vera/beta-notes.mjs per-build beta release notes", () => {
    test("leaves out commits that touch only the install website, docs and tests", () => {
        const dir = mkdtempSync(join(tmpdir(), "vera-beta-notes-"));
        try {
            const git = (...args) =>
                execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, stdio: "pipe" });
            let n = 0;
            const commit = (subject, ...files) => {
                for (const file of files) {
                    mkdirSync(dirname(join(dir, file)), { recursive: true });
                    writeFileSync(join(dir, file), `${++n}\n`);
                }
                git("add", "-A");
                git("commit", "-q", "-m", subject);
            };
            git("init", "-q", "-b", "main");
            commit("Base", "ios/Dxbi/App.swift", "CHANGELOG.md");
            git("tag", "v1");

            // the files of #168
            commit("iPhone: the install guide", "CHANGELOG.md", "ios/INSTALL-PLAN.md", "ios/install/setup.html", "ios/install/screens/a.png", "ios/Tests/plan.mjs", "vera/test/a.test.mjs");
            commit("Only tests", "vera/proofs/A.lean", "app/test/a.test.mjs", "tv/app/src/test/A.kt", "tv/app/src/testMobile/B.kt", "tv/app/src/androidTestMobile/C.kt");
            assert.deepEqual(readCommitSubjects("v1", dir), []);
            assert.match(formatBetaWhatsNew(readCommitSubjects("v1", dir)), /\*\*Beta build:\*\*/);

            // an app file beside them counts, and so does a path that only looks like one of them
            commit("iPhone: home", "ios/Dxbi/App.swift", "ios/install/setup.html", "CHANGELOG.md");
            commit("Phone: installer", "tv/app/src/mobile/install/Installer.kt");
            // a merged branch whose change was undone in it is still listed, as without the filter
            git("checkout", "-q", "-b", "side");
            commit("Windows: try", "app/src/a.ts");
            git("rm", "-q", "app/src/a.ts");
            git("commit", "-q", "-m", "Windows: undo");
            git("checkout", "-q", "main");
            commit("TV: focus", "tv/app/src/tv/A.kt");
            git("merge", "-q", "--no-ff", "-m", "Merge side", "side");
            const expected = ["Phone: installer", "TV: focus", "Windows: try", "Windows: undo", "iPhone: home"];
            assert.deepEqual(readCommitSubjects("v1", dir).sort(), expected);
            assert.deepEqual(readCommitSubjects("v1", join(dir, "ios")).sort(), expected, "from any folder");

            // more skipped commits than the limit don't push the app's own out
            for (let i = 0; i < 31; i++) commit(`Site ${i}`, "ios/install/setup.html");
            assert.deepEqual(readCommitSubjects("v1", dir).sort(), expected);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    test("classifies commits into devices, categories, and plain areas while filtering noise and plumbing", () => {
        assert.equal(classifyCommit("Merge pull request #123 from Oldales/foo"), null);
        assert.equal(classifyCommit('Revert "feat(phone): add quick audio switcher"'), null);
        assert.equal(classifyCommit("revert: feat(tv): new focus ring"), null);
        assert.equal(classifyCommit("chore!: drop old node"), null);
        assert.equal(classifyCommit("docs!: rewrite readme"), null);
        assert.equal(classifyCommit("Bump com.google.zxing:core from 3.5.3 to 3.5.4 in /tv"), null);
        assert.equal(classifyCommit("release: Vera 2.38.633 (#160)"), null);
        assert.equal(classifyCommit("2.38.4: upstream sync"), null);
        assert.equal(classifyCommit("README: document beta channel"), null);
        assert.equal(classifyCommit("Changelog: add 2.38.633 section"), null);
        assert.equal(classifyCommit("docs: update README"), null);
        assert.equal(classifyCommit("ci: pin GitHub Actions"), null);
        assert.equal(classifyCommit("chore(deps): bump esbuild"), null);
        assert.equal(classifyCommit("Catalog builder: try the anime list again"), null);
        assert.deepEqual(classifyCommit("perf(title-page): static /s/v1/ids.json and Android Brotli (#161)"), {
            internal: true,
            devices: ["All devices"],
        });
        assert.deepEqual(classifyCommit("fix(phone): web**view** stays put"), {
            internal: true,
            devices: ["Android phone and tablet"],
        });
        assert.deepEqual(classifyCommit("feat(phone): add quick audio switcher (#170)"), {
            devices: ["Android phone and tablet"],
            category: "New",
            area: null,
            description: "Add quick audio switcher.",
        });
        assert.deepEqual(classifyCommit("TV: keep focus on the active row"), {
            devices: ["TV"],
            category: "Improved",
            area: null,
            description: "Keep focus on the active row.",
        });
        assert.deepEqual(classifyCommit("Android TV: fix focus after Back"), {
            devices: ["TV"],
            category: "Fixed",
            area: null,
            description: "Fix focus after Back.",
        });
        assert.deepEqual(classifyCommit("Fire TV: remote wakes smoothly"), {
            devices: ["TV"],
            category: "Improved",
            area: null,
            description: "Remote wakes smoothly.",
        });
        assert.deepEqual(classifyCommit("Fix the player: it stops after a seek"), {
            devices: ["All devices"],
            category: "Fixed",
            area: null,
            description: "Fix the player: it stops after a seek.",
        });
        assert.deepEqual(classifyCommit("iPhone: macOS and iPhone downloads resume cleanly"), {
            devices: ["iPhone and iPad"],
            category: "Improved",
            area: null,
            description: "macOS and iPhone downloads resume cleanly.",
        });
        assert.deepEqual(classifyCommit("feat(phone, tv): faster subtitle loading"), {
            devices: ["Android phone and tablet", "TV"],
            category: "New",
            area: null,
            description: "Faster subtitle loading.",
        });
        assert.deepEqual(classifyCommit("perf(more-like): speed up title page recommendations (#169)"), {
            devices: ["All devices"],
            category: "Improved",
            area: "More Like This",
            description: "Speed up title page recommendations.",
        });
        assert.deepEqual(classifyCommit("fix(tv, subtitles): prevent overlap on dual lines (#171)"), {
            devices: ["TV"],
            category: "Fixed",
            area: "Subtitles",
            description: "Prevent overlap on dual lines.",
        });
    });

    test("formats strict plain-language beta notes, GitHub pre-release body, and SideStore iOS summary", () => {
        const whatsNew = formatBetaWhatsNew([
            "Merge branch 'main' into beta/test",
            'Revert "feat(phone): temporary flag"',
            "Bump com.google.zxing:core from 3.5.3 to 3.5.4 in /tv",
            "docs: update README",
            "ci: pin actions",
            "Catalog builder: retry anime list",
            "perf(title-page): static /s/v1/ids.json and Android Brotli (#161)",
            "refactor(phone): simplify cache internals",
            "perf(more-like): faster recommendations (#169)",
            "fix(phone): stop crash when casting starts (#172)",
            "feat(ios): show grouped release notes (#173)",
            "TV: remote focus stays steady",
        ]);

        // Every generated beta note must pass the strict viewer-facing validator.
        assert.doesNotThrow(() => validateReleaseNotes(whatsNew, "beta-whats-new.md", { strict: true }));
        assert.doesNotMatch(whatsNew, /README|ids\.json|Brotli|Catalog builder|pin actions|zxing|Revert/i);
        assert.match(whatsNew, /^## What's new\n/);
        assert.match(whatsNew, /### All devices\n#### Improved\n- \*\*More Like This:\*\* Faster recommendations\.\n- \*\*Under the hood:\*\*/);
        assert.match(whatsNew, /### Android phone and tablet\n#### Fixed\n- \*\*Android:\*\* Stop crash when casting starts\./);
        assert.match(whatsNew, /### TV\n#### Improved\n- \*\*TV:\*\* Remote focus stays steady\./);
        assert.match(whatsNew, /### iPhone and iPad\n#### New\n- \*\*iPhone and iPad:\*\* Show grouped release notes\./);

        const body = renderBetaReleaseBody({
            version: "2.38.633.341",
            branch: "beta/test",
            sha: "abcdef1234567890",
            whatsNew,
        });
        assert.match(body, /## What's new/);
        assert.match(body, /\n\n## About this beta\n/);
        assert.doesNotMatch(body, /forked from/i);

        // Under the hood appears once on phone (not duplicated across All devices + Android).
        const phoneNotes = extractDeviceNotes(body, "Android phone and tablet");
        assert.equal(
            phoneNotes,
            [
                "#### Improved",
                "- **More Like This:** Faster recommendations.",
                "- **Under the hood:** Performance, reliability, and behind-the-scenes improvements.",
                "",
                "#### Fixed",
                "- **Android:** Stop crash when casting starts.",
            ].join("\n"),
        );

        const iosSummary = renderIosBetaSummary(whatsNew, "2.38.633.341");
        assert.equal(
            iosSummary,
            [
                "New",
                "• iPhone and iPad: Show grouped release notes.",
                "",
                "Improved",
                "• More Like This: Faster recommendations.",
                "• Under the hood: Performance, reliability, and behind-the-scenes improvements.",
            ].join("\n"),
        );

        // Multi-device scope only targets the named devices, not Windows/iPhone.
        const multiDevice = formatBetaWhatsNew(["feat(phone, tv): faster subtitle loading"]);
        assert.ok(extractDeviceNotes(multiDevice, "Android phone and tablet")?.includes("Faster subtitle loading."));
        assert.ok(extractDeviceNotes(multiDevice, "TV")?.includes("Faster subtitle loading."));
        assert.equal(extractDeviceNotes(multiDevice, "Windows"), null);
        assert.equal(extractDeviceNotes(multiDevice, "iPhone and iPad"), null);

        // Split bold jargon never crashes strict validation.
        const splitJargon = formatBetaWhatsNew(["fix(phone): web**view** stays put", "feat: check**sum**s shown"]);
        assert.doesNotThrow(() => validateReleaseNotes(splitJargon, "beta-whats-new.md", { strict: true }));
        assert.doesNotMatch(splitJargon, /webview|checksum/i);

        // Device-specific items and Fixed items are not starved when All devices is full.
        const crowded = formatBetaWhatsNew([
            ...Array.from({ length: 10 }, (_, i) => `feat: shared feature ${i + 1}`),
            ...Array.from({ length: 5 }, (_, i) => `fix: shared fix ${i + 1}`),
            "feat(phone): phone feature survives cap",
            "fix(ios): iPhone fix survives cap",
        ], { maxPerDevice: 12 });
        assert.doesNotThrow(() => validateReleaseNotes(crowded, "beta-whats-new.md", { strict: true }));
        assert.match(crowded, /Phone feature survives cap/);
        assert.match(crowded, /iPhone fix survives cap/);
        assert.match(crowded, /#### Fixed[\s\S]*Shared fix 1/);

        // When every commit is filtered noise, never echo raw noise back to viewers.
        const noiseOnly = formatBetaWhatsNew(["release: Vera 2.38.633 (#160)", "docs: fix typo", "ci: tweak cache"]);
        assert.doesNotThrow(() => validateReleaseNotes(noiseOnly, "beta-whats-new.md", { strict: true }));
        assert.doesNotMatch(noiseOnly, /2\.38\.633|typo|cache/i);
        assert.match(noiseOnly, /\*\*Beta build:\*\*/);
    });
});

describe("Windows Updater.ts and updateModal.ts release notes", () => {
    async function loadWindowsUpdater(fetchImpl) {
        const fsMod = await import("node:fs");
        const pathMod = await import("node:path");
        const userDataDir = mkdtempSync(join(tmpdir(), "vera-win-notes-"));
        const mod = loadTs("app/src/core/Updater.ts", {
            os: { homedir: () => tmpdir() },
            electron: {
                app: { getPath: () => userDataDir },
                shell: { openPath() {}, showItemInFolder() {} },
                ipcRenderer: null,
            },
            fs: fsMod,
            path: pathMod,
            "../utils/logger": { getLogger: () => ({ info() {}, warn() {}, error() {} }) },
            "../components/update-modal/updateModal": { getUpdateModalTemplate: async () => "" },
            "../constants": {
                URLS: { RELEASES_API: "https://api.github.com/repos/Oldales/vera/releases/latest" },
                IPC_CHANNELS: {},
            },
            "../utils/Helpers": { default: { isNewerVersion: () => true, showAlert: async () => 1 } },
        }, {
            fetch: fetchImpl,
            process: { ...process, type: "browser" },
        });
        return { Updater: mod.default, cleanup: () => rmSync(userDataDir, { recursive: true, force: true }) };
    }

    function loadUpdateModal() {
        const htmlTemplate = readFileSync(join(buildRoot, "app/src/components/update-modal/update-modal.html"), "utf8");
        return loadTs("app/src/components/update-modal/updateModal.ts", {
            "../../utils/templateCache": { __esModule: true, default: { load: () => htmlTemplate } },
        });
    }

    test("extracts only All devices + Windows bullets from multi-device and 2.38.621 bodies", async () => {
        const { rel, content } = readNotesForVersion("2.38.621");
        const body238621 = renderReleaseBody(content, rel);

        const multiDevice = [
            "## What's new",
            "",
            "### All devices",
            "- Shared improvement.",
            "",
            "### Android phone and tablet",
            "- Phone-only tweak.",
            "",
            "### Windows",
            "- Faster installer launch with **bold** & <script>alert(1)</script>.",
            "",
            "### TV",
            "- TV-only tweak.",
            "",
            "## Which file do I download?",
            "- Windows: Vera-Setup-x64.exe",
        ].join("\n");

        const { Updater, cleanup } = await loadWindowsUpdater(async () => new Response(JSON.stringify({
            tag_name: "v2.38.621",
            body: body238621,
            assets: [],
        }), { status: 200 }));

        try {
            const fetched = await Updater.fetchLatestReleaseMain();
            assert.equal(fetched.notes, "- Update prompts now show only what changed for your device.");
            assert.equal(
                Updater.extractWindowsReleaseNotes(multiDevice),
                [
                    "- Shared improvement.",
                    "- Faster installer launch with **bold** & <script>alert(1)</script>.",
                ].join("\n"),
            );
            assert.equal(Updater.extractWindowsReleaseNotes(OLD_RELEASE_238618), null);
        } finally {
            cleanup();
        }
    });

    test("updateModal renders escaped Windows bullets and friendly fallback for empty/old bodies", async () => {
        const { getUpdateModalTemplate } = loadUpdateModal();
        const { Updater, cleanup } = await loadWindowsUpdater(async () => { throw new Error("no network"); });
        cleanup();
        // What the updater hands the window: the notes it pulled from the release body, or ""
        const notesOf = (body) => Updater.extractWindowsReleaseNotes(body) ?? "";

        const xssBody = [
            "## What's new",
            "",
            "### All devices",
            "- Safer <img src=x onerror=alert(1)> handling.",
            "",
            "### Android phone and tablet",
            "- Hidden on Windows.",
            "",
            "### Windows",
            "- Fixed `mpv` & **tray** <script>evil()</script>.",
            "",
            "## Which file do I download?",
            "- Windows: Vera-Setup-x64.exe",
        ].join("\n");

        const htmlFiltered = await getUpdateModalTemplate("2.38.618", "2.38.621", notesOf(xssBody));
        assert.match(htmlFiltered, /<li>Safer &lt;img src=x onerror=alert\(1\)&gt; handling\.<\/li>/);
        assert.match(htmlFiltered, /<li>Fixed <code>mpv<\/code> &amp; <strong>tray<\/strong> &lt;script&gt;evil\(\)&lt;\/script&gt;\.<\/li>/);
        assert.doesNotMatch(htmlFiltered, /Hidden on Windows|Vera-Setup-x64|<script>/i);

        const htmlEmpty = await getUpdateModalTemplate("2.38.617", "2.38.618", "");
        assert.ok(htmlEmpty.includes("<p>A new version of Vera is ready to install.</p>"));
        assert.doesNotMatch(htmlEmpty, /forked from|SHA256SUMS/i);

        const htmlOld = await getUpdateModalTemplate("2.38.617", "2.38.618", notesOf(OLD_RELEASE_238618));
        assert.ok(htmlOld.includes("<p>A new version of Vera is ready to install.</p>"));
        assert.doesNotMatch(htmlOld, /forked from|Which file do I download|SHA256SUMS/i);

        const categorizedBody = [
            "## What's new",
            "",
            "### All devices",
            "#### Fixed",
            "- **Subtitles:** Fixed drift after seeking.",
            "#### New",
            "- **Release notes:** Grouped by category.",
            "#### Unknown",
            "- Ignored line.",
            "",
            "### Windows",
            "#### Improved",
            "- **Installer:** Faster launch with **bold** & <script>x</script>.",
            "",
            "## Which file do I download?",
            "- Windows: Vera-Setup-x64.exe",
        ].join("\n");

        const extracted = Updater.extractWindowsReleaseNotes(categorizedBody);
        assert.equal(
            extracted,
            [
                "#### New",
                "- **Release notes:** Grouped by category.",
                "",
                "#### Improved",
                "- **Installer:** Faster launch with **bold** & <script>x</script>.",
                "",
                "#### Fixed",
                "- **Subtitles:** Fixed drift after seeking.",
            ].join("\n"),
        );

        const htmlGrouped = await getUpdateModalTemplate("2.38.633", "2.38.634", extracted ?? "");
        assert.match(htmlGrouped, /<h4>New<\/h4>/);
        assert.match(htmlGrouped, /<li><strong>Release notes:<\/strong> Grouped by category\.<\/li>/);
        assert.match(htmlGrouped, /<h4>Improved<\/h4>/);
        assert.match(htmlGrouped, /<li><strong>Installer:<\/strong> Faster launch with <strong>bold<\/strong> &amp; &lt;script&gt;x&lt;\/script&gt;\.<\/li>/);
        assert.match(htmlGrouped, /<h4>Fixed<\/h4>/);
        assert.doesNotMatch(htmlGrouped, /Ignored line|<script>/i);
    });
});
