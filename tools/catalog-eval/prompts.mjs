// The 60 prompts, and an independent reading of their filters: it works on the sample's own rows, not on the
// catalog's SQL, so it can catch a title that got past the real ones.

import { readFileSync } from "node:fs";

export const readPrompts = (url = new URL("./prompts.jsonl", import.meta.url)) =>
  readFileSync(url, "utf8").trim().split("\n").map((line) => JSON.parse(line));

const RULES = {
  media: (t, v) => v === "all" || t.media === v,
  genres: (t, v) => v.split(",").every((g) => t.genreIds.includes(Number(g))),
  excludeGenres: (t, v) => !v.split(",").some((g) => t.genreIds.includes(Number(g))),
  runtimeMax: (t, v) => t.runtime != null && t.runtime <= Number(v),
};

/** The filters a title breaks. An unknown filter is an error, not a pass. */
export function brokenFilters(title, filters) {
  return Object.entries(filters).filter(([name, value]) => {
    if (!RULES[name]) throw new Error(`No check for the filter ${name}`);
    return !RULES[name](title, String(value));
  }).map(([name]) => name);
}

/** Everything wrong with the prompt file, in words. */
export function promptProblems(prompts, rows) {
  const byId = new Map(rows.map((r) => [r.catalogId, r]));
  const problems = [];
  const ids = new Set();
  for (const p of prompts) {
    if (ids.has(p.id)) problems.push(`${p.id}: twice`);
    ids.add(p.id);
    if (!["dev", "held"].includes(p.split)) problems.push(`${p.id}: split ${p.split}`);
    if ((p.kind === "none") !== (p.targets.length === 0)) problems.push(`${p.id}: targets don't match its kind`);
    for (const id of p.targets) {
      const title = byId.get(id);
      if (!title) problems.push(`${p.id}: ${id} isn't in the sample`);
      else for (const name of brokenFilters(title, p.filters)) problems.push(`${p.id}: ${id} ${title.title} breaks ${name}`);
    }
    for (const id of p.avoid || []) {
      if (!byId.has(id)) problems.push(`${p.id}: ${id} isn't in the sample`);
      if (p.targets.includes(id)) problems.push(`${p.id}: ${id} is both wanted and not`);
    }
  }
  const groups = new Map();
  for (const p of prompts) if (p.pair) groups.set(p.pair, [...(groups.get(p.pair) || []), p]);
  for (const [pair, list] of groups) {
    const same = (pick) => new Set(list.map((p) => JSON.stringify(pick(p)))).size === 1;
    if (new Set(list.map((p) => p.lang)).size !== list.length || list.length !== 3) problems.push(`${pair}: not one per language`);
    if (!same((p) => [p.split, p.kind, p.filters, p.targets])) problems.push(`${pair}: its translations differ in more than words`);
  }
  return problems;
}
