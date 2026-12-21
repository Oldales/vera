/-
  Formal specification for Vera's Layer 2 Pre-Pooled Multi-DB Catalog:
  1. Symmetric, bounded, monotone IDF-weighted feature similarity (0..1000 milli-scale).
  2. Bounded composite neighbor ranking score (0..1000) combining feature overlap, genres, era,
     media cohort, and calibrated quality score.
  3. Strict total order tie-breaking (sim DESC, qualityScore DESC, pk ASC) + self-exclusion.
  4. Fail-closed Kids Safety & numeric `maxAge` filtering on precomputed neighbors and franchises,
     1:1 with `CatalogScoringSpec.lean` and `VeraRestrict.kt`; adult entries hidden by default
     (opt-in `includeAdult`, always overridden by kids/`maxAge`).
  5. Monotone Layer 2 awards bitmask merge (preserving carry-forward bits, strictly < 2^31).

  Pure Lean 4 `Init` only — zero `sorry`, zero warnings, zero custom axioms.
  Implemented 1:1 in `tools/catalog-builder/neighbors.mjs` and `tools/catalog-worker/worker.js`.
-/

namespace CatalogNeighborSpec

def MIN_NEIGHBOR_SIM : Nat := 120
def MAX_NEIGHBORS_K : Nat := 18
def MAX_AWARD_BIT : Nat := 11

-- ============================================================================
-- 1. Symmetric, Bounded, Monotone Feature Similarity (0..1000)
-- ============================================================================

def featureSim (dot sumA sumB : Nat) : Nat :=
  if sumA + sumB == 0 then 0
  else Nat.min 1000 ((2000 * dot) / (sumA + sumB))

theorem featureSim_le_1000 (dot sumA sumB : Nat) :
    featureSim dot sumA sumB ≤ 1000 := by
  unfold featureSim
  split
  · omega
  · exact Nat.min_le_left _ _

theorem featureSim_symm (dot sumA sumB : Nat) :
    featureSim dot sumA sumB = featureSim dot sumB sumA := by
  unfold featureSim
  have h : sumA + sumB = sumB + sumA := Nat.add_comm sumA sumB
  rw [h]

theorem featureSim_zero_dot (sumA sumB : Nat) :
    featureSim 0 sumA sumB = 0 := by
  unfold featureSim
  split
  · rfl
  · simp

theorem featureSim_mono_dot (d1 d2 sumA sumB : Nat) (h : d1 ≤ d2) :
    featureSim d1 sumA sumB ≤ featureSim d2 sumA sumB := by
  unfold featureSim
  split
  · exact Nat.le_refl 0
  · have hmul : 2000 * d1 ≤ 2000 * d2 := Nat.mul_le_mul_left 2000 h
    have hdiv : (2000 * d1) / (sumA + sumB) ≤ (2000 * d2) / (sumA + sumB) :=
      Nat.div_le_div_right hmul
    simp only [Nat.min_def]
    split <;> split <;> omega

-- ============================================================================
-- 2. Bounded Composite Neighbor Score (0..1000)
-- ============================================================================

/-- Weighted milli-scale neighbor similarity:
    68% IDF feature overlap (subgenres, tags, creators, studios)
    + 14% genre Jaccard overlap
    + 6% era proximity
    + 6% media/anime cohort match
    + 6% calibrated quality score
    Weights sum to 100, so output is strictly bounded in [0, 1000]. -/
def neighborScore (featSim genreSim eraProx mediaBonus qualBonus : Nat) : Nat :=
  let fs := Nat.min 1000 featSim
  let gs := Nat.min 1000 genreSim
  let ep := Nat.min 1000 eraProx
  let mb := Nat.min 1000 mediaBonus
  let qb := Nat.min 1000 qualBonus
  (68 * fs + 14 * gs + 6 * ep + 6 * mb + 6 * qb) / 100

theorem neighborScore_le_1000 (fs gs ep mb qb : Nat) :
    neighborScore fs gs ep mb qb ≤ 1000 := by
  unfold neighborScore
  dsimp only
  have h1 : Nat.min 1000 fs ≤ 1000 := Nat.min_le_left _ _
  have h2 : Nat.min 1000 gs ≤ 1000 := Nat.min_le_left _ _
  have h3 : Nat.min 1000 ep ≤ 1000 := Nat.min_le_left _ _
  have h4 : Nat.min 1000 mb ≤ 1000 := Nat.min_le_left _ _
  have h5 : Nat.min 1000 qb ≤ 1000 := Nat.min_le_left _ _
  omega

