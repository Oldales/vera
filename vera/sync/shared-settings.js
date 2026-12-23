  // Vera (REV 88): per-viewer local store keys cleared whenever the Stremio account changes or signs out
  // (veraMoods syncs since REV 117: a synced key is cleared with the others)
  const LOCAL_VIEWER_KEY = /^(stats|veraLast|quickPlay|playback|tune|librarySort|searchFilters|tv2Recent|moodSearch|adultContent):/;
  const ACCOUNT_LOCAL_CACHES = ["vera.billboardAi", "vera.moodRowCache", "vera.moodRank", "vera.forYouSignals", "vera.watchLists", "vera.aiStatus", "vera.streamChecks", "vera.epAliases", "vera.filmYears", "dxbi.forYou", "dxbi.progressSeeded", "dxParty.name", "dxParty.lastCode", "dxParty.keys", "dxbi.addonBackup", "dxbi.packOffered"];
  const sharedSettings = {
    loaded: false,
    applying: false,
    again: false,
    failed: false,
    pendingClears: new Set(),
    // (one more each time another account signs in: a save started for the last one doesn't count)
    generation: 0,
    // (H1) Another account signed in and the device's settings are still the last account's (a save for it was under
    // way, so the reset waits for it): its OpenRouter key and AI stream check consent mustn't serve the new account
    resetPending: false,

    // Whether the settings in memory are this account's: false while an account switch's reset is still waiting
    ready() {
      return !this.resetPending;
    },

    keys() {
      return SHARED_SETTINGS.filter((k) => Object.prototype.hasOwnProperty.call(DEFAULTS, k));
    },

    // once this device's own settings are loaded: from now on a change here goes to the account
    start() {
      this.loaded = true;
      this.note();
    },

    // A setting that differs from what this device last saw was changed here, and gets this moment.
    // On a device's first look, one left at its default counts for nothing (0) and one someone set
    // counts for little (1): what the account already has, from a choice made somewhere, wins.
    note() {
      if (!this.loaded || this.applying) return;
      cloudSync.claim(); // (another account signed in: switched first, so this change is that account's)
      const seen = store.get("veraSettingsSeen", null);
      const had = store.get("settings", null) || {};
      const reset = store.get("veraSettingsReset", false);
      const next = { ...had };
      let changed = false;
      for (const k of this.keys()) {
        const cur = settings[k];
        const r = had[k] && typeof had[k] === "object" ? had[k] : null;
        const mine = !!seen && Object.prototype.hasOwnProperty.call(seen, k) && !syncMerge.same(seen[k], cur);
        if (r && syncMerge.same(r.v, cur)) continue;
        if (reset && !mine) continue; // the last account's, on its way out
        // (not changed here: a value someone set still beats one the account only has as a default, 0)
        const at = mine ? Math.max(Date.now(), (Number(r && r.at) || 0) + 1) : syncMerge.same(cur, DEFAULTS[k]) ? 0 : 1;
        if (r && (Number(r.at) || 0) >= at) continue;
        if (!r && !at && veraVault.fields.includes(k)) continue; // (an API key never typed: nothing to send)
        next[k] = { v: cur, at };
        changed = true;
      }
      if (changed) store.set("settings", next);
      this.apply();
    },

    // What the account has becomes this device's: saved where the app keeps its settings, then shown.
    // (Each save is reported back by the app, some reports after the save returns: they're left out a
    // moment longer, as the settings they carry are only part way there.)
    async apply() {
      if (!this.loaded || this.failed) return;
      if (this.applying) return void (this.again = true);
      const generation = this.generation;
      const shared = store.get("settings", null) || {};
      const keys = this.keys();
      // (Vera, REV 117: an API key still in the account's encrypted envelope, from an older Vera that couldn't read it, is no value)
      const readable = (k) => !veraVault.fields.includes(k) || typeof shared[k].v === "string";
      const fixed = normalise({ ...settings, ...Object.fromEntries(keys.filter((k) => shared[k] && typeof shared[k] === "object" && "v" in shared[k] && readable(k)).map((k) => [k, shared[k].v])) });
      const changes = keys.filter((k) => !syncMerge.same(fixed[k], settings[k]));
      const secretClears = [...this.pendingClears].filter((k) => Object.prototype.hasOwnProperty.call(DEFAULTS, k));
      const seen = Object.fromEntries(keys.map((k) => [k, fixed[k]]));
      if (!changes.length && !secretClears.length) {
        if (generation === this.generation) this.resetPending = false; // (H1: nothing to change: already this account's)
        this.seen(seen);
        return;
      }
      const expected = { ...settings };
      const streamCheckWas = settings.veraAiStreamCheck === true;
      for (const k of changes) settings[k] = fixed[k];
      for (const k of secretClears) {
        settings[k] = DEFAULTS[k];
      }
      // (H1: the settings in memory are this account's now)
      if (generation === this.generation) this.resetPending = false;
      // (L12: the account turned the AI stream check off: its saved verdicts go, and checks on their way stop)
      if (streamCheckWas && settings.veraAiStreamCheck !== true && typeof veraAi !== "undefined" && typeof veraAi.clearStreamChecks === "function") {
        veraAi.clearStreamChecks({ storage: true });
      }
      if (typeof persistSettings === "function") persistSettings();
      if (!API) { // a web browser: settings live in this page only, and nothing reports back later
        for (const k of secretClears) this.pendingClears.delete(k);
        this.seen(seen);
        settingsSaved({ ...settings });
        this.refreshShareKeys(changes);
        return;
      }
      this.applying = true;
      let saved = true;
      try {
        for (const k of [...new Set([...changes, ...secretClears])]) {
          if (generation !== this.generation) break;
          const clear = secretClears.includes(k);
          const value = clear ? DEFAULTS[k] : fixed[k];
          if (clear && k === "veraBorrowedKey" && typeof veraShare !== "undefined") {
            await veraShare.keyWrite?.catch(() => {});
            if (generation !== this.generation) break;
          }
          await API.saveSetting(k, value);
          expected[k] = value;
          if (clear && generation === this.generation) this.pendingClears.delete(k);
        }
      } catch (err) {
        // tried again at the next start (what was seen stays as it was), not over and over now
        saved = false;
        if (generation === this.generation) this.failed = true;
        log("synced settings not saved", err);
      }
      setTimeout(async () => {
        // what the app has now: the synced settings, and anything changed here meanwhile (its report was
        // left out above); after a failed save, what it really kept
        const now = await this.readBack(expected);
        if (saved && generation === this.generation) this.seen(seen);
        else if (saved) {
          // another account signed in while this was being saved: what differs from what was saved was
          // changed here meanwhile, under that account (its reports were left out above)
          const had = store.get("settings", null) || {};
          const at = Date.now();
          // (read back as the app keeps them: one never set comes back empty, which is its default)
          const read = normalise(now);
          const mine = keys.filter((k) => !syncMerge.same(read[k], expected[k]));
          if (mine.length) store.set("settings", { ...had, ...Object.fromEntries(mine.map((k) => [k, { v: read[k], at }])) });
        }
        this.applying = false;
        settingsSaved(now);
        if (saved && generation === this.generation) this.refreshShareKeys(changes);
        if (this.again) {
          this.again = false;
          this.apply();
        }
      }, 1000);
      return saved && generation === this.generation;
    },

    refreshShareKeys(changes) {
      if (typeof veraShare !== "undefined" && changes.some(k => veraShare.KEYS.includes(k))) {
        veraShare.refreshOfferedKeys();
      }
    },

    // what this device has now matches the account (and a switch of account is done)
    seen(values) {
      if (!syncMerge.same(values, store.get("veraSettingsSeen", null))) store.set("veraSettingsSeen", values);
      if (store.get("veraSettingsReset", false)) store.set("veraSettingsReset", false);
    },

    async readBack(expected) {
      const keys = Object.keys(DEFAULTS);
      // A failed read tells us nothing about a local edit. Fall back to the last known saved value.
      const values = await Promise.all(keys.map(async (k) => {
        try { return [k, await API.getSetting(k)]; }
        catch (_) { return [k, expected[k]]; }
      }));
      return Object.fromEntries(values);
    },

    // Another Stremio account on this device: the last account's settings (its keys too) leave the
    // device instead of going up under this one. Back to the defaults, which count for nothing (0), then
    // this account's settings come in its first exchange.
    // (Until the device has saved them, what it has counts as the last account's: veraSettingsReset.
    // A setting changed here since the device last matched the account was changed under this one, and
    // stays, unless a save for the last account failed or is still under way: then what differs may be
    // the last account's.)
    switched({ signOut = false } = {}) {
      const seen = store.get("veraSettingsSeen", null);
      const at = Date.now();
      const fresh = {};
      for (const k of this.keys()) {
        const mine = !signOut && this.loaded && !this.failed && !this.applying && !!seen && Object.prototype.hasOwnProperty.call(seen, k) && !syncMerge.same(seen[k], settings[k]);
        fresh[k] = mine ? { v: settings[k], at } : { v: DEFAULTS[k], at: 0 };
      }
      // Device-local secrets clear on account change, even if a previous disk clear failed.
      if (typeof DEFAULTS !== "undefined") {
        for (const k of LOCAL_SECRET_SETTINGS) {
          if (!Object.prototype.hasOwnProperty.call(DEFAULTS, k)) continue;
          settings[k] = DEFAULTS[k];
          this.pendingClears.add(k);
        }
        if (typeof persistSettings === "function") persistSettings();
      }
      this.generation++;
      // (H1: until apply() has put this account's settings in place, the last one's key and consent are still in
      // memory: AI stream checks wait (veraAi.streamCheckEnabled reads ready()), and any on their way stop now)
      this.resetPending = true;
      if (typeof veraAi !== "undefined" && veraAi && typeof veraAi.clearStreamChecks === "function") veraAi.clearStreamChecks({ storage: true });
      store.put("settings", { t: 1, v: fresh });
      store.set("veraSettingsSeen", null);
      store.set("veraSettingsReset", true);
      this.failed = false;
      this.apply();
    },
  };
