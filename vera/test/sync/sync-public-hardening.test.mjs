// Wave 2 — Lane I Step 4 tests:
// - Worker flags: REQUIRE_ENCRYPTED_KEYS, ALLOW_SHARE_CREDENTIALS, ENABLE_REMOTE_LOG
// - Worker idle-account pruning cron (account_activity.last_seen, preserving pending share_links cleanup)
// - Client skipping CREDENTIAL_KEYS until vault enabled + immediate dirty on vault enable
// - Client terminal 403/410 handling on /log + veraProblemLog default off
// - Two-layer SYNC_ENDPOINT resolution, HTTPS-only validation, disabled state
// - Endpoint-switch migration (epoch bump + stale in-flight rejection + reset since + dropped e.b bases + cleared Share cache + full resync)
// - Public repo configuration (wrangler.toml, migrations, ci.yml, PRIVACY.md, SECURITY.md, VeraCrashLog, VeraOpTimes)
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, test } from "node:test";
import vm from "node:vm";
import { DatabaseSync } from "node:sqlite";
import { normalizeSyncEndpoint, resolveSyncEndpoint } from "../../sync/session.js";
import { syncEnv } from "../sync-env.mjs";
import { repoRoot, withAccountGlobals } from "../repo.mjs";

const root = process.env.VERA_BUILD ? resolve(process.env.VERA_BUILD) : repoRoot;
const pluginSource = readFileSync(join(root, "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n");
const part = (from, to) => {
  const a = pluginSource.indexOf(from);
  const b = pluginSource.indexOf(to, a);
  assert.ok(a > 0 && b > a, `plugin slice not found: ${from.trim()}`);
  return pluginSource.slice(a, b);
};

async function loadWorkerFixture(envOverrides = {}) {
  const { default: worker } = await import(pathToFileURL(join(root, "tools/profile-sync/worker.js")));
  const { d1 } = await import(pathToFileURL(join(root, "tools/profile-sync/d1-sqlite.mjs")));
  const db = d1();
  const env = syncEnv(db, envOverrides);
  const savedFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url) !== "https://api.strem.io/api/getUser") throw new Error(`Unexpected fetch: ${url}`);
    const key = JSON.parse(init.body).authKey;
    const id = key.replace(/^key-/, "");
    const valid = /^(u\d+|alex|sam|jo)$/.test(id);
    return new Response(JSON.stringify(valid ? { result: { _id: id, email: `${id}@example.test` } } : { error: "invalid" }));
  };
  return {
    worker,
    db,
    env,
    restore: () => { globalThis.fetch = savedFetch; },
  };
}

function makeFullSyncDevice({
  account = "u1",
  builtInEndpoint = "https://sync.example.test/sync",
  initialSettings = {},
  initialLocal = {},
  initialData = {},
  fetchImpl,
  profileSync = true,
}) {
  const local = new Map(Object.entries(initialLocal));
  if (!local.has("profile")) {
    local.set("profile", JSON.stringify({ auth: { key: `key-${account}`, user: { _id: account } } }));
  }
  const data = structuredClone(initialData);
  const file = { profileSync, ...initialSettings };
  const timers = [];
  const noop = { apply() {}, load() {}, reset() {}, switched() {}, flush() {}, render() {}, ensure() {}, el: null };
  const hooks = {};
  const ctx = {
    __VERA_SYNC_ENDPOINT__: builtInEndpoint,
    IN_TV: false,
    hooks,
    file,
    store: {
      data,
      put(k, e) { data[k] = e; },
      markReset(at) { data["vera.accountCleared"] = { t: at, v: at }; },
      saveLocal() {},
      get: (k, f) => (data[k] && data[k].v !== undefined ? data[k].v : f),
      set(k, v) { data[k] = { t: Date.now(), v }; hooks.changed?.(k); },
    },
    viewers: { list: () => (data.viewers ? data.viewers.v : { list: [{ id: "main", name: "Me" }], current: "main" }), current: () => ({ id: "main", name: "Me" }) },
    viewerLibrary: noop, whoIsWatching: noop, stats: noop, restrict: noop, hero: noop, builtInTheme: noop, playback: noop,
    subtitlesStart: { apply: async () => {} },
    applyAccent() {}, applySubtitleStyle() {}, persistSettings() {}, scheduleSync() {}, log() {},
    localStorage: {
      getItem: (k) => (local.has(k) ? local.get(k) : null),
      setItem: (k, v) => local.set(k, String(v)),
      removeItem: (k) => local.delete(k),
      get length() { return local.size; },
      key: (i) => [...local.keys()][i] ?? null,
    },
    fetch: fetchImpl,
    AbortSignal, Response, Request, URL, JSON, Object, Array, Map, Set, Date, Number, String, Math, Promise, RegExp,
    TextEncoder, TextDecoder, Uint8Array, atob, btoa, crypto: globalThis.crypto,
    setTimeout: (fn, ms) => (timers.push({ fn, ms }), timers.length), clearTimeout() {},
  };
  const code = `
${part("  const DEFAULTS = {", "  const SCHEMA = [")}
const settings = { ...DEFAULTS };
${part("  function borrowedKeys()", "  // Slower TV boxes:")}
${part("  function normalise(raw) {", "  async function loadSettings() {")}
${part("  function settingsSaved(all) {", "  function persistSettings() {")}
const API = {
  saveSetting: async (k, v) => { file[k] = v; settingsSaved({ ...file }); },
  getSetting: async (k) => (Object.prototype.hasOwnProperty.call(file, k) ? file[k] : null),
};
${part("  const SYNC_ENDPOINT", "  const cloudSync = {")}
${part("  const cloudSync = {", "\n  // ---------------------------------------------------------------------------\n  // Viewers")}
${part("  const veraShare = {", "/* VERA:END vera/sync/share.js */")}
Object.assign(settings, normalise(file));
({ settings, sharedSettings, cloudSync, veraShare, accountSession, workerTransport, vault: veraVault, configureVault: veraSyncVault, veraSyncServer })`;
  const dev = vm.runInNewContext(code, ctx);
  hooks.changed = (k) => dev.cloudSync.changed(k);
  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setImmediate(r));
      const due = timers.filter((t) => t.ms === 1000);
      timers.length = 0;
      for (const t of due) t.fn();
    }
  };
  return { ...dev, data, local, file, settle };
}

