// Share your setup: one account shares addons, Home, settings, and optionally non-billed API keys via a 15-minute code.
const SHARE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 chars (no I, O, 0, 1)
const SHARE_CODE = /^[A-HJ-NP-Z2-9]{6}$/;
const SHARE_CODE_AGE = 15 * 60000, SHARE_CODE_KEPT = 86400000, SHARE_STOPPED_KEPT = 60 * 86400000;
const SHARE_MAX_OFFER = 512 * 1024, SHARE_MAX_LINKS = 20, SHARE_MAX_FROM = 5, SHARE_TRIES = 10;
// Settings kept per-account (vera/sync/share.js PERSONAL): AI stream check bills the member's key.
const SHARE_PERSONAL = ["veraAiStreamCheck"];

const shareText = (v, max) => typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max) : "";
function shareMask(email) {
  const at = typeof email === "string" ? email.lastIndexOf("@") : -1;
  return at > 0 ? email[0] + "••••" + email.slice(at).slice(0, 80) : "";
}
function shareNewCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), b => SHARE_ALPHABET[b & 31]).join("");
}
const shareStrings = (list, max) => Array.isArray(list) && list.length <= max && list.every(s => typeof s === "string" && s.length <= 300);

// Validate and normalize an offer payload; sets why.reason to "unknown-setting" or "invalid-offer".
function shareOffer(p, why = {}) {
  why.reason = "invalid-offer";
  if (!object(p) || p.v !== 1 || !Array.isArray(p.addons) || !p.addons.length || p.addons.length > 100) return null;
  const addons = [];
  for (const a of p.addons) {
    if (!object(a) || typeof a.transportUrl !== "string" || a.transportUrl.length > 4096 || !/^https?:\/\//i.test(a.transportUrl) ||
        !object(a.manifest) || typeof a.manifest.id !== "string" || !a.manifest.id || (a.flags !== undefined && !object(a.flags))) return null;
    addons.push({ transportUrl: a.transportUrl, manifest: a.manifest, flags: a.flags || {} });
  }
  let home = null, settings = null, keys = null;
  if (p.home != null) {
    if (!object(p.home) || !shareStrings(p.home.order, 500) || !shareStrings(p.home.hidden, 500) || !object(p.home.names) ||
        !Object.values(p.home.names).every(n => typeof n === "string" && n.length <= 100)) return null;
    home = { order: p.home.order, hidden: p.home.hidden, names: p.home.names };
  }
  if (p.settings != null) {
    if (!object(p.settings)) return null;
    const list = Object.entries(p.settings);
    if (list.length > 100 || !list.every(([, v]) => v === null || typeof v === "boolean" || Number.isFinite(v) || (typeof v === "string" && v.length <= 2000))) return null;
    if (list.some(([k]) => API_KEYS.includes(k))) return null;
    if (!list.every(([k]) => SHARED.has(k))) { why.reason = "unknown-setting"; return null; }
    // Drop personal opt-ins instead of refusing older clients that still include them.
    settings = Object.fromEntries(list.filter(([k]) => !SHARE_PERSONAL.includes(k)));
  }
  if (p.keys != null) {
    if (!object(p.keys) || !Object.entries(p.keys).every(([k, v]) => SHARE_KEYS.includes(k) && typeof v === "string" && v.length <= 2000)) return null;
    const present = Object.entries(p.keys).filter(([, v]) => v.trim());
    if (present.length) keys = Object.fromEntries(present);
  }
  if (typeof p.keep !== "boolean") return null;
  return { v: 1, addons, home, settings, keys, keep: p.keep };
}

function shareCredentials(body, last, now, { blocked, fingerprint }) {
  const enabled = body.keyChoice ?? last?.shareKeys;
  if (typeof enabled !== "boolean") return { keys: null };
  const keys = enabled && last?.shareKeys === true ? { ...last.keys } : {};
  const keyVersions = { ...last?.keyVersions };
  const keyDigests = { ...last?.keyDigests };
  for (const key of SHARE_KEYS) {
    const value = body.keys?.[key];
    const at = body.versions?.[key];
    const versioned = Number.isSafeInteger(at) && at >= 0 && at <= now + 86400000;
    const version = versioned ? at : 1;
    const previous = keyVersions[key] ?? (last?.keys?.[key] ? 1 : -1);
    if (!enabled) {
      // Keep the version and digest so a stale device can't republish a previous key after re-enabling.
      if (last?.keys?.[key]) {
        keyVersions[key] = previous;
        keyDigests[key] = fingerprint(key, last.keys[key]);
      }
      continue;
    }
    if (blocked(key, keys[key])) {
      delete keys[key];
      delete keyDigests[key];
    }
    if (version < previous) continue;
    const digest = fingerprint(key, value);
    if (version === previous && (keys[key] || !digest || digest !== keyDigests[key])) continue;
    if (!versioned && version > previous && (body.keyChoice !== true && (!value || last?.addons))) continue;
    if (value !== undefined && (typeof value !== "string" || value.length > 2000)) return null;
    if (digest && !blocked(key, value)) {
      keys[key] = value.trim();
      keyDigests[key] = digest;
    } else {
      delete keys[key];
      delete keyDigests[key];
    }
    keyVersions[key] = version;
  }
  return { keys: Object.keys(keys).length ? keys : null, shareKeys: enabled, keyVersions, keyDigests };
}

