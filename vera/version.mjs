// Vera version helper: computes X.Y.(Z*100+REV) from vera/UPSTREAM and vera/REV, and keeps
// app/package.json, app/version, tv/app/build.gradle.kts, and dxbi.plugin.js in sync.
// Note: vera/REV increases monotonically and never resets across upstream bumps so version &
// versionCode stay strictly increasing even when REV >= 100.
// (ios/project.yml intentionally keeps its static MARKETING_VERSION so CI's SPM cache key
// hashFiles('ios/project.yml') stays warm across REVs; build.yml passes MARKETING_VERSION to xcodebuild.)
//
// Usage:
//   node vera/version.mjs --print   Print the computed version (e.g. 2.38.498)
//   node vera/version.mjs           Stamp the version into all app files
//   node vera/version.mjs --check   Exit 1 if any file doesn't match vera/UPSTREAM + vera/REV
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

export function readVersion(base = here) {
    const upstream = readFileSync(join(base, "UPSTREAM"), "utf8").trim().replace(/^v/, "");
    const revText = readFileSync(join(base, "REV"), "utf8").trim();
    const parts = upstream.split(".");
    if (parts.length !== 3 || !parts.every((p) => /^\d+$/.test(p))) throw new Error(`bad vera/UPSTREAM: ${upstream}`);
    if (!/^\d+$/.test(revText)) throw new Error(`bad vera/REV: ${revText}`);
    const major = Number(parts[0]);
    const minor = Number(parts[1]);
    const patch = Number(parts[2]) * 100 + Number(revText);
    const version = `${major}.${minor}.${patch}`;
    const versionCode = major * 1000000 + minor * 10000 + patch;
    if (versionCode > 2100000000) throw new Error(`versionCode too large: ${versionCode}`);
    return { upstream: `v${upstream}`, rev: Number(revText), version, versionCode };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const info = readVersion();
    if (process.argv.includes("--print")) {
        console.log(info.version);
        process.exit(0);
    }
    const checkOnly = process.argv.includes("--check");
    const stale = [];
    const syncFile = (rel, transform) => {
        const p = join(root, rel);
        const raw = readFileSync(p, "utf8");
        const crlf = raw.includes("\r\n");
        const before = raw.replace(/\r\n/g, "\n");
        const after = transform(before);
        if (after === before) return;
        if (checkOnly) stale.push(rel);
        else {
            writeFileSync(p, crlf ? after.replace(/\n/g, "\r\n") : after, "utf8");
            console.log(`updated ${rel} -> ${info.version}`);
        }
    };

    syncFile("app/package.json", (s) => {
        const matches = [...s.matchAll(/^\t"version":\s*"[^"]+"/gm)];
        if (matches.length !== 1) throw new Error(`app/package.json: expected 1 root version field, found ${matches.length}`);
        return s.replace(matches[0][0], `\t"version": "${info.version}"`);
    });
    syncFile("app/version", () => `${info.version}\n`);
    syncFile("tv/app/build.gradle.kts", (s) => {
        const checkOnce = (re, label) => {
            const n = [...s.matchAll(re)].length;
            if (n !== 1) throw new Error(`tv/app/build.gradle.kts: expected 1 ${label}, found ${n}`);
        };
        checkOnce(/\n {8}versionName = "\d+\.\d+\.\d+"\n/g, "versionName");
        checkOnce(/\n {8}versionCode = \d+\n/g, "versionCode");
        checkOnce(/it\.versionName\.set\("\d+\.\d+\.\d+"\)/g, "debug versionName");
        let out = s;
        out = out.replace(/\n {8}versionName = "\d+\.\d+\.\d+"\n/, `\n        versionName = "${info.version}"\n`);
        out = out.replace(/\n {8}versionCode = \d+\n/, `\n        versionCode = ${info.versionCode}\n`);
        out = out.replace(/it\.versionName\.set\("\d+\.\d+\.\d+"\)/, `it.versionName.set("${info.version}")`);
        return out;
    });
    syncFile("dxbi.plugin.js", (s) => {
        const m = s.match(/const VERA_LOG_VERSION = "[^"]+";/);
        if (!m) throw new Error("dxbi.plugin.js: VERA_LOG_VERSION not found");
        return s.replace(m[0], `const VERA_LOG_VERSION = "${info.version}";`);
    });

    if (checkOnly) {
        if (stale.length) {
            console.error(`version ${info.version} out of sync (run \`node vera/version.mjs\`): ${stale.join(", ")}`);
            process.exit(1);
        }
        console.log(`ok: version ${info.version} (${info.upstream} + REV ${info.rev}) in sync`);
    } else if (!stale.length) {
        console.log(`ok: version ${info.version}`);
    }
}
