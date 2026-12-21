-- Vera Mood v2 Formal Specification (Lean 4)
--
-- Proves core invariants of Mood v2 (vera/reco/moods.js, vera/reco/mood-sources.js,
-- vera/ai/moods.js, vera/search.js):
--   1. Kids safety dominance across TMDB Film, TMDB TV, AniList, sub-genres, seeds & edits
--   2. Exclusion precedence and unified fail-closed candidate eligibility gate
--   3. Vote-floor precedence for Hidden Gems (maxVotes) vs rating/rated floors
--   4. Multi-lens round-robin deduplication, consensus bonus bounds & cross-DB tag fit bounds
--   5. Backward-compatible v1 fallback, cap-12 insertion, edit preservation & cache-key sensitivity
--   7. Fit first: popularity and source order can never overturn one step of mood fit (relevance stage,
--      exact JS fractions; the diversity pass reorders only on unequal similarity)

import Init.Data.List.Perm

namespace Vera.MoodSpec

-- ============================================================================
-- 1. Genre, Keyword, Sub-genre & AniList Kids Safety Rules
-- ============================================================================

def kidsBannedFilmGenres : List Nat := [27, 53, 80, 10752, 10749]
def kidsBannedTvGenres   : List Nat := [10768, 80]

def isKidsBannedFilm (g : Nat) : Bool := g ∈ kidsBannedFilmGenres
def isKidsBannedTv   (g : Nat) : Bool := g ∈ kidsBannedTvGenres

inductive MediaKind where
  | movie
  | tv
  deriving DecidableEq, Repr

def kidsBannedFor : MediaKind → List Nat
  | .movie => kidsBannedFilmGenres
  | .tv    => kidsBannedTvGenres

def isKidsBannedFor (m : MediaKind) (g : Nat) : Bool :=
  g ∈ kidsBannedFor m

def anilistKidsBlockedGenres : List String :=
  ["Ecchi", "Hentai", "Horror", "Thriller", "Psychological"]

def anilistKidsBlockedTags : List String :=
  ["Gore", "Nudity", "Suicide", "Drugs", "Torture"]

def isAnilistKidsBlockedGenre (g : String) : Bool := g ∈ anilistKidsBlockedGenres
def isAnilistKidsBlockedTag   (t : String) : Bool := t ∈ anilistKidsBlockedTags

-- Helper: deduplicate preserving first occurrence (pure structural recursion)
def dedupAux [BEq α] (seen : List α) : List α → List α
  | [] => []
  | x :: xs =>
    if seen.any (· == x) then dedupAux seen xs
    else x :: dedupAux (x :: seen) xs

def dedup [BEq α] (xs : List α) : List α := dedupAux [] xs

theorem mem_dedupAux_iff [DecidableEq α] (seen xs : List α) (a : α) :
    a ∈ dedupAux seen xs ↔ a ∈ xs ∧ a ∉ seen := by
  induction xs generalizing seen with
  | nil => simp [dedupAux]
  | cons x xs ih =>
    simp only [dedupAux]
    by_cases hseen : seen.any (· == x) = true
    · simp only [hseen, ↓reduceIte, ih]
      have hx : x ∈ seen := by
        rcases List.any_eq_true.mp hseen with ⟨y, hy, hbeq⟩
        have hyeq : y = x := beq_iff_eq.mp hbeq
        exact hyeq ▸ hy
      constructor
      · intro ⟨hm, hns⟩; exact ⟨List.mem_cons_of_mem x hm, hns⟩
      · intro ⟨hm, hns⟩
        rcases List.mem_cons.mp hm with rfl | hrest
        · exact absurd hx hns
        · exact ⟨hrest, hns⟩
    · simp only [hseen, Bool.false_eq_true, ↓reduceIte, List.mem_cons, ih]
      have hnx : x ∉ seen := by
        intro hx
        apply hseen
        exact List.any_eq_true.mpr ⟨x, hx, by simp⟩
      constructor
      · intro h
        rcases h with rfl | ⟨hm, hns⟩
        · exact ⟨Or.inl rfl, hnx⟩
        · exact ⟨Or.inr hm, fun hs => hns (Or.inr hs)⟩
      · intro ⟨hm, hns⟩
        rcases hm with rfl | hrest
        · exact Or.inl rfl
        · by_cases hax : a = x
          · exact Or.inl hax
          · exact Or.inr ⟨hrest, fun hs => by
              rcases hs with rfl | hrests
              · exact hax rfl
              · exact hns hrests⟩

theorem mem_dedup_iff [DecidableEq α] (xs : List α) (a : α) :
    a ∈ dedup xs ↔ a ∈ xs := by
  simp [dedup, mem_dedupAux_iff]

theorem nodup_dedupAux [DecidableEq α] (seen xs : List α) : (dedupAux seen xs).Nodup := by
  induction xs generalizing seen with
  | nil => simp [dedupAux]
  | cons x xs ih =>
    simp only [dedupAux]
    split
    · exact ih seen
    · rw [List.nodup_cons]
      constructor
      · intro hmem
        have h := (mem_dedupAux_iff (x :: seen) xs x).mp hmem
        exact h.2 (List.mem_cons_self ..)
      · exact ih (x :: seen)

theorem nodup_dedup [DecidableEq α] (xs : List α) : (dedup xs).Nodup :=
  nodup_dedupAux [] xs

-- ============================================================================
-- 2. Mood Recipe Normalization, Exclusion Precedence & V1 Fallback
-- ============================================================================

structure SubgenreSpec where
  key       : String
  adultOnly : Bool
  filmGenres : List Nat := []
  deriving DecidableEq, Repr

structure SeedSpec where
  id        : Nat
  media     : MediaKind
  genreIds  : List Nat
  isAdult   : Bool
  deriving DecidableEq, Repr

structure RawMood where
  genres          : List Nat
  anyGenres       : List Nat
  tvGenres        : List Nat
  excludeGenres   : List Nat
  keywords        : List Nat
  excludeKeywords : List Nat
  subgenres       : List SubgenreSpec
  anilistGenres   : List String
  anilistTags     : List String
  seeds           : List SeedSpec
  length          : String
  obscurity       : String
  avoid           : String
  kidsSafe        : Bool
  movieOnly       : Bool := false
  deriving DecidableEq, Repr

