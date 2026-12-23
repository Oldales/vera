// Vera TV2 Home — Billboard 9-second rotation, in-rows header state, and Leave Vera dialog.
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
(function () {
  "use strict";
  if (typeof VERA_TV2 === "undefined" || !VERA_TV2) return;
  const parts = (VERA_TV2._parts = VERA_TV2._parts || {});

  const HERO_ROTATE_MS = 9000;
  parts.HOME_HERO_ROTATE_MS = HERO_ROTATE_MS;

  parts.createHomeBillboard = function createHomeBillboard(ctx) {
    const { routeIsBoard, boardContent, navBar, hasBlockingOverlay, safeFocus } = ctx;

    let heroTimer = null;
    let activeHeroEl = null;
    let lastHeroBtnKind = "primary";
    let lastInRows = false;
    const heroClicks = new Map();

    function heroElement() {
      const content = boardContent();
      return (content && content.querySelector(":scope > .dx-hero")) || document.querySelector(".dx-hero");
    }

    function activeHeroSlide(heroEl = heroElement()) {
      if (!heroEl) return null;
      return heroEl.querySelector(".dx-hero-slide.is-active") || heroEl.querySelector(".dx-hero-slide");
    }

    function activeHeroButton(kind = lastHeroBtnKind) {
      const slide = activeHeroSlide();
      if (!slide) return null;
      if (kind === "secondary") {
        return slide.querySelector(".dx-btn-secondary") || slide.querySelector(".dx-btn");
      }
      return slide.querySelector(".dx-btn-primary") || slide.querySelector(".dx-btn");
    }

    function stopHeroTimer() {
      if (heroTimer) {
        clearTimeout(heroTimer);
        heroTimer = null;
      }
      activeHeroEl = null;
    }

    function canRotateHero() {
      if (!VERA_TV2.on() || !routeIsBoard()) return false;
      if (typeof document !== "undefined" && document.hidden) return false;
      if (hasBlockingOverlay()) return false;
      if (lastInRows) return false;
      if (typeof settings !== "undefined" && settings && (settings.billboardInterval === 0 || settings.billboardInterval === "0")) return false;
      const h = heroElement();
      if (!h || !h.isConnected) return false;
      return h.querySelectorAll(".dx-hero-slide").length >= 2;
    }

    function rotateHeroNow() {
      heroTimer = null;
      if (!canRotateHero()) {
        activeHeroEl = null;
        return false;
      }
      const h = heroElement();
      const focusedInHero = document.activeElement && h.contains(document.activeElement);
      const wantSecondary = !!(focusedInHero && document.activeElement.classList && document.activeElement.classList.contains("dx-btn-secondary"));

      if (typeof hero !== "undefined" && hero && typeof hero.show === "function" && Array.isArray(hero.items) && hero.items.length >= 2) {
        hero.show((hero.index + 1) % hero.items.length);
        if (hero.timer) {
          clearTimeout(hero.timer);
          hero.timer = null;
        }
      } else {
        const slides = [...h.querySelectorAll(".dx-hero-slide")];
        const dots = [...h.querySelectorAll(".dx-hero-dot")];
        const curIdx = Math.max(0, slides.findIndex((s) => s.classList.contains("is-active")));
        const nextIdx = (curIdx + 1) % slides.length;
        slides.forEach((s, i) => s.classList.toggle("is-active", i === nextIdx));
        dots.forEach((d, i) => d.classList.toggle("is-active", i === nextIdx));
      }

      if (focusedInHero) {
        const nextBtn = activeHeroButton(wantSecondary ? "secondary" : "primary");
        if (nextBtn) safeFocus(nextBtn);
      }

      if (canRotateHero()) {
        activeHeroEl = h;
        heroTimer = setTimeout(rotateHeroNow, HERO_ROTATE_MS);
      } else {
        activeHeroEl = null;
      }
      return true;
    }

    function syncHeroTimer() {
      if (!canRotateHero()) {
        stopHeroTimer();
        return;
      }
      const h = heroElement();
      if (activeHeroEl === h && heroTimer) return;
      stopHeroTimer();
      activeHeroEl = h;
      heroTimer = setTimeout(rotateHeroNow, HERO_ROTATE_MS);
    }

    function resetHeroTimer() {
      stopHeroTimer();
      syncHeroTimer();
    }

    function enhanceBillboard() {
      for (const [oldHero, oldHandler] of [...heroClicks]) {
        if (oldHero.isConnected) continue;
        oldHero.removeEventListener("click", oldHandler);
        delete oldHero.dataset.veraTv2HeroWired;
        heroClicks.delete(oldHero);
      }
      const h = heroElement();
      if (!h) return;
      h.querySelectorAll(".dx-hero-kicker").forEach((k) => {
        if (k.getAttribute("aria-hidden") !== "true") k.setAttribute("aria-hidden", "true");
      });
      if (!heroClicks.has(h)) {
        const onHeroClick = (e) => {
          if (e.target && e.target.closest && e.target.closest(".dx-hero-dot")) {
            resetHeroTimer();
          }
        };
        h.dataset.veraTv2HeroWired = "1";
        h.addEventListener("click", onHeroClick);
        heroClicks.set(h, onHeroClick);
      }
      if (typeof hero !== "undefined" && hero && hero.timer) {
        clearTimeout(hero.timer);
        hero.timer = null;
      }
    }

    function setInRows(inRows) {
      const next = !!inRows;
      lastInRows = next;
      document.documentElement.classList.toggle("vera-tv2-inrows", next);
      const nav = navBar();
      if (nav) {
        nav.classList.toggle("vera-tv2-nav-solid", next);
        if (next) nav.setAttribute("data-dx-scrolled", "");
        else {
          const content = boardContent();
          if (!content || (content.scrollTop || 0) <= 8) nav.removeAttribute("data-dx-scrolled");
        }
      }
      syncHeroTimer();
    }

    function openLeaveDialog(anchorEl) {
      const html = `<h2>Leave Vera?</h2>`
        + `<p>Are you sure you want to close Vera?</p>`
        + `<div class="vera-tv2-btns">`
        + `<button type="button" class="vera-tv2-btn" data-leave-act="leave">Leave</button>`
        + `<button type="button" class="vera-tv2-btn" data-leave-act="stay" data-autofocus>Stay</button>`
        + `</div>`;
      stopHeroTimer();
      return VERA_TV2.openModal({
        kind: anchorEl ? "anchored" : "center",
        className: "vera-tv2-leave",
        anchorEl: anchorEl || null,
        html,
        onMount(sheet, entry) {
          sheet.addEventListener("click", (e) => {
            const btn = e.target && e.target.closest ? e.target.closest("[data-leave-act]") : null;
            if (!btn) return;
            e.preventDefault();
            e.stopPropagation();
            if (btn.dataset.leaveAct === "leave") {
              entry.close(false);
              try {
                if (typeof window !== "undefined" && window.__dxbiTv && typeof window.__dxbiTv.exit === "function") {
                  window.__dxbiTv.exit();
                } else if (typeof window !== "undefined" && window.DxbiTV && typeof window.DxbiTV.finish === "function") {
                  window.DxbiTV.finish();
                } else {
                  VERA_TV2.toast("Leaving Vera…");
                }
              } catch (_) {
                VERA_TV2.toast("Leaving Vera…");
              }
            } else {
              entry.close(true);
            }
          });
          sheet.addEventListener("keydown", (e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              const btns = [...sheet.querySelectorAll(".vera-tv2-btn")];
              const i = btns.indexOf(document.activeElement);
              if (btns.length > 1) {
                e.preventDefault();
                e.stopPropagation();
                const next = btns[Math.max(0, Math.min(btns.length - 1, (i < 0 ? 0 : i) + (e.key === "ArrowRight" ? 1 : -1)))];
                if (next) safeFocus(next);
              }
            }
          });
        },
        onClose() {
          syncHeroTimer();
        },
      });
    }

    function cleanup() {
      stopHeroTimer();
      lastInRows = false;
      for (const [h, onHeroClick] of heroClicks) {
        h.removeEventListener("click", onHeroClick);
        delete h.dataset.veraTv2HeroWired;
        h.querySelectorAll(".dx-hero-kicker[aria-hidden='true']").forEach((k) => k.removeAttribute("aria-hidden"));
      }
      heroClicks.clear();
    }

    return {
      heroElement,
      activeHeroSlide,
      activeHeroButton,
      enhanceBillboard,
      stopHeroTimer,
      rotateHeroNow,
      syncHeroTimer,
      setInRows,
      getLastHeroBtnKind: () => lastHeroBtnKind,
      setLastHeroBtnKind: (k) => { lastHeroBtnKind = k; },
      openLeaveDialog,
      cleanup,
    };
  };
})();
}
