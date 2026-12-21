-- Vera Pre-Pooled Multi-DB Catalog Formal Specification (Lean 4)
--
-- Proves core invariants of `tools/catalog-builder/scoring.mjs` and
-- `tools/catalog-worker/worker.js` before production implementation:
--   1. 31-bit non-negative bitmasks (JS + SQLite safe, zero sign-bit overflow)
--   2. Per-DB piecewise calibration & Bayesian shrinkage (milli scale 0..1000)
--   3. Confidence-weighted multi-DB composite score (bounds, permutation invariance, voteless cap)
--   4. Hidden Gem score v2 (corroborated quality, popularity band, era adjustment, excluded formats,
--      sequel exclusion, bounded awards boost) and 4b. Highest Rated's bounded awards tie-breaker
--   5. Fail-closed Kids Safety & numeric maxAge parity with MoodSpec + VeraRestrict
--   6. AniList season-to-parent rollup (max-vote no double-count, spoiler-safe kids blocking)

import Init.Data.List.Perm

namespace Vera.CatalogScoringSpec

-- ============================================================================
-- 1. 31-Bit Non-Negative Bitmasks (JS Number & SQLite INTEGER Safe)
-- ============================================================================

def BIT31_BOUND : Nat := 2 ^ 31

def bit31 (idx : Nat) : Nat :=
  if idx < 31 then 2 ^ idx else 0

def maskOf : List Nat → Nat
  | [] => 0
  | i :: rest => bit31 i ||| maskOf rest

def maskMatchesAny (mask req : Nat) : Bool :=
  req == 0 || (mask &&& req) != 0

def maskMatchesAll (mask req : Nat) : Bool :=
  (mask &&& req) == req

def maskExcludesAll (mask exc : Nat) : Bool :=
  (mask &&& exc) == 0

theorem bit31_lt_bound (idx : Nat) : bit31 idx < BIT31_BOUND := by
  unfold bit31 BIT31_BOUND
  split
  · next h => exact Nat.pow_lt_pow_right (by omega) h
  · decide

theorem maskOf_lt_bound (xs : List Nat) : maskOf xs < BIT31_BOUND := by
  induction xs with
  | nil => decide
  | cons i rest ih =>
    simp only [maskOf]
    exact Nat.or_lt_two_pow (bit31_lt_bound i) ih

theorem maskMatchesAny_zero (mask : Nat) : maskMatchesAny mask 0 = true := by
  simp [maskMatchesAny]

theorem maskMatchesAll_zero (mask : Nat) : maskMatchesAll mask 0 = true := by
  simp [maskMatchesAll]

theorem maskExcludesAll_zero (mask : Nat) : maskExcludesAll mask 0 = true := by
  simp [maskExcludesAll]

theorem maskMatchesAll_self (mask : Nat) : maskMatchesAll mask mask = true := by
  simp [maskMatchesAll]

theorem bit31_and_self (idx : Nat) (h : idx < 31) :
    (bit31 idx &&& bit31 idx) = 2 ^ idx := by
  simp [bit31, h]

theorem bit31_pos (idx : Nat) (h : idx < 31) : bit31 idx > 0 := by
  simp only [bit31, h, ↓reduceIte]
  exact Nat.two_pow_pos idx

theorem maskOf_contains_bit (xs : List Nat) (idx : Nat) (hmem : idx ∈ xs) :
    (maskOf xs &&& bit31 idx) = bit31 idx := by
  induction xs with
  | nil => cases hmem
  | cons x rest ih =>
    simp only [maskOf]
    rcases List.mem_cons.mp hmem with rfl | hrest
    · apply Nat.eq_of_testBit_eq
      intro b
      simp only [Nat.testBit_and, Nat.testBit_or]
      cases (bit31 idx).testBit b <;> simp
    · have hr := ih hrest
      apply Nat.eq_of_testBit_eq
      intro b
      have hrb : (maskOf rest &&& bit31 idx).testBit b = (bit31 idx).testBit b :=
        congrArg (fun n => n.testBit b) hr
      simp only [Nat.testBit_and, Nat.testBit_or] at hrb ⊢
      cases hb : (bit31 idx).testBit b with
      | false => simp
      | true =>
        simp only [hb, Bool.and_true] at hrb ⊢
        simp [hrb]

theorem maskMatchesAny_of_mem (xs : List Nat) (idx : Nat) (hmem : idx ∈ xs) (h31 : idx < 31) :
    maskMatchesAny (maskOf xs) (bit31 idx) = true := by
  unfold maskMatchesAny
  rw [maskOf_contains_bit xs idx hmem]
  have hpos := bit31_pos idx h31
  have hne : (bit31 idx == 0) = false := by
    cases h : (bit31 idx == 0)
    · rfl
    · have : bit31 idx = 0 := beq_iff_eq.mp h
      omega
  simp [bne, hne]

theorem maskExcludesAll_false_of_mem (xs : List Nat) (idx : Nat) (hmem : idx ∈ xs) (h31 : idx < 31) :
    maskExcludesAll (maskOf xs) (bit31 idx) = false := by
  unfold maskExcludesAll
  rw [maskOf_contains_bit xs idx hmem]
  have hpos := bit31_pos idx h31
  cases h : (bit31 idx == 0)
  · rfl
  · have : bit31 idx = 0 := beq_iff_eq.mp h
    omega

-- ============================================================================
-- 2. Per-DB Calibration & Bayesian Shrinkage (Milli Scale 0..1000)
-- ============================================================================

def clampMilli (x : Nat) : Nat := min x 1000

theorem clampMilli_le_1000 (x : Nat) : clampMilli x ≤ 1000 :=
  Nat.min_le_right x 1000

theorem clampMilli_mono {a b : Nat} (h : a ≤ b) : clampMilli a ≤ clampMilli b := by
  unfold clampMilli
  omega

/-- Piecewise linear calibration segment mapping `[lo, hi]` onto `[outLo, outHi]`,
    clamped to `[0, 1000]`. Requires `lo < hi` and `outLo ≤ outHi ≤ 1000`. -/
def calibrateLinear (raw lo hi outLo outHi : Nat) : Nat :=
  if raw ≤ lo then clampMilli outLo
  else if raw ≥ hi then clampMilli outHi
  else
    let span := hi - lo
    let outSpan := outHi - outLo
    clampMilli (outLo + ((raw - lo) * outSpan) / span)

theorem calibrateLinear_le_1000 (raw lo hi outLo outHi : Nat) :
    calibrateLinear raw lo hi outLo outHi ≤ 1000 := by
  unfold calibrateLinear
  split
  · exact clampMilli_le_1000 _
  · split
    · exact clampMilli_le_1000 _
    · exact clampMilli_le_1000 _

theorem calibrateLinear_mono {r1 r2 lo hi outLo outHi : Nat}
    (hr : r1 ≤ r2) (hlo : lo < hi) (hout : outLo ≤ outHi) :
    calibrateLinear r1 lo hi outLo outHi ≤ calibrateLinear r2 lo hi outLo outHi := by
  unfold calibrateLinear
  by_cases h1 : r1 ≤ lo
  · simp only [h1, ↓reduceIte]
    by_cases h2 : r2 ≤ lo
    · simp [h2]
    · simp only [h2, ↓reduceIte]
      by_cases h2hi : r2 ≥ hi
      · simp only [h2hi, ↓reduceIte]
        exact clampMilli_mono hout
      · simp only [h2hi, ↓reduceIte]
        exact clampMilli_mono (Nat.le_add_right _ _)
  · simp only [h1, ↓reduceIte]
    have h2 : ¬ r2 ≤ lo := by omega
    simp only [h2, ↓reduceIte]
    by_cases h1hi : r1 ≥ hi
    · have h2hi : r2 ≥ hi := by omega
      simp [h1hi, h2hi]
    · simp only [h1hi, ↓reduceIte]
      by_cases h2hi : r2 ≥ hi
      · simp only [h2hi, ↓reduceIte]
        apply clampMilli_mono
        have hlt : r1 - lo ≤ hi - lo := by omega
        have hmul : (r1 - lo) * (outHi - outLo) ≤ (hi - lo) * (outHi - outLo) :=
          Nat.mul_le_mul_right _ hlt
        have hpos : hi - lo > 0 := by omega
        have hdiv : (r1 - lo) * (outHi - outLo) / (hi - lo) ≤ outHi - outLo := by
          calc (r1 - lo) * (outHi - outLo) / (hi - lo)
              ≤ (hi - lo) * (outHi - outLo) / (hi - lo) := Nat.div_le_div_right hmul
            _ = outHi - outLo := Nat.mul_div_right _ hpos
        omega
      · simp only [h2hi, ↓reduceIte]
        apply clampMilli_mono
        apply Nat.add_le_add_left
        apply Nat.div_le_div_right
        apply Nat.mul_le_mul_right
        omega

