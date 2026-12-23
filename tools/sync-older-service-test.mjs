// node tools/sync-older-service-test.mjs: a newer dx.bi syncing with an older sync service. A key the
// service doesn't know yet is left out, and everything else still syncs.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n");
const pick = (from, to) => { const a = source.indexOf(from); const b = source.indexOf(to, a); assert.ok(a > 0 && b > a, from); return source.slice(a, b); };
const consts = pick("  const SYNC_ENDPOINT", "  const syncMerge = {");
const merge = pick("  const syncMerge = {", "  const cloudSync = {");
const sync = pick("  const cloudSync = {", "\n  // ---------------------------------------------------------------------------\n  // Viewers");

// The service as it was before it knew "progress:" keys
const dir = mkdtempSync(join(tmpdir(), "dxbi-sync-"));
const worker = readFileSync(join(root, "tools/profile-sync/worker.js"), "utf8").replace(/\r\n/g, "\n").replace("|progress):", "):");
assert.ok(!/cwDismissed\|progress/.test(worker), "older service made");
writeFileSync(join(dir, "worker.js"), worker);

const { default: old } = await import(pathToFileURL(join(dir, "worker.js")));
const { d1 } = await import(pathToFileURL(join(root, "tools/profile-sync/d1-sqlite.mjs")));
const env = { DB: d1(), IP_LIMIT: { limit: async () => ({ success: true }) }, ACCOUNT_LIMIT: { limit: async () => ({ success: true }) } };

const calls = [];
const fetch = async (url, init) => {
  if (String(url) === "https://api.strem.io/api/getUser") return new Response(JSON.stringify({ result: { _id: "u1", email: "u1@example.com" } }));
  calls.push(JSON.parse(init.body).entries.map((e) => e.k));
  return old.fetch(new Request("https://sync.example/sync", { method: "POST", headers: { ...init.headers, Origin: "https://web.stremio.com" }, body: init.body }), env);
};
globalThis.fetch = fetch;

const t = Date.now();
const data = {
  viewers: { t, v: { list: [{ id: "main", name: "A" }, { id: "v2", name: "B" }], current: "main" } },
  "progress:main": { t, v: { tt1: { v: "tt1", t: 5, d: 10, at: t } } },
  "hidden:main": { t, v: [{ key: "movie:tt2", id: "tt2" }] },
};
const local = new Map([["profile", JSON.stringify({ auth: { key: "key-u1", user: { _id: "u1" } } })], ["dxbi.syncAccount", "u1"], ["vera.syncSince:u1", String(Date.now() - 60000)]]);
const ctx = {
  __VERA_SYNC_ENDPOINT__: "https://sync.example.test/sync",
  store: { data, put: (k, e) => { data[k] = e; }, saveLocal() {}, get: (k, f) => (data[k] ? data[k].v : f) },
  settings: { profileSync: true },
  viewers: { list: () => data.viewers.v, current: () => ({ id: "main" }) },
  viewerLibrary: { switched() {} }, whoIsWatching: { el: null, render() {} },
  localStorage: { getItem: (k) => (local.has(k) ? local.get(k) : null), setItem: (k, v) => local.set(k, String(v)), removeItem: (k) => local.delete(k) },
  fetch, AbortSignal, JSON, Object, Array, Map, Set, Date, Number, String, Math, Promise, RegExp, TextEncoder, setTimeout: () => 0, clearTimeout() {}, log() {}, scheduleSync() {},
};
const cloudSync = vm.runInNewContext(`${consts}\n${merge}\n${sync}\ncloudSync`, ctx);
for (const k of Object.keys(data)) cloudSync.dirty.add(k);

await cloudSync.run();
assert.equal(calls.length, 1);
assert.ok(cloudSync.unknownKeys.has("progress:main"), "the key the service refused is set aside");
assert.equal(cloudSync.failures, 0, "not counted as the service being down");
await cloudSync.run();
assert.deepEqual([...calls[1]].sort(), ["hidden:main", "viewers"], "everything else goes on the next try");
assert.equal(cloudSync.dirty.size, 0);
console.log("PASS an older sync service still syncs everything it knows");

