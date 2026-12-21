// Formerly vera/test/rev67.test.mjs (REV 67)
// REV 67: the problem log says which title, where in it, what a player's code means, where a crash or page error
// happened, and what changed a title's place; the reader shows the owner's own time, titles' names and reports as text.
// (vera/sync/log-redact.js, vera/tools/problem-log.mjs; the Android side is in rev67-android.test.mjs)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { runInNewContext } from "node:vm";
import { formatLogs, formatReport, lookUpNames, when, withNames } from "../../tools/problem-log.mjs";

const shared = readFileSync(new URL("../../sync/log-redact.js", import.meta.url), "utf8");
const log = runInNewContext(shared + "\n({ veraLogText, veraLogDetails, veraLogFingerprint, VERA_LOG_TITLE })", { TextDecoder, atob });

describe("REV 67: what the problem log says", () => {
  test("a player entry names the title by its id, where in it, and what its code means", () => {
    assert.equal(log.veraLogText("player", "failed", { title: "tt3513498", position: 3155, length: 6429, errorCode: 2001, streamKind: "http", traits: "h264, dts" }),
      "Player stream failed | tt3513498 | at 52:35 of 1:47:09 | code 2001 (connection failed) | http | h264, dts");
    assert.equal(log.veraLogText("player", "failed", { title: "tt0903747:5:14", position: 61, length: 2900, errorCode: 2000 }),
      "Player stream failed | tt0903747:5:14 | at 1:01 of 48:20 | code 2000 (input/output error)");
    // (an ordinary viewing isn't logged: no "stopped" entry. REV 67 review, round 3)
    assert.equal(log.veraLogText("player", "stopped", { title: "tt3513498" }), null);
    // (a crash's code is where it happened, as a number: no meaning added)
    assert.equal(log.veraLogText("crash", "native", { error: "IllegalArgumentException", errorCode: -603232077, where: "VeraHoldMenu.kt:212 < VeraLibrary.kt:88" }),
      "Android uncaught exception | IllegalArgumentException | code -603232077 | in VeraHoldMenu.kt:212 < VeraLibrary.kt:88");
    assert.equal(log.veraLogText("page", "error", { error: "TypeError", where: "dxbi.plugin.js:14140" }), "Page error | TypeError | in dxbi.plugin.js:14140");
  });

  test("Continue Watching's miss says what the phone's library had, in fixed words", () => {
    assert.equal(log.veraLogText("home", "missing", { title: "tt3513498", state: "hidden", position: 3155, length: 6429 }),
      "Continue Watching is missing the title just watched | tt3513498 | at 52:35 of 1:47:09 | hidden");
    assert.equal(log.veraLogText("library", "watched", { title: "tt3513498" }), "Marked as watched | tt3513498");
    assert.equal(log.veraLogText("library", "pulled", { items: 3 }), "Library updated from Stremio | 3 titles");
    assert.equal(log.veraLogText("library", "pulled", { items: 1, title: "tt41538904" }), "Library updated from Stremio | tt41538904 | 1 title");
    assert.equal(log.veraLogText("home", "missing", { title: "tt0903747:2:4", state: "other episode" }),
      "Continue Watching is missing the title just watched | tt0903747:2:4 | other episode");
    assert.equal(log.veraLogText("library", "refreshed", { title: "tt3513498" }), "Continue Watching had it a few seconds later | tt3513498");
  });

  test("only ids, places and fixed words get in: never a name, a link or free text", () => {
    const d = log.veraLogDetails({ title: "The Lego Movie 2", where: "https://evil.example/x.js:1", state: "watched by Bob",
      position: -5, length: 0, items: 1e9 });
    assert.deepEqual({ ...d }, {});
    for (const bad of ["tt123 ", "tt12345678901", "kitsu:abc", "tt1:1", "tt1:1:1:1", "imdb:tt1"]) assert.ok(!log.VERA_LOG_TITLE.test(bad), bad);
    for (const good of ["tt3513498", "tt0903747:5:14", "kitsu:44042:1:3", "tmdb:12345"]) assert.ok(log.VERA_LOG_TITLE.test(good), good);
    assert.equal(log.veraLogDetails({ where: "a.kt:1 < b.kt:2 < c.kt:3 < d.kt:4" }).where, undefined, "three places at most");
    assert.equal(log.veraLogDetails({ where: "Some message.kt:1" }).where, undefined);
    // (REV 67 review: a page error's text is anyone's, so a script is only one of the names Vera's pages run, and a
    // Kotlin file a name of letters: a key dressed up as a file name stays out)
    for (const bad of ["DemoLocalKey123456789.js:12", "evil.js:1", "Key123456789abc.kt:3", "dxbi.plugin.js:1 < secret-token.js:2"])
      assert.equal(log.veraLogDetails({ where: bad }).where, undefined, bad);
    for (const good of ["dxbi.plugin.js:14140", "main.js:2", "PlayerActivity.kt:379 < VeraCrashLog.kt:57"])
      assert.equal(log.veraLogDetails({ where: good }).where, good);
  });

  test("two viewings, or two places in one title, stay two entries; the same place folds", () => {
    const fp = (d) => log.veraLogFingerprint("player", log.veraLogText("player", "failed", { streamKind: "http", errorCode: 2001, ...d }));
    const lego = fp({ title: "tt3513498", position: 3120, length: 6430 });
    assert.notEqual(lego, fp({ title: "tt0133093", position: 190, length: 8163 }));
    assert.notEqual(lego, fp({ title: "tt3513498", position: 3300, length: 6430 }));
    assert.equal(lego, fp({ title: "tt3513498", position: 3120, length: 6430 }));
    // (errors in two places in the code stay apart too: REV 67 review)
    const page = (where) => log.veraLogFingerprint("page", log.veraLogText("page", "error", { error: "TypeError", where }));
    assert.notEqual(page("dxbi.plugin.js:100"), page("dxbi.plugin.js:200"));
    // (other numbers still fold, as before)
    assert.equal(log.veraLogFingerprint("search", "Search settled | 23 s"), log.veraLogFingerprint("search", "Search settled | 2805 s"));
  });
});

