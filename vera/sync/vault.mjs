// Client-only API-key envelopes. Recovery keys never belong in sync entries.
import { CREDENTIAL_KEYS } from "../core/credentials.js";

export function createSyncVault({ readKey, saveKey, currentAccount, readRemote, crypto = globalThis.crypto }) {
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
      return { ...r, v: new TextDecoder("utf-8", { fatal: true }).decode(plain) };
    } catch { throw new Error("Sync recovery key is wrong or encrypted data is damaged. Nothing was replaced."); }
  }
  return {
    fields,
    generate() { return b64(crypto.getRandomValues(new Uint8Array(32))); },
    current(account) { return readKey(account) || ""; },
    async configure(account, raw) {
      if (!account || currentAccount() !== account) throw new Error("Sign in to the intended account first.");
      raw = String(raw || "").trim();
      const key = await keyOf(raw), entries = await readRemote(account);
      for (const e of entries) if (e.k === "settings") for (const field of fields) if (e.v?.[field]) await decrypt(account, field, e.v[field], key, { allowPlaintext: true });
      if (currentAccount() !== account) throw new Error("Account changed. Recovery key was not saved.");
      // Durable save must succeed before the caller can start encrypting uploads.
      await saveKey(account, raw);
      return true;
    },
    async encode(account, entries) {
      const raw = readKey(account), key = raw ? await keyOf(raw) : null;
      const out = [];
      for (const e of entries) {
        if (e.k !== "settings" || !key) { out.push(e); continue; }
        const v = { ...e.v };
        for (const field of fields) if (v[field]) {
          const r = v[field];
          if (typeof r.v !== "string" || text(r.v).length > 8192) throw new Error("Invalid API key for encrypted sync.");
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(account, field, r.at), tagLength: 128 }, key, text(r.v));
          v[field] = { ...r, v: { enc: 1, iv: b64(iv), ciphertext: b64(new Uint8Array(ciphertext)) } };
        }
        out.push({ ...e, v });
      }
      return out;
    },
    async decode(account, entries) {
      const raw = readKey(account), key = raw ? await keyOf(raw) : null, out = [];
      for (const e of entries) {
        if (e.k !== "settings") { out.push(e); continue; }
        const v = { ...e.v };
        for (const field of fields) if (v[field]) v[field] = await decrypt(account, field, v[field], key);
        out.push({ ...e, v });
      }
      return out;
    },
  };
}
