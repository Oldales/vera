import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, timingSafeEqual } from "node:crypto";
import * as fsMod from "node:fs";
import * as pathMod from "node:path";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import vm from "node:vm";
import * as esbuild from "esbuild";

const appRoot = resolve(import.meta.dirname, "..");

function loadAllComponentTemplates() {
    const out = {};
    const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.isFile() && entry.name.endsWith(".html")) {
                out[entry.name.slice(0, -".html".length)] = readFileSync(full, "utf8");
            }
        }
    };
    walk(join(appRoot, "src/components"));
    return out;
}
const COMPONENT_TEMPLATES = loadAllComponentTemplates();

function compileTs(relPath) {
    const absPath = join(appRoot, relPath);
    const src = readFileSync(absPath, "utf8");
    const { code } = esbuild.transformSync(src, {
        loader: "ts",
        format: "cjs",
        target: "node20",
        sourcefile: absPath,
    });
    return { code, absPath };
}

function loadTsModule(relPath, mocks = {}, globals = {}) {
    const { code, absPath } = compileTs(relPath);
    const mod = { exports: {} };
    const req = (spec) => {
        if (Object.prototype.hasOwnProperty.call(mocks, spec)) {
            const m = mocks[spec];
            if (m && typeof m === "object" && Object.prototype.hasOwnProperty.call(m, "default") && !("__esModule" in m)) {
                return { __esModule: true, ...m };
            }
            return m;
        }
        if (spec === "path" || spec === "node:path") return pathMod;
        if (spec === "fs" || spec === "node:fs") return fsMod;
        if (spec === "os" || spec === "node:os") return { homedir: () => tmpdir(), tmpdir: () => tmpdir() };
        if (spec === "crypto" || spec === "node:crypto") return { createHash, timingSafeEqual, randomBytes: (n) => Buffer.alloc(n, 1) };
        if (spec.startsWith(".")) {
            const baseDir = pathMod.dirname(absPath);
            const candidate = resolve(baseDir, spec + ".ts");
            if (existsSync(candidate)) {
                const rel = pathMod.relative(appRoot, candidate);
                return loadTsModule(rel, mocks, globals);
            }
            const indexCandidate = resolve(baseDir, spec, "index.ts");
            if (existsSync(indexCandidate)) {
                const rel = pathMod.relative(appRoot, indexCandidate);
                return loadTsModule(rel, mocks, globals);
            }
        }
        throw new Error(`Unexpected require(${spec}) from ${relPath}`);
    };
    const sandbox = {
        module: mod,
        exports: mod.exports,
        require: req,
        __filename: absPath,
        __dirname: pathMod.dirname(absPath),
        __VERA_TEMPLATES__: COMPONENT_TEMPLATES,
        console,
        Buffer,
        URL,
        Set,
        Map,
        WeakSet,
        Date,
        Promise,
        Error,
        Array,
        Object,
        String,
        Number,
        Boolean,
        RegExp,
        Math,
        JSON,
        queueMicrotask,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        AbortController,
        AbortSignal,
        Response,
        process,
        ...globals,
    };
    vm.runInNewContext(code, sandbox, { filename: absPath });
    return mod.exports;
}

const silentLogger = { info() {}, warn() {}, error() {} };

describe("C-1: External player command execution hardening", () => {
    test("ignores renderer-supplied paths, enforces http(s) URLs, passes --, and only launches dialog-verified paths", async () => {
        const userData = mkdtempSync(join(tmpdir(), "vera-ext-player-"));
        const fakePlayer = join(userData, "mpv");
        writeFileSync(fakePlayer, "#!/bin/sh\n", "utf8");

        const ipcHandlers = new Map();
        const spawned = [];
        let dialogPick = fakePlayer;

        const mod = loadTsModule("src/controllers/externalPlayerController.ts", {
            net: { createServer: () => ({ once() {}, listen(_p, _h, cb) { cb(); }, address: () => ({ port: 9123 }), close(cb) { cb(); } }), createConnection: () => ({ on() {}, destroy() {} }) },
            child_process: {
                spawn(file, args) {
                    spawned.push({ file, args });
                    return { on() {}, kill() {} };
                },
            },
            electron: {
                app: { getPath: () => userData },
                BrowserWindow: { fromWebContents: () => null, getAllWindows: () => [] },
                dialog: { async showOpenDialog() { return dialogPick ? { canceled: false, filePaths: [dialogPick] } : { canceled: true, filePaths: [] }; } },
                ipcMain: { handle(ch, fn) { ipcHandlers.set(ch, fn); } },
                shell: { async openExternal() {} },
            },
            "../utils/logger": { getLogger: () => silentLogger },
        });

        try {
            mod.externalPlayerController.initIPC();
            const launch = ipcHandlers.get("launch-external-player");
            const pick = ipcHandlers.get("pick-external-player-path");

            // Rejects file: and flag-injection URLs
            const fileRes = await launch({ sender: null }, "mpv", "file:///etc/passwd");
            assert.equal(fileRes.success, false);
            const flagRes = await launch({ sender: null }, "mpv", "--script=/tmp/evil.lua");
            assert.equal(flagRes.success, false);
            assert.equal(spawned.length, 0);

            // Rejects UNC path via picker
            dialogPick = "\\\\evil-server\\share\\mpv.exe";
            const uncRes = await pick({ sender: null }, "mpv");
            assert.equal(uncRes.ok, false);

            // Accepts valid local executable chosen via native file dialog
            dialogPick = fakePlayer;
            const pickRes = await pick({ sender: null }, "mpv");
            assert.equal(pickRes.ok, true);
            assert.equal(pickRes.path, fakePlayer);

            // Even if renderer passes an arbitrary binary as 3rd argument, controller executes only the verified path and puts -- before URL
            const okRes = await launch({ sender: null }, "mpv", "https://stream.example/video.mkv", "/bin/sh");
            assert.equal(okRes.success, true);
            assert.equal(spawned.length, 1);
            assert.equal(spawned[0].file, fakePlayer);
            const urlIdx = spawned[0].args.indexOf("https://stream.example/video.mkv");
            assert.ok(urlIdx > 0);
            assert.equal(spawned[0].args[urlIdx - 1], "--");
        } finally {
            rmSync(userData, { recursive: true, force: true });
        }
    });
});