def kidsSafeFilmFallback : List Nat := [16, 10751, 12]
def adultFilmFallback    : List Nat := [18, 9648, 35]
def safeFilmGenres : List Nat := [28, 12, 16, 35, 99, 18, 10751, 14, 36, 10402, 9648, 878, 37]

def tvGenre (g : Nat) : Option Nat := match g with
  | 28 | 12 => some 10759
  | 878 | 14 => some 10765
  | 10752 => some 10768
  | 16 | 35 | 80 | 99 | 18 | 10751 | 9648 | 37 | 10759 | 10762 | 10763 |
    10764 | 10765 | 10766 | 10767 | 10768 => some g
  | _ => none

def tvCousin (kids : Bool) : Nat → Nat
  | 53 | 27 => 9648
  | 10749 | 36 => 18
  | 10402 => 35
  | _ => if kids then 10751 else 18

def firstGenres (options : List (List Nat)) : List Nat :=
  (options.find? (fun gs => !gs.isEmpty)).getD []

theorem firstGenres_safe (options : List (List Nat)) (g : Nat)
    (h : ∀ gs ∈ options, g ∉ gs) : g ∉ firstGenres options := by
  induction options with
  | nil => simp [firstGenres]
  | cons gs rest ih =>
    by_cases he : gs.isEmpty
    · simpa [firstGenres, he] using ih (fun xs hx => h xs (by simp [hx]))
    · simpa [firstGenres, he] using h gs (by simp)

theorem firstGenres_nonempty (options : List (List Nat)) (gs : List Nat)
    (hm : gs ∈ options) (hne : gs ≠ []) : firstGenres options ≠ [] := by
  induction options with
  | nil => simp at hm
  | cons xs rest ih =>
    cases xs with
    | nil =>
      have hr : gs ∈ rest := by simpa [hne] using hm
      simpa [firstGenres] using ih hr
    | cons x xs => simp [firstGenres]

-- Adult seeds pass only on a non-kids viewer who opted in; kids always wins.
def seedAllowed (kids : Bool) (includeAdult : Bool := false) (s : SeedSpec) : Bool :=
  s.id > 0 &&
  (!s.isAdult || (!kids && includeAdult)) &&
  (!kids || (!s.genreIds.isEmpty && s.genreIds.all (fun g => !isKidsBannedFor s.media g)))

-- Built-in `kidsSafe` marks catalog visibility for kids profiles; it must NOT apply kids genre bans
-- to adult viewers browsing a built-in mood (e.g. Mind-bending). Custom moods keep sticky `kidsSafe`.
def effectiveKids (viewerKids isCustom moodKidsSafe : Bool) : Bool :=
  viewerKids || (isCustom && moodKidsSafe)

theorem effectiveKids_builtin_adult_is_false (moodKidsSafe : Bool) :
    effectiveKids false false moodKidsSafe = false := by
  simp [effectiveKids]

theorem effectiveKids_custom_sticky (viewerKids : Bool) :
    effectiveKids viewerKids true true = true := by
  simp [effectiveKids]

def tvExclusions (raw : RawMood) (kids : Bool) : List Nat :=
  let mapped := ((dedup raw.excludeGenres).take (if kids || raw.kidsSafe then 3 else 8)).filterMap tvGenre
  if kids || raw.kidsSafe then dedup (mapped ++ kidsBannedTvGenres) else dedup mapped

def finishTvGenres (allowed : Nat → Bool) (explicit : List Nat) (c : Nat) (need : Bool) : List Nat :=
  if need && allowed c then [c] else explicit

def normalizeMood (raw : RawMood) (kids : Bool) : RawMood :=
  let effKids := kids || raw.kidsSafe
  let exclusions := (dedup raw.excludeGenres).take (if effKids then 3 else 8)
  let exclFilm :=
    if effKids then dedup (kidsBannedFilmGenres ++ exclusions)
    else exclusions
  let exclTv := tvExclusions raw kids
  let exclKw := dedup raw.excludeKeywords
  let filmAllowed := fun g => !(g ∈ exclFilm) && (!effKids || !isKidsBannedFilm g)
  let tvAllowed := fun g => !(g ∈ exclTv) && (!effKids || !isKidsBannedTv g)
  let anchors := (dedup (raw.genres.filter filmAllowed)).take 2
  let subs := raw.subgenres.filter (fun sg => !effKids || !sg.adultOnly)
  let cleanSeeds := raw.seeds.filter (seedAllowed effKids)
  let filmOptions := [raw.anyGenres, anchors, subs.flatMap (·.filmGenres),
    (cleanSeeds.filter (·.media == .movie)).flatMap (·.genreIds),
    if effKids then kidsSafeFilmFallback else adultFilmFallback, safeFilmGenres]
  let posFilm := firstGenres (filmOptions.map (fun gs => (dedup (gs.filter filmAllowed)).take 4))
  let explicitTv := (dedup (raw.tvGenres.filter tvAllowed)).take 4
  let hasMappedTv := ((anchors ++ posFilm).filterMap tvGenre).any tvAllowed
  let cousin := tvCousin effKids (posFilm.headD 0)
  let posTv := finishTvGenres tvAllowed explicitTv cousin (!raw.movieOnly && explicitTv.isEmpty && !hasMappedTv)
  let posKw := dedup (raw.keywords.filter (fun k => !(k ∈ exclKw)))
  let alGenres := raw.anilistGenres.filter (fun g => !effKids || !isAnilistKidsBlockedGenre g)
  let alTags := raw.anilistTags.filter (fun t => !effKids || !isAnilistKidsBlockedTag t)
  { genres          := anchors
    anyGenres       := posFilm
    tvGenres        := posTv
    excludeGenres   := exclFilm
    keywords        := posKw
    excludeKeywords := exclKw
    subgenres       := subs
    anilistGenres   := alGenres
    anilistTags     := alTags
    seeds           := cleanSeeds
    length          := raw.length
    obscurity       := raw.obscurity
    avoid           := raw.avoid
    kidsSafe        := effKids
    movieOnly       := raw.movieOnly }

theorem filteredGenres_safe (allowed : Nat → Bool) (gs : List Nat) (n g : Nat)
    (h : allowed g = false) : g ∉ (dedup (gs.filter allowed)).take n := by
  intro hm
  have hd := List.mem_of_mem_take hm
  have hf := List.mem_filter.mp ((mem_dedup_iff _ g).mp hd)
  simp [h] at hf