/-- Bayesian shrinkage in milli-units: `(votes * cal + priorM * priorScore) / (votes + priorM)`. -/
def shrinkScore (cal votes priorScore priorM : Nat) : Nat :=
  if votes + priorM == 0 then priorScore
  else (votes * cal + priorM * priorScore) / (votes + priorM)

theorem shrinkScore_zero_votes (cal priorScore priorM : Nat) (hm : priorM > 0) :
    shrinkScore cal 0 priorScore priorM = priorScore := by
  unfold shrinkScore
  simp only [Nat.zero_mul, Nat.zero_add]
  have hne : (priorM == 0) = false := by
    cases h : (priorM == 0)
    · rfl
    · have := beq_iff_eq.mp h; omega
  simp only [hne, Bool.false_eq_true, ↓reduceIte]
  exact Nat.mul_div_right priorScore hm

theorem shrinkScore_le_max (cal votes priorScore priorM : Nat) :
    shrinkScore cal votes priorScore priorM ≤ max cal priorScore := by
  unfold shrinkScore
  split
  · exact Nat.le_max_right cal priorScore
  · next hne =>
    have hpos : votes + priorM > 0 := by
      cases h : (votes + priorM == 0)
      · exact Nat.pos_of_ne_zero (fun hz => by rw [hz] at h; simp at h)
      · exact absurd h hne
    have h1 : votes * cal ≤ votes * max cal priorScore :=
      Nat.mul_le_mul_left votes (Nat.le_max_left cal priorScore)
    have h2 : priorM * priorScore ≤ priorM * max cal priorScore :=
      Nat.mul_le_mul_left priorM (Nat.le_max_right cal priorScore)
    have hsum : votes * cal + priorM * priorScore ≤ (votes + priorM) * max cal priorScore := by
      rw [Nat.add_mul]
      exact Nat.add_le_add h1 h2
    exact (Nat.div_le_iff_le_mul_add_pred hpos).mpr (Nat.le_trans hsum (Nat.le_add_right _ _))

theorem shrinkScore_ge_min (cal votes priorScore priorM : Nat) :
    min cal priorScore ≤ shrinkScore cal votes priorScore priorM := by
  unfold shrinkScore
  split
  · exact Nat.min_le_right cal priorScore
  · next hne =>
    have hpos : votes + priorM > 0 := by
      cases h : (votes + priorM == 0)
      · exact Nat.pos_of_ne_zero (fun hz => by rw [hz] at h; simp at h)
      · exact absurd h hne
    have h1 : votes * min cal priorScore ≤ votes * cal :=
      Nat.mul_le_mul_left votes (Nat.min_le_left cal priorScore)
    have h2 : priorM * min cal priorScore ≤ priorM * priorScore :=
      Nat.mul_le_mul_left priorM (Nat.min_le_right cal priorScore)
    have hsum : (votes + priorM) * min cal priorScore ≤ votes * cal + priorM * priorScore := by
      rw [Nat.add_mul]
      exact Nat.add_le_add h1 h2
    exact (Nat.le_div_iff_mul_le hpos).mpr (by rw [Nat.mul_comm]; exact hsum)

theorem shrinkScore_le_1000 {cal priorScore : Nat} (votes priorM : Nat)
    (hc : cal ≤ 1000) (hp : priorScore ≤ 1000) :
    shrinkScore cal votes priorScore priorM ≤ 1000 := by
  have h := shrinkScore_le_max cal votes priorScore priorM
  omega

theorem shrinkScore_mono_cal {c1 c2 : Nat} (votes priorScore priorM : Nat) (h : c1 ≤ c2) :
    shrinkScore c1 votes priorScore priorM ≤ shrinkScore c2 votes priorScore priorM := by
  unfold shrinkScore
  split
  · exact Nat.le_refl _
  · apply Nat.div_le_div_right
    apply Nat.add_le_add_right
    exact Nat.mul_le_mul_left votes h

-- ============================================================================
-- 3. Multi-DB Confidence-Weighted Composite Score
-- ============================================================================

def VOTELESS_MAX_WEIGHT : Nat := 600
def VOTELESS_CONF_CAP   : Nat := 150
def CONF_SCALE          : Nat := 4000

structure ScoreSource where
  cal        : Nat   -- calibrated rating 0..1000
  votes      : Nat   -- vote count (0 for voteless sources like TVmaze/RT)
  baseWeight : Nat   -- milli-scale source weight (e.g. IMDb=3000, TMDB=1800, AniList=2400)
  priorScore : Nat   -- Bayesian prior mean 0..1000
  priorM     : Nat   -- Bayesian prior vote count (>0 for voted sources)
  voteless   : Bool  -- true for TVmaze / critic-only scores lacking user vote counts
  deriving Repr, DecidableEq

def sourceShrunk (s : ScoreSource) : Nat :=
  if s.voteless then clampMilli s.cal
  else shrinkScore (clampMilli s.cal) s.votes (clampMilli s.priorScore) s.priorM

theorem sourceShrunk_le_1000 (s : ScoreSource) : sourceShrunk s ≤ 1000 := by
  unfold sourceShrunk
  split
  · exact clampMilli_le_1000 _
  · exact shrinkScore_le_1000 _ _ (clampMilli_le_1000 _) (clampMilli_le_1000 _)

def effectiveWeight (s : ScoreSource) : Nat :=
  if s.baseWeight == 0 then 0
  else if s.voteless then min s.baseWeight VOTELESS_MAX_WEIGHT
  else if s.votes == 0 then 0
  else max 1 ((s.baseWeight * s.votes) / (s.votes + s.priorM))

theorem effectiveWeight_pos_of_votes (s : ScoreSource)
    (hb : s.baseWeight > 0) (hnl : s.voteless = false) (hv : s.votes > 0) :
    effectiveWeight s ≥ 1 := by
  unfold effectiveWeight
  have hb0 : (s.baseWeight == 0) = false := by
    cases h : (s.baseWeight == 0)
    · rfl
    · have := beq_iff_eq.mp h; omega
  have hv0 : (s.votes == 0) = false := by
    cases h : (s.votes == 0)
    · rfl
    · have := beq_iff_eq.mp h; omega
  simp only [hb0, hnl, hv0, Bool.false_eq_true, ↓reduceIte]
  exact Nat.le_max_left 1 _

theorem effectiveWeight_voteless_le (s : ScoreSource) (hvl : s.voteless = true) :
    effectiveWeight s ≤ VOTELESS_MAX_WEIGHT := by
  unfold effectiveWeight
  split
  · exact Nat.zero_le _
  · exact Nat.min_le_right _ _

def totalWeight : List ScoreSource → Nat
  | [] => 0
  | s :: rest => effectiveWeight s + totalWeight rest

def weightedScoreSum : List ScoreSource → Nat
  | [] => 0
  | s :: rest => effectiveWeight s * sourceShrunk s + weightedScoreSum rest

def votedWeightSum : List ScoreSource → Nat
  | [] => 0
  | s :: rest => (if s.voteless then 0 else effectiveWeight s) + votedWeightSum rest

def compositeScore (sources : List ScoreSource) : Nat :=
  let tw := totalWeight sources
  if tw == 0 then 0 else weightedScoreSum sources / tw

def scoreConf (sources : List ScoreSource) : Nat :=
  let vw := votedWeightSum sources
  if vw > 0 then min 1000 ((vw * 1000) / CONF_SCALE)
  else if totalWeight sources > 0 then VOTELESS_CONF_CAP
  else 0

theorem weightedScoreSum_le_1000_mul_totalWeight (sources : List ScoreSource) :
    weightedScoreSum sources ≤ totalWeight sources * 1000 := by
  induction sources with
  | nil => simp [weightedScoreSum, totalWeight]
  | cons s rest ih =>
    simp only [weightedScoreSum, totalWeight, Nat.add_mul]
    have hs : effectiveWeight s * sourceShrunk s ≤ effectiveWeight s * 1000 :=
      Nat.mul_le_mul_left _ (sourceShrunk_le_1000 s)
    exact Nat.add_le_add hs ih

theorem compositeScore_le_1000 (sources : List ScoreSource) :
    compositeScore sources ≤ 1000 := by
  unfold compositeScore
  dsimp only
  split
  · omega
  · next hne =>
    have hpos : totalWeight sources > 0 := by
      cases h : (totalWeight sources == 0)
      · exact Nat.pos_of_ne_zero (fun hz => by rw [hz] at h; simp at h)
      · exact absurd h hne
    have hsum := weightedScoreSum_le_1000_mul_totalWeight sources
    exact (Nat.div_le_iff_le_mul_add_pred hpos).mpr (Nat.le_trans hsum (Nat.le_add_right _ _))

