// REV 189: a page error says what it was about ("veraSeed is not defined"), and each entry is counted against the
// version it happened on: the page, the Android staging file and the Worker fold repeats only within one version
// (vera/sync/log-redact.js veraLogMissing / veraLogSymbol / veraLogVersion, vera/sync/log-client.js pageError and
// add, vera/sync/worker.js keepLogs, VeraCrashLog.kt)
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, test } from "node:test";
import { runInNewContext } from "node:vm";
import { syncEnv } from "../sync-env.mjs";
import { repoRoot, withAccountGlobals } from "../repo.mjs";

const shared = readFileSync(new URL("../../sync/log-redact.js", import.meta.url), "utf8");
const log = runInNewContext(shared + "\n({ veraLogText, veraLogDetails, veraLogMissing, veraLogSymbol, veraLogVersion, VERA_LOG_PROBLEMS })",
  { TextDecoder, atob });

describe("REV 189: what a page error was about", () => {
  test("V8's and JavaScriptCore's messages give a fixed problem and the code's name", () => {
    const R = "ReferenceError", T = "TypeError";
    const cases = [
      ["veraSeed is not defined", R, "not defined", "veraSeed"],
      ["Can't find variable: veraSeed", R, "not defined", "veraSeed"],
      ["Cannot access 'runtimeMinutes' before initialization", R, "used before set", "runtimeMinutes"],
      ["Cannot access 'runtimeMinutes' before initialization.", R, "used before set", "runtimeMinutes"],
      ["Cannot access uninitialized variable.", R, "used before set", undefined],
      ["t.map is not a function. (In 't.map(e)', 't.map' is undefined)", T, "not a function", "t.map"],
      ["e.items is not iterable. (In 'e.items', 'e.items' is undefined)", T, "not iterable", "e.items"],
      ["Foo is not a constructor. (In 'new Foo()', 'Foo' is 1)", T, "not a constructor", "Foo"],
      // (the value JavaScriptCore prints after the source can't change the problem or the name)
      [`t.a is not a function. (In 't.a(1)', 't.a' is "PrivateProfile is not iterable. (In 'x")`, T, "not a function", "t.a"],
      // (V8 names the value itself when a built-in calls it, so its wording never keeps a name)
      ["t.map is not a function", T, "not a function", undefined],
      ["e.items is not iterable", T, "not iterable", undefined],
      ["Foo is not a constructor", T, "not a constructor", undefined],
      ["undefined is not an object (evaluating 'meta.videos.length')", T, "read of undefined", "meta.videos.length"],
      ["null is not an object (evaluating 'el.style')", T, "read of null", "el.style"],
    ];
    for (const [message, engine, problem, symbol] of cases) {
      const got = log.veraLogMissing(message, engine);
      assert.equal(got.problem, problem, message);
      assert.equal(got.symbol, symbol, message);
      // (no name without the real error of the engine's type: a plain message, a wrong type, an Error some code made)
      for (const other of [undefined, "Error", engine === R ? T : R])
        assert.deepEqual({ ...log.veraLogMissing(message, other) }, { problem }, message + " / " + other);
    }
    // (anything else: no problem, no name)
    for (const other of ["Failed to fetch", "x is null", "Unexpected token '<'", "", null, 3, "veraSeed is not defined but more"])
      assert.deepEqual({ ...log.veraLogMissing(other) }, {}, String(other));
  });

  test("V8 property errors keep the problem and discard even identifier-shaped runtime keys", () => {
    const cases = [
      ["Cannot read properties of undefined (reading 'privateProfile')", "read of undefined"],
      ["Cannot read property 'length' of undefined", "read of undefined"],
      ["Cannot read properties of null (reading 'style')", "read of null"],
      ["Cannot read properties of null (reading 'key is not a function')", "read of null"],
      ["Cannot read properties of undefined (reading 'O'Brien')", "read of undefined"],
      ["Cannot set properties of undefined (setting 'src')", "set of undefined"],
      ["Cannot set property 'privateProfile' of null", "set of null"],
    ];
    for (const [message, problem] of cases) {
      assert.deepEqual({ ...log.veraLogMissing(message) }, { problem }, message);
    }
  });

  test("V8 values a built-in called are never kept as names", () => {
    const said = [];
    for (const f of [() => new Int32Array([1]).map("PrivateProfile"), () => Reflect.construct("AbGkLmNpQrStUvWxYz", []),
      () => new Int32Array([1]).map("Name. (In 'x', 'y' is undefined)")]) {
      try { f(); } catch (e) { said.push(e.message); }
    }
    assert.equal(said.length, 3);
    assert.deepEqual(said.map(m => ({ ...log.veraLogMissing(m) })),
      [{ problem: "not a function" }, { problem: "not a constructor" }, { problem: "not a function" }]);
  });

  test("a rejected name or expression still leaves the fixed problem", () => {
    const cases = [
      ["row[key] is not a function", "not a function"],
      ["row[key] is not iterable", "not iterable"],
      ["row[key] is not a constructor", "not a constructor"],
      ["row['item is not a function'] is not iterable", "not iterable"],
      ["clé is not defined", "not defined"],
      ["Can't find variable: clé", "not defined"],
      ["Cannot access 'clé' before initialization", "used before set"],
      ["undefined is not an object (evaluating 'row['key']')", "read of undefined"],
      [`${"x".repeat(251)} is not defined`, "not defined"],
    ];
    for (const [message, problem] of cases) {
      assert.deepEqual({ ...log.veraLogMissing(message) }, { problem }, message);
    }
  });

  test("a name that could be data is left out, the problem kept", () => {
    const keep = (message) => ({ ...log.veraLogMissing(message, / is not defined$/.test(message) ? "ReferenceError" : "TypeError") });
    // (a key read off nothing names the key's value: a title id, a hash, an address, words)
    assert.deepEqual(keep("Cannot read properties of undefined (reading 'tt1234567')"), { problem: "read of undefined" });
    assert.deepEqual(keep("Cannot read properties of undefined (reading 'deadbeefcafe1234')"), { problem: "read of undefined" });
    assert.deepEqual(keep("Cannot read properties of undefined (reading 'someone@example.com')"), { problem: "read of undefined" });
    assert.deepEqual(keep("Cannot read properties of undefined (reading 'two words')"), { problem: "read of undefined" });
    assert.deepEqual(keep("Cannot read properties of undefined (reading 'a.b')"), { problem: "read of undefined" });
    assert.deepEqual(keep("undefined is not an object (evaluating 'x[key]')"), { problem: "read of undefined" });
    assert.deepEqual(keep("undefined is not an object (evaluating 'a.b.c.d.e.f')"), { problem: "read of undefined" });
    assert.deepEqual(keep(`${"a".repeat(49)} is not defined`), { problem: "not defined" });
    // (long camelCase code names do get in: the general secret filter would make these "[key]")
    assert.equal(keep("activeLikedIdsForProfile is not defined").symbol, "activeLikedIdsForProfile");
    for (const bad of ["tt1234567", "abcdef12", "a.b.c.d.e.f", "1abc", "a b", "a-b", "", "x".repeat(49), 5, null])
      assert.equal(log.veraLogSymbol(bad), undefined, String(bad));
    for (const good of ["veraSeed", "t.map", "$el", "_private", "SOUND_LABEL", "x2y", "meta.videos.length"])
      assert.equal(log.veraLogSymbol(good), good, good);
  });

  test("details keep a fixed problem and a checked name; the text says it after the error's type", () => {
    assert.deepEqual({ ...log.veraLogDetails({ problem: "not defined", symbol: "veraSeed" }) }, { problem: "not defined", symbol: "veraSeed" });
    assert.deepEqual({ ...log.veraLogDetails({ problem: "made up", symbol: "veraSeed" }) }, {});
    assert.deepEqual({ ...log.veraLogDetails({ symbol: "veraSeed" }) }, {});
    assert.deepEqual({ ...log.veraLogDetails({ problem: "read of undefined", symbol: "tt1234567" }) }, { problem: "read of undefined" });
    assert.deepEqual({ ...log.veraLogDetails({ problem: "toString" }) }, {});
    assert.equal(log.veraLogText("page", "error", { error: "ReferenceError", problem: "not defined", symbol: "veraSeed", where: "dxbi.plugin.js:300" }),
      "Page error | ReferenceError | veraSeed is not defined | in dxbi.plugin.js:300");
    assert.equal(log.veraLogText("page", "error", { error: "TypeError", problem: "read of undefined", symbol: "length" }),
      "Page error | TypeError | reading length of undefined");
    assert.equal(log.veraLogText("page", "error", { error: "TypeError", problem: "read of null" }), "Page error | TypeError | read of null");
    for (const problem of Object.keys(log.VERA_LOG_PROBLEMS)) assert.match(log.VERA_LOG_PROBLEMS[problem]("x"), /\bx\b/);
  });

  test("dxbi-desktop.js and dxbi-engine.js are places of their own, with their build's column", () => {
    for (const good of ["dxbi-desktop.js:120", "dxbi-desktop.js:120:4", "dxbi-engine.js:88:12 < dxbi-tv.js:40:2"])
      assert.equal(log.veraLogDetails({ where: good }).where, good, good);
  });

  test("a version is an app version and nothing else", () => {
    for (const good of ["2.38.587", "2.38.18900", "1.0.0"]) assert.equal(log.veraLogVersion(good), good);
    for (const bad of ["2.38.587.12", "2.38.587-preview", "2.38", " 2.38.587", "x", 2, null]) assert.equal(log.veraLogVersion(bad), undefined, String(bad));
  });
});

