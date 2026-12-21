// Share your setup (REV 123): vera/sync/share.js (the page's side) for an owner and a member, against the real Worker and
// a fake Stremio: the member's own addons stay after the owner's, the owner's changes come in when kept up to date,
// and Stop sharing takes only the addons the share added.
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
const CINEMETA = addon("cinemeta", "https://v3-cinemeta.strem.io/manifest.json", { flags: { official: true, protected: true } });
const AIOS = addon("aiostreams", "https://aio.example/ALEXKEY/manifest.json");
const WATCHLY = addon("watchly", "https://watchly.example/manifest.json");
const SUBS = addon("opensubtitles", "https://subs.example/manifest.json");

async function world(fn) {
  const { default: worker } = await import(pathToFileURL(resolve(root, "tools/profile-sync/worker.js")));
  const { d1 } = await import(pathToFileURL(resolve(root, "tools/profile-sync/d1-sqlite.mjs")));
  const env = syncEnv(d1());
  const users = {
    "key-alex": { _id: "alex", email: "alex@example.com" },
    "key-sam": { _id: "sam", email: "sam@gmail.com" },
    "key-jo": { _id: "jo", email: "jo@example.com" },
  };
  const collections = { "key-alex": [CINEMETA, AIOS, WATCHLY], "key-sam": [CINEMETA, SUBS], "key-jo": [CINEMETA] };
  const sets = [];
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
      const result = await worker.fetch(new Request(url, { ...init, method: "POST" }), env);
      if (hooks.reply) await hooks.reply(body.op, result, body);
      return result;
    }
    throw new Error("unexpected fetch " + url);
  };
  // one phone's page: the globals vera/sync/share.js uses, faked
  function page(key, name, { layout = null, values = {}, viewer = "main" } = {}) {
    const storage = new Map();
    const signIn = (next) => {
      key = next;
      storage.set("profile", JSON.stringify({ auth: { key, user: users[key] } }));
    };
    signIn(key);
    const localStorage = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) };
    const data = new Map();
    const store = { get: (k, d) => (data.has(k) ? data.get(k) : d), set: (k, v) => data.set(k, v) };
    const settings = { ratings: true, watchedTitles: "show", tmdbKey: "", mdblistKey: "", tvdbKey: "", veraOpenRouterKey: "sk-or", veraBorrowedKey: "", ...values };
    const applied = [];
    const file = { ...settings };
    const sharedSettings = { keys: () => ["ratings", "watchedTitles", "tmdbKey", "mdblistKey", "tvdbKey", "veraOpenRouterKey"], apply: () => applied.push(store.get("settings")) };
    const homeLayout = {
      data: () => ({ order: [], hidden: [], names: {}, ...(store.get("homeLayout:" + viewer, null) || {}) }),
      save: (d, target = viewer) => store.set("homeLayout:" + target, { ...d, vera42: true }),
    };
    if (layout) store.set("homeLayout:" + viewer, layout);
    const dispatched = [];
    const globals = {
      SYNC_ENDPOINT: "https://vera-sync.example/sync",
      cloudSync: { auth: () => ({ key, id: users[key]._id }) },
      viewers: { current: () => ({ id: viewer, name }) },
      store, settings, sharedSettings, homeLayout, localStorage,
      API: { saveSetting: async (key, value) => { file[key] = value; } },
      persistSettings() {},
      core: () => ({ dispatch: (a) => dispatched.push(a) }),
      fetch: (url, init) => globalThis.fetch(url, init),
    };
    // (the credential manifest, the page's account session and its Worker transport, as the plugin wires them)
    withAccountGlobals(globals, { readAuth: () => globals.cloudSync.auth() });
    const share = new Function(...Object.keys(globals), SOURCE + "\nreturn veraShare;")(...Object.values(globals));
    const editKey = (name, value, at = Date.now()) => {
      settings[name] = value;
      store.set("settings", { ...store.get("settings", {}), [name]: { v: value, at } });
    };
    return { share, store, settings, applied, dispatched, signIn, file, editKey };
  }
  try { await fn({ page, collections, sets, env, hooks }); } finally { globalThis.fetch = saved; }
}

