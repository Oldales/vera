/-
  Formal specification for Layer 3, vector search over Vera's catalog:
  1. Reciprocal rank fusion in whole numbers: bounded, better ranks never score less, a title found by one
     more list never scores less.
  2. A strict total order (fused score DESC, pk ASC), and a fused list without repeats.
  3. Hydration: a page holds only titles whose live row passes every hard filter, in fused order, at most
     `limit` of them, and a hard filter is never relaxed to fill the page.
  4. The outcome of a search: an empty answer is a success only when something searched and nothing failed.
  5. The client's pool: an outage leaves today's pool exactly as it was, and no title appears twice.
  6. Embedding work: only new or changed texts are embedded, a score-only update embeds nothing, removed
     titles are deleted, and a stopped run continues with what is left.
  7. Generations: a job writes only to the slot that isn't live, activation needs a verified build with
     enough coverage, and a rollback restores the manifest before it.
  8. The daily embedding cap, consent before a description is sent, and late answers.
  9. Semantic neighbours: never a pair no closer than chance, never the seed, and never ahead of an
     explicit relation.

  Pure Lean 4 `Init` only: zero `sorry`, zero warnings, zero custom axioms.
  Implemented 1:1 in `tools/catalog-shared/vector.mjs`, `tools/catalog-builder/vectors.mjs`,
  `tools/catalog-worker/worker.js` and `vera/reco/{catalog,moods,more-like}.js`. The cases below are replayed
  by `vera/test/catalog-vector-spec.test.mjs`:
    lean --run vera/proofs/CatalogVectorSpec.lean > vera/test/fixtures/catalog-vector-spec.json
-/

namespace CatalogVectorSpec

-- ============================================================================
-- 1. Reciprocal Rank Fusion (whole numbers, equal weights)
-- ============================================================================

def RRF_K : Nat := 60
def RRF_SCALE : Nat := 1000000
def VECTOR_TOP_K : Nat := 60

/-- What one list gives a title at a 1-based rank; nothing when the list doesn't hold it. -/
def rrfTerm : Option Nat → Nat
  | none => 0
  | some rank => RRF_SCALE / (RRF_K + rank)

def rrfScore (ranks : List (Option Nat)) : Nat :=
  (ranks.map rrfTerm).sum

theorem rrfTerm_le (r : Option Nat) : rrfTerm r ≤ 16666 := by
  cases r with
  | none => simp [rrfTerm]
  | some n =>
    unfold rrfTerm RRF_SCALE RRF_K
    calc 1000000 / (60 + n) ≤ 1000000 / 60 := Nat.div_le_div_left (by omega) (by omega)
      _ ≤ 16666 := by decide

theorem rrfTerm_antitone (a b : Nat) (h : a ≤ b) : rrfTerm (some b) ≤ rrfTerm (some a) := by
  unfold rrfTerm RRF_SCALE RRF_K
  exact Nat.div_le_div_left (by omega) (by omega)

/-- Every rank an index can return (1..60) counts for something. -/
theorem rrfTerm_pos (rank : Nat) (h : rank ≤ VECTOR_TOP_K) : rrfTerm (some rank) > 0 := by
  unfold VECTOR_TOP_K at h
  unfold rrfTerm RRF_SCALE RRF_K
  exact Nat.div_pos (by omega) (by omega)

/-- Within the top 60 no two ranks tie, so the whole-number rounding loses no order. -/
theorem rrfTerm_strict : ∀ a : Fin 60, ∀ b : Fin 60, a.val < b.val →
    rrfTerm (some (b.val + 1)) < rrfTerm (some (a.val + 1)) := by
  decide

theorem rrfScore_le (ranks : List (Option Nat)) : rrfScore ranks ≤ 16666 * ranks.length := by
  unfold rrfScore
  induction ranks with
  | nil => simp
  | cons r rest ih =>
    have h := rrfTerm_le r
    simp only [List.map_cons, List.sum_cons, List.length_cons]
    omega

theorem rrfScore_one_more_list (r : Option Nat) (ranks : List (Option Nat)) :
    rrfScore ranks ≤ rrfScore (r :: ranks) := by
  unfold rrfScore
  simp only [List.map_cons, List.sum_cons]
  omega

/-- A list that failed is the same as one that found nothing: it moves no other title. -/
theorem rrfScore_missing_list (ranks : List (Option Nat)) :
    rrfScore (none :: ranks) = rrfScore ranks := by
  simp [rrfScore, rrfTerm]

-- ============================================================================
-- 2. Deterministic order and no repeats
-- ============================================================================

structure Fused where
  pk : Nat
  score : Nat
  deriving Repr, DecidableEq

def fusedBetter (a b : Fused) : Prop :=
  a.score > b.score ∨ (a.score = b.score ∧ a.pk < b.pk)

theorem fusedBetter_irrefl (a : Fused) : ¬ fusedBetter a a := by
  unfold fusedBetter; omega

theorem fusedBetter_trans (a b c : Fused) (hab : fusedBetter a b) (hbc : fusedBetter b c) :
    fusedBetter a c := by
  unfold fusedBetter at *; omega

theorem fusedBetter_total (a b : Fused) (h : a.pk ≠ b.pk) : fusedBetter a b ∨ fusedBetter b a := by
  unfold fusedBetter; omega

/-- Keep the first of each, in order. -/
def dedup (seen : List Nat) : List Nat → List Nat
  | [] => []
  | x :: rest => if x ∈ seen then dedup seen rest else x :: dedup (x :: seen) rest

theorem dedup_not_seen (l seen : List Nat) (x : Nat) (h : x ∈ dedup seen l) : x ∉ seen := by
  induction l generalizing seen with
  | nil => simp [dedup] at h
  | cons y rest ih =>
    unfold dedup at h
    split at h
    · exact ih seen h
    · rename_i hy
      rcases List.mem_cons.mp h with rfl | h2
      · exact hy
      · have := ih (y :: seen) h2
        intro hx
        exact this (List.mem_cons_of_mem _ hx)

theorem dedup_nodup (l seen : List Nat) : (dedup seen l).Nodup := by
  induction l generalizing seen with
  | nil => simp [dedup]
  | cons y rest ih =>
    unfold dedup
    split
    · exact ih seen
    · refine List.nodup_cons.mpr ⟨?_, ih _⟩
      intro h
      exact dedup_not_seen rest (y :: seen) y h (List.mem_cons_self ..)

theorem dedup_subset (l seen : List Nat) (x : Nat) (h : x ∈ dedup seen l) : x ∈ l := by
  induction l generalizing seen with
  | nil => simp [dedup] at h
  | cons y rest ih =>
    unfold dedup at h
    split at h
    · exact List.mem_cons_of_mem _ (ih seen h)
    · rcases List.mem_cons.mp h with rfl | h2
      · exact List.mem_cons_self ..
      · exact List.mem_cons_of_mem _ (ih _ h2)

/-- The 1-based rank of a title in a list. -/
def rankIn (pk : Nat) (l : List Nat) : Option Nat :=
  (l.findIdx? (· == pk)).map (· + 1)

def insertFused (x : Fused) : List Fused → List Fused
  | [] => [x]
  | y :: rest => if x.score > y.score ∨ (x.score = y.score ∧ x.pk < y.pk) then x :: y :: rest
                 else y :: insertFused x rest

/-- Every title any list holds, best fused score first, ties by catalog ID. -/
def fuse (lists : List (List Nat)) : List Fused :=
  ((dedup [] lists.flatten).map fun pk => ⟨pk, rrfScore (lists.map (rankIn pk))⟩).foldr insertFused []

