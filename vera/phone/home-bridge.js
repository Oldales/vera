      veraPosterAsks: new Map(),
      veraOpen: null,
      veraBillboardGen: 0,
      veraBillboardPending: null,
      // (each title's poster at the next change, by type:id: phone.billboard's veraNext)
      veraNext: new Map(),
      // Vera: seconds between the phone card's titles (Settings → Home → Billboard rotation); 0: it doesn't change
      veraBillboardSeconds() {
        const n = parseInt(settings.billboardInterval, 10);
        return Number.isFinite(n) && n >= 0 ? n : 9;
      },
      veraBillboardEnabled() { return !!settings.billboard; },
      async billboard() {
        const gen = (this.veraBillboardGen = (this.veraBillboardGen || 0) + 1);
        if (this.veraBillboardPending && typeof this.veraBillboardPending.cancel === "function") this.veraBillboardPending.cancel();
        this.veraBillboardPending = null;
        if (!settings.billboard) return [];
        const allowAdultNow = () => !!(typeof veraSearch !== "undefined" && typeof veraSearch.allowAdult === "function" && veraSearch.allowAdult());
        const curOwnerObj = typeof viewers !== "undefined" && viewers.current ? viewers.current() : null;
        const curVid = curOwnerObj ? curOwnerObj.id : null;
        const curSid = (curOwnerObj && curOwnerObj.stremioId) || null;
        const curSrc = settings.billboardSource || "mixed";
        const curAllowAdult = allowAdultNow();
        const curOwnerKey = (curVid || "anon") + ":" + (curSid || "") + ":" + curSrc + (curAllowAdult ? ":ad" : "");
        const hasWarmUpgrade = !!(hero.veraMeta && hero.veraMeta.needsUpgrade && typeof veraAi !== "undefined" && typeof veraAi.readBillboardCache === "function" && veraAi.readBillboardCache(curVid, curSrc, curSid, curAllowAdult));
        const canReuse = hero.items.length > 0 && (hero.veraMeta === undefined ? true : (!!hero.veraMeta && hero.veraMeta.owner === curOwnerKey && !hasWarmUpgrade));
        if (!canReuse) {
          if (typeof hero.reset === "function") hero.reset();
          else { hero.items = []; hero.veraMeta = null; hero.loading = null; hero.retryAt = 0; }
        }
        const items = hero.items.length ? hero.items : await hero.load();
        const afterLoad = typeof viewers !== "undefined" && viewers.current ? viewers.current() : null;
        const afterLoadKey = ((afterLoad && afterLoad.id) || "anon") + ":" + ((afterLoad && afterLoad.stremioId) || "") + ":" + (settings.billboardSource || "mixed") + (allowAdultNow() ? ":ad" : "");
        if (this.veraBillboardGen !== gen || afterLoadKey !== curOwnerKey) return [];
        const veraPosters = await this.veraPosters(items, gen);
        const afterPosters = typeof viewers !== "undefined" && viewers.current ? viewers.current() : null;
        const afterPostersKey = ((afterPosters && afterPosters.id) || "anon") + ":" + ((afterPosters && afterPosters.stremioId) || "") + ":" + (settings.billboardSource || "mixed") + (allowAdultNow() ? ":ad" : "");
        if (this.veraBillboardGen !== gen || afterPostersKey !== curOwnerKey) return [];
        const mapped = items.map((m) => ({
          poster: veraPosters[m.type + ":" + m.id] || null, // Vera: section 27
          veraNext: (veraPosters[m.type + ":" + m.id] && this.veraNext.get(m.type + ":" + m.id)) || null,
          id: m.id,
          type: m.type,
          name: m.name,
          description: m.description || "",
          background: hero.background(m),
          logo: artworkUrl(m.logo) || (isImdb(m.id) && metadataSource.englishArtFits(m._configuredMeta || !m._stock) ? art.logo(m.id) : null),
          year: m.releaseInfo ? String(m.releaseInfo) : "",
          runtime: formatRuntime(m.runtime),
          genres: (m.genres || m.genre || []).slice(0, 3),
          imdb: m.imdbRating || null,
        }));
        const delivOwner = typeof viewers !== "undefined" && viewers.current ? viewers.current() : null;
        const delivKey = ((delivOwner && delivOwner.id) || "anon") + ":" + ((delivOwner && delivOwner.stremioId) || "") + ":" + (settings.billboardSource || "mixed") + (allowAdultNow() ? ":ad" : "");
        this.veraBillboardDelivered = {
          owner: delivKey,
          source: (hero.veraMeta && hero.veraMeta.owner === delivKey && hero.veraMeta.source) || "stock",
        };
        if (this.veraBillboardPending && this.veraBillboardPending.gen === gen) this.veraBillboardPending.mapped = mapped;
        return mapped;
      },
      // Vera (REV 86): upgrades a profile's billboard from global stock fallback to its personalized AI slides
      // once the profile's library & For you cache finish loading (after a profile switch or cold 2.5 s timeout).
      async veraUpgradeBillboard() {
        if (!settings.billboard) return null;
        const curateWanted = typeof veraSearch !== "undefined" && !restrict.kidsAge() && !!apiKey("tmdbKey");
        if (!curateWanted) return null;
        const aiOn = typeof veraAi !== "undefined" && typeof veraAi.billboardAiEnabled === "function" && veraAi.billboardAiEnabled();
        const wantSource = aiOn ? "ai" : "det";
        const libraryPending = typeof veraSearch.libraryState === "function" && (veraSearch.libraryState() === "theirs" || (typeof veraSearch.libraryOnItsWay === "function" && veraSearch.libraryOnItsWay()));
        if (libraryPending) return null;
        const allowAdultNow = () => !!(typeof veraSearch !== "undefined" && typeof veraSearch.allowAdult === "function" && veraSearch.allowAdult());
        const curOwnerObj = typeof viewers !== "undefined" && viewers.current ? viewers.current() : null;
        const curOwnerKey = ((curOwnerObj && curOwnerObj.id) || "anon") + ":" + ((curOwnerObj && curOwnerObj.stremioId) || "") + ":" + (settings.billboardSource || "mixed") + (allowAdultNow() ? ":ad" : "");
        if (this.veraBillboardDelivered && this.veraBillboardDelivered.owner === curOwnerKey && this.veraBillboardDelivered.source === wantSource) return null;
        if (hero.veraMeta && hero.veraMeta.owner === curOwnerKey && hero.veraMeta.source === wantSource && hero.items.length >= 3) {
          return this.billboard();
        }
        if (typeof hero.reset === "function") hero.reset();
        else { hero.items = []; hero.veraMeta = null; hero.loading = null; hero.retryAt = 0; }
        const loaded = await hero.load({ waitForAi: true });
        if (!Array.isArray(loaded) || loaded.length < 3) return null;
        const afterOwner = typeof viewers !== "undefined" && viewers.current ? viewers.current() : null;
        const afterKey = ((afterOwner && afterOwner.id) || "anon") + ":" + ((afterOwner && afterOwner.stremioId) || "") + ":" + (settings.billboardSource || "mixed") + (allowAdultNow() ? ":ad" : "");
        if (afterKey !== curOwnerKey || !hero.veraMeta || hero.veraMeta.owner !== curOwnerKey || hero.veraMeta.source !== wantSource) return null;
        return this.billboard();
      },
      // Vera (REV 88): explicit sign-out & sign-in hooks invoked by dxbi-engine.js
      veraSignOut() {
        cloudSync.onSignOut();
        return { ok: true };
      },
      veraSignedIn() {
        cloudSync.onSignedIn();
        return { ok: true };
      },
      // Vera (REV 194): "Continue without an account" chosen in the app (cloudSync.enterGuest)
      async veraContinueAsGuest() {
        return { ok: await cloudSync.enterGuest() };
      },
      // Vera: the engine heard Stremio's account change (UserLoggedOut, a profile saved…): the account watch looks
      // now. It only acts when the account did change (a sign-out it already handled is left alone).
      veraWatchAccount() {
        cloudSync.nextLook = 0;
        cloudSync.watch();
        // (a sync running now: looked at again once it's likely done)
        if (cloudSync.busy) setTimeout(() => { cloudSync.nextLook = 0; cloudSync.watch(); }, 5000);
        return { ok: true };
      },
      // Vera (REV 86): pull-to-refresh on Home clears ONLY the active profile's recommendation/billboard caches
      // (preserving TMDB & multi-DB tag caches so rebuilds stay fast) and asks Stremio to sync library updates.
      veraSoftRefresh() {
        const curOwnerObj = typeof viewers !== "undefined" && viewers.current ? viewers.current() : null;
        const vid = curOwnerObj ? curOwnerObj.id : null;
        const sid = (curOwnerObj && curOwnerObj.stremioId) || null;
        const prefix = (vid || "anon") + ":" + (sid || "") + ":";
        this.veraBillboardGen = (this.veraBillboardGen || 0) + 1;
        if (this.veraBillboardPending && typeof this.veraBillboardPending.cancel === "function") this.veraBillboardPending.cancel();
        this.veraBillboardPending = null;
        this.veraBillboardDelivered = null;
        if (typeof veraAi !== "undefined" && typeof veraAi.clearBillboardCache === "function") {
          veraAi.clearBillboardCache(vid, sid);
        }
        if (typeof veraSearch !== "undefined") {
          if (typeof veraBillboardPool !== "undefined" && veraBillboardPool) {
            for (const k of [...veraBillboardPool.billboardCurating.keys()]) {
              if (k.startsWith(prefix)) veraBillboardPool.billboardCurating.delete(k);
            }
          }
          if (typeof veraMood !== "undefined" && veraMood) {
            for (const k of [...veraMood.moodRowsInFlight.keys()]) {
              if (k.startsWith(prefix)) veraMood.moodRowsInFlight.delete(k);
            }
            for (const [k, st] of [...veraMood.moodPools.entries()]) {
              if (k.startsWith(prefix)) {
                if (st) st.aborted = true;
                veraMood.moodPools.delete(k);
              }
            }
          }
          if (typeof veraAi !== "undefined" && typeof veraAi.readStore === "function") {
            const mc = veraAi.readStore("vera.moodRowCache", 1);
            let mcChanged = false;
            for (const k of Object.keys(mc.items || {})) {
              if (k.startsWith(prefix)) { delete mc.items[k]; mcChanged = true; }
            }
            if (mcChanged) veraAi.writeStore("vera.moodRowCache", mc, 24, 6 * 3600e3);
            const mr = veraAi.readStore("vera.moodRank", 1);
            let mrChanged = false;
            for (const k of Object.keys(mr.items || {})) {
              if (k.startsWith(prefix)) { delete mr.items[k]; mrChanged = true; }
            }
            if (mrChanged) veraAi.writeStore("vera.moodRank", mr, veraAi.MOOD_RANK_MAX || 60, veraAi.MOOD_RANK_TTL || 24 * 3600e3);
          }
        }
        try {
          const fy = JSON.parse(localStorage.getItem("dxbi.forYou") || "null");
          if (fy && (!vid || String(fy.sig || "").startsWith(vid + "|")) && (fy.profile || null) === sid) localStorage.removeItem("dxbi.forYou");
        } catch (_) { /* ignore */ }
        // (REV 167: no list from before the pull comes back, the copy the profile's devices share included; the list made
        // now replaces it for them too)
        if (typeof forYou !== "undefined") forYou.pull(vid);
        if (typeof hero !== "undefined") {
          hero.veraMeta = null;
          if (typeof hero.reset === "function") hero.reset();
          else hero.items = [];
        }
        try {
          const c = typeof core === "function" ? core() : null;
          if (c && typeof c.dispatch === "function") {
            c.dispatch({ action: "Ctx", args: { action: "SyncLibraryWithAPI" } });
          }
        } catch (_) { /* best-effort */ }
        return { ok: true };
      },
      // Vera: posters that finished after billboard()'s 4 s initial wait (TMDB + AI vision), so Home replaces
      // the fallback backdrop with the crisp poster once found instead of leaving it blurred until restart
      async veraBillboardLater() {
        if (!settings.billboard) return null;
        const p = this.veraBillboardPending;
        if (!p || p.gen !== this.veraBillboardGen || !Array.isArray(p.mapped)) return null;
        const startOwner = typeof viewers !== "undefined" && viewers.current ? viewers.current() : null;
        const startVid = startOwner ? startOwner.id : null;
        const startSid = (startOwner && startOwner.stremioId) || null;
        const sameViewer = () => {
          const now = typeof viewers !== "undefined" && viewers.current ? viewers.current() : null;
          return (!startVid || (now && now.id === startVid)) && ((now && now.stremioId) || null) === startSid;
        };
        if (!p.isDone() && p.foundSeq() === p.sentSeq) await p.wait(6000);
        if (this.veraBillboardPending !== p || p.gen !== this.veraBillboardGen || !sameViewer()) return null;
        if (!p.isDone() && p.foundSeq() !== p.sentSeq) await new Promise((r) => setTimeout(r, 250));
        if (this.veraBillboardPending !== p || p.gen !== this.veraBillboardGen || !sameViewer()) return null;
        const hasNew = p.foundSeq() !== p.sentSeq;
        const done = p.isDone();
        if (done) this.veraBillboardPending = null;
        if (!hasNew) return done ? null : { items: null, done: false };
        p.sentSeq = p.foundSeq();
        return {
          items: p.mapped.map((row) => {
            const k = row.type + ":" + row.id;
            const poster = p.out[k] || row.poster || null;
            return { ...row, poster, veraNext: (poster && this.veraNext.get(k)) || row.veraNext || null };
          }),
          done,
        };
      },
