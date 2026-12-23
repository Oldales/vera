// Vera TV2: Who's watching + Welcome
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
  (() => {
    const SESSION_KEY = "vera.tv2.whoShown";
    const WELCOME_MS = 2100;
    const handledKeys = typeof WeakSet === "function" ? new WeakSet() : null;

    let el = null;
    let welcomeEl = null;
    let welcomeTimer = null;
    let busy = false;
    let lastTileIndex = 0;
    let windowBound = false;
    let keyActivatedTile = null;

    const esc = (s) => VERA_TV2.esc(s);
    const hasStremio = () => typeof veraStremio !== "undefined" && veraStremio && typeof veraStremio.on === "function" && veraStremio.on();
    const hasParentPin = () => typeof parentPin !== "undefined" && parentPin && typeof parentPin.isSet === "function" && parentPin.isSet();
    // Vera (REV 195): the shared lock rules (viewers.pinLocked / lockedNow / stremioLockedAway, ViewerSafetySpec)
    const lockedNow = () => typeof viewers !== "undefined" && viewers && typeof viewers.lockedNow === "function" && viewers.lockedNow();
    const pinLocked = (x) => (typeof viewers !== "undefined" && viewers && typeof viewers.pinLocked === "function" ? viewers.pinLocked(x) : !!x && !hasStremio() && x.veraPin === "1");
    const stremioLockedAway = (x) => typeof viewers !== "undefined" && viewers && typeof viewers.stremioLockedAway === "function" && viewers.stremioLockedAway(x);
    const kidLevels = () => (typeof KID_LEVELS !== "undefined" && Array.isArray(KID_LEVELS) ? KID_LEVELS : [
      { age: 7, label: "up to 7", note: "Rated for all ages (G, U, TV-Y)" },
      { age: 12, label: "up to 12", note: "Up to PG and 12 (TV-PG)" },
      { age: 15, label: "up to 15", note: "Up to PG-13 and 15 (TV-14)" },
    ]);
    const colourPalette = () => (typeof VERA_COLOURS !== "undefined" && Array.isArray(VERA_COLOURS) ? VERA_COLOURS : [
      "#e50914", "#2f80ff", "#1db954", "#f5a524", "#8b5cf6", "#ec4899", "#14b8a6", "#f97316",
    ]);
    const picturePalette = () => (typeof VERA_PICTURES !== "undefined" && Array.isArray(VERA_PICTURES) ? VERA_PICTURES : [
      "🦊", "🐼", "🐯", "🦁", "🐸", "🐵", "🐶", "🐱", "🐻", "🐨", "🐰", "🐧",
    ]);

    function viewerColour(x) {
      if (typeof veraColour === "function") return veraColour(x);
      return (x && (x.avatarColour || x.colour)) || "#e50914";
    }

    function viewerInitials(name) {
      if (typeof initials === "function") return initials(name);
      const parts = String(name || "?").trim().split(/\s+/);
      return ((parts[0] || "?")[0] + (parts[1] ? parts[1][0] : "")).toUpperCase();
    }

    function viewerAvatarHtml(x) {
      if (typeof veraAvatar === "function") return veraAvatar(x);
      if (x && x.avatarImage) {
        return `${esc(viewerInitials(x.name))}<img class="vera-avatar-img" src="${esc(x.avatarImage)}" alt="" decoding="async" referrerpolicy="no-referrer">`;
      }
      if (x && x.icon) return `<span class="vera-pic-big">${esc(x.icon)}</span>`;
      return esc(viewerInitials(x && x.name));
    }

    function viewerMiniHtml(x) {
      if (typeof veraImage === "function") {
        const img = veraImage(x);
        if (img) return `${esc(viewerInitials(x.name))}<img src="${esc(img)}" alt="" decoding="async" referrerpolicy="no-referrer">`;
      } else if (x && x.avatarImage) {
        return `${esc(viewerInitials(x.name))}<img src="${esc(x.avatarImage)}" alt="" decoding="async" referrerpolicy="no-referrer">`;
      }
      const pic = typeof veraPicture === "function" ? veraPicture(x) : (x && x.icon);
      return pic ? esc(pic) : esc(viewerInitials(x && x.name));
    }

    function badgeText(x) {
      if (!x) return "";
      const stremioOn = hasStremio();
      const badges = [];
      if (x.stremioMaster === "1") badges.push("Admin");
      if ((stremioOn && x.stremioPin === "1") || (!stremioOn && x.veraPin === "1")) badges.push("PIN");
      if (Number(x.kids) > 0) badges.push("Kids");
      return badges.join(" · ");
    }

    function canAddProfile(list) {
      if (lockedNow()) return false;
      if (typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" && restrict.kidsAge() && !restrict.unlocked) return false;
      if (hasStremio()) return veraStremio.adminNow() && list.length < veraStremio.max;
      return list.length < 8;
    }

    function canManageProfiles() {
      return !hasStremio() || veraStremio.adminNow();
    }

    function skipBlur() {
      if (VERA_TV2.isReducedMotion()) return true;
      return typeof settings !== "undefined" && settings && settings.liteMode === "on";
    }

    function backdropUrl() {
      try {
        if (typeof stremioLibrary === "function") {
          let last = null;
          let lastAt = -Infinity;
          for (const i of stremioLibrary()) {
            if (!(i && i.state && i.state.lastWatched)) continue;
            const parsed = Date.parse(i.state.lastWatched);
            const at = Number.isNaN(parsed) ? -Infinity : parsed;
            if (!last || at > lastAt) { last = i; lastAt = at; }
          }
          if (last) {
            if (/^tt\d+$/.test(last._id)) return `https://images.metahub.space/background/medium/${last._id}/img`;
            if (/^https:\/\//.test(last.background || "")) return last.background;
            if (/^https:\/\//.test(last.poster || "")) return last.poster;
          }
        }
        if (typeof hero !== "undefined" && hero && Array.isArray(hero.items) && hero.items.length) {
          const item = hero.items[0];
          const url = typeof hero.background === "function" ? hero.background(item) : (item && item.background);
          if (url && /^https?:\/\//.test(url)) return url;
        }
      } catch (_) {}
      return "";
    }

    function notify(msg) {
      if (typeof VERA_TV2.toast === "function") VERA_TV2.toast(msg);
    }

    const inputs = VERA_TV2._parts.createWhoInputs({
      esc,
      handledKeys,
      hasStremio,
      picturePalette,
      viewerInitials,
    });
    const { safeFocus, isBackKey, isOkKey, handleModalKey, openPinPad, modalOnKeyDown } = inputs;

    const manage = VERA_TV2._parts.createWhoManage({
      esc,
      hasStremio,
      hasParentPin,
      kidLevels,
      colourPalette,
      viewerColour,
      viewerInitials,
      viewerMiniHtml,
      badgeText,
      canManageProfiles,
      notify,
      render: (sel) => render(sel),
      inputs,
    });

    function stopWelcome(resume = true) {
      const had = !!welcomeEl;
      if (welcomeTimer) {
        clearTimeout(welcomeTimer);
        welcomeTimer = null;
      }
      if (welcomeEl && welcomeEl.parentNode) welcomeEl.remove();
      welcomeEl = null;
      if (resume && had && typeof forYouSignals !== "undefined" && typeof forYou !== "undefined" && (forYou.el || forYou.freshEl)) {
        forYouSignals.observeRows([forYou.el, forYou.freshEl]);
      }
    }

    function playWelcome(name, switching = false) {
      const displayName = String(name || "").trim() || "Viewer";
      if (VERA_TV2.isReducedMotion()) {
        stopWelcome(true);
        if (switching) notify(`Switched to ${displayName}`);
        return;
      }
      stopWelcome(false);
      const w = document.createElement("div");
      w.className = "vera-tv2-welcome";
      w.setAttribute("role", "status");
      w.setAttribute("aria-live", "polite");
      w.innerHTML = `<div class="vera-tv2-welcome-v">VERA</div><div class="vera-tv2-welcome-t">Welcome, <b>${esc(displayName)}</b></div>`;
      document.body.appendChild(w);
      welcomeEl = w;
      if (typeof forYouSignals !== "undefined" && typeof forYouSignals.cancelPendingSeen === "function") {
        forYouSignals.cancelPendingSeen();
      }
      welcomeTimer = setTimeout(() => {
        if (welcomeEl === w) stopWelcome();
        else if (w.parentNode) w.remove();
      }, WELCOME_MS);
    }

    function markShown() {
      try {
        if (typeof sessionStorage !== "undefined") sessionStorage.setItem(SESSION_KEY, "1");
      } catch (_) {}
    }

    function alreadyShown() {
      try {
        return typeof sessionStorage !== "undefined" && sessionStorage.getItem(SESSION_KEY) === "1";
      } catch (_) {
        return false;
      }
    }

    function onWindowKey(e) {
      if (!el || !el.isConnected || !VERA_TV2.on()) return;
      if (handleKeyDown(e)) {
        e.preventDefault();
        if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
        else e.stopPropagation();
      }
    }

    function bindWindowKeys() {
      if (windowBound || typeof window === "undefined" || typeof window.addEventListener !== "function") return;
      windowBound = true;
      window.addEventListener("keydown", onWindowKey, true);
    }

    function unbindWindowKeys() {
      if (!windowBound || typeof window === "undefined" || typeof window.removeEventListener !== "function") return;
      windowBound = false;
      window.removeEventListener("keydown", onWindowKey, true);
    }

    function handleWhoKey(e) {
      if (!el || !el.isConnected) return false;
      if (isBackKey(e)) {
        if (!lockedNow()) close(); // (a locked viewer opens with the parental PIN only)
        return true;
      }
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "ArrowUp" && e.key !== "ArrowDown" && e.key !== "Tab") {
        return false;
      }
      const items = [...el.querySelectorAll(".vera-tv2-who-p")];
      const mg = el.querySelector("[data-who-manage]");
      const active = document.activeElement;
      const idx = items.indexOf(active);

      const rectOf = (node) => (node && typeof node.getBoundingClientRect === "function" ? node.getBoundingClientRect() : null);
      const findWrappedNeighbor = (curIdx, dir) => {
        const curRect = rectOf(items[curIdx]);
        if (!curRect || !curRect.height) return null;
        const cx = curRect.left + curRect.width / 2;
        let best = null;
        let bestScore = Infinity;
        for (let i = 0; i < items.length; i++) {
          if (i === curIdx) continue;
          const r = rectOf(items[i]);
          if (!r || !r.height) continue;
          const dy = r.top - curRect.top;
          if (dir > 0 ? dy <= 10 : dy >= -10) continue;
          const score = Math.abs(dy) * 10 + Math.abs((r.left + r.width / 2) - cx);
          if (score < bestScore) { bestScore = score; best = items[i]; }
        }
        return best;
      };

      if (e.key === "Tab") {
        const order = mg ? [...items, mg] : items;
        if (!order.length) return false;
        const pos = order.indexOf(active);
        const next = pos < 0 ? 0 : (pos + (e.shiftKey ? -1 : 1) + order.length) % order.length;
        safeFocus(order[next]);
        return true;
      }

      if (idx >= 0) {
        lastTileIndex = idx;
        if (e.key === "ArrowLeft") { if (idx > 0) safeFocus(items[idx - 1]); return true; }
        if (e.key === "ArrowRight") { if (idx < items.length - 1) safeFocus(items[idx + 1]); return true; }
        if (e.key === "ArrowDown") {
          const below = findWrappedNeighbor(idx, 1);
          if (below) safeFocus(below);
          else if (mg) safeFocus(mg);
          return true;
        }
        if (e.key === "ArrowUp") {
          const above = findWrappedNeighbor(idx, -1);
          if (above) safeFocus(above);
          return true;
        }
      } else if (active === mg) {
        if (e.key === "ArrowUp" && items.length) safeFocus(items[Math.min(lastTileIndex, items.length - 1)]);
        return true;
      } else {
        const target = el.querySelector(".vera-tv2-who-p.is-current") || items[0] || mg;
        if (target) safeFocus(target);
        return true;
      }
      return false;
    }

    function handleKeyDown(e) {
      if (!VERA_TV2.on()) return false;
      if (handledKeys) {
        if (handledKeys.has(e)) return false;
        handledKeys.add(e);
      }
      const handled = VERA_TV2.hasModal()
        ? handleModalKey(e)
        : (el && el.isConnected ? handleWhoKey(e) : false);
      if (handled) {
        if (typeof e.preventDefault === "function") e.preventDefault();
        if (typeof e.stopPropagation === "function") e.stopPropagation();
      }
      return handled;
    }

    function completeSwitch(to, switching) {
      markShown();
      close();
      playWelcome(to.name, switching);
    }

    function switchLocalViewer(id) {
      if (typeof viewers.select === "function") viewers.select(id);
      else if (typeof viewers.use === "function") viewers.use(id);
    }

    async function pickProfile(viewerId, anchorEl) {
      if (busy) return;
      const at = typeof parentPin !== "undefined" && parentPin && typeof parentPin.mark === "function" ? parentPin.mark() : null;
      // Vera (REV 195): a profile with a Stremio PIN while Stremio's profiles aren't loaded: a fresh look first
      if (stremioLockedAway(viewers.list().list.find((x) => x.id === viewerId)) && typeof veraStremio.read === "function") await veraStremio.read().catch(() => {});
      const v = viewers.list();
      const from = viewers.current();
      const to = v.list.find((x) => x.id === viewerId);
      if (!to) return;
      const switching = to.id !== from.id;
      const stremioOn = hasStremio();
      let checked = false;

      if (from && (from.kids || Number(from.maxAge) > 0) && switching && !(stremioOn && to.stremioPin === "1") && hasParentPin()) {
        const ok = await manage.verifyParentPin(`Switching away from ${from.name} needs the parental PIN.`, anchorEl);
        if (!ok) return;
        checked = true;
      }

      // (its Stremio PIN can't be checked here: the parental PIN instead, and with none it stays closed; the one
      // already selected too, just like a switch to it)
      const away = stremioLockedAway(to);
      if (away) {
        if (!hasParentPin()) {
          notify(typeof viewers.awayRefused === "function" ? viewers.awayRefused(to) : `${to.name}'s Stremio PIN can't be checked right now.`);
          return;
        }
        if (!checked) {
          const ok = await manage.verifyParentPin(`${to.name}'s Stremio PIN can't be checked right now. Type the parental PIN.`, anchorEl);
          if (!ok) return;
          checked = true;
        }
      }

      const locked = pinLocked(to);
      if (locked) {
        if (!hasParentPin()) {
          notify(`${to.name} is locked, and this device hasn't the parental PIN yet.`);
          return;
        }
        if (!checked) {
          const ok = await manage.verifyParentPin(`Opening ${to.name} needs the parental PIN.`, anchorEl);
          if (!ok) return;
        }
      }
      if (at && !parentPin.still(at)) return;
      if (!viewers.list().list.some((x) => x.id === to.id)) return;
      if ((locked || away) && typeof viewers.markOpened === "function") viewers.markOpened(to.id);
      // (Stremio opened it: it stays open in this run if Stremio's profiles go)
      const stremioOpened = () => { if ((!at || parentPin.still(at)) && typeof viewers.markOpened === "function") viewers.markOpened(to.id); };

      if (stremioOn) {
        if (to.id === from.id) {
          if (!veraStremio.locked()) {
            stremioOpened();
            completeSwitch(to, false);
            return;
          }
          if (to.stremioPin === "1") {
            openPinPad({
              title: `${to.name}'s PIN`,
              subtitle: `Type ${to.name}'s 4-digit Stremio PIN.`,
              minDigits: 4,
              maxDigits: 4,
              anchorEl,
              async onSubmit(pin) {
                busy = true;
                try {
                  if (await veraStremio.unlock(to.id, pin)) {
                    stremioOpened();
                    completeSwitch(to, false);
                    return true;
                  }
                  return { ok: false, error: "Wrong PIN. Try again." };
                } finally {
                  busy = false;
                }
              },
            });
            return;
          }
          busy = true;
          try {
            if (await veraStremio.unlock(to.id, null)) {
              stremioOpened();
              completeSwitch(to, false);
              return;
            }
            notify("Stremio didn't open the profile. Try again.");
            return;
          } finally {
            busy = false;
          }
        }

        if (to.stremioPin === "1") {
          openPinPad({
            title: `${to.name}'s PIN`,
            subtitle: `Type ${to.name}'s 4-digit Stremio PIN.`,
            minDigits: 4,
            maxDigits: 4,
            anchorEl,
            async onSubmit(pin) {
              busy = true;
              try {
                if (await veraStremio.switchTo(to.id, pin)) {
                  stremioOpened();
                  completeSwitch(to, true);
                  return true;
                }
                return { ok: false, error: "Wrong PIN. Try again." };
              } finally {
                busy = false;
              }
            },
          });
          return;
        }

        busy = true;
        try {
          if (await veraStremio.switchTo(to.id, null)) {
            stremioOpened();
            completeSwitch(to, true);
            return;
          }
          notify("Stremio didn't switch profiles. Try again.");
          return;
        } finally {
          busy = false;
        }
      }

      switchLocalViewer(to.id);
      completeSwitch(to, switching);
    }

    function takeFocus(focusSelector) {
      if (!el || !el.isConnected) return;
      const target = (focusSelector && el.querySelector(focusSelector))
        || el.querySelector(".vera-tv2-who-p.is-current")
        || el.querySelector(".vera-tv2-who-p")
        || el.querySelector("[data-who-manage]");
      if (target) safeFocus(target);
    }

    function render(focusSelector = null) {
      if (!el) return;
      const v = viewers.list();
      const active = el.contains(document.activeElement) ? document.activeElement : null;
      let restoreSel = focusSelector;
      if (!restoreSel && active) {
        if (active.dataset && active.dataset.whoTile) restoreSel = `[data-who-tile="${CSS && CSS.escape ? CSS.escape(active.dataset.whoTile) : active.dataset.whoTile}"]`;
        else if (active.dataset && active.dataset.whoAdd) restoreSel = "[data-who-add]";
        else if (active.dataset && active.dataset.whoManage) restoreSel = "[data-who-manage]";
      }

      const bg = backdropUrl();
      el.classList.toggle("no-blur", skipBlur());
      const tilesHtml = v.list.map((x, i) => `
        <div class="vera-tv2-who-p${x.id === v.current ? " is-current" : ""}" role="button" tabindex="0" data-who-tile="${esc(x.id)}" data-idx="${i}">
          <div class="vera-tv2-who-pic" style="background:${esc(viewerColour(x))}">${viewerAvatarHtml(x)}</div>
          <div class="vera-tv2-who-nm">${esc(x.name)}</div>
          <div class="vera-tv2-who-lk">${esc(badgeText(x))}</div>
        </div>`).join("");
      const addHtml = canAddProfile(v.list) ? `
        <div class="vera-tv2-who-p vera-tv2-who-add" role="button" tabindex="0" data-who-add="1" data-idx="${v.list.length}">
          <div class="vera-tv2-who-pic">+</div>
          <div class="vera-tv2-who-nm">Add profile</div>
          <div class="vera-tv2-who-lk"></div>
        </div>` : "";
      // Vera (REV 195): the profile in use still locked: its ways on (managing with the parental PIN, or signing out
      // and in again, which opens the main profile: viewers.proven) sit behind this one button
      const lockedHere = lockedNow();
      const manageHtml = canManageProfiles() || lockedHere
        ? `<button type="button" class="vera-tv2-who-mg" data-who-manage="1">${lockedHere ? "More options" : "Manage profiles"}</button>`
        : "";

      if (typeof VERA_TV2.holdClearInside === "function") VERA_TV2.holdClearInside(el);
      el.innerHTML = `
        ${bg ? `<img class="vera-tv2-who-blur" src="${esc(bg)}" alt="" decoding="async" referrerpolicy="no-referrer">` : ""}
        <div class="vera-tv2-who-wm">VERA</div>
        <h1>Who's watching?</h1>
        <div class="vera-tv2-who-row">${tilesHtml}${addHtml}</div>
        <div class="vera-tv2-who-hint">Hold OK on a profile to edit it</div>
        ${manageHtml}`;

      for (const tile of el.querySelectorAll("[data-who-tile]")) {
        const id = tile.dataset.whoTile;
        VERA_TV2.holdBind(
          tile,
          (node, release) => { manage.openEditWithPinCheck(id, node, release); },
          (node) => {
            keyActivatedTile = node;
            setTimeout(() => { if (keyActivatedTile === node) keyActivatedTile = null; }, 0);
            pickProfile(id, node);
          }
        );
        tile.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (keyActivatedTile === tile) {
            keyActivatedTile = null;
            return;
          }
          if (tile.classList.contains("vera-tv2-held")) return;
          pickProfile(id, tile);
        });
      }

      const addEl = el.querySelector("[data-who-add]");
      if (addEl) {
        addEl.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); manage.openAddProfile(addEl); });
        addEl.addEventListener("keydown", (e) => {
          if (isOkKey(e)) { e.preventDefault(); e.stopPropagation(); manage.openAddProfile(addEl); }
        });
      }

      const mgEl = el.querySelector("[data-who-manage]");
      if (mgEl) {
        const onManage = () => (lockedNow() ? openLockedOptions(mgEl) : manage.openManageProfiles(mgEl));
        mgEl.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); onManage(); });
        mgEl.addEventListener("keydown", (e) => {
          if (isOkKey(e)) { e.preventDefault(); e.stopPropagation(); onManage(); }
        });
      }

      takeFocus(restoreSel);
    }

    // Vera (REV 195): the locked picker's ways on besides another profile: managing (the parental PIN), or signing out
    async function signOutHere() {
      const { dispatch } = typeof core === "function" ? core() : {};
      if (typeof dispatch !== "function") { notify("Couldn't sign out. Try again."); return; }
      try { await Promise.resolve(dispatch({ action: "Ctx", args: { action: "Logout" } })); } catch (_) { notify("Couldn't sign out. Try again."); return; }
      for (let i = 0; i < 25 && typeof cloudSync !== "undefined" && cloudSync && typeof cloudSync.auth === "function" && cloudSync.auth(); i++) await new Promise((r) => setTimeout(r, 200));
      if (!lockedNow()) close();
      else render();
    }

    function openLockedOptions(anchorEl) {
      const canMg = canManageProfiles();
      VERA_TV2.openModal({
        kind: "center",
        className: "vera-tv2-who-manage",
        anchorEl,
        onKeyDown: modalOnKeyDown,
        html: `
          <h2>More options</h2>
          ${canMg ? `<button type="button" class="vera-tv2-row" data-lk-manage data-autofocus><span>Manage profiles</span><b>Parental PIN</b></button>` : ""}
          <button type="button" class="vera-tv2-row" data-lk-signout${canMg ? "" : " data-autofocus"}><span>Sign out</span><b>Sign in again to open the main profile</b></button>
          <div class="vera-tv2-btns"><button type="button" class="vera-tv2-btn" data-lk-close>Back</button></div>`,
        onMount(sheet, entry) {
          sheet.addEventListener("click", async (e) => {
            if (e.target.closest("[data-lk-manage]")) { entry.close(false); await manage.openManageProfiles(anchorEl); return; }
            if (e.target.closest("[data-lk-signout]")) { entry.close(false); await signOutHere(); return; }
            if (e.target.closest("[data-lk-close]")) entry.close(true);
          });
        },
      });
    }

    function open() {
      if (!VERA_TV2.on()) return;
      if (typeof VERA_TV2.ensure === "function") VERA_TV2.ensure();
      close();
      const root = document.createElement("div");
      root.className = "vera-tv2-who";
      root.setAttribute("role", "dialog");
      root.setAttribute("aria-modal", "true");
      root.setAttribute("aria-label", "Who's watching?");
      root.setAttribute("data-no-focus-lock", "true"); // Stremio's news pop-up pulls the selection back to itself
      for (const type of ["keydown", "keyup", "keypress"]) {
        root.addEventListener(type, (e) => e.stopPropagation());
      }
      root.addEventListener("error", (e) => {
        if (e.target && e.target.matches && e.target.matches("img.vera-avatar-img, img.vera-tv2-who-blur")) {
          e.target.remove();
        }
      }, true);
      document.body.appendChild(root);
      el = root;
      if (typeof whoIsWatching !== "undefined" && whoIsWatching) whoIsWatching.el = root;
      bindWindowKeys();
      render();
      for (const ms of [150, 450]) {
        setTimeout(() => {
          if (el === root && root.isConnected && !VERA_TV2.hasModal() && !root.contains(document.activeElement)) {
            takeFocus();
          }
        }, ms);
      }
    }

    function close() {
      unbindWindowKeys();
      inputs.clearActiveHandlers();
      if (VERA_TV2.hasModal()) VERA_TV2.closeAllModals();
      if (el) {
        if (typeof VERA_TV2.holdClearInside === "function") VERA_TV2.holdClearInside(el);
        el.remove();
      }
      el = null;
      if (typeof whoIsWatching !== "undefined" && whoIsWatching && whoIsWatching.el && whoIsWatching.el.classList && whoIsWatching.el.classList.contains("vera-tv2-who")) {
        whoIsWatching.el = null;
      }
      if (typeof forYouSignals !== "undefined" && typeof forYou !== "undefined" && (forYou.el || forYou.freshEl)) {
        forYouSignals.observeRows([forYou.el, forYou.freshEl]);
      }
    }

    function isOpen() {
      return !!(el && el.isConnected);
    }

    function handleBack() {
      if (VERA_TV2.hasModal()) {
        VERA_TV2.closeTopModal();
        return;
      }
      if (lockedNow()) return; // (a locked viewer opens with the parental PIN only)
      close();
    }

    function onBack() {
      if (!VERA_TV2.on() || !isOpen()) return false;
      handleBack();
      return true;
    }

    const origMaybeShow = typeof whoIsWatching !== "undefined" && whoIsWatching ? whoIsWatching.maybeShow : null;

    async function maybeShow() {
      if (typeof store !== "undefined" && store && store.ready) await store.ready;
      if (!VERA_TV2.on()) {
        return typeof origMaybeShow === "function" ? origMaybeShow.call(whoIsWatching) : undefined;
      }
      if (alreadyShown() && !lockedNow()) return;
      if (typeof currentRoute === "function" && currentRoute() === "player" && !lockedNow()) return;
      if (typeof veraStremio !== "undefined" && veraStremio && !veraStremio.readOnce && typeof veraStremio.read === "function") {
        await veraStremio.read().catch(() => {});
      }
      const multi = typeof viewers !== "undefined" && viewers && viewers.list().list.length > 1;
      // Vera (REV 195): a viewer locked with "Ask for the PIN" shows it every start (the session's "shown" too), with
      // Who's watching off or one viewer
      const showWanted = !!(typeof settings !== "undefined" && settings && settings.whoIsWatching && multi)
        || (typeof veraStremio !== "undefined" && veraStremio && typeof veraStremio.needsPin === "function" && veraStremio.needsPin())
        || lockedNow();
      if (!showWanted) return;
      for (let i = 0; i < 40 && document.querySelector(".dx-splash"); i++) {
        await new Promise((r) => setTimeout(r, 250));
      }
      if (!VERA_TV2.on()) {
        return typeof origMaybeShow === "function" ? origMaybeShow.call(whoIsWatching) : undefined;
      }
      if (alreadyShown() && !lockedNow()) return;
      if (typeof currentRoute === "function" && currentRoute() === "player" && !lockedNow()) return;
      markShown();
      open();
    }

    function teardown() {
      close();
      stopWelcome();
    }

    function ensure() {
      if (el && el.isConnected && !VERA_TV2.on()) teardown();
    }

    if (typeof whoIsWatching !== "undefined" && whoIsWatching) {
      const origOpen = whoIsWatching.open;
      const origClose = whoIsWatching.close;
      const origRender = whoIsWatching.render;
      const origBack = whoIsWatching.back;

      whoIsWatching.open = function () {
        if (VERA_TV2.on()) return open();
        return typeof origOpen === "function" ? origOpen.call(this) : undefined;
      };
      whoIsWatching.close = function () {
        close();
        return typeof origClose === "function" ? origClose.call(this) : undefined;
      };
      whoIsWatching.render = function () {
        if (VERA_TV2.on() && el) return render();
        return typeof origRender === "function" ? origRender.call(this) : undefined;
      };
      whoIsWatching.back = function () {
        if (VERA_TV2.on() && el) return handleBack();
        return typeof origBack === "function" ? origBack.call(this) : undefined;
      };
      whoIsWatching.maybeShow = function () {
        if (VERA_TV2.on()) return maybeShow();
        return typeof origMaybeShow === "function" ? origMaybeShow.call(this) : undefined;
      };
    }

    VERA_TV2.register("who", {
      open,
      close,
      render,
      ensure,
      teardown,
      maybeShow,
      playWelcome,
      onKeyDown: handleKeyDown,
      onBack,
      isOpen,
      authorizeEdit: manage.authorizeEdit,
      get el() { return el; },
    });
  })();
}
