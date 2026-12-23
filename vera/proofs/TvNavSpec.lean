/-!
# The TV's native screens: focus, Back, OK and the first screen

The rules of `tv/app/src/tv/java/com/notdxbi/dxbi/tv/tvui/focus/`, `tvui/TvLink.kt` and `tvui/TvFirst.kt`.

**Focus is a name, not a thing on the screen.** The control the remote is on is an id Vera keeps itself. A control
that goes away (a list reloads, a card is removed) can't take the focus with it: `settle` always answers with a
control that is on the page. `Focus.wanted` is where the viewer put it and `Focus.shown` where the ring is. A list
still loading doesn't have the wanted card yet, so a stand-in is shown and the card gets the ring once it's there.
`settle` mirrors `TvFocus.settle`.

**A direction.** `TvFocusRules.move` asks its rules in order (the next one in the row, the row's own way out, the
nearest one elsewhere, the top bar); `move` is that chain. Distances on the screen are left out: a rule here is any
answer at all, and an answer that isn't on the page is skipped. While a layer (a menu, a panel, a dialog) is open
the page is the layer, so no direction leaves it.

**Long lists.** Only what is near the screen is drawn, so a rule that asks the screen what comes next would stop at
its edge. A row, a grid or a column of rows says all its names instead (`TvListed`), drawn or not, and the rules go by
their order: `ahead` and `behind` along a row, `gridDown` and `gridUp` in a grid, `below` and `above` from row to
row. The list scrolls to the ring, never the other way round. A held arrow waits until the ring's own control is
drawn (`held`), so the ring can't run away from what is on the screen.

**Back.** `back` is the list in order, first match wins. Every step it answers takes something away, so pressing
Back enough times always leaves the app, from anywhere, and never by surprise: from Home only after the notice.

**OK.** A press is on release, a hold after 480 ms. One push of the button does one thing at most.

`TvFocusRulesTest`, `TvListedTest`, `TvNavTest`, `TvOkKeyTest`, `TvLinkTest` and `TvFirstTest` (tv/app/src/testTv) check the same cases.
-/

namespace TvNav

abbrev Id := Nat

/-! ## Focus -/

/-- Controls that belong together: a row, a list, a grid, the top bar (`nav`). -/
structure Group where
  id : Nat
  items : List Id
  nav : Bool := false
  /-- its place from the top in a column of rows (`TvColumn`) -/
  line : Option Nat := none
  /-- the one that is on: the top bar's tab of this page -/
  on : Option Id := none
deriving Repr, DecidableEq

/-- What the remote can reach: one screen, or the top layer over it. -/
abbrev Page := List Group

def ids (p : Page) : List Id := p.flatMap (·.items)

/-- `x` if it's there, else nothing. -/
def has (l : List Id) (x : Option Id) : Option Id := x.filter (· ∈ l)

theorem has_mem {l : List Id} {x : Option Id} {y : Id} (h : has l x = some y) : y ∈ l := by
  simp [has, Option.filter_eq_some_iff] at h
  exact h.2

theorem has_self {l : List Id} {x : Id} (h : x ∈ l) : has l (some x) = some x := by
  simp [has, Option.filter, h]

/-- The row of a column that takes the place of the one with this `id`, which went away (its last title was removed):
the next one that is still there, else the one before it. -/
def standIn (before after : Page) (id : Nat) : Option Group :=
  let rows := before.filter (·.line.isSome)
  let next := (rows.dropWhile (·.id != id)).tail
  let prev := (rows.takeWhile (·.id != id)).reverse
  (next ++ prev).findSome? (fun r => after.find? (fun g => g.id == r.id && !g.items.isEmpty))

/-- The control now standing where `x` stood: the same place in the same group, or its last one. `into`: where a row
is entered (`enter`), for the one that took the place of a row that's gone. -/
def neighbour (into : Group → Option Id) (before after : Page) (x : Id) : Option Id :=
  match before.find? (fun g => x ∈ g.items) with
  | none => none
  | some g =>
    match after.find? (fun h => h.id == g.id && !h.items.isEmpty) with
    | some h => h.items[min (g.items.idxOf x) (h.items.length - 1)]?
    | none => if g.line.isSome then (standIn before after g.id).bind into else none

structure Focus where
  wanted : Option Id
  shown : Option Id
deriving Repr, DecidableEq

/-- The page's own first control: not the top bar's while there is another. With nothing else there, its own tab. -/
def first (p : Page) : Option Id :=
  (ids (p.filter (!·.nav))).head? <|> p.findSome? (fun g => has g.items g.on) <|> (ids p).head?

/-- Where the ring is after the page changed from `before` to `after`. `start`: the screen's own first choice. -/
def place (into : Group → Option Id) (before after : Page) (start : Option Id) (f : Focus) : Option Id :=
  has (ids after) f.wanted
    <|> has (ids after) f.shown
    <|> has (ids after) (f.shown.bind (neighbour into before after))
    <|> has (ids after) start
    <|> first after

def settle (into : Group → Option Id) (before after : Page) (start : Option Id) (f : Focus) : Focus :=
  { f with shown := place into before after start f }

theorem first_mem {p : Page} {x : Id} (h : first p = some x) : x ∈ ids p := by
  unfold first at h
  cases hb : (ids (p.filter (!·.nav))).head? with
  | none =>
    cases ho : p.findSome? (fun g => has g.items g.on) with
    | none =>
      simp [hb, ho] at h
      exact List.mem_of_mem_head? h
    | some y =>
      simp [hb, ho] at h
      subst h
      obtain ⟨g, hg, hy⟩ := List.exists_of_findSome?_eq_some ho
      exact List.mem_flatMap.mpr ⟨g, hg, has_mem hy⟩
  | some y =>
    simp [hb] at h
    subst h
    have := List.mem_of_mem_head? hb
    simp only [ids, List.mem_flatMap] at this ⊢
    obtain ⟨g, hg, hy⟩ := this
    exact ⟨g, (List.mem_filter.mp hg).1, hy⟩

