// The next episode card on the computer (vera/patch.mjs section 19): the plugin's own upNext.triggerAt, with
// an episode's credit times and Stremio's "Next episode card" setting given here.
//   VERA_BUILD=<dx.bi checkout after vera/patch.mjs> node --test "vera/test/*.test.mjs"
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { veraNextCardWindowSec } from "../../core/episodes.js";
import { repoRoot as _veraRepoRoot } from "../repo.mjs";

const root = (process.env.VERA_BUILD || _veraRepoRoot) ? resolve((process.env.VERA_BUILD || _veraRepoRoot)) : null;
const source = root && existsSync(join(root, "dxbi.plugin.js")) ? readFileSync(join(root, "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n") : "";
const skip = !root ? "VERA_BUILD not set" : !source.includes("// Vera: 10 s into the credits (with time for the countdown)") ? "this build has no Vera computer card timing (see vera-report.txt)" : false;

function upNext({ credits = null, duration = 1440, countdown = "10", cardS, autoplay = "" } = {}) {
  const a = source.indexOf("  const upNext = {"), b = source.indexOf("\n  };\n", a);
  assert.ok(a > 0 && b > a, "dx.bi changed its plugin: upNext not found");
  const ctx = {
    settings: { upNext: countdown },
    viewers: { current: () => ({ id: "main", veraAutoplay: autoplay }) },
    skip: { segments: credits == null ? [] : [{ type: "credits", start: credits, end: null }] },
    veraNextCardWindowSec, parseInt, Math, Number, Promise, setTimeout, document: { querySelector: () => null, body: { classList: { toggle() {} } } },
  };
  const u = vm.runInNewContext(`${source.slice(a, b)}\n  };\nupNext`, ctx);
  u.video = { duration };
  if (cardS !== undefined) u.veraCardS = cardS;
  return u;
}

describe("Next episode card on the computer (patch section 19)", { skip }, () => {
  test("10 s into the credits", () => {
    assert.equal(upNext({ credits: 1300 }).triggerAt(), 1310);
  });
  test("short credits: early enough for the 10 s countdown before the end", () => {
    // credits at 1425 of 1440: 1435 would leave 5 s; 1440 - 10 - 2 = 1428
    assert.equal(upNext({ credits: 1425 }).triggerAt(), 1428);
  });
  test("credits in the last seconds: still early enough for the countdown (the card can come just before them)", () => {
    assert.equal(upNext({ credits: 1435 }).triggerAt(), 1428);
  });
  test("no credit times: Stremio's setting (35 s); Off: no card; not read yet: dx.bi's 30 s", () => {
    assert.equal(upNext({ cardS: 35 }).triggerAt(), 1405);
    assert.equal(upNext({ cardS: 0 }).triggerAt(), Infinity, "Off");
    assert.equal(upNext({}).triggerAt(), 1410, "setting not read yet");
  });
  test("a setting shorter than the countdown: early enough for the countdown to finish", () => {
    // 10 s before the end with a 20 s countdown would end with 10 left: 20 + 2 s instead
    assert.equal(upNext({ cardS: 10, countdown: "20" }).triggerAt(), 1418);
  });
  test("a profile with autoplay off: no card (section 20)", () => {
    assert.equal(upNext({ credits: 1300, autoplay: "off" }).triggerAt(), Infinity);
    assert.equal(upNext({ cardS: 35, autoplay: "off" }).triggerAt(), Infinity);
  });
  test("a short episode: later than the setting, and never too late for the countdown", () => {
    assert.equal(upNext({ duration: 660, cardS: 50 }).triggerAt(), 641);
    assert.equal(upNext({ duration: 660 }).triggerAt(), 641, "setting not read yet");
    assert.equal(upNext({ duration: 150, cardS: 50 }).triggerAt(), 138);
  });
  test("credits in the first half (a cold open's) don't count, nor the first one's in a file of two episodes", () => {
    assert.equal(upNext({ credits: 300, cardS: 20 }).triggerAt(), 1420);
    assert.equal(upNext({ credits: 740, cardS: 20 }).triggerAt(), 1420);
  });
});