// The log client, from the built plugin, at a version of the test's choosing
function client(version, memory = new Map()) {
  let code = readFileSync(resolve(repoRoot, "dxbi.plugin.js"), "utf8");
  const start = code.indexOf("  const VERA_LOG_VERSION = ");
  const end = code.indexOf("  window.veraLog = veraLog;", start);
  assert.ok(start >= 0 && end > start);
  code = code.slice(start, end + "  window.veraLog = veraLog;".length).replace(/const VERA_LOG_VERSION = [^;]+;/, `const VERA_LOG_VERSION = "${version}";`);
  if (!memory.has("profile")) memory.set("profile", '{"auth":{"user":{"_id":"child","parent_id":"family"}}}');
  const window = {}, sent = [];
  runInNewContext(code, withAccountGlobals({
    URL, TextEncoder, TextDecoder, AbortSignal, AbortController, atob, crypto: webcrypto, window,
    localStorage: { getItem: k => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v), removeItem: k => memory.delete(k) },
    settings: { veraProblemLog: true }, IN_TV: false, IN_APP: true, SYNC_ENDPOINT: "https://sync.example.test/sync",
    viewers: { current: () => ({ name: "Viewer" }) }, cloudSync: { auth: () => ({ key: "valid", id: "family" }), lastOk: 0 },
    Date, fetch: async (_url, init) => { sent.push(JSON.parse(init.body)); return Response.json({}); },
    setTimeout: () => 1, clearTimeout() {}, setInterval() {}, document: { addEventListener() {} }, veraTraitsOf: () => [],
  }));
  window.veraLog.start();
  return { log: window.veraLog, memory, queue: () => JSON.parse(memory.get("vera.problemLog") || "[]") };
}

