/-!
# The player's Subtitles and Audio menus: one row a language

The phone player lists languages, not files. A tap on a language plays its best version; a tap on the one that
plays opens its versions. `VeraLanguageMenu` (`mobile/.../playback/VeraLanguageMenu.kt`) mirrors this file and
`VeraLanguageMenuTest` checks the same cases.

* `all`: the languages there are, each once, in the order the long list has them (by name).
* `wanted`: the viewer's own languages, most wanted first.
* `stay`: the language that plays, and those picked since the menu opened.
* Up to `onePage` languages are all on the menu itself. With more, the menu has the `firstRows` first wanted ones
  and whatever is in `stay`, and *More languages* has the rest.
-/

namespace LanguageMenu

def onePage : Nat := 5
def firstRows : Nat := 3

/-- The viewer's languages there are. -/
def first (all wanted : List Nat) : List Nat := wanted.eraseDups.filter (· ∈ all)

/-- The first rows of a menu that doesn't have them all; the first there are when none is the viewer's. -/
def top (all wanted : List Nat) : List Nat :=
  (if first all wanted = [] then all else first all wanted).take firstRows

def main (all wanted stay : List Nat) : List Nat :=
  if all.length ≤ onePage then first all wanted ++ all.filter (· ∉ first all wanted)
  else top all wanted ++ all.filter (fun l => l ∈ stay ∧ l ∉ top all wanted)

def more (all wanted : List Nat) : List Nat :=
  if all.length ≤ onePage then [] else all.filter (· ∉ top all wanted)

theorem first_there {all wanted : List Nat} {l : Nat} (h : l ∈ first all wanted) : l ∈ all := by
  simp [first] at h; exact h.2

theorem top_there {all wanted : List Nat} {l : Nat} (h : l ∈ top all wanted) : l ∈ all := by
  unfold top at h
  have h' := List.mem_of_mem_take h
  split at h'
  · exact h'
  · exact first_there h'

/-- No language is lost: each one is on the menu or under More languages. -/
theorem every_language_listed (all wanted stay : List Nat) (l : Nat) (h : l ∈ all) :
    l ∈ main all wanted stay ∨ l ∈ more all wanted := by
  unfold main more
  split
  · left
    by_cases hf : l ∈ first all wanted <;> simp [hf, h]
  · by_cases ht : l ∈ top all wanted <;> simp [ht, h]

/-- Neither page has a language there isn't. -/
theorem nothing_made_up (all wanted stay : List Nat) (l : Nat)
    (h : l ∈ main all wanted stay ∨ l ∈ more all wanted) : l ∈ all := by
  unfold main more at h
  split at h
  · rcases h with h | h
    · rcases List.mem_append.1 h with h | h
      · exact first_there h
      · exact (List.mem_filter.1 h).1
    · simp at h
  · rcases h with h | h
    · rcases List.mem_append.1 h with h | h
      · exact top_there h
      · exact (List.mem_filter.1 h).1
    · exact (List.mem_filter.1 h).1

/-- The language that plays is always on the menu itself, with its tick. -/
theorem playing_on_the_menu (all wanted stay : List Nat) (l : Nat) (there : l ∈ all) (plays : l ∈ stay) :
    l ∈ main all wanted stay := by
  unfold main
  split
  · by_cases hf : l ∈ first all wanted <;> simp [hf, there]
  · by_cases ht : l ∈ top all wanted <;> simp [ht, there, plays]

/-- A pick moves no row that was there: the rows before it stay as they were (`stay` only adds at the end). -/
theorem pick_keeps_first_rows (all wanted stay : List Nat) (picked : Nat) (h : ¬ all.length ≤ onePage) :
    (top all wanted) <+: main all wanted (picked :: stay) := by
  unfold main
  simp [h]

theorem pick_changes_nothing_on_one_page (all wanted stay : List Nat) (picked : Nat) (h : all.length ≤ onePage) :
    main all wanted (picked :: stay) = main all wanted stay := by
  unfold main
  simp [h]

/-- The menu is never empty while there is a language. -/
theorem menu_has_a_row (all wanted stay : List Nat) (h : all ≠ []) : main all wanted stay ≠ [] := by
  obtain ⟨a, rest, rfl⟩ := List.exists_cons_of_ne_nil h
  unfold main
  split
  · intro hn
    have hm : a ∈ first (a :: rest) wanted ++ (a :: rest).filter (· ∉ first (a :: rest) wanted) := by
      by_cases hf : a ∈ first (a :: rest) wanted <;> simp [hf]
    rw [hn] at hm
    simp at hm
  · intro hn
    have ht : top (a :: rest) wanted = [] := (List.append_eq_nil_iff.1 hn).1
    unfold top firstRows at ht
    split at ht
    · simp at ht
    · rename_i hf
      rw [List.take_eq_nil_iff] at ht
      rcases ht with ht | ht
      · simp at ht
      · exact hf ht

/-! ## The version a tap on a language plays -/

