// Desktop Moods row (Home), Discover quick-browse bar, and Vera Catalog Browse overlay (REV 180).
function createDesktopCatalog(assets) {
    const MAX_EMPTY_PAGE_HOPS = 3;
    const HOST_STYLE_ID = "vera-desktop-catalog-host-style";
    const HOST_CSS = `
.dxe-moods{padding:0 var(--dx-gutter,clamp(1.25rem,4vw,4.5rem));margin:1.35rem 0 1.75rem}
.dxe-moods-head{display:flex;align-items:center;justify-content:space-between;gap:1rem;margin-bottom:.75rem}
.dxe-moods-head h2{margin:0;font-size:1.25rem;font-weight:700;letter-spacing:-.015em;color:var(--dx-text,#f4f4f5)}
.dxe-moods-browse{display:inline-flex;align-items:center;gap:.4rem;height:2rem;padding:0 .8rem;border-radius:999px;border:1px solid var(--dx-line-strong,rgba(255,255,255,.16));background:var(--dx-surface,#18181d);color:var(--dx-text-2,#c4c4cc);font:600 .84rem/1 Inter,"Segoe UI",Arial,sans-serif;cursor:pointer;transition:background-color .14s,color .14s,border-color .14s}
.dxe-moods-browse:hover,.dxe-moods-browse:focus-visible{color:var(--dx-text,#f4f4f5);background:var(--dx-surface-2,#212128);border-color:rgba(255,255,255,.32);outline:none}
.dxe-moods-track{display:flex;align-items:center;gap:.55rem;overflow-x:auto;padding-bottom:.25rem;scrollbar-width:none}
.dxe-moods-track::-webkit-scrollbar{display:none}
.dxe-mood-pill{flex:none;display:inline-flex;align-items:center;gap:.5rem;height:2.25rem;padding:0 .9rem;border-radius:999px;border:1px solid var(--dx-line,rgba(255,255,255,.08));background:var(--dx-surface,#18181d);color:var(--dx-text,#f4f4f5);font:600 .88rem/1 Inter,"Segoe UI",Arial,sans-serif;cursor:pointer;transition:background-color .14s,border-color .14s,transform .12s}
.dxe-mood-pill:hover,.dxe-mood-pill:focus-visible{background:var(--dx-surface-2,#212128);border-color:rgba(255,255,255,.28);outline:none}
.dxe-mood-pill:active{transform:scale(.97)}
.dxe-mood-dot{width:.52rem;height:.52rem;border-radius:50%;flex:none}
.dxe-discover-bar{flex:none;display:flex;align-items:center;gap:.5rem;flex-wrap:wrap;padding:0 .35rem .75rem;margin-bottom:.15rem}
.dxe-discover-label{font-size:.82rem;font-weight:600;color:var(--dx-text-3,#8a8a96);margin-right:.25rem}
.dxe-discover-pill{display:inline-flex;align-items:center;gap:.4rem;height:2.05rem;padding:0 .85rem;border-radius:999px;border:1px solid var(--dx-line-strong,rgba(255,255,255,.16));background:var(--dx-surface,#18181d);color:var(--dx-text-2,#c4c4cc);font:600 .85rem/1 Inter,"Segoe UI",Arial,sans-serif;cursor:pointer;transition:background-color .14s,color .14s,border-color .14s}
.dxe-discover-pill:hover,.dxe-discover-pill:focus-visible{color:var(--dx-text,#f4f4f5);background:var(--dx-surface-2,#212128);border-color:rgba(255,255,255,.35);outline:none}
@media (prefers-reduced-motion:reduce){.dxe-mood-pill,.dxe-moods-browse,.dxe-discover-pill{transition:none}.dxe-mood-pill:active{transform:none}}
`;
    const PRESETS = [
        { id: "rated", label: "Highest Rated", line: "Top-rated films and series across Vera's catalog", sort: "rated" },
        { id: "gems", label: "Hidden Gems", line: "Well-rated films and series fewer people have seen", sort: "rated", gems: true },
        { id: "newest", label: "New Releases", line: "Fresh releases on streaming, disc and TV", sort: "newest", fresh: true },
        { id: "popular", label: "Popular", line: "Popular films and series right now", sort: "popular" },
        { id: "mood", label: "Moods", line: "Pick how you feel" },
    ];
    const TYPE_TABS = [
        { id: "all", label: "All" },
        { id: "movie", label: "Movies" },
        { id: "series", label: "Series" },
    ];
    const ICONS = {
        back: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5m7-7-7 7 7 7"/></svg>',
        close: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 6l12 12M6 18 18 6"/></svg>',
        check: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L19 7"/></svg>',
    };

    const escapeHtml = (s) => (typeof esc === "function" ? esc(s) : String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])));
    const safeUrl = (u) => (typeof u === "string" && /^https?:\/\//i.test(u) ? u : "");
    const formatRating = (it) => {
        const raw = it && (it.rating != null && it.rating !== "" ? it.rating : it.imdbRating);
        const n = Number(raw);
        return Number.isFinite(n) && n > 0 ? n.toFixed(1) : "";
    };
    const hasTopModal = () => !!document.querySelector(".dxe-modal, .dxe-who, .dxe-kids-block, .dxe-theatre, .vera-cover, .dxp-panel.is-open");

    let hostStyleEl = null;
    let moodsRowEl = null;
    let discoverBarEl = null;
    let overlayHost = null;
    let overlayRoot = null;
    let overlayAbort = null;
    let returnFocusEl = null;
    let inertEl = null;
    let prevInert = false;
    let reqSeq = 0;
    let state = null;

    function isKidsNow() {
        try {
            if (typeof viewers !== "undefined" && viewers && typeof viewers.current === "function" && viewers.current()?.kids) return true;
            if (typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" && restrict.kidsAge()) return true;
        } catch (_) { /* ignore */ }
        return false;
    }

    function viewerSig() {
        try {
            const cur = typeof viewers !== "undefined" && viewers && typeof viewers.current === "function" ? viewers.current() : null;
            return `${cur?.id || ""}|${cur?.stremioId || ""}|${isKidsNow() ? 1 : 0}`;
        } catch (_) {
            return "||0";
        }
    }

    function visibleMoods() {
        const kids = isKidsNow();
        const st = typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.moodsState === "function"
            ? (veraSearch.moodsState() || {})
            : {};
        const favList = Array.isArray(st.favorites) ? st.favorites : [];
        const favRank = new Map(favList.map((id, i) => [id, i]));
        const rawBuiltins = Array.isArray(st.builtins) && st.builtins.length
            ? st.builtins
            : (typeof veraMood !== "undefined" && veraMood && Array.isArray(veraMood.BUILTIN_MOODS) ? veraMood.BUILTIN_MOODS : []);
        const builtins = rawBuiltins
            .filter((m) => m && m.id && m.name && (kids ? m.kidsSafe : !m.kidsOnly))
            .map((m) => ({
                ...m,
                light: m.light || m.color || "#9ad5ca",
                line: m.line || m.name,
                custom: false,
                favorited: favRank.has(m.id),
            }));
        const custom = (Array.isArray(st.custom) ? st.custom : [])
            .filter((m) => m && m.id && m.name && (!kids || m.kidsSafe))
            .map((m) => ({
                ...m,
                light: m.light || m.color || "#9ad5ca",
                line: m.line || m.name,
                custom: true,
                favorited: favRank.has(m.id),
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

    function describeState() {
        if (isKidsNow() || typeof veraSearch === "undefined" || !veraSearch || typeof veraSearch.setMoodSearchConsent !== "function") return null;
        const d = typeof veraSearch.moodsState === "function" ? (veraSearch.moodsState() || {}).descriptionSearch : null;
        return d && d.available ? d : null;
    }

    function adultState() {
        if (isKidsNow() || typeof veraSearch === "undefined" || !veraSearch || typeof veraSearch.setAdultContent !== "function") return null;
        const a = typeof veraSearch.moodsState === "function" ? (veraSearch.moodsState() || {}).adultContent : null;
        return a && a.available ? a : null;
    }

    function availableTypesFor(mode, moodObj) {
        if (mode !== "mood" || !moodObj) return ["all", "movie", "series"];
        if (typeof veraMood !== "undefined" && veraMood && typeof veraMood.moodTypes === "function") {
            const types = veraMood.moodTypes(moodObj, isKidsNow());
            if (Array.isArray(types) && types.length) return types;
        }
        return ["all", "movie", "series"];
    }

    function ensureHostStyle() {
        if (hostStyleEl && hostStyleEl.isConnected) return;
        hostStyleEl = document.getElementById(HOST_STYLE_ID) || document.createElement("style");
        hostStyleEl.id = HOST_STYLE_ID;
        hostStyleEl.textContent = HOST_CSS;
        (document.head || document.documentElement).appendChild(hostStyleEl);
    }

    function removeMoodsRow() {
        if (moodsRowEl) { moodsRowEl.remove(); moodsRowEl = null; }
    }

    function removeDiscoverBar() {
        if (discoverBarEl) { discoverBarEl.remove(); discoverBarEl = null; }
    }

    function ensureMoodsRow() {
        const content = document.querySelector('[class*="board-content-"]:not([class*="board-content-container"])');
        const hideMoods = typeof settings !== "undefined" && settings && (settings.moodsRow === false || settings.veraMoodsRow === false);
        const off = hideMoods || (typeof lite !== "undefined" && lite && lite.on);
        if (off || !content) { removeMoodsRow(); return; }
        const moods = visibleMoods();
        if (!moods.length) { removeMoodsRow(); return; }
        ensureHostStyle();
        const sig = viewerSig() + "|" + moods.map((m) => `${m.id}:${m.name}:${m.light}:${m.favorited ? 1 : 0}`).join(",");
        if (!moodsRowEl || !moodsRowEl.isConnected || moodsRowEl.parentElement !== content) {
            removeMoodsRow();
            moodsRowEl = document.createElement("section");
            moodsRowEl.className = "dxe-moods";
            moodsRowEl.setAttribute("aria-label", "Moods");
            moodsRowEl.addEventListener("click", (e) => {
                const pill = e.target && e.target.closest ? e.target.closest("[data-mood-id]") : null;
                if (pill) {
                    const id = pill.getAttribute("data-mood-id");
                    const chosen = visibleMoods().find((m) => m.id === id);
                    if (chosen) openOverlay({ mode: "mood", moodId: chosen.id, trigger: pill });
                    return;
                }
                const browseBtn = e.target && e.target.closest ? e.target.closest('[data-act="browse-rated"]') : null;
                if (browseBtn) openOverlay({ mode: "rated", trigger: browseBtn });
            });
        }
        if (moodsRowEl.dataset.veraMoodSig !== sig) {
            moodsRowEl.dataset.veraMoodSig = sig;
            moodsRowEl.innerHTML =
                `<div class="dxe-moods-head"><h2>Moods</h2><button type="button" class="dxe-moods-browse" data-act="browse-rated">Browse · Highest Rated →</button></div>`
                + `<div class="dxe-moods-track">${moods.map((m) =>
                    `<button type="button" class="dxe-mood-pill" data-mood-id="${escapeHtml(m.id)}">`
                    + `<span class="dxe-mood-dot" style="background:${/^#[0-9a-f]{3,8}$/i.test(String(m.light || "").trim()) ? escapeHtml(String(m.light).trim()) : "#9ad5ca"}" aria-hidden="true"></span>`
                    + `<span>${escapeHtml(m.name)}</span></button>`
                ).join("")}</div>`;
        }
        const forYouEls = content.querySelectorAll(":scope > .dxe-foryou");
        const myListEls = content.querySelectorAll(":scope > .dxe-mylist");
        const anchor = (forYouEls.length ? forYouEls[forYouEls.length - 1] : null)
            || (myListEls.length ? myListEls[myListEls.length - 1] : null)
            || content.querySelector(':scope > [class*="continue-watching-row"]')
            || content.querySelector(":scope > .dxe-airing")
            || content.querySelector(":scope > .dx-hero");
        if (anchor ? anchor.nextElementSibling !== moodsRowEl : content.firstElementChild !== moodsRowEl) {
            if (anchor) anchor.after(moodsRowEl);
            else content.prepend(moodsRowEl);
        }
    }

    function ensureDiscoverBar() {
        const container = document.querySelector('#app [class*="discover-content"] [class*="catalog-container"]');
        const off = typeof lite !== "undefined" && lite && lite.on;
        if (off || !container) { removeDiscoverBar(); return; }
        ensureHostStyle();
        if (!discoverBarEl || !discoverBarEl.isConnected || discoverBarEl.parentElement !== container) {
            removeDiscoverBar();
            discoverBarEl = document.createElement("div");
            discoverBarEl.className = "dxe-discover-bar";
            discoverBarEl.setAttribute("role", "region");
            discoverBarEl.setAttribute("aria-label", "Vera Browse");
            discoverBarEl.innerHTML =
                `<span class="dxe-discover-label">Vera Catalog:</span>`
                + `<button type="button" class="dxe-discover-pill" data-open-mode="rated">Highest Rated</button>`
                + `<button type="button" class="dxe-discover-pill" data-open-mode="gems">Hidden Gems</button>`
                + `<button type="button" class="dxe-discover-pill" data-open-mode="newest">New Releases</button>`
                + `<button type="button" class="dxe-discover-pill" data-open-mode="mood">Moods</button>`;
            discoverBarEl.addEventListener("click", (e) => {
                const btn = e.target && e.target.closest ? e.target.closest("[data-open-mode]") : null;
                if (!btn) return;
                openOverlay({ mode: btn.getAttribute("data-open-mode") || "rated", trigger: btn });
            });
            container.prepend(discoverBarEl);
        }
    }

    function buildFilter(st) {
        const kids = isKidsNow();
        if (st.mode === "mood") {
            const moodObj = visibleMoods().find((m) => m.id === st.moodId) || visibleMoods()[0] || null;
            if (!moodObj) return { type: st.type, sort: "popular", hideWatched: st.hideWatched };
            const base = typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.moodToFilter === "function"
                ? veraSearch.moodToFilter(moodObj, st.type, null, false, kids)
                : { type: st.type, sort: "popular", mood: { id: moodObj.id, name: moodObj.name } };
            return { ...base, hideWatched: st.hideWatched };
        }
        const preset = PRESETS.find((p) => p.id === st.mode) || PRESETS[0];
        return {
            type: st.type,
            sort: preset.sort || "rated",
            ...(preset.gems ? { gems: true } : {}),
            ...(preset.fresh ? { fresh: true } : {}),
            hideWatched: st.hideWatched,
        };
    }

    function activeFocusKey() {
        const el = overlayRoot && overlayRoot.activeElement;
        return el && typeof el.getAttribute === "function" ? el.getAttribute("data-k") : null;
    }

    async function fetchPage(resetPage = true, requestedPage = null, { revealMood = false } = {}) {
        if (!state || !overlayRoot) return;
        const seq = ++reqSeq;
        const startSig = viewerSig();
        const startFocusKey = activeFocusKey();
        const prevCount = resetPage ? 0 : state.items.length;
        const targetPage = resetPage ? 1 : (requestedPage || state.page + 1);
        if (resetPage) {
            state.page = 1;
            state.items = [];
            state.total = null;
            state.hasMore = false;
            state.error = "";
            state.needsTmdb = false;
            state.installed = false;
            state.retryPage = 0;
        }
        state.loading = true;
        renderOverlay(startFocusKey, { revealMood });
        const loadingFocusKey = activeFocusKey();
        const finishFocus = (handoffKey) => (activeFocusKey() === loadingFocusKey ? handoffKey : null);
        const failFocus = () => finishFocus(startFocusKey === "more" || startFocusKey === "retry" ? "retry" : startFocusKey);

        const raw = buildFilter(state);
        let curPage = targetPage;
        try {
            if (typeof veraSearch === "undefined" || !veraSearch || typeof veraSearch.browse !== "function") {
                throw new Error("Vera catalog search is unavailable.");
            }
            let res = await veraSearch.browse(raw, curPage);
            if (seq !== reqSeq || !state || viewerSig() !== startSig) return;

            let hops = 0;
            while (res && !res.failed && !res.needsTmdb && Array.isArray(res.items) && res.items.length === 0 && res.more && hops < MAX_EMPTY_PAGE_HOPS) {
                hops += 1;
                curPage += 1;
                res = await veraSearch.browse(raw, curPage);
                if (seq !== reqSeq || !state || viewerSig() !== startSig) return;
            }

            state.loading = false;
            if (res && res.needsTmdb) {
                state.needsTmdb = true;
                state.error = String(res.failed || "Add a TMDB key in Vera's settings to see these titles.");
                state.hasMore = false;
                state.retryPage = 0;
                renderOverlay(finishFocus(startFocusKey));
                return;
            }
            if (res && res.failed) {
                state.error = String(res.failed);
                state.retryPage = curPage;
                state.hasMore = false;
                renderOverlay(failFocus());
                return;
            }
            const incoming = Array.isArray(res?.items) ? res.items : [];
            const seen = new Set(state.items.map((it) => `${it.type}:${it.id}`));
            const merged = resetPage ? [] : state.items.slice();
            for (const it of incoming) {
                if (!it || !it.id) continue;
                const key = `${it.type || "movie"}:${it.id}`;
                if (seen.has(key)) continue;
                seen.add(key);
                merged.push(it);
            }
            state.items = merged;
            state.page = curPage;
            state.hasMore = !!res?.more;
            state.installed = !!res?.installed;
            state.total = res?.total != null && Number.isFinite(Number(res.total)) ? Number(res.total) : null;
            state.error = "";
            state.retryPage = 0;
            const nextFocus = (startFocusKey === "more" || startFocusKey === "retry")
                ? (merged.length > prevCount ? `open:${prevCount}` : (state.hasMore ? "more" : "heading"))
                : startFocusKey === "show-watched"
                    ? (merged.length > 0 ? "open:0" : "watched")
                    : startFocusKey;
            renderOverlay(finishFocus(nextFocus));
        } catch (err) {
            if (seq !== reqSeq || !state || viewerSig() !== startSig) return;
            state.loading = false;
            state.hasMore = false;
            if (String(err && err.message || "").includes("Browse superseded")) {
                state.error = "Browse was interrupted. Try again.";
                state.retryPage = curPage;
                renderOverlay(failFocus());
                return;
            }
            state.error = String((err && err.message) || "Couldn't load titles. Try again.");
            state.retryPage = curPage;
            renderOverlay(failFocus());
        }
    }

    function renderOverlay(preferredFocusKey = null, { revealMood = false } = {}) {
        if (!overlayRoot || !state) return;
        const focusedKey = preferredFocusKey || activeFocusKey();
        const prevMoodScroll = overlayRoot.querySelector(".vc-moods")?.scrollLeft || 0;
        const moods = visibleMoods();
        const activeMood = state.mode === "mood" ? (moods.find((m) => m.id === state.moodId) || moods[0] || null) : null;
        if (state.mode === "mood" && activeMood && state.moodId !== activeMood.id) state.moodId = activeMood.id;
        const allowedTypes = availableTypesFor(state.mode, activeMood);
        if (!allowedTypes.includes(state.type)) state.type = allowedTypes[0] || "all";

        const preset = PRESETS.find((p) => p.id === state.mode) || PRESETS[0];
        const heading = state.mode === "mood" && activeMood ? activeMood.name : preset.label;
        const hasTmdbKey = typeof apiKey === "function" ? !!apiKey("tmdbKey") : false;
        const subtitle = state.installed
            ? (hasTmdbKey
                ? "From your installed addons — TMDB is temporarily unavailable"
                : "From your installed addons — add a TMDB key in Vera settings for Vera's catalog")
            : (state.mode === "mood" && activeMood ? activeMood.line : preset.line);
        const countText = state.items.length
            ? `${state.total != null && state.total > state.items.length ? `${state.items.length} of ${state.total}` : state.items.length} titles`
            : "";

        const topEl = overlayRoot.querySelector(".vc-top");
        const bodyEl = overlayRoot.querySelector(".vc-body");
        if (!topEl || !bodyEl) return;
        const desc = state.mode === "mood" && activeMood && activeMood.custom && !activeMood.kidsSafe && !!(activeMood.line && String(activeMood.line).trim()) ? describeState() : null;
        const describeOn = !!(desc && desc.on);
        const adult = adultState();
        const adultOn = !!(adult && adult.on);

        topEl.innerHTML =
            `<div class="vc-bar">`
            + `<button type="button" class="vc-back" data-k="back" data-act="close" aria-label="Back">${ICONS.back}</button>`
            + `<div class="vc-modes" role="tablist" aria-label="Browse views">${PRESETS.map((p) =>
                `<button type="button" role="tab" class="vc-mode" data-k="mode:${p.id}" data-act="mode" data-mode="${p.id}" aria-selected="${state.mode === p.id}">${escapeHtml(p.label)}</button>`
            ).join("")}</div>`
            + `<div class="vc-right">`
            + (allowedTypes.length > 1
                ? `<div class="vc-types" role="tablist" aria-label="Media type">${TYPE_TABS.filter((t) => allowedTypes.includes(t.id)).map((t) =>
                    `<button type="button" role="tab" class="vc-type" data-k="type:${t.id}" data-act="type" data-type="${t.id}" aria-selected="${state.type === t.id}">${t.label}</button>`
                ).join("")}</div>`
                : "")
            + (desc
                ? `<button type="button" class="vc-toggle" data-k="describe" data-act="describe" aria-pressed="${describeOn}" title="Sends your custom Moods' descriptions to Vera's server and Cloudflare to find matching titles (applies to all of this profile's non-kids custom Moods)">${describeOn ? "Match description (all moods): On" : "Match description (all moods): Off"}</button>`
                : "")
            + (adult
                ? `<button type="button" class="vc-toggle" data-k="adult" data-act="adult" aria-pressed="${adultOn}" title="Include adult (18+) titles in browse, search, and non-kids moods for this profile">${adultOn ? "Adult (18+): On" : "Adult (18+): Off"}</button>`
                : "")
            + `<button type="button" class="vc-toggle" data-k="watched" data-act="watched" aria-pressed="${state.hideWatched}">${state.hideWatched ? "Hide watched: On" : "Hide watched: Off"}</button>`
            + `<button type="button" class="vc-close" data-k="close" data-act="close" aria-label="Close">${ICONS.close}</button>`
            + `</div></div>`
            + (state.mode === "mood" && moods.length
                ? `<div class="vc-moods" role="group" aria-label="Moods">${moods.map((m) =>
                    `<button type="button" class="vc-mood" data-k="mood:${escapeHtml(m.id)}" data-act="mood" data-mood-id="${escapeHtml(m.id)}" aria-pressed="${activeMood && activeMood.id === m.id}">`
                    + `<span class="vc-dot" style="background:${/^#[0-9a-f]{3,8}$/i.test(String(m.light || "").trim()) ? escapeHtml(String(m.light).trim()) : "#9ad5ca"}" aria-hidden="true"></span>${escapeHtml(m.name)}</button>`
                ).join("")}</div>`
                : "");

        const nextMoodsEl = overlayRoot.querySelector(".vc-moods");
        if (nextMoodsEl && prevMoodScroll > 0) nextMoodsEl.scrollLeft = prevMoodScroll;

        let contentHtml = "";
        if (state.loading && !state.items.length) {
            contentHtml = `<div class="vc-grid">${Array.from({ length: 12 }, () => '<div class="vc-skel" aria-hidden="true"></div>').join("")}</div>`;
        } else if (state.items.length) {
            contentHtml =
                `<div class="vc-grid">${state.items.map((it, idx) => {
                    const poster = safeUrl(it.poster);
                    const rating = formatRating(it);
                    const year = it.year ? String(it.year).slice(0, 4) : "";
                    return `<button type="button" class="vc-card" data-k="open:${idx}" data-act="open" data-idx="${idx}">`
                        + `<span class="vc-poster">`
                        + `<span class="vc-fallback">${escapeHtml(it.name || it.id)}</span>`
                        + (poster ? `<img src="${escapeHtml(poster)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">` : "")
                        + (rating ? `<span class="vc-imdb" aria-label="Rating ${escapeHtml(rating)}">★ ${escapeHtml(rating)}</span>` : "")
                        + (it.watched ? `<span class="vc-watched" aria-label="Watched">${ICONS.check}</span>` : "")
                        + `</span>`
                        + `<span class="vc-name">${escapeHtml(it.name || it.id)}</span>`
                        + (year ? `<span class="vc-year">${escapeHtml(year)}</span>` : "")
                        + `</button>`;
                }).join("")}</div>`
                + `<div class="vc-more">${state.loading
                    ? `<button type="button" class="vc-btn" disabled>Loading…</button>`
                    : state.error && state.retryPage
                        ? `<p class="vc-sub">${escapeHtml(state.error)}</p><button type="button" class="vc-btn" data-k="retry" data-act="retry">Retry</button>`
                        : state.hasMore
                            ? `<button type="button" class="vc-btn" data-k="more" data-act="more">Load more</button>`
                            : ""}</div>`;
        } else {
            const emptyMsg = state.error || (state.hasMore
                ? (state.hideWatched ? "Watched titles hid these pages." : "No matching titles on these pages yet.")
                : "Nothing matches these filters.");
            contentHtml =
                `<div class="vc-empty"><p>${escapeHtml(emptyMsg)}</p>`
                + (state.hasMore ? `<button type="button" class="vc-btn" data-k="more" data-act="more">Load more</button>` : "")
                + (state.retryPage ? `<button type="button" class="vc-btn" data-k="retry" data-act="retry">Retry</button>` : "")
                + (!state.needsTmdb && state.hideWatched ? `<button type="button" class="vc-btn" data-k="show-watched" data-act="watched">Show watched titles</button>` : "")
                + `</div>`;
        }

        bodyEl.innerHTML =
            `<div class="vc-head"><div><h1 data-k="heading" tabindex="-1">${escapeHtml(heading)}</h1><p class="vc-sub">${escapeHtml(subtitle)}</p></div>`
            + (countText ? `<span class="vc-count">${escapeHtml(countText)}</span>` : "")
            + `</div>${contentHtml}`;

        if (focusedKey && typeof overlayRoot.querySelector === "function") {
            const safeKey = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(focusedKey) : focusedKey.replace(/"/g, '\\"');
            const target = overlayRoot.querySelector(`[data-k="${safeKey}"]`) || overlayRoot.querySelector('[data-k="heading"]');
            if (target && typeof target.focus === "function") {
                try { target.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
                if (revealMood && focusedKey.startsWith("mood:") && typeof target.scrollIntoView === "function") {
                    try { target.scrollIntoView({ inline: "nearest", block: "nearest" }); } catch (_) { /* ignore */ }
                }
            }
        }
    }

    function openOverlay({ mode = "rated", moodId = null, trigger = null } = {}) {
        closeOverlay(false);
        returnFocusEl = trigger || document.activeElement || null;
        const moods = visibleMoods();
        const chosenMoodId = mode === "mood" ? (moodId || (moods[0] && moods[0].id) || null) : null;
        const chosenMood = chosenMoodId ? moods.find((m) => m.id === chosenMoodId) : null;
        const types = availableTypesFor(mode, chosenMood);
        state = {
            mode,
            moodId: chosenMoodId,
            type: types[0] || "all",
            hideWatched: true,
            page: 1,
            items: [],
            total: null,
            hasMore: false,
            loading: false,
            error: "",
            needsTmdb: false,
            installed: false,
            retryPage: 0,
            openedViewerSig: viewerSig(),
            openedRoute: typeof currentRoute === "function" ? currentRoute() : "",
        };

        overlayAbort = new AbortController();
        const { signal } = overlayAbort;
        inertEl = document.getElementById("app");
        prevInert = inertEl ? !!inertEl.inert : false;
        if (inertEl) inertEl.inert = true;
        overlayHost = document.createElement("div");
        overlayHost.id = "vera-catalog-host";
        overlayRoot = overlayHost.attachShadow({ mode: "open" });
        const styleEl = document.createElement("style");
        styleEl.textContent = (assets && assets.css) || "";
        const main = document.createElement("main");
        main.id = "vera-catalog";
        main.tabIndex = -1;
        main.innerHTML = `<div class="vc-scroll"><header class="vc-top"></header><section class="vc-body"></section></div>`;
        overlayRoot.append(styleEl, main);
        document.body.appendChild(overlayHost);

        const scrollEl = overlayRoot.querySelector(".vc-scroll");
        overlayRoot.addEventListener("click", (e) => {
            const btn = e.target && e.target.closest ? e.target.closest("[data-act]") : null;
            if (!btn || !state) return;
            const act = btn.getAttribute("data-act");
            if (act === "close") {
                closeOverlay(true);
            } else if (act === "mode") {
                const nextMode = btn.getAttribute("data-mode") || "rated";
                if (nextMode === state.mode) return;
                state.mode = nextMode;
                if (nextMode === "mood" && !state.moodId) {
                    const list = visibleMoods();
                    state.moodId = (list[0] && list[0].id) || null;
                }
                const nextMood = state.mode === "mood" ? visibleMoods().find((m) => m.id === state.moodId) : null;
                const allowed = availableTypesFor(state.mode, nextMood);
                if (!allowed.includes(state.type)) state.type = allowed[0] || "all";
                fetchPage(true);
            } else if (act === "mood") {
                const nextId = btn.getAttribute("data-mood-id");
                if (!nextId || nextId === state.moodId) return;
                state.moodId = nextId;
                const nextMood = visibleMoods().find((m) => m.id === nextId);
                const allowed = availableTypesFor("mood", nextMood);
                if (!allowed.includes(state.type)) state.type = allowed[0] || "all";
                fetchPage(true, null, { revealMood: true });
            } else if (act === "type") {
                const nextType = btn.getAttribute("data-type") || "all";
                if (nextType === state.type) return;
                state.type = nextType;
                fetchPage(true);
            } else if (act === "describe") {
                const desc = describeState();
                if (desc && typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.setMoodSearchConsent === "function") {
                    veraSearch.setMoodSearchConsent(!desc.on);
                    fetchPage(true);
                }
            } else if (act === "adult") {
                const adult = adultState();
                if (adult && typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.setAdultContent === "function") {
                    veraSearch.setAdultContent(!adult.on);
                    fetchPage(true);
                }
            } else if (act === "watched") {
                state.hideWatched = !state.hideWatched;
                fetchPage(true);
            } else if (act === "more") {
                if (!state.loading && state.hasMore) fetchPage(false, state.page + 1);
            } else if (act === "retry") {
                if (!state.loading && state.retryPage) fetchPage(false, state.retryPage);
            } else if (act === "open") {
                const item = state.items[Number(btn.getAttribute("data-idx"))];
                if (!item || !item.id) return;
                const itemType = item.type === "series" ? "series" : "movie";
                closeOverlay(false);
                location.hash = `#/detail/${itemType}/${encodeURIComponent(item.id)}`;
            }
        }, { signal });

        if (scrollEl) {
            scrollEl.addEventListener("scroll", () => {
                if (!state || state.loading || !state.hasMore) return;
                if (scrollEl.scrollTop + scrollEl.clientHeight >= scrollEl.scrollHeight - 420) {
                    fetchPage(false, state.page + 1);
                }
            }, { signal, passive: true });
        }

        window.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && overlayHost && overlayHost.isConnected && !hasTopModal()) {
                e.preventDefault();
                e.stopImmediatePropagation();
                closeOverlay(true);
            }
        }, { signal, capture: true });

        fetchPage(true);
        main.focus({ preventScroll: true });
    }

    function closeOverlay(restoreFocus = false) {
        reqSeq += 1;
        if (overlayAbort) { overlayAbort.abort(); overlayAbort = null; }
        if (overlayHost) { overlayHost.remove(); overlayHost = null; }
        if (inertEl) { inertEl.inert = prevInert; inertEl = null; prevInert = false; }
        overlayRoot = null;
        state = null;
        if (restoreFocus && returnFocusEl && returnFocusEl.isConnected && typeof returnFocusEl.focus === "function") {
            try { returnFocusEl.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
        }
        returnFocusEl = null;
    }

    function ensure() {
        if (typeof IN_TV !== "undefined" && IN_TV) return;
        const r = typeof currentRoute === "function" ? currentRoute() : "";
        if (state && (state.openedViewerSig !== viewerSig() || r === "detail" || r === "player" || (state.openedRoute && r !== state.openedRoute))) {
            closeOverlay(false);
        }
        if (r === "board") {
            removeDiscoverBar();
            ensureMoodsRow();
        } else if (r === "discover") {
            removeMoodsRow();
            ensureDiscoverBar();
        } else {
            removeMoodsRow();
            removeDiscoverBar();
        }
    }

    function onSwitch() {
        closeOverlay(false);
        removeMoodsRow();
        removeDiscoverBar();
    }

    function destroy() {
        closeOverlay(false);
        removeMoodsRow();
        removeDiscoverBar();
        if (hostStyleEl) { hostStyleEl.remove(); hostStyleEl = null; }
    }

    return {
        ensure,
        open: openOverlay,
        close: closeOverlay,
        onSwitch,
        destroy,
        visibleMoods,
        buildFilter,
    };
}
