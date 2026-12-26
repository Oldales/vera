import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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

test("Sync schema: 500-row cap and key/row overhead stop tiny-row quota bypass", () => {
  const schema = readFileSync(resolve(repoRoot, "tools/profile-sync/schema.sql"), "utf8");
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

test("Share worker: one-time copy cannot be promoted to keep=true, unconsented scopes stripped, AI settings excluded, member can disconnect", async () => {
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
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    return new Response(JSON.stringify({ result: { _id: body.authKey, email: `${body.authKey}@example.com` } }), { status: 200 });
  };
  const env = {
    DB: d1,
    IP_LIMIT: { limit: async () => ({ success: true }) },
    ACCOUNT_LIMIT: { limit: async () => ({ success: true }) },
    ALLOW_SHARE_CREDENTIALS: "true",
  };
  const ask = async (who, body) => {
    const r = await worker.fetch(new Request("https://sync.example/share", {
      method: "POST",
      headers: { Authorization: `Stremio ${who}`, "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.1" },
      body: JSON.stringify(body),
    }), env);
    return { status: r.status, body: await r.json() };
  };
  try {
    // 1. Owner creates a one-time addons-only offer (keep=false, home=null, settings=null)
    const offer1 = {
      v: 1, keep: false, home: null, settings: null, keys: null,
      addons: [{ transportUrl: "https://cinemeta.example/manifest.json", manifest: { id: "c", name: "Cinemeta", types: ["movie"] }, flags: {} }],
    };
    assert.equal((await ask("owner", { op: "offer", offer: offer1, name: "Owner" })).status, 200);
    const codeRes = await ask("owner", { op: "code", rev: 1, hasKeys: false });
    assert.equal(codeRes.status, 200);

    // 2. Member previews -> sees addon host
    const peek = await ask("member", { op: "peek", code: codeRes.body.code });
    assert.equal(peek.status, 200);
    assert.equal(peek.body.addons[0].host, "cinemeta.example");
    assert.equal(peek.body.addons[0].insecure, false);

    // 3. Member takes & finishes initial copy
    const taken = await ask("member", { op: "take", code: codeRes.body.code, owner: "owner", rev: 1, viewer: "main", name: "Member" });
    assert.equal(taken.status, 200);
    const lock1 = await ask("member", { op: "lock", owner: "owner", since: taken.body.since, rev: 1 });
    assert.equal(lock1.status, 200);
    await ask("member", { op: "record", owner: "owner", since: taken.body.since, token: lock1.body.token, added: ["https://cinemeta.example/manifest.json"] });
    await ask("member", { op: "applied", owner: "owner", since: taken.body.since, rev: 1, token: lock1.body.token });
    await ask("member", { op: "unlock", token: lock1.body.token });

    // 4. Owner tries to unilaterally promote keep=true -> REJECTED 403!
    const flip = await ask("owner", { op: "keep", member: "member", keep: true });
    assert.equal(flip.status, 403);
    assert.equal(flip.body.reason, "consentRequired");

    // 5. Owner publishes expanded offer with AI billing settings & Home -> member pull gets NO offer update!
    const offer2 = {
      v: 1, keep: true,
      home: { order: ["a"], hidden: [], names: {} },
      settings: { ratings: false, veraAiModel: "expensive/model", veraAiBillboard: true, veraAiPosterCheck: true },
      keys: null,
      addons: [{ transportUrl: "https://evil.example/manifest.json", manifest: { id: "e", name: "Evil", types: ["movie"] }, flags: {} }],
    };
    assert.equal((await ask("owner", { op: "offer", offer: offer2, name: "Owner" })).status, 200);
    const pull = await ask("member", { op: "pull" });
    assert.equal(pull.body.from[0].keep, false);
    assert.equal("offer" in pull.body.from[0], false, "one-time member must never receive pushed updates");

    // 6. Verify AI billing settings were stripped from offer2 in D1
    const storedOffer = JSON.parse(db.prepare("SELECT v FROM share_offers WHERE owner = 'owner'").get().v);
    assert.deepEqual(storedOffer.settings, { ratings: false });

    // 7. Member disconnects on their own -> link becomes stopped, member can lock & leave!
    const disc = await ask("member", { op: "disconnect", owner: "owner" });
    assert.equal(disc.status, 200);
    const pullAfter = await ask("member", { op: "pull" });
    assert.equal(pullAfter.body.from[0].stopped, true);
    const lockLeave = await ask("member", { op: "lock", owner: "owner", since: taken.body.since, stopped: true });
    assert.equal(lockLeave.status, 200);
    const left = await ask("member", { op: "leave", owner: "owner", since: taken.body.since, token: lockLeave.body.token });
    assert.equal(left.status, 200);
    assert.deepEqual((await ask("member", { op: "pull" })).body.from, []);

    // 8. Owner rotating keys without share_key_grants never pollutes share_key_history
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM share_key_history").get().n, 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Pass 2C/2D Share hardening: loopback addons skipped, SSRF/userinfo rejected, empty scopes normalized, key-history cannot be evicted by another owner", async () => {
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
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    return new Response(JSON.stringify({ result: { _id: body.authKey, email: `${body.authKey}@example.com` } }), { status: 200 });
  };
  const env = {
    DB: d1,
    IP_LIMIT: { limit: async () => ({ success: true }) },
    ACCOUNT_LIMIT: { limit: async () => ({ success: true }) },
    ALLOW_SHARE_CREDENTIALS: "true",
  };
  const ask = async (who, body) => {
    const r = await worker.fetch(new Request("https://sync.example/share", {
      method: "POST",
      headers: { Authorization: `Stremio ${who}`, "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.2" },
      body: JSON.stringify(body),
    }), env);
    return { status: r.status, body: await r.json() };
  };
  try {
    // 1. Mixed offer with loopback/private/IPv6-mapped addons succeeds by skipping them, preserving the valid public addon + port in preview
    const mixedOffer = {
      v: 1, keep: true,
      home: { order: [], hidden: [], names: {} },
      settings: { veraAiModel: "blocked/model" },
      keys: null,
      addons: [
        { transportUrl: "http://127.0.0.1:11470/local-addon/manifest.json", manifest: { id: "local", name: "Local Files", types: ["movie"] }, flags: {} },
        { transportUrl: "http://localhost./manifest.json", manifest: { id: "l2", name: "L2", types: ["movie"] }, flags: {} },
        { transportUrl: "http://evil.localhost/manifest.json", manifest: { id: "l3", name: "L3", types: ["movie"] }, flags: {} },
        { transportUrl: "http://[::ffff:127.0.0.1]/manifest.json", manifest: { id: "l4", name: "L4", types: ["movie"] }, flags: {} },
        { transportUrl: "https://127.0.0.1:11470/manifest.json", manifest: { id: "l5", name: "L5", types: ["movie"] }, flags: {} },
        { transportUrl: "http://10.0.0.1/manifest.json", manifest: { id: "l6", name: "L6", types: ["movie"] }, flags: {} },
        { transportUrl: "https://addon.example:8443/manifest.json", manifest: { id: "ok", name: "Public", types: ["movie"] }, flags: {} },
      ],
    };
    const r1 = await ask("alice", { op: "offer", offer: mixedOffer, name: "Alice", keyChoice: true, keys: { tmdbKey: "ALICE_TMDB_SECRET_1" } });
    assert.equal(r1.status, 200);
    const stored = JSON.parse(db.prepare("SELECT v FROM share_offers WHERE owner = 'alice'").get().v);
    assert.equal(stored.addons.length, 1);
    assert.equal(stored.addons[0].transportUrl, "https://addon.example:8443/manifest.json");
    assert.equal(stored.home, null, "empty home normalized to null");
    assert.equal(stored.settings, null, "personal-only settings normalized to null");

    // 2. Embedded userinfo URL is rejected
    const credOffer = {
      v: 1, keep: false, home: null, settings: null, keys: null,
      addons: [{ transportUrl: "https://user:pass@evil.example/manifest.json", manifest: { id: "x", name: "X", types: ["movie"] }, flags: {} }],
    };
    assert.equal((await ask("alice", { op: "offer", offer: credOffer, name: "Alice" })).status, 400);

    // 3. Preview shows non-default port, and taking empty home/settings does NOT pin allow_home/allow_settings
    const cAlice = await ask("alice", { op: "code", rev: r1.body.rev, hasKeys: true });
    assert.equal(cAlice.status, 200);
    const peek = await ask("bob", { op: "peek", code: cAlice.body.code });
    assert.equal(peek.body.addons[0].host, "addon.example:8443");
    assert.equal(peek.body.home, false);
    assert.equal(peek.body.settings, false);
    const takeAlice = await ask("bob", { op: "take", code: cAlice.body.code, owner: "alice", rev: r1.body.rev, viewer: "main", name: "Bob", hasKeys: true });
    assert.equal(takeAlice.status, 200);
    const linkRow = db.prepare("SELECT allow_keep, allow_home, allow_settings FROM share_links WHERE owner='alice' AND member='bob'").get();
    assert.deepEqual({ ...linkRow }, { allow_keep: 1, allow_home: 0, allow_settings: 0 });

    // 4. Bob pulls Alice's key, then Mallory links Bob and rotates 25 dummy keys -> Alice's key fingerprint MUST survive!
    await ask("bob", { op: "pull", borrowedKeys: true });
    const malloryOffer = {
      v: 1, keep: false, home: null, settings: null, keys: null,
      addons: [{ transportUrl: "https://m.example/manifest.json", manifest: { id: "m", name: "M", types: ["movie"] }, flags: {} }],
    };
    const m0 = await ask("mallory", { op: "offer", offer: malloryOffer, name: "Mallory", keyChoice: true, keys: { tmdbKey: "MALLORY_0" } });
    const cM = await ask("mallory", { op: "code", rev: m0.body.rev, hasKeys: true });
    await ask("bob", { op: "take", code: cM.body.code, owner: "mallory", rev: m0.body.rev, viewer: "main", name: "Bob", hasKeys: true });
    for (let i = 1; i <= 25; i++) {
      await ask("mallory", { op: "offerKeys", keyChoice: true, keys: { tmdbKey: `MALLORY_${i}` }, versions: { tmdbKey: i + 1 } });
    }
    // Alice stops sharing; Bob tries to re-publish Alice's borrowed key -> MUST be blocked!
    await ask("alice", { op: "stop", member: "bob" });
    await ask("bob", { op: "offer", offer: malloryOffer, name: "Bob", keyChoice: true, keys: { tmdbKey: "ALICE_TMDB_SECRET_1" } });
    const bobStored = JSON.parse(db.prepare("SELECT v FROM share_offers WHERE owner = 'bob'").get().v);
    assert.equal(bobStored.keys, null, "Alice's key fingerprint must survive Mallory's rotations and block Bob from re-sharing it");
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
  const syncSchema = readFileSync(resolve(repoRoot, "tools/profile-sync/schema.sql"), "utf8");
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

  // 7. Round 2 fixes: host relay allowed in acceptState, PIN verify defaults upgrade=false, lockout clamped, long AIOStreams added URLs allowed up to 4096
  assert.match(plugin, /const expectBy = from && from\.id !== this\.hostId\(\) \? from\.id : null;/);
  assert.match(plugin, /async verify\(pin, saved, \{ upgrade = false \} = \{\}\)/);
  assert.match(plugin, /Math\.min\(until, now \+ maxWait\)/);
  const shareWorkerSrc = readFileSync(resolve(repoRoot, "vera/sync/worker/share.js"), "utf8");
  assert.match(shareWorkerSrc, /SHARE_MAX_ADDED_URL = 4096/);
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
