// Problem log storage: D1 row budgets (20 rows/entry, 250k daily total / 200k ordinary; 6k account / 4.8k ordinary; 20 reports/day).
const LOG_AGE = 30 * 86400000;
const LOG_ROWS_PER_ENTRY = 20;
const LOG_DAILY_ROWS = 250000, LOG_ACCOUNT_ROWS = 6000, LOG_ACCOUNT_ORDINARY_ROWS = 4800;
// LOG_DAILY_ROWS in the Worker's settings lowers the day's total (never raises it): on Cloudflare's free plan a day has
// 100,000 written rows for everything, sync first. Four fifths of it is for ordinary entries, as with the usual total, and an
// account gets a quarter of it at most (ProblemLogSpec.lean).
const logDailyRows = env => {
  const set = Number(env?.LOG_DAILY_ROWS || NaN);
  return Number.isSafeInteger(set) && set >= 0 ? Math.min(set, LOG_DAILY_ROWS) : LOG_DAILY_ROWS;
};
const LOG_ACCOUNT_REPORT_ROWS = 20 * LOG_ROWS_PER_ENTRY;
const LOG_REPORT_TEXT = 29000;
const LOG_TIMINGS = 200;
const LOG_KINDS = new Set(["player", "crash", "search", "home", "library", "sync", "update", "page", "addons", "timing", "party", "report"]);
const LOG_APPS = new Set(["Windows", "Web", "Android phone", "Android TV", "iPhone", "iPad"]);
const LOG_INSERT = "INSERT INTO logs(account,device,app,version,at,received,kind,profile,text,count,event,first_at,fingerprint)";
const LOG_UPSERT = " ON CONFLICT(account,device,fingerprint) DO UPDATE SET " +
  "count = logs.count + excluded.count, at = MAX(logs.at, excluded.at), first_at = MIN(logs.first_at, excluded.first_at), " +
  "received = excluded.received, text = CASE WHEN excluded.at >= logs.at THEN excluded.text ELSE logs.text END, " +
  "profile = CASE WHEN excluded.at >= logs.at THEN excluded.profile ELSE logs.profile END, " +
  "version = CASE WHEN excluded.at >= logs.at THEN excluded.version ELSE logs.version END";
// An exceeded limit becomes a negative spend; the schema rejects it and rolls back the D1 batch.
const LOG_SPEND = " ON CONFLICT(day, scope) DO UPDATE SET rows = CASE " +
  "WHEN log_spend.rows + excluded.rows <= ? THEN log_spend.rows + excluded.rows ELSE -1 END";

const REPORT_FIELDS = {
  code: "text", corrects: "id", description: "text", version: "text", app: "text", platform: "text", screen: "text",
  online: "scalar", settings: "settings", addons: [{ name: "text", configured: "scalar", catalogs: "scalar" }],
  library: { total: "scalar" },
  viewers: { count: "scalar", parentPin: "scalar", hiddenTitles: "scalar",
    current: { kids: "scalar", getsUnclaimed: "scalar" },
    sync: { on: "scalar", signedIn: "scalar", minutesAgo: "scalar", failures: "scalar", waiting: "scalar", titlesClaimed: "scalar" } },
  episodes: { showsIndexed: "scalar", withDatedEpisodes: "scalar" },
  calendar: { stremioEpisodes: "scalar", addedByDxbi: "scalar" },
  streamingServer: { state: "text", version: "text" },
  player: { kind: "text", streamState: "text", nativePlayer: "text", converted: "textOrScalar",
    video: { time: "scalar", duration: "scalar", width: "scalar", height: "scalar", error: "scalar", readyState: "scalar" } },
  device: { model: "text", android: "text", webView: "text", phone: "scalar",
    memoryMB: { total: "scalar", available: "scalar", low: "scalar" } },
  recent: { errors: "scalar", logs: "scalar", mpv: "scalar" },
};

function reportFields(value, shape) {
  const scalar = value === null || typeof value === "boolean" || Number.isFinite(value);
  if (shape === "scalar") return scalar ? value : undefined;
  if (shape === "id") return typeof value === "string" && /^[a-f\d]{24}$/.test(value) ? value : undefined;
  if (shape === "text" || shape === "textOrScalar") {
    if (typeof value === "string") return veraLogReportText(value.slice(0, 1600)).slice(0, 1600);
    return shape === "textOrScalar" && scalar ? value : undefined;
  }
  if (Array.isArray(shape)) return Array.isArray(value)
    ? value.slice(0, 40).filter(object).map(item => reportFields(item, shape[0])) : undefined;
  if (!object(value)) return undefined;
  if (shape === "settings") return Object.fromEntries(Object.entries(value)
    .filter(([name, setting]) => veraLogSettingName(name) && (typeof setting === "boolean" || Number.isFinite(setting))).slice(0, 120));
  return Object.fromEntries(Object.entries(shape).filter(([key]) => Object.hasOwn(value, key))
    .map(([key, field]) => [key, reportFields(value[key], field)]));
}

