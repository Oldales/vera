// Step 0.1 desktop updater fallback tests:
// Verifies HTTP 401/403 -> unauthenticated fallback for both Updater.ts (portable)
// and AutoUpdate.ts (electron-updater installer, including wrapped/nested errors).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import * as esbuild from "esbuild";
import { buildRoot } from "../repo.mjs";

const plain = (x) => JSON.parse(JSON.stringify(x));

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

function loadModule(relPath, mocks, globals = {}) {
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
        queueMicrotask,
        setTimeout,
        clearTimeout,
        process,
        ...globals,
    };
    vm.runInNewContext(code, sandbox, { filename: absPath });
    return mod.exports;
}

describe("Desktop AutoUpdate.ts 401/403 public GitHub fallback", () => {
    const ipcSenderMod = loadModule("app/src/utils/IpcSender.ts", {
        "../constants": { URLS: { STREMIO_WEB: "https://vera-web-cxg.pages.dev/" } },
    });
    const makeTrustedMain = () => {
        const wc = { id: 1, executeJavaScript: async () => {} };
        const win = { isDestroyed: () => false, webContents: wc };
        const event = { sender: wc, senderFrame: { parent: null, url: "https://vera-web-cxg.pages.dev/" } };
        return { win, event };
    };

    test("isAuthFailureError detects top-level, nested, and wrapped electron-updater 401/403 errors", async () => {
        const fsMod = await import("node:fs");
        const mod = loadModule("app/src/core/AutoUpdate.ts", {
            electron: { app: { isPackaged: false }, dialog: {}, ipcMain: { on() {}, handle() {} } },
            "electron-updater": { autoUpdater: new EventEmitter() },
            fs: fsMod,
            path: { join },
            "../constants": { IPC_CHANNELS: {} },
            "../utils/IpcSender": ipcSenderMod,
            "../utils/logger": { getLogger: () => ({ info() {}, warn() {}, error() {} }) },
        });

        // Direct HttpError-style statusCode
        assert.equal(mod.isAuthFailureError(Object.assign(new Error("Unauthorized"), { statusCode: 401 })), true);
        assert.equal(mod.isAuthFailureError(Object.assign(new Error("Forbidden"), { statusCode: 403 })), true);

        // Wrapped electron-updater PrivateGitHubProvider error (no top-level statusCode!)
        const wrapped401 = Object.assign(
            new Error('Unable to find latest version on GitHub (https://api.github.com/repos/Oldales/vera/releases/latest), please ensure a production release exists: HttpError: 401 {"message":"Bad credentials"}'),
            { code: "ERR_UPDATER_LATEST_VERSION_NOT_FOUND" },
        );
        assert.equal(mod.isAuthFailureError(wrapped401), true);

        const wrapped403 = Object.assign(
            new Error("Unable to find latest version on GitHub: HttpError: 403 Forbidden"),
            { code: "ERR_UPDATER_LATEST_VERSION_NOT_FOUND" },
        );
        assert.equal(mod.isAuthFailureError(wrapped403), true);

        // Nested cause / response / error objects
        assert.equal(mod.isAuthFailureError(new Error("Update failed", { cause: { statusCode: 401 } })), true);
        assert.equal(mod.isAuthFailureError({ response: { status: 403 } }), true);
        assert.equal(mod.isAuthFailureError({ error: { statusCode: "401" } }), true);
        assert.equal(mod.isAuthFailureError(new Error("generic"), "Cannot check for updates: HttpError: 401"), true);

        // Non-auth errors must NOT trigger auth fallback
        assert.equal(mod.isAuthFailureError(Object.assign(new Error("HttpError: 404 Not Found"), { statusCode: 404 })), false);
        assert.equal(mod.isAuthFailureError(Object.assign(new Error("HttpError: 500 Internal Server Error"), { statusCode: 500 })), false);
        assert.equal(mod.isAuthFailureError(new Error("net::ERR_INTERNET_DISCONNECTED")), false);
        assert.equal(mod.isAuthFailureError(new Error("Connection refused on port 4010")), false);

        // Cyclic error graph does not hang
        const cyclic = { message: "network timeout" };
        cyclic.cause = cyclic;
        assert.equal(mod.isAuthFailureError(cyclic), false);
    });

    test("reconfigures public GitHub feed and retries once on wrapped 401 auth failure", async () => {
        const fsMod = await import("node:fs");
        const userDataDir = mkdtempSync(join(tmpdir(), "vera-autoupdate-retry-"));
        writeFileSync(join(userDataDir, "vera-update-token"), "revoked-token", "utf8");

        const feedCalls = [];
        const dialogs = [];
        const logs = [];
        const ipcHandlers = new Map();
        let checkCount = 0;

        const autoUpdater = Object.assign(new EventEmitter(), {
            logger: null,
            autoDownload: false,
            autoInstallOnAppQuit: false,
            disableDifferentialDownload: false,
            setFeedURL(cfg) { feedCalls.push(cfg); },
            async checkForUpdates() {
                checkCount += 1;
                if (checkCount === 1) {
                    const wrapped = Object.assign(
                        new Error('Unable to find latest version on GitHub (https://api.github.com/repos/Oldales/vera/releases/latest): HttpError: 401 {"message":"Bad credentials"}'),
                        { code: "ERR_UPDATER_LATEST_VERSION_NOT_FOUND" },
                    );
                    autoUpdater.emit("error", wrapped, `Cannot check for updates: ${wrapped.message}`);
                    throw wrapped;
                }
                autoUpdater.emit("update-available", { version: "2.38.700" });
                return { isUpdateAvailable: true };
            },
            quitAndInstall() {},
        });

        try {
            const mod = loadModule("app/src/core/AutoUpdate.ts", {
                electron: {
                    app: { isPackaged: true, getPath: () => userDataDir, getVersion: () => "2.38.609" },
                    dialog: { async showMessageBox(...args) { dialogs.push(args[args.length - 1]); return { response: 1 }; } },
                    ipcMain: { on(ch, fn) { ipcHandlers.set(ch, fn); }, handle() {} },
                },
                "electron-updater": { autoUpdater },
                fs: fsMod,
                path: { join },
                "../constants": { IPC_CHANNELS: { AUTO_UPDATE_AVAILABLE: "avail", AUTO_UPDATE_CHECK: "check" } },
                "../utils/IpcSender": ipcSenderMod,
                "../utils/logger": { getLogger: () => ({ info: (m) => logs.push(["info", m]), warn: (m) => logs.push(["warn", m]), error: (m) => logs.push(["error", m]) }) },
            }, {
                process: { ...process, platform: "linux", env: { ...process.env, APPIMAGE: "/tmp/Vera.AppImage" } },
            });

            const { win, event } = makeTrustedMain();
            mod.setupAutoUpdate(() => win);
            assert.deepEqual(plain(feedCalls), [{ provider: "github", owner: "Oldales", repo: "vera", private: true, token: "revoked-token" }]);

            // User triggers manual update check
            ipcHandlers.get("check")(event, true);
            await new Promise((r) => setTimeout(r, 20));

            assert.equal(checkCount, 2, "must retry checkForUpdates once after switching to public feed");
            assert.deepEqual(plain(feedCalls), [
                { provider: "github", owner: "Oldales", repo: "vera", private: true, token: "revoked-token" },
                { provider: "github", owner: "Oldales", repo: "vera", private: false },
            ]);
            assert.equal("token" in feedCalls[1], false, "public feed must not include token");
            assert.equal(dialogs.length, 1, "no premature error dialog during fallback");
            assert.equal(dialogs[0].title, "Update found", "askedByViewer is preserved for the retried check");
        } finally {
            rmSync(userDataDir, { recursive: true, force: true });
        }
    });

    test("does not loop infinitely if the public fallback retry also fails with 403", async () => {
        const fsMod = await import("node:fs");
        const userDataDir = mkdtempSync(join(tmpdir(), "vera-autoupdate-loop-"));
        writeFileSync(join(userDataDir, "vera-update-token"), "revoked-token", "utf8");

        const feedCalls = [];
        const dialogs = [];
        const ipcHandlers = new Map();
        let checkCount = 0;

        const autoUpdater = Object.assign(new EventEmitter(), {
            logger: null,
            autoDownload: false,
            autoInstallOnAppQuit: false,
            disableDifferentialDownload: false,
            setFeedURL(cfg) { feedCalls.push(cfg); },
            async checkForUpdates() {
                checkCount += 1;
                const err = Object.assign(new Error("HttpError: 403 Forbidden"), { statusCode: 403 });
                autoUpdater.emit("error", err, err.message);
                throw err;
            },
            quitAndInstall() {},
        });

        try {
            const mod = loadModule("app/src/core/AutoUpdate.ts", {
                electron: {
                    app: { isPackaged: true, getPath: () => userDataDir, getVersion: () => "2.38.609" },
                    dialog: { async showMessageBox(...args) { dialogs.push(args[args.length - 1]); return { response: 0 }; } },
                    ipcMain: { on(ch, fn) { ipcHandlers.set(ch, fn); }, handle() {} },
                },
                "electron-updater": { autoUpdater },
                fs: fsMod,
                path: { join },
                "../constants": { IPC_CHANNELS: { AUTO_UPDATE_AVAILABLE: "avail", AUTO_UPDATE_CHECK: "check" } },
                "../utils/IpcSender": ipcSenderMod,
                "../utils/logger": { getLogger: () => ({ info() {}, warn() {}, error() {} }) },
            }, {
                process: { ...process, platform: "linux", env: { ...process.env, APPIMAGE: "/tmp/Vera.AppImage" } },
            });

            const { win, event } = makeTrustedMain();
            mod.setupAutoUpdate(() => win);
            ipcHandlers.get("check")(event, true);
            await new Promise((r) => setTimeout(r, 20));

            assert.equal(checkCount, 2, "must try private once and public once, never loop");
            assert.equal(feedCalls.length, 2);
            assert.equal(dialogs.length, 1, "reports error once after public retry fails");
            assert.equal(dialogs[0].title, "Update check failed");
        } finally {
            rmSync(userDataDir, { recursive: true, force: true });
        }
    });
});

