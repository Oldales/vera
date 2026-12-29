// The mod list, mpv going away, the downloads' files and the streaming server at quit
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { loadTsModule, makeTrustedWindow, silentLogger } from "./helpers.mjs";

const plain = (v) => JSON.parse(JSON.stringify(v));
const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, what) => { for (let i = 0; i < 200; i++) { if (ok()) return; await settle(20); } assert.fail(`never happened: ${what}`); };
const inTemp = async (fn) => {
    const dir = mkdtempSync(join(tmpdir(), "vera-app-"));
    try { await fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
};
const logger = { getLogger: () => silentLogger };

describe("Community plugins and themes", () => {
    const GOOD = "https://mods.example/good.plugin.js";
    const EVIL = "https://attacker.example/evil.plugin.js";
    const manager = (dir, fetched = []) => loadTsModule("src/core/ModManager.ts", {
        electron: { shell: {} }, "../utils/logger": logger,
        "./Properties": { default: { pluginsPath: join(dir, "plugins"), themesPath: join(dir, "themes") } },
    }, {
        fetch: async (url) => {
            fetched.push(String(url));
            return String(url).endsWith("/registry.json")
                ? new Response(JSON.stringify({ plugins: [{ download: GOOD }, { download: null }, null], themes: [{ download: "https://mods.example/dark.theme.css" }] }))
                : new Response("// a mod");
        },
    }).default;

    test("only what the registry lists is downloaded, as what it's listed as", () => inTemp(async (dir) => {
        const fetched = [];
        const mods = manager(dir, fetched);
        await mods.fetchMods();
        await assert.rejects(() => mods.downloadMod(EVIL, "plugin"), /registry doesn't list/);
        await assert.rejects(() => mods.downloadMod(`${GOOD}?x=1`, "plugin"), /registry doesn't list/);
        assert.equal(fetched.length, 1, "nothing else was asked for");
        assert.equal(existsSync(join(dir, "plugins")), false);
        await mods.downloadMod(GOOD, "plugin");
        await mods.downloadMod("https://mods.example/dark.theme.css", "theme");
        assert.deepEqual(readdirSync(join(dir, "plugins")), ["good.plugin.js"]);
        assert.deepEqual(readdirSync(join(dir, "themes")), ["dark.theme.css"]);
    }));

    test("a list the page got before Vera restarted still installs, and still refuses the rest", () => inTemp(async (dir) => {
        await manager(dir).downloadMod(GOOD, "plugin");
        assert.deepEqual(readdirSync(join(dir, "plugins")), ["good.plugin.js"]);
        await assert.rejects(() => manager(dir).downloadMod(EVIL, "plugin"), /registry doesn't list/);
    }));

    async function browser({ installed = [], download = async () => "", remove = async () => {} } = {}) {
        const calls = [], alerts = [], buttons = [];
        const list = {
            insertAdjacentHTML(_where, html) {
                const attrs = new Map([["data-link", /data-link="([^"]*)"/.exec(html)[1]], ["title", /title="(Install|Uninstall)"/.exec(html)[1]]]);
                const label = { textContent: attrs.get("title") };
                const button = {
                    attrs, label, childNodes: [{}, label], classList: { toggle() {} },
                    getAttribute: (k) => attrs.get(k) ?? null, setAttribute: (k, v) => attrs.set(k, v),
                    addEventListener: (_type, fn) => { button.click = (isTrusted = true) => fn({ isTrusted }); },
                };
                buttons.push(button);
                list.lastElementChild = { querySelector: () => button };
            },
        };
        const { browseMods } = loadTsModule("src/preload/ui/mod/modBrowser.ts", {
            electron: { ipcRenderer: {} }, "../../../utils/logger": logger,
            "../../api/alert": { alertAPI: { showAlert: (...args) => alerts.push(args) } },
            "../../api/modClient": { modClient: {
                fetchMods: async () => ({ plugins: [{ download: GOOD }], themes: [] }),
                listPlugins: async () => installed.map((fileName) => ({ fileName })), listThemes: async () => [],
                downloadMod: (link, type) => { calls.push(["install", link, type]); return download(); },
            } },
            "./modController": { modController: { removeModUI: (name, type) => { calls.push(["remove", name, type]); return remove(); } } },
        }, { document: { querySelector: () => ({ innerHTML: "", addEventListener() {} }), getElementById: (id) => (id === "mods-list" ? list : null), querySelectorAll: () => buttons } });
        await browseMods();
        return { calls, alerts, button: buttons[0] };
    }

    test("a button installs the mod it was made for, whatever the page writes on it, and only for a real click", async () => {
        const b = await browser();
        b.button.attrs.set("data-link", EVIL);
        await b.button.click(false);
        assert.deepEqual(b.calls, []);
        await b.button.click();
        assert.deepEqual(b.calls, [["install", GOOD, "plugin"]]);
        assert.equal(b.button.label.textContent, "Uninstall");
        await b.button.click();
        assert.deepEqual(b.calls[1], ["remove", "good.plugin.js", "plugin"]);
        assert.equal(b.button.label.textContent, "Install");
    });

    test("one that's already installed can be removed", async () => {
        const b = await browser({ installed: ["good.plugin.js"] });
        assert.equal(b.button.label.textContent, "Uninstall");
        await b.button.click();
        assert.deepEqual(b.calls, [["remove", "good.plugin.js", "plugin"]]);
        assert.equal(b.button.label.textContent, "Install");
    });

    test("the button says Uninstall only once the download worked; a failure is shown", async () => {
        let fail;
        const b = await browser({ download: () => new Promise((_, reject) => { fail = reject; }) });
        const click = b.button.click();
        void b.button.click(); // (a second tap while it downloads)
        assert.equal(b.button.label.textContent, "Install");
        fail(new Error("offline"));
        await click;
        assert.equal(b.calls.length, 1);
        assert.equal(b.button.label.textContent, "Install");
        assert.equal(b.alerts.length, 1);
        assert.match(b.alerts[0][1], /Couldn't install/);
    });
});

describe("mpv going away", () => {
    function player(dir, spawn) {
        const sent = [], logged = [], spawned = [];
        const main = makeTrustedWindow(81);
        main.webContents.send = (_ch, raw) => sent.push(JSON.parse(raw).args);
        main.webContents.executeJavaScript = async (code) => { logged.push(code); };
        const mod = loadTsModule("src/core/MpvShell.ts", {
            electron: { app: { getPath: () => dir, getVersion: () => "1", on() {}, isPackaged: false }, BrowserWindow: {}, ipcMain: { on() {}, handle() {} }, nativeImage: {}, screen: {} },
            child_process: { spawn: () => { const p = spawn ? spawn() : Object.assign(new EventEmitter(), { pid: 1, kill() {} }); spawned.push(p); return p; }, execFile() {}, execFileSync() {} },
            net: { connect: () => new EventEmitter() },
            "../utils/logger": logger, "./Maximize": {}, "./MpvSubtitleStyle": { default: class {} }, "./TaskbarPreview": { default: class {} },
        }).default;
        mod.mainWindow = Object.assign(main.win, { getNativeWindowHandle: () => Buffer.alloc(8, 1), destroy() {}, isMinimized: () => false });
        mod.videoWindow = { ...mod.mainWindow, hide() {}, showInactive() {}, destroy() {} };
        mod.followMainWindow = () => {};
        mod.mpvPath = () => "/usr/bin/mpv";
        const play = () => mod.onPageMessage({ type: 6, args: ["mpv-command", ["loadfile", "https://a.example/1"]] });
        return { mod, sent, logged, spawned, play };
    }
    const FAILED = (sent) => {
        assert.equal(sent.length, 2);
        assert.equal(sent[0][0], "mpv-event-ended");
        assert.equal(sent[0][1].reason, "error");
        assert.equal(sent[0][1].error.critical, true, "the web player only shows its error screen for a critical one");
        assert.match(sent[0][1].error.message, /video player/);
        assert.deepEqual(sent[1], ["mpv-prop-change", { name: "path", data: null }]);
    };

    test("a crash during a film ends it with an error, once, and the next film starts mpv again", () => inTemp(async (dir) => {
        const p = player(dir);
        p.play();
        p.mod.onMpvLine('{"event":"start-file"}');
        p.sent.length = 0;
        p.spawned[0].emit("exit", 1);
        FAILED(p.sent);
        assert.equal(p.mod.startedFile, null);
        assert.equal(p.logged.length, 1);
        p.play();
        assert.equal(p.spawned.length, 2);
        p.sent.length = 0;
        p.spawned[0].emit("exit", 1); // (late, from the old one)
        assert.deepEqual(p.sent, []);
    }));

    test("mpv that can't start is an error on the player, never a crash of Vera", () => inTemp(async (dir) => {
        const p = player(dir, () => Object.assign(new EventEmitter(), { pid: undefined, kill() {} }));
        p.play();
        p.spawned[0].emit("error", Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }));
        FAILED(p.sent);

        const thrown = player(dir, () => { throw new Error("spawn UNKNOWN"); });
        thrown.play();
        await settle(5);
        FAILED(thrown.sent);

        const missing = player(dir);
        missing.mod.mpvPath = () => null;
        missing.play();
        await settle(5);
        FAILED(missing.sent);
    }));

    test("no film on, an error from one that runs, and closing Vera: nothing is said", () => inTemp(async (dir) => {
        const idle = player(dir);
        idle.mod.startMpv();
        idle.spawned[0].emit("exit", 0);
        assert.deepEqual(idle.sent, []);

        const running = player(dir);
        running.play();
        running.spawned[0].emit("error", new Error("kill EPERM"));
        assert.deepEqual(running.sent, []);
        assert.ok(running.mod.mpv);
        running.mod.shutdown();
        running.spawned[0].emit("exit", 0);
        assert.deepEqual(running.sent, []);
    }));
});

describe("Downloads: the files", () => {
    function start(dir, { fetch, tools = {}, fsMock = fs, saved = [] } = {}) {
        writeFileSync(join(dir, "downloads.json"), JSON.stringify(saved));
        const requests = [], ipc = new Map();
        const main = makeTrustedWindow(91);
        const mod = loadTsModule("src/core/Downloads.ts", {
            electron: {
                app: { getPath: (n) => (n === "videos" ? join(dir, "videos") : dir) }, BrowserWindow: {}, dialog: {}, shell: {},
                powerSaveBlocker: { start: () => 1, stop() {} }, ipcMain: { handle: (ch, fn) => ipc.set(ch, fn) },
                net: { resolveHost: async () => ({ endpoints: [{ address: "93.184.216.34" }] }), fetch: async (url, init) => { requests.push({ url: String(url), range: init.headers.Range, signal: init.signal }); return fetch(requests.at(-1), requests.length); } },
            },
            fs: fsMock, child_process: { execFile }, util: { promisify },
            http: { createServer: () => ({ listen: (_p, _h, cb) => cb(), address: () => ({ port: 19999 }) }) },
            "../utils/StreamingServer": { default: { getFFprobePath: () => tools.ffprobe || "", getFFmpegPath: () => tools.ffmpeg || "" } },
            "../utils/logger": logger,
        }, { setInterval: () => 0 }).default;
        mod.setup(() => main.win);
        return { mod, requests, action: (...args) => ipc.get("dxbi-dl-action")(main.event, ...args) };
    }
    const entry = (file, over = {}) => ({ id: "t1", type: "movie", metaId: "t1", videoId: "t1", name: "Film", episode: "", season: null, number: null, year: "", filename: "f.mp4", url: "https://cdn.example/f.mp4",
        headers: {}, torrent: { infoHash: "a".repeat(40), fileIdx: 0, sources: [], server: "" }, link: null, file, size: 10, received: 0, state: "queued", error: "", subtitles: [], art: {}, account: null, ...over });
    /** The streaming server's answer (a torrent, so the small file isn't taken for a debrid clip) */
    const part = (bytes, range) => new Response(bytes, { status: range === undefined ? 200 : 206, headers: { "content-type": "video/mp4", "content-length": String(bytes.length), ...(range ? { "content-range": range } : {}) } });
    async function resume(dir, answer) {
        const file = join(dir, "f.mp4");
        writeFileSync(file, "01234");
        const d = start(dir, { fetch: (r) => (r.url.endsWith("/create") ? part("{}") : answer(r)) });
        const e = entry(file);
        const once = () => d.mod.fetchOnce(e, new AbortController());
        return { e, once, file, ranges: () => d.requests.filter((r) => !r.url.endsWith("/create")).map((r) => r.range) };
    }

    test("the video check covers the original link, every redirect and the response filename before saving bytes", () => inTemp(async (dir) => {
        const file = join(dir, "film.mp4");
        const direct = "https://cdn.invalid/film";
        const blocked = "https://cdn.invalid/%2558%2558%2558/film.mp4";
        const d = start(dir, { fetch: (request) => {
            if (request.url === direct) return Response.redirect("https://cdn.invalid/opaque", 302);
            if (request.url.endsWith("/opaque")) return Response.redirect(blocked, 307);
            return new Response("bytes", { headers: { "content-disposition": 'attachment; filename="Film.Pornhub2160p.mp4"' } });
        } });
        const video = entry(file, { torrent: null, veraAdult: "clean", name: "Film", filename: "Film.2160p.mp4" });
        const once = (url, extra = {}) => d.mod.fetchOnce({ ...video, url, ...extra }, new AbortController());
        const refused = (err) => err.fatal && /doesn't match/.test(err.message) && !err.message.includes("cdn");
        await assert.rejects(() => once(blocked), refused);
        await assert.rejects(() => once(blocked, { veraAdultAllowed: true }), refused);
        await assert.rejects(() => once(direct, { veraAdult: "adult", veraAdultAllowed: false }), refused);
        assert.equal(d.requests.length, 0);
        await assert.rejects(() => once(direct), refused);
        assert.deepEqual(d.requests.map((r) => r.url), [direct, "https://cdn.invalid/opaque"]);
        await assert.rejects(() => once(direct + "/file"), refused);
        assert.equal(existsSync(file), false);
    }));

    test("a title's own words and authorized adult downloads still follow clean redirects", () => inTemp(async (dir) => {
        const d = start(dir, { fetch: (request) => request.url.endsWith("/start")
            ? Response.redirect("https://cdn.invalid/XXX/film.mp4", 302)
            : new Response(null, { status: 416 }) });
        const file = join(dir, "film.mp4");
        writeFileSync(file, "0123456789");
        for (const extra of [{ veraAdult: "adult", veraAdultAllowed: true }, { veraAdult: "clean", veraAdultTitle: "Original\nxXx" }]) {
            await d.mod.fetchOnce(entry(file, { ...extra, url: "https://cdn.invalid/start", torrent: null }), new AbortController());
        }
        assert.equal(d.requests.length, 4);
    }));

    test("torrent selection checks the server's filename and path even with a clean addon hint", () => inTemp(async (dir) => {
        const d = start(dir, { fetch: () => Response.json({ files: [{ name: "Film.mp4", path: ["XXX", "Film.mp4"], length: 100 }] }) });
        for (const fileIdx of [null, 0]) {
            const e = entry(join(dir, "film.mp4"), { veraAdult: "clean" });
            e.torrent.fileIdx = fileIdx;
            await assert.rejects(() => d.mod.fetchOnce(e, new AbortController()), /doesn't match/);
        }
        assert.deepEqual(d.requests.map((r) => r.url.endsWith("/create")), [true, true]);
    }));

    test("a resumed download adds only the part it asked for", () => inTemp(async (dir) => {
        const right = await resume(dir, () => part("56789", "bytes 5-9/10"));
        await right.once();
        assert.equal(readFileSync(right.file, "utf8"), "0123456789");
        assert.deepEqual(right.ranges(), ["bytes=5-"]);

        const whole = await resume(dir, () => part("0123456789", "bytes 0-9/10"));
        await whole.once();
        assert.equal(readFileSync(whole.file, "utf8"), "0123456789");
        assert.equal(whole.e.received, 10);

        for (const wrong of ["bytes 3-9/10", "bytes 7-9/10", ""]) {
            const r = await resume(dir, (q) => (q.range ? part("3456789", wrong) : part("0123456789")));
            await assert.rejects(r.once, /wrong part/, wrong);
            await r.once();
            assert.equal(readFileSync(r.file, "utf8"), "0123456789", wrong);
            assert.deepEqual(r.ranges(), ["bytes=5-", undefined], wrong);
        }
    }));

    test("a full or closed disk is said at once, not tried again as a dropped connection", () => inTemp(async (dir) => {
        for (const [code, says] of [["ENOSPC", /disk is full/], ["EACCES", /isn't allowed/], ["EPERM", /isn't allowed/]]) {
            const refuse = async () => { throw Object.assign(new Error(code), { code }); };
            const d = start(dir, { fetch: () => part("0123456789"), fsMock: { ...fs, promises: { ...fs.promises, open: async () => ({ write: refuse, close: async () => {} }) } } });
            const e = entry("");
            await d.mod.run(e);
            assert.equal(e.state, "failed");
            assert.match(e.error, says);
            assert.equal(d.requests.filter((r) => !r.url.endsWith("/create")).length, 1);
        }
    }));

    /** A program that writes down its process id and what it was given, then never ends */
    const tool = (dir, name, body) => { const file = join(dir, name); writeFileSync(file, `#!/bin/sh\n${body}\n`); chmodSync(file, 0o755); return file; };
    const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

    test("removing one while its subtitles are copied out stops that first, and leaves no file", { skip: process.platform === "win32" }, () => inTemp(async (dir) => {
        const tools = {
            ffprobe: tool(dir, "ffprobe", `echo '{"streams":[{"index":2,"codec_name":"subrip","tags":{"language":"eng"}},{"index":3,"codec_name":"subrip","tags":{"language":"fre"}}]}'`),
            ffmpeg: tool(dir, "ffmpeg", `for out; do :; done; echo half > "$out"; echo $$ > "${dir}/pid"; exec sleep 30`),
        };
        const d = start(dir, { fetch: () => part("0123456789"), tools });
        const e = entry("");
        d.mod.entries.push(e);
        d.mod.pump();
        const pid = join(dir, "pid");
        await until(() => existsSync(pid) && readFileSync(pid, "utf8").trim(), "ffmpeg started");
        assert.equal(d.action("remove", "t1"), true);
        await until(() => !existsSync(join(dir, "videos", "dx.bi", "Film")), "its folder is gone");
        assert.equal(alive(Number(readFileSync(pid, "utf8"))), false);
        assert.equal(d.mod.running.size, 0);
    }));

    test("removing one waits for a slow writer, however long it takes", () => inTemp(async (dir) => {
        let release;
        const slow = new Promise((r) => { release = r; });
        const d = start(dir, {
            fetch: () => part("0123456789"),
            fsMock: { ...fs, promises: { ...fs.promises, open: async (file, mode) => { const h = await fs.promises.open(file, mode); return { write: async (v) => { await slow; return h.write(v); }, close: () => h.close() }; } } },
        });
        d.mod.entries.push(entry(""));
        d.mod.pump();
        const file = join(dir, "videos", "dx.bi", "Film", "Film.mp4");
        await until(() => existsSync(file), "the file is open");
        d.action("remove", "t1");
        await settle(450);
        assert.equal(existsSync(file), true, "still being written");
        release();
        await until(() => !existsSync(file), "deleted once let go");
        assert.equal(d.mod.list().length, 0);
    }));

    test("removing one that waits to try again doesn't wait with it", () => inTemp(async (dir) => {
        mkdirSync(join(dir, "old"));
        const file = join(dir, "old", "f.mp4");
        writeFileSync(file, "01234");
        const d = start(dir, { fetch: () => { throw new Error("offline"); } });
        const e = entry(file);
        d.mod.entries.push(e);
        d.mod.pump();
        await until(() => /trying again/.test(e.error), "waiting to try again");
        d.action("remove", "t1");
        await settle(100);
        assert.equal(existsSync(file), false);
    }));
});

describe("The streaming server when Vera closes", () => {
    function server(dir, platform, execFileSync = () => {}) {
        mkdirSync(join(dir, "streamingserver"), { recursive: true });
        writeFileSync(join(dir, "streamingserver", "server.js"), "");
        const kills = [], children = [], tools = [];
        const proc = Object.assign(new EventEmitter(), { platform, arch: "x64", env: {} });
        const mod = loadTsModule("src/utils/StreamingServer.ts", {
            child_process: {
                fork: () => { const c = Object.assign(new EventEmitter(), { pid: 4321, kill: (s) => { kills.push(s); return true; } }); children.push(c); return c; },
                execFileSync: (file, args, options) => { tools.push({ file, args: plain(args), options }); return execFileSync(); },
            },
            https: { default: {} }, electron: { shell: {} }, "../core/Properties": { default: { enhancedPath: dir } }, "./logger": logger,
        }, { process: proc }).default;
        return { mod, kills, children, tools, proc };
    }
    const BINS = { ffmpeg: "/x/ffmpeg", ffprobe: "/x/ffprobe" };

    test("on Windows it's ended with everything it started, without waiting long", () => inTemp(async (dir) => {
        const s = server(dir, "win32");
        s.mod.start(BINS);
        await settle();
        s.mod.stop();
        s.mod.stop();
        assert.equal(s.tools.length, 1);
        assert.match(s.tools[0].file, /System32\\taskkill\.exe$/);
        assert.deepEqual(s.tools[0].args, ["/PID", "4321", "/T", "/F"]);
        assert.ok(s.tools[0].options.timeout <= 3000);

        const stuck = server(dir, "win32", () => { throw new Error("ETIMEDOUT"); });
        stuck.mod.start(BINS);
        await settle();
        stuck.mod.stop();
        assert.deepEqual(stuck.kills, ["SIGINT"]);
    }));

    test("elsewhere it's asked to stop, and one that doesn't is ended with Vera", () => inTemp(async (dir) => {
        const s = server(dir, "linux");
        s.mod.start(BINS);
        await settle();
        s.mod.stop();
        assert.deepEqual(s.kills, ["SIGINT"]);
        s.proc.emit("exit");
        assert.deepEqual(s.kills, ["SIGINT", "SIGKILL"]);
    }));

    test("one that can't start doesn't take Vera down, and none starts once Vera is closing", () => inTemp(async (dir) => {
        const s = server(dir, "linux");
        s.mod.start(BINS);
        await settle();
        s.children[0].emit("error", new Error("spawn ENOENT"));
        s.children[0].emit("exit", 1);
        s.mod.stop();
        assert.deepEqual(s.kills, []);
        s.mod.start(BINS);
        await settle();
        assert.equal(s.children.length, 1);
    }));

    test("Vera stops it before it quits", () => {
        const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
        assert.match(main, /app\.on\("before-quit", \(\) => \{[^}]*StreamingServer\.stop\(\);/);
    });
});
