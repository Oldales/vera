// Stream route health (remembered resume routes, failed links and how long they're skipped) and HTTP link prober.
// Directly importable as an ES module and synced into dxbi.plugin.js via `node vera/sync-modules.mjs`.
import { isUsableStream } from "./core.js";

export function createRouteHealth(deps = {}) {
  const getStore = typeof deps.getStore === "function"
    ? deps.getStore
    : deps.store !== undefined
      ? () => deps.store
      : () => (typeof store !== "undefined" ? store : null);
  const getViewer = typeof deps.getViewer === "function"
    ? deps.getViewer
    : () => (typeof viewers !== "undefined" && viewers && typeof viewers.current === "function" ? viewers.current().id : "");
  const getViewerKey = typeof deps.getViewerKey === "function"
    ? deps.getViewerKey
    : (k) => (typeof viewers !== "undefined" && viewers && typeof viewers.key === "function" ? viewers.key(k) : k);
  const usableCheck = typeof deps.isUsable === "function" ? deps.isUsable : isUsableStream;
  const checkMultiEp = typeof deps.isMultiEp === "function"
    ? deps.isMultiEp
    : (filename) => (typeof veraIsMultiEp === "function" ? veraIsMultiEp(filename) : false);
  const getStreamHints = typeof deps.streamHints === "function"
    ? deps.streamHints
    : (st) => (typeof watchParty !== "undefined" && watchParty && typeof watchParty.streamHints === "function" ? watchParty.streamHints(st) : {});
  const getCore = typeof deps.getCore === "function"
    ? deps.getCore
    : () => (typeof core === "function" ? core() : null);
  const rememberQuickPlay = typeof deps.rememberQuickPlay === "function"
    ? deps.rememberQuickPlay
    : (metaId, entry) => {
        if (typeof quickPlay !== "undefined" && quickPlay && typeof quickPlay.remember === "function") quickPlay.remember(metaId, entry);
      };
  const rememberHeard = typeof deps.rememberHeard === "function"
    ? deps.rememberHeard
    : (metaId, lang) => {
        if (typeof quickPlay !== "undefined" && quickPlay && typeof quickPlay.rememberHeard === "function") quickPlay.rememberHeard(metaId, lang);
      };
  const getLog = typeof deps.log === "function"
    ? () => deps.log
    : () => (typeof log === "function" ? log : null);
  const nowFn = deps.clock && typeof deps.clock.now === "function" ? () => deps.clock.now() : () => Date.now();

  return {
    accountGen: 0,
    pending: null,
    prev: null,
    resumed: new Map(),
    routeAddons: new Map(),
    // viewer|video -> the links that failed since the app started, as savedFails has them (StreamRetrySpec.lean, section 7)
    failedRoutes: new Map(),
    // (routes that lost their connection, timed out or got a server's 5xx before they played 10 s: skipped for
    // TRANSIENT_MS, in memory only, so a fallback doesn't go straight back to them; never saved)
    transientRoutes: new Map(),
    TRANSIENT_MS: 5 * 60000,
    FAILED_KEEP: 5,
    // How long a link that failed is skipped: "gone" (the server said 403, 404 or 410) may be back tomorrow; "broken" (the
    // file, or this device's decoder) as long as veraPick.FAIL_EXPIRE_MS. One that doesn't say, as those older versions
    // saved, gets the short one: a broken file tried once more costs a moment, a good copy skipped costs every play.
    GONE_MS: 86400000,
    BROKEN_MS: 30 * 86400000,
    failLimit(kind) { return kind === "broken" ? this.BROKEN_MS : this.GONE_MS; },
    // (failHeld: a clock set back may leave a time ahead of now. That holds too, but not when it's further than the limit)
    failHolds(f) { return f.t > 0 && Math.abs(nowFn() - f.t) < this.failLimit(f.kind); },
    deadline(f) { return f.t + this.failLimit(f.kind); },
    keepLongest(list, limit) {
      if (list.length <= limit) return list;
      const kept = new Set([...list].sort((a, b) => this.deadline(a) - this.deadline(b)).slice(-limit));
      return list.filter((f) => kept.has(f));
    },
    // A repeat renews the deadline or keeps the later one, including when the clock was set back.
    failAgain(list, route, kind) {
      const prior = list.filter((f) => f.route === route && this.failHolds(f));
      const nextKind = prior.some((f) => f.kind === "broken") ? "broken" : kind || "";
      const t = Math.max(nowFn(), ...prior.map((f) => this.deadline(f) - this.failLimit(nextKind)));
      return [...list.filter((f) => f.route !== route), { route, t, kind: nextKind }];
    },

    key: (link) => String(link || "").replace(/^#/, "").split("?")[0],
    route(link) {
      const s = String(link || "").trim();
      if (!s) return null;
      const hash = s.startsWith("#") ? s : `#${s}`;
      return /^#\/player\/.+/.test(hash) ? hash : null;
    },
    storeKey(viewerId) {
      return viewerId ? `veraLast:${viewerId}` : getViewerKey("veraLast");
    },
    all(viewerId) {
      const s = getStore();
      const saved = s && typeof s.get === "function" ? s.get(this.storeKey(viewerId), {}) : {};
      return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
    },
    _saveAll(viewerId, all) {
      const s = getStore();
      if (s && typeof s.set === "function") s.set(this.storeKey(viewerId), all);
    },
    routeFor(videoId, viewerId) {
      const m = videoId ? this.all(viewerId)[videoId] : null;
      if (!m || m.routeCleared || m.multiEp) return null;
      if (m.t && nowFn() - m.t > 7 * 86400000) return null;
      return this.route(m.route) || (m.key && m.key.startsWith("/player/") ? this.route(m.key) : null);
    },
    // ...for a direct resume: { link, withheld }.
    resumeRoute(videoId, viewerId) {
      const m = videoId ? this.all(viewerId)[videoId] : null;
      if (!m) return { link: null, withheld: this.hasTransientRoute(videoId, viewerId) };
      const link = this.routeFor(videoId, viewerId);
      if (link && !this.isFailedRoute(videoId, link, viewerId)) return { link, withheld: false };
      const aged = !!(m.t && nowFn() - m.t > 7 * 86400000);
      return { link: null, withheld: !!(link || m.routeCleared || m.multiEp || aged || this.savedFailed(m).length) };
    },
    // (Track A) Why resumeRoute withholds [videoId]'s route, as the problem log's pickReason
    withheldWhy(videoId, viewerId) {
      const m = videoId ? this.all(viewerId)[videoId] : null;
      if (!m) return "transient";
      if (m.multiEp) return "multiEp";
      const link = this.routeFor(videoId, viewerId);
      if ((link && this.isFailedRoute(videoId, link, viewerId)) || this.savedFailed(m).length) return "failedRoute";
      return "withheld";
    },
    // The failed links saved with a title that are still skipped, oldest first: [{ route, t, kind }]. failedRoutes and
    // failedRoute are all that older versions know; failedTimes has { t, kind } for each. A link without counts from the
    // title's own t (savedFails in StreamRetrySpec.lean); every write here gives it that time, so no later play extends it.
    savedFails(m) {
      const out = [];
      if (!m || typeof m !== "object") return out;
      const times = m.failedTimes && typeof m.failedTimes === "object" ? m.failedTimes : {};
      const add = (r) => {
        const route = typeof r === "string" ? this.route(r) : null;
        if (!route) return;
        const at = out.findIndex((f) => f.route === route);
        if (at >= 0) out.splice(at, 1);
        const own = Object.hasOwn(times, route) && times[route] && Number(times[route].t) > 0 ? times[route] : null;
        const f = { route, t: Number(own ? own.t : m.t) || 0, kind: (own && own.kind) || "" };
        if (this.failHolds(f)) out.push(f);
      };
      if (Array.isArray(m.failedRoutes)) m.failedRoutes.forEach(add);
      if (typeof m.failedRoute === "string" && !out.some((f) => f.route === this.route(m.failedRoute))) add(m.failedRoute);
      return this.keepLongest(out, this.FAILED_KEEP);
    },
    savedFailed(m) { return this.savedFails(m).map((f) => f.route); },
    failedFields(list) {
      const fails = this.keepLongest(list, this.FAILED_KEEP);
      if (!fails.length) return {};
      return {
        failedRoutes: fails.map((f) => f.route),
        failedRoute: fails[fails.length - 1].route,
        failedTimes: Object.fromEntries(fails.map((f) => [f.route, f.kind ? { t: f.t, kind: f.kind } : { t: f.t }])),
      };
    },
    withFailed(m, list) {
      const { failedRoute: _r, failedRoutes: _rs, failedTimes: _ts, ...rest } = m && typeof m === "object" ? m : {};
      return { ...rest, ...this.failedFields(list) };
    },
    _failKey(videoId, viewerId) {
      const who = viewerId || getViewer();
      return `${who}|${videoId}`;
    },
    // The failed links of this run that are still skipped; the others are dropped here
    _runFails(videoId, viewerId) {
      const fk = this._failKey(videoId, viewerId);
      const list = this.failedRoutes.get(fk);
      if (!list) return [];
      const held = list.filter((f) => this.failHolds(f));
      if (!held.length) this.failedRoutes.delete(fk);
      else if (held.length < list.length) this.failedRoutes.set(fk, held);
      return held;
    },
    // Renew once for both stores, using any prior entry that survived either cap.
    recordFailedRoute(videoId, hash, viewerId, kind, saved = []) {
      const route = this.route(hash);
      if (!videoId || !route) return saved;
      const fk = this._failKey(videoId, viewerId);
      const run = this._runFails(videoId, viewerId);
      const failed = this.failAgain([...saved, ...run.filter((f) => f.route === route)], route, kind);
      this.failedRoutes.set(fk, this.keepLongest([...run.filter((f) => f.route !== route), failed.at(-1)], 16));
      if (this.failedRoutes.size > 64) this.failedRoutes.delete(this.failedRoutes.keys().next().value);
      return failed;
    },
    recordTransientRoute(videoId, hash, viewerId) {
      const route = this.route(hash);
      if (!videoId || !route) return;
      const fk = this._failKey(videoId, viewerId);
      let routes = this.transientRoutes.get(fk);
      if (!routes) {
        routes = new Map();
        this.transientRoutes.set(fk, routes);
        if (this.transientRoutes.size > 64) this.transientRoutes.delete(this.transientRoutes.keys().next().value);
      }
      routes.delete(route);
      routes.set(route, nowFn() + this.TRANSIENT_MS);
      if (routes.size > 16) routes.delete(routes.keys().next().value);
    },
    isFailedRoute(videoId, hash, viewerId) { return this.failedNow(videoId, viewerId)(hash); },
    // The same for many links of one title at once: what's saved is read a single time, at the first link that needs it
    failedNow(videoId, viewerId) {
      const fk = this._failKey(videoId, viewerId);
      let saved = null;
      return (hash) => {
        const route = this.route(hash);
        if (!videoId || !route) return false;
        if (this._runFails(videoId, viewerId).some((f) => f.route === route)) return true;
        const brief = this.transientRoutes.get(fk);
        if (brief && brief.has(route)) {
          if (brief.get(route) > nowFn()) return true;
          brief.delete(route);
          if (!brief.size) this.transientRoutes.delete(fk);
        }
        saved ??= this.savedFailed(this.all(viewerId)[videoId]);
        return saved.includes(route);
      };
    },
    isTransientRoute(videoId, hash, viewerId) {
      const route = this.route(hash);
      if (!videoId || !route) return false;
      const fk = this._failKey(videoId, viewerId);
      if (this._runFails(videoId, viewerId).some((f) => f.route === route)) return false;
      if (this.savedFailed(this.all(viewerId)[videoId]).includes(route)) return false;
      const brief = this.transientRoutes.get(fk);
      return !!(brief && brief.has(route) && brief.get(route) > nowFn());
    },
    hasTransientRoute(videoId, viewerId) {
      if (!videoId) return false;
      const brief = this.transientRoutes.get(this._failKey(videoId, viewerId));
      if (!brief) return false;
      const now = nowFn();
      return [...brief.values()].some((until) => until > now);
    },
    healthyPool(list, videoId, viewerId) {
      const ok = list.filter((x) => !this.isFailedRoute(videoId, x && x.st && x.st.deepLinks && x.st.deepLinks.player, viewerId));
      return ok.length ? ok : list;
    },
    invalidateRoute(videoId, hash, viewerId, kind) {
      const route = this.route(hash);
      if (!videoId || !route) return;
      const all = this.all(viewerId);
      const m = all[videoId];
      const failed = this.recordFailedRoute(videoId, route, viewerId, kind, this.savedFails(m));
      const key = this.key(route);
      if (!m) {
        all[videoId] = { route: null, routeCleared: true, ...this.failedFields(failed), t: nowFn() };
        this._saveAll(viewerId, all);
        return;
      }
      if (m.route ? this.route(m.route) !== route && m.route !== key : (m.key && m.key !== key)) {
        all[videoId] = this.withFailed(m, failed);
        this._saveAll(viewerId, all);
        return;
      }
      all[videoId] = { ...this.withFailed(m, failed), route: null, routeCleared: true };
      this._saveAll(viewerId, all);
    },
    failedRouteOf(videoId, viewerId) {
      const now = videoId ? this._runFails(videoId, viewerId) : [];
      if (now.length) return now[now.length - 1].route;
      const saved = videoId ? this.savedFailed(this.all(viewerId)[videoId]) : [];
      return saved.length ? saved[saved.length - 1] : null;
    },
    same(m, x) {
      return !!m && !!x && ((m.key && this.key(x.st.deepLinks.player) === m.key) ||
        (m.infoHash && m.filename && x.hint.infoHash === m.infoHash && x.hint.filename === m.filename) ||
        (m.filename && x.hint.filename === m.filename && (x.addon || "") === (m.addon || "")));
    },
    remembers(videoId) { return !!(videoId && this.all()[videoId]); },
    find(items, videoId, torrents) {
      const m = videoId ? this.all()[videoId] : null;
      if (!m) return null;
      const ok = items.filter((x) => x && x.st && x.st.deepLinks && x.st.deepLinks.player &&
        !this.isFailedRoute(videoId, x.st.deepLinks.player) &&
        usableCheck(x, torrents, { allowMissingD: true }));
      return ok.find((x) => m.key && this.key(x.st.deepLinks.player) === m.key) ||
        ok.find((x) => m.infoHash && m.filename && x.hint.infoHash === m.infoHash && x.hint.filename === m.filename) ||
        ok.find((x) => m.filename && x.hint.filename === m.filename && (x.addon || "") === (m.addon || "")) || null;
    },
    track(videoId, metaId, film, item, manual) {
      const viewer = getViewer();
      this.pending = videoId && item && item.st && item.st.deepLinks ? { videoId, metaId: metaId || null, film: !!film, item, manual: !!manual, viewer, gen: this.accountGen } : null;
    },
    rememberRouteAddon(hash, addon) {
      const route = this.route(hash);
      if (!route || !addon) return;
      const k = this.key(route);
      this.routeAddons.delete(k);
      this.routeAddons.set(k, String(addon));
      if (this.routeAddons.size > 32) this.routeAddons.delete(this.routeAddons.keys().next().value);
    },
    trackResume(videoId, hash, { state, playbackId, viewer, addon: givenAddon } = {}) {
      const route = this.route(hash);
      if (!videoId || !route || !playbackId) return;
      const vid = String(videoId);
      const who = viewer || getViewer();
      const existing = this.all(who)[vid] || null;
      const sel = state && state.selected;
      const meta = sel && sel.metaRequest && sel.metaRequest.path;
      const st = sel && sel.stream ? { ...sel.stream, deepLinks: { player: route } } : { deepLinks: { player: route } };
      const rawHint = getStreamHints(st) || {};
      const routeKey = this.key(route);
      const knownAddon = givenAddon || this.routeAddons.get(routeKey) || (sel && sel.addon && sel.addon.manifest && sel.addon.manifest.name) || "";
      const matchedExisting = existing && (routeKey === existing.key || this.same(existing, { st, hint: rawHint, addon: knownAddon }));
      const hint = {
        infoHash: rawHint.infoHash || (matchedExisting && existing.infoHash) || null,
        filename: rawHint.filename || (matchedExisting && existing.filename) || null,
        bingeGroup: rawHint.bingeGroup || null,
      };
      const addon = knownAddon || (matchedExisting && existing.addon) || "";
      const multiEp = hint.filename ? checkMultiEp(hint.filename) : !!(matchedExisting && existing.multiEp);
      const gen = this.accountGen;
      const rec = {
        videoId: vid,
        metaId: (meta && meta.id) || null,
        film: !!(meta && meta.type === "movie"),
        item: { st, hint, addon, d: { multiEp } },
        manual: false,
        viewer: who,
        gen,
      };
      this.resumed.set(playbackId, rec);
      if (this.resumed.size > 16) this.resumed.delete(this.resumed.keys().next().value);
      const coreInst = !addon ? getCore() : null;
      if (!addon && coreInst && typeof coreInst.getState === "function") {
        const parts = routeKey.split("/");
        const transport = (() => { try { return decodeURIComponent(parts[3] || ""); } catch (_) { return parts[3] || ""; } })();
        if (transport) {
          Promise.resolve(coreInst.getState("ctx")).then((ctx) => {
            if (this.accountGen !== gen) return;
            const found = ctx && ctx.profile && Array.isArray(ctx.profile.addons)
              ? ctx.profile.addons.find((a) => a && a.transportUrl === transport) : null;
            const name = (found && found.manifest && found.manifest.name) || "";
            if (!name) return;
            this.rememberRouteAddon(route, name);
            if (this.resumed.get(playbackId) === rec) rec.item.addon = name;
            const all = this.all(who);
            const cur = all[vid];
            if (cur && cur.key === routeKey && !cur.addon) {
              all[vid] = { ...cur, addon: name };
              this._saveAll(who, all);
            }
          }).catch(() => null);
        }
      }
    },
    playing(ps, item, manual) {
      const sel = ps && ps.state && ps.state.selected;
      this.track(sel && sel.streamPath && sel.streamPath.id, sel && sel.metaPath && sel.metaPath.id, !!(sel && sel.metaPath && sel.metaPath.type === "movie"), item, manual);
    },
    again(item) {
      const p = this.prev;
      this.prev = null;
      if (!p) return;
      this.track(p.videoId, p.metaId, p.film, item, false);
      if (p.lent && this.pending) this.pending.lent = p.lent;
    },
    switched(item, playbackId) {
      const p = playbackId ? this.resumed.get(playbackId) : this.pending;
      if (p && item && p.gen === this.accountGen) this.pending = { ...p, item, lent: null };
    },
    // (SlowStartSpec.lean, section 6: a switch the connection asked for, not the viewer. [item] plays now, and what they
    // had chosen stays what the next episode goes by. Not known here: nothing is kept, nor blamed on the stream left)
    lend(item, playbackId) {
      const p = playbackId ? this.resumed.get(playbackId) : this.pending;
      const before = this.pending;
      this.pending = p && item && p.gen === this.accountGen ? { ...p, item, manual: false, lent: p.lent || { item: p.item } } : null;
      return this.pending && { before, now: this.pending };
    },
    // (the switch came to nothing, so [lent] never played. Unless something was told of it meanwhile)
    unlend(lent) {
      if (lent && this.pending === lent.now) this.pending = lent.before;
    },
    lentFrom(videoId) {
      const p = this.pending;
      return (p && p.lent && p.videoId === videoId && p.gen === this.accountGen && p.lent) || null;
    },
    closed(played, failed, opts) {
      const o = opts && typeof opts === "object" ? opts : null;
      let p = null;
      const fromResumed = !!(o && o.playbackId != null);
      if (fromResumed) {
        p = this.resumed.get(o.playbackId);
        this.resumed.delete(o.playbackId);
      } else {
        p = this.pending;
        this.pending = null;
        this.prev = failed && p && p.gen === this.accountGen ? p : null;
      }
      if (!p || p.gen !== this.accountGen) return null;
      const curViewer = getViewer();
      const targetViewer = p.viewer || (o && o.viewer) || curViewer;
      if (o && o.viewer && p.viewer && o.viewer !== p.viewer) return null;
      if (played && p.lent) {
        // (nothing of the stream itself is kept, but the sound picked under it is their choice: SlowStartSpec.lean, section 6)
        const lang = o && typeof o.heard === "string" ? o.heard.trim() : "";
        if (lang && !p.film && p.metaId && (!targetViewer || targetViewer === curViewer)) rememberHeard(p.metaId, lang);
        // (like: the stream they had, which the next episode goes by)
        return fromResumed ? null : { videoId: p.videoId, manual: p.manual, lent: true, like: p.lent.item && p.lent.item.st };
      }
      const all = this.all(targetViewer);
      const rawRoute = p.item && p.item.st && p.item.st.deepLinks ? p.item.st.deepLinks.player : "";
      const link = this.key(rawRoute);
      const validRoute = this.route(rawRoute);
      const isMultiEp = !!(p.item && p.item.d && p.item.d.multiEp);
      try {
        const fn = getLog();
        if (fn) fn("[vera:resume]", { step: "closed", id: String(p.videoId || "").slice(0, 60), resumed: fromResumed, played: !!played, failed: !!failed,
          transient: !!(o && o.transient), linkFailed: !!(o && o.linkFailed), multiEp: isMultiEp });
      } catch (_) { /* a diagnostic never stands in the way */ }
      if (played) {
        const fk = this._failKey(p.videoId, targetViewer);
        const others = this._runFails(p.videoId, targetViewer).filter((f) => f.route !== validRoute);
        if (others.length) this.failedRoutes.set(fk, others);
        else this.failedRoutes.delete(fk);
        const brief = this.transientRoutes.get(fk);
        if (brief && validRoute) {
          brief.delete(validRoute);
          if (!brief.size) this.transientRoutes.delete(fk);
        }
        const before = all[p.videoId];
        const otherFailed = this.savedFails(before).filter((f) => f.route !== validRoute);
        all[p.videoId] = {
          key: link,
          route: !isMultiEp ? validRoute : null,
          ...(isMultiEp ? { multiEp: true } : {}),
          infoHash: p.item.hint.infoHash || null,
          filename: p.item.hint.filename || null,
          addon: p.item.addon || "",
          ...this.failedFields(otherFailed),
          t: nowFn(),
        };
        // (what was heard, when the player says so: sound from another copy, which the file's name knows nothing of.
        // Else what the file's name says; the picker reads both the same way. BorrowAudioSpec.lean, choiceAfter)
        const heard = o && typeof o.heard === "string" ? o.heard.trim() : "";
        if ((p.manual || heard) && !p.film && p.metaId && (!targetViewer || targetViewer === curViewer)) {
          // (a stream that started by itself is nobody's choice, but the sound picked under it is: only that changes)
          if (!p.manual) rememberHeard(p.metaId, heard);
          else rememberQuickPlay(p.metaId, { infoHash: p.item.hint.infoHash, filename: p.item.hint.filename, bingeGroup: p.item.hint.bingeGroup, res: p.item.d.res, provider: p.item.d.provider, langs: heard ? [heard] : p.item.d.langs });
        }
      } else if (failed && o && o.transient) {
        if (validRoute) this.recordTransientRoute(p.videoId, validRoute, targetViewer);
        return fromResumed ? null : { videoId: p.videoId, manual: p.manual };
      } else if (failed && o && o.linkFailed && validRoute) {
        this.invalidateRoute(p.videoId, validRoute, targetViewer, o.kind);
        return fromResumed ? null : { videoId: p.videoId, manual: p.manual };
      } else if (failed) {
        const kept = all[p.videoId];
        const keptFailed = this.savedFails(kept);
        const nowFailed = validRoute ? this.recordFailedRoute(p.videoId, validRoute, targetViewer, o && o.kind, keptFailed) : keptFailed;
        if (this.same(kept, p.item)) {
          if (nowFailed.length) {
            all[p.videoId] = { route: null, routeCleared: true, ...this.failedFields(nowFailed), t: nowFn() };
          } else delete all[p.videoId];
        } else if (validRoute && !kept) {
          all[p.videoId] = { route: null, routeCleared: true, ...this.failedFields(nowFailed), t: nowFn() };
        } else if (validRoute) {
          all[p.videoId] = this.withFailed(kept, nowFailed);
        } else {
          return fromResumed ? null : { videoId: p.videoId, manual: p.manual };
        }
      } else {
        return fromResumed ? null : { videoId: p.videoId, manual: p.manual };
      }
      const newest = Object.entries(all).sort((a, b) => (b[1].t || 0) - (a[1].t || 0)).slice(0, 300);
      this._saveAll(targetViewer, Object.fromEntries(newest));
      return fromResumed ? null : { videoId: p.videoId, manual: p.manual };
    },
    resetForAccount() {
      this.accountGen++;
      this.pending = null;
      this.prev = null;
      this.resumed.clear();
      this.routeAddons.clear();
      this.failedRoutes.clear();
      this.transientRoutes.clear();
    },
  };
}

// Whether a picked stream's link answers with the video file, before it plays (HTTP/native link prober).
export function createLinkProber(deps = {}) {
  const fetchFn = typeof deps.fetch === "function" ? deps.fetch : (...args) => fetch(...args);
  const getNativeProbe = typeof deps.probeAdapter === "function"
    ? () => deps.probeAdapter
    : typeof deps.nativeProbe === "function"
      ? () => deps.nativeProbe
      : () => (typeof window !== "undefined" && window.__dxbiTv && typeof window.__dxbiTv.veraProbeStream === "function"
          ? window.__dxbiTv.veraProbeStream
          : null);
  const nowFn = deps.clock && typeof deps.clock.now === "function" ? () => deps.clock.now() : () => Date.now();
  const getLog = typeof deps.log === "function"
    ? () => deps.log
    : () => (typeof log === "function" ? log : null);
  const hasTimer = typeof deps.setTimeout === "function" || typeof setTimeout === "function";
  const setT = typeof deps.setTimeout === "function" ? deps.setTimeout : (fn, ms) => (typeof setTimeout === "function" ? setTimeout(fn, ms) : null);
  const clearT = typeof deps.clearTimeout === "function" ? deps.clearTimeout : (id) => { if (typeof clearTimeout === "function") clearTimeout(id); };
  const AbortCtl = deps.AbortController || (typeof AbortController !== "undefined" ? AbortController : null);
  const Decoder = deps.TextDecoder || (typeof TextDecoder !== "undefined" ? TextDecoder : null);

  return {
    known: new Map(),
    resolvedMap: new Map(),
    mimeMap: new Map(),
    aheadTimer: null,

    detectMime(type, start) {
      const ct = String(type || "").split(";")[0].trim().toLowerCase();
      const head = String(start || "").replace(/^[\uFEFF\s]+/, "");
      if (/mpegurl/i.test(ct) || /^#EXTM3U(?:\s|$)/.test(head)) return "application/x-mpegURL";
      if (/dash\+xml/i.test(ct) || (!/^(?:<!doctype\s+html|<html[\s>])/i.test(head) && /<(?:[\w-]+:)?MPD[\s>]/.test(head))) return "application/dash+xml";
      if (/^(?:video|audio)\//i.test(ct)) return ct;
      return "";
    },

    verdict({ status, total, type, start }, d) {
      if (status === 416) return "a short clip, not the file";
      if (!status || status >= 400) return status ? "dead (HTTP " + status + ")" : "dead (no answer)";
      if (/mpegurl|dash\+xml|vnd\.ms-sstr/i.test(type || "") || /^\s*#EXTM3U/.test(start || "") || /<(?:[\w-]+:)?MPD[\s>]/.test(start || "")) return "";
      if (/^(?:text\/|application\/(?:json|xml|xhtml\+xml))/i.test(type || "") || /^[\uFEFF\s]*(?:<!doctype\s+html|<html[\s>]|<!doctype\b)/i.test(start || "")) return "a page, not a video";
      const clipFloor = d && d.size > 0 ? Math.min(20 * 2 ** 20, d.size / 2) : 2 * 2 ** 20;
      if (total > 0 && total < clipFloor) return "a short clip, not the file";
      return "";
    },
    async check(item, meta) {
      const url = item && item.st && item.st.url;
      if (typeof url !== "string" || !/^https?:\/\//i.test(url) || /^https?:\/\/(?:127\.0\.0\.1|localhost)[:/]/i.test(url)) return "";
      const bh = item.st.behaviorHints;
      if (bh && bh.proxyHeaders && bh.proxyHeaders.request && Object.keys(bh.proxyHeaders.request).length) return "";
      const nativeProbe = getNativeProbe();
      if (nativeProbe) {
        try {
          const res = await nativeProbe(url, {}, 5500);
          if (res && typeof res === "object") {
            const hasRaw = typeof res.status === "number" && res.status > 0;
            const reason = typeof res.reason === "string" ? res.reason : "";
            if (!hasRaw && res.queued) { if (meta) meta.keep = false; return ""; }
            if (!hasRaw && reason === "timeout") return "";
            if (hasRaw || reason) {
              const why = hasRaw
                ? this.verdict({ status: res.status, total: Number(res.total) || 0, type: res.type || "", start: res.start || "" }, item.d)
                : reason;
              if (!why && typeof res.resolvedUrl === "string" && res.resolvedUrl) {
                this.rememberResolved(url, res.resolvedUrl);
              }
              if (!why && hasRaw) {
                this.rememberMime(url, this.detectMime(res.type, res.start));
              }
              return why;
            }
          }
        } catch (_) {}
      }
      const ctl = AbortCtl ? new AbortCtl() : { signal: { aborted: false }, abort() { this.signal.aborted = true; } };
      const timer = setT(() => ctl.abort(), 6000);
      try {
        const r = await fetchFn(url, { signal: ctl.signal });
        const range = /\/(\d+)\s*$/.exec(r.headers.get("content-range") || "");
        const total = range ? Number(range[1]) : r.status === 200 ? Number(r.headers.get("content-length")) || 0 : 0;
        const type = r.headers.get("content-type") || "";
        let start = "";
        if (r.status < 400 && r.body && (/^(?:text\/|application\/(?:json|xml|xhtml\+xml))/i.test(type) || (total > 0 && total < 20 * 2 ** 20))) {
          const reader = r.body.getReader();
          const bytes = new Uint8Array(4096);
          let got = 0;
          while (got < 4096) {
            const { done, value } = await reader.read();
            if (done) break;
            const part = value.subarray(0, 4096 - got);
            bytes.set(part, got);
            got += part.length;
          }
          start = Decoder ? new Decoder().decode(bytes.subarray(0, got)) : "";
        }
        const why = this.verdict({ status: r.status, total, type, start }, item.d);
        if (!why && r.status >= 200 && r.status < 400) {
          this.rememberMime(url, this.detectMime(type, start));
        }
        return why;
      } catch (_) {
        if (ctl.signal.aborted) return "";
        return (await this.reached(url)) ? "" : "dead (no answer)";
      } finally {
        clearT(timer);
        ctl.abort();
      }
    },
    rememberResolved(url, resolvedUrl) {
      if (typeof url !== "string" || typeof resolvedUrl !== "string" || !url || !resolvedUrl) return;
      const now = nowFn();
      for (const [u, entry] of this.resolvedMap) {
        if (now - entry.at >= 60000) this.resolvedMap.delete(u);
      }
      this.resolvedMap.delete(url);
      this.resolvedMap.set(url, { at: now, url: resolvedUrl });
      if (this.resolvedMap.size > 200) this.resolvedMap.delete(this.resolvedMap.keys().next().value);
    },
    resolved(url) {
      if (typeof url !== "string" || !url) return "";
      const entry = this.resolvedMap.get(url);
      if (!entry) return "";
      if (nowFn() - entry.at >= 60000) { this.resolvedMap.delete(url); return ""; }
      return entry.url || "";
    },
    rememberMime(url, mime) {
      if (typeof url !== "string" || typeof mime !== "string" || !url || !mime) return;
      const now = nowFn();
      for (const [u, entry] of this.mimeMap) {
        if (now - entry.at >= 60000) this.mimeMap.delete(u);
      }
      this.mimeMap.delete(url);
      this.mimeMap.set(url, { at: now, mime });
      if (this.mimeMap.size > 200) this.mimeMap.delete(this.mimeMap.keys().next().value);
    },
    mime(url) {
      if (typeof url !== "string" || !url) return "";
      const entry = this.mimeMap.get(url);
      if (!entry) return "";
      if (nowFn() - entry.at >= 60000) { this.mimeMap.delete(url); return ""; }
      return entry.mime || "";
    },
    _startProbe(target) {
      const url = target && target.st && target.st.url;
      if (typeof url !== "string") return Promise.resolve("");
      const now = nowFn();
      for (const [u, k] of this.known) if (now - k.at >= 60000) this.known.delete(u);
      const existing = this.known.get(url);
      if (existing) return existing.answer;
      const meta = { keep: true };
      const answer = this.check(target, meta)
        .then((why) => {
          if ((!meta.keep || (typeof why === "string" && /^dead \((?:HTTP (?:429|5\d\d)|no answer)\)/.test(why))) && this.known.get(url)?.answer === answer) {
            this.known.delete(url);
          }
          return why;
        })
        .catch(() => "");
      this.known.set(url, { at: now, answer });
      if (this.known.size > 200) this.known.delete(this.known.keys().next().value);
      return answer;
    },
    prime(item) {
      return this._startProbe(item);
    },
    ahead(item, delayMs = 250, fallback = null) {
      if (this.aheadTimer) clearT(this.aheadTimer);
      this.aheadTimer = null;
      const run = () => {
        const first = this._startProbe(item);
        if (first && fallback && fallback !== item) {
          first.then((why) => {
            if (typeof why === "string" && /^(?:dead \(HTTP [45]\d\d\)|dead \(no answer\)|a page|a short clip)/.test(why)) this._startProbe(fallback);
          }).catch(() => {});
        }
      };
      if (!(delayMs > 0) || !hasTimer) {
        run();
        return;
      }
      this.aheadTimer = setT(run, delayMs);
    },
    checkKnown(item) {
      const url = item && item.st && item.st.url;
      const k = typeof url === "string" ? this.known.get(url) : null;
      return k && nowFn() - k.at < 60000 ? k.answer : this._startProbe(item);
    },
    async reached(url) {
      const ctl = AbortCtl ? new AbortCtl() : { signal: { aborted: false }, abort() { this.signal.aborted = true; } };
      const timer = setT(() => ctl.abort(), 6000);
      try {
        await fetchFn(url, { mode: "no-cors", signal: ctl.signal });
        return true;
      } catch (_) {
        return ctl.signal.aborted;
      } finally {
        clearT(timer);
        ctl.abort();
      }
    },
    async first(items, bad, live, budgetMs, accel = null, info = null) {
      const baseEnd = budgetMs > 0 ? nowFn() + budgetMs : Infinity;
      const getEnd = () => {
        const accelEnd = accel && accel.onDemand && accel.deadlineAt > 0 ? accel.deadlineAt - 800 : Infinity;
        return Math.min(baseEnd, accelEnd);
      };
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const left = getEnd() - nowFn();
        if (left <= 0) return item;
        const nextItem = i + 1 < items.length ? items[i + 1] : null;
        let timer = null;
        let hedgeTimer = null;
        let unlisten = null;
        const checkPromise = this.checkKnown(item);
        if (nextItem && left > 600) {
          hedgeTimer = setT(() => {
            if (!live || live()) this._startProbe(nextItem);
          }, 600);
        }
        let why;
        try {
          why = getEnd() === Infinity && !(accel && typeof accel.listen === "function")
            ? await checkPromise
            : await Promise.race([
                checkPromise,
                new Promise((r) => {
                  const arm = () => {
                    if (timer) clearT(timer);
                    const rem = getEnd() - nowFn();
                    if (rem <= 0) { r(null); return; }
                    if (rem < Infinity) timer = setT(() => r(null), rem);
                  };
                  arm();
                  if (accel && typeof accel.listen === "function") unlisten = accel.listen(arm);
                }),
              ]);
        } finally {
          if (unlisten) unlisten();
          if (timer) clearT(timer);
          if (hedgeTimer) clearT(hedgeTimer);
        }
        if (live && !live()) return null;
        if (why === null) return item;
        if (!why) return item;
        if (info && typeof why === "string" && /^dead \((?:HTTP (?:429|5\d\d)|no answer)\)/.test(why)) info.transient = true;
        bad.add(item);
        const fn = getLog();
        if (fn) fn("stream skipped, its link gives " + why + ":", (item.st.behaviorHints && item.st.behaviorHints.filename) || item.st.name || "");
      }
      return null;
    },
    clear() {
      if (this.aheadTimer) clearT(this.aheadTimer);
      this.aheadTimer = null;
      this.known.clear();
      this.resolvedMap.clear();
      this.mimeMap.clear();
    },
  };
}

// A2: prepared switches before frame 1 (PreparedSwitchSpec.lean).
// Reuses veraLink's 60 s caches; probes sequentially (no 600 ms hedge) with hard caps of 3 per offer / 6 per playback.
export const PREPARED_SWITCH_MS = 60000;
export const MAX_SWITCH_PROBES_PER_OFFER = 3;
export const MAX_SWITCH_PROBES_PER_PLAYBACK = 6;

export function veraUrlHost(url) {
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return "";
  try {
    return new URL(url).hostname.toLowerCase();
  } catch (_) {
    const m = /^https?:\/\/([^/:?#]+)/i.exec(url);
    return m ? m[1].toLowerCase() : "";
  }
}

export function veraSourceKey(item, resolvedUrl = "") {
  const finalHost = veraUrlHost(resolvedUrl);
  const initHost = veraUrlHost(item && item.st && item.st.url);
  const addon = String((item && item.addon) || "").trim().toLowerCase();
  return { finalHost, initHost, host: finalHost || initHost, addon };
}

/**
 * 1: different resolved CDN host (Tier 1)
 * 2: different initial host (Tier 2)
 * 3: same proxy host, different addon (Tier 3, only when allowSameProxy is true — zero-bytes case)
 * 0: not an alternate source
 */
export function veraCompareSource(curItem, curResolved, candItem, candResolved, allowSameProxy = false) {
  const cur = veraSourceKey(curItem, curResolved);
  const cand = veraSourceKey(candItem, candResolved);
  if (cand.finalHost && cur.finalHost && cand.finalHost !== cur.finalHost) return 1;
  if (cand.finalHost && cur.host && cand.finalHost !== cur.host && !cur.finalHost) return 1;
  if (cur.initHost && cand.initHost && cur.initHost !== cand.initHost) return 2;
  if (cur.host && cand.host && cur.host !== cand.host) return 2;
  if (allowSameProxy && cur.addon && cand.addon && cur.addon !== cand.addon) return 3;
  return 0;
}

/**
 * Ranks alternate-source candidates for "Try another source":
 *   1. E2 same-file mirror on another host first
 *   2. Tier 1 > Tier 2 > Tier 3
 *   3. Same bitrate band (±25%) ahead of large bitrate jumps
 *   4. Picker order
 */
export function rankSourceCandidates(
  items,
  currentItem,
  {
    tried = [],
    resolvedOf = () => "",
    mirrorKeyOf = () => "",
    allowSameProxy = false,
    orderFn = (list) => list,
  } = {},
) {
  if (!currentItem || !Array.isArray(items) || !items.length) return [];
  const key = (link) => String(link || "").split("?")[0];
  const norm = (link) => (String(link || "").startsWith("#") ? String(link || "") : `#${link}`);
  const curLink = currentItem.st && currentItem.st.deepLinks && currentItem.st.deepLinks.player;
  const curKey = curLink ? key(norm(curLink)) : "";
  const seen = new Set((Array.isArray(tried) ? tried : []).map((l) => key(norm(l))));
  if (curKey) seen.add(curKey);
  const curUrl = (currentItem.st && currentItem.st.url) || "";
  const curResolved = resolvedOf(curUrl) || "";
  const curRes = (currentItem.d && currentItem.d.res) || 0;
  const curRate = (currentItem.d && currentItem.d.rate) || 0;
  const curMirror = mirrorKeyOf(currentItem) || "";

  const ordered = orderFn(items.slice());
  const ranked = [];
  for (let idx = 0; idx < ordered.length; idx++) {
    const x = ordered[idx];
    if (!x || x === currentItem || !x.st || !x.st.deepLinks || !x.st.deepLinks.player) continue;
    if (x.d && x.d.offTitle) continue;
    const xKey = key(norm(x.st.deepLinks.player));
    if (!xKey || seen.has(xKey)) continue;
    const sameMirror = !!(curMirror && mirrorKeyOf(x) === curMirror);
    const xRes = (x.d && x.d.res) || 0;
    if (!sameMirror && curRes > 0 && xRes !== curRes) continue;
    const xResolved = resolvedOf(x.st.url || "") || "";
    const tier = veraCompareSource(currentItem, curResolved, x, xResolved, allowSameProxy);
    if (!tier) continue;
    const xRate = (x.d && x.d.rate) || 0;
    const nearRate = curRate > 0 && xRate > 0 && xRate >= curRate * 0.75 && xRate <= curRate * 1.25;
    ranked.push({ item: x, sameMirror, tier, nearRate, idx, resolvedUrl: xResolved });
  }
  ranked.sort((a, b) =>
    (b.sameMirror ? 1 : 0) - (a.sameMirror ? 1 : 0) ||
    a.tier - b.tier ||
    (b.nearRate ? 1 : 0) - (a.nearRate ? 1 : 0) ||
    a.idx - b.idx,
  );
  return ranked.map((r) => r.item);
}

/** PreparedSwitchSpec.lean `usable`: 60 s TTL, same playbackId, viewer, adultOn, and ownership. */
export function preparedSwitchUsable(entry, now) {
  return !!entry && !!now && !!entry.playbackId &&
    entry.playbackId === now.playbackId &&
    entry.viewer === now.viewer &&
    entry.adultOn === now.adultOn &&
    now.own === true &&
    now.clock < entry.at + PREPARED_SWITCH_MS;
}

/**
 * Sequentially probes up to 3 candidates (and at most 6 total per playback) without hedging.
 * Calls checkAllowed(item) before probing AND after await; reuses <60 s prober.known hits without counting a new probe.
 */
export async function prepareSwitchCandidate({
  candidates,
  prober,
  checkAllowed = () => "allow",
  now = () => Date.now(),
  maxOfferProbes = MAX_SWITCH_PROBES_PER_OFFER,
  maxPlaybackProbes = MAX_SWITCH_PROBES_PER_PLAYBACK,
  playbackProbesUsed = 0,
  budgetMs = 8000,
  perProbeMs = 5500,
  isCurrent = () => true,
  hostAllowed = () => true,
  setTimeoutFn = (fn, ms) => (typeof setTimeout === "function" ? setTimeout(fn, ms) : null),
  clearTimeoutFn = (id) => { if (typeof clearTimeout === "function") clearTimeout(id); },
} = {}) {
  const list = Array.isArray(candidates) ? candidates : [];
  const deadline = budgetMs > 0 ? now() + budgetMs : Infinity;
  let probesUsed = 0;
  for (let i = 0; i < list.length; i++) {
    if (!isCurrent()) return { picked: null, resolvedUrl: "", probesUsed, cached: false, aborted: true };
    const item = list[i];
    if (!item || !item.st || !item.st.deepLinks || !item.st.deepLinks.player) continue;
    if (checkAllowed(item) !== "allow") continue;
    const url = item.st.url || "";
    const k = prober && prober.known && url ? prober.known.get(url) : null;
    const hasFreshCache = !!(k && now() - k.at < PREPARED_SWITCH_MS);
    if (!hasFreshCache) {
      if (probesUsed >= maxOfferProbes || playbackProbesUsed + probesUsed >= maxPlaybackProbes) break;
      if (now() >= deadline) break;
      if (!hostAllowed(item)) continue;
      probesUsed++;
    }
    const rem = Math.max(0, Math.min(perProbeMs, deadline - now()));
    if (!hasFreshCache && rem <= 0) break;
    let timer = null;
    let why;
    try {
      const p = hasFreshCache ? k.answer : prober.prime(item);
      why = rem < Infinity
        ? await Promise.race([
            p,
            new Promise((r) => { timer = setTimeoutFn(() => r("timeout"), rem); }),
          ])
        : await p;
    } catch (_) {
      why = "dead (no answer)";
    } finally {
      if (timer != null) clearTimeoutFn(timer);
    }
    if (!isCurrent()) return { picked: null, resolvedUrl: "", probesUsed, cached: false, aborted: true };
    if (why === "") {
      if (checkAllowed(item) !== "allow") continue;
      const resolvedUrl = prober && typeof prober.resolved === "function" ? (prober.resolved(url) || "") : "";
      return { picked: item, resolvedUrl, probesUsed, cached: hasFreshCache, aborted: false, at: now() };
    }
  }
  return { picked: null, resolvedUrl: "", probesUsed, cached: false, aborted: false };
}
