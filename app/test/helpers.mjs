// Loads the app's TypeScript modules on their own, with Electron and whatever else they need mocked
import { createHash, timingSafeEqual } from "node:crypto";
import * as fsMod from "node:fs";
import * as pathMod from "node:path";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import vm from "node:vm";
import * as esbuild from "esbuild";
import { veraStreamAdultMarked } from "../../vera/picker/normalize.js";

export const appRoot = resolve(import.meta.dirname, "..");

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
export const COMPONENT_TEMPLATES = loadAllComponentTemplates();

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

export function loadTsModule(relPath, mocks = {}, globals = {}) {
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
        if (spec === "../utils/StreamSafety") return { veraStreamAdultMarked };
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

export const silentLogger = { info() {}, warn() {}, error() {} };
export const VERA_ORIGIN = "https://vera-web-cxg.pages.dev";

export function makeTrustedWindow(id = 1) {
    const webContents = { id, send() {} };
    const win = { isDestroyed: () => false, webContents };
    const event = { sender: webContents, senderFrame: { parent: null, url: `${VERA_ORIGIN}/#/` } };
    const iframeEvent = { sender: webContents, senderFrame: { parent: {}, url: `${VERA_ORIGIN}/#/` } };
    const evilOriginEvent = { sender: webContents, senderFrame: { parent: null, url: "https://evil.example/" } };
    return { win, webContents, event, iframeEvent, evilOriginEvent };
}
