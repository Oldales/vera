// The loading screen's button, the page's side of it (vera/proofs/PreparedSwitchSpec.lean): which copies may be another
// source, that a button is only for one that answered, and what the next player is told. The player's own side:
// VeraPreparedSwitchTest.kt.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import vm from "node:vm";
import { createPluginAdapter } from "../../bridge/plugin-adapter.js";
import { createRetryCloseController } from "../../bridge/playback/retry-close.js";
import { createPlaybackSession, veraOfferOf } from "../../bridge/playback-session.js";
import { createLinkProber, prepareSwitchCandidate, rankSourceCandidates, veraCompareSource } from "../../picker/route-health.js";
import { adultCtx, readyMeta } from "../adult-globals.mjs";
import { readBuiltPlugin, sliceBetween } from "../repo.mjs";

const spec = JSON.parse(readFileSync(new URL("../fixtures/prepared-switch-spec.json", import.meta.url), "utf8"));
const plugin = readBuiltPlugin();
const plain = (x) => JSON.parse(JSON.stringify(x));
const VIDEO = "tt1:1:2";
const MB = 2 ** 20;

// a listed stream: its link at [host], [rate] in Mbit/s
const item = (n, host, d = {}, { addon = "A", hash = null, name = `Show.S01E02.${n}.mkv`, size = 0 } = {}) => ({
  st: { deepLinks: { player: `#/player/${n}` }, url: `https://${host}/${n}.mkv`, name, behaviorHints: { filename: name, ...(size ? { videoSize: size } : {}) } },
  addon, torrent: false, hint: { infoHash: hash, filename: name },
  d: { res: 1080, rate: 12, instant: true, langs: ["English"], ...d },
});
const names = (list) => list.map((x) => x.st.deepLinks.player.replace("#/player/", ""));

describe("which copies are another source", () => {
  test("every pair of the proof's fixture", () => {
    assert.ok(spec.links.length >= 72);
    const host = (n) => (n ? `https://h${n}.example/a` : "");
    const link = ([h, , addon]) => ({ st: { url: host(h) }, addon: String(addon) });
    for (const [i, [cur, cand, same, tier]] of spec.links.entries()) {
      assert.equal(veraCompareSource(link(cur), host(cur[1]), link(cand), host(cand[1]), !!same), tier, `pair ${i}`);
    }
  });

  test("the same file first, then another file host, another link host, a proxy's unknown, and last another addon of a silent server", () => {
    const now = item("now", "proxy.example");
    const list = [item("addon", "proxy.example", {}, { addon: "B" }), item("asks", "proxy.example"), item("host", "two.example"), item("file", "proxy.example"),
      item("same", "three.example"), item("tried", "four.example"), item("small", "five.example", { res: 720 }), item("heavy", "six.example", { rate: 40 })];
    const from = { now: "cdn1.example", addon: "cdn1.example", file: "cdn2.example" };
    const resolvedOf = (url) => { const n = url.split("/").pop().replace(".mkv", ""); return from[n] ? `https://${from[n]}/x` : ""; };
    const opts = { tried: ["#/player/tried?x=1"], resolvedOf, sameFile: (x) => x === list[4] };
    assert.deepEqual(names(rankSourceCandidates([now, ...list], now, { ...opts, sameServer: true })), ["same", "file", "host", "heavy", "asks", "addon"]);
    assert.deepEqual(names(rankSourceCandidates([now, ...list], now, opts)), ["same", "file", "host", "heavy", "asks"]);
  });
});

// a prober over made-up servers: [answers] by name, as the app's own request tells them
function servers(answers, { clock = { t: 0 }, asked = [] } = {}) {
  let open = 0;
  const prober = createLinkProber({
    clock: { now: () => clock.t },
    probeAdapter: async (url) => {
      const n = url.split("/").pop().replace(".mkv", "");
      asked.push(n);
      assert.equal(++open, 1, "one after the other");
      await new Promise((r) => setTimeout(r, 1));
      open--;
      const a = typeof answers[n] === "function" ? answers[n]() : answers[n] ?? "ok";
      if (a === "timeout") return { reason: "timeout", status: 0 };
      if (typeof a === "number") return { reason: "", status: a, total: 0 };
      return { reason: "", status: 206, total: 900 * MB, type: "video/x-matroska", start: "", resolvedUrl: a === "ok" ? url : a };
    },
  });
  return { prober, asked, clock };
}

