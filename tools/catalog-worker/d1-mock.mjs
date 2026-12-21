// Local Cloudflare D1 + R2 test harness backed by Node 22+ built-in `node:sqlite`.
// Supports `.first()`, `.all()`, `.run()`, `.batch()`, CTEs (`WITH ... SELECT`), FTS5, and in-memory R2.

import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

export function createD1Mock(file = ":memory:", { initSchema = true } = {}) {
  const db = new DatabaseSync(file);
  if (initSchema) {
    db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  }

  const isSelectLike = (sql) => /^\s*(?:SELECT|WITH|PRAGMA|EXPLAIN)\b/i.test(sql);

  const MAX_D1_PARAMS = 100;
  const statement = (sql, args = []) => ({
    bind: (...values) => {
      if (values.length > MAX_D1_PARAMS) {
        throw new Error(`D1_ERROR: too many SQL variables (${values.length} > ${MAX_D1_PARAMS})`);
      }
      return statement(sql, values);
    },
    async all() {
      const results = db.prepare(sql).all(...args);
      return { success: true, results };
    },
    async first(colName) {
      const row = db.prepare(sql).get(...args);
      if (row === undefined) return null;
      return colName ? row[colName] : row;
    },
    async run() {
      const r = db.prepare(sql).run(...args);
      return { success: true, meta: { changes: Number(r.changes) } };
    },
    _run() {
      const stmt = db.prepare(sql);
      if (isSelectLike(sql)) return { success: true, results: stmt.all(...args), meta: { changes: 0 } };
      const r = stmt.run(...args);
      return { success: true, meta: { changes: Number(r.changes) } };
    },
  });

  return {
    db,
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
    execSql(sql) {
      db.exec(sql);
    },
    close() {
      db.close();
    },
  };
}

export function createR2Mock(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    async put(key, value) {
      const text = typeof value === "string" ? value : JSON.stringify(value);
      store.set(key, text);
    },
    async get(key) {
      if (!store.has(key)) return null;
      const text = store.get(key);
      return {
        async text() { return text; },
        async json() { return JSON.parse(text); },
      };
    },
    async delete(key) {
      store.delete(key);
    },
  };
}
