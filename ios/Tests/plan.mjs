// What a pull request's run (.github/workflows/ios.yml) needs a Mac for, test by test.
//
// Every screen test belongs to a part of the app: its file's name, ScreenTests+Search.swift is `search`, and the ones in
// ScreenTests.swift are `base`. What each test said last on each device is kept between the runs (said.mjs), with a word for
// the files it was run on. So:
//
// - A draft runs, on the iPhone, the tests of the parts that changed and the ones that failed. What failed on another device
//   runs again there. What one part does to another is left for the full run.
// - Ready for review runs every test on every device, and on the small iPhone in the largest text too (nothing has less room).
//   One only counts as passed before when the whole app, the shared parts and its own test are the same as then.
//
// `iPhone-tests: search testGallery` as a line in a draft's last commit says which to run instead: parts, tests, `all`, and
// `full` for the largest text too.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const FOLDERS = {
  Home: ["home"], Library: ["library"], Lumi: ["lumi"], Notices: ["notices"], Party: ["notices"], Profiles: ["profiles"], Search: ["search"],
  Settings: ["settings"], Setup: ["setup"], Stats: ["profiles"], Streams: ["title", "player"], Title: ["title"],
};
const ENGINE = { Play: ["player"], Updates: ["notices"], WhatsNew: ["notices"] };