describe("REV 189: the page's log", () => {
  test("a page error says what it was about, from the error or the text alone, and never its other words", () => {
    const { log, queue } = client("2.38.18900");
    const seed = new ReferenceError("veraSeed is not defined");
    seed.stack = "ReferenceError: veraSeed is not defined\n    at seed (dxbi.plugin.js:300:5)";
    log.pageError("Uncaught ReferenceError: veraSeed is not defined", { error: seed });
    log.pageError("Uncaught TypeError: Cannot read properties of undefined (reading 'length') @ dxbi.plugin.js:41");
    log.pageError("unhandled: x", { reason: new TypeError("Cannot read properties of undefined (reading 'privateProfile')") });
    log.pageError("unhandled: x", { reason: new TypeError("row[key] is not a function") });
    log.pageError("unhandled: x", { reason: new TypeError("undefined is not an object (evaluating 'meta.videos.length')") });
    // (no name from a message that didn't come on the engine's own error: a plain object, an Error code made, the text)
    log.pageError("unhandled: y", { reason: { name: "ReferenceError", message: "PrivateProfile is not defined" } });
    log.pageError("error: z", { args: ["x", new Error("PrivateAddon is not defined")] });
    log.pageError("unhandled: RangeError: bad zone: ReferenceError: PrivateText is not defined");
    assert.deepEqual(queue().map(e => e.text), [
      "Page error | ReferenceError | veraSeed is not defined | in dxbi.plugin.js:300",
      "Page error | TypeError | read of undefined | in dxbi.plugin.js:41",
      "Unhandled rejection | TypeError | read of undefined",
      "Unhandled rejection | TypeError | not a function",
      "Unhandled rejection | TypeError | reading meta.videos.length of undefined",
      // (the plain object's and the text's: one problem, folded, so last)
      "Console error | not defined",
      "Unhandled rejection | ReferenceError | not defined",
    ]);
    assert.doesNotMatch(JSON.stringify(queue()), /privateProfile|row\[key\]|Private(Profile|Addon|Text)/);
  });

  test("repeats fold within a version; after an update the same problem starts a row of its own", () => {
    const memory = new Map();
    const before = client("2.38.18800", memory);
    before.log.add("player", "failed", { errorCode: 4003 });
    before.log.add("player", "failed", { errorCode: 4003 });
    const after = client("2.38.18900", memory);
    after.log.add("player", "failed", { errorCode: 4003 });
    // (a problem the native app staged before its update keeps the version it happened on)
    after.log.add("player", "failed", { errorCode: 4003, version: "2.38.18800", nativeId: "native-1" });
    after.log.add("player", "failed", { errorCode: 4003, version: "not a version" });
    // (a fold moves its row to the end, so compare sorted)
    const rows = after.queue().map(e => [e.version, e.count, !!e.native]).sort((a, b) => String(a).localeCompare(String(b)));
    assert.deepEqual(rows, [["2.38.18800", 1, true], ["2.38.18800", 2, false], ["2.38.18900", 2, false]]);
  });

  test("an entry queued by an older build, with no version, isn't folded into one that has one", () => {
    const memory = new Map([["vera.problemLog", JSON.stringify([{ at: Date.now(), firstAt: Date.now(), kind: "player", code: "failed",
      details: { errorCode: 4003 }, profile: "Viewer", count: 3, event: "old-1", account: "family" }])]]);
    const { log, queue } = client("2.38.18900", memory);
    log.add("player", "failed", { errorCode: 4003 });
    assert.deepEqual(queue().map(e => [e.version, e.count]), [[undefined, 3], ["2.38.18900", 1]]);
  });
});