describe("Step 4: Worker policy flags (REQUIRE_ENCRYPTED_KEYS, ALLOW_SHARE_CREDENTIALS, ENABLE_REMOTE_LOG)", () => {
  test("REQUIRE_ENCRYPTED_KEYS=true rejects plaintext CREDENTIAL_KEYS and allows ordinary & encrypted settings", async () => {
    const fx = await loadWorkerFixture({ REQUIRE_ENCRYPTED_KEYS: "true" });
    try {
      const post = (entries, protocol = 2) => fx.worker.fetch(new Request("https://sync.example.test/sync", {
        method: "POST",
        headers: { Authorization: "Stremio key-u1", "Content-Type": "application/json" },
        body: JSON.stringify({ since: 0, protocol, entries }),
      }), fx.env);

      // Plaintext API key is rejected with 403
      const plainRes = await post([{ k: "settings", t: Date.now(), v: { tmdbKey: { v: "plain-tmdb", at: 10 }, forYou: { v: false, at: 10 } } }]);
      assert.equal(plainRes.status, 403);
      const plainBody = await plainRes.json();
      assert.equal(plainBody.reason, "encryptedKeysRequired");
      assert.equal(fx.db.dump().length, 0);

      // Even empty-string unencrypted credential field is rejected under REQUIRE_ENCRYPTED_KEYS
      const emptyCredRes = await post([{ k: "settings", t: Date.now(), v: { veraOpenRouterKey: { v: "", at: 10 } } }]);
      assert.equal(emptyCredRes.status, 403);

      // Ordinary non-credential settings succeed
      const ordRes = await post([{ k: "settings", t: Date.now(), v: { forYou: { v: false, at: 10 }, watchedTitles: { v: "dim", at: 10 } } }]);
      assert.equal(ordRes.status, 200);

      // Encrypted credential envelope succeeds
      const encRes = await post([{
        k: "settings",
        t: Date.now() + 1,
        v: {
          tmdbKey: { v: { enc: 1, iv: "AAAAAAAAAAAAAAAA", ciphertext: "B".repeat(32) }, at: 20 },
          forYou: { v: false, at: 10 },
        },
      }]);
      assert.equal(encRes.status, 200);
    } finally {
      fx.restore();
    }
  });

  test("Share v2 rejects legacy API-key credential sharing permanently (410) and pairs via E2EE code + owner approval", async () => {
    const fx = await loadWorkerFixture();
    try {
      const ask = async (who, body) => {
        const r = await fx.worker.fetch(new Request("https://sync.example.test/share", {
          method: "POST",
          headers: { Authorization: `Stremio key-${who}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }), fx.env);
        return { status: r.status, body: await r.json() };
      };
      const makePub = (seed) => {
        const b = Buffer.alloc(65, seed);
        b[0] = 4;
        return b.toString("base64url");
      };

      // Rejects legacy plaintext offer and API-key sharing ops unconditionally
      assert.equal((await ask("alex", { op: "offer", offer: {} })).status, 426);
      const badKeys = await ask("alex", { op: "offerKeys", keyChoice: true, keys: { tmdbKey: "secret-key" } });
      assert.equal(badKeys.status, 410);
      assert.equal(badKeys.body.reason, "shareCredentialsRemoved");

      // E2EE Vaudenay commit-then-reveal pairing codeId -> peek -> claim -> reveal -> approve -> claimState succeeds cleanly
      const ownerPub = makePub(1);
      const ownerNonce = Buffer.alloc(32, 9).toString("base64url");
      const ownerCommit = createHash("sha256").update(`vera-share-commit-v2|${ownerPub}|${ownerNonce}`).digest("hex");
      const memberPub = makePub(2);
      const codeId = createHash("sha256").update("hardening-code").digest("hex").slice(0, 32);
      const preview = {
        name: "Alex", keep: true, home: false, settings: true,
        addons: [{ name: "Addon", host: "addon.example.test", types: ["movie"] }],
      };
      const made = await ask("alex", { op: "code", codeId, ownerCommit, preview });
      assert.equal(made.status, 200);
      assert.equal(made.body.ok, true);

      const peek = await ask("sam", { op: "peek", codeId });
      assert.equal(peek.status, 200);
      assert.equal(peek.body.addons[0].host, "addon.example.test");
      assert.equal(peek.body.ownerCommit, ownerCommit);
      assert.equal("owner" in peek.body, false);

      const claimed = await ask("sam", { op: "claim", codeId, memberPub, viewer: "main", name: "Sam" });
      assert.equal(claimed.status, 200);
      assert.equal(claimed.body.status, "claimed");

      const revealed = await ask("alex", { op: "reveal", codeId, ownerPub, ownerNonce });
      assert.equal(revealed.status, 200);
      assert.equal(revealed.body.state, "revealed");

      const iv = Buffer.alloc(12, 3).toString("base64url");
      const ciphertext = Buffer.alloc(64, 4).toString("base64url");
      const approved = await ask("alex", { op: "approve", codeId, iv, ciphertext, name: "Alex" });
      assert.equal(approved.status, 200);

      const ready = await ask("sam", { op: "claimState", codeId });
      assert.equal(ready.status, 200);
      assert.equal(ready.body.status, "approved");
      assert.equal(ready.body.allowHome, false);
      assert.equal(ready.body.allowSettings, true);
      assert.deepEqual(ready.body.envelope, { iv, ciphertext });
    } finally {
      fx.restore();
    }
  });

  test("ENABLE_REMOTE_LOG=false (and omitted env) rejects /log with terminal 403, and client drops queued uploads", async () => {
    const fx = await loadWorkerFixture({ ENABLE_REMOTE_LOG: "false" });
    try {
      fx.db.seed("u1", "viewers", 1, "[]", 1);
      const postLog = (envOverride) => fx.worker.fetch(new Request("https://sync.example.test/log", {
        method: "POST",
        headers: { Authorization: "Stremio key-u1", "Content-Type": "application/json" },
        body: JSON.stringify({ app: "Windows", version: "2.38.613", device: "Windows 0123456789ab", entries: [] }),
      }), envOverride);

      const resFalse = await postLog(fx.env);
      assert.equal(resFalse.status, 403);
      assert.equal((await resFalse.json()).reason, "remoteLogDisabled");

      // Omitted ENABLE_REMOTE_LOG also fails closed
      const { ENABLE_REMOTE_LOG: _omitted, ...noFlagEnv } = fx.env;
      const resOmitted = await postLog(noFlagEnv);
      assert.equal(resOmitted.status, 403);
      assert.equal((await resOmitted.json()).reason, "remoteLogDisabled");

      // Client log-client drops both automatic entries and reports on terminal 403 (remoteLogDisabled) and 410
      for (const terminalStatus of [403, 410]) {
        const local = new Map();
        let posts = 0;
        const redact = readFileSync(join(root, "vera/sync/log-redact.js"), "utf8");
        const client = readFileSync(join(root, "vera/sync/log-client.js"), "utf8");
        const ctx = withAccountGlobals({
          settings: { veraProblemLog: true },
          IN_TV: false, IN_APP: true,
          SYNC_ENDPOINT: "https://sync.example.test/sync",
          cloudSync: { auth: () => ({ key: "key-u1", id: "u1" }), activeEndpoint: () => "https://sync.example.test/sync" },
          viewers: { current: () => ({ name: "Me" }) },
          localStorage: {
            getItem: (k) => (local.has(k) ? local.get(k) : null),
            setItem: (k, v) => local.set(k, String(v)),
            removeItem: (k) => local.delete(k),
            get length() { return local.size; },
            key: (i) => [...local.keys()][i] ?? null,
          },
          window: {}, document: { addEventListener() {}, hidden: false }, location: { hash: "#/" },
          fetch: async () => {
            posts++;
            return new Response(JSON.stringify({
              error: "Remote problem logging is disabled on this sync server.",
              reason: "remoteLogDisabled",
            }), { status: terminalStatus, headers: { "Content-Type": "application/json" } });
          },
          crypto: globalThis.crypto, TextEncoder, TextDecoder, atob, btoa, AbortController, AbortSignal, URL,
          VERA_LOG_VERSION: "2.38.613",
          setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
        }, { readAuth: () => ({ key: "key-u1", id: "u1" }) });
        vm.runInNewContext(`${redact}\n${client}`, ctx);
        ctx.window.veraLog.start();
        assert.equal(ctx.window.veraLog.add("sync", "offline"), true);
        assert.ok(local.has("vera.problemLog"), "entry queued before flush");
        await ctx.window.veraLog.flush();
        assert.equal(posts, 1);
        assert.equal(local.has("vera.problemLog"), false, `status ${terminalStatus}: queued uploads dropped terminally`);
        // Further flush does not retry
        await ctx.window.veraLog.flush();
        assert.equal(posts, 1, `status ${terminalStatus}: no infinite retries`);
      }
    } finally {
      fx.restore();
    }
  });
});

describe("Step 4: Activity-based idle-account pruning cron", () => {
  test("updates account_activity.last_seen on read-only syncs, prunes truly idle accounts, and preserves pending share_links cleanup", async () => {
    const fx = await loadWorkerFixture();
    try {
      const now = Date.now();
      const day = 86400000;
      const oldWrite = now - 200 * day;

      // Account u1: wrote settings 200 days ago, but performs a read-only /sync today -> MUST NOT be pruned!
      fx.db.seed("u1", "viewers", oldWrite, '{"list":[]}', oldWrite);
      const readRes = await fx.worker.fetch(new Request("https://sync.example.test/sync", {
        method: "POST",
        headers: { Authorization: "Stremio key-u1", "Content-Type": "application/json" },
        body: JSON.stringify({ since: now, protocol: 2, entries: [] }),
      }), fx.env);
      assert.equal(readRes.status, 200);
      const u1Activity = (await fx.db.prepare("SELECT last_seen FROM account_activity WHERE account = 'u1'").all()).results[0];
      assert.ok(u1Activity && u1Activity.last_seen >= now - 5000, "read-only sync updated last_seen");

      // Account u2: truly idle for 150 days -> entries MUST be pruned
      const idleAt = now - 150 * day;
      fx.db.seed("u2", "viewers", idleAt, '{"list":[]}', idleAt);
      await fx.db.prepare("INSERT INTO account_activity(account, last_seen) VALUES ('u2', ?)").bind(idleAt).run();

      // Account u3: truly idle for 150 days, WITH a recent pending share_links cleanup record (added non-empty, within 90-day hard TTL)
      const recentStop = now - 30 * day;
      fx.db.seed("u3", "viewers", idleAt, '{"list":[]}', idleAt);
      await fx.db.prepare("INSERT INTO account_activity(account, last_seen) VALUES ('u3', ?)").bind(idleAt).run();
      await fx.db.prepare("INSERT INTO share_links(owner, member, name, email, owner_name, keep, since, added, stopped) VALUES ('alex', 'u3', 'u3', 'u@e', 'Alex', 0, ?, '[\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\"]', ?)")
        .bind(recentStop, recentStop).run();

      // Account u4: legacy row with NO account_activity row yet -> backfilled with `now` on first cron run, NOT pruned!
      fx.db.seed("u4", "viewers", oldWrite, '{"list":[]}', oldWrite);

      await fx.worker.scheduled({ scheduledTime: now }, fx.env);

      const remainingAccounts = (await fx.db.prepare("SELECT account FROM sync_accounts ORDER BY account").all()).results.map(r => r.account);
      assert.deepEqual(remainingAccounts, ["u1", "u4"], "active read-only u1 and legacy backfill u4 kept; idle u2 and u3 entries pruned");

      const pendingLink = (await fx.db.prepare("SELECT owner, member, added FROM share_links WHERE member = 'u3'").all()).results;
      assert.equal(pendingLink.length, 1, "pending share_links cleanup record preserved for idle member u3");
      assert.equal(pendingLink[0].added, '["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]');

      const u2Act = (await fx.db.prepare("SELECT * FROM account_activity WHERE account = 'u2'").all()).results;
      assert.equal(u2Act.length, 0, "idle u2 with no pending share_links removed from account_activity");
      const u3Act = (await fx.db.prepare("SELECT * FROM account_activity WHERE account = 'u3'").all()).results;
      assert.equal(u3Act.length, 1, "u3 kept in account_activity while share_links cleanup is still pending");
    } finally {
      fx.restore();
    }
  });
});

describe("Step 4: Client skips CREDENTIAL_KEYS until vault enabled", () => {
  test("ordinary settings sync cleanly against REQUIRE_ENCRYPTED_KEYS=true without vault, and enabling vault marks settings dirty and uploads encrypted keys", async () => {
    const fx = await loadWorkerFixture({ REQUIRE_ENCRYPTED_KEYS: "true" });
    try {
      const fetchImpl = (url, init) => fx.worker.fetch(new Request(url, {
        method: "POST",
        headers: { ...init.headers, Origin: "https://vera-web-cxg.pages.dev" },
        body: init.body,
      }), fx.env);

      const pc = makeFullSyncDevice({
        initialSettings: { tmdbKey: "PRIVATE-TMDB", veraOpenRouterKey: "sk-or-private", watchedTitles: "dim", forYou: false },
        fetchImpl,
      });
      pc.sharedSettings.start();
      await pc.cloudSync.run(); // receive-only first sync
      await pc.cloudSync.run(); // uploads ordinary settings ONLY

      const storedBeforeVault = fx.db.dump().find(r => r.account === "u1" && r.k === "settings");
      assert.ok(storedBeforeVault, "ordinary settings synced to REQUIRE_ENCRYPTED_KEYS=true server without vault");
      const parsedBefore = JSON.parse(storedBeforeVault.v);
      assert.equal(parsedBefore.watchedTitles.v, "dim");
      assert.equal(parsedBefore.forYou.v, false);
      assert.equal("tmdbKey" in parsedBefore, false, "tmdbKey omitted without vault");
      assert.equal("veraOpenRouterKey" in parsedBefore, false, "veraOpenRouterKey omitted without vault");
      assert.equal(pc.cloudSync.dirty.has("settings"), false, "no infinite re-upload loop when credentials omitted");

      // Another device receives ordinary settings without vault and gets no API keys
      const phone = makeFullSyncDevice({ fetchImpl });
      phone.sharedSettings.start();
      await phone.cloudSync.run();
      await phone.settle();
      assert.equal(phone.settings.watchedTitles, "dim");
      assert.equal(phone.settings.tmdbKey, "");

      // Now enable vault on pc -> immediately marks settings dirty and uploads encrypted keys
      const key = pc.vault.generate();
      const saved = await pc.configureVault("save", key, "u1");
      assert.equal(saved.saved, true);

      const storedAfterVault = JSON.parse(fx.db.dump().find(r => r.account === "u1" && r.k === "settings").v);
      assert.equal(storedAfterVault.tmdbKey.v.enc, 1, "tmdbKey uploaded encrypted");
      assert.equal(storedAfterVault.veraOpenRouterKey.v.enc, 1, "veraOpenRouterKey uploaded encrypted");
      assert.ok(!JSON.stringify(storedAfterVault).includes("PRIVATE-TMDB"));
      assert.ok(!JSON.stringify(storedAfterVault).includes("sk-or-private"));

      // Phone configures the same recovery key and decrypts both API keys
      assert.equal((await phone.configureVault("save", key, "u1")).saved, true);
      await phone.settle();
      assert.equal(phone.settings.tmdbKey, "PRIVATE-TMDB");
      assert.equal(phone.settings.veraOpenRouterKey, "sk-or-private");
    } finally {
      fx.restore();
    }
  });
});

describe("Step 4: Two-layer SYNC_ENDPOINT resolution, HTTPS validation & endpoint-switch migration", () => {
  test("HTTPS-only validation, trailing /sync normalization, and distinct default vs disabled states", () => {
    assert.deepEqual(normalizeSyncEndpoint(""), { ok: true, value: "" });
    assert.deepEqual(normalizeSyncEndpoint("off"), { ok: true, value: "off" });
    assert.deepEqual(normalizeSyncEndpoint("OFF"), { ok: true, value: "off" });
    assert.deepEqual(normalizeSyncEndpoint("https://my-sync.example.com"), { ok: true, value: "https://my-sync.example.com/sync" });
    assert.deepEqual(normalizeSyncEndpoint("https://my-sync.example.com/sync/"), { ok: true, value: "https://my-sync.example.com/sync" });
    assert.deepEqual(normalizeSyncEndpoint("https://my-sync.example.com/v2/"), { ok: true, value: "https://my-sync.example.com/v2/sync" });

    assert.equal(normalizeSyncEndpoint("http://my-sync.example.com/sync").ok, false);
    assert.equal(normalizeSyncEndpoint("javascript:alert(1)").ok, false);
    assert.equal(normalizeSyncEndpoint("https://user:pass@my-sync.example.com/sync").ok, false);
    assert.equal(normalizeSyncEndpoint("https://my-sync.example.com/sync?a=1").ok, false);
    assert.equal(normalizeSyncEndpoint("https://my sync.example.com").ok, false);

    // Distinct default ("") vs disabled ("off" / enabled: false) vs custom
    assert.equal(resolveSyncEndpoint({ enabled: true, stored: "", builtIn: "https://default.example.test/sync" }), "https://default.example.test/sync");
    assert.equal(resolveSyncEndpoint({ enabled: true, stored: "", builtIn: "" }), "");
    assert.equal(resolveSyncEndpoint({ enabled: false, stored: "", builtIn: "https://default.example.test/sync" }), "");
    assert.equal(resolveSyncEndpoint({ enabled: true, stored: "off", builtIn: "https://default.example.test/sync" }), "");
    assert.equal(resolveSyncEndpoint({ enabled: true, stored: "https://private.example.test/sync", builtIn: "https://public.example.test/sync" }), "https://private.example.test/sync");
  });

  test("empty endpoint disables sync cleanly with zero network requests", async () => {
    let calls = 0;
    const dev = makeFullSyncDevice({
      builtInEndpoint: "",
      fetchImpl: async () => { calls++; return new Response("{}", { status: 200 }); },
    });
    assert.equal(dev.cloudSync.activeEndpoint(), "");
    assert.equal(dev.cloudSync.on(), false);
    await dev.cloudSync.run();
    assert.equal(calls, 0);
  });

  test("endpoint switch bumps epoch, rejects stale in-flight reply, resets since, drops stale e.b bases, clears Share cache, and performs clean full resync", async () => {
    const serverA = await loadWorkerFixture();
    const serverB = await loadWorkerFixture();
    try {
      const urlA = "https://server-a.example.test/sync";
      const urlB = "https://server-b.example.test/sync";

      // Seed serverB with an already-higher revision for `hidden:main` so a stale `e.b` base from serverA
      // would have caused a `behind` skip if bases weren't dropped cleanly!
      const now = Date.now();
      serverB.db.seed("u1", "hidden:main", now - 1000, JSON.stringify([{ key: "movie:ttB", id: "ttB" }]), now - 1000);

      let releaseInFlightA;
      let holdServerA = false;
      const seenB = [];
      const fetchImpl = async (url, init) => {
        const u = String(url);
        if (u.startsWith("https://server-a.example.test")) {
          if (holdServerA) {
            await new Promise((resolve) => { releaseInFlightA = resolve; });
          }
          return serverA.worker.fetch(new Request(u, { method: "POST", headers: init.headers, body: init.body }), serverA.env);
        }
        if (u.startsWith("https://server-b.example.test")) {
          seenB.push(JSON.parse(init.body));
          return serverB.worker.fetch(new Request(u, { method: "POST", headers: init.headers, body: init.body }), serverB.env);
        }
        throw new Error(`Unexpected endpoint: ${u}`);
      };

      const dev = makeFullSyncDevice({
        builtInEndpoint: urlA,
        initialData: {
          viewers: { t: now - 5000, v: { list: [{ id: "main", name: "Alice" }], current: "main" } },
          "hidden:main": { t: now - 5000, v: [{ key: "movie:ttA", id: "ttA" }] },
        },
        fetchImpl,
      });

      // 1. Sync cleanly with Server A
      await dev.cloudSync.run(); // first receive-only
      await dev.cloudSync.run(); // upload local keys to Server A
      assert.ok(Number(dev.local.get("vera.syncSince:u1")) > 0);
      assert.ok(dev.data["hidden:main"].base, "Server A base snapshot recorded");
      assert.equal(dev.cloudSync.dirty.size, 0);

      // Populate Share cache tied to Server A
      dev.veraShare.taken.set("alex", { owner: "alex" });
      dev.veraShare.preview = { owner: "alex" };
      dev.local.set("vera.shareSent:u1", "hash-a");

      // 2. Start an in-flight sync against Server A that would return a toxic viewer list if accepted
      serverA.db.put("u1", "viewers", () => ({ t: now + 5000, v: { list: [{ id: "main", name: "StaleFromA" }], current: "main" }, s: now + 5000 }));
      holdServerA = true;
      const epochBefore = dev.accountSession.epoch;
      const inFlightA = dev.cloudSync.run();
      await new Promise(r => setImmediate(r));

      // 3. Switch endpoint to Server B while Server A's reply is still in flight
      const switched = dev.veraSyncServer("save", "https://server-b.example.test");
      assert.equal(switched.saved, true);
      assert.equal(switched.active, urlB);
      assert.equal(dev.accountSession.epoch, epochBefore + 1, "epoch bumped on endpoint switch");
      assert.equal(dev.local.has("vera.syncSince:u1"), false, "since reset on endpoint switch");
      assert.equal(dev.data["hidden:main"].base, undefined, "stale e.b base dropped");
      assert.equal(dev.data.viewers.base, undefined, "stale viewers base dropped");
      assert.ok(dev.cloudSync.dirty.has("viewers") && dev.cloudSync.dirty.has("hidden:main"), "existing local keys marked dirty");
      assert.equal(dev.veraShare.taken.size, 0, "Share taken cache cleared");
      assert.equal(dev.veraShare.preview, null, "Share preview cleared");
      assert.equal(dev.local.has("vera.shareSent:u1"), false, "Share sent hash cleared");

      // Release stale Server A reply: MUST be ignored!
      releaseInFlightA();
      await inFlightA;
      assert.equal(dev.data.viewers.v.list[0].name, "Alice", "stale Server A reply was rejected");

      // 4. Sync with Server B: first run receives Server B's hidden:main & merges cleanly with local ttA, second uploads merged state
      await dev.cloudSync.run();
      await dev.cloudSync.run();
      assert.equal(seenB[0].since, 0, "first request to Server B started with since=0");
      const hiddenKeys = Array.from(dev.data["hidden:main"].v, x => x.key).sort();
      assert.deepEqual(hiddenKeys, ["movie:ttA", "movie:ttB"], "clean merge of local ttA and Server B's ttB");
      const bViewers = serverB.db.dump().find(r => r.account === "u1" && r.k === "viewers");
      assert.ok(bViewers && bViewers.v.includes("Alice"), "existing clean local viewers key seeded onto Server B");
    } finally {
      serverA.restore();
      serverB.restore();
    }
  });
});

describe("Step 4: Public repo configuration, migrations, defaults & docs", () => {
  test("tools/profile-sync wrangler.toml, package.json, migrations/0001_initial.sql, and README.md are public-ready", () => {
    const wrangler = readFileSync(join(root, "tools/profile-sync/wrangler.toml"), "utf8").replace(/\r\n/g, "\n");
    assert.doesNotMatch(wrangler, /1f9b2bae-1f83-45d2-acd8-ea9d39c0b1dd/, "personal D1 database_id removed");
    assert.doesNotMatch(wrangler, /d1 create dxbi-sync/, "stale dxbi-sync comment fixed");
    assert.match(wrangler, /d1 create vera-sync/);
    assert.match(wrangler, /migrations_dir = "migrations"/);
    assert.match(wrangler, /name = "IP_LIMIT"/);
    assert.match(wrangler, /name = "ACCOUNT_LIMIT"/);
    assert.match(wrangler, /REQUIRE_ENCRYPTED_KEYS = "false"/);
    assert.match(wrangler, /ENABLE_REMOTE_LOG = "false"/);
    assert.match(wrangler, /\[env\.public\]/);
    assert.match(wrangler, /name = "vera-sync-public"/);
    assert.match(wrangler, /REQUIRE_ENCRYPTED_KEYS = "true"/);
    // (a self-hosted Worker keeps no problem logs unless asked; the public one does, with a day's total that leaves sync its rows)
    const [ownVars, publicVars] = ["[vars]", "[env.public.vars]"].map(name => wrangler.split(name + "\n")[1].split("\n[")[0]);
    assert.match(ownVars, /ENABLE_REMOTE_LOG = "false"/);
    assert.match(publicVars, /ENABLE_REMOTE_LOG = "true"/);
    assert.match(publicVars, /LOG_DAILY_ROWS = "15000"/);
    assert.doesNotMatch(wrangler, /ALLOW_SHARE_CREDENTIALS/);

    const pkg = JSON.parse(readFileSync(join(root, "tools/profile-sync/package.json"), "utf8"));
    assert.match(pkg.scripts.deploy, /wrangler d1 migrations apply DB --remote && wrangler deploy/);
    assert.match(pkg.scripts["deploy:public"], /wrangler d1 migrations apply DB --remote --env public && wrangler deploy --env public/);

    const schema = readFileSync(join(root, "tools/profile-sync/schema.sql"), "utf8").replace(/\r\n/g, "\n");
    const migrationsDir = join(root, "tools/profile-sync/migrations");
    const migrations = readdirSync(migrationsDir).filter((name) => name.endsWith(".sql")).sort()
      .map((name) => [name, readFileSync(join(migrationsDir, name), "utf8").replace(/\r\n/g, "\n")]);
    assert.deepEqual(migrations.map(([name]) => name.slice(0, 5)), migrations.map((_, i) => `${String(i + 1).padStart(4, "0")}_`), "one file per number, no gap");
    // Servers have already run 0001: D1 never runs it again, so a change to it would reach nobody
    assert.equal(createHash("sha256").update(migrations[0][1]).digest("hex"), "10d29c5e9e58df487213a3f1e9f38ae2fa963836cbb74ccc3ede4e6dd080fe7f", "0001_initial.sql is frozen: add a new migration instead");

    // A fresh server (every migration in order) ends up with the same tables, indexes and triggers as schema.sql
    const made = (...scripts) => {
      const db = new DatabaseSync(":memory:");
      for (const sql of scripts) db.exec(sql);
      return Object.fromEntries(db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all()
        .map((r) => [`${r.type} ${r.name}`, r.sql && r.sql.replace(/\s+/g, " ")]));
    };
    const fresh = made(...migrations.map(([, sql]) => sql));
    assert.deepEqual(fresh, made(schema), "the migrations together make schema.sql");
    for (const expected of ["sync_accounts", "entries", "account_activity", "share_codes", "share_links", "share_envelopes", "logs", "diary_heads", "diary_parts"]) {
      assert.ok(fresh[`table ${expected}`], `migrations create table ${expected}`);
    }

    // The diary's migration takes the empty tables of 0003 away, then is vera/sync/diary.sql, and safe to apply again
    const diary = migrations.find(([name]) => name === "0010_diary_packed.sql")[1];
    const tables = readFileSync(join(root, "vera/sync/diary.sql"), "utf8").replace(/\r\n/g, "\n");
    assert.equal(diary.replace(/^(?:--.*\n)+(?:DROP TABLE IF EXISTS diary_\w+;\n)+\n/, ""), tables, "0010_diary_packed.sql ends with vera/sync/diary.sql");
    assert.deepEqual(Object.keys(fresh).filter((name) => /^table diary_/.test(name)), ["table diary_heads", "table diary_parts"]);
    for (const [statement] of diary.matchAll(/^CREATE (?:TABLE|(?:UNIQUE )?INDEX)\b.*$/gm)) assert.match(statement, / IF NOT EXISTS /);
    assert.deepEqual(made(...migrations.map(([, sql]) => sql), diary), fresh, "applying it twice changes nothing");

    // The accounts' own table is as vera/sync/store.sql says
    const store = readFileSync(join(root, "vera/sync/store.sql"), "utf8").replace(/\r\n/g, "\n");
    for (const [statement] of store.matchAll(/^CREATE TABLE IF NOT EXISTS (?:sync_accounts|entries) [^;]*;/gm))
      assert.ok(migrations.find(([name]) => name === "0009_one_row_an_account.sql")[1].includes(statement.replace("IF NOT EXISTS ", "")), statement);

    // 0005_share_v2.sql preserves existing v1 share_links rows with non-empty `added` as `stopped` cleanup rows while purging plaintext tables
    const upgradeDb = new DatabaseSync(":memory:");
    for (const [name, sql] of migrations) {
      if (name === "0005_share_v2.sql") {
        upgradeDb.exec(
          "INSERT INTO share_links(owner, member, name, email, keep, since, added, stopped) " +
          "VALUES ('alex', 'sam', 'Sam', 's@e', 1, 100, '[\"https://aio.example/SECRET/manifest.json\"]', NULL), " +
          "('alex', 'jo', 'Jo', 'j@e', 1, 100, '[]', NULL);"
        );
      }
      upgradeDb.exec(sql);
    }
    const migratedLinks = upgradeDb.prepare("SELECT owner, member, keep, added, stopped FROM share_links").all();
    assert.equal(migratedLinks.length, 1, "only non-empty v1 share_links preserved for cleanup");
    assert.equal(migratedLinks[0].member, "sam");
    assert.equal(migratedLinks[0].keep, 0);
    assert.ok(migratedLinks[0].stopped > 0, "migrated v1 row marked stopped");
    assert.equal(migratedLinks[0].added, '["https://aio.example/SECRET/manifest.json"]');

    const syncReadme = readFileSync(join(root, "tools/profile-sync/README.md"), "utf8");
    assert.doesNotMatch(syncReadme, /hashed in memory for 10 min/i);
    assert.doesNotMatch(syncReadme, /d1 create dxbi-sync/i);
    assert.doesNotMatch(syncReadme, /docs\/agents\//i);
    assert.match(syncReadme, /vera-sync-public/);
  });

  test("remote /log default is off everywhere, public updater flags & ci.yml & PRIVACY.md & SECURITY.md are wired", () => {
    assert.match(pluginSource, /veraProblemLog:\s*false,/);
    assert.doesNotMatch(pluginSource, /go to Vera['’]s owner/);
    assert.match(readFileSync(join(root, "tv/app/src/main/java/com/notdxbi/dxbi/tv/diagnostics/VeraCrashLog.kt"), "utf8"), /optBoolean\("veraProblemLog", false\)/);
    assert.match(readFileSync(join(root, "tv/app/src/main/java/com/notdxbi/dxbi/tv/diagnostics/VeraOpTimes.kt"), "utf8"), /"vera-sync-public\.workers\.dev" to "Vera Sync"/);
    assert.match(readFileSync(join(root, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/settings/VeraShare.kt"), "utf8"), /embedded debrid tokens/);
    assert.equal(JSON.parse(readFileSync(join(root, "app/package.json"), "utf8")).build.publish.private, false);

    assert.ok(existsSync(join(root, ".github/workflows/ci.yml")));
    const ci = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
    assert.match(ci, /pull_request:/);
    assert.match(ci, /contents:\s*read/);
    assert.doesNotMatch(ci, /\$\{\{\s*secrets\./);

    assert.ok(existsSync(join(root, "PRIVACY.md")));
    const privacy = readFileSync(join(root, "PRIVACY.md"), "utf8");
    assert.match(privacy, /api\.strem\.io\/api\/getUser/);
    assert.match(privacy, /embedded debrid tokens/i);
    assert.match(privacy, /120 days/);

    assert.ok(existsSync(join(root, "SECURITY.md")));
    const security = readFileSync(join(root, "SECURITY.md"), "utf8");
    assert.match(security, /Private Vulnerability Reporting/i);
  });
});