// once set aside, the key stays out (until dx.bi restarts, by when the service may know it)
data["progress:main"] = { t: t + 1, v: {} };
cloudSync.changed("progress:main");
await cloudSync.run();
assert.ok(!calls[2].includes("progress:main"));
console.log("PASS a refused key isn't sent again this session");

// A service from before the TVDB key synced (REV 114): it refuses the whole settings record with a field it
// doesn't know. Settings go again at once without it, and the rest still syncs.
{
  const older = readFileSync(join(root, "tools/profile-sync/worker.js"), "utf8").replace(/\r\n/g, "\n").replace('"mdblistKey","tvdbKey",', '"mdblistKey",');
  assert.ok(!/const SHARED = new Set\(\[[^\]]*"tvdbKey"/.test(older), "a service without the TVDB key made");
  writeFileSync(join(dir, "worker-tvdb.js"), older);
  const { default: svc } = await import(pathToFileURL(join(dir, "worker-tvdb.js")));
  const env2 = { DB: d1(), IP_LIMIT: env.IP_LIMIT, ACCOUNT_LIMIT: env.ACCOUNT_LIMIT };
  const sent = [];
  const fetch2 = async (url, init) => {
    if (String(url) === "https://api.strem.io/api/getUser") return new Response(JSON.stringify({ result: { _id: "u2", email: "u2@example.com" } }));
    sent.push(JSON.parse(init.body).entries);
    return svc.fetch(new Request("https://sync.example/sync", { method: "POST", headers: { ...init.headers, Origin: "https://web.stremio.com" }, body: init.body }), env2);
  };
  const data2 = {
    viewers: { t, v: { list: [{ id: "main", name: "A" }], current: "main" } },
    settings: { t, v: { forYou: { v: false, at: t }, tvdbKey: { v: "tvdb-secret", at: t } } },
  };
  const local2 = new Map([["profile", JSON.stringify({ auth: { key: "key-u2", user: { _id: "u2" } } })], ["dxbi.syncAccount", "u2"], ["vera.syncSince:u2", String(Date.now() - 60000)]]);
  const ctx2 = {
    ...ctx,
    store: { data: data2, put: (k, e) => { data2[k] = e; }, saveLocal() {}, get: (k, f) => (data2[k] ? data2[k].v : f) },
    viewers: { list: () => data2.viewers.v, current: () => ({ id: "main" }) },
    localStorage: { getItem: (k) => (local2.has(k) ? local2.get(k) : null), setItem: (k, v) => local2.set(k, String(v)), removeItem: (k) => local2.delete(k) },
    fetch: fetch2,
    crypto: globalThis.crypto, atob, btoa, TextEncoder, TextDecoder,
    sharedSettings: { apply() {} },
    stats: { load() {} },
    restrict: { apply() {} },
  };
  const { sync2, vaultAction } = vm.runInNewContext(
    `${consts}\n${merge}\n${sync}\n({ sync2: cloudSync, vaultAction: veraSyncVault })`, ctx2,
  );
  // Vault key enables credential sync so the older service receives tvdbKey and refuses the unknown field.
  const { key: u2Key } = await vaultAction("generate", null, "u2");
  local2.set("vera.syncRecovery:u2", u2Key);
  for (const k of Object.keys(data2)) sync2.dirty.add(k);
  await sync2.run();
  assert.equal(sync2.olderSettings, true, "the service refused the TVDB key");
  assert.equal(sync2.failures, 0, "not counted as the service being down");
  // Another device already set a newer revision. The old Worker echoes that settings row.
  const seed = await svc.fetch(new Request("https://sync.example/sync", {
    method: "POST",
    headers: { Authorization: "Stremio key-u2", Origin: "https://web.stremio.com" },
    body: JSON.stringify({ protocol: 2, entries: [
      { k: "settings", t: t + 1, v: { forYou: { v: true, at: t + 1 } } },
    ] }),
  }), env2);
  assert.equal(seed.status, 200);
  await sync2.run();
  const second = sent[1];
  assert.deepEqual(second.map((e) => e.k).sort(), ["settings", "viewers"], "settings and the rest go again");
  const settingsSent = second.find((e) => e.k === "settings").v;
  assert.ok(!("tvdbKey" in settingsSent) && "forYou" in settingsSent, "settings without the TVDB key");
  assert.equal(sync2.dirty.size, 0);
  assert.equal(data2.settings.v.tvdbKey.v, "tvdb-secret", "the key stays on this device");
  assert.equal(data2.settings.v.forYou.v, true, "the device takes the newer server setting");
  console.log("PASS an older sync service that refuses the TVDB key still syncs settings and everything else");

  const { key } = await vaultAction("generate", null, "u2");
  const result = await vaultAction("save", key, "u2");
  assert.match(result.error, /encrypted upload is pending/, "an existing settings row is insufficient");
  console.log("PASS encryption setup detects a local TVDB key the old service did not save");
}

// Each Worker rejects one unknown field. The retry keeps known settings and leaves the local choice intact.
for (const [field, value] of [["veraUpNextCard", "50"], ["veraAiStreamCheck", false]]) {
  const older = readFileSync(join(root, "tools/profile-sync/worker.js"), "utf8").replace(/\r\n/g, "\n")
    .replace(/const SHARED = new Set\(\[[^\]]+\]\);/, (line) => {
      assert.ok(line.includes(`"${field}",`), `the current Worker supports ${field}`);
      return line.replace(`"${field}",`, "");
    });
  const workerPath = join(dir, `worker-${field}.js`);
  writeFileSync(workerPath, older);
  const { default: svc } = await import(pathToFileURL(workerPath));
  const env3 = { DB: d1(), IP_LIMIT: env.IP_LIMIT, ACCOUNT_LIMIT: env.ACCOUNT_LIMIT };
  const sent = [];
  const fetch3 = async (url, init) => {
    if (String(url) === "https://api.strem.io/api/getUser") return new Response(JSON.stringify({ result: { _id: "u3", email: "u3@example.com" } }));
    sent.push(JSON.parse(init.body).entries);
    const response = await svc.fetch(new Request("https://sync.example/sync", { method: "POST", headers: { ...init.headers, Origin: "https://web.stremio.com" }, body: init.body }), env3);
    assert.equal(response.status, sent.length === 1 ? 400 : 200);
    if (sent.length === 1) assert.match((await response.clone().json()).error, /^Invalid settings schema/);
    return response;
  };
  const data3 = {
    viewers: { t, v: { list: [{ id: "main", name: "A" }], current: "main" } },
    settings: { t, v: { forYou: { v: false, at: t }, [field]: { v: value, at: t } } },
  };
  const local3 = new Map([["profile", JSON.stringify({ auth: { key: "key-u3", user: { _id: "u3" } } })], ["dxbi.syncAccount", "u3"], ["vera.syncSince:u3", String(Date.now() - 60000)]]);
  const ctx3 = {
    ...ctx,
    store: { data: data3, put: (k, e) => { data3[k] = e; }, saveLocal() {}, get: (k, f) => (data3[k] ? data3[k].v : f) },
    viewers: { list: () => data3.viewers.v, current: () => ({ id: "main" }) },
    localStorage: { getItem: (k) => (local3.has(k) ? local3.get(k) : null), setItem: (k, v) => local3.set(k, String(v)), removeItem: (k) => local3.delete(k) },
    fetch: fetch3,
    crypto: globalThis.crypto, atob, btoa, TextEncoder, TextDecoder,
    sharedSettings: { apply() {} },
    stats: { load() {} },
    restrict: { apply() {} },
  };
  const sync3 = vm.runInNewContext(`${consts}\n${merge}\n${sync}\ncloudSync`, ctx3);
  for (const k of Object.keys(data3)) sync3.dirty.add(k);
  await sync3.run();
  assert.equal(sync3.olderSettings, true, `the service refused ${field}`);
  assert.equal(sync3.failures, 0, "not counted as the service being down");
  await sync3.run();
  const second = sent[1];
  assert.deepEqual(second.map((e) => e.k).sort(), ["settings", "viewers"], "settings and the rest go again");
  const settingsSent = second.find((e) => e.k === "settings").v;
  assert.ok(!(field in settingsSent) && "forYou" in settingsSent, `settings without ${field}`);
  assert.equal(sync3.dirty.size, 0);
  assert.equal(data3.settings.v[field].v, value, "the local choice stays on this device");
  console.log(`PASS an older sync service that refuses ${field} still syncs settings and everything else`);
}

