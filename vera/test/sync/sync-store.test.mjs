// How the sync service stores an account (vera/sync/worker/store.js, vera/proofs/SyncStoreSpec.lean): one row, saved only over
// what was read; the rows from before it taken in; the way back.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { repoRoot } from "../repo.mjs";
import { racing, syncEnv } from "../sync-env.mjs";

const DAY = 86400000;
const { default: worker } = await import(pathToFileURL(resolve(repoRoot, "tools/profile-sync/worker.js")));
const { d1 } = await import(pathToFileURL(resolve(repoRoot, "tools/profile-sync/d1-sqlite.mjs")));

async function service(run) {
  const db = d1(), saved = globalThis.fetch;
  globalThis.fetch = async (_url, init) => Response.json({ result: { _id: JSON.parse(init.body).authKey } });
  const post = async (path, body, { DB = db, key = "u1" } = {}) => {
    const r = await worker.fetch(new Request("https://sync.example" + path, { method: "POST", headers: { Authorization: "Stremio " + key }, body: JSON.stringify(body) }), syncEnv(DB));
    return { status: r.status, ...(await r.json()) };
  };
  const send = (entries = [], options = {}) => post("/sync", { protocol: 2, partial: true, pack: 1, since: 0, entries, ...options.body }, options);
  const all = async (sql, ...args) => (await db.prepare(sql).bind(...args).all()).results.map((r) => ({ ...r }));
  const old = (k, v, t, s = t, account = "u1") => db.prepare("INSERT INTO entries(account, k, t, v, s) VALUES (?, ?, ?, ?, ?)").bind(account, k, t, typeof v === "string" ? v : JSON.stringify(v), s).run();
  try { await run({ db, post, send, all, old }); } finally { globalThis.fetch = saved; }
}
const byKey = (answer) => Object.fromEntries(answer.entries.map((e) => [e.k, e.v]));

test("rows from before are answered at once, and move into the account's row with its next save", () => service(async ({ send, all, old }) => {
  const t = Date.now() - 1000;
  await old("viewers", { list: [{ id: "main", name: "Zoë 🎬" }] }, t);
  await old("progress:main", '{\n  "tt1": 5\n}', t); // (written by hand, over several lines)
  await old("viewers", { list: [] }, t, t, "u2");
  assert.deepEqual(byKey(await send()), { viewers: { list: [{ id: "main", name: "Zoë 🎬" }] }, "progress:main": { tt1: 5 } });
  assert.equal((await all("SELECT * FROM sync_accounts")).length, 0, "reading moves nothing");
  assert.equal((await send([{ k: "hidden:main", t: Date.now(), v: ["movie:tt1"] }])).status, 200);
  assert.deepEqual(await all("SELECT account FROM entries"), [{ account: "u2" }], "only this account's rows went");
  assert.equal((await all("SELECT * FROM sync_accounts")).length, 1);
  assert.deepEqual(byKey(await send()), { viewers: { list: [{ id: "main", name: "Zoë 🎬" }] }, "progress:main": { tt1: 5 }, "hidden:main": ["movie:tt1"] });
}));

test("an old row that is still there never wins over a newer entry, and a newer one does", () => service(async ({ send, all, old }) => {
  const t = Date.now() - 5000;
  assert.equal((await send([{ k: "progress:main", t, v: "new" }, { k: "forYou:main", t, v: "old" }])).status, 200);
  await old("progress:main", '"old"', t - 1);
  await old("forYou:main", '"new"', t + 1, Date.now());
  for (let i = 0; i < 2; i++) assert.deepEqual(byKey(await send()), { "progress:main": "new", "forYou:main": "new" });
  assert.equal((await send([{ k: "hidden:main", t: Date.now(), v: [] }])).status, 200);
  assert.deepEqual(await all("SELECT * FROM entries"), []);
  assert.deepEqual(byKey(await send()), { "progress:main": "new", "forYou:main": "new", "hidden:main": [] });
}));

test("a save that went in answers so, also when the old rows couldn't be deleted yet", () => service(async ({ db, send, all, old }) => {
  await old("viewers", { list: [] }, 5);
  const DB = { ...db, prepare: (sql) => { if (/^DELETE FROM entries/.test(sql)) throw new Error("D1_ERROR"); return db.prepare(sql); } };
  assert.equal((await send([{ k: "hidden:main", t: 6, v: [] }], { DB })).status, 200);
  assert.equal((await all("SELECT * FROM entries")).length, 1);
  assert.equal((await send([{ k: "hidden:main", t: 7, v: ["movie:tt1"], b: 6 }])).status, 200);
  assert.deepEqual(await all("SELECT * FROM entries"), []);
  assert.deepEqual(byKey(await send()), { viewers: { list: [] }, "hidden:main": ["movie:tt1"] });
}));

test("two devices saving at the same moment: both changes stay", () => service(async ({ db, send }) => {
  const now = Date.now();
  // (the account's first save, and one of an account that is there)
  for (const [mine, theirs] of [["hidden:a", "hidden:b"], ["hidden:c", "hidden:d"]]) {
    const answer = await send([{ k: mine, t: now, v: [mine] }], { DB: racing(db, async () => assert.equal((await send([{ k: theirs, t: now, v: [theirs] }])).status, 200)) });
    assert.equal(answer.status, 200);
    assert.deepEqual(byKey(answer)[theirs], [theirs], "and the answer has the other's");
  }
  assert.deepEqual(Object.keys(byKey(await send())).sort(), ["hidden:a", "hidden:b", "hidden:c", "hidden:d"]);
}));

