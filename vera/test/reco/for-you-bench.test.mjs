import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { repoRoot } from "../repo.mjs";
import {
  buildSyntheticProfiles,
  canonicalStem,
  resolveLibraryExclusionSet,
} from "../../tools/for-you-bench.mjs";

const BENCH = join(repoRoot, "vera/tools/for-you-bench.mjs");

const EXPECTED_PROFILES = [
  "en-cinephile",
  "ja-anime-fan",
  "ko-drama-fan",
  "mixed-viewer",
  "drama-plus-distinct",
  "binge-shift",
  "one-off",
  "bulk-import",
];

const NULL_TARGET_LANG_PROFILES = new Set([
  "en-cinephile",
  "drama-plus-distinct",
  "one-off",
  "bulk-import",
]);

const MOMENTUM_PROFILES = new Set(["binge-shift", "one-off", "bulk-import"]);

test("for-you-bench --synthetic --json runs all 8 profiles in < 5s with valid RecSys, AI, and hygiene metrics", () => {
  const t0 = performance.now();
  const raw = execFileSync(process.execPath, [BENCH, "--synthetic", "--json"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 5000, `benchmark took ${elapsedMs.toFixed(0)}ms (expected < 5000ms)`);

  const report = JSON.parse(raw);
  assert.equal(report.sourceMode, "synthetic");
  assert.equal(report.hygieneOk, true);
  assert.equal(report.summary.profileCount, 8);
  assert.deepEqual(Object.keys(report.profiles), EXPECTED_PROFILES);

  for (const id of EXPECTED_PROFILES) {
    const p = report.profiles[id];
    assert.ok(p.holdouts > 0, `${id} has holdouts`);
    assert.ok(p.recall10 >= 0 && p.recall10 <= 1, `${id} recall10 in [0,1]`);
    assert.ok(p.recall20 >= p.recall10 && p.recall20 <= 1, `${id} recall20 monotonic`);
    assert.ok(p.recall30 >= p.recall20 && p.recall30 <= 1, `${id} recall30 monotonic`);
    assert.ok(p.mrr >= 0 && p.mrr <= 1, `${id} mrr in [0,1]`);
    assert.ok(p.listCount > 0, `${id} non-empty listCount`);
    assert.ok(p.freshCount > 0, `${id} non-empty freshCount`);
    assert.equal(p.listIds.length, p.listCount);
    assert.equal(p.freshIds.length, p.freshCount);
    assert.equal(p.freshMovieCount + p.freshSeriesCount, p.freshCount);

    if (NULL_TARGET_LANG_PROFILES.has(id)) {
      assert.equal(p.freshTargetLangShare, null, `${id} freshTargetLangShare is null`);
    } else {
      assert.equal(typeof p.freshTargetLangShare, "number", `${id} freshTargetLangShare is number`);
      assert.ok(p.freshTargetLangShare >= 0 && p.freshTargetLangShare <= 1, `${id} freshTargetLangShare in [0,1]`);
    }

    // Objective RecSys metrics
    assert.ok(Number.isFinite(p.klMiscalibration) && p.klMiscalibration >= 0, `${id} klMiscalibration finite >= 0`);
    assert.ok(Number.isFinite(p.genreEntropy) && p.genreEntropy >= 0 && p.genreEntropy <= 1, `${id} genreEntropy in [0,1]`);
    assert.ok(Number.isFinite(p.dominantShare) && p.dominantShare > 0 && p.dominantShare <= 1, `${id} dominantShare in (0,1]`);
    assert.ok(Number.isFinite(p.distinctiveShare) && p.distinctiveShare >= 0 && p.distinctiveShare <= 1, `${id} distinctiveShare in [0,1]`);
    assert.ok(Number.isFinite(p.gemShare) && p.gemShare >= 0 && p.gemShare <= 1, `${id} gemShare in [0,1]`);
    assert.equal(p.obscureJunkLeak, 0, `${id} obscureJunkLeak === 0`);
    assert.ok(Number.isInteger(p.maxSameStem) && p.maxSameStem >= 1, `${id} maxSameStem integer >= 1`);
    assert.ok(Number.isInteger(p.adjacentStemCollisions) && p.adjacentStemCollisions >= 0, `${id} adjacentStemCollisions integer >= 0`);
    assert.ok(Number.isFinite(p.crossRowOverlap) && p.crossRowOverlap >= 0 && p.crossRowOverlap <= 1, `${id} crossRowOverlap in [0,1]`);

    if (MOMENTUM_PROFILES.has(id)) {
      assert.ok(Number.isFinite(p.momentumShare) && p.momentumShare >= 0 && p.momentumShare <= 1, `${id} momentumShare in [0,1]`);
    } else {
      assert.equal(p.momentumShare, null, `${id} momentumShare is null`);
    }

    // Offline deterministic AI-path metrics
    assert.ok(Number.isFinite(p.aiKlMiscalibration) && p.aiKlMiscalibration >= 0, `${id} aiKlMiscalibration finite >= 0`);
    assert.ok(Number.isFinite(p.aiDominantShare) && p.aiDominantShare > 0 && p.aiDominantShare <= 1, `${id} aiDominantShare in (0,1]`);
    assert.ok(Number.isInteger(p.aiMaxSameStem) && p.aiMaxSameStem >= 1, `${id} aiMaxSameStem integer >= 1`);
    assert.ok(Number.isInteger(p.aiListCount) && p.aiListCount > 0, `${id} aiListCount > 0`);

    // Hygiene invariants
    assert.equal(p.freshOverlapWithList, 0, `${id} freshOverlapWithList`);
    assert.equal(p.freshOutOfWindow, 0, `${id} freshOutOfWindow`);
    assert.equal(p.watchedLeak, 0, `${id} watchedLeak`);
    assert.equal(p.hiddenLeak, 0, `${id} hiddenLeak`);
    assert.equal(p.unreleasedLeak, 0, `${id} unreleasedLeak`);
    assert.equal(p.adultLeak, 0, `${id} adultLeak`);
    assert.equal(p.duplicateIds, 0, `${id} duplicateIds`);
    assert.equal(p.deterministic, true, `${id} deterministic`);
    assert.ok(typeof p.medianMs === "number" && p.medianMs >= 0, `${id} medianMs`);
  }

  // Profile-specific invariants
  assert.ok(report.profiles["one-off"].momentumShare <= 0.10, "one-off Horror momentumShare <= 0.10");
  assert.ok(report.profiles["en-cinephile"].gemShare > 0, "en-cinephile surfaces hidden gems");
});

test("synthetic fixtures have distinct stems (except intentional Iron Bastion cluster) and resolve tmdb: leaks", () => {
  const profiles = buildSyntheticProfiles();
  assert.equal(profiles.length, 8);

  for (const profile of profiles) {
    const stemCounts = new Map();
    const seenTmdb = new Set();
    const recordTitle = (kind, id, title) => {
      const key = `${kind}/${id}`;
      if (seenTmdb.has(key)) return;
      seenTmdb.add(key);
      const stem = canonicalStem(title);
      if (!stem) return;
      stemCounts.set(stem, (stemCounts.get(stem) || 0) + 1);
    };
    for (const [k, list] of Object.entries(profile.tmdb.recs || {})) {
      const kind = k.startsWith("tv/") ? "tv" : "movie";
      for (const item of list) recordTitle(kind, item.id, item.title || item.name);
    }
    for (const [k, list] of Object.entries(profile.tmdb.discover || {})) {
      const kind = k === "tv" ? "tv" : "movie";
      for (const item of list) recordTitle(kind, item.id, item.title || item.name);
    }
    const shared = [...stemCounts.entries()].filter(([, n]) => n > 1);
    if (profile.id === "en-cinephile") {
      assert.deepEqual(shared, [["iron bastion", 3]], "en-cinephile has only the intentional 3-film Iron Bastion cluster");
    } else {
      assert.deepEqual(shared, [], `${profile.id} has zero accidental shared stems`);
    }
  }

  // en-cinephile has a rewatched movie
  const cinephile = profiles.find((p) => p.id === "en-cinephile");
  assert.ok(
    cinephile.library.some((i) => i.type === "movie" && i.state && i.state.timesWatched >= 3 && i.state.overallTimeWatched >= 3 * i.state.duration),
    "en-cinephile includes a rewatched movie",
  );

  // mixed-viewer has searchImdb pre-seeded, dismissed early-abandoned title, and watched tmdb:<id> entry
  const mixed = profiles.find((p) => p.id === "mixed-viewer");
  assert.ok(mixed.store && mixed.store.searchImdb && Object.keys(mixed.store.searchImdb).length >= 5, "mixed-viewer pre-seeds store.searchImdb");
  assert.ok(
    Object.values(mixed.signals || {}).some((s) => s && s.dismissedAgoDays === 3),
    "mixed-viewer includes dismissed early-abandoned signal",
  );
  const tmdbItem = mixed.library.find((i) => /^tmdb:\d+$/.test(i._id));
  assert.ok(tmdbItem, "mixed-viewer includes a watched tmdb:<id> library entry");
  const resolvedSet = resolveLibraryExclusionSet(mixed.library, mixed.tmdb);
  const tmdbNum = tmdbItem._id.slice(5);
  const expectedTt = mixed.tmdb.externalIds[`movie/${tmdbNum}`];
  assert.ok(expectedTt && resolvedSet.has(expectedTt), "resolveLibraryExclusionSet maps tmdb:<id> to its IMDb tt id");

  // bulk-import has 10 Documentary titles sharing one exact lastWatched timestamp
  const bulk = profiles.find((p) => p.id === "bulk-import");
  const docItems = bulk.library.filter((i) => {
    const f = bulk.tmdb.find[i._id];
    return f && Array.isArray(f.genre_ids) && f.genre_ids.includes(99);
  });
  assert.equal(docItems.length, 10, "bulk-import has 10 documentary watches");
  assert.equal(new Set(docItems.map((i) => i.state.lastWatched)).size, 1, "all 10 bulk-import docs share exact lastWatched");
});

test("for-you-bench --save + --baseline + --strict-list-match round-trip succeeds and catches listIds drift", () => {
  const dir = mkdtempSync(join(tmpdir(), "vera-bench-test-"));
  try {
    const baselinePath = join(dir, "baseline.json");
    const savedRaw = execFileSync(process.execPath, [BENCH, "--synthetic", "--json", "--save", baselinePath], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    const saved = JSON.parse(savedRaw);
    const onDisk = JSON.parse(readFileSync(baselinePath, "utf8"));
    assert.deepEqual(onDisk.profiles["en-cinephile"].listIds, saved.profiles["en-cinephile"].listIds);

    const comparedRaw = execFileSync(
      process.execPath,
      [BENCH, "--synthetic", "--json", "--baseline", baselinePath, "--strict-list-match"],
      { cwd: repoRoot, encoding: "utf8" },
    );
    const compared = JSON.parse(comparedRaw);
    assert.equal(compared.comparison.allListsMatch, true);
    for (const id of Object.keys(compared.profiles)) {
      const c = compared.comparison.profiles[id];
      assert.equal(c.listIdsMatch, true);
      assert.equal(c.deltaRecall10, 0);
      assert.equal(c.deltaRecall20, 0);
      assert.equal(c.deltaRecall30, 0);
      assert.equal(c.deltaMrr, 0);
      assert.equal(c.deltaFreshCount, 0);
      assert.equal(c.deltaKlMiscalibration, 0);
      assert.equal(c.deltaDominantShare, 0);
      assert.equal(c.deltaDistinctiveShare, 0);
      if (MOMENTUM_PROFILES.has(id)) assert.equal(c.deltaMomentumShare, 0);
      else assert.equal(c.deltaMomentumShare, null);
    }

    // Mutate baseline listIds to verify --strict-list-match exits non-zero on drift
    onDisk.profiles["en-cinephile"].listIds.reverse();
    writeFileSync(baselinePath, JSON.stringify(onDisk), "utf8");
    assert.throws(
      () => execFileSync(
        process.execPath,
        [BENCH, "--synthetic", "--json", "--baseline", baselinePath, "--strict-list-match"],
        { cwd: repoRoot, encoding: "utf8", stdio: "pipe" },
      ),
      (err) => err.status !== 0,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
