// Vera TV2 Core Runtime
// Modular TV screens behind `settings.veraTvScreens` (default: on).
// Screen modules register via `VERA_TV2.register(name, handlers)` and live in `vera/tv2/<screen>.js`.
// Mockup coordinates are 1920x1080; TV WebView renders at 1280x720 (÷1.5 via `VERA_TV2.px`).
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
globalThis.VERA_TV2 = (() => {
  const coreParts = globalThis.__veraTv2CoreParts || {};
  delete globalThis.__veraTv2CoreParts;

  const STREMIO_POPUP = '[class*="modal-container"]';
  const OVER_SCREEN = `.vera-tv2-who, .dxe-theatre, .dxe-who, .dxe-modal, .dxtv-modal, ${STREMIO_POPUP}`;
  const modules = new Map();
  const rowFocusMem = new Map();
  const pendingHolds = new Set();
  const holdUnbinds = new Set();
  let suppressOkUntilRelease = false;
  let okDownAt = 0;
  let avatarMenu = null; // { el, hash } while the avatar menu is open
  let popupOn = null; // the page one of Stremio's own pop-ups is open on
  let beforePopup = null; // what was selected last outside one
  let syncTimer = null;
  let lastRowLeave = null;
  let styleEl = null;
  let bound = false;

  const isOn = () => !!IN_TV && settings.veraTvScreens !== false;
  const theme = coreParts.createTheme({ isOn });
  const overlays = coreParts.createOverlays({ isOn, esc: theme.esc });

  function ensureStyle(on) {
    if (!on) {
      if (styleEl && styleEl.parentNode) styleEl.remove();
      styleEl = null;
      return;
    }
    if (!styleEl || !styleEl.isConnected) {
      styleEl = document.getElementById("vera-tv2-style");
      if (!styleEl) {
        styleEl = document.createElement("style");
        styleEl.id = "vera-tv2-style";
        (document.head || document.documentElement).appendChild(styleEl);
      }
      const css = typeof bundledTv2Css === "function" ? bundledTv2Css() : "";
      if (styleEl.textContent !== css) styleEl.textContent = css;
    }
  }

  // Remembers per-row index; entering a row starts at 0 UNLESS returning within 0.8s to the row just left
  const rowMemory = {
    leave(rowId, index) {
      if (!rowId) return;
      rowFocusMem.set(rowId, index);
      lastRowLeave = { rowId, index, at: Date.now() };
    },
    enter(rowId, fallback = 0) {
      if (lastRowLeave && lastRowLeave.rowId === rowId && Date.now() - lastRowLeave.at <= 800) {
        return lastRowLeave.index;
      }
      return fallback;
    },
    last(rowId) {
      return rowFocusMem.get(rowId);
    },
    clear() {
      rowFocusMem.clear();
      lastRowLeave = null;
    },
  };

  // Hold-OK (600ms) or ContextMenu/Menu key helper; keeps `.vera-tv2-held` while menu is open.
  function _holdCancel(h) {
    if (h && h.timer) {
      clearTimeout(h.timer);
      pendingHolds.delete(h.timer);
      h.timer = null;
    }
  }
  function _holdTrigger(h, fromOkKey) {
    _holdCancel(h);
    h.fired = true;
    if (fromOkKey) suppressOkUntilRelease = true;
    const el = h.el;
    el.classList.add("vera-tv2-held");
    const release = () => el.classList.remove("vera-tv2-held");
    try { h.onHold(el, release); } catch (err) { release(); log("tv2 hold failed", err); }
  }
  function _holdOnKeyDown(e) {
    if (!isOn()) return;
    const h = e.currentTarget && e.currentTarget._veraHold;
    if (!h) return;
    if (e.key === "ContextMenu" || e.key === "Menu" || e.keyCode === 82 || (e.key === "m" && !e.ctrlKey && !e.metaKey && !e.altKey)) {
      e.preventDefault();
      e.stopPropagation();
      _holdTrigger(h, false);
      return;
    }
    if (e.key === "Enter" || e.key === " " || e.keyCode === 23) {
      // Prevent native <button> Enter/Space click on keydown so short-press never double-fires on keyup
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      h.fired = false;
      _holdCancel(h);
      h.timer = setTimeout(() => _holdTrigger(h, true), 600);
      pendingHolds.add(h.timer);
    }
  }
  function _holdOnKeyUp(e) {
    if (!isOn()) return;
    const h = e.currentTarget && e.currentTarget._veraHold;
    if (!h) return;
    if (e.key === "Enter" || e.key === " " || e.keyCode === 23) {
      const wasPending = !!h.timer;
      _holdCancel(h);
      if (h.fired) {
        e.preventDefault();
        e.stopPropagation();
        h.fired = false;
        return;
      }
      if (wasPending && h.onClick) {
        e.preventDefault();
        e.stopPropagation();
        h.onClick(h.el);
      }
    }
  }
  function _holdOnBlur(e) {
    _holdCancel(e.currentTarget && e.currentTarget._veraHold);
  }
  function _holdOnCtx(e) {
    if (!isOn()) return;
    const h = e.currentTarget && e.currentTarget._veraHold;
    if (!h) return;
    e.preventDefault();
    e.stopPropagation();
    _holdTrigger(h, false);
  }

  function holdBind(el, onHold, onClick) {
    if (!el) return () => {};
    if (el.dataset.veraTv2Hold) return el._veraTv2HoldUnbind || (() => {});
    el.dataset.veraTv2Hold = "1";
    const h = { el, onHold, onClick, timer: null, fired: false };
    el._veraHold = h;
    el.addEventListener("keydown", _holdOnKeyDown);
    el.addEventListener("keyup", _holdOnKeyUp);
    el.addEventListener("blur", _holdOnBlur);
    el.addEventListener("contextmenu", _holdOnCtx);
    const unbind = () => {
      _holdCancel(h);
      h.fired = false;
      el.removeEventListener("keydown", _holdOnKeyDown);
      el.removeEventListener("keyup", _holdOnKeyUp);
      el.removeEventListener("blur", _holdOnBlur);
      el.removeEventListener("contextmenu", _holdOnCtx);
      el.classList.remove("vera-tv2-held");
      delete el.dataset.veraTv2Hold;
      delete el._veraTv2HoldUnbind;
      delete el._veraHold;
      holdUnbinds.delete(unbind);
    };
    unbind._el = el;
    el._veraTv2HoldUnbind = unbind;
    holdUnbinds.add(unbind);
    return unbind;
  }

  // Delegated equivalent of holdBind for large poster grids: binds 4 listeners once on root instead of per card.
  function holdDelegate(root, selector, resolve) {
    if (!root || typeof resolve !== "function") return () => {};
    let active = null;
    const clearActive = () => {
      if (!active) return;
      _holdCancel(active);
      active.fired = false;
      if (active.el && active.el.classList) active.el.classList.remove("vera-tv2-held");
      active = null;
    };
    const matchTarget = (e) => {
      const t = e && e.target;
      const el = t && typeof t.closest === "function" ? t.closest(selector) : null;
      return el && root.contains(el) ? el : null;
    };
    const onKeyDown = (e) => {
      if (!isOn()) return;
      const el = matchTarget(e);
      if (!el) return;
      const handlers = resolve(el);
      if (!handlers) return;
      if (e.key === "ContextMenu" || e.key === "Menu" || e.keyCode === 82 || (e.key === "m" && !e.ctrlKey && !e.metaKey && !e.altKey)) {
        e.preventDefault();
        e.stopPropagation();
        clearActive();
        const h = { el, onHold: handlers.onHold, onClick: handlers.onClick, timer: null, fired: false };
        active = h;
        _holdTrigger(h, false);
        return;
      }
      if (e.key === "Enter" || e.key === " " || e.keyCode === 23) {
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat) return;
        clearActive();
        const h = { el, onHold: handlers.onHold, onClick: handlers.onClick, timer: null, fired: false };
        active = h;
        h.timer = setTimeout(() => _holdTrigger(h, true), 600);
        pendingHolds.add(h.timer);
      }
    };
    const onKeyUp = (e) => {
      if (!isOn()) return;
      if (e.key === "Enter" || e.key === " " || e.keyCode === 23) {
        const el = matchTarget(e);
        const h = active && (!el || active.el === el) ? active : null;
        if (!h) return;
        const wasPending = !!h.timer;
        _holdCancel(h);
        if (h.fired) {
          e.preventDefault();
          e.stopPropagation();
          h.fired = false;
          active = null;
          return;
        }
        active = null;
        if (wasPending && h.onClick) {
          e.preventDefault();
          e.stopPropagation();
          h.onClick(h.el);
        }
      }
    };
    const onBlur = (e) => {
      if (active && (!e || !e.target || e.target === active.el)) _holdCancel(active);
    };
    const onCtx = (e) => {
      if (!isOn()) return;
      const el = matchTarget(e);
      if (!el) return;
      const handlers = resolve(el);
      if (!handlers) return;
      e.preventDefault();
      e.stopPropagation();
      clearActive();
      const h = { el, onHold: handlers.onHold, onClick: handlers.onClick, timer: null, fired: false };
      active = h;
      _holdTrigger(h, false);
    };
    root.addEventListener("keydown", onKeyDown);
    root.addEventListener("keyup", onKeyUp);
    root.addEventListener("blur", onBlur, true);
    root.addEventListener("contextmenu", onCtx);
    const unbind = () => {
      clearActive();
      root.removeEventListener("keydown", onKeyDown);
      root.removeEventListener("keyup", onKeyUp);
      root.removeEventListener("blur", onBlur, true);
      root.removeEventListener("contextmenu", onCtx);
      holdUnbinds.delete(unbind);
    };
    unbind._el = root;
    unbind._clearOnly = clearActive;
    holdUnbinds.add(unbind);
    return unbind;
  }

  function holdClearInside(root) {
    if (!root || !holdUnbinds.size || typeof root.contains !== "function") return;
    for (const unbind of [...holdUnbinds]) {
      const el = unbind._el;
      if (el && (el === root || root.contains(el))) {
        if (unbind._clearOnly && el === root) {
          try { unbind._clearOnly(); } catch (_) {}
        } else {
          try { unbind(); } catch (_) { holdUnbinds.delete(unbind); }
        }
      }
    }
  }

  function pruneDisconnectedHolds() {
    for (const unbind of [...holdUnbinds]) if (!unbind._el.isConnected) unbind();
  }

  const signedOutOverlay = () => document.querySelector(".vera-tv2-signedout");

  function focusSignIn(signedOut) {
    const btn = signedOut.querySelector('[data-act="signin"]');
    if (btn) btn.focus({ preventScroll: true });
  }

  const hasModal = () => overlays.hasModal() || !!signedOutOverlay();

  function register(name, mod) {
    if (!name || !mod) return;
    modules.set(name, mod);
  }

  function bindGlobalEvents() {
    if (bound) return;
    bound = true;
    window.addEventListener("hashchange", () => {
      if (!isOn()) return;
      overlays.checkFindingRoute();
      for (const mod of modules.values()) {
        if (typeof mod.onHash === "function") {
          try { mod.onHash(location.hash); } catch (err) { log("tv2 onHash err", err); }
        }
      }
      ensure();
    });
    document.addEventListener("focusin", (e) => {
      const t = e.target;
      if (!isOn() || !t || !t.closest) return;
      const old = t.closest(".dxe-modal");
      if (old) old.setAttribute("data-no-focus-lock", "true"); // see who.js
      if (!t.closest(STREMIO_POPUP)) beforePopup = t;
    }, true);
    window.addEventListener("keyup", (e) => {
      if (e.key === "Enter" || e.key === " " || e.keyCode === 23) {
        suppressOkUntilRelease = false;
        okDownAt = 0;
      }
    }, true);
    // Capture on `window` so TV2 modals & screens run before dx.bi's `document`-capture keyNav
    window.addEventListener("keydown", (e) => {
      if (!isOn()) return;
      const isOk = e.key === "Enter" || e.key === " " || e.keyCode === 23;
      const isBack = e.key === "Escape" || e.key === "GoBack" || e.key === "BrowserBack" || e.keyCode === 4;
      if (isOk) okDownAt = Date.now();
      const { modalStack } = overlays;
      if (modalStack.length) {
        const top = modalStack[modalStack.length - 1];
        if (isOk && (e.repeat || suppressOkUntilRelease)) {
          e.preventDefault();
          e.stopPropagation();
          if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
          return;
        }
        if (top && typeof top.onKeyDown === "function") {
          try {
            if (top.onKeyDown(e, top) === true) {
              if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
              return;
            }
          } catch (err) { log("tv2 modal onKeyDown err", err); }
        }
        if (isBack) {
          e.preventDefault();
          e.stopPropagation();
          if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
          overlays.closeTopModal();
          return;
        }
        if (e.key === "Tab") {
          if (top && top.sheet) {
            const focusables = [...top.sheet.querySelectorAll('[tabindex="0"], button:not([disabled]), a[href], input:not([disabled])')]
              .filter((el) => el.offsetParent !== null);
            e.preventDefault();
            e.stopPropagation();
            if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
            if (focusables.length) {
              const curIdx = focusables.indexOf(document.activeElement);
              const nextIdx = curIdx < 0
                ? (e.shiftKey ? focusables.length - 1 : 0)
                : (curIdx + (e.shiftKey ? -1 : 1) + focusables.length) % focusables.length;
              focusables[nextIdx].focus();
            }
          }
          return;
        }
        if (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowRight") {
          if (top && top.sheet) {
            const focusables = [...top.sheet.querySelectorAll('[tabindex="0"], button:not([disabled]), a[href], input:not([disabled])')]
              .filter((el) => el.offsetParent !== null);
            if (focusables.length) {
              const curIdx = focusables.indexOf(document.activeElement);
              const dir = (e.key === "ArrowDown" || e.key === "ArrowRight") ? 1 : -1;
              const nextIdx = curIdx < 0 ? 0 : Math.max(0, Math.min(focusables.length - 1, curIdx + dir));
              e.preventDefault();
              e.stopPropagation();
              if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
              focusables[nextIdx].focus();
              return;
            }
          }
        }
        return;
      }
      const finding = overlays.getFinding();
      if (finding && finding.el && finding.el.isConnected) {
        if (isOk && (e.repeat || suppressOkUntilRelease)) {
          e.preventDefault();
          e.stopPropagation();
          if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
          return;
        }
        if (isBack) {
          e.preventDefault();
          e.stopPropagation();
          if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
          overlays.cancelFinding();
          return;
        }
        if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "Tab") {
          const btns = [finding.chooseBtn, finding.cancelBtn].filter((b) => b && b.isConnected && !b.disabled);
          if (btns.length) {
            const idx = btns.indexOf(document.activeElement);
            const dir = (e.key === "ArrowRight" || e.key === "ArrowDown" || (e.key === "Tab" && !e.shiftKey)) ? 1 : -1;
            const next = idx < 0 ? btns[btns.length - 1] : btns[(idx + dir + btns.length) % btns.length];
            if (next && typeof next.focus === "function") {
              try { next.focus({ preventScroll: true }); } catch (_) { next.focus(); }
            }
          }
          e.preventDefault();
          e.stopPropagation();
          if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
          return;
        }
        if (isOk) {
          e.preventDefault();
          e.stopPropagation();
          if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
          if (document.activeElement === finding.chooseBtn) overlays.chooseFinding();
          else overlays.cancelFinding();
          return;
        }
        return;
      }
      // The signed-out screen has one button: arrows and Back stay on it, OK presses it
      const signedOut = signedOutOverlay();
      if (signedOut) {
        if (isOk || isBack || e.key === "Backspace" || e.key === "Tab" || /^Arrow/.test(e.key)) {
          e.preventDefault();
          e.stopPropagation();
          if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
          if (!isOk) focusSignIn(signedOut);
          else if (!e.repeat && !suppressOkUntilRelease) signedOut.querySelector('[data-act="signin"]').click();
        }
        return;
      }
      const whoMod = modules.get("who");
      if (whoMod && typeof whoMod.isOpen === "function" && whoMod.isOpen()) {
        if (typeof whoMod.onKeyDown === "function" && whoMod.onKeyDown(e) === true) {
          if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
        }
        return;
      }
      // Bridge top-bar horizontal navigation between nav tabs (Home..Library) and right-hand buttons (Profiles / Avatar)
      if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && document.activeElement) {
        const ae = document.activeElement;
        const tabBar = ae.closest && ae.closest('#app nav[class*="vertical-nav-bar"]');
        const btnBar = !tabBar && ae.closest && ae.closest('#app [class*="horizontal-nav-bar"] [class*="buttons-container"]');
        const vis = (list) => [...list].filter((el) => {
          if (!el || el.disabled) return false;
          if (typeof el.getBoundingClientRect === "function") {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          }
          return el.offsetParent !== null;
        });
        if (tabBar && e.key === "ArrowRight") {
          const tabs = vis(tabBar.querySelectorAll('a[href], button, [tabindex="0"]'));
          if (tabs.length && tabs[tabs.length - 1] === ae) {
            const rightBtns = vis(document.querySelectorAll('#app [class*="horizontal-nav-bar"] [class*="buttons-container"] [tabindex="0"], #app [class*="horizontal-nav-bar"] [class*="buttons-container"] button'));
            if (rightBtns.length) {
              e.preventDefault();
              e.stopPropagation();
              if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
              try { rightBtns[0].focus({ preventScroll: true }); } catch (_) { rightBtns[0].focus(); }
              return;
            }
          }
        } else if (btnBar) {
          const rightBtns = vis(btnBar.querySelectorAll('[tabindex="0"], button, a[href]'));
          const idx = rightBtns.indexOf(ae);
          if (idx >= 0) {
            const target = e.key === "ArrowRight"
              ? rightBtns[idx + 1]
              : (idx > 0
                ? rightBtns[idx - 1]
                : vis(document.querySelectorAll('#app nav[class*="vertical-nav-bar"] a[href], #app nav[class*="vertical-nav-bar"] button')).slice(-1)[0]);
            if (target) {
              e.preventDefault();
              e.stopPropagation();
              if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
              try { target.focus({ preventScroll: true }); } catch (_) { target.focus(); }
              return;
            }
          }
        }
      }
      for (const mod of modules.values()) {
        if (typeof mod.onKeyDown === "function") {
          try {
            if (mod.onKeyDown(e) === true) {
              if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
              return;
            }
          } catch (err) { log("tv2 onKeyDown err", err); }
        }
      }
    }, true);
  }

  function ensureTabs(tabs) {
    const discover = tabs.querySelector('a[href="#/discover"]');
    if (discover && !tabs.querySelector(".vera-tv2-search")) {
      const search = discover.cloneNode(true);
      search.classList.add("vera-tv2-added", "vera-tv2-search");
      for (const cls of [...search.classList]) {
        if (/^selected(-|$)/.test(cls)) search.classList.remove(cls);
      }
      search.setAttribute("href", "#/search");
      search.setAttribute("title", "Search");
      search.removeAttribute("id");
      const label = search.querySelector('[class*="label"]');
      if (label) label.textContent = "Search";
      search.addEventListener("click", (e) => { e.preventDefault(); location.replace("#/search"); });
      discover.before(search);
    }
    for (const tab of tabs.querySelectorAll('a[href="#/"], a[href="#/discover"], a[href="#/library"]')) {
      if (!tab.dataset.veraTv2Tab) {
        tab.dataset.veraTv2Tab = "1";
        tab.addEventListener("click", (e) => {
          if (!isOn()) return;
          const href = tab.getAttribute("href");
          if (href && href !== location.hash) {
            e.preventDefault();
            location.replace(href);
          }
        });
      }
    }
    const search = tabs.querySelector(".vera-tv2-search");
    if (search) search.classList.toggle("selected", currentRoute() === "search");
  }

  function ensureButtons(buttons) {
    if (!buttons.querySelector(".vera-tv2-profiles")) {
      const b = document.createElement("div");
      // Dedicated class (never `.dxp-nav-btn`) so Watch party's own header button selector never collides
      b.className = "vera-tv2-nav-btn vera-tv2-added vera-tv2-profiles";
      b.setAttribute("role", "button");
      b.setAttribute("title", "Who's watching");
      b.setAttribute("aria-label", "Who's watching");
      b.tabIndex = 0;
      b.innerHTML = ICONS.people;
      b.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const whoMod = modules.get("who");
        if (whoMod && typeof whoMod.open === "function") whoMod.open();
        else if (typeof whoIsWatching !== "undefined" && whoIsWatching && typeof whoIsWatching.open === "function") whoIsWatching.open();
      });
      b.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); b.click(); }
      });
      const avatar = buttons.querySelector('[class*="nav-menu-popup-label"]') || buttons.lastElementChild;
      if (avatar && avatar.parentElement === buttons) avatar.before(b); else buttons.append(b);
    }
  }

  // OK counts as held while its repeats keep coming. The native player can take the release away, so it also expires.
  const isOkDown = () => okDownAt > 0 && Date.now() - okDownAt < 1000;

  // Tries again once OK is up: its repeats would press what gets selected
  function syncLater() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => { syncAvatarMenu(); syncPopup(); }, 60);
  }

  const nothingSelected = (active) => !active || active === document.body || !active.isConnected;

  // Nothing is selected, and nothing open over the screen should get the selection instead
  const focusLost = () => (nothingSelected(document.activeElement) || document.activeElement === document.documentElement)
    && !hasModal() && !theme.hasNavMenu() && !theme.pickVisible(OVER_SCREEN);

  // Stremio's pop-ups close without giving the selection back. Home looks for its own place (home/focus.js)
  function syncPopup() {
    const route = currentRoute();
    if (theme.pickVisible(STREMIO_POPUP)) { popupOn = route; return; }
    if (popupOn === null) return;
    if (isOkDown()) { syncLater(); return; }
    const left = popupOn !== route; // still open on the page that was left, which Stremio hides
    popupOn = null;
    if (left || route === "board" || !nothingSelected(document.activeElement) || overlays.hasModal()) return;
    const key = beforePopup && beforePopup.dataset && beforePopup.dataset.k;
    const target = beforePopup && beforePopup.isConnected ? beforePopup // else its screen was drawn again meanwhile
      : (key && document.querySelector(`.vera-tv2-added [data-k="${CSS.escape(key)}"]`)) || theme.pickVisible(".vera-tv2-added [data-k]");
    if (target) target.focus({ preventScroll: true });
  }

  // The avatar menu opens with its first option selected, and closing it goes back to the avatar
  function syncAvatarMenu() {
    const el = theme.pickVisible(".vera-tv2-menu");
    const active = document.activeElement;
    if (el) {
      if (avatarMenu && avatarMenu.el === el && avatarMenu.entered) return;
      if (!avatarMenu || avatarMenu.el !== el) avatarMenu = { el, hash: location.hash, entered: false };
      if (el.contains(active)) { avatarMenu.entered = true; return; }
      if (isOkDown()) { syncLater(); return; }
      const order = (item) => Number(getComputedStyle(item).order) || 0;
      const items = [...el.querySelectorAll(".vera-tv2-item:not(.vera-tv2-hide)")].sort((a, b) => order(a) - order(b));
      if (!items.length) return;
      avatarMenu.entered = true;
      items[0].focus({ preventScroll: true });
      return;
    }
    if (!avatarMenu) return;
    if (isOkDown()) { syncLater(); return; }
    const stayed = avatarMenu.hash === location.hash;
    avatarMenu = null;
    if (!stayed || !nothingSelected(active) || overlays.hasModal()) return;
    const avatar = theme.pickVisible('#app [class*="horizontal-nav-bar"] [class*="nav-menu-popup-label"]');
    if (avatar) avatar.focus({ preventScroll: true });
  }

  // Native Android Back (`MainActivity.goBack -> __dxbiTv.back()`) invokes this
  function handleBack() {
    if (!isOn()) return false;
    if (overlays.modalStack.length) {
      overlays.closeTopModal();
      return true;
    }
    if (overlays.isFinding()) {
      overlays.cancelFinding();
      return true;
    }
    const signedOut = signedOutOverlay();
    if (signedOut) {
      focusSignIn(signedOut);
      return true;
    }
    const whoMod = modules.get("who");
    if (whoMod && typeof whoMod.isOpen === "function" && whoMod.isOpen()) {
      return typeof whoMod.onBack === "function" ? !!whoMod.onBack() : true;
    }
    for (const [name, mod] of modules.entries()) {
      if (name === "who") continue;
      if (typeof mod.onBack === "function") {
        try {
          if (mod.onBack() === true) return true;
        } catch (err) { log("tv2 onBack err", err); }
      }
    }
    let handled = false;
    const synth = {
      key: "Escape",
      keyCode: 4,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
    };
    for (const [name, mod] of modules.entries()) {
      if (name === "who") continue;
      if (typeof mod.onKeyDown === "function") {
        try {
          if (mod.onKeyDown(synth) === true || synth.defaultPrevented) { handled = true; break; }
        } catch (err) { log("tv2 onBack keydown err", err); }
      }
    }
    return handled;
  }

  function ensure() {
    const on = isOn();
    document.documentElement.classList.toggle("vera-tv2", on);
    document.documentElement.classList.toggle("vera-tv2-reduce-motion", on && theme.isReducedMotion());
    ensureStyle(on);
    if (!on) {
      overlays.closeAllModals();
      overlays.hideFinding();
      theme.clearAccentProps();
      suppressOkUntilRelease = false;
      okDownAt = 0;
      avatarMenu = null;
      popupOn = null;
      beforePopup = null;
      clearTimeout(syncTimer);
      for (const unbind of [...holdUnbinds]) { try { unbind(); } catch (_) {} }
      holdUnbinds.clear();
      for (const t of pendingHolds) clearTimeout(t);
      pendingHolds.clear();
      overlays.clearToast();
      rowMemory.clear();
      document.querySelectorAll(".vera-tv2-added").forEach((el) => el.remove());
      for (const mod of modules.values()) {
        if (typeof mod.teardown === "function") {
          try { mod.teardown(); } catch (err) { log("tv2 teardown err", err); }
        }
      }
      return;
    }
    theme.syncAccent();
    bindGlobalEvents();
    pruneDisconnectedHolds();
    for (const tabs of document.querySelectorAll('#app nav[class*="vertical-nav-bar"]')) ensureTabs(tabs);
    for (const buttons of document.querySelectorAll('#app [class*="horizontal-nav-bar"] [class*="buttons-container"]')) ensureButtons(buttons);
    syncAvatarMenu();
    for (const mod of modules.values()) {
      if (typeof mod.ensure === "function") {
        try { mod.ensure(); } catch (err) { log("tv2 module ensure err", err); }
      }
    }
    syncPopup();
  }

  return {
    _parts: {},
    on: isOn,
    ensure,
    register,
    get: (name) => modules.get(name),
    esc: theme.esc,
    px: theme.px,
    toast: overlays.toast,
    icons: theme.icons,
    rowMemory,
    holdBind,
    holdDelegate,
    holdClearInside,
    openModal: overlays.openModal,
    closeTopModal: overlays.closeTopModal,
    closeAllModals: overlays.closeAllModals,
    handleBack,
    isOkDown,
    hasModal,
    focusLost,
    showFinding: overlays.showFinding,
    hideFinding: overlays.hideFinding,
    isFinding: overlays.isFinding,
    syncAccent: theme.syncAccent,
    isReducedMotion: theme.isReducedMotion,
    capImg: theme.capImg,
    pickVisible: theme.pickVisible,
    hasNavMenu: theme.hasNavMenu,
    viewerSig: theme.viewerSig,
    adultOn: theme.adultOn,
    hasVoiceInput: theme.hasVoiceInput,
    voiceInput: theme.voiceInput,
    stopWebSpeech: theme.stopWebSpeech,
    isVoiceBusy: theme.isVoiceBusy,
  };
})();
}
