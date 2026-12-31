/-!
# Series merge (REV 205)

Cinemeta keeps some franchises under one IMDb id (the "parent", e.g.
tt0106064 "Mighty Morphin Power Rangers", 31 seasons) while also listing
parts of it under their own ids (the "splits", e.g. tt0175059 "Power Rangers
Lost Galaxy", which is the parent's season 7). Vera hides a matched split in
Search and opens the parent's Title page on the split's season instead.

This spec fixes the core rule. The Kotlin object `VeraSeriesMerge` in
`tv/app/src/main/java/com/notdxbi/dxbi/tv/ranking/VeraSeriesMerge.kt` mirrors
it and `VeraSeriesMergeTest` checks the same cases on recorded Cinemeta answers.

* **Episode map** — candidate pairs `(split episode, parent episode)` (same
  release day; titles rank the candidates) are taken greedily in priority order,
  skipping a pair when either side is already used. The map is injective both
  ways for any candidate order: no split episode maps twice and no parent
  episode takes two. (The order itself, including its tie-breaks, lives in the
  Kotlin and is not part of this proof.)
* **Titles** — a title whose every word is a placeholder ("Episode dated
  4 March 2021", "Episode 12", "Chapter 3", a bare date) counts as no title, so
  it can never confirm a pair.
* **Verdict** — a split is accepted only when the thresholds hold: at least
  `minMatched` episodes matched, at least 80% of the split's dated episodes
  matched, at least half its episodes dated, titles agree on at least half the
  matched pairs that both carry a title, titles confirm at least
  `minConfirmed` pairs and at least half of all matched pairs (same-day
  companion shows such as a daily show and its spin-off share release days but
  not titles), the parent is a different id and has more episodes.
* **Metadata choice** — the Title page takes the addon answer with the most
  episodes; ties go to the addon installed first.
* **Gap fill** — another addon's episode text, picture or date fills a field
  only where the chosen answer has none, and only in a season where both list
  the same number of episodes.
* **Late verdict** (REV 206) — which open players block replacing the split's
  page, a once-per-entry judgement that a recreated page reruns and a left page
  never does, and a rest wait scaled with the animator duration scale.
-/

namespace SeriesMerge

/-! ## Episode map -/

/-- A candidate pair is blocked when either of its episodes is already matched. -/
def taken (acc : List (Nat × Nat)) (p : Nat × Nat) : Bool :=
  acc.any (fun q => q.1 == p.1 || q.2 == p.2)

/-- Greedy matching over candidates in priority order. -/
def greedy : List (Nat × Nat) → List (Nat × Nat) → List (Nat × Nat)
  | acc, [] => acc
  | acc, p :: ps => if taken acc p then greedy acc ps else greedy (p :: acc) ps

def matchAll (cands : List (Nat × Nat)) : List (Nat × Nat) := greedy [] cands

theorem not_taken_fst {acc : List (Nat × Nat)} {p : Nat × Nat}
    (h : taken acc p = false) : p.1 ∉ acc.map Prod.fst := by
  intro hm
  simp only [List.mem_map] at hm
  obtain ⟨q, hq, he⟩ := hm
  simp [taken] at h
  have := h q.1 q.2 hq
  simp_all

theorem not_taken_snd {acc : List (Nat × Nat)} {p : Nat × Nat}
    (h : taken acc p = false) : p.2 ∉ acc.map Prod.snd := by
  intro hm
  simp only [List.mem_map] at hm
  obtain ⟨q, hq, he⟩ := hm
  simp [taken] at h
  have := h q.1 q.2 hq
  simp_all

/-- The greedy map stays injective on both sides. -/
theorem greedy_injective :
    ∀ (ps acc : List (Nat × Nat)),
      (acc.map Prod.fst).Nodup → (acc.map Prod.snd).Nodup →
      ((greedy acc ps).map Prod.fst).Nodup ∧ ((greedy acc ps).map Prod.snd).Nodup := by
  intro ps
  induction ps with
  | nil => intro acc h1 h2; exact ⟨h1, h2⟩
  | cons p ps ih =>
    intro acc h1 h2
    unfold greedy
    cases ht : taken acc p with
    | true => simpa using ih acc h1 h2
    | false =>
      simp only [Bool.false_eq_true, ite_false]
      apply ih
      · simp only [List.map_cons, List.nodup_cons]
        exact ⟨not_taken_fst ht, h1⟩
      · simp only [List.map_cons, List.nodup_cons]
        exact ⟨not_taken_snd ht, h2⟩

theorem matchAll_injective (cands : List (Nat × Nat)) :
    ((matchAll cands).map Prod.fst).Nodup ∧ ((matchAll cands).map Prod.snd).Nodup :=
  greedy_injective cands [] (by simp) (by simp)

/-- Every matched pair was a candidate (or already matched). -/
theorem greedy_sub :
    ∀ (ps acc : List (Nat × Nat)) (q : Nat × Nat),
      q ∈ greedy acc ps → q ∈ acc ∨ q ∈ ps := by
  intro ps
  induction ps with
  | nil => intro acc q h; exact Or.inl h
  | cons p ps ih =>
    intro acc q h
    unfold greedy at h
    cases ht : taken acc p with
    | true =>
      rw [ht] at h
      simp only [ite_true] at h
      rcases ih acc q h with h' | h'
      · exact Or.inl h'
      · exact Or.inr (List.mem_cons_of_mem p h')
    | false =>
      rw [ht] at h
      simp only [Bool.false_eq_true, ite_false] at h
      rcases ih (p :: acc) q h with h' | h'
      · rcases List.mem_cons.mp h' with he | he
        · exact Or.inr (he ▸ List.mem_cons_self)
        · exact Or.inl he
      · exact Or.inr (List.mem_cons_of_mem p h')

theorem matchAll_sub (cands : List (Nat × Nat)) (q : Nat × Nat)
    (h : q ∈ matchAll cands) : q ∈ cands := by
  rcases greedy_sub cands [] q h with h' | h'
  · simp at h'
  · exact h'

/-! ## Verdict -/

def minMatched : Nat := 4
def minConfirmed : Nat := 4

/-- What the matcher counted for one split against one parent candidate. -/
structure Counts where
  splitEps : Nat     -- the split's episodes
  dated : Nat        -- of those, with a release day
  matched : Nat      -- size of the injective map
  bothTitled : Nat   -- matched pairs where both carry a title
  confirmed : Nat    -- of those, titles agree
  parentEps : Nat    -- the parent's episodes
  sameId : Bool      -- parent and split are the same id
deriving Repr

def accepts (c : Counts) : Bool :=
  !c.sameId &&
    decide (minMatched ≤ c.matched) &&
    decide (c.dated * 4 ≤ c.matched * 5) &&
    decide (c.splitEps ≤ c.dated * 2) &&
    decide (c.bothTitled ≤ c.confirmed * 2) &&
    decide (minConfirmed ≤ c.confirmed) &&
    decide (c.matched ≤ c.confirmed * 2) &&
    decide (c.splitEps < c.parentEps)

/-- An accepted split always met every threshold. -/
theorem accepts_thresholds (c : Counts) (h : accepts c = true) :
    c.sameId = false ∧ minMatched ≤ c.matched ∧ c.dated * 4 ≤ c.matched * 5 ∧
      c.splitEps ≤ c.dated * 2 ∧ c.bothTitled ≤ c.confirmed * 2 ∧
      minConfirmed ≤ c.confirmed ∧ c.matched ≤ c.confirmed * 2 ∧ c.splitEps < c.parentEps := by
  simp only [accepts, Bool.and_eq_true, Bool.not_eq_true', decide_eq_true_eq] at h
  obtain ⟨⟨⟨⟨⟨⟨⟨h1, h2⟩, h3⟩, h4⟩, h5⟩, h6⟩, h7⟩, h8⟩ := h
  exact ⟨h1, h2, h3, h4, h5, h6, h7, h8⟩

/-- Fewer than `minMatched` matches is never a split, whatever else holds. -/
theorem few_matches_rejected (c : Counts) (h : c.matched < minMatched) :
    accepts c = false := by
  cases hc : accepts c with
  | false => rfl
  | true => have := accepts_thresholds c hc; omega

/-- Matching under 80% of the dated episodes is never a split. -/
theorem low_share_rejected (c : Counts) (h : c.matched * 5 < c.dated * 4) :
    accepts c = false := by
  cases hc : accepts c with
  | false => rfl
  | true => have := accepts_thresholds c hc; omega

/-- A show is never a split of itself. -/
theorem same_id_rejected (c : Counts) (h : c.sameId = true) : accepts c = false := by
  simp [accepts, h]

/-- Mostly undated splits are never accepted. -/
theorem undated_rejected (c : Counts) (h : c.dated * 2 < c.splitEps) :
    accepts c = false := by
  cases hc : accepts c with
  | false => rfl
  | true => have := accepts_thresholds c hc; omega

/-- Fewer than `minConfirmed` title-confirmed pairs is never a split. -/
theorem few_confirmed_rejected (c : Counts) (h : c.confirmed < minConfirmed) :
    accepts c = false := by
  cases hc : accepts c with
  | false => rfl
  | true => have := accepts_thresholds c hc; omega

/-- Titles must confirm at least half of the matched pairs, not only of the titled ones. -/
theorem mostly_unconfirmed_rejected (c : Counts) (h : c.confirmed * 2 < c.matched) :
    accepts c = false := by
  cases hc : accepts c with
  | false => rfl
  | true => have := accepts_thresholds c hc; omega

/-! ### Placeholder titles

A title is read as words; `generic` says which words carry nothing (the Kotlin
`isPlaceholderWord`: "episode", "dated", month names, digits, ordinals…). A
title made only of such words is no title. Proved for any `generic`. -/

def normWords (generic : String → Bool) (ws : List String) : Option (List String) :=
  if ws.all generic then none else some ws

/-- A title that survives has at least one real word, and keeps all its words. -/
theorem normWords_real (generic : String → Bool) (ws r : List String)
    (h : normWords generic ws = some r) : r = ws ∧ ∃ w ∈ r, generic w = false := by
  unfold normWords at h
  split at h
  · cases h
  · rename_i hall
    cases h
    refine ⟨rfl, ?_⟩
    have hf : ws.all generic = false := by simpa using hall
    obtain ⟨w, hw, hg⟩ := List.all_eq_false.mp hf
    exact ⟨w, hw, by simpa using hg⟩

/-- Only placeholder words (or none at all): no title. -/
theorem normWords_placeholder (generic : String → Bool) (ws : List String)
    (h : ∀ w ∈ ws, generic w = true) : normWords generic ws = none := by
  have : ws.all generic = true := List.all_eq_true.mpr h
  simp [normWords, this]

/-- A pair confirms only when both sides carry a title and they agree. -/
def confirms (agree : List String → List String → Bool) :
    Option (List String) → Option (List String) → Bool
  | some a, some b => agree a b
  | _, _ => false

def confirmedCount (agree : List String → List String → Bool)
    (pairs : List (Option (List String) × Option (List String))) : Nat :=
  pairs.countP (fun p => confirms agree p.1 p.2)

/-- A show whose matched titles are all placeholders confirms nothing... -/
theorem placeholders_confirm_nothing (agree : List String → List String → Bool)
    (pairs : List (Option (List String) × Option (List String)))
    (h : ∀ p ∈ pairs, p.1 = none) : confirmedCount agree pairs = 0 := by
  unfold confirmedCount
  rw [List.countP_eq_zero]
  intro p hp
  rw [h p hp]
  simp [confirms]

/-- ...so it is never a split, however many same-day episodes line up. -/
theorem placeholder_show_rejected (agree : List String → List String → Bool)
    (pairs : List (Option (List String) × Option (List String))) (c : Counts)
    (hc : c.confirmed = confirmedCount agree pairs) (h : ∀ p ∈ pairs, p.1 = none) :
    accepts c = false :=
  few_confirmed_rejected c (by rw [hc, placeholders_confirm_nothing agree pairs h]; decide)

/-- The Lost Galaxy case (recorded 2026-12-18): 11 of 11 matched, 10 titles agree. -/
example : accepts ⟨11, 11, 11, 11, 10, 1019, false⟩ = true := by decide
/-- Zeo 50/50, Samurai 45 matched with 44 confirmed, Pokémon Horizons 162 with 147. -/
example : accepts ⟨50, 50, 50, 50, 50, 1019, false⟩ = true := by decide
example : accepts ⟨46, 46, 45, 44, 44, 1019, false⟩ = true := by decide
example : accepts ⟨166, 166, 162, 162, 147, 1464, false⟩ = true := by decide
/-- Megaforce against the parent (recorded 2026-12-19): 33 of 42 dated episodes matched (< 80%). -/
example : accepts ⟨42, 42, 33, 33, 33, 1019, false⟩ = false := by decide
/-- A daily companion show: 250 same-day matches, every title a placeholder. -/
example : accepts ⟨250, 250, 250, 0, 0, 20000, false⟩ = false := by decide
/-- Three real titles among placeholders are not enough. -/
example : accepts ⟨250, 250, 250, 3, 3, 20000, false⟩ = false := by decide

/-! ## Metadata choice: most episodes, first installed on ties -/

/-- The count at index `j` (0 past the end). -/
def cnt : List Nat → Nat → Nat
  | [], _ => 0
  | c :: _, 0 => c
  | _ :: rest, j + 1 => cnt rest j

/-- Index of the largest count, the earliest one on ties. -/
def pick : List Nat → Nat
  | [] => 0
  | c :: rest => if c < cnt rest (pick rest) then pick rest + 1 else 0

/-- No addon lists more episodes than the chosen one. -/
theorem pick_max : ∀ (l : List Nat) (j : Nat), cnt l j ≤ cnt l (pick l) := by
  intro l
  induction l with
  | nil => intro j; simp [cnt]
  | cons c rest ih =>
    intro j
    by_cases hc : c < cnt rest (pick rest)
    · have hp : pick (c :: rest) = pick rest + 1 := by simp [pick, hc]
      rw [hp]
      cases j with
      | zero => simp only [cnt]; omega
      | succ j => simpa only [cnt] using ih j
    · have hp : pick (c :: rest) = 0 := by simp [pick, hc]
      rw [hp]
      cases j with
      | zero => simp [cnt]
      | succ j =>
        have := ih j
        simp only [cnt]
        omega

/-- Every addon before the chosen one lists strictly fewer episodes (stable ties). -/
theorem pick_first : ∀ (l : List Nat) (j : Nat), j < pick l → cnt l j < cnt l (pick l) := by
  intro l
  induction l with
  | nil => intro j h; simp [pick] at h
  | cons c rest ih =>
    intro j hj
    by_cases hc : c < cnt rest (pick rest)
    · have hp : pick (c :: rest) = pick rest + 1 := by simp [pick, hc]
      rw [hp] at hj ⊢
      cases j with
      | zero => simpa only [cnt] using hc
      | succ j => simpa only [cnt] using ih j (by omega)
    · have hp : pick (c :: rest) = 0 := by simp [pick, hc]
      rw [hp] at hj
      omega

theorem pick_lt (l : List Nat) (h : l ≠ []) : pick l < l.length := by
  induction l with
  | nil => exact absurd rfl h
  | cons c rest ih =>
    by_cases hc : c < cnt rest (pick rest)
    · have hp : pick (c :: rest) = pick rest + 1 := by simp [pick, hc]
      rw [hp, List.length_cons]
      cases rest with
      | nil => simp [cnt] at hc
      | cons d ds => have := ih (by simp); omega
    · have hp : pick (c :: rest) = 0 := by simp [pick, hc]
      rw [hp, List.length_cons]
      omega

example : pick [1019, 1023, 1023] = 1 := by decide

/-! ## Opening a split's episode on the parent

`parentVideoFor m start v`: where opening the split's episode `v` (`none`: the
show itself) lands on the parent's page. `m` is the episode map, read by first
match like `lookup` below; `start` is where the split begins on the parent. -/

def parentVideoFor (m : List (Nat × Nat)) (start : Nat) : Option Nat → Nat
  | none => start
  | some v => ((m.find? (fun e => e.1 == v)).map (·.2)).getD start

/-- It lands on the start or on a parent episode of the map. -/
theorem parentVideoFor_mem (m : List (Nat × Nat)) (start : Nat) (v : Option Nat) :
    parentVideoFor m start v = start ∨ ∃ e ∈ m, parentVideoFor m start v = e.2 := by
  cases v with
  | none => exact Or.inl rfl
  | some v =>
    simp only [parentVideoFor]
    cases hf : m.find? (fun e => e.1 == v) with
    | none => exact Or.inl rfl
    | some e => exact Or.inr ⟨e, List.mem_of_find?_eq_some hf, rfl⟩

/-- With a map whose split side has no repeats (as `matchAll` gives), a matched
split episode lands exactly on its own parent episode. -/
theorem parentVideoFor_matched : ∀ (m : List (Nat × Nat)) (start i j : Nat),
    (m.map Prod.fst).Nodup → (i, j) ∈ m → parentVideoFor m start (some i) = j := by
  intro m
  induction m with
  | nil => intro start i j _ h; simp at h
  | cons e es ih =>
    intro start i j hnd h
    simp only [List.map_cons, List.nodup_cons] at hnd
    rcases List.mem_cons.mp h with he | he
    · subst he; simp [parentVideoFor]
    · have hne : e.1 ≠ i := by
        intro hei
        exact hnd.1 (hei ▸ List.mem_map_of_mem (f := Prod.fst) he)
      have := ih start i j hnd.2 he
      simpa [parentVideoFor, List.find?_cons, hne] using this

theorem matchAll_parentVideoFor (cands : List (Nat × Nat)) (start i j : Nat)
    (h : (i, j) ∈ matchAll cands) : parentVideoFor (matchAll cands) start (some i) = j :=
  parentVideoFor_matched _ start i j (matchAll_injective cands).1 h

/-- The Search label of a merged card: the parent season only, never the split's name. -/
def searchLabel (season : Nat) : String := "Season " ++ toString season

example : searchLabel 7 = "Season 7" := by decide

/-! ## Gap fill -/

/-- One field: the chosen addon's value stays; another's only fills a blank. -/
def fillField {α : Type} (mine theirs : Option α) : Option α :=
  match mine with
  | some v => some v
  | none => theirs

/-- The other addon's value for episode `n` of this season. -/
def lookup {α : Type} (n : Nat) (theirs : List (Nat × Option α)) : Option α :=
  (theirs.find? (fun e => e.1 == n)).bind (·.2)

/-- One season, episodes keyed by number: filled only when both list as many. -/
def fillSeason {α : Type} (mine theirs : List (Nat × Option α)) : List (Nat × Option α) :=
  if mine.length = theirs.length then
    mine.map (fun e => (e.1, fillField e.2 (lookup e.1 theirs)))
  else mine

theorem fillField_keeps {α : Type} (v : α) (theirs : Option α) :
    fillField (some v) theirs = some v := rfl

/-- A season whose counts differ is left exactly as it was. -/
theorem unequal_unchanged {α : Type} (mine theirs : List (Nat × Option α))
    (h : mine.length ≠ theirs.length) : fillSeason mine theirs = mine := by
  simp [fillSeason, h]

/-- Filling keeps every episode number and the season's length. -/
theorem fill_keys {α : Type} (mine theirs : List (Nat × Option α)) :
    (fillSeason mine theirs).map Prod.fst = mine.map Prod.fst := by
  unfold fillSeason
  split
  · simp [Function.comp_def]
  · rfl

/-- Two entries for one episode number: the first one fills (Kotlin `putIfAbsent`). -/
theorem lookup_first {α : Type} (n : Nat) (a b : Option α) (rest : List (Nat × Option α)) :
    lookup n ((n, a) :: (n, b) :: rest) = a := by
  simp [lookup]

/-- Filling never overwrites a value the chosen addon has. -/
theorem fill_never_overwrites {α : Type} (mine theirs : List (Nat × Option α))
    (i : Nat) (n : Nat) (v : α) (h : mine[i]? = some (n, some v)) :
    (fillSeason mine theirs)[i]? = some (n, some v) := by
  unfold fillSeason
  split
  · simp [h, fillField]
  · exact h

/-! ## Search collapse

`par x` is the parent a search result `x` was matched to (`none`: not a split).
Each result stands for its key: its parent when it is a split, else itself. The
collapse walks the results in rank order and keeps each key once, at its first
(best) rank, so every split gives way to its parent and all splits of one parent
become one entry. -/

def keyOf (par : Nat → Option Nat) (x : Nat) : Nat := (par x).getD x

def collapseGo (par : Nat → Option Nat) : List Nat → List Nat → List Nat
  | _, [] => []
  | seen, x :: xs =>
    if keyOf par x ∈ seen then collapseGo par seen xs
    else keyOf par x :: collapseGo par (keyOf par x :: seen) xs

def collapse (par : Nat → Option Nat) (ids : List Nat) : List Nat := collapseGo par [] ids

theorem collapseGo_fresh (par : Nat → Option Nat) :
    ∀ (xs seen : List Nat) (k : Nat), k ∈ collapseGo par seen xs → k ∉ seen := by
  intro xs
  induction xs with
  | nil => intro seen k h; simp [collapseGo] at h
  | cons x xs ih =>
    intro seen k h
    unfold collapseGo at h
    split at h
    · exact ih seen k h
    · rcases List.mem_cons.mp h with he | he
      · subst he; assumption
      · have := ih _ k he
        intro hk; exact this (List.mem_cons_of_mem _ hk)

/-- Each merged show appears once. -/
theorem collapseGo_nodup (par : Nat → Option Nat) :
    ∀ (xs seen : List Nat), (collapseGo par seen xs).Nodup := by
  intro xs
  induction xs with
  | nil => intro seen; simp [collapseGo]
  | cons x xs ih =>
    intro seen
    unfold collapseGo
    split
    · exact ih seen
    · refine List.nodup_cons.mpr ⟨?_, ih _⟩
      intro hm
      exact collapseGo_fresh par xs _ _ hm List.mem_cons_self

theorem collapse_nodup (par : Nat → Option Nat) (ids : List Nat) :
    (collapse par ids).Nodup := collapseGo_nodup par ids []

/-- Nothing is lost: an entry shows exactly for every key some result stands for. -/
theorem collapseGo_mem (par : Nat → Option Nat) :
    ∀ (xs seen : List Nat) (k : Nat),
      k ∈ collapseGo par seen xs ↔ k ∉ seen ∧ ∃ x ∈ xs, keyOf par x = k := by
  intro xs
  induction xs with
  | nil => intro seen k; simp [collapseGo]
  | cons x xs ih =>
    intro seen k
    unfold collapseGo
    split
    · rename_i hs
      rw [ih]
      constructor
      · rintro ⟨h1, y, hy, hk⟩; exact ⟨h1, y, List.mem_cons_of_mem _ hy, hk⟩
      · rintro ⟨h1, y, hy, hk⟩
        refine ⟨h1, ?_⟩
        rcases List.mem_cons.mp hy with he | he
        · subst he; subst hk; exact absurd hs h1
        · exact ⟨y, he, hk⟩
    · rename_i hs
      rw [List.mem_cons, ih]
      constructor
      · rintro (he | ⟨h1, y, hy, hk⟩)
        · subst he; exact ⟨hs, x, List.mem_cons_self, rfl⟩
        · exact ⟨fun h => h1 (List.mem_cons_of_mem _ h), y, List.mem_cons_of_mem _ hy, hk⟩
      · rintro ⟨h1, y, hy, hk⟩
        by_cases hkx : k = keyOf par x
        · exact Or.inl hkx
        · right
          refine ⟨?_, ?_⟩
          · intro hm
            rcases List.mem_cons.mp hm with he | he
            · exact hkx he
            · exact h1 he
          · rcases List.mem_cons.mp hy with he | he
            · subst he; exact absurd hk.symm hkx
            · exact ⟨y, he, hk⟩

/-- An entry shows for exactly the keys the results stand for: no result is lost,
and a matched split shows only through its parent. -/
theorem collapse_mem (par : Nat → Option Nat) (ids : List Nat) (k : Nat) :
    k ∈ collapse par ids ↔ ∃ x ∈ ids, keyOf par x = k := by
  rw [collapse, collapseGo_mem]; simp

/-- Ranks keep their order: the entries are the results' keys with repeats dropped. -/
theorem collapseGo_sublist (par : Nat → Option Nat) :
    ∀ (xs seen : List Nat), (collapseGo par seen xs).Sublist (xs.map (keyOf par)) := by
  intro xs
  induction xs with
  | nil => intro seen; simp [collapseGo]
  | cons x xs ih =>
    intro seen
    unfold collapseGo
    split
    · exact (ih seen).cons _
    · exact (ih _).cons_cons _

theorem collapse_sublist (par : Nat → Option Nat) (ids : List Nat) :
    (collapse par ids).Sublist (ids.map (keyOf par)) := collapseGo_sublist par ids []

/-- The top result's show is the top entry (a split on top lifts its parent there). -/
theorem collapse_head (par : Nat → Option Nat) (x : Nat) (xs : List Nat) :
    (collapse par (x :: xs)).head? = some (keyOf par x) := by
  simp [collapse, collapseGo]

/-- Lost Galaxy (2) and Zeo (3) both split from 1, which ranked below them: one entry, on top. -/
example : collapse (fun x => if x = 2 ∨ x = 3 then some 1 else none) [2, 5, 3, 1] = [1, 5] := by decide

/-! ## A late verdict on the split's own page (REV 206)

A title page opened on a split whose verdict isn't known yet shows the split's
own page and judges it in the background. A split found in time replaces the
page with the merged show. Kotlin: `VeraNav.kt` (`veraSplitPlayerBlocks`,
`veraSplitMayReplace`, `veraSplitJudgeRuns`, `veraSplitLeftOnStart`,
`veraSplitLeftOnCancel`, `veraSplitRestWaitMs`), used in `PhoneApp.kt`.
REV 207 adds the sibling split, the cover and the start under another page.

* **Player** — an open player blocks the replacement when it is full screen,
  when it plays this split, its merged show or another split of that show
  (REV 207), or when what it plays isn't known. Another title's
  picture-in-picture window doesn't.
* **Once per entry** — the judgement is `pending` until it decides (replace,
  may not replace, or no split), then `done`. A run cancelled while the page is
  still on top (the activity recreated: destroyed while the app was away, or the process
  ended and restored) stays
  `pending` and runs again. A run cancelled after another page took the top
  marks the entry left, and a left entry never judges again, so coming back
  never replaces the page the viewer returned to. REV 207: another page taking
  the top while the run waits marks it left at once (`cover`), so coming back
  before the page left the screen doesn't replace it either (`mayReplace` needs
  the entry not left), and a start with another page on top marks it left.
* **Rest wait** — the wait for the page to finish sliding in scales with the
  animator duration scale (in tenths), between 1 s and 4 s. It always covers
  the 320 ms enter up to the 10x developer setting.
-/

/-- Whether an open player keeps a late verdict from replacing the page.
[playingParent] is the merged show the playing title is a split of, when known. -/
def playerBlocks (open_ pip : Bool) (playing playingParent : Option String) (split parent : String) : Bool :=
  open_ && (!pip || match playing with
    | none => true
    | some t => t == split || t == parent || playingParent == some parent)

def mayReplace (onTop left resumed starting blocks : Bool) : Bool :=
  onTop && !left && resumed && !starting && !blocks

theorem no_player_never_blocks (pip : Bool) (p pp : Option String) (s q : String) :
    playerBlocks false pip p pp s q = false := by simp [playerBlocks]

theorem full_screen_player_blocks (p pp : Option String) (s q : String) :
    playerBlocks true false p pp s q = true := by simp [playerBlocks]

theorem unknown_player_blocks (pip : Bool) (pp : Option String) (s q : String) :
    playerBlocks true pip none pp s q = true := by cases pip <;> simp [playerBlocks]

theorem this_split_in_pip_blocks (pp : Option String) (s q : String) :
    playerBlocks true true (some s) pp s q = true := by simp [playerBlocks]

theorem merged_show_in_pip_blocks (pp : Option String) (s q : String) :
    playerBlocks true true (some q) pp s q = true := by simp [playerBlocks]

/-- REV 207: a sibling split of the same show in picture-in-picture blocks. -/
theorem sibling_split_in_pip_blocks (t s q : String) :
    playerBlocks true true (some t) (some q) s q = true := by simp [playerBlocks]

theorem other_title_in_pip_lets_through (t s q : String) (pp : Option String)
    (hs : t ≠ s) (hq : t ≠ q) (hp : pp ≠ some q) :
    playerBlocks true true (some t) pp s q = false := by simp [playerBlocks, hs, hq, hp]

/-- Replacing needs every condition: any one failing keeps the page. -/
theorem mayReplace_iff (a l b c d : Bool) :
    mayReplace a l b c d = true ↔ a = true ∧ l = false ∧ b = true ∧ c = false ∧ d = false := by
  cases a <;> cases l <;> cases b <;> cases c <;> cases d <;> simp [mayReplace]

/-- REV 207: a left entry is never replaced, even back on top and resumed. -/
theorem left_never_replaces (a b c d : Bool) : mayReplace a true b c d = false := by
  simp [mayReplace]

inductive Judge where
  | pending
  | done
  deriving DecidableEq, Repr

/-- Whether a (re)started judgement runs. -/
def judgeRuns (j : Judge) (left onTop : Bool) : Bool :=
  j == Judge.pending && !left && onTop

/-- A cancelled run marks the entry left when another page is on top. -/
def leftOnCancel (onTopAtCancel : Bool) : Bool := !onTopAtCancel

/-- REV 207: a start with another page on top marks the entry left. -/
def leftOnStart (onTop : Bool) : Bool := !onTop

structure JState where
  judge : Judge
  left : Bool

inductive JEv where
  /-- the page's effect (re)starts, with the page on top or not -/
  | start (onTop : Bool)
  /-- the run decided: replaced, may not replace, or not a split -/
  | decide
  /-- the run was cancelled, with the page on top at that moment or not -/
  | cancel (onTop : Bool)
  /-- REV 207: another page took the top while the run waits (seen live, no cancel needed) -/
  | cover

def jstep (s : JState) : JEv → JState
  | .start onTop => if s.left then { s with judge := .done } else { s with left := leftOnStart onTop }
  | .decide => { s with judge := .done }
  | .cancel onTop => { s with left := s.left || leftOnCancel onTop }
  | .cover => { s with left := true }

/-- Whether any start in [evs] runs a judgement, from [s]. -/
def anyRun : JState → List JEv → Bool
  | _, [] => false
  | s, e :: es =>
    (match e with
      | .start onTop => judgeRuns s.judge s.left onTop
      | _ => false) || anyRun (jstep s e) es

theorem done_never_runs (l t : Bool) : judgeRuns .done l t = false := by
  simp [judgeRuns]

theorem left_never_runs (j : Judge) (t : Bool) : judgeRuns j true t = false := by
  simp [judgeRuns]

theorem left_stays (s : JState) (e : JEv) (h : s.left = true) : (jstep s e).left = true := by
  cases e <;> simp [jstep, h]

theorem done_stays (s : JState) (e : JEv) (h : s.judge = .done) : (jstep s e).judge = .done := by
  cases e
  · simp only [jstep]; split <;> simp [h]
  · simp [jstep]
  · simp [jstep, h]
  · simp [jstep, h]

/-- Once left, no later restart judges again, whatever follows. -/
theorem left_never_judges_again : ∀ (evs : List JEv) (s : JState), s.left = true → anyRun s evs = false
  | [], _, _ => rfl
  | e :: es, s, h => by
    have ih := left_never_judges_again es (jstep s e) (left_stays s e h)
    cases e <;> simp [anyRun, ih, judgeRuns, h]

/-- Once decided, no later restart judges again, whatever follows. -/
theorem done_never_judges_again : ∀ (evs : List JEv) (s : JState), s.judge = .done → anyRun s evs = false
  | [], _, _ => rfl
  | e :: es, s, h => by
    have ih := done_never_judges_again es (jstep s e) (done_stays s e h)
    cases e <;> simp [anyRun, ih, judgeRuns, h]

/-- Leaving during the wait (another page on top when cancelled): coming back never judges. -/
theorem leaving_then_returning_never_judges (s : JState) (evs : List JEv) :
    anyRun (jstep s (.cancel false)) evs = false :=
  left_never_judges_again evs _ (by simp [jstep, leftOnCancel])

/-- Recreated during the wait (still on top when cancelled): the restarted page judges again. -/
theorem recreation_judges_again :
    anyRun (jstep ⟨.pending, false⟩ (.cancel true)) [.start true] = true := by
  decide

/-- REV 207: another page covering the waiting run, then Back (even before the page
left the screen, so no cancel): it never judges again and is never replaced. -/
theorem covered_then_returning_never_judges (s : JState) (evs : List JEv) :
    anyRun (jstep s .cover) evs = false :=
  left_never_judges_again evs _ (by simp [jstep])

theorem covered_never_replaces (s : JState) (b c d : Bool) :
    mayReplace true (jstep s .cover).left b c d = false := by
  simp [jstep, mayReplace]

/-- REV 207: a page started under another never judges when it comes on top later. -/
theorem started_under_never_judges (evs : List JEv) :
    anyRun ⟨.pending, false⟩ (.start false :: evs) = false := by
  simp only [anyRun, judgeRuns, Bool.and_false, Bool.false_or]
  exact left_never_judges_again evs _ (by simp [jstep, leftOnStart])

def restBase : Nat := 1000
def restCap : Nat := 8000
/-- The longest a title page is held entering: `HOLD` in VeraTitlePage.kt -/
def titleEnter : Nat := 720

/-- The rest wait for an animator duration scale of [tenths] / 10. -/
def restWait (tenths : Nat) : Nat := min restCap (max restBase (restBase * tenths / 10))

theorem restWait_bounds (t : Nat) : restBase ≤ restWait t ∧ restWait t ≤ restCap := by
  simp only [restWait, restBase, restCap]; omega

theorem restWait_mono (a b : Nat) (h : a ≤ b) : restWait a ≤ restWait b := by
  simp only [restWait, restBase, restCap]
  have : 1000 * a / 10 ≤ 1000 * b / 10 := Nat.div_le_div_right (Nat.mul_le_mul_left _ h)
  omega

/-- At normal speed (or animations off) it is the 1 s it always was. -/
theorem restWait_normal : restWait 10 = 1000 ∧ restWait 0 = 1000 := by decide

/-- The wait outlasts the title page's way in at every scale up to 10x. -/
theorem restWait_covers_enter (t : Nat) (h : t ≤ 100) : titleEnter * t / 10 < restWait t := by
  simp only [restWait, restBase, restCap, titleEnter]; omega


/-! ## One level (the watch diary's own list)

`vera/stats/series-merge-client.js` keeps for each show `none` (its own show) or the show it is a season of. A show that has
splits isn't judged, and one that is a split is nobody's parent. So a row is moved once and for all: what it is moved to is
never moved again, whatever order the shows are looked at in. -/

abbrev Merges := Nat → Option Nat

def isParent (m : Merges) (p : Nat) : Prop := ∃ x, m x = some p

/-- A verdict is kept: `p` a parent, or `none`. Neither a parent nor a split of it changes its place in the wrong way. -/
def mayKeep (m : Merges) (x : Nat) : Option Nat → Prop
  | none => True
  | some p => ¬ isParent m x ∧ m p = none ∧ x ≠ p

def keep (m : Merges) (x : Nat) (v : Option Nat) : Merges := fun y => if y = x then v else m y

def OneLevel (m : Merges) : Prop := ∀ x p, m x = some p → m p = none

theorem one_level_start : OneLevel (fun _ => none) := by intro x p h; cases h

theorem one_level (m : Merges) (x : Nat) (v : Option Nat) (h : OneLevel m) (hv : mayKeep m x v) :
    OneLevel (keep m x v) := by
  intro y p hy
  simp only [keep] at hy ⊢
  by_cases hyx : y = x
  · simp only [hyx, ite_true] at hy
    subst hy
    simp only [mayKeep] at hv
    have hp : p ≠ x := fun e => hv.2.2 e.symm
    simp [hp, hv.2.1]
  · simp only [hyx, ite_false] at hy
    by_cases hp : p = x
    · subst hp
      simp only [ite_true]
      cases v with
      | none => rfl
      | some q => exact absurd ⟨y, hy⟩ hv.1
    · simp only [hp, ite_false]
      exact h y p hy

/-- The show a row counts for. -/
def showOf (m : Merges) (x : Nat) : Nat := (m x).getD x

theorem moved_once (m : Merges) (h : OneLevel m) (x : Nat) : showOf m (showOf m x) = showOf m x := by
  simp only [showOf]
  cases hx : m x with
  | none => simp [hx]
  | some p => simp [h x p hx]

/-- Without the rule: 1 is a season of 2, then 2 of 3, and 1 stops halfway. -/
example : let m : Merges := keep (keep (fun _ => none) 1 (some 2)) 2 (some 3)
    showOf m 1 = 2 ∧ showOf m (showOf m 1) = 3 := by decide

/-! ### The same answer in every order

Three shows can be seasons of one another: 1 (the oldest) has all seasons, 2 the last two, 3 the last. Were 3 looked at first and
2 kept as its parent, 2 could never be merged into 1 any more. So the client judges a show that would take a split in first
(`rootOf`), and offers the split to the show that this one belongs to. Shows are numbered by their first year, and a parent is
always older. `cands x`: the shows with a fitting name, in the order they are tried; `fits x p`: whether `x` is a season of `p`.

This is for candidates that are the same each time. Another watched show, or a search that says something else, can add one. So
a show that has splits is looked at again too when its answer is due, and when it turns out to be a season of another show, its
splits are looked at again at once (`keep` drops their answers with it): the client ends up at `home` of the new candidates.
A candidate that is known as a split already is only judged by its whole show, without asking `fits x p`: that finds a season
whose name says nothing of the whole show, which a device that looks at it first finds when its answer is due. -/

def found (cands : Nat → List Nat) (fits : Nat → Nat → Bool) (x : Nat) : List Nat :=
  (cands x).filter fun p => decide (p < x) && fits x p

theorem older {cands : Nat → List Nat} {fits : Nat → Nat → Bool} {x p : Nat} (h : p ∈ found cands fits x) : p < x := by
  simp only [found, List.mem_filter, Bool.and_eq_true, decide_eq_true_eq] at h
  exact h.2.1

def home (cands : Nat → List Nat) (fits : Nat → Nat → Bool) (x : Nat) : Nat :=
  (((found cands fits x).attach.map fun p => home cands fits p.1).find? (fits x)).getD x
termination_by x
decreasing_by exact older p.2

theorem home_eq (cands : Nat → List Nat) (fits : Nat → Nat → Bool) (x : Nat) :
    home cands fits x = (((found cands fits x).map (home cands fits)).find? (fits x)).getD x := by
  rw [home, List.attach_map_val (f := home cands fits)]

/-- What is merged into a show stays there: that show is its own. -/
theorem home_of_home (cands : Nat → List Nat) (fits : Nat → Nat → Bool) (x : Nat) :
    home cands fits (home cands fits x) = home cands fits x := by
  induction x using Nat.strongRecOn with
  | ind x ih =>
    cases hf : ((found cands fits x).map (home cands fits)).find? (fits x) with
    | none =>
      have e : home cands fits x = x := by rw [home_eq, hf]; rfl
      rw [e, e]
    | some r =>
      have e : home cands fits x = r := by rw [home_eq, hf]; rfl
      obtain ⟨p, hp, hr⟩ := List.mem_map.mp (List.mem_of_find?_eq_some hf)
      rw [e, ← hr]
      exact ih p (older hp)

/-- What is known already is used, and what isn't is judged first. -/
def judged (cands : Nat → List Nat) (fits : Nat → Nat → Bool) (known : Nat → Option Nat) (x : Nat) : Nat :=
  (((found cands fits x).map fun p => (known p).getD (home cands fits p)).find? (fits x)).getD x

def look (cands : Nat → List Nat) (fits : Nat → Nat → Bool) (known : Nat → Option Nat) (x : Nat) : Nat → Option Nat :=
  fun y => if y = x then some (judged cands fits known x) else known y

def Right (cands : Nat → List Nat) (fits : Nat → Nat → Bool) (known : Nat → Option Nat) : Prop :=
  ∀ y v, known y = some v → v = home cands fits y

theorem judged_right (cands : Nat → List Nat) (fits : Nat → Nat → Bool) (known : Nat → Option Nat)
    (h : Right cands fits known) (x : Nat) : judged cands fits known x = home cands fits x := by
  have : (fun p => (known p).getD (home cands fits p)) = home cands fits := by
    funext p
    cases hk : known p with
    | none => rfl
    | some v => simpa using h p v hk
  rw [judged, this, ← home_eq]

/-- Whatever the shows are looked at in, and however often: each ends up where `home` says. -/
theorem any_order (cands : Nat → List Nat) (fits : Nat → Nat → Bool) (xs : List Nat) :
    ∀ known, Right cands fits known → Right cands fits (xs.foldl (look cands fits) known) := by
  induction xs with
  | nil => intro known h; exact h
  | cons x xs ih =>
    intro known h
    apply ih
    intro y v hv
    simp only [look] at hv
    split at hv
    · next e => subst e; simp only [Option.some.injEq] at hv; rw [← hv]; exact judged_right cands fits known h y
    · exact h y v hv

/-- The three shows above: 3 is merged into 1 also when it is the only one looked at, and 2 is the only one it finds. -/
example : home (fun x => if x = 3 then [2] else if x = 2 then [1] else []) (fun _ _ => true) 3 = 1 := by
  have one : home (fun x => if x = 3 then [2] else if x = 2 then [1] else []) (fun _ _ => true) 1 = 1 := by rw [home_eq]; rfl
  have two : home (fun x => if x = 3 then [2] else if x = 2 then [1] else []) (fun _ _ => true) 2 = 1 := by
    rw [home_eq]; simp [found, one]
  rw [home_eq]; simp [found, two]

end SeriesMerge
