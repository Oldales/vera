// Vera TV2 Browse — 1s dwell details card, Hold-OK item menu, sub-picker, and right Filter drawer.
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
(function () {
  "use strict";
  if (typeof VERA_TV2 === "undefined" || !VERA_TV2) return;
  const parts = (VERA_TV2._parts = VERA_TV2._parts || {});

  parts.createBrowseOverlays = function createBrowseOverlays(ctx) {
    const {
      state, esc, currentViewerId, availableTabs,
      TYPES, SORTS, YEAR_RANGES, RATINGS,
      sortLabel, yearsLabel, resetToBase, reload, render,
    } = ctx;

    function hideDwell() {
      clearTimeout(state.dwellTimer);
      state.dwellTimer = null;
      state.dwellItem = null;
      if (state.dwellEl) state.dwellEl.classList.remove("show");
    }

    function showDwell(cardEl, item) {
      if (!state.root || !state.dwellEl || !cardEl || !item || VERA_TV2.hasModal()) return;
      state.dwellItem = item;
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 720;
      const dw = 360;
      const r = cardEl.getBoundingClientRect();
      const toRight = r.right + 12 + dw <= vw - 16;
      const bg = typeof VERA_TV2.capImg === "function" ? VERA_TV2.capImg(item.background || item.poster, "card") : (item.background || item.poster);
      state.dwellEl.innerHTML = `
        <div class="art">
          ${bg ? `<img class="bgi" src="${esc(bg)}" alt="" decoding="async">` : ""}
          <div class="fade"></div>
          <div class="logo">${item.logo ? `<img src="${esc(item.logo)}" alt="${esc(item.name)}" decoding="async">` : `<span>${esc(item.name)}</span>`}</div>
        </div>
        <div class="in">
          <div class="ym">
            ${item.year ? `<span>${esc(item.year)}</span>` : ""}
            ${item.runtime ? `<span>${esc(item.runtime)}</span>` : ""}
            ${item.rating ? `<span><i>IMDb</i> ${esc(item.rating)}</span>` : ""}
            ${item.rt ? `<span>RT ${esc(item.rt)}%</span>` : ""}
          </div>
          ${item.description ? `<p>${esc(item.description)}</p>` : ""}
          ${item.genres && item.genres.length ? `<div class="gn">${esc(item.genres.slice(0, 3).join(" · "))}</div>` : ""}
          <div class="hint"><span><kbd>OK</kbd>Open</span><span><kbd>Hold OK</kbd>Options</span></div>
        </div>`;
      const h = state.dwellEl.offsetHeight || 340;
      const y = Math.max(74, Math.min(r.top - 4, vh - 16 - h));
      const x = toRight ? r.right + 12 : Math.max(16, r.left - 12 - dw);
      state.dwellEl.style.left = `${Math.round(x)}px`;
      state.dwellEl.style.top = `${Math.round(y)}px`;
      state.dwellEl.style.transformOrigin = `${toRight ? 0 : dw}px ${Math.round(Math.min(h, Math.max(0, r.top + 130 - y)))}px`;
      state.dwellEl.classList.add("show");

      if (typeof getInfo === "function" && !item._enriched && (!item.background || !item.logo || !item.description || !item.runtime)) {
        item._enriched = true;
        const seq = state.reqSeq;
        Promise.resolve(getInfo(item.type, item.id)).then((info) => {
          if (!info || typeof info !== "object") return;
          if (seq !== state.reqSeq || !VERA_TV2.on() || !state.mounted || VERA_TV2.hasModal()) return;
          let changed = false;
          if (!item.background && info.background) { item.background = info.background; changed = true; }
          if (!item.logo && info.logo) { item.logo = info.logo; changed = true; }
          const desc = String(info.description || info.overview || "");
          if (!item.description && desc) { item.description = desc; changed = true; }
          if (!item.runtime && info.runtime) { item.runtime = String(info.runtime); changed = true; }
          if (!item.rating && info.imdbRating) {
            const rNum = Number(info.imdbRating);
            if (Number.isFinite(rNum) && rNum > 0) { item.rating = rNum.toFixed(1); changed = true; }
          }
          if ((!item.genres || !item.genres.length) && Array.isArray(info.genres) && info.genres.length) {
            item.genres = info.genres;
            changed = true;
          }
          if (changed && state.dwellItem === item && document.activeElement === cardEl && state.dwellEl && state.dwellEl.classList.contains("show")) {
            showDwell(cardEl, item);
          }
        }).catch(() => {});
      }
    }

    function scheduleDwell(cardEl, item) {
      hideDwell();
      if (!cardEl || !item) return;
      state.dwellTimer = setTimeout(() => {
        if (document.activeElement === cardEl && state.mounted && !VERA_TV2.hasModal()) {
          showDwell(cardEl, item);
        }
      }, 1000);
    }

    function openItemHoldMenu(cardEl, item, releaseHold) {
      hideDwell();
      const openedViewerId = currentViewerId();
      const getViewerSig = () => (VERA_TV2 && typeof VERA_TV2.viewerSig === "function" ? VERA_TV2.viewerSig() : currentViewerId());
      const openedViewerSig = getViewerSig();
      const inList = !!item.inList;
      const watched = !!item.watched;
      const html = `
        <div class="vera-tv2-hold-head">
          ${item.poster ? `<img src="${esc(typeof VERA_TV2.capImg === "function" ? VERA_TV2.capImg(item.poster, "poster") : item.poster)}" alt="" loading="lazy" decoding="async">` : `<div class="ph"></div>`}
          <div>
            <h2>${esc(item.name)}</h2>
            <span>${esc(item.year ? `${item.year} · ` : "")}${item.type === "movie" ? "Film" : "Series"}</span>
          </div>
        </div>
        <button class="vera-tv2-row" data-act="watch"><span class="lf">${watched ? VERA_TV2.icons.eye : VERA_TV2.icons.check}<span>${watched ? "Mark as not watched" : "Mark as watched"}</span></span></button>
        <button class="vera-tv2-row" data-act="list"><span class="lf">${VERA_TV2.icons.plus}<span>${inList ? "Remove from My List" : "Add to My List"}</span></span></button>
        <button class="vera-tv2-row" data-act="hide"><span class="lf">${VERA_TV2.icons.close}<span>Not interested<small>Hides this title for this profile</small></span></span></button>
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
              } catch (_) {}
              if (currentViewerId() !== openedViewerId || getViewerSig() !== openedViewerSig || !VERA_TV2.on() || !state.mounted) return;
              if (res && res.direct) {
                item.watched = nextWatched;
                VERA_TV2.toast(item.watched ? "Marked as watched" : "Marked as not watched");
                if (state.filters.hideWatched && item.watched) {
                  state.items = state.items.filter((x) => !(x.type === item.type && x.id === item.id));
                }
              } else {
                VERA_TV2.toast(`Open ${item.name || "this title"} to mark it watched`);
              }
              render(cardEl.dataset.k);
            } else if (act === "list") {
              const nextInList = !item.inList;
              let res = null;
              try {
                if (typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.list === "function") {
                  res = await veraSearch.list({ id: item.id, type: item.type, name: item.name, poster: item.poster || null, posterShape: "poster" }, nextInList, openedViewerId);
                }
              } catch (_) {}
              if (currentViewerId() !== openedViewerId || getViewerSig() !== openedViewerSig || !VERA_TV2.on() || !state.mounted) return;
              if (!res || res.ok !== false) {
                item.inList = nextInList;
                VERA_TV2.toast(item.inList ? "Added to My List" : "Removed from My List");
              } else {
                VERA_TV2.toast("Couldn't update My List");
              }
              render(cardEl.dataset.k);
            } else if (act === "hide") {
              if (currentViewerId() !== openedViewerId || getViewerSig() !== openedViewerSig) return;
              const idx = state.items.findIndex((x) => x.type === item.type && x.id === item.id);
              state.items = state.items.filter((x) => !(x.type === item.type && x.id === item.id));
              try {
                if (typeof restrict !== "undefined" && restrict && typeof restrict.toggleHidden === "function") {
                  if (!(typeof restrict.isHidden === "function" && restrict.isHidden(item.type, item.id))) {
                    restrict.toggleHidden({ type: item.type, id: item.id, name: item.name, poster: item.poster || "" });
                  }
                }
              } catch (_) {}
              VERA_TV2.toast(`Hidden ${item.name}`);
              render(state.items.length ? `gp-${Math.min(idx, state.items.length - 1)}` : "b-flt");
            }
          });
        },
      });
    }

    function openSubPicker(title, options, _currentVal, anchorEl, onPick) {
      const html = `<h2>${esc(title)}</h2>` + options.map((opt, i) => `
        <button class="vera-tv2-row" data-idx="${i}">
          <span>${esc(opt.label)}</span>
          <b>${opt.active ? "✓" : ""}</b>
        </button>
      `).join("");
      VERA_TV2.openModal({
        kind: "anchored",
        anchorEl,
        html,
        onMount(sheet, modal) {
          sheet.addEventListener("click", (e) => {
            const btn = e.target.closest("[data-idx]");
            if (!btn) return;
            const opt = options[Number(btn.dataset.idx)];
            modal.close(true);
            if (opt) onPick(opt);
          });
        },
      });
    }

    function openFilterDrawer(anchorEl) {
      hideDwell();
      const buildHtml = () => {
        const f = state.filters;
        const genreRows = state.genreList.map((g, i) => {
          const val = f.genres[g] || 0;
          const label = val > 0 ? "In" : val < 0 ? "Out" : "Either";
          return `<button class="vera-tv2-row" data-k="fg-${i}" data-genre="${esc(g)}"><span>${esc(g)}</span><b>${label}</b></button>`;
        }).join("");
        return `
          <h2>Filter</h2>
          <div class="vera-tv2-grp">GENRES · OK: in, out, either</div>
          ${genreRows}
          <div class="vera-tv2-grp">MORE</div>
          ${availableTabs().length > 1 ? `<button class="vera-tv2-row" data-k="f-type" data-act="type"><span>Type</span><b>${esc(TYPES[state.tab])}</b></button>` : ""}
          <button class="vera-tv2-row" data-k="f-sort" data-act="sort"><span>Order</span><b>${esc(sortLabel(state.sort))}</b></button>
          <button class="vera-tv2-row" data-k="f-years" data-act="years"><span>Years</span><b>${esc(yearsLabel(f))}</b></button>
          <button class="vera-tv2-row" data-k="f-rating" data-act="rating"><span>Minimum rating</span><b>${f.rating ? `${f.rating}+` : "Any"}</b></button>
          <button class="vera-tv2-row" data-k="f-watched" data-act="watched"><span>Hide watched</span><b>${f.hideWatched ? "On" : "Off"}</b></button>
          <div class="vera-tv2-btns">
            <button class="vera-tv2-btn" data-k="f-reset" data-act="reset">Reset</button>
            <button class="vera-tv2-btn" data-k="f-done" data-act="done">Done</button>
          </div>
        `;
      };

      return VERA_TV2.openModal({
        kind: "drawer",
        anchorEl,
        restoreSelector: '[data-k="b-flt"]',
        html: buildHtml(),
        onMount(sheet, entry) {
          sheet.addEventListener("click", (e) => {
            const btn = e.target.closest("button");
            if (!btn) return;
            const k = btn.dataset.k;
            if (btn.dataset.genre) {
              const g = btn.dataset.genre;
              const cur = state.filters.genres[g] || 0;
              const next = cur === 0 ? 1 : cur === 1 ? -1 : 0;
              if (next === 0) delete state.filters.genres[g];
              else state.filters.genres[g] = next;
              entry.update(buildHtml(), `[data-k="${k}"]`);
              reload(true);
              return;
            }
            const act = btn.dataset.act;
            if (act === "type") {
              const tabs = availableTabs();
              state.tab = tabs[(tabs.indexOf(state.tab) + 1) % tabs.length];
              entry.update(buildHtml(), `[data-k="${k}"]`);
              reload(true);
            } else if (act === "sort") {
              const idx = SORTS.findIndex((s) => s.id === state.sort);
              state.sort = SORTS[(idx + 1) % SORTS.length].id;
              state.rankForYou = false;
              entry.update(buildHtml(), `[data-k="${k}"]`);
              reload(true);
            } else if (act === "years") {
              const curLabel = yearsLabel(state.filters);
              openSubPicker("Years", YEAR_RANGES.map((r) => ({ ...r, active: r.label === curLabel })), curLabel, btn, (picked) => {
                state.filters.from = picked.from;
                state.filters.to = picked.to;
                state.filters.decades = [...picked.decades];
                entry.update(buildHtml(), `[data-k="${k}"]`);
                reload(true);
              });
            } else if (act === "rating") {
              openSubPicker("Minimum rating", RATINGS.map((r) => ({ ...r, active: r.value === state.filters.rating })), state.filters.rating, btn, (picked) => {
                state.filters.rating = picked.value;
                entry.update(buildHtml(), `[data-k="${k}"]`);
                reload(true);
              });
            } else if (act === "watched") {
              state.filters.hideWatched = !state.filters.hideWatched;
              entry.update(buildHtml(), `[data-k="${k}"]`);
              reload(true);
            } else if (act === "reset") {
              resetToBase();
              entry.update(buildHtml(), `[data-k="${k}"]`);
            } else if (act === "done") {
              entry.close(true);
            }
          });
        },
      });
    }

    return { hideDwell, showDwell, scheduleDwell, openItemHoldMenu, openFilterDrawer };
  };
})();
}
