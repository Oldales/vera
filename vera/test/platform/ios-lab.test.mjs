// The iPhone app's made-up accounts (ios/Tests/Fixtures, ios/Dxbi/Engine/Fixture.swift): nothing real in them, and
// nothing of them in the app people install.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sources } from "../../../ios/Tests/made-from.mjs";
import { parts, partsOf, plan, shared } from "../../../ios/Tests/plan.mjs";
import { remember, results } from "../../../ios/Tests/said.mjs";
import { repoRoot } from "../repo.mjs";

const read = (path) => readFileSync(join(repoRoot, path), "utf8").replace(/\r\n/g, "\n");
const folder = "ios/Tests/Fixtures";
const files = readdirSync(join(repoRoot, folder));
const GUARD = "#if DEBUG && targetEnvironment(simulator)";

const strings = (value, key = "") =>
  typeof value === "string" ? [[key, value]] : value && typeof value === "object" ? Object.entries(value).flatMap(([k, v]) => strings(v, Array.isArray(value) ? key : k)) : [];

function* titles(value) {
  if (!value || typeof value !== "object") return;
  if (typeof value.type === "string" && typeof value.id === "string" && "poster" in value) yield value;
  for (const inner of Object.values(value)) yield* titles(inner);
}

test("made-up accounts hold no web address, no real title and no picture that isn't drawn", () => {
  assert.ok(files.length > 0);
  for (const file of files) {
    const fixture = JSON.parse(read(`${folder}/${file}`));
    if (fixture.from) assert.ok(existsSync(join(repoRoot, folder, fixture.from)), `${file}: no ${fixture.from}`);
    for (const [key, text] of strings(fixture)) {
      if (key === "transportUrl") assert.match(text, /^https:\/\/[a-z.]+\.invalid\//, `${file}: ${text}`);
      else assert.doesNotMatch(text, /https?:/i, `${file}: ${key}`);
      if (["poster", "background", "logo", "still", "thumbnail", "photo", "image"].includes(key)) assert.match(text, /^(drawn:(poster|wide|logo|art):.+)?$/, `${file}: ${key}`);
      if (key === "email") assert.match(text, /@example\.com$/);
      // (real IMDb ids are far below these)
      for (const id of text.match(/\btt\d+/g) ?? []) assert.match(id, /^tt999999\d\d$/, `${file}: ${id}`);
    }
    // (a tt title without its own picture would ask the web for one: Models.swift)
    for (const title of titles(fixture)) {
      if (title.id.startsWith("tt")) for (const key of ["poster", "background", "logo"]) assert.ok(title[key], `${file}: ${title.id} has no ${key}`);
    }
  }
});

// A passed run is handed on to a commit made from the same files (.github/workflows/ios.yml): one left out here would let a
// change to it go unseen
test("a run is only the same again when everything the app is built from is", () => {
  const within = (path, set) => set.filter((s) => !s.startsWith(":!")).some((s) => path === s || path.startsWith(`${s}/`));
  const lab = sources("lab");
  for (const what of ["lab", "screens", "engine", "tests"]) {
    for (const path of sources(what)) assert.ok(existsSync(join(repoRoot, path.replace(/^:!/, ""))), `${what}: no ${path}`);
  }
  // (from outside ios/. The bundles aren't in git: their contents are added)
  const outside = [...read("ios/project.yml").matchAll(/path: \.\.\/(\S+)/g)].map((found) => found[1]);
  assert.ok(outside.length > 4);
  for (const path of outside) assert.ok(path.startsWith("vera/dist/mobile/") || within(path, lab), `project.yml: ${path}`);
  for (const [, path] of read("ios/engine.sh").replace(/^\s*#.*/gm, "").matchAll(/\b((?:ios|tv)\/[\w./-]+)/g)) {
    if (/^ios\/build|\/dxbi\/tv\/$|engine-ios\/framework\/build/.test(path)) continue;
    assert.ok(within(path, sources("engine")), `engine.sh: ${path}`);
  }
  // (a failure inside an echo is no failure to the shell: the word would be empty, and pass for every later change)
  for (const file of ["ios", "ios-engine"]) assert.doesNotMatch(read(`.github/workflows/${file}.yml`), /echo .*made-from/, file);
  assert.deepEqual(lab.filter((path) => path.startsWith(":!")), [":!ios/README.md", ":!ios/INSTALL-PLAN.md", ":!ios/install"], "only what no build reads is left out");
});

// (sources("screens") leaves the page's bundles and the shared engine out)
test("no picture can hold anything of the page or the shared engine", () => {
  assert.deepEqual(sources("lab").filter((path) => !sources("screens").includes(path)), sources("engine"), "nothing else is left out");
  assert.deepEqual(sources("screens").filter((path) => !sources("lab").includes(path)), [":!ios/Tests/Unit"]);

  // every screen test starts the app on a made-up account…
  const ui = readdirSync(join(repoRoot, "ios/Tests/UI")).map((file) => [file, read(`ios/Tests/UI/${file}`)]);
  for (const [file, text] of ui) {
    if (file !== "FixtureCase.swift") assert.doesNotMatch(text, /launchArguments|XCUIApplication\(\)/, `${file}: open it with FixtureCase's open()`);
  }
  const start = read("ios/Tests/UI/FixtureCase.swift");
  assert.match(start, /app\.launchArguments = \["-VeraFixture", file\.path/);
  assert.equal(start.match(/app\.launchArguments = /g).length, 1);
  assert.equal(start.match(/\.launch\(\)/g).length, 1);

  // …which stands in for the page and for the engine
  const page = read("ios/Dxbi/Engine/Page.swift");
  assert.match(page, /if let fixture = VeraFixture\.current \{\n\s*fixture\.start\(self\)\n\s*return\n\s*\}\n\s*#endif\n\s*webView\.load\(/);
  assert.match(page, /if let fixture = VeraFixture\.current \{ return try await fixture\.call\(/);
  assert.match(read("ios/Dxbi/Shared/VeraShared.swift"), /if UserDefaults\.standard\.string\(forKey: "VeraFixture"\) != nil \{ return FixtureEngine\(\) \}\n\s*#endif\n\s*return KotlinEngine\(\)/);

  // and no screen gets at either any other way
  for (const file of readdirSync(join(repoRoot, "ios/Dxbi"), { recursive: true }).map((name) => String(name).replaceAll("\\", "/"))) {
    if (!file.endsWith(".swift")) continue;
    const code = read(`ios/Dxbi/${file}`).replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
    if (file !== "Shared/SharedEngine.swift") assert.doesNotMatch(code, /import VeraEngine/, file);
    if (!/^Shared\/(SharedEngine|VeraShared)\.swift$/.test(file)) assert.doesNotMatch(code, /\bKotlinEngine\(/, file);
    if (file !== "Engine/Page.swift") assert.doesNotMatch(code, /"dxbi[\w.-]*(\.js)?", withExtension|"dxbi[\w.-]*\.js"/, file);
    // (this version's notes: only for someone who had Vera before, which a made-up account never did)
    if (file !== "UI/Notices/WhatsNewView.swift") assert.doesNotMatch(code, /"whats-new/, file);
  }
});

// (ios/Tests/plan.mjs, on an app of two parts)
const app = (changed = {}) => ({ tests: { testAround: "base", testHome: "home", testRow: "home", testSearch: "search" }, words: { app: "a", base: "b", home: "h", search: "s", motion: "m", ...changed } });
const pass = (test, more) => ({ ok: true, full: false, s: 40, app: "a", base: "b", part: app().words[test === "motion" ? "motion" : app().tests[test]], ...more });
const all = (more) => Object.fromEntries(["testAround", "testHome", "testRow", "testSearch"].map((test) => [test, pass(test, more)]));
const units = { ok: true, lab: "l" };
const macs = (kind, { now = app(), main = app({ app: "x", base: "x", home: "x", search: "x" }), said = {}, same = {}, lab = "l", asked } = {}) =>
  plan({ kind, now, main, said, lab, asked, same: { screens: false, lab: false, ...same } }).map(({ device, full, tests }) => `${device}${full && " full"}: ${tests}`);

test("a draft runs what changed and what failed, on the iPhone", () => {
  assert.deepEqual(macs("short"), ["iphone: units testAround testHome testRow testSearch"], "nothing known yet");
  const passed = { iphone: { units, ...all() } };
  assert.deepEqual(macs("short", { said: passed }), []);
  // only Search changed since; or only on this branch
  assert.deepEqual(macs("short", { said: passed, now: app({ app: "a2", search: "s2" }), lab: "l2" }), ["iphone: units testSearch"]);
  assert.deepEqual(macs("short", { main: app({ search: "x" }), said: { iphone: { units } } }), ["iphone: testSearch"]);
  // a shared file: its own tests, the others in the full run
  assert.deepEqual(macs("short", { said: passed, now: app({ app: "a2", base: "b2" }) }), ["iphone: testAround"]);
  // what failed, whatever changed. On the device and at the size it did
  const failed = { iphone: { units, ...all(), testRow: pass("testRow", { ok: false }) }, ipad: { ...all(), testHome: pass("testHome", { ok: false }) }, small: { testAround: pass("testAround", { ok: false, full: true }) } };
  assert.deepEqual(macs("short", { said: failed }), ["iphone: testRow", "small full: testAround", "ipad: testHome"]);
  assert.deepEqual(macs("short", { said: { iphone: { ...all(), units: { ok: false, lab: "l" } } } }), ["iphone: units"]);
  // the page or the engine alone changed: that's in no picture
  assert.deepEqual(macs("short", { same: { screens: true } }), ["iphone: units"]);
  assert.deepEqual(macs("short", { same: { screens: true, lab: true } }), []);
  assert.deepEqual(macs("short", { main: null, said: { iphone: { units } } }), ["iphone: testAround testHome testRow testSearch"], "main isn't known");
});

test("a draft's last commit can say which tests to run", () => {
  const said = { iphone: { units } };
  assert.deepEqual(macs("short", { said, asked: "home" }), ["iphone: testHome testRow"]);
  assert.deepEqual(macs("short", { said, asked: "testSearch, base full" }), ["iphone full: testAround testSearch"]);
  assert.deepEqual(macs("short", { said, asked: "all" }), ["iphone: testAround testHome testRow testSearch"]);
  assert.throws(() => macs("short", { asked: "serach" }), /serach/);
  // never fewer once it's ready
  assert.deepEqual(macs("full", { said, asked: "home" }), macs("full", { said }));
});

test("ready for review is every test on every device, unless it passed on these very files", () => {
  const every = "testAround testHome testRow testSearch";
  assert.deepEqual(macs("full"), [`iphone: units motion ${every}`, `small full: ${every}`, `ipad: ${every}`]);
  const passed = { iphone: { units, ...all(), motion: pass("motion") }, small: all({ full: true }), ipad: all() };
  assert.deepEqual(macs("full", { said: passed }), []);
  // the largest text wasn't there
  assert.deepEqual(macs("full", { said: { ...passed, small: all() } }), [`small full: ${every}`]);
  // one test was put right: that one, everywhere. Anything of the app or the shared parts: all of them
  assert.deepEqual(macs("full", { said: passed, now: app({ search: "s2" }) }), ["iphone: testSearch", "small full: testSearch", "ipad: testSearch"]);
  for (const now of [app({ app: "a2" }), app({ base: "b2" })]) assert.deepEqual(macs("full", { said: passed, now }), [`iphone: motion ${every}`, `small full: ${every}`, `ipad: ${every}`]);
  assert.deepEqual(macs("full", { said: { ...passed, ipad: { ...all(), testRow: pass("testRow", { ok: false }) } } }), ["ipad: testRow"]);
});

test("the tests are shared over the Macs, each once, and none has much more than the others", () => {
  const seconds = { a: 1200, b: 900, c: 600, d: 600, e: 300, f: 30 };
  const over = shared(Object.keys(seconds), (test) => seconds[test]);
  assert.deepEqual(over.flat().sort(), Object.keys(seconds));
  assert.equal(over.length, 3);
  for (const one of over) assert.ok(one.reduce((sum, test) => sum + seconds[test], 0) <= 1800);
  assert.deepEqual(shared([], () => 1), []);
});

test("every file of the iPhone app belongs to a part that has tests", () => {
  const now = parts(repoRoot);
  assert.ok(Object.keys(now.tests).length > 80);
  const known = new Set([...Object.values(now.tests), "motion"]);
  for (const name of Object.keys(now.words)) assert.ok(name === "app" || known.has(name), name);
  for (const file of readdirSync(join(repoRoot, "ios/Dxbi"), { recursive: true }).map((name) => `ios/Dxbi/${String(name).replaceAll("\\", "/")}`)) {
    if (!file.endsWith(".swift")) continue;
    for (const part of partsOf(file)) assert.ok(known.has(part), `${file}: ${part}`);
    assert.ok(partsOf(file).length, `${file} is in no part`);
  }
  // (a folder nobody put in a part counts as shared, which most drafts don't test much of)
  for (const folder of readdirSync(join(repoRoot, "ios/Dxbi/UI"))) if (folder !== "Base") assert.notDeepEqual(partsOf(`ios/Dxbi/UI/${folder}/X.swift`), ["base"], `UI/${folder}: say in plan.mjs which tests open it`);
  assert.deepEqual(partsOf("ios/Dxbi/Engine/Stremio+Search.swift"), ["search"]);
  assert.deepEqual(partsOf("ios/Dxbi/Engine/Page.swift"), ["base"]);
  assert.deepEqual(partsOf("ios/Tests/lab.sh"), ["base"]);
  assert.deepEqual(partsOf("ios/Tests/Unit/HomeTests.swift"), []);
  for (const site of ["ios/install/setup.html", "ios/install/screens/trust.png", "ios/INSTALL-PLAN.md"]) assert.deepEqual(partsOf(site), [], `${site}: the website is in no picture`);
  assert.doesNotMatch(readFileSync(join(repoRoot, "ios/project.yml"), "utf8"), /\binstall\//, "and the app is built without it");
  assert.deepEqual(partsOf("ios/Tests/Fixtures/home-moods.json", (name) => (name === "home-moods" ? ["home"] : [])), ["home"]);
});

test("what a test said last is kept, and a run that was stopped says nothing of the rest", () => {
  const line = (name, how) => `t = 1s noise Test Case '-[DxbiUITests.ScreenTests ${name}]' ${how} (12.6 seconds).\n`;
  assert.deepEqual(results([line("testHome", "failed") + line("testRow", "passed"), line("testHome", "passed")]), { testHome: { ok: true, s: 13 }, testRow: { ok: true, s: 13 } });

  const mac = { device: "iphone", part: "1", full: "", tests: "units testHome testRow testSearch", logs: [line("testHome", "passed") + line("testRow", "failed")], marks: ["units-passed"] };
  const before = { iphone: { testAround: pass("testAround"), testGone: pass("testHome"), testSearch: pass("testSearch") } };
  const said = (cancelled, more) => remember(before, { macs: [{ ...mac, ...more }], now: app(), lab: "l", cancelled });
  assert.deepEqual(said(false).iphone, {
    testAround: pass("testAround"), units, testHome: pass("testHome", { s: 13 }), testRow: pass("testRow", { s: 13, ok: false }),
    testSearch: { ok: false, full: false, app: "a", base: "b", part: "s" },
  });
  assert.deepEqual(said(true).iphone.testSearch, pass("testSearch"));
  assert.equal(said(true, { marks: [] }).iphone.units, undefined);
  assert.equal(said(false, { marks: [] }).iphone.units.ok, false);
  // (a Mac that never started, or left nothing)
  assert.deepEqual(said(false, { logs: undefined }).iphone, { testAround: pass("testAround"), testSearch: pass("testSearch") });
});

test("nothing counts as known when it can't be told", () => {
  const cli = (env) => spawnSync(process.execPath, [join(repoRoot, "ios/Tests/plan.mjs")], { cwd: repoRoot, env: { ...process.env, MAIN: "nowhere", SAID: "nowhere", ...env }, encoding: "utf8", maxBuffer: 1 << 24 });
  const words = { KIND: "full", SCREENS: "a", LAB: "b" };
  // (the step that looks at main failed)
  const listed = JSON.parse(cli({ ...words, MAIN_SCREENS: "", MAIN_LAB: "" }).stdout);
  const names = Object.keys(parts(repoRoot).tests).sort();
  for (const [device, more] of [["iphone", ["motion", "units"]], ["small", []], ["ipad", []]]) {
    assert.deepEqual(listed.filter((mac) => mac.device === device).flatMap((mac) => mac.tests.split(" ")).sort(), [...more, ...names].sort(), device);
  }
  assert.deepEqual(JSON.parse(cli({ ...words, MAIN_SCREENS: "a", MAIN_LAB: "b" }).stdout), []);
  assert.notEqual(cli({ ...words, SCREENS: "", MAIN_SCREENS: "" }).status, 0, "no word is not the same word");
});

// (said.mjs keeps what the marks say)
test("lab.sh runs what it's asked for, and the unit tests and the clip each pass by themselves", () => {
  const script = read("ios/Tests/lab.sh");
  const end = script.slice(script.indexOf("# What to run: all of it"));
  assert.ok(end.length > 500 && end.length < script.length);
  // (the script's own last part, with its tests made up)
  const lab = (name, { full = "", tests = "", fails = "" } = {}) => {
    const folder = mkdtempSync(join(tmpdir(), "vera-lab-"));
    const made = `set -uo pipefail
lab=. name=${name} full=${full} failed=0 device=x VERA_TESTS="${tests}"
step() { :; }
xcrun() { echo clip > motion.mp4; }
kill() { :; }
run() { echo "ran $*"; mkdir -p "$name"; case $1 in units) : > "$name/unit.png";; screens) case " ${fails} " in *" nothing "*) ;; *) : > "$name/home.png";; esac;; esac; case " ${fails} " in *" $1 "*) failed=1;; esac; return 0; }
${end}`;
    const ran = spawnSync("bash", ["-s"], { cwd: folder, input: made, encoding: "utf8" });
    const said = [[...ran.stdout.matchAll(/^ran (\w+)/gm)].map((m) => m[1]).join(" "), ran.status === 0, readdirSync(folder).filter((f) => f.endsWith("-passed")).sort().join(" ")];
    said.only = [...ran.stdout.matchAll(/ScreenTests\/(\w+)/g)].map((m) => m[1]).join(" ");
    rmSync(folder, { recursive: true, force: true });
    return said;
  };
  const same = (got, ...want) => assert.deepEqual([...got], want);
  same(lab("iphone"), "units screens", true, "units-passed");
  same(lab("iphone", { fails: "units" }), "units screens", false, "");
  same(lab("iphone", { fails: "screens" }), "units screens", false, "units-passed");
  same(lab("iphone", { full: "full" }), "units screens motion", true, "motion-passed units-passed");
  same(lab("iphone", { full: "full", fails: "motion" }), "units screens motion", false, "units-passed");
  same(lab("ipad", { full: "full" }), "screens", true, "");
  // (tests that passed and took nothing. A unit test's own picture isn't one of theirs)
  same(lab("iphone", { fails: "nothing" }), "units screens", false, "units-passed");
  // (what plan.mjs asks for)
  same(lab("iphone", { tests: "units" }), "units", true, "units-passed");
  same(lab("iphone", { tests: "motion" }), "motion", true, "motion-passed");
  const some = lab("small", { full: "full", tests: "testHome testRow" });
  same(some, "screens", true, "");
  assert.equal(some.only, "testHome testRow");
  same(lab("ipad", { tests: "testHome", fails: "screens" }), "screens", false, "");
});

test("only a debug build for the simulator can open on a made-up account", () => {
  const fixture = read("ios/Dxbi/Engine/Fixture.swift");
  assert.ok(fixture.startsWith(`${GUARD}\n`) && fixture.trimEnd().endsWith("#endif"));
  assert.equal(fixture.match(/^#(if|else|endif)/gm).length, 2, "one block, the whole file");
  for (const file of readdirSync(join(repoRoot, "ios/Dxbi"), { recursive: true }).map(String)) {
    if (!file.endsWith(".swift") || file.endsWith("Fixture.swift")) continue;
    let guarded = false;
    for (const line of read(join("ios/Dxbi", file)).split("\n")) {
      const at = line.trim();
      if (at.startsWith("#if")) guarded = at === GUARD;
      else if (at.startsWith("#else") || at.startsWith("#endif")) guarded = false;
      else if (/\bVeraFixture\b/.test(at)) assert.ok(guarded, `${file}: ${at}`);
    }
  }
  assert.doesNotMatch(read("ios/project.yml").split("  DxbiTests:")[0], /Fixtures/, "the app's own files");
});
