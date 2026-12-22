// Vera TV2 Core — Toast, Finding stream overlay, and shared modal/sheet stack.
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
(function () {
  "use strict";
  const parts = (globalThis.__veraTv2CoreParts = globalThis.__veraTv2CoreParts || {});

  const safeFindingImg = (u) => {
    const s = String(u || "").trim();
    return /^https?:\/\/[^\s"'()<>\\]+$/.test(s) ? s : "";
  };

  function routeDetailKey() {
    const h = typeof location !== "undefined" ? String(location.hash || "") : "";
    const m = /^#\/detail\/([^/]+)\/([^/?#]+)/.exec(h);
    return m ? `${decodeURIComponent(m[1])}/${decodeURIComponent(m[2])}` : "";
  }

  function currentRouteSafely() {
    try { return typeof currentRoute === "function" ? currentRoute() : ""; } catch (_) { return ""; }
  }

  // Place an anchored popup beside its origin element, clamped inside the 1280x720 viewport
  function placeAnchored(sheet, anchorEl) {
    if (!sheet || !anchorEl || !anchorEl.getBoundingClientRect) return;
    const r = anchorEl.getBoundingClientRect();
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const pad = 16;
    const gap = 12;
    const sw = sheet.offsetWidth || 340;
    const sh = sheet.offsetHeight || 260;

    let left = r.right + gap;
    let originX = "0%";
    if (left + sw + pad > vw) {
      left = r.left - gap - sw;
      originX = "100%";
    }
    if (left < pad) {
      left = Math.max(pad, Math.min(vw - sw - pad, r.left));
      originX = "50%";
    }
    let top = r.top;
    if (top + sh + pad > vh) top = vh - sh - pad;
    if (top < pad) top = pad;
    const originY = `${Math.max(0, Math.min(100, Math.round(((r.top + r.height / 2 - top) / Math.max(1, sh)) * 100)))}%`;

    sheet.style.left = `${Math.round(left)}px`;
    sheet.style.top = `${Math.round(top)}px`;
    sheet.style.transformOrigin = `${originX} ${originY}`;
  }

  parts.createOverlays = function createOverlays({ isOn, esc }) {
    const modalStack = [];
    let toastTimer = null;
    let toastEl = null;
    let finding = null;

    function toast(msg, ms = 2600) {
      if (!isOn()) return;
      if (!toastEl || !toastEl.isConnected) {
        toastEl = document.createElement("div");
        toastEl.className = "vera-tv2-toast";
        toastEl.setAttribute("role", "status");
        document.body.appendChild(toastEl);
      }
      toastEl.textContent = String(msg || "");
      toastEl.classList.add("show");
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        if (toastEl) toastEl.classList.remove("show");
      }, ms);
    }

    function clearToast() {
      clearTimeout(toastTimer);
      toastTimer = null;
      if (toastEl) {
        toastEl.remove();
        toastEl = null;
      }
    }

    function renderFinding(f) {
      if (!f || !f.el) return;
      const o = f.opts || {};
      const bg = safeFindingImg(o.backdrop);
      if (f.bgEl && f.bgEl.style) {
        f.bgEl.style.backgroundImage = bg ? `url('${bg}')` : "";
      }
      const titleText = String(o.title || "");
      const safeLogo = safeFindingImg(o.logo);
      if (f.brandEl) {
        if (safeLogo) {
          f.brandEl.innerHTML = `<img src="${esc(safeLogo)}" alt="${esc(titleText)}" decoding="async">`;
          const img = typeof f.brandEl.querySelector === "function" ? f.brandEl.querySelector("img") : null;
          if (img && typeof img.addEventListener === "function") {
            img.addEventListener("error", () => {
              if (f.brandEl) f.brandEl.innerHTML = `<span>${esc(titleText)}</span>`;
            }, { once: true });
          }
        } else {
          f.brandEl.innerHTML = titleText ? `<span>${esc(titleText)}</span>` : "";
        }
      }
      if (f.subEl) f.subEl.textContent = String(o.subtitle || "");
      if (f.statTextEl) f.statTextEl.textContent = String(o.status || "Finding streams…");
      const showChoose = !!(o.allowChoose && typeof o.onChoose === "function");
      if (f.chooseBtn) {
        f.chooseBtn.style && (f.chooseBtn.style.display = showChoose ? "" : "none");
        f.chooseBtn.disabled = !showChoose;
      }
    }

    function hideFinding() {
      if (!finding) return false;
      const cur = finding;
      finding = null;
      if (cur.timer) clearTimeout(cur.timer);
      const ae = typeof document !== "undefined" ? document.activeElement : null;
      const wasInside = !!(ae && cur.el && typeof cur.el.contains === "function" && cur.el.contains(ae));
      if (cur.el && typeof cur.el.remove === "function") cur.el.remove();
      if (wasInside && cur.prevFocus && cur.prevFocus.isConnected && typeof cur.prevFocus.focus === "function") {
        try { cur.prevFocus.focus({ preventScroll: true }); } catch (_) { try { cur.prevFocus.focus(); } catch (__) {} }
      }
      return true;
    }

    function cancelFinding() {
      if (!finding) return false;
      const cur = finding;
      const onCancel = cur.opts && cur.opts.onCancel;
      hideFinding();
      if (typeof onCancel === "function") {
        try { onCancel(); } catch (err) { log("tv2 finding cancel err", err); }
      }
      return true;
    }

    function chooseFinding() {
      if (!finding) return false;
      const cur = finding;
      const onChoose = cur.opts && cur.opts.onChoose;
      if (!cur.opts || !cur.opts.allowChoose || typeof onChoose !== "function") return false;
      hideFinding();
      try { onChoose(); } catch (err) { log("tv2 finding choose err", err); }
      return true;
    }

    function checkFindingRoute() {
      if (!finding) return;
      const r = currentRouteSafely();
      if (r === "detail" || r === "player") {
        if (r !== finding.originRoute) finding.leftOrigin = true;
        if (r === "detail") {
          const dk = routeDetailKey();
          if (!finding.detailKey && dk) finding.detailKey = dk;
          else if (finding.detailKey && dk && finding.detailKey !== dk) {
            hideFinding();
          }
        }
        return;
      }
      if (r !== finding.originRoute || finding.leftOrigin) {
        hideFinding();
      }
    }

    function showFinding(opts = {}) {
      if (!isOn()) return null;
      const incoming = opts && typeof opts === "object" ? opts : {};
      if (finding && finding.el && finding.el.isConnected) {
        const nextTitle = incoming.title !== undefined && incoming.title !== finding.opts.title;
        for (const [k, v] of Object.entries(incoming)) {
          if (v !== undefined) finding.opts[k] = v;
        }
        if (nextTitle) {
          finding.originRoute = currentRouteSafely();
          finding.leftOrigin = false;
          finding.detailKey = routeDetailKey();
          if (finding.timer) clearTimeout(finding.timer);
          finding.timer = setTimeout(() => cancelFinding(), 25000);
        }
        renderFinding(finding);
        const ae = typeof document !== "undefined" ? document.activeElement : null;
        if (!ae || !finding.el.contains || !finding.el.contains(ae)) {
          if (finding.cancelBtn && typeof finding.cancelBtn.focus === "function") {
            try { finding.cancelBtn.focus({ preventScroll: true }); } catch (_) { finding.cancelBtn.focus(); }
          }
        }
        return finding.el;
      }
      const prevFocus = typeof document !== "undefined" ? document.activeElement : null;
      const el = document.createElement("div");
      el.className = "vera-tv2-finding vera-tv2-added";
      el.setAttribute("data-no-focus-lock", "true"); // see who.js
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-modal", "true");

      const bgEl = document.createElement("div");
      bgEl.className = "vf-bg";
      const scrimEl = document.createElement("div");
      scrimEl.className = "vf-scrim";
      const inEl = document.createElement("div");
      inEl.className = "vf-in";
      const brandEl = document.createElement("div");
      brandEl.className = "vf-brand";
      const subEl = document.createElement("div");
      subEl.className = "vf-sub";
      const statEl = document.createElement("div");
      statEl.className = "vf-stat";
      const spinEl = document.createElement("i");
      spinEl.className = "vf-spin";
      spinEl.setAttribute("aria-hidden", "true");
      const statTextEl = document.createElement("span");
      statEl.appendChild(spinEl);
      statEl.appendChild(statTextEl);
      const btnsEl = document.createElement("div");
      btnsEl.className = "vf-btns";

      const chooseBtn = document.createElement("button");
      chooseBtn.type = "button";
      chooseBtn.className = "vera-tv2-btn vf-choose";
      chooseBtn.textContent = "Choose stream";
      chooseBtn.addEventListener("click", (e) => {
        if (e && typeof e.stopPropagation === "function") e.stopPropagation();
        chooseFinding();
      });

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "vera-tv2-btn vf-cancel";
      cancelBtn.textContent = "Cancel";
      cancelBtn.addEventListener("click", (e) => {
        if (e && typeof e.stopPropagation === "function") e.stopPropagation();
        cancelFinding();
      });

      btnsEl.appendChild(chooseBtn);
      btnsEl.appendChild(cancelBtn);
      inEl.appendChild(brandEl);
      inEl.appendChild(subEl);
      inEl.appendChild(statEl);
      inEl.appendChild(btnsEl);
      el.appendChild(bgEl);
      el.appendChild(scrimEl);
      el.appendChild(inEl);
      document.body.appendChild(el);

      finding = {
        el,
        bgEl,
        brandEl,
        subEl,
        statTextEl,
        chooseBtn,
        cancelBtn,
        prevFocus,
        originRoute: currentRouteSafely(),
        leftOrigin: false,
        detailKey: routeDetailKey(),
        opts: { ...incoming },
        timer: setTimeout(() => cancelFinding(), 25000),
      };
      renderFinding(finding);
      if (typeof cancelBtn.focus === "function") {
        try { cancelBtn.focus({ preventScroll: true }); } catch (_) { cancelBtn.focus(); }
      }
      return el;
    }

    // Shared modal/window manager: kind = "anchored" | "drawer" | "center" | "pop"
    function openModal({ kind = "center", className = "", anchorEl = null, restoreSelector = "", html = "", onMount = null, onClose = null, onKeyDown = null, still = false }) {
      const prevFocus = document.activeElement;
      const backdrop = document.createElement("div");
      backdrop.className = `vera-tv2-modal vera-tv2-modal-${kind}${still ? " still" : ""}${className ? " " + className : ""}`;
      backdrop.setAttribute("role", "dialog");
      backdrop.setAttribute("aria-modal", "true");
      backdrop.setAttribute("data-no-focus-lock", "true"); // see who.js

      const sheet = document.createElement("div");
      sheet.className = "vera-tv2-sheet";
      sheet.innerHTML = html;
      backdrop.appendChild(sheet);
      document.body.appendChild(backdrop);

      let closed = false;
      const entry = {
        backdrop,
        sheet,
        anchorEl,
        restoreSelector,
        onKeyDown,
        close(restoreFocus = true) {
          if (closed) return;
          closed = true;
          const idx = modalStack.indexOf(entry);
          if (idx >= 0) modalStack.splice(idx, 1);
          backdrop.remove();
          if (onClose) {
            try { onClose(); } catch (err) { log("tv2 modal close err", err); }
          }
          if (restoreFocus) {
            // the button it was opened from first; one that is gone or can't be selected passes it on
            const spots = [anchorEl, prevFocus, restoreSelector && typeof document.querySelector === "function" ? document.querySelector(restoreSelector) : null];
            for (const spot of spots) {
              if (!spot || spot === document.body || !spot.isConnected || typeof spot.focus !== "function") continue;
              try { spot.focus({ preventScroll: true }); } catch (_) { try { spot.focus(); } catch (__) {} }
              if (document.activeElement === spot) break;
            }
          }
        },
        update(nextHtml, focusSelector) {
          backdrop.classList.add("still");
          sheet.innerHTML = nextHtml;
          if ((kind === "anchored" || kind === "pop") && anchorEl) placeAnchored(sheet, anchorEl);
          if (focusSelector) {
            const el = sheet.querySelector(focusSelector);
            if (el) el.focus();
          }
        },
      };
      modalStack.push(entry);

      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) entry.close(true);
      });
      backdrop.addEventListener("keydown", (e) => {
        if (e.key === "Escape" || e.key === "GoBack" || e.key === "BrowserBack" || e.keyCode === 4) {
          e.preventDefault();
          e.stopPropagation();
          entry.close(true);
          return;
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          const focusables = [...sheet.querySelectorAll('[tabindex="0"], button:not([disabled]), a[href], input:not([disabled])')]
            .filter((el) => el.offsetParent !== null);
          if (!focusables.length) return;
          const curIdx = focusables.indexOf(document.activeElement);
          const dir = e.key === "ArrowDown" ? 1 : -1;
          const nextIdx = curIdx < 0 ? 0 : Math.max(0, Math.min(focusables.length - 1, curIdx + dir));
          if (nextIdx !== curIdx || curIdx < 0) {
            e.preventDefault();
            e.stopPropagation();
            focusables[nextIdx].focus();
          }
        }
      });

      if (kind === "anchored" || kind === "pop") {
        placeAnchored(sheet, anchorEl);
      }
      if (onMount) {
        try { onMount(sheet, entry); } catch (err) { log("tv2 modal mount err", err); }
      }
      const first = sheet.querySelector('[data-autofocus], [tabindex="0"], button:not([disabled])');
      if (first && (!document.activeElement || !sheet.contains(document.activeElement))) {
        try { first.focus({ preventScroll: true }); } catch (_) { try { first.focus(); } catch (__) {} }
      }
      return entry;
    }

    function closeTopModal() {
      if (!modalStack.length) return false;
      modalStack[modalStack.length - 1].close(true);
      return true;
    }

    function closeAllModals() {
      while (modalStack.length) modalStack[modalStack.length - 1].close(false);
    }

    const isFinding = () => !!(finding && finding.el && finding.el.isConnected);

    return {
      toast,
      clearToast,
      showFinding,
      hideFinding,
      cancelFinding,
      chooseFinding,
      checkFindingRoute,
      isFinding,
      getFinding: () => finding,
      openModal,
      closeTopModal,
      closeAllModals,
      hasModal: () => modalStack.length > 0 || isFinding(),
      modalStack,
    };
  };
})();
}
