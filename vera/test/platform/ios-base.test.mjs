// The iPhone app's base (ios/Dxbi/UI/Base) says what DESIGN.md says, every screen takes its look from it, and every lane
// has its own files. Swift can't run here: these read the source.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, test } from "node:test";
import { repoRoot } from "../repo.mjs";

const read = (rel) => readFileSync(join(repoRoot, rel), "utf8").replace(/\r\n/g, "\n");
const swiftIn = (folder) => readdirSync(join(repoRoot, folder), { recursive: true }).map((name) => `${folder}/${String(name).replaceAll("\\", "/")}`).filter((name) => name.endsWith(".swift"));
const code = (rel) => read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/ .*$/gm, "");

const UI = "ios/Dxbi/UI";
const screens = swiftIn(UI).filter((file) => !file.startsWith(`${UI}/Base/`));
const theme = read(`${UI}/Base/Theme.swift`);
const type = read(`${UI}/Base/Type.swift`);
const navigation = code(`${UI}/Base/Navigation.swift`);

describe("the base says what DESIGN.md says", () => {
  test("every colour", () => {
    const design = Object.fromEntries([...read("DESIGN.md").matchAll(/^\| `(--vera-[\w-]+)` \| `(#[0-9A-F]{6})`/gm)].map((m) => [m[1], m[2]]));
    const names = {
      ground: "--vera-ground", surface: "--vera-surface", raised: "--vera-raised", ivory: "--vera-ivory", ink: "--vera-ink-on-light", text: "--vera-text",
      secondary: "--vera-text-secondary", muted: "--vera-text-muted", quiet: "--vera-text-quiet", ok: "--vera-ok", warn: "--vera-warn", danger: "--vera-danger", imdb: "--vera-imdb",
    };
    for (const [swift, token] of Object.entries(names)) {
      assert.ok(design[token], `DESIGN.md has no ${token}`);
      const found = new RegExp(`static let ${swift} = Color\\(hex: 0x([0-9A-F]{6})\\)`).exec(theme);
      assert.equal(found && `#${found[1]}`, design[token], `Dx.${swift}`);
    }
  });

  test("every font it names is in the app, and nothing else is", () => {
    const project = read("ios/project.yml");
    const files = { "BricolageGrotesque-SemiBold": "bricolage_grotesque_600", "BricolageGrotesque-Bold": "bricolage_grotesque_700", "Inter-Regular": "inter_400", "Inter-Medium": "inter_500", "Inter-SemiBold": "inter_600" };
    const used = [...new Set([...type.matchAll(/font: "([\w-]+)"/g)].map((m) => m[1]))];
    for (const name of used) assert.ok(files[name], `${name} has no file here`);
    const bundled = [...project.matchAll(/res\/font\/([\w]+\.ttf)/g)].map((m) => m[1]).sort();
    const listed = [...project.split("UIAppFonts:")[1].split(/\n {8}\w/)[0].matchAll(/- (\w+\.ttf)/g)].map((m) => m[1]).sort();
    assert.deepEqual(listed, bundled);
    for (const file of bundled) assert.ok(existsSync(join(repoRoot, "tv/app/src/main/res/font", file)), file);
    assert.deepEqual(bundled, used.map((name) => `${files[name]}.ttf`).sort());
  });
});