/-- `plays`: this phone can play it. `partial_`: signs only, or a commentary. `far`: from another copy, or an addon's file
rather than the video's own (the higher, the further). -/
structure Version where
  plays : Bool
  partial_ : Bool
  far : Nat
deriving Repr, DecidableEq

def cost (v : Version) : Nat × Nat × Nat := (if v.plays then 0 else 1, if v.partial_ then 1 else 0, v.far)

/-- Whether `a` comes before `b` for good reason. -/
def better (a b : Version) : Bool :=
  let (a1, a2, a3) := cost a
  let (b1, b2, b3) := cost b
  a1 < b1 || (a1 == b1 && (a2 < b2 || (a2 == b2 && a3 < b3)))

/-- The first of the best ones: a later one only takes over when it is better. -/
def best : List Version → Option Version
  | [] => none
  | v :: rest => match best rest with
    | none => some v
    | some b => if better b v then some b else some v

theorem best_there : ∀ (l : List Version) (b : Version), best l = some b → b ∈ l
  | [], _, h => by simp [best] at h
  | v :: rest, b, h => by
    unfold best at h
    split at h
    · simp_all
    · rename_i c hc
      split at h
      · have := best_there rest c hc; simp_all
      · simp_all

theorem best_of_some : ∀ l : List Version, l ≠ [] → ∃ b, best l = some b
  | [], h => absurd rfl h
  | v :: rest, _ => by
    unfold best
    split
    · exact ⟨v, rfl⟩
    · split
      · exact ⟨_, rfl⟩
      · exact ⟨v, rfl⟩

/-- `a` is one a tap may play: a whole one this phone can play. -/
def whole (v : Version) : Bool := v.plays && !v.partial_

theorem whole_wins (a b : Version) (ha : whole a = true) (hb : whole b = false) : better a b = true ∧ better b a = false := by
  obtain ⟨ap, aq, af⟩ := a
  obtain ⟨bp, bq, bf⟩ := b
  cases ap <;> cases aq <;> cases bp <;> cases bq <;> simp_all [whole, better, cost]

/-- A tap on a language never plays signs only, a commentary or one the phone can't play while it has a whole one. -/
theorem tap_plays_a_whole_one : ∀ (l : List Version), (∃ v ∈ l, whole v = true) → ∃ b, best l = some b ∧ whole b = true
  | [], h => by simp at h
  | v :: rest, h => by
    unfold best
    by_cases hr : ∃ w ∈ rest, whole w = true
    · obtain ⟨b, hb, hw⟩ := tap_plays_a_whole_one rest hr
      rw [hb]
      simp only
      by_cases hv : whole v = true
      · split
        · exact ⟨b, rfl, hw⟩
        · exact ⟨v, rfl, hv⟩
      · have := (whole_wins b v hw (by simpa using hv)).1
        simp [this, hw]
    · have hv : whole v = true := by
        obtain ⟨w, hw, hp⟩ := h
        rcases List.mem_cons.1 hw with rfl | hw
        · exact hp
        · exact absurd ⟨w, hw, hp⟩ hr
      split
      · exact ⟨v, rfl, hv⟩
      · rename_i c hc
        have hcw : whole c = false := by
          have := best_there rest c hc
          cases hx : whole c
          · rfl
          · exact absurd ⟨c, this, hx⟩ hr
        have := (whole_wins v c hv hcw).2
        simp [this, hv]

/-! ## What a tap on a language does -/

inductive Tap where
  /-- plays its best version -/
  | play
  /-- opens its versions, or closes them -/
  | versions
  /-- another language was on its way: this one stays -/
  | keep
  | nothing
deriving Repr, DecidableEq

/-- `plays`: it's the language that plays. `getting`: another copy's sound is on its way. `count`: its versions. -/
def tap (plays getting : Bool) (count : Nat) : Tap :=
  if !plays then .play else if getting then .keep else if count > 1 then .versions else .nothing

/-- A tap never starts the language that plays anew. -/
theorem playing_never_restarts (getting : Bool) (count : Nat) : tap true getting count ≠ .play := by
  unfold tap
  cases getting <;> by_cases h : count > 1 <;> simp [h]

/-- One with a single version has nothing to open. -/
theorem single_opens_nothing (plays getting : Bool) : tap plays getting 1 ≠ .versions := by
  cases plays <;> cases getting <;> simp [tap]

/-! ## Cases the Kotlin test has too -/

example : main [1, 2] [2] [] = [2, 1] := by decide
example : main [1, 2, 3, 4, 5, 6] [4, 9, 2] [6] = [4, 2, 6] := by decide
example : more [1, 2, 3, 4, 5, 6] [4, 9, 2] = [1, 3, 5, 6] := by decide
example : main [1, 2, 3, 4, 5, 6] [] [5] = [1, 2, 3, 5] := by decide
example : more [1, 2, 3, 4, 5] [4] = [] := by decide

end LanguageMenu
