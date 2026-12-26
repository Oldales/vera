  // Vera Share your setup v2 (proved in vera/proofs/ShareSetupSpec.lean):
  // Zero-plaintext E2EE setup sharing with Vaudenay Commit-then-Reveal SAS:
  // - Raw 8-character pairing code never leaves the client (server only sees a weekly-salted PBKDF2 lookup ID).
  // - Owner commits `ownerCommit = SHA-256("vera-share-commit-v2|" || ownerPub || ownerNonce)` before `memberPub` exists,
  //   pins `memberPub` before calling `reveal(ownerPub, ownerNonce)`, and member verifies commitment + pinned `ownerPub`.
  // - 6-digit SAS bound to `(rawCode, ownerPub, memberPub, ownerNonce)` cannot be ground online or offline.
  // - ECDH P-256 + HKDF-SHA256(salt=rawCode, info=ownerCommit) + AES-GCM-256 encrypts every setup client-side.
  // - Owner verifies claimer's masked email + SAS and taps Approve before any ciphertext is uploaded.
  // - Links enforce monotonic `keep`, immutable `allowHome`/`allowSettings` scope, monotonic update revisions,
  //   member-initiated disconnect, SHA-256 borrowed-addon hashes, and zero API-key sharing.
  const veraShare = {
    get endpoint() { return workerTransport.url("/share"); },
    ALPHABET: "ABCDEFGHJKLMNPQRSTUVWXYZ23456789",
    // Personal / AI-billing settings never shared (API keys are also never shared).
    PERSONAL: ["veraAiStreamCheck", "veraAiModel", "veraAiBillboard", "veraAiPosterCheck"],
    OPTIONS: { home: true, settings: true, keep: true },
    OFFICIAL_ADDON_HOSTS: {
      "com.linvo.cinemeta": "v3-cinemeta.strem.io",
      "org.stremio.watchhub": "watchhub.strem.io",
      "org.stremio.opensubtitlesv3": "opensubtitles-v3.strem.io",
      "org.stremio.local": "",
    },
    MANIFEST_KEYS: [
      "id", "version", "name", "description", "logo", "background",
      "types", "resources", "catalogs", "idPrefixes", "behaviorHints", "addonCatalogs", "config",
    ],
    MAX_HOME_BYTES: 32 * 1024,
    MAX_SETTINGS_BYTES: 16 * 1024,
    MAX_CIPHERTEXT_BYTES: 512 * 1024,
    // Decrypted setups waiting to be copied step by step: owner -> { owner, name, since, rev, viewer, keep, allowHome, allowSettings, offer, preview }
    taken: new Map(),
    preview: null,
    syncing: null,
    publishing: null,
    choosing: null,
    lastSent: new Map(), // (link → the newest update that went through)
    keyWrite: null,
    nextBgSync: 0,
    bgSession: "",
    turn: 0, // moves on with everything asked of /share: a sync answer from before it says nothing any more

    // Most accounts share nothing. The sync answer says so (api 3: `share`, { owner: this account shares with someone,
    // member: someone shares with it }), and sync() below then asks nothing of /share. Kept for the service that said it,
    // and only while syncing is on: with it off nothing would say when that changes. Proved in SyncPaceSpec.lean
    // (change_asks_again).
    TOLD: "vera.shareTold:",
    nothingShared(id = this._acctId()) {
      const service = cloudSync.service?.() || {};
      if (!(service.api >= 3) || !cloudSync.on?.()) return false;
      try { return localStorage.getItem(this.TOLD + id) === "0 " + service.at; } catch (_) { return false; }
    },
    noteNothingShared(nothing, id = this._acctId()) {
      try {
        if (nothing) localStorage.setItem(this.TOLD + id, "0 " + cloudSync.activeEndpoint());
        else localStorage.removeItem(this.TOLD + id);
      } catch (_) { /* storage may be blocked: asked as before */ }
    },
    // (undefined: the service left it out)
    heard(share, turn) {
      if (turn === this.turn) this.noteNothingShared(!!share && share.owner === false && share.member === false);
    },

    resetForAccount() {
      this.taken.clear();
      this.preview = null;
      this.syncing = null;
      this.publishing = null;
      this.choosing = null;
      this.nextBgSync = 0;
      this.bgSession = "";
    },

    resetForEndpoint() {
      this.resetForAccount();
      this.turn++;
      this.noteNothingShared(false);
      for (const k of [this.sentKey(), this.pendingInviteKey(), this.pendingClaimKey(), this.linkKeysKey()]) {
        try { localStorage.removeItem(k); } catch (_) { /* ignore */ }
      }
    },

    // ---- crypto helpers (WebCrypto PBKDF2 + ECDH P-256 + HKDF-SHA256 + AES-GCM-256) ----

    _normCode(raw) {
      const s = String(raw || "").toUpperCase().replace(/[\s-]/g, "");
      return /^[A-HJ-NP-Z2-9]{8}$/.test(s) ? s : "";
    },
    generateRawCode() {
      return Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => this.ALPHABET[b & 31]).join("");
    },
    _hex(bytes) {
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    },
    _b64u(bytes) {
      let bin = "";
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    },
    _unb64u(str) {
      if (typeof str !== "string" || !/^[A-Za-z0-9_-]+$/.test(str)) throw new Error("Invalid encrypted share format.");
      const padded = str.replaceAll("-", "+").replaceAll("_", "/");
      const bin = atob(padded);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      if (this._b64u(out) !== str) throw new Error("Invalid encrypted share format.");
      return out;
    },
    _utf8(text) { return new TextEncoder().encode(String(text)); },
    async sha256Hex(text) {
      const digest = await crypto.subtle.digest("SHA-256", this._utf8(text));
      return this._hex(new Uint8Array(digest));
    },
    _weekBucket(now = Date.now()) {
      return Math.floor(now / (7 * 86400000));
    },
    // Derive a 32-char hex server lookup ID from the 8-char code via weekly-salted PBKDF2-SHA256 so the raw code
    // never leaves the device and no permanent offline lookup table can map codeIds back to raw codes.
    async deriveCodeId(rawCode, week = this._weekBucket()) {
      const clean = this._normCode(rawCode);
      if (!clean) throw new Error("Type all 8 characters of the code.");
      const base = await crypto.subtle.importKey("raw", this._utf8(clean), "PBKDF2", false, ["deriveBits"]);
      const bits = await crypto.subtle.deriveBits(
        { name: "PBKDF2", hash: "SHA-256", salt: this._utf8(`vera-share-lookup-v2:w${week}`), iterations: 100000 },
        base,
        128,
      );
      return this._hex(new Uint8Array(bits));
    },
    generateNonce() {
      return this._b64u(crypto.getRandomValues(new Uint8Array(32)));
    },
    async computeCommit(ownerPub, ownerNonce) {
      return this.sha256Hex(`vera-share-commit-v2|${ownerPub}|${ownerNonce}`);
    },
    // 6-digit Short Authentication String bound to the committed Vaudenay transcript (rawCode, ownerPub, memberPub, ownerNonce).
    async deriveSas(rawCode, ownerPub, memberPub, ownerNonce) {
      const clean = this._normCode(rawCode);
      if (!clean || !ownerPub || !memberPub || !ownerNonce) return "";
      const digest = new Uint8Array(await crypto.subtle.digest(
        "SHA-256",
        this._utf8(`vera-share-sas-v2|${clean}|${ownerPub}|${memberPub}|${ownerNonce}`),
      ));
      const num = (((digest[0] << 24) | (digest[1] << 16) | (digest[2] << 8) | digest[3]) >>> 0) % 1000000;
      const digits = String(num).padStart(6, "0");
      return `${digits.slice(0, 3)} ${digits.slice(3)}`;
    },
    async generateKeyPair() {
      const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
      const pubRaw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
      const privJwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
      return { pub: this._b64u(pubRaw), privJwk };
    },
    async deriveLinkKey(privJwk, peerPubB64, rawCode, ownerCommit = "") {
      const clean = this._normCode(rawCode);
      if (!clean) throw new Error("Invalid pairing code.");
      const peerBytes = this._unb64u(peerPubB64);
      if (peerBytes.length !== 65 || peerBytes[0] !== 4) throw new Error("Invalid pairing key.");
      const [privKey, peerKey] = await Promise.all([
        crypto.subtle.importKey("jwk", privJwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]),
        crypto.subtle.importKey("raw", peerBytes, { name: "ECDH", namedCurve: "P-256" }, false, []),
      ]);
      const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: peerKey }, privKey, 256);
      const hkdfKey = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
      const bits = await crypto.subtle.deriveBits(
        { name: "HKDF", hash: "SHA-256", salt: this._utf8(clean), info: this._utf8(`vera-share-v2|${clean}|${ownerCommit}`) },
        hkdfKey,
        256,
      );
      return this._b64u(new Uint8Array(bits));
    },
    async encryptEnvelope(rawKeyB64, aadParts, payloadObj) {
      const keyBytes = this._unb64u(rawKeyB64);
      if (keyBytes.length !== 32) throw new Error("Invalid share encryption key.");
      const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: this._utf8(JSON.stringify(aadParts)), tagLength: 128 },
        key,
        this._utf8(JSON.stringify(payloadObj)),
      );
      const ciphertext = this._b64u(new Uint8Array(ct));
      if (this._utf8(ciphertext).byteLength > this.MAX_CIPHERTEXT_BYTES) {
        throw new Error("Your setup is too big to share.");
      }
      return { iv: this._b64u(iv), ciphertext };
    },
    async decryptEnvelope(rawKeyB64, aadParts, envelope) {
      if (!envelope || typeof envelope.iv !== "string" || typeof envelope.ciphertext !== "string") {
        throw new Error("Missing encrypted setup.");
      }
      const keyBytes = this._unb64u(rawKeyB64);
      const iv = this._unb64u(envelope.iv);
      const ct = this._unb64u(envelope.ciphertext);
      if (keyBytes.length !== 32 || iv.length !== 12 || ct.length < 16) {
        throw new Error("Encrypted setup is damaged.");
      }
      const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["decrypt"]);
      let plain;
      try {
        plain = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv, additionalData: this._utf8(JSON.stringify(aadParts)), tagLength: 128 },
          key,
          ct,
        );
      } catch (_) {
        throw new Error("Couldn't decrypt this setup. Ask them for a new code.");
      }
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plain));
    },

    // ---- strict addon / Home / settings validation ----

    _isPublicHost(hostname) {
      if (typeof hostname !== "string") return false;
      const host = hostname.trim().toLowerCase().replace(/\.$/, "");
      if (!host || host.length > 120) return false;
      if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host)) return false;
      if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
      if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return false;
      return true;
    },
    _cleanManifest(raw) {
      const out = {};
      for (const k of this.MANIFEST_KEYS) {
        if (Object.prototype.hasOwnProperty.call(raw, k) && raw[k] !== undefined) out[k] = raw[k];
      }
      return out;
    },
    validateAddon(raw) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
      if (typeof raw.transportUrl !== "string" || raw.transportUrl.length > 4096) return null;
      if (!raw.manifest || typeof raw.manifest !== "object" || Array.isArray(raw.manifest)) return null;
      if (typeof raw.manifest.id !== "string" || !raw.manifest.id.trim() || raw.manifest.id.length > 200) return null;
      let parsed;
      try { parsed = new URL(raw.transportUrl); } catch (_) { return null; }
      if (parsed.protocol !== "https:") return null;
      if (parsed.username || parsed.password) return null;
      if (!/\/manifest\.json$/i.test(parsed.pathname)) return null;
      const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
      if (!this._isPublicHost(host)) return null;
      if (Object.prototype.hasOwnProperty.call(this.OFFICIAL_ADDON_HOSTS, raw.manifest.id)) {
        const expectedHost = this.OFFICIAL_ADDON_HOSTS[raw.manifest.id];
        if (!expectedHost || host !== expectedHost) return null;
      }
      return { transportUrl: raw.transportUrl, host, manifest: this._cleanManifest(raw.manifest), flags: {} };
    },
    sanitizeHome(raw) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
      const order = Array.isArray(raw.order)
        ? raw.order.filter((k) => typeof k === "string" && k.length <= 300).slice(0, 500)
        : [];
      const hidden = Array.isArray(raw.hidden)
        ? raw.hidden.filter((k) => typeof k === "string" && k.length <= 300).slice(0, 500)
        : [];
      const names = {};
      if (raw.names && typeof raw.names === "object" && !Array.isArray(raw.names)) {
        let count = 0;
        for (const [k, v] of Object.entries(raw.names)) {
          if (count >= 500) break;
          if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
          if (typeof k !== "string" || k.length > 300 || typeof v !== "string" || v.length > 100) continue;
          names[k] = v;
          count++;
        }
      }
      if (!order.length && !hidden.length && !Object.keys(names).length) return null;
      const out = { order, hidden, names };
      if (this._utf8(JSON.stringify(out)).byteLength > this.MAX_HOME_BYTES) return null;
      return out;
    },
    sanitizeSettingValue(key, value) {
      if (CREDENTIAL_KEYS.includes(key) || this.PERSONAL.includes(key)) return undefined;
      if (key === "billboardInterval") {
        const n = typeof value === "number" ? (Number.isInteger(value) ? value : NaN) : parseInt(String(value), 10);
        if (!Number.isFinite(n) || n < 0 || n > 120) return undefined;
        return String(n);
      }
      if (typeof DEFAULTS !== "undefined" && DEFAULTS && Object.prototype.hasOwnProperty.call(DEFAULTS, key)) {
        const def = DEFAULTS[key];
        if (typeof def === "boolean") return typeof value === "boolean" ? value : undefined;
        if (typeof def === "string") return typeof value === "string" && value.length <= 500 ? value : undefined;
        return undefined;
      }
      if (typeof value === "boolean") return value;
      if (typeof value === "number" && Number.isFinite(value)) return value;
      if (typeof value === "string" && value.length <= 500) return value;
      return undefined;
    },
    sanitizeSettings(raw) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
      const allowed = new Set(sharedSettings.keys());
      const out = {};
      for (const [k, v] of Object.entries(raw)) {
        if (!allowed.has(k) || CREDENTIAL_KEYS.includes(k) || this.PERSONAL.includes(k)) continue;
        const clean = this.sanitizeSettingValue(k, v);
        if (clean !== undefined) out[k] = clean;
      }
      if (!Object.keys(out).length) return null;
      if (this._utf8(JSON.stringify(out)).byteLength > this.MAX_SETTINGS_BYTES) return null;
      return out;
    },
    validateDecryptedOffer(raw, { allowHome = true, allowSettings = true } = {}) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.v !== 2 || typeof raw.keep !== "boolean") {
        throw new Error("That setup isn't valid.");
      }
      if (!Array.isArray(raw.addons) || !raw.addons.length || raw.addons.length > 100) {
        throw new Error("That setup has no valid addons.");
      }
      const addons = [];
      const seenUrls = new Set();
      const seenIds = new Set();
      for (const item of raw.addons) {
        const valid = this.validateAddon(item);
        if (!valid) throw new Error("This setup contains an unsafe or invalid addon link.");
        if (seenUrls.has(valid.transportUrl) || seenIds.has(valid.manifest.id)) {
          throw new Error("This setup contains duplicate addons.");
        }
        seenUrls.add(valid.transportUrl);
        seenIds.add(valid.manifest.id);
        addons.push({ transportUrl: valid.transportUrl, manifest: valid.manifest, flags: {} });
      }
      return {
        v: 2,
        keep: raw.keep,
        addons,
        home: allowHome ? this.sanitizeHome(raw.home) : null,
        settings: allowSettings ? this.sanitizeSettings(raw.settings) : null,
      };
    },

    // ---- session & local storage ----

    canManage() {
      const guard = (typeof restrict !== "undefined" && restrict)
        ? restrict
        : (typeof parental !== "undefined" ? parental : null);
      if (!guard) return true;
      const limit = typeof guard.kidsAge === "function" ? guard.kidsAge() : 0;
      return !limit || !!guard.unlocked;
    },
    requireManage() {
      if (!this.canManage()) {
        throw Object.assign(new Error("Share your setup needs the parental PIN on a kids profile."), { reason: "kidsBlocked" });
      }
    },

    session({ background = false } = {}) {
      const auth = cloudSync.auth();
      if (!auth || cloudSync.isSignedOutKey?.(auth.key)) {
        throw Object.assign(new Error("Sign in to Stremio first."), { reason: "signedOut" });
      }
      if (auth.self && auth.id && auth.self !== auth.id) {
        throw Object.assign(new Error("Only the main Stremio account can manage Share your setup."), { reason: "subProfileBlocked" });
      }
      if (!background) this.requireManage();
      cloudSync.claim?.();
      return { ...auth, epoch: accountSession.epoch, viewer: viewers.current().id, generation: sharedSettings.generation, background: !!background };
    },
    check(session) {
      const now = this.session({ background: !!(session && session.background) });
      if (now.id !== session.id || now.self !== session.self || now.key !== session.key || now.epoch !== session.epoch ||
          now.viewer !== session.viewer || now.generation !== session.generation) {
        throw Object.assign(new Error("Your account or profile changed. Open Share your setup again."), { reason: "accountChanged" });
      }
    },
    async ask(op, body = {}, session = this.session()) {
      this.turn++;
      if (op !== "pull" && op !== "links") this.noteNothingShared(false, session.id);
      const r = await (session.transport || workerTransport).post("/share", {
        session, body: JSON.stringify({ ...body, op }), timeoutMs: 20000,
        guard: (s) => this.check(s), before: op !== "unlock", after: op !== "unlock" && op !== "lock",
      });
      const data = await r.json().catch(() => null);
      if (op !== "unlock" && op !== "lock") this.check(session);
      if (!r.ok || !data) {
        throw Object.assign(new Error((data && data.error) || (r.status === 404 ? "Vera's server can't share setups yet." : `Vera's server answered ${r.status}.`)),
          { reason: (data && data.reason) || "", status: r.status });
      }
      return data;
    },

    failed(e) {
      return { error: (e && e.message) || "Something went wrong. Try again.", reason: (e && e.reason) || "" };
    },

    mask(email) {
      const at = typeof email === "string" ? email.lastIndexOf("@") : -1;
      return at > 0 ? email[0] + "••••" + email.slice(at) : "";
    },
    me() {
      try {
        const profile = JSON.parse(localStorage.getItem("profile") || "null");
        return { email: (profile && profile.auth && profile.auth.user && profile.auth.user.email) || "" };
      } catch (_) { return { email: "" }; }
    },
    myName() {
      const v = viewers.current();
      return ((v && v.name) || "").trim().slice(0, 40) || this.mask(this.me().email);
    },

    _acctId: () => (cloudSync.auth() || {}).id || "",
    optionsKey() { return "vera.shareOptions:" + this._acctId(); },
    sentKey() { return "vera.shareSent:" + this._acctId(); },
    pendingInviteKey() { return "vera.sharePending:" + this._acctId(); },
    pendingClaimKey() { return "vera.shareClaim:" + this._acctId(); },
    linkKeysKey() { return "vera.shareKeys:" + this._acctId(); },

    _readJson(key, fallback) {
      try {
        const parsed = JSON.parse(localStorage.getItem(key) || "null");
        return parsed && typeof parsed === "object" ? parsed : fallback;
      } catch (_) { return fallback; }
    },
    _writeJson(key, value) {
      try {
        if (value == null) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(value));
      } catch (_) { /* ignore */ }
    },

    _linkKeys() {
      const raw = this._readJson(this.linkKeysKey(), null);
      return {
        out: raw && raw.out && typeof raw.out === "object" ? { ...raw.out } : {},
        in: raw && raw.in && typeof raw.in === "object" ? { ...raw.in } : {},
      };
    },
    _saveLinkKey(dir, id, since, record) {
      const keys = this._linkKeys();
      const prefix = id + ":";
      for (const k of Object.keys(keys[dir])) if (k.startsWith(prefix)) delete keys[dir][k];
      if (record) keys[dir][prefix + since] = record;
      this._writeJson(this.linkKeysKey(), keys);
    },
    _getLinkRecord(dir, id, since) {
      const raw = this._linkKeys()[dir][`${id}:${since}`];
      if (!raw) return null;
      if (typeof raw === "string") return { key: raw, allowHome: true, allowSettings: true, keep: true, lastRev: 0 };
      return raw && typeof raw.key === "string" ? raw : null;
    },
    _recordAppliedRev(owner, since, rev) {
      const keys = this._linkKeys();
      const slot = `${owner}:${since}`;
      const raw = keys.in[slot];
      if (!raw || typeof raw !== "object") return;
      const next = Math.max(Number(raw.lastRev) || 0, Number(rev) || 0);
      if (next !== raw.lastRev) {
        keys.in[slot] = { ...raw, lastRev: next };
        this._writeJson(this.linkKeysKey(), keys);
      }
    },
    _reconcileLinkKeys(dir, activeSlots) {
      const keys = this._linkKeys();
      const keep = new Set(activeSlots);
      let changed = false;
      for (const k of Object.keys(keys[dir])) {
        if (!keep.has(k)) { delete keys[dir][k]; changed = true; }
      }
      if (changed) this._writeJson(this.linkKeysKey(), keys);
      if (dir === "out") {
        const sent = this._readJson(this.sentKey(), null);
        if (sent && typeof sent === "object") {
          let sentChanged = false;
          for (const k of Object.keys(sent)) {
            if (!keep.has(k)) { delete sent[k]; sentChanged = true; }
          }
          if (sentChanged) this._writeJson(this.sentKey(), sent);
        }
      }
    },
    _dropLinkKey(dir, id) {
      const keys = this._linkKeys();
      const prefix = id + ":";
      let changed = false;
      for (const k of Object.keys(keys[dir])) {
        if (k.startsWith(prefix)) { delete keys[dir][k]; changed = true; }
      }
      if (changed) this._writeJson(this.linkKeysKey(), keys);
    },

    options() {
      const saved = this._readJson(this.optionsKey(), null);
      const out = { ...this.OPTIONS };
      for (const k of Object.keys(this.OPTIONS)) if (saved && typeof saved[k] === "boolean") out[k] = saved[k];
      return out;
    },
    setOptions(next) {
      const out = this.options();
      for (const k of Object.keys(this.OPTIONS)) if (next && typeof next[k] === "boolean") out[k] = next[k];
      this._writeJson(this.optionsKey(), out);
      // (a full or closed storage: the switch goes back on screen, as nothing was saved)
      const kept = this.options();
      if (Object.keys(out).some((k) => kept[k] !== out[k])) throw new Error("Couldn't save that. Try again.");
      return out;
    },
    // What they get (ShareSetupSpec.lean): the switch is the choice, saved at once and never undone by a send that fails.
    // Kept links are told after the answer; what couldn't be sent goes out with a later sync.
    updateOptions(next) {
      let session, out;
      try {
        session = this.session();
        out = this.setOptions(next);
      } catch (e) { return Promise.resolve(this.failed(e)); }
      const send = async () => {
        try {
          this.check(session);
          // Only push if a kept link ALREADY authorized the toggled scope (never escalate addons-only links!)
          const links = await this.ask("links", {}, session);
          const relevant = links.links.filter((l) => l.keep && ((next?.home !== undefined && l.allowHome) || (next?.settings !== undefined && l.allowSettings)));
          if (relevant.length) await this.pushUpdates(relevant, session);
        } catch (e) {
          this.nextBgSync = 0; // the next look sends it, not one in 15 minutes
          log("sharing choice not sent yet", e && e.message);
        }
      };
      const queued = this.choosing ? this.choosing.then(send) : send();
      this.choosing = queued;
      queued.then(() => { if (this.choosing === queued) this.choosing = null; });
      return Promise.resolve(out);
    },

    async clearLegacyBorrowedKeys() {
      if (!settings.veraBorrowedKey) return;
      try {
        if (API && typeof API.saveSetting === "function") await API.saveSetting("veraBorrowedKey", "");
        settings.veraBorrowedKey = "";
        if (typeof persistSettings === "function") persistSettings();
      } catch (_) { /* ignore */ }
    },

    // ---- Stremio addon collection helpers ----

    async collection(session) {
      this.check(session);
      const r = await fetch("https://api.strem.io/api/addonCollectionGet", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "addonCollectionGet", authKey: session.key, update: true }), signal: AbortSignal.timeout(20000),
      });
      const j = await r.json().catch(() => null);
      this.check(session);
      const addons = j?.result?.addons;
      if (!r.ok || !Array.isArray(addons) || !addons.every(a => a && typeof a.transportUrl === "string" && typeof a.manifest?.id === "string")) {
        throw new Error("Couldn't read your addons from Stremio. Try again.");
      }
      return addons;
    },
    pullAddonsWait() {
      const { dispatch } = core();
      if (!dispatch) return null;
      let wait = null;
      if (typeof window !== "undefined" && typeof window.__veraOnCoreEvent === "function") {
        let off = null;
        let timer = null;
        let done = false;
        let finish = null;
        wait = new Promise((resolve) => {
          finish = () => {
            if (done) return;
            done = true;
            if (timer && typeof clearTimeout === "function") clearTimeout(timer);
            timer = null;
            if (off) { const u = off; off = null; try { u(); } catch (_) {} }
            resolve();
          };
          try {
            off = window.__veraOnCoreEvent((ev) => {
              if (!ev || ev.name !== "CoreEvent" || !ev.args) return;
              const name = ev.args.event;
              const src = ev.args.args && ev.args.args.source && ev.args.args.source.event;
              if (name === "AddonsPulledFromAPI" || name === "UserAddonsLocked" || (name === "Error" && (src === "AddonsPulledFromAPI" || src === "UserAddonsLocked"))) {
                finish();
              }
            });
          } catch (_) { finish(); }
          if (!done && typeof setTimeout === "function") timer = setTimeout(finish, 5000);
        });
        try {
          Promise.resolve(dispatch({ action: "Ctx", args: { action: "PullAddonsFromAPI" } })).catch(() => { if (finish) finish(); });
        } catch (_) {
          if (finish) finish();
          return null;
        }
        return wait;
      }
      try { Promise.resolve(dispatch({ action: "Ctx", args: { action: "PullAddonsFromAPI" } })).catch(() => {}); } catch (_) {}
      return null;
    },
    async setAddons(session, addons) {
      this.check(session);
      const r = await fetch("https://api.strem.io/api/addonCollectionSet", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "addonCollectionSet", authKey: session.key, addons }), signal: AbortSignal.timeout(20000),
      });
      const j = await r.json().catch(() => null);
      this.check(session);
      if (!r.ok || !j?.result || j.result.success === false) throw new Error("Stremio didn't confirm the addon update. Try again.");
      return { pullWait: this.pullAddonsWait() };
    },

    // ---- owner: build, makeCode, codeState, approve, deny, cancel, pushUpdates ----

    async build(session, waitForLock, optsOverride = null) {
      const { collection, added } = await this.withAddonLock({ summary: true }, session, async (lock) => {
        const collection = await this.collection(session);
        this.checkAddonLock(lock);
        return { collection, added: lock.added };
      }, waitForLock);
      this.check(session);
      const borrowed = new Set(added);
      const ownAddons = [];
      const seenIds = new Set();
      for (const a of collection) {
        const urlHash = await this.sha256Hex(a.transportUrl);
        if (borrowed.has(urlHash) || borrowed.has(a.transportUrl)) continue;
        const valid = this.validateAddon(a);
        if (!valid || seenIds.has(valid.manifest.id)) continue;
        seenIds.add(valid.manifest.id);
        ownAddons.push(valid);
      }
      if (!ownAddons.length) throw new Error("You have no shareable HTTPS addons.");
      const o = optsOverride || this.options();
      if (o.settings && store.get("veraSettingsReset", false)) {
        throw new Error("Vera is still loading this account's settings. Try again in a moment.");
      }
      const home = o.home ? this.sanitizeHome(homeLayout.data()) : null;
      const dropped = new Set(typeof cloudSync !== "undefined" && typeof cloudSync.droppedSettingFields === "function" ? cloudSync.droppedSettingFields() : []);
      const rawSettings = o.settings
        ? Object.fromEntries(sharedSettings.keys().filter((k) => !dropped.has(k)).map((k) => [k, settings[k]]))
        : null;
      const cleanSettings = o.settings ? this.sanitizeSettings(rawSettings) : null;
      const payload = {
        v: 2,
        keep: !!o.keep,
        home,
        settings: cleanSettings,
        addons: ownAddons.map((a) => ({ transportUrl: a.transportUrl, manifest: a.manifest, flags: {} })),
      };
      const preview = {
        name: this.myName(),
        keep: !!o.keep,
        home: !!home,
        settings: !!cleanSettings,
        addons: ownAddons.map((a) => ({
          name: String(a.manifest.name || "Unnamed addon").slice(0, 80),
          host: a.host,
          types: Array.isArray(a.manifest.types) ? a.manifest.types.filter((t) => typeof t === "string").slice(0, 6).map((t) => t.slice(0, 30)) : [],
        })),
      };
      return { payload, preview };
    },
    hash(text) {
      let h = 0x811c9dc5;
      for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
      return (h >>> 0).toString(16) + ":" + text.length;
    },

    async _addonHashSet(addons) {
      return (await Promise.all((addons || []).map((a) => this.sha256Hex(a.transportUrl)))).sort();
    },

    async makeCode() {
      try {
        const session = this.session();
        const options = this.options();
        const { payload, preview } = await this.build(session, true, options);
        const addonHashes = await this._addonHashSet(payload.addons);
        const { pub: ownerPub, privJwk: ownerPrivJwk } = await this.generateKeyPair();
        const ownerNonce = this.generateNonce();
        const ownerCommit = await this.computeCommit(ownerPub, ownerNonce);
        this.check(session);
        const week = this._weekBucket();
        for (let attempt = 0; attempt < 4; attempt++) {
          const rawCode = this.generateRawCode();
          const codeId = await this.deriveCodeId(rawCode, week);
          try {
            // Vaudenay Commit-then-Reveal: only send ownerCommit (NEVER ownerPub or rawCode) when minting the code.
            const res = await this.ask("code", { codeId, ownerCommit, preview }, session);
            this._writeJson(this.pendingInviteKey(), {
              code: rawCode,
              codeId,
              week,
              ownerPub,
              ownerPrivJwk,
              ownerNonce,
              ownerCommit,
              expires: res.expires,
              options: { home: preview.home, settings: preview.settings, keep: preview.keep },
              addonHashes,
            });
            return { code: rawCode, expires: res.expires, now: res.now };
          } catch (e) {
            if (e.reason === "collision" && attempt < 3) continue;
            throw e;
          }
        }
        throw new Error("Couldn't make a code. Try again.");
      } catch (e) { return this.failed(e); }
    },

    // Owner pins memberPub locally BEFORE revealing (ownerPub, ownerNonce) so the server cannot grind SAS.
    async _ensureRevealed(pending, member, status, session) {
      if (!pending || !pending.ownerPub || !pending.ownerNonce || !member?.pub) return "";
      if (pending.pinnedMemberPub && pending.pinnedMemberPub !== member.pub) {
        throw new Error("Security check failed: the recipient's pairing key changed. Cancel this code and make a new one.");
      }
      if (!pending.pinnedMemberPub) {
        pending = {
          ...pending,
          pinnedMemberPub: member.pub,
          pinnedMemberId: member.id || "",
          pinnedMemberAt: member.at || 0,
        };
        this._writeJson(this.pendingInviteKey(), pending);
      }
      if (status === "claimed") {
        await this.ask("reveal", { codeId: pending.codeId, ownerPub: pending.ownerPub, ownerNonce: pending.ownerNonce }, session);
      }
      return this.deriveSas(pending.code, pending.ownerPub, pending.pinnedMemberPub, pending.ownerNonce);
    },

    async codeState(code) {
      try {
        const session = this.session();
        const clean = this._normCode(code);
        if (!clean) return { state: "ended", now: Date.now() };
        const pending = this._readJson(this.pendingInviteKey(), null);
        const codeId = pending && pending.code === clean && pending.codeId ? pending.codeId : await this.deriveCodeId(clean);
        const res = await this.ask("codeState", { codeId }, session);
        if ((res.state === "claimed" || res.state === "revealed") && res.member?.pub && pending && pending.code === clean) {
          const sas = await this._ensureRevealed(pending, res.member, res.state, session);
          return { ...res, state: "claimed", sas };
        }
        return res;
      } catch (e) { return this.failed(e); }
    },

    async approve(code, memberPub) {
      try {
        const session = this.session();
        const clean = this._normCode(code);
        let pending = this._readJson(this.pendingInviteKey(), null);
        if (!clean || !pending || pending.code !== clean || !pending.ownerPrivJwk || !pending.ownerPub || !pending.ownerNonce || !pending.ownerCommit || !pending.codeId) {
          throw new Error("This pairing key is only on the device that created the code. Make a new code here.");
        }
        const st = await this.ask("codeState", { codeId: pending.codeId }, session);
        if ((st.state !== "claimed" && st.state !== "revealed") || !st.member?.id || !st.member?.pub || !st.member?.at) {
          throw new Error("Nobody is waiting on that code anymore.");
        }
        await this._ensureRevealed(pending, st.member, st.state, session);
        pending = this._readJson(this.pendingInviteKey(), pending);
        const peerPub = typeof memberPub === "string" && memberPub ? memberPub : st.member.pub;
        if (peerPub !== st.member.pub || peerPub !== pending.pinnedMemberPub) {
          throw new Error("The pairing request changed. Cancel this code and make a new one.");
        }
        const lockedOpts = pending.options || this.options();
        const { payload } = await this.build(session, true, lockedOpts);
        if (Array.isArray(pending.addonHashes)) {
          const currentHashes = await this._addonHashSet(payload.addons);
          if (JSON.stringify(currentHashes) !== JSON.stringify(pending.addonHashes)) {
            throw new Error("Your addons changed since you made this code. Cancel it and make a new code.");
          }
        }
        const linkKey = await this.deriveLinkKey(pending.ownerPrivJwk, pending.pinnedMemberPub, clean, pending.ownerCommit);
        const aad = ["vera-share-v2", session.id, st.member.id, st.member.at, 1];
        const { iv, ciphertext } = await this.encryptEnvelope(linkKey, aad, payload);
        this.check(session);
        const res = await this.ask("approve", { codeId: pending.codeId, iv, ciphertext, name: this.myName() }, session);
        if (payload.keep && res.member && res.since) {
          this._saveLinkKey("out", res.member, res.since, {
            key: linkKey,
            allowHome: !!lockedOpts.home,
            allowSettings: !!lockedOpts.settings,
            keep: true,
          });
          const sent = this._readJson(this.sentKey(), {});
          sent[`${res.member}:${res.since}`] = this.hash(JSON.stringify([payload, this.myName()]));
          this._writeJson(this.sentKey(), sent);
        }
        this._writeJson(this.pendingInviteKey(), null);
        return res;
      } catch (e) { return this.failed(e); }
    },

    async deny(code) {
      try {
        const session = this.session();
        const clean = this._normCode(code);
        if (!clean) return { ok: true };
        const pending = this._readJson(this.pendingInviteKey(), null);
        const codeId = pending && pending.code === clean && pending.codeId ? pending.codeId : await this.deriveCodeId(clean);
        const res = await this.ask("deny", { codeId }, session);
        if (pending && pending.code === clean) this._writeJson(this.pendingInviteKey(), null);
        return res;
      } catch (e) { return this.failed(e); }
    },

    async cancel(code) {
      try {
        const session = this.session();
        const clean = this._normCode(code);
        if (!clean) return { ok: true };
        const pending = this._readJson(this.pendingInviteKey(), null);
        const codeId = pending && pending.code === clean && pending.codeId ? pending.codeId : await this.deriveCodeId(clean);
        const res = await this.ask("cancel", { codeId }, session);
        if (pending && pending.code === clean) this._writeJson(this.pendingInviteKey(), null);
        return res;
      } catch (e) { return this.failed(e); }
    },

    async stop(member) {
      try {
        const session = this.session();
        const res = await this.ask("stop", { member: String(member || "") }, session);
        this._dropLinkKey("out", String(member || ""));
        return res;
      } catch (e) { return this.failed(e); }
    },

    async turnOffKeep(member) {
      try {
        const session = this.session();
        const res = await this.ask("keep", { member: String(member || ""), keep: false }, session);
        this._dropLinkKey("out", String(member || ""));
        return res;
      } catch (e) { return this.failed(e); }
    },

    async pushUpdates(links, session) {
      const kept = (links || []).filter((l) => l.keep && this._getLinkRecord("out", l.id, l.since));
      if (!kept.length) return;
      const curOpts = this.options();
      const needHome = kept.some((l) => l.allowHome && this._getLinkRecord("out", l.id, l.since)?.allowHome && curOpts.home);
      const needSettings = kept.some((l) => l.allowSettings && this._getLinkRecord("out", l.id, l.since)?.allowSettings && curOpts.settings);
      const { payload: full } = await this.build(session, false, { home: needHome, settings: needSettings, keep: true });
      const name = this.myName();
      // (each on its own: a send that fails for one person must not lose what another is known to have)
      const had = (slot, digest) => {
        const sent = this._readJson(this.sentKey(), {});
        if (digest) sent[slot] = digest; else delete sent[slot];
        this._writeJson(this.sentKey(), sent);
      };
      for (const l of kept) {
        this.check(session);
        const rec = this._getLinkRecord("out", l.id, l.since);
        if (!rec) continue;
        const slot = `${l.id}:${l.since}`;
        const nextRev = (Number(l.rev) || 1) + 1;
        // Never send Home or settings to a link whose approved scope did not include them, nor something switched off
        // since the update was built (sendsHome in ShareSetupSpec.lean).
        const allowed = () => {
          const now = this.options();
          return {
            home: !!(l.allowHome && rec.allowHome && curOpts.home && now.home),
            settings: !!(l.allowSettings && rec.allowSettings && curOpts.settings && now.settings),
          };
        };
        let allow = allowed(), digest = "", sealed = null;
        for (;;) {
          const scopedPayload = {
            v: 2,
            keep: true,
            addons: full.addons,
            home: allow.home ? full.home : null,
            settings: allow.settings ? full.settings : null,
          };
          digest = this.hash(JSON.stringify([scopedPayload, name]));
          sealed = null;
          if (this._readJson(this.sentKey(), {})[slot] === digest) break;
          sealed = await this.encryptEnvelope(rec.key, ["vera-share-v2", session.id, l.id, l.since, nextRev], scopedPayload);
          this.check(session);
          // (sealing it takes a moment: sealed again without what was switched off in it)
          const now = allowed();
          if ((!allow.home || now.home) && (!allow.settings || now.settings)) break;
          allow = now;
        }
        if (!sealed) continue;
        had(slot, "");
        await this.ask("push", { member: l.id, since: l.since, rev: nextRev, iv: sealed.iv, ciphertext: sealed.ciphertext, name }, session);
        // (an older update's answer can come after a newer one's: it says nothing about what they have now)
        if (nextRev < (this.lastSent.get(slot) || 0)) continue;
        this.lastSent.set(slot, nextRev);
        had(slot, digest);
      }
    },

    // ---- member: peek, claim, claimState, step, disconnect ----

    async _verifyMemberOwnerReveal(pending, ownerPub, ownerNonce) {
      if (!pending || !pending.ownerCommit || !ownerPub || !ownerNonce) {
        throw new Error("Missing owner pairing key reveal.");
      }
      const computed = await this.computeCommit(ownerPub, ownerNonce);
      if (computed !== pending.ownerCommit) {
        throw new Error("Security check failed: the pairing key does not match its commitment.");
      }
      if (pending.ownerPub && (pending.ownerPub !== ownerPub || pending.ownerNonce !== ownerNonce)) {
        throw new Error("Security check failed: the owner's pairing key changed after verification.");
      }
    },

    async peek(code) {
      try {
        const session = this.session();
        const clean = this._normCode(code);
        if (!clean) throw new Error("Type all 8 characters of the code.");
        const now = Date.now();
        const week = this._weekBucket(now);
        const pending = this._readJson(this.pendingClaimKey(), null);
        const codeId = (pending && pending.code === clean && pending.codeId) || await this.deriveCodeId(clean, week);
        const nearBoundary = (now % (7 * 86400000)) < 25 * 60000;
        const altCodeId = nearBoundary ? await this.deriveCodeId(clean, week - 1) : "";
        this.preview = null;
        const p = await this.ask("peek", altCodeId ? { codeId, altCodeId } : { codeId }, session);
        if (!p.ownerCommit || !/^[0-9a-f]{64}$/.test(p.ownerCommit)) {
          throw new Error("That pairing code is missing its security commitment.");
        }
        const mine = (await this.collection(session)).map((a) => ({
          name: String(a.manifest.name || "Unnamed addon").slice(0, 80),
          types: Array.isArray(a.manifest.types) ? a.manifest.types.filter((t) => typeof t === "string").slice(0, 6) : [],
        }));
        const takenMatch = Array.from(this.taken.values()).find((t) => t.preview && t.preview.code === clean);
        if (pending && pending.code === clean && pending.ownerCommit && pending.ownerCommit !== p.ownerCommit) {
          throw new Error("Security check failed: this code's pairing commitment changed. Ask them for a new code.");
        }
        const canResume = !!(p.resumeStatus && ((pending && pending.code === clean && pending.memberPrivJwk && pending.ownerCommit === p.ownerCommit) || takenMatch));
        if (p.resumeStatus && !canResume) {
          throw Object.assign(new Error("This code was requested on another device. Ask them for a new one."), { reason: "ended" });
        }
        const matchedCodeId = p.matchedCodeId || codeId;
        this.preview = { code: clean, codeId: matchedCodeId, ownerCommit: p.ownerCommit, ...p, session };
        return {
          ...p,
          code: clean,
          ...(canResume && pending.sas ? { sas: pending.sas } : {}),
          mine,
          email: this.mask(this.me().email),
        };
      } catch (e) { return this.failed(e); }
    },

    async claim(code) {
      try {
        const clean = this._normCode(code);
        if (!clean) throw new Error("Type all 8 characters of the code.");
        const p = this.preview && this.preview.code === clean ? this.preview : null;
        const session = p ? p.session : this.session();
        this.check(session);
        const takenMatch = Array.from(this.taken.values()).find((t) => t.preview && t.preview.code === clean);
        if (takenMatch) {
          return { status: "approved", name: takenMatch.name, keep: takenMatch.keep, sas: "" };
        }
        const existing = this._readJson(this.pendingClaimKey(), null);
        const ownerCommit = (p && p.ownerCommit) || (existing && existing.code === clean && existing.ownerCommit) || "";
        if (!ownerCommit) throw new Error("Look up the code first before using it.");
        if (existing && existing.code === clean && existing.ownerCommit && existing.ownerCommit !== ownerCommit) {
          throw new Error("Security check failed: this code's pairing commitment changed. Ask them for a new code.");
        }
        const codeId = (p && p.codeId) || (existing && existing.code === clean && existing.codeId) || await this.deriveCodeId(clean);
        let kp;
        if (existing && existing.code === clean && existing.ownerCommit === ownerCommit && existing.memberPrivJwk && existing.memberPub) {
          kp = { pub: existing.memberPub, privJwk: existing.memberPrivJwk };
        } else {
          kp = await this.generateKeyPair();
        }
        this.check(session);
        const res = await this.ask("claim", {
          codeId,
          memberPub: kp.pub,
          viewer: session.viewer,
          name: this.myName(),
        }, session);
        if (res.ownerCommit !== ownerCommit) {
          throw new Error("Security check failed: the pairing commitment changed.");
        }
        let ownerPub = (existing && existing.code === clean && existing.ownerPub) || "";
        let ownerNonce = (existing && existing.code === clean && existing.ownerNonce) || "";
        let sas = (existing && existing.code === clean && existing.sas) || "";
        if (res.ownerPub && res.ownerNonce) {
          await this._verifyMemberOwnerReveal({ ownerCommit, ownerPub, ownerNonce }, res.ownerPub, res.ownerNonce);
          ownerPub = res.ownerPub;
          ownerNonce = res.ownerNonce;
          sas = await this.deriveSas(clean, ownerPub, kp.pub, ownerNonce);
        }
        this._writeJson(this.pendingClaimKey(), {
          code: clean,
          codeId,
          ownerCommit,
          memberPub: kp.pub,
          memberPrivJwk: kp.privJwk,
          ownerPub,
          ownerNonce,
          sas,
          name: res.name,
          keep: res.keep,
          peekHome: p ? !!p.home : (existing && existing.code === clean && existing.peekHome !== undefined ? !!existing.peekHome : true),
          peekSettings: p ? !!p.settings : (existing && existing.code === clean && existing.peekSettings !== undefined ? !!existing.peekSettings : true),
          viewer: session.viewer,
          expires: res.expires,
        });
        return { ...res, status: res.status === "revealed" ? "claimed" : res.status, sas };
      } catch (e) { return this.failed(e); }
    },

    async claimState(code, { background = false } = {}) {
      try {
        const session = this.session({ background });
        const clean = this._normCode(code);
        const pending = this._readJson(this.pendingClaimKey(), null);
        if (!clean || !pending || pending.code !== clean || !pending.memberPrivJwk || !pending.memberPub || !pending.ownerCommit || !pending.codeId) {
          // If already decrypted into `taken` for this code, return it directly on retry!
          for (const t of this.taken.values()) {
            if (t.preview && t.preview.code === clean) return { status: "approved", ...this.takenSummary(t) };
          }
          throw new Error("Look up the code again before using it.");
        }
        const r = await this.ask("claimState", { codeId: pending.codeId }, session);
        if (r.ownerCommit && r.ownerCommit !== pending.ownerCommit) {
          throw new Error("Security check failed: the pairing commitment changed.");
        }
        if (r.status === "claimed") {
          return { status: "claimed", sas: pending.sas || "", expires: r.expires, now: r.now };
        }
        if (r.status === "revealed") {
          await this._verifyMemberOwnerReveal(pending, r.ownerPub, r.ownerNonce);
          const sas = await this.deriveSas(clean, r.ownerPub, pending.memberPub, r.ownerNonce);
          if (!pending.ownerPub) {
            this._writeJson(this.pendingClaimKey(), { ...pending, ownerPub: r.ownerPub, ownerNonce: r.ownerNonce, sas });
          }
          return { status: "claimed", sas, expires: r.expires, now: r.now };
        }
        if (r.status !== "approved") return { ...r, sas: pending.sas || "" };
        await this._verifyMemberOwnerReveal(pending, r.ownerPub, r.ownerNonce);
        const pinnedPub = pending.ownerPub || r.ownerPub;
        const linkKey = await this.deriveLinkKey(pending.memberPrivJwk, pinnedPub, clean, pending.ownerCommit);
        const aad = ["vera-share-v2", r.owner, session.id, r.since, r.rev];
        const plain = await this.decryptEnvelope(linkKey, aad, r.envelope);
        const allowHome = !!(r.allowHome && pending.peekHome !== false);
        const allowSettings = !!(r.allowSettings && pending.peekSettings !== false);
        const offer = this.validateDecryptedOffer(plain, { allowHome, allowSettings });
        // Always save the link key until applied succeeds so an interrupted one-time copy recovers on next sync().
        this._saveLinkKey("in", r.owner, r.since, {
          key: linkKey,
          allowHome,
          allowSettings,
          keep: !!r.keep,
          lastRev: 0,
        });
        const setup = {
          owner: r.owner,
          name: r.name,
          since: r.since,
          rev: r.rev,
          keep: !!r.keep,
          allowHome,
          allowSettings,
          viewer: r.viewer || session.viewer,
          offer,
          preview: { code: clean, session },
        };
        this.taken.set(r.owner, setup);
        this._writeJson(this.pendingClaimKey(), null);
        return { status: "approved", ...this.takenSummary(setup) };
      } catch (e) { return this.failed(e); }
    },

    takenSummary(t) {
      return {
        owner: t.owner,
        name: t.name,
        addons: t.offer.addons.length,
        home: !!t.offer.home,
        settings: !!t.offer.settings,
        keep: !!t.offer.keep,
      };
    },

    async disconnect(owner, removeAddons = true) {
      try {
        const session = this.session();
        const target = String(owner || "");
        const res = await this.ask("disconnect", { owner: target, removeAddons: !!removeAddons }, session);
        this._dropLinkKey("in", target);
        if (res.mode === "stopped") {
          await this.sync();
        }
        return res;
      } catch (e) { return this.failed(e); }
    },

    async turnOffIncomingKeep(owner) {
      try {
        const session = this.session();
        const target = String(owner || "");
        const res = await this.ask("keep", { owner: target, keep: false }, session);
        this._dropLinkKey("in", target);
        return res;
      } catch (e) { return this.failed(e); }
    },

    // ---- addon / Home / settings copy with SHA-256 borrowed-addon accounting ----

    work(f) {
      return { owner: f.owner, since: f.since, rev: f.rev };
    },
    async withAddonLock(body, session, run, waitForLock = false) {
      const deadline = Date.now() + (waitForLock ? 10000 : 0);
      let started, lock;
      for (;;) {
        started = Date.now();
        try {
          lock = await this.ask("lock", body, session);
          break;
        } catch (e) {
          if (e.reason !== "busy" || Date.now() >= deadline) throw e;
          await new Promise(resolve => setTimeout(resolve, 500));
        }
      }
      const { token, complete } = lock;
      if (complete) return;
      try {
        this.check(session);
        return await run({ ...lock, started });
      } finally {
        try { await this.ask("unlock", { token }, session); } catch (_) { /* lock expires on server */ }
      }
    },
    checkAddonLock(lock) {
      if (Date.now() - lock.started > 90000) throw new Error("The share update timed out. Try again.");
    },
    async copyAddons(f, session, lock) {
      const work = { ...this.work(f), token: lock.token };
      const mine = await this.collection(session);
      const byUrl = new Map(mine.map(a => [a.transportUrl, a]));
      const hashOf = new Map();
      const getHash = async (url) => {
        if (!hashOf.has(url)) hashOf.set(url, await this.sha256Hex(url));
        return hashOf.get(url);
      };
      for (const a of mine) await getHash(a.transportUrl);
      for (const a of (f.offer?.addons || [])) await getHash(a.transportUrl);

      const before = new Set(lock.added);
      const shared = new Set(lock.other);
      const stopping = new Set(lock.stopping);
      const inSet = (set, url) => set.has(hashOf.get(url)) || set.has(url);
      const theirs = new Map((f.offer?.addons || []).map(a => [a.transportUrl, a]));

      const kept = mine.filter(a => !theirs.has(a.transportUrl) &&
        (!inSet(before, a.transportUrl) || inSet(shared, a.transportUrl) || a.flags?.protected));
      const borrowedHashes = [];
      for (const url of theirs.keys()) {
        if (!byUrl.has(url) || inSet(before, url) || inSet(shared, url) || inSet(stopping, url)) {
          borrowedHashes.push(hashOf.get(url));
        }
      }
      const first = Array.from(theirs.values(), a => byUrl.get(a.transportUrl) || { ...a, flags: {} });
      const next = [...first, ...kept];
      const changed = next.length !== mine.length || next.some((a, i) => a.transportUrl !== mine[i].transportUrl);

      if (!f.stopped) {
        const beforeHashes = lock.added.filter((x) => /^[0-9a-f]{64}$/.test(x));
        await this.ask("stage", { ...work, added: [...new Set([...beforeHashes, ...borrowedHashes])] }, session);
      }
      let pullWait = null;
      if (changed) {
        this.checkAddonLock(lock);
        pullWait = (await this.setAddons(session, next))?.pullWait || null;
      }
      if (f.stopped) {
        await this.ask("leave", work, session);
        return { changed, pullWait };
      }
      const { stopped } = await this.ask("record", { ...work, added: borrowedHashes }, session);
      return { changed, stopped, pullWait };
    },
    copyHome(offer, viewer) {
      const home = this.sanitizeHome(offer.home);
      if (!home) return;
      homeLayout.save({ order: home.order, hidden: home.hidden, names: home.names }, viewer);
    },
    async copySettings(offer, session, lock) {
      const values = this.sanitizeSettings(offer.settings);
      if (!values || !Object.keys(values).length) return;
      const deadline = Date.now() + 20000;
      while (sharedSettings.applying && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 100));
        this.check(session);
      }
      if (sharedSettings.applying || sharedSettings.loaded === false) {
        throw new Error("Vera is still loading this account's settings. Try again in a moment.");
      }
      this.checkAddonLock(lock);
      const had = store.get("settings", null) || {};
      const next = { ...had };
      const at = Date.now();
      let changed = false;
      for (const [k, v] of Object.entries(values)) {
        if (had[k]?.v === v) continue;
        next[k] = { v, at: Math.max(at, ((had[k] && Number(had[k].at)) || 0) + 1) };
        changed = true;
      }
      if (changed) store.set("settings", next);
      if ((await sharedSettings.apply()) === false || sharedSettings.failed) throw new Error("Vera couldn't save the settings. Try again.");
      this.check(session);
    },

    async step(owner, step) {
      const t = this.taken.get(owner);
      if (!t) return { error: "That setup isn't waiting any more. Type the code again." };
      try {
        const { session } = t.preview;
        this.check(session);
        if (!["addons", "home", "settings", "done"].includes(step)) return { error: "Unknown step." };
        if (step !== "addons" && !t.addonsDone) return { error: "Finish copying the addons first." };
        let pullWait = null;
        await this.withAddonLock(this.work(t), session, async (lock) => {
          this.checkAddonLock(lock);
          if (step === "addons") pullWait = (await this.copyAddons(t, session, lock))?.pullWait || null;
          if (step === "home" && t.allowHome !== false) this.copyHome(t.offer, t.viewer || session.viewer);
          if (step === "settings" && t.allowSettings !== false) await this.copySettings(t.offer, session, lock);
          if (step === "done") await this.ask("applied", { ...this.work(t), token: lock.token }, session);
        }, true);
        if (pullWait) {
          await pullWait.catch(() => {});
          this.check(session);
        }
        if (step === "addons") t.addonsDone = true;
        if (step === "done") {
          if (!t.keep) this._dropLinkKey("in", owner);
          else this._recordAppliedRev(owner, t.since, t.rev);
          this.taken.delete(owner);
        }
        return { ok: true };
      } catch (e) { return this.failed(e); }
    },

    // ---- background sync (Phone, TV, Desktop) ----

    async syncBackground() {
      try {
        await this.clearLegacyBorrowedKeys();
        const session = this.session({ background: true });
        if (Date.now() < this.nextBgSync && this.bgSession === session.key) return;
        this.bgSession = session.key;
        this.nextBgSync = Date.now() + 15 * 60000;
        await this.sync();
      } catch (_) { /* next open or focus retries */ }
    },

    syncKeys() { return this.syncBackground(); },

    // After Delete my data (veraDeleteData, dxbi.plugin.js): every setup from someone else has ended on `transport`'s
    // server, and `pending` of them still have addons in this Stremio account. Those come off, and any legacy borrowed
    // API keys leave this device. Cloud sync is off, so this asks that server through its own transport.
    async cleanUpDeleted(started, transport, pending) {
      const auth = cloudSync.auth();
      if (!auth || auth.id !== started.id) {
        throw Object.assign(new Error("Account changed."), { reason: "accountChanged" });
      }
      const out = { addonsLeft: false, keysLeft: false };
      if (settings.veraBorrowedKey) {
        try {
          if (API && typeof API.saveSetting === "function") await API.saveSetting("veraBorrowedKey", "");
          settings.veraBorrowedKey = "";
          if (typeof persistSettings === "function") persistSettings();
        } catch (e) {
          out.keysLeft = true;
          log("keys from a shared setup not removed after the delete", e.message);
        }
      }
      this.resetForEndpoint();
      if (!pending) return out;
      if (auth.self !== started.self) return { ...out, addonsLeft: true };
      const session = { ...this.session({ background: true }), transport };
      try {
        const { from } = await this.ask("pull", { summary: true }, session);
        for (const f of from.filter((each) => each.stopped)) {
          this.check(session);
          try {
            let copy = null;
            await this.withAddonLock({ ...this.work(f), stopped: true }, session, async (lock) => { copy = await this.copyAddons(f, session, lock); }, true);
            await copy?.pullWait?.catch(() => {});
          } catch (e) { out.addonsLeft = true; log("addons of a shared setup not removed after the delete", e.message); }
        }
      } catch (e) { out.addonsLeft = true; log("shared setups not read after the delete", e.message); }
      return out;
    },

    async sync() {
      // Clear any legacy borrowed API keys first, even for Stremio sub-profiles.
      await this.clearLegacyBorrowedKeys();
      let session;
      try { session = this.session({ background: true }); }
      catch (e) { return (e.reason === "signedOut" || e.reason === "subProfileBlocked") ? { changed: false } : this.failed(e); }
      if (this.syncing) {
        try { this.check(this.syncing.session); }
        catch (_) { return this.syncing.promise.then(() => this.sync()); }
        return this.syncing.promise;
      }
      // (as Vera opens and at times after. A code on its way or a link's key left here is looked at all the same)
      if (this.nothingShared(session.id) && !this._readJson(this.pendingClaimKey(), null)) {
        const keys = this._linkKeys();
        if (!Object.keys(keys.in).length && !Object.keys(keys.out).length) return { changed: false };
      }
      let changed = false;
      const promise = (async () => {
        let problem = null;
        const canApplyIncoming = this.canManage();
        if (canApplyIncoming) {
          // Auto-recover any locally pending claim (even past the 15-min window if the owner already approved it).
          const pendingClaim = this._readJson(this.pendingClaimKey(), null);
          if (pendingClaim && pendingClaim.code) {
            try {
              const recovered = await this.claimState(pendingClaim.code, { background: true });
              if (recovered.reason === "ended" || recovered.reason === "denied") {
                this._writeJson(this.pendingClaimKey(), null);
              }
            } catch (_) { /* ignore transient network error */ }
          }
          try {
            const links = await this.ask("links", {}, session);
            this._reconcileLinkKeys("out", links.links.filter((l) => l.keep).map((l) => `${l.id}:${l.since}`));
            if (links.links.some((l) => l.keep)) await this.pushUpdates(links.links, session);
          } catch (e) { problem = e; }
        }
        const pulled = await this.ask("pull", { summary: false }, session);
        this._reconcileLinkKeys("in", pulled.from.filter((f) => !f.stopped).map((f) => `${f.owner}:${f.since}`));
        for (const f of pulled.from) {
          this.check(session);
          try {
            if (f.stopped) {
              this._dropLinkKey("in", f.owner);
              const work = this.work(f);
              let pullWait = null;
              await this.withAddonLock({ ...work, stopped: true }, session, async (lock) => {
                const copy = await this.copyAddons(f, session, lock);
                pullWait = copy.pullWait || null;
                changed ||= copy.changed;
              });
              if (pullWait) {
                await pullWait.catch(() => {});
                this.check(session);
              }
              continue;
            }
            if (!canApplyIncoming || !f.envelope) continue;
            const rec = this._getLinkRecord("in", f.owner, f.since);
            if (!rec) continue; // Encrypted with another device's pairing key; that device applies it
            // Strict monotonic high-water mark: reject replayed envelopes even if the server resets pulled_rev.
            if (Number(f.rev) <= (Number(rec.lastRev) || 0)) continue;
            const allowHome = !!(rec.allowHome && f.allowHome);
            const allowSettings = !!(rec.allowSettings && f.allowSettings);
            const aad = ["vera-share-v2", f.owner, session.id, f.since, f.rev];
            const plain = await this.decryptEnvelope(rec.key, aad, f.envelope);
            const offer = this.validateDecryptedOffer(plain, { allowHome, allowSettings });
            const work = this.work(f);
            let pullWait = null;
            await this.withAddonLock({ ...work, stopped: false }, session, async (lock) => {
              const copy = await this.copyAddons({ ...f, offer }, session, lock);
              pullWait = copy.pullWait || null;
              changed ||= copy.changed;
              if (copy.stopped) return;
              this.check(session);
              this.checkAddonLock(lock);
              if (allowHome) this.copyHome(offer, f.viewer || session.viewer);
              if (allowSettings) await this.copySettings(offer, session, lock);
              await this.ask("applied", { ...work, token: lock.token }, session);
              if (!f.keep) this._dropLinkKey("in", f.owner);
              else this._recordAppliedRev(f.owner, f.since, f.rev);
              changed = true;
            });
            if (pullWait) {
              await pullWait.catch(() => {});
              this.check(session);
            }
          } catch (e) { problem ||= e; }
        }
        if (problem) throw problem;
        return { changed };
      })().catch((e) => ({ changed, ...this.failed(e) })).finally(() => { this.syncing = null; });
      this.syncing = { session, promise };
      return promise;
    },

    async state() {
      if (!cloudSync.auth()) return { signedIn: false };
      try {
        await this.clearLegacyBorrowedKeys();
        const session = this.session();
        const [links, pulled, addons] = await Promise.all([
          this.ask("links", {}, session),
          this.ask("pull", { summary: true }, session),
          this.collection(session),
        ]);
        this.check(session);
        const layout = this.sanitizeHome(homeLayout.data());
        const borrowed = new Set(pulled.from.flatMap((f) => f.added));
        let shareableAddons = 0;
        for (const a of addons) {
          const h = await this.sha256Hex(a.transportUrl);
          if (!borrowed.has(h) && !borrowed.has(a.transportUrl) && this.validateAddon(a)) shareableAddons++;
        }
        this._reconcileLinkKeys("out", links.links.filter((l) => l.keep).map((l) => `${l.id}:${l.since}`));
        this._reconcileLinkKeys("in", pulled.from.filter((f) => !f.stopped).map((f) => `${f.owner}:${f.since}`));
        const pendingLocal = this._readJson(this.pendingInviteKey(), null);
        let pending = null;
        if (links.pending && pendingLocal && pendingLocal.codeId === links.pending.codeId && pendingLocal.ownerPub && links.pending.member?.pub) {
          try {
            const sas = await this._ensureRevealed(pendingLocal, links.pending.member, links.pending.status || "claimed", session);
            pending = {
              code: pendingLocal.code,
              sas,
              expires: links.pending.expires,
              member: links.pending.member,
            };
          } catch (_) { /* ignore tampered pending reveal */ }
        }
        let claimLocal = this._readJson(this.pendingClaimKey(), null);
        // Keep surfacing a saved claim up to 24h after expiry (matching server retention) so post-expiry approvals stay recoverable.
        let pendingClaim = null;
        if (claimLocal && claimLocal.code && Number(claimLocal.expires || 0) + 86400000 > Date.now()) {
          if (Number(claimLocal.expires || 0) <= Date.now()) {
            const probed = await this.claimState(claimLocal.code);
            if (probed.reason === "ended" || probed.reason === "denied") {
              this._writeJson(this.pendingClaimKey(), null);
              claimLocal = null;
            } else if (probed.status === "approved") {
              pendingClaim = { code: claimLocal.code, name: probed.name || claimLocal.name || "Someone", sas: claimLocal.sas || "", expires: claimLocal.expires, status: "approved" };
            }
          }
          if (!pendingClaim && claimLocal) {
            pendingClaim = { code: claimLocal.code, name: claimLocal.name || "Someone", sas: claimLocal.sas || "", expires: claimLocal.expires };
          }
        }
        return {
          signedIn: true,
          email: this.mask(this.me().email),
          name: this.myName(),
          options: this.options(),
          addons: shareableAddons,
          hasHome: !!layout,
          links: links.links.map((l) => ({
            ...l,
            canPushHere: !!this._getLinkRecord("out", l.id, l.since),
          })),
          pending,
          pendingClaim,
          now: links.now,
          from: pulled.from.filter((f) => !f.stopped).map((f) => ({
            owner: f.owner,
            name: f.name,
            keep: f.keep,
            allowHome: f.allowHome,
            allowSettings: f.allowSettings,
            since: f.since,
            canUpdateHere: !!this._getLinkRecord("in", f.owner, f.since),
            addedCount: Array.isArray(f.added) ? f.added.length : 0,
          })),
        };
      } catch (e) { return { signedIn: true, ...this.failed(e) }; }
    },
  };
  if (typeof accountSession !== "undefined" && accountSession && typeof accountSession.onAccountSwitch === "function") {
    accountSession.onAccountSwitch("veraShare", () => veraShare.resetForAccount());
  }
