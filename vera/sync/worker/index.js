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
    try { await diaryTick(env.DB, now); } catch { /* the diary's tables aren't there yet, or D1's writes are used up: next hour */ }
    if (!daily) return;
    // Activity-based idle-account pruning (never by when something was stored: a device may only read).
    // Accounts are only backfilled when `account_activity` is completely empty (1 row read otherwise, no scan). Those
    // without an `account_activity` row are never pruned until they sync.
    const rawDays = Number(env?.IDLE_ACCOUNT_DAYS);
    const idleDays = Number.isFinite(rawDays) && rawDays >= 90 && rawDays <= 180 ? rawDays : IDLE_ACCOUNT_DAYS_DEFAULT;
    // (last_seen may be IDLE_SEEN_THROTTLE behind. SyncStoreSpec.lean, pruned_was_away)
    const idleCutoff = now - idleDays * 86400000 - IDLE_SEEN_THROTTLE;
    const idle = "account IN (SELECT account FROM account_activity WHERE last_seen < ?)";
    const clearIdle = (tables) => env.DB.batch([
      env.DB.prepare(
        "INSERT OR IGNORE INTO account_activity(account, last_seen) " +
        "SELECT account, ? FROM sync_accounts WHERE NOT EXISTS (SELECT 1 FROM account_activity)",
      ).bind(now),
      ...tables.map((table) => env.DB.prepare(`DELETE FROM ${table} WHERE ${idle}`).bind(idleCutoff)),
      env.DB.prepare(
        "DELETE FROM account_activity WHERE last_seen < ? " +
        "AND NOT EXISTS (SELECT 1 FROM share_links l WHERE (l.owner = account_activity.account OR l.member = account_activity.account) " +
        "AND (l.stopped IS NULL OR (l.added IS NOT NULL AND l.added <> '[]')))",
      ).bind(idleCutoff),
    ]);
    // An account's diary only goes together with its entries (SyncPruneSpec.lean, diary_goes_with_the_entries)
    try {
      await clearIdle(["sync_accounts", "diary_parts", "diary_heads"]).catch((error) => {
        if (!String(error?.message).includes("no such table: diary_")) throw error;
        return clearIdle(["sync_accounts"]);
      });
    } catch { /* a table isn't there yet on a server that wasn't migrated */ }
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
      // share: whether this account shares its setup or has one from someone (a stopped one too, until its addons are
      // off), in the same call: an app with neither asks nothing of /share (vera/sync/share.js, heard)
      const extra = body.share === 1 ? [env.DB.prepare("SELECT EXISTS(SELECT 1 FROM share_links WHERE owner = ?1 AND stopped IS NULL) AS owner, " +
        "EXISTS(SELECT 1 FROM share_links WHERE member = ?1) AS member").bind(account)] : [];
      let diary = diaryAlong(env.DB, account, body.diary, now), diaryRead = null;
      const window = Math.max(0, since - 60000);
      let sharing = null, reset = false, rows, written, echoSettings, behind, refused;
      // Everything is worked out from the account as it was read, and saved only if it still is that (SyncStoreSpec.lean,
      // save_on_what_is_there). A device that sends nothing gets the values only when there is something new for it.
      for (let attempt = 0; ; attempt++) {
        if (attempt === 8) return reply(request, 503, { error: "Too many changes at once: try again." });
        const readWith = (more) => readAccount(env.DB, account, now, { from: entries.length || !v2 ? -1 : window, extra: more, saving: entries.length > 0 || diary?.saving });
        let read;
        try { read = await readWith(attempt ? [] : [...extra, ...(diary?.reads || [])]); }
        catch (error) {
          // A server that wasn't migrated: no answer about it. Nor when it is all there is to save: a device can still read
          // when D1's writes for the day are used up
          if (!diary || attempt || (entries.length && !String(error?.message).includes("no such table: diary_"))) throw error;
          diary = null;
          read = await readWith(extra);
        }
        if (extra.length && !attempt) sharing = read.extra[0].results?.[0];
        if (diary && !attempt) diaryRead = read.extra.slice(extra.length);
        const stored = read.rows.get("settings");
        const kept = stored && (!v2 || entries.some(e => e.k === "settings")) ? JSON.parse(stored.v) : {};
        if (hasEncryptedKeys(kept) && !v2) return reply(request, 426, { error: "Update Vera to use this account's encrypted API-key sync." });
        const submitted = entries.find(e => e.k === "settings")?.raw;
        if (hasEncryptedKeys(kept) && submitted && API_KEYS.some(k => submitted[k] && !encrypted(submitted[k].v)))
          return reply(request, 409, { error: "Encrypted API keys cannot be replaced by plaintext. Enter the recovery key." });
        if (submitted && hasEncryptedKeys(submitted) && !v2) return reply(request, 426, { error: "Encrypted API keys require Vera sync protocol 2." });
        // The account was cleared after this device's last exchange: it sends all it has again (older clients ignore it).
        // Rows another returning device just put back don't hide that. Proved in SyncEndpointSpec.lean (wasCleared).
        if (since > 0 && now - since >= CLEARED_AFTER && [...read.rows.values()].every(r => r.s > since)) {
          reset = true;
          // What its entries were made from went with it: a row another device put back is echoed for a merge, never written
          // over as if this device had seen it. (Older clients would merge it with the copy that is gone.)
          if (partial) for (const e of entries) if (e.b) e.b = 0;
        }
        rows = read.rows;
        // First everything as sent. Only when that doesn't fit is it done item by item, to say what is refused. Same
        // answer: SyncQuotaSpec.lean, quick_refuses_nothing.
        for (const careful of [false, true]) {
          let writes = []; written = new Map(); echoSettings = false; behind = new Set(); refused = [];
          for (const e of entries) {
            const old = rows.get(e.k);
            if (e.k === "settings") {
              if (!object(kept)) return reply(request, 503, { error: "Stored settings need repair." });
              const merged = newestEach(kept, e.raw, now), v = JSON.stringify(merged);
              if (bytes(v) > MAX_VALUE) return reply(request, 413, { error: "Merged settings are too big to sync." });
              // (never happens: newestEach keeps an encrypted key over a plain one, and those are turned away above)
              if (API_KEYS.some(k => encrypted(kept[k]?.v) && !encrypted(merged[k]?.v)))
                return reply(request, 409, { error: "Encrypted API keys cannot be replaced by plaintext." });
              const changed = !old || !same(merged, kept);
              const t = old && changed ? Math.max(e.t, old.t + 1) : old?.t || e.t;
              if (changed) writes.push({ k: e.k, t, v, l: bytes(e.k) + bytes(v) + ROW_OVERHEAD });
              if (same(merged, e.raw)) written.set(e.k, t); else echoSettings = true;
            } else {
              // Skip stale/unbased mergeable keys and echo the stored row via behind so the rest of the batch still writes.
              if (old && (e.b !== undefined ? old.t > e.b : REQUIRE_BASE.test(e.k))) { behind.add(e.k); continue; }
              if (old && old.t >= e.t) continue;
              writes.push({ k: e.k, t: e.t, v: e.v, l: bytes(e.k) + e.vBytes + ROW_OVERHEAD });
              written.set(e.k, e.t);
            }
          }
          for (const w of writes) { w.added = !rows.has(w.k); w.delta = w.l - (rows.get(w.k)?.l || 0); }
          let room = sizeOf(rows), count = rows.size;
          if (careful && partial) {
            // What frees space first, then the urgent ones, then the smallest.
            const rank = w => w.delta <= 0 ? 0 : URGENT.test(w.k) ? 1 : 2;
            writes = writes.sort((a, b) => rank(a) - rank(b) || a.delta - b.delta).filter(w => {
              const keep = URGENT.test(w.k) ? 0 : 1;
              if ((w.delta > 0 && room + w.delta > MAX_ACCOUNT - keep * URGENT_BYTES) || (w.added && count >= MAX_ACCOUNT_ROWS - keep * URGENT_ROWS)) {
                refused.push(w.k);
                written.delete(w.k);
                if (w.k === "settings") echoSettings = false;
                return false;
              }
              room += w.delta;
              if (w.added) count++;
              return true;
            });
          } else if (careful) {
            const added = writes.filter(w => w.added).length;
            if (room + writes.reduce((n, w) => n + w.delta, 0) > MAX_ACCOUNT || (added > 0 && count + added > MAX_ACCOUNT_ROWS))
              return reply(request, 413, { error: "These profiles are too big to sync." });
          }
          if (!writes.length) break;
          let next = new Map(rows);
          for (const w of writes) next.set(w.k, { t: w.t, s: now, v: w.v, l: w.l });
          next = pruneDevices(next, writes, now);
          if (!careful) {
            // What ordinary items leave free is for the urgent ones (partial).
            const keep = list => partial && list.some(w => !URGENT.test(w.k)) ? 1 : 0;
            const grown = writes.filter(w => w.delta > 0), added = writes.filter(w => w.added);
            if (sizeOf(next) > MAX_ACCOUNT - keep(grown) * URGENT_BYTES || (added.length && next.size > MAX_ACCOUNT_ROWS - keep(added) * URGENT_ROWS)) {
              // (old rows of the devices written for make room first)
              rows = pruneDevices(rows, writes, now);
              continue;
            }
          }
          rows = next;
          break;
        }
        if (rows === read.rows || await saveAccount(env.DB, account, read, rows)) break;
      }
      // The diary after the entries, and whatever goes wrong with it is no reason to fail them: its lines wait.
      let diaryAnswer;
      if (diary) try { diaryAnswer = await diary.answer(diaryRead); } catch { /* (no answer: contract.js, ALONG WITH /sync) */ }
      // What this device doesn't have yet, less what it just sent.
      const again = new Set([...behind].slice(0, 60));
      let out = [...rows].filter(([k, r]) => written.get(k) !== r.t && (r.s > window || again.has(k) || (echoSettings && k === "settings")))
        .map(([k, r]) => ({ k, t: r.t, v: r.v }));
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
        (sharing ? `,"share":${JSON.stringify({ owner: !!sharing.owner, member: !!sharing.member })}` : "") +
        (diaryAnswer ? `,"diary":${JSON.stringify(diaryAnswer)}` : "") + "}");
    } catch (error) {
      if (String(error?.message).includes("no such table: sync_accounts")) return reply(request, 503, { error: "Sync storage migration is required." });
      return reply(request, 503, { error: "Sync storage is unavailable. Try again." });
    }
  },
};
