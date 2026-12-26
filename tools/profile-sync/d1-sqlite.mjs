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
  const dump = () => {
    const at = (r) => r.account + "|" + r.k;
    const all = new Map(db.prepare("SELECT account, k, t, v, s FROM entries").all().map((e) => [at(e), { ...e }]));
    for (const a of db.prepare("SELECT account, keys, vals FROM sync_accounts").all()) {
      const vals = a.vals.split("\n");
      for (const [i, [k, t, s]] of JSON.parse(a.keys).entries()) {
        const r = { account: a.account, k, t, v: vals[i], s };
        if (!(all.get(at(r))?.t > t)) all.set(at(r), r);
      }
    }
    return [...all.values()].sort((a, b) => (at(a) < at(b) ? -1 : 1));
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
    // what's stored, for checks: one { account, k, t, v, s } a synced key (sync_accounts, and `entries` from before it)
    dump,
    /** For a test: what another device or server left there. change gets the entry (null: none) and gives { t, v, s }, or
     *  null to take it away. v is the value itself, not its JSON. */
    put(account, k, change) {
      const rows = dump().filter((r) => r.account === account), old = rows.find((r) => r.k === k);
      const next = change(old ? { t: old.t, s: old.s, v: JSON.parse(old.v) } : null), left = rows.filter((r) => r.k !== k);
      if (next) left.push({ k, t: next.t, s: next.s, v: JSON.stringify(next.v) });
      const rev = Number(db.prepare("SELECT rev FROM sync_accounts WHERE account = ?").get(account)?.rev || 0) + 1;
      db.prepare("DELETE FROM entries WHERE account = ?").run(account);
      db.prepare("INSERT OR REPLACE INTO sync_accounts(account, rev, newest, keys, vals) VALUES (?, ?, ?, ?, ?)").run(account, rev,
        left.reduce((n, r) => Math.max(n, r.s), 0), JSON.stringify(left.map((r) => [r.k, r.t, r.s, Buffer.byteLength(r.v)])),
        left.map((r) => r.v).join("\n"));
    },
  };
}