const shareLiveKeys = offer => offer?.shareKeys === true ? offer.keys || null : null;
const shareSetup = offer => {
  const { keyPublisher, keyVersions, keyDigests, shareKeys, keys, ...setup } = offer || {};
  return setup;
};
const shareHasKeysSQL = "json_extract(v, '$.shareKeys') IS 1 AND json_type(v, '$.keys') IS 'object'";

async function shareKeyFingerprints(keys) {
  return Promise.all(SHARE_KEYS.flatMap(key => {
    const value = typeof keys?.[key] === "string" && keys[key].trim();
    if (!value) return [];
    return [sha256(value).then(hash => ({ key, value, hash }))];
  }));
}

async function shareRememberCopy(db, member, v) {
  for (const { key, hash } of await shareKeyFingerprints(v && JSON.parse(v).keys)) {
    await db.prepare("INSERT OR IGNORE INTO share_key_history(member, field, fingerprint) VALUES (?, ?, ?)")
      .bind(member, key, hash).run();
  }
}

// Preview returned before taking a code: names and types only, never addon transport URLs.
function sharePreview(name, offer, rev) {
  return {
    name, rev, keep: offer.keep, home: !!offer.home, settings: !!offer.settings, keys: !!shareLiveKeys(offer),
    addons: offer.addons.map(a => ({
      name: shareText(a.manifest.name, 80) || "Unnamed addon",
      types: Array.isArray(a.manifest.types) ? a.manifest.types.filter(t => typeof t === "string").slice(0, 6).map(t => t.slice(0, 30)) : [],
    })),
  };
}

