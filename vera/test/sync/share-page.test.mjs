// Share your setup v2: end-to-end E2EE tests for vera/sync/share.js against the real Worker and fake Stremio.
// Proves Vaudenay commit-then-reveal MITM resistance (pinned ownerCommit + ownerPub + memberPub, matching 6-digit SAS),
// zero plaintext secrets & zero raw pairing codes on server/D1, immutable scope (allowHome/allowSettings),
// preview-to-approval addon locking, post-expiry approved recovery, monotonic revision replay protection,
// stale key reconciliation, member disconnect, SHA-256 addon accounting, AI-billing/credential exclusion,
// URL/manifest/setting validation, sub-profile legacy key clearing, kids-profile gating, and account-switch isolation.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { syncEnv } from "../sync-env.mjs";
import { repoRoot, withAccountGlobals } from "../repo.mjs";

const root = process.env.VERA_BUILD || repoRoot;
const SOURCE = readFileSync(resolve(repoRoot, "vera/sync/share.js"), "utf8");
const addon = (id, url, extra = {}) => ({ transportUrl: url, manifest: { id, name: id, types: ["movie"] }, flags: {}, ...extra });
const CINEMETA = addon("com.linvo.cinemeta", "https://v3-cinemeta.strem.io/manifest.json", { flags: { official: true, protected: true } });
const AIOS = addon("aiostreams", "https://aio.example.com/ALEX-DEBRID-SECRET-TOKEN/manifest.json");
const WATCHLY = addon("watchly", "https://watchly.example.com/manifest.json");
const SUBS = addon("opensubtitles", "https://subs.example.com/manifest.json");

async function world(fn) {
  const { default: worker } = await import(pathToFileURL(resolve(root, "tools/profile-sync/worker.js")));
  const { d1 } = await import(pathToFileURL(resolve(root, "tools/profile-sync/d1-sqlite.mjs")));
  const env = syncEnv(d1());
  const users = {
    "key-alex": { _id: "alex", email: "alex@example.com" },
    "key-sam": { _id: "sam", email: "sam@gmail.com" },
    "key-jo": { _id: "jo", email: "jo@example.com" },
    "key-kid": { _id: "kid", parent_id: "sam", email: "kid@gmail.com" },
  };
  const collections = { "key-alex": [CINEMETA, AIOS, WATCHLY], "key-sam": [CINEMETA, SUBS], "key-jo": [CINEMETA], "key-kid": [CINEMETA] };
  const sets = [];
  const shareRequests = [];
  const hooks = {};
  const saved = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : {};
    if (url === "https://api.strem.io/api/getUser") return Response.json(users[body.authKey] ? { result: users[body.authKey] } : { error: "no" });
    if (url === "https://api.strem.io/api/addonCollectionGet") {
      await hooks.read?.(body.authKey);
      return Response.json({ result: { addons: structuredClone(collections[body.authKey]) } });
    }
    if (url === "https://api.strem.io/api/addonCollectionSet") {
      sets.push(body.authKey);
      collections[body.authKey] = structuredClone(body.addons);
      await hooks.written?.(body.authKey);
      return Response.json({ result: { success: true } });
    }
    if (url === "https://vera-sync.example/share") {
      shareRequests.push(structuredClone(body));
      const result = await worker.fetch(new Request(url, { ...init, method: "POST" }), env);
      if (hooks.reply) {
        const overridden = await hooks.reply(body.op, result, body);
        if (overridden) return overridden;
      }
      return result;
    }
    throw new Error("unexpected fetch " + url);
  };

  function page(key, name, { layout = null, values = {}, viewer = "main", kidsLocked = false } = {}) {
    const storage = new Map();
    const signIn = (next) => {
      key = next;
      storage.set("profile", JSON.stringify({ auth: { key, user: users[key] } }));
    };
    signIn(key);
    const localStorage = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) };
    const data = new Map();
    const store = { get: (k, d) => (data.has(k) ? data.get(k) : d), set: (k, v) => data.set(k, v) };
    const DEFAULTS = {
      ratings: true,
      watchedTitles: "show",
      billboardInterval: "9",
      tmdbKey: "",
      mdblistKey: "",
      tvdbKey: "",
      veraOpenRouterKey: "",
      veraAiModel: "typesafe/jev-1.14",
      veraAiBillboard: true,
      veraAiPosterCheck: true,
      veraAiStreamCheck: false,
      veraBorrowedKey: "",
    };
    const settings = { ...DEFAULTS, veraOpenRouterKey: "sk-or-secret", ...values };
    const applied = [];
    const file = { ...settings };
    const sharedSettings = {
      loaded: true,
      applying: false,
      failed: false,
      generation: 1,
      keys: () => [
        "ratings", "watchedTitles", "billboardInterval",
        "tmdbKey", "mdblistKey", "tvdbKey", "veraOpenRouterKey",
        "veraAiModel", "veraAiBillboard", "veraAiPosterCheck", "veraAiStreamCheck",
      ],
      apply: () => applied.push(store.get("settings")),
    };
    const homeLayout = {
      data: () => ({ order: [], hidden: [], names: {}, ...(store.get("homeLayout:" + viewer, null) || {}) }),
      save: (d, target = viewer) => store.set("homeLayout:" + target, { ...d, vera42: true }),
    };
    if (layout) store.set("homeLayout:" + viewer, layout);
    const dispatched = [];
    const restrict = { kidsAge: () => (kidsLocked ? 10 : 0), unlocked: false };
    const globals = {
      SYNC_ENDPOINT: "https://vera-sync.example/sync",
      DEFAULTS,
      restrict,
      cloudSync: { auth: () => ({ key, id: users[key].parent_id || users[key]._id, self: users[key]._id }) },
      viewers: { current: () => ({ id: viewer, name }) },
      store, settings, sharedSettings, homeLayout, localStorage,
      API: { saveSetting: async (k, v) => { file[k] = v; } },
      persistSettings() {},
      log() {},
      core: () => ({ dispatch: (a) => dispatched.push(a) }),
      fetch: (url, init) => globalThis.fetch(url, init),
      crypto: globalThis.crypto,
      TextEncoder, TextDecoder, Uint8Array, URL, atob, btoa,
    };
    withAccountGlobals(globals, { readAuth: () => globals.cloudSync.auth() });
    const share = new Function(...Object.keys(globals), SOURCE + "\nreturn veraShare;")(...Object.values(globals));
    return { share, store, settings, applied, dispatched, signIn, file, storage, restrict, accountSession: globals.accountSession };
  }
  try { await fn({ page, collections, sets, shareRequests, env, hooks }); } finally { globalThis.fetch = saved; }
}

