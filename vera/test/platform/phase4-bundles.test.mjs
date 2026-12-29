import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { webcrypto } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { buildTargetInMemory } from "../../build-bundles.mjs";
import { androidRoot, buildRoot, iosRoot, repoRoot } from "../repo.mjs";

const read = (base, rel) => readFileSync(join(base, rel), "utf8").replace(/\r\n/g, "\n");
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const hasEsbuild = existsSync(join(repoRoot, "node_modules", "esbuild"));
const TARGETS = ["mobile", "tv", "desktop"];

// The plugin APIs (window.__dxbi.<name>) a built dxbi-tv.js reads, through window.__dxbi itself or a
// local copy of it (`const dx = window.__dxbi;`). esbuild has dropped the comments; "dx.bi" is the
// brand name in its strings.
function dxbiTvApiNames(code) {
    const aliases = new Set(["window\\.__dxbi"]);
    for (const m of code.matchAll(/(?:\b(?:const|let|var)\s+|,\s*)([A-Za-z_$][\w$]*)\s*=\s*window\.__dxbi\s*[;,\n]/g)) aliases.add(m[1]);
    const names = new Set();
    const re = new RegExp(`(?<![\\w$.])(?:${[...aliases].join("|")})\\??\\.([A-Za-z_$][\\w$]*)`, "g");
    for (const m of code.matchAll(re)) names.add(m[1]);
    names.delete("bi");
    return [...names].sort();
}
// Names a target's dxbi-tv.js reads only behind a check, and that target's plugin leaves out on purpose
const GUARDED_ABSENT = {
    mobile: ["openTrailer"], // falls back to youtube()
};

let cachedBundlesPromise = null;
function getBundles() {
    if (!cachedBundlesPromise) {
        cachedBundlesPromise = (async () => {
            const pass1 = {};
            const pass2 = {};
            for (const target of TARGETS) {
                pass1[target] = await buildTargetInMemory(target);
                pass2[target] = await buildTargetInMemory(target);
            }
            return { pass1, pass2 };
        })();
    }
    return cachedBundlesPromise;
}