theorem first_some {p : Page} (h : ids p ≠ []) : (first p).isSome := by
  unfold first
  cases (ids (p.filter (!·.nav))).head? with
  | some _ => rfl
  | none =>
    cases p.findSome? (fun g => has g.items g.on) with
    | some _ => rfl
    | none =>
      cases hi : ids p with
      | nil => exact absurd hi h
      | cons _ _ => rfl

/-- A page with nothing of its own (it only says something) has the ring on its own tab, not on the first one. -/
theorem first_tab {bar : Group} {t : Id} (hn : bar.nav) (ht : bar.on = some t) (hm : t ∈ bar.items) :
    first [bar] = some t := by
  simp [first, ids, hn, ht, has_self hm]

/-- **Focus is never lost**: a page with anything on it has the ring on one of its own controls. -/
theorem settle_on_page (into : Group → Option Id) (before after : Page) (start : Option Id) (f : Focus) (h : ids after ≠ []) :
    ∃ x ∈ ids after, (settle into before after start f).shown = some x := by
  simp only [settle, place]
  cases h1 : has (ids after) f.wanted with
  | some x => exact ⟨x, has_mem h1, rfl⟩
  | none =>
  cases h2 : has (ids after) f.shown with
  | some x => exact ⟨x, has_mem h2, rfl⟩
  | none =>
  cases h3 : has (ids after) (f.shown.bind (neighbour into before after)) with
  | some x => exact ⟨x, has_mem h3, rfl⟩
  | none =>
  cases h4 : has (ids after) start with
  | some x => exact ⟨x, has_mem h4, rfl⟩
  | none =>
  cases h5 : first after with
  | some x => exact ⟨x, first_mem h5, rfl⟩
  | none =>
    have := first_some h
    simp [h5] at this

/-- The control the viewer chose has the ring whenever it's there, also after a reload took it away for a moment. -/
theorem settle_wanted (into : Group → Option Id) (before after : Page) (start : Option Id) (f : Focus) (x : Id)
    (hw : f.wanted = some x) (hx : x ∈ ids after) : (settle into before after start f).shown = some x := by
  simp [settle, place, hw, has_self hx]

/-- A stand-in stays put while more of the page comes in: the ring doesn't walk around by itself. -/
theorem settle_stays (into : Group → Option Id) (before after : Page) (start : Option Id) (f : Focus) (x : Id)
    (hw : has (ids after) f.wanted = none) (hs : f.shown = some x) (hx : x ∈ ids after) :
    (settle into before after start f).shown = some x := by
  simp [settle, place, hw, hs, has_self hx]

/-- Settling never forgets where the viewer was: only a key does ([moved]). -/
theorem settle_keeps_wanted (into : Group → Option Id) (before after : Page) (start : Option Id) (f : Focus) :
    (settle into before after start f).wanted = f.wanted := rfl

/-- Settling twice is settling once. -/
theorem settle_twice (into : Group → Option Id) (before after : Page) (start : Option Id) (f : Focus) :
    settle into after after start (settle into before after start f) = settle into before after start f := by
  by_cases h : ids after = []
  · have hh : ∀ y, has (ids after) y = none := by
      intro y; cases y <;> simp [has, h, Option.filter]
    have hf : first after = none := by
      cases hfa : first after with
      | none => rfl
      | some x => have := first_mem hfa; simp [h] at this
    simp [settle, place, hh, hf]
  · obtain ⟨x, hx, hs⟩ := settle_on_page into before after start f h
    cases hw : has (ids after) f.wanted with
    | some y =>
      have h1 : (settle into before after start f).shown = some y := by simp [settle, place, hw]
      have h2 : (settle into after after start (settle into before after start f)).shown = some y := by
        simp [settle, place, hw]
      have h3 := settle_keeps_wanted into before after start f
      have h4 := settle_keeps_wanted into after after start (settle into before after start f)
      cases ha : settle into after after start (settle into before after start f)
      cases hb : settle into before after start f
      simp_all
    | none =>
      have h2 := settle_stays into after after start (settle into before after start f) x hw hs hx
      have h4 := settle_keeps_wanted into after after start (settle into before after start f)
      cases ha : settle into after after start (settle into before after start f)
      cases hb : settle into before after start f
      simp_all

/-- OK on the control with the ring makes it the viewer's own choice. `press` mirrors `TvFocus.chosen`. -/
def press (f : Focus) : Focus := { f with wanted := f.shown }