theorem compositeScore_single (s : ScoreSource) (hw : effectiveWeight s > 0) :
    compositeScore [s] = sourceShrunk s := by
  unfold compositeScore
  simp only [totalWeight, weightedScoreSum, Nat.add_zero]
  have hne : (effectiveWeight s == 0) = false := by
    cases h : (effectiveWeight s == 0)
    · rfl
    · have := beq_iff_eq.mp h; omega
  simp only [hne, Bool.false_eq_true, ↓reduceIte]
  exact Nat.mul_div_right (sourceShrunk s) hw

theorem totalWeight_perm {xs ys : List ScoreSource} (h : List.Perm xs ys) :
    totalWeight xs = totalWeight ys := by
  induction h with
  | nil => rfl
  | cons x _ ih => simp [totalWeight, ih]
  | swap x y l => simp [totalWeight]; omega
  | trans _ _ ih1 ih2 => exact Eq.trans ih1 ih2

theorem weightedScoreSum_perm {xs ys : List ScoreSource} (h : List.Perm xs ys) :
    weightedScoreSum xs = weightedScoreSum ys := by
  induction h with
  | nil => rfl
  | cons x _ ih => simp [weightedScoreSum, ih]
  | swap x y l => simp [weightedScoreSum]; omega
  | trans _ _ ih1 ih2 => exact Eq.trans ih1 ih2

theorem votedWeightSum_perm {xs ys : List ScoreSource} (h : List.Perm xs ys) :
    votedWeightSum xs = votedWeightSum ys := by
  induction h with
  | nil => rfl
  | cons x _ ih => simp [votedWeightSum, ih]
  | swap x y l => simp [votedWeightSum]; omega
  | trans _ _ ih1 ih2 => exact Eq.trans ih1 ih2

/-- Order of DBs in the input list never changes compositeScore or scoreConf. -/
theorem compositeScore_perm {xs ys : List ScoreSource} (h : List.Perm xs ys) :
    compositeScore xs = compositeScore ys := by
  unfold compositeScore
  rw [totalWeight_perm h, weightedScoreSum_perm h]

theorem scoreConf_perm {xs ys : List ScoreSource} (h : List.Perm xs ys) :
    scoreConf xs = scoreConf ys := by
  unfold scoreConf
  rw [votedWeightSum_perm h, totalWeight_perm h]

theorem scoreConf_le_1000 (sources : List ScoreSource) : scoreConf sources ≤ 1000 := by
  unfold scoreConf
  dsimp only
  split
  · exact Nat.min_le_left _ _
  · split
    · decide
    · omega

theorem votedWeightSum_zero_of_all_voteless (sources : List ScoreSource)
    (hall : ∀ s ∈ sources, s.voteless = true) :
    votedWeightSum sources = 0 := by
  induction sources with
  | nil => rfl
  | cons s rest ih =>
    have hs : s.voteless = true := hall s (List.mem_cons_self ..)
    have hr : votedWeightSum rest = 0 := ih (fun x hx => hall x (List.mem_cons_of_mem _ hx))
    simp [votedWeightSum, hs, hr]

/-- Vote-less sources alone can never inflate scoreConf past VOTELESS_CONF_CAP (150). -/
theorem scoreConf_voteless_capped (sources : List ScoreSource)
    (hall : ∀ s ∈ sources, s.voteless = true) :
    scoreConf sources ≤ VOTELESS_CONF_CAP := by
  unfold scoreConf
  rw [votedWeightSum_zero_of_all_voteless sources hall]
  dsimp only
  split
  · omega
  · split
    · exact Nat.le_refl _
    · exact Nat.zero_le _

theorem votedWeightSum_mono_cons (s : ScoreSource) (rest : List ScoreSource) :
    votedWeightSum rest ≤ votedWeightSum (s :: rest) := by
  simp only [votedWeightSum]
  omega

-- ============================================================================
-- 4. Hidden Gem Score v2 (REV 173): corroborated quality inside a
--    "known but not mainstream" popularity band, era-adjusted popularity,
--    excluded formats, sequel exclusion, and a bounded awards boost.
-- ============================================================================

def GEM_MIN_SCORE  : Nat := 740
def GEM_MIN_CONF   : Nat := 350
def GEM_MAX_SPREAD : Nat := 120
def GEM_DOC_FACTOR : Nat := 850
def GEM_AWARD_STEP : Nat := 15
def GEM_AWARD_MAX  : Nat := 3
def GEM_ERA_YEAR   : Nat := 2000
def GEM_ERA_CAP    : Nat := 90

/-- Trapezoid band over popularity: 0 up to `a`, rising to full credit at `b`, flat to `c`,
falling to 0 at `d`. Too obscure (no audience to corroborate) and mainstream both score 0. -/
structure GemBand where
  a : Nat
  b : Nat
  c : Nat
  d : Nat

-- Both bands close at or below 950, the most that lifetime vote volume alone gives (`computePopularity`'s
-- `votePop`; trending adds up to 50 more): a 2-million-vote film with no trending data is still mainstream.
-- REV 175 tightened the tops (movie 880/950 -> 820/860, series 820/940 -> 780/840): on the live catalog the
-- old falling edge let mainstream titles (The Blind Side, The Rookie) in with a small gem score.
def VOTE_POP_CAP : Nat := 950
def GEM_MAINSTREAM : Nat := 860
def movieBand : GemBand := ⟨450, 650, 820, 860⟩
def tvBand    : GemBand := ⟨450, 650, 780, 840⟩
def gemBandOf (isTv : Bool) : GemBand := if isTv then tvBand else movieBand

def bandFactor (k : GemBand) (p : Nat) : Nat :=
  if p ≤ k.a ∨ p ≥ k.d then 0
  else if p < k.b then ((p - k.a) * 1000) / (k.b - k.a)
  else if p ≤ k.c then 1000
  else ((k.d - p) * 1000) / (k.d - k.c)

def GemBand.WellFormed (k : GemBand) : Prop := k.a < k.b ∧ k.b ≤ k.c ∧ k.c < k.d ∧ k.d ≤ 1000

theorem movieBand_wf : movieBand.WellFormed := by
  refine ⟨?_, ?_, ?_, ?_⟩ <;> decide
theorem tvBand_wf : tvBand.WellFormed := by
  refine ⟨?_, ?_, ?_, ?_⟩ <;> decide
theorem gemBandOf_wf (isTv : Bool) : (gemBandOf isTv).WellFormed := by
  cases isTv
  · exact movieBand_wf
  · exact tvBand_wf

theorem bandFactor_le_1000 (k : GemBand) (hk : k.WellFormed) (p : Nat) : bandFactor k p ≤ 1000 := by
  obtain ⟨hab, _, hcd, _⟩ := hk
  unfold bandFactor
  split
  · omega
  · split
    · apply Nat.div_le_of_le_mul
      have : p - k.a ≤ k.b - k.a := by omega
      calc (p - k.a) * 1000 ≤ (k.b - k.a) * 1000 := Nat.mul_le_mul_right 1000 this
        _ = (k.b - k.a) * 1000 := rfl
    · split
      · omega
      · apply Nat.div_le_of_le_mul
        have : k.d - p ≤ k.d - k.c := by omega
        exact Nat.mul_le_mul_right 1000 this

theorem bandFactor_zero_mainstream (k : GemBand) {p : Nat} (h : p ≥ k.d) : bandFactor k p = 0 := by
  unfold bandFactor; simp [h]

theorem bandFactor_zero_obscure (k : GemBand) {p : Nat} (h : p ≤ k.a) : bandFactor k p = 0 := by
  unfold bandFactor; simp [h]

theorem gemBandOf_d_le_cap (isTv : Bool) : (gemBandOf isTv).d ≤ VOTE_POP_CAP := by
  cases isTv <;> decide

theorem gemBandOf_d_le_mainstream (isTv : Bool) : (gemBandOf isTv).d ≤ GEM_MAINSTREAM := by
  cases isTv <;> decide

/-- Series close earlier than films: the same vote volume means a bigger audience for a long-running show. -/
theorem tvBand_closes_first : tvBand.c < movieBand.c ∧ tvBand.d < movieBand.d := by
  decide

