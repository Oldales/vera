import { existsSync, readdirSync, readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CREDENTIAL_KEYS, LOCAL_SECRET_SETTINGS, SHAREABLE_CREDENTIAL_KEYS } from "../core/credentials.js";
import { createAccountSession, createWorkerTransport } from "../sync/session.js";
import { veraAdultTitleMarked } from "../core/adult-safety.js";
import { syncPace } from "../sync/pace.js";
import { syncPack, SYNC_PACK_KEYS } from "../sync/pack.js";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const androidRoot = process.env.VERA_ANDROID_BUILD ? resolve(process.env.VERA_ANDROID_BUILD) : repoRoot;
export const buildRoot = process.env.VERA_BUILD ? resolve(process.env.VERA_BUILD) : repoRoot;
export const iosRoot = process.env.VERA_IOS_BUILD ? resolve(process.env.VERA_IOS_BUILD) : repoRoot;

const TV_MAIN_JAVA = join(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv");
const TV_MOBILE_JAVA = join(androidRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv");
// The phone's code is in two places: what the TV shares is in src/main, the touch screens are in src/mobile.
const TV_KT_FOLDERS = [TV_MAIN_JAVA, TV_MOBILE_JAVA].flatMap((base) => [base, join(base, "phone"), join(base, "phone/ui")]);

let _ktIndex = null;
function indexKtFiles() {
    if (_ktIndex !== null) return _ktIndex;
    const map = new Map();
    const walk = (dir) => {
        if (!existsSync(dir)) return;
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.name.endsWith(".kt") && !map.has(entry.name)) map.set(entry.name, full);
        }
    };
    walk(TV_MAIN_JAVA);
    walk(TV_MOBILE_JAVA);
    _ktIndex = map;
    return map;
}

/**
 * Resolves a Vera Android Kotlin file to its path under tv/app/src/main or tv/app/src/mobile: a bare name
 * ("Stremio.kt"), or a path from the app's package, its phone/ or its phone/ui/ folder ("home/VeraBillboard.kt").
 */
export function androidKtPath(name) {
    if (name.includes("/") || name.includes("\\")) {
        for (const base of TV_KT_FOLDERS) {
            const candidate = join(base, name);
            if (existsSync(candidate)) return candidate;
        }
    }
    return indexKtFiles().get(name) ?? join(TV_MOBILE_JAVA, "phone/ui", name);
}

// What a slice of the plugin that starts after vera/core/credentials.js and vera/sync/session.js still reads: the
// credential manifest, the account session its parts register their account-switch resets with (a real one, signed
// out unless readAuth says otherwise), and the Worker transport wired as the plugin wires it (the context's own
// SYNC_ENDPOINT and fetch, read on each request). Fills in only what the context doesn't bring itself.
export function withAccountGlobals(context, { readAuth = () => null } = {}) {
    const given = { CREDENTIAL_KEYS, SHAREABLE_CREDENTIAL_KEYS, LOCAL_SECRET_SETTINGS, veraAdultTitleMarked };
    for (const [name, value] of Object.entries(given)) if (!(name in context)) context[name] = value;
    if (!("syncPace" in context)) Object.assign(context, { syncPace, syncPack, SYNC_PACK_KEYS });
    if (!("accountSession" in context)) context.accountSession = createAccountSession({ readAuth });
    if (!("workerTransport" in context)) {
        context.workerTransport = createWorkerTransport({
            endpoint: () => context.SYNC_ENDPOINT,
            fetch: (url, init) => context.fetch(url, init),
            session: context.accountSession,
        });
    }
    return context;
}

let _cachedPlugin = null;
let _cachedApiKeysSlice = null;

/** Reads and caches dxbi.plugin.js once per process to avoid repeated 3 MB disk reads. */
export function readBuiltPlugin() {
    if (_cachedPlugin === null) _cachedPlugin = readFileSync(join(buildRoot, "dxbi.plugin.js"), "utf8");
    return _cachedPlugin;
}

/**
 * Slices `src` from `start` (or index `0` when `start === 0`) to `end` (or end-of-string when `end` is null/omitted),
 * throwing if either marker is missing so negative assertions can never pass on an empty or wrapped slice.
 */
export function sliceBetween(src, start, end = null, label = "") {
    const tag = label ? ` (${label})` : "";
    let from;
    let searchFrom;
    if (start === 0) {
        from = 0;
        searchFrom = 0;
    } else {
        from = src.indexOf(start);
        if (from < 0) throw new Error(`sliceBetween: missing start marker ${JSON.stringify(start)}${tag}`);
        searchFrom = from + start.length;
    }
    if (end === null || end === undefined) return src.slice(from);
    const to = src.indexOf(end, searchFrom);
    if (to < 0) throw new Error(`sliceBetween: missing end marker ${JSON.stringify(end)} after ${JSON.stringify(start)}${tag}`);
    return src.slice(from, to);
}

/**
 * Scaled wall clock for async VM/timer tests: advances Date.now() and shrinks
 * setTimeout/setInterval delays by the same factor so multi-second timeout
 * checks run in tens of milliseconds while preserving relative timing.
 */
export function createScaledClock(scale = 20) {
    const RealDate = Date;
    const RealAbortSignal = AbortSignal;
    const RealSetTimeout = setTimeout;
    const RealSetInterval = setInterval;
    const RealClearTimeout = clearTimeout;
    const RealClearInterval = clearInterval;
    const base = RealDate.now();
    const now = () => base + Math.round((RealDate.now() - base) * scale);
    class ScaledDate extends RealDate {
        constructor(...args) {
            if (args.length === 0) super(now());
            else super(...args);
        }
        static now() { return now(); }
    }
    const scaledMs = (ms) => Math.max(1, Math.ceil((Number(ms) || 0) / scale));
    const scaledSetTimeout = (fn, ms = 0, ...args) => RealSetTimeout(fn, ms <= 0 ? 0 : scaledMs(ms), ...args);
    const scaledSetInterval = (fn, ms = 0, ...args) => RealSetInterval(fn, scaledMs(ms), ...args);
    const ScaledAbortSignal = {
        abort: (...args) => RealAbortSignal.abort(...args),
        any: (...args) => RealAbortSignal.any(...args),
        timeout(ms) {
            const ac = new AbortController();
            const t = scaledSetTimeout(() => {
                ac.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
            }, ms);
            ac.signal.addEventListener("abort", () => RealClearTimeout(t), { once: true });
            return ac.signal;
        },
    };
    const sleep = (ms, signal) => new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason);
        const onAbort = () => {
            RealClearTimeout(t);
            reject(signal.reason);
        };
        const t = scaledSetTimeout(() => {
            if (signal) signal.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        if (signal) signal.addEventListener("abort", onAbort, { once: true });
    });
    return {
        scale,
        now,
        Date: ScaledDate,
        AbortSignal: ScaledAbortSignal,
        setTimeout: scaledSetTimeout,
        clearTimeout: RealClearTimeout,
        setInterval: scaledSetInterval,
        clearInterval: RealClearInterval,
        sleep,
    };
}

// VM tests that run a slice of the plugin can load its actual key resolver alongside it.
export function runWithApiKeys(code, context, options) {
    if (_cachedApiKeysSlice === null) {
        const plugin = readBuiltPlugin();
        const start = plugin.indexOf("  function borrowedKeys()");
        const end = plugin.indexOf("  // Slower TV boxes:", start);
        _cachedApiKeysSlice = plugin.slice(start, end);
    }
    if (context) withAccountGlobals(context);
    return runInNewContext(_cachedApiKeysSlice + code, context, options);
}
