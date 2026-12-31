// Settings that follow the account (vera/patch.mjs section 17), on Vera's sync service (tools/profile-sync
// after the patch) with its SQLite stand-in. Each device runs the plugin's own code: its defaults and
// normalise, settingsSaved, and the sync (SYNCED, sharedSettings, syncMerge, cloudSync).
//   VERA_BUILD=<dx.bi checkout after vera/patch.mjs> node --test "vera/test/*.test.mjs"
// Skipped without VERA_BUILD, or when the build skipped section 17 (a WARNING in vera-report.txt).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import { syncEnv } from "../sync-env.mjs";
import { createScaledClock, repoRoot as _veraRepoRoot } from "../repo.mjs";
import { stremioSwift as readStremioSwift } from "../ios.mjs";
import { veraDiaryContract as C } from "../../stats/contract.js";
import { createVeraStats } from "../../stats/api.js";
import { diaryHost, dump } from "../stats/diary-host.mjs";

const plain = (x) => JSON.parse(JSON.stringify(x));
const tick = () => new Promise((r) => setImmediate(r));

const root = (process.env.VERA_BUILD || _veraRepoRoot) ? resolve((process.env.VERA_BUILD || _veraRepoRoot)) : null;
const source = root && existsSync(join(root, "dxbi.plugin.js")) ? readFileSync(join(root, "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n") : "";
const skip = !root ? "VERA_BUILD not set" : !source.includes("// Vera: the newest choice of each setting wins") ? "this build has no Vera settings sync (see vera-report.txt)" : false;
function nativeBridges() {
  const read = name => root && existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8") : "";
  const android = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/Stremio.kt");
  const ios = root && existsSync(join(root, "ios/Dxbi/Engine/Stremio.swift")) ? readStremioSwift(root) : "";
  const androidMs = android.includes("suspend fun veraCall")
    ? Number((android.match(/"phone\.veraSyncVault"\s*->\s*([\d_]+)/)?.[1] || android.match(/method == "phone\.veraSyncVault"\) ([\d_]+) else 20_000/)?.[1] || "20000").replaceAll("_", ""))
    : 0;
  const iosMs = ios.includes("func veraSyncVault") ? Number(ios.match(/func veraSyncVault[^\n]+timeout: (\d+)/)?.[1] || "20") * 1000 : 0;
  return { android, androidMs, deadlines: [androidMs, iosMs].filter(ms => ms > 0) };
}

const part = (from, to) => {
  const a = source.indexOf(from), b = source.indexOf(to, a);
  assert.ok(a > 0 && b > a, `dx.bi changed its plugin: ${from.trim()} not found`);
  return source.slice(a, b);
};

function device(name, { settings = {}, inTv = false, account = "u1", clock = null, vaultKeys = null, veraStats = null }, service, log) {
  const data = {};
  const file = { ...settings }; // where the app keeps the plugin's settings (what API.saveSetting writes)
  const local = new Map();
  if (vaultKeys) {
    for (const [id, key] of Object.entries(vaultKeys)) local.set("vera.syncRecovery:" + id, key);
  }
  const signIn = (id) => local.set("profile", JSON.stringify({ auth: { key: `key-${id}`, user: { _id: id } } }));
  signIn(account);
  const timers = [];
  const noop = { apply() {}, load() {}, reset() {}, switched() {}, render() {}, ensure() {}, el: null };
  const hooks = {};
  const problems = [];
  const fetch = async (url, init) => {
    // (as the browser does: the page is on https://web.stremio.com, and the live Worker, from before
    // protocol 2, lets only these headers across; any other header blocks the sync before it is sent)
    const other = Object.keys(init.headers || {}).filter((h) => !["content-type", "authorization"].includes(h.toLowerCase()));
    if (other.length) throw new TypeError(`Failed to fetch (the live sync Worker doesn't allow ${other.join(", ")})`);
    const { entries, diary } = JSON.parse(init.body);
    log.push({ device: name, keys: entries.map((e) => e.k), ...(diary && { diary }) });
    return service.fetch(new Request("https://sync.example/sync", { method: "POST", headers: { ...init.headers, Origin: "https://web.stremio.com" }, body: init.body, ...(init.signal ? { signal: init.signal } : {}) }), service.env);
  };
  const ctx = {
    __VERA_SYNC_ENDPOINT__: "https://sync.example.test/sync",
    IN_TV: inTv,
    hooks,
    veraLog: { add: (kind, code, details) => problems.push({ kind, code, status: details?.errorCode }) },
    file,
    // the plugin's store: set() tells the sync, as the real one does
    store: { data, put(k, e) { data[k] = e; }, markReset(at) { data["vera.accountCleared"] = { t: at, v: at }; }, saveLocal() {}, get: (k, f) => (data[k] && data[k].v !== undefined ? data[k].v : f), set(k, v) { data[k] = { t: Date.now(), v }; hooks.changed(k); } },
    viewers: { list: () => ({ list: [{ id: "main", name: "Me" }], current: "main" }), current: () => ({ id: "main" }) },
    viewerLibrary: noop, whoIsWatching: noop, stats: noop, restrict: noop, hero: noop, builtInTheme: noop,
    subtitlesStart: { apply: async () => {} },
    applyAccent() {}, applySubtitleStyle() {}, persistSettings() {}, scheduleSync() {}, log() {},
    localStorage: { getItem: (k) => (local.has(k) ? local.get(k) : null), setItem: (k, v) => local.set(k, String(v)), removeItem: (k) => local.delete(k), key: (i) => [...local.keys()][i] ?? null, get length() { return local.size; } },
    fetch, AbortSignal: clock ? clock.AbortSignal : AbortSignal, Response, Request, JSON, Object, Array, Map, Set, Date: clock ? clock.Date : Date, Number, String, Math, Promise, RegExp,
    TextEncoder, TextDecoder, Uint8Array, atob, btoa, crypto: globalThis.crypto, ...(veraStats && { veraStats }),
    setTimeout: (fn, ms) => (timers.push({ fn, ms }), timers.length), clearTimeout() {},
  };
  const code = `
${part("  const DEFAULTS = {", "  const SCHEMA = [")}
const settings = { ...DEFAULTS };
${part("  function borrowedKeys()", "  // Slower TV boxes:")}
${part("  function normalise(raw) {", "  async function loadSettings() {")}
${part("  function settingsSaved(all) {", "  function persistSettings() {")}
// the TV's and phone's app: a save writes the file, then reports the whole file back at once
const API = {
  saveSetting: async (k, v) => { if (file.__failSaves) throw new Error("disk full"); if (hooks.beforeSave) await hooks.beforeSave(k); file[k] = v; settingsSaved({ ...file }); },
  getSetting: async (k) => { if (hooks.beforeRead) await hooks.beforeRead(k); return Object.prototype.hasOwnProperty.call(file, k) ? file[k] : null; },
};
${part("  const SYNC_ENDPOINT", "  const cloudSync = {")}
${part("  const cloudSync = {", "\n  // ---------------------------------------------------------------------------\n  // Viewers")}
${part("  const veraShare = {", "/* VERA:END vera/sync/share.js */")}
Object.assign(settings, normalise(file));
({ settings, apiKey, keySharedBy, sharedSettings, cloudSync, settingsSaved, veraShare, vault: veraVault, configureVault: veraSyncVault })`;
  const dev = vm.runInNewContext(code, ctx);
  hooks.changed = (k) => dev.cloudSync.changed(k);
  // the moment after synced settings are saved (sharedSettings.apply waits 1 s for the app's reports)
  dev.settle = async () => {
    for (let i = 0; i < 5; i++) {
      await tick();
      const due = timers.filter((t) => t.ms === 1000);
      timers.length = 0;
      for (const t of due) t.fn();
    }
  };
  dev.sync = async () => { await dev.cloudSync.run(); await dev.settle(); };
  dev.data = data;
  dev.file = file;
  dev.hooks = hooks;
  dev.local = local;
  dev.problems = problems;
  // a change in the settings screen: the app saves it and reports the settings back
  dev.choose = async (k, v) => { file[k] = v; dev.settingsSaved({ ...file }); await dev.settle(); };
  dev.signIn = signIn;
  dev.signOut = () => local.delete("profile");
  dev.delays = () => timers.map(t => t.ms);
  return dev;
}

// The sync service and each account's Stremio session (key-<id> belongs to <id>)
async function accounts(run) {
  const { default: worker } = await import(pathToFileURL(join(root, "tools/profile-sync/worker.js")));
  const { d1 } = await import(pathToFileURL(join(root, "tools/profile-sync/d1-sqlite.mjs")));
  const db = d1();
  const service = { fetch: (req, env) => worker.fetch(req, env), env: syncEnv(db) };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url) !== "https://api.strem.io/api/getUser") throw new Error(`the test reached the network: ${url}`);
    const id = JSON.parse(init.body).authKey.replace(/^key-/, "");
    return new Response(JSON.stringify({ result: { _id: id } }));
  };
  try {
    await run(service, db, []);
  } finally {
    globalThis.fetch = realFetch;
  }
}
const settle = async (devices, rounds = 4) => {
  for (let i = 0; i < rounds; i++) for (const d of devices) await d.sync();
};

