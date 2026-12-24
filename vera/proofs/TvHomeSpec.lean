/-!
# Home on the native TV app (tvui/home/TvHomeRules.kt)

Four rules of the TV's Home, each a pure function in `TvHomeRules.kt` and tested in `TvHomeRulesTest`.

**Rows.** Continue watching, Airing this week, Moods and My List come first, in that order, each only when it has
something in it. A Kids viewer gets no Airing this week and no Moods. The viewer's own rows follow, in their saved
order (that order comes from the phone's `veraHomeRows`, proved in its own files), and nothing changes it here.

**My List.** The newest of the library first (sorted before this rule), the ones taken out of every list (`gone`)
left out, then at most 20, and a "See all" card only when one shows.

**Back.** With a billboard, Back from anywhere on Home goes to Play, and on Play it's the app's own (the toast, then
leaving). Without one, Back from a card goes to its row's first card, from that first card to the top bar, and from
the bar it's the app's own. Either way the app's own step comes within three presses.

**The billboard turns** only when nothing is open over Home, the billboard is on the screen, a wait is set, and that
wait has passed since the last key and since the last turn.
-/

namespace TvHome

/-! ## Rows -/

inductive Kind where
  | cont
  | airing
  | moods
  | list
  | viewer (n : Nat)
deriving DecidableEq, Repr

/-- What Home has: whether each of its own rows has anything, and whether the viewer is a child. -/
structure Have where
  cont : Bool
  airing : Bool
  moods : Bool
  list : Bool
  kids : Bool

/-- Home's own rows, top to bottom. -/
def own (h : Have) : List Kind :=
  (if h.cont then [Kind.cont] else []) ++
  (if h.airing && !h.kids then [Kind.airing] else []) ++
  (if h.moods && !h.kids then [Kind.moods] else []) ++
  (if h.list then [Kind.list] else [])

/-- Every row of Home: its own, then the viewer's ([vs], already in their order). -/
def rows (h : Have) (vs : List Nat) : List Kind := own h ++ vs.map Kind.viewer

theorem own_first (h : Have) (vs : List Nat) : (rows h vs).take (own h).length = own h := by
  simp [rows]

theorem viewer_order_kept (h : Have) (vs : List Nat) : (rows h vs).drop (own h).length = vs.map Kind.viewer := by
  simp [rows]

theorem viewer_not_own (h : Have) (n : Nat) : Kind.viewer n ∉ own h := by
  unfold own
  cases h.cont <;> cases h.airing <;> cases h.moods <;> cases h.list <;> cases h.kids <;> simp

theorem kids_no_airing (h : Have) (vs : List Nat) (hk : h.kids = true) : Kind.airing ∉ rows h vs := by
  unfold rows own
  simp only [hk, Bool.not_true, Bool.and_false]
  cases h.cont <;> cases h.list <;> simp

theorem kids_no_moods (h : Have) (vs : List Nat) (hk : h.kids = true) : Kind.moods ∉ rows h vs := by
  unfold rows own
  simp only [hk, Bool.not_true, Bool.and_false]
  cases h.cont <;> cases h.list <;> simp

theorem empty_continue_absent (h : Have) (vs : List Nat) (hc : h.cont = false) : Kind.cont ∉ rows h vs := by
  unfold rows own
  simp only [hc]
  cases h.airing <;> cases h.moods <;> cases h.list <;> cases h.kids <;> simp

theorem empty_list_absent (h : Have) (vs : List Nat) (hl : h.list = false) : Kind.list ∉ rows h vs := by
  unfold rows own
  simp only [hl]
  cases h.cont <;> cases h.airing <;> cases h.moods <;> cases h.kids <;> simp

/-- Continue watching, when it's there, is the first row. -/
theorem continue_on_top (h : Have) (vs : List Nat) (hc : h.cont = true) : (rows h vs).head? = some Kind.cont := by
  simp [rows, own, hc]

/-! ## My List -/

def most : Nat := 20

/-- [newest]: the library, newest first. [gone]: taken out of every list. -/
def myList (gone : List Nat) (newest : List Nat) : List Nat := (newest.filter (fun x => !gone.contains x)).take most

/-- "See all" ends the row exactly when the row has a poster. -/
def seeAll (gone : List Nat) (newest : List Nat) : Bool := !(myList gone newest).isEmpty

theorem myList_short (gone newest : List Nat) : (myList gone newest).length ≤ most := by
  simp only [myList, List.length_take]
  exact Nat.min_le_left _ _

theorem myList_not_gone (gone newest : List Nat) (x : Nat) (hx : x ∈ myList gone newest) : x ∉ gone := by
  unfold myList at hx
  have := List.mem_of_mem_take hx
  simp [List.mem_filter] at this
  exact this.2

/-- The newest ones: what's shown is where the newest-first list starts, once the gone are out. -/
theorem myList_newest (gone newest : List Nat) : myList gone newest <+: newest.filter (fun x => !gone.contains x) := by
  simpa [myList] using List.take_prefix most (newest.filter (fun x => !gone.contains x))

theorem seeAll_iff (gone newest : List Nat) : seeAll gone newest = true ↔ myList gone newest ≠ [] := by
  simp [seeAll]

/-! ## Back -/

/-- Where the ring is on Home: Play, another billboard button, the [i]th card of a row, or the top bar. -/
inductive Spot where
  | play
  | billboard
  | card (i : Nat)
  | bar
deriving DecidableEq, Repr

/-- Where Home's own Back goes ([bb]: there's a billboard); none: Home has nothing more, the app takes Back. -/
def back (bb : Bool) : Spot → Option Spot
  | .play => none
  | .billboard => if bb then some .play else none
  | .card i => if bb then some .play else if i = 0 then some .bar else some (.card 0)
  | .bar => if bb then some .play else none

