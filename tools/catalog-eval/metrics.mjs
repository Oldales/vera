// The evaluation's arithmetic: pure, and tested on worked examples (test/eval.test.mjs).

export const recallAt = (ranked, targets, k) => (targets.length
  ? ranked.slice(0, k).filter((id) => targets.includes(id)).length / Math.min(k, targets.length) : null);

/** 1 over the place of the first target, 0 when none was returned. */
export function reciprocalRank(ranked, targets) {
  if (!targets.length) return null;
  const at = ranked.findIndex((id) => targets.includes(id));
  return at < 0 ? 0 : 1 / (at + 1);
}

const gain = (grade, i) => (2 ** grade - 1) / Math.log2(i + 2);

/**
 * nDCG@k for grades 0-3. `grades` holds every judged title of the prompt, whichever system found it. Null when no
 * judged title has a grade above 0 (there is no order to get right), and an error when one of the first k was never
 * judged: an unjudged title isn't a bad one.
 */
export function ndcgAt(ranked, grades, k) {
  const top = ranked.slice(0, k);
  const missing = top.filter((id) => !Object.hasOwn(grades, id));
  if (missing.length) throw new Error(`Not judged: ${missing.join(", ")}`);
  const ideal = Object.values(grades).sort((a, b) => b - a).slice(0, k).reduce((sum, g, i) => sum + gain(g, i), 0);
  return ideal ? top.reduce((sum, id, i) => sum + gain(grades[id], i), 0) / ideal : null;
}

export const mean = (values) => {
  const known = values.filter((v) => v !== null);
  return known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
};

export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

/** A seeded generator (mulberry32), so a shuffle or a bootstrap gives the same answer every time. */
export function seeded(seed) {
  let a = [...String(seed)].reduce((h, c) => Math.imul(h ^ c.codePointAt(0), 16777619), 2166136261);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffled(list, random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * `b` minus `a` with a 95% range. `pairs` are `{group, a, b}`; whole groups are drawn again, because a prompt and
 * its two translations are one idea, not three.
 */
export function bootstrapDiff(pairs, { rounds = 4000, seed = "vera" } = {}) {
  const groups = new Map();
  for (const p of pairs) groups.set(p.group, [...(groups.get(p.group) || []), p.b - p.a]);
  const lists = [...groups.values()];
  if (!lists.length) return null;
  const random = seeded(seed);
  const diffs = [];
  for (let r = 0; r < rounds; r++) diffs.push(mean(lists.flatMap(() => lists[Math.floor(random() * lists.length)])));
  return { diff: mean(lists.flat()), low: percentile(diffs, 2.5), high: percentile(diffs, 97.5), groups: lists.length };
}

/** Titles two lists share, over the list length. */
export const overlapAt = (a, b, k) => a.slice(0, k).filter((id) => b.slice(0, k).includes(id)).length / k;