theorem insertFused_perm (x : Fused) (l : List Fused) : (insertFused x l).Perm (x :: l) := by
  induction l with
  | nil => simp [insertFused]
  | cons y rest ih =>
    unfold insertFused
    split
    · exact List.Perm.refl _
    · exact (List.Perm.cons y ih).trans (List.Perm.swap x y rest)

theorem foldr_insert_perm (l : List Fused) : (l.foldr insertFused []).Perm l := by
  induction l with
  | nil => simp
  | cons x rest ih => exact (insertFused_perm x _).trans (List.Perm.cons x ih)

theorem fuse_nodup (lists : List (List Nat)) : ((fuse lists).map (·.pk)).Nodup := by
  unfold fuse
  refine ((foldr_insert_perm _).map (·.pk)).nodup_iff.mpr ?_
  simp only [List.map_map]
  have : ((fun x : Fused => x.pk) ∘ fun pk => (⟨pk, rrfScore (lists.map (rankIn pk))⟩ : Fused)) = id := rfl
  rw [this, List.map_id]
  exact dedup_nodup _ _

/-- Fusion invents nothing: every title came from one of the lists. -/
theorem fuse_from_lists (lists : List (List Nat)) (f : Fused) (h : f ∈ fuse lists) :
    ∃ l ∈ lists, f.pk ∈ l := by
  unfold fuse at h
  have h2 := (foldr_insert_perm _).mem_iff.mp h
  obtain ⟨pk, hpk, rfl⟩ := List.mem_map.mp h2
  have h3 := dedup_subset _ _ _ hpk
  simpa using List.mem_flatten.mp h3

def Sorted : List Fused → Prop
  | [] => True
  | [_] => True
  | a :: b :: rest => ¬ fusedBetter b a ∧ Sorted (b :: rest)

theorem insertFused_sorted (x : Fused) (l : List Fused) (h : Sorted l) : Sorted (insertFused x l) := by
  induction l with
  | nil => simp [insertFused, Sorted]
  | cons y rest ih =>
    unfold insertFused
    split
    · rename_i hxy
      refine ⟨?_, h⟩
      unfold fusedBetter; omega
    · rename_i hxy
      cases rest with
      | nil =>
        simp only [insertFused, Sorted, and_true]
        unfold fusedBetter; omega
      | cons z tail =>
        have ih2 := ih h.2
        unfold insertFused at ih2 ⊢
        split
        · rename_i hxz
          rw [ite_eq_left hxz] at ih2
          exact ⟨by unfold fusedBetter; omega, ih2⟩
        · rename_i hxz
          rw [ite_eq_right hxz] at ih2
          exact ⟨h.1, ih2⟩

theorem fuse_sorted (lists : List (List Nat)) : Sorted (fuse lists) := by
  unfold fuse
  generalize (dedup [] lists.flatten).map _ = l
  induction l with
  | nil => simp [Sorted]
  | cons x rest ih => exact insertFused_sorted x _ ih

-- ============================================================================
-- 3. Hydration: the live row decides, and a hard filter is never relaxed
-- ============================================================================

/-- What D1 answers for one candidate. A title it doesn't hold (deleted since the index was built) has no row. -/
structure LiveRow where
  passes : Bool
  deriving Repr, DecidableEq

def allowed (row : Option LiveRow) : Bool :=
  match row with
  | some r => r.passes
  | none => false

def hydrate (live : Nat → Option LiveRow) (limit : Nat) (ranked : List Nat) : List Nat :=
  (ranked.filter fun pk => allowed (live pk)).take limit

theorem hydrate_sound (live : Nat → Option LiveRow) (limit : Nat) (ranked : List Nat) (pk : Nat)
    (h : pk ∈ hydrate live limit ranked) : allowed (live pk) = true := by
  unfold hydrate at h
  exact (List.mem_filter.mp (List.mem_of_mem_take h)).2

theorem hydrate_drops_deleted (live : Nat → Option LiveRow) (limit : Nat) (ranked : List Nat) (pk : Nat)
    (hgone : live pk = none) : pk ∉ hydrate live limit ranked := by
  intro h
  have := hydrate_sound live limit ranked pk h
  simp [hgone, allowed] at this

theorem hydrate_length (live : Nat → Option LiveRow) (limit : Nat) (ranked : List Nat) :
    (hydrate live limit ranked).length ≤ limit := by
  unfold hydrate
  exact List.length_take_le _ _

theorem hydrate_keeps_order (live : Nat → Option LiveRow) (limit : Nat) (ranked : List Nat) :
    (hydrate live limit ranked).Sublist ranked := by
  unfold hydrate
  exact (List.take_sublist _ _).trans List.filter_sublist

/-- A short page stays short: asking for more never brings in a title the filters refuse. -/
theorem hydrate_never_fills (live : Nat → Option LiveRow) (limit : Nat) (ranked : List Nat)
    (h : ∀ pk ∈ ranked, allowed (live pk) = false) : hydrate live limit ranked = [] := by
  unfold hydrate
  have : (ranked.filter fun pk => allowed (live pk)) = [] := by
    rw [List.filter_eq_nil_iff]
    intro pk hpk
    simp [h pk hpk]
  simp [this]

/-- The order D1 answers its batches in doesn't matter, only what each row says. -/
theorem hydrate_congr (l1 l2 : Nat → Option LiveRow) (limit : Nat) (ranked : List Nat)
    (h : ∀ pk ∈ ranked, l1 pk = l2 pk) : hydrate l1 limit ranked = hydrate l2 limit ranked := by
  unfold hydrate
  congr 1
  exact List.filter_congr fun pk hpk => by rw [h pk hpk]

-- ============================================================================
-- 4. Outcome: hybrid, degraded or unavailable
-- ============================================================================

inductive Outcome where
  | hybrid | degraded | unavailable
  deriving Repr, DecidableEq

/-- `usable`: the live manifest matches the model, template and size this Worker asks with, and covers enough
    titles. `vector`: the index answered. `keyword`: the keyword query answered. `rows`: D1 did. -/
def outcome (enabled usable budget embedded vector keyword rows : Bool) : Outcome :=
  if !(enabled && usable && budget && embedded && rows) then .unavailable
  else if !vector then .unavailable
  else if keyword then .hybrid
  else .degraded

theorem outcome_needs_vectors (e u b m k r : Bool) : outcome e u b m false k r = .unavailable := by
  cases e <;> cases u <;> cases b <;> cases m <;> cases k <;> cases r <;> rfl

theorem outcome_hybrid_iff (e u b m v k r : Bool) :
    outcome e u b m v k r = .hybrid ↔ (e && u && b && m && v && k && r) = true := by
  cases e <;> cases u <;> cases b <;> cases m <;> cases v <;> cases k <;> cases r <;> decide

theorem outcome_off (u b m v k r : Bool) : outcome false u b m v k r = .unavailable := by
  simp [outcome]

theorem outcome_without_rows (e u b m v k : Bool) : outcome e u b m v k false = .unavailable := by
  simp [outcome]

/-- An empty list counts as "nothing fits" only when the search itself worked. -/
def emptyMeansNothingFits (o : Outcome) (count : Nat) : Bool :=
  (o == .hybrid) && (count == 0)

theorem empty_failure_is_not_empty_answer (count : Nat) :
    emptyMeansNothingFits .unavailable count = false ∧ emptyMeansNothingFits .degraded count = false := by
  constructor <;> simp [emptyMeansNothingFits]

