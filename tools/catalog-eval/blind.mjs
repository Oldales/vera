// Pooled grading for custom Moods and left/right preference for More Like This.
// Give the reviewer the packet alone. The score command requires the same underlying run and complete answers.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mean, ndcgAt, seeded, shuffled } from "./metrics.mjs";
import { readSample } from "./local-catalog.mjs";
import { readPrompts } from "./prompts.mjs";

export const APP_OFF = "Mood page without description search";
export const APP_ON = "Mood page with description search";
const hash = (data) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const top = (list) => {
  if (!Array.isArray(list) || new Set(list).size !== list.length) throw new Error("Missing list or repeated title");
  return list.slice(0, 10);
};

export function prepare({ rows, prompts, runs, pairs }) {
  const titles = new Map(rows.map((t) => [t.catalogId, t]));
  const describe = (id) => {
    const t = titles.get(id);
    if (!t) throw new Error(`Unknown title ${id}`);
    return [t.title, t.year, t.media, t.runtime && `${t.runtime}m`, t.subgenres.join(", "),
      ...t.people.filter(([, , r]) => r === "director" || r === "creator").slice(0, 2).map(([, name]) => name),
      t.overview?.slice(0, 240)].filter(Boolean).join(" · ");
  };
  const more = !!pairs;
  const cases = more ? pairs : prompts.filter((p) => p.split === "held");
  if (!cases.length) throw new Error("No cases to judge");
  const key = {}, questions = {}, answers = {};
  for (const [i, item] of cases.entries()) {
    const id = String(i + 1);
    const off = top(more ? item.off : runs[APP_OFF][item.id]);
    const on = top(more ? item.on : runs[APP_ON][item.id]);
    const random = seeded(`blind-v1/${item.seed || item.id}`);
    if (more) {
      const leftOn = random() < 0.5;
      const [left, right] = leftOn ? [on, off] : [off, on];
      questions[id] = { seed: describe(item.seed), left: left.map(describe), right: right.map(describe) };
      key[id] = { leftOn };
      answers[id] = null;
    } else {
      const pool = shuffled([...new Set([...off, ...on])], random);
      questions[id] = { description: item.text, titles: pool.map(describe) };
      key[id] = { off, on, pool, lang: item.lang };
      answers[id] = Array(pool.length).fill(null);
    }
  }
  const instructions = more
    ? "For each seed pick the better ordered list for someone who liked it. Answer left, right or tie."
    : "Grade each title in the displayed order for how well it matches the description. 0 miss, 1 weak, 2 good, 3 strong. A whole list can miss.";
  const run = hash({ questions, key });
  return { key, packet: { instructions, questions }, form: { run, reviewer: null, answers }, more };
}

export function score({ key, form, more }, { run, reviewer, answers }) {
  if (run !== form.run) throw new Error("Scores belong to a different run");
  if (!["human", "model"].includes(reviewer)) throw new Error("Set reviewer to human or model");
  if (Object.keys(answers).length !== Object.keys(key).length) throw new Error("Expected one answer per case");
  if (more) {
    const result = { reviewer, wins: 0, losses: 0, ties: 0 };
    for (const [id, { leftOn }] of Object.entries(key)) {
      const vote = answers[id];
      if (!["left", "right", "tie"].includes(vote)) throw new Error(`Missing or invalid preference for ${id}`);
      if (vote === "tie") result.ties++;
      else if ((vote === "left") === leftOn) result.wins++;
      else result.losses++;
    }
    return result;
  }
  const results = [];
  for (const [id, { off, on, pool, lang }] of Object.entries(key)) {
    const grades = answers[id];
    if (!Array.isArray(grades) || grades.length !== pool.length || !grades.every((x) => Number.isInteger(x) && x >= 0 && x <= 3)) {
      throw new Error(`Missing or invalid grade for ${id}`);
    }
    const byId = Object.fromEntries(pool.map((t, j) => [t, grades[j]]));
    results.push({ lang, off: ndcgAt(off, byId, 10), on: ndcgAt(on, byId, 10) });
  }
  function summarize(list) {
    const off = mean(list.map((r) => r.off));
    const on = mean(list.map((r) => r.on));
    return { prompts: list.length, allMiss: list.filter((r) => r.on === null).length, off, on, relativeGain: off ? on / off - 1 : null };
  }
  return {
    reviewer, metric: "nDCG@10", held: summarize(results),
    languages: Object.fromEntries(["en", "es", "fr"].map((lang) => [lang, summarize(results.filter((r) => r.lang === lang))])),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, path, pairsPath] = process.argv.slice(2);
  const json = (p) => JSON.parse(readFileSync(p, "utf8"));
  const { rows, version } = readSample();
  const data = pairsPath ? { pairs: json(pairsPath) } : json(new URL("./results/runs.json", import.meta.url));
  if (!pairsPath && version !== data.catalogVersion) throw new Error("Rerun on the current catalog");
  const prepared = prepare({ rows, prompts: readPrompts(), ...data });
  if (mode === "prepare" && path) {
    // One question per line so multiple reviewers can split up the work without seeing system labels.
    const lines = Object.entries(prepared.packet.questions).map(([id, q]) => JSON.stringify({ id, ...q }));
    writeFileSync(`${path}.jsonl`, [JSON.stringify({ instructions: prepared.packet.instructions }), ...lines, ""].join("\n"), { flag: "wx" });
    writeFileSync(`${path}.answers.json`, JSON.stringify(prepared.form, null, 1) + "\n", { flag: "wx" });
  } else if (mode === "score" && path) {
    console.log(JSON.stringify(score(prepared, json(path)), null, 2));
  } else throw new Error("Usage: node blind.mjs prepare <prefix> [pairs.json] or score <answers.json> [pairs.json]");
}