theorem neighborScore_mono_feat (fs1 fs2 gs ep mb qb : Nat) (h : fs1 ≤ fs2) :
    neighborScore fs1 gs ep mb qb ≤ neighborScore fs2 gs ep mb qb := by
  unfold neighborScore
  dsimp only
  have hmin : Nat.min 1000 fs1 ≤ Nat.min 1000 fs2 := by
    simp only [Nat.min_def]
    split <;> split <;> omega
  have hsum :
      68 * Nat.min 1000 fs1 + 14 * Nat.min 1000 gs + 6 * Nat.min 1000 ep + 6 * Nat.min 1000 mb + 6 * Nat.min 1000 qb ≤
      68 * Nat.min 1000 fs2 + 14 * Nat.min 1000 gs + 6 * Nat.min 1000 ep + 6 * Nat.min 1000 mb + 6 * Nat.min 1000 qb := by
    omega
  exact Nat.div_le_div_right hsum

theorem neighborScore_mono_qual (fs gs ep mb qb1 qb2 : Nat) (h : qb1 ≤ qb2) :
    neighborScore fs gs ep mb qb1 ≤ neighborScore fs gs ep mb qb2 := by
  unfold neighborScore
  dsimp only
  have hmin : Nat.min 1000 qb1 ≤ Nat.min 1000 qb2 := by
    simp only [Nat.min_def]
    split <;> split <;> omega
  have hsum :
      68 * Nat.min 1000 fs + 14 * Nat.min 1000 gs + 6 * Nat.min 1000 ep + 6 * Nat.min 1000 mb + 6 * Nat.min 1000 qb1 ≤
      68 * Nat.min 1000 fs + 14 * Nat.min 1000 gs + 6 * Nat.min 1000 ep + 6 * Nat.min 1000 mb + 6 * Nat.min 1000 qb2 := by
    omega
  exact Nat.div_le_div_right hsum

/-- An explicit relation (prequel/sequel/collection) lifts a candidate's similarity to the floor, so a
    sequel that shares no informative features is never dropped by `MIN_NEIGHBOR_SIM`. -/
def relationSim (related : Bool) (sim : Nat) : Nat :=
  if related then Nat.max sim MIN_NEIGHBOR_SIM else sim

theorem relationSim_related_passes (sim : Nat) :
    relationSim true sim ≥ MIN_NEIGHBOR_SIM := by
  unfold relationSim MIN_NEIGHBOR_SIM
  simp only [ite_true, Nat.max_def]
  split <;> omega

theorem relationSim_unrelated_id (sim : Nat) : relationSim false sim = sim := by
  unfold relationSim
  simp

theorem relationSim_le_1000 (related : Bool) (sim : Nat) (h : sim ≤ 1000) :
    relationSim related sim ≤ 1000 := by
  unfold relationSim MIN_NEIGHBOR_SIM
  cases related <;> simp only [Bool.false_eq_true, ite_false, ite_true, Nat.max_def] <;> (try split) <;> omega

theorem relationSim_ge (related : Bool) (sim : Nat) : relationSim related sim ≥ sim := by
  unfold relationSim
  cases related <;> simp only [Bool.false_eq_true, ite_false, ite_true, Nat.max_def] <;> (try split) <;> omega

-- ============================================================================
-- 3. Deterministic Total Order & Self-Exclusion
-- ============================================================================

structure NeighborEntry where
  pk : Nat
  sim : Nat
  score : Nat
  kidsBlocked : Bool
  kidsSafe : Bool
  unratedKidsSafe : Bool
  ageRating : Option Nat
  isAdult : Bool := false
  deriving Repr, DecidableEq

def neighborBetter (a b : NeighborEntry) : Prop :=
  a.sim > b.sim ∨
  (a.sim = b.sim ∧ (a.score > b.score ∨ (a.score = b.score ∧ a.pk < b.pk)))

theorem neighborBetter_irrefl (a : NeighborEntry) : ¬ neighborBetter a a := by
  unfold neighborBetter
  omega

theorem neighborBetter_trans (a b c : NeighborEntry)
    (hab : neighborBetter a b) (hbc : neighborBetter b c) :
    neighborBetter a c := by
  unfold neighborBetter at *
  omega

theorem neighborBetter_trichotomy (a b : NeighborEntry) (hneq : a.pk ≠ b.pk) :
    neighborBetter a b ∨ neighborBetter b a := by
  unfold neighborBetter
  omega

def isValidNeighbor (seedPk : Nat) (cand : NeighborEntry) : Bool :=
  (cand.pk != seedPk) && (cand.sim >= MIN_NEIGHBOR_SIM)

def selectValidNeighbors (seedPk : Nat) (cands : List NeighborEntry) : List NeighborEntry :=
  cands.filter (isValidNeighbor seedPk)

