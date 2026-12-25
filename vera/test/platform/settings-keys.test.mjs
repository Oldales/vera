// API keys in Settings on every platform: the same keys are hidden everywhere, and typing one always gives an answer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { repoRoot } from "../repo.mjs";
import { createTvShell } from "../../bridge/tv-shell.js";
import { CREDENTIAL_KEYS } from "../../core/credentials.js";

const read = (rel) => readFileSync(resolve(repoRoot, rel), "utf8").replace(/\r\n/g, "\n");
const quoted = (text) => [...text.matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();

/** Just enough of a page for one dialog: its markup, its field and its buttons */
function fakePage() {
  const shown = [];
  const doc = {
    activeElement: null,
    documentElement: {},
    getElementById: () => ({}),
    querySelector: () => null,
    body: { append: (el) => { shown.push(el); } },
    createElement: () => {
      const listeners = {};
      const field = { type: "", value: "", focus() {} };
      return {
        style: {}, isConnected: true, field,
        set innerHTML(html) {
          this.html = html;
          const input = /<input type="(\w+)" value="([^"]*)">/.exec(html);
          if (input) { field.type = input[1]; field.value = input[2]; }
        },
        querySelector(sel) { return sel === "input" && /<input /.test(this.html) ? field : { focus() {} }; },
        contains: () => true,
        remove() { this.isConnected = false; },
        addEventListener: (type, fn) => { listeners[type] = fn; },
        press(attr, value) {
          const button = { dataset: { [attr]: value }, textContent: "" };
          listeners.click({ target: { closest: (sel) => (sel === (attr === "reveal" ? "[data-reveal]" : "[data-i]") ? button : null) } });
          return button.textContent;
        },
      };
    },
  };
  const shell = createTvShell({ isPhone: false, native: {}, core: () => null, tv: {}, getPluginHost: () => null, win: { location: { hash: "#/" } }, doc });
  return { shell, shown };
}

describe("API keys in Settings", () => {
  test("TV: a key is dots until Show, and saving gives back what was typed", async () => {
    const { shell, shown } = fakePage();
    const answer = shell.dialog({ title: "TMDB key", buttons: ["Save", "Cancel"], input: "made-up-key", secret: true });
    const el = shown[0];
    assert.equal(el.field.type, "password");
    assert.equal(el.press("reveal", ""), "Hide");
    assert.equal(el.field.type, "text");
    assert.equal(el.press("reveal", ""), "Show");
    assert.equal(el.field.type, "password");
    assert.ok(el.isConnected, "Show doesn't close the dialog");
    el.field.value = "another-made-up-key";
    el.press("i", "0");
    assert.deepEqual(await answer, { button: 0, value: "another-made-up-key" });
  });

  test("TV: words and notes stay readable, with no Show button", async () => {
    const { shell, shown } = fakePage();
    const answer = shell.dialog({ title: "Hide streams with", buttons: ["Save", "Cancel"], input: "CAM" });
    assert.equal(shown[0].field.type, "text");
    assert.ok(!shown[0].html.includes("data-reveal"));
    shown[0].press("i", "1");
    assert.deepEqual(await answer, { button: 1, value: "CAM" });
  });

  test("phone and iPhone hide exactly the shared list of keys", () => {
    const want = [...CREDENTIAL_KEYS].sort();
    const phone = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/settings/VeraSettingsCatalog.kt");
    const ios = read("ios/Dxbi/UI/Settings/VeraSettingsView.swift");
    assert.deepEqual(quoted(/val SECRET = setOf\(([^)]*)\)/.exec(phone)[1]), want);
    assert.deepEqual(quoted(/secret: Set<String> = \[([^\]]*)\]/.exec(ios)[1]), want);
  });

  test("Windows: every key is a password box, and a typed setting says whether it was saved", () => {
    const ts = read("app/src/preload/ui/settings/newSettings.ts");
    const secret = /const secret = (\/.*?\/i)\.test\(s\.key\)/.exec(ts);
    assert.ok(secret, "the Windows page decides which boxes are secret");
    assert.ok(CREDENTIAL_KEYS.every((k) => /key$/i.test(k)) && secret[1] === "/key$/i");
    assert.match(ts, /!ok \? "Couldn't save\. Try again\." : value \? "Saved" : "Cleared"/);
  });
});
