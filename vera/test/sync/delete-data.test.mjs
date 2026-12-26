// "Delete my data": the sync Worker's /delete route on the real worker.js with Node's SQLite, and the app's side of it
// (dxbi.plugin.js, veraDeleteData) against that same Worker. The rules are proved in vera/proofs/DeleteDataSpec.lean.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import { createHash } from "node:crypto";
import { syncEnv } from "../sync-env.mjs";
import { repoRoot, withAccountGlobals } from "../repo.mjs";

const root = process.env.VERA_BUILD ? resolve(process.env.VERA_BUILD) : repoRoot;
const ENDPOINT = "https://sync.example.test/sync";
const USERS = {
  alex: { _id: "alex", email: "alex@example.com" },
  sam: { _id: "sam", email: "sam@example.com" },
  jo: { _id: "jo", email: "jo@example.com" },
  kid: { _id: "kid", parent_id: "sam", email: "kid@example.com" },
  sam2: { _id: "sam", email: "sam@example.com" }, // (sam, signed in again)
};
const ADDON = "https://aiostreams.example/SECRETKEY/manifest.json";
const ADDON_HASH = createHash("sha256").update(ADDON).digest("hex");
const makeCodeId = (seed) => createHash("sha256").update(String(seed)).digest("hex").slice(0, 32);
const makePub = (seed) => "B" + Buffer.alloc(64, seed).toString("base64url").slice(0, 86);
const makeNonce = (seed) => Buffer.alloc(32, seed).toString("base64url");
const makeCommit = (pub, nonce) => createHash("sha256").update(`vera-share-commit-v2|${pub}|${nonce}`).digest("hex");
const makeIv = (seed) => Buffer.alloc(12, seed).toString("base64url");
const makeCt = (seed) => Buffer.alloc(48, seed).toString("base64url");
const sharePreview = (ownerName) => ({
  name: ownerName, keep: true, home: true, settings: true,
  addons: [{ name: "AIOStreams", host: "aiostreams.example", types: ["movie"] }],
});