test("an account that never holds still ends in try again, not in a lost change", () => service(async ({ db, send }) => {
  let n = 0;
  const DB = { ...db, prepare: (sql) => {
    const held = (s) => ({ ...s, bind: (...v) => held(s.bind(...v)), run: async () => { await send([{ k: "progress:main", t: Date.now() + ++n, v: n }]); return s.run(); } });
    return /^(INSERT INTO|UPDATE) sync_accounts/.test(sql) ? held(db.prepare(sql)) : db.prepare(sql);
  } };
  const answer = await send([{ k: "hidden:main", t: Date.now(), v: [] }], { DB });
  assert.equal(answer.status, 503);
  assert.equal(n, 8);
  assert.equal(byKey(await send())["progress:main"], 8);
}));

test("data deleted while a save is on its way doesn't come back with it", () => service(async ({ db, post, send }) => {
  assert.equal((await send([{ k: "viewers", t: 5, v: { list: [] } }])).status, 200);
  const erase = async (again) => {
    assert.equal((await post("/delete", { confirm: "delete" })).deleted, true);
    if (again) assert.equal((await send([{ k: "progress:main", t: 9, v: 1 }])).status, 200);
  };
  assert.equal((await send([{ k: "hidden:main", t: 6, v: [] }], { DB: racing(db, () => erase(false)) })).status, 200);
  assert.deepEqual(Object.keys(byKey(await send())), ["hidden:main"], "only what this save itself brought");
  // (deleted and already begun again: its number starts at the clock, so the save doesn't take it for the row it read)
  await new Promise((r) => setTimeout(r, 5));
  assert.equal((await send([{ k: "hidden:x", t: 7, v: [] }], { DB: racing(db, () => erase(true)) })).status, 200);
  assert.deepEqual(Object.keys(byKey(await send())).sort(), ["hidden:x", "progress:main"]);
}));

test("a damaged row is never written over", () => service(async ({ db, send, all }) => {
  assert.equal((await send([{ k: "viewers", t: 5, v: { list: [] } }, { k: "hidden:main", t: 5, v: [] }])).status, 200);
  await db.prepare("UPDATE sync_accounts SET vals = '[]'").run();
  const before = await all("SELECT * FROM sync_accounts");
  for (const list of [[], [{ k: "progress:main", t: 6, v: 1 }]]) assert.equal((await send(list)).status, 503);
  assert.deepEqual(await all("SELECT * FROM sync_accounts"), before);
}));

test("no visit for 120 days, and the week a note may be behind: only then is an account cleared", () => service(async ({ db, send, all }) => {
  const now = Date.now();
  for (const [key, days] of [["gone", 128], ["kept", 126]]) {
    assert.equal((await send([{ k: "viewers", t: 5, v: { list: [] } }], { key })).status, 200);
    await db.prepare("UPDATE account_activity SET last_seen = ? WHERE account = ?").bind(now - days * DAY, key).run();
  }
  await worker.scheduled({ scheduledTime: now }, syncEnv(db));
  assert.deepEqual(await all("SELECT account FROM sync_accounts"), [{ account: "kept" }]);
  assert.deepEqual(await all("SELECT account FROM account_activity"), [{ account: "kept" }]);
}));

test("a visit is noted once a week", () => service(async ({ db, send, all }) => {
  await send([], { key: "u1" });
  const seen = async () => (await all("SELECT last_seen FROM account_activity"))[0].last_seen;
  for (const [days, moves] of [[6, false], [8, true]]) {
    const at = Date.now() - days * DAY;
    await db.prepare("UPDATE account_activity SET last_seen = ?").bind(at).run();
    await send();
    assert.equal((await seen()) !== at, moves, days + " days");
  }
}));

test("the way back: every entry is a row again, a newer row there stays, and the current Worker takes them in again", () => service(async ({ db, send, all, old }) => {
  const values = { viewers: { list: [{ id: "main", name: 'Zoë "🎬" \\ line\nbreak', n: 1.5e-7 }] }, "hidden:main": [], parentPin: null, "progress:main": { $z: "AAAAAAAA" }, "avatarPhoto:main": "a,b]", settings: { tmdbKey: { v: "x", at: 3 } } };
  const now = Date.now();
  assert.equal((await send(Object.entries(values).map(([k, v]) => ({ k, t: now, v })))).status, 200);
  assert.equal((await send([{ k: "viewers", t: 4, v: { list: [] } }], { key: "u2" })).status, 200);
  await old("hidden:main", ["movie:tt1"], now + 5);
  const before = db.dump();
  for (const sql of readFileSync(resolve(repoRoot, "tools/profile-sync/rollback/0009_rows_again.sql"), "utf8").replace(/--.*$/gm, "").split(";").filter((s) => s.trim())) await db.prepare(sql).run();
  assert.deepEqual(await all("SELECT * FROM sync_accounts"), []);
  assert.deepEqual((await all("SELECT account, k, t, v, s FROM entries ORDER BY account, k")).map((r) => ({ ...r, v: JSON.parse(r.v) })), before.map((r) => ({ ...r, v: JSON.parse(r.v) })));
  const answer = byKey(await send());
  assert.deepEqual(answer, { ...values, "hidden:main": ["movie:tt1"] });
}));