theorem normalizeMood_anyGenres_safe (raw : RawMood) (kids : Bool) (g : Nat)
    (h : g ∈ (normalizeMood raw kids).excludeGenres ∨
      ((kids || raw.kidsSafe) = true ∧ isKidsBannedFilm g = true)) :
    g ∉ (normalizeMood raw kids).anyGenres := by
  dsimp only [normalizeMood] at h ⊢
  apply firstGenres_safe
  intro gs hm
  obtain ⟨src, _, rfl⟩ := List.mem_map.mp hm
  apply filteredGenres_safe
  rcases h with h | ⟨hk, hb⟩
  · simp only [h, decide_true, Bool.not_true, Bool.false_and]
  · simp only [hk, hb, Bool.not_true, Bool.or_false, Bool.and_false]

theorem normalizeMood_film_exclusion_wins (raw : RawMood) (kids : Bool) (g : Nat)
    (h : g ∈ (normalizeMood raw kids).excludeGenres) :
    g ∉ (normalizeMood raw kids).genres ∧ g ∉ (normalizeMood raw kids).anyGenres := by
  refine ⟨?_, normalizeMood_anyGenres_safe raw kids g (.inl h)⟩
  dsimp only [normalizeMood] at h ⊢
  apply filteredGenres_safe
  simp only [h, decide_true, Bool.not_true, Bool.false_and]

theorem normalizeMood_kids_no_adult_film_genres (raw : RawMood) (g : Nat)
    (hban : isKidsBannedFilm g = true) :
    g ∉ (normalizeMood raw true).anyGenres :=
  normalizeMood_anyGenres_safe raw true g (.inr ⟨by simp, hban⟩)

theorem normalizeMood_kids_no_adult_anchors (raw : RawMood) (g : Nat)
    (hban : isKidsBannedFilm g = true) :
    g ∉ (normalizeMood raw true).genres := by
  dsimp only [normalizeMood]
  apply filteredGenres_safe
  simp [hban]

theorem finishTvGenres_safe (allowed : Nat → Bool) (explicit : List Nat) (c g : Nat)
    (need : Bool) (hAllowed : allowed g = false) (hExplicit : g ∉ explicit) :
    g ∉ finishTvGenres allowed explicit c need := by
  unfold finishTvGenres
  split
  · rename_i hc
    intro hm
    have hg := List.mem_singleton.mp hm
    subst g
    simp [hAllowed] at hc
  · exact hExplicit

theorem normalizeMood_tv_exclusion_wins (raw : RawMood) (kids : Bool) (g : Nat)
    (h : g ∈ tvExclusions raw kids) : g ∉ (normalizeMood raw kids).tvGenres := by
  dsimp only [normalizeMood]
  apply finishTvGenres_safe
  · simp only [h, decide_true, Bool.not_true, Bool.false_and]
  · apply filteredGenres_safe
    simp only [h, decide_true, Bool.not_true, Bool.false_and]

theorem normalizeMood_kids_no_adult_tv_genres (raw : RawMood) (g : Nat)
    (hban : isKidsBannedTv g = true) :
    g ∉ (normalizeMood raw true).tvGenres := by
  apply normalizeMood_tv_exclusion_wins
  simp [tvExclusions, mem_dedup_iff, show g ∈ kidsBannedTvGenres from by
    simpa [isKidsBannedTv] using hban]

-- Film selection cannot use a TV cousin. Its inputs are film sources and film fallbacks.
theorem normalizeMood_movieOnly_same_film (raw : RawMood) (kids : Bool) :
    (normalizeMood { raw with movieOnly := true } kids).anyGenres =
    (normalizeMood { raw with movieOnly := false } kids).anyGenres := rfl

-- Proof 2.3: Kids mode ALWAYS includes all kids-banned film genres in excludeGenres
theorem normalizeMood_kids_enforces_without_genres (raw : RawMood) (g : Nat)
    (hban : isKidsBannedFilm g = true) :
    g ∈ (normalizeMood raw true).excludeGenres := by
  simp only [normalizeMood, Bool.true_or, ↓reduceIte]
  rw [mem_dedup_iff]
  simp only [List.mem_append]
  exact Or.inl (by simpa [isKidsBannedFilm] using hban)

-- Proof 2.4: Kids mode strips all adult-only subgenres, blocked AniList genres & tags, and unsafe seeds
theorem normalizeMood_kids_no_adult_subgenres (raw : RawMood) (sg : SubgenreSpec)
    (hadult : sg.adultOnly = true) :
    sg ∉ (normalizeMood raw true).subgenres := by
  simp [normalizeMood, hadult]

theorem normalizeMood_kids_no_blocked_anilist_genres (raw : RawMood) (g : String)
    (hblock : isAnilistKidsBlockedGenre g = true) :
    g ∉ (normalizeMood raw true).anilistGenres := by
  simp [normalizeMood, hblock]

theorem normalizeMood_kids_no_blocked_anilist_tags (raw : RawMood) (t : String)
    (hblock : isAnilistKidsBlockedTag t = true) :
    t ∉ (normalizeMood raw true).anilistTags := by
  simp [normalizeMood, hblock]

theorem normalizeMood_kids_seeds_safe (raw : RawMood) (s : SeedSpec)
    (hmem : s ∈ (normalizeMood raw true).seeds) :
    seedAllowed true false s = true := by
  simp only [normalizeMood, Bool.true_or, List.mem_filter] at hmem
  exact hmem.2

-- Proof 2.5: Editing a kidsSafe mood NEVER downgrades kidsSafe to false (even on adult profile)
theorem normalizeMood_never_downgrades_kidsSafe (raw : RawMood) (currentKids : Bool)
    (hsafe : raw.kidsSafe = true) :
    (normalizeMood raw currentKids).kidsSafe = true := by
  simp [normalizeMood, hsafe]

-- Proof 2.6: Exclusion precedence on keywords (no excluded keyword survives in keywords)
theorem normalizeMood_keyword_exclusion_wins (raw : RawMood) (kids : Bool) (k : Nat)
    (hexcl : k ∈ raw.excludeKeywords) :
    k ∉ (normalizeMood raw kids).keywords := by
  simp only [normalizeMood]
  intro hmem
  have h1 := (mem_dedup_iff _ k).mp hmem
  have h2 := List.mem_filter.mp h1
  have h3 : k ∈ dedup raw.excludeKeywords := (mem_dedup_iff _ k).mpr hexcl
  simp [h3] at h2

