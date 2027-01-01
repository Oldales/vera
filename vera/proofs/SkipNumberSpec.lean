/-!
# Skip intro: an episode's number in its MyAnimeList entry

AniSkip keeps its times by MyAnimeList entry and that entry's own episode
number. Cinemeta cuts a long anime into seasons the entry doesn't have: Naruto
is one entry of 220 episodes, and its S2 E1 is episode 36.

`VeraSkipNumbers` in
`tv/app/src/main/java/com/notdxbi/dxbi/tv/ranking/VeraSkipNumbers.kt` and
`veraRunOn` in `dxbi.plugin.js` mirror this file; `VeraAnimeRulesTest` and
`vera/test/picker/skip-anime.test.mjs` check the same shows.

* The seasons without an entry of their own are counted through: the position of
  an episode is its place among all the run's episodes, in order.
* The entries that hold the run are walked in order (`place`).
* `fits` decides first whether both sides count the same episodes: the totals are
  equal, or, when the last entry is still airing, what has aired differs by at
  most `slack` (its planned total says nothing then). Otherwise there are no times, rather than another episode's.
* While the last entry is airing it gets `slack` more places (`rooms`), so this
  week's episode has one before the count is asked for again.
-/

namespace SkipNumber

/-- How far apart the two may be while the show is airing (a week's new episode, an early listing). -/
def slack : Nat := 2

def total (counts : List Nat) : Nat := counts.foldr (· + ·) 0

def fits (airing : Bool) (counts : List Nat) (run : Nat) : Bool :=
  if airing then total counts ≤ run + slack && run ≤ total counts + slack
  else total counts == run

/-- The places each entry has; what an airing one counts is what has aired. -/
def rooms (airing : Bool) : List Nat → List Nat
  | [] => []
  | [n] => [if airing then n + slack else n]
  | n :: m :: rest => n :: rooms airing (m :: rest)

/-- A finished show's entries have the places they count. -/
theorem rooms_finished : ∀ l : List Nat, rooms false l = l
  | [] => rfl
  | [_] => rfl
  | n :: m :: rest => by simp [rooms, rooms_finished (m :: rest)]

/-- Which entry holds position `pos` (from 1), and its number there. -/
def place : List Nat → Nat → Option (Nat × Nat)
  | [], _ => none
  | n :: rest, pos =>
    if pos == 0 then none
    else if pos ≤ n then some (0, pos)
    else (place rest (pos - n)).map fun (i, e) => (i + 1, e)

/-- The number is a real one: episodes start at 1, and the entry has that many. -/
theorem place_in_entry : ∀ (l : List Nat) (pos i e : Nat), place l pos = some (i, e) →
    1 ≤ e ∧ ∃ n, l[i]? = some n ∧ e ≤ n
  | [], _, _, _, h => by simp [place] at h
  | n :: rest, pos, i, e, h => by
    unfold place at h
    split at h
    · simp at h
    · rename_i h0
      have hpos : pos ≠ 0 := by simpa using h0
      split at h
      · rename_i hle
        simp only [Option.some.injEq, Prod.mk.injEq] at h
        obtain ⟨rfl, rfl⟩ := h
        exact ⟨by omega, n, by simp, hle⟩
      · simp only [Option.map_eq_some_iff] at h
        obtain ⟨⟨j, f⟩, hp, he⟩ := h
        simp only [Prod.mk.injEq] at he
        obtain ⟨rfl, rfl⟩ := he
        obtain ⟨h1, m, hm, hf⟩ := place_in_entry rest _ _ _ hp
        exact ⟨h1, m, by simpa using hm, hf⟩

/-- It is the same episode: the entries before it and its number add up to the position. -/
theorem place_position : ∀ (l : List Nat) (pos i e : Nat), place l pos = some (i, e) →
    total (l.take i) + e = pos
  | [], _, _, _, h => by simp [place] at h
  | n :: rest, pos, i, e, h => by
    unfold place at h
    split at h
    · simp at h
    · split at h
      · simp only [Option.some.injEq, Prod.mk.injEq] at h
        obtain ⟨rfl, rfl⟩ := h
        simp [total]
      · rename_i hgt
        simp only [Option.map_eq_some_iff] at h
        obtain ⟨⟨j, f⟩, hp, he⟩ := h
        simp only [Prod.mk.injEq] at he
        obtain ⟨rfl, rfl⟩ := he
        have ih := place_position rest _ _ _ hp
        simp only [total, List.take_succ_cons, List.foldr_cons] at ih ⊢
        omega

/-- So two episodes never get one entry's number. -/
theorem place_injective (l : List Nat) (p q : Nat) (r : Nat × Nat)
    (hp : place l p = some r) (hq : place l q = some r) : p = q := by
  have a := place_position l p r.1 r.2 hp
  have b := place_position l q r.1 r.2 hq
  omega

/-- When a finished show's totals agree, every one of its episodes has a place. -/
theorem place_complete : ∀ (l : List Nat) (pos : Nat), 1 ≤ pos → pos ≤ total l →
    (place l pos).isSome
  | [], pos, h1, h2 => by simp [total] at h2; omega
  | n :: rest, pos, h1, h2 => by
    unfold place
    split
    · rename_i h0
      have : pos = 0 := by simpa using h0
      omega
    · split
      · rfl
      · rename_i hgt
        have h3 : pos - n ≤ total rest := by
          simp only [total, List.foldr_cons] at h2 ⊢
          omega
        have ih := place_complete rest (pos - n) (by omega) h3
        simpa using ih

/-- A finished show that counts otherwise gives no times. -/
theorem finished_exact (counts : List Nat) (run : Nat) (h : fits false counts run = true) :
    total counts = run := by
  simpa [fits] using h

/-! The shows (Cinemeta and AniList, 2027-01-01). -/

/-- Naruto: S2 E1 after 35 episodes. -/
example : fits false [220] 220 = true ∧ place [220] 36 = some (0, 36) := by decide
/-- Fairy Tail: three entries, 328 episodes; number 180 is the second one's fifth. -/
example : fits false [175, 102, 51] 328 = true ∧ place [175, 102, 51] 180 = some (1, 5) := by decide
/-- One Piece, still airing. -/
example : fits true [1180] 1179 = true ∧ place (rooms true [1180]) 1181 = some (0, 1181) := by decide
/-- Tower of God's first entry doesn't hold all three seasons: no times. -/
example : fits false [13] 39 = false := by decide

end SkipNumber
