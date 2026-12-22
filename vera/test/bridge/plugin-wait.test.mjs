// The phone and iPad engine's calls to the plugin (dx in dxbi-engine.js, as vera/mobile.mjs makes it): a call
// made while the plugin is still loading waits for it, as the app asks for the profiles as soon as Stremio's
// engine is ready. The Windows build doesn't run mobile.mjs, so this runs in the Android job.
//   VERA_BUILD=<dx.bi checkout after vera/patch.mjs and vera/mobile.mjs> node --test vera/test/plugin-wait.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import vm from "node:vm";
import { repoRoot as _veraRepoRoot } from "../repo.mjs";

const root = (process.env.VERA_BUILD || _veraRepoRoot) ? resolve((process.env.VERA_BUILD || _veraRepoRoot)) : null;
const app = root && join(root, "tv/app/src");
const android = !!(process.env.VERA_ANDROID_BUILD || _veraRepoRoot) || (!!root && existsSync(join(app, "mobile/java/com/notdxbi/dxbi/tv/phone/ui/search/VeraSearch.kt")));
const skip = !root ? "VERA_BUILD not set" : !android ? "no Android patch in this build: checked in the Android job" : false;

// the engine's dx, run with the page's window and nothing else of the engine
function engineDx(window, timing = {}) {
  const source = readFileSync(join(app, "main/assets/dxbi-engine.js"), "utf8").replace(/\r\n/g, "\n");
  const start = source.indexOf("    async dx({ method, args, viewer }) {\n");
  assert.ok(start > 0, "dxbi-engine.js changed: dx not found");
  const end = source.indexOf("\n    },\n", start);
  const method = source.slice(start, end + "\n    }".length);
  const ctx = { window, setTimeout, Date, Promise, Error, String, veraRulesChanged() {}, veraPhone: () => null, VERA_LISTS: {}, ...timing };
  return vm.runInNewContext(`({${method}})`, ctx).dx;
}

test("a call to the plugin while it is still loading waits for it, then answers", { skip }, async () => {
  const window = {};
  const dx = engineDx(window);
  const started = Date.now();
  setTimeout(() => { window.__dxbi = { phone: { veraProfiles: async () => ({ show: true, profiles: [] }) } }; }, 400);
  const answer = await dx({ method: "phone.veraProfiles", args: [] });
  assert.deepEqual(answer, { show: true, profiles: [] });
  assert.ok(Date.now() - started >= 350, "it waited for the plugin");
});

test("with timers running late, nothing is done past 15 s by the clock (the app stopped waiting at 20 s)", { skip }, async () => {
  // each 50 ms wait comes back a second late; the plugin arrives after 16 s by the clock
  let now = 0, called = false;
  const window = {};
  const timing = {
    Date: { now: () => now },
    setTimeout: (fn) => setImmediate(() => {
      now += 1000;
      if (now >= 16000) window.__dxbi = { viewers: { select: async () => { called = true; } } };
      fn();
    }),
  };
  const dx = engineDx(window, timing);
  await assert.rejects(dx({ method: "viewers.select", args: ["kid"] }), /didn't load in time for viewers.select/);
  assert.equal(called, false, "the change wasn't made after the app gave up on it");
  assert.ok(now <= 16000);
});

test("once the plugin is there, a call it doesn't have still fails at once", { skip }, async () => {
  const dx = engineDx({ __dxbi: { phone: {} } });
  const started = Date.now();
  await assert.rejects(dx({ method: "phone.veraNothing", args: [] }), /dx.bi has no phone.veraNothing/);
  assert.ok(Date.now() - started < 200);
});