-- The fallback has thirteen distinct kids-safe genres and at most eight custom exclusions.
theorem normalizeMood_v1_nonempty_fallback (raw : RawMood) (kids : Bool) :
    (normalizeMood raw kids).anyGenres ≠ [] := by
  let effKids := kids || raw.kidsSafe
  let exclusions := (dedup raw.excludeGenres).take (if effKids then 3 else 8)
  let exclFilm := if effKids then dedup (kidsBannedFilmGenres ++ exclusions) else exclusions
  let allowed := fun g => !(g ∈ exclFilm) && (!effKids || !isKidsBannedFilm g)
  have hfilter : safeFilmGenres.filter allowed ≠ [] := by
    intro hnil
    have hsubset : safeFilmGenres ⊆ exclusions := by
      intro g hg
      have hsafe : isKidsBannedFilm g = false := by
        simp [safeFilmGenres] at hg
        rcases hg with h|h|h|h|h|h|h|h|h|h|h|h|h <;> subst g <;> decide
      by_cases hm : g ∈ exclusions
      · exact hm
      · exfalso
        have hb : g ∉ kidsBannedFilmGenres := by simpa [isKidsBannedFilm] using hsafe
        have ha : allowed g = true := by
          by_cases hk : effKids <;> simp [allowed, exclFilm, hk, mem_dedup_iff, hb, hm, hsafe]
        have hf := List.mem_filter.mpr ⟨hg, ha⟩
        simp [hnil] at hf
    have hlen := List.Nodup.length_le_of_subset (l₁ := safeFilmGenres) (by decide) hsubset
    have hmax : exclusions.length ≤ 8 := by
      simp only [exclusions, List.length_take]
      split <;> omega
    simp [safeFilmGenres] at hlen
    omega
  apply firstGenres_nonempty _ ((dedup (safeFilmGenres.filter allowed)).take 4)
  · apply List.mem_map.mpr
    exact ⟨safeFilmGenres, by simp, rfl⟩
  · cases hf : safeFilmGenres.filter allowed with
    | nil => exact (hfilter hf).elim
    | cons x xs => simp [dedup, dedupAux]

-- ============================================================================
-- 3. Unified Fail-Closed Candidate Eligibility Gate (All Sources + Cache)
-- ============================================================================

structure MoodCandidate where
  key             : String
  media           : MediaKind
  genreIds        : List Nat
  keywordIds      : List Nat
  kwAuthoritative : Bool -- true for TMDB Discover without_keywords or loaded tag/keyword metadata
  avoidMatched    : Bool -- true if title/overview/tags hit an explicit avoid token
  isAdult         : Bool
  watched         : Bool
  keepVerdict     : Option Bool -- some true = allowed, some false = rejected, none = unavailable/timed out
  deriving DecidableEq, Repr

structure GateRules where
  wantMedia       : Option MediaKind -- none = all, some .movie, some .tv
  kids            : Bool
  excludeGenres   : List Nat
  excludeKeywords : List Nat
  hideWatched     : Bool
  requireKeep     : Bool -- true whenever kids=true or hidden titles check applies
  requireGenres   : List Nat := [] -- the genres the viewer picked in the Mood's grid, as this media numbers them
  includeAdult    : Bool := false -- per-profile 18+ opt-in; ignored whenever kids = true
  deriving DecidableEq, Repr

-- Fail-closed gate:
--   - missing genreIds fail closed whenever kids=true or excludeGenres is non-empty
--   - missing authoritative keyword metadata fails closed whenever excludeKeywords is non-empty
--   - any explicit avoid term match is rejected
--   - when requireKeep is true, keepVerdict MUST be `some true` (none or some false -> rejected!)
def candidateEligible (c : MoodCandidate) (r : GateRules) : Bool :=
  let mediaOk := match r.wantMedia with
    | none => true
    | some wm => c.media == wm
  let adultOk := !c.isAdult || (!r.kids && r.includeAdult)
  let genresPresentOk := !(r.kids || !r.excludeGenres.isEmpty) || !c.genreIds.isEmpty
  let kidsGenreOk := !r.kids || c.genreIds.all (fun g => !isKidsBannedFor c.media g)
  let exclGenreOk := c.genreIds.all (fun g => !(g ∈ r.excludeGenres))
  let reqGenreOk := r.requireGenres.all (fun g => g ∈ c.genreIds)
  let exclKwOk := r.excludeKeywords.isEmpty || (c.kwAuthoritative && c.keywordIds.all (fun k => !(k ∈ r.excludeKeywords)))
  let avoidOk := !c.avoidMatched
  let watchOk := !r.hideWatched || !c.watched
  let keepOk := !r.requireKeep || (c.keepVerdict == some true)
  mediaOk && adultOk && genresPresentOk && kidsGenreOk && exclGenreOk && reqGenreOk && exclKwOk && avoidOk && watchOk && keepOk

theorem candidateEligible_rejects_adult (c : MoodCandidate) (r : GateRules)
    (ha : c.isAdult = true) (hoff : r.includeAdult = false) :
    candidateEligible c r = false := by
  simp [candidateEligible, ha, hoff]

theorem candidateEligible_kids_overrides_includeAdult (c : MoodCandidate) (r : GateRules)
    (ha : c.isAdult = true) (hkids : r.kids = true) :
    candidateEligible c r = false := by
  simp [candidateEligible, ha, hkids]

theorem seedAllowed_rejects_adult_default (kids : Bool) (s : SeedSpec)
    (ha : s.isAdult = true) :
    seedAllowed kids false s = false := by
  simp [seedAllowed, ha]

theorem seedAllowed_kids_overrides_includeAdult (includeAdult : Bool) (s : SeedSpec)
    (ha : s.isAdult = true) :
    seedAllowed true includeAdult s = false := by
  simp [seedAllowed, ha]

theorem candidateEligible_fail_closed_on_missing_genres_kids (c : MoodCandidate) (r : GateRules)
    (hkids : r.kids = true) (hempty : c.genreIds = []) :
    candidateEligible c r = false := by
  simp [candidateEligible, hkids, hempty]

