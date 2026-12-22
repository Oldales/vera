// Vera TV2 — Shared Mood modals (Undo delete, Hold-OK menu, Create/Edit custom mood)
// Used by both Home (vera/tv2/home/moods.js) and Search (vera/tv2/search/moods.js).
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
(function () {
  "use strict";
  if (typeof VERA_TV2 === "undefined" || !VERA_TV2) return;

  const esc = (s) => VERA_TV2.esc(s);
  const cssEsc = (s) => (typeof CSS !== "undefined" && CSS && typeof CSS.escape === "function"
    ? CSS.escape(String(s || ""))
    : String(s || "").replace(/[^a-zA-Z0-9_-]/g, "\\$&"));

  const safeFocus = (el) => {
    if (!el || typeof el.focus !== "function") return;
    try { el.focus({ preventScroll: true }); } catch (_) { try { el.focus(); } catch (__) {} }
  };

  const MOOD_HOLD_ICONS = {
    edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
    star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21 7 14.2l-5-4.9 6.9-1L12 2z"/></svg>',
    starFilled: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21 7 14.2l-5-4.9 6.9-1L12 2z"/></svg>',
    pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 1 1 0 0 0 1-1V4H7v1a1 1 0 0 0 1 1 1 1 0 0 1 1 1z"/></svg>',
  };

  let undoTimer = null;

  function clearUndoTimer() {
    if (undoTimer) {
      clearTimeout(undoTimer);
      undoTimer = null;
    }
  }

  function hasTmdbKey() {
    return !!(typeof apiKey === "function" ? apiKey("tmdbKey") : typeof settings !== "undefined" && settings && (settings.tmdbKey || "").trim());
  }

  function openMoodUndoModal(mood, undo, opts = {}) {
    if (!undo || typeof veraSearch === "undefined" || !veraSearch || typeof veraSearch.restoreCustomMood !== "function") return null;
    clearUndoTimer();
    const guardToken = typeof opts.captureViewer === "function" ? opts.captureViewer() : null;
    const sameViewer = () => (typeof opts.isSameViewer === "function" ? opts.isSameViewer(guardToken) : true);
    const bodyText = opts.bodyText || "Restore this custom mood or continue browsing.";
    const restoreSelector = opts.restoreSelector || ".vera-tv2-moods-row .vera-tv2-mood";

    return VERA_TV2.openModal({
      kind: "center",
      className: "vera-tv2-undo",
      restoreSelector,
      html: `<h2>Deleted “${esc(mood.name)}”</h2>`
        + `<p>${esc(bodyText)}</p>`
        + `<div class="vera-tv2-btns">`
        + `<button type="button" class="vera-tv2-btn" data-act="undo" data-autofocus>Undo</button>`
        + `<button type="button" class="vera-tv2-btn" data-act="done">Done</button>`
        + `</div>`,
      onMount(sheet, entry) {
        undoTimer = setTimeout(() => {
          undoTimer = null;
          entry.close(true);
        }, 5000);
        sheet.addEventListener("click", (e) => {
          const btn = e.target && e.target.closest ? e.target.closest("[data-act]") : null;
          if (!btn) return;
          e.preventDefault();
          e.stopPropagation();
          if (btn.dataset.act === "undo") {
            if (!sameViewer()) { entry.close(true); return; }
            const r = veraSearch.restoreCustomMood(undo);
            entry.close(false);
            if (typeof opts.onRestored === "function") opts.onRestored(!!(r && r.ok), mood);
            VERA_TV2.toast(r && r.ok ? `Restored ${mood.name}` : `Couldn't restore ${mood.name}`);
          } else {
            entry.close(true);
          }
        });
      },
      onClose() {
        clearUndoTimer();
      },
    });
  }

  function openMoodHoldMenu(pill, mood, release, opts = {}) {
    if (!pill || !mood) {
      if (release) release();
      return null;
    }
    const st = (typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.moodsState === "function" ? veraSearch.moodsState() : null) || {};
    const isFav = Array.isArray(st.favorites) && st.favorites.includes(mood.id);
    const isPin = Array.isArray(st.pinnedHome) && st.pinnedHome.includes(mood.id);
    const canFav = typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.toggleMoodFavorite === "function";
    const canPin = typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.toggleMoodPin === "function";
    const canEdit = !!(mood.custom && typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.updateCustomMood === "function");
    const canDel = !!(mood.custom && typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.deleteCustomMood === "function");

    const items = [];
    if (canEdit) {
      items.push({
        action: "edit",
        icon: MOOD_HOLD_ICONS.edit,
        label: "Edit mood",
        sub: "Update prompt, length or hidden gems",
      });
    }
    if (canFav) {
      items.push({
        action: "favorite",
        icon: isFav ? MOOD_HOLD_ICONS.starFilled : MOOD_HOLD_ICONS.star,
        label: isFav ? "Remove from favorites" : "Favorite",
        sub: isFav ? "Keep in normal mood order" : "Show first in Moods",
      });
    }
    if (canPin) {
      items.push({
        action: "pin",
        icon: MOOD_HOLD_ICONS.pin,
        label: isPin ? "Unpin from Home" : "Pin to Home",
        sub: isPin ? "Remove this mood row from Home" : "Show a row of picks on Home",
      });
    }
    if (canDel) {
      items.push({
        action: "delete",
        icon: VERA_TV2.icons.trash,
        label: "Delete mood",
        sub: "Remove this custom mood",
      });
    }
    if (!items.length) {
      items.push({ action: "open", icon: VERA_TV2.icons.play, label: "Open mood", sub: "" });
    }

    const rawColor = String(mood.color || mood.light || "").trim();
    const color = /^#[0-9a-f]{3,8}$/i.test(rawColor) ? rawColor : "#9ad5ca";
    const headHtml = opts.headerIconHtml
      ? `<div class="vera-tv2-hold-head vera-tv2-mood-hold-head">`
        + `<span class="vera-tv2-mood-hold-ic" style="color:${esc(color)}">${opts.headerIconHtml}</span>`
      : `<div class="vera-tv2-hold-head">`
        + `<span class="vera-tv2-mood-hold-dot" style="background:${esc(color)}"></span>`;
    const html = headHtml
      + `<div class="vera-tv2-hold-meta"><h2>${esc(mood.name)}</h2><span>${esc(mood.line || (mood.custom ? "Custom mood" : "Mood"))}</span></div>`
      + `</div>`
      + items.map((it, idx) =>
        `<button type="button" class="vera-tv2-row" data-mood-act="${esc(it.action)}" data-idx="${idx}">`
        + `<span class="lf">${it.icon}<span>${esc(it.label)}${it.sub ? `<small>${esc(it.sub)}</small>` : ""}</span></span>`
        + `</button>`
      ).join("");

    pill.classList.add("vera-tv2-held");
    if (typeof opts.onOpenModal === "function") opts.onOpenModal();

    return VERA_TV2.openModal({
      kind: "anchored",
      className: "vera-tv2-hold",
      anchorEl: pill,
      html,
      onMount(sheet, entry) {
        sheet.addEventListener("click", (e) => {
          const btn = e.target && e.target.closest ? e.target.closest("[data-mood-act]") : null;
          if (!btn) return;
          e.preventDefault();
          e.stopPropagation();
          const act = btn.dataset.moodAct;
          if (act === "open") {
            entry.close(false);
            if (typeof opts.onOpen === "function") opts.onOpen(mood);
            return;
          }
          if (act === "edit") {
            entry.close(false);
            if (typeof opts.onEdit === "function") opts.onEdit(pill, mood);
            return;
          }
          if (act === "favorite") {
            const res = veraSearch.toggleMoodFavorite(mood.id);
            entry.close(false);
            if (typeof opts.onChanged === "function") opts.onChanged("favorite", mood, res);
            if (!res || res.ok === false) VERA_TV2.toast("Couldn't update favorites");
            else VERA_TV2.toast(res.favorited ? "Added to favorites" : "Removed from favorites");
            return;
          }
          if (act === "pin") {
            const res = veraSearch.toggleMoodPin(mood.id);
            entry.close(false);
            if (typeof opts.onChanged === "function") opts.onChanged("pin", mood, res);
            if (!res || res.ok === false) {
              VERA_TV2.toast(res && res.reason === "limit" ? "You can pin up to 4 moods on Home" : "Couldn't update pinned moods");
              return;
            }
            VERA_TV2.toast(res.pinned ? "Pinned to Home" : "Unpinned from Home");
            return;
          }
          if (act === "delete") {
            const res = veraSearch.deleteCustomMood(mood.id);
            entry.close(false);
            if (typeof opts.onChanged === "function") opts.onChanged("delete", mood, res);
            if (!res || !res.ok) {
              VERA_TV2.toast(`Couldn't delete ${mood.name}`);
              return;
            }
            VERA_TV2.toast(`Deleted ${mood.name}`);
            if (res.undo && typeof veraSearch.restoreCustomMood === "function") {
              if (typeof opts.onUndo === "function") opts.onUndo(mood, res.undo);
            }
          }
        });
        if (opts.blockHorizontal) {
          sheet.addEventListener("keydown", (e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              e.stopPropagation();
            }
          });
        }
      },
      onClose() {
        pill.classList.remove("vera-tv2-held");
        if (release) release();
        if (typeof opts.onCloseModal === "function") opts.onCloseModal();
      },
    });
  }

  function openCreateMoodModal(anchorEl, opts = {}) {
    const editMood = opts && opts.editMood && opts.editMood.custom ? opts.editMood : null;
    if (typeof veraSearch === "undefined" || !veraSearch || typeof veraSearch.createCustomMood !== "function") return null;
    if (editMood && typeof veraSearch.updateCustomMood !== "function") return null;
    if (!hasTmdbKey()) {
      VERA_TV2.toast("Add a TMDB key in Vera settings to create custom moods");
      return null;
    }

    const isKids = () => (typeof opts.isKidsMode === "function" ? !!opts.isKidsMode() : false);
    const getViewerId = () => (typeof opts.getViewerId === "function" ? opts.getViewerId() : "");
    const getViewerSig = () => (typeof opts.getViewerSig === "function"
      ? opts.getViewerSig()
      : (typeof VERA_TV2.viewerSig === "function" ? VERA_TV2.viewerSig() : ""));

    const KEYS = "abcdefghijklmnopqrstuvwxyz1234567890".split("");
    const TYPE_OPTS = [
      { id: "all", label: "All" },
      { id: "movie", label: "Films" },
      { id: "series", label: "Series" },
    ];
    const hasVoice = typeof VERA_TV2.hasVoiceInput === "function"
      ? VERA_TV2.hasVoiceInput()
      : (typeof window !== "undefined" && window.StremioEnhancedAPI && typeof window.StremioEnhancedAPI.veraVoiceSearch === "function");
    const restoreSelector = opts.restoreSelector || '[data-act="create-mood"]';
    const rawSug = !editMood && typeof veraSearch.moodSuggestions === "function"
      ? (veraSearch.moodSuggestions(isKids()) || []).slice(0, 4)
      : [];
    const chips = rawSug.filter((x) => x && x.label && x.prompt);

    let prompt = editMood ? String(editMood.line || editMood.name || "") : "";
    const initialPrompt = prompt;
    let selectedType = editMood && (editMood.type === "movie" || editMood.type === "series") ? editMood.type : "all";
    const initialType = selectedType;
    let quickOnly = !!(editMood && editMood.length === "short");
    let gemsOnly = !!(editMood && editMood.obscurity === "gems");
    let quickTouched = false;
    let gemsTouched = false;
    let busy = false;
    const describeState = () => {
      if (isKids() || typeof veraSearch.setMoodSearchConsent !== "function") return null;
      const d = (veraSearch.moodsState() || {}).descriptionSearch;
      return d && d.available ? d : null;
    };
    const describeFirst = describeState();
    const canDescribe = !!describeFirst;
    let describeOn = canDescribe && describeFirst.on === true;
    const adultState = () => {
      if (isKids() || typeof veraSearch.setAdultContent !== "function") return null;
      const a = (veraSearch.moodsState() || {}).adultContent;
      return a && a.available ? a : null;
    };
    const adultFirst = adultState();
    const canAdult = !!adultFirst;
    let adultOn = canAdult && adultFirst.on === true;
    const canMoodAdultOnly = canAdult && !(editMood && editMood.kidsSafe);
    let moodAdultOnly = canMoodAdultOnly && Boolean(editMood && editMood.includeAdult === true);
    let moodAdultOnlyTouched = false;
    let voiceListening = false;
    let closed = false;
    let colHint = 0;
    let activeModal = null;
    let activeSheet = null;
    const handledKeys = typeof WeakSet === "function" ? new WeakSet() : null;

    const chipRow = chips.length
      ? [chips.map((_, idx) => ({ k: `cm-chip-${idx}`, c0: Math.min(6, Math.floor((idx * 7) / chips.length)), c1: Math.min(6, Math.floor(((idx + 1) * 7) / chips.length) - 1) }))]
      : [];
    const optRow = [
      { k: "cm-t-all", c0: 0, c1: 0 },
      { k: "cm-t-movie", c0: 1, c1: 1 },
      { k: "cm-t-series", c0: 2, c1: 2 },
      { k: "cm-o-short", c0: 3, c1: 3 },
      { k: "cm-o-gems", c0: 4, c1: hasVoice ? 5 : 6 },
      ...(hasVoice ? [{ k: "cm-voice", c0: 6, c1: 6 }] : []),
    ];
    const gridRows = [
      ...chipRow,
      optRow,
      ...(canDescribe ? [[{ k: "cm-desc", c0: 0, c1: 6 }]] : []),
      ...(canAdult ? [[{ k: "cm-adult", c0: 0, c1: 6 }]] : []),
      ...(canMoodAdultOnly ? [[{ k: "cm-adult-only", c0: 0, c1: 6 }]] : []),
      ...[0, 7, 14, 21, 28].map((off) =>
        KEYS.slice(off, off + 7).map((c, idx) => ({ k: `cm-k-${c}`, c0: idx, c1: idx }))
      ),
      [
        { k: "cm-k-0", c0: 0, c1: 0 },
        { k: "cm-k-sp", c0: 1, c1: 3 },
        { k: "cm-k-del", c0: 4, c1: 5 },
        { k: "cm-k-clr", c0: 6, c1: 6 },
      ],
      [
        { k: "cm-cancel", c0: 0, c1: 2 },
        { k: "cm-create", c0: 3, c1: 6 },
      ],
    ];

    const findCell = (k) => {
      for (let r = 0; r < gridRows.length; r++) {
        const c = gridRows[r].findIndex((x) => x.k === k);
        if (c >= 0) return { r, c, item: gridRows[r][c] };
      }
      return null;
    };

    const pickCol = (row, col) => {
      let best = row[0];
      let bestDist = Infinity;
      for (const cell of row) {
        const d = col >= cell.c0 && col <= cell.c1 ? 0 : Math.min(Math.abs(col - cell.c0), Math.abs(col - cell.c1));
        if (d < bestDist) { bestDist = d; best = cell; }
      }
      return best;
    };

    const syncUi = () => {
      if (!activeSheet) return;
      const entryEl = activeSheet.querySelector(".vera-tv2-entry");
      if (entryEl) entryEl.textContent = prompt;
      for (const tBtn of activeSheet.querySelectorAll(".vera-tv2-cm-type[data-type]")) {
        tBtn.classList.toggle("sel", tBtn.dataset.type === selectedType);
      }
      const shortBtn = activeSheet.querySelector('[data-k="cm-o-short"]');
      if (shortBtn) shortBtn.classList.toggle("sel", quickOnly);
      const gemsBtn = activeSheet.querySelector('[data-k="cm-o-gems"]');
      if (gemsBtn) gemsBtn.classList.toggle("sel", gemsOnly);
      const descBtn = activeSheet.querySelector('[data-k="cm-desc"]');
      if (descBtn) {
        descBtn.classList.toggle("sel", describeOn);
        descBtn.setAttribute("aria-checked", String(describeOn));
        const word = descBtn.querySelector("b");
        if (word) word.textContent = describeOn ? "On" : "Off";
      }
      const adultBtn = activeSheet.querySelector('[data-k="cm-adult"]');
      if (adultBtn) {
        adultBtn.classList.toggle("sel", adultOn);
        adultBtn.setAttribute("aria-checked", String(adultOn));
        const word = adultBtn.querySelector("b");
        if (word) word.textContent = adultOn ? "On" : "Off";
      }
      const adultOnlyBtn = activeSheet.querySelector('[data-k="cm-adult-only"]');
      if (adultOnlyBtn) {
        const effectiveOnly = adultOn && moodAdultOnly;
        adultOnlyBtn.classList.toggle("sel", effectiveOnly);
        adultOnlyBtn.setAttribute("aria-checked", String(effectiveOnly));
        const word = adultOnlyBtn.querySelector("b");
        if (word) word.textContent = effectiveOnly ? "On" : "Off";
      }
      const statusEl = activeSheet.querySelector(".vera-tv2-cm-status");
      if (statusEl) statusEl.textContent = busy ? (editMood ? "Saving mood…" : "Creating mood…") : "";
      const createBtn = activeSheet.querySelector('[data-k="cm-create"]');
      if (createBtn) createBtn.textContent = busy ? (editMood ? "Saving…" : "Creating mood…") : (editMood ? "Save" : "Create");
    };

    const submitCreate = async () => {
      if (busy || closed) return;
      const clean = prompt.trim();
      if (!clean) {
        VERA_TV2.toast("Describe a mood first");
        const firstKey = activeSheet && activeSheet.querySelector('[data-k="cm-k-a"]');
        if (firstKey) safeFocus(firstKey);
        return;
      }
      if (!hasTmdbKey()) {
        VERA_TV2.toast("Add a TMDB key in Vera settings to create custom moods");
        return;
      }
      busy = true;
      syncUi();
      const openedViewer = getViewerId();
      const openedViewerSig = getViewerSig();
      const kids = isKids();
      const extraOpts = {
        ...(quickOnly ? { length: "short" } : {}),
        ...(gemsOnly ? { obscurity: "gems" } : {}),
        ...(canMoodAdultOnly && adultOn && moodAdultOnly && !kids ? { includeAdult: true } : {}),
      };
      let res = null;
      let errMsg = "";
      try {
        if (editMood) {
          const promptChanged = clean !== initialPrompt.trim();
          const patch = { baseUpdatedAt: Number(editMood.updatedAt || 0) };
          if (promptChanged) {
            patch.prompt = clean;
            patch.rebuild = true;
          }
          if (selectedType !== initialType) patch.type = selectedType;
          if (quickTouched) patch.length = quickOnly ? "short" : "any";
          if (gemsTouched) patch.obscurity = gemsOnly ? "gems" : "any";
          if (moodAdultOnlyTouched && !kids && !editMood.kidsSafe) patch.includeAdult = Boolean(adultOn && moodAdultOnly);
          if (Object.keys(patch).length <= 1) {
            activeModal.close(false);
            return;
          }
          res = await veraSearch.updateCustomMood(editMood.id, patch);
        } else {
          res = await veraSearch.createCustomMood(clean, "", selectedType, kids, extraOpts);
        }
      } catch (err) {
        errMsg = (err && err.message) || (editMood ? "Could not save mood" : "Could not create mood");
      }
      if (closed || !VERA_TV2.on() || getViewerId() !== openedViewer || (openedViewerSig && getViewerSig() !== openedViewerSig)) return;
      if (!res || !res.ok || !res.mood) {
        busy = false;
        syncUi();
        const reason = res && res.reason;
        const friendly = reason === "conflict"
          ? "This mood changed on another device — reopen to edit."
          : reason === "restricted"
            ? "This mood can't be edited on a kids profile."
            : reason === "not found"
              ? "This mood was deleted on another device."
              : (errMsg || (editMood ? "Could not save mood" : "Could not create mood"));
        const statusEl = activeSheet && activeSheet.querySelector(".vera-tv2-cm-status");
        if (statusEl) statusEl.textContent = friendly;
        VERA_TV2.toast(friendly);
        return;
      }
      if (typeof opts.onBeforeCloseSuccess === "function") opts.onBeforeCloseSuccess(res.mood);
      activeModal.close(false);
      VERA_TV2.toast(editMood ? `Updated ${res.mood.name}` : `Created ${res.mood.name}`);
      if (typeof opts.onCreated === "function") opts.onCreated(res.mood);
    };

    const handleModalKey = (e) => {
      if (!activeSheet || !activeModal || closed) return false;
      if (handledKeys && handledKeys.has(e)) return false;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown") {
        const cur = document.activeElement;
        const curKey = cur && activeSheet.contains(cur) ? cur.dataset && cur.dataset.k : null;
        const pos = (curKey && findCell(curKey)) || { r: 1, c: 0, item: gridRows[1][0] };
        let nextKey = pos.item.k;
        if (e.key === "ArrowLeft") {
          if (pos.c > 0) {
            const prev = gridRows[pos.r][pos.c - 1];
            nextKey = prev.k;
            colHint = prev.c0;
          }
        } else if (e.key === "ArrowRight") {
          if (pos.c < gridRows[pos.r].length - 1) {
            const next = gridRows[pos.r][pos.c + 1];
            nextKey = next.k;
            colHint = next.c0;
          }
        } else if (e.key === "ArrowUp") {
          if (pos.r > 0) {
            const wantCol = colHint >= pos.item.c0 && colHint <= pos.item.c1 ? colHint : pos.item.c0;
            nextKey = pickCol(gridRows[pos.r - 1], wantCol).k;
          }
        } else if (e.key === "ArrowDown") {
          if (pos.r < gridRows.length - 1) {
            const wantCol = colHint >= pos.item.c0 && colHint <= pos.item.c1 ? colHint : pos.item.c0;
            nextKey = pickCol(gridRows[pos.r + 1], wantCol).k;
          }
        }
        if (handledKeys) handledKeys.add(e);
        e.preventDefault();
        e.stopPropagation();
        const target = activeSheet.querySelector(`[data-k="${nextKey}"]`);
        if (target) safeFocus(target);
        return true;
      }
      if (busy) return false;
      if (e.key === "Backspace") {
        if (handledKeys) handledKeys.add(e);
        e.preventDefault();
        e.stopPropagation();
        if (prompt.length) {
          prompt = prompt.slice(0, -1);
          syncUi();
        } else {
          activeModal.close(true);
        }
        return true;
      }
      if (e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && /[a-z0-9 ',.!?-]/i.test(e.key)) {
        if (handledKeys) handledKeys.add(e);
        e.preventDefault();
        e.stopPropagation();
        if (prompt.length < 200) {
          prompt += e.key;
          syncUi();
        }
        return true;
      }
      return false;
    };

    const html = `
      <h2>${editMood ? `Edit “${esc(editMood.name)}”` : "Create a mood"}</h2>
      <div class="vera-tv2-entry" data-placeholder="e.g. 90s rainy noir, no gore, like Severance">${esc(prompt)}</div>
      ${chips.length ? `<div class="vera-tv2-cm-chips">${chips.map((c, idx) => `<button type="button" class="vera-tv2-cm-chip" data-k="cm-chip-${idx}" data-chip="${idx}">${esc(c.label)}</button>`).join("")}</div>` : ""}
      <div class="vera-tv2-cm-types">
        ${TYPE_OPTS.map((t) => `<button type="button" class="vera-tv2-cm-type${t.id === selectedType ? " sel" : ""}" data-k="cm-t-${t.id}" data-type="${t.id}">${t.label}</button>`).join("")}
        <button type="button" class="vera-tv2-cm-type${quickOnly ? " sel" : ""}" data-k="cm-o-short" data-opt="short">&lt;90m</button>
        <button type="button" class="vera-tv2-cm-type${gemsOnly ? " sel" : ""}" data-k="cm-o-gems" data-opt="gems">Gems</button>
        ${hasVoice ? `<button type="button" class="vera-tv2-cm-type vera-tv2-cm-voice" data-k="cm-voice" data-act="voice">${VERA_TV2.icons.mic}<span>Voice</span></button>` : ""}
      </div>
      ${canDescribe ? `<button type="button" class="vera-tv2-cm-type vera-tv2-cm-desc${describeOn ? " sel" : ""}" role="switch" aria-checked="${describeOn}" data-k="cm-desc" data-opt="desc"><span>Search by description<small>Sends your Moods' descriptions to Vera's server and Cloudflare to find matching titles. For all of this profile's Moods.</small></span><b>${describeOn ? "On" : "Off"}</b></button>` : ""}
      ${canAdult ? `<button type="button" class="vera-tv2-cm-type vera-tv2-cm-desc${adultOn ? " sel" : ""}" role="switch" aria-checked="${adultOn}" data-k="cm-adult" data-opt="adult"><span>Adult content (18+)<small>Include adult (18+) titles in browse, search, and non-kids moods for this profile.</small></span><b>${adultOn ? "On" : "Off"}</b></button>` : ""}
      ${canMoodAdultOnly ? `<button type="button" class="vera-tv2-cm-type vera-tv2-cm-desc${adultOn && moodAdultOnly ? " sel" : ""}" role="switch" aria-checked="${adultOn && moodAdultOnly}" data-k="cm-adult-only" data-opt="adult-only"><span>Adult (18+) only<small>Focus this mood on 18+ adult anime and titles only.</small></span><b>${adultOn && moodAdultOnly ? "On" : "Off"}</b></button>` : ""}
      <div class="vera-tv2-kb">
        ${KEYS.map((c) => `<button type="button" class="vera-tv2-key" data-k="cm-k-${c}" data-c="${c}">${c.toUpperCase()}</button>`).join("")}
        <button type="button" class="vera-tv2-key w3" data-k="cm-k-sp" data-c=" ">Space</button>
        <button type="button" class="vera-tv2-key w2" data-k="cm-k-del" data-c="del">Delete</button>
        <button type="button" class="vera-tv2-key" data-k="cm-k-clr" data-c="clr">Clear</button>
      </div>
      <div class="vera-tv2-cm-foot">
        <span class="vera-tv2-cm-status" role="status"></span>
        <div class="vera-tv2-btns">
          <button type="button" class="vera-tv2-btn" data-k="cm-cancel" data-act="cancel">Cancel</button>
          <button type="button" class="vera-tv2-btn" data-k="cm-create" data-act="create">${editMood ? "Save" : "Create"}</button>
        </div>
      </div>
    `;

    if (typeof opts.onOpenModal === "function") opts.onOpenModal();
    return VERA_TV2.openModal({
      kind: "center",
      className: "vera-tv2-cm",
      anchorEl: anchorEl || null,
      restoreSelector,
      html,
      onKeyDown: handleModalKey,
      onMount(sheet, entry) {
        activeSheet = sheet;
        activeModal = entry;
        sheet.addEventListener("keydown", handleModalKey);
        sheet.addEventListener("click", async (e) => {
          const btn = e.target && e.target.closest ? e.target.closest("button") : null;
          if (!btn || closed) return;
          e.preventDefault();
          e.stopPropagation();
          const act = btn.dataset.act;
          if (act === "cancel") { entry.close(true); return; }
          if (busy) return;
          if (act === "create") { submitCreate(); return; }
          if (btn.dataset.type) { selectedType = btn.dataset.type; syncUi(); return; }
          if (btn.dataset.opt === "short") { quickOnly = !quickOnly; quickTouched = true; syncUi(); return; }
          if (btn.dataset.opt === "gems") { gemsOnly = !gemsOnly; gemsTouched = true; syncUi(); return; }
          if (btn.dataset.opt === "desc") {
            veraSearch.setMoodSearchConsent(!describeOn);
            const now = describeState();
            describeOn = !!now && now.on === true;
            syncUi();
            return;
          }
          if (btn.dataset.opt === "adult") {
            veraSearch.setAdultContent(!adultOn);
            const now = adultState();
            adultOn = !!now && now.on === true;
            if (!adultOn && moodAdultOnly) {
              moodAdultOnly = false;
              moodAdultOnlyTouched = true;
            }
            syncUi();
            return;
          }
          if (btn.dataset.opt === "adult-only" && canMoodAdultOnly) {
            const next = !(adultOn && moodAdultOnly);
            if (next && !adultOn) {
              veraSearch.setAdultContent(true);
              const now = adultState();
              adultOn = !!now && now.on === true;
            }
            moodAdultOnly = adultOn && next;
            moodAdultOnlyTouched = true;
            syncUi();
            return;
          }
          if (btn.dataset.chip !== undefined) {
            const picked = chips[Number(btn.dataset.chip)];
            if (picked && picked.prompt) {
              prompt = String(picked.prompt).slice(0, 200);
              syncUi();
              const createBtn = sheet.querySelector('[data-k="cm-create"]');
              if (createBtn) safeFocus(createBtn);
            }
            return;
          }
          if (act === "voice" && hasVoice) {
            if (voiceListening || (typeof VERA_TV2.isVoiceBusy === "function" && VERA_TV2.isVoiceBusy())) return;
            voiceListening = true;
            btn.disabled = true;
            const statusEl = sheet.querySelector(".vera-tv2-cm-status");
            if (statusEl) statusEl.textContent = "Listening on your TV…";
            const openedViewerSig = getViewerSig();
            try {
              const vres = typeof VERA_TV2.voiceInput === "function"
                ? await VERA_TV2.voiceInput({
                    prompt: "Describe a mood",
                    isCancelled: () => closed || !VERA_TV2.on() || getViewerSig() !== openedViewerSig,
                  })
                : await window.StremioEnhancedAPI.veraVoiceSearch("Describe a mood");
              if (closed || !VERA_TV2.on() || getViewerSig() !== openedViewerSig) return;
              if (vres && typeof vres.text === "string" && vres.text.trim()) {
                prompt = vres.text.trim().slice(0, 200);
                if (statusEl) statusEl.textContent = "";
                syncUi();
                const createBtn = sheet.querySelector('[data-k="cm-create"]');
                if (createBtn) safeFocus(createBtn);
              } else if (vres && vres.error === "unavailable") {
                if (statusEl) statusEl.textContent = "Voice search isn't available on this TV";
              } else if (vres && (vres.error === "no_match" || vres.error === "no_speech")) {
                if (statusEl) statusEl.textContent = "Didn't catch that. Try again or use the keyboard.";
              } else {
                if (statusEl) statusEl.textContent = "";
              }
            } catch (_) {
              if (!closed && statusEl) statusEl.textContent = "Voice search isn't available on this TV";
            } finally {
              voiceListening = false;
              if (!closed) btn.disabled = false;
            }
            return;
          }
          if (btn.dataset.c !== undefined) {
            const c = btn.dataset.c;
            if (c === "del") {
              if (!prompt.length) return;
              prompt = prompt.slice(0, -1);
            } else if (c === "clr") {
              prompt = "";
            } else if (prompt.length < 200) {
              prompt += c;
            }
            syncUi();
          }
        });
        const firstKey = sheet.querySelector('[data-k="cm-k-a"]');
        if (firstKey) safeFocus(firstKey);
      },
      onClose() {
        closed = true;
        if (voiceListening && typeof VERA_TV2.stopWebSpeech === "function") VERA_TV2.stopWebSpeech();
        if (typeof opts.onCloseModal === "function") opts.onCloseModal();
      },
    });
  }

  VERA_TV2.moodsUi = {
    cssEsc,
    MOOD_HOLD_ICONS,
    clearUndoTimer,
    openMoodUndoModal,
    openMoodHoldMenu,
    openCreateMoodModal,
  };
})();
}
