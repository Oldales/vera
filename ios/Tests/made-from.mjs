// One word for everything something is made from. Two commits with the same word give the same result, so what was made or
// tested once is kept under it (.github/workflows/ios.yml, ios-engine.yml). By the files' contents, never by commit or
// branch.
//
//   node ios/Tests/made-from.mjs lab      a run of ios/Tests/lab.sh: the app, its tests, the page's bundles and the shared
//                                         engine. Needs the bundles: node vera/build-bundles.mjs --target mobile --out vera/dist/mobile
//   node ios/Tests/made-from.mjs engine   the shared engine by itself (ios/engine.sh)
//   node ios/Tests/made-from.mjs tests    Android's tests on it (tv/engine-ios/tests.txt)
//
// Not in it: the Xcode and iOS of GitHub's Macs, which only a Mac can tell.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const kotlin = (set) => `tv/app/src/${set}/java/com/notdxbi/dxbi/tv`;
const BUNDLES = "vera/dist/mobile";

/** What git keeps of it: files, whole folders, and with ":!" what isn't part of it */
export function sources(what) {
  const listed = (list, set) =>
    readFileSync(join(root, "tv/engine-ios", list), "utf8").split(/\r?\n/).filter((line) => line && !line.startsWith("#")).map((file) => `${kotlin(set)}/${file}`);
  const engine = ["ios/engine.sh", "tv/engine-ios", "tv/gradle/wrapper", ...listed("files.txt", "main")];
  if (what === "engine") return engine;
  if (what === "tests") return [...engine, ...listed("tests.txt", "test"), "vera/test/fixtures"];
  if (what === "lab") return ["ios", ":!ios/README.md", ".github/workflows/ios.yml", "tv/app/src/main/res/font", ...engine];
  throw new Error("lab, engine or tests");
}

export function madeFrom(what) {
  // (mode, contents and name of each)
  const hash = createHash("sha256").update(execFileSync("git", ["ls-files", "-s", "--", ...sources(what)], { cwd: root, maxBuffer: 1 << 26 }));
  if (what === "lab") {
    const bundles = readdirSync(join(root, BUNDLES)).sort();
    if (!bundles.includes("dxbi-engine.js")) throw new Error(`no bundles in ${BUNDLES}`);
    for (const name of bundles) hash.update(`${name}\0`).update(readFileSync(join(root, BUNDLES, name)));
  }
  return hash.digest("hex").slice(0, 32);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(madeFrom(process.argv[2]));
