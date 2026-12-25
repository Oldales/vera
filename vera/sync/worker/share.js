// Share your setup: one account shares addons, Home, settings, and optionally non-billed API keys via a 15-minute code.
const SHARE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 chars (no I, O, 0, 1)
const SHARE_CODE = /^[A-HJ-NP-Z2-9]{6}$/;
const SHARE_CODE_AGE = 15 * 60000, SHARE_CODE_KEPT = 86400000, SHARE_STOPPED_KEPT = 60 * 86400000;
const SHARE_STOPPED_ADDED_KEPT = 365 * 86400000, SHARE_COPY_AGE = 30 * 86400000;
const SHARE_MAX_OFFER = 512 * 1024, SHARE_MAX_LINKS = 20, SHARE_MAX_FROM = 5, SHARE_TRIES = 10;
const SHARE_MAX_TOTAL_LINKS = 40, SHARE_MAX_TOTAL_FROM = 20, SHARE_MAX_CODES_DAY = 60;
const SHARE_MAX_ADDED = 100, SHARE_MAX_ADDED_URL = 4096, SHARE_MAX_ADDED_BYTES = 256 * 1024;
// Settings kept per-account (vera/sync/share.js PERSONAL): AI settings bill the member's OpenRouter key.
const SHARE_PERSONAL = ["veraAiStreamCheck", "veraAiModel", "veraAiBillboard", "veraAiPosterCheck", "veraAiRerank"];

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
    let parsedUrl;
    try { parsedUrl = new URL(a.transportUrl); } catch { return null; }
    if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") return null;
    if (parsedUrl.username || parsedUrl.password) return null;
    if (!parsedUrl.hostname) return null;
    // Skip local/private addons (e.g. Stremio's Local Files on 127.0.0.1) instead of breaking the whole setup.
    if (isPrivateOrLoopbackHost(parsedUrl.hostname)) continue;
    addons.push({ transportUrl: parsedUrl.href, manifest: a.manifest, flags: a.flags || {} });
  }
  if (!addons.length) return null;
  let home = null, settings = null, keys = null;
  if (p.home != null) {
    if (!object(p.home) || !shareStrings(p.home.order, 500) || !shareStrings(p.home.hidden, 500) || !object(p.home.names) ||
        !Object.values(p.home.names).every(n => typeof n === "string" && n.length <= 100)) return null;
    if (p.home.order.length || p.home.hidden.length || Object.keys(p.home.names).length) {
      home = { order: p.home.order, hidden: p.home.hidden, names: p.home.names };
    }
  }
  if (p.settings != null) {
    if (!object(p.settings)) return null;
    const list = Object.entries(p.settings);
    if (list.length > 100 || !list.every(([, v]) => v === null || typeof v === "boolean" || Number.isFinite(v) || (typeof v === "string" && v.length <= 2000))) return null;
    if (list.some(([k]) => API_KEYS.includes(k))) return null;
    if (!list.every(([k]) => SHARED.has(k))) { why.reason = "unknown-setting"; return null; }
    // Drop personal opt-ins instead of refusing older clients that still include them; empty settings stays null.
    const filtered = list.filter(([k]) => !SHARE_PERSONAL.includes(k));
    if (filtered.length) settings = Object.fromEntries(filtered);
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

/** One statement that remembers the keys in all of `copies` ({ member, v, owner }), or null when they have none. */
async function shareRememberCopies(db, copies, now) {
  const seen = (await Promise.all(copies.map(async ({ member, v, owner }) =>
    (await shareKeyFingerprints(v && JSON.parse(v).keys)).map(({ key, hash }) => [member, key, hash, now, owner || ""])))).flat();
  return seen.length ? db.prepare(
    "INSERT INTO share_key_history(member, field, fingerprint, seen_at, owner) " +
    "SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4 FROM json_each(?) WHERE true " +
    "ON CONFLICT(member, field, fingerprint) DO UPDATE SET seen_at = MAX(share_key_history.seen_at, excluded.seen_at)",
  ).bind(JSON.stringify(seen)) : null;
}
async function shareRememberCopy(db, member, v, now = Date.now(), owner = "") {
  await (await shareRememberCopies(db, [{ member, v, owner }], now))?.run();
}

// Preview returned before taking a code: names, types, host (including non-default port; never path/query/tokens), and setting keys.
function sharePreview(name, offer, rev) {
  return {
    name, rev, keep: offer.keep, home: !!offer.home, settings: !!offer.settings, keys: !!shareLiveKeys(offer),
    settingKeys: offer.settings ? Object.keys(offer.settings).filter(k => !SHARE_PERSONAL.includes(k)).slice(0, 50) : [],
    addons: offer.addons.map(a => {
      let host = "", insecure = false;
      try {
        const u = new URL(a.transportUrl);
        host = (u.host || u.hostname || "").slice(0, 120);
        insecure = u.protocol === "http:";
      } catch { /* fallback empty */ }
      return {
        name: shareText(a.manifest.name, 80) || "Unnamed addon",
        host,
        insecure,
        types: Array.isArray(a.manifest.types) ? a.manifest.types.filter(t => typeof t === "string").slice(0, 6).map(t => t.slice(0, 30)) : [],
      };
    }),
  };
}

const shareRows = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).all()).results || [];
const shareCredentialsAllowed = env => envBool(env?.ALLOW_SHARE_CREDENTIALS, true);
const shareAddonList = added => added ? JSON.parse(added) : [];

