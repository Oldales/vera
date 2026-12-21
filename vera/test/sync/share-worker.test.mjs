// Share your setup (REV 123): the sync Worker's /share route, end to end on the real worker.js with Node's SQLite.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { syncEnv } from "../sync-env.mjs";
import { repoRoot } from "../repo.mjs";

const root = process.env.VERA_BUILD || repoRoot;
const USERS = {
  alex: { _id: "alex", email: "alex@example.com" },
  sam: { _id: "sam", email: "sam@gmail.com" },
  jo: { _id: "jo", email: "jo@example.com" },
  kid: { _id: "kid", parent_id: "sam", email: "kid@gmail.com" },
};
const offer = (extra = {}) => ({
  v: 1, keep: true,
  addons: [
    { transportUrl: "https://v3-cinemeta.strem.io/manifest.json", manifest: { id: "com.linvo.cinemeta", name: "Cinemeta", types: ["movie", "series"] }, flags: { official: true, protected: true } },
    { transportUrl: "https://aiostreams.example/SECRETKEY/manifest.json", manifest: { id: "aiostreams-SECRETKEY", name: "AIOStreams", types: ["movie"], logo: "https://example.com/SECRETKEY.png" }, flags: {} },
  ],
  home: { order: ["a", "b"], hidden: ["c"], names: { a: "Films" } },
  settings: { watchedTitles: "dim", ratings: true },
  keys: null,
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
  const ask = async (who, body) => {
    const r = await worker.fetch(new Request("https://sync.example/share", {
      method: "POST", headers: { Authorization: "Stremio " + who, "Content-Type": "application/json" }, body: JSON.stringify(body),
    }), env);
    return { status: r.status, body: await r.json() };
  };
  const make = async (who) => ask(who, { op: "code", rev: (await ask(who, { op: "links" })).body.rev });
  const take = async (who, code, name) => {
    const { body: { owner, rev } } = await ask(who, { op: "peek", code });
    return ask(who, { op: "take", code, name, owner, rev, viewer: "main" });
  };
  const record = async (who, owner, rev, added) => {
    const { since } = (await ask(who, { op: "pull" })).body.from.find(f => f.owner === owner);
    const { body: { token } } = await ask(who, { op: "lock", owner, since, rev });
    for (const op of ["stage", "record"]) {
      assert.equal((await ask(who, { op, owner, since, rev, added, token })).status, 200, op);
    }
    const applied = await ask(who, { op: "applied", owner, since, rev, token });
    assert.equal((await ask(who, { op: "unlock", token })).status, 200);
    return applied;
  };
  try { await fn({ worker, env, ask, make, take, record }); } finally { globalThis.fetch = saved; }
}

describe("Share your setup: the Worker", () => {
  test("a code is made from the owner's setup, peeked without links, taken once, and listed for the owner", () => fixture(async ({ ask, make, take, record }) => {
    assert.equal((await ask("alex", { op: "code" })).status, 409, "no code before the setup is saved");
    const saved = await ask("alex", { op: "offer", offer: offer(), name: "Alex" });
    assert.deepEqual(saved, { status: 200, body: { ok: true, rev: 1, hasKeys: false, shareKeys: false } });
    assert.equal((await ask("alex", { op: "offer", offer: offer(), name: "Alex" })).body.rev, 1, "the same setup keeps its revision");
    const made = await make("alex");
    assert.equal(made.status, 200);
    assert.match(made.body.code, /^[A-HJ-NP-Z2-9]{6}$/);
    const code = made.body.code;
    assert.equal((await ask("alex", { op: "codeState", code })).body.state, "waiting");

    const peek = await ask("sam", { op: "peek", code: code.slice(0, 3) + " " + code.slice(3).toLowerCase() });
    assert.equal(peek.status, 200);
    assert.equal(peek.body.name, "Alex");
    assert.deepEqual(peek.body.addons.map(a => a.name), ["Cinemeta", "AIOStreams"]);
    assert.ok(!JSON.stringify(peek.body).includes("SECRETKEY"), "a peek never shows an addon's link");
    assert.equal(peek.body.home, true);
    assert.equal(peek.body.keys, false);

    assert.equal((await ask("alex", { op: "peek", code })).body.reason, "own");
    const taken = await take("sam", code, "Sam");
    assert.equal(taken.status, 200);
    assert.equal(taken.body.owner, "alex");
    assert.equal(taken.body.offer.addons[1].transportUrl, "https://aiostreams.example/SECRETKEY/manifest.json");
    assert.equal((await take("sam", code, "Sam")).status, 200, "the same account can recover its pending setup after a lost reply");
    assert.equal((await ask("jo", { op: "take", code })).body.reason, "used", "it works once");

    const state = await ask("alex", { op: "codeState", code });
    assert.equal(state.body.state, "used");
    assert.deepEqual({ name: state.body.member.name, email: state.body.member.email }, { name: "Sam", email: "s••••@gmail.com" });
    const links = await ask("alex", { op: "links" });
    assert.equal(links.body.links.length, 1);
    assert.equal(links.body.links[0].id, "sam");
    assert.equal(links.body.links[0].latest, false, "not copied in yet");
    assert.equal((await record("sam", "alex", 1, ["https://aiostreams.example/SECRETKEY/manifest.json"])).status, 200);
    assert.equal((await ask("alex", { op: "links" })).body.links[0].latest, true);
  }));

  test("a wrong code counts as a try, and ten in an hour stop the account trying", () => fixture(async ({ ask }) => {
    for (let i = 0; i < 10; i++) assert.equal((await ask("sam", { op: "peek", code: "AAAAAA" })).body.reason, "wrong");
    assert.equal((await ask("sam", { op: "peek", code: "BBBBBB" })).status, 429);
  }));

  test("an offer superseded by another device does not return that device's revision", () => fixture(async ({ ask, env }) => {
    const prepare = env.DB.prepare.bind(env.DB);
    let resume;
    let wrote;
    const paused = new Promise(resolve => { resume = resolve; });
    const firstWrite = new Promise(resolve => { wrote = resolve; });
    env.DB.prepare = (sql) => {
      const statement = prepare(sql);
      if (!sql.startsWith("INSERT INTO share_offers")) return statement;
      return { bind: (...args) => {
        const bound = statement.bind(...args);
        return { run: async () => {
          const result = await bound.run();
          if (args[1] === "First device") {
            wrote();
            await paused;
          }
          return result;
        } };
      } };
    };
    const first = ask("alex", { op: "offer", offer: offer(), name: "First device" });
    await firstWrite;
    try {
      const second = await ask("alex", { op: "offer", offer: offer({ keys: { tmdbKey: "OTHER" } }), name: "Second device" });
      assert.equal(second.body.rev, 2);
    } finally {
      resume();
    }
    assert.equal((await first).body.reason, "changed");
  }));

  test("a code that ran out says so, and a new code ends the last unused one", () => fixture(async ({ ask, env, make }) => {
    await ask("alex", { op: "offer", offer: offer() });
    const first = (await make("alex")).body.code;
    const second = (await make("alex")).body.code;
    assert.equal((await ask("sam", { op: "peek", code: first })).body.reason, "wrong");
    await env.DB.prepare("UPDATE share_codes SET expires = ? WHERE code = ?").bind(Date.now() - 1, second).run();
    assert.equal((await ask("sam", { op: "take", code: second })).body.reason, "ended");
    assert.equal((await ask("alex", { op: "codeState", code: second })).body.state, "ended");
  }));

  test("keys reach only an opted-in, active member using a credential pull", () => fixture(async ({ ask, make, take, env }) => {
    const keys = { tmdbKey: "private-tmdb-key-" + "x".repeat(250) };
    await ask("alex", { op: "offer", offer: offer({ keep: false }) });
    const oldCode = (await make("alex")).body.code;
    const optIn = await ask("alex", { op: "offerKeys", keyChoice: true, keys });
    assert.equal(optIn.status, 200);
    assert.equal((await ask("jo", { op: "peek", code: oldCode })).body.keys, false);
    assert.equal((await take("jo", oldCode)).body.hasKeys, false);
    const { code } = (await make("alex")).body;
    const taken = await take("sam", code);
    assert.equal(taken.body.hasKeys, true);
    assert.equal(taken.body.offer.keys, null, "old clients must not copy credentials to synced settings");
    assert.doesNotMatch(JSON.stringify(taken.body), /private-tmdb-key/);
    const copies = await env.DB.prepare("SELECT v FROM share_copy").all();
    assert.doesNotMatch(JSON.stringify(copies.results), /private-tmdb-key/);
    for (const summary of [false, true]) {
      const pull = (who, borrowedKeys) => ask(who, { op: "pull", summary, borrowedKeys });
      const link = (await pull("sam", true)).body.from[0];
      assert.deepEqual(link.keys, keys);
      assert.equal(link.offer?.keys ?? null, null);
      assert.doesNotMatch(JSON.stringify((await pull("sam", false)).body), /private-tmdb-key/);
      assert.equal((await pull("sam", false)).body.from[0].hasKeys, true);
      assert.equal((await pull("jo", true)).body.from[0].keys, null, "Jo accepted a setup without keys");
      assert.deepEqual((await pull("alex", true)).body.from, []);
    }
    assert.doesNotMatch(JSON.stringify((await ask("alex", { op: "links" })).body), /private-tmdb-key/);
    assert.equal((await ask("alex", { op: "offerKeys", keyChoice: "false" })).status, 400);
    assert.equal((await ask("alex", { op: "links" })).body.shareKeys, true);
    await ask("alex", { op: "offer", offer: offer({ keep: false }) });
    assert.deepEqual((await ask("sam", { op: "pull", summary: true, borrowedKeys: true })).body.from[0].keys, keys);
    await ask("alex", { op: "offerKeys", keyChoice: false });
    assert.equal((await ask("sam", { op: "pull", summary: true, borrowedKeys: true })).body.from[0].keys, null);
    assert.equal((await ask("sam", { op: "pull" })).body.from[0].offer.keys, null);
    assert.equal((await take("sam", code)).body.offer.keys, null, "a retry cannot get the revoked key");
    await ask("alex", { op: "offer", offer: offer({ keys, keep: false }), shareKeys: true, publisher: crypto.randomUUID() });
    assert.equal((await ask("alex", { op: "links" })).body.shareKeys, false);
    assert.equal((await ask("sam", { op: "pull", borrowedKeys: true })).body.from[0].keys, null);
    await ask("alex", { op: "offerKeys", keyChoice: true, keys });
    await ask("alex", { op: "stop", member: "sam" });
    for (const summary of [false, true]) {
      const { from: [link] } = (await ask("sam", { op: "pull", summary, borrowedKeys: true })).body;
      assert.equal(link.stopped, true);
      assert.equal("keys" in link, false);
      assert.equal("offer" in link, false);
    }
  }));

  test("pull gives a kept member the owner's newer setup, and a stopped one is told to take the addons off", () => fixture(async ({ ask, make, take, record }) => {
    await ask("alex", { op: "offer", offer: offer(), name: "Alex" });
    const code = (await make("alex")).body.code;
    await take("sam", code, "Sam");
    let pulled = await ask("sam", { op: "pull" });
    assert.equal("offer" in pulled.body.from[0], true, "taken but not copied in yet: it comes again");
    await record("sam", "alex", 1, ["https://aiostreams.example/SECRETKEY/manifest.json"]);
    pulled = await ask("sam", { op: "pull" });
    assert.deepEqual(pulled.body.from.map(f => [f.owner, f.rev, f.stopped, "offer" in f]), [["alex", 1, false, false]]);

    await ask("alex", { op: "offer", offer: offer({ settings: { ratings: false, veraAiStreamCheck: true } }), name: "Alex" });
    let links = await ask("alex", { op: "links" });
    assert.equal(links.body.links[0].latest, false, "Sam doesn't have the change yet");
    pulled = await ask("sam", { op: "pull" });
    assert.equal(pulled.body.from[0].rev, 2);
    assert.deepEqual(pulled.body.from[0].offer.settings, { ratings: false }, "the owner's AI stream check opt-in is never handed on");
    await record("sam", "alex", 2, ["https://aiostreams.example/SECRETKEY/manifest.json"]);
    links = await ask("alex", { op: "links" });
    assert.equal(links.body.links[0].latest, true);

    await ask("alex", { op: "keep", member: "sam", keep: false });
    await ask("alex", { op: "offer", offer: offer({ settings: { ratings: true } }), name: "Alex" });
    pulled = await ask("sam", { op: "pull" });
    assert.equal("offer" in pulled.body.from[0], false, "not kept up to date: no newer setup");

    await ask("alex", { op: "stop", member: "sam" });
    assert.deepEqual((await ask("alex", { op: "links" })).body.links, []);
    pulled = await ask("sam", { op: "pull" });
    assert.equal(pulled.body.from[0].stopped, true);
    assert.deepEqual(pulled.body.from[0].added, ["https://aiostreams.example/SECRETKEY/manifest.json"], "what to take off");
    const { since } = pulled.body.from[0];
    const { body: { token } } = await ask("sam", { op: "lock", owner: "alex", since, stopped: true });
    assert.equal((await ask("sam", { op: "leave", owner: "alex", since, token })).status, 200);
    assert.deepEqual((await ask("sam", { op: "pull" })).body.from, []);
  }));

  test("a known borrowed key in a member's own settings cannot be offered again", () => fixture(async ({ ask, make, take }) => {
    const tmdbKey = "legacy-borrowed-tmdb";
    await ask("alex", { op: "offer", offer: offer(), keyChoice: true, keys: { tmdbKey } });
    await take("sam", (await make("alex")).body.code);
    await ask("sam", { op: "offer", offer: offer(), keyChoice: true, keys: { tmdbKey, tvdbKey: "sam-own-key" } });
    await take("jo", (await make("sam")).body.code);
    assert.deepEqual((await ask("jo", { op: "pull", borrowedKeys: true })).body.from[0].keys, { tvdbKey: "sam-own-key" });
  }));

  test("pre-upgrade codes and links without a grant still give the setup alone", () => fixture(async ({ ask, make, take, env }) => {
    const keys = { tmdbKey: "legacy-owner-key" };
    await ask("alex", { op: "offer", keyChoice: true, keys, offer: offer() });
    const sam = await take("sam", (await make("alex")).body.code);
    const joCode = (await make("alex")).body.code;
    await env.DB.prepare("DELETE FROM share_key_codes").run(); // table is empty just after schema installation
    assert.equal((await ask("jo", { op: "peek", code: joCode })).body.keys, false);
    assert.equal((await take("jo", joCode)).body.hasKeys, false);
    const pull = who => ask(who, { op: "pull", borrowedKeys: true });
    assert.deepEqual((await pull("sam")).body.from[0].keys, keys, "an existing accepted grant remains valid");
    assert.equal((await pull("jo")).body.from[0].keys, null);
    assert.deepEqual((await pull("jo")).body.from[0].offer.home, offer().home);
    await env.DB.prepare("DELETE FROM share_key_grants WHERE member = 'sam'").run();
    assert.equal((await pull("sam")).body.from[0].keys, null);
    assert.equal((await pull("sam")).body.from[0].rev, sam.body.rev);
  }));

  test("revocation leaves setup current and stale devices cannot put a rotated key back", () => fixture(async ({ ask, make, take, record }) => {
    const first = Date.now() - 1;
    await ask("alex", { op: "offer", keyChoice: true, keys: { tmdbKey: "old" }, versions: { tmdbKey: first }, offer: offer() });
    const accepted = await take("sam", (await make("alex")).body.code);
    const { rev } = accepted.body;
    assert.equal((await record("sam", "alex", rev, [])).status, 200);
    const code = (await make("alex")).body.code;
    const preview = (await ask("jo", { op: "peek", code })).body;
    const refresh = (value, at, keyChoice) => ask("alex", {
      op: "offerKeys", keys: { tmdbKey: value }, versions: { tmdbKey: at }, keyChoice,
    });
    const pull = async () => (await ask("sam", { op: "pull", borrowedKeys: true })).body.from[0];
    assert.equal((await refresh("rotated", first + 1)).status, 200);
    assert.deepEqual((await pull()).keys, { tmdbKey: "rotated" });
    assert.equal((await refresh("", first, false)).status, 200);
    assert.equal((await ask("alex", { op: "code", rev, hasKeys: true })).status, 409);
    const stalePreview = await ask("jo", { op: "take", code, owner: "alex", rev: preview.rev, hasKeys: preview.keys, viewer: "main" });
    assert.equal(stalePreview.body.reason, "changed");
    assert.equal((await refresh("old", first, true)).status, 200);
    assert.equal((await pull()).keys, null);
    assert.equal((await refresh("rotated", first + 1)).status, 200);
    assert.deepEqual((await pull()).keys, { tmdbKey: "rotated" });
    assert.equal((await refresh("", first + 2)).status, 200);
    const link = await pull();
    assert.equal(link.keys, null);
    assert.equal(link.rev, rev);
    assert.equal(link.offer, undefined);
    assert.equal((await ask("alex", { op: "links" })).body.links[0].latest, true);
  }));

  test("a rotated or stopped legacy loan is still blocked, even in an existing outgoing offer", () => fixture(async ({ ask, make, take, env }) => {
    const tmdbKey = "legacy-loan";
    const tvdbKey = "sam-own";
    await ask("alex", { op: "offer", keyChoice: true, keys: { tmdbKey }, offer: offer() });
    const received = await take("sam", (await make("alex")).body.code);
    await ask("sam", { op: "offer", keyChoice: true, keys: { tvdbKey }, offer: offer() });
    await take("jo", (await make("sam")).body.code);
    // Simulate a key passed on by the old release before the new Worker sees the record.
    await env.DB.prepare("UPDATE share_offers SET v = json_set(v, '$.keys.tmdbKey', ?) WHERE owner = 'sam'").bind(tmdbKey).run();
    const pull = async () => (await ask("jo", { op: "pull", borrowedKeys: true })).body.from[0].keys;
    assert.deepEqual(await pull(), { tvdbKey });
    assert.equal((await ask("alex", { op: "offerKeys", keys: { tmdbKey: "new" }, versions: { tmdbKey: Date.now() } })).status, 200);
    await ask("alex", { op: "stop", member: "sam" });
    const { body: { token } } = await ask("sam", { op: "lock", owner: "alex", since: received.body.since, stopped: true });
    assert.equal((await ask("sam", { op: "leave", owner: "alex", since: received.body.since, token })).status, 200);
    assert.deepEqual(await pull(), { tvdbKey }, "the original key stays blocked after its incoming link disappears");
    assert.equal((await ask("sam", { op: "offerKeys", keys: { tmdbKey }, versions: { tmdbKey: Date.now() } })).status, 200);
    const { results: [{ v }] } = await env.DB.prepare("SELECT v FROM share_offers WHERE owner = 'sam'").all();
    assert.deepEqual(JSON.parse(v).keys, { tvdbKey });
  }));

  test("concurrent refreshes preserve revisions from different owner devices", () => fixture(async ({ ask, env, make, take }) => {
    await ask("alex", { op: "offer", keyChoice: true, keys: { tmdbKey: "first" }, offer: offer() });
    await take("sam", (await make("alex")).body.code);
    const prepare = env.DB.prepare.bind(env.DB);
    let resume;
    let pending;
    const paused = new Promise(resolve => { resume = resolve; });
    const ready = new Promise(resolve => { pending = resolve; });
    env.DB.prepare = sql => {
      const statement = prepare(sql);
      if (!sql.startsWith("UPDATE share_offers SET v = ?, at = ?")) return statement;
      return { bind: (...args) => {
        const bound = statement.bind(...args);
        return { run: async () => {
          if (pending && JSON.parse(args[0]).keys.tvdbKey === "other-device") {
            pending();
            pending = null;
            await paused;
          }
          return bound.run();
        } };
      } };
    };
    const at = Date.now();
    const refreshing = ask("alex", { op: "offerKeys", keys: { tvdbKey: "other-device" }, versions: { tvdbKey: at } });
    await ready;
    try {
      assert.equal((await ask("alex", { op: "offerKeys", keys: { tmdbKey: "latest" }, versions: { tmdbKey: at } })).status, 200);
    } finally {
      resume();
    }
    assert.equal((await refreshing).status, 200);
    assert.deepEqual((await ask("sam", { op: "pull", borrowedKeys: true })).body.from[0].keys, { tmdbKey: "latest", tvdbKey: "other-device" });
  }));

  test("a Premium profile shares as its main account", () => fixture(async ({ ask, make, take }) => {
    await ask("alex", { op: "offer", offer: offer() });
    const code = (await make("alex")).body.code;
    assert.equal((await take("kid", code)).status, 200);
    assert.equal((await ask("sam", { op: "pull" })).body.from[0].owner, "alex");
  }));

  test("a setup that isn't one is refused, and the OpenRouter key is never kept", () => fixture(async ({ ask }) => {
    assert.equal((await ask("alex", { op: "offer", offer: offer({ addons: [] }) })).status, 400);
    assert.equal((await ask("alex", { op: "offer", offer: offer({ keys: { veraOpenRouterKey: "sk-or-1" } }) })).status, 400);
    assert.equal((await ask("alex", { op: "offer", offer: offer({ settings: { tmdbKey: "x" } }) })).status, 400);
    assert.equal((await ask("alex", { op: "offer", offer: offer({ settings: { notASetting: 1 } }) })).status, 400);
    assert.equal((await ask("alex", { op: "offer", offer: offer({ keys: { tmdbKey: "abc" } }) })).status, 200);
  }));

  test("the hourly cleanup drops a setup nobody gets, and keeps one a member still gets", () => fixture(async ({ ask, worker, env, make, take }) => {
    await ask("alex", { op: "offer", offer: offer() });
    await ask("jo", { op: "offer", offer: offer() });
    const code = (await make("jo")).body.code;
    await take("sam", code);
    await worker.scheduled({ scheduledTime: Date.now() + 20 * 60000 }, env);
    const owners = (await env.DB.prepare("SELECT owner FROM share_offers ORDER BY owner").all()).results.map(r => r.owner);
    assert.deepEqual(owners, ["jo"]);
  }));

  test("cleanup keeps the owner's choice while erasing an unused offer and its credentials", () => fixture(async ({ ask, worker, env, make, take }) => {
    const keys = { tmdbKey: "owner-key" };
    await ask("alex", { op: "offer", offer: offer(), keyChoice: true, keys });
    await worker.scheduled({ scheduledTime: Date.now() + 20 * 60000 }, env);
    assert.equal((await ask("alex", { op: "links" })).body.shareKeys, true);
    const storedOffer = async () => JSON.parse((await env.DB.prepare("SELECT v FROM share_offers WHERE owner = 'alex'").all()).results[0].v);
    assert.deepEqual(await storedOffer(), { shareKeys: true });
    assert.equal((await make("alex")).status, 409, "there is no setup to send yet");
    await ask("alex", { op: "offerKeys", keys, versions: { tmdbKey: Date.now() } });
    assert.deepEqual(await storedOffer(), { shareKeys: true });
    await ask("alex", { op: "offer", offer: offer(), keys, versions: { tmdbKey: Date.now() } });
    const { body: { code } } = await make("alex");
    assert.equal((await take("sam", code)).body.hasKeys, true);
  }));

  test("a redeemed invitation can't restart a stopped share, even before the code expires", () => fixture(async ({ ask, make, take }) => {
    await ask("alex", { op: "offer", offer: offer() });
    const code = (await make("alex")).body.code;
    assert.equal((await take("sam", code)).status, 200);
    await ask("alex", { op: "stop", member: "sam" });
    assert.equal((await ask("sam", { op: "take", code, owner: "alex", rev: 1 })).status, 410);
    assert.deepEqual((await ask("alex", { op: "links" })).body.links, []);
  }));

  test("only the owner can cancel an unused code and cancellation reports a completed redemption", () => fixture(async ({ ask, make, take }) => {
    await ask("alex", { op: "offer", offer: offer() });
    const code = (await make("alex")).body.code;
    await ask("jo", { op: "cancel", code });
    assert.equal((await ask("alex", { op: "codeState", code })).body.state, "waiting");
    assert.equal((await ask("alex", { op: "cancel", code })).body.ok, true);
    assert.equal((await ask("sam", { op: "peek", code })).status, 404);

    const next = (await make("alex")).body.code;
    assert.equal((await take("sam", next)).status, 200);
    assert.equal((await ask("alex", { op: "cancel", code: next })).body.reason, "used");
  }));

  test("a changed offer needs a new preview and an accepted one-time copy keeps its exact revision", () => fixture(async ({ ask, make, take, record }) => {
    await ask("alex", { op: "offer", offer: offer({ keep: false }) });
    const code = (await make("alex")).body.code;
    const { body: { owner, rev } } = await ask("sam", { op: "peek", code });
    await ask("alex", { op: "offer", offer: offer({ keep: false, settings: null }) });
    assert.equal((await ask("sam", { op: "take", code, owner, rev, viewer: "main" })).body.reason, "changed");
    assert.equal((await take("sam", code)).body.rev, 2);
    await ask("alex", { op: "offer", offer: offer({ keys: { tmdbKey: "NEWKEY" } }) });
    const pulled = (await ask("sam", { op: "pull" })).body.from[0];
    assert.equal(pulled.rev, 2);
    assert.equal(pulled.offer.keys, null);
    assert.equal((await ask("sam", { op: "applied", owner, since: pulled.since, rev: 2 })).status, 409);
    await record("sam", "alex", 2, []);
    assert.equal((await ask("sam", { op: "pull" })).body.from[0].offer, undefined);
  }));

  test("cleanup keeps revocation records until the member removes the addons", () => fixture(async ({ ask, make, take, record, worker, env }) => {
    await ask("alex", { op: "offer", offer: offer() });
    await take("sam", (await make("alex")).body.code);
    const added = ["https://aiostreams.example/SECRETKEY/manifest.json"];
    await record("sam", "alex", 1, added);
    await ask("alex", { op: "stop", member: "sam" });
    await worker.scheduled({ scheduledTime: Date.now() + 61 * 86400000 }, env);
    assert.deepEqual((await ask("sam", { op: "pull" })).body.from[0].added, added);
  }));

  test("Gate 2 H3: code returns 409 staleKeys on hasKeys mismatch or concurrent revocation instead of 503", () => fixture(async ({ ask, env }) => {
    const offered = await ask("alex", { op: "offer", offer: offer(), keyChoice: true, keys: { tmdbKey: "TMDB1" } });
    assert.equal(offered.status, 200);
    assert.equal(offered.body.hasKeys, true);
    assert.equal(offered.body.shareKeys, true);

    // Direct mismatch before insert
    const mismatch = await ask("alex", { op: "code", rev: offered.body.rev, hasKeys: false });
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.body.reason, "staleKeys");

    // Simulate revocation landing between SELECT offer and batch INSERT
    const origBatch = env.DB.batch.bind(env.DB);
    let intercepted = false;
    env.DB.batch = async (stmts) => {
      if (!intercepted) {
        intercepted = true;
        await ask("alex", { op: "keysOff" });
      }
      return origBatch(stmts);
    };
    const raced = await ask("alex", { op: "code", rev: offered.body.rev, hasKeys: true });
    assert.equal(raced.status, 409);
    assert.equal(raced.body.reason, "staleKeys");
  }));
});

