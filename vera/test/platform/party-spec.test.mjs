// REV 145: the watch party against vera/proofs/PartySpec.lean. The proof writes vera/test/fixtures/party-spec.json
// (lean --run vera/proofs/PartySpec.lean > vera/test/fixtures/party-spec.json) and every case replays here against
// dxbi.plugin.js's partyRules. The rest checks the phone/TV glue (a missed follow returns to the player still open), the
// party's problem-log entries and the phone's party toasts in its native player.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { partyRules as rules } from "../../party/rules.js";
import { createPlaybackSession } from "../../bridge/playback-session.js";
import { createPluginAdapter } from "../../bridge/plugin-adapter.js";
import { createPartyController } from "../../bridge/playback/party-video.js";
import { playbackBindings } from "../playback-vm.mjs";
import { repoRoot } from "../repo.mjs";

const text = (rel) => readFileSync(join(repoRoot, rel), "utf8").replace(/\r\n/g, "\n");
const plugin = text("dxbi.plugin.js");
const page = text("tv/app/src/main/assets/dxbi-tv.js");
const lean = text("vera/proofs/PartySpec.lean");
const fixture = JSON.parse(text("vera/test/fixtures/party-spec.json"));
const block = (js, from, to) => {
  const a = js.indexOf(from);
  const b = js.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, `block ${from.trim()} … ${to.trim()}`);
  return js.slice(a, b);
};
const flush = () => new Promise(setImmediate);

