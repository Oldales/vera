// Vera TV2: Search moods, discovery constants, voice modal, and Hold-OK menus
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
  (() => {
    "use strict";
    if (typeof VERA_TV2 === "undefined" || !VERA_TV2) return;

    const MOODS = [
      ["feelgood", "Feel-good", "#f2b33d", { genres: { Comedy: 1, Family: 1 } }],
      ["mindbending", "Mind-bending", "#9a7bff", { genres: { "Sci-Fi": 1, Mystery: 1 } }],
      ["adrenaline", "Adrenaline", "#ff5a3c", { genres: { Action: 1, Thriller: 1 } }],
      ["datenight", "Date night", "#ff5c93", { genres: { Romance: 1, Drama: 1 } }],
      ["cozy", "Cozy", "#d99a5b", { genres: { Animation: 1, Comedy: 1 } }],
      ["scary", "Scary", "#6bc06b", { genres: { Horror: 1, Mystery: 1 } }],
    ];
    const MOOD_ID_FOR_KEY = {
      feelgood: "feel-good",
      mindbending: "mind-bending",
      adrenaline: "adrenaline",
      datenight: "date-night",
      cozy: "cozy",
      scary: "scary",
    };
    const SPARK_SVG = '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M12 2l2.1 6.9L21 11l-6.9 2.1L12 20l-2.1-6.9L3 11l6.9-2.1z"/></svg>';
    const STAR_SVG = '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
    const GENRES = [
      ["drama", "Drama"],
      ["scifi", "Sci-Fi"],
      ["animation", "Animation"],
      ["crime", "Crime"],
      ["mystery", "Mystery", true],
      ["western", "Western", true],
      ["history", "History", true],
    ];
    // [kind ('s' studio | 'n' network), TMDB id, name, line, logo path, tint white, ground, light]
    const BRANDS = [
      ["s", 41077, "A24", "Indie & auteur films", "/1ZXsGaFPgrgS6ZZGS37AqD5uU12.png", 1, "#27242b", "#d4c9ba"],
      ["n", 49, "HBO", "Original series from HBO", "/tuomPhY2UtuPTqqFnKMVHvSb724.png", 1, "#221b38", "#b6a3f0"],
      ["s", 3, "Pixar", "Animated features from Pixar", "/1TjvGVDMYsj6JBxOAkUHpPEwLf7.png", 1, "#14283b", "#7cc4f5"],
      ["n", 213, "Netflix", "Series on Netflix", "/wwemzKWzjKYJFfCeiB57q3r4Bcm.png", 0, "#361114", "#e50914"],
      ["s", 174, "Warner Bros.", "Films from Warner Bros.", "/zhD3hhtKB5qyv7ZeL4uLpNxgMVU.png", 0, "#17223d", "#f0c44d"],
      ["n", 2552, "Apple TV+", "Original series on Apple TV+", "/4KAy34EHvRM25Ih8wb82AuGU7zJ.png", 1, "#242428", "#d0d0d8"],
      ["s", 33, "Universal", "Films from Universal Pictures", "/8lvHyhjr8oUKOOy2dKXoALWKdp0.png", 1, "#15243a", "#78b4f0"],
      ["n", 2739, "Disney+", "Series on Disney+", "/gJ8VX6JSu3ciXHuC2dDGAo2lvwM.png", 1, "#112542", "#5eb2ff"],
      ["s", 2, "Walt Disney", "Films from Walt Disney Pictures", "/wdrCwmRnLFJhEoH8GSfymY85KHT.png", 1, "#142340", "#6ea8f7"],
      ["n", 1024, "Prime Video", "Original series on Prime Video", "/ifhbNuuVnlwYy5oXA5VIb2YR8AZ.png", 1, "#102a38", "#4cc3f0"],
    ];

    function createSearchMoods(ctx) {
      const {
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
        renderRight,
      } = ctx;

      function visibleMoods() {
        const kids = isKidsMode();
        const baseBuiltins = MOODS.map(([mk, label, col, flt]) => ({
          id: MOOD_ID_FOR_KEY[mk] || mk,
          key: mk,
          name: label,
          color: col,
          line: `${label} picks for tonight`,
          genres: (flt && flt.genres) || {},
          rating: (flt && flt.rating) || 0,
          kidsSafe: mk !== "datenight" && mk !== "scary",
          custom: false,
        }));
        const hasState = typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.moodsState === "function";
        if (!hasState) {
          return kids ? baseBuiltins.filter((m) => m.kidsSafe) : baseBuiltins;
        }
        const st = veraSearch.moodsState() || {};
        const favList = Array.isArray(st.favorites) ? st.favorites : [];
        const favRank = new Map(favList.map((id, i) => [id, i]));
        const pinSet = new Set(Array.isArray(st.pinnedHome) ? st.pinnedHome : []);
        const baseMap = new Map(baseBuiltins.map((m) => [m.id, m]));

        const builtins = (typeof veraMood !== "undefined" && veraMood && Array.isArray(veraMood.BUILTIN_MOODS) && veraMood.BUILTIN_MOODS.length
          ? veraMood.BUILTIN_MOODS.filter((m) => (kids ? m.kidsSafe : !m.kidsOnly)).map((m) => {
            const bm = baseMap.get(m.id);
            return {
              ...m,
              key: m.icon || (bm && bm.key) || "mindbending",
              color: m.light || (bm && bm.color) || "#9ad5ca",
              line: m.line || (bm && bm.line) || m.name,
              custom: false,
              favorited: favRank.has(m.id),
              pinned: pinSet.has(m.id),
            };
          })
          : baseBuiltins.filter((m) => !kids || m.kidsSafe).map((m) => ({
            ...m,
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

      function openSearchMood(m) {
        if (!m) return;
        const genres = { ...(m.genres || {}) };
        const rating = m.rating || 0;
        const decades = Array.isArray(m.decades) ? [...m.decades] : [];
        openBrowseFor({
          from: "Mood",
          kind: "mood",
          id: m.id,
          mood: m,
          name: m.name,
          color: m.color || m.light || "#9ad5ca",
          line: m.line || `${m.name} picks for tonight`,
          genres,
          rating,
          ...(m.type ? { type: m.type } : {}),
          ...(m.custom ? { custom: true } : {}),
          ...(Array.isArray(m.anyGenres) && m.anyGenres.length ? { anyGenres: [...m.anyGenres] } : {}),
          ...(Array.isArray(m.keywords) && m.keywords.length ? { keywords: [...m.keywords] } : {}),
          ...(Array.isArray(m.languages) && m.languages.length ? { languages: [...m.languages] } : {}),
          ...(decades.length ? { decades } : {}),
          filters: {
            genres: { ...genres },
            rating,
            ...(decades.length ? { decades } : {}),
          },
        });
      }

      function focusMoodFallback(preferredId) {
        if (!state.root) return;
        const pref = preferredId ? state.root.querySelector(`.vera-tv2-mood[data-mood-id="${cssEsc(preferredId)}"]`) : null;
        const target = pref
          || state.root.querySelector('[data-act="mood"], [data-act="create-mood"]')
          || state.root.querySelector('[data-k="k-a"]');
        if (target && typeof target.focus === "function") target.focus();
      }

      function openMoodUndoModal(mood, undo) {
        if (!VERA_TV2.moodsUi) return null;
        return VERA_TV2.moodsUi.openMoodUndoModal(mood, undo, {
          bodyText: "Restore this custom mood or continue searching.",
          restoreSelector: '[data-act="mood"], [data-act="create-mood"]',
          captureViewer: () => ({ v: viewerId(), s: currentViewerSig() }),
          isSameViewer: (t) => viewerId() === t.v && currentViewerSig() === t.s,
          onRestored(ok, m) {
            if (state.mounted) renderRight();
            focusMoodFallback(ok ? m.id : null);
          },
        });
      }

      function openCreateMoodModal(anchorEl, opts = {}) {
        const homeMod = VERA_TV2.get && VERA_TV2.get("home");
        const onCreated = (mood) => {
          if (state.mounted) renderRight();
          openSearchMood(mood);
        };
        if (homeMod && typeof homeMod.openCreateMood === "function") {
          return homeMod.openCreateMood(anchorEl, {
            restoreSelector: '[data-k="smo-create"]',
            ...opts,
            onCreated,
          });
        }
        if (!VERA_TV2.moodsUi) return null;
        return VERA_TV2.moodsUi.openCreateMoodModal(anchorEl, {
          restoreSelector: '[data-k="smo-create"]',
          ...opts,
          isKidsMode,
          getViewerId: viewerId,
          getViewerSig: currentViewerSig,
          onBeforeCloseSuccess() {
            if (state.mounted) renderRight();
          },
          onCreated,
        });
      }

      function openMoodHoldMenu(pill, mood, release) {
        if (!VERA_TV2.moodsUi) {
          if (release) release();
          return null;
        }
        return VERA_TV2.moodsUi.openMoodHoldMenu(pill, mood, release, {
          onOpen: openSearchMood,
          onEdit(p, m) {
            openCreateMoodModal(p, {
              editMood: m,
              restoreSelector: `.vera-tv2-mood[data-mood-id="${String(m.id || "").replace(/"/g, '\\"')}"]`,
            });
          },
          onChanged(act, m, res) {
            if (state.mounted) renderRight();
            focusMoodFallback(act === "delete" && res && res.ok ? null : m.id);
          },
          onUndo: openMoodUndoModal,
        });
      }

      function openVoiceModal(anchorEl) {
        if (typeof VERA_TV2.isVoiceBusy === "function" && VERA_TV2.isVoiceBusy()) return null;
        let stopped = false;
        const openedViewerSig = currentViewerSig();
        const voiceSeq = ++state.voiceSeq;
        const voiceApi = (typeof window !== "undefined" && window.StremioEnhancedAPI) || {};
        const hasNativeVoice = typeof voiceApi.veraVoiceSearch === "function";

        return VERA_TV2.openModal({
          kind: "center",
          anchorEl,
          restoreSelector: '[data-k="k-voice"]',
          html: `
            <h2>Voice search</h2>
            <p class="vera-tv2-voice-status" role="status">
              <span class="vera-tv2-voice-mic" aria-hidden="true">${VERA_TV2.icons.mic}</span>
              <span class="vtxt">${hasNativeVoice ? "Listening on your TV…" : "Listening…"}</span>
            </p>
            <div class="vera-tv2-btns"><button class="vera-tv2-btn" data-act="cancel">Cancel</button></div>
          `,
          onClose() {
            stopped = true;
            if (typeof VERA_TV2.stopWebSpeech === "function") VERA_TV2.stopWebSpeech();
          },
          onMount(sheet, entry) {
            const isVoiceActive = () => !stopped
              && state.mounted
              && VERA_TV2.on()
              && isSearchRoute()
              && currentViewerSig() === openedViewerSig
              && voiceSeq === state.voiceSeq
              && (!entry.backdrop || entry.backdrop.isConnected);

            sheet.addEventListener("click", (e) => {
              if (e.target.closest('[data-act="cancel"]')) entry.close(true);
            });

            const canVoice = typeof VERA_TV2.hasVoiceInput === "function"
              ? VERA_TV2.hasVoiceInput()
              : (hasNativeVoice || typeof voiceApi.voiceSearch === "function" || typeof (window.SpeechRecognition || window.webkitSpeechRecognition) === "function");
            if (!canVoice) {
              const t = sheet.querySelector(".vtxt");
              if (t) t.textContent = "No microphone available here. Type on the keyboard instead.";
              return;
            }

            const runVoice = typeof VERA_TV2.voiceInput === "function"
              ? VERA_TV2.voiceInput({ prompt: "Search films, series, or people", isCancelled: () => !isVoiceActive() })
              : Promise.resolve({ text: "", error: "unavailable" });

            runVoice.then((res) => {
              if (!isVoiceActive()) return;
              if (res && typeof res.text === "string" && res.text.trim()) {
                const spoken = res.text.trim();
                entry.close(true);
                updateQuery(spoken);
                clearTimeout(state.debounceTimer);
                state.debounceTimer = null;
                runSearch(state.q);
                return;
              }
              if (res && res.error === "unavailable") {
                const t = sheet.querySelector(".vtxt");
                if (t) t.textContent = "Voice search isn't available on this TV";
                return;
              }
              if (res && (res.error === "no_match" || res.error === "no_speech")) {
                const t = sheet.querySelector(".vtxt");
                if (t) t.textContent = "Didn't catch that. Try again or use the keyboard.";
                return;
              }
              if (res && res.error && res.error !== "cancelled" && res.error !== "canceled" && res.error !== "busy") {
                const t = sheet.querySelector(".vtxt");
                if (t) t.textContent = "Voice search isn't available on this TV";
                return;
              }
              entry.close(true);
            }).catch(() => {
              if (!isVoiceActive()) return;
              const t = sheet.querySelector(".vtxt");
              if (t) t.textContent = "Voice search isn't available on this TV";
            });
          },
        });
      }

      function openTitleHoldMenu(cardEl, item, releaseHold) {
        if (!cardEl || !item) {
          if (releaseHold) releaseHold();
          return null;
        }
        const openedViewerId = viewerId();
        const openedSig = currentViewerSig();
        const mark = (state.marks && state.marks[item.id]) || {};
        const inList = !!(mark.inList != null ? mark.inList : item.inList);
        const watched = !!(mark.watched != null ? mark.watched : item.watched);
        const kind = mediaKind(item);
        const kindLabel = kind === "movie" ? "Film" : kind === "anime" ? "Anime" : "Series";
        const html = `
          <div class="vera-tv2-hold-head">
            ${item.poster ? `<img src="${esc(typeof VERA_TV2.capImg === "function" ? VERA_TV2.capImg(item.poster, "poster") : item.poster)}" alt="" loading="lazy" decoding="async">` : `<div class="ph"></div>`}
            <div>
              <h2>${esc(item.name)}</h2>
              <span>${esc(item.year ? `${item.year} · ` : "")}${kindLabel}</span>
            </div>
          </div>
          <button type="button" class="vera-tv2-row" data-act="watch"><span class="lf">${watched ? VERA_TV2.icons.eye : VERA_TV2.icons.check}<span>${watched ? "Mark as not watched" : "Mark as watched"}</span></span></button>
          <button type="button" class="vera-tv2-row" data-act="list"><span class="lf">${VERA_TV2.icons.plus}<span>${inList ? "Remove from My List" : "Add to My List"}</span></span></button>
          <button type="button" class="vera-tv2-row" data-act="hide"><span class="lf">${VERA_TV2.icons.close}<span>Not interested<small>Hides this title for this profile</small></span></span></button>
          <button type="button" class="vera-tv2-row" data-act="details"><span class="lf">${VERA_TV2.icons.info}<span>Details</span></span></button>
        `;
        return VERA_TV2.openModal({
          kind: "anchored",
          className: "vera-tv2-hold",
          anchorEl: cardEl,
          restoreSelector: cardEl.dataset && cardEl.dataset.k ? `[data-zone="sres"][data-k="${cssEsc(cardEl.dataset.k)}"]` : '[data-zone="sres"]',
          html,
          onClose: releaseHold,
          onMount(sheet, modal) {
            sheet.addEventListener("click", async (e) => {
              const btn = e.target && e.target.closest ? e.target.closest("[data-act]") : null;
              if (!btn) return;
              e.preventDefault();
              e.stopPropagation();
              const act = btn.dataset.act;
              modal.close(false);
              if (act === "details") {
                openTitleItem(item);
                return;
              }
              if (act === "watch") {
                const nextWatched = !watched;
                let res = null;
                try {
                  if (typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.watched === "function") {
                    res = await veraSearch.watched({ id: item.id, type: item.type, name: item.name }, nextWatched, openedViewerId);
                  }
                } catch (_) {}
                if (viewerId() !== openedViewerId || currentViewerSig() !== openedSig || !VERA_TV2.on() || !state.mounted) return;
                if (res && res.direct) {
                  item.watched = nextWatched;
                  state.marks[item.id] = { ...(state.marks[item.id] || {}), watched: nextWatched };
                  VERA_TV2.toast(nextWatched ? "Marked as watched" : "Marked as not watched");
                } else {
                  VERA_TV2.toast(`Open ${item.name || "this title"} to mark it watched`);
                }
                renderRight();
                return;
              }
              if (act === "list") {
                const nextInList = !inList;
                let res = null;
                try {
                  if (typeof veraSearch !== "undefined" && veraSearch && typeof veraSearch.list === "function") {
                    res = await veraSearch.list(
                      { id: item.id, type: item.type, name: item.name, poster: item.poster || null, posterShape: "poster" },
                      nextInList,
                      openedViewerId,
                    );
                  }
                } catch (_) {}
                if (viewerId() !== openedViewerId || currentViewerSig() !== openedSig || !VERA_TV2.on() || !state.mounted) return;
                if (!res || res.ok !== false) {
                  item.inList = nextInList;
                  state.marks[item.id] = { ...(state.marks[item.id] || {}), inList: nextInList };
                  VERA_TV2.toast(nextInList ? "Added to My List" : "Removed from My List");
                } else {
                  VERA_TV2.toast("Couldn't update My List");
                }
                renderRight();
                return;
              }
              if (act === "hide") {
                if (viewerId() !== openedViewerId || currentViewerSig() !== openedSig) return;
                try {
                  if (typeof restrict !== "undefined" && restrict && typeof restrict.toggleHidden === "function") {
                    if (!(typeof restrict.isHidden === "function" && restrict.isHidden(item.type, item.id))) {
                      restrict.toggleHidden({ type: item.type, id: item.id, name: item.name, poster: item.poster || "" });
                    }
                  }
                } catch (_) {}
                for (const r of state.rows) {
                  if (Array.isArray(r.items)) {
                    r.items = r.items.filter((x) => !(x.type === item.type && x.id === item.id));
                  }
                }
                VERA_TV2.toast(`Hidden ${item.name}`);
                if (state.q.trim()) applyRankAndRender(state.q.trim());
                else renderRight();
              }
            });
          },
        });
      }

      return {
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
      };
    }

    VERA_TV2._parts = VERA_TV2._parts || {};
    VERA_TV2._parts.createSearchMoods = createSearchMoods;
  })();
}
