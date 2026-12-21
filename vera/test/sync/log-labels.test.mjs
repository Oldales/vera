// REV 85: a page's "Console error" says which of Stremio's labels it was, the error's type and where; a search list
// that found nothing isn't an "Addon error", and a real one says what kind (vera/sync/log-redact.js,
// vera/sync/log-client.js pageError, vera/patch.mjs's error hooks; the search side is in problem-log-android.test.mjs)
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { runInNewContext } from "node:vm";
import { repoRoot as _veraRepoRoot, withAccountGlobals } from "../repo.mjs";

const shared = readFileSync(new URL("../../sync/log-redact.js", import.meta.url), "utf8");
const log = runInNewContext(shared + "\n({ veraLogText, veraLogDetails, veraLogFingerprint })", { TextDecoder, atob });

describe("REV 85: what a page error and a search addon's error say", () => {
  test("a console error's label is one of Stremio's fixed ones, never its words", () => {
    assert.equal(log.veraLogText("page", "console", { label: "SW update check failed", error: "TypeError", where: "main.js:1:7012345" }),
      "Console error | SW update check failed | TypeError | in main.js:1:7012345");
    for (const bad of ["Failed to fetch https://addon.example/key", "sw update check failed", "Player secret", "", 3])
      assert.equal(log.veraLogDetails({ label: bad }).label, undefined, String(bad));
    for (const good of ["Player", "Video", "[dx.bi TV] plugin crashed", "Shell"]) assert.equal(log.veraLogDetails({ label: good }).label, good);
  });

  test("a place in Stremio's one-line scripts has its column; Vera's scripts and Kotlin keep file:line", () => {
    for (const good of ["main.js:1:7012345", "worker.js:2:44", "main.js:1:5 < dxbi.plugin.js:300", "dxbi.plugin.js:14140"])
      assert.equal(log.veraLogDetails({ where: good }).where, good, good);
    for (const bad of ["vera-brand.js:1:5", "VeraSearch.kt:3:4", "main.js:1:123456789", "evil.js:1:2", "main.js::3"])
      assert.equal(log.veraLogDetails({ where: bad }).where, undefined, bad);
    // (two places in main.js stay two entries; the same place folds)
    const fp = (where) => log.veraLogFingerprint("page", log.veraLogText("page", "console", { label: "Player", where }));
    assert.notEqual(fp("main.js:1:500"), fp("main.js:1:900"));
    assert.equal(fp("main.js:1:500"), fp("main.js:1:500"));
  });

  test("a place in an app's own build of the plugin or dxbi-tv.js has its column, and the entry says which build", () => {
    for (const good of ["dxbi.plugin.js:14140:7", "dxbi-tv.js:1212:30 < dxbi.plugin.js:300:5 < main.js:1:9"])
      assert.equal(log.veraLogDetails({ where: good }).where, good, good);
    for (const build of ["mobile", "tv", "desktop"]) assert.equal(log.veraLogDetails({ build }).build, build);
    for (const bad of ["phone", "TV", "", "tv build", 1]) assert.equal(log.veraLogDetails({ build: bad }).build, undefined, String(bad));
    assert.equal(log.veraLogText("page", "error", { error: "TypeError", where: "dxbi.plugin.js:14140:7", build: "tv" }),
      "Page error | TypeError | in dxbi.plugin.js:14140:7 (tv build)");
  });

  test("an error's own type is kept, the browser's DOMException names too", () => {
    for (const name of ["TypeError", "NotAllowedError", "InvalidStateError", "QuotaExceededError", "UnexpectedResponse"])
      assert.equal(log.veraLogDetails({ error: name }).error, name);
    assert.equal(log.veraLogDetails({ error: "MyCustomSecretError" }).error, undefined);
  });

  test("a search addon's code says what it means", () => {
    assert.equal(log.veraLogText("search", "addon", { addon: "AIOMetadata", errorCode: 1 }), "Addon error | code 1 (couldn't reach it) | AIOMetadata");
    assert.equal(log.veraLogText("search", "addon", { addon: "AIOMetadata", errorCode: 3 }), "Addon error | code 3 (answer unreadable) | AIOMetadata");
    assert.equal(log.veraLogText("search", "addon", { addon: "AIOMetadata", errorCode: 9 }), "Addon error | code 9 (timed out) | AIOMetadata");
    assert.equal(log.veraLogText("search", "addon", { addon: "AIOMetadata", error: "UnexpectedResponse" }), "Addon error | UnexpectedResponse | AIOMetadata");
    // (a player's codes are a player's: not given to a search)
    assert.equal(log.veraLogText("search", "addon", { addon: "A", errorCode: 4003 }), "Addon error | code 4003 | A");
    assert.equal(log.veraLogText("player", "failed", { errorCode: 1 }), "Player stream failed | code 1 (aborted)");
  });
});

