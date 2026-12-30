// Vera: More Like This tonal reranking (from the old vera/ai.js). Asks Jev (or a chat model) how close each candidate
// is to the title in tone, keeps a 14 day cache per (title, model) and blends with collection and franchise rules.
// OpenRouter only through deps.client (vera/ai/openrouter.js).
import { aiStem, aiCalibrateDecisions, aiAnchoredCalibrate } from "./scoring.js";

export function createMoreLikeAi(deps = {}) {
  const client = deps.client;
  if (!client) throw new Error("createMoreLikeAi: deps.client (vera/ai/openrouter.js) is required");
  return {
    MORE_AI_POOL: 45,
    MORE_CACHE_TTL: 14 * 86400000,
    MORE_CACHE_MAX: 200,

    // Domain Adapter 2 (Phase 2 + RecSys v3): Anchored confidence-weighted tonal/vibe AI reranking
    blendMoreLike(candidates, scoredMap, target = null) {
      const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
      const targetStem = target && target.type === "series" ? aiStem(target.name || "") : null;
      const rawEntries = [];
      let maxRaw = 0;
      for (const c of candidates) {
        const ans = scoredMap.get(c.x.id);
        if (!ans || !client.finiteNum(ans.score)) continue;
        const p0 = clamp(client.finiteNum(ans.p0) ? Number(ans.p0) : 0, 0, 1);
        const rawD = clamp(Number(ans.score) / 3 - 0.15 * p0, 0, 1);
        const conf = clamp(client.finiteNum(ans.conf) ? Number(ans.conf) : 0.75, 0.25, 1);
        if (rawD > maxRaw) maxRaw = rawD;
        rawEntries.push({ id: c.x.id, rawD, conf });
      }
      if (!rawEntries.length) return { list: candidates, applied: false };
      const pctById = aiCalibrateDecisions(rawEntries);
      const rawById = new Map(rawEntries.map((e) => [e.id, e]));
      const pool = candidates.map((c, idx) => {
        const prior = 1 - idx / Math.max(1, candidates.length);
        const entry = rawById.get(c.x.id);
        const candStem = aiStem(c.x.title || c.x.name || "");
        const sameSeriesFranchise = !!(targetStem && candStem === targetStem && c.why && (c.why.maker || c.why.showrunner));
        const colBoost = c.why && c.why.collection ? 0.25 : ((sameSeriesFranchise || (c.why && c.why.remake)) ? 0.12 : 0);
        let base;
        if (entry) {
          const dCal = aiAnchoredCalibrate(entry.rawD, pctById.get(c.x.id) ?? entry.rawD, maxRaw);
          const aiWeight = 0.62 + 0.18 * entry.conf;
          base = aiWeight * dCal + (1 - aiWeight) * prior + colBoost;
        } else {
          base = 0.5 * 0.5 + 0.5 * prior + colBoost;
        }
        return { c, base, stem: (c.why && (c.why.collection || c.why.remake)) || sameSeriesFranchise ? null : candStem };
      });
      const picked = [], stemCounts = new Map(), remaining = [...pool];
      while (remaining.length) {
        let bestIdx = 0, bestScore = -Infinity;
        for (let i = 0; i < remaining.length; i++) {
          const r = remaining[i];
          const pen = r.stem ? 0.25 * (stemCounts.get(r.stem) || 0) : 0;
          const sc = r.base - pen;
          if (sc > bestScore) { bestScore = sc; bestIdx = i; }
        }
        const chosen = remaining.splice(bestIdx, 1)[0];
        picked.push(chosen.c);
        if (chosen.stem) stemCounts.set(chosen.stem, (stemCounts.get(chosen.stem) || 0) + 1);
      }
      return { list: picked, applied: true };
    },

    // A chat model's order as scores, so it blends the same on the first answer and from the cache
    blendChatOrder(pool, order, target) {
      const validOrder = order.filter((id) => pool.some((c) => c.x.id === id));
      if (!validOrder.length) return { list: pool, applied: false };
      const synthMap = new Map();
      const denom = Math.max(1, validOrder.length - 1);
      validOrder.forEach((id, rank) => synthMap.set(id, { score: 3.0 - 1.65 * (rank / denom), p0: 0, conf: 0.85 }));
      return this.blendMoreLike(pool, synthMap, target);
    },

    moreCacheKey(target, { semanticOn = false, allowAdult = false, poolTag = "" } = {}) {
      const tag = typeof poolTag === "string" && poolTag ? `:${poolTag}` : "";
      return `${target.type}:${target.tmdbId}:${client.cacheTag()}${semanticOn ? ":s" : ""}${allowAdult ? ":ad" : ""}${tag}`;
    },

    // The order the AI already gave for this title (null without one): asks nothing, so the page need not wait
    cachedMoreLike(target, candidates, { semanticOn = false, allowAdult = false, poolTag = "" } = {}) {
      const rerankOn = typeof client.rerankEnabled === "function" ? client.rerankEnabled() : client.enabled();
      if (!rerankOn || !Array.isArray(candidates) || candidates.length <= 1) return null;
      const cached = client.readStore("vera.moreLikeAi", 1).items[this.moreCacheKey(target, { semanticOn, allowAdult, poolTag })];
      if (!cached || Date.now() - Number(cached.at || 0) > this.MORE_CACHE_TTL) return null;
      const head = candidates.slice(0, this.MORE_AI_POOL);
      const tail = candidates.slice(this.MORE_AI_POOL);
      if (Array.isArray(cached.scores) && cached.scores.length) {
        const map = new Map(cached.scores.map(([id, score, p0, conf]) => [id, { score, p0, conf }]));
        const blended = this.blendMoreLike(head, map, target);
        if (blended.applied) return { list: [...blended.list, ...tail], applied: true, aiFailed: false, cached: true };
      }
      if (Array.isArray(cached.order) && cached.order.length) {
        const blended = this.blendChatOrder(head, cached.order, target);
        if (blended.applied) return { list: [...blended.list, ...tail], applied: true, aiFailed: false, cached: true };
      }
      return null;
    },

    async rerankMoreLike(target, candidates, { deadline = Date.now() + 8000, valid = () => true, genreNames = {}, tagFor = null, formatTagHint = null, taste = null, semanticOn = false, allowAdult = false, poolTag = "", cacheWrite = true } = {}) {
      const rerankOn = typeof client.rerankEnabled === "function" ? client.rerankEnabled() : client.enabled();
      if (!rerankOn || !Array.isArray(candidates) || candidates.length <= 1) {
        return { list: candidates, applied: false, aiFailed: false };
      }
      const key = client.key();
      const model = client.model();
      const head = candidates.slice(0, this.MORE_AI_POOL);
      const tail = candidates.slice(this.MORE_AI_POOL);
      const cacheKey = this.moreCacheKey(target, { semanticOn, allowAdult, poolTag });
      const cached = this.cachedMoreLike(target, candidates, { semanticOn, allowAdult, poolTag });
      if (cached) return cached;
      if (!valid()) return { list: candidates, applied: false, aiFailed: false };
      // Reserve >= 5 s for IMDb resolution (up to 30 candidates), which follows in the same deadline
      const aiBudget = Math.min(3500, deadline - Date.now() - 5000);
      if (aiBudget < 1200) return { list: candidates, applied: false, aiFailed: true };
      const aiDeadline = Date.now() + aiBudget;
      const startedAt = Date.now();
      const clean = (s) => client.cleanText(s);
      const gNames = (gs) => (gs || []).map((g) => genreNames[g]).filter(Boolean).slice(0, 3).join("/");
      const fmtWhy = (why) => {
        if (!why) return "";
        const labels = [];
        if (why.collection) labels.push("same collection");
        if (why.remake) labels.push("same title remake");
        if (why.maker) labels.push(target.type === "movie" ? "same director" : "same creator");
        else if (why.showrunner) labels.push("same showrunner");
        if (why.studio) labels.push("same studio");
        if (why.network) labels.push("same network");
        if (why.words) labels.push("shared keywords");
        if (why.semantic) labels.push("similar story");
        if (why.catalog) labels.push("catalog match");
        if (why.recs) labels.push("TMDB rec");
        return labels.slice(0, 3).join(", ");
      };
      const isDec = await client.isDecisionModel(model);
      if (!valid() || aiDeadline - Date.now() < 800) return { list: candidates, applied: false, aiFailed: true };

      const targetTagHint = tagFor && formatTagHint ? formatTagHint(tagFor(target.type, target.tmdbId)) : "";
      if (isDec) {
        const stateLines = [
          `Score candidates for the "More Like This" section of this ${target.type === "movie" ? "film" : "series"}.`,
          "Match atmosphere, tone, pacing, storytelling craft, emotional weight, and audience sensibility.",
          "Same director/creator only scores 3 when tone and themes truly align; a tonal soulmate by another filmmaker beats an off-tone work by the same creator.",
          "RUBRIC (0 to 3):",
          "0 = Tonal mismatch: wrong vibe, audience, or mechanical keyword collision.",
          "1 = Surface overlap only: shares a genre or actor but feels very different.",
          "2 = Strong match: shares mood, pacing, themes, and quality bar.",
          "3 = Soulmate / essential next watch: someone who just loved this title will want this next.",
          "",
          `TARGET: ${clean(target.name)}${target.year ? ` (${target.year})` : ""} | ${clean((target.genres || []).join("/"))} | ${target.lang || ""}${targetTagHint}`,
        ];
        if (target.makers && target.makers.length) stateLines.push(`${target.type === "movie" ? "Director" : "Creators"}: ${target.makers.map(clean).join(", ")}`);
        if (target.cast && target.cast.length) stateLines.push(`Cast: ${target.cast.slice(0, 5).map(clean).join(", ")}`);
        if (target.studio || target.network) stateLines.push(`Studio/Network: ${[target.network, target.studio].filter(Boolean).map(clean).join(", ")}`);
        if (target.keywords && target.keywords.length) stateLines.push(`Keywords: ${target.keywords.slice(0, 12).map(clean).join(", ")}`);
        if (target.tagline) stateLines.push(`Tagline: ${clean(target.tagline).slice(0, 140)}`);
        if (target.overview) stateLines.push(`Synopsis: ${clean(target.overview).slice(0, 300)}`);
        const state = stateLines.join("\n");
        const criteria = ["Tonal mismatch", "Surface overlap", "Strong match", "Soulmate match"];
        const questions = {};
        const entries = head.map((c) => {
          const x = c.x;
          const yr = String(x.release_date || x.first_air_date || "").slice(0, 4);
          const rating = x.vote_average ? `${Number(x.vote_average).toFixed(1)}` : "";
          const th = tagFor && formatTagHint ? formatTagHint(tagFor(target.type, x.id)) : "";
          const whyStr = fmtWhy(c.why);
          const plot = x.overview ? ` — ${clean(x.overview).slice(0, 140)}` : "";
          const line = [
            `${clean(x.title || x.name)}${yr ? ` (${yr})` : ""}`,
            gNames(x.genre_ids),
            x.original_language || "",
            rating,
            whyStr ? `via ${whyStr}` : "",
          ].filter(Boolean).join(" | ");
          const qKey = "c_" + x.id;
          questions[qKey] = { type: "score", instructions: line + th + plot, criteria };
          return { qKey, id: x.id };
        });
        const res = await client.decide({ key, model, state, questions, deadline: aiDeadline, priority: true });
        if (!res.ok || !valid()) {
          client.saveStatus({ model, mode: "decisions", ok: false, scored: 0, pool: head.length, ms: Date.now() - startedAt, reason: res.reason || "cancelled" }, "moreLike");
          return { list: candidates, applied: false, aiFailed: true };
        }
        const scoredMap = new Map();
        const packed = [];
        for (const e of entries) {
          const ans = res.answers[e.qKey];
          if (!ans || ans.type !== "score" || !client.finiteNum(ans.score)) continue;
          const sc = Number(ans.score);
          const p0 = ans.probabilities && client.finiteNum(ans.probabilities["0"]) ? Number(ans.probabilities["0"]) : 0;
          const conf = client.finiteNum(ans.confidence) ? Number(ans.confidence) : 0.75;
          scoredMap.set(e.id, { score: sc, p0, conf });
          packed.push([e.id, Math.round(sc * 1000) / 1000, Math.round(p0 * 1000) / 1000, Math.round(conf * 1000) / 1000]);
        }
        const blended = this.blendMoreLike(head, scoredMap, target);
        const ms = Date.now() - startedAt;
        if (!blended.applied) {
          client.saveStatus({ model, mode: "decisions", ok: false, scored: 0, pool: head.length, ms, reason: "no valid scores" }, "moreLike");
          return { list: candidates, applied: false, aiFailed: true };
        }
        if (cacheWrite) {
          const latest = client.readStore("vera.moreLikeAi", 1);
          latest.items[cacheKey] = { at: Date.now(), scores: packed };
          client.writeStore("vera.moreLikeAi", latest, this.MORE_CACHE_MAX, this.MORE_CACHE_TTL);
        }
        client.saveStatus({ model, mode: "decisions", ok: true, scored: scoredMap.size, pool: head.length, ms }, "moreLike");
        return { list: [...blended.list, ...tail], applied: true, aiFailed: false };
      }

      // Chat-model fallback for More Like This
      const candLines = head.map((c) => {
        const x = c.x;
        const yr = String(x.release_date || x.first_air_date || "").slice(0, 4);
        const th = tagFor && formatTagHint ? formatTagHint(tagFor(target.type, x.id)) : "";
        return `${x.id}|${clean(x.title || x.name)} (${yr})|${gNames(x.genre_ids)}|${x.original_language || ""}|${fmtWhy(c.why)}${th}`;
      });
      const prompt = [
        `Rank the best "More Like This" matches for: ${clean(target.name)}${target.year ? ` (${target.year})` : ""}${targetTagHint} — ${clean(target.overview || "").slice(0, 260)}`,
        "Prioritize tone, atmosphere, pacing, and emotional vibe over surface keyword overlap. Keep good direct sequels near the top; avoid sequel clutter from other franchises.",
        "Return ONLY compact JSON {\"ids\":[...]} using ONLY integer IDs from the candidate list (up to 30 IDs). No prose.",
        "",
        ...candLines,
      ].join("\n");
      const res = await client.chat({
        key,
        model,
        messages: [{ role: "user", content: prompt }],
        deadline: aiDeadline,
        maxTokens: 512,
        temperature: 0.2,
        jsonObject: true,
        lane: /:free$/i.test(model) ? "decisionsFree" : "decisions",
        priority: true,
      });
      const ms = Date.now() - startedAt;
      if (!res.ok || !valid() || !Array.isArray(res.json && res.json.ids)) {
        client.saveStatus({ model, mode: "chat", ok: false, scored: 0, pool: head.length, ms, reason: res.reason || "invalid ids" }, "moreLike");
        return { list: candidates, applied: false, aiFailed: true };
      }
      const byId = new Map(head.map((c) => [c.x.id, c]));
      const used = new Set(), order = [];
      for (const rawId of res.json.ids) {
        const id = Number(rawId);
        if (!Number.isInteger(id) || used.has(id) || !byId.has(id)) continue;
        used.add(id);
        order.push(id);
      }
      if (!order.length) {
        client.saveStatus({ model, mode: "chat", ok: false, scored: 0, pool: head.length, ms, reason: "no valid ids" }, "moreLike");
        return { list: candidates, applied: false, aiFailed: true };
      }
      // Route Chat picks through blendMoreLike for parity (exact same blending on first response and cache hit)
      const blended = this.blendChatOrder(head, order, target);
      const out = blended.applied ? blended.list : head;
      if (cacheWrite) {
        const latest = client.readStore("vera.moreLikeAi", 1);
        latest.items[cacheKey] = { at: Date.now(), order };
        client.writeStore("vera.moreLikeAi", latest, this.MORE_CACHE_MAX, this.MORE_CACHE_TTL);
      }
      client.saveStatus({ model, mode: "chat", ok: true, scored: order.length, pool: head.length, ms }, "moreLike");
      return { list: [...out, ...tail], applied: true, aiFailed: false };
    },
  };
}