theorem bandFactor_plateau (k : GemBand) (hk : k.WellFormed) {p : Nat}
    (hb : k.b ≤ p) (hc : p ≤ k.c) : bandFactor k p = 1000 := by
  obtain ⟨hab, _, hcd, _⟩ := hk
  unfold bandFactor
  have h1 : ¬ (p ≤ k.a ∨ p ≥ k.d) := by omega
  have h2 : ¬ p < k.b := by omega
  simp only [h1, h2, hc, ↓reduceIte]

/-- Past the plateau's start, more popularity never helps. -/
theorem bandFactor_anti_above (k : GemBand) (hk : k.WellFormed) {p1 p2 : Nat}
    (hb : k.b ≤ p1) (h : p1 ≤ p2) : bandFactor k p2 ≤ bandFactor k p1 := by
  have hle := bandFactor_le_1000 k hk p2
  obtain ⟨hab, _, hcd, _⟩ := hk
  by_cases hd : p2 ≥ k.d
  · rw [bandFactor_zero_mainstream k hd]; exact Nat.zero_le _
  · by_cases hc1 : p1 ≤ k.c
    · rw [bandFactor_plateau k ⟨hab, by omega, hcd, by omega⟩ hb hc1]; exact hle
    · unfold bandFactor
      have e1 : ¬ (p1 ≤ k.a ∨ p1 ≥ k.d) := by omega
      have e2 : ¬ (p2 ≤ k.a ∨ p2 ≥ k.d) := by omega
      have f1 : ¬ p1 < k.b := by omega
      have f2 : ¬ p2 < k.b := by omega
      have g2 : ¬ p2 ≤ k.c := by omega
      simp only [e1, e2, f1, f2, hc1, g2, ↓reduceIte]
      apply Nat.div_le_div_right
      apply Nat.mul_le_mul_right
      omega

/-- Era-adjusted popularity: vote counts for pre-2000 titles are depressed by the pre-internet era,
so a classic gets up to +90 (2 per year before 2000). Unknown year (0) gets nothing. -/
def eraBoost (year : Nat) : Nat :=
  if year = 0 then 0 else min GEM_ERA_CAP ((GEM_ERA_YEAR - year) * 2)

def eraPop (pop year : Nat) : Nat := min 1000 (pop + eraBoost year)

/-- A title at the lifetime vote-volume cap is never in a gem band, whatever its era or trending score. -/
theorem vote_cap_never_gem (isTv : Bool) {pop : Nat} (year : Nat) (h : VOTE_POP_CAP ≤ pop) :
    bandFactor (gemBandOf isTv) (eraPop pop year) = 0 := by
  apply bandFactor_zero_mainstream
  have := gemBandOf_d_le_cap isTv
  unfold eraPop VOTE_POP_CAP at *
  omega

/-- REV 175: any title with popularity 860 or more (films) is out of every band, era boost or not. -/
theorem mainstream_never_gem (isTv : Bool) {pop : Nat} (year : Nat) (h : GEM_MAINSTREAM ≤ pop) :
    bandFactor (gemBandOf isTv) (eraPop pop year) = 0 := by
  apply bandFactor_zero_mainstream
  have := gemBandOf_d_le_mainstream isTv
  unfold eraPop GEM_MAINSTREAM at *
  omega

theorem eraBoost_le_cap (year : Nat) : eraBoost year ≤ GEM_ERA_CAP := by
  unfold eraBoost; split <;> omega

theorem eraBoost_modern {year : Nat} (h : year ≥ GEM_ERA_YEAR) : eraBoost year = 0 := by
  unfold eraBoost GEM_ERA_YEAR GEM_ERA_CAP at *; split <;> omega

/-- Older is never less popular after adjustment (for known years). -/
theorem eraBoost_anti_year {y1 y2 : Nat} (h0 : 0 < y1) (h : y1 ≤ y2) :
    eraBoost y2 ≤ eraBoost y1 := by
  unfold eraBoost GEM_ERA_YEAR GEM_ERA_CAP
  have h1 : ¬ y1 = 0 := by omega
  have h2 : ¬ y2 = 0 := by omega
  simp only [h1, h2, ↓reduceIte]
  omega

theorem eraPop_ge (pop year : Nat) : min 1000 pop ≤ eraPop pop year := by
  unfold eraPop; omega

theorem eraPop_le (pop year : Nat) : eraPop pop year ≤ pop + GEM_ERA_CAP := by
  have := eraBoost_le_cap year
  unfold eraPop; omega

-- Talk, News, Reality, Soap are never gems; neither is a concert film (Music + Documentary).
def gemBlockedGenres : List Nat := [10767, 10763, 10764, 10766]

def gemGenreBlocked (gs : List Nat) : Bool :=
  gs.any (fun g => gemBlockedGenres.contains g) || (gs.contains 10402 && gs.contains 99)

theorem gemGenreBlocked_of_mem {gs : List Nat} {g : Nat} (hm : g ∈ gs) (hb : g ∈ gemBlockedGenres) :
    gemGenreBlocked gs = true := by
  unfold gemGenreBlocked
  have : gs.any (fun g => gemBlockedGenres.contains g) = true :=
    List.any_eq_true.mpr ⟨g, hm, by simpa using hb⟩
  rw [this, Bool.true_or]

/-- A rating counts as corroborating evidence only with enough votes behind it. -/
structure GemSources where
  imdbR : Nat
  imdbV : Nat
  tmdbR : Nat
  tmdbV : Nat
  alR   : Nat
  alV   : Nat

def solidRatings (isTv : Bool) (s : GemSources) : List Nat :=
  (if 0 < s.imdbR ∧ s.imdbV ≥ (if isTv then 1500 else 3000) then [s.imdbR] else [])
  ++ (if 0 < s.tmdbR ∧ s.tmdbV ≥ (if isTv then 40 else 150) then [s.tmdbR] else [])
  ++ (if 0 < s.alR ∧ s.alV ≥ 5000 then [s.alR] else [])

def listMax : List Nat → Nat
  | [] => 0
  | x :: xs => xs.foldl max x

def listMin : List Nat → Nat
  | [] => 0
  | x :: xs => xs.foldl min x

/-- At least two well-voted databases, agreeing within 1.2 points. -/
def corroborated (xs : List Nat) : Bool :=
  decide (2 ≤ xs.length) && decide (listMax xs - listMin xs ≤ GEM_MAX_SPREAD)

theorem solidRatings_length_le (isTv : Bool) (s : GemSources) : (solidRatings isTv s).length ≤ 3 := by
  unfold solidRatings
  simp only [List.length_append]
  repeat' split
  all_goals simp

theorem corroborated_false_of_short {xs : List Nat} (h : xs.length < 2) : corroborated xs = false := by
  unfold corroborated
  have : ¬ 2 ≤ xs.length := by omega
  simp [this]

theorem corroborated_false_of_spread {xs : List Nat} (h : listMax xs - listMin xs > GEM_MAX_SPREAD) :
    corroborated xs = false := by
  unfold corroborated
  have : ¬ listMax xs - listMin xs ≤ GEM_MAX_SPREAD := by omega
  simp [this]

structure GemInput where
  score      : Nat
  conf       : Nat
  pop        : Nat
  year       : Nat
  isTv       : Bool
  genres     : List Nat
  solid      : List Nat
  ceremonies : Nat

def gemRejected (g : GemInput) : Prop :=
  gemGenreBlocked g.genres = true ∨ corroborated g.solid = false
    ∨ g.score < GEM_MIN_SCORE ∨ g.conf < GEM_MIN_CONF

instance (g : GemInput) : Decidable (gemRejected g) := by unfold gemRejected; infer_instance

def gemRaw (g : GemInput) : Nat :=
  (clampMilli g.score * bandFactor (gemBandOf g.isTv) (eraPop g.pop g.year)) / 1000

/-- Quality inside the band, documentaries kept but demoted to 85%. -/
def gemBase (g : GemInput) : Nat :=
  if gemRejected g then 0
  else if g.genres.contains 99 then gemRaw g * GEM_DOC_FACTOR / 1000
  else gemRaw g

def gemAwardBoost (n : Nat) : Nat := GEM_AWARD_STEP * min n GEM_AWARD_MAX

/-- Awards add at most 45 and never make an ineligible title a gem. -/
def gemScore (g : GemInput) : Nat :=
  if gemBase g = 0 then 0 else min 1000 (gemBase g + gemAwardBoost g.ceremonies)

theorem gemRaw_le_1000 (g : GemInput) : gemRaw g ≤ 1000 := by
  unfold gemRaw
  have hs := clampMilli_le_1000 g.score
  have hp := bandFactor_le_1000 _ (gemBandOf_wf g.isTv) (eraPop g.pop g.year)
  have hmul : clampMilli g.score * bandFactor (gemBandOf g.isTv) (eraPop g.pop g.year) ≤ 1000 * 1000 :=
    Nat.mul_le_mul hs hp
  apply Nat.div_le_of_le_mul
  omega

