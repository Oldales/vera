      // Who's watching? (choose one with viewers.select)
      // Vera: "Who's watching?" in the phone and iPad apps, with the computer's rules: leaving a kids
      // profile needs the parental PIN when one is set, and there are at most 8 viewers.
      async veraWho() {
        // (Stremio's profiles read first: with them on, Stremio's own PIN decides, not the lock below)
        if (typeof veraStremio !== "undefined" && !veraStremio.readOnce) await veraStremio.read().catch(() => {});
        const v = viewers.list();
        // Vera (REV 195): a viewer locked with "Ask for the PIN", or with a Stremio PIN while Stremio's profiles are away
        // (the one already selected too), opens with the PIN at every start, Who's watching on or off, one viewer or
        // more (mustChoose: the picker can't be dismissed until a viewer is opened)
        const mustChoose = viewers.lockedNow();
        const kidsBlocked = typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" && !!restrict.kidsAge() && !restrict.unlocked;
        return { show: (!!settings.whoIsWatching && v.list.length > 1) || (typeof veraStremio !== "undefined" && veraStremio.needsPin()) || mustChoose, mustChoose, pinSet: parentPin.isSet(), canAdd: !mustChoose && !kidsBlocked && (veraStremio.on() ? v.list.length < veraStremio.max : v.list.length < 8) };
      },
      async veraChooseViewer(id, pin) {
        // Vera (REV 195): what this choice started for (account and epoch), before anything is awaited: an answer
        // landing after a switch is dropped
        const at = parentPin.mark();
        if (typeof veraStremio !== "undefined" && !veraStremio.readOnce) await veraStremio.read().catch(() => {});
        if (!viewers.list().list.some((x) => x.id === id)) return { error: "That viewer isn't there any more." };
        // (a profile with a Stremio PIN while Stremio's profiles aren't loaded: a fresh look first)
        if (viewers.stremioLockedAway(viewers.list().list.find((x) => x.id === id))) await veraStremio.read().catch(() => {});
        const from = viewers.current();
        const to = viewers.list().list.find((x) => x.id === id);
        if (!to) return { error: "That viewer isn't there any more." };
        let checked = false;
        if ((from.kids || Number(from.maxAge) > 0) && id !== from.id && parentPin.isSet() && !(veraStremio.on() && to.stremioPin === "1")) {
          if (pin == null || pin === "") return { needPin: true, why: `Switching away from ${from.name} needs the parental PIN.` };
          const res = await this.veraPinCheck(pin);
          if (!res.ok) return { wrongPin: true, ...(res.locked ? { locked: true, retryAfterMs: res.retryAfterMs } : {}) };
          checked = true;
        }
        // Vera (REV 195): its Stremio PIN can't be checked here (Premium ended, or Stremio's page has no profiles for a
        // moment): the parental PIN opens it, and with none set it stays closed. Never checked as a Stremio PIN here.
        // The one already selected goes through this too, just like a switch to it (ViewerSafetySpec)
        const away = viewers.stremioLockedAway(to);
        if (away) {
          if (!parentPin.isSet()) return { error: viewers.awayRefused(to), away: true };
          if (!checked) {
            if (pin == null || pin === "") return { needPin: true, why: `${to.name}'s Stremio PIN can't be checked right now. Type the parental PIN.` };
            const res = await this.veraPinCheck(pin);
            if (!res.ok) return { wrongPin: true, ...(res.locked ? { locked: true, retryAfterMs: res.retryAfterMs } : {}) };
            checked = true;
          }
        }
        // Vera: a profile with "Ask for the PIN" (section 20; leaving a kids profile already asked)
        const locked = viewers.pinLocked(to);
        // (locked, and this device hasn't the parental PIN yet (it syncs): it stays closed, from any profile)
        if (locked && !parentPin.isSet()) return { error: `${to.name} is locked, and this device hasn't the parental PIN yet. Try again in a moment.` };
        if (locked && !checked) {
          if (pin == null || pin === "") return { needPin: true, why: `Opening ${to.name} needs the parental PIN.` };
          const res = await this.veraPinCheck(pin);
          if (!res.ok) return { wrongPin: true, ...(res.locked ? { locked: true, retryAfterMs: res.retryAfterMs } : {}) };
        }
        if (!parentPin.still(at)) return { error: "The account changed. Choose again." };
        if (!viewers.list().list.some((x) => x.id === id)) return { error: "That viewer isn't there any more." };
        if (locked || away) viewers.markOpened(id);
        // Vera: Stremio's own profiles: its PIN (4 digits), then Stremio switches (section 23)
        if (veraStremio.on()) {
          const target = viewers.list().list.find((x) => x.id === id);
          const locked = !!target && target.stremioPin === "1";
          // (Stremio opened it: it stays open in this run if Stremio's profiles go)
          const opened = () => { if (parentPin.still(at)) viewers.markOpened(id); return { ok: true }; };
          // (the one in use: Stremio's page unlocked, with its PIN when it has one)
          if (id === viewers.current().id) {
            if (!veraStremio.locked()) return opened();
            if (locked && (pin == null || pin === "")) return { needPin: true, why: "Type " + target.name + "'s PIN.", stremioPin: true };
            return (await veraStremio.unlock(id, locked ? pin : null)) ? opened() : locked ? { wrongPin: true, stremioPin: true } : { error: "Stremio didn't open the profile. Try again." };
          }
          if (locked && (pin == null || pin === "")) return { needPin: true, why: "Type " + target.name + "'s PIN.", stremioPin: true };
          if (await veraStremio.switchTo(id, locked ? pin : null)) return opened();
          return locked ? { wrongPin: true, stremioPin: true } : { error: "Stremio didn't switch profiles. Try again." };
        }
        viewers.select(id);
        return { ok: true };
      },
      // Vera: Stremio's own skip intro and credits, from the stream's hash the phone's player worked out (profiles.js)
      veraSkipGaps: (hash, size, filename, route, videoId) => (settings.skipButtons ? veraStremio.skipGaps(hash, size, filename, route, videoId) : { none: true }),
      // Vera: For you's newest titles, built with it (vera/search.js, forYou; patch.mjs section 17c). Asked after
      // phone.forYou, which builds them; empty when For you is off, for kids, or when it's dx.bi's own row
      veraNewForYou() {
        const cur = viewers.current();
        const isKids = typeof viewerIsRestricted === "function"
          ? viewerIsRestricted(cur, typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" ? Number(restrict.kidsAge()) || 0 : 0)
          : !!(cur && (cur.kids || Number(cur.maxAge) > 0)) || (typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" && Number(restrict.kidsAge()) > 0);
        if (!settings.forYou || isKids) return { name: "New for you", items: [] };
        const seed = forYou.seed();
        const demoteBb = (items) => (typeof veraSearch !== "undefined" && typeof veraSearch.demoteCrossRow === "function" && typeof veraSearch.activeBillboardIds === "function"
          ? veraSearch.demoteCrossRow(items, veraSearch.activeBillboardIds())
          : items);
        let data = seed && forYou.saved(forYou.sig(viewers.current().id, seed._id));
        if (data && data.fresh && data.fresh.length) data = { ...data, fresh: demoteBb(data.fresh) };
        return { name: "New for you", items: ((data && data.fresh) || []).map((i) => ({ id: i._id, type: i.type, name: i.name, poster: i.poster || null, year: i.year || null, ...(i.reason ? { reason: i.reason } : {}) })) };
      },
      // Vera: per-profile Home row impressions and title-page dwell signals (REV 69, vera/search.js)
      veraForYouSignal(viewerId, payload) {
        return veraSearch.noteForYouSignal(viewerId, payload);
      },
      // Vera: profiles on the phone (vera/patch.mjs section 20)
      async veraProfiles() {
        if (!veraStremio.readOnce) await veraStremio.read().catch(() => {});
        const v = viewers.list();
        // (the latest watched in one pass: the phone asks every 2 s while Who's watching is open)
        let last = null, lastAt = -Infinity;
        for (const i of stremioLibrary()) {
          if (!(i.state && i.state.lastWatched)) continue;
          const parsed = Date.parse(i.state.lastWatched);
          const at = Number.isNaN(parsed) ? -Infinity : parsed;
          if (!last || at > lastAt) { last = i; lastAt = at; }
        }
        const backdrop = !last ? "" : /^tt\d+$/.test(last._id) ? `https://images.metahub.space/background/medium/${last._id}/img` : /^https:\/\//.test(last.poster || "") ? last.poster : "";
        const list = v.list.map((x) => ({ id: x.id, name: x.name || "", colour: veraColour(x), icon: veraPicture(x) || null, image: veraImage(x) || null,
          kids: typeof viewerAgeCap === "function" ? viewerAgeCap(x) : (Number(x.kids) || (Number(x.maxAge) > 0 ? Number(x.maxAge) : 0)), accent: (ACCENTS[veraAccentKey(x.accent)] || x.accent === "poster") ? veraAccentKey(x.accent) : "", pinToOpen: viewers.pinLocked(x), autoplay: x.veraAutoplay !== "off",
          admin: x.stremioMaster === "1", stremioPin: x.stremioPin === "1", manageAddons: x.stremioAddons !== "" }));
        // Vera (REV 195): a locked viewer in use shows the picker at start (mustChoose: it stays until one is opened)
        const mustChoose = viewers.lockedNow();
        const kidsBlocked = typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" && !!restrict.kidsAge() && !restrict.unlocked;
        const show = (!!settings.whoIsWatching && v.list.length > 1) || (typeof veraStremio !== "undefined" && veraStremio.needsPin()) || mustChoose;
        const pinSet = parentPin.isSet();
        // Provably incapable of requiring a profile picker or PIN regardless of Stremio's profileLockTimeout.
        const instantHomeSafe = !show && !pinSet && list.length === 1 && list.every((p) => !p.pinToOpen && !p.stremioPin && !p.kids);
        return {
          current: viewers.current().id, show, mustChoose, instantHomeSafe, backdrop,
          stremio: veraStremio.on(), canManage: !mustChoose && (!veraStremio.on() || veraStremio.adminNow()), avatars: veraStremio.on() ? veraStremio.avatars() : [], // Vera: section 23
          pinSet, canAdd: !mustChoose && !kidsBlocked && (veraStremio.on() ? v.list.length < veraStremio.max : v.list.length < 8), editNeedsPin: pinSet && (mustChoose || viewers.anyKids() || v.list.some((y) => viewers.pinLocked(y))),
          colours: VERA_COLOURS, pictures: VERA_PICTURES,
          accents: Object.entries(ACCENTS).map(([key, hex]) => ({ key, hex, label: veraAccentLabel(key) })),
          ages: KID_LEVELS.map((l) => ({ age: l.age, label: l.label })),
          list,
        };
      },
      async veraPinCheck(pin) {
        const saved = store.get("parentPin", null);
        if (!saved) return { ok: true };
        if (pin == null || pin === "") return { ok: false };
        return parentPin.verify(pin, saved);
      },
      async veraPinRight(pin) {
        return !!(await this.veraPinCheck(pin)).ok;
      },
      // editing needs the PIN when there's one and a kids profile about (the computer's rule), and always
      // for a locked profile ("Ask for the PIN"), so unlocking it needs the PIN too
      async veraEditAllowed(pin, id) {
        // Vera: another profile than the main one: its own look only, with no PIN (section 25)
        if (veraStremio.on() && !veraStremio.adminNow()) return id === viewers.current().id ? null : { error: "Only the main profile can change other profiles, as in Stremio." };
        const x = viewers.list().list.find((y) => y.id === id);
        const locked = viewers.pinLocked(x);
        if (locked && !parentPin.isSet()) return { error: "This profile is locked, and this device hasn't the parental PIN yet. Try again in a moment." };
        // Vera (REV 195): while the profile in use is still locked, nothing is edited without the parental PIN
        const lockedHere = viewers.lockedNow();
        if (lockedHere && !parentPin.isSet()) return { error: "Open a profile first: editing profiles needs the parental PIN, and this device hasn't one." };
        if (!(parentPin.isSet() && (locked || lockedHere || viewers.anyKids()))) return null;
        if (pin == null || pin === "") return { needPin: true, why: "Editing profiles needs the parental PIN." };
        const res = await this.veraPinCheck(pin);
        if (res.changed) return { error: "The account changed. Nothing was saved." };
        return res.ok ? null : { wrongPin: true, ...(res.locked ? { locked: true, retryAfterMs: res.retryAfterMs } : {}) };
      },
      // change: any of { name, avatarColour, icon, image, accent, kids (age or 0), pinToOpen, autoplay }; all checked before any is kept
      async veraSaveProfile(id, change, pin) {
        const x = viewers.list().list.find((y) => y.id === id);
        if (!x) return { error: "That profile isn't there any more." };
        // Vera (REV 195): the account (and epoch) this save is for: a PIN hash or a Stremio answer that lands after a
        // sign-out and another sign-in (its viewer "main" too) never writes into that account (ViewerSafetySpec)
        const at = parentPin.mark();
        const gone = () => (!parentPin.still(at) ? { error: "The account changed. Nothing was saved." } : !viewers.list().list.some((y) => y.id === id) ? { error: "That profile isn't there any more." } : null);
        const c = change && typeof change === "object" ? { ...change } : {};
        // (a name another viewer here has is refused: sync would join the two)
        if (!veraStremio.on() && "name" in c && viewers.nameTaken(String(c.name || "").trim().slice(0, 20), id)) return { error: `There's a profile called ${String(c.name || "").trim().slice(0, 20)} already.` };
        const selfAccentOnly = id === viewers.current().id && Object.keys(c).length === 1 && "accent" in c && !viewers.lockedNow();
        const stop = selfAccentOnly ? null : await this.veraEditAllowed(pin, id);
        if (stop) return stop;
        const moved = gone();
        if (moved) return moved;
        // Vera: another profile than the main one changes only its own look: nothing goes to Stremio (section 25)
        const veraOwnLook = veraStremio.on() && !veraStremio.adminNow();
        if (veraOwnLook) {
          if (id !== viewers.current().id) return { error: "Only the main profile can change other profiles, as in Stremio." };
          if ("name" in c && String(c.name || "").trim() !== (x.name || "")) return { error: "Only the main profile can rename profiles, as in Stremio." };
          if ("kids" in c || "pinToOpen" in c || "manageAddons" in c) return { error: "Only the main profile can change that, as in Stremio." };
          // (a Stremio avatar picked: kept as its picture in Vera; Stremio's apps keep the one the main profile set)
          delete c.name;
        }
        // Vera: Stremio's own profiles: the name, Stremio avatar and "manage addons" are Stremio's (section 23)
        if (veraStremio.on() && !veraOwnLook) {
          const fields = {};
          if ("name" in c) { const n = String(c.name || "").trim().slice(0, 20); if (!n) return { error: "Type a name." }; fields.name = n; }
          const avatar = veraStremio.avatarOf(c.image);
          if (avatar != null) { fields.avatar = avatar; c.image = ""; c.icon = ""; c.avatarColour = ""; }
          if ("manageAddons" in c && !veraStremio.isMaster(id)) fields.can_manage_addons = !!c.manageAddons;
          delete c.name;
          delete c.manageAddons;
          if (Object.keys(fields).length) {
            const r = await veraStremio.update(id, fields);
            if (!r.ok) return r;
            const after = gone();
            if (after) return after;
          }
        }
        const name = "name" in c ? String(c.name || "").trim().slice(0, 20) : null;
        const age = "kids" in c ? Number(c.kids) || 0 : null;
        if (name === "") return { error: "Type a name." };
        if (c.avatarColour && !veraHex(c.avatarColour)) return { error: "That colour can't be used." };
        if (c.icon && !VERA_PICTURES.includes(c.icon)) return { error: "That picture can't be used." };
        if (c.image && !veraImageOk(c.image)) return { error: "That picture can't be used." };
        if (c.accent) {
          c.accent = veraAccentKey(c.accent);
          if (!ACCENTS[c.accent] && c.accent !== "poster") return { error: "That colour can't be used." };
        }
        if (c.pinToOpen && !parentPin.isSet()) return { error: "Set a parental PIN first." };
        if (age && !KID_LEVELS.some((l) => l.age === age)) return { error: "Pick one of the ages." };
        const look = {};
        if ("avatarColour" in c) look.avatarColour = c.avatarColour || "";
        if ("icon" in c) look.icon = c.icon || "";
        if ("image" in c) look.avatarImage = c.image || "";
        if ("accent" in c) look.accent = c.accent || "";
        if ("pinToOpen" in c) look.veraPin = c.pinToOpen ? "1" : "";
        if ("autoplay" in c) look.veraAutoplay = c.autoplay === false ? "off" : "";
        if (name != null && viewers.rename(id, name) === false) return { error: `There's a profile called ${name} already.` };
        if (Object.keys(look).length) viewers.setLook(id, look);
        if (age != null) viewers.setKids(id, age || null);
        return { ok: true };
      },
      // a photo from the phone: a JPEG data address (the app makes it 320 px and small)
      async veraSaveProfilePhoto(id, data, pin) {
        if (!viewers.list().list.some((y) => y.id === id)) return { error: "That profile isn't there any more." };
        const at = parentPin.mark();
        const stop = await this.veraEditAllowed(pin, id);
        if (stop) return stop;
        if (!parentPin.still(at)) return { error: "The account changed. Nothing was saved." };
        if (!viewers.list().list.some((y) => y.id === id)) return { error: "That profile isn't there any more." };
        if (!veraPhotoOk(data)) return { error: "That photo can't be used." };
        store.set(`avatarPhoto:${id}`, data);
        viewers.setLook(id, { avatarImage: `photo:${Date.now().toString(36)}`, icon: "" });
        return { ok: true };
      },
      // removing a profile needs the PIN whenever one is set
      async veraRemoveProfile(id, pin) {
        const v = viewers.list();
        if (!v.list.some((y) => y.id === id)) return { error: "That profile isn't there any more." };
        if (v.list.length < 2) return { error: "There has to be one profile." };
        if (!parentPin.isSet() && v.list.some((y) => y.id === id && viewers.pinLocked(y))) return { error: "This profile is locked, and this device hasn't the parental PIN yet. Try again in a moment." };
        if (!parentPin.isSet() && viewers.lockedNow()) return { error: "Open a profile first: deleting profiles needs the parental PIN, and this device hasn't one." };
        const at = parentPin.mark();
        if (parentPin.isSet()) {
          if (pin == null || pin === "") return { needPin: true, why: "Deleting a profile needs the parental PIN." };
          const res = await this.veraPinCheck(pin);
          if (!res.ok) return { wrongPin: true, ...(res.locked ? { locked: true, retryAfterMs: res.retryAfterMs } : {}) };
        }
        if (!parentPin.still(at)) return { error: "The account changed. Nothing was deleted." };
        if (!viewers.list().list.some((y) => y.id === id)) return { error: "That profile isn't there any more." };
        if (veraStremio.on()) { // Vera: section 23
          if (!veraStremio.adminNow()) return { error: "Only the main profile can delete profiles, as in Stremio." };
          const r = await veraStremio.remove(id);
          // (its Vera data goes on every device once the sync has the deletion: cloudSync.purgeDeleted)
          if (r && r.ok && parentPin.still(at)) viewers.forgetLater(id);
          return r;
        }
        if (viewers.list().list.length < 2) return { error: "There has to be one profile." };
        viewers.remove(id);
        return { ok: true };
      },
      // Vera: a Stremio profile's own PIN (4 digits; "" removes it), as in Stremio's settings (section 23)
      async veraStremioPin(id, pin) {
        if (!veraStremio.on()) return { error: "Stremio profiles aren't on." };
        if (viewers.lockedNow()) return { error: "Open this profile first before changing its PIN." };
        if (!veraStremio.adminNow()) return { error: "Only the main profile can change profiles, as in Stremio." };
        const clean = String(pin || "").replace(/\s/g, "");
        if (clean && !/^\d{4}$/.test(clean)) return { error: "Use 4 digits." };
        return veraStremio.update(id, { pin: clean });
      },
      // a parental PIN made on this device (Vera syncs it, as a hash, through its own sync service); changing one is on the computer
      async veraSetParentPin(pin) {
        if (parentPin.isSet()) return { error: "There's a parental PIN already." };
        // Vera (REV 195): it would open profiles whose Stremio PIN can't be checked: only from one that could
        if (!parentPin.mayCreate()) return { error: parentPin.createRefused() };
        const clean = String(pin || "").replace(/\s/g, "");
        if (!/^\d{4,8}$/.test(clean)) return { error: "Use 4 to 8 digits." };
        const at = parentPin.mark();
        const hash = await parentPin.hash(clean);
        if (!parentPin.still(at)) return { error: "The account changed. The PIN wasn't set." };
        if (parentPin.isSet()) return { error: "There's a parental PIN already." };
        parentPin.put(hash);
        return { ok: true };
      },
      // pictures: a viewer's shows, a show's characters, search, the illustrated set
      veraAvatarShows(id) { return veraCharacters.shows(id || viewers.current().id); },
      async veraAvatarCharacters(key, name) {
        try { return { list: await veraCharacters.of({ key: String(key || ""), name: String(name || "") }) }; } catch (_) { return { error: "Couldn't load the characters. Try again." }; }
      },
      async veraAvatarSearch(q) {
        const clean = String(q || "").trim().slice(0, 60);
        if (!clean) return { list: [] };
        try { return { list: await veraCharacters.search(clean) }; } catch (_) { return { error: "Couldn't search right now. Try again." }; }
      },
      veraIllustrated() { return VERA_ILLUSTRATED; },
      veraAddViewer(name, pin) {
        if (viewers.lockedNow()) return { error: "Open a profile first before adding a profile." };
        const finish = () => {
          const clean = String(name || "").trim().slice(0, 20);
          if (!clean) return { error: "Type a name." };
          // Vera: a Stremio profile (section 23)
          if (veraStremio.on()) return veraStremio.adminNow() ? veraStremio.create(clean) : { error: "Only the main profile can add profiles, as in Stremio: open " + ((viewers.list().list.find((x) => x.stremioMaster === "1") || {}).name || "it") + " first." };
          if (viewers.list().list.length >= 8) return { error: "There can be up to 8 viewers." };
          const viewer = viewers.add(clean);
          if (!viewer) return { error: `There's a profile called ${clean} already.` }; // Vera (REV 195): sync would join the two
          return { ok: true, id: viewer.id };
        };
        const kidsBlocked = typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" && !!restrict.kidsAge() && !restrict.unlocked;
        if (kidsBlocked || (parentPin.isSet() && viewers.anyKids())) {
          if (!parentPin.isSet()) return { error: "Adding a profile isn't allowed on a kids profile." };
          if (pin == null || pin === "") return { needPin: true, why: "Adding a profile needs the parental PIN." };
          const at = parentPin.mark();
          return this.veraPinCheck(pin).then((res) => {
            if (res.changed || !parentPin.still(at)) return { error: "The account changed. Nothing was saved." };
            if (!res.ok) return { wrongPin: true, ...(res.locked ? { locked: true, retryAfterMs: res.retryAfterMs } : {}) };
            return finish();
          });
        }
        return finish();
      },
      viewers() {
        const v = viewers.list();
        const cur = viewers.current();
        const curAccent = veraAccentKey(cur.accent || "");
        const accentKey = (ACCENTS[curAccent] || curAccent === "poster") ? curAccent : "";
        return { current: cur.id, accent: ACCENTS[veraAccent()] || ACCENTS.amber, ownAccent: !!ACCENTS[curAccent], accentKey, list: v.list.map((x) => ({ id: x.id, name: x.name || "", colour: veraColour(x), icon: veraPicture(x) || null, image: veraImage(x) || null, kids: !!x.kids })) };
      },