-- ============================================================================
-- 5. The client's pool
-- ============================================================================

/-- Today's lists, plus the vector list when there is one. -/
def pool (baseline : List (List Nat)) (vector : Option (List Nat)) : List (List Nat) :=
  match vector with
  | some (x :: rest) => baseline ++ [x :: rest]
  | _ => baseline

theorem pool_outage (baseline : List (List Nat)) : pool baseline none = baseline := rfl

theorem pool_empty (baseline : List (List Nat)) : pool baseline (some []) = baseline := rfl

theorem pool_keeps_baseline (baseline : List (List Nat)) (v : Option (List Nat)) (l : List Nat)
    (h : l ∈ baseline) : l ∈ pool baseline v := by
  unfold pool
  split
  · exact List.mem_append_left _ h
  · exact h

/-- What the page shows comes from the pool once, whatever the lists repeat. -/
def merged (elig : Nat → Bool) (lists : List (List Nat)) : List Nat :=
  dedup [] (lists.flatten.filter elig)

theorem merged_nodup (elig : Nat → Bool) (lists : List (List Nat)) : (merged elig lists).Nodup :=
  dedup_nodup _ _

theorem merged_eligible (elig : Nat → Bool) (lists : List (List Nat)) (x : Nat)
    (h : x ∈ merged elig lists) : elig x = true :=
  (List.mem_filter.mp (dedup_subset _ _ _ h)).2

/-- The place a title has in the vector answer multiplies its score by 2.5 at most, and leaves the others alone (milli). -/
def vectorFit : Option Nat → Nat
  | none => 1000
  | some rank => 1000 + 1500 * (VECTOR_TOP_K - (rank - 1)) / VECTOR_TOP_K

theorem vectorFit_bounds (r : Option Nat) : 1000 ≤ vectorFit r ∧ vectorFit r ≤ 2500 := by
  cases r with
  | none => simp [vectorFit]
  | some n =>
    simp only [vectorFit, VECTOR_TOP_K]
    omega

theorem vectorFit_antitone (a b : Nat) (h : a ≤ b) : vectorFit (some b) ≤ vectorFit (some a) := by
  simp only [vectorFit, VECTOR_TOP_K]
  omega

/-- The merged pool with the description's best matches in front: at most `half` of them, so the Mood's other
    sources keep the rest of the first batch. -/
def leadWith (half : Nat) (described pool : List Nat) : List Nat :=
  let lead := (described.filter (pool.contains ·)).take half
  lead ++ pool.filter (!lead.contains ·)

theorem leadWith_outage (half : Nat) (pool : List Nat) : leadWith half [] pool = pool := by
  simp [leadWith]

theorem leadWith_mem (half : Nat) (described pool : List Nat) (x : Nat) :
    x ∈ leadWith half described pool ↔ x ∈ pool := by
  simp only [leadWith, List.mem_append, List.mem_filter]
  constructor
  · intro h
    cases h with
    | inl h =>
      have h2 := (List.mem_filter.mp (List.mem_of_mem_take h)).2
      simpa using h2
    | inr h => exact h.1
  · intro h
    by_cases hx : x ∈ (described.filter (pool.contains ·)).take half
    · exact Or.inl hx
    · exact Or.inr ⟨h, by simpa using hx⟩

theorem leadWith_nodup (half : Nat) (described pool : List Nat) (hd : described.Nodup) (hp : pool.Nodup) :
    (leadWith half described pool).Nodup := by
  simp only [leadWith]
  refine List.nodup_append.mpr ⟨(hd.filter _).sublist (List.take_sublist _ _), hp.filter _, ?_⟩
  intro a ha b hb hab
  subst hab
  have h2 := (List.mem_filter.mp hb).2
  simp only [List.contains_iff_mem.mpr ha, Bool.not_true, Bool.false_eq_true] at h2

/-- No more than half of the batch is taken before the other sources' order goes on. -/
theorem leadWith_bound (half : Nat) (described pool : List Nat) :
    ((described.filter (pool.contains ·)).take half).length ≤ half := by
  simp only [List.length_take]
  omega

-- ============================================================================
-- 6. Embedding work
-- ============================================================================

/-- One stored vector: which text (its hash, with the model and template inside) it was made from. -/
abbrev Store := Nat → Option Nat

inductive Work where
  | embed | keep | delete | nothing
  deriving Repr, DecidableEq

/-- `want`: the hash of the title's text now (none: the title is gone, or has nothing to say).
    `have'`: the hash the slot recorded. -/