theorem candidateEligible_fail_closed_on_missing_genres_excl (c : MoodCandidate) (r : GateRules)
    (hne : r.excludeGenres ≠ []) (hempty : c.genreIds = []) :
    candidateEligible c r = false := by
  cases h : r.excludeGenres with
  | nil => exact absurd h hne
  | cons g gs => simp [candidateEligible, h, hempty]

theorem candidateEligible_rejects_kids_banned_genre (c : MoodCandidate) (r : GateRules)
    (hkids : r.kids = true) (g : Nat) (hmem : g ∈ c.genreIds) (hban : isKidsBannedFor c.media g = true) :
    candidateEligible c r = false := by
  simp only [candidateEligible, hkids, Bool.not_true, Bool.false_or]
  have hall : c.genreIds.all (fun x => !isKidsBannedFor c.media x) = false := by
    rw [List.all_eq_false]
    exact ⟨g, hmem, by simp [hban]⟩
  simp [hall]

theorem candidateEligible_rejects_excluded_genre (c : MoodCandidate) (r : GateRules)
    (g : Nat) (hmem : g ∈ c.genreIds) (hexcl : g ∈ r.excludeGenres) :
    candidateEligible c r = false := by
  simp only [candidateEligible]
  have hall : c.genreIds.all (fun x => !(x ∈ r.excludeGenres)) = false := by
    rw [List.all_eq_false]
    exact ⟨g, hmem, by simp [hexcl]⟩
  simp [hall]

theorem candidateEligible_requires_picked_genre (c : MoodCandidate) (r : GateRules)
    (g : Nat) (hreq : g ∈ r.requireGenres) (hno : g ∉ c.genreIds) :
    candidateEligible c r = false := by
  have hall : r.requireGenres.all (fun y => y ∈ c.genreIds) = false := by
    rw [List.all_eq_false]
    exact ⟨g, hreq, by simp [hno]⟩
  simp [candidateEligible, hall]

theorem candidateEligible_fail_closed_on_unverified_excl_kw (c : MoodCandidate) (r : GateRules)
    (hne : r.excludeKeywords ≠ []) (hno : c.kwAuthoritative = false) :
    candidateEligible c r = false := by
  cases h : r.excludeKeywords with
  | nil => exact absurd h hne
  | cons k ks => simp [candidateEligible, h, hno]

theorem candidateEligible_rejects_excluded_keyword (c : MoodCandidate) (r : GateRules)
    (k : Nat) (hmem : k ∈ c.keywordIds) (hexcl : k ∈ r.excludeKeywords) :
    candidateEligible c r = false := by
  have hall : c.keywordIds.all (fun y => !(y ∈ r.excludeKeywords)) = false := by
    rw [List.all_eq_false]
    exact ⟨k, hmem, by simp [hexcl]⟩
  have hne : r.excludeKeywords.isEmpty = false := by
    cases h : r.excludeKeywords with
    | nil => simp [h] at hexcl
    | cons _ _ => rfl
  simp [candidateEligible, hne, hall]

theorem candidateEligible_rejects_avoid_match (c : MoodCandidate) (r : GateRules)
    (hav : c.avoidMatched = true) :
    candidateEligible c r = false := by
  simp [candidateEligible, hav]

theorem candidateEligible_fail_closed_on_missing_keep (c : MoodCandidate) (r : GateRules)
    (hreq : r.requireKeep = true) (hnone : c.keepVerdict ≠ some true) :
    candidateEligible c r = false := by
  simp only [candidateEligible, hreq, Bool.not_true, Bool.false_or]
  have hbeq : (c.keepVerdict == some true) = false := by
    cases hv : c.keepVerdict with
    | none => rfl
    | some b =>
      cases b with
      | false => rfl
      | true => exact absurd hv hnone
  simp [hbeq]

-- ============================================================================
-- 4. Vote-Floor Precedence (Hidden Gems maxVotes vs rated/rating floors)
-- ============================================================================

inductive VoteSlice where
  | main | rated | recent
  deriving DecidableEq, Repr

def computeVoteBounds (media : MediaKind) (slice : VoteSlice) (ratingMilli maxVotes : Nat)
    (isRatedSort softVotes : Bool) : Nat × Option Nat :=
  let byMedia := fun movie tv => if media == .movie then movie else tv
  if maxVotes > 0 then (min maxVotes 50, some maxVotes) else
  (match slice with
    | .recent => byMedia 25 10
    | .rated => byMedia 150 50
    | .main => if isRatedSort then byMedia 300 80
      else if !softVotes then (if ratingMilli > 0 then byMedia 10 5 else 0)
      else if ratingMilli > 0 then byMedia 50 20 else byMedia 25 10,
   none)

theorem computeVoteBounds_maxVotes_consistent (media : MediaKind) (slice : VoteSlice)
    (ratingMilli maxVotes : Nat) (isRatedSort softVotes : Bool) (hmax : maxVotes > 0) :
    let (lo, hi) := computeVoteBounds media slice ratingMilli maxVotes isRatedSort softVotes
    hi = some maxVotes ∧ lo ≤ maxVotes ∧ lo ≤ 50 := by
  simp only [computeVoteBounds, hmax, ↓reduceIte]
  exact ⟨trivial, by omega, by omega⟩

theorem computeVoteBounds_recent_ignores_rating (media : MediaKind) (rating : Nat) (rated soft : Bool) :
    computeVoteBounds media .recent rating 0 rated soft =
      (if media == .movie then 25 else 10, none) := rfl

def moodDiscoverVoteBounds (media : MediaKind) (slice : VoteSlice) (ratingMilli maxVotes : Nat)
    (isRatedSort isNewestSort softVotes : Bool) : Nat × Option Nat :=
  if maxVotes == 0 && slice == .main && !isRatedSort && isNewestSort && softVotes then
    (if media == .movie then 20 else 10, none)
  else computeVoteBounds media slice ratingMilli maxVotes isRatedSort softVotes

theorem moodDiscoverVoteBounds_newest_fallback_unrated (media : MediaKind) :
    moodDiscoverVoteBounds media .main 0 0 false true false = (0, none) := rfl

theorem moodDiscoverVoteBounds_newest_fallback_rated (media : MediaKind) (rating : Nat)
    (hr : rating > 0) :
    moodDiscoverVoteBounds media .main rating 0 false true false =
      (if media == .movie then 10 else 5, none) := by
  simp [moodDiscoverVoteBounds, computeVoteBounds, hr]