// Worker that supports veraUpNextCard + veraSkipCredits and only lacks veraAiStreamCheck keeps syncing both
{
  const olderOnlyAi = readFileSync(join(root, "tools/profile-sync/worker.js"), "utf8").replace(/\r\n/g, "\n")
    .replace(/const SHARED = new Set\(\[[^\]]+\]\);/, (line) => {
      assert.ok(line.includes('"veraAiStreamCheck",'), "the current Worker supports veraAiStreamCheck");
      return line.replace('"veraAiStreamCheck",', "");
    });
  const workerPath4 = join(dir, "worker-no-aistream.js");
  writeFileSync(workerPath4, olderOnlyAi);
  const { default: svc4 } = await import(pathToFileURL(workerPath4));
  const env4 = { DB: d1(), IP_LIMIT: env.IP_LIMIT, ACCOUNT_LIMIT: env.ACCOUNT_LIMIT };
  const sent4 = [];
  const logs4 = [];
  const fetch4 = async (url, init) => {
    if (String(url) === "https://api.strem.io/api/getUser") return new Response(JSON.stringify({ result: { _id: "u4", email: "u4@example.com" } }));
    sent4.push(JSON.parse(init.body).entries);
    const response = await svc4.fetch(new Request("https://sync.example/sync", { method: "POST", headers: { ...init.headers, Origin: "https://web.stremio.com" }, body: init.body }), env4);
    assert.equal(response.status, sent4.length === 1 ? 400 : 200);
    return response;
  };
  const data4 = {
    viewers: { t, v: { list: [{ id: "main", name: "A" }], current: "main" } },
    settings: { t, v: { forYou: { v: false, at: t }, veraUpNextCard: { v: "50", at: t }, veraSkipCredits: { v: true, at: t }, veraAiStreamCheck: { v: false, at: t } } },
  };
  const local4 = new Map([["profile", JSON.stringify({ auth: { key: "key-u4", user: { _id: "u4" } } })], ["dxbi.syncAccount", "u4"], ["vera.syncSince:u4", String(Date.now() - 60000)]]);
  const ctx4 = {
    ...ctx,
    store: { data: data4, put: (k, e) => { data4[k] = e; }, saveLocal() {}, get: (k, f) => (data4[k] ? data4[k].v : f) },
    viewers: { list: () => data4.viewers.v, current: () => ({ id: "main" }) },
    localStorage: { getItem: (k) => (local4.has(k) ? local4.get(k) : null), setItem: (k, v) => local4.set(k, String(v)), removeItem: (k) => local4.delete(k) },
    fetch: fetch4,
    crypto: globalThis.crypto, atob, btoa, TextEncoder, TextDecoder,
    sharedSettings: { apply() {} },
    stats: { load() {} },
    restrict: { apply() {} },
    veraLog: { add: (...entry) => logs4.push(entry) },
  };
  const sync4 = vm.runInNewContext(`${consts}\n${merge}\n${sync}\ncloudSync`, ctx4);
  for (const k of Object.keys(data4)) sync4.dirty.add(k);
  await sync4.run();
  await sync4.run();
  const secondSettings = sent4[1].find((e) => e.k === "settings").v;
  assert.ok(!("veraAiStreamCheck" in secondSettings), "only veraAiStreamCheck dropped");
  assert.equal(secondSettings.veraUpNextCard.v, "50", "veraUpNextCard still syncs");
  assert.equal(secondSettings.veraSkipCredits.v, true, "veraSkipCredits still syncs");
  // Subsequent edit to veraUpNextCard after refusal still syncs
  data4.settings = { t: t + 100, v: { ...data4.settings.v, veraUpNextCard: { v: "off", at: t + 100 } } };
  sync4.dirty.add("settings");
  await sync4.run();
  const thirdSettings = sent4[2].find((e) => e.k === "settings").v;
  assert.equal(thirdSettings.veraUpNextCard.v, "off", "later veraUpNextCard edit still syncs");
  console.log("PASS refusing only veraAiStreamCheck keeps syncing veraUpNextCard and veraSkipCredits");

  // A 400 recovered by leaving out the newest tier isn't a problem for the log (L4)
  assert.ok(!logs4.some(([area, kind]) => area === "sync" && kind === "http"), "no sync http 400 logged for a recovered refusal");
  console.log("PASS a refusal recovered by leaving out the newest settings isn't logged");

  // The older service's refusal is remembered for a day: a restart within it doesn't send the refused upload again (L4)
  const mark = JSON.parse(local4.get("vera.syncSettingsUpgrade:u4"));
  assert.equal(mark.n, 1, "one tier left out");
  assert.ok(mark.at > 0 && Date.now() - mark.at < 60000, "when the service refused it");
  const sentBefore = sent4.length;
  const syncSameDay = vm.runInNewContext(`${consts}\n${merge}\n${sync}\ncloudSync`, { ...ctx4 });
  syncSameDay.dirty.add("settings"); // (another setting changed: settings go up)
  await syncSameDay.run();
  assert.equal(sent4.length, sentBefore + 1, "one request, answered 200 (fetch4 checks)");
  const sameDaySettings = sent4[sentBefore].find((e) => e.k === "settings").v;
  assert.ok(!("veraAiStreamCheck" in sameDaySettings), "the refused setting isn't offered again within the day");
  assert.equal(sameDaySettings.veraUpNextCard.v, "off", "the rest of the settings still go");
  assert.deepEqual(JSON.parse(local4.get("vera.syncSettingsUpgrade:u4")), mark, "the refusal's time is kept, not moved on");
  assert.ok(!logs4.some(([area, kind]) => area === "sync" && kind === "http"), "nothing logged");
  console.log("PASS a restart within a day doesn't send the refused settings again");

  // Changing a left-out setting on this device offers it again at once (refused again here: left out again)
  data4.settings = { t: Date.now() + 1000, v: { ...data4.settings.v, veraAiStreamCheck: { v: true, at: Date.now() + 1000 } } };
  const statusesBefore = sent4.length;
  const fetchEdited = async (url, init) => {
    if (String(url) === "https://api.strem.io/api/getUser") return new Response(JSON.stringify({ result: { _id: "u4", email: "u4@example.com" } }));
    sent4.push(JSON.parse(init.body).entries);
    return svc4.fetch(new Request("https://sync.example/sync", { method: "POST", headers: { ...init.headers, Origin: "https://web.stremio.com" }, body: init.body }), env4);
  };
  const syncEdited = vm.runInNewContext(`${consts}\n${merge}\n${sync}\ncloudSync`, { ...ctx4, fetch: fetchEdited });
  syncEdited.dirty.add("settings");
  await syncEdited.run();
  await syncEdited.run();
  assert.equal(sent4.length, statusesBefore + 2, "offered in full once, then without it");
  assert.equal(sent4[statusesBefore].find((e) => e.k === "settings").v.veraAiStreamCheck.v, true, "the edited setting is offered at once");
  assert.ok(!("veraAiStreamCheck" in sent4[statusesBefore + 1].find((e) => e.k === "settings").v), "refused again: left out");
  assert.equal(syncEdited.dirty.size, 0);
  const editedMark = JSON.parse(local4.get("vera.syncSettingsUpgrade:u4"));
  assert.ok(editedMark.edited >= data4.settings.v.veraAiStreamCheck.at, "a later change counts from after the edit");
  assert.ok(editedMark.at <= Date.now() && Date.now() - editedMark.at < 60000, "the day counts from the refusal, by this device's clock (L9)");
  console.log("PASS changing a left-out setting offers it again at once");

  // A day later, once the Worker knows it, the restarted client uploads the left-out setting and clears the marker
  local4.set("vera.syncSettingsUpgrade:u4", JSON.stringify({ at: Date.now() - 86400000 - 1000, n: 1 }));
  const { default: upgradedSvc } = await import(pathToFileURL(join(root, "tools/profile-sync/worker.js")));
  const sentUpgraded = [];
  const fetchUpgraded = async (url, init) => {
    if (String(url) === "https://api.strem.io/api/getUser") return new Response(JSON.stringify({ result: { _id: "u4", email: "u4@example.com" } }));
    sentUpgraded.push(JSON.parse(init.body).entries);
    const response = await upgradedSvc.fetch(new Request("https://sync.example/sync", { method: "POST", headers: { ...init.headers, Origin: "https://web.stremio.com" }, body: init.body }), env4);
    assert.equal(response.status, 200);
    return response;
  };
  const syncRestarted = vm.runInNewContext(`${consts}\n${merge}\n${sync}\ncloudSync`, { ...ctx4, fetch: fetchUpgraded });
  await syncRestarted.run();
  const upgradedSettings = sentUpgraded[0].find((e) => e.k === "settings").v;
  assert.equal(upgradedSettings.veraAiStreamCheck.v, true, "restarted client uploads veraAiStreamCheck once Worker supports it");
  assert.equal(local4.has("vera.syncSettingsUpgrade:u4"), false, "pending upgrade cleared after full sync");
  console.log("PASS a day later, the upgraded sync service receives the previously left-out veraAiStreamCheck");

  // An older Vera's "1" marker has no time: offered in full on the next start, as before
  local4.set("vera.syncSettingsUpgrade:u4", "1");
  const sentLegacy = [];
  const syncLegacy = vm.runInNewContext(`${consts}\n${merge}\n${sync}\ncloudSync`, { ...ctx4, fetch: async (url, init) => {
    if (String(url) === "https://api.strem.io/api/getUser") return new Response(JSON.stringify({ result: { _id: "u4", email: "u4@example.com" } }));
    sentLegacy.push(JSON.parse(init.body).entries);
    return upgradedSvc.fetch(new Request("https://sync.example/sync", { method: "POST", headers: { ...init.headers, Origin: "https://web.stremio.com" }, body: init.body }), env4);
  } });
  await syncLegacy.run();
  assert.equal(sentLegacy[0].find((e) => e.k === "settings").v.veraAiStreamCheck.v, true);
  assert.equal(local4.has("vera.syncSettingsUpgrade:u4"), false);
  console.log("PASS an older Vera's pending-upgrade marker is offered in full on the next start");

  // (L9) A left-out setting changed on a device whose clock runs 20 hours ahead (the service takes changes up to a day
  // ahead): refused, and its daily recheck still comes a day after the refusal by this device's clock, not 44 hours on
  const ahead = Date.now() + 20 * 3600000;
  data4.settings = { t: Date.now(), v: { ...data4.settings.v, veraAiStreamCheck: { v: false, at: ahead } } };
  local4.delete("vera.syncSettingsUpgrade:u4");
  const viaSvc = (svc, sent) => async (url, init) => {
    if (String(url) === "https://api.strem.io/api/getUser") return new Response(JSON.stringify({ result: { _id: "u4", email: "u4@example.com" } }));
    sent.push(JSON.parse(init.body).entries);
    return svc.fetch(new Request("https://sync.example/sync", { method: "POST", headers: { ...init.headers, Origin: "https://web.stremio.com" }, body: init.body }), env4);
  };
  const sentAhead = [];
  const syncAhead = vm.runInNewContext(`${consts}\n${merge}\n${sync}\ncloudSync`, { ...ctx4, fetch: viaSvc(svc4, sentAhead) });
  syncAhead.dirty.add("settings");
  await syncAhead.run();
  await syncAhead.run();
  assert.equal(sentAhead.length, 2, "refused once, then sent without it");
  assert.equal(sentAhead[0].find((e) => e.k === "settings").v.veraAiStreamCheck.at, ahead);
  const aheadMark = JSON.parse(local4.get("vera.syncSettingsUpgrade:u4"));
  assert.ok(aheadMark.at <= Date.now() && Date.now() - aheadMark.at < 60000, "refused now, by this clock, not at the edit's time ahead");
  assert.ok(aheadMark.edited >= ahead, "the edit's time is kept for telling a later change");
  // (an hour later: still left out, and the edit from the clock ahead doesn't count as a change since)
  local4.set("vera.syncSettingsUpgrade:u4", JSON.stringify({ ...aheadMark, at: aheadMark.at - 3600000 }));
  const sentHour = [];
  const syncHour = vm.runInNewContext(`${consts}\n${merge}\n${sync}\ncloudSync`, { ...ctx4, fetch: viaSvc(upgradedSvc, sentHour) });
  syncHour.dirty.add("settings");
  await syncHour.run();
  assert.ok(!("veraAiStreamCheck" in sentHour[0].find((e) => e.k === "settings").v), "within the day: still left out");
  // (a day and a second after the refusal: offered in full, though the edit's time is still 20 hours on: before,
  // the day counted from the edit's time and this was 4 hours in)
  local4.set("vera.syncSettingsUpgrade:u4", JSON.stringify({ ...aheadMark, at: aheadMark.at - 86400000 - 1000 }));
  const sentDay = [];
  const syncDay = vm.runInNewContext(`${consts}\n${merge}\n${sync}\ncloudSync`, { ...ctx4, fetch: viaSvc(upgradedSvc, sentDay) });
  await syncDay.run();
  assert.equal(sentDay[0].find((e) => e.k === "settings").v.veraAiStreamCheck.at, ahead, "rechecked a day after the refusal");
  assert.equal(local4.has("vera.syncSettingsUpgrade:u4"), false, "cleared once the service took it");
  // (an older Vera's marker that took the edit's time ahead is read as now: a day off at most)
  local4.set("vera.syncSettingsUpgrade:u4", JSON.stringify({ at: ahead, n: 1 }));
  const syncOldMark = vm.runInNewContext(`${consts}\n${merge}\n${sync}\ncloudSync`, { ...ctx4 });
  const oldMark = syncOldMark.settingsUpgradeMark(local4.get("vera.syncSettingsUpgrade:u4"));
  assert.ok(oldMark.at <= Date.now(), "a marker's time ahead of this clock is now");
  assert.equal(oldMark.edited, ahead);
  console.log("PASS a clock ahead can't put off the daily recheck of left-out settings (L9)");
}