describe("Settings follow the account (patch section 17)", { skip }, () => {
  test("borrowed credentials never sync and clear on account switch or sign-out", () => accounts(async (service, db, log) => {
    const borrowed = JSON.stringify({ account: "u1", tmdbKey: { v: "borrowed-tmdb", from: "Alex", owner: "alex" } });
    for (const signOut of [false, true]) {
      const pc = device("pc", { settings: { veraBorrowedKey: borrowed } }, service, log);
      pc.sharedSettings.start();
      assert.equal(pc.apiKey("tmdbKey"), "borrowed-tmdb");
      assert.equal(pc.keySharedBy("tmdbKey"), "Alex");
      await pc.choose("tmdbKey", " own-tmdb ");
      assert.equal(pc.apiKey("tmdbKey"), "own-tmdb");
      assert.equal(pc.keySharedBy("tmdbKey"), "");
      assert.equal(pc.sharedSettings.keys().includes("veraBorrowedKey"), false);
      assert.equal(JSON.stringify(pc.data.settings).includes("borrowed-tmdb"), false);
      await pc.choose("tmdbKey", "");
      if (signOut) pc.cloudSync.onSignOut();
      else {
        pc.signIn("u2");
        assert.equal(pc.apiKey("tmdbKey"), "", "even before reconciliation, mismatched borrowed keys cannot be used");
        pc.cloudSync.reconcileAccount();
      }
      await pc.settle();
      assert.equal(pc.settings.veraBorrowedKey, "");
      assert.equal(pc.file.veraBorrowedKey, "");
    }
  }));

  test("legacy borrowed keys clear cleanly and account switch wipes Share v2 local storage", () => accounts(async (service, db, log) => {
    const borrowed = JSON.stringify({ account: "u1", tmdbKey: { v: "borrowed-tmdb", from: "Alex", owner: "alex" } });
    const pc = device("pc", { settings: { profileSync: false, veraBorrowedKey: borrowed } }, service, log);
    pc.sharedSettings.start();
    pc.local.set("vera.shareKeys:u1", '{"out":{"sam:1":"secret"}}');
    pc.local.set("vera.shareOptions:u1", '{"home":true}');
    pc.local.set("vera.sharePending:u1", '{"code":"ABCD2345"}');
    await pc.veraShare.clearLegacyBorrowedKeys();
    assert.equal(pc.settings.veraBorrowedKey, "");
    assert.equal(pc.file.veraBorrowedKey, "");
    assert.equal(pc.apiKey("tmdbKey"), "");
    pc.signIn("u2");
    pc.cloudSync.reconcileAccount();
    await pc.settle();
    assert.equal(pc.local.has("vera.shareKeys:u1"), false, "account switch wipes Share v2 link keys");
    assert.equal(pc.local.has("vera.shareOptions:u1"), false, "account switch wipes Share v2 options");
    assert.equal(pc.local.has("vera.sharePending:u1"), false, "account switch wipes Share v2 pending invites");
  }));

  test("a settings edit during an in-flight sync keeps its fast follow-up schedule", () => accounts(async (service, db, log) => {
    let gate = Promise.resolve(), release;
    const held = { fetch: async (req, env) => { const response = await service.fetch(req, env); await gate; return response; }, env: service.env };
    const pc = device("pc", {}, held, log);
    pc.sharedSettings.start(); await settle([pc], 2);
    pc.cloudSync.others = () => "known"; // (an account's only device waits a minute: sync-pace.test.mjs)
    gate = new Promise(resolve => { release = resolve; });
    const inFlight = pc.cloudSync.run();
    await tick();
    await pc.choose("forYou", false);
    pc.cloudSync.changed("settings");
    assert.ok(Math.abs(pc.delays().at(-1) - 2000) < 200);
    release(); await inFlight;
    assert.ok(pc.cloudSync.dirty.has("settings"));
    assert.ok(Math.abs(pc.delays().at(-1) - 2000) < 200);
  }));
  test("native recovery setup completes on a slow successful connection before the actual bridge deadline", { timeout: 95000, skip: !nativeBridges().deadlines.length && "mobile patches not applied to this build" }, () => accounts(async (service, db, log) => {
    const clock = createScaledClock(20);
    let delay = 0, requests = 0;
    const slow = { fetch: async (req, env) => {
      const response = await service.fetch(req, env);
      if (delay) { requests++; await clock.sleep(delay, req.signal); }
      return response;
    }, env: service.env };
    const pc = device("pc", { settings: { tmdbKey: "slow-setup-key" }, clock }, slow, log);
    pc.sharedSettings.start(); await settle([pc], 2);
    const { android, androidMs, deadlines } = nativeBridges();
    if (androidMs) assert.match(android, /engine\.call\(op, args, timeoutMs\)/);
    delay = 6000;
    const started = clock.now(), setup = pc.configureVault("save", pc.vault.generate(), "u1");
    let timer;
    try {
      const result = await Promise.race([setup, new Promise((_, reject) => { timer = clock.setTimeout(() => reject(new Error("native bridge deadline expired")), Math.min(...deadlines)); })]);
      assert.equal(result.saved, true); assert.equal(requests, 4); assert.ok(clock.now() - started >= 20000);
    } finally { clock.clearTimeout(timer); await setup; }
  }));
  test("settings schedule quickly while frequent progress updates retain the slower debounce", () => accounts(async (service, db, log) => {
    const pc = device("pc", {}, service, log);
    pc.sharedSettings.start(); await settle([pc], 2);
    // Counted down from the change, so a slow computer may be a few ms into it.
    const waits = (ms, why) => { const got = pc.delays().at(-1); assert.ok(got <= ms && got > ms - 1000, `${why || "wait"}: ${got}, not ${ms}`); };
    pc.cloudSync.changed("settings"); waits(60000, "an account's only device");
    pc.cloudSync.dirty.clear();
    pc.cloudSync.others = () => "known";
    pc.cloudSync.changed("settings"); waits(2000);
    pc.cloudSync.changed("progress:main"); waits(2000);
    await pc.sync();
    pc.cloudSync.changed("progress:main"); waits(20000);
  }));
  test("server Retry-After controls retry without dropping unsent settings", () => accounts(async (service, db, log) => {
    const throttled = { env: service.env, fetch: async () => new Response('{"error":"limited"}', { status: 429, headers: { "Retry-After": "60" } }) };
    const pc = device("pc", { settings: { tmdbKey: "not-lost" } }, throttled, log);
    pc.sharedSettings.start(); const start = Date.now(); await pc.sync();
    assert.ok(pc.cloudSync.retryAt >= start + 60000 && pc.cloudSync.retryAt <= Date.now() + 60000);
    assert.ok(pc.cloudSync.dirty.has("settings"));
    assert.deepEqual(pc.problems, [{ kind: "sync", code: "http", status: 429 }]);
  }));
  test("a sync transport failure records a diagnostic and keeps its retry schedule", () => accounts(async (service, db, log) => {
    const offline = { env: service.env, fetch: async () => { throw new TypeError("Network went away"); } };
    const pc = device("pc", { settings: { tmdbKey: "not-lost" } }, offline, log);
    pc.sharedSettings.start();
    await pc.sync();
    assert.deepEqual(pc.problems, [{ kind: "sync", code: "offline", status: undefined }]);
    assert.equal(pc.cloudSync.failures, 1);
    assert.ok(pc.cloudSync.retryAt > Date.now());
    assert.ok(pc.cloudSync.dirty.has("settings"));
  }));
  test("encrypted API keys cross computer, phone and TV only with the recovery key", () => accounts(async (service, db, log) => {
    const pc = device("pc", { settings: { tmdbKey: "PRIVATE-TMDB", mdblistKey: "PRIVATE-MDB" } }, service, log);
    pc.sharedSettings.start(); await settle([pc], 2);
    const key = pc.vault.generate();
    assert.equal((await pc.configureVault("save", key, "u1")).saved, true);
    const wire = JSON.stringify(db.dump());
    assert.ok(!wire.includes("PRIVATE-TMDB") && !wire.includes("PRIVATE-MDB") && !wire.includes(key));
    for (const name of ["phone", "tv"]) {
      const fresh = device(name, { inTv: name === "tv" }, service, log);
      fresh.sharedSettings.start();
      await fresh.sync(); assert.notEqual(fresh.settings.tmdbKey, "PRIVATE-TMDB");
      const wrong = await fresh.configureVault("save", fresh.vault.generate(), "u1"); assert.ok(wrong.error);
      assert.equal(fresh.vault.current("u1"), "");
      assert.equal((await fresh.configureVault("save", key, "u1")).saved, true);
      await settle([fresh], 2);
      assert.equal(fresh.settings.tmdbKey, "PRIVATE-TMDB"); assert.equal(fresh.settings.mdblistKey, "PRIVATE-MDB");
    }
    const before = db.dump();
    const legacy = await service.fetch(new Request("https://sync.example/sync", { method: "POST", headers: { Authorization: "Stremio key-u1" }, body: JSON.stringify({ entries: [{ k: "settings", t: Date.now(), v: { tmdbKey: { v: "plaintext", at: Date.now() } } }] }) }), service.env);
    assert.equal(legacy.status, 426); assert.deepEqual(db.dump(), before);
  }));
  test("a recovery dialog opened under one account cannot configure a different account", () => accounts(async (service, db, log) => {
    const pc = device("pc", {}, service, log);
    const opened = await pc.configureVault("show"); assert.equal(opened.account, "u1");
    const generated = await pc.configureVault("generate", "", opened.account);
    pc.signIn("u2");
    assert.ok((await pc.configureVault("save", generated.key, opened.account)).error);
    assert.equal(pc.vault.current("u2"), ""); assert.equal(db.dump().length, 0);
  }));
  test("a key and Dim set on the computer reach a new phone and TV; device settings stay put; changes meet", async () => {
    const { default: worker } = await import(pathToFileURL(join(root, "tools/profile-sync/worker.js")));
    const { d1 } = await import(pathToFileURL(join(root, "tools/profile-sync/d1-sqlite.mjs")));
    const service = { fetch: (req, env) => worker.fetch(req, env), env: syncEnv(d1()) };
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (String(url) === "https://api.strem.io/api/getUser") return new Response(JSON.stringify({ result: { _id: "u1", email: "u1@example.com" } }));
      throw new Error(`the test reached the network: ${url}`);
    };
    const log = [];
    try {
      const vaultKey = "A".repeat(43);
      const vaultKeys = { u1: vaultKey };
      // the computer: a TMDB key (synced encrypted via vault), Dim watched, and its own player choice
      const pc = device("pc", { settings: { tmdbKey: "TMDB-PC", watchedTitles: "dim", externalPlayer: false, liteMode: "off" }, vaultKeys }, service, log);
      pc.sharedSettings.start();
      assert.equal(pc.data.settings.v.tmdbKey.v, "TMDB-PC");
      assert.equal(pc.data.settings.v.tmdbKey.at, 1, "set before the first look: counts for little");
      assert.equal(pc.data.settings.v.forYou.at, 0, "left at its default: counts for nothing");
      assert.ok(!("externalPlayer" in pc.data.settings.v), "the player choice isn't shared");
      await pc.sync(); // first exchange: receives only
      await pc.sync(); // then sends
      assert.ok(log.at(-1).keys.includes("settings"), "the computer sent its settings");

      // the phone: the sync answers before its settings are loaded (a TMDB box left empty)
      const phone = device("phone", { settings: { externalPlayer: true }, vaultKeys }, service, log);
      await phone.sync();
      assert.equal(phone.settings.tmdbKey, "", "not taken before the phone's own settings are loaded");
      phone.sharedSettings.start();
      await phone.settle();
      assert.equal(phone.settings.tmdbKey, "TMDB-PC", "the phone has the computer's TMDB key");
      assert.equal(phone.settings.watchedTitles, "dim", "and Dim watched");
      assert.equal(phone.file.tmdbKey, "TMDB-PC", "saved where the app keeps its settings");
      assert.equal(phone.settings.externalPlayer, true, "its own player choice stays");
      assert.ok(!("externalPlayer" in phone.file) || phone.file.externalPlayer === true);
      assert.equal(phone.cloudSync.dirty.size, 0, "nothing to send back: the phone took the account's settings");

      // the TV: its settings load first, then its first exchange
      const tv = device("tv", { settings: { liteMode: "on" }, inTv: true, vaultKeys }, service, log);
      tv.sharedSettings.start();
      await tv.sync();
      await tv.sync();
      assert.equal(tv.settings.tmdbKey, "TMDB-PC", "the TV has the key too");
      assert.equal(tv.settings.trailers, false, "and keeps the TV's own default for trailers");
      assert.equal(tv.settings.liteMode, "on", "and its Lite mode");
      assert.equal(pc.settings.liteMode, "off");

      // a choice made on the phone reaches the computer
      await phone.choose("watchedTitles", "hide");
      assert.ok(phone.data.settings.v.watchedTitles.at > 1, "a change made here gets this moment");
      await phone.sync();
      await pc.sync();
      assert.equal(pc.settings.watchedTitles, "hide", "the computer took the phone's choice");
      assert.equal(pc.file.watchedTitles, "hide");
      assert.equal(pc.settings.externalPlayer, false, "and kept its own player choice");

      // two changes at once, one on each: both stay
      await pc.choose("tmdbKey", "TMDB-NEW");
      await phone.choose("forYou", false);
      // (whichever copy the service keeps, the other device merges it with its own and sends that: a
      // round or two, depending on whether the two changes came in the same millisecond)
      for (let round = 0; round < 4; round++) {
        const from = log.length;
        for (const d of [pc, phone, tv]) await d.sync();
        // settled: a round where nothing went out and nothing waits to
        if (log.slice(from).every((l) => l.keys.length === 0) && [pc, phone, tv].every((d) => d.cloudSync.dirty.size === 0)) break;
      }
      for (const d of [pc, phone, tv]) {
        assert.equal(d.settings.tmdbKey, "TMDB-NEW", "every device has the new key");
        assert.equal(d.settings.forYou, false, "and the phone's change");
        assert.equal(d.settings.watchedTitles, "hide");
      }
      assert.deepEqual(plain(pc.data.settings.v), plain(phone.data.settings.v), "the computer and phone agree");

      // settled: nothing goes back and forth
      const before = log.length;
      await pc.sync();
      await phone.sync();
      assert.deepEqual(log.slice(before).map((l) => l.keys), [[], []], "no more to send");

      // a change made on the phone while it's saving settings that just came in: both stay
      await pc.choose("airingRow", false);
      await pc.sync();
      await phone.cloudSync.run();
      assert.equal(phone.sharedSettings.applying, true, "the phone is saving the computer's change");
      phone.file.librarySort = false; // the settings screen saves it; its report comes while saving
      phone.settingsSaved({ ...phone.file });
      await phone.settle();
      assert.equal(phone.settings.airingRow, false, "the computer's change is in");
      assert.equal(phone.settings.librarySort, false, "and the phone's own change isn't lost");
      assert.ok(phone.data.settings.v.librarySort.at > 1, "it counts as made on the phone");
      for (let round = 0; round < 4; round++) {
        const from = log.length;
        for (const d of [pc, phone]) await d.sync();
        if (log.slice(from).every((l) => l.keys.length === 0) && [pc, phone].every((d) => d.cloudSync.dirty.size === 0)) break;
      }
      assert.equal(pc.settings.librarySort, false, "the computer has the phone's change");

      // a TV that can't save what came: it keeps what it has, sends nothing back, and doesn't keep trying
      tv.file.__failSaves = true;
      await pc.choose("reviews", false);
      await pc.sync();
      await tv.sync();
      assert.equal(tv.settings.reviews, true, "not saved: the TV shows what it really has");
      assert.equal(tv.sharedSettings.failed, true);
      const tvFrom = log.length;
      await tv.sync();
      assert.deepEqual(log.slice(tvFrom).map((l) => l.keys), [[]], "nothing sent back as if the TV had changed it");
      assert.equal(pc.settings.reviews, false, "the computer's choice stands");
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("another account on a device: the last account's key stays out of it, and comes back with it", () => accounts(async (service, db, log) => {
    const vaultKeys = { u1: "A".repeat(43), u2: "B".repeat(42) + "A" };
    const pc = device("pc", { settings: { tmdbKey: "SECRET-A" }, vaultKeys }, service, log);
    pc.sharedSettings.start();
    await settle([pc], 2);
    assert.ok(db.dump().some((r) => r.account === "u1" && r.k === "settings" && r.v.includes('"enc":1')), "account A has its encrypted key");
    assert.ok(!db.dump().some((r) => r.v.includes("SECRET-A")), "plaintext API key never stored in D1");

    // signed in to account B, then a setting of the device's own changes (which looks at the settings again)
    pc.signIn("u2");
    await pc.choose("liteMode", "on");
    await settle([pc], 3);
    assert.equal(pc.settings.tmdbKey, "", "the device took account B's settings (none: the defaults)");
    assert.equal(pc.file.tmdbKey, "", "and saved them");
    assert.ok(!db.dump().some((r) => r.account === "u2" && r.v.includes("SECRET-A")), "account B never got A's key");
    const fresh = device("fresh", { account: "u2", vaultKeys }, service, log);
    fresh.sharedSettings.start();
    await settle([fresh], 2);
    assert.equal(fresh.settings.tmdbKey, "", "a new device on B has no key");

    // a key chosen under B stays B's
    await pc.choose("tmdbKey", "KEY-B");
    await settle([pc, fresh], 3);
    assert.equal(fresh.settings.tmdbKey, "KEY-B");

    // back to account A: switching to B wiped A's recovery key; after re-entering A's recovery key, A's key returns
    assert.equal(pc.local.has("vera.syncRecovery:u1"), false, "account A's recovery key wiped on account switch");
    pc.signIn("u1");
    pc.local.set("vera.syncRecovery:u1", vaultKeys.u1);
    await settle([pc], 3);
    assert.equal(pc.settings.tmdbKey, "SECRET-A", "account A's key came back from the sync service");
    assert.ok(!db.dump().some((r) => r.account === "u1" && r.v.includes("KEY-B")), "account A never got B's key");
  }));

  test("a device that's behind can't put back a setting another device changed", () => accounts(async (service, db, log) => {
    const vaultKeys = { u1: "A".repeat(43) };
    const pc = device("pc", { settings: { tmdbKey: "ORIGINAL" }, vaultKeys }, service, log);
    pc.sharedSettings.start();
    await settle([pc], 2);
    const phone = device("phone", { vaultKeys }, service, log);
    phone.sharedSettings.start();
    await settle([phone], 2);
    assert.equal(phone.settings.tmdbKey, "ORIGINAL");

    // the computer changes the key, sends it, and is closed for good
    await pc.choose("tmdbKey", "NEW");
    await pc.sync();
    // the phone, which hasn't heard, changes another setting and sends its whole copy
    await phone.choose("forYou", false);
    await phone.sync();
    assert.equal(phone.settings.tmdbKey, "NEW", "the phone got the new key back in the same exchange");
    assert.equal(phone.settings.forYou, false, "and kept its own change");

    const fresh = device("fresh", { vaultKeys }, service, log);
    fresh.sharedSettings.start();
    await settle([fresh], 2);
    assert.equal(fresh.settings.tmdbKey, "NEW", "a new device gets the computer's key, not the phone's old one");
    assert.equal(fresh.settings.forYou, false, "and the phone's change");

    // settled: the phone has nothing more to send
    await phone.sync();
    const from = log.length;
    await phone.sync();
    assert.deepEqual(log.slice(from).map((l) => l.keys), [[]]);
  }));

  test("a save for the last account still under way when another signs in doesn't take that account's key along", () => accounts(async (service, db, log) => {
    const vaultKeys = { u1: "A".repeat(43), u2: "B".repeat(42) + "A" };
    const pc = device("pc", { settings: { tmdbKey: "SECRET-A" }, vaultKeys }, service, log);
    pc.sharedSettings.start();
    await settle([pc], 2);
    const other = device("other", { vaultKeys }, service, log);
    other.sharedSettings.start();
    await settle([other], 2);
    await other.choose("tmdbKey", "SECRET-A-NEW");
    await other.sync();
    // the computer receives the new key and starts saving it (its save is reported a moment later)
    await pc.cloudSync.run();
    assert.equal(pc.sharedSettings.applying, true);
    // account B signs in meanwhile, and the computer's next exchange is with it
    pc.signIn("u2");
    await pc.cloudSync.run();
    await pc.settle();
    await settle([pc], 3);
    assert.ok(!db.dump().some((r) => r.account === "u2" && r.v.includes("SECRET-A")), "account B never got either of A's keys");
    assert.equal(pc.settings.tmdbKey, "", "the device has B's settings (the defaults)");
  }));

  test("a key typed under the new account before the device's next exchange is kept, and is that account's", () => accounts(async (service, db, log) => {
    const vaultKeys = { u1: "A".repeat(43), u2: "B".repeat(42) + "A" };
    const pc = device("pc", { settings: { tmdbKey: "SECRET-A" }, vaultKeys }, service, log);
    pc.sharedSettings.start();
    await settle([pc], 2);
    pc.signIn("u2");
    await pc.choose("tmdbKey", "NEW-B");
    await settle([pc], 3);
    assert.equal(pc.settings.tmdbKey, "NEW-B", "the device keeps the key typed under B");
    assert.ok(db.dump().some((r) => r.account === "u2" && r.k === "settings" && r.v.includes('"enc":1')), "B has it encrypted");
    assert.ok(!db.dump().some((r) => r.account === "u2" && r.v.includes("SECRET-A")), "and not A's");
    assert.ok(!db.dump().some((r) => r.account === "u1" && r.v.includes("NEW-B")), "A doesn't get B's");
    const fresh = device("fresh", { account: "u2", vaultKeys }, service, log);
    fresh.sharedSettings.start();
    await settle([fresh], 2);
    assert.equal(fresh.settings.tmdbKey, "NEW-B");
  }));

  test("an answer for the last account arriving after another signed in is left out", () => accounts(async (service, db, log) => {
    let gate = Promise.resolve();
    const vaultKeys = { u1: "A".repeat(43), u2: "B".repeat(42) + "A" };
    const held = { fetch: async (req, env) => { const res = await service.fetch(req, env); await gate; return res; }, env: service.env };
    const pc = device("pc", { settings: { tmdbKey: "SECRET-A" }, vaultKeys }, held, log);
    pc.sharedSettings.start();
    await settle([pc], 2);
    const other = device("other", { vaultKeys }, service, log);
    other.sharedSettings.start();
    await settle([other], 2);
    await other.choose("tmdbKey", "SECRET-A-NEW");
    await other.sync();
    // the computer asks account A; its answer (with A's new key) is held up
    let release;
    gate = new Promise((ok) => (release = ok));
    const asking = pc.cloudSync.run();
    // account B signs in, and a setting of the device's own changes meanwhile
    pc.signIn("u2");
    await pc.choose("liteMode", "on");
    release();
    await asking;
    await pc.settle();
    await settle([pc], 3);
    assert.ok(!db.dump().some((r) => r.account === "u2" && r.v.includes("SECRET-A")), "account B never got either of A's keys");
    assert.equal(pc.settings.tmdbKey, "");
  }));

  test("a key typed under the new account while the last account's save is under way is kept", () => accounts(async (service, db, log) => {
    const vaultKeys = { u1: "A".repeat(43), u2: "B".repeat(42) + "A" };
    const pc = device("pc", { settings: { tmdbKey: "SECRET-A" }, vaultKeys }, service, log);
    pc.sharedSettings.start();
    await settle([pc], 2);
    const other = device("other", { vaultKeys }, service, log);
    other.sharedSettings.start();
    await settle([other], 2);
    await other.choose("tmdbKey", "SECRET-A-NEW");
    await other.sync();
    await pc.cloudSync.run();
    assert.equal(pc.sharedSettings.applying, true, "A's new key is being saved");
    // account B signs in and its key is typed before that save is reported (the report is left out)
    pc.signIn("u2");
    pc.file.tmdbKey = "NEW-B";
    pc.settingsSaved({ ...pc.file });
    await pc.cloudSync.run();
    await pc.settle();
    await settle([pc], 3);
    assert.equal(pc.settings.tmdbKey, "NEW-B", "the key typed under B stays");
    const freshB = device("freshB", { account: "u2", vaultKeys }, service, log);
    freshB.sharedSettings.start();
    await settle([freshB], 2);
    assert.equal(freshB.settings.tmdbKey, "NEW-B", "B has it");
    assert.ok(!db.dump().some((r) => r.account === "u2" && r.v.includes("SECRET-A")), "and none of A's");
  }));

  test("stopping a multi-setting save on account switch preserves only the new account's edit", () => accounts(async (service, db, log) => {
    const vaultKeys = { u1: "A".repeat(43), u2: "B".repeat(42) + "A" };
    const pc = device("pc", { settings: { tmdbKey: "A-OLD" }, vaultKeys }, service, log);
    pc.sharedSettings.start();
    await settle([pc], 2);
    let resume;
    const paused = new Promise(resolve => { resume = resolve; });
    pc.hooks.beforeSave = async () => {
      pc.hooks.beforeSave = null;
      await paused;
    };
    pc.data.settings.v.ratings = { v: false, at: Date.now() };
    pc.data.settings.v.tmdbKey = { v: "A-NEW", at: Date.now() };
    const saving = pc.sharedSettings.apply();
    assert.equal(pc.sharedSettings.applying, true);
    pc.signIn("u2");
    pc.cloudSync.claim();
    pc.file.mdblistKey = "B-NEW";
    pc.settingsSaved({ ...pc.file });
    resume();
    assert.equal(await saving, false);
    await settle([pc], 3);
    assert.equal(pc.file.mdblistKey, "B-NEW");
    assert.equal(pc.file.tmdbKey, "");
    const freshB = device("freshB", { account: "u2", vaultKeys }, service, log);
    freshB.sharedSettings.start();
    await settle([freshB], 2);
    assert.equal(freshB.settings.mdblistKey, "B-NEW");
    assert.ok(!db.dump().some(r => r.account === "u2" && /A-OLD|A-NEW/.test(r.v)));
  }));

  test("an interrupted settings read cannot carry a previous account's unsaved key into the new account", () => accounts(async (service, db, log) => {
    const pc = device("pc", { settings: { tmdbKey: "A-OLD" } }, service, log);
    pc.sharedSettings.start();
    await settle([pc], 2);
    let resume;
    const paused = new Promise(resolve => { resume = resolve; });
    pc.hooks.beforeSave = async () => {
      pc.hooks.beforeSave = null;
      await paused;
    };
    pc.data.settings.v.ratings = { v: false, at: Date.now() };
    pc.data.settings.v.tmdbKey = { v: "A-UNSAVED", at: Date.now() };
    const saving = pc.sharedSettings.apply();
    pc.signIn("u2");
    pc.cloudSync.claim();
    pc.hooks.beforeRead = (k) => {
      if (k === "tmdbKey") {
        pc.hooks.beforeRead = null;
        throw new Error("Native read failed");
      }
    };
    resume();
    assert.equal(await saving, false);
    await settle([pc], 3);
    assert.equal(pc.file.tmdbKey, "");
    assert.equal(pc.data.settings.v.tmdbKey.v, "");
    assert.ok(!db.dump().some(r => r.account === "u2" && /A-OLD|A-UNSAVED/.test(r.v)));
  }));

  test("an answer for the last account whose body is still being read when another signs in is left out", () => accounts(async (service, db, log) => {
    let gate = Promise.resolve();
    // (the answer's headers come at once, its body only when let through)
    const held = { fetch: async (req, env) => {
      const res = await service.fetch(req, env);
      const text = await res.text();
      const wait = gate;
      return { ok: res.ok, status: res.status, json: async () => { await wait; return JSON.parse(text); } };
    }, env: service.env };
    const pc = device("pc", { settings: { tmdbKey: "SECRET-A" } }, held, log);
    pc.sharedSettings.start();
    await settle([pc], 2);
    const other = device("other", {}, service, log);
    other.sharedSettings.start();
    await settle([other], 2);
    await other.choose("tmdbKey", "SECRET-A-NEW");
    await other.sync();
    let release;
    gate = new Promise((ok) => (release = ok));
    const asking = pc.cloudSync.run();
    await tick();
    pc.signIn("u2");
    await pc.choose("liteMode", "on");
    release();
    await asking;
    await pc.settle();
    gate = Promise.resolve();
    await settle([pc], 3);
    assert.ok(!db.dump().some((r) => r.account === "u2" && r.v.includes("SECRET-A")), "account B never got either of A's keys");
  }));

  test("settings never set on the device aren't taken for changes made under the new account", () => accounts(async (service, db, log) => {
    const vaultKeys = { u1: "A".repeat(43), u2: "B".repeat(42) + "A" };
    // account B already has an MDBList key, from another device
    const tv = device("tv", { settings: { mdblistKey: "B-MDB" }, account: "u2", vaultKeys }, service, log);
    tv.sharedSettings.start();
    await settle([tv], 2);
    const pc = device("pc", { settings: { tmdbKey: "SECRET-A" }, vaultKeys }, service, log);
    pc.sharedSettings.start();
    await settle([pc], 2);
    const other = device("other", { vaultKeys }, service, log);
    other.sharedSettings.start();
    await settle([other], 2);
    await other.choose("tmdbKey", "SECRET-A-NEW");
    await other.sync();
    await pc.cloudSync.run();
    assert.equal(pc.sharedSettings.applying, true);
    pc.signIn("u2");
    pc.file.tmdbKey = "NEW-B";
    pc.settingsSaved({ ...pc.file });
    await pc.cloudSync.run();
    await pc.settle();
    await settle([pc, tv], 3);
    assert.equal(tv.settings.mdblistKey, "B-MDB", "B's MDBList key stays");
    assert.equal(pc.settings.mdblistKey, "B-MDB", "and the computer takes it");
    assert.equal(tv.settings.tmdbKey, "NEW-B", "with the key typed on the computer");
  }));

  test("two devices sending settings at the same moment: the sync service keeps both changes", () => accounts(async (service, db) => {
    // (each read takes a moment, so both requests read the kept settings before either writes)
    const wrap = (st) => ({ bind: (...a) => wrap(st.bind(...a)), all: async () => { const r = await st.all(); await new Promise((ok) => setTimeout(ok, 5)); return r; }, run: () => st.run(), _run: () => st._run() });
    const env = syncEnv({ ...db, prepare: (sql) => wrap(db.prepare(sql)) });
    const send = (t, settings) => service.fetch(new Request("https://sync.example/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Stremio key-u1", Origin: "https://web.stremio.com" },
      body: JSON.stringify({ since: 0, entries: [{ k: "settings", t, v: settings }] }),
    }), env);
    await send(1000, { tmdbKey: { v: "OLD", at: 1 }, forYou: { v: true, at: 0 } });
    const answers = await Promise.all([
      send(2000, { tmdbKey: { v: "NEW", at: 5000 }, forYou: { v: true, at: 0 } }),
      send(3000, { tmdbKey: { v: "OLD", at: 1 }, forYou: { v: false, at: 6000 } }),
    ]);
    assert.deepEqual(answers.map((r) => r.status), [200, 200]);
    const kept = JSON.parse(db.dump().find((r) => r.account === "u1" && r.k === "settings").v);
    assert.equal(kept.tmdbKey.v, "NEW", "the first device's key change stays");
    assert.equal(kept.forYou.v, false, "and the second device's change");
  }));

  test("a key a device already has isn't wiped by the defaults another device sent first", () => accounts(async (service, db, log) => {
    const vaultKeys = { u1: "A".repeat(43) };
    // the TV, with nothing set, is first on the sync service: its defaults go up (counting for nothing), but no API key
    const tv = device("tv", { inTv: true, vaultKeys }, service, log);
    tv.sharedSettings.start();
    await settle([tv], 2);
    const first = JSON.parse(db.dump().find((r) => r.k === "settings").v);
    assert.equal(first.forYou.at, 0);
    assert.ok(!("tmdbKey" in first), "a key never typed isn't sealed and sent");

    // the computer hears from the service before its own settings have loaded, then loads its key
    const pc = device("pc", { settings: { tmdbKey: "PC-KEY" }, vaultKeys }, service, log);
    await pc.sync();
    pc.sharedSettings.start();
    await pc.settle();
    assert.equal(pc.settings.tmdbKey, "PC-KEY", "the computer keeps its key");
    assert.equal(pc.file.tmdbKey, "PC-KEY", "and its saved copy");
    await settle([pc, tv], 2);
    assert.equal(tv.settings.tmdbKey, "PC-KEY", "the TV gets it");
    const fresh = device("fresh", { vaultKeys }, service, log);
    fresh.sharedSettings.start();
    await settle([fresh], 2);
    assert.equal(fresh.settings.tmdbKey, "PC-KEY", "and so does a new device");
  }));

  test("REV 88: account switch wipes local per-viewer keys, stats:main, veraOpenRouterKey, and AI/ForYou caches without syncing them", () => accounts(async (service, db, log) => {
    const vaultKeys = { u1: "A".repeat(43), u2: "B".repeat(42) + "A" };
    const pc = device("pc", { settings: { tmdbKey: "TMDB-A", veraOpenRouterKey: "sk-or-secret-A" }, vaultKeys }, service, log);
    pc.sharedSettings.start();
    await settle([pc], 2);
    // (REV 117: the OpenRouter key follows its account encrypted via vault, and only that account)
    assert.ok(db.dump().some((r) => r.account === "u1" && r.k === "settings" && r.v.includes('"enc":1')), "veraOpenRouterKey goes encrypted to its own account");
    assert.ok(!db.dump().some((r) => r.v.includes("sk-or-secret-A")), "plaintext OpenRouter key never stored");

    // Seed Account A's local per-viewer store keys and localStorage caches
    const oldT = Date.now() - 5000;
    pc.data["stats:main"] = { t: oldT, v: { v: 1, since: oldT, days: { "2026-11-26": 3600 }, hours: {}, titles: {}, genres: {} } };
    pc.data["veraLast:main"] = { t: oldT, v: { tt1: { key: "/player/a" } } };
    pc.data["veraMoods:main"] = { t: oldT, v: { v: 1, custom: [{ id: "m1", name: "A's mood" }], favorites: [], pinnedHome: [] } };
    pc.data["searchFilters:main"] = { t: oldT, v: { type: "series" } };
    pc.data["quickPlay:main"] = { t: oldT, v: { global: { q: 1080 } } };
    pc.data["playback:main"] = { t: oldT, v: { rate: 1.5 } };
    pc.data["tune:main"] = { t: oldT, v: { sub: "en" } };
    pc.data["librarySort:main"] = { t: oldT, v: { order: "name" } };
    for (const k of ["vera.billboardAi", "vera.moodRowCache", "vera.moodRank", "vera.forYouSignals", "vera.aiStatus", "dxbi.forYou", "dxbi.progressSeeded", "dxParty.name", "dxbi.addonBackup", "dxbi.packOffered", "vera.more:movie:tt1", "vera.moreSaved"]) {
      pc.local.set(k, '{"a":1}');
    }

    // Switch to Account B
    pc.signIn("u2");
    await settle([pc], 3);
    assert.equal(pc.settings.tmdbKey, "", "Account A's TMDB key cleared");
    assert.equal(pc.settings.veraOpenRouterKey, "", "Account A's OpenRouter key cleared in memory");
    assert.equal(pc.file.veraOpenRouterKey, "", "Account A's OpenRouter key wiped via API.saveSetting");
    for (const k of ["stats:main", "veraLast:main", "searchFilters:main", "quickPlay:main", "playback:main", "tune:main", "librarySort:main"]) {
      assert.equal(pc.data[k]?.v, undefined, `${k} value cleared on account switch`);
      assert.ok(pc.data[k].t >= oldT, `${k} tombstone timestamp prevents disk resurrection`);
    }
    // (REV 117: a profile's moods sync, and go the way the other synced keys do: cleared, never sent to Account B)
    assert.equal(pc.data["veraMoods:main"]?.v, undefined, "veraMoods:main value cleared on account switch");
    assert.ok(!db.dump().some((r) => r.account === "u2" && r.v.includes("A's mood")), "Account A's moods never reach Account B");
    for (const k of ["vera.billboardAi", "vera.moodRowCache", "vera.moodRank", "vera.forYouSignals", "vera.aiStatus", "dxbi.forYou", "dxbi.progressSeeded", "dxParty.name", "dxbi.addonBackup", "dxbi.packOffered", "vera.more:movie:tt1", "vera.moreSaved"]) {
      assert.equal(pc.local.has(k), false, `${k} cleared on account switch`);
    }
    assert.ok(!db.dump().some((r) => r.account === "u2" && (r.v.includes("sk-or-secret-A") || r.k.startsWith("statsShare:"))), "Account B sync server has zero leaked keys or stats from A");
  }));

  test("REV 117: two apps on one account share the AI settings, the profile's moods (both apps' pins kept, an unpin stays out), its For you list and each app's signals", () => accounts(async (service, db, log) => {
    const vaultKeys = { u1: "A".repeat(43) };
    const app = device("app", { settings: { veraOpenRouterKey: "sk-or-shared", veraAiModel: "google/gemini-2.5-flash-lite" }, vaultKeys }, service, log);
    const beta = device("beta", { vaultKeys }, service, log);
    app.sharedSettings.start();
    beta.sharedSettings.start();
    await settle([app, beta], 3);
    assert.equal(beta.settings.veraOpenRouterKey, "sk-or-shared", "the OpenRouter key reaches the other app");
    assert.equal(beta.settings.veraAiModel, "google/gemini-2.5-flash-lite", "and so does the AI model");

    // Before REV 117 each app kept its own moods: one pinned Cozy, the other its own mood
    const k = "veraMoods:main", old = Date.now() - 60000;
    app.data[k] = { t: old, v: { v: 1, custom: [], favorites: ["cozy"], pinnedHome: [{ id: "cozy", type: null, sort: "popular" }] } };
    beta.data[k] = { t: old + 1000, v: { v: 1, custom: [{ id: "c1", name: "Mine" }], favorites: [], pinnedHome: [{ id: "c1", type: "movie", sort: "popular" }] } };
    app.local.delete("vera.moodsShared:u1");
    beta.local.delete("vera.moodsShared:u1");
    await settle([app, beta], 4);
    const pins = (d) => plain(d.data[k].v.pinnedHome.map((p) => p.id).sort());
    assert.deepEqual(pins(app), ["c1", "cozy"], "both apps' pinned moods are kept (this app)");
    assert.deepEqual(pins(beta), ["c1", "cozy"], "both apps' pinned moods are kept (the other)");
    assert.deepEqual(plain(beta.data[k].v.favorites), ["cozy"]);
    assert.deepEqual(plain(app.data[k].v.custom.map((c) => c.id)), ["c1"], "an own mood reaches the other app");
    assert.equal(app.local.get("vera.moodsShared:u1"), "1", "sent up once");

    // Unpinned in one app (the store keeps the account's copy as the base, as the real one does): out in both
    const before = app.data[k];
    app.data[k] = { t: Date.now(), v: { ...before.v, pinnedHome: before.v.pinnedHome.filter((p) => p.id !== "cozy") }, base: before.base };
    app.cloudSync.changed(k);
    await settle([app, beta], 4);
    assert.deepEqual(pins(app), ["c1"]);
    assert.deepEqual(pins(beta), ["c1"], "an unpinned mood stays out on the other app");

    // The profile's For you list, made once, and one app's signals reach the other
    app.data["forYou:main"] = { t: Date.now(), v: { sig: "main|tt1", profile: null, t: Date.now(), name: "X", list: [{ _id: "tt2", type: "movie", name: "Two", year: "2020" }], fresh: [], vera: 10 } };
    app.cloudSync.changed("forYou:main");
    app.data["forYouSignals:main_abcdefghij"] = { t: Date.now(), v: { sid: null, items: { tt3: ["m", 2, Date.now(), 1, 5000, Date.now(), "Three"] } } };
    app.cloudSync.changed("forYouSignals:main_abcdefghij");
    await settle([app, beta], 3);
    assert.equal(beta.data["forYou:main"]?.v?.list?.[0]?._id, "tt2", "For you's list reaches the other app");
    assert.equal(beta.data["forYouSignals:main_abcdefghij"]?.v?.items?.tt3?.[1], 2, "and the first app's signals, under its own key");
  }));

  test("REV 117: an OpenRouter key an older Vera kept in the account's envelope (it didn't know the field) is no value: dropped, asked for again, and read", () => accounts(async (service, db, log) => {
    const vaultKeys = { u1: "A".repeat(43) };
    const beta = device("beta", { settings: { veraOpenRouterKey: "sk-or-real" }, vaultKeys }, service, log);
    const app = device("app", { settings: { veraOpenRouterKey: "sk-or-local" }, vaultKeys }, service, log);
    beta.sharedSettings.start();
    await settle([beta], 2);
    app.sharedSettings.start();
    await settle([app, beta], 2);
    // what 2.38.515 left: the field in its copy of the account's settings, still sealed
    const s = app.data.settings;
    app.data.settings = { ...s, v: { ...s.v, veraOpenRouterKey: { v: { enc: 1, iv: "AAAAAAAAAAAAAAAA", ciphertext: "A".repeat(30) }, at: s.v.veraOpenRouterKey.at } } };
    await app.sharedSettings.apply();
    await app.settle();
    assert.notEqual(app.settings.veraOpenRouterKey, "[object Object]", "a sealed key is never taken as the key");
    await settle([app], 2);
    assert.equal(app.cloudSync.vaultError || "", "", "sync carries on");
    assert.equal(typeof app.data.settings.v.veraOpenRouterKey.v, "string", "the account's copy came back, readable");
    assert.equal(app.settings.veraOpenRouterKey, "sk-or-real");
  }));

  test("REV 88: account isolation still wipes Account A when profileSync is disabled", () => accounts(async (service, db, log) => {
    const pc = device("pc", { settings: { profileSync: false, tmdbKey: "TMDB-A", veraOpenRouterKey: "sk-or-A" } }, service, log);
    pc.sharedSettings.start();
    pc.cloudSync.reconcileAccount();
    assert.equal(pc.local.get("dxbi.syncAccount"), "u1");
    pc.data["stats:main"] = { t: Date.now(), v: { v: 1, days: { "2026-11-26": 1200 } } };
    pc.local.set("vera.forYouSignals", '{"v":1,"byViewer":{"main":{"tt1":{"seen":3}}}}');

    const sentBefore = log.length;
    pc.signIn("u2");
    pc.cloudSync.seenKey = "key-u1";
    pc.cloudSync.nextLook = 0;
    pc.cloudSync.watch();
    await pc.settle();
    assert.equal(log.length, sentBefore, "profileSync=false never contacts the sync server");
    assert.equal(pc.local.get("dxbi.syncAccount"), "u2");
    assert.equal(pc.settings.tmdbKey, "", "TMDB key wiped despite profileSync=false");
    assert.equal(pc.settings.veraOpenRouterKey, "", "OpenRouter key wiped despite profileSync=false");
    assert.equal(pc.file.veraOpenRouterKey, "", "OpenRouter key persisted blank");
    assert.equal(pc.data["stats:main"]?.v, undefined, "stats:main wiped despite profileSync=false");
    assert.equal(pc.local.has("vera.forYouSignals"), false, "forYouSignals wiped despite profileSync=false");
  }));

  test("REV 88: explicit sign-out wipes local keys/caches without firing on cold-start null, and signing back in restores synced keys", () => accounts(async (service, db, log) => {
    const vaultKeys = { u1: "A".repeat(43) };
    const pc = device("pc", { settings: { tmdbKey: "TMDB-A", veraOpenRouterKey: "sk-or-A" }, vaultKeys }, service, log);
    pc.sharedSettings.start();
    await settle([pc], 2);
    pc.data["stats:main"] = { t: Date.now(), v: { v: 1, days: { "2026-11-26": 900 } } };
    pc.local.set("vera.billboardAi", '{"v":1}');

    // Cold-start guard: watch() seeing auth=null when seenKey was never set must NOT wipe
    pc.cloudSync.seenKey = "";
    pc.cloudSync.nextLook = 0;
    pc.signOut();
    pc.cloudSync.watch();
    assert.equal(pc.settings.tmdbKey, "TMDB-A", "cold-start null does not wipe before a signed-in session was observed");

    // Signed-in -> signed-out transition DOES wipe cleanly
    pc.signIn("u1");
    pc.cloudSync.seenKey = "key-u1";
    pc.cloudSync.nextLook = 0;
    pc.signOut();
    pc.cloudSync.watch();
    await pc.settle();
    assert.equal(pc.settings.tmdbKey, "", "TMDB key wiped on sign-out");
    assert.equal(pc.settings.veraOpenRouterKey, "", "OpenRouter key wiped on sign-out");
    assert.equal(pc.file.veraOpenRouterKey, "", "OpenRouter key saved blank on sign-out");
    assert.equal(pc.data["stats:main"]?.v, undefined, "stats:main wiped on sign-out");
    assert.equal(pc.local.has("vera.billboardAi"), false, "billboard cache wiped on sign-out");
    assert.equal(pc.local.has("dxbi.syncAccount"), false, "syncAccount cleared on sign-out");
    assert.equal(pc.local.has("vera.syncSince:u1"), false, "syncSince cleared on sign-out so re-login pulls fresh");
    assert.equal(pc.local.has("vera.syncRecovery:u1"), false, "syncRecovery cleared on sign-out");

    // Signing back in as Account A restores Account A's synced keys from server once recovery key is re-entered
    pc.signIn("u1");
    pc.local.set("vera.syncRecovery:u1", vaultKeys.u1);
    await settle([pc], 3);
    assert.equal(pc.settings.tmdbKey, "TMDB-A", "re-signing into Account A restores synced TMDB key");

    // Pre-Logout race guard: explicit onSignOut() while localStorage.profile still holds outgoing key
    // must block watch()/reconcileAccount()/run() from re-adopting Account A until profile clears
    pc.cloudSync.onSignOut();
    await pc.settle();
    assert.equal(pc.settings.tmdbKey, "", "pre-Logout onSignOut wipes TMDB key");
    assert.equal(pc.local.has("vera.syncRecovery:u1"), false, "pre-Logout onSignOut clears syncRecovery");
    pc.cloudSync.nextLook = 0;
    pc.cloudSync.watch();
    assert.equal(pc.local.has("dxbi.syncAccount"), false, "watch() ignores outgoing signedOutKey while Logout is in flight");
    await pc.cloudSync.run();
    assert.equal(pc.settings.tmdbKey, "", "run() ignores outgoing signedOutKey while Logout is in flight");
    // Once UserAuthenticated (onSignedIn) fires — even with the same token and without watch() observing null — sync resumes immediately
    pc.local.set("vera.syncRecovery:u1", vaultKeys.u1);
    pc.cloudSync.onSignedIn();
    await settle([pc], 3);
    assert.equal(pc.settings.tmdbKey, "TMDB-A", "onSignedIn() immediately clears signedOutKey and restores synced keys");
  }));

  test("REV 90: syncMerge.viewers deduplicates Stremio Premium profiles by stremioId (both directions + 3-way aliases) and cloudSync rekeys statsShare:<id>_<dev>", () => accounts(async (service, db, log) => {
    const pc = device("pc", {}, service, log);
    const syncedCode = `${part("  const SYNC_ENDPOINT", "  const cloudSync = {")}\nsyncMerge`;
    const mergeHelper = vm.runInNewContext(syncedCode, { JSON, Object, Array, Map, Set, Date, Number, String, Math, RegExp });

    // 1. Renamed Premium profile on device B merges with device A by stremioId (newer name wins, smaller id kept)
    const renamed = plain(mergeHelper.viewers(
      { list: [{ id: "va", name: "Alex", stremioId: "sp1", accent: "blue" }], current: "va" },
      { list: [{ id: "vb", name: "Alexander", stremioId: "sp1" }], current: "vb" },
      true,
    ));
    assert.equal(renamed.value.list.length, 1, "renamed Premium profile merges into one entry");
    assert.equal(renamed.value.list[0].id, "va", "smaller id kept");
    assert.equal(renamed.value.list[0].name, "Alexander", "newer remote name wins");
    assert.equal(renamed.value.list[0].accent, "blue", "VERA_LOOK preserved when newer side omits it");
    assert.equal(renamed.aliases.vb, "va", "alias maps dropped id to kept id");

    // 1b. Reverse direction: local is newer (theirsNewer = false) and has larger id
    const renamedLocalNewer = plain(mergeHelper.viewers(
      { list: [{ id: "vb", name: "Alex Local", stremioId: "sp1" }], current: "vb" },
      { list: [{ id: "va", name: "Alex Old", stremioId: "sp1" }], current: "va" },
      false,
    ));
    assert.equal(renamedLocalNewer.value.list.length, 1);
    assert.equal(renamedLocalNewer.value.list[0].id, "va", "smaller id kept when local is newer");
    assert.equal(renamedLocalNewer.value.list[0].name, "Alex Local", "newer local name wins");
    assert.equal(renamedLocalNewer.aliases.vb, "va");

    // 1c. 3-way merge (byStremio -> byName): aliases are path-compressed so every dropped id points to the surviving id
    const threeWay = plain(mergeHelper.viewers(
      { list: [{ id: "vc", name: "Kids", stremioId: "sp1" }, { id: "va", name: "Kids" }], current: "vc" },
      { list: [{ id: "vb", name: "Kids", stremioId: "sp1" }], current: "vb" },
      true,
    ));
    assert.equal(threeWay.value.list.length, 1, "3-way merge collapses to one viewer");
    assert.equal(threeWay.value.list[0].id, "va", "smallest id survives");
    assert.equal(threeWay.aliases.vc, "va", "vc alias path-compressed directly to va (not deleted vb)");
    assert.equal(threeWay.aliases.vb, "va", "vb alias points to va");
    assert.equal(threeWay.value.current, "va", "current remaps cleanly through path-compressed alias");

    // 2. Two distinct Stremio Premium profiles with the same display name do NOT collide
    const sameName = plain(mergeHelper.viewers(
      { list: [{ id: "v1", name: "Kids", stremioId: "sp-kid-1" }], current: "v1" },
      { list: [{ id: "v2", name: "Kids", stremioId: "sp-kid-2" }], current: "v2" },
      true,
    ));
    assert.equal(sameName.value.list.length, 2, "distinct stremioIds with identical names stay separate");
    assert.deepEqual(sameName.aliases, {}, "no bogus alias created");

    // 3. cloudSync.rekey() remaps statsShare:<id>_<dev> using lastIndexOf("_") so underscore-prefix ids never collide
    pc.data["statsShare:v1_dev0000001"] = { t: 1000, v: { v: 1, at: 1000, days: { "2026-11-26": 600 } } };
    pc.data["statsShare:v1_2_dev0000001"] = { t: 1000, v: { v: 1, at: 1000, days: { "2026-11-26": 300 } } };
    pc.cloudSync.rekey({ v1: "v0" });
    assert.equal(pc.data["statsShare:v1_dev0000001"], undefined, "old statsShare key removed after rekey");
    assert.equal(pc.data["statsShare:v0_dev0000001"].v.days["2026-11-26"], 600, "statsShare key moved to kept viewer id");
    assert.ok(pc.cloudSync.dirty.has("statsShare:v0_dev0000001"), "rekeyed statsShare marked dirty for sync");
    assert.equal(pc.data["statsShare:v1_2_dev0000001"].v.days["2026-11-26"], 300, "viewer id v1_2 untouched when rekeying v1");
    assert.equal(pc.data["statsShare:v0_2_dev0000001"], undefined, "no bogus v0_2 key created");

    // 4. Incoming merge with aliases remaps statsShare, progress, and cwDismissed and marks all canonical keys dirty
    pc.data.viewers = { t: 100, v: { list: [{ id: "va", name: "Alex", stremioId: "sp1" }], current: "va" } };
    pc.cloudSync.merge([
      { k: "viewers", t: 200, v: { list: [{ id: "vb", name: "Alexander", stremioId: "sp1" }], current: "vb" } },
      { k: "statsShare:vb_dev0000002", t: 200, v: { v: 1, at: 200, days: { "2026-11-26": 900 } } },
      { k: "progress:vb", t: 200, v: { tt1234567: { v: "tt1234567", t: 120, d: 3600, at: 200 } } },
      { k: "cwDismissed:vb", t: 200, v: { tt7654321: 200 } },
    ]);
    assert.equal(pc.data["statsShare:vb_dev0000002"], undefined, "incoming aliased statsShare not stored under dropped id");
    assert.equal(pc.data["statsShare:va_dev0000002"].v.days["2026-11-26"], 900, "incoming aliased statsShare remapped to kept id");
    assert.ok(pc.cloudSync.dirty.has("statsShare:va_dev0000002"), "remapped aliased statsShare marked dirty so canonical key syncs back");
    assert.equal(pc.data["progress:vb"], undefined, "incoming aliased progress not stored under dropped id");
    assert.equal(pc.data["progress:va"].v.tt1234567.t, 120, "incoming aliased progress remapped to kept id");
    assert.ok(pc.cloudSync.dirty.has("progress:va"), "remapped aliased progress marked dirty even when local va was empty");
    assert.equal(pc.data["cwDismissed:vb"], undefined, "incoming aliased cwDismissed not stored under dropped id");
    assert.equal(pc.data["cwDismissed:va"].v.tt7654321, 200, "incoming aliased cwDismissed remapped to kept id");
    assert.ok(pc.cloudSync.dirty.has("cwDismissed:va"), "remapped aliased cwDismissed marked dirty even when local va was empty");
    assert.ok(!pc.cloudSync.dirty.has("statsShare:vb_dev0000002"), "dropped alias key not left in dirty set");
  }));
});

