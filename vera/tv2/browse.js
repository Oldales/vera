// Vera TV2: Discover / Browse (Step 5)
// Page titled "Browse" (tab stays "Discover"), All · Films · Series tabs, Filter right drawer,
// count + removable chips, 6-poster grid, 1s dwell details card beside poster, Hold-OK menu.
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
  (() => {
    const { TYPES, SORTS, YEAR_RANGES, RATINGS, FALLBACK_GENRES, COLS, MAX_EMPTY_PAGE_HOPS } = VERA_TV2._parts.BROWSE_CONSTANTS;
    const freshFilters = VERA_TV2._parts.browseFreshFilters;
    const cloneFilters = VERA_TV2._parts.browseCloneFilters;

    const state = {
      root: null,
      mounted: false,
      context: null,
      tab: 0,
      sort: "popular",
      filters: freshFilters(),
      base: { tab: 0, filters: freshFilters(), sort: "popular" },
      items: [],
      total: 0,
      page: 1,
      hasMore: false,
      loading: false,
      error: "",
      needsTmdb: false,
      retryPage: 0,
      tmdbGenres: null,
      reqSeq: 0,
      dwellTimer: null,
      dwellEl: null,
      dwellItem: null,
      lastFocusKey: null,
      lastGridKey: null,
      genreList: FALLBACK_GENRES,
    };

    const esc = (s) => VERA_TV2.esc(s);

    function isKidsViewer() {
      try {
        if (typeof viewers !== "undefined" && viewers && typeof viewers.current === "function") {
          const v = viewers.current();
          if (v && v.kids) return true;
        }
        if (typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" && restrict.kidsAge()) {
          return true;
        }
      } catch (_) {}
      return false;
    }

    function currentViewerId() {
      try {
        if (typeof viewers !== "undefined" && viewers && typeof viewers.current === "function") {
          const v = viewers.current();
          if (v && v.id) return String(v.id);
        }
      } catch (_) {}
      return "";
    }

    const data = VERA_TV2._parts.createBrowseData({
      state,
      isKidsViewer,
      reload: (resetPage, requestedPage) => reload(resetPage, requestedPage),
    });
    const {
      availableTabs, parseDiscoverHref, yearsLabel, sortLabel, countLabel,
      buildChips, removeChip, resetToBase, clearAllFilters, filterLocalItems,
      toSearchGenres, fetchPage, normalizeOpenSpec,
    } = data;

    const overlays = VERA_TV2._parts.createBrowseOverlays({
      state,
      esc,
      currentViewerId,
      availableTabs,
      TYPES,
      SORTS,
      YEAR_RANGES,
      RATINGS,
      sortLabel,
      yearsLabel,
      resetToBase,
      reload: (resetPage, requestedPage) => reload(resetPage, requestedPage),
      render: (restoreKey) => render(restoreKey),
    });
    const { hideDwell, scheduleDwell, openItemHoldMenu, openFilterDrawer } = overlays;

    async function reload(resetPage = true, requestedPage = null) {
      const seq = ++state.reqSeq;
      const startSig = currentViewerSig();
      const targetPage = resetPage ? 1 : (requestedPage || state.page + 1);
      if (resetPage) {
        state.page = 1;
        state.items = [];
        state.hasMore = false;
        state.needsTmdb = false;
        state.error = "";
        state.retryPage = 0;
      }
      state.loading = true;
      let failedPage = targetPage;
      if (resetPage) {
        render();
      } else {
        const moreBtn = state.root && state.root.querySelector('[data-act="dmore"], [data-act="dretry"]');
        if (moreBtn) {
          moreBtn.textContent = "Loading…";
          moreBtn.setAttribute("aria-disabled", "true");
        }
      }
      try {
        let curPage = targetPage;
        let res = await fetchPage(curPage);
        if (seq !== state.reqSeq || !VERA_TV2.on() || !state.mounted || currentViewerSig() !== startSig) return;

        let hops = 0;
        while (!res.error && !res.needsTmdb && res.items.length === 0 && res.hasMore && hops < MAX_EMPTY_PAGE_HOPS) {
          hops += 1;
          curPage += 1;
          failedPage = curPage;
          res = await fetchPage(curPage);
          if (seq !== state.reqSeq || !VERA_TV2.on() || !state.mounted || currentViewerSig() !== startSig) return;
        }

        if (res.error) {
          state.error = res.error;
          state.needsTmdb = !!res.needsTmdb;
          state.hasMore = false;
          if (resetPage) {
            state.items = [];
            state.total = 0;
          } else {
            state.retryPage = failedPage;
          }
          return;
        }

        if (!resetPage && res.recipeSig && state.recipeSig && res.recipeSig !== state.recipeSig) {
          state.recipeSig = res.recipeSig;
          return reload(true, 1);
        }
        if (res.recipeSig) state.recipeSig = res.recipeSig;
        state.error = "";
        state.retryPage = 0;
        state.needsTmdb = false;
        state.page = curPage;
        if (resetPage) {
          state.items = res.items;
        } else {
          const seen = new Set(state.items.map((x) => `${x.type}:${x.id}`));
          for (const it of res.items) {
            const k = `${it.type}:${it.id}`;
            if (!seen.has(k)) {
              seen.add(k);
              state.items.push(it);
            }
          }
        }
        state.total = Number.isFinite(res.total) ? res.total : state.items.length;
        state.hasMore = !!res.hasMore;
      } catch (err) {
        if (seq !== state.reqSeq || !VERA_TV2.on() || !state.mounted || currentViewerSig() !== startSig) return;
        state.error = (err && err.message) || "Couldn't load titles.";
        state.hasMore = false;
        if (!resetPage) state.retryPage = failedPage;
      } finally {
        if (seq === state.reqSeq && VERA_TV2.on() && state.mounted && currentViewerSig() === startSig) {
          state.loading = false;
          if (resetPage || state.error || !appendPageCards()) {
            render();
            if (resetPage) scrollGridTop();
          }
        }
      }
    }

    function scrollGridTop() {
      const wrap = state.root && state.root.querySelector(".vera-tv2-browse-gridwrap");
      if (wrap) wrap.scrollTop = 0;
    }

    function focusTarget(el) {
      if (!el || typeof el.focus !== "function") return false;
      try { el.focus({ preventScroll: true }); } catch (_) { el.focus(); }
      return document.activeElement === el;
    }

    function browseEntryTarget(activeKey = state.lastFocusKey) {
      if (!state.root) return null;
      return (activeKey && state.root.querySelector(`[data-k="${CSS.escape(activeKey)}"]`))
        || state.root.querySelector(".vera-tv2-gp")
        || state.root.querySelector('[data-k="d-more"]')
        || state.root.querySelector('[data-k="d-clear"]')
        || state.root.querySelector('[data-k="dt-0"]')
        || state.root.querySelector('[data-k="b-flt"]');
    }

    function focusHeaderTab() {
      const pick = typeof VERA_TV2.pickVisible === "function" ? VERA_TV2.pickVisible : (s) => document.querySelector(s);
      const tab = pick('#app nav[class*="vertical-nav-bar"] a[href="#/discover"]')
        || pick('#app nav[class*="vertical-nav-bar"] a.selected');
      return focusTarget(tab);
    }

    function cardHtml(it, i) {
      return `
            <div class="vera-tv2-gp" tabindex="0" data-k="gp-${i}" data-idx="${i}" data-row="g${Math.floor(i / COLS)}">
              <div class="pt">
                ${it.poster ? `<img class="pp" src="${esc(typeof VERA_TV2.capImg === "function" ? VERA_TV2.capImg(it.poster, "poster") : it.poster)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">` : ""}<div class="art-name">${esc(it.name)}</div>
                ${it.rating ? `<span class="ib"><i>IMDb</i>${esc(it.rating)}</span>` : ""}
                ${it.watched ? `<span class="tk">${VERA_TV2.icons.check}</span>` : ""}
                ${it.progress > 0 ? `<span class="pr"><i style="width:${Math.min(100, Math.round(it.progress * 100))}%"></i></span>` : ""}
              </div>
              <div class="ttl">${esc(it.name)}</div>
              <div class="yr">${esc(it.year)}</div>
            </div>
          `;
    }

    function ensureRootBound() {
      const root = state.root;
      if (!root || root._veraBrowseBound) return;
      root._veraBrowseBound = true;
      const unbindHold = typeof VERA_TV2.holdDelegate === "function"
        ? VERA_TV2.holdDelegate(root, ".vera-tv2-gp", (card) => {
            const item = state.items[Number(card.dataset.idx)];
            if (!item) return null;
            return {
              onHold: (el, release) => openItemHoldMenu(el, item, release),
              onClick: () => {
                hideDwell();
                location.hash = `#/detail/${item.type}/${encodeURIComponent(item.id)}`;
              },
            };
          })
        : () => {};
      const onFocusIn = (e) => {
        const t = e && e.target;
        if (!t || typeof t.closest !== "function") return;
        const card = t.closest(".vera-tv2-gp");
        if (card && root.contains(card)) {
          const idx = Number(card.dataset.idx);
          const item = state.items[idx];
          if (!item) return;
          state.lastFocusKey = card.dataset.k;
          state.lastGridKey = card.dataset.k;
          if (typeof card.scrollIntoView === "function") {
            card.scrollIntoView({ block: "nearest", behavior: VERA_TV2.isReducedMotion() ? "auto" : "smooth" });
          }
          scheduleDwell(card, item);
          if (state.hasMore && !state.loading && idx >= state.items.length - COLS * 2) {
            reload(false, state.page + 1);
          }
          return;
        }
        const ctrl = t.closest('[data-row="dbar"], [data-row="dchips"], [data-k="d-clear"], [data-k="d-more"]');
        if (ctrl && root.contains(ctrl)) {
          state.lastFocusKey = ctrl.dataset.k;
          hideDwell();
        }
      };
      const onBlur = (e) => {
        const t = e && e.target;
        if (t && typeof t.closest === "function" && t.closest(".vera-tv2-gp")) hideDwell();
      };
      const onClick = (e) => {
        const t = e && e.target;
        if (!t || typeof t.closest !== "function") return;
        const card = t.closest(".vera-tv2-gp");
        if (card && root.contains(card)) {
          const item = state.items[Number(card.dataset.idx)];
          if (!item) return;
          hideDwell();
          location.hash = `#/detail/${item.type}/${encodeURIComponent(item.id)}`;
          return;
        }
        const actEl = t.closest("[data-act]");
        if (!actEl || !root.contains(actEl)) return;
        const act = actEl.dataset.act;
        if (act === "dtab") {
          const tab = Number(actEl.dataset.i) || 0;
          if (!availableTabs().includes(tab)) return;
          state.tab = tab;
          reload(true);
        } else if (act === "filters") openFilterDrawer(actEl);
        else if (act === "dclear") clearAllFilters();
        else if (act === "dmore") { if (!state.loading && state.hasMore) reload(false, state.page + 1); }
        else if (act === "dretry") { if (!state.loading && state.retryPage) reload(false, state.retryPage); }
        else if (act === "chipx") {
          const chips = state.lastChips || [];
          removeChip(chips[Number(actEl.dataset.i)]);
        }
      };
      root.addEventListener("focusin", onFocusIn);
      root.addEventListener("blur", onBlur, true);
      root.addEventListener("click", onClick);
      root._veraBrowseUnbind = () => {
        unbindHold();
        root.removeEventListener("focusin", onFocusIn);
        root.removeEventListener("blur", onBlur, true);
        root.removeEventListener("click", onClick);
        root._veraBrowseBound = false;
      };
    }

    function appendPageCards() {
      if (!state.mounted || !state.root) return false;
      ensureRootBound();
      const grid = state.root.querySelector(".vera-tv2-grid");
      if (!grid) return false;
      const existing = grid.querySelectorAll(".vera-tv2-gp").length;
      if (existing === 0 || state.items.length < existing) return false;
      let added = [];
      if (state.items.length > existing) {
        const tmp = document.createElement("div");
        const htmlParts = [];
        for (let i = existing; i < state.items.length; i++) htmlParts.push(cardHtml(state.items[i], i));
        tmp.innerHTML = htmlParts.join("");
        added = [...tmp.children];
        for (let i = 0; i < added.length; i++) grid.appendChild(added[i]);
      }
      const countSpan = state.root.querySelector(".vera-tv2-dh .cline > span");
      if (countSpan) countSpan.textContent = `${countLabel(state.total, state.items.length)} · ${sortLabel(state.sort)}`;
      const wrap = state.root.querySelector(".vera-tv2-browse-gridwrap");
      const oldMore = wrap && wrap.querySelector(".vera-tv2-loadmore");
      const hadMoreFocus = !!(oldMore && document.activeElement && oldMore.contains(document.activeElement));
      let removedFocusedMore = false;
      if (!state.hasMore && oldMore) {
        removedFocusedMore = hadMoreFocus;
        oldMore.remove();
      } else if (state.hasMore && oldMore) {
        const btn = oldMore.querySelector('[data-act="dmore"]');
        if (btn) {
          btn.textContent = "Load more";
          btn.removeAttribute("aria-disabled");
        } else {
          oldMore.className = "vera-tv2-loadmore";
          oldMore.innerHTML = `<button class="vera-tv2-btn" data-k="d-more" data-act="dmore">Load more</button>`;
          const fresh = oldMore.querySelector('[data-act="dmore"]');
          if (hadMoreFocus && fresh && typeof fresh.focus === "function") fresh.focus();
        }
      } else if (state.hasMore && !oldMore && wrap) {
        const div = document.createElement("div");
        div.className = "vera-tv2-loadmore";
        div.innerHTML = `<button class="vera-tv2-btn" data-k="d-more" data-act="dmore">Load more</button>`;
        wrap.appendChild(div);
      }
      if (!VERA_TV2.hasModal() && (removedFocusedMore || !document.activeElement || !state.root.contains(document.activeElement))) {
        const cards = grid.querySelectorAll(".vera-tv2-gp");
        const target = added[0] || (cards.length ? cards[cards.length - 1] : null);
        if (target && typeof target.focus === "function") target.focus();
      }
      return true;
    }

    function render(restoreKey) {
      if (!state.mounted || !state.root) return;
      const activeKey = restoreKey || (document.activeElement && state.root.contains(document.activeElement) ? document.activeElement.dataset.k : null) || state.lastFocusKey;
      const chips = buildChips();
      const ctx = state.context;
      const heading = (ctx && ctx.name) || "Browse";
      const color = (ctx && ctx.color) || "#e50914";
      const line = (ctx && ctx.line) || "Popular on your addons, films and series";

      const loadMoreHtml = !state.loading && state.hasMore
        ? `<div class="vera-tv2-loadmore"><button class="vera-tv2-btn" data-k="d-more" data-act="dmore">Load more</button></div>`
        : !state.loading && state.error
          ? `<div class="vera-tv2-loadmore vera-tv2-gridempty"><p>${esc(state.error)}</p>${state.retryPage ? `<button class="vera-tv2-btn" data-k="d-more" data-act="dretry">Retry</button>` : ""}</div>`
          : "";
      const gridHtml = state.items.length
        ? `<div class="vera-tv2-grid">${state.items.map((it, i) => cardHtml(it, i)).join("")}</div>${loadMoreHtml}`
        : state.loading
          ? `<div class="vera-tv2-gridempty"><p>Loading titles…</p></div>`
          : `<div class="vera-tv2-gridempty"><p>${esc(state.error || "Nothing matches these filters")}</p>${state.hasMore ? `<button class="vera-tv2-btn" data-k="d-more" data-act="dmore">Load more</button>` : state.retryPage ? `<button class="vera-tv2-btn" data-k="d-more" data-act="dretry">Retry</button>` : ""}${!state.needsTmdb ? `<button class="vera-tv2-btn" data-k="d-clear" data-act="dclear">Clear filters</button>` : ""}</div>`;

      if (typeof VERA_TV2.holdClearInside === "function") VERA_TV2.holdClearInside(state.root);
      state.root.innerHTML = `
        <div class="vera-tv2-dh">
          <div class="t"><i style="background:${/^#[0-9a-f]{3,8}$/i.test(String(color || "").trim()) ? esc(String(color).trim()) : "#9ad5ca"}"></i><h1>${esc(heading)}</h1></div>
          <div class="line">${esc(line)}</div>
          <div class="bar">
            ${availableTabs().length > 1 ? availableTabs().map((i) => `<button class="vera-tv2-btab${i === state.tab ? " sel" : ""}" data-k="dt-${i}" data-act="dtab" data-i="${i}" data-row="dbar">${TYPES[i]}</button>`).join("") : ""}
            <div class="sp"></div>
            <button class="vera-tv2-vbtn" data-k="b-flt" data-act="filters" data-row="dbar">${VERA_TV2.icons.filter}Filter${chips.length ? `<span class="n">${chips.length}</span>` : ""}</button>
          </div>
          <div class="cline">
            <span>${esc(countLabel(state.total, state.items.length))} · ${esc(sortLabel(state.sort))}</span>
            <div class="dchips">${chips.map((c, i) => `<button class="vera-tv2-vchip" data-k="dc-${i}" data-act="chipx" data-i="${i}" data-row="dchips">${esc(c.label)}${VERA_TV2.icons.close}</button>`).join("")}</div>
          </div>
        </div>
        <div class="vera-tv2-browse-gridwrap">${gridHtml}</div>
        <aside class="vera-tv2-dwell" aria-hidden="true"></aside>
      `;

      state.lastChips = chips;
      ensureRootBound();
      state.dwellEl = state.root.querySelector(".vera-tv2-dwell");

      if (!VERA_TV2.hasModal()) {
        focusTarget(browseEntryTarget(activeKey));
      }
    }

    function onKeyDown(e) {
      if (!state.mounted || !state.root || VERA_TV2.hasModal()) return false;
      const cur = document.activeElement;
      const isBack = e.key === "Escape" || e.key === "GoBack" || e.key === "BrowserBack" || e.keyCode === 4;
      const inNav = !!(cur && cur.closest && cur.closest('nav[class*="vertical-nav-bar"], [class*="horizontal-nav-bar"]'));
      const menuOpen = !!(typeof VERA_TV2.hasNavMenu === "function" && VERA_TV2.hasNavMenu())
        || !!(cur && cur.closest && cur.closest('.vera-tv2-menu, [class*="popup-menu-container"], [class*="menu-container"]'));
      // The top bar, or nothing selected: a press is only taken when it selects something here
      const lost = VERA_TV2.focusLost();
      if ((inNav && !menuOpen && e.key === "ArrowDown") || (lost && /^Arrow/.test(e.key))) {
        if (!focusTarget(browseEntryTarget())) return false;
        e.preventDefault();
        e.stopPropagation();
        return true;
      }
      if (!lost && (!cur || !state.root.contains(cur))) return false;

      if (isBack) {
        hideDwell();
        if (!focusHeaderTab()) return false;
        e.preventDefault();
        e.stopPropagation();
        return true;
      }
      if (lost) return false;

      const row = cur.dataset.row;
      const barBtns = [...state.root.querySelectorAll('[data-row="dbar"]')];
      const chipBtns = [...state.root.querySelectorAll('[data-row="dchips"]')];
      const cards = [...state.root.querySelectorAll(".vera-tv2-gp")];
      const barEntry = () => state.root.querySelector(".vera-tv2-btab.sel") || barBtns[0];

      if (row === "dbar") {
        const idx = barBtns.indexOf(cur);
        if (e.key === "ArrowLeft" && idx > 0) { e.preventDefault(); barBtns[idx - 1].focus(); return true; }
        if (e.key === "ArrowRight" && idx < barBtns.length - 1) { e.preventDefault(); barBtns[idx + 1].focus(); return true; }
        if (e.key === "ArrowUp") { e.preventDefault(); focusHeaderTab(); return true; }
        if (e.key === "ArrowDown") {
          e.preventDefault();
          const next = chipBtns[0]
            || (state.lastGridKey && state.root.querySelector(`[data-k="${CSS.escape(state.lastGridKey)}"]`))
            || cards[0]
            || state.root.querySelector('[data-k="d-more"]')
            || state.root.querySelector('[data-k="d-clear"]');
          if (next) next.focus();
          return true;
        }
      }

      if (row === "dchips") {
        const idx = chipBtns.indexOf(cur);
        if (e.key === "ArrowLeft" && idx > 0) { e.preventDefault(); chipBtns[idx - 1].focus(); return true; }
        if (e.key === "ArrowRight" && idx < chipBtns.length - 1) { e.preventDefault(); chipBtns[idx + 1].focus(); return true; }
        if (e.key === "ArrowUp") { e.preventDefault(); const b = barEntry(); if (b) b.focus(); return true; }
        if (e.key === "ArrowDown") {
          e.preventDefault();
          const next = (state.lastGridKey && state.root.querySelector(`[data-k="${CSS.escape(state.lastGridKey)}"]`))
            || cards[0]
            || state.root.querySelector('[data-k="d-more"]')
            || state.root.querySelector('[data-k="d-clear"]');
          if (next) next.focus();
          return true;
        }
      }

      if (cur.dataset.k === "d-clear" && e.key === "ArrowUp") {
        e.preventDefault();
        const next = state.root.querySelector('[data-k="d-more"]') || chipBtns[0] || barEntry();
        if (next) next.focus();
        return true;
      }

      if (cur.dataset.k === "d-more") {
        if (e.key === "ArrowUp") {
          e.preventDefault();
          const next = cards[cards.length - 1] || chipBtns[0] || barEntry();
          if (next) next.focus();
          return true;
        }
        if (e.key === "ArrowDown") {
          e.preventDefault();
          const clearEl = state.root.querySelector('[data-k="d-clear"]');
          if (clearEl) clearEl.focus();
          return true;
        }
      }

      if (cur.classList.contains("vera-tv2-gp")) {
        const i = cards.indexOf(cur);
        if (i < 0) return false;
        if (e.key === "ArrowRight") { e.preventDefault(); if (i + 1 < cards.length) cards[i + 1].focus(); return true; }
        if (e.key === "ArrowLeft") { e.preventDefault(); if (i > 0) cards[i - 1].focus(); return true; }
        if (e.key === "ArrowDown") {
          e.preventDefault();
          if (Math.floor(i / COLS) < Math.floor((cards.length - 1) / COLS)) {
            cards[Math.min(i + COLS, cards.length - 1)].focus();
          } else {
            const moreEl = state.root.querySelector('[data-k="d-more"]');
            if (moreEl) moreEl.focus();
          }
          return true;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          if (i >= COLS) cards[i - COLS].focus();
          else {
            const next = chipBtns[0] || barEntry();
            if (next) next.focus();
          }
          return true;
        }
      }
      return false;
    }

    function currentViewerSig() {
      if (VERA_TV2 && typeof VERA_TV2.viewerSig === "function") return VERA_TV2.viewerSig();
      const v = (typeof viewers !== "undefined" && viewers && typeof viewers.current === "function") ? viewers.current() : null;
      const vid = (v && v.id) ? String(v.id) : "";
      const guard = (typeof restrict !== "undefined" && restrict)
        ? restrict
        : (typeof parental !== "undefined" ? parental : null);
      const kidsAge = (guard && typeof guard.kidsAge === "function")
        ? Number(guard.kidsAge() || 0)
        : (isKidsViewer() ? 1 : 0);
      const unlocked = (guard && guard.unlocked) ? 1 : 0;
      return `${vid}|${kidsAge}|${unlocked}`;
    }

    function resetForViewer(vSig) {
      const prevSig = state.viewerSig;
      const accountChanged = !!prevSig && String(prevSig).split("|")[0] !== String(vSig).split("|")[0];
      state.viewerSig = vSig;
      hideDwell();
      state.reqSeq += 1;
      state.items = [];
      state.total = 0;
      state.page = 1;
      state.hasMore = false;
      state.loading = false;
      state.error = "";
      state.retryPage = 0;
      if (accountChanged || isKidsViewer()) {
        state.tmdbGenres = null;
      }
      if (state.context && state.context.kind === "mood") {
        const moodId = state.context.mood && state.context.mood.id;
        const st = (typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.moodsState === "function") ? veraSearch.moodsState() : null;
        const allowedCustom = st && Array.isArray(st.custom) ? st.custom.some((m) => m && m.id === moodId && (!isKidsViewer() || m.kidsSafe)) : false;
        const builtins = (typeof veraMood !== "undefined" && veraMood && Array.isArray(veraMood.BUILTIN_MOODS)) ? veraMood.BUILTIN_MOODS : [];
        const allowedBuiltin = builtins.some((m) => m && m.id === moodId && (isKidsViewer() ? m.kidsSafe : !m.kidsOnly));
        if (accountChanged || (moodId && !allowedCustom && !allowedBuiltin)) {
          state.context = null;
          state.filters = freshFilters();
          state.base = { tab: 0, sort: "popular", filters: freshFilters() };
          state.tab = 0;
          state.sort = "popular";
        }
      } else if (accountChanged || isKidsViewer()) {
        state.context = null;
        state.filters = freshFilters();
        state.base = { tab: 0, sort: "popular", filters: freshFilters() };
        state.tab = 0;
        state.sort = "popular";
      }
    }

    // 18+ switched since the page was loaded: it's loaded again, with the same choices
    function adultSwitched() {
      const on = VERA_TV2.adultOn();
      const was = state.adultOn;
      state.adultOn = on;
      return was !== undefined && was !== on;
    }

    function mount() {
      if (state.mounted) return;
      state.mounted = true;
      const vSig = currentViewerSig();
      if (adultSwitched() || (state.viewerSig && state.viewerSig !== vSig)) resetForViewer(vSig);
      state.viewerSig = vSig;
      state.root = document.createElement("div");
      state.root.className = "vera-tv2-browse vera-tv2-added";
      document.body.appendChild(state.root);
      document.documentElement.classList.add("vera-tv2-on-browse");
      if (!state.items.length && !state.loading && !state.retryPage) reload(true);
      else render();
    }

    function unmount() {
      hideDwell();
      state.reqSeq += 1;
      state.loading = false;
      state.mounted = false;
      document.documentElement.classList.remove("vera-tv2-on-browse");
      if (state.root) {
        if (typeof state.root._veraBrowseUnbind === "function") state.root._veraBrowseUnbind();
        state.root.remove();
        state.root = null;
      }
      state.dwellEl = null;
    }

    function open(rawSpec) {
      const ctx = normalizeOpenSpec(rawSpec);
      const nextFilters = cloneFilters(ctx && ctx.filters);
      const nextTab = (ctx && Number.isInteger(ctx.tab)) ? ctx.tab : 0;
      const nextSort = (ctx && ctx.sort) || "popular";
      state.context = ctx || null;
      state.rankForYou = !!(ctx?.mood?.rankForYou || ctx?.rankForYou);
      state.base = { tab: nextTab, sort: nextSort, filters: cloneFilters(nextFilters), rankForYou: state.rankForYou };
      state.tab = nextTab;
      state.sort = nextSort;
      state.filters = nextFilters;
      state.items = [];
      state.total = 0;
      state.page = 1;
      state.hasMore = false;
      state.error = "";
      state.retryPage = 0;
      state.needsTmdb = false;
      state.lastFocusKey = null;
      state.lastGridKey = null;
      state.viewerSig = currentViewerSig();
      if (currentRoute() === "discover") {
        const wasMounted = state.mounted;
        mount();
        if (wasMounted || !state.loading) reload(true);
      } else {
        location.hash = "#/discover";
      }
    }

    function openMood(mood) {
      if (!mood) return open(null);
      return open({
        ...mood,
        from: "Mood",
        kind: "mood",
        name: mood.name || mood.label || "Browse",
        color: mood.color || mood.light || "#e50914",
        line: mood.line || `${mood.name || mood.label || "Mood"} picks`,
      });
    }

    function openRow(spec) {
      if (!spec) return open(null);
      return open({
        from: "Row",
        kind: "row",
        ...spec,
        name: spec.name || spec.title || "Browse",
      });
    }

    function ensure() {
      if (!VERA_TV2.on() || currentRoute() !== "discover") {
        if (state.mounted) unmount();
        return;
      }
      if (!state.mounted) { mount(); return; }
      const vSig = currentViewerSig();
      if (adultSwitched() || (state.viewerSig && state.viewerSig !== vSig)) {
        resetForViewer(vSig);
        reload(true);
      } else {
        state.viewerSig = vSig;
      }
    }

    function teardown() {
      unmount();
      state.reqSeq += 1;
      state.context = null;
      state.items = [];
      state.page = 1;
      state.hasMore = false;
      state.loading = false;
      state.error = "";
      state.retryPage = 0;
      state.needsTmdb = false;
      state.filters = freshFilters();
      state.base = { tab: 0, sort: "popular", filters: freshFilters() };
      state.tab = 0;
      state.sort = "popular";
    }

    VERA_TV2.register("browse", {
      ensure,
      teardown,
      onHash: ensure,
      onKeyDown,
      open,
      openContext: open,
      openMood,
      openRow,
      openFilterDrawer,
      state,
      _test: { buildChips, removeChip, resetToBase, clearAllFilters, filterLocalItems, countLabel, yearsLabel, reload, render, parseDiscoverHref, normalizeOpenSpec, toSearchGenres },
    });
  })();
}