function cleanReport(text) {
  let report;
  try { report = JSON.parse(text); }
  catch { return ""; }
  return object(report) ? JSON.stringify(reportFields(report, REPORT_FIELDS)) : "";
}

async function keepLogs(request, env, account) {
  if (!envBool(env?.ENABLE_REMOTE_LOG, false)) {
    return reply(request, 403, { error: "Remote problem logging is disabled on this sync server.", reason: "remoteLogDisabled" });
  }
  const { body, status } = await bodyOf(request, 32 * 1024);
  if (status) return reply(request, status, { error: "Invalid problem log body." });
  if (!object(body) || !LOG_APPS.has(body.app) || typeof body.device !== "string" || !body.device.startsWith(body.app + " ") ||
      !/^[a-f\d]{12}$/.test(body.device.slice(body.app.length + 1)) ||
      veraLogVersion(body.version) === undefined || !Array.isArray(body.entries))
    return reply(request, 400, { error: "Invalid problem log." });
  if (body.account !== undefined && body.account !== account)
    return reply(request, 409, { error: "Problem log account changed." });
  if (body.entries.length > VERA_LOG_BATCH) return reply(request, 413, { error: "Too many log entries." });
  const now = Date.now(), { entries, device, app, version } = body;
  if (entries.some(entry => entry?.kind === "timing") && entries.some(entry => entry?.kind !== "timing"))
    return reply(request, 400, { error: "Timings go in a request of their own." });
  const singleReport = entries.length === 1 && entries[0]?.kind === "report";
  const clamp = at => Math.max(now - LOG_AGE, Math.min(at, now));
  // An empty or invalid batch can verify the account without writing. Automatic text is built from fixed codes.
  const builtTexts = entries.map(entry => object(entry) && LOG_KINDS.has(entry.kind) && entry.kind !== "report" && entry.text === undefined
    ? veraLogText(entry.kind, entry.code, entry.details) : null);
  const valid = entries.map((entry, index) => object(entry) && LOG_KINDS.has(entry.kind) && Number.isSafeInteger(entry.at) &&
    (entry.kind === "report"
      ? singleReport && typeof entry.event === "string" && typeof entry.text === "string" && entry.text.trim() !== "" && entry.text.length <= LOG_REPORT_TEXT
      : builtTexts[index] !== null) &&
    !(entry.firstAt != null && !Number.isSafeInteger(entry.firstAt)) &&
    !(entry.profile != null && typeof entry.profile !== "string") &&
    !(entry.event != null && (typeof entry.event !== "string" || !/^[a-z\d-]{1,60}$/i.test(entry.event))) &&
    !(entry.count != null && (!Number.isSafeInteger(entry.count) || entry.count < 1 || entry.count > 10000)) &&
    !(entry.version != null && (entry.kind === "report" || veraLogVersion(entry.version) === undefined)));
  const usable = valid.filter(Boolean).length;
  try {
    // Only accounts that sync with Vera can store problem logs in the shared D1 database.
    if (!usable) {
      const syncs = (await env.DB.prepare("SELECT 1 AS here FROM sync_accounts WHERE account = ?").bind(account).all()).results?.length > 0;
      if (!syncs) return reply(request, 403, { error: "The problem log is for accounts that sync with Vera." });
      return reply(request, 200, { ok: true, account, kept: 0, skipped: entries.length, results: entries.map(() => "refused") });
    }
    const reportEvent = singleReport ? entries[0].event ?? null : null;
    const reportText = singleReport ? cleanReport(entries[0].text) : "";
    const textOf = index => entries[index]?.kind === "report" ? reportText : builtTexts[index];
    const keepable = valid.map((ok, index) => ok && !!textOf(index).trim() && textOf(index).length <= LOG_REPORT_TEXT);
    const events = [...new Set(entries.filter((entry, index) => keepable[index] && entry.kind !== "report" && entry.event).map(entry => entry.event))];
    const day = Math.floor(now / 86400000);
    const ordinary = entries.some((entry, index) => keepable[index] && entry.kind !== "crash" && entry.kind !== "report");
    // Timings only run while half of the ordinary budget remains, leaving room for failures.
    const timings = ordinary && entries.some(entry => entry?.kind === "timing");
    const dailyRows = logDailyRows(env), ordinaryRows = Math.floor(dailyRows * 0.8);
    const accountRows = Math.min(LOG_ACCOUNT_ROWS, Math.floor(dailyRows / 4));
    const accountOrdinaryRows = Math.min(LOG_ACCOUNT_ORDINARY_ROWS, Math.floor(accountRows * 0.8));
    const scopes = [["", timings ? Math.floor(ordinaryRows / 2) : ordinary ? ordinaryRows : dailyRows],
      singleReport ? ["report:" + account, LOG_ACCOUNT_REPORT_ROWS]
        : [account, timings ? Math.floor(accountOrdinaryRows / 2) : ordinary ? accountOrdinaryRows : accountRows]];
    let preSql = "SELECT 'sync' AS tag, NULL AS scope, 0 AS rows, NULL AS digest, NULL AS text FROM sync_accounts WHERE account = ? " +
      "UNION ALL SELECT 'spend', scope, rows, NULL, NULL FROM log_spend WHERE day = ? AND scope IN (?, ?)";
    const preArgs = [account, day, scopes[0][0], scopes[1][0]];
    if (events.length) {
      preSql += " UNION ALL SELECT 'seen', NULL, 0, event, NULL FROM log_receipts WHERE account = ? AND device = ? AND event IN (" +
        events.map(() => "?").join(",") + ")";
      preArgs.push(account, device, ...events);
    }
    if (reportEvent) {
      preSql += " UNION ALL SELECT 'receipt', NULL, 0, digest, NULL FROM log_report_receipts WHERE account = ? AND device = ? AND event = ? " +
        "UNION ALL SELECT 'legacy', NULL, 0, NULL, text FROM logs WHERE account = ? AND device = ? AND event = ? AND kind = 'report'";
      preArgs.push(account, device, reportEvent, account, device, reportEvent);
    }
    const preRows = (await env.DB.prepare(preSql).bind(...preArgs).all()).results || [];
    if (!preRows.some(r => r.tag === "sync")) return reply(request, 403, { error: "The problem log is for accounts that sync with Vera." });
    const reportDigest = reportEvent && reportText ? await sha256(reportText) : null;
    const priorRow = reportEvent && entries[0].at >= now - VERA_LOG_REPORT_RETRY
      ? (preRows.find(r => r.tag === "receipt") || preRows.find(r => r.tag === "legacy"))
      : null;
    if (priorRow) return (reportDigest && reportText === entries[0].text && (priorRow.digest ? priorRow.digest === reportDigest : cleanReport(priorRow.text) === reportText))
      ? reply(request, 200, { ok: true, account, kept: 0, skipped: 0, results: ["accepted"] })
      : reply(request, 409, { error: "This report's id was used for another report." });
    if (singleReport && (entries[0].at < now - VERA_LOG_REPORT_RETRY || !reportText || reportText !== entries[0].text))
      return reply(request, 200, { ok: true, account, kept: 0, skipped: 1, results: ["refused"] });
    async function priorReport() {
      if (!reportEvent) return null;
      const [receipt, legacy] = (await env.DB.prepare(
        "SELECT digest, NULL AS text FROM log_report_receipts WHERE account=? AND device=? AND event=? " +
        "UNION ALL SELECT NULL, text FROM logs WHERE account=? AND device=? AND event=? AND kind='report'")
        .bind(account, device, reportEvent, account, device, reportEvent).all()).results || [];
      const stored = receipt || legacy;
      if (stored) return (stored.digest ? stored.digest === reportDigest : cleanReport(stored.text) === reportText)
        ? reply(request, 200, { ok: true, account, kept: 0, skipped: 0, results: ["accepted"] })
        : reply(request, 409, { error: "This report's id was used for another report." });
      return null;
    }
    const seen = new Set(preRows.filter(r => r.tag === "seen").map(r => r.digest));
    const writing = entries.map((entry, index) => {
      if (!keepable[index] || entry.kind === "report" || !entry.event) return keepable[index];
      if (seen.has(entry.event)) return false;
      seen.add(entry.event);
      return true;
    });
    const cost = writing.filter(Boolean).length * LOG_ROWS_PER_ENTRY;
    const results = entries.map((_, index) => keepable[index] ? "accepted" : "refused");
    const skipped = results.filter(r => r === "refused").length;
    if (!cost) return reply(request, 200, { ok: true, account, kept: 0, skipped, results });
    const spent = new Map(preRows.filter(r => r.tag === "spend").map(row => [row.scope, row.rows]));
    // full: nothing more of this kind today. The app waits for the next day by the server's clock (log-client.js, dayIsFull), so
    // a full log costs a device one request a kind, not one every few minutes. An app from before that tried again all day on a
    // 429: what isn't a report is refused for good instead, and it drops it.
    const over = index => (spent.get(scopes[index][0]) || 0) + cost > scopes[index][1];
    const full = () => !singleReport
      ? reply(request, 200, { ok: true, account, kept: 0, skipped: entries.length, full: true, now, results: entries.map(() => "refused") })
      : reply(request, 429, { ...(over(0) || over(1) ? { full: true, now } : {}), error: over(1)
        ? "Vera's server takes 20 reports a day from an account." : "Try again in a minute or when the problem log has room." });
    if (scopes.some(([scope, limit]) => (spent.get(scope) || 0) + cost > limit)) return await priorReport() || full();
    const spend = "INSERT INTO log_spend(day, scope, rows) VALUES ";
    const writes = scopes.map(([scope, limit], index) => singleReport && index === 0
      ? env.DB.prepare(spend + "(?, ?, CASE WHEN " +
        "EXISTS (SELECT 1 FROM logs WHERE account=? AND kind='report' AND (received>? OR (device=? AND event=?))) OR " +
        "EXISTS (SELECT 1 FROM log_report_receipts WHERE account=? AND device=? AND event=?) THEN -1 ELSE ? END)" + LOG_SPEND)
        .bind(day, scope, account, now - 60000, device, reportEvent, account, device, reportEvent, cost, limit)
      : env.DB.prepare(spend + "(?,?,?)" + LOG_SPEND).bind(day, scope, cost, limit));
    const logWrites = [];
    for (const [index, entry] of entries.entries()) {
      const report = entry?.kind === "report";
      if (!writing[index]) continue;
      const text = textOf(index);
      const at = report ? now : clamp(entry.at), firstAt = report ? now : clamp(Math.min(entry.firstAt ?? entry.at, entry.at));
      const profile = report || entry.kind === "timing" ? "" : veraLogName(entry.profile);
      const happened = entry.version ?? version;
      const values = [account, device, app, happened, at, now, entry.kind, profile,
        text, entry.count ?? 1, entry.event ?? null, firstAt,
        report ? null : await sha256(veraLogFingerprint(entry.kind, text) + "\u0000" + profile + "\u0000" + happened)];
      const params = "?,?,?,?,?,?,?,?,?,?,?,?,?";
      logWrites.push(writes.length);
      if (report) {
        writes.push(env.DB.prepare(LOG_INSERT + " VALUES (" + params + ")").bind(...values));
        if (reportEvent) writes.push(env.DB.prepare("INSERT INTO log_report_receipts(account,device,event,digest,received) VALUES (?,?,?,?,?)")
          .bind(account, device, reportEvent, reportDigest, now));
      } else if (entry.event) {
        writes.push(env.DB.prepare(LOG_INSERT + " SELECT " + params +
          " WHERE NOT EXISTS (SELECT 1 FROM log_receipts WHERE account=? AND device=? AND event=?)" + LOG_UPSERT)
          .bind(...values, account, device, entry.event));
        writes.push(env.DB.prepare("INSERT OR IGNORE INTO log_receipts(account,device,event,received) VALUES (?,?,?,?)")
          .bind(account, device, entry.event, now));
      } else {
        writes.push(env.DB.prepare(LOG_INSERT + " VALUES (" + params + ")" + LOG_UPSERT).bind(...values));
      }
    }
    if (entries.some((entry, index) => writing[index] && entry.kind === "timing" && entry.code === "summary"))
      writes.push(env.DB.prepare("DELETE FROM logs WHERE account = ? AND kind = 'timing' AND text LIKE 'Operation timing%' AND id NOT IN " +
        "(SELECT id FROM logs WHERE account = ? AND kind = 'timing' AND text LIKE 'Operation timing%' ORDER BY at DESC, id DESC LIMIT ?)")
        .bind(account, account, LOG_TIMINGS));
    let result;
    try { result = await env.DB.batch(writes); }
    catch (err) {
      if (!String(err?.message).includes("vera log admission denied")) throw err;
      return await priorReport() || full();
    }
    const kept = logWrites.reduce((n, index) => n + Number(result[index].meta.changes), 0);
    return reply(request, 200, { ok: true, account, kept, skipped, results });
  } catch {
    return reply(request, 503, { error: "Problem log storage is unavailable." });
  }
}
