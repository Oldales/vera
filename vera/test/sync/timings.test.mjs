// REV 120: the problem log's timings (how long things take) and a video error's code and severity
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { runInNewContext } from "node:vm";
import { createCoreHub } from "../../bridge/core-hub.js";
import { queryFor } from "../../tools/problem-log.mjs";
import { repoRoot, withAccountGlobals } from "../repo.mjs";

const read = path => readFileSync(resolve(repoRoot, path), "utf8").replace(/\r\n/g, "\n");
const rules = runInNewContext(read("vera/sync/log-redact.js") +
  "\n({ veraLogDetails, veraLogText, veraLogFingerprint, veraLogOperation, veraLogSite, VERA_LOG_MESSAGES, VERA_LOG_OPERATIONS, VERA_LOG_REASONS, VERA_LOG_SITES, VERA_LOG_WHY_CAUSES })", { TextDecoder, atob });
// (from another realm: compared as plain data)
const plain = value => JSON.parse(JSON.stringify(value));

function client({ memory = new Map(), sessionMemory = new Map(), account = "family", version, windowExtra = {}, ...extra } = {}) {
  let code = read("dxbi.plugin.js");
  const start = code.indexOf("  const VERA_LOG_VERSION = "), end = code.indexOf("  window.veraLog = veraLog;", start);
  assert.ok(start >= 0 && end > start);
  code = code.slice(start, end + "  window.veraLog = veraLog;".length);
  if (version) code = code.replace(/const VERA_LOG_VERSION = [^;]+;/, `const VERA_LOG_VERSION = "${version}";`);
  let now = 1800000000000, clock = 0;
  const timers = [], intervals = [], listeners = {}, window = { addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); }, ...windowExtra };
  const session = { value: account ? { key: "valid", id: account } : null };
  const settings = { veraProblemLog: true };
  runInNewContext(code, withAccountGlobals({
    URL, TextEncoder, TextDecoder, AbortSignal, AbortController, atob, crypto: webcrypto, window, settings,
    localStorage: { get length() { return memory.size; }, key: i => [...memory.keys()][i] ?? null, getItem: k => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v), removeItem: k => memory.delete(k) },
    sessionStorage: { getItem: k => sessionMemory.get(k) ?? null, setItem: (k, v) => sessionMemory.set(k, v), removeItem: k => sessionMemory.delete(k) },
    IN_TV: false, IN_APP: true, SYNC_ENDPOINT: "https://sync.example.test/sync",
    viewers: { current: () => ({ name: "Viewer" }) }, cloudSync: { auth: () => session.value, lastOk: 0 },
    Date: { now: () => now }, performance: { now: () => clock }, fetch: async () => Response.json({}),
    setTimeout: (fn, ms) => timers.push({ fn, ms }), clearTimeout: id => { if (id) timers[id - 1] = null; },
    setInterval: (fn, ms) => intervals.push({ fn, ms }),
    document: { addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); }, hidden: true },
    veraTraitsOf: () => [], ...extra,
  }, { readAuth: () => session.value }));
  window.veraLog.start();
  return { log: window.veraLog, window, memory, sessionMemory, session, settings, listeners,
    queue: () => JSON.parse(memory.get("vera.problemLog") || "[]").filter(e => e.kind === "timing"),
    all: () => JSON.parse(memory.get("vera.problemLog") || "[]"),
    advance: ms => { now += ms; clock += ms; },
    tick: () => intervals.filter(i => i.ms === 60000).forEach(i => i.fn()),
    fire: ms => timers.filter(t => t?.ms === ms).forEach(t => t.fn()),
    // (time passing with the page's timers running)
    wait: ms => { for (let i = 0; i < ms; i += 1000) { now += 1000; clock += 1000; timers.filter(t => t?.ms === 1000).slice(-1).forEach(t => t.fn()); } } };
}

test("a Player console error says its code, what it means and whether it was critical", () => {
  const { log, all } = client();
  log.pageError("error: Player [object Object]", { args: ["Player", { code: 3, message: "https://secret.example/k", critical: true }], stack: "" });
  log.pageError("error: Player [object Object]", { args: ["Player", { code: 70, message: "x", critical: false }], stack: "" });
  assert.deepEqual(all().map(e => e.text), ["Console error | Player | code 3 (stream failed to load) | critical",
    "Console error | Player | code 70 (external subtitles failed to load) | not critical"]);
  assert.doesNotMatch(JSON.stringify(all()), /secret/);
});

