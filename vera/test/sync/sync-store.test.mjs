// How the sync service stores an account (vera/sync/worker/store.js, vera/proofs/SyncStoreSpec.lean): one row, saved only over
// what was read; the change over from a row for each key; the way back.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
  try { await run({ db, post, send, all }); } finally { globalThis.fetch = saved; }
}
const byKey = (answer) => Object.fromEntries(answer.entries.map((e) => [e.k, e.v]));

const sql = (name) => readFileSync(resolve(repoRoot, "tools/profile-sync", name), "utf8");
const migrations = readdirSync(resolve(repoRoot, "tools/profile-sync/migrations")).sort().map((name) => "migrations/" + name);
const BEFORE = migrations.filter((name) => name < "migrations/0009"), CHANGE = migrations.find((name) => name.startsWith("migrations/0009"));
const shape = (db) => db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all().map((r) => [r.type, r.name, r.sql.replace(/\s+/g, " ")]);
/** A server from before, with these rows of `entries`. */
function before(rows) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY, name TEXT UNIQUE)"); // (wrangler's own)
  for (const name of BEFORE) db.exec(sql(name));
  for (const r of rows) db.prepare("INSERT INTO entries(account, k, t, v, s) VALUES (?, ?, ?, ?, ?)").run(...r);
  return db;
}
const change = (db) => { db.exec(sql(CHANGE)); db.prepare("INSERT INTO d1_migrations(name) VALUES (?)").run(CHANGE.slice("migrations/".length)); };
const ROWS = [
  ["u1", "avatarPhoto:main", 7, '"a,b]"', 8],
  ["u1", "hidden:main", 3, "[]", 4],
  ["u1", "parentPin", 5, "null", 6],
  ["u1", "progress:main", 9, '{"$z":"AAAAAAAA"}', 9],
  ["u1", "settings", 1, '{"tmdbKey":{"v":{"enc":1},"at":3}}', 2],
  ["u1", "viewers", 1700000000000, '{"list":[{"id":"main","name":"Zoë \\"🎬\\" \\\\ line\\nbreak","n":1.5e-7}]}', 1700000000001],
  ["u2", "viewers", 4, '{"list":[]}', 5],
];
// what a Worker from before asks of the database (its sync, its delete, its problem log)
const OLD_WORKER = ["SELECT k, t, v, s FROM entries WHERE account = 'u1'", "SELECT v, t FROM entries WHERE account = 'u1' AND k = 'settings'", "DELETE FROM entries WHERE account = 'u1'",
  "INSERT INTO entries(account, k, t, v, s) VALUES ('u1', 'viewers', 1, '[]', 1)", "SELECT 1 FROM entries WHERE account = 'u1' LIMIT 1"];
const NEW_WORKER = ["SELECT rev, keys, vals FROM sync_accounts WHERE account = 'u1'", "DELETE FROM sync_accounts WHERE account = 'u1'"];

test("the change over: every account's rows are one row, byte for byte, and a Worker from before gets an error, never an empty account", () => {
  const db = before(ROWS);
  change(db);
  const rows = db.prepare("SELECT * FROM sync_accounts ORDER BY account").all();
  assert.deepEqual(rows.map((r) => [r.account, r.newest]), [["u1", 1700000000001], ["u2", 5]]);
  assert.deepEqual(rows.flatMap((r) => JSON.parse(r.keys).map(([k, t, s, size], i) => {
    const v = r.vals.split("\n")[i];
    assert.equal(size, Buffer.byteLength(v), k);
    return [r.account, k, t, v, s];
  })), ROWS);
  assert.ok(rows.every((r) => Number.isSafeInteger(r.rev) && r.rev >= 0) && rows[0].rev !== rows[1].rev);
  for (const ask of OLD_WORKER) assert.throws(() => db.prepare(ask).run(), /no such column|no column named/, ask);
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%moving%' OR name LIKE 'vera_sync_%'").all(), [], "nothing of the old rows is left behind");
});

test("a value written by hand over several lines goes on one", () => {
  const db = before([["u1", "progress:main", 1, '{\n  "tt1": 5\n}', 1], ["u1", "viewers", 1, "[]", 1]]);
  change(db);
  assert.equal(db.prepare("SELECT vals FROM sync_accounts").get().vals, '{"tt1":5}\n[]');
});

test("the way back: the rows and the rules of before, and a current Worker gets an error; then forward again", () => {
  const db = before(ROWS), was = shape(db);
  change(db);
  db.exec(sql("rollback/0009_rows_again.sql"));
  assert.deepEqual(db.prepare("SELECT account, k, t, v, s FROM entries ORDER BY account, k").all().map((r) => Object.values(r)), ROWS);
  assert.deepEqual(shape(db), was);
  assert.deepEqual(db.prepare("SELECT name FROM d1_migrations").all(), [], "npm run deploy changes it over again");
  for (const ask of NEW_WORKER) assert.throws(() => db.prepare(ask).run(), /no such table: sync_accounts/, ask);
  change(db);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sync_accounts").get().n, 2);
});

test("a server that wasn't changed over yet: sync and delete say so, neither takes the account for empty", () => service(async ({ db, post, send }) => {
  await db.prepare("DROP TABLE sync_accounts").run();
  assert.equal((await send()).status, 503);
  const answer = await post("/delete", { confirm: "delete" });
  assert.equal(answer.status, 503);
  assert.equal(answer.deleted, undefined);
}));

