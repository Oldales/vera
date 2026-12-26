// Share your setup v2: Worker /share route end-to-end tests on tools/profile-sync/worker.js with SQLite.
// Verifies Vaudenay Commit-then-Reveal E2EE pairing (client-only 8-char code -> 32-char hex codeId,
// ownerCommit before memberPub, reveal commitment check, owner approval before ciphertext release,
// post-expiry approved self-resume), immutable allow_home/allow_settings scope, monotonic `keep`,
// member-initiated disconnect, SHA-256 addon hashes, sub-profile blocking, per-account + per-IP rate limiting,
// D1 quota triggers, and cron TTL cleanup (including 14-day legacy v1 raw-URL pruning).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { join, resolve } from "node:path";
import { syncEnv } from "../sync-env.mjs";
import { repoRoot } from "../repo.mjs";

const root = process.env.VERA_BUILD || repoRoot;
const USERS = {
  alex: { _id: "alex", email: "alex@example.com" },
  sam: { _id: "sam", email: "sam@gmail.com" },
  jo: { _id: "jo", email: "jo@example.com" },
  pat: { _id: "pat", email: "pat@example.com" },
  lee: { _id: "lee", email: "lee@example.com" },
  kid: { _id: "kid", parent_id: "sam", email: "kid@gmail.com" },
};
const b64u = (buf) => Buffer.from(buf).toString("base64url");
const makePub = (seed) => {
  const raw = Buffer.alloc(65, seed);
  raw[0] = 4; // uncompressed P-256 prefix -> 'B' in base64url
  return b64u(raw);
};
const makeNonce = (seed = 5) => b64u(Buffer.alloc(32, seed));
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const makeCommit = (pub, nonce) => sha256(`vera-share-commit-v2|${pub}|${nonce}`);
const makeIv = (seed = 1) => b64u(Buffer.alloc(12, seed));
const makeCt = (len = 64, seed = 2) => b64u(Buffer.alloc(len, seed));
let nextCodeSeq = 1;
const makeCodeId = (seed = nextCodeSeq++) => sha256(`code-${seed}`).slice(0, 32);

const preview = (extra = {}) => ({
  name: "Alex",
  keep: true,
  home: true,
  settings: true,
  addons: [
    { name: "Cinemeta", host: "v3-cinemeta.strem.io", types: ["movie", "series"] },
    { name: "AIOStreams", host: "aiostreams.example.com", types: ["movie"] },
  ],
  ...extra,
});

async function fixture(fn) {
  const { default: worker } = await import(pathToFileURL(resolve(root, "tools/profile-sync/worker.js")));
  const { d1 } = await import(pathToFileURL(resolve(root, "tools/profile-sync/d1-sqlite.mjs")));
  const env = syncEnv(d1()), saved = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "https://api.strem.io/api/getUser");
    const user = USERS[JSON.parse(init.body).authKey];
    return new Response(JSON.stringify(user ? { result: user } : { error: "invalid" }));
  };
  const ask = async (who, body, ip = "203.0.113.10") => {
    const r = await worker.fetch(new Request("https://sync.example/share", {
      method: "POST",
      headers: { Authorization: "Stremio " + who, "Content-Type": "application/json", "CF-Connecting-IP": ip },
      body: JSON.stringify(body),
    }), env);
    return { status: r.status, body: await r.json() };
  };
  const make = async (who = "alex", pv = preview(), pub = makePub(1), nonce = makeNonce(1), codeId = makeCodeId()) => {
    const ownerCommit = makeCommit(pub, nonce);
    const res = await ask(who, { op: "code", codeId, ownerCommit, preview: pv });
    return { ...res, codeId, ownerPub: pub, ownerNonce: nonce, ownerCommit };
  };
  const pairAndApprove = async ({ owner = "alex", member = "sam", pv = preview(), ownerPub = makePub(1), ownerNonce = makeNonce(1), memberPub = makePub(2), iv = makeIv(3), ciphertext = makeCt(128, 4) } = {}) => {
    const made = await make(owner, pv, ownerPub, ownerNonce);
    assert.equal(made.status, 200);
    const codeId = made.codeId;
    assert.equal((await ask(member, { op: "peek", codeId })).status, 200);
    assert.equal((await ask(member, { op: "claim", codeId, memberPub, viewer: "main", name: member })).status, 200);
    assert.equal((await ask(owner, { op: "reveal", codeId, ownerPub, ownerNonce })).status, 200);
    const approved = await ask(owner, { op: "approve", codeId, iv, ciphertext, name: pv.name });
    assert.equal(approved.status, 200);
    return { codeId, since: approved.body.since, rev: approved.body.rev, ownerCommit: made.ownerCommit };
  };
  const record = async (who, owner, rev, addedHashes) => {
    const { since } = (await ask(who, { op: "pull" })).body.from.find(f => f.owner === owner);
    const { body: { token } } = await ask(who, { op: "lock", owner, since, rev });
    for (const op of ["stage", "record"]) {
      assert.equal((await ask(who, { op, owner, since, rev, added: addedHashes, token })).status, 200, op);
    }
    const applied = await ask(who, { op: "applied", owner, since, rev, token });
    assert.equal((await ask(who, { op: "unlock", token })).status, 200);
    return applied;
  };
  try { await fn({ worker, env, ask, make, pairAndApprove, record }); } finally { globalThis.fetch = saved; }
}

