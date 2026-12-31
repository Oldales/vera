import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");

test("dxbi.plugin.js veraOnAccent chooses dark ink for Mono/Amber/Lime and white for dark accents", () => {
  const src = read("../../../dxbi.plugin.js");
  const m = src.match(/function veraOnAccent\(hex\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(m, "veraOnAccent helper exists in dxbi.plugin.js");
  const ctx = { Math, parseInt, String };
  vm.createContext(ctx);
  vm.runInContext(m[0] + "\n;globalThis.fn = veraOnAccent;", ctx);
  const fn = ctx.fn;

  assert.equal(fn("#f4f1ea"), "#000000", "Silver Bone (#f4f1ea) uses pure black ink");
  assert.equal(fn("#ffffff"), "#000000", "Pure white uses pure black ink");
  assert.equal(fn("#d1f600"), "#000000", "Lime (#d1f600) uses pure black ink");
  assert.equal(fn("#e5a93c"), "#000000", "Cinema Amber (#e5a93c) uses pure black ink");
  assert.equal(fn("#4b8fe6"), "#000000", "Cobalt (#4b8fe6) uses pure black ink");
  assert.equal(fn("#7b5bf5"), "#000000", "Stremio Blueberry (#7b5bf5, L=0.183) uses pure black ink (4.66:1 >= 4.58:1)");
  assert.equal(fn("#d63d32"), "#ffffff", "Warm Vermilion (#d63d32) uses white ink");
  assert.equal(fn("#e50914"), "#ffffff", "Legacy Cinema Red uses white ink");
  assert.equal(fn("#bb3d24"), "#ffffff", "Stremio Vulcano uses white ink");

  // Desktop/classic CSS sets --dx-on-accent and uses it on primary buttons/badges/switches
  assert.match(src, /setProperty\("--dx-on-accent",\s*veraOnAccent\(colour\)\)/);
  assert.match(src, /\.dxe-btn\.is-primary\s*\{[^}]*var\(--dx-on-accent/);
  assert.match(src, /\.dxp-btn\.is-primary\s*\{[^}]*var\(--dx-on-accent/);
  assert.match(src, /\.dxe-new-ep\s*\{[^}]*var\(--dx-on-accent/);
  assert.match(src, /\.dxe-air-badge\s*\{[^}]*var\(--dx-on-accent/);
  assert.match(src, /\.dxw-switch\[aria-checked="true"\]::after\s*\{[^}]*var\(--dx-on-accent/);
});

test("Android phone UI uses VeraTokens.OnAccent / onColour on all Dx.Accent text and icon surfaces", () => {
  const theme = read("../../../tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/Theme.kt");
  const look = read("../../../tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/shared/VeraLook.kt");
  const home = read("../../../tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/HomeScreen.kt");
  const profile = read("../../../tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/ProfileScreen.kt");
  const picker = read("../../../tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/StreamPicker.kt");
  const dl = read("../../../tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/DownloadUi.kt");
  const controls = read("../../../tv/app/src/mobile/java/com/notdxbi/dxbi/tv/PhoneControls.kt");
  const who = read("../../../tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/settings/VeraProfileAvatars.kt");
  const detailActions = read("../../../tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/detail/VeraDetailActions.kt");
  const ratingBar = read("../../../tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/detail/VeraRatingBar.kt");
  const billboard = read("../../../tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/home/VeraBillboard.kt");

  assert.match(theme, /onPrimary = VeraTokens\.OnAccent/);
  assert.match(look, /fun onColour\(c: Color\): Color = if \(c\.luminance\(\) > 0\.179f\) Color\.Black else Color\.White/);
  // NEW badges are neutral (accent only marks what's selected): ivory chip with dark ink.
  assert.match(home, /"NEW",\s*color = VeraTokens\.OnLight,[\s\S]{0,400}?background\(VeraTokens\.LightSurface\)/);
  assert.match(home, /"NEW EPISODE",\s*color = VeraTokens\.OnLight,[\s\S]{0,400}?background\(VeraTokens\.LightSurface\)/);
  assert.match(profile, /Text\(it\.uppercase\(\), color = VeraTokens\.OnLight/);
  assert.match(profile, /ButtonDefaults\.buttonColors\(containerColor = Dx\.Accent, contentColor = VeraTokens\.OnAccent\)/);
  assert.match(profile, /CircularProgressIndicator\(color = VeraTokens\.OnAccent/);
  // (the stream tickets have their own inks, each checked against its paper: VeraTicketTest)
  assert.match(picker, /if \(selected\) VeraTokens\.onColour\(Dx\.Text\) else Dx\.Text/);
  assert.match(dl, /CheckboxDefaults\.colors\(checkedColor = Dx\.Accent, checkmarkColor = VeraTokens\.OnAccent\)/);
  assert.match(dl, /item\.done -> Icon\(VeraUiIcons\.Check, contentDescription = "Downloaded", tint = VeraTokens\.OnAccent/);
  assert.match(controls, /VeraUiIcons\.Lock, contentDescription = "Unlock the screen", tint = com\.notdxbi\.dxbi\.tv\.phone\.ui\.shared\.VeraTokens\.onColour\(Color\(accent\)\)/);
  assert.match(who, /color = VeraTokens\.onColour\(bg\)/);
  // Play button, slide-out rating thumbs, and optional accent Restart all pair Dx.Accent with VeraTokens.OnAccent.
  assert.match(detailActions, /\.clip\(CircleShape\)\.background\(Dx\.Accent\)[\s\S]{0,200}?VeraTokens\.OnAccent/);
  assert.match(detailActions, /val restartFill = if \(restartAccent\) Dx\.Accent else VeraTokens\.Surface3[\s\S]{0,120}?val restartInk = if \(restartAccent\) VeraTokens\.OnAccent else Color\.White/);
  assert.match(ratingBar, /val pillAccent = Dx\.Accent\s+val pillInk = VeraTokens\.OnAccent/);
  assert.match(billboard, /CardButton\("Play", VeraUiIcons\.Play, Dx\.Accent, VeraTokens\.OnAccent/);
});

test("Dynamic Home poster accent and Accent billboard glow are wired cleanly and cycle-free", () => {
  const theme = read("../../../tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/Theme.kt");
  const look = read("../../../tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/shared/VeraLook.kt");
  const billboard = read("../../../tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/home/VeraBillboard.kt");
  const settings = read("../../../tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/settings/VeraSettings.kt") + "\n" + read("../../../tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/settings/VeraSettingsCatalog.kt");
  const settingsSheets = read("../../../tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/settings/VeraSettingsSheets.kt");
  const settingsComponents = read("../../../tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/settings/VeraSettingsComponents.kt");
  const who = read("../../../tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/settings/VeraProfileEditor.kt");
  const stremio = read("../../../tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/Stremio.kt");
  const plugin = read("../../../dxbi.plugin.js");

  // Non-circular BaseAccent vs Accent (AccentThemeSpec.lean)
  assert.match(theme, /val BaseAccent: Color get\(\)/);
  assert.match(theme, /val Accent: Color get\(\) = if \(veraAccentKey\.value == "poster"\) veraPosterAccent\.value \?: BaseAccent else BaseAccent/);

  // Poster colour includes "accent" mode + helpers
  assert.match(look, /"accent" to "Accent colour"/);
  assert.match(look, /"poster" to "Home's poster"/);
  assert.match(look, /fun accentGlow\(accent: Color\): Color/);
  assert.match(look, /fun posterAccentOf\(raw: Color\): Color/);

  // Billboard extracts poster colour when accentKey == "poster" even if mode == "off", and uses BaseAccent for "accent" glow
  assert.match(billboard, /if \(mode != "off" \|\| accentKey == "poster"\)/);
  assert.match(billboard, /"accent" -> VeraLook\.accentGlow\(baseAccent\)/);
  assert.match(billboard, /Dx\.veraPosterAccent\.value = if \(accentKey == "poster"\) posterUiAccent else null/);

  // Accent colour is consolidated in Settings -> Look & sound with colour swatches next to each choice (removed from Edit profile)
  assert.match(settings, /"look\.accent"/);
  assert.match(settings, /stremio\.veraSetAccent\(it\)/);
  assert.match(settingsSheets, /"look\.accent"\s*->[\s\S]{0,400}?VeraAccentSwatchDot/);
  assert.match(settingsComponents, /s\.key == "look\.accent"[\s\S]{0,500}?VeraAccentSwatchDot/);
  assert.doesNotMatch(who, /Label\("Accent colour"\)/);
  assert.doesNotMatch(who, /Text\("Home's poster"/);
  assert.match(stremio, /fun veraSetAccent\(key: String\)/);
  assert.match(stremio, /dx\("phone\.veraSaveProfile",\s*id,\s*JSONObject\(\)\.put\("accent",\s*key\),\s*null/);
  assert.doesNotMatch(stremio, /dx\("phone\.veraSaveProfile",\s*listOf\(/);

  // Plugin accepts "poster" accent key and returns accentKey in phone.viewers
  assert.match(plugin, /c\.accent !== "poster"/);
  assert.match(plugin, /accentKey/);

  // One-time amberAccentReset inspects rawAccent before normalise() so deliberate "crimson" maps to "red", not "amber"
  assert.match(plugin, /if \(rawAccent === "red"\)\s*\{\s*settings\.accent = "amber"/);
  assert.match(plugin, /else if \(rawAccent === "crimson"\)\s*\{\s*settings\.accent = "red"/);
});

test("amberAccentReset preserves deliberate crimson as red (Warm Vermilion) while resetting legacy red default to amber", async () => {
  const src = read("../../../dxbi.plugin.js");
  const norm = src.match(/function normalise\(raw\)\s*\{[\s\S]*?\n  \}/);
  const load = src.match(/async function loadSettings\(\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(norm && load, "normalise and loadSettings exist");

  async function runCase(savedAccent) {
    const store = new Map();
    const savedCalls = [];
    const ctx = {
      DEFAULTS: { accent: "amber", posterAccent: false, trailerDelay: "0", veraBorrowedKey: "" },
      SCHEMA: [],
      IN_TV: false,
      PLUGIN_KEY: "dxbi",
      settings: { accent: "amber", posterAccent: false, trailerDelay: "0", veraBorrowedKey: "" },
      sharedSettings: { generation: 1 },
      window: {},
      localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
      },
      API: {
        registerSettings: () => Promise.resolve(),
        getSettings: async () => ({ accent: savedAccent }),
        saveSetting: async (k, v) => { savedCalls.push([k, v]); },
        onSettingsSaved: () => {},
      },
      builtInTheme: { ensure: () => {} },
      applyAccent: () => {},
      applySubtitleStyle: () => {},
      persistSettings: () => {},
      settingsSaved: () => {},
      log: () => {},
      Object, String, Promise, JSON,
    };
    vm.createContext(ctx);
    vm.runInContext(`${norm[0]}\n${load[0]}\nglobalThis.run = loadSettings;`, ctx);
    await ctx.run();
    return { accent: ctx.settings.accent, savedCalls };
  }

  const fromCrimson = await runCase("crimson");
  assert.equal(fromCrimson.accent, "red", "deliberate crimson migrates to Warm Vermilion (red)");
  assert.deepEqual(fromCrimson.savedCalls, [["accent", "red"]]);

  const fromRed = await runCase("red");
  assert.equal(fromRed.accent, "amber", "legacy default red resets once to Cinema Amber");
  assert.deepEqual(fromRed.savedCalls, [["accent", "amber"]]);

  const fromBlue = await runCase("blue");
  assert.equal(fromBlue.accent, "blue", "explicit blue stays untouched");
  assert.deepEqual(fromBlue.savedCalls, []);
});

test("Android source uses VeraUiIcons exclusively with zero Material icon definitions or references", () => {
  const sources = fileURLToPath(new URL("../../../tv/app/src", import.meta.url));
  const hits = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".kt")) {
        const src = fs.readFileSync(full, "utf8");
        if (/\bandroidx\.compose\.material\.icons\b|\bIcons\.(Filled|Outlined|Rounded|Sharp|TwoTone|AutoMirrored)\b/.test(src)) {
          hits.push(path.relative(sources, full));
        }
      }
    }
  }
  for (const flavor of ["main", "mobile", "tv"]) walk(path.join(sources, flavor, "java"));
  assert.deepEqual(hits, [], `unexpected Material icon references in: ${hits.join(", ")}`);
  const gradle = read("../../../tv/app/build.gradle.kts");
  assert.doesNotMatch(gradle, /material-icons-core/);
});
