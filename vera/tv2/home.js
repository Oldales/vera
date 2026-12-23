// Vera TV2: Home screen
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
  (() => {
    const POSTER_CLOSED_W = 173; // 260 / 1.5
    const POSTER_OPEN_W = 462;   // 693 / 1.5
    const CW_CARD_W = 317;       // 476 / 1.5
    const AIR_CARD_W = 265;      // 398 / 1.5
    const SEEALL_W = 120;        // 180 / 1.5
    const MOOD_DEFAULT_W = 136;
    const TRACK_GAP = 11;        // 16 / 1.5
    const NAV_HEIGHT = 61;       // 92 / 1.5
    const HERO_ROTATE_MS = VERA_TV2._parts.HOME_HERO_ROTATE_MS || 9000;
    const FOREIGN_OVERLAYS = '.vera-tv2-who, .dxe-theatre, .dxe-who, .dxe-modal, .dxtv-modal, [class*="modal-container"], [class*="nav-menu-container"]';

    const handledEvents = new WeakSet();
    let listenersBound = false;
    let lastHomeFocus = null;
    let lastHomeViewerSig = "";
    let suppressFocusIn = false;

    const holdUnbinds = new Set();
    const enterGuards = new Map();
    const tabIndexWas = new Map();

    function currentViewerId() {
      try {
        if (typeof viewers !== "undefined" && viewers && typeof viewers.current === "function") {
          const cur = viewers.current();
          if (cur && cur.id) return cur.id;
        }
      } catch (_) {}
      return null;
    }

    function isKidsMode() {
      try {
        if (typeof viewers !== "undefined" && viewers && typeof viewers.current === "function") {
          const cur = viewers.current();
          if (cur && cur.kids) return true;
        }
        if (typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" && restrict.kidsAge()) {
          return true;
        }
      } catch (_) {}
      return false;
    }

    function currentViewerSig() {
      if (VERA_TV2 && typeof VERA_TV2.viewerSig === "function") return VERA_TV2.viewerSig();
      const vid = currentViewerId();
      const guard = (typeof restrict !== "undefined" && restrict)
        ? restrict
        : (typeof parental !== "undefined" ? parental : null);
      const kidsAge = (guard && typeof guard.kidsAge === "function")
        ? Number(guard.kidsAge() || 0)
        : (isKidsMode() ? 1 : 0);
      const unlocked = (guard && guard.unlocked) ? 1 : 0;
      return `${vid}|${kidsAge}|${unlocked}`;
    }

    function setTabIndex(el, value) {
      if (!el) return;
      if (!tabIndexWas.has(el)) tabIndexWas.set(el, el.getAttribute ? el.getAttribute("tabindex") : null);
      el.tabIndex = value;
    }

    function routeIsBoard() {
      if (typeof currentRoute === "function") return currentRoute() === "board";
      const h = (typeof location !== "undefined" && location.hash) || "#/";
      const seg = h.replace(/^#\/?/, "").split(/[/?]/)[0];
      return !seg || seg === "board";
    }

    function goHref(pathOrHash) {
      if (!pathOrHash) return;
      const clean = String(pathOrHash).replace(/^#/, "");
      if (typeof navigate === "function") navigate(clean);
      else if (typeof location !== "undefined") location.hash = "#" + clean;
    }

    function boardContent() {
      return document.querySelector('#app [class*="board-content-"]:not([class*="board-content-container"])')
        || document.querySelector('[class*="board-content-"]:not([class*="board-content-container"])');
    }

    function navBar() {
      const pick = typeof VERA_TV2.pickVisible === "function" ? VERA_TV2.pickVisible : (s) => document.querySelector(s);
      return pick('#app [class*="main-nav-bars-container"] > nav[class*="horizontal-nav-bar"]')
        || pick('nav[class*="horizontal-nav-bar"]');
    }

    function navTabsContainer() {
      const pick = typeof VERA_TV2.pickVisible === "function" ? VERA_TV2.pickVisible : (s) => document.querySelector(s);
      return pick('#app nav[class*="vertical-nav-bar"]')
        || pick('nav[class*="vertical-nav-bar"]');
    }

    function isShown(el) {
      if (!el || !el.isConnected) return false;
      if (el.hidden || el.hasAttribute("data-dx-off") || el.classList.contains("dx-row-off")) return false;
      if (el.style && el.style.display === "none") return false;
      return true;
    }

    function hasBlockingOverlay() {
      if (VERA_TV2.hasModal && VERA_TV2.hasModal()) return true;
      return !!document.querySelector(FOREIGN_OVERLAYS);
    }

    function isEditableTarget(el) {
      if (!el || !el.tagName) return false;
      if (el.isContentEditable) return true;
      const tag = el.tagName.toUpperCase();
      if (tag === "TEXTAREA") return true;
      if (tag === "INPUT" && !el.readOnly && !/^(button|checkbox|radio|submit|reset)$/i.test(el.type || "")) return true;
      return false;
    }

    function safeFocus(el) {
      if (!el || typeof el.focus !== "function") return;
      try { el.focus({ preventScroll: true }); } catch (_) { try { el.focus(); } catch (__) {} }
    }

    function hasCustomHomeOrder() {
      try {
        if (typeof homeLayout !== "undefined" && homeLayout && typeof homeLayout.active === "function" && homeLayout.active()) {
          const data = typeof homeLayout.data === "function" ? homeLayout.data() : null;
          if (data && Array.isArray(data.order) && data.order.length > 0) return true;
        }
      } catch (_) {}
      return false;
    }

    function rowTitleText(row) {
      if (!row) return "";
      const el = row.querySelector('[class*="header-container"] [class*="title-container"] [class*="title-"], [class*="header-container"] [class*="title-container"], .dxe-airing-head h2, .vera-tv2-rowh h2, h2');
      return (el && el.textContent ? el.textContent : "").trim();
    }

    function isCwRow(row) { return !!(row && row.matches && row.matches('[class*="continue-watching-row"]')); }
    function isAiringRow(row) { return !!(row && row.classList && row.classList.contains("dxe-airing")); }
    function isMoodsRow(row) { return !!(row && row.classList && row.classList.contains("vera-tv2-moods-row")); }
    function isMyListRow(row) {
      if (!row) return false;
      if ((row.classList && row.classList.contains("dxe-foryou")) || (row.dataset && row.dataset.veraForYou)) return false;
      if (row.classList && row.classList.contains("dxe-mylist")) return true;
      return /^my\s+list$/i.test(rowTitleText(row));
    }
    function isPosterRow(row) {
      return !!(row && !isCwRow(row) && !isAiringRow(row) && !isMoodsRow(row) && row.matches && row.matches('[class*="meta-row"]'));
    }

    function canonicalRowSlot(row, domIndex) {
      if (isAiringRow(row)) return { order: 10, id: "air" };
      if (isCwRow(row)) return { order: 20, id: "cw" };
      if (isMoodsRow(row)) return { order: 30, id: "moods" };
      if (row && row.dataset && row.dataset.veraTv2MoodPin) {
        const pinIdx = Math.max(0, Math.min(8, Number(row.dataset.veraTv2PinIdx) || 0));
        return { order: 31 + pinIdx, id: `mood-${row.dataset.veraTv2MoodPin}` };
      }
      if (isMyListRow(row)) return { order: 40, id: "mylist" };

      const forYouKind = row && row.dataset && row.dataset.veraForYou;
      if (forYouKind === "fresh") return { order: 65, id: "new-for-you" };
      if (forYouKind === "list") return { order: 50, id: "for-you" };

      const titleEl = row && row.querySelector ? row.querySelector('[class*="title-container"] > [class*="title-"], [class*="header-container"] [class*="title-container"] [class*="title-"]') : null;
      const title = String((titleEl && titleEl.dataset && titleEl.dataset.dxName) || rowTitleText(row)).trim().toLowerCase();
      if (/^new\s+for\s+you\b/.test(title)) return { order: 65, id: "new-for-you" };
      if (/^films?\s+for\s+you\b|^movies?\s+for\s+you\b/.test(title)) return { order: 50, id: "films-for-you" };
      if (/^(series|shows?)\s+for\s+you\b/.test(title)) return { order: 60, id: "series-for-you" };
      if (row && row.classList && row.classList.contains("dxe-foryou")) return { order: 50, id: "for-you" };
      if (/anime\s+airing|airing\s+now.*anime|anime.*airing/i.test(title)) return { order: 70, id: "anime-airing" };
      if (/^popular\s*(?:[-–—]\s*)?(?:films?|movies?)\b/i.test(title)) return { order: 80, id: "popular-films" };
      const slug = title.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || `row-${domIndex}`;
      return { order: 100 + domIndex, id: `cat-${slug}` };
    }

    function applyCanonicalOrder(content) {
      if (!content) return;
      const customOrder = hasCustomHomeOrder();
      const children = [...content.children];
      const heroEl = content.querySelector(":scope > .dx-hero");
      if (heroEl) {
        const want = customOrder ? "-10" : "0";
        if (heroEl.style.order !== want) heroEl.style.order = want;
        heroEl.dataset.veraTv2Order = want;
      }
      children.forEach((child, idx) => {
        if (child.classList.contains("dx-hero")) return;
        const isRow = isAiringRow(child) || isCwRow(child) || isMoodsRow(child) || (child.matches && child.matches('[class*="board-row"], [class*="meta-row"]'));
        if (!isRow) return;
        const slot = canonicalRowSlot(child, idx);
        if (!child.dataset.veraTv2Row) {
          // Two addons can have a row with the same name. The place on the page isn't used: it changes between visits
          let id = slot.id;
          for (let n = 2; children.some((c) => c.dataset.veraTv2Row === id); n++) id = `${slot.id}-${n}`;
          child.dataset.veraTv2Row = id;
        }
        if (customOrder) {
          if (isAiringRow(child)) { child.style.order = "-9"; child.dataset.veraTv2Order = "-9"; }
          else if (isCwRow(child)) { child.style.order = "-8"; child.dataset.veraTv2Order = "-8"; }
          else if (isMoodsRow(child)) { child.style.order = "-7"; child.dataset.veraTv2Order = "-7"; }
          else if (isMyListRow(child)) { child.style.order = "-6"; child.dataset.veraTv2Order = "-6"; }
          else if (child.classList.contains("dxe-foryou") || (child.dataset && child.dataset.veraForYou)) { child.style.order = "-5"; child.dataset.veraTv2Order = "-5"; }
          else if (child.dataset.veraTv2MoodPin) {
            const pOrd = String(-4 + Math.min(3, Number(child.dataset.veraTv2PinIdx) || 0));
            child.style.order = pOrd;
            child.dataset.veraTv2Order = pOrd;
          } else if (child.dataset.veraTv2Order) {
            child.style.order = "";
            delete child.dataset.veraTv2Order;
          }
          return;
        }
        const ord = String(slot.order);
        if (child.style.order !== ord) child.style.order = ord;
        child.dataset.veraTv2Order = ord;
      });
    }

    function trackOf(row) {
      if (!row) return null;
      return row.querySelector(':scope > [class*="meta-items-container"], :scope > .dxe-airing-track, :scope > .vera-tv2-moods-track');
    }

    function isTrackItemVisible(el) {
      if (!el || el.nodeType !== 1) return false;
      if (el.hidden || el.hasAttribute("data-dx-off") || el.classList.contains("dx-row-off")) return false;
      if (el.style && el.style.display === "none") return false;
      return true;
    }

    function trackItems(track) {
      if (!track) return [];
      return [...track.children].filter((el) => {
        if (!isTrackItemVisible(el)) return false;
        if (el.classList.contains("vera-tv2-seeall") || el.classList.contains("vera-tv2-mood") || el.classList.contains("dxe-air")) return true;
        return !!(el.matches && el.matches('[class*="meta-item-container"]'));
      });
    }

    function focusTargetOf(item) {
      if (!item) return null;
      if (item.matches && item.matches("button, a[href], .vera-tv2-mood, .vera-tv2-seeall, .dxe-air")) return item;
      return item.querySelector('a[class*="meta-item-link"], a[href], button, [tabindex]') || item;
    }

    function itemOfFocus(el) {
      if (!el || !el.closest) return null;
      return el.closest('.vera-tv2-mood, .vera-tv2-seeall, .dxe-air, [class*="meta-item-container"]') || null;
    }

    function getHomeRows(content = boardContent()) {
      if (!content) return [];
      const rows = [...content.children].filter((el) => {
        if (!isShown(el) || el.classList.contains("dx-hero")) return false;
        const isRow = isAiringRow(el) || isCwRow(el) || isMoodsRow(el) || (el.matches && el.matches('[class*="board-row"], [class*="meta-row"]'));
        if (!isRow) return false;
        const track = trackOf(el);
        return !!(track && trackItems(track).length > 0);
      });
      const indexMap = new Map(rows.map((r, i) => [r, i]));
      return rows.sort((a, b) => {
        const oa = Number(a.style && a.style.order !== "" ? a.style.order : (a.dataset.veraTv2Order || 0));
        const ob = Number(b.style && b.style.order !== "" ? b.style.order : (b.dataset.veraTv2Order || 0));
        if (oa !== ob) return oa - ob;
        return (indexMap.get(a) || 0) - (indexMap.get(b) || 0);
      });
    }

    function isPosterItem(sib) {
      if (!sib || !sib.classList) return false;
      if (sib.classList.contains("vera-tv2-cw") || sib.classList.contains("vera-tv2-air") || sib.classList.contains("dxe-air") || sib.classList.contains("vera-tv2-mood") || sib.classList.contains("vera-tv2-seeall")) {
        return false;
      }
      if (sib.classList.contains("vera-tv2-poster")) return true;
      return !!(sib.matches && sib.matches('[class*="meta-item-container"]') && !sib.closest('[class*="continue-watching-row"]'));
    }

    function settledWidth(sib, isSelected) {
      if (isPosterItem(sib)) return isSelected ? POSTER_OPEN_W : POSTER_CLOSED_W;
      if (sib && sib.offsetWidth > 0) return sib.offsetWidth;
      if (sib && sib.classList) {
        if (sib.classList.contains("vera-tv2-cw") || (sib.closest && sib.closest('[class*="continue-watching-row"]'))) return CW_CARD_W;
        if (sib.classList.contains("vera-tv2-air") || sib.classList.contains("dxe-air")) return AIR_CARD_W;
        if (sib.classList.contains("vera-tv2-seeall")) return SEEALL_W;
        if (sib.classList.contains("vera-tv2-mood")) return MOOD_DEFAULT_W;
      }
      return POSTER_CLOSED_W;
    }

    function readTrackMetrics(track) {
      let gap = TRACK_GAP;
      let padLeft = 5;
      let padRight = 51;
      try {
        if (typeof getComputedStyle === "function") {
          const cs = getComputedStyle(track);
          const g = parseFloat(cs.columnGap || cs.gap);
          if (Number.isFinite(g) && g >= 0) gap = g;
          const pl = parseFloat(cs.paddingLeft);
          if (Number.isFinite(pl) && pl >= 0) padLeft = pl;
          const pr = parseFloat(cs.paddingRight);
          if (Number.isFinite(pr) && pr >= 0) padRight = pr;
        }
      } catch (_) {}
      const clientW = track.clientWidth > 0 ? track.clientWidth : 1234;
      const visible = Math.max(1, clientW - padLeft - padRight);
      return { gap, padLeft, padRight, visible };
    }

    function placeTrack(track, el, instant = false) {
      if (!track || !el) return 0;
      const items = trackItems(track);
      if (!items.length) return 0;

      for (const sib of items) {
        if (isPosterItem(sib)) sib.classList.toggle("vera-tv2-open", sib === el);
      }

      const { gap, visible } = readTrackMetrics(track);
      let target = 0;
      let end = 0;
      let before = true;
      for (const sib of items) {
        if (sib === el) before = false;
        const w = settledWidth(sib, sib === el);
        if (before) target += w + gap;
        end += w + gap;
      }
      const maxScroll = Math.max(0, end - gap - visible);
      target = Math.max(0, Math.min(target, maxScroll));
      track.dataset.target = String(Math.round(target));

      const reduced = !!(VERA_TV2.isReducedMotion && VERA_TV2.isReducedMotion());
      if (instant || reduced) {
        track.classList.add("vera-tv2-snap");
        if (track.style && track.style.setProperty) track.style.setProperty("scroll-behavior", "auto", "important");
        else if (track.style) track.style.scrollBehavior = "auto";
        track.scrollLeft = target;
        return target;
      }

      if (typeof el.getBoundingClientRect === "function" && typeof track.getBoundingClientRect === "function") {
        const cardRect = el.getBoundingClientRect();
        const vpRect = track.getBoundingClientRect();
        if (vpRect && vpRect.width > 0 && cardRect && (cardRect.width > 0 || cardRect.left !== 0 || cardRect.right !== 0)) {
          const cardRight = isPosterItem(el) ? cardRect.left + POSTER_OPEN_W : cardRect.right;
          const over = cardRight - vpRect.right + 5;
          const under = cardRect.left - vpRect.left - 5;
          if (over > 0 || under < 0) {
            track.classList.add("vera-tv2-snap");
            if (track.style && track.style.setProperty) track.style.setProperty("scroll-behavior", "auto", "important");
            else if (track.style) track.style.scrollBehavior = "auto";
            track.scrollLeft = Math.max(0, (track.scrollLeft || 0) + (over > 0 ? over : under));
          }
        }
      }

      track.classList.remove("vera-tv2-snap");
      if (track.style && track.style.setProperty) track.style.setProperty("scroll-behavior", "smooth", "important");
      else if (track.style) track.style.scrollBehavior = "smooth";
      track.scrollLeft = target;
      return target;
    }

    function scrollBoardTo(top, instant) {
      const content = boardContent();
      if (!content) return;
      const y = Math.max(0, Math.round(top));
      const reduced = instant || !!(VERA_TV2.isReducedMotion && VERA_TV2.isReducedMotion());
      if (typeof content.scrollTo === "function") {
        try {
          content.scrollTo({ top: y, behavior: reduced ? "auto" : "smooth" });
          return;
        } catch (_) {}
      }
      content.scrollTop = y;
    }

    function clearOpenPosters(except) {
      const content = boardContent();
      if (!content) return;
      content.querySelectorAll(".vera-tv2-open").forEach((el) => {
        if (el !== except && !el.classList.contains("vera-tv2-held")) {
          el.classList.remove("vera-tv2-open");
        }
      });
    }

    function homeNavTab() {
      const tabs = navTabsContainer();
      if (tabs) {
        const home = tabs.querySelector('a[href="#/"], a.selected, a[href]');
        if (home) return home;
      }
      const nav = navBar();
      return nav ? nav.querySelector('a[href="#/"], a[href], [tabindex="0"], button') : null;
    }

    function headerControls() {
      const controls = [];
      const tabs = navTabsContainer();
      if (tabs) {
        for (const a of tabs.querySelectorAll('a[href]')) {
          if (isShown(a)) controls.push(a);
        }
      }
      const nav = navBar();
      if (nav) {
        for (const el of nav.querySelectorAll('.vera-tv2-profiles, [class*="nav-menu-popup-label"], [class*="buttons-container"] > [tabindex="0"], [class*="buttons-container"] > button')) {
          if (isShown(el) && !controls.includes(el)) controls.push(el);
        }
      }
      return controls;
    }

    function isInHeader(el) {
      return !!(el && el.closest && el.closest('nav[class*="horizontal-nav-bar"], nav[class*="vertical-nav-bar"]'));
    }

    const billboard = VERA_TV2._parts.createHomeBillboard({
      routeIsBoard,
      boardContent,
      navBar,
      hasBlockingOverlay,
      safeFocus,
    });

    let cards = null;
    const moods = VERA_TV2._parts.createHomeMoods({
      isKidsMode,
      currentViewerId,
      currentViewerSig,
      routeIsBoard,
      goHref,
      boardContent,
      safeFocus,
      holdUnbinds,
      stopHeroTimer: billboard.stopHeroTimer,
      syncHeroTimer: billboard.syncHeroTimer,
      enhanceRows: (content) => cards.enhanceRows(content),
      applyCanonicalOrder,
    });

    cards = VERA_TV2._parts.createHomeCards({
      currentViewerId,
      routeIsBoard,
      goHref,
      boardContent,
      isShown,
      hasBlockingOverlay,
      isCwRow,
      isAiringRow,
      isMoodsRow,
      isMyListRow,
      isPosterRow,
      isPosterItem,
      rowTitleText,
      trackOf,
      isTrackItemVisible,
      trackItems,
      focusTargetOf,
      getHomeRows,
      setTabIndex,
      holdUnbinds,
      enterGuards,
      safeFocus,
      focusHomeItem,
      focusBillboardButton,
      activeHeroButton: billboard.activeHeroButton,
      homeNavTab,
      stopHeroTimer: billboard.stopHeroTimer,
      syncHeroTimer: billboard.syncHeroTimer,
      findMoodById: moods.findMoodById,
      getPinnedRowMood: moods.getPinnedRowMood,
      openMood: moods.openMood,
    });

    const homeFocus = VERA_TV2._parts.createHomeFocus({
      routeIsBoard,
      boardContent,
      currentViewerSig,
      hasBlockingOverlay,
      getHomeRows,
      trackOf,
      trackItems,
      itemOfFocus,
      focusTargetOf,
      focusHomeItem,
      focusBillboardButton,
      heroElement: billboard.heroElement,
      activeHeroButton: billboard.activeHeroButton,
      getLastHeroBtnKind: billboard.getLastHeroBtnKind,
    });

    function focusHomeItem(target, instant = false) {
      if (!target) return;
      const item = itemOfFocus(target);
      const track = item && item.parentElement;
      const row = item && item.closest && item.closest(".vera-tv2-row, .dxe-airing, .vera-tv2-moods-row, [class*='meta-row']");
      clearOpenPosters(item);
      if (typeof preview !== "undefined" && preview && typeof preview.close === "function") {
        try { preview.close(true); } catch (_) {}
      }
      suppressFocusIn = true;
      try { safeFocus(target); } finally { suppressFocusIn = false; }
      lastHomeFocus = target;
      homeFocus.note(target);
      billboard.setInRows(true);
      if (item) cards.hydrateWithNeighbours(item);
      if (track && item) placeTrack(track, item, instant);
      if (row) {
        const y = Math.max(0, (row.offsetTop || 0) - (NAV_HEIGHT + 13));
        scrollBoardTo(y, instant);
      }
    }

    function focusBillboardButton(btn, instant = false) {
      if (!btn) return;
      clearOpenPosters(null);
      billboard.setLastHeroBtnKind(btn.classList && btn.classList.contains("dx-btn-secondary") ? "secondary" : "primary");
      safeFocus(btn);
      lastHomeFocus = btn;
      homeFocus.note(btn);
      scrollBoardTo(0, instant);
      billboard.setInRows(false);
    }

    function recordRowLeave(el) {
      const item = itemOfFocus(el);
      if (!item) return;
      const row = item.closest && item.closest(".vera-tv2-row, .dxe-airing, .vera-tv2-moods-row, [class*='meta-row']");
      const track = item.parentElement;
      if (!row || !track) return;
      const idx = trackItems(track).indexOf(item);
      if (idx >= 0 && row.dataset.veraTv2Row && VERA_TV2.rowMemory) {
        VERA_TV2.rowMemory.leave(row.dataset.veraTv2Row, idx);
      }
    }

    function enterRow(row, instant = false, leavingEl = null) {
      if (!row) return false;
      const track = trackOf(row);
      const items = trackItems(track);
      if (!items.length) return false;
      const rowId = row.dataset.veraTv2Row || "";
      const wantIdx = VERA_TV2.rowMemory ? VERA_TV2.rowMemory.enter(rowId, 0) : 0;
      if (leavingEl) recordRowLeave(leavingEl);
      const clampedIdx = Math.max(0, Math.min(items.length - 1, Number(wantIdx) || 0));
      const target = focusTargetOf(items[clampedIdx]);
      if (!target) return false;
      focusHomeItem(target, instant);
      return true;
    }

    function onBack() {
      if (!VERA_TV2.on() || !routeIsBoard() || hasBlockingOverlay()) return false;
      homeFocus.pressed(); // the native Back sends no key
      const active = document.activeElement;
      const inHeader = isInHeader(active);
      const item = itemOfFocus(active);
      const inRow = !!(item && item.closest && item.closest(".vera-tv2-row, .dxe-airing, .vera-tv2-moods-row, [class*='board-row'], [class*='meta-row']"));

      if (inRow) {
        recordRowLeave(active);
        const playBtn = billboard.activeHeroButton("primary");
        if (playBtn) {
          focusBillboardButton(playBtn, false);
        } else {
          const tab = homeNavTab();
          if (tab) safeFocus(tab);
          billboard.setInRows(false);
        }
        return true;
      }

      if (!inHeader) {
        const tab = homeNavTab();
        if (tab) { safeFocus(tab); return true; }
      }

      billboard.openLeaveDialog(inHeader ? active : homeNavTab());
      return true;
    }

    function isBackKey(e) {
      return e.key === "Escape" || e.key === "GoBack" || e.key === "BrowserBack" || e.keyCode === 4
        || (e.key === "Backspace" && !isEditableTarget(e.target));
    }

    function stopEvent(e) {
      if (typeof e.preventDefault === "function") e.preventDefault();
      if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
      else if (typeof e.stopPropagation === "function") e.stopPropagation();
    }

    function handleHomeModalKey(e) {
      const modal = document.querySelector(".vera-tv2-modal.vera-tv2-hold, .vera-tv2-modal.vera-tv2-leave");
      if (!modal) return false;
      if (isBackKey(e)) {
        handledEvents.add(e);
        stopEvent(e);
        VERA_TV2.closeTopModal();
        return true;
      }
      if (modal.classList.contains("vera-tv2-hold") && (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        handledEvents.add(e);
        stopEvent(e);
        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          const rows = [...modal.querySelectorAll(".vera-tv2-row")];
          if (!rows.length) return true;
          const idx = rows.indexOf(document.activeElement);
          const next = idx < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, idx + (e.key === "ArrowDown" ? 1 : -1)));
          safeFocus(rows[next]);
        }
        return true;
      }
      if (modal.classList.contains("vera-tv2-leave") && (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown")) {
        handledEvents.add(e);
        stopEvent(e);
        const btns = [...modal.querySelectorAll(".vera-tv2-btn")];
        if (!btns.length) return true;
        const idx = btns.indexOf(document.activeElement);
        const dir = (e.key === "ArrowRight" || e.key === "ArrowDown") ? 1 : -1;
        const next = idx < 0 ? 0 : Math.max(0, Math.min(btns.length - 1, idx + dir));
        safeFocus(btns[next]);
        return true;
      }
      return false;
    }

    function handleKeyDown(e) {
      if (!e || handledEvents.has(e)) return false;
      if (!VERA_TV2.on() || !routeIsBoard()) return false;
      homeFocus.pressed();
      if (VERA_TV2.hasModal && VERA_TV2.hasModal()) return handleHomeModalKey(e);
      if (hasBlockingOverlay()) return false;
      if (e.ctrlKey || e.metaKey || e.altKey || isEditableTarget(e.target)) return false;

      if (isBackKey(e)) {
        handledEvents.add(e);
        stopEvent(e);
        return onBack();
      }

      const key = e.key;
      if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "ArrowUp" && key !== "ArrowDown") return false;

      const active = document.activeElement;
      const h = billboard.heroElement();
      const rows = getHomeRows();

      if (isInHeader(active)) {
        handledEvents.add(e);
        stopEvent(e);
        if (key === "ArrowLeft" || key === "ArrowRight") {
          const controls = headerControls();
          const i = controls.indexOf(active);
          if (i >= 0) {
            const next = controls[i + (key === "ArrowRight" ? 1 : -1)];
            if (next) safeFocus(next);
          }
          return true;
        }
        if (key === "ArrowDown") {
          if (lastHomeFocus && lastHomeFocus.isConnected && !isInHeader(lastHomeFocus)) {
            if (h && h.contains(lastHomeFocus)) focusBillboardButton(lastHomeFocus, false);
            else focusHomeItem(lastHomeFocus, false);
          } else if (!homeFocus.goToSpot(true)) {
            const play = billboard.activeHeroButton("primary");
            if (play) focusBillboardButton(play, false);
            else if (rows[0]) enterRow(rows[0], false);
          }
        }
        return true;
      }

      if (h && active && h.contains(active)) {
        handledEvents.add(e);
        stopEvent(e);
        if (key === "ArrowLeft" || key === "ArrowRight") {
          const slide = billboard.activeHeroSlide(h);
          const btns = slide ? [...slide.querySelectorAll(".dx-btn")] : [];
          const i = btns.indexOf(active);
          if (i >= 0) {
            const next = btns[i + (key === "ArrowRight" ? 1 : -1)];
            if (next) focusBillboardButton(next, false);
          }
          return true;
        }
        if (key === "ArrowUp") {
          const tab = homeNavTab();
          if (tab) safeFocus(tab);
          return true;
        }
        if (key === "ArrowDown") {
          if (rows[0]) enterRow(rows[0], false);
          return true;
        }
        return true;
      }

      const item = itemOfFocus(active);
      const currentRow = item && item.closest && rows.find((r) => r.contains(item));
      if (currentRow) {
        handledEvents.add(e);
        stopEvent(e);
        const track = trackOf(currentRow);
        const items = trackItems(track);
        const idx = items.indexOf(item);

        if (key === "ArrowLeft" || key === "ArrowRight") {
          const nextIdx = idx + (key === "ArrowRight" ? 1 : -1);
          if (nextIdx < 0 || nextIdx >= items.length) return true;
          const target = focusTargetOf(items[nextIdx]);
          if (target) focusHomeItem(target, false);
          return true;
        }

        const rowIdx = rows.indexOf(currentRow);
        if (key === "ArrowDown") {
          if (rowIdx + 1 < rows.length) {
            if (typeof homeRows !== "undefined" && homeRows && typeof homeRows.ahead === "function") {
              try { homeRows.ahead(rowIdx + 1); } catch (_) {}
            }
            enterRow(rows[rowIdx + 1], false, active);
          }
          return true;
        }
        if (key === "ArrowUp") {
          if (rowIdx > 0) {
            enterRow(rows[rowIdx - 1], false, active);
          } else {
            recordRowLeave(active);
            const btn = billboard.activeHeroButton(billboard.getLastHeroBtnKind());
            if (btn) focusBillboardButton(btn, false);
            else {
              const tab = homeNavTab();
              if (tab) safeFocus(tab);
              billboard.setInRows(false);
            }
          }
          return true;
        }
        return true;
      }

      if (!active || active === document.body || active === document.documentElement) {
        handledEvents.add(e);
        stopEvent(e);
        homeFocus.goToSpot(true);
        return true;
      }

      return false;
    }

    function handleFocusIn(e) {
      if (suppressFocusIn || !VERA_TV2.on() || !routeIsBoard() || hasBlockingOverlay()) return;
      const target = e.target;
      if (!target || target.nodeType !== 1) return;
      const h = billboard.heroElement();
      if (h && h.contains(target)) {
        if (target.classList && target.classList.contains("dx-btn-secondary")) billboard.setLastHeroBtnKind("secondary");
        else if (target.classList && target.classList.contains("dx-btn-primary")) billboard.setLastHeroBtnKind("primary");
        lastHomeFocus = target;
        homeFocus.note(target);
        clearOpenPosters(null);
        billboard.setInRows(false);
        return;
      }
      const item = itemOfFocus(target);
      if (item && boardContent() && boardContent().contains(item)) {
        const track = item.parentElement;
        lastHomeFocus = target;
        homeFocus.note(target);
        clearOpenPosters(item);
        billboard.setInRows(true);
        cards.hydrateWithNeighbours(item);
        if (track && track.classList && track.classList.contains("vera-tv2-track")) {
          placeTrack(track, item, false);
        }
      }
    }

    function handleVisibility() {
      if (VERA_TV2.on()) billboard.syncHeroTimer();
    }

    function bindListeners() {
      if (listenersBound) return;
      listenersBound = true;
      window.addEventListener("keydown", handleKeyDown, true);
      document.addEventListener("focusin", handleFocusIn, true);
      document.addEventListener("visibilitychange", handleVisibility);
    }

    function unbindListeners() {
      if (!listenersBound) return;
      listenersBound = false;
      window.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("focusin", handleFocusIn, true);
      document.removeEventListener("visibilitychange", handleVisibility);
    }

    // Stremio replaces rows and cards: the ones it took out are let go
    function pruneDetached() {
      for (const unbind of [...holdUnbinds]) {
        if (unbind._el && !unbind._el.isConnected) { unbind(); holdUnbinds.delete(unbind); }
      }
      for (const [target, guard] of [...enterGuards]) {
        if (target.isConnected) continue;
        target.removeEventListener("keydown", guard);
        delete target.dataset.veraTv2EnterGuard;
        enterGuards.delete(target);
      }
      for (const el of [...tabIndexWas.keys()]) {
        if (!el.isConnected) tabIndexWas.delete(el);
      }
    }

    function ensure() {
      if (!VERA_TV2.on()) return;
      bindListeners();
      pruneDetached();
      if (!routeIsBoard()) {
        homeFocus.stop();
        billboard.stopHeroTimer();
        billboard.setInRows(false);
        return;
      }
      const content = boardContent();
      if (!content) return;
      const vSig = currentViewerSig();
      if (lastHomeViewerSig && lastHomeViewerSig !== vSig) {
        if (VERA_TV2.moodsUi) VERA_TV2.moodsUi.clearUndoTimer();
        moods.resetPinnedState(content, vSig);
        if (document.querySelector(".vera-tv2-modal.vera-tv2-cm, .vera-tv2-modal.vera-tv2-hold, .vera-tv2-modal.vera-tv2-undo")) {
          VERA_TV2.closeAllModals();
        }
        homeFocus.forget();
        lastHomeFocus = null;
      }
      lastHomeViewerSig = vSig;
      content.classList.add("vera-tv2-home");
      billboard.enhanceBillboard();
      moods.ensureMoodsRow(content);
      moods.syncPinnedMoodRows(content);
      cards.enhanceRows(content);
      applyCanonicalOrder(content);
      if (typeof homeLayout !== "undefined" && homeLayout && typeof homeLayout.active === "function" && homeLayout.active()) {
        if (typeof homeLayout.apply === "function") homeLayout.apply();
        if (typeof filterRows === "function") filterRows();
      }
      homeFocus.settle();
      billboard.syncHeroTimer();
    }

    function onHash() {
      if (!routeIsBoard()) {
        billboard.stopHeroTimer();
        lastHomeFocus = null;
        clearOpenPosters(null);
        billboard.setInRows(false);
      } else {
        ensure();
      }
    }

    function teardown() {
      billboard.cleanup();
      homeFocus.forget();
      unbindListeners();
      if (VERA_TV2.moodsUi) VERA_TV2.moodsUi.clearUndoTimer();
      moods.resetPinnedState(null, "");
      lastHomeViewerSig = "";
      lastHomeFocus = null;
      document.documentElement.classList.remove("vera-tv2-inrows");
      const nav = navBar();
      if (nav) nav.classList.remove("vera-tv2-nav-solid");
      const content = boardContent();
      if (content) {
        content.classList.remove("vera-tv2-home");
        content.querySelectorAll(".vera-tv2-added").forEach((el) => el.remove());
        for (const el of content.querySelectorAll("[data-vera-tv2-order]")) {
          el.style.order = "";
          delete el.dataset.veraTv2Order;
        }
        for (const el of content.querySelectorAll("[data-vera-tv2-row]")) delete el.dataset.veraTv2Row;
        for (const el of content.querySelectorAll(".vera-tv2-track")) {
          el.classList.remove("vera-tv2-track", "vera-tv2-snap");
          if (el.style && el.style.removeProperty) el.style.removeProperty("scroll-behavior");
          delete el.dataset.target;
        }
        for (const el of content.querySelectorAll(".vera-tv2-row, .vera-tv2-poster, .vera-tv2-cw, .vera-tv2-air, .vera-tv2-open, .vera-tv2-held, .vera-tv2-focus")) {
          el.classList.remove("vera-tv2-row", "vera-tv2-poster", "vera-tv2-cw", "vera-tv2-air", "vera-tv2-open", "vera-tv2-held", "vera-tv2-focus");
        }
        for (const el of content.querySelectorAll("[data-vera-tv2-art]")) delete el.dataset.veraTv2Art;
        for (const el of content.querySelectorAll("[data-vera-tv2-watched]")) delete el.dataset.veraTv2Watched;
      }
      for (const unbind of [...holdUnbinds]) { try { unbind(); } catch (_) {} }
      holdUnbinds.clear();
      moods.clearMoodHoldUnbinds();
      for (const [target, guard] of enterGuards) {
        target.removeEventListener("keydown", guard);
        if (target.dataset) delete target.dataset.veraTv2EnterGuard;
      }
      enterGuards.clear();
      for (const [el, was] of tabIndexWas) {
        if (was === null || was === undefined) el.removeAttribute("tabindex");
        else el.setAttribute("tabindex", was);
      }
      tabIndexWas.clear();
      if (VERA_TV2.rowMemory && typeof VERA_TV2.rowMemory.clear === "function") {
        VERA_TV2.rowMemory.clear();
      }
    }

    VERA_TV2.register("home", {
      ensure,
      onHash,
      onKeyDown: handleKeyDown,
      onBack,
      teardown,
      placeTrack,
      openHoldMenu: cards.openHoldMenu,
      openMood: moods.openMood,
      openMoodHoldMenu: moods.openMoodHoldMenu,
      openCreateMood: moods.openCreateMoodModal,
      syncPinnedMoodRows: moods.syncPinnedMoodRows,
      rotateHeroNow: billboard.rotateHeroNow,
      syncHeroTimer: billboard.syncHeroTimer,
      getHomeRows,
      MOODS: VERA_TV2._parts.HOME_MOODS,
      CONSTANTS: {
        POSTER_CLOSED_W,
        POSTER_OPEN_W,
        CW_CARD_W,
        AIR_CARD_W,
        SEEALL_W,
        TRACK_GAP,
        HERO_ROTATE_MS,
      },
    });
  })();
}
