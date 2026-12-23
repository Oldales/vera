// Client-only API-key envelopes. Recovery keys never belong in sync entries.
import { CREDENTIAL_KEYS } from "../core/credentials.js";

// now: the service's time (this device's own clock may be days off, and the service refuses a time a day ahead)
export function createSyncVault({ readKey, saveKey, currentAccount, readRemote, now = () => Date.now(), crypto = globalThis.crypto }) {
  const fields = [...CREDENTIAL_KEYS];
  // Unencrypted viewer sync does not need browser crypto/encoding APIs.
  const text = value => new TextEncoder().encode(value);
  const b64 = bytes => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  const unb64 = value => {
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid encrypted sync format.");
    const result = Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
    if (b64(result) !== value) throw new Error("Invalid encrypted sync format.");
    return result;
  };
  const keyOf = async raw => {
    const bytes = unb64(raw);
    if (bytes.length !== 32) throw new Error("Enter the original 43-character sync recovery key.");
    return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
  };
  const aad = (account, field, at) => text(JSON.stringify(["vera-api-key", 1, account, field, at]));
  const encrypted = value => value && typeof value === "object" && value.enc === 1;
  // (an older Vera sealed empty API keys too: 16 bytes, the tag alone, whatever the recovery key)
  const emptyEnvelope = r => !!r && encrypted(r.v) && String(r.v.ciphertext).length === 22;
  // An empty one left by a start over that had no copy of the API key (vacant) isn't one taken out: another device's copy
  // still counts (syncMerge.settings). It is told by its IV, made from what is public of it, so the service and an older
  // Vera see an ordinary empty one. (Nothing but the empty text is ever sealed with that IV.)
  const vacantIv = async (account, field, at) =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", text(JSON.stringify(["vera-start-over", 1, account, field, at])))).slice(0, 12);
  const isVacant = async (account, field, r) => emptyEnvelope(r) && r.v.iv === b64(await vacantIv(account, field, r.at));
  const seal = async (account, field, { vacant, ...r }, key) => {
    if (typeof r.v !== "string" || text(r.v).length > 8192) throw new Error("Invalid API key for encrypted sync.");
    const iv = vacant && r.v === "" ? await vacantIv(account, field, r.at) : crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(account, field, r.at), tagLength: 128 }, key, text(r.v));
    return { ...r, v: { enc: 1, iv: b64(iv), ciphertext: b64(new Uint8Array(ciphertext)) } };
  };
  async function decrypt(account, field, r, key, { allowPlaintext = false } = {}) {
    if (!encrypted(r.v)) {
      if (key && !allowPlaintext && typeof r.v === "string" && r.v !== "") {
        throw new Error("Encrypted sync received an unencrypted API key. Nothing was replaced.");
      }
      return r;
    }
    if (!key) throw new Error("Enter this account's sync recovery key to sync API keys.");
    try {
      const iv = unb64(r.v.iv), ciphertext = unb64(r.v.ciphertext);
      if (iv.length !== 12 || ciphertext.length < 16 || ciphertext.length > 16384) throw new Error("envelope");
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: aad(account, field, r.at), tagLength: 128 }, key, ciphertext);
      return { ...r, v: new TextDecoder("utf-8", { fatal: true }).decode(plain), ...(await isVacant(account, field, r) ? { vacant: true } : {}) };
    } catch { throw new Error("Sync recovery key is wrong or encrypted data is damaged. Nothing was replaced."); }
  }
  return {
    fields,
    generate() { return b64(crypto.getRandomValues(new Uint8Array(32))); },
    current(account) { return readKey(account) || ""; },
    // The recovery key must open something of what the account has (or it has nothing): one that opens none of it is
    // refused, and each one that sealed something there is let in, so two keys in use can't lock each other out. What it
    // doesn't open is left as it is, save what is known all the same, which saveKey gets as { field: { v, at } } to seal
    // again: an empty one, and one this device's key until now opens. Proved in vera/proofs/SyncEndpointSpec.lean
    // (wrong_key_refused, no_key_locked_out, saved_key_opens_known, unknown_stays).
    async configure(account, raw) {
      if (!account || currentAccount() !== account) throw new Error("Sign in to the intended account first.");
      raw = String(raw || "").trim();
      const key = await keyOf(raw), stored = (await readRemote(account)).find(e => e.k === "settings")?.v || {};
      const present = readKey(account) ? await keyOf(readKey(account)) : null;
      const known = {};
      let opened = 0, wrong = null;
      for (const field of fields) {
        const r = stored[field];
        if (!encrypted(r?.v)) continue;
        try { await decrypt(account, field, r, key); opened++; continue; } catch (err) { wrong ||= err; }
        if (emptyEnvelope(r)) known[field] = { v: "", at: r.at, ...(await isVacant(account, field, r) ? { vacant: true } : {}) };
        else if (present) await decrypt(account, field, r, present).then(open => { known[field] = open; }, () => {});
      }
      if (wrong && !opened) throw wrong;
      if (currentAccount() !== account) throw new Error("Account changed. Recovery key was not saved.");
      // Durable save must succeed before the caller can start encrypting uploads.
      await saveKey(account, raw, known);
      return true;
    },
    // A new recovery key when the old one is lost: every envelope the account has is replaced by one under the new key,
    // later than it: this device's own API key, or an empty one where it has none (vacant, unless the API key was taken
    // out, here or there). The key is saved only once the service has them. Proved in
    // vera/proofs/SyncEndpointSpec.lean (start_over_replaces, start_over_accepted, start_over_loses_no_copy).
    async startOver(account, raw, values, send) {
      if (!account || currentAccount() !== account) throw new Error("Sign in to the intended account first.");
      raw = String(raw || "").trim();
      const key = await keyOf(raw), stored = (await readRemote(account)).find(e => e.k === "settings")?.v || {};
      const plain = {}, sealed = {};
      for (const field of fields) {
        const mine = values?.[field], has = typeof mine?.v === "string" && mine.v !== "", there = stored[field];
        if (!has && !encrypted(there?.v)) continue;
        const was = Number(there?.at) || 0;
        const removed = (mine?.v === "" && !mine.vacant && Number(mine.at) > was) || (was > 0 && emptyEnvelope(there) && !(await isVacant(account, field, there)));
        plain[field] = { v: has ? mine.v : "", at: Math.max(now(), was + 1), ...(has || removed ? {} : { vacant: true }) };
        sealed[field] = await seal(account, field, plain[field], key);
      }
      if (currentAccount() !== account) throw new Error("Account changed. Recovery key was not saved.");
      if (Object.keys(sealed).length) await send(sealed);
      if (currentAccount() !== account) throw new Error("Account changed. Recovery key was not saved.");
      await saveKey(account, raw, {});
      return plain;
    },
    async encode(account, entries) {
      const raw = readKey(account), key = raw ? await keyOf(raw) : null;
      const out = [];
      for (const e of entries) {
        if (e.k !== "settings" || !key) { out.push(e); continue; }
        const v = { ...e.v };
        for (const field of fields) if (v[field]) v[field] = await seal(account, field, v[field], key);
        out.push({ ...e, v });
      }
      return out;
    },
    // (left: a Map given by the sync. An API key that can't be opened, or came unencrypted, is then left out on its own
    // and noted there, "sealed" or "plain", and the rest is read; without it, the first one throws)
    async decode(account, entries, left = null) {
      const raw = readKey(account), key = raw ? await keyOf(raw) : null, out = [];
      for (const e of entries) {
        if (e.k !== "settings") { out.push(e); continue; }
        const v = { ...e.v };
        for (const field of fields) if (v[field]) {
          try { v[field] = await decrypt(account, field, v[field], key); }
          catch (err) {
            if (!left) throw err;
            // (an empty one only matters to a device with a recovery key: the account has another one by now)
            if (key || !emptyEnvelope(v[field])) left.set(field, encrypted(v[field].v) ? "sealed" : "plain");
            delete v[field];
          }
        }
        out.push({ ...e, v });
      }
      return out;
    },
  };
}
