// Vera: pure helpers every AI feature shares (split out of the old vera/ai.js): prompt-safe text, the franchise stem
// that spaces sequels apart, percentile calibration of Decisions scores, and the viewer's taste summary lines.
// No state and no I/O, so For you, More Like This, Billboard and Moods rank the same way. Synced into
// dxbi.plugin.js by `node vera/sync-modules.mjs`.

export function aiFiniteNum(v) {
  return typeof v === "number"
    ? Number.isFinite(v)
    : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v));
}

export function aiCleanText(s) {
  return String(s || "").replace(/[|\r\n]+/g, " ").replace(/\s+/g, " ").trim();
}

export function aiSafeText(s) {
  return String(s || "").replace(/[<>&"']/g, "").trim();
}


// Shared scoring utilities: franchise stem normalization & percentile calibration
export function aiStem(title) {
  const s = String(title || "").toLowerCase()
    .replace(/^(?:the|a|an)\s+/, "")
    .split(/\s*(?::| - | – | — )\s*/)[0]
    .replace(/\s+(?:part\s*)?(?:\d+|ii|iii|iv|v|vi|vii|viii|ix|x)$/i, "")
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return s.length >= 4 ? s : null;
}

export function aiCalibrateDecisions(rawEntries) {
  const pctById = new Map();
  if (!rawEntries.length) return pctById;
  const sorted = [...rawEntries].sort((a, b) => a.rawD - b.rawD);
  if (sorted.length === 1) {
    pctById.set(sorted[0].id, sorted[0].rawD);
    return pctById;
  }
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1].rawD === sorted[i].rawD) j++;
    const avgRank = (i + j) / 2;
    const pct = avgRank / (sorted.length - 1);
    for (let k = i; k <= j; k++) pctById.set(sorted[k].id, pct);
    i = j + 1;
  }
  return pctById;
}

// (RecommendationSpec.lean, Section 10: anchoredCalMilli)
// Anchors percentile stretch by the batch's actual ceiling `maxRaw` so a uniformly weak batch
// can never inflate above its own best raw score.
export function aiAnchoredCalibrate(rawD, pct, maxRaw) {
  const r = Math.min(1, Math.max(0, Number(rawD) || 0));
  const p = Math.min(1, Math.max(0, Number(pct) || 0));
  const m = Math.min(1, Math.max(0, Number(maxRaw) || 0));
  return 0.6 * r + 0.4 * (p * m);
}

export function aiFormatTasteLines(taste, { compact = false } = {}) {
  if (!taste || typeof taste !== "object") return [];
  const clean = (s) => aiCleanText(s);
  const cleanHint = (s) => String(s || "").replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  const lines = [];
  const bits = [];
  if (Number.isFinite(taste.movieShare)) {
    const mPct = Math.round(taste.movieShare * 100);
    bits.push(`Split: ${mPct}% movies, ${100 - mPct}% series`);
  }
  if (Array.isArray(taste.topGenres) && taste.topGenres.length) bits.push(`Top genres: ${taste.topGenres.slice(0, 5).map(clean).join(", ")}`);
  if (Array.isArray(taste.topHours) && taste.topHours.length) bits.push(`Watch hours: ${taste.topHours.slice(0, 5).map(clean).join(", ")}`);
  if (Array.isArray(taste.topLangs) && taste.topLangs.length) bits.push(`Languages: ${taste.topLangs.slice(0, 4).map(clean).join(", ")}`);
  if (Array.isArray(taste.topCreators) && taste.topCreators.length) bits.push(`Favorite creators: ${taste.topCreators.slice(0, 4).map(clean).join(", ")}`);
  if (Array.isArray(taste.topNets) && taste.topNets.length) bits.push(`Favorite studios: ${taste.topNets.slice(0, 3).map(clean).join(", ")}`);
  if (bits.length) lines.push(`TASTE SUMMARY: ${bits.join(" | ")}`);
  if (Array.isArray(taste.clusters) && taste.clusters.length > 1) {
    lines.push("", "DISTINCT TASTE CLUSTERS (satisfy each interest, do not average them together):");
    for (const c of taste.clusters.slice(0, 4)) {
      const pct = Math.round((Number(c.share) || 0) * 100);
      const anchors = Array.isArray(c.anchorNames) && c.anchorNames.length ? c.anchorNames.slice(0, 3).map(clean).join(", ") : "";
      const lang = c.topLang ? ` [${clean(c.topLang)}]` : "";
      lines.push(`- Cluster ${c.id + 1} (${pct}%)${lang}${anchors ? `: e.g. ${anchors}` : ""}`);
    }
  }
  if (Array.isArray(taste.liked) && taste.liked.length) {
    lines.push("", "EXPLICITLY LOVED (strongest positive signal):");
    for (const lk of taste.liked.slice(0, compact ? 5 : 8)) lines.push(`- ${clean(lk)}`);
  }
  if (Array.isArray(taste.watched) && taste.watched.length) {
    lines.push("", "TOP WATCHED:");
    for (const w of taste.watched.slice(0, compact ? 8 : 16)) {
      const meta = [w.type, w.eng, Array.isArray(w.genres) ? w.genres.slice(0, 3).join("/") : "", w.lang].filter(Boolean).join(", ");
      const th = w.tagHint ? ` ${cleanHint(w.tagHint)}` : (Array.isArray(w.tags) && w.tags.length ? ` [${w.tags.slice(0, 4).map(clean).join(", ")}]` : "");
      lines.push(`- ${clean(w.name)}${meta ? ` (${meta})` : ""}${th}`);
    }
  }
  if (!compact && Array.isArray(taste.saved) && taste.saved.length) {
    lines.push("", "SAVED TO WATCHLIST (strong positive intent):");
    for (const s of taste.saved.slice(0, 10)) {
      const meta = [s.type, Array.isArray(s.genres) ? s.genres.slice(0, 3).join("/") : "", s.lang].filter(Boolean).join(", ");
      const th = s.tagHint ? ` ${cleanHint(s.tagHint)}` : (Array.isArray(s.tags) && s.tags.length ? ` [${s.tags.slice(0, 4).map(clean).join(", ")}]` : "");
      lines.push(`- ${clean(s.name)}${meta ? ` (${meta})` : ""}${th}`);
    }
  }
  if (!compact && Array.isArray(taste.explored) && taste.explored.length) {
    lines.push("", "EXPLORED TITLE PAGES (positive curiosity):");
    for (const e of taste.explored.slice(0, 8)) lines.push(`- ${clean(e)}`);
  }
  if (Array.isArray(taste.hidden) && taste.hidden.length) {
    lines.push("", "HIDDEN / NOT INTERESTED (strong negative — avoid similar vibe):");
    for (const h of taste.hidden.slice(0, compact ? 8 : 12)) lines.push(`- ${clean(h)}`);
  }
  if (Array.isArray(taste.dropped) && taste.dropped.length) {
    lines.push("", "ABANDONED EARLY (<10% watched — mild negative):");
    for (const d of taste.dropped.slice(0, compact ? 5 : 8)) lines.push(`- ${clean(d)}`);
  }
  if (!compact && Array.isArray(taste.passedOver) && taste.passedOver.length) {
    lines.push("", "REPEATEDLY PASSED OVER (rotate away):");
    for (const p of taste.passedOver.slice(0, 8)) lines.push(`- ${clean(p)}`);
  }
  return lines;
}