describe("a button only for a copy that answered", () => {
  const copies = (...ns) => ns.map((n) => item(n, `${n}.example`));

  test("dead, silent and unasked links are passed over, three at most for a button and six for a playback", async () => {
    const s = servers({ gone: 404, silent: "timeout" });
    const got = await prepareSwitchCandidate({ candidates: copies("gone", "silent", "good"), prober: s.prober });
    assert.deepEqual([names([got.picked]), got.probesUsed, s.asked], [["good"], 3, ["gone", "silent", "good"]]);
    const local = item("local", "127.0.0.1");
    const headers = item("headers", "h.example");
    headers.st.behaviorHints.proxyHeaders = { request: { Referer: "x" } };
    assert.equal((await prepareSwitchCandidate({ candidates: [local, headers], prober: servers({}).prober })).picked, null);

    const dead = servers({ a: 404, b: 404, c: 503, d: 404 });
    const none = await prepareSwitchCandidate({ candidates: copies("a", "b", "c", "d"), prober: dead.prober });
    assert.deepEqual([none.picked, none.probesUsed, dead.asked], [null, 3, ["a", "b", "c"]]);
    const late = servers({ a: 404 });
    const last = await prepareSwitchCandidate({ candidates: copies("a", "b"), prober: late.prober, playbackProbesUsed: 5 });
    assert.deepEqual([last.picked, last.probesUsed, late.asked], [null, 1, ["a"]]);
  });

  test("an answer from the last minute isn't asked again, and one that took too long isn't taken for one", async () => {
    const s = servers({ silent: "timeout" });
    const list = copies("silent", "good");
    await prepareSwitchCandidate({ candidates: list, prober: s.prober });
    s.clock.t = 59_999;
    const again = await prepareSwitchCandidate({ candidates: list, prober: s.prober, now: () => 0 });
    assert.deepEqual([names([again.picked]), again.probesUsed, s.asked], [["good"], 0, ["silent", "good"]]);
    s.clock.t = 60_000;
    assert.equal((await prepareSwitchCandidate({ candidates: copies("good"), prober: s.prober, now: () => 0 })).probesUsed, 1);
  });

  test("a hanging server gives the next its turn", async () => {
    const prober = { isKnown: () => false, checkKnown: (x) => (names([x])[0] === "hangs" ? new Promise(() => {}) : Promise.resolve("")), answered: () => true, resolved: () => "" };
    const got = await prepareSwitchCandidate({ candidates: copies("hangs", "good"), prober, perProbeMs: 20 });
    assert.deepEqual([names([got.picked]), got.probesUsed], [["good"], 2]);
  });

  test("18+ is asked before a copy is, and again after", async () => {
    let on = true;
    const s = servers({ a: () => { on = false; return "ok"; } });
    const [no, a, b] = copies("no", "a", "b");
    const got = await prepareSwitchCandidate({ candidates: [no, a, b], prober: s.prober, checkAllowed: (x) => (x !== no && on ? "allow" : "deny") });
    assert.deepEqual([got.picked, s.asked], [null, ["a"]]);
  });
});