describe("Phase 4: build-time esbuild target bundles", {
    skip: !hasEsbuild && "node_modules/esbuild not installed (run `npm ci` in repo root)",
}, () => {
    test("all 3 targets compile cleanly, are deterministic, expand __VERA_TARGET__, carry metadata, and keep >1000 lines", async () => {
        const upstream = read(repoRoot, "vera/UPSTREAM").trim().replace(/^[vV]/, "");
        const expectedLogVersion = execFileSync(
            process.execPath,
            [join(repoRoot, "vera/version.mjs"), "--print"],
            { cwd: repoRoot, encoding: "utf8" },
        ).trim();
        const { pass1, pass2 } = await getBundles();

        for (const target of TARGETS) {
            const files1 = pass1[target];
            const files2 = pass2[target];
            assert.deepEqual(Object.keys(files1), Object.keys(files2));

            for (const [name, code] of Object.entries(files1)) {
                new vm.Script(code, { filename: `${target}/${name}` });
                assert.equal(code, files2[name], `${target}/${name} must be deterministic across calls`);
                assert.equal(code.includes("__VERA_TARGET__"), false, `${target}/${name} must expand __VERA_TARGET__`);
            }

            const pluginCode = files1["dxbi.plugin.js"];
            const head = Buffer.from(pluginCode, "utf8").subarray(0, 2048).toString("utf8");
            assert.ok(head.includes("@name Vera"), `${target}/dxbi.plugin.js missing @name Vera in first 2048 bytes`);
            assert.ok(head.includes(`@version ${upstream}`), `${target}/dxbi.plugin.js missing @version ${upstream} in first 2048 bytes`);
            assert.match(
                pluginCode,
                new RegExp(`VERA_LOG_VERSION\\s*=\\s*"${escapeRegExp(expectedLogVersion)}"`),
                `${target}/dxbi.plugin.js missing VERA_LOG_VERSION "${expectedLogVersion}"`,
            );
            assert.ok(pluginCode.includes("VERA_LOG_SCRIPTS"), `${target}/dxbi.plugin.js missing VERA_LOG_SCRIPTS`);
            const lineCount = pluginCode.split("\n").length;
            assert.ok(lineCount > 1000, `${target}/dxbi.plugin.js line count (${lineCount}) must exceed 1000`);
        }
    });

    test("dead-code elimination strips webSettings, theme CSS, shaders, and moods per target", async () => {
        const { pass1 } = await getBundles();
        const mobilePlugin = pass1.mobile["dxbi.plugin.js"];
        const tvPlugin = pass1.tv["dxbi.plugin.js"];
        const desktopPlugin = pass1.desktop["dxbi.plugin.js"];

        for (const [target, code] of [["mobile", mobilePlugin], ["tv", tvPlugin], ["desktop", desktopPlugin]]) {
            assert.equal(code.includes("dxw-settings-style"), false, `${target} must strip webSettings CSS`);
            assert.equal(code.includes("Saved in this browser"), false, `${target} must strip webSettings UI string`);
        }

        assert.equal(mobilePlugin.includes("/*@bundled-theme*/"), false, "mobile must strip /*@bundled-theme*/");
        assert.ok(tvPlugin.includes("/*@bundled-theme*/"), "tv must keep /*@bundled-theme*/");
        assert.ok(desktopPlugin.includes("/*@bundled-theme*/"), "desktop must keep /*@bundled-theme*/");

        assert.equal(mobilePlugin.includes("#version 300 es"), false, "mobile must strip WebGL shaders");
        assert.equal(tvPlugin.includes("#version 300 es"), false, "tv must strip WebGL shaders");
        assert.ok(desktopPlugin.includes("#version 300 es"), "desktop must keep WebGL shaders");

        assert.equal(mobilePlugin.includes("//!DESC Anime4K"), false, "mobile must strip Anime4K shaders");
        assert.equal(tvPlugin.includes("//!DESC Anime4K"), false, "tv must strip Anime4K shaders");
        assert.ok(desktopPlugin.includes("//!DESC Anime4K"), "desktop must keep Anime4K shaders");

        for (const symbol of ["BUILTIN_MOODS", "MOOD_AI_MAX_BUFFERED"]) {
            assert.ok(mobilePlugin.includes(symbol), `mobile must keep vera/moods.js (${symbol})`);
            assert.ok(tvPlugin.includes(symbol), `tv must keep vera/moods.js (${symbol})`);
            assert.ok(desktopPlugin.includes(symbol), `desktop must keep vera/moods.js (${symbol})`);
        }

        assert.equal(mobilePlugin.includes("createDesktopCatalog"), false, "mobile must strip createDesktopCatalog");
        assert.equal(tvPlugin.includes("createDesktopCatalog"), false, "tv must strip createDesktopCatalog");
        assert.ok(desktopPlugin.includes("createDesktopCatalog"), "desktop must keep createDesktopCatalog");

        // REV 137: passive seen/dwell controller compiles out on mobile (native Kotlin captures there),
        // while universal RewindLibraryItem -> dismiss hook stays on all 3 targets.
        for (const marker of ["ACTIVE_MS", "SETTLE_MS", "emitSeen()", "onSeen(", "titleName("]) {
            assert.equal(mobilePlugin.includes(marker), false, `mobile must strip forYouSignals (${marker})`);
        }
        assert.ok(tvPlugin.includes("emitSeen()"), "tv must keep forYouSignals passive capture");
        assert.ok(desktopPlugin.includes("emitSeen()"), "desktop must keep forYouSignals passive capture");
        for (const [target, code] of [["mobile", mobilePlugin], ["tv", tvPlugin], ["desktop", desktopPlugin]]) {
            assert.ok(code.includes("RewindLibraryItem") && code.includes('kind: "dismiss"'), `${target} must keep universal RewindLibraryItem dismiss hook`);
        }
    });

    test("dxbi-tv.js is emitted only for mobile/tv with target-specific modal/retry stripping", async () => {
        const { pass1 } = await getBundles();
        assert.ok("dxbi-tv.js" in pass1.mobile, "mobile target must emit dxbi-tv.js");
        assert.ok("dxbi-tv.js" in pass1.tv, "tv target must emit dxbi-tv.js");
        assert.equal("dxbi-tv.js" in pass1.desktop, false, "desktop target must not emit dxbi-tv.js");

        const mobileTv = pass1.mobile["dxbi-tv.js"];
        const tvTv = pass1.tv["dxbi-tv.js"];

        assert.ok(mobileTv.includes("__DXBI_TV_TOKEN__"), "mobile/dxbi-tv.js must keep __DXBI_TV_TOKEN__");
        assert.ok(tvTv.includes("__DXBI_TV_TOKEN__"), "tv/dxbi-tv.js must keep __DXBI_TV_TOKEN__");

        assert.equal(mobileTv.includes("dxtv-modal"), false, "mobile/dxbi-tv.js must strip tv-shell (dxtv-modal)");
        assert.equal(mobileTv.includes(".dxtv-modal"), false, "mobile/dxbi-tv.js must strip .dxtv-modal");
        assert.ok(mobileTv.includes("ERROR_CODE_DECODER_INIT_FAILED"), "mobile/dxbi-tv.js must keep ERROR_CODE_DECODER_INIT_FAILED");

        assert.ok(tvTv.includes("dxtv-modal"), "tv/dxbi-tv.js must keep tv-shell (dxtv-modal)");
        assert.ok(tvTv.includes(".dxtv-modal"), "tv/dxbi-tv.js must keep .dxtv-modal");
        assert.equal(tvTv.includes("ERROR_CODE_DECODER_INIT_FAILED"), false, "tv/dxbi-tv.js must strip ERROR_CODE_DECODER_INIT_FAILED");
    });

    test("target bundle byte sizes reflect platform stripping and TV2 is TV-only", async () => {
        const { pass1 } = await getBundles();
        const bytes = (s) => Buffer.byteLength(s, "utf8");

        const mobilePlugin = pass1.mobile["dxbi.plugin.js"];
        const tvPlugin = pass1.tv["dxbi.plugin.js"];
        const desktopPlugin = pass1.desktop["dxbi.plugin.js"];

        const mobilePluginBytes = bytes(mobilePlugin);
        const tvPluginBytes = bytes(tvPlugin);
        const desktopPluginBytes = bytes(desktopPlugin);

        assert.ok(
            mobilePluginBytes < desktopPluginBytes && mobilePluginBytes < tvPluginBytes,
            `expected mobile (${mobilePluginBytes}) smaller than desktop (${desktopPluginBytes}) and tv (${tvPluginBytes})`,
        );

        for (const marker of ["VERA_TV2", "veraTvScreens", "veraTv2Back", "veraTv2HasModal", "vera-tv2-menu", "vera-tv2-item", "veraTv2Title", "vera-tv2-who", "vera-tv2-welcome", "vera-tv2-moods-row", "vera-tv2-search-scr"]) {
            assert.equal(mobilePlugin.includes(marker), false, `mobile must strip TV2 (${marker})`);
            assert.equal(desktopPlugin.includes(marker), false, `desktop must strip TV2 (${marker})`);
            assert.ok(tvPlugin.includes(marker), `tv must keep TV2 (${marker})`);
        }
        assert.equal(pass1.mobile["dxbi-tv.js"].includes("veraTv2Back"), false, "mobile/dxbi-tv.js must strip veraTv2Back");
        assert.equal(pass1.mobile["dxbi-tv.js"].includes("veraTv2HasModal"), false, "mobile/dxbi-tv.js must strip veraTv2HasModal");

        const mobileTvBytes = bytes(pass1.mobile["dxbi-tv.js"]);
        const tvTvBytes = bytes(pass1.tv["dxbi-tv.js"]);
        assert.ok(mobileTvBytes < tvTvBytes, `expected mobile dxbi-tv.js (${mobileTvBytes}) < tv dxbi-tv.js (${tvTvBytes})`);
    });

    test("CLI `node vera/build-bundles.mjs --check` exits 0", () => {
        const out = execFileSync(
            process.execPath,
            [join(repoRoot, "vera/build-bundles.mjs"), "--check"],
            { cwd: repoRoot, encoding: "utf8" },
        );
        assert.match(out, /ok: bundles checked/);
    });

    test("all 3 bundles boot, handle hashchange navigation, expose expected trailer API, and destroy cleanly in a VM", async () => {
        const { pass1 } = await getBundles();

        function makeEl(tag = "div") {
            const attrs = new Map();
            const classes = new Set();
            const children = [];
            return {
                nodeType: 1,
                tagName: String(tag).toUpperCase(),
                id: "",
                parentNode: null,
                get firstChild() { return children[0] || null; },
                dataset: {},
                style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => "" },
                children,
                childElementCount: 0,
                textContent: "",
                innerHTML: "",
                className: "",
                classList: {
                    toggle: (c, force) => {
                        if (force === undefined) classes.has(c) ? classes.delete(c) : classes.add(c);
                        else if (force) classes.add(c);
                        else classes.delete(c);
                    },
                    add: (...cs) => cs.forEach((c) => classes.add(c)),
                    remove: (...cs) => cs.forEach((c) => classes.delete(c)),
                    contains: (c) => classes.has(c),
                },
                setAttribute: (k, v) => attrs.set(k, String(v)),
                getAttribute: (k) => attrs.get(k) ?? null,
                hasAttribute: (k) => attrs.has(k),
                toggleAttribute: (k, force) => {
                    const next = force === undefined ? !attrs.has(k) : !!force;
                    if (next) attrs.set(k, "");
                    else attrs.delete(k);
                    return next;
                },
                removeAttribute: (k) => attrs.delete(k),
                append: (...nodes) => children.push(...nodes),
                prepend: (...nodes) => children.unshift(...nodes),
                appendChild: (n) => (children.push(n), n),
                insertBefore: (n) => (children.unshift(n), n),
                compareDocumentPosition: () => 0,
                canPlayType: () => "probably",
                remove() {},
                closest: () => null,
                matches: () => false,
                contains: () => false,
                querySelector(sel) { return this.innerHTML ? makeEl(sel) : null; },
                querySelectorAll: () => [],
                getElementsByTagName: () => [],
                addEventListener() {},
                removeEventListener() {},
            };
        }

        async function bootBundle(target, { coreState } = {}) {
            const winListeners = new Map();
            const docListeners = new Map();
            const queuedTimers = [];
            const logs = [];
            const fetchCalls = [];
            let timerId = 1;
            const addL = (map) => (t, fn) => {
                if (!map.has(t)) map.set(t, new Set());
                map.get(t).add(fn);
            };
            const remL = (map) => (t, fn) => {
                map.get(t)?.delete(fn);
            };
            const head = makeEl("head");
            const body = makeEl("body");
            const docEl = makeEl("html");
            const appEl = makeEl("div");
            appEl.id = "app";
            const storage = new Map();
            const ua = target === "tv" ? "Mozilla/5.0 dxbi-tv/1.0" : target === "desktop" ? "Mozilla/5.0 dxbi/1.0" : "Mozilla/5.0";

            const window = {
                navigator: { userAgent: ua },
                location: { hash: "#/" },
                history: { state: null, length: 1, replaceState() {} },
                screen: { width: 1920, height: 1080 },
                addEventListener: addL(winListeners),
                removeEventListener: remL(winListeners),
                dispatchEvent(e) {
                    for (const fn of [...(winListeners.get(e.type) || [])]) fn(e);
                },
                core: {
                    encodeStream: async () => "encoded-stream",
                    getState: coreState || (async () => null),
                    dispatch: async () => null,
                },
            };
            window.window = window;
            window.self = window;

            const document = {
                readyState: "complete",
                currentScript: null,
                title: "Stremio",
                documentElement: docEl,
                head,
                body,
                styleSheets: [],
                createElement: (tag) => makeEl(tag),
                getElementById: (id) => (id === "app" ? appEl : null),
                querySelector: (sel) => (sel === "head" ? head : sel === "body" ? body : null),
                querySelectorAll: () => [],
                addEventListener: addL(docListeners),
                removeEventListener: remL(docListeners),
            };

            class MockElement {}
            MockElement.DOCUMENT_POSITION_PRECEDING = 2;
            class MockObserver { observe() {} disconnect() {} }
            const customFetch = async (url, init = {}) => {
                fetchCalls.push({ url: String(url), headers: init.headers || {} });
                if (String(url).includes("/stream/")) {
                    return new Response(JSON.stringify({
                        streams: [{
                            name: "[RD+] 1080p",
                            description: "Show.S01E02.1080p.AMZN.WEB-DL-GRP.mkv\n4.0 GB",
                            url: "https://cdn.example/video-s01e02.mkv",
                            behaviorHints: { filename: "Show.S01E02.1080p.AMZN.WEB-DL-GRP.mkv" },
                        }],
                    }), { status: 200 });
                }
                if (String(url).includes("video-s01e02.mkv")) {
                    return {
                        ok: true,
                        status: 200,
                        headers: new Headers({ "content-type": "video/x-matroska", "content-length": "4294967296" }),
                        body: {
                            cancel() {},
                            getReader() {
                                let read = false;
                                return {
                                    read: async () => (read ? { done: true, value: undefined } : (read = true, { done: false, value: new Uint8Array(1024) })),
                                };
                            },
                        },
                    };
                }
                return new Response("{}", { status: 404 });
            };

            const sandbox = {
                window,
                self: window,
                document,
                navigator: window.navigator,
                location: window.location,
                history: window.history,
                screen: window.screen,
                Element: MockElement,
                Node: MockElement,
                MutationObserver: MockObserver,
                IntersectionObserver: MockObserver,
                Event: class Event { constructor(t) { this.type = t; } },
                CustomEvent: class CustomEvent { constructor(t, d) { this.type = t; this.detail = d?.detail; } },
                PopStateEvent: class PopStateEvent { constructor(t, d) { this.type = t; this.state = d?.state; } },
                URL,
                URLSearchParams,
                TextEncoder,
                TextDecoder,
                AbortSignal,
                AbortController,
                Response,
                Request,
                Image: class Image {},
                atob,
                btoa,
                crypto: webcrypto,
                performance,
                localStorage: {
                    getItem: (k) => storage.get(k) ?? null,
                    setItem: (k, v) => storage.set(k, String(v)),
                    removeItem: (k) => storage.delete(k),
                },
                fetch: customFetch,
                requestAnimationFrame: () => 0,
                cancelAnimationFrame() {},
                setTimeout: (fn, ms) => {
                    const id = timerId++;
                    queuedTimers.push({ id, fn, ms, cleared: false });
                    return id;
                },
                clearTimeout: (id) => {
                    const t = queuedTimers.find((x) => x.id === id);
                    if (t) t.cleared = true;
                },
                setInterval: () => timerId++,
                clearInterval() {},
                console: {
                    log: (...a) => logs.push(a.map(String).join(" ")),
                    warn: (...a) => logs.push(`warn: ${a.map(String).join(" ")}`),
                    error: (...a) => logs.push(`error: ${a.map(String).join(" ")}`),
                },
                Promise,
                Error,
                TypeError,
                RangeError,
                Map,
                Set,
                Array,
                Object,
                String,
                Number,
                Boolean,
                JSON,
                Math,
                Date,
                RegExp,
                encodeURIComponent,
                decodeURIComponent,
                parseInt,
                parseFloat,
                isFinite,
                isNaN,
            };

            vm.runInNewContext(pass1[target]["dxbi.plugin.js"], sandbox, { filename: `${target}/dxbi.plugin.js` });

            const drainShortTimers = (maxMs = 500, maxPasses = 2, maxCallbacks = 25) => {
                let ran = 0;
                for (let pass = 0; pass < maxPasses && ran < maxCallbacks; pass++) {
                    const due = queuedTimers.filter((t) => !t.cleared && (t.ms || 0) <= maxMs);
                    if (!due.length) break;
                    for (const next of due) {
                        if (ran >= maxCallbacks) break;
                        if (next.cleared) continue;
                        next.cleared = true;
                        ran++;
                        next.fn();
                    }
                }
            };
            drainShortTimers();
            await new Promise((r) => setTimeout(r, 20));
            drainShortTimers();

            return { window, head, logs, fetchCalls, drainShortTimers };
        }

        for (const target of TARGETS) {
            const vmRun = await bootBundle(target);
            assert.ok(vmRun.window.__dxbi, `${target} must publish window.__dxbi`);

            // Exercise hashchange route transitions (caught `miniPlayer.onRoute is not a function` on tv)
            vmRun.window.location.hash = "#/detail/series/tt1/tt1";
            vmRun.window.dispatchEvent({ type: "hashchange" });
            vmRun.drainShortTimers();
            await new Promise((r) => setTimeout(r, 10));

            vmRun.window.location.hash = "#/";
            vmRun.window.dispatchEvent({ type: "hashchange" });
            vmRun.drainShortTimers();
            await new Promise((r) => setTimeout(r, 10));

            if (target === "mobile") {
                assert.equal(vmRun.window.__dxbi.openTrailer, undefined, "mobile must omit openTrailer so dxbi-tv.js falls back to youtube()");
            } else {
                assert.equal(typeof vmRun.window.__dxbi.openTrailer, "function", `${target} must keep openTrailer`);
            }

            if (target !== "mobile") {
                // hidden titles stay hidden whatever theme is on (not only under the built-in one)
                const base = vmRun.head.children.find((el) => el.id === "dx-base-style");
                assert.ok(base && base.textContent.includes("#app#app [data-dx-off]"), `${target} must hide [data-dx-off] titles outside the theme`);
            }

            // Every plugin API that this target's dxbi-tv.js calls must be in this target's plugin bundle
            // (REV 105 gated veraUpNext, veraViewer, veraPlayNote... to the phone, and the TV lost them)
            if (pass1[target]["dxbi-tv.js"]) {
                const missing = dxbiTvApiNames(pass1[target]["dxbi-tv.js"])
                    .filter((name) => !(name in vmRun.window.__dxbi) && !(GUARDED_ABSENT[target] || []).includes(name));
                assert.deepEqual(missing, [], `${target}/dxbi-tv.js calls window.__dxbi APIs its plugin bundle lacks`);
            }
            // and all that the Windows app's own code asks of it. Its tests use a made-up __dxbi, so a function only the phone
            // and TV builds have went unseen: no switch of viewer was noticed with a video open in mpv or VLC (#142)
            if (target === "desktop") {
                const app = join(repoRoot, "app", "src");
                const code = readdirSync(app, { recursive: true }).filter((f) => /\.ts$/.test(f)).map((f) => readFileSync(join(app, f), "utf8"));
                const used = [...new Set(code.flatMap((c) => [...c.matchAll(/\b(?:__dxbi|dx)\)?\??\.(?!bi\b)(\w+)/g)].map((m) => m[1])))];
                assert.ok(used.includes("veraWatching"));
                assert.deepEqual(used.filter((name) => !(name in vmRun.window.__dxbi)), [], "app/src calls window.__dxbi APIs the desktop plugin lacks");
                assert.deepEqual({ ...vmRun.window.__dxbi.veraWatching(), was: 0 }, { id: "main", profile: "", turn: 0, was: 0 });
            }
            if (target === "tv") {
                // and they run there (nothing they use was stripped from the TV bundle)
                const dx = vmRun.window.__dxbi;
                for (const [name, args] of [
                    ["veraUpNext", []], ["veraViewer", []], ["veraViewerProfile", []], ["veraResolvedUrl", ["https://x.example/a.mkv"]],
                    ["veraStreamMime", ["https://x.example/a.mkv"]],
                    ["veraCachedLanguage", ["tt1", "movie"]], ["veraTraitsOfLabel", ["Show.S01E01.2160p.HEVC.DTS.mkv"]],
                    ["veraPlayNote", ["Show.S01E01.1080p.mkv", false]], ["veraStreamChoices", ["tt1:1:1", "#x"]],
                    ["veraStreamOrder", ["tt1:1:1"]], ["veraStreamTraits", ["tt1:1:1", ["#x"]]], ["veraStreamRates", ["tt1:1:1", ["#x"]]],
                    ["veraQualityLink", ["#x"]], ["veraRetried", ["#x"]], ["veraQuickPlayNext", []], ["veraPlayed", [false, false]],
                    // (REV 124: the TV's player as the phone's)
                    ["veraTvPlaying", ["tt1:1:1", "#/player/x"]], ["veraNextTick", [1000, 2400000]], ["veraNextLink", []],
                    ["veraTvSkipGaps", ["#/player/x", "tt1:1:1"]],
                ]) {
                    assert.equal(typeof dx[name], "function", `tv must keep ${name}`);
                    await assert.doesNotReject(async () => dx[name](...args), `tv ${name}() must run`);
                }
            }

            vmRun.window.__dxbi.destroy();
            assert.equal(
                vmRun.logs.some((l) => l.includes("sync step failed")),
                false,
                `${target} had sync step failure: ${vmRun.logs.join(" | ")}`,
            );
        }

        // Exercise mobile veraNextTick -> veraNext.prepare() end-to-end: picked, and nothing fetched into the page's cache
        const mobilePlayer = await bootBundle("mobile", {
            coreState: async (model) => {
                if (model === "ctx") {
                    return {
                        profile: {
                            addons: [{
                                transportUrl: "https://addon.example/manifest.json",
                                manifest: { id: "a1", name: "Addon", types: ["series"], resources: ["stream"] },
                            }],
                        },
                    };
                }
                if (model === "player") {
                    return {
                        selected: {
                            metaRequest: { base: "https://meta.example/manifest.json", path: { type: "series", id: "tt1" } },
                            streamRequest: { path: { id: "tt1:1:1" } },
                            stream: {
                                name: "[RD+] 1080p",
                                description: "Show.S01E01.1080p.AMZN.WEB-DL-GRP.mkv",
                                behaviorHints: { filename: "Show.S01E01.1080p.AMZN.WEB-DL-GRP.mkv" },
                            },
                        },
                        nextVideo: { id: "tt1:1:2", season: 1, episode: 2 },
                        metaItem: { type: "Ready", content: { id: "tt1", type: "series", name: "Video", videos: [] } },
                    };
                }
                return null;
            },
        });
        mobilePlayer.window.location.hash = "#/player/abc/Addon/Meta/series/tt1/tt1%3A1%3A1";
        mobilePlayer.window.__dxbi.phone.veraNextTick(1300e3, 1500e3);
        const hasWarmCall = () => mobilePlayer.fetchCalls.find((c) => c.url.includes("video-s01e02.mkv") && c.headers.Range === "bytes=0-1048575");
        const picked = () => mobilePlayer.window.__dxbi.phone.veraNextPeek();
        for (let i = 0; i < 200 && !picked(); i++) {
            await new Promise((r) => setTimeout(r, 10));
        }
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(
            mobilePlayer.logs.some((l) => l.includes("next episode pick failed")),
            false,
            `mobile veraNextTick failed: ${mobilePlayer.logs.join(" | ")}`,
        );
        assert.ok(picked(), `mobile veraNextTick must pick the next episode (saw: ${JSON.stringify(mobilePlayer.fetchCalls)})`);
        assert.equal(hasWarmCall(), undefined, "ExoPlayer never reads the page's cache, so the page must not fetch the video's first megabyte");
        assert.ok(mobilePlayer.window.__dxbi.phone.veraNextLink(), "mobile veraNextLink() should return pre-picked link");
        mobilePlayer.window.__dxbi.destroy();
    });
});

