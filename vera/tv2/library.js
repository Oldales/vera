// Vera TV2: Library (Step 6)
// Same layout as Discover/Browse, NO big "Library" title: All · Films · Series tabs,
// "Search your library" keyboard (draft until Done, Back restores), Filter drawer
// (genres in/out, type, show: All/In progress/Watched/Not watched, order: Last watched/A–Z/Z–A/
// Most watched/Newest/Oldest/Top rated, Reset), count + chips, 6-poster grid.
// Up from a lower grid row goes to the row above (never skipping to bars).
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
  (() => {
    const TYPES = ["All", "Films", "Series"];
    const SHOWS = ["All", "In progress", "Watched", "Not watched"];
    const SORTS = ["Last watched", "A–Z", "Z–A", "Most watched", "Newest", "Oldest", "Top rated"];
    const COLS = 6;
    const KEYS = "abcdefghijklmnopqrstuvwxyz1234567890".split("");

    const state = {
      root: null,
      mounted: false,
      viewerId: null,
      viewerSig: null,
      tab: 0,
      q: "",
      show: "All",
      sort: "Last watched",
      genres: {},
      myList: false,
      allItems: [],
      loading: false,
      reqSeq: 0,
      retryTimer: null,
      waitingRetry: false,
      unsubCore: null,
      lastItems: [],
      lastChips: [],
      lastFocusKey: null,
    };

    const esc = (s) => VERA_TV2.esc(s);

    function currentViewer() {
      try {
        if (typeof viewers !== "undefined" && viewers && typeof viewers.current === "function") {
          return viewers.current() || { id: "default", stremioId: null };
        }
      } catch (_) { /* ignore */ }
      return { id: "default", stremioId: null };
    }

    function currentViewerId() {
      const v = currentViewer();
      return String((v && v.id) || "default");
    }

    function currentViewerSig() {
      if (VERA_TV2 && typeof VERA_TV2.viewerSig === "function") return VERA_TV2.viewerSig();
      return currentViewerId();
    }

    function resetViewerState(vid, vSig) {
      state.allItems = [];
      state.viewerId = vid;
      state.viewerSig = vSig;
      state.q = "";
      state.tab = 0;
      state.show = "All";
      state.genres = {};
      state.myList = false;
    }

    function currentProfileId() {
      const v = currentViewer();
      return (v && v.stremioId) || null;
    }

    function normalizeLibItem(raw) {
      if (!raw) return null;
      const id = String(raw.id || raw._id || "");
      if (!id) return null;
      const type = raw.type === "movie" || raw.type === "film" ? "movie" : "series";
      const year = String(raw.year || raw.releaseInfo || "").replace(/[^0-9].*$/, "");
      const st = raw.state || {};
      const duration = Number(st.duration || raw.duration || 0);
      // (REV 140: a place under a second is Stremio's 1 ms "up next" mark, not a start)
      const offset = ((n) => (n >= 1000 ? n : 0))(Number(st.timeOffset || raw.timeOffset || 0));
      const rawProgress = duration > 0 && offset > 0 ? Math.min(1, offset / duration) : (Number(raw.progress) >= 0.0001 ? Number(raw.progress) : 0);
      const progress = Number.isFinite(rawProgress) ? Math.min(1, Math.max(0, rawProgress)) : 0;
      const timesWatched = Number(st.timesWatched ?? raw.timesWatched ?? raw.times ?? 0) || 0;
      const watched = !!(raw.watched || timesWatched > 0);
      const started = raw.started !== undefined
        ? (!watched && !!raw.started)
        : (!watched && (progress > 0 || offset > 0 || Number(st.overallTimeWatched || 0) > 0 || Number(st.timeWatched || 0) > 0));
      const inProgress = !watched && (started || progress > 0);
      const lastWatched = Number(raw.last) || Date.parse(st.lastWatched || raw.lastWatched || raw.mtime || "") || Number(raw.lastWatchedMs || 0) || 0;
      const added = Number(raw.added) || Date.parse(raw._ctime || raw.ctime || "") || 0;
      const inList = raw.inLibrary !== undefined ? !!raw.inLibrary : (raw.inList !== undefined ? !!raw.inList : true);
      const nameStr = String(raw.name || raw.title || "");
      return {
        id,
        type,
        name: nameStr,
        nameLower: nameStr.toLowerCase(),
        year,
        yearNum: parseInt(year, 10) || 0,
        poster: raw.poster || "",
        shape: raw.shape || raw.posterShape || "poster",
        rating: Number(raw.imdbRating || raw.rating || 0) || 0,
        genres: Array.isArray(raw.genres) ? raw.genres : [],
        watched,
        started,
        inProgress,
        progress,
        inList,
        lastWatched,
        added,
        timesWatched: timesWatched || (watched ? 1 : 0),
        raw,
      };
    }

    function allGenresOf(items) {
      const set = new Set();
      for (const it of items) {
        for (const g of it.genres || []) if (g) set.add(String(g));
      }
      if (!set.size) return ["Action", "Animation", "Comedy", "Crime", "Drama", "Fantasy", "Horror", "Mystery", "Sci-Fi", "Thriller"];
      return [...set].sort((a, b) => a.localeCompare(b));
    }

    function filteredItems() {
      const q = state.q.trim().toLowerCase();
      const inc = [], exc = [];
      for (const g in state.genres) {
        if (!Object.prototype.hasOwnProperty.call(state.genres, g)) continue;
        const v = state.genres[g];
        if (v > 0) inc.push(g.toLowerCase());
        else if (v < 0) exc.push(g.toLowerCase());
      }
      const needGenres = inc.length > 0 || exc.length > 0;
      const myList = state.myList, tab = state.tab, show = state.show;
      const all = state.allItems;
      const list = [];
      for (let i = 0; i < all.length; i++) {
        const it = all[i];
        if (myList && !it.inList) continue;
        if (tab === 1 && it.type !== "movie") continue;
        if (tab === 2 && it.type !== "series") continue;
        if (q) {
          const nl = it.nameLower !== undefined ? it.nameLower : String(it.name || "").toLowerCase();
          if (!nl.includes(q)) continue;
        }
        if (needGenres) {
          const rawGs = it.genres || [];
          const gs = new Array(rawGs.length);
          for (let j = 0; j < rawGs.length; j++) gs[j] = String(rawGs[j]).toLowerCase();
          let ok = true;
          for (let j = 0; j < inc.length; j++) if (!gs.includes(inc[j])) { ok = false; break; }
          if (!ok) continue;
          for (let j = 0; j < exc.length; j++) if (gs.includes(exc[j])) { ok = false; break; }
          if (!ok) continue;
        }
        if (show === "Watched" && !it.watched) continue;
        if (show === "Not watched" && it.watched) continue;
        if (show === "In progress" && !it.inProgress) continue;
        list.push(it);
      }
      const cmp = {
        "Last watched": (a, b) => b.lastWatched - a.lastWatched,
        "Most watched": (a, b) => b.timesWatched - a.timesWatched,
        "A–Z": (a, b) => a.name.localeCompare(b.name),
        "Z–A": (a, b) => b.name.localeCompare(a.name),
        "Newest": (a, b) => (b.yearNum ?? (parseInt(b.year, 10) || 0)) - (a.yearNum ?? (parseInt(a.year, 10) || 0)),
        "Oldest": (a, b) => ((a.yearNum ?? (parseInt(a.year, 10) || 0)) || 9999) - ((b.yearNum ?? (parseInt(b.year, 10) || 0)) || 9999),
        "Top rated": (a, b) => (b.rating || 0) - (a.rating || 0),
      }[state.sort] || ((a, b) => b.lastWatched - a.lastWatched);
      return list.sort(cmp);
    }

    function buildChips() {
      const chips = [];
      if (state.myList) chips.push({ kind: "myList", label: "My List" });
      if (state.tab !== 0) chips.push({ kind: "tab", label: TYPES[state.tab] });
      if (state.show !== "All") chips.push({ kind: "show", label: state.show });
      for (const [g, v] of Object.entries(state.genres)) {
        if (v > 0) chips.push({ kind: "genre", genre: g, label: g });
        else if (v < 0) chips.push({ kind: "genre", genre: g, label: `Not ${g}` });
      }
      return chips;
    }

    function removeChip(chip) {
      if (!chip) return;
      if (chip.kind === "myList") state.myList = false;
      else if (chip.kind === "tab") state.tab = 0;
      else if (chip.kind === "show") state.show = "All";
      else if (chip.kind === "genre") delete state.genres[chip.genre];
      render();
      scrollGridTop();
    }

    function clearFilters() {
      state.tab = 0;
      state.q = "";
      state.show = "All";
      state.sort = "Last watched";
      state.genres = {};
      state.myList = false;
      render();
      scrollGridTop();
    }

    function scrollGridTop() {
      const wrap = state.root && state.root.querySelector(".vera-tv2-lib-gridwrap");
      if (wrap) wrap.scrollTop = 0;
    }

    async function loadLibrary() {
      clearTimeout(state.retryTimer);
      state.retryTimer = null;
      state.waitingRetry = false;
      const seq = ++state.reqSeq;
      const vid = currentViewerId();
      const vSig = currentViewerSig();
      if (state.viewerId !== vid || state.viewerSig !== vSig) {
        resetViewerState(vid, vSig);
      }
      state.loading = true;
      render();
      let stillLoading = false;
      try {
        const merged = new Map();
        const addMany = (arr) => {
          if (!Array.isArray(arr)) return;
          for (const raw of arr) {
            const norm = normalizeLibItem(raw);
            if (!norm) continue;
            const k = `${norm.type}:${norm.id}`;
            const prev = merged.get(k);
            if (!prev) {
              merged.set(k, norm);
            } else {
              const mergedName = norm.name || prev.name;
              const mergedYear = norm.year || prev.year;
              merged.set(k, {
                ...prev,
                ...norm,
                name: mergedName,
                nameLower: String(mergedName || "").toLowerCase(),
                poster: norm.poster || prev.poster,
                year: mergedYear,
                yearNum: parseInt(mergedYear, 10) || 0,
                rating: norm.rating || prev.rating,
                genres: norm.genres.length ? norm.genres : prev.genres,
                watched: prev.watched || norm.watched,
                started: prev.started || norm.started,
                inProgress: prev.inProgress || norm.inProgress,
                progress: Math.max(prev.progress || 0, norm.progress || 0),
                lastWatched: Math.max(prev.lastWatched || 0, norm.lastWatched || 0),
                added: Math.max(prev.added || 0, norm.added || 0),
                timesWatched: Math.max(prev.timesWatched || 0, norm.timesWatched || 0),
              });
            }
          }
        };

        if (typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.library === "function") {
          const res = await veraSearch.library("", true);
          if (seq !== state.reqSeq || !VERA_TV2.on() || !state.mounted || currentViewerId() !== vid || currentViewerSig() !== vSig) return;
          if (res && res.viewer && String(res.viewer) !== vid) {
            state.allItems = [];
            return;
          }
          if (res && res.loading) {
            state.allItems = [];
            stillLoading = true;
            state.waitingRetry = true;
            state.retryTimer = setTimeout(() => {
              state.waitingRetry = false;
              if (seq === state.reqSeq && VERA_TV2.on() && state.mounted && currentViewerId() === vid && currentViewerSig() === vSig) {
                loadLibrary();
              }
            }, 1000);
            return;
          }
          state.waitingRetry = false;
          addMany(res && Array.isArray(res.items) ? res.items : Array.isArray(res) ? res : []);
          state.allItems = [...merged.values()];
          return;
        }

        // Fallback only when veraSearch.library is unavailable
        if (typeof core === "function") {
          try {
            const c = core();
            const libState = c && c.getState ? await c.getState("library") : null;
            if (seq !== state.reqSeq || !VERA_TV2.on() || !state.mounted || currentViewerId() !== vid) return;
            if (libState && Array.isArray(libState.catalog)) addMany(libState.catalog);
          } catch (_) { /* ignore */ }
        }
        const wantProfile = currentProfileId();
        for (const storageKey of ["library", "library_recent"]) {
          try {
            const rawStr = typeof localStorage !== "undefined" ? localStorage.getItem(storageKey) : null;
            if (!rawStr) continue;
            const raw = JSON.parse(rawStr);
            if (wantProfile && raw && raw.uid && raw.uid !== wantProfile) continue;
            if (raw && raw.items && typeof raw.items === "object") {
              addMany(Object.values(raw.items).filter((x) => {
                if (!x || x.removed) return false;
                if (typeof restrict !== "undefined" && restrict && typeof restrict.isHidden === "function" && x.type && (x._id || x.id)) {
                  if (restrict.isHidden(x.type, x._id || x.id)) return false;
                }
                return true;
              }));
            }
          } catch (_) { /* ignore */ }
        }
        if (seq !== state.reqSeq || !VERA_TV2.on() || !state.mounted || currentViewerId() !== vid) return;
        state.allItems = [...merged.values()];
      } catch (_) {
        if (seq !== state.reqSeq || !VERA_TV2.on() || !state.mounted || currentViewerId() !== vid) return;
      } finally {
        if (seq === state.reqSeq && VERA_TV2.on() && state.mounted) {
          state.loading = stillLoading;
          render();
        }
      }
    }

    const KB_GRID_ROWS = [
      [
        { k: "lk-a", c0: 0, c1: 0 }, { k: "lk-b", c0: 1, c1: 1 }, { k: "lk-c", c0: 2, c1: 2 },
        { k: "lk-d", c0: 3, c1: 3 }, { k: "lk-e", c0: 4, c1: 4 }, { k: "lk-f", c0: 5, c1: 5 }, { k: "lk-g", c0: 6, c1: 6 },
      ],
      [
        { k: "lk-h", c0: 0, c1: 0 }, { k: "lk-i", c0: 1, c1: 1 }, { k: "lk-j", c0: 2, c1: 2 },
        { k: "lk-k", c0: 3, c1: 3 }, { k: "lk-l", c0: 4, c1: 4 }, { k: "lk-m", c0: 5, c1: 5 }, { k: "lk-n", c0: 6, c1: 6 },
      ],
      [
        { k: "lk-o", c0: 0, c1: 0 }, { k: "lk-p", c0: 1, c1: 1 }, { k: "lk-q", c0: 2, c1: 2 },
        { k: "lk-r", c0: 3, c1: 3 }, { k: "lk-s", c0: 4, c1: 4 }, { k: "lk-t", c0: 5, c1: 5 }, { k: "lk-u", c0: 6, c1: 6 },
      ],
      [
        { k: "lk-v", c0: 0, c1: 0 }, { k: "lk-w", c0: 1, c1: 1 }, { k: "lk-x", c0: 2, c1: 2 },
        { k: "lk-y", c0: 3, c1: 3 }, { k: "lk-z", c0: 4, c1: 4 }, { k: "lk-1", c0: 5, c1: 5 }, { k: "lk-2", c0: 6, c1: 6 },
      ],
      [
        { k: "lk-3", c0: 0, c1: 0 }, { k: "lk-4", c0: 1, c1: 1 }, { k: "lk-5", c0: 2, c1: 2 },
        { k: "lk-6", c0: 3, c1: 3 }, { k: "lk-7", c0: 4, c1: 4 }, { k: "lk-8", c0: 5, c1: 5 }, { k: "lk-9", c0: 6, c1: 6 },
      ],
      [
        { k: "lk-0", c0: 0, c1: 0 }, { k: "lk-sp", c0: 1, c1: 3 }, { k: "lk-del", c0: 4, c1: 5 },
      ],
      [
        { k: "lk-clr", c0: 0, c1: 1 },
      ],
      [
        { k: "lk-cancel", c0: 0, c1: 2 }, { k: "lk-done", c0: 3, c1: 6 },
      ],
    ];

    function findKbCell(k) {
      for (let r = 0; r < KB_GRID_ROWS.length; r++) {
        const c = KB_GRID_ROWS[r].findIndex((x) => x.k === k);
        if (c >= 0) return { r, c, item: KB_GRID_ROWS[r][c] };
      }
      return null;
    }

    function pickCellForCol(row, col) {
      let best = row[0];
      let bestDist = Infinity;
      for (const cell of row) {
        const dist = col >= cell.c0 && col <= cell.c1 ? 0 : Math.min(Math.abs(col - cell.c0), Math.abs(col - cell.c1));
        if (dist < bestDist) {
          bestDist = dist;
          best = cell;
        }
      }
      return best;
    }

    function openSearchKeyboard(anchorEl) {
      let draft = state.q;
      let activeModal = null;
      let activeSheet = null;
      let colHint = 0;
      const handledKeys = typeof WeakSet === "function" ? new WeakSet() : null;
      const buildHtml = () => `
        <h2>Search your library</h2>
        <div class="vera-tv2-entry" data-placeholder="Type a title…">${esc(draft)}</div>
        <div class="vera-tv2-kb">
          ${KEYS.map((c) => `<button class="vera-tv2-key" data-k="lk-${c}" data-c="${c}">${c.toUpperCase()}</button>`).join("")}
          <button class="vera-tv2-key w3" data-k="lk-sp" data-c=" ">Space</button>
          <button class="vera-tv2-key w2" data-k="lk-del" data-c="del">Delete</button>
          <button class="vera-tv2-key w2" data-k="lk-clr" data-c="clr">Clear</button>
        </div>
        <div class="vera-tv2-btns">
          <button class="vera-tv2-btn" data-k="lk-cancel" data-act="cancel">Cancel</button>
          <button class="vera-tv2-btn" data-k="lk-done" data-act="done">Done</button>
        </div>
      `;
      const handleModalKey = (e) => {
        if (!activeSheet || !activeModal) return false;
        if (handledKeys && handledKeys.has(e)) return false;
        if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown") {
          const cur = document.activeElement;
          const curKey = cur && activeSheet.contains(cur) ? cur.dataset && cur.dataset.k : null;
          const pos = (curKey && findKbCell(curKey)) || { r: 0, c: 0, item: KB_GRID_ROWS[0][0] };
          let nextKey = pos.item.k;
          if (e.key === "ArrowLeft") {
            if (pos.c > 0) {
              const prev = KB_GRID_ROWS[pos.r][pos.c - 1];
              nextKey = prev.k;
              colHint = prev.c0;
            }
          } else if (e.key === "ArrowRight") {
            if (pos.c < KB_GRID_ROWS[pos.r].length - 1) {
              const next = KB_GRID_ROWS[pos.r][pos.c + 1];
              nextKey = next.k;
              colHint = next.c0;
            }
          } else if (e.key === "ArrowUp") {
            if (pos.r > 0) {
              const wantCol = colHint >= pos.item.c0 && colHint <= pos.item.c1 ? colHint : pos.item.c0;
              nextKey = pickCellForCol(KB_GRID_ROWS[pos.r - 1], wantCol).k;
            }
          } else if (e.key === "ArrowDown") {
            if (pos.r < KB_GRID_ROWS.length - 1) {
              const wantCol = colHint >= pos.item.c0 && colHint <= pos.item.c1 ? colHint : pos.item.c0;
              nextKey = pickCellForCol(KB_GRID_ROWS[pos.r + 1], wantCol).k;
            }
          }
          if (handledKeys) handledKeys.add(e);
          e.preventDefault();
          e.stopPropagation();
          const target = activeSheet.querySelector(`[data-k="${nextKey}"]`);
          if (target && typeof target.focus === "function") target.focus();
          return true;
        }
        if (e.key === "Backspace") {
          if (handledKeys) handledKeys.add(e);
          e.preventDefault();
          e.stopPropagation();
          if (draft.length) {
            draft = draft.slice(0, -1);
            activeModal.update(buildHtml(), '[data-k="lk-del"]');
          } else {
            activeModal.close(true);
          }
          return true;
        }
        if (e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          if (handledKeys) handledKeys.add(e);
          e.preventDefault();
          e.stopPropagation();
          draft += e.key;
          const k = e.key.toLowerCase();
          const focusSel = e.key === " "
            ? '[data-k="lk-sp"]'
            : (/^[a-z0-9]$/.test(k) ? `[data-k="lk-${k}"]` : '[data-k="lk-done"]');
          activeModal.update(buildHtml(), activeSheet.querySelector(focusSel) ? focusSel : '[data-k="lk-done"]');
          return true;
        }
        return false;
      };
      VERA_TV2.openModal({
        kind: "center",
        anchorEl,
        restoreSelector: '[data-k="l-srch"]',
        html: buildHtml(),
        onKeyDown: handleModalKey,
        onMount(sheet, entry) {
          activeSheet = sheet;
          activeModal = entry;
          sheet.addEventListener("keydown", handleModalKey);
          sheet.addEventListener("click", (e) => {
            const btn = e.target.closest("button");
            if (!btn) return;
            const k = btn.dataset.k;
            if (btn.dataset.c !== undefined) {
              const c = btn.dataset.c;
              if (c === "del") {
                if (!draft.length) return; // Delete on empty does nothing
                draft = draft.slice(0, -1);
              } else if (c === "clr") {
                draft = "";
              } else {
                draft += c;
              }
              entry.update(buildHtml(), `[data-k="${k}"]`);
              return;
            }
            if (btn.dataset.act === "done") {
              state.q = draft.trim();
              entry.close(false);
              render("l-srch");
              scrollGridTop();
            } else if (btn.dataset.act === "cancel") {
              entry.close(true);
            }
          });
        },
      });
    }

    function openFilterDrawer(anchorEl) {
      const genres = allGenresOf(state.allItems);
      const buildHtml = () => `
        <h2>Filter your library</h2>
        <div class="vera-tv2-grp">GENRES · OK: in, out, either</div>
        ${genres.map((g, i) => {
          const v = state.genres[g] || 0;
          return `<button class="vera-tv2-row" data-k="lg-${i}" data-genre="${esc(g)}"><span>${esc(g)}</span><b>${v > 0 ? "In" : v < 0 ? "Out" : "Either"}</b></button>`;
        }).join("")}
        <div class="vera-tv2-grp">MORE</div>
        <button class="vera-tv2-row" data-k="lf-type" data-act="type"><span>Type</span><b>${esc(TYPES[state.tab])}</b></button>
        <button class="vera-tv2-row" data-k="lf-show" data-act="show"><span>Show</span><b>${esc(state.show)}</b></button>
        <button class="vera-tv2-row" data-k="lf-sort" data-act="sort"><span>Order</span><b>${esc(state.sort)}</b></button>
        <div class="vera-tv2-btns">
          <button class="vera-tv2-btn" data-k="lf-reset" data-act="reset">Reset</button>
          <button class="vera-tv2-btn" data-k="lf-done" data-act="done">Done</button>
        </div>
      `;
      VERA_TV2.openModal({
        kind: "drawer",
        anchorEl,
        restoreSelector: '[data-k="l-flt"]',
        html: buildHtml(),
        onMount(sheet, entry) {
          sheet.addEventListener("click", (e) => {
            const btn = e.target.closest("button");
            if (!btn) return;
            const k = btn.dataset.k;
            if (btn.dataset.genre) {
              const g = btn.dataset.genre;
              const cur = state.genres[g] || 0;
              const next = cur === 0 ? 1 : cur === 1 ? -1 : 0;
              if (next === 0) delete state.genres[g];
              else state.genres[g] = next;
              entry.update(buildHtml(), `[data-k="${k}"]`);
              render();
              scrollGridTop();
              return;
            }
            const act = btn.dataset.act;
            if (act === "type") state.tab = (state.tab + 1) % TYPES.length;
            else if (act === "show") state.show = SHOWS[(SHOWS.indexOf(state.show) + 1) % SHOWS.length];
            else if (act === "sort") state.sort = SORTS[(SORTS.indexOf(state.sort) + 1) % SORTS.length];
            else if (act === "reset") {
              state.tab = 0;
              state.show = "All";
              state.sort = "Last watched";
              state.genres = {};
              state.myList = false;
            } else if (act === "done") {
              entry.close(true);
              return;
            }
            entry.update(buildHtml(), `[data-k="${k}"]`);
            render();
            scrollGridTop();
          });
        },
      });
    }

    function openItemHoldMenu(cardEl, item, releaseHold) {
      const openedViewerId = currentViewerId();
      const html = `
        <div class="vera-tv2-hold-head">
          ${item.poster ? `<img src="${esc(typeof VERA_TV2.capImg === "function" ? VERA_TV2.capImg(item.poster, "poster") : item.poster)}" alt="" loading="lazy" decoding="async">` : `<div class="ph"></div>`}
          <div>
            <h2>${esc(item.name)}</h2>
            <span>${esc(item.year ? `${item.year} · ` : "")}${item.type === "movie" ? "Film" : "Series"}</span>
          </div>
        </div>
        <button class="vera-tv2-row" data-act="watch"><span class="lf">${item.watched ? VERA_TV2.icons.eye : VERA_TV2.icons.check}<span>${item.watched ? "Mark as not watched" : "Mark as watched"}</span></span></button>
        <button class="vera-tv2-row" data-act="list"><span class="lf">${VERA_TV2.icons.trash}<span>Remove from My List</span></span></button>
        <button class="vera-tv2-row" data-act="details"><span class="lf">${VERA_TV2.icons.info}<span>Details</span></span></button>
      `;
      VERA_TV2.openModal({
        kind: "anchored",
        className: "vera-tv2-hold",
        anchorEl: cardEl,
        html,
        onClose: releaseHold,
        onMount(sheet, modal) {
          sheet.addEventListener("click", async (e) => {
            const btn = e.target.closest("[data-act]");
            if (!btn) return;
            const act = btn.dataset.act;
            modal.close(false);
            if (act === "details") {
              location.hash = `#/detail/${item.type}/${encodeURIComponent(item.id)}`;
            } else if (act === "watch") {
              const nextWatched = !item.watched;
              let res = null;
              try {
                if (typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.watched === "function") {
                  res = await veraSearch.watched({ id: item.id, type: item.type, name: item.name }, nextWatched, openedViewerId);
                }
              } catch (_) { /* ignore */ }
              if (currentViewerId() !== openedViewerId || !VERA_TV2.on() || !state.mounted) return;
              if (res && res.direct) {
                item.watched = nextWatched;
                if (item.watched) { item.inProgress = false; item.started = false; }
                VERA_TV2.toast(item.watched ? "Marked as watched" : "Marked as not watched");
              } else {
                VERA_TV2.toast(`Open ${item.name || "this title"} to mark it watched`);
              }
              render(cardEl.dataset.k);
            } else if (act === "list") {
              let res = null;
              try {
                if (typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.list === "function") {
                  res = await veraSearch.list({ id: item.id, type: item.type, name: item.name }, false, openedViewerId);
                }
              } catch (_) { /* ignore */ }
              if (currentViewerId() !== openedViewerId || !VERA_TV2.on() || !state.mounted) return;
              if (!res || res.ok !== false) {
                state.allItems = state.allItems.filter((x) => !(x.type === item.type && x.id === item.id));
                VERA_TV2.toast(`Removed ${item.name}`);
              } else {
                VERA_TV2.toast("Couldn't update My List");
              }
              render();
            }
          });
        },
      });
    }

    function focusTarget(el) {
      if (!el || typeof el.focus !== "function") return false;
      try { el.focus({ preventScroll: true }); } catch (_) { el.focus(); }
      return document.activeElement === el;
    }

    function libraryEntryTarget(activeKey = state.lastFocusKey) {
      if (!state.root) return null;
      return (activeKey && state.root.querySelector(`[data-k="${CSS.escape(activeKey)}"]`))
        || state.root.querySelector(".vera-tv2-gp")
        || state.root.querySelector('[data-row="lempty"]')
        || state.root.querySelector('[data-k="lt-0"]')
        || state.root.querySelector('[data-k="l-srch"]');
    }

    function focusHeaderTab() {
      const pick = typeof VERA_TV2.pickVisible === "function" ? VERA_TV2.pickVisible : (s) => document.querySelector(s);
      const tab = pick('#app nav[class*="vertical-nav-bar"] a[href="#/library"]')
        || pick('#app nav[class*="vertical-nav-bar"] a.selected');
      return focusTarget(tab);
    }

    function ensureRootBound() {
      const root = state.root;
      if (!root || root._veraLibBound) return;
      root._veraLibBound = true;
      const unbindHold = typeof VERA_TV2.holdDelegate === "function"
        ? VERA_TV2.holdDelegate(root, ".vera-tv2-gp", (card) => {
            const item = state.lastItems[Number(card.dataset.idx)];
            if (!item) return null;
            return {
              onHold: (el, release) => openItemHoldMenu(el, item, release),
              onClick: () => { location.hash = `#/detail/${item.type}/${encodeURIComponent(item.id)}`; },
            };
          })
        : () => {};
      const onFocusIn = (e) => {
        const t = e && e.target;
        if (!t || typeof t.closest !== "function") return;
        const card = t.closest(".vera-tv2-gp");
        if (card && root.contains(card)) {
          state.lastFocusKey = card.dataset.k;
          if (typeof card.scrollIntoView === "function") {
            card.scrollIntoView({ block: "nearest", behavior: VERA_TV2.isReducedMotion() ? "auto" : "smooth" });
          }
          return;
        }
        const ctrl = t.closest('[data-row="lbar"], [data-row="lchips"], [data-row="lempty"]');
        if (ctrl && root.contains(ctrl)) state.lastFocusKey = ctrl.dataset.k;
      };
      const onClick = (e) => {
        const t = e && e.target;
        if (!t || typeof t.closest !== "function") return;
        const card = t.closest(".vera-tv2-gp");
        if (card && root.contains(card)) {
          const item = state.lastItems[Number(card.dataset.idx)];
          if (!item) return;
          location.hash = `#/detail/${item.type}/${encodeURIComponent(item.id)}`;
          return;
        }
        const actEl = t.closest("[data-act]");
        if (!actEl || !root.contains(actEl)) return;
        const act = actEl.dataset.act;
        if (act === "ltab") {
          state.tab = Number(actEl.dataset.i) || 0;
          render();
          scrollGridTop();
        } else if (act === "libsearch") {
          openSearchKeyboard(actEl);
        } else if (act === "lfilters") {
          openFilterDrawer(actEl);
        } else if (act === "llogin") {
          location.hash = "#/intro?form=login";
        } else if (act === "lclear") {
          clearFilters();
        } else if (act === "lchipx") {
          removeChip(state.lastChips[Number(actEl.dataset.i)]);
        }
      };
      root.addEventListener("focusin", onFocusIn);
      root.addEventListener("click", onClick);
      root._veraLibUnbind = () => {
        unbindHold();
        root.removeEventListener("focusin", onFocusIn);
        root.removeEventListener("click", onClick);
        root._veraLibBound = false;
      };
    }

    // Signed out, Stremio's own page (hidden under this one) is only a picture and a Log in link
    function isSignedOut() {
      return !!document.querySelector('#app [class*="library-container"] [class*="placeholder"] a[href*="#/intro"]');
    }

    function render(restoreKey) {
      if (!state.mounted || !state.root) return;
      ensureRootBound();
      const activeKey = restoreKey || (document.activeElement && state.root.contains(document.activeElement) ? document.activeElement.dataset.k : null) || state.lastFocusKey;
      const items = filteredItems();
      const chips = buildChips();
      state.lastItems = items;
      state.lastChips = chips;
      const hasFilters = chips.length > 0 || !!state.q.trim();
      state.signedOut = isSignedOut();

      const gridHtml = items.length
        ? `<div class="vera-tv2-grid">${items.map((it, i) => `
            <div class="vera-tv2-gp" tabindex="0" data-k="lgp-${i}" data-idx="${i}" data-row="g${Math.floor(i / COLS)}">
              <div class="pt">
                ${it.poster ? `<img class="pp" src="${esc(typeof VERA_TV2.capImg === "function" ? VERA_TV2.capImg(it.poster, "poster") : it.poster)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">` : ""}<div class="art-name">${esc(it.name)}</div>
                ${it.rating ? `<span class="ib"><i>IMDb</i>${it.rating.toFixed(1)}</span>` : ""}
                ${it.watched ? `<span class="tk">${VERA_TV2.icons.check}</span>` : ""}
                ${it.inProgress && it.progress > 0 ? `<span class="pr"><i style="width:${Math.min(100, Math.round(it.progress * 100))}%"></i></span>` : ""}
              </div>
              <div class="ttl">${esc(it.name)}</div>
              <div class="yr">${esc(it.year)}</div>
            </div>
          `).join("")}</div>`
        : state.loading
          ? `<div class="vera-tv2-gridempty"><p>Loading your library…</p></div>`
          : hasFilters
            ? `<div class="vera-tv2-gridempty"><p>Nothing in your library matches</p><button class="vera-tv2-btn" data-row="lempty" data-k="l-clear" data-act="lclear">Clear filters</button></div>`
            : state.signedOut
              ? `<div class="vera-tv2-gridempty"><p>Log in to see your library</p><button class="vera-tv2-btn" data-row="lempty" data-k="l-login" data-act="llogin">Log in</button></div>`
              : `<div class="vera-tv2-gridempty"><p>Nothing in your library yet</p></div>`;

      if (typeof VERA_TV2.holdClearInside === "function") VERA_TV2.holdClearInside(state.root);
      // Notice: NO big "Library" h1 title — the highlighted header tab says where you are (HANDOFF.md §3.6)
      state.root.innerHTML = `
        <div class="vera-tv2-dh">
          <div class="bar">
            ${TYPES.map((t, i) => `<button class="vera-tv2-btab${i === state.tab ? " sel" : ""}" data-k="lt-${i}" data-act="ltab" data-i="${i}" data-row="lbar">${t}</button>`).join("")}
            <button class="vera-tv2-vbtn vera-tv2-vs2" data-k="l-srch" data-act="libsearch" data-row="lbar">${VERA_TV2.icons.search}<span class="libq">${esc(state.q || "Search your library")}</span></button>
            <div class="sp"></div>
            <button class="vera-tv2-vbtn" data-k="l-flt" data-act="lfilters" data-row="lbar">${VERA_TV2.icons.filter}Filter${chips.length ? `<span class="n">${chips.length}</span>` : ""}</button>
          </div>
          <div class="cline">
            <span>${items.length} ${items.length === 1 ? "title" : "titles"} · ${esc(state.sort)}</span>
            <div class="dchips">${chips.map((c, i) => `<button class="vera-tv2-vchip" data-k="lc-${i}" data-act="lchipx" data-i="${i}" data-row="lchips">${esc(c.label)}${VERA_TV2.icons.close}</button>`).join("")}</div>
          </div>
        </div>
        <div class="vera-tv2-lib-gridwrap">${gridHtml}</div>
      `;

      if (!VERA_TV2.hasModal()) {
        const target = (activeKey && state.root.querySelector(`[data-k="${CSS.escape(activeKey)}"]`))
          || state.root.querySelector(".vera-tv2-gp")
          || state.root.querySelector('[data-row="lempty"]')
          || state.root.querySelector('[data-k="l-srch"]');
        if (target && typeof target.focus === "function") {
          try { target.focus({ preventScroll: true }); } catch (_) { target.focus(); }
        }
      }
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
        if (!focusTarget(libraryEntryTarget())) return false;
        e.preventDefault();
        e.stopPropagation();
        return true;
      }
      if (!lost && (!cur || !state.root.contains(cur))) return false;

      if (isBack) {
        if (!focusHeaderTab()) return false;
        e.preventDefault();
        e.stopPropagation();
        return true;
      }
      if (lost) return false;

      const row = cur.dataset.row;
      const barBtns = [...state.root.querySelectorAll('[data-row="lbar"]')];
      const chipBtns = [...state.root.querySelectorAll('[data-row="lchips"]')];
      const cards = [...state.root.querySelectorAll(".vera-tv2-gp")];
      const barEntry = () => state.root.querySelector(".vera-tv2-btab.sel") || barBtns[0];

      if (row === "lbar") {
        const idx = barBtns.indexOf(cur);
        if (e.key === "ArrowLeft" && idx > 0) { e.preventDefault(); barBtns[idx - 1].focus(); return true; }
        if (e.key === "ArrowRight" && idx < barBtns.length - 1) { e.preventDefault(); barBtns[idx + 1].focus(); return true; }
        if (e.key === "ArrowUp") { e.preventDefault(); focusHeaderTab(); return true; }
        if (e.key === "ArrowDown") {
          e.preventDefault();
          const next = chipBtns[0] || cards[0] || state.root.querySelector('[data-row="lempty"]');
          if (next) next.focus();
          return true;
        }
      }

      if (row === "lchips") {
        const idx = chipBtns.indexOf(cur);
        if (e.key === "ArrowLeft" && idx > 0) { e.preventDefault(); chipBtns[idx - 1].focus(); return true; }
        if (e.key === "ArrowRight" && idx < chipBtns.length - 1) { e.preventDefault(); chipBtns[idx + 1].focus(); return true; }
        if (e.key === "ArrowUp") { e.preventDefault(); const b = barEntry(); if (b) b.focus(); return true; }
        if (e.key === "ArrowDown") {
          e.preventDefault();
          const next = cards[0] || state.root.querySelector('[data-row="lempty"]');
          if (next) next.focus();
          return true;
        }
      }

      if (row === "lempty" && e.key === "ArrowUp") {
        e.preventDefault();
        const next = chipBtns[0] || barEntry();
        if (next) next.focus();
        return true;
      }

      // Grid: Up from a lower row ALWAYS goes to the row above (i - 6), never skipping to bars (HANDOFF.md §3.6)
      if (cur.classList.contains("vera-tv2-gp")) {
        const i = cards.indexOf(cur);
        if (i < 0) return false;
        if (e.key === "ArrowRight") {
          e.preventDefault();
          if (i + 1 < cards.length) cards[i + 1].focus();
          return true;
        }
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          if (i > 0) cards[i - 1].focus();
          return true;
        }
        if (e.key === "ArrowDown") {
          e.preventDefault();
          if (Math.floor(i / COLS) < Math.floor((cards.length - 1) / COLS)) {
            cards[Math.min(i + COLS, cards.length - 1)].focus();
          }
          return true;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          if (i >= COLS) cards[i - COLS].focus();
          else {
            const next = chipBtns[0] || barEntry();
            if (next) next.focus();
          }
          return true;
        }
      }
      return false;
    }

    function mount() {
      if (state.mounted) return;
      state.mounted = true;
      state.root = document.createElement("div");
      state.root.className = "vera-tv2-lib vera-tv2-added";
      document.body.appendChild(state.root);
      document.documentElement.classList.add("vera-tv2-on-lib");
      ensureRootBound();
      if (typeof window !== "undefined" && typeof window.__veraOnCoreEvent === "function") {
        state.unsubCore = window.__veraOnCoreEvent((ev) => {
          if (!state.mounted || !state.waitingRetry || !ev) return;
          const inner = ev.name === "CoreEvent" && ev.args && ev.args.event ? ev.args.event : ev.name;
          const wake = inner === "LibraryItemsPushedToStorage"
            || inner === "LibraryItemsPulledFromAPI"
            || (ev.name === "NewState" && Array.isArray(ev.args) && ev.args.includes("library"));
          if (wake) {
            clearTimeout(state.retryTimer);
            state.retryTimer = null;
            state.waitingRetry = false;
            loadLibrary();
          }
        });
      }
      loadLibrary();
    }

    function unmount() {
      clearTimeout(state.retryTimer);
      state.retryTimer = null;
      state.waitingRetry = false;
      if (typeof state.unsubCore === "function") {
        try { state.unsubCore(); } catch (_) { /* ignore */ }
        state.unsubCore = null;
      }
      state.reqSeq += 1;
      state.loading = false;
      state.mounted = false;
      document.documentElement.classList.remove("vera-tv2-on-lib");
      if (state.root) {
        if (typeof state.root._veraLibUnbind === "function") state.root._veraLibUnbind();
        state.root.remove();
        state.root = null;
      }
    }

    function ensure() {
      if (!VERA_TV2.on() || currentRoute() !== "library") {
        if (state.mounted) unmount();
        return;
      }
      if (!state.mounted) {
        mount();
      } else if (state.viewerId !== currentViewerId() || state.viewerSig !== currentViewerSig()) {
        resetViewerState(currentViewerId(), currentViewerSig());
        loadLibrary();
      } else if (!state.loading && !state.lastItems.length && state.signedOut !== isSignedOut()) {
        render();
      }
    }

    function teardown() {
      unmount();
      state.viewerId = null;
      state.viewerSig = null;
      state.allItems = [];
      state.q = "";
      state.tab = 0;
      state.show = "All";
      state.sort = "Last watched";
      state.genres = {};
      state.myList = false;
    }

    VERA_TV2.register("library", {
      ensure,
      teardown,
      onHash: ensure,
      onKeyDown,
      reload: loadLibrary,
      state,
      _test: { filteredItems, buildChips, removeChip, clearFilters, normalizeLibItem, render, loadLibrary },
    });
  })();
}