// the shipped phone.veraPrepareSwitch and the tap's veraQualityLink, over a title's list
function page(items, answers = {}, { adult = null, hidden = () => false, kids = false, options = {}, wish = null } = {}) {
  const s = servers(answers);
  const who = { viewer: "v", kids };
  const lent = [];
  const ps = { items, options: { torrents: false, limit: 2160, ...options }, state: { selected: { streamPath: { id: VIDEO }, metaPath: { id: "tt1", type: "series" } }, metaItem: readyMeta({ id: "tt1" }) } };
  const globals = adultCtx(adult || {});
  const failed = new Set();
  const ctx = {
    phoneStreams: ps, String, Math, Number, Promise, console,
    window: { __dxbi: { veraViewer: () => who.viewer } },
    restrict: { kidsAge: () => (who.kids ? 7 : 0), unlocked: false, isHidden: () => who.kids },
    veraPick: {
      playable: (d) => !d.cannotPlay, order: (l) => l.slice(), rank: () => 0, langFit: (d) => ({ tier: d.langs.includes("English") ? 1 : 0 }),
      mirrorKey: (x) => (x.hint.infoHash ? `${x.hint.infoHash}:${x.hint.filename}` : null), mirrorSizesAgree: () => true,
    },
    veraStreamRules: { hidden },
    veraLast: { failedNow: () => (l) => failed.has(l), healthyPool: (l) => l, lend: (x) => { lent.push(x); return { x }; }, unlend: () => lent.pop(), lentFrom: () => null },
    veraLink: s.prober, veraStreamPicker: { probeFirst: async (l) => l[0] },
    isUsableStream: (x) => !x.d.pending, quickPlay: { label: (d) => `${d.res}p`, veraAudioWish: wish },
    veraAudioKey: (l) => l.replace(/^#/, "").split("?")[0],
    rankSourceCandidates, prepareSwitchCandidate, veraCompareSource,
    ...globals,
    // (made-up links have no stream in them to look up)
    veraPlayerLinkVerdict: async () => ({ verdict: "allow" }),
  };
  const api = vm.runInNewContext(`({
    ${sliceBetween(plugin, "    veraLighterStreams: (videoId, playing) => {", "    // Vera: the episode's streams in Best match's order")}
    ${sliceBetween(plugin, "    veraQualityLink: async (link", "    } : {}),\n    saveYear")}
  })`, ctx);
  const phone = vm.runInNewContext(`({
    ${sliceBetween(plugin, "      async veraPrepareSwitch(what", "      // Playing one of those: like Just press Play")}
  })`, ctx);
  ctx.window.__dxbi.veraLighterStreams = api.veraLighterStreams;
  const ask = (kind, how = {}) => phone.veraPrepareSwitch({ videoId: VIDEO, hash: "#/player/now" }, kind, { reason: kind === "source" ? "zero_bytes" : "slow_start", percent: 70, ...how });
  return { ask, api, ctx, ps, who, failed, lent, ...s };
}

describe("phone.veraPrepareSwitch", () => {
  const now = () => item("now", "one.example", { rate: 20 });

  test("another source: the same quality elsewhere, never one that isn't ready, speaks another language or is hidden", async () => {
    const bad = [item("small", "a.example", { res: 720 }), item("waits", "b.example", { instant: false }), item("download", "c.example", { pending: true }),
      item("foreign", "d.example", { langs: ["Italian"] }), item("pack", "e.example", { multiEp: true }), item("other", "f.example", { offTitle: true }),
      item("cannot", "g.example", { cannotPlay: true }), item("wrong", "h.example"), item("XXX", "i.example", {}, { name: "Show.S01E02.XXX.1080p.mkv" }), item("failed", "j.example")];
    const p = page([now(), ...bad, item("good", "two.example")], {}, { hidden: (x) => names([x])[0] === "wrong" });
    p.failed.add("#/player/failed");
    const got = plain(await p.ask("source"));
    assert.deepEqual(got, { picked: { link: "#/player/good", label: "1080p", res: 1080, mbps: 12, sameRes: true, lightestFallback: false }, probesUsed: 1 });
    assert.deepEqual(p.asked, ["good"], "nothing else is asked: asking can start a download");
    assert.equal((await page([now(), item("good", "two.example")]).ask("source", { tried: ["/player/good"] })).picked, null, "it was tried");
  });

  test("a proxy's copy is another source only when its file comes from another host", async () => {
    const list = [now(), item("same", "one.example"), item("other", "one.example")];
    const p = page(list, { now: "https://cdn1.example/x", same: "https://cdn1.example/y", other: "https://cdn2.example/z" });
    await p.prober.checkKnown(list[0]);
    assert.equal((await p.ask("source", { reason: "slow_server" })).picked.link, "#/player/other");
  });

  test("the language picked in the Audio menu stays", async () => {
    const wish = { link: "/player/now", name: "French", viewer: "v", lacking: () => false };
    const p = page([now(), item("english", "two.example"), item("french", "three.example", { langs: ["English", "French"] })], {}, { wish });
    assert.equal((await p.ask("source")).picked.link, "#/player/french");
  });

  test("a lighter copy: the page's own order, the first that fits and answers, else the lightest with its warning", async () => {
    const list = () => [now(), item("heavy", "a.example", { rate: 15 }), item("light", "b.example", { rate: 8 }), item("small", "c.example", { rate: 4, res: 720 })];
    const fits = page(list());
    assert.deepEqual(plain((await fits.ask("lighter", { measuredMbps: 12 })).picked), { link: "#/player/light", label: "1080p", res: 1080, mbps: 8, sameRes: true, lightestFallback: false });
    assert.equal((await page(list(), { light: 404 }).ask("lighter", { measuredMbps: 12 })).picked.link, "#/player/small", "the first is gone");
    const none = page(list());
    const got = await none.ask("lighter", { measuredMbps: 3 });
    assert.deepEqual([got.picked.link, got.picked.lightestFallback, none.asked], ["#/player/small", true, ["small"]]);
    assert.equal((await page([now()]).ask("lighter", { measuredMbps: 3 })).picked, null);
  });

  test("nothing over a change of viewer, a kids profile's hidden title, or a redirect that isn't allowed", async () => {
    const p = page([now(), item("good", "two.example")], { good: () => { p.who.viewer = "w"; return "ok"; } });
    assert.equal((await p.ask("source")).picked, null, "another viewer now");
    const late = page([now(), item("good", "two.example")]);
    late.ctx.veraPlayerLinkVerdict = async () => { late.who.viewer = "w"; return { verdict: "allow" }; };
    assert.equal((await late.ask("source")).picked, null, "another viewer during the last look");
    const kids = page([now(), item("good", "two.example")], {}, { kids: true });
    assert.deepEqual([(await kids.ask("source")).picked, kids.asked], [null, []]);
    const leads = page([now(), item("good", "two.example")], { good: "https://cdn.example/Show.S01E02.XXX.1080p.mkv" });
    leads.ctx.veraPlayerLinkVerdict = async (_l, { destinations }) => ({ verdict: destinations.some((d) => /XXX/.test(d)) ? "deny" : "allow" });
    assert.equal((await leads.ask("source")).picked, null);
  });

  test("the tap plays that copy or none, for this playback only, and a refusal takes back an earlier pass", async () => {
    const p = page([now(), item("good", "two.example")], { good: "https://cdn.example/a" });
    const passes = [];
    p.ctx.veraAdultPass = (_l, v) => passes.push(v);
    p.ctx.veraPlayerLinkVerdict = async () => ({ verdict: "allow" });
    await p.ask("source");
    assert.equal(await p.api.veraQualityLink("#/player/good", { lend: true, exact: true }), "#/player/good");
    assert.deepEqual(names(p.lent), ["good"]);
    p.ctx.veraPlayerLinkVerdict = async (_l, { destinations }) => ({ verdict: destinations.includes("https://cdn.example/a") ? "deny" : "allow" });
    assert.equal(await p.api.veraQualityLink("#/player/good", { lend: true, exact: true }), null);
    assert.deepEqual(passes, ["allow", "deny"]);
    p.ctx.veraStreamPicker.probeFirst = async (l) => { p.stoodIn = l.length > 1; return null; };
    assert.equal(await p.api.veraQualityLink("#/player/good", { lend: true, exact: true }), null);
    assert.equal(p.stoodIn, false, "no stand-in for a button that names a copy");
  });
});

describe("the page's close after the button", () => {
  async function close(told, { playback = {}, answer = (l) => l, error = null, failed = null } = {}) {
    const asked = [];
    const said = [];
    const loc = { hash: "#/player/now?a=1", replace: (link) => { loc.hash = link; } };
    const session = createPlaybackSession();
    session.promotePlaying({ hash: loc.hash, videoId: VIDEO, playbackId: "p1", viewer: "", url: "https://one.example/a.mkv", startMs: 90000, ...playback });
    const win = { __dxbi: { veraViewer: () => "", note() {}, veraQualityLink: async (link, o) => { asked.push([link, o && plain({ ...o, current: undefined })]); return answer(link); } } };
    const { closeHandoff } = createRetryCloseController({
      tv: { playHash: (link) => link, onProgress() {} }, native: { control() {} }, api: createPluginAdapter({ win }), session,
      core: () => ({ dispatch() {} }), dispatch() {}, playerState: async () => ({}), note() {}, toast: (t) => said.push(t), isPhone: true,
      stopPartyPoll() {}, discardNextRoute() { session.discardLaunch(); }, startHandoff() {}, nextLink: () => null, isAiredNext: () => false,
      loc, hist: { back() {} }, nav: { onLine: true }, win,
    });
    await closeHandoff(0, 3600000, false, error, false, told?.veraSwitch || null, null, "#/player/now?a=1", "p1", failed, false, null, 0, undefined, veraOfferOf(told || {}));
    return { asked, said, switched: session.getSwitched(), at: loc.hash };
  }
  const source = { veraSwitch: "#/player/alt", veraSwitchSource: true, veraSwitchExact: true };

  test("another source: that copy, lent, from where this one was to start, and the one they left isn't tried again", async () => {
    const got = await close(source, { playback: { veraTried: ["#/player/before"] } });
    assert.deepEqual(got.asked, [["#/player/alt", { lend: true, exact: true }]]);
    assert.deepEqual([got.at, got.switched.sourceTries, got.switched.ms, got.switched.fromZero, got.switched.tried, got.switched.slowStart],
      ["#/player/alt", 1, 90000, false, ["#/player/before", "#/player/now"], undefined]);
  });

  test("tried once, that's told on through a lighter copy and an automatic retry, and forgotten with their own pick", async () => {
    const playback = { veraSourceTries: 1, veraNext: ["#/player/spare"] };
    const light = await close({ veraSwitch: "#/player/light", veraSwitchMaxMbps: 5, veraSwitchSlowStart: true, veraSwitchExact: true }, { playback });
    assert.deepEqual([light.switched.sourceTries, light.switched.maxMbps, light.switched.slowStart], [1, 5, true]);
    const retry = await close(null, { playback, error: "Source error", failed: "ERROR_CODE_IO_BAD_HTTP_STATUS" });
    assert.deepEqual([retry.at, retry.switched.sourceTries], ["#/player/spare", 1]);
    assert.equal((await close({ veraSwitch: "#/player/light" }, { playback })).switched.sourceTries, undefined);
    assert.match(readFileSync(new URL("../../bridge/playback/payload.js", import.meta.url), "utf8"), /switched\?\.sourceTries > 0 \? \{ veraSourceTries: switched\.sourceTries \} : \{\}/);
  });

  test("dead after all: it says so", async () => {
    const got = await close(source, { answer: () => null });
    assert.equal(got.switched, null);
    assert.deepEqual(got.said, ["No other source is answering right now. Your place was saved."]);
  });

  test("a player that knows nothing of this (iPhone, Windows, the web TV app) and a Quality pick are as before", async () => {
    assert.equal(veraOfferOf({ veraSwitch: "#/player/next" }), null);
    assert.equal(veraOfferOf({ veraSwitch: "", veraSwitchSource: true }), null);
    assert.deepEqual(veraOfferOf({ veraSwitch: "#/player/light", veraSwitchMaxMbps: 8, veraSwitchSlowStart: true }), { maxMbps: 8, slowStart: true });
    const menu = await close({ veraSwitch: "#/player/light" });
    assert.deepEqual([menu.asked, menu.switched.sourceTries, menu.switched.tried], [[["#/player/light", undefined]], undefined, []]);
  });
});
