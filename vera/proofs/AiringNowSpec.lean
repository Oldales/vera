/-!
# What an "airing now" row shows

MyAnimeList's "airing now" list turns to the new season on its first day, when
most of it hasn't started. `VeraAiringNow` in
`tv/app/src/main/java/com/notdxbi/dxbi/tv/ranking/VeraAiringNow.kt` mirrors this
file (`VeraAiringNowTest`).

What the card says about itself counts first, as its date can be a stand-in
(1 January for "some time in 2027"). Only a card that says nothing goes by its
date, and one without either stays.
-/

namespace AiringNow

inductive Said where
  | notOut | out | nothing
deriving DecidableEq, Repr

structure Card where
  said : Said
  day : Option Nat
deriving DecidableEq, Repr

def isOut (today : Nat) (c : Card) : Bool :=
  match c.said with
  | .notOut => false
  | .out => true
  | .nothing => match c.day with
    | some d => decide (d ≤ today)
    | none => true

def row (airing : Bool) (today : Nat) (l : List Card) : List Card :=
  if airing then l.filter (isOut today) else l

/-- Other rows ("Upcoming", "Popular") stay as they came. -/
theorem other_rows_same (today : Nat) (l : List Card) : row false today l = l := rfl

/-- A card that says it isn't out never shows as airing, whatever its date. -/
theorem not_out_never_shown (today : Nat) (l : List Card) (c : Card) (h : c.said = .notOut) :
    c ∉ row true today l := by
  simp [row, isOut, h]

/-- A card that says it's out always stays. -/
theorem out_kept (today : Nat) (l : List Card) (c : Card) (hc : c ∈ l) (h : c.said = .out) :
    c ∈ row true today l := by
  simp [row, isOut, h, hc]

/-- The addon's order is kept. -/
theorem order_kept (airing : Bool) (today : Nat) (l : List Card) : (row airing today l).Sublist l := by
  unfold row
  split
  · exact List.filter_sublist
  · exact List.Sublist.refl l

/-- Kaiju No. 8: The Final Mission on 2027-01-01: dated that day, and not out. -/
example : isOut 20819 ⟨.notOut, some 20819⟩ = false := by decide

end AiringNow
