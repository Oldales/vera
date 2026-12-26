export default {
  async scheduled(event, env) {
    const cutoff = event.scheduledTime - LOG_AGE, now = event.scheduledTime;
    // Short-TTL cleanup runs every cron tick; multi-day retention runs once per UTC day on the hourly cron
    // (or always on manual/test/dedicated triggers). Proved in vera/proofs/SyncPruneSpec.lean.
    const work = [
      env.DB.prepare("DELETE FROM share_addon_locks WHERE until <= ?").bind(now),
      env.DB.prepare("DELETE FROM share_tries WHERE hour < ?").bind(Math.floor(now / 3600000) - 2),
    ];
    const daily = runDailyCron(event, now);
    if (daily) {
      work.push(
        env.DB.prepare("DELETE FROM logs WHERE at < ?").bind(cutoff),
        env.DB.prepare("DELETE FROM log_receipts WHERE received < ?").bind(cutoff),
        env.DB.prepare("DELETE FROM log_report_receipts WHERE received < ?").bind(event.scheduledTime - VERA_LOG_REPORT_RETRY - 86400000),
        env.DB.prepare("DELETE FROM log_spend WHERE day < ?").bind(Math.floor(event.scheduledTime / 86400000) - 2),
        env.DB.prepare("DELETE FROM share_codes WHERE expires < ?").bind(now - SHARE_CODE_KEPT),
        env.DB.prepare(
          "DELETE FROM share_envelopes WHERE at < ? OR NOT EXISTS (" +
          "SELECT 1 FROM share_links l WHERE l.owner = share_envelopes.owner AND l.member = share_envelopes.member AND l.stopped IS NULL)",
        ).bind(now - SHARE_ENVELOPE_AGE),
        env.DB.prepare(
          "DELETE FROM share_links WHERE stopped IS NOT NULL AND stopped < ? AND (" +
          "stopped < ? OR " +
          "(stopped < ? AND added LIKE '%://%') OR " +
          "(stopped < ? AND (added IS NULL OR added = '[]')))",
        ).bind(now - SHARE_LEGACY_URL_TTL, now - SHARE_STOPPED_HARD_TTL, now - SHARE_LEGACY_URL_TTL, now - SHARE_STOPPED_KEPT),
      );
    }
    await env.DB.batch(work);
    if (!daily) return;
    // Activity-based idle-account pruning (never prune on entries.s, which tracks writes, not reads).
    // Only backfill legacy accounts from `entries` when `account_activity` is completely empty (1 row read otherwise,
    // zero scan of `entries`). Accounts without an `account_activity` row are never pruned until they sync.
    const rawDays = Number(env?.IDLE_ACCOUNT_DAYS);
    const idleDays = Number.isFinite(rawDays) && rawDays >= 90 && rawDays <= 180 ? rawDays : IDLE_ACCOUNT_DAYS_DEFAULT;
    const idleCutoff = now - idleDays * 86400000;
    try {
      await env.DB.batch([
        env.DB.prepare(
          "INSERT OR IGNORE INTO account_activity(account, last_seen) " +
          "SELECT DISTINCT account, ? FROM entries WHERE NOT EXISTS (SELECT 1 FROM account_activity)",
        ).bind(now),
        env.DB.prepare("DELETE FROM entries WHERE account IN (SELECT account FROM account_activity WHERE last_seen < ?)").bind(idleCutoff),
        env.DB.prepare(
          "DELETE FROM account_activity WHERE last_seen < ? " +
          "AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.account = account_activity.account) " +
          "AND NOT EXISTS (SELECT 1 FROM share_links l WHERE (l.owner = account_activity.account OR l.member = account_activity.account) " +
          "AND (l.stopped IS NULL OR (l.added IS NOT NULL AND l.added <> '[]')))",
        ).bind(idleCutoff),
      ]);
    } catch { /* account_activity table not present on unmigrated DB */ }
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.protocol !== "https:") return reply(request, 426, { error: "Sync requires HTTPS." });
    if (url.pathname !== "/sync" && url.pathname !== "/log" && url.pathname !== "/share" && url.pathname !== "/delete" && url.pathname !== veraDiaryContract.PATH) return reply(request, 404, { error: "not found" });
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: headers(request) });
    if (request.method !== "POST") return reply(request, 405, { error: "POST only" });
    if (!env.DB || typeof env.IP_LIMIT?.limit !== "function" || typeof env.ACCOUNT_LIMIT?.limit !== "function")
      return reply(request, 503, { error: "Sync security bindings are missing." });
    const limitPrefix = url.pathname === "/log" ? "log:" : url.pathname === "/share" ? "share:" : url.pathname === "/delete" ? "delete:" : url.pathname === veraDiaryContract.PATH ? "diary:" : "";
    const clientIp = normalizeRateLimitIp(request.headers.get("CF-Connecting-IP"), "unknown");
    try {
      if (!(await env.IP_LIMIT.limit({ key: limitPrefix + clientIp })).success)
        return reply(request, 429, { error: "Too many requests: try again in a minute." });
    } catch { return reply(request, 503, { error: "Sync protection is unavailable." }); }
    if (url.pathname === "/log" && !envBool(env?.ENABLE_REMOTE_LOG, false)) {
      return reply(request, 403, { error: "Remote problem logging is disabled on this sync server.", reason: "remoteLogDisabled" });
    }
    const auth = request.headers.get("Authorization") || "";
    let key = auth.startsWith("Stremio ") ? auth.slice(8).trim() : "";
    if (!auth && /^text\/plain\b/i.test(request.headers.get("Content-Type") || "")) {
      const sent = await startOf(request);
      key = BODY_SESSION.exec(sent.start)?.[1].trim() || "";
      request = { url: request.url, method: request.method, headers: request.headers, sent };
    }
    if (!key || key.length > 200) return reply(request, 401, { error: "Sign in to Stremio to sync profiles." });
    let user;
    try { user = await userOf(key); } catch { return reply(request, 503, { error: "Stremio can't be reached right now." }); }
    if (!user) return reply(request, 401, { error: "Stremio doesn't know this session: sign in again." });
    const account = user.account;
    try {
      if (!(await env.ACCOUNT_LIMIT.limit({ key: limitPrefix + account })).success) return reply(request, 429, { error: "Too many requests: try again in a minute." });
    } catch { return reply(request, 503, { error: "Sync protection is unavailable." }); }
    if (url.pathname === "/log") return keepLogs(request, env, account);
    if (url.pathname === "/share") return share(request, env, account, user.email, !user.main, clientIp);
    if (url.pathname === veraDiaryContract.PATH) return keepDiary(request, env, account);
    if (url.pathname === "/delete") return eraseAccount(request, env, account, user.main);
    const parsed = await bodyOf(request);
    if (parsed.status) return reply(request, parsed.status, { error: parsed.status === 413 ? "Too much at once." : "That isn't a Vera sync." });
    const body = parsed.body, now = Date.now();
    if (!object(body) || (body.entries !== undefined && !Array.isArray(body.entries))) return reply(request, 400, { error: "That isn't a Vera sync." });
    // Protocol version lives in the body (not a custom header) to stay compatible with older CORS allowlists.
    const v2 = body.protocol === 2;
    const since = body.since === undefined ? 0 : Number(body.since), incoming = body.entries || [];
    if (!Number.isFinite(since) || since < 0) return reply(request, 400, { error: "Invalid sync cursor." });
    if (incoming.length > 200) return reply(request, 413, { error: "Too much at once." });
    const requireEncryptedKeys = envBool(env?.REQUIRE_ENCRYPTED_KEYS, false);
    // partial: this client reads `refused`, so what doesn't fit is refused key by key (older ones: the whole request, 413).
    const partial = body.partial === true;
    const entries = [], seen = new Set();
    for (const e of incoming) {
      if (!object(e) || typeof e.k !== "string" || !KEY.test(e.k)) return reply(request, 400, { error: `Not something dx.bi syncs: ${String(e?.k).slice(0, 200)}` });
      if (seen.has(e.k)) return reply(request, 400, { error: "Duplicate sync key." });
      seen.add(e.k);
      const raw = e.v === undefined ? null : e.v;
      const t = Number(e.t), v = JSON.stringify(raw), vBytes = bytes(v);
      if (SYNC_PACK_KEYS.test(e.k) && syncPack.isPacked(raw) && !syncPack.valid(raw)) return reply(request, 400, { error: "That isn't a Vera sync." });
      if (!Number.isFinite(t) || t <= 0 || t > now + 86400000) return reply(request, 400, { error: "Invalid sync revision." });
      if (vBytes > MAX_VALUE) return reply(request, 413, { error: `Too big to sync: ${e.k}` });
      if (e.k === "settings" && !validSettings(e.v, now)) return reply(request, 400, { error: "Invalid settings schema or revision." });
      if (e.k === "settings" && requireEncryptedKeys && hasPlaintextKeys(e.v)) {
        return reply(request, 403, { error: "This sync server requires encrypted API keys. Set up encrypted API-key sync in Settings.", reason: "encryptedKeysRequired" });
      }
      const b = e.b === undefined || e.k === "settings" ? undefined : Number(e.b);
      if (b !== undefined && (!Number.isFinite(b) || b < 0)) return reply(request, 400, { error: "Invalid sync revision." });
      entries.push({ k: e.k, t: Math.floor(t), v, vBytes, raw, b: b === undefined ? undefined : Math.floor(b) });
    }
    try {
      // Protocol-2 read-only requests go straight to indexed deltas; clients decode envelopes and cannot write/downgrade.
      let current = null, initialStored = null;
      // What the account has of these keys (and its settings), or all of it.
      const inventory = async (all) => (await env.DB.prepare(
        "SELECT k, t, LENGTH(CAST(k AS BLOB)) + LENGTH(CAST(v AS BLOB)) + 64 AS l, CASE WHEN k = 'settings' THEN v ELSE NULL END AS v FROM entries WHERE account = ?" +
        (all ? "" : " AND k IN (SELECT value FROM json_each(?))"),
      ).bind(account, ...(all ? [] : [JSON.stringify(["settings", ...entries.map(e => e.k).filter(k => k !== "settings")])])).all()).results || [];
      if (entries.length) {
        initialStored = await inventory(false);
        current = initialStored.find(r => r.k === "settings") || null;
        const currentSettings = current ? JSON.parse(current.v) : {};
        if (hasEncryptedKeys(currentSettings)) {
          if (!v2) return reply(request, 426, { error: "Update Vera to use this account's encrypted API-key sync." });
          const submitted = entries.find(e => e.k === "settings");
          if (submitted) {
            const next = submitted.raw;
            if (API_KEYS.some(k => next[k] && !encrypted(next[k].v))) return reply(request, 409, { error: "Encrypted API keys cannot be replaced by plaintext. Enter the recovery key." });
          }
        }
        if (entries.some(e => e.k === "settings" && hasEncryptedKeys(e.raw)) && !v2)
          return reply(request, 426, { error: "Encrypted API keys require Vera sync protocol 2." });
      } else if (!v2) {
        current = (await env.DB.prepare("SELECT v FROM entries WHERE account = ? AND k = 'settings'").bind(account).all()).results?.[0] || null;
        const currentSettings = current ? JSON.parse(current.v) : {};
        if (hasEncryptedKeys(currentSettings)) return reply(request, 426, { error: "Update Vera to use this account's encrypted API-key sync." });
      }
      // The account was cleared after this device's last exchange: it sends all it has again (older clients ignore it).
      // Rows another returning device just put back don't hide that. Proved in SyncEndpointSpec.lean (wasCleared).
      let reset = false;
      if (since > 0 && now - since >= CLEARED_AFTER) {
        const oldest = (await env.DB.prepare("SELECT MIN(s) AS s FROM entries WHERE account = ?").bind(account).all()).results?.[0]?.s ?? null;
        reset = oldest === null || oldest > since;
        // What its entries were made from went with it: a row another device put back is echoed for a merge, never written
        // over as if this device had seen it. (Older clients would merge it with the copy that is gone.)
        if (reset && partial) for (const e of entries) if (e.b) e.b = 0;
      }
      // share: whether this account shares its setup or has one from someone (a stopped one too, until its addons are
      // off), in the same call: an app with neither asks nothing of /share (vera/sync/share.js, heard)
      const extra = body.share === 1 ? [env.DB.prepare("SELECT EXISTS(SELECT 1 FROM share_links WHERE owner = ?1 AND stopped IS NULL) AS owner, " +
        "EXISTS(SELECT 1 FROM share_links WHERE member = ?1) AS member").bind(account)] : [];
      let changed = null, sharing = null;
      let echoSettings = false, written = new Map(), behind = new Set(), refused = [];
      // What this device doesn't have yet. landed: its own writes, already in the table when this is read.
      const changedSince = (landed = []) => {
        const again = [...behind].slice(0, 60);
        const window = echoSettings || again.length
          ? "(s > ?" + (echoSettings ? " OR k = 'settings'" : "") + (again.length ? " OR k IN (" + again.map(() => "?").join(",") + ")" : "") + ")"
          : "s > ?";
        return env.DB.prepare("SELECT k,t,v FROM entries WHERE account = ? AND " + window +
          (landed.length ? " AND NOT EXISTS (SELECT 1 FROM json_each(?) w WHERE w.value ->> 0 = k AND w.value ->> 1 = t)" : ""))
          .bind(account, Math.max(0, since - 60000), ...again, ...(landed.length ? [JSON.stringify(landed)] : []));
      };
      // First everything is written and the account's size checked once, at the end of the same transaction. Only when it
      // doesn't fit is the whole account read, to say what is refused. Same answer: SyncQuotaSpec.lean, quick_refuses_nothing.
      let careful = false;
      for (let attempt = 0; entries.length; attempt++) {
        if (attempt === 8) return reply(request, 503, { error: "Too many changes at once: try again." });
        const stored = attempt === 0 ? initialStored : await inventory(careful);
        const have = new Map(stored.map(r => [r.k, r]));
        let size = stored.reduce((n, r) => n + r.l, 0);
        let rowCount = stored.length;
        let addedRows = 0;
        let writes = []; written = new Map(); echoSettings = false; behind = new Set(); refused = [];
        for (const e of entries) {
          const old = have.get(e.k);
          if (e.k === "settings") {
            const kept = old ? JSON.parse(old.v) : {};
            if (!object(kept)) return reply(request, 503, { error: "Stored settings need repair." });
            const sent = e.raw;
            if (hasEncryptedKeys(kept)) {
              if (!v2) return reply(request, 426, { error: "Update Vera to use this account's encrypted API-key sync." });
              if (API_KEYS.some(k => sent[k] && !encrypted(sent[k].v))) {
                return reply(request, 409, { error: "Encrypted API keys cannot be replaced by plaintext. Enter the recovery key." });
              }
            }
            const merged = newestEach(kept, sent, now), value = JSON.stringify(merged);
            if (bytes(value) > MAX_VALUE) return reply(request, 413, { error: "Merged settings are too big to sync." });
            const nextRowSize = bytes(e.k) + bytes(value) + ROW_OVERHEAD;
            const delta = nextRowSize - (old?.l || 0);
            size += delta;
            if (!old) { rowCount++; addedRows++; }
            const changed = !old || !same(merged, kept);
            const t = old && changed ? Math.max(e.t, old.t + 1) : old?.t || e.t;
            if (changed) {
              const statement = old
                ? env.DB.prepare("UPDATE entries SET t = ?, v = ?, s = ? WHERE account = ? AND k = 'settings' AND t = ? AND v = ?").bind(t, value, now, account, old.t, old.v)
                : env.DB.prepare(`INSERT INTO entries(account,k,t,v,s)
                    SELECT ?, 'settings', ?, ?, ?
                    WHERE NOT EXISTS (SELECT 1 FROM entries WHERE account = ? AND k = 'settings')`)
                    .bind(account, t, value, now, account);
              writes.push({ k: e.k, t, delta, added: !old, statement });
            }
            if (same(merged, sent)) written.set(e.k, t); else echoSettings = true;
          } else {
            // Skip stale/unbased mergeable keys and echo the stored row via behind so the rest of the batch still writes.
            if (old && (e.b !== undefined ? old.t > e.b : REQUIRE_BASE.test(e.k))) { behind.add(e.k); continue; }
            if (old && old.t >= e.t) continue;
            const nextRowSize = bytes(e.k) + e.vBytes + ROW_OVERHEAD;
            const delta = nextRowSize - (old?.l || 0);
            size += delta;
            if (!old) { rowCount++; addedRows++; }
            // Guard against a concurrent newer revision committed after the inventory read before BEFORE INSERT triggers run.
            const statement = env.DB.prepare(
              "INSERT INTO entries(account,k,t,v,s) SELECT ?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM entries WHERE account=? AND k=? AND (t>=? OR t>?)) " +
              "ON CONFLICT(account,k) DO UPDATE SET t=excluded.t,v=excluded.v,s=excluded.s WHERE excluded.t > entries.t",
            ).bind(account, e.k, e.t, e.v, now, account, e.k, e.t, e.b ?? (REQUIRE_BASE.test(e.k) ? -1 : e.t));
            writes.push({ k: e.k, t: e.t, b: e.b, delta, added: !old, statement });
          }
        }
        if (partial) {
          // What frees space first, then the urgent ones, then the smallest.
          let room = stored.reduce((n, r) => n + r.l, 0), rows = stored.length;
          const rank = w => w.delta <= 0 ? 0 : URGENT.test(w.k) ? 1 : 2;
          writes = writes.sort((a, b) => rank(a) - rank(b) || a.delta - b.delta).filter(w => {
            if (!careful) return true;
            const keep = URGENT.test(w.k) ? 0 : 1;
            if ((w.delta > 0 && room + w.delta > MAX_ACCOUNT - keep * URGENT_BYTES) || (w.added && rows >= MAX_ACCOUNT_ROWS - keep * URGENT_ROWS)) {
              refused.push(w.k);
              if (w.k === "settings") { written.delete(w.k); echoSettings = false; }
              return false;
            }
            room += w.delta;
            if (w.added) rows++;
            return true;
          });
        } else if (careful && (size > MAX_ACCOUNT || (addedRows > 0 && rowCount > MAX_ACCOUNT_ROWS))) return reply(request, 413, { error: "These profiles are too big to sync." });
        if (writes.length) {
          // Prune stale per-device rows for any `(kind, viewer)` written in this batch using only the `(account, k)` PK
          // range scan (zero extra indexes, zero extra D1 round-trips, before `vera_sync_limit` so pruning frees quota).
          // `forYouSignals:*`: drop expired (>65d) and cap at MAX_SIGNAL_DEVICES active-first.
          // `statsShare:*` / `watchMarks:*`: NEVER drop live rows; prune only `'null'` tombstones older than 90d.
          // Proved in vera/proofs/SyncPruneSpec.lean.
          const seenPrefixes = new Set(), prunes = [];
          for (const w of writes) {
            const p = devicePrefixOf(w.k);
            if (!p || seenPrefixes.has(p.prefix)) continue;
            seenPrefixes.add(p.prefix);
            if (p.kind === "forYouSignals") {
              prunes.push(env.DB.prepare(
                "DELETE FROM entries WHERE account = ? AND k >= ? AND k < ? AND length(k) > ? AND instr(substr(k, ?), '_') = 0 " +
                "AND k NOT IN (" +
                "SELECT k FROM entries WHERE account = ? AND k >= ? AND k < ? AND length(k) > ? AND instr(substr(k, ?), '_') = 0 AND s >= ? " +
                "ORDER BY (v = 'null') ASC, s DESC, t DESC, k DESC LIMIT ?)",
              ).bind(
                account, p.prefix, p.end, p.prefix.length, p.deviceOffset,
                account, p.prefix, p.end, p.prefix.length, p.deviceOffset, now - SIGNAL_PRUNE_AGE, MAX_SIGNAL_DEVICES,
              ));
            } else {
              prunes.push(env.DB.prepare(
                "DELETE FROM entries WHERE account = ? AND k >= ? AND k < ? AND length(k) > ? AND instr(substr(k, ?), '_') = 0 " +
                "AND v = 'null' AND s < ?",
              ).bind(account, p.prefix, p.end, p.prefix.length, p.deviceOffset, now - DEVICE_TOMBSTONE_AGE));
            }
          }
          // What ordinary items leave free is for the urgent ones (partial, above).
          const keep = (list) => partial && !careful && list.some(w => !URGENT.test(w.k)) ? 1 : 0;
          const grown = writes.filter(w => w.delta > 0), added = writes.filter(w => w.added);
          const limit = env.DB.prepare("INSERT INTO vera_sync_limit(account, max_bytes, max_rows) VALUES(?,?,?)")
            .bind(account, MAX_ACCOUNT - keep(grown) * URGENT_BYTES, added.length ? MAX_ACCOUNT_ROWS - keep(added) * URGENT_ROWS : null);
          const settingsIndex = writes.findIndex(e => e.k === "settings");
          // Writes and answer in one call to D1. The answer leaves out what was just written; if a write lost to another
          // device after all, it is read again below. Proved in SyncEndpointSpec.lean (one_call_same_answer).
          const landed = writes.filter(e => e.k !== "settings" || written.has(e.k)).map(e => [e.k, e.t]);
          const changedIndex = writes.length + prunes.length + 1;
          let result;
          try { result = await batchWithActivity(env.DB, [...writes.map(e => e.statement), ...prunes, limit, changedSince(landed), ...extra], account, now); }
          catch (error) {
            if (careful || !String(error?.message).includes("VERA_SYNC_QUOTA")) throw error;
            // Reclaim expired/surplus per-device rows rolled back with the failed batch before careful re-reads inventory.
            if (prunes.length) await env.DB.batch(prunes);
            careful = true;
            continue;
          }
          if (settingsIndex >= 0 && Number(result[settingsIndex]?.meta?.changes) !== 1) continue;
          if (writes.every((_, index) => Number(result[index]?.meta?.changes) === 1)) changed = result[changedIndex].results || [];
          if (extra.length) sharing = result[changedIndex + 1].results?.[0];
          for (const [index, e] of writes.entries()) {
            if (e.k !== "settings" && Number(result[index]?.meta?.changes) === 1) written.set(e.k, e.t);
            else if (e.k !== "settings" && (e.b !== undefined || REQUIRE_BASE.test(e.k))) behind.add(e.k);
          }
        }
        break;
      }
      if (!changed) {
        const result = await batchWithActivity(env.DB, [changedSince(), ...extra], account, now, true);
        changed = result[0].results || [];
        if (extra.length) sharing = result[1].results?.[0];
      }
      let out = changed.filter(r => written.get(r.k) !== r.t);
      // An app that doesn't say it can unpack gets the value itself; one that is damaged is left out.
      if (body.pack !== 1 && out.some(r => SYNC_PACK_KEYS.test(r.k) && r.v.startsWith('{"$z":'))) {
        out = (await Promise.all(out.map(async r => {
          if (!SYNC_PACK_KEYS.test(r.k) || !r.v.startsWith('{"$z":')) return r;
          try { return { ...r, v: await syncPack.text(JSON.parse(r.v)) }; } catch { return null; }
        }))).filter(Boolean);
      }
      if (!v2 && out.some(r => r.k === "settings" && hasEncryptedKeys(JSON.parse(r.v))))
        return reply(request, 426, { error: "Update Vera to use this account's encrypted API-key sync." });
      // v is stored as JSON: it goes out as it is.
      return replyText(request, 200, `{"now":${now},"entries":[` +
        out.map(r => `{"k":${JSON.stringify(r.k)},"t":${r.t},"v":${r.v}}`).join(",") + "]" +
        (refused.length ? `,"refused":${JSON.stringify(refused)}` : "") + (reset ? ',"reset":true' : "") +
        // api 3: takes the session in the body and packed values. log: whether it keeps problem logs.
        `,"api":3,"log":${envBool(env?.ENABLE_REMOTE_LOG, false)}` +
        (sharing ? `,"share":${JSON.stringify({ owner: !!sharing.owner, member: !!sharing.member })}` : "") + "}");
    } catch (error) {
      if (String(error?.message).includes("VERA_SYNC_QUOTA")) return reply(request, 413, { error: "These profiles are too big to sync." });
      if (String(error?.message).includes("no such table: vera_sync_limit")) return reply(request, 503, { error: "Sync quota migration is required." });
      if (String(error?.message).includes("VERA_SYNC_ENCRYPTION")) return reply(request, 409, { error: "Encrypted API keys cannot be replaced by plaintext." });
      return reply(request, 503, { error: "Sync storage is unavailable. Try again." });
    }
  },
};
