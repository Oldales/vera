// Nathflix — Copyright (C) 2026 lavagnou. Based on dx.bi, Copyright (C) 2026 dx.bi. GNU General Public License, version 3 or later (see LICENSE).
//
// For tests only: the part of Cloudflare D1's API the Worker uses (prepare → bind → all / run, batch),
// on Node's own SQLite (Node 22+). Lets the real worker.js run without Cloudflare.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

export function d1(file = ":memory:") {
  const db = new DatabaseSync(file);
  db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  const statement = (sql, args = []) => ({
    bind: (...values) => statement(sql, values),
    async all() { return { results: db.prepare(sql).all(...args) }; },
    async run() { const r = db.prepare(sql).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
    _run() {
      const stmt = db.prepare(sql);
      if (/^SELECT\b/i.test(sql)) return { success: true, results: stmt.all(...args), meta: { changes: 0 } };
      const r = stmt.run(...args);
      return { success: true, meta: { changes: Number(r.changes) } };
    },
  });
  const rowsOf = (a) => {
    const vals = a.vals.split("\n");
    return JSON.parse(a.keys).map(([k, t, s], i) => ({ account: a.account, k, t, v: vals[i], s }));
  };
  const dump = () => db.prepare("SELECT account, keys, vals FROM sync_accounts ORDER BY account").all().flatMap(rowsOf)
    .sort((a, b) => (a.account + "|" + a.k < b.account + "|" + b.k ? -1 : 1));
  const seed = (account, k, t, v, s) => {
    const left = dump().filter((r) => r.account === account && r.k !== k);
    if (v !== undefined) left.push({ k, t, v, s });
    db.prepare("INSERT OR REPLACE INTO sync_accounts(account, rev, newest, keys, vals) VALUES (?, abs(random() % 9007199254740991), ?, ?, ?)").run(account,
      left.reduce((n, r) => Math.max(n, r.s), 0), JSON.stringify(left.map((r) => [r.k, r.t, r.s, Buffer.byteLength(r.v)])),
      left.map((r) => r.v).join("\n"));
  };
  return {
    prepare: (sql) => statement(sql),
    async batch(list) {
      const results = [];
      db.exec("BEGIN");
      try {
        for (const s of list) results.push(s._run());
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      return results;
    },
    // what's stored, for checks: one { account, k, t, v, s } a synced key
    dump,
    /** For a test: puts one entry there as if a device had synced it. v is the value's JSON. */
    seed,
    /** The same for what another device or server left there. change gets the entry (null: none) and gives { t, v, s }, or
     *  null to take it away. v is the value itself, not its JSON. */
    put(account, k, change) {
      const old = dump().find((r) => r.account === account && r.k === k);
      const next = change(old ? { t: old.t, s: old.s, v: JSON.parse(old.v) } : null);
      seed(account, k, next?.t, next ? JSON.stringify(next.v) : undefined, next?.s);
    },
  };
}