/** The parts whose pictures a file is in. None: only read by people, by the unit tests, or by this */
export function partsOf(path, uses = () => []) {
  const name = basename(path);
  if (/^ios\/(README|INSTALL-PLAN)\.md$|^ios\/install\/|^ios\/Tests\/(Unit\/|(plan|said|made-from)\.mjs$)/.test(path)) return [];
  if (/\/MotionTests.*\.swift$/.test(path)) return ["motion"];
  const test = name.match(/^ScreenTests\+(\w+)\.swift$/);
  if (test) return [test[1].toLowerCase()];
  if (path.startsWith("ios/Tests/Fixtures/")) {
    const used = uses(name.replace(/\.json$/, ""));
    return used.length ? used : ["base"];
  }
  if (path.startsWith("ios/Dxbi/Player/")) return /Download/.test(name) ? ["downloads", "title"] : ["player"];
  if (/^Downloads/.test(name) && path.startsWith("ios/Dxbi/UI/Library/")) return ["downloads", "library"];
  const folder = path.match(/^ios\/Dxbi\/UI\/(\w+)\//);
  if (folder) return FOLDERS[folder[1]] ?? ["base"];
  const engine = path.match(/^ios\/Dxbi\/Engine\/(?:Stremio\+)?(\w+)\.swift$/);
  if (engine) return ENGINE[engine[1]] ?? (path.includes("Stremio+") ? FOLDERS[engine[1]] : null) ?? ["base"];
  return ["base"];
}

/** [tests]: each screen test's part. [words]: one for each part's files, and `app` for all of the app. */
export function parts(root) {
  const listed = execFileSync("git", ["ls-files", "-s", "--", "ios", ".github/workflows/ios.yml", "tv/app/src/main/res/font", "tv/app/src/mobile/assets/speech.bin"], { cwd: root, maxBuffer: 1 << 26, encoding: "utf8" })
    .split("\n").filter(Boolean).map((line) => ({ line, path: line.slice(line.indexOf("\t") + 1) }));
  const read = (path) => readFileSync(join(root, path), "utf8");
  const tests = {};
  const texts = {};
  for (const { path } of listed) {
    if (!/^ios\/Tests\/UI\/ScreenTests.*\.swift$/.test(path)) continue;
    const [part] = partsOf(path);
    texts[part] = read(path);
    for (const [, name] of texts[part].matchAll(/func (test\w+)\(/g)) tests[name] = part;
  }
  // (a made-up account can be another one with changes: `from`)
  const from = Object.fromEntries(listed.filter(({ path }) => path.startsWith("ios/Tests/Fixtures/")).map(({ path }) => [basename(path, ".json"), basename(JSON.parse(read(path)).from ?? "", ".json")]));
  const uses = (name) => {
    const within = [name];
    for (const one of within) for (const [other, base] of Object.entries(from)) if (base === one && !within.includes(other)) within.push(other);
    // (or put together: "lumi-player-\(name)")
    return Object.keys(texts).filter((part) => within.some((one) => texts[part].includes(`"${one}"`)
      || [...texts[part].matchAll(/"([a-z]+(?:-[a-z]+)*-)\\\(/g)].some(([, start]) => one.startsWith(start))));
  };
  const hashes = {};
  const add = (part, line) => (hashes[part] ??= createHash("sha256")).update(`${line}\n`);
  for (const { line, path } of listed) {
    for (const part of partsOf(path, uses)) add(part, line);
    if (!/^ios\/(Tests\/|install\/|(README|INSTALL-PLAN)\.md)|^\.github/.test(path)) add("app", line);
  }
  return { tests, words: Object.fromEntries(Object.entries(hashes).map(([part, hash]) => [part, hash.digest("hex").slice(0, 16)])) };
}

/** Evenly over as few Macs as it takes for none to test much longer than [most] seconds */
export function shared(tests, seconds, most = 1800) {
  const long = tests.map((test) => [test, seconds(test)]).sort((a, b) => b[1] - a[1]);
  const macs = Array.from({ length: Math.ceil(long.reduce((sum, [, s]) => sum + s, 0) / most) }, () => ({ tests: [], s: 0 }));
  for (const [test, s] of long) {
    const mac = macs.reduce((least, one) => (one.s < least.s ? one : least));
    mac.tests.push(test);
    mac.s += s;
  }
  return macs.map((mac) => mac.tests.sort());
}

/**
 * [now], [main]: parts() of this commit and of main (null: not known). [said]: said.mjs. [lab]: the word for everything the
 * unit tests are made from (made-from.mjs). [same]: screens and lab, whether they are as on main. [asked]: see above.
 * Each Mac's `tests` can also have `units` and `motion` (the clip) in it: ios/Tests/lab.sh.
 */
export function plan({ kind, now, main, said = {}, lab, same, asked }) {
  const names = Object.keys(now.tests);
  const last = (device, test) => said[device]?.[test];
  const asks = kind === "short" && asked?.trim() ? asked.trim().split(/[\s,]+/) : null;
  for (const word of asks ?? []) {
    if (!["all", "full"].includes(word) && !now.tests[word] && !Object.values(now.tests).includes(word)) throw new Error(`iPhone-tests: no part or test "${word}"`);
  }

  const passed = (device, test, largest) => {
    const was = last(device, test);
    const part = test === "motion" ? "motion" : now.tests[test];
    return !!was?.ok && was.app === now.words.app && was.base === now.words.base && was.part === now.words[part] && (!largest || was.full);
  };
  const needs = (device) => {
    const largest = kind === "full" && device === "small";
    if (kind === "full") return { full: largest, tests: same.screens ? [] : [...names, ...(device === "iphone" ? ["motion"] : [])].filter((test) => !passed(device, test, largest)) };
    if (asks) return { full: asks.includes("full"), tests: device === "iphone" ? names.filter((test) => ["all", test, now.tests[test]].some((word) => asks.includes(word))) : [] };
    const failed = names.filter((test) => last(device, test)?.ok === false);
    const changed = device !== "iphone" || same.screens ? [] : names.filter((test) => {
      const was = last(device, test);
      return was ? was.part !== now.words[now.tests[test]] : !main || main.words[now.tests[test]] !== now.words[now.tests[test]];
    });
    return { full: failed.some((test) => last(device, test).full), tests: names.filter((test) => failed.includes(test) || changed.includes(test)) };
  };

  const units = !same.lab && !(last("iphone", "units")?.ok && last("iphone", "units").lab === lab);
  return ["iphone", "small", "ipad"].flatMap((device) => {
    const { full, tests } = needs(device);
    const seconds = (test) => {
      const was = last(device, test) ?? last("iphone", test);
      return ((was?.s ?? (test === "motion" ? 300 : 45)) / (was?.full ? 2 : 1)) * (full ? 2 : 1);
    };
    const macs = shared(tests, seconds);
    // (the unit tests run on the iPhone only: next to its first screens, or by themselves)
    if (units && device === "iphone") macs.length ? macs[0].unshift("units") : macs.push(["units"]);
    return macs.map((list, at) => ({ device, part: `${at + 1}`, full: full ? "full" : "", tests: list.join(" ") }));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { KIND, SCREENS, MAIN_SCREENS, LAB, MAIN_LAB, ASKED, MAIN = "../main", SAID = "ios/build/said.json" } = process.env;
  // (nothing known about it is never "the same")
  if (!KIND || !SCREENS || !LAB) throw new Error("KIND, SCREENS and LAB");
  console.log(JSON.stringify(plan({
    kind: KIND, lab: LAB, asked: ASKED,
    now: parts(process.cwd()),
    main: MAIN_SCREENS && existsSync(MAIN) ? parts(MAIN) : null,
    said: existsSync(SAID) ? JSON.parse(readFileSync(SAID, "utf8")) : {},
    same: { screens: SCREENS === MAIN_SCREENS, lab: LAB === MAIN_LAB },
  })));
}
