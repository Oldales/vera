  // Two copies of the same thing, from two devices. Nothing here touches the page or the store.
  // Vera: what makes up a viewer's look (see syncMerge.viewers)
  const VERA_LOOK = ["avatarColour", "icon", "accent", "avatarImage", "veraPin", "veraAutoplay"]; // Vera: and section 20's two
  const syncMerge = {
    // (whatever order the keys came in, or two devices would answer each other for ever)
    same(a, b) {
      const sorted = (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1))) : v);
      return JSON.stringify(a, sorted) === JSON.stringify(b, sorted);
    },

    copy(v) {
      return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
    },

    // Which viewer is picked belongs to each device
    shared(viewers) {
      const { current, veraHeld, ...rest } = viewers || {};
      return rest.removed ? { ...rest, removed: [...rest.removed].sort() } : rest;
    },

    // Devices made their viewers apart, so one person can have two ids: the same name is the same
    // person, and both devices settle on the smaller id. { value, aliases: { old id: kept id } }
    viewers(mine, theirs, theirsNewer) {
      const older = theirsNewer ? mine : theirs;
      const newer = theirsNewer ? theirs : mine;
      const removed = [...new Set([...((older && older.removed) || []), ...((newer && newer.removed) || [])])].sort().slice(-50);
      const byId = new Map();
      const newerIds = new Set(((newer && newer.list) || []).map((v) => v && v.id)); // Vera: for the look
      const lookNewer = new Map();
      for (const v of [...((newer && newer.list) || []), ...((older && older.list) || [])]) {
        if (v && v.id && byId.has(v.id)) {
          const kept = byId.get(v.id);
          const missing = VERA_LOOK.filter((k) => !(k in kept) && typeof v[k] === "string");
          if (missing.length) byId.set(v.id, { ...kept, ...Object.fromEntries(missing.map((k) => [k, v[k]])) });
          continue;
        }
        if (v && v.id && !byId.has(v.id) && !removed.includes(v.id)) {
          byId.set(v.id, v);
          lookNewer.set(v.id, new Set(newerIds.has(v.id) ? VERA_LOOK.filter((k) => k in v) : []));
        }
      }
      const aliases = {};
      const mergePair = (other, v, preferOther) => {
        const [keep, drop] = other.id < v.id ? [other, v] : [v, other];
        aliases[drop.id] = keep.id;
        const look = {};
        const fresh = new Set();
        for (const k of VERA_LOOK) {
          const inKeep = k in keep, inDrop = k in drop;
          if (!inKeep && !inDrop) continue;
          const keepNewer = inKeep && !!lookNewer.get(keep.id)?.has(k);
          const dropNewer = inDrop && !!lookNewer.get(drop.id)?.has(k);
          const from = !inKeep || (dropNewer && !keepNewer) ? drop : keep;
          look[k] = from[k];
          if (from === keep ? keepNewer : dropNewer) fresh.add(k);
        }
        const merged = preferOther ? { ...v, ...other, ...look, id: keep.id } : { ...drop, ...keep, ...look };
        byId.set(keep.id, merged);
        lookNewer.set(keep.id, fresh);
        byId.delete(drop.id);
        return merged;
      };
      const byStremio = new Map();
      for (const v of [...byId.values()]) {
        if (!v.stremioId) continue;
        const other = byStremio.get(v.stremioId);
        if (!other) { byStremio.set(v.stremioId, v); continue; }
        byStremio.set(v.stremioId, mergePair(other, v, true));
      }
      // Vera (REV 195): the same name is the same person only when two devices made them apart. Two that were side by
      // side in one device's list (or the account's) are two people, and stay two: their watch history never mixes.
      // Proved in vera/proofs/ViewerSafetySpec.lean (side_by_side_kept)
      const sides = [mine, theirs].map((x) => new Set(((x && x.list) || []).map((y) => y && y.id)));
      const together = (ids, id) => sides.some((side) => side.has(id) && [...ids].some((g) => side.has(g)));
      const byName = new Map();
      const members = new Map();
      for (const v of [...byId.values()]) {
        const name = String(v.name || "").trim().toLowerCase();
        const other = byName.get(name);
        if (!other) { byName.set(name, v); members.set(name, new Set([v.id])); continue; }
        if (other.stremioId && v.stremioId && other.stremioId !== v.stremioId) continue;
        if (together(members.get(name), v.id)) continue;
        members.get(name).add(v.id);
        byName.set(name, mergePair(other, v, false));
      }
      // Path-compress aliases so multi-hop merges (byStremio -> byName) point directly to the surviving id
      for (const k of Object.keys(aliases)) {
        let t = aliases[k];
        const seen = new Set([k]);
        while (aliases[t] && !seen.has(aliases[t])) { seen.add(t); t = aliases[t]; }
        aliases[k] = t;
      }
      // Vera (REV 195): two devices that each deleted a different one of the last two leave none: one comes back, the
      // same one whatever order they sync in (a restricted one first: kids, an age or a PIN, so no one is left
      // unrestricted; then the smaller id), its newer copy. Proved in ViewerSafetySpec.lean (merge_never_empties)
      let kept = removed;
      if (!byId.size) {
        const all = new Map();
        for (const v of [...((older && older.list) || []), ...((newer && newer.list) || [])]) if (v && v.id) all.set(v.id, v);
        const restricted = (x) => (Number(x.kids) > 0 || Number(x.maxAge) > 0 || x.veraPin === "1" || x.stremioPin === "1" ? 1 : 0);
        const best = [...all.values()].sort((a, b) => restricted(b) - restricted(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0];
        if (best) {
          byId.set(best.id, best);
          kept = removed.filter((id) => id !== best.id);
        }
      }
      // Vera (REV 195): at most 8 viewers, as adding allows. Two devices that each added the eighth before syncing made
      // nine: the extra ones wait whole in veraOver (never deleted: their hidden titles, places and ages stay), the
      // same ones whatever order the devices sync in (the main one and Stremio's profiles first, then restricted ones:
      // kids, an age or a PIN, then the older id), and come back as soon as there is room. Proved in
      // ViewerSafetySpec.lean (cap_holds, cap_loses_none)
      const MAX = 8;
      for (const x of [...((older && older.veraOver) || []), ...((newer && newer.veraOver) || [])]) {
        if (x && x.id && !byId.has(x.id) && !aliases[x.id] && !kept.includes(x.id)) byId.set(x.id, x);
      }
      let over = [];
      if (byId.size > MAX) {
        const rank = (x) => (x.id === "main" || x.stremioId ? 0 : Number(x.kids) > 0 || Number(x.maxAge) > 0 || x.veraPin === "1" ? 1 : 2);
        over = [...byId.values()].sort((a, b) => rank(a) - rank(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(MAX);
        for (const x of over) byId.delete(x.id);
      }
      const list = [...byId.values()];
      const here = aliases[mine && mine.current] || (mine && mine.current);
      const value = { list, current: list.some((v) => v.id === here) ? here : list[0] && list[0].id };
      // Vera (REV 195): the viewer in use here deleted on another device, with an age or kids cap: this device doesn't
      // fall back to the first viewer (often the main one, locked or an adult). It keeps that viewer's restrictions in
      // force (veraHeld, this device's own like current: never sent) and the picker stays until a viewer is chosen,
      // a locked one with its PIN. Proved in ViewerSafetySpec.lean (held_keeps_cap, held_forces_picker)
      if (value.current !== here && here) {
        const was = ((mine && mine.list) || []).find((x) => x && x.id === here) || (mine && mine.veraHeld && mine.veraHeld.id === here ? mine.veraHeld : null);
        if (was && (Number(was.kids) > 0 || Number(was.maxAge) > 0)) {
          value.current = here;
          value.veraHeld = syncMerge.copy(was);
        }
      }
      if (kept.length) value.removed = kept;
      if (over.length) value.veraOver = over;
      // Vera: viewers set aside while Stremio's own profiles are on (section 23), the newer copy of each
      const veraAside = [...((older && older.veraOutside) || []), ...((newer && newer.veraOutside) || [])].filter((x) => x && x.id && !byId.has(x.id) && !aliases[x.id] && !kept.includes(x.id));
      if (veraAside.length) value.veraOutside = [...new Map(veraAside.map((x) => [x.id, x])).values()];
      return { value, aliases };
    },

    // Title by title: a title only one has stays.
    // Vera (REV 195): a title both have is merged owner by owner against the account's copy both came from (base,
    // libraryOwners is SYNC_BASED now): an owner either device added stays, one either took off stays off. Before, the
    // newer copy won the title, so two viewers who saved the same title on two devices before syncing left one owner,
    // whichever synced last. With no base yet (the first exchange) both copies' owners stay. A title one device dropped
    // (its last owner deleted) stays dropped when the other didn't change it. Proved in ViewerSafetySpec.lean
    // (owner_added_kept, owner_removed_gone, owners_order_free)
    owners(mine, theirs, theirsNewer, aliases = {}, base = null) {
      const rename = (list) => [...new Set((Array.isArray(list) ? list : []).map((id) => aliases[id] || id))];
      const b = base && typeof base === "object" && !Array.isArray(base) ? base : null;
      const m = mine || {}, t = theirs || {};
      const out = {};
      const ids = [...new Set([...Object.keys(theirsNewer ? m : t), ...Object.keys(theirsNewer ? t : m)])];
      for (const id of ids) {
        const mm = id in m ? rename(m[id]) : undefined;
        const tt = id in t ? rename(t[id]) : undefined;
        const bb = b && id in b ? rename(b[id]) : undefined;
        let v;
        if (mm !== undefined && tt !== undefined) v = this.list(bb || [], mm, tt, theirsNewer, (x) => x);
        else if (b) v = this.three(bb, mm, tt, theirsNewer);
        else v = mm !== undefined ? mm : tt;
        if (v !== undefined) out[id] = v;
      }
      return out;
    },

    // Latest time of each title
    latest(mine, theirs) {
      const out = { ...(theirs || {}) };
      for (const [id, at] of Object.entries(mine || {})) out[id] = Math.max(Number(out[id]) || 0, Number(at) || 0);
      return out;
    },

    // Vera: what one side changed since base (the copy both came from) is kept; the newer copy wins only what
    // both changed. undefined: not there
    three(base, mine, theirs, theirsNewer) {
      if (this.same(mine, base)) return theirs;
      if (this.same(theirs, base)) return mine;
      return theirsNewer ? theirs : mine;
    },

    // Vera: kidsAllow ("type:id") and hidden ({ key, … }) title by title: one let through or hidden on one
    // device and another on the other, both stay; one taken out on one device stays out
    titles(base, mine, theirs, theirsNewer) {
      return this.list(base, mine, theirs, theirsNewer, (x) => (x && typeof x === "object" ? x.key : x));
    },

    // Vera: a profile's Home rows (homeLayout) and Library categories, part by part: a device that asks once a day can
    // change one thing on a copy another device has changed since. Both parts stay, and the newer copy wins what both
    // changed. Two first copies, neither device having seen the other's, are both made from nothing.
    // Proved in SyncPaceSpec.lean (both_edits_stay, first_copies_both_stay)
    // (null is a copy with everything taken out: no rows arranged, no categories)
    layout(base, mine, theirs, theirsNewer) {
      if (this.same(mine, base.v) || this.same(theirs, base.v)) return this.three(base.v, mine, theirs, theirsNewer); // (as it is)
      const o = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
      const full = (v) => ({ order: [], hidden: [], names: {}, ...(o(v) ? v : {}) });
      const b = full(base.v), m = full(mine), t = full(theirs), out = {};
      for (const k of new Set([...Object.keys(b), ...Object.keys(t), ...Object.keys(m)])) {
        let v;
        if (k === "hidden") v = this.titles(b[k], m[k], t[k], theirsNewer);
        else if (k === "names") {
          v = {};
          for (const n of new Set([...Object.keys(t[k] || {}), ...Object.keys(m[k] || {})])) {
            const name = this.three((b[k] || {})[n], (m[k] || {})[n], (t[k] || {})[n], theirsNewer);
            if (name !== undefined) v[n] = name;
          }
        } else if (k === "order" || (o(mine) && o(theirs))) v = this.three(b[k], m[k], t[k], theirsNewer);
        else v = o(mine) ? m[k] : t[k]; // (a mark beside the rows, vera42: an emptied copy says nothing of it)
        if (v !== undefined) out[k] = v;
      }
      return (out.order || []).length || out.hidden.length || Object.keys(out.names).length ? out : null;
    },
    categories(base, mine, theirs, theirsNewer) {
      if (this.same(mine, base.v) || this.same(theirs, base.v)) return this.three(base.v, mine, theirs, theirsNewer);
      const id = (c) => (c && typeof c === "object" && c.id) || null;
      const of = (v) => (v && Array.isArray(v.list) ? v.list : []);
      const by = (v) => new Map(of(v).filter(id).map((c) => [c.id, c]));
      const b = by(base.v), m = by(mine), t = by(theirs);
      const list = this.list(of(base.v), of(mine), of(theirs), theirsNewer, id).map((c) => {
        const bb = b.get(c.id), mm = m.get(c.id), tt = t.get(c.id);
        return mm && tt ? { ...c, name: this.three(bb && bb.name, mm.name, tt.name, theirsNewer), ids: this.titles(bb && bb.ids, mm.ids, tt.ids, theirsNewer) } : c;
      });
      return list.length ? { list } : null;
    },

    // Vera: a list item by item, by id(item) (titles above; REV 117's moods)
    list(base, mine, theirs, theirsNewer, id) {
      const arr = (list) => (Array.isArray(list) ? list : []);
      const byId = (list) => new Map(arr(list).filter((x) => id(x) != null).map((x) => [id(x), x]));
      const b = byId(base), m = byId(mine), t = byId(theirs);
      const out = [], seen = new Set();
      for (const x of theirsNewer ? [...arr(theirs), ...arr(mine)] : [...arr(mine), ...arr(theirs)]) {
        const k = id(x);
        if (k == null || seen.has(k)) continue;
        seen.add(k);
        const v = this.three(b.get(k), m.get(k), t.get(k), theirsNewer);
        if (v !== undefined) out.push(v);
      }
      return out;
    },

    // Vera (REV 117, Mood v2): a profile's moods (veraMoods:<viewer>): its own moods, favourites and pinned Home rows,
    // each one by one, so a mood pinned in one app and another pinned in another both stay, and one unpinned stays out.
    // Kept to what the moods screen keeps (8 pins, 12 own moods; the newer copy's first), or older apps would truncate
    // and propagate deletes on sync. When BOTH sides edited the same custom mood ID vs base, tie-break by updatedAt
    // (falling back to theirsNewer when missing or equal).
    moods(base, mine, theirs, theirsNewer) {
      const o = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
      const b = o(base), m = o(mine), t = o(theirs);
      const byId = (x) => (typeof x === "string" ? x : x && typeof x === "object" && typeof x.id === "string" ? x.id : null);
      const moodId = (x) => (x && typeof x === "object" && typeof x.id === "string" ? x.id : null);
      const bMap = new Map((Array.isArray(b.custom) ? b.custom : []).filter(moodId).map((x) => [x.id, x]));
      const mMap = new Map((Array.isArray(m.custom) ? m.custom : []).filter(moodId).map((x) => [x.id, x]));
      const tMap = new Map((Array.isArray(t.custom) ? t.custom : []).filter(moodId).map((x) => [x.id, x]));
      const cleanHex = (v, fb = "#9ad5ca") => (typeof v === "string" && /^#[0-9a-f]{3,8}$/i.test(v.trim()) ? v.trim() : fb);
      const mergedCustom = this.list(b.custom, m.custom, t.custom, theirsNewer, moodId).map((item) => {
        if (!item || !item.id) return item;
        const mi = mMap.get(item.id), ti = tMap.get(item.id), bi = bMap.get(item.id);
        let picked = item;
        if (mi && ti) {
          const mChanged = !bi || !this.same(bi, mi);
          const tChanged = !bi || !this.same(bi, ti);
          if (mChanged && tChanged) {
            const maxValidTs = Date.now() + 86400000;
            const validTs = (v) => {
              const n = typeof v === "number" && Number.isFinite(v) ? v : 0;
              return n > 0 && n <= maxValidTs ? n : 0;
            };
            const mu = validTs(mi.updatedAt);
            const tu = validTs(ti.updatedAt);
            if (mu > 0 && tu > 0 && mu !== tu) picked = tu > mu ? ti : mi;
          }
        }
        if (picked && typeof picked === "object" && (("color" in picked) || ("light" in picked))) {
          const next = { ...picked };
          if ("color" in next) next.color = cleanHex(next.color, "#9ad5ca");
          if ("light" in next) next.light = cleanHex(next.light, next.color || "#9ad5ca");
          return next;
        }
        return picked;
      }).slice(0, 12);
      return {
        ...(theirsNewer ? { ...m, ...t } : { ...t, ...m }),
        custom: mergedCustom,
        favorites: this.list(b.favorites, m.favorites, t.favorites, theirsNewer, (x) => (typeof x === "string" ? x : null)),
        pinnedHome: this.list(b.pinnedHome, m.pinnedHome, t.pinnedHome, theirsNewer, byId).slice(0, 8),
      };
    },

    // Vera: each viewer's own fields (a kids age set on one device, a name on another), worked out before
    // viewers() and put in both copies, so whichever copy it keeps has both. [mine, theirs]
    viewerFields(base, mine, theirs, theirsNewer) {
      const list = (v) => (v && Array.isArray(v.list) ? v.list : []);
      const b = new Map(list(base).filter((x) => x && x.id).map((x) => [x.id, x]));
      const m = new Map(list(mine).filter((x) => x && x.id).map((x) => [x.id, x]));
      const fixed = new Map();
      for (const x of list(theirs)) {
        const here = x && x.id && m.get(x.id);
        if (!here) continue;
        const was = b.get(x.id) || {};
        const out = {};
        for (const k of new Set([...Object.keys(was), ...Object.keys(here), ...Object.keys(x)])) {
          const v = this.three(was[k], here[k], x[k], theirsNewer);
          if (v !== undefined) out[k] = v;
        }
        fixed.set(x.id, out);
      }
      const put = (v) => (v && Array.isArray(v.list) ? { ...v, list: v.list.map((x) => (x && fixed.has(x.id) ? fixed.get(x.id) : x)) } : v);
      return [put(mine), put(theirs)];
    },

    // A viewer's places from two devices: the newest place per title wins
    progress(mine, theirs) {
      const out = { ...(theirs || {}) };
      for (const [id, r] of Object.entries(mine || {})) if (r && (!out[id] || (Number(r.at) || 0) > (Number(out[id].at) || 0))) out[id] = r;
      return out;
    },

    // Vera: settings one by one, the newest wins. An API key this device has isn't replaced by the empty one of a start
    // over made without it (vacant, vera/sync/vault.mjs): it goes up again, later than that. Proved in
    // vera/proofs/SyncEndpointSpec.lean (removal_arrives, vacant_never_beats_a_key)
    settings(mine, theirs) {
      const out = this.progress(mine, theirs);
      for (const [k, r] of Object.entries(theirs || {})) {
        const own = mine && mine[k];
        if (r && r.vacant && own && own.v && !((Number(own.at) || 0) > r.at)) out[k] = { v: own.v, at: r.at + 1 };
      }
      return out;
    },
  };

  const cloudSync = {
    dirty: new Set(),
    timer: 0,
    ranAt: 0, // when the last run ended: the next one by itself leaves some time (sendAt)
    waiting: new Map(), // key -> { first, last }: when it began to wait, and when it last changed (schedule)
    busy: false,
    lastTry: 0,
    retryAt: 0,
    failures: 0,
    rejectedKey: "",
    // keys the sync service doesn't know yet (a newer dx.bi than the service): left out, so the rest still syncs
    unknownKeys: new Set(),
    // Vera (REV 195): an entry too big for the sync service (its UTF-8 bytes, as the service counts them, over
    // SYNC_MAX_VALUE), key -> its revision then. It stays here, whole, and stays queued (never dropped, as a size
    // check counting characters did, nor sent again and again holding every other edit back with it: the service
    // refused the whole batch, four times, and a kids age with it). It is measured again when it changes here, and
    // logged once (sync http 413) and counted in the problem log's status (tooBigToSync).
    tooBig: new Map(),
    // and how many entries go in one request: halved when the service says the request is too much at once
    batchMax: 200,
    // Vera (REV 114, REV 117): settings added after some sync services were deployed. One that refuses them refuses the
    // whole settings record ("Invalid settings schema"), which held every other entry back: then they're left
    // out of settings for this session, and the rest syncs.
    newSettingFields: ["tvdbKey", "veraOpenRouterKey", "veraAiModel", "veraAiBillboard", "veraAiPosterCheck", "veraUpNextCard", "veraSkipCredits", "veraAiStreamCheck"],
    // Newest-first tiers so an older sync service drops only the settings it doesn't know yet and keeps syncing the rest
    newSettingTiers: [
      ["veraAiStreamCheck"],
      ["veraSkipCredits"],
      ["veraUpNextCard"],
      ["tvdbKey", "veraOpenRouterKey", "veraAiModel", "veraAiBillboard", "veraAiPosterCheck"],
    ],
    droppedSettingTiers: 0,
    // Vera: when the older service last refused them (vera.syncSettingsUpgrade:<account>, { at, n }), so a restart
    // within a day sends settings without them again instead of a refused upload first; past a day, or once one of
    // them is changed on this device, they're offered again in full
    settingsRefusedAt: 0,
    // (L9) the newest change to a left-out setting when it was refused: a later change offers it again at once.
    // Kept apart from settingsRefusedAt, this device's own clock at the refusal, so a setting changed on a device
    // whose clock runs ahead can't put the daily recheck off by as much again
    settingsEditedAt: 0,
    settingsMarkFor: "",
    SETTINGS_RECHECK: 86400000,
    settingsUpgradeMark(raw) {
      if (raw == null || raw === "") return null;
      // ("1": an older Vera's marker, with no time: offered again in full)
      if (raw === "1") return { at: 0, edited: 0, n: this.newSettingTiers.length };
      try {
        const m = JSON.parse(raw);
        const saved = Number(m && m.at);
        const n = Math.floor(Number(m && m.n));
        if (Number.isFinite(saved) && saved >= 0 && n > 0) {
          // (a time ahead of this clock, an older Vera's that took the edit's time, is now: the recheck is a day off at most)
          const at = Math.min(saved, Date.now());
          const edited = Number(m.edited);
          return { at, edited: Number.isFinite(edited) && edited >= 0 ? edited : saved, n: Math.min(n, this.newSettingTiers.length) };
        }
      } catch (_) { /* below */ }
      return { at: 0, edited: 0, n: this.newSettingTiers.length };
    },
    get olderSettings() { return this.droppedSettingTiers > 0; },
    set olderSettings(v) { this.droppedSettingTiers = v ? this.newSettingTiers.length : 0; },
    droppedSettingFields() {
      const out = [];
      for (let i = 0; i < this.droppedSettingTiers && i < this.newSettingTiers.length; i++) out.push(...this.newSettingTiers[i]);
      return out;
    },

    hasVault(accountId = this.auth()?.id) {
      return !!(accountId && typeof veraVault !== "undefined" && veraVault && typeof veraVault.current === "function" && veraVault.current(accountId));
    },

    settingsForService(v, accountId = this.auth()?.id) {
      if (!v || typeof v !== "object") return v;
      // Proved in vera/proofs/SyncEndpointSpec.lean (no_vault_omits_credentials, unreadable_never_overwritten): skip
      // CREDENTIAL_KEYS until vault is enabled; then one the account has but this device can't open, and one never typed
      // (at 0: only a key taken out goes up empty)
      const vault = this.hasVault(accountId);
      const left = vault ? this.leftOut(accountId) : {};
      const skip = typeof CREDENTIAL_KEYS === "undefined" ? [] : CREDENTIAL_KEYS.filter((f) => v[f] && (!vault || left[f] === "sealed" || (v[f].v === "" && !(Number(v[f].at) > 0))));
      if (!this.droppedSettingTiers && !skip.length) return v;
      const supported = { ...v };
      if (this.droppedSettingTiers) {
        for (const f of this.droppedSettingFields()) delete supported[f];
      }
      for (const f of skip) delete supported[f];
      return supported;
    },

    // Vera: the account's API keys this device couldn't take in ({ field: "sealed" | "plain" }), kept over restarts: the
    // rest syncs on, and theirs stays as it is until the right recovery key is saved here (recoveryKeySaved)
    LEFT_OUT: "vera.syncLeftOut:",
    leftOut(accountId) {
      try { return JSON.parse(this.local(this.LEFT_OUT + accountId) || "{}") || {}; } catch (_) { return {}; }
    },
    noteLeftOut(accountId, left) {
      this.local(this.LEFT_OUT + accountId, left.size ? JSON.stringify(Object.fromEntries(left)) : null);
    },
    leftOutMessage(accountId) {
      const kinds = Object.values(this.leftOut(accountId));
      if (kinds.includes("sealed")) return this.hasVault(accountId)
        ? "This device's recovery key doesn't open all of the account's API keys. Enter the key your other devices use, or start over with a new one."
        : "Enter this account's sync recovery key to sync API keys.";
      return kinds.length ? "The sync server sent an API key that isn't encrypted. It was left out." : "";
    },

    // Vera: a recovery key saved on this device: everything is asked for again (what was left out while the cursor moved
    // on comes back), and the settings go up encrypted. known: the account's API keys it doesn't open though what's inside
    // is known (vault.configure): merged here as if they had come, and up again under this recovery key, later than they
    // were. Proved in vera/proofs/SyncEndpointSpec.lean (skipped_arrives_after_key, saved_key_opens_known, mixed_keys_heal)
    recoveryKeySaved(accountId, known = {}) {
      this.local(this.LEFT_OUT + accountId, null);
      const sinceKey = "vera.syncSince:" + accountId;
      if (this.local(sinceKey)) this.local(sinceKey, "0");
      const had = store.data.settings, fields = Object.keys(known);
      if (fields.length) {
        const v = syncMerge.settings(had && had.v, known);
        for (const f of fields) v[f] = { ...v[f], at: Math.max(Number(v[f].at) || 0, known[f].at + 1) };
        store.put("settings", { ...had, t: this.time(had && had.t), v });
      }
      this.dirty.add("settings");
      this.saveQueue();
    },

    // Vera: the account's room on the service is used up: what didn't fit (noRoom) stays queued here and is tried again
    // in an hour, and the rest goes. These never wait for it, nor does something being cleared, which makes room.
    // Proved in vera/proofs/SyncEndpointSpec.lean (refused_takes_no_room, urgent_fits_beside_growth)
    noRoom: new Set(),
    noRoomUntil: 0,
    urgent(k) {
      const e = store.data[k];
      return /^(viewers|kidsAllow|parentPin|hidden:[\w-]{1,40})$/.test(k) || !e || e.v === undefined || e.v === null;
    },
    held(k) {
      return this.tooBig.has(k) || (this.noRoom.has(k) && Date.now() < this.noRoomUntil);
    },
    holdNoRoom(keys) {
      for (const k of keys) { this.dirty.add(k); this.noRoom.add(k); }
      this.noRoomUntil = Date.now() + 3600000;
      globalThis.veraLog?.add("sync", "http", { errorCode: 413 });
      this.tellNoRoom();
    },
    fullMessage() {
      return this.noRoom.size ? "Your account's sync space is full. Profiles, kids settings and hidden titles go first; newer watch stats, places and lists stay on this device for now. Deleting a profile you don't use makes room." : "";
    },
    // (once a week at most, and never over a video)
    tellNoRoom() {
      const key = "vera.syncFullTold:" + ((this.auth() || {}).id || "");
      const show = typeof window !== "undefined" && window.StremioEnhancedAPI && window.StremioEnhancedAPI.showAlert;
      if (!show || Date.now() - (Number(this.local(key)) || 0) < 7 * 86400000 || /^#\/player/.test((window.location && window.location.hash) || "")) return;
      this.local(key, String(Date.now()));
      show("warning", "Sync is full", this.fullMessage(), ["OK"]);
    },

    // Vera: a time set while this device's clock was ahead is refused by the service for as long as it lies ahead, and
    // everything sent with it. It becomes now (the change was made no later), so a change made afterwards on another
    // device still wins, and no earlier than the account's copy it was made from. The times inside (each setting, each
    // place, each dismissed row) go with it, or they would beat every other device's for as long.
    // Now is the service's, never this device's own clock alone: by a slow one the account's own times look ahead, and by
    // a fast one its own don't. Proved in vera/proofs/SyncEndpointSpec.lean (clamp_accepted, clamp_after_base,
    // later_edit_wins, accounts_times_stay)
    AHEAD: 23 * 3600000,
    clock: null, // the service's time less this device's, by its last answer
    seenNow: 0, // the service's time in that answer
    askClock: "", // "ask": the next exchange only receives, for the service's time; "asked": it came
    heardWall: 0, // this device's clock and a steady timer, at that answer
    heardSteady: 0,
    steady: () => (typeof performance !== "undefined" ? performance.now() : NaN),
    // since: the service's time in an earlier start's last answer. Infinity: not known at all, so nothing is ahead of it.
    // Once the steady timer disagrees with this device's clock (it was set right meanwhile, or the device slept), the
    // difference to the service's says nothing until the next answer. Proved in SyncEndpointSpec.lean
    // (corrected_clock_not_ahead)
    serverNow(since = 0) {
      const seen = Math.max(since, this.seenNow);
      const jumped = Math.abs((Date.now() - this.heardWall) - (this.steady() - this.heardSteady)) > 600000;
      if (this.clock === null || jumped) return seen ? Math.max(Date.now(), seen) : Infinity;
      return Math.max(Date.now() + this.clock, seen);
    },
    heardTime(now) {
      if (!(Number(now) > 0)) return;
      this.heardWall = Date.now();
      this.heardSteady = this.steady();
      this.clock = Number(now) - this.heardWall;
      this.seenNow = Number(now);
    },
    // The time of something done now: the service's where it's known, and always after what it replaces (was), so a place
    // saved here isn't lost to the one it was watched on from because this device's clock is slow.
    // Proved in vera/proofs/SyncEndpointSpec.lean (place_moves_on, later_place_wins)
    time(was = 0) {
      const now = this.serverNow(Number(this.local("vera.syncSince:" + ((this.auth() || {}).id || ""))) || 0);
      return Math.max(Number.isFinite(now) ? now : Date.now(), (Number(was) || 0) + 1);
    },
    clampTimes(since = 0) {
      const now = this.serverNow(since), ahead = (t) => Number(t) > now + this.AHEAD;
      for (const [k, e] of Object.entries(store.data)) {
        if (!SYNCED.test(k) || !e) continue;
        const late = ahead(e.t);
        let v = e.v, changed = late;
        if ((late || k === "settings") && v && typeof v === "object" && /^(settings$|progress:|cwDismissed:)/.test(k)) {
          v = Object.fromEntries(Object.entries(v).map(([id, r]) => {
            if (typeof r === "number" && ahead(r)) return (changed = true), [id, now];
            if (r && typeof r === "object" && ahead(r.at)) return (changed = true), [id, { ...r, at: now }];
            return [id, r];
          }));
        }
        if (changed) store.put(k, { ...e, t: late ? Math.max(now, (Number(e.base && e.base.t) || 0) + 1) : e.t, v });
      }
    },

    // (the base of a key merged by its times alone is only when the account had it: a second copy of every place would
    // double what this device stores)
    baseOf(k, t, v) {
      return /^(progress|cwDismissed):/.test(k) ? { t, v: null } : { t, v: syncMerge.copy(v) };
    },

    builtInEndpoint() {
      return typeof SYNC_ENDPOINT === "string" ? SYNC_ENDPOINT.trim() : "";
    },

    storedEndpoint() {
      return String(this.local(this.ENDPOINT_KEY) || "").trim();
    },

    activeEndpoint() {
      if (typeof resolveSyncEndpoint === "function") {
        return resolveSyncEndpoint({
          enabled: settings.profileSync !== false,
          stored: this.storedEndpoint(),
          builtIn: this.builtInEndpoint(),
        });
      }
      if (settings.profileSync === false) return "";
      const stored = this.storedEndpoint();
      if (stored.toLowerCase() === "off") return "";
      return stored || this.builtInEndpoint();
    },

    // Nothing leaves a device with a single viewer: there's nothing to keep apart. (Unless it's down to
    // one because a viewer was removed: the other devices have to hear of that.)
    on() {
      if (!this.activeEndpoint()) return false;
      const v = viewers.list();
      // Vera: a signed-in device syncs even with a single viewer (to hear of the account's other ones)
      return settings.profileSync !== false && (v.list.length > 1 || !!(v.removed && v.removed.length) || !!this.auth());
    },

    _authRaw: null,
    _authVal: null,
    auth() {
      try {
        const raw = localStorage.getItem("profile") || "";
        if (raw === this._authRaw) return this._authVal ? { ...this._authVal } : null;
        const profile = raw ? JSON.parse(raw) : null;
        const a = profile && profile.auth;
        const val = a && a.key && a.user && a.user._id ? { key: a.key, id: a.user.parent_id || a.user._id, self: a.user._id } : null; // Vera: a Stremio profile's main account (section 23)
        this._authRaw = raw;
        this._authVal = val;
        return val ? { ...val } : null;
      } catch (_) { return null; }
    },

    local(name, value) {
      try {
        if (value === undefined) return localStorage.getItem(name);
        if (value === null) localStorage.removeItem(name);
        else localStorage.setItem(name, value);
      } catch (_) { /* storage full or blocked */ }
      return null;
    },

    // Vera (REV 195): a change is queued even with sync off or offline (sent once it's on again), and the queue is
    // kept with the account's marker (vera.syncQueue:<account>), so an edit that couldn't go up survives a restart:
    // the service only sends what changed since the last exchange, so a lost edit would never be sent at all.
    // Changes from other devices (store.put) are never queued. Proved in ViewerSafetySpec.lean (edit_survives_restart)
    changed(key) {
      if (!SYNCED.test(key) || !this.auth()) return; // (signed out: nothing is meant to leave the device)
      this.tooBig.delete(key); // (REV 195: changed: measured again)
      if (this.urgent(key)) this.noRoom.delete(key);
      this.dirty.add(key);
      const now = Date.now(), had = this.waiting.get(key);
      this.waiting.set(key, { first: had ? had.first : now, last: now });
      this.saveQueue();
      if (this.on()) this.schedule();
    },

    // What the service said of itself in its last answer (vera.syncService, for the address in use only): api 3 takes the
    // session in the body and packed values, and says in its answer whether anything is shared with this account; log: whether it
    // keeps problem logs. {}: an older service, or one not heard yet.
    SERVICE: "vera.syncService",
    _serviceRaw: null,
    _serviceVal: {},
    service() {
      const raw = this.local(this.SERVICE);
      if (raw !== this._serviceRaw) {
        let v = null;
        try { v = JSON.parse(raw || "null"); } catch (_) { v = null; }
        this._serviceRaw = raw;
        this._serviceVal = v && typeof v === "object" ? v : {};
      }
      return this._serviceVal.at && this._serviceVal.at === this.activeEndpoint() ? this._serviceVal : {};
    },
    noteService(answer, endpoint) {
      const next = Number(answer.api) >= 3 ? JSON.stringify({ at: endpoint, api: Number(answer.api), log: answer.log !== false }) : null;
      if (next !== this.local(this.SERVICE)) this.local(this.SERVICE, next);
    },
    forgetService() { this.local(this.SERVICE, null); },

    // The pace (vera/sync/pace.js): how often this device asks, and how long a change waits
    OTHERS: "vera.syncOthers:", // when another device of the account last changed something, by the service's clock
    SYNCED_AT: "vera.syncAt:", // when this device last had an answer, by its own clock
    player: { on: false, at: 0 }, // whether the player plays, and when it last said so
    // (a player that stopped saying where it is has gone)
    playing() { return this.player.on && Math.abs(Date.now() - this.player.at) < 120000; },
    others() {
      const id = (this.auth() || {}).id || "";
      let at = Number(this.local(this.OTHERS + id)) || 0;
      if (!at) {
        // (a device from before this rule: the copies the account's other devices keep here say when they were made)
        const mine = "_" + (store.get("statsDevice", null) || "");
        for (const [k, e] of Object.entries(store.data)) if (SYNC_PER_DEVICE.test(k) && e && e.v && !k.endsWith(mine)) at = Math.max(at, Number(e.t) || 0);
      }
      const now = this.serverNow(Number(this.local("vera.syncSince:" + id)) || 0);
      return syncPace.others(at ? Math.max(0, ((Number.isFinite(now) ? now : Date.now()) - at) / 1000) : null);
    },
    // Entries another device changed. A first exchange brings the account as it is, this device's own from before a
    // sign-out too: that counts as another device for three days, and whatever one changes after that goes on from there.
    heardOthers(received, first, now, id) {
      let at = Number(this.local(this.OTHERS + id)) || 0;
      for (const e of received) {
        const own = e && store.data[e.k];
        if (e && Number(e.t) > 0 && !(own && (own.t === e.t || syncMerge.same(own.v, e.v)))) at = Math.max(at, Math.min(Number(e.t), now));
      }
      if (first && at) at = Math.min(at, now - 27 * 86400000);
      if (at) this.local(this.OTHERS + id, String(at));
    },
    // Seconds since this device last had an answer. (A clock set back says nothing.)
    sinceSynced() {
      const at = Number(this.local(this.SYNCED_AT + ((this.auth() || {}).id || ""))) || 0;
      return at && Date.now() >= at ? (Date.now() - at) / 1000 : Infinity;
    },
    due(moment) {
      return syncPace.due(this.others(), moment, this.playing(), this.sinceSynced());
    },
    // The app started, is in front again, or stays open: asks when it's time to
    look(moment) {
      if (!this.on() || this.busy || Date.now() - this.lastTry <= 15000 || !this.due(moment)) return;
      this.run();
    },
    // The watch diary (vera/stats/sync.js) goes with the sync that watching makes: since when some of it waits, or null
    diaryWaiting() { return typeof veraStats !== "undefined" ? veraStats.diaryWaiting() : null; },
    diaryWaits() { if (this.auth() && this.on()) this.schedule(); },
    // What Stremio's page tells its core of the player (every app's player goes through it)
    observe(a, model) {
      const was = this.playing(), now = Date.now();
      if (a && a.action === "Unload" && (!model || model === "player")) this.player = { on: false, at: now };
      else if (a && a.action === "Load" && a.args && a.args.model === "Player") this.player = { on: true, at: now };
      else if (a && a.action === "Player" && a.args) {
        const { action, args } = a.args;
        if (action === "PausedChanged") this.player = { on: !(args && args.paused), at: now };
        else if (action === "TimeChanged") this.player = { ...this.player, at: now };
      }
      // (paused or closed: what waited for that goes soon)
      if (was && !this.playing() && (this.dirty.size || this.diaryWaiting()) && this.on()) this.schedule();
    },

    QUEUE: "vera.syncQueue:",
    queueLoaded: "",
    queueSaved: null,
    loadQueue() {
      const marker = this.local("dxbi.syncAccount");
      if (!marker || this.queueLoaded === marker) return;
      const auth = this.auth();
      if (auth && auth.id !== marker) return; // (another account: reconcileAccount forgets the last one's first)
      this.queueLoaded = marker;
      const saved = this.local(this.QUEUE + marker);
      let keys = [];
      try { keys = JSON.parse(saved || "[]"); } catch (_) { keys = []; }
      for (const k of Array.isArray(keys) ? keys : []) {
        const e = typeof k === "string" && SYNCED.test(k) ? store.data[k] : null;
        if (e && Number(e.t) > 1) this.dirty.add(k); // (never a forgotten account's tombstone)
      }
      this.queueSaved = saved; // (what is stored, so an emptied queue is then removed)
    },
    saveQueue() {
      const marker = this.local("dxbi.syncAccount");
      if (!marker) return;
      if (this.queueLoaded !== marker) this.loadQueue();
      if (this.queueLoaded !== marker) return;
      const keys = [...this.dirty].filter((k) => SYNCED.test(k)).sort().slice(0, 500);
      const raw = keys.length ? JSON.stringify(keys) : null;
      if (raw === this.queueSaved) return;
      this.queueSaved = raw;
      this.local(this.QUEUE + marker, raw);
    },

    // Vera (REV 195): a viewer deleted on this device: its own data (places, hidden titles, dismissed rows, Home,
    // moods, For you, photo, and its per-device keys) is cleared everywhere, once the account's viewers have the
    // deletion (it is in removed, and this device's viewers went up). Never one set aside, back in the list, joined
    // to another id, gone only because Stremio's profile went, or another account's (kept with the account marker,
    // vera.purgeIds:<account>). Proved in ViewerSafetySpec.lean (purge_spares_*, needs_confirmed)
    PURGE: "vera.purgeIds:",
    purgeMem: [],
    pendingPurge() {
      const marker = this.local("dxbi.syncAccount");
      let ids = this.purgeMem;
      if (marker) { try { ids = JSON.parse(this.local(this.PURGE + marker) || "[]"); } catch (_) { ids = []; } }
      return (Array.isArray(ids) ? ids : []).filter((x) => typeof x === "string" && /^[\w-]{1,40}$/.test(x));
    },
    savePurge(ids) {
      const marker = this.local("dxbi.syncAccount");
      const list = [...new Set(ids)].slice(-50);
      if (!marker) this.purgeMem = list;
      else this.local(this.PURGE + marker, list.length ? JSON.stringify(list) : null);
    },
    // (what a purge cleared, by viewer, kept on this device while the id is still deleted: two devices that each delete
    // one of the last two bring one back (syncMerge.viewers), and its data comes back with it. ViewerSafetySpec:
    // overruled_comes_back)
    STASH: "vera.purgedData:",
    stashMem: {},
    purgeStash(value) {
      const marker = this.local("dxbi.syncAccount");
      if (value === undefined) {
        let o = this.stashMem;
        if (marker) { try { o = JSON.parse(this.local(this.STASH + marker) || "{}"); } catch (_) { o = {}; } }
        return o && typeof o === "object" && !Array.isArray(o) ? o : {};
      }
      const keep = Object.keys(value).length ? value : null;
      if (!marker) this.stashMem = keep || {};
      else this.local(this.STASH + marker, keep ? JSON.stringify(keep) : null);
      return keep || {};
    },
    notePurge(id) {
      if (typeof id !== "string" || !/^[\w-]{1,40}$/.test(id)) return;
      this.savePurge([...this.pendingPurge(), id]);
      // (nothing to wait for: no account to hear of it, or sync off, where the cleared keys wait in the queue)
      if (!this.auth() || !this.on()) this.purgeDeleted();
    },
    purgeDeleted() {
      const ids = this.pendingPurge();
      const raw = store.data.viewers && store.data.viewers.v;
      const here = new Set(raw && Array.isArray(raw.list) ? [...raw.list, ...(Array.isArray(raw.veraOutside) ? raw.veraOutside : []), ...(Array.isArray(raw.veraOver) ? raw.veraOver : [])].map((x) => x && x.id) : []);
      // (one cleared here that is back in the list: its data comes back, on every device; one no longer waiting is let go)
      const stash = this.purgeStash();
      let stashChanged = false;
      for (const id of Object.keys(stash)) {
        if (here.has(id)) {
          for (const [k, v] of Object.entries(stash[id] || {})) if (SYNCED.test(k) && store.get(k, null) == null) store.set(k, v);
        } else if (ids.includes(id)) continue;
        delete stash[id];
        stashChanged = true;
      }
      if (stashChanged) this.purgeStash(stash);
      if (!ids.length) return [];
      if (this.auth() && this.on() && this.dirty.has("viewers")) return []; // (the deletion hasn't gone up yet)
      if (!raw || !Array.isArray(raw.list)) return [];
      const removed = new Set(Array.isArray(raw.removed) ? raw.removed : []);
      const sure = new Set(ids.filter((id) => removed.has(id) && !here.has(id)));
      if (sure.size && typeof veraStats !== "undefined") veraStats.viewersPurged([...sure]);
      const own = /^(homeLayout|hidden|statsHidden|cwDismissed|avatarPhoto|veraMoods|forYou|libraryCategories|progress):([\w-]{1,40})$/;
      const cleared = [];
      for (const k of Object.keys(store.data)) {
        const e = store.data[k];
        if (!e || e.v === undefined || e.v === null) continue;
        let owner = null;
        const m = k.match(own);
        if (m) owner = m[2];
        else {
          const perDevice = k.match(SYNC_PER_DEVICE);
          if (perDevice) {
            const rest = k.slice(perDevice[0].length);
            const u = rest.lastIndexOf("_");
            if (u > 0) owner = rest.slice(0, u);
          }
        }
        if (owner && sure.has(owner) && SYNCED.test(k)) {
          (stash[owner] = stash[owner] || {})[k] = e.v;
          store.set(k, null);
          cleared.push(k);
        }
      }
      if (cleared.length) this.purgeStash(stash);
      // (kept while it's still deleted, so a copy an older device sends back is cleared again; one back in the list,
      // or no longer listed as deleted, is let go)
      this.savePurge(ids.filter((id) => sure.has(id)));
      return cleared;
    },

    // When what waits goes up: null when nothing does by itself (syncPace.wait)
    sendAt() {
      const others = this.others(), playing = this.playing(), now = Date.now();
      let at = null;
      const goes = ({ first, last }, wait, from = 0) => {
        if (wait === null) return;
        const t = Math.max(from, Math.min(last + wait * 1000, first + syncPace.atMost(wait) * 1000));
        if (at === null || t < at) at = t;
      };
      for (const k of this.dirty) {
        if (this.held(k)) continue;
        if (!this.waiting.has(k)) this.waiting.set(k, { first: now, last: now });
        goes(this.waiting.get(k), syncPace.wait(syncPace.kind(k), others, playing));
      }
      const diary = this.diaryWaiting();
      if (diary) goes(diary, syncPace.wait("watching", others, playing), diary.retryAt);
      if (at === null) return null;
      // (what a run left behind, whatever stopped it, waits as a new change does: never one run after another.
      // Proved in SyncPaceSpec.lean: runs_apart)
      const rest = this.ranAt <= now ? this.ranAt + (this.dirty.has("settings") ? 2000 : 20000) : 0;
      return Math.max(at, this.retryAt, rest);
    },
    // soon: in two seconds, whatever waits (a request to go again, sync turned on, another service)
    schedule(soon = false) {
      clearTimeout(this.timer);
      const at = soon ? Math.max(Date.now() + 2000, this.retryAt) : this.sendAt();
      if (at === null) return;
      // (played on meanwhile: it waits again)
      this.timer = setTimeout(() => {
        const now = this.sendAt();
        if (soon || (now !== null && now <= at)) this.run();
        else this.schedule();
      }, Math.max(0, at - Date.now()));
    },
    // Whether going to the back sends what waits: all but what Vera makes by itself on an account's only device
    worthSending() {
      const others = this.others();
      return !!this.diaryWaiting() || [...this.dirty].some((k) => !this.held(k) && syncPace.wait(syncPace.kind(k), others, false) !== null);
    },

    // Another account on this device (or none): its viewers replace the last one's, never the other way round.
    // accountSession moves the account epoch on (syncs, shares and log posts on their way for the last account see
    // it changed), then runs what each part of Vera registered with onAccountSwitch, phase by phase
    // (vera/sync/session.js). A part whose reset throws doesn't stop the others; the failures are thrown after.
    switchAccount(opts = {}) {
      return accountSession.reset(opts);
    },

    // (accountSession's storage phase) the store's synced and per-viewer keys, the account's local caches, and
    // per-account localStorage
    forgetAccountStorage() {
      // (REV 195: later than every entry being cleared, so store.load's reset floor covers them all: an entry written
      // in the same millisecond, or set ahead of the clock by store.set, used to tie the floor and come back from disk)
      let now = Date.now();
      for (const [k, e] of Object.entries(store.data)) {
        if ((SYNCED.test(k) || LOCAL_VIEWER_KEY.test(k)) && e && Number(e.t) >= now) now = Number(e.t) + 1;
      }
      for (const k of Object.keys(store.data)) {
        if (SYNCED.test(k)) store.put(k, { t: 1 });
        // Vera (REV 88): clear local per-viewer store keys (stats:main, veraLast, veraMoods, searchFilters, etc.)
        // using a current timestamp with undefined value so older disk entries cannot resurrect on restart
        else if (LOCAL_VIEWER_KEY.test(k)) store.put(k, { t: now });
      }
      // Vera (REV 195): this device's copies for the profile's other devices (statsShare, forYouSignals, watchMarks:
      // <viewer>_<device>) go on under a new device name. The local stats and likes were just cleared, so signing in
      // to the same account again the old copies count as another device's, and are added in, where before the next
      // write here replaced them with only what came after (a re-login lost the device's Watch stats and likes)
      store.put("statsDevice", { t: now });
      // Vera (REV 195): and when, so a disk copy an interrupted write left behind never brings them back (store.load)
      store.markReset(now);
      this.dirty.clear();
      // Vera (REV 195): the last account's queue and deletions to clear go with it (another account's never are)
      const previous = this.local("dxbi.syncAccount");
      if (previous) {
        this.local(this.QUEUE + previous, null);
        this.local(this.PURGE + previous, null);
        this.local(this.STASH + previous, null);
        this.local("vera.syncRecovery:" + previous, null);
        this.local("vera.shareOptions:" + previous, null);
        this.local("vera.shareSent:" + previous, null);
        this.local("vera.sharePending:" + previous, null);
        this.local("vera.shareClaim:" + previous, null);
        this.local("vera.shareKeys:" + previous, null);
        this.local(this.LEFT_OUT + previous, null);
        this.local(this.OTHERS + previous, null);
        this.local(this.SYNCED_AT + previous, null);
      }
      this.waiting.clear();
      this.purgeMem = [];
      this.tooBig.clear(); // (REV 195: the last account's)
      this.noRoom = new Set();
      this.batchMax = 200;
      this.stashMem = {};
      this.queueLoaded = "";
      this.queueSaved = null;
      // Clear device-local per-account / per-profile caches so "main" never leaks across accounts
      for (const k of ACCOUNT_LOCAL_CACHES) this.local(k, null);
      try {
        if (typeof localStorage !== "undefined" && typeof localStorage.length === "number" && typeof localStorage.key === "function") {
          const drop = [];
          for (let i = 0; i < localStorage.length; i++) {
            const lk = localStorage.key(i);
            if (lk && (lk.startsWith("dxParty.roster.") || lk.startsWith("tv2Recent:") || lk.startsWith("vera.more:") || lk === "vera.moreSaved")) drop.push(lk);
          }
          for (const lk of drop) localStorage.removeItem(lk);
        }
      } catch (_) { /* ignore */ }
    },

    // Vera (REV 88): bounded guard against pre-Logout race where localStorage["profile"] still holds the outgoing key
    signedOutKey: "",
    signedOutUntil: 0,
    isSignedOutKey(key) {
      if (!this.signedOutKey) return false;
      if (Date.now() >= this.signedOutUntil) {
        this.signedOutKey = "";
        this.signedOutUntil = 0;
        return false;
      }
      return !!key && key === this.signedOutKey;
    },

    // Vera (REV 194): this device is used signed out with no account of its own (no marker): a guest's. What the
    // guest makes (viewers, kids ages, hidden titles…) stays out of the account that signs in next (reconcileAccount
    // below), as another account's would. Noted whenever the device is seen signed out: at start, by the account
    // watch, on sign-out. A cancelled or failed sign-in never has an account, so the guest's data stays. A device
    // with a marker is an account's (a cold start that doesn't see the account yet doesn't make it a guest's).
    GUEST_MARK: "vera.guestData",
    noteGuest() {
      if (this.local("dxbi.syncAccount")) return;
      this.local(this.GUEST_MARK, "1");
      if (typeof veraStats !== "undefined") veraStats.accountReady();
    },

    // Vera (Step 0.1 transition): pin the active private vera-sync endpoint on devices that have already
    // synced against it, so upgrading later to public builds (which default to vera-sync-public) keeps
    // existing owner/family devices on private vera-sync without touching fresh installs or explicit overrides.
    ENDPOINT_KEY: "vera.syncEndpoint",
    LAST_ENDPOINT_KEY: "vera.syncEndpointLast:",
    // (the server in use when "off" was typed in as the server: Delete my data asks that one)
    BEFORE_OFF_KEY: "vera.syncEndpointBeforeOff:",
    SYNC_SERVER_WARNING: "Warning: Vera sends your Stremio session token to your sync server to verify your account. Only enter a server you run yourself or completely trust.",
    persistSyncedEndpoint(auth = this.auth()) {
      if (!auth || !auth.id) return false;
      if (this.local(this.ENDPOINT_KEY)) return false;
      const since = this.local("vera.syncSince:" + auth.id);
      if (!since || !(Number(since) > 0)) return false;
      const endpoint = this.builtInEndpoint();
      if (!/^https:\/\/.+\/sync$/.test(endpoint)) return false;
      this.local(this.ENDPOINT_KEY, endpoint);
      return true;
    },

    // Proved in vera/proofs/SyncEndpointSpec.lean (applyEndpointMigration / switch_*):
    // Switching endpoints bumps the session epoch (rejecting in-flight replies from the old server),
    // resets `since` to 0, drops stale remote `e.b` bases, clears cached Share state, and marks all
    // existing local synced keys dirty for a clean full resync against the new server.
    // Vera: another server, or the same one with the account cleared: nothing here was made from what it has, and all of
    // it goes up. (kidsAllow keeps the list it had, at 0: a title taken back on another device stays taken back when the
    // two are merged, reset_never_loosens in SyncEndpointSpec.lean)
    // Home rows and Library categories from a Vera that kept no base for them: a copy with nothing waiting to go is the
    // account's as this device last had it
    adoptBases() {
      for (const [k, e] of Object.entries(store.data)) {
        if (!/^(homeLayout|libraryCategories):/.test(k) || !SYNCED.test(k) || !e || e.base || e.v === undefined || !(Number(e.t) > 1) || this.dirty.has(k)) continue;
        store.put(k, { ...e, base: this.baseOf(k, e.t, e.v) });
      }
    },

    dropBases() {
      for (const k of Object.keys(store.data)) {
        if (!SYNCED.test(k)) continue;
        const entry = store.data[k];
        if (!entry) continue;
        if (entry.base !== undefined) {
          const { base, ...rest } = entry;
          store.put(k, k === "kidsAllow" && base && Array.isArray(base.v) ? { ...rest, base: { t: 0, v: base.v } } : rest);
        }
        if (entry.v !== undefined) this.dirty.add(k);
      }
    },

    migrateForEndpoint(nextEndpoint, auth = this.auth()) {
      if (typeof accountSession !== "undefined" && typeof accountSession.bumpEpoch === "function") {
        accountSession.bumpEpoch();
      }
      this.droppedSettingTiers = 0;
      this.settingsRefusedAt = 0;
      this.settingsEditedAt = 0;
      this.settingsMarkFor = "";
      this.unknownKeys.clear();
      this.tooBig.clear();
      this.noRoom = new Set();
      this.batchMax = 200;
      this.retryAt = 0;
      this.failures = 0;
      this.vaultError = "";
      const accountId = (auth && auth.id) || this.local("dxbi.syncAccount") || "";
      if (accountId) {
        this.local("vera.syncSince:" + accountId, null);
        this.local("dxbi.syncSince:" + accountId, null);
        this.local("vera.syncSettingsUpgrade:" + accountId, null);
        this.local("vera.moodsShared:" + accountId, null);
        this.local(this.LEFT_OUT + accountId, null);
        this.local(this.OTHERS + accountId, null);
        this.local(this.SYNCED_AT + accountId, null);
        this.local(this.LAST_ENDPOINT_KEY + accountId, nextEndpoint || null);
      }
      this.clock = null;
      this.seenNow = 0;
      this.askClock = "";
      this.dropBases();
      this.saveQueue();
      if (typeof veraShare !== "undefined" && veraShare && typeof veraShare.resetForEndpoint === "function") {
        veraShare.resetForEndpoint();
      }
      if (typeof veraStats !== "undefined") veraStats.endpointChanged();
    },

    // Proved in vera/proofs/SyncEndpointSpec.lean (reconcileEndpoint):
    // Detects out-of-band endpoint changes (e.g. build default change on an unpinned device) before syncing,
    // while preserving the existing cursor on legacy pinned devices binding LAST_ENDPOINT_KEY for the first time.
    reconcileEndpoint(auth = this.auth()) {
      if (!auth || !auth.id) return false;
      const active = this.activeEndpoint();
      const key = this.LAST_ENDPOINT_KEY + auth.id;
      const last = this.local(key);
      if (last && last !== active) {
        this.migrateForEndpoint(active, auth);
        return true;
      }
      if (!last && active) {
        this.local(key, active);
      }
      return false;
    },

    setEndpoint(raw) {
      const check = typeof normalizeSyncEndpoint === "function"
        ? normalizeSyncEndpoint(raw)
        : { ok: true, value: String(raw == null ? "" : raw).trim() };
      if (!check.ok) return { ok: false, error: check.error };
      const prevActive = this.activeEndpoint();
      this.local(this.ENDPOINT_KEY, check.value || null);
      const nextActive = this.activeEndpoint(), id = this.auth()?.id;
      if (id && prevActive && !nextActive) this.local(this.BEFORE_OFF_KEY + id, prevActive);
      if (nextActive !== prevActive) {
        this.migrateForEndpoint(nextActive);
        if (nextActive && this.on()) this.schedule(true);
      }
      return { ok: true, stored: this.storedEndpoint(), active: nextActive };
    },

    onToggle(enabled) {
      if (!enabled) {
        if (typeof accountSession !== "undefined" && typeof accountSession.bumpEpoch === "function") {
          accountSession.bumpEpoch();
        }
        clearTimeout(this.timer);
        if (typeof veraStats !== "undefined") veraStats.syncToggled(false);
        return;
      }
      if (this.on()) {
        this.retryAt = 0;
        if (typeof veraStats !== "undefined") veraStats.syncToggled(true);
        this.schedule(true);
      }
    },

    // Vera (REV 88): reconcile account identity regardless of profileSync so local isolation always runs.
    // Proved in vera/proofs/ProfileIsolationSpec.lean (decideAct). Returns true when the last account's (or the
    // guest's) data was forgotten.
    reconcileAccount() {
      const forgotten = this.reconcileMarker();
      if (typeof veraStats !== "undefined" && this.auth()?.id === this.local("dxbi.syncAccount")) veraStats.accountReady();
      return forgotten;
    },
    reconcileMarker() {
      const auth = this.auth();
      if (!auth) { this.signedOutKey = ""; this.signedOutUntil = 0; this.noteGuest(); return false; }
      if (this.isSignedOutKey(auth.key)) return false;
      this.signedOutKey = "";
      this.signedOutUntil = 0;
      this.local(this.GUEST_WANTED, null); // (REV 195: signed in again: a guest choice not yet carried out is dropped)
      const previous = this.local("dxbi.syncAccount");
      if (previous && previous !== auth.id && previous === auth.self) {
        this.local("dxbi.syncAccount", auth.id);
        this.persistSyncedEndpoint(auth);
        return false;
      }
      if (previous && previous !== auth.id) {
        this.switchAccount();
        this.local("vera.syncSince:" + previous, null);
        this.local("dxbi.syncSince:" + previous, null);
        this.local("vera.syncSettingsUpgrade:" + previous, null);
        this.local(this.LAST_ENDPOINT_KEY + previous, null);
        this.local(this.BEFORE_OFF_KEY + previous, null);
        this.local("dxbi.syncAccount", auth.id);
        this.persistSyncedEndpoint(auth);
        return true;
      }
      // Vera (REV 194): a guest signing in: the guest's data goes as another account's would (before REV 194 it was
      // adopted, and the first sync sent the guest's viewers over the account's). The marks change only after the
      // reset, so one that fails is tried again before anything is sent.
      if (!previous && this.local(this.GUEST_MARK) === "1") {
        this.switchAccount({ reason: "guest" });
        this.local("dxbi.syncAccount", auth.id);
        this.local(this.GUEST_MARK, null);
        this.persistSyncedEndpoint(auth);
        return true;
      }
      // (no marker and no guest mark: a signed-in device from before markers. Its data is the account's, as before)
      if (!previous) this.local("dxbi.syncAccount", auth.id);
      this.persistSyncedEndpoint(auth);
      return false;
    },

    // Vera (REV 88): clean sign-out wipes local keys, secrets, viewers, stats, and caches (never fired on cold-start null)
    onSignOut() {
      const previous = this.local("dxbi.syncAccount");
      const outAuth = this.auth();
      this.signedOutKey = (outAuth && outAuth.key) || this.seenKey || "";
      this.signedOutUntil = this.signedOutKey ? Date.now() + 15000 : 0;
      this.seenKey = "";
      this.nextLook = 0;
      this.rejectedKey = "";
      this.retryAt = 0;
      this.failures = 0;
      this.vaultError = "";
      this.switchAccount({ signOut: true });
      if (previous) {
        this.local("vera.syncSince:" + previous, null);
        this.local("dxbi.syncSince:" + previous, null);
        this.local("vera.syncSettingsUpgrade:" + previous, null);
        this.local(this.LAST_ENDPOINT_KEY + previous, null);
        this.local(this.BEFORE_OFF_KEY + previous, null);
        this.local("vera.syncRecovery:" + previous, null);
        this.local("vera.shareOptions:" + previous, null);
        this.local("vera.shareSent:" + previous, null);
        this.local("vera.sharePending:" + previous, null);
        this.local("vera.shareClaim:" + previous, null);
        this.local("vera.shareKeys:" + previous, null);
      }
      this.local("dxbi.syncAccount", null);
      this.noteGuest(); // (REV 194: what's made signed out from now on is a guest's)
    },

    // Vera (REV 194): the person chose to go on without an account (the sign-in screen's "Continue without an
    // account"). A missing account on a cold start alone is never a sign-out (the page may not have it yet), but with
    // an account's marker still here and Stremio's page saying no one is signed in, this choice is one: the account's
    // data goes as on a sign-out, so what the guest makes isn't sent as that account's when it signs in again.
    // Proved in vera/proofs/ProfileIsolationSpec.lean (enterGuest). Returns true when the device is now a guest's.
    // Vera (REV 195): not confirmed yet (Stremio's page not ready or unreadable): the choice is kept for that account
    // (GUEST_WANTED) and the apps stay on the sign-in screen (they enter guest mode only on true). Once Stremio's page
    // says no one is signed in (veraStremio.read, the account watch) it is carried out then, so nothing made signed
    // out after it is sent as that account's. Signing in again drops it.
    GUEST_WANTED: "vera.guestWanted",
    async enterGuest() {
      if (this.auth()) return false;
      const marker = this.local("dxbi.syncAccount");
      if (!marker) { this.local(this.GUEST_WANTED, null); this.noteGuest(); return true; }
      this.local(this.GUEST_WANTED, marker);
      const ctx = typeof veraStremio !== "undefined" && typeof veraStremio.ctx === "function" ? await veraStremio.ctx().catch(() => null) : null;
      return this.confirmGuest(ctx);
    },

    // Stremio's page as just read: with a guest choice waiting for the account still marked here and the page
    // confirming no one is signed in, its data goes as on a sign-out. True when the device is now a guest's.
    confirmGuest(ctx) {
      const wanted = this.local(this.GUEST_WANTED);
      if (!wanted) return false;
      const marker = this.local("dxbi.syncAccount");
      if (this.auth() || (marker && marker !== wanted)) { this.local(this.GUEST_WANTED, null); return false; }
      if (!ctx || !ctx.profile || ctx.profile.auth) return false; // (not confirmed: kept)
      this.local(this.GUEST_WANTED, null);
      if (marker) this.onSignOut();
      else this.noteGuest();
      return true;
    },

    // Vera (REV 88): explicit sign-in signal (UserAuthenticated) clears any pending signedOutKey and pulls promptly
    onSignedIn() {
      this.signedOutKey = "";
      this.signedOutUntil = 0;
      this.nextLook = 0;
      const auth = this.auth();
      this.seenKey = auth ? auth.key : "";
      if (!auth) return;
      this.reconcileAccount();
      this.pullSharedKeys();
      if (this.on()) {
        this.retryAt = 0;
        this.run();
      }
    },

    // Vera: another account signed in on this device is switched to at once (not at the next exchange),
    // so a setting changed under it isn't taken for the last account's (works even with profileSync off)
    claim() {
      this.reconcileAccount();
    },

    async run({ keepalive = false } = {}) {
      clearTimeout(this.timer);
      // (Vera, REV 117: one on its way already is waited for, by those that need its answer: For you)
      if (this.busy) return this.running;
      if (!this.on()) return;
      const auth = this.auth();
      if (!auth || this.rejectedKey === auth.key || this.isSignedOutKey(auth.key)) return;
      if (this.signedOutKey && auth.key !== this.signedOutKey) { this.signedOutKey = ""; this.signedOutUntil = 0; }
      if (Date.now() < this.retryAt && !keepalive) {
        if (this.dirty.size || this.diaryWaiting()) this.schedule(); // (its timer was just cleared: it goes once the wait is over)
        return;
      }
      this.busy = true;
      let ran;
      this.running = new Promise((resolve) => { ran = resolve; });
      this.lastTry = Date.now();
      // (sign-out can leave the saved account marker in place; an account switch or endpoint change moves
      // the session epoch on: what this run sends or reads was for the prior account/endpoint)
      const reqEndpoint = this.activeEndpoint();
      if (!reqEndpoint) return;
      let epoch = accountSession.epoch;
      const stillHere = () => this.auth()?.id === auth.id && this.local("dxbi.syncAccount") === auth.id && accountSession.epoch === epoch && this.activeEndpoint() === reqEndpoint;
      let attempted = [];
      let diary = null, diaryAnswer = null; // the watch diary's part of the request, and of the answer (null: none came)
      try {
        // Vera (REV 194): the same account check as everywhere else (another account's data, or a guest's, is
        // forgotten first: never sent as this account's). A Stremio profile's own id is the same account.
        if (this.reconcileAccount()) epoch = accountSession.epoch; // (this run's own switch)
        if (this.local("dxbi.syncAccount") !== auth.id) return;
        if (this.reconcileEndpoint(auth)) epoch = accountSession.epoch; // (this run's own endpoint migration)
        if (!this.activeEndpoint()) return;
        this.loadQueue(); // (Vera, REV 195: what an earlier start couldn't send)
        this.clampTimes(Number(this.local("vera.syncSince:" + auth.id)) || 0);
        const recovery = veraVault.current(auth.id);
        const sinceKey = "vera.syncSince:" + auth.id; // Vera: its own sync service, started afresh
        const first = !this.local(sinceKey);
        // Vera (REV 117): an API key an older Vera kept in the account's encrypted envelope (it didn't know the field, so
        // it couldn't read it) can't be sent or used: it's dropped from this device's copy and everything is asked for
        // again, so the account's copy comes back and is read with the recovery key
        const had = store.data.settings && store.data.settings.v;
        const sealed = had && typeof had === "object" ? veraVault.fields.filter((f) => had[f] && typeof had[f] === "object" && had[f].v !== null && typeof had[f].v !== "string") : [];
        if (sealed.length) {
          const v = { ...had };
          for (const f of sealed) delete v[f];
          store.put("settings", { ...store.data.settings, v });
          if (!first) this.local(sinceKey, "0");
        }
        // Vera (REV 117): a profile's moods were each device's own before: what this one has goes up once, made from
        // nothing (base 0), so the account's copy from another device comes back and the two are merged mood by mood
        const moodsKey = "vera.moodsShared:" + auth.id;
        const moodsUp = this.local(moodsKey) === "1" ? null : first ? [] : Object.keys(store.data).filter((k) => /^veraMoods:/.test(k) && SYNCED.test(k) && store.data[k].v !== undefined && !this.unknownKeys.has(k));
        for (const k of moodsUp || []) {
          if (!store.data[k].base) store.data[k] = { ...store.data[k], base: { t: 0, v: null } };
          this.dirty.add(k);
        }
        const pendingUpgradeKey = "vera.syncSettingsUpgrade:" + auth.id;
        const hasSettings = !!(store.data.settings && store.data.settings.v !== undefined);
        if (!first && this.settingsMarkFor !== auth.id) {
          this.settingsMarkFor = auth.id;
          const mark = this.settingsUpgradeMark(this.local(pendingUpgradeKey));
          if (mark && !this.droppedSettingTiers) {
            this.droppedSettingTiers = mark.n;
            this.settingsRefusedAt = mark.at;
            this.settingsEditedAt = mark.edited;
          }
        }
        if (!first && this.droppedSettingTiers && hasSettings) {
          const sv = store.data.settings.v || {};
          const expired = Date.now() - (this.settingsRefusedAt || 0) >= this.SETTINGS_RECHECK;
          const edited = this.dirty.has("settings") && this.droppedSettingFields()
            .some((f) => sv[f] && typeof sv[f] === "object" && Number(sv[f].at) > Math.max(this.settingsRefusedAt || 0, this.settingsEditedAt || 0));
          if (expired || edited) {
            this.droppedSettingTiers = 0;
            this.dirty.add("settings");
          }
        }
        const entries = [];
        // Vera: the first exchange only receives; what this device has goes up after the merge (below)
        // (the urgent ones first: a full account may have to take them on their own)
        for (const k of first || this.askClock === "ask" ? [] : [...this.dirty].sort((a, b) => this.urgent(b) - this.urgent(a))) {
          if (entries.length >= this.batchMax) break;
          if (this.held(k)) continue; // (REV 195: kept queued, not sent: see tooBig, noRoom)
          this.dirty.delete(k);
          if (this.unknownKeys.has(k)) continue;
          const entry = store.data[k];
          if (entry) {
            const value = entry.v === undefined ? null : entry.v;
            // (REV 195: a viewer held here after another device deleted it stays here: syncMerge.viewers)
            const v = k === "settings" ? this.settingsForService(value, auth.id) : k === "viewers" && value && value.veraHeld ? (({ veraHeld, ...rest }) => rest)(value) : value;
            // (b: the account's copy this one was made from, or 0 when this device has no base yet, so the
            // service keeps a newer row and echoes it back for a three-way merge instead of overwriting blindly)
            entries.push({ k, t: entry.t, v, ...(SYNC_BASED.test(k) ? { b: entry.base ? entry.base.t : 0 } : {}) });
          }
        }
        attempted = entries;
        // (Cloud sync turned off meanwhile, still this account: what was taken off the queue goes back on it)
        const requeue = () => { if (this.auth()?.id === auth.id) for (const e of entries) this.dirty.add(e.k); };
        let encoded = await veraVault.encode(auth.id, entries);
        if (!stillHere()) { requeue(); return; }
        // Vera (REV 195): measured as an older service measures it (the UTF-8 bytes of the value): one too big stays
        // queued here and the rest goes (tooBig)
        const sizes = encoded.map((e) => this.bytes(e.v === undefined ? null : e.v));
        if (sizes.some((n) => n > SYNC_MAX_VALUE)) {
          for (let i = 0; i < entries.length; i++) if (sizes[i] > SYNC_MAX_VALUE) this.holdTooBig(entries[i]);
          const fits = (_, i) => sizes[i] <= SYNC_MAX_VALUE;
          const sent = entries.filter(fits);
          encoded = encoded.filter(fits);
          entries.length = 0;
          entries.push(...sent);
        }
        const canPack = syncPack.able();
        if (canPack && this.service().api >= 3) {
          encoded = await Promise.all(encoded.map(async (e) => (SYNC_PACK_KEYS.test(e.k) ? { ...e, v: await syncPack.pack(e.v) } : e)));
          if (!stillHere()) { requeue(); return; }
        }
        // pack: this app can unpack. share: the answer says whether anything is shared with this account (veraShare.heard)
        const shares = typeof veraShare !== "undefined" && typeof veraShare.heard === "function", shareTurn = shares ? veraShare.turn : 0;
        // (it only goes along: a diary that can't be read doesn't keep the rest from going)
        try { if (typeof veraStats !== "undefined") diary = await veraStats.diaryAlong(); } catch (err) { log("diary: not along with a sync", err?.message); }
        if (!stillHere()) { requeue(); return; }
        const body = JSON.stringify({ since: Number(this.local(sinceKey)) || 0, entries: encoded, protocol: 2, partial: true, ...(canPack ? { pack: 1 } : {}), ...(shares ? { share: 1 } : {}), ...(diary ? { diary } : {}) });
        let r;
        try {
          r = await workerTransport.post("/sync", {
            session: { ...auth, epoch }, body, timeoutMs: 15000, keepalive: keepalive && body.length < 60000, guard: stillHere,
          });
        } catch (err) {
          // Vera: another account signed in while this was on its way (claim): its answer was the last
          // account's, and is left out (asked again once the answer has been read, below)
          if (isAccountDrift(err)) { requeue(); return; }
          r = null; // (offline, or no answer in 15 s: goes again, below)
        }
        if (!r || !r.ok) {
          for (const e of entries) this.dirty.add(e.k); // goes again next time
          const refusal = r && (r.status === 400 || r.status === 413) ? String(((await r.json().catch(() => null)) || {}).error || "") : "";
          // Vera (REV 195): the service named the entry too big for it (an older service measuring otherwise): that
          // one stays queued here and the rest goes again at once; a request too much at once goes again in halves
          const named = r && r.status === 413 ? refusal.match(/^Too big to sync: (\S+)$/) : null;
          const tooBigEntry = named && entries.find((e) => e.k === named[1]);
          if (tooBigEntry || (r && r.status === 413 && /^Too much at once\.$/.test(refusal) && entries.length > 1)) {
            if (tooBigEntry) this.holdTooBig(tooBigEntry);
            else this.batchMax = Math.max(1, Math.floor(entries.length / 2));
            this.schedule();
            return;
          }
          // Vera: no room for all of it, and an older service refuses the whole request: it goes again in halves, the
          // urgent ones first, and what doesn't fit by itself waits
          if (r && r.status === 413 && /^These profiles are too big to sync\.$/.test(refusal)) {
            if (entries.length > 1 && entries.some((e) => !this.urgent(e.k))) this.batchMax = Math.max(1, Math.floor(entries.length / 2));
            else this.holdNoRoom(entries.map((e) => e.k));
            this.schedule(true);
            return;
          }
          // Vera: a time further ahead than the service takes: this device's clock is off. Its time is asked for first,
          // what was ahead is brought back by it (clampTimes), and all of it goes again
          if (/^Invalid sync revision/.test(refusal) && !this.askClock) {
            this.askClock = "ask";
            this.schedule();
            return;
          }
          this.askClock = "";
          const unknown = refusal.match(/^Not something dx\.bi syncs: (\S+)$/);
          // (an older service that doesn't know a setting this Vera added: strip newest tier first so already-supported settings still sync)
          const remainingTiers = this.newSettingTiers.slice(this.droppedSettingTiers);
          const sentNewSetting = entries.some((e) => e.k === "settings" && e.v && remainingTiers.some((tier) => tier.some((f) => f in e.v)));
          if (/^Invalid settings schema/.test(refusal) && sentNewSetting && this.droppedSettingTiers < this.newSettingTiers.length) {
            while (this.droppedSettingTiers < this.newSettingTiers.length) {
              const tier = this.newSettingTiers[this.droppedSettingTiers++];
              if (entries.some((e) => e.k === "settings" && e.v && tier.some((f) => f in e.v))) break;
            }
            // (remembered for a day by this device's clock (L9); a change counts as new only after the newest change to
            // what was left out, so a clock ahead elsewhere can't make it look edited since. Recovered here, so it
            // isn't a problem for the log)
            const sv = (store.data.settings && store.data.settings.v) || {};
            this.settingsRefusedAt = Date.now();
            this.settingsEditedAt = Math.max(this.settingsRefusedAt, ...this.droppedSettingFields().map((f) => Number(sv[f] && sv[f].at) || 0));
            this.local(pendingUpgradeKey, JSON.stringify({ at: this.settingsRefusedAt, edited: this.settingsEditedAt, n: this.droppedSettingTiers }));
            this.schedule();
            return;
          }
          // (older services cut the key to 40 characters: then the key it starts)
          const unknownKey = unknown && (entries.find((e) => e.k === unknown[1]) || (unknown[1].length === 40 && entries.find((e) => e.k.startsWith(unknown[1]))));
          if (r && r.status === 401) this.rejectedKey = auth.key;
          else if (unknownKey) {
            this.unknownKeys.add(unknownKey.k);
            this.dirty.delete(unknownKey.k);
            this.schedule();
          } else {
            this.failures++;
            if (r && (r.status === 409 || r.status === 426)) this.vaultError = "Enter the original recovery key, or update Vera, to continue encrypted sync.";
            this.retryAt = Date.now() + (r && r.status === 413 ? 60 : r && r.status === 429 ? 5 : [1, 5, 15][Math.min(2, this.failures - 1)]) * 60000;
          }
          globalThis.veraLog?.add("sync", r ? "http" : "offline", { errorCode: r?.status });
          const retrySeconds = Number(r && r.headers.get("Retry-After"));
          if (Number.isFinite(retrySeconds) && retrySeconds > 0) this.retryAt = Date.now() + Math.max(5, Math.min(300, retrySeconds)) * 1000;
          return;
        }
        const answer = await r.json().catch(() => ({}));
        diaryAnswer = answer.diary;
        if (!stillHere()) { requeue(); return; } // (what it refused isn't noted yet)
        this.heardTime(answer.now);
        this.noteService(answer, reqEndpoint);
        this.askClock = this.askClock === "ask" ? "asked" : "";
        const received = await this.unpacked(Array.isArray(answer.entries) ? answer.entries : []);
        const left = new Map();
        const decoded = await veraVault.decode(auth.id, received, left);
        if (!stillHere()) { requeue(); return; }
        // (a recovery key saved while this was on its way: asked for again with it, from the start)
        if (veraVault.current(auth.id) !== recovery) {
          for (const e of entries) this.dirty.add(e.k);
          return;
        }
        const refused = new Set(Array.isArray(answer.refused) ? answer.refused : []);
        // (settings that went up and didn't come back are the account's: nothing of it is left out)
        if (received.some((e) => e && e.k === "settings") || (entries.some((e) => e.k === "settings") && !refused.has("settings"))) this.noteLeftOut(auth.id, left);
        this.lastOk = Date.now();
        this.lastOkAccount = auth.id;
        this.local(this.SYNCED_AT + auth.id, String(this.lastOk));
        this.heardOthers(received, first, Number(answer.now) || this.lastOk, auth.id);
        if (shares) veraShare.heard(answer.share, shareTurn);
        if (!this.noRoom.size || Date.now() >= this.noRoomUntil) this.batchMax = 200;
        // (an exchange that only asked for the time says nothing about what was refused before it)
        if (this.askClock !== "asked") this.failures = 0;
        this.retryAt = 0;
        // Vera: the service cleared the account while this device was away: the copies this device's were made from are
        // gone with it. Without them, what another device sent since is added to, not taken for what was removed there
        if (answer.reset === true) this.dropBases();
        // (what went up and didn't come back is the account's copy now: the base for the next merge)
        const back = new Set(received.map((x) => x && x.k));
        for (const e of entries) {
          const d = store.data[e.k];
          if (refused.has(e.k)) continue;
          if (SYNC_BASED.test(e.k) && !back.has(e.k) && d && d.t === e.t) store.put(e.k, { ...d, base: this.baseOf(e.k, e.t, e.v) });
          this.noRoom.delete(e.k);
          if (e.v === null) this.noRoomUntil = 0; // (cleared: there may be room now)
        }
        this.merge(decoded, new Set(entries.map((e) => e.k)));
        if (refused.size) this.holdNoRoom(entries.map((e) => e.k).filter((k) => refused.has(k)));
        if (!first && stillHere()) this.purgeDeleted(); // (Vera, REV 195: deletions the account now has)
        this.vaultError = this.leftOutMessage(auth.id);
        if (answer.reset === true) {
          // (all it has goes up again, over an exchange from the start. Nothing is removed here. Proved in
          // SyncEndpointSpec.lean: reset_wipes_nothing, reset_drops_bases, reset_once)
          for (const k of Object.keys(store.data)) if (SYNCED.test(k) && store.data[k] && store.data[k].v !== undefined) this.dirty.add(k);
          this.local(sinceKey, "0");
        } else if (Number(answer.now)) {
          this.local(sinceKey, String(answer.now));
          this.persistSyncedEndpoint(auth);
        }
        if (moodsUp && moodsUp.every((k) => !this.unknownKeys.has(k) && !this.dirty.has(k))) this.local(moodsKey, "1");
        if (entries.some((e) => e.k === "settings")) {
          if (this.droppedSettingTiers > 0) {
            this.local(pendingUpgradeKey, JSON.stringify({ at: this.settingsRefusedAt || 0, edited: this.settingsEditedAt || this.settingsRefusedAt || 0, n: this.droppedSettingTiers }));
          } else {
            this.local(pendingUpgradeKey, null);
            this.settingsRefusedAt = 0;
            this.settingsEditedAt = 0;
          }
        }
        // this device's first sync with this account: what it already has goes up too
        if (first) {
          const came = new Set(received.map((e) => e && e.k));
          for (const k of Object.keys(store.data)) if (SYNCED.test(k) && store.data[k].v !== undefined && !came.has(k)) this.dirty.add(k);
        }
      } catch (err) {
        if (stillHere()) {
          for (const e of attempted) this.dirty.add(e.k);
          this.vaultError = err.message;
          this.retryAt = Date.now() + 60000;
        }
        log("viewer sync failed", err.message);
        if (stillHere()) globalThis.veraLog?.add("sync", "failed", { error: err.name });
      } finally {
        // (a sign-out leaves pending edits for the same account when it signs back in)
        if (!this.auth() && this.local("dxbi.syncAccount") === auth.id) {
          for (const e of attempted) this.dirty.add(e.k);
        }
        this.busy = false;
        this.ranAt = Date.now();
        if (diary) veraStats.diaryHeard(diary, diaryAnswer); // (whatever came of it, and nothing waits for it)
        if (this.local("dxbi.syncAccount") === auth.id) this.saveQueue(); // (Vera, REV 195)
        ran();
        for (const k of this.waiting.keys()) if (!this.dirty.has(k)) this.waiting.delete(k); // (it went)
        // (REV 195: one held back as too big alone doesn't bring the next run on)
        if ([...this.dirty].some((k) => !this.held(k)) || this.diaryWaiting()) this.schedule();
      }
    },

    // The entries with their packed values unpacked. One that is damaged is left out (and stays as it is on this device).
    async unpacked(entries) {
      const out = await Promise.all(entries.map(async (e) => {
        if (!e || !SYNC_PACK_KEYS.test(e.k) || !syncPack.isPacked(e.v)) return e;
        try { return { ...e, v: JSON.parse(await syncPack.text(e.v)) }; } catch (err) {
          log("packed sync value left out", e.k, err.message);
          return null;
        }
      }));
      return out.filter(Boolean);
    },

    // (the UTF-8 bytes of a value: what the service counts against SYNC_MAX_VALUE)
    bytes(v) {
      return new TextEncoder().encode(JSON.stringify(v)).byteLength;
    },

    // Vera (REV 195): an entry too big to sync stays in the store and queued (tooBig), logged once for its revision
    holdTooBig(entry) {
      this.dirty.add(entry.k);
      if (this.tooBig.get(entry.k) === entry.t) return;
      this.tooBig.set(entry.k, entry.t);
      log("too big to sync, kept here", entry.k);
      globalThis.veraLog?.add("sync", "http", { errorCode: 413 });
    },

    // One id for one person: everything saved under the old id moves to the kept one
    rekey(aliases) {
      if (typeof watchParty !== "undefined") watchParty.rekey(aliases);
      if (typeof veraStats !== "undefined" && Object.keys(aliases).length) veraStats.viewersMerged({ ...aliases });
      // (each replaced id and whose it is now, for a video still open in mpv or VLC: veraWatching)
      if (typeof viewers !== "undefined") {
        const was = Object.entries(viewers.veraWas || {}).map(([from, to]) => [from, aliases[to] || to]);
        viewers.veraWas = { ...Object.fromEntries(was), ...aliases };
      }
      for (const [from, to] of Object.entries(aliases)) {
        for (const k of Object.keys(store.data)) {
          let target = null;
          const perDevice = k.match(SYNC_PER_DEVICE);
          if (perDevice) {
            const rest = k.slice(perDevice[0].length);
            const u = rest.lastIndexOf("_");
            if (u > 0 && rest.slice(0, u) === from) target = `${perDevice[0]}${to}${rest.slice(u)}`;
          } else {
            const i = k.lastIndexOf(":");
            if (i >= 0 && k.slice(i + 1) === from) target = `${k.slice(0, i)}:${to}`;
          }
          if (!target) continue;
          // Vera (REV 151): strip base on rekey (vb's base is not va's), and union existing hidden:* arrays
          const { base: _dropBase, ...moved } = store.data[k];
          const existing = store.data[target];
          if (/^(hidden|statsHidden):/.test(target) && existing && Array.isArray(existing.v) && Array.isArray(moved.v)) {
            const merged = syncMerge.titles([], existing.v, moved.v, moved.t > existing.t);
            const changed = !syncMerge.same(merged, existing.v);
            const nextT = changed
              ? Math.max(Date.now(), (Number(existing.t) || 0) + 1, (Number(moved.t) || 0) + 1)
              : Math.max(Number(existing.t) || 0, Number(moved.t) || 0);
            store.put(target, { ...existing, t: nextT, v: merged });
          } else if (!existing || existing.t < moved.t) {
            store.put(target, moved);
          }
          if (SYNCED.test(target)) this.dirty.add(target);
          this.dirty.delete(k);
          delete store.data[k];
        }
      }
      store.saveLocal();
      if (Object.keys(aliases).length) this.saveQueue(); // (Vera, REV 195)
    },

    // The merged copy is kept. If it isn't what came, it goes back out with a new time (even when it's
    // what this device already had: the server holds the other copy, and the other device needs this one)
    keep(key, entry, before, merged, shared = (v) => v, forceDirty = false) {
      const ours = forceDirty || !syncMerge.same(shared(merged), shared(entry.v));
      const same = syncMerge.same(merged, before);
      if (same && !ours) return this.dirty.delete(key), false;
      // (after both copies' times: from a device whose clock is ahead, the merge would lose otherwise)
      store.put(key, { t: ours ? Math.max(Date.now(), (Number(entry.t) || 0) + 1, ((store.data[key] && Number(store.data[key].t)) || 0) + 1) : entry.t, v: merged });
      if (ours) this.dirty.add(key);
      else this.dirty.delete(key);
      return !same;
    },

    merge(list, sent = null) {
      if (!list.length) return;
      const changed = new Set();
      let aliases = {};
      const incoming = [...list].filter((e) => e && SYNCED.test(e.k) && Number(e.t)).sort((a, b) => (b.k === "viewers") - (a.k === "viewers"));
      const runBatch = typeof store.batch === "function" ? (fn) => store.batch(fn) : (fn) => fn();
      runBatch(() => {
      for (const e of incoming) {
        let key = e.k;
        const perDevice = e.k.match(SYNC_PER_DEVICE);
        if (perDevice) {
          const rest = e.k.slice(perDevice[0].length);
          const u = rest.lastIndexOf("_");
          if (u > 0 && aliases[rest.slice(0, u)]) key = `${perDevice[0]}${aliases[rest.slice(0, u)]}${rest.slice(u)}`;
        } else {
          const i = e.k.lastIndexOf(":");
          if (i > 0 && aliases[e.k.slice(i + 1)]) key = `${e.k.slice(0, i)}:${aliases[e.k.slice(i + 1)]}`;
        }
        const mine = store.data[key];
        const before = mine && mine.v;
        const newer = !mine || e.t > mine.t;
        const base = key === e.k && SYNC_BASED.test(key) && mine && mine.base ? mine.base : null; // Vera
        if (key === "viewers" && e.v && Array.isArray(e.v.list)) {
          const [m, theirs] = base ? syncMerge.viewerFields(base.v, before, e.v, newer) : [before, e.v];
          const merged = syncMerge.viewers(m, theirs, newer);
          aliases = merged.aliases;
          const party = typeof watchParty !== "undefined" ? watchParty : null;
          const was = party && party.viewer();
          if (typeof stats !== "undefined" && typeof stats.flush === "function" && stats.viewerId && aliases[stats.viewerId]) stats.flush();
          this.rekey(aliases);
          // Vera (REV 195): a kids or age cap set on another device turns off this device's adult 18+ opt-in for that
          // viewer, as setting it here does (viewers.save): taking the cap off later doesn't bring the opt-in back
          for (const x of (merged.value && merged.value.list) || []) {
            if (x && x.id && (Number(x.kids) > 0 || Number(x.maxAge) > 0) && store.get(`adultContent:${x.id}`, null) != null) store.set(`adultContent:${x.id}`, null);
          }
          const kept = this.keep(key, e, before, merged.value, syncMerge.shared);
          const { list: there, veraOver = [], veraOutside = [] } = merged.value;
          if (typeof veraStats !== "undefined") veraStats.viewersSeen([...there, ...veraOver, ...veraOutside].map((x) => x.id));
          if (party) party.synced(aliases[was] || was); // (the viewer in a party may be gone)
          if (!kept) continue;
        } else if (key === "libraryOwners" && e.v && typeof e.v === "object") {
          const merged = syncMerge.owners(before, e.v, newer, aliases, base && base.v);
          if (!this.keep(key, e, before, merged)) continue;
        } else if (/^cwDismissed:/.test(key) && e.v && typeof e.v === "object") {
          if (!this.keep(key, e, before, syncMerge.latest(before, e.v), undefined, key !== e.k)) continue;
        } else if (/^progress:/.test(key) && e.v && typeof e.v === "object") {
          if (!this.keep(key, e, before, syncMerge.progress(before, e.v), undefined, key !== e.k)) continue;
        } else if (key === "settings" && e.v && typeof e.v === "object") {
          // Vera: the newest choice of each setting wins, then the device takes it
          const accountId = this.auth()?.id;
          if (!this.keep(key, e, before, syncMerge.settings(before, e.v), v => this.settingsForService(v, accountId))) continue;
        } else if (/^veraMoods:/.test(key) && e.v && typeof e.v === "object") {
          // Vera (REV 117): pinned Mood rows, own moods and favourites, one by one (no base yet: both devices' stay)
          if (!this.keep(key, e, before, syncMerge.moods(base && base.v, before, e.v, newer), undefined, key !== e.k)) continue;
        } else if (((base && base.t) || (key === e.k && (this.dirty.has(key) || !!(sent && sent.has(key))))) && /^(homeLayout|libraryCategories):/.test(key) && before !== undefined && viewers.list().list.some((x) => x.id === key.slice(key.indexOf(":") + 1))) {
          // (a deleted profile's are cleared whole, below. Made here before the account's copy was ever seen: both were
          // made from nothing)
          const how = key.startsWith("homeLayout:") ? "layout" : "categories";
          if (!this.keep(key, e, before, syncMerge[how](base && base.t ? base : { t: 1, v: null }, before, e.v, newer))) continue;
        } else if (base && Array.isArray(base.v) && Array.isArray(before) && Array.isArray(e.v)) {
          // Vera: kidsAllow, hidden:<viewer> (a base at 0, dropBases: what the other device has counts as known)
          if (!this.keep(key, e, before, syncMerge.titles(base.t ? base.v : [...base.v, ...e.v], before, e.v, newer), undefined, key !== e.k)) continue;
        } else if ((key === "kidsAllow" || /^(hidden|statsHidden):/.test(key)) && Array.isArray(before) && Array.isArray(e.v) && (key !== e.k || this.dirty.has(key) || !!(sent && sent.has(key)))) {
          // Vera (REV 151): aliased incoming key (key !== e.k) or behind echo of an unbased edit (b=0);
          // merge against [] and re-queue. Plain receives without base fall through below so newer server
          // removals or null deletions stick.
          if (!this.keep(key, e, before, syncMerge.titles([], before, e.v, newer), undefined, key !== e.k)) continue;
        } else {
          if (!newer) {
            if (SYNC_BASED.test(key) && sent && sent.has(key) && !syncMerge.same(before, e.v)) this.dirty.add(key);
            continue;
          }
          store.put(key, { t: e.t, v: e.v });
          if (key !== e.k) this.dirty.add(key);
          else this.dirty.delete(key);
        }
        changed.add(key);
      }
      // Vera: the account's copy, for the next merge (a copy: what's kept here is changed in place)
      for (const e of incoming) {
        const d = store.data[e.k];
        if (d && SYNC_BASED.test(e.k) && !(d.base && d.base.t >= e.t)) store.put(e.k, { ...d, base: this.baseOf(e.k, e.t, e.v) });
      }
      });
      if (changed.has("settings")) sharedSettings.apply(); // Vera
      const renamed = Object.keys(aliases).length > 0;
      if (renamed && store.data.libraryOwners) {
        const owners = syncMerge.owners(store.data.libraryOwners.v, {}, false, aliases);
        if (!syncMerge.same(owners, store.data.libraryOwners.v)) {
          store.put("libraryOwners", { t: Date.now(), v: owners });
          this.dirty.add("libraryOwners");
        }
      }
      if (!changed.size && !renamed) return;
      // Vera (REV 117): a profile's For you list, signals or moods from another device: the phone's Home asks again
      // (key names only); they change nothing the rest below looks at
      const homeKeys = [...changed].filter((k) => /^(forYou|veraMoods):/.test(k));
      if (homeKeys.length && typeof window !== "undefined" && window.__dxbiEngine && typeof window.__dxbiEngine.veraSynced === "function") window.__dxbiEngine.veraSynced(homeKeys);
      if (!renamed && [...changed].every((k) => /^(forYou|forYouSignals|veraMoods|watchMarks):/.test(k))) return void scheduleSync();
      if (typeof stats !== "undefined" && typeof stats.flush === "function" && (!stats.viewerId || viewers.list().list.some((x) => x.id === stats.viewerId))) stats.flush();
      stats.load();
      restrict.apply();
      viewerLibrary.switched();
      if ([...changed].some((k) => /^(viewers|kidsAllow|hidden:)/.test(k))) hero.reset();
      if (typeof window !== "undefined" && window.__dxbiEngine && typeof window.__dxbiEngine.veraPushRules === "function") window.__dxbiEngine.veraPushRules();
      // Vera: an avatar or accent changed on another device (applyAccent is dx.bi's, declared further
      // up; the typeof is for dx.bi's tools/viewer-merge-test.mjs, which loads only the sync's part)
      if (changed.has("viewers") && typeof applyAccent === "function") applyAccent();
      if (whoIsWatching.el) whoIsWatching.render();
      scheduleSync();
    },

    // Signing in doesn't reload the page: looked at now and then from the main loop
    seenKey: "",
    nextLook: 0,
    watch() {
      if (this.busy || Date.now() < this.nextLook) return;
      this.nextLook = Date.now() + 5000;
      const auth = this.auth();
      if (auth && this.isSignedOutKey(auth.key)) return;
      this.signedOutKey = "";
      this.signedOutUntil = 0;
      const key = auth ? auth.key : "";
      if (!auth) this.noteGuest(); // (REV 194: still signed out, no account marker: a guest's)
      // (REV 195: a guest choice Stremio's page hadn't confirmed yet: read it again)
      if (!auth && this.local(this.GUEST_WANTED) && typeof veraStremio !== "undefined" && typeof veraStremio.read === "function") veraStremio.read().catch(() => {});
      if (key === this.seenKey) return;
      const wasSignedIn = !!this.seenKey;
      this.seenKey = key;
      if (typeof veraLog?.tellNative === "function") veraLog.tellNative();
      if (auth) {
        this.reconcileAccount();
        // (Vera, REV 194: Stremio's profiles are read only once the account they belong to is signed in here: read now)
        if (typeof veraStremio !== "undefined" && typeof veraStremio.read === "function") veraStremio.read().catch(() => {});
        this.pullSharedKeys();
        if (this.on()) {
          this.retryAt = 0;
          this.run();
        }
      } else if (wasSignedIn) {
        this.onSignOut();
      }
    },

    pullSharedKeys() {
      if (typeof __VERA_TARGET__ !== "undefined" && __VERA_TARGET__ === "mobile" && !/dxbi-ios/i.test(navigator.userAgent)) return;
      if (sharedSettings.loaded && this.auth() && typeof veraShare !== "undefined" && typeof veraShare.syncBackground === "function") {
        veraShare.syncBackground();
      }
    },

    start() {
      const auth = this.auth();
      this.seenKey = auth ? auth.key : "";
      if (auth) this.reconcileAccount();
      else this.noteGuest(); // (REV 194: a guest's device, an upgrade's included)
      this.loadQueue(); // (Vera, REV 195: edits an earlier start couldn't send; not another account's)
      if (auth && this.queueLoaded === auth.id && Number(this.local("vera.syncSince:" + auth.id)) > 0) this.adoptBases();
      // back in front: what other devices did, when it's time to ask (syncPace.every); going to the back: send now
      this.onVisible = () => {
        if (!document.hidden) this.pullSharedKeys();
        if (!this.on()) return;
        if (!document.hidden) this.look("back");
        else if (this.worthSending()) this.run({ keepalive: true });
      };
      document.addEventListener("visibilitychange", this.onVisible);
      // Stremio fetches the library when the window gets focus, and a window left open is never
      // hidden: without this a title watched on the TV arrives before the note of whose it is
      this.onFocus = () => {
        this.pullSharedKeys();
        this.look("back");
      };
      window.addEventListener("focus", this.onFocus);
      this.poll = setInterval(() => {
        this.watch();
        if (document.hidden) return;
        this.pullSharedKeys();
        this.look("open");
      }, 180000);
      setTimeout(() => {
        // (each profile is given its places once, after an answer of this start: viewerProgress.seed)
        if (this.on() && !this.busy && !this.local("dxbi.progressSeeded") && viewers.list().list.length > 1) this.run();
        else this.look("start");
        if (!this.busy && this.dirty.size && this.on()) this.schedule();
      }, 3000);
    },

    stop() {
      clearTimeout(this.timer);
      clearInterval(this.poll);
      if (this.onVisible) document.removeEventListener("visibilitychange", this.onVisible);
      if (this.onFocus) window.removeEventListener("focus", this.onFocus);
    },
  };
