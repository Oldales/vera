import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { EMBED_DIMS, normalizeVector, queryInput } from "../../catalog-shared/vector.mjs";
import { APP_OFF, APP_ON, prepare, score } from "../blind.mjs";
import { appFilters } from "../app-page.mjs";
import { readSample } from "../local-catalog.mjs";
import { openPilot } from "../local-index.mjs";
import { bootstrapDiff, mean, ndcgAt, recallAt, reciprocalRank } from "../metrics.mjs";
import { brokenFilters, promptProblems, readPrompts } from "../prompts.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const { rows, version } = readSample();
const prompts = readPrompts();
const { runs, catalogVersion } = read("../results/runs.json");
const { systems } = read("../results/summary.json");

test("sample and prompt splits match the saved run, including translated groups", () => {
  assert.equal(version, catalogVersion);
  assert.equal(rows.length, 2000);
  assert.equal(new Set(rows.map((t) => t.catalogId)).size, rows.length);
  assert.equal(prompts.length, 60);
  assert.equal(prompts.filter((p) => p.split === "held").length, 20);
  assert.deepEqual(promptProblems(prompts, rows), []);
});

test("both saved app pages respect the controls, contain no duplicates and reproduce held-out recall", () => {
  const byId = new Map(rows.map((t) => [t.catalogId, t]));
  for (const name of [APP_OFF, APP_ON]) {
    const records = [];
    for (const p of prompts) {
      const page = runs[name][p.id];
      assert.equal(new Set(page).size, page.length);
      for (const id of page) assert.deepEqual(brokenFilters(byId.get(id), appFilters(p.filters)), [], p.id);
      if (p.split === "held" && p.targets.length) {
        const hits = p.targets.filter((id) => page.slice(0, 10).includes(id));
        records.push(hits.length / p.targets.length);
      }
    }
    assert.equal(records.length, systems[name].held.prompts);
    assert.equal(Number(mean(records).toFixed(3)), systems[name].held.recall10);
  }
});

test("worked recall, reciprocal rank, nDCG and grouped resampling", () => {
  assert.equal(recallAt(["a", "b", "c"], ["b", "c"], 2), 0.5);
  assert.equal(recallAt(["a"], [], 10), null);
  assert.equal(reciprocalRank(["a", "b"], ["b"]), 0.5);
  assert.equal(ndcgAt(["a", "b"], { a: 0, b: 3 }, 10), 1 / Math.log2(3));
  assert.equal(ndcgAt(["a"], { a: 0 }, 10), null);
  assert.throws(() => ndcgAt(["a"], {}, 10), /Not judged/);
  const pairs = [0, 0.25, 0.5].map((a) => ({ group: "one idea", a, b: a + 0.5 }));
  assert.deepEqual(bootstrapDiff(pairs), { groups: 1, diff: 0.5, low: 0.5, high: 0.5 });
});

test("the shipped Mood packet matches the ranks and is blank for a fresh review", () => {
  const prepared = prepare({ rows, prompts, runs });
  const packet = readFileSync(new URL("../results/moods.jsonl", import.meta.url), "utf8").trim().split("\n").map(JSON.parse);
  const [instructions, ...items] = packet;
  assert.equal(instructions.instructions, prepared.packet.instructions);
  assert.deepEqual(items, Object.entries(prepared.packet.questions).map(([id, q]) => ({ id, ...q })));
  assert.deepEqual(read("../results/moods.answers.json"), prepared.form);
});

test("pooled sheets omit ranks and labels, and reject stale or incomplete judgments", () => {
  const p = { split: "held", lang: "fr", text: "a mystery", id: "p" };
  const [a, b] = rows.map((t) => t.catalogId);
  const prepared = prepare({ rows, prompts: [p], runs: { [APP_OFF]: { p: [a, b] }, [APP_ON]: { p: [b, a] } } });
  assert.deepEqual(Object.keys(prepared.packet.questions[1]), ["description", "titles"]);
  assert.equal(prepared.packet.questions[1].titles.length, 2);
  const form = { ...prepared.form, reviewer: "model" };
  assert.throws(() => score(prepared, form), /invalid grade/);
  assert.throws(() => score(prepared, { ...form, run: "stale" }), /different run/);
  assert.throws(() => score(prepared, { ...form, reviewer: null }), /human or model/);
  form.answers[1] = prepared.key[1].pool.map((id) => id === b ? 3 : 0);
  const result = score(prepared, form);
  assert.equal(result.held.on, 1);
  assert.equal(result.languages.fr.off, 1 / Math.log2(3));
});

test("blind preference decodes the side actually shown and counts ties separately", () => {
  const [a, b, c] = rows.map((t) => t.catalogId);
  const prepared = prepare({ rows, pairs: [{ seed: a, off: [b], on: [c] }, { seed: b, off: [a], on: [c] }] });
  const form = { ...prepared.form, reviewer: "human" };
  assert.throws(() => score(prepared, form), /invalid preference/);
  const first = prepared.packet.questions[1];
  form.answers[1] = first.left[0].startsWith(rows[2].title + " ·") ? "left" : "right";
  form.answers[2] = "tie";
  assert.deepEqual(score(prepared, form), { reviewer: "human", wins: 1, losses: 0, ties: 1 });
});

test("openPilot wires the Workers AI payload/response contract through the real Mood route", async () => {
  const work = mkdtempSync(join(tmpdir(), "vera-eval-pilot-"));
  const seen = [];
  const vec = (text) => {
    const out = new Float64Array(EMBED_DIMS);
    for (const w of String(text).toLowerCase().match(/[a-z0-9]+/g) || ["x"]) {
      let h = 2166136261;
      for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 16777619);
      out[(h >>> 0) % EMBED_DIMS] += h & 1024 ? 1 : -1;
    }
    return Array.from(normalizeVector(out));
  };
  let pilot;
  try {
    pilot = await openPilot({
      work,
      embedder: {
        tokens: () => 0,
        embed: async (texts) => {
          seen.push(texts);
          return texts.map(vec);
        },
      },
    });
    seen.length = 0;
    const r = await pilot.ask("/v1/moods/search", { v: 1, description: "cozy rain mystery", filters: {}, limit: 10 });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.mode, "hybrid");
    assert.ok(r.json.items.length > 0);
    assert.deepEqual(seen, [[queryInput("cozy rain mystery")]]);
  } finally {
    pilot?.close();
    rmSync(work, { recursive: true, force: true });
  }
});
