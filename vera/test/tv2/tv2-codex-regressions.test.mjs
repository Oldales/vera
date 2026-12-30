import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { createPlaybackSession } from "../../bridge/playback-session.js";
import { createPluginAdapter } from "../../bridge/plugin-adapter.js";
import { createPayloadHelper } from "../../bridge/playback/payload.js";
import { playbackBindings } from "../playback-vm.mjs";
import { adultCtx } from "../adult-globals.mjs";
import { repoRoot } from "../repo.mjs";
import { readTv2Screen } from "../tv2-dom.mjs";

const pluginSrc = readFileSync(join(repoRoot, "dxbi.plugin.js"), "utf8");
const tvSrc = readFileSync(join(repoRoot, "tv/app/src/main/assets/dxbi-tv.js"), "utf8");
const coreSrc = readTv2Screen("core");

test("REV 124 Codex fixes: phone UA keeps argumentless veraQuickPlayNext; TV Next allows local tvTorrents; renderer restore preserves restarted across Next and resumes skip polling", () => {
  // 1. Phone UA guard: `window.__dxbiEngine` bypasses TV-only videoId check
  const qpIdx = pluginSrc.indexOf("veraQuickPlayNext: async");
  assert.ok(qpIdx > 0);
  const qpSnippet = pluginSrc.slice(qpIdx, qpIdx + 6000);
  assert.match(qpSnippet, /!window\.__dxbiEngine/);
  const fn = vm.runInNewContext(`(${qpSnippet.replace(/^veraQuickPlayNext:\s*/, "").replace(/,\s*veraStreamChoices[\s\S]*$/, "")})`, {
    // (P0-A: the spare is checked against the player's title, a clean one here)
    ...adultCtx(),
    phoneStreams: null,
    core: () => ({ getState: async (k) => (k === "player" ? { metaItem: { type: "Ready", content: { id: "tt1", type: "movie", name: "Film" } } } : null) }),
    IN_TV: true, // Phone WebView UA also contains dxbi-tv
    window: { __dxbiEngine: {} },
    location: { hash: "#/detail/movie/tt1" },
    quickPlay: {
      veraSparesVideoId: "other",
      spares: [{ st: { url: "https://a.test/1" } }],
      next() { this.spares.shift(); return "1080p Spare"; },
    },
    veraLast: { again() {} },
  });
  return Promise.resolve(fn()).then((label) => {
    assert.equal(label, "1080p Spare", "Phone must still run argumentless veraQuickPlayNext even when IN_TV is true");
  });
});

test("REV 124 Codex fixes: TV Next includes local torrents when tvTorrents is enabled", () => {
  const nextIdx = pluginSrc.indexOf("const veraNextApp");
  assert.ok(nextIdx > 0);
  const end = pluginSrc.indexOf("/* VERA:END vera/playback/up-next.js */", nextIdx);
  assert.ok(end > nextIdx);
  const block = pluginSrc.slice(nextIdx, end);
  assert.match(block, /torrents:\s*serverUp \|\| \(IN_TV && settings\.tvTorrents\)/);
});