def work (want have' : Option Nat) : Work :=
  match want, have' with
  | none, none => .nothing
  | none, some _ => .delete
  | some w, some h => if w = h then .keep else .embed
  | some _, none => .embed

def afterWork (want have' : Option Nat) : Option Nat :=
  match work want have' with
  | .embed => want
  | .keep => have'
  | .delete => none
  | .nothing => none

theorem afterWork_is_want (want have' : Option Nat) : afterWork want have' = want := by
  unfold afterWork work
  cases want with
  | none => cases have' <;> rfl
  | some w =>
    cases have' with
    | none => rfl
    | some h =>
      by_cases e : w = h
      · simp [e]
      · simp [e]

/-- Nothing in a text changed (a score, a vote count, a date written elsewhere): nothing is embedded. -/
theorem work_unchanged (want : Option Nat) : work want want ≠ .embed ∧ work want want ≠ .delete := by
  cases want <;> simp [work]

/-- A run applies some of its batches, the rest wait. -/
def applySome (want store : Store) (done : Nat → Bool) : Store :=
  fun pk => if done pk then afterWork (want pk) (store pk) else store pk

theorem resumed_run_finishes (want store : Store) (done : Nat → Bool) (pk : Nat) :
    applySome want (applySome want store done) (fun _ => true) pk = want pk := by
  simp [applySome, afterWork_is_want]

/-- What already went through isn't embedded again. -/
theorem resumed_run_keeps_done (want store : Store) (done : Nat → Bool) (pk : Nat) (h : done pk = true) :
    work (want pk) (applySome want store done pk) ≠ .embed := by
  simp only [applySome, h, ite_true, afterWork_is_want]
  exact (work_unchanged _).1

-- ============================================================================
-- 7. Generations: two slots, one live
-- ============================================================================

inductive Slot where
  | a | b
  deriving Repr, DecidableEq

def Slot.other : Slot → Slot
  | .a => .b
  | .b => .a

structure Manifest where
  generation : Nat
  slot : Slot
  deriving Repr, DecidableEq

structure Live where
  active : Option Manifest
  previous : Option Manifest
  deriving Repr, DecidableEq

/-- The slot a job may write to: never the live one. -/
def buildSlot (l : Live) : Slot :=
  match l.active with
  | some m => m.slot.other
  | none => .a

theorem buildSlot_never_live (l : Live) (m : Manifest) (h : l.active = some m) : buildSlot l ≠ m.slot := by
  simp only [buildSlot, h]
  cases m.slot <;> decide

def MIN_COVERAGE_MILLI : Nat := 900

structure Checks where
  countsMatch : Bool
  samplesFound : Bool
  deletedGone : Bool
  selfFirst : Bool
  coverageMilli : Nat
  deriving Repr, DecidableEq

def mayActivate (c : Checks) : Bool :=
  c.countsMatch && c.samplesFound && c.deletedGone && c.selfFirst && decide (c.coverageMilli ≥ MIN_COVERAGE_MILLI)

def activate (l : Live) (next : Manifest) (c : Checks) : Live :=
  if mayActivate c then { active := some next, previous := l.active } else l

def rollback (l : Live) : Live :=
  match l.previous with
  | some p => { active := some p, previous := l.active }
  | none => l

theorem activate_refused (l : Live) (next : Manifest) (c : Checks) (h : mayActivate c = false) :
    activate l next c = l := by
  simp [activate, h]

theorem rollback_restores (l : Live) (next m : Manifest) (c : Checks) (ha : l.active = some m)
    (h : mayActivate c = true) : (rollback (activate l next c)).active = some m := by
  simp [activate, h, rollback, ha]

/-- Before a job writes to its slot, the manifest stops offering that slot for a rollback: it's about to hold half
    of something else. -/
def beginBuild (l : Live) : Live :=
  match l.previous with
  | some p => if p.slot = buildSlot l then { l with previous := none } else l
  | none => l

/-- What's live stays live while a job runs. -/
theorem beginBuild_keeps_active (l : Live) : (beginBuild l).active = l.active := by
  unfold beginBuild
  split
  · split <;> rfl
  · rfl

/-- A rollback during or after an interrupted job never lands on the slot that job was writing. -/
theorem beginBuild_rollback_safe (l : Live) (p : Manifest) (h : (beginBuild l).previous = some p) :
    p.slot ≠ buildSlot l := by
  unfold beginBuild at h
  split at h
  · rename_i q hq
    split at h
    · simp at h
    · rename_i hne
      rw [hq] at h
      cases h
      exact hne
  · rename_i hn
    rw [hn] at h
    simp at h

theorem low_coverage_refused (c : Checks) (h : c.coverageMilli < MIN_COVERAGE_MILLI) : mayActivate c = false := by
  unfold mayActivate
  have : decide (c.coverageMilli ≥ MIN_COVERAGE_MILLI) = false := by
    simp only [ge_iff_le, decide_eq_false_iff_not]; omega
  simp [this]

-- ============================================================================
-- 8. The daily cap, consent, and late answers
-- ============================================================================

/-- One more embedding today: the new count when there is room. -/
def spend (used cap : Nat) : Option Nat :=
  if used < cap then some (used + 1) else none

theorem spend_within_cap (used cap n : Nat) (h : spend used cap = some n) : n ≤ cap := by
  unfold spend at h
  split at h
  · simp at h; omega
  · simp at h

theorem spend_full (used cap : Nat) (h : cap ≤ used) : spend used cap = none := by
  unfold spend
  rw [ite_eq_right (by omega)]

/-- A description leaves the device only for a Mood the viewer wrote, on the default order, with the switch on,
    after that viewer said yes, and never from a kids profile. -/
def maySend (switchOn custom consented kids defaultSort hasText : Bool) : Bool :=
  switchOn && custom && consented && !kids && defaultSort && hasText

theorem maySend_needs_consent (s c k d t : Bool) : maySend s c false k d t = false := by
  simp [maySend]

theorem maySend_never_kids (s c y d t : Bool) : maySend s c y true d t = false := by
  simp [maySend]

theorem maySend_switch_off (c y k d t : Bool) : maySend false c y k d t = false := by
  simp [maySend]

/-- An answer is used only by the question that asked it. -/
def accept (askedFor now : Nat) (answer : List Nat) : List Nat :=
  if askedFor = now then answer else []

theorem accept_late (askedFor now : Nat) (answer : List Nat) (h : askedFor ≠ now) :
    accept askedFor now answer = [] := by
  simp [accept, h]

-- ============================================================================
-- 9. Semantic neighbours
-- ============================================================================

/-- 95% of random pairs of titles are less alike than this (measured for EmbeddingGemma 2: tools/catalog-eval/README.md). -/
def NEIGHBOUR_FLOOR : Nat := 760

/-- How alike two titles are (a milli cosine), or 0 when that's no closer than chance or a vector is missing. -/
def semanticSim (cosine : Option Nat) : Nat :=
  match cosine with
  | some c => if c ≥ NEIGHBOUR_FLOOR then Nat.min 1000 c else 0
  | none => 0

theorem semanticSim_le (c : Option Nat) : semanticSim c ≤ 1000 := by
  unfold semanticSim
  split
  · rename_i a
    have h : Nat.min 1000 a ≤ 1000 := Nat.min_le_left _ _
    split <;> omega
  · omega

theorem semanticSim_by_chance (c : Nat) (h : c < NEIGHBOUR_FLOOR) : semanticSim (some c) = 0 := by
  simp only [semanticSim]
  rw [ite_eq_right (by omega)]

theorem semanticSim_missing : semanticSim none = 0 := rfl

theorem semanticSim_mono (a b : Nat) (h : a ≤ b) : semanticSim (some a) ≤ semanticSim (some b) := by
  have ha : Nat.min 1000 a = if 1000 ≤ a then 1000 else a := rfl
  have hb : Nat.min 1000 b = if 1000 ≤ b then 1000 else b := rfl
  simp only [semanticSim, ha, hb]
  repeat' split
  all_goals omega

def isSemanticNeighbour (seed pk sim : Nat) : Bool := (pk != seed) && decide (sim > 0)

theorem semantic_never_seed (seed sim : Nat) : isSemanticNeighbour seed seed sim = false := by
  simp [isSemanticNeighbour]

/-- What More Like This adds for a semantic neighbour, in milli (an explicit collection adds 3000, the same
    maker 2500, a corroborated exact-title remake 3000, a Layer 2 catalog neighbor at most 1600).
    High-confidence matches (`sim ≥ 850`) ramp steeper so top EmbeddingGemma 2 matches can compete with
    TMDB's static popularity stack while staying strictly below explicit maker/collection signals. -/
def SEMANTIC_HIGH_SIM : Nat := 850
def COLLECTION_WEIGHT : Nat := 3000
def MAKER_WEIGHT : Nat := 2500
def REMAKE_WEIGHT : Nat := 3000
def CATALOG_WEIGHT : Nat := 1600
def RECS_WEIGHT : Nat := 1500

def semanticWeight (sim : Nat) : Nat :=
  let s := Nat.min 1000 sim
  1800 * s / 1000 + if s ≥ SEMANTIC_HIGH_SIM then 400 * (s - SEMANTIC_HIGH_SIM) / (1000 - SEMANTIC_HIGH_SIM) else 0

theorem semanticWeight_zero : semanticWeight 0 = 0 := by decide

theorem semanticWeight_below_explicit (sim : Nat) :
    semanticWeight sim < MAKER_WEIGHT ∧ semanticWeight sim < COLLECTION_WEIGHT := by
  unfold semanticWeight SEMANTIC_HIGH_SIM MAKER_WEIGHT COLLECTION_WEIGHT
  dsimp only
  have h : Nat.min 1000 sim ≤ 1000 := Nat.min_le_left _ _
  split <;> omega

theorem semanticWeight_mono (a b : Nat) (h : a ≤ b) : semanticWeight a ≤ semanticWeight b := by
  unfold semanticWeight SEMANTIC_HIGH_SIM
  dsimp only
  have hs : Nat.min 1000 a ≤ Nat.min 1000 b :=
    Nat.le_min.mpr ⟨Nat.min_le_left _ _, Nat.le_trans (Nat.min_le_right _ _) h⟩
  have h1 : 1800 * Nat.min 1000 a / 1000 ≤ 1800 * Nat.min 1000 b / 1000 :=
    Nat.div_le_div_right (Nat.mul_le_mul_left 1800 hs)
  have h2 : (if Nat.min 1000 a ≥ 850 then 400 * (Nat.min 1000 a - 850) / (1000 - 850) else 0) ≤
            (if Nat.min 1000 b ≥ 850 then 400 * (Nat.min 1000 b - 850) / (1000 - 850) else 0) := by
    split
    · split
      · exact Nat.div_le_div_right (Nat.mul_le_mul_left 400 (by omega))
      · omega
    · exact Nat.zero_le _
  exact Nat.add_le_add h1 h2

theorem catalog_weight_below_explicit :
    CATALOG_WEIGHT < MAKER_WEIGHT ∧ CATALOG_WEIGHT < COLLECTION_WEIGHT ∧
    RECS_WEIGHT + CATALOG_WEIGHT * 600 / 1000 < MAKER_WEIGHT := by decide

theorem remake_weight_bounded :
    REMAKE_WEIGHT ≤ COLLECTION_WEIGHT := by decide

/-- Explicit relation, catalog-maker, same-creator series franchise, and corroborated remake promotion
    for More Like This (1:1 between `vera/reco/more-like.js` and `VeraTmdbClient.kt`). -/
structure MoreSignalInput where
  isSeries : Bool
  hasCollection : Bool
  hasMaker : Bool
  hasShowrunner : Bool
  hasCatalogRel : Bool
  hasCatalogMaker : Bool
  sameStem : Bool
  sameExactTitle : Bool
  catalogSim : Nat
  semanticSim : Nat
  hasTmdbRecOrSim : Bool
deriving Repr, DecidableEq

structure MoreSignalOut where
  collection : Bool
  maker : Bool
  remake : Bool
deriving Repr, DecidableEq

def REMAKE_MIN_CATALOG_SIM : Nat := 300
def REMAKE_MIN_SEMANTIC_SIM : Nat := 850

def promoteMoreSignals (i : MoreSignalInput) : MoreSignalOut :=
  let maker := i.hasMaker || i.hasCatalogMaker
  let seriesFranchise := i.isSeries && i.sameStem && (maker || i.hasShowrunner)
  let collection := i.hasCollection || i.hasCatalogRel || seriesFranchise
  let corroborated :=
    decide (i.catalogSim ≥ REMAKE_MIN_CATALOG_SIM) ||
    decide (i.semanticSim ≥ REMAKE_MIN_SEMANTIC_SIM) ||
    i.hasTmdbRecOrSim
  let remake := !collection && i.sameExactTitle && corroborated
  { collection, maker, remake }

theorem promote_preserves_explicit (i : MoreSignalInput) :
    (i.hasCollection = true → (promoteMoreSignals i).collection = true) ∧
    (i.hasMaker = true → (promoteMoreSignals i).maker = true) := by
  constructor <;> intro h <;> simp [promoteMoreSignals, h]

theorem promote_catalog_maker (i : MoreSignalInput) (h : i.hasCatalogMaker = true) :
    (promoteMoreSignals i).maker = true := by
  simp [promoteMoreSignals, h]

theorem promote_catalog_rel (i : MoreSignalInput) (h : i.hasCatalogRel = true) :
    (promoteMoreSignals i).collection = true := by
  simp [promoteMoreSignals, h]

theorem series_franchise_requires_maker (i : MoreSignalInput)
    (hc : i.hasCollection = false) (hr : i.hasCatalogRel = false)
    (hm : i.hasMaker = false) (hcm : i.hasCatalogMaker = false) (hs : i.hasShowrunner = false) :
    (promoteMoreSignals i).collection = false := by
  simp [promoteMoreSignals, hc, hr, hm, hcm, hs]

theorem remake_requires_corroboration (i : MoreSignalInput)
    (hc : i.catalogSim < REMAKE_MIN_CATALOG_SIM)
    (hs : i.semanticSim < REMAKE_MIN_SEMANTIC_SIM)
    (ht : i.hasTmdbRecOrSim = false) :
    (promoteMoreSignals i).remake = false := by
  have hc' : ¬ i.catalogSim ≥ REMAKE_MIN_CATALOG_SIM := Nat.not_le.mpr hc
  have hs' : ¬ i.semanticSim ≥ REMAKE_MIN_SEMANTIC_SIM := Nat.not_le.mpr hs
  simp [promoteMoreSignals, hc', hs', ht]

theorem remake_disjoint_from_collection (i : MoreSignalInput)
    (h : (promoteMoreSignals i).collection = true) :
    (promoteMoreSignals i).remake = false := by
  simp only [promoteMoreSignals] at h ⊢
  simp [h]

-- ============================================================================
-- 10. Which of the viewer's titles For You asks neighbours for
-- ============================================================================

/-- A title the viewer liked and the interest (taste cluster) it belongs to. -/
structure Seed where
  interest : Nat
  id : Nat
deriving Repr, DecidableEq

/-- Each title with its place within its own interest. `seen` holds the interests of the titles before it. -/
def withTurn : List Seed → List Nat → List (Nat × Seed)
  | [], _ => []
  | s :: rest, seen => (seen.count s.interest, s) :: withTurn rest (s.interest :: seen)

def turnLe (a b : Nat × Seed) : Bool := decide (a.1 ≤ b.1)

/-- Up to `n` titles: every interest's first, then every interest's second, and so on. Within a turn the order
    given (the most watched first) is kept: the sort is stable. -/
def spread (n : Nat) (seeds : List Seed) : List (Nat × Seed) :=
  ((withTurn seeds []).mergeSort turnLe).take n

theorem withTurn_map (seeds : List Seed) (seen : List Nat) : (withTurn seeds seen).map (·.2) = seeds := by
  induction seeds generalizing seen with
  | nil => rfl
  | cons s rest ih => simp [withTurn, ih]

theorem spread_length (n : Nat) (seeds : List Seed) : (spread n seeds).length ≤ n := by
  simp only [spread, List.length_take]
  omega

/-- Nothing is asked about that isn't one of the viewer's own titles given to it. -/
theorem spread_from_seeds (n : Nat) (seeds : List Seed) (x : Nat × Seed) (h : x ∈ spread n seeds) :
    x.2 ∈ seeds := by
  have h1 := (List.mergeSort_perm (withTurn seeds []) turnLe).mem_iff.mp (List.mem_of_mem_take h)
  have h2 := List.mem_map_of_mem (f := (·.2)) h1
  rwa [withTurn_map] at h2

/-- No interest gets its next turn before every interest chosen later has had that turn: one long series or one
    heavy genre can't take all the places. -/
theorem spread_by_turn (n : Nat) (seeds : List Seed) :
    (spread n seeds).Pairwise (fun a b => a.1 ≤ b.1) := by
  have h := List.pairwise_mergeSort (le := turnLe)
    (fun a b c h1 h2 => by simp only [turnLe, decide_eq_true_eq] at *; omega)
    (fun a b => by simp only [turnLe, Bool.or_eq_true, decide_eq_true_eq]; omega)
    (withTurn seeds [])
  have h2 := h.sublist (List.take_sublist n _)
  exact h2.imp (fun hab => by simpa [turnLe] using hab)

theorem spread_nodup (n : Nat) (seeds : List Seed) (h : seeds.Nodup) :
    ((spread n seeds).map (·.2)).Nodup := by
  have hp : (((withTurn seeds []).mergeSort turnLe).map (·.2)).Perm ((withTurn seeds []).map (·.2)) :=
    (List.mergeSort_perm _ _).map _
  rw [withTurn_map] at hp
  exact (hp.nodup_iff.mpr h).sublist ((List.take_sublist n _).map _)

-- ============================================================================
-- 11. For You: multi-cluster taste-vector retrieval
-- ============================================================================

def FORYOU_MAX_SEEDS : Nat := 24
def FORYOU_MAX_NEG : Nat := 16
def FORYOU_MAX_CLUSTERS : Nat := 3
/-- Milli cosine below which a seed opens a new taste cluster (up to FORYOU_MAX_CLUSTERS). -/
def FORYOU_CLUSTER_FLOOR : Nat := 780
/-- Milli Rocchio negative repulsion weight (0.25) applied to disliked/dropped vectors. -/
def FORYOU_NEG_BETA_MILLI : Nat := 250
def FORYOU_TOP_K : Nat := 40
/-- Tower D top score cap in milli units (0.800) and rank half-life (12). -/
def FORYOU_TOWER_CAP : Nat := 800
def FORYOU_RANK_SCALE : Nat := 12

/-- For You taste vectors may be requested only with the switch on, for an adult profile, with at least one seed. -/
def maySendForYou (switchOn kids hasSeeds : Bool) : Bool :=
  switchOn && !kids && hasSeeds

theorem maySendForYou_no_kids (s h : Bool) : maySendForYou s true h = false := by
  cases s <;> cases h <;> rfl

theorem maySendForYou_off (k h : Bool) : maySendForYou false k h = false := by
  cases k <;> cases h <;> rfl

theorem maySendForYou_no_seeds (s k : Bool) : maySendForYou s k false = false := by
  cases s <;> cases k <;> rfl

/-- First argmax of a list of similarities: returns `(bestIdx, bestSim)` starting from index `idx`. -/
def bestSimAux : List Nat → Nat → Nat → Nat → Nat × Nat
  | [], _, bestIdx, bestSim => (bestIdx, bestSim)
  | s :: rest, idx, bestIdx, bestSim =>
      if s > bestSim then bestSimAux rest (idx + 1) idx s
      else bestSimAux rest (idx + 1) bestIdx bestSim

theorem bestSimAux_idx_lt : ∀ (xs : List Nat) (idx bi bs : Nat),
    bi < idx → (bestSimAux xs idx bi bs).1 < idx + xs.length
  | [], idx, bi, _, h => by simp [bestSimAux]; omega
  | s :: rest, idx, bi, bs, h => by
      simp only [bestSimAux, List.length_cons]
      split
      · have ih := bestSimAux_idx_lt rest (idx + 1) idx s (by omega)
        omega
      · have ih := bestSimAux_idx_lt rest (idx + 1) bi bs (by omega)
        omega

theorem bestSimAux_val_ge : ∀ (xs : List Nat) (idx bi bs : Nat),
    bs ≤ (bestSimAux xs idx bi bs).2
  | [], _, _, _ => Nat.le_refl _
  | s :: rest, idx, bi, bs => by
      simp only [bestSimAux]
      split
      · have ih := bestSimAux_val_ge rest (idx + 1) idx s
        omega
      · exact bestSimAux_val_ge rest (idx + 1) bi bs

theorem bestSimAux_val_lt_of_all_lt : ∀ (xs : List Nat) (idx bi bs bound : Nat),
    bs < bound → (∀ x ∈ xs, x < bound) → (bestSimAux xs idx bi bs).2 < bound
  | [], _, _, _, _, hbs, _ => hbs
  | s :: rest, idx, bi, bs, bound, hbs, hall => by
      simp only [bestSimAux]
      have hs : s < bound := hall s (by simp)
      have hrest : ∀ x ∈ rest, x < bound := fun x hx => hall x (by simp [hx])
      split
      · exact bestSimAux_val_lt_of_all_lt rest (idx + 1) idx s bound hs hrest
      · exact bestSimAux_val_lt_of_all_lt rest (idx + 1) bi bs bound hbs hrest

/-- Greedy cluster choice for one incoming seed against existing cluster centroids' milli-cosines. -/
def pickCluster (maxClusters floor : Nat) : List Nat → Nat
  | [] => 0
  | s :: rest =>
      let best := bestSimAux rest 1 0 s
      if best.2 ≥ floor then best.1
      else if rest.length + 1 < maxClusters then rest.length + 1
      else best.1

theorem pickCluster_bounded (maxClusters floor : Nat) (sims : List Nat)
    (hmax : maxClusters > 0) (hlen : sims.length ≤ maxClusters) :
    pickCluster maxClusters floor sims < maxClusters := by
  cases sims with
  | nil => simpa [pickCluster] using hmax
  | cons s rest =>
      simp only [pickCluster]
      have hbi : (bestSimAux rest 1 0 s).1 < 1 + rest.length := bestSimAux_idx_lt rest 1 0 s (by omega)
      simp only [List.length_cons] at hlen
      split
      · omega
      · split <;> omega

theorem pickCluster_le_len (maxClusters floor : Nat) (sims : List Nat) :
    pickCluster maxClusters floor sims ≤ sims.length := by
  cases sims with
  | nil => simp [pickCluster]
  | cons s rest =>
      simp only [pickCluster, List.length_cons]
      have hbi : (bestSimAux rest 1 0 s).1 < 1 + rest.length := bestSimAux_idx_lt rest 1 0 s (by omega)
      split
      · omega
      · split <;> omega

theorem pickCluster_splits_dissimilar (maxClusters floor : Nat) (sims : List Nat)
    (hroom : sims.length < maxClusters) (hlow : ∀ s ∈ sims, s < floor) :
    pickCluster maxClusters floor sims = sims.length := by
  cases sims with
  | nil => rfl
  | cons s rest =>
      simp only [pickCluster, List.length_cons] at *
      have hs : s < floor := hlow s (by simp)
      have hrest : ∀ x ∈ rest, x < floor := fun x hx => hlow x (by simp [hx])
      have hbest : (bestSimAux rest 1 0 s).2 < floor := bestSimAux_val_lt_of_all_lt rest 1 0 s floor hs hrest
      have hnot : ¬ (bestSimAux rest 1 0 s).2 ≥ floor := by omega
      simp [hnot, hroom]

/-- Tower D rank score in milli units (0..800), monotone non-increasing in 0-based rank. -/
def tasteRankScore (rank : Nat) : Nat :=
  (FORYOU_TOWER_CAP * FORYOU_RANK_SCALE) / (FORYOU_RANK_SCALE + rank)

def tasteCorroboration (rank : Nat) : Nat :=
  tasteRankScore rank / 4

theorem tasteRankScore_bounded (rank : Nat) : tasteRankScore rank ≤ FORYOU_TOWER_CAP := by
  unfold tasteRankScore FORYOU_TOWER_CAP FORYOU_RANK_SCALE
  have h : 12 ≤ 12 + rank := by omega
  have h1 : 800 * 12 / (12 + rank) ≤ 800 * 12 / 12 := Nat.div_le_div_left h (by omega)
  omega

theorem tasteRankScore_monotone {r1 r2 : Nat} (h : r1 ≤ r2) :
    tasteRankScore r2 ≤ tasteRankScore r1 := by
  unfold tasteRankScore FORYOU_TOWER_CAP FORYOU_RANK_SCALE
  exact Nat.div_le_div_left (by omega) (by omega)

theorem tasteCorroboration_bounded (rank : Nat) : tasteCorroboration rank ≤ FORYOU_TOWER_CAP / 4 := by
  unfold tasteCorroboration
  exact Nat.div_le_div_right (tasteRankScore_bounded rank)

/-- Every seed, negative title, and library exclusion stays strictly out of For You vector results. -/
def excludeForYou (excluded ranked : List Nat) : List Nat :=
  ranked.filter fun pk => !excluded.contains pk

theorem excludeForYou_disjoint (excluded ranked : List Nat) {pk : Nat}
    (h : pk ∈ excludeForYou excluded ranked) : pk ∉ excluded := by
  simp only [excludeForYou, List.mem_filter, Bool.not_eq_true'] at h
  intro hmem
  have hc : excluded.contains pk = true := List.contains_iff_mem.mpr hmem
  rw [hc] at h
  cases h.2

-- ============================================================================
-- Cases for the JavaScript
-- ============================================================================

def jb (b : Bool) : String := if b then "true" else "false"
def jn (n : Option Nat) : String := match n with | some v => toString v | none => "null"
def jl (l : List Nat) : String := "[" ++ ",".intercalate (l.map toString) ++ "]"
def jarr (l : List String) : String := "[\n" ++ ",\n".intercalate l ++ "\n]"

def fuseInputs : List (List (List Nat)) := [
  [[], [], []],
  [[10, 12, 14], [], []],
  [[10, 12, 14], [14, 12, 10], []],
  [[10, 12, 14], [14, 12, 10], [12]],
  [[8, 6], [6, 8]],
  [[7, 5, 3], [3, 5, 7], [5, 3, 7]],
  [[2, 2, 4], [4]],
  [[100, 101, 102, 103], [103, 200], [200, 100, 300]],
  [List.range 60, (List.range 60).map (· + 30), [59, 89, 0]]]

def fuseCases : List String := fuseInputs.map fun lists =>
  s!"\{\"lists\":[{",".intercalate (lists.map jl)}],\"pks\":{jl ((fuse lists).map (·.pk))},\"scores\":{jl ((fuse lists).map (·.score))}}"

def hydrateCases : List String := Id.run do
  let ranked := [9, 3, 7, 1, 5, 11]
  let mut out := []
  for (good, gone) in [([9, 3, 7, 1, 5, 11], []), ([3, 1, 11], [9]), ([], [3]), ([7], [1, 5]), ([9, 7, 5], [3, 1, 11])] do
    for limit in [0, 1, 2, 24] do
      let live := fun pk => if gone.contains pk then none else some (LiveRow.mk (good.contains pk))
      out := out ++ [s!"\{\"ranked\":{jl ranked},\"good\":{jl good},\"gone\":{jl gone},\"limit\":{limit},\"page\":{jl (hydrate live limit ranked)}}"]
  return out

def outcomeName : Outcome → String
  | .hybrid => "hybrid" | .degraded => "degraded" | .unavailable => "unavailable"

def bools : List Bool := [false, true]

def outcomeCases : List String := Id.run do
  let mut out := []
  for e in bools do for u in bools do for b in bools do for m in bools do
    for v in bools do for k in bools do for r in bools do
      out := out ++ [s!"\{\"enabled\":{jb e},\"usable\":{jb u},\"budget\":{jb b},\"embedded\":{jb m},\"vector\":{jb v},\"keyword\":{jb k},\"rows\":{jb r},\"outcome\":\"{outcomeName (outcome e u b m v k r)}\"}"]
  return out

def workName : Work → String
  | .embed => "embed" | .keep => "keep" | .delete => "delete" | .nothing => "nothing"

def workCases : List String := Id.run do
  let mut out := []
  for w in [none, some 1, some 2] do for h in [none, some 1, some 2] do
    out := out ++ [s!"\{\"want\":{jn w},\"have\":{jn h},\"work\":\"{workName (work w h)}\"}"]
  return out

def activateCases : List String := Id.run do
  let mut out := []
  for a in bools do for b in bools do for c in bools do for d in bools do for cov in [0, 899, 900, 1000] do
    out := out ++ [s!"\{\"countsMatch\":{jb a},\"samplesFound\":{jb b},\"deletedGone\":{jb c},\"selfFirst\":{jb d},\"coverageMilli\":{cov},\"ok\":{jb (mayActivate ⟨a, b, c, d, cov⟩)}}"]
  return out

def sendCases : List String := Id.run do
  let mut out := []
  for a in bools do for b in bools do for c in bools do for d in bools do for e in bools do for f in bools do
    out := out ++ [s!"\{\"switchOn\":{jb a},\"custom\":{jb b},\"consented\":{jb c},\"kids\":{jb d},\"defaultSort\":{jb e},\"hasText\":{jb f},\"send\":{jb (maySend a b c d e f)}}"]
  return out

def simCases : List String :=
  [none, some 0, some 759, some 760, some 761, some 801, some 850, some 897, some 999, some 1000, some 1001].map fun c =>
    s!"\{\"cosine\":{jn c},\"sim\":{semanticSim c},\"weight\":{semanticWeight (semanticSim c)}}"

def morePromoteInputs : List MoreSignalInput := [
  -- Seven Havens: catalog Creator + same stem on series -> collection + maker, remake=false
  ⟨true, false, false, false, false, true, true, false, 530, 891, false⟩,
  -- Avatar 2024 live-action remake: exact title + catalog/semantic corroboration -> remake=true, collection=false
  ⟨true, false, false, false, false, false, true, true, 335, 897, false⟩,
  -- Unrelated same-stem series without maker/showrunner -> no collection, no remake
  ⟨true, false, false, false, false, false, true, false, 200, 700, false⟩,
  -- Uncorroborated same-exact-title collision -> no remake
  ⟨true, false, false, false, false, false, true, true, 299, 849, false⟩,
  -- Explicit AniList/catalog relation (e.g. sequel/spin_off) -> collection=true, remake=false
  ⟨true, false, false, false, true, false, false, true, 400, 0, false⟩,
  -- Movie same-stem + same-director without TMDB collection -> maker=true, collection=false (movies use TMDB collections)
  ⟨false, false, true, false, false, false, true, false, 400, 0, false⟩,
  -- Exact-title remake corroborated only by TMDB recs/similar -> remake=true
  ⟨false, false, false, false, false, false, true, true, 0, 0, true⟩,
  -- Showrunner + same stem on series -> collection=true
  ⟨true, false, false, true, false, false, true, false, 0, 0, false⟩]

def morePromoteCases : List String := morePromoteInputs.map fun i =>
  let o := promoteMoreSignals i
  s!"\{\"isSeries\":{jb i.isSeries},\"hasCollection\":{jb i.hasCollection},\"hasMaker\":{jb i.hasMaker},\"hasShowrunner\":{jb i.hasShowrunner},\"hasCatalogRel\":{jb i.hasCatalogRel},\"hasCatalogMaker\":{jb i.hasCatalogMaker},\"sameStem\":{jb i.sameStem},\"sameExactTitle\":{jb i.sameExactTitle},\"catalogSim\":{i.catalogSim},\"semanticSim\":{i.semanticSim},\"hasTmdbRecOrSim\":{jb i.hasTmdbRecOrSim},\"collection\":{jb o.collection},\"maker\":{jb o.maker},\"remake\":{jb o.remake}}"

def fitCases : List String := ([none] ++ (List.range 61).map fun n => some (n + 1)).map fun r =>
  s!"\{\"rank\":{jn r},\"fit\":{vectorFit r}}"

def leadInputs : List (Nat × List Nat × List Nat) := [
  (2, [], [1, 2, 3]),
  (0, [3], [1, 2, 3]),
  (2, [3, 2, 1], [1, 2, 3]),
  (2, [9, 3, 8, 1], [1, 2, 3, 4]),
  (5, [4, 2], [1, 2, 3, 4]),
  (3, [7], [])]

def leadCases : List String := leadInputs.map fun (half, described, pool) =>
  s!"\{\"half\":{half},\"described\":{jl described},\"pool\":{jl pool},\"out\":{jl (leadWith half described pool)}}"

def spreadInputs : List (Nat × List (Nat × Nat)) := [
  (6, []),
  (0, [(0, 1)]),
  (3, [(0, 1), (0, 2), (0, 3), (0, 4)]),
  (3, [(0, 1), (0, 2), (0, 3), (1, 4)]),
  (6, [(0, 1), (0, 2), (1, 3), (0, 4), (2, 5), (1, 6), (0, 7), (3, 8)]),
  (9, [(2, 1), (1, 2), (2, 3)])]

def spreadCases : List String := spreadInputs.map fun (n, seeds) =>
  s!"\{\"n\":{n},\"interests\":{jl (seeds.map (·.1))},\"ids\":{jl (seeds.map (·.2))},\"out\":{jl ((spread n (seeds.map fun (g, i) => ⟨g, i⟩)).map (·.2.id))}}"

def spendCases : List String := [(0, 0), (0, 1), (1, 1), (4, 5), (5, 5), (6, 5)].map fun (u, c) =>
  s!"\{\"used\":{u},\"cap\":{c},\"next\":{jn (spend u c)}}"

def forYouSendCases : List String := Id.run do
  let mut out := []
  for s in bools do for k in bools do for h in bools do
    out := out ++ [s!"\{\"switchOn\":{jb s},\"kids\":{jb k},\"hasSeeds\":{jb h},\"send\":{jb (maySendForYou s k h)}}"]
  return out

def forYouClusterInputs : List (List Nat) := [
  [],
  [779],
  [780],
  [700, 720],
  [700, 810],
  [850, 850],
  [700, 710, 720],
  [700, 790, 720],
  [600, 750, 750]]

def forYouClusterCases : List String := forYouClusterInputs.map fun sims =>
  s!"\{\"sims\":{jl sims},\"cluster\":{pickCluster FORYOU_MAX_CLUSTERS FORYOU_CLUSTER_FLOOR sims}}"

def forYouRankCases : List String := [0, 1, 5, 11, 12, 24, 39].map fun r =>
  s!"\{\"rank\":{r},\"score\":{tasteRankScore r},\"bonus\":{tasteCorroboration r}}"

def forYouExcludeInputs : List (List Nat × List Nat) := [
  ([], [1, 2, 3]),
  ([2], [1, 2, 3]),
  ([1, 2, 3], [1, 2, 3]),
  ([2, 4, 5, 1], [1, 2, 3, 4, 5]),
  ([9, 10], [3, 1, 2])]

def forYouExcludeCases : List String := forYouExcludeInputs.map fun (excl, ranked) =>
  s!"\{\"excluded\":{jl excl},\"ranked\":{jl ranked},\"out\":{jl (excludeForYou excl ranked)}}"

def main : IO Unit :=
  IO.println s!"\{\"spec\":\"vera/proofs/CatalogVectorSpec.lean\",\n\"fuse\":{jarr fuseCases},\n\"hydrate\":{jarr hydrateCases},\n\"outcome\":{jarr outcomeCases},\n\"work\":{jarr workCases},\n\"activate\":{jarr activateCases},\n\"send\":{jarr sendCases},\n\"sim\":{jarr simCases},\n\"morePromote\":{jarr morePromoteCases},\n\"fit\":{jarr fitCases},\n\"lead\":{jarr leadCases},\n\"spread\":{jarr spreadCases},\n\"spend\":{jarr spendCases},\n\"forYouSend\":{jarr forYouSendCases},\n\"forYouCluster\":{jarr forYouClusterCases},\n\"forYouRank\":{jarr forYouRankCases},\n\"forYouExclude\":{jarr forYouExcludeCases}}"

-- A pending upload cannot be skipped as a verified signature. On retry it
-- must either pass readback or be sent again.
inductive Upload where
  | missing | pending | verified
  deriving DecidableEq

def afterReadback (ok : Bool) : Upload :=
  if ok then .verified else .missing

-- Invalidate before sending. With a lost response the signature stays
-- unknown and must be rewritten, even when the input reverts.
def afterSend (ack : Option Nat) : Upload :=
  if ack.isSome then .pending else .missing

theorem no_ack_no_skip : afterSend none = .missing := rfl
theorem send_never_verifies (ack : Option Nat) : afterSend ack ≠ .verified := by
  cases ack <;> simp [afterSend]

def canReconcile (last : Option Nat) (processed : Nat) : Bool :=
  match last with
  | none => true
  | some id => id == processed

theorem retry_waits (id processed : Nat) (h : id ≠ processed) :
    canReconcile (some id) processed = false := by simp [canReconcile, h]

-- A failed resumed wait abandons both the receipt and every signature.
-- A delete with an uncertain outcome is as untrusted as a lost write.
def resumeSlot (timeout : Bool) (sig : Upload) : Option Nat × Upload :=
  (none, if timeout then .missing else sig)

theorem lost_mutation_rebuilds (sig : Upload) (processed : Nat) :
    canReconcile (resumeSlot true sig).1 processed = true ∧
      (resumeSlot true sig).2 = .missing := by exact ⟨rfl, rfl⟩

theorem uncertain_delete_untrusted : afterSend none ≠ .verified := by decide

theorem stale_retried : afterReadback false = .missing := rfl
theorem only_matching_verified (ok : Bool) :
    afterReadback ok = .verified ↔ ok = true := by cases ok <;> simp [afterReadback]

-- Even a replaced local store must consult the remote slot's inventory.
def shardWork (old fresh : Bool) : Bool := old || fresh
theorem obsolete_cleared : shardWork true false = true := rfl

def acceptEpoch (sent current : Nat) (rows : List Nat) : List Nat :=
  accept sent current rows
theorem revoked_dropped (sent later : Nat) (rows : List Nat) (h : sent < later) :
    acceptEpoch sent later rows = [] := accept_late sent later rows (Nat.ne_of_lt h)

-- Each media type always asks its first six seeds for ordinary neighbors.
-- The semantic flag is a subset of those requests. The two paths run in parallel.
def semanticSeeds (mixed : Bool) (xs : List Seed) :=
  spread (if mixed then 3 else 6) (xs.take 6)

theorem mixed_budget (films shows : List Seed) :
    (semanticSeeds true films).length + (semanticSeeds true shows).length ≤ 6 := by
  exact Nat.add_le_add (spread_length 3 (films.take 6)) (spread_length 3 (shows.take 6))

theorem single_budget (xs : List Seed) :
    (semanticSeeds false xs).length ≤ 6 := spread_length 6 (xs.take 6)

def interleave : List Nat → List Nat → List Nat
  | xs, [] => xs
  | [], ys => ys
  | x :: xs, y :: ys => x :: y :: interleave xs ys

theorem no_extension_same_order (base : List Nat) : interleave base [] = base := by
  cases base <;> rfl

-- REV 183: all three beta surfaces are enabled only on beta builds; release builds keep all three off.
def betaSurfaces (isBeta : Bool) : Bool × Bool × Bool := (isBeta, isBeta, isBeta)

theorem no_release_vectors : betaSurfaces false = (false, false, false) := rfl
theorem beta_has_for_you : (betaSurfaces true).2.2 = true := rfl

end CatalogVectorSpec

def main : IO Unit := CatalogVectorSpec.main
