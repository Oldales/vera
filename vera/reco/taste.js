// Vera: pure taste scoring (REV 127): decay half-lives, dropped-title detection, signal lists and non-English
// language detection, shared by For you (vera/reco/for-you.js) and the taste snapshot. Reads how much was
// watched through the watch seam (vera/reco/watch.js); nothing else.
export function createTaste(deps = {}) {
  const veraWatch = deps.watch;
  return {
    TASTE_SAVED_WEIGHT: 0.45,

    tasteTime(ts) {
      return Date.parse(ts || 0) || 0;
    },

    tasteAgeDays(ts, now = Date.now()) {
      return Math.max(0, now - this.tasteTime(ts)) / 86400000;
    },

    // When a saved title was saved: the library row's own times, else Stremio Core's lastWatched (AddToLibrary
    // stamps it with the time it was added, RecommendationSpec.lean), else 0
    tasteSavedTime(item) {
      const own = item && (item._mtime || item._ctime || item.mtime || item.ctime);
      const ts = own ? this.tasteTime(own) : 0;
      if (ts) return ts;
      const lw = item && item.state && item.state.lastWatched;
      return lw ? this.tasteTime(lw) : 0;
    },

    tasteSavedAgeDays(item, now = Date.now()) {
      const ts = this.tasteSavedTime(item);
      return ts ? Math.max(0, now - ts) / 86400000 : 30;
    },

    tasteWeight(engaged, ageDays, halfLife = 200) {
      const e = Math.max(0, Number(engaged) || 0);
      const d = Math.max(0, Number(ageDays) || 0);
      const h = Number(halfLife) > 0 ? Number(halfLife) : 200;
      return e * 0.5 ** (d / h);
    },

    // (RecommendationSpec.lean, hasWatchActivity) Whether a library row was really watched or marked, whatever its
    // lastWatched says: Stremio Core's AddToLibrary sets lastWatched to now on a title only saved.
    tasteHasWatchActivity(item, engaged) {
      const st = (item && item.state) || {};
      return (Number(engaged) || 0) > 0 ||
        Number(st.timesWatched) > 0 ||
        Number(st.overallTimeWatched) > 0 ||
        Number(st.timeOffset) >= 1000 ||
        !!st.watched ||
        !!st.flaggedWatched;
    },

    // (RecommendationSpec.lean, classifyLibraryItem's savedIntent) Saved to the Library and never watched: a
    // watchlist seed (TASTE_SAVED_WEIGHT), even when Core stamped lastWatched. Dismissal is checked by the caller.
    tasteIsSavedWatchlist(item, engaged, marks = null) {
      if (!item || item.removed || item.temp) return false;
      if (this.tasteHasWatchActivity(item, engaged)) return false;
      if (typeof veraWatch !== "undefined" && typeof veraWatch.unmarked === "function" && veraWatch.unmarked(item, marks)) return false;
      return true;
    },

    // (RecommendationSpec.lean, isDropped: a duration and some time watched, under 10% (engaged 0), two days or more.
    // The dropped lists also leave out dismissed and unmarked rows: classified_dropped_iff)
    tasteIsDropped(item, engaged, ageDays) {
      return engaged === 0 && !!(
        item &&
        item.name &&
        item.state &&
        !item.state.flaggedWatched &&
        !(Number(item.state.timesWatched) > 0) &&
        Number(item.state.duration) > 0 &&
        Number(item.state.overallTimeWatched) > 0 &&
        ageDays >= 2
      );
    },

    // (RecommendationSpec.lean, signalActivelyDismissed / activelyDismissedAt) Dismissed on Home and not come back to
    // since: only a title-page visit that itself lasted 5 s or more (qualifyingDwellAt), over a minute after the
    // dismissal, overrides it. dwellMs (the longest visit ever) and openAt (the newest, however short) never pair up
    // to do it, and a record from before qualifyingDwellAt (none) keeps its dismissal.
    tasteSignalActivelyDismissed(rec) {
      const d = Number(rec && rec.dismissedAt) || 0;
      if (!(d > 0)) return false;
      const q = Number(rec && rec.qualifyingDwellAt) || 0;
      return !(q > d + 60e3);
    },

    // (RecommendationSpec.lean, classifySignal) One class per signal: "dismissed" | "interested" | "passedOver" | "neutral"
    tasteClassifySignal(rec) {
      if (this.tasteSignalActivelyDismissed(rec)) return "dismissed";
      const seen = Number(rec && rec.seen) || 0, opens = Number(rec && rec.opens) || 0, dwell = Number(rec && rec.dwellMs) || 0;
      if (dwell >= 5000) return "interested";
      if ((opens === 0 && seen >= 4) || (opens >= 1 && dwell < 2500)) return "passedOver";
      return "neutral";
    },

    // (RecommendationSpec.lean, signalAdjMilli / 1000) A title's score change from its Home signals, -0.5..0.08
    tasteSignalAdj(rec) {
      if (this.tasteSignalActivelyDismissed(rec)) return -0.5;
      const seen = Number(rec && rec.seen) || 0, opens = Number(rec && rec.opens) || 0, dwell = Number(rec && rec.dwellMs) || 0;
      if (dwell >= 5000) return 0.08;
      if (opens >= 1 && dwell < 2500) return -0.10;
      if (opens === 0 && seen >= 5) return -0.24;
      if (opens === 0 && seen === 4) return -0.16;
      if (opens === 0 && seen === 3) return -0.08;
      return 0;
    },

    tasteSignalLists(signals, excludeSet, max = 12) {
      const entries = Object.entries(signals || {}).filter(([id, rec]) => rec && rec.name && (!excludeSet || !excludeSet.has(id)));
      const interested = entries
        .filter(([, rec]) => this.tasteClassifySignal(rec) === "interested")
        .sort((a, b) => (Number(b[1].openAt) || 0) - (Number(a[1].openAt) || 0))
        .slice(0, max)
        .map(([, rec]) => rec.name);
      const passedOver = entries
        .filter(([, rec]) => this.tasteClassifySignal(rec) === "passedOver")
        .sort((a, b) => Math.max(Number(b[1].seenAt) || 0, Number(b[1].openAt) || 0) - Math.max(Number(a[1].seenAt) || 0, Number(a[1].openAt) || 0))
        .slice(0, max)
        .map(([, rec]) => rec.name);
      return { interested, passedOver };
    },

    tasteTopNonEn(langs, total, minShare = 0.15) {
      if (!langs || !(total > 0)) return null;
      const entries = typeof langs.entries === "function" ? [...langs.entries()] : Object.entries(langs);
      const top = entries.filter(([lg]) => lg && lg !== "en").sort((a, b) => b[1] - a[1])[0];
      return top && top[1] / total >= minShare ? top[0] : null;
    },

    // (REV 135) A rewatched title counts a quarter more as a seed and for taste. veraWatch.engaged() stays in [0, 1].
    TASTE_REWATCH_BOOST: 1.25,

    tasteRewatchBoost(item, now = Date.now(), marks = null) {
      const p = typeof veraWatch !== "undefined" && typeof veraWatch.of === "function" ? veraWatch.of(item, now, marks) : null;
      return p && p.again ? this.TASTE_REWATCH_BOOST : 1;
    },

    // (REV 135; RecommendationSpec.lean, isDismissed / titleDismissed) A title dismissed on Home ("not for me") counts
    // as not engaged. One rule for library rows and signals: the dismissal stands unless the signal's own qualifying
    // visit cleared it (tasteSignalActivelyDismissed), the profile genuinely watched it over a minute after (watch
    // activity, never Core's AddToLibrary lastWatched stamp alone), or had finished, caught up, rewatched or gone well
    // into it. With no library row (`item` null), the signal decides.
    tasteIsDismissed(item, signal, now = Date.now(), marks = null) {
      if (!this.tasteSignalActivelyDismissed(signal)) return false;
      if (!item) return true;
      const dismissedAt = Number(signal.dismissedAt) || 0;
      const hasWatch = typeof veraWatch !== "undefined";
      const engaged = hasWatch && typeof veraWatch.engaged === "function" ? veraWatch.engaged(item, now, marks) : 0;
      const lastWatched = this.tasteTime(item.state && item.state.lastWatched);
      if (this.tasteHasWatchActivity(item, engaged) && lastWatched > dismissedAt + 60e3) return false;
      const p = hasWatch && typeof veraWatch.of === "function" ? veraWatch.of(item, now, marks) : null;
      if (!p) return true;
      if (p.watched || p.again || p.stage === "finished" || p.stage === "caughtUp") return false;
      if (p.kind === "film" ? p.share >= 0.5 : p.seen > 2 || p.share >= 0.35) return false;
      return true;
    },

    // (REV 135) A franchise's stem: the same normalization as veraAi.stem (vera/ai/scoring.js), and since REV 166 a
    // trailing "film"/"movie" goes too ("Naruto the Movie" is Naruto's) for For you's franchise cap; veraAi.stem keeps
    // it, so More like this, billboard and moods are unchanged
    tasteStem(title) {
      const s = String(title || "").toLowerCase()
        .replace(/^(?:the|a|an)\s+/, "")
        .split(/\s*(?::| - | – | — )\s*/)[0]
        .replace(/\s+(?:part\s*)?(?:\d+|ii|iii|iv|v|vi|vii|viii|ix|x)$/i, "")
        .replace(/\s+(?:the\s+)?(?:film|movie)$/i, "")
        .replace(/[^a-z0-9\s]/g, "")
        .replace(/\s+/g, " ")
        .trim();
      return s.length >= 4 ? s : null;
    },

    // (REV 135) Spaces out a franchise's titles (TMDB rows [id, name, ...]): each pick is the first one left whose stem
    // isn't among the last `gap` picked, or the first one left when all collide. Only reorders: never drops a title.
    tasteSpaceStems(list, gap = 3) {
      if (!Array.isArray(list) || list.length <= 1) return list;
      const rest = list.map((r) => ({ r, stem: this.tasteStem(r && r[1]) }));
      const out = [], recent = [];
      while (rest.length) {
        let pick = rest.findIndex((x) => x.stem === null || !recent.includes(x.stem));
        if (pick < 0) pick = 0;
        const [x] = rest.splice(pick, 1);
        out.push(x.r);
        recent.push(x.stem);
        if (recent.length > gap) recent.shift();
      }
      return out;
    },

    // (REV 166) How many titles of one franchise a For you row keeps: one of a franchise the profile already watches
    // (One Piece's films while watching One Piece), two of any other. RecommendationSpec.lean, franchiseCap.
    TASTE_FRANCHISE_CAP: 2,
    TASTE_FRANCHISE_CAP_WATCHED: 1,
    tasteFranchiseCap(stem, watchedStems) {
      return watchedStems && watchedStems.has(stem) ? this.TASTE_FRANCHISE_CAP_WATCHED : this.TASTE_FRANCHISE_CAP;
    },

    // (REV 166) Keeps the titles in order, dropping one whose franchise key already has `capOf(key)` titles kept; a
    // title with no key is always kept. `keyOf` gives a title's franchise key (or null).
    // RecommendationSpec.lean, capStems: capStems_sublist, capStems_keeps_unstemmed, capStems_count_le.
    tasteCapStems(list, keyOf, capOf) {
      if (!Array.isArray(list)) return list;
      const kept = new Map();
      return list.filter((r) => {
        const key = keyOf(r);
        if (key === null) return true;
        const n = kept.get(key) || 0;
        if (n >= capOf(key)) return false;
        kept.set(key, n + 1);
        return true;
      });
    },

    // (REV 166) A title's franchise: the shortest root its stem is, or starts with as whole words. Roots are the stems
    // of two words or more among the titles and the profile's watched ones, so TMDB's "One Piece Film Red", "One Piece
    // Episode of East Blue" and "One Piece Fan Letter" all go with "One Piece" (one word is too loose: "Star"), and
    // the first two words a stem of the row (`shared`) shares with another stem, of the row or (REV 167) watched
    // ("Dragon Ball Super" and "Dragon Ball Daima": Dragon Ball; "One Piece Film Gold" with "One Piece Film Red"
    // watched: One Piece), unless one is a small word ("Lord of War" and "Lord of the Rings", "How to ..." stay apart).
    // Two watched stems alone make no root. RecommendationSpec.lean, isPrefixRoot / isRoot / franchiseKey.
    // `roots` is a Set: a stem's whole-word prefixes are looked up shortest first, O(words) per title.
    TASTE_FRANCHISE_SMALL_WORDS: new Set(["a", "an", "and", "at", "by", "for", "from", "how", "i", "in", "is", "it", "my", "no", "not", "of", "on", "or", "our", "the", "to", "we", "what", "when", "where", "who", "why", "with", "you", "your"]),
    tasteFranchiseRoots(stems, shared = stems) {
      const roots = new Set((stems || []).filter((s) => s && s.includes(" ")));
      // okStem's first two words (null: under three words, or a small word among the first two)
      const firstTwo = (s) => {
        const w = s ? s.split(" ") : [];
        if (w.length < 3 || this.TASTE_FRANCHISE_SMALL_WORDS.has(w[0]) || this.TASTE_FRANCHISE_SMALL_WORDS.has(w[1])) return null;
        return w[0] + " " + w[1];
      };
      const with2 = new Map(); // first two words -> the distinct stems (row and watched) that start with them
      for (const s of stems || []) {
        const p = firstTwo(s);
        if (p === null) continue;
        if (!with2.has(p)) with2.set(p, new Set());
        with2.get(p).add(s);
      }
      // (a row stem's first two words, when another, different stem starts with them too)
      for (const s of shared || []) {
        const p = firstTwo(s);
        if (p !== null && with2.has(p) && [...with2.get(p)].some((o) => o !== s)) roots.add(p);
      }
      return roots;
    },
    tasteFranchiseKey(stem, roots) {
      if (stem === null || stem === undefined) return null;
      const words = stem.split(" ");
      for (let n = 2; n <= words.length; n++) {
        const prefix = words.slice(0, n).join(" ");
        if (roots.has(prefix)) return prefix;
      }
      return stem;
    },
    // (REV 166) The franchises of a row's candidate `names`: `key(name)` (null: no franchise) and `cap(key)`, at most
    // TASTE_FRANCHISE_CAP titles of a franchise, TASTE_FRANCHISE_CAP_WATCHED of one the profile watches
    // (`watchedStems`: its watched titles' stems, films and series alike)
    tasteFranchises(names, watchedStems) {
      const watched = [...(watchedStems || [])];
      const own = (names || []).map((n) => this.tasteStem(n));
      const roots = this.tasteFranchiseRoots([...own, ...watched], own);
      const watchedKeys = new Set(watched.map((s) => this.tasteFranchiseKey(s, roots)));
      return {
        key: (name) => this.tasteFranchiseKey(this.tasteStem(name), roots),
        cap: (key) => this.tasteFranchiseCap(key, watchedKeys),
      };
    },

    // (REV 166) For you's cap on a list, in order (capStems over the franchise keys)
    tasteCapFranchises(list, watchedStems, nameOf = (r) => r && r[1]) {
      if (!Array.isArray(list)) return list;
      const fr = this.tasteFranchises(list.map(nameOf), watchedStems);
      const keyAt = new Map(list.map((r) => [r, fr.key(nameOf(r))]));
      return this.tasteCapStems(list, (r) => keyAt.get(r), fr.cap);
    },

    // (REV 135) Moves titles by their Home signals (tmdbId -> -0.5..0.5) up to `shift` places, keeping the order otherwise
    tasteApplySignalOrder(list, signalAdj, shift = 30) {
      if (!Array.isArray(list) || list.length <= 1 || !signalAdj || !signalAdj.size) return list;
      return list
        .map((r, idx) => {
          const adj = Math.max(-0.5, Math.min(0.5, Number(signalAdj.get(r[0])) || 0));
          return { r, idx, k: idx - adj * shift };
        })
        .sort((a, b) => a.k - b.k || a.idx - b.idx)
        .map((x) => x.r);
    },

    // (REV 135) The deterministic lists' diversity pass (today: franchise spacing only)
    tasteDiversifyDeterministic(list, opts = {}) {
      return this.tasteSpaceStems(list, opts.gap || 3);
    },

    // (REV 136) How common each TMDB genre is among titles (a fixed base rate per kind): a genre few titles carry
    // says more about a profile's taste than Drama or Comedy, which most carry. IDF = (0.45 / (base + 0.30))^0.35,
    // kept within 0.85..1.18 (fit() squares genre share); TV Movie, Soap, Talk, News, Reality and Kids cap at 1.
    TASTE_GENRE_BASE_MOVIE: {
      18: 0.46, 35: 0.34, 53: 0.24, 28: 0.22, 10749: 0.16, 80: 0.15, 12: 0.14, 27: 0.14,
      878: 0.11, 14: 0.10, 10751: 0.10, 9648: 0.09, 16: 0.08, 36: 0.05, 99: 0.05,
      10402: 0.04, 10752: 0.04, 10770: 0.03, 37: 0.02,
    },
    TASTE_GENRE_BASE_TV: {
      18: 0.48, 35: 0.32, 16: 0.18, 10765: 0.17, 10759: 0.16, 80: 0.16, 9648: 0.13,
      10751: 0.10, 99: 0.09, 10762: 0.08, 10764: 0.07, 10768: 0.04, 10766: 0.03,
      10767: 0.02, 10763: 0.01, 37: 0.01,
    },
    TASTE_GENRE_IDF_CAP_ONE: { 10770: 1, 10766: 1, 10767: 1, 10763: 1, 10764: 1, 10762: 1 },

    tasteGenreIdf(genreId, type = "movie") {
      const id = Number(genreId);
      const table = type === "series" || type === "tv" ? this.TASTE_GENRE_BASE_TV : this.TASTE_GENRE_BASE_MOVIE;
      const b = table[id] ?? 0.15;
      let idf = Math.min(1.18, Math.max(0.85, Math.pow(0.45 / (b + 0.30), 0.35)));
      if (this.TASTE_GENRE_IDF_CAP_ONE[id] && idf > 1) idf = 1;
      return idf;
    },

    // (REV 136) A profile's genre shares (genre -> weight, out of `total`) lifted by IDF, then divided by the profile's own
    // weighted-average IDF so the scores keep the scale they had (forYou's fit() and its quality/consensus terms)
    tasteGenreScores(genresMap, total, type = "movie") {
      const out = new Map();
      if (!genresMap || !(total > 0)) return out;
      const entries = typeof genresMap.entries === "function"
        ? [...genresMap.entries()]
        : Object.entries(genresMap).map(([g, w]) => {
            const n = Number(g);
            return [Number.isFinite(n) && String(n) === g ? n : g, w];
          });
      let sumRaw = 0, sumWeighted = 0;
      for (const [g, w] of entries) {
        const wn = Math.max(0, Number(w) || 0);
        sumRaw += wn;
        sumWeighted += wn * this.tasteGenreIdf(g, type);
      }
      const avgIdf = sumRaw > 0 && sumWeighted > 0 ? sumWeighted / sumRaw : 1;
      for (const [g, w] of entries) out.set(g, (Math.max(0, Number(w) || 0) / total) * (this.tasteGenreIdf(g, type) / avgIdf));
      return out;
    },

    // (REV 136) Indices of watched entries ({ ts, saved }) played back in a burst: at least `minCluster` within `windowMs`
    // (a library import or a bulk "mark as watched"), which say nothing about what the profile is watching lately
    tasteBulkImportIndices(entries, windowMs = 10 * 60e3, minCluster = 7) {
      const out = new Set();
      if (!Array.isArray(entries) || entries.length < minCluster) return out;
      const watched = [];
      for (let idx = 0; idx < entries.length; idx++) {
        const x = entries[idx];
        const ts = Number(x && x.ts) || 0;
        if (x && !x.saved && ts > 0) watched.push({ idx, ts });
      }
      if (watched.length < minCluster) return out;
      watched.sort((a, b) => a.ts - b.ts || a.idx - b.idx);
      let lo = 0, markedUpTo = -1;
      for (let hi = 0; hi < watched.length; hi++) {
        const hiTs = watched[hi].ts;
        while (hiTs - watched[lo].ts > windowMs) lo++;
        if (hi - lo + 1 >= minCluster) {
          const start = lo > markedUpTo + 1 ? lo : markedUpTo + 1;
          for (let k = start; k <= hi; k++) out.add(watched[k].idx);
          markedUpTo = hi;
        }
      }
      return out;
    },

    // (REV 136) Taste weights on two timescales: the long one (half-life `longHalfLife` days) with a share of a short one
    // (21 days) mixed in, gated by a Hill curve on how much was watched lately. Below `minShortMass` (one title watched
    // or rewatched lately) nothing changes; the short share reaches `maxShortShare` at most. Saved titles, whole-series
    // marks and bulk imports count only on the long scale. The total stays the long one's. Entries: { e, d, ts, saved,
    // marked, boost } (boost multiplies the weight, as tasteRewatchBoost does).
    tasteTwoTimescaleWeights(entries, { longHalfLife = 200, shortHalfLife = 21, maxShortShare = 0.35, minShortMass = 1.25, halfSat = 2.0 } = {}) {
      if (!Array.isArray(entries) || !entries.length) return [];
      const n = entries.length;
      const bulk = this.tasteBulkImportIndices(entries);
      const longH = Number(longHalfLife) > 0 ? Number(longHalfLife) : 200;
      const shortH = Number(shortHalfLife) > 0 ? Number(shortHalfLife) : 200;
      const longW = new Array(n);
      const shortW = new Array(n);
      let L = 0, S = 0;
      for (let i = 0; i < n; i++) {
        const x = entries[i];
        const eRaw = Number(x && x.e) || 0;
        const e = eRaw > 0 ? eRaw : 0;
        const dRaw = Number(x && x.d) || 0;
        const d = dRaw > 0 ? dRaw : 0;
        const boost = x && Number.isFinite(x.boost) ? x.boost : 1;
        const lw = e * (0.5 ** (d / longH)) * boost;
        longW[i] = lw;
        L += lw;
        const sw = !x || x.saved || x.marked || bulk.has(i) ? 0 : e * (0.5 ** (d / shortH)) * boost;
        shortW[i] = sw;
        S += sw;
      }
      if (!(L > 0) || !(S > minShortMass)) return longW;
      const excess = S - minShortMass;
      const gamma = maxShortShare * ((excess * excess) / (excess * excess + halfSat * halfSat));
      const scale = L / S;
      const out = new Array(n);
      for (let i = 0; i < n; i++) out[i] = (1 - gamma) * longW[i] + gamma * scale * shortW[i];
      return out;
    },

    // (REV 136) The profile's genre distribution for calibration (Steck, RecSys 2018): each title's weight split evenly
    // across its genres, normalized, genres under `minShare` dropped and the rest normalized again
    tasteGenreDist(weightedItems, minShare = 0.03) {
      const acc = new Map();
      for (const x of weightedItems || []) {
        const w = Number(x && x.weight) || 0;
        const gs = x && Array.isArray(x.genres) ? x.genres : [];
        if (!(w > 0) || !gs.length) continue;
        const each = w / gs.length;
        for (const g of gs) acc.set(g, (acc.get(g) || 0) + each);
      }
      let sum = 0;
      for (const v of acc.values()) sum += v;
      if (!(sum > 0)) return new Map();
      const kept = new Map();
      let keptSum = 0;
      for (const [g, v] of acc) {
        const p = v / sum;
        if (p >= minShare) { kept.set(g, p); keptSum += p; }
      }
      if (!(keptSum > 0)) return new Map();
      for (const [g, p] of kept) kept.set(g, p / keptSum);
      return kept;
    },

    // =========================================================================
    // RecSys v3: Multi-Interest Taste, Negative Contrast, Decayed Fatigue,
    // Explicit Feedback, Anti-Popularity Quality & Unified Slate Optimization
    // (Formalized in vera/proofs/RecommendationSpec.lean, Sections 8–12)
    // =========================================================================

    // (RecommendationSpec.lean, Section 9: ExplicitSignal)
    tasteIsExplicitDisliked(rec) {
      const d = Number(rec && rec.dislikedAt) || 0;
      if (!(d > 0)) return false;
      const l = Number(rec && rec.likedAt) || 0;
      const c = Number(rec && rec.clearedDislikeAt) || 0;
      return d > c && l <= d;
    },
    tasteIsExplicitLiked(rec) {
      const l = Number(rec && rec.likedAt) || 0;
      if (!(l > 0)) return false;
      const d = Number(rec && rec.dislikedAt) || 0;
      return d < l && (Number(rec.clearedLikeAt) || 0) < l;
    },

    // (RecommendationSpec.lean, Section 9: decayedImpressionAdjMilli)
    // 14-day hyperbolic half-life decay on passive Home impressions so recently seen cards rotate
    // while older impressions naturally resurface.
    tasteDecayedImpressionAdjMilli(seen, opens, ageDays) {
      const o = Math.max(0, Math.floor(Number(opens) || 0));
      if (o > 0) return 0;
      const s = Math.max(0, Math.floor(Number(seen) || 0));
      const base = s >= 5 ? 240 : s === 4 ? 160 : s === 3 ? 80 : 0;
      if (!base) return 0;
      const d = Math.max(0, Math.floor(Number(ageDays) || 0));
      const decayMilli = Math.floor(14000 / (14 + d));
      return -Math.floor((base * decayMilli) / 1000);
    },

    // RecSys v3 time-aware signal adjustment in [-0.5, +0.25]: combines explicit like/dislike,
    // dismissal, early bounce, trailer/dwell interest, and time-decayed passive impressions.
    tasteSignalAdjAt(rec, now = Date.now()) {
      if (!rec) return 0;
      if (this.tasteIsExplicitDisliked(rec) || this.tasteSignalActivelyDismissed(rec)) return -0.5;
      if (this.tasteIsExplicitLiked(rec)) return 0.22;
      const seen = Number(rec.seen) || 0;
      const opens = Number(rec.opens) || 0;
      const dwell = Number(rec.dwellMs) || 0;
      const bouncedAt = Number(rec.bouncedAt) || 0;
      const trailerAt = Number(rec.trailerAt) || 0;
      if (bouncedAt > 0 && bouncedAt >= (Number(rec.qualifyingDwellAt) || 0)) return -0.16;
      if (dwell >= 5000) return trailerAt > 0 ? 0.12 : 0.08;
      if (trailerAt > 0 && now - trailerAt <= 30 * 86400000) return 0.09;
      if (opens >= 1 && dwell < 2500) return -0.10;
      if (opens === 0 && seen >= 3) {
        const seenAt = Number(rec.seenAt) || 0;
        const ageDays = seenAt > 0 ? Math.max(0, (now - seenAt) / 86400000) : 0;
        return this.tasteDecayedImpressionAdjMilli(seen, opens, ageDays) / 1000;
      }
      return 0;
    },

    // (RecommendationSpec.lean, Section 8: negativeContrastMilli)
    // Damped negative taste multiplier in [0.60, 1.00]: softens features associated with dropped,
    // dismissed, hidden, disliked or repeatedly passed-over titles without nuking loved genres.
    TASTE_NEG_FLOOR_MILLI: 600,
    tasteNegativeContrastMilli(posMilli, negMilli) {
      const n = Math.max(0, Math.floor(Number(negMilli) || 0));
      if (n === 0) return 1000;
      const p = Math.max(0, Math.floor(Number(posMilli) || 0));
      const pen = Math.min(1000 - this.TASTE_NEG_FLOOR_MILLI, Math.floor((400 * n) / (n + p + 200)));
      return 1000 - pen;
    },
    tasteNegativeContrast(pos, neg) {
      return this.tasteNegativeContrastMilli(Math.round(Math.max(0, Number(pos) || 0) * 1000), Math.round(Math.max(0, Number(neg) || 0) * 1000)) / 1000;
    },

    // (RecommendationSpec.lean, Section 8: clusterFitMax)
    tasteClusterFitMax(scores) {
      let m = 0;
      for (const s of scores || []) {
        const v = Number(s) || 0;
        if (v > m) m = v;
      }
      return m;
    },

    // All non-English languages with at least `minShare` (default 12%) of viewer taste, sorted desc.
    // Replaces single-language `tasteTopNonEn` blind spot for multilingual viewers.
    tasteLanguageShares(langs, total, minShare = 0.12) {
      if (!langs || !(total > 0)) return [];
      const entries = typeof langs.entries === "function" ? [...langs.entries()] : Object.entries(langs);
      return entries
        .filter(([lg, w]) => lg && lg !== "en" && w > 0 && w / total >= minShare)
        .sort((a, b) => b[1] - a[1])
        .map(([lang, w]) => ({ lang, share: w / total }));
    },

    // Weighted genre co-occurrence pairs (`"g1:g2"` where g1 < g2) lifted by pair IDF:
    // rewards exact sub-genre intersections (e.g. Drama+Sci-Fi) over bare generic Drama.
    tasteGenrePairs(weightedItems, type = "movie") {
      const pairs = new Map();
      let total = 0;
      for (const x of weightedItems || []) {
        const w = Number(x && x.weight) || 0;
        const gs = x && Array.isArray(x.genres) ? x.genres : [];
        if (!(w > 0) || gs.length < 2) continue;
        total += w;
        const uniq = [...new Set(gs.map(Number).filter((g) => Number.isInteger(g) && g > 0))].sort((a, b) => a - b);
        const norm = uniq.length > 2 ? 1 / ((uniq.length * (uniq.length - 1)) / 2) : 1;
        for (let i = 0; i < uniq.length; i++) {
          for (let j = i + 1; j < uniq.length; j++) {
            const k = `${uniq[i]}:${uniq[j]}`;
            const pairIdf = this.tasteGenreIdf(uniq[i], type) * this.tasteGenreIdf(uniq[j], type);
            pairs.set(k, (pairs.get(k) || 0) + w * norm * pairIdf);
          }
        }
      }
      const out = new Map();
      if (!(total > 0)) return out;
      for (const [k, v] of pairs) out.set(k, v / total);
      return out;
    },

    // Weighted release-era profile (mean year + clamped std) for subtle era affinity [0.88, 1.10].
    tasteEraProfile(weightedItems) {
      let sumW = 0, sumY = 0;
      const pts = [];
      for (const x of weightedItems || []) {
        const w = Number(x && x.weight) || 0;
        const y = Number(x && x.year) || 0;
        if (!(w > 0) || y < 1920 || y > 2035) continue;
        sumW += w;
        sumY += w * y;
        pts.push([w, y]);
      }
      if (!(sumW > 0) || pts.length < 3) return null;
      const mean = sumY / sumW;
      let varSum = 0;
      for (const [w, y] of pts) varSum += w * (y - mean) * (y - mean);
      const std = Math.min(25, Math.max(7, Math.sqrt(varSum / sumW)));
      return { mean, std };
    },

    tasteEraFit(year, eraProfile) {
      if (!eraProfile) return 1;
      const y = Number(year) || 0;
      if (y < 1920 || y > 2035) return 1;
      const z = Math.abs(y - eraProfile.mean) / eraProfile.std;
      return 0.88 + 0.22 * Math.exp(-0.5 * z * z);
    },

    // Multi-Interest Taste Clustering (PinnerSage / ComiRec-inspired):
    // Partitions weighted watched/saved titles into 1..maxClusters distinct taste clusters over
    // IDF genres + language + tags/networks so diverse viewers (e.g. Korean Thrillers + Cozy Anime)
    // match each interest cleanly instead of averaging into a blurred centroid.
    tasteBuildClusters(weightedItems, type = "movie", { maxClusters = 4, minClusterShare = 0.09, mergeSim = 0.38 } = {}) {
      const items = (weightedItems || [])
        .filter((x) => x && Number(x.weight) > 0 && Array.isArray(x.genres) && x.genres.length)
        .map((x) => {
          const vec = new Map();
          let normSq = 0;
          const addF = (k, val) => {
            if (!(val > 0)) return;
            const prev = vec.get(k) || 0;
            const next = prev + val;
            vec.set(k, next);
            normSq += next * next - prev * prev;
          };
          for (const g of x.genres) {
            const idf = this.tasteGenreIdf(g, type);
            // Sharper IDF contrast (idf^4.5) in clustering so ubiquitous Drama/Comedy don't collapse distinct interests
            addF(`g:${g}`, Math.pow(idf, 4.5));
          }
          if (x.lang) addF(`l:${x.lang}`, x.lang === "en" ? 0.18 : 1.65);
          if (Array.isArray(x.tags)) {
            for (const tg of x.tags.slice(0, 6)) {
              const low = String(tg || "").toLowerCase().trim();
              if (low) addF(`t:${low}`, 0.55);
            }
          }
          if (x.net) addF(`n:${String(x.net).toLowerCase().trim()}`, 0.7);
          const norm = Math.sqrt(normSq) || 1;
          return { ...x, vec, norm };
        })
        .sort((a, b) => b.weight - a.weight);
      if (!items.length) return [];
      const totalMass = items.reduce((a, x) => a + x.weight, 0);
      if (!(totalMass > 0)) return [];

      const cosine = (vecA, normA, vecB, normB) => {
        if (!(normA > 0) || !(normB > 0)) return 0;
        let dot = 0;
        const [small, big] = vecA.size <= vecB.size ? [vecA, vecB] : [vecB, vecA];
        for (const [k, v] of small) {
          const bv = big.get(k);
          if (bv) dot += v * bv;
        }
        return dot / (normA * normB);
      };

      const clusters = [];
      const recomputeCentroid = (c) => {
        const centroid = new Map();
        for (const it of c.items) {
          for (const [k, v] of it.vec) centroid.set(k, (centroid.get(k) || 0) + v * it.weight);
        }
        let sq = 0;
        for (const v of centroid.values()) sq += v * v;
        c.centroid = centroid;
        c.cNorm = Math.sqrt(sq) || 1;
      };

      for (const it of items) {
        let best = null, bestSim = -1;
        for (const c of clusters) {
          const sim = cosine(it.vec, it.norm, c.centroid, c.cNorm);
          if (sim > bestSim) { bestSim = sim; best = c; }
        }
        if (best && (bestSim >= mergeSim || clusters.length >= maxClusters)) {
          best.items.push(it);
          best.mass += it.weight;
          recomputeCentroid(best);
        } else {
          const c = { items: [it], mass: it.weight, centroid: new Map(), cNorm: 1 };
          recomputeCentroid(c);
          clusters.push(c);
        }
      }

      // Fold tiny noise clusters (< minClusterShare) into their closest major cluster so a one-off watch
      // never forms a high-mass cluster on its own.
      clusters.sort((a, b) => b.mass - a.mass);
      while (clusters.length > 1 && clusters[clusters.length - 1].mass / totalMass < minClusterShare) {
        const tiny = clusters.pop();
        let best = clusters[0], bestSim = -1;
        for (const c of clusters) {
          const sim = cosine(tiny.centroid, tiny.cNorm, c.centroid, c.cNorm);
          if (sim > bestSim) { bestSim = sim; best = c; }
        }
        best.items.push(...tiny.items);
        best.mass += tiny.mass;
        recomputeCentroid(best);
        clusters.sort((a, b) => b.mass - a.mass);
      }

      return clusters.map((c, idx) => {
        const genres = new Map(), langs = new Map(), tags = new Map(), nets = new Map(), creators = new Map();
        let cTotal = 0;
        for (const it of c.items) {
          cTotal += it.weight;
          for (const g of it.genres) genres.set(g, (genres.get(g) || 0) + it.weight);
          if (it.lang) langs.set(it.lang, (langs.get(it.lang) || 0) + it.weight);
          if (Array.isArray(it.tags)) {
            for (const tg of it.tags) {
              const low = String(tg || "").toLowerCase().trim();
              if (low) tags.set(low, (tags.get(low) || 0) + it.weight);
            }
          }
          if (it.net) {
            const nl = String(it.net).toLowerCase().trim();
            if (nl) nets.set(nl, (nets.get(nl) || 0) + it.weight);
          }
          if (Array.isArray(it.creators)) {
            for (const cr of it.creators) {
              const id = Array.isArray(cr) ? cr[0] : cr;
              if (id) creators.set(id, (creators.get(id) || 0) + it.weight);
            }
          }
        }
        const genreScores = this.tasteGenreScores(genres, cTotal, type);
        const topGenres = [...genres.entries()]
          .map(([g, w]) => [g, w * this.tasteGenreIdf(g, type)])
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([g]) => g);
        const topLangEntry = [...langs.entries()].sort((a, b) => b[1] - a[1])[0];
        const topLang = topLangEntry && topLangEntry[1] / cTotal >= 0.45 ? topLangEntry[0] : "";
        const anchorNames = c.items.filter((x) => !x.saved && x.name).slice(0, 3).map((x) => x.name);
        return {
          id: idx,
          itemIds: c.items.map((x) => x.id),
          mass: c.mass,
          share: c.mass / totalMass,
          total: cTotal,
          genres,
          genreScores,
          topGenres,
          langs,
          topLang,
          tags,
          nets,
          creators,
          era: this.tasteEraProfile(c.items),
          anchorNames,
        };
      });
    },

    // Anti-popularity-bias Bayesian quality score: rewards strong ratings & credibility without letting
    // mega-blockbuster popularity drown out acclaimed hidden gems.
    tasteQualityScore(r, prior = 300, { ignorePop = false } = {}) {
      const v = Number(r && r[6]) || 0;
      const n = Number(r && r[7]) || 0;
      const pop = Number(r && r[8]) || 0;
      const rating = (v * n + 6.5 * prior) / (n + prior);
      const q = Math.min(1.32, Math.max(0.15, (rating - 5) / 2.5));
      // Saturated anti-popularity curve (flat above pop=55) + gentle rating exponent (1.3):
      // rewards credible acclaim without letting mega-blockbusters or minor rating spread drown out taste matches.
      const junkPen = !ignorePop && pop < 4 && n < 30 ? 0.45 : 1;
      const popFactor = ignorePop ? 1 : Math.pow((2 + Math.min(55, Math.max(0, pop))) / 57, 0.65);
      return Math.pow(q, 1.3) * popFactor * junkPen;
    },

    // Multi-Interest Candidate Fit: takes peak cluster affinity (`tasteClusterFitMax`) blended with
    // global profile + genre pairs + era + multi-DB tags/network/creators + damped negative contrast.
    tasteMultiInterestFit(r, {
      clusters = [],
      genreScores = null,
      genrePairs = null,
      langs = null,
      total = 0,
      era = null,
      tagEntry = null,
      creatorWeights = null,
      netWeights = null,
      tagWeights = null,
      negGenres = null,
      negLangs = null,
      posGenres = null,
      posLangs = null,
      type = "movie",
    } = {}) {
      const gs = Array.isArray(r && r[3]) ? r[3] : [];
      const lang = (r && r[9]) || "";
      const year = r && r[4] && /^\d{4}/.test(r[4]) ? Number(r[4].slice(0, 4)) : 0;

      // IDF-weighted mean genre affinity: lifts distinctive sub-genres over ubiquitous umbrella genres
      // without biasing 3-genre titles over 2-genre matches.
      const genreCosine = (scoreMap) => {
        if (!gs.length || !scoreMap) return 0.1;
        let dot = 0;
        for (const g of gs) {
          const w = scoreMap.get(g) || 0;
          if (w > 0) {
            const idf = this.tasteGenreIdf(g, type);
            dot += w * Math.pow(idf, 2.5);
          }
        }
        return dot / gs.length;
      };
      // Smooth monotone language affinity: fair across bilingual/multilingual histories without letting
      // a minority language outscore a majority language.
      const langFactor = (lMap, lTotal) => {
        if (!lang || !(lTotal > 0) || !lMap || !lMap.size) return 1;
        const share = (lMap.get(lang) || 0) / lTotal;
        return 0.74 + 0.48 * Math.min(1, Math.pow(Math.max(0, share) / 0.35, 0.55));
      };

      const gfGlobal = total ? genreCosine(genreScores) : 0.1;
      const lfGlobal = langFactor(langs, total);
      let globalFit = (0.05 + gfGlobal) ** 2 * lfGlobal;

      // Multi-interest max-cluster fit
      let bestClusterId = 0;
      let peakClusterFit = 0;
      if (clusters.length) {
        const clusterFits = [];
        for (const c of clusters) {
          const cgf = c.total ? genreCosine(c.genreScores) : 0.08;
          const clf = langFactor(c.langs, c.total);
          // Mild cluster-mass factor so major clusters edge out tiny ones on ties,
          // while secondary clusters still shine cleanly on their own matches.
          const cf = (0.05 + cgf) ** 2 * clf * (0.80 + 0.20 * Math.pow(Math.max(0.01, c.share), 0.35));
          clusterFits.push(cf);
          if (cf > peakClusterFit) { peakClusterFit = cf; bestClusterId = c.id; }
        }
        peakClusterFit = this.tasteClusterFitMax(clusterFits);
      }

      let score = clusters.length > 1
        ? 0.72 * peakClusterFit + 0.28 * globalFit
        : (clusters.length === 1 ? 0.55 * peakClusterFit + 0.45 * globalFit : globalFit);

      // Genre-pair co-occurrence lift (rewards specific intersections like Sci-Fi+Mystery over bare Drama)
      let matchedPair = false;
      if (genrePairs && genrePairs.size && gs.length >= 2) {
        let bestPair = 0;
        const uniq = [...new Set(gs.map(Number).filter((g) => Number.isInteger(g) && g > 0))].sort((a, b) => a - b);
        for (let i = 0; i < uniq.length; i++) {
          for (let j = i + 1; j < uniq.length; j++) {
            const pv = genrePairs.get(`${uniq[i]}:${uniq[j]}`) || 0;
            if (pv > bestPair) bestPair = pv;
          }
        }
        if (bestPair > 0.03) {
          matchedPair = true;
          score *= 1 + Math.min(0.08, bestPair * 0.3);
        }
      }

      // Release-era fit
      const bestCluster = clusters[bestClusterId] || null;
      score *= this.tasteEraFit(year, (bestCluster && bestCluster.era) || era);

      // Tag, network/studio, and creator/director affinity (when cached in veraTags)
      let matchedCreator = "", matchedNet = "", matchedTag = "";
      if (tagEntry) {
        if (creatorWeights && creatorWeights.size && Array.isArray(tagEntry.creators)) {
          let bestCW = 0;
          for (const cr of tagEntry.creators) {
            const cid = Array.isArray(cr) ? cr[0] : cr;
            const cw = creatorWeights.get(cid) || 0;
            if (cw > bestCW) { bestCW = cw; matchedCreator = Array.isArray(cr) ? (cr[1] || "") : ""; }
          }
          if (bestCW > 0) score *= 1 + Math.min(0.32, bestCW * 0.65);
        }
        if (netWeights && netWeights.size && tagEntry.net) {
          const nw = netWeights.get(String(tagEntry.net).toLowerCase().trim()) || 0;
          if (nw > 0) {
            matchedNet = tagEntry.net;
            score *= 1 + Math.min(0.16, nw * 0.45);
          }
        }
        if (tagWeights && tagWeights.size && Array.isArray(tagEntry.tags)) {
          let tagOverlap = 0, topTW = 0;
          for (const tg of tagEntry.tags) {
            const tw = tagWeights.get(String(tg || "").toLowerCase().trim()) || 0;
            if (tw > 0) {
              tagOverlap += tw;
              if (tw > topTW) { topTW = tw; matchedTag = tg; }
            }
          }
          if (tagOverlap > 0) score *= 1 + Math.min(0.24, tagOverlap * 0.45);
        }
      }

      // Damped negative taste contrast (Lean-proved bounds [0.60, 1.00])
      if (negGenres && negGenres.size && gs.length) {
        let negSum = 0, posSum = 0;
        for (const g of gs) {
          negSum += negGenres.get(g) || 0;
          posSum += (posGenres && posGenres.get(g)) || 0;
        }
        if (negSum > 0) score *= this.tasteNegativeContrast(posSum / gs.length, negSum / gs.length);
      }
      if (negLangs && negLangs.size && lang) {
        const nl = negLangs.get(lang) || 0;
        if (nl > 0) score *= this.tasteNegativeContrast((posLangs && posLangs.get(lang)) || 0, nl);
      }

      return { score, clusterId: bestClusterId, matchedPair, matchedCreator, matchedNet, matchedTag };
    },

    // Unified Listwise Slate Optimizer (Steck KL Calibration + Multi-Interest Cluster Coverage +
    // Sliding-Window MMR Diversity + Hard Franchise Cap + Top-K-Protected Exploration Slots).
    // Shared across deterministic For You, AI Decisions/Chat For You, New For You, Billboard, and Moods.
    tasteOptimizeSlate(items, {
      targetGenreDist = null,
      clusters = [],
      multiLangs = [],
      watchedStems = null,
      limit = 40,
      klLambda = 0.34,
      clusterLambda = 0.18,
      langLambda = 0.22,
      mmrLambda = 0.08,
      seedPenalty = 0.06,
      stemPenalty = 0.35,
      exploreSlots = 0,
      exploreProtectK = 3,
      enforceFranchiseCap = true,
      nameOf = (x) => (x && x.r ? x.r[1] : ""),
      genresOf = (x) => (x && x.r && Array.isArray(x.r[3]) ? x.r[3] : (x && Array.isArray(x.genres) ? x.genres : [])),
      langOf = (x) => (x && x.r ? (x.r[9] || "") : (x && x.lang) || ""),
    } = {}) {
      if (!Array.isArray(items) || items.length <= 1) return items || [];
      const n = Math.min(limit, items.length);
      const fr = enforceFranchiseCap
        ? this.tasteFranchises(items.map(nameOf), watchedStems)
        : null;
      let maxRel = 0;
      for (const item of items) {
        const v = Math.max(0, Number(item && item.rel) || 0);
        if (v > maxRel) maxRel = v;
      }
      const normDiv = maxRel > 0 ? maxRel : 1;
      const pool = items.map((item, idx) => {
        const name = nameOf(item);
        const genres = genresOf(item);
        const rawRel = Math.max(0, Number(item && item.rel) || 0);
        return {
          item,
          idx,
          rel: rawRel / normDiv,
          genres,
          lang: langOf(item),
          stem: this.tasteStem(name),
          frKey: fr ? fr.key(name) : null,
          clusterId: Number.isInteger(item && item.clusterId) ? item.clusterId : 0,
          primarySeed: (item && item.primarySeed) || null,
          isExplore: !!(item && item.isExplore),
        };
      });

      const hasCal = !!(targetGenreDist && targetGenreDist.size >= 2 && klLambda > 0);
      const calAlpha = 0.01;
      const targetGs = hasCal ? [...targetGenreDist.keys()] : [];
      const targetPs = hasCal ? targetGs.map((g) => targetGenreDist.get(g)) : [];
      const targetIdx = new Map(targetGs.map((g, idx) => [g, idx]));
      const calArr = new Float64Array(targetGs.length);
      const baseTerms = new Float64Array(targetGs.length);
      const klDistArr = (arr, countTotal) => {
        let kl = 0;
        for (let j = 0; j < targetPs.length; j++) {
          const p = targetPs[j];
          const q = countTotal > 0 ? arr[j] / countTotal : 0;
          const qTilde = (1 - calAlpha) * q + calAlpha * p;
          kl += p * Math.log(p / qTilde);
        }
        return kl;
      };
      if (hasCal) {
        for (const c of pool) {
          if (!c.genres.length) continue;
          const share = 1 / c.genres.length;
          const acc = new Map();
          for (const g of c.genres) {
            const j = targetIdx.get(g);
            if (j !== undefined) acc.set(j, (acc.get(j) || 0) + share);
          }
          if (acc.size) c.calDeltas = [...acc.entries()];
        }
      }
      const sortedRels = pool.map((c) => c.rel).sort((a, b) => b - a);
      const relFloor = sortedRels.length ? Math.max(0, 0.35 * (sortedRels[Math.min(n, sortedRels.length) - 1] || 0)) : 0;
      const hasClusters = clusters.length > 1 && clusterLambda > 0;
      const targetLangShare = new Map((multiLangs || []).map((x) => [x.lang, x.share]));
      const hasLangCal = targetLangShare.size > 0 && langLambda > 0;
      const jaccard = (a, b) => {
        if (!a.length || !b.length) return 0;
        let inter = 0;
        for (const g of a) if (b.includes(g)) inter++;
        return inter / (a.length + b.length - inter);
      };

      // Choose explore slot positions spaced organically after `exploreProtectK` (never displacing 0..exploreProtectK-1)
      const explorePos = new Set();
      if (exploreSlots > 0 && n > exploreProtectK) {
        const span = n - exploreProtectK;
        const step = Math.max(5, Math.floor(span / exploreSlots));
        for (let e = 0; e < exploreSlots; e++) {
          const pos = exploreProtectK + Math.min(span - 1, Math.floor(step * (e + 0.7)));
          if (pos >= exploreProtectK && pos < n) explorePos.add(pos);
        }
      }

      const remaining = pool.slice();
      const picked = [];
      const keptFr = new Map();
      const stemCounts = new Map();
      const seedCounts = new Map();
      const clusterCounts = new Map();
      const langCounts = new Map();
      let calTotal = 0;

      const roomFor = (c) => !fr || c.frKey === null || (keptFr.get(c.frKey) || 0) < fr.cap(c.frKey);

      while (remaining.length && picked.length < n) {
        const slot = picked.length;
        const wantExplore = explorePos.has(slot);
        let bestIdx = -1, bestObj = -Infinity;
        const recent = picked.slice(-4);
        const recentStems = picked.slice(-3).map((x) => x.stem).filter(Boolean);
        const klCurrent = hasCal && slot > 0 ? klDistArr(calArr, calTotal) : 0;
        const nextTotal = calTotal + 1;
        let baseNextKl = 0;
        if (hasCal && slot > 0) {
          for (let j = 0; j < targetPs.length; j++) {
            const p = targetPs[j];
            const q = calArr[j] / nextTotal;
            const qTilde = (1 - calAlpha) * q + calAlpha * p;
            const term = p * Math.log(p / qTilde);
            baseTerms[j] = term;
            baseNextKl += term;
          }
        }

        // Hoist O(N) eligibility check out of the inner candidate loop.
        // Protected top-K slots (slot < exploreProtectK) always rank purely on merit (never demoting a
        // merited candidate just because it is exploration-eligible), while reserved explore slots
        // (explorePos, always >= exploreProtectK) promote remaining exploration picks (RecommendationSpec.lean, insertExplore_preserves_prefix).
        const hasEligibleExplore = wantExplore && remaining.some((c) => c.isExplore && roomFor(c));

        for (let i = 0; i < remaining.length; i++) {
          const c = remaining[i];
          if (!roomFor(c)) continue;
          if (hasEligibleExplore && !c.isExplore) continue;

          let obj = c.rel;

          // Scale-invariant soft-hinge Steck marginal KL calibration (gated by relFloor so weak junk never gains):
          // gentle when already well-calibrated (kl <= 0.04) and full marginal strength when miscalibration drifts.
          if (hasCal && slot > 0 && c.genres.length) {
            let klc = baseNextKl;
            if (c.calDeltas) {
              for (let d = 0; d < c.calDeltas.length; d++) {
                const j = c.calDeltas[d][0];
                const p = targetPs[j];
                const q = (calArr[j] + c.calDeltas[d][1]) / nextTotal;
                const qTilde = (1 - calAlpha) * q + calAlpha * p;
                klc += p * Math.log(p / qTilde) - baseTerms[j];
              }
            }
            const kl = c.rel >= relFloor ? klc : Math.max(klCurrent, klc);
            const rawDelta = kl - klCurrent;
            const excessDelta = Math.max(0, kl - 0.04) - Math.max(0, klCurrent - 0.04);
            const klDelta = Math.min(nextTotal, 16) * (0.25 * rawDelta + 0.75 * excessDelta);
            obj = (1 - klLambda) * obj - klLambda * Math.max(-2.5, Math.min(0.45, klDelta));
          }

          // Multi-interest cluster proportional coverage lift
          if (hasClusters && c.rel >= relFloor) {
            const cl = clusters[c.clusterId];
            if (cl) {
              const curShare = slot > 0 ? (clusterCounts.get(c.clusterId) || 0) / slot : 0;
              const deficit = cl.share - curShare;
              if (deficit > 0) obj += clusterLambda * Math.min(0.6, deficit);
              else if (deficit < -0.18) obj -= clusterLambda * 0.45 * Math.min(0.6, -deficit);
            }
          }

          // Bilingual / multilingual proportional coverage (so a 23% Spanish viewer gets ~20-25% Spanish picks!)
          if (hasLangCal && c.lang && targetLangShare.has(c.lang)) {
            const wantL = targetLangShare.get(c.lang);
            const curL = slot > 0 ? (langCounts.get(c.lang) || 0) / slot : 0;
            const lDeficit = wantL - curL;
            if (lDeficit > 0) obj += langLambda * Math.min(1.0, lDeficit / Math.max(0.12, wantL));
          }

          // Sliding-window MMR diversity + franchise spacing + seed concentration
          if (c.stem) {
            const sc = stemCounts.get(c.stem) || 0;
            if (sc > 0) obj -= stemPenalty * sc;
            if (recentStems.includes(c.stem)) obj -= stemPenalty * 0.8;
          }
          if (c.primarySeed) {
            const ps = seedCounts.get(c.primarySeed) || 0;
            if (ps > 0) obj -= Math.min(0.18, seedPenalty * ps);
          }
          if (recent.length && mmrLambda > 0) {
            let maxSim = 0;
            for (const p of recent) {
              const sim = jaccard(c.genres, p.genres);
              if (sim > maxSim) maxSim = sim;
            }
            obj -= mmrLambda * maxSim;
          }

          if (obj > bestObj) { bestObj = obj; bestIdx = i; }
        }

        if (bestIdx < 0) break;
        const [chosen] = remaining.splice(bestIdx, 1);
        picked.push(chosen);
        if (fr && chosen.frKey !== null) keptFr.set(chosen.frKey, (keptFr.get(chosen.frKey) || 0) + 1);
        if (chosen.stem) stemCounts.set(chosen.stem, (stemCounts.get(chosen.stem) || 0) + 1);
        if (chosen.primarySeed) seedCounts.set(chosen.primarySeed, (seedCounts.get(chosen.primarySeed) || 0) + 1);
        clusterCounts.set(chosen.clusterId, (clusterCounts.get(chosen.clusterId) || 0) + 1);
        if (chosen.lang) langCounts.set(chosen.lang, (langCounts.get(chosen.lang) || 0) + 1);
        if (hasCal && chosen.genres.length) {
          if (chosen.calDeltas) {
            for (let d = 0; d < chosen.calDeltas.length; d++) {
              calArr[chosen.calDeltas[d][0]] += chosen.calDeltas[d][1];
            }
          }
          calTotal += 1;
        }
      }

      return picked.map((p) => p.item);
    },

    // Compact recommendation provenance label (<= 56 chars)
    tasteExplainPick({
      seedName = "",
      matchedCreator = "",
      matchedNet = "",
      matchedTag = "",
      isFresh = false,
      isGem = false,
      isExplore = false,
      genreName = "",
    } = {}) {
      const clean = (s, max = 28) => String(s || "").replace(/\s+/g, " ").trim().slice(0, max);
      if (matchedCreator) return `From ${clean(matchedCreator, 30)}`;
      if (isFresh && genreName) return `New in ${clean(genreName, 24)}`;
      if (isGem && genreName) return `Hidden gem · ${clean(genreName, 22)}`;
      if (seedName) return `Because you watched ${clean(seedName, 30)}`;
      if (matchedNet) return `More from ${clean(matchedNet, 26)}`;
      if (isExplore && genreName) return `Fresh pick · ${clean(genreName, 22)}`;
      if (matchedTag) return `Matches ${clean(matchedTag, 26)}`;
      if (genreName) return `Top pick in ${clean(genreName, 24)}`;
      return "";
    },
  };
}
