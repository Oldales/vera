// Vera TV2 Home — Poster artwork hydration, Hold-OK card menu, row enhancement, and See All tiles.
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
(function () {
  "use strict";
  if (typeof VERA_TV2 === "undefined" || !VERA_TV2) return;
  const parts = (VERA_TV2._parts = VERA_TV2._parts || {});

  const HOLD_ICONS = {
    bookmark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4h12v17l-6-4-6 4z"/></svg>',
    bookmarkFilled: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4h12v17l-6-4-6 4z"/></svg>',
    hide: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 6.1A9.8 9.8 0 0 1 12 6c5 0 8.5 4.5 9.5 6-.5.8-1.6 2.3-3.2 3.6M6.5 7.5C4.6 8.8 3.2 10.8 2.5 12c1 1.5 4.5 6 9.5 6 1.5 0 2.9-.4 4.1-1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>',
  };

  parts.createHomeCards = function createHomeCards(ctx) {
    const {
      currentViewerId, routeIsBoard, goHref, boardContent, isShown, hasBlockingOverlay,
      isCwRow, isAiringRow, isMoodsRow, isMyListRow, isPosterRow, isPosterItem,
      rowTitleText, trackOf, isTrackItemVisible, trackItems, focusTargetOf, getHomeRows,
      setTabIndex, holdUnbinds, enterGuards, safeFocus, focusHomeItem, focusBillboardButton,
      activeHeroButton, homeNavTab, stopHeroTimer, syncHeroTimer,
      findMoodById, getPinnedRowMood, openMood,
    } = ctx;

    function parseCardMeta(card) {
      if (!card) return null;
      if (card.classList.contains("dxe-air") || card.classList.contains("vera-tv2-air")) {
        const href = card.dataset.href || "";
        const m = /\/detail\/([^/]+)\/([^/?#]+)/.exec(href);
        if (!m) return null;
        const type = decodeURIComponent(m[1]);
        const id = decodeURIComponent(m[2]);
        const title = card.querySelector(".dxe-air-text b")?.textContent?.trim() || "";
        return { id, type, title, href: `#${href.replace(/^#/, "")}`, poster: "", kind: "air" };
      }
      const info = typeof cardInfo === "function" ? cardInfo(card) : null;
      if (info) {
        const kind = card.closest && card.closest('[class*="continue-watching-row"]') ? "cw" : "poster";
        return { ...info, kind };
      }
      const link = card.querySelector('a[href*="/detail/"]') || (card.matches && card.matches('a[href*="/detail/"]') ? card : null);
      const href = (link && link.getAttribute("href")) || card.dataset.href || "";
      const m = /\/detail\/([^/]+)\/([^/?#]+)/.exec(href);
      if (!m) return null;
      const type = decodeURIComponent(m[1]);
      const id = decodeURIComponent(m[2]);
      const title = card.querySelector('[class*="title-label"]')?.textContent?.trim()
        || (link && link.getAttribute("title"))
        || card.dataset.title
        || "";
      const poster = card.querySelector('img[class*="poster-image"]')?.getAttribute("src") || "";
      const kind = card.closest && card.closest('[class*="continue-watching-row"]') ? "cw" : "poster";
      return { id, type, title, href, poster, kind, link };
    }

    function ensurePosterOverlay(card) {
      const posterBox = card.querySelector('[class*="poster-container"]');
      if (!posterBox) return null;
      const posterImg = posterBox.querySelector('img[class*="poster-image"]');
      if (posterImg && typeof posterImg.setAttribute === "function") {
        if (!posterImg.getAttribute("loading")) posterImg.setAttribute("loading", "lazy");
        if (!posterImg.getAttribute("decoding")) posterImg.setAttribute("decoding", "async");
        const markBroken = () => posterBox.classList.add("vera-tv2-broken-poster");
        const markLoaded = () => posterBox.classList.remove("vera-tv2-broken-poster");
        if (posterImg.complete && posterImg.naturalWidth === 0 && posterImg.getAttribute("src")) {
          markBroken();
        } else if (posterImg.complete && posterImg.naturalWidth > 0) {
          markLoaded();
        }
        if (!posterImg.dataset || !posterImg.dataset.veraTv2ErrBound) {
          if (posterImg.dataset) posterImg.dataset.veraTv2ErrBound = "1";
          if (typeof posterImg.addEventListener === "function") {
            posterImg.addEventListener("error", markBroken);
            posterImg.addEventListener("load", markLoaded);
          }
        }
      }
      let wide = posterBox.querySelector(":scope > .vera-tv2-wide");
      if (!wide) {
        wide = document.createElement("div");
        wide.className = "vera-tv2-wide vera-tv2-added";
        wide.innerHTML = '<img class="vera-tv2-pb" alt="" loading="lazy" decoding="async"><div class="vera-tv2-shade"></div><img class="vera-tv2-lg" alt="" loading="lazy" decoding="async"><span class="vera-tv2-nm"></span>';
        const pb = wide.querySelector(".vera-tv2-pb");
        const lg = wide.querySelector(".vera-tv2-lg");
        if (pb) {
          pb.addEventListener("load", () => pb.classList.add("ready"));
          pb.addEventListener("error", () => pb.classList.remove("ready"));
        }
        if (lg) {
          lg.addEventListener("load", () => lg.classList.add("ready"));
          lg.addEventListener("error", () => lg.classList.remove("ready"));
        }
        posterBox.appendChild(wide);
      }
      const nm = wide.querySelector(".vera-tv2-nm");
      if (nm && !nm.textContent) {
        const info = parseCardMeta(card);
        if (info && info.title) nm.textContent = info.title;
      }
      return wide;
    }

    function hydratePosterArt(card) {
      if (!card || !isPosterItem(card)) return;
      const info = parseCardMeta(card);
      if (!info) return;
      const wide = ensurePosterOverlay(card);
      if (!wide) return;
      const key = `${info.type}:${info.id}`;
      const nm = wide.querySelector(".vera-tv2-nm");
      if (nm && info.title && nm.textContent !== info.title) nm.textContent = info.title;
      if (card.dataset.veraTv2Art === key) return;
      card.dataset.veraTv2Art = key;

      const applyMeta = (meta) => {
        if (!wide.isConnected || card.dataset.veraTv2Art !== key) return;
        const pb = wide.querySelector(".vera-tv2-pb");
        const lg = wide.querySelector(".vera-tv2-lg");
        const title = (meta && meta.name) || info.title;
        if (nm && title) nm.textContent = title;
        let bgUrl = null;
        let lgUrl = null;
        try {
          if (typeof artFor === "function") {
            bgUrl = artFor(meta, info.id, "background");
            lgUrl = artFor(meta, info.id, "logo");
          } else {
            bgUrl = (meta && meta.background) || (/^tt\d+/.test(info.id) ? `https://images.metahub.space/background/medium/${info.id}/img` : null);
            lgUrl = (meta && meta.logo) || (/^tt\d+/.test(info.id) ? `https://images.metahub.space/logo/medium/${info.id}/img` : null);
          }
        } catch (_) {}
        if (bgUrl && typeof VERA_TV2.capImg === "function") bgUrl = VERA_TV2.capImg(bgUrl, "card");
        if (lgUrl && typeof VERA_TV2.capImg === "function") lgUrl = VERA_TV2.capImg(lgUrl, "poster");
        if (pb && bgUrl && pb.getAttribute("src") !== bgUrl) pb.setAttribute("src", bgUrl);
        if (lg && lgUrl && lg.getAttribute("src") !== lgUrl) lg.setAttribute("src", lgUrl);
      };

      const known = typeof coreMeta !== "undefined" && coreMeta && typeof coreMeta.get === "function"
        ? coreMeta.get(info.type, info.id)
        : null;
      applyMeta(known);
      if (!known && typeof getInfo === "function") {
        Promise.resolve(getInfo(info.type, info.id, null, true)).then((meta) => {
          if (meta) applyMeta(meta);
        }).catch(() => {});
      }
    }

    function hydrateWithNeighbours(item) {
      if (!item) return;
      hydratePosterArt(item);
      const track = item.parentElement;
      if (!track) return;
      const items = trackItems(track);
      const idx = items.indexOf(item);
      if (idx >= 0) {
        if (items[idx + 1]) hydratePosterArt(items[idx + 1]);
        if (items[idx + 2]) hydratePosterArt(items[idx + 2]);
        if (items[idx - 1]) hydratePosterArt(items[idx - 1]);
      }
    }

    function isInMyList(id) {
      if (!id) return false;
      try {
        if (typeof stremioLibrary === "function") {
          const items = stremioLibrary();
          if (Array.isArray(items) && items.some((i) => i && i._id === id && !i.removed && !i.temp)) return true;
        }
      } catch (_) {}
      try {
        if (typeof preview !== "undefined" && preview && preview.library && preview.library.ids && preview.library.ids.has(id)) return true;
      } catch (_) {}
      return false;
    }

    function isTitleWatched(id, card) {
      if (!id) return false;
      if (card && card.dataset && card.dataset.veraTv2Watched !== undefined) {
        return card.dataset.veraTv2Watched === "1";
      }
      if (card && card.querySelector && card.querySelector('[class*="watched-icon-layer"]')) return true;
      try {
        if (typeof libraryWatched !== "undefined" && libraryWatched && libraryWatched.flags && libraryWatched.flags.has(id)) {
          return !!libraryWatched.flags.get(id);
        }
      } catch (_) {}
      try {
        if (typeof stremioLibrary === "function") {
          const entry = stremioLibrary().find((i) => i && i._id === id);
          if (entry && entry.state) {
            if (entry.state.flaggedWatched || (Number(entry.state.timesWatched) || 0) > 0) return true;
          }
        }
      } catch (_) {}
      return false;
    }

    function dispatchCore(action) {
      try {
        if (typeof core === "function") {
          const c = core();
          if (c && typeof c.dispatch === "function") return c.dispatch(action);
        }
      } catch (_) {}
      return null;
    }

    async function dispatchCoreOk(action) {
      let c = null;
      try { c = typeof core === "function" ? core() : null; } catch (_) { c = null; }
      if (!c || typeof c.dispatch !== "function") return false;
      try {
        await c.dispatch(action);
        return true;
      } catch (_) {
        return false;
      }
    }

    function syncWatchedDom(id, watched) {
      const content = boardContent();
      if (!content) return;
      for (const c of content.querySelectorAll('[class*="meta-item-container"], .dxe-air')) {
        const info = parseCardMeta(c);
        if (info && info.id === id) {
          c.dataset.veraTv2Watched = watched ? "1" : "0";
          if (!c.closest('[class*="continue-watching-row"]')) {
            if (typeof settings !== "undefined" && settings && settings.watchedTitles && settings.watchedTitles !== "show") {
              c.toggleAttribute("data-dx-watched", watched);
            }
          }
        }
      }
    }

    function captureRemovalPlan(card) {
      const track = card && card.parentElement;
      const row = card && card.closest && (card.closest('[class*="meta-row"], .dxe-airing, .vera-tv2-moods-row'));
      const items = track ? trackItems(track) : [];
      const idx = items.indexOf(card);
      const nextInRow = idx >= 0 && idx + 1 < items.length ? items[idx + 1] : null;
      const prevInRow = idx > 0 ? items[idx - 1] : null;
      const rows = getHomeRows();
      const rowIdx = row ? rows.indexOf(row) : -1;
      const nextRows = rowIdx >= 0 ? [...rows.slice(rowIdx + 1), ...rows.slice(0, rowIdx).reverse()] : rows;
      return { card, track, row, nextInRow, prevInRow, nextRows };
    }

    function focusNeighbourAfterRemoval(plan) {
      if (!plan) return null;
      const tryFocusItem = (item) => {
        if (!item || item === plan.card || !isTrackItemVisible(item) || !item.isConnected) return null;
        const target = focusTargetOf(item);
        if (!target) return null;
        focusHomeItem(target, true);
        return item;
      };
      if (plan.nextInRow && !plan.nextInRow.classList.contains("vera-tv2-seeall")) {
        const hit = tryFocusItem(plan.nextInRow);
        if (hit) return hit;
      }
      if (plan.prevInRow) {
        const hit = tryFocusItem(plan.prevInRow);
        if (hit) return hit;
      }
      if (plan.nextInRow) {
        const hit = tryFocusItem(plan.nextInRow);
        if (hit) return hit;
      }
      for (const r of plan.nextRows) {
        if (!isShown(r)) continue;
        const tr = trackOf(r);
        const first = tr && trackItems(tr).find((it) => it !== plan.card);
        const hit = tryFocusItem(first);
        if (hit) return hit;
      }
      const hb = activeHeroButton("primary");
      if (hb) { focusBillboardButton(hb, true); return hb; }
      const tab = homeNavTab();
      if (tab) { safeFocus(tab); return tab; }
      return null;
    }

    function resumeCard(card, info) {
      if (!info) return;
      const playLayer = card && card.querySelector && card.querySelector('[class*="play-icon-layer"]');
      const hasPlayLayer = !!(playLayer && typeof playLayer.click === "function");
      const rawHref = (info.link && info.link.getAttribute("href")) || info.href || `/detail/${info.type}/${encodeURIComponent(info.id)}`;
      let path = rawHref.replace(/^#/, "");
      const [basePath, qs] = path.split("?");
      const movieOnly = /^\/detail\/movie\/([^/]+)\/?$/.exec(basePath);
      if (movieOnly) path = `/detail/movie/${movieOnly[1]}/${movieOnly[1]}${qs ? `?${qs}` : ""}`;

      const qpOn = typeof quickPlay !== "undefined" && quickPlay && quickPlay.on;
      if ((hasPlayLayer || qpOn) && typeof VERA_TV2.showFinding === "function") {
        const meta = typeof coreMeta !== "undefined" && coreMeta && typeof coreMeta.get === "function"
          ? coreMeta.get(info.type, info.id)
          : null;
        const title = (meta && meta.name) || info.title || "";
        const rawBackdrop = (meta && (meta.background || meta.poster)) || info.poster || (/^tt\d+/.test(info.id || "") ? `https://images.metahub.space/background/medium/${info.id}/img` : "");
        const backdrop = typeof VERA_TV2.capImg === "function" ? VERA_TV2.capImg(rawBackdrop, "backdrop") : rawBackdrop;
        const logo = (meta && meta.logo) || (/^tt\d+/.test(info.id || "") ? `https://images.metahub.space/logo/medium/${info.id}/img` : "");
        const ep = card && card.querySelector && card.querySelector('[class*="upcoming-label"], [class*="episode-"], .vera-tv2-cw-ep')?.textContent?.trim();
        const originHash = typeof location !== "undefined" ? location.hash : "";
        VERA_TV2.showFinding({
          title,
          subtitle: ep || (info.type === "series" ? "Resuming episode…" : "Resuming film…"),
          backdrop,
          logo,
          status: "Finding streams…",
          onCancel: () => {
            if (typeof quickPlay !== "undefined" && quickPlay && typeof quickPlay.veraCancel === "function") quickPlay.veraCancel();
            if (typeof window !== "undefined" && window.__dxbiTv && typeof window.__dxbiTv.cancelHandoff === "function") window.__dxbiTv.cancelHandoff();
            if (typeof location !== "undefined" && originHash && location.hash !== originHash && typeof history !== "undefined" && typeof history.back === "function") {
              history.back();
            }
          },
        });
      }

      if (hasPlayLayer) {
        playLayer.click();
        return;
      }
      if (qpOn) {
        quickPlay.intent = {
          at: Date.now(),
          idx: typeof quickPlay.veraIdx === "function" ? quickPlay.veraIdx() : null,
          hash: `#${path}`,
          series: /^\/detail\/series\/[^/]+$/.test(path.split("?")[0]),
        };
      }
      goHref(path);
    }

    function openHoldMenu(card, release) {
      const info = parseCardMeta(card);
      if (!info) {
        if (release) release();
        return null;
      }
      const isCw = info.kind === "cw";
      const inList = isInMyList(info.id);
      const watched = isTitleWatched(info.id, card);
      const meta = typeof coreMeta !== "undefined" && coreMeta && typeof coreMeta.get === "function"
        ? coreMeta.get(info.type, info.id)
        : null;
      const name = (meta && meta.name) || info.title || info.id;
      const year = (meta && meta.releaseInfo) ? String(meta.releaseInfo).slice(0, 4) : "";
      const typeLabel = info.type === "series" ? "Series" : "Film";
      const subtitle = [year, typeLabel].filter(Boolean).join(" · ");
      const cover = info.poster || (meta && meta.poster) || "";

      const anchorTarget = focusTargetOf(card) || card;
      card.classList.add("vera-tv2-held");
      anchorTarget.classList.add("vera-tv2-held");
      if (isPosterItem(card)) card.classList.add("vera-tv2-open");

      const items = [];
      if (isCw) {
        items.push({ action: "resume", icon: VERA_TV2.icons.play, label: "Resume", sub: "Continue from your last position" });
        items.push({ action: "remove-cw", icon: VERA_TV2.icons.close, label: "Remove from Continue Watching", sub: "" });
      }
      items.push({
        action: "toggle-watched",
        icon: watched ? VERA_TV2.icons.eye : VERA_TV2.icons.check,
        label: watched ? "Mark as not watched" : "Mark as watched",
        sub: "",
      });
      items.push({
        action: "toggle-list",
        icon: inList ? HOLD_ICONS.bookmarkFilled : HOLD_ICONS.bookmark,
        label: inList ? "Remove from My List" : "Add to My List",
        sub: "",
      });
      if (/^tt\d+$/.test(info.id) && !(typeof viewers !== "undefined" && viewers.current && viewers.current().kids)) {
        items.push({
          action: "like-vibe",
          icon: VERA_TV2.icons.star || HOLD_ICONS.bookmarkFilled,
          label: "More like this vibe",
          sub: "Boosts similar picks in For you",
        });
      }
      items.push({ action: "not-interested", icon: HOLD_ICONS.hide, label: "Not interested", sub: "Hides this title for this profile" });
      items.push({ action: "details", icon: VERA_TV2.icons.info, label: "Details", sub: "The title page" });

      const html = `<div class="vera-tv2-hold-head">`
        + `<div class="vera-tv2-hold-cover">${cover ? `<img src="${VERA_TV2.esc(typeof VERA_TV2.capImg === "function" ? VERA_TV2.capImg(cover, "poster") : cover)}" alt="" loading="lazy" decoding="async">` : ""}<span>${VERA_TV2.esc(name)}</span></div>`
        + `<div class="vera-tv2-hold-meta"><h2>${VERA_TV2.esc(name)}</h2><span>${VERA_TV2.esc(subtitle)}</span></div>`
        + `</div>`
        + items.map((it, idx) =>
          `<button type="button" class="vera-tv2-row" data-hold-action="${VERA_TV2.esc(it.action)}" data-idx="${idx}">`
          + `<span class="lf">${it.icon}<span>${VERA_TV2.esc(it.label)}${it.sub ? `<small>${VERA_TV2.esc(it.sub)}</small>` : ""}</span></span>`
          + `</button>`
        ).join("");

      const viewerId = currentViewerId();
      let pending = false;
      const removeCard = (plan) => {
        const active = document.activeElement;
        const focusWasOnCard = !active || active === document.body || (card.contains && card.contains(active));
        card.setAttribute("data-dx-off", "");
        if (focusWasOnCard) focusNeighbourAfterRemoval(plan);
      };

      const runAction = async (action, modal) => {
        if (pending) return;
        const plan = captureRemovalPlan(card);

        if (action === "details") {
          modal.close(false);
          goHref(`/detail/${encodeURIComponent(info.type)}/${encodeURIComponent(info.id)}`);
          return;
        }
        if (action === "resume") {
          modal.close(false);
          resumeCard(card, info);
          return;
        }
        if (action === "remove-cw") {
          modal.close(false);
          if (typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.dismiss === "function" && viewerId) {
            Promise.resolve(veraSearch.dismiss(info.id, viewerId)).catch(() => {});
          } else {
            dispatchCore({ action: "Ctx", args: { action: "RewindLibraryItem", args: info.id } });
            dispatchCore({ action: "Ctx", args: { action: "DismissNotificationItem", args: info.id } });
            if (typeof viewerLibrary !== "undefined" && viewerLibrary && typeof viewerLibrary.dismiss === "function" && typeof viewerLibrary.on === "function" && viewerLibrary.on()) {
              viewerLibrary.dismiss(info.id);
              if (typeof viewerLibrary.refresh === "function") viewerLibrary.refresh();
            }
          }
          card.setAttribute("data-dx-off", "");
          focusNeighbourAfterRemoval(plan);
          if (typeof scheduleSync === "function") scheduleSync();
          VERA_TV2.toast("Removed from Continue Watching");
          return;
        }
        if (action === "toggle-watched") {
          const nextWatched = !watched;
          pending = true;
          modal.close(true);
          let done = false;
          let direct = true;
          try {
            if (typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.watched === "function") {
              const r = await veraSearch.watched({ id: info.id, type: info.type }, nextWatched, viewerId);
              direct = !(r && r.direct === false);
              done = !!r && r.direct !== false;
            } else {
              done = await dispatchCoreOk({ action: "Ctx", args: { action: "LibraryItemMarkAsWatched", args: { id: info.id, is_watched: nextWatched } } });
            }
          } catch (_) {
            done = false;
          } finally {
            pending = false;
          }
          if (!done) {
            VERA_TV2.toast(direct ? "Couldn't change that. Try again." : `Open ${name} to mark it watched`);
            return;
          }
          if (typeof veraWatch !== "undefined" && veraWatch && typeof veraWatch.mark === "function") {
            try { veraWatch.mark(info.id, nextWatched); } catch (_) {}
          }
          if (typeof libraryWatched !== "undefined" && libraryWatched && libraryWatched.flags) {
            libraryWatched.flags.set(info.id, nextWatched);
          }
          syncWatchedDom(info.id, nextWatched);
          if (typeof viewerLibrary !== "undefined" && viewerLibrary && typeof viewerLibrary.refresh === "function") {
            viewerLibrary.refresh();
          }
          if (typeof scheduleSync === "function") scheduleSync();
          if (isCw && nextWatched) removeCard(plan);
          VERA_TV2.toast(nextWatched ? "Marked as watched" : "Marked as not watched");
          return;
        }
        if (action === "toggle-list") {
          const adding = !inList;
          const itemPayload = { id: info.id, type: info.type, name, poster: cover || null, posterShape: "poster" };
          pending = true;
          modal.close(true);
          let ok = false;
          try {
            if (typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.list === "function") {
              const res = await veraSearch.list(itemPayload, adding, viewerId);
              ok = !!res && res.ok !== false;
            } else {
              ok = await dispatchCoreOk({
                action: "Ctx",
                args: adding
                  ? { action: "AddToLibrary", args: itemPayload }
                  : { action: "RemoveFromLibrary", args: info.id },
              });
            }
          } catch (_) {
            ok = false;
          } finally {
            pending = false;
          }
          if (!ok) {
            VERA_TV2.toast("My List couldn't be changed. Try again.");
            return;
          }
          if (typeof preview !== "undefined" && preview && preview.library && preview.library.ids) {
            if (adding) preview.library.ids.add(info.id);
            else preview.library.ids.delete(info.id);
          }
          if (typeof myList !== "undefined" && myList) myList.built = null;
          if (typeof scheduleSync === "function") scheduleSync();
          if (!adding && plan.row && isMyListRow(plan.row)) removeCard(plan);
          VERA_TV2.toast(adding ? "Added to My List" : "Removed from My List");
          return;
        }
        if (action === "like-vibe") {
          modal.close(false);
          if (typeof veraSearch !== "undefined" && typeof veraSearch.noteForYouSignal === "function" && viewerId) {
            veraSearch.noteForYouSignal(viewerId, { kind: "like", type: info.type, id: info.id, name });
          }
          VERA_TV2.toast(`We'll recommend more like ${name}`);
          return;
        }
        if (action === "not-interested") {
          modal.close(false);
          if (typeof restrict !== "undefined" && restrict && typeof restrict.toggleHidden === "function") {
            if (!(typeof restrict.isHidden === "function" && restrict.isHidden(info.type, info.id))) {
              restrict.toggleHidden({ type: info.type, id: info.id, name, poster: cover });
            }
          }
          if (typeof veraSearch !== "undefined" && typeof veraSearch.noteForYouSignal === "function" && viewerId && !(typeof viewers !== "undefined" && viewers.current && viewers.current().kids)) {
            veraSearch.noteForYouSignal(viewerId, { kind: "dislike", type: info.type, id: info.id, name });
          }
          card.setAttribute("data-dx-off", "");
          focusNeighbourAfterRemoval(plan);
          const rowName = rowTitleText(plan.row) || "Home";
          if (typeof hideButton !== "undefined" && hideButton && typeof hideButton.toast === "function") {
            try { hideButton.toast({ type: info.type, id: info.id, title: name, name, poster: cover }); } catch (_) {
              VERA_TV2.toast(`Title hidden from ${rowName}`);
            }
          } else {
            VERA_TV2.toast(`Title hidden from ${rowName}`);
          }
          if (typeof scheduleSync === "function") scheduleSync();
        }
      };

      const modal = VERA_TV2.openModal({
        kind: "anchored",
        className: "vera-tv2-hold",
        anchorEl: anchorTarget,
        html,
        onMount(sheet, entry) {
          sheet.addEventListener("click", (e) => {
            const btn = e.target && e.target.closest ? e.target.closest("[data-hold-action]") : null;
            if (!btn) return;
            e.preventDefault();
            e.stopPropagation();
            runAction(btn.dataset.holdAction, entry);
          });
          sheet.addEventListener("keydown", (e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              e.stopPropagation();
            }
          });
        },
        onClose() {
          card.classList.remove("vera-tv2-held");
          anchorTarget.classList.remove("vera-tv2-held");
          if (release) release();
          syncHeroTimer();
        },
      });
      stopHeroTimer();
      return modal;
    }

    function wireCardHold(card) {
      const target = focusTargetOf(card);
      if (!target) return;
      if (target.tabIndex < 0) setTabIndex(target, 0);
      if (!enterGuards.has(target)) {
        const guard = (e) => {
          if (VERA_TV2.on() && routeIsBoard() && !hasBlockingOverlay() && (e.key === "Enter" || e.key === " " || e.keyCode === 23)) {
            e.preventDefault();
          }
        };
        target.dataset.veraTv2EnterGuard = "1";
        target.addEventListener("keydown", guard);
        enterGuards.set(target, guard);
      }
      const unbind = VERA_TV2.holdBind(
        target,
        (_el, release) => {
          if (!VERA_TV2.on() || !routeIsBoard()) { release(); return; }
          openHoldMenu(card, release);
        },
        () => {
          const info = parseCardMeta(card);
          if (!info) return;
          if (info.kind === "cw") resumeCard(card, info);
          else goHref(`/detail/${encodeURIComponent(info.type)}/${encodeURIComponent(info.id)}`);
        },
      );
      if (typeof unbind === "function") holdUnbinds.add(unbind);
    }

    function ensureSeeAllTile(row, track) {
      if (!row || !track) return;
      if (isCwRow(row) || isAiringRow(row) || isMoodsRow(row)) {
        track.querySelectorAll(":scope > .vera-tv2-seeall").forEach((el) => el.remove());
        return;
      }
      if (!isPosterRow(row)) return;
      const cards = trackItems(track).filter((el) => !el.classList.contains("vera-tv2-seeall"));
      if (!cards.length) {
        track.querySelectorAll(":scope > .vera-tv2-seeall").forEach((el) => el.remove());
        return;
      }
      let tile = track.querySelector(":scope > .vera-tv2-seeall");
      if (!tile) {
        tile = document.createElement("button");
        tile.type = "button";
        tile.className = "vera-tv2-seeall vera-tv2-added";
        tile.dataset.veraTv2Seeall = "1";
        tile.innerHTML = `<div>${VERA_TV2.icons.chevRight}<span>See All</span></div>`;
        tile.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const pinId = row.dataset.veraTv2MoodPin;
          if (pinId) {
            const moodObj = findMoodById(pinId) || getPinnedRowMood(row);
            const st = typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.moodsState === "function" ? veraSearch.moodsState() : null;
            const pinCfg = (st && st.pinnedConfig && st.pinnedConfig[pinId]) || null;
            if (moodObj) {
              openMood(moodObj, pinCfg);
              return;
            }
          }
          const headerLink = row.querySelector('[class*="header-container"] a[class*="see-all-container"], [class*="header-container"] a[href]');
          const href = headerLink && headerLink.getAttribute("href");
          const browseMod = VERA_TV2.get && VERA_TV2.get("browse");
          if (isMyListRow(row)) {
            goHref("/library");
          } else if (browseMod && typeof browseMod.open === "function") {
            browseMod.open({ from: "Row", id: row.dataset.veraTv2Row || "", title: rowTitleText(row), href: href || "", rowEl: row });
          } else if (href) {
            goHref(href);
          } else {
            goHref("/discover");
          }
        });
        track.appendChild(tile);
      } else if (track.lastElementChild !== tile) {
        track.appendChild(tile);
      }
      const headerAll = row.querySelector('[class*="header-container"] [class*="see-all-container"]');
      if (headerAll && headerAll.tabIndex !== -1) setTabIndex(headerAll, -1);
    }

    function enhanceRows(content) {
      if (!content) return;
      for (const child of content.children) {
        if (child.classList.contains("dx-hero")) continue;
        const track = trackOf(child);
        if (!track) continue;
        track.classList.add("vera-tv2-track");
        if (isCwRow(child)) {
          child.classList.add("vera-tv2-row");
          track.querySelectorAll(":scope > .vera-tv2-seeall").forEach((el) => el.remove());
          for (const card of trackItems(track)) {
            card.classList.add("vera-tv2-cw");
            wireCardHold(card);
          }
        } else if (isAiringRow(child)) {
          child.classList.add("vera-tv2-row");
          for (const card of trackItems(track)) {
            card.classList.add("vera-tv2-air");
            wireCardHold(card);
          }
        } else if (isMoodsRow(child)) {
          child.classList.add("vera-tv2-row");
        } else if (isPosterRow(child)) {
          child.classList.add("vera-tv2-row");
          for (const card of trackItems(track)) {
            if (card.classList.contains("vera-tv2-seeall")) continue;
            card.classList.add("vera-tv2-poster");
            ensurePosterOverlay(card);
            wireCardHold(card);
          }
          ensureSeeAllTile(child, track);
        }
      }
    }

    return {
      hydrateWithNeighbours,
      openHoldMenu,
      enhanceRows,
    };
  };
})();
}
