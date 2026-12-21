import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The search set (vera/test/search-set): real searches with the title that should come first.
// VeraSearchRankingTest.kt (run via `cd tv && ./gradlew testMobileDebugUnitTest`) ranks the recorded answers directly
// against Models.kt (`Row.from`, `Title.from`) and checks baseline.json; pass `-Dvera.searchSetSave=true` to update it.
const read = (name) => JSON.parse(readFileSync(new URL(`../search-set/${name}`, import.meta.url), "utf8"));
const queries = read("queries.json"), answers = read("answers.json"), baseline = read("baseline.json");

// (a query whose lists didn't all answer while recording isn't scored: AIOMetadata was down or overloaded for part of
// 2026-11-22's recording. It waits for `record.mjs --failed`; the baseline holds only fully recorded ones)
const complete = (q) => !!answers.queries[q] && answers.queries[q].rows.every((r) => r.state === "Ready");

test("every query has its wanted title's id; the baseline's are fully recorded", (t) => {
  const seen = new Set();
  for (const item of queries) {
    assert.ok(!seen.has(item.q), `"${item.q}" twice`);
    seen.add(item.q);
    assert.ok(item.want.id || item.want.ids?.length, `"${item.q}": no id for ${item.want.name}`);
  }
  for (const q of baseline.passing) {
    assert.ok(seen.has(q), `baseline's "${q}" isn't a query`);
    assert.ok(complete(q), `baseline's "${q}" isn't fully recorded`);
  }
  const waiting = queries.filter((x) => !complete(x.q)).map((x) => x.q);
  if (waiting.length) t.diagnostic(`${waiting.length} queries wait for record.mjs --failed: ${waiting.join(", ")}`);
});