async function server(fn) {
  const { default: worker } = await import(pathToFileURL(join(root, "tools/profile-sync/worker.js")));
  const { d1 } = await import(pathToFileURL(join(root, "tools/profile-sync/d1-sqlite.mjs")));
  const env = syncEnv(d1()), saved = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "https://api.strem.io/api/getUser");
    const user = USERS[JSON.parse(init.body).authKey];
    return new Response(JSON.stringify(user ? { result: user } : { error: "invalid" }));
  };
  const post = async (who, path, body) => {
    const r = await worker.fetch(new Request("https://sync.example.test" + path, {
      method: "POST",
      headers: { ...(who ? { Authorization: "Stremio " + who } : {}), "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }), env);
    return { status: r.status, body: await r.json() };
  };
  const ask = (who, body) => post(who, "/share", body);
  const erase = (who, body = { confirm: "delete" }) => post(who, "/delete", body);
  const rows = async (sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results;
  const tables = async () => (await rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")).map((t) => t.name);
  const columns = (table) => rows(`PRAGMA table_info(${table})`);
  /** One row for the account in every table that has an account column, so a table added later is covered too. */
  const fill = async (account) => {
    for (const table of await tables()) {
      const cols = await columns(table);
      if (!cols.some((c) => c.name === "account")) continue;
      if ((await rows(`SELECT 1 FROM ${table} WHERE account = ?`, account)).length) continue;
      const use = cols.filter((c) => !(table === "logs" && c.name === "id"));
      await env.DB.prepare(`INSERT INTO ${table} (${use.map((c) => c.name).join(", ")}) VALUES (${use.map(() => "?").join(", ")})`)
        .bind(...use.map((c) => (c.name === "account" ? account : c.type === "INTEGER" ? 1 : "x"))).run();
    }
  };
  /** How many rows each table with an account column has for the account. */
  const count = async (account) => {
    const out = {};
    for (const table of await tables()) {
      if (!(await columns(table)).some((c) => c.name === "account")) continue;
      out[table] = (await rows(`SELECT COUNT(*) AS n FROM ${table} WHERE account = ?`, account))[0].n;
    }
    return out;
  };
  /** `member` uses `owner`'s setup via Share v2; `added`: addon URLs (hashed as in Share v2) their Vera put into their Stremio account. */
  const link = async (owner, member, added = null) => {
    const codeId = makeCodeId(`${owner}-${member}-${Math.random()}`);
    const ownerPub = makePub(1), ownerNonce = makeNonce(2), memberPub = makePub(3);
    const made = await ask(owner, { op: "code", codeId, ownerCommit: makeCommit(ownerPub, ownerNonce), preview: sharePreview(owner.toUpperCase()) });
    assert.equal(made.status, 200);
    assert.equal((await ask(member, { op: "peek", codeId })).status, 200);
    assert.equal((await ask(member, { op: "claim", codeId, memberPub, name: member.toUpperCase(), viewer: "main" })).status, 200);
    assert.equal((await ask(owner, { op: "reveal", codeId, ownerPub, ownerNonce, memberPub })).status, 200);
    assert.equal((await ask(owner, { op: "approve", codeId, memberPub, iv: makeIv(4), ciphertext: makeCt(5) })).status, 200);
    if (added) {
      const hashed = added.map((u) => createHash("sha256").update(u).digest("hex"));
      await env.DB.prepare("UPDATE share_links SET added = ?, pulled = 1, pulled_rev = 1 WHERE owner = ? AND member = ?")
        .bind(JSON.stringify(hashed), owner, member).run();
    }
    return codeId;
  };
  /** The member's Vera has taken the addons of a setup that stopped off their Stremio account. */
  const takenOff = async (member, owner) => {
    const { since } = (await ask(member, { op: "pull" })).body.from.find((f) => f.owner === owner);
    const { body: { token } } = await ask(member, { op: "lock", owner, since, stopped: true });
    const left = await ask(member, { op: "leave", owner, since, token });
    await ask(member, { op: "unlock", token });
    return left;
  };
  try { await fn({ worker, env, post, ask, erase, rows, tables, columns, fill, count, link, takenOff }); } finally { globalThis.fetch = saved; }
}

describe("Delete my data: the Worker", () => {
  test("every table with the account in it is emptied for that account only", () => server(async ({ env, erase, fill, count, rows }) => {
    await fill("alex");
    await fill("sam");
    await env.DB.prepare("INSERT INTO share_tries(scope, hour, n) VALUES ('acct:alex', 1, 3)").run();
    const before = await count("sam");
    assert.ok(Object.keys(before).length >= 11, "the fixture fills every table with an account column");
    for (const [table, n] of Object.entries(await count("alex"))) assert.ok(n > 0, table);

    assert.deepEqual(await erase("alex"), { status: 200, body: { ok: true, deleted: true, pending: 0 } });

    assert.equal((await rows("SELECT n FROM share_tries WHERE scope = 'acct:alex'"))[0]?.n, 3, "the counter that stops code guessing stays (it runs out by itself)");
    for (const [table, n] of Object.entries(await count("alex"))) assert.equal(n, 0, `${table} still has rows`);
    assert.deepEqual(await count("sam"), before, "another account keeps everything");
  }));

  test("what was synced is gone for a device that asks again, and a second delete is fine", () => server(async ({ post, erase }) => {
    const put = await post("alex", "/sync", { since: 0, entries: [{ k: "watchMarks:main", t: 5, v: { a: 1 } }] });
    assert.equal(put.status, 200);
    assert.equal((await post("alex", "/sync", { since: 0, entries: [] })).body.entries.length, 1);
    assert.equal((await erase("alex")).status, 200);
    assert.equal((await erase("alex")).status, 200);
    assert.deepEqual((await post("alex", "/sync", { since: 0, entries: [] })).body.entries, []);
  }));

  test("only the signed-in account, and only with the word", () => server(async ({ erase, fill, count, worker, env }) => {
    await fill("alex");
    const before = await count("alex");
    for (const body of [{}, { confirm: true }, { confirm: "yes" }, [], null, "not json"]) assert.equal((await erase("alex", body)).status, 400, JSON.stringify(body));
    assert.equal((await erase("alex", { confirm: "delete", more: "x".repeat(2000) })).status, 413);
    assert.equal((await erase(null)).status, 401);
    assert.equal((await erase("nobody")).status, 401);
    assert.equal((await erase("sam", { confirm: "delete", account: "alex" })).status, 200, "an account in the body is not read");
    const got = await worker.fetch(new Request("https://sync.example.test/delete", { headers: { Authorization: "Stremio alex" } }), env);
    assert.equal(got.status, 405);
    assert.deepEqual(await count("alex"), before);
  }));

  test("a Stremio profile of the account can't delete what all of them share", () => server(async ({ erase, fill, count }) => {
    await fill("sam");
    const before = await count("sam");
    const { status, body } = await erase("kid");
    assert.equal(status, 403);
    assert.equal(body.reason, "mainProfile");
    assert.ok(!body.deleted);
    assert.deepEqual(await count("sam"), before);
    USERS.own = { _id: "sam", parent_id: "sam" };
    try { assert.equal((await erase("own")).status, 200, "an account that names itself as its parent is the main one"); } finally { delete USERS.own; }
    assert.equal((await count("sam")).sync_accounts, 0);
  }));

  test("an owner's delete ends their setup, and the member still learns which addons to take off", () => server(async ({ erase, ask, rows, link, takenOff }) => {
    await link("alex", "sam", [ADDON]);
    await link("alex", "jo");
    assert.equal((await erase("alex")).status, 200);
    assert.deepEqual(await rows("SELECT * FROM share_codes"), []);
    assert.deepEqual(await rows("SELECT * FROM share_envelopes"), []);
    const left = await rows("SELECT * FROM share_links");
    assert.deepEqual(left.map((l) => l.member), ["sam"], "a link with nothing to take off goes at once");
    assert.ok(left[0].stopped > 0);
    const { from } = (await ask("sam", { op: "pull" })).body;
    assert.equal(from.length, 1);
    assert.ok(from[0].stopped, "sam's Vera sees the setup has stopped");
    assert.ok(!JSON.stringify(from).includes("ALEX"), "the owner's name is gone");
    assert.equal((await takenOff("sam", "alex")).status, 200);
    assert.deepEqual(await rows("SELECT * FROM share_links"), [], "and then the last row goes");
  }));

  test("a member's delete says when addons are still in their Stremio account, without their name", () => server(async ({ erase, ask, rows, link }) => {
    await link("alex", "sam", [ADDON]);
    assert.deepEqual((await erase("sam")).body, { ok: true, deleted: true, pending: 1 });
    const [left] = await rows("SELECT * FROM share_links");
    assert.deepEqual([left.name, left.email], ["", ""]);
    assert.ok(left.stopped > 0);
    assert.deepEqual((await ask("alex", { op: "links" })).body.links.filter((l) => !l.stopped), [], "the owner no longer sees them");
    assert.deepEqual(await rows("SELECT * FROM share_envelopes"), [], "pending encrypted envelopes are purged");
    assert.ok(!JSON.stringify([await rows("SELECT * FROM share_links"), await rows("SELECT * FROM share_codes")]).includes("sam@"), "no e-mail is left");
  }));

  test("a code someone used stays unusable after they delete their data", () => server(async ({ erase, ask, link, rows }) => {
    const codeId = await link("alex", "sam");
    assert.equal((await erase("sam")).status, 200);
    assert.equal((await ask("alex", { op: "codeState", codeId })).body.state, "denied", "the owner doesn't see it as waiting");
    assert.equal((await ask("jo", { op: "peek", codeId })).status, 410);
    assert.equal((await ask("jo", { op: "claim", codeId, memberPub: makePub(9), name: "JO", viewer: "main" })).status, 410);
    assert.deepEqual(await rows("SELECT * FROM share_links"), []);
    assert.ok(!(await rows("SELECT * FROM share_codes")).some((c) => c.used_by === "sam"));
  }));

  test("an owner with twenty members deletes everything in one small batch", () => server(async ({ env, erase, rows }) => {
    const run = (sql, ...args) => env.DB.prepare(sql).bind(...args).run();
    for (let i = 0; i < 20; i++) {
      await run("INSERT INTO share_links(owner, member, name, email, owner_name, viewer, keep, allow_home, allow_settings, since, rev, added) VALUES ('alex', ?, 'M', 'm', 'A', 'main', 1, 0, 0, 7, 1, '[]')", "m" + i);
      await run("INSERT INTO share_envelopes(owner, member, since, rev, iv, ciphertext, at) VALUES ('alex', ?, 7, 1, ?, ?, 7)", "m" + i, makeIv(1), makeCt(2));
    }
    // (D1's own limit is 50 statements in a request on its free plan)
    let asked = 0;
    const { prepare, batch } = env.DB;
    const counted = (st) => new Proxy(st, { get: (t, k) => (k === "bind" ? (...a) => counted(t.bind(...a)) : k === "run" || k === "all" ? () => { asked++; return t[k](); } : t[k]) });
    env.DB.prepare = (sql) => counted(prepare(sql));
    env.DB.batch = (list) => { asked += list.length; return batch(list); };
    try { assert.equal((await erase("alex")).status, 200); } finally { Object.assign(env.DB, { prepare, batch }); }
    assert.ok(asked < 50, `${asked} statements`);
    assert.deepEqual(await rows("SELECT * FROM share_envelopes"), []);
    assert.deepEqual(await rows("SELECT * FROM share_links"), []);
  }));

  test("a server without the newest tables still deletes what it has", () => server(async ({ env, erase, fill, count, tables }) => {
    await fill("alex");
    for (const table of (await tables()).filter((t) => /^(diary|share)_/.test(t)).reverse()) await env.DB.prepare(`DROP TABLE ${table}`).run();
    assert.deepEqual((await erase("alex")).body, { ok: true, deleted: true, pending: 0 });
    for (const [table, n] of Object.entries(await count("alex"))) assert.equal(n, 0, table);
  }));

  test("a server with only some of the share tables doesn't say deleted", () => server(async ({ env, erase, fill, count, link }) => {
    await link("alex", "sam", [ADDON]);
    await fill("alex");
    const before = await count("alex");
    await env.DB.prepare("DROP TABLE share_envelopes").run();
    assert.equal((await erase("alex")).status, 503);
    assert.deepEqual(await count("alex"), before);
  }));

  test("a delete that fails halfway deletes nothing", () => server(async ({ env, erase, fill, count }) => {
    await fill("alex");
    const before = await count("alex");
    await env.DB.prepare("CREATE TRIGGER no_delete BEFORE DELETE ON diary_markers BEGIN SELECT RAISE(ABORT, 'no'); END").run();
    assert.deepEqual(await erase("alex"), { status: 503, body: { error: "Deleting is unavailable right now. Try again." } });
    assert.deepEqual(await count("alex"), before);
  }));
});

// ---- The app's side ----

const plugin = readFileSync(join(root, "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n");
const part = (from, to) => {
  const a = plugin.indexOf(from), b = plugin.indexOf(to, a);
  assert.ok(a > 0 && b > a, `plugin slice not found: ${from.trim()}`);
  return plugin.slice(a, b);
};

function device({ account = "alex", settings = {}, data: given = {}, builtIn = ENDPOINT, fetch, canManage = true, saveFails = null, tv = false } = {}) {
  const local = new Map();
  // (as in Stremio, a profile of an account has its own key: kid is one of sam's)
  const signIn = (key) => local.set("profile", JSON.stringify({ auth: { key, user: { _id: USERS[key]._id, parent_id: USERS[key].parent_id } } }));
  signIn(account);
  const data = structuredClone(given), file = { profileSync: true, ...settings }, timers = [], alerts = [], hooks = {};
  const noop = { apply() {}, load() {}, reset() {}, switched() {}, flush() {}, render() {}, ensure() {}, el: null };
  const answers = [], shown = [];
  const ctx = {
    core: () => ({}),
    document: { createElement: () => ({ style: {}, setAttribute() {}, remove() { shown.push("gone"); } }), body: { appendChild: (el) => shown.push(el.textContent) } },
    __VERA_SYNC_ENDPOINT__: builtIn, IN_TV: tv, hooks, file, saveFails,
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
    window: { StremioEnhancedAPI: { showAlert: async (...args) => { alerts.push(args); return answers.length ? answers.shift() : 0; } } },
    localStorage: {
      getItem: (k) => (local.has(k) ? local.get(k) : null),
      setItem: (k, v) => local.set(k, String(v)),
      removeItem: (k) => local.delete(k),
      get length() { return local.size; },
      key: (i) => [...local.keys()][i] ?? null,
    },
    fetch,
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
  saveSetting: async (k, v) => { if (saveFails && saveFails(k, v)) throw new Error("disk full"); file[k] = v; settingsSaved({ ...file }); },
  getSetting: async (k) => (Object.prototype.hasOwnProperty.call(file, k) ? file[k] : null),
};
${part("  const SYNC_ENDPOINT", "  const cloudSync = {")}
${part("  const cloudSync = {", "\n  // ---------------------------------------------------------------------------\n  // Viewers")}
${part("  const veraShare = {", "/* VERA:END vera/sync/share.js */")}
Object.assign(settings, normalise(file));
({ settings, cloudSync, veraShare, veraDeleteData, veraDeleteDataPrompt })`;
  const dev = vm.runInNewContext(code, withAccountGlobalsOnly(ctx));
  hooks.changed = (k) => dev.cloudSync.changed(k);
  dev.veraShare.canManage = () => canManage;
  /** Runs every timer that is waiting, a few times over: anything a device would still send, it sends now. */
  const settle = async () => {
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => setImmediate(r));
      for (const t of timers.splice(0)) t.fn();
    }
  };
  return { ...dev, data, local, file, settle, signIn, alerts, answers, shown, set: (k, v) => ctx.store.set(k, v) };
}
// (the slice makes accountSession and workerTransport itself: only the shared lists are missing)
function withAccountGlobalsOnly(ctx) {
  withAccountGlobals(ctx);
  delete ctx.accountSession;
  delete ctx.workerTransport;
  return ctx;
}
/** The device's fetch, straight into the Worker. `on(path, body)` can answer or wait first. */
const through = ({ worker, env }, sent = [], on = null) => async (url, init) => {
  const path = new URL(url).pathname;
  sent.push(path);
  const own = on && await on(path, JSON.parse(init.body), () => worker.fetch(new Request(url, { method: "POST", headers: init.headers, body: init.body }), env));
  return own || worker.fetch(new Request(url, { method: "POST", headers: init.headers, body: init.body }), env);
};
/** `through`, with the Stremio account's addons as api.strem.io keeps them. `box.addons`: the account's own; `box.kid`: its profile's */
const withStremio = (s, box, sent = [], on = null) => {
  const worker = through(s, sent, on);
  return async (url, init) => {
    if (!url.startsWith("https://api.strem.io/")) return worker(url, init);
    const body = JSON.parse(init.body), op = url.split("/").at(-1);
    sent.push(`${op} ${body.authKey}`);
    const own = on && await on(op, body);
    if (own) return own;
    const whose = body.authKey === "kid" ? "kid" : "addons";
    if (op === "addonCollectionSet") { box[whose] = body.addons; return new Response('{"result":{"success":true}}'); }
    return new Response(JSON.stringify({ result: { addons: box[whose] } }));
  };
};
const addon = (transportUrl) => ({ transportUrl, manifest: { id: transportUrl, name: "A", types: [] }, flags: {} });
const OWN = "https://mine.example/manifest.json";
const urls = (box) => box.addons.map((a) => a.transportUrl);
const BORROWED = JSON.stringify({ account: "sam", tmdbKey: { v: "k", from: "ALEX", owner: "alex" } });
const plain = (v) => JSON.parse(JSON.stringify(v));
/** The device sends what it has, as it does by itself after a change. */
const upload = async (s, dev, account = "alex") => {
  await dev.cloudSync.run();
  await dev.settle();
  assert.ok((await s.count(account)).sync_accounts > 0, "there is something to delete");
};
const watched = () => ({ "watchMarks:main": { t: Date.now(), v: { watched: 3 } } });

describe("Delete my data: the app", () => {
  test("a Stremio profile of the account is told to switch, and nothing changes", () => server(async (s) => {
    const sent = [], dev = device({ account: "kid", fetch: through(s, sent), data: watched() });
    await upload(s, dev, "sam");
    const before = await s.count("sam");
    for (const action of ["show", "delete"]) assert.match((await dev.veraDeleteData(action, "sam")).error, /main Stremio profile/);
    await dev.veraDeleteDataPrompt();
    assert.match(dev.alerts.at(-1)[2], /main Stremio profile/);
    assert.ok(!sent.includes("/delete"));
    assert.equal(dev.file.profileSync, true, "Cloud sync stays on");
    assert.deepEqual(await s.count("sam"), before);
  }));

  test("asks first, deletes, turns Cloud sync off, and nothing is sent again", () => server(async (s) => {
    const sent = [], dev = device({ fetch: through(s, sent), data: watched() });
    await upload(s, dev);

    const info = plain(await dev.veraDeleteData("show"));
    assert.equal(info.account, "alex");
    assert.equal(info.server, "sync.example.test");
    assert.ok((await s.count("alex")).sync_accounts > 0, "showing it deletes nothing");

    assert.deepEqual(plain(await dev.veraDeleteData("delete", info.account)), { deleted: true, pending: 0 });
    assert.equal(dev.file.profileSync, false);
    assert.equal((await s.count("alex")).sync_accounts, 0);
    sent.length = 0;
    dev.set("watchMarks:main", { watched: 4 });
    await dev.settle();
    assert.deepEqual(sent, [], "a change after the delete stays on the device");
    assert.equal((await s.count("alex")).sync_accounts, 0);
    assert.ok(dev.data["watchMarks:main"], "what is on the device stays");
  }));

  test("Cloud sync turned on again starts over with a full copy", () => server(async (s) => {
    const dev = device({ fetch: through(s), data: watched() });
    await upload(s, dev);
    await dev.veraDeleteData("delete", "alex");
    dev.settings.profileSync = true;
    dev.cloudSync.onToggle(true);
    await dev.settle();
    await dev.cloudSync.run();
    assert.ok(s.env.DB.dump().some((e) => e.account === "alex" && e.k === "watchMarks:main"));
  }));

  test("an upload that is on its way lands before the delete", () => server(async (s) => {
    let release, started, holding = false;
    const hold = new Promise((r) => { release = r; }), going = new Promise((r) => { started = r; });
    const sent = [];
    const dev = device({ data: watched(), fetch: through(s, sent, async (path, body) => {
      if (holding && path === "/sync" && body.entries?.length) { started(); await hold; }
    }) });
    await upload(s, dev);
    holding = true;
    dev.set("watchMarks:main", { watched: 9 });
    const pushing = dev.settle();
    await going;
    const deleting = dev.veraDeleteData("delete", "alex");
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    assert.ok(!sent.includes("/delete"), "the delete waits for it");
    release();
    assert.equal((await deleting).deleted, true);
    await pushing;
    await dev.settle();
    assert.equal(sent.at(-1), "/delete", "nothing is sent after it");
    assert.equal((await s.count("alex")).sync_accounts, 0);
  }));

  test("works with Cloud sync already off", () => server(async (s) => {
    await s.fill("alex");
    const dev = device({ fetch: through(s), settings: { profileSync: false } });
    assert.equal((await dev.veraDeleteData("delete", "alex")).deleted, true);
    assert.equal((await s.count("alex")).sync_accounts, 0);
    assert.equal(dev.file.profileSync, false);
  }));

  test("a server that can't delete yet: nothing is deleted and Cloud sync is on again", () => server(async (s) => {
    const dev = device({ data: watched(), fetch: through(s, [], async (path) => (path === "/delete" ? new Response('{"error":"not found"}', { status: 404 }) : null)) });
    await upload(s, dev);
    const { error, syncOff } = await dev.veraDeleteData("delete", "alex");
    assert.match(error, /needs an update\. Nothing was deleted\./);
    assert.equal(syncOff, undefined);
    assert.equal(dev.file.profileSync, true);
    assert.ok((await s.count("alex")).sync_accounts > 0);
  }));

  test("a change the server had no room for still waits here after a refused delete", () => server(async (s) => {
    let open, reading;
    const gate = new Promise((r) => { open = r; }), read = new Promise((r) => { reading = r; });
    let hold = false;
    const dev = device({ data: watched(), fetch: through(s, [], async (path, body, go) => {
      if (path === "/delete") { open(); await new Promise((r) => setTimeout(r, 20)); return new Response('{"error":"not found"}', { status: 404 }); }
      if (!hold || !body.entries.length) return null;
      hold = false;
      const r = await go(), answer = { ...(await r.json()), refused: ["watchMarks:main"] };
      const slow = new Response("{}", { status: 200 });
      slow.json = async () => { reading(); await gate; return answer; };
      return slow;
    }) });
    await upload(s, dev);
    hold = true;
    dev.set("watchMarks:main", { watched: 4 });
    const run = dev.cloudSync.run();
    await read;
    assert.match((await dev.veraDeleteData("delete", "alex")).error, /Nothing was deleted\./);
    await run;
    assert.equal(dev.file.profileSync, true);
    assert.ok(dev.cloudSync.dirty.has("watchMarks:main"), "it goes up again later");
  }));

  test("no clear answer: Cloud sync stays off, so a delete that did happen isn't undone", () => server(async (s) => {
    for (const lost of [async (go) => { await go(); throw new TypeError("network"); }, async () => new Response("oops", { status: 502 }), async (go) => { await go(); return new Response("<html>", { status: 200 }); }]) {
      const sent = [], dev = device({ data: watched(), fetch: through(s, sent, async (path, body, go) => (path === "/delete" ? lost(go) : null)) });
      await upload(s, dev);
      const result = await dev.veraDeleteData("delete", "alex");
      assert.match(result.error, /didn't confirm the delete/);
      assert.equal(result.syncOff, true);
      assert.equal(result.deleted, undefined);
      assert.equal(dev.file.profileSync, false);
      sent.length = 0;
      await dev.settle();
      assert.deepEqual(sent, []);
    }
  }));

  test("Cloud sync that can't be turned off stops it before anything is deleted", () => server(async (s) => {
    const sent = [], dev = device({ data: watched(), fetch: through(s, sent), saveFails: (k, v) => k === "profileSync" && v === false });
    await upload(s, dev);
    assert.match((await dev.veraDeleteData("delete", "alex")).error, /nothing was deleted/);
    assert.ok(!sent.includes("/delete"));
    assert.ok((await s.count("alex")).sync_accounts > 0);
    assert.equal(dev.settings.profileSync, true);
  }));

  test("another account signing in is never the one deleted", () => server(async (s) => {
    await s.fill("sam");
    const before = await s.count("sam"), sent = [];
    const dev = device({ fetch: through(s, sent) });
    const info = await dev.veraDeleteData("show");
    dev.signIn("sam");
    assert.match((await dev.veraDeleteData("delete", info.account)).error, /Account changed/);
    assert.match((await dev.veraDeleteData("delete")).error, /Account changed/);
    assert.ok(!sent.includes("/delete"));
    assert.equal((await s.count("sam")).sync_accounts, before.sync_accounts);
  }));

  test("another account that signs in while Cloud sync is turned off is not deleted either", () => server(async (s) => {
    await s.fill("alex");
    await s.fill("sam");
    const sent = [];
    const dev = device({ fetch: through(s, sent), saveFails: (k, v) => { if (k === "profileSync" && v === false) dev.signIn("sam"); return false; } });
    assert.match((await dev.veraDeleteData("delete", "alex")).error, /Account changed\. Nothing was deleted\./);
    assert.ok(!sent.includes("/delete"));
    assert.equal((await s.count("alex")).sync_accounts, 1);
    assert.equal((await s.count("sam")).sync_accounts, 1);
    assert.equal(dev.settings.profileSync, true);
  }));

  test("a kids or locked profile can't, and neither can someone signed out or without a server", () => server(async (s) => {
    const sent = [];
    assert.match((await device({ fetch: through(s, sent), canManage: false }).veraDeleteData("show")).error, /parental PIN/);
    assert.match((await device({ fetch: through(s, sent), canManage: false }).veraDeleteData("delete", "alex")).error, /parental PIN/);
    const out = device({ fetch: through(s, sent) });
    out.local.delete("profile");
    assert.match((await out.veraDeleteData("show")).error, /Sign in/);
    assert.match((await device({ fetch: through(s, sent), builtIn: "" }).veraDeleteData("show")).error, /no sync server/);
    assert.deepEqual(sent, []);
  }));

  for (const profileSync of [true, false]) {
    test(`a setup from someone else: its addons and keys come off once the data is deleted (Cloud sync ${profileSync ? "on" : "already off"})`, () => server(async (s) => {
      await s.link("alex", "sam", [ADDON]);
      const box = { addons: [addon(ADDON), addon(OWN)] }, sent = [];
      const dev = device({ account: "sam", fetch: withStremio(s, box, sent), settings: { profileSync, veraBorrowedKey: BORROWED } });
      assert.deepEqual(plain(await dev.veraDeleteData("delete", "sam")), { deleted: true, pending: 0 });
      assert.deepEqual(urls(box), [OWN], "only the shared addon went");
      assert.ok(sent.indexOf("/delete") < sent.indexOf("addonCollectionSet sam"), "nothing is taken off before the server deleted");
      assert.equal(dev.settings.veraBorrowedKey, "");
      assert.equal(dev.file.veraBorrowedKey, "");
      assert.equal(dev.file.profileSync, false);
      assert.deepEqual(await s.rows("SELECT * FROM share_links"), []);
      for (const [table, n] of Object.entries(await s.count("sam"))) assert.equal(n, 0, `${table}: the clean-up leaves no trace`);
    }));
  }

  test("a refusal leaves the shared setup, its addons and its keys as they were", () => server(async (s) => {
    await s.link("alex", "sam", [ADDON]);
    const before = await s.rows("SELECT * FROM share_links");
    for (const status of [401, 404, 429]) {
      const box = { addons: [addon(ADDON), addon(OWN)] }, sent = [];
      const dev = device({ account: "sam", settings: { veraBorrowedKey: BORROWED },
        fetch: withStremio(s, box, sent, async (path) => (path === "/delete" ? new Response('{"error":"no."}', { status }) : null)) });
      assert.match((await dev.veraDeleteData("delete", "sam")).error, /Nothing was deleted\.$/);
      assert.deepEqual(urls(box), [ADDON, OWN]);
      assert.deepEqual(sent, ["/delete"]);
      assert.equal(dev.settings.veraBorrowedKey, BORROWED);
      assert.equal(dev.file.profileSync, true);
      assert.deepEqual(await s.rows("SELECT * FROM share_links"), before);
    }
  }));

  test("addons Stremio won't let go of: the data is deleted, and the answer says they are still there", () => server(async (s) => {
    await s.link("alex", "sam", [ADDON]);
    const box = { addons: [addon(ADDON)] };
    const dev = device({ account: "sam", fetch: withStremio(s, box, [], async (op) => (op === "addonCollectionSet" ? new Response("{}", { status: 500 }) : null)) });
    assert.deepEqual(plain(await dev.veraDeleteData("delete", "sam")), { deleted: true, pending: 1 });
    assert.equal((await s.rows("SELECT * FROM share_links")).length, 1);
    assert.equal((await s.count("sam")).sync_accounts, 0);
  }));

  test("another account signing in during the clean-up keeps its own setups and addons", () => server(async (s) => {
    await s.link("alex", "sam", [ADDON]);
    await s.link("alex", "jo", [ADDON]);
    const jo = await s.rows("SELECT * FROM share_links WHERE member = 'jo'"), box = { addons: [addon(ADDON)] }, sent = [];
    const dev = device({ account: "sam", fetch: withStremio(s, box, sent, async (op) => { if (op === "addonCollectionGet") dev.signIn("jo"); return null; }) });
    assert.match((await dev.veraDeleteData("delete", "sam")).error, /Your data was deleted\. Another account signed in/);
    assert.deepEqual(sent.filter((x) => x.endsWith(" jo") || x.startsWith("addonCollectionSet")), []);
    assert.equal(sent.filter((x) => x === "/delete").length, 1, "the second delete isn't sent as the new account");
    assert.deepEqual(await s.rows("SELECT * FROM share_links WHERE member = 'jo'"), jo);
    assert.equal(dev.settings.profileSync, true);
  }));

  for (const key of ["kid", "sam2"]) for (const when of ["the delete", "a lost answer", "the clean-up"]) {
    test(`${key === "kid" ? "a Stremio profile of the same account" : "the same account signed in again"} during ${when}: sync stays off and nothing comes back`, () => server(async (s) => {
      await s.link("alex", "sam", [ADDON]);
      const box = { addons: [addon(ADDON), addon(OWN)], kid: [addon(ADDON), addon(OWN)] };
      const dev = device({ account: "sam", data: watched(), settings: { veraBorrowedKey: BORROWED }, fetch: withStremio(s, box, [], async (op, body, go) => {
        if (op !== (when === "the clean-up" ? "addonCollectionGet" : "/delete")) return null;
        const answer = when === "the clean-up" ? null : await go();
        dev.signIn(key);
        if (when === "a lost answer") throw new TypeError("Failed to fetch");
        return answer;
      }) });
      await upload(s, dev, "sam");
      const result = plain(await dev.veraDeleteData("delete", "sam"));
      if (when === "a lost answer") assert.match(result.error, /didn't confirm the delete/);
      else assert.equal(result.deleted, true, JSON.stringify(result));
      assert.equal(dev.file.profileSync, false);
      dev.set("watchMarks:main", { watched: 9 });
      await dev.settle();
      assert.equal((await s.count("sam")).sync_accounts, 0);
      assert.equal(result.pending || 0, when !== "a lost answer" && urls(box).includes(ADDON) ? 1 : 0, "an addon that is still there is mentioned");
      assert.ok(urls(box).includes(OWN));
      assert.deepEqual(box.kid.map((a) => a.transportUrl), [ADDON, OWN], "the other profile's addons are its own");
      if (key === "kid" && when === "the delete") assert.equal(result.pending, 1);
    }));
  }

  test("a refusal after a try that got no answer doesn't say nothing was deleted", () => server(async (s) => {
    let tries = 0;
    const dev = device({ data: watched(), fetch: through(s, [], async (path, body, go) => {
      if (path !== "/delete") return null;
      if (++tries === 1) { await go(); throw new TypeError("Failed to fetch"); }
      return new Response('{"error":"Too many requests."}', { status: 429 });
    }) });
    await upload(s, dev);
    assert.match((await dev.veraDeleteData("delete", "alex")).error, /didn't confirm/);
    const { error } = await dev.veraDeleteData("delete", "alex");
    assert.match(error, /^Too many requests\. Your last try may have deleted/);
    assert.equal(dev.file.profileSync, false);
  }));

  test("the second delete failing after a clean-up is said, and once more removes what is left", () => server(async (s) => {
    await s.link("alex", "sam", [ADDON]);
    let tries = 0;
    const box = { addons: [addon(ADDON), addon(OWN)] };
    const dev = device({ account: "sam", fetch: withStremio(s, box, [], async (op) => (op === "/delete" && ++tries === 2 ? new Response("{}", { status: 503 }) : null)) });
    assert.deepEqual(plain(await dev.veraDeleteData("delete", "sam")), { deleted: true, pending: 0, traceLeft: true });
    assert.equal((await s.count("sam")).account_activity, 1);
    assert.deepEqual(plain(await dev.veraDeleteData("delete", "sam")), { deleted: true, pending: 0 });
    assert.equal((await s.count("sam")).account_activity, 0);
  }));

  test("an upload that fails while a refused delete waits for it goes again afterwards", () => server(async (s) => {
    let fail = null;
    const dev = device({ data: watched(), fetch: through(s, [], async (path) => {
      if (path === "/delete") return new Response('{"error":"Too many requests."}', { status: 429 });
      if (path === "/sync" && fail) { await fail; throw new TypeError("Failed to fetch"); }
      return null;
    }) });
    await upload(s, dev);
    let release;
    fail = new Promise((r) => { release = r; });
    dev.set("watchMarks:main", { watched: 9 });
    const run = dev.cloudSync.run();
    await new Promise((r) => setImmediate(r));
    const deleting = dev.veraDeleteData("delete", "alex");
    await new Promise((r) => setImmediate(r));
    release();
    assert.match((await deleting).error, /Nothing was deleted\.$/);
    await run;
    fail = null;
    await dev.settle();
    const row = s.env.DB.dump().find((e) => e.account === "alex" && e.k === "watchMarks:main");
    assert.equal(JSON.parse(row.v).watched, 9);
  }));

  test("a child's profile opened while the delete runs: the shared addons and keys still come off", () => server(async (s) => {
    await s.link("alex", "sam", [ADDON]);
    const box = { addons: [addon(ADDON), addon(OWN)] };
    const dev = device({ account: "sam", settings: { veraBorrowedKey: BORROWED }, fetch: withStremio(s, box, [], async (op) => { if (op === "/delete") dev.veraShare.canManage = () => false; return null; }) });
    assert.deepEqual(plain(await dev.veraDeleteData("delete", "sam")), { deleted: true, pending: 0 });
    assert.deepEqual(urls(box), [OWN]);
    assert.equal(dev.settings.veraBorrowedKey, "");
  }));

  test("Cloud sync turned on while the delete runs sends nothing, and is off again after it", () => server(async (s) => {
    for (const when of ["before the answer", "after the server deleted"]) {
      const sent = [], dev = device({ data: watched(), fetch: through(s, sent, async (path, body, go) => {
        if (path !== "/delete") return null;
        const answer = when === "before the answer" ? null : await go();
        dev.settings.profileSync = dev.file.profileSync = true;
        dev.cloudSync.onToggle(true);
        dev.set("watchMarks:main", { watched: 7 });
        await dev.settle();
        return answer;
      }) });
      await upload(s, dev);
      sent.length = 0;
      assert.equal((await dev.veraDeleteData("delete", "alex")).deleted, true);
      await dev.settle();
      assert.deepEqual(sent, ["/delete"], when);
      assert.equal(dev.file.profileSync, false);
      assert.equal((await s.count("alex")).sync_accounts, 0);
    }
  }));

  test('a server typed in and then switched "off" is still the one asked, and the question names it', () => server(async (s) => {
    const hosts = [], go = through(s);
    const dev = device({ fetch: (url, init) => { hosts.push(new URL(url).host); return go(url, init); } });
    assert.equal(dev.cloudSync.setEndpoint("https://own.example.test").ok, true);
    assert.equal(dev.cloudSync.setEndpoint("off").ok, true);
    const info = await dev.veraDeleteData("show");
    assert.match(info.text, /Sync server: own\.example\.test$/);
    assert.equal((await dev.veraDeleteData("delete", "alex")).deleted, true);
    assert.deepEqual([...new Set(hosts)], ["own.example.test"]);
  }));

  test("asked twice it deletes once, and another account doesn't get the first one's answer", () => server(async (s) => {
    let release;
    const hold = new Promise((r) => { release = r; }), sent = [];
    const dev = device({ fetch: through(s, sent, async (path) => { if (path === "/delete") await hold; }) });
    const first = dev.veraDeleteData("delete", "alex"), second = dev.veraDeleteData("delete", "alex");
    for (let i = 0; i < 50 && !sent.length; i++) await new Promise((r) => setImmediate(r));
    assert.deepEqual(sent, ["/delete"]);
    dev.signIn("sam");
    assert.match((await dev.veraDeleteData("delete", "sam")).error, /still deleting another account/);
    dev.signIn("alex");
    release();
    assert.equal((await first).deleted, true);
    assert.equal((await second).deleted, true);
    assert.deepEqual(sent, ["/delete"]);
  }));

  test("the computer and TV question: only the delete button deletes, and it is never the TV's first", () => server(async (s) => {
    for (const tv of [false, true]) {
      await s.fill("alex");
      const dev = device({ tv, fetch: through(s), settings: { profileSync: false } });
      dev.answers.push(tv ? 0 : 1);
      await dev.veraDeleteDataPrompt();
      assert.equal((await s.count("alex")).sync_accounts, 1, "Cancel");
      assert.equal(dev.alerts.length, 1);
      dev.answers.push(-1);
      await dev.veraDeleteDataPrompt();
      assert.equal((await s.count("alex")).sync_accounts, 1, "closed without an answer");
      assert.deepEqual(dev.shown, []);
      dev.answers.push(tv ? 1 : 0);
      await dev.veraDeleteDataPrompt();
      assert.equal((await s.count("alex")).sync_accounts, 0);
      assert.deepEqual(dev.shown, ["Deleting your data…", "gone"]);
      assert.match(dev.alerts.at(-1)[2], /Your data is deleted from the sync server/);
    }
  }));
});
