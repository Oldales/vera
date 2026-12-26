import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { buildTargetInMemory } from "../../build-bundles.mjs";
import { repoRoot } from "../repo.mjs";

// Every built dxbi.plugin.js reads only names it can see. REV 105 put each target's code in its own
// `const { … } = cond ? (() => { … })() : { … }` block, and names that blocks used from each other
// (ZOOMS, languageName, runtimeMinutes, page) stopped resolving: the Picture & sound panel, a film's
// "Ends at" and the arrow keys past a row's edge threw ReferenceErrors on Windows until REV 173.
const hasDeps = ["esbuild", "eslint", "globals"].every((m) => existsSync(join(repoRoot, "node_modules", m)));
const TARGETS = ["mobile", "tv", "desktop"];

// Names the plugin sets on globalThis itself and then reads bare, per target
const PLUGIN_GLOBALS = { tv: ["VERA_TV2"] };

// Names read only behind a `typeof x` check on the same line: the host page or another build may
// define them. Only these may be guarded; any other unresolved name fails, guarded or not.
const GUARDED = new Set(["StremioEnhancedAPI", "veraStreamCheck", "veraEpisodeAliases", "parental", "Buffer", "platform"]);

describe("built plugins have no unresolved names", {
    skip: !hasDeps && "node_modules/{esbuild,eslint,globals} not installed (run `npm ci` in repo root)",
}, () => {
    const lints = {};
    async function freeNames(code, target) {
        if (!lints[target]) {
            const { Linter } = await import("eslint");
            const { default: globals } = await import("globals");
            const linter = new Linter();
            const config = [{
                languageOptions: {
                    ecmaVersion: "latest",
                    sourceType: "script",
                    globals: {
                        ...globals.browser,
                        ...globals.es2024,
                        ...Object.fromEntries((PLUGIN_GLOBALS[target] || []).map((n) => [n, "writable"])),
                    },
                },
                rules: { "no-undef": "error" },
            }];
            lints[target] = (src) => linter.verify(src, config);
        }
        const lines = code.split("\n");
        const messages = lints[target](code);
        return {
            fatal: messages.filter((m) => m.fatal).map((m) => `line ${m.line}: ${m.message}`),
            // `typeof x < "u" && x` reads x only when it exists: no-undef still reports the second x
            unguarded: messages
                .filter((m) => m.ruleId === "no-undef")
                .map((m) => ({ name: /'([^']+)'/.exec(m.message)[1], line: m.line }))
                .filter(({ name, line }) => !(GUARDED.has(name) && new RegExp(`typeof ${name}\\b`).test(lines[line - 1])))
                .map(({ name, line }) => `${name} (line ${line}: ${lines[line - 1].trim().slice(0, 120)})`),
        };
    }

    for (const target of TARGETS) {
        test(`${target}: every free name in each built file is a browser global or an allowed typeof-guarded one`, async () => {
            const bundle = await buildTargetInMemory(target);
            assert.ok(bundle["dxbi.plugin.js"].length > 100000, `${target}: dxbi.plugin.js was built`);
            for (const [file, code] of Object.entries(bundle)) {
                const { fatal, unguarded } = await freeNames(code, target);
                assert.deepEqual(fatal, [], `${target}/${file}: parses`);
                assert.deepEqual(unguarded, [], `${target}/${file}: names read without a definition in scope`);
            }
        });
    }
});

// The Windows app's own code asks the plugin through window.__dxbi. The tests there use a made-up one, so a function that
// only the phone and TV builds have went unseen: no switch of viewer was noticed with a video open in mpv or VLC (#142).
test("the Windows app asks __dxbi only for what its build of the plugin has", { skip: !hasDeps && "run `npm ci` in repo root" }, async () => {
    const app = join(repoRoot, "app", "src");
    const code = readdirSync(app, { recursive: true }).filter((f) => /\.ts$/.test(f)).map((f) => readFileSync(join(app, f), "utf8"));
    const used = new Set(code.flatMap((c) => [...c.matchAll(/\b(?:__dxbi|dx)\)?\??\.(vera\w+)/g)].map((m) => m[1])));
    assert.ok(used.has("veraWatching"));
    const plugin = (await buildTargetInMemory("desktop"))["dxbi.plugin.js"];
    assert.deepEqual([...used].filter((name) => !new RegExp(`^\\s*${name}[:(]`, "m").test(plugin)), []);
});

// The plugin calls recommendation code through `veraSearch`, which hands each call on to vera/reco/*.
// A call with no hand-on is skipped by its `typeof … === "function"` check and does nothing: For You's
// seed never saw a new profile's first likes (activeLikedIds) until REV 173.
test("every veraSearch method the plugin reads is handed on in vera/search/index.js", () => {
    const plugin = readFileSync(join(repoRoot, "dxbi.plugin.js"), "utf8");
    const search = readFileSync(join(repoRoot, "vera", "search", "index.js"), "utf8");
    const used = new Set([...plugin.matchAll(/\bveraSearch\.(\w+)/g)].map((m) => m[1]));
    const missing = [...used].filter((name) => !new RegExp(`(?:^|[\\s{,])(?:async\\s+)?${name}\\s*[(:]`, "m").test(search));
    assert.deepEqual(missing, []);
});