const DEVICE = "Windows 0123456789ab";
async function worker(fn) {
  const load = path => import(pathToFileURL(resolve(repoRoot, "tools/profile-sync", path)));
  const [{ default: w }, { d1 }] = await Promise.all([load("worker.js"), load("d1-sqlite.mjs")]);
  const env = syncEnv(d1()), fetch = globalThis.fetch;
  await env.DB.prepare("INSERT INTO entries(account, k, t, v, s) VALUES ('family', 'viewers', 1, '[]', 1)").run();
  globalThis.fetch = async () => Response.json({ result: { _id: "child", parent_id: "family" } });
  const request = (entries, version = "2.38.18900") => w.fetch(new Request("https://sync.example.test/log", {
    method: "POST", headers: { Authorization: "Stremio valid" },
    body: JSON.stringify({ app: "Windows", version, device: DEVICE, entries }) }), env);
  try { await fn({ env, request }); }
  finally { globalThis.fetch = fetch; }
}

describe("REV 189: the Worker's rows", () => {
  const now = Date.now();
  const entry = (extra = {}) => ({ at: now, kind: "player", code: "failed", details: { errorCode: 4003 }, count: 2, ...extra });
  const rows = async env => (await env.DB.prepare("SELECT version, count, text FROM logs ORDER BY version, count").all()).results
    .map(r => [r.version, r.count]);

  test("one row a version: an entry's own version, else the batch's", () => worker(async ({ env, request }) => {
    assert.equal((await request([entry()], "2.38.18800")).status, 200);
    assert.equal((await request([entry()])).status, 200);
    assert.equal((await request([entry({ version: "2.38.18800" })])).status, 200);
    assert.equal((await request([entry()])).status, 200);
    assert.deepEqual(await rows(env), [["2.38.18800", 4], ["2.38.18900", 4]]);
  }));

  test("an entry's version must be a version, and a report has none of its own", () => worker(async ({ env, request }) => {
    const answer = async entries => (await (await request(entries)).json()).results;
    assert.deepEqual(await answer([entry({ version: "2.38.18800 secret" }), entry({ version: 5 })]), ["refused", "refused"]);
    assert.deepEqual(await answer([{ at: now, kind: "report", text: JSON.stringify({ code: "R1", description: "x" }), event: "r-1", version: "2.38.1" }]), ["refused"]);
    assert.deepEqual(await rows(env), []);
  }));

  test("the error's subject reaches the stored text, checked again by the Worker", () => worker(async ({ env, request }) => {
    await request([{ at: now, kind: "page", code: "error", details: { error: "ReferenceError", problem: "not defined", symbol: "veraSeed" } },
      { at: now, kind: "page", code: "error", details: { error: "TypeError", problem: "read of undefined", symbol: "tt1234567" } }]);
    const texts = (await env.DB.prepare("SELECT text FROM logs ORDER BY text").all()).results.map(r => r.text);
    assert.deepEqual(texts, ["Page error | ReferenceError | veraSeed is not defined", "Page error | TypeError | read of undefined"]);
  }));
});

