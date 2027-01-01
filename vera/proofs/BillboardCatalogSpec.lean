/-
  BillboardCatalogSpec.lean — where Home's billboard gets its titles (`vera/reco/billboard.js`, and `fetchRecent`
  in `vera/reco/catalog.js`).

  1. Who gets a personal billboard: every viewer but a kids profile, with a TMDB key or with Vera's catalog.
  2. Recent titles come from the catalog. TMDB is asked only when the catalog's answer is thin, and never without a key.
  3. A film is shown once it can be streamed: out digitally, or in cinemas for 21 days with many votes.
  4. Anime never crowds out the other series (AniList's popularity puts it above nearly all of them).
  5. Taste matches and For you picks leave room for recent titles.
  6. A title's IMDb id comes from what is known, then the catalog's id list, and only then from TMDB.
  Who may send taste ids is `maySendForYou` (CatalogVectorSpec.lean); who may read static files is `staticAllowed`
  (CatalogStaticSpec.lean).
-/

namespace BillboardCatalogSpec

/-! ## 1. Who gets a personal billboard (`canCurate`) -/

def canCurate (kids hasKey catalog : Bool) : Bool := !kids && (hasKey || catalog)

theorem kids_never_curated (k c : Bool) : canCurate true k c = false := by simp [canCurate]
theorem catalog_needs_no_key : canCurate false false true = true := rfl
theorem key_still_enough (c : Bool) : canCurate false true c = true := by simp [canCurate]

/-! ## 2. Where recent titles come from, for films and for series each -/

inductive Source where
  | catalog | tmdb | none
  deriving DecidableEq, Repr

/-- `CATALOG_ENOUGH` -/
def ENOUGH : Nat := 6

def recentFrom (catalogCount : Nat) (hasKey : Bool) : Source :=
  if catalogCount ≥ ENOUGH then .catalog
  else if hasKey then .tmdb
  else if catalogCount > 0 then .catalog
  else .none

theorem enough_never_asks_tmdb (n : Nat) (k : Bool) (h : n ≥ ENOUGH) : recentFrom n k = .catalog := by
  simp [recentFrom, h]

theorem keyless_never_asks_tmdb (n : Nat) : recentFrom n false ≠ .tmdb := by
  unfold recentFrom
  split
  · simp
  · split
    · contradiction
    · split <;> simp

theorem catalog_down_asks_tmdb : recentFrom 0 true = .tmdb := rfl

/-! ## 3. Films that can be streamed (`filmReady`) -/

def CINEMA_DAYS : Nat := 21

/-- `digital`: days since the digital release, none when it isn't known or still to come. -/
def filmReady (digital : Option Nat) (age votes : Nat) : Bool :=
  (digital.isSome && decide (votes ≥ 40)) || (decide (age ≥ CINEMA_DAYS) && decide (votes ≥ 150))

theorem opening_weeks_never_shown (age votes : Nat) (h : age < CINEMA_DAYS) :
    filmReady none age votes = false := by
  have : ¬ age ≥ CINEMA_DAYS := by omega
  simp [filmReady, this]

theorem unknown_films_never_shown (d : Option Nat) (age votes : Nat) (h : votes < 40) :
    filmReady d age votes = false := by
  have h1 : ¬ votes ≥ 40 := by omega
  have h2 : ¬ votes ≥ 150 := by omega
  simp [filmReady, h1, h2]

/-! ## 4. Anime among the series (`mixSeries`): one after every `k` others, and none once those run out -/

def mix {α : Type} (k : Nat) : Nat → List α → List α → List α
  | fuel + 1, live, x :: xs =>
      if k = 0 ∨ live.length < k then live
      else live.take k ++ x :: mix k fuel (live.drop k) xs
  | _, live, _ => live

theorem anime_share_bounded {α : Type} (p : α → Bool) (k fuel : Nat) (live anime : List α)
    (hl : ∀ a ∈ live, p a = false) :
    (mix k fuel live anime).countP p * k ≤ (mix k fuel live anime).countP (fun a => !p a) := by
  have none_in : ∀ l : List α, (∀ a ∈ l, p a = false) → l.countP p = 0 := by
    intro l h
    rw [List.countP_eq_zero]
    intro a ha
    simp [h a ha]
  have all_out : ∀ l : List α, (∀ a ∈ l, p a = false) → l.countP (fun a => !p a) = l.length := by
    intro l h
    rw [List.countP_eq_length]
    intro a ha
    simp [h a ha]
  induction fuel generalizing live anime with
  | zero => simp [mix, none_in live hl]
  | succ n ih =>
    cases anime with
    | nil => simp [mix, none_in live hl]
    | cons x xs =>
      unfold mix
      split
      · simp [none_in live hl]
      · rename_i hk
        have htake : ∀ a ∈ live.take k, p a = false := fun a ha => hl a (List.mem_of_mem_take ha)
        have hdrop : ∀ a ∈ live.drop k, p a = false := fun a ha => hl a (List.mem_of_mem_drop ha)
        have rest := ih (live.drop k) xs hdrop
        have hlen : (live.take k).length = k := by
          rw [List.length_take]; omega
        rw [List.countP_append, List.countP_append, List.countP_cons, List.countP_cons,
          none_in _ htake, all_out _ htake, hlen]
        have hx : (if p x = true then 1 else 0) ≤ 1 := by split <;> omega
        have step := Nat.mul_le_mul_right k hx
        rw [Nat.zero_add, Nat.add_mul]
        omega

/-! ## 5. Room in the pool: `profile` For you / New for you picks (12 at most) and `found` taste matches -/

def tasteRoom (profile found : Nat) : Nat := min found (max 2 (min 6 (14 - profile)))
def poolSize (profile found : Nat) : Nat := 24 + min 2 (tasteRoom profile found)
def recentRoom (profile found : Nat) : Nat := poolSize profile found - profile - tasteRoom profile found

theorem half_stays_recent (profile found : Nat) (h : profile ≤ 12) : recentRoom profile found ≥ 12 := by
  unfold recentRoom poolSize tasteRoom
  omega

theorem pool_fits_ai (profile found : Nat) : poolSize profile found + 14 ≤ 40 := by
  unfold poolSize
  omega

theorem no_matches_changes_nothing (profile : Nat) : poolSize profile 0 = 24 := by simp [poolSize, tasteRoom]

/-! ## 6. A title's IMDb id -/

inductive IdFrom where
  | known | idList | tmdb
  deriving DecidableEq, Repr

def idFrom (known defaultAudience inList : Bool) : IdFrom :=
  if known then .known else if defaultAudience && inList then .idList else .tmdb

theorem listed_never_asks_tmdb (known : Bool) : idFrom known true true ≠ .tmdb := by
  cases known <;> simp [idFrom]

theorem restricted_never_reads_list (known inList : Bool) : idFrom known false inList ≠ .idList := by
  cases known <;> simp [idFrom]

end BillboardCatalogSpec
