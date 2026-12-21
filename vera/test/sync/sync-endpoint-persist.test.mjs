// Step 0.1 transition: persisting the active private vera-sync URL on already-synced devices
// without pinning fresh/unsynced installs or overwriting any explicit override.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { repoRoot } from "../repo.mjs";

const source = readFileSync(join(repoRoot, "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n");
const part = (from, to) => {
  const a = source.indexOf(from);
  const b = source.indexOf(to, a);
  assert.ok(a > 0 && b > a, `plugin slice not found: ${from.trim()}`);
  return source.slice(a, b);
};

const ACTIVE_PRIVATE_ENDPOINT = "https://sync.example.test/sync";

function makeDevice({
  signedIn = true,
  accountId = "u1",
  profileSync = true,
  initialLocal = {},
  fetchImpl = null,
  builtInEndpoint = ACTIVE_PRIVATE_ENDPOINT,
} = {}) {
  const local = new Map(Object.entries(initialLocal));
  if (signedIn && !local.has("profile")) {
    local.set("profile", JSON.stringify({ auth: { key: `key-${accountId}`, user: { _id: accountId } } }));
  }
  const data = {};
  const fallback = { list: [{ id: "main", name: "Me" }], current: "main" };
  const noop = { apply() {}, load() {}, reset() {}, switched() {}, flush() {}, render() {}, el: null };
  const store = {
    data,
    put(k, e) { data[k] = e; },
    saveLocal() {},
    markReset() {},
    get: (k, f) => (data[k] ? data[k].v : f),
    set(k, v) { data[k] = { t: Date.now(), v }; },
  };
  const ctx = {
    __VERA_SYNC_ENDPOINT__: builtInEndpoint,
    store,
    settings: { profileSync },
    viewers: { list: () => (data.viewers ? data.viewers.v : fallback), current: () => ({ id: "main" }) },
    viewerLibrary: noop,
    whoIsWatching: noop,
    stats: noop,
    restrict: noop,
    hero: noop,
    playback: noop,
    applyAccent() {},
    scheduleSync() {},
    log() {},
    document: { hidden: false, addEventListener() {}, removeEventListener() {} },
    window: { addEventListener() {}, removeEventListener() {} },
    navigator: { userAgent: "" },
    localStorage: {
      getItem: (k) => (local.has(k) ? local.get(k) : null),
      setItem: (k, v) => local.set(k, String(v)),
      removeItem: (k) => local.delete(k),
      get length() { return local.size; },
      key: (i) => [...local.keys()][i] ?? null,
    },
    fetch: fetchImpl || (async () => new Response(JSON.stringify({ now: Date.now(), entries: [] }), { status: 200 })),
    AbortSignal,
    Response,
    Request,
    JSON,
    Object,
    Array,
    Map,
    Set,
    Date,
    Number,
    String,
    Math,
    Promise,
    RegExp,
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    TextEncoder,
    TextDecoder,
    Uint8Array,
    atob,
    btoa,
    crypto: globalThis.crypto,
  };
  const code = `${part("  const SYNC_ENDPOINT", "  const cloudSync = {")}\n${part("  const cloudSync = {", "\n  // ---------------------------------------------------------------------------\n  // Viewers")}\ncloudSync`;
  const cloudSync = vm.runInNewContext(code, ctx);
  return { cloudSync, local };
}

describe("Step 0.1 private vera-sync endpoint persistence", () => {
  test("already-synced device persists active SYNC_ENDPOINT on reconcileAccount / start without needing a network call", () => {
    const { cloudSync, local } = makeDevice({
      initialLocal: {
        "dxbi.syncAccount": "u1",
        "vera.syncSince:u1": String(Date.now() - 60000),
      },
    });

    cloudSync.start();
    assert.equal(local.get("vera.syncEndpoint"), ACTIVE_PRIVATE_ENDPOINT);
  });

  test("device that completes a successful sync persists active SYNC_ENDPOINT", async () => {
    const { cloudSync, local } = makeDevice({
      fetchImpl: async () => new Response(JSON.stringify({ now: 1734600000000, entries: [] }), { status: 200 }),
    });

    assert.equal(local.has("vera.syncEndpoint"), false);
    await cloudSync.run();
    assert.equal(local.get("vera.syncSince:u1"), "1734600000000");
    assert.equal(local.get("vera.syncEndpoint"), ACTIVE_PRIVATE_ENDPOINT);
  });

  test("fresh unsynced device (signed out, signed in before sync, sync disabled, or failed sync) does NOT get pinned", async () => {
    // Signed out / guest install
    const guest = makeDevice({ signedIn: false });
    guest.cloudSync.start();
    assert.equal(guest.local.has("vera.syncEndpoint"), false);

    // Signed in, never synced (no vera.syncSince:<id>)
    const freshSignedIn = makeDevice({ signedIn: true });
    freshSignedIn.cloudSync.start();
    assert.equal(freshSignedIn.local.has("vera.syncEndpoint"), false);

    // Signed in with syncSince === "0" (reset / not yet synced)
    const zeroCursor = makeDevice({
      signedIn: true,
      initialLocal: { "dxbi.syncAccount": "u1", "vera.syncSince:u1": "0" },
    });
    zeroCursor.cloudSync.reconcileAccount();
    assert.equal(zeroCursor.local.has("vera.syncEndpoint"), false);

    // Signed in with profileSync disabled
    const syncOff = makeDevice({ signedIn: true, profileSync: false });
    syncOff.cloudSync.start();
    await syncOff.cloudSync.run();
    assert.equal(syncOff.local.has("vera.syncEndpoint"), false);

    // Signed in, first sync attempt fails (HTTP 500)
    const failedFirst = makeDevice({
      signedIn: true,
      fetchImpl: async () => new Response("error", { status: 500 }),
    });
    await failedFirst.cloudSync.run();
    assert.equal(failedFirst.local.has("vera.syncEndpoint"), false);
  });

  test("existing explicit override is preserved across reconcileAccount, start, and successful sync", async () => {
    const customUrl = "https://my-selfhosted-sync.example.com/sync";
    const { cloudSync, local } = makeDevice({
      initialLocal: {
        "dxbi.syncAccount": "u1",
        "vera.syncSince:u1": String(Date.now() - 60000),
        "vera.syncEndpoint": customUrl,
      },
      fetchImpl: async () => new Response(JSON.stringify({ now: Date.now(), entries: [] }), { status: 200 }),
    });

    cloudSync.start();
    assert.equal(local.get("vera.syncEndpoint"), customUrl);
    await cloudSync.run();
    assert.equal(local.get("vera.syncEndpoint"), customUrl);

    // Also preserves an explicit "off" sentinel override
    const offOverride = makeDevice({
      initialLocal: {
        "dxbi.syncAccount": "u1",
        "vera.syncSince:u1": String(Date.now() - 60000),
        "vera.syncEndpoint": "off",
      },
    });
    offOverride.cloudSync.reconcileAccount();
    assert.equal(offOverride.local.get("vera.syncEndpoint"), "off");
  });

  test("persisted endpoint survives sign-out so re-login on a future public build stays on private vera-sync", () => {
    const { cloudSync, local } = makeDevice({
      initialLocal: {
        "dxbi.syncAccount": "u1",
        "vera.syncSince:u1": String(Date.now() - 60000),
      },
    });
    cloudSync.reconcileAccount();
    assert.equal(local.get("vera.syncEndpoint"), ACTIVE_PRIVATE_ENDPOINT);

    local.delete("profile");
    cloudSync.onSignOut();
    assert.equal(local.get("vera.syncEndpoint"), ACTIVE_PRIVATE_ENDPOINT);
  });
});