/-- Back pressed [n] times, Home's own steps only; none once the app has taken it. -/
def presses (bb : Bool) : Nat → Spot → Option Spot
  | 0, s => some s
  | n + 1, s => (back bb s).bind (presses bb n)

theorem billboard_to_play (s : Spot) (hs : s ≠ .play) : back true s = some .play := by
  cases s <;> simp_all [back]

theorem play_is_the_apps : back true .play = none := rfl

theorem card_to_first (i : Nat) (hi : i ≠ 0) : back false (.card i) = some (.card 0) := by
  simp [back, hi]

theorem first_to_bar : back false (.card 0) = some .bar := rfl

theorem bar_is_the_apps : back false .bar = none := rfl

/-- Whatever the spot, the app's own Back (the toast, then leaving) comes within three presses. -/
theorem ends (bb : Bool) (s : Spot) : presses bb 3 s = none := by
  cases bb <;> cases s
  case card i =>
    · by_cases h : i = 0
      · subst h; rfl
      · simp [presses, back, h, Option.bind]
  case card i => rfl
  all_goals rfl

/-! ## The billboard turning -/

structure Turn where
  now : Nat
  lastKey : Nat
  lastTurn : Nat
  /-- the wait in ms; 0: it doesn't turn (one title, "Don't rotate", animations off) -/
  wait : Nat
  covered : Bool
  shown : Bool

def due (t : Turn) : Bool :=
  !t.covered && t.shown && decide (t.wait > 0) && decide (t.now ≥ max t.lastKey t.lastTurn + t.wait)

theorem never_covered (t : Turn) (h : t.covered = true) : due t = false := by
  simp [due, h]

theorem never_off_screen (t : Turn) (h : t.shown = false) : due t = false := by
  simp [due, h]

theorem waits_after_key (t : Turn) (h : t.now < t.lastKey + t.wait) : due t = false := by
  simp only [due]
  have : ¬ (t.now ≥ max t.lastKey t.lastTurn + t.wait) := by
    have := Nat.le_max_left t.lastKey t.lastTurn
    omega
  simp [this]

theorem waits_after_turn (t : Turn) (h : t.now < t.lastTurn + t.wait) : due t = false := by
  simp only [due]
  have : ¬ (t.now ≥ max t.lastKey t.lastTurn + t.wait) := by
    have := Nat.le_max_right t.lastKey t.lastTurn
    omega
  simp [this]

theorem no_wait_no_turn (t : Turn) (h : t.wait = 0) : due t = false := by
  simp [due, h]

/-- Left alone long enough, with nothing over it, it turns. -/
theorem turns_when_left (t : Turn) (hc : t.covered = false) (hs : t.shown = true) (hw : t.wait > 0)
    (ht : t.now ≥ max t.lastKey t.lastTurn + t.wait) : due t = true := by
  simp [due, hc, hs, hw, ht]

end TvHome