// Older clients could save borrowed values as ordinary settings; check current copies and history.
async function borrowedKeyFilter(db, member, input, last) {
  const candidates = [...await shareKeyFingerprints(input), ...await shareKeyFingerprints(last)];
  const blocked = new Map(SHARE_KEYS.map(key => [key, new Set()]));
  if (candidates.length) {
    const sources = await shareRows(db, "SELECT json_extract(o.v, '$.keys') AS offered, json_extract(p.v, '$.keys') AS pending " +
      "FROM share_links l LEFT JOIN share_offers o ON o.owner = l.owner " +
      "LEFT JOIN share_copy p ON p.owner = l.owner AND p.member = l.member WHERE l.member = ?", member);
    for (const source of sources) {
      for (const raw of [source.offered, source.pending]) {
        const keys = raw && JSON.parse(raw);
        for (const key of SHARE_KEYS) if (typeof keys?.[key] === "string") blocked.get(key).add(keys[key].trim());
      }
    }
    const matches = await shareRows(db, "SELECT field, fingerprint FROM share_key_history WHERE member = ? " +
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

/** The setups shared with this account, as "pull" answers them. summary: without the setups themselves, for a look. The
 *  sync answer carries the summary with its keys, so a device asks once for both. */
async function sharedWith(env, account, now, { summary, borrowedKeys }) {
  const db = env.DB, allowShareCredentials = shareCredentialsAllowed(env);
  const pulled = summary ? [] : [db.prepare("UPDATE share_links SET pulled = ? WHERE member = ? AND stopped IS NULL").bind(now, account)];
  const list = (await batchWithActivity(db, [...pulled, db.prepare("SELECT l.owner, l.keep, l.allow_keep, l.allow_home, l.allow_settings, l.stopped, l.since, l.pulled_rev, l.added, o.name, o.rev, o.v, " +
    "p.rev AS pending_rev, p.v AS pending_v, p.viewer, g.since AS key_grant FROM share_links l " +
    "LEFT JOIN share_offers o ON o.owner = l.owner LEFT JOIN share_copy p ON p.owner = l.owner AND p.member = l.member " +
    "LEFT JOIN share_key_grants g ON g.owner = l.owner AND g.member = l.member AND g.since = l.since " +
    "WHERE l.member = ? ORDER BY l.stopped IS NULL, l.since, l.owner").bind(account)], account, now, summary))[pulled.length].results || [];
  const out = await Promise.all(list.map(async l => {
    const stopped = !!l.stopped || !l.v;
    const added = shareAddonList(l.added);
    const allowKeep = !!l.keep && !!l.allow_keep;
    const fresh = !stopped && (l.pulled_rev == null || (allowKeep && l.rev > l.pulled_rev));
    const current = stopped ? null : JSON.parse(l.v);
    let keys = allowShareCredentials && l.key_grant ? shareLiveKeys(current) : null;
    if (keys) {
      const { blocked } = await borrowedKeyFilter(db, l.owner, keys);
      keys = Object.fromEntries(Object.entries(keys).filter(([key, value]) => !blocked(key, value)));
      if (!Object.keys(keys).length) keys = null;
    }
    const setup = fresh && !summary ? JSON.parse(l.pending_v || l.v) : null;
    const allowedSettings = setup && l.allow_settings && setup.settings
      ? Object.fromEntries(Object.entries(setup.settings).filter(([k]) => !SHARE_PERSONAL.includes(k)))
      : null;
    const offer = setup && {
      v: setup.v,
      addons: setup.addons,
      home: l.allow_home ? setup.home : null,
      settings: allowedSettings && Object.keys(allowedSettings).length ? allowedSettings : null,
      keys: null,
      keep: allowKeep,
    };
    return { owner: l.owner, name: l.name || "", since: l.since, rev: l.pending_rev || l.rev || 0, viewer: l.viewer,
      keep: allowKeep, stopped, added, ...(!stopped && borrowedKeys ? { keys } : { hasKeys: !!keys }), ...(offer ? { offer } : {}) };
  }));
  if (borrowedKeys) {
    const seen = (await Promise.all(out.map(async link =>
      (await shareKeyFingerprints(link.keys)).map(item => ({ ...item, owner: link.owner }))
    ))).flat();
    if (seen.length) await db.batch(seen.map(({ owner: keyOwner, key, hash }) =>
      db.prepare(
        "INSERT INTO share_key_history(member, field, fingerprint, seen_at, owner) VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT(member, field, fingerprint) DO UPDATE SET seen_at = MAX(share_key_history.seen_at, excluded.seen_at)"
      ).bind(account, key, hash, now, keyOwner)));
  }
  return out;
}

async function share(request, env, account, email) {
  const { body, status } = await bodyOf(request, SHARE_MAX_OFFER + 64 * 1024);
  if (status) return reply(request, status, { error: status === 413 ? "Your setup is too big to share." : "That isn't a Vera share request." });
  if (!object(body) || typeof body.op !== "string") return reply(request, 400, { error: "That isn't a Vera share request." });
  if (["offer", "offerKeys"].includes(body.op) && own(body, "keyChoice") && typeof body.keyChoice !== "boolean") {
    return reply(request, 400, { error: "Choose whether to share API keys." });
  }
  const db = env.DB, now = Date.now(), hour = Math.floor(now / 3600000);
  if (body.op !== "pull") await touchAccountActivity(db, account, now); // (pull: with its own statements)
  const allowShareCredentials = shareCredentialsAllowed(env);
  const credentialsDisabled = () => reply(request, 403, { error: "Sharing API keys is disabled on this sync server. Addon-only setup sharing is still available.", reason: "shareCredentialsDisabled" });
  const rows = (sql, ...args) => shareRows(db, sql, ...args);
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
  const validAdded = (added) => Array.isArray(added) && added.length <= SHARE_MAX_ADDED &&
    added.every(u => typeof u === "string" && u.length <= SHARE_MAX_ADDED_URL && /^https?:\/\//i.test(u)) &&
    bytes(JSON.stringify(added)) <= SHARE_MAX_ADDED_BYTES;

  async function archiveChangedKeys(last, next) {
    if (same(last, next)) return;
    for (const { key, value, hash } of await shareKeyFingerprints(last)) {
      if (next?.[key] === value) continue;
      await db.prepare(
        "INSERT INTO share_key_history(member, field, fingerprint, seen_at, owner) " +
        "SELECT l.member, ?, ?, ?, ? FROM share_links l " +
        "JOIN share_key_grants g ON g.owner = l.owner AND g.member = l.member AND g.since = l.since " +
        "WHERE l.owner = ? AND l.stopped IS NULL " +
        "ON CONFLICT(member, field, fingerprint) DO UPDATE SET seen_at = MAX(share_key_history.seen_at, excluded.seen_at)"
      ).bind(key, hash, now, account, account).run();
    }
  }

  async function archivePending(owner, member) {
    const [copy] = await rows("SELECT p.v FROM share_copy p JOIN share_key_grants g ON g.owner = p.owner AND g.member = p.member WHERE p.owner = ? AND p.member = ?", owner, member);
    if (copy) await shareRememberCopy(db, member, copy.v, now, owner);
  }

  async function archiveLink(owner, member) {
    const [offer] = await rows("SELECT o.v FROM share_links l JOIN share_offers o ON o.owner = l.owner " +
      "JOIN share_key_grants g ON g.owner = l.owner AND g.member = l.member AND g.since = l.since " +
      "WHERE l.owner = ? AND l.member = ?", owner, member);
    if (offer) await shareRememberCopy(db, member, offer.v, now, owner);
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
        const credentialsFilter = await borrowedKeyFilter(db, account, body.keys, last?.keys);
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
        const [links] = await rows("SELECT COUNT(*) AS n, SUM(CASE WHEN stopped IS NULL THEN 1 ELSE 0 END) AS active FROM share_links WHERE owner = ?", account);
        if ((links.active || 0) >= SHARE_MAX_LINKS) return reply(request, 409, { error: `You share with ${SHARE_MAX_LINKS} accounts already: stop sharing with one first.` });
        if ((links.n || 0) >= SHARE_MAX_TOTAL_LINKS) return reply(request, 409, { error: "Too many pending or recent share links. Try again later." });
        const [recentCodes] = await rows("SELECT COUNT(*) AS n FROM share_codes WHERE owner = ? AND made > ?", account, now - SHARE_CODE_KEPT);
        if ((recentCodes.n || 0) >= SHARE_MAX_CODES_DAY) return reply(request, 429, { error: "Too many share codes created today. Try again tomorrow." });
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
            ? shareCredentials({ ...body, keyChoice: choice }, last, now, await borrowedKeyFilter(db, account, body.keys, last.keys))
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
        // ('': whoever used it deleted their data since, see erase.js)
        if (!c || c.used_by === "") return reply(request, 200, { state: "ended", now });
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
              "AND (SELECT COUNT(*) FROM share_links WHERE member = ? AND owner <> ?) < ? " +
              "AND (SELECT COUNT(*) FROM share_links WHERE owner = ? AND member <> ? AND stopped IS NULL) < ? " +
              "AND (SELECT COUNT(*) FROM share_links WHERE owner = ? AND member <> ?) < ? " +
              "AND NOT EXISTS (SELECT 1 FROM share_addon_locks WHERE member = ? AND until > ?)")
              .bind(account, now, owner, account, code, owner, now, owner, rev, c.v,
                account, owner, SHARE_MAX_FROM, account, owner, SHARE_MAX_TOTAL_FROM,
                owner, account, SHARE_MAX_LINKS, owner, account, SHARE_MAX_TOTAL_LINKS, account, now),
            db.prepare("INSERT INTO share_links(owner, member, name, email, keep, allow_keep, allow_home, allow_settings, since, pulled) " +
              "SELECT owner, used_by, ?, ?, ?, ?, ?, ?, used_at, ? " +
              "FROM share_codes WHERE code = ? AND changes() = 1 ON CONFLICT(owner, member) DO UPDATE SET " +
              "name = excluded.name, email = excluded.email, keep = excluded.keep, allow_keep = excluded.allow_keep, " +
              "allow_home = excluded.allow_home, allow_settings = excluded.allow_settings, since = excluded.since, pulled = excluded.pulled, " +
              "pulled_rev = NULL, stopped = NULL")
              .bind(name, shareMask(email), offer.keep ? 1 : 0, offer.keep ? 1 : 0, offer.home ? 1 : 0, offer.settings ? 1 : 0, now, code),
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
        return reply(request, 200, { from: await sharedWith(env, account, now, { summary: !!body.summary, borrowedKeys: body.borrowedKeys === true }), now });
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
        const links = await rows("SELECT l.owner, l.since, l.stopped, l.added, l.pulled_rev, l.keep, l.allow_keep, COALESCE(p.rev, o.rev) AS rev " +
          "FROM share_links l LEFT JOIN share_copy p ON p.owner = l.owner AND p.member = l.member " +
          "LEFT JOIN share_offers o ON o.owner = l.owner WHERE l.member = ?", account);
        if (summary) return reply(request, 200, { token: nextToken, added: links.flatMap(l => shareAddonList(l.added)) });
        const link = links.find(l => l.owner === owner && l.since === since);
        const work = link && (body.stopped ? link.stopped != null :
          link.stopped == null && link.rev === rev && (link.pulled_rev == null || (link.keep && link.allow_keep && link.pulled_rev < rev)));
        if (!work) {
          await db.prepare("DELETE FROM share_addon_locks WHERE member = ? AND token = ?").bind(account, nextToken).run();
          if (!body.stopped && link && link.stopped == null && rev > 0 && link.pulled_rev >= rev) {
            return reply(request, 200, { complete: true });
          }
          return stale();
        }
        const other = links.filter(l => l.owner !== owner);
        const active = other.filter(l => l.stopped == null).flatMap(l => shareAddonList(l.added));
        const stopped = other.filter(l => l.stopped != null).flatMap(l => shareAddonList(l.added));
        return reply(request, 200, { token: nextToken, added: shareAddonList(link.added), other: [...new Set(active)], stopping: [...new Set(stopped)] });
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
            "AND (pulled_rev IS NULL OR (keep = 1 AND allow_keep = 1 AND pulled_rev < ?)) AND ? = COALESCE((SELECT rev FROM share_copy WHERE owner = ? AND member = ?), " +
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
      case "disconnect": {
        if (!owner) return reply(request, 400, { error: "Leave whose setup?" });
        await archivePending(owner, account);
        await archiveLink(owner, account);
        const [res] = await db.batch([
          db.prepare("UPDATE share_links SET stopped = ? WHERE owner = ? AND member = ? AND stopped IS NULL").bind(now, owner, account),
          db.prepare("DELETE FROM share_copy WHERE owner = ? AND member = ?").bind(owner, account),
          db.prepare("DELETE FROM share_key_grants WHERE owner = ? AND member = ?").bind(owner, account),
        ]);
        return res.meta.changes ? reply(request, 200, { ok: true }) : stale();
      }
      case "links": {
        const list = await rows("SELECT member, name, email, keep, allow_keep, since, pulled, pulled_rev FROM share_links WHERE owner = ? AND stopped IS NULL ORDER BY since", account);
        const [o] = await rows("SELECT rev, v FROM share_offers WHERE owner = ?", account);
        const setup = o && JSON.parse(o.v);
        return reply(request, 200, {
          rev: o?.rev || 0, now, shareKeys: allowShareCredentials && setup?.shareKeys === true,
          allowShareCredentials,
          links: list.map(l => ({ id: l.member, name: l.name, email: l.email, keep: !!l.keep && !!l.allow_keep, allowKeep: !!l.allow_keep, since: l.since, pulled: l.pulled || 0, latest: !!o && l.pulled_rev === o.rev })),
        });
      }
      case "keep": {
        if (!member || typeof body.keep !== "boolean") return reply(request, 400, { error: "Keep whom up to date?" });
        if (body.keep) {
          return reply(request, 403, { error: "Turning ongoing updates on requires a new share code approved by this person.", reason: "consentRequired" });
        }
        await db.prepare("UPDATE share_links SET keep = 0, allow_keep = 0 WHERE owner = ? AND member = ? AND stopped IS NULL").bind(account, member).run();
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
