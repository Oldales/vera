// The iPhone app's made-up accounts (ios/Tests/Fixtures, ios/Dxbi/Engine/Fixture.swift): nothing real in them, and
// nothing of them in the app people install.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sources } from "../../../ios/Tests/made-from.mjs";
import { plan } from "../../../ios/Tests/plan.mjs";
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
  assert.deepEqual(lab.filter((path) => path.startsWith(":!")), [":!ios/README.md"], "only what no build reads is left out");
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

test("a Mac only for what's new, and never fewer when something isn't known", () => {
  const [yes, no] = [[true, true], [false, false]];
  const none = { iphone: no, small: no, ipad: no, units: false };
  const differs = { screens: false, lab: false };
  const said = (kind, passed, same) => plan({ kind, passed: { ...none, ...passed }, same: { ...differs, ...same } }).map(({ device, half, only }) => device + (half || `:${only}`));

  assert.deepEqual(said("full"), ["iphone1", "iphone2", "small1", "small2", "ipad1", "ipad2"]);
  assert.deepEqual(said("short"), ["iphone1", "iphone2"]);
  // the same files again
  assert.deepEqual(said("full", { iphone: yes, small: yes, ipad: yes, units: true }), []);
  // main came in with a change to the page only
  assert.deepEqual(said("full", { iphone: yes, small: yes, ipad: yes }), ["iphone:units"]);
  // one half failed the time before
  assert.deepEqual(said("full", { iphone: yes, units: true, small: yes, ipad: [true, false] }), ["ipad2"]);
  assert.deepEqual(said("short", { iphone: [false, true], units: true }), ["iphone1"]);
  // the unit tests go with the first half, or by themselves
  assert.deepEqual(said("short", { iphone: [true, false] }), ["iphone:units", "iphone2"]);
  // the pull request leaves the app as it is on main, and changes the page, or nothing that counts
  assert.deepEqual(said("full", {}, { screens: true }), ["iphone:units"]);
  assert.deepEqual(said("full", {}, { screens: true, lab: true }), []);
  // changed pictures are taken whatever the unit tests did
  assert.deepEqual(said("short", { units: true }), ["iphone1", "iphone2"]);

  const cli = (env) => spawnSync(process.execPath, [join(repoRoot, "ios/Tests/plan.mjs")], { env: { ...process.env, ...env }, encoding: "utf8" });
  const words = { KIND: "full", SCREENS: "a", LAB: "b" };
  const everything = ["iphone", "small", "ipad"].flatMap((device) => ["1", "2"].map((half) => ({ device, half, only: "" })));
  // (the step that looks at main failed)
  assert.deepEqual(JSON.parse(cli({ ...words, MAIN_SCREENS: "", MAIN_LAB: "" }).stdout), everything);
  assert.deepEqual(JSON.parse(cli({ ...words, MAIN_SCREENS: "a", MAIN_LAB: "b" }).stdout), []);
  assert.notEqual(cli({ ...words, SCREENS: "", MAIN_SCREENS: "" }).status, 0, "no word is not the same word");
});

test("the two halves together are every screen test, each once", () => {
  const script = read("ios/Tests/lab.sh");
  const screens = script.slice(script.indexOf("screens() {"), script.indexOf("\n}\n", script.indexOf("screens() {")) + 3);
  const half = (n) => spawnSync("bash", ["-s"], { cwd: join(repoRoot, "ios"), input: `half=${n}\n${screens}\nscreens\n`, encoding: "utf8" }).stdout.split(/\r?\n/).filter(Boolean);
  const tests = readdirSync(join(repoRoot, "ios/Tests/UI")).filter((f) => /^ScreenTests.*\.swift$/.test(f))
    .flatMap((f) => [...read(`ios/Tests/UI/${f}`).matchAll(/func (test\w+)\(/g)].map((m) => `DxbiUITests/ScreenTests/${m[1]}`)).sort();
  const [first, second] = [half(1), half(2)];
  assert.ok(tests.length > 50);
  assert.deepEqual([...first, ...second].sort(), tests);
  assert.ok(Math.abs(first.length - second.length) <= 1);
  assert.deepEqual(half(""), ["DxbiUITests/ScreenTests"]);
});

// (.github/workflows/ios.yml keeps what these say passed, under what each is made from)
test("the unit tests and the pictures each pass by themselves, and only when they do", () => {
  const script = read("ios/Tests/lab.sh");
  const end = script.slice(script.indexOf("# The screen tests of this half"));
  assert.ok(end.length > 500 && end.length < script.length);
  // (the script's own last part, with its tests made up)
  const lab = (args, fails, half = "") => {
    const folder = mkdtempSync(join(tmpdir(), "vera-lab-"));
    const [name, how = ""] = args;
    const made = `set -uo pipefail
lab=. name=${name} full=${how === "units" ? "" : how} units=${how === "units" ? "yes" : ""} failed=0 device=x half=${half}
step() { :; }
xcrun() { : > motion.mp4; echo clip > motion.mp4; }
kill() { :; }
run() { echo "ran $1"; mkdir -p "$name"; case $1 in units) : > "$name/unit.png";; screens*) case " ${fails} " in *" nothing "*) ;; *) : > "$name/home.png";; esac;; esac; case " ${fails} " in *" $1 "*) failed=1;; esac; return 0; }
${end}`;
    const ran = spawnSync("bash", ["-s"], { cwd: folder, input: made, encoding: "utf8" });
    const said = { ran: [...ran.stdout.matchAll(/^ran (\w+)/gm)].map((m) => m[1]).join(" "), ok: ran.status === 0, kept: readdirSync(folder).filter((f) => f.endsWith("-passed")).sort().join(" ") };
    rmSync(folder, { recursive: true, force: true });
    return said;
  };
  assert.deepEqual(lab(["iphone"], ""), { ran: "units screens", ok: true, kept: "pictures-passed units-passed" });
  assert.deepEqual(lab(["iphone"], "units"), { ran: "units screens", ok: false, kept: "pictures-passed" });
  assert.deepEqual(lab(["iphone"], "screens"), { ran: "units screens", ok: false, kept: "units-passed" });
  assert.deepEqual(lab(["iphone", "full"], "motion"), { ran: "units screens motion", ok: false, kept: "units-passed" });
  assert.deepEqual(lab(["iphone", "units"], ""), { ran: "units", ok: true, kept: "units-passed" });
  assert.deepEqual(lab(["iphone", "units"], "units"), { ran: "units", ok: false, kept: "" });
  // (tests that passed and took nothing. A unit test's own picture isn't one of theirs)
  assert.deepEqual(lab(["iphone"], "nothing"), { ran: "units screens", ok: false, kept: "units-passed" });
  assert.deepEqual(lab(["ipad"], "nothing"), { ran: "screens", ok: false, kept: "" });
  assert.deepEqual(lab(["ipad", "full"], ""), { ran: "screens", ok: true, kept: "pictures-passed" });
  assert.deepEqual(lab(["ipad", "full"], "screens"), { ran: "screens", ok: false, kept: "" });
  // (halves: the unit tests with the first, the clip with the second)
  assert.deepEqual(lab(["iphone", "full"], "", 1), { ran: "units screens1", ok: true, kept: "pictures-passed units-passed" });
  assert.deepEqual(lab(["iphone", "full"], "", 2), { ran: "screens2 motion", ok: true, kept: "pictures-passed" });
  assert.deepEqual(lab(["iphone"], "nothing", 2), { ran: "screens2", ok: false, kept: "" });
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
