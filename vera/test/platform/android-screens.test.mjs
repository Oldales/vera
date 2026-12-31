// The pictures of every Android screen (tools/android-screens.py): each page of the app is in them, they're taken again
// whenever the app changes, and the made-up account they show stays out of the app people install.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { repoRoot } from "../repo.mjs";

const read = (path) => readFileSync(join(repoRoot, path), "utf8").replace(/\r\n/g, "\n");
const under = (folder) => readdirSync(join(repoRoot, folder), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(repoRoot.length + 1).replaceAll("\\", "/"));
const steps = read("tv/app/src/androidTestMobile/java/com/notdxbi/dxbi/tv/lab/ScreenTests.kt");
const workflow = read(".github/workflows/android-screens.yml");
const tool = read("tools/android-screens.py");

// Each page of the NavHost (PhoneApp.kt, and StatsRoutes.kt for Your stats), and the test of ScreenTests.kt that opens it. null: it draws nothing yet
const PAGES = {
  "Tab.Home.route": "home",
  "search": "search",
  "Tab.Addons.route": "addons",
  "Tab.Profile.route": "profile",
  "share": "share",
  "share/code": "shareCode",
  "share/enter": "shareEnter",
  "title/{type}/{id}": "film",
  "downloads": "downloads",
  "library": "library",
  "customise": "editHome",
  "libraryCategories": "libraryCategories",
  "settings": "settings",
  "setup": "setupWizard",
  "STATS_ROUTE": "stats",
  "statsList/{list}": "statsYears",
  "statsDecade/{decade}": "statsYears",
  "statsHidden": "statsHistory",
  "story": null,
};

test("every page of the phone app is in the pictures", () => {
  const phone = "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone";
  const app = read(`${phone}/PhoneApp.kt`) + read(`${phone}/ui/stats/StatsRoutes.kt`);
  // (a NavGraphBuilder of its own in another file would hide its pages from this test)
  assert.deepEqual(under(phone).filter((path) => /\bcomposable\(/.test(read(path))).map((path) => path.split("/").pop()).sort(), ["PhoneApp.kt", "StatsRoutes.kt"]);
  const pages = [...app.matchAll(/\bcomposable\(\s*(?:"([^"?]+)|([A-Z][\w.]+))/g)].map((m) => m[1] ?? m[2]);
  assert.ok(pages.length > 10, "PhoneApp.kt's pages aren't found any more");
  assert.deepEqual([...new Set(pages)].sort(), Object.keys(PAGES).sort(), "a new page needs a step in ScreenTests.kt, and its line here");
  for (const [page, step] of Object.entries(PAGES)) {
    if (step) assert.match(steps, new RegExp(`@Test\\s+fun ${step}\\(`), `${page}: no test ${step}`);
  }
});