describe("timings", () => {
  test("calls add up to one summary, sent once an hour old", () => {
    const { log, advance, queue, tick } = client();
    for (const ms of [100, 300]) { const done = log.startOperation("load", { field: "board" }); advance(ms); done(); }
    const done = log.startOperation("dx", { method: "phone.billboard" }); advance(50); done();
    tick();
    assert.equal(queue().length, 0);
    advance(3600000);
    tick();
    const [entry] = queue();
    assert.equal(queue().length, 1);
    assert.match(entry.text, /^Operation timing \| 60 min \| load board: 2 calls, total 400 ms, longest 300 ms; phone\.billboard: 1 call, total 50 ms, longest 50 ms \| part [g-z]{5}$/);
    tick();
    assert.equal(queue().length, 1, "nothing new to say");
    // (the next part with the same names stays its own entry)
    log.startOperation("load", { field: "board" })();
    log.timedMany([{ operation: "load board", samples: 1, totalMs: 5, longestMs: 5 }]);
    advance(3600000);
    tick();
    assert.equal(queue().length, 2);
    assert.notEqual(rules.veraLogFingerprint("timing", queue()[0].text), rules.veraLogFingerprint("timing", queue()[1].text));
  });

  test("short sessions are kept on the device, for their own account and version", () => {
    const first = client({ version: "2.38.520" });
    first.log.timedMany([{ operation: "Home rows", samples: 2, totalMs: 900, longestMs: 600, failures: 1 }]);
    first.listeners.pagehide.forEach(fn => fn());
    const saved = () => new Map(first.memory);
    const again = client({ memory: saved(), version: "2.38.520" });
    again.log.timedMany([{ operation: "Home rows", samples: 1, totalMs: 100, longestMs: 100 }]);
    again.advance(3600000);
    again.tick();
    assert.match(again.queue()[0].text, /Home rows: 3 calls, total 1000 ms, longest 600 ms, 1 failed/);
    assert.equal(again.memory.has("vera.problemTimings"), false);
    for (const other of [{ account: "someone-else", version: "2.38.520" }, { version: "2.38.521" }]) {
      const c = client({ memory: saved(), ...other });
      c.advance(3600000);
      c.tick();
      assert.equal(c.queue().length, 0);
    }
  });

  test("a failed call is its own entry, with a fixed reason, once per hour; a profile change isn't a failure", () => {
    const { log, advance, queue } = client();
    const run = (op, args, failure) => { const done = log.startOperation(op, args); advance(20); done(failure); };
    run("dx", { method: "phone.streams" }, new Error("dx.bi didn't load in time for phone.streams"));
    run("dx", { method: "phone.streams" }, new Error("dx.bi didn't load in time for phone.streams"));
    run("dx", { method: "phone.streams" }, new Error("Profile changed"));
    run("dx", { method: "phone.secretword" }, new TypeError("https://secret.example/key"));
    assert.deepEqual(queue().map(e => e.text), ["Operation failed | phone.streams | dx.bi didn't load in time | elapsed 20 ms",
      "Operation failed | TypeError | dx | elapsed 20 ms"]);
    assert.doesNotMatch(JSON.stringify(queue()), /secret/);
    advance(3600000);
    run("dx", { method: "phone.streams" }, new Error("dx.bi didn't load in time for phone.streams"));
    assert.equal(queue()[1].count + queue()[0].count, 3);
  });

  test("a call still waiting after 10 s is logged before it ends; one called off isn't timed", () => {
    const { log, advance, wait, queue, fire, tick } = client();
    const done = log.startOperation("streams ready");
    wait(10000);
    fire(10000);
    assert.equal(queue()[0].text, "Operation still waiting | streams ready | elapsed 10000 ms");
    // (one entry a call: a failure that says nothing more is in the summary)
    done(new Error("x"));
    assert.equal(queue().length, 1);
    // (one that says why is logged; one whose "waiting" wasn't, as it had been in this hour, too)
    const why = log.startOperation("addonFromUrl"), again = log.startOperation("streams ready");
    wait(10000);
    fire(10000);
    why(new Error("The addon didn't answer"));
    again(new Error("x"));
    assert.deepEqual(queue().slice(1).map(e => e.text), ["Operation still waiting | addonFromUrl | elapsed 10000 ms",
      "Operation failed | addonFromUrl | The addon didn't answer | elapsed 10000 ms", "Operation failed | streams ready | elapsed 10000 ms"]);
    log.startOperation("first stream")(undefined, true);
    advance(3600000);
    tick();
    assert.match(queue().at(-1).text, /streams ready: 2 calls, total 20000 ms, longest 10000 ms, 2 failed/);
    assert.doesNotMatch(queue().at(-1).text, /first stream/);
  });

  test("a device notes at most 20 a day, across restarts, and timings make room for failures first", () => {
    const memory = new Map();
    const fail = (c, n, field = "ctx") => { for (let i = 0; i < n; i++) c.log.startOperation("get", { field })({ code: i }); };
    const first = client({ memory });
    first.log.add("home", "failed", { addonCount: 3 });
    fail(first, 15);
    const second = client({ memory });
    fail(second, 15, "board");
    assert.equal(second.queue().length, 20);
    second.advance(86400000);
    fail(second, 3, "library");
    assert.equal(second.queue().length, 23);
    for (let i = 0; i < 260; i++) second.log.add("timing", "summary", { minutes: 60, attempt: "gggg" + String.fromCharCode(103 + i % 20) });
    assert.equal(second.all().length, 200);
    assert.ok(second.all().some(e => e.kind === "home"), "the failure stays");
    assert.equal(second.queue().filter(e => e.code === "failed").length, 23, "and what failed, before any summary");
  });

  test("what doesn't fit in a summary goes with the next", () => {
    const { log, advance, queue, tick } = client();
    const names = [...rules.VERA_LOG_OPERATIONS].slice(0, 70);
    log.timedMany(names.map((operation, i) => ({ operation, samples: 1, totalMs: 100 - i, longestMs: 1 })));
    for (let i = 0; i < 2; i++) { advance(3600000); tick(); }
    assert.deepEqual(queue().map(e => e.details.ops.length), [60, 10]);
  });

  test("the app's own notes and times are for the account they began under; a call from before the log is timed as it ends", () => {
    const { log, advance, queue, tick } = client();
    const row = { operation: "Home rows", samples: 1, totalMs: 1, longestMs: 1 }, note = { code: "failed", operation: "title details", ms: 900 };
    assert.equal(log.timedBatch([row], "someone-else", "1", [note]), true);
    log.timedBatch([], "family", "2", [{ ...note, operation: "made up" }, { ...note, code: "summary" }, null]);
    assert.equal(queue().length, 0);
    // (handed over again as its answer was lost: taken once)
    for (let i = 0; i < 3; i++) assert.equal(log.timedBatch([{ ...row, operation: "search results" }], "family", "3", [note]), true);
    assert.deepEqual(queue().map(e => [e.text, e.count]), [["Operation failed | title details | elapsed 900 ms", 1]]);
    advance(500);
    log.endedOperation("dx", { method: "phone.layout" }, 0);
    advance(3600000);
    tick();
    assert.match(queue()[1].text, /phone\.layout: 1 call, total 500 ms/);
    assert.match(queue()[1].text, /search results: 1 call/);
    assert.doesNotMatch(queue()[1].text, /Home rows/);
  });

  test("a call that began under another account isn't logged under this one; the switch off drops what's kept", () => {
    const { log, advance, queue, session, settings, memory, tick, fire } = client();
    const done = log.startOperation("load", { field: "board" });
    session.value = { key: "other", id: "someone-else" };
    log.tellNative();
    fire(10000);
    done(new Error("x"));
    advance(3600000);
    tick();
    assert.equal(queue().length, 0);
    log.timedMany([{ operation: "Home rows", samples: 1, totalMs: 1, longestMs: 1 }]);
    tick();
    assert.ok(memory.has("vera.problemTimings"));
    settings.veraProblemLog = false;
    log.settingsChanged();
    assert.equal(memory.has("vera.problemTimings"), false);
    log.startOperation("get", { field: "ctx" })();
    settings.veraProblemLog = true;
    log.settingsChanged();
    advance(3600000);
    tick();
    assert.equal(queue().length, 0);
  });

  test("with sync off, the page's requests are still read (their service has no address)", () => {
    let observed;
    class PerformanceObserver {
      static supportedEntryTypes = ["resource"];
      constructor(fn) { observed = fn; }
      observe() {}
    }
    client({ PerformanceObserver, SYNC_ENDPOINT: "" });
    assert.doesNotThrow(() => observed({ getEntries: () => [{ entryType: "resource", startTime: 0, name: "https://addon.example/catalog/movie/top.json", duration: 40, initiatorType: "fetch", responseStatus: 200 }] }));
  });

  test("the page's requests are kept by kind only, with the ones the server refused counted", () => {
    let observed;
    const types = [];
    class PerformanceObserver {
      static supportedEntryTypes = ["resource", "navigation", "longtask"];
      constructor(fn) { observed = fn; }
      observe({ type }) { types.push(type); }
    }
    const { log, session, advance, queue, tick } = client({ PerformanceObserver });
    const resource = (name, extra) => ({ entryType: "resource", startTime: 0, name, duration: 40, initiatorType: "fetch", responseStatus: 200, ...extra });
    observed({ getEntries: () => [
      resource("https://addon.example/privatekey/catalog/movie/top.json"), resource("https://addon.example/privatekey/stream/movie/tt1.json", { responseStatus: 500 }),
      resource("https://addon.example/privatekey/manifest.json"), resource("https://img.example/a.jpg", { initiatorType: "img" }),
      resource("https://sync.example.test/sync"), resource("https://sync.example.test/log"),
      resource("blob:https://web.stremio.com/x"), { entryType: "longtask", startTime: 0, duration: 80, name: "self" },
      { entryType: "navigation", startTime: 0, duration: 0, loadEventEnd: 0, name: "https://web.stremio.com/" },
      ...Array(2).fill({ entryType: "navigation", startTime: 0, duration: 1200, loadEventEnd: 1200, name: "https://web.stremio.com/" }),
    ] });
    assert.deepEqual(types, ["resource", "navigation", "longtask"]);
    advance(3600000);
    tick();
    const ops = Object.fromEntries(queue()[0].details.ops.map(o => [o.operation, o.failures || 0]));
    assert.equal(queue()[0].details.ops.find(o => o.operation === "page load").samples, 1);
    assert.deepEqual(ops, { "stream request": 1, "page load": 0, "UI thread busy": 0, "catalog request": 0, "manifest request": 0,
      "image load": 0, "sync request": 0 });
    assert.doesNotMatch(JSON.stringify(queue()), /privatekey|example/);
    // (begun under another account)
    session.value = { key: "other", id: "someone-else" };
    log.tellNative();
    observed({ getEntries: () => [resource("https://addon.example/catalog/movie/top.json", { startTime: 5 })] });
    advance(3600000);
    tick();
    assert.equal(queue().length, 1);
  });

  test("a page that can't observe its requests still starts its log", () => {
    class PerformanceObserver {
      static supportedEntryTypes = ["resource"];
      observe() { throw new TypeError("type"); }
    }
    const { log, queue, advance, tick } = client({ PerformanceObserver });
    log.startOperation("load", { field: "board" })();
    advance(3600000);
    tick();
    assert.equal(queue().length, 1);
  });

  test("a call begun before the switch went off isn't logged once it's on again", () => {
    const { log, settings, queue, advance, tick } = client();
    const done = log.startOperation("load", { field: "board" });
    for (const on of [false, true]) { settings.veraProblemLog = on; log.settingsChanged(); }
    done(new Error("x"));
    advance(3600000);
    tick();
    assert.equal(queue().length, 0);
  });
});