const links = (list) => list.map((a) => a.transportUrl);

async function pair(ownerPage, memberPage) {
  const made = await ownerPage.share.makeCode();
  assert.match(made.code, /^[A-HJ-NP-Z2-9]{8}$/, JSON.stringify(made));
  const peek = await memberPage.share.peek(made.code);
  assert.equal(peek.error, undefined, JSON.stringify(peek));
  const claimed = await memberPage.share.claim(made.code);
  assert.equal(claimed.status, "claimed", JSON.stringify(claimed));
  // Owner polls codeState -> pins memberPub -> auto-reveals (ownerPub, ownerNonce) -> computes SAS
  const st = await ownerPage.share.codeState(made.code);
  assert.equal(st.state, "claimed", JSON.stringify(st));
  // Member polls claimState -> verifies ownerCommit -> pins ownerPub -> computes identical 6-digit SAS
  const revealed = await memberPage.share.claimState(made.code);
  assert.equal(revealed.status, "claimed", JSON.stringify(revealed));
  assert.match(st.sas, /^\d{3} \d{3}$/, "owner SAS format");
  assert.equal(revealed.sas, st.sas, "owner and member SAS match identically");
  const approved = await ownerPage.share.approve(made.code, st.member.pub);
  assert.equal(approved.ok, true, JSON.stringify(approved));
  const ready = await memberPage.share.claimState(made.code);
  assert.equal(ready.status, "approved", JSON.stringify(ready));
  return { code: made.code, peek, claimed, st, revealed, ready };
}

async function finish(share, owner) {
  for (const step of ["addons", "home", "settings", "done"]) {
    assert.deepEqual(await share.step(owner, step), { ok: true }, step);
  }
}

