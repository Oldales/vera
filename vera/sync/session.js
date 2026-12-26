// Vera's account session and the one way the page talks to Vera's Worker.
//
// createAccountSession: who is signed in, a monotonic account epoch, and the reset registry. Each subsystem
// registers what it forgets when the Stremio account changes or signs out (onAccountSwitch, next to its own
// definition), and cloudSync.switchAccount runs reset(): the epoch moves on first, so anything on its way for the
// last account sees it changed, then every hook runs, phase by phase, in the order it registered.
//
// createWorkerTransport: the Worker's endpoint (/sync, /share, /log, read when asked), its auth header, and the
// account-drift guard before and after each request. Only that is shared: cloudSync, vera/sync/share.js and
// vera/sync/log-client.js keep their own retry, receipt, lock and queue rules.

// The order a reset runs in. storage: the store's account-scoped keys and caches (what the rest reads again).
// state: each subsystem's in-memory caches and timers. views: what re-derives from them (the library, parental
// restrictions). settings: the account's settings back to defaults. persist: the store written to disk at once.
export const ACCOUNT_PHASES = Object.freeze(["storage", "state", "views", "settings", "persist"]);

// What a request finds when the account (or its epoch) changed while it was on its way.
export function accountDrift(message = "Account changed. Try again.") {
  return Object.assign(new Error(message), { name: "AccountDriftError", reason: "accountChanged" });
}
export const isAccountDrift = (err) => !!err && err.name === "AccountDriftError" && err.reason === "accountChanged";

