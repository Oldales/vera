  // ---------------------------------------------------------------------------
  // Vera: Stremio's own profiles (Stremio Premium: up to 6 an account, each its own library, Continue
  // Watching, addons and PIN, the same in Stremio's own apps). With them, Vera's viewers are Stremio's
  // profiles, done Stremio's way, with Vera's extras on top:
  //  - one viewer for each profile, linked by its id (stremioId); a viewer of the same name is linked the
  //    first time, so it keeps its look, kids age, hidden titles and Home layout; the profile Stremio has
  //    selected is the current viewer (read every 3 s, and at once after each change made here)
  //  - choosing one switches Stremio's (SwitchProfile, with its own 4-digit PIN when it has one)
  //  - adding, renaming, deleting a profile, its avatar, PIN and "manage addons" are Stremio's
  //    (ProfilesManager); as in Stremio, only the main profile (Admin) changes profiles
  //  - dx.bi's own library and place per viewer are off (viewerLibrary.on): Stremio keeps them apart
  // Without Premium (or signed out) none of this applies and Vera's own viewers work as before.
  // ---------------------------------------------------------------------------
  const veraStremio = {
    profiles: null, // Stremio's profiles as last read (null: no Premium profiles)
    max: 6,
    norm(s) { return String(s || "").trim().toLowerCase(); },
    on() { return !!this.profiles; },
    avatarUrl(n) { return Number.isInteger(n) && n >= 0 && n <= 11 ? "https://www.stremio.com/images/avatars/avatar-" + n + ".png" : ""; },
    avatarOf(url) { const m = /^https:\/\/www\.stremio\.com\/images\/avatars\/avatar-(\d{1,2})\.png$/.exec(String(url || "")); return m && Number(m[1]) <= 11 ? Number(m[1]) : null; },
    avatars() { return Array.from({ length: 12 }, (_, i) => this.avatarUrl(i)); },
    async ctx() { const { getState } = core(); return getState ? await getState("ctx").catch(() => null) : null; },
    async read() {
      // Vera (REV 194): a ctx read before an account change, or overtaken by a newer read, is never applied: one from
      // account A that landed after A signed out and B signed in wrote A's profiles over B's viewers and marked B's
      // removed (their kids ages lost for good). Proved in vera/proofs/ProfileIsolationSpec.lean (acceptRead).
      const seq = (this.readSeq = (this.readSeq || 0) + 1);
      const epochAt = () => (typeof accountSession !== "undefined" ? accountSession.epoch : 0);
      const epoch = epochAt();
      const turn = this.coreTurn;
      const ctx = await this.ctx();
      if (!ctx || !ctx.profile) return this.profiles;
      if (epochAt() !== epoch || seq <= (this.appliedSeq || 0)) return this.profiles;
      // Vera (REV 88): ignore outgoing account's ctx while Logout is in flight so Account A's profiles cannot resurrect over tombstones
      if (typeof cloudSync !== "undefined" && typeof cloudSync.isSignedOutKey === "function" && ctx.profile.auth && cloudSync.isSignedOutKey(ctx.profile.auth.key)) return null;
      // Vera (REV 194): only the signed-in account's ctx counts (Stremio's page may have it before its storage does, or
      // still hold the last one's): read again on the next change. Then the account is settled before its profiles
      // are (a guest's or another account's viewers are forgotten first: cloudSync.reconcileAccount).
      if (typeof cloudSync !== "undefined" && typeof cloudSync.auth === "function") {
        const here = cloudSync.auth();
        const u = ctx.profile.auth && ctx.profile.auth.user;
        const theirs = u ? u.parent_id || u._id || null : null;
        if ((here ? here.id : null) !== theirs) return this.profiles;
        // Vera (REV 195): no one signed in, here or on the page: a guest choice waiting for that is carried out now
        if (!here && typeof cloudSync.confirmGuest === "function") cloudSync.confirmGuest(ctx);
        // (a switch made here is this read's own: its ctx is the signed-in account's, so it's applied)
        if (here && typeof cloudSync.claim === "function" && typeof cloudSync.local === "function" && cloudSync.local("dxbi.syncAccount") !== here.id) cloudSync.claim();
        if (epochAt() !== epoch && seq <= (this.appliedSeq || 0)) return this.profiles;
        // Vera (REV 195): a sign-in typed in this run counts for this account once its page shows it (viewers.proven)
        if (here && typeof viewers.bindProof === "function") viewers.bindProof(here.id);
      }
      this.appliedSeq = seq;
      this.readOnce = true; // (Stremio's page has a profile: what it says now counts)
      const list = ctx.profile.hasPremium && ctx.profile.auth && Array.isArray(ctx.userProfiles) && ctx.userProfiles.length ? ctx.userProfiles : null;
      // (the page's state says only that profiles are on (true); the account says how many (6))
      const most = Number(ctx.profile.features && ctx.profile.features.profiles);
      this.max = Number.isInteger(most) && most > 1 ? most : 6;
      const was = !!this.profiles;
      this.profiles = list;
      if (list) { this.reconcile(list); this.autoUnlock(); }
      else this.putBack();
      // (dx.bi's own library per viewer goes off or on with Stremio's profiles (viewerLibrary.on): what the core
      // already handed out was filtered the other way, so every list is read again. On the phone the first read is
      // before this one, and Continue Watching stayed empty until something else changed: REV 44)
      if (was !== !!list) { try { viewerLibrary.refresh(); } catch (err) { log("profiles: lists again", err); } }
      if (turn === this.coreTurn && typeof document !== "undefined" && document.body) delete document.body.dataset.dxSwitching;
      return list;
    },
    // Stremio's core is on another profile or account at once; Vera's viewer follows with the next read. In between, a
    // video could leave for mpv or VLC on the last viewer's rules, so it waits for that read (settle), and the desktop
    // app looks at the mark right before it opens one (externalPlayerGuard.ts). ExternalPlayerSpec.lean (settled)
    coreTurn: 0,
    coreSwitched() {
      this.coreTurn++;
      if (typeof document !== "undefined" && document.body) document.body.dataset.dxSwitching = "1";
    },
    // Whether Vera's viewer is the one Stremio's core is on, after asking it now
    async settle() {
      for (let i = 0; i < 3; i++) {
        const turn = this.coreTurn, asked = this.readSeq || 0;
        await this.read();
        if (turn === this.coreTurn && (this.appliedSeq || 0) > asked) return true;
      }
      return false;
    },
    // Vera's viewers follow Stremio's profiles (see above). A viewer with no profile (made on a device
    // before) is left out of the list but not deleted: "veraOutside" keeps it, and its hidden titles and
    // layout stay where they are.
    // Vera (REV 194): matched in passes over every profile, so no profile's fallback takes a viewer another profile
    // matches better (a viewer "main" named Sam went to the main profile when it came first, Sam's own got nothing):
    // 1. its own viewer (stremioId), 2. a viewer of the same name with no profile yet, the ones set aside
    // ("veraOutside") included, so a viewer set aside comes back with its kids age and hidden titles, 3. a viewer
    // minted bare for the profile (on another device before the one set aside arrived by sync) gives way to one of the
    // same name set aside (its hidden titles and the like move over: cloudSync.rekey; a viewer with anything of Vera's
    // set is never taken over), 4. the main profile: the viewer "main". Proved in vera/proofs/ProfileIsolationSpec.lean
    // (matchAll).
    MINTED_KEYS: ["id", "colour", "name", "stremioId", "stremioPin", "stremioMaster", "stremioAvatar", "stremioAddons"],
    reconcile(list) {
      const v = viewers.list();
      const asideAll = (Array.isArray(v.veraOutside) ? v.veraOutside : []).filter((y) => y && y.id && !v.list.some((z) => z.id === y.id));
      const aside = asideAll.filter((y) => !y.stremioId);
      const linkedAside = asideAll.filter((y) => y.stremioId); // (REV 195: a profile missing from one read, below)
      const pool = [...v.list, ...aside];
      const used = new Set();
      const free = (y) => !y.stremioId && !used.has(y.id);
      const sameName = (p) => (y) => free(y) && this.norm(y.name) === this.norm(p.name);
      const match = list.map(() => null);
      const take = (i, y) => { if (y && !used.has(y.id)) { match[i] = y; used.add(y.id); } };
      list.forEach((p, i) => take(i, [...v.list, ...linkedAside].find((y) => y.stremioId === p._id && !used.has(y.id))));
      list.forEach((p, i) => { if (!match[i]) take(i, pool.find(sameName(p))); });
      const moved = {};
      list.forEach((p, i) => {
        const y = match[i];
        if (!y || y.id !== p._id || !Object.keys(y).every((k) => this.MINTED_KEYS.includes(k))) return;
        const saved = aside.find(sameName(p));
        if (!saved) return;
        used.add(saved.id); // (the bare one stays used: it is replaced, not a profile deleted in Stremio)
        match[i] = saved;
        moved[y.id] = saved.id;
      });
      list.forEach((p, i) => { if (!match[i] && p.isMaster) take(i, pool.find((y) => free(y) && y.id === "main")); });
      const next = list.map((p, i) => {
        const old = match[i];
        const x = old ? { ...old } : { id: p._id, colour: VIEWER_COLOURS[v.list.length % VIEWER_COLOURS.length] };
        used.add(x.id);
        x.stremioId = p._id;
        x.name = String(p.name || x.name || "").slice(0, 20);
        x.stremioPin = p.hasPin ? "1" : "";
        x.stremioMaster = p.isMaster ? "1" : "";
        x.stremioAvatar = Number.isInteger(p.avatar) ? p.avatar : null;
        x.stremioAddons = p.canManageAddons === false ? "" : "1";
        return x;
      });
      const outside = v.list.filter((y) => !used.has(y.id));
      const sel = list.find((p) => p.selected) || list.find((p) => p.isMaster) || list[0];
      const current = (next.find((x) => x.stremioId === sel._id) || next[0]).id;
      const switched = current !== v.current; // (a bare viewer given way too: its stats are put away, then moved with rekey)
      // (the one it was on puts its watch stats and open title-page dwell away under its own name first: then
      // nothing of theirs is left for the switch to write under the new one's)
      if (switched) {
        try { stats.flush(); } catch (err) { log("profiles: stats", err); }
        if (typeof forYouSignals !== "undefined") { try { forYouSignals.onViewerSwitch(); } catch (_) { /* signals only */ } }
        if (typeof veraSearch !== "undefined" && typeof veraSearch.flushForYouSignals === "function") { try { veraSearch.flushForYouSignals(); } catch (_) { /* signals only */ } }
      }
      const out = { ...v, list: next, current };
      // Vera (REV 195): a viewer whose Stremio profile is missing from this read is set aside too, whole (kids age,
      // autoplay, PIN, hidden titles), never deleted: Stremio can hand over a stale or partial list (only the main
      // profile) for a moment, and a deletion from that went to every device, and Sam came back as a bare viewer with
      // no kids age. It comes back by its profile when that profile is listed again. Proved in
      // vera/proofs/ViewerSafetySpec.lean (partial_read_keeps)
      const keep = outside;
      // (set aside: what was, less the ones back in the list, and the ones left out now)
      const stillAside = [...(v.veraOutside || []).filter((y) => y && !used.has(y.id) && !keep.some((k) => k.id === y.id)), ...keep];
      if (stillAside.length) out.veraOutside = stillAside;
      else delete out.veraOutside;
      // (the bare viewer's own keys, hidden titles and the like, move to the one that took its place)
      if (Object.keys(moved).length && typeof cloudSync !== "undefined" && typeof cloudSync.rekey === "function") {
        try { cloudSync.rekey(moved); } catch (err) { log("profiles: rekey", err); }
      }
      if (!syncMerge.same(out, v)) viewers.save(out, { mirror: true });
      if (switched) viewers.veraHere(current);
    },
    // without Stremio's profiles (no Premium any more, or signed out): the viewers set aside come back
    putBack() {
      const v = viewers.list();
      if (!Array.isArray(v.veraOutside) || !v.veraOutside.length) return;
      // (REV 195: one set aside because its Stremio profile went missing stays aside: it is that profile's, and comes
      // back with it)
      const back = v.veraOutside.filter((y) => y && y.id && !y.stremioId && !v.list.some((z) => z.id === y.id));
      if (!back.length) return;
      const { veraOutside, ...rest } = v;
      const still = v.veraOutside.filter((y) => y && y.id && y.stremioId && !v.list.some((z) => z.id === y.id));
      viewers.save({ ...rest, list: [...v.list, ...back], ...(still.length ? { veraOutside: still } : {}) }, { mirror: true });
    },
    // Stremio's page locks its profiles on each start (its "lock profiles" setting): its own "Who's watching?"
    // stays up in the hidden page and nothing opens behind it, the player included, until a profile is
    // chosen there. Vera's picker is the one shown: choosing there (the same profile too) unlocks Stremio's,
    // with the profile's PIN when it has one.
    locked() { return typeof document !== "undefined" && !!document.querySelector('[class*="user-profiles-container"]'); },
    async unlock(viewerId, pin) {
      const x = this.find(viewerId);
      if (!x || !x.stremioId) return false;
      if (!this.locked()) return true;
      // (Stremio's error for this profile, a wrong PIN, ends the wait at once)
      const word = this.answerFor(x.stremioId);
      let refused = false;
      if (word) word.answer.then((ok) => { if (ok === false) refused = true; });
      this.switching++;
      try {
        if (!this.dispatch("Ctx", { action: "SwitchProfile", args: { profile_id: x.stremioId, pin: pin ? String(pin).replace(/\s/g, "") : null } })) return false;
        // (5 s, or on the phone and iPad as long as a switch waits there: on slow mobile data Stremio took 18 s)
        const end = Date.now() + (word ? this.SWITCH_WAIT : 4800);
        while (Date.now() < end && !refused) { await new Promise((r) => setTimeout(r, 300)); if (!this.locked()) return true; }
        return false;
      } finally {
        this.switching--;
        if (word) word.done();
        this.switchEnded = Date.now();
      }
    },
    // Stremio's answer to a SwitchProfile for this profile, where its core events reach the plugin: true for
    // "ProfileSwitched", false for an Error from a switch (this one's, unless it names another profile)
    answerFor(stremioId) {
      const hear = this.hear();
      if (!hear) return null;
      let listener = null;
      const answer = new Promise((resolve) => {
        listener = ({ event, args }) => {
          if (event === "ProfileSwitched" && args && args.uid === stremioId) resolve(true);
          else if (event === "Error" && /ProfileSwitched|SwitchProfile/.test(JSON.stringify(args || {}))) {
            // (the error's source is the ProfileSwitched event, whose one field is uid)
            const uid = args && args.source && args.source.args && args.source.args.uid;
            if (!uid || uid === stremioId) resolve(false);
          }
        };
        hear.push(listener);
      });
      return { answer, done: () => { const i = hear.indexOf(listener); if (i >= 0) hear.splice(i, 1); } };
    },
    // a profile without a PIN needn't be chosen again: unlocked as soon as it's seen locked
    // (a failed try waits longer each time, 6 s to a minute, and stops after 5 for the same profile)
    autoUnlock() {
      const x = viewers.current();
      // (not while a switch the viewer asked for waits for Stremio, nor for 15 s after one gave up: its own
      // SwitchProfile could undo a switch that lands late)
      if (!this.on() || !x || !x.stremioId || x.stremioPin === "1" || !this.locked() || this.unlocking || this.switching) return;
      if (Date.now() - (this.switchEnded || 0) < 15000) return;
      const t = this.tries && this.tries.id === x.id ? this.tries : (this.tries = { id: x.id, n: 0, next: 0 });
      if (t.n >= 5 || Date.now() < t.next) return;
      this.unlocking = true;
      this.unlock(x.id, null).then((ok) => {
        if (ok) { t.n = 0; t.next = 0; return; }
        t.n++;
        t.next = Date.now() + Math.min(60000, 6000 * 2 ** (t.n - 1));
      }).finally(() => { this.unlocking = false; });
    },
    // the profile in use has a PIN and Stremio's page is locked: it has to be typed (Vera's picker shows)
    needsPin() { const x = viewers.current(); return this.on() && !!x && x.stremioPin === "1" && this.locked(); },
    find(viewerId) { return viewers.list().list.find((y) => y.id === viewerId) || null; },
    isMaster(viewerId) { const x = this.find(viewerId); return !!x && x.stremioMaster === "1"; },
    adminNow() { return this.isMaster(viewers.current().id); },
    dispatch(action, args) {
      const { dispatch } = core();
      if (!dispatch) return false;
      try { dispatch({ action, args }); return true; } catch (err) { log("profiles: " + (args && args.action), err); return false; }
    },
    // waits (up to ms) for Stremio's profiles to show what was asked
    async until(test, ms) {
      for (const end = Date.now() + ms; Date.now() < end;) {
        const list = await this.read();
        if (list && test(list)) return true;
        await new Promise((r) => setTimeout(r, 300));
      }
      return false;
    },
    // Where Stremio's core events reach the plugin (the phone and iPad apps' engine: window.__veraCoreEvents), a
    // switch waits for the core's own answer, as Stremio's app does: "ProfileSwitched" for this profile, or an
    // Error from the switch (a wrong PIN), for up to 30 s. Looking at the profiles for 5 s gave up on a slow
    // switch (22 s on slow mobile data) that then went through behind the phone's back. Elsewhere (the
    // computer) it looks at the profiles every 300 ms for 5 s, as before (a switch takes about 1 s; Stremio says
    // nothing there when the PIN is wrong: it just doesn't switch).
    async switchTo(viewerId, pin) {
      const x = this.find(viewerId);
      if (!x || !x.stremioId) return false;
      const on = (list) => list.some((p) => p._id === x.stremioId && p.selected);
      const word = this.answerFor(x.stremioId);
      let stop = false;
      let timer = null;
      this.switching++;
      try {
        if (!this.dispatch("Ctx", { action: "SwitchProfile", args: { profile_id: x.stremioId, pin: pin ? String(pin).replace(/\s/g, "") : null } })) return false;
        if (!word) return this.until(on, 5000);
        // (Stremio's word, or its profiles already saying so: a switch to the one it's on gives no word at all)
        const seen = (async () => {
          for (const end = Date.now() + this.SWITCH_WAIT; !stop && Date.now() < end;) {
            const list = await this.read();
            if (list && on(list)) return true;
            await new Promise((r) => setTimeout(r, 300));
          }
          return null;
        })().catch(() => null);
        await Promise.race([word.answer, seen, new Promise((r) => { timer = setTimeout(r, this.SWITCH_WAIT); })]);
        // (heard, an error, or no word in time: what Stremio's profiles say now decides, and Vera's viewers follow)
        const list = await this.read();
        return !!list && on(list);
      } finally {
        stop = true;
        clearTimeout(timer);
        this.switching--;
        if (word) word.done();
        this.switchEnded = Date.now();
      }
    },
    SWITCH_WAIT: 30000,
    switching: 0,
    // Stremio's own skip intro and credits for any series ("skip gaps", Premium, built from what Stremio's viewers
    // skip): the core's player gets them from Stremio's servers as an episode plays, as its introOutro
    // (milliseconds: the intro's from and to, where the credits start). Present with neither: Stremio has
    // nothing for this episode. Absent: not asked for yet, or on its way. Seen on the phone (2026-11-19, The
    // Office 1x01): there within 5 s of Play, with no hash from Vera. The public core asks only once its player
    // has the video's OpenSubtitles hash (VideoParamsChanged), which Stremio's apps get from their streaming
    // server: when the phone's player gives one, it's sent once, in case this core still needs it.
    // Gives { intro, outro } (seconds), { none: true }, or { pending: true } after 8 s, to be asked again (12 s until
    // REV 121, past the 10 s the problem log calls stuck; and a core that doesn't answer is let go then too).
    async skipGaps(hash, size, filename, route, videoId) {
      const os = String(hash || "").toLowerCase();
      const { getState } = core();
      if (!getState || !route || !videoId) return { none: true };
      const handed = (this.hashSent ||= new Map());
      const still = () => this.hashSent === handed && location.hash === route;
      let sent = !/^[0-9a-f]{16}$/.test(os);
      const LATE = {};
      const inTime = (answer, end) => {
        let timer;
        return Promise.race([answer, new Promise((r) => { timer = setTimeout(() => r(LATE), end - Date.now()); })])
          .finally(() => clearTimeout(timer));
      };
      for (const end = Date.now() + 8000; Date.now() < end;) {
        if (!still()) return { none: true };
        const player = await inTime(getState("player").catch(() => LATE), end);
        if (!still()) return { none: true };
        // (a core that doesn't answer, or can't, is a failure the log names, and asked again: REV 122)
        if (player === LATE) throw new Error("Stremio didn't answer");
        // (the same route with the player on another video, or none yet: Stremio's hidden player is still moving on to
        // this episode, as after Next. Waited for within the 8 s, then "pending", never answered "none", and never handed
        // this episode's hash while it still holds the last one. REV 131)
        if (player?.selected?.streamRequest?.path?.id !== videoId) {
          await new Promise((r) => setTimeout(r, 1000));
          continue;
        }
        if (player.introOutro) {
          const { intro, outro } = player.introOutro;
          const ok = (n) => Number.isFinite(n) && n >= 0;
          const out = {};
          if (intro && ok(intro.from) && ok(intro.to) && intro.to > intro.from) out.intro = { start: intro.from / 1000, end: intro.to / 1000 };
          if (ok(outro) && outro > 0) out.outro = outro / 1000;
          return out.intro || out.outro ? out : { none: true };
        }
        if (!sent) {
          // (handed over once Stremio's core took it. One still on its way when the last ask ended is waited for, not sent
          // again: REV 122)
          const key = route + "|" + videoId + "|" + os;
          // (for this playback: another one, as Stremio's core loads its player, starts afresh: vera/watch.js, observe)
          if (!handed.has(key)) {
            const mine = { late: 0 };
            mine.took = Promise.resolve().then(() => core().dispatch({ action: "Player", args: { action: "VideoParamsChanged", args: { videoParams: { hash: os, size: Number(size) > 0 ? Number(size) : null, filename: filename ? String(filename) : null } } } }))
              .then(() => true, (err) => { log("skip gaps: hash", err); if (handed.get(key) === mine) handed.delete(key); return false; });
            handed.set(key, mine);
          }
          const mine = handed.get(key), took = await inTime(mine.took, end);
          if (!still()) return { none: true };
          if (took === false) throw new Error("Stremio refused the video hash");
          sent = took === true;
          // (never taken nor refused, ask after ask: the core doesn't answer)
          if (took === LATE && ++mine.late > 1) throw new Error("Stremio didn't answer");
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      // (unsent: the hash given couldn't be handed over, to be given again)
      return sent ? { pending: true } : { pending: true, unsent: true };
    },
    // Stremio's core events, where they reach the plugin (shared __veraOnCoreEvent hub on all apps, or legacy __dxbiEngine): their listeners
    hear() { return typeof window !== "undefined" && (typeof window.__veraOnCoreEvent === "function" || window.__dxbiEngine) ? (window.__veraCoreEvents = window.__veraCoreEvents || []) : null; },
    // only the fields given go to Stremio, as its own settings page does (an empty PIN removes it)
    async update(viewerId, fields) {
      const x = this.find(viewerId);
      if (!x || !x.stremioId) return { error: "That profile isn't there any more." };
      const args = { profile_id: x.stremioId };
      for (const [k, value] of Object.entries(fields)) if (value !== undefined) args[k] = value;
      if (!this.dispatch("ProfilesManager", { action: "UpdateProfile", args })) return { error: "Stremio isn't ready. Try again in a moment." };
      // (changing a PIN for another: Stremio shows only that there is one, so this can't see it land; it waits
      // a moment and says it was sent)
      if (fields.pin && x.stremioPin === "1") {
        await new Promise((r) => setTimeout(r, 3000));
        return { ok: true, sent: true };
      }
      const ok = await this.until((list) => {
        const p = list.find((y) => y._id === x.stremioId);
        return !!p && (fields.name === undefined || p.name === fields.name) && (fields.pin === undefined || !!p.hasPin === !!fields.pin) &&
          (fields.avatar === undefined || p.avatar === fields.avatar) && (fields.can_manage_addons === undefined || (p.canManageAddons !== false) === fields.can_manage_addons);
      }, 17000); // (the phone waits 20 s for an answer)
      return ok ? { ok: true } : { error: "Stremio is taking long. It may still save it: look again in a moment." };
    },
    async create(name) {
      const before = new Set((this.profiles || []).map((p) => p._id));
      if (before.size >= this.max) return { error: "There can be up to " + this.max + " profiles." };
      const taken = new Set((this.profiles || []).map((p) => p.avatar));
      const avatar = [...Array(12).keys()].find((n) => !taken.has(n)) ?? 0;
      if (!this.dispatch("ProfilesManager", { action: "CreateProfile", args: { name, clone_addons: true, can_manage_addons: true, avatar } })) return { error: "Stremio isn't ready. Try again in a moment." };
      // Vera (REV 195): only a new profile with this name is this one (another device may add 'Other' at the same
      // moment, and it could land first). Two new ones with this name can't be told apart: no id, so nothing is
      // changed on the wrong one. Proved in vera/proofs/ViewerSafetySpec.lean (created_is_named)
      const ours = (list) => list.filter((p) => p && !before.has(p._id) && this.norm(p.name) === this.norm(name));
      const ok = await this.until((list) => ours(list).length > 0, 17000);
      if (!ok) return { error: "Stremio is taking long. The profile may still appear: look again in a moment." };
      const made = ours(this.profiles || []);
      if (made.length !== 1) return { ok: true, id: null };
      const x = viewers.list().list.find((y) => y.stremioId === made[0]._id);
      return { ok: true, id: x ? x.id : made[0]._id };
    },
    async remove(viewerId) {
      const x = this.find(viewerId);
      if (!x || !x.stremioId) return { error: "That profile isn't there any more." };
      if (x.stremioMaster === "1") return { error: "The main profile can't be deleted." };
      if (!this.dispatch("ProfilesManager", { action: "DeleteProfile", args: { profile_id: x.stremioId } })) return { error: "Stremio isn't ready. Try again in a moment." };
      const ok = await this.until((list) => !list.some((p) => p._id === x.stremioId), 17000);
      return ok ? { ok: true } : { error: "Stremio is taking long. It may still delete it: look again in a moment." };
    },
  };
  // (read on Core ctx/profile events when available, with a calm backstop poll so profile changes from
  // Stremio's own apps or desktop lock screen still appear without 3 s WASM ctx cloning on mobile/TV)
  const veraProfilesHasEvents = typeof window !== "undefined" && typeof window.__veraOnCoreEvent === "function";
  if (veraProfilesHasEvents) {
    let veraProfilesEvTimer = 0;
    const veraProfilesSoon = () => {
      if (veraProfilesEvTimer) return;
      veraProfilesEvTimer = setTimeout(() => {
        veraProfilesEvTimer = 0;
        veraStremio.read().catch(() => {});
      }, 150);
    };
    window.__veraOnCoreEvent((ev) => {
      if (!ev) return;
      // Vera (REV 195): Stremio's core says UserAuthenticated only for a sign-in typed now (Authenticate), never for a
      // session restored at start; UserLoggedOut ends what it proved (viewers.proven)
      if (ev.name === "CoreEvent" && ev.args && ["ProfileSwitched", "UserAuthenticated", "UserLoggedOut"].includes(ev.args.event)) veraStremio.coreSwitched();
      if (ev.name === "CoreEvent" && ev.args && ev.args.event === "UserAuthenticated" && typeof viewers.signedInNow === "function") viewers.signedInNow();
      if (ev.name === "CoreEvent" && ev.args && (ev.args.event === "UserLoggedOut" || ev.args.event === "SessionDeleted") && typeof viewers.signedOutNow === "function") viewers.signedOutNow();
      if (ev.name === "NewState" && Array.isArray(ev.args) && ev.args.includes("ctx")) veraProfilesSoon();
      else if (ev.name === "CoreEvent" && ev.args && (ev.args.event === "ProfileSwitched" || ev.args.event === "UserAuthenticated" || ev.args.event === "UserLoggedOut" || ev.args.event === "UserPulledFromAPI")) veraProfilesSoon();
    });
  }
  const veraProfilesPollMs = veraProfilesHasEvents ? 30000 : 3000;
  setTimeout(function veraProfilesTick() { veraStremio.read().catch(() => {}).finally(() => setTimeout(veraProfilesTick, veraProfilesPollMs)); }, 1500);

