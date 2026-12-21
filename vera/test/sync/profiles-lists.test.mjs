// Stremio's profiles turning on or off re-reads every list (vera/profiles/stremio.js, REV 44), in dx.bi's plugin as built.
// dx.bi's own library per viewer (viewerLibrary) is off while Stremio's profiles are on. On the phone the engine
// first read Continue Watching before the profiles were known: filtered for dx.bi's viewer, it was empty, and with
// nothing announcing the change it stayed empty on Home until something else moved.
//   VERA_BUILD=<dx.bi checkout after vera/patch.mjs> node --test "vera/test/*.test.mjs"
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { repoRoot as _veraRepoRoot } from "../repo.mjs";

const root = (process.env.VERA_BUILD || _veraRepoRoot) ? resolve((process.env.VERA_BUILD || _veraRepoRoot)) : null;
const pluginPath = root && join(root, "dxbi.plugin.js");
const source = root && existsSync(pluginPath) ? readFileSync(pluginPath, "utf8") : "";
const skip = !source ? "VERA_BUILD not set" : false;

test("a kids profile's pending title check cannot borrow the next profile's verdict", { skip }, async () => {
  const start = source.indexOf("      async veraKeep(");
  const end = source.indexOf("\n      },", start);
  assert.ok(start > 0 && end > start);
  let viewer = "child", release;
  const rating = new Promise(resolve => { release = resolve; });
  const phone = vm.runInNewContext("({" + source.slice(start, end + 8) + "})", {
    viewers: { current: () => ({ id: viewer }) },
    restrict: { verdict: () => viewer === "child" ? null : true },
    setTimeout: () => 0, clearTimeout: () => {},
  });
  phone.veraDecide = () => rating;
  const title = { id: "tt1", type: "movie" };
  const pending = phone.veraKeep([title]);
  viewer = "adult";
  release(false);
  assert.equal((await pending).length, 0);
  assert.equal((await phone.veraKeep([title]))[0], title);
});

// veraStremio.read as built, run against a stand-in Stremio state and a counting viewerLibrary
function reader() {
  const start = source.indexOf("  const veraStremio = {");
  const a = source.indexOf("    async read() {", start);
  assert.ok(start > 0 && a > start, "veraStremio.read not found");
  const end = source.indexOf("\n    },\n", a);
  const body = source.slice(a + "    async read() {".length, end);
  const refreshed = [];
  const make = new Function("viewerLibrary", "log", `return async function read() {${body}\n};`);
  const read = make({ refresh: () => refreshed.push(1) }, () => {});
  const self = {
    profiles: null, max: 6, ctxNow: null,
    async ctx() { return this.ctxNow; },
    reconcile() {}, autoUnlock() {}, putBack() {},
  };
  self.read = read;
  return { self, refreshed };
}
const premium = { profile: { hasPremium: true, auth: { key: "k" }, features: { profiles: 6 } }, userProfiles: [{ _id: "a", name: "test", selected: true }] };
const plain = { profile: { hasPremium: false, auth: { key: "k" } }, userProfiles: [] };

test("the lists are read again when Stremio's profiles turn on, not on every read", { skip }, async () => {
  const { self, refreshed } = reader();
  self.ctxNow = premium;
  await self.read();
  assert.equal(refreshed.length, 1, "profiles found: the lists are announced again");
  await self.read();
  await self.read();
  assert.equal(refreshed.length, 1, "the same profiles read again (every 3 s): nothing is announced");
});

test("and when they turn off (Premium gone, signed out)", { skip }, async () => {
  const { self, refreshed } = reader();
  self.ctxNow = premium;
  await self.read();
  self.ctxNow = plain;
  await self.read();
  assert.equal(refreshed.length, 2);
});

test("no profiles from the start: nothing changes, nothing is announced", { skip }, async () => {
  const { self, refreshed } = reader();
  self.ctxNow = plain;
  await self.read();
  self.ctxNow = null; // (the page has no profile yet)
  await self.read();
  assert.equal(refreshed.length, 0);
});

test("viewerLibrary.refresh is what announces it: a NewState for Continue Watching and the library", { skip }, () => {
  const a = source.indexOf("  const viewerLibrary = {");
  const r = source.indexOf("    refresh() {", a);
  assert.ok(a > 0 && r > a);
  assert.match(source.slice(r, r + 400), /window\.onCoreEvent\(\{ name: "NewState", args: \[[^\]]*"continue_watching_preview"/);
});