const links = (list) => list.map((a) => a.transportUrl);
async function accept(share, code) {
  const peek = await share.peek(code);
  assert.equal(peek.error, undefined, JSON.stringify(peek));
  const result = await share.take(code);
  assert.equal(result.error, undefined, JSON.stringify(result));
  return result;
}
async function finish(share, owner) {
  for (const step of ["addons", "home", "settings", "done"]) {
    assert.deepEqual(await share.step(owner, step), { ok: true }, step);
  }
}

describe("Share your setup: the page", () => {
  test("the public plugin settings expose live ordinary settings without the borrowed record", () => {
    const source = readFileSync(resolve(root, "dxbi.plugin.js"), "utf8");
    const start = source.indexOf("  const publicSettings =");
    const end = source.indexOf("  const api = {", start);
    assert.ok(start > 0 && end > start);
    const settings = { enhance: "off", veraBorrowedKey: "private-key" };
    const expose = new Function("settings", source.slice(start, end) + "\nreturn publicSettings;");
    const publicSettings = expose(settings);
    assert.deepEqual(Object.keys(publicSettings), ["enhance"]);
    assert.equal(publicSettings.veraBorrowedKey, undefined);
    publicSettings.enhance = "on";
    assert.equal(settings.enhance, "on");
  });

  test("Windows settings receive only the owner name for the signed-in account", () => {
    const source = readFileSync(resolve(repoRoot, "app/src/preload/api/settings.ts"), "utf8");
    const helper = source.slice(source.indexOf("export const shareableKeyNames"), source.indexOf("function isValidPluginSchema"));
    const owners = new Function(stripTypeScriptTypes(helper).replaceAll("export ", "") + "\nreturn sharedKeyOwners;")();
    const profile = id => JSON.stringify({ auth: { user: { _id: "child", parent_id: id } } });
    const saved = JSON.stringify({ account: "sam", tmdbKey: { from: "Alex", v: "private-key" } });
    assert.equal(JSON.stringify(owners(saved, profile("sam"))), '{"tmdbKey":"Alex"}');
    assert.equal(JSON.stringify(owners(saved, profile("jo"))), "{}");
    assert.equal(JSON.stringify(owners(saved, null)), "{}");
  });

  test("borrowed keys follow current offers on every device, without replacing or re-sharing an own key", () => world(async ({ page, hooks }) => {
    const alex = page("key-alex", "Alex", { values: { tmdbKey: "first-key" } });
    const otherOwnerDevice = page("key-alex", "Alex", { values: { tmdbKey: "stale-key" } });
    const sam = page("key-sam", "Sam");
    const tablet = page("key-sam", "Sam", { values: { tmdbKey: "own-key" } });
    assert.equal((await alex.share.updateOptions({ keys: true, keep: false })).keys, true);
    const { code } = await alex.share.makeCode();
    const taken = await accept(sam.share, code);
    await finish(sam.share, taken.owner);
    await otherOwnerDevice.share.sync();
    await tablet.share.syncKeys();
    assert.equal(JSON.parse(tablet.file.veraBorrowedKey).tmdbKey.v, "first-key");
    const other = { owner: "jo", name: "Jo", since: 2, keys: { tmdbKey: "later-key", tvdbKey: "extra-key" } };
    const early = { owner: "alex", name: "Alex", since: 1, keys: { tmdbKey: "first-key" } };
    assert.deepEqual(sam.share.keyEntries([other, early]), {
      tmdbKey: { v: "first-key", from: "Alex", owner: "alex" },
      tvdbKey: { v: "extra-key", from: "Jo", owner: "jo" },
    });

    sam.share.setOptions({ keys: true });
    const state = await sam.share.state();
    assert.equal(state.hasKeys, false);
    assert.equal(state.hasBorrowedKeys, true);
    assert.equal((await sam.share.build(sam.share.session())).keys, null);

    assert.equal((await otherOwnerDevice.share.makeCode()).error, undefined);
    assert.equal((await otherOwnerDevice.share.state()).options.keys, true);
    hooks.read = key => { if (key === "key-alex") throw new Error("Stremio unavailable"); };
    otherOwnerDevice.editKey("tmdbKey", "changed-key");
    await otherOwnerDevice.share.refreshOfferedKeys();
    delete hooks.read;
    await alex.share.refreshOfferedKeys();
    await sam.share.sync();
    await tablet.share.sync();
    assert.equal(JSON.parse(tablet.file.veraBorrowedKey).tmdbKey.v, "changed-key");
    assert.equal(JSON.parse(sam.file.veraBorrowedKey).tmdbKey.v, "changed-key");

    hooks.read = key => { if (key === "key-alex") throw new Error("Stremio unavailable"); };
    assert.deepEqual(await alex.share.updateOptions({ keys: false }), { home: true, settings: true, keys: false, keep: false });
    delete hooks.read;
    otherOwnerDevice.share.setOptions({ keys: true });
    const { code: offCode } = await otherOwnerDevice.share.makeCode();
    assert.equal((await page("key-jo", "Jo").share.peek(offCode)).keys, false);
    assert.equal((await otherOwnerDevice.share.state()).options.keys, false);
    await sam.share.sync();
    assert.equal(sam.file.veraBorrowedKey, "");
    await otherOwnerDevice.share.updateOptions({ keys: true });
    await sam.share.sync();
    assert.equal(JSON.parse(sam.file.veraBorrowedKey).tmdbKey.v, "changed-key");

    assert.equal((await alex.share.ask("stop", { member: "sam" })).ok, true);
    await tablet.share.sync();
    assert.equal(tablet.file.veraBorrowedKey, "");
    assert.equal(tablet.settings.tmdbKey, "own-key");
    await sam.share.sync();
    assert.equal(sam.file.veraBorrowedKey, "");
  }));

  test("a code waits for the key choice and stops if the server could not save it", () => world(async ({ page, env, hooks }) => {
    const alex = page("key-alex", "Alex", { values: { tmdbKey: "first-key" } });
    const pauseChoice = fail => {
      let reached, resume;
      const started = new Promise(resolve => { reached = resolve; });
      const wait = new Promise(resolve => { resume = resolve; });
      hooks.reply = async op => {
        if (op !== "links") return;
        delete hooks.reply;
        reached();
        await wait;
        if (fail) throw new Error("Vera could not save the choice");
      };
      return { started, resume };
    };
    const first = pauseChoice(false);
    const consent = alex.share.updateOptions({ keys: true });
    await first.started;
    const making = alex.share.makeCode();
    assert.deepEqual((await env.DB.prepare("SELECT code FROM share_codes").all()).results, []);
    first.resume();
    assert.equal((await consent).keys, true);
    const { code } = await making;
    assert.equal((await page("key-sam", "Sam").share.peek(code)).keys, true);
    const second = pauseChoice(true);
    const revoke = alex.share.updateOptions({ keys: false });
    await second.started;
    const blocked = alex.share.makeCode();
    second.resume();
    assert.match((await revoke).error, /could not save/);
    assert.match((await blocked).error, /could not save/);
    assert.deepEqual((await env.DB.prepare("SELECT code FROM share_codes").all()).results.map(row => row.code), [code]);
  }));

  test("a credential rotation never replays Home and settings or writes addons", () => world(async ({ page, sets }) => {
    const alex = page("key-alex", "Alex", { layout: { order: ["owner-row"] }, values: { tmdbKey: "first-key", ratings: false } });
    const sam = page("key-sam", "Sam");
    await alex.share.updateOptions({ keys: true });
    await accept(sam.share, (await alex.share.makeCode()).code);
    await finish(sam.share, "alex");
    const writes = sets.length;
    sam.store.set("homeLayout:main", { order: ["member-row"] });
    sam.store.set("settings", { ratings: { v: true, at: Date.now() } });
    alex.editKey("tmdbKey", "new-key");
    await alex.share.refreshOfferedKeys();
    assert.deepEqual(await sam.share.sync(), { changed: true });
    assert.equal(JSON.parse(sam.file.veraBorrowedKey).tmdbKey.v, "new-key");
    assert.deepEqual(sam.store.get("homeLayout:main").order, ["member-row"]);
    assert.equal(sam.store.get("settings").ratings.v, true);
    assert.equal(sets.length, writes);
  }));

  test("a later pull still clears keys when an older response is delayed", () => world(async ({ page, hooks }) => {
    const alex = page("key-alex", "Alex", { values: { tmdbKey: "first-key" } });
    const sam = page("key-sam", "Sam");
    assert.equal((await alex.share.updateOptions({ keys: true })).keys, true);
    const { code } = await alex.share.makeCode();
    await accept(sam.share, code);
    await finish(sam.share, "alex");

    let seen, release, linksRead, requests = 0;
    const oldResponseReady = new Promise(resolve => { seen = resolve; });
    const holdOldResponse = new Promise(resolve => { release = resolve; });
    const newerSyncStarted = new Promise(resolve => { linksRead = resolve; });
    hooks.reply = async (op, _result, body) => {
      if (op === "links") linksRead();
      if (op === "pull" && body.borrowedKeys && ++requests === 1) {
        seen();
        await holdOldResponse;
      }
    };
    const older = sam.share.syncKeys();
    await oldResponseReady;
    await alex.share.ask("stop", { member: "sam" });
    const newer = sam.share.sync();
    await newerSyncStarted;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests, 1, "the newer pull waits before fetching its snapshot");
    release();
    await Promise.all([older, newer]);
    assert.equal(requests, 2);
    assert.equal(sam.settings.veraBorrowedKey, "");
    assert.equal(sam.file.veraBorrowedKey, "");
  }));

  test("a member gets the owner's addons first, keeps their own, and gets Home and settings, never the OpenRouter key", () => world(async ({ page, collections }) => {
    const alex = page("key-alex", "Alex", { layout: { order: ["r1", "r2"], hidden: ["r3"], names: {} }, values: { ratings: false, tmdbKey: "tmdb-1", veraOpenRouterKey: "sk-or-alex" } });
    const sam = page("key-sam", "Sam");
    assert.equal((await alex.share.updateOptions({ keys: true })).keys, true);
    const made = await alex.share.makeCode();
    assert.match(made.code, /^[A-HJ-NP-Z2-9]{6}$/, JSON.stringify(made));

    const peek = await sam.share.peek(made.code);
    assert.equal(peek.name, "Alex");
    assert.deepEqual(peek.addons.map((a) => a.name), ["cinemeta", "aiostreams", "watchly"]);
    assert.deepEqual(peek.mine.map((a) => a.name), ["cinemeta", "opensubtitles"], "what is already on Sam's account");
    assert.ok([...peek.mine, ...peek.addons].every(a => !("id" in a) && !("logo" in a)));
    assert.equal(peek.email, "s••••@gmail.com");

    const taken = await sam.share.take(made.code);
    assert.deepEqual(taken, { owner: "alex", name: "Alex", addons: 3, home: true, settings: true, keys: true, keep: true });
    for (const step of ["addons", "home", "settings", "done"]) assert.deepEqual(await sam.share.step("alex", step), { ok: true }, step);

    assert.deepEqual(links(collections["key-sam"]), [CINEMETA, AIOS, WATCHLY, SUBS].map((a) => a.transportUrl));
    assert.equal(links(collections["key-alex"]).length, 3, "the owner's own account is only read");
    assert.deepEqual(sam.dispatched, [{ action: "Ctx", args: { action: "PullAddonsFromAPI" } }]);
    assert.deepEqual(sam.store.get("homeLayout:main"), { order: ["r1", "r2"], hidden: ["r3"], names: {}, vera42: true });
    const copied = sam.store.get("settings");
    assert.equal(copied.ratings.v, false);
    assert.equal(copied.tmdbKey, undefined);
    assert.equal(sam.settings.tmdbKey, "");
    assert.deepEqual(JSON.parse(sam.file.veraBorrowedKey), { account: "sam", tmdbKey: { v: "tmdb-1", from: "Alex", owner: "alex" } });
    assert.equal(copied.veraOpenRouterKey, undefined, "the OpenRouter key never goes");

    const state = await alex.share.state();
    assert.deepEqual(state.links.map((l) => [l.name, l.keep, l.latest]), [["Sam", true, true]]);
    assert.deepEqual((await sam.share.state()).from, [{ owner: "alex", name: "Alex", keep: true }]);
  }));

  test("with Home and settings off, only the addons go", () => world(async ({ page }) => {
    const alex = page("key-alex", "Alex", { layout: { order: ["r1"], hidden: [], names: {} } });
    const sam = page("key-sam", "Sam");
    alex.share.setOptions({ home: false, settings: false });
    const { code } = await alex.share.makeCode();
    const taken = await accept(sam.share, code);
    assert.equal(taken.home, false);
    assert.equal(taken.settings, false);
    for (const step of ["addons", "home", "settings", "done"]) await sam.share.step("alex", step);
    assert.equal(sam.store.get("homeLayout:main", null), null);
    assert.equal(sam.store.get("settings", null), null);
  }));

  test("kept up to date: the owner's new addon comes in and one they removed goes, as the member's Vera opens", () => world(async ({ page, collections }) => {
    const alex = page("key-alex", "Alex");
    const sam = page("key-sam", "Sam");
    const { code } = await alex.share.makeCode();
    await accept(sam.share, code);
    for (const step of ["addons", "home", "settings", "done"]) await sam.share.step("alex", step);

    collections["key-alex"] = [CINEMETA, AIOS, SUBS]; // (Watchly off, OpenSubtitles on: Sam had that one already)
    assert.deepEqual(await alex.share.sync(), { changed: false });
    assert.deepEqual(await sam.share.sync(), { changed: true });
    assert.deepEqual(links(collections["key-sam"]), [CINEMETA, AIOS, SUBS].map((a) => a.transportUrl));
    assert.deepEqual(await sam.share.sync(), { changed: false }, "nothing new the next time");

    await alex.share.ask("stop", { member: "sam" });
    assert.deepEqual(await sam.share.sync(), { changed: true });
    assert.deepEqual(links(collections["key-sam"]), [CINEMETA, SUBS].map((a) => a.transportUrl), "AIOStreams off; Cinemeta and Sam's own OpenSubtitles stay");
    assert.deepEqual((await sam.share.state()).from, []);
  }));

  test("not kept up to date: the owner's changes stay theirs", () => world(async ({ page, collections }) => {
    const alex = page("key-alex", "Alex");
    const sam = page("key-sam", "Sam");
    alex.share.setOptions({ keep: false });
    const { code } = await alex.share.makeCode();
    await accept(sam.share, code);
    for (const step of ["addons", "home", "settings", "done"]) await sam.share.step("alex", step);
    collections["key-alex"] = [CINEMETA];
    await alex.share.sync();
    assert.deepEqual(await sam.share.sync(), { changed: false });
    assert.equal(collections["key-sam"].length, 4);
  }));

  test("a copy that stopped part way is finished the next time the member's Vera opens", () => world(async ({ page, collections }) => {
    const alex = page("key-alex", "Alex");
    const sam = page("key-sam", "Sam");
    const { code } = await alex.share.makeCode();
    await accept(sam.share, code);
    // (the phone closed before the first step)
    assert.deepEqual(await sam.share.sync(), { changed: true });
    assert.deepEqual(links(collections["key-sam"]), [CINEMETA, AIOS, WATCHLY, SUBS].map((a) => a.transportUrl));
    assert.deepEqual(await sam.share.sync(), { changed: false });
  }));

  test("wrong, own and used codes say why", () => world(async ({ page }) => {
    const alex = page("key-alex", "Alex");
    const sam = page("key-sam", "Sam");
    const { code } = await alex.share.makeCode();
    assert.equal((await sam.share.peek("ZZZZZZ")).reason, "wrong");
    assert.equal((await alex.share.peek(code)).reason, "own");
  }));

  test("switching accounts while building an offer can't publish the old account's addons", () => world(async ({ page, hooks, env }) => {
    const alex = page("key-alex", "Alex");
    hooks.read = () => alex.signIn("key-jo");
    assert.equal((await alex.share.makeCode()).reason, "accountChanged");
    assert.deepEqual((await env.DB.prepare("SELECT owner FROM share_offers").all()).results, []);
  }));

  test("a preview and an accepted setup can't be used by a different account in the same page", () => world(async ({ page, sets }) => {
    const alex = page("key-alex", "Alex");
    const sam = page("key-sam", "Sam");
    const { code } = await alex.share.makeCode();
    await sam.share.peek(code);
    sam.signIn("key-jo");
    assert.equal((await sam.share.take(code)).reason, "accountChanged");
    sam.signIn("key-sam");
    await accept(sam.share, code);
    sam.signIn("key-jo");
    assert.equal((await sam.share.step("alex", "addons")).reason, "accountChanged");
    assert.equal((await sam.share.step("alex", "settings")).reason, "accountChanged");
    assert.deepEqual(sets, []);
  }));

  test("a stop during a write still removes copied addons on another device", () => world(async ({ page, collections, hooks }) => {
    const alex = page("key-alex", "Alex");
    const sam = page("key-sam", "Sam");
    const { code } = await alex.share.makeCode();
    await accept(sam.share, code);
    hooks.written = async () => {
      hooks.written = null;
      await alex.share.ask("stop", { member: "sam" });
      throw new Error("Stremio wrote the addons, but the reply was lost");
    };
    assert.match((await sam.share.step("alex", "addons")).error, /reply was lost/);
    assert.ok(links(collections["key-sam"]).includes(AIOS.transportUrl));
    assert.deepEqual(await page("key-sam", "Sam's second device").share.sync(), { changed: true });
    assert.deepEqual(links(collections["key-sam"]), links([CINEMETA, SUBS]));
  }));

  test("separate devices serialize collection changes and a reboot keeps the cleanup list", () => world(async ({ page, collections, hooks }) => {
    const alex = page("key-alex", "Alex");
    const sam = page("key-sam", "Sam");
    const second = page("key-sam", "Sam's second device");
    const { code } = await alex.share.makeCode();
    await accept(sam.share, code);
    hooks.read = async (key) => {
      if (key === "key-sam") {
        hooks.read = null;
        assert.equal((await second.share.sync()).reason, "busy");
      }
    };
    assert.deepEqual(await sam.share.step("alex", "addons"), { ok: true });
    assert.deepEqual(await second.share.sync(), { changed: true }, "finishes after the first phone went away");
    await alex.share.ask("stop", { member: "sam" });
    assert.deepEqual(await second.share.sync(), { changed: true });
    assert.deepEqual(links(collections["key-sam"]), links([CINEMETA, SUBS]));
  }));

  test("borrowed addons aren't reshared, and overlapping shares keep them until both owners stop", () => world(async ({ page, collections }) => {
    const alex = page("key-alex", "Alex");
    const sam = page("key-sam", "Sam");
    const jo = page("key-jo", "Jo");
    collections["key-jo"].push({ ...AIOS, flags: { protected: true } });
    await accept(sam.share, (await alex.share.makeCode()).code);
    await finish(sam.share, "alex");
    await accept(sam.share, (await jo.share.makeCode()).code);
    await finish(sam.share, "jo");
    const reshared = (await sam.share.makeCode()).code;
    assert.deepEqual((await jo.share.peek(reshared)).addons.map(a => a.name).sort(), ["cinemeta", "opensubtitles"]);
    await alex.share.ask("stop", { member: "sam" });
    await sam.share.sync();
    assert.ok(links(collections["key-sam"]).includes(AIOS.transportUrl));
    await jo.share.ask("stop", { member: "sam" });
    await sam.share.sync();
    assert.deepEqual(links(collections["key-sam"]), links([CINEMETA, SUBS]));
  }));

  test("publishing an offer uses a collection and borrowing records from the same point in time", () => world(async ({ page, hooks }) => {
    const alex = page("key-alex", "Alex");
    const sam = page("key-sam", "Sam");
    const second = page("key-sam", "Sam's second device");
    const jo = page("key-jo", "Jo");
    await accept(second.share, (await alex.share.makeCode()).code);
    hooks.read = async () => {
      hooks.read = null;
      assert.equal((await second.share.sync()).reason, "busy", "a copy cannot slip into the collection snapshot");
    };
    const made = await sam.share.makeCode();
    assert.ok(made.code, JSON.stringify(made));
    assert.deepEqual((await jo.share.peek(made.code)).addons.map(a => a.name), ["cinemeta", "opensubtitles"]);
    assert.deepEqual(await second.share.sync(), { changed: true });
    const afterCopy = await sam.share.makeCode();
    assert.deepEqual((await jo.share.peek(afterCopy.code)).addons.map(a => a.name), ["cinemeta", "opensubtitles"]);
  }));

  test("making a code and copying Home wait for a short-lived account lock", () => world(async ({ page, hooks }) => {
    const alex = page("key-alex", "Alex", { layout: { order: ["row"], hidden: [], names: {} } });
    const sam = page("key-sam", "Sam");
    async function releaseAfterBusy(share) {
      const { token } = await share.ask("lock", { summary: true });
      hooks.reply = async (op, result) => {
        if (op !== "lock" || result.status !== 409) return;
        hooks.reply = null;
        await share.ask("unlock", { token });
      };
    }
    await releaseAfterBusy(alex.share);
    const code = await alex.share.makeCode();
    assert.ok(code.code, JSON.stringify(code));
    await accept(sam.share, code.code);
    assert.deepEqual(await sam.share.step("alex", "addons"), { ok: true });
    await releaseAfterBusy(sam.share);
    assert.deepEqual(await sam.share.step("alex", "home"), { ok: true });
    assert.deepEqual(sam.store.get("homeLayout:main").order, ["row"]);
  }));

  test("a lock during Take leaves the preview usable when the lock is released", () => world(async ({ page }) => {
    const alex = page("key-alex", "Alex");
    const sam = page("key-sam", "Sam");
    const { code } = await alex.share.makeCode();
    assert.equal((await sam.share.peek(code)).owner, "alex");
    const { token } = await sam.share.ask("lock", { summary: true });
    assert.equal((await sam.share.take(code)).reason, "busy");
    await sam.share.ask("unlock", { token });
    assert.equal((await sam.share.take(code)).owner, "alex");
  }));

  test("a finished invitation still succeeds in the setup screen when the owner publishes an update", () => world(async ({ page }) => {
    const alex = page("key-alex", "Alex", { layout: { order: ["old"], hidden: [], names: {} } });
    const sam = page("key-sam", "Sam");
    const second = page("key-sam", "Sam's second device");
    await accept(sam.share, (await alex.share.makeCode()).code);
    assert.deepEqual(await sam.share.step("alex", "addons"), { ok: true });
    assert.deepEqual(await second.share.sync(), { changed: true });
    alex.store.set("homeLayout:main", { order: ["new"], hidden: [], names: {} });
    assert.deepEqual(await alex.share.sync(), { changed: false });
    for (const step of ["home", "settings", "done"]) {
      assert.deepEqual(await sam.share.step("alex", step), { ok: true }, step);
    }
    assert.equal(sam.store.get("homeLayout:main", null), null, "the stale copy was skipped");
    assert.deepEqual(await sam.share.sync(), { changed: true });
    assert.deepEqual(sam.store.get("homeLayout:main").order, ["new"]);
  }));

  test("a new share takes over borrowed addons from a stopped share awaiting cleanup", () => world(async ({ page, collections }) => {
    const alex = page("key-alex", "Alex");
    const sam = page("key-sam", "Sam");
    const jo = page("key-jo", "Jo");
    collections["key-jo"].push(AIOS);
    await accept(sam.share, (await alex.share.makeCode()).code);
    await finish(sam.share, "alex");
    await alex.share.ask("stop", { member: "sam" });

    await accept(sam.share, (await jo.share.makeCode()).code);
    await finish(sam.share, "jo");
    await sam.share.sync();
    assert.deepEqual(links(collections["key-sam"]), links([CINEMETA, AIOS, SUBS]));
    await jo.share.ask("stop", { member: "sam" });
    await sam.share.sync();
    assert.deepEqual(links(collections["key-sam"]), links([CINEMETA, SUBS]));
  }));

  test("a paused setup cannot write Home or settings after a newer invitation replaces it", () => world(async ({ page }) => {
    const alex = page("key-alex", "Alex", {
      layout: { order: ["old"], hidden: [], names: {} },
      values: { ratings: false },
    });
    const sam = page("key-sam", "Sam");
    const second = page("key-sam", "Sam's second device");
    await accept(sam.share, (await alex.share.makeCode()).code);
    assert.deepEqual(await sam.share.step("alex", "addons"), { ok: true });
    alex.settings.ratings = true;
    alex.store.set("homeLayout:main", { order: ["new"], hidden: [], names: {} });
    await accept(second.share, (await alex.share.makeCode()).code);
    await finish(second.share, "alex");

    for (const step of ["home", "settings", "done"]) {
      assert.equal((await sam.share.step("alex", step)).reason, "changed", step);
    }
    assert.equal(sam.store.get("homeLayout:main", null), null);
    assert.equal(sam.store.get("settings", null), null);
    assert.deepEqual(second.store.get("homeLayout:main").order, ["new"]);
    assert.equal(second.store.get("settings").ratings.v, true);
  }));

  test("recovery skips Home and settings if the owner stops during the addon write", () => world(async ({ page, collections, hooks }) => {
    const alex = page("key-alex", "Alex", { layout: { order: ["row"], hidden: [], names: {} } });
    const sam = page("key-sam", "Sam");
    await accept(sam.share, (await alex.share.makeCode()).code);
    hooks.written = async () => {
      hooks.written = null;
      await alex.share.ask("stop", { member: "sam" });
    };
    assert.deepEqual(await sam.share.sync(), { changed: true });
    assert.equal(sam.store.get("homeLayout:main", null), null);
    assert.equal(sam.store.get("settings", null), null);
    assert.deepEqual(await sam.share.sync(), { changed: true });
    assert.deepEqual(links(collections["key-sam"]), links([CINEMETA, SUBS]));
  }));

  test("recovery on another viewer keeps Home on the profile where the recipient accepted it", () => world(async ({ page }) => {
    const layout = { order: ["row"], hidden: [], names: {} };
    const alex = page("key-alex", "Alex", { layout });
    const sam = page("key-sam", "Sam", { viewer: "target" });
    await accept(sam.share, (await alex.share.makeCode()).code);
    const elsewhere = page("key-sam", "Sam on another profile", { viewer: "other" });
    assert.deepEqual(await elsewhere.share.sync(), { changed: true });
    assert.equal(elsewhere.store.get("homeLayout:other", null), null);
    assert.deepEqual(elsewhere.store.get("homeLayout:target"), { ...layout, vera42: true });
  }));

  test("Gate 2 H3: enabled key consent with zero shareable keys reports noKeys rather than changed-on-another-device", () => world(async ({ page }) => {
    const alex = page("key-alex", "Alex", { settings: { tmdbKey: "TMDB_OWN" } });
    await alex.share.updateOptions({ keys: true });
    // Clear own key while consent remains enabled on the server
    alex.settings.tmdbKey = "";
    alex.store.set("settings", { tmdbKey: { v: "", at: Date.now() + 10 } });
    const res = await alex.share.makeCode(true);
    assert.equal(res.reason, "noKeys");
    assert.match(res.error, /No shareable API keys/);
  }));
});
