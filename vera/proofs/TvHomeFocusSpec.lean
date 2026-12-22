/-!
# Home on TV: row order, and where the selection returns

Two rules of the TV's Home.

**Row order.** The TV gives every row a place (`tv`). Customise Home can hold a saved
order for a viewer, and also just hidden rows or new names with no order at all.
`homeLayout.apply()` in `dxbi.plugin.js` mirrors `place`: a row only takes the saved
order's place when there is a saved order and the row is in Stremio's list of catalogs.
Every other row keeps the TV's own place.

**The selection.** Leaving Home keeps a `Spot`: the viewer, the row, the place in the row
and the title's link. `returnSpot` in `vera/tv2/home/focus.js` mirrors `back`: the same
title when it is still in its row, else the nearest place in that row, else the
billboard. Another viewer's spot is never used.

**Rows and the billboard come in one by one.** `goToSpot` mirrors `step`: for the first two
seconds a missing row or billboard is waited for, also when a key is pressed, so the saved
spot isn't replaced. Without a billboard after that, the first title is a stand-in, and
`settle` mirrors `moveUp`: the selection moves to a billboard that comes in later, unless a
key was pressed. `vera/test/tv2/tv2-focus.test.mjs` checks the same cases.
-/

namespace TvHomeFocus

/-! ## Row order -/

/-- `saved`: the row's place in the viewer's saved order, `none` with no saved order or
for a row Stremio's list doesn't have. `tv`: the TV's own place, `none` off the TV. -/
def place (saved tv : Option Nat) : Option Nat :=
  match saved with
  | some n => some n
  | none => tv

/-- Hiding or renaming a row (no saved order) leaves the TV's order alone. -/
theorem no_order_keeps_tv (tv : Option Nat) : place none tv = tv := rfl

/-- A saved order wins for the rows it knows. -/
theorem saved_order_wins (n : Nat) (tv : Option Nat) : place (some n) tv = some n := rfl

/-- Running the step again changes nothing, so passes can't fight over a row. -/
theorem place_stable (saved tv : Option Nat) : place saved (place saved tv) = place saved tv := by
  cases saved <;> rfl

/-! ## The selection -/

structure Row where
  id : Nat
  links : List Nat
deriving Repr, DecidableEq

structure Spot where
  viewer : Nat
  row : Nat
  index : Nat
  link : Nat
deriving Repr, DecidableEq

inductive Target where
  | billboard
  | item (row index : Nat)
deriving Repr, DecidableEq

/-- The place in a row that has titles: the same title, else the nearest place. -/
def placeIn (links : List Nat) (s : Spot) : Nat :=
  if s.link ∈ links then links.idxOf s.link else min s.index (links.length - 1)

def back (viewer : Nat) (rows : List Row) : Option Spot → Target
  | none => .billboard
  | some s =>
    if s.viewer = viewer then
      match rows.find? (·.id == s.row) with
      | some r => if r.links = [] then .billboard else .item r.id (placeIn r.links s)
      | none => .billboard
    else .billboard

/-- Nothing saved (the first time Home opens): the billboard. -/
theorem first_open (viewer : Nat) (rows : List Row) : back viewer rows none = .billboard := rfl

/-- Another viewer's spot is never used. -/
theorem other_viewer (viewer : Nat) (rows : List Row) (s : Spot) (h : s.viewer ≠ viewer) :
    back viewer rows (some s) = .billboard := by
  simp [back, h]

theorem placeIn_lt (links : List Nat) (s : Spot) (h : links ≠ []) :
    placeIn links s < links.length := by
  have hl : 0 < links.length := List.length_pos_iff.mpr h
  unfold placeIn
  split
  · next hm => exact List.idxOf_lt_length_iff.mpr hm
  · omega

/-- The selection always lands on a title that is there. -/
theorem back_in_range (viewer : Nat) (rows : List Row) (s : Spot) (row index : Nat)
    (h : back viewer rows (some s) = .item row index) :
    ∃ r ∈ rows, r.id = row ∧ index < r.links.length := by
  simp only [back] at h
  split at h
  · split at h
    · next r hr =>
      split at h
      · cases h
      · next hne =>
        cases h
        exact ⟨r, List.mem_of_find?_eq_some hr, rfl, placeIn_lt r.links s hne⟩
    · cases h
  · cases h

