  // Vera (REV 123): Share your setup, the page's side (the Worker's is share() in vera/sync/worker.js, the phone's
  // screens VeraShare.kt). The owner's Vera sends its setup and makes one-time codes. The member's Vera copies a
  // setup into its own Stremio account: the owner's addons first, in their order, then the member's own; the owner's
  // Home and settings when the owner shares them. As the member's Vera opens (sync), it copies the owner's changes in
  // when the owner keeps them up to date, and takes the owner's addons off once the owner stops sharing. Addons the
  // member had before stay theirs: the server keeps which ones a copy added (added), so any of their devices can.
  const veraShare = {
    // (read when asked: tests that run a slice of the plugin around this have no sync service)
    get endpoint() { return workerTransport.url("/share"); },
    // (the API keys that may go with it, vera/core/credentials.js: never the OpenRouter key, which costs its owner money)
    KEYS: SHAREABLE_CREDENTIAL_KEYS,
    // (personal opt-ins never shared, either way: AI settings bill the member's OpenRouter key.
    // They still sync between one account's own devices, through cloudSync)
    PERSONAL: ["veraAiStreamCheck", "veraAiModel", "veraAiBillboard", "veraAiPosterCheck", "veraAiRerank"],
    // (the Worker's answer to a setup it refuses: an older Worker refuses a newer setting with it)
    REFUSED: "That setup can't be shared.",
    // an older Worker's refusal of the newest settings: how many of cloudSync.newSettingTiers to leave out, and when
    // that was learned (tried in full again after OLDER_RECHECK)
    olderTiers: null,
    OLDER_RECHECK: 86400000,
    OPTIONS: { home: true, settings: true, keys: false, keep: true },
    // a taken setup waiting to be copied in, step by step (the phone's "Setting you up" screen): owner → answer
    taken: new Map(),
    preview: null,
    syncing: null,
    publishing: null,
    choosing: null,
    keyPull: null,
    keyWrite: null,
    nextKeyPull: 0,
    turn: 0, // moves on with everything asked of /share: a sync answer from before it says nothing any more

    // What the last sync answer said of this account: "0": nothing is shared with it nor by it, "1": something is, and
    // null: not known, or something was shared or taken here since. Proved in SyncPaceSpec.lean (touched_asks).
    TOLD: "vera.shareTold:",
    // Only what the service in use said counts, and only while it is one that says it (api 3).
    told(id = (cloudSync.auth() || {}).id || "") {
      const service = cloudSync.service?.() || {};
      if (!(service.api >= 3)) return null;
      try {
        const [value, at] = (localStorage.getItem(this.TOLD + id) || "").split(" ");
        return value && at === service.at ? value : null;
      } catch (_) { return null; }
    },
    tell(value, id = (cloudSync.auth() || {}).id || "") {
      try {
        if (value === null) localStorage.removeItem(this.TOLD + id);
        else localStorage.setItem(this.TOLD + id, `${value} ${cloudSync.activeEndpoint()}`);
      } catch (_) { /* storage may be blocked: asked as before */ }
    },
    // The sync answer's `share`: { owner: this account offers a setup, from: the setups shared with it }, with their API
    // keys as "pull" answers them. A sync asks for it only with no pull on its way, and a pull since moves the turn on: an
    // older answer never brings back a key taken off (SyncPaceSpec.lean, saved_in_order).
    heard(share, turn) {
      if (turn !== this.turn || !Array.isArray(share.from)) return;
      const none = !share.owner && !share.from.length;
      this.tell(none ? (settings.veraBorrowedKey ? null : "0") : "1"); // (none, with a key still here: said once it is gone)
      if (sharedSettings.loaded === false || (!share.from.length && !settings.veraBorrowedKey)) return;
      let session;
      try { session = this.session({ background: true }); } catch (_) { return; } // (signed out meanwhile)
      // (a pull asked for while it saves goes after it)
      const saving = this.saveKeys(share.from, session);
      this.keyPull = saving;
      const clear = () => { if (this.keyPull === saving) this.keyPull = null; };
      saving.then(clear, clear);
      saving.then(() => { if (none && turn === this.turn) this.tell("0", session.id); }, (e) => log("shared API keys not saved", e.message));
    },
    // The sync's answer came without it
    unheard() {
      this.tell(null);
      this.syncKeys();
    },

    // Clear cached Share state tied to the prior sync server when the sync endpoint changes.
    resetForEndpoint() {
      this.taken.clear();
      this.preview = null;
      this.olderTiers = null;
      this.syncing = null;
      this.publishing = null;
      this.choosing = null;
      this.keyPull = null;
      this.nextKeyPull = 0;
      this.turn++;
      this.tell(null);
      try { localStorage.removeItem(this.sentKey()); } catch (_) { /* ignore */ }
    },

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
      if (!background) this.requireManage();
      cloudSync.claim?.();
      // (epoch: an account switch since, even back to this account, ends what was started before it)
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
      if (op !== "pull" && op !== "links" && this.told(session.id) === "0") this.tell(null, session.id);
      // The lock can always be released with the credentials that acquired it, and its answer read after a switch.
      // (workerTransport checks the account before and after; this.check throws Share's own accountChanged)
      const r = await (session.transport || workerTransport).post("/share", {
        session, body: JSON.stringify({ ...body, op }), timeoutMs: 20000,
        guard: (s) => this.check(s), before: op !== "unlock", after: op !== "unlock" && op !== "lock",
      });
      const data = await r.json().catch(() => null);
      if (op !== "unlock" && op !== "lock") this.check(session); // (and once its answer is read)
      if (!r.ok || !data) {
        throw Object.assign(new Error((data && data.error) || (r.status === 404 ? "Vera's server can't share setups yet." : `Vera's server answered ${r.status}.`)),
          { reason: (data && data.reason) || "", status: r.status });
      }
      return data;
    },

    // what the phone shows of an error: { error, reason }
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
    // the name the other side sees: this profile's
    myName() {
      const v = viewers.current();
      return ((v && v.name) || "").trim().slice(0, 40) || this.mask(this.me().email);
    },

    // The choices on Share your setup, this account's on this device
    optionsKey: () => "vera.shareOptions:" + ((cloudSync.auth() || {}).id || ""),
    options() {
      let saved = null;
      try { saved = JSON.parse(localStorage.getItem(this.optionsKey()) || "null"); } catch (_) { /* the defaults */ }
      const out = { ...this.OPTIONS };
      for (const k of Object.keys(this.OPTIONS)) if (saved && typeof saved[k] === "boolean") out[k] = saved[k];
      return out;
    },
    setOptions(next) {
      const out = this.options();
      for (const k of Object.keys(this.OPTIONS)) if (next && typeof next[k] === "boolean") out[k] = next[k];
      try { localStorage.setItem(this.optionsKey(), JSON.stringify(out)); } catch (_) { /* kept for this session only */ }
      return out;
    },
    updateOptions(next) {
      let session;
      try { session = this.session(); }
      catch (e) { return Promise.resolve(this.failed(e)); }
      const update = () => this.saveOptions(next, session);
      const queued = this.choosing ? this.choosing.then(update, update) : update();
      this.choosing = queued;
      const clear = () => { if (this.choosing === queued) this.choosing = null; };
      queued.then(clear, clear);
      return queued;
    },
    async saveOptions(next, session) {
      try {
        const links = await this.ask("links", {}, session);
        if (typeof next?.keys === "boolean") await this.sendKeys(session, next.keys);
        const out = this.setOptions({ keys: links.shareKeys, ...next });
        if (links.links.some(l => l.keep) && Object.keys(next || {}).some(k => k !== "keys" && out[k] !== undefined)) {
          await this.offer(false, session);
        }
        return out;
      } catch (e) { return this.failed(e); }
    },

    // The account's addons as Stremio's server has them (not the page's copy, which may not have loaded yet: a copy
    // made from an empty list would take the member's own addons away)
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
          } catch (_) {
            finish();
          }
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
      // Wrap pullWait in a plain object so `async setAddons` does not unwrap/await it while holding the server lock
      return { pullWait: this.pullAddonsWait() };
    },

    // ---- the owner ----

    // This account's setup as it is now, with what the choices share
    async build(session, waitForLock) {
      const { collection, added } = await this.withAddonLock({ summary: true }, session, async (lock) => {
        const collection = await this.collection(session);
        this.checkAddonLock(lock);
        return { collection, added: lock.added };
      }, waitForLock);
      this.check(session);
      const borrowed = new Set(added);
      const isLocalOrPrivateAddon = (rawUrl) => {
        const s = String(rawUrl || "").trim();
        let proto = "", hasCreds = false, h = "";
        if (typeof URL === "function") {
          try {
            const u = new URL(s);
            proto = u.protocol;
            hasCreds = !!(u.username || u.password);
            h = (u.hostname || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
          } catch { return true; }
        } else {
          const pm = /^(https?:)\/\/([^/?#]+)/i.exec(s);
          if (!pm) return true;
          proto = pm[1].toLowerCase();
          const auth = pm[2];
          if (auth.includes("@")) return true;
          const hm = /^(\[[0-9a-f:.]+\]|[^:]+)(?::\d{1,5})?$/i.exec(auth);
          if (!hm) return true;
          h = hm[1].toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
        }
        if ((proto !== "https:" && proto !== "http:") || hasCreds || !h) return true;
        if (h === "localhost" || h.endsWith(".localhost")) return true;
        const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
        if (v4) {
          const [a, b] = [Number(v4[1]), Number(v4[2])];
          return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) ||
            (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
        }
        if (h.includes(":")) {
          return h === "::" || h === "::1" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe8") ||
            h.startsWith("fe9") || h.startsWith("fea") || h.startsWith("feb") || h.includes("::ffff:");
        }
        return false;
      };
      const addons = collection.filter(a => !borrowed.has(a.transportUrl) && !isLocalOrPrivateAddon(a.transportUrl));
      if (!addons.length) throw new Error("You have no addons to share.");
      const o = this.options();
      if (o.settings && store.get("veraSettingsReset", false)) {
        throw new Error("Vera is still loading this account's settings. Try again in a moment.");
      }
      const layout = o.home ? homeLayout.data() : null;
      const home = layout && (layout.order.length || layout.hidden.length || Object.keys(layout.names).length)
        ? { order: layout.order.filter((k) => typeof k === "string"), hidden: layout.hidden.filter((k) => typeof k === "string"), names: { ...layout.names } }
        : null;
      const plain = (v) => v === null || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.length <= 2000);
      const dropped = new Set(typeof cloudSync !== "undefined" && typeof cloudSync.droppedSettingFields === "function" ? cloudSync.droppedSettingFields() : []);
      const values = o.settings
        ? Object.fromEntries(sharedSettings.keys()
            .filter((k) => !CREDENTIAL_KEYS.includes(k) && !this.PERSONAL.includes(k) && !dropped.has(k) && plain(settings[k]))
            .map((k) => [k, settings[k]]))
        : null;
      return {
        v: 1, keep: o.keep, home, settings: values, keys: null,
        addons: addons.map((a) => ({ transportUrl: a.transportUrl, manifest: a.manifest, flags: a.flags || {} })),
      };
    },
    hash(text) {
      let h = 0x811c9dc5;
      for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
      return (h >>> 0).toString(16) + ":" + text.length;
    },
    sentKey: () => "vera.shareSent:" + ((cloudSync.auth() || {}).id || ""),
    ownKeySnapshot() {
      const own = store.get("settings", null) || {};
      const keys = {};
      const versions = {};
      for (const key of this.KEYS) {
        const value = settings[key];
        if (typeof value !== "string") continue;
        if (value.trim()) keys[key] = value.trim();
        if (typeof own[key]?.v === "string" && own[key].v === value) versions[key] = own[key].at;
      }
      return { keys, versions };
    },
    sendKeys(session, keyChoice) {
      if (keyChoice !== false && (sharedSettings.loaded === false || store.get("veraSettingsReset", false))) {
        throw new Error("Vera is still loading this account's settings. Try again in a moment.");
      }
      const snapshot = keyChoice === false ? {} : this.ownKeySnapshot();
      return this.ask("offerKeys", { ...snapshot, keyChoice }, session);
    },
    offer(force, session, rev, expectedKeys) {
      const publish = () => this.publish(force, session, rev, expectedKeys);
      const queued = this.publishing ? this.publishing.then(publish, publish) : publish();
      this.publishing = queued;
      const clear = () => { if (this.publishing === queued) this.publishing = null; };
      queued.then(clear, clear);
      return queued;
    },
    async publish(force, session, rev, expectedKeys) {
      const payload = await this.build(session, force);
      this.check(session);
      const serverShareKeys = force ? !!(await this.ask("links", {}, session)).shareKeys : false;
      if (force && typeof expectedKeys === "boolean" && serverShareKeys !== expectedKeys) {
        throw Object.assign(
          new Error("Your API key sharing setting changed on another device. Check the switch and try again."),
          { reason: "staleKeys", shareKeys: serverShareKeys },
        );
      }
      const canShareKeys = force && serverShareKeys;
      const snapshot = canShareKeys ? this.ownKeySnapshot() : {};
      if (canShareKeys && (sharedSettings.loaded === false || store.get("veraSettingsReset", false))) {
        throw new Error("Vera is still loading this account's settings. Try again in a moment.");
      }
      const name = this.myName();
      const hash = this.hash(JSON.stringify([payload, name, rev]));
      let sent = null;
      try { sent = localStorage.getItem(this.sentKey()); } catch (_) { /* send it */ }
      // (sent to an older Worker without its newest settings: the same setup isn't sent again for a day)
      const olderAt = sent && sent.startsWith(hash + "@older:") ? Number(sent.slice(hash.length + 7)) : NaN;
      if (!force && (sent === hash || (olderAt > 0 && Date.now() - olderAt < this.OLDER_RECHECK))) return { same: true };
      const tiers = ((typeof cloudSync !== "undefined" && Array.isArray(cloudSync.newSettingTiers)) ? cloudSync.newSettingTiers : [])
        .map((tier) => tier.filter((f) => !this.PERSONAL.includes(f))).filter((tier) => tier.length);
      const strip = (from, upTo) => {
        const next = { ...from };
        for (const tier of tiers.slice(0, upTo)) for (const f of tier) delete next[f];
        return next;
      };
      const older = this.olderTiers && Date.now() - this.olderTiers.at < this.OLDER_RECHECK ? this.olderTiers.n : 0;
      let tierIdx = older;
      let offerPayload = payload.settings && tierIdx ? { ...payload, settings: strip(payload.settings, tierIdx) } : payload;
      let answer;
      while (true) {
        try {
          answer = await this.ask("offer", { offer: offerPayload, name, ...snapshot }, session);
          break;
        } catch (err) {
          // Only the Worker's refusal of the setup is retried, and only while a newer setting tier is still in it: a
          // setting it doesn't know ("unknown-setting"), or an older Worker's refusal that doesn't say why (L11).
          if (!offerPayload.settings || !err || err.status !== 400 || err.message !== this.REFUSED) throw err;
          if (err.reason && err.reason !== "unknown-setting") throw err;
          let next = null;
          while (tierIdx < tiers.length) {
            const tier = tiers[tierIdx++];
            if (tier.some((f) => f in offerPayload.settings)) { next = strip(offerPayload.settings, tierIdx); break; }
          }
          if (!next) throw err;
          offerPayload = { ...offerPayload, settings: next };
        }
      }
      const stripped = !!payload.settings && Object.keys(offerPayload.settings).length !== Object.keys(payload.settings).length;
      if (tierIdx > older) this.olderTiers = { n: tierIdx, at: Date.now() };
      else if (!older) this.olderTiers = null;
      try { localStorage.setItem(this.sentKey(), stripped ? `${hash}@older:${Date.now()}` : hash); } catch (_) { /* sent again next time */ }
      if (!force) return answer;
      const offeredConsent = typeof answer.shareKeys === "boolean" ? answer.shareKeys : serverShareKeys;
      if (typeof expectedKeys === "boolean") {
        if (offeredConsent !== expectedKeys || (!expectedKeys && !!answer.hasKeys)) {
          throw Object.assign(
            new Error("Your API key sharing setting changed on another device. Check the switch and try again."),
            { reason: "staleKeys", shareKeys: offeredConsent },
          );
        }
        if (expectedKeys && !answer.hasKeys) {
          throw Object.assign(
            new Error("No shareable API keys are available right now. Add your own TMDB, MDBList, or TVDB key, or turn off API key sharing."),
            { reason: "noKeys", shareKeys: offeredConsent },
          );
        }
      }
      const wantKeys = typeof expectedKeys === "boolean" ? expectedKeys : !!answer.hasKeys;
      return this.ask("code", { rev: answer.rev, hasKeys: wantKeys }, session);
    },
    async makeCode(expectedKeys) {
      try {
        const session = this.session();
        if (this.choosing) {
          const choice = await this.choosing;
          if (choice.error) return choice;
        }
        this.check(session);
        return await this.offer(true, session, undefined, expectedKeys);
      } catch (e) { return this.failed(e); }
    },

    // ---- the member ----

    async peek(code) {
      try {
        const session = this.session();
        this.preview = null;
        this.taken.clear();
        const p = await this.ask("peek", { code }, session);
        const mine = (await this.collection(session)).map((a) => ({
          name: String(a.manifest.name || "Unnamed addon").slice(0, 80),
          types: Array.isArray(a.manifest.types) ? a.manifest.types.filter((t) => typeof t === "string").slice(0, 6) : [],
        }));
        this.preview = { code, owner: p.owner, rev: p.rev, hasKeys: p.keys, session };
        return { ...p, mine, email: this.mask(this.me().email) };
      } catch (e) { return this.failed(e); }
    },
    async take(code) {
      try {
        const p = this.preview;
        if (!p || p.code !== code) throw new Error("Look up the code again before using it.");
        this.check(p.session);
        const t = this.taken.get(p.owner);
        if (t?.preview === p) return this.takenSummary(t);
        const taken = await this.ask("take", { code, owner: p.owner, rev: p.rev, hasKeys: p.hasKeys, viewer: p.session.viewer, name: this.myName() }, p.session);
        const setup = { ...taken, offer: { ...taken.offer, keys: null } };
        this.taken.set(setup.owner, { ...setup, preview: p });
        return this.takenSummary(setup);
      } catch (e) { return this.failed(e); }
    },
    takenSummary(t) {
      return {
        owner: t.owner, name: t.name, addons: t.offer.addons.length,
        home: !!t.offer.home, settings: !!t.offer.settings, keys: !!t.hasKeys, keep: t.offer.keep,
      };
    },

    // The owner's addons into this account: theirs first, in their order, then this account's own. What an earlier
    // copy added and the owner has taken off since comes off; addons this account had before stay.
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
        await this.ask("unlock", { token }, session);
      }
    },
    checkAddonLock(lock) {
      // Leave time for the bounded Stremio request, even if Android suspended the page.
      if (Date.now() - lock.started > 90000) throw new Error("The share update timed out. Try again.");
    },
    async copyAddons(f, session, lock) {
      const work = { ...this.work(f), token: lock.token };
      const mine = await this.collection(session);
      const byUrl = new Map(mine.map(a => [a.transportUrl, a]));
      const before = new Set(lock.added), shared = new Set(lock.other);
      const stopping = new Set(lock.stopping);
      const theirs = new Map((f.offer?.addons || []).map(a => [a.transportUrl, a]));
      const kept = mine.filter(a => !theirs.has(a.transportUrl) &&
        (!before.has(a.transportUrl) || shared.has(a.transportUrl) || a.flags?.protected));
      const borrowed = [...theirs.keys()].filter(url => !byUrl.has(url) || before.has(url) || shared.has(url) || stopping.has(url));
      const first = Array.from(theirs.values(), a => byUrl.get(a.transportUrl) || { ...a, flags: {} });
      const next = [...first, ...kept];
      const changed = next.length !== mine.length || next.some((a, i) => a.transportUrl !== mine[i].transportUrl);
      if (!f.stopped) {
        // Write the cleanup list first, so a lost Stremio reply or a closed app still leaves enough to undo.
        await this.ask("stage", { ...work, added: [...new Set([...before, ...borrowed])] }, session);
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
      const { stopped } = await this.ask("record", { ...work, added: borrowed }, session);
      return { changed, stopped, pullWait };
    },
    copyHome(offer, viewer) {
      if (!offer.home) return;
      homeLayout.save({ order: offer.home.order, hidden: offer.home.hidden, names: offer.home.names }, viewer);
    },
    keyEntries(links) {
      const entries = {};
      for (const link of links.filter(l => !l.stopped).sort((a, b) => a.since - b.since)) {
        for (const key of this.KEYS) {
          const value = link.keys?.[key];
          if (!entries[key] && typeof value === "string" && value.trim()) {
            entries[key] = { v: value.trim(), from: link.name || "Someone", owner: link.owner };
          }
        }
      }
      return entries;
    },
    async saveKeys(links, session) {
      const entries = this.keyEntries(links);
      const next = Object.keys(entries).length ? JSON.stringify({ account: session.id, ...entries }) : "";
      while (this.keyWrite) await this.keyWrite.catch(() => {});
      this.check(session);
      const deadline = Date.now() + 20000;
      while (sharedSettings.pendingClears?.has("veraBorrowedKey") && sharedSettings.applying && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 100));
        this.check(session);
      }
      if (sharedSettings.pendingClears?.has("veraBorrowedKey")) {
        throw new Error("Vera is still clearing the previous account's keys. Try again in a moment.");
      }
      if (next === settings.veraBorrowedKey) return false;
      const write = API ? Promise.resolve(API.saveSetting("veraBorrowedKey", next)) : Promise.resolve();
      // The account reset waits for this write before clearing it.
      this.keyWrite = write;
      try {
        await write;
        this.check(session);
        settings.veraBorrowedKey = next;
        persistSettings();
        return true;
      } finally {
        if (this.keyWrite === write) this.keyWrite = null;
      }
    },
    pullKeys(summary, session) {
      // Fetch and save in order so an older response cannot restore keys a later pull removed.
      const pull = async () => {
        const result = await this.ask("pull", { summary, borrowedKeys: true }, session);
        return { ...result, changed: await this.saveKeys(result.from, session) };
      };
      const queued = this.keyPull ? this.keyPull.then(pull, pull) : pull();
      this.keyPull = queued;
      const clear = () => { if (this.keyPull === queued) this.keyPull = null; };
      queued.then(clear, clear);
      return queued;
    },
    async syncKeys() {
      try {
        const session = this.session();
        if (Date.now() < this.nextKeyPull && this.keySession === session.key) return;
        this.keySession = session.key;
        this.nextKeyPull = Date.now() + 15000;
        await this.pullKeys(true, session);
      } catch (_) { /* next open or poll retries */ }
    },
    async refreshOfferedKeys() {
      try {
        const session = this.session();
        const links = await this.ask("links", {}, session);
        this.setOptions({ keys: links.shareKeys });
        if (links.shareKeys) await this.sendKeys(session);
      } catch (_) { /* the next share sync retries */ }
    },
    async copySettings(offer, session, lock, keysAlreadySaved = false) {
      if (!keysAlreadySaved) {
        await this.pullKeys(true, session);
      }
      const values = offer.settings || {};
      if (!Object.keys(values).length) return;
      const deadline = Date.now() + 20000;
      while (sharedSettings.applying && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 100));
        this.check(session);
      }
      if (sharedSettings.applying || sharedSettings.loaded === false) {
        throw new Error("Vera is still loading this account's settings. Try again in a moment.");
      }
      this.checkAddonLock(lock);
      const allowed = new Set(sharedSettings.keys());
      const had = store.get("settings", null) || {};
      const next = { ...had };
      const at = Date.now();
      let changed = false;
      for (const [k, v] of Object.entries(values)) {
        if (!allowed.has(k) || CREDENTIAL_KEYS.includes(k) || this.PERSONAL.includes(k) || had[k]?.v === v) continue;
        next[k] = { v, at: Math.max(at, ((had[k] && Number(had[k].at)) || 0) + 1) };
        changed = true;
      }
      if (changed) store.set("settings", next);
      if ((await sharedSettings.apply()) === false || sharedSettings.failed) throw new Error("Vera couldn't save the settings. Try again.");
      this.check(session);
    },
    // One step of copying a taken setup in ("addons", "home", "settings"), then "done" tells the server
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
          if (step === "home") this.copyHome(t.offer, session.viewer);
          if (step === "settings") await this.copySettings(t.offer, session, lock);
          if (step === "done") await this.ask("applied", { ...this.work(t), token: lock.token }, session);
        }, true);
        if (pullWait) {
          await pullWait.catch(() => {});
          this.check(session);
        }
        if (step === "addons") t.addonsDone = true;
        if (step === "done") this.taken.delete(owner);
        return { ok: true };
      } catch (e) { return this.failed(e); }
    },

    // ---- both, as Vera opens ----

    // The owner: a changed setup goes up while anyone is kept up to date. The member: newer setups come in, and a
    // stopped one's addons come off. { changed } when this account's addons, Home or settings changed.
    async sync() {
      let session;
      try { session = this.session({ background: true }); }
      catch (e) { return e.reason === "signedOut" ? { changed: false } : this.failed(e); }
      if (this.syncing) {
        try { this.check(this.syncing.session); }
        catch (_) { return this.syncing.promise.then(() => this.sync()); }
        return this.syncing.promise;
      }
      // (as Vera opens and every half hour after: most accounts share nothing, and the sync says when that changes)
      if (this.told(session.id) === "0") return { changed: false };
      let changed = false;
      const promise = (async () => {
        let problem = null;
        try {
          const links = await this.ask("links", {}, session);
          if (typeof links.shareKeys === "boolean") this.setOptions({ keys: links.shareKeys });
          if (links.shareKeys) {
            try { await this.sendKeys(session); }
            catch (e) { problem = e; }
          }
          if (links.links.some(l => l.keep)) await this.offer(false, session, links.rev);
        } catch (e) { problem = e; }
        const pulled = await this.pullKeys(false, session);
        changed = pulled.changed;
        for (const f of pulled.from) {
          this.check(session);
          try {
            if (f.stopped || f.offer) {
              const work = this.work(f);
              let pullWait = null;
              await this.withAddonLock({ ...work, stopped: f.stopped }, session, async (lock) => {
                const copy = await this.copyAddons(f, session, lock);
                pullWait = copy.pullWait || null;
                changed ||= copy.changed;
                if (f.stopped || copy.stopped) return;
                this.check(session);
                this.checkAddonLock(lock);
                this.copyHome(f.offer, f.viewer || session.viewer);
                await this.copySettings(f.offer, session, lock, true);
                await this.ask("applied", { ...work, token: lock.token }, session);
                changed = true;
              });
              if (pullWait) {
                await pullWait.catch(() => {});
                this.check(session);
              }
            }
          } catch (e) { problem ||= e; }
        }
        if (problem) throw problem;
        return { changed };
      })().catch((e) => ({ changed, ...this.failed(e) })).finally(() => { this.syncing = null; });
      this.syncing = { session, promise };
      return promise;
    },

    async leave(owner) {
      try {
        const session = this.session();
        await this.ask("disconnect", { owner: String(owner || "") }, session);
        const synced = await this.sync();
        if (synced && synced.error) return synced;
        return { ok: true, changed: !!(synced && synced.changed) };
      } catch (e) { return this.failed(e); }
    },

    // After Delete my data (veraDeleteNow, dxbi.plugin.js): every setup from someone else has ended on `transport`'s
    // server, and `pending` of them still have addons in this Stremio account. Those come off, and the API keys they
    // brought leave this device. One that fails doesn't stop the others. Cloud sync is off, so this asks that server
    // through its own transport, and one session is kept throughout: another account signing in ends it. `started` is
    // who confirmed: a Stremio profile of the same account opened since has its own addons, so those are left alone.
    async cleanUpDeleted(started, transport, pending) {
      // (background: whether this profile may was checked before the delete, and a child's may be open by now)
      const session = { ...this.session({ background: true }), transport }, out = { addonsLeft: false, keysLeft: false };
      if (session.id !== started.id) throw Object.assign(new Error("Account changed."), { reason: "accountChanged" });
      try { await this.saveKeys([], session); }
      catch (e) { out.keysLeft = true; log("keys from a shared setup not removed after the delete", e.message); }
      if (!pending) return out;
      if (session.self !== started.self) return { ...out, addonsLeft: true };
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

    // What Share your setup shows: this account, its choices, who gets its setup and whose it gets
    async state() {
      if (!cloudSync.auth()) return { signedIn: false };
      try {
        const session = this.session();
        const [links, pulled, addons] = await Promise.all([
          this.ask("links", {}, session), this.ask("pull", { summary: true }, session), this.collection(session),
        ]);
        this.check(session);
        const layout = homeLayout.data();
        const borrowed = new Set(pulled.from.flatMap(f => f.added));
        if (typeof links.shareKeys === "boolean") this.setOptions({ keys: links.shareKeys });
        return {
          signedIn: true, email: this.mask(this.me().email), name: this.myName(), options: this.options(),
          addons: addons.filter(a => !borrowed.has(a.transportUrl)).length,
          hasHome: !!(layout.order.length || layout.hidden.length || Object.keys(layout.names).length),
          hasKeys: this.KEYS.some((k) => typeof settings[k] === "string" && settings[k].trim()),
          hasBorrowedKeys: pulled.from.some(f => !f.stopped && f.hasKeys),
          allowShareCredentials: links.allowShareCredentials !== false,
          links: links.links, rev: links.rev, now: links.now,
          from: pulled.from.filter((f) => !f.stopped).map((f) => ({ owner: f.owner, name: f.name, keep: f.keep })),
        };
      } catch (e) { return { signedIn: true, ...this.failed(e) }; }
    },
  };
