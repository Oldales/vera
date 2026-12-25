// Share your setup v2 (proved in vera/proofs/ShareSetupSpec.lean):
// Zero-plaintext E2EE setup sharing with Vaudenay Commit-then-Reveal SAS:
// - Raw 8-character pairing code never leaves clients (server only sees weekly-salted PBKDF2 `codeId`).
// - Owner sends `ownerCommit = SHA-256("vera-share-commit-v2|" || ownerPub || ownerNonce)` before `memberPub` exists.
// - Owner pins `memberPub` before calling `reveal(ownerPub, ownerNonce)` so neither side's 6-digit SAS can be ground.
// - Owner verifies claimer's masked email + 6-digit SAS and taps Approve before uploading any AES-GCM ciphertext.
// - Links enforce monotonic `keep`, immutable `allow_home`/`allow_settings` scope, member-initiated disconnect,
//   SHA-256 borrowed-addon hashes, and zero API-key sharing.
const SHARE_CODE_ID = /^[0-9a-f]{32}$/;
const SHARE_CODE_AGE = 15 * 60000;
const SHARE_CODE_KEPT = 86400000;
const SHARE_ENVELOPE_AGE = 14 * 86400000;
const SHARE_LEGACY_URL_TTL = 14 * 86400000;
const SHARE_STOPPED_KEPT = 60 * 86400000;
const SHARE_STOPPED_HARD_TTL = 90 * 86400000;
const SHARE_MAX_CIPHERTEXT = 512 * 1024;
const SHARE_MAX_PREVIEW = 16 * 1024;
const SHARE_MAX_LINKS = 20;
const SHARE_MAX_FROM = 5;
const SHARE_TRIES_ACCOUNT = 10;
const SHARE_TRIES_IP = 25;
const SHARE_MAX_PEEKS = 8;
// 65-byte uncompressed P-256 ECDH public key in base64url (starts with 0x04 -> 'B').
const SHARE_PUBKEY = /^B[A-Za-z0-9_-]{86}$/;
const SHARE_COMMIT = /^[0-9a-f]{64}$/;
const SHARE_NONCE = /^[A-Za-z0-9_-]{43}$/;
const SHARE_IV = /^[A-Za-z0-9_-]{16}$/;
const SHARE_CIPHERTEXT = /^[A-Za-z0-9_-]{22,524288}$/;
const SHARE_HASH = /^[0-9a-f]{64}$/;
const SHARE_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

const shareText = (v, max) => typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max) : "";
function shareMask(email) {
  const at = typeof email === "string" ? email.lastIndexOf("@") : -1;
  return at > 0 ? email[0] + "••••" + email.slice(at).slice(0, 80) : "";
}
function shareCodeId(raw) {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return SHARE_CODE_ID.test(s) ? s : "";
}
async function shareSha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text)));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
function shareValidHost(raw) {
  if (typeof raw !== "string") return "";
  const host = raw.trim().toLowerCase().replace(/\.$/, "");
  if (!host || host.length > 120 || !SHARE_HOST.test(host)) return "";
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return "";
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return "";
  return host;
}

// Validate the public preview attached to a pairing code: display names, hostnames (no paths/tokens), and types only.
function sharePreviewPayload(p, fallbackName) {
  if (!object(p) || typeof p.keep !== "boolean" || typeof p.home !== "boolean" || typeof p.settings !== "boolean") return null;
  if (!Array.isArray(p.addons) || !p.addons.length || p.addons.length > 100) return null;
  const addons = [];
  for (const a of p.addons) {
    if (!object(a)) return null;
    const host = shareValidHost(a.host);
    if (!host) return null;
    const name = shareText(a.name, 80) || "Unnamed addon";
    const types = Array.isArray(a.types)
      ? a.types.filter(t => typeof t === "string").slice(0, 6).map(t => shareText(t, 30)).filter(Boolean)
      : [];
    addons.push({ name, host, types });
  }
  const name = shareText(p.name, 40) || fallbackName || "Someone";
  const out = { name, keep: p.keep, home: p.home, settings: p.settings, addons };
  if (bytes(JSON.stringify(out)) > SHARE_MAX_PREVIEW) return null;
  return out;
}

function shareValidEnvelope(body) {
  return typeof body.iv === "string" && SHARE_IV.test(body.iv) &&
    typeof body.ciphertext === "string" && SHARE_CIPHERTEXT.test(body.ciphertext) &&
    bytes(body.ciphertext) <= SHARE_MAX_CIPHERTEXT;
}