describe("C-2: MpvShell strict command & property allowlists", () => {
    const policy = loadTsModule("src/utils/MpvPolicy.ts");

    test("blocks dangerous mpv commands and allows legitimate playback commands", () => {
        for (const bad of [
            ["run", "/bin/sh", "-c", "id"],
            ["subprocess", "calc.exe"],
            ["load-script", "/tmp/evil.lua"],
            ["load-config-file", "/tmp/evil.conf"],
            ["screenshot-to-file", "/tmp/pwn.png"],
            ["screenshot"],
            ["dump-cache", "0", "10", "/tmp/out"],
            ["write-watch-later-config"],
            ["quit-watch-later"],
            ["apply-profile", "evil"],
            ["enable-section", "evil"],
            ["set", "script", "/tmp/evil.lua"],
            ["change-list", "scripts", "append", "/tmp/evil.lua"],
            ["cycle", "save-position-on-quit"],
            ["loadfile", "javascript:alert(1)"],
            ["loadfile", "https://example.com/a.mkv\0evil"],
            ["loadfile", "https://example.com/a.mkv", "replace", "script=/tmp/evil.lua"],
            ["loadfile", "https://example.com/a.mkv", "replace", -1, { "log-file": "/tmp/x" }],
            ["sub-add", "smb://evil/sub.srt"],
            ["audio-add", "--flag"],
            ["af", "lavfi=[amovie=/etc/passwd]"],
        ]) {
            assert.equal(policy.validateMpvCommand(bad), null, `Expected command to be blocked: ${JSON.stringify(bad)}`);
        }

        for (const good of [
            ["loadfile", "https://stream.example/movie.mkv", "replace"],
            ["loadfile", "http://127.0.0.1:11470/hash/0", "replace", -1, { start: 30 }],
            ["loadfile", "file:///tmp/video.mkv", "replace", "start=10"],
            ["stop"],
            ["seek", 10, "relative"],
            ["sub-add", "https://subs.example/en.srt", "select"],
            ["sub-remove"],
            ["audio-add", "https://audio.example/en.mka"],
            ["cycle", "pause"],
            ["playlist-clear"],
            ["playlist-next"],
            ["show-text", "Paused"],
            ["af", "lavfi=[lowshelf=f=200:g=-3,acompressor=threshold=-26dB:ratio=3:makeup=1.4]"],
            ["keypress", "SPACE"],
        ]) {
            assert.ok(policy.validateMpvCommand(good), `Expected command to be allowed: ${JSON.stringify(good)}`);
        }
    });

    test("blocks dangerous mpv properties and allows legitimate playback properties", () => {
        for (const badProp of [
            "script", "scripts", "script-opts", "screenshot-directory",
            "watch-later-directory", "log-file", "dump-stats", "input-ipc-server",
            "ytdl-raw-options", "config-dir", "vo", "osc", "glsl-shaders", "o",
        ]) {
            assert.equal(policy.validateMpvSetProp(badProp, "x"), null, `Expected property to be blocked: ${badProp}`);
        }
        assert.equal(policy.validateMpvSetProp("af", "lavfi=[amovie=/etc/passwd]"), null);
        assert.equal(policy.validateMpvSetProp("sub-font", "Arial\0evil"), null);

        for (const [prop, val] of [
            ["pause", false],
            ["time-pos", 123.4],
            ["volume", 150],
            ["mute", "no"],
            ["speed", 1.25],
            ["sub-font", "sans-serif"],
            ["sub-color", "#FFFFFFFF"],
            ["video-zoom", 0.5],
            ["video-crop", "1920x800+0+140"],
            ["af", "lavfi=[lowshelf=f=200:g=-6,equalizer=f=2500:t=q:w=1:g=4]"],
            ["af", ""],
        ]) {
            assert.ok(policy.validateMpvSetProp(prop, val), `Expected property to be allowed: ${prop}`);
        }
    });
});

describe("H-1 & H-2: XSS escaping and HTTPS URL enforcement in UI templates", () => {
    test("AudioTracks uses safe DOM APIs instead of innerHTML interpolation", () => {
        const src = readFileSync(join(appRoot, "src/utils/AudioTracks.ts"), "utf8");
        assert.equal(src.includes("menu.innerHTML"), false);
        assert.match(src, /langEl\.textContent\s*=/);
        assert.match(src, /labelEl\.textContent\s*=/);
    });

    test("marketplaceItem, pluginItem, themeItem, and promptModal escape HTML and enforce https URLs", async () => {
        const marketplaceMod = loadTsModule("src/components/marketplace-item/marketplaceItem.ts", {
            "../../utils/ExtractMetaData": { default: { extractMetadataFromText: () => null } },
        });
        const pluginMod = loadTsModule("src/components/plugin-item/pluginItem.ts");
        const themeMod = loadTsModule("src/components/theme-item/themeItem.ts");
        const promptMod = loadTsModule("src/components/prompt-modal/promptModal.ts");

        const payload = `"><img src=x onerror=alert(1)>`;
        const modHtml = await marketplaceMod.getModItemTemplate({
            name: payload,
            description: `<script>alert(1)</script>`,
            author: `A&B's "mod"`,
            version: `1.0<svg>`,
            preview: `javascript:alert(1)`,
            download: `file:///etc/passwd`,
            repo: `javascript:evil()`,
        }, "Plugin", false);

        assert.equal(modHtml.includes("<script>"), false);
        assert.equal(modHtml.includes("onerror=alert(1)>"), false);
        assert.equal(modHtml.includes("javascript:"), false);
        assert.equal(modHtml.includes("file:///etc/passwd"), false);
        assert.match(modHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);

        const pluginHtml = pluginMod.getPluginItemTemplate(`evil"><script>.plugin.js`, {
            name: payload, description: payload, author: payload, version: payload,
        }, true);
        assert.equal(pluginHtml.includes("<script>"), false);
        assert.equal(pluginHtml.includes("<img src=x"), false);

        const themeHtml = themeMod.getThemeItemTemplate(`evil"><script>.theme.css`, {
            name: payload, description: payload, author: payload, version: payload,
        }, false);
        assert.equal(themeHtml.includes("<script>"), false);

        const promptHtml = promptMod.getPromptModalTemplate(`id"><script>`, `<b>Title</b>`, `<img src=x onerror=1>`, `" value="x`);
        assert.equal(promptHtml.includes("<script>"), false);
        assert.equal(promptHtml.includes("<b>Title</b>"), false);
        assert.equal(promptHtml.includes("<img src=x"), false);
    });
});