const root = (process.env.VERA_BUILD || _veraRepoRoot);
describe("REV 85: the patched plugin hands each page error's value and stack to the log", { skip: !root && "VERA_BUILD isn't set" }, () => {
  const plugin = () => readFileSync(resolve(root, "dxbi.plugin.js"), "utf8");

  // dx.bi's own hooks (recent errors, the error and rejection listeners, the console wrapper), as patched, run with a
  // stand-in log: named dxbi.plugin.js, as the phone names the plugin (sourceURL)
  function hooks() {
    const code = plugin();
    const start = code.indexOf("  const recent = { logs: [], errors: [] };");
    const end = code.indexOf("  // dx.bi also comes as its own desktop app", start);
    assert.ok(start >= 0 && end > start);
    const calls = [], listeners = {}, printed = [];
    const window = { veraLog: { pageError: (text, about) => calls.push({ text, about }) },
      addEventListener: (type, fn) => { listeners[type] = fn; } };
    const console = { error: (...args) => printed.push(args), warn: (...args) => printed.push(args) };
    runInNewContext(code.slice(start, end), { window, console, JSON, String, Date, Error }, { filename: "dxbi.plugin.js" });
    return { calls, listeners, console, printed };
  }

  test("console.error: its arguments and where it was called", () => {
    const { calls, console, printed } = hooks();
    const failure = new TypeError("Failed to fetch");
    (function stremioCaller() { console.error("SW update check failed: ", failure); })();
    assert.equal(printed.length, 1, "the console still prints it");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].text, "error: SW update check failed:  Failed to fetch");
    assert.equal(calls[0].about.args[1], failure);
    // (the wrapper's own frame first, then the caller's)
    const frames = calls[0].about.stack.split("\n").filter(l => /^\s*at /.test(l));
    assert.match(frames[0], /wrapped/);
    assert.match(frames[1], /stremioCaller/);
    // (a warning isn't an error: not logged, and nothing left over for the next)
    console.warn("just a warning");
    assert.equal(calls.length, 1);
  });

  test("an error event and a rejection hand over their error", () => {
    const { calls, listeners } = hooks();
    const thrown = new RangeError("bad");
    listeners.error({ message: "Uncaught RangeError: bad", filename: "https://web.stremio.com/x/scripts/main.js", lineno: 1, error: thrown });
    listeners.unhandledrejection({ reason: { code: 5, message: "plain object" } });
    assert.equal(calls[0].about.error, thrown);
    assert.deepEqual(calls[1].about.reason, { code: 5, message: "plain object" });
    assert.equal(calls[1].text, "unhandled: plain object");
  });

  // The log's own pageError, from the patched plugin, with what the hooks handed it
  function client(extra = {}) {
    const code = plugin();
    const start = code.indexOf("  const VERA_LOG_VERSION = ");
    const end = code.indexOf("  window.veraLog = veraLog;", start);
    assert.ok(start >= 0 && end > start);
    const memory = new Map([["profile", '{"auth":{"user":{"_id":"child","parent_id":"family"}}}']]);
    const window = {};
    runInNewContext(code.slice(start, end + "  window.veraLog = veraLog;".length), withAccountGlobals({
      URL, TextEncoder, TextDecoder, AbortSignal, AbortController, atob, crypto: webcrypto, window,
      localStorage: { getItem: k => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v), removeItem: k => memory.delete(k) },
      settings: { veraProblemLog: true }, IN_TV: false, IN_APP: true, SYNC_ENDPOINT: "https://sync.example.test/sync",
      viewers: { current: () => ({ name: "Viewer" }) }, cloudSync: { auth: () => ({ key: "valid", id: "family" }), lastOk: 0 },
      Date, fetch: async () => Response.json({}), setTimeout: () => 1, clearTimeout() {}, setInterval() {},
      document: { addEventListener() {} }, veraTraitsOf: () => [], ...extra,
    }));
    window.veraLog.start();
    return { log: window.veraLog, queue: () => JSON.parse(memory.get("vera.problemLog") || "[]") };
  }
  const stack = (...frames) => ["Error: x", ...frames.map(f => "    at " + f)].join("\n");

  test("a console error from Stremio: its label, its error's type, and the place in main.js with its column", () => {
    const { log, queue } = client();
    const failure = { name: "TypeError", message: "Failed to fetch https://secret.example/key=abc",
      stack: stack("https://web.stremio.com/c46f/scripts/main.js:1:7012345", "async https://web.stremio.com/c46f/scripts/main.js:1:9") };
    log.pageError("error: SW update check failed:  Failed to fetch https://secret.example/key=abc", { args: ["SW update check failed: ", failure],
      stack: stack("wrapped (dxbi.plugin.js:48:20)", "checkForUpdate (https://web.stremio.com/c46f/scripts/main.js:1:555)") });
    const [entry] = queue();
    assert.equal(entry.text, "Console error | SW update check failed | TypeError | in main.js:1:7012345 < main.js:1:9");
    assert.doesNotMatch(JSON.stringify(entry), /secret/);
  });

  test("no error value: where console.error was called, past the wrapper; words that aren't a label stay out", () => {
    const { log, queue } = client();
    log.pageError("error: some private words", { args: ["some private words", { code: 3 }],
      stack: stack("wrapped (dxbi.plugin.js:48:20)", "veraThing (dxbi.plugin.js:14140:7)", "x (https://web.stremio.com/a/scripts/main.js:1:42)") });
    assert.equal(queue()[0].text, "Console error | in dxbi.plugin.js:14140 < main.js:1:42");
  });

  test("a rejection's reason and an error event's error give their type and place", () => {
    const { log, queue } = client();
    log.pageError("unhandled: denied", { reason: { name: "NotAllowedError", message: "denied", stack: stack("play (https://web.stremio.com/a/scripts/main.js:1:77)") } });
    log.pageError("Uncaught RangeError: bad @ main.js:1", { error: { name: "RangeError", message: "bad", stack: "RangeError: bad\n    at f (https://web.stremio.com/a/scripts/main.js:1:88)" } });
    assert.deepEqual(queue().map(e => e.text).sort(), ["Page error | RangeError | in main.js:1:88", "Unhandled rejection | NotAllowedError | in main.js:1:77"]);
  });

  test("in an app's own build, a place in the plugin or dxbi-tv.js has its column and the build", () => {
    const { log, queue } = client({ __VERA_TARGET__: "tv" });
    log.pageError("error: some private words", { args: ["some private words", { code: 3 }],
      stack: stack("wrapped (dxbi.plugin.js:48:20)", "veraThing (dxbi.plugin.js:14140:7)", "tv.play (dxbi-tv.js:1212:30)") });
    log.pageError("unhandled: denied", { reason: { name: "NotAllowedError", message: "denied", stack: stack("play (https://web.stremio.com/a/scripts/main.js:1:77)") } });
    log.pageError("Uncaught TypeError: x is null @ dxbi.plugin.js:300");
    assert.deepEqual(queue().map(e => e.text).sort(), [
      "Console error | in dxbi.plugin.js:14140:7 < dxbi-tv.js:1212:30 (tv build)",
      "Page error | TypeError | in dxbi.plugin.js:300 (tv build)",
      // (Stremio's own script is the same in every build)
      "Unhandled rejection | NotAllowedError | in main.js:1:77",
    ]);
  });

  test("errors remembered before the log started (text alone) still give what the text says", () => {
    const { log, queue } = client();
    log.pageError("Uncaught TypeError: x is null @ dxbi.plugin.js:300");
    assert.equal(queue()[0].text, "Page error | TypeError | in dxbi.plugin.js:300");
  });
});