// A service from before Library categories (main quest Phase 4): the categories key is set aside, the
// viewer's other keys still sync, and the categories stay on the device untouched.
{
  const older = readFileSync(join(root, "tools/profile-sync/worker.js"), "utf8").replace(/\r\n/g, "\n").replace("|libraryCategories|", "|");
  assert.ok(!older.includes("libraryCategories"), "a service without Library categories made");
  writeFileSync(join(dir, "worker-categories.js"), older);
  const { default: svc } = await import(pathToFileURL(join(dir, "worker-categories.js")));
  const env5 = { DB: d1(), IP_LIMIT: env.IP_LIMIT, ACCOUNT_LIMIT: env.ACCOUNT_LIMIT };
  const sent5 = [];
  const fetch5 = async (url, init) => {
    if (String(url) === "https://api.strem.io/api/getUser") return new Response(JSON.stringify({ result: { _id: "u5", email: "u5@example.com" } }));
    sent5.push(JSON.parse(init.body).entries.map((e) => e.k));
    return svc.fetch(new Request("https://sync.example/sync", { method: "POST", headers: { ...init.headers, Origin: "https://web.stremio.com" }, body: init.body }), env5);
  };
  const t5 = Date.now();
  const cats = { list: [{ id: "c1", name: "Comfort", ids: ["tt1", "tt2"] }] };
  const data5 = {
    viewers: { t: t5, v: { list: [{ id: "main", name: "A" }], current: "main" } },
    "libraryCategories:main": { t: t5, v: cats },
    "hidden:main": { t: t5, v: [{ key: "movie:tt3", id: "tt3" }] },
  };
  const local5 = new Map([["profile", JSON.stringify({ auth: { key: "key-u5", user: { _id: "u5" } } })], ["dxbi.syncAccount", "u5"], ["vera.syncSince:u5", String(Date.now() - 60000)]]);
  const ctx5 = {
    ...ctx, fetch: fetch5,
    store: { data: data5, put: (k, e) => { data5[k] = e; }, saveLocal() {}, get: (k, f) => (data5[k] ? data5[k].v : f) },
    viewers: { list: () => data5.viewers.v, current: () => ({ id: "main" }) },
    localStorage: { getItem: (k) => (local5.has(k) ? local5.get(k) : null), setItem: (k, v) => local5.set(k, String(v)), removeItem: (k) => local5.delete(k) },
  };
  const sync5 = vm.runInNewContext(`${consts}\n${merge}\n${sync}\ncloudSync`, ctx5);
  for (const k of Object.keys(data5)) sync5.dirty.add(k);
  await sync5.run();
  assert.ok(sync5.unknownKeys.has("libraryCategories:main"), "the categories key the older service refused is set aside");
  assert.equal(sync5.failures, 0, "not counted as the service being down");
  await sync5.run();
  assert.deepEqual([...sent5[1]].sort(), ["hidden:main", "viewers"], "the viewer's other keys still go");
  assert.deepEqual(data5["libraryCategories:main"].v, cats, "the categories stay on the device as they were");
  console.log("PASS an older sync service sets Library categories aside and syncs the rest");
}

