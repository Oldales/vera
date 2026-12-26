// vera/sync/session.js (the account session, its reset registry and the Worker transport) and
// vera/core/credentials.js (the one credential list) as the plugin, Share your setup, the vault and the Worker use them.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { CREDENTIAL_KEYS, LOCAL_SECRET_SETTINGS, SHAREABLE_CREDENTIAL_KEYS } from "../../core/credentials.js";
import { ACCOUNT_PHASES, accountDrift, createAccountSession, createWorkerTransport, isAccountDrift } from "../../sync/session.js";
import { createSyncVault } from "../../sync/vault.mjs";
import { withAccountGlobals } from "../repo.mjs";

const read = (rel) => readFileSync(new URL(`../../../${rel}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const plugin = read("dxbi.plugin.js");
const block = (text, rel) => {
  const a = text.indexOf(`/* VERA:BEGIN ${rel} */`);
  const b = text.indexOf(`/* VERA:END ${rel} */`, a);
  assert.ok(a >= 0 && b > a, `${rel} block`);
  return text.slice(a, b);
};

const account = (over = {}) => ({ key: "key-a", id: "acct-a", self: "acct-a", ...over });
function sessionWith(initial = account()) {
  const box = { auth: initial };
  const session = createAccountSession({ readAuth: () => box.auth });
  return { box, session };
}

// --- the reset registry ---

test("account session: reset runs hooks phase by phase, in registration order within a phase", () => {
  const { session } = sessionWith();
  const ran = [];
  const hook = (name) => (ctx) => ran.push(`${name}@${ctx.epoch}`);
  session.onAccountSwitch("persistA", hook("persistA"), { phase: "persist" });
  session.onAccountSwitch("stateA", hook("stateA"));
  session.onAccountSwitch("views", hook("views"), { phase: "views" });
  session.onAccountSwitch("stateB", hook("stateB"), { phase: "state" });
  session.onAccountSwitch("storage", hook("storage"), { phase: "storage" });
  session.onAccountSwitch("settings", hook("settings"), { phase: "settings" });
  assert.deepEqual(ACCOUNT_PHASES, ["storage", "state", "views", "settings", "persist"]);
  assert.deepEqual(session.registered(), ["storage:storage", "state:stateA", "state:stateB", "views:views", "settings:settings", "persist:persistA"]);
  session.reset();
  assert.deepEqual(ran, ["storage@1", "stateA@1", "stateB@1", "views@1", "settings@1", "persistA@1"]);
});

test("account session: one hook that throws doesn't stop the others; the failures are thrown together after", () => {
  const { session } = sessionWith();
  const ran = [];
  session.onAccountSwitch("a", () => ran.push("a"), { phase: "storage" });
  session.onAccountSwitch("broken", () => { throw new Error("cache gone"); });
  session.onAccountSwitch("b", () => ran.push("b"));
  session.onAccountSwitch("alsoBroken", () => { throw new TypeError("nope"); }, { phase: "views" });
  session.onAccountSwitch("c", () => ran.push("c"), { phase: "persist" });
  let thrown;
  try { session.reset(); } catch (e) { thrown = e; }
  assert.ok(thrown instanceof AggregateError, "AggregateError");
  assert.deepEqual(ran, ["a", "b", "c"], "every other hook ran, in order");
  assert.deepEqual(thrown.failures.map((f) => `${f.phase}:${f.name}`), ["state:broken", "views:alsoBroken"]);
  assert.deepEqual(thrown.errors.map((e) => e.message), ["cache gone", "nope"]);
  assert.match(thrown.message, /state:broken \(cache gone\).*views:alsoBroken \(nope\)/);
  assert.equal(session.epoch, 1, "the epoch moved on even though hooks failed");
});

test("account session: registration is checked (unique names, known phases, functions) and can be undone", () => {
  const { session } = sessionWith();
  const off = session.onAccountSwitch("once", () => {});
  assert.throws(() => session.onAccountSwitch("once", () => {}, { phase: "persist" }), /already registered/, "unique across phases");
  assert.throws(() => session.onAccountSwitch("bad", () => {}, { phase: "later" }), RangeError);
  assert.throws(() => session.onAccountSwitch("nofn", null), TypeError);
  assert.throws(() => session.onAccountSwitch("", () => {}), TypeError);
  assert.throws(() => createAccountSession({}), TypeError, "readAuth is required");
  off();
  off(); // (twice is harmless)
  assert.deepEqual(session.registered(), []);
  session.onAccountSwitch("once", () => {}); // (free again)
  assert.deepEqual(session.registered(), ["state:once"]);
});

test("account session: sign-out and switch reach every hook with a frozen context; the epoch only goes up", () => {
  const { session } = sessionWith();
  const seen = [];
  session.onAccountSwitch("watch", (ctx) => seen.push(ctx));
  const a = session.reset();
  const b = session.reset({ signOut: true });
  const c = session.reset({ reason: "accountChanged" });
  const d = session.reset({ signOut: 1, reason: "kicked" });
  assert.deepEqual(seen.map((x) => ({ ...x })), [
    { signOut: false, reason: "switch", epoch: 1 },
    { signOut: true, reason: "signOut", epoch: 2 },
    { signOut: false, reason: "accountChanged", epoch: 3 },
    { signOut: true, reason: "kicked", epoch: 4 },
  ]);
  assert.deepEqual([a, b, c, d], seen, "reset returns the context its hooks got");
  assert.ok(seen.every(Object.isFrozen), "a hook can't change what the next one sees");
  assert.equal(session.epoch, 4);
});

test("account session: a snapshot stays current only for the same account, key and epoch", () => {
  const { box, session } = sessionWith();
  const snap = session.snapshot();
  assert.deepEqual(snap, { ...account(), epoch: 0 });
  assert.equal(session.isCurrent(snap), true);
  assert.equal(session.isCurrent({ ...snap, self: "a-profile" }), true, "another profile of the same account is the same account");
  box.auth = account({ key: "key-a2" });
  assert.equal(session.isCurrent(snap), false, "new session key");
  box.auth = account({ id: "acct-b" });
  assert.equal(session.isCurrent(snap), false, "another account");
  box.auth = account();
  assert.equal(session.isCurrent(snap), true, "back to it, same epoch");
  session.reset();
  assert.equal(session.isCurrent(snap), false, "a switch since, even back to the same account");
  assert.equal(session.isCurrent(session.snapshot()), true);
  box.auth = null;
  assert.equal(session.snapshot(), null, "signed out");
  assert.equal(session.auth(), null);
  assert.equal(session.isCurrent(snap), false);
  assert.equal(session.isCurrent(null), false);
});

// --- the Worker transport ---

function transportWith({ endpoint = "https://vera.example/sync", reply = () => ({ ok: true, status: 200 }), timeout } = {}) {
  const { box, session } = sessionWith();
  const calls = [];
  const env = { endpoint };
  const transport = createWorkerTransport({
    endpoint: () => env.endpoint,
    fetch: async (url, init) => { calls.push({ url, init }); return reply(url, init); },
    session,
    ...(timeout ? { timeout } : {}),
  });
  return { box, session, transport, calls, env };
}

test("worker transport: /sync, /share and /log on the Worker's host, read on every request; headers", () => {
  const { transport, env } = transportWith();
  assert.equal(transport.url(), "https://vera.example/sync");
  assert.equal(transport.url("/share"), "https://vera.example/share");
  assert.equal(transport.url("/log"), "https://vera.example/log");
  env.endpoint = "https://other.example/v2/sync";
  assert.equal(transport.url("/log"), "https://other.example/v2/log", "the endpoint is read when asked");
  env.endpoint = "https://broken.example/api";
  assert.throws(() => transport.url("/share"), /must end in \/sync/);
  env.endpoint = undefined;
  assert.throws(() => transport.url("/share"), /Cloud sync is disabled|must end in \/sync/, "no sync service: a clear error, not a wrong host");
  assert.deepEqual(transport.headers({ key: "k1" }), { "Content-Type": "application/json", Authorization: "Stremio k1" });
  assert.throws(() => createWorkerTransport({ fetch: () => {} }), TypeError);
  assert.throws(() => createWorkerTransport({ endpoint: () => "" }), TypeError);
});

test("worker transport: post sends the body with the account's auth; timeout, signal and keepalive only when given", async () => {
  const timeouts = [];
  const { session, transport, calls } = transportWith({ timeout: (ms) => { timeouts.push(ms); return `t${ms}`; } });
  const s = session.snapshot();
  const r = await transport.post("/share", { session: s, body: "{\"op\":\"pull\"}" });
  assert.deepEqual(r, { ok: true, status: 200 });
  assert.deepEqual(calls[0], {
    url: "https://vera.example/share",
    init: { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Stremio key-a" }, body: "{\"op\":\"pull\"}" },
  });
  await transport.post("/log", { session: s, body: "x", timeoutMs: 15000, keepalive: true });
  assert.equal(calls[1].init.signal, "t15000");
  assert.equal(calls[1].init.keepalive, true);
  const own = new AbortController().signal;
  await transport.post("/sync", { session: s, body: "y", timeoutMs: 9000, signal: own, keepalive: 0 });
  assert.equal(calls[2].init.signal, own, "a caller's own signal wins over timeoutMs");
  assert.equal(calls[2].init.keepalive, false);
  assert.deepEqual(timeouts, [15000]);
});

test("worker transport: no session key, or another account before it starts, never reaches the network", async () => {
  const { box, session, transport, calls } = transportWith();
  await assert.rejects(transport.post("/sync", { session: null, body: "" }), isAccountDrift);
  await assert.rejects(transport.post("/sync", { session: { id: "acct-a" }, body: "" }), isAccountDrift);
  const s = session.snapshot();
  box.auth = account({ id: "acct-b", key: "key-b" });
  await assert.rejects(transport.post("/sync", { session: s, body: "" }), (e) => isAccountDrift(e) && e.message === "Account changed. Try again.");
  await assert.rejects(transport.post("/sync", { session: s, body: "", drift: "Signed out mid-sync." }), (e) => isAccountDrift(e) && e.message === "Signed out mid-sync.");
  assert.equal(calls.length, 0);
  // before: false sends anyway (Share's unlock: the lock is released with the credentials that took it)
  await transport.post("/share", { session: s, body: "", before: false, after: false });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.headers.Authorization, "Stremio key-a", "with the snapshot's key, not the new account's");
});

test("worker transport: an account switch while a request is on its way rejects it with accountDrift", async () => {
  let switchMidFlight = () => {};
  const { session, transport } = transportWith({ reply: () => { switchMidFlight(); return { ok: true, status: 200 }; } });
  const s = session.snapshot();
  switchMidFlight = () => session.reset();
  await assert.rejects(transport.post("/sync", { session: s, body: "" }), isAccountDrift, "same account, new epoch");
  assert.equal(session.epoch, 1);
  // after: false hands the answer back (the log's own receipts decide what it means)
  const s2 = session.snapshot();
  const answered = await transport.post("/log", { session: s2, body: "", after: false });
  assert.equal(answered.status, 200);
  assert.equal(session.epoch, 2);
  // guard: null leaves every check to the caller
  switchMidFlight = () => {};
  const late = await transport.post("/sync", { session: s, body: "", guard: null });
  assert.equal(late.status, 200);
});

test("worker transport: a failed request reports drift if the account changed meanwhile, else the network's own error", async () => {
  let onFetch = () => {};
  const { session, transport } = transportWith({ reply: () => { onFetch(); throw new TypeError("Failed to fetch"); } });
  await assert.rejects(transport.post("/sync", { session: session.snapshot(), body: "" }), /Failed to fetch/);
  onFetch = () => session.reset({ signOut: true });
  await assert.rejects(transport.post("/sync", { session: session.snapshot(), body: "" }), isAccountDrift);
});

test("worker transport: a caller's guard replaces the session check, and may throw its own error", async () => {
  const { session, transport, calls } = transportWith();
  const s = session.snapshot();
  session.reset(); // (the default guard would refuse s now)
  const ok = await transport.post("/sync", { session: s, body: "", guard: () => true });
  assert.equal(ok.status, 200);
  const own = Object.assign(new Error("Your account or profile changed."), { reason: "accountChanged" });
  await assert.rejects(transport.post("/share", { session: s, body: "", guard: () => { throw own; } }), (e) => e === own);
  assert.equal(calls.length, 1);
  assert.equal(isAccountDrift(accountDrift()), true);
  assert.equal(isAccountDrift(Object.assign(new Error("x"), { reason: "accountChanged" })), false, "Share's own error isn't the transport's");
  assert.equal(isAccountDrift(null), false);
});

// --- Share your setup on the session ---

function shareEnv({ reply }) {
  const box = { auth: account() };
  const calls = [];
  const ctx = {
    SYNC_ENDPOINT: "https://vera.example/sync",
    cloudSync: { auth: () => box.auth, claim() {} },
    viewers: { current: () => ({ id: "main" }) },
    sharedSettings: { generation: 3 },
    fetch: async (url, init) => { calls.push({ url, init }); return reply(url, init); },
  };
  withAccountGlobals(ctx, { readAuth: () => box.auth });
  const share = vm.runInNewContext(`${read("vera/sync/share.js")}\nveraShare`, ctx);
  return { box, ctx, share, calls };
}

test("share: a session from before an account switch is refused, even back on the same account and key", async () => {
  const { box, ctx, share } = shareEnv({ reply: () => ({ ok: true, status: 200, json: async () => ({}) }) });
  assert.equal(share.endpoint, "https://vera.example/share");
  assert.equal("KEYS" in share, false, "Share v2 never shares API keys");
  assert.deepEqual([...share.PERSONAL], ["veraAiStreamCheck", "veraAiModel", "veraAiBillboard", "veraAiPosterCheck"]);
  const before = share.session();
  assert.equal(before.epoch, 0);
  share.check(before);
  ctx.accountSession.reset();
  assert.throws(() => share.check(before), (e) => e.reason === "accountChanged");
  share.check(share.session());
  box.auth = null;
  assert.throws(() => share.session(), (e) => e.reason === "signedOut");
});

test("share: an account switch while a /share request is on its way ends it with Share's own accountChanged", async () => {
  let duringFetch = () => {};
  const { ctx, share, calls } = shareEnv({ reply: () => { duringFetch(); return { ok: true, status: 200, json: async () => ({ ok: true }) }; } });
  assert.deepEqual(await share.ask("pull", {}), { ok: true });
  assert.equal(calls[0].url, "https://vera.example/share");
  assert.equal(JSON.parse(calls[0].init.body).op, "pull");
  duringFetch = () => ctx.accountSession.reset();
  await assert.rejects(share.ask("pull", {}), (e) => e.reason === "accountChanged" && /Open Share your setup again/.test(e.message));
  // the lock is still released with the session that took it, after a switch
  const old = { ...share.session(), epoch: 0 };
  duringFetch = () => {};
  assert.deepEqual(await share.ask("unlock", {}, old), { ok: true });
  assert.equal(calls.at(-1).init.headers.Authorization, "Stremio key-a");
});

// --- one credential list everywhere ---

test("credentials: one manifest for the plugin, Share your setup, the vault, the problem log and both Workers", () => {
  assert.deepEqual(CREDENTIAL_KEYS, ["tmdbKey", "mdblistKey", "tvdbKey", "veraOpenRouterKey"]);
  assert.deepEqual(SHAREABLE_CREDENTIAL_KEYS, CREDENTIAL_KEYS.filter((k) => k !== "veraOpenRouterKey"));
  assert.deepEqual(LOCAL_SECRET_SETTINGS, ["veraBorrowedKey"]);
  assert.ok(Object.isFrozen(CREDENTIAL_KEYS) && Object.isFrozen(SHAREABLE_CREDENTIAL_KEYS) && Object.isFrozen(LOCAL_SECRET_SETTINGS));

  // the plugin's copy is the module's
  const inPlugin = vm.runInNewContext(`${block(plugin, "vera/core/credentials.js")}\n({ CREDENTIAL_KEYS, SHAREABLE_CREDENTIAL_KEYS, LOCAL_SECRET_SETTINGS })`, {});
  assert.deepEqual([...inPlugin.CREDENTIAL_KEYS], CREDENTIAL_KEYS);
  assert.deepEqual([...inPlugin.SHAREABLE_CREDENTIAL_KEYS], SHAREABLE_CREDENTIAL_KEYS);
  assert.deepEqual([...inPlugin.LOCAL_SECRET_SETTINGS], LOCAL_SECRET_SETTINGS);

  // the vault encrypts exactly these
  const vault = createSyncVault({ readKey: () => "", saveKey: () => {}, currentAccount: () => "", readRemote: async () => [] });
  assert.deepEqual(vault.fields, CREDENTIAL_KEYS);

  // the Worker: its source names the manifest, the deployed copy has it written in
  const workerSrc = read("vera/sync/worker/common.js");
  assert.match(workerSrc, /^const API_KEYS = __VERA_CREDENTIAL_KEYS__;/m);
  assert.match(workerSrc, /^const SHARE_KEYS = __VERA_SHAREABLE_CREDENTIAL_KEYS__;/m);
  const deployed = read("tools/profile-sync/worker.js");
  const literal = (name) => JSON.parse(deployed.match(new RegExp(`^const ${name} = (\\[[^\\]]*\\]);`, "m"))[1]);
  assert.deepEqual(literal("API_KEYS"), CREDENTIAL_KEYS);
  assert.deepEqual(literal("SHARE_KEYS"), SHAREABLE_CREDENTIAL_KEYS);
  assert.ok(!/__VERA_[A-Z_]+__/.test(deployed), "no marker left unfilled");
  // (progress stays last in the Worker's synced keys: tools/sync-older-service-test.mjs fakes an older Worker by it)
  assert.match(workerSrc, /\|progress\):/);

  // nothing else keeps its own list
  const handLists = /\[\s*"tmdbKey"\s*,\s*"mdblistKey"/;
  for (const rel of [
    "vera/sync/share.js",
    "vera/sync/log-client.js",
    "vera/sync/vault.mjs",
    "vera/sync/worker/common.js",
    "vera/sync/worker/share.js",
    "vera/sync/worker/logs.js",
    "vera/sync/worker/index.js",
  ]) {
    assert.ok(!handLists.test(read(rel)), `${rel} has its own credential list`);
  }
  assert.equal(plugin.match(new RegExp(handLists.source, "g")).length, 1, "only the manifest's block in the plugin");
  assert.ok(plugin.includes("get SECRET() { return new Set(CREDENTIAL_KEYS); }"));
  assert.ok(plugin.includes("for (const k of [...CREDENTIAL_KEYS, ...LOCAL_SECRET_SETTINGS])"));
  assert.ok(read("vera/sync/log-client.js").includes("...CREDENTIAL_KEYS.map(k => settings[k])"));
});

// --- the plugin's wiring ---

// Each accountSession.onAccountSwitch(...) call in the plugin, with its phase (the call's text up to its closing paren)
function pluginRegistrations() {
  const out = [];
  const re = /accountSession\.onAccountSwitch\("([^"]+)"/g;
  for (const m of plugin.matchAll(re)) {
    let depth = 0, i = m.index + "accountSession.onAccountSwitch".length, quote = null;
    for (; i < plugin.length; i++) {
      const ch = plugin[i];
      if (quote) { if (ch === "\\") i++; else if (ch === quote) quote = null; continue; }
      if (ch === "/" && plugin[i + 1] === "/") { i = plugin.indexOf("\n", i); continue; }
      if (ch === '"' || ch === "'" || ch === "`") quote = ch;
      else if (ch === "(") depth++;
      else if (ch === ")" && --depth === 0) break;
    }
    const call = plugin.slice(m.index, i + 1);
    const phase = call.match(/\{ phase: "(\w+)" \}\)$/)?.[1] || "state";
    out.push({ name: m[1], phase, at: m.index });
  }
  return out;
}

