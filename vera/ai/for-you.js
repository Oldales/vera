// Vera: For you reranking with OpenRouter (from the old vera/ai.js). Scores the For you and New for you candidates
// with Jev's Decisions (or a chat model's JSON), then blends the calibrated scores with each title's own standing and
// spaces franchises and genres out (blendAndDiversifyForYou). The viewer's side of the prompt comes in as a
// ViewerTaste ({ genreNames, tasteSeconds(), tagFor(type, tmdbId), formatTagHint(entry), qualityFn(row) }) from
// vera/reco/for-you.js; OpenRouter only through deps.client (vera/ai/openrouter.js).
import { aiStem, aiCalibrateDecisions, aiAnchoredCalibrate } from "./scoring.js";

export function createForYouAi(deps = {}) {
  const client = deps.client;
  if (!client) throw new Error("createForYouAi: deps.client (vera/ai/openrouter.js) is required");
  return {

    // Domain Adapter 1: For you / New for you blending, diversification, Decisions & Chat reranking
    // (REV 136) opts: { genreDist, klLambda, calLimit, alpha }: with klLambda > 0 and a genre mix of two or more, the
    // first `calLimit` picks after the first are calibrated to the profile's genre mix (Steck, RecSys 2018)
    blendAndDiversifyForYou(list, scoredMap, primarySeedMap, maxScored, signalAdjMap = null, qualityFn = null, opts = {}) {
      const { genreDist = null, clusters = [], klLambda = 0, clusterLambda = 0.18, calLimit = 40, alpha = 0.01 } = opts || {};
      const head = list.slice(0, maxScored);
      const tail = list.slice(maxScored);
      const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
      const rawEntries = [];
      let maxRaw = 0;
      for (let i = 0; i < head.length; i++) {
        const item = head[i];
        const ans = scoredMap.get(item[0]);
        if (!ans) continue;
        const p0 = clamp(Number(ans.p0) || 0, 0, 1);
        const rawD = clamp(Number(ans.score) / 3 - 0.15 * p0, 0, 1);
        const conf = clamp(Number.isFinite(ans.conf) ? ans.conf : 0.75, 0.25, 1);
        if (rawD > maxRaw) maxRaw = rawD;
        rawEntries.push({ id: item[0], rawD, conf });
      }
      if (!rawEntries.length) return { list, applied: false };
      const pctById = aiCalibrateDecisions(rawEntries);
      const rawById = new Map(rawEntries.map((e) => [e.id, e]));
      const qFn = qualityFn || ((r) => {
        const v = Number(r[6]) || 0, n = Number(r[7]) || 0, pop = Number(r[8]) || 0;
        const rating = (v * n + 6.5 * 300) / (n + 300);
        const q = Math.min(1.3, Math.max(0.15, (rating - 5) / 2.5));
        return q * q * (0.55 + 0.75 * Math.min(1, Math.log10(1 + Math.max(0, pop)) / 2.35));
      });
      const quals = head.map((item) => qFn(item));
      const maxQ = quals.reduce((a, b) => Math.max(a, b), 0) || 1;
      const bestClusterOf = (item) => {
        if (!Array.isArray(clusters) || clusters.length <= 1) return 0;
        const gs = Array.isArray(item[3]) ? item[3] : [];
        const lang = item[9] || "";
        let bestId = 0, bestS = -1;
        for (const c of clusters) {
          let s = 0;
          if (gs.length && c.genreScores) {
            for (const g of gs) s += c.genreScores.get(g) || 0;
            s /= gs.length;
          }
          if (lang && c.topLang === lang) s += 0.35;
          if (s > bestS) { bestS = s; bestId = c.id; }
        }
        return bestId;
      };
      const pool = head.map((item, idx) => {
        const rankPrior = 1 - idx / Math.max(1, head.length);
        const qualPrior = Math.min(1, Math.max(0, quals[idx] / maxQ));
        const prior = 0.4 * rankPrior + 0.6 * qualPrior;
        const entry = rawById.get(item[0]);
        let base;
        if (entry) {
          const pct = pctById.get(item[0]) ?? entry.rawD;
          const dCal = aiAnchoredCalibrate(entry.rawD, pct, maxRaw);
          // (the AI's share of the base; not the calibration's smoothing `alpha` above)
          const aiWeight = 0.65 + 0.25 * entry.conf;
          base = aiWeight * dCal + (1 - aiWeight) * prior;
        } else {
          base = 0.5 * 0.5 + 0.5 * prior;
        }
        const sigAdj = signalAdjMap ? Number(signalAdjMap.get(item[0])) || 0 : 0;
        base += sigAdj;
        return {
          item,
          base,
          stem: aiStem(item[1]),
          seed: primarySeedMap ? primarySeedMap.get(item[0]) || null : null,
          genres: new Set(item[3] || []),
          clusterId: bestClusterOf(item),
        };
      });
      const jaccard = (a, b) => {
        if (!a.size || !b.size) return 0;
        let hit = 0;
        for (const g of a) if (b.has(g)) hit++;
        return hit / (a.size + b.size - hit);
      };
      const picked = [], pickedMeta = [];
      const stemCounts = new Map(), seedCounts = new Map(), clusterCounts = new Map();
      const remaining = [...pool];
      const hasClusters = Array.isArray(clusters) && clusters.length > 1 && clusterLambda > 0;
      // Calibration: p = the profile's genre mix, q = the picks' (each pick's mass split evenly across its genres),
      // smoothed toward p by alpha; a pick's cost is KL(p || q~) with it added. Only titles within reach of the top
      // ones (relFloor) can gain by it; one without genres is neutral.
      const calibrate = klLambda > 0 && genreDist && typeof genreDist.size === "number" && genreDist.size >= 2;
      let gIds = null, pVals = null, qSums = null, qCount = 0, gIndex = null, relFloor = 0;
      if (calibrate) {
        gIds = [...genreDist.keys()];
        pVals = gIds.map((g) => Number(genreDist.get(g)) || 0);
        qSums = gIds.map(() => 0);
        gIndex = new Map(gIds.map((g, k) => [g, k]));
        const sortedBases = pool.map((c) => c.base).sort((a, b) => b - a);
        // (never below 0: a strong negative Home signal can push bases under 0, which would invert the floor.
        // RecommendationSpec.lean: the floor only gates who may gain by calibration)
        relFloor = sortedBases.length ? Math.max(0, 0.6 * (Number(sortedBases[Math.min(Math.max(1, calLimit), sortedBases.length) - 1]) || 0)) : 0;
      }
      const klOf = (cand) => {
        const n = qCount + (cand ? 1 : 0);
        let kl = 0;
        for (let k = 0; k < gIds.length; k++) {
          const p = pVals[k];
          if (!(p > 0)) continue;
          let qs = qSums[k];
          if (cand && cand.genres.has(gIds[k])) qs += 1 / cand.genres.size;
          const q = n > 0 ? qs / n : 0;
          const qt = (1 - alpha) * q + alpha * p;
          kl += p * Math.log(p / qt);
        }
        return kl;
      };
      while (remaining.length) {
        const recent = pickedMeta.slice(-3);
        const calNow = calibrate && pickedMeta.length > 0 && pickedMeta.length < calLimit;
        const klCurrent = calNow ? klOf(null) : 0;
        let bestIdx = 0, bestScore = -Infinity;
        for (let i = 0; i < remaining.length; i++) {
          const c = remaining[i];
          const fPen = c.stem ? 0.35 * (stemCounts.get(c.stem) || 0) : 0;
          const sPen = c.seed ? Math.min(0.15, 0.05 * (seedCounts.get(c.seed) || 0)) : 0;
          let maxJ = 0;
          for (const prev of recent) {
            const j = jaccard(c.genres, prev.genres);
            if (j > maxJ) maxJ = j;
          }
          let clusterAdj = 0;
          if (hasClusters && pickedMeta.length < calLimit) {
            const cl = clusters[c.clusterId];
            if (cl) {
              const curShare = pickedMeta.length > 0 ? (clusterCounts.get(c.clusterId) || 0) / pickedMeta.length : 0;
              const deficit = cl.share - curShare;
              if (deficit > 0 && c.base >= relFloor) clusterAdj = clusterLambda * Math.min(0.5, deficit);
            }
          }
          let score;
          if (calNow) {
            let klDelta = 0;
            if (c.genres.size > 0) {
              const klc = klOf(c);
              const kl = c.base >= relFloor ? klc : Math.max(klCurrent, klc);
              // Scale-invariant Steck marginal KL gradient: multiplying by prefix length keeps calibration
              // steady across top-20/top-40 instead of decaying as 1/n, while capping positive penalty so
              // low-base junk below relFloor can never outrank good over-represented titles.
              const rawKlDelta = Math.min(qCount + 1, 20) * (kl - klCurrent);
              klDelta = rawKlDelta < 0 ? 2.5 * Math.tanh(rawKlDelta / 2.5) : Math.min(0.35, rawKlDelta);
            }
            score = (1 - klLambda) * c.base - klLambda * klDelta + clusterAdj - fPen - sPen - 0.07 * maxJ;
          } else {
            score = c.base + clusterAdj - fPen - sPen - 0.07 * maxJ;
          }
          if (score > bestScore) { bestScore = score; bestIdx = i; }
        }
        const chosen = remaining.splice(bestIdx, 1)[0];
        picked.push(chosen.item);
        pickedMeta.push(chosen);
        clusterCounts.set(chosen.clusterId, (clusterCounts.get(chosen.clusterId) || 0) + 1);
        if (calibrate && chosen.genres.size > 0) {
          for (const g of chosen.genres) {
            const k = gIndex.get(g);
            if (k !== undefined) qSums[k] += 1 / chosen.genres.size;
          }
          qCount++;
        }
        if (chosen.stem) stemCounts.set(chosen.stem, (stemCounts.get(chosen.stem) || 0) + 1);
        if (chosen.seed) seedCounts.set(chosen.seed, (seedCounts.get(chosen.seed) || 0) + 1);
      }
      return { list: [...picked, ...tail], applied: true };
    },

    async rerankForYou(byType, dropped = [], hiddenNames = [], extraSignals = {}, viewerTaste = {}) {
      const rerankOn = typeof client.rerankEnabled === "function" ? client.rerankEnabled() : (!!client.key() && client.hasFetch());
      if (!rerankOn) return true;
      const key = client.key();
      if (!key || !client.hasFetch()) return true;
      const model = client.model();
      const types = Object.keys(byType).filter((k) => byType[k].list.length > 1 || (byType[k].fresh && byType[k].fresh.length > 1));
      if (!types.length) return true;
      if (await client.isDecisionModel(model)) return this.rerankForYouDecisions(key, model, byType, dropped, hiddenNames, extraSignals, viewerTaste);
      return this.rerankForYouChat(key, model, byType, dropped, hiddenNames, extraSignals, viewerTaste);
    },

    async rerankForYouDecisions(key, model, byType, dropped, hiddenNames, extraSignals, viewerTaste) {
      const noteSkip = (reason) => { if (typeof log === "function") log("for you AI rerank skipped", reason); return false; };
      const types = Object.keys(byType).filter((k) => byType[k].list.length > 1 || (byType[k].fresh && byType[k].fresh.length > 1));
      if (!types.length) return true;
      const genreNames = viewerTaste.genreNames || {};
      const gNames = (gs) => (gs || []).map((g) => genreNames[g]).filter(Boolean).slice(0, 3).join("/");
      const clean = (s) => client.cleanText(s);
      const fmtVotes = (n) => {
        const v = Number(n) || 0;
        if (!v) return "";
        return v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k votes` : `${v} votes`;
      };
      const totalWeight = types.reduce((a, k) => a + (byType[k].weight || 0), 0) || 1;
      const splitParts = types.map((k) => `${Math.round(((byType[k].weight || 0) / totalWeight) * 100)}% ${k === "movie" ? "movies" : "series"}`);
      const langTotals = new Map();
      for (const type of types) {
        if (byType[type].langs) for (const [lg, w] of byType[type].langs.entries()) langTotals.set(lg, (langTotals.get(lg) || 0) + w);
      }
      const langSum = [...langTotals.values()].reduce((a, b) => a + b, 0) || 0;
      const topLangs = langSum ? [...langTotals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([lg, w]) => `${lg} ${Math.round((w / langSum) * 100)}%`).join(", ") : "";
      const sec = typeof viewerTaste.tasteSeconds === "function" ? viewerTaste.tasteSeconds() : {};
      const topHours = Object.entries(sec).filter(([, s]) => s >= 3600).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([g, s]) => `${g} ${Math.round(s / 3600)}h`).join(", ");
      const summaryBits = [`Split: ${splitParts.join(", ")}`];
      if (topHours) summaryBits.push(`Watch hours: ${topHours}`);
      if (topLangs) summaryBits.push(`Languages: ${topLangs}`);
      const stateLines = [
        "Score candidate movies and series for this viewer's personalized For you and New for you rows.",
        "RUBRIC (0 to 3):",
        "0 = Bad fit: clashes with viewer taste or resembles their hidden/abandoned titles.",
        "1 = Weak fit: generic genre overlap only, mediocre quality, or filler.",
        "2 = Good fit: strong match for tone, pacing, era, and quality bar.",
        "3 = Must-watch: bullseye match for this viewer's exact sensibility.",
        "",
        `TASTE SUMMARY: ${summaryBits.join(" | ")}`,
      ];
      const tagFor = typeof viewerTaste.tagFor === "function" ? viewerTaste.tagFor : () => null;
      const formatTagHint = typeof viewerTaste.formatTagHint === "function" ? viewerTaste.formatTagHint : () => "";
      for (const type of types) {
        const b = byType[type];
        if (Array.isArray(b.clusters) && b.clusters.length > 1) {
          stateLines.push("", `DISTINCT ${type === "movie" ? "MOVIE" : "SERIES"} TASTE CLUSTERS (score high for strong fits to ANY cluster):`);
          for (const c of b.clusters.slice(0, 4)) {
            const pct = Math.round((Number(c.share) || 0) * 100);
            const gTxt = (c.topGenres || []).map((g) => genreNames[g]).filter(Boolean).join("/");
            const anchors = (c.anchorNames || []).slice(0, 3).map(clean).join(", ");
            stateLines.push(`- Cluster ${c.id + 1} (${pct}%): ${[gTxt, c.topLang || ""].filter(Boolean).join(" · ")}${anchors ? ` (e.g. ${anchors})` : ""}`);
          }
        }
        if (Array.isArray(b.topCreators) && b.topCreators.length) {
          stateLines.push(`FAVORITE ${type === "movie" ? "DIRECTORS" : "CREATORS"}: ${b.topCreators.map(clean).join(", ")}`);
        }
        const seeds = (b.topSeeds || []).slice(0, 25);
        if (!seeds.length) continue;
        stateLines.push("", `TOP WATCHED ${type === "movie" ? "MOVIES" : "SERIES"}:`);
        for (const s of seeds) {
          const meta = [s.eng, s.rec, gNames(s.genres), s.lang].filter(Boolean).join(", ");
          const th = s.tmdbId ? formatTagHint(tagFor(type, s.tmdbId)) : "";
          stateLines.push(`- ${clean(s.name)}${meta ? ` (${meta})` : ""}${th}`);
        }
      }
      const savedLines = [];
      for (const type of types) {
        for (const s of (byType[type].savedSeeds || []).slice(0, 12)) {
          const meta = [type === "movie" ? "movie" : "series", gNames(s.genres), s.lang].filter(Boolean).join(", ");
          const th = s.tmdbId ? formatTagHint(tagFor(type, s.tmdbId)) : "";
          savedLines.push(`- ${clean(s.name)}${meta ? ` (${meta})` : ""}${th}`);
        }
      }
      if (savedLines.length) {
        stateLines.push("", "SAVED TO WATCHLIST / MY LIST (strong intent to watch — match this tone and sensibility):");
        stateLines.push(...savedLines.slice(0, 20));
      }
      const interestedClean = [...new Set((extraSignals.interested || []).map(clean).filter(Boolean))].slice(0, 12);
      if (interestedClean.length) {
        stateLines.push("", "EXPLORED TITLE PAGES (opened and read >=5s — positive curiosity):");
        for (const it of interestedClean) stateLines.push(`- ${it}`);
      }
      const hiddenClean = [...new Set((hiddenNames || []).map(clean).filter(Boolean))].slice(0, 15);
      if (hiddenClean.length) {
        stateLines.push("", "HIDDEN / NOT INTERESTED (strong negative — avoid similar tone/vibe):");
        for (const h of hiddenClean) stateLines.push(`- ${h}`);
      }
      const droppedClean = [...new Set((dropped || []).map(clean).filter(Boolean))].slice(0, 12);
      if (droppedClean.length) {
        stateLines.push("", "ABANDONED EARLY (<10% watched — mild negative):");
        for (const d of droppedClean) stateLines.push(`- ${d}`);
      }
      const passedClean = [...new Set((extraSignals.passedOver || []).map(clean).filter(Boolean))].slice(0, 12);
      if (passedClean.length) {
        stateLines.push("", "REPEATEDLY SHOWN & PASSED OVER (scrolled past 4+ sessions or bounced quickly — rotate away):");
        for (const p of passedClean) stateLines.push(`- ${p}`);
      }
      const state = stateLines.join("\n");
      const cutoffRecent = new Date(Date.now() - 550 * 86400000).toISOString().slice(0, 10);
      const criteria = ["Bad fit", "Weak fit", "Good fit", "Must-watch"];
      let taggedCount = 0;
      const makeQuestion = (type, r) => {
        const label = type === "movie" ? "Movie" : "Series";
        const yr = String(r[4] || "").slice(0, 4);
        const rating = r[6] ? `${Number(r[6]).toFixed(1)}${r[7] ? ` (${fmtVotes(r[7])})` : ""}` : "";
        const th = formatTagHint(tagFor(type, r[0]));
        if (th) taggedCount++;
        const head = [
          `${label}: ${clean(r[1])}${yr ? ` (${yr})` : ""}`,
          gNames(r[3]),
          r[9] || "",
          rating,
        ].filter(Boolean).join(" | ");
        const overview = r[10] && r[4] && r[4] >= cutoffRecent ? ` — ${clean(r[10]).slice(0, 140)}` : "";
        return { type: "score", instructions: head + th + overview, criteria };
      };
      const isFree = /:free$/i.test(model);
      const listCap = isFree ? client.DECISION_FREE_LIST_MAX : client.DECISION_LIST_MAX;
      const freshCap = isFree ? client.DECISION_FREE_FRESH_MAX : client.DECISION_FRESH_MAX;
      const startedAt = Date.now();
      const perTypeEntries = {};
      for (const type of types) {
        const b = byType[type];
        const prefix = type === "movie" ? "m_" : "s_";
        const uniq = new Map();
        if (b.list.length > 1) for (const r of b.list.slice(0, listCap)) if (!uniq.has(r[0])) uniq.set(r[0], { qKey: prefix + r[0], id: r[0], q: makeQuestion(type, r) });
        if (b.fresh && b.fresh.length > 1) for (const r of b.fresh.slice(0, freshCap)) if (!uniq.has(r[0])) uniq.set(r[0], { qKey: prefix + r[0], id: r[0], q: makeQuestion(type, r) });
        if (uniq.size) perTypeEntries[type] = [...uniq.values()];
      }
      const activeTypes = Object.keys(perTypeEntries);
      if (!activeTypes.length) return true;
      const totalPool = activeTypes.reduce((a, t) => a + perTypeEntries[t].length, 0);
      const deadline = Date.now() + 25000;
      const scoredByType = Object.fromEntries(activeTypes.map((t) => [t, new Map()]));
      const runBatch = async (batchEntries) => {
        const questions = {};
        for (const e of batchEntries) questions[e.qKey] = e.q;
        const res = await client.decide({ key, model, state, questions, deadline });
        if (!res.ok) return res;
        let count = 0;
        for (const e of batchEntries) {
          const ans = res.answers[e.qKey];
          if (!ans || ans.type !== "score" || !client.finiteNum(ans.score)) continue;
          const p0 = ans.probabilities && client.finiteNum(ans.probabilities["0"]) ? Number(ans.probabilities["0"]) : 0;
          const conf = client.finiteNum(ans.confidence) ? Number(ans.confidence) : 0.75;
          scoredByType[e.type].set(e.id, { score: Number(ans.score), p0, conf });
          count++;
        }
        return count > 0 ? { ok: true } : { ok: false, reason: "no valid scores" };
      };
      const chunk = (arr, size) => {
        const out = [];
        for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
        return out;
      };
      let allOk = true, lastReason = "";
      if (isFree) {
        const combined = activeTypes.flatMap((t) => perTypeEntries[t].map((e) => ({ ...e, type: t })));
        for (const b of chunk(combined, client.DECISION_BATCH_MAX)) {
          const res = await runBatch(b);
          if (!res.ok) { allOk = false; lastReason = res.reason; }
        }
      } else {
        const batches = activeTypes.flatMap((t) => chunk(perTypeEntries[t].map((e) => ({ ...e, type: t })), client.DECISION_BATCH_MAX));
        const results = await Promise.all(batches.map((b) => runBatch(b)));
        for (const res of results) if (!res.ok) { allOk = false; lastReason = res.reason; }
      }
      let anyApplied = false, totalScored = 0;
      for (const type of activeTypes) {
        const scores = scoredByType[type];
        totalScored += scores.size;
        if (!scores.size) continue;
        const b = byType[type];
        if (b.list.length > 1) {
          const out = this.blendAndDiversifyForYou(b.list, scores, b.primarySeed, listCap, b.signalAdj, viewerTaste.qualityFn, { genreDist: b.genreDist || null, clusters: b.clusters || [], klLambda: 0.45, clusterLambda: 0.20, calLimit: 40 });
          if (out.applied) { b.list = out.list; if (b.sigApplied) b.sigApplied.list = true; anyApplied = true; }
        }
        if (b.fresh && b.fresh.length > 1) {
          const out = this.blendAndDiversifyForYou(b.fresh, scores, b.primarySeed, freshCap, b.signalAdj, viewerTaste.qualityFn, { genreDist: b.genreDist || null, clusters: b.clusters || [], klLambda: 0.22, clusterLambda: 0.14, calLimit: 20 });
          if (out.applied) { b.fresh = out.list; if (b.sigApplied) b.sigApplied.fresh = true; anyApplied = true; }
        }
      }
      const ms = Date.now() - startedAt;
      if (!anyApplied) {
        client.saveStatus({ model, mode: "decisions", ok: false, scored: 0, pool: totalPool, tagged: taggedCount, ms, reason: lastReason || "no scores applied" }, "forYou");
        return noteSkip(lastReason || "no scores applied");
      }
      if (!allOk) {
        client.saveStatus({ model, mode: "decisions", ok: false, scored: totalScored, pool: totalPool, tagged: taggedCount, ms, reason: lastReason || "partial" }, "forYou");
        return noteSkip(`partial (${lastReason})`);
      }
      client.saveStatus({ model, mode: "decisions", ok: true, scored: totalScored, pool: totalPool, tagged: taggedCount, ms }, "forYou");
      return true;
    },

    async rerankForYouChat(key, model, byType, dropped, hiddenNames, extraSignals, viewerTaste) {
      const types = Object.keys(byType).filter((k) => byType[k].list.length > 1 || (byType[k].fresh && byType[k].fresh.length > 1));
      if (!types.length) return true;
      const startedAt = Date.now();
      const noteSkip = (reason, pool = 0) => {
        client.saveStatus({ model, mode: "chat", ok: false, scored: 0, pool, ms: Date.now() - startedAt, reason }, "forYou");
        if (typeof log === "function") log("for you AI rerank skipped", reason);
        return false;
      };
      const genreNames = viewerTaste.genreNames || {};
      const gNames = (gs) => (gs || []).map((g) => genreNames[g]).filter(Boolean).slice(0, 3).join("/");
      const clean = (s) => client.cleanText(s);
      const fmtCand = (r) => `${r[0]}|${clean(r[1])} (${String(r[4] || "").slice(0, 4)})|${gNames(r[3])}|${r[6] ? Number(r[6]).toFixed(1) : ""}|${r[9] || ""}`;
      const payload = [], pools = {}, freshPools = {};
      for (const type of types) {
        const b = byType[type];
        const seedsText = (b.topSeeds || []).slice(0, 20).map((s) => clean(s.name)).filter(Boolean).join("; ");
        if (seedsText) payload.push(`WATCHED ${type.toUpperCase()}: ${seedsText}`);
        const savedText = (b.savedSeeds || []).slice(0, 12).map((s) => clean(s.name)).filter(Boolean).join("; ");
        if (savedText) payload.push(`WATCHLIST ${type.toUpperCase()}: ${savedText}`);
        if (b.list.length > 1) {
          const cands = b.list.slice(0, 120);
          pools[type] = new Map(cands.map((r) => [r[0], r]));
          payload.push(`CANDIDATES ${type.toUpperCase()} (id|title (year)|genres|rating|lang):\n${cands.map(fmtCand).join("\n")}`);
        }
        if (b.fresh && b.fresh.length > 1) {
          const fc = b.fresh.slice(0, 50);
          freshPools[type] = new Map(fc.map((r) => [r[0], r]));
          payload.push(`NEW_CANDIDATES ${type.toUpperCase()}:\n${fc.map(fmtCand).join("\n")}`);
        }
      }
      const totalPool = Object.values(pools).reduce((a, m) => a + m.size, 0) + Object.values(freshPools).reduce((a, m) => a + m.size, 0);
      if (extraSignals.interested && extraSignals.interested.length) payload.push(`EXPLORED_TITLE_PAGES (positive curiosity): ${extraSignals.interested.slice(0, 12).map(clean).filter(Boolean).join("; ")}`);
      if (hiddenNames && hiddenNames.length) payload.push(`HIDDEN_NOT_INTERESTED (strong negative, avoid similar tone/vibe): ${hiddenNames.slice(0, 15).map(clean).filter(Boolean).join("; ")}`);
      if (dropped.length) payload.push(`DROPPED_OR_SKIPPED (avoid similar tone/vibe): ${dropped.slice(0, 12).map(clean).filter(Boolean).join("; ")}`);
      if (extraSignals.passedOver && extraSignals.passedOver.length) payload.push(`PASSED_OVER_REPEATEDLY (avoid/rotate away): ${extraSignals.passedOver.slice(0, 12).map(clean).filter(Boolean).join("; ")}`);
      const wantKeys = [...Object.keys(pools), ...Object.keys(freshPools).map((t) => "fresh_" + t)];
      const prompt = [
        "You are a film and TV recommendation reranker.",
        "Pick and rank the best matches for this viewer from ONLY the provided candidate integer IDs: up to 35 IDs per main list and up to 20 per fresh_ list.",
        "Match tone, pacing, storytelling quality, era, and language; avoid vibes similar to HIDDEN_NOT_INTERESTED and DROPPED_OR_SKIPPED; keep picks varied (no sequel clutter) and avoid repeating main picks in fresh_ lists.",
        `Return ONLY compact valid JSON with arrays of integer IDs for keys: ${wantKeys.join(", ")}. No prose, no markdown.`,
        "",
        ...payload,
      ].join("\n");
      const res = await client.chat({
        key,
        model,
        messages: [{ role: "user", content: prompt }],
        deadline: Date.now() + 14000,
        maxTokens: 2048,
        temperature: 0.2,
        jsonObject: true,
        lane: /:free$/i.test(model) ? "decisionsFree" : "decisions",
      });
      if (!res.ok) return noteSkip(res.reason, totalPool);
      const parsed = res.json;
      let applied = false, pickedTotal = 0;
      const applyChatBlend = (current, pool, chosenIds, b, isFresh) => {
        if (!Array.isArray(chosenIds) || !chosenIds.length) return { list: current, applied: false, count: 0 };
        const validIds = [], used = new Set();
        for (const rawId of chosenIds) {
          const id = Number(rawId);
          if (!Number.isInteger(id) || used.has(id) || !pool.has(id)) continue;
          used.add(id);
          validIds.push(id);
        }
        if (!validIds.length) return { list: current, applied: false, count: 0 };
        // Blend ONLY Chat's chosen picks (so rejected candidates never outrank Chat's own lower picks),
        // then append unpicked remainder — matching Billboard and Moods Chat parity!
        const pickedPool = validIds.map((id) => pool.get(id));
        const scores = new Map();
        const denom = Math.max(1, validIds.length - 1);
        validIds.forEach((id, rank) => {
          scores.set(id, { score: 3.0 - 1.65 * (rank / denom), p0: 0, conf: 0.85 });
        });
        const out = this.blendAndDiversifyForYou(
          pickedPool,
          scores,
          b.primarySeed,
          pickedPool.length,
          b.signalAdj,
          viewerTaste.qualityFn,
          {
            genreDist: b.genreDist || null,
            clusters: b.clusters || [],
            klLambda: isFresh ? 0.18 : 0.34,
            clusterLambda: isFresh ? 0.12 : 0.18,
            calLimit: isFresh ? 20 : 40,
          },
        );
        if (out.applied) {
          const tail = current.filter((x) => !used.has(x[0]));
          return { list: [...out.list, ...tail], applied: true, count: validIds.length };
        }
        return { list: current, applied: false, count: 0 };
      };
      for (const type of types) {
        const b = byType[type];
        if (pools[type]) {
          const resL = applyChatBlend(b.list, pools[type], parsed[type], b, false);
          if (resL.applied) { b.list = resL.list; if (b.sigApplied) b.sigApplied.list = true; applied = true; pickedTotal += resL.count; }
        }
        if (freshPools[type]) {
          const resF = applyChatBlend(b.fresh, freshPools[type], parsed["fresh_" + type], b, true);
          if (resF.applied) { b.fresh = resF.list; if (b.sigApplied) b.sigApplied.fresh = true; applied = true; pickedTotal += resF.count; }
        }
      }
      if (!applied) return noteSkip("no valid ids", totalPool);
      client.saveStatus({ model, mode: "chat", ok: true, scored: pickedTotal, pool: totalPool, ms: Date.now() - startedAt }, "forYou");
      return true;
    },
  };
}