test("REV 67 review: the server keeps one viewer's repeats apart from another's", () => {
  const worker = readFileSync(new URL("../../sync/worker/logs.js", import.meta.url), "utf8");
  assert.match(worker, /const profile = report \|\| entry\.kind === "timing" \? "" : veraLogName\(entry\.profile\);/);
  // (REV 189: and one version's from another's)
  assert.match(worker, /sha256\(veraLogFingerprint\(entry\.kind, text\) \+ "\\u0000" \+ profile \+ "\\u0000" \+ happened\)/);
  const client = readFileSync(new URL("../../sync/log-client.js", import.meta.url), "utf8");
  assert.match(client, /!isReport\(e\) && e\.profile === profile && e\.version === version && veraLogFingerprint\(e\.kind, e\.text\) === fingerprint/);
});

describe("REV 67: the reader", () => {
  test("times in the owner's own zone, ISO in UTC without one", () => {
    const at = Date.parse("2026-11-25T04:15:42.717Z");
    assert.equal(when(at, "America/New_York"), "Tue Nov 24, 11:15:42 PM EST");
    assert.equal(when(at), "2026-11-25T04:15:42.717Z");
  });

  test("titles named from Cinemeta by their id, an episode with its season and number", async () => {
    const asked = [];
    const fetcher = async (url) => {
      asked.push(url);
      const found = url.endsWith("/movie/tt3513498.json") ? "The Lego Movie 2: The Second Part"
        : url.endsWith("/series/tt0903747.json") ? "Breaking Bad\u001b[2J" : null;
      return { ok: !!found, json: async () => ({ meta: { name: found } }) };
    };
    const names = await lookUpNames(["Player stream failed | tt3513498 | at 52:35", "Player stream failed | tt0903747:5:14", "no id",
      "Addon error | Addon tt1234567x"], fetcher);
    assert.equal(withNames("Player stream failed | tt3513498 | at 52:35", names), "Player stream failed | The Lego Movie 2: The Second Part (tt3513498) | at 52:35");
    // (only an id that is a whole field, where an entry names its title: REV 67 review, round 3)
    assert.ok(asked.every(u => /tt3513498|tt0903747/.test(u)), "nothing asked from other text");
    // (a name can't put control characters on the terminal)
    assert.equal(withNames("Player stream failed | tt0903747:5:14", names), "Player stream failed | Breaking Bad [2J S5E14 (tt0903747:5:14)");
    assert.ok(asked.every(u => u.startsWith("https://v3-cinemeta.strem.io/meta/")));
  });

  test("a report reads as its note and what it came from; --full gives every detail", () => {
    const text = JSON.stringify({ code: "SO0YSE", description: "it stopped", version: "2.38.467", app: "Android phone · dx.bi TV 2.38.4",
      platform: "Android", screen: "427x952 @3", online: true, device: { model: "Example Phone 1", android: "17" }, addons: [{ name: "Cinemeta" }] });
    const short = formatReport(text);
    assert.match(short, /^Report SO0YSE: "it stopped"\nAndroid phone · dx\.bi TV 2\.38\.4 · Vera 2\.38\.467 · Android · 427x952 @3\ndevice: Example Phone 1, Android 17\n1 addons: Cinemeta\n\(--full for every detail\)$/);
    assert.equal(JSON.parse(formatReport(text, true)).code, "SO0YSE");
    assert.equal(formatReport("not json"), "not json");
    const out = formatLogs([{ account: "a", device: "Android phone x", version: "2.38.467", at: 0, first_at: 0, kind: "report", profile: "", text, count: 1 }],
      { timeZone: "UTC" });
    assert.match(out, /Thu Jan 1, 12:00:00 AM UTC  2\.38\.467  report\n    Report SO0YSE: "it stopped"/);
    // (a report's note is the sender's text: its ids aren't named, and --full stays the report's own JSON. REV 67 review)
    const quoted = JSON.stringify({ code: "Q1", description: "tt3513498 froze" });
    const names = new Map([["tt3513498", 'A "quoted" name']]);
    const full = formatLogs([{ account: "a", device: "d", version: "v", at: 0, first_at: 0, kind: "report", profile: "", text: quoted, count: 1 }], { names, full: true });
    const json = full.slice(full.indexOf("\n    {") + 1).split("\n").map(l => l.slice(4)).join("\n");
    assert.equal(JSON.parse(json).description, "tt3513498 froze");
  });
});