test("a screen writes out no colour, text style or animation time of its own", () => {
  for (const file of screens) {
    const source = code(file);
    assert.doesNotMatch(source, /Color\((hex|red|white|\.sRGB)|Color\.(?!clear)\w+|UIColor\./, `${file}: a colour`);
    assert.doesNotMatch(source, /\((\.white|\.black|\.secondary|\.primary|\.tertiary|\.red|\.orange|\.yellow|\.green|\.gray)\b/, `${file}: a colour`);
    assert.doesNotMatch(source, /\.font\(\.(largeTitle|title|title2|title3|headline|subheadline|body|callout|footnote|caption|caption2)\b/, `${file}: a text style`);
    assert.doesNotMatch(source, /\bduration: *[\d.]|\.(easeIn|easeOut|easeInOut|linear|spring|bouncy|snappy|smooth)\b/, `${file}: an animation's time`);
    for (const [, before] of source.matchAll(/^(.*)\.font\(\.system\(/gm)) assert.doesNotMatch(before, /\bText\(/, `${file}: a text size`);
  }
});

describe("the seams", () => {
  const lanes = {
    Home: ["Home"], Title: ["Title", "Streams"], Search: ["Search"], Profiles: ["Profiles", "Settings"], Library: ["Library"], Play: [], Party: ["Party", "Notices"], Lumi: ["Lumi"],
  };

  test("every lane has its folders and its part of the engine, which forgets the viewer before", () => {
    const core = read("ios/Dxbi/Engine/Stremio.swift");
    for (const [lane, folders] of Object.entries(lanes)) {
      for (const folder of folders) assert.ok(readdirSync(join(repoRoot, UI, folder)).some((name) => name.endsWith(".swift")), `UI/${folder}`);
      assert.match(read(`ios/Dxbi/Engine/Stremio+${lane}.swift`), new RegExp(`final class ${lane}Lane: LaneState \\{`));
      const name = `${lane[0].toLowerCase()}${lane.slice(1)}Lane`;
      assert.match(core, new RegExp(`let ${name} = ${lane}Lane\\(\\)`));
      assert.match(/private var lanes[^\n]*/.exec(core)[0], new RegExp(`\\b${name}\\b`), `${name} is told of another viewer`);
    }
    assert.equal(core.match(/^ +forgetLanes\(\)$/gm).length, 2, "a switch here, and one the page tells of");
    assert.match(/func forgetLanes\(\) \{[\s\S]*?\n {4}\}/.exec(core)[0], /lanes\.forEach \{ \$0\.forget\(\) \}\n +if toast\?\.undo != nil \{ toast = nil \}/);
  });

  test("every tab starts over for another viewer, and Search for a name tapped further in", () => {
    const stack = /struct Stack<[\s\S]*?\n\}/.exec(navigation)[0];
    assert.match(stack, /\.onChange\(of: stremio\.veraCacheViewer\) \{ old, new in if old != nil && old != new \{ path = \[\] \} \}/);
    assert.match(stack, /\.onChange\(of: asked\) \{ path = \[\] \}/);
    assert.match(code("ios/Dxbi/App.swift"), /Stack\(asked: stremio\.searchLane\.asked\) \{ SearchView\(\) \}/);
    assert.match(code("ios/Dxbi/App.swift"), /onChange\(of: stremio\.searchLane\.asked\) \{ tab = \.search \}/);
    // (a page opened beside the path isn't emptied with it: whoever opens one that way closes it)
    const beside = screens.filter((file) => /navigationDestination\((item|isPresented):/.test(code(file)));
    assert.deepEqual(beside, [`${UI}/Home/HomeView.swift`, `${UI}/Search/SearchMoodRows.swift`]);
    assert.match(code(beside[0]), /onChange\(of: stremio\.veraCacheViewer\) \{ oldId, newId in if oldId != nil && oldId != newId \{ kind = nil; opened = nil; party = false \}/);
    assert.match(code(beside[1]), /onChange\(of: stremio\.veraCacheViewer\) \{ old, new in\s+guard old != nil, old != new else \{ return \}\s+editing = nil\s+pinning = nil\s+made = nil\s+opened = nil/);
  });

  test("a screen that isn't built yet can't be opened", () => {
    const coming = screens.filter((file) => /\bComingScreen\(/.test(code(file))).map((file) => basename(file, ".swift"));
    const everywhere = [...screens, ...swiftIn("ios/Dxbi/Player"), "ios/Dxbi/App.swift"].map(code).join("\n");
    for (const screen of coming) {
      const route = new RegExp(`case \\.(\\w+)[^\\n]*: ${screen}\\(`).exec(navigation)?.[1] ?? { MoodsView: "moods" }[screen];
      assert.ok(route, `${screen} has a route`);
      assert.doesNotMatch(everywhere, new RegExp(`Route\\.${route}\\b|[:({?]\\s*\\.${route}\\b`), `${screen} is opened somewhere`);
      assert.equal(everywhere.split(`${screen}(`).length - 1, 0, `${screen} is shown somewhere`);
    }
  });
});

test("the gallery is only in a debug build for the simulator, and has every shared part", () => {
  const gallery = read(`${UI}/Base/Gallery.swift`);
  assert.ok(gallery.startsWith("#if DEBUG && targetEnvironment(simulator)\n") && gallery.trimEnd().endsWith("#endif"));
  assert.equal(gallery.match(/^\s*#(if|else|endif)/gm).length, 2, "one block, the whole file");
  for (const part of ["PosterCard", "ContinueCard", "AiringCard", "EpisodeCard", "RowHeader", "Shelf", "ShelfPlaceholder", "PosterGrid", "VeraList", "VeraSheet", "titleMenu", "EmptyState", "VeraButton", "CircleButton", "Chip", "Badge", "ProgressLine", "Loading", "ViewerFace", "Wordmark", "veraField"]) {
    assert.match(gallery, new RegExp(`\\b${part}\\b`), part);
  }
  assert.match(gallery, /stremio\.show\("[^"]+"\) \{/, "a message with Undo");
});
