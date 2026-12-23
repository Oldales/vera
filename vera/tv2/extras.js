// Vera TV2: Addons, Settings, and Avatar Menu Windows (Step 8)
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
  (() => {
    "use strict";
    if (typeof VERA_TV2 === "undefined" || !VERA_TV2 || !VERA_TV2._parts) return;

    const winApi = VERA_TV2._parts.createExtrasWindow();
    const {
      isArrow,
      focusEl,
      openSignOutConfirm,
      showSignedOutScreen,
      openCheckUpdates,
      cleanupSignedOut,
    } = winApi;
    const { openShareSetup } = VERA_TV2._parts.createExtrasShare(winApi);
    const { openWatchParty, openStats, openReport, openHomeRows } = VERA_TV2._parts.createExtrasPartyStats(winApi);

    let dxePrevFocus = null;

    // Stremio keeps the page you came from in the document, hidden, with whatever was open on it
    const pickShown = (s) => (typeof VERA_TV2.pickVisible === "function" ? VERA_TV2.pickVisible(s) : document.querySelector(s));

    function focusAvatarButton() {
      const pick = pickShown;
      const av = pick('#app [class*="horizontal-nav-bar"] [class*="nav-menu-popup-label"]')
        || pick('#app [class*="horizontal-nav-bar"] [class*="avatar"]');
      if (av && typeof av.focus === "function") {
        av.focus();
        return true;
      }
      return false;
    }

    function dxeFocusables(modal) {
      return [...modal.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')]
        .filter((el) => el && el.isConnected !== false && el.offsetParent !== null);
    }

    function moveDxeModal(modal, e) {
      const items = dxeFocusables(modal);
      if (!items.length) return true;
      const ae = document.activeElement;
      if (!ae || !modal.contains(ae)) {
        focusEl(items[0]);
        return true;
      }
      if (ae.tagName === "INPUT" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) return false;
      const rects = items.map((el) => (el.getBoundingClientRect ? el.getBoundingClientRect() : null));
      const hasRects = rects.some((r) => r && (r.width > 0 || r.height > 0));
      const idx = items.indexOf(ae);
      let next = null;
      if (!hasRects) {
        const dir = (e.key === "ArrowDown" || e.key === "ArrowRight") ? 1 : -1;
        next = items[Math.max(0, Math.min(items.length - 1, idx + dir))];
      } else {
        const box = ae.getBoundingClientRect();
        const across = e.key === "ArrowLeft" || e.key === "ArrowRight";
        const ahead = (e.key === "ArrowDown" || e.key === "ArrowRight") ? 1 : -1;
        let bestScore = Infinity;
        for (let j = 0; j < items.length; j++) {
          if (j === idx) continue;
          const r = rects[j];
          if (!r || (r.width === 0 && r.height === 0)) continue;
          const along = (across ? r.left - box.left : r.top - box.top) * ahead;
          const off = across ? Math.abs(r.top - box.top) : Math.abs(r.left - box.left);
          if (along <= 4 || (across && off >= 16)) continue;
          const score = along + off * (across ? 0 : 3);
          if (score < bestScore) { bestScore = score; next = items[j]; }
        }
      }
      if (next) focusEl(next);
      return true;
    }

    function onBack() {
      if (!VERA_TV2.on()) return false;
      const sheet = document.querySelector(".dxe-modal");
      if (sheet) {
        const restore = dxePrevFocus;
        dxePrevFocus = null;
        const close = sheet.querySelector('[data-act="close"], [data-close], .dxe-close, button.close');
        if (close && typeof close.click === "function") close.click();
        else sheet.remove();
        const ae = document.activeElement;
        if (!document.querySelector(".dxe-modal") && (!ae || ae === document.body || ae.isConnected === false || (typeof sheet.contains === "function" && sheet.contains(ae)))) {
          const target = (restore && restore.isConnected ? restore : null) || document.querySelector(".dxe-addon-btn");
          if (target) focusEl(target);
        }
        return true;
      }
      const dxbi = typeof window !== "undefined" ? window.__dxbi : null;
      if (dxbi && typeof dxbi.closeTrailer === "function" && dxbi.closeTrailer()) return true;
      if (typeof theatre !== "undefined" && theatre && theatre.el && typeof theatre.close === "function") {
        theatre.close();
        return true;
      }
      if (dxbi && typeof dxbi.closeParty === "function" && dxbi.closeParty()) return true;
      if (typeof watchParty !== "undefined" && watchParty && typeof watchParty.closePanel === "function" && watchParty.closePanel()) return true;
      if (dxbi && typeof dxbi.closePreview === "function" && dxbi.closePreview()) return true;
      if (typeof preview !== "undefined" && preview && preview.el && preview.el.classList && preview.el.classList.contains("is-open") && typeof preview.close === "function") {
        preview.close();
        return true;
      }
      return false;
    }

    function topFocusableTop(cur) {
      const container = (cur && cur.closest && (
        cur.closest('#app [class*="settings-container"] [class*="side-menu"], #app [class*="settings-container"] nav[class*="menu-"], #app [class*="settings-container"] [class*="sections-container"], #app [class*="settings-container"] [class*="pane-"]')
        || cur.closest('#app [class*="settings-container"], #app [class*="addons-container"], #app [class*="route-content"]')
      ))
        || document.querySelector('#app [class*="settings-container"], #app [class*="addons-container"], #app [class*="route-content"]')
        || document.getElementById("app")
        || document.body;
      if (!container || !container.querySelectorAll) return null;
      const els = [...container.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')];
      let minTop = Infinity;
      for (const el of els) {
        if (!el || el.isConnected === false) continue;
        if (el.closest && el.closest('nav[class*="vertical-nav-bar"], [class*="horizontal-nav-bar"], .vera-tv2-added')) continue;
        if (el.offsetParent === null && (!el.style || el.style.position !== "fixed")) continue;
        const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        if (!r || (r.width === 0 && r.height === 0)) continue;
        if (r.bottom <= 61 || r.top < 50) continue;
        if (r.top < minTop) minTop = r.top;
      }
      return Number.isFinite(minTop) ? minTop : null;
    }

    function firstContentFocusable(route, cur) {
      const sel = route === "settings" ? '#app [class*="settings-container"]' : '#app [class*="addons-container"]';
      const container = document.querySelector(sel)
        || document.querySelector('#app [class*="route-content"]')
        || document.getElementById("app");
      if (!container || !container.querySelectorAll) return null;
      const els = [...container.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')]
        .filter((el) => {
          if (!el || el.isConnected === false) return false;
          if (el.closest && el.closest('nav[class*="vertical-nav-bar"], [class*="horizontal-nav-bar"], .vera-tv2-added')) return false;
          if (el.offsetParent === null && (!el.style || el.style.position !== "fixed")) return false;
          const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
          if (!r || (r.width === 0 && r.height === 0)) return true;
          return r.bottom > 61 && r.top >= 50;
        });
      if (!els.length) return null;
      let minTop = Infinity;
      const withRect = [];
      for (const el of els) {
        const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        if (r && (r.width > 0 || r.height > 0)) {
          if (r.top < minTop) minTop = r.top;
          withRect.push({ el, r });
        }
      }
      if (!withRect.length) return els[0];
      const curR = cur && cur.getBoundingClientRect ? cur.getBoundingClientRect() : null;
      const curX = curR && curR.width > 0 ? curR.left + curR.width / 2 : null;
      const topRow = withRect.filter((x) => x.r.top <= minTop + 24);
      if (curX != null) {
        topRow.sort((a, b) => Math.abs((a.r.left + a.r.width / 2) - curX) - Math.abs((b.r.left + b.r.width / 2) - curX));
      } else {
        topRow.sort((a, b) => a.r.left - b.r.left);
      }
      return topRow[0].el;
    }

    const SETTINGS_SIDE = 'nav[class*="menu-"], [class*="side-menu"]';
    const SETTINGS_PANE = '[class*="pane-"], [class*="sections-container"]';
    const isTextField = (el) => (el.tagName === "INPUT" && !/^(checkbox|radio|button|submit|range|color)$/i.test(el.type || "text"))
      || el.tagName === "TEXTAREA" || el.isContentEditable;
    let settingsLeft = null; // the option Left was pressed on, and the section that was open

    // Settings has its sections on the left: Left goes there once nothing in the option's own row is further left
    function settingsSectionLeftOf(cur) {
      const pane = cur.closest && cur.closest(`#app [class*="settings-container"] :is(${SETTINGS_PANE})`);
      if (!pane || (isTextField(cur) && cur.value)) return null;
      const box = cur.getBoundingClientRect();
      const y = box.top + box.height / 2;
      for (const el of pane.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')) {
        if (el === cur || el.contains(cur) || cur.contains(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.top <= y && r.bottom >= y && r.right <= box.left + 1) return null;
      }
      const side = cur.closest('[class*="settings-container"]').querySelector(SETTINGS_SIDE);
      const section = side && side.querySelector('[class*="selected"]');
      settingsLeft = { option: cur, section };
      return section || (side && side.querySelector('a[href], button, [tabindex="0"]'));
    }

    // and Right goes back to that option, or to the first one showing after another section was opened
    function settingsOptionRightOf(cur) {
      const side = cur.closest && cur.closest(`#app [class*="settings-container"] :is(${SETTINGS_SIDE})`);
      if (!side || (isTextField(cur) && cur.value)) return null;
      const pane = side.closest('[class*="settings-container"]').querySelector(SETTINGS_PANE);
      if (!pane) return null;
      const from = settingsLeft;
      settingsLeft = null;
      if (from && pane.contains(from.option) && from.section === side.querySelector('[class*="selected"]')) return from.option;
      const box = pane.getBoundingClientRect();
      return [...pane.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')]
        .find((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.top >= box.top && r.bottom <= box.bottom;
        }) || null;
    }

    function onKeyDown(e) {
      if (!VERA_TV2.on() || VERA_TV2.hasModal()) return false;
      const isBack = e.key === "Escape" || e.key === "GoBack" || e.key === "BrowserBack" || e.keyCode === 4;
      const dxeModal = document.querySelector(".dxe-modal");
      if (dxeModal) {
        if (!dxePrevFocus && document.activeElement && !dxeModal.contains(document.activeElement)) {
          dxePrevFocus = document.activeElement;
        }
        if (isBack && onBack()) {
          e.preventDefault();
          e.stopPropagation();
          return true;
        }
        if (isArrow(e)) {
          if (moveDxeModal(dxeModal, e)) {
            e.preventDefault();
            e.stopPropagation();
            return true;
          }
          return false;
        }
        if (e.key === "Tab") {
          const items = dxeFocusables(dxeModal);
          if (items.length) {
            const idx = items.indexOf(document.activeElement);
            focusEl(items[(idx + (e.shiftKey ? -1 : 1) + items.length) % items.length]);
          }
          e.preventDefault();
          e.stopPropagation();
          return true;
        }
        if ((e.key === "Enter" || e.key === " " || e.keyCode === 23) && dxeModal.contains(document.activeElement)) {
          const ae = document.activeElement;
          if (ae && ae.tagName !== "INPUT" && typeof ae.click === "function") {
            e.preventDefault();
            e.stopPropagation();
            ae.click();
            return true;
          }
        }
        return false;
      }
      dxePrevFocus = null;
      if (isBack && onBack()) {
        e.preventDefault();
        e.stopPropagation();
        return true;
      }
      const route = currentRoute();
      if (route !== "addons" && route !== "settings") return false;
      const cur = document.activeElement;
      if (isBack) {
        const listbox = document.querySelector('#app [role="listbox"], [role="listbox"]');
        if (listbox) {
          const toggle = (listbox.closest && listbox.closest('[aria-expanded="true"]'))
            || (listbox.parentElement && listbox.parentElement.querySelector && listbox.parentElement.querySelector('[aria-expanded="true"], [aria-haspopup="listbox"]'))
            || document.querySelector('#app [aria-haspopup="listbox"][aria-expanded="true"]');
          if (toggle && typeof toggle.click === "function") toggle.click();
          else if (typeof listbox.remove === "function") listbox.remove();
          if (toggle && toggle.isConnected) focusEl(toggle);
          e.preventDefault();
          e.stopPropagation();
          return true;
        }
        const stremioModal = pickShown('[class*="modal-container"]');
        if (stremioModal) {
          const close = stremioModal.querySelector('[class*="close-button"], button[aria-label="Close"]');
          if (close && typeof close.click === "function") close.click();
          else if (typeof stremioModal.remove === "function") stremioModal.remove();
          e.preventDefault();
          e.stopPropagation();
          return true;
        }
      }
      if (!cur) return false;
      const inNav = !!(cur.closest && cur.closest('nav[class*="vertical-nav-bar"], [class*="horizontal-nav-bar"]'));

      const menuOpen = !!(typeof VERA_TV2.hasNavMenu === "function" && VERA_TV2.hasNavMenu())
        || !!(cur.closest && cur.closest('.vera-tv2-menu, [class*="popup-menu-container"], [class*="menu-container"]'));
      if (inNav && !menuOpen && e.key === "ArrowDown" && cur.closest && cur.closest('[class*="horizontal-nav-bar"]')) {
        const target = firstContentFocusable(route, cur);
        if (target) {
          focusEl(target);
          e.preventDefault();
          e.stopPropagation();
          return true;
        }
      }

      if (route === "settings" && !inNav && !menuOpen && (e.key === "ArrowLeft" || e.key === "ArrowRight") && !pickShown('[role="listbox"], [class*="modal-container"]')) {
        const target = e.key === "ArrowLeft" ? settingsSectionLeftOf(cur) : settingsOptionRightOf(cur);
        if (target) {
          focusEl(target);
          e.preventDefault();
          e.stopPropagation();
          return true;
        }
      }

      if (!inNav && e.key === "ArrowUp") {
        const rect = cur.getBoundingClientRect ? cur.getBoundingClientRect() : null;
        const minTop = topFocusableTop(cur);
        if (rect && minTop !== null && rect.top <= minTop + 8) {
          if (focusAvatarButton()) {
            e.preventDefault();
            e.stopPropagation();
            return true;
          }
          return false;
        }
      }
      if (!inNav && isBack) {
        if (focusAvatarButton()) {
          e.preventDefault();
          e.stopPropagation();
          return true;
        }
        return false;
      }
      return false;
    }

    function ensure() {
      if (!VERA_TV2.on()) return;
      const route = currentRoute();
      if (route === "intro") cleanupSignedOut();
      document.documentElement.classList.toggle("vera-tv2-on-addons", route === "addons");
      document.documentElement.classList.toggle("vera-tv2-on-settings", route === "settings");
    }

    function teardown() {
      dxePrevFocus = null;
      settingsLeft = null;
      document.documentElement.classList.remove("vera-tv2-on-addons", "vera-tv2-on-settings");
      cleanupSignedOut();
    }

    VERA_TV2.register("extras", {
      ensure,
      teardown,
      onHash: ensure,
      onKeyDown,
      onBack,
      openSignOutConfirm,
      showSignedOutScreen,
      openCheckUpdates,
      openShareSetup,
      openWatchParty,
      openStats,
      openReport,
      openHomeRows,
    });
  })();
}