async function share(request, env, account, email, isSubProfile = false, clientIp = "unknown") {
  const { body, status } = await bodyOf(request, SHARE_MAX_CIPHERTEXT + 64 * 1024);
  if (status) return reply(request, status, { error: status === 413 ? "Your setup is too big to share." : "That isn't a Vera share request." });
  if (!object(body) || typeof body.op !== "string") return reply(request, 400, { error: "That isn't a Vera share request." });
  if (isSubProfile) {
    return reply(request, 403, { error: "Only the main Stremio account can manage Share your setup.", reason: "subProfileBlocked" });
  }
  if (body.op === "offerKeys" || body.op === "keysOff") {
    return reply(request, 410, { error: "API key sharing was removed. Use Encrypted API-key sync in Settings for your own devices.", reason: "shareCredentialsRemoved" });
  }
  if (body.op === "offer" || body.op === "take") {
    return reply(request, 426, { error: "Update Vera to use encrypted Share your setup.", reason: "upgradeRequired" });
  }

  const db = env.DB, now = Date.now(), hour = Math.floor(now / 3600000);
  await touchAccountActivity(db, account, now);
  const rows = async (sql, ...args) => (await db.prepare(sql).bind(...args).all()).results || [];
  const codeId = shareCodeId(body.codeId);
  const altCodeId = shareCodeId(body.altCodeId);
  const member = typeof body.member === "string" && body.member.length <= 64 ? body.member : "";
  const owner = typeof body.owner === "string" && body.owner.length <= 64 ? body.owner : "";
  const since = Number.isSafeInteger(body.since) && body.since > 0 ? body.since : 0;
  const rev = Number.isSafeInteger(body.rev) && body.rev > 0 ? body.rev : 0;
  const token = typeof body.token === "string" && body.token.length === 36 ? body.token : "";
  const viewer = typeof body.viewer === "string" && /^[\w-]{1,40}$/.test(body.viewer) ? body.viewer : "";
  const stale = () => reply(request, 409, { error: "Sharing changed. Open Share your setup and try again.", reason: "changed" });
  const busy = () => reply(request, 409, { error: "Vera is already updating your addons. Try again in a moment.", reason: "busy" });
  const ended = () => reply(request, 410, { error: "This code ran out or was already used. Ask them for a new one.", reason: "ended" });
  const denied = () => reply(request, 410, { error: "The owner declined this share request.", reason: "denied" });
  const hasLock = "EXISTS (SELECT 1 FROM share_addon_locks WHERE member = ? AND token = ? AND until > ?)";
  const addonList = (added) => added ? JSON.parse(added) : [];
  const validAdded = (added) => Array.isArray(added) && added.length <= 200 && added.every(h => typeof h === "string" && SHARE_HASH.test(h));
  const acctScope = "acct:" + account;
  const ipScope = "ip:" + (clientIp || "unknown");

  async function reserveTries() {
    const [aRes, iRes] = await db.batch([
      db.prepare("INSERT INTO share_tries(scope, hour, n) VALUES (?, ?, 1) ON CONFLICT(scope, hour) DO UPDATE SET n = n + 1 WHERE n < ?")
        .bind(acctScope, hour, SHARE_TRIES_ACCOUNT),
      db.prepare("INSERT INTO share_tries(scope, hour, n) VALUES (?, ?, 1) ON CONFLICT(scope, hour) DO UPDATE SET n = n + 1 WHERE n < ?")
        .bind(ipScope, hour, SHARE_TRIES_IP),
    ]);
    if (!aRes.meta.changes || !iRes.meta.changes) {
      const refunds = [];
      if (aRes.meta.changes) refunds.push(db.prepare("UPDATE share_tries SET n = MAX(0, n - 1) WHERE scope = ? AND hour = ?").bind(acctScope, hour));
      if (iRes.meta.changes) refunds.push(db.prepare("UPDATE share_tries SET n = MAX(0, n - 1) WHERE scope = ? AND hour = ?").bind(ipScope, hour));
      if (refunds.length) await db.batch(refunds);
      return false;
    }
    return true;
  }

  async function refundTries() {
    await db.batch([
      db.prepare("UPDATE share_tries SET n = MAX(0, n - 1) WHERE scope = ? AND hour = ?").bind(acctScope, hour),
      db.prepare("UPDATE share_tries SET n = MAX(0, n - 1) WHERE scope = ? AND hour = ?").bind(ipScope, hour),
    ]);
  }

  async function lookupCode(allowResumeBySelf = false) {
    if (!(await reserveTries())) {
      return { refusal: reply(request, 429, { error: "Too many codes tried. Wait an hour, then try again.", reason: "tries" }) };
    }
    const selectCols =
      "SELECT code, owner, made, expires, owner_commit, owner_pub, owner_nonce, preview, peeks, used_by, used_at, member_pub, member_name, member_email, member_viewer, status " +
      "FROM share_codes WHERE code = ?";
    let [c] = codeId ? await rows(selectCols, codeId) : [];
    if (!c && altCodeId && altCodeId !== codeId) [c] = await rows(selectCols, altCodeId);
    if (!c) return { refusal: reply(request, 404, { error: "That code doesn't match. Check it with them.", reason: "wrong" }) };
    if (c.owner === account) return { refusal: reply(request, 409, { error: "That's your own code: type it on the other person's device.", reason: "own" }) };
    if (c.status === "denied") return { refusal: denied() };
    if (c.used_by && c.used_by !== account) return { refusal: reply(request, 410, { error: "Someone used this code already. Ask them for a new one.", reason: "used" }) };
    // Already-approved invitations allow the same claimer to recover even past the 15-min claim window (within 24h retention).
    const selfResumingApproved = allowResumeBySelf && c.used_by === account && c.status === "approved";
    if (!selfResumingApproved) {
      if (c.expires <= now) return { refusal: ended() };
      const selfResumingPending = allowResumeBySelf && c.used_by === account && (c.status === "claimed" || c.status === "revealed");
      if (c.status !== "waiting" && !selfResumingPending) return { refusal: ended() };
    }
    await refundTries();
    return { codeId: c.code, c, preview: JSON.parse(c.preview) };
  }

  try {
    switch (body.op) {
      case "code": {
        const ownerCommit = typeof body.ownerCommit === "string" ? body.ownerCommit.trim().toLowerCase() : "";
        if (!codeId || !SHARE_COMMIT.test(ownerCommit)) {
          return reply(request, 400, { error: "Invalid pairing commitment or code." });
        }
        const preview = sharePreviewPayload(body.preview, shareMask(email) || "Someone");
        if (!preview) return reply(request, 400, { error: "That setup preview can't be shared." });
        const [links] = await rows("SELECT COUNT(*) AS n FROM share_links WHERE owner = ? AND stopped IS NULL", account);
        if (links.n >= SHARE_MAX_LINKS) {
          return reply(request, 409, { error: `You share with ${SHARE_MAX_LINKS} accounts already: stop sharing with one first.` });
        }
        const previewJson = JSON.stringify(preview);
        const result = await db.batch([
          db.prepare("INSERT OR IGNORE INTO share_codes(code, owner, made, expires, owner_commit, preview, peeks, status) VALUES (?, ?, ?, ?, ?, ?, 0, 'waiting')")
            .bind(codeId, account, now, now + SHARE_CODE_AGE, ownerCommit, previewJson),
          db.prepare("UPDATE share_codes SET status = 'denied', member_pub = NULL, owner_pub = NULL, owner_nonce = NULL WHERE owner = ? AND status IN ('claimed', 'revealed') AND code <> ? " +
            "AND EXISTS (SELECT 1 FROM share_codes WHERE code = ? AND owner = ? AND made = ?)")
            .bind(account, codeId, codeId, account, now),
          db.prepare("DELETE FROM share_codes WHERE owner = ? AND status = 'waiting' AND code <> ? " +
            "AND EXISTS (SELECT 1 FROM share_codes WHERE code = ? AND owner = ? AND made = ?)")
            .bind(account, codeId, codeId, account, now),
        ]);
        if (Number(result[0].meta.changes) !== 1) {
          return reply(request, 409, { error: "Code collision. Try again.", reason: "collision" });
        }
        return reply(request, 200, { ok: true, expires: now + SHARE_CODE_AGE, now });
      }
      case "reveal": {
        if (!codeId || typeof body.ownerPub !== "string" || !SHARE_PUBKEY.test(body.ownerPub) ||
            typeof body.ownerNonce !== "string" || !SHARE_NONCE.test(body.ownerNonce)) {
          return reply(request, 400, { error: "Invalid pairing key reveal." });
        }
        const [c] = await rows(
          "SELECT code, owner, expires, owner_commit, owner_pub, owner_nonce, status FROM share_codes WHERE code = ? AND owner = ?",
          codeId, account,
        );
        if (!c || c.expires <= now) return ended();
        if (c.status === "revealed") {
          if (c.owner_pub === body.ownerPub && c.owner_nonce === body.ownerNonce) return reply(request, 200, { ok: true, state: "revealed" });
          return reply(request, 409, { error: "Pairing reveal already committed.", reason: "changed" });
        }
        if (c.status !== "claimed") return ended();
        const computedCommit = await shareSha256Hex(`vera-share-commit-v2|${body.ownerPub}|${body.ownerNonce}`);
        if (computedCommit !== c.owner_commit) {
          return reply(request, 400, { error: "Pairing key does not match commitment." });
        }
        const updated = await db.prepare(
          "UPDATE share_codes SET status = 'revealed', owner_pub = ?, owner_nonce = ? WHERE code = ? AND owner = ? AND status = 'claimed' AND expires > ?",
        ).bind(body.ownerPub, body.ownerNonce, codeId, account, now).run();
        if (!updated.meta.changes) return stale();
        return reply(request, 200, { ok: true, state: "revealed" });
      }
      case "codeState": {
        const [c] = codeId ? await rows(
          "SELECT status, expires, used_by, used_at, member_pub, member_name, member_email FROM share_codes WHERE code = ? AND owner = ?",
          codeId, account,
        ) : [];
        if (!c) return reply(request, 200, { state: "ended", now });
        if (c.status === "denied") return reply(request, 200, { state: "denied", now });
        if (c.status === "approved") {
          return reply(request, 200, {
            state: "approved",
            member: { id: c.used_by, name: c.member_name || "", email: c.member_email || "", at: c.used_at },
            now,
          });
        }
        if (c.expires <= now) return reply(request, 200, { state: "ended", now });
        if (c.status === "claimed" || c.status === "revealed") {
          return reply(request, 200, {
            state: c.status,
            expires: c.expires,
            member: { id: c.used_by, name: c.member_name || "", email: c.member_email || "", pub: c.member_pub || "", at: c.used_at },
            now,
          });
        }
        return reply(request, 200, { state: "waiting", expires: c.expires, now });
      }
      case "cancel": {
        if (!codeId) return reply(request, 200, { ok: true });
        const [del, den] = await db.batch([
          db.prepare("DELETE FROM share_codes WHERE code = ? AND owner = ? AND status = 'waiting'").bind(codeId, account),
          db.prepare("UPDATE share_codes SET status = 'denied', member_pub = NULL, owner_pub = NULL, owner_nonce = NULL WHERE code = ? AND owner = ? AND status IN ('claimed', 'revealed')").bind(codeId, account),
        ]);
        if (!del.meta.changes && !den.meta.changes) {
          const [approved] = await rows("SELECT 1 AS ok FROM share_codes WHERE code = ? AND owner = ? AND status = 'approved'", codeId, account);
          if (approved) return reply(request, 409, { error: "You already approved this code. Open Share your setup to stop sharing with them.", reason: "used" });
        }
        return reply(request, 200, { ok: true });
      }
      case "deny": {
        if (!codeId) return stale();
        const res = await db.prepare("UPDATE share_codes SET status = 'denied', member_pub = NULL, owner_pub = NULL, owner_nonce = NULL WHERE code = ? AND owner = ? AND status IN ('claimed', 'revealed')")
          .bind(codeId, account).run();
        if (!res.meta.changes) {
          const [c] = await rows("SELECT status FROM share_codes WHERE code = ? AND owner = ?", codeId, account);
          if (c?.status === "approved") return reply(request, 409, { error: "You already approved this code.", reason: "used" });
          return reply(request, 200, { ok: true });
        }
        return reply(request, 200, { ok: true });
      }
      case "peek": {
        const got = await lookupCode(true);
        if (got.refusal) return got.refusal;
        if (got.c.status === "waiting") {
          const bumped = await db.prepare("UPDATE share_codes SET peeks = peeks + 1 WHERE code = ? AND status = 'waiting' AND expires > ? AND peeks < ?")
            .bind(got.codeId, now, SHARE_MAX_PEEKS).run();
          if (!bumped.meta.changes) return ended();
          // Return preview + ownerCommit (before memberPub is chosen); NEVER expose owner ID, ownerPub, or addon URLs.
          return reply(request, 200, { ...got.preview, ownerCommit: got.c.owner_commit, matchedCodeId: got.codeId });
        }
        // Same claimer resuming while waiting, revealed, or after approval (even post-expiry for approved).
        return reply(request, 200, { ...got.preview, ownerCommit: got.c.owner_commit, matchedCodeId: got.codeId, resumeStatus: got.c.status });
      }
      case "claim": {
        if (typeof body.memberPub !== "string" || !SHARE_PUBKEY.test(body.memberPub) || !viewer) {
          return reply(request, 400, { error: "Invalid share claim." });
        }
        const got = await lookupCode(true);
        if (got.refusal) return got.refusal;
        const { codeId: matchedId, c, preview } = got;
        const name = shareText(body.name, 40) || shareMask(email) || "Someone";
        const masked = shareMask(email);
        if (c.status === "waiting") {
          const [claimed, held] = await db.batch([
            db.prepare(
              "UPDATE share_codes SET status = 'claimed', used_by = ?, used_at = MAX(?, COALESCE((SELECT since + 1 FROM share_links WHERE owner = share_codes.owner AND member = ?), 0)), " +
              "member_pub = ?, member_name = ?, member_email = ?, member_viewer = ? " +
              "WHERE code = ? AND status = 'waiting' AND expires > ? " +
              "AND (SELECT COUNT(*) FROM share_links WHERE member = ? AND owner <> share_codes.owner AND stopped IS NULL) < ? " +
              "AND (SELECT COUNT(*) FROM share_links WHERE owner = share_codes.owner AND member <> ? AND stopped IS NULL) < ? " +
              "AND NOT EXISTS (SELECT 1 FROM share_addon_locks WHERE member = ? AND until > ?)",
            ).bind(account, now, account, body.memberPub, name, masked, viewer, matchedId, now, account, SHARE_MAX_FROM, account, SHARE_MAX_LINKS, account, now),
            db.prepare("SELECT 1 FROM share_addon_locks WHERE member = ? AND until > ?").bind(account, now),
          ]);
          if (!claimed.meta.changes) {
            return held.results.length ? busy() : stale();
          }
          return reply(request, 200, { status: "claimed", ownerCommit: c.owner_commit, name: preview.name, keep: preview.keep, expires: c.expires, now });
        }
        if ((c.status === "claimed" || c.status === "revealed") && c.used_by === account && c.member_pub === body.memberPub && c.member_viewer === viewer) {
          return reply(request, 200, {
            status: c.status,
            ownerCommit: c.owner_commit,
            ...(c.status === "revealed" ? { ownerPub: c.owner_pub, ownerNonce: c.owner_nonce } : {}),
            name: preview.name,
            keep: preview.keep,
            expires: c.expires,
            now,
          });
        }
        if (c.status === "approved" && c.used_by === account && c.member_pub === body.memberPub) {
          return reply(request, 200, {
            status: "approved",
            ownerCommit: c.owner_commit,
            ownerPub: c.owner_pub,
            ownerNonce: c.owner_nonce,
            name: preview.name,
            keep: preview.keep,
            expires: c.expires,
            now,
          });
        }
        return ended();
      }
      case "claimState": {
        if (!codeId) return ended();
        const [c] = await rows(
          "SELECT c.code, c.owner, c.expires, c.owner_commit, c.owner_pub, c.owner_nonce, c.preview, c.status, c.used_by, c.used_at, c.member_viewer, " +
          "l.since, l.rev, l.keep, l.allow_home, l.allow_settings, l.stopped, l.owner_name, e.iv, e.ciphertext " +
          "FROM share_codes c " +
          "LEFT JOIN share_links l ON l.owner = c.owner AND l.member = c.used_by AND l.since = c.used_at " +
          "LEFT JOIN share_envelopes e ON e.owner = l.owner AND e.member = l.member AND e.since = l.since " +
          "WHERE c.code = ? AND c.used_by = ?",
          codeId, account,
        );
        if (!c) return ended();
        if (c.status === "denied") return denied();
        if (c.status === "claimed") {
          if (c.expires <= now) return ended();
          return reply(request, 200, { status: "claimed", ownerCommit: c.owner_commit, expires: c.expires, now });
        }
        if (c.status === "revealed") {
          if (c.expires <= now) return ended();
          return reply(request, 200, {
            status: "revealed",
            ownerCommit: c.owner_commit,
            ownerPub: c.owner_pub,
            ownerNonce: c.owner_nonce,
            expires: c.expires,
            now,
          });
        }
        if (c.status === "approved") {
          if (!c.since || c.stopped != null || !c.iv || !c.ciphertext || !c.owner_pub || !c.owner_nonce) return ended();
          return reply(request, 200, {
            status: "approved",
            owner: c.owner,
            name: c.owner_name || JSON.parse(c.preview).name || "Someone",
            ownerCommit: c.owner_commit,
            ownerPub: c.owner_pub,
            ownerNonce: c.owner_nonce,
            since: c.since,
            rev: c.rev,
            keep: !!c.keep,
            allowHome: !!c.allow_home,
            allowSettings: !!c.allow_settings,
            viewer: c.member_viewer || "main",
            envelope: { iv: c.iv, ciphertext: c.ciphertext },
            now,
          });
        }
        return ended();
      }
      case "approve": {
        if (!codeId || !shareValidEnvelope(body)) {
          return reply(request, 400, { error: "Invalid encrypted share approval." });
        }
        const [c] = await rows(
          "SELECT code, owner, expires, preview, used_by, used_at, member_pub, member_name, member_email, member_viewer, status " +
          "FROM share_codes WHERE code = ? AND owner = ?",
          codeId, account,
        );
        if (!c || c.status !== "revealed" || c.expires <= now || !c.used_by) {
          return c?.status === "approved" ? reply(request, 200, { ok: true, member: c.used_by, since: c.used_at, rev: 1 }) : ended();
        }
        const preview = JSON.parse(c.preview);
        const ownerName = shareText(body.name, 40) || preview.name || shareMask(email) || "Someone";
        const [approved] = await db.batch([
          db.prepare(
            "UPDATE share_codes SET status = 'approved' WHERE code = ? AND owner = ? AND status = 'revealed' AND expires > ? " +
            "AND (SELECT COUNT(*) FROM share_links WHERE member = share_codes.used_by AND owner <> share_codes.owner AND stopped IS NULL) < ? " +
            "AND (SELECT COUNT(*) FROM share_links WHERE owner = share_codes.owner AND member <> share_codes.used_by AND stopped IS NULL) < ?",
          ).bind(codeId, account, now, SHARE_MAX_FROM, SHARE_MAX_LINKS),
          db.prepare(
            "INSERT INTO share_links(owner, member, name, email, owner_name, viewer, keep, allow_home, allow_settings, since, rev, pulled) " +
            "SELECT owner, used_by, member_name, member_email, ?, member_viewer, ?, ?, ?, used_at, 1, ? " +
            "FROM share_codes WHERE code = ? AND owner = ? AND status = 'approved' AND changes() = 1 " +
            "ON CONFLICT(owner, member) DO UPDATE SET name = excluded.name, email = excluded.email, owner_name = excluded.owner_name, " +
            "viewer = excluded.viewer, keep = excluded.keep, allow_home = excluded.allow_home, allow_settings = excluded.allow_settings, " +
            "since = excluded.since, rev = 1, pulled = excluded.pulled, pulled_rev = NULL, stopped = NULL",
          ).bind(ownerName, preview.keep ? 1 : 0, preview.home ? 1 : 0, preview.settings ? 1 : 0, now, codeId, account),
          db.prepare(
            "INSERT INTO share_envelopes(owner, member, since, rev, iv, ciphertext, at) " +
            "SELECT owner, used_by, used_at, 1, ?, ?, ? FROM share_codes WHERE code = ? AND owner = ? AND status = 'approved' AND changes() = 1 " +
            "ON CONFLICT(owner, member) DO UPDATE SET since = excluded.since, rev = 1, iv = excluded.iv, ciphertext = excluded.ciphertext, at = excluded.at",
          ).bind(body.iv, body.ciphertext, now, codeId, account),
        ]);
        if (!approved.meta.changes) return stale();
        return reply(request, 200, {
          ok: true,
          member: c.used_by,
          since: c.used_at,
          rev: 1,
          allowHome: !!preview.home,
          allowSettings: !!preview.settings,
        });
      }
      case "push": {
        if (!member || !since || rev < 2 || !shareValidEnvelope(body)) {
          return reply(request, 400, { error: "Invalid encrypted setup update." });
        }
        const ownerName = shareText(body.name, 40);
        const [updated] = await db.batch([
          db.prepare(
            "UPDATE share_links SET rev = ?, owner_name = CASE WHEN ? <> '' THEN ? ELSE owner_name END " +
            "WHERE owner = ? AND member = ? AND since = ? AND keep = 1 AND stopped IS NULL AND rev = ? - 1",
          ).bind(rev, ownerName, ownerName, account, member, since, rev),
          db.prepare(
            "INSERT INTO share_envelopes(owner, member, since, rev, iv, ciphertext, at) " +
            "SELECT ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1 " +
            "ON CONFLICT(owner, member) DO UPDATE SET since = excluded.since, rev = excluded.rev, iv = excluded.iv, ciphertext = excluded.ciphertext, at = excluded.at",
          ).bind(account, member, since, rev, body.iv, body.ciphertext, now),
        ]);
        return updated.meta.changes ? reply(request, 200, { ok: true, rev }) : stale();
      }
      case "pull": {
        if (!body.summary) {
          await db.prepare("UPDATE share_links SET pulled = ? WHERE member = ? AND stopped IS NULL").bind(now, account).run();
        }
        const list = await rows(
          "SELECT l.owner, l.owner_name, l.keep, l.allow_home, l.allow_settings, l.stopped, l.since, l.rev, l.pulled_rev, l.added, l.viewer, " +
          "e.rev AS env_rev, e.iv, e.ciphertext " +
          "FROM share_links l " +
          "LEFT JOIN share_envelopes e ON e.owner = l.owner AND e.member = l.member AND e.since = l.since " +
          "WHERE l.member = ? ORDER BY l.stopped IS NULL, l.since, l.owner",
          account,
        );
        const out = list.map(l => {
          const stopped = !!l.stopped;
          const added = addonList(l.added);
          const fresh = !stopped && l.iv && l.ciphertext && l.env_rev === l.rev &&
            (l.pulled_rev == null || (!!l.keep && l.rev > l.pulled_rev));
          return {
            owner: l.owner,
            name: l.owner_name || "Someone",
            since: l.since,
            rev: l.rev || 1,
            viewer: l.viewer || "main",
            keep: !!l.keep,
            allowHome: !!l.allow_home,
            allowSettings: !!l.allow_settings,
            stopped,
            added,
            ...(fresh && !body.summary ? { envelope: { iv: l.iv, ciphertext: l.ciphertext } } : {}),
          };
        });
        return reply(request, 200, { from: out, now });
      }
      case "lock": {
        const summary = body.summary === true;
        if (!summary && (!owner || !since)) return stale();
        const nextToken = crypto.randomUUID();
        const locked = await db.prepare(
          "INSERT INTO share_addon_locks(member, token, until) VALUES (?, ?, ?) " +
          "ON CONFLICT(member) DO UPDATE SET token = excluded.token, until = excluded.until WHERE share_addon_locks.until <= ?",
        ).bind(account, nextToken, Date.now() + 120000, Date.now()).run();
        if (!locked.meta.changes) return busy();
        const links = await rows(
          "SELECT owner, since, stopped, added, pulled_rev, keep, rev FROM share_links WHERE member = ?",
          account,
        );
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
        const stopping = other.filter(l => l.stopped != null).flatMap(l => addonList(l.added));
        return reply(request, 200, { token: nextToken, added: addonList(link.added), other: [...new Set(active)], stopping: [...new Set(stopping)] });
      }
      case "unlock": {
        await db.prepare("DELETE FROM share_addon_locks WHERE member = ? AND token = ?").bind(account, token).run();
        return reply(request, 200, { ok: true });
      }
      case "stage":
      case "record": {
        if (!owner || !since || !token || !validAdded(body.added)) return stale();
        const staging = body.op === "stage";
        const [updated] = await rows(
          "UPDATE share_links SET added = ? WHERE owner = ? AND member = ? AND since = ? AND " + hasLock +
          (staging ? " AND stopped IS NULL" : "") + " RETURNING stopped",
          JSON.stringify(body.added), owner, account, since, account, token, Date.now(),
        );
        return updated ? reply(request, 200, { ok: true, stopped: updated.stopped != null }) : stale();
      }
      case "applied": {
        if (!owner || !since || !token || rev < 1) return stale();
        const [updated] = await db.batch([
          db.prepare(
            "UPDATE share_links SET pulled = ?, pulled_rev = ? WHERE owner = ? AND member = ? AND since = ? AND stopped IS NULL " +
            "AND rev = ? AND (pulled_rev IS NULL OR (keep = 1 AND pulled_rev < ?)) AND " + hasLock,
          ).bind(now, rev, owner, account, since, rev, rev, account, token, Date.now()),
          db.prepare(
            "DELETE FROM share_envelopes WHERE owner = ? AND member = ? AND since = ? AND rev <= ? AND changes() = 1",
          ).bind(owner, account, since, rev),
        ]);
        return updated.meta.changes ? reply(request, 200, { ok: true }) : stale();
      }
      case "leave": {
        if (!owner || !since || !token) return stale();
        const [removed] = await db.batch([
          db.prepare("DELETE FROM share_links WHERE owner = ? AND member = ? AND since = ? AND stopped IS NOT NULL AND " + hasLock)
            .bind(owner, account, since, account, token, Date.now()),
          db.prepare("DELETE FROM share_envelopes WHERE owner = ? AND member = ? AND changes() = 1").bind(owner, account),
        ]);
        return removed.meta.changes ? reply(request, 200, { ok: true }) : stale();
      }
      case "links": {
        const list = await rows(
          "SELECT member, name, email, keep, allow_home, allow_settings, since, rev, pulled, pulled_rev FROM share_links WHERE owner = ? AND stopped IS NULL ORDER BY since",
          account,
        );
        const [pending] = await rows(
          "SELECT code, status, expires, used_by, used_at, member_pub, member_name, member_email FROM share_codes " +
          "WHERE owner = ? AND status IN ('claimed', 'revealed') AND expires > ? ORDER BY made DESC LIMIT 1",
          account, now,
        );
        return reply(request, 200, {
          now,
          links: list.map(l => ({
            id: l.member,
            name: l.name,
            email: l.email,
            keep: !!l.keep,
            allowHome: !!l.allow_home,
            allowSettings: !!l.allow_settings,
            since: l.since,
            rev: l.rev,
            pulled: l.pulled || 0,
            latest: l.pulled_rev === l.rev,
          })),
          pending: pending ? {
            codeId: pending.code,
            status: pending.status,
            expires: pending.expires,
            member: {
              id: pending.used_by,
              name: pending.member_name || "",
              email: pending.member_email || "",
              pub: pending.member_pub || "",
              at: pending.used_at,
            },
          } : null,
        });
      }
      case "keep": {
        if (typeof body.keep !== "boolean") return reply(request, 400, { error: "Choose whether to keep up to date." });
        if (body.keep === true) {
          return reply(request, 403, { error: "To turn updates back on, share a new code so they can approve it.", reason: "keepEscalation" });
        }
        if (member) {
          await db.prepare("UPDATE share_links SET keep = 0 WHERE owner = ? AND member = ? AND stopped IS NULL").bind(account, member).run();
          return reply(request, 200, { ok: true });
        }
        if (owner) {
          await db.prepare("UPDATE share_links SET keep = 0 WHERE owner = ? AND member = ? AND stopped IS NULL").bind(owner, account).run();
          return reply(request, 200, { ok: true });
        }
        return reply(request, 400, { error: "Keep whom up to date?" });
      }
      case "stop": {
        if (!member) return reply(request, 400, { error: "Stop sharing with whom?" });
        await db.batch([
          db.prepare("UPDATE share_links SET stopped = ? WHERE owner = ? AND member = ? AND stopped IS NULL").bind(now, account, member),
          db.prepare("DELETE FROM share_envelopes WHERE owner = ? AND member = ?").bind(account, member),
        ]);
        return reply(request, 200, { ok: true });
      }
      case "disconnect": {
        if (!owner) return reply(request, 400, { error: "Disconnect from whom?" });
        const removeAddons = body.removeAddons !== false;
        const [link] = await rows(
          "SELECT since, added FROM share_links WHERE owner = ? AND member = ? AND stopped IS NULL",
          owner, account,
        );
        if (!link) return reply(request, 200, { ok: true, mode: "deleted" });
        const hasBorrowed = addonList(link.added).length > 0;
        if (!removeAddons || !hasBorrowed) {
          await db.batch([
            db.prepare("DELETE FROM share_links WHERE owner = ? AND member = ? AND stopped IS NULL").bind(owner, account),
            db.prepare("DELETE FROM share_envelopes WHERE owner = ? AND member = ?").bind(owner, account),
          ]);
          return reply(request, 200, { ok: true, mode: "deleted" });
        }
        await db.batch([
          db.prepare("UPDATE share_links SET stopped = ? WHERE owner = ? AND member = ? AND stopped IS NULL").bind(now, owner, account),
          db.prepare("DELETE FROM share_envelopes WHERE owner = ? AND member = ?").bind(owner, account),
        ]);
        return reply(request, 200, { ok: true, mode: "stopped" });
      }
      default:
        return reply(request, 400, { error: "That isn't a Vera share request." });
    }
  } catch (error) {
    if (String(error?.message).includes("VERA_SHARE_QUOTA")) {
      return reply(request, 413, { error: "Your shared setups are too big right now." });
    }
    return reply(request, 503, { error: "Sharing is unavailable right now. Try again." });
  }
}