describe("H-3 & H-4: Path traversal containment and HTTPS-only mod updateUrl", () => {
    const sec = loadTsModule("src/utils/Security.ts");

    test("resolveContainedPath rejects traversal, slashes, NUL, drive letters, and escaping/dangling symlinks", () => {
        const root = mkdtempSync(join(tmpdir(), "vera-contain-root-"));
        const base = join(root, "mods");
        mkdirSync(base, { recursive: true });
        const outside = join(root, "secret.txt");
        writeFileSync(outside, "top-secret", "utf8");
        writeFileSync(join(base, "inside.plugin.js"), "ok", "utf8");
        try {
            assert.equal(sec.resolveContainedPath(base, "../escape.json"), null);
            assert.equal(sec.resolveContainedPath(base, "..\\escape.json"), null);
            assert.equal(sec.resolveContainedPath(base, "sub/file.json"), null);
            assert.equal(sec.resolveContainedPath(base, "/etc/passwd"), null);
            assert.equal(sec.resolveContainedPath(base, "bad\0name.json"), null);
            assert.equal(sec.resolveContainedPath(base, "C:evil.json"), null);
            assert.equal(sec.resolveContainedPath(base, ".."), null);
            assert.equal(sec.resolveContainedPath(base, "dxbi.plugin.json"), join(base, "dxbi.plugin.json"));

            // Symlink pointing outside baseDir must be rejected
            symlinkSync(outside, join(base, "escape.plugin.js"));
            assert.equal(sec.resolveContainedPath(base, "escape.plugin.js"), null);

            // Dangling symlink pointing outside baseDir must also be rejected
            symlinkSync(join(root, "future-outside.txt"), join(base, "dangling.plugin.js"));
            assert.equal(sec.resolveContainedPath(base, "dangling.plugin.js"), null);

            // Symlink pointing to a file strictly inside baseDir stays contained
            symlinkSync(join(base, "inside.plugin.js"), join(base, "alias.plugin.js"));
            assert.equal(sec.resolveContainedPath(base, "alias.plugin.js"), join(base, "alias.plugin.js"));
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    test("SettingsApiController rejects path traversal in pluginFileName", async () => {
        const root = mkdtempSync(join(tmpdir(), "vera-settings-api-"));
        const pluginsDir = join(root, "plugins");
        mkdirSync(pluginsDir, { recursive: true });
        const ipcHandlers = new Map();

        const mod = loadTsModule("src/controllers/api/SettingsApiController.ts", {
            electron: { ipcMain: { handle(ch, fn) { ipcHandlers.set(ch, fn); } } },
            "../../core/Properties": { default: { pluginsPath: pluginsDir, themesPath: join(root, "themes") } },
            "../../utils/logger": { default: silentLogger },
        });

        try {
            mod.setupPluginSettingsAPI();
            const save = ipcHandlers.get("save-plugin-setting");
            const get = ipcHandlers.get("get-plugin-setting");

            assert.equal(await save({ sender: { send() {} } }, "../escaped", "k", "v"), false);
            assert.equal(existsSync(join(root, "escaped.plugin.json")), false);
            await assert.rejects(() => get(null, "../../etc/passwd", "k"), /Invalid plugin file name/);
            assert.equal(await save({ sender: { send() {} } }, "dxbi", "__proto__", "polluted"), false);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    test("ModManager rejects traversal paths, invalid extensions, symlink escapes, and non-HTTPS updateUrl before fetch", async () => {
        const root = mkdtempSync(join(tmpdir(), "vera-modmgr-"));
        const pluginsDir = join(root, "plugins");
        const themesDir = join(root, "themes");
        mkdirSync(pluginsDir, { recursive: true });
        mkdirSync(themesDir, { recursive: true });
        writeFileSync(join(root, "outside.txt"), "secret", "utf8");
        writeFileSync(join(pluginsDir, "bad.plugin.js"), "/**\n * @name Bad\n * @version 1.0.0\n * @updateUrl file:///etc/passwd\n */\n", "utf8");
        writeFileSync(join(themesDir, "dark.theme.css"), "/**\n * @name Dark\n * @version 1.0.0\n */\n", "utf8");
        symlinkSync(join(root, "outside.txt"), join(pluginsDir, "escape.plugin.js"));

        let fetchCalled = 0;
        const mod = loadTsModule("src/core/ModManager.ts", {
            electron: { shell: { openPath: async () => "" } },
            "./Properties": { default: { pluginsPath: pluginsDir, themesPath: themesDir } },
            "../utils/logger": { getLogger: () => silentLogger },
            "../utils/Helpers": { default: { isNewerVersion: () => true } },
            "../utils/ExtractMetaData": {
                default: {
                    extractMetadataFromText: () => null,
                },
            },
            "../utils/ExtractMetaDataFile": {
                extractMetadataFromFile: () => ({ name: "Bad", version: "1.0.0", updateUrl: "http://insecure.example/bad.plugin.js" }),
            },
        }, {
            fetch: async () => { fetchCalled++; return new Response("/* ok */"); },
        });

        try {
            const ModManager = mod.default;
            assert.equal(ModManager.getPluginContent("../outside.txt"), null);
            assert.equal(ModManager.getPluginContent("escape.plugin.js"), null);
            ModManager.deleteModFile("../outside.txt", "plugin");
            assert.equal(existsSync(join(root, "outside.txt")), true);
            assert.throws(() => ModManager.saveModFile("../evil.js", "plugin", "x"), /unsafe filename/);
            assert.throws(() => ModManager.saveModFile("evil.exe", "plugin", "x"), /invalid extension/);
            assert.throws(() => ModManager.saveModFile("evil.js", "theme", "x"), /invalid extension/);
            assert.throws(() => ModManager.saveModFile(".plugin.js", "plugin", "x"), /invalid extension/);
            assert.doesNotThrow(() => ModManager.saveModFile("good.plugin.js", "plugin", "// ok"));
            assert.doesNotThrow(() => ModManager.saveModFile("good.theme.css", "theme", "/* ok */"));

            await assert.rejects(() => ModManager.downloadMod("http://insecure.example/a.plugin.js", "plugin"), /non-HTTPS/);
            await assert.rejects(() => ModManager.downloadMod("https://mods.example/evil.exe", "plugin"), /invalid extension/);
            await assert.rejects(() => ModManager.downloadMod("https://mods.example/evil.plugin.js", "theme"), /invalid extension/);
            assert.equal(fetchCalled, 0, "fetch must not be called for invalid extension or non-HTTPS URL");

            // Unified listInstalledModsWithMeta skips escaping symlinks
            const plugins = ModManager.listInstalledModsWithMeta("plugin");
            assert.equal(plugins.some((p) => p.fileName === "escape.plugin.js"), false);
            assert.equal(plugins.some((p) => p.fileName === "bad.plugin.js"), true);
            const themes = ModManager.listInstalledModsWithMeta("theme");
            assert.equal(themes.some((t) => t.fileName === "dark.theme.css"), true);

            const res = await ModManager.checkUpdateData("bad.plugin.js");
            assert.equal(res, null);
            assert.equal(fetchCalled, 0, "fetch must not be called for non-HTTPS updateUrl");
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});

describe("H-5: Shell injection removal, tar-slip validation, and version regex", () => {
    const sec = loadTsModule("src/utils/Security.ts");

    test("validateArchiveEntries blocks tar-slip / zip-slip paths", () => {
        assert.throws(() => sec.validateArchiveEntries(["ffmpeg-7.0/ffmpeg", "../evil"]), /path traversal/);
        assert.throws(() => sec.validateArchiveEntries(["a/../../evil"]), /path traversal/);
        assert.throws(() => sec.validateArchiveEntries(["/etc/passwd"]), /absolute path/);
        assert.throws(() => sec.validateArchiveEntries(["C:\\Windows\\system.ini"]), /absolute path/);
        assert.throws(() => sec.validateArchiveEntries(["good\0bad"]), /control character/);
        assert.doesNotThrow(() => sec.validateArchiveEntries(["ffmpeg-7.0-amd64-static/", "ffmpeg-7.0-amd64-static/ffmpeg", "ffmpeg-7.0-amd64-static/ffprobe"]));
    });

    test("StreamingServer uses no execSync and validates Cargo.toml server version", () => {
        const src = readFileSync(join(appRoot, "src/utils/StreamingServer.ts"), "utf8");
        assert.equal(/\bexecSync\s*\(/.test(src), false, "StreamingServer.ts must not call execSync");
        assert.match(src, /SERVER_VERSION_RE\s*=\s*\/\^v\?\\d\+\\\.\\d\+\\\.\\d\+\(\?:-\[0-9A-Za-z\.-\]\+\)\?\$\//);
    });
});

describe("H-6: Updater SHA-256 verification before launch", () => {
    function loadUpdater(fetchImpl, openPathImpl, isNewerImpl = () => true) {
        const userDataDir = mkdtempSync(join(tmpdir(), "vera-upd-sec-"));
        const mod = loadTsModule("src/core/Updater.ts", {
            electron: {
                app: { getPath: () => userDataDir },
                shell: { openPath: openPathImpl, showItemInFolder() {} },
                ipcRenderer: null,
            },
            "../utils/logger": { getLogger: () => silentLogger },
            "../components/update-modal/updateModal": { getUpdateModalTemplate: async () => "" },
            "../constants": {
                URLS: { RELEASES_API: "https://api.github.com/repos/Oldales/vera/releases/latest" },
                IPC_CHANNELS: {},
            },
            "../utils/Helpers": { default: { isNewerVersion: isNewerImpl, showAlert: async () => 0 } },
        }, {
            fetch: fetchImpl,
            process: { ...process, type: "browser", platform: "win32" },
        });
        return { Updater: mod.default, userDataDir, cleanup: () => rmSync(userDataDir, { recursive: true, force: true }) };
    }

    test("resolves latest release in main, verifies SHA-256 in app-private temp folder, blocks downgrades, and surfaces openPath errors", async () => {
        const payload = Buffer.from("authentic-installer-binary");
        const goodHash = createHash("sha256").update(payload).digest("hex");
        const badHash = "0".repeat(64);
        const openCalls = [];
        let openPathReturn = "";
        let releaseTag = "v9.9.9";
        let assetUrl = "https://api.github.com/repos/Oldales/vera/releases/assets/101";
        let sumsBody = `${goodHash}  Vera-Setup-x64.exe\n`;
        let includeSums = true;
        let isNewer = true;

        const { Updater, userDataDir, cleanup } = loadUpdater(
            async (url) => {
                const u = String(url);
                if (u.endsWith("/releases/latest")) {
                    const assets = [
                        { name: "Vera-Setup-x64.exe", url: assetUrl, browser_download_url: "https://github.com/x" },
                    ];
                    if (includeSums) {
                        assets.push({ name: "SHA256SUMS.txt", url: "https://api.github.com/repos/Oldales/vera/releases/assets/102", browser_download_url: "https://github.com/s" });
                    }
                    return new Response(JSON.stringify({ tag_name: releaseTag, body: "notes", assets }), { status: 200 });
                }
                if (u.endsWith("/assets/102")) return new Response(sumsBody, { status: 200 });
                if (u.endsWith("/assets/101")) return new Response(payload, { status: 200 });
                return new Response("not found", { status: 404 });
            },
            async (p) => { openCalls.push(p); return openPathReturn; },
            () => isNewer,
        );

        try {
            // 1. Valid latest release downloads to app-private userData/updates, verifies SHA-256, and opens
            const verifiedPath = await Updater.downloadAndOpenLatestUpdateMain();
            assert.equal(existsSync(verifiedPath), true);
            assert.equal(verifiedPath.startsWith(join(userDataDir, "updates")), true, "must verify inside app-private updates dir");
            assert.deepEqual(openCalls, [verifiedPath]);

            // 2. Downgrade / older version is refused before download or open
            isNewer = false;
            releaseTag = "v1.0.0";
            await assert.rejects(() => Updater.downloadAndOpenLatestUpdateMain(), /not newer/);
            assert.equal(openCalls.length, 1);
            isNewer = true;
            releaseTag = "v9.9.9";

            // 3. Non-repo release asset URL is refused
            assetUrl = "https://api.github.com/repos/attacker/evil/releases/assets/101";
            await assert.rejects(() => Updater.downloadAndOpenLatestUpdateMain(), /unexpected update asset URL/);
            assetUrl = "https://api.github.com/repos/Oldales/vera/releases/assets/101";

            // 4. Mismatched SHA-256 throws, cleans up staging dir, and never opens
            sumsBody = `${badHash}  Vera-Setup-x64.exe\n`;
            await assert.rejects(() => Updater.downloadAndOpenLatestUpdateMain(), /SHA-256 mismatch/);
            assert.equal(openCalls.length, 1);
            sumsBody = `${goodHash}  Vera-Setup-x64.exe\n`;

            // 5. shell.openPath error string is surfaced instead of ignored
            openPathReturn = "Permission denied";
            await assert.rejects(() => Updater.downloadAndOpenLatestUpdateMain(), /Failed to open update installer: Permission denied/);
            openPathReturn = "";

            // 6. Missing SHA256SUMS.txt refuses and checkForUpdates never launches shell.openPath
            const callsBeforeMissing = openCalls.length;
            includeSums = false;
            await assert.rejects(() => Updater.downloadAndOpenLatestUpdateMain(), /SHA256SUMS\.txt is missing/);
            await Updater.checkForUpdates(false);
            assert.equal(openCalls.length, callsBeforeMissing, "shell.openPath must never run when SHA256SUMS.txt is missing");
        } finally {
            cleanup();
        }
    });
});

describe("H-8: Downloads SSRF, arbitrary folder IPC, and redirect header stripping", () => {
    test("restricts torrent.server to loopback, blocks DL_SETTINGS folder override & UNC, and strips sensitive headers cross-origin", async () => {
        const userData = mkdtempSync(join(tmpdir(), "vera-dl-sec-"));
        const ipcHandlers = new Map();
        const fetchCalls = [];
        let pickedFolder = "\\\\evil\\share";

        const mod = loadTsModule("src/core/Downloads.ts", {
            electron: {
                app: { getPath: () => userData },
                BrowserWindow: { fromWebContents: () => null, getAllWindows: () => [] },
                dialog: { async showOpenDialog() { return { canceled: false, filePaths: [pickedFolder] }; } },
                ipcMain: { handle(ch, fn) { ipcHandlers.set(ch, fn); } },
                net: {
                    async fetch(url, init) {
                        fetchCalls.push({ url: String(url), headers: { ...(init?.headers || {}) } });
                        if (String(url) === "https://origin-a.example/start") {
                            return new Response(null, { status: 302, headers: { location: "https://origin-b.example/final" } });
                        }
                        if (String(url) === "https://origin-a.example/to-file") {
                            return new Response(null, { status: 302, headers: { location: "file:///etc/passwd" } });
                        }
                        return new Response("x".repeat(32), { status: 200, headers: { "content-type": "video/mp4" } });
                    },
                },
                powerSaveBlocker: { start: () => 1, stop() {} },
                shell: { showItemInFolder() {}, openPath() {} },
            },
            http: {
                createServer: () => ({
                    listen(_p, _h, cb) { cb(); },
                    address: () => ({ port: 19999 }),
                }),
            },
            child_process: { execFile() {} },
            util: { promisify: (fn) => fn },
            "../utils/StreamingServer": { default: { getFFprobePath: () => "", getFFmpegPath: () => "" } },
            "../utils/logger": { getLogger: () => silentLogger },
        }, {
            setInterval: () => 0,
            setTimeout: () => 0,
        });

        try {
            const { normalizeTorrentServer } = mod;
            assert.equal(normalizeTorrentServer("http://127.0.0.1:11470"), "http://127.0.0.1:11470");
            assert.equal(normalizeTorrentServer("http://localhost:11470/"), "http://localhost:11470");
            assert.equal(normalizeTorrentServer("http://[::1]:11470"), "http://[::1]:11470");
            assert.equal(normalizeTorrentServer("http://169.254.169.254/latest/meta-data"), null);
            assert.equal(normalizeTorrentServer("http://evil.example:11470"), null);
            assert.equal(normalizeTorrentServer("file:///etc/passwd"), null);

            const Downloads = mod.default;
            Downloads.setup();

            const dlAdd = ipcHandlers.get("dxbi-dl-add");
            const dlSettings = ipcHandlers.get("dxbi-dl-settings");
            const dlPickFolder = ipcHandlers.get("dxbi-dl-pick-folder");

            // SSRF torrent.server rejected
            const badTorrent = dlAdd(null, {
                metaId: "tt1234567",
                torrent: { infoHash: "a".repeat(40), server: "http://169.254.169.254:80" },
            });
            assert.equal(badTorrent.ok, false);

            // DL_SETTINGS ignores arbitrary folder change
            const before = await dlSettings(null, {});
            const after = await dlSettings(null, { folder: "/tmp/attacker-dir", parallel: 3 });
            assert.equal(after.folder, before.folder);
            assert.equal(after.parallel, 3);

            // DL_PICK_FOLDER rejects UNC path
            pickedFolder = "\\\\attacker\\share";
            const afterUnc = await dlPickFolder({ sender: null });
            assert.equal(afterUnc.folder, before.folder);

            // DL_PICK_FOLDER accepts valid local directory
            const goodDir = join(userData, "custom-dl");
            mkdirSync(goodDir, { recursive: true });
            pickedFolder = goodDir;
            const afterGood = await dlPickFolder({ sender: null });
            assert.equal(afterGood.folder, goodDir);

            // Cross-origin redirect strips Authorization & Cookie headers
            const entry = {
                id: "t1", url: "https://origin-a.example/start",
                headers: { Authorization: "Bearer secret", Cookie: "sid=123", "X-Keep": "ok" },
                torrent: null, file: "", size: 0, received: 0, name: "Film", episode: "",
                season: null, number: null, year: "2025", filename: "film.mp4",
            };
            await Downloads.fetchOnce(entry, new AbortController());
            assert.equal(fetchCalls.length, 2);
            assert.equal(fetchCalls[0].headers.Authorization, "Bearer secret");
            assert.equal(fetchCalls[1].url, "https://origin-b.example/final");
            assert.equal("Authorization" in fetchCalls[1].headers, false);
            assert.equal("Cookie" in fetchCalls[1].headers, false);
            assert.equal(fetchCalls[1].headers["X-Keep"], "ok");

            // Redirect to file:// is blocked
            const fileRedirectEntry = { ...entry, id: "t2", url: "https://origin-a.example/to-file", headers: {} };
            await assert.rejects(() => Downloads.fetchOnce(fileRedirectEntry, new AbortController()), /non-HTTP\(S\)/);
        } finally {
            rmSync(userData, { recursive: true, force: true });
        }
    });
});

describe("Item 4: Electron renderer sandbox, webSecurity, CSP, targeted CORS, and SLSA provenance", () => {
    test("mainWindow and MiniPlayer both enable sandbox: true, nodeIntegration: false, webSecurity: true, contextIsolation: true, and main.ts keeps PNA enabled", () => {
        for (const rel of ["src/main.ts", "src/core/MiniPlayer.ts"]) {
            const src = readFileSync(join(appRoot, rel), "utf8");
            assert.match(src, /webSecurity:\s*true\b/, `${rel} must enable webSecurity: true`);
            assert.match(src, /nodeIntegration:\s*false\b/, `${rel} must set nodeIntegration: false`);
            assert.match(src, /sandbox:\s*true\b/, `${rel} must enable sandbox: true`);
            assert.match(src, /contextIsolation:\s*true\b/, `${rel} must enable contextIsolation: true`);
            assert.doesNotMatch(src, /webSecurity:\s*false\b/, `${rel} must never set webSecurity: false`);
            assert.doesNotMatch(src, /nodeIntegration:\s*true\b/, `${rel} must never set nodeIntegration: true`);
        }
        const mainSrc = readFileSync(join(appRoot, "src/main.ts"), "utf8");
        assert.doesNotMatch(mainSrc, /BlockInsecurePrivateNetworkRequests/, "main.ts must not globally disable PNA");
        assert.doesNotMatch(mainSrc, /PrivateNetworkAccessSendPreflights/, "main.ts must not globally disable PNA preflights");
    });

    test("WebSecurityPolicy enforces CSP and narrows CORS to loopback:11470 + HTTPS Stremio addons from main app top frame only", () => {
        const policy = loadTsModule("src/core/WebSecurityPolicy.ts", {
            "../constants": { URLS: { STREMIO_WEB: "https://vera-web-cxg.pages.dev/" } },
        });
        const appOrigin = "https://vera-web-cxg.pages.dev";
        const policyOpts = { appOrigin, isAllowedWebContents: (id) => id === 10 };
        const mainFrameMeta = {
            webContentsId: 10,
            isTopFrame: true,
            frameUrl: `${appOrigin}/#/`,
            initiatorOrigin: appOrigin,
        };

        // 1. Main frame document on Vera's origin gets strict CSP with loopback + :11470 LAN streaming server coverage
        const docRes = policy.applyResponseSecurityHeaders({
            url: `${appOrigin}/`,
            method: "GET",
            resourceType: "mainFrame",
            statusCode: 200,
            responseHeaders: { "content-type": ["text/html"] },
        }, policyOpts);
        assert.ok(docRes, "Expected CSP header injection on mainFrame");
        const csp = docRes.responseHeaders["Content-Security-Policy"]?.[0] || "";
        assert.match(csp, /object-src 'none'/);
        assert.match(csp, /base-uri 'self'/);
        assert.match(csp, /frame-ancestors 'none'/);
        assert.match(csp, /script-src[^;]*https:\/\/vera-web-cxg\.pages\.dev/);
        assert.match(csp, /connect-src[^;]*http:\/\/\*:11470/);
        assert.match(csp, /media-src[^;]*http:\/\/\*:11470/);
        assert.doesNotMatch(csp, /http:\/\/\[::1\]:\*/, "Must not emit invalid Chromium CSP IPv6 literal source");

        // 2. Loopback streaming server on port 11470 (127.0.0.1, localhost, [::1]) gets ACAO + Allow-Credentials + PNA
        for (const host of ["127.0.0.1", "localhost", "[::1]"]) {
            const localRes = policy.applyResponseSecurityHeaders({
                ...mainFrameMeta,
                url: `http://${host}:11470/settings`,
                method: "GET",
                resourceType: "xhr",
                statusCode: 200,
                responseHeaders: { "content-type": ["application/json"] },
            }, policyOpts);
            assert.equal(localRes?.responseHeaders["Access-Control-Allow-Origin"]?.[0], appOrigin);
            assert.equal(localRes?.responseHeaders["Access-Control-Allow-Credentials"]?.[0], "true");
            assert.equal(localRes?.responseHeaders["Access-Control-Allow-Private-Network"]?.[0], "true");
        }

        // 3. Non-11470 loopback port MUST NOT get CORS bypass
        const wrongPort = policy.applyResponseSecurityHeaders({
            ...mainFrameMeta,
            url: "http://127.0.0.1:8080/internal-admin",
            method: "GET",
            resourceType: "xhr",
            statusCode: 200,
            responseHeaders: {},
        }, policyOpts);
        assert.equal(wrongPort, null, "Non-11470 loopback ports must not get CORS bypass");

        // 4. HTTPS Stremio addon lacking ACAO gets ACAO WITHOUT Allow-Credentials
        const addonRes = policy.applyResponseSecurityHeaders({
            ...mainFrameMeta,
            url: "https://addon.example/cfg/stream/movie/tt1234567.json",
            method: "GET",
            resourceType: "xhr",
            statusCode: 200,
            responseHeaders: { "content-type": ["application/json"] },
        }, policyOpts);
        assert.equal(addonRes?.responseHeaders["Access-Control-Allow-Origin"]?.[0], appOrigin);
        assert.equal(addonRes?.responseHeaders["Access-Control-Allow-Credentials"], undefined, "Never set Allow-Credentials on non-loopback addons");

        // 5. Non-addon HTTPS origin MUST NOT get CORS bypass even from main app frame
        const nonAddon = policy.applyResponseSecurityHeaders({
            ...mainFrameMeta,
            url: "https://bank.example/api/account",
            method: "GET",
            resourceType: "xhr",
            statusCode: 200,
            responseHeaders: {},
        }, policyOpts);
        assert.equal(nonAddon, null, "Arbitrary HTTPS targets must not get CORS bypass");

        // 6. Failed OPTIONS preflight on allowed target is repaired with 204 statusLine and filtered request headers
        const failedPreflight = policy.applyResponseSecurityHeaders({
            ...mainFrameMeta,
            url: "https://addon.example/manifest.json",
            method: "OPTIONS",
            resourceType: "xhr",
            statusCode: 405,
            requestedHeaders: "Content-Type, X-Arbitrary-Evil, Authorization, Range",
            responseHeaders: {},
        }, policyOpts);
        assert.equal(failedPreflight?.statusLine, "HTTP/1.1 204 No Content");
        assert.equal(failedPreflight?.responseHeaders["Access-Control-Allow-Origin"]?.[0], appOrigin);
        assert.equal(failedPreflight?.responseHeaders["Access-Control-Allow-Credentials"], undefined);
        assert.equal(failedPreflight?.responseHeaders["Access-Control-Allow-Headers"]?.[0], "content-type, range");

        // 7. Failed OPTIONS preflight on disallowed target is NOT repaired
        const disallowedPreflight = policy.applyResponseSecurityHeaders({
            ...mainFrameMeta,
            url: "https://bank.example/api/transfer",
            method: "OPTIONS",
            resourceType: "xhr",
            statusCode: 405,
            requestedHeaders: "Content-Type",
            responseHeaders: {},
        }, policyOpts);
        assert.equal(disallowedPreflight, null);

        // 8. Existing upstream Access-Control-Allow-Origin is preserved, not overwritten
        const existingCors = policy.applyResponseSecurityHeaders({
            ...mainFrameMeta,
            url: "https://addon.example/catalog/movie/top.json",
            method: "GET",
            resourceType: "xhr",
            statusCode: 200,
            responseHeaders: { "access-control-allow-origin": ["*"] },
        }, policyOpts);
        assert.equal(existingCors, null, "Must not overwrite upstream ACAO header");

        // 9. Embedded iframe (isTopFrame: false), wrong webContentsId, or third-party initiator MUST NOT get CORS bypass
        const iframeToLocal = policy.applyResponseSecurityHeaders({
            webContentsId: 10,
            isTopFrame: false,
            frameUrl: "https://megaplay.buzz/embed",
            initiatorOrigin: "https://megaplay.buzz",
            url: "http://127.0.0.1:11470/settings",
            method: "GET",
            resourceType: "xhr",
            statusCode: 200,
            responseHeaders: {},
        }, policyOpts);
        assert.equal(iframeToLocal, null, "Embedded iframe must never get CORS access to local streaming server");

        const iframeSpoofedUrl = policy.applyResponseSecurityHeaders({
            webContentsId: 10,
            isTopFrame: false,
            frameUrl: `${appOrigin}/#/`,
            initiatorOrigin: appOrigin,
            url: "https://addon.example/manifest.json",
            method: "GET",
            resourceType: "xhr",
            statusCode: 200,
            responseHeaders: {},
        }, policyOpts);
        assert.equal(iframeSpoofedUrl, null, "Subframes must never get CORS bypass");

        const unknownWebContents = policy.applyResponseSecurityHeaders({
            webContentsId: 999,
            isTopFrame: true,
            frameUrl: `${appOrigin}/#/`,
            initiatorOrigin: appOrigin,
            url: "http://127.0.0.1:11470/settings",
            method: "GET",
            resourceType: "xhr",
            statusCode: 200,
            responseHeaders: {},
        }, policyOpts);
        assert.equal(unknownWebContents, null, "Unknown webContentsId must never get CORS bypass");
    });

    test("preloadBridgeController validates senderFrame on every handler and fails loudly when dxbi-desktop.js read fails", async () => {
        const appOrigin = "https://vera-web-cxg.pages.dev";
        const mainWebContents = { id: 1 };
        const miniWebContents = { id: 2 };
        const otherWebContents = { id: 3 };
        const mainWin = { isDestroyed: () => false, webContents: mainWebContents };
        const miniWin = { isDestroyed: () => false, webContents: miniWebContents };

        const ipcHandles = new Map();
        const ipcOns = new Map();
        const errors = [];
        let bridgeReadShouldFail = false;

        const ctrl = loadTsModule("src/controllers/preloadBridgeController.ts", {
            electron: {
                ipcMain: {
                    handle(ch, fn) { ipcHandles.set(ch, fn); },
                    on(ch, fn) { ipcOns.set(ch, fn); },
                },
            },
            fs: {
                readFileSync() {
                    if (bridgeReadShouldFail) throw new Error("ENOENT: missing dxbi-desktop.js");
                    return "window.__ok = true;";
                },
            },
            "../core/ModManager": {
                default: {
                    listInstalledModsWithMeta: () => [],
                    getPluginContent: () => "// ok",
                    getThemeContent: () => null,
                    openFolder() {},
                    deleteModFile() {},
                    saveModFile() {},
                    fetchMods: async () => ({ plugins: [], themes: [] }),
                    downloadMod: async () => "/ok",
                    checkUpdateData: async () => null,
                },
            },
            "../core/Properties": { default: { pluginsPath: "/p", themesPath: "/t" } },
            "../core/Updater": {
                default: {
                    getCurrentVersion: () => "2.38.618",
                    downloadAndOpenLatestUpdateMain: async () => "/verified/Vera-Setup-x64.exe",
                },
            },
            "../utils/SafeLinks": { openOutside() {} },
            "../utils/logger": {
                getLogger: () => ({
                    info() {},
                    warn() {},
                    error(msg) { errors.push(String(msg)); },
                }),
            },
        });

        ctrl.setupPreloadBridge({
            getMainWindow: () => mainWin,
            getMiniWindow: () => miniWin,
            appOrigin,
        });

        const mainTopEvent = { sender: mainWebContents, senderFrame: { parent: null, url: `${appOrigin}/#/` } };
        const miniTopEvent = { sender: miniWebContents, senderFrame: { parent: null, url: `${appOrigin}/#/player/1` } };
        const iframeEvent = { sender: mainWebContents, senderFrame: { parent: {}, url: `${appOrigin}/#/` } };
        const evilOriginEvent = { sender: mainWebContents, senderFrame: { parent: null, url: "https://evil.example/" } };
        const otherWinEvent = { sender: otherWebContents, senderFrame: { parent: null, url: `${appOrigin}/#/` } };

        // Mutating/privileged handlers reject iframe, evil origin, other window, AND MiniPlayer
        for (const ch of ["dxbi-mod-save", "dxbi-mod-delete", "dxbi-mod-download", "dxbi-update-download-and-open"]) {
            const handler = ipcHandles.get(ch);
            assert.ok(handler, `Missing handler for ${ch}`);
            for (const badEv of [iframeEvent, evilOriginEvent, otherWinEvent, miniTopEvent]) {
                await assert.rejects(async () => handler(badEv, "a.plugin.js", "plugin", "x"), /Untrusted IPC sender/);
            }
        }

        // Main top frame succeeds on privileged handler
        const updatePath = await ipcHandles.get("dxbi-update-download-and-open")(mainTopEvent);
        assert.equal(updatePath, "/verified/Vera-Setup-x64.exe");

        // MiniPlayer top frame on app origin is allowed for read-only bootstrap channels only
        assert.deepEqual(await ipcHandles.get("dxbi-mod-list-plugins")(miniTopEvent), []);

        // PRELOAD_DESKTOP_BRIDGE rejects untrusted sender and fails loudly (logs + throws + non-empty error payload) on read failure
        const bridgeHandler = ipcOns.get("dxbi-preload-desktop-bridge");
        const badBridgeEv = { ...iframeEvent, returnValue: undefined };
        bridgeHandler(badBridgeEv);
        assert.equal(typeof badBridgeEv.returnValue?.error, "string");

        bridgeReadShouldFail = true;
        const failBridgeEv = { ...mainTopEvent, returnValue: undefined };
        assert.throws(() => bridgeHandler(failBridgeEv), /ENOENT: missing dxbi-desktop\.js/);
        assert.equal(typeof failBridgeEv.returnValue?.error, "string");
        assert.notEqual(failBridgeEv.returnValue, "");
        assert.ok(errors.some((m) => m.includes("Failed to read dxbi-desktop.js")));
    });

    test("SafeLinks keepOnStremio blocks off-origin main-frame redirects and ad-embed subframe redirects via will-redirect", () => {
        const opened = [];
        const listeners = new Map();
        const mod = loadTsModule("src/utils/SafeLinks.ts", {
            electron: {
                shell: { openExternal(u) { opened.push(u); } },
            },
            "../constants": { URLS: { STREMIO_WEB: "https://vera-web-cxg.pages.dev/" } },
        });

        let frames = [{ url: "https://vera-web-cxg.pages.dev/" }];
        const fakeWin = {
            webContents: {
                mainFrame: { get framesInSubtree() { return frames; } },
                setWindowOpenHandler() {},
                on(ev, fn) { listeners.set(ev, fn); },
            },
        };
        mod.keepOnStremio(fakeWin);

        const onRedirect = listeners.get("will-redirect");
        assert.equal(typeof onRedirect, "function", "keepOnStremio must attach a will-redirect handler");

        // Same-origin redirect is allowed
        let prevented = false;
        onRedirect({ isMainFrame: true, url: "https://vera-web-cxg.pages.dev/#/discover", preventDefault() { prevented = true; } });
        assert.equal(prevented, false);
        assert.equal(opened.length, 0);

        // Cross-origin main-frame redirect is blocked and opened externally
        prevented = false;
        onRedirect({ isMainFrame: true, url: "https://evil.example/phish", preventDefault() { prevented = true; } });
        assert.equal(prevented, true);
        assert.deepEqual(opened, ["https://evil.example/phish"]);

        // Ad-embed subframe redirect off the embed host is blocked silently
        frames = [{ url: "https://vera-web-cxg.pages.dev/" }, { url: "https://megaplay.buzz/e/1" }];
        prevented = false;
        onRedirect({
            isMainFrame: false,
            frame: { url: "https://megaplay.buzz/e/1" },
            url: "https://ad-popup.example/offer",
            preventDefault() { prevented = true; },
        });
        assert.equal(prevented, true);
        assert.equal(opened.length, 1);
    });

    test("modController.bindTogglePluginListener handles asynchronously added plugin rows via event delegation", async () => {
        const clickListeners = [];
        const loaded = [];
        const cleared = [];
        const storage = new Map([["enabledPlugins", "[]"]]);

        const container = {
            dataset: {},
            addEventListener(type, fn) { if (type === "click") clickListeners.push(fn); },
            contains: () => true,
            appendChild() {},
        };

        const mod = loadTsModule("src/preload/ui/mod/modController.ts", {
            electron: { ipcRenderer: { invoke: async () => 0 } },
            "../../api/modClient": {
                modClient: {
                    getPluginContent: async (name) => { loaded.push(name); return "/* plugin */"; },
                    deleteModFile: async () => {},
                    saveModFile: async () => {},
                    openFolder: async () => {},
                    checkUpdateData: async () => null,
                    openExternalHttps: async () => {},
                },
            },
            "../settings/settingsBuilder": { settingsBuilder: { removeItem() {}, addItem() {}, activeSection() {} } },
            "../../../utils/Helpers": { default: { waitForElm: async () => container } },
            "../../../utils/logger": { getLogger: () => silentLogger },
            "../../api/settings": {
                settingsAPI: {
                    clearRegisteredSettings(base) { cleared.push(base); },
                },
                shareableKeyNames: [],
            },
            "../settings/newSettings": { isNewLayout: () => false },
            "../../../components/plugin-settings-modal/pluginSettingsModal": { pluginOptionsModal: {} },
        }, {
            localStorage: {
                getItem: (k) => storage.get(k) ?? null,
                setItem: (k, v) => storage.set(k, String(v)),
            },
            document: {
                getElementById: () => null,
                querySelector: () => container,
                createElement: () => ({ style: {}, appendChild() {}, addEventListener() {} }),
                createTextNode: (t) => t,
                body: { appendChild() {} },
            },
        });

        // Bind BEFORE any .plugin row exists (same timing as settingsInjector.ts)
        mod.modController.bindTogglePluginListener();
        mod.modController.bindTogglePluginListener(); // second call must not duplicate listener
        await Promise.resolve();
        assert.equal(clickListeners.length, 1);

        // Simulate a plugin row added later asynchronously, and a click on its inner child knob
        const classSet = new Set(["plugin"]);
        const toggleEl = {
            classList: {
                toggle(c) { if (classSet.has(c)) classSet.delete(c); else classSet.add(c); },
                contains(c) { return classSet.has(c); },
            },
            getAttribute: (a) => (a === "name" ? "demo.plugin.js" : null),
            closest: (sel) => (sel === ".plugin" ? toggleEl : null),
        };
        const innerKnob = { closest: (sel) => (sel === ".plugin" ? toggleEl : null) };

        // Click 1: enable plugin
        clickListeners[0]({ target: innerKnob });
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(classSet.has("checked"), true);
        assert.deepEqual(loaded, ["demo.plugin.js"]);
        assert.deepEqual(JSON.parse(storage.get("enabledPlugins")), ["demo.plugin.js"]);

        // Click 2: disable plugin
        clickListeners[0]({ target: innerKnob });
        assert.equal(classSet.has("checked"), false);
        assert.deepEqual(cleared, ["demo"]);
        assert.deepEqual(JSON.parse(storage.get("enabledPlugins")), []);
    });

    test("bundled preload/index.js requires only 'electron', has no __dirname or getBuiltinModule, and runs cleanly inside a strict sandbox", () => {
        const bundlePath = join(appRoot, "dist/preload/index.js");
        if (!existsSync(bundlePath)) {
            if (process.env.CI) {
                assert.fail(`Expected built preload bundle at ${bundlePath} in CI`);
            }
            return; // built by `npm run dist` (required in CI/build)
        }
        const bundle = readFileSync(bundlePath, "utf8");

        const reqs = [...new Set([...bundle.matchAll(/require\("([^"]+)"\)/g)].map((m) => m[1]))];
        assert.deepEqual(reqs, ["electron"], `Sandboxed preload must require only 'electron', found: ${reqs.join(", ")}`);
        assert.equal(/\b__dirname\b/.test(bundle), false, "Sandboxed preload must not reference bare __dirname");
        assert.equal(/\bgetBuiltinModule\b/.test(bundle), false, "Sandboxed preload must not reference getBuiltinModule");

        // Execute the actual preload bundle in a strict sandbox with NO fs/path/os/net/Buffer/__dirname/getBuiltinModule
        const exposed = {};
        const executedScripts = [];
        const listeners = new Map();
        const mockElectron = {
            contextBridge: { exposeInMainWorld(name, api) { exposed[name] = api; } },
            webFrame: { executeJavaScript(code) { executedScripts.push(code); return Promise.resolve(); } },
            ipcRenderer: {
                sendSync(ch) {
                    if (ch === "dxbi-mini-info") return null;
                    if (ch === "dxbi-mpv-enabled") return false;
                    if (ch === "dxbi-preload-desktop-bridge") return "window.__testBridgeLoaded = true;";
                    return null;
                },
                send() {},
                invoke: async () => null,
                on(ch, fn) { listeners.set(ch, fn); },
                removeListener() {},
            },
        };
        const sandbox = {
            require(id) {
                if (id === "electron") return mockElectron;
                throw new Error(`Disallowed require in sandboxed preload: ${id}`);
            },
            module: { exports: {} },
            exports: {},
            process: { platform: "win32", arch: "x64", type: "renderer", versions: { electron: "45.8.2" } },
            console,
            window: { addEventListener() {}, removeEventListener() {}, dispatchEvent() {} },
            document: { documentElement: { toggleAttribute() {} } },
            localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
            location: { href: "https://vera-web-cxg.pages.dev/", hash: "#/" },
            Event: class Event { constructor(t) { this.type = t; } },
            CustomEvent: class CustomEvent { constructor(t, i) { this.type = t; this.detail = i?.detail; } },
            EventTarget,
            URL,
            URLSearchParams,
            Promise,
            Map,
            Set,
            Error,
            RegExp,
            Date,
            Math,
            JSON,
            Object,
            Array,
            String,
            Number,
            Boolean,
            setTimeout,
            clearTimeout,
            setInterval,
            clearInterval,
            requestAnimationFrame: (fn) => fn(),
        };
        sandbox.globalThis = sandbox;
        vm.runInNewContext(bundle, sandbox, { filename: bundlePath });

        assert.ok(exposed.StremioEnhancedAPI, "Preload must expose StremioEnhancedAPI via contextBridge");
        assert.equal(typeof exposed.StremioEnhancedAPI.applyTheme, "function");
        assert.equal(typeof exposed.StremioEnhancedAPI.getSetting, "function");
        assert.ok(
            executedScripts.some((s) => s.includes("window.__testBridgeLoaded = true;") && s.includes("sourceURL=dxbi-desktop.js")),
            "Preload must inject dxbi-desktop.js fetched via PRELOAD_DESKTOP_BRIDGE IPC",
        );
    });

    test("build.yml attests SLSA build provenance with SHA-pinned actions/attest-build-provenance in publish job", () => {
        const buildYml = readFileSync(join(appRoot, "..", ".github", "workflows", "build.yml"), "utf8");
        assert.match(buildYml, /id-token:\s*write/);
        assert.match(buildYml, /attestations:\s*write/);
        assert.match(buildYml, /uses:\s*actions\/attest-build-provenance@[0-9a-f]{40}\b/);
        assert.match(buildYml, /out\/Vera-Setup-x64\.exe/);
        assert.match(buildYml, /out\/SHA256SUMS\.txt/);
    });
});
