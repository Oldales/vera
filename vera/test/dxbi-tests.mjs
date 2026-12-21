// Runs the standalone upstream dx.bi tests in tools/*-test.mjs directly against this repository.
// (Tests that require a built Electron app, mpv binary, or live Stremio instance are excluded.)
//
//   node vera/test/dxbi-tests.mjs
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const STANDALONE = [
  "anime-links-test.mjs",
  "device-clock-test.mjs",
  "engine-contract-test.mjs",
  "engine-test.mjs",
  "integrity-test.mjs",
  "metadata-language-test.mjs",
  "party-roles-test.mjs",
  "quick-play-test.mjs",
  "starter-addons-test.mjs",
  "subtitle-drop-test.mjs",
  "sync-older-service-test.mjs",
  "viewer-claim-test.mjs",
  "viewer-merge-test.mjs",
  "viewer-progress-test.mjs",
];

let failed = 0, passed = 0;
for (const file of STANDALONE) {
  const path = join(root, "tools", file);
  if (!existsSync(path)) {
    failed++;
    console.log(`FAIL ${file}: missing`);
    continue;
  }
  const r = spawnSync(process.execPath, [join("tools", file)], { cwd: root, encoding: "utf8", timeout: 180000 });
  if (r.status === 0) {
    passed++;
    console.log(`ok   ${file}`);
  } else {
    failed++;
    const out = `${r.stdout || ""}${r.stderr || ""}${r.error ? String(r.error) : ""}`.trim();
    console.log(`FAIL ${file}\n${out.split("\n").slice(-25).map((l) => "     " + l).join("\n")}`);
  }
}
console.log(`\nCore dx.bi tests on Vera: ${passed} pass, ${failed} failed`);
process.exit(failed ? 1 : 0);