async function share(request, env, account, email) {
  const { body, status } = await bodyOf(request, SHARE_MAX_OFFER + 64 * 1024);
  if (status) return reply(request, status, { error: status === 413 ? "Your setup is too big to share." : "That isn't a Vera share request." });
  if (!object(body) || typeof body.op !== "string") return reply(request, 400, { error: "That isn't a Vera share request." });
  if (["offer", "offerKeys"].includes(body.op) && own(body, "keyChoice") && typeof body.keyChoice !== "boolean") {
    return reply(request, 400, { error: "Choose whether to share API keys." });
  }
  const db = env.DB, now = Date.now(), hour = Math.floor(now / 3600000);
  await touchAccountActivity(db, account, now);
  const allowShareCredentials = envBool(env?.ALLOW_SHARE_CREDENTIALS, true);
  const credentialsDisabled = () => reply(request, 403, { error: "Sharing API keys is disabled on this sync server. Addon-only setup sharing is still available.", reason: "shareCredentialsDisabled" });
  const rows = async (sql, ...args) => (await db.prepare(sql).bind(...args).all()).results || [];
  const member = typeof body.member === "string" && body.member.length <= 64 ? body.member : "";
  const owner = typeof body.owner === "string" && body.owner.length <= 64 ? body.owner : "";
  const since = Number.isSafeInteger(body.since) ? body.since : 0;
  const rev = Number.isSafeInteger(body.rev) ? body.rev : 0;
  const token = typeof body.token === "string" && body.token.length === 36 ? body.token : "";
  const viewer = typeof body.viewer === "string" && /^[\w-]{1,40}$/.test(body.viewer) ? body.viewer : "";
  const stale = () => reply(request, 409, { error: "Sharing changed. Open Share your setup and try again.", reason: "changed" });
  const busy = () => reply(request, 409, { error: "Vera is already updating your addons. Try again in a moment.", reason: "busy" });
  const stoppedCode = () => reply(request, 410, { error: "This code ran out or was already used. Ask them for a new one.", reason: "ended" });
  const hasLock = "EXISTS (SELECT 1 FROM share_addon_locks WHERE member = ? AND token = ? AND until > ?)";
  const addonList = (added) => added ? JSON.parse(added) : [];
  const validAdded = (added) => Array.isArray(added) && added.length <= 400 && added.every(u => typeof u === "string" && u.length <= 4096);

  // Older clients could save borrowed values as ordinary settings; check current copies and history.
  async function borrowedKeyFilter(member, input, last) {
    const candidates = [...await shareKeyFingerprints(input), ...await shareKeyFingerprints(last)];
    const blocked = new Map(SHARE_KEYS.map(key => [key, new Set()]));
    if (candidates.length) {
      const sources = await rows("SELECT json_extract(o.v, '$.keys') AS offered, json_extract(p.v, '$.keys') AS pending " +
        "FROM share_links l LEFT JOIN share_offers o ON o.owner = l.owner " +
        "LEFT JOIN share_copy p ON p.owner = l.owner AND p.member = l.member WHERE l.member = ?", member);
      for (const source of sources) {
        for (const raw of [source.offered, source.pending]) {
          const keys = raw && JSON.parse(raw);
          for (const key of SHARE_KEYS) if (typeof keys?.[key] === "string") blocked.get(key).add(keys[key].trim());
        }
      }
      const matches = await rows("SELECT field, fingerprint FROM share_key_history WHERE member = ? " +
        "AND (field, fingerprint) IN (VALUES " + candidates.map(() => "(?, ?)").join(", ") + ")",
        member, ...candidates.flatMap(({ key, hash }) => [key, hash]));
      for (const { key, value, hash } of candidates) {
        if (matches.some(match => match.field === key && match.fingerprint === hash)) blocked.get(key).add(value);
      }
    }
    return {
      blocked: (key, value) => typeof value === "string" && blocked.get(key).has(value.trim()),
      fingerprint: (key, value) => typeof value === "string"
        ? candidates.find(candidate => candidate.key === key && candidate.value === value.trim())?.hash : undefined,
    };
  }

  async function archiveChangedKeys(last, next) {
    if (same(last, next)) return;
    for (const { key, value, hash } of await shareKeyFingerprints(last)) {
      if (next?.[key] === value) continue;
      await db.prepare("INSERT OR IGNORE INTO share_key_history(member, field, fingerprint) " +
        "SELECT member, ?, ? FROM share_links WHERE owner = ?").bind(key, hash, account).run();
    }
  }

  async function archivePending(owner, member) {
    const [copy] = await rows("SELECT v FROM share_copy WHERE owner = ? AND member = ?", owner, member);
    if (copy) await shareRememberCopy(db, member, copy.v);
  }

  async function archiveLink(owner, member) {
    const [offer] = await rows("SELECT o.v FROM share_links l JOIN share_offers o ON o.owner = l.owner " +
      "WHERE l.owner = ? AND l.member = ?", owner, member);
    if (offer) await shareRememberCopy(db, member, offer.v);
  }

  async function typed() {
    const reserved = await db.prepare("INSERT INTO share_tries(account, hour, n) VALUES (?, ?, 1) " +
      "ON CONFLICT(account, hour) DO UPDATE SET n = n + 1 WHERE n < ?").bind(account, hour, SHARE_TRIES).run();
    if (!reserved.meta.changes) return { refusal: reply(request, 429, { error: "Too many codes tried. Wait an hour, then try again.", reason: "tries" }) };
    const code = typeof body.code === "string" ? body.code.toUpperCase().replace(/[\s-]/g, "") : "";
    const [c] = SHARE_CODE.test(code) ? await rows("SELECT c.owner, c.expires, c.used_by, c.used_at, o.name, " +
      "CASE WHEN c.used_by IS NULL THEN o.v ELSE p.v END AS v, " +
      "CASE WHEN c.used_by IS NULL THEN o.rev ELSE p.rev END AS rev, l.added, kc.enabled AS can_grant, " +
      "g.since IS NOT NULL AND json_extract(o.v, '$.shareKeys') = 1 AND json_type(o.v, '$.keys') = 'object' AS has_keys FROM share_codes c " +
      "LEFT JOIN share_offers o ON o.owner = c.owner " +
      "LEFT JOIN share_key_codes kc ON kc.code = c.code " +
      "LEFT JOIN share_links l ON l.owner = c.owner AND l.member = c.used_by AND l.since = c.used_at AND l.stopped IS NULL " +
      "LEFT JOIN share_key_grants g ON g.owner = l.owner AND g.member = l.member AND g.since = l.since " +
      "LEFT JOIN share_copy p ON p.owner = l.owner AND p.member = l.member WHERE c.code = ?", code) : [];
    if (!c) {
      return { refusal: reply(request, 404, { error: "That code doesn't match. Check it with them.", reason: "wrong" }) };
    }
    if (c.owner === account) return { refusal: reply(request, 409, { error: "That's your own code: type it on the other person's phone.", reason: "own" }) };
    if (c.used_by && c.used_by !== account) return { refusal: reply(request, 410, { error: "Someone used this code already. Ask them for a new one.", reason: "used" }) };
    if (c.expires <= now || !c.v) return { refusal: stoppedCode() };
    await db.prepare("UPDATE share_tries SET n = n - 1 WHERE account = ? AND hour = ?").bind(account, hour).run();
    return { code, c, offer: JSON.parse(c.v) };
  }

  try {
    switch (body.op) {
      case "offer": {
        if (!allowShareCredentials && (body.keyChoice === true || hasNonEmptyShareKeys(body.keys) || hasNonEmptyShareKeys(body.offer?.keys))) {
          return credentialsDisabled();
        }
        const why = {};
        const offer = shareOffer(body.offer, why);
        if (!offer) return reply(request, 400, { error: "That setup can't be shared.", reason: why.reason });
        const [previous] = await rows("SELECT v, rev, name FROM share_offers WHERE owner = ?", account);
        const last = previous ? JSON.parse(previous.v) : null;
        // Legacy uploads included keys in the setup without an explicit account-wide choice; ignore that field.
        const credentialsFilter = await borrowedKeyFilter(account, body.keys, last?.keys);
        const credentials = shareCredentials({
          ...body, keyChoice: previous ? undefined : (!allowShareCredentials ? false : body.keyChoice),
          keys: allowShareCredentials ? body.keys : undefined,
        }, last, now, credentialsFilter);
        if (!credentials) return reply(request, 400, { error: "Those API keys can't be shared." });
        if (previous && body.keyChoice === true && last.shareKeys !== true) return stale();
        const setup = { ...offer, ...credentials };
        const v = same(setup, last) ? previous.v : JSON.stringify(setup);
        if (bytes(v) > SHARE_MAX_OFFER) return reply(request, 413, { error: "Your setup is too big to share." });
        const name = shareText(body.name, 40) || shareMask(email) || "Someone";
        await archiveChangedKeys(last?.keys, credentials.keys);
        await db.prepare("INSERT INTO share_offers(owner, name, v, rev, at) VALUES (?, ?, ?, 1, ?) ON CONFLICT(owner) DO UPDATE SET " +
          "name = excluded.name, v = excluded.v, at = excluded.at, rev = share_offers.rev + ? " +
          "WHERE share_offers.rev = ? AND share_offers.v = ? AND share_offers.name = ? " +
          "AND (share_offers.v <> excluded.v OR share_offers.name <> excluded.name)")
          .bind(account, name, v, now, name !== previous?.name || !same(shareSetup(setup), shareSetup(last)) ? 1 : 0,
            previous?.rev || 0, previous?.v ?? "", previous?.name ?? "").run();
        const [row] = await rows("SELECT rev FROM share_offers WHERE owner = ? AND name = ? AND v = ?", account, name, v);
        return row ? reply(request, 200, { ok: true, rev: row.rev, hasKeys: allowShareCredentials && !!shareLiveKeys(setup), shareKeys: allowShareCredentials && !!setup.shareKeys }) : stale();
      }
      case "code": {
        if (!allowShareCredentials && body.hasKeys === true) return credentialsDisabled();
        const [offer] = await rows("SELECT " + (allowShareCredentials ? shareHasKeysSQL : "0") + " AS has_keys FROM share_offers WHERE owner = ? AND rev = ? " +
          "AND json_array_length(v, '$.addons') > 0", account, rev);
        if (!offer) return reply(request, 409, { error: "Your setup wasn't saved for sharing. Try again.", reason: "changed" });
        if (typeof body.hasKeys === "boolean" && body.hasKeys !== !!offer.has_keys) {
          return reply(request, 409, { error: "Your API key sharing setting changed on another device. Check the switch and try again.", reason: "staleKeys" });
        }
        const [links] = await rows("SELECT COUNT(*) AS n FROM share_links WHERE owner = ? AND stopped IS NULL", account);
        if (links.n >= SHARE_MAX_LINKS) return reply(request, 409, { error: `You share with ${SHARE_MAX_LINKS} accounts already: stop sharing with one first.` });
        for (let attempt = 0; attempt < 4; attempt++) {
          const code = shareNewCode();
          const stmts = [
            db.prepare("INSERT OR IGNORE INTO share_codes(code, owner, made, expires) SELECT ?, owner, ?, ? FROM share_offers " +
              "WHERE owner = ? AND rev = ? AND json_array_length(v, '$.addons') > 0 AND (" + (allowShareCredentials ? shareHasKeysSQL : "0") + ") = ?")
              .bind(code, now, now + SHARE_CODE_AGE, account, rev, offer.has_keys),
            ...(allowShareCredentials ? [
              db.prepare("INSERT INTO share_key_codes(code, enabled) SELECT ?, " +
                "CASE WHEN json_extract(v, '$.shareKeys') = 1 AND json_type(v, '$.keys') = 'object' THEN 1 ELSE 0 END " +
                "FROM share_offers WHERE owner = ? AND changes() = 1").bind(code, account),
            ] : []),
            db.prepare("DELETE FROM share_codes WHERE owner = ? AND used_by IS NULL AND code <> ? AND changes() = 1")
              .bind(account, code),
          ];
          const result = await db.batch(stmts);
          if (Number(result[0].meta.changes) === 1) return reply(request, 200, { code, expires: now + SHARE_CODE_AGE, now });
          const [still] = await rows("SELECT " + (allowShareCredentials ? shareHasKeysSQL : "0") + " AS has_keys FROM share_offers WHERE owner = ? AND rev = ? " +
            "AND json_array_length(v, '$.addons') > 0", account, rev);
          if (!still) return reply(request, 409, { error: "Your setup changed. Open Share your setup and try again.", reason: "changed" });
          if (still.has_keys !== offer.has_keys || (typeof body.hasKeys === "boolean" && body.hasKeys !== !!still.has_keys)) {
            return reply(request, 409, { error: "Your API key sharing setting changed on another device. Check the switch and try again.", reason: "staleKeys" });
          }
        }
        return reply(request, 503, { error: "Couldn't make a code. Try again." });
      }
      case "keysOff":
      case "offerKeys": {
        const choice = body.op === "keysOff" ? false : body.keyChoice;
        if (!allowShareCredentials && (choice === true || hasNonEmptyShareKeys(body.keys))) {
          return credentialsDisabled();
        }
        for (let attempt = 0; attempt < 3; attempt++) {
          const [previous] = await rows("SELECT v, rev FROM share_offers WHERE owner = ?", account);
          if (!previous) {
            if (typeof choice !== "boolean") return stale();
            const saved = await db.prepare("INSERT OR IGNORE INTO share_offers(owner, name, v, rev, at) VALUES (?, '', ?, 1, ?)")
              .bind(account, JSON.stringify({ shareKeys: choice }), now).run();
            return saved.meta.changes ? reply(request, 200, { ok: true }) : stale();
          }
          const last = JSON.parse(previous.v);
          const setup = shareSetup(last);
          const credentials = setup.addons
            ? shareCredentials({ ...body, keyChoice: choice }, last, now, await borrowedKeyFilter(account, body.keys, last.keys))
            : { shareKeys: choice ?? last.shareKeys };
          if (!credentials) return reply(request, 400, { error: "Those API keys can't be shared." });
          const updated = { ...setup, ...credentials };
          if (same(updated, last)) return reply(request, 200, { ok: true });
          const v = JSON.stringify(updated);
          if (bytes(v) > SHARE_MAX_OFFER) return reply(request, 413, { error: "Your setup is too big to share." });
          await archiveChangedKeys(last.keys, credentials.keys);
          // A credential change must not start a new addon, Home, or settings copy.
          const saved = await db.prepare("UPDATE share_offers SET v = ?, at = ? WHERE owner = ? AND rev = ? AND v = ?")
            .bind(v, now, account, previous.rev, previous.v).run();
          if (saved.meta.changes) return reply(request, 200, { ok: true });
          if (choice !== undefined) return stale();
        }
        return stale();
      }
      case "codeState": {
        const code = typeof body.code === "string" ? body.code : "";
        const [c] = SHARE_CODE.test(code) ? await rows("SELECT c.used_by, c.used_at, c.expires, l.name, l.email FROM share_codes c " +
          "LEFT JOIN share_links l ON l.owner = c.owner AND l.member = c.used_by WHERE c.code = ? AND c.owner = ?", code, account) : [];
        if (!c) return reply(request, 200, { state: "ended", now });
        if (c.used_by) return reply(request, 200, { state: "used", member: { id: c.used_by, name: c.name || "", email: c.email || "", at: c.used_at }, now });
        return reply(request, 200, { state: c.expires > now ? "waiting" : "ended", expires: c.expires, now });
      }
      case "cancel": {
        const code = typeof body.code === "string" ? body.code : "";
        const result = await db.prepare("DELETE FROM share_codes WHERE code = ? AND owner = ? AND used_by IS NULL").bind(code, account).run();
        if (!result.meta.changes) {
          const [used] = await rows("SELECT 1 AS used FROM share_codes WHERE code = ? AND owner = ? AND used_by IS NOT NULL", code, account);
          if (used) return reply(request, 409, { error: "Someone already used this code. Open Share your setup to stop sharing with them.", reason: "used" });
        }
        return reply(request, 200, { ok: true });
      }
      case "peek": {
        const got = await typed();
        if (got.refusal) return got.refusal;
        const preview = sharePreview(got.c.name, got.offer, got.c.rev);
        preview.keys = allowShareCredentials && (got.c.used_by ? !!got.c.has_keys : !!got.c.can_grant && preview.keys);
        return reply(request, 200, { owner: got.c.owner, ...preview });
      }
      case "take": {
        const got = await typed();
        if (got.refusal) return got.refusal;
        const { code, c, offer } = got;
        if (owner !== c.owner || rev !== c.rev || !viewer) return stale();
        const name = shareText(body.name, 40) || shareMask(email) || "Someone";
        let blocked = false;
        if (!c.used_by) {
          const grant = allowShareCredentials && !!c.can_grant && !!shareLiveKeys(offer);
          if (typeof body.hasKeys === "boolean" && body.hasKeys !== grant) return stale();
          await archivePending(owner, account);
          const [claimed, , , , held] = await db.batch([
            db.prepare("UPDATE share_codes SET used_by = ?, used_at = MAX(?, COALESCE((SELECT since + 1 FROM share_links WHERE owner = ? AND member = ?), 0)) " +
              "WHERE code = ? AND owner = ? AND used_by IS NULL AND expires > ? " +
              "AND EXISTS (SELECT 1 FROM share_offers WHERE owner = ? AND rev = ? AND v = ?) " +
              "AND (SELECT COUNT(*) FROM share_links WHERE member = ? AND owner <> ? AND stopped IS NULL) < ? " +
              "AND (SELECT COUNT(*) FROM share_links WHERE owner = ? AND member <> ? AND stopped IS NULL) < ? " +
              "AND NOT EXISTS (SELECT 1 FROM share_addon_locks WHERE member = ? AND until > ?)")
              .bind(account, now, owner, account, code, owner, now, owner, rev, c.v, account, owner, SHARE_MAX_FROM, owner, account, SHARE_MAX_LINKS, account, now),
            db.prepare("INSERT INTO share_links(owner, member, name, email, keep, since, pulled) SELECT owner, used_by, ?, ?, ?, used_at, ? " +
              "FROM share_codes WHERE code = ? AND changes() = 1 ON CONFLICT(owner, member) DO UPDATE SET " +
              "name = excluded.name, email = excluded.email, keep = excluded.keep, since = excluded.since, pulled = excluded.pulled, " +
              "pulled_rev = NULL, stopped = NULL")
              .bind(name, shareMask(email), offer.keep ? 1 : 0, now, code),
            db.prepare("INSERT INTO share_copy(owner, member, viewer, rev, v) SELECT ?, ?, ?, ?, ? WHERE changes() = 1 " +
              "ON CONFLICT(owner, member) DO UPDATE SET viewer = excluded.viewer, rev = excluded.rev, v = excluded.v")
              .bind(owner, account, viewer, rev, JSON.stringify({ ...shareSetup(offer), keys: null })),
            db.prepare("INSERT INTO share_key_grants(owner, member, since) SELECT l.owner, l.member, l.since " +
              "FROM share_links l JOIN share_codes c ON c.owner = l.owner AND c.used_by = l.member AND c.used_at = l.since " +
              "WHERE c.code = ? AND l.owner = ? AND l.member = ? AND l.stopped IS NULL AND ? = 1 AND changes() = 1 " +
              "ON CONFLICT(owner, member) DO UPDATE SET since = excluded.since")
              .bind(code, owner, account, grant ? 1 : 0),
            db.prepare("SELECT 1 FROM share_addon_locks WHERE member = ? AND until > ?").bind(account, now),
          ]);
          blocked = !claimed.meta.changes && held.results.length > 0;
        }
        // The same member can recover a lost reply while this invitation is still live and pending.
        const [accepted] = await rows("SELECT c.used_by, c.expires, l.since, p.rev, p.viewer, g.since AS key_grant, o.v AS current_v FROM share_codes c " +
          "LEFT JOIN share_links l ON l.owner = c.owner AND l.member = c.used_by AND l.since = c.used_at AND l.stopped IS NULL " +
          "LEFT JOIN share_copy p ON p.owner = l.owner AND p.member = l.member " +
          "LEFT JOIN share_offers o ON o.owner = l.owner " +
          "LEFT JOIN share_key_grants g ON g.owner = l.owner AND g.member = l.member AND g.since = l.since " +
          "WHERE c.code = ? AND c.owner = ?", code, owner);
        if (!accepted || accepted.expires <= now) return stoppedCode();
        if (accepted.used_by && accepted.used_by !== account) return reply(request, 410, { error: "Someone used this code already. Ask them for a new one.", reason: "used" });
        if (!accepted.used_by) return blocked ? busy() : stale();
        if (!accepted.since || accepted.rev !== rev || accepted.viewer !== viewer) return stoppedCode();
        const hasKeys = allowShareCredentials && !!(accepted.key_grant && accepted.current_v && shareLiveKeys(JSON.parse(accepted.current_v)));
        return reply(request, 200, { owner, name: c.name, rev, since: accepted.since, hasKeys, offer: { ...shareSetup(offer), keys: null } });
      }
      case "pull": {
        if (!body.summary) await db.prepare("UPDATE share_links SET pulled = ? WHERE member = ? AND stopped IS NULL").bind(now, account).run();
        const list = await rows("SELECT l.owner, l.keep, l.stopped, l.since, l.pulled_rev, l.added, o.name, o.rev, o.v, " +
          "p.rev AS pending_rev, p.v AS pending_v, p.viewer, g.since AS key_grant FROM share_links l " +
          "LEFT JOIN share_offers o ON o.owner = l.owner LEFT JOIN share_copy p ON p.owner = l.owner AND p.member = l.member " +
          "LEFT JOIN share_key_grants g ON g.owner = l.owner AND g.member = l.member AND g.since = l.since " +
          "WHERE l.member = ? ORDER BY l.stopped IS NULL, l.since, l.owner", account);
        const out = await Promise.all(list.map(async l => {
          const stopped = !!l.stopped || !l.v;
          const added = addonList(l.added);
          const fresh = !stopped && (l.pulled_rev == null || (!!l.keep && l.rev > l.pulled_rev));
          const current = stopped ? null : JSON.parse(l.v);
          let keys = allowShareCredentials && l.key_grant ? shareLiveKeys(current) : null;
          if (keys) {
            const { blocked } = await borrowedKeyFilter(l.owner, keys);
            keys = Object.fromEntries(Object.entries(keys).filter(([key, value]) => !blocked(key, value)));
            if (!Object.keys(keys).length) keys = null;
          }
          const setup = fresh && !body.summary ? JSON.parse(l.pending_v || l.v) : null;
          const offer = setup && { v: setup.v, addons: setup.addons, home: setup.home, settings: setup.settings, keys: null, keep: setup.keep };
          return { owner: l.owner, name: l.name || "", since: l.since, rev: l.pending_rev || l.rev || 0, viewer: l.viewer,
            keep: !!l.keep, stopped, added, ...(!stopped && body.borrowedKeys === true ? { keys } : { hasKeys: !!keys }), ...(offer ? { offer } : {}) };
        }));
        if (body.borrowedKeys === true) {
          const seen = (await Promise.all(out.map(link => shareKeyFingerprints(link.keys)))).flat();
          if (seen.length) await db.batch(seen.map(({ key, hash }) =>
            db.prepare("INSERT OR IGNORE INTO share_key_history(member, field, fingerprint) VALUES (?, ?, ?)")
              .bind(account, key, hash)));
        }
        return reply(request, 200, { from: out, now });
      }
      // Serialize Stremio read/modify/write; recheck the share after acquiring the lock and before staging writes.
      case "lock": {
        const summary = body.summary === true;
        if (!summary && (!owner || !since)) return stale();
        const nextToken = crypto.randomUUID();
        const locked = await db.prepare("INSERT INTO share_addon_locks(member, token, until) VALUES (?, ?, ?) " +
          "ON CONFLICT(member) DO UPDATE SET token = excluded.token, until = excluded.until WHERE share_addon_locks.until <= ?")
          .bind(account, nextToken, Date.now() + 120000, Date.now()).run();
        if (!locked.meta.changes) return busy();
        const links = await rows("SELECT l.owner, l.since, l.stopped, l.added, l.pulled_rev, l.keep, COALESCE(p.rev, o.rev) AS rev " +
          "FROM share_links l LEFT JOIN share_copy p ON p.owner = l.owner AND p.member = l.member " +
          "LEFT JOIN share_offers o ON o.owner = l.owner WHERE l.member = ?", account);
        if (summary) return reply(request, 200, { token: nextToken, added: links.flatMap(l => addonList(l.added)) });
        const link = links.find(l => l.owner === owner && l.since === since);
        const work = link && (body.stopped ? link.stopped != null :
          link.stopped == null && link.rev === rev && (link.pulled_rev == null || (link.keep && link.pulled_rev < rev)));
        if (!work) {
          await db.prepare("DELETE FROM share_addon_locks WHERE member = ? AND token = ?").bind(account, nextToken).run();
          if (!body.stopped && link && link.stopped == null && rev > 0 && link.pulled_rev >= rev) {
            return reply(request, 200, { complete: true });
          }
          return stale();
        }
        const other = links.filter(l => l.owner !== owner);
        const active = other.filter(l => l.stopped == null).flatMap(l => addonList(l.added));
        const stopped = other.filter(l => l.stopped != null).flatMap(l => addonList(l.added));
        return reply(request, 200, { token: nextToken, added: addonList(link.added), other: [...new Set(active)], stopping: [...new Set(stopped)] });
      }
      case "unlock": {
        await db.prepare("DELETE FROM share_addon_locks WHERE member = ? AND token = ?").bind(account, token).run();
        return reply(request, 200, { ok: true });
      }
      case "stage":
      case "record": {
        if (!owner || !since || !token || !validAdded(body.added)) return stale();
        const staging = body.op === "stage";
        const [updated] = await rows("UPDATE share_links SET added = ? WHERE owner = ? AND member = ? AND since = ? AND " + hasLock +
          (staging ? " AND stopped IS NULL" : "") + " RETURNING stopped",
          JSON.stringify(body.added), owner, account, since, account, token, Date.now());
        return updated ? reply(request, 200, { ok: true, stopped: updated.stopped != null }) : stale();
      }
      // Home and settings only acknowledge the same active invitation, after its addon copy has been recorded.
      case "applied": {
        if (!owner || !since || !token || rev < 1) return stale();
        await archivePending(owner, account);
        const [updated] = await db.batch([
          db.prepare("UPDATE share_links SET pulled = ?, pulled_rev = ? WHERE owner = ? AND member = ? AND since = ? AND stopped IS NULL " +
            "AND (pulled_rev IS NULL OR (keep = 1 AND pulled_rev < ?)) AND ? = COALESCE((SELECT rev FROM share_copy WHERE owner = ? AND member = ?), " +
            "(SELECT rev FROM share_offers WHERE owner = ?), 0) AND " + hasLock)
            .bind(now, rev, owner, account, since, rev, rev, owner, account, owner, account, token, Date.now()),
          db.prepare("UPDATE share_copy SET rev = NULL, v = NULL WHERE owner = ? AND member = ? AND rev = ? AND changes() = 1").bind(owner, account, rev),
        ]);
        return updated.meta.changes ? reply(request, 200, { ok: true }) : stale();
      }
      case "leave": {
        if (!owner || !since || !token) return stale();
        await archiveLink(owner, account);
        const removed = await db.prepare("DELETE FROM share_links WHERE owner = ? AND member = ? AND since = ? AND stopped IS NOT NULL AND " + hasLock)
          .bind(owner, account, since, account, token, Date.now()).run();
        return removed.meta.changes ? reply(request, 200, { ok: true }) : stale();
      }
      case "links": {
        const list = await rows("SELECT member, name, email, keep, since, pulled, pulled_rev FROM share_links WHERE owner = ? AND stopped IS NULL ORDER BY since", account);
        const [o] = await rows("SELECT rev, v FROM share_offers WHERE owner = ?", account);
        const setup = o && JSON.parse(o.v);
        return reply(request, 200, {
          rev: o?.rev || 0, now, shareKeys: allowShareCredentials && setup?.shareKeys === true,
          allowShareCredentials,
          links: list.map(l => ({ id: l.member, name: l.name, email: l.email, keep: !!l.keep, since: l.since, pulled: l.pulled || 0, latest: !!o && l.pulled_rev === o.rev })),
        });
      }
      case "keep": {
        if (!member || typeof body.keep !== "boolean") return reply(request, 400, { error: "Keep whom up to date?" });
        await db.prepare("UPDATE share_links SET keep = ? WHERE owner = ? AND member = ? AND stopped IS NULL").bind(body.keep ? 1 : 0, account, member).run();
        return reply(request, 200, { ok: true });
      }
      case "stop": {
        if (!member) return reply(request, 400, { error: "Stop sharing with whom?" });
        await archivePending(account, member);
        await archiveLink(account, member);
        await db.batch([
          db.prepare("UPDATE share_links SET stopped = ? WHERE owner = ? AND member = ? AND stopped IS NULL").bind(now, account, member),
          db.prepare("DELETE FROM share_copy WHERE owner = ? AND member = ?").bind(account, member),
          db.prepare("DELETE FROM share_key_grants WHERE owner = ? AND member = ?").bind(account, member),
        ]);
        return reply(request, 200, { ok: true });
      }
      default:
        return reply(request, 400, { error: "That isn't a Vera share request." });
    }
  } catch {
    return reply(request, 503, { error: "Sharing is unavailable right now. Try again." });
  }
}
