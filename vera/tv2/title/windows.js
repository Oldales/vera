// Vera TV2 Title — Modal windows (Streams, More, Reviews, Credits, Share, Hide, Cast, Episode/Like menus, Avatar menu).
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
(function () {
  "use strict";
  if (typeof VERA_TV2 === "undefined" || !VERA_TV2) return;
  const parts = (VERA_TV2._parts = VERA_TV2._parts || {});

  parts.createTitleWindows = function createTitleWindows(ctx) {
    const { T, esc, DASH, say, conf, coreApi, viewer, go, epLabel, markup } = ctx;
    const { ICON, row, btns, moreHtml, episodeHoldItems } = markup;

    return {
      window(anchor, inner, className = "", kind = "anchored") {
        return T.openModal({
          kind, anchorEl: anchor, html: inner, className: `vt-win ${className}`.trim(),
          onMount: (sheet, en) => {
            sheet.addEventListener("click", (e) => {
              const b = e.target && e.target.closest && e.target.closest("[data-act]");
              if (b) this.act(b.dataset.act, b, en);
            });
          },
        });
      },

      act(name, el, entry) {
        const m = this.model;
        const more = this.elFor("top", 5) || (entry && entry.anchorEl);
        if (name === "close") { if (entry) entry.close(true); return true; }
        if (name.startsWith("nav-") && name !== "nav-addons" && name !== "nav-settings") return this.navMenuAct(name, entry);
        if (name === "nav-addons") { T.closeAllModals(); go("/addons"); return true; }
        if (name === "nav-settings") { T.closeAllModals(); go("/settings"); return true; }
        if (name === "signout-yes") { T.closeAllModals(); this.logout(); return true; }
        if (name === "reviews") { if (entry) entry.close(false); return this.reviewsWindow(more); }
        if (name === "credits") { if (entry) entry.close(false); return this.creditsWindow(more); }
        if (name === "share") { if (entry) entry.close(false); return this.shareWindow(more); }
        if (name === "hide") { if (entry) entry.close(false); return this.hideWindow(more); }
        if (name === "kids") return this.toggleKids(entry);
        if (name === "hide-yes") {
          T.closeAllModals();
          if (typeof restrict !== "undefined" && restrict && !restrict.isHidden(m.type, m.id)) restrict.toggleHidden({ type: m.type, id: m.id, name: m.name, poster: m.poster || "" });
          const who = viewer();
          T.toast(`${m.name} is hidden${who && who.name ? ` for ${who.name}` : ""}`);
          if (typeof window !== "undefined" && window.__dxbiTv?.goBack) window.__dxbiTv.goBack();
          else if (typeof history !== "undefined") history.back();
          return true;
        }
        if (name === "ep-watched" || name === "ep-streams") {
          const v = this.heldEpisode;
          const anchor = entry && entry.anchorEl;
          if (entry) entry.close(name === "ep-watched");
          return name === "ep-watched" ? this.markEpisode(v, !m.epWatched(v)) : this.streamsWindow(v, anchor);
        }
        if (name === "browse-person") {
          const p = this.heldPerson;
          T.closeAllModals();
          return this.openBrowse({ from: "Person", kind: "person", person: { id: p && p.id, name: p && p.name }, name: p && p.name });
        }
        if (name === "like-list" || name === "like-watched" || name === "like-hide" || name === "like-open") return this.likeAct(name, entry);
        if (name === "stream" && this.streamPick) return this.streamPick(Number(el && el.dataset.i));
        return false;
      },

      navMenuAct(name, entry) {
        const anchor = (entry && entry.anchorEl) || (typeof document !== "undefined" ? document.activeElement : null);
        const extras = T.get("extras");
        const ex = (fn) => (extras && typeof extras[fn] === "function" ? extras[fn] : null);
        T.closeAllModals();
        if (name === "nav-party") {
          if (ex("openWatchParty")) { extras.openWatchParty(anchor); return true; }
          const b = typeof document !== "undefined" && typeof document.querySelector === "function" ? document.querySelector(".dxp-nav-btn") : null;
          if (b && typeof b.click === "function") b.click();
          else if (typeof watchParty !== "undefined" && watchParty && typeof watchParty.open === "function") watchParty.open();
          return true;
        }
        if (name === "nav-stats") {
          if (ex("openStats")) { extras.openStats(anchor); return true; }
          if (typeof statsPanel !== "undefined" && statsPanel && typeof statsPanel.open === "function") statsPanel.open();
          return true;
        }
        if (name === "nav-share") {
          if (ex("openShareSetup")) { extras.openShareSetup(anchor); return true; }
          T.toast("Share your setup isn't available on this screen yet");
          return true;
        }
        if (name === "nav-updates") {
          const api = typeof window !== "undefined" ? window.StremioEnhancedAPI : null;
          if (extras && typeof extras.openCheckUpdates === "function") extras.openCheckUpdates(anchor);
          else if (api && typeof api.veraCheckUpdates === "function") api.veraCheckUpdates();
          return true;
        }
        if (name === "nav-report") {
          if (ex("openReport")) { extras.openReport(anchor); return true; }
          if (typeof report !== "undefined" && report && typeof report.open === "function") report.open();
          return true;
        }
        if (name === "nav-signout") {
          if (extras && typeof extras.openSignOutConfirm === "function") extras.openSignOutConfirm(anchor, () => this.logout());
          else this.window(anchor, `<h2>Sign out?</h2><p>You'll need to sign in to Stremio again on this TV.</p>${btns([["Cancel", "close", true], ["Sign out", "signout-yes"]])}`, "vt-confirm", "pop");
          return true;
        }
        return false;
      },

      logout() {
        const { dispatch } = coreApi();
        if (dispatch) Promise.resolve(dispatch({ action: "Ctx", args: { action: "Logout" } })).catch((err) => say("title: sign out", err));
        return true;
      },

      moreMenu(anchor) {
        this.window(anchor, moreHtml(this.model), "vt-more", "pop");
        return true;
      },

      toggleKids(entry) {
        const m = this.model;
        if (typeof restrict === "undefined" || !restrict || typeof restrict.toggleAllowed !== "function") { T.toast("Kids profiles aren't set up"); return true; }
        if (typeof restrict.kidsAge === "function" && restrict.kidsAge()) { T.toast("A kids profile can't change this"); return true; }
        const on = restrict.toggleAllowed(m.type, m.id);
        T.toast(on ? `Kids profiles can watch ${m.name}` : `${m.name} follows the kids rating again`);
        if (entry && typeof entry.update === "function") entry.update(moreHtml(m), '[data-act="kids"]');
        return true;
      },

      reviewsWindow(anchor) {
        const m = this.model;
        const head = `<h2>Reviews</h2><p>${esc(m.name)}</p>`;
        if (conf().reviews === false || typeof reviews === "undefined" || !reviews || typeof reviews.load !== "function") {
          this.window(anchor, head + "<p>Reviews are off in Vera settings.</p>" + btns([["Back", "close", true]]), "vt-reviews");
          return true;
        }
        const entry = this.window(anchor, head + "<p>Gathering reviews…</p>" + btns([["Back", "close", true]]), "vt-reviews");
        const t = { type: m.type, id: m.id, key: `${m.type}:${m.id}` };
        (async () => {
          const data = await reviews.load(t).catch(() => null);
          const [wiki, tmdb] = await Promise.all([
            data && data.article && reviews.wikipedia ? reviews.wikipedia(data.article).catch(() => null) : null,
            data && (typeof apiKey === "function" ? apiKey("tmdbKey") : (conf().tmdbKey || "").trim()) && (data.ids.imdb || data.ids.tmdb) && reviews.tmdb ? reviews.tmdb(data.ids).catch(() => null) : null,
          ]);
          const out = [head];
          const scores = [...((data && data.scores) || [])]; // (a copy: the answer is the cached one)
          if (m.ratings.imdb !== DASH) scores.unshift({ name: "IMDb", value: `${m.ratings.imdb} / 10` });
          if (scores.length) out.push(`<div class="vt-facts-list">${scores.map((s) => `<div tabindex="0"><span>${esc(s.name || s.source)}</span><b>${esc(s.value)}</b></div>`).join("")}</div>`);
          if (wiki && wiki.text && wiki.text.length) out.push(`<p class="vt-quote" tabindex="0">${esc(String(wiki.text[0]).slice(0, 420))}</p>`);
          for (const r of ((tmdb && tmdb.reviews) || []).slice(0, 3)) {
            out.push(`<p class="vt-quote" tabindex="0"><b>${esc(r.author)}${r.rating != null ? ` · ${esc(r.rating)}/10` : ""}</b><br>“${esc(r.text.length > 320 ? r.text.slice(0, 318) + "…" : r.text)}”</p>`);
          }
          if (out.length === 1) out.push("<p>No reviews found for this title yet.</p>");
          out.push(btns([["Back", "close", true]]));
          entry.update(out.join(""), "[data-autofocus]");
        })().catch(() => entry.update(head + "<p>Reviews couldn't be loaded.</p>" + btns([["Back", "close", true]]), "[data-autofocus]"));
        return true;
      },

      creditsWindow(anchor) {
        const m = this.model;
        const line = (k, v) => (v ? `<div tabindex="0"><span>${esc(k)}</span><b>${esc(v)}</b></div>` : "");
        const people = m.people.filter((p) => p.role && !/^(Director|Creator)$/.test(p.role)).slice(0, 8);
        const inner = `<h2>Info &amp; Credits</h2><p>${esc([m.name, m.year, m.length].filter(Boolean).join(" · "))}</p>
          <div class="vt-facts-list">${line(m.credit.label, m.credit.names.join(", "))}${line("Genres", m.genres.join(", "))}${line("Rated", m.cert)}
          ${line(m.series ? "Network" : "Production", m.brands.map((b) => b.name).join(", "))}
          ${people.map((p) => line(p.name, p.role)).join("")}</div>${btns([["Back", "close", true]])}`;
        this.window(anchor, inner, "vt-credits");
        return true;
      },

      shareLink() {
        return `https://web.stremio.com/#/detail/${encodeURIComponent(this.type)}/${encodeURIComponent(this.id)}`;
      },

      shareWindow(anchor) {
        const m = this.model;
        const inner = `<h2>Share</h2><p>${esc(m.name)}${m.year ? ` · ${esc(m.year)}` : ""}</p><div class="vt-link" tabindex="0">${esc(this.shareLink())}</div>
          <p>Open this link on a phone or computer to find the title in Stremio.</p>${btns([["Done", "close", true]])}`;
        this.window(anchor, inner, "vt-share");
        return true;
      },

      hideWindow(anchor) {
        const m = this.model;
        const who = viewer();
        this.window(anchor, `<h2>Hide ${esc(m.name)}?</h2><p>This hides the title for ${esc((who && who.name) || "this profile")}.</p>${btns([["Cancel", "close", true], ["Hide", "hide-yes"]])}`, "vt-hide");
        return true;
      },

      castWindow(p, anchor) {
        if (!p) return false;
        const m = this.model;
        this.heldPerson = p;
        const head = `<h2>${esc(p.name)}</h2><p>${esc(p.role ? `${p.role} in ${m.name}` : m.name)}</p>`;
        const foot = btns([["Browse their titles", "browse-person", true], ["Back", "close"]]);
        const entry = this.window(anchor, head + foot, "vt-castinfo");
        if (typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.personInfo === "function" && (typeof apiKey === "function" ? apiKey("tmdbKey") : (conf().tmdbKey || "").trim())) {
          veraSearch.personInfo(p.id, p.name).then((d) => {
            if (!d || this.heldPerson !== p || (!T.adultOn() && veraAdultTitleMarked(d))) return;
            const facts = [d.department, d.birthday ? `Born ${d.birthday}` : "", d.place].filter(Boolean).join(" · ");
            entry.update(head + (facts ? `<p>${esc(facts)}</p>` : "") + (d.bio ? `<p class="vt-bio" tabindex="0">${esc(d.bio.length > 520 ? d.bio.slice(0, 518) + "…" : d.bio)}</p>` : "") + foot, "[data-autofocus]");
          }).catch(() => {});
        }
        return true;
      },

      episodeMenu(v, anchor) {
        if (!v) return false;
        this.heldEpisode = v;
        const items = episodeHoldItems(this.model, v);
        const inner = `<h2>${esc(epLabel(v) || "Episode")}</h2><p>${esc(v.title || v.name || "")}</p>${items.map(([act, label, icon, sub]) =>
          row(act, `${esc(label)}${sub ? `<small>${esc(sub)}</small>` : ""}`, "", "", icon)).join("")}`;
        this.window(anchor, inner, "vt-hold");
        return true;
      },

      likeMenu(x, anchor) {
        if (!x) return false;
        this.heldLike = x;
        const inner = `<h2>${esc(x.name)}</h2><p>${esc([x.year, x.type === "series" ? "Series" : "Film"].filter(Boolean).join(" · "))}</p>
          ${row("like-watched", "Mark as watched", "", "", ICON.check)}${row("like-list", "Add to My List", "", "", ICON.plus)}
          ${row("like-hide", "Not interested<small>Hides this title for this profile</small>", "", "", ICON.eye)}${row("like-open", "Details", "", "", ICON.info)}`;
        this.window(anchor, inner, "vt-hold");
        return true;
      },

      async likeAct(name, entry) {
        const x = this.heldLike;
        if (entry) entry.close(true);
        if (!x) return false;
        if (name === "like-open") return this.openTitle(x);
        const who = viewer();
        if (name === "like-hide") {
          if (typeof restrict !== "undefined" && restrict && !restrict.isHidden(x.type, x.id)) restrict.toggleHidden({ type: x.type, id: x.id, name: x.name, poster: x.poster || "" });
          const wasCol = this.ui.row === "col";
          const prevRows = this.rows();
          const prevIdx = prevRows.findIndex((r) => r.id === this.ui.row);
          if (this.extra.more) {
            const nextCol = this.extra.more.collection && Array.isArray(this.extra.more.collection.items)
              ? (() => {
                const kept = this.extra.more.collection.items.filter((y) => y.id !== x.id);
                return kept.length >= 2 ? { ...this.extra.more.collection, items: kept } : null;
              })()
              : null;
            this.extra.more = { ...this.extra.more, collection: nextCol, like: (this.extra.more.like || []).filter((y) => y.id !== x.id) };
            if (wasCol && !nextCol) {
              const nextLike = (this.extra.more.like || []).length;
              if (nextLike) {
                this.ui.row = "mlt";
                this.ui.col = 0;
              } else if (prevIdx > 0 && prevRows[prevIdx - 1]) {
                this.ui.row = prevRows[prevIdx - 1].id;
                this.ui.col = 0;
              }
            }
          }
          this.rebuild();
          T.toast(`${x.name} is hidden`);
          return true;
        }
        if (typeof veraSearch === "undefined" || !veraSearch) return false;
        try {
          if (name === "like-list") {
            const r = await veraSearch.list({ id: x.id, type: x.type, name: x.name, poster: x.poster || null, posterShape: "poster" }, true, who ? who.id : null);
            T.toast(r && r.ok === false ? "My List couldn't be changed. Try again." : `${x.name} is in My List`);
          } else {
            const r = await veraSearch.watched({ id: x.id, type: x.type }, true, who ? who.id : null);
            T.toast(r && r.direct ? `${x.name} marked as watched` : `Open ${x.name} to mark it watched`);
          }
        } catch (_) { T.toast("That didn't work. Try again."); }
        return true;
      },

      streamsWindow(video, anchor) {
        const m = this.model;
        if (!m) return false;
        if (m.series && !video) { T.toast("Pick an episode first"); return true; }
        const videoId = video ? video.id : m.id;
        const title = `${m.name}${video ? ` · ${epLabel(video)}` : ""}`;
        const head = `<h2>Streams</h2><p>${esc(title)}</p>`;
        const entry = this.window(anchor, `${head}<p class="vt-wait-line">Finding streams…</p>${btns([["Back", "close", true]])}`, "vt-streams");
        const token = this.token;
        const open = () => token === this.token && entry.backdrop && entry.backdrop.isConnected;
        const started = Date.now();
        let shown = "";
        let items = [], state = null, options = null;
        this.streamPick = (i) => {
          const item = items[i];
          if (!item || !item.st || !item.st.deepLinks) return false;
          // (P0-A: a picked row is checked against its title now, as the phone's Play is; a failed check never plays)
          const adult = typeof veraItemAdultVerdict === "function" ? veraItemAdultVerdict(item, veraReadyMeta(state), { videoId: state?.selected?.streamPath?.id }) : "unavailable";
          if (adult !== "allow") { T.toast(typeof veraAdultDenial === "function" ? veraAdultDenial(adult).message : "Couldn't check that title. Try again."); return true; }
          if (typeof veraTvList !== "undefined" && veraTvList) veraTvList.take(state, items, options);
          if (typeof quickPlay !== "undefined" && quickPlay) { quickPlay.from = location.hash; quickPlay.spares = []; }
          T.closeAllModals();
          go(item.st.deepLinks.player);
          return true;
        };
        this.selectVideo(videoId);
        const poll = async () => {
          if (!open()) return;
          const origin = typeof veraStreamCheckOrigin === "function" ? veraStreamCheckOrigin() : undefined;
          const s = await this.read();
          if (!open()) return;
          let loading = true;
          if (s && s.selected && s.selected.streamPath && s.selected.streamPath.id === videoId) {
            if (typeof veraStreamPicker !== "undefined" && veraStreamPicker) {
              const idToWarm = (s.selected.metaPath && s.selected.metaPath.id) || m.id || "";
              const warms = [];
              if (typeof veraStreamPicker.warmTitleIdentityIfNeeded === "function") {
                warms.push(veraStreamPicker.warmTitleIdentityIfNeeded({ state: s, type: m.series ? "series" : "movie", metaId: idToWarm }));
              }
              if (!m.series && typeof veraStreamPicker.warmFilmYearIfNeeded === "function") {
                warms.push(veraStreamPicker.warmFilmYearIfNeeded({ state: s, type: "movie", metaId: idToWarm }));
              }
              if (warms.length) {
                await Promise.all(warms);
                if (!open()) return;
              }
            }
            const built = typeof veraTvList !== "undefined" && veraTvList ? veraTvList.build(s, origin) || [] : [];
            const opts = typeof veraTvList !== "undefined" && veraTvList ? await veraTvList.options(s).catch(() => ({})) : {};
            if (!open()) return;
            const sel = typeof veraStreamPicker !== "undefined" && veraStreamPicker
              ? veraStreamPicker.selectStreams({ items: built, videoId, isMovie: !m.series, options: opts, hints: { useLastStream: false } })
              : null;
            const ordered = sel ? sel.ordered : (typeof veraPick !== "undefined" && veraPick ? veraPick.order(built, opts) : built);
            const best = sel ? sel.item : ((typeof veraPick !== "undefined" && veraPick && ordered.length ? veraPick.choose(built, null, opts) : null) || {}).item;
            items = best ? [best, ...ordered.filter((x) => x !== best)] : ordered;
            state = s;
            options = opts;
            loading = (Array.isArray(s.streams) ? s.streams : []).some((g) => g && g.content && g.content.type === "Loading");
            {
              const signals = items.map((x) => ({
                source: (x && x.d && x.d.source) || "Other",
                clip: !!(x && x.d && x.d.clip),
                pending: !!(x && x.d && x.d.pending),
              }));
              const nextState = typeof classifyStreamState === "function"
                ? classifyStreamState(signals, !loading)
                : "pending";
              // (a series: what one episode has says it's out, and another without streams doesn't take that back)
              if (m.series ? nextState === "hasUsable" && this.extra.streamState !== nextState : this.extra.streamState !== nextState) {
                this.extra.streamState = nextState;
                this.scheduleRebuild();
              }
            }
          }
          const label = (x) => (typeof quickPlay !== "undefined" && quickPlay && typeof quickPlay.label === "function" ? quickPlay.label(x.d || {}) : "") || String(x.st.name || "Stream").split("\n")[0];
          const file = (x) => (x.st.behaviorHints && x.st.behaviorHints.filename) || String(x.st.description || x.st.title || "").split("\n").map((l) => l.trim()).find(Boolean) || "";
          const badge = this.model && this.model.releaseBadge;
          const relNote = badge ? `<p class="vt-rel-note vt-rel-${esc(badge.tone)}">${esc(badge.detail)}</p>` : "";
          const list = items.length
            ? items.slice(0, 40).map((x, i) => row("stream", `${esc(label(x))}<small>${esc([x.addon, file(x)].filter(Boolean).join(" · "))}</small>`, i === 0 ? "Best match" : "", `data-i="${i}"${i === 0 ? " data-autofocus" : ""}`)).join("")
            : `<p class="vt-wait-line">${loading && Date.now() - started < 25000 ? "Finding streams…" : (badge ? esc(badge.detail) : "No streams from your addons for this one.")}</p>`;
          const next = `${head}${items.length ? relNote : ""}${list}${items.length && loading ? '<p class="vt-wait-line">More addons are still answering…</p>' : ""}${btns([["Back", "close", !items.length]])}`;
          if (next !== shown) {
            const focused = typeof document !== "undefined" && document.activeElement && entry.sheet.contains(document.activeElement) ? document.activeElement.dataset.i : null;
            shown = next;
            entry.update(next, focused != null ? `[data-i="${focused}"]` : "[data-autofocus]");
          }
          if (loading && Date.now() - started < 25000) this.later(poll, 700);
        };
        poll().catch((err) => say("tv2 streams", err && err.message));
        return true;
      },
    };
  };
})();
}