// A service from before the watch diary: a viewer's titles hidden from stats are set aside, the viewer's other keys
// still sync, and the list stays on the device untouched.
{
  const older = readFileSync(join(root, "tools/profile-sync/worker.js"), "utf8").replace(/\r\n/g, "\n").replace("|statsHidden|", "|");
  assert.ok(!/^const KEY = .*statsHidden/m.test(older), "a service without statsHidden made");
  writeFileSync(join(dir, "worker-stats-hidden.js"), older);
  const { default: svc } = await import(pathToFileURL(join(dir, "worker-stats-hidden.js")));
  const env6 = { DB: d1(), IP_LIMIT: env.IP_LIMIT, ACCOUNT_LIMIT: env.ACCOUNT_LIMIT };
  const sent6 = [], refused6 = [];
  const fetch6 = async (url, init) => {
    if (String(url) === "https://api.strem.io/api/getUser") return new Response(JSON.stringify({ result: { _id: "u6", email: "u6@example.com" } }));
    sent6.push(JSON.parse(init.body).entries.map((e) => e.k));
    const answer = await svc.fetch(new Request("https://sync.example/sync", { method: "POST", headers: { ...init.headers, Origin: "https://web.stremio.com" }, body: init.body }), env6);
    if (answer.status === 400) refused6.push((await answer.clone().json()).error);
    return answer;
  };
  const t6 = Date.now();
  const hiddenFromStats = [{ key: "series:tt9", id: "tt9" }];
  const data6 = {
    viewers: { t: t6, v: { list: [{ id: "main", name: "A" }], current: "main" } },
    "statsHidden:main": { t: t6, v: hiddenFromStats },
    "hidden:main": { t: t6, v: [{ key: "movie:tt3", id: "tt3" }] },
    "progress:main": { t: t6, v: {} },
  };
  const local6 = new Map([["profile", JSON.stringify({ auth: { key: "key-u6", user: { _id: "u6" } } })], ["dxbi.syncAccount", "u6"], ["vera.syncSince:u6", String(Date.now() - 60000)]]);
  const ctx6 = {
    ...ctx, fetch: fetch6,
    store: { data: data6, put: (k, e) => { data6[k] = e; }, saveLocal() {}, get: (k, f) => (data6[k] ? data6[k].v : f) },
    viewers: { list: () => data6.viewers.v, current: () => ({ id: "main" }) },
    localStorage: { getItem: (k) => (local6.has(k) ? local6.get(k) : null), setItem: (k, v) => local6.set(k, String(v)), removeItem: (k) => local6.delete(k) },
  };
  const sync6 = vm.runInNewContext(`${consts}\n${merge}\n${sync}\ncloudSync`, ctx6);
  for (const k of Object.keys(data6)) sync6.dirty.add(k);
  await sync6.run();
  assert.deepEqual(refused6, ["Not something dx.bi syncs: statsHidden:main"], "refused by name");
  assert.ok(sync6.unknownKeys.has("statsHidden:main"), "the key the older service refused is set aside");
  assert.equal(sync6.failures, 0, "not counted as the service being down");
  await sync6.run();
  assert.deepEqual([...sent6[1]].sort(), ["hidden:main", "progress:main", "viewers"], "the viewer's other keys still go");
  assert.equal(sync6.dirty.size, 0, "nothing is left waiting");
  assert.deepEqual(data6["statsHidden:main"].v, hiddenFromStats, "the titles hidden from stats stay on the device as they were");
  console.log("PASS an older sync service sets titles hidden from stats aside and syncs the rest");
}
rmSync(dir, { recursive: true, force: true });