describe("the /share offer's refusal says why (L11)", () => {
  test("a setting the Worker doesn't share is unknown-setting; anything else wrong with the setup is invalid-offer", () => fixture(async ({ ask }) => {
    const refused = (extra) => ask("alex", { op: "offer", offer: offer(extra) });
    const unknown = await refused({ settings: { watchedTitles: "dim", veraSomethingNewer: true } });
    assert.equal(unknown.status, 400);
    assert.deepEqual(unknown.body, { error: "That setup can't be shared.", reason: "unknown-setting" });
    for (const [extra, why] of [
      [{ addons: [] }, "no addons"],
      [{ addons: [{ transportUrl: "ftp://x/manifest.json", manifest: { id: "x" } }] }, "an addon that isn't one"],
      [{ settings: { watchedTitles: { nested: true } } }, "a known setting with a value it can't share"],
      [{ settings: { tmdbKey: "abc" } }, "an API key among the settings"],
      [{ home: { order: "a" } }, "a Home layout that isn't one"],
      [{ keep: "yes" }, "no keep choice"],
    ]) {
      const r = await refused(extra);
      assert.equal(r.status, 400, why);
      assert.deepEqual(r.body, { error: "That setup can't be shared.", reason: "invalid-offer" }, why);
    }
    assert.equal((await refused({})).status, 200, "the setup itself is shared");
  }));
});
