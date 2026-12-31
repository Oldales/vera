/-!
# The TV's Your stats: History's months, where a day opens, Back, and Undo in the hold menu

1 to 3 are the pure rules of `tv/app/src/tv/java/com/notdxbi/dxbi/tv/tvui/stats/TvStatsRules.kt`, tested by `TvStatsRulesTest`;
4 is `TvStatsMenu` in `TvStatsLayers.kt`. When a change is sent is `StatsHeldSpec.lean`.

1. **Months** (`months`): History's days come newest first. The list at the left has each of their months once, in the
   same order, so every row can be reached from it and none of its lines is empty.
2. **Where a day opens** (`landing`): a bar of the chart, or a month of that list, puts the remote on a row of its own.
   When what was there has gone meanwhile (deleted on another device), on the next older row, else on the last: with
   anything in History at all, it's always on a row.
3. **Back** (`here`): from a day opened by a bar, to that bar; from below the top, to the top; there it leaves. So Back
   always gets out, in two presses at most.
4. **Undo** (`Menu`): the menu only offers it while the change still waits, so Undo always takes it back. Leaving the app
   sends what waits, and closes a menu that has done something: it isn't there with a dead Undo when the viewer returns.

A day is `month * 100 + its number`: the app writes it "2026-12-18" and its month "2026-12", which compare the same way.
-/

namespace TvStats

def monthOf (day : Nat) : Nat := day / 100

/-! ## 1. Months -/

/-- Each month where it first comes (`distinct` in Kotlin). -/
def months : List Nat → List Nat
  | [] => []
  | d :: rest => monthOf d :: (months rest).filter (· ≠ monthOf d)

theorem month_listed {days : List Nat} {d : Nat} (h : d ∈ days) : monthOf d ∈ months days := by
  induction days with
  | nil => cases h
  | cons a rest ih =>
    rw [months]
    rcases List.mem_cons.mp h with rfl | h
    · exact List.mem_cons_self ..
    · by_cases e : monthOf d = monthOf a
      · rw [e]; exact List.mem_cons_self ..
      · exact List.mem_cons_of_mem _ (List.mem_filter.mpr ⟨ih h, by simpa using e⟩)

theorem month_has_day {days : List Nat} {m : Nat} (h : m ∈ months days) : ∃ d ∈ days, monthOf d = m := by
  induction days with
  | nil => cases h
  | cons a rest ih =>
    rw [months] at h
    rcases List.mem_cons.mp h with rfl | h
    · exact ⟨a, List.mem_cons_self .., rfl⟩
    · obtain ⟨d, hd, e⟩ := ih (List.mem_filter.mp h).1
      exact ⟨d, List.mem_cons_of_mem _ hd, e⟩

theorem months_once (days : List Nat) : (months days).Nodup := by
  induction days with
  | nil => exact List.nodup_nil
  | cons a rest ih =>
    rw [months, List.nodup_cons]
    exact ⟨fun h => by simpa using (List.mem_filter.mp h).2, ih.sublist List.filter_sublist⟩

/-- Newest first, as the days are. -/
theorem months_in_order {days : List Nat} (h : days.Pairwise (· ≥ ·)) : (months days).Pairwise (· > ·) := by
  induction days with
  | nil => exact List.Pairwise.nil
  | cons a rest ih =>
    rw [months, List.pairwise_cons]
    obtain ⟨ha, hr⟩ := List.pairwise_cons.mp h
    refine ⟨fun m hm => ?_, (ih hr).sublist List.filter_sublist⟩
    obtain ⟨hm, ne⟩ := List.mem_filter.mp hm
    obtain ⟨d, hd, rfl⟩ := month_has_day hm
    have : monthOf d ≤ monthOf a := Nat.div_le_div_right (ha d hd)
    have ne : monthOf d ≠ monthOf a := by simpa using ne
    omega

/-! ## 2. Where a day or a month opens -/

/-- What was asked for: `mine` says which rows are of it, `older` which come after it. -/
def landing (mine older : Nat → Bool) (rows : List Nat) : Option Nat :=
  (rows.find? mine).or ((rows.find? older).or rows.getLast?)

theorem lands_on_its_own {mine older : Nat → Bool} {rows : List Nat} {d : Nat} (h : d ∈ rows) (hd : mine d) :
    ∃ r ∈ rows, landing mine older rows = some r ∧ mine r := by
  have : (rows.find? mine).isSome := List.find?_isSome.mpr ⟨d, h, hd⟩
  obtain ⟨r, hr⟩ := Option.isSome_iff_exists.mp this
  exact ⟨r, List.mem_of_find?_eq_some hr, by simp [landing, hr], List.find?_some hr⟩

