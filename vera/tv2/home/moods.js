// Vera TV2 Home — Moods row, pinned mood rows, and mood modal delegation (via VERA_TV2.moodsUi).
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
(function () {
  "use strict";
  if (typeof VERA_TV2 === "undefined" || !VERA_TV2) return;
  const parts = (VERA_TV2._parts = VERA_TV2._parts || {});

  const HOME_MOODS = [
    { id: "feel-good", key: "feelgood", name: "Feel-good", color: "#f2b33d", line: "Light, warm films and series", genres: { Comedy: 1, Horror: -1 }, rating: 6.5, kidsSafe: true },
    { id: "mind-bending", key: "mindbending", name: "Mind-bending", color: "#9a7bff", line: "Twists, puzzles and ideas that stay with you", genres: { "Sci-Fi": 1 }, rating: 6.5, kidsSafe: true },
    { id: "adrenaline", key: "adrenaline", name: "Adrenaline", color: "#ff5a3c", line: "Action and thrillers", genres: { Action: 1 }, rating: 6.5, kidsSafe: true },
    { id: "date-night", key: "datenight", name: "Date night", color: "#ff5c93", line: "Romance and comedy for two", genres: { Romance: 1 }, rating: 6.5, kidsSafe: false },
    { id: "cozy", key: "cozy", name: "Cozy", color: "#d99a5b", line: "Gentle, comforting watches", genres: { Animation: 1, Action: -1 }, rating: 6.5, kidsSafe: true },
    { id: "scary", key: "scary", name: "Scary", color: "#6bc06b", line: "Horror, for when you want it", genres: { Horror: 1 }, rating: 6.5, kidsSafe: false },
  ];

  // Mood SVG paths matching the TV mockup (VERA_ICONS)
  const MOOD_SVGS = {
    feelgood: [
      '<path d="M6.5 16a5.5 5.5 0 0 1 11 0z"/>',
      '<path d="M6.5 16a5.5 5.5 0 0 1 11 0"/><path d="M3 16h18"/><path d="M12 5v2.2"/><path d="M5.6 8.6l1.5 1.5"/><path d="M18.4 8.6l-1.5 1.5"/>',
      "",
    ],
    mindbending: [
      "",
      '<path d="M12.00 10.80 L12.17 10.71 L12.36 10.64 L12.58 10.61 L12.81 10.60 L13.04 10.64 L13.28 10.72 L13.52 10.83 L13.75 10.99 L13.96 11.19 L14.15 11.42 L14.31 11.70 L14.43 12.00 L14.51 12.33 L14.55 12.68 L14.53 13.05 L14.46 13.42 L14.34 13.79 L14.16 14.16 L13.92 14.50 L13.63 14.82 L13.29 15.10 L12.90 15.34 L12.47 15.53 L12.00 15.67 L11.51 15.74 L11.00 15.74 L10.48 15.67 L9.96 15.53 L9.46 15.32 L8.97 15.03 L8.52 14.67 L8.11 14.24 L7.76 13.76 L7.47 13.22 L7.24 12.63 L7.10 12.00 L7.04 11.35 L7.07 10.68 L7.19 10.01 L7.40 9.34 L7.70 8.70 L8.10 8.10 L8.58 7.54 L9.14 7.04 L9.77 6.62 L10.47 6.27 L11.21 6.02 L12.00 5.87 L12.81 5.82 L13.64 5.88 L14.47 6.05 L15.27 6.33 L16.05 6.73 L16.77 7.23 L17.44 7.83 L18.02 8.52 L18.52 9.30 L18.92 10.15 L19.20 11.05 L19.37 12.00 L19.41 12.97 L19.31 13.96 L19.09 14.94 L18.74 15.89 L18.25 16.80 L17.65 17.65 L16.92 18.42 L16.09 19.09 L15.17 19.66 L14.17 20.11 L13.11 20.42 L12.00 20.60"/>',
      "",
    ],
    adrenaline: [
      '<path d="M12 20.2s-7.6-4.5-7.6-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.6 2.4c0 5.7-7.6 10.2-7.6 10.2z"/>',
      '<path d="M12 20.2s-7.6-4.5-7.6-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.6 2.4c0 5.7-7.6 10.2-7.6 10.2z"/><path d="M6.6 12.6h1.8l1.2-2.4 2 4.8 1.6-3.4.9 1h3.3"/>',
      "",
    ],
    datenight: [
      '<path d="M11.5 3.6a6.4 6.4 0 0 0 8.9 8.9 8.6 8.6 0 1 1-8.9-8.9z"/>',
      '<path d="M11.5 3.6a6.4 6.4 0 0 0 8.9 8.9 8.6 8.6 0 1 1-8.9-8.9z"/>',
      '<path d="M18 8.6s-2.6-1.5-2.6-3.3a1.35 1.35 0 0 1 2.6-.6 1.35 1.35 0 0 1 2.6.6c0 1.8-2.6 3.3-2.6 3.3z"/>',
    ],
    cozy: [
      '<path d="M5 12.6h11.2V15.4a4.3 4.3 0 0 1-4.3 4.3H9.3A4.3 4.3 0 0 1 5 15.4z"/>',
      '<path d="M5 10h11.2v5.4a4.3 4.3 0 0 1-4.3 4.3H9.3A4.3 4.3 0 0 1 5 15.4z"/><path d="M16.2 11.4h1.4a2.4 2.4 0 0 1 0 4.8h-1.5"/><path d="M8.7 4c-.9 1 .9 1.8 0 3"/><path d="M12.5 4c-.9 1 .9 1.8 0 3"/>',
      "",
    ],
    scary: [
      '<path d="M6 20.4V11a6 6 0 0 1 12 0v9.4q-2-2.4-4 0q-2-2.4-4 0q-2-2.4-4 0z"/>',
      '<path d="M6 20.4V11a6 6 0 0 1 12 0v9.4q-2-2.4-4 0q-2-2.4-4 0q-2-2.4-4 0z"/>',
      '<ellipse cx="10" cy="11.2" rx="1.05" ry="1.35"/><ellipse cx="14" cy="11.2" rx="1.05" ry="1.35"/>',
    ],
    latenight: [
      '<path d="M11.6 4.2a6.6 6.6 0 0 0 8.2 8.2 8.2 8.2 0 1 1-8.2-8.2z"/>',
      '<path d="M11.6 4.2a6.6 6.6 0 0 0 8.2 8.2 8.2 8.2 0 1 1-8.2-8.2z"/><path d="M17.5 4.2v3.2"/><path d="M15.9 5.8h3.2"/>',
      '<circle cx="19.8" cy="8.6" r="1"/>',
    ],
    quickwatch: [
      '<path d="M13.2 3.6L5.8 13.4h5.6l-.6 7 7.4-9.8h-5.6z"/>',
      '<path d="M13.2 3.6L5.8 13.4h5.6l-.6 7 7.4-9.8h-5.6z"/>',
      "",
    ],
    hiddengems: [
      '<path d="M6.8 5.2h10.4l3.6 4.8-8.8 9.8-8.8-9.8z"/>',
      '<path d="M6.8 5.2h10.4l3.6 4.8-8.8 9.8-8.8-9.8z"/><path d="M3.2 10h17.6"/><path d="M9.4 5.2L8.4 10l3.6 9.8"/><path d="M14.6 5.2l1 4.8-3.6 9.8"/>',
      "",
    ],
    emotional: [
      '<path d="M12 20.2s-7.4-4.4-7.4-9.9A4.2 4.2 0 0 1 12 7.7a4.2 4.2 0 0 1 7.4 2.6c0 5.5-7.4 9.9-7.4 9.9z"/>',
      '<path d="M12 20.2s-7.4-4.4-7.4-9.9A4.2 4.2 0 0 1 12 7.7a4.2 4.2 0 0 1 7.4 2.6c0 5.5-7.4 9.9-7.4 9.9z"/><path d="M12 11.2v3.4"/><path d="M10.3 12.9h3.4"/>',
      "",
    ],
    anime: [
      '<path d="M12 3.4l2.2 6.4 6.4 2.2-6.4 2.2L12 20.6l-2.2-6.4-6.4-2.2 6.4-2.2z"/>',
      '<path d="M12 3.4l2.2 6.4 6.4 2.2-6.4 2.2L12 20.6l-2.2-6.4-6.4-2.2 6.4-2.2z"/>',
      '<circle cx="18.6" cy="5.6" r="1.1"/><circle cx="5.6" cy="18.4" r=".9"/>',
    ],
    truestories: [
      '<path d="M3.6 6.4c2.8 0 5.6.9 8.4 2.4 2.8-1.5 5.6-2.4 8.4-2.4v11.4c-2.8 0-5.6.9-8.4 2.4-2.8-1.5-5.6-2.4-8.4-2.4z"/>',
      '<path d="M3.6 6.4c2.8 0 5.6.9 8.4 2.4 2.8-1.5 5.6-2.4 8.4-2.4v11.4c-2.8 0-5.6.9-8.4 2.4-2.8-1.5-5.6-2.4-8.4-2.4z"/><path d="M12 8.8v11.4"/>',
      "",
    ],
  };

  const SPARKLE_SVG = '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M12 2l2.1 6.9L21 11l-6.9 2.1L12 20l-2.1-6.9L3 11l6.9-2.1z"/></svg>';
  const STAR_FILLED_SVG = '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';

  function moodIconSvg(key) {
    const p = (typeof window !== "undefined" && window.VERA_ICONS && window.VERA_ICONS[key]) || MOOD_SVGS[key];
    if (!p) {
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><g fill="currentColor" fill-opacity="0.28" stroke="none"><path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z"/></g><g fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z"/></g></svg>';
    }
    const [fill, line, solid] = p;
    return '<svg viewBox="0 0 24 24" aria-hidden="true">'
      + (fill ? `<g fill="currentColor" fill-opacity="0.3" stroke="none">${fill}</g>` : "")
      + `<g fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${line}</g>`
      + (solid ? `<g fill="currentColor" stroke="none">${solid}</g>` : "")
      + "</svg>";
  }

  parts.HOME_MOODS = HOME_MOODS;
  parts.createHomeMoods = function createHomeMoods(ctx) {
    const {
      isKidsMode, currentViewerId, currentViewerSig, routeIsBoard, goHref,
      boardContent, safeFocus, holdUnbinds, stopHeroTimer, syncHeroTimer,
      enhanceRows, applyCanonicalOrder,
    } = ctx;

    const moodHoldUnbinds = new Set();
    const pinnedRowMoods = new WeakMap();
    const pinnedState = { sig: "", viewerSig: "", adultOn: undefined, fetching: false, rows: [], retries: 0 };
    let pinnedReqSeq = 0;
    let pinnedRetryTimer = null;

    const cssEsc = (s) => (VERA_TV2.moodsUi ? VERA_TV2.moodsUi.cssEsc(s) : String(s || "").replace(/[^a-zA-Z0-9_-]/g, "\\$&"));

    function clearPinnedRetry() {
      if (pinnedRetryTimer) {
        clearTimeout(pinnedRetryTimer);
        pinnedRetryTimer = null;
      }
    }

    function resetPinnedState(content, vSig = "") {
      clearPinnedRetry();
      pinnedReqSeq += 1;
      pinnedState.sig = "";
      pinnedState.viewerSig = vSig;
      pinnedState.fetching = false;
      pinnedState.rows = [];
      pinnedState.retries = 0;
      if (content) {
        content.querySelectorAll(":scope > .vera-tv2-pinned-mood").forEach((el) => {
          if (typeof VERA_TV2.holdClearInside === "function") VERA_TV2.holdClearInside(el);
          el.remove();
        });
      }
    }

    function focusMoodFallback(content, preferredId) {
      if (!content) return;
      const preferred = preferredId ? content.querySelector(`.vera-tv2-mood[data-mood-id="${cssEsc(preferredId)}"]`) : null;
      const fallback = preferred || content.querySelector(".vera-tv2-moods-row .vera-tv2-mood");
      if (fallback) safeFocus(fallback);
    }

    function visibleMoods() {
      const kids = isKidsMode();
      const hasState = typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.moodsState === "function";
      if (!hasState) {
        return kids ? HOME_MOODS.filter((m) => m.kidsSafe) : HOME_MOODS;
      }
      const st = veraSearch.moodsState() || {};
      const favList = Array.isArray(st.favorites) ? st.favorites : [];
      const favRank = new Map(favList.map((id, i) => [id, i]));
      const pinSet = new Set(Array.isArray(st.pinnedHome) ? st.pinnedHome : []);
      const homeMap = new Map(HOME_MOODS.map((m) => [m.id, m]));

      const builtins = (typeof veraMood !== "undefined" && veraMood && Array.isArray(veraMood.BUILTIN_MOODS) && veraMood.BUILTIN_MOODS.length
        ? veraMood.BUILTIN_MOODS.filter((m) => (kids ? m.kidsSafe : !m.kidsOnly)).map((m) => {
          const hm = homeMap.get(m.id);
          return {
            ...m,
            key: m.icon || (hm && hm.key) || "mindbending",
            color: m.light || (hm && hm.color) || "#9ad5ca",
            line: m.line || (hm && hm.line) || m.name,
            custom: false,
            favorited: favRank.has(m.id),
            pinned: pinSet.has(m.id),
          };
        })
        : HOME_MOODS.filter((m) => !kids || m.kidsSafe).map((m) => ({
          ...m,
          custom: false,
          favorited: favRank.has(m.id),
          pinned: pinSet.has(m.id),
        })));

      const custom = (Array.isArray(st.custom) ? st.custom : [])
        .filter((m) => m && m.id && m.name && (!kids || m.kidsSafe))
        .map((m) => ({
          ...m,
          key: m.key || m.icon || "mindbending",
          color: m.color || m.light || "#9ad5ca",
          line: m.line || m.name,
          custom: true,
          favorited: favRank.has(m.id),
          pinned: pinSet.has(m.id),
        }));

      const combined = [...custom, ...builtins];
      const origIdx = new Map(combined.map((m, i) => [m.id, i]));
      return combined.sort((a, b) => {
        const fa = favRank.has(a.id) ? favRank.get(a.id) : Infinity;
        const fb = favRank.has(b.id) ? favRank.get(b.id) : Infinity;
        if (fa !== fb) return fa - fb;
        return (origIdx.get(a.id) || 0) - (origIdx.get(b.id) || 0);
      });
    }

    function findMoodById(id) {
      if (!id) return null;
      return visibleMoods().find((m) => m.id === id) || HOME_MOODS.find((m) => m.id === id) || null;
    }

    function openMood(mood, pinCfg = null) {
      if (!mood) return;
      const browseMod = VERA_TV2.get && VERA_TV2.get("browse");
      const effType = (pinCfg && pinCfg.type) || mood.type;
      const effSort = (pinCfg && pinCfg.sort) || mood.sort;
      const genres = { ...(mood.genres || {}) };
      const rating = mood.rating || 0;
      const decades = Array.isArray(mood.decades) ? [...mood.decades] : [];
      const spec = {
        from: "Mood",
        kind: "mood",
        id: mood.id,
        mood,
        name: mood.name,
        line: mood.line || mood.name,
        color: mood.color || mood.light || "#e50914",
        genres,
        rating,
        ...(effType ? { type: effType } : {}),
        ...(effSort ? { sort: effSort } : {}),
        ...(mood.custom ? { custom: true } : {}),
        ...(Array.isArray(mood.anyGenres) && mood.anyGenres.length ? { anyGenres: [...mood.anyGenres] } : {}),
        ...(Array.isArray(mood.keywords) && mood.keywords.length ? { keywords: [...mood.keywords] } : {}),
        ...(Array.isArray(mood.languages) && mood.languages.length ? { languages: [...mood.languages] } : {}),
        ...(decades.length ? { decades } : {}),
        filters: {
          genres: { ...genres },
          rating,
          ...(decades.length ? { decades } : {}),
        },
      };
      if (browseMod && typeof browseMod.open === "function") {
        browseMod.open(spec);
        return;
      }
      if (browseMod && typeof browseMod.openMood === "function") {
        browseMod.openMood(mood);
        return;
      }
      if (browseMod && typeof browseMod.openContext === "function") {
        browseMod.openContext({
          ...spec,
          tab: effType === "movie" ? 1 : effType === "series" ? 2 : 0,
          sort: effSort || "popular",
        });
        return;
      }
      goHref(`/discover?mood=${encodeURIComponent(mood.id)}`);
    }

    function refreshHomeMoods(focusId, withPinned = false) {
      const content = boardContent();
      if (!content) return;
      ensureMoodsRow(content);
      if (withPinned) syncPinnedMoodRows(content);
      applyCanonicalOrder(content);
      if (focusId !== undefined) focusMoodFallback(content, focusId);
    }

    function openMoodUndoModal(mood, undo) {
      return VERA_TV2.moodsUi.openMoodUndoModal(mood, undo, {
        bodyText: "Restore this custom mood or continue browsing.",
        restoreSelector: ".vera-tv2-moods-row .vera-tv2-mood",
        captureViewer: () => currentViewerSig(),
        isSameViewer: (v) => currentViewerSig() === v,
        onRestored(ok) {
          refreshHomeMoods(ok ? mood.id : null, true);
        },
      });
    }

    function openMoodHoldMenu(pill, mood, release) {
      return VERA_TV2.moodsUi.openMoodHoldMenu(pill, mood, release, {
        headerIconHtml: mood ? moodIconSvg(mood.key || mood.icon) : "",
        blockHorizontal: true,
        onOpenModal: stopHeroTimer,
        onCloseModal: syncHeroTimer,
        onOpen: (m) => openMood(m),
        onEdit: (el, m) => openCreateMoodModal(el, {
          editMood: m,
          restoreSelector: `.vera-tv2-mood[data-mood-id="${cssEsc(m.id)}"]`,
        }),
        onChanged(kind, m, res) {
          if (kind === "favorite") refreshHomeMoods(m.id, false);
          else if (kind === "pin") refreshHomeMoods(m.id, true);
          else if (kind === "delete") refreshHomeMoods(res && res.ok ? null : m.id, true);
        },
        onUndo: (m, undo) => openMoodUndoModal(m, undo),
      });
    }

    function openCreateMoodModal(anchorEl, opts = {}) {
      return VERA_TV2.moodsUi.openCreateMoodModal(anchorEl, {
        ...opts,
        isKidsMode,
        getViewerId: currentViewerId,
        getViewerSig: currentViewerSig,
        onOpenModal: stopHeroTimer,
        onCloseModal: syncHeroTimer,
        onBeforeCloseSuccess() {
          refreshHomeMoods(undefined, true);
        },
        onCreated: typeof opts.onCreated === "function" ? opts.onCreated : (m) => openMood(m),
      });
    }

    function makePinnedMoodRow(r, pinIdx) {
      const row = document.createElement("div");
      row.className = "board-row-poster-1 meta-row-container-1 vera-tv2-added vera-tv2-pinned-mood";
      row.dataset.veraTv2Row = `mood-${r.id}`;
      row.dataset.veraTv2MoodPin = r.id;
      row.dataset.veraTv2PinIdx = String(pinIdx);

      const head = document.createElement("div");
      head.className = "header-container-1";
      const tc = document.createElement("div");
      tc.className = "title-container-1";
      const t = document.createElement("div");
      t.className = "title-1";
      t.textContent = r.name || "Mood";
      tc.appendChild(t);
      head.appendChild(tc);
      if (r.line && r.line !== r.name) {
        const sub = document.createElement("span");
        sub.className = "vera-tv2-sub";
        sub.textContent = r.line;
        head.appendChild(sub);
      }

      const track = document.createElement("div");
      track.className = "meta-items-container-1";
      for (const it of r.items || []) {
        if (!it || !it.id) continue;
        const type = it.type === "series" ? "series" : "movie";
        const card = document.createElement("div");
        card.className = "meta-item-container-1";
        card.dataset.title = it.name || "";

        const link = document.createElement("a");
        link.className = "meta-item-link-1";
        link.setAttribute("href", `#/detail/${type}/${encodeURIComponent(it.id)}`);
        link.setAttribute("title", it.name || "");

        const poster = document.createElement("div");
        poster.className = "poster-container-1";
        const layer = document.createElement("div");
        layer.className = "poster-image-layer-1";
        if (it.poster) {
          const img = document.createElement("img");
          img.className = "poster-image-1";
          img.setAttribute("src", typeof VERA_TV2.capImg === "function" ? VERA_TV2.capImg(it.poster, "poster") : it.poster);
          img.setAttribute("alt", it.name || "");
          img.setAttribute("loading", "lazy");
          img.setAttribute("decoding", "async");
          layer.appendChild(img);
        }
        poster.appendChild(layer);

        const bar = document.createElement("div");
        bar.className = "title-bar-container-1";
        const lbl = document.createElement("div");
        lbl.className = "title-label-1";
        lbl.textContent = it.name || "";
        bar.appendChild(lbl);

        link.appendChild(poster);
        link.appendChild(bar);
        card.appendChild(link);
        track.appendChild(card);
      }

      row.appendChild(head);
      row.appendChild(track);
      pinnedRowMoods.set(row, r);
      return row;
    }

    function renderPinnedMoodRows(content, rows) {
      if (!content) return;
      content.querySelectorAll(":scope > .vera-tv2-pinned-mood").forEach((el) => {
        if (typeof VERA_TV2.holdClearInside === "function") VERA_TV2.holdClearInside(el);
        el.remove();
      });
      rows.forEach((r, idx) => {
        if (!r || !r.id || !Array.isArray(r.items) || !r.items.length) return;
        content.appendChild(makePinnedMoodRow(r, idx));
      });
      enhanceRows(content);
      applyCanonicalOrder(content);
    }

    function syncPinnedMoodRows(content) {
      if (!content) return;
      const vSig = currentViewerSig();
      const adultOn = VERA_TV2.adultOn();
      // (18+ switched: these rows were filled with the old choice)
      if (pinnedState.viewerSig && (pinnedState.viewerSig !== vSig || pinnedState.adultOn !== adultOn)) {
        resetPinnedState(content, vSig);
      }
      pinnedState.viewerSig = vSig;
      pinnedState.adultOn = adultOn;

      const hasApi = typeof veraSearch !== "undefined" && veraSearch
        && typeof veraSearch.moodRows === "function"
        && typeof veraSearch.moodsState === "function";
      const hasTmdb = !!(typeof apiKey === "function" ? apiKey("tmdbKey") : typeof settings !== "undefined" && (settings.tmdbKey || "").trim());
      if (!hasApi || !hasTmdb) {
        resetPinnedState(content, vSig);
        return;
      }
      const st = veraSearch.moodsState() || {};
      const pins = Array.isArray(st.pinnedHome) ? st.pinnedHome : [];
      if (!pins.length) {
        resetPinnedState(content, vSig);
        return;
      }
      const pinSet = new Set(pins);
      for (const el of content.querySelectorAll(":scope > .vera-tv2-pinned-mood")) {
        if (!pinSet.has(el.dataset.veraTv2MoodPin)) {
          if (typeof VERA_TV2.holdClearInside === "function") VERA_TV2.holdClearInside(el);
          el.remove();
        }
      }
      const pinSig = `${st.viewer || ""}|${vSig}|${st.aiEnabled ? 1 : 0}|${pins.map((id) => {
        const cfg = (st.pinnedConfig && st.pinnedConfig[id]) || {};
        const m = findMoodById(id);
        return `${id}:${cfg.type || ""}:${cfg.sort || "popular"}:${m ? m.name : ""}:${m ? (m.recipeSig || m.updatedAt || "") : ""}`;
      }).join(",")}`;

      if (pinnedState.sig === pinSig) {
        if (!pinnedState.fetching && pinnedState.rows.length && !content.querySelector(":scope > .vera-tv2-pinned-mood")) {
          renderPinnedMoodRows(content, pinnedState.rows);
        }
        return;
      }

      clearPinnedRetry();
      pinnedState.sig = pinSig;
      pinnedState.fetching = true;
      const seq = ++pinnedReqSeq;
      const vid = currentViewerId();
      const scheduleRetry = () => {
        if (pinnedState.retries >= 3) return;
        const attempt = ++pinnedState.retries;
        const delay = 2500 * Math.pow(2, attempt - 1);
        clearPinnedRetry();
        pinnedRetryTimer = setTimeout(() => {
          pinnedRetryTimer = null;
          if (!VERA_TV2.on() || !routeIsBoard() || currentViewerSig() !== vSig) return;
          const nowContent = boardContent();
          if (nowContent && nowContent.isConnected) syncPinnedMoodRows(nowContent);
        }, delay);
      };
      Promise.resolve(veraSearch.moodRows()).then((res) => {
        if (seq !== pinnedReqSeq) return;
        pinnedState.fetching = false;
        if (!VERA_TV2.on() || !routeIsBoard() || currentViewerSig() !== vSig) return;
        if (res && res.viewer && vid && res.viewer !== vid) return;
        const nowContent = boardContent();
        if (!nowContent || !nowContent.isConnected) return;
        const rows = (res && Array.isArray(res.rows))
          ? res.rows.filter((r) => r && r.id && Array.isArray(r.items) && r.items.length > 0)
          : [];
        pinnedState.rows = rows;
        renderPinnedMoodRows(nowContent, rows);
        if (res && res.partial) {
          pinnedState.sig = "";
          scheduleRetry();
        } else {
          pinnedState.retries = 0;
        }
      }).catch(() => {
        if (seq !== pinnedReqSeq) return;
        pinnedState.fetching = false;
        pinnedState.sig = "";
        if (VERA_TV2.on() && routeIsBoard() && currentViewerSig() === vSig) scheduleRetry();
      });
    }

    function ensureMoodsRow(content) {
      if (!content) return null;
      const hideMoods = typeof settings !== "undefined" && settings && (settings.moodsRow === false || settings.veraMoodsRow === false);
      let row = content.querySelector(":scope > .vera-tv2-moods-row");
      if (hideMoods) {
        for (const u of moodHoldUnbinds) { try { u(); } catch (_) {} holdUnbinds.delete(u); }
        moodHoldUnbinds.clear();
        if (row) row.remove();
        return null;
      }
      const moods = visibleMoods();
      const canCreate = typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.createCustomMood === "function";
      const sig = moods.map((m) => `${m.id}:${m.name}:${m.color}:${m.custom ? 1 : 0}:${m.favorited ? 1 : 0}:${m.pinned ? 1 : 0}:${m.updatedAt || 0}`).join(",") + `|c:${canCreate ? 1 : 0}`;
      if (!row) {
        row = document.createElement("section");
        row.className = "vera-tv2-moods-row vera-tv2-added";
        row.setAttribute("aria-label", "Moods");
        row.dataset.veraTv2Row = "moods";
        content.appendChild(row);
      }
      if (row.dataset.veraTv2MoodSig !== sig) {
        row.dataset.veraTv2MoodSig = sig;
        for (const u of moodHoldUnbinds) { try { u(); } catch (_) {} holdUnbinds.delete(u); }
        moodHoldUnbinds.clear();
        row.innerHTML = `<div class="vera-tv2-rowh"><h2>Moods</h2><span class="vera-tv2-sub">Pick how you feel</span></div>`
          + `<div class="vera-tv2-moods-track vera-tv2-track">${moods.map((m) =>
            `<button type="button" class="vera-tv2-mood${m.custom ? " is-custom" : ""}${m.favorited ? " is-fav" : ""}" data-mood-id="${VERA_TV2.esc(m.id)}" style="--mood-color:${/^#[0-9a-f]{3,8}$/i.test(String(m.color || "").trim()) ? VERA_TV2.esc(String(m.color).trim()) : "#9ad5ca"}">`
            + `<span class="vera-tv2-mood-ic">${moodIconSvg(m.key)}</span>`
            + `<span>${VERA_TV2.esc(m.name)}</span>`
            + (m.custom ? `<span class="vera-tv2-mood-spark" aria-hidden="true">${SPARKLE_SVG}</span>` : "")
            + (m.favorited ? `<span class="vera-tv2-mood-fav" aria-hidden="true">${STAR_FILLED_SVG}</span>` : "")
            + `</button>`
          ).join("")}${canCreate
            ? `<button type="button" class="vera-tv2-mood vera-tv2-mood-create" data-act="create-mood"><span class="vera-tv2-mood-ic">${VERA_TV2.icons.plus}</span><span>Create mood</span></button>`
            : ""}</div>`;
        for (const pill of row.querySelectorAll(".vera-tv2-mood[data-mood-id]")) {
          const moodObj = moods.find((x) => x.id === pill.dataset.moodId);
          if (!moodObj) continue;
          const unbind = VERA_TV2.holdBind(
            pill,
            (el, release) => {
              if (!VERA_TV2.on() || !routeIsBoard()) { release(); return; }
              openMoodHoldMenu(el, moodObj, release);
            },
            () => openMood(moodObj),
          );
          if (typeof unbind === "function") {
            moodHoldUnbinds.add(unbind);
            holdUnbinds.add(unbind);
          }
        }
      }
      if (!row.dataset.veraTv2MoodWired) {
        row.dataset.veraTv2MoodWired = "1";
        row.addEventListener("click", (e) => {
          const createBtn = e.target && e.target.closest ? e.target.closest('[data-act="create-mood"]') : null;
          if (createBtn) {
            e.preventDefault();
            e.stopPropagation();
            openCreateMoodModal(createBtn);
            return;
          }
          const btn = e.target && e.target.closest ? e.target.closest(".vera-tv2-mood[data-mood-id]") : null;
          if (!btn) return;
          e.preventDefault();
          e.stopPropagation();
          const m = findMoodById(btn.dataset.moodId);
          if (m) openMood(m);
        });
      }
      return row;
    }

    return {
      findMoodById,
      getPinnedRowMood: (row) => pinnedRowMoods.get(row),
      openMood,
      openMoodHoldMenu,
      openCreateMoodModal,
      syncPinnedMoodRows,
      ensureMoodsRow,
      resetPinnedState,
      clearMoodHoldUnbinds: () => moodHoldUnbinds.clear(),
    };
  };
})();
}
