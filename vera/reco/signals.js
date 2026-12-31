// Vera: For you's signals (REV 134–137): the plays, dismissals and impressions a profile gave, kept on this device
// (vera.forYouSignals, 60 days, 400 at most), shared with the profile's other devices through the sync service
// (forYouSignalsShare:<profile>_<device>), and the titles a profile dismissed. Seams: taste, watch.
import { resolveHost } from "./host.js";

export function createSignalStore(deps = {}) {
  const host = resolveHost(deps.host);
  const veraTaste = deps.taste;
  const veraWatch = deps.watch;
  return {
    // fn({ viewer, title: { id, type, name }, kind, rating, stamp }), called after a like or dislike, or a clear of one, is
    // saved (vera/stats/opinions.js). rating: what the title has now
    ratingListener: null,
    setRatingListener(fn) { this.ratingListener = typeof fn === "function" ? fn : null; },

    SIGNAL_TTL: 60 * 86400000,
    SIGNAL_MAX: 400,
    SIGNAL_SHARE_MAX: 100,
    SIGNAL_SHARE_DELAY: 30e3,
    IMPRESSION_GAP: 2 * 3600e3,
    readForYouSignals(requireReadable = false) {
      try {
        const d = JSON.parse(host.local.getItem("vera.forYouSignals") || "null");
        if (d && d.v === 1 && d.byViewer && typeof d.byViewer === "object") return d;
        if (d && requireReadable) return null;
      } catch (_) { if (requireReadable) return null; }
      return { v: 1, byViewer: {} };
    },
    saveForYouSignals(sigStore) {
      if (!sigStore || !sigStore.byViewer) return;
      const now = Date.now();
      for (const [vid, map] of Object.entries(sigStore.byViewer)) {
        if (!map || typeof map !== "object") { delete sigStore.byViewer[vid]; continue; }
        for (const [id, rec] of Object.entries(map)) {
          if (!rec || now - this.signalLastAt(rec) > this.SIGNAL_TTL) delete map[id];
        }
        const keys = Object.keys(map);
        if (keys.length > this.SIGNAL_MAX) {
          keys.sort((a, b) => this.signalLastAt(map[a]) - this.signalLastAt(map[b]))
            .slice(0, keys.length - this.SIGNAL_MAX)
            .forEach((k) => delete map[k]);
        }
      }
      if (sigStore.ignoredRatings && typeof sigStore.ignoredRatings === "object") {
        for (const [vid, map] of Object.entries(sigStore.ignoredRatings)) {
          if (!map || typeof map !== "object") { delete sigStore.ignoredRatings[vid]; continue; }
          const keys = Object.keys(map);
          if (!keys.length) { delete sigStore.ignoredRatings[vid]; continue; }
          if (keys.length > this.SIGNAL_MAX) {
            keys.slice(0, keys.length - this.SIGNAL_MAX).forEach((k) => delete map[k]);
          }
        }
      }
      try {
        host.local.setItem("vera.forYouSignals", JSON.stringify(sigStore));
        return true;
      } catch (_) { return false; }
    },
    // (REV 135 + RecSys v3) A signal's newest moment: seen, opened, dismissed, liked, disliked, trailer, search, or bounce
    signalLastAt(rec) {
      return Math.max(
        Number(rec && rec.seenAt) || 0,
        Number(rec && rec.openAt) || 0,
        Number(rec && rec.dismissedAt) || 0,
        Number(rec && rec.likedAt) || 0,
        Number(rec && rec.dislikedAt) || 0,
        Number(rec && rec.bouncedAt) || 0,
        Number(rec && rec.trailerAt) || 0,
        Number(rec && rec.clearedDislikeAt) || 0,
        Number(rec && rec.clearedLikeAt) || 0,
      );
    },
    forYouSignalKey(viewerId, stremioId) {
      if (!viewerId) return "";
      return stremioId ? `${viewerId}:${stremioId}` : String(viewerId);
    },
    // RecommendationSpec.lean §9. Use the same merged votes as For you, even for a read
    // from a device that has never opened the title. An ignored prompt is device-local
    // and never refreshes, publishes or creates a taste signal.
    titleRating(cur, payload, sigStore, key, now) {
      const id = String(payload.id || ""), type = String(payload.type || "");
      if (!/^tt\d+$/.test(id) || (type && type !== "movie" && type !== "series")) return { ok: false, changed: false };
      const merged = this.forYouSignalsFor(cur.id, cur.stremioId || null, sigStore)[id] || {};
      const rating = veraTaste.tasteIsExplicitLiked(merged) ? "like" : veraTaste.tasteIsExplicitDisliked(merged) ? "dislike" : "";
      const ignored = sigStore.ignoredRatings?.[key]?.[id] || 0;
      const kind = payload.kind;
      const failed = { ok: false, changed: false, error: "storage" };
      if (kind === "rating") return { ok: true, changed: false, rating, ignored };
      if (kind === "ratingIgnored") {
        if (rating || ignored >= 3) return { ok: true, changed: false, rating, ignored };
        sigStore.ignoredRatings ??= {};
        sigStore.ignoredRatings[key] ??= {};
        sigStore.ignoredRatings[key][id] = ignored + 1;
        if (!this.saveForYouSignals(sigStore)) return failed;
        return { ok: true, changed: true, rating, ignored: ignored + 1 };
      }
      const map = sigStore.byViewer[key] || (sigStore.byViewer[key] = {});
      const rec = map[id] && now - this.signalLastAt(map[id]) <= this.SIGNAL_TTL ? map[id] : {};
      if (type) rec.type = type;
      if (payload.name) rec.name = String(payload.name).slice(0, 120);
      const liked = Number(merged.likedAt) || 0, disliked = Number(merged.dislikedAt) || 0;
      const clearedLike = Number(merged.clearedLikeAt) || 0, clearedDislike = Number(merged.clearedDislikeAt) || 0;
      if (kind === "clearLike") rec.clearedLikeAt = Math.max(now, liked, clearedLike);
      else if (kind === "clearDislike") rec.clearedDislikeAt = Math.max(now, disliked, clearedDislike);
      else {
        // A quick reversal must win even within the same millisecond or behind a remote clock.
        const stamp = Math.max(now, Math.max(liked, disliked, clearedLike, clearedDislike) + 1);
        if (kind === "like") rec.likedAt = stamp;
        else rec.dislikedAt = stamp;
      }
      map[id] = rec;
      if (!this.saveForYouSignals(sigStore) || !map[id]) return failed;
      this.shareForYouSignalsSoon(cur.id, key);
      const next = kind === "clearLike" ? "like" : kind === "clearDislike" ? "dislike" : null;
      const left = next ? (next === rating ? "" : rating) : kind;
      const stamp = kind === "clearLike" ? rec.clearedLikeAt : kind === "clearDislike" ? rec.clearedDislikeAt : kind === "like" ? rec.likedAt : rec.dislikedAt;
      const title = { id, type: rec.type || merged.type || "", name: rec.name || merged.name || "" };
      try { this.ratingListener?.({ viewer: cur.id, title, kind, rating: left, stamp }); } catch (error) { console.warn("[Vera] a rating's listener", error); }
      return { ok: true, changed: true, rating: left, ignored };
    },
    // Record per-profile Home row impressions (session-bucketed every 2h) and title-page dwell time
    noteForYouSignal(viewerId, payload) {
      const cur = host.viewer.current();
      if (!viewerId || !cur || viewerId !== cur.id || host.viewer.isKids() || !payload || typeof payload !== "object") return { ok: false };
      if (payload.kind === "flush") {
        this.flushForYouSignals(true);
        return { ok: true, changed: false };
      }
      const now = Date.now();
      const sigStore = this.readForYouSignals(true);
      if (!sigStore) return { ok: false, changed: false, error: "storage" };
      const key = this.forYouSignalKey(viewerId, cur.stremioId || null);
      if (["rating", "ratingIgnored", "like", "dislike", "clearLike", "clearDislike"].includes(payload.kind)) {
        return this.titleRating(cur, payload, sigStore, key, now);
      }
      const map = sigStore.byViewer[key] || (sigStore.byViewer[key] = {});
      let changed = false;
      if (payload.kind === "seen" && Array.isArray(payload.items)) {
        for (const it of payload.items.slice(0, 30)) {
          const id = String((it && it.id) || "");
          const type = String((it && it.type) || "");
          if (!/^tt\d+$/.test(id) || (type !== "movie" && type !== "series")) continue;
          const rec = map[id] || { type, name: "", seen: 0, seenAt: 0, opens: 0, dwellMs: 0, openAt: 0 };
          if (it.name) rec.name = String(it.name).slice(0, 120);
          rec.type = type;
          if (!rec.seenAt || now - rec.seenAt >= this.IMPRESSION_GAP) {
            rec.seen = (Number(rec.seen) || 0) + 1;
            rec.seenAt = now;
            changed = true;
          }
          map[id] = rec;
        }
      } else if (payload.kind === "dwell") {
        const id = String(payload.id || "");
        const type = String(payload.type || "");
        const ms = Number(payload.ms) || 0;
        if (/^tt\d+$/.test(id) && (type === "movie" || type === "series") && ms >= 400) {
          const rec = map[id] || { type, name: "", seen: 0, seenAt: 0, opens: 0, dwellMs: 0, openAt: 0 };
          if (payload.name) rec.name = String(payload.name).slice(0, 120);
          rec.type = type;
          rec.opens = (Number(rec.opens) || 0) + 1;
          const own = Math.min(Math.round(ms), 30 * 60e3);
          rec.dwellMs = Math.max(Number(rec.dwellMs) || 0, own);
          rec.openAt = now;
          // (RecommendationSpec.lean, noteDwell: only a visit that itself lasted 5 s or more moves qualifyingDwellAt,
          // the one time that can clear a dismissal; a short revisit never pairs with an old long one to do it)
          if (own >= 5000) rec.qualifyingDwellAt = now;
          map[id] = rec;
          changed = true;
        }
      } else if (payload.kind === "dismiss") {
        // (REV 135: "not for me" on Home. Its impressions and opens stay as they were)
        const id = String(payload.id || "");
        const type = String(payload.type || "");
        if (/^tt\d+$/.test(id) && (type === "movie" || type === "series" || type === "")) {
          const rec = map[id] || { type, name: "", seen: 0, seenAt: 0, opens: 0, dwellMs: 0, openAt: 0 };
          if (type) rec.type = type;
          if (payload.name) rec.name = String(payload.name).slice(0, 120);
          rec.dismissedAt = now;
          map[id] = rec;
          changed = true;
        }
      } else if (payload.kind === "trailer" || payload.kind === "searchOpen" || payload.kind === "earlyBounce" || payload.kind === "clearBounce") {
        // (RecSys v3: passive interest from trailer/search open, or immediate early playback bounce)
        const id = String(payload.id || "");
        const type = String(payload.type || "");
        if (/^tt\d+$/.test(id) && (type === "movie" || type === "series" || type === "")) {
          if (payload.kind === "clearBounce") {
            const rec = map[id];
            if (rec && Number(rec.bouncedAt) > 0) {
              rec.bouncedAt = 0;
              changed = true;
            }
          } else {
            const rec = map[id] || { type, name: "", seen: 0, seenAt: 0, opens: 0, dwellMs: 0, openAt: 0 };
            if (type) rec.type = type;
            if (payload.name) rec.name = String(payload.name).slice(0, 120);
            if (payload.kind === "trailer") rec.trailerAt = now;
            else if (payload.kind === "searchOpen") { rec.openAt = Math.max(Number(rec.openAt) || 0, now); rec.dwellMs = Math.max(Number(rec.dwellMs) || 0, 5000); rec.qualifyingDwellAt = Math.max(Number(rec.qualifyingDwellAt) || 0, now); }
            else if (payload.kind === "earlyBounce") rec.bouncedAt = now;
            map[id] = rec;
            changed = true;
          }
        }
      }
      if (changed) {
        if (!this.saveForYouSignals(sigStore)) return { ok: false, changed: false, error: "storage" };
        this.shareForYouSignalsSoon(viewerId, key);
      }
      return { ok: true, changed };
    },
    // Vera (REV 117): this device's signals for a profile, for its other devices and apps, which add them to theirs
    // (forYouSignals:<viewer>_<device> through Vera's sync service, like Watch stats: one copy per device, never one
    // shared copy). The newest SIGNAL_SHARE_MAX, at most every SIGNAL_SHARE_DELAY.
    signalDevice() {
      return host.stats.device() || null;
    },
    signalShareKey(viewerId, device = this.signalDevice()) {
      const k = viewerId && device ? `forYouSignals:${viewerId}_${device}` : "";
      return /^forYouSignals:[\w-]{1,40}$/.test(k) ? k : "";
    },
    shareForYouSignalsSoon(viewerId, key) {
      if (typeof setTimeout !== "function") return this.shareForYouSignals(viewerId, key);
      this.signalShares = this.signalShares || new Map();
      if (this.signalShares.has(key)) return;
      const timer = setTimeout(() => {
        this.signalShares.delete(key);
        this.shareForYouSignals(viewerId, key);
      }, this.SIGNAL_SHARE_DELAY);
      if (timer && typeof timer.unref === "function") timer.unref();
      this.signalShares.set(key, { timer, viewerId });
    },
    flushForYouSignals(flushStore = false) {
      if (this.signalShares && this.signalShares.size) {
        const pending = [...this.signalShares.entries()];
        this.signalShares.clear();
        for (const [key, entry] of pending) {
          const timer = entry && typeof entry === "object" && "timer" in entry ? entry.timer : entry;
          if (typeof clearTimeout === "function") clearTimeout(timer);
          const viewerId = entry && typeof entry === "object" && entry.viewerId ? entry.viewerId : String(key).split(":")[0];
          if (viewerId) this.shareForYouSignals(viewerId, key);
        }
      }
      if (flushStore) {
        try { host.storage.flush(); } catch (_) { /* best-effort flush */ }
      }
    },
    clearSignalShares() {
      if (!this.signalShares) return;
      for (const entry of this.signalShares.values()) {
        const timer = entry && typeof entry === "object" && "timer" in entry ? entry.timer : entry;
        clearTimeout(timer);
      }
      this.signalShares.clear();
    },
    shareForYouSignals(viewerId, key) {
      const shareKey = this.signalShareKey(viewerId);
      if (!shareKey || !host.storage || typeof host.storage.set !== "function") return;
      // (only for the profile still on screen: an account switch or sign-out in between leaves nothing behind)
      const cur = host.viewer.current();
      if (!cur || cur.id !== viewerId || this.forYouSignalKey(viewerId, cur.stremioId || null) !== key) return;
      const map = this.readForYouSignals().byViewer[key];
      if (!map || typeof map !== "object" || !Object.keys(map).length) return;
      const last = (r) => this.signalLastAt(r);
      const items = {};
      let newestLegacy = 0, newestDismiss = 0;
      for (const id of Object.keys(map).sort((a, b) => last(map[b]) - last(map[a])).slice(0, this.SIGNAL_SHARE_MAX)) {
        const r = map[id];
        // (REV 135 + RecSys v3: optional trailing slots stay backward-compatible with older clients & Worker:
        // a[7]=dismissedAt, a[8]=qualifyingDwellAt, a[9]=likedAt, a[10]=dislikedAt, a[11]=bouncedAt, a[12]=trailerAt,
        // a[13]=clearedDislikeAt, a[14]=clearedLikeAt)
        const tCode = r.type === "series" ? "s" : r.type === "movie" ? "m" : "";
        const seenAt = Number(r.seenAt) || 0, openAt = Number(r.openAt) || 0;
        const tuple = [tCode, Number(r.seen) || 0, seenAt, Number(r.opens) || 0, Number(r.dwellMs) || 0, openAt, String(r.name || "").slice(0, 40)];
        const dismissedAt = Number(r.dismissedAt) || 0;
        const qualifyingDwellAt = Number(r.qualifyingDwellAt) || 0;
        const likedAt = Number(r.likedAt) || 0;
        const dislikedAt = Number(r.dislikedAt) || 0;
        const bouncedAt = Number(r.bouncedAt) || 0;
        const trailerAt = Number(r.trailerAt) || 0;
        const clearedDislikeAt = Number(r.clearedDislikeAt) || 0;
        const clearedLikeAt = Number(r.clearedLikeAt) || 0;
        tuple.push(dismissedAt, qualifyingDwellAt, likedAt, dislikedAt, bouncedAt, trailerAt, clearedDislikeAt, clearedLikeAt);
        while (tuple.length > 7 && tuple[tuple.length - 1] === 0) tuple.pop();
        if (seenAt > newestLegacy) newestLegacy = seenAt;
        if (openAt > newestLegacy) newestLegacy = openAt;
        const newerExtra = Math.max(dismissedAt, likedAt, dislikedAt, bouncedAt, trailerAt, clearedDislikeAt, clearedLikeAt);
        if (newerExtra > newestDismiss) newestDismiss = newerExtra;
        items[id] = tuple;
      }
      // (REV 139: keepalive for pre-REV 135 clients whose pruneSharedForYouSignals reads only a[2]/a[5];
      // every client's addSharedForYouSignals ignores non-tt\d+ keys)
      if (newestDismiss > newestLegacy) items._t = ["", 0, newestDismiss, 0, 0, 0, ""];
      // (sid: the Stremio profile they were seen on, which stays the same when two devices' viewer ids are merged)
      host.storage.set(shareKey, { sid: cur.stremioId || null, items });
      this.pruneSharedForYouSignals(viewerId);
    },
    // A device copy with nothing newer than SIGNAL_TTL (an old install, a cleared app) is emptied, so the account's
    // sync space isn't filled by devices that are gone; one that comes back writes its copy again
    pruneSharedForYouSignals(viewerId, now = Date.now()) {
      const data = host.storage.data();
      if (!data) return;
      const prefix = `forYouSignals:${viewerId}_`;
      for (const [k, entry] of Object.entries(data)) {
        const v = entry && entry.v;
        // (a viewer id that is another's prefix, "a" of "a_b", isn't this one: device ids have no "_")
        if (!k.startsWith(prefix) || k.slice(prefix.length).includes("_") || v == null) continue;
        const items = v && typeof v === "object" && v.items && typeof v.items === "object" ? Object.values(v.items) : [];
        const newest = items.reduce((m, a) => Math.max(m, Array.isArray(a) ? Math.max(Number(a[2]) || 0, Number(a[5]) || 0, Number(a[7]) || 0, Number(a[9]) || 0, Number(a[10]) || 0, Number(a[11]) || 0, Number(a[12]) || 0, Number(a[13]) || 0, Number(a[14]) || 0) : 0), 0);
        if (now - newest > this.SIGNAL_TTL) host.storage.set(k, null);
      }
    },
    // The profile's other devices' signals, added to this one's: impressions and opens add up, times and dwell take the most
    addSharedForYouSignals(out, viewerId, sid, now = Date.now()) {
      const data = host.storage.data();
      if (!data) return out;
      const prefix = `forYouSignals:${viewerId}_`, own = this.signalShareKey(viewerId);
      for (const [k, entry] of Object.entries(data)) {
        if (!k.startsWith(prefix) || k.slice(prefix.length).includes("_") || k === own) continue;
        const v = entry && entry.v;
        if (!v || (v.sid || null) !== (sid || null) || !v.items || typeof v.items !== "object") continue;
        for (const [id, a] of Object.entries(v.items)) {
          if (!/^tt\d+$/.test(id) || !Array.isArray(a)) continue;
          const seenAt = Number(a[2]) || 0, openAt = Number(a[5]) || 0, dismissedAt = Number(a[7]) || 0;
          const likedAt = Number(a[9]) || 0, dislikedAt = Number(a[10]) || 0, bouncedAt = Number(a[11]) || 0, trailerAt = Number(a[12]) || 0;
          const clearedDislikeAt = Number(a[13]) || 0, clearedLikeAt = Number(a[14]) || 0;
          if (now - Math.max(seenAt, openAt, dismissedAt, likedAt, dislikedAt, bouncedAt, trailerAt, clearedDislikeAt, clearedLikeAt) > this.SIGNAL_TTL) continue;
          const aType = a[0] === "s" ? "series" : a[0] === "m" ? "movie" : "";
          const rec = out[id] ? { ...out[id] } : { type: aType, name: "", seen: 0, seenAt: 0, opens: 0, dwellMs: 0, openAt: 0 };
          if (!rec.type && aType) rec.type = aType;
          rec.seen = (Number(rec.seen) || 0) + (Number(a[1]) || 0);
          rec.seenAt = Math.max(Number(rec.seenAt) || 0, seenAt);
          rec.opens = (Number(rec.opens) || 0) + (Number(a[3]) || 0);
          rec.dwellMs = Math.max(Number(rec.dwellMs) || 0, Number(a[4]) || 0);
          rec.openAt = Math.max(Number(rec.openAt) || 0, openAt);
          if (dismissedAt > 0 || rec.dismissedAt) rec.dismissedAt = Math.max(Number(rec.dismissedAt) || 0, dismissedAt);
          // (RecommendationSpec.lean, mergeSignals: the newest qualifying visit on any device; never built from one
          // device's long old visit and another's short new one)
          const qualifyingDwellAt = Number(a[8]) || 0;
          if (qualifyingDwellAt > 0 || rec.qualifyingDwellAt) rec.qualifyingDwellAt = Math.max(Number(rec.qualifyingDwellAt) || 0, qualifyingDwellAt);
          if (likedAt > 0 || rec.likedAt) rec.likedAt = Math.max(Number(rec.likedAt) || 0, likedAt);
          if (dislikedAt > 0 || rec.dislikedAt) rec.dislikedAt = Math.max(Number(rec.dislikedAt) || 0, dislikedAt);
          if (bouncedAt > 0 || rec.bouncedAt) rec.bouncedAt = Math.max(Number(rec.bouncedAt) || 0, bouncedAt);
          if (trailerAt > 0 || rec.trailerAt) rec.trailerAt = Math.max(Number(rec.trailerAt) || 0, trailerAt);
          if (clearedDislikeAt > 0 || rec.clearedDislikeAt) rec.clearedDislikeAt = Math.max(Number(rec.clearedDislikeAt) || 0, clearedDislikeAt);
          if (clearedLikeAt > 0 || rec.clearedLikeAt) rec.clearedLikeAt = Math.max(Number(rec.clearedLikeAt) || 0, clearedLikeAt);
          if (!rec.name && typeof a[6] === "string") rec.name = a[6];
          out[id] = rec;
        }
      }
      return out;
    },
    forYouSignalsFor(viewerId, stremioId = undefined, local = undefined) {
      if (!viewerId) return {};
      let sid = stremioId;
      if (sid === undefined) {
        const cur = host.viewer.current();
        sid = cur && cur.id === viewerId ? (cur.stremioId || null) : null;
      }
      const key = this.forYouSignalKey(viewerId, sid);
      const map = (local || this.readForYouSignals()).byViewer[key];
      const now = Date.now();
      const out = {};
      if (map && typeof map === "object") {
        for (const [id, rec] of Object.entries(map)) {
          if (rec && now - this.signalLastAt(rec) <= this.SIGNAL_TTL) out[id] = rec;
        }
      }
      // (Vera, REV 117: and what the profile's other devices and apps saw and opened)
      return this.addSharedForYouSignals(out, viewerId, sid, now);
    },
    // (RecommendationSpec.lean, titleDismissed) The IMDb ids this profile has actively dismissed on Home: a signal
    // whose dismissal stands, unless its library row clears it (tasteIsDismissed). One set for forYou's skip and have,
    // tasteSnapshot's hard exclusions (Billboard, moods), and Home's cached and fallback For you rows.
    // `library`: an array, or a function giving one (asked only when there is a dismissal to check).
    activeDismissedIds(viewerId, stremioId = undefined, library = null, now = Date.now(), marks = undefined, signals = null) {
      const out = new Set();
      if (!viewerId) return out;
      const sigs = signals || this.forYouSignalsFor(viewerId, stremioId);
      const cands = [];
      for (const [id, rec] of Object.entries(sigs || {})) {
        if (!/^tt\d+$/.test(id) || !rec) continue;
        // Explicit "not for me" / dislike always excludes the title from recommendations
        if (typeof veraTaste.tasteIsExplicitDisliked === "function" && veraTaste.tasteIsExplicitDisliked(rec)) {
          out.add(id);
          continue;
        }
        if (veraTaste.tasteSignalActivelyDismissed(rec)) cands.push([id, rec]);
      }
      if (!cands.length) return out;
      const lib = typeof library === "function" ? library() : library;
      const byId = new Map();
      for (const i of lib || []) if (i && i._id) byId.set(i._id, i);
      let mk = marks;
      if (mk === undefined) {
        try { mk = typeof veraWatch !== "undefined" && typeof veraWatch.marks === "function" ? veraWatch.marks(viewerId) : null; } catch (_) { mk = null; }
      }
      for (const [id, rec] of cands) {
        if (veraTaste.tasteIsDismissed(byId.get(id) || null, rec, now, mk)) out.add(id);
      }
      return out;
    },
    activeLikedIds(viewerId, stremioId = undefined, signals = null) {
      const out = new Set();
      if (!viewerId || typeof veraTaste.tasteIsExplicitLiked !== "function") return out;
      const sigs = signals || this.forYouSignalsFor(viewerId, stremioId);
      for (const [id, rec] of Object.entries(sigs || {})) {
        if (/^tt\d+$/.test(id) && veraTaste.tasteIsExplicitLiked(rec)) out.add(id);
      }
      return out;
    },
    // Home's cached For you rows without the titles dismissed since they were made (a copy; the stored rows stay)
    withoutDismissed(data, viewerId, stremioId = undefined, library = null, now = Date.now()) {
      if (!data || !viewerId) return data;
      const hasList = Array.isArray(data.list) && data.list.length, hasFresh = Array.isArray(data.fresh) && data.fresh.length;
      if (!hasList && !hasFresh) return data;
      const gone = this.activeDismissedIds(viewerId, stremioId, library, now);
      if (!gone.size) return data;
      const keep = (x) => !(x && gone.has(x._id));
      const list = hasList ? data.list.filter(keep) : data.list;
      const fresh = hasFresh ? data.fresh.filter(keep) : data.fresh;
      if ((!hasList || list.length === data.list.length) && (!hasFresh || fresh.length === data.fresh.length)) return data;
      const hidden = [...gone].filter((id) => (hasList && data.list.some((x) => x && x._id === id)) || (hasFresh && data.fresh.some((x) => x && x._id === id))).sort();
      const copy = { ...data, veraHidden: hidden.join(",") };
      if (hasList) copy.list = list;
      if (hasFresh) copy.fresh = fresh;
      return copy;
    },
  };
}
