import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function parseRules(css) {
  const clean = stripComments(css);
  const rules = [];
  const re = /([^{}@]+)\{([^{}]+)\}/g;
  let m;
  while ((m = re.exec(clean))) {
    const selectors = m[1].split(",").map((s) => s.trim()).filter(Boolean);
    const body = m[2];
    rules.push({ selectors, body });
  }
  return rules;
}

function specificity(selector) {
  // Approximate CSS selector specificity (a=id, b=class/attr/pseudo-class, c=type)
  // after stripping :not(...) inner arguments (not needed here except for counting).
  const ids = (selector.match(/#[a-zA-Z0-9_-]+/g) || []).length;
  const attrs = (selector.match(/\[[^\]]+\]/g) || []).length;
  const classes = (selector.match(/\.[a-zA-Z0-9_-]+/g) || []).length;
  const stripped = selector
    .replace(/#[a-zA-Z0-9_-]+/g, "")
    .replace(/\[[^\]]+\]/g, "")
    .replace(/\.[a-zA-Z0-9_-]+/g, "")
    .replace(/:[a-zA-Z-]+(\([^)]*\))?/g, "");
  const types = (stripped.match(/\b[a-zA-Z][a-zA-Z0-9-]*\b/g) || []).length;
  return [ids, attrs + classes, types];
}

function cmpSpec(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

test("grouped stream clean-row CSS does not override data-dx-hide (dxbi #135)", () => {
  const css = readFileSync(join(root, "dxbi.theme.css"), "utf8");
  const plugin = readFileSync(join(root, "dxbi.plugin.js"), "utf8");
  const bundledMatch = plugin.match(/\/\*@bundled-theme\*\/("(?:[^"\\]|\\.)*")/);
  assert.ok(bundledMatch, "bundled theme marker missing from dxbi.plugin.js");
  const bundled = JSON.parse(bundledMatch[1]).replace(/\r\n/g, "\n");
  const expected = css.replace(/\r\n/g, "\n").replace(/^\/\*\*[\s\S]*?\*\/\s*/, "");
  assert.equal(bundled, expected, "dxbi.plugin.js bundled theme drifted from dxbi.theme.css");

  const rules = parseRules(css);
  const legacyHideSel = '#app [class*="streams-container"].dx-sortable > [data-dx-hide]';
  const groupedHideSel = '#app [class*="groups-"].dx-sortable [data-dx-hide]';

  // Both legacy and grouped stream lists must hide [data-dx-hide] rows.
  const legacyHideIdx = rules.findIndex(
    (r) => r.selectors.includes(legacyHideSel) && /display\s*:\s*none\s*!important/i.test(r.body),
  );
  const groupedHideIdx = rules.findIndex(
    (r) => r.selectors.includes(groupedHideSel) && /display\s*:\s*none\s*!important/i.test(r.body),
  );
  assert.ok(legacyHideIdx >= 0, "missing legacy stream hide rule");
  assert.ok(groupedHideIdx >= 0, "missing grouped stream hide rule");

  const groupedHideSpec = specificity(groupedHideSel);
  const legacyHideSpec = specificity(legacyHideSel);

  // Any rule setting a non-none `display` on a `[data-dxv]` row (not child) must either
  // exclude `[data-dx-hide]` or lose the cascade to the corresponding `display: none !important` rule.
  let checkedGrouped = 0;
  rules.forEach((rule, idx) => {
    const dispMatch = rule.body.match(/\bdisplay\s*:\s*([^;]+)/i);
    if (!dispMatch || /^\s*none\b/i.test(dispMatch[1])) return;
    const isImportant = /!important/i.test(dispMatch[1]);
    for (const sel of rule.selectors) {
      // Only rules whose subject (final compound selector) targets `[data-dxv]`.
      const subject = sel.split(/[\s>+~]+/).pop() || "";
      if (!subject.includes("[data-dxv]")) continue;
      if (sel.includes('section[class*="streams-"]')) checkedGrouped++;
      if (!isImportant) continue;
      if (subject.includes(":not([data-dx-hide])")) continue;
      const isLegacyOnly = sel.includes("streams-list-container") || sel.includes("streams-container");
      const hideSpec = isLegacyOnly ? legacyHideSpec : groupedHideSpec;
      const hideIdx = isLegacyOnly ? legacyHideIdx : groupedHideIdx;
      const diff = cmpSpec(specificity(sel), hideSpec);
      assert.ok(
        diff < 0 || (diff === 0 && idx < hideIdx),
        `[data-dxv] display rule beats [data-dx-hide] (add :not([data-dx-hide])): ${sel}`,
      );
    }
  });
  assert.ok(checkedGrouped > 0, "expected grouped clean-row display rule");
});