describe("The watch diary goes with the sync (vera/stats/sync.js)", { skip }, () => {
  /** What the diary is told, and what it says is waiting. */
  const spy = () => {
    const told = [], it = { told, waits: null, along: null };
    const note = (name) => (...args) => { told.push([name, ...plain(args)]); };
    it.veraStats = {
      diaryWaiting: () => it.waits, diaryAlong: async () => it.along, diaryHeard: (body, answer) => { told.push(["heard", body === it.along, answer === undefined ? "none" : answer]); },
      ...Object.fromEntries(["viewersSeen", "viewersPurged", "viewersMerged", "endpointChanged", "syncToggled", "accountReady"].map((name) => [name, note(name)])),
    };
    it.of = (name) => told.filter(([one]) => one === name).map(([, ...rest]) => rest);
    return it;
  };

  test("its part is in the request, and it hears whatever came of that", () => accounts(async (service, db, log) => {
    const it = spy();
    let status = 200, old = false;
    const answers = async (req, env) => {
      if (status !== 200) return new Response("{}", { status });
      const { diary, ...body } = await (await service.fetch(req, env)).json();
      return new Response(JSON.stringify(old ? body : { ...body, diary }));
    };
    const pc = device("pc", { veraStats: it.veraStats }, { env: service.env, fetch: answers }, log);
    pc.sharedSettings.start(); await settle([pc], 2);
    assert.equal(log.some((one) => "diary" in one), false, "nothing to say, nothing in it");
    it.along = { v: 1, salt: "", cursor: 0, sentAt: Date.now(), lines: [] };
    it.told.length = 0;
    await pc.sync();
    assert.deepEqual([log.at(-1).diary, it.of("heard").map(([same, answer]) => [same, answer.v, answer.seq])], [it.along, [[true, 1, 0]]]);
    status = 500;
    it.told.length = 0;
    await pc.sync();
    assert.deepEqual(it.of("heard"), [[true, null]], "null: no answer came");
    // A server from before the diary
    status = 200;
    pc.cloudSync.retryAt = 0;
    old = true;
    it.told.length = 0;
    await pc.sync();
    assert.deepEqual(it.of("heard"), [[true, "none"]]);
  }));

  test("lines that wait bring a sync on, as what was watched does", () => accounts(async (service, db, log) => {
    const it = spy();
    const pc = device("pc", { veraStats: it.veraStats }, service, log);
    pc.sharedSettings.start(); await settle([pc], 2);
    pc.cloudSync.dirty.clear();
    pc.cloudSync.others = () => "known";
    const soon = () => { const at = pc.cloudSync.sendAt(); return at === null ? null : Math.round((at - Date.now()) / 1000); };
    assert.deepEqual([soon(), pc.cloudSync.worthSending()], [null, false]);
    it.waits = { first: Date.now(), last: Date.now(), retryAt: 0 };
    pc.cloudSync.changed("progress:main");
    const watching = soon();
    pc.cloudSync.dirty.clear();
    assert.deepEqual([soon(), pc.cloudSync.worthSending()], [watching, true]);
    it.waits.retryAt = Date.now() + 300000;
    assert.equal(soon(), 300, "not before the diary may be asked again");
    it.waits.retryAt = 0;
    const before = pc.delays().length;
    pc.cloudSync.diaryWaits();
    assert.equal(pc.delays().length, before + 1);
    pc.signOut();
    pc.cloudSync.diaryWaits();
    assert.equal(pc.delays().length, before + 1, "not without an account");
  }));

  test("what still waits after a sync brings the next one on, and a diary that fails doesn't keep the rest from going", () => accounts(async (service, db, log) => {
    const it = spy();
    let status = 200;
    const pc = device("pc", { veraStats: it.veraStats }, { env: service.env, fetch: (req, env) => (status === 200 ? service.fetch(req, env) : new Response("{}", { status })) }, log);
    pc.sharedSettings.start(); await settle([pc], 2);
    pc.cloudSync.others = () => "known";
    it.along = { v: 1, salt: "", cursor: 0, sentAt: Date.now(), lines: [] };
    for (const code of [503, 200]) {
      status = code;
      pc.cloudSync.retryAt = 0;
      pc.cloudSync.dirty.clear();
      it.waits = null;
      await pc.sync();
      const before = pc.delays().length;
      it.waits = { first: Date.now(), last: Date.now(), retryAt: 0 };
      pc.cloudSync.retryAt = 0;
      await pc.cloudSync.run(); // (pc.sync() would let go of its timers)
      assert.ok(pc.delays().length > before, `after a ${code}`);
    }
    it.waits = null;
    it.veraStats.diaryAlong = async () => { throw new Error("no diary"); };
    pc.data.viewers = { t: Date.now(), v: { list: [{ id: "va", name: "Alex" }], current: "va" } };
    pc.cloudSync.changed("viewers");
    pc.cloudSync.retryAt = 0;
    const sent = log.length;
    await pc.sync();
    assert.ok(log.slice(sent).some((one) => one.keys.includes("viewers")), "the profiles went up without it");
    assert.ok(!pc.cloudSync.vaultError);
  }));

  test("a device that is nobody's is a guest's, and starts too; one that is still an account's waits for it", () => accounts(async (service, db, log) => {
    for (const [marker, times] of [[null, 1], ["acc-1", 0]]) {
      const it = spy(), pc = device("pc", { veraStats: it.veraStats }, service, log);
      pc.signOut();
      pc.cloudSync.local("dxbi.syncAccount", marker);
      it.told.length = 0;
      pc.cloudSync.noteGuest();
      assert.equal(it.of("accountReady").length, times, String(marker));
    }
  }));

  test("it hears of viewers that merge, go and come back, of the account, and of Cloud sync", () => accounts(async (service, db, log) => {
    const it = spy();
    const pc = device("pc", { veraStats: it.veraStats }, service, log);
    pc.sharedSettings.start(); await settle([pc], 2);
    pc.cloudSync.reconcileAccount();
    assert.ok(it.of("accountReady").length > 0);
    pc.cloudSync.rekey({ v1: "v0" });
    assert.deepEqual(it.of("viewersMerged"), [[{ v1: "v0" }]]);
    pc.cloudSync.rekey({});
    assert.equal(it.of("viewersMerged").length, 1);
    pc.data.viewers = { t: 100, v: { list: [{ id: "va", name: "Alex" }], current: "va" } };
    pc.cloudSync.merge([{ k: "viewers", t: 200, v: { list: [{ id: "va", name: "Alex" }, { id: "vb", name: "Sam" }], current: "va" } }]);
    assert.deepEqual([...it.of("viewersSeen").at(-1)[0]].sort(), ["va", "vb"]);
    pc.cloudSync.onToggle(false); pc.cloudSync.onToggle(true);
    assert.deepEqual(it.of("syncToggled"), [[false], [true]]);
    // One that was deleted, for good; one still in the list isn't
    pc.data.viewers = { t: 300, v: { list: [{ id: "va", name: "Alex" }], removed: ["vb"], current: "va" } };
    pc.data["statsHidden:vb"] = { t: 300, v: ["tt1"] };
    pc.data["statsHidden:va"] = { t: 300, v: ["tt1"] };
    pc.cloudSync.dirty.clear();
    pc.cloudSync.savePurge(["va", "vb"]);
    pc.cloudSync.purgeDeleted();
    assert.deepEqual(it.of("viewersPurged"), [[["vb"]]]);
    assert.deepEqual([pc.data["statsHidden:vb"].v, plain(pc.data["statsHidden:va"].v)], [null, ["tt1"]]);
    // Another server: what the diary knows of the last one doesn't hold there
    assert.equal(it.of("endpointChanged").length, 0);
    assert.equal(pc.cloudSync.setEndpoint("https://own.example.test").ok, true);
    pc.cloudSync.reconcileEndpoint();
    assert.equal(it.of("endpointChanged").length, 1);
  }));

  test("titles hidden from Stats follow a viewer like the hidden ones", () => accounts(async (service, db, log) => {
    const pc = device("pc", {}, service, log);
    pc.sharedSettings.start(); await settle([pc], 2);
    pc.data["statsHidden:v0"] = { t: 1000, v: ["tt1"] };
    pc.data["statsHidden:v1"] = { t: 900, v: ["tt2", "tt1"] };
    pc.cloudSync.rekey({ v1: "v0" });
    assert.deepEqual([[...pc.data["statsHidden:v0"].v].sort(), pc.data["statsHidden:v1"]], [["tt1", "tt2"], undefined]);
    // Hidden here and there at the same time: both stay
    pc.cloudSync.dirty.add("statsHidden:v0");
    pc.cloudSync.merge([{ k: "statsHidden:v0", t: Date.now() + 1000, v: ["tt3"] }]);
    assert.deepEqual([...pc.data["statsHidden:v0"].v].sort(), ["tt1", "tt2", "tt3"]);
  }));

  test("the whole way: played on one device, there on the other after their next syncs", () => accounts(async (service, db, log) => {
    let ahead = 0;
    const make = (name) => {
      const parts = {}, io = diaryHost({
        now: () => Date.now() + ahead, device: name, account: "u1", cloudSync: () => dev.cloudSync, adultTitleClass: () => "clean", streamAdultMarked: () => false, adultAddons: async () => false, creditsAt: () => 0,
        search: () => ({ metaAddons: async () => [{ manifest: {} }], isAdultItem: () => false, allowAdult: () => false, isKidsViewer: () => true }), addonServes: () => true, metaUrl: () => "https://titles.test/tt1",
        fetch: (url, init) => (url === "https://titles.test/tt1" ? Promise.resolve(Response.json({ meta: { id: "tt1", type: "movie", name: "Film", genres: ["Drama"] } })) : service.fetch(new Request(url.replace("example.test", "example"), { ...init, headers: { ...init.headers, Origin: "https://web.stremio.com" } }), service.env)),
      });
      const stats = createVeraStats(io.host), dev = device(name, { veraStats: stats }, service, log);
      return Object.assign(dev, { stats, io, parts });
    };
    const [phone, tv] = [make("phone"), make("tv")];
    for (const one of [phone, tv]) one.sharedSettings.start();
    await settle([phone, tv], 2);
    const path = { type: "movie", id: "tt1" };
    phone.stats.diaryStart({ playbackId: "p", viewer: "main", selected: { stream: {}, streamRequest: { base: "https://addon.test/manifest.json", path }, metaRequest: { path } }, meta: { id: "tt1", type: "movie", name: "Film", genres: ["Drama"] } });
    phone.stats.diaryClose({ playbackId: "p", timeMs: 3000000, durationMs: 6000000, playedMs: 3000000, finished: false });
    const until = async (what, done) => { for (const end = Date.now() + 5000; !done(); await new Promise((r) => setTimeout(r, 5))) assert.ok(Date.now() < end, what); };
    // (no title is looked up in the first seconds of the app: the clock runs fast here, from whenever those began)
    await until("the line waits", () => { ahead += 200; return phone.stats.diaryWaiting(); });
    assert.ok(phone.cloudSync.worthSending());
    await phone.sync();
    await until("it is sent", () => !phone.stats.diaryWaiting());
    log.length = 0;
    await tv.sync();
    assert.equal(log.at(-1).diary.v, C.VERSION);
    const lines = async (dev) => (await dump(dev.io.databases))?.lines || [];
    await until("the TV has asked for it", () => tv.asked || (lines(tv).then((all) => { tv.asked = all.length > 0; }), false));
    assert.deepEqual((await lines(tv)).map((line) => [line.titleId, line.seconds, line.device, line.adult]), [["tt1", 3000, "phone", "clean"]]);
  }));
});
