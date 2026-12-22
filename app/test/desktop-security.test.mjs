import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, timingSafeEqual } from "node:crypto";
import * as fsMod from "node:fs";
import * as pathMod from "node:path";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync, existsSync } from "node:fs";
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
const VERA_ORIGIN = "https://vera-web-cxg.pages.dev";

function makeTrustedWindow(id = 1) {
    const webContents = { id, send() {} };
    const win = { isDestroyed: () => false, webContents };
    const event = { sender: webContents, senderFrame: { parent: null, url: `${VERA_ORIGIN}/#/` } };
    const iframeEvent = { sender: webContents, senderFrame: { parent: {}, url: `${VERA_ORIGIN}/#/` } };
    const evilOriginEvent = { sender: webContents, senderFrame: { parent: null, url: "https://evil.example/" } };
    return { win, webContents, event, iframeEvent, evilOriginEvent };
}

describe("C-1: External player command execution hardening", () => {
    test("ignores renderer-supplied paths, enforces http(s) URLs, passes --, and only launches dialog-verified paths", async () => {
        const userData = mkdtempSync(join(tmpdir(), "vera-ext-player-"));
        const fakePlayer = join(userData, "mpv");
        writeFileSync(fakePlayer, "#!/bin/sh\n", "utf8");

        const ipcHandlers = new Map();
        const spawned = [];
        let dialogPick = fakePlayer;
        const { win, event, iframeEvent } = makeTrustedWindow(11);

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
            mod.externalPlayerController.initIPC(() => win);
            const launch = ipcHandlers.get("launch-external-player");
            const pick = ipcHandlers.get("pick-external-player-path");

            // Untrusted iframe sender is rejected
            await assert.rejects(() => launch(iframeEvent, "mpv", "https://stream.example/video.mkv"), /Untrusted IPC sender/);
            await assert.rejects(() => pick(iframeEvent, "mpv"), /Untrusted IPC sender/);

            // Rejects file: and flag-injection URLs
            const fileRes = await launch(event, "mpv", "file:///etc/passwd");
            assert.equal(fileRes.success, false);
            const flagRes = await launch(event, "mpv", "--script=/tmp/evil.lua");
            assert.equal(flagRes.success, false);
            assert.equal(spawned.length, 0);

            // Rejects UNC path via picker
            dialogPick = "\\\\evil-server\\share\\mpv.exe";
            const uncRes = await pick(event, "mpv");
            assert.equal(uncRes.ok, false);

            // Accepts valid local executable chosen via native file dialog
            dialogPick = fakePlayer;
            const pickRes = await pick(event, "mpv");
            assert.equal(pickRes.ok, true);
            assert.equal(pickRes.path, fakePlayer);

            // Even if renderer passes an arbitrary binary as 3rd argument, controller executes only the verified path and puts -- before URL
            const okRes = await launch(event, "mpv", "https://stream.example/video.mkv", "/bin/sh");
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

    test("SettingsApiController rejects path traversal in pluginFileName and enforces sender checks", async () => {
        const root = mkdtempSync(join(tmpdir(), "vera-settings-api-"));
        const pluginsDir = join(root, "plugins");
        mkdirSync(pluginsDir, { recursive: true });
        const ipcHandlers = new Map();
        const main = makeTrustedWindow(21);
        const mini = makeTrustedWindow(22);

        const mod = loadTsModule("src/controllers/api/SettingsApiController.ts", {
            electron: { ipcMain: { handle(ch, fn) { ipcHandlers.set(ch, fn); } } },
            "../../core/Properties": { default: { pluginsPath: pluginsDir, themesPath: join(root, "themes") } },
            "../../utils/logger": { default: silentLogger },
        });

        try {
            mod.setupPluginSettingsAPI({ getMainWindow: () => main.win, getMiniWindow: () => mini.win });
            const save = ipcHandlers.get("save-plugin-setting");
            const get = ipcHandlers.get("get-plugin-setting");
            const getAll = ipcHandlers.get("get-plugin-settings");
            const register = ipcHandlers.get("register-plugin-settings");

            // Untrusted iframe & MiniPlayer write/register rejected; MiniPlayer read allowed on top frame
            await assert.rejects(async () => save(main.iframeEvent, "dxbi", "k", "v"), /Untrusted IPC sender/);
            await assert.rejects(async () => save(mini.event, "dxbi", "k", "v"), /Untrusted IPC sender/);
            await assert.rejects(async () => register(mini.event, "dxbi", []), /Untrusted IPC sender/);
            await assert.rejects(async () => get(mini.iframeEvent, "dxbi", "k"), /Untrusted IPC sender/);

            // Missing config returns undefined / {} without writing to disk
            assert.equal(await get(main.event, "missing", "k"), undefined);
            assert.deepEqual(Object.keys(await getAll(mini.event, "missing")), []);
            assert.equal(existsSync(join(pluginsDir, "missing.plugin.json")), false, "GET_SETTING/GET_SETTINGS must not create missing config files");

            assert.equal(await save(main.event, "../escaped", "k", "v"), false);
            assert.equal(existsSync(join(root, "escaped.plugin.json")), false);
            await assert.rejects(() => get(main.event, "../../etc/passwd", "k"), /Invalid plugin file name/);
            assert.equal(await save(main.event, "dxbi", "__proto__", "polluted"), false);

            // Valid save from main, then MiniPlayer top frame can read it
            assert.equal(await save(main.event, "dxbi", "theme", "dark"), true);
            assert.equal(await get(mini.event, "dxbi", "theme"), "dark");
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
        writeFileSync(join(pluginsDir, ".plugin.js"), "/**\n * @name Bare\n * @version 1.0.0\n */\n", "utf8");
        writeFileSync(join(pluginsDir, "notes.txt"), "not a plugin", "utf8");
        writeFileSync(join(themesDir, "dark.theme.css"), "/**\n * @name Dark\n * @version 1.0.0\n */\n", "utf8");
        writeFileSync(join(themesDir, "notes.txt"), "not a theme", "utf8");
        symlinkSync(join(root, "outside.txt"), join(pluginsDir, "escape.plugin.js"));

        let fetchCalled = 0;
        let onFetch = null;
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
            fetch: async (url) => {
                fetchCalled++;
                if (onFetch) onFetch(url);
                return new Response("/* ok */");
            },
        });

        try {
            const ModManager = mod.default;
            assert.equal(ModManager.getPluginContent("../outside.txt"), null);
            assert.equal(ModManager.getPluginContent("escape.plugin.js"), null);
            assert.equal(ModManager.getPluginContent("notes.txt"), null);
            assert.equal(ModManager.getThemeContent("notes.txt"), null);
            ModManager.deleteModFile("../outside.txt", "plugin");
            ModManager.deleteModFile("notes.txt", "plugin");
            assert.equal(existsSync(join(root, "outside.txt")), true);
            assert.equal(existsSync(join(pluginsDir, "notes.txt")), true);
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

            // TOCTOU symlink swap during downloadMod fetch must be caught before rename, leaving no stray tmp file
            onFetch = () => {
                symlinkSync(join(root, "outside.txt"), join(pluginsDir, "swap.plugin.js"));
            };
            await assert.rejects(() => ModManager.downloadMod("https://mods.example/swap.plugin.js", "plugin"), /unsafe filename/);
            assert.equal(readFileSync(join(root, "outside.txt"), "utf8"), "secret");
            assert.equal(readdirSync(pluginsDir).some((f) => f.startsWith(".vera-download-")), false, "temp download file must be cleaned up on failure");
            onFetch = null;
            fetchCalled = 0;

            // checkUpdateData rejects invalid mod extensions before touching disk/network
            assert.equal(await ModManager.checkUpdateData("notes.txt"), null);
            assert.equal(await ModManager.checkUpdateData(".plugin.js"), null);
            assert.equal(fetchCalled, 0);

            // Unified listInstalledModsWithMeta skips escaping symlinks and bare extension files
            const plugins = ModManager.listInstalledModsWithMeta("plugin");
            assert.equal(plugins.some((p) => p.fileName === "escape.plugin.js"), false);
            assert.equal(plugins.some((p) => p.fileName === ".plugin.js"), false);
            assert.equal(plugins.some((p) => p.fileName === "bad.plugin.js"), true);
            const themes = ModManager.listInstalledModsWithMeta("theme");
            assert.equal(themes.some((t) => t.fileName === "dark.theme.css"), true);
            assert.equal(ModManager.getInstalledPlugins, undefined);
            assert.equal(ModManager.getInstalledThemes, undefined);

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
    function loadUpdater(fetchImpl, openPathImpl, isNewerImpl = () => true, alertCalls = []) {
        const userDataDir = mkdtempSync(join(tmpdir(), "vera-upd-sec-"));
        const mod = loadTsModule("src/core/Updater.ts", {
            electron: {
                app: { getPath: () => userDataDir },
                shell: { openPath: openPathImpl, showItemInFolder() {} },
            },
            "../utils/logger": { getLogger: () => silentLogger },
            "../constants": {
                URLS: { RELEASES_API: "https://api.github.com/repos/Oldales/vera/releases/latest" },
                IPC_CHANNELS: {},
            },
            "../utils/Helpers": {
                default: {
                    isNewerVersion: isNewerImpl,
                    showAlert: async (type, title, message, buttons) => {
                        alertCalls.push({ type, title, message, buttons });
                        return 0;
                    },
                },
            },
        }, {
            fetch: fetchImpl,
            process: { ...process, type: "browser", platform: "win32" },
        });
        return { Updater: mod.default, userDataDir, cleanup: () => rmSync(userDataDir, { recursive: true, force: true }) };
    }

    test("resolves latest release in main, verifies SHA-256 in app-private temp folder, prunes stale dirs, blocks downgrades, and surfaces real errors", async () => {
        const payload = Buffer.from("authentic-installer-binary");
        const goodHash = createHash("sha256").update(payload).digest("hex");
        const badHash = "0".repeat(64);
        const openCalls = [];
        const alertCalls = [];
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
            alertCalls,
        );

        try {
            // Seed both a stale stage-* dir (>1h old) and a recent stage-* dir (<1h old)
            const staleDir = join(userDataDir, "updates", "stage-stale-old");
            const recentDir = join(userDataDir, "updates", "stage-recent");
            mkdirSync(staleDir, { recursive: true });
            mkdirSync(recentDir, { recursive: true });
            writeFileSync(join(staleDir, "old.exe"), "old", "utf8");
            writeFileSync(join(recentDir, "recent.exe"), "recent", "utf8");
            const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
            utimesSync(staleDir, twoHoursAgo, twoHoursAgo);

            // 1. Valid latest release prunes only old (>1h) non-active stage-* dirs, keeps recent ones, verifies SHA-256, and opens
            const verifiedPath = await Updater.downloadAndOpenLatestUpdateMain();
            assert.equal(existsSync(staleDir), false, "old (>1h) stale stage-* dirs must be pruned");
            assert.equal(existsSync(recentDir), true, "recent (<1h) stage-* dirs must not be pruned prematurely");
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

            // 6. Missing SHA256SUMS.txt refuses, never launches shell.openPath, does NOT persist skippedVersion, and alerts the real error
            const callsBeforeMissing = openCalls.length;
            includeSums = false;
            await assert.rejects(() => Updater.downloadAndOpenLatestUpdateMain(), /SHA256SUMS\.txt is missing/);
            alertCalls.length = 0;
            const executedJs = [];
            const fakeContents = {
                isDestroyed: () => false,
                executeJavaScript: async (code) => { executedJs.push(code); return null; },
            };
            await Updater.checkForUpdates(false, fakeContents);
            assert.equal(openCalls.length, callsBeforeMissing, "shell.openPath must never run when SHA256SUMS.txt is missing");
            assert.equal(
                executedJs.some((c) => c.includes("setItem")),
                false,
                "failed download must not mark the update version as skipped",
            );
            const errAlert = alertCalls.find((a) => a.type === "error");
            assert.ok(errAlert, "checkForUpdates must show an error alert when download/verification fails");
            assert.match(errAlert.message, /SHA256SUMS\.txt is missing/);
            assert.doesNotMatch(errAlert.message, /check your internet connection/i);

            // 7. Successful checkForUpdates download marks skippedVersion only after open succeeds
            includeSums = true;
            executedJs.length = 0;
            await Updater.checkForUpdates(false, fakeContents);
            assert.equal(
                executedJs.some((c) => c.includes("setItem") && c.includes("9.9.9")),
                true,
                "successful download/open should record skipped version",
            );
        } finally {
            cleanup();
        }
    });

    test("overlapping downloads never delete each other's active stage-* directory", async () => {
        const payload = Buffer.from("concurrent-installer-bytes");
        const goodHash = createHash("sha256").update(payload).digest("hex");
        const sumsBody = `${goodHash}  Vera-Setup-x64.exe\n`;
        let releaseFirstFetch;
        const firstFetchStarted = new Promise((res) => { releaseFirstFetch = res; });
        let unblockFirst;
        const firstGate = new Promise((res) => { unblockFirst = res; });
        let assetFetches = 0;

        const { Updater, cleanup } = loadUpdater(
            async (url) => {
                const u = String(url);
                if (u.endsWith("/assets/102")) return new Response(sumsBody, { status: 200 });
                if (u.endsWith("/assets/101")) {
                    assetFetches++;
                    if (assetFetches === 1) {
                        releaseFirstFetch();
                        await firstGate;
                    }
                    return new Response(payload, { status: 200 });
                }
                return new Response("not found", { status: 404 });
            },
            async () => "",
        );

        try {
            // Start download 1 (pauses mid-fetch while its stageDir is active)
            const p1 = Updater.downloadVerifiedReleaseAssetMain(
                "https://api.github.com/repos/Oldales/vera/releases/assets/101",
                "Vera-Setup-x64.exe",
                "https://api.github.com/repos/Oldales/vera/releases/assets/102",
            );
            await firstFetchStarted;

            // Start overlapping download 2; even if pruning ran with 0 grace, active dir 1 stays intact
            const path2 = await Updater.downloadVerifiedReleaseAssetMain(
                "https://api.github.com/repos/Oldales/vera/releases/assets/101",
                "Vera-Setup-x64.exe",
                "https://api.github.com/repos/Oldales/vera/releases/assets/102",
            );
            assert.equal(existsSync(path2), true);

            // Unblock download 1 and verify it completes cleanly with its own intact file
            unblockFirst();
            const path1 = await p1;
            assert.equal(existsSync(path1), true);
            assert.notEqual(path1, path2);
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
            const dlMain = makeTrustedWindow(31);
            Downloads.setup(() => dlMain.win);

            const dlAdd = ipcHandlers.get("dxbi-dl-add");
            const dlSettings = ipcHandlers.get("dxbi-dl-settings");
            const dlPickFolder = ipcHandlers.get("dxbi-dl-pick-folder");

            // Untrusted iframe sender is rejected on Downloads IPC
            await assert.rejects(async () => dlAdd(dlMain.iframeEvent, {}), /Untrusted IPC sender/);
            await assert.rejects(async () => dlPickFolder(dlMain.iframeEvent), /Untrusted IPC sender/);

            // SSRF torrent.server rejected
            const badTorrent = dlAdd(dlMain.event, {
                metaId: "tt1234567",
                torrent: { infoHash: "a".repeat(40), server: "http://169.254.169.254:80" },
            });
            assert.equal(badTorrent.ok, false);

            // DL_SETTINGS ignores arbitrary folder change
            const before = await dlSettings(dlMain.event, {});
            const after = await dlSettings(dlMain.event, { folder: "/tmp/attacker-dir", parallel: 3 });
            assert.equal(after.folder, before.folder);
            assert.equal(after.parallel, 3);

            // DL_PICK_FOLDER rejects UNC path
            pickedFolder = "\\\\attacker\\share";
            const afterUnc = await dlPickFolder(dlMain.event);
            assert.equal(afterUnc.folder, before.folder);

            // DL_PICK_FOLDER accepts valid local directory
            const goodDir = join(userData, "custom-dl");
            mkdirSync(goodDir, { recursive: true });
            pickedFolder = goodDir;
            const afterGood = await dlPickFolder(dlMain.event);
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
            hasFrame: true,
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

        // 10. Web/service worker fetches (no details.frame) are allowed when webContentsId is allowed and initiatorOrigin matches appOrigin
        const workerLocal = policy.applyResponseSecurityHeaders({
            webContentsId: 10,
            hasFrame: false,
            initiatorOrigin: appOrigin,
            url: "http://127.0.0.1:11470/settings",
            method: "GET",
            resourceType: "xhr",
            statusCode: 200,
            responseHeaders: {},
        }, policyOpts);
        assert.equal(workerLocal?.responseHeaders["Access-Control-Allow-Origin"]?.[0], appOrigin);
        assert.equal(workerLocal?.responseHeaders["Access-Control-Allow-Private-Network"]?.[0], "true");

        const workerBadWc = policy.applyResponseSecurityHeaders({
            webContentsId: 999,
            hasFrame: false,
            initiatorOrigin: appOrigin,
            url: "http://127.0.0.1:11470/settings",
            method: "GET",
            resourceType: "xhr",
            statusCode: 200,
            responseHeaders: {},
        }, policyOpts);
        assert.equal(workerBadWc, null, "Worker fetch from unknown webContentsId must be rejected");

        const workerBadOrigin = policy.applyResponseSecurityHeaders({
            webContentsId: 10,
            hasFrame: false,
            initiatorOrigin: "https://megaplay.buzz",
            url: "http://127.0.0.1:11470/settings",
            method: "GET",
            resourceType: "xhr",
            statusCode: 200,
            responseHeaders: {},
        }, policyOpts);
        assert.equal(workerBadOrigin, null, "Worker fetch from third-party initiator must be rejected");

        const workerNoOrigin = policy.applyResponseSecurityHeaders({
            webContentsId: 10,
            hasFrame: false,
            url: "http://127.0.0.1:11470/settings",
            method: "GET",
            resourceType: "xhr",
            statusCode: 200,
            responseHeaders: {},
        }, policyOpts);
        assert.equal(workerNoOrigin, null, "Worker fetch without initiatorOrigin must be rejected");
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

        // Mutating/privileged/main-only handlers reject iframe, evil origin, other window, AND MiniPlayer
        for (const ch of ["dxbi-mod-list-themes", "dxbi-mod-save", "dxbi-mod-delete", "dxbi-mod-download", "dxbi-update-download-and-open"]) {
            const handler = ipcHandles.get(ch);
            assert.ok(handler, `Missing handler for ${ch}`);
            for (const badEv of [iframeEvent, evilOriginEvent, otherWinEvent, miniTopEvent]) {
                await assert.rejects(async () => handler(badEv, "a.plugin.js", "plugin", "x"), /Untrusted IPC sender/);
            }
        }

        // Main top frame succeeds on privileged handler
        const updatePath = await ipcHandles.get("dxbi-update-download-and-open")(mainTopEvent);
        assert.equal(updatePath, "/verified/Vera-Setup-x64.exe");

        // MiniPlayer top frame on app origin is allowed for read-only bootstrap channels only;
        // MiniPlayer iframe or untrusted origin is rejected even on bootstrap channels.
        const miniIframeEvent = { sender: miniWebContents, senderFrame: { parent: {}, url: `${appOrigin}/#/player/1` } };
        const miniEvilEvent = { sender: miniWebContents, senderFrame: { parent: null, url: "https://evil.example/" } };
        assert.deepEqual(await ipcHandles.get("dxbi-mod-list-plugins")(miniTopEvent), []);
        assert.equal(await ipcHandles.get("dxbi-mod-get-plugin-content")(miniTopEvent, "dxbi.plugin.js"), "// ok");
        assert.equal(await ipcHandles.get("dxbi-mod-get-theme-content")(miniTopEvent, "dark.theme.css"), null);
        for (const ch of ["dxbi-mod-list-plugins", "dxbi-mod-get-plugin-content", "dxbi-mod-get-theme-content"]) {
            await assert.rejects(async () => ipcHandles.get(ch)(miniIframeEvent, "dxbi.plugin.js"), /Untrusted IPC sender/);
            await assert.rejects(async () => ipcHandles.get(ch)(miniEvilEvent, "dxbi.plugin.js"), /Untrusted IPC sender/);
        }

        // PRELOAD_DESKTOP_BRIDGE accepts MiniPlayer top frame, rejects untrusted senders, and on read failure
        // logs and sets an explicit error payload (never "" and never rethrows inside ipcMain.on).
        const bridgeHandler = ipcOns.get("dxbi-preload-desktop-bridge");
        const miniOkBridgeEv = { ...miniTopEvent, returnValue: undefined };
        bridgeHandler(miniOkBridgeEv);
        assert.equal(miniOkBridgeEv.returnValue, "window.__ok = true;");

        for (const badSender of [iframeEvent, miniIframeEvent, miniEvilEvent, evilOriginEvent]) {
            const badBridgeEv = { ...badSender, returnValue: undefined };
            bridgeHandler(badBridgeEv);
            assert.equal(typeof badBridgeEv.returnValue?.error, "string");
        }

        // Fresh module instance so desktopBridgeCache is empty for failure test
        bridgeReadShouldFail = true;
        const ipcOnsFail = new Map();
        const failCtrl = loadTsModule("src/controllers/preloadBridgeController.ts", {
            electron: {
                ipcMain: {
                    handle() {},
                    on(ch, fn) { ipcOnsFail.set(ch, fn); },
                },
            },
            fs: {
                readFileSync() { throw new Error("ENOENT: missing dxbi-desktop.js"); },
            },
            "../core/ModManager": { default: {} },
            "../core/Properties": { default: { pluginsPath: "/p", themesPath: "/t" } },
            "../core/Updater": { default: {} },
            "../utils/SafeLinks": { openOutside() {} },
            "../utils/logger": {
                getLogger: () => ({
                    info() {},
                    warn() {},
                    error(msg) { errors.push(String(msg)); },
                }),
            },
        });
        failCtrl.setupPreloadBridge({ getMainWindow: () => mainWin, getMiniWindow: () => miniWin, appOrigin });
        const failBridgeEv = { ...mainTopEvent, returnValue: undefined };
        assert.doesNotThrow(() => ipcOnsFail.get("dxbi-preload-desktop-bridge")(failBridgeEv));
        assert.match(String(failBridgeEv.returnValue?.error), /ENOENT: missing dxbi-desktop\.js/);
        assert.notEqual(failBridgeEv.returnValue, "");
        assert.ok(errors.some((m) => m.includes("Failed to read dxbi-desktop.js")));
    });

    test("updaterController enforces sender checks on all 6 update IPC channels", async () => {
        const ipcHandles = new Map();
        const ipcOns = new Map();
        let checkCalls = 0;
        let fetchCalls = 0;
        let downloadCalls = 0;
        let pendingCalls = 0;
        let shownCalls = 0;
        const main = makeTrustedWindow(41);
        const mini = makeTrustedWindow(42);

        const mod = loadTsModule("src/controllers/updaterController.ts", {
            electron: {
                ipcMain: {
                    on(ch, fn) { ipcOns.set(ch, fn); },
                    handle(ch, fn) { ipcHandles.set(ch, fn); },
                },
            },
            "../utils/logger": { default: silentLogger },
            "../core/Updater": {
                default: {
                    checkForUpdates: async () => { checkCalls++; return false; },
                    fetchLatestReleaseMain: async () => { fetchCalls++; return { version: "9.9.9", notes: "", assets: [] }; },
                    downloadVerifiedLatestReleaseMain: async () => { downloadCalls++; return { filePath: "/verified/app.exe" }; },
                },
            },
            "../core/WhatsNew": {
                pendingWhatsNew: () => { pendingCalls++; return { version: "9.9.9", notes: "- New" }; },
                whatsNewShown: () => { shownCalls++; },
            },
        });

        mod.setupUpdater(() => main.win);
        for (const bad of [main.iframeEvent, main.evilOriginEvent, mini.event]) {
            await ipcOns.get("update-check-on-startup")(bad, "true");
            await ipcOns.get("update-check-userrequest")(bad);
            await assert.rejects(async () => ipcHandles.get("dxbi-update-fetch-latest")(bad), /Untrusted IPC sender/);
            await assert.rejects(async () => ipcHandles.get("dxbi-update-download-asset")(bad), /Untrusted IPC sender/);
            await assert.rejects(async () => ipcHandles.get("vera-whats-new-pending")(bad), /Untrusted IPC sender/);
            await assert.rejects(async () => ipcHandles.get("vera-whats-new-shown")(bad), /Untrusted IPC sender/);
        }
        assert.equal(checkCalls, 0);
        assert.equal(fetchCalls, 0);
        assert.equal(downloadCalls, 0);
        assert.equal(pendingCalls, 0);
        assert.equal(shownCalls, 0);

        await ipcOns.get("update-check-on-startup")(main.event, "true");
        await ipcOns.get("update-check-userrequest")(main.event);
        await ipcHandles.get("dxbi-update-fetch-latest")(main.event);
        const dlPath = await ipcHandles.get("dxbi-update-download-asset")(main.event);
        assert.equal(checkCalls, 2);
        assert.equal(fetchCalls, 1);
        assert.equal(downloadCalls, 1);
        assert.equal(dlPath, "/verified/app.exe");
        assert.deepEqual(await ipcHandles.get("vera-whats-new-pending")(main.event), { version: "9.9.9", notes: "- New" });
        await ipcHandles.get("vera-whats-new-shown")(main.event);
        assert.equal(pendingCalls, 1);
        assert.equal(shownCalls, 1);
    });

    test("DiscordPresence enforces sender checks on all 8 DISCORD_* IPC channels", async () => {
        const ipcHandles = new Map();
        const ipcOns = new Map();
        const main = makeTrustedWindow(51);
        const mini = makeTrustedWindow(52);

        const mod = loadTsModule("src/core/DiscordPresence.ts", {
            net: { connect() { return { once(_e, fn) { if (_e === "error") setTimeout(fn, 0); }, destroy() {} }; } },
            electron: {
                ipcMain: {
                    on(ch, fn) { ipcOns.set(ch, fn); },
                    handle(ch, fn) { ipcHandles.set(ch, fn); },
                },
            },
            "@xhayper/discord-rpc": {
                Client: class {},
            },
            "@xhayper/discord-rpc/dist/structures/ClientUser": {
                StatusDisplayType: { STATE: 1 },
            },
            "../utils/logger": { getLogger: () => silentLogger },
        });

        const DiscordPresence = mod.default;
        const calls = [];
        DiscordPresence.available = () => true;
        DiscordPresence.isDiscordRunning = async () => { calls.push("running"); return true; };
        DiscordPresence.start = () => calls.push("start");
        DiscordPresence.stop = () => calls.push("stop");
        DiscordPresence.setPlaying = () => calls.push("playing");
        DiscordPresence.setPaused = () => calls.push("paused");
        DiscordPresence.setExploring = () => calls.push("exploring");
        DiscordPresence.setMainMenu = () => calls.push("menu");

        DiscordPresence.initIPC(() => main.win);

        // Untrusted senders (iframe, evil origin, MiniPlayer) are blocked on every channel
        for (const bad of [main.iframeEvent, main.evilOriginEvent, mini.event]) {
            const availEv = { ...bad, returnValue: undefined };
            ipcOns.get("dxbi-discord-available")(availEv);
            assert.equal(availEv.returnValue, false);
            await assert.rejects(async () => ipcHandles.get("dxbi-discord-running")(bad), /Untrusted IPC sender/);
            ipcOns.get("dxbi-discord-start")(bad);
            ipcOns.get("dxbi-discord-stop")(bad);
            ipcOns.get("dxbi-discord-set-playing")(bad, "Movie", "Watching", 100);
            ipcOns.get("dxbi-discord-set-paused")(bad, "Movie", "Paused");
            ipcOns.get("dxbi-discord-set-exploring")(bad, "Discover");
            ipcOns.get("dxbi-discord-set-main-menu")(bad, "Home");
        }
        assert.deepEqual(calls, [], "No Discord method may run for untrusted senders");

        // Main top frame on app origin succeeds on all 8 channels
        const okAvailEv = { ...main.event, returnValue: undefined };
        ipcOns.get("dxbi-discord-available")(okAvailEv);
        assert.equal(okAvailEv.returnValue, true);
        assert.equal(await ipcHandles.get("dxbi-discord-running")(main.event), true);
        ipcOns.get("dxbi-discord-start")(main.event);
        ipcOns.get("dxbi-discord-stop")(main.event);
        ipcOns.get("dxbi-discord-set-playing")(main.event, "Movie", "Watching", 100);
        ipcOns.get("dxbi-discord-set-paused")(main.event, "Movie", "Paused");
        ipcOns.get("dxbi-discord-set-exploring")(main.event, "Discover");
        ipcOns.get("dxbi-discord-set-main-menu")(main.event, "Home");
        assert.deepEqual(calls, ["running", "start", "stop", "playing", "paused", "exploring", "menu"]);
    });

    test("MiniPlayer enforces top-frame + app-origin checks and privileged controllers reject iframes/MiniPlayer", async () => {
        const main = makeTrustedWindow(61);
        const mini = makeTrustedWindow(62);

        // 1. MiniPlayer IPC rejects iframe and evil-origin senders on MINI_OPEN / MINI_INFO
        const miniHandles = new Map();
        const miniOns = new Map();
        const miniMod = loadTsModule("src/core/MiniPlayer.ts", {
            electron: {
                BrowserWindow: class {
                    constructor() {
                        this.webContents = mini.webContents;
                    }
                    isDestroyed() { return false; }
                    destroy() {}
                    setMenu() {}
                    setAspectRatio() {}
                    setAlwaysOnTop() {}
                    setVisibleOnAllWorkspaces() {}
                    on() {}
                    loadURL() {}
                    getBounds() { return { x: 0, y: 0, width: 1200, height: 800 }; }
                    setPosition() {}
                    setBounds() {}
                    getPosition() { return [0, 0]; }
                },
                ipcMain: {
                    handle(ch, fn) { miniHandles.set(ch, fn); },
                    on(ch, fn) { miniOns.set(ch, fn); },
                },
                screen: {
                    getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
                    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
                },
            },
            "../utils/logger": { getLogger: () => silentLogger },
            "../utils/SafeLinks": { keepOnStremio() {} },
        });
        main.win.getBounds = () => ({ x: 0, y: 0, width: 1200, height: 800 });
        miniMod.default.setup(() => main.win);

        assert.equal(miniHandles.get("dxbi-mini-open")(main.iframeEvent, "#/player/1", 10), false);
        assert.equal(miniHandles.get("dxbi-mini-open")(main.evilOriginEvent, "#/player/1", 10), false);
        assert.equal(miniHandles.get("dxbi-mini-open")(main.event, "#/player/1", 42), true);

        const miniIframeInfo = { ...mini.iframeEvent, returnValue: undefined };
        miniOns.get("dxbi-mini-info")(miniIframeInfo);
        assert.equal(miniIframeInfo.returnValue, null, "MiniPlayer iframe must not get MINI_INFO");
        const miniEvilInfo = { ...mini.evilOriginEvent, returnValue: undefined };
        miniOns.get("dxbi-mini-info")(miniEvilInfo);
        assert.equal(miniEvilInfo.returnValue, null, "MiniPlayer evil origin must not get MINI_INFO");
        const miniTopInfo = { ...mini.event, returnValue: undefined };
        miniOns.get("dxbi-mini-info")(miniTopInfo);
        assert.equal(miniTopInfo.returnValue?.at, 42);

        // 2. Transparency allows MiniPlayer read (GET_TRANSPARENCY_STATUS) but blocks MiniPlayer/iframe writes (SET_TRANSPARENCY)
        const transDir = mkdtempSync(join(tmpdir(), "vera-trans-"));
        const flagFile = join(transDir, "transparency");
        const transHandles = new Map();
        const transOns = new Map();
        const transMod = loadTsModule("src/controllers/transparencyController.ts", {
            electron: {
                ipcMain: {
                    handle(ch, fn) { transHandles.set(ch, fn); },
                    on(ch, fn) { transOns.set(ch, fn); },
                },
            },
            "../utils/logger": { default: silentLogger },
            "../utils/Helpers": { default: { showAlert() {} } },
        });
        try {
            transMod.setupWindowTransparency(flagFile, true, { getMainWindow: () => main.win, getMiniWindow: () => mini.win });
            assert.equal(transHandles.get("get-transparency-status")(mini.event), true);
            await assert.rejects(async () => transHandles.get("get-transparency-status")(mini.iframeEvent), /Untrusted IPC sender/);
            transOns.get("set-transparency")(mini.event, true);
            transOns.get("set-transparency")(main.iframeEvent, true);
            assert.equal(existsSync(flagFile), false, "MiniPlayer and iframes must not write transparency flag");
            transOns.get("set-transparency")(main.event, true);
            assert.equal(existsSync(flagFile), true);
        } finally {
            rmSync(transDir, { recursive: true, force: true });
        }

        // 3. AlertApiController, FolderPicker, gpuController, and DeviceClock reject iframes and MiniPlayer
        const otherHandles = new Map();
        const mockIpc = { ipcMain: { handle(ch, fn) { otherHandles.set(ch, fn); }, on() {} }, BrowserWindow: { fromWebContents: () => null }, dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) }, app: { getPath: () => tmpdir(), commandLine: { getSwitchValue: () => "", appendSwitch() {} } } };
        loadTsModule("src/controllers/api/AlertApiController.ts", {
            electron: mockIpc,
            "../../utils/Helpers": { default: { showAlert: async () => 0 } },
        }).setupPluginAlertAPI(() => main.win);
        loadTsModule("src/core/FolderPicker.ts", { electron: mockIpc }).default.initIPC(() => main.win);
        const gpuDir = mkdtempSync(join(tmpdir(), "vera-gpu-"));
        loadTsModule("src/controllers/gpuController.ts", {
            electron: mockIpc,
            "../utils/logger": { getLogger: () => silentLogger },
        }).gpuController.initIPC(gpuDir, () => main.win);
        loadTsModule("src/core/DeviceClock.ts", {
            electron: mockIpc,
            child_process: { execFile: (_cmd, _args, _opts, cb) => cb(null, "+0000") },
            "../utils/logger": { getLogger: () => silentLogger },
        }).default.initIPC(() => main.win);
        try {
            for (const ch of ["show-alert", "dxbi-pick-folder", "set-gpu-renderer", "get-gpu-renderer", "dxbi-device-utc-offset", "dxbi-mpv-log-tail"]) {
                await assert.rejects(async () => otherHandles.get(ch)(main.iframeEvent, "info", "t", "m", []), /Untrusted IPC sender/);
                await assert.rejects(async () => otherHandles.get(ch)(mini.event, "info", "t", "m", []), /Untrusted IPC sender/);
            }
            assert.equal(await otherHandles.get("dxbi-device-utc-offset")(main.event), 0);
            assert.equal(typeof (await otherHandles.get("dxbi-mpv-log-tail")(main.event)), "string");
        } finally {
            rmSync(gpuDir, { recursive: true, force: true });
        }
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

        // When main returns an error payload on PRELOAD_DESKTOP_BRIDGE, preload throws loudly
        const failSandbox = {
            ...sandbox,
            require(id) {
                if (id === "electron") {
                    return {
                        ...mockElectron,
                        ipcRenderer: {
                            ...mockElectron.ipcRenderer,
                            sendSync(ch) {
                                if (ch === "dxbi-preload-desktop-bridge") return { error: "ENOENT: missing bridge" };
                                return mockElectron.ipcRenderer.sendSync(ch);
                            },
                        },
                    };
                }
                throw new Error(`Disallowed require: ${id}`);
            },
        };
        failSandbox.globalThis = failSandbox;
        assert.throws(
            () => vm.runInNewContext(bundle, failSandbox, { filename: bundlePath }),
            /Failed to load dxbi-desktop\.js: ENOENT: missing bridge/,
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
