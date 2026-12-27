// Vera TV2: Search (Step 7)
// On-screen keyboard on left + physical keyboard typing, Voice, Recent searches per profile;
// Empty right side: Moods, Genres, Studios & Networks; Typed right side: People, Top result, All results 4-col grid.
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
  (() => {
    "use strict";
    if (typeof VERA_TV2 === "undefined" || !VERA_TV2 || !VERA_TV2._parts) return;

    const ranking = VERA_TV2._parts.searchRanking;
    const {
      SEARCH_LATE_MS,
      normalizeText,
      sanitizeAddonName,
      decodeHtmlEntities,
      veraAiCatalog,
      veraAddonNotice,
      discoverSearchCatalogs,
      buildCatalogSearchUrl,
      effectiveRowState,
      rankResultsFallback,
      rankSearch,
      rankResults,
    } = ranking;

    const KEYS = "abcdefghijklmnopqrstuvwxyz1234567890".split("");
    const RESULT_COLS = 4;

    const state = {
      root: null,
      mounted: false,
      q: "",
      resultsFor: "",
      results: [],
      top: null,
      rankResult: null,
      rows: [],
      details: {},
      marks: {},
      people: [],
      loading: false,
      waiting: false,
      latePending: false,
      aiPending: false,
      noneMatch: false,
      noneAnswered: false,
      notices: 0,
      failedAddons: [],
      reqSeq: 0,
      voiceSeq: 0,
      debounceTimer: null,
      lateTimer: null,
      activeAbort: null,
      lateMs: SEARCH_LATE_MS,
      activeZone: "kb",
      scrollLeftTop: 0,
      scrollRightTop: 0,
      lastRenderedQ: "",
      mem: { kb: "k-a", sres: "smo-0", rows: {} },
      renderedMoods: [],
    };
    let restoringFocus = false;

    const esc = (s) => VERA_TV2.esc(s);
    const cssEsc = (s) => (VERA_TV2.moodsUi && typeof VERA_TV2.moodsUi.cssEsc === "function"
      ? VERA_TV2.moodsUi.cssEsc(s)
      : (typeof CSS !== "undefined" && CSS && typeof CSS.escape === "function"
        ? CSS.escape(String(s || ""))
        : String(s || "").replace(/[^a-zA-Z0-9_-]/g, "\\$&")));

    function clearRightHolds(box) {
      const target = box || (state.root && state.root.querySelector(".vera-tv2-sr-right"));
      if (target && typeof VERA_TV2.holdClearInside === "function") VERA_TV2.holdClearInside(target);
    }

    function abortActiveSearch() {
      if (state.lateTimer) {
        clearTimeout(state.lateTimer);
        state.lateTimer = null;
      }
      if (state.activeAbort) {
        try { state.activeAbort.abort(); } catch (_) {}
        state.activeAbort = null;
      }
    }

    function isSearchRoute() {
      return typeof currentRoute === "function" ? currentRoute() === "search" : false;
    }

    function viewerId() {
      try {
        if (typeof viewers !== "undefined" && viewers && typeof viewers.current === "function") {
          const v = viewers.current();
          if (v && v.id) return String(v.id);
        }
      } catch (_) {}
      return "default";
    }

    function recentAccountId() {
      try {
        const auth = (typeof cloudSync !== "undefined" && cloudSync && typeof cloudSync.auth === "function")
          ? cloudSync.auth()
          : null;
        if (auth && (auth.id || auth.self)) return String(auth.id || auth.self);
      } catch (_) {}
      return "anon";
    }

    function readRecent() {
      const key = `tv2Recent:${recentAccountId()}:${viewerId()}`;
      try {
        if (typeof store !== "undefined" && store && typeof store.get === "function") {
          const list = store.get(key, null);
          return Array.isArray(list) ? list : [];
        }
        const raw = JSON.parse(localStorage.getItem(key) || "[]");
        if (Array.isArray(raw)) return raw;
      } catch (_) {}
      return [];
    }

    function saveRecent(query) {
      const clean = String(query || "").trim();
      if (!clean) return;
      const key = `tv2Recent:${recentAccountId()}:${viewerId()}`;
      const norm = normalizeText(clean);
      const next = [clean, ...readRecent().filter((r) => normalizeText(r) !== norm)].slice(0, 6);
      try {
        if (typeof store !== "undefined" && store && typeof store.set === "function") {
          store.set(key, next);
        } else {
          localStorage.setItem(key, JSON.stringify(next));
        }
      } catch (_) {}
    }

    function isKidsMode() {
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

    function currentViewerSig() {
      if (VERA_TV2 && typeof VERA_TV2.viewerSig === "function") return VERA_TV2.viewerSig();
      const gen = (typeof sharedSettings !== "undefined" && sharedSettings && Number.isFinite(sharedSettings.generation))
        ? sharedSettings.generation
        : 0;
      const auth = (typeof cloudSync !== "undefined" && cloudSync && typeof cloudSync.auth === "function")
        ? cloudSync.auth()
        : null;
      const acct = (auth && (auth.id || auth.self)) ? String(auth.id || auth.self) : "";
      const v = (typeof viewers !== "undefined" && viewers && typeof viewers.current === "function") ? viewers.current() : null;
      const vid = viewerId();
      const stremioId = (v && v.stremioId) ? String(v.stremioId) : "";
      const guard = (typeof restrict !== "undefined" && restrict) ? restrict : (typeof parental !== "undefined" ? parental : null);
      const kidsAge = (guard && typeof guard.kidsAge === "function")
        ? Number(guard.kidsAge() || 0)
        : (isKidsMode() ? 1 : 0);
      const unlocked = (guard && guard.unlocked) ? 1 : 0;
      return `${gen}|${acct}|${vid}|${stremioId}|${kidsAge}|${unlocked}`;
    }

    function stillValid(seq, vid, vSig) {
      return seq === state.reqSeq
        && VERA_TV2.on()
        && state.mounted
        && isSearchRoute()
        && viewerId() === vid
        && (!vSig || currentViewerSig() === vSig);
    }

    function mediaKind(it) {
      if (!it) return "movie";
      const d = state.details && state.details[it.id];
      if (
        (it.id && String(it.id).startsWith("kitsu:"))
        || (Array.isArray(it.genres) && it.genres.includes("Anime"))
        || (d && d.anime === true)
        || it.anime === true
      ) {
        return "anime";
      }
      return it.type === "movie" ? "movie" : "series";
    }

    function noticeLineText() {
      const count = Math.max(state.failedAddons.length, Number(state.notices) || 0);
      if (count <= 0) return "";
      const head = count === 1 ? "1 addon couldn't search" : `${count} addons couldn't search`;
      if (!state.failedAddons.length) return head;
      return `${head} (${state.failedAddons.slice(0, 3).join(", ")})`;
    }

    function openBrowseFor(ctx) {
      const browse = VERA_TV2.get("browse");
      if (browse && typeof browse.open === "function") {
        browse.open(ctx);
      } else if (browse && typeof browse.openContext === "function") {
        browse.openContext(ctx);
      } else {
        location.hash = "#/discover";
      }
    }

    const fetchApi = VERA_TV2._parts.createSearchFetch({
      state,
      ranking,
      stillValid,
      viewerId,
      currentViewerSig,
      abortActiveSearch,
      applyRankAndRender: (t) => applyRankAndRender(t),
      renderRight: () => renderRight(),
    });
    const {
      filterAllowed,
      hasUndecidedKidsVerdict,
      applyMarksAndDetailsToItem,
      computeFailedAddons,
      runSearch,
    } = fetchApi;

    function applyRankAndRender(trimmed) {
      const rank = rankSearch(trimmed, state.rows, state.details);
      for (const it of rank.rows) applyMarksAndDetailsToItem(it);
      if (rank.top) applyMarksAndDetailsToItem(rank.top);
      state.resultsFor = trimmed;
      state.rankResult = rank;
      state.results = rank.rows;
      state.top = rank.top;
      state.noneMatch = rank.noneMatch;
      state.waiting = rank.waiting;
      state.latePending = rank.latePending;
      state.aiPending = rank.aiPending;
      state.notices = rank.notices;
      state.failedAddons = computeFailedAddons(state.rows);
      state.noneAnswered = !rank.waiting
        && state.rows.length > 0
        && state.rows.every((r) => effectiveRowState(r) === "Err");
      state.loading = rank.waiting;
      renderRight();
      return rank;
    }

    function scheduleSearch() {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
      if (!state.q.trim()) {
        runSearch("");
        return;
      }
      state.debounceTimer = setTimeout(() => {
        state.debounceTimer = null;
        runSearch(state.q);
      }, 220);
    }

    function updateQuery(nextQ) {
      abortActiveSearch();
      state.reqSeq += 1;
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
      state.q = String(nextQ || "");
      updateSearchBox();
      scheduleSearch();
    }

    function updateSearchBox() {
      if (!state.root) return;
      const box = state.root.querySelector(".vera-tv2-sbox");
      if (box) {
        box.innerHTML = `${VERA_TV2.icons.search}${state.q ? `<span class="q">${esc(state.q)}</span><span class="car"></span>` : `<span class="ph">Films, series, people</span>`}`;
        const qEl = box.querySelector(".q");
        if (qEl) qEl.scrollLeft = qEl.scrollWidth;
      }
      const rec = state.root.querySelector(".vera-tv2-recent");
      if (rec) {
        const list = readRecent();
        rec.innerHTML = state.q || !list.length
          ? ""
          : `<h3>Recent</h3>${list.map((r, i) => `<button class="vera-tv2-rq" data-k="r-${i}" data-act="recent" data-q="${esc(r)}" data-zone="kb">${VERA_TV2.icons.search}<span>${esc(r)}</span></button>`).join("")}`;
        rec.querySelectorAll('[data-act="recent"]').forEach((btn) => {
          btn.addEventListener("click", () => {
            updateQuery(btn.dataset.q || "");
            runSearch(state.q);
          });
          btn.addEventListener("focus", () => {
            state.activeZone = "kb";
            state.mem.kb = btn.dataset.k;
          });
        });
      }
    }

    async function openTitleItem(item) {
      if (!item) return;
      const vid = viewerId();
      const vSig = currentViewerSig();
      const seq = state.reqSeq;
      if (state.q.trim()) saveRecent(state.q);
      let id = item.id;
      if (id && id.startsWith("tmdb:") && item.tmdbId && typeof veraSearch !== "undefined" && typeof veraSearch.resolveImdb === "function") {
        try {
          const imdb = await veraSearch.resolveImdb(item.type === "movie" ? "movie" : "tv", item.tmdbId);
          if (!stillValid(seq, vid, vSig)) return;
          if (imdb) id = imdb;
        } catch (_) {
          if (!stillValid(seq, vid, vSig)) return;
        }
      }
      const allowed = await filterAllowed([{ ...item, id }]);
      if (!stillValid(seq, vid, vSig)) return;
      if (!allowed.length) return;
      location.hash = `#/detail/${item.type}/${encodeURIComponent(id)}`;
    }

    const moodsApi = VERA_TV2._parts.createSearchMoods({
      state,
      esc,
      cssEsc,
      isSearchRoute,
      viewerId,
      currentViewerSig,
      isKidsMode,
      openBrowseFor,
      openTitleItem,
      mediaKind,
      updateQuery,
      runSearch,
      applyRankAndRender,
      renderRight: () => renderRight(),
    });
    const {
      MOODS,
      SPARK_SVG,
      STAR_SVG,
      GENRES,
      BRANDS,
      visibleMoods,
      openSearchMood,
      openMoodHoldMenu,
      openCreateMoodModal,
      openVoiceModal,
      openTitleHoldMenu,
    } = moodsApi;

    function renderRight() {
      if (!state.root) return;
      const box = state.root.querySelector(".vera-tv2-sr-right");
      if (!box) return;
      const activeEl = document.activeElement;
      const prevRow = (activeEl && box.contains(activeEl) && activeEl.dataset && activeEl.dataset.row)
        || Object.keys(state.mem.rows || {}).find((rk) => state.mem.rows[rk] === state.mem.sres)
        || null;
      clearRightHolds(box);
      const q = state.q.trim();
      const prevScroll = state.lastRenderedQ === q ? (box.scrollTop || 0) : 0;
      state.lastRenderedQ = q;
      const renderedMap = new Map();

      if (!q) {
        const moods = visibleMoods();
        state.renderedMoods = moods;
        const canCreate = typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.createCustomMood === "function";
        box.innerHTML = `
          <section class="vera-tv2-sr-sec">
            <h2>Moods</h2>
            <div class="vera-tv2-sr-track">
              ${moods.map((m, i) => {
                const mc = /^#[0-9a-f]{3,8}$/i.test(String(m.color || "").trim()) ? String(m.color).trim() : "#9ad5ca";
                return `
                <button class="vera-tv2-mood${m.custom ? " is-custom" : ""}${m.favorited ? " is-fav" : ""}" data-k="smo-${i}" data-act="mood" data-i="${i}" data-mood-id="${esc(m.id)}" data-row="smoods" data-zone="sres">
                  <span class="dot" style="background:${esc(mc)}"></span>${esc(m.name)}${m.custom ? `<span class="vera-tv2-mood-spark" style="color:${esc(mc)}" aria-hidden="true">${SPARK_SVG}</span>` : ""}${m.favorited ? `<span class="vera-tv2-mood-fav" style="color:${esc(mc)}" aria-hidden="true">${STAR_SVG}</span>` : ""}
                </button>
              `; }).join("")}${canCreate ? `
                <button class="vera-tv2-mood vera-tv2-mood-create" data-k="smo-create" data-act="create-mood" data-row="smoods" data-zone="sres">
                  <span class="ic">${VERA_TV2.icons.plus}</span>Create mood
                </button>
              ` : ""}
            </div>
          </section>
          <section class="vera-tv2-sr-sec">
            <h2>Genres</h2>
            <div class="vera-tv2-sr-track">
              ${GENRES.map(([, label, isNew], i) => `
                <button class="vera-tv2-genr" data-k="sg-${i}" data-act="genre" data-n="${esc(label)}" data-row="sgen" data-zone="sres">
                  ${esc(label)}${isNew ? `<span class="nw">NEW</span>` : ""}
                </button>
              `).join("")}
            </div>
          </section>
          <section class="vera-tv2-sr-sec">
            <h2>Studios &amp; Networks</h2>
            <div class="vera-tv2-brands">
              ${BRANDS.map(([kd, , name, , lg, tw, ground], i) => `
                <button class="vera-tv2-brt" data-k="sb-${i}" data-act="brand" data-i="${i}" data-row="sbr${i < 5 ? 0 : 1}" data-zone="sres" style="background:linear-gradient(135deg,${ground},#141416)">
                  <img src="https://image.tmdb.org/t/p/w300${lg}" alt="" loading="lazy" decoding="async" class="${tw ? "tw" : ""}" onerror="this.parentNode.classList.add('nologo')">
                  <b>${esc(name)}</b>
                  <span>${kd === "n" ? "Network" : "Studio"}</span>
                </button>
              `).join("")}
            </div>
          </section>
        `;
      } else if ((state.loading || state.waiting) && (state.resultsFor !== q || (!state.results.length && !state.people.length))) {
        box.innerHTML = `<div class="vera-tv2-nores">Searching for “${esc(q)}”…</div>`;
      } else if (!state.results.length && !state.people.length) {
        const noticeText = noticeLineText();
        if (state.noneAnswered) {
          box.innerHTML = `
            <div class="vera-tv2-sr-empty">
              <p class="vera-tv2-sr-empty-title">Couldn't reach your addons</p>
              <p class="vera-tv2-sr-empty-sub">Check your connection and try again.</p>
              <button type="button" class="vera-tv2-btn vera-tv2-sr-retry" data-k="sretry" data-act="retry" data-row="sretry" data-zone="sres">Try again</button>
            </div>
          `;
        } else {
          box.innerHTML = `
            <div class="vera-tv2-nores">No titles called “${esc(q)}”.</div>
            ${noticeText ? `<div class="vera-tv2-sr-notice" role="status">${esc(noticeText)}</div>` : ""}
          `;
        }
      } else {
        const noticeText = !state.noneAnswered ? noticeLineText() : "";
        const bannerHtml = state.noneMatch ? `
          <div class="vera-tv2-sr-banner">
            <div class="vera-tv2-sr-banner-title">No titles called “${esc(q)}”</div>
            <div class="vera-tv2-sr-banner-sub">Other results from your addons${noticeText ? ` · ${esc(noticeText)}` : ""}</div>
          </div>
        ` : (noticeText ? `<div class="vera-tv2-sr-notice" role="status">${esc(noticeText)}</div>` : "");

        const peopleHtml = state.people.length ? `
          <section class="vera-tv2-sr-sec">
            <h2>People</h2>
            <div class="vera-tv2-sr-track">
              ${state.people.map((p, i) => `
                <button class="vera-tv2-person" data-k="sp-${i}" data-act="person" data-i="${i}" data-row="people" data-zone="sres">
                  <span class="ph">${p.photo ? `<img src="${esc(p.photo)}" alt="" loading="lazy" decoding="async">` : esc(p.name.split(/\s+/).slice(0, 2).map((w) => w[0]).join(""))}</span>
                  <b>${esc(p.name)}</b>
                  <span class="job">${esc(p.job)}</span>
                </button>
              `).join("")}
            </div>
          </section>
        ` : "";

        const top = state.top || null;
        const topKey = top ? `${top.type}:${top.id}` : null;
        if (top) renderedMap.set("stop", top);
        const topKind = top ? mediaKind(top) : "movie";
        const topKindLabel = topKind === "movie" ? "Film" : topKind === "anime" ? "Anime" : "Series";
        const topHtml = top ? `
          <section class="vera-tv2-sr-sec">
            <div class="vera-tv2-top1" tabindex="0" data-k="stop" data-title-key="${esc(topKey)}" data-act="open" data-row="stop" data-zone="sres">
              ${(top.background || top.poster) ? `<img class="b" src="${esc(typeof VERA_TV2.capImg === "function" ? VERA_TV2.capImg(top.background || top.poster, "card") : (top.background || top.poster))}" alt="" decoding="async">` : ""}
              <div class="g"></div>
              <div class="k">TOP RESULT</div>
              ${top.watched ? `<span class="tk" aria-label="Watched">${VERA_TV2.icons.check}</span>` : ""}
              <div class="logo">${top.logo ? `<img src="${esc(top.logo)}" alt="${esc(top.name)}" decoding="async">` : `<span>${esc(top.name)}</span>`}</div>
              <div class="mt">
                ${top.rating ? `<span class="ib"><i>IMDb</i>${Number(top.rating).toFixed(1)}</span>` : ""}
                ${top.year ? `<span>${esc(top.year)}</span>` : ""}
                <span>${topKindLabel}</span>
              </div>
            </div>
          </section>
        ` : "";

        const gridItems = topKey
          ? state.results.filter((it) => `${it.type}:${it.id}` !== topKey)
          : state.results;
        const totalCount = state.results.length;
        gridItems.forEach((it, i) => renderedMap.set(`sr-${i}`, it));

        const gridHtml = totalCount ? `
          <section class="vera-tv2-sr-sec">
            <h2>All results <span class="sub">${totalCount} ${totalCount === 1 ? "title" : "titles"} · Best match</span></h2>
            ${gridItems.length ? `
              <div class="vera-tv2-sr-grid">
                ${gridItems.map((it, i) => {
                  const kind = mediaKind(it);
                  const badge = kind === "anime" ? "ANIME" : kind === "series" ? "SERIES" : "";
                  return `
                    <div class="vera-tv2-gp" tabindex="0" data-k="sr-${i}" data-title-key="${esc(`${it.type}:${it.id}`)}" data-act="open" data-row="r${Math.floor(i / RESULT_COLS)}" data-zone="sres">
                      <div class="pt">
                        ${it.poster ? `<img class="pp" src="${esc(typeof VERA_TV2.capImg === "function" ? VERA_TV2.capImg(it.poster, "poster") : it.poster)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">` : ""}<div class="art-name">${esc(it.name)}</div>
                        ${it.rating ? `<span class="ib"><i>IMDb</i>${Number(it.rating).toFixed(1)}</span>` : ""}
                        ${badge ? `<span class="mb">${badge}</span>` : ""}
                        ${it.watched ? `<span class="tk" aria-label="Watched">${VERA_TV2.icons.check}</span>` : ""}
                      </div>
                      <div class="ttl">${esc(it.name)}</div>
                      <div class="yr">${esc(it.year)}</div>
                    </div>
                  `;
                }).join("")}
              </div>
            ` : ""}
          </section>
        ` : "";

        const moreHtml = (state.waiting || state.latePending || state.aiPending)
          ? `<div class="vera-tv2-sr-more" role="status">Still searching…</div>`
          : "";

        box.innerHTML = bannerHtml + peopleHtml + topHtml + gridHtml + moreHtml;
      }

      bindRight(box, renderedMap);
      box.scrollTop = prevScroll;

      if (state.mounted && !VERA_TV2.hasModal() && state.activeZone === "sres") {
        const memTitle = state.mem.sresTitleKey;
        const memKey = state.mem.sres;
        const rowMemKey = prevRow && state.mem.rows && state.mem.rows[prevRow];
        const target = (memTitle && box.querySelector(`[data-zone="sres"][data-title-key="${cssEsc(memTitle)}"]`))
          || (memKey && box.querySelector(`[data-zone="sres"][data-k="${cssEsc(memKey)}"]`))
          || (prevRow && rowMemKey && box.querySelector(`[data-zone="sres"][data-row="${cssEsc(prevRow)}"][data-k="${cssEsc(rowMemKey)}"]`))
          || (prevRow && box.querySelector(`[data-zone="sres"][data-row="${cssEsc(prevRow)}"]`))
          || box.querySelector('[data-zone="sres"]');
        if (target && typeof target.focus === "function") {
          state.mem.sres = target.dataset.k;
          if (target.dataset.row) state.mem.rows[target.dataset.row] = target.dataset.k;
          state.mem.sresTitleKey = target.dataset.titleKey || null;
          restoringFocus = true;
          try {
            try { target.focus({ preventScroll: true }); } catch (_) { target.focus(); }
          } finally {
            restoringFocus = false;
          }
          box.scrollTop = prevScroll;
          if (typeof target.getBoundingClientRect === "function" && typeof box.getBoundingClientRect === "function") {
            const br = box.getBoundingClientRect();
            const tr = target.getBoundingClientRect();
            if (br && tr && br.height > 0 && tr.height > 0) {
              if (tr.top < br.top) {
                box.scrollTop = Math.max(0, box.scrollTop - (br.top - tr.top) - 16);
              } else if (tr.bottom > br.bottom) {
                box.scrollTop = box.scrollTop + (tr.bottom - br.bottom) + 16;
              }
            }
          } else if (typeof target.scrollIntoView === "function") {
            try { target.scrollIntoView({ block: "nearest" }); } catch (_) {}
          }
        } else if (VERA_TV2.focusLost()) focusTarget(kbEntryTarget()); // (nothing left on the right: back to the keyboard)
      }
    }

    function bindRight(box, renderedMap = new Map()) {
      box._veraRenderedMap = renderedMap;
      if (box._veraRightBound) return;
      box._veraRightBound = true;
      const unbindHold = typeof VERA_TV2.holdDelegate === "function"
        ? VERA_TV2.holdDelegate(box, '[data-act="mood"], [data-act="open"]', (el) => {
            const act = el.dataset.act;
            if (act === "mood") {
              const m = state.renderedMoods[Number(el.dataset.i)];
              if (!m) return null;
              return {
                onHold: (node, release) => {
                  if (!VERA_TV2.on() || !state.mounted) { release(); return; }
                  openMoodHoldMenu(node, m, release);
                },
                onClick: () => openSearchMood(m),
              };
            }
            if (act === "open") {
              const map = box._veraRenderedMap;
              const it = map && map.get(el.dataset.k);
              if (!it) return null;
              return {
                onHold: (node, release) => {
                  if (!VERA_TV2.on() || !state.mounted) { release(); return; }
                  openTitleHoldMenu(node, it, release);
                },
                onClick: () => openTitleItem(it),
              };
            }
            return null;
          })
        : () => {};
      const onFocusIn = (e) => {
        const t = e && e.target;
        const el = t && typeof t.closest === "function" ? t.closest('[data-zone="sres"]') : null;
        if (!el || !box.contains(el)) return;
        state.activeZone = "sres";
        state.mem.sres = el.dataset.k;
        state.mem.sresTitleKey = el.dataset.titleKey || null;
        if (el.dataset.row) state.mem.rows[el.dataset.row] = el.dataset.k;
        if (!restoringFocus && typeof el.scrollIntoView === "function") {
          el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: VERA_TV2.isReducedMotion() ? "auto" : "smooth" });
        }
      };
      const onClick = (e) => {
        const t = e && e.target;
        const el = t && typeof t.closest === "function" ? t.closest("[data-act]") : null;
        if (!el || !box.contains(el)) return;
        const act = el.dataset.act;
        if (act === "retry") {
          if (state.q.trim()) runSearch(state.q);
        } else if (act === "mood") {
          const m = state.renderedMoods[Number(el.dataset.i)];
          if (m) openSearchMood(m);
        } else if (act === "create-mood") {
          openCreateMoodModal(el);
        } else if (act === "genre") {
          const name = el.dataset.n;
          if (name) openBrowseFor({ from: "Genre", kind: "genre", name, color: "#e50914", line: `${name} films and series`, filters: { genres: { [name]: 1 } } });
        } else if (act === "brand") {
          const b = BRANDS[Number(el.dataset.i)];
          if (!b) return;
          const [kd, id, name, line, , , , light] = b;
          const isNet = kd === "n";
          openBrowseFor({
            from: isNet ? "Network" : "Production",
            kind: isNet ? "network" : "company",
            id,
            name,
            line,
            color: light,
            tab: isNet ? 2 : 1,
            [isNet ? "network" : "company"]: id,
          });
        } else if (act === "person") {
          const p = state.people[Number(el.dataset.i)];
          if (p) openBrowseFor({ kind: "person", name: p.name, color: "#e50914", line: p.job, person: { id: p.id, name: p.name } });
        } else if (act === "open") {
          const map = box._veraRenderedMap;
          const it = map && map.get(el.dataset.k);
          if (it) openTitleItem(it);
        }
      };
      box.addEventListener("focusin", onFocusIn);
      box.addEventListener("click", onClick);
      box._veraRightUnbind = () => {
        unbindHold();
        box.removeEventListener("focusin", onFocusIn);
        box.removeEventListener("click", onClick);
        box._veraRightBound = false;
        box._veraRenderedMap = null;
      };
    }

    function render() {
      if (!state.mounted || !state.root) return;
      const oldRight = state.root.querySelector(".vera-tv2-sr-right");
      if (oldRight && typeof oldRight._veraRightUnbind === "function") oldRight._veraRightUnbind();
      state.root.innerHTML = `
        <div class="vera-tv2-sr-left">
          <div class="vera-tv2-sbox"></div>
          <div class="vera-tv2-kb">
            ${KEYS.map((c) => `<button class="vera-tv2-key" data-k="k-${c}" data-act="key" data-c="${c}" data-zone="kb">${c.toUpperCase()}</button>`).join("")}
            <button class="vera-tv2-key w3" data-k="k-sp" data-act="key" data-c=" " data-zone="kb">Space</button>
            <button class="vera-tv2-key w2" data-k="k-del" data-act="key" data-c="del" data-zone="kb">Delete</button>
            <button class="vera-tv2-key w2" data-k="k-clr" data-act="key" data-c="clr" data-zone="kb">Clear</button>
            <button class="vera-tv2-key w3" data-k="k-voice" data-act="voice" data-zone="kb">${VERA_TV2.icons.mic}&nbsp;Voice</button>
          </div>
          <div class="vera-tv2-recent"></div>
        </div>
        <div class="vera-tv2-sr-right"></div>
      `;

      state.root.querySelectorAll('[data-act="key"]').forEach((btn) => {
        btn.addEventListener("click", () => {
          const c = btn.dataset.c;
          if (c === "del") {
            if (!state.q.length) return;
            updateQuery(state.q.slice(0, -1));
          } else if (c === "clr") {
            if (state.q.length) updateQuery("");
          } else {
            updateQuery(state.q + c);
          }
        });
        btn.addEventListener("focus", () => {
          state.activeZone = "kb";
          state.mem.kb = btn.dataset.k;
        });
      });

      const mic = state.root.querySelector('[data-act="voice"]');
      if (mic) {
        mic.addEventListener("click", () => openVoiceModal(mic));
        mic.addEventListener("focus", () => {
          state.activeZone = "kb";
          state.mem.kb = mic.dataset.k;
        });
      }

      updateSearchBox();
      renderRight();

      const leftPane = state.root.querySelector(".vera-tv2-sr-left");
      const rightPane = state.root.querySelector(".vera-tv2-sr-right");
      if (leftPane) leftPane.scrollTop = state.scrollLeftTop || 0;
      if (rightPane) rightPane.scrollTop = state.scrollRightTop || 0;

      if (!VERA_TV2.hasModal()) {
        const wantRight = state.activeZone === "sres" && state.mem.sres;
        const first = (wantRight && state.root.querySelector(`[data-zone="sres"][data-k="${CSS.escape(state.mem.sres)}"]`))
          || (wantRight && state.root.querySelector('[data-zone="sres"]'))
          || state.root.querySelector(`[data-k="${CSS.escape(state.mem.kb)}"]`)
          || state.root.querySelector('[data-k="k-a"]');
        if (first && typeof first.focus === "function") {
          try { first.focus({ preventScroll: true }); } catch (_) { first.focus(); }
        }
      }
    }

    function focusTarget(el) {
      if (!el || typeof el.focus !== "function") return false;
      try { el.focus({ preventScroll: true }); } catch (_) { el.focus(); }
      return document.activeElement === el;
    }

    function kbEntryTarget() {
      if (!state.root) return null;
      return (state.mem.kb && state.root.querySelector(`[data-zone="kb"][data-k="${CSS.escape(state.mem.kb)}"]`))
        || state.root.querySelector('[data-k="k-a"]')
        || state.root.querySelector('[data-zone="kb"]');
    }

    function focusHeaderTab() {
      const pick = typeof VERA_TV2.pickVisible === "function" ? VERA_TV2.pickVisible : (s) => document.querySelector(s);
      const tab = pick('#app nav[class*="vertical-nav-bar"] a.vera-tv2-search')
        || pick('#app nav[class*="vertical-nav-bar"] a.selected');
      return focusTarget(tab);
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
        const wantRight = state.activeZone === "sres" && state.mem.sres;
        const target = (wantRight && state.root.querySelector(`[data-zone="sres"][data-k="${CSS.escape(state.mem.sres)}"]`))
          || (wantRight && state.root.querySelector('[data-zone="sres"]'))
          || kbEntryTarget();
        if (!focusTarget(target)) return false;
        e.preventDefault();
        e.stopPropagation();
        return true;
      }

      if (!lost && (!cur || !state.root.contains(cur))) return false;

      if (e.key === "Backspace") {
        if (state.q.length) {
          if (lost) focusTarget(kbEntryTarget());
          updateQuery(state.q.slice(0, -1));
        } else if (!focusHeaderTab()) return false;
        e.preventDefault();
        e.stopPropagation();
        return true;
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && /[a-z0-9 ]/i.test(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        if (lost) focusTarget(kbEntryTarget());
        updateQuery(state.q + e.key);
        return true;
      }
      if (isBack) {
        if (!focusHeaderTab()) return false;
        e.preventDefault();
        e.stopPropagation();
        return true;
      }
      if (lost) return false;

      const zone = cur.dataset.zone;
      if (zone === "kb") {
        const kbEls = [...state.root.querySelectorAll('[data-zone="kb"]')];
        const rowSpecs = [
          kbEls.slice(0, 7).map((el, c) => ({ el, c0: c, c1: c })),
          kbEls.slice(7, 14).map((el, c) => ({ el, c0: c, c1: c })),
          kbEls.slice(14, 21).map((el, c) => ({ el, c0: c, c1: c })),
          kbEls.slice(21, 28).map((el, c) => ({ el, c0: c, c1: c })),
          kbEls.slice(28, 35).map((el, c) => ({ el, c0: c, c1: c })),
          [
            kbEls[35] ? { el: kbEls[35], c0: 0, c1: 0 } : null,
            kbEls[36] ? { el: kbEls[36], c0: 1, c1: 3 } : null,
            kbEls[37] ? { el: kbEls[37], c0: 4, c1: 5 } : null,
          ].filter(Boolean),
          [
            kbEls[38] ? { el: kbEls[38], c0: 0, c1: 1 } : null,
            kbEls[39] ? { el: kbEls[39], c0: 2, c1: 4 } : null,
          ].filter(Boolean),
          ...kbEls.slice(40).map((el) => [{ el, c0: 0, c1: 6 }]),
        ].filter((r) => r.length);
        const rowIdx = rowSpecs.findIndex((r) => r.some((cell) => cell.el === cur));
        const colIdx = rowIdx >= 0 ? rowSpecs[rowIdx].findIndex((cell) => cell.el === cur) : -1;
        const pickByCol = (row, wantCol) => {
          let best = row[0];
          let bestDist = Infinity;
          for (const cell of row) {
            const d = wantCol >= cell.c0 && wantCol <= cell.c1 ? 0 : Math.min(Math.abs(wantCol - cell.c0), Math.abs(wantCol - cell.c1));
            if (d < bestDist) { bestDist = d; best = cell; }
          }
          return best.el;
        };

        if (e.key === "ArrowRight") {
          e.preventDefault();
          if (rowIdx >= 0 && colIdx < rowSpecs[rowIdx].length - 1) {
            rowSpecs[rowIdx][colIdx + 1].el.focus();
          } else {
            const target = state.root.querySelector(`[data-zone="sres"][data-k="${CSS.escape(state.mem.sres)}"]`)
              || state.root.querySelector('[data-zone="sres"]');
            if (target) target.focus();
          }
          return true;
        }
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          if (rowIdx >= 0 && colIdx > 0) rowSpecs[rowIdx][colIdx - 1].el.focus();
          return true;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          if (rowIdx > 0) {
            const cell = rowSpecs[rowIdx][colIdx];
            pickByCol(rowSpecs[rowIdx - 1], cell.c0).focus();
          } else {
            focusHeaderTab();
          }
          return true;
        }
        if (e.key === "ArrowDown") {
          e.preventDefault();
          if (rowIdx >= 0 && rowIdx < rowSpecs.length - 1) {
            const cell = rowSpecs[rowIdx][colIdx];
            pickByCol(rowSpecs[rowIdx + 1], cell.c0).focus();
          }
          return true;
        }
      }

      if (zone === "sres") {
        const rightEls = [...state.root.querySelectorAll('[data-zone="sres"]')];
        const rowKey = cur.dataset.row;
        const rowEls = rightEls.filter((el) => el.dataset.row === rowKey);
        const i = rowEls.indexOf(cur);

        if (e.key === "ArrowRight") {
          e.preventDefault();
          if (i + 1 < rowEls.length) rowEls[i + 1].focus();
          return true;
        }
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          if (i > 0) {
            rowEls[i - 1].focus();
          } else {
            const kbTarget = state.root.querySelector(`[data-zone="kb"][data-k="${CSS.escape(state.mem.kb)}"]`)
              || state.root.querySelector('[data-zone="kb"]');
            if (kbTarget) kbTarget.focus();
          }
          return true;
        }
        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          const rowNames = [];
          for (const el of rightEls) {
            if (el.dataset.row && !rowNames.includes(el.dataset.row)) rowNames.push(el.dataset.row);
          }
          const rIdx = rowNames.indexOf(rowKey);
          const nextRIdx = rIdx + (e.key === "ArrowDown" ? 1 : -1);
          if (nextRIdx < 0) {
            focusHeaderTab();
            return true;
          }
          if (nextRIdx < rowNames.length) {
            const nextRowKey = rowNames[nextRIdx];
            const nextItems = rightEls.filter((el) => el.dataset.row === nextRowKey);
            const remembered = state.mem.rows[nextRowKey]
              && nextItems.find((el) => el.dataset.k === state.mem.rows[nextRowKey]);
            (remembered || nextItems[Math.min(i, nextItems.length - 1)] || nextItems[0]).focus();
          }
          return true;
        }
      }
      return false;
    }

    function sigAccountPrefix(sig) {
      const parts = String(sig || "").split("|");
      return parts.length >= 2 ? `${parts[0]}|${parts[1]}` : "";
    }

    function resetViewerSearchState(clearQuery = false) {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
      abortActiveSearch();
      if (VERA_TV2.moodsUi) VERA_TV2.moodsUi.clearUndoTimer();
      state.reqSeq += 1;
      state.voiceSeq += 1;
      state.loading = false;
      state.waiting = false;
      state.latePending = false;
      state.aiPending = false;
      state.noneMatch = false;
      state.noneAnswered = false;
      state.notices = 0;
      state.failedAddons = [];
      state.rows = [];
      state.resultsFor = "";
      state.results = [];
      state.top = null;
      state.rankResult = null;
      state.details = {};
      state.marks = {};
      state.people = [];
      state.renderedMoods = [];
      state.lastRenderedQ = "";
      if (clearQuery) state.q = "";
      state.mem.sres = null;
      state.mem.sresTitleKey = null;
      state.mem.rows = {};
      state.scrollRightTop = 0;
    }

    // 18+ switched since the results were found: the same words are asked again
    function adultSwitched() {
      const on = VERA_TV2.adultOn();
      const was = state.adultOn;
      state.adultOn = on;
      return was !== undefined && was !== on;
    }

    function mount() {
      if (state.mounted) return;
      const again = adultSwitched();
      if (again) resetViewerSearchState(false);
      const nextSig = currentViewerSig();
      const viewerChanged = !!state.viewerSig && state.viewerSig !== nextSig;
      const accountChanged = viewerChanged && sigAccountPrefix(state.viewerSig) !== sigAccountPrefix(nextSig);
      if (viewerChanged) {
        resetViewerSearchState(true);
        if (document.querySelector(".vera-tv2-modal.vera-tv2-cm, .vera-tv2-modal.vera-tv2-hold, .vera-tv2-modal.vera-tv2-undo, .vera-tv2-modal .vera-tv2-voice")) {
          VERA_TV2.closeAllModals();
        }
      }
      state.mounted = true;
      state.viewerSig = nextSig;
      state.root = document.createElement("div");
      state.root.className = "vera-tv2-search-scr vera-tv2-added";
      document.body.appendChild(state.root);
      document.documentElement.classList.add("vera-tv2-on-search");
      render();
      if (again && state.q.trim()) runSearch(state.q);
    }

    function unmount() {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
      abortActiveSearch();
      clearRightHolds();
      state.reqSeq += 1;
      state.voiceSeq += 1;
      state.loading = false;
      state.waiting = false;
      if (state.root) {
        const leftPane = state.root.querySelector(".vera-tv2-sr-left");
        const rightPane = state.root.querySelector(".vera-tv2-sr-right");
        if (leftPane) state.scrollLeftTop = leftPane.scrollTop || 0;
        if (rightPane) {
          state.scrollRightTop = rightPane.scrollTop || 0;
          if (typeof rightPane._veraRightUnbind === "function") rightPane._veraRightUnbind();
        }
      }
      state.mounted = false;
      document.documentElement.classList.remove("vera-tv2-on-search");
      if (state.root) {
        state.root.remove();
        state.root = null;
      }
    }

    function ensure() {
      if (!VERA_TV2.on() || currentRoute() !== "search") {
        if (state.mounted) unmount();
        return;
      }
      if (!state.mounted) {
        mount();
        return;
      }
      const vSig = currentViewerSig();
      const again = adultSwitched();
      if (state.viewerSig && state.viewerSig !== vSig) {
        state.viewerSig = vSig;
        resetViewerSearchState(true);
        if (typeof VERA_TV2.stopWebSpeech === "function") VERA_TV2.stopWebSpeech();
        if (document.querySelector(".vera-tv2-modal.vera-tv2-cm, .vera-tv2-modal.vera-tv2-hold, .vera-tv2-modal.vera-tv2-undo, .vera-tv2-modal .vera-tv2-voice")) {
          VERA_TV2.closeAllModals();
        }
        render();
      } else {
        state.viewerSig = vSig;
        if (again) {
          resetViewerSearchState(false);
          render();
          if (state.q.trim()) runSearch(state.q);
        }
      }
    }

    function teardown() {
      unmount();
      if (VERA_TV2.moodsUi) VERA_TV2.moodsUi.clearUndoTimer();
      state.reqSeq += 1;
      state.voiceSeq += 1;
      state.q = "";
      state.lastRenderedQ = "";
      state.rows = [];
      state.results = [];
      state.top = null;
      state.rankResult = null;
      state.details = {};
      state.marks = {};
      state.people = [];
      state.renderedMoods = [];
      state.loading = false;
      state.waiting = false;
      state.latePending = false;
      state.aiPending = false;
      state.noneMatch = false;
      state.noneAnswered = false;
      state.notices = 0;
      state.failedAddons = [];
      state.lateMs = SEARCH_LATE_MS;
      state.activeZone = "kb";
      state.scrollLeftTop = 0;
      state.scrollRightTop = 0;
      state.mem = { kb: "k-a", sres: "smo-0", rows: {} };
    }

    VERA_TV2.register("search", {
      ensure,
      teardown,
      onHash: ensure,
      onKeyDown,
      state,
      _test: {
        normalizeText,
        rankResults,
        rankResultsFallback,
        rankSearch,
        discoverSearchCatalogs,
        buildCatalogSearchUrl,
        sanitizeAddonName,
        decodeHtmlEntities,
        veraAiCatalog,
        veraAddonNotice,
        hasUndecidedKidsVerdict,
        SEARCH_LATE_MS,
        readRecent,
        saveRecent,
        updateQuery,
        runSearch,
        openTitleItem,
        openTitleHoldMenu,
        render,
        renderRight,
        visibleMoods,
        openVoiceModal,
        openCreateMoodModal,
        openMoodHoldMenu,
        MOODS,
        BRANDS,
      },
    });
  })();
}