theorem gemBase_le_raw (g : GemInput) : gemBase g ≤ gemRaw g := by
  unfold gemBase GEM_DOC_FACTOR
  split
  · exact Nat.zero_le _
  · split
    · apply Nat.div_le_of_le_mul
      have := Nat.mul_le_mul_left (gemRaw g) (show 850 ≤ 1000 by decide)
      omega
    · exact Nat.le_refl _

theorem gemBase_le_1000 (g : GemInput) : gemBase g ≤ 1000 :=
  Nat.le_trans (gemBase_le_raw g) (gemRaw_le_1000 g)

theorem gemScore_le_1000 (g : GemInput) : gemScore g ≤ 1000 := by
  unfold gemScore; split <;> omega

theorem gemScore_zero_of_rejected {g : GemInput} (h : gemRejected g) : gemScore g = 0 := by
  unfold gemScore gemBase; simp [h]

theorem gemScore_zero_blocked_genre {g : GemInput} (h : gemGenreBlocked g.genres = true) :
    gemScore g = 0 := gemScore_zero_of_rejected (Or.inl h)

theorem gemScore_zero_uncorroborated {g : GemInput} (h : corroborated g.solid = false) :
    gemScore g = 0 := gemScore_zero_of_rejected (Or.inr (Or.inl h))

theorem gemScore_zero_low_score {g : GemInput} (h : g.score < GEM_MIN_SCORE) :
    gemScore g = 0 := gemScore_zero_of_rejected (Or.inr (Or.inr (Or.inl h)))

theorem gemScore_zero_low_conf {g : GemInput} (h : g.conf < GEM_MIN_CONF) :
    gemScore g = 0 := gemScore_zero_of_rejected (Or.inr (Or.inr (Or.inr h)))

theorem gemScore_zero_of_base {g : GemInput} (h : gemBase g = 0) : gemScore g = 0 := by
  unfold gemScore; simp [h]

theorem gemRaw_zero_mainstream {g : GemInput} (h : g.pop ≥ (gemBandOf g.isTv).d) : gemRaw g = 0 := by
  have hwf := gemBandOf_wf g.isTv
  have hge := eraPop_ge g.pop g.year
  have : eraPop g.pop g.year ≥ (gemBandOf g.isTv).d := by
    obtain ⟨_, _, _, hd⟩ := hwf; omega
  unfold gemRaw
  rw [bandFactor_zero_mainstream _ this]; simp