/-- What OK opened starts on its own first choice, also when the ring only stood in for a control from an earlier
visit: that one doesn't get it (the sign-in form opened again, from a code page the viewer didn't move on). -/
theorem press_opens_on_start (into : Group → Option Id) (before after : Page) (f : Focus) (x s : Id) (hs : f.shown = some x)
    (hx : x ∉ ids after) (hn : neighbour into before after x = none) (h : s ∈ ids after) :
    (settle into before after (some s) (press f)).shown = some s := by
  have hx' : has (ids after) (some x) = none := by simp [has, Option.filter, hx]
  have hnone : has (ids after) none = none := rfl
  simp [settle, place, press, hs, hx', hn, hnone, has_self h]

/-- A title taken out of a row, drawn or not: the ring is on the one now in its place, or on the row's new last one. -/
theorem removed_neighbour (into : Group → Option Id) (g h : Group) (x : Id) (hx : x ∈ g.items) (hid : h.id = g.id)
    (hne : h.items ≠ []) :
    ∃ y ∈ h.items, neighbour into [g] [h] x = some y ∧ h.items[min (g.items.idxOf x) (h.items.length - 1)]? = some y := by
  have hl : 0 < h.items.length := List.length_pos_iff.mpr hne
  have hb : min (g.items.idxOf x) (h.items.length - 1) < h.items.length := by omega
  refine ⟨h.items[min (g.items.idxOf x) (h.items.length - 1)], List.getElem_mem hb, ?_, List.getElem?_eq_getElem hb⟩
  simp [neighbour, hx, hid, hne, List.getElem?_eq_getElem hb]

/-- The row went with its last title: the ring goes to a row that is there, wherever that one is on the screen. -/
theorem standIn_there (before after : Page) (id : Nat) (g : Group) (h : standIn before after id = some g) :
    g ∈ after ∧ g.items ≠ [] := by
  unfold standIn at h
  obtain ⟨r, _, hr⟩ := List.exists_of_findSome?_eq_some h
  have hm := List.mem_of_find?_eq_some hr
  have hp := List.find?_some hr
  refine ⟨hm, ?_⟩
  simp at hp
  exact hp.2

/-- And while any other row of the column is left there is one to go to. -/
theorem standIn_some (before after : Page) (id : Nat) (r g : Group) (hr : r ∈ before) (hl : r.line.isSome)
    (hid : r.id ≠ id) (hg : g ∈ after) (hgr : g.id = r.id) (hne : g.items ≠ []) :
    (standIn before after id).isSome := by
  unfold standIn
  rw [List.findSome?_isSome_iff]
  have hmem : r ∈ before.filter (·.line.isSome) := List.mem_filter.mpr ⟨hr, hl⟩
  refine ⟨r, ?_, ?_⟩
  · have hsplit := List.takeWhile_append_dropWhile (p := (·.id != id)) (l := before.filter (·.line.isSome))
    rw [← hsplit, List.mem_append] at hmem
    simp only [List.mem_append, List.mem_reverse]
    rcases hmem with h1 | h2
    · exact Or.inr h1
    · left
      cases hd : (before.filter (·.line.isSome)).dropWhile (·.id != id) with
      | nil => simp [hd] at h2
      | cons a t =>
        have ha := List.head_dropWhile_not (p := fun (g : Group) => g.id != id) (l := before.filter (·.line.isSome)) (by simp [hd])
        simp [hd] at ha h2 ⊢
        rcases h2 with e | h2
        · exact absurd (e ▸ ha) hid
        · exact h2
  · rw [List.find?_isSome]
    exact ⟨g, hg, by simp [hgr, hne]⟩

/-! ## A direction -/

/-- The rules' answers in order; the first one that is on the page. Nothing there: the ring stays. -/
def move (p : Page) (f : Id) (answers : List (Option Id)) : Id :=
  (answers.findSome? (has (ids p))).getD f

/-- No direction leaves the page: from a layer never to the screen under it. -/
theorem move_on_page (p : Page) (f : Id) (answers : List (Option Id)) (h : f ∈ ids p) :
    move p f answers ∈ ids p := by
  unfold move
  cases hs : answers.findSome? (has (ids p)) with
  | none => simpa using h
  | some y =>
    obtain ⟨a, _, ha⟩ := List.exists_of_findSome?_eq_some hs
    simpa using has_mem ha

/-- Down from the top bar: where the viewer was on the page (`body`), the screen's first choice, the page's first
control. The bar's own ones don't count, also not as the first choice of a page that starts on its tab. -/
def barDown (p : Page) (body start : Option Id) : List (Option Id) :=
  let own := ids (p.filter (!·.nav))
  [has own body, has own start, own.head?]

/-- Down from the bar gets to the page whenever there is something on it. -/
theorem barDown_reaches (p : Page) (f : Id) (body start : Option Id) (h : ids (p.filter (!·.nav)) ≠ []) :
    move p f (barDown p body start) ∈ ids (p.filter (!·.nav)) := by
  have sub : ∀ y ∈ ids (p.filter (!·.nav)), y ∈ ids p := by
    intro y hy
    simp only [ids, List.mem_flatMap] at hy ⊢
    obtain ⟨g, hg, hy⟩ := hy
    exact ⟨g, (List.mem_filter.mp hg).1, hy⟩
  have own : ∀ a ∈ barDown p body start, ∀ y, a = some y → y ∈ ids (p.filter (!·.nav)) := by
    intro a ha y hy
    simp only [barDown, List.mem_cons, List.not_mem_nil, or_false] at ha
    rcases ha with e | e | e
    · exact has_mem (e ▸ hy)
    · exact has_mem (e ▸ hy)
    · exact List.mem_of_mem_head? (e ▸ hy)
  unfold move
  cases hs : (barDown p body start).findSome? (has (ids p)) with
  | some y =>
    obtain ⟨a, ha, hy⟩ := List.exists_of_findSome?_eq_some hs
    cases a with
    | none => simp [has] at hy
    | some z =>
      have hz := own _ ha z rfl
      rw [has_self (sub z hz)] at hy
      simp only [Option.some.injEq] at hy
      simpa [← hy] using hz
  | none =>
    obtain ⟨x, l, hi⟩ := List.exists_cons_of_ne_nil h
    have hx : x ∈ ids (p.filter (!·.nav)) := by simp [hi]
    have hn := List.findSome?_eq_none_iff.mp hs (some x) (by simp [barDown, hi])
    rw [has_self (sub x hx)] at hn
    cases hn

/-- With nothing on the page, Down leaves the ring where it is. -/
theorem barDown_stays (p : Page) (f : Id) (body start : Option Id) (h : ids (p.filter (!·.nav)) = []) :
    move p f (barDown p body start) = f := by
  have none_left : (barDown p body start).findSome? (has (ids p)) = none := by
    apply List.findSome?_eq_none_iff.mpr
    intro a ha
    have e : a = none := by
      cases body <;> cases start <;> simpa [barDown, h, has, Option.filter] using ha
    simp [e, has]
  simp [move, none_left]

/-- Up from the bar has no answers: the ring stays, also with the page scrolled up behind it. -/
theorem barUp_stays (p : Page) (f : Id) : move p f [] = f := rfl

/-- Along a row or a list: the next one or the one before, and no wrapping at the ends. -/
def ahead (l : List Id) (x : Id) : Option Id := if x ∈ l then l[l.idxOf x + 1]? else none
def behind (l : List Id) (x : Id) : Option Id :=
  if x ∈ l ∧ 0 < l.idxOf x then l[l.idxOf x - 1]? else none

/-- One step on and one step back is where you were (each control is in a group once). -/
theorem ahead_behind (l : List Id) (x y : Id) (hn : l.Nodup) (h : ahead l x = some y) :
    behind l y = some x := by
  unfold ahead at h
  split at h
  · next hx =>
    have hlt : l.idxOf x < l.length := List.idxOf_lt_length_iff.mpr hx
    obtain ⟨hi, hy⟩ := List.getElem?_eq_some_iff.mp h
    have hidx : l.idxOf y = l.idxOf x + 1 := by
      rw [← hy]; exact hn.idxOf_getElem _ hi
    have hym : y ∈ l := hy ▸ List.getElem_mem hi
    simp [behind, hym, hidx, List.getElem?_eq_getElem hlt, List.getElem_idxOf hlt]
  · cases h

/-! ### Long lists: by their names, drawn or not -/

/-- From one row of a column to the next that has anything in it. `lines`: the rows that do, from the top. -/
def below (lines : List Nat) (l : Nat) : Option Nat := lines.find? (l < ·)
def above (lines : List Nat) (l : Nat) : Option Nat := lines.reverse.find? (· < l)

theorem below_later {lines : List Nat} {l m : Nat} (h : below lines l = some m) : m ∈ lines ∧ l < m :=
  ⟨List.mem_of_find?_eq_some h, by simpa using List.find?_some h⟩

theorem above_earlier {lines : List Nat} {l m : Nat} (h : above lines l = some m) : m ∈ lines ∧ m < l :=
  ⟨by simpa using List.mem_of_find?_eq_some h, by simpa using List.find?_some h⟩

/-- **Down isn't stopped by the edge of the screen**: while a row further down has anything in it, Down goes on.
What is drawn isn't asked. -/
theorem below_goes_on {lines : List Nat} {l m : Nat} (hm : m ∈ lines) (h : l < m) : (below lines l).isSome := by
  rw [below, List.find?_isSome]; exact ⟨m, hm, by simpa using h⟩

theorem above_goes_on {lines : List Nat} {l m : Nat} (hm : m ∈ lines) (h : m < l) : (above lines l).isSome := by
  rw [above, List.find?_isSome]; exact ⟨m, by simpa using hm, by simpa using h⟩

/-- Nothing is jumped over: no row with anything in it lies between. -/
theorem below_next {lines : List Nat} {l m k : Nat} (hs : lines.Pairwise (· < ·)) (h : below lines l = some m)
    (hk : k ∈ lines) (hl : l < k) : m ≤ k := by
  induction lines with
  | nil => cases hk
  | cons a t ih =>
    have hp := List.pairwise_cons.mp hs
    unfold below at h
    rw [List.find?_cons] at h
    by_cases ha : l < a
    · simp [ha] at h
      subst h
      rcases List.mem_cons.mp hk with e | e
      · omega
      · exact Nat.le_of_lt (hp.1 k e)
    · simp [ha] at h
      rcases List.mem_cons.mp hk with e | e
      · omega
      · exact ih hp.2 h e

theorem above_next {lines : List Nat} {l m k : Nat} (hs : lines.Pairwise (· < ·)) (h : above lines l = some m)
    (hk : k ∈ lines) (hl : k < l) : k ≤ m := by
  have hr : lines.reverse.Pairwise (· > ·) := List.pairwise_reverse.mpr hs
  unfold above at h
  have hk' : k ∈ lines.reverse := by simpa using hk
  generalize lines.reverse = r at h hr hk'
  induction r with
  | nil => cases hk'
  | cons a t ih =>
    have hp := List.pairwise_cons.mp hr
    rw [List.find?_cons] at h
    by_cases ha : a < l
    · simp [ha] at h
      subst h
      rcases List.mem_cons.mp hk' with e | e
      · omega
      · exact Nat.le_of_lt (hp.1 k e)
    · simp [ha] at h
      rcases List.mem_cons.mp hk' with e | e
      · omega
      · exact ih h hp.2 e

/-- Down and then Up is the row you were on. -/
theorem below_above {lines : List Nat} {l m : Nat} (hs : lines.Pairwise (· < ·)) (hl : l ∈ lines)
    (h : below lines l = some m) : above lines m = some l := by
  have hlm := (below_later h).2
  cases ha : above lines m with
  | none => have := above_goes_on hl hlm; simp [ha] at this
  | some k =>
    obtain ⟨hk, hkm⟩ := above_earlier ha
    have h1 := above_next hs ha hl hlm
    have : ¬ l < k := fun hlk => by have := below_next hs h hk hlk; omega
    simp; omega

/-- A grid of `n` controls, `c` to a line. Down on the last line but one goes to the last control when the line under
it is too short to have one straight below. -/
def gridDown (n c i : Nat) : Option Nat :=
  if i + c < n then some (i + c) else if i / c < (n - 1) / c then some (n - 1) else none
def gridUp (c i : Nat) : Option Nat := if c ≤ i then some (i - c) else none

theorem gridDown_in (n c i j : Nat) (hi : i < n) (h : gridDown n c i = some j) : j < n := by
  unfold gridDown at h
  split at h
  · simp at h; omega
  · split at h
    · simp at h; omega
    · cases h

/-- Down goes exactly one line on. -/
theorem gridDown_line (n c i j : Nat) (hc : 0 < c) (hi : i < n) (h : gridDown n c i = some j) : j / c = i / c + 1 := by
  unfold gridDown at h
  split at h
  · simp at h
    rw [← h, Nat.add_div_right _ hc]
  · next hn =>
    split at h
    · next hl =>
      simp at h
      subst h
      have : (n - 1) / c ≤ (i + c) / c := Nat.div_le_div_right (by omega)
      rw [Nat.add_div_right _ hc] at this
      omega
    · cases h

/-- Down stops on the last line only. -/
theorem gridDown_stops (n c i : Nat) (hc : 0 < c) (hi : i < n) : gridDown n c i = none ↔ i / c = (n - 1) / c := by
  unfold gridDown
  have hle : i / c ≤ (n - 1) / c := Nat.div_le_div_right (by omega)
  split
  · next h =>
    have : (i + c) / c ≤ (n - 1) / c := Nat.div_le_div_right (by omega)
    rw [Nat.add_div_right _ hc] at this
    simp; omega
  · split <;> simp <;> omega

theorem gridUp_line (c i j : Nat) (hc : 0 < c) (h : gridUp c i = some j) : j / c + 1 = i / c ∧ j % c = i % c := by
  unfold gridUp at h
  split at h
  · next hci =>
    simp at h
    subst h
    exact ⟨by rw [← Nat.add_div_right _ hc]; congr 1; omega, (Nat.mod_eq_sub_mod hci).symm⟩
  · cases h

/-- Up stops on the first line only. -/
theorem gridUp_stops (c i : Nat) (hc : 0 < c) : gridUp c i = none ↔ i / c = 0 := by
  unfold gridUp
  split
  · next h => have := Nat.div_pos h hc; simp; omega
  · next h => simp [Nat.div_eq_of_lt (Nat.lt_of_not_le h)]

/-- One control of a list as a held arrow finds it: a repeat only counts once the ring's own control is drawn, a new
push of the key always does. -/
def held (again drawn : Bool) (here to : Id) : Id := if again && !drawn then here else to

/-- So a held arrow is never more than one step past what is drawn. -/
theorem held_waits (here to : Id) : held true false here to = here := rfl
theorem push_counts (drawn : Bool) (here to : Id) : held false drawn here to = to := by simp [held]

/-- Coming into a group that remembers: its last one, else the selected one, else its first choice, else its first. -/
def enter (g : Group) (last selected start : Option Id) : Option Id :=
  has g.items last <|> has g.items selected <|> has g.items start <|> g.items.head?

theorem enter_in_group (g : Group) (last selected start : Option Id) (h : g.items ≠ []) :
    ∃ x ∈ g.items, enter g last selected start = some x := by
  unfold enter
  cases h1 : has g.items last with
  | some x => exact ⟨x, has_mem h1, rfl⟩
  | none =>
  cases h2 : has g.items selected with
  | some x => exact ⟨x, has_mem h2, rfl⟩
  | none =>
  cases h3 : has g.items start with
  | some x => exact ⟨x, has_mem h3, rfl⟩
  | none =>
    cases hi : g.items with
    | nil => exact absurd hi h
    | cons a _ => exact ⟨a, by simp, by simp⟩

/-- What a group remembers when the ring leaves it from `shown`: what it did, unless that isn't there any more. Then the
ring was on a stand-in, and that is where the viewer was. -/
def leaves (g : Group) (last : Option Id) (shown : Id) : Option Id :=
  match has g.items last with
  | some x => some x
  | none => some shown

/-- Left from a control that stood in for one that's gone, a row is come back to there, not at its start. -/
theorem left_from_standin (g : Group) (last selected start : Option Id) (shown : Id) (h : shown ∈ g.items)
    (hl : has g.items last = none) : enter g (leaves g last shown) selected start = some shown := by
  simp [enter, leaves, hl, has_self h]

/-- What was remembered and is still there stays so (the field to come back to from the keyboard). -/
theorem left_keeps (g : Group) (last selected start : Option Id) (shown x : Id) (hl : has g.items last = some x) :
    enter g (leaves g last shown) selected start = some x := by
  simp [enter, leaves, hl, has_self (has_mem hl)]

/-! ## Back -/

inductive Screen where
  /-- Vera isn't open yet: starting, sign in, or a viewer has to be picked -/
  | gate
  | home
  | other
deriving Repr, DecidableEq

/-- What Back looks at. Each `Bool` is one thing on this screen that Back undoes before it leaves the screen. -/
structure Here where
  screen : Screen
  /-- the screens under this one, the latest first -/
  stack : List Screen := []
  layers : Nat := 0
  /-- 1. a row picked up to move it -/
  lifted : Bool := false
  /-- the email and password form over the sign-in code -/
  typing : Bool := false
  /-- 2. the player, or finding a stream -/
  playing : Bool := false
  /-- 3. in the results of something typed -/
  results : Bool := false
  /-- 4. in a settings panel -/
  panel : Bool := false
  /-- 5. in a poster grid, below its first row -/
  deep : Bool := false
  /-- 6. History opened from a bar of Your stats -/
  fromDay : Bool := false
  /-- 6. on Your stats, away from its top -/
  below : Bool := false
  /-- 7. on a title page, away from its buttons -/
  offButtons : Bool := false
  /-- 9. on Home, away from Play -/
  offPlay : Bool := false
  /-- "Press Back again to leave Vera" is on the screen -/
  told : Bool := false
deriving Repr, DecidableEq

inductive Step where
  | dropLifted | closeLayer | toCode | stopPlaying | toKeyboard | toList | toFirstRow | toBar | toTop | toButtons
  | previous | toPlay | tell | home | leave
deriving Repr, DecidableEq

def back (s : Here) : Step :=
  if s.lifted then .dropLifted
  else if 0 < s.layers then .closeLayer
  else if s.typing then .toCode
  else if s.screen = .gate then .leave
  else if s.playing then .stopPlaying
  else if s.results then .toKeyboard
  else if s.panel then .toList
  else if s.deep then .toFirstRow
  else if s.fromDay then .toBar
  else if s.below then .toTop
  else if s.offButtons then .toButtons
  else if s.stack ≠ [] then .previous
  else if s.screen = .home then
    if s.offPlay then .toPlay else if s.told then .leave else .tell
  else .home

/-- What is left after the step. `there`: what the viewer finds on the screen they come back to. -/
def after (there : Here) (s : Here) : Here :=
  match back s with
  | .dropLifted => { s with lifted := false }
  | .closeLayer => { s with layers := s.layers - 1 }
  | .toCode => { s with typing := false }
  | .stopPlaying => { s with playing := false }
  | .toKeyboard => { s with results := false }
  | .toList => { s with panel := false }
  | .toFirstRow => { s with deep := false }
  | .toBar => { s with fromDay := false }
  | .toTop => { s with below := false }
  | .toButtons => { s with offButtons := false }
  | .previous =>
    { there with screen := s.stack.headD .home, stack := s.stack.tail, layers := 0, lifted := false }
  | .toPlay => { s with offPlay := false }
  | .tell => { s with told := true }
  | .home => { there with screen := .home, stack := [], layers := 0, lifted := false }
  | .leave => s

/-- What a screen itself still has to undo: ten things at most. -/
def inner (s : Here) : Nat :=
  s.typing.toNat + s.playing.toNat + s.results.toNat + s.panel.toNat + s.deep.toNat + s.fromDay.toNat + s.below.toNat
    + s.offButtons.toNat + s.offPlay.toNat + (!s.told).toNat

theorem inner_le (s : Here) : inner s ≤ 10 := by
  have h (b : Bool) : b.toNat ≤ 1 := by cases b <;> decide
  unfold inner
  have := h s.typing; have := h s.playing; have := h s.results; have := h s.panel; have := h s.deep; have := h s.fromDay
  have := h s.below; have := h s.offButtons; have := h s.offPlay; have := h (!s.told)
  omega

/-- How far the way out is, at most. -/
def far (s : Here) : Nat :=
  11 * (2 * s.stack.length + (if s.screen = .home then 0 else 1)) + inner s + s.layers + s.lifted.toNat

/-- **Every Back takes something away**, whatever the screen under this one looks like. -/
theorem back_closer (there s : Here) (h : back s ≠ .leave) : far (after there s) < far s := by
  have below1 := inner_le { there with screen := s.stack.headD .home, stack := s.stack.tail, layers := 0, lifted := false }
  have home1 := inner_le { there with screen := .home, stack := [], layers := 0, lifted := false }
  obtain ⟨screen, stack, layers, lifted, typing, playing, results, panel, deep, fromDay, below, offButtons, offPlay, told⟩ := s
  cases lifted
  case true => simp [after, back, far, inner]
  cases layers
  case succ => simp [after, back, far, inner]
  cases typing
  case true => simp [after, back, far, inner]; try omega
  cases screen
  case gate => simp [back] at h
  all_goals
    cases playing
    case true => simp [after, back, far, inner]; try omega
    cases results
    case true => simp [after, back, far, inner]; try omega
    cases panel
    case true => simp [after, back, far, inner]; try omega
    cases deep
    case true => simp [after, back, far, inner]; try omega
    cases fromDay
    case true => simp [after, back, far, inner]; try omega
    cases below
    case true => simp [after, back, far, inner]; try omega
    cases offButtons
    case true => simp [after, back, far, inner]; try omega
    cases stack
    case cons a t =>
      simp only [List.headD_cons, List.tail_cons] at below1
      simp [after, back, far]
      cases a <;> simp at below1 ⊢ <;> omega
  · cases offPlay
    case true => simp [after, back, far, inner]; try omega
    cases told
    case true => simp [back] at h
    simp [after, back, far, inner]
  · simp [after, back, far]
    omega

/-- What Back finds when it is pressed `n` times more. -/
def pressed (there : Here) : Nat → Here → Here
  | 0, s => s
  | n + 1, s => pressed there n (after there s)

/-- **Back always gets out**: pressed often enough it leaves the app, from any screen. -/
theorem back_leaves (there : Here) : ∀ k s, far s ≤ k → ∃ n, n ≤ k ∧ back (pressed there n s) = .leave := by
  intro k
  induction k with
  | zero =>
    intro s h
    refine ⟨0, by omega, ?_⟩
    by_cases hb : back s = .leave
    · exact hb
    · have := back_closer there s hb; omega
  | succ k ih =>
    intro s h
    by_cases hb : back s = .leave
    · exact ⟨0, by omega, hb⟩
    · have := back_closer there s hb
      obtain ⟨n, hn, hl⟩ := ih (after there s) (by omega)
      exact ⟨n + 1, by omega, hl⟩

/-- An open layer goes first, whatever is under it, and only that layer. -/
theorem back_closes_layer (there s : Here) (hd : s.lifted = false) (hl : 0 < s.layers) :
    after there s = { s with layers := s.layers - 1 } := by
  simp [after, back, hd, hl]

/-- Opening a layer and pressing Back is where you were. -/
theorem open_back (there s : Here) (hd : s.lifted = false) :
    after there { s with layers := s.layers + 1 } = s := by
  cases s
  simp_all [after, back]

/-- From an open screen Back leaves the app only on Home, on Play, with nothing under it, once the viewer was told. -/
theorem leaves_only_told (s : Here) (hs : s.screen ≠ .gate) (h : back s = .leave) :
    s.screen = .home ∧ s.told = true ∧ s.offPlay = false ∧ s.stack = [] ∧ s.layers = 0 := by
  obtain ⟨screen, stack, layers, lifted, typing, playing, results, panel, deep, fromDay, below, offButtons, offPlay, told⟩ := s
  cases lifted <;> simp [back] at h
  cases layers <;> simp at h
  cases typing <;> simp at h
  cases screen <;> simp at hs h
  all_goals
    cases playing <;> simp at h
    cases results <;> simp at h
    cases panel <;> simp at h
    cases deep <;> simp at h
    cases fromDay <;> simp at h
    cases below <;> simp at h
    cases offButtons <;> simp at h
    cases stack <;> simp at h
  cases offPlay <;> cases told <;> simp at h ⊢

/-- While a viewer still has to be picked (or nobody is signed in) Back never opens a screen of the app. -/
theorem gate_never_opens (there s : Here) (hs : s.screen = .gate) : (after there s).screen = .gate := by
  cases hd : s.lifted <;> by_cases hl : 0 < s.layers <;> cases ht : s.typing <;> simp [after, back, hs, hd, hl, ht]

/-! ## OK -/

/-- One control under OK: `down` since when it was pushed, `fired` once its hold ran. -/
structure Ok where
  down : Option Id := none
  fired : Bool := false
deriving Repr, DecidableEq

inductive Key where
  /-- pushed on a control -/
  | push (x : Id)
  /-- Android repeats a key that is kept down -/
  | again
  /-- 480 ms passed; `holds`: this control has something to do on a hold -/
  | time (holds : Bool)
  | up
  /-- the ring went to another control, or a layer opened -/
  | moved
deriving Repr, DecidableEq

inductive Act where
  | press (x : Id)
  | hold (x : Id)
deriving Repr, DecidableEq

def ok (s : Ok) : Key → Ok × Option Act
  | .push x => ({ down := some x }, none)
  | .again => (s, none)
  | .time holds =>
    match s.down with
    | some x => if holds && !s.fired then ({ s with fired := true }, some (.hold x)) else (s, none)
    | none => (s, none)
  | .up =>
    match s.down with
    | some x => ({}, if s.fired then none else some (.press x))
    | none => ({}, none)
  | .moved => ({}, none)

def acts : Ok → List Key → List Act
  | _, [] => []
  | s, k :: ks => (ok s k).2.toList ++ acts (ok s k).1 ks

def pushes (ks : List Key) : Nat := ks.countP fun | .push _ => true | _ => false

def owed (s : Ok) : Nat := if s.down.isSome && !s.fired then 1 else 0

theorem acts_le (ks : List Key) : ∀ s, (acts s ks).length ≤ pushes ks + owed s := by
  induction ks with
  | nil => intro s; simp [acts]
  | cons k ks ih =>
    intro s
    have h := ih (ok s k).1
    obtain ⟨d, f⟩ := s
    have hp : pushes (k :: ks) = pushes ks + pushes [k] := by simp [pushes, List.countP_cons]
    rw [hp]
    simp only [acts, List.length_append]
    cases k with
    | time holds => cases d <;> cases f <;> cases holds <;> simp [ok, owed, pushes] at h ⊢ <;> omega
    | _ => cases d <;> cases f <;> simp [ok, owed, pushes] at h ⊢ <;> omega

/-- **One push does one thing at most**: a hold is never a press as well, and a key kept down doesn't repeat it. -/
theorem one_push_one_act (ks : List Key) : (acts {} ks).length ≤ pushes ks := by
  simpa [owed] using acts_le ks {}

/-- Letting go on another control than the one pushed does nothing (the ring moved, or a layer opened under it). -/
theorem moved_no_press (s : Ok) : (ok (ok s .moved).1 .up).2 = none := by
  simp [ok]

/-! ## Signing in with the code

Stremio's answers come late, out of order, or after a new code was asked for. Each is marked with the code it was
about (`gen`); `TvLink.next` is `link`. -/

inductive Link where
  /-- asking Stremio for a code -/
  | asking (gen : Nat)
  | showing (gen : Nat)
  /-- the phone said yes: Vera is signing in with it -/
  | entering (gen : Nat)
  /-- no code: the connection failed. "New code" tries again -/
  | failed (gen : Nat)
deriving Repr, DecidableEq

def Link.gen : Link → Nat
  | .asking g | .showing g | .entering g | .failed g => g

inductive Told where
  | code (gen : Nat)
  | noCode (gen : Nat)
  | waiting (gen : Nat)
  | yes (gen : Nat)
  /-- Stremio says so, or its five minutes are over -/
  | expired (gen : Nat)
  /-- signing in with the phone's yes didn't work -/
  | refused (gen : Nat)
  /-- the viewer pressed "New code" -/
  | fresh
deriving Repr, DecidableEq

def link (s : Link) : Told → Link
  | .code g => if s = .asking g then .showing g else s
  | .noCode g => if s = .asking g then .failed g else s
  | .waiting _ => s
  | .yes g => if s = .showing g then .entering g else s
  | .expired g => if s = .showing g then .asking (g + 1) else s
  | .refused g => if s = .entering g then .asking (g + 1) else s
  | .fresh => match s with
    | .entering _ => s
    | _ => .asking (s.gen + 1)

/-- A code is only ever replaced by a later one. -/
theorem link_gen (s : Link) (t : Told) : s.gen ≤ (link s t).gen := by
  cases t <;> cases s <;> simp only [link] <;> (try split) <;> simp_all [Link.gen]

/-- **A yes signs in only for the code on the screen**: one for an older code does nothing. -/
theorem link_enters (s : Link) (t : Told) (g : Nat) (h : link s t = .entering g) :
    s = .entering g ∨ (s = .showing g ∧ t = .yes g) := by
  cases t <;> cases s <;> simp only [link] at h <;> (try split at h) <;> simp_all

/-- While signing in, a second yes or another "New code" changes nothing. -/
theorem link_once (g : Nat) (t : Told) (h : t ≠ .refused g) : link (.entering g) t = .entering g := by
  cases t <;> simp_all [link]
  exact fun e => h e.symm

/-! ## The first screen -/

inductive First where
  | loading | signIn | who | problem | browse
deriving Repr, DecidableEq

/-- What is known at the start. -/
structure Start where
  /-- Stremio's engine runs and has said who is signed in -/
  ready : Bool
  signedIn : Bool
  guest : Bool
  /-- a viewer was picked since Vera opened -/
  picked : Bool
  /-- there are saved or fresh profiles -/
  known : Bool
  /-- the engine's own answer, not the saved one -/
  fresh : Bool
  /-- `veraStartupFreshOpens`, `veraStartupCanOpenCached`, `veraStartupWantsPicker` -/
  freshOpens : Bool
  cachedOpens : Bool
  wantsPicker : Bool
  problem : Bool
  /-- Stremio's page couldn't be loaded, or took too long -/
  unreachable : Bool
deriving Repr, DecidableEq

def firstScreen (s : Start) : First :=
  if !s.ready then (if s.unreachable then .problem else .loading)
  else if !s.signedIn && !s.guest then .signIn
  else if s.picked then .browse
  else if s.known && (if s.fresh then s.freshOpens else s.cachedOpens) then .browse
  else if s.problem then .problem
  else if s.known && s.wantsPicker then .who
  else .loading

/-- Nothing opens before someone signed in, or chose to go on without an account. -/
theorem browse_needs_account (s : Start) (h : firstScreen s = .browse) :
    s.ready = true ∧ (s.signedIn = true ∨ s.guest = true) := by
  unfold firstScreen at h
  repeat' split at h
  all_goals simp_all
  all_goals (cases hs : s.signedIn <;> simp_all)

/-- **A viewer who must pick (a PIN, several viewers) picks**: nothing opens without a choice or without the
rules that say none is needed. -/
theorem browse_needs_choice (s : Start) (hf : s.freshOpens = false) (hc : s.cachedOpens = false)
    (h : firstScreen s = .browse) : s.picked = true := by
  unfold firstScreen at h
  repeat' split at h
  all_goals simp_all

/-- A page that didn't load is said, and one that did isn't held back by an earlier failure. -/
theorem unreachable_told (s : Start) (hr : s.ready = false) (h : s.unreachable = true) : firstScreen s = .problem := by
  simp [firstScreen, hr, h]

theorem unreachable_over (s : Start) (hr : s.ready = true) :
    firstScreen s = firstScreen { s with unreachable := false } := by
  simp [firstScreen, hr]

/-- Signing out is always the sign-in screen, whoever was picked before. -/
theorem signed_out (s : Start) (hr : s.ready = true) (h1 : s.signedIn = false) (h2 : s.guest = false) :
    firstScreen s = .signIn := by
  simp [firstScreen, hr, h1, h2]

/-! ## Whose pages these are

Stremio's own word of who is watching and the answer to a pick on this TV come in any order. `pages` counts how often the
pages began anew, `cleared` how often what the last viewer did went as well. -/

structure Whose where
  who : Option Nat := none
  pages : Nat := 0
  cleared : Nat := 0

/-- What Stremio says: a viewer, or that the account went (with who is watching now, if anyone). -/
inductive Word where
  | seen (v : Nat)
  | left (v : Option Nat)

def Whose.anew (s : Whose) (who : Option Nat) : Whose := ⟨who, s.pages + 1, s.cleared + 1⟩

def hear (s : Whose) : Word → Whose
  | .seen v => if s.who = some v then s else if s.who = none then { s with who := some v } else s.anew (some v)
  | .left v => s.anew v

/-- The answer to picking `v`; `at'` is how it was when it was picked. -/
def pick (at' s : Whose) (v : Nat) : Whose :=
  if s.pages ≠ at'.pages then { s with who := some v }
  else if at'.who = some v then { s with who := some v, pages := s.pages + 1 }
  else s.anew (some v)

theorem hear_step (s : Whose) (w : Word) :
    s.pages ≤ (hear s w).pages ∧ (hear s w).pages - s.pages = (hear s w).cleared - s.cleared ∧
      s.cleared ≤ (hear s w).cleared := by
  cases w <;> simp only [hear, Whose.anew] <;> (repeat' split) <;> simp <;> omega

theorem heard (ws : List Word) : ∀ s : Whose,
    s.pages ≤ (ws.foldl hear s).pages ∧ (ws.foldl hear s).pages - s.pages = (ws.foldl hear s).cleared - s.cleared ∧
      s.cleared ≤ (ws.foldl hear s).cleared := by
  induction ws with
  | nil => intro s; simp
  | cons w ws ih =>
    intro s
    have h1 := hear_step s w
    have h2 := ih (hear s w)
    simp only [List.foldl_cons]
    omega

/-- **A pick always opens on Home**, whatever Stremio said while it was being answered. -/
theorem pick_begins (s : Whose) (ws : List Word) (v : Nat) : s.pages < (pick s (ws.foldl hear s) v).pages := by
  have h := heard ws s
  simp only [pick, Whose.anew]
  (repeat' split) <;> simp <;> omega

/-- **Somebody else finds nothing of who was here**, also when it wasn't known yet who that was. -/
theorem pick_clears (s : Whose) (ws : List Word) (v : Nat) (hv : s.who ≠ some v) :
    s.cleared < (pick s (ws.foldl hear s) v).cleared := by
  have h := heard ws s
  simp only [pick, Whose.anew, hv, ite_false]
  split <;> simp <;> omega

/-- Picking yourself keeps what you did (a title you just hid stays hidden). -/
theorem pick_self (s : Whose) (v : Nat) (hv : s.who = some v) :
    (pick s (hear s (.seen v)) v).cleared = s.cleared := by
  simp [pick, hear, hv]

/-- The first word of who is watching moves nothing. -/
theorem first_word (s : Whose) (v : Nat) (hs : s.who = none) : (hear s (.seen v)).pages = s.pages := by
  simp [hear, hs]

/-- Another account clears, also with the same viewer id. -/
theorem left_clears (s : Whose) (v : Option Nat) : s.cleared < (hear s (.left v)).cleared := by
  simp [hear, Whose.anew]

end TvNav
