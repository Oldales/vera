// Viewers on a new device (vera/patch.mjs section 16), on dx.bi's own sync service (tools/profile-sync)
// with its SQLite stand-in: the computer has two viewers and a Home layout each; a phone signed in to
// the same account with only its first viewer must receive them, and must not replace them.
//   VERA_BUILD=<dx.bi checkout after vera/patch.mjs> node --test "vera/test/*.test.mjs"
// Skipped without VERA_BUILD, or when the build skipped section 16 (a WARNING in vera-report.txt).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import { syncEnv } from "../sync-env.mjs";
import { repoRoot as _veraRepoRoot } from "../repo.mjs";

const plain = (x) => JSON.parse(JSON.stringify(x)); // values made in the vm context, compared as plain ones

const root = (process.env.VERA_BUILD || _veraRepoRoot) ? resolve((process.env.VERA_BUILD || _veraRepoRoot)) : null;
const source = root && existsSync(join(root, "dxbi.plugin.js")) ? readFileSync(join(root, "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n") : "";
const skip = !root ? "VERA_BUILD not set" : !source.includes("// Vera: the first exchange only receives") ? "this build has no Vera sync change (see vera-report.txt)" : false;

const part = (from, to) => {
  const a = source.indexOf(from), b = source.indexOf(to, a);
  assert.ok(a > 0 && b > a, `dx.bi changed its plugin: ${from.trim()} not found`);
  return source.slice(a, b);
};

// One device: dx.bi's SYNCED/syncMerge/cloudSync code, with its own store, viewers and localStorage
function device(name, data, sent, service) {
  const local = new Map([["profile", JSON.stringify({ auth: { key: "key-u1", user: { _id: "u1" } } })]]);
  const fallback = { list: [{ id: "main", name: "Me" }], current: "main" };
  const noop = { apply() {}, load() {}, reset() {}, switched() {}, flush() {}, render() {}, el: null };
  const fetch = async (url, init) => {
    if (String(url) === "https://api.strem.io/api/getUser") return new Response(JSON.stringify({ result: { _id: "u1", email: "u1@example.com" } }));
    sent.push({ device: name, keys: JSON.parse(init.body).entries.map((e) => e.k) });
    return service.fetch(new Request("https://sync.example/sync", { method: "POST", headers: { ...init.headers, Origin: "https://web.stremio.com" }, body: init.body }), service.env);
  };
  const ctx = {
    __VERA_SYNC_ENDPOINT__: "https://sync.example.test/sync",
    store: { data, put(k, e) { data[k] = e; }, saveLocal() {}, get: (k, f) => (data[k] ? data[k].v : f), set(k, v) { data[k] = { t: Date.now(), v }; } },
    settings: { profileSync: true },
    viewers: { list: () => (data.viewers ? data.viewers.v : fallback), current: () => ({ id: "main" }) },
    viewerLibrary: noop, whoIsWatching: noop, stats: noop, restrict: noop, hero: noop, playback: noop,
    applyAccent() {}, scheduleSync() {}, log() {},
    localStorage: { getItem: (k) => (local.has(k) ? local.get(k) : null), setItem: (k, v) => local.set(k, String(v)), removeItem: (k) => local.delete(k) },
    fetch, AbortSignal, Response, Request, JSON, Object, Array, Map, Set, Date, Number, String, Math, Promise, RegExp, setTimeout: () => 0, clearTimeout() {},
    TextEncoder, TextDecoder, Uint8Array, atob, btoa, crypto: globalThis.crypto,
  };
  const code = `${part("  const SYNC_ENDPOINT", "  const cloudSync = {")}\n${part("  const cloudSync = {", "\n  // ---------------------------------------------------------------------------\n  // Viewers")}\ncloudSync`;
  return Object.assign(vm.runInNewContext(code, ctx), {
    signOut() { local.delete("profile"); },
  });
}

describe("Viewers on a new device (patch section 16)", { skip }, () => {
  test("a sync reply received after sign-out cannot apply the old account's viewers", async () => {
    const data = {};
    const sent = [];
    let phone;
    phone = device("phone", data, sent, {
      fetch() {
        phone.signOut();
        return new Response(JSON.stringify({
          now: Date.now(),
          entries: [{ k: "viewers", t: Date.now(), v: { list: [{ id: "main", name: "Old account" }], current: "main" } }],
        }));
      },
    });
    await phone.run();
    assert.equal(sent.length, 1);
    assert.equal(data.viewers, undefined);
    assert.equal(phone.local("vera.syncSince:u1"), null);
  });

  test("a phone with one viewer receives the account's viewers and Home layouts, and replaces nothing", async () => {
    const { default: worker } = await import(pathToFileURL(join(root, "tools/profile-sync/worker.js")));
    const { d1 } = await import(pathToFileURL(join(root, "tools/profile-sync/d1-sqlite.mjs")));
    const service = { fetch: (req, env) => worker.fetch(req, env), env: syncEnv(d1()) };
    const sent = [];
    // the service checks the session with Stremio: answered here, never sent out
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (String(url) === "https://api.strem.io/api/getUser") return new Response(JSON.stringify({ result: { _id: "u1", email: "u1@example.com" } }));
      throw new Error(`the test reached the network: ${url}`);
    };
    try {

    // the computer: Me and Sam, a Home layout each, already sent to the account
    const t = Date.now() - 60000;
    const pcData = {
      viewers: { t, v: { list: [{ id: "main", name: "Me" }, { id: "vsam", name: "Sam" }], current: "main" } },
      "homeLayout:main": { t, v: { order: ["a/movie/x"], hidden: ["b/movie/y"], names: { "a/movie/x": "Films for you" } } },
      "homeLayout:vsam": { t, v: { order: [], hidden: ["a/movie/x"], names: {} } },
    };
    const pc = device("pc", pcData, sent, service);
    for (const k of Object.keys(pcData)) pc.dirty.add(k);
    await pc.run(); // first exchange: receives only
    await pc.run(); // then sends
    assert.deepEqual(sent.map((s) => s.keys.length), [0, 3], "the computer's first exchange only receives, then it sends");

    // the phone: signed in, only its first viewer, which it saved just now (newer than the computer's list)
    const phoneData = { viewers: { t: Date.now(), v: { list: [{ id: "main", name: "Me" }], current: "main" } } };
    const phone = device("phone", phoneData, sent, service);
    assert.equal(phone.on(), true, "one viewer, signed in: the phone syncs");
    phone.dirty.add("viewers");
    await phone.run();
    assert.deepEqual(sent.at(-1), { device: "phone", keys: [] }, "the phone's first exchange sends nothing");
    assert.deepEqual(plain(phoneData.viewers.v.list.map((v) => v.id)), ["main", "vsam"], "the phone now knows Sam");
    assert.equal(phoneData["homeLayout:main"].v.names["a/movie/x"], "Films for you", "and Me's Home layout");
    assert.deepEqual(plain(phoneData["homeLayout:vsam"].v.hidden), ["a/movie/x"], "and Sam's");

    // whatever the phone sends next, the account keeps both viewers
    await phone.run();
    const pc2Data = {};
    const pc2 = device("pc2", pc2Data, sent, service);
    await pc2.run();
    assert.deepEqual(plain(pc2Data.viewers.v.list.map((v) => v.id)).sort(), ["main", "vsam"], "the account still has both viewers");
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