/-- Mainstream titles (raw popularity at or past the band's end) are never gems, awards or not. -/
theorem gemScore_zero_mainstream {g : GemInput} (h : g.pop ≥ (gemBandOf g.isTv).d) : gemScore g = 0 := by
  apply gemScore_zero_of_base
  have := gemBase_le_raw g
  rw [gemRaw_zero_mainstream h] at this
  omega

theorem gemScore_zero_obscure {g : GemInput} (h : eraPop g.pop g.year ≤ (gemBandOf g.isTv).a) :
    gemScore g = 0 := by
  apply gemScore_zero_of_base
  have hb := gemBase_le_raw g
  have : gemRaw g = 0 := by
    unfold gemRaw; rw [bandFactor_zero_obscure _ h]; simp
  omega

theorem gemAwardBoost_le (n : Nat) : gemAwardBoost n ≤ 45 := by
  unfold gemAwardBoost GEM_AWARD_STEP GEM_AWARD_MAX; omega

theorem gemScore_le_base_add (g : GemInput) : gemScore g ≤ gemBase g + 45 := by
  have := gemAwardBoost_le g.ceremonies
  unfold gemScore; split <;> omega

theorem gemScore_ge_base (g : GemInput) : gemBase g ≤ gemScore g := by
  have := gemBase_le_1000 g
  unfold gemScore; split <;> omega

theorem gemAwardBoost_mono {n1 n2 : Nat} (h : n1 ≤ n2) : gemAwardBoost n1 ≤ gemAwardBoost n2 := by
  unfold gemAwardBoost GEM_AWARD_STEP GEM_AWARD_MAX; omega

theorem gemScore_mono_awards (g : GemInput) {n1 n2 : Nat} (h : n1 ≤ n2) :
    gemScore { g with ceremonies := n1 } ≤ gemScore { g with ceremonies := n2 } := by
  have hb : gemBase { g with ceremonies := n1 } = gemBase { g with ceremonies := n2 } := rfl
  have ha := gemAwardBoost_mono h
  unfold gemScore
  rw [hb]
  dsimp only
  split <;> omega

theorem gemBase_mono_score (g : GemInput) {s1 s2 : Nat} (h : s1 ≤ s2) :
    gemBase { g with score := s1 } ≤ gemBase { g with score := s2 } := by
  unfold gemBase gemRejected gemRaw
  dsimp only
  by_cases hr : (gemGenreBlocked g.genres = true ∨ corroborated g.solid = false
      ∨ s1 < GEM_MIN_SCORE ∨ g.conf < GEM_MIN_CONF)
  · simp only [hr, ↓reduceIte]; exact Nat.zero_le _
  · have hr2 : ¬ (gemGenreBlocked g.genres = true ∨ corroborated g.solid = false
        ∨ s2 < GEM_MIN_SCORE ∨ g.conf < GEM_MIN_CONF) := by
      intro h'
      rcases h' with h' | h' | h' | h'
      · exact hr (Or.inl h')
      · exact hr (Or.inr (Or.inl h'))
      · exact hr (Or.inr (Or.inr (Or.inl (by omega))))
      · exact hr (Or.inr (Or.inr (Or.inr h')))
    simp only [hr, hr2, ↓reduceIte]
    have hraw : clampMilli s1 * bandFactor (gemBandOf g.isTv) (eraPop g.pop g.year) / 1000
        ≤ clampMilli s2 * bandFactor (gemBandOf g.isTv) (eraPop g.pop g.year) / 1000 :=
      Nat.div_le_div_right (Nat.mul_le_mul_right _ (clampMilli_mono h))
    split
    · exact Nat.div_le_div_right (Nat.mul_le_mul_right _ hraw)
    · exact hraw

/-- A better-rated title never scores lower as a gem, all else equal. -/
theorem gemScore_mono_score (g : GemInput) {s1 s2 : Nat} (h : s1 ≤ s2) :
    gemScore { g with score := s1 } ≤ gemScore { g with score := s2 } := by
  have hb := gemBase_mono_score g h
  have hb2 := gemBase_le_1000 { g with score := s2 }
  unfold gemScore
  dsimp only at *
  split
  · exact Nat.zero_le _
  · split <;> omega

/-- More popularity past the plateau's start never raises a gem score. -/
theorem gemScore_anti_pop_above (g : GemInput) {p1 p2 : Nat}
    (hb : (gemBandOf g.isTv).b ≤ eraPop p1 g.year) (h : p1 ≤ p2) :
    gemScore { g with pop := p2 } ≤ gemScore { g with pop := p1 } := by
  have hwf := gemBandOf_wf g.isTv
  have hep : eraPop p1 g.year ≤ eraPop p2 g.year := by unfold eraPop; omega
  have hf := bandFactor_anti_above _ hwf hb hep
  have hraw : gemRaw { g with pop := p2 } ≤ gemRaw { g with pop := p1 } := by
    unfold gemRaw; dsimp only
    exact Nat.div_le_div_right (Nat.mul_le_mul_left _ hf)
  have hbase : gemBase { g with pop := p2 } ≤ gemBase { g with pop := p1 } := by
    unfold gemBase gemRejected; dsimp only
    split
    · exact Nat.zero_le _
    · split
      · exact Nat.div_le_div_right (Nat.mul_le_mul_right _ hraw)
      · exact hraw
  have hb1 := gemBase_le_1000 { g with pop := p1 }
  unfold gemScore
  dsimp only at *
  split
  · exact Nat.zero_le _
  · split <;> omega

/-- On the plateau, with no awards and no documentary demotion, the gem score is the rating. -/
theorem gemScore_plateau (g : GemInput) (hr : ¬ gemRejected g) (hdoc : g.genres.contains 99 = false)
    (hb : (gemBandOf g.isTv).b ≤ eraPop g.pop g.year) (hc : eraPop g.pop g.year ≤ (gemBandOf g.isTv).c)
    (hn : g.ceremonies = 0) : gemScore g = clampMilli g.score := by
  have hf := bandFactor_plateau _ (gemBandOf_wf g.isTv) hb hc
  have hraw : gemRaw g = clampMilli g.score := by
    unfold gemRaw; rw [hf]; simp
  have hbase : gemBase g = clampMilli g.score := by
    unfold gemBase; simp only [hr, hdoc, hraw, Bool.false_eq_true, ↓reduceIte]
  have hs := clampMilli_le_1000 g.score
  unfold gemScore gemAwardBoost GEM_AWARD_STEP GEM_AWARD_MAX
  rw [hbase, hn]
  split <;> omega

-- Sequels and later entries are not gems: a title is listed only when it has no prequel and no
-- collection sibling released before it (the Worker's `sort=gem` query; unknown dates sort last).
-- `isPrequel` is any link saying this title comes after the other: its own `prequel`, or the other's
-- `sequel`, `side_story` or `spin_off` pointing at it. Collection siblings come from `collection`
-- relations and from a shared `collection_id`.
structure GemRel where
  isPrequel    : Bool
  isCollection : Bool
  otherRelease : Nat

def isFollowUp (selfRelease : Nat) (rels : List GemRel) : Bool :=
  rels.any (fun r => r.isPrequel || (r.isCollection && decide (r.otherRelease < selfRelease)))

theorem isFollowUp_of_prequel {self : Nat} {rels : List GemRel} {r : GemRel}
    (hm : r ∈ rels) (hp : r.isPrequel = true) : isFollowUp self rels = true := by
  unfold isFollowUp
  exact List.any_eq_true.mpr ⟨r, hm, by simp [hp]⟩

theorem not_isFollowUp_of_first {self : Nat} {rels : List GemRel}
    (hp : ∀ r ∈ rels, r.isPrequel = false) (hc : ∀ r ∈ rels, r.isCollection = true → self ≤ r.otherRelease) :
    isFollowUp self rels = false := by
  unfold isFollowUp
  apply List.any_eq_false.mpr
  intro r hm
  have h1 := hp r hm
  by_cases hcol : r.isCollection = true
  · have h2 := hc r hm hcol
    have : ¬ r.otherRelease < self := by omega
    simp [h1, this]
  · simp [h1, hcol]

def gemListed (g : GemInput) (release cutoff : Nat) (rels : List GemRel) : Bool :=
  decide (0 < gemScore g) && decide (release ≤ cutoff) && !isFollowUp release rels

theorem gemListed_not_followUp {g : GemInput} {release cutoff : Nat} {rels : List GemRel}
    (h : gemListed g release cutoff rels = true) : isFollowUp release rels = false := by
  unfold gemListed at h
  simp only [Bool.and_eq_true, Bool.not_eq_true'] at h
  exact h.2

-- ============================================================================
-- 4b. Awards in Highest Rated: a bounded near-tie-breaker (REV 173)
-- ============================================================================

/-- Award ceremonies as groups of `AWARDS_BITS`: Oscar (winner|nominee), Emmy (winner|nominee),
Cannes, Sundance, Venice, Berlin, BAFTA, Golden Globe, anime award. A winner and a nominee bit of
the same ceremony count once. -/
def awardGroups : List Nat := [3, 12, 16, 32, 64, 128, 256, 512, 1024]

def awardCeremonies (mask : Nat) : Nat :=
  (awardGroups.filter (fun g => mask &&& g != 0)).length

theorem awardCeremonies_le (mask : Nat) : awardCeremonies mask ≤ 9 := by
  unfold awardCeremonies
  have := List.length_filter_le (fun g => mask &&& g != 0) awardGroups
  simpa [awardGroups] using this

theorem awardCeremonies_zero : awardCeremonies 0 = 0 := by decide
theorem awardCeremonies_oscar_once : awardCeremonies 3 = 1 := by decide

def RATED_AWARD_STEP : Nat := 3
def RATED_AWARD_MAX  : Nat := 3

/-- Highest Rated's ordering key: the composite score plus at most 9 (0.09 of a star). -/
def ratedKey (score ceremonies : Nat) : Nat := score + RATED_AWARD_STEP * min ceremonies RATED_AWARD_MAX

theorem ratedKey_ge (s n : Nat) : s ≤ ratedKey s n := by
  unfold ratedKey; omega

theorem ratedKey_le (s n : Nat) : ratedKey s n ≤ s + 9 := by
  unfold ratedKey RATED_AWARD_STEP RATED_AWARD_MAX; omega

/-- Awards never lift a title above one rated clearly better (by more than 9 on the 0..1000 scale). -/
theorem ratedKey_respects_clear_gap {s1 s2 n1 n2 : Nat} (h : s1 + 9 < s2) :
    ratedKey s1 n1 < ratedKey s2 n2 := by
  have := ratedKey_le s1 n1
  have := ratedKey_ge s2 n2
  omega

/-- With the same awards, the order is the plain score order. -/
theorem ratedKey_same_awards {s1 s2 n : Nat} : ratedKey s1 n < ratedKey s2 n ↔ s1 < s2 := by
  unfold ratedKey; omega

/-- On equal scores, more award ceremonies never rank lower. -/
theorem ratedKey_tie_awards {s n1 n2 : Nat} (h : n1 ≤ n2) : ratedKey s n1 ≤ ratedKey s n2 := by
  unfold ratedKey RATED_AWARD_STEP RATED_AWARD_MAX; omega

-- ============================================================================
-- 5. Fail-Closed Kids Safety & Numeric maxAge Parity (MoodSpec + VeraRestrict)
-- ============================================================================

inductive MediaKind where
  | movie
  | tv
  deriving DecidableEq, Repr

-- Matches MoodSpec.lean & vera/reco/genres.js
def kidsBannedFilmGenres : List Nat := [27, 53, 80, 10752, 10749]
def kidsBannedTvGenres   : List Nat := [10768, 80]

-- Matches dxbi.plugin.js GROWN_GENRES & VeraRestrict.kt (blocks unrated Mystery/Reality/Talk/News too!)
def grownGenres : List Nat := [27, 53, 80, 10752, 10768, 9648, 10764, 10767, 10763]

-- Matches dxbi.plugin.js KID_GENRES (Family 10751, Kids 10762; Animation 16 intentionally excluded!)
def kidEvidenceGenres : List Nat := [10751, 10762]

def anilistBlockedGenres : List String :=
  ["Ecchi", "Hentai", "Horror", "Thriller", "Psychological"]

def anilistBlockedTags : List String :=
  ["Gore", "Nudity", "Suicide", "Drugs", "Torture"]

def kidsBannedFor : MediaKind → List Nat
  | .movie => kidsBannedFilmGenres
  | .tv    => kidsBannedTvGenres

structure KidsInput where
  media          : MediaKind
  isAdult        : Bool
  genreIds       : List Nat
  ageRating      : Option Nat
  anilistBlocked : Bool
  deriving Repr, DecidableEq

def hasBannedGenre (inp : KidsInput) : Bool :=
  inp.genreIds.any (fun g => g ∈ kidsBannedFor inp.media)

def hasGrownGenre (inp : KidsInput) : Bool :=
  inp.genreIds.any (fun g => g ∈ grownGenres)

def hasKidEvidence (inp : KidsInput) : Bool :=
  inp.genreIds.any (fun g => g ∈ kidEvidenceGenres)

def unratedKidsSafe (inp : KidsInput) : Bool :=
  !inp.isAdult && !inp.anilistBlocked && !hasBannedGenre inp && !hasGrownGenre inp && hasKidEvidence inp

def allowedForKidsAge (maxAge : Nat) (inp : KidsInput) : Bool :=
  if inp.isAdult || inp.anilistBlocked || hasBannedGenre inp then false
  else match inp.ageRating with
    | some age => decide (age ≤ maxAge)
    | none     => unratedKidsSafe inp

def kidsSafeBaseline (inp : KidsInput) : Bool :=
  allowedForKidsAge 12 inp

theorem allowedForKidsAge_false_of_adult (maxAge : Nat) (inp : KidsInput)
    (h : inp.isAdult = true) :
    allowedForKidsAge maxAge inp = false := by
  simp [allowedForKidsAge, h]

theorem allowedForKidsAge_false_of_anilist_blocked (maxAge : Nat) (inp : KidsInput)
    (h : inp.anilistBlocked = true) :
    allowedForKidsAge maxAge inp = false := by
  simp [allowedForKidsAge, h]

theorem allowedForKidsAge_false_of_banned_genre (maxAge : Nat) (inp : KidsInput)
    (h : hasBannedGenre inp = true) :
    allowedForKidsAge maxAge inp = false := by
  simp [allowedForKidsAge, h]

theorem unratedKidsSafe_false_of_grown_genre (inp : KidsInput)
    (h : hasGrownGenre inp = true) :
    unratedKidsSafe inp = false := by
  simp [unratedKidsSafe, h]

/-- Animation (16) alone without Family (10751) or Kids (10762) NEVER passes unrated kids safety. -/
theorem unratedKidsSafe_false_of_animation_only (m : MediaKind) :
    unratedKidsSafe { media := m, isAdult := false, genreIds := [16], ageRating := none, anilistBlocked := false } = false := by
  cases m <;> decide

theorem allowedForKidsAge_mono {a1 a2 : Nat} (inp : KidsInput)
    (hle : a1 ≤ a2) (hok : allowedForKidsAge a1 inp = true) :
    allowedForKidsAge a2 inp = true := by
  unfold allowedForKidsAge at *
  split at hok
  · cases hok
  · next hclear =>
    simp only [hclear]
    cases hage : inp.ageRating with
    | none =>
      rw [hage] at hok
      exact hok
    | some age =>
      rw [hage] at hok
      have h1 : age ≤ a1 := of_decide_eq_true hok
      exact decide_eq_true (Nat.le_trans h1 hle)

theorem kidsSafeBaseline_implies_older (inp : KidsInput) (age : Nat)
    (hb : kidsSafeBaseline inp = true) (h12 : 12 ≤ age) :
    allowedForKidsAge age inp = true :=
  allowedForKidsAge_mono inp h12 hb

/-- Adult visibility: adult titles are hidden by default (fail-closed) and shown only on
    explicit opt-in (`includeAdult`). A kids profile or a numeric `maxAge` always wins over
    the opt-in, so an adult title never reaches a restricted audience. -/
def allowedForAudience (maxAge : Option Nat) (kidsOnly : Bool) (includeAdult : Bool)
    (inp : KidsInput) : Bool :=
  match maxAge with
  | some m => allowedForKidsAge m inp
  | none => if kidsOnly then kidsSafeBaseline inp else includeAdult || !inp.isAdult

theorem allowedForAudience_default_blocks_adult (inp : KidsInput) (h : inp.isAdult = true) :
    allowedForAudience none false false inp = false := by
  simp [allowedForAudience, h]

theorem allowedForAudience_kids_overrides_includeAdult (inp : KidsInput)
    (h : inp.isAdult = true) :
    allowedForAudience none true true inp = false := by
  simp [allowedForAudience, kidsSafeBaseline, allowedForKidsAge_false_of_adult 12 inp h]

theorem allowedForAudience_maxAge_overrides_includeAdult (m : Nat) (kidsOnly : Bool)
    (inp : KidsInput) (h : inp.isAdult = true) :
    allowedForAudience (some m) kidsOnly true inp = false := by
  simp [allowedForAudience, allowedForKidsAge_false_of_adult m inp h]

theorem allowedForAudience_optin_allows_adult (inp : KidsInput) :
    allowedForAudience none false true inp = true := by
  simp [allowedForAudience]

-- ============================================================================
-- 6. AniList Season-to-Parent Rollup (No Double-Count, Spoiler-Safe Blocking)
-- ============================================================================

structure AniTag where
  name      : String
  rank      : Nat
  isSpoiler : Bool
  deriving Repr, DecidableEq

structure AniSeason where
  id         : Nat
  scoreMilli : Nat
  votes      : Nat
  isAdult    : Bool
  genres     : List String
  tags       : List AniTag
  deriving Repr, DecidableEq

def anilistAdultTags : List String :=
  ["Hentai", "Anal Sex", "Public Sex", "Ahegao", "Erotica"]

/-- Adult detection on AniList: `isAdult`, explicit "Hentai" genre, or any explicit adult tag
    (including spoiler or low-rank tags). Stricter than `seasonBlocked` (which also blocks Ecchi/Horror/etc. for kids). -/
def seasonIsAdult (s : AniSeason) : Bool :=
  s.isAdult
    || s.genres.any (fun g => g == "Hentai")
    || s.tags.any (fun t => t.name ∈ anilistAdultTags)

def seasonBlocked (s : AniSeason) : Bool :=
  seasonIsAdult s
    || s.genres.any (fun g => g ∈ anilistBlockedGenres)
    || s.tags.any (fun t => t.name ∈ anilistBlockedTags)

def seasonVisibleTags (s : AniSeason) : List String :=
  (s.tags.filter (fun t => !t.isSpoiler && decide (t.rank ≥ 60))).map (·.name)

def rollupMaxVotes : List AniSeason → Nat
  | [] => 0
  | s :: rest => max s.votes (rollupMaxVotes rest)

def rollupWeightedSum : List AniSeason → Nat
  | [] => 0
  | s :: rest =>
    (if s.scoreMilli > 0 && s.votes > 0 then s.votes * clampMilli s.scoreMilli else 0)
      + rollupWeightedSum rest

def rollupVoteDenom : List AniSeason → Nat
  | [] => 0
  | s :: rest =>
    (if s.scoreMilli > 0 && s.votes > 0 then s.votes else 0) + rollupVoteDenom rest

def rollupScore (seasons : List AniSeason) : Nat :=
  let d := rollupVoteDenom seasons
  if d == 0 then 0 else rollupWeightedSum seasons / d

def rollupBlocked (seasons : List AniSeason) : Bool :=
  seasons.any seasonBlocked

/-- The main entry: the first with the most votes among those with a real AniList id (REV 173). -/
def pickMainSeason : Option AniSeason → AniSeason → Option AniSeason
  | none, s => if 0 < s.id then some s else none
  | some p, s => if 0 < s.id ∧ p.votes < s.votes then some s else some p

def rollupMainSeason (seasons : List AniSeason) : Option AniSeason :=
  seasons.foldl pickMainSeason none

/-- A title's tags are its main entry's (REV 173): a later season's or film's tags ("Philosophy" in one
    arc, "Time Manipulation" in a movie) don't describe the whole title. Genres stay the union of every
    entry, and kids blocking still reads every entry (`rollupBlocked`). -/
def rollupVisibleTags (seasons : List AniSeason) : List String :=
  match rollupMainSeason seasons with
  | none => []
  | some p => seasonVisibleTags p

theorem foldl_pickMainSeason_mem (ss : List AniSeason) (acc : Option AniSeason) (p : AniSeason)
    (h : ss.foldl pickMainSeason acc = some p) : acc = some p ∨ p ∈ ss := by
  induction ss generalizing acc with
  | nil => simp at h; exact Or.inl h
  | cons s ss ih =>
    simp only [List.foldl_cons] at h
    rcases ih _ h with h' | h'
    · cases acc with
      | none =>
        simp only [pickMainSeason] at h'
        split at h' <;> simp_all
      | some q =>
        simp only [pickMainSeason] at h'
        split at h'
        · simp_all
        · exact Or.inl h'
    · exact Or.inr (List.mem_cons_of_mem _ h')

theorem rollupMainSeason_mem (ss : List AniSeason) (p : AniSeason)
    (h : rollupMainSeason ss = some p) : p ∈ ss := by
  rcases foldl_pickMainSeason_mem ss none p h with h' | h'
  · simp at h'
  · exact h'

theorem foldl_pickMainSeason_max (ss : List AniSeason) (acc : Option AniSeason) (p : AniSeason)
    (h : ss.foldl pickMainSeason acc = some p) :
    (∀ q, acc = some q → q.votes ≤ p.votes) ∧ (∀ s ∈ ss, 0 < s.id → s.votes ≤ p.votes) := by
  induction ss generalizing acc with
  | nil => simp at h; subst h; simp
  | cons s ss ih =>
    simp only [List.foldl_cons] at h
    obtain ⟨hacc, hrest⟩ := ih _ h
    refine ⟨?_, ?_⟩
    · intro q hq; subst hq
      simp only [pickMainSeason] at hacc
      split at hacc
      · have := hacc s rfl; omega
      · exact hacc q rfl
    · intro x hx hid
      rcases List.mem_cons.mp hx with rfl | hx
      · cases acc with
        | none => simp only [pickMainSeason] at hacc; split at hacc <;> simp_all
        | some q =>
          simp only [pickMainSeason] at hacc
          split at hacc
          · exact hacc x rfl
          · have := hacc q rfl; omega
      · exact hrest x hx hid

/-- The main entry has a real id and the most votes of every entry with one. -/
theorem rollupMainSeason_max (ss : List AniSeason) (p : AniSeason)
    (h : rollupMainSeason ss = some p) : ∀ s ∈ ss, 0 < s.id → s.votes ≤ p.votes :=
  (foldl_pickMainSeason_max ss none p h).2

theorem foldl_pickMainSeason_id (ss : List AniSeason) (acc : Option AniSeason) (p : AniSeason)
    (hacc : ∀ q, acc = some q → 0 < q.id) (h : ss.foldl pickMainSeason acc = some p) : 0 < p.id := by
  induction ss generalizing acc with
  | nil => simp at h; exact hacc p h
  | cons s ss ih =>
    simp only [List.foldl_cons] at h
    refine ih _ ?_ h
    intro q hq
    cases acc with
    | none => simp only [pickMainSeason] at hq; split at hq <;> simp_all
    | some r =>
      simp only [pickMainSeason] at hq
      split at hq
      · rename_i hc; cases hq; exact hc.1
      · cases hq; exact hacc _ rfl

theorem rollupMainSeason_id (ss : List AniSeason) (p : AniSeason)
    (h : rollupMainSeason ss = some p) : 0 < p.id :=
  foldl_pickMainSeason_id ss none p (by simp) h

/-- Every visible tag is a non-spoiler, rank 60+ tag of the main entry: other entries add none. -/
theorem rollupVisibleTags_from_main (ss : List AniSeason) (n : String) (h : n ∈ rollupVisibleTags ss) :
    ∃ p, rollupMainSeason ss = some p ∧ ∃ t ∈ p.tags, t.name = n ∧ t.isSpoiler = false ∧ 60 ≤ t.rank := by
  unfold rollupVisibleTags at h
  cases hm : rollupMainSeason ss with
  | none => simp [hm] at h
  | some p =>
    simp only [hm, seasonVisibleTags, List.mem_map, List.mem_filter, Bool.and_eq_true,
      Bool.not_eq_true', decide_eq_true_eq] at h
    obtain ⟨t, ⟨ht, hsp, hr⟩, rfl⟩ := h
    exact ⟨p, rfl, t, ht, rfl, hsp, hr⟩

/-- A tag only a minor entry carries never describes the title (Bleach's later arcs, 2026-12-11). -/
example : rollupVisibleTags
    [⟨1, 700, 500, false, [], [⟨"Philosophy", 80, false⟩]⟩,
     ⟨2, 800, 9000, false, [], [⟨"Swordplay", 90, false⟩, ⟨"Twist", 70, true⟩]⟩] = ["Swordplay"] := by decide

theorem rollupMaxVotes_ge_member (seasons : List AniSeason) (s : AniSeason) (hm : s ∈ seasons) :
    s.votes ≤ rollupMaxVotes seasons := by
  induction seasons with
  | nil => cases hm
  | cons x rest ih =>
    simp only [rollupMaxVotes]
    rcases List.mem_cons.mp hm with rfl | hrest
    · exact Nat.le_max_left _ _
    · exact Nat.le_trans (ih hrest) (Nat.le_max_right _ _)

theorem rollupMaxVotes_le_bound (seasons : List AniSeason) (B : Nat)
    (hall : ∀ s ∈ seasons, s.votes ≤ B) :
    rollupMaxVotes seasons ≤ B := by
  induction seasons with
  | nil => exact Nat.zero_le B
  | cons x rest ih =>
    simp only [rollupMaxVotes]
    have hx := hall x (List.mem_cons_self ..)
    have hr := ih (fun y hy => hall y (List.mem_cons_of_mem _ hy))
    exact Nat.max_le.mpr ⟨hx, hr⟩

theorem rollupWeightedSum_le_1000_mul_denom (seasons : List AniSeason) :
    rollupWeightedSum seasons ≤ rollupVoteDenom seasons * 1000 := by
  induction seasons with
  | nil => simp [rollupWeightedSum, rollupVoteDenom]
  | cons s rest ih =>
    simp only [rollupWeightedSum, rollupVoteDenom, Nat.add_mul]
    split
    · have hs : s.votes * clampMilli s.scoreMilli ≤ s.votes * 1000 :=
        Nat.mul_le_mul_left _ (clampMilli_le_1000 _)
      exact Nat.add_le_add hs ih
    · simp only [Nat.zero_mul, Nat.zero_add]
      exact ih

theorem rollupScore_le_1000 (seasons : List AniSeason) : rollupScore seasons ≤ 1000 := by
  unfold rollupScore
  dsimp only
  split
  · omega
  · next hne =>
    have hpos : rollupVoteDenom seasons > 0 := by
      cases h : (rollupVoteDenom seasons == 0)
      · exact Nat.pos_of_ne_zero (fun hz => by rw [hz] at h; simp at h)
      · exact absurd h hne
    have hsum := rollupWeightedSum_le_1000_mul_denom seasons
    exact (Nat.div_le_iff_le_mul_add_pred hpos).mpr (Nat.le_trans hsum (Nat.le_add_right _ _))

theorem rollupBlocked_of_adult_season (seasons : List AniSeason) (s : AniSeason)
    (hm : s ∈ seasons) (ha : s.isAdult = true) :
    rollupBlocked seasons = true := by
  unfold rollupBlocked
  exact List.any_eq_true.mpr ⟨s, hm, by simp [seasonBlocked, seasonIsAdult, ha]⟩

theorem rollupBlocked_of_spoiler_blocked_tag (seasons : List AniSeason) (s : AniSeason)
    (t : AniTag) (hm : s ∈ seasons) (ht : t ∈ s.tags) (hb : t.name ∈ anilistBlockedTags) :
    rollupBlocked seasons = true := by
  unfold rollupBlocked
  refine List.any_eq_true.mpr ⟨s, hm, ?_⟩
  unfold seasonBlocked
  have htag : s.tags.any (fun x => x.name ∈ anilistBlockedTags) = true :=
    List.any_eq_true.mpr ⟨t, ht, decide_eq_true hb⟩
  simp [htag]

def rollupIsAdult (seasons : List AniSeason) : Bool :=
  seasons.any seasonIsAdult

theorem rollupIsAdult_of_adult_season (seasons : List AniSeason) (s : AniSeason)
    (hm : s ∈ seasons) (ha : s.isAdult = true) :
    rollupIsAdult seasons = true := by
  unfold rollupIsAdult
  exact List.any_eq_true.mpr ⟨s, hm, by simp [seasonIsAdult, ha]⟩

theorem rollupIsAdult_of_hentai_genre (seasons : List AniSeason) (s : AniSeason)
    (hm : s ∈ seasons) (hg : "Hentai" ∈ s.genres) :
    rollupIsAdult seasons = true := by
  unfold rollupIsAdult
  refine List.any_eq_true.mpr ⟨s, hm, ?_⟩
  have hgen : s.genres.any (fun g => g == "Hentai") = true :=
    List.any_eq_true.mpr ⟨"Hentai", hg, by simp⟩
  simp [seasonIsAdult, hgen]

theorem rollupIsAdult_of_spoiler_adult_tag (seasons : List AniSeason) (s : AniSeason)
    (t : AniTag) (hm : s ∈ seasons) (ht : t ∈ s.tags) (ha : t.name ∈ anilistAdultTags) :
    rollupIsAdult seasons = true := by
  unfold rollupIsAdult
  refine List.any_eq_true.mpr ⟨s, hm, ?_⟩
  have htag : s.tags.any (fun x => x.name ∈ anilistAdultTags) = true :=
    List.any_eq_true.mpr ⟨t, ht, decide_eq_true ha⟩
  simp [seasonIsAdult, htag]

theorem seasonIsAdult_implies_seasonBlocked (s : AniSeason) (h : seasonIsAdult s = true) :
    seasonBlocked s = true := by
  simp [seasonBlocked, h]

theorem rollupIsAdult_implies_rollupBlocked (seasons : List AniSeason)
    (h : rollupIsAdult seasons = true) :
    rollupBlocked seasons = true := by
  unfold rollupIsAdult at h
  unfold rollupBlocked
  rcases List.any_eq_true.mp h with ⟨s, hm, hs⟩
  exact List.any_eq_true.mpr ⟨s, hm, seasonIsAdult_implies_seasonBlocked s hs⟩

/-- Spoiler tags are excluded from visibleTags even when they trigger kids-safety blocking. -/
theorem spoiler_excluded_from_seasonVisibleTags (s : AniSeason) (t : AniTag)
    (_hs : t.isSpoiler = true) (huniq : ∀ u ∈ s.tags, u.name = t.name → u.isSpoiler = true) :
    t.name ∉ seasonVisibleTags s := by
  unfold seasonVisibleTags
  intro hmem
  rcases List.mem_map.mp hmem with ⟨u, hu, hname⟩
  have huf := List.mem_filter.mp hu
  have hsp : u.isSpoiler = true := huniq u huf.1 hname
  have hnotsp : (!u.isSpoiler) = true := (Bool.and_eq_true _ _).mp huf.2 |>.1
  simp [hsp] at hnotsp

end Vera.CatalogScoringSpec
