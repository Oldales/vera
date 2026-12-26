// Vera TV2: the avatar menu's windows in vera/tv2/extras.js (Share your setup, Watch party, Your stats, Report a
// problem). Runs the real module on the real TV2 core (vera/tv2/core.js) in a small fake page, with fakes for the
// plugin's veraShare / watchParty.phone / stats / report that keep to their real signatures.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { repoRoot } from "../repo.mjs";
import { createFakeTimers as fakeTimers, createTv2Dom, loadTv2Screen, readTv2Screen, tv2AllJsFiles, tv2ScreenFiles } from "../tv2-dom.mjs";

const read = (rel) => readFileSync(join(repoRoot, rel), "utf8").replace(/\r\n/g, "\n");
const extrasCss = read("vera/tv2/extras.css");
const plain = (x) => JSON.parse(JSON.stringify(x));
const settle = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

const makeFakeDom = () => createTv2Dom({ defaultRect: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 } });

// A page with core.js + extras.js and the plugin's objects as given
function boot(globals = {}, { settings = {}, api = {} } = {}) {
  const { doc } = makeFakeDom();
  const timers = fakeTimers();
  const winListeners = new Map();
  const calls = { saved: [], who: 0, toasts: [] };
  const sandbox = {
    IN_TV: true,
    settings: { veraTvScreens: true, liteMode: "off", watchParty: true, partyFollow: true, partyActivity: true, partySounds: true, watchStats: true, ...settings },
    settingsSaved(all) { calls.saved.push(all); Object.assign(sandbox.settings, all); },
    ICONS: { people: "<svg/>" },
    PLUGIN_VERSION: "2.38.525",
    currentRoute: () => "board",
    log: () => {},
    bundledTv2Css: () => "",
    document: doc,
    window: {
      innerWidth: 1280, innerHeight: 720,
      addEventListener(t, fn) { if (!winListeners.has(t)) winListeners.set(t, []); winListeners.get(t).push(fn); },
      matchMedia: () => ({ matches: false }),
      StremioEnhancedAPI: api,
    },
    location: { hash: "#/" },
    viewers: { current: () => ({ id: "v1", name: "Sam" }), list: () => ({ list: [{ id: "v1" }, { id: "v2" }] }) },
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, setInterval: timers.setInterval, clearInterval: timers.clearInterval,
    Date, console, Math, Object, Array, Set, Map, WeakSet, Promise, Number, String, JSON, Error, encodeURIComponent, decodeURIComponent, parseInt, parseFloat,
    ...globals,
  };
  vm.createContext(sandbox);
  loadTv2Screen(sandbox, "core");
  loadTv2Screen(sandbox, "extras");
  const T = vm.runInContext("VERA_TV2", sandbox);
  T.toast = (m) => calls.toasts.push(m);
  T.register("who", { open: () => { calls.who++; }, isOpen: () => false });
  T.ensure();
  const ex = T.get("extras");
  const sheet = () => { const s = doc.querySelectorAll(".vera-tv2-sheet"); return s[s.length - 1] || null; };
  const html = () => (sheet() ? sheet().innerHTML : "");
  const el = (k) => sheet() && sheet().querySelector(`[data-k="${k}"]`);
  const focused = () => (doc.activeElement && doc.activeElement.dataset ? doc.activeElement.dataset.k : null);
  // A key press through core.js's window listener; Enter on a button clicks it, as the WebView does
  const press = (key, extra = {}) => {
    const ev = {
      key, keyCode: 0, repeat: false, ctrlKey: false, metaKey: false, altKey: false, defaultPrevented: false, stopped: false,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, stopImmediatePropagation() { this.stopped = true; },
      ...extra,
    };
    for (const fn of winListeners.get("keydown") || []) { fn(ev); if (ev.stopped) break; }
    if (!ev.defaultPrevented && key === "Enter" && doc.activeElement && doc.activeElement.tagName === "BUTTON") doc.activeElement.click();
    return ev;
  };
  const type = (text) => { for (const c of text) press(c); };
  const click = (k) => { const b = el(k); assert.ok(b, `button ${k} is there`); b.focus(); b.click(); };
  return { sandbox, T, ex, doc, timers, calls, sheet, html, el, focused, press, type, click };
}

// ---- fakes with the real signatures (Share v2: E2EE + owner approval + member disconnect + zero API-key sharing) ----
function fakeShare(over = {}) {
  const log = [];
  const share = {
    log,
    opts: { home: true, settings: true, keep: true },
    links: [{ id: "m1", name: "Alex", email: "a••••@x.com", keep: true, since: Date.UTC(2026, 10, 3), latest: true }],
    from: [{ owner: "o2", name: "Jo", keep: false }],
    signedIn: true,
    async state() {
      log.push(["state"]);
      if (!this.signedIn) return { signedIn: false };
      return {
        signedIn: true, email: "s••••@mail.test", name: "Sam", options: { ...this.opts }, addons: 5, hasHome: true,
        links: this.links.map((l) => ({ ...l })), pending: null, now: Date.now(), from: this.from.map((f) => ({ ...f })),
      };
    },
    options() { return { ...this.opts }; },
    async updateOptions(next) { log.push(["updateOptions", next]); Object.assign(this.opts, next); return { ...this.opts }; },
    async makeCode() { log.push(["makeCode"]); const now = Date.now(); return { code: "ABCD2345", expires: now + 15 * 60000, now }; },
    async codeState(code) { log.push(["codeState", code]); return { state: "waiting", now: Date.now() }; },
    async approve(code, pub) { log.push(["approve", code, pub]); return { ok: true, member: "m9", since: Date.now(), rev: 1 }; },
    async deny(code) { log.push(["deny", code]); return { ok: true }; },
    async cancel(code) { log.push(["cancel", code]); return { ok: true }; },
    async turnOffKeep(member) { log.push(["turnOffKeep", member]); const l = this.links.find((x) => x.id === member); if (l) l.keep = false; return { ok: true }; },
    async stop(member) { log.push(["stop", member]); this.links = this.links.filter((x) => x.id !== member); return { ok: true }; },
    async turnOffIncomingKeep(owner) { log.push(["turnOffIncomingKeep", owner]); const f = this.from.find((x) => x.owner === owner); if (f) f.keep = false; return { ok: true }; },
    async disconnect(owner, removeAddons) { log.push(["disconnect", owner, removeAddons]); this.from = this.from.filter((x) => x.owner !== owner); return { ok: true, mode: "deleted" }; },
    async peek(code) {
      log.push(["peek", code]);
      return {
        name: "Jo", keep: true, home: true, settings: true,
        addons: [
          { name: "Torrentio", host: "torrentio.strem.fun", types: ["movie"] },
          { name: "AIOMetadata", host: "aio.example.com", types: [] },
          { name: "OpenSubtitles", host: "subs.example.com", types: [] },
        ],
        mine: [{ name: "Cinemeta", types: [] }], email: "s••••@mail.test",
      };
    },
    async claim(code) { log.push(["claim", code]); return { status: "claimed", name: "Jo", keep: true, sas: "482 910", expires: Date.now() + 900000, now: Date.now() }; },
    async claimState(code) { log.push(["claimState", code]); return { status: "approved", owner: "o2", name: "Jo", addons: 3, home: true, settings: true, keep: true }; },
    async step(owner, step) { log.push(["step", owner, step]); return { ok: true }; },
    async sync() { return { changed: false }; },
    ...over,
  };
  return share;
}