theorem selectValidNeighbors_no_self (seedPk : Nat) (cands : List NeighborEntry)
    (n : NeighborEntry) (hmem : n ∈ selectValidNeighbors seedPk cands) :
    n.pk ≠ seedPk := by
  unfold selectValidNeighbors at hmem
  rw [List.mem_filter] at hmem
  have hpred := hmem.2
  unfold isValidNeighbor at hpred
  simp [Bool.and_eq_true] at hpred
  exact hpred.1

theorem selectValidNeighbors_min_sim (seedPk : Nat) (cands : List NeighborEntry)
    (n : NeighborEntry) (hmem : n ∈ selectValidNeighbors seedPk cands) :
    n.sim ≥ MIN_NEIGHBOR_SIM := by
  unfold selectValidNeighbors at hmem
  rw [List.mem_filter] at hmem
  have hpred := hmem.2
  unfold isValidNeighbor at hpred
  simp [Bool.and_eq_true] at hpred
  exact hpred.2

-- ============================================================================
-- 4. Fail-Closed Kids Safety & Numeric `maxAge` Filter on Neighbors
-- ============================================================================

def neighborAllowedForKids (n : NeighborEntry) : Bool :=
  (!n.kidsBlocked) && (!n.isAdult) && n.kidsSafe

def neighborAllowedForMaxAge (maxAge : Nat) (n : NeighborEntry) : Bool :=
  if n.kidsBlocked || n.isAdult then false
  else match n.ageRating with
  | some a => decide (a ≤ maxAge)
  | none => n.unratedKidsSafe

/-- Adult entries are dropped by default (fail-closed); `includeAdult` opts in only when no
    kids profile or numeric `maxAge` applies. Both kids predicates also reject `isAdult`
    directly (defense-in-depth, independent of `kidsBlocked`). -/
def filterNeighborsForAudience (maxAge : Option Nat) (kidsOnly : Bool) (includeAdult : Bool)
    (list : List NeighborEntry) : List NeighborEntry :=
  match maxAge with
  | some m => list.filter (neighborAllowedForMaxAge m)
  | none =>
    if kidsOnly then list.filter neighborAllowedForKids
    else if includeAdult then list
    else list.filter (fun n => !n.isAdult)

theorem neighborAllowedForKids_blocks_blocked (n : NeighborEntry)
    (hb : n.kidsBlocked = true) :
    neighborAllowedForKids n = false := by
  unfold neighborAllowedForKids
  simp [hb]

theorem neighborAllowedForMaxAge_blocks_blocked (maxAge : Nat) (n : NeighborEntry)
    (hb : n.kidsBlocked = true) :
    neighborAllowedForMaxAge maxAge n = false := by
  unfold neighborAllowedForMaxAge
  simp [hb]

theorem neighborAllowedForMaxAge_blocks_over_age (maxAge a : Nat) (n : NeighborEntry)
    (ha : n.ageRating = some a) (hgt : a > maxAge) :
    neighborAllowedForMaxAge maxAge n = false := by
  unfold neighborAllowedForMaxAge
  cases hb : n.kidsBlocked
  · simp [ha]
    omega
  · simp

theorem neighborAllowedForMaxAge_unrated_requires_evidence (maxAge : Nat) (n : NeighborEntry)
    (hnone : n.ageRating = none) (hno : n.unratedKidsSafe = false) :
    neighborAllowedForMaxAge maxAge n = false := by
  unfold neighborAllowedForMaxAge
  cases hb : n.kidsBlocked <;> simp [hnone, hno]

theorem neighborAllowedForMaxAge_monotone (a1 a2 : Nat) (n : NeighborEntry)
    (hle : a1 ≤ a2) (hok : neighborAllowedForMaxAge a1 n = true) :
    neighborAllowedForMaxAge a2 n = true := by
  unfold neighborAllowedForMaxAge at *
  cases hb : n.kidsBlocked <;> cases hadult : n.isAdult
  · simp only [hb, hadult, Bool.or_false, Bool.false_eq_true, ite_false] at hok ⊢
    cases ha : n.ageRating
    · simp [ha] at hok ⊢
      exact hok
    · simp [ha] at hok ⊢
      omega
  all_goals simp [hb, hadult] at hok

theorem filterNeighborsForAudience_maxAge_sound (m : Nat) (kidsOnly includeAdult : Bool)
    (list : List NeighborEntry) (n : NeighborEntry)
    (hmem : n ∈ filterNeighborsForAudience (some m) kidsOnly includeAdult list) :
    neighborAllowedForMaxAge m n = true := by
  unfold filterNeighborsForAudience at hmem
  rw [List.mem_filter] at hmem
  exact hmem.2