describe("REV 189: scripts that start on their file's first line", () => {
  const read = path => readFileSync(resolve(repoRoot, path), "utf8");
  test("the phone's and TV's plugin wrapper, the inline fallback, and the Windows loaders add no lines before the code", () => {
    const updates = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/Updates.kt");
    const prefix = updates.slice(updates.indexOf("val prefix = ("), updates.indexOf(").toByteArray", updates.indexOf("val prefix = (")));
    assert.doesNotMatch(prefix, /\\n/);
    const loader = read("vera/bridge/plugin-loader.js");
    const inline = loader.slice(loader.indexOf("script.textContent = `"), loader.indexOf("${source}"));
    assert.doesNotMatch(inline, /\n\s*`?\(function|\n {6}if \(window/);
    assert.equal(inline.split("`").filter((_, i) => i % 2).join("").includes("\n"), false);
    const mod = read("app/src/preload/ui/mod/modController.ts");
    assert.match(mod, /const scopedScript = `\(function\(\) \{ const StremioEnhancedAPI = \{ \$\{api\} \}; try \{ \$\{pluginContent\}\n/);
    assert.match(mod, /\/\/# sourceURL=\$\{pluginName\}/);
    const preload = read("app/src/preload/index.ts");
    assert.match(preload, /"window.__veraMiniPlayer = true; "/);
    assert.match(preload, /"\\n\/\/# sourceURL=dxbi-desktop.js\\n"/);
    const main = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/MainActivity.kt");
    assert.match(main, /"window.__veraPluginUrl=\$\{JSONObject.quote\(pluginUrl\)\}; " \+ tv/);
    assert.match(main, /sourceURL=dxbi-tv.js/);
    assert.match(main, /sourceURL=dxbi-engine.js/);
  });

  test("the inline fallback still runs the plugin in its scope", () => {
    const loader = read("vera/bridge/plugin-loader.js");
    const body = loader.slice(loader.indexOf("    const key = JSON.stringify(PLUGIN_KEY);"), loader.indexOf("    (document.body || document.head"));
    const PLUGIN_KEY = "dxbi", PLUGIN = "dxbi.plugin.js";
    const source = "window.ran = typeof StremioEnhancedAPI.getSetting;\nwindow.line = new Error().stack;";
    const script = {};
    new Function("PLUGIN_KEY", "PLUGIN", "source", "script", body)(PLUGIN_KEY, PLUGIN, source, script);
    const window = { StremioEnhancedAPI: { getSetting() {} } };
    runInNewContext(script.textContent, { window, console });
    assert.equal(window.ran, "function");
    assert.equal(window.__veraPluginLoaded, true);
    // (the plugin's second line is the script's second line)
    assert.match(window.line, /dxbi\.plugin\.js:2:/);
  });
});