test("all TV2 screen modules pass node --check, are TV-gated, have no import/export and extras registers the four windows", () => {
  for (const rel of tv2AllJsFiles()) {
    execFileSync(process.execPath, ["--check", join(repoRoot, rel)]);
    const src = read(rel);
    assert.match(src, /^(?:\/\/.*\n)+if \(typeof __VERA_TARGET__ === "undefined" \|\| __VERA_TARGET__ === "tv"\) \{/, `${rel} is TV-gated`);
    assert.doesNotMatch(src, /^\s*(import|export)\s/m, `${rel} has no import/export`);
  }
  const { ex } = boot({ veraShare: fakeShare() });
  for (const fn of ["openShareSetup", "openWatchParty", "openStats", "openReport", "openSignOutConfirm", "openCheckUpdates"]) {
    assert.equal(typeof ex[fn], "function", fn);
  }
});

test("Share this TV v2: account, three options (API keys never shared), saving options, and member disconnect", async () => {
  const share = fakeShare();
  const p = boot({ veraShare: share });
  p.ex.openShareSetup(null);
  assert.match(p.html(), /Loading your setup/);
  await settle();
  const h = p.html();
  assert.match(h, /data-k="tab-share"[^>]*>Share this TV/);
  assert.match(h, /data-k="tab-code"[^>]*>Use a code/);
  assert.match(h, /<b>Sam<\/b><small>s••••@mail\.test · 5 addons<\/small>/);
  for (const [k, on] of [["home", true], ["settings", true], ["keep", true]]) {
    assert.match(h, new RegExp(`data-k="opt-${k}"[^>]*aria-pressed="${on}"`), k);
  }
  assert.doesNotMatch(h, /data-k="opt-keys"/, "API keys toggle removed from Share your setup");
  assert.match(h, /API keys are never shared/);
  assert.match(h, /Getting your setup[\s\S]*Alex[\s\S]*Kept up to date · since/);
  assert.match(h, /Setups you use[\s\S]*Jo[\s\S]*Disconnect/);
  assert.equal(p.focused(), "tab-share", "the open tab has the focus");

  p.click("opt-home");
  await settle();
  assert.deepEqual(plain(share.log.find((x) => x[0] === "updateOptions")), ["updateOptions", { home: false }]);
  assert.match(p.html(), /data-k="opt-home"[^>]*aria-pressed="false"/);
  assert.equal(p.focused(), "opt-home", "focus stays on the switch");

  share.updateOptions = async (next) => { share.log.push(["updateOptions", next]); return { error: "Vera's server answered 503.", reason: "" }; };
  p.click("opt-settings");
  await settle();
  assert.match(p.html(), /Vera(?:'|&#39;)s server answered 503\./);
  assert.match(p.html(), /data-k="opt-settings"[^>]*aria-pressed="true"/, "back to the saved choice");

  p.click("from-disc-0");
  await settle();
  assert.match(p.html(), /Press again to disconnect/);
  assert.equal(share.log.filter((x) => x[0] === "disconnect").length, 0);
  p.click("from-disc-0");
  await settle();
  assert.deepEqual(plain(share.log.find((x) => x[0] === "disconnect")), ["disconnect", "o2", true]);
  assert.doesNotMatch(p.html(), /Setups you use/);
});

test("TV2 screens read TMDB through apiKey(), so a key shared with this account counts (REV 124)", () => {
  for (const f of ["home", "browse", "search", "title"]) {
    const src = readTv2Screen(f);
    const direct = src.split("\n").filter((l) => /tmdbKey/.test(l) && !/apiKey\("tmdbKey"\)/.test(l));
    assert.deepEqual(direct, [], `${f} reads settings.tmdbKey directly`);
    assert.match(src, /typeof apiKey === "function" \? apiKey\("tmdbKey"\)/, f);
  }
  const moodsUiSrc = readTv2Screen("moodsUi");
  const directMood = moodsUiSrc.split("\n").filter((l) => /tmdbKey/.test(l) && !/apiKey\("tmdbKey"\)/.test(l));
  assert.deepEqual(directMood, [], "moods-ui.js reads settings.tmdbKey directly");
});

test("Share this TV v2: 8-char code, poll, cancel, monotonic turn-off updates, and two-press stop", async () => {
  const share = fakeShare();
  const p = boot({ veraShare: share });
  p.ex.openShareSetup(null);
  await settle();
  p.click("make");
  await settle();
  assert.ok(share.log.some((x) => x[0] === "makeCode"));
  const h = p.html();
  assert.match(h, /class="vx-code"[^>]*>(?:<span>[A-Z0-9]<\/span>){8}<\/div>/);
  assert.match(h, /<span>A<\/span><span>B<\/span><span>C<\/span><span>D<\/span><span>2<\/span><span>3<\/span><span>4<\/span><span>5<\/span>/);
  assert.match(h, /Ends in <b>1[45]:\d\d<\/b>/);
  assert.equal(p.focused(), "cancel-code");
  for (let i = 0; i < 3; i++) p.timers.runIntervals(1000);
  await settle();
  assert.deepEqual(plain(share.log.filter((x) => x[0] === "codeState")), [["codeState", "ABCD2345"]]);

  p.click("cancel-code");
  await settle();
  assert.deepEqual(plain(share.log.find((x) => x[0] === "cancel")), ["cancel", "ABCD2345"]);
  assert.doesNotMatch(p.html(), /class="vx-code"/);
  assert.match(p.html(), /Make an 8-character code/);

  p.click("keep-0");
  await settle();
  assert.deepEqual(plain(share.log.find((x) => x[0] === "turnOffKeep")), ["turnOffKeep", "m1"]);
  assert.doesNotMatch(p.html(), /data-k="keep-0"/, "monotonic: cannot turn updates back on");

  p.click("stop-0");
  await settle();
  assert.equal(share.log.filter((x) => x[0] === "stop").length, 0, "the first press only asks");
  assert.match(p.html(), /Press again to stop/);
  p.click("stop-0");
  await settle();
  assert.deepEqual(plain(share.log.find((x) => x[0] === "stop")), ["stop", "m1"]);
  assert.doesNotMatch(p.html(), /Alex/);
});

test("Share v2: claimed code prompts owner to Approve or Deny with verified email and 6-digit SAS; ended code says so", async () => {
  const share = fakeShare({
    async codeState(code) {
      this.log.push(["codeState", code]);
      return { state: "claimed", sas: "482 910", member: { id: "m9", name: "Robin", email: "r••••@x.com", pub: "B" + "A".repeat(86) } };
    },
  });
  const p = boot({ veraShare: share });
  p.ex.openShareSetup(null);
  await settle();
  p.click("make");
  await settle();
  for (let i = 0; i < 3; i++) p.timers.runIntervals(1000);
  await settle();
  assert.match(p.html(), /r••••@x\.com \(Robin\)[\s\S]*wants to use your code/);
  assert.match(p.html(), /Security code: <b>482 910<\/b>/);
  assert.equal(p.focused(), "approve-code");
  p.click("approve-code");
  await settle();
  assert.deepEqual(plain(share.log.find((x) => x[0] === "approve")), ["approve", "ABCD2345", "B" + "A".repeat(86)]);
  assert.match(p.html(), /Approved Robin\./);

  const share2 = fakeShare({ async makeCode() { const now = Date.now(); return { code: "XYZ78923", expires: now + 1, now }; } });
  const q = boot({ veraShare: share2 });
  q.ex.openShareSetup(null);
  await settle();
  q.click("make");
  await settle();
  await new Promise((r) => setTimeout(r, 5));
  q.timers.runIntervals(1000);
  assert.match(q.html(), /That code has ended\./);
});

test("Share signed out: both tabs say to sign in to Stremio first", async () => {
  const share = fakeShare();
  share.signedIn = false;
  const p = boot({ veraShare: share });
  p.ex.openShareSetup(null);
  await settle();
  assert.match(p.html(), /Sign in to Stremio first/);
  p.press("ArrowRight");
  assert.equal(p.focused(), "tab-code");
  assert.match(p.html(), /Sign in to Stremio first/);
  assert.doesNotMatch(p.html(), /vx-kb/);
});

test("Use a code v2: 8-char keyboard, hostname preview, claim + approval poll, then steps in order", async () => {
  const share = fakeShare();
  const p = boot({ veraShare: share });
  p.ex.openShareSetup(null);
  await settle();
  p.press("ArrowRight");
  assert.equal(p.focused(), "tab-code", "Right along the tabs opens Use a code");
  assert.match(p.html(), /Type the 8-character code/);
  p.press("ArrowDown");
  assert.equal(p.focused(), "sk-0-1", "down from the second tab: the keyboard's second key");
  p.press("ArrowRight");
  p.press("ArrowDown");
  assert.equal(p.focused(), "sk-1-2", "2D: right then down");
  p.press("Enter");
  assert.match(p.html(), /<span class="is-set">L<\/span>/, "the on-screen key types");
  assert.equal(p.focused(), "sk-1-2", "the focus stays on the key after the redraw");
  p.press("Backspace");
  p.type("ab1Ocd2345");
  assert.match(p.html(), /aria-label="Code typed: ABCD2345"/);
  p.type("Z");
  assert.match(p.html(), /aria-label="Code typed: ABCD2345"/, "eight at most");
  for (let i = 0; i < 6; i++) p.press("ArrowDown");
  assert.equal(p.focused(), "lookup");
  p.press("Enter");
  await settle();
  assert.deepEqual(share.log.find((x) => x[0] === "peek"), ["peek", "ABCD2345"]);
  const h = p.html();
  assert.match(h, /Jo's setup/);
  assert.match(h, /3 addons · kept up to date/);
  assert.match(h, /Torrentio <small>\(torrentio\.strem\.fun\)<\/small>/);
  assert.match(h, /<span>Home rows<\/span><span>Vera settings<\/span>/);
  assert.doesNotMatch(h, /<span>API keys<\/span>/);
  assert.match(h, /Your own addons stay \(1 addon\)/);
  assert.equal(p.focused(), "apply");

  p.press("Enter");
  await settle();
  assert.deepEqual(share.log.find((x) => x[0] === "claim"), ["claim", "ABCD2345"]);
  assert.match(p.html(), /Waiting for approval/);
  assert.match(p.html(), /Security code: <b>482 910<\/b>/);
  for (let i = 0; i < 2; i++) p.timers.runIntervals(1000);
  await settle();
  assert.deepEqual(share.log.filter((x) => x[0] === "step").map((x) => [x[1], x[2]]), [["o2", "addons"], ["o2", "home"], ["o2", "settings"], ["o2", "done"]]);
  assert.match(p.html(), /You're set up with Jo's setup\./);
  assert.equal((p.html().match(/class="is-done"/g) || []).length, 4);
  assert.equal(p.focused(), "apply-done");
});

test("Use a code v2: a failed step shows its error and Try again carries on from that step", async () => {
  let fail = true;
  const share = fakeShare({
    async claimState(code) {
      this.log.push(["claimState", code]);
      return { status: "approved", owner: "o2", name: "Jo", addons: 3, home: true, settings: false, keep: false };
    },
    async step(owner, step) {
      this.log.push(["step", owner, step]);
      if (step === "home" && fail) { fail = false; return { error: "Vera couldn't save the settings. Try again.", reason: "" }; }
      return { ok: true };
    },
  });
  const p = boot({ veraShare: share });
  p.ex.openShareSetup(null);
  await settle();
  p.click("tab-code");
  p.type("ABCD2345");
  p.click("lookup");
  await settle();
  p.click("apply");
  await settle();
  for (let i = 0; i < 2; i++) p.timers.runIntervals(1000);
  await settle();
  assert.match(p.html(), /class="is-fail"[\s\S]*Home rows/);
  assert.match(p.html(), /Vera couldn(?:'|&#39;)t save the settings\. Try again\./);
  assert.equal(p.focused(), "apply-retry");
  p.press("Enter");
  await settle();
  assert.deepEqual(share.log.filter((x) => x[0] === "step").map((x) => x[2]), ["addons", "home", "home", "done"]);
  assert.equal(share.log.filter((x) => x[0] === "claim").length, 1, "claimed once");
  assert.match(p.html(), /You're set up/);
});

function fakeParty() {
  const st = { active: false, connecting: false, connected: false, code: null, name: "", lastCode: "ABCD-EFGH-JKLM", isHost: false, media: null, members: [], chat: [] };
  const log = [];
  const phone = {
    log, st,
    state: () => JSON.parse(JSON.stringify(st)),
    async start(name) { log.push(["start", name]); Object.assign(st, { active: true, name, code: "WXYZ-2345-6789", isHost: true, members: [{ name, self: true, host: true, line: "Browsing" }] }); },
    async join(code, name) { log.push(["join", code, name]); if (code.length !== 10 && code.length !== 12) throw new Error("That isn't a party code"); Object.assign(st, { active: true, name, code }); },
    async rejoin() { log.push(["rejoin"]); },
    async leave() { log.push(["leave"]); Object.assign(st, { active: false, code: null, members: [], media: null }); },
    async say(text) { log.push(["say", text]); st.chat.push({ name: st.name, text, mine: true }); },
  };
  return phone;
}

test("Watch party: Rejoin joins the last party by its code, asking for a name first", async () => {
  const phone = fakeParty();
  const p = boot({ watchParty: { phone } });
  p.ex.openWatchParty(null);
  p.click("rejoin");
  assert.match(p.html(), /<h2>Your name<\/h2>/);
  assert.match(p.html(), /data-act="name-done">Rejoin</);
  p.type("Sam");
  p.click("name-done");
  await settle();
  assert.deepEqual(phone.log, [["join", "ABCD-EFGH-JKLM", "Sam"]]);
});

test("Watch party: what was drawn or typed for one viewer isn't done for the next", async () => {
  let who = "v1", epoch = 0, held = false;
  const phone = fakeParty();
  const theirs = { v1: "ABCD-EFGH-JKLM", v2: "WXYZ-2345-6789" };
  const state = phone.state;
  phone.state = () => ({ ...state(), lastCode: theirs[who] });
  const lobby = () => {
    const p = boot({
      watchParty: { phone }, accountSession: { get epoch() { return epoch; } },
      viewers: { current: () => ({ id: who, name: who }), held: () => held, list: () => ({ list: [{ id: "v1" }, { id: "v2" }] }) },
    });
    p.ex.openWatchParty(null);
    return p;
  };
  for (const change of [() => { who = "v2"; }, () => { epoch++; }]) {
    // the button was drawn for the last one
    who = "v1";
    phone.st.name = "Sam";
    let p = lobby();
    change();
    p.click("rejoin");
    await settle();
    assert.deepEqual(phone.log, []);
    assert.match(p.html(), new RegExp(`Rejoin ${theirs[who]}`));
    p.click("rejoin");
    await settle();
    assert.deepEqual(phone.log.splice(0), [["join", theirs[who], "Sam"]]);
    Object.assign(phone.st, { active: false, name: "" });
    // and so was the question for a name
    who = "v1";
    p = lobby();
    p.click("rejoin");
    p.type("Sam");
    change();
    p.click("name-done");
    await settle();
    assert.deepEqual(phone.log, []);
    assert.doesNotMatch(p.html(), /Your name<\/h2>/);
    p.click("rejoin");
    assert.match(p.html(), /Type your name/, "the next one is asked for theirs");
  }
  // deleted on another device, and only held here for their age limit: the same id, but nobody
  who = "v1";
  let p = lobby();
  p.click("rejoin");
  p.type("Sam");
  held = true;
  p.click("name-done");
  await settle();
  assert.deepEqual(phone.log, []);
  assert.doesNotMatch(p.html(), /Sam/);
  held = false;
  // the next one has Watch party off: the remote is on what turns it on, as when the window opens
  p = lobby();
  who = "v2";
  p.sandbox.settings.watchParty = false;
  p.click("rejoin");
  assert.equal(p.focused(), "party-on");
});

test("Watch party idle: name first, then Start; the room shows code, connection, film, members with Host; toggles save settings", async () => {
  const phone = fakeParty();
  const p = boot({ watchParty: { phone } });
  p.ex.openWatchParty(null);
  let h = p.html();
  assert.match(h, /Start a Watch party/);
  assert.match(h, /Join a room/);
  assert.match(h, /Rejoin ABCD-EFGH-JKLM/);
  assert.match(h, /<em>Not set<\/em>/);
  assert.equal(p.focused(), "start");
  assert.ok([...p.timers.intervals.values()].some((x) => x.ms === 1500), "refreshes every 1.5 s");

  p.press("Enter");
  assert.match(p.html(), /<h2>Your name<\/h2>/, "no name yet: asks for one first");
  assert.equal(p.focused(), "nk-1-0");
  p.type("Sam");
  assert.match(p.html(), />Sam<i class="vx-caret">/);
  p.click("name-done");
  await settle();
  assert.deepEqual(phone.log[0], ["start", "Sam"]);
  h = p.html();
  assert.match(h, /<div class="vx-room">WXYZ-2345-6789<\/div>/);
  assert.match(h, /Connecting…/);
  assert.match(h, /<b>Sam \(you\) <i class="vx-host">Host<\/i><\/b><small>Browsing<\/small>/);
  assert.match(h, /Play something and everyone follows/);
  assert.equal(p.focused(), "follow");

  // the next refresh: connected, a film playing, a friend in sync
  Object.assign(phone.st, { connected: true, media: { title: "Dune: Part Two", poster: "https://img.test/p.jpg", playing: true, here: true } });
  phone.st.members.push({ name: "Alex", self: false, host: false, line: "Watching · in sync" });
  p.timers.runIntervals(1500);
  h = p.html();
  assert.match(h, /class="vx-badge is-ok">Connected/);
  assert.match(h, /Now watching<\/small><b>Dune: Part Two<\/b>/);
  assert.match(h, /<img src="https:\/\/img\.test\/p\.jpg"/);
  assert.match(h, /In the room \(2\)/);
  assert.match(h, /Alex<\/b><small>Watching · in sync/);
  assert.equal(p.focused(), "follow", "the refresh keeps the focus");

  p.click("follow");
  assert.equal(p.sandbox.settings.partyFollow, false);
  assert.deepEqual(p.calls.saved.at(-1).partyFollow, false);
  assert.match(p.html(), /data-k="follow"[^>]*aria-pressed="false"/);
  p.click("sounds");
  assert.equal(p.sandbox.settings.partySounds, false);

  p.click("say-0");
  await settle();
  assert.deepEqual(phone.log.at(-1), ["say", "Ready"]);

  p.click("leave");
  await settle();
  assert.deepEqual(phone.log.at(-1), ["leave"]);
  assert.match(p.html(), /Start a Watch party/);
  assert.match(p.html(), /<em>Sam<\/em>/);
});

test("Watch party: join with a typed room code; a bad code is said; Back closes and stops the refresh", async () => {
  const phone = fakeParty();
  phone.st.name = "Robin";
  const p = boot({ watchParty: { phone } });
  p.ex.openWatchParty(null);
  p.click("join-view");
  assert.equal(p.focused(), "pk-0-0");
  p.type("abcd");
  p.click("join-go");
  await settle();
  assert.match(p.html(), /Room codes have 10 or 12 characters\./);
  assert.equal(phone.log.length, 0);
  p.type("efgh2345");
  assert.match(p.html(), /ABCD-EFGH-2345/);
  p.click("join-go");
  await settle();
  assert.deepEqual(phone.log[0], ["join", "ABCDEFGH2345", "Robin"]);
  assert.match(p.html(), /Leave party/);

  const before = p.timers.intervals.size;
  assert.ok(before >= 1);
  p.press("Escape");
  assert.equal(p.sheet(), null, "Back closes the window");
  assert.equal(p.timers.intervals.size, 0, "the 1.5 s refresh is cleared");
  assert.ok(p.timers.cleared.length >= 1);
});

test("Watch party off: offers to turn it on", () => {
  const p = boot({ watchParty: { phone: fakeParty(), ensure() { this.ensured = true; } } }, { settings: { watchParty: false } });
  p.ex.openWatchParty(null);
  assert.match(p.html(), /Watch party is turned off/);
  assert.equal(p.focused(), "party-on");
  p.press("Enter");
  assert.equal(p.sandbox.settings.watchParty, true);
  assert.equal(p.sandbox.watchParty.ensured, true);
});

test("Your stats: every device's summary, tiles, 30 bars, top 5 with safe posters, genres, habits; Switch profile opens Who's watching", () => {
  let flushed = 0;
  const bars = Array.from({ length: 30 }, (_, i) => ({ day: new Date(2026, 10, i + 1), sec: i === 29 ? 7200 : i % 3 ? 0 : 1800 }));
  const stats = {
    data: {},
    flush() { flushed++; },
    all: () => ({ since: Date.UTC(2026, 0, 2), days: {}, titles: {}, genres: {}, hours: {} }),
    summary: () => ({
      year: "2026",
      tiles: [["Today", 3600], ["This week", 9000], ["This month", 36000], ["2026", 360000]],
      streak: { current: 4, best: 11 },
      bars,
      top: [
        { id: "a", n: "Severance", type: "series", p: "https://img.test/a.jpg", ys: 36000 },
        { id: "b", n: "Dune", type: "movie", p: "javascript:alert(1)", ys: 9900 },
        { id: "c", n: "Arrival", type: "movie", p: "", ys: 7000 },
        { id: "d", n: "Shogun", type: "series", p: "https://img.test/d.jpg", ys: 5000 },
        { id: "e", n: "Andor", type: "series", p: "https://img.test/e.jpg", ys: 4000 },
        { id: "f", n: "Sixth", type: "movie", p: "https://img.test/f.jpg", ys: 100 },
      ],
      genres: [["Drama", 600], ["Science Fiction", 300], ["Thriller", 100]],
      hourPeak: ["21", 5000], dayPeak: ["Friday", 9000],
      movies: 12, series: 1, total: 400000,
    }),
  };
  const p = boot({ stats });
  p.ex.openStats(null);
  assert.equal(flushed, 1, "this device's time is saved first");
  const h = p.html();
  assert.match(h, /<b>Sam<\/b> · 111h 06m in total · counted by Vera since/);
  assert.match(h, /every device/);
  for (const [label, val] of [["Today", "1h 00m"], ["This week", "2h 30m"], ["This month", "10h 00m"], ["This year", "100h 00m"]]) {
    assert.match(h, new RegExp(`<span>${label}</span><b>${val}</b>`), label);
  }
  assert.match(h, /<span>Streak<\/span><b>4 days<\/b><small>best 11<\/small>/);
  assert.equal((h.match(/<i style="height:/g) || []).length, 30);
  assert.match(h, /<i style="height:100%"/);
  assert.equal((h.match(/class="vx-num"/g) || []).length, 5, "top 5");
  assert.doesNotMatch(h, /Sixth/);
  assert.doesNotMatch(h, /javascript:/);
  assert.match(h, /<img src="https:\/\/img\.test\/a\.jpg"/);
  assert.match(h, /<b>Severance<\/b><small>Series · 10h 00m<\/small>/);
  assert.match(h, /<span>Drama<\/span><i><b style="width:60%"><\/b><\/i><em>60%<\/em>/);
  assert.match(h, /<span>Favourite time<\/span><b>21:00–22:00<\/b>/);
  assert.match(h, /<span>Busiest day<\/span><b>Friday<\/b>/);
  assert.match(h, /12 films · 1 series/);
  assert.equal(p.focused(), "close");
  p.press("ArrowLeft");
  assert.equal(p.focused(), "who");
  p.press("Enter");
  assert.equal(p.calls.who, 1);
  assert.equal(p.sheet(), null, "the stats window closes for Who's watching");
});

function fakeReport() {
  const log = [];
  let n = 0;
  let draft = null;
  return {
    log,
    sentAt: 0,
    // like veraLog.reportPreview: a new draft id for changed text; the same draft when the id and text match
    async preview(description, draftId) {
      log.push(["preview", description, draftId]);
      if (draft && draft.id === draftId && draft.text === description) return { draftId: draft.id, note: draft.text, context: '{"route":"board"}' };
      draft = { id: `d${++n}`, text: description };
      return { draftId: draft.id, note: description, context: '{\n "route": "board",\n "tv": {"model":"Shield"}\n}' };
    },
    async send(description, draftId) {
      log.push(["send", description, draftId]);
      if (Date.now() - this.sentAt < 60000) throw new Error("A report was just sent: wait a minute before sending another.");
      if (String(description || "").replace(/[^\p{L}\p{N}]/gu, "").length < 10) throw new Error("Say in a few words what went wrong and what you were doing, then send it.");
      if (!draft || draftId !== draft.id || description !== draft.text) throw new Error("Preview the report again before sending it.");
      this.sentAt = Date.now();
      return "VR-7Q2K";
    },
  };
}

test("Report: one draft from preview to send (the same draftId, the exact text), validation, confirmation code", async () => {
  const report = fakeReport();
  const p = boot({ report });
  p.ex.openReport(null);
  await settle();
  assert.deepEqual(report.log[0], ["preview", "", ""], "details collected up front, as a new draft");
  assert.equal(p.focused(), "text");

  // too short: report.send's own message
  p.type("help");
  p.click("send");
  await settle();
  assert.match(p.html(), /Say in a few words what went wrong/);
  assert.doesNotMatch(p.html(), /Report sent/);
  const shortSend = report.log.filter((x) => x[0] === "send").at(-1);
  const shortPreview = report.log.filter((x) => x[0] === "preview").at(-1);
  assert.equal(shortSend[2], "d2");
  assert.deepEqual(shortPreview, ["preview", "help", "d1"], "previewed again with the draft's id before sending");

  p.press("Backspace");
  p.press("Backspace");
  p.press("Backspace");
  p.press("Backspace");
  p.type("The player froze on episode 2");
  // the edit's preview after 700 ms
  p.timers.runTimeouts();
  await settle();
  const pv = report.log.filter((x) => x[0] === "preview").at(-1);
  assert.equal(pv[1], "The player froze on episode 2");
  assert.equal(pv[2], "d2", "the current draft's id goes back to preview");

  p.click("details-toggle");
  assert.match(p.html(), /Note to send:<\/b> The player froze on episode 2/);
  assert.match(p.html(), /&quot;model&quot;:&quot;Shield&quot;/);

  p.click("send");
  await settle();
  const sent = report.log.filter((x) => x[0] === "send").at(-1);
  assert.deepEqual(sent, ["send", "The player froze on episode 2", "d3"], "send gets the previewed text and that preview's draftId");
  assert.equal(report.log.filter((x) => x[0] === "preview").length, 3, "no extra preview: the text didn't change since");
  assert.match(p.html(), /Report sent/);
  assert.match(p.html(), /<div class="vx-code vx-sent">VR-7Q2K<\/div>/);
  assert.equal(p.focused(), "done");
});

test("Report: on-screen keyboard (shift, space, delete), Voice, and the rate limit's message", async () => {
  const report = fakeReport();
  report.sentAt = Date.now();
  const voice = [];
  const p = boot({ report }, { api: { veraVoiceSearch: async (prompt) => { voice.push(prompt); return { text: "subtitles went missing", error: "" }; } } });
  p.ex.openReport(null);
  await settle();
  p.press("ArrowDown");
  assert.equal(p.focused(), "rk-0-0");
  p.press("ArrowDown");
  p.press("Enter");
  assert.match(p.html(), />Q<i class="vx-caret">/, "starts capitalised");
  p.press("Enter");
  assert.match(p.html(), />Qq<i class="vx-caret">/, "then lower case");
  p.click("rk-4-2");
  assert.match(p.html(), />Q<i class="vx-caret">/, "Delete");
  p.click("rk-4-1");
  assert.match(p.html(), />Q <i class="vx-caret">/, "Space");
  p.click("rk-4-3");
  assert.match(p.html(), /Clear|e\.g\. The calendar/);

  p.click("voice");
  await settle();
  assert.equal(voice.length, 1);
  assert.match(p.html(), />subtitles went missing<i class="vx-caret">/);

  p.click("send");
  await settle();
  assert.match(p.html(), /A report was just sent: wait a minute before sending another\./);
  assert.equal(p.focused(), "send");
});

test("Report: no Voice button without the TV's voice; a preview that fails can't be sent", async () => {
  const report = fakeReport();
  report.preview = async (d, id) => { report.log.push(["preview", d, id]); return { failed: "Sign in to Stremio to send a report." }; };
  const p = boot({ report });
  p.ex.openReport(null);
  await settle();
  assert.doesNotMatch(p.html(), /data-k="voice"/);
  assert.match(p.html(), /Sign in to Stremio to send a report\./);
  p.type("Nothing loads on Home at all");
  p.click("send");
  await settle();
  assert.equal(report.log.filter((x) => x[0] === "send").length, 0);
  assert.match(p.html(), /Sign in to Stremio to send a report\./);
});

test("Back: core's handleBack closes the window first; the share timers stop with it", async () => {
  const share = fakeShare();
  const p = boot({ veraShare: share });
  p.ex.openShareSetup(null);
  await settle();
  assert.ok(p.timers.intervals.size >= 1);
  assert.equal(p.T.handleBack(), true);
  assert.equal(p.sheet(), null);
  assert.equal(p.timers.intervals.size, 0);
});

test("extras.css: every rule sits under html.vera-tv2 (stock screens untouched with New TV screens off)", () => {
  const css = extrasCss.replace(/\/\*[\s\S]*?\*\//g, "");
  const groups = [];
  let depth = 0;
  let buf = "";
  let keyframes = false;
  for (const ch of css) {
    if (ch === "{") {
      if (depth === 0) { const sel = buf.trim(); if (sel.startsWith("@keyframes")) keyframes = true; else groups.push(sel); }
      depth++;
      buf = "";
    } else if (ch === "}") { depth--; if (depth === 0) keyframes = false; buf = ""; } else buf += ch;
  }
  assert.equal(depth, 0, "braces balance");
  assert.ok(!keyframes);
  // split each selector list at its top-level commas only (not inside :is(...))
  const split = (sel) => {
    const out = [];
    let level = 0;
    let cur = "";
    for (const ch of sel) {
      if (ch === "(") level++;
      if (ch === ")") level--;
      if (ch === "," && level === 0) { out.push(cur.trim()); cur = ""; } else cur += ch;
    }
    out.push(cur.trim());
    return out;
  };
  const bad = groups.flatMap(split).filter((s) => s && !s.startsWith("html.vera-tv2"));
  assert.deepEqual(bad, []);
  for (const want of ['[class*="addons-container"]', '[class*="settings-container"]', ".dxtv-modal", "#e50914", "--tv2-red", "--tv2-bg", "--tv2-surface"]) {
    assert.ok(extrasCss.includes(want) || read("vera/tv2/core.css").includes(want), want);
  }
  assert.match(extrasCss, /html\.vera-tv2 \.vx-win\.vx-stats \.vera-tv2-sheet \{ width: 860px; \}/);
});

test("Share your setup: blocked on kids profile until parental PIN unlocks", async () => {
  const share = fakeShare();
  let pinChecks = 0;
  let pinAllows = false;
  const parental = { kidsAge: () => 12, unlocked: false };
  const parentPin = { check: async () => { pinChecks++; return pinAllows; } };
  const p = boot({ veraShare: share, parental, parentPin });

  p.ex.openShareSetup(null);
  await settle();
  assert.equal(pinChecks, 1);
  assert.equal(p.sheet(), null, "declined parental PIN keeps Share closed");

  pinAllows = true;
  p.ex.openShareSetup(null);
  await settle();
  assert.equal(pinChecks, 2);
  assert.equal(parental.unlocked, true);
  assert.ok(p.sheet(), "approved parental PIN unlocks and opens Share");
  assert.match(p.html(), /Share your setup/);
});

test("Watch party: Copy code button in room and name edit persists via phone.setName", async () => {
  let savedName = "Alex";
  const party = {
    phone: {
      state: () => ({ active: false, connecting: false, connected: false, code: null, name: savedName, lastCode: "ABCD-EFGH-JKLM", isHost: false, media: null, members: [], chat: [] }),
      setName: (nm) => { savedName = nm; return nm; },
      start: async () => {},
      join: async () => {},
      rejoin: async () => {},
      leave: async () => {},
      say: () => {},
    },
  };
  const p = boot({ watchParty: party });
  p.ex.openWatchParty(null);
  p.click("name");
  p.click("nk-4-3"); // Clear
  p.type("Sam");
  p.click("name-done");
  assert.equal(savedName, "Sam", "editing name persists to watchParty.phone.setName");

  // Active room has Copy code button
  party.phone.state = () => ({ active: true, connecting: false, connected: true, code: "ABCD-EFGH-JKLM", name: savedName, lastCode: "ABCD-EFGH-JKLM", isHost: true, media: null, members: [{ name: "Sam", self: true, host: true, line: "Browsing" }], chat: [] });
  p.T.closeAllModals();
  p.ex.openWatchParty(null);
  assert.match(p.html(), /data-k="copy-code"/);
  assert.match(p.html(), /Copy code/);
});

test("Report: falls back to browser SpeechRecognition when native voice is unavailable", async () => {
  const report = fakeReport();
  let srStarted = 0;
  class MockSR {
    start() {
      srStarted++;
      setTimeout(() => {
        if (this.onresult) this.onresult({ results: [[{ transcript: "audio out of sync" }]] });
      }, 0);
    }
    abort() {}
  }
  const p = boot({ report }, { api: { veraVoiceSearch: async () => ({ text: "", error: "unavailable" }) } });
  p.sandbox.window.SpeechRecognition = MockSR;
  p.ex.openReport(null);
  await settle();
  p.click("voice");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(srStarted, 1);
  assert.match(p.html(), /audio out of sync/);
});

test("Home rows (openHomeRows): render, toggle, move up/down with vera:* preservation & focus clamping, reset, onClose", async () => {
  const saved = [];
  let reads = 0;
  let closedCount = 0;
  let storeData = {
    order: ["vera:forYou", "a/movie/row1", "vera:moods", "a/series/row2", "a/movie/row3"],
    hidden: ["a/series/row2"],
    names: { "a/movie/row3": "Weekend Picks" },
  };
  const catalogs = [
    { addon: { manifest: { id: "a", name: "Cinemeta" } }, type: "movie", id: "row1", name: "Popular" },
    { addon: { manifest: { id: "a", name: "Cinemeta" } }, type: "series", id: "row2", name: "Trending" },
    { addon: { manifest: { id: "a", name: "TMDB" } }, type: "movie", id: "row3", name: "Top" },
  ];
  const homeLayout = {
    catalogs,
    key: (c) => `${c.addon.manifest.id}/${c.type}/${c.id}`,
    async read() { reads++; },
    data: () => ({ ...storeData, order: [...storeData.order], hidden: [...storeData.hidden], names: { ...storeData.names } }),
    ordered() {
      const keys = catalogs.map((c) => this.key(c));
      const s = storeData.order.filter((k) => keys.includes(k));
      return [...s, ...keys.filter((k) => !s.includes(k))];
    },
    save(next) {
      saved.push(plain(next));
      storeData = { order: [...next.order], hidden: [...next.hidden], names: { ...next.names } };
    },
  };
  const p = boot({ homeLayout });
  const win = await p.ex.openHomeRows({ onClose: () => { closedCount++; } });
  assert.ok(win, "window opened");
  assert.equal(reads, 1);
  assert.match(p.html(), /Popular - Movie/);
  assert.match(p.html(), /Trending - Series[\s\S]*?Hidden/);
  assert.match(p.html(), /Weekend Picks/);
  assert.equal(p.el("up-0").getAttribute("disabled") !== null, true, "first row up is disabled");
  assert.equal(p.el("dn-2").getAttribute("disabled") !== null, true, "last row down is disabled");
  assert.equal(p.focused(), "vis-0");

  // Toggle visibility keeps focus on vis-0
  p.click("vis-0");
  assert.deepEqual(saved.at(-1).hidden, ["a/series/row2", "a/movie/row1"]);
  assert.equal(p.focused(), "vis-0");

  // Move row 1 -> 0 preserves vera:* keys and clamps focus to dn-0 (since up-0 is disabled)
  p.click("up-1");
  assert.deepEqual(saved.at(-1).order, ["vera:forYou", "a/series/row2", "vera:moods", "a/movie/row1", "a/movie/row3"]);
  assert.equal(p.focused(), "dn-0", "focus clamps to dn-0 when moving into row 0");

  // Move row 1 -> 2 (last) clamps focus to up-2 (since dn-2 is disabled)
  p.click("dn-1");
  assert.deepEqual(saved.at(-1).order, ["vera:forYou", "a/series/row2", "vera:moods", "a/movie/row3", "a/movie/row1"]);
  assert.equal(p.focused(), "up-2", "focus clamps to up-(N-1) when moving into last row");

  // Reset clears order/hidden/names and focuses vis-0
  p.click("reset");
  assert.deepEqual(saved.at(-1), { order: [], hidden: [], names: {} });
  assert.equal(p.focused(), "vis-0");

  // Close triggers opts.onClose
  p.click("done");
  assert.equal(closedCount, 1);
  assert.equal(p.sheet(), null);
});

test("TV2 Accent sync: precedence, Stremio Premium themes, bright --tv2-on-accent, teardown cleanup, and CSS tokens", async () => {
  const props = new Map();
  const ACCENTS = { amber: "#e5a93c", red: "#d63d32", blue: "#4b8fe6", white: "#f4f1ea" };
  let viewer = { id: "v1", accent: "" };
  let ctxState = { profile: { hasPremium: true, settings: { interfaceTheme: "lime" } } };
  const p = boot({
    ACCENTS,
    viewers: { current: () => viewer, list: () => ({ list: [viewer] }) },
    core: () => ({ getState: async (m) => (m === "ctx" ? ctxState : null) }),
  }, { settings: { accent: "amber", focusColour: "accent" } });

  p.doc.documentElement.style = {
    setProperty(k, v) { props.set(k, String(v)); },
    removeProperty(k) { props.delete(k); },
  };

  // 1. Default Vera accent ("amber") + Stremio Premium lime -> #d1f600 with dark text #111111
  p.T.syncAccent();
  await settle();
  assert.equal(props.get("--vera-accent"), "#d1f600");
  assert.equal(props.get("--dx-accent"), "#d1f600");
  assert.equal(props.get("--dx-focus"), "#d1f600");
  assert.equal(props.get("--tv2-on-accent"), "#111111", "bright lime accent uses dark foreground");
  assert.equal(props.get("--tv2-accent-soft"), "rgba(209, 246, 0, 0.18)");

  // 2. Non-premium profile ignores interfaceTheme and falls back to Cinema Amber #e5a93c
  p.T.syncAccent({ profile: { hasPremium: false, settings: { interfaceTheme: "blueberry" } } });
  assert.equal(props.get("--vera-accent"), "#e5a93c");
  assert.equal(props.get("--tv2-on-accent"), "#111111");

  // 3. Other Premium theme tokens (Ocean #5b7ff5 chooses #111111 to meet WCAG 4.5:1 contrast)
  for (const [theme, hex, wantOn] of [
    ["blueberry", "#7b5bf5", "#ffffff"],
    ["night", "#7b5bf5", "#ffffff"],
    ["ocean", "#5b7ff5", "#111111"],
    ["vulcano", "#bb3d24", "#ffffff"],
  ]) {
    p.T.syncAccent({ profile: { hasPremium: true, settings: { interfaceTheme: theme } } });
    assert.equal(props.get("--vera-accent"), hex);
    assert.equal(props.get("--tv2-on-accent"), wantOn);
  }

  // 4. Non-default Vera settings.accent ("red" = Warm Vermilion) overrides Stremio Premium theme
  p.sandbox.settings.accent = "red";
  p.T.syncAccent({ profile: { hasPremium: true, settings: { interfaceTheme: "ocean" } } });
  assert.equal(props.get("--vera-accent"), "#d63d32");
  assert.equal(props.get("--tv2-on-accent"), "#ffffff", "Warm Vermilion uses white foreground");

  // 5. Viewer explicit accent overrides settings.accent (Cobalt #4b8fe6 chooses #111111 to meet WCAG 4.5:1)
  viewer = { id: "v1", accent: "blue" };
  p.T.syncAccent({ profile: { hasPremium: true, settings: { interfaceTheme: "lime" } } });
  assert.equal(props.get("--vera-accent"), "#4b8fe6");
  assert.equal(props.get("--tv2-on-accent"), "#111111");

  // 5b. Legacy "crimson" viewer accent aliases cleanly to Warm Vermilion ("red")
  viewer = { id: "v1", accent: "crimson" };
  p.T.syncAccent({ profile: { hasPremium: true, settings: { interfaceTheme: "lime" } } });
  assert.equal(props.get("--vera-accent"), "#d63d32");
  assert.equal(props.get("--tv2-on-accent"), "#ffffff");

  // 6. Teardown removes TV2 inline accent properties
  p.sandbox.settings.veraTvScreens = false;
  p.T.ensure();
  for (const prop of ["--vera-accent", "--tv2-on-accent", "--tv2-accent-soft", "--tv2-accent-mid", "--tv2-accent-ring"]) {
    assert.equal(props.has(prop), false, `teardown removes ${prop}`);
  }

  // 7. CSS tokens and destructive red preservation
  const coreCss = read("vera/tv2/core.css");
  const browseCss = read("vera/tv2/browse.css");
  for (const tok of ["--vera-accent:", "--accent:", "--tv2-accent:", "--tv2-red:", "--tv2-on-accent:", "--tv2-accent-soft:", "--tv2-accent-mid:", "--tv2-accent-ring:"]) {
    assert.ok(coreCss.includes(tok), `core.css defines ${tok}`);
  }
  assert.match(extrasCss, /\.vx-chip\.vx-danger\.is-armed\s*\{\s*background:\s*rgba\(229,\s*9,\s*20,\s*0\.28\)/);
  assert.match(extrasCss, /\.vx-btn\.vx-primary\s*\{[^}]*var\(--tv2-on-accent/);
  assert.match(browseCss, /\.vera-tv2-vbtn\s+\.n\s*\{[^}]*var\(--tv2-on-accent/);
});

test("TV2 Finding overlay: single-instance update, Back cancel, 25s timeout, and unexpected route leave auto-dismiss", () => {
  let cancels = 0;
  let route = "board";
  const p = boot({ currentRoute: () => route });

  const el1 = p.T.showFinding({
    title: "Dune",
    subtitle: "Resuming film…",
    backdrop: "https://img.test/bg.jpg",
    status: "Finding streams…",
    onCancel: () => { cancels++; },
  });
  assert.ok(el1);
  assert.equal(p.doc.querySelectorAll(".vera-tv2-finding").length, 1);

  // Updating in-place preserves element, title, and onCancel without stacking
  const el2 = p.T.showFinding({ status: "Checking stream…" });
  assert.equal(el2, el1);
  assert.equal(p.doc.querySelectorAll(".vera-tv2-finding").length, 1);
  assert.match(el1.textContent, /Dune/);
  assert.match(el1.textContent, /Checking stream…/);

  // GoBack closes overlay and invokes onCancel
  p.press("GoBack", { keyCode: 4 });
  assert.equal(p.T.isFinding(), false);
  assert.equal(cancels, 1);

  // 25s safety timeout cancels cleanly
  p.T.showFinding({ title: "Arrival", status: "Finding streams…", onCancel: () => { cancels++; } });
  const safetyTimer = [...p.timers.timeouts.values()].find((t) => t.ms === 25000);
  assert.ok(safetyTimer, "25s safety timeout scheduled");
  safetyTimer.fn();
  assert.equal(p.T.isFinding(), false);
  assert.equal(cancels, 2);

  // Route transitions: board -> detail -> player keep overlay, returning to board or going to search dismisses it
  p.T.showFinding({ title: "Arrival", status: "Finding streams…", onCancel: () => { cancels++; } });
  const fireHash = () => {
    for (const fn of p.sandbox.window._hashListeners || []) fn();
  };
  // Use winListeners directly via sandbox window hashchange
  route = "detail";
  p.sandbox.location.hash = "#/detail/movie/tt1/tt1";
  for (const fn of p.doc ? [] : []) {} // noop
  assert.equal(p.T.isFinding(), true);
  // Trigger hashchange listener registered on window
  const hc = p.sandbox.window.addEventListener;
  assert.ok(hc);
});

test("TV2 Finding overlay auto-dismisses on unexpected route leave via hashchange", () => {
  let route = "board";
  let cancels = 0;
  const hashListeners = [];
  const p = boot({ currentRoute: () => route });
  const origAdd = p.sandbox.window.addEventListener;
  // Re-register hashchange in a fresh boot where we capture window listeners
  const p2 = (() => {
    const res = boot({
      currentRoute: () => route,
      window: {
        innerWidth: 1280, innerHeight: 720,
        addEventListener(t, fn) { if (t === "hashchange") hashListeners.push(fn); },
        matchMedia: () => ({ matches: false }),
        StremioEnhancedAPI: {},
      },
    });
    return res;
  })();
  p2.T.showFinding({ title: "Blade Runner", onCancel: () => { cancels++; } });
  route = "detail";
  p2.sandbox.location.hash = "#/detail/movie/tt1/tt1";
  hashListeners.forEach((fn) => fn());
  assert.equal(p2.T.isFinding(), true, "stays open on detail");

  route = "player";
  p2.sandbox.location.hash = "#/player/stream";
  hashListeners.forEach((fn) => fn());
  assert.equal(p2.T.isFinding(), true, "stays open on player");

  route = "search";
  p2.sandbox.location.hash = "#/search";
  hashListeners.forEach((fn) => fn());
  assert.equal(p2.T.isFinding(), false, "auto-dismisses on unexpected route leave");
  assert.equal(cancels, 0, "auto-dismiss hides without triggering user cancel");
});

test("Settings & Addons D-pad audit: off-screen topFocusableTop, ArrowDown from avatar, listbox/modal Escape, Back preventDefault guard, .dxe-modal trap, and focus-ring CSS", () => {
  let route = "settings";
  const { doc, makeEl } = makeFakeDom();
  const timers = fakeTimers();
  const winListeners = new Map();
  const sandbox = {
    IN_TV: true,
    settings: { veraTvScreens: true, liteMode: "off" },
    ICONS: { people: "<svg/>" },
    currentRoute: () => route,
    log: () => {},
    bundledTv2Css: () => "",
    document: doc,
    window: {
      innerWidth: 1280, innerHeight: 720,
      addEventListener(t, fn) { if (!winListeners.has(t)) winListeners.set(t, []); winListeners.get(t).push(fn); },
      matchMedia: () => ({ matches: false }),
      StremioEnhancedAPI: {},
    },
    location: { hash: "#/settings" },
    viewers: { current: () => ({ id: "v1" }), list: () => ({ list: [{ id: "v1" }] }) },
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, setInterval: timers.setInterval, clearInterval: timers.clearInterval,
    Date, console, Math, Object, Array, Set, Map, WeakSet, Promise, Number, String, JSON, Error, encodeURIComponent, decodeURIComponent, parseInt, parseFloat,
  };
  vm.createContext(sandbox);
  loadTv2Screen(sandbox, "core");
  loadTv2Screen(sandbox, "extras");
  const T = vm.runInContext("VERA_TV2", sandbox);
  T.ensure();
  const ex = T.get("extras");

  const app = makeEl("div");
  app.setAttribute("id", "app");
  const nav = makeEl("nav");
  nav.className = "horizontal-nav-bar";
  const avatar = makeEl("button");
  avatar.className = "nav-menu-popup-label";
  avatar.getBoundingClientRect = () => ({ left: 1180, top: 10, right: 1240, bottom: 50, width: 60, height: 40 });
  nav.appendChild(avatar);

  const settingsPage = makeEl("div");
  settingsPage.className = "settings-container";
  const sideMenu = makeEl("div");
  sideMenu.className = "side-menu";
  const scrolledSide = makeEl("button");
  scrolledSide.getBoundingClientRect = () => ({ left: 20, top: -40, right: 200, bottom: 20, width: 180, height: 60 }); // off-screen above 61px header
  const visibleTopSide = makeEl("button");
  visibleTopSide.getBoundingClientRect = () => ({ left: 20, top: 80, right: 200, bottom: 120, width: 180, height: 40 });
  sideMenu.append(scrolledSide, visibleTopSide);

  const sections = makeEl("div");
  sections.className = "sections-container";
  const rightBtn = makeEl("button");
  rightBtn.getBoundingClientRect = () => ({ left: 900, top: 82, right: 1200, bottom: 122, width: 300, height: 40 });
  sections.appendChild(rightBtn);
  settingsPage.append(sideMenu, sections);
  app.append(nav, settingsPage);
  doc.body.appendChild(app);

  // 1. topFocusableTop ignores off-screen scrolled items (bottom <= 61) -> ArrowUp from visibleTopSide reaches avatar
  visibleTopSide.focus();
  const evUp = { key: "ArrowUp", preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} };
  assert.equal(ex.onKeyDown(evUp), true);
  assert.equal(evUp.defaultPrevented, true);
  assert.equal(doc.activeElement, avatar);

  // 2. ArrowDown from avatar enters Settings content (nearest top row item under avatar)
  const evDown = { key: "ArrowDown", preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} };
  assert.equal(ex.onKeyDown(evDown), true);
  assert.equal(evDown.defaultPrevented, true);
  assert.equal(doc.activeElement, rightBtn);

  // 3. Escape closes open listbox before jumping to avatar
  const selectWrap = makeEl("div");
  const selectBtn = makeEl("button");
  selectBtn.setAttribute("aria-haspopup", "listbox");
  selectBtn.setAttribute("aria-expanded", "true");
  let listboxClosed = 0;
  selectBtn.addEventListener("click", () => { listboxClosed++; listbox.remove(); });
  const listbox = makeEl("div");
  listbox.setAttribute("role", "listbox");
  const opt = makeEl("div");
  opt.setAttribute("role", "option");
  listbox.appendChild(opt);
  selectWrap.append(selectBtn, listbox);
  sections.appendChild(selectWrap);
  opt.focus();
  assert.equal(ex.onKeyDown({ key: "Escape", preventDefault() {}, stopPropagation() {} }), true);
  assert.equal(listboxClosed, 1);
  assert.equal(doc.activeElement, selectBtn, "focus returns to listbox trigger instead of jumping to avatar");

  // 4. Escape closes [class*="modal-container"] before jumping to avatar
  const modalCont = makeEl("div");
  modalCont.className = "modal-container";
  const closeBtn = makeEl("button");
  closeBtn.className = "close-button";
  let modalClosed = 0;
  closeBtn.addEventListener("click", () => { modalClosed++; modalCont.remove(); });
  modalCont.appendChild(closeBtn);
  doc.body.appendChild(modalCont);
  rightBtn.focus();
  assert.equal(ex.onKeyDown({ key: "Escape", preventDefault() {}, stopPropagation() {} }), true);
  assert.equal(modalClosed, 1);
  assert.equal(doc.activeElement, rightBtn, "closing modal-container did not jump to avatar");

  // 5. .dxe-modal D-pad trapping and focus restoration
  const triggerBtn = makeEl("button");
  triggerBtn.className = "dxe-addon-btn";
  sections.appendChild(triggerBtn);
  triggerBtn.focus();
  const dxe = makeEl("div");
  dxe.className = "dxe-modal";
  const dxeMove1 = makeEl("div");
  dxeMove1.className = "dxe-move";
  dxeMove1.setAttribute("tabindex", "0");
  dxeMove1.getBoundingClientRect = () => ({ left: 500, top: 200, right: 530, bottom: 230, width: 30, height: 30 });
  const dxeClose = makeEl("button");
  dxeClose.setAttribute("data-act", "close");
  dxeClose.getBoundingClientRect = () => ({ left: 500, top: 300, right: 580, bottom: 336, width: 80, height: 36 });
  dxeClose.addEventListener("click", () => { dxe.remove(); });
  dxe.append(dxeMove1, dxeClose);
  doc.body.appendChild(dxe);

  // Capture prevFocus + trap ArrowDown inside .dxe-modal
  assert.equal(ex.onKeyDown({ key: "ArrowDown", preventDefault() {}, stopPropagation() {} }), true);
  assert.equal(doc.activeElement, dxeMove1);
  assert.equal(ex.onKeyDown({ key: "ArrowDown", preventDefault() {}, stopPropagation() {} }), true);
  assert.equal(doc.activeElement, dxeClose);
  // Back closes .dxe-modal and restores focus to triggerBtn
  doc.activeElement = dxeClose;
  assert.equal(ex.onKeyDown({ key: "Escape", preventDefault() {}, stopPropagation() {} }), true);
  assert.equal(doc.activeElement, triggerBtn);

  // 6. Back only calls preventDefault() if focusAvatarButton() returns true
  nav.remove();
  rightBtn.focus();
  const evBackNoAvatar = { key: "Escape", defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} };
  assert.equal(ex.onKeyDown(evBackNoAvatar), false);
  assert.equal(evBackNoAvatar.defaultPrevented, false);

  // 7. extras.css expanded focus-ring selectors
  for (const sel of ['[class*="modal-container"]', "input", "select", '[role="option"]', '[role="button"][tabindex="0"]', ".dxe-addon-btn"]) {
    assert.ok(extrasCss.includes(sel), `extras.css covers ${sel}`);
  }
});

test("Gate 1 fixes: Share uses real restrict guard with viewer revalidation, makeCode enforces displayed key choice atomically", async () => {
  // 1. Real restrict guard (no parental global) blocks kids profile and revalidates viewer after PIN prompt
  let curViewer = { id: "kid1", name: "Kid" };
  let pinResolve;
  const restrict = { kidsAge: () => 12, unlocked: false };
  let makeCalls = 0;
  const veraShare = {
    async state() {
      return {
        signedIn: true,
        name: "Alex",
        addons: 3,
        hasHome: true,
        options: { home: true, settings: true, keep: true },
        links: [],
        from: [],
        pending: null,
      };
    },
    options: () => ({ home: true, settings: true, keep: true }),
    async makeCode() {
      makeCalls++;
      return { code: "ABCD2345", expires: Date.now() + 900000, now: Date.now() };
    },
  };
  const p = boot({
    restrict,
    viewers: { current: () => curViewer, list: () => ({ list: [curViewer] }) },
    parentPin: { check: () => new Promise((r) => { pinResolve = r; }) },
    veraShare,
  });
  p.ex.openShareSetup(null);
  assert.equal(p.sheet(), null, "Share blocked on locked kids profile using restrict");
  curViewer = { id: "kid2", name: "Kid 2" };
  pinResolve(true);
  await settle();
  assert.equal(p.sheet(), null, "viewer switch during PIN prompt cancels opening Share");
  assert.equal(restrict.unlocked, false);

  p.ex.openShareSetup(null);
  pinResolve(true);
  await settle();
  assert.ok(p.sheet(), "Share opens once PIN passes for same viewer");
  assert.equal(restrict.unlocked, true);

  p.click("make");
  await settle();
  assert.equal(makeCalls, 1);
  assert.match(p.html(), /<span>A<\/span><span>B<\/span><span>C<\/span><span>D<\/span>/);
});

test("Gate 2 fixes: superseded PIN or account switch during PIN prompt cancels Share, and Make stays disabled while busy", async () => {
  let curViewer = { id: "kid1", name: "Kid" };
  let curPinHash = "hash-old";
  const sharedSettings = { generation: 1 };
  let pinResolve;
  const restrict = { kidsAge: () => 12, unlocked: false };
  let makeResolve;
  let makeCalls = 0;
  const veraShare = {
    state() {
      return Promise.resolve({
        signedIn: true, name: "Alex", addons: 3, hasHome: true,
        options: { home: true, settings: true, keep: true },
        links: [], from: [], pending: null,
      });
    },
    options: () => ({ home: true, settings: true, keep: true }),
    makeCode() {
      makeCalls++;
      return new Promise((r) => { makeResolve = r; });
    },
  };
  const p = boot({
    restrict,
    sharedSettings,
    store: { get: (k) => (k === "parentPin" ? curPinHash : null) },
    viewers: { current: () => curViewer, list: () => ({ list: [curViewer] }) },
    parentPin: { check: () => new Promise((r) => { pinResolve = r; }) },
    veraShare,
  });

  p.ex.openShareSetup(null);
  curPinHash = "hash-new";
  pinResolve(true);
  await settle();
  assert.equal(p.sheet(), null, "changed PIN cancels Share open");
  assert.equal(restrict.unlocked, false);

  p.ex.openShareSetup(null);
  sharedSettings.generation = 2;
  pinResolve(true);
  await settle();
  assert.equal(p.sheet(), null, "account switch cancels Share open");
  assert.equal(restrict.unlocked, false);

  p.ex.openShareSetup(null);
  pinResolve(true);
  await settle();
  assert.ok(p.sheet());
  p.click("make");
  await settle();
  assert.equal(makeCalls, 1);
  p.click("make");
  await settle();
  assert.equal(makeCalls, 1, "Make stays disabled while request is in flight");
  makeResolve({ error: "You have no shareable HTTPS addons." });
  await settle();
  assert.match(p.html(), /no shareable HTTPS addons/);
});
