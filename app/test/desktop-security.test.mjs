import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fsMod from "node:fs";
import * as pathMod from "node:path";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import vm from "node:vm";
import * as esbuild from "esbuild";

const appRoot = resolve(import.meta.dirname, "..");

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
        if (spec === "crypto" || spec === "node:crypto") return { createHash, randomBytes: (n) => Buffer.alloc(n, 1) };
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

    test("resolveContainedPath rejects traversal, slashes, NUL, and drive letters", () => {
        const base = mkdtempSync(join(tmpdir(), "vera-contain-"));
        try {
            assert.equal(sec.resolveContainedPath(base, "../escape.json"), null);
            assert.equal(sec.resolveContainedPath(base, "..\\escape.json"), null);
            assert.equal(sec.resolveContainedPath(base, "sub/file.json"), null);
            assert.equal(sec.resolveContainedPath(base, "/etc/passwd"), null);
            assert.equal(sec.resolveContainedPath(base, "bad\0name.json"), null);
            assert.equal(sec.resolveContainedPath(base, "C:evil.json"), null);
            assert.equal(sec.resolveContainedPath(base, ".."), null);
            assert.equal(sec.resolveContainedPath(base, "dxbi.plugin.json"), join(base, "dxbi.plugin.json"));
        } finally {
            rmSync(base, { recursive: true, force: true });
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

    test("ModManager rejects traversal paths and non-HTTPS updateUrl before fetch", async () => {
        const root = mkdtempSync(join(tmpdir(), "vera-modmgr-"));
        const pluginsDir = join(root, "plugins");
        const themesDir = join(root, "themes");
        mkdirSync(pluginsDir, { recursive: true });
        mkdirSync(themesDir, { recursive: true });
        writeFileSync(join(root, "outside.txt"), "secret", "utf8");
        writeFileSync(join(pluginsDir, "bad.plugin.js"), "/**\n * @name Bad\n * @version 1.0.0\n * @updateUrl file:///etc/passwd\n */\n", "utf8");

        let fetchCalled = 0;
        const mod = loadTsModule("src/core/ModManager.ts", {
            electron: { shell: { openPath: async () => "" } },
            "./Properties": { default: { pluginsPath: pluginsDir, themesPath: themesDir } },
            "../utils/logger": { getLogger: () => silentLogger },
            "../utils/Helpers": { default: { isNewerVersion: () => true } },
            "../utils/ExtractMetaData": {
                default: {
                    extractMetadataFromFile: () => ({ name: "Bad", version: "1.0.0", updateUrl: "http://insecure.example/bad.plugin.js" }),
                    extractMetadataFromText: () => null,
                },
            },
        }, {
            fetch: async () => { fetchCalled++; return new Response(""); },
        });

        try {
            const ModManager = mod.default;
            assert.equal(ModManager.getPluginContent("../outside.txt"), null);
            ModManager.deleteModFile("../outside.txt", "plugin");
            assert.equal(existsSync(join(root, "outside.txt")), true);
            assert.throws(() => ModManager.saveModFile("../evil.js", "plugin", "x"), /unsafe filename/);
            await assert.rejects(() => ModManager.downloadMod("http://insecure.example/a.plugin.js", "plugin"), /non-HTTPS/);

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
    function loadUpdater(homeDir, fetchImpl, openPathCalls) {
        const userDataDir = mkdtempSync(join(tmpdir(), "vera-upd-sec-"));
        const mod = loadTsModule("src/core/Updater.ts", {
            os: { homedir: () => homeDir },
            electron: {
                app: { getPath: () => userDataDir },
                shell: { openPath(p) { openPathCalls.push(p); }, showItemInFolder() {} },
                ipcRenderer: null,
            },
            "../utils/logger": { getLogger: () => silentLogger },
            "../components/update-modal/updateModal": { getUpdateModalTemplate: async () => "" },
            "../constants": {
                URLS: { RELEASES_API: "https://api.github.com/repos/Oldales/vera/releases/latest" },
                IPC_CHANNELS: {},
            },
            "../utils/Helpers": { default: { isNewerVersion: () => true, showAlert: async () => 0 } },
        }, {
            fetch: fetchImpl,
            process: { ...process, type: "browser", platform: "win32" },
        });
        return { Updater: mod.default, cleanup: () => rmSync(userDataDir, { recursive: true, force: true }) };
    }

    test("succeeds on matching SHA-256 and deletes file & throws on mismatch or missing SHA256SUMS.txt", async () => {
        const homeDir = mkdtempSync(join(tmpdir(), "vera-upd-home-"));
        mkdirSync(join(homeDir, "Downloads"), { recursive: true });
        const payload = Buffer.from("authentic-installer-binary");
        const goodHash = createHash("sha256").update(payload).digest("hex");
        const badHash = "0".repeat(64);
        const openCalls = [];

        let sumsBody = `${goodHash}  Vera-Setup-x64.exe\n`;
        let includeSums = true;

        const { Updater, cleanup } = loadUpdater(homeDir, async (url) => {
            const u = String(url);
            if (u.endsWith("/releases/latest")) {
                const assets = [
                    { name: "Vera-Setup-x64.exe", url: "https://api.github.com/repos/Oldales/vera/releases/assets/101", browser_download_url: "https://github.com/x" },
                ];
                if (includeSums) {
                    assets.push({ name: "SHA256SUMS.txt", url: "https://api.github.com/repos/Oldales/vera/releases/assets/102", browser_download_url: "https://github.com/s" });
                }
                return new Response(JSON.stringify({ tag_name: "v9.9.9", body: "notes", assets }), { status: 200 });
            }
            if (u.endsWith("/assets/102")) return new Response(sumsBody, { status: 200 });
            if (u.endsWith("/assets/101")) return new Response(payload, { status: 200 });
            return new Response("not found", { status: 404 });
        }, openCalls);

        try {
            // 1. Valid SHA-256 passes
            const verifiedPath = await Updater.downloadVerifiedReleaseAssetMain(
                "https://api.github.com/repos/Oldales/vera/releases/assets/101",
                "Vera-Setup-x64.exe",
                "https://api.github.com/repos/Oldales/vera/releases/assets/102",
            );
            assert.equal(existsSync(verifiedPath), true);
            rmSync(verifiedPath, { force: true });

            // 2. Mismatched SHA-256 throws and deletes the downloaded installer
            sumsBody = `${badHash}  Vera-Setup-x64.exe\n`;
            await assert.rejects(
                () => Updater.downloadVerifiedReleaseAssetMain(
                    "https://api.github.com/repos/Oldales/vera/releases/assets/101",
                    "Vera-Setup-x64.exe",
                    "https://api.github.com/repos/Oldales/vera/releases/assets/102",
                ),
                /SHA-256 mismatch/,
            );
            assert.equal(existsSync(join(homeDir, "Downloads", "Vera-Setup-x64.exe")), false, "corrupt installer must be deleted");

            // 3. Missing SHA256SUMS.txt refuses and checkForUpdates never launches shell.openPath
            includeSums = false;
            await assert.rejects(
                () => Updater.downloadVerifiedReleaseAssetMain(
                    "https://api.github.com/repos/Oldales/vera/releases/assets/101",
                    "Vera-Setup-x64.exe",
                ),
                /SHA256SUMS\.txt is missing/,
            );
            await Updater.checkForUpdates(false);
            assert.equal(openCalls.length, 0, "shell.openPath must never run when SHA256SUMS.txt is missing");
        } finally {
            cleanup();
            rmSync(homeDir, { recursive: true, force: true });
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
    test("mainWindow and MiniPlayer both enable sandbox: true, nodeIntegration: false, webSecurity: true, contextIsolation: true", () => {
        for (const rel of ["src/main.ts", "src/core/MiniPlayer.ts"]) {
            const src = readFileSync(join(appRoot, rel), "utf8");
            assert.match(src, /webSecurity:\s*true\b/, `${rel} must enable webSecurity: true`);
            assert.match(src, /nodeIntegration:\s*false\b/, `${rel} must set nodeIntegration: false`);
            assert.match(src, /sandbox:\s*true\b/, `${rel} must enable sandbox: true`);
            assert.match(src, /contextIsolation:\s*true\b/, `${rel} must enable contextIsolation: true`);
            assert.doesNotMatch(src, /webSecurity:\s*false\b/, `${rel} must never set webSecurity: false`);
            assert.doesNotMatch(src, /nodeIntegration:\s*true\b/, `${rel} must never set nodeIntegration: true`);
        }
    });

    test("WebSecurityPolicy enforces CSP on Vera origin and scopes CORS strictly to Vera-initiated requests", () => {
        const policy = loadTsModule("src/core/WebSecurityPolicy.ts", {
            "../constants": { URLS: { STREMIO_WEB: "https://vera-web-cxg.pages.dev/" } },
        });
        const appOrigin = "https://vera-web-cxg.pages.dev";

        // 1. Main frame document on Vera's origin gets strict CSP
        const docRes = policy.applyResponseSecurityHeaders({
            url: "https://vera-web-cxg.pages.dev/",
            method: "GET",
            resourceType: "mainFrame",
            statusCode: 200,
            responseHeaders: { "content-type": ["text/html"] },
        }, appOrigin);
        assert.ok(docRes, "Expected CSP header injection on mainFrame");
        const csp = docRes.responseHeaders["Content-Security-Policy"]?.[0] || "";
        assert.match(csp, /object-src 'none'/);
        assert.match(csp, /base-uri 'self'/);
        assert.match(csp, /frame-ancestors 'none'/);
        assert.match(csp, /script-src[^;]*https:\/\/vera-web-cxg\.pages\.dev/);

        // 2. Vera-initiated request to local streaming server gets targeted CORS + PNA
        const localRes = policy.applyResponseSecurityHeaders({
            url: "http://127.0.0.1:11470/settings",
            method: "GET",
            resourceType: "xhr",
            statusCode: 200,
            initiator: appOrigin,
            responseHeaders: { "content-type": ["application/json"] },
        }, appOrigin);
        assert.equal(localRes?.responseHeaders["Access-Control-Allow-Origin"]?.[0], appOrigin);
        assert.equal(localRes?.responseHeaders["Access-Control-Allow-Private-Network"]?.[0], "true");

        // 3. Vera-initiated OPTIONS preflight to an HTTPS addon reflects Access-Control-Request-Headers
        const preflightRes = policy.applyResponseSecurityHeaders({
            url: "https://addon.example/manifest.json",
            method: "OPTIONS",
            resourceType: "xhr",
            statusCode: 204,
            initiator: appOrigin,
            requestedHeaders: "Content-Type, X-Vera-Sync",
            responseHeaders: {},
        }, appOrigin);
        assert.equal(preflightRes?.responseHeaders["Access-Control-Allow-Origin"]?.[0], appOrigin);
        assert.equal(preflightRes?.responseHeaders["Access-Control-Allow-Headers"]?.[0], "Content-Type, X-Vera-Sync");

        // 4. Existing upstream Access-Control-Allow-Origin is preserved, not overwritten
        const existingCors = policy.applyResponseSecurityHeaders({
            url: "https://addon.example/catalog.json",
            method: "GET",
            resourceType: "xhr",
            statusCode: 200,
            initiator: appOrigin,
            responseHeaders: { "access-control-allow-origin": ["*"] },
        }, appOrigin);
        assert.equal(existingCors, null, "Must not overwrite upstream ACAO header");

        // 5. Third-party iframe (e.g. anime embed) MUST NOT get CORS bypass to localhost or external origins
        const embedToLocal = policy.applyResponseSecurityHeaders({
            url: "http://127.0.0.1:11470/settings",
            method: "GET",
            resourceType: "xhr",
            statusCode: 200,
            initiator: "https://megaplay.buzz",
            responseHeaders: {},
        }, appOrigin);
        assert.equal(embedToLocal, null, "Third-party iframe must never get CORS access to local streaming server");

        const embedToApi = policy.applyResponseSecurityHeaders({
            url: "https://private.example/secret",
            method: "GET",
            resourceType: "xhr",
            statusCode: 200,
            initiator: "https://megaplay.buzz",
            responseHeaders: {},
        }, appOrigin);
        assert.equal(embedToApi, null, "Third-party iframe must never get CORS access to external APIs");
    });

    test("bundled preload/index.js requires only 'electron', has no __dirname, and runs cleanly inside a strict sandbox", () => {
        const bundlePath = join(appRoot, "dist/preload/index.js");
        if (!existsSync(bundlePath)) return; // built by `npm run dist` (checked in CI/build)
        const bundle = readFileSync(bundlePath, "utf8");

        const reqs = [...new Set([...bundle.matchAll(/require\("([^"]+)"\)/g)].map((m) => m[1]))];
        assert.deepEqual(reqs, ["electron"], `Sandboxed preload must require only 'electron', found: ${reqs.join(", ")}`);
        assert.equal(/\b__dirname\b/.test(bundle), false, "Sandboxed preload must not reference bare __dirname");

        // Execute the actual preload bundle in a strict sandbox with NO fs/path/os/net/Buffer/__dirname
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
