import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import fs, { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, win32 } from "node:path";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import { crc32 } from "node:zlib";
import { appRoot, loadTsModule, makeTrustedWindow, silentLogger, VERA_ORIGIN } from "./helpers.mjs";

const read = (rel) => readFileSync(join(appRoot, rel), "utf8");
const plain = (v) => JSON.parse(JSON.stringify(v));
const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms));
// (a busy computer needs longer than one settle: waits until no download is under way, then for what follows it)
const downloaded = async (d) => {
    for (let i = 0; i < 100 && d.call("list").some((e) => e.state === "downloading" || e.state === "queued"); i++) await settle();
    await settle();
};
const inTemp = async (fn) => {
    const dir = mkdtempSync(join(tmpdir(), "vera-sec-"));
    try { await fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
};
/** Whether a program is on this computer (the archive tests run the real ones) */
const have = (program, ...args) => { try { execFileSync(program, args, { stdio: "ignore" }); return true; } catch { return false; } };
const POSIX = process.platform !== "win32";
const skipUnless = (ok, why) => (ok ? {} : { skip: why });

// The two sound modes as dxbi.plugin.js sends them (MPV_SOUND)
const DIALOGUE = "lavfi=[lowshelf=f=200:g=-3,equalizer=f=2500:t=q:w=1:g=5,acompressor=threshold=-26dB:ratio=3:makeup=1.4]";
const NIGHT = "lavfi=[lowshelf=f=200:g=-6,equalizer=f=2500:t=q:w=1:g=4,acompressor=threshold=-42dB:ratio=8:makeup=2.4,alimiter=limit=0.95]";

describe("mpv filters: only named, harmless ones", () => {
    const policy = loadTsModule("src/utils/MpvPolicy.ts");
    const BAD_CHAINS = [
        "movie=/etc/passwd", "amovie=x", "metadata=print:file=x", "ametadata=mode=print", "sendcmd=f=x", "asendcmd=c=x", "zmq", "azmq=x",
        "lavfi", "lavfi=x", "lavfi=graph=movie", "lavfi=[movie=x]", "lavfi=[amovie=x[a];[a]volume=1]", "lavfi=[lowshelf=f=200,movie=x]",
        "lavfi=[volume=1];movie=x", "lavfi=[lavfi=[movie=x]]", "lavfi-movie=x", "lavfi-bridge=graph=[movie=x]", "graph=x",
        "volume=1,movie=x", " movie=x", "@a:movie=x", "@a:volume=1", "!movie=x", "volume=file=x", "volume=1:textfile=x", "volume=%5%movie",
        "volume='1',movie=x", "volume=1\\,movie=x", "subtitles=x", "ass=x", "drawtext=textfile=x", "lut3d=file=x", "vapoursynth=x", "rubberband", "VOLUME=1",
        "arnndn=m=/x", "ladspa=file=x", "volume=/etc/passwd", "volume=1\nmovie=x",
        [{ name: "lavfi", params: { graph: "movie=x" } }], [{ name: "volume", params: {} }], ["volume=1"], { name: "movie" }, [["movie=x"]], null, undefined, 1, true,
    ];

    test("every way in refuses them", () => {
        for (const chain of BAD_CHAINS) {
            const label = JSON.stringify(chain) ?? "undefined";
            for (const prop of ["af", "vf"]) {
                assert.equal(policy.validateMpvSetProp(prop, chain), null, `set ${prop} ${label}`);
                if (chain === undefined) continue;
                for (const op of ["set", "add", "append", "pre", "toggle", "remove"]) {
                    assert.equal(policy.validateMpvCommand(["change-list", prop, op, chain]), null, `change-list ${prop} ${op} ${label}`);
                    assert.equal(policy.validateMpvCommand([prop, op, chain]), null, `${prop} ${op} ${label}`);
                }
                assert.equal(policy.validateMpvCommand([prop, chain]), null, `${prop} ${label}`);
            }
        }
    });

    test("Vera's sound modes, plain chains and clearing still work", () => {
        for (const chain of [DIALOGUE, NIGHT, "", "volume=1.5", "yadif", "crop=1920:800:0:140,hflip", "lowshelf=f=200:g=-3,alimiter=limit=0.95"]) {
            assert.deepEqual(plain(policy.validateMpvSetProp("af", chain)), { name: "af", value: chain });
            assert.ok(policy.validateMpvCommand(["change-list", "af", "add", chain]), chain);
            assert.ok(policy.validateMpvCommand(["af", "set", chain]), chain);
        }
        assert.ok(policy.validateMpvCommand(["change-list", "af", "clr", ""]));
        // what the plugin really sends today
        const sent = /const MPV_SOUND = \{([\s\S]*?)\n\s*\};/.exec(readFileSync(join(appRoot, "../dxbi.plugin.js"), "utf8"));
        assert.ok(sent, "MPV_SOUND is in the plugin");
        const chains = [...sent[1].matchAll(/lavfi=\[[^\]]*\]/g)].map((m) => m[0]);
        assert.deepEqual(chains, [DIALOGUE, NIGHT]);
    });

    test("change-list, cycle and the other commands take only the arguments they need", () => {
        for (const bad of [
            ["change-list", "af", "add"].concat("volume=1", "movie=x"), ["change-list", "sub-font", "evil", "x"], ["change-list", "http-header-fields", "append", ["x"]],
            ["cycle", "af"], ["cycle", "vf", "up"], ["cycle", "pause", "evil"], ["cycle", "pause", "up", "x"],
            ["show-text", { a: 1 }], ["seek", [10]], ["script-message", "x"], ["keypress", "x"], ["keydown", "x"], ["keyup"],
            ["af", "volume=1", "movie=x"],
        ]) assert.equal(policy.validateMpvCommand(bad), null, JSON.stringify(bad));
        for (const good of [["cycle", "sid"], ["cycle", "volume", "up"], ["cycle", "volume", -5], ["change-list", "http-header-fields", "append", "Referer: https://a.example/"], ["seek", 10, "absolute+exact"], ["stop"]]) {
            assert.ok(policy.validateMpvCommand(good), JSON.stringify(good));
        }
        assert.equal(policy.validateMpvObserveProp("clipboard/text"), null);
        assert.equal(policy.validateMpvObserveProp("clipboard"), null);
        assert.equal(policy.validateMpvObserveProp("time-pos"), "time-pos");
        assert.equal(policy.validateMpvObserveProp("track-list/0/id"), "track-list/0/id");
    });
});

