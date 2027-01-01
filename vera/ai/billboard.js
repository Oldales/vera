// Vera: Billboard AI (from the old vera/ai.js): the poster text check (a vision question per poster, cached per
// file path) and the curated Billboard order (fit-gated recency, rated titles kept, franchise spacing), with a
// six-hour cache per viewer. OpenRouter only through deps.client (vera/ai/openrouter.js); deps.fetch loads posters.
import { aiStem, aiCalibrateDecisions, aiAnchoredCalibrate, aiFormatTasteLines } from "./scoring.js";

export function createBillboardAi(deps = {}) {
  const client = deps.client;
  if (!client) throw new Error("createBillboardAi: deps.client (vera/ai/openrouter.js) is required");
  const hasFetch = () => typeof deps.fetch === "function" || typeof fetch === "function";
  const doFetch = (url, init) => (typeof deps.fetch === "function" ? deps.fetch(url, init) : fetch(url, init));
  return {
    POSTER_CACHE_TTL: 30 * 86400000,
    POSTER_CACHE_MAX: 600,
    POSTER_BATCH_MAX: 4,
    BILLBOARD_CACHE_TTL: 6 * 3600e3,
    BILLBOARD_CACHE_MAX: 20,
    BILLBOARD_AI_POOL: 40,

    // Encode a TMDB w342 poster image to a base64 data URL (342x513 = 175k px, fits Jev/Perplexity/Clef/Liquid limits).
    // Validates Content-Type, JPEG/PNG magic bytes, and size so WebP or captive-portal HTML never poisons a batch.
    async fetchPosterDataUrl(path, deadline) {
      const left = deadline - Date.now();
      if (left < 600 || !hasFetch()) return null;
      const url = "https://image.tmdb.org/t/p/w342" + path;
      const init = {};
      if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") init.signal = AbortSignal.timeout(Math.min(left, 3500));
      const r = await Promise.resolve().then(() => doFetch(url, init)).catch(() => null);
      if (!r || !r.ok) return null;
      const rawType = String((r.headers && typeof r.headers.get === "function" && r.headers.get("content-type")) || "").split(";")[0].trim().toLowerCase();
      if (rawType && rawType !== "image/jpeg" && rawType !== "image/jpg" && rawType !== "image/png") return null;
      if (typeof r.arrayBuffer !== "function") return null;
      const buf = await r.arrayBuffer().catch(() => null);
      if (!buf || buf.byteLength < 4 || buf.byteLength > 2 * 1024 * 1024) return null;
      const bytes = new Uint8Array(buf);
      const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
      const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
      if (!isJpeg && !isPng) return null;
      const mime = isPng ? "image/png" : "image/jpeg";
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      }
      const b64 = typeof btoa === "function" ? btoa(bin) : (typeof Buffer !== "undefined" ? Buffer.from(bytes).toString("base64") : "");
      return b64 ? `data:${mime};base64,${b64}` : null;
    },

    // Domain Adapter 3 (Phase 2): Billboard multimodal poster text check
    // Uses configured Decisions model when image-capable (e.g. typesafe/jev-1.14, perplexity/pplx-decider-v1.3:free),
    // falls back to pplx-decider-v1.3:free (for text-only :free models) or DEFAULT_MODEL (jev-1.14) for paid text-only
    // decision models, or uses Chat vision for chat models.
    // Returns { paths: string[], complete: boolean, visionFailed?: boolean }.
    async checkBillboardPosters(titleInfo, paths, { deadline = Date.now() + 25000, maxKeep = 4 } = {}) {
      if (!Array.isArray(paths) || !paths.length) return { paths: [], complete: true };
      if (!client.posterCheckEnabled()) return { paths: paths.slice(0, maxKeep), complete: true };
      const now = Date.now();
      const store = client.readStore("vera.posterText", 1);
      const verdicts = new Map();
      const uncached = [];
      for (const p of paths) {
        const cur = store.items[p];
        if (cur && now - Number(cur.at || 0) <= this.POSTER_CACHE_TTL && (cur.v === 0 || cur.v === 1 || cur.v === 2)) {
          verdicts.set(p, cur.v);
        } else {
          uncached.push(p);
        }
      }
      // Fast path: already have enough cached clean (tier 0) posters — zero network calls needed
      const cachedClean = paths.filter((p) => verdicts.get(p) === 0);
      if (cachedClean.length >= maxKeep) return { paths: cachedClean.slice(0, maxKeep), complete: true };

      let anyFailed = false, lastReason = "";

      if (uncached.length) {
        const key = client.key();
        const configured = client.model();
        const useDecisions = await client.isDecisionModel(configured);
        let useModel = configured;
        if (useDecisions && !(await client.isDecisionVisionModel(configured))) {
          useModel = /:free$/i.test(configured) ? "perplexity/pplx-decider-v1.3:free" : client.DEFAULT_MODEL;
        }
        const lane = /:free$/i.test(useModel) ? "decisionsFree" : "vision";
        const safeTitle = client.cleanText((titleInfo && titleInfo.name) || "this title");
        const startedAt = Date.now();
        const activeVisionBr = client.visionBreaker(key, configured) || client.breakerFor(lane, key) || client.cooldownFor(lane, key);
        if (activeVisionBr) {
          anyFailed = true;
          lastReason = activeVisionBr.reason;
        } else {
          // Fetch w342 base64 data URLs in parallel (up to 6 tiny JPEGs)
          const loaded = await Promise.all(uncached.map(async (p) => ({ path: p, url: await this.fetchPosterDataUrl(p, deadline) })));
          const ready = loaded.filter((x) => !!x.url);
          if (ready.length < uncached.length) { anyFailed = true; lastReason = "image fetch failed"; }
          const newVerdicts = new Map();
          for (let i = 0; i < ready.length; i += this.POSTER_BATCH_MAX) {
            if (paths.filter((p) => verdicts.get(p) === 0).length >= maxKeep) break;
            if (deadline - Date.now() < 800) { anyFailed = true; lastReason = "timeout"; break; }
            const batch = ready.slice(i, i + this.POSTER_BATCH_MAX);
            if (useDecisions) {
              const state = [`Inspect these candidate billboard artwork posters for "${safeTitle}".`];
              const questions = {};
              batch.forEach((item, idx) => {
                state.push(`Poster ${idx + 1}:`);
                state.push({ type: "image_url", image_url: { url: item.url } });
                questions[`p_${idx}`] = {
                  type: "choice",
                  instructions: `Classify Poster ${idx + 1} above for "${safeTitle}". Does it have overlaid graphic text?`,
                  criteria: {
                    clean: "Pure artwork with no overlaid title, logo, tagline, or billing block. Diegetic in-scene text like street signs, neon signs, book covers, or newspapers counts as clean.",
                    credits: "Only a small bottom or top billing block, actor names, or tiny studio mark — no main title or large logo.",
                    title: "Contains an overlaid movie/show title, large logo, tagline, banner, or award laurels.",
                  },
                };
              });
              const res = await client.decide({ key, model: useModel, state, questions, deadline, lane });
              if (!res.ok) {
                anyFailed = true;
                lastReason = res.reason;
                if (res.status === 400) client.tripVisionModelBreaker(configured, res.status, key);
                if (res.status === 400 || res.status === 401 || res.status === 402 || res.status === 404 || res.status === 429) break;
                continue;
              }
              const mapTier = { clean: 0, credits: 1, title: 2 };
              batch.forEach((item, idx) => {
                const ans = res.answers[`p_${idx}`];
                if (ans && ans.type === "choice" && Object.prototype.hasOwnProperty.call(mapTier, ans.choice)) {
                  const tier = mapTier[ans.choice];
                  verdicts.set(item.path, tier);
                  newVerdicts.set(item.path, tier);
                } else {
                  anyFailed = true;
                  lastReason = "unanswered";
                }
              });
            } else {
              const content = [
                {
                  type: "text",
                  text: [
                    `Inspect the ${batch.length} candidate billboard posters for "${safeTitle}" in order.`,
                    "Classify each poster as an integer:",
                    "0 = clean (pure artwork with no overlaid title, logo, tagline, or billing block; diegetic in-scene text like street signs, neon signs, or book covers counts as 0)",
                    "1 = credits (only tiny bottom/top billing block or studio mark, no main title/logo)",
                    "2 = title (overlaid movie/show title, large logo, tagline, banner, or award laurels)",
                    `Return ONLY compact JSON {"v":[...]} with exactly ${batch.length} integers (0, 1, or 2) in order.`,
                  ].join("\n"),
                },
              ];
              batch.forEach((item, idx) => {
                content.push({ type: "text", text: `Poster ${idx + 1}:` });
                content.push({ type: "image_url", image_url: { url: item.url, detail: "low" } });
              });
              const res = await client.chat({
                key,
                model: useModel,
                messages: [{ role: "user", content }],
                deadline,
                maxTokens: 128,
                temperature: 0,
                jsonObject: true,
                reasoning: false,
                lane,
              });
              const arr = res.ok && res.json && Array.isArray(res.json.v) ? res.json.v : null;
              if (!arr || arr.length !== batch.length || !arr.every((x) => x === 0 || x === 1 || x === 2)) {
                anyFailed = true;
                lastReason = res.ok ? "invalid verdicts" : res.reason;
                if (res.status === 400 || res.status === 404) {
                  client.tripVisionModelBreaker(configured, res.status, key);
                  lastReason = "model lacks vision";
                  break;
                }
                if (res.status === 401 || res.status === 402 || res.status === 429) break;
                continue;
              }
              batch.forEach((item, idx) => {
                verdicts.set(item.path, arr[idx]);
                newVerdicts.set(item.path, arr[idx]);
              });
            }
          }
          if (newVerdicts.size) {
            const latest = client.readStore("vera.posterText", 1);
            const ts = Date.now();
            for (const [p, v] of newVerdicts.entries()) latest.items[p] = { at: ts, v };
            client.writeStore("vera.posterText", latest, this.POSTER_CACHE_MAX, this.POSTER_CACHE_TTL);
          }
        }
        client.saveStatus({
          model: useModel,
          mode: useDecisions ? "decisions-vision" : "chat-vision",
          ok: !anyFailed,
          scored: uncached.filter((p) => verdicts.has(p)).length,
          pool: uncached.length,
          ms: Date.now() - startedAt,
          reason: anyFailed ? lastReason : undefined,
        }, "billboard");
      }

      const tier0 = paths.filter((p) => verdicts.get(p) === 0);
      const tier1 = paths.filter((p) => verdicts.get(p) === 1);
      if (tier0.length >= maxKeep || (!anyFailed && tier0.length > 0)) {
        return { paths: tier0.slice(0, maxKeep), complete: true };
      }
      if (!anyFailed) {
        if (tier1.length > 0) return { paths: tier1.slice(0, maxKeep), complete: true };
        // Every candidate had overlaid title/logo text (tier 2) -> fall back to clean backdrop
        return { paths: [], complete: true };
      }
      // Transient failure/timeout: return best known (clean -> credits -> unverified) for this open without caching
      const unknown = paths.filter((p) => !verdicts.has(p));
      const fallback = [...tier0, ...tier1, ...unknown].slice(0, maxKeep);
      return { paths: fallback, complete: false, visionFailed: true };
    },

    // Domain Adapter 4 (Phase 3 Stage 1, REV 82): Smarter Recent-Leaning Home Billboard Curation
    // Scores a blended pool of stream-ready recent releases + trending/breakout hits (or acclaimed
    // classics when billboardSource === "rated") against the viewer's zero-TMDB taste snapshot,
    // applying a fit-gated recency bonus so great recent releases shine without weak new titles
    // beating strong matches. Cached 6 h per (viewerId, source, cacheTag) in localStorage.
    billboardCacheKey(viewerId, source = "mixed", stremioId = null, allowAdult = false) {
      // (":nt": made without taste matches, "Match my taste" off)
      const noTaste = typeof client.tasteMatchOff === "function" && client.tasteMatchOff();
      return `${viewerId || "anon"}:${stremioId || ""}:${source || "mixed"}:${client.cacheTag()}${allowAdult ? ":ad" : ""}${noTaste ? ":nt" : ""}`;
    },
    readBillboardCache(viewerId, source = "mixed", stremioId = null, allowAdult = false) {
      if (!client.billboardAiEnabled()) return null;
      const store = client.readStore("vera.billboardAi", 1);
      const hit = store.items[this.billboardCacheKey(viewerId, source, stremioId, allowAdult)];
      if (!hit || !Array.isArray(hit.items) || !hit.items.length) return null;
      if (Date.now() - Number(hit.at || 0) > this.BILLBOARD_CACHE_TTL) return null;
      return hit.items;
    },
    writeBillboardCache(viewerId, source = "mixed", items = [], stremioId = null, expectedKey = null, allowAdult = false) {
      if (!client.billboardAiEnabled() || !Array.isArray(items) || !items.length) return;
      const cacheKey = this.billboardCacheKey(viewerId, source, stremioId, allowAdult);
      if (expectedKey && cacheKey !== expectedKey) return;
      const store = client.readStore("vera.billboardAi", 1);
      store.items[cacheKey] = { at: Date.now(), items };
      client.writeStore("vera.billboardAi", store, this.BILLBOARD_CACHE_MAX, this.BILLBOARD_CACHE_TTL);
    },
    clearBillboardCache(viewerId, stremioId = null) {
      const prefix = stremioId === "*" ? `${viewerId || "anon"}:` : `${viewerId || "anon"}:${stremioId || ""}:`;
      const store = client.readStore("vera.billboardAi", 1);
      let changed = false;
      for (const k of Object.keys(store.items)) {
        if (k.startsWith(prefix)) { delete store.items[k]; changed = true; }
      }
      if (changed) client.writeStore("vera.billboardAi", store, this.BILLBOARD_CACHE_MAX, this.BILLBOARD_CACHE_TTL);
    },
    recencyBoost(dateStr, rawD, source = "mixed", now = Date.now()) {
      if (source === "rated" || !dateStr || rawD < 0.45) return 0;
      const s = String(dateStr).trim();
      let ts = NaN;
      if (/^\d{4}$/.test(s)) {
        const y = Number(s);
        const curY = new Date(now).getUTCFullYear();
        const mid = Date.parse(`${s}-07-01`);
        // Current-year Cinemeta titles without a full ISO date should not look future-dated in Jan–Jun
        ts = y === curY ? Math.min(mid, now) : mid;
      } else if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
        ts = Date.parse(s.slice(0, 10));
      }
      if (!Number.isFinite(ts)) return 0;
      const days = (now - ts) / 86400000;
      if (days < -14) return 0;
      let boost = 0;
      if (days <= 90) boost = 0.18;
      else if (days <= 180) boost = 0.11;
      else if (days <= 365) boost = 0.05;
      if (!boost) return 0;
      const clamped = Math.min(1, Math.max(0, rawD));
      return boost * (0.5 + 0.5 * clamped);
    },
    blendBillboard(candidates, scoredMap, { source = "mixed", limit = 10, now = Date.now(), signals = null, claimedForYou = null } = {}) {
      const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
      const rawEntries = [];
      let maxRaw = 0;
      for (const c of candidates) {
        const ans = scoredMap.get(c.key);
        if (!ans || !client.finiteNum(ans.score)) continue;
        const p0 = clamp(client.finiteNum(ans.p0) ? Number(ans.p0) : 0, 0, 1);
        const rawD = clamp(Number(ans.score) / 3 - 0.15 * p0, 0, 1);
        const conf = clamp(client.finiteNum(ans.conf) ? Number(ans.conf) : 0.75, 0.25, 1);
        if (rawD > maxRaw) maxRaw = rawD;
        rawEntries.push({ id: c.key, rawD, conf });
      }
      if (!rawEntries.length) return { list: candidates.slice(0, limit), applied: false };
      const pctById = aiCalibrateDecisions(rawEntries);
      const rawById = new Map(rawEntries.map((e) => [e.id, e]));
      const pool = candidates.map((c, idx) => {
        // (a taste match stands at the end of the pool: how good a match it is counts instead)
        const prior = Math.max(1 - idx / Math.max(1, candidates.length), Number(c.tasteFit) || 0);
        const entry = rawById.get(c.key);
        let base;
        if (entry) {
          const dCal = aiAnchoredCalibrate(entry.rawD, pctById.get(c.key) ?? entry.rawD, maxRaw);
          const alpha = 0.68 + 0.17 * entry.conf;
          const rec = this.recencyBoost(c.date || c.year, entry.rawD, source, now);
          base = alpha * dCal + (1 - alpha) * prior + rec;
        } else {
          base = 0.35 + 0.22 * prior;
        }
        // Soft cross-row deduplication against For you / New for you + passive impression fatigue
        if (claimedForYou && c.id && claimedForYou.has(c.id)) base -= 0.14;
        if (signals && c.id && signals[c.id]) {
          const rec = signals[c.id];
          if (Number(rec.likedAt) > Math.max(Number(rec.dislikedAt || 0), Number(rec.clearedLikeAt || 0))) base += 0.12;
          else if ((Number(rec.opens) || 0) === 0 && (Number(rec.seen) || 0) >= 3) {
            const ageDays = Number(rec.seenAt) > 0 ? Math.max(0, (now - Number(rec.seenAt)) / 86400000) : 0;
            const decay = 14 / (14 + ageDays);
            base -= (rec.seen >= 5 ? 0.20 : rec.seen === 4 ? 0.14 : 0.08) * decay;
          }
        }
        const genres = new Set((Array.isArray(c.genres) ? c.genres : []).map((g) => String(g).toLowerCase()));
        return { c, base, stem: aiStem(c.name || ""), genres };
      });
      const jaccard = (a, b) => {
        if (!a.size || !b.size) return 0;
        let hit = 0;
        for (const g of a) if (b.has(g)) hit++;
        return hit / (a.size + b.size - hit);
      };
      const picked = [], pickedMeta = [], stemCounts = new Map(), typeCounts = new Map(), remaining = [...pool];
      // (anime from the recent lists, for a viewer who watches none: one after every three other series while there is
      // anything else, as in rankBillboardDeterministic; animeNext in BillboardCatalogSpec.lean)
      let animeOut = 0;
      const animeWaits = (r) => r.c.fewAnime && (animeOut + 1) * 3 > (typeCounts.get("series") || 0) - animeOut;
      const wantBalance = source === "mixed" && pool.some((p) => p.c.type === "movie") && pool.some((p) => p.c.type === "series");
      while (remaining.length && picked.length < limit) {
        const recent = pickedMeta.slice(-3);
        let bestIdx = -1, bestScore = -Infinity;
        const hasOther = remaining.some((o) => !animeWaits(o));
        for (let i = 0; i < remaining.length; i++) {
          const r = remaining[i];
          if (hasOther && animeWaits(r)) continue;
          if (wantBalance && picked.length < 6 && (typeCounts.get(r.c.type) || 0) >= 4) {
            const otherLeft = remaining.some((o) => o.c.type !== r.c.type && !animeWaits(o));
            if (otherLeft) continue;
          }
          const pen = r.stem ? 0.25 * (stemCounts.get(r.stem) || 0) : 0;
          let maxJ = 0;
          for (const prev of recent) {
            const j = jaccard(r.genres, prev.genres);
            if (j > maxJ) maxJ = j;
          }
          const sc = r.base - pen - 0.08 * maxJ;
          if (sc > bestScore) { bestScore = sc; bestIdx = i; }
        }
        if (bestIdx < 0) bestIdx = 0;
        const chosen = remaining.splice(bestIdx, 1)[0];
        picked.push(chosen.c);
        pickedMeta.push(chosen);
        if (chosen.stem) stemCounts.set(chosen.stem, (stemCounts.get(chosen.stem) || 0) + 1);
        typeCounts.set(chosen.c.type, (typeCounts.get(chosen.c.type) || 0) + 1);
        if (chosen.c.fewAnime) animeOut++;
      }
      return { list: picked, applied: true };
    },
    async curateBillboard(candidates, taste, { source = "mixed", deadline = Date.now() + 10000, priority = false, limit = 10, now = Date.now(), tagFor = null, formatTagHint = null, signals = null, claimedForYou = null } = {}) {
      if (!client.billboardAiEnabled() || !Array.isArray(candidates) || candidates.length <= 1) {
        return { list: Array.isArray(candidates) ? candidates.slice(0, limit) : [], applied: false, aiFailed: false };
      }
      const key = client.key();
      const model = client.model();
      const pool = candidates.slice(0, this.BILLBOARD_AI_POOL);
      const startedAt = Date.now();
      const clean = (s) => client.cleanText(s);
      const isDec = await client.isDecisionModel(model);
      if (deadline - Date.now() < 800) return { list: pool.slice(0, limit), applied: false, aiFailed: true };

      const rubricLead = source === "rated"
        ? [
            "Score acclaimed candidate movies and series for this viewer's top Home Billboard showcase.",
            "Prioritize personal excitement, prestige, visual stature, and deep fit with the viewer's taste without favoring recency over classics.",
          ]
        : [
            "Score candidate movies and series for this viewer's top Home Billboard showcase.",
            "Prioritize exciting, buzzworthy, high-craft titles that genuinely match this viewer's sensibility, leaning toward fresh recent releases when fit is strong.",
          ];
      const tasteLines = aiFormatTasteLines(taste);

      if (isDec) {
        const stateLines = [
          ...rubricLead,
          "RUBRIC (0 to 3):",
          "0 = Bad fit: clashes with viewer taste, resembles hidden/abandoned titles, or low-craft filler.",
          "1 = Weak fit: generic mainstream title with only shallow genre overlap.",
          "2 = Strong fit: compelling, well-crafted title this viewer would likely open from the Home banner.",
          "3 = Showcase pick: standout, exciting highlight for this viewer's exact sensibility.",
          ...(tasteLines.length ? ["", ...tasteLines] : ["", "TASTE SUMMARY: New viewer with little history — favor universally acclaimed, visually compelling, high-craft hits."]),
        ];
        const state = stateLines.join("\n");
        const criteria = ["Bad fit", "Weak fit", "Strong fit", "Showcase pick"];
        const questions = {};
        pool.forEach((c, idx) => {
          const label = c.type === "movie" ? "Movie" : "Series";
          const yr = String(c.date || c.year || "").slice(0, 4);
          const rating = c.voteAverage ? `${Number(c.voteAverage).toFixed(1)}${c.voteCount ? ` (${c.voteCount} votes)` : ""}` : "";
          const th = tagFor && formatTagHint ? formatTagHint(tagFor(c)) : "";
          const head = [
            `${label}: ${clean(c.name)}${yr ? ` (${yr})` : ""}`,
            Array.isArray(c.genres) ? c.genres.slice(0, 3).map(clean).join("/") : "",
            c.lang || "",
            rating,
          ].filter(Boolean).join(" | ");
          const plot = c.overview ? ` — ${clean(c.overview).slice(0, 140)}` : "";
          questions["b_" + idx] = { type: "score", instructions: head + th + plot, criteria };
        });
        const res = await client.decide({ key, model, state, questions, deadline, priority });
        const ms = Date.now() - startedAt;
        if (!res.ok) {
          client.saveStatus({ model, mode: "decisions", ok: false, scored: 0, pool: pool.length, ms, reason: res.reason }, "billboardCurate");
          return { list: pool.slice(0, limit), applied: false, aiFailed: true };
        }
        const scoredMap = new Map();
        pool.forEach((c, idx) => {
          const ans = res.answers["b_" + idx];
          if (!ans || ans.type !== "score" || !client.finiteNum(ans.score)) return;
          const p0 = ans.probabilities && client.finiteNum(ans.probabilities["0"]) ? Number(ans.probabilities["0"]) : 0;
          const conf = client.finiteNum(ans.confidence) ? Number(ans.confidence) : 0.75;
          scoredMap.set(c.key, { score: Number(ans.score), p0, conf });
        });
        const blended = this.blendBillboard(pool, scoredMap, { source, limit, now, signals, claimedForYou });
        if (!blended.applied) {
          client.saveStatus({ model, mode: "decisions", ok: false, scored: 0, pool: pool.length, ms, reason: "no valid scores" }, "billboardCurate");
          return { list: pool.slice(0, limit), applied: false, aiFailed: true };
        }
        client.saveStatus({ model, mode: "decisions", ok: true, scored: scoredMap.size, pool: pool.length, ms }, "billboardCurate");
        return { list: blended.list, applied: true, aiFailed: false };
      }

      // Chat-model fallback for Billboard curation
      const candLines = pool.map((c, idx) => {
        const yr = String(c.date || c.year || "").slice(0, 4);
        const gs = Array.isArray(c.genres) ? c.genres.slice(0, 3).map(clean).join("/") : "";
        const rating = c.voteAverage ? Number(c.voteAverage).toFixed(1) : "";
        const th = tagFor && formatTagHint ? formatTagHint(tagFor(c)) : "";
        const plot = c.overview ? clean(c.overview).slice(0, 110) : "";
        return `${idx}|${c.type}|${clean(c.name)} (${yr})|${gs}|${rating}|${c.lang || ""}${th}|${plot}`;
      });
      const prompt = [
        ...rubricLead,
        "Pick and rank up to 12 standout titles from ONLY the provided integer candidate indices (0 to " + (pool.length - 1) + ").",
        "Match tone, craft, and viewer sensibility; avoid vibes similar to HIDDEN or ABANDONED titles; avoid sequel clutter.",
        'Return ONLY compact valid JSON {"picks":[...]} with integer candidate indices in best-first order. No prose.',
        ...(tasteLines.length ? ["", ...tasteLines] : []),
        "",
        "CANDIDATES (idx|type|title (year)|genres|rating|lang|plot):",
        ...candLines,
      ].join("\n");
      const res = await client.chat({
        key,
        model,
        messages: [{ role: "user", content: prompt }],
        deadline,
        maxTokens: 256,
        temperature: 0.2,
        jsonObject: true,
        lane: /:free$/i.test(model) ? "decisionsFree" : "decisions",
        priority,
      });
      const ms = Date.now() - startedAt;
      const picks = res.ok && res.json && Array.isArray(res.json.picks) ? res.json.picks : null;
      if (!picks) {
        client.saveStatus({ model, mode: "chat", ok: false, scored: 0, pool: pool.length, ms, reason: res.ok ? "invalid picks" : res.reason }, "billboardCurate");
        return { list: pool.slice(0, limit), applied: false, aiFailed: true };
      }
      const scoredMap = new Map();
      const validPicks = [];
      const used = new Set();
      for (const rawIdx of picks) {
        const idx = Number(rawIdx);
        if (!Number.isInteger(idx) || idx < 0 || idx >= pool.length || used.has(idx)) continue;
        used.add(idx);
        validPicks.push(idx);
      }
      if (!validPicks.length) {
        client.saveStatus({ model, mode: "chat", ok: false, scored: 0, pool: pool.length, ms, reason: "no valid picks" }, "billboardCurate");
        return { list: pool.slice(0, limit), applied: false, aiFailed: true };
      }
      const pickedPool = validPicks.map((idx) => pool[idx]);
      validPicks.forEach((idx, rank) => {
        const denom = Math.max(1, validPicks.length - 1);
        // Map Chat rank 0..N-1 to calibrated score 3.0..1.35 so blendBillboard applies identical fit-gated recency & diversity
        const score = 3.0 - 1.65 * (rank / denom);
        scoredMap.set(pool[idx].key, { score, p0: 0, conf: 0.85 });
      });
      // Blend only Chat's chosen picks so rejected pool candidates can never outrank Chat's own lower picks
      const blended = this.blendBillboard(pickedPool, scoredMap, { source, limit, now, signals, claimedForYou });
      const ordered = [...blended.list, ...pool.filter((c, i) => !used.has(i))];
      // (the model's picks alone may be anime only: the share counts over the whole list, as in blendBillboard)
      const finalList = [];
      let animeOut = 0, seriesOut = 0;
      while (ordered.length && finalList.length < limit) {
        const next = ordered.findIndex((c) => !c.fewAnime || (animeOut + 1) * 3 <= seriesOut - animeOut);
        const c = ordered.splice(Math.max(0, next), 1)[0];
        finalList.push(c);
        if (c.type === "series") seriesOut++;
        if (c.fewAnime) animeOut++;
      }
      client.saveStatus({ model, mode: "chat", ok: true, scored: validPicks.length, pool: pool.length, ms }, "billboardCurate");
      return { list: finalList, applied: true, aiFailed: false };
    },
  };
}