// (Track A) What Vera decided, as the problem log keeps it: player.pick once per Play, player.resume once per direct
// resume, player.aiCheck once per OpenRouter batch. Fixed words and numbers only (vera/sync/log-redact.js).
describe("Track A: player.pick, player.resume and player.aiCheck entries", () => {
  test("a Play's pick: how, why, resolution, episode count, title confirmation, rate, streams, addon", () => {
    const details = log.veraLogDetails({ title: "tt1305826:4:11", pickHow: "best", pickReason: "singleEp", res: 1080, multiEp: false, epTitled: true, mbps: 12, items: 14, addon: "Torrentio" });
    assert.deepEqual(JSON.parse(JSON.stringify(details)), { title: "tt1305826:4:11", pickHow: "best", pickReason: "singleEp", res: 1080, multiEp: false, epTitled: true, mbps: 12, items: 14, addon: "Torrentio" });
    assert.equal(log.veraLogText("player", "pick", details),
      "Picked stream | tt1305826:4:11 | how best | why singleEp | 1080p | single episode | title confirmed | 12 Mbit/s | Torrentio | 14 streams");
  });

  test("a direct resume and an AI check", () => {
    assert.equal(log.veraLogText("player", "resume", { title: "tt1:2:3", pickHow: "resume", pickReason: "multiEp", res: 2160, multiEp: true }),
      "Direct resume | tt1:2:3 | how resume | why multiEp | 2160p | double episode");
    assert.equal(log.veraLogText("player", "resume", { title: "tt1:2:3", pickHow: "resume", pickReason: "superseded" }), "Direct resume | tt1:2:3 | how resume | why superseded");
    assert.equal(log.veraLogText("player", "aiCheck", { title: "tt1:2:3", items: 3, bad: 1, elapsedMs: 2400, pickReason: "ok" }),
      "AI stream check | tt1:2:3 | why ok | 1 bad | elapsed 2400 ms | 3 streams");
  });

  test("anything else is left out: free text, links, names, out-of-range numbers, strings for booleans", () => {
    const d = log.veraLogDetails({
      title: "Adventure Time S04E11", pickHow: "because I said so", pickReason: "https://addon.example/abc/manifest.json",
      res: 1080.5, multiEp: "true", epTitled: 1, bad: 101, addon: "https://evil.example/key=abc123", filename: "Show.S04E11.mkv",
      release: "Show.S04E11.mkv", url: "magnet:?xt=urn:btih:abc", text: "free text",
    });
    assert.deepEqual(JSON.parse(JSON.stringify(d)), {});
    for (const bad of [-1, 8641, "1080", NaN, Infinity]) assert.equal(log.veraLogDetails({ res: bad }).res, undefined, String(bad));
    for (const bad of [-1, 101, 2.5, "3"]) assert.equal(log.veraLogDetails({ bad }).bad, undefined, String(bad));
    for (const how of ["best", "same", "similar", "manual", "resume", "download", "fallback"]) assert.equal(log.veraLogDetails({ pickHow: how }).pickHow, how);
    for (const why of ["singleEp", "lang", "cap", "limit", "prefer", "epTitled", "quality", "hide", "playable", "multiEp", "aiBad",
      "failedRoute", "corrupt", "withheld", "transient", "superseded", "timeout", "unanswered", "ok", "none"]) assert.equal(log.veraLogDetails({ pickReason: why }).pickReason, why);
    assert.equal(log.veraLogDetails({ pickReason: "SINGLEEP" }).pickReason, undefined);
    // (an unknown code is no entry at all)
    assert.equal(log.veraLogText("player", "picked", {}), null);
    // (a timing never carries them)
    assert.equal(log.veraLogText("timing", "summary", { pickHow: "best", res: 1080, operation: "phone.play" }), "Operation timing | phone.play");
  });

  test("the Worker builds the same text from the same codes (tools/profile-sync/worker.js has this log-redact.js)", () => {
    const worker = readFileSync(new URL("../../../tools/profile-sync/worker.js", import.meta.url), "utf8");
    assert.ok(worker.includes('pick: "Picked stream", resume: "Direct resume", aiCheck: "AI stream check"'));
    assert.ok(worker.includes('if (d.pickReason !== undefined && VERA_LOG_PICK_REASONS.includes(d.pickReason)) out.pickReason = d.pickReason;'));
  });
});
