// The sync Worker's own /diary, asked the way vera/test/stats/diary-worker-fake.mjs is: the real worker.js on Node's SQLite, with
// a clock the test sets. (Date.now and fetch are taken over from start() to stop().)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { repoRoot } from "../repo.mjs";
import { syncEnv } from "../sync-env.mjs";
import { veraDiaryContract as contract } from "../../stats/contract.js";
import { syncPack } from "../../sync/pack.js";

const load = (rel) => import(pathToFileURL(join(repoRoot, rel)));

// The Worker with small limits, so that a small diary meets all of them: few recent lines, a pull of many answers, and a Delete
// all or a merge that reaches one part at a time
const TIGHT = [
  ["RECENT_LINES: 60,", "RECENT_LINES: 6,"],
  ["PULL_BYTES: 1024 * 1024,", "PULL_BYTES: 600,"],
  ["pull ? diaryPull(db, account, body) : diaryParts(db, account, asked),", "pull ? diaryPull(db, account, body) : diaryParts(db, account, asked, DIARY_SWEEPS.includes(body.op) ? 1 : DIARY_OPEN),"],
  ["opened: 0, room: DIARY_OPEN,", "opened: 0, room: 1,"],
  ["opened > 0 && opened + row.lines.length > DIARY_OPEN", "opened > 0"],
];
let tightWorker = null;
async function tight() {
  let source = readFileSync(join(repoRoot, "tools/profile-sync/worker.js"), "utf8");
  for (const [from, to] of TIGHT) {
    assert.equal(source.split(from).length, 2, from);
    source = source.replace(from, () => to);
  }
  return import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
}

export async function diaryWorker({ now, small = false, wrap = (db) => db }) {
  const worker = (await (small ? (tightWorker ??= tight()) : load("tools/profile-sync/worker.js"))).default;
  const { d1 } = await load("tools/profile-sync/d1-sqlite.mjs");
  const db = d1();
  // What a request really asks of D1: the statements that write, and how many calls
  const spent = { calls: 0, writes: 0 };
  const counted = {
    ...db,
    prepare(sql) {
      const mark = (s) => ({ ...s, sql, bind: (...v) => mark(s.bind(...v)), all: () => (spent.calls++, s.all()), run: async () => {
        spent.calls++;
        const done = await s.run();
        spent.writes += Number(done.meta?.changes) || 0;
        return done;
      } });
      return mark(db.prepare(sql));
    },
    async batch(list) {
      spent.calls++;
      const results = await db.batch(list);
      list.forEach((s, i) => { if (!/account_activity\(/.test(s.sql)) spent.writes += Number(results[i].meta?.changes) || 0; });
      return results;
    },
  };
  const env = syncEnv(wrap(counted));
  const [savedFetch, savedNow] = [globalThis.fetch, Date.now];
  const post = async (path, body, account) => {
    const res = await worker.fetch(new Request(`https://sync.example.test${path}`, {
      method: "POST",
      headers: { Origin: "https://web.stremio.com", "Content-Type": "application/json", ...(account && { Authorization: `Stremio key-${account}` }) },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }), env);
    return { status: res.status, body: await res.json() };
  };
  const rows = async (sql, ...values) => (await db.prepare(sql).bind(...values).all()).results;
  return {
    env, db, post, rows, spent,
    start() {
      Date.now = now;
      globalThis.fetch = async (url, init) => {
        assert.equal(String(url), "https://api.strem.io/api/getUser");
        const id = JSON.parse(init.body).authKey.replace("key-", "");
        return new Response(JSON.stringify(id === "nobody" ? { error: "invalid" } : { result: { _id: id, email: `${id}@example.test` } }));
      };
    },
    stop() { globalThis.fetch = savedFetch; Date.now = savedNow; },
    request: (body, account = "a") => post("/diary", body, account),
    ask: (op, more = {}, account = "a") => post("/diary", { v: 1, op, sentAt: now(), ...more }, account),
    along: async (diary, account = "a", entries = []) =>
      (await post("/sync", { protocol: 2, partial: true, pack: 1, since: 0, entries, diary }, account)).body,
    hourly: (...cron) => worker.scheduled({ scheduledTime: now(), cron: cron.length ? cron[0] : "0 * * * *" }, env),
    /** A whole round of a pull, as a device puts it together. between: what else happens before each next request. */
    async pull(cursor = 0, { account = "a", plain = false, between = () => {} } = {}) {
      const answers = [];
      do {
        if (answers.length) await between(answers.length);
        const next = answers.length ? { upto: answers[0].upto, part: answers.at(-1).part } : {};
        const { status, body } = await post("/diary", { v: 1, op: "pull", sentAt: now(), cursor, ...next, ...(plain && { plain }) }, account);
        assert.equal(status, 200, JSON.stringify(body));
        answers.push(body);
      } while (answers.at(-1).part !== undefined);
      const [{ upto, viewers, aliases, markers, salt }] = answers;
      const packs = await Promise.all(answers.flatMap((a) => a.packs).map(async (p) => (Array.isArray(p) ? p : JSON.parse(await syncPack.json(p, Infinity)))));
      return {
        answers, copies: packs.flat(), lines: contract.newestCopies(packs.flat(), { cursor, upto }),
        viewers, aliases, markers, salt, cursor: upto, more: answers.at(-1).seq > upto,
      };
    },
    /** The account's rows, unpacked, and what has to be true of them whatever happened. */
    async stored(account = "a") {
      const unpack = async (text) => {
        const pack = JSON.parse(text);
        return Array.isArray(pack) ? pack : JSON.parse(await syncPack.json(pack, Infinity));
      };
      const [head] = await rows("SELECT * FROM diary_heads WHERE account = ?", account);
      const parts = await Promise.all((await rows("SELECT * FROM diary_parts WHERE account = ? ORDER BY part", account))
        .map(async (row) => ({ ...row, lines: await unpack(row.lines) })));
      if (!head) { assert.deepEqual(parts, []); return null; }
      const recent = await unpack(head.recent), info = JSON.parse(head.info);
      const fresh = new Set(recent.map((copy) => copy.id));
      const size = (copies) => copies.reduce((n, copy) => n + copy.lines.length, 0);
      assert.equal(info.count, size(recent) + size(parts.flatMap((p) => p.lines).filter((copy) => !fresh.has(copy.id))), "the count of lines");
      assert.ok(size(recent) <= (small ? 48 : 480), `${size(recent)} lines are still recent`);
      for (const { part, seq, lines } of parts) {
        assert.ok(lines.length && lines.every((copy) => contract.partOf(copy.id) === part && copy.lines.length), `part ${part}`);
        assert.equal(seq, Math.max(...lines.map((copy) => copy.seq)));
      }
      for (const job of info.jobs) assert.ok(parts.some((p) => p.done < job.seq), "a job stays only while a part waits for it");
      return { ...head, info, recent, parts };
    },
  };
}