test("REV 124 Codex fixes: dxbi-tv.js preserves restarted without forcing seek 0, validates detail segments, shares veraViewerAt, and retries skips cleanly", async () => {
  assert.match(tvSrc, /function veraViewerAt\(\) \{\s+return api\.viewer\.current\(\);\s+\}/);
  assert.match(tvSrc, /const veraStart = switched && switched\.ms >= 0 \? switched\.ms : startZero \? 0 : spare\?\.ms \?\? -1;/);
  assert.match(tvSrc, /const switched = veraRestarted \|\| savedClean \? \{ ms: -1, viewer: closing\.viewer, restarted: veraRestarted, savedClean \} : null;/);
  assert.match(tvSrc, /function parseDetailRoute\(hash\)/);
  assert.match(tvSrc, /if \(!PHONE && info\.videoId\) startTvSkipPoll\(\{ playbackId: info\.playbackId \}, info\.hash, info\.videoId, info\.viewer \|\| ""\);/);

  // Real execution of startTvSkipPoll: rejection -> stale playerState -> valid skips
  let skipCalls = 0;
  let psCalls = 0;
  const controls = [];
  const win = {
    __dxbi: {
      veraViewer: () => "v1",
      veraTvSkipGaps: async () => {
        skipCalls++;
        if (skipCalls === 1) throw new Error("transient");
        if (skipCalls === 2) return { pending: true }; // stale player state (still tt1:1:1): REV 131, profiles.js says pending
        return { intro: { start: 10, end: 85 }, outro: 2400 };
      },
    },
  };
  const session = createPlaybackSession();
  session.promotePlaying({ playbackId: "pb-1", hash: "#/player/ep1" });
  const { startTvSkipPoll } = createPayloadHelper({
    api: createPluginAdapter({ win }),
    native: { control: (cmd) => controls.push(cmd) },
    session,
    playerState: async () => {
      psCalls++;
      return { selected: { streamRequest: { path: { id: psCalls === 1 ? "tt1:1:1" : "tt1:1:2" } } } };
    },
    pickSubtitles: async () => [],
    isPhone: false,
    loc: { hash: "#/player/ep1" },
    doc: null,
    nav: { onLine: true },
    win,
  });
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn) => { queueMicrotask(fn); return 1; };
  try {
    startTvSkipPoll({ playbackId: "pb-1" }, "#/player/ep1", "tt1:1:2", "v1");
    await new Promise((r) => realSetTimeout(r, 30));
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
  assert.equal(skipCalls, 3, "skip poll must retry after rejection and stale playerState");
  assert.equal(psCalls, 0, "REV 131: the poll leaves Stremio's player state to profiles.js");
  assert.equal(controls.length, 1);
  assert.equal(controls[0].cmd, "skips");
  assert.deepEqual(JSON.parse(JSON.stringify(controls[0].list)), [
    { type: "intro", start: 10, end: 85 },
    { type: "credits", start: 2400, end: null },
  ]);
});

