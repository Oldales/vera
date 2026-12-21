import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compareRecommendations, groupsOf } from "../../tools/vector-recommendations.mjs";

const data = (name) => JSON.parse(readFileSync(new URL("../../tools/" + name, import.meta.url)));

test("each held-out interest counts once per media type, regardless of translations", () => {
  const p = { id: "a", pair: "snow", split: "held", targets: ["movie:1", "tv:2", "movie:3"] };
  assert.deepEqual([...groupsOf([p, { ...p, id: "b" }, { ...p, pair: "other", split: "dev" }])],
    [["snow/movie", ["movie:1", "movie:3"]]]);
});

test("pilot recommendation replay uses real app results, keeps history out and preserves the judged pair order", async () => {
  const { summary, moreLike, forYou } = await compareRecommendations();
  assert.equal(summary.groups, 8);
  assert.equal(moreLike.length, 24);
  assert.equal(forYou.length, 48);
  for (const { seed, off, on } of moreLike) {
    for (const ids of [off, on]) {
      assert.equal(new Set(ids).size, 20);
      assert.equal(ids.length, 20);
      assert.ok(!ids.includes(seed));
      assert.ok(ids.every((id) => id.split(":")[0] === seed.split(":")[0]));
    }
  }
  for (const { target, history, stress, off, on } of forYou) {
    assert.equal(history.includes("tv:30983"), stress);
    assert.ok(!history.includes(target));
    for (const ids of [off, on]) {
      assert.equal(ids.length, 20);
      assert.equal(new Set(ids).size, ids.length);
      assert.ok(ids.every((id) => !history.includes(id)));
    }
  }
  for (const pairs of [moreLike, forYou]) {
    assert.ok(pairs.some(({ off, on }) => on.some((id) => !off.includes(id))), "semantic lists need to affect the result");
  }
  assert.deepEqual(moreLike, data("vector-more-like.json"));
  assert.deepEqual({ summary, forYou }, data("vector-recommendations.json"));
});