describe("PartySpec.lean: the watch party's rules", () => {
  test("the fixture is the Lean file's, and the theorems it rests on are there", () => {
    assert.equal(fixture.spec, "vera/proofs/PartySpec.lean");
    for (const name of ["newer_asymm", "newer_trans", "newer_total", "fold_max", "converge", "doc_old_order_matters",
      "doc_new_order_free", "someone_controls", "owner_never_removed", "no_self_removal", "mod_keeps_mods", "waits_bounded",
      "host_agrees", "host_present", "party_never_closes_player", "trace_keeps_player", "no_reopen_same", "miss_restores",
      "doc_old_kicks_out", "wait_ends", "nudge_bounds", "nudge_resettable", "doc_old_reset_misses_edge"]) {
      assert.match(lean, new RegExp(`theorem ${name}\\b`), name);
    }
    assert.doesNotMatch(lean.replace(/\/-[\s\S]*?-\//g, ""), /\bsorry\b/);
    assert.ok(fixture.newer.length >= 1000 && fixture.control.length >= 1000 && fixture.follow.length >= 48);
  });

  test("newer: the strict total order on (rev, author, anchor) (newer_total, converge)", () => {
    for (const c of fixture.newer) assert.equal(rules.newer(c.a, c.b), c.newer, JSON.stringify(c));
    assert.equal(rules.newer({ rev: 1, by: "a", at: 0 }, null), true);
  });

  test("converge: any delivery order keeps the same timeline", () => {
    const states = fixture.newer.map((c) => c.a).filter((s, i, all) => all.findIndex((x) => JSON.stringify(x) === JSON.stringify(s)) === i);
    const keep = (list) => list.reduce((cur, s) => (rules.newer(s, cur) ? s : cur), null);
    // (the fixture's states with one (rev, by, at) each: the same author never states two timelines at one moment)
    const keyed = states.filter((s, i, all) => all.findIndex((x) => x.rev === s.rev && x.by === s.by && x.at === s.at) === i);
    const want = keep(keyed);
    for (let seed = 1; seed <= 200; seed++) {
      let r = seed;
      const shuffled = [...keyed].sort(() => ((r = (r * 1103515245 + 12345) % 2147483648) / 2147483648) - 0.5);
      assert.deepEqual(keep(shuffled), want);
    }
  });

  test("mayControl, mayRemove and mayWait are the proof's", () => {
    for (const c of fixture.control) {
      assert.equal(rules.mayControl({ id: c.id, owner: c.owner || null, ownerHere: c.ownerHere, open: c.open, mods: c.mods, online: c.online, host: c.host }),
        c.may, JSON.stringify(c));
    }
    for (const c of fixture.remove) assert.equal(rules.mayRemove({ by: c.by, target: c.target, owner: c.owner, mods: c.mods }), c.may, JSON.stringify(c));
    for (const c of fixture.wait) assert.equal(rules.mayWait(c.times, c.now), c.may, JSON.stringify(c));
  });

  test("hostOf: the creator, else the earliest mod, else the earliest member (host_agrees)", () => {
    for (const c of fixture.host) {
      const mods = c.members.filter((m) => m.mod).map((m) => m.id);
      assert.equal(rules.hostOf(c.members, mods), c.host, JSON.stringify(c));
    }
    assert.equal(rules.hostOf([], []), null);
  });

  test("followPlan and missPlan: the host's new title never takes a viewer out of what's playing", () => {
    for (const c of fixture.follow) {
      const here = c.here === null ? null : c.here;
      assert.equal(rules.followPlan({ host: c.host, followOn: c.followOn, here, playerOpen: c.playerOpen, target: c.target }), c.plan, JSON.stringify(c));
    }
    for (const c of fixture.miss) assert.equal(rules.missPlan(c.held), c.plan);
  });

  test("waitStep: a pause for someone loading ends within 25 s (wait_ends)", () => {
    for (const c of fixture.waitStep) assert.equal(rules.waitStep(c), c.act, JSON.stringify(c));
  });

  test("nudge stays within 0.9×–1.1× and every speed it sets is put back (nudge_resettable)", () => {
    for (const c of fixture.nudge) {
      const rate = rules.nudge(c.diffMs / 1000);
      assert.equal(Math.round(rate * 1000), c.rate, `drift ${c.diffMs} ms`);
      assert.equal(rules.ownRate(rate), c.own, `drift ${c.diffMs} ms`);
    }
    for (const c of fixture.own) assert.equal(rules.ownRate(c.rate / 1000), c.own, `rate ${c.rate}`);
    // (the native player's float: 1.1f and 0.9f as doubles)
    assert.equal(rules.ownRate(Math.fround(1.1)), true);
    assert.equal(rules.ownRate(Math.fround(0.9)), true);
    assert.equal(rules.ownRate(1.25), false, "a speed the viewer chose stays");
  });

  test("the party uses the rules, not copies of them", () => {
    const party = block(plugin, "    const party = {", "    async function findStream(");
    assert.match(party, /newer\(a, b\) \{\n\s+return partyRules\.newer\(a, b\);/);
    assert.match(party, /return partyRules\.hostOf\(this\.members\(\), this\.owned \? this\.roster\.mods : \[\]\);/);
    assert.match(party, /partyRules\.waitStep\(/);
    assert.match(party, /this\.setRate\(partyRules\.nudge\(diff\)\)/);
    assert.match(party, /if \(v && partyRules\.ownRate\(v\.playbackRate\)\) v\.playbackRate = 1;/);
    assert.match(party, /partyRules\.followPlan\(/);
    assert.match(party, /releaseRoute\(moved \? "moved" : partyRules\.missPlan\(true\)\)/);
  });
});

// The party's follow() with a stand-in for the page around it
function followHarness({ here = "ep1", hold = true, stream = null } = {}) {
  const follow = block(plugin, "      async follow(media, {", "      addChat(");
  const calls = { navigated: [], released: [], lookups: [], notes: [], toasts: [], held: 0 };
  const ctx = {
    IN_TV: true,
    partyRules: rules,
    note: (code, extra) => calls.notes.push({ code, ...extra }),
    local: { hereVideoId: () => here },
    ui: { showJoining() {}, hideJoining() {}, toast: (t) => calls.toasts.push(t) },
    window: { __dxbiTv: {
      holdPartyRoute: () => {
        if (!hold) return null;
        calls.held++;
        const release = (how) => calls.released.push(how);
        release.current = () => true;
        return release;
      },
      queuePartyRoute() {},
    } },
    findStream: (media, wanted, opts) => new Promise((resolve) => calls.lookups.push({ media, wanted, opts, resolve })),
    navigate: (link) => calls.navigated.push(link),
    log() {}, setTimeout() {}, Date, Math,
  };
  const party = vm.runInNewContext(`const party = { active: true, links: [], state: {}, ${follow} }; party`, ctx);
  return { party, calls, ctx };
}

describe("following the host (party_never_closes_player)", () => {
  test("already playing the host's title: no lookup, no close and reopen (no_reopen_same)", async () => {
    const h = followHarness({ here: "ep1" });
    h.party.state.media = { videoId: "ep1", type: "series", metaId: "tt1" };
    await h.party.follow(h.party.state.media, { host: false, followOn: true });
    assert.equal(h.calls.lookups.length, 0);
    assert.equal(h.calls.held, 0);
  });

  test("nothing found under an open player: back to that player, never the title page", async () => {
    const h = followHarness({ here: "ep1" });
    const media = { videoId: "ep2", type: "series", metaId: "tt1", title: "Ep 2" };
    h.party.state.media = media;
    const running = h.party.follow(media, { host: false, followOn: true });
    assert.equal(h.calls.held, 1);
    assert.equal(h.calls.lookups[0].opts.replace, true);
    h.calls.lookups[0].resolve(null);
    await running;
    assert.deepEqual(h.calls.released, ["restore"]);
    assert.deepEqual(h.calls.navigated, []);
    assert.match(h.calls.toasts[0], /still playing yours/);
    assert.deepEqual(h.calls.notes.map((n) => [n.code, n.kept]), [["noStream", true]]);
  });

  test("found: moves to the host's stream, the held route isn't restored", async () => {
    const h = followHarness({ here: "ep1" });
    const media = { videoId: "ep2", type: "series", metaId: "tt1" };
    h.party.state.media = media;
    const running = h.party.follow(media, { host: false, followOn: true });
    h.calls.lookups[0].resolve({ link: "#/player/ep2", fallback: false });
    await running;
    assert.deepEqual(h.calls.navigated, ["#/player/ep2"]);
    assert.deepEqual(h.calls.released, ["moved"]);
    assert.equal(h.calls.notes[0].code, "follow");
    assert.equal(h.calls.notes[0].match, "exact");
  });

  test("the host coming back to what plays here calls the lookup off, and its player stays", async () => {
    const h = followHarness({ here: "ep1" });
    const ep2 = { videoId: "ep2", type: "series", metaId: "tt1" };
    h.party.state.media = ep2;
    const running = h.party.follow(ep2, { host: false, followOn: true });
    const ep1 = { videoId: "ep1", type: "series", metaId: "tt1" };
    h.party.state.media = ep1;
    await h.party.follow(ep1, { host: false, followOn: true });
    h.calls.lookups[0].resolve({ link: "#/player/ep2" });
    await running;
    assert.deepEqual(h.calls.navigated, []);
    assert.deepEqual(h.calls.released, ["restore"]);
    assert.equal(h.calls.lookups.length, 1);
  });

  test("a lookup that throws also goes back to the player", async () => {
    const h = followHarness({ here: "ep1" });
    const media = { videoId: "ep2", type: "series", metaId: "tt1" };
    h.party.state.media = media;
    h.ctx.findStream = () => Promise.reject(Object.assign(new Error("x"), { name: "TypeError" }));
    await h.party.follow(media, { host: false, followOn: true });
    assert.deepEqual(h.calls.released, ["restore"]);
    assert.equal(h.calls.notes[0].code, "followFailed");
    assert.equal(h.calls.notes[0].error, "TypeError");
  });

  test("the host and Follow off never follow", async () => {
    for (const opts of [{ host: true, followOn: true }, { host: false, followOn: false }]) {
      const h = followHarness({ here: "ep1" });
      const media = { videoId: "ep2", type: "series", metaId: "tt1" };
      h.party.state.media = media;
      await h.party.follow(media, opts);
      assert.equal(h.calls.lookups.length, 0);
    }
  });

  test("nothing playing here: the title page, as before", async () => {
    const h = followHarness({ here: null });
    const media = { videoId: "ep2", type: "series", metaId: "tt1" };
    h.party.state.media = media;
    const running = h.party.follow(media, { host: false, followOn: true });
    assert.equal(h.calls.held, 0);
    assert.equal(h.calls.lookups[0].opts.replace, false);
    h.calls.lookups[0].resolve(null);
    await running;
    assert.deepEqual(h.calls.released, []);
    assert.equal(h.calls.notes[0].kept, false);
  });
});

// party-video.js with a page around it
function tvHarness() {
  const controls = [];
  const notes = [];
  const routes = [];
  const session = createPlaybackSession();
  const ctx = {
    native: { control: (c) => controls.push(c) },
    tv: {},
    location: { hash: "#/player/a" },
    history: {
      state: { idx: 3 },
      replaceState(state, _title, hash) { ctx.location.hash = hash; },
    },
    PopStateEvent: class { constructor(type, init) { this.type = type; this.state = init && init.state; } },
    routes,
  };
  ctx.window = {
    PopStateEvent: ctx.PopStateEvent,
    Event,
    __dxbi: { partyInfo: () => ({ host: false, code: "X", people: [] }), veraPartyNote: (code, d) => notes.push({ code, ...d }) },
    dispatchEvent: (ev) => routes.push([ev.type, ctx.location.hash]),
  };
  const api = createPluginAdapter({ win: ctx.window });
  const party = createPartyController({
    tv: ctx.tv,
    native: ctx.native,
    api,
    session,
    onRoute: () => routes.push(["onRoute", ctx.location.hash]),
    startHandoff: () => {},
    checkLateNext: () => {},
    loc: ctx.location,
    hist: ctx.history,
    win: ctx.window,
  });
  return {
    NativeVideo: party.NativeVideo,
    startPartyPoll: () => {
      party.startPartyPoll();
      party.stopPartyPoll();
    },
    partyClosing: party.partyClosing,
    setHandoff: (h) => session.setActive(h),
    getHandoff: () => session.getActive(),
    ctx,
    controls,
    notes,
    routes,
  };
}

describe("dxbi-tv.js: the held player", () => {
  test("restore: the route goes back to the player, which stays open", () => {
    const h = tvHarness();
    const playing = { hash: "#/player/a", playbackId: "p1", started: Date.now() };
    h.setHandoff(playing);
    const release = h.ctx.tv.holdPartyRoute({ type: "series", metaId: "tt1", videoId: "tt1:1:2" });
    h.ctx.location.hash = "#/detail/series/tt1/tt1%3A1%3A2";
    release("restore");
    assert.equal(h.ctx.location.hash, "#/player/a");
    assert.deepEqual(JSON.parse(JSON.stringify(h.routes)), [["popstate", "#/player/a"]]);
    assert.equal(h.getHandoff(), playing);
    assert.equal(playing.partyRoute, null);
    assert.deepEqual(h.controls.filter((c) => c.cmd === "close"), []);
  });

  test("moved, or a player that closed meanwhile: the route is left to onRoute as before", () => {
    const h = tvHarness();
    const playing = { hash: "#/player/a", playbackId: "p1", started: Date.now() };
    h.setHandoff(playing);
    const release = h.ctx.tv.holdPartyRoute({ type: "movie", metaId: "tt2", videoId: "tt2" });
    h.ctx.location.hash = "#/detail/movie/tt2/tt2";
    playing.veraClosed = true;
    release("restore");
    assert.deepEqual(JSON.parse(JSON.stringify(h.routes)), [["onRoute", "#/detail/movie/tt2/tt2"]]);
  });

  test("partyHolding: the stand-in video of the playing player, under the lookup's route too", () => {
    const h = tvHarness();
    const playing = { hash: "#/player/a", playbackId: "p1", started: Date.now() };
    h.setHandoff(playing);
    const v = new h.NativeVideo("p1", "#/player/a", "tt1:1:1");
    h.ctx.tv.partyVideo = v;
    assert.equal(h.ctx.tv.partyHolding(v), true);
    h.ctx.tv.holdPartyRoute({ type: "series", metaId: "tt1", videoId: "tt1:1:2" });
    h.ctx.location.hash = "#/detail/series/tt1/tt1%3A1%3A2";
    assert.equal(h.ctx.tv.partyHolding(v), true);
    h.ctx.location.hash = "#/library";
    assert.equal(h.ctx.tv.partyHolding(v), false);
    assert.equal(h.ctx.tv.partyHolding(new h.NativeVideo("p2")), false);
  });

  test("the page closing a party player is logged, a closed or unstarted one isn't", () => {
    const h = tvHarness();
    h.setHandoff({ hash: "#/player/a", playbackId: "p1", started: Date.now() });
    h.ctx.location.hash = "#/library";
    h.startPartyPoll();
    assert.deepEqual(h.notes, [{ code: "closedPlayer", reason: "route left" }]);
    assert.deepEqual(h.controls.map((c) => c.cmd), ["close"]);
    h.partyClosing({ started: 0 }, "route left");
    h.partyClosing({ started: 1, veraClosed: true }, "route left");
    assert.equal(h.notes.length, 1);
    assert.match(page, /partyClosing\(previous, "route left"\);\n\s+closeRoutePlayback\(previous\);/);
  });
});

describe("the party's problem log and phone toasts", () => {
  const shared = text("vera/sync/log-redact.js");
  const log = vm.runInNewContext(shared + "\n({ veraLogText, veraLogDetails, veraLogFingerprint })", { TextDecoder, atob });

  test("every code the party notes is one the log keeps, with fixed words only", () => {
    const codes = [...plugin.matchAll(/\bnote\("([a-zA-Z]+)"/g)].map((m) => m[1]).concat(["started", "joined", "left", "removed"]);
    const glue = [...page.matchAll(/(?:veraPartyNote\?\.\(|api\.party\.note\()"([a-zA-Z]+)"/g)].map((m) => m[1]);
    assert.ok(new Set(codes).size >= 17 && glue.length >= 1);
    for (const code of new Set([...codes, ...glue])) assert.notEqual(log.veraLogText("party", code, {}), null, code);
    assert.equal(log.veraLogText("party", "noStream", { title: "tt1305826:2:4", role: "guest", people: 2, kept: true, elapsedMs: 25000 }),
      "No stream found for the host's title | tt1305826:2:4 | as guest | 2 people | player kept open | elapsed 25000 ms");
    assert.equal(log.veraLogText("party", "follow", { title: "tt14413964", role: "guest", people: 3, match: "fallback", kept: true }),
      "Followed the host's title | tt14413964 | as guest | 3 people | another release | player kept open");
    assert.equal(log.veraLogText("party", "closedPlayer", { reason: "route left", role: "host", people: 1 }),
      "Page closed the player during a watch party | as host | 1 person | route left");
    assert.equal(log.veraLogText("party", "late", { role: "owner", people: 2, elapsedMs: 61000 }),
      "Watch party page didn't run | as owner | 2 people | elapsed 61000 ms");
    // (a name, a code or a message never goes in)
    const d = log.veraLogDetails({ role: "Alice", people: 900, match: "close", kept: "yes", code: "ABCD-EFGH", name: "Sam" });
    assert.deepEqual(Object.keys(d), []);
    // (the page not running, again and again, is one entry with a count)
    assert.equal(log.veraLogFingerprint("party", log.veraLogText("party", "late", { elapsedMs: 61000 })),
      log.veraLogFingerprint("party", log.veraLogText("party", "late", { elapsedMs: 7200 })));
  });

  test("the sync service keeps party entries", () => {
    for (const file of ["vera/sync/worker/logs.js", "tools/profile-sync/worker.js"]) {
      assert.match(text(file), /const LOG_KINDS = new Set\(\[[^\]]*"party"[^\]]*\]\)/, file);
    }
  });

  test("the phone shows the party's toasts in its native player, as plain text", () => {
    const stub = block(plugin, "      // (REV 145) The phone has its own party screen", "      onDocClick: () => {},");
    const sent = [];
    const ui = vm.runInNewContext(`({ ${stub.replace(/^[^\n]*\n/, "").replace(/^\s*ui: /, "ui: ")} }).ui`, {
      IN_TV: true, String, window: { __dxbiTv: { partyVideo: {}, partyToast: (t) => sent.push(t) } },
    });
    ui.toast("Sam paused");
    ui.toast("<b>Sam</b> that&#39;s &amp; &lt;3", "chat", true);
    assert.deepEqual(sent, ["Sam paused", "Sam that's & <3"]);
    const none = vm.runInNewContext(`({ ${stub.replace(/^[^\n]*\n/, "").replace(/^\s*ui: /, "ui: ")} }).ui`, {
      IN_TV: true, String, window: { __dxbiTv: { partyVideo: null, partyToast: () => { throw new Error("no player"); } } },
    });
    none.toast("nobody's watching");
    const quiet = [];
    const off = vm.runInNewContext(`({ ${stub.replace(/^[^\n]*\n/, "").replace(/^\s*ui: /, "ui: ")} }).ui`, {
      IN_TV: true, String, settings: { partyActivity: false }, window: { __dxbiTv: { partyVideo: {}, partyToast: (t) => quiet.push(t) } },
    });
    off.toast("Sam paused");
    off.toast("Sam left", "leave");
    assert.deepEqual(quiet, ["Sam left"], "chat & activity off: only joins and leaves");
  });

  test("the plugin publishes veraPartyNote for dxbi-tv.js on every build", () => {
    assert.match(plugin, /veraPartyNote: \(code, details\) => watchParty\.note\(code, details\),/);
    const at = plugin.indexOf("veraPartyNote:");
    const desktopOnly = plugin.lastIndexOf('__VERA_TARGET__ !== "desktop" ? {', at);
    const partyInfo = plugin.lastIndexOf("partyInfo() {", at);
    assert.ok(partyInfo > desktopOnly || desktopOnly < 0, "next to partyInfo, outside the phone/TV-only block");
  });
});
