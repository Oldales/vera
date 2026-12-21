import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildSyntheticProfiles, createSandbox } from "../../tools/for-you-bench.mjs";

const plugin = readFileSync(new URL("../../../dxbi.plugin.js", import.meta.url), "utf8");
const profiles = buildSyntheticProfiles();

async function recommend(profile, on) {
  const calls = [];
  const forYouCalls = [];
  const box = createSandbox(plugin, profile, { veraVectorForYou: on });
  const record = (media, id, semantic) => {
    calls.push({ media, id, semantic });
    return [{ id: 8000000 + id, title: "Nearby " + id, name: "Nearby " + id, poster_path: "/near",
      genre_ids: [18], release_date: "2020-02-02", first_air_date: "2020-02-02", vote_count: 500, vote_average: 8 }];
  };
  box.veraCatalog.enabled = () => true;
  box.veraCatalog.fetchNeighbors = async (media, id) => record(media, id, false);
  box.veraCatalog.fetchNeighborLists = async (media, id) => ({ neighbors: record(media, id, true), semantic: [] });
  box.veraCatalog.fetchForYouVectors = async (req) => {
    forYouCalls.push(req);
    return [];
  };
  const answer = await box.veraSearch.forYou(structuredClone(profile.library), [...profile.skipIds], 30, 20, [...profile.hiddenNames]);
  assert.ok(answer.list.length > 0);
  return { calls, forYouCalls, ids: [...answer.list, ...answer.fresh].map((r) => r._id) };
}

for (const name of ["mixed-viewer", "drama-plus-distinct"]) {
  test("For You: Tower D posts bounded taste seeds per active media and keeps exact Layer 2 fallback for " + name, async () => {
    const p = profiles.find((x) => x.id === name);
    const off = await recommend(p, false);
    const on = await recommend(p, true);
    const requests = (r) => r.calls.map(({ media, id }) => media + "/" + id);
    assert.deepEqual(requests(on), requests(off));
    assert.equal(on.calls.some((c) => c.semantic), false, "For You never uses per-seed ?semantic=1");
    assert.deepEqual(on.ids, off.ids, "empty Tower D answer falls back cleanly to exact Layer 2 list");
    assert.equal(off.forYouCalls.length, 0);
    const medias = on.forYouCalls.map((c) => c.media).sort();
    assert.deepEqual(medias, name === "mixed-viewer" ? ["movie", "tv"] : ["movie"]);
    for (const c of on.forYouCalls) {
      assert.ok(c.seeds.length >= 1 && c.seeds.length <= 24, `bounded seeds: ${c.seeds.length}`);
      assert.ok((c.negIds || []).length <= 16);
    }
  });
}
