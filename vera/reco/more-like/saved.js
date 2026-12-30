// Vera: the title page's finished answers (More Like This, Trailers & More, Collection), saved on this device so
// opening a title again is instant, also after a restart. Only complete answers, the same for every viewer: the
// viewer's own rules run on each read, in more(). Rules: vera/proofs/MoreLikeCacheSpec.lean.
import { resolveHost } from "../host.js";

export function createSavedAnswers(deps = {}) {
  const host = resolveHost(deps.host);
  const PREFIX = "vera.more:";
  const INDEX = "vera.moreSaved"; // (each saved key and when: { key: at })
  const VERSION = 2; // Earlier answers may contain trailers from a marked parent.

  function readJson(key) {
    try {
      const d = JSON.parse(host.local.getItem(key) || "null");
      return d && typeof d === "object" && !Array.isArray(d) ? d : null;
    } catch (_) {
      return null; // (cut short or not ours: as if it were not there)
    }
  }

  return {
    SAVED_MAX: 40,
    SAVED_AGE: 7 * 86400000,
    SAVED_CHARS: 40000,

    // { answer, stale }: stale = show it, and ask again in the background for the next open
    read(key, tvdbFp, today) {
      const s = readJson(PREFIX + key);
      if (!s) return null;
      const age = Date.now() - Number(s.at);
      if (s.v !== VERSION || !(age >= 0 && age <= this.SAVED_AGE) || !s.answer || !Array.isArray(s.answer.like) || !Array.isArray(s.answer.videos)) {
        this.drop(key);
        return null;
      }
      if (s.tvdbFp !== tvdbFp) return null;
      const answer = { ...s.answer, complete: true, aiFailed: false };
      if (answer.collection && Array.isArray(answer.collection._pinnedKeys)) {
        answer.collection = { ...answer.collection, _pinnedKeys: new Set(answer.collection._pinnedKeys) };
      }
      if (s.day !== today && answer.collection && Array.isArray(answer.collection.items)) {
        answer.collection = {
          ...answer.collection,
          items: answer.collection.items.map((x) => (x && "upcoming" in x
            ? { ...x, upcoming: !!(x.releaseDate && x.releaseDate.length === 10 && x.releaseDate > today) }
            : x)),
        };
      }
      return { answer, stale: !!s.aiLate || s.day !== today };
    },

    write(key, tvdbFp, today, { complete, aiFailed, ...answer }, aiLate) {
      if (!complete) return;
      const pinned = answer.collection && answer.collection._pinnedKeys;
      if (pinned instanceof Set) answer.collection = { ...answer.collection, _pinnedKeys: [...pinned] }; // (JSON has no Set)
      const at = Date.now();
      const text = JSON.stringify({ v: VERSION, at, day: today, tvdbFp, aiLate: !!aiLate, answer });
      if (text.length > this.SAVED_CHARS) {
        this.drop(key);
        return;
      }
      const index = readJson(INDEX) || {};
      index[key] = at;
      const oldest = Object.keys(index).sort((a, b) => Number(index[a]) - Number(index[b]));
      for (const k of oldest.slice(0, Math.max(0, oldest.length - this.SAVED_MAX))) {
        delete index[k];
        host.local.removeItem(PREFIX + k);
      }
      try {
        // (the index first: an answer it doesn't list would never be cleared)
        host.local.setItem(INDEX, JSON.stringify(index));
        host.local.setItem(PREFIX + key, text);
      } catch (_) {
        this.clear(); // storage is full: these are the ones to do without
      }
    },

    drop(key) {
      host.local.removeItem(PREFIX + key);
      const index = readJson(INDEX);
      if (!index || !(key in index)) return;
      delete index[key];
      try { host.local.setItem(INDEX, JSON.stringify(index)); } catch (_) { /* full: the old index still lists it, harmless */ }
    },

    clear() {
      for (const k of Object.keys(readJson(INDEX) || {})) host.local.removeItem(PREFIX + k);
      host.local.removeItem(INDEX);
    },
  };
}
