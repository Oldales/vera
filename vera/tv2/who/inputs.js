// Vera TV2 Who's watching — 2D modal D-pad navigation, PIN pad, name keyboard, and avatar picker.
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
(function () {
  "use strict";
  if (typeof VERA_TV2 === "undefined" || !VERA_TV2) return;
  const parts = (VERA_TV2._parts = VERA_TV2._parts || {});

  function safeFocus(node) {
    if (!node || typeof node.focus !== "function") return;
    try { node.focus({ preventScroll: true }); } catch (_) { try { node.focus(); } catch (__) {} }
  }

  function isBackKey(e) {
    return e.key === "Escape" || e.key === "GoBack" || e.key === "BrowserBack" || e.keyCode === 4;
  }

  function isMenuKey(e) {
    return e.key === "ContextMenu" || e.key === "Menu" || e.keyCode === 82 || (e.key === "m" && !e.ctrlKey && !e.metaKey && !e.altKey);
  }

  function isOkKey(e) {
    return e.key === "Enter" || e.key === " " || e.keyCode === 23;
  }

  function isArrowKey(e) {
    return !!e && (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown");
  }

  function visibleFocusables(root) {
    if (!root) return [];
    return [...root.querySelectorAll('button:not([disabled]), [tabindex="0"], input:not([disabled])')]
      .filter((n) => n.offsetParent !== null || n.closest(".vera-tv2-sheet") === root);
  }

  function moveInModal(sheet, key) {
    const active = document.activeElement;
    const all = visibleFocusables(sheet);
    if (!all.length) return false;
    if (!active || !sheet.contains(active)) {
      safeFocus(all[0]);
      return true;
    }

    const groupSelectors = ".vera-tv2-keypad, .vera-tv2-kb, .vera-tv2-swatches, .vera-tv2-who-pic-grid, .vera-tv2-btns";
    const group = active.closest(groupSelectors);

    const moveVerticalOutOf = (currentEl, dir) => {
      const idx = all.indexOf(currentEl);
      if (dir < 0) {
        for (let j = idx - 1; j >= 0; j--) {
          if (!group || !group.contains(all[j])) {
            safeFocus(all[j]);
            return true;
          }
        }
      } else {
        for (let j = idx + 1; j < all.length; j++) {
          if (!group || !group.contains(all[j])) {
            safeFocus(all[j]);
            return true;
          }
        }
      }
      return false;
    };

    if (group) {
      const items = [...group.querySelectorAll('button:not([disabled]), [tabindex="0"]')].filter((n) => all.includes(n));
      const pos = items.indexOf(active);
      if (pos >= 0) {
        if (key === "ArrowLeft") {
          if (pos > 0) safeFocus(items[pos - 1]);
          return true;
        }
        if (key === "ArrowRight") {
          if (pos < items.length - 1) safeFocus(items[pos + 1]);
          return true;
        }
        if (group.classList.contains("vera-tv2-swatches") || group.classList.contains("vera-tv2-btns")) {
          return moveVerticalOutOf(active, key === "ArrowUp" ? -1 : 1);
        }
        if (group.classList.contains("vera-tv2-keypad")) {
          const nextPos = pos + (key === "ArrowUp" ? -3 : 3);
          if (nextPos >= 0 && nextPos < items.length) {
            safeFocus(items[nextPos]);
            return true;
          }
          return moveVerticalOutOf(active, key === "ArrowUp" ? -1 : 1);
        }
        if (group.classList.contains("vera-tv2-who-pic-grid")) {
          const nextPos = pos + (key === "ArrowUp" ? -8 : 8);
          if (nextPos >= 0 && nextPos < items.length) {
            safeFocus(items[nextPos]);
            return true;
          }
          return moveVerticalOutOf(active, key === "ArrowUp" ? -1 : 1);
        }
        if (group.classList.contains("vera-tv2-kb")) {
          const rows = [];
          let row = [];
          let col = 0;
          for (const item of items) {
            const span = item.classList.contains("w3") ? 3 : item.classList.contains("w2") ? 2 : 1;
            if (col + span > 7 && row.length) {
              rows.push(row);
              row = [];
              col = 0;
            }
            row.push({ item, start: col, end: col + span });
            col += span;
          }
          if (row.length) rows.push(row);
          let rIdx = -1;
          let cMid = 0;
          for (let r = 0; r < rows.length; r++) {
            const found = rows[r].find((x) => x.item === active);
            if (found) {
              rIdx = r;
              cMid = (found.start + found.end - 1) / 2;
              break;
            }
          }
          if (rIdx >= 0) {
            const targetRow = rIdx + (key === "ArrowUp" ? -1 : 1);
            if (targetRow >= 0 && targetRow < rows.length) {
              let best = rows[targetRow][0];
              let bestDist = Infinity;
              for (const cand of rows[targetRow]) {
                const dist = Math.abs((cand.start + cand.end - 1) / 2 - cMid);
                if (dist < bestDist) { bestDist = dist; best = cand; }
              }
              safeFocus(best.item);
              return true;
            }
            return moveVerticalOutOf(active, key === "ArrowUp" ? -1 : 1);
          }
        }
      }
    }

    const idx = all.indexOf(active);
    if (key === "ArrowUp" || key === "ArrowDown") {
      const dir = key === "ArrowUp" ? -1 : 1;
      const nextIdx = Math.max(0, Math.min(all.length - 1, idx + dir));
      safeFocus(all[nextIdx]);
      return true;
    }
    return true;
  }

  parts.createWhoInputs = function createWhoInputs({ esc, handledKeys, hasStremio, picturePalette, viewerInitials }) {
    let activePinHandler = null;
    let activeTextHandler = null;

    function clearActiveHandlers() {
      activePinHandler = null;
      activeTextHandler = null;
    }

    function handleModalKey(e) {
      const sheets = document.querySelectorAll(".vera-tv2-modal .vera-tv2-sheet");
      const sheet = sheets[sheets.length - 1];
      if (!sheet) return false;

      if (isBackKey(e)) {
        VERA_TV2.closeTopModal();
        return true;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        if (activePinHandler && activePinHandler(e)) return true;
        if (activeTextHandler && activeTextHandler(e)) return true;
        if (e.key === "Backspace") {
          VERA_TV2.closeTopModal();
          return true;
        }
        return true;
      }
      if (activePinHandler && /^\d$/.test(e.key)) {
        return activePinHandler(e);
      }
      if (activeTextHandler && e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        return activeTextHandler(e);
      }
      if (isArrowKey(e)) {
        return moveInModal(sheet, e.key);
      }
      if (isOkKey(e)) {
        const active = document.activeElement;
        if (active && sheet.contains(active) && typeof active.click === "function") {
          active.click();
          return true;
        }
      }
      return false;
    }

    // Core asks the top modal's onKeyDown first, before its generic linear arrows
    function modalOnKeyDown(e, entry) {
      if (!isArrowKey(e)) return false;
      if (handledKeys) {
        if (handledKeys.has(e)) return true;
        handledKeys.add(e);
      }
      const sheets = document.querySelectorAll(".vera-tv2-modal .vera-tv2-sheet");
      const sheet = (entry && entry.sheet) || sheets[sheets.length - 1];
      if (!sheet) return false;
      const handled = moveInModal(sheet, e.key);
      if (handled && typeof e.preventDefault === "function") e.preventDefault();
      return handled;
    }

    function openPinPad({ title, subtitle = "", minDigits = 4, maxDigits = 4, anchorEl = null, allowEmpty = false, onSubmit }) {
      let digits = "";
      let submitting = false;
      const keypadNums = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"];
      const boxesCount = () => Math.max(4, Math.min(maxDigits, digits.length || 4));
      const html = `
        <h2>${esc(title || "Enter PIN")}</h2>
        ${subtitle ? `<p>${esc(subtitle)}</p>` : ""}
        <div class="vera-tv2-digits">${"<span></span>".repeat(4)}</div>
        <p class="vera-tv2-pin-status" role="status" aria-live="polite"></p>
        <div class="vera-tv2-keypad">
          ${keypadNums.map((n) => `<button type="button" class="vera-tv2-btn" data-pin-digit="${n}">${n}</button>`).join("")}
          <button type="button" class="vera-tv2-btn" data-pin-del>Delete</button>
          <button type="button" class="vera-tv2-btn" data-pin-ok data-autofocus>OK</button>
        </div>
        <div class="vera-tv2-btns">
          ${allowEmpty ? `<button type="button" class="vera-tv2-btn" data-pin-clear>Remove PIN</button>` : ""}
          <button type="button" class="vera-tv2-btn" data-pin-cancel>Cancel</button>
        </div>`;

      let modalEntry = null;
      const updateView = (message = "") => {
        if (!modalEntry || !modalEntry.sheet) return;
        const boxes = modalEntry.sheet.querySelector(".vera-tv2-digits");
        if (boxes) {
          const n = boxesCount();
          boxes.innerHTML = Array.from({ length: n }, (_, i) => `<span>${digits[i] ? "●" : ""}</span>`).join("");
        }
        const status = modalEntry.sheet.querySelector(".vera-tv2-pin-status");
        if (status) status.textContent = message;
      };

      const submit = async (overrideDigits) => {
        if (submitting) return;
        const value = overrideDigits !== undefined ? overrideDigits : digits;
        if (overrideDigits === undefined && value.length < minDigits) {
          updateView(minDigits === 4 && maxDigits === 4 ? "Enter all four digits." : `Enter ${minDigits} to ${maxDigits} digits.`);
          return;
        }
        submitting = true;
        if (overrideDigits === undefined) updateView("Checking…");
        try {
          const res = await onSubmit(value);
          if (res === true || (res && res.ok)) {
            modalEntry.close(false);
            return;
          }
          digits = "";
          updateView((res && res.error) || "Wrong PIN. Try again.");
        } catch (err) {
          digits = "";
          updateView((err && err.message) || "Couldn't verify PIN.");
        } finally {
          submitting = false;
        }
      };

      const prevHandler = activePinHandler;
      const pinHandler = (e) => {
        if (/^\d$/.test(e.key)) {
          if (digits.length < maxDigits) {
            digits += e.key;
            updateView("");
          }
          return true;
        }
        if (e.key === "Backspace") {
          if (digits.length) {
            digits = digits.slice(0, -1);
            updateView("");
            return true;
          }
          modalEntry.close(true);
          return true;
        }
        if (e.key === "Delete") {
          if (digits.length) {
            digits = digits.slice(0, -1);
            updateView("");
          }
          return true;
        }
        return false;
      };
      activePinHandler = pinHandler;

      modalEntry = VERA_TV2.openModal({
        kind: "center",
        className: "vera-tv2-who-pin",
        anchorEl,
        html,
        onKeyDown: modalOnKeyDown,
        onMount(sheet, entry) {
          sheet.addEventListener("click", (e) => {
            const dBtn = e.target.closest("[data-pin-digit]");
            if (dBtn) {
              if (digits.length < maxDigits) {
                digits += dBtn.dataset.pinDigit;
                updateView("");
              }
              return;
            }
            if (e.target.closest("[data-pin-del]")) {
              if (digits.length) {
                digits = digits.slice(0, -1);
                updateView("");
              }
              return;
            }
            if (e.target.closest("[data-pin-ok]")) { submit(); return; }
            if (e.target.closest("[data-pin-clear]")) { submit(""); return; }
            if (e.target.closest("[data-pin-cancel]")) entry.close(true);
          });
        },
        onClose() {
          if (activePinHandler === pinHandler) activePinHandler = prevHandler;
        },
      });
      return modalEntry;
    }

    function openNameKeyboard({ title = "Profile name", initialValue = "", anchorEl = null, onDone }) {
      let value = String(initialValue || "").slice(0, 20);
      const keys = "abcdefghijklmnopqrstuvwxyz1234567890".split("");
      const html = `
        <h2>${esc(title)}</h2>
        <div class="vera-tv2-entry" data-placeholder="${esc(title)}">${esc(value)}</div>
        <div class="vera-tv2-kb">
          ${keys.map((c) => `<button type="button" class="vera-tv2-key" data-kb-key="${c}">${c.toUpperCase()}</button>`).join("")}
          <button type="button" class="vera-tv2-key w3" data-kb-key=" ">Space</button>
          <button type="button" class="vera-tv2-key w2" data-kb-key="del">Delete</button>
          <button type="button" class="vera-tv2-key w2" data-kb-key="clr">Clear</button>
        </div>
        <div class="vera-tv2-btns">
          <button type="button" class="vera-tv2-btn" data-kb-cancel>Cancel</button>
          <button type="button" class="vera-tv2-btn" data-kb-done data-autofocus>Done</button>
        </div>`;

      let modalEntry = null;
      const refresh = () => {
        if (!modalEntry || !modalEntry.sheet) return;
        const entryEl = modalEntry.sheet.querySelector(".vera-tv2-entry");
        if (entryEl) entryEl.textContent = value;
      };
      const applyKey = (c) => {
        if (c === "del") value = value.replace(/.$/su, "");
        else if (c === "clr") value = "";
        else if (value.length < 20) value = (value + c).slice(0, 20);
        refresh();
      };

      const prevHandler = activeTextHandler;
      activeTextHandler = (e) => {
        if (e.key === "Backspace") {
          if (value.length) {
            applyKey("del");
            return true;
          }
          modalEntry.close(true);
          return true;
        }
        if (e.key === "Delete") {
          if (value.length) applyKey("del");
          return true;
        }
        if (e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          applyKey(e.key);
          return true;
        }
        return false;
      };

      modalEntry = VERA_TV2.openModal({
        kind: "center",
        className: "vera-tv2-who-namekb",
        anchorEl,
        html,
        onKeyDown: modalOnKeyDown,
        onMount(sheet, entry) {
          sheet.addEventListener("click", (e) => {
            const k = e.target.closest("[data-kb-key]");
            if (k) { applyKey(k.dataset.kbKey); return; }
            if (e.target.closest("[data-kb-cancel]")) { entry.close(true); return; }
            if (e.target.closest("[data-kb-done]")) {
              const next = value.trim().slice(0, 20);
              entry.close(true);
              if (onDone) onDone(next);
            }
          });
        },
        onClose() {
          activeTextHandler = prevHandler;
        },
      });
      return modalEntry;
    }

    function openPicturePicker(draft, { viewerId = null, anchorEl = null, onPick }) {
      const pics = picturePalette();
      const stremioAvatars = hasStremio() && typeof veraStremio.avatars === "function" ? veraStremio.avatars() : [];
      const shows = typeof veraCharacters !== "undefined" && veraCharacters && typeof veraCharacters.shows === "function" && viewerId
        ? veraCharacters.shows(viewerId).slice(0, 8)
        : [];

      const renderMain = () => `
        <h2>Choose avatar</h2>
        <p>Pick initials, an icon${stremioAvatars.length ? ", a Stremio avatar" : ""}${shows.length ? ", or a character from your shows" : ""}.</p>
        <div class="vera-tv2-who-pic-grid">
          <button type="button" class="vera-tv2-who-pic-btn${!draft.icon && !draft.avatarImage ? " is-on" : ""}" data-pic-initials data-autofocus>${esc(viewerInitials(draft.name))}</button>
          ${pics.slice(0, 23).map((p) => `<button type="button" class="vera-tv2-who-pic-btn${draft.icon === p && !draft.avatarImage ? " is-on" : ""}" data-pic-emoji="${esc(p)}">${esc(p)}</button>`).join("")}
        </div>
        ${stremioAvatars.length ? `
          <div class="vera-tv2-who-pic-grid">
            ${stremioAvatars.map((u, i) => `<button type="button" class="vera-tv2-who-pic-btn${draft.avatarImage === u ? " is-on" : ""}" data-pic-img="${esc(u)}" aria-label="Avatar ${i + 1}"><img src="${esc(u)}" alt="" loading="lazy" decoding="async"></button>`).join("")}
          </div>` : ""}
        ${shows.length ? `
          <div class="vera-tv2-who-pic-grid">
            ${shows.map((s, i) => `<button type="button" class="vera-tv2-who-pic-btn" data-pic-show="${i}" title="${esc(s.name)}">${s.poster ? `<img src="${esc(s.poster)}" alt="${esc(s.name)}" loading="lazy" decoding="async">` : esc(viewerInitials(s.name))}</button>`).join("")}
          </div>` : ""}
        <div class="vera-tv2-btns"><button type="button" class="vera-tv2-btn" data-pic-close>Back</button></div>`;

      return VERA_TV2.openModal({
        kind: "center",
        className: "vera-tv2-who-pics",
        anchorEl,
        html: renderMain(),
        onKeyDown: modalOnKeyDown,
        onMount(sheet, entry) {
          let showCharacters = null;
          sheet.addEventListener("click", async (e) => {
            if (e.target.closest("[data-pic-close]")) { entry.close(true); return; }
            if (e.target.closest("[data-pic-back]")) {
              showCharacters = null;
              entry.update(renderMain(), "[data-autofocus]");
              return;
            }
            if (e.target.closest("[data-pic-initials]")) {
              draft.icon = "";
              draft.avatarImage = "";
              entry.close(true);
              if (onPick) onPick();
              return;
            }
            const em = e.target.closest("[data-pic-emoji]");
            if (em) {
              draft.icon = em.dataset.picEmoji;
              draft.avatarImage = "";
              entry.close(true);
              if (onPick) onPick();
              return;
            }
            const im = e.target.closest("[data-pic-img]");
            if (im) {
              draft.icon = "";
              draft.avatarImage = im.dataset.picImg;
              entry.close(true);
              if (onPick) onPick();
              return;
            }
            const ch = e.target.closest("[data-pic-char]");
            if (ch && showCharacters) {
              const picked = showCharacters[Number(ch.dataset.picChar)];
              if (picked) {
                draft.icon = "";
                draft.avatarImage = picked.image;
                entry.close(true);
                if (onPick) onPick();
              }
              return;
            }
            const sh = e.target.closest("[data-pic-show]");
            if (sh && typeof veraCharacters !== "undefined") {
              const show = shows[Number(sh.dataset.picShow)];
              if (!show) return;
              entry.update(`<h2>${esc(show.name)}</h2><p>Loading characters…</p><div class="vera-tv2-btns"><button type="button" class="vera-tv2-btn" data-pic-back data-autofocus>Back</button></div>`, "[data-autofocus]");
              try {
                const chars = await veraCharacters.of(show);
                showCharacters = chars;
                if (!chars || !chars.length) {
                  entry.update(`<h2>${esc(show.name)}</h2><p>No character pictures found for this show.</p><div class="vera-tv2-btns"><button type="button" class="vera-tv2-btn" data-pic-back data-autofocus>Back</button></div>`, "[data-autofocus]");
                  return;
                }
                entry.update(`
                  <h2>${esc(show.name)}</h2>
                  <div class="vera-tv2-who-pic-grid">
                    ${chars.slice(0, 24).map((c, idx) => `<button type="button" class="vera-tv2-who-pic-btn" data-pic-char="${idx}" title="${esc(c.name)}"><img src="${esc(c.image)}" alt="${esc(c.name)}" loading="lazy" decoding="async"></button>`).join("")}
                  </div>
                  <div class="vera-tv2-btns"><button type="button" class="vera-tv2-btn" data-pic-back>Back</button></div>`, "[data-pic-char]");
              } catch (_) {
                entry.update(`<h2>${esc(show.name)}</h2><p>Couldn't load characters right now.</p><div class="vera-tv2-btns"><button type="button" class="vera-tv2-btn" data-pic-back data-autofocus>Back</button></div>`, "[data-autofocus]");
              }
            }
          });
        },
      });
    }

    return {
      safeFocus,
      isBackKey,
      isMenuKey,
      isOkKey,
      isArrowKey,
      handleModalKey,
      modalOnKeyDown,
      clearActiveHandlers,
      openPinPad,
      openNameKeyboard,
      openPicturePicker,
    };
  };
})();
}
