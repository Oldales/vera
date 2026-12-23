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

**Back.** `back` is the list in order, first match wins. Every step it answers takes something away, so pressing
Back enough times always leaves the app, from anywhere, and never by surprise: from Home only after the notice.

**OK.** A press is on release, a hold after 480 ms. One push of the button does one thing at most.

`TvFocusRulesTest`, `TvNavTest`, `TvOkKeyTest`, `TvLinkTest` and `TvFirstTest` (tv/app/src/testTv) check the same cases.
-/

namespace TvNav

abbrev Id := Nat

/-! ## Focus -/

/-- Controls that belong together: a row, a list, a grid, the top bar (`nav`). -/
structure Group where
  id : Nat
  items : List Id
  nav : Bool := false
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

/-- The control now standing where `x` stood: the same place in the same group, or its last one. -/
def neighbour (before after : Page) (x : Id) : Option Id :=
  match before.find? (fun g => x ∈ g.items) with
  | none => none
  | some g =>
    match after.find? (·.id == g.id) with
    | none => none
    | some h => h.items[min (g.items.idxOf x) (h.items.length - 1)]?

structure Focus where
  wanted : Option Id
  shown : Option Id
deriving Repr, DecidableEq

/-- The page's own first control: not the top bar's while there is another. -/
def first (p : Page) : Option Id :=
  (ids (p.filter (!·.nav))).head? <|> (ids p).head?

/-- Where the ring is after the page changed from `before` to `after`. `start`: the screen's own first choice. -/
def place (before after : Page) (start : Option Id) (f : Focus) : Option Id :=
  has (ids after) f.wanted
    <|> has (ids after) f.shown
    <|> has (ids after) (f.shown.bind (neighbour before after))
    <|> has (ids after) start
    <|> first after

def settle (before after : Page) (start : Option Id) (f : Focus) : Focus :=
  { f with shown := place before after start f }

theorem first_mem {p : Page} {x : Id} (h : first p = some x) : x ∈ ids p := by
  unfold first at h
  cases hb : (ids (p.filter (!·.nav))).head? with
  | none =>
    simp [hb] at h
    exact List.mem_of_mem_head? h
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
    cases hi : ids p with
    | nil => exact absurd hi h
    | cons _ _ => rfl

/-- **Focus is never lost**: a page with anything on it has the ring on one of its own controls. -/
theorem settle_on_page (before after : Page) (start : Option Id) (f : Focus) (h : ids after ≠ []) :
    ∃ x ∈ ids after, (settle before after start f).shown = some x := by
  simp only [settle, place]
  cases h1 : has (ids after) f.wanted with
  | some x => exact ⟨x, has_mem h1, rfl⟩
  | none =>
  cases h2 : has (ids after) f.shown with
  | some x => exact ⟨x, has_mem h2, rfl⟩
  | none =>
  cases h3 : has (ids after) (f.shown.bind (neighbour before after)) with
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
theorem settle_wanted (before after : Page) (start : Option Id) (f : Focus) (x : Id)
    (hw : f.wanted = some x) (hx : x ∈ ids after) : (settle before after start f).shown = some x := by
  simp [settle, place, hw, has_self hx]

/-- A stand-in stays put while more of the page comes in: the ring doesn't walk around by itself. -/
theorem settle_stays (before after : Page) (start : Option Id) (f : Focus) (x : Id)
    (hw : has (ids after) f.wanted = none) (hs : f.shown = some x) (hx : x ∈ ids after) :
    (settle before after start f).shown = some x := by
  simp [settle, place, hw, hs, has_self hx]

/-- Settling never forgets where the viewer was: only a key does ([moved]). -/
theorem settle_keeps_wanted (before after : Page) (start : Option Id) (f : Focus) :
    (settle before after start f).wanted = f.wanted := rfl

/-- Settling twice is settling once. -/
theorem settle_twice (before after : Page) (start : Option Id) (f : Focus) :
    settle after after start (settle before after start f) = settle before after start f := by
  by_cases h : ids after = []
  · have hh : ∀ y, has (ids after) y = none := by
      intro y; cases y <;> simp [has, h, Option.filter]
    have hf : first after = none := by
      cases hfa : first after with
      | none => rfl
      | some x => have := first_mem hfa; simp [h] at this
    simp [settle, place, hh, hf]
  · obtain ⟨x, hx, hs⟩ := settle_on_page before after start f h
    cases hw : has (ids after) f.wanted with
    | some y =>
      have h1 : (settle before after start f).shown = some y := by simp [settle, place, hw]
      have h2 : (settle after after start (settle before after start f)).shown = some y := by
        simp [settle, place, hw]
      have h3 := settle_keeps_wanted before after start f
      have h4 := settle_keeps_wanted after after start (settle before after start f)
      cases ha : settle after after start (settle before after start f)
      cases hb : settle before after start f
      simp_all
    | none =>
      have h2 := settle_stays after after start (settle before after start f) x hw hs hx
      have h4 := settle_keeps_wanted after after start (settle before after start f)
      cases ha : settle after after start (settle before after start f)
      cases hb : settle before after start f
      simp_all

/-- OK on the control with the ring makes it the viewer's own choice. `press` mirrors `TvFocus.chosen`. -/
def press (f : Focus) : Focus := { f with wanted := f.shown }

/-- What OK opened starts on its own first choice, also when the ring only stood in for a control from an earlier
visit: that one doesn't get it (the sign-in form opened again, from a code page the viewer didn't move on). -/
theorem press_opens_on_start (before after : Page) (f : Focus) (x s : Id) (hs : f.shown = some x)
    (hx : x ∉ ids after) (hn : neighbour before after x = none) (h : s ∈ ids after) :
    (settle before after (some s) (press f)).shown = some s := by
  have hx' : has (ids after) (some x) = none := by simp [has, Option.filter, hx]
  have hnone : has (ids after) none = none := rfl
  simp [settle, place, press, hs, hx', hn, hnone, has_self h]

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

end TvNav