-- ============================================================================
-- 5. Multi-Lens Round-Robin Deduplication & Bounded Deterministic Scoring
-- ============================================================================

def roundRobinFuel : Nat → List (List String) → List String
  | 0, _ => []
  | _ + 1, [] => []
  | fuel + 1, lenses =>
    let heads := lenses.filterMap List.head?
    let tails := lenses.filterMap (fun l => match l with | [] => none | _ :: t => some t)
    heads ++ roundRobinFuel fuel tails

def roundRobinMerge (lenses : List (List String)) : List String :=
  let maxLen := lenses.foldl (fun acc l => max acc l.length) 0
  dedup (roundRobinFuel maxLen lenses)

theorem roundRobinMerge_nodup (lenses : List (List String)) :
    (roundRobinMerge lenses).Nodup :=
  nodup_dedup _

-- Multi-lens consensus bonus in milli-units: 1000 + 120 * min 3 (lensHits - 1) ∈ [1000, 1360]
def consensusBonusMilli (lensHits : Nat) : Nat :=
  let extra := if lensHits > 1 then min 3 (lensHits - 1) else 0
  1000 + 120 * extra

theorem consensusBonusMilli_bounds (hits : Nat) :
    1000 ≤ consensusBonusMilli hits ∧ consensusBonusMilli hits ≤ 1360 := by
  dsimp only [consensusBonusMilli]
  split <;> omega

theorem consensusBonusMilli_monotone (a b : Nat) (h : a ≤ b) :
    consensusBonusMilli a ≤ consensusBonusMilli b := by
  dsimp only [consensusBonusMilli]
  split <;> split <;> omega

-- Cross-DB deterministic tag fit multiplier in milli-units:
-- starts at 1000, +150 per matched subgenre/tag (up to 4 -> +600), -325 per avoid hit (up to 2 -> -650),
-- clamped strictly to [350, 1600].
def clampNat (v lo hi : Nat) : Nat :=
  min hi (max lo v)

def tagFitMilli (matchedTags avoidHits : Nat) : Nat :=
  let boost := 150 * min 4 matchedTags
  let pen   := 325 * min 2 avoidHits
  let raw   := 1000 + boost - pen
  clampNat raw 350 1600

theorem tagFitMilli_bounds (matchedTags avoidHits : Nat) :
    350 ≤ tagFitMilli matchedTags avoidHits ∧ tagFitMilli matchedTags avoidHits ≤ 1600 := by
  dsimp only [tagFitMilli, clampNat]
  omega

def unscoredBaseMilli (prior : Nat) : Nat := 100 + 140 * prior / 1000

def aiBlendScoreMilli (rawD conf pct maxRaw prior : Nat) : Nat :=
  let calibrated := (600 * rawD + 400 * (pct * maxRaw / 1000)) / 1000
  let weight := 640 + 160 * conf / 1000
  (weight * calibrated + (1000 - weight) * prior) / 1000

theorem unscoredBaseMilli_bound (prior : Nat) (hprior : prior ≤ 1000) :
    unscoredBaseMilli prior ≤ 240 := by
  unfold unscoredBaseMilli
  omega

theorem scoreTwo_outranks_unscored (rawD conf pct maxRaw prior unscoredPrior : Nat)
    (hr : 617 ≤ rawD) (hc : 250 ≤ conf) (hp : unscoredPrior ≤ 1000) :
    unscoredBaseMilli unscoredPrior < aiBlendScoreMilli rawD conf pct maxRaw prior := by
  have hw : 680 ≤ 640 + 160 * conf / 1000 := by omega
  have hd : 370 ≤ (600 * rawD + 400 * (pct * maxRaw / 1000)) / 1000 := by omega
  have hm := Nat.mul_le_mul hw hd
  have hu := unscoredBaseMilli_bound unscoredPrior hp
  unfold aiBlendScoreMilli
  dsimp only
  omega

def minMoodKeep (count : Nat) : Nat :=
  if count ≥ 20 then 12 else min count (max 1 ((count + 1) / 2))

def filterAiMoodCandidates (minKeep : Nat) (candidates : List α) (wrongVibe : α → Bool) : List α :=
  let good := candidates.filter (fun x => !wrongVibe x)
  good ++ ((candidates.filter wrongVibe).take (minKeep - good.length))

theorem filterAiMoodCandidates_drops_wrong_vibe (minKeep : Nat) (candidates : List α)
    (wrongVibe : α → Bool) (x : α) (hbad : wrongVibe x = true)
    (henough : minKeep ≤ (candidates.filter (fun a => !wrongVibe a)).length) :
    x ∉ filterAiMoodCandidates minKeep candidates wrongVibe := by
  simp [filterAiMoodCandidates, Nat.sub_eq_zero_of_le henough, hbad]

theorem filterAiMoodCandidates_safety_floor (minKeep : Nat) (candidates : List α) (wrongVibe : α → Bool)
    (hmin : minKeep ≤ candidates.length) :
    minKeep ≤ (filterAiMoodCandidates minKeep candidates wrongVibe).length := by
  have hsum : (candidates.filter wrongVibe).length +
      (candidates.filter (fun x => !wrongVibe x)).length = candidates.length := by
    clear hmin
    induction candidates with
    | nil => rfl
    | cons x xs ih =>
      cases h : wrongVibe x <;> simp [h] at * <;> omega
  simp only [filterAiMoodCandidates, List.length_append, List.length_take]
  omega

def moodTasteNudgeMilli (signal : Nat) : Nat := clampNat (850 + 330 * signal / 1000) 850 1180

theorem moodTasteNudgeMilli_bounds (signal : Nat) :
    850 ≤ moodTasteNudgeMilli signal ∧ moodTasteNudgeMilli signal ≤ 1180 := by
  unfold moodTasteNudgeMilli clampNat
  omega

-- ============================================================================
-- 6. Custom Mood Cap-12 Preservation, Edit Preservation & Recipe Signature
-- ============================================================================

structure StoredMood where
  id        : String
  updatedAt : Nat
  recipeSig : String
  kidsSafe  : Bool
  deriving DecidableEq, Repr

structure MoodStore where
  custom     : List StoredMood
  favorites  : List String
  pinnedHome : List String
  deriving DecidableEq, Repr

def customCap : Nat := 12