test("plugin: every part registers its own reset once, in the phase it needs", () => {
  const regs = pluginRegistrations();
  assert.deepEqual(regs.map((r) => `${r.phase}:${r.name}`), [
    "storage:cloudSync", "state:hero", "state:watchParty", "state:veraLast", "settings:sharedSettings", "persist:store",
    "state:veraStremio", "state:viewerProgress", "views:viewerLibrary", "views:restrict", "state:diary", "state:stats", "state:desktopCatalog", "state:playback", "state:episodes",
    "state:airing", "state:calendarFill", "state:myList", "state:forYou", "state:forYouSignals", "state:homeLayout",
    "state:veraWatch", "state:veraMoodSearch", "state:veraSearch", "state:veraAi", "state:veraShare", "state:veraAboutTvdb", "state:phoneBillboard", "views:desktopDownloads",
  ]);
  assert.equal(new Set(regs.map((r) => r.name)).size, regs.length, "names are unique");
  for (const r of regs) assert.ok(ACCOUNT_PHASES.includes(r.phase), r.name);
  // the session is made before anything registers with it, and the plugin's session.js is the module's
  const made = plugin.indexOf("const accountSession = createAccountSession({ readAuth: () => cloudSync.auth() });");
  assert.ok(made > 0 && made < regs[0].at);
  assert.ok(block(plugin, "vera/sync/session.js").includes("export") === false, "ESM syntax stripped");
  assert.ok(plugin.includes("const workerTransport = createWorkerTransport({ endpoint: () => cloudSync.activeEndpoint(), fetch: workerFetch, session: accountSession });"));
});

test("plugin: switchAccount is the session's reset; the forYou signals and search shares keep their own resets", () => {
  assert.match(plugin, /switchAccount\(opts = \{\}\) \{\n\s+return accountSession\.reset\(opts\);\n\s+\}/);
  assert.ok(plugin.includes('accountSession.onAccountSwitch("forYouSignals", () => forYouSignals.discard());'));
  const search = plugin.slice(plugin.indexOf('accountSession.onAccountSwitch("veraSearch"'), plugin.indexOf('accountSession.onAccountSwitch("veraAi"'));
  assert.ok(search.includes("veraSearch.clearSignalShares()"), "account switches still clear the search signal shares");
  // forYouSignals.start() before the first sync (VERA_TV2.ensure's keydown capture stops a key press going further)
  const start = plugin.indexOf("    forYouSignals.start();");
  assert.ok(start > 0 && start < plugin.indexOf("loading.finally(scheduleSync);", start));
  // no call site runs the resets itself any more
  assert.ok(!/\bswitchAccount\(\)\s*\{/.test(plugin));
});