test("a value nested deeper than SQLite reads JSON doesn't stop the way back, and neither does an account with nothing in it", () => {
  const deep = "[".repeat(1200) + "]".repeat(1200), rows = [["u1", "hidden:x", 5, deep, 6], ["u1", "viewers", 7, "[]", 8], ["u3", "viewers", 9, "null", 9]];
  const db = before(rows);
  change(db);
  db.prepare("INSERT INTO sync_accounts(account, rev, newest, keys, vals) VALUES ('u2', 1, 0, '[]', '')").run();
  db.exec(sql("rollback/0009_rows_again.sql"));
  assert.deepEqual(db.prepare("SELECT account, k, t, v, s FROM entries ORDER BY account, k").all().map((r) => Object.values(r)), rows);
});

test("while the rows are moved, a Worker from before can't say that an account is empty or deleted", () => {
  const db = before(ROWS), steps = sql(CHANGE).replace(/\r\n/g, "\n").replace(/^--.*$/gm, "").split(/;\n/).filter((s) => s.trim());
  const from = steps.findIndex((s) => /RENAME TO entries_moving/.test(s)) + 2; // (the next one puts the empty table there)
  for (const [i, step] of steps.entries()) {
    db.exec(step);
    if (i + 1 >= from) for (const ask of OLD_WORKER) assert.throws(() => db.prepare(ask).run(), /no such column|no column named/, step);
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sync_accounts").get().n, 2);
});

test("a save is only taken with the visit noted: the clean-up would delete it otherwise", () => service(async ({ db, send, all }) => {
  assert.equal((await send([{ k: "viewers", t: 5, v: { list: [] } }])).status, 200);
  await db.prepare("UPDATE account_activity SET last_seen = ?").bind(Date.now() - 128 * DAY).run();
  let failed = 0;
  const DB = { ...db, batch: async (list) => { if (!failed++) throw new Error("D1_ERROR: D1 DB is overloaded"); return db.batch(list); } };
  assert.equal((await send([{ k: "hidden:main", t: 6, v: [] }], { DB })).status, 503);
  assert.equal((await send([{ k: "hidden:main", t: 6, v: [] }], { DB })).status, 200);
  await worker.scheduled({ scheduledTime: Date.now() }, syncEnv(db));
  assert.equal((await all("SELECT account FROM sync_accounts")).length, 1);
  // (a device that only reads still gets its answer)
  failed = 0;
  assert.equal((await send([], { DB })).entries.length, 2);
}));

test("an app from before encrypted keys can't write to an account that has them, and one with nothing new to get is answered", () => service(async ({ db, post, send }) => {
  const now = Date.now(), old = (body) => post("/sync", body);
  assert.equal((await send([{ k: "settings", t: now, v: { forYou: { v: true, at: 1 } } }])).status, 200);
  assert.deepEqual((await old({ since: now + 120000, entries: [] })).entries, []);
  assert.equal((await send([{ k: "settings", t: now + 1, v: { tmdbKey: { v: { enc: 1, iv: "A".repeat(16), ciphertext: "B".repeat(40) }, at: 2 } } }])).status, 200);
  const was = db.dump();
  assert.equal((await old({ since: now + 120000, entries: [{ k: "progress:main", t: now, v: 1 }] })).status, 426);
  assert.deepEqual(db.dump(), was);
}));

test("whether anything is shared is answered too when the save had to start again", () => service(async ({ db, send }) => {
  const DB = racing(db, async () => assert.equal((await send([{ k: "hidden:b", t: 5, v: [] }])).status, 200));
  const answer = await send([{ k: "hidden:a", t: 5, v: [] }], { DB, body: { share: 1 } });
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.share, { owner: false, member: false });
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
  // (deleted and already begun again, all in the same millisecond: the save doesn't take it for the row it read)
  const clock = Date.now, at = clock();
  Date.now = () => at;
  try {
    assert.equal((await post("/delete", { confirm: "delete" })).deleted, true);
    assert.equal((await send([{ k: "viewers", t: 5, v: { list: [] } }])).status, 200);
    assert.equal((await send([{ k: "hidden:x", t: 7, v: [] }], { DB: racing(db, () => erase(true)) })).status, 200);
  } finally { Date.now = clock; }
  assert.deepEqual(Object.keys(byKey(await send())).sort(), ["hidden:x", "progress:main"]);
}));

test("an account's size is counted from what is stored, also for what a save only carried along", () => service(async ({ send, all }) => {
  const size = 90000, list = (n) => Array.from({ length: 5 }, (_, i) => ({ k: `progress:${n}${i}`, t: Date.now(), v: "é".repeat(size / 2) }));
  assert.equal((await send(list("a"))).status, 200);
  assert.equal((await send(list("b"))).status, 200);
  const [row] = await all("SELECT keys, vals FROM sync_accounts");
  assert.deepEqual(JSON.parse(row.keys).map((k) => k[3]), row.vals.split("\n").map((v) => Buffer.byteLength(v)));
  // (ten times 90 KB is there: another doesn't fit, whichever save brought them)
  assert.deepEqual((await send([{ k: "progress:c", t: Date.now(), v: "x".repeat(size) }])).refused, ["progress:c"]);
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
