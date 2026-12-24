// "Delete my data" (POST /delete, body { confirm: "delete" }): everything this server stores for the account, in one
// transaction. Proved in vera/proofs/DeleteDataSpec.lean (erase_leaves_only_kept, erase_keeps_others, erase_twice).
// Kept on purpose, and listed in PRIVACY.md:
// - a stopped share link whose addons are still in the member's Stremio account: their Vera takes them off, then the
//   row goes (a year at most, see scheduled). The account's own name and e-mail are taken out of it.
// - share_key_history: one-way fingerprints of keys a share brought (180 days at most).
// - share_tries and log_spend: counters for hours or days. Deleting them would reset the limits they are for.
// - share_addon_locks: held for two minutes by a device that is changing this account's addons right now. Without it
//   this device could take addons off while the other one is still putting them in.
const ERASE_OWN = ["entries", "account_activity", "logs", "log_receipts", "log_report_receipts", "log_retention",
  "diary_lines", "diary_accounts", "diary_viewers", "diary_alias", "diary_markers"];
const ERASE_SHARE = ["share_offers", "share_codes", "share_links", "share_key_grants", "share_key_history", "share_copy"];

async function eraseAccount(request, env, account, main) {
  // (every Stremio profile of an account syncs into the same rows, so one of them could wipe everybody's)
  if (!main) return reply(request, 403, { error: "Only the account's main Stremio profile can delete its data.", reason: "mainProfile" });
  const { body, status } = await bodyOf(request, 1024);
  if (status) return reply(request, status, { error: "That isn't a Vera delete request." });
  if (!object(body) || body.confirm !== "delete") return reply(request, 400, { error: "That isn't a Vera delete request." });
  // (it may have been done when this fails, so the app reads a 5xx as "not sure")
  try { return reply(request, 200, { ok: true, deleted: true, pending: await eraseRows(env.DB, account, Date.now()) }); }
  catch { return reply(request, 503, { error: "Deleting is unavailable right now. Try again." }); }
}

/** Deletes them, and answers how many setups from others still have addons in this account. */
async function eraseRows(db, account, now) {
  // (a server that hasn't had every migration yet lacks some tables: it stores nothing in those)
  const found = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  const has = new Set(found.results.map((t) => t.name));
  const work = ERASE_OWN.filter((t) => has.has(t)).map((t) => db.prepare(`DELETE FROM ${t} WHERE account = ?`).bind(account));
  const share = ERASE_SHARE.filter((t) => has.has(t));
  // (they came in one migration. With only some of them the rules below can't run, and "deleted" wouldn't be true)
  if (share.length && share.length < ERASE_SHARE.length) throw new Error("share tables are missing");
  if (share.length) {
    // The keys that went through a share are remembered before its copies go, as when a share is stopped
    const copies = await db.prepare(
      "SELECT p.owner, p.member, p.v FROM share_copy p JOIN share_key_grants g ON g.owner = p.owner AND g.member = p.member " +
      "WHERE p.owner = ?1 OR p.member = ?1 " +
      "UNION ALL SELECT l.owner, l.member, o.v FROM share_links l JOIN share_offers o ON o.owner = l.owner " +
      "JOIN share_key_grants g ON g.owner = l.owner AND g.member = l.member AND g.since = l.since " +
      "WHERE l.owner = ?1 OR l.member = ?1").bind(account).all();
    // (one statement: D1 only allows so many in a request, and an owner can have 20 members with 3 keys each)
    const remember = await shareRememberCopies(db, copies.results, now);
    if (remember) work.push(remember);
    work.push(
      db.prepare("DELETE FROM share_offers WHERE owner = ?").bind(account),
      db.prepare("DELETE FROM share_codes WHERE owner = ?").bind(account), // (share_key_codes go with them)
      // ('' and not NULL: NULL would make a used code work again)
      db.prepare("UPDATE share_codes SET used_by = '' WHERE used_by = ?").bind(account),
      db.prepare("DELETE FROM share_copy WHERE owner = ? OR member = ?").bind(account, account),
      db.prepare("DELETE FROM share_key_grants WHERE owner = ? OR member = ?").bind(account, account),
      db.prepare("DELETE FROM share_links WHERE (owner = ? OR member = ?) AND (added IS NULL OR added = '[]')").bind(account, account),
      db.prepare("UPDATE share_links SET stopped = ? WHERE (owner = ? OR member = ?) AND stopped IS NULL").bind(now, account, account),
      db.prepare("UPDATE share_links SET name = '', email = '' WHERE member = ?").bind(account),
      // (0: from before fingerprints had a date, and those never ran out)
      db.prepare("UPDATE share_key_history SET seen_at = ? WHERE seen_at = 0 AND (member = ? OR owner = ?)").bind(now, account, account),
    );
  }
  await db.batch(work);
  if (!has.has("share_links")) return 0;
  const left = await db.prepare("SELECT COUNT(*) AS n FROM share_links WHERE member = ?").bind(account).all();
  return Number(left.results[0].n);
}
