// The Kotlin the iPhone app shares with Android (tv/engine-ios/files.txt) keeps to what Kotlin/Native can build, and
// VeraShared's function list (ios/Dxbi/Shared) stays as the screens were built on it.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { repoRoot } from "../repo.mjs";

const read = (rel) => readFileSync(join(repoRoot, rel), "utf8").replace(/\r\n/g, "\n");
const root = "tv/app/src/main/java/com/notdxbi/dxbi/tv";
const files = read("tv/engine-ios/files.txt").split("\n").filter((line) => line && !line.startsWith("#"));
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("the Kotlin shared with the iPhone app", () => {
  test("is a list of files that exist, in order", () => {
    assert.ok(files.length >= 50);
    assert.deepEqual(files, [...new Set(files)].sort());
    for (const file of files) assert.ok(existsSync(join(repoRoot, root, file)), `${file} is gone: take it off tv/engine-ios/files.txt, or bring it back`);
  });

  for (const file of files) {
    test(file, () => {
      const kotlin = code(read(`${root}/${file}`));
      // (Kotlin/Native has no Android, and of Compose only what the module stands in for)
      const imports = [...kotlin.matchAll(/^import (\S+)/gm)].map((m) => m[1]);
      const android = imports.filter((name) => /^androidx?\./.test(name) && !/^androidx\.compose\.runtime\.(Immutable|Stable)$/.test(name));
      assert.deepEqual(android, [], "nothing of Android: put that part in a file of its own (as VeraNetAndroid.kt)");
      assert.ok(!/\bandroid\.\w+\.\w+/.test(kotlin.replace(/^import .*$/gm, "")), "nothing of Android, written out either");
      // (it would compile there, and lock nothing)
      assert.ok(!/@Synchronized\b/.test(kotlin), "`= synchronized(this) { … }` instead of @Synchronized");
      // (an entry can't be read there once its map has changed: the app closes)
      assert.ok(!/\.entries\.to(Mutable)?List\(\)/.test(kotlin), "`map.toList()` instead of `map.entries.toList()`");
      // (Kotlin/Native's regular expressions refuse it, the first time the file is used)
      assert.ok(!kotlin.includes("p{N}"), String.raw`\p{Nd}\p{Nl}\p{No} instead of \p{N}`);
    });
  }
});

// (Android 13 has the overloads that take a Charset, older phones close the app there: the name works on every version)
test("a season pack's file names are decoded on every Android version", () => {
  const kotlin = code(read(`${root}/phone/AddonFiles.kt`));
  assert.match(kotlin, /URLDecoder\.decode\([^\n]*, "UTF-8"\)/);
  assert.ok(!/StandardCharsets|Charsets\./.test(kotlin));
});

describe("VeraShared", () => {
  const swift = readdirSync(join(repoRoot, "ios/Dxbi/Shared")).filter((name) => name.endsWith(".swift")).map((name) => read(`ios/Dxbi/Shared/${name}`)).join("\n");

  test("has every function the screens were promised", () => {
    const asked = [...swift.matchAll(/\b(?:ask|listen|tell)\("(\w+)"/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(asked)].sort(), [
      "about", "account", "allowed", "avatarFaces", "avatarShows", "brands", "browse", "categoryProblem", "closeTo", "coming", "details", "filled", "genreIcon", "icon", "moods", "moodsChanged",
      "more", "pack", "page", "person", "personGrid", "releaseBadge", "reviews", "rowGrid", "search", "searchPage", "settings", "skipTimes", "sorted", "split", "splitEpisode",
      "spotlights", "studio", "studioGrid", "trailers", "watched",
    ], "the list is frozen: add to it, and to this test, but don't rename or drop one");
  });

  test("asks for nothing the engine doesn't know", () => {
    const front = "tv/engine-ios/src/nativeMain/kotlin/front";
    const kotlin = readdirSync(join(repoRoot, front)).map((name) => read(`${front}/${name}`)).join("\n");
    for (const [, how, name] of swift.matchAll(/\b(ask|listen|tell)\("(\w+)"/g)) {
      assert.ok(kotlin.includes(how === "tell" ? `"${name}" ->` : `"${name}" to {`), `${name}: not in ${front}`);
    }
  });

  test("is built before the app wherever the app is", () => {
    const folder = ".github/workflows";
    const builds = [...readdirSync(join(repoRoot, folder)).map((name) => `${folder}/${name}`), "ios/Tests/lab.sh"].filter((file) => /^\s*xcodegen generate/m.test(read(file)));
    assert.ok(builds.length >= 3, "build.yml, beta.yml and lab.sh");
    for (const file of builds) assert.match(read(file).split(/^\s*xcodegen generate/m)[0], /^\s*bash engine\.sh (device|simulator)/m, `${file}: ios/engine.sh first, or the app doesn't link`);
  });

  test("shows nothing of Kotlin to the screens", () => {
    const screens = readdirSync(join(repoRoot, "ios/Dxbi"), { recursive: true }).map(String).filter((name) => name.endsWith(".swift") && !/^Shared[\\/]/.test(name));
    for (const name of screens) assert.ok(!/^import VeraEngine\b/m.test(read(`ios/Dxbi/${name}`)), `${name}: only ios/Dxbi/Shared imports the engine`);
  });
});