test("REV 125 Codex fixes: tv.back respects overlay stacking order; profiles avoids .dxp-nav-btn; Search clone strips selected-* ; navMenu rebuilds on mode toggle", () => {
  assert.match(tvSrc, /tv\.back =[\s\S]{0,420}veraTv2HasModal[\s\S]{0,420}closeTrailer[\s\S]{0,1400}veraTv2Back\(\)/);
  assert.match(pluginSrc, /veraTv2Back:\s*\(\) =>/);
  assert.match(pluginSrc, /veraTv2HasModal:\s*\(\) =>/);
  assert.match(pluginSrc, /menu\.dataset\.veraTv2Mode !== tv2Mode/);
  assert.doesNotMatch(coreSrc, /b\.className = "dxp-nav-btn/);
  assert.match(coreSrc, /b\.className = "vera-tv2-nav-btn vera-tv2-added vera-tv2-profiles"/);
  assert.match(coreSrc, /if \(\/\^selected\(-\|\$\)\/\.test\(cls\)\) search\.classList\.remove\(cls\)/);
  assert.match(coreSrc, /suppressOkUntilRelease/);
  assert.match(coreSrc, /typeof top\.onKeyDown === "function"/);
  assert.match(coreSrc, /holdUnbinds/);
});

test("REV 125 Settings entry supports both legacy sections-container and new menu-/pane-page DOM without duplicates", () => {
  assert.match(tvSrc, /nav\[class\*="menu-"\]/);
  assert.match(tvSrc, /\[class\*="pane-"\] \[class\*="page-"\]/);
  assert.match(tvSrc, /if \(!content \|\| content\.querySelector\("\.dxtv-settings-entry"\)\) return;/);
});

test("Milestone 3B (#4 Customise Home): dxbi-tv.js settingsSheet adds TV-only Home rows action, hides .dxtv-modal & restores openModal/focus, and dxbi.plugin.js delegates to TV2", () => {
  assert.match(tvSrc, /!PHONE && o\.key === "myList"[\s\S]{0,200}data-action="home-rows"[\s\S]{0,180}Move, hide or rename Home's rows, whichever addon they come from/);
  assert.match(tvSrc, /if \(actionRow\.dataset\.action === "home-rows"\)[\s\S]{0,400}el\.style\.display = "none";\s*openModal = null;[\s\S]{0,800}homeLayoutApi\.open\(\{ onClose: restoreSettingsSheet, anchorEl: actionRow \}\)/);
  assert.match(tvSrc, /el\.style\.display = "";\s*openModal = \{ el, dismiss[\s\S]{0,220}querySelector\('\[data-action="home-rows"\]'\)/);

  // dxbi.plugin.js homeLayout delegation + VERA_TV2.ensure() on save and reset
  const hlIdx = pluginSrc.indexOf("const homeLayout = {");
  assert.ok(hlIdx > 0);
  const hlBlock = pluginSrc.slice(hlIdx, hlIdx + 9500);
  assert.match(hlBlock, /save\(data, viewer = viewers\.current\(\)\.id\)[\s\S]{0,600}VERA_TV2\.ensure\(\)/);
  assert.match(hlBlock, /async open\(opts\)[\s\S]{0,300}VERA_TV2\.get\("extras"\)[\s\S]{0,120}openHomeRows\(opts\)/);
  assert.match(hlBlock, /if \(act === "reset"\)[\s\S]{0,400}VERA_TV2\.ensure\(\)/);
});

test("the TV Finding overlay remains until the matching Android player draws and dismisses on cancellation", () => {
  assert.match(tvSrc, /tv\.cancelHandoff\s*=/);
  assert.doesNotMatch(tvSrc, /veraTv2Finding\?\.\(false\);\s*native\.play\(/);
  assert.match(pluginSrc, /veraTv2Finding:\s*\(on, opts\)\s*=>/);

  const findingCalls = [];
  const handoffStart = tvSrc.indexOf("  tv.cancelHandoff =");
  const handoffEnd = tvSrc.indexOf("\n    const meta = state.metaItem", handoffStart);
  assert.ok(handoffStart > 0 && handoffEnd > handoffStart);
  const cancelSnippet = tvSrc.slice(handoffStart, tvSrc.indexOf("\n  async function startHandoff(", handoffStart));
  const shownStart = tvSrc.indexOf("  tv.playerShown =");
  const shownSnippet = tvSrc.slice(shownStart, tvSrc.indexOf("\n  // Restore active/closed playback", shownStart));
  let stoppedParty = 0;
  const win = { __dxbi: { veraTv2Finding: (shown) => findingCalls.push(shown) } };
  const session = createPlaybackSession();
  session.promotePlaying({ hash: "#/player/1", playbackId: "p1" });
  const b = playbackBindings(win, { session });
  const ctx = {
    ...b,
    tv: {},
    PHONE: false,
    __VERA_TARGET__: "tv",
    location: { hash: "#/detail/movie/tt1" },
    ensureSettingsEntry() {},
    resultsFirst() {},
    window: win,
    native: { control() {} },
    stopPartyPoll: () => { stoppedParty++; },
  };
  vm.runInNewContext(cancelSnippet, ctx);
  vm.runInNewContext(shownSnippet, ctx);
  ctx.tv.playerShown("old");
  assert.deepEqual(findingCalls, []);
  ctx.tv.playerShown("p1");
  assert.deepEqual(findingCalls, [false]);
  assert.equal(ctx.tv.cancelHandoff(), true);
  assert.equal(session.getActive(), null);
  assert.equal(stoppedParty, 1);
  assert.equal(ctx.tv.cancelHandoff(), false);

  // The native player may still be launching when the browser navigates off its route.
  session.promotePlaying({ hash: "#/player/2", playbackId: "p2" });
  const routeStart = tvSrc.indexOf("  function onRoute() {");
  vm.runInNewContext(tvSrc.slice(routeStart, tvSrc.indexOf('\n  window.addEventListener("hashchange"', routeStart)) + "\nonRoute()", ctx);
  assert.equal(session.getActive(), null);
  assert.deepEqual(findingCalls, [false, false, false]);
  ctx.tv.playerShown("p2");
  assert.equal(findingCalls.length, 3);

  // 2. quickPlay.run() in dxbi.plugin.js checks live() right after initial core reads, updates Finding overlay, and immediately dismisses on !picked
  const qpIdx = pluginSrc.indexOf("const quickPlay = {");
  assert.ok(qpIdx > 0);
  const qpBlock = pluginSrc.slice(qpIdx, qpIdx + 30000);
  assert.match(qpBlock, /const \[server, veraCtx\] = await Promise\.all\(\[[\s\S]{0,260}\]\);\s*if \(!live\(\)\) return;/);
  assert.match(qpBlock, /VERA_TV2\.showFinding\(\{ status: "Finding the best stream…"/);
  assert.match(qpBlock, /VERA_TV2\.showFinding\?\.\(\{ status: "Checking stream…"/);
  assert.match(qpBlock, /if \(!picked\) \{[\s\S]{0,600}VERA_TV2\.hideFinding\?\.\(\);[\s\S]{0,600}streamsWindow/);
  assert.match(qpBlock, /VERA_TV2\.showFinding\?\.\(\{ status: "Starting playback…"/);
  assert.match(qpBlock, /veraCancel\(\)[\s\S]{0,350}VERA_TV2\.hideFinding\(\)/);
});

test("Milestone 3B (Premium Accent + Settings/Addons D-pad): plugin applyAccent aligns --dx-accent, addonTools & keyNav D-pad support, .dxtv-side keyCode 23", () => {
  // applyAccent syncs with VERA_TV2.syncAccent()
  const accentIdx = pluginSrc.indexOf("function applyAccent()");
  assert.ok(accentIdx > 0);
  const accentBlock = pluginSrc.slice(accentIdx, accentIdx + 700);
  assert.match(accentBlock, /VERA_TV2\.syncAccent\(\)/);
  assert.match(accentBlock, /--dx-accent/);

  // .dxtv-side accepts Enter, Space, and keyCode 23
  const sideMatches = [...tvSrc.matchAll(/side\.addEventListener\("keydown"[^\n]+/g)];
  assert.equal(sideMatches.length, 2);
  for (const m of sideMatches) {
    assert.match(m[0], /e\.key === "Enter" \|\| e\.key === " " \|\| e\.keyCode === 23/);
  }

  // .dxe-addon-btn and .dxe-move have tabIndex = 0 + Enter/keyCode 23; keyNav includes addons-container
  const addonIdx = pluginSrc.indexOf("const addonTools = {");
  assert.ok(addonIdx > 0);
  const addonBlock = pluginSrc.slice(addonIdx, addonIdx + 5500);
  assert.match(addonBlock, /b\.className = "dxe-addon-btn";[\s\S]{0,160}b\.tabIndex = 0;/);
  assert.match(addonBlock, /e\.key === "Enter" \|\| e\.key === " " \|\| e\.keyCode === 23/);
  assert.match(addonBlock, /class="dxe-move" role="button" tabindex="0" data-act="up"/);
  assert.match(addonBlock, /class="dxe-move" role="button" tabindex="0" data-act="down"/);
  assert.match(addonBlock, /first = modal\.querySelector\('\.dxe-move/);

  const filterIdx = pluginSrc.indexOf("filterRows(track) {");
  assert.ok(filterIdx > 0);
  const filterBlock = pluginSrc.slice(filterIdx, filterIdx + 5500);
  assert.match(filterBlock, /\[class\*="addons-container"\]/);
  assert.match(filterBlock, /\[class\*="addons-list-container"\]/);
});

test("Fire TV Stick perf pass + live vera-tv audit fixes: GPU backdrop scrim, auto-Lite, capImg, pickVisible, hasNavMenu, See All 120px, poster fallback", () => {
  const titleCss = readFileSync(join(repoRoot, "vera/tv2/title.css"), "utf8");
  const homeCss = readFileSync(join(repoRoot, "vera/tv2/home.css"), "utf8");
  const coreCss = readFileSync(join(repoRoot, "vera/tv2/core.css"), "utf8");
  const coreJs = readTv2Screen("core");
  const browseJs = readTv2Screen("browse");
  const libraryJs = readTv2Screen("library");
  const searchJs = readTv2Screen("search");
  const extrasJs = readTv2Screen("extras");

  // 1. title.css: no animated filter transition on .vt-bd, GPU scrim crossfade, contain isolation, Lite/reduced-motion no-blur
  assert.doesNotMatch(titleCss, /transition:\s*[^;]*\bfilter\b/, "must not animate CSS filter on 1080p backdrop");
  assert.match(titleCss, /\.vera-tv2-title \.vt-fade::after\s*\{[\s\S]*?transition:\s*opacity 0\.28s/);
  assert.match(titleCss, /\.vera-tv2-title\.shelves \.vt-fade::after\s*\{\s*opacity:\s*1;\s*\}/);
  assert.match(titleCss, /html\[data-dx-lite\] \.vera-tv2-title\.shelves \.vt-bd\s*\{\s*filter:\s*none;/);
  assert.match(titleCss, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(titleCss, /\.vera-tv2-title \.vt-sec\s*\{[^}]*contain:\s*layout style/);

  // 2. home.css & core.css: contain isolation, airtight Lite + prefers-reduced-motion, 120px See All specificity
  assert.match(homeCss, /contain:\s*layout style;/);
  assert.match(homeCss, /html\.vera-tv2\[data-dx-lite\] #app \.vera-tv2-track/);
  assert.match(homeCss, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(homeCss, /\[class\*="meta-items-container"\] > \.vera-tv2-seeall[\s\S]*?flex:\s*0 0 120px !important/);
  assert.match(coreCss, /html\.vera-tv2\[data-dx-lite\] \*/);
  assert.match(coreCss, /@media \(prefers-reduced-motion: reduce\)/);

  // 3. core.js runtime: auto-Lite detection, capImg texture downscaling, pickVisible skipping 0x0 hidden navs, hasNavMenu guard
  const ctx = {
    IN_TV: true,
    settings: { veraTvScreens: true, liteMode: "auto" },
    lite: { on: true },
    window: { addEventListener() {}, matchMedia: () => ({ matches: false }) },
    document: {
      documentElement: {
        classList: { toggle() {} },
        hasAttribute: (a) => a === "data-dx-lite",
        style: { setProperty() {}, removeProperty() {} },
      },
      querySelectorAll(sel) {
        if (sel === ".tab") {
          return [
            { id: "hidden-board", getBoundingClientRect: () => ({ width: 0, height: 0 }) },
            { id: "visible-discover", getBoundingClientRect: () => ({ width: 57, height: 27 }) },
          ];
        }
        if (sel === ".only-hidden") {
          return [{ id: "hidden-only", getBoundingClientRect: () => ({ width: 0, height: 0 }) }];
        }
        if (sel === ".vera-tv2-menu") {
          return [{ className: "vera-tv2-menu", getBoundingClientRect: () => ({ width: 220, height: 180 }) }];
        }
        return [];
      },
      querySelector: () => null,
    },
    log() {},
  };
  vm.runInNewContext(coreJs, ctx);
  assert.equal(ctx.VERA_TV2.isReducedMotion(), true, "auto Lite mode (lite.on / data-dx-lite) enables reduced motion");
  assert.equal(
    ctx.VERA_TV2.capImg("https://image.tmdb.org/t/p/original/abc.jpg", "poster"),
    "https://image.tmdb.org/t/p/w342/abc.jpg"
  );
  assert.equal(
    ctx.VERA_TV2.capImg("https://image.tmdb.org/t/p/w1280/abc.jpg", "card"),
    "https://image.tmdb.org/t/p/w780/abc.jpg"
  );
  assert.equal(
    ctx.VERA_TV2.capImg("https://images.metahub.space/background/large/tt0903747/img", "card"),
    "https://images.metahub.space/background/medium/tt0903747/img"
  );
  assert.equal(
    ctx.VERA_TV2.capImg("https://image.tmdb.org/t/p/original/abc.jpg", "backdrop"),
    "https://image.tmdb.org/t/p/w1280/abc.jpg"
  );
  assert.equal(ctx.VERA_TV2.pickVisible(".tab").id, "visible-discover", "pickVisible skips 0x0 hidden route navs");
  assert.equal(ctx.VERA_TV2.pickVisible(".only-hidden"), null, "pickVisible returns null when only hidden nodes match");
  assert.equal(ctx.VERA_TV2.hasNavMenu(), true, "hasNavMenu detects visible avatar popup menu");

  // Gate 2 Low: hasNavMenu returns false when only a 0x0 cached route menu OR non-portaled inline content popup exists
  ctx.document.querySelectorAll = (sel) => (
    sel.includes("popup-menu-container")
      ? [
          { className: "popup-menu-container", getBoundingClientRect: () => ({ width: 0, height: 0 }) },
          { className: "popup-menu-container", parentElement: { id: "content-card" }, closest: () => null, getBoundingClientRect: () => ({ width: 200, height: 120 }) },
        ]
      : []
  );
  assert.equal(ctx.VERA_TV2.hasNavMenu(), false, "hasNavMenu ignores hidden 0x0 cached menus and inline content popups");

  // Gate 2 Low: Home broken poster fallback stays visible on unfocused cards even when logo is preloaded (opacity: 0), and hides image via opacity (not display:none) so lazy reuse still loads
  assert.match(homeCss, /:not\(:focus-within\):not\(\.vera-tv2-open\):not\(\.vera-tv2-held\) \[class\*="poster-container"\]\.vera-tv2-broken-poster \.vera-tv2-nm/);
  assert.match(homeCss, /\[class\*="poster-container"\]\.vera-tv2-broken-poster img\[class\*="poster-image"\]\s*\{\s*opacity:\s*0 !important;/);
  const homeJs = readTv2Screen("home");
  assert.match(homeJs, /posterImg\.addEventListener\("load", markLoaded\)/);
  assert.doesNotMatch(homeJs, /posterImg\.style\.display\s*=\s*"none"/);

  // 4. All TV2 screens use pickVisible, hasNavMenu, and broken-poster fallback
  for (const [name, src] of [["browse.js", browseJs], ["library.js", libraryJs], ["search.js", searchJs]]) {
    assert.match(src, /VERA_TV2\.pickVisible/, `${name} uses pickVisible for focusHeaderTab`);
    assert.match(src, /VERA_TV2\.hasNavMenu/, `${name} guards ArrowDown against open avatar menu`);
    assert.match(src, /decoding="async" onerror="this\.remove\(\)"/, `${name} uses async decoding and broken-poster fallback`);
  }
  assert.match(extrasJs, /VERA_TV2\.pickVisible/, "extras.js uses pickVisible for focusAvatarButton");
  assert.match(extrasJs, /VERA_TV2\.hasNavMenu/, "extras.js guards ArrowDown against open avatar menu");
});