-- Insert new custom mood at head, pruning tail to keep length <= 12 (never evicting head!)
def insertCustomMood (st : MoodStore) (m : StoredMood) : MoodStore :=
  let nextCustom := (m :: st.custom.filter (fun x => x.id != m.id)).take customCap
  let keptIds := nextCustom.map (·.id)
  { custom     := nextCustom
    favorites  := st.favorites.filter (fun fid => fid ∈ keptIds || !(st.custom.any (fun x => x.id == fid)))
    pinnedHome := st.pinnedHome.filter (fun pid => pid ∈ keptIds || !(st.custom.any (fun x => x.id == pid))) }

theorem insertCustomMood_never_evicts_new (st : MoodStore) (m : StoredMood) :
    m ∈ (insertCustomMood st m).custom := by
  simp [insertCustomMood, customCap]

theorem insertCustomMood_respects_cap12 (st : MoodStore) (m : StoredMood) :
    (insertCustomMood st m).custom.length ≤ customCap := by
  simp [insertCustomMood]
  exact Nat.min_le_left _ _

-- Update an existing custom mood in place: preserves id, favorites, and pinnedHome
def updateCustomMood (st : MoodStore) (id : String) (f : StoredMood → StoredMood) : MoodStore :=
  { st with
    custom := st.custom.map (fun x =>
      if x.id == id then
        let upd := f x
        { upd with id := x.id, kidsSafe := x.kidsSafe || upd.kidsSafe }
      else x) }

theorem updateCustomMood_preserves_favs_and_pins (st : MoodStore) (id : String) (f : StoredMood → StoredMood) :
    (updateCustomMood st id f).favorites = st.favorites ∧
    (updateCustomMood st id f).pinnedHome = st.pinnedHome := by
  simp [updateCustomMood]

theorem updateCustomMood_preserves_id_mem (st : MoodStore) (id : String) (f : StoredMood → StoredMood)
    (hmem : ∃ x ∈ st.custom, x.id = id) :
    ∃ y ∈ (updateCustomMood st id f).custom, y.id = id := by
  rcases hmem with ⟨x, hx, hxeq⟩
  refine ⟨{ (f x) with id := x.id, kidsSafe := x.kidsSafe || (f x).kidsSafe }, ?_, hxeq⟩
  simp only [updateCustomMood, List.mem_map]
  exact ⟨x, hx, by simp [hxeq]⟩

theorem updateCustomMood_never_downgrades_kidsSafe (st : MoodStore) (id : String) (f : StoredMood → StoredMood)
    (x : StoredMood) (hx : x ∈ st.custom) (hxeq : x.id = id) (hsafe : x.kidsSafe = true) :
    ∃ y ∈ (updateCustomMood st id f).custom, y.id = id ∧ y.kidsSafe = true := by
  refine ⟨{ (f x) with id := x.id, kidsSafe := x.kidsSafe || (f x).kidsSafe }, ?_, hxeq, by simp [hsafe]⟩
  simp only [updateCustomMood, List.mem_map]
  exact ⟨x, hx, by simp [hxeq]⟩

-- Recipe signature sensitivity: changing exclusions, seeds, obscurity, length, or avoid yields a distinct key
structure RecipeKey where
  id              : String
  excludeGenres   : List Nat
  excludeKeywords : List Nat
  seedIds         : List Nat
  length          : String
  obscurity       : String
  minAgeDays      : Nat
  avoid           : String
  deriving DecidableEq, Repr

theorem recipeKey_sensitive_to_edits (a b : RecipeKey)
    (hdiff : a.excludeGenres ≠ b.excludeGenres ∨
             a.excludeKeywords ≠ b.excludeKeywords ∨
             a.seedIds ≠ b.seedIds ∨
             a.length ≠ b.length ∨
             a.obscurity ≠ b.obscurity ∨
             a.minAgeDays ≠ b.minAgeDays ∨
             a.avoid ≠ b.avoid) :
    a ≠ b := by
  intro heq
  subst heq
  rcases hdiff with h | h | h | h | h | h | h <;> exact h rfl

-- ============================================================================
-- 7. Fit First: Popularity and Source Order Are Bounded Tie-breakers (REV 174)
-- ============================================================================
-- rankMoodDeterministic: rel = quality * genreFit * tagFit * consensus * tasteNudge * popPrior * posPrior.
-- popPrior and posPrior each stay in [975, 1000] milli, so together they move rel by at most 0.950625:
-- less than any single step of genreFit, tagFit or consensus. Rating quality and taste still count.

def popPriorMilli (pop : Nat) : Nat := 975 + 25 * min 55 pop / 55

def posPriorMilli (idx den : Nat) : Nat := 1000 - min 25 (50 * idx / max 20 den)

theorem popPriorMilli_bounds (pop : Nat) :
    975 ≤ popPriorMilli pop ∧ popPriorMilli pop ≤ 1000 := by
  unfold popPriorMilli
  omega

theorem posPriorMilli_bounds (idx den : Nat) :
    975 ≤ posPriorMilli idx den ∧ posPriorMilli idx den ≤ 1000 := by
  unfold posPriorMilli
  generalize 50 * idx / max 20 den = d
  omega

def moodRelMilli (quality fit taste pop pos : Nat) : Nat := quality * taste * (fit * (pop * pos))

theorem moodRel_fit_first (q t fitA fitB popA posA popB posB : Nat)
    (hq : 0 < q) (ht : 0 < t)
    (hpa : 975 ≤ popA) (hsa : 975 ≤ posA) (hpb : popB ≤ 1000) (hsb : posB ≤ 1000)
    (hfit : 1000000 * fitB < 950625 * fitA) :
    moodRelMilli q fitB t popB posB < moodRelMilli q fitA t popA posA := by
  unfold moodRelMilli
  have hA : 950625 ≤ popA * posA := Nat.mul_le_mul hpa hsa
  have hB : popB * posB ≤ 1000000 := Nat.mul_le_mul hpb hsb
  have hA' : fitA * 950625 ≤ fitA * (popA * posA) := Nat.mul_le_mul_left fitA hA
  have hB' : fitB * (popB * posB) ≤ fitB * 1000000 := Nat.mul_le_mul_left fitB hB
  have hlt : fitB * (popB * posB) < fitA * (popA * posA) := by
    have e1 : fitA * 950625 = 950625 * fitA := Nat.mul_comm _ _
    have e2 : fitB * 1000000 = 1000000 * fitB := Nat.mul_comm _ _
    omega
  exact Nat.mul_lt_mul_of_pos_left hlt (Nat.mul_pos hq ht)

