// Build with node vera/build-bundles.mjs --target desktop --out app/static, then run
// app/node_modules/.bin/electron vera/tools/desktop-title-smoke.cjs from the repo root.
// Use --baseline to capture the current Stremio Web screens before changing the plugin.
// All data is disposable. No installed profile, media playback, or account writes.
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");

const root = path.resolve(__dirname, "../..");
const out = path.join(root, ".tmp", "desktop-title");
const baseline = process.argv.includes("--baseline");
fs.mkdirSync(out, { recursive: true });
app.setPath("userData", fs.mkdtempSync(path.join(out, "guest-")));
app.commandLine.appendSwitch("force-device-scale-factor", "1");

async function run() {
  // Offscreen keeps Chromium painting while the native window is hidden.
  const win = new BrowserWindow({
    width: 1366, height: 880, frame: false, show: false,
    webPreferences: { offscreen: true, backgroundThrottling: false, partition: "guest", webSecurity: false },
  });
  const web = win.webContents;
  web.setWindowOpenHandler(() => ({ action: "deny" }));
  const js = code => web.executeJavaScript(code);
  const ui = code => js(`(() => {
    const host = document.getElementById("vera-title-host");
    const root = host?.shadowRoot?.getElementById("vera-title");
    const $ = s => root?.querySelector(s);
    const control = k => $('[data-k="' + k + '"]');
    const page = $(".vt-page");
    return ${code};
  })()`);
  async function until(label, check) {
    for (let i = 0; i < 100; i++) {
      if (await check()) return;
      await wait(200);
    }
    throw Error("Timed out waiting for " + label);
  }
  async function capture(name, width = 1366) {
    await wait(330);
    const frame = await web.capturePage();
    assert.equal(frame.getSize().width, width);
    const png = frame.toPNG();
    assert.ok(png.length > 15000, name + " frame is blank");
    fs.writeFileSync(path.join(out, name + ".png"), png);
    console.log("Captured", name);
  }
  const click = k => ui(`control(${JSON.stringify(k)}).click()`);
  const open = () => ui('!!$(".vt-over") && !$(".vt-over").hidden');
  const escape = async () => {
    await ui('(host.shadowRoot.activeElement || root).dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true, composed:true, cancelable:true}))');
    await until("Escape to close", async () => !await open());
  };
  const series = "#/detail/series/tt4574334";
  const movie = "#/detail/movie/tt1856101/tt1856101";
  async function go(hash) {
    await js("location.hash = " + JSON.stringify(hash));
    const id = JSON.stringify(hash.split("/")[3]);
    await until("guest metadata", () => js(`(async () => {
      const s = await window.core?.getState("meta_details");
      return s?.metaItem?.content?.content?.id === ${id};
    })()`));
    if (!baseline) {
      await until("desktop title", () => ui(hash === series
        ? '!!$(".vt-panel .ep")'
        : '!!$(".hero") && !control("season")'));
      assert.ok(await ui("page.scrollWidth <= page.clientWidth + 1"), "Title overflows horizontally");
    }
    await wait(1700);
    const name = (baseline ? "before-" : "") + (hash === series ? "series" : "movie");
    await capture(name);
    if (process.argv.includes("--packaged") && !baseline) {
      assert.ok(await ui('$(".who").getBoundingClientRect().right < document.querySelector(".title-bar-buttons").getBoundingClientRect().left'), "Window controls overlap profile");
    }
    // Match the usable viewport of the inline desktop mockup, excluding its demo switcher.
    win.setContentSize(712, 646);
    await capture(name + "-compact", 712);
    win.setContentSize(1366, 880);
    await wait(250);
  }
  await win.loadURL("https://vera-web-cxg.pages.dev/");
  // Optional read-only progress fixture. The real guest has no watch history.
  const fixture = process.argv.includes("--resume");
  if (fixture) {
    await until("guest core", () => js("!!window.core?.getState"));
    await js(`(() => {
      const read = window.core.getState.bind(window.core);
      window.core.getState = async (model) => {
        const state = await read(model);
        if (model !== "meta_details" || state?.metaItem?.content?.content?.id !== "tt4574334") return state;
        const copy = structuredClone(state);
        copy.libraryItem = { _id:"tt4574334", type:"series", temp:true,
          state:{video_id:"tt4574334:1:3", duration:3120000, timeOffset:1980000} };
        for (const v of copy.metaItem.content.content.videos) {
          if (v.season === 1 && v.episode <= 2) v.watched = true;
          if (v.id === "tt4574334:1:3") v.progress = 63;
        }
        return copy;
      };
    })()`);
  }
  const packaged = process.argv.includes("--packaged");
  const dir = path.join(root, packaged ? "app/release-builds/win-unpacked/resources/app.asar" : "app");
  if (packaged) {
    const bar = fs.readFileSync(path.join(dir, "dist/components/title-bar/title-bar.html"), "utf8");
    await js("document.body.insertAdjacentHTML('beforeend'," + JSON.stringify(bar) + ")");
  }
  if (packaged) {
    await js('document.body.classList.add("is-maximized")');
    assert.equal(await js('getComputedStyle(document.querySelector(".dx-edge")).display'), "none");
    await js('document.body.classList.remove("is-maximized")');
  }
  await js(fs.readFileSync(path.join(dir, "static/dxbi.plugin.js"), "utf8") + "\n;true");
  await go(series);
  if (fixture) {
    assert.match(await ui('control("play").textContent'), /Resume S1 E3.*19 min left/);
    assert.equal(await ui('$(".ep:nth-child(3) .meter") != null'), true);
    await capture("resume-fixture");
  }
  if (!baseline) {
    const press = key => ui(`(host.shadowRoot.activeElement || root).dispatchEvent(new KeyboardEvent("keydown", {key:${JSON.stringify(key)}, bubbles:true, composed:true, cancelable:true}))`);
    await press("/");
    await until("slash search", open);
    for (const keyCode of ["2", "4", "Backspace", "F"]) {
      web.sendInputEvent({ type: "keyDown", keyCode });
      if (keyCode.length === 1) web.sendInputEvent({ type: "char", keyCode });
      web.sendInputEvent({ type: "keyUp", keyCode });
    }
    await wait(250);
    assert.equal(await js("location.hash"), series, "Typing must stay on the series");
    assert.match(await ui('$(".find input").value'), /^2f$/i);
    assert.equal(await press("?"), true, "Question mark must reach the search field");
    assert.equal(await js('!!document.querySelector(".is-keys")'), false);
    const search = term => ui(`(()=>{const f=$(".find input"); f.value=${JSON.stringify(term)}; f.oninput(); return $(".results").textContent;})()`);
    assert.match(await search("not a real episode title 532"), /No matching episodes/);
    assert.match(await search("Dear Billy"), /Dear Billy/);
    await ui('$(".results [data-k^=goto]").click()');
    assert.match(await ui('$(".sheet").textContent'), /Dear Billy/);
    await capture("episode");
    await escape();
    assert.match(await ui("host.shadowRoot.activeElement.dataset.k"), /^details:/);
    await ui('page.scrollTop = 0');
    await click("season");
    await click("pick:1");
    await click("tab:0");
    await press("ArrowRight");
    assert.equal(await ui('control("tab:1").getAttribute("aria-selected")'), "true");
    await press("ArrowLeft");
    await ui('$(".ep .still").focus()');
    await press("ArrowRight");
    assert.equal(await ui('host.shadowRoot.activeElement === $(".ep:nth-child(2) .still")'), true);
    await click("party");
    await until("party panel", () => js('!!document.querySelector(".dxp-panel.is-open")'));
    await js('window.__dxbi.closeParty()');
    const depth = web.navigationHistory.getActiveIndex();
    const episode = 'section[class*="panel-"]:not([class*="streams-"]) [class*="video-"][class*="button-container"]';
    const arrow = 'section[class*="streams-"] [class*="back-button-"]';
    const present = selector => js("!!document.querySelector(" + JSON.stringify(selector) + ")");
    const nativeClick = selector => js("document.querySelector(" + JSON.stringify(selector) + ").click()");
    await click("more");
    await click("native");
    await until("original episode list", () => present(episode));
    await nativeClick(episode);
    await until("original stream arrow", () => present(arrow));
    assert.equal(web.navigationHistory.getActiveIndex(), depth + 1);
    await nativeClick(arrow);
    await until("original episode history restored", () => present(episode));
    assert.equal(web.navigationHistory.getActiveIndex(), depth);
    assert.ok(await ui("root.hidden"), "Native episode Back should stay on the original page");
    await ui('host.shadowRoot.querySelector("[data-k=return]").click()');
    console.log("PASS native episode navigation");

    await click("stream");
    await until("series streams", () => ui('!!$(".sources button")'));
    assert.equal(web.navigationHistory.getActiveIndex(), depth, "Streams must keep one history entry");
    await capture("series-streams");
    await click("native");
    assert.ok(await ui("root.hidden"));
    await nativeClick(arrow);
    await until("stream arrow returns to episodes", () => ui('!!root && !root.hidden && !!$(".ep")'));
    assert.equal(web.navigationHistory.getActiveIndex(), depth);
    await ui('page.scrollTop = 0');
  }
  if (baseline) return go(movie);

  await click("season");
  await capture("seasons");
  await click("pick:2");
  await until("season 2", () => ui('control("season").textContent.includes("2")'));
  await capture("season-2");
  await click("hide");
  assert.ok(await ui('$(".ep.masked") != null'), "Unwatched episodes should be masked");
  await capture("spoilers");
  await click("hide");
  await click("list");
  assert.ok(await ui('$(".grid.list") != null'), "Episode list view");
  await capture("list");

  // Capture a continuous scroll and drawer interaction. Convert with:
  // ffmpeg -framerate 20 -i frame-%03d.jpg -pix_fmt yuv420p -vcodec libx264 title.mp4
  const frames = fs.mkdtempSync(path.join(out, "motion-"));
  for (let i = 0; i < 64; i++) {
    const start = Date.now();
    if (i === 4) await ui('page.scrollTo({top:$(".hero").offsetHeight + 50, behavior:"smooth"})');
    if (i === 26) await ui('page.scrollTo({top:0, behavior:"smooth"})');
    if (i === 44) await click("cast");
    if (i === 59) await escape();
    const image = await web.capturePage();
    fs.writeFileSync(path.join(frames, "frame-" + String(i).padStart(3, "0") + ".jpg"), image.toJPEG(90));
    await wait(Math.max(0, 50 - (Date.now() - start)));
  }
  console.log("Motion frames", frames);
  await ui('page.scrollTop = $(".hero").offsetHeight + 50');
  await capture("collapsed");
  assert.ok(await ui('root.classList.contains("folded")'), "Resume bar should stay in reach");
  await ui("page.scrollTop = 0");
  await click("list");
  await ui('$(".ep").dispatchEvent(new MouseEvent("contextmenu", { bubbles:true, composed:true, cancelable:true, button:2 }))');
  await until("episode menu", open);
  await capture("episode-menu");
  await escape();
  for (const key of ["search", "cast"]) {
    await click(key);
    await until(key, open);
    await capture(key);
    await escape();
  }
  for (const [i, name] of ["trailers", "related", "details"].entries()) {
    await click("tab:" + (i + 1));
    assert.equal(await ui('control("tab:' + (i + 1) + '").getAttribute("aria-selected")'), "true", name);
    if (name === "related") await until("related titles", () => ui('!!$(".covers .cover")'));
    await capture(name);
  }
  if (!fixture) {
    // This is a new in-memory guest. Refuse to mark anything if signed in.
    assert.equal(await js('window.core.getState("ctx").then(s => !!s.profile.auth)'), false);
    for (const value of [true, false]) {
      await click("more");
      assert.match(await ui('control("watched").textContent'), value ? /Mark watched/ : /Mark unwatched/);
      await click("watched");
      await until("guest series watch mark " + value, () =>
        js('window.core.getState("meta_details").then(s => (s.libraryItem?.state?.timesWatched || 0))')
          .then(count => count === Number(value)));
      await wait(450);
    }
    await click("more");
    assert.match(await ui('control("watched").textContent'), /Mark watched/);
    await escape();
    console.log("PASS guest mark and unmark series");
  }
  await js("history.back()");
  await until("one Back leaves the title", () => ui("!root"));
  await go(movie);
  await click("stream");
  await until("movie streams", () => ui('!!$(".sources button")'));
  await capture("streams");
  await click("native");
  assert.ok(await ui("root.hidden"));
  await ui('host.shadowRoot.querySelector("[data-k=return]").click()');
  assert.equal(await ui("root.hidden"), false);
  await click("search");
  await ui('(() => { const input = $(".find input"); input.value = "Fallout"; input.oninput(); })()');
  await click("global");
  await until("global search", () => js('location.hash.startsWith("#/search") && location.hash.includes("Fallout")'));
  await capture("global");
  await js('location.hash = "#/"');
  await until("title teardown", () => ui("!root"));
  console.log("PASS desktop guest title pages", out);
}

app.whenReady().then(run).then(() => app.exit(0), err => {
  console.error(err);
  app.exit(1);
});