test("a picture's name is used once", () => {
  const names = [...steps.matchAll(/\b(?:shot|pages|moment|keep)\("([^"$]+)"\)/g)].map((m) => m[1]);
  assert.ok(names.length > 60);
  assert.deepEqual(names.filter((name, i) => names.indexOf(name) !== i), []);
});

const parsePyList = (name) => JSON.parse(tool.match(new RegExp(`^${name} = (\\[[\\s\\S]*?\\])`, "m"))[1]);

function findPython3() {
  for (const cmd of process.platform === "win32" ? ["python", "python3"] : ["python3", "python"]) {
    try {
      const major = execFileSync(cmd, ["-B", "-c", "import sys; print(sys.version_info[0])"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      if (major === "3") return cmd;
    } catch {}
  }
  throw new Error("Python 3 is required to run tools/android-screens.py tests");
}

test("the pictures are taken again at every change of the phone app, and called old by the same list", () => {
  const rawPaths = workflow.match(/paths:\n((?: {6}- .*\n)+)/)[1].split("\n").filter(Boolean).map((line) => line.slice(8).replaceAll('"', ""));
  const paths = rawPaths.map((path) => path.replace(/\/\*\*$/, ""));
  const app = parsePyList("APP").map((path) => path.replace(/^:(!|\(exclude,glob\))/, "!"));
  const labData = parsePyList("LAB_DATA");
  // (a change of how they're taken takes them again, but doesn't make them old)
  const how = parsePyList("HOW");
  assert.ok(how.every((path) => paths.includes(path)));
  assert.deepEqual(paths.filter((path) => !how.includes(path)).sort(), [...app, ...labData].sort());
  // Every entry in APP and LAB_DATA must exist, and directories use `/**` in the workflow while files don't
  for (const entry of [...app, ...labData]) {
    const neg = entry.startsWith("!");
    const rel = neg ? entry.slice(1) : entry;
    const full = join(repoRoot, rel);
    assert.ok(existsSync(full), `missing path in APP/LAB_DATA: ${rel}`);
    const expected = (neg ? "!" : "") + (statSync(full).isDirectory() ? `${rel}/**` : rel);
    assert.ok(rawPaths.includes(expected), `workflow path mismatch for ${entry} (expected ${expected})`);
  }
  // LAB_DATA must match Gradle's `write*Data` task inputs so Settings/Moods never drift
  const gradle = read("tv/app/build.gradle.kts");
  const dataBlock = gradle.match(/write\$\{capName\}Data[\s\S]*?sourceInputs\.from\(([\s\S]*?)\n\s+\)/);
  assert.ok(dataBlock, "could not find write${capName}Data task in tv/app/build.gradle.kts");
  const gradleScript = gradle.match(/write\$\{capName\}Data[\s\S]*?scriptFile\.set\(repoDir\.file\("([^"]+)"\)\)/)[1];
  const gradleInputs = [gradleScript, ...[...dataBlock[1].matchAll(/repoDir\.(?:file|dir)\("([^"]+)"\)/g)].map((m) => m[1])];
  assert.deepEqual([...labData].sort(), gradleInputs.sort());
  // Non-phone-lab areas must stay out of APP so sync, TV, iOS-engine, and unit-test PRs skip screenshots
  assert.ok(app.includes("!tv/app/src/main/assets"), "synced WebView assets must be excluded");
  for (const nonPhone of ["tv", "vera", "tv/engine-ios", "tv/app/src/tv", "tv/app/src/test", "tv/app/src/testMobile", "tv/app/src/testTv", "vera/sync", "vera/picker", "vera/party", "vera/tv2", "vera/desktop"]) {
    assert.ok(!app.includes(nonPhone), `non-phone path should not be in APP: ${nonPhone}`);
  }
  assert.match(workflow, /branches: \[main\]/);
});

test("touched() skips non-UI and no-op plugin changes, and triggers on Settings or Moods changes", () => {
  const py = findPython3();
  const labData = parsePyList("LAB_DATA");
  const tmp = mkdtempSync(join(tmpdir(), "vera-android-screens-"));
  try {
    const git = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", ...args], { cwd: tmp, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    const archive = execFileSync("git", ["archive", "HEAD", "--", ...labData], { cwd: repoRoot, maxBuffer: 32 * 1024 * 1024 });
    execFileSync(py, ["-B", "-c", "import io, sys, tarfile; tarfile.open(fileobj=io.BytesIO(sys.stdin.buffer.read())).extractall(sys.argv[1], filter='data')", tmp], { input: archive });
    // Copy the working-tree tools/android-screens.py so uncommitted edits are tested directly
    writeFileSync(join(tmp, "tools/android-screens.py"), readFileSync(join(repoRoot, "tools/android-screens.py")));
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    const base = git("rev-parse", "HEAD");
    const touched = (since) => execFileSync(py, ["-B", join(tmp, "tools/android-screens.py"), "--touched", since], { cwd: tmp, encoding: "utf8" }).trim();

    // 1. Touching dxbi.plugin.js outside SCHEMA, vera/reco/catalog.js comment, synced assets, TV, iOS engine, and sync skips
    writeFileSync(join(tmp, "dxbi.plugin.js"), readFileSync(join(tmp, "dxbi.plugin.js"), "utf8") + "\n// non-schema sync edit\n");
    writeFileSync(join(tmp, "vera/reco/catalog.js"), readFileSync(join(tmp, "vera/reco/catalog.js"), "utf8") + "\n// static catalog edit\n");
    for (const rel of ["tv/app/src/main/assets/dxbi-tv.js", "tv/app/src/tv/TvOnly.kt", "tv/engine-ios/Engine.kt", "tv/app/src/test/UnitTest.kt", "vera/sync/pace.js"]) {
      mkdirSync(join(tmp, rel, ".."), { recursive: true });
      writeFileSync(join(tmp, rel), "// non-phone-UI change\n");
    }
    git("add", "-A");
    git("commit", "-q", "-m", "non-ui");
    assert.equal(touched(base), "no", "non-UI and non-SCHEMA edits must not retake screenshots");
    const nonUi = git("rev-parse", "HEAD");

    // 2. Editing a Settings description inside SCHEMA changes plugin.json -> must retake
    const pluginPath = join(tmp, "dxbi.plugin.js");
    const plugin = readFileSync(pluginPath, "utf8");
    const marker = plugin.indexOf("const DEFAULTS = {");
    const labelAt = plugin.indexOf("label: \"", marker);
    assert.ok(labelAt > marker, "expected a setting label inside SCHEMA");
    writeFileSync(pluginPath, plugin.slice(0, labelAt + 8) + "Changed " + plugin.slice(labelAt + 8));
    git("add", "dxbi.plugin.js");
    git("commit", "-q", "-m", "settings-change");
    assert.equal(touched(nonUi), "yes", "Settings SCHEMA edit must retake screenshots");
    const afterSettings = git("rev-parse", "HEAD");

    // 3. Editing a built-in Mood title in vera/reco/moods/catalog.js changes plugin.json -> must retake
    const moodPath = join(tmp, "vera/reco/moods/catalog.js");
    const moodSrc = readFileSync(moodPath, "utf8");
    assert.ok(moodSrc.includes("Feel-good"), "expected built-in Feel-good mood");
    writeFileSync(moodPath, moodSrc.replace("Feel-good", "Feel-great"));
    git("add", "vera/reco/moods/catalog.js");
    git("commit", "-q", "-m", "mood-change");
    assert.equal(touched(afterSettings), "yes", "built-in Mood edit must retake screenshots");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("of the iPhone's made-up accounts, just the ones Android shows take the pictures again", () => {
  const lab = "tv/app/src/lab/assets";
  const shared = "ios/Tests/Fixtures";
  // (plugin.json is written at every build: android-lab-data.mjs says what it goes over)
  const from = (file) => file === "plugin.json"
    ? read("tools/android-lab-data.mjs").match(/^\s+from: "([^"]+)"/m)[1]
    : JSON.parse(read(existsSync(join(repoRoot, lab, file)) ? `${lab}/${file}` : `${shared}/${file}`)).from;
  const used = new Set();
  const follow = (file) => {
    if (!file || used.has(file)) return;
    used.add(file);
    follow(from(file));
  };
  readdirSync(join(repoRoot, lab)).filter((name) => name.endsWith(".json")).forEach(follow);
  // An account a step opens by name: it can be one of the iPhone's own
  for (const [, name] of steps.matchAll(/\bopen(?:Tab)?\((?:[^()\n]*,\s*)?"([\w-]+)"\)/g)) {
    if (existsSync(join(repoRoot, shared, `${name}.json`))) follow(`${name}.json`);
  }
  const theirs = [...used].filter((file) => file !== "plugin.json" && !existsSync(join(repoRoot, lab, file)));
  assert.ok(theirs.includes("home.json"));
  const listed = parsePyList("APP").filter((path) => path.startsWith(shared));
  assert.deepEqual(listed.sort(), theirs.map((file) => `${shared}/${file}`).sort());
});

test("every pull request gets an answer, also one that doesn't touch the app", () => {
  // (GitHub waits forever for a required check whose workflow `paths` left out)
  assert.match(workflow, /\n {2}pull_request:\n {4}types: \[opened, synchronize, reopened, ready_for_review\]\n\npermissions:/);
  const last = workflow.slice(workflow.indexOf("\n  android-screens:"));
  assert.match(last, /needs: \[changes, take, together\]\n {4}if: \$\{\{ always\(\) \}\}/);
});

test("a draft takes no pictures, and can't be merged on that once it's ready", () => {
  assert.match(workflow, /if \[ "\$app" = yes \] && \[ "\$DRAFT" = true \]; then app=later; fi/);
  assert.match(workflow, /\n {2}build:\n {4}needs: changes\n {4}if: \$\{\{ needs\.changes\.outputs\.app == 'yes' \}\}/);
  // (the check `main` asks for is named "android-screens": a draft that put it off must not answer by that name)
  assert.match(workflow, /name: \$\{\{ needs\.changes\.outputs\.app == 'later' && 'android-screens-when-ready' \|\| 'android-screens' \}\}/);
});

test("only the job that publishes the pictures can write, and it has nothing of the repo's", () => {
  assert.equal(workflow.match(/contents: write/g).length, 1);
  const publish = workflow.slice(workflow.indexOf("\n  publish:"));
  assert.match(publish, /contents: write/);
  assert.match(publish, /github\.ref == 'refs\/heads\/main' && github\.event_name != 'pull_request'/);
  assert.doesNotMatch(publish, /actions\/checkout/);
});

test("the made-up account is in the lab build only", () => {
  for (const file of under("tv/app/src").filter((path) => path.endsWith(".kt") && !path.includes("/src/lab/"))) {
    assert.doesNotMatch(read(file), /VeraLab\.(page|web)\s*=[^=]/, file);
  }
  const gradle = read("tv/app/build.gradle.kts");
  assert.match(gradle, /create\("lab"\) \{\n\s+initWith\(getByName\("debug"\)\)/);
  for (const file of readdirSync(join(repoRoot, ".github/workflows")).filter((name) => name !== "android-screens.yml")) {
    assert.doesNotMatch(read(`.github/workflows/${file}`), /MobileLab|assembleLab|app-mobile-\w+-lab/, file);
  }
});

test("the made-up account has nothing real in it", () => {
  const folder = "tv/app/src/lab/assets";
  for (const file of readdirSync(join(repoRoot, folder)).filter((name) => name.endsWith(".json"))) {
    const text = read(`${folder}/${file}`);
    const fixture = JSON.parse(text);
    if (fixture.from && fixture.from !== "plugin.json") assert.ok(existsSync(join(repoRoot, folder, fixture.from)) || existsSync(join(repoRoot, "ios/Tests/Fixtures", fixture.from)), `${file}: no ${fixture.from}`);
    // (real IMDb ids are far below these)
    for (const id of text.match(/\btt\d+/g) ?? []) assert.match(id, /^tt999999\d\d$/, `${file}: ${id}`);
    for (const email of text.match(/[\w.]+@[\w.]+/g) ?? []) assert.match(email, /@example\.com$/, file);
  }
});