describe("Phase 4: legacy runtime stripping retired & platform/CI wiring", () => {
    test("Updates.kt retires forTv() and Bridge.kt calls Updates.pluginSource(activity)", () => {
        const updatesKt = read(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/Updates.kt");
        const bridgeKt = read(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/Bridge.kt");
        assert.equal(updatesKt.includes("fun forTv("), false);
        assert.ok(bridgeKt.includes("Updates.pluginSource(activity)"));
    });

    test("root package.json, package-lock.json, and .gitignore configure esbuild bundling cleanly", () => {
        const pkg = JSON.parse(read(repoRoot, "package.json"));
        const esbuildVersion = pkg.devDependencies?.esbuild || pkg.dependencies?.esbuild;
        assert.ok(typeof esbuildVersion === "string" && esbuildVersion.length > 0, "package.json must include esbuild");
        assert.ok(pkg.scripts?.["build:bundles"]?.includes("vera/build-bundles.mjs"), "package.json must define build:bundles script");
        assert.equal(existsSync(join(repoRoot, "package-lock.json")), true, "package-lock.json must exist");

        const ignoreLines = read(repoRoot, ".gitignore").split("\n").map((l) => l.trim());
        assert.ok(ignoreLines.includes("node_modules/"), ".gitignore must ignore node_modules/");
        assert.ok(ignoreLines.includes("vera/dist/"), ".gitignore must ignore vera/dist/");
    });

    test("Android, desktop, and iOS build configs wire vera/build-bundles.mjs targets", () => {
        const gradle = read(androidRoot, "tv/app/build.gradle.kts");
        assert.ok(gradle.includes("vera/build-bundles.mjs"), "build.gradle.kts must invoke vera/build-bundles.mjs");
        assert.equal(gradle.includes("copyPlugin"), false, "build.gradle.kts must retire legacy copyPlugin");
        assert.match(gradle, /onVariants/);
        assert.match(gradle, /variant\.sources\.assets\?\.addGeneratedSourceDirectory/);

        const copyComponents = read(buildRoot, "app/copyComponents.js");
        assert.match(copyComponents, /'vera',\s*'build-bundles\.mjs'|vera\/build-bundles\.mjs/, "app/copyComponents.js must invoke vera/build-bundles.mjs");
        assert.ok(copyComponents.includes("--target"), "app/copyComponents.js must pass --target");
        assert.ok(copyComponents.includes("desktop"), "app/copyComponents.js must build desktop target");

        const projectYml = read(iosRoot, "ios/project.yml");
        assert.ok(projectYml.includes("../vera/dist/mobile/dxbi.plugin.js"), "ios/project.yml must reference ../vera/dist/mobile/dxbi.plugin.js");
        assert.ok(projectYml.includes("../vera/dist/mobile/dxbi-tv.js"), "ios/project.yml must reference ../vera/dist/mobile/dxbi-tv.js");
    });

    test("GitHub workflows install root npm ci, check bundles, run both Gradle unit suites, build ios mobile dist, and drop VERA_SEARCH_SET", () => {
        const buildYml = read(repoRoot, ".github/workflows/build.yml");
        const betaYml = read(repoRoot, ".github/workflows/beta.yml");

        for (const [name, yml] of [["build.yml", buildYml], ["beta.yml", betaYml]]) {
            assert.equal(yml.includes("VERA_SEARCH_SET"), false, `${name} must not set VERA_SEARCH_SET`);
            assert.ok(yml.includes("node vera/build-bundles.mjs --check"), `${name} must run node vera/build-bundles.mjs --check`);
            assert.ok(yml.includes("testMobileDebugUnitTest testTvDebugUnitTest"), `${name} must run testMobileDebugUnitTest testTvDebugUnitTest`);
            // Root npm ci (not just `working-directory: app`)
            assert.match(yml, /(?:^|\n)\s*run:\s*npm ci\b/);
            assert.ok(yml.includes("cache-dependency-path: package-lock.json"), `${name} must cache root package-lock.json`);
        }

        const iosSection = buildYml.slice(buildYml.indexOf("\n  ios:"), buildYml.indexOf("\n  publish:"));
        assert.ok(iosSection.length > 0, "build.yml must define ios job");
        assert.match(iosSection, /npm ci/);
        assert.match(iosSection, /vera\/build-bundles\.mjs[^\n]*--target(?:=|\s+)mobile/);
        assert.ok(iosSection.includes("vera/dist/mobile"), "build.yml ios job must output vera/dist/mobile");
    });
});

describe("Phase 4: JUnit 4 migration invariants", () => {
    test("legacy search-set Harness.kt and run.mjs are deleted", () => {
        assert.equal(existsSync(join(repoRoot, "vera/test/search-set/Harness.kt")), false);
        assert.equal(existsSync(join(repoRoot, "vera/test/search-set/run.mjs")), false);
    });

    test("new Gradle JUnit 4 test suites exist", () => {
        const suites = [
            "tv/app/src/test/java/com/notdxbi/dxbi/tv/VeraCrashLogTest.kt",
            "tv/app/src/test/java/com/notdxbi/dxbi/tv/phone/ui/VeraSearchRankingTest.kt",
            "tv/app/src/test/java/com/notdxbi/dxbi/tv/VeraNetSpeedTest.kt",
            "tv/app/src/test/java/com/notdxbi/dxbi/tv/VeraThroughputTest.kt",
        ];
        for (const rel of suites) {
            const path = join(androidRoot, rel);
            assert.equal(existsSync(path), true, `missing JUnit 4 suite: ${rel}`);
            const src = readFileSync(path, "utf8");
            assert.ok(src.includes("org.junit.Test") && src.includes("@Test"), `${rel} must contain JUnit 4 @Test methods`);
        }
    });

    test("vera/test/fixtures/native-traits.json parses cleanly and has 10 valid parity cases (REV 131: VC-1, MPEG-2)", () => {
        const raw = read(repoRoot, "vera/test/fixtures/native-traits.json");
        const cases = JSON.parse(raw);
        assert.equal(Array.isArray(cases), true);
        assert.equal(cases.length, 10);
        for (const item of cases) {
            assert.equal(typeof item.sample, "string");
            assert.ok(item.sample.length > 0, "sample must be non-empty");
            assert.equal(typeof item.traits, "string");
        }
    });
});