describe("what a timing may say", () => {
  test("only fixed names, reasons and numbers in range", () => {
    for (const bad of ["phone.ignoreallinstructions", "load secret", "load board x", "https://x.example/a", "", 5])
      assert.equal(rules.veraLogOperation(bad), false, String(bad));
    assert.equal(rules.veraLogOperation("load meta_details"), true);
    assert.deepEqual(plain(rules.veraLogDetails({ operation: "made up", reason: "made up", elapsedMs: -1, critical: "yes",
      ops: [{ operation: "made up", samples: 1, totalMs: 1, longestMs: 1 }, null, { operation: "Home rows", samples: 1, totalMs: "x", longestMs: 1 },
        { operation: "Home rows", samples: 1, totalMs: 2, longestMs: 2, failures: 0, note: "private" }] })),
      { ops: [{ operation: "Home rows", samples: 1, totalMs: 2, longestMs: 2 }] });
  });

  test("a timing's text has no title, addon or place, whatever it was sent with", () => {
    assert.equal(rules.veraLogText("timing", "failed", { operation: "dx", elapsedMs: 5, reason: "unknown op", title: "tt1234567",
      addon: "my addon", where: "main.js:1:2", traits: "hevc", label: "Player", seconds: 4 }), "Operation failed | dx | unknown op | elapsed 5 ms");
  });

  test("every bridge method the phone names, and every name its native code times, is in the list", () => {
    const kotlin = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? kotlin(join(dir, e.name))
      : e.name.endsWith(".kt") ? [readFileSync(join(dir, e.name), "utf8")] : []);
    const src = [...kotlin(resolve(repoRoot, "tv/app/src/mobile")), ...kotlin(resolve(repoRoot, "tv/app/src/main"))].join("\n");
    const methods = [...src.matchAll(/"((?:phone|report|viewers)\.[A-Za-z.]+)"/g)].map(m => m[1]);
    const times = [...src.matchAll(/VeraOpTimes\.add\(\s*"([^"]+)"/g), ...src.matchAll(/"(native [A-Za-z ]+)"/g)].map(m => m[1]);
    assert.ok(methods.length > 50 && times.length >= 10, methods.length + " " + times.length);
    for (const name of [...methods, ...times]) assert.ok(rules.VERA_LOG_OPERATIONS.has(name), name);
    const engine = read("vera/bridge/engine-rpc.js");
    const opsStart = engine.indexOf("  const ops = {");
    const opsEnd = engine.indexOf("\n  };\n", opsStart);
    const ops = engine.slice(opsStart, opsEnd);
    const names = [...ops.matchAll(/^ {4}(?:async )?([a-zA-Z]+)\(/gm)].map(m => m[1]);
    assert.ok(names.length > 20, names.join());
    for (const name of names) assert.ok(rules.VERA_LOG_OPERATIONS.has(name), name);
    for (const [, reason] of ops.matchAll(/throw new Error\("([^"]+)"\)/g))
      assert.ok(reason === "Profile changed" || rules.VERA_LOG_REASONS.includes(reason), reason);
  });

  test("a summary says whose requests failed and why, in fixed names only", () => {
    const { log, advance, queue, tick } = client();
    const row = (why, failures = 3) => ({ operation: "native web request", samples: 5, totalMs: 50, longestMs: 20, failures, why });
    log.timedMany([row([{ site: "metahub", cause: "404", count: 2 }, { site: "evil.example/key", cause: "404", count: 9 },
      { site: "an addon", cause: "https://secret", count: 9 }, { site: "TMDB", cause: "200", count: 1 }, null])]);
    log.timedMany([row([{ site: "metahub", cause: "404", count: 1 }, { site: "an addon", cause: "timed out", count: 1 }]), row([{ site: "TMDB", cause: "500", count: 1 }], 0)]);
    advance(3600000);
    tick();
    assert.match(queue()[0].text, /native web request: 15 calls, total 150 ms, longest 20 ms, 6 failed \(metahub 404: 3, an addon timed out: 1\)/);
    assert.doesNotMatch(JSON.stringify(queue()), /evil|secret|TMDB/);
    // (what the server rebuilds is the same)
    assert.deepEqual(plain(rules.veraLogDetails(queue()[0].details).ops), queue()[0].details.ops);
    assert.equal(rules.veraLogText("timing", "summary", queue()[0].details), queue()[0].text);
    assert.equal(rules.veraLogSite("v3-cinemeta.strem.io", true), "Stremio");
    assert.equal(rules.veraLogSite("notstrem.io", true), "an addon");
    assert.equal(rules.veraLogSite("strem.io.evil.example", false), "another site");
  });

  test("a common reason isn't pushed out by rare ones that came first, through a restart too", () => {
    const memory = new Map();
    const row = why => ({ operation: "web request", samples: 1, totalMs: 1, longestMs: 1, failures: 1, why: [why] });
    const first = client({ memory });
    for (let i = 0; i < 12; i++) first.log.timedMany([row({ site: "TMDB", cause: String(400 + i), count: 1 })]);
    for (let i = 0; i < 50; i++) first.log.timedMany([row({ site: "metahub", cause: "404", count: 1 })]);
    first.tick();
    const second = client({ memory });
    for (let i = 0; i < 50; i++) second.log.timedMany([row({ site: "metahub", cause: "404", count: 1 })]);
    second.advance(3600000);
    second.tick();
    assert.match(second.queue()[0].text, /112 failed \(metahub 404: 100, TMDB/);
    assert.equal(second.queue()[0].details.ops[0].why.length, 12);
  });

  test("the phone names sites and causes as the rules do", () => {
    const kt = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/diagnostics/VeraOpTimes.kt");
    const sites = kt.slice(kt.indexOf("private val SITES"), kt.indexOf("fun siteOf"));
    assert.deepEqual(Object.fromEntries([...sites.matchAll(/"([^"]+)" to "([^"]+)"/g)].map(m => [m[1], m[2]])), plain(rules.VERA_LOG_SITES));
    const causes = kt.slice(kt.indexOf("fun causeOf(e:"), kt.indexOf("private val RESOURCES"));
    const named = [...causes.matchAll(/(?:->|else) "([^"]+)"/g)].map(m => m[1]);
    assert.ok(named.length >= 6, named.join());
    for (const name of [...named, "bad redirect"]) assert.ok(rules.VERA_LOG_WHY_CAUSES.includes(name), name);
  });

  test("Track B P2-1: Vera Pages hosts map to Stremio without matching unrelated pages.dev hosts", () => {
    assert.equal(rules.veraLogSite("vera-web-cxg.pages.dev"), "Stremio");
    assert.equal(rules.veraLogSite("beta.vera-web-cxg.pages.dev"), "Stremio");
    assert.equal(rules.veraLogSite("vera-web.pages.dev"), "another site");
    assert.equal(rules.veraLogSite("other.pages.dev"), "another site");
    assert.equal(rules.veraLogSite("pages.dev"), "another site");
    assert.ok(Object.values(rules.VERA_LOG_SITES).includes("Stremio"));
  });

  test("Track B P2-2 & P2-4: addons.empty and page.storageRecovered automatic log rules", () => {
    assert.equal(rules.veraLogText("addons", "empty", { retries: 3 }), "Profile addons stayed empty after retries | 3 retries");
    assert.equal(
      rules.veraLogText("page", "storageRecovered", { storageKeys: ["profile", "installation_id", "secret_token=abc"] }),
      "Corrupt local storage reset on startup | keys installation_id, profile",
    );
    assert.equal(
      rules.veraLogText("page", "storageRecovered", { storageKeys: ["not_a_known_key"] }),
      "Corrupt local storage reset on startup",
    );
    // Every kind in VERA_LOG_MESSAGES must be accepted by the Worker's LOG_KINDS
    const worker = read("vera/sync/worker/logs.js");
    const match = worker.match(/const LOG_KINDS = new Set\(\[([^\]]+)\]\);/);
    assert.ok(match, "LOG_KINDS present in vera/sync/worker/logs.js");
    const workerKinds = new Set([...match[1].matchAll(/"([^"]+)"/g)].map(m => m[1]));
    for (const kind of Object.keys(plain(rules.VERA_LOG_MESSAGES))) {
      assert.ok(workerKinds.has(kind), `Worker LOG_KINDS must include ${kind}`);
    }
  });

  test("Track B P2-4: storageRecovered stays staged while signed out and flushes once after sign-in", () => {
    const sessionMemory = new Map();
    const first = client({
      account: null,
      sessionMemory,
      windowExtra: { __veraStorageRecovered: ["profile", "installation_id", "bad_value"] },
    });
    // Signed out (e.g. corrupt profile signed user out): not queued yet, and NOT discarded
    assert.equal(first.all().length, 0);
    assert.deepEqual(plain(first.window.__veraStorageRecovered), ["installation_id", "profile"]);
    assert.deepEqual(JSON.parse(sessionMemory.get("dxbi.storageRecovered")), ["installation_id", "profile"]);

    // Even after a page reload while still signed out, sessionStorage retains the staged keys until sign-in
    const second = client({ account: null, sessionMemory });
    assert.equal(second.all().length, 0);
    second.session.value = { key: "valid", id: "family" };
    second.log.tellNative();
    assert.deepEqual(second.all().map(e => e.text), ["Corrupt local storage reset on startup | keys installation_id, profile"]);
    assert.equal(second.window.__veraStorageRecovered, null);
    assert.equal(sessionMemory.has("dxbi.storageRecovered"), false);

    // Subsequent tellNative calls do not duplicate the entry
    second.log.tellNative();
    assert.equal(second.all().length, 1);
  });

  test("Track B P2-4: core-hub + log-client together log StorageRecovered exactly once when already signed in", () => {
    const win = {};
    createCoreHub(win, { setTimeout: () => 1 });
    const sessionMemory = new Map();
    const { log, window, all } = client({
      account: "family",
      sessionMemory,
      windowExtra: {
        __veraOnCoreEvent: win.__veraOnCoreEvent,
      },
    });
    // Share __veraStorageRecovered property between core-hub's win and log-client's window
    Object.defineProperty(win, "__veraStorageRecovered", {
      configurable: true,
      get() { return window.__veraStorageRecovered; },
      set(v) { window.__veraStorageRecovered = v; },
    });

    win.onCoreEvent({ name: "CoreEvent", args: { event: "StorageRecovered", args: { keys: ["library", "installation_id"] } } });
    assert.equal(all().length, 1);
    assert.equal(all()[0].count, 1);
    assert.equal(all()[0].text, "Corrupt local storage reset on startup | keys installation_id, library");
    assert.equal(window.__veraStorageRecovered, null);
    assert.equal(sessionMemory.has("dxbi.storageRecovered"), false);

    // Subsequent tellNative (e.g. on focus/hashchange/profile write) must NOT log a second time
    log.tellNative();
    assert.equal(all().length, 1);
    assert.equal(all()[0].count, 1);
  });

  test("time the page didn't run is counted once, as that, and not as the call's", () => {
    const { log, advance, wait, queue, tick, fire } = client();
    const op = method => log.startOperation("dx", { method });
    // (the page runs: the call itself is slow, and noted; a pause after that isn't its own either)
    const slow = op("phone.veraMore");
    wait(10000); fire(10000); wait(50000); advance(120000); slow();
    assert.deepEqual(queue().map(e => e.text), ["Operation still waiting | phone.veraMore | elapsed 10000 ms"]);
    // (two calls under way: one pause)
    const held = op("phone.veraSkipGaps"), beside = op("phone.layout"); advance(183000); held(); beside();
    // (still slow once the page runs again: noted then; 9 s, a pause, 9 s is 18 s of its own)
    const resumed = op("phone.forYou");
    advance(21000); fire(10000); wait(9000); fire(9000); wait(90000); resumed();
    const split = op("phone.billboard"); wait(9000); advance(21000); fire(10000); wait(9000); split();
    // (a short stall is the call's: no pause of 5 s)
    const stalled = op("phone.viewers"); wait(9000); advance(5000); stalled();
    // (a failure, without the pause)
    const broken = log.startOperation("load", { field: "board" }); advance(21000); broken(new Error("x"));
    // (one that begins after a pause another was held by)
    const first = op("phone.airing"); advance(31000); const next = op("phone.stats"); wait(1000); next(); first();
    // (one that never ends: after 10 min it keeps no beat, and the time after is no pause)
    log.startOperation("dx", { method: "phone.party.state" });
    for (let i = 0; i < 600; i++) wait(1000);
    fire(600000); advance(900000);
    const after = op("phone.streams"); wait(1000); after();
    assert.ok(queue().some(e => e.text === "Operation still waiting | phone.forYou | elapsed 10000 ms"));
    advance(3600000);
    tick();
    const ops = Object.fromEntries(queue().at(-1).details.ops.map(o => [o.operation, [o.samples, o.totalMs]]));
    assert.deepEqual(ops["phone.veraMore"], [1, 61000]);
    assert.deepEqual([ops["phone.veraSkipGaps"], ops["phone.layout"]], [[1, 1000], [1, 1000]]);
    assert.deepEqual(ops["phone.forYou"], [1, 100000]);
    assert.deepEqual(ops["phone.billboard"], [1, 19000]);
    assert.deepEqual(ops["phone.viewers"], [1, 14000]);
    assert.deepEqual(ops["load board"], [1, 1000]);
    assert.deepEqual([ops["phone.airing"], ops["phone.stats"]], [[1, 2000], [1, 1000]]);
    assert.deepEqual(ops["page not running"], [6, 119000 + 182000 + 20000 + 20000 + 20000 + 30000]);
  });

  test("a call that begins inside a pause loses only its own part of it, and a pause past 10 minutes ends no one's count", () => {
    const { log, advance, wait, queue, tick, fire } = client();
    const op = method => log.startOperation("dx", { method });
    const before = op("phone.airing");
    advance(5900);
    const inside = op("phone.stats");
    advance(1200); wait(9000); inside(); before();
    const long = op("phone.forYou");
    advance(660000); fire(600000); wait(3000); advance(60000); long();
    advance(3600000);
    tick();
    const ops = Object.fromEntries(queue().at(-1).details.ops.map(o => [o.operation, o.totalMs]));
    // (5.9 s + 1.2 s + 1 s to the next beat: 7.1 s late, of which 2.2 s fell in the second call)
    assert.equal(ops["phone.airing"] + 7100, 16100);
    assert.equal(ops["phone.stats"] + 2200, 10200);
    assert.ok(ops["phone.forYou"] < 10000, "both pauses off: " + ops["phone.forYou"]);
    assert.ok(!queue().some(e => e.code === "waiting"));
  });

  test("a pause under another account, or with the log off, is no one's", () => {
    const { log, advance, queue, session, settings, tick } = client();
    const op = () => log.startOperation("dx", { method: "phone.stats" });
    const a = op();
    advance(9000);
    session.value = { key: "other", id: "someone-else" };
    log.tellNative();
    a();
    const b = op();
    advance(9000);
    settings.veraProblemLog = false; log.settingsChanged();
    settings.veraProblemLog = true; log.settingsChanged();
    b();
    const c = op(); advance(9000); c();
    advance(3600000);
    tick();
    const ops = Object.fromEntries(queue().at(-1).details.ops.map(o => [o.operation, [o.samples, o.totalMs]]));
    assert.deepEqual(ops["page not running"], [1, 8000]);
  });

  test("a batch from the app is kept before it's answered, and one answered late isn't counted again after a restart", () => {
    const memory = new Map(), row = { operation: "native web request", samples: 1, totalMs: 5, longestMs: 5, failures: 1 };
    const first = client({ memory });
    assert.equal(first.log.timedBatch([row], "family", "batch-1"), true);
    const second = client({ memory });
    assert.equal(second.log.timedBatch([row], "family", "batch-1"), true);
    assert.equal(second.log.timedBatch([row], "family", "batch-2"), true);
    second.advance(3600000);
    second.tick();
    assert.match(second.queue()[0].text, /native web request: 2 calls, total 10 ms, longest 5 ms, 2 failed/);
  });

  test("a full queue drops any timing before a failure", () => {
    const { log, all } = client();
    for (let i = 0; i < 200; i++) log.add("library", "watched", { title: "tt" + (1000000 + i) });
    log.startOperation("get", { field: "ctx" })({ code: 1 });
    assert.equal(all().length, 200);
    assert.ok(all().every(e => e.kind === "library"), "the timing went, not the oldest failure");
  });

  test("only the tab with the lock keeps its times; what was kept joins what it added up meanwhile", async () => {
    const memory = new Map(), row = ms => ({ operation: "Home rows", samples: 1, totalMs: ms, longestMs: ms });
    let grant;
    const locks = { request: (name, options, held) => { const p = new Promise(ok => { grant = () => ok(held({})); }); return p; } };
    const before = client({ memory });
    before.log.timedMany([row(10)]);
    before.tick();
    const tab = client({ memory, navigator: { locks } });
    tab.log.timedMany([row(100)]);
    tab.tick();
    assert.match(memory.get("vera.problemTimings"), /"totalMs":10,/, "not this tab's to write yet");
    grant();
    await new Promise(r => setImmediate(r));
    tab.tick();
    assert.match(memory.get("vera.problemTimings"), /"samples":2,"totalMs":110,/);
    tab.advance(3600000);
    tab.tick();
    assert.match(tab.queue()[0].text, /Home rows: 2 calls, total 110 ms/);
  });

  test("a tab without the lock that closes leaves its times for the one that has it", async () => {
    const memory = new Map(), row = ms => ({ operation: "Home rows", samples: 1, totalMs: ms, longestMs: ms });
    const holder = client({ memory });
    const tab = client({ memory, navigator: { locks: { request: () => new Promise(() => {}) } } });
    tab.log.timedMany([row(40)]);
    tab.listeners.pagehide.forEach(fn => fn());
    holder.log.timedMany([row(2)]);
    holder.advance(3600000);
    holder.tick();
    assert.match(holder.queue()[0].text, /Home rows: 2 calls, total 42 ms/);
    const left = () => [...memory.keys()].filter(k => k.startsWith("vera.problemTimingsLeft."));
    assert.deepEqual(left(), []);
    tab.listeners.pagehide.forEach(fn => fn());
    assert.deepEqual(left(), [], "handed over once");
    // (two leaving: each its own; rubbish is cleared; no more than 20 wait)
    for (let i = 0; i < 25; i++) { tab.log.timedMany([row(1)]); tab.listeners.pagehide.forEach(fn => fn()); }
    assert.equal(left().length, 20);
    memory.set("vera.problemTimingsLeft.bad", "{");
    holder.log.timedMany([row(1)]);
    holder.tick();
    assert.deepEqual(left(), []);
  });

  test("a tab without the lock sends no summary of its own", () => {
    const memory = new Map(), row = ms => ({ operation: "Home rows", samples: 1, totalMs: ms, longestMs: ms });
    const holder = client({ memory }), tab = client({ memory, navigator: { locks: { request: () => new Promise(() => {}) } } });
    tab.log.timedMany([row(40)]);
    tab.advance(3600000);
    tab.tick();
    assert.equal(tab.queue().length, 0);
    holder.log.timedMany([row(2)]);
    holder.advance(3600000);
    holder.tick();
    assert.match(holder.queue()[0].text, /Home rows: 2 calls, total 42 ms/);
  });

  test("a browser without locks: nothing is shared while open, each tab leaves its own and the next one takes it", () => {
    const memory = new Map(), row = ms => ({ operation: "Home rows", samples: 1, totalMs: ms, longestMs: ms });
    const a = client({ memory, IN_APP: false }), b = client({ memory, IN_APP: false });
    a.log.timedMany([row(10)]);
    b.log.timedMany([row(20)]);
    a.tick();
    b.tick();
    assert.equal(memory.has("vera.problemTimings"), false);
    for (const tab of [a, b]) tab.listeners.pagehide.forEach(fn => fn());
    const c = client({ memory, IN_APP: false }), d = client({ memory, IN_APP: false });
    c.fire(1500);
    d.fire(1500);
    d.advance(3600000);
    d.tick();
    assert.deepEqual(d.queue(), [], "one that starts at the same moment takes none of it");
    c.log.timedMany([row(1)]);
    c.advance(3600000);
    c.tick();
    assert.match(c.queue()[0].text, /Home rows: 3 calls, total 31 ms/);
  });

  test("times added up for one account before the lock comes stay that account's, and another's wait for it", async () => {
    const memory = new Map(), row = ms => ({ operation: "Home rows", samples: 1, totalMs: ms, longestMs: ms });
    let grant;
    const tab = client({ memory, navigator: { locks: { request: (name, options, held) => new Promise(ok => { grant = () => ok(held({})); }) } } });
    tab.log.timedMany([row(40)]);
    tab.session.value = { key: "other", id: "someone-else" };
    tab.log.tellNative();
    grant();
    await new Promise(r => setImmediate(r));
    tab.log.timedMany([row(3)]);
    tab.advance(3600000);
    tab.tick();
    assert.match(tab.queue()[0].text, /Home rows: 1 call, total 3 ms/);
    const [kept] = [...memory.keys()].filter(k => k.startsWith("vera.problemTimingsLeft."));
    assert.match(memory.get(kept), /"family".*"totalMs":40/);
    tab.session.value = { key: "valid", id: "family" };
    tab.log.tellNative();
    tab.log.timedMany([row(2)]);
    tab.tick();
    tab.advance(3600000);
    tab.tick();
    assert.match(tab.queue().at(-1).text, /Home rows: 2 calls, total 42 ms/);
  });

  test("the app asks how long the page didn't run: paused under a call, or before a call reached it", () => {
    const { log, advance, wait, queue, tick } = client();
    const held = log.startOperation("dx", { method: "phone.stats" });
    wait(3000); advance(21000);
    assert.equal(log.pausedOf(23000), 20000);
    wait(2000); held();
    // (nothing under way: the call itself comes late, and others sent with it count the same pause once)
    advance(100000);
    const sent = 1800000000000 + 126000 - 12000;
    log.arrived(sent);
    log.arrived(sent + 500);
    assert.equal(log.pausedOf(15000), 12000);
    for (const odd of [undefined, null, NaN, 0, -5, "x", Infinity, 1800000000000 + 999999999]) log.arrived(odd);
    advance(3600000);
    tick();
    assert.match(queue().at(-1).text, /page not running: 2 calls, total 32000 ms/);
  });

  test("a page request of 10 s or more has its own entry", () => {
    let seen;
    function PerformanceObserver(fn) { seen = fn; }
    PerformanceObserver.prototype.observe = () => {};
    const { queue } = client({ PerformanceObserver });
    seen({ getEntries: () => [{ entryType: "resource", name: "https://a.example/catalog/movie/x.json", startTime: 5, duration: 12000, initiatorType: "fetch", responseStatus: 200 }] });
    assert.deepEqual(queue().map(e => e.text), ["Operation still waiting | catalog request | elapsed 12000 ms"]);
  });

  test("a title the catalog doesn't have is an answer, not a failed request", () => {
    let seen;
    function PerformanceObserver(fn) { seen = fn; }
    PerformanceObserver.prototype.observe = () => {};
    const { queue, advance, tick } = client({ PerformanceObserver });
    const catalog = "https://vera-catalog.vera-sync.workers.dev";
    const asked = (url, responseStatus) => ({ entryType: "resource", name: url, startTime: 5, duration: 40, initiatorType: "fetch", responseStatus });
    seen({ getEntries: () => [asked(catalog + "/v1/title/tt1", 404), asked(catalog + "/v1/neighbors/movie:550?limit=18", 404),
      asked(catalog + "/v1/franchise/tt1", 404), asked(catalog + "/v1/title/tt1", 503), asked(catalog + "/v1/moods/x", 404),
      asked("https://api.tvmaze.com/v1/title/tt1", 404)] });
    advance(3600000);
    tick();
    const op = queue()[0].details.ops[0];
    assert.equal(op.samples, 6);
    assert.equal(op.failures, 3);
    assert.deepEqual(op.why.map(w => `${w.site} ${w.cause} ${w.count}`).sort(), ["TVmaze 404 1", "Vera Catalog 404 1", "Vera Catalog 503 1"]);
  });

  test("no more reasons than failures", () => {
    const ops = plain(rules.veraLogDetails({ ops: [{ operation: "web request", samples: 2, totalMs: 1, longestMs: 1, failures: 2,
      why: [{ site: "metahub", cause: "404", count: 10 }, { site: "TMDB", cause: "500", count: 1 }] }] }).ops);
    assert.deepEqual(ops[0].why, [{ site: "metahub", cause: "404", count: 2 }]);
  });

  test("the reader leaves summaries out unless asked for", () => {
    assert.match(queryFor(["--all"], 86400100, {}), /NOT \(kind = 'timing' AND text LIKE 'Operation timing%'\)/);
    assert.doesNotMatch(queryFor(["--all", "--kind", "timing"], 86400100, {}), /NOT \(/);
  });
});

test("the engine times a title's streams: first answer, all answered, called off by another title", () => {
  const engine = read("tv/app/src/main/assets/dxbi-engine.js");
  const code = engine.slice(engine.indexOf("  let veraStreams = null;"), engine.indexOf("  const watched = new Set();"));
  const calls = [];
  const window = { veraLog: { startOperation: name => (failure, off) => calls.push(name + (off ? " off" : failure ? " failed" : "")) } };
  const { time, see } = runInNewContext(code + "\n({ time: veraTimeStreams, see: veraReadStreams })",
    { window, loadable: l => (!l ? "None" : l.type) });
  const state = (id, ...groups) => ({ selected: { streamPath: { id } }, streams: groups.map(content => ({ content })) });
  const loading = { type: "Loading" }, some = { type: "Ready", content: [{}] }, none = { type: "Ready", content: [] }, err = { type: "Err" };
  time("tt1");
  see(state("tt0", some));
  see(state("tt1", loading, none));
  assert.deepEqual(calls, []);
  see(state("tt1", loading, some));
  assert.deepEqual(calls, ["first stream"]);
  see(state("tt1", err, some));
  assert.ok(calls.includes("streams ready"));
  calls.length = 0;
  // (every addon failed: a failure; none has streams for it: nothing to time)
  time("tt4");
  see(state("tt4", err, { type: "Err", content: { type: "Env" } }));
  assert.deepEqual(calls, ["first stream off", "streams ready failed"]);
  calls.length = 0;
  time("tt5");
  see(state("tt5", { type: "Err", content: { type: "EmptyContent" } }));
  time("tt6");
  see(state("tt6"));
  assert.deepEqual(calls, ["first stream off", "streams ready", "first stream off", "streams ready off"]);
  calls.length = 0;
  time("tt2");
  time(null);
  assert.deepEqual(calls, ["first stream off", "streams ready off"]);
  window.veraLog = undefined;
  time("tt3");
  see(state("tt3", some));
});
