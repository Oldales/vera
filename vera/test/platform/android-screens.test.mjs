// The pictures of every Android screen (tools/android-screens.py): each page of the app is in them, they're taken again
// whenever the app changes, and the made-up account they show stays out of the app people install.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repoRoot } from "../repo.mjs";

const read = (path) => readFileSync(join(repoRoot, path), "utf8").replace(/\r\n/g, "\n");
const under = (folder) => readdirSync(join(repoRoot, folder), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(repoRoot.length + 1).replaceAll("\\", "/"));
const steps = read("tv/app/src/androidTestMobile/java/com/notdxbi/dxbi/tv/lab/ScreenTests.kt");
const workflow = read(".github/workflows/android-screens.yml");
const tool = read("tools/android-screens.py");

// Each page of PhoneApp.kt's NavHost, and the test of ScreenTests.kt that opens it. null: it draws nothing yet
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
  "stats": "stats",
  "story": null,
};

test("every page of the phone app is in the pictures", () => {
  const app = read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/PhoneApp.kt");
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

test("the pictures are taken again at every change of the app, and called old by the same list", () => {
  const paths = workflow.match(/paths:\n((?: {6}- .*\n)+)/)[1].split("\n").filter(Boolean).map((line) => line.slice(8).replaceAll('"', "").replace(/\/\*\*$/, ""));
  const app = JSON.parse(tool.match(/^APP = (\[.*\])$/m)[1]).map((path) => path.replace(/^:(!|\(exclude,glob\))/, "!"));
  // (a change of how they're taken takes them again, but doesn't make them old)
  const how = JSON.parse(tool.match(/^HOW = (\[.*\])$/m)[1]);
  assert.ok(how.every((path) => paths.includes(path)));
  assert.deepEqual(paths.filter((path) => !how.includes(path)).sort(), app.sort());
  assert.match(workflow, /branches: \[main\]/);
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
  const listed = JSON.parse(tool.match(/^APP = (\[.*\])$/m)[1]).filter((path) => path.startsWith(shared));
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