describe("Share your setup v2: Worker", () => {
  test("Vaudenay commit-then-reveal lifecycle: commit before claim, reveal verified before approve, post-expiry approved recovery, envelope deleted on applied", () => fixture(async ({ ask, make, env, record }) => {
    const ownerPub = makePub(11);
    const ownerNonce = makeNonce(11);
    const memberPub = makePub(22);
    const made = await make("alex", preview({ home: false, settings: true }), ownerPub, ownerNonce);
    assert.equal(made.status, 200);
    assert.equal(made.body.ok, true);
    assert.equal("code" in made.body, false, "server never generates or returns raw code");
    const { codeId, ownerCommit } = made;

    assert.equal((await ask("alex", { op: "codeState", codeId })).body.state, "waiting");

    // Peek returns safe preview + ownerCommit (NEVER owner ID or ownerPub)
    const peek = await ask("sam", { op: "peek", codeId: codeId.toUpperCase() });
    assert.equal(peek.status, 200);
    assert.equal(peek.body.name, "Alex");
    assert.equal(peek.body.ownerCommit, ownerCommit);
    assert.equal("owner" in peek.body, false);
    assert.equal("ownerPub" in peek.body, false);
    assert.deepEqual(peek.body.addons.map(a => [a.name, a.host]), [
      ["Cinemeta", "v3-cinemeta.strem.io"],
      ["AIOStreams", "aiostreams.example.com"],
    ]);

    // Owner cannot peek own code
    assert.equal((await ask("alex", { op: "peek", codeId })).body.reason, "own");

    // Claim transitions waiting -> claimed with ownerCommit (still ZERO ownerPub or envelope!)
    const claimed = await ask("sam", { op: "claim", codeId, memberPub, viewer: "main", name: "Sam" });
    assert.equal(claimed.status, 200);
    assert.equal(claimed.body.status, "claimed");
    assert.equal(claimed.body.ownerCommit, ownerCommit);
    assert.equal("ownerPub" in claimed.body, false);
    assert.equal("envelope" in claimed.body, false);

    // Another account cannot hijack or peek a claimed code
    assert.equal((await ask("jo", { op: "peek", codeId })).body.reason, "used");
    assert.equal((await ask("jo", { op: "claim", codeId, memberPub: makePub(33), viewer: "main", name: "Jo" })).body.reason, "used");

    // Owner cannot approve before revealing, and reveal with mismatched pub/nonce is rejected with 400
    assert.equal((await ask("alex", { op: "approve", codeId, iv: makeIv(7), ciphertext: makeCt(96, 8) })).status, 410);
    assert.equal((await ask("alex", { op: "reveal", codeId, ownerPub: makePub(99), ownerNonce })).status, 400);

    // Owner reveals matching (ownerPub, ownerNonce) -> status becomes revealed
    const revRes = await ask("alex", { op: "reveal", codeId, ownerPub, ownerNonce });
    assert.equal(revRes.status, 200);
    assert.equal(revRes.body.state, "revealed");

    // Member polling claimState now sees status="revealed" with (ownerPub, ownerNonce) and still NO envelope
    const revealedState = await ask("sam", { op: "claimState", codeId });
    assert.equal(revealedState.status, 200);
    assert.equal(revealedState.body.status, "revealed");
    assert.equal(revealedState.body.ownerPub, ownerPub);
    assert.equal(revealedState.body.ownerNonce, ownerNonce);
    assert.equal("envelope" in revealedState.body, false);

    // Non-owner cannot approve
    assert.equal((await ask("sam", { op: "approve", codeId, iv: makeIv(1), ciphertext: makeCt(64) })).status, 410);

    // Owner approves with encrypted envelope
    const iv = makeIv(7);
    const ciphertext = makeCt(96, 8);
    const approved = await ask("alex", { op: "approve", codeId, iv, ciphertext, name: "Alex" });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.allowHome, false);
    assert.equal(approved.body.allowSettings, true);

    // Post-expiry recovery: even after the 15-min claim window passes, the SAME claimer can still peek/claim/claimState!
    await env.DB.prepare("UPDATE share_codes SET expires = ? WHERE code = ?").bind(Date.now() - 60000, codeId).run();
    const peekPostExpiry = await ask("sam", { op: "peek", codeId });
    assert.equal(peekPostExpiry.status, 200);
    assert.equal(peekPostExpiry.body.resumeStatus, "approved");
    const claimPostExpiry = await ask("sam", { op: "claim", codeId, memberPub, viewer: "main", name: "Sam" });
    assert.equal(claimPostExpiry.status, 200);
    assert.equal(claimPostExpiry.body.status, "approved");
    const afterApproval = await ask("sam", { op: "claimState", codeId });
    assert.equal(afterApproval.status, 200);
    assert.equal(afterApproval.body.status, "approved");
    assert.equal(afterApproval.body.owner, "alex");
    assert.equal(afterApproval.body.ownerPub, ownerPub);
    assert.equal(afterApproval.body.allowHome, false);
    assert.equal(afterApproval.body.allowSettings, true);
    assert.deepEqual(afterApproval.body.envelope, { iv, ciphertext });

    // Meanwhile an expired `waiting` code still rejects with 410 ended
    const expWaiting = await make("alex");
    await env.DB.prepare("UPDATE share_codes SET expires = ? WHERE code = ?").bind(Date.now() - 1000, expWaiting.codeId).run();
    assert.equal((await ask("sam", { op: "peek", codeId: expWaiting.codeId })).status, 410);

    // Record SHA-256 hash & applied -> deletes envelope from D1 immediately!
    const h = sha256("https://aiostreams.example.com/SECRETKEY/manifest.json");
    assert.equal((await record("sam", "alex", 1, [h])).status, 200);
    const envRows = (await env.DB.prepare("SELECT * FROM share_envelopes").all()).results;
    assert.equal(envRows.length, 0, "envelope deleted from D1 immediately upon applied");
    assert.equal((await ask("alex", { op: "links" })).body.links[0].latest, true);
  }));

  test("deny and cancel invalidate claimed and revealed codes without ever releasing data", () => fixture(async ({ ask, make }) => {
    const m1 = await make("alex");
    assert.equal((await ask("sam", { op: "claim", codeId: m1.codeId, memberPub: makePub(2), viewer: "main", name: "Sam" })).status, 200);
    assert.equal((await ask("alex", { op: "reveal", codeId: m1.codeId, ownerPub: m1.ownerPub, ownerNonce: m1.ownerNonce })).status, 200);
    assert.equal((await ask("alex", { op: "deny", codeId: m1.codeId })).status, 200);
    const st = await ask("sam", { op: "claimState", codeId: m1.codeId });
    assert.equal(st.status, 410);
    assert.equal(st.body.reason, "denied");
    assert.equal((await ask("alex", { op: "links" })).body.links.length, 0);

    // Cancel on a revealed code also marks denied
    const m2 = await make("alex");
    assert.equal((await ask("sam", { op: "claim", codeId: m2.codeId, memberPub: makePub(2), viewer: "main", name: "Sam" })).status, 200);
    assert.equal((await ask("alex", { op: "reveal", codeId: m2.codeId, ownerPub: m2.ownerPub, ownerNonce: m2.ownerNonce })).status, 200);
    assert.equal((await ask("alex", { op: "cancel", codeId: m2.codeId })).status, 200);
    assert.equal((await ask("sam", { op: "claimState", codeId: m2.codeId })).body.reason, "denied");
  }));

  test("monotonic keep (no false -> true escalation) and member-initiated disconnect", () => fixture(async ({ ask, pairAndApprove, record }) => {
    await pairAndApprove({ pv: preview({ keep: false }) });
    const escalate = await ask("alex", { op: "keep", member: "sam", keep: true });
    assert.equal(escalate.status, 403);
    assert.equal(escalate.body.reason, "keepEscalation");

    await pairAndApprove({ pv: preview({ keep: true }) });
    const h = sha256("https://aiostreams.example.com/SECRET/manifest.json");
    assert.equal((await record("sam", "alex", 1, [h])).status, 200);
    assert.equal((await ask("sam", { op: "keep", owner: "alex", keep: false })).status, 200);
    assert.equal((await ask("alex", { op: "links" })).body.links[0].keep, false);
    assert.equal((await ask("alex", { op: "keep", member: "sam", keep: true })).status, 403);

    const discStop = await ask("sam", { op: "disconnect", owner: "alex", removeAddons: true });
    assert.deepEqual(discStop, { status: 200, body: { ok: true, mode: "stopped" } });
    const pulled = (await ask("sam", { op: "pull" })).body.from[0];
    assert.equal(pulled.stopped, true);
    assert.deepEqual(pulled.added, [h]);

    await pairAndApprove({ pv: preview({ keep: true }) });
    assert.equal((await record("sam", "alex", 1, [h])).status, 200);
    const discKeep = await ask("sam", { op: "disconnect", owner: "alex", removeAddons: false });
    assert.deepEqual(discKeep, { status: 200, body: { ok: true, mode: "deleted" } });
    assert.deepEqual((await ask("sam", { op: "pull" })).body.from, []);
    assert.deepEqual((await ask("alex", { op: "links" })).body.links, []);
  }));

  test("sub-profile tokens, legacy API-key ops, malformed codeId/commit, raw URLs in stage/record, and unsafe preview hosts are rejected", () => fixture(async ({ ask, make, pairAndApprove }) => {
    const sub = await ask("kid", { op: "links" });
    assert.equal(sub.status, 403);
    assert.equal(sub.body.reason, "subProfileBlocked");

    assert.equal((await ask("alex", { op: "offerKeys", keyChoice: true, keys: { tmdbKey: "x" } })).body.reason, "shareCredentialsRemoved");
    assert.equal((await ask("alex", { op: "keysOff" })).status, 410);
    assert.equal((await ask("alex", { op: "offer", offer: {} })).status, 426);
    assert.equal((await ask("alex", { op: "take", codeId: makeCodeId() })).status, 426);

    assert.equal((await ask("alex", { op: "code", codeId: "ABCD2345", ownerCommit: makeCommit(makePub(1), makeNonce(1)), preview: preview() })).status, 400);
    assert.equal((await ask("alex", { op: "code", codeId: makeCodeId(), ownerCommit: "not-hex", preview: preview() })).status, 400);

    for (const badHost of ["localhost", "127.0.0.1", "192.168.1.1", "router.local", "intranet", "https://example.com"]) {
      const r = await make("alex", preview({ addons: [{ name: "Bad", host: badHost, types: ["movie"] }] }));
      assert.equal(r.status, 400, badHost);
    }

    const { since } = await pairAndApprove();
    const { body: { token } } = await ask("sam", { op: "lock", owner: "alex", since, rev: 1 });
    assert.equal((await ask("sam", { op: "stage", owner: "alex", since, rev: 1, token, added: ["https://evil.test/SECRET/manifest.json"] })).status, 409);
    assert.equal((await ask("sam", { op: "stage", owner: "alex", since, rev: 1, token, added: [sha256("https://ok.test/manifest.json")] })).status, 200);
    await ask("sam", { op: "unlock", token });
  }));

  test("rate limiting enforces both per-account (10/hr) and per-IP (25/hr) caps, and peek is capped at 8 per code", () => fixture(async ({ ask, make }) => {
    const missA = makeCodeId("miss-a");
    const missB = makeCodeId("miss-b");
    for (let i = 0; i < 10; i++) assert.equal((await ask("sam", { op: "peek", codeId: missA }, "198.51.100.1")).body.reason, "wrong");
    assert.equal((await ask("sam", { op: "peek", codeId: missB }, "198.51.100.2")).status, 429);

    const sharedIp = "198.51.100.99";
    for (let i = 0; i < 10; i++) assert.equal((await ask("alex", { op: "peek", codeId: missA }, sharedIp)).status, 404);
    for (let i = 0; i < 10; i++) assert.equal((await ask("jo", { op: "peek", codeId: missA }, sharedIp)).status, 404);
    for (let i = 0; i < 5; i++) assert.equal((await ask("pat", { op: "peek", codeId: missA }, sharedIp)).status, 404);
    assert.equal((await ask("pat", { op: "peek", codeId: missA }, sharedIp)).status, 429, "26th miss on same IP blocked");

    const codeId = (await make("alex")).codeId;
    for (let i = 0; i < 8; i++) {
      assert.equal((await ask("lee", { op: "peek", codeId }, "198.51.100.50")).status, 200, `peek ${i + 1}`);
    }
    assert.equal((await ask("lee", { op: "peek", codeId }, "198.51.100.50")).status, 410, "9th peek rejected");
  }));

  test("encrypted push updates, SQLite quota trigger, and cron TTL cleanup (14d envelope & legacy v1 raw-URL rows, 90d v2 stopped rows)", () => fixture(async ({ ask, pairAndApprove, record, worker, env }) => {
    const { since } = await pairAndApprove();
    const h = sha256("https://aiostreams.example.com/manifest.json");
    assert.equal((await record("sam", "alex", 1, [h])).status, 200);

    // Seed a migrated legacy v1 raw-URL stopped row to verify 14-day purge
    await env.DB.prepare(
      "INSERT INTO share_links(owner, member, name, email, owner_name, viewer, keep, allow_home, allow_settings, since, rev, added, stopped) " +
      "VALUES ('alex', 'jo', 'Jo', 'j@e', '', 'main', 0, 0, 0, 1, 1, '[\"https://legacy.example/SECRET/manifest.json\"]', ?)",
    ).bind(Date.now()).run();

    const iv2 = makeIv(9);
    const ct2 = makeCt(128, 10);
    assert.equal((await ask("alex", { op: "push", member: "sam", since, rev: 2, iv: iv2, ciphertext: ct2 })).status, 200);
    const pulled = (await ask("sam", { op: "pull" })).body.from[0];
    assert.equal(pulled.rev, 2);
    assert.deepEqual(pulled.envelope, { iv: iv2, ciphertext: ct2 });

    // Cron at +15d removes undelivered envelopes AND legacy raw-URL stopped rows
    await worker.scheduled({ scheduledTime: Date.now() + 15 * 86400000 }, env);
    assert.equal((await env.DB.prepare("SELECT * FROM share_envelopes").all()).results.length, 0, "14-day envelope TTL pruned");
    assert.equal((await env.DB.prepare("SELECT * FROM share_links WHERE member = 'jo'").all()).results.length, 0, "14-day legacy raw-URL cleanup row pruned");

    // Stop hashed v2 link: kept at 61 days, hard-pruned at 91 days
    await ask("alex", { op: "stop", member: "sam" });
    await worker.scheduled({ scheduledTime: Date.now() + 61 * 86400000 }, env);
    assert.equal((await env.DB.prepare("SELECT * FROM share_links").all()).results.length, 1, "v2 hashed row kept within 90-day hard TTL");
    await worker.scheduled({ scheduledTime: Date.now() + 91 * 86400000 }, env);
    assert.equal((await env.DB.prepare("SELECT * FROM share_links").all()).results.length, 0, "pruned past 90-day hard TTL");

    await assert.rejects(
      () => env.DB.prepare("INSERT INTO share_envelopes(owner, member, since, rev, iv, ciphertext, at) VALUES ('alex', 'sam', 1, 1, ?, ?, 1)")
        .bind(makeIv(1), "A".repeat(524289)).run(),
      /VERA_SHARE_QUOTA/,
    );
  }));

  test("0005_share_v2.sql upgrades 0001..0004 cleanly, preserves v1 cleanup rows, and matches schema.sql", () => {
    const migDir = join(root, "tools/profile-sync/migrations");
    const db = new DatabaseSync(":memory:");
    for (const file of ["0001_initial.sql", "0002_no_downgrade_all_keys.sql", "0003_diary.sql", "0004_security_hardening.sql"]) {
      db.exec(readFileSync(join(migDir, file), "utf8"));
    }
    db.prepare("INSERT INTO share_links(owner, member, name, email, keep, since, added, stopped) VALUES ('o1', 'm1', 'M1', 'm1@e', 1, 100, '[\"https://a.example/manifest.json\"]', NULL)").run();
    db.prepare("INSERT INTO share_links(owner, member, name, email, keep, since, added, stopped) VALUES ('o1', 'm2', 'M2', 'm2@e', 1, 100, '[]', NULL)").run();
    db.exec(readFileSync(join(migDir, "0005_share_v2.sql"), "utf8"));

    const preserved = db.prepare("SELECT owner, member, keep, allow_home, allow_settings, added, stopped FROM share_links").all();
    assert.equal(preserved.length, 1, "only v1 link with borrowed addons is preserved for cleanup");
    assert.equal(preserved[0].member, "m1");
    assert.equal(preserved[0].keep, 0);
    assert.ok(preserved[0].stopped > 0);

    for (const file of readdirSync(migDir).sort().filter((name) => name > "0006")) db.exec(readFileSync(join(migDir, file), "utf8"));
    const fresh = new DatabaseSync(":memory:");
    fresh.exec(readFileSync(join(root, "tools/profile-sync/schema.sql"), "utf8"));
    const objectsOf = (conn) => conn.prepare(
      "SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
    ).all().map((r) => `${r.type}:${r.name}`);
    assert.deepEqual(objectsOf(db), objectsOf(fresh), "migrated DB objects match schema.sql");
  });
});
