// Per-device release notes generator, validator, workflow wiring, and Windows Updater/modal filtering tests.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import * as esbuild from "esbuild";
import { buildRoot, repoRoot } from "../repo.mjs";
import {
    ALLOWED_SECTIONS,
    readNotesForVersion,
    renderReleaseBody,
    validateReleaseNotes,
} from "../../release-notes.mjs";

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

    test("validates 2.38.624.md as concise, scannable, and free of internal security jargon", () => {
        for (const version of ["2.38.621", "2.38.622", "2.38.623", "2.38.624"]) {
            const { rel, content } = readNotesForVersion(version);
            const rendered = renderReleaseBody(content, rel, { version });
            assert.ok(rendered.startsWith("## What's new\n"), `${version} renders cleanly`);
        }
    });

    test("enforces scannable format, per-device limits, and plain language on 2.38.624+", () => {
        assert.throws(
            () => validateReleaseNotes("## What's new\n\n### All devices\n- Just a plain untitled sentence.\n", "vera/notes/2.38.625.md"),
            /must use "- \*\*Short title\*\* — One short plain sentence\." format/,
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
                `## What's new\n\n### All devices\n- **Long note** — ${"a".repeat(185)}.\n`,
                "vera/notes/2.38.625.md",
            ),
            /max 180/i,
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
                "## What's new\n\n### All devices\n- **Bug fix** — Fixed crash in `Updates.kt`.\n",
                "vera/notes/2.38.625.md",
            ),
            /inline code backticks/i,
        );
        const sevenForPhone = [
            "## What's new",
            "",
            "### All devices",
            "- **One** — Short note.",
            "- **Two** — Short note.",
            "- **Three** — Short note.",
            "- **Four** — Short note.",
            "",
            "### Android phone and tablet",
            "- **Five** — Short note.",
            "- **Six** — Short note.",
            "- **Seven** — Short note.",
        ].join("\n");
        assert.throws(
            () => validateReleaseNotes(sevenForPhone, "vera/notes/2.38.625.md"),
            /Android phone and tablet gets 7 bullets.*max of 6/i,
        );
        const tooManyChars = [
            "## What's new",
            "",
            "### All devices",
            ...Array.from({ length: 5 }, (_, i) => `- **Item ${i + 1}** — ${"word ".repeat(30).trim()}.`),
        ].join("\n");
        assert.throws(
            () => validateReleaseNotes(tooManyChars, "vera/notes/2.38.625.md"),
            /max 700/i,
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
    });
});
