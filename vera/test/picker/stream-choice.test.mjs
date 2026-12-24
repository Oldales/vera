// The phone's stream choice (review of REV 105, section C "Playing"), in the plugin and page as built:
// a tap plays the stream shown, a Play called off isn't remembered, the remembered stream keeps to the
// quality limit, and only a stream that showed a picture counts as played.
//   node --test "vera/test/*.test.mjs"
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { repoRoot, sliceBetween } from "../repo.mjs";

const source = readFileSync(join(repoRoot, "dxbi.plugin.js"), "utf8").replaceAll("\r\n", "\n");
const tvPage = readFileSync(join(repoRoot, "tv/app/src/main/assets/dxbi-tv.js"), "utf8").replaceAll("\r\n", "\n");
const engine = readFileSync(join(repoRoot, "tv/app/src/main/assets/dxbi-engine.js"), "utf8").replaceAll("\r\n", "\n");
const stremioKt = readFileSync(join(repoRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/Stremio.kt"), "utf8");
const detailKt = readFileSync(join(repoRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/DetailScreen.kt"), "utf8");

// one method of api.phone, as text ("      name(args) {" to its closing "      },")
function method(head) {
  const a = source.indexOf(`      ${head}`);
  assert.ok(a > 0, `${head} is in the plugin`);
  const b = source.indexOf("\n      },\n", a);
  return source.slice(a, b) + "\n      },";
}

describe("a tap plays the stream the phone showed (api.phone.veraFind)", () => {
  const item = (link) => ({ st: { deepLinks: { player: link } } });
  const run = (ps, index, want) => vm.runInNewContext(`({${method("veraFind(index, want) {")}}).veraFind(${JSON.stringify(index)}, ${JSON.stringify(want)})`, { phoneStreams: ps });

  test("found by its player link when the list changed under it", () => {
    const a = item("#/player/A"), b = item("#/player/B"), c = item("#/player/C");
    const ps = { items: [a, b, c], library: [] };
    // (the phone showed [B, C]: it taps C at place 1, where the plugin now has B)
    assert.equal(run(ps, 1, { play: "#/player/C" }).item.st.deepLinks.player, "#/player/C");
    assert.equal(run(ps, 1, { play: "#/player/B" }).item.st.deepLinks.player, "#/player/B");
    assert.equal(run(ps, 0, { play: "#/player/gone" }), null, "not listed any more: null (the app plays the link it showed)");
    assert.equal(run(ps, 2, null).item.st.deepLinks.player, "#/player/C", "an older app: by its place");
  });

  test("a library file by its addon and name", () => {
    const f1 = { addon: "Lib", filename: "S01E01.mkv" }, f2 = { addon: "Lib", filename: "S01E02.mkv" };
    const ps = { items: [item("#/player/A"), item("#/player/B")], library: [f1, f2] };
    assert.equal(run(ps, 1, { play: "", addon: "Lib", filename: "S01E02.mkv" }).file.filename, "S01E02.mkv", "the streams grew: still the file shown");
    assert.equal(run(ps, 2, { play: "", addon: "Lib", filename: "S01E01.mkv" }).file.filename, "S01E01.mkv");
    assert.equal(run(ps, 3, null).file.filename, "S01E02.mkv");
    assert.equal(run(ps, 2, { play: "", addon: "Other", filename: "x.mkv" }), null);
    assert.equal(run(null, 0, { play: "#/player/A" }), null);
  });

  test("play and downloadOption use it, and the phone sends what it showed", () => {
    assert.match(source, /async play\(index, veraManual, veraWant, nextToken\) \{\n\s+const veraFound = this\.veraFind\(index, veraWant\);/);
    assert.match(source, /async downloadOption\(index, veraWant\) \{\n(?:\s+\/\/[^\n]*\n)?\s+const veraFound = this\.veraFind\(index, veraWant\);/);
    assert.match(stremioKt, /dx\("phone\.play", option\.index, veraManual, option\.veraWant\(\), veraToken, veraEarly, destination\.name, veraViewer = requestViewer\)/);
    assert.match(stremioKt, /"phone\.downloadOption"\)\.put\("viewer", requestViewer\)\s+\.put\("args", JSONArray\(\)\.put\(option\.index\)\.put\(option\.veraWant\(\)\)\)/);
    assert.match(stremioKt, /fun StreamOption\.veraWant\(\) = JSONObject\(\)\.put\("play", play\)\.put\("addon", addon\)\.put\("filename", filename\)/);
  });

  test("a download keeps the episode of the stream list it was picked from", async () => {
    const item = { st: {} };
    const addon = {};
    const state = {
      selected: { metaPath: { type: "series", id: "tt1" }, streamPath: { id: "tt1:1:2" } },
      streams: [{ addon, content: { content: [item.st] } }],
    };
    const phone = vm.runInNewContext(`({${method("async downloadOption(index, veraWant) {")}})`, {
      phoneStreams: { state }, downloads: { spec: async (...args) => args },
    });
    phone.veraFind = () => ({ item });
    phone.downloadAnswer = (answer) => answer;
    const answer = await phone.downloadOption(0);
    assert.deepEqual([...answer.slice(0, 4)], ["series", "tt1", "tt1:1:2", "best"]);
    assert.equal(answer[4].addon, addon);
  });
});

describe("a Play called off isn't remembered (api.phone.veraCalledOff)", () => {
  const ctx = () => {
    const veraLast = { pending: null, prev: null };
    const quickPlay = { spares: [] };
    const api = vm.runInNewContext(`({${method("veraCalledOff(link, nextToken) {")}})`, { veraLast, quickPlay });
    return { veraLast, quickPlay, api };
  };
  const pending = (link) => ({ videoId: "tt1", item: { st: { deepLinks: { player: link } } }, manual: true });

  test("its own link: forgotten with its spares; a newer Play's isn't touched", () => {
    const { veraLast, quickPlay, api } = ctx();
    veraLast.pending = pending("#/player/A"); quickPlay.spares = [1, 2];
    api.veraCalledOff("#/player/B");
    assert.ok(veraLast.pending, "another Play started since: kept");
    assert.deepEqual(quickPlay.spares, [1, 2]);
    api.veraCalledOff("#/player/A");
    assert.equal(veraLast.pending, null);
    assert.equal(quickPlay.spares.length, 0);
  });

  test("Continue Watching (no link): whatever was waiting is forgotten", () => {
    const { veraLast, quickPlay, api } = ctx();
    veraLast.pending = pending("#/player/A"); veraLast.prev = pending("#/player/A"); quickPlay.spares = [1];
    api.veraCalledOff();
    assert.equal(veraLast.pending, null);
    assert.equal(veraLast.prev, null);
    assert.equal(quickPlay.spares.length, 0);
  });

  test("the same link can belong to a newer Play", () => {
    const { veraLast, quickPlay, api } = ctx();
    veraLast.pending = pending("#/player/A");
    quickPlay.veraPhoneRequest = { nextToken: 12 };
    quickPlay.spares = [1];
    api.veraCalledOff("#/player/A", 11);
    assert.ok(veraLast.pending);
    assert.deepEqual(quickPlay.spares, [1]);
    api.veraCalledOff("#/player/A", 12);
    assert.equal(veraLast.pending, null);
    assert.equal(quickPlay.spares.length, 0);
  });

  test("the phone calls it off on Back, and Continue Watching first", () => {
    assert.match(stremioKt, /!com\.notdxbi\.dxbi\.tv\.phone\.ui\.shared\.VeraStarting\.isCurrent\(veraToken\)\) \{\n(?:\s+\/\/[^\n]*\n)?\s+dx\("phone\.veraCalledOff", \(answer as\? VeraPlayAnswer\.Link\)\?\.link \?: option\.play, veraToken\)\n\s+return@launch/);
    const resume = engine.slice(engine.indexOf("    async veraResume({ link, type, id, nextToken, viewer"));
    assert.ok(resume.indexOf("veraCalledOff") > 0 && resume.indexOf("veraCalledOff") < resume.indexOf("window.__dxbiTv.playRoute(link, nextToken,"));
  });
});

describe("the remembered stream keeps to the quality limit and what this device plays", () => {
  const plugin = () => {
    const part = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
    return vm.runInNewContext(`${part("  const FLAG_LANG = {", "  const streamTools = {")}\n({ describeStream, veraPick })`,
      { settings: { veraMaxRate: "0", veraHdrScreen: "no" }, window: {}, store: { get: (k, d) => d, set: () => {} }, viewers: { key: (k) => k }, quickPlay: { remember: () => {} } });
  };
  const { describeStream, veraPick } = plugin();
  const mk = (name, infoHash, filename) => ({ st: { name }, torrent: false, d: describeStream(name, name), hint: { infoHash, filename, bingeGroup: "g" } });

  test("the series' choice over the limit isn't Play's pick under it", () => {
    const uhd = mk("⚡ 2160p", "h4k", "Show.S01E02.2160p.mkv"), fhd = mk("⚡ 1080p", "h1080", "Show.S01E02.1080p.mkv");
    const memory = { infoHash: "h4k", filename: "Show.S01E02.2160p.mkv", res: 2160, langs: [] };
    assert.equal(veraPick.choose([uhd, fhd], memory, { limit: Infinity }).item, uhd, "no limit: the same");
    assert.equal(veraPick.choose([uhd, fhd], memory, { limit: 1080 }).item, fhd);
    assert.equal(veraPick.choose([uhd], memory, { limit: 1080 }).item, uhd, "nothing within it: as before");
  });

  test("phone.streams' last-played stream checks the limit and this device's failures", () => {
    assert.match(source, /const mineOk = !!mine\n\s+&& \(\(\(mine\.d && mine\.d\.res\) \|\| 0\) <= limit \|\| !healthy\.some\(\(x\) => \(\(x\.d && x\.d\.res\) \|\| 0\) <= limit\)\)\n\s+&& \(veraPick\.playable\(mine\.d\) \|\| !healthy\.some\(\(x\) => veraPick\.playable\(x\.d\)\)\);\n\s+if \(mineOk && /);
  });

  test("the sheet's \"Play the best stream\" row isn't a hand pick", () => {
    // (for a TV, with "Choose the stream myself" ticked, every row is)
    assert.match(detailKt, /val veraManual = veraManual && \(\(casting && listQuality != null\) \|\| option\.index != \(if \(casting\) current\?\.castPick else current\?\.pick\)\)/);
  });
});

describe("only a stream that showed a picture and played 10 s is kept (dxbi-tv.js closeHandoff)", () => {
  test("rendered and its played time, not the close position", () => {
    const body = sliceBetween(tvPage, "  function recordCloseOutcome(");
    // (REV 124: the TV also counts the native player's own played time; the phone only the page's, as before)
    assert.match(body, /const veraPlayedMs = Math\.max\(\(closing\.veraPlayedMs \|\| 0\) \+ veraSince, !PHONE \? closing\.veraNativePlayedMs \|\| 0 : 0\);/);
    // (REV 142 review M1 / REV 143 review L5: classifyCloseOutcome rules in playback-session.js)
    assert.match(tvPage, /const transient = linkError && !isGoneLinkError\(veraFailed, error\);/);
    assert.match(tvPage, /const lateDrop = transient && !!veraRendered && playedMs >= 10000;/);
    assert.match(tvPage, /const played10 = \(!error \|\| lateDrop\) && !!veraRendered && playedMs >= 10000;/);
    assert.match(tvPage, /const closeFailed = !!error && !lateDrop;/);
    assert.match(body, /api\.streams\.played\(outcome\.played10, outcome\.closeFailed, \.\.\./);
    assert.doesNotMatch(sliceBetween(body, 0, "api.streams.played("), /veraPlayed\(!error && timeMs >= 10000/);
  });
});