/-- A title still in its row gets the selection back, even when the row moved around it. -/
theorem same_title (viewer : Nat) (rows : List Row) (s : Spot) (r : Row)
    (hv : s.viewer = viewer) (hr : rows.find? (·.id == s.row) = some r) (hm : s.link ∈ r.links) :
    ∃ i, back viewer rows (some s) = .item r.id i ∧ r.links[i]? = some s.link := by
  have hne : r.links ≠ [] := List.ne_nil_of_mem hm
  refine ⟨r.links.idxOf s.link, ?_, ?_⟩
  · simp [back, hv, hr, hne, placeIn, hm]
  · have hlt := List.idxOf_lt_length_iff.mpr hm
    rw [List.getElem?_eq_getElem hlt, List.getElem_idxOf hlt]

/-! ## While Home is loading -/

inductive Step where
  | wait
  | go (t : Target)
  /-- the first title, in place of a billboard that isn't there -/
  | standIn (row : Nat)
deriving Repr, DecidableEq

/-- The saved row is there and has titles. -/
def rowThere (rows : List Row) (s : Spot) : Bool :=
  match rows.find? (·.id == s.row) with
  | some r => !r.links.isEmpty
  | none => false

def missing (viewer : Nat) (rows : List Row) : Option Spot → Bool
  | none => false
  | some s => s.viewer == viewer && !rowThere rows s

def step (loading billboard : Bool) (viewer : Nat) (rows : List Row) (spot : Option Spot) : Step :=
  if missing viewer rows spot && loading then .wait
  else match back viewer rows spot with
    | .item r i => .go (.item r i)
    | .billboard =>
      if billboard then .go .billboard
      else if loading then .wait
      else match rows with
        | [] => .wait
        | r :: _ => .standIn r.id

/-- A row that is still loading is waited for: nothing else gets selected, so the spot stays. -/
theorem loading_keeps_spot (billboard : Bool) (viewer : Nat) (rows : List Row) (s : Spot)
    (hv : s.viewer = viewer) (hr : rowThere rows s = false) :
    step true billboard viewer rows (some s) = .wait := by
  simp [step, missing, hv, hr]

/-- The first title never stands in for the billboard while Home is loading. -/
theorem no_stand_in_while_loading (billboard : Bool) (viewer : Nat) (rows : List Row)
    (spot : Option Spot) (r : Nat) : step true billboard viewer rows spot ≠ .standIn r := by
  unfold step
  split
  · simp
  · split
    · simp
    · cases billboard <;> simp

/-- With the billboard there, it is never passed over for the first title. -/
theorem no_stand_in_with_billboard (loading : Bool) (viewer : Nat) (rows : List Row)
    (spot : Option Spot) (r : Nat) : step loading true viewer rows spot ≠ .standIn r := by
  unfold step
  split
  · simp
  · split <;> simp

/-- After the wait Home always selects something, as long as it has a row. -/
theorem done_loading_selects (billboard : Bool) (viewer : Nat) (rows : List Row)
    (spot : Option Spot) (h : rows ≠ []) : step false billboard viewer rows spot ≠ .wait := by
  unfold step
  simp only [Bool.and_false, Bool.false_eq_true, ite_false]
  split
  · simp
  · cases billboard
    · cases rows with
      | nil => exact absurd rfl h
      | cons => simp
    · simp

/-- Whether the selection moves from the stand-in to a billboard that came in later.
`pressed`: a key or Back since the title was selected, or the key that selected it. -/
def moveUp (standIn pressed billboard : Bool) : Bool := standIn && !pressed && billboard

/-- A pressed key keeps the selection where the person has it. -/
theorem pressed_stays (standIn billboard : Bool) : moveUp standIn true billboard = false := by
  cases standIn <;> rfl

/-- A title selected on purpose is never left. -/
theorem chosen_stays (pressed billboard : Bool) : moveUp false pressed billboard = false := rfl

end TvHomeFocus
