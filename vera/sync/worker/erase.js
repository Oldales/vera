// "Delete my data" (POST /delete, body { confirm: "delete" }): everything this server stores for the account, in one
// transaction. Proved in vera/proofs/DeleteDataSpec.lean (erase_leaves_only_kept, erase_keeps_others, erase_twice).
// Kept on purpose, and listed in PRIVACY.md:
// - a stopped share link whose addons are still in the member's Stremio account: their Vera takes them off, then the
//   row goes (90 days at most, see scheduled). The account's own name and e-mail are taken out of it.
// - share_tries and log_spend: counters for hours or days. Deleting them would reset the limits they are for.
// - share_addon_locks: held for two minutes by a device that is changing this account's addons right now. Without it
//   this device could take addons off while the other one is still putting them in.
const ERASE_OWN = ["sync_accounts", "account_activity", "logs", "log_receipts", "log_report_receipts", "log_retention",
  "diary_lines", "diary_accounts", "diary_viewers", "diary_alias", "diary_markers"];
const ERASE_SHARE = ["share_codes", "share_links", "share_envelopes"];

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
  // (without its own table the entries are still in the one from before: "deleted" wouldn't be true)
  if (!has.has("sync_accounts")) throw new Error("sync_accounts is missing");
  const work = ERASE_OWN.filter((t) => has.has(t)).map((t) => db.prepare(`DELETE FROM ${t} WHERE account = ?`).bind(account));
  const share = ERASE_SHARE.filter((t) => has.has(t));
  // (they came in one migration. With only some of them the rules below can't run, and "deleted" wouldn't be true)
  if (share.length && share.length < ERASE_SHARE.length) throw new Error("share tables are missing");
  if (share.length) {
    work.push(
      db.prepare("DELETE FROM share_codes WHERE owner = ?").bind(account),
      // ('' and not NULL: NULL would make a used code work again; clear claimed member identity and key too)
      db.prepare("UPDATE share_codes SET used_by = '', member_pub = NULL, member_name = NULL, member_email = NULL, member_viewer = NULL, status = 'denied' WHERE used_by = ?").bind(account),
      db.prepare("DELETE FROM share_envelopes WHERE owner = ? OR member = ?").bind(account, account),
      db.prepare("DELETE FROM share_links WHERE (owner = ? OR member = ?) AND (added IS NULL OR added = '[]')").bind(account, account),
      db.prepare("UPDATE share_links SET stopped = ? WHERE (owner = ? OR member = ?) AND stopped IS NULL").bind(now, account, account),
      db.prepare("UPDATE share_links SET name = '', email = '' WHERE member = ?").bind(account),
      db.prepare("UPDATE share_links SET owner_name = '' WHERE owner = ?").bind(account),
    );
  }
  await db.batch(work);
  if (!has.has("share_links")) return 0;
  const left = await db.prepare("SELECT COUNT(*) AS n FROM share_links WHERE member = ?").bind(account).all();
  return Number(left.results[0].n);
}
