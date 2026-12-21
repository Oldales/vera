import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

import syncWorker from "../../../tools/profile-sync/worker.js";
import reportWorker from "../../../tools/report-relay/worker.js";
import { withAccountGlobals } from "../repo.mjs";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const VERA_ORIGIN = "https://vera-web-cxg.pages.dev";
const VERA_BETA_ORIGIN = "https://beta.vera-web-cxg.pages.dev";
const LEGACY_ORIGIN = "https://web.stremio.com";

test("Wave B2a: vera-sync and report-relay allow web.stremio.com, vera-web-cxg.pages.dev, and beta.vera-web-cxg.pages.dev", async () => {
  for (const [name, worker, url] of [
    ["vera-sync", syncWorker, "https://vera-sync.example/sync"],
    ["report-relay", reportWorker, "https://reports.example/report"],
  ]) {
    for (const origin of [LEGACY_ORIGIN, VERA_ORIGIN, VERA_BETA_ORIGIN]) {
      const r = await worker.fetch(new Request(url, { method: "OPTIONS", headers: { Origin: origin } }), {});
      assert.equal(r.status, 204, `${name} OPTIONS ${origin}`);
      assert.equal(r.headers.get("Access-Control-Allow-Origin"), origin, `${name} reflects ${origin}`);
      assert.equal(r.headers.get("Vary"), "Origin", `${name} sends Vary: Origin`);
    }
    for (const badOrigin of ["https://evil.example", "https://vera-web.pages.dev"]) {
      const evil = await worker.fetch(new Request(url, { method: "OPTIONS", headers: { Origin: badOrigin } }), {});
      assert.equal(evil.status, 204);
      assert.equal(evil.headers.get("Access-Control-Allow-Origin"), LEGACY_ORIGIN, `${name} must not reflect ${badOrigin}`);
    }
  }
});

test("Wave B2b: all 4 Vera hosts and smoke-test point at vera-web-cxg.pages.dev", () => {
  assert.match(read("app/src/constants/index.ts"), /STREMIO_WEB:\s*'https:\/\/vera-web-cxg\.pages\.dev\/'/);
  assert.match(read("app/src/constants/index.ts"), /STREMIO_WEB_ADD_ADDON:\s*'https:\/\/vera-web-cxg\.pages\.dev\/#\/addons\?addon='/);
  assert.match(read("app/src/core/LoadWatch.ts"), /vera-web-cxg\.pages\.dev/);
  assert.match(read("tools/smoke-test.mjs"), /t\.url\.startsWith\("https:\/\/vera-web-cxg\.pages\.dev"\)/);
  const mainActivity = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/MainActivity.kt");
  assert.match(mainActivity, /url\.host == STREMIO_HOST/);
  assert.match(mainActivity, /const val RELEASE_HOST = "vera-web-cxg\.pages\.dev"/);
  assert.match(mainActivity, /const val BETA_HOST = "beta\.vera-web-cxg\.pages\.dev"/);
  assert.match(mainActivity, /val STREMIO_HOST = if \(BuildConfig\.IS_BETA\) BETA_HOST else RELEASE_HOST/);
  assert.match(mainActivity, /val STREMIO_ORIGIN = "https:\/\/\$STREMIO_HOST"/);
  assert.match(mainActivity, /val STREMIO_URL = "\$STREMIO_ORIGIN\/"/);
  const pageSwift = read("ios/Dxbi/Engine/Page.swift");
  assert.match(pageSwift, /static let origin = "https:\/\/vera-web-cxg\.pages\.dev"/);
  assert.match(pageSwift, /static let home = URL\(string: "https:\/\/vera-web-cxg\.pages\.dev\/"\)!/);
  assert.match(pageSwift, /securityOrigin\.host == "vera-web-cxg\.pages\.dev"/);
  assert.match(pageSwift, /url\.host == "vera-web-cxg\.pages\.dev"/);
});

test("Track B F-3 & W-3: dxbi-engine.js respects ctx.profile.addonsLoading and dxbi-tv.js sets __veraNativePlayer", () => {
  const tv = read("tv/app/src/main/assets/dxbi-tv.js");
  assert.match(tv, /window\.__veraNativePlayer = true;/);
  const engine = read("tv/app/src/mobile/assets/dxbi-engine.js");
  assert.ok(engine.includes('=== want) && !ctxState.profile?.addonsLoading;'));
  assert.ok(engine.includes('const settled = addonsSettled(ctxState, want);'));
});

test("Track B F-5: viewerProgress.apply handles dual videoId/video_id, 0..100 progress scale, and empty-seed guard", () => {
  const plugin = read("dxbi.plugin.js");
  const start = plugin.indexOf("  const viewerProgress = {");
  const end = plugin.indexOf("\n  const viewerLibrary = {", start);
  const vpSrc = plugin.slice(start, end);

  const ls = new Map();
  const saved = new Map();
  const vp = vm.runInNewContext(`${vpSrc}\nviewerProgress`, withAccountGlobals({
    Date,
    Math,
    encodeURIComponent,
    localStorage: {
      getItem: (k) => (ls.has(k) ? ls.get(k) : null),
      setItem: (k, v) => ls.set(k, String(v)),
    },
    viewers: {
      current: () => ({ id: "v1" }),
      list: () => ({ list: [{ id: "v1" }, { id: "v2" }] }),
    },
    viewerLibrary: {
      shared: () => true,
      ownersOf: () => ["v1", "v2"],
    },
    store: {
      get: (k) => saved.get(k) || {},
      set: (k, v) => saved.set(k, v),
    },
  }));

  // 1. seed() must NOT burn dxbi.progressSeeded when items lack .state
  vp.seed([{ _id: "tt1" }]);
  assert.equal(ls.get("dxbi.progressSeeded"), undefined);

  // 2. seed() reads camelCase videoId and populates viewer records
  vp.seed([{ _id: "tt1", state: { videoId: "tt1:1:3", timeOffset: 600000, duration: 1200000, lastWatched: "2026-12-01T00:00:00.000Z" } }]);
  assert.equal(ls.get("dxbi.progressSeeded"), "1");
  assert.equal(saved.get("progress:v1").tt1.v, "tt1:1:3");

  // 3. apply() reads camelCase videoId, writes BOTH videoId & video_id, scales progress to 0..100, and rewrites deepLinks
  saved.set("progress:v1", { tt1: { v: "tt1:1:5", t: 600000, d: 1200000, at: Date.parse("2026-12-05T00:00:00.000Z") } });
  const item = {
    _id: "tt1",
    progress: 10,
    state: { videoId: "tt1:1:2", timeOffset: 120000, duration: 1200000, lastWatched: "2026-12-02T00:00:00.000Z" },
    deepLinks: {
      metaDetailsStreams: "#/detail/series/tt1/tt1%3A1%3A2",
      player: "#/player/abc",
    },
  };
  assert.equal(vp.apply(item), true);
  assert.equal(item.state.videoId, "tt1:1:5");
  assert.equal(item.state.video_id, "tt1:1:5");
  assert.equal(item.progress, 50);
  assert.equal(item.deepLinks.metaDetailsStreams, "#/detail/series/tt1/tt1%3A1%3A5");
  assert.equal(item.deepLinks.player, null);
});