describe("Links", () => {
    const web = loadTsModule("src/utils/WebSecurity.ts");

    test("mpv opens web links only, never a file or a share", () => {
        for (const bad of [
            "file:///tmp/video.mkv", "file:///C:/Users/me/My%20Videos/a.mkv", "file:///home/me/Film (2024)/a.mkv",
            "file://evil/share/a.mkv", "file://evil.example/a.mkv", "file://127.0.0.1/c$/a.mkv", "file:////evil/share/a.mkv", "file://///evil/share", "file:\\\\evil\\share",
            "file:///\\evil\\share", "file:/evil", "file:evil", "file:///%2Fevil/share", "file:///%5C%5Cevil/share", "file:///.//evil/share", "file:///a/..//evil/share",
            "file:///%2e//evil/share", "file:///%3F%3F/UNC/evil/share", "\\\\evil\\share\\a.mkv", "//evil/share", "FILE://evil/a", " file://evil/a", "file://localhost/tmp/a.mkv",
        ]) assert.equal(web.isSafeMediaUrl(bad), false, bad);
        for (const good of ["https://a.example/x?y=1#z", "http://127.0.0.1:11470/a/0", "http://localhost:11470/a/0", "http://[::1]:11470/a", "http://192.168.1.20:8096/a.mkv", "HTTPS://a.example"]) {
            assert.equal(web.isSafeMediaUrl(good), true, good);
        }
    });

    test("logs keep a stream's host and nothing else", () => {
        assert.equal(web.urlForLog("https://user:pw@debrid.example:8443/dl/KEY/film.mkv?token=abc#t"), "https://debrid.example:8443");
        assert.equal(web.urlForLog("nonsense KEY"), "(not a link)");
        for (const rel of ["src/preload/ui/externalPlayerInterceptor.ts", "src/controllers/externalPlayerController.ts"]) {
            for (const line of read(rel).split("\n").filter((l) => /logger\.\w+\(/.test(l))) {
                assert.doesNotMatch(line.replace(/urlForLog\(streamUrl\)/g, ""), /streamUrl/, `${rel}: ${line.trim()}`);
            }
        }
    });
});

describe("Toast", () => {
    test("title and message are text, never HTML or placeholders", async () => {
        const { getToastTemplate } = loadTsModule("src/components/toast/toast.ts");
        const html = await getToastTemplate("t1", `<img src=x onerror="a()">`, `it's & <b>{{ title }}</b> $& $1`, "success");
        assert.doesNotMatch(html, /<img src=x|<b>/);
        assert.ok(html.includes("&lt;img src=x onerror=&quot;a()&quot;&gt;"));
        assert.ok(html.includes("it&#39;s &amp; &lt;b&gt;{{ title }}&lt;/b&gt; $&amp; $1"));
    });
});

describe("Browser permissions", () => {
    const { isPermissionAllowed, installPermissionPolicy, VERA_APP_ORIGIN } = loadTsModule("src/core/WebSecurityPolicy.ts");
    const options = { isAllowedWebContents: (id) => id === 1 };
    const ask = (permission, over = {}) => isPermissionAllowed({ permission, webContentsId: 1, requestingUrl: `${VERA_APP_ORIGIN}/`, ...over }, options);

    test("only what Vera uses is allowed, and only where it's used", () => {
        assert.equal(VERA_APP_ORIGIN, VERA_ORIGIN);
        for (const p of ["media", "geolocation", "notifications", "midi", "midiSysex", "pointerLock", "keyboardLock", "openExternal", "clipboard-read", "display-capture",
            "window-management", "idle-detection", "speaker-selection", "storage-access", "top-level-storage-access", "fileSystem", "usb", "hid", "serial", "bluetooth", "unknown", ""]) {
            assert.equal(ask(p), false, p);
        }
        const trailer = { requestingUrl: "https://www.youtube-nocookie.com/embed/x" };
        for (const p of ["fullscreen", "mediaKeySystem"]) {
            assert.equal(ask(p), true, p);
            assert.equal(ask(p, trailer), true, `${p} in a trailer`);
            assert.equal(ask(p, { webContentsId: 2 }), false, `${p} in another window`);
        }
        for (const p of ["clipboard-sanitized-write", "automatic-fullscreen", "local-network", "local-network-access", "loopback-network"]) {
            assert.equal(ask(p), true, p);
            assert.equal(ask(p, trailer), false, `${p} in a trailer`);
            assert.equal(ask(p, { requestingUrl: undefined }), false, `${p} from nowhere`);
            assert.equal(ask(p, { webContentsId: 2 }), false, `${p} in another window`);
        }
    });

    test("both handlers and the device one are installed", () => {
        const h = {};
        installPermissionPolicy({ setPermissionCheckHandler: (f) => { h.check = f; }, setPermissionRequestHandler: (f) => { h.request = f; }, setDevicePermissionHandler: (f) => { h.device = f; } }, options);
        const answers = [];
        h.request({ id: 1 }, "geolocation", (ok) => answers.push(ok), { requestingUrl: `${VERA_APP_ORIGIN}/` });
        h.request({ id: 1 }, "fullscreen", (ok) => answers.push(ok), { requestingUrl: `${VERA_APP_ORIGIN}/` });
        assert.deepEqual(answers, [false, true]);
        assert.equal(h.check({ id: 1 }, "media", VERA_APP_ORIGIN, {}), false);
        assert.equal(h.check(null, "loopback-network", VERA_APP_ORIGIN, {}), true);
        assert.equal(h.device({}), false);
        assert.match(read("src/main.ts"), /installPermissionPolicy\(session\.defaultSession, \{ isAllowedWebContents \}\)/);
    });
});

describe("Developer tools", () => {
    test("an installed Vera has them only with --devtools", () => {
        const allowed = (isPackaged, argv) => loadTsModule("src/utils/DevTools.ts", { electron: { app: { isPackaged } } }, { process: { argv } }).devToolsAllowed();
        assert.equal(allowed(true, ["vera"]), false);
        assert.equal(allowed(true, ["vera", "--devtools"]), true);
        assert.equal(allowed(false, ["electron", "."]), true);
        assert.match(read("src/main.ts"), /input\.key === 'I' && devToolsAllowed\(\)/);
        for (const rel of ["src/main.ts", "src/core/MiniPlayer.ts"]) assert.match(read(rel), /devTools: devToolsAllowed\(\)/, rel);
    });
});

describe("External player: Kids and 18+ first", () => {
    const LINK = "https://debrid.example/KEY/film.mkv?token=it's";
    const viewers = (v) => JSON.stringify({ viewers: { t: 1, v } });
    const adult = viewers({ list: [{ id: "a" }, { id: "k", kids: true }], current: "a" });

    /** The page: its storage, address and the hook in it (Helpers._eval runs the real text) */
    function page({ data = null, dxKids, hook, hash = "#/player/x", evalImpl, tracker } = {}) {
        const log = [];
        const location = { hash, get href() { return `${VERA_ORIGIN}/${this.hash}`; } };
        const store = { "dxbi.data": data, externalPlayer: "mpv" };
        const window = { __veraCanPlayExternal: hook };
        const globals = {
            window, location,
            document: { body: { dataset: dxKids ? { dxKids } : {} } },
            localStorage: { getItem: (k) => store[k] ?? null },
            history: { back: () => log.push("back") },
        };
        // (the way Helpers._eval answers: a throw comes back as { error })
        const evaluate = evalImpl || ((js) => new Function("window", `return ${js}`)(window).catch((e) => ({ error: e.message })));
        const mocks = {
            electron: { ipcRenderer: { invoke: async (ch, player, url) => { log.push(`launch ${player} ${url}`); return { success: true }; }, on() {} } },
            "../../utils/logger": { getLogger: () => silentLogger },
            "../../utils/Helpers": { default: { _eval: evaluate, createToast: (id) => log.push(id) } },
            "../../utils/PlaybackState": { default: { getPlayerState: async () => ({ stream: { content: { url: LINK } } }) } },
            "../ui/discordTracker": { discordTracker: {} },
            "../ui/externalPlayerTracker": { externalPlayerTracker: tracker || { prepare: async () => ({ found: null, options: {} }), start() {}, finish() {} } },
        };
        return { log, location, store, globals, load: (rel, extra = {}) => loadTsModule(rel, mocks, { ...globals, ...extra }) };
    }
    const intercept = async (p) => {
        p.load("src/preload/ui/externalPlayerInterceptor.ts").checkExternalPlayer();
        await new Promise((r) => setTimeout(r, 30));
        return p.log;
    };
    const OPENED = ["back", `launch mpv ${LINK}`, "extPlayerLaunch"];

    test("who counts as restricted", () => {
        const restricted = (o) => page(o).load("src/preload/ui/externalPlayerGuard.ts").isRestrictedViewer();
        assert.equal(restricted({}), false);
        assert.equal(restricted({ data: "{}" }), false);
        assert.equal(restricted({ data: adult }), false);
        assert.equal(restricted({ data: adult, dxKids: "7" }), true);
        assert.equal(restricted({ data: viewers({ list: [{ id: "a" }, { id: "k", kids: true }], current: "k" }) }), true);
        assert.equal(restricted({ data: viewers({ list: [{ id: "k", maxAge: 13 }], current: "k" }) }), true);
        assert.equal(restricted({ data: viewers({ list: [{ id: "k", kids: 7 }], current: "gone" }) }), true);
        assert.equal(restricted({ data: viewers({ list: [{ id: "a" }], current: "h", veraHeld: { id: "h", maxAge: 13 } }) }), true);
        assert.equal(restricted({ data: "{broken" }), true);
    });

    test("a Kids viewer never gets one, whatever the hook says, and the built-in player stays", async () => {
        const p = page({ data: viewers({ list: [{ id: "k", kids: true }], current: "k" }), hook: () => true });
        assert.deepEqual(await intercept(p), ["extPlayerError"]);
        const api = p.load("src/preload/api/externalPlayer.ts").externalPlayerAPI;
        assert.equal((await api.launchExternalPlayer("vlc", LINK)).success, false);
        assert.deepEqual(p.log, ["extPlayerError"]);
    });

    test("only a clear yes from the hook opens it", async () => {
        let asked;
        assert.deepEqual(await intercept(page({ data: adult, hook: async (q) => { asked = q; return true; } })), OPENED);
        assert.deepEqual(asked, { url: LINK, hash: "#/player/x" });
        assert.deepEqual(await intercept(page({ data: adult, hook: () => "allow" })), OPENED);
        for (const hook of [() => false, () => undefined, () => "deny", () => "unavailable", () => ({ verdict: "allow" }), () => { throw new Error("x"); }, async () => { throw new Error("x"); }, null, 5]) {
            assert.deepEqual(await intercept(page({ data: adult, hook })), ["extPlayerError"], String(hook));
        }
        // no hook (the plugin is off or still loading): nobody can vouch for the title
        assert.deepEqual(await intercept(page({ data: adult })), ["extPlayerError"]);
    });

    test("no answer in time is a no", async () => {
        const p = page({ data: adult, evalImpl: () => new Promise(() => {}) });
        const guard = p.load("src/preload/ui/externalPlayerGuard.ts", { setTimeout: (f) => setTimeout(f, 1) });
        assert.equal(await guard.canOpenExternalPlayer(LINK, "#/player/x"), false);
    });

    test("leaving, or switching to a Kids viewer, while it's checked opens nothing", async () => {
        const left = page({ data: adult, hook: () => { left.location.hash = "#/"; return true; } });
        assert.deepEqual(await intercept(left), []);
        const switched = page({ data: adult, hook: () => { switched.globals.document.body.dataset.dxKids = "7"; return true; } });
        assert.deepEqual(await intercept(switched), ["extPlayerError"]);
    });

    test("Stremio's core on another profile that Vera's viewer hasn't followed yet: nothing opens", async () => {
        const p = page({ data: adult, hook: () => { p.globals.document.body.dataset.dxSwitching = "1"; return true; } });
        assert.deepEqual(await intercept(p), ["extPlayerError"]);
        // (a switch from before is waited for by the plugin itself)
        const settled = page({ data: adult, hook: () => { delete settled.globals.document.body.dataset.dxSwitching; return true; } });
        settled.globals.document.body.dataset.dxSwitching = "1";
        assert.deepEqual(await intercept(settled), OPENED);
    });

    test("18+ switched off, or a Kids viewer, while its place is looked up opens nothing", async () => {
        for (const change of [(w) => { w.allowed = false; }, (w) => { w.p.globals.document.body.dataset.dxKids = "7"; }]) {
            const w = { allowed: true, let: 0 };
            w.p = page({
                data: adult, hook: () => w.allowed,
                tracker: { prepare: async () => { change(w); return { found: {}, options: {} }; }, start() {}, finish() {}, drop: () => { w.let++; } },
            });
            assert.deepEqual(await intercept(w.p), ["back", "extPlayerError"]);
            assert.equal(w.let, 1, "what was found is let go of");
        }
    });

    test("a player that doesn't open lets go of what was found", async () => {
        let dropped = 0;
        // (the made-up main process opens it, but can't follow it)
        const p = page({ data: adult, hook: () => true, tracker: { prepare: async () => ({ found: {}, options: {} }), start() { dropped = NaN; }, finish() {}, drop: () => { dropped++; } } });
        await intercept(p);
        assert.equal(dropped, 1);
    });

    test("a video opened meanwhile gets its own check", async () => {
        const hashes = [];
        const p = page({ data: adult, hook: (q) => { hashes.push(q.hash); p.location.hash = "#/player/y"; return true; } });
        assert.deepEqual(await intercept(p), OPENED);
        assert.deepEqual(hashes, ["#/player/x", "#/player/y", "#/player/y"]); // (and once more as it opens)
    });

    test("the page's own launchExternalPlayer asks about the title too", async () => {
        const launch = async (o, after = () => {}) => {
            const p = page({ data: adult, ...o });
            const { externalPlayerAPI } = p.load("src/preload/api/externalPlayer.ts");
            const answer = externalPlayerAPI.launchExternalPlayer("vlc", LINK);
            after(p);
            return { ok: (await answer).success, log: p.log };
        };
        const opened = { ok: true, log: [`launch vlc ${LINK}`] };
        const refused = { ok: false, log: [] };
        assert.deepEqual(await launch({ hook: () => true }), opened);
        for (const hook of [undefined, null, () => false, () => "deny", () => { throw new Error("x"); }]) assert.deepEqual(await launch({ hook }), refused, String(hook));
        assert.deepEqual(await launch({ hook: () => true, dxKids: "7" }), refused);
        // the page leaves the player right after calling: it's still that title that's asked about
        let asked;
        assert.deepEqual(await launch({ hook: (q) => { asked = q; return true; } }, (p) => { p.location.hash = "#/"; }), opened);
        assert.deepEqual(asked, { url: LINK, hash: "#/player/x" });
    });

    test("the launch without a check isn't something the page can call", () => {
        const mod = page({}).load("src/preload/api/externalPlayer.ts");
        assert.equal(typeof mod.openAllowedStream, "function");
        assert.deepEqual(Object.keys(mod.externalPlayerAPI).sort(), ["getExternalPlayerPaths", "launchExternalPlayer"]);
        assert.doesNotMatch(read("src/preload/index.ts"), /openAllowedStream/);
    });
});

describe("Downloads: accounts and links", () => {
    /** Downloads over a real folder. hang: links whose download never ends */
    function start(userData, { hang = [], reply = null, dns = () => ["93.184.216.34"], timers = () => 0 } = {}) {
        const ipc = new Map();
        const requests = [];
        const sent = [];
        const others = [];
        let serve;
        const main = makeTrustedWindow(41);
        main.webContents.send = (...args) => sent.push(args);
        const mod = loadTsModule("src/core/Downloads.ts", {
            electron: {
                app: { getPath: (n) => (n === "videos" ? join(userData, "videos") : userData) },
                BrowserWindow: { fromWebContents: () => null, getAllWindows: () => [main.win, { isDestroyed: () => false, webContents: { id: 42, send: (...args) => others.push(args) } }] },
                dialog: {},
                ipcMain: { handle: (ch, fn) => ipc.set(ch, fn) },
                net: {
                    resolveHost: async (host) => ({ endpoints: dns(host).map((address) => ({ address })) }),
                    fetch: async (url, init) => requests.push({ url: String(url), init }) && reply?.(String(url)) || (hang.some((h) => String(url).includes(h))
                        ? new Promise((_, no) => init.signal.addEventListener("abort", () => no(new Error("aborted"))))
                        : new Response(String(url).includes("sub") ? "1\n00:00:01,000 --> 00:00:02,000\nhi" : `video of ${url}`, { status: 200, headers: { "content-type": "video/mp4" } })),
                },
                powerSaveBlocker: { start: () => 1, stop() {} },
                shell: {},
            },
            http: { createServer: (fn) => { serve = fn; return { listen: (_p, _h, cb) => cb(), address: () => ({ port: 19999 }) }; } },
            child_process: { execFile() {} },
            util: { promisify: (fn) => fn },
            "../utils/StreamingServer": { default: { getFFprobePath: () => "", getFFmpegPath: () => "" } },
            "../utils/logger": { getLogger: () => silentLogger },
        }, { setInterval: () => 0, setTimeout: timers });
        mod.default.setup(() => main.win);
        const call = (name, ...args) => ipc.get(`dxbi-dl-${name}`)(main.event, ...args);
        const status = async (url) => {
            let code = 0;
            const res = { setHeader() {}, writeHead(c) { code = c; return res; }, end() {} };
            await serve({ method: "HEAD", url: new URL(url).pathname, headers: {} }, res);
            return code;
        };
        const saved = () => readFileSync(join(userData, "downloads.json"), "utf8");
        return { downloads: mod.default, call, status, saved, main, ipc, requests, sent, others };
    }
    const film = (n, over = {}) => ({
        metaId: `tt${n}`, name: `Film ${n}`, url: `https://debrid.example/SECRET/${n}.mp4`, headers: { Authorization: "Bearer SECRET" }, filename: `${n}.mp4`,
        subtitles: [{ lang: "eng", url: "https://subs.example/SECRET/sub" }],
        link: { streamTransportUrl: "https://addon.example/SECRET/manifest.json", metaTransportUrl: "https://meta.example/manifest.json" }, veraAdult: "clean", ...over,
    });
    test("a finished download forgets its links and still plays with its subtitles", () => inTemp(async (dir) => {
        const d = start(dir);
        assert.equal(d.call("add", film(1, { veraAdult: "adult" })).ok, false, "an adult label alone does not authorize a download");
        assert.equal(d.call("add", film(1, { url: "https://cdn.example/XXX/film.mp4", veraAdultAllowed: true })).ok, false);
        assert.equal(d.requests.length, 0);
        assert.equal(d.call("add", film(1, { veraAdult: "adult", veraAdultAllowed: true })).ok, true);
        await downloaded(d);
        d.downloads.flush();
        const [x] = d.call("list");
        assert.equal(x.state, "done");
        assert.equal(x.veraAdult, "adult");
        assert.equal(x.play.subtitles.length, 1);
        assert.equal(await d.status(x.play.url), 200);
        assert.equal(await d.status(x.play.subtitles[0].url), 200);
        assert.doesNotMatch(d.saved(), /SECRET/);
        assert.deepEqual(plain(x.link), { streamTransportUrl: "", metaTransportUrl: "https://meta.example/manifest.json" });
    }));

    test("links left in the list by an older Vera go at startup, and a missing file can't be retried without one", () => inTemp(async (dir) => {
        const file = join(dir, "old.mp4");
        writeFileSync(file, "x");
        const old = (id, f) => ({ id, type: "movie", metaId: id, videoId: id, name: id, episode: "", season: null, number: null, year: "", file: f, state: "done", size: 1, received: 1,
            url: "https://debrid.example/SECRET", headers: { Cookie: "SECRET" }, torrent: null, link: { streamTransportUrl: "https://a.example/SECRET", metaTransportUrl: "" }, subtitles: [{ lang: "en", url: "https://s.example/SECRET" }], art: {} });
        writeFileSync(join(dir, "downloads.json"), JSON.stringify([old("here", file), old("gone", join(dir, "gone.mp4"))]));
        const d = start(dir);
        assert.doesNotMatch(d.saved(), /SECRET/);
        const [here, gone] = d.call("list");
        assert.equal(here.veraAdult, "legacy");
        assert.equal(here.account, "");
        assert.equal(await d.status(here.play.url), 200);
        assert.equal(gone.state, "failed");
        assert.equal(d.call("action", "retry", "gone"), false);
        assert.equal(d.call("list")[1].state, "failed");
        assert.match(d.call("list")[1].error, /Download it again/);
    }));

    test("switching accounts hides the other's downloads, stops them and forgets their links, keeping the files", () => inTemp(async (dir) => {
        const d = start(dir, { hang: ["/2.mp4", "/create"] });
        d.call("add", film(1));                              // before the page said who
        await downloaded(d);
        assert.equal(await d.call("account", "ann"), true);  // ann takes it over
        assert.equal(d.call("list")[0].account, "ann");
        const file = d.call("list")[0].file;
        const play = d.call("list")[0].play.url;
        d.call("add", film(2));
        d.call("add", film(3, { url: "", torrent: { infoHash: "a".repeat(40), fileIdx: 0, sources: ["tracker:https://t.example/SECRET"] } }));
        await settle();
        assert.deepEqual(plain(d.call("list").map((x) => x.state)), ["done", "downloading", "downloading"]);
        d.downloads.flush();
        assert.match(d.saved(), /SECRET/);

        await d.call("account", "");                         // signed out
        assert.doesNotMatch(d.saved(), /SECRET/);            // at once, not after the usual pause
        await settle();
        assert.equal(d.call("list").length, 0);
        assert.equal(await d.status(play), 404);
        for (const a of ["remove", "resume", "finished"]) assert.equal(d.call("action", a, "tt1:tt1"), false, a);
        assert.equal(existsSync(file), true);

        await d.call("account", "ann");
        assert.deepEqual(plain(d.call("list").map((x) => x.state)), ["done", "failed", "paused"]);
        assert.equal(await d.status(play), 200);
    }));

    test("two accounts can each have a film, in files of their own", () => inTemp(async (dir) => {
        const d = start(dir);
        await d.call("account", "ann");
        d.call("add", film(1, { account: "ann" }));
        await downloaded(d);
        const ann = d.call("list")[0];
        await d.call("account", "bob");
        assert.equal(d.call("add", film(1, { account: "ann" })).ok, false);
        const added = d.call("add", film(1, { account: "bob", url: "https://debrid.example/bob.mp4" }));
        assert.equal(added.ok, true);
        assert.notEqual(added.id, ann.id);
        await downloaded(d);
        const [bob, ...rest] = d.call("list");
        assert.equal(rest.length, 0);
        assert.equal(bob.state, "done");
        assert.notEqual(bob.file, ann.file);
        assert.match(readFileSync(ann.file, "utf8"), /1\.mp4/);
        assert.match(readFileSync(bob.file, "utf8"), /bob/);
        assert.equal(await d.status(bob.play.url), 200);
        assert.match(d.call("add", film(1)).error, /Already downloaded/);
        d.call("action", "finished", bob.id);
        d.call("action", "removeWatched");
        await d.call("account", "ann");
        assert.equal(d.call("list").length, 1);
    }));

    test("the account is remembered, checked and only set by the app's own page", () => inTemp(async (dir) => {
        const d = start(dir);
        await d.call("account", "ann");
        d.call("add", film(1));
        await downloaded(d);
        await d.call("account", "bob");
        d.downloads.flush();
        const settings = await d.call("settings", { parallel: 3 });
        assert.equal("account" in settings, false);
        const again = start(dir);
        assert.equal(again.call("list").length, 0);
        assert.equal(await again.call("account", { id: "ann" }), false);
        assert.equal(await again.call("account", "x".repeat(201)), false);
        assert.throws(() => again.ipc.get("dxbi-dl-account")(again.main.iframeEvent, "ann"), /Untrusted IPC sender/);
        await again.call("account", "ann");
        assert.equal(again.call("list").length, 1);
    }));
});

describe("Stremio Service installer", () => {
    function service(platform, { assetName, dir, link = `https://github.com/x/${assetName}`, run = null }) {
        const runs = [];
        const downloads = [];
        const env = { LOCALAPPDATA: join(dir, "O'Neil $(calc) `x`"), PATH: "x" };
        const installed = join(env.LOCALAPPDATA, "Programs", "StremioService", "stremio-service.exe");
        mkdirSync(dirname(installed), { recursive: true });
        writeFileSync(installed, "");
        const execFile = async (file, args, options) => { runs.push({ file, args, options }); await run?.(file, args, options); return { stdout: "com.stremio.Service" }; };
        const mod = loadTsModule("src/utils/StremioService.ts", {
            electron: { app: { getPath: () => dir }, shell: { openExternal: async () => {} } },
            process: { platform, env, kill() {} },
            https: { default: {} },
            child_process: { execFile: (f, a, o, cb) => cb?.(null, "stremio-service.exe"), execFileSync: () => "", spawn: () => ({ unref() {} }) },
            util: { promisify: () => execFile },
            "./logger": { getLogger: () => silentLogger },
            "./Helpers": { default: { showAlert: () => runs.push("alert") } },
            "./StreamingServer": { default: { canRun: () => true, downloadFile: async (url, dest, hosts) => { downloads.push({ url, dest, hosts: plain(hosts), mode: statSync(dirname(dest)).mode & 0o777 }); writeFileSync(dest, "x"); } } },
        });
        mod.default.fetchLatestRelease = async () => ({ tag_name: "v1", assets: [{ name: assetName, browser_download_url: link }] });
        return { mod: mod.default, runs, downloads, env, installed };
    }
    const HOSTS = ["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"];

    for (const [assetName, start, key] of [
        ["StremioServiceSetup.exe", "Start-Process -FilePath $env:VERA_EXE -ArgumentList '/S' -Verb RunAs -Wait", "VERA_EXE"],
        ["service-windows.zip", "[System.IO.Compression.ZipFile]::OpenRead($env:VERA_ZIP)", "VERA_ZIP"],
    ]) {
        test(`${assetName}: a private folder of its own, and a script no path can change`, async () => {
            const dir = mkdtempSync(join(tmpdir(), "vera-svc-"));
            try {
                const paths = [];
                for (let i = 0; i < 2; i++) {
                    const s = service("win32", { assetName, dir });
                    await s.mod.downloadAndInstallService();
                    const { dest, mode, hosts } = s.downloads[0];
                    assert.deepEqual(hosts, HOSTS);
                    paths.push(dest);
                    assert.equal(basename(dest), assetName);
                    assert.notEqual(dirname(dest), dir);
                    if (process.platform !== "win32") assert.equal(mode, 0o700);
                    const ps = s.runs.find((r) => r.args.includes("-Command"));
                    assert.match(ps.file, /^[A-Z]:\\.*\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i);
                    const script = ps.args.at(-1);
                    assert.ok(script.includes(start));
                    assert.doesNotMatch(script, /vera-svc|O'Neil|Expand-Archive|"/);
                    assert.equal(ps.options.env[key], dest);
                    assert.equal(ps.options.env.PATH, "x");
                    assert.equal(existsSync(dirname(dest)), false, "the folder is gone afterwards");
                    assert.equal(s.runs.includes("alert"), false);
                }
                assert.notEqual(paths[0], paths[1]);
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });
    }

    test("it's only ever started from where it installs, never from the folder Vera runs in", () => inTemp(async (dir) => {
        const s = service("win32", { assetName: "x.exe", dir });
        const cwd = process.cwd();
        const here = join(dir, "downloads");
        mkdirSync(here);
        writeFileSync(join(here, "stremio-service.exe"), "planted");
        try {
            process.chdir(here);
            assert.equal(s.mod.findExecutable(), s.installed);
            rmSync(s.installed);
            assert.equal(s.mod.findExecutable(), null);
        } finally {
            process.chdir(cwd);
        }
    }));

    test("a release link that isn't GitHub's downloads and runs nothing", () => inTemp(async (dir) => {
        for (const link of [
            "https://evil.example/StremioServiceSetup.exe", "http://github.com/x/StremioServiceSetup.exe", "https://github.com.evil.example/a.exe",
            "https://github.com:444/a.exe", "https://raw.githubusercontent.com/a.exe", "file:///C:/a.exe", "", undefined,
        ]) {
            const s = service("win32", { assetName: "StremioServiceSetup.exe", dir, link: link ?? null });
            await s.mod.downloadAndInstallService().catch(() => {});
            assert.deepEqual(s.downloads, [], String(link));
            assert.equal(s.runs.some((r) => r.args?.includes("-Command")), false, String(link));
        }
        for (const host of HOSTS) {
            const s = service("win32", { assetName: "StremioServiceSetup.exe", dir, link: `https://${host}/StremioServiceSetup.exe` });
            await s.mod.downloadAndInstallService();
            assert.equal(s.downloads.length, 1, host);
        }
    }));

    test("an installer Windows doesn't trust is never run as administrator", () => inTemp(async (dir) => {
        const s = service("win32", { assetName: "StremioServiceSetup.exe", dir });
        await s.mod.downloadAndInstallService();
        const lines = s.runs.find((r) => r.args?.includes("-Command")).args.at(-1).split("\n");
        const at = (text) => lines.findIndex((l) => l.includes(text));
        assert.equal(at("$ErrorActionPreference = 'Stop'"), 0);
        assert.match(lines[at("Get-AuthenticodeSignature")], /-LiteralPath \$env:VERA_EXE$/);
        assert.match(lines[at("$sig.Status -ne 'Valid'")], /^if \(\$null -eq \$sig -or .*\{ throw /);
        assert.ok(at("Get-AuthenticodeSignature") < at("$sig.Status -ne 'Valid'") && at("$sig.Status -ne 'Valid'") < at("-Verb RunAs"));
    }));

    test("the zip script unpacks plain files only, all inside its folder", skipUnless(have("pwsh", "-NoProfile", "-Command", "exit 0"), "no PowerShell here"), () => inTemp(async (dir) => {
        const s = service("win32", { assetName: "service-windows.zip", dir });
        await s.mod.downloadAndInstallService();
        const script = s.runs.find((r) => r.args?.includes("-Command")).args.at(-1);
        const unpack = async (entries, n) => {
            const root = join(dir, `run${n}`);
            const target = join(root, "target");
            mkdirSync(target, { recursive: true });
            writeFileSync(join(root, "a.zip"), makeZip(entries));
            const env = { ...process.env, VERA_ZIP: join(root, "a.zip"), VERA_TARGET: target };
            const ok = await promisify(execFile)("pwsh", ["-NoProfile", "-Command", script], { env }).then(() => true, () => false);
            return { ok, files: readdirSync(target, { recursive: true }).sort(), root: readdirSync(root).sort() };
        };
        const good = { name: "sub/ok.txt", data: "ok" };
        const cases = [
            [{ name: "../out.txt" }], [{ name: "sub/../../out.txt" }], [{ name: "..\\out.txt" }], [{ name: "/out.txt" }], [{ name: "C:/out.txt" }], [{ name: "a.txt:stream" }],
            [{ name: "link", data: "/etc", mode: 0o120777 }], [{ name: "pipe", mode: 0o010644 }],
        ];
        const [fine, ...bad] = await Promise.all([[good, { name: "top.txt", data: "x" }], ...cases.map((c) => [good, ...c])].map(unpack));
        assert.deepEqual(fine, { ok: true, files: ["sub", join("sub", "ok.txt"), "top.txt"], root: ["a.zip", "target"] });
        bad.forEach((r, i) => assert.deepEqual(r, { ok: false, files: [], root: ["a.zip", "target"] }, cases[i][0].name));
    }));

    test("the Mac installer is mounted in a new private folder and always cleaned up", skipUnless(POSIX, "folder permissions"), () => inTemp(async (dir) => {
        for (const failing of [null, "cp", "attach"]) {
            let mode;
            const s = service("darwin", { assetName: "StremioService.dmg", dir, run: (file, args) => {
                if (args[0] === "attach") mode = statSync(args[args.indexOf("-mountpoint") + 1]).mode & 0o777;
                if (failing && (file === failing || args[0] === failing)) throw new Error("no");
            } });
            s.mod.waitForInstallCompletion = async () => true;
            await s.mod.downloadAndInstallService();
            const attach = s.runs.find((r) => r.args?.[0] === "attach").args;
            const volume = attach[attach.indexOf("-mountpoint") + 1];
            assert.ok(attach.includes("-nobrowse"));
            assert.equal(dirname(volume), dir);
            assert.equal(mode, 0o700);
            assert.equal(s.runs.some((r) => r.args?.[0] === "detach" && r.args[1] === volume), failing !== "attach");
            assert.equal(existsSync(volume), false, `cleaned up (${failing})`);
        }
    }));
});

/** A zip of stored entries, with any name and kind: { name, data, mode } (mode as in stat: 0o120777 is a link) */
function makeZip(entries) {
    const files = [];
    const index = [];
    let at = 0;
    for (const { name, data = "", mode = 0o100644 } of entries) {
        const n = Buffer.from(name);
        const d = Buffer.from(data);
        const common = Buffer.alloc(26);
        common.writeUInt16LE(20, 0);
        common.writeUInt32LE(crc32(d), 10);
        common.writeUInt32LE(d.length, 14);
        common.writeUInt32LE(d.length, 18);
        common.writeUInt16LE(n.length, 22);
        files.push(Buffer.from("PK\x03\x04", "latin1"), common, n, d);
        const rest = Buffer.alloc(14);
        rest.writeUInt32LE((mode << 16) >>> 0, 6);
        rest.writeUInt32LE(at, 10);
        index.push(Buffer.from("PK\x01\x02\x14\x03", "latin1"), common, rest, n);
        at += 30 + n.length + d.length;
    }
    const list = Buffer.concat(index);
    const end = Buffer.alloc(22);
    end.write("PK\x05\x06", 0, "latin1");
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(list.length, 12);
    end.writeUInt32LE(at, 16);
    return Buffer.concat([...files, list, end]);
}

describe("Paths and archives", () => {
    const security = loadTsModule("src/utils/Security.ts");

    test("a network share is refused however its slashes are mixed", () => {
        for (const bad of ["\\\\evil\\share", "//evil/share", "/\\evil\\share", "\\/evil/share", "\\\\?\\UNC\\evil\\share", "//?/UNC/evil/share", "/\\?/unc/evil", "\\\\.\\UNC\\evil\\share", "\\\\.\\pipe\\x"]) {
            assert.equal(security.isSafeLocalPath(bad), false, bad);
        }
        const good = process.platform === "win32" ? ["C:\\Users\\me\\Videos", "D:/Films"] : ["/home/me/Videos", "/a//b"];
        for (const path of good) assert.equal(security.isSafeLocalPath(path), true, path);
    });

    test("a Windows tool is named by its full path", () => {
        const path = security.windowsSystemTool("tar.exe");
        assert.ok(win32.isAbsolute(path));
        assert.match(path, /\\System32\\tar\.exe$/);
    });

    test("listings: only plain files and folders, each one accounted for", () => {
        const tar = (...lines) => ({ format: "tar", lines });
        const file = "-rw-r--r-- me/me 5 2026-01-01 10:00 a";
        security.validateArchiveEntries(["a", "d/", ""], tar(file, "drwxr-xr-x me/me 0 2026-01-01 10:00 d/", ""));
        for (const line of [
            "lrwxrwxrwx me/me 0 2026-01-01 10:00 a -> /etc", "hrw-r--r-- me/me 0 2026-01-01 10:00 a link to b", "prw-r--r-- me/me 0 2026-01-01 10:00 a",
            "brw-r--r-- me/me 8,0 2026-01-01 10:00 a", "crw-r--r-- me/me 1,3 2026-01-01 10:00 a", "-rw-r--r-- me/me 0 2026-01-01 10:00 a link to b", "nonsense",
        ]) assert.throws(() => security.validateArchiveEntries(["a"], tar(line)), /Unsafe archive/, line);
        assert.throws(() => security.validateArchiveEntries(["a", "b"], tar(file)), /2 names but 1/);
        assert.throws(() => security.validateArchiveEntries(["a"], { format: "zip", lines: ["Archive:  x.zip", "lrwxrwxrwx  3.0 unx 4 bx stor 26-Jan-01 10:00 a"] }), /Unsafe archive/);
    });
});

describe("Streaming server downloads", () => {
    function server(dir, { platform = "linux", https = {}, child = { execFileSync, fork() {} }, files = fs } = {}) {
        const mocks = {
            child_process: child, fs: files, https: { default: https }, electron: { shell: {} },
            "../core/Properties": { default: { enhancedPath: dir } },
            "./logger": { getLogger: () => silentLogger },
        };
        return loadTsModule("src/utils/StreamingServer.ts", mocks, { process: { platform, arch: "x64", env: process.env } }).default;
    }
    /** https.get from a table: a string is the page, { to } a redirect */
    const web = (pages, asked) => ({ get(url, _options, cb) {
        asked.push(url);
        const page = pages[url];
        const res = new Readable({ read() {} });
        res.statusCode = page === undefined ? 404 : page.to ? 302 : 200;
        res.headers = page?.to ? { location: page.to } : {};
        if (typeof page === "string") res.push(page);
        res.push(null);
        setImmediate(() => cb(res));
        return new EventEmitter();
    } });

    /** ffmpeg as its archive has it: release/ffmpeg and release/ffprobe, plus whatever the test adds */
    function tarball(dir, extra = () => {}) {
        const root = join(dir, "src");
        mkdirSync(join(root, "release"), { recursive: true });
        for (const name of ["ffmpeg", "ffprobe"]) writeFileSync(join(root, "release", name), name);
        extra(join(root, "release"));
        execFileSync("tar", ["-cf", join(dir, "a.tar"), "-C", root, "release"]);
        return join(dir, "a.tar");
    }
    const TAR = skipUnless(process.platform === "linux" && have("tar", "--version"), "needs GNU tar");
    const UNZIP = skipUnless(POSIX && have("unzip", "-v"), "needs unzip");
    async function extract(dir, archives, platform) {
        const target = join(dir, "bin");
        mkdirSync(target);
        const s = server(dir, { platform });
        const places = [];
        s.downloadFile = async (_url, dest) => {
            places.push({ dir: dirname(dest), mode: statSync(dirname(dest)).mode & 0o777 });
            copyFileSync(archives[Math.min(places.length, archives.length) - 1], dest);
        };
        const ok = await s.downloadAndExtractFFmpeg(target);
        return { ok, files: readdirSync(target).sort(), places, target };
    }

    test("FFmpeg is unpacked in a private folder, and only its two programs come out", TAR, () => inTemp(async (dir) => {
        const r = await extract(dir, [tarball(dir, (d) => writeFileSync(join(d, "readme.txt"), "x"))], "linux");
        assert.equal(r.ok, true);
        assert.deepEqual(r.files, ["ffmpeg", "ffprobe"]);
        assert.equal(readFileSync(join(r.target, "ffprobe"), "utf8"), "ffprobe");
        assert.equal(statSync(join(r.target, "ffmpeg")).mode & 0o777, 0o755);
        assert.equal(r.places[0].mode, 0o700);
        assert.equal(existsSync(r.places[0].dir), false);
    }));

    test("a tar with a link, pipe or missing program in it leaves nothing behind", TAR, async () => {
        for (const [name, extra] of Object.entries({
            symlink: (d) => symlinkSync("/etc", join(d, "link")),
            hardlink: (d) => linkSync(join(d, "ffmpeg"), join(d, "hard")),
            fifo: (d) => execFileSync("mkfifo", [join(d, "pipe")]),
            "program is a link": (d) => { rmSync(join(d, "ffmpeg")); symlinkSync("/bin/sh", join(d, "ffmpeg")); },
            "program missing": (d) => rmSync(join(d, "ffprobe")),
        })) await inTemp(async (dir) => {
            const r = await extract(dir, [tarball(dir, extra)], "linux");
            assert.equal(r.ok, false, name);
            if (name !== "program missing") assert.deepEqual(r.files, [], name);
            assert.equal(r.files.includes("ffprobe"), false, name);
        });
    });

    test("the Mac's zips are held to the same", UNZIP, async () => {
        const run = (first, second) => inTemp(async (dir) => {
            const paths = [first, second].map((entries, i) => { const p = join(dir, `${i}.zip`); writeFileSync(p, makeZip(entries)); return p; });
            const r = await extract(dir, paths, "darwin");
            result = { ok: r.ok, files: r.files };
        });
        let result;
        const mpeg = { name: "ffmpeg", data: "ffmpeg" };
        const probe = { name: "ffprobe", data: "ffprobe" };
        await run([mpeg], [probe]);
        assert.deepEqual(result, { ok: true, files: ["ffmpeg", "ffprobe"] });
        for (const bad of [{ name: "link", data: "/etc", mode: 0o120777 }, { name: "../out", data: "x" }, { name: "/out", data: "x" }]) {
            await run([mpeg, bad], [probe]);
            assert.deepEqual(result, { ok: false, files: [] }, bad.name);
            await run([mpeg], [probe, bad]);
            assert.deepEqual(result, { ok: false, files: [] }, bad.name);
        }
    });

    test("a download stays on the hosts it's allowed, redirects included", () => inTemp(async (dir) => {
        const asked = [];
        const s = server(dir, { https: web({
            "https://a.example/ok": { to: "https://b.example/file" }, "https://b.example/file": "hello",
            "https://a.example/off": { to: "https://evil.example/file" }, "https://evil.example/file": "bad", "https://a.example/plain": { to: "http://b.example/file" },
        }, asked) });
        const dest = join(dir, "out");
        await s.downloadFile("https://a.example/ok", dest, ["a.example", "b.example"]);
        assert.equal(readFileSync(dest, "utf8"), "hello");
        await assert.rejects(() => s.downloadFile("https://a.example/off", dest, ["a.example", "b.example"]), /Refusing redirect to evil\.example/);
        await assert.rejects(() => s.downloadFile("https://a.example/plain", dest, ["a.example", "b.example"]), /non-HTTPS/);
        await assert.rejects(() => s.downloadFile("https://evil.example/file", dest, ["a.example"]), /Refusing download from evil\.example/);
        assert.equal(asked.includes("https://evil.example/file"), false);
    }));

    test("a refused download is over when it says so: nothing is written after it", () => inTemp(async (dir) => {
        // A busy disk: the file only opens after the site has answered
        const open = (...args) => { setTimeout(() => fs.open(...args), 40); };
        const slow = { ...fs, createWriteStream: (dest) => fs.createWriteStream(dest, { fs: { ...fs, open } }) };
        const s = server(dir, { files: slow, https: web({ "https://a.example/off": { to: "https://evil.example/file" } }, []) });
        for (const [page, why] of [["off", /Refusing redirect/], ["none", /HTTP 404/]]) {
            const dest = join(dir, page);
            await assert.rejects(() => s.downloadFile(`https://a.example/${page}`, dest, ["a.example"]), why);
            rmSync(dest, { force: true });
            await settle(120);
            assert.equal(existsSync(dest), false, page);
        }
    }));

    test("a download that can't be written fails by itself, and the app goes on", () => inTemp(async (dir) => {
        const s = server(dir, { https: web({ "https://a.example/ok": "hello" }, []) });
        await assert.rejects(() => s.downloadFile("https://a.example/ok", join(dir, "gone", "out"), ["a.example"]), { code: "ENOENT" });
    }));

    test("server.js: only a real version number gets into its link", () => inTemp(async (dir) => {
        const latest = async (version) => {
            const s = server(dir);
            const got = [];
            s.fetchText = async () => `[package.metadata.server]\nversion = "${version}"\n`;
            s.downloadFile = async (url, _dest, hosts) => { got.push({ url, hosts: plain(hosts) }); throw new Error("stop here"); };
            await s.checkServerJsUpdate();
            return got;
        };
        for (const [written, used] of [["v4.21.1", "v4.21.1"], ["4.21.1", "v4.21.1"], ["4.21.1-beta.1", "v4.21.1-beta.1"]]) {
            assert.deepEqual(await latest(written), [{ url: `https://dl.strem.io/server/${used}/desktop/server.js`, hosts: ["dl.strem.io"] }]);
        }
        const fallback = await latest("not a version");
        assert.equal(fallback.length, 1);
        for (const bad of ["4.21.1/../../x", "4.21.1?x=", "vv4.21.1", "4.21", "4.21.1-a/b", "4.21.1@evil.example", "..", ""]) assert.deepEqual(await latest(bad), fallback, bad);
    }));
});

describe("mpv: what the page may do and see", () => {
    const STREMIO_WATCHES = ("time-pos volume pause seeking eof-reached duration video-params track-list chapter-list paused-for-cache cache-buffering-state "
        + "demuxer-cache-time aid audio-delay vid sid sub-scale sub-pos sub-delay sub-bold speed mpv-version ffmpeg-version").split(" ");
    const policy = loadTsModule("src/utils/MpvPolicy.ts");

    test("it sees playback, and nothing about this computer", () => {
        for (const bad of [
            "options/http-header-fields", "options/script-opts", "working-directory", "clipboard", "clipboard/text", "path", "stream-path", "stream-open-filename", "filename",
            "file-size", "metadata", "metadata/by-key/title", "playlist", "playlist/0/filename", "track-list/0/external-filename", "track-list/0/metadata", "track-list/x/id",
            "property-list", "command-list", "env", "log-file", "input-ipc-server", "http-header-fields", "time-pos ", "", "constructor", "toString", null, 5, {},
        ]) assert.equal(policy.validateMpvObserveProp(bad), null, String(bad));
        for (const good of ["time-pos", "duration", "pause", "seeking", "eof-reached", "volume", "mute", "speed", "track-list", "aid", "sid", "video-params", "paused-for-cache", "mpv-version", "track-list/12/lang"]) {
            assert.equal(policy.validateMpvObserveProp(good), good);
        }
    });

    test("everything the players watch is still allowed", () => {
        // What Stremio's own player asks for (stremio-video, ShellVideo.js). It asks for "path" and "metadata" too, but
        // reads neither; MpvShell reports the link the page asked for as "path" itself.
        const names = new Set(STREMIO_WATCHES);
        for (const [, name] of read("../dxbi.plugin.js").matchAll(/(?:__dxbiMpv|\bmpv)\??\.(?:get|observe)\??\.?\(\s*["']([^"']+)["']/g)) names.add(name);
        for (const [, name] of read("src/preload/mpvShell.ts").matchAll(/send\("mpv-observe-prop", "([^"]+)"\)/g)) names.add(name);
        for (const name of ["hwdec-current", "video-params", "frame-drop-count"]) assert.ok(names.has(name), `${name} was found in the code`);
        for (const name of names) assert.equal(policy.validateMpvObserveProp(name), name);
    });

    test("it can't turn off certificate checks or load what lies beside a file", () => {
        for (const prop of ["tls-verify", "sub-auto"]) {
            assert.equal(policy.validateMpvSetProp(prop, "no"), null);
            assert.equal(policy.validateMpvCommand(["set", prop, "no"]), null);
            for (const options of [{ [prop]: "no" }, `${prop}=no`, `start=1,${prop}=no`, `start=1:${prop}=no`]) {
                assert.equal(policy.validateMpvCommand(["loadfile", "https://a.example/x", "replace", -1, options]), null, JSON.stringify(options));
            }
        }
    });

    test("no command opens a file or a cloud machine's own address", () => {
        for (const url of [
            "file:///tmp/a.mkv", "/tmp/a.mkv", "http://169.254.169.254/latest/meta-data/", "http://169.254.0.1/", "http://2852039166/", "http://0xa9fea9fe/", "http://[::ffff:169.254.169.254]/",
            "http://[fe80::1]/", "http://[fd00:ec2::254]/", "http://metadata.google.internal/", "http://metadata.google.internal./", "https:\\\\a.example/x", "http:a.example", "http://a.example\\@169.254.169.254/",
        ]) {
            for (const command of ["loadfile", "sub-add", "audio-add"]) assert.equal(policy.validateMpvCommand([command, url]), null, `${command} ${url}`);
        }
        for (const url of ["http://127.0.0.1:11470/abc/0", "http://localhost:11470/abc/0", "http://192.168.1.5/a.srt"]) {
            for (const command of ["loadfile", "sub-add", "audio-add"]) assert.ok(policy.validateMpvCommand([command, url]), `${command} ${url}`);
        }
    });

    test("a subtitle's title and language are plain values", () => {
        for (const command of ["sub-add", "audio-add"]) {
            assert.ok(policy.validateMpvCommand([command, "https://a.example/x", "select", "English", "eng"]));
            for (const bad of [{ a: 1 }, ["x"]]) {
                assert.equal(policy.validateMpvCommand([command, "https://a.example/x", "select", bad]), null);
                assert.equal(policy.validateMpvCommand([command, "https://a.example/x", "select", "English", bad]), null);
            }
        }
    });

    test("private addresses are told from public ones", () => {
        const web = loadTsModule("src/utils/WebSecurity.ts");
        for (const host of ["127.0.0.1", "localhost", "a.localhost", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.0.1", "100.64.0.1", "169.254.1.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
            "[::1]", "::1", "::", "fe80::1", "fd12::1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "2002:a00:1::", "nas", "nas.local", "router.lan", "x.internal", ""]) assert.equal(web.isPrivateHost(host), true, host);
        for (const host of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "a.example", "2606:4700::1111", "::ffff:8.8.8.8", "images.metahub.space"]) assert.equal(web.isPrivateHost(host), false, host);
    });
});

describe("mpv's log and socket", () => {
    const player = (dir, extra = {}, globals = {}) => {
        const main = makeTrustedWindow(51);
        const sent = [];
        main.webContents.send = (_ch, raw) => sent.push(JSON.parse(raw));
        const ipc = new Map();
        const started = [];
        const mod = loadTsModule("src/core/MpvShell.ts", {
            electron: { app: { getPath: () => dir, getVersion: () => "1", on() {}, isPackaged: false }, BrowserWindow: {}, ipcMain: { on: (ch, fn) => ipc.set(ch, fn), handle() {} }, nativeImage: {}, screen: {} },
            child_process: { spawn: (file, args) => { const p = new EventEmitter(); p.kill = () => {}; started.push({ file, args, p }); return p; }, execFile() {}, execFileSync() {} },
            net: { connect: () => new EventEmitter() },
            "../utils/logger": { getLogger: () => silentLogger },
            "./Maximize": {}, "./MpvSubtitleStyle": { default: class {} }, "./TaskbarPreview": { default: class {} }, ...extra,
        }, globals).default;
        mod.mainWindow = Object.assign(main.win, { getNativeWindowHandle: () => Buffer.alloc(8, 1), destroy() {} });
        mod.videoWindow = mod.mainWindow;
        mod.mpvPath = () => "/usr/bin/mpv";
        mod.setPlaying = () => {};
        return { mod, sent, started };
    };
    const option = (args, name) => args.find((a) => a.startsWith(`--${name}=`)).slice(name.length + 3);

    test("both are the user's alone, and gone once mpv has closed", skipUnless(POSIX, "file permissions"), () => inTemp(async (dir) => {
        writeFileSync(join(dir, "mpv.log"), "old https://debrid.example/SECRET", { mode: 0o644 });
        const { mod, started } = player(dir);
        mod.startMpv();
        const { args, p } = started[0];
        const log = option(args, "log-file");
        const socket = option(args, "input-ipc-server");
        assert.equal(statSync(log).mode & 0o777, 0o600);
        assert.equal(readFileSync(log, "utf8"), "");
        assert.equal(dirname(socket), join(dir, "ipc"));
        assert.equal(statSync(dirname(socket)).mode & 0o777, 0o700);
        writeFileSync(log, "[   1.0][e][ffmpeg] https://debrid.example/SECRET failed\n");
        writeFileSync(socket, "");
        p.emit("exit", 1);
        assert.equal(existsSync(log), false);
        assert.equal(existsSync(socket), false);

        mod.startMpv();
        writeFileSync(log, "https://debrid.example/SECRET");
        mod.shutdown();
        assert.equal(existsSync(log), false);
    }));

    test("a socket folder left open to others is closed, and a very long path gets a private folder of its own", skipUnless(POSIX, "file permissions"), () => inTemp(async (dir) => {
        const at = (userData) => loadTsModule("src/utils/PrivateDir.ts", { electron: { app: { getPath: () => userData } } });
        mkdirSync(join(dir, "ipc"), { mode: 0o777 });
        chmodSync(join(dir, "ipc"), 0o777);
        at(dir).mpvSocketPath("x");
        assert.equal(statSync(join(dir, "ipc")).mode & 0o777, 0o700);
        const path = at(join(dir, "long".repeat(30))).mpvSocketPath("x");
        try {
            assert.ok(path.length <= 100);
            assert.equal(statSync(dirname(path)).mode & 0o777, 0o700);
        } finally {
            rmSync(dirname(path), { recursive: true, force: true });
        }
    }));

    test("mpv's path is the link the page asked for itself", () => inTemp(async (dir) => {
        const { mod, sent } = player(dir);
        mod.command = () => {};
        const paths = () => sent.filter((m) => JSON.stringify(m).includes('"path"')).map((m) => (JSON.stringify(m).match(/"data":("[^"]*"|null)\}/) || [])[1]);
        mod.onPageMessage({ type: 6, args: ["mpv-command", ["loadfile", "file:///etc/passwd"]] });
        mod.onPageMessage({ type: 6, args: ["mpv-command", ["loadfile", "https://a.example/1"]] });
        assert.deepEqual(paths(), []);
        mod.onMpvLine('{"event":"start-file"}');
        assert.deepEqual(paths(), ['"https://a.example/1"']);
        mod.onMpvLine('{"event":"end-file","reason":"redirect"}');
        assert.equal(paths().length, 1);
        mod.onMpvLine('{"event":"end-file","reason":"eof"}');
        assert.deepEqual(paths(), ['"https://a.example/1"', "null"]);
        clearTimeout(mod.timePosTimer);
    }));

    test("a problem report gets the end of the log without links, logins, tokens or names", () => inTemp(async (dir) => {
        const ipc = new Map();
        const main = makeTrustedWindow(52);
        loadTsModule("src/core/DeviceClock.ts", {
            electron: { app: { getPath: () => dir }, ipcMain: { handle: (ch, fn) => ipc.set(ch, fn) } },
            child_process: { execFile() {} },
            "../utils/logger": { getLogger: () => silentLogger },
        }).default.initIPC(() => main.win);
        const tail = () => ipc.get("dxbi-mpv-log-tail")(main.event);
        assert.equal(await tail(), "");
        const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJTRUNSRVQifQ.c2lnbmF0dXJlU0VDUkVU";
        writeFileSync(join(dir, "mpv.log"), [
            "[e][ffmpeg] error opening https://user:SECRETpw@debrid.example/dl/SECRETKEY/film.mkv?token=SECRET#x",
            "[v][lavf] http header Authorization: Bearer SECRETbearer123456",
            "[v][lavf] http header Cookie: sid=SECRET; b=SECRET2",
            "[v][lavf] http Stremio SECRETstremioKey123",
            `[v][lavf] http error ${JWT}`,
            "[v][lavf] http error SECRETabc123DEF456ghi789JKL-_x",
            `[v][lavf] http error ${"5EC2E7".repeat(8)}`,
            "[v][lavf] http api_key=SECRET",
            "[e][file] cannot open /home/SECRETname/x and C:\\Users\\SECRETname\\x",
            "[v][cplayer] SECRET line about nothing",
            "[e][vo] error: could not create the video output (gpu-next)",
        ].join("\n"));
        const text = await tail();
        assert.doesNotMatch(text, /SECRET|5EC2E7|eyJ|sid=/);
        assert.match(text, /https:\/\/debrid\.example\//);
        assert.match(text, /error: could not create the video output \(gpu-next\)/);
        assert.equal(text.split("\n").length, 10);
    }));

    test("after a crash the cleaned end is still there to report, the file isn't", () => inTemp(async (dir) => {
        const log = loadTsModule("src/utils/MpvLog.ts", { electron: { app: { getPath: () => dir } }, "./logger": { getLogger: () => silentLogger } });
        writeFileSync(log.openMpvLog(), "[e][ffmpeg] error opening https://debrid.example/SECRET\n");
        log.discardMpvLog(true);
        assert.equal(existsSync(join(dir, "mpv.log")), false);
        assert.equal(log.mpvLogTail(), "[e][ffmpeg] error opening https://debrid.example/…");
    }));
});

describe("Downloads: what's fetched and who hears of it", () => {
    function start(userData, { reply = () => null, dns = () => ["93.184.216.34"], saved = null, timers = () => 0 } = {}) {
        if (saved) writeFileSync(join(userData, "downloads.json"), JSON.stringify(saved));
        const ipc = new Map();
        const requests = [];
        const sent = [];
        const others = [];
        const main = makeTrustedWindow(61);
        main.webContents.send = (...args) => sent.push(args);
        const other = { isDestroyed: () => false, webContents: { id: 62, send: (...args) => others.push(args) } };
        const mod = loadTsModule("src/core/Downloads.ts", {
            electron: {
                app: { getPath: (n) => (n === "videos" ? join(userData, "videos") : userData) },
                BrowserWindow: { fromWebContents: () => null, getAllWindows: () => [main.win, other] },
                dialog: {}, shell: {}, powerSaveBlocker: { start: () => 1, stop() {} },
                ipcMain: { handle: (ch, fn) => ipc.set(ch, fn) },
                net: {
                    resolveHost: async (host) => ({ endpoints: dns(host).map((address) => ({ address })) }),
                    fetch: async (url, init) => { requests.push({ url: String(url), init }); return reply(String(url)) || new Response("video", { status: 200, headers: { "content-type": "video/mp4" } }); },
                },
            },
            http: { createServer: () => ({ listen: (_p, _h, cb) => cb(), address: () => ({ port: 19999 }) }) },
            child_process: { execFile() {} }, util: { promisify: (fn) => fn },
            "../utils/StreamingServer": { default: { getFFprobePath: () => "", getFFmpegPath: () => "" } },
            "../utils/logger": { getLogger: () => silentLogger },
        }, { setInterval: () => 0, setTimeout: timers });
        mod.default.setup(() => main.win);
        const call = (name, ...args) => ipc.get(`dxbi-dl-${name}`)(main.event, ...args);
        return { call, requests, sent, others };
    }
    const film = (over = {}) => ({ metaId: "tt1", name: "Film", url: "https://cdn.example/film.mp4", filename: "film.mp4", veraAdult: "clean", ...over });
    const entry = (id, account) => ({ id, type: "movie", metaId: id, videoId: id, name: id, episode: "", season: null, number: null, year: "", file: "", state: "failed", size: 1, received: 0,
        url: "", headers: {}, torrent: null, link: null, subtitles: [], art: {}, account });
    /** A body that never ends, and how much of it was read */
    const endless = (read) => new ReadableStream({ pull(c) { read.bytes += 1 << 20; c.enqueue(new Uint8Array(1 << 20)); } });

    test("until the page says who is signed in, only downloads that belong to nobody show", () => inTemp(async (dir) => {
        const d = start(dir, { saved: [entry("anns", "ann"), entry("signedout", ""), entry("nobodys", null)] });
        assert.deepEqual(plain(d.call("list").map((e) => e.id)), ["nobodys"]);
        assert.equal(d.call("action", "remove", "anns"), false);
        await d.call("account", "ann");
        assert.deepEqual(plain(d.call("list").map((e) => e.id)), ["anns", "nobodys"]);
    }));

    test("someone who has always been signed out sees what they download", () => inTemp(async (dir) => {
        const d = start(dir);
        assert.equal(d.call("add", film({ account: "" })).ok, true);
        assert.equal(d.call("list").length, 1);
        assert.equal(d.call("add", film({ metaId: "tt2", account: "ann" })).ok, false);
        await downloaded(d);
    }));

    test("no request carries the app's own cookies or logins", () => inTemp(async (dir) => {
        const d = start(dir);
        d.call("add", film({ poster: "https://img.example/p.jpg", background: "https://img.example/b.jpg", subtitles: [{ lang: "en", url: "https://subs.example/en.srt" }] }));
        await downloaded(d);
        assert.equal(d.requests.length, 4);
        for (const { url, init } of d.requests) assert.equal(init.credentials, "omit", url);
    }));

    test("art and subtitles never come from this computer or the home network", () => inTemp(async (dir) => {
        const asked = async (url, options = {}) => {
            const d = start(dir, options);
            d.call("add", film({ metaId: `tt${Math.random()}`, poster: url, subtitles: [{ lang: "en", url }] }));
            await downloaded(d);
            const [e] = d.call("list").slice(-1);
            assert.equal(e.state, "done", "the video itself is fine");
            return d.requests.map((r) => r.url).filter((u) => !u.includes("cdn.example"));
        };
        for (const url of ["http://127.0.0.1:11470/x", "http://localhost/x", "http://192.168.1.1/x", "http://169.254.169.254/x", "http://[::1]/x", "http://nas.local/x"]) assert.deepEqual(await asked(url), [], url);
        // a public name for a private address, and a redirect to one
        assert.deepEqual(await asked("https://sneaky.example/x", { dns: (h) => (h === "sneaky.example" ? ["93.184.216.34", "10.0.0.5"] : ["93.184.216.34"]) }), []);
        const hop = await asked("https://img.example/x", { reply: (u) => (u.includes("img.example") ? new Response(null, { status: 302, headers: { location: "http://127.0.0.1:11470/x" } }) : null) });
        assert.deepEqual([...new Set(hop)], ["https://img.example/x"]);
        assert.equal((await asked("https://img.example/x")).length, 2);
    }));

    test("subtitles stop at 5 MB and art at 10 MB, however long they claim to be", () => inTemp(async (dir) => {
        const read = { poster: { bytes: 0 }, sub: { bytes: 0 }, claims: { bytes: 0 } };
        const d = start(dir, { reply: (u) => u.includes("poster") ? new Response(endless(read.poster)) : u.includes("sub") ? new Response(endless(read.sub))
            : u.includes("claims") ? new Response(endless(read.claims), { headers: { "content-length": String(11 << 20) } }) : null });
        d.call("add", film({ poster: "https://img.example/poster", background: "https://img.example/claims", subtitles: [{ lang: "en", url: "https://subs.example/sub" }] }));
        await settle(300);
        const [e] = d.call("list");
        assert.equal(e.state, "done");
        assert.equal(e.poster, "https://img.example/poster");
        assert.equal(e.play.subtitles.length, 0);
        const MB = 1 << 20;
        assert.ok(read.sub.bytes > 5 * MB && read.sub.bytes <= 8 * MB, `subtitle ${read.sub.bytes / MB}`);
        assert.ok(read.poster.bytes > 10 * MB && read.poster.bytes <= 13 * MB, `poster ${read.poster.bytes / MB}`);
        assert.ok(read.claims.bytes <= 2 * MB, `claims ${read.claims.bytes / MB}`);
        assert.deepEqual(readdirSync(join(dir, "download-art")), []);
    }));

    test("only Vera's main window hears about downloads", () => inTemp(async (dir) => {
        const d = start(dir, { timers: (fn, ms) => { if (ms === 700) queueMicrotask(fn); return 1; } });
        d.call("add", film());
        await settle();
        assert.ok(d.sent.length > 0);
        assert.equal(d.sent[0][0], "dxbi-dl-changed");
        assert.deepEqual(d.others, []);
    }));
});

describe("Players, graphics and settings", () => {
    test("VLC gets a new password every time", () => inTemp(async (dir) => {
        const vlc = join(dir, "vlc");
        writeFileSync(vlc, "#!/bin/sh\n", { mode: 0o755 });
        const ipc = new Map();
        const args = [];
        let n = 0;
        const main = makeTrustedWindow(71);
        loadTsModule("src/controllers/externalPlayerController.ts", {
            crypto: { randomBytes: (size) => Buffer.alloc(size, ++n) },
            net: { createServer: () => ({ once() {}, listen: (_p, _h, cb) => cb(), address: () => ({ port: 9123 }), close: (cb) => cb() }), createConnection: () => ({ on() {}, destroy() {} }) },
            child_process: { spawn: (_file, a) => { args.push(a); return { pid: 1, on() {}, kill() {} }; } },
            electron: {
                app: { getPath: () => dir }, BrowserWindow: { fromWebContents: () => null, getAllWindows: () => [] },
                dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [vlc] }) },
                ipcMain: { handle: (ch, fn) => ipc.set(ch, fn) }, shell: {},
            },
            "../utils/logger": { getLogger: () => silentLogger },
        }).externalPlayerController.initIPC(() => main.win);
        assert.equal((await ipc.get("pick-external-player-path")(main.event, "vlc")).ok, true);
        for (let i = 0; i < 2; i++) assert.equal((await ipc.get("launch-external-player")(main.event, "vlc", "https://a.example/x")).success, true);
        const [first, second] = args.map((a) => a.find((x) => x.startsWith("--http-password=")).slice(16));
        assert.match(first, /^[0-9a-f]{32}$/);
        assert.match(second, /^[0-9a-f]{32}$/);
        assert.notEqual(first, second);
    }));

    test("a renderer Vera doesn't offer is neither saved nor passed to Chromium", () => inTemp(async (dir) => {
        const file = join(dir, "boot-config.json");
        const ipc = new Map();
        const main = makeTrustedWindow(72);
        const load = (platform = "linux") => {
            const switches = {};
            const { gpuController } = loadTsModule("src/controllers/gpuController.ts", {
                electron: {
                    app: { commandLine: { getSwitchValue: () => "", appendSwitch: (k, v) => { switches[k] = v; } }, disableHardwareAcceleration: () => { switches.off = true; }, isHardwareAccelerationEnabled: () => true },
                    ipcMain: { handle: (ch, fn) => ipc.set(ch, fn) },
                },
                "../utils/logger": { getLogger: () => silentLogger },
            }, { process: { platform } });
            return { gpuController, switches };
        };
        for (const bad of ["evil --no-sandbox", "swiftshader", "D3D11", ["vulkan"], { a: 1 }, 5]) {
            writeFileSync(file, JSON.stringify({ renderer: bad }));
            for (const [platform, fallback] of [["linux", "gl"], ["win32", "d3d11"]]) {
                const { gpuController, switches } = load(platform);
                gpuController.setup(dir);
                assert.equal(switches["use-angle"], fallback, `${platform} ${JSON.stringify(bad)}`);
            }
        }
        for (const text of ["null", "{broken", "[]"]) {
            writeFileSync(file, text);
            const { gpuController, switches } = load();
            gpuController.setup(dir);
            assert.equal(switches["use-angle"], "gl", text);
        }
        const { gpuController } = load();
        gpuController.initIPC(dir, () => main.win);
        const set = ipc.get("set-gpu-renderer");
        rmSync(file);
        for (const bad of ["evil", "", null, undefined, ["gl"], { toString: () => "gl" }]) assert.equal(await set(main.event, bad), false);
        assert.equal(existsSync(file), false);
        assert.equal(await set(main.event, "vulkan"), true);
        const { gpuController: next, switches } = load();
        next.setup(dir);
        assert.equal(switches["use-angle"], "vulkan");
    }));

    test("a mod's settings are text, never HTML", () => {
        const { pluginOptionsModal } = loadTsModule("src/components/plugin-settings-modal/pluginSettingsModal.ts");
        const evil = (n) => `"><img src=x onerror='a(${n})'>$&`;
        const html = pluginOptionsModal.getTemplate(`${evil(0)}.plugin.js`, ["toggle", "input", "select"].map((type, i) => ({
            type, key: evil(`k${i}`), label: evil(`l${i}`), description: evil(`d${i}`), group: evil("g"), options: [{ label: evil("ol"), value: evil("ov") }],
        })), { [evil("k1")]: evil("v") }, {});
        assert.doesNotMatch(html, /<img|onerror='/);
        const safe = (n) => `&quot;&gt;&lt;img src=x onerror=&#39;a(${n})&#39;&gt;$&amp;`;
        for (const n of [0, "k0", "k1", "k2", "l0", "l1", "l2", "d0", "d1", "d2", "g", "ol", "ov", "v"]) assert.ok(html.includes(safe(n)), String(n));
        assert.match(pluginOptionsModal.getTemplate("dxbi.plugin.js", [], {}), />\s*Vera/);
    });
});
