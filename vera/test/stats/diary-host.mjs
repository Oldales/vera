// A device for the diary's tests: the host that vera/stats/*.js gets from the plugin (STATS_WIRING in vera/stats/manifest.mjs),
// with an IndexedDB, a localStorage, a clock and an account of its own.
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { createAccountSession, createWorkerTransport } from "../../sync/session.js";

globalThis.IDBKeyRange ??= IDBKeyRange;

export function diaryHost({ device = "phone", now = Date.now, account = "a", fetch = null, ...more } = {}) {
  let auth = account ? { id: account, key: `key-${account}` } : null;
  let factory = new IDBFactory();
  const local = new Map(), logged = [];
  const session = createAccountSession({ readAuth: () => auth });
  const endpoint = { url: "https://sync.example.test/sync" };
  const transport = createWorkerTransport({ endpoint: () => endpoint.url, fetch: (...args) => fetch(...args), session, timeout: () => undefined });
  const host = {
    accountSession: () => session,
    workerTransport: () => transport,
    indexedDB: () => factory,
    localStorage: () => ({
      getItem: (key) => local.get(key) ?? null, setItem: (key, value) => { local.set(key, String(value)); }, removeItem: (key) => { local.delete(key); },
    }),
    stats: () => ({ device: () => device, veraForget: () => {}, veraCutover: () => {}, veraBefore: () => null, veraOld: () => [] }),
    viewers: () => ({ current: () => ({ id: "main" }) }),
    settings: () => ({ watchStats: true }),
    now,
    fetch: (...args) => fetch(...args),
    dayKey: (date) => new Date(date).toISOString().slice(0, 10),
    log: (...args) => { logged.push(args.join(" ")); },
    ...more,
  };
  return {
    host, session, local, logged, endpoint,
    signIn(id) { auth = id ? { id, key: `key-${id}` } : null; },
    get databases() { return factory; },
    without() { factory = null; },
  };
}

/** Everything a store has, as { lines, meta }. */
export async function dump(factory, name) {
  const names = (await factory.databases()).map((one) => one.name).filter((one) => !name || one === name);
  if (!names.length) return null;
  const ask = (request) => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  const db = await ask(factory.open(names[0]));
  try {
    const tx = db.transaction(["lines", "meta"]);
    const [lines, meta] = await Promise.all([ask(tx.objectStore("lines").getAll()), ask(tx.objectStore("meta").getAll())]);
    return { lines, meta: new Map(meta.map(({ key, value }) => [key, value])) };
  } finally { db.close(); }
}