-- The genre-fit levels moodGenreFit returns (0.75, 1, 1.20, 1.28, 1.35), in milli.
def genreFitLevels : List Nat := [750, 1000, 1200, 1280, 1350]

def stepsDominate : List Nat → Bool
  | a :: b :: rest => decide (1000000 * a < 950625 * b) && stepsDominate (b :: rest)
  | _ => true

theorem genreFit_steps_dominate : stepsDominate genreFitLevels = true := by decide

theorem tagFit_step_dominates (m a : Nat) (hm : m < 4) :
    1000000 * tagFitMilli m a < 950625 * tagFitMilli (m + 1) a := by
  dsimp only [tagFitMilli, clampNat]
  omega

theorem consensus_step_dominates (h : Nat) (h1 : 1 ≤ h) (h3 : h < 4) :
    1000000 * consensusBonusMilli h < 950625 * consensusBonusMilli (h + 1) := by
  dsimp only [consensusBonusMilli]
  split <;> split <;> omega

-- One dominating step in any factor of fit = genre * tag * consensus carries to the whole product.
theorem fit_step_carries (lo hi x y : Nat) (hx : 0 < x) (hy : 0 < y)
    (hstep : 1000000 * lo < 950625 * hi) :
    1000000 * (lo * x * y) < 950625 * (hi * x * y) := by
  have hxy : 0 < x * y := Nat.mul_pos hx hy
  have := Nat.mul_lt_mul_of_pos_right hstep hxy
  simp only [Nat.mul_assoc] at this ⊢
  exact this

-- The JS priors are exact fractions, not milli-rounded. With pop = m / d (any rational, d > 0):
--   moodPopPrior = 0.975 + 0.025 * min(55, m/d) / 55 = popPriorNum m d / (55000 * d)
-- and with D = max(20, 2 * count):
--   moodPosPrior = 1 - min(0.025, 0.05 * idx / D) = posPriorNum idx D / (1000 * D).
def popPriorNum (m d : Nat) : Nat := 975 * 55 * d + 25 * min (55 * d) m

def posPriorNum (idx bigD : Nat) : Nat := 1000 * bigD - min (25 * bigD) (50 * idx)

theorem popPriorExact_bounds (m d : Nat) :
    975 * (55000 * d) ≤ 1000 * popPriorNum m d ∧ popPriorNum m d ≤ 55000 * d := by
  unfold popPriorNum
  omega

theorem posPriorExact_bounds (idx bigD : Nat) :
    975 * (1000 * bigD) ≤ 1000 * posPriorNum idx bigD ∧ posPriorNum idx bigD ≤ 1000 * bigD := by
  unfold posPriorNum
  omega

-- Two priors each in [0.975, 1] (as fractions n / d) multiply to a fraction in [0.950625, 1].
theorem priorProduct_bounds (n1 d1 n2 d2 : Nat)
    (h1 : 975 * d1 ≤ 1000 * n1) (h1' : n1 ≤ d1) (h2 : 975 * d2 ≤ 1000 * n2) (h2' : n2 ≤ d2) :
    950625 * (d1 * d2) ≤ 1000000 * (n1 * n2) ∧ n1 * n2 ≤ d1 * d2 := by
  constructor
  · have := Nat.mul_le_mul h1 h2
    have e1 : 975 * d1 * (975 * d2) = 950625 * (d1 * d2) := by
      simp only [Nat.mul_assoc, Nat.mul_left_comm d1 975 d2]
      rw [← Nat.mul_assoc]
    have e2 : 1000 * n1 * (1000 * n2) = 1000000 * (n1 * n2) := by
      simp only [Nat.mul_assoc, Nat.mul_left_comm n1 1000 n2]
      rw [← Nat.mul_assoc]
    omega
  · exact Nat.mul_le_mul h1' h2'

-- Fit first over the exact fractions: title A's priors multiply to PA / DA in [0.950625, 1] and
-- B's to PB / DB in [0, 1]. One dominating fit step then puts A ahead:
-- fitB * PB / DB < fitA * PA / DA (quality and taste equal and positive cancel out).
-- This is the relevance stage (`rel` handed to tasteOptimizeSlate). The slate's diversity pass (MMR)
-- may still reorder titles whose similarity to the titles already placed differs; with equal
-- similarity it picks by `rel`, so fit holds in the final order too.
theorem moodRel_fit_first_exact (fitA fitB PA DA PB DB : Nat)
    (hDA : 0 < DA) (hDB : 0 < DB)
    (hA : 950625 * DA ≤ 1000000 * PA) (hB : PB ≤ DB)
    (hfit : 1000000 * fitB < 950625 * fitA) :
    fitB * PB * DA < fitA * PA * DB := by
  have s1 : fitB * PB * DA * 1000000 ≤ fitB * DB * DA * 1000000 :=
    Nat.mul_le_mul_right _ (Nat.mul_le_mul_right _ (Nat.mul_le_mul_left _ hB))
  have hDD : 0 < DA * DB := Nat.mul_pos hDA hDB
  have s2 : 1000000 * fitB * (DA * DB) < 950625 * fitA * (DA * DB) :=
    Nat.mul_lt_mul_of_pos_right hfit hDD
  have s3 : fitA * DB * (950625 * DA) ≤ fitA * DB * (1000000 * PA) := Nat.mul_le_mul_left _ hA
  have e1 : fitB * DB * DA * 1000000 = 1000000 * fitB * (DA * DB) := by
    simp only [Nat.mul_assoc, Nat.mul_comm, Nat.mul_left_comm]
  have e2 : 950625 * fitA * (DA * DB) = fitA * DB * (950625 * DA) := by
    simp only [Nat.mul_assoc, Nat.mul_comm, Nat.mul_left_comm]
  have e3 : fitA * DB * (1000000 * PA) = fitA * PA * DB * 1000000 := by
    simp only [Nat.mul_assoc, Nat.mul_comm, Nat.mul_left_comm]
  have : fitB * PB * DA * 1000000 < fitA * PA * DB * 1000000 := by omega
  exact Nat.lt_of_mul_lt_mul_right this

end Vera.MoodSpec