// Validate and normalize a user-entered sync server address (HTTPS-only, trailing /sync).
// Empty string "" selects the built-in default; "off" explicitly disables sync (distinct from "").
export function normalizeSyncEndpoint(raw) {
  const trimmed = String(raw == null ? "" : raw).trim();
  if (!trimmed) return { ok: true, value: "" };
  if (trimmed.toLowerCase() === "off") return { ok: true, value: "off" };
  if (/\s/.test(trimmed)) return { ok: false, error: "Sync server URL must be a valid https:// address." };
  const m = /^([a-z][a-z\d+.-]*):\/\/([^/?#]+)(\/[^?#]*)?([?#].*)?$/i.exec(trimmed);
  if (!m) return { ok: false, error: "Sync server URL must start with https://." };
  if (m[1].toLowerCase() !== "https") return { ok: false, error: "Sync server URL must use https://." };
  const authority = m[2];
  if (!authority || authority.includes("@")) return { ok: false, error: "Sync server URL must not include credentials." };
  if (m[4]) return { ok: false, error: "Sync server URL must not include a query string or fragment." };
  const path = (m[3] || "").replace(/\/+$/, "");
  const normalizedPath = /\/sync$/i.test(path) ? path.replace(/\/sync$/i, "/sync") : `${path}/sync`;
  const value = `https://${authority}${normalizedPath}`;
  if (typeof URL === "function") {
    try {
      const parsed = new URL(value);
      if (parsed.protocol !== "https:" || !parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash) {
        return { ok: false, error: "Sync server URL must be a valid https:// address." };
      }
    } catch {
      return { ok: false, error: "Sync server URL must be a valid https:// address." };
    }
  }
  return { ok: true, value };
}

// Two-layer sync endpoint resolution (proved in vera/proofs/SyncEndpointSpec.lean):
// distinct "default" ("") vs "disabled" (enabled === false or stored === "off") vs custom https:// URL.
export function resolveSyncEndpoint({ enabled = true, stored = "", builtIn = "" } = {}) {
  if (enabled === false) return "";
  const s = String(stored == null ? "" : stored).trim();
  if (s.toLowerCase() === "off") return "";
  if (s) {
    const parsed = normalizeSyncEndpoint(s);
    return parsed.ok && parsed.value && parsed.value !== "off" ? parsed.value : "";
  }
  const d = String(builtIn == null ? "" : builtIn).trim();
  if (!d) return "";
  const parsed = normalizeSyncEndpoint(d);
  return parsed.ok && parsed.value && parsed.value !== "off" ? parsed.value : "";
}

export function createAccountSession({ readAuth, phases = ACCOUNT_PHASES } = {}) {
  if (typeof readAuth !== "function") throw new TypeError("createAccountSession needs readAuth()");
  const hooks = new Map(phases.map((phase) => [phase, []]));
  let epoch = 0;
  return {
    get epoch() { return epoch; },
    // Bump the session epoch without wiping account storage (e.g. sync endpoint change rejects stale in-flight replies).
    bumpEpoch() {
      epoch += 1;
      return epoch;
    },
    // { key, id, self } of the signed-in Stremio account, or null
    auth() { return readAuth() || null; },
    // The signed-in account with the epoch it was read in: what a request carries and is checked against
    snapshot() {
      const auth = readAuth();
      return auth ? { ...auth, epoch } : null;
    },
    // Still the same account (id and session key) in the same epoch. A Stremio profile of the same account (self) is
    // the same account: its sync, shares and log are the account's.
    isCurrent(snapshot) {
      if (!snapshot || snapshot.epoch !== epoch) return false;
      const auth = readAuth();
      return !!auth && auth.id === snapshot.id && auth.key === snapshot.key;
    },
    // fn({ signOut, reason, epoch }) runs on every reset. Names are unique, so a module evaluated twice fails loudly
    // instead of resetting twice. Returns a function that unregisters it.
    onAccountSwitch(name, fn, { phase = "state" } = {}) {
      if (typeof name !== "string" || !name) throw new TypeError("onAccountSwitch needs a name");
      if (typeof fn !== "function") throw new TypeError(`onAccountSwitch(${name}) needs a function`);
      const list = hooks.get(phase);
      if (!list) throw new RangeError(`onAccountSwitch(${name}): unknown phase ${phase}`);
      for (const each of hooks.values()) if (each.some((h) => h.name === name)) throw new Error(`onAccountSwitch(${name}) is already registered`);
      const hook = { name, fn };
      list.push(hook);
      return () => {
        const at = list.indexOf(hook);
        if (at >= 0) list.splice(at, 1);
      };
    },
    // "phase:name" in the order reset() runs them
    registered() {
      return phases.flatMap((phase) => hooks.get(phase).map((h) => `${phase}:${h.name}`));
    },
    // Forget the last account. Every hook runs even when one throws (one broken cache must not leave the rest of
    // the last account's data behind); the failures are thrown together afterwards.
    reset({ signOut = false, reason } = {}) {
      epoch += 1;
      const context = Object.freeze({ signOut: !!signOut, reason: reason || (signOut ? "signOut" : "switch"), epoch });
      const failures = [];
      for (const phase of phases) {
        for (const hook of [...hooks.get(phase)]) {
          try { hook.fn(context); } catch (error) { failures.push({ phase, name: hook.name, error }); }
        }
      }
      if (failures.length) {
        throw Object.assign(
          new AggregateError(failures.map((f) => f.error), `Account reset failed in ${failures.map((f) => `${f.phase}:${f.name} (${f.error && f.error.message})`).join(", ")}`),
          { failures },
        );
      }
      return context;
    },
  };
}

// The body with the session first ({"auth":"<key>",…): the Worker finds it there without reading the rest. null: this
// body or key can't carry it.
function sessionInBody(body, key) {
  if (typeof body !== "string" || !body.startsWith("{") || !/^[\x21\x23-\x5b\x5d-\x7e]{1,200}$/.test(key)) return null;
  const rest = body.slice(1).trimStart();
  return `{"auth":"${key}"${rest.startsWith("}") ? "" : ","}${rest}`;
}

// endpoint(): the Worker's /sync address, read on every request (tests that run a slice of the plugin have none).
// session: the AccountSession whose isCurrent() is the default drift guard.
// takesBody(): the service has said it reads the session from the body (cloudSync.service). Then a request is one a browser
// sends as it is: with an Authorization header it first asks for permission, a second request each time. forgetBody():
// that service no longer does (put back to an older version), so this request and the next ones use the header.
// Proved in vera/proofs/SyncPaceSpec.lean (older_service_still_answers).
export function createWorkerTransport({ endpoint, fetch, session = null, timeout = (ms) => AbortSignal.timeout(ms), takesBody = () => false, forgetBody = () => {} } = {}) {
  if (typeof endpoint !== "function") throw new TypeError("createWorkerTransport needs endpoint()");
  if (typeof fetch !== "function") throw new TypeError("createWorkerTransport needs fetch()");
  const defaultGuard = session ? (s) => session.isCurrent(s) : null;
  return {
    // "/sync", "/share", "/log" on the Worker's own host. (Plain text, no URL: slices of the plugin run in node:vm
    // contexts without one.)
    url(path = "/sync") {
      const base = String(endpoint() || "");
      if (!base) throw new Error("Cloud sync is disabled.");
      if (!/\/sync$/.test(base)) throw new Error(`The sync service address must end in /sync: ${base}`);
      return base.replace(/\/sync$/, path);
    },
    headers(s) { return { "Content-Type": "application/json", Authorization: "Stremio " + s.key }; },
    // POST body to the Worker as s (an account snapshot: { key, id, ... }). guard(s) runs before the request and
    // after it (answered or failed): false means the account changed, and the request rejects with accountDrift (a
    // guard may also throw its own error). guard: null leaves the check to the caller. Otherwise a failed request
    // rejects as fetch does.
    async post(path, { session: s, body, timeoutMs = 0, signal, keepalive, guard = defaultGuard, before = true, after = true, drift } = {}) {
      if (!s || !s.key) throw accountDrift(drift);
      const check = () => { if (guard && guard(s) === false) throw accountDrift(drift); };
      if (before) check();
      const init = { method: "POST" };
      const sig = signal || (timeoutMs > 0 ? timeout(timeoutMs) : undefined);
      if (sig) init.signal = sig;
      if (keepalive !== undefined) init.keepalive = !!keepalive;
      const withHeader = () => fetch(this.url(path), { ...init, headers: this.headers(s), body });
      const inBody = takesBody() ? sessionInBody(body, s.key) : null;
      let response;
      try {
        response = inBody === null ? await withHeader() : await fetch(this.url(path), { ...init, headers: { "Content-Type": "text/plain" }, body: inBody });
        if (inBody !== null && response.status === 401) {
          forgetBody();
          if (before) check();
          response = await withHeader();
        }
      } catch (error) {
        if (after) check();
        throw error;
      }
      if (after) check();
      return response;
    },
  };
}
