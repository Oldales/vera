import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
// import() needs a file:// address on Windows; a plain D:\ path is refused there.
const importRepo = (file) => import(pathToFileURL(resolve(repoRoot, file)).href);

function loadPlugin() {
  return readFileSync(resolve(repoRoot, "dxbi.plugin.js"), "utf8").replace(/\r/g, "");
}

function makeD1(db) {
  const wrap = (sql, bound = []) => ({
    bind: (...args) => wrap(sql, args),
    run: async () => {
      const r = db.prepare(sql).run(...bound);
      return { meta: { changes: Number(r.changes || 0) } };
    },
    all: async () => ({ results: db.prepare(sql).all(...bound) }),
    first: async () => db.prepare(sql).get(...bound) || null,
  });
  return {
    prepare: (sql) => wrap(sql),
    batch: async (stmts) => {
      db.exec("BEGIN");
      try {
        const out = [];
        for (const s of stmts) out.push(await s.all().catch(() => s.run()));
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

test("XSS/CSS hardening: artworkUrl encodes backslash/parens/semicolon, VERA_TV2.esc escapes single quotes, preview.render & airing.build escape sinks", () => {
  const plugin = loadPlugin();
  // artworkUrl encodes \ ( ) ;
  const artMatch = plugin.match(/function artworkUrl\(value\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(artMatch, "artworkUrl found");
  const artworkUrl = new Function(`${artMatch[0]}; return artworkUrl;`)();
  const encoded = artworkUrl("https://example.invalid/bg?x=\\);a");
  assert.ok(encoded && !encoded.includes("\\") && !encoded.includes(")") && !encoded.includes(";"), `encoded=${encoded}`);

  // VERA_TV2.esc escapes single quotes
  const themeSrc = readFileSync(resolve(repoRoot, "vera/tv2/core/theme.js"), "utf8");
  assert.match(themeSrc, /\.replace\(\/'\/g,\s*"&#39;"\)/);

  // preview.render uses safeCssUrl + esc on style attribute
  assert.match(plugin, /const safePoster = safeCssUrl\(artworkUrl\(info\.poster\) \|\| info\.poster\);/);
  assert.match(plugin, /<div class="dx-preview-aura" style="\$\{mediaStyle\}"><\/div>/);

  // airing.build coerces season/episode to Number and escapes both
  assert.match(plugin, /<span>S\$\{esc\(ep\.s\)\} · E\$\{esc\(ep\.e\)\}/);
  assert.match(plugin, /Number\.isFinite\(v\.s\) && v\.s > 0 && Number\.isFinite\(v\.e\)/);

  // TV2 title nav bar no longer bypasses veraImage allowlist with || fallback
  const titleMarkup = readFileSync(resolve(repoRoot, "vera/tv2/title/markup.js"), "utf8");
  assert.doesNotMatch(titleMarkup, /veraImage\(v\)[\s\S]{0,60}\|\|\s*\(v && \(v\.avatarImage/);
});

test("Catalog worker: studio=<text> uses idx_people_name (COLLATE NOCASE) instead of full table scan", async () => {
  const { buildCatalogPredicates } = await importRepo("tools/catalog-worker/query-builder.js");
  const schema = readFileSync(resolve(repoRoot, "tools/catalog-worker/schema.sql"), "utf8");
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  const { where, args } = buildCatalogPredicates(new URLSearchParams({ studio: "A24" }));
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT t.pk FROM titles t WHERE ${where.join(" AND ")}`).all(...args);
  const details = plan.map((r) => r.detail).join("\n");
  assert.match(details, /idx_people_name/, `Expected idx_people_name in plan:\n${details}`);
  assert.doesNotMatch(details, /SCAN title_people/, `Unexpected full scan:\n${details}`);
});

test("Catalog worker: per-IP daily cap stops one IP from exhausting global VECTOR_DAILY_CAP", async () => {
  const { spendEmbedding } = await importRepo("tools/catalog-worker/vector-search.js");
  const schema = readFileSync(resolve(repoRoot, "tools/catalog-worker/schema.sql"), "utf8");
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  const env = { DB: makeD1(db), VECTOR_DAILY_CAP: "100", VECTOR_IP_DAILY_CAP: "3" };
  const now = Date.UTC(2026, 11, 22, 12, 0, 0);
  assert.equal(await spendEmbedding(env, now, "203.0.113.10"), true);
  assert.equal(await spendEmbedding(env, now, "203.0.113.10"), true);
  assert.equal(await spendEmbedding(env, now, "203.0.113.10"), true);
  assert.equal(await spendEmbedding(env, now, "203.0.113.10"), false, "4th call from same IP blocked");
  // Global budget only spent 3 (not 4), and another IP still works!
  const globalSpent = db.prepare("SELECT n FROM vector_spend").get().n;
  assert.equal(globalSpent, 3);
  assert.equal(await spendEmbedding(env, now, "198.51.100.77"), true, "different IP still allowed");
});

// The database as it was up to migration 0008, which the way back (tools/profile-sync/rollback/0009_rows_again.sql) makes again
const rowsSchema = () => ["0001_initial", "0002_no_downgrade_all_keys", "0003_diary", "0004_security_hardening", "0005_share_v2", "0006_drop_entries_since", "0007_size_once", "0008_cron_and_prune"]
  .map((name) => readFileSync(resolve(repoRoot, `tools/profile-sync/migrations/${name}.sql`), "utf8")).join("\n");

test("Sync schema before 0009: 500-row cap and key/row overhead stop tiny-row quota bypass", () => {
  const schema = rowsSchema();
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  const ins = db.prepare("INSERT INTO entries(account, k, t, v, s) VALUES (?, ?, ?, ?, ?)");
  for (let i = 0; i < 500; i++) ins.run("attacker", `progress:k${i}`, 1, "0", 1);
  const check = () => db.prepare("INSERT INTO vera_sync_limit(account, max_bytes, max_rows) VALUES (?, ?, ?)").run("attacker", 1048576, 500);
  assert.doesNotThrow(check);
  ins.run("attacker", "progress:k500", 1, "0", 1);
  assert.throws(check, /VERA_SYNC_QUOTA/);
  // (one value, whoever writes it)
  assert.throws(() => ins.run("other", "progress:big", 1, "x".repeat(102401), 1), /VERA_SYNC_QUOTA/);
  assert.throws(() => db.prepare("UPDATE entries SET v = ? WHERE k = 'progress:k0'").run("x".repeat(102401)), /VERA_SYNC_QUOTA/);
});

test("Share v2 worker: one-time copy cannot be promoted to keep=true, API keys permanently removed, member can disconnect", async () => {
  const workerMod = await importRepo("tools/profile-sync/worker.js");
  const worker = workerMod.default;
  const schema = readFileSync(resolve(repoRoot, "tools/profile-sync/schema.sql"), "utf8");
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  const d1 = {
    prepare: (sql) => {
      const wrap = (bound = []) => ({
        sql,
        bind: (...args) => wrap(args),
        run: async () => {
          const r = db.prepare(sql).run(...bound);
          return { meta: { changes: Number(r.changes || 0) } };
        },
        all: async () => ({ results: db.prepare(sql).all(...bound) }),
      });
      return wrap();
    },
    batch: async (stmts) => {
      db.exec("BEGIN");
      try {
        const out = [];
        for (const s of stmts) out.push(/^\s*SELECT\b/i.test(s.sql) ? await s.all() : await s.run());
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    return new Response(JSON.stringify({ result: { _id: body.authKey, email: `${body.authKey}@example.com` } }), { status: 200 });
  };
  const env = {
    DB: d1,
    IP_LIMIT: { limit: async () => ({ success: true }) },
    ACCOUNT_LIMIT: { limit: async () => ({ success: true }) },
  };
  const ask = async (who, body) => {
    const r = await worker.fetch(new Request("https://sync.example/share", {
      method: "POST",
      headers: { Authorization: `Stremio ${who}`, "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.1" },
      body: JSON.stringify(body),
    }), env);
    return { status: r.status, body: await r.json() };
  };
  const sha = (s) => createHash("sha256").update(s).digest("hex");
  const ownerPub = "B" + Buffer.alloc(64, 1).toString("base64url").slice(0, 86);
  const ownerNonce = Buffer.alloc(32, 2).toString("base64url");
  const memberPub = "B" + Buffer.alloc(64, 3).toString("base64url").slice(0, 86);
  const ownerCommit = sha(`vera-share-commit-v2|${ownerPub}|${ownerNonce}`);
  const codeId = sha("sec-code-1").slice(0, 32);
  const iv = Buffer.alloc(12, 4).toString("base64url");
  const ct = Buffer.alloc(48, 5).toString("base64url");
  try {
    // 1. Legacy API-key endpoints permanently removed (410) and legacy plaintext v1 offer rejected (426)
    assert.equal((await ask("owner", { op: "offerKeys", keyChoice: true })).status, 410);
    assert.equal((await ask("owner", { op: "offer", offer: {} })).status, 426);

    // 2. Owner creates a one-time addons-only pairing code (keep=false, home=false, settings=false)
    const preview = { name: "Owner", keep: false, home: false, settings: false, addons: [{ name: "Cinemeta", host: "v3-cinemeta.strem.io", types: ["movie"] }] };
    assert.equal((await ask("owner", { op: "code", codeId, ownerCommit, preview })).status, 200);

    // 3. Member peeks -> sees addon host, claims, owner reveals & approves
    const peek = await ask("member", { op: "peek", codeId });
    assert.equal(peek.status, 200);
    assert.equal(peek.body.addons[0].host, "v3-cinemeta.strem.io");
    assert.equal((await ask("member", { op: "claim", codeId, memberPub, viewer: "main", name: "Member" })).status, 200);
    assert.equal((await ask("owner", { op: "reveal", codeId, ownerPub, ownerNonce, memberPub })).status, 200);
    const approved = await ask("owner", { op: "approve", codeId, memberPub, iv, ciphertext: ct });
    assert.equal(approved.status, 200);
    const { since } = approved.body;

    // 4. Member records SHA-256 hash and finishes initial copy
    const h = sha("https://v3-cinemeta.strem.io/manifest.json");
    const lock1 = await ask("member", { op: "lock", owner: "owner", since, rev: 1 });
    assert.equal(lock1.status, 200);
    assert.equal((await ask("member", { op: "record", owner: "owner", since, rev: 1, token: lock1.body.token, added: [h] })).status, 200);
    assert.equal((await ask("member", { op: "applied", owner: "owner", since, rev: 1, token: lock1.body.token })).status, 200);
    await ask("member", { op: "unlock", token: lock1.body.token });

    // 5. Owner tries to unilaterally promote keep=true -> REJECTED 403!
    const flip = await ask("owner", { op: "keep", member: "member", keep: true });
    assert.equal(flip.status, 403);
    assert.equal(flip.body.reason, "keepEscalation");

    // 6. Owner tries to push an envelope onto a one-time link -> REJECTED 409!
    assert.equal((await ask("owner", { op: "push", member: "member", since, rev: 2, iv, ciphertext: ct })).status, 409);

    // 7. Member disconnects on their own -> link becomes stopped, member can lock & leave!
    const disc = await ask("member", { op: "disconnect", owner: "owner", removeAddons: true });
    assert.equal(disc.status, 200);
    const pullAfter = await ask("member", { op: "pull" });
    assert.equal(pullAfter.body.from[0].stopped, true);
    const lockLeave = await ask("member", { op: "lock", owner: "owner", since, stopped: true });
    assert.equal(lockLeave.status, 200);
    assert.equal((await ask("member", { op: "leave", owner: "owner", since, token: lockLeave.body.token })).status, 200);
    assert.deepEqual((await ask("member", { op: "pull" })).body.from, []);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Pass 2C/2D Share v2 hardening: private/loopback preview hosts rejected, immutable link scope pinned, raw URLs rejected in stage/record", async () => {
  const worker = (await importRepo("tools/profile-sync/worker.js")).default;
  const schema = readFileSync(resolve(repoRoot, "tools/profile-sync/schema.sql"), "utf8");
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  const d1 = {
    prepare: (sql) => {
      const wrap = (bound = []) => ({
        sql,
        bind: (...args) => wrap(args),
        run: async () => {
          const r = db.prepare(sql).run(...bound);
          return { meta: { changes: Number(r.changes || 0) } };
        },
        all: async () => ({ results: db.prepare(sql).all(...bound) }),
      });
      return wrap();
    },
    batch: async (stmts) => {
      db.exec("BEGIN");
      try {
        const out = [];
        for (const s of stmts) out.push(/^\s*SELECT\b/i.test(s.sql) ? await s.all() : await s.run());
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    return new Response(JSON.stringify({ result: { _id: body.authKey, email: `${body.authKey}@example.com` } }), { status: 200 });
  };
  const env = {
    DB: d1,
    IP_LIMIT: { limit: async () => ({ success: true }) },
    ACCOUNT_LIMIT: { limit: async () => ({ success: true }) },
  };
  const ask = async (who, body) => {
    const r = await worker.fetch(new Request("https://sync.example/share", {
      method: "POST",
      headers: { Authorization: `Stremio ${who}`, "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.2" },
      body: JSON.stringify(body),
    }), env);
    return { status: r.status, body: await r.json() };
  };
  const sha = (s) => createHash("sha256").update(s).digest("hex");
  const ownerPub = "B" + Buffer.alloc(64, 6).toString("base64url").slice(0, 86);
  const ownerNonce = Buffer.alloc(32, 7).toString("base64url");
  const memberPub = "B" + Buffer.alloc(64, 8).toString("base64url").slice(0, 86);
  const ownerCommit = sha(`vera-share-commit-v2|${ownerPub}|${ownerNonce}`);
  try {
    // 1. Private/loopback/URL-shaped preview hosts are rejected
    for (const badHost of ["127.0.0.1", "localhost", "evil.localhost", "10.0.0.1", "user:pass@evil.example", "https://addon.example"]) {
      const r = await ask("alice", {
        op: "code", codeId: sha(`bad-${badHost}`).slice(0, 32), ownerCommit,
        preview: { name: "Alice", keep: true, home: false, settings: false, addons: [{ name: "Bad", host: badHost, types: ["movie"] }] },
      });
      assert.equal(r.status, 400, badHost);
    }

    // 2. Valid public host pins allow_home=0 / allow_settings=0 immutably, and stage/record rejects raw URLs
    const codeId = sha("alice-ok").slice(0, 32);
    assert.equal((await ask("alice", {
      op: "code", codeId, ownerCommit,
      preview: { name: "Alice", keep: true, home: false, settings: false, addons: [{ name: "Public", host: "addon.example", types: ["movie"] }] },
    })).status, 200);
    assert.equal((await ask("bob", { op: "peek", codeId })).status, 200);
    assert.equal((await ask("bob", { op: "claim", codeId, memberPub, viewer: "main", name: "Bob" })).status, 200);
    assert.equal((await ask("alice", { op: "reveal", codeId, ownerPub, ownerNonce, memberPub })).status, 200);
    const app = await ask("alice", { op: "approve", codeId, memberPub, iv: Buffer.alloc(12, 9).toString("base64url"), ciphertext: Buffer.alloc(48, 10).toString("base64url") });
    assert.equal(app.status, 200);
    const linkRow = db.prepare("SELECT keep, allow_home, allow_settings FROM share_links WHERE owner='alice' AND member='bob'").get();
    assert.deepEqual({ ...linkRow }, { keep: 1, allow_home: 0, allow_settings: 0 });

    const lock = await ask("bob", { op: "lock", owner: "alice", since: app.body.since, rev: 1 });
    assert.equal((await ask("bob", { op: "stage", owner: "alice", since: app.body.since, rev: 1, token: lock.body.token, added: ["https://addon.example/SECRET/manifest.json"] })).status, 409);
    assert.equal((await ask("bob", { op: "stage", owner: "alice", since: app.body.since, rev: 1, token: lock.body.token, added: [sha("https://addon.example/SECRET/manifest.json")] })).status, 200);
    await ask("bob", { op: "unlock", token: lock.body.token });
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Pass 2C/2D Catalog & Log hardening: query plans, vibe noStore fallback, canonicalUrl dedup, zero-width & OS user redaction, >500-row update", async () => {
  const { buildCatalogQuery } = await importRepo("tools/catalog-worker/query-builder.js");
  const { canonicalUrl } = await importRepo("tools/catalog-worker/http-cache.js");
  const { handleVibe } = await importRepo("tools/catalog-worker/handlers/routes.js");
  const catalogSchema = readFileSync(resolve(repoRoot, "tools/catalog-worker/schema.sql"), "utf8");
  const cdb = new DatabaseSync(":memory:");
  cdb.exec(catalogSchema);

  // 1. sort=newest uses idx_titles_release without TEMP B-TREE
  const qNewest = buildCatalogQuery(new URLSearchParams({ sort: "newest", maxAge: "18" }));
  const planNewest = cdb.prepare(`EXPLAIN QUERY PLAN ${qNewest.sql}`).all(...qNewest.args).map(r => r.detail).join("\n");
  assert.match(planNewest, /idx_titles_release/, `Expected idx_titles_release:\n${planNewest}`);
  assert.doesNotMatch(planNewest, /TEMP B-TREE/, `Unexpected TEMP B-TREE:\n${planNewest}`);

  // 2. FTS + date range uses titles_fts as outer driver (no nested-loop FTS scan)
  const qFts = buildCatalogQuery(new URLSearchParams({ q: "drama", media: "movie", releasedAfter: "1990-01-01", releasedBefore: "2025-12-31" }));
  const planFts = cdb.prepare(`EXPLAIN QUERY PLAN ${qFts.sql}`).all(...qFts.args).map(r => r.detail).join("\n");
  assert.match(planFts, /SCAN titles_fts VIRTUAL TABLE[\s\S]*SEARCH t USING INTEGER PRIMARY KEY/, `Expected FTS outer driver:\n${planFts}`);

  // 3. sort=gem&media=movie uses idx_titles_media_gem
  const qGem = buildCatalogQuery(new URLSearchParams({ sort: "gem", media: "movie" }));
  const planGem = cdb.prepare(`EXPLAIN QUERY PLAN ${qGem.sql}`).all(...qGem.args).map(r => r.detail).join("\n");
  assert.match(planGem, /idx_titles_media_gem/, `Expected idx_titles_media_gem:\n${planGem}`);

  // 4. canonicalUrl deduplicates repeated params matching .get()
  assert.equal(
    canonicalUrl(new URL("https://catalog.example/v1/query?media=tv&media=movie")),
    "https://catalog.example/v1/query?media=tv",
  );
  assert.equal(
    canonicalUrl(new URL("https://catalog.example/v1/query?media=movie&media=tv")),
    "https://catalog.example/v1/query?media=movie",
  );

  // 5. handleVibe sets noStore: true when degraded from eligible vector path
  const vibeEnv = {
    DB: makeD1(cdb),
    VEC: { query: async () => ({ matches: [] }) },
    AI: { run: async () => { throw new Error("ai down"); } },
    MOOD_LIMIT: { limit: async () => ({ success: true }) },
    VECTOR_DAILY_CAP: "100",
    VECTOR_IP_DAILY_CAP: "50",
  };
  const vibeRes = await handleVibe(vibeEnv, new URLSearchParams({ q: "rainy neon" }), Date.now(), new Request("https://catalog.example/v1/vibe?q=rainy+neon", { headers: { "CF-Connecting-IP": "198.51.100.9" } }));
  assert.equal(vibeRes.status, 200);
  assert.equal(vibeRes.body.mode, "fts_fallback");
  assert.equal(vibeRes.noStore, true, "degraded vibe fallback must not poison Edge/LRU cache");

  // 6. Log redactor strips zero-width chars (\p{Cf}) and redacts OS home paths
  const redactSrc = readFileSync(resolve(repoRoot, "vera/sync/log-redact.js"), "utf8");
  const veraLogReportText = new Function(`${redactSrc}; return veraLogReportText;`)();
  const red = veraLogReportText("alice\u200b@gmail.com my\u200bSecretKey123 /home/olivier/vera C:\\Users\\Oldales\\AppData", ["mySecretKey123"]);
  assert.ok(!red.includes("gmail.com"), `email leaked: ${red}`);
  assert.ok(!red.includes("SecretKey123"), `secret leaked: ${red}`);
  assert.ok(!red.includes("olivier") && !red.includes("Oldales"), `OS username leaked: ${red}`);
  assert.match(red, /\/home\/\[user\]/);
  assert.match(red, /C:\\Users\\\[user\]/);

  // 7. Existing >500-row sync account can still update existing keys (UPSERT) while new keys are blocked
  const syncSchema = rowsSchema();
  const sdb = new DatabaseSync(":memory:");
  sdb.exec(syncSchema);
  const ins = sdb.prepare("INSERT INTO entries(account, k, t, v, s) VALUES (?, ?, ?, ?, ?)");
  for (let i = 0; i < 500; i++) ins.run("legacy", `progress:k${i}`, 1, "0", 1);
  // Updating an existing key via INSERT ... ON CONFLICT DO UPDATE must succeed
  assert.doesNotThrow(() => {
    sdb.prepare("INSERT INTO entries(account, k, t, v, s) VALUES (?, ?, ?, ?, ?) ON CONFLICT(account,k) DO UPDATE SET t=excluded.t, v=excluded.v, s=excluded.s")
      .run("legacy", "progress:k0", 2, "1", 2);
  });
  // Inserting a 501st brand-new key still aborts. A save that adds none gives no row limit, so an account over it keeps working
  const check = (rows) => sdb.prepare("INSERT INTO vera_sync_limit(account, max_bytes, max_rows) VALUES (?, ?, ?)").run("legacy", 1048576, rows);
  assert.doesNotThrow(() => check(500));
  ins.run("legacy", "progress:k500", 1, "0", 1);
  assert.throws(() => check(500), /VERA_SYNC_QUOTA/);
  assert.doesNotThrow(() => check(null));
});

test("Pass 2B Plugin hardening: mpv command('stop'), persisted PIN lockout, maxAge switch, Watch Party protocol guards, case-insensitive AniList kids blocklist", async () => {
  const plugin = loadPlugin();
  // 1. restrict.guard & showBlock stop mpv through stopPlayback: window.__dxbiMpv?.command?.("stop"), never .cmd?.("stop")
  assert.doesNotMatch(plugin, /__dxbiMpv\?\.cmd\?\.\("stop"\)/);
  assert.match(plugin, /stopPlayback\(\) \{[\s\S]{0,300}__dxbiMpv\?\.command\?\.\("stop"\)/);
  assert.equal((plugin.match(/this\.stopPlayback\(\);/g) || []).length, 2);

  // 2. parentPin persists lockout in localStorage
  assert.match(plugin, /LOCKOUT_KEY:\s*"dxbi\.pinLockout"/);
  assert.match(plugin, /_loadLockout\(\)/);
  assert.match(plugin, /_saveLockout\(\)/);

  // 3. maxAge profile switch & manage-viewers PIN check
  assert.match(plugin, /\(from\.kids \|\| Number\(from\.maxAge\) > 0\) && tile\.dataset\.viewer !== from\.id/);
  assert.match(plugin, /veraLockedNow \|\| parentPin\.isSet\(\) \|\| viewers\.anyKids\(\)/);
  const tvWhoSrc = readFileSync(resolve(repoRoot, "vera/tv2/who.js"), "utf8");
  assert.match(tvWhoSrc, /from && \(from\.kids \|\| Number\(from\.maxAge\) > 0\) && switching/);

  // 4. Watch Party requires v===1, bounded safe-integer rev, by===from, finite th, peer cap 64
  assert.match(plugin, /if \(msg\.v !== 1\) return;/);
  assert.match(plugin, /!Number\.isSafeInteger\(s\.rev\) \|\| s\.rev < 0 \|\| s\.rev > curRev \+ 1000/);
  assert.match(plugin, /\(fromId && s\.by !== fromId\)/);
  assert.match(plugin, /!Number\.isFinite\(msg\.th\)\) return;/);
  assert.match(plugin, /if \(this\.peers\.size >= 64\) return \{ p: null, fresh: false \};/);

  // 5. Case-insensitive AniList kids blocklist in vera/ai/moods.js and vera/reco/moods/sources.js
  const moodsAi = readFileSync(resolve(repoRoot, "vera/ai/moods.js"), "utf8");
  assert.match(moodsAi, /AL_KIDS_BLOCK_G\.has\(x\.trim\(\)\.toLowerCase\(\)\)/);
  assert.match(moodsAi, /AL_KIDS_BLOCK_T\.has\(x\.trim\(\)\.toLowerCase\(\)\)/);
  const moodsSources = readFileSync(resolve(repoRoot, "vera/reco/moods/sources.js"), "utf8");
  assert.match(moodsSources, /!blockedG\.has\(String\(g\)\.trim\(\)\.toLowerCase\(\)\)/);
  assert.match(moodsSources, /!blockedT\.has\(String\(t\)\.trim\(\)\.toLowerCase\(\)\)/);

  // 6. engine-rpc.js rejects unanchored IPv4 lookalikes, decimal-integer IPs, and userinfo while allowing loopback/Tailscale/single-label LAN
  const rpcSrc = readFileSync(resolve(repoRoot, "vera/bridge/engine-rpc.js"), "utf8");
  assert.match(rpcSrc, /authority\.includes\("@"\)/);
  assert.match(rpcSrc, /Number\(v4\[1\]\) === 100 && Number\(v4\[2\]\) >= 64 && Number\(v4\[2\]\) <= 127/);
  assert.match(rpcSrc, /!\/\^\\d\+\$\/\.test\(h\)/);

  // 7. Round 2 fixes: host relay allowed in acceptState, PIN verify defaults upgrade=false, lockout clamped, Share v2 stores SHA-256 hashes only
  assert.match(plugin, /const expectBy = from && from\.id !== this\.hostId\(\) \? from\.id : null;/);
  assert.match(plugin, /async verify\(pin, saved, \{ upgrade = false \} = \{\}\)/);
  assert.match(plugin, /Math\.min\(until, now \+ maxWait\)/);
  const shareWorkerSrc = readFileSync(resolve(repoRoot, "vera/sync/worker/share.js"), "utf8");
  assert.match(shareWorkerSrc, /const SHARE_HASH = \/\^\[0-9a-f\]\{64\}\$\/;/);
  const profBridgeSrc = readFileSync(resolve(repoRoot, "vera/phone/profiles-bridge.js"), "utf8");
  assert.match(profBridgeSrc, /\(from\.kids \|\| Number\(from\.maxAge\) > 0\) && id !== from\.id/);
  assert.ok((profBridgeSrc.match(/res\.locked \? \{ locked: true, retryAfterMs: res\.retryAfterMs \}/g) || []).length >= 5);

  // 8. Round 3 L2: clock-jump lockout clamps BOTH in-process and persisted values and counts down (never slides forward)
  const pinMatch = plugin.match(/const parentPin = \{[\s\S]*?resetLockout\(\) \{[\s\S]*?\n    \},/);
  assert.ok(pinMatch, "parentPin lockout methods found");
  const storage = new Map();
  let fakeNow = Date.UTC(2030, 0, 1);
  const makePin = () => new Function("localStorage", "Date", `${pinMatch[0]}\n  }; return parentPin;`)(
    { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) },
    { now: () => fakeNow },
  );
  const p1 = makePin();
  for (let i = 0; i < 5; i++) p1.recordFail();
  // Jump clock back to 2026: same-process lockout clamps to <= 960000 ms (16 min)
  fakeNow = Date.UTC(2026, 11, 22);
  assert.ok(p1.lockoutRemaining() <= 960000 && p1.lockoutRemaining() > 0, "same-process clamp");
  // Simulate reload: clamped value was persisted, so advancing 17 min clears lockout completely (no sliding window)
  const p2 = makePin();
  assert.ok(p2.lockoutRemaining() <= 960000);
  fakeNow += 17 * 60 * 1000;
  assert.equal(p2.lockoutRemaining(), 0, "lockout expires after 17 min instead of sliding forward");
});