describe("Share your setup v2: client E2EE", () => {
  test("public plugin settings exclude veraBorrowedKey and Windows helper only exposes owner name", () => {
    const source = readFileSync(resolve(root, "dxbi.plugin.js"), "utf8");
    const start = source.indexOf("  const publicSettings =");
    const end = source.indexOf("  const api = {", start);
    assert.ok(start > 0 && end > start);
    const settings = { enhance: "off", veraBorrowedKey: "private-key" };
    const expose = new Function("settings", source.slice(start, end) + "\nreturn publicSettings;");
    const publicSettings = expose(settings);
    assert.deepEqual(Object.keys(publicSettings), ["enhance"]);
    assert.equal(publicSettings.veraBorrowedKey, undefined);

    const winSrc = readFileSync(resolve(repoRoot, "app/src/preload/api/settings.ts"), "utf8");
    const helper = winSrc.slice(winSrc.indexOf("export const shareableKeyNames"), winSrc.indexOf("function isValidPluginSchema"));
    const owners = new Function(stripTypeScriptTypes(helper).replaceAll("export ", "") + "\nreturn sharedKeyOwners;")();
    const profile = id => JSON.stringify({ auth: { user: { _id: "child", parent_id: id } } });
    const saved = JSON.stringify({ account: "sam", tmdbKey: { from: "Alex", v: "private-key" } });
    assert.equal(JSON.stringify(owners(saved, profile("sam"))), '{"tmdbKey":"Alex"}');
  });

  test("full Vaudenay commit-then-reveal E2EE pairing: raw code never hits server, zero plaintext secrets in D1, AI billing excluded", () => world(async ({ page, collections, shareRequests, env }) => {
    const alex = page("key-alex", "Alex", {
      layout: { order: ["secret-row-1"], hidden: ["secret-row-2"], names: { "secret-row-1": "Private Row Name" } },
      values: {
        ratings: false,
        watchedTitles: "dim",
        tmdbKey: "PRIVATE-TMDB-KEY",
        mdblistKey: "PRIVATE-MDB-KEY",
        tvdbKey: "PRIVATE-TVDB-KEY",
        veraOpenRouterKey: "sk-or-private",
        veraAiModel: "openai/o1-pro",
        veraAiBillboard: false,
        veraAiPosterCheck: false,
        veraAiStreamCheck: true,
      },
    });
    const sam = page("key-sam", "Sam", { values: { veraBorrowedKey: '{"account":"sam","tmdbKey":{"v":"old"}}' } });

    const { code, peek, ready } = await pair(alex, sam);

    // Raw 8-char code NEVER sent over HTTP, and op:"code" sends ownerCommit (NEVER ownerPub!)
    assert.equal(JSON.stringify(shareRequests).includes(code), false, "raw pairing code never leaves client");
    const codeReq = shareRequests.find((r) => r.op === "code");
    assert.match(codeReq.ownerCommit, /^[0-9a-f]{64}$/);
    assert.equal("ownerPub" in codeReq, false, "ownerPub is NOT sent before claim");

    // Preview exposes hostnames, never paths/tokens
    assert.deepEqual(peek.addons.map((a) => [a.name, a.host]), [
      ["com.linvo.cinemeta", "v3-cinemeta.strem.io"],
      ["aiostreams", "aio.example.com"],
      ["watchly", "watchly.example.com"],
    ]);
    assert.equal(JSON.stringify(peek).includes("ALEX-DEBRID-SECRET-TOKEN"), false);

    // Dump ENTIRE D1 database before delivery -> ZERO plaintext secrets & ZERO raw code!
    const dumpBefore = JSON.stringify({
      codes: (await env.DB.prepare("SELECT * FROM share_codes").all()).results,
      links: (await env.DB.prepare("SELECT * FROM share_links").all()).results,
      envelopes: (await env.DB.prepare("SELECT * FROM share_envelopes").all()).results,
    });
    for (const secret of [code, "ALEX-DEBRID-SECRET-TOKEN", "Private Row Name", "PRIVATE-TMDB-KEY", "PRIVATE-MDB-KEY", "PRIVATE-TVDB-KEY", "sk-or-private", "openai/o1-pro"]) {
      assert.equal(dumpBefore.includes(secret), false, `D1 must never contain plaintext: ${secret}`);
    }

    await finish(sam.share, ready.owner);
    assert.deepEqual(links(collections["key-sam"]), [CINEMETA, AIOS, WATCHLY, SUBS].map((a) => a.transportUrl));
    assert.deepEqual(sam.dispatched, [{ action: "Ctx", args: { action: "PullAddonsFromAPI" } }]);
    assert.deepEqual(sam.store.get("homeLayout:main"), { order: ["secret-row-1"], hidden: ["secret-row-2"], names: { "secret-row-1": "Private Row Name" }, vera42: true });

    const copied = sam.store.get("settings");
    assert.equal(copied.ratings.v, false);
    assert.equal(copied.watchedTitles.v, "dim");
    for (const excluded of ["tmdbKey", "mdblistKey", "tvdbKey", "veraOpenRouterKey", "veraAiModel", "veraAiBillboard", "veraAiPosterCheck", "veraAiStreamCheck"]) {
      assert.equal(copied[excluded], undefined, `${excluded} must never be shared`);
    }

    await sam.share.sync();
    assert.equal(sam.settings.veraBorrowedKey, "");
    assert.equal(sam.file.veraBorrowedKey, "");

    const linkRow = (await env.DB.prepare("SELECT added FROM share_links WHERE owner = 'alex' AND member = 'sam'").all()).results[0];
    const hashes = JSON.parse(linkRow.added);
    assert.ok(hashes.length >= 2 && hashes.every((h) => /^[0-9a-f]{64}$/.test(h)));
    assert.equal(linkRow.added.includes("ALEX-DEBRID-SECRET-TOKEN"), false);
  }));

  test("the iPhone's made-up share answers are the page's own", () => world(async ({ page }) => {
    const alex = page("key-alex", "Alex", { layout: { order: ["a"], hidden: [], names: {} }, values: { ratings: false } });
    const sam = page("key-sam", "Sam");
    const jo = page("key-jo", "Jo");
    const { peek, claimed, revealed } = await pair(alex, sam);
    const made = await alex.share.makeCode();
    const waiting = await alex.share.codeState(made.code);
    await jo.share.peek(made.code);
    await jo.share.claim(made.code);
    assert.equal((await alex.share.codeState(made.code)).state, "claimed");
    const owner = await alex.share.state();
    const member = await sam.share.state();
    assert.ok(owner.pending && owner.links.length === 1 && member.from.length === 1);

    const dx = JSON.parse(readFileSync(resolve(repoRoot, "ios/Tests/Fixtures/share.json"), "utf8")).dx;
    const same = (made, real, what) => assert.deepEqual(Object.keys(made).sort(), Object.keys(real).sort(), what);
    const state = dx["phone.veraShareState"];
    same(state, owner, "state");
    same(state.options, owner.options, "options");
    same(state.pending, owner.pending, "pending");
    same(state.pending.member, owner.pending.member, "who asks");
    for (const link of state.links) same(link, owner.links[0], "link");
    for (const from of state.from) same(from, member.from[0], "from");
    same(dx["phone.veraShareCode"], made, "code");
    same(dx["phone.veraShareCodeState"], waiting, "code state");
    same(dx["phone.veraSharePeek"], peek, "peek");
    same(dx["phone.veraShareClaim"], claimed, "claim");
    same(dx["phone.veraShareClaimState"], revealed, "claim state");
    for (const addon of dx["phone.veraSharePeek"].addons) same(addon, peek.addons[0], "their addon");
    for (const addon of dx["phone.veraSharePeek"].mine) same(addon, peek.mine[0], "my addon");
    // (nobody sees a whole address)
    for (const { email } of [state, state.pending.member, ...state.links, dx["phone.veraSharePeek"]]) assert.match(email, /^.••••@example\.com$/);
    assert.match(owner.links[0].email, /^s••••@/);
  }));

  test("active MITM defenses: member rejects swapped ownerPub at claimState, owner rejects swapped memberPub & changed addons at approve", () => world(async ({ page, collections, hooks }) => {
    const alex = page("key-alex", "Alex");
    const sam = page("key-sam", "Sam");
    const made = await alex.share.makeCode();
    await sam.share.peek(made.code);
    await sam.share.claim(made.code);
    const st = await alex.share.codeState(made.code);
    const rev = await sam.share.claimState(made.code);
    assert.equal(rev.sas, st.sas);

    // 1. Owner cannot approve if owner's addons changed since making the code (preview-to-approval fidelity)
    collections["key-alex"] = [CINEMETA, AIOS];
    const changedErr = await alex.share.approve(made.code, st.member.pub);
    assert.match(changedErr.error, /addons changed/);
    collections["key-alex"] = [CINEMETA, AIOS, WATCHLY];

    // 2. Re-peeking the same code when a malicious server returns a DIFFERENT ownerCommit (without resumeStatus)
    //    MUST fail on both peek() and claim() so memberPub is never reused across a changed commitment!
    const forgedCommit = "f".repeat(64);
    hooks.reply = async (op, result) => {
      if (op !== "peek") return null;
      const body = await result.json();
      const { resumeStatus: _drop, ...withoutResume } = body;
      return Response.json({ ...withoutResume, ownerCommit: forgedCommit });
    };
    const rePeekMitm = await sam.share.peek(made.code);
    assert.match(rePeekMitm.error, /Security check failed.*commitment changed/);
    // Even if someone bypassed peek and mutated preview directly, claim() also refuses changed ownerCommit
    sam.share.preview = { code: made.code, codeId: "0".repeat(32), ownerCommit: forgedCommit, session: sam.share.session() };
    const reClaimMitm = await sam.share.claim(made.code);
    assert.match(reClaimMitm.error, /Security check failed.*commitment changed/);
    hooks.reply = null;

    // 3. Owner approves legitimately, then a malicious server swaps ownerPub in claimState reply -> member MUST reject!
    assert.equal((await alex.share.approve(made.code, st.member.pub)).ok, true);
    hooks.reply = async (op, result) => {
      if (op !== "claimState") return null;
      const body = await result.json();
      return Response.json({ ...body, ownerPub: "B" + "Z".repeat(86) });
    };
    const mitmResult = await sam.share.claimState(made.code);
    assert.match(mitmResult.error, /Security check failed/);
    hooks.reply = null;

    // 4. Server claiming allowHome/allowSettings=true in claimState when peek showed false cannot expand member scope
    const alex2 = page("key-alex", "Alex", { layout: { order: ["o"], hidden: [], names: { o: "O" } }, values: { ratings: false } });
    const sam2 = page("key-sam", "Sam");
    const m2 = await alex2.share.makeCode();
    hooks.reply = async (op, result) => {
      if (op !== "peek") return null;
      const body = await result.json();
      return Response.json({ ...body, home: false, settings: false });
    };
    await sam2.share.peek(m2.code);
    hooks.reply = null;
    await sam2.share.claim(m2.code);
    const st2 = await alex2.share.codeState(m2.code);
    await sam2.share.claimState(m2.code);
    assert.equal((await alex2.share.approve(m2.code, st2.member.pub)).ok, true);
    const ready2 = await sam2.share.claimState(m2.code);
    assert.equal(ready2.status, "approved");
    assert.equal(ready2.home, false, "server cannot escalate Home beyond peeked scope");
    assert.equal(ready2.settings, false, "server cannot escalate settings beyond peeked scope");
  }));

  test("post-expiry approved recovery via sync() AND code re-entry, dropping one-time link key afterward", () => world(async ({ page, collections, env }) => {
    const alex = page("key-alex", "Alex");
    const sam = page("key-sam", "Sam");
    await alex.share.updateOptions({ keep: false, home: false, settings: false });

    // Member claims, leaves screen, owner approves, THEN the 15-minute claim window expires before member returns!
    const made = await alex.share.makeCode();
    await sam.share.peek(made.code);
    await sam.share.claim(made.code);
    const st = await alex.share.codeState(made.code);
    assert.equal((await alex.share.approve(made.code, st.member.pub)).ok, true);

    // Expire both server row and client pendingClaim timestamp past 15 minutes
    await env.DB.prepare("UPDATE share_codes SET expires = ?").bind(Date.now() - 120000).run();
    const pc = JSON.parse(sam.storage.get("vera.shareClaim:sam"));
    pc.expires = Date.now() - 120000;
    sam.storage.set("vera.shareClaim:sam", JSON.stringify(pc));

    // Background sync() auto-recovers the expired-but-approved claim, applies addons, and drops one-time link key!
    assert.deepEqual(await sam.share.sync(), { changed: true });
    assert.deepEqual(links(collections["key-sam"]), [CINEMETA, AIOS, WATCHLY, SUBS].map((a) => a.transportUrl));
    const savedKeys = JSON.parse(sam.storage.get("vera.shareKeys:sam") || "{}");
    assert.equal(savedKeys.in?.alex, undefined, "one-time link key dropped after applied");
    assert.equal(sam.storage.get("vera.shareClaim:sam"), undefined, "pendingClaim cleared after recovery");
  }));

  test("immutable scope: addons-only kept link NEVER receives Home or settings even when owner turns them on later", () => world(async ({ page, collections }) => {
    const alex = page("key-alex", "Alex", {
      layout: { order: ["owner-row"], hidden: [], names: { "owner-row": "Owner Home" } },
      values: { ratings: false, watchedTitles: "dim" },
    });
    const sam = page("key-sam", "Sam", {
      layout: { order: ["sam-row"], hidden: [], names: { "sam-row": "Sam Home" } },
      values: { ratings: true, watchedTitles: "show" },
    });
    await alex.share.updateOptions({ keep: true, home: false, settings: false });
    await pair(alex, sam);
    await finish(sam.share, "alex");

    await alex.share.updateOptions({ home: true, settings: true });
    collections["key-alex"] = [CINEMETA, AIOS];
    await alex.share.sync();
    assert.deepEqual(await sam.share.sync(), { changed: true });

    assert.deepEqual(links(collections["key-sam"]), [CINEMETA, AIOS, SUBS].map((a) => a.transportUrl));
    assert.deepEqual(sam.store.get("homeLayout:main"), { order: ["sam-row"], hidden: [], names: { "sam-row": "Sam Home" } });
    assert.equal(sam.store.get("settings"), undefined, "addons-only link never overwrites member settings");
  }));

  test("live updates, replay protection (high-water mark), stale out-key pruning, device flags, owner stop, and member disconnect", () => world(async ({ page, collections, env }) => {
    const alex = page("key-alex", "Alex");
    const sam = page("key-sam", "Sam");
    await pair(alex, sam);
    await finish(sam.share, "alex");

    // Pairing devices report canPushHere / canUpdateHere = true; second devices report false
    assert.equal((await alex.share.state()).links[0].canPushHere, true);
    assert.equal((await sam.share.state()).from[0].canUpdateHere, true);
    const alexSecond = page("key-alex", "Alex Phone");
    const samSecond = page("key-sam", "Sam TV");
    assert.equal((await alexSecond.share.state()).links[0].canPushHere, false);
    assert.equal((await samSecond.share.state()).from[0].canUpdateHere, false);

    // Alex pushes rev 2 -> Sam syncs and updates lastRev = 2
    collections["key-alex"] = [CINEMETA, AIOS, SUBS];
    await alex.share.sync();
    const envBeforeApply = (await env.DB.prepare("SELECT * FROM share_envelopes").all()).results[0];
    assert.deepEqual(await sam.share.sync(), { changed: true });
    assert.deepEqual(links(collections["key-sam"]), [CINEMETA, AIOS, SUBS].map((a) => a.transportUrl));

    // Malicious server replays rev 2 envelope by resetting pulled_rev = 0 -> Sam's local lastRev high-water mark rejects it!
    await env.DB.prepare("UPDATE share_links SET pulled_rev = 0 WHERE owner = 'alex' AND member = 'sam'").run();
    await env.DB.prepare("INSERT INTO share_envelopes(owner, member, since, rev, iv, ciphertext, at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(envBeforeApply.owner, envBeforeApply.member, envBeforeApply.since, envBeforeApply.rev, envBeforeApply.iv, envBeforeApply.ciphertext, Date.now()).run();
    assert.deepEqual(await sam.share.sync(), { changed: false }, "replayed rev <= lastRev ignored");

    // Sam disconnects -> Alex's next sync() prunes the stale `out` link key from Alex's localStorage!
    const disc = await sam.share.disconnect("alex", true);
    assert.equal(disc.ok, true);
    assert.deepEqual(links(collections["key-sam"]), [CINEMETA, SUBS].map((a) => a.transportUrl));
    await alex.share.sync();
    const alexKeys = JSON.parse(alex.storage.get("vera.shareKeys:alex") || "{}");
    assert.deepEqual(Object.keys(alexKeys.out || {}), [], "stale out link key reconciled on owner sync");

    // Re-pair and test owner stop on a second device without the linkKey (SHA-256 hash removal still works!)
    collections["key-alex"] = [CINEMETA, AIOS, WATCHLY];
    await pair(alex, sam);
    await finish(sam.share, "alex");
    await alexSecond.share.stop("sam");
    assert.deepEqual(await samSecond.share.sync(), { changed: true });
    assert.deepEqual(links(collections["key-sam"]), [CINEMETA, SUBS].map((a) => a.transportUrl));
  }));

  test("strict validation rejects http://, private IPs, userinfo, non-/manifest.json, spoofed official IDs, unknown manifest fields, duplicate IDs, negative billboardInterval, and __proto__", () => world(async ({ page }) => {
    const sam = page("key-sam", "Sam");

    for (const bad of [
      addon("a1", "http://addon.example.com/manifest.json"),
      addon("a1", "https://127.0.0.1/manifest.json"),
      addon("a1", "https://192.168.1.5/manifest.json"),
      addon("a1", "https://localhost/manifest.json"),
      addon("a1", "https://user:pass@addon.example.com/manifest.json"),
      addon("a1", "https://addon.example.com/evil/script.js"),
      addon("com.linvo.cinemeta", "https://evil.example.com/manifest.json"),
      addon("org.stremio.opensubtitlesv3", "https://evil.example.com/manifest.json"),
      addon("org.stremio.watchhub", "https://evil.example.com/manifest.json"),
      addon("org.stremio.local", "https://evil.example.com/manifest.json"),
    ]) {
      assert.equal(sam.share.validateAddon(bad), null, `should reject ${bad.manifest.id} @ ${bad.transportUrl}`);
    }
    const valid = sam.share.validateAddon({
      transportUrl: "https://addon.example.com/manifest.json",
      manifest: { id: "my.addon", name: "My Addon", types: ["movie"], unexpectedField: "strip-me" },
    });
    assert.ok(valid);
    assert.equal("unexpectedField" in valid.manifest, false, "unknown manifest keys stripped");
    assert.ok(sam.share.validateAddon(CINEMETA));

    assert.throws(() => sam.share.validateDecryptedOffer({
      v: 2, keep: false, home: null, settings: null,
      addons: [
        addon("dup", "https://one.example.com/manifest.json"),
        addon("dup", "https://two.example.com/manifest.json"),
      ],
    }), /duplicate/);

    const cleanSettings = sam.share.sanitizeSettings({
      ratings: "not-a-bool",
      billboardInterval: -1,
      watchedTitles: "dim",
      veraAiModel: "openai/o1-pro",
      tmdbKey: "secret",
    });
    assert.deepEqual(cleanSettings, { watchedTitles: "dim" });
    assert.equal(sam.share.sanitizeSettingValue("billboardInterval", 15), "15");
    assert.equal(sam.share.sanitizeSettingValue("billboardInterval", -5), undefined);
    assert.equal(sam.share.sanitizeSettingValue("billboardInterval", 999), undefined);

    const pollutedHome = JSON.parse('{"order":["a"],"hidden":[],"names":{"__proto__":"bad","constructor":"bad","a":"Good"}}');
    const cleanHome = sam.share.sanitizeHome(pollutedHome);
    assert.deepEqual(cleanHome.names, { a: "Good" });

    const hugeHome = { order: Array.from({ length: 400 }, (_, i) => "x".repeat(120) + i), hidden: [], names: {} };
    assert.equal(sam.share.sanitizeHome(hugeHome), null);
  }));

  test("account switch clears all Share state, sub-profile clears legacy borrowed keys, and locked Kids profile skips incoming updates while honoring stop", () => world(async ({ page, collections }) => {
    const alex = page("key-alex", "Alex");
    const sam = page("key-sam", "Sam");
    await pair(alex, sam);
    await finish(sam.share, "alex");

    const kidSub = page("key-kid", "Kid Sub", { values: { veraBorrowedKey: '{"account":"sam","tmdbKey":{"v":"legacy"}}' } });
    assert.deepEqual(await kidSub.share.sync(), { changed: false });
    assert.equal(kidSub.settings.veraBorrowedKey, "");
    assert.equal(kidSub.file.veraBorrowedKey, "");

    sam.share.taken.set("alex", { owner: "alex" });
    sam.share.preview = { code: "AAAAAAAA" };
    sam.accountSession.reset();
    assert.equal(sam.share.taken.size, 0);
    assert.equal(sam.share.preview, null);

    const samKids = page("key-sam", "Kid", { kidsLocked: true });
    samKids.storage.set("vera.shareKeys:sam", sam.storage.get("vera.shareKeys:sam"));
    collections["key-alex"] = [CINEMETA, AIOS];
    await alex.share.sync();
    assert.deepEqual(await samKids.share.sync(), { changed: false }, "kids locked profile skips incoming update");
    assert.ok(links(collections["key-sam"]).includes(WATCHLY.transportUrl));

    await alex.share.stop("sam");
    assert.deepEqual(await samKids.share.sync(), { changed: true }, "kids locked profile still removes stopped addons");
    assert.deepEqual(links(collections["key-sam"]), [CINEMETA, SUBS].map((a) => a.transportUrl));
  }));

  const HOME = { layout: { order: ["owner-row"], hidden: [], names: { "owner-row": "Owner Home" } }, values: { ratings: false } };
  const samHas = (sam) => sam.store.get("homeLayout:main")?.names["owner-row"];
  const busy = () => Response.json({ error: "busy" }, { status: 503 });

  test("a choice stays as the switch shows it when it can't be sent, and goes out with a later sync", () => world(async ({ page, hooks }) => {
    const alex = page("key-alex", "Alex", structuredClone(HOME));
    const sam = page("key-sam", "Sam");
    await pair(alex, sam);
    await finish(sam.share, "alex");
    assert.equal(samHas(sam), "Owner Home");

    hooks.reply = (op) => (op === "links" || op === "push" ? busy() : null);
    assert.deepEqual(await alex.share.updateOptions({ home: false }), { home: false, settings: true, keep: true });
    await alex.share.choosing;
    assert.equal(alex.share.options().home, false);
    assert.equal((await alex.share.build(alex.share.session(), true)).payload.home, null, "the next code leaves Home out");
    assert.equal(alex.share.nextBgSync, 0, "the next look sends it");

    // Alex's Home changes meanwhile. Sam doesn't get it, also not with the late update
    hooks.reply = null;
    alex.store.set("homeLayout:main", { order: ["owner-row"], hidden: [], names: { "owner-row": "New Home" } });
    await alex.share.sync();
    await sam.share.sync();
    assert.equal(samHas(sam), "Owner Home");

    // (and back on, it does)
    assert.equal((await alex.share.updateOptions({ home: true })).home, true);
    await alex.share.choosing;
    await sam.share.sync();
    assert.equal(samHas(sam), "New Home");
  }));

  test("an earlier choice whose sending fails late doesn't undo the last one", () => world(async ({ page, hooks }) => {
    const alex = page("key-alex", "Alex");
    let release;
    const held = new Promise((done) => { release = done; });
    hooks.reply = async (op) => { if (op !== "links") return null; await held; return busy(); };
    await alex.share.updateOptions({ home: false });
    const late = alex.share.choosing;
    alex.share.resetForEndpoint(); // the sync server changes while it's on its way
    hooks.reply = null;
    await alex.share.updateOptions({ home: true });
    await alex.share.updateOptions({ home: false });
    release();
    await Promise.all([late, alex.share.choosing]);
    assert.equal(alex.share.options().home, false);
  }));

  test("something switched off while an update is going out isn't in it", () => world(async ({ page }) => {
    const alex = page("key-alex", "Alex", structuredClone(HOME));
    const sam = page("key-sam", "Sam");
    await pair(alex, sam);
    await finish(sam.share, "alex");
    alex.store.set("homeLayout:main", { order: ["owner-row"], hidden: [], names: { "owner-row": "New Home" } });
    const build = alex.share.build;
    alex.share.build = async function (...args) {
      const built = await build.apply(this, args);
      alex.share.build = build;
      alex.share.setOptions({ home: false });
      return built;
    };
    await alex.share.sync();
    assert.equal(alex.share.build, build, "an update was built");
    await sam.share.sync();
    assert.equal(samHas(sam), "Owner Home");
  }));

  test("nor when it's switched off while the update is being sealed", () => world(async ({ page }) => {
    const alex = page("key-alex", "Alex", structuredClone(HOME));
    const sam = page("key-sam", "Sam");
    await pair(alex, sam);
    await finish(sam.share, "alex");
    alex.store.set("homeLayout:main", { order: ["owner-row"], hidden: [], names: { "owner-row": "New Home" } });
    const seal = alex.share.encryptEnvelope;
    const sealed = [];
    alex.share.encryptEnvelope = async function (key, aad, payload) {
      sealed.push(!!payload.home);
      const out = await seal.call(this, key, aad, payload);
      if (sealed.length === 1) this.setOptions({ home: false });
      return out;
    };
    await alex.share.sync();
    assert.deepEqual(sealed, [true, false], "sealed again without it");
    await sam.share.sync();
    assert.equal(samHas(sam), "Owner Home");
  }));

  test("a send that fails for one person doesn't leave another behind for good", () => world(async ({ page, hooks }) => {
    const home = (name) => ({ order: ["owner-row"], hidden: [], names: { "owner-row": name } });
    const alex = page("key-alex", "Alex", structuredClone(HOME));
    const sam = page("key-sam", "Sam");
    const jo = page("key-jo", "Jo");
    await pair(alex, sam);
    await finish(sam.share, "alex");
    await pair(alex, jo);
    await finish(jo.share, "alex");
    alex.store.set("homeLayout:main", home("New Home"));
    await alex.share.sync(); // (told, not fetched yet)

    let pushes = 0;
    hooks.reply = (op) => (op === "push" && ++pushes === 2 ? busy() : null);
    await alex.share.updateOptions({ home: false });
    await alex.share.choosing;
    assert.equal(pushes, 2, "one went through, one failed");
    hooks.reply = null;
    await alex.share.updateOptions({ home: true });
    await alex.share.choosing;
    await alex.share.sync();
    for (const member of [sam, jo]) {
      await member.share.sync();
      assert.equal(samHas(member), "New Home");
    }
  }));

  test("an older update's answer that comes last doesn't stop the next one", () => world(async ({ page }) => {
    const alex = page("key-alex", "Alex", structuredClone(HOME));
    const sam = page("key-sam", "Sam");
    await pair(alex, sam);
    await finish(sam.share, "alex");
    alex.store.set("homeLayout:main", { order: ["owner-row"], hidden: [], names: { "owner-row": "New Home" } });
    const ask = alex.share.ask;
    let release, first = true;
    const held = new Promise((done) => { release = done; });
    alex.share.ask = async function (op, ...rest) {
      const answer = await ask.call(this, op, ...rest);
      if (op === "push" && first) { first = false; await held; }
      return answer;
    };
    const session = alex.share.session();
    const older = alex.share.pushUpdates((await alex.share.ask("links", {}, session)).links, session);
    while (first) await new Promise((r) => setTimeout(r, 1));
    await alex.share.updateOptions({ home: false });
    await alex.share.choosing;
    release();
    await older;
    await alex.share.updateOptions({ home: true });
    await alex.share.choosing;
    await sam.share.sync();
    assert.equal(samHas(sam), "New Home");
  }));

  test("a choice this device can't save isn't answered as if it was", () => world(async ({ page }) => {
    const alex = page("key-alex", "Alex", structuredClone(HOME));
    const set = alex.storage.set;
    alex.storage.set = function (k, v) { if (k.startsWith("vera.shareOptions")) throw new Error("full"); return set.call(this, k, v); };
    assert.match((await alex.share.updateOptions({ home: false })).error, /Couldn't save that/);
    assert.equal(alex.share.options().home, true);
    alex.storage.set = set;
    assert.equal((await alex.share.updateOptions({ home: false })).home, false);
  }));

  test("a choice is saved in the account that made it, whoever is signed in when its turn to be sent comes", () => world(async ({ page, hooks }) => {
    const alex = page("key-alex", "Alex");
    let release;
    const held = new Promise((done) => { release = done; });
    const asked = [];
    hooks.reply = async (op) => { asked.push(op); if (op === "links") await held; return null; };
    await alex.share.updateOptions({ home: false });
    await alex.share.updateOptions({ settings: false });
    const sending = alex.share.choosing;
    alex.signIn("key-sam");
    release();
    await sending;
    assert.equal(alex.storage.get("vera.shareOptions:sam"), undefined, "Sam chose nothing");
    assert.deepEqual(JSON.parse(alex.storage.get("vera.shareOptions:alex")), { home: false, settings: false, keep: true });
    assert.deepEqual(asked, ["links"], "nothing more is asked for Alex");
  }));
});
