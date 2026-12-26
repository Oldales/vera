// An account's synced entries are one row of sync_accounts: a save writes that row whatever it changed, and D1 counts rows
// (vera/sync/store.sql). Proved in vera/proofs/SyncStoreSpec.lean.
//   keys: [[k, t, s, bytes of the value], …] as JSON; vals: the values' JSON, one a line in the same order (JSON has no
//   line breaks in it); newest: the latest s; rev: another number after every save.
// Before this each entry was a row of `entries`. What is still there is taken in with the account's next save.
const valueLine = v => v.includes("\n") ? JSON.stringify(JSON.parse(v)) : v;

/** What the account has: { rev, rows: Map k → { t, s, v, l } (l: what it counts for in the account's size), old: the rows
 *  of `entries` in it }, and the results of `extra`. from: the values are left out (v undefined) when nothing was stored after it. */
async function readAccount(db, account, now, { from = -1, extra = [] } = {}) {
  const result = await batchWithActivity(db, [
    db.prepare("SELECT rev, keys, CASE WHEN newest > ? THEN vals END AS vals FROM sync_accounts WHERE account = ?").bind(from, account),
    db.prepare("SELECT k, t, v, s FROM entries WHERE account = ?").bind(account),
    ...extra,
  ], account, now, true);
  const row = result[0].results?.[0], old = result[1].results || [], rows = new Map();
  if (row) {
    const keys = JSON.parse(row.keys), vals = row.vals === null ? null : keys.length ? row.vals.split("\n") : [];
    if (vals && vals.length !== keys.length) throw new Error("Stored account is damaged.");
    for (const [i, [k, t, s, size]] of keys.entries()) rows.set(k, { t, s, v: vals?.[i], l: bytes(k) + size + ROW_OVERHEAD });
  }
  for (const e of old) if (!(rows.get(e.k)?.t >= e.t)) {
    const v = valueLine(e.v);
    rows.set(e.k, { t: e.t, s: e.s, v, l: bytes(e.k) + bytes(v) + ROW_OVERHEAD });
  }
  return { rev: row ? row.rev : null, rows, old: old.map(e => [e.k, e.t]), extra: result.slice(2, 2 + extra.length) };
}

/** Puts rows in the place of what was read. False when the account changed in between: nothing is saved then. */
async function saveAccount(db, account, read, rows, now) {
  const list = [...rows], vals = list.map(([, r]) => r.v);
  if (vals.some(v => typeof v !== "string" || v.includes("\n"))) throw new Error("Not a stored value.");
  const newest = list.reduce((n, [, r]) => Math.max(n, r.s), 0);
  const keys = JSON.stringify(list.map(([k, r]) => [k, r.t, r.s, r.l - bytes(k) - ROW_OVERHEAD]));
  const saved = await (read.rev === null
    // (from the clock: never a number the account had before it was deleted)
    ? db.prepare("INSERT INTO sync_accounts(account, rev, newest, keys, vals) VALUES (?, ?, ?, ?, ?) ON CONFLICT(account) DO NOTHING")
      .bind(account, now, newest, keys, vals.join("\n"))
    : db.prepare("UPDATE sync_accounts SET rev = rev + 1, newest = ?, keys = ?, vals = ? WHERE account = ? AND rev = ?")
      .bind(newest, keys, vals.join("\n"), account, read.rev)).run();
  if (Number(saved.meta?.changes) !== 1) return false;
  // Only now, and only the rows as they were read: one that stays is taken in again, which changes nothing.
  if (read.old.length) {
    try {
      await db.prepare("DELETE FROM entries WHERE account = ? AND EXISTS (SELECT 1 FROM json_each(?) w WHERE w.value ->> 0 = k AND w.value ->> 1 = t)")
        .bind(account, JSON.stringify(read.old)).run();
    } catch { /* they go with the next save */ }
  }
  return true;
}
const sizeOf = rows => { let n = 0; for (const r of rows.values()) n += r.l; return n; };

/** The rows without what this save's per-device kinds no longer need (SyncPruneSpec.lean): forYouSignals past
 *  SIGNAL_PRUNE_AGE or the MAX_SIGNAL_DEVICES newest, live ones first; statsShare and watchMarks only `null` ones older than
 *  DEVICE_TOMBSTONE_AGE. The same Map when nothing goes. */
function pruneDevices(rows, writes, now) {
  const gone = new Set(), seen = new Set();
  for (const w of writes) {
    const p = devicePrefixOf(w.k);
    if (!p || seen.has(p.prefix)) continue;
    seen.add(p.prefix);
    const group = [...rows].filter(([k]) => k.length > p.prefix.length && k.startsWith(p.prefix) && !k.includes("_", p.prefix.length));
    if (p.kind !== "forYouSignals") {
      for (const [k, r] of group) if (r.v === "null" && r.s < now - DEVICE_TOMBSTONE_AGE) gone.add(k);
      continue;
    }
    const kept = new Set(group.filter(([, r]) => r.s >= now - SIGNAL_PRUNE_AGE)
      .sort(([ka, a], [kb, b]) => (a.v === "null") - (b.v === "null") || b.s - a.s || b.t - a.t || (ka < kb ? 1 : -1))
      .slice(0, MAX_SIGNAL_DEVICES).map(([k]) => k));
    for (const [k] of group) if (!kept.has(k)) gone.add(k);
  }
  return gone.size ? new Map([...rows].filter(([k]) => !gone.has(k))) : rows;
}