theorem lands_somewhere {mine older : Nat → Bool} {rows : List Nat} (h : rows ≠ []) :
    ∃ r ∈ rows, landing mine older rows = some r := by
  unfold landing
  cases e : rows.find? mine with
  | some r => exact ⟨r, List.mem_of_find?_eq_some e, by simp⟩
  | none =>
    cases e' : rows.find? older with
    | some r => exact ⟨r, List.mem_of_find?_eq_some e', by simp⟩
    | none => exact ⟨rows.getLast h, List.getLast_mem h, by simp [List.getLast?_eq_some_getLast h]⟩

/-! ## 3. Back -/

inductive Tab where
  | stats
  | history
deriving Repr, DecidableEq

/-- Where the remote is: on the tabs, the year, a bar of the chart or the top bar (`top`), on a part of Stats further
down, on History's row number `n`, or on its month number `n`. -/
inductive Ring where
  | top
  | part
  | row (n : Nat)
  | month (n : Nat)
deriving Repr, DecidableEq

structure Page where
  tab : Tab
  ring : Ring
  fromDay : Bool

inductive Step where
  | toBar
  | toTop
  | leave
deriving Repr, DecidableEq

def below (p : Page) : Bool := match p.ring with
  | .top => false
  | .part => true
  | .row n => n ≠ 0
  | .month n => n ≠ 0

def step (p : Page) : Step :=
  if p.tab = .history ∧ p.fromDay then .toBar else if below p then .toTop else .leave

def after (p : Page) : Page := match step p with
  | .toBar => { tab := .stats, ring := .top, fromDay := false }
  | .toTop => { p with ring := .top }
  | .leave => p

/-- A tab that is chosen forgets the bar: Back from History opened by hand doesn't jump into the chart. -/
def choose (_ : Page) (t : Tab) : Page := { tab := t, ring := .top, fromDay := false }

theorem back_to_the_bar {p : Page} (ht : p.tab = .history) (h : p.fromDay) : (after p).tab = .stats ∧ (after p).ring = .top := by
  simp [after, step, ht, h]

theorem chosen_leaves (p : Page) (t : Tab) : step (choose p t) = .leave := by
  simp [step, choose, below]

theorem back_gets_out (p : Page) : step p = .leave ∨ step (after p) = .leave := by
  obtain ⟨tab, ring, fromDay⟩ := p
  cases tab <;> cases fromDay <;> cases ring <;> simp [step, after, below] <;> split <;> simp_all

/-! ## 4. Undo in the hold menu -/

/-- The menu, and whether its change still waits in `StatsHeld`. `lost`: Undo was pressed and took nothing back. -/
structure Menu where
  up : Bool := true
  done : Bool := false
  waits : Bool := false
  lost : Bool := false

inductive Event where
  /-- OK on Remove or Hide, or on the Undo it became -/
  | press
  /-- Back, or More info -/
  | close
  /-- The app was left: the page sends what waits -/
  | pause

def Menu.on (m : Menu) : Event → Menu
  | .press =>
    if !m.up then m
    else if m.done then { m with done := false, waits := false, lost := m.lost || !m.waits }
    else { m with done := true, waits := true }
  | .close => if m.up then { m with up := false, waits := false } else m
  | .pause => { m with waits := false, up := m.up && !m.done }

def Menu.after (m : Menu) (events : List Event) : Menu := events.foldl Menu.on m

def Menu.sound (m : Menu) : Prop := m.lost = false ∧ (m.up → m.done → m.waits)

theorem stays_sound {m : Menu} (h : m.sound) (e : Event) : (m.on e).sound := by
  obtain ⟨up, done, waits, lost⟩ := m
  cases e <;> cases up <;> cases done <;> cases waits <;> cases lost <;> simp_all [Menu.sound, Menu.on]

/-- Whatever is pressed, closed or left, in whatever order: no Undo that does nothing. -/
theorem undo_works (events : List Event) : (Menu.after {} events).lost = false := by
  suffices ∀ (m : Menu), m.sound → (m.after events).sound from (this {} (by simp [Menu.sound])).1
  induction events with
  | nil => exact fun _ h => h
  | cons e rest ih => exact fun m h => ih (m.on e) (stays_sound h e)

end TvStats
