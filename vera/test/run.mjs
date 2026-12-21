// Cross-platform runner for all Vera Node tests under vera/test/**/*.test.mjs.
// Avoids shell/Node glob differences between Windows (cmd/PowerShell) and Linux CI (bash, Node 22+).
//
// Usage:
//   npm test
//   node vera/test/run.mjs
//   node vera/test/run.mjs --test-name-pattern="playback"
//   node vera/test/run.mjs vera/test/bridge/playback-session.test.mjs
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const testRoot = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testRoot, "../..");

function collectTests(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTests(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".test.mjs")) {
      out.push(relative(repoRoot, full));
    }
  }
  return out;
}

const extraArgs = process.argv.slice(2);
const hasExplicitTargets = extraArgs.some(
  (arg) => !arg.startsWith("-") && (arg.endsWith(".mjs") || arg.endsWith(".js") || existsSync(resolve(repoRoot, arg)))
);
const targets = hasExplicitTargets ? [] : collectTests(testRoot).sort();

if (!hasExplicitTargets && targets.length === 0) {
  console.error("vera/test/run.mjs: no *.test.mjs files found under vera/test/");
  process.exit(1);
}

const res = spawnSync(process.execPath, ["--test", ...extraArgs, ...targets], {
  cwd: repoRoot,
  stdio: "inherit",
});

if (res.error) {
  console.error(res.error);
  process.exit(1);
}
process.exit(res.status ?? 1);
