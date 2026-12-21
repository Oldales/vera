import assert from "node:assert/strict";
import { test } from "node:test";
import { createSyncVault } from "../../sync/vault.mjs";
function device(remote = async () => [], save) {
  const keys = new Map(); let account = "family";
  const vault = createSyncVault({ readKey: id => keys.get(id), saveKey: save || ((id, key) => keys.set(id, key)), currentAccount: () => account, readRemote: remote });
  return { vault, keys, switchTo: id => { account = id; } };
}
const entries = () => [{ k: "settings", t: 4, v: { tmdbKey: { v: "synthetic-tmdb", at: 2 }, mdblistKey: { v: "synthetic-mdb", at: 3 }, tvdbKey: { v: "synthetic-tvdb", at: 3 }, forYou: { v: true, at: 1 } } }];
test("two devices recover identical API keys; uploads contain neither API nor recovery plaintext", async () => {
  const a = device(), key = a.vault.generate(); assert.equal(key.length, 43);
  await a.vault.configure("family", key); const encrypted = await a.vault.encode("family", entries());
  const wire = JSON.stringify(encrypted); assert.ok(!wire.includes("synthetic-")); assert.ok(!wire.includes(key));
  assert.equal(encrypted[0].v.forYou.v, true);
  const b = device(async () => encrypted); await b.vault.configure("family", key);
  assert.deepEqual(await b.vault.decode("family", encrypted), entries());
  assert.notEqual((await a.vault.encode("family", entries()))[0].v.tmdbKey.v.iv, encrypted[0].v.tmdbKey.v.iv);
});
test("wrong keys, modified revision and swapped accounts fail without persisting a key", async () => {
  const a = device(), key = a.vault.generate(); await a.vault.configure("family", key);
  const encrypted = await a.vault.encode("family", entries()), b = device(async () => encrypted);
  await assert.rejects(b.vault.configure("family", b.vault.generate()), /wrong|damaged/); assert.equal(b.keys.size, 0);
  await b.vault.configure("family", key);
  const tampered = structuredClone(encrypted); tampered[0].v.tmdbKey.at++;
  await assert.rejects(b.vault.decode("family", tampered), /wrong|damaged/);
  b.switchTo("other"); b.keys.set("other", key);
  await assert.rejects(b.vault.decode("other", encrypted), /wrong|damaged/);
});
test("locked devices do not receive ciphertext as a usable API key", async () => {
  const a = device(); await a.vault.configure("family", a.vault.generate());
  const locked = device(); await assert.rejects(locked.vault.decode("family", await a.vault.encode("family", entries())), /recovery key/);
});
test("storage failure and account changes during setup do not enable encryption", async () => {
  const blocked = device(undefined, () => { throw new Error("storage blocked"); });
  await assert.rejects(blocked.vault.configure("family", blocked.vault.generate()), /storage blocked/);
  assert.equal(blocked.vault.current("family"), "");
  let release; const gate = new Promise(r => { release = r; });
  const moved = device(async () => { await gate; return []; });
  const attempt = moved.vault.configure("family", moved.vault.generate()); moved.switchTo("other"); release();
  await assert.rejects(attempt, /Account changed/); assert.equal(moved.keys.size, 0);
});
test("malformed recovery keys rejected and key material is scoped to an account", async () => {
  const a = device(); await assert.rejects(a.vault.configure("family", "1234"), /43-character/);
  await a.vault.configure("family", a.vault.generate());
  assert.equal(a.vault.current("other"), "");
});
test("configured vault rejects server-injected plaintext credentials while allowing initial migration configure", async () => {
  const injected = [{ k: "settings", t: 9, v: { tmdbKey: { v: "attacker-plain-tmdb", at: 9 }, forYou: { v: true, at: 1 } } }];
  const a = device(async () => injected), key = a.vault.generate();
  // Initial configure against legacy plaintext remote still succeeds so migration can proceed.
  assert.equal(await a.vault.configure("family", key), true);
  // Once configured, decode() must reject server-injected non-empty plaintext for every credential key.
  for (const field of ["tmdbKey", "mdblistKey", "tvdbKey", "veraOpenRouterKey"]) {
    const payload = [{ k: "settings", t: 10, v: { [field]: { v: `injected-${field}`, at: 10 }, forYou: { v: false, at: 2 } } }];
    await assert.rejects(a.vault.decode("family", payload), /unencrypted API key/);
  }
  // An unconfigured device (key === null) continues to decode non-encrypted settings normally.
  const plainDev = device();
  assert.deepEqual(await plainDev.vault.decode("family", injected), injected);
});