theorem filterNeighborsForAudience_kids_sound (includeAdult : Bool) (list : List NeighborEntry)
    (n : NeighborEntry) (hmem : n ∈ filterNeighborsForAudience none true includeAdult list) :
    neighborAllowedForKids n = true := by
  unfold filterNeighborsForAudience at hmem
  simp only [ite_true, List.mem_filter] at hmem
  exact hmem.2

theorem neighborAllowedForKids_blocks_adult (n : NeighborEntry) (ha : n.isAdult = true) :
    neighborAllowedForKids n = false := by
  unfold neighborAllowedForKids
  simp [ha]

theorem neighborAllowedForMaxAge_blocks_adult (maxAge : Nat) (n : NeighborEntry)
    (ha : n.isAdult = true) :
    neighborAllowedForMaxAge maxAge n = false := by
  unfold neighborAllowedForMaxAge
  simp [ha]

theorem filterNeighborsForAudience_default_blocks_adult (list : List NeighborEntry)
    (n : NeighborEntry) (hmem : n ∈ filterNeighborsForAudience none false false list) :
    n.isAdult = false := by
  unfold filterNeighborsForAudience at hmem
  simp only [Bool.false_eq_true, ite_false, List.mem_filter] at hmem
  simpa using hmem.2

theorem filterNeighborsForAudience_kids_overrides_includeAdult (includeAdult : Bool)
    (list : List NeighborEntry) (n : NeighborEntry)
    (hmem : n ∈ filterNeighborsForAudience none true includeAdult list) :
    n.isAdult = false := by
  have hk := filterNeighborsForAudience_kids_sound includeAdult list n hmem
  cases ha : n.isAdult
  · rfl
  · rw [neighborAllowedForKids_blocks_adult n ha] at hk
    exact absurd hk (by decide)

theorem filterNeighborsForAudience_maxAge_overrides_includeAdult (m : Nat)
    (kidsOnly includeAdult : Bool) (list : List NeighborEntry) (n : NeighborEntry)
    (hmem : n ∈ filterNeighborsForAudience (some m) kidsOnly includeAdult list) :
    n.isAdult = false := by
  have hk := filterNeighborsForAudience_maxAge_sound m kidsOnly includeAdult list n hmem
  cases ha : n.isAdult
  · rfl
  · rw [neighborAllowedForMaxAge_blocks_adult m n ha] at hk
    exact absurd hk (by decide)

-- ============================================================================
-- 5. Monotone Awards Bitmask Carry-Forward (31-bit safe)
-- ============================================================================

def mergeAwardsMask (prevMask nextMask : Nat) : Nat :=
  prevMask ||| nextMask

theorem mergeAwardsMask_preserves_prev_bit (prevMask nextMask bit : Nat)
    (h : prevMask.testBit bit = true) :
    (mergeAwardsMask prevMask nextMask).testBit bit = true := by
  unfold mergeAwardsMask
  rw [Nat.testBit_or, h]
  rfl

theorem mergeAwardsMask_preserves_next_bit (prevMask nextMask bit : Nat)
    (h : nextMask.testBit bit = true) :
    (mergeAwardsMask prevMask nextMask).testBit bit = true := by
  unfold mergeAwardsMask
  rw [Nat.testBit_or, h]
  simp

theorem awardsBit_within_31 (bit : Nat) (h : bit < MAX_AWARD_BIT) :
    2 ^ bit < 2 ^ 31 := by
  have hlt : bit < 31 := by unfold MAX_AWARD_BIT at h; omega
  exact Nat.pow_lt_pow_right (by omega) hlt

end CatalogNeighborSpec

#print axioms CatalogNeighborSpec.relationSim_related_passes
#print axioms CatalogNeighborSpec.relationSim_le_1000
#print axioms CatalogNeighborSpec.featureSim_le_1000
#print axioms CatalogNeighborSpec.featureSim_symm
#print axioms CatalogNeighborSpec.neighborScore_le_1000
#print axioms CatalogNeighborSpec.neighborBetter_trichotomy
#print axioms CatalogNeighborSpec.selectValidNeighbors_no_self
#print axioms CatalogNeighborSpec.neighborAllowedForMaxAge_blocks_over_age
#print axioms CatalogNeighborSpec.filterNeighborsForAudience_maxAge_sound
#print axioms CatalogNeighborSpec.filterNeighborsForAudience_default_blocks_adult
#print axioms CatalogNeighborSpec.filterNeighborsForAudience_kids_overrides_includeAdult
#print axioms CatalogNeighborSpec.filterNeighborsForAudience_maxAge_overrides_includeAdult
#print axioms CatalogNeighborSpec.mergeAwardsMask_preserves_prev_bit