describe("Desktop Updater.ts 401/403 unauthenticated fallback", () => {
    async function loadUpdater({ token, fetchImpl, homeDir }) {
        const fsMod = await import("node:fs");
        const pathMod = await import("node:path");
        const userDataDir = mkdtempSync(join(tmpdir(), "vera-updater-ud-"));
        if (token) writeFileSync(join(userDataDir, "vera-update-token"), token, "utf8");

        const mod = loadModule("app/src/core/Updater.ts", {
            os: { homedir: () => homeDir },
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

    test("fetchLatestReleaseMain retries once unauthenticated on 401 and 403", async () => {
        for (const status of [401, 403]) {
            const seenAuth = [];
            const { Updater, cleanup } = await loadUpdater({
                token: "revoked-token",
                homeDir: tmpdir(),
                fetchImpl: async (_url, init) => {
                    seenAuth.push(init?.headers?.Authorization ?? null);
                    if (init?.headers?.Authorization) {
                        return new Response(JSON.stringify({ message: "Bad credentials" }), { status });
                    }
                    return new Response(JSON.stringify({
                        tag_name: "v2.38.700",
                        body: "Release notes",
                        assets: [{ name: "Vera-Setup-x64.exe", url: "https://api.github.com/repos/Oldales/vera/releases/assets/99", browser_download_url: "https://github.com/Oldales/vera/releases/download/v2.38.700/Vera-Setup-x64.exe" }],
                    }), { status: 200 });
                },
            });
            try {
                const rel = await Updater.fetchLatestReleaseMain();
                assert.equal(rel.version, "2.38.700");
                assert.equal(rel.assets.length, 1);
                assert.deepEqual(seenAuth, ["Bearer revoked-token", null]);
            } finally {
                cleanup();
            }
        }
    });

    test("fetchLatestReleaseMain does not retry when no token is configured", async () => {
        let calls = 0;
        const { Updater, cleanup } = await loadUpdater({
            token: "",
            homeDir: tmpdir(),
            fetchImpl: async () => {
                calls += 1;
                return new Response("Forbidden", { status: 403 });
            },
        });
        try {
            await assert.rejects(() => Updater.fetchLatestReleaseMain(), /HTTP 403/);
            assert.equal(calls, 1);
        } finally {
            cleanup();
        }
    });

    test("downloadReleaseAssetMain retries once unauthenticated on 401/403 and follows CDN redirect", async () => {
        for (const status of [401, 403]) {
            const homeDir = mkdtempSync(join(tmpdir(), "vera-updater-home-"));
            mkdirSync(join(homeDir, "Downloads"), { recursive: true });
            const calls = [];
            const { Updater, cleanup } = await loadUpdater({
                token: "revoked-token",
                homeDir,
                fetchImpl: async (url, init) => {
                    calls.push({ url: String(url), auth: init?.headers?.Authorization ?? null });
                    if (String(url).startsWith("https://api.github.com/")) {
                        if (init?.headers?.Authorization) {
                            return new Response("Unauthorized", { status });
                        }
                        return new Response(null, {
                            status: 302,
                            headers: { location: "https://objects.githubusercontent.com/release/Vera-Setup-x64.exe" },
                        });
                    }
                    return new Response(`installer-bytes-${status}`, { status: 200 });
                },
            });
            try {
                const saved = await Updater.downloadReleaseAssetMain(
                    "https://api.github.com/repos/Oldales/vera/releases/assets/99",
                    "Vera-Setup-x64.exe",
                );
                assert.equal(saved.endsWith("/Vera-Setup-x64.exe") || saved.endsWith("\\Vera-Setup-x64.exe"), true);
                assert.equal(saved.includes("updates"), true, "asset must be staged in app-private updates folder");
                assert.equal(saved.includes(homeDir), false, "asset must not be written to ~/Downloads");
                assert.equal(readFileSync(saved, "utf8"), `installer-bytes-${status}`);
                assert.deepEqual(calls, [
                    { url: "https://api.github.com/repos/Oldales/vera/releases/assets/99", auth: "Bearer revoked-token" },
                    { url: "https://api.github.com/repos/Oldales/vera/releases/assets/99", auth: null },
                    { url: "https://objects.githubusercontent.com/release/Vera-Setup-x64.exe", auth: null },
                ]);
            } finally {
                cleanup();
                rmSync(homeDir, { recursive: true, force: true });
            }
        }
    });
});
