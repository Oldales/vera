/- Android TV: a film's frame rate and the TV's picture mode.

   1. Which mode a film gets (`choose`; Kotlin: `VeraFilmMode.choose`).
      A film is the time one picture lasts, in nanoseconds (41708333 for 23.976). A mode is its refresh rate in thousandths
      of a hertz (23976, 59940). Only whole numbers, so the proof and the app count the same.
      A mode suits a film when each picture stays on for a whole number of refreshes: 23.976 or 47.952 for 23.976.
   2. When a player asks for it, waits for it and lets it go (`Hold`; Kotlin: `VeraModeHold`).

   What the TV does with a request is outside this file: a mode that never comes is `tick`'s refusal. -/
namespace TvFrameRate

/-! ## 1. The mode -/

structure Mode where
  /-- Android's number for it, never 0: 0 in a request means none -/
  id : Nat
  width : Nat
  height : Nat
  /-- refreshes in 1000 seconds -/
  rate : Nat
  /-- shows every HDR kind the mode at home shows -/
  hdr : Bool := true
  /-- the TV gets there from the mode at home without a black screen (the mode at home itself too): Media3 asks for those -/
  free : Bool := false
  deriving DecidableEq, Repr

/-- rate × time comes to this for one refresh a picture -/
def unit : Nat := 1000000000000

/-- How long a picture lasts, when a file says something believable (5 to 250 pictures a second) -/
def known (ns : Nat) : Option Nat := if 4000000 ≤ ns ∧ ns ≤ 200000000 then some ns else none

/-- Refreshes for each picture, to the nearest whole one -/
def times (film : Nat) (m : Mode) : Nat := (2 * (m.rate * film) + unit) / (2 * unit)

/-- How far from a whole number that is, in parts of `unit` -/
def off (film : Nat) (m : Mode) : Nat :=
  (m.rate * film - times film m * unit) + (times film m * unit - m.rate * film)

/-- 0: exact, within 0.05 %. 1: near, within 0.2 % (24 for 23.976). 2: neither -/
def tier (film : Nat) (m : Mode) : Nat :=
  if times film m = 0 then 2
  else if off film m * 2000 ≤ times film m * unit then 0
  else if off film m * 500 ≤ times film m * unit then 1
  else 2

/-- `a` suits the film better than `b`: the tier, then fewer refreshes a picture, then the smaller error -/
def ahead (film : Nat) (a b : Mode) : Prop :=
  tier film a < tier film b ∨ tier film a = tier film b ∧
    (times film a < times film b ∨ times film a = times film b ∧ off film a < off film b)

instance (film : Nat) (a b : Mode) : Decidable (ahead film a b) := by unfold ahead; infer_instance

/-- The best of a list; the first of equals -/
def best (film : Nat) : List Mode → Option Mode
  | [] => none
  | m :: ms => match best film ms with
    | none => some m
    | some b => if ahead film b m then some b else some m

def usable (home m : Mode) : Bool := m.width == home.width && m.height == home.height && m.hdr

/-- The tier the film has when Vera asks for nothing -/
def staying (film : Nat) (home : Mode) (modes : List Mode) : Nat :=
  ((modes.filter fun m => usable home m && m.free).map (tier film)).foldl min (tier film home)

/-- The mode to ask for; none: leave the TV as it is -/
def choose (film : Option Nat) (home : Mode) (modes : List Mode) : Option Mode :=
  match film with
  | none => none
  | some f => match best f (modes.filter (usable home)) with
    | none => none
    | some m => if tier f m < staying f home modes then some m else none

theorem tier_le (film : Nat) (m : Mode) : tier film m ≤ 2 := by
  unfold tier; repeat' split
  all_goals omega

theorem best_mem {film : Nat} {ms : List Mode} {b : Mode} (h : best film ms = some b) : b ∈ ms := by
  induction ms generalizing b with
  | nil => simp [best] at h
  | cons m ms ih =>
    unfold best at h
    split at h
    · simp_all
    · rename_i c hc
      split at h
      · simp only [Option.some.injEq] at h; subst h; exact List.mem_cons_of_mem _ (ih hc)
      · simp only [Option.some.injEq] at h; subst h; exact List.mem_cons_self ..

theorem best_least {film : Nat} {ms : List Mode} {b : Mode} (h : best film ms = some b) :
    ∀ m ∈ ms, ¬ ahead film m b := by
  induction ms generalizing b with
  | nil => simp [best] at h
  | cons m ms ih =>
    unfold best at h
    split at h
    · rename_i hn
      simp only [Option.some.injEq] at h; subst h
      have : ms = [] := by
        cases ms with
        | nil => rfl
        | cons x xs => unfold best at hn; split at hn <;> (try split at hn) <;> simp at hn
      subst this
      intro x hx; simp at hx; subst hx; unfold ahead; omega
    · rename_i c hc
      have hl := ih hc
      split at h
      · rename_i ha
        simp only [Option.some.injEq] at h; subst h
        intro x hx
        rcases List.mem_cons.mp hx with rfl | hx
        · unfold ahead at *; omega
        · exact hl x hx
      · rename_i ha
        simp only [Option.some.injEq] at h; subst h
        intro x hx
        rcases List.mem_cons.mp hx with rfl | hx
        · unfold ahead; omega
        · have := hl x hx; unfold ahead at *; omega

theorem foldl_min_le (l : List Nat) (a : Nat) : l.foldl min a ≤ a ∧ ∀ x ∈ l, l.foldl min a ≤ x := by
  induction l generalizing a with
  | nil => simp
  | cons y ys ih =>
    have h := ih (min a y)
    simp only [List.foldl_cons]
    refine ⟨by omega, ?_⟩
    intro x hx
    rcases List.mem_cons.mp hx with rfl | hx
    · omega
    · exact h.2 x hx

theorem staying_le_home (film : Nat) (home : Mode) (modes : List Mode) : staying film home modes ≤ tier film home :=
  (foldl_min_le _ _).1

theorem staying_le_free {film : Nat} {home m : Mode} {modes : List Mode} (hm : m ∈ modes)
    (hu : usable home m = true) (hf : m.free = true) : staying film home modes ≤ tier film m :=
  (foldl_min_le _ _).2 _ (List.mem_map.mpr ⟨m, List.mem_filter.mpr ⟨hm, by simp [hu, hf]⟩, rfl⟩)

/-- What every chosen mode comes from -/
theorem choose_some {film : Option Nat} {home m : Mode} {modes : List Mode} (h : choose film home modes = some m) :
    ∃ f, film = some f ∧ best f (modes.filter (usable home)) = some m ∧ tier f m < staying f home modes := by
  unfold choose at h
  split at h
  · simp at h
  · rename_i f
    split at h
    · simp at h
    · rename_i b hb
      split at h
      · rename_i ht
        simp only [Option.some.injEq] at h; subst h; exact ⟨f, rfl, hb, ht⟩
      · simp at h

/-- An unknown rate changes nothing -/
theorem unknown_changes_nothing (home : Mode) (modes : List Mode) : choose none home modes = none := rfl

theorem nonsense_is_unknown : known 0 = none ∧ known 1000000 = none ∧ known 1000000000 = none := by decide

/-- One of the TV's own modes, at the same resolution, with all the HDR there was -/
theorem same_resolution {film : Option Nat} {home m : Mode} {modes : List Mode} (h : choose film home modes = some m) :
    m ∈ modes ∧ m.width = home.width ∧ m.height = home.height ∧ m.hdr = true := by
  obtain ⟨f, _, hb, _⟩ := choose_some h
  have := List.mem_filter.mp (best_mem hb)
  simp only [usable, Bool.and_eq_true, beq_iff_eq] at this
  exact ⟨this.1, this.2.1.1, this.2.1.2, this.2.2⟩

/-- Always a better match than staying, so never a worse one -/
theorem better_than_staying {f : Nat} {home m : Mode} {modes : List Mode} (h : choose (some f) home modes = some m) :
    tier f m < tier f home := by
  obtain ⟨g, hg, _, ht⟩ := choose_some h
  simp only [Option.some.injEq] at hg; subst hg
  have := staying_le_home f home modes
  omega

/-- Nor does the screen go black for what the TV can do without that -/
theorem better_than_free {f : Nat} {home m x : Mode} {modes : List Mode} (h : choose (some f) home modes = some m)
    (hx : x ∈ modes) (hu : usable home x = true) (hf : x.free = true) : tier f m < tier f x := by
  obtain ⟨g, hg, _, ht⟩ := choose_some h
  simp only [Option.some.injEq] at hg; subst hg
  have := staying_le_free (film := f) hx hu hf
  omega

/-- Only a mode that suits the film is worth a black screen -/
theorem chosen_suits {f : Nat} {home m : Mode} {modes : List Mode} (h : choose (some f) home modes = some m) :
    tier f m ≤ 1 := by
  have := better_than_staying h
  have := tier_le f home
  omega

/-- No mode of that resolution would have suited it better -/
theorem best_match {f : Nat} {home m x : Mode} {modes : List Mode} (h : choose (some f) home modes = some m)
    (hx : x ∈ modes) (hu : usable home x = true) : ¬ ahead f x m := by
  obtain ⟨g, hg, hb, _⟩ := choose_some h
  simp only [Option.some.injEq] at hg; subst hg
  exact best_least hb x (List.mem_filter.mpr ⟨hx, hu⟩)

/-- A TV that already suits the film is left alone, at a multiple too -/
theorem suited_stays {f : Nat} {home : Mode} {modes : List Mode} (h : tier f home = 0) : choose (some f) home modes = none := by
  cases hc : choose (some f) home modes with
  | none => rfl
  | some m => have := better_than_staying hc; omega

/-- "Exact" is worth its name: in 1000 refreshes a picture is never half a refresh out (41 s at 23.976) -/
theorem exact_drift {f : Nat} {m : Mode} (h : tier f m = 0) (k : Nat) (hk : k * times f m ≤ 1000) :
    2 * (k * off f m) ≤ unit := by
  have h0 : off f m * 2000 ≤ times f m * unit := by
    unfold tier at h; split at h
    · cases h
    · split at h
      · assumption
      · split at h <;> cases h
  have h1 : k * (off f m * 2000) ≤ k * (times f m * unit) := Nat.mul_le_mul_left k h0
  have h2 : k * times f m * unit ≤ 1000 * unit := Nat.mul_le_mul_right unit hk
  rw [← Nat.mul_assoc, ← Nat.mul_assoc] at h1
  omega

/-! The rates there are. 4K: 2160 lines; 1080 beside it to show it's never taken. -/
def hz (id rate : Nat) : Mode := ⟨id, 3840, 2160, rate, true, false⟩
def hd (id rate : Nat) : Mode := ⟨id, 1920, 1080, rate, true, false⟩
def film23 : Nat := 41708333
def film24 : Nat := 41666667
def film25 : Nat := 40000000
def film29 : Nat := 33366667
def film50 : Nat := 20000000
def film59 : Nat := 16683333
def tv : List Mode := [hz 1 60000, hz 2 59940, hz 3 50000, hz 4 30000, hz 5 29970, hz 6 25000, hz 7 24000, hz 8 23976, hd 9 23976, hd 10 60000]
def asked (film : Nat) (home : Mode) (modes : List Mode) : Nat := ((choose (known film) home modes).map Mode.id).getD 0

/-- 23.976 and 24 each get their own, never one another's while both are there -/
theorem exact_rates : asked film23 (hz 1 60000) tv = 8 ∧ asked film24 (hz 1 60000) tv = 7 ∧ asked film25 (hz 1 60000) tv = 6 ∧
    asked film29 (hz 1 60000) tv = 5 ∧ asked film50 (hz 1 60000) tv = 3 ∧ asked film59 (hz 1 60000) tv = 2 := by
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_⟩ <;> decide
/-- Multiples: 47.952 for 23.976, 59.94 for 29.97, 50 for 25 -/
theorem multiples : asked film23 (hz 1 60000) [hz 1 60000, hz 2 47952] = 2 ∧ asked film29 (hz 1 60000) [hz 1 60000, hz 2 59940] = 2 ∧
    asked film25 (hz 1 60000) [hz 1 60000, hz 2 50000] = 2 := by decide
/-- 59.94 is no multiple of 23.976 (2.5 refreshes a picture), 119.88 is (5) -/
theorem five_halves : tier film23 (hz 1 59940) = 2 ∧ tier film23 (hz 1 119880) = 0 := by decide
/-- Already right: nothing asked -/
theorem already_right : asked film29 (hz 2 59940) tv = 0 ∧ asked film23 (hz 1 119880) tv = 0 ∧ asked film59 (hz 2 59940) tv = 0 := by decide
/-- Only 24 there: far better than 60. From 24 to 23.976 is a step too -/
theorem near_rates : asked film23 (hz 1 60000) [hz 1 60000, hz 7 24000] = 7 ∧ asked film23 (hz 7 24000) tv = 8 ∧
    asked film29 (hz 1 60000) [hz 1 60000, hz 7 24000] = 0 := by decide
/-- 25 on a TV without 25 or 50 stays, and so does a film with only 1080p at its rate -/
theorem nothing_better : asked film25 (hz 1 60000) [hz 1 60000, hz 2 59940, hz 7 24000, hz 8 23976] = 0 ∧
    asked film23 (hz 1 60000) [hz 1 60000, hd 9 23976] = 0 := by decide
/-- A mode without the HDR there is now isn't taken; one the TV reaches by itself isn't asked for -/
theorem hdr_and_free : asked film23 (hz 1 60000) [hz 1 60000, { hz 8 23976 with hdr := false }] = 0 ∧
    asked film23 (hz 1 60000) [hz 1 60000, { hz 8 23976 with free := true }] = 0 := by decide

/-! ## 2. Asking, waiting, letting go -/

/-- Whether Vera may turn the screen black for a moment. `pref`: Android's "Match content frame rate" (2: always), there
    since Android 12 (31). Before that only Vera's own switch says so -/
def allowed (tv : Bool) (sdk : Nat) (pref : Int) (switch : Bool) : Bool := tv && if sdk ≥ 31 then pref == 2 else switch

theorem never_on_phone (sdk : Nat) (pref : Int) (s : Bool) : allowed false sdk pref s = false := rfl
theorem android_decides (sdk : Nat) (pref : Int) (s : Bool) (h : sdk ≥ 31) (hp : pref ≠ 2) : allowed true sdk pref s = false := by
  simp [allowed, h, hp]

/-- The most the change takes to begin, how long the TV's picture takes to come back after it, and the most of both (ms) -/
def change : Nat := 3000
def settle : Nat := 2000
def limit : Nat := 5000

structure Hold where
  may : Bool
  /-- the mode the TV has without Vera -/
  home : Nat
  /-- the mode it has now -/
  shown : Nat
  /-- what the player's window asks for; 0: nothing, and Android goes home by itself -/
  ask : Nat
  /-- what it asks for again when the viewer comes back -/
  mine : Nat := 0
  decided : Bool := false
  /-- when that was (or when the viewer came back), and since when the TV has the mode -/
  since : Nat := 0
  there : Option Nat := none
  /-- when the TV was last seen to change: its picture takes a while to come back, whoever asked for it -/
  moved : Option Nat := none
  /-- in the background: the choice waits until the viewer is back -/
  away : Bool := false
  /-- picture and sound may start -/
  free : Bool := false
  deriving DecidableEq, Repr

/-- `carried`: the mode at home and the one asked for, from the player this one takes over from. `moved`: when the TV may
    just have changed for that one -/
def opened (may : Bool) (shown : Nat) (carried : Option (Nat × Nat)) (moved : Option Nat := none) : Hold :=
  match may, carried with
  | false, _ => { may := false, home := shown, shown, ask := 0, decided := true, free := true }
  | true, none => { may := true, home := shown, shown, ask := 0, moved }
  | true, some (home, ask) => { may := true, home, shown, ask, mine := ask, moved }

def Hold.target (h : Hold) : Nat := if h.ask = 0 then h.home else h.ask

/-- The TV has the mode, and had it long enough to show a picture again -/
def Hold.right (h : Hold) (now : Nat) : Bool := h.target == h.shown && h.moved.all fun t => decide (t + settle ≤ now)

/-- The wait begins, unless there is nothing to wait for -/
def Hold.wait (h : Hold) (now : Nat) : Hold :=
  { h with since := now, there := if h.target = h.shown then h.moved else none, free := h.away || h.right now }

inductive Event where
  /-- the film's rate is known, or known to be unknown (0) -/
  | decide (pick now : Nat)
  | display (mode now : Nat)
  | tick (now : Nat)
  | leave
  | back (now : Nat)
  | close

def Hold.on (h : Hold) : Event → Hold
  | .decide pick now =>
    if h.decided then h
    else { h with ask := if h.away then 0 else pick, mine := pick, decided := true }.wait now
  | .display mode now =>
    { h with shown := mode, there := if mode = h.target then some (h.there.getD now) else none,
             moved := if mode = h.shown then h.moved else some now }
  | .tick now =>
    if h.free || !h.decided then h
    else if h.since + limit ≤ now then { h with free := true, ask := if h.there.isSome then h.ask else 0, mine := if h.there.isSome then h.mine else 0 }
    else match h.there with
      | some t => if t + settle ≤ now then { h with free := true } else h
      | none => if h.since + change ≤ now then { h with free := true, ask := 0, mine := 0 } else h
  | .leave => { h with ask := 0, free := true, away := true }
  | .back now =>
    let n := { h with ask := h.mine, away := false }
    -- (nothing to ask for, or not known yet: nothing to wait for)
    if h.decided && h.mine != 0 then n.wait now else n
  | .close => { h with ask := 0, mine := 0, free := true, decided := true }

def Hold.run (h : Hold) (es : List Event) : Hold := es.foldl Hold.on h

/-- To the next player, while this one's window still covers the screen -/
def Hold.handOver (h : Hold) : Option (Nat × Nat) := if h.ask = 0 then none else some (h.home, h.ask)

def Hold.idle (h : Hold) : Prop := h.may = false ∧ h.ask = 0 ∧ h.mine = 0 ∧ h.free = true ∧ h.decided = true

/-- Not allowed: nothing is ever asked for, and nothing ever waits -/
theorem not_allowed_nothing (shown : Nat) (c : Option (Nat × Nat)) (es : List Event) :
    ((opened false shown c).run es).ask = 0 ∧ ((opened false shown c).run es).free = true := by
  have step : ∀ (h : Hold) (e : Event), h.idle → (h.on e).idle := by
    intro h e ⟨a, b, c, d, f⟩
    cases e <;> simp [Hold.on, Hold.idle, a, b, c, d, f]
  have all : ∀ (es : List Event) (h : Hold), h.idle → (h.run es).idle := by
    intro es
    induction es with
    | nil => intro h hh; exact hh
    | cons e es ih => intro h hh; exact ih _ (step h e hh)
  have := all es (opened false shown c) ⟨rfl, rfl, rfl, rfl, rfl⟩
  exact ⟨this.2.1, this.2.2.2.1⟩

/-- Closed, or in the background: Android has nothing left to hold the mode for -/
theorem always_goes_back (h : Hold) (es : List Event) : ((h.run es).on .close).ask = 0 ∧ ((h.run es).on .leave).ask = 0 := ⟨rfl, rfl⟩

/-- The mode at home is never forgotten, whatever happens and however many episodes follow one another -/
theorem home_kept (h : Hold) (es : List Event) : (h.run es).home = h.home := by
  have step : ∀ (h : Hold) (e : Event), (h.on e).home = h.home := by
    intro h e
    cases e <;> simp only [Hold.on, Hold.wait]
    all_goals (repeat' split)
    all_goals rfl
  induction es generalizing h with
  | nil => rfl
  | cons e es ih => exact (ih (h.on e)).trans (step h e)

theorem home_handed_on (h : Hold) (shown home ask : Nat) (hc : h.handOver = some (home, ask)) :
    (opened true shown h.handOver).home = h.home := by
  unfold Hold.handOver at *; split at hc
  · simp at hc
  · rename_i hn; simp [opened, hn]

/-- The next episode at the same rate: the request never changes, and it starts without a wait -/
theorem same_rate_no_flicker (h : Hold) (now : Nat) (ha : h.ask ≠ 0) (hs : h.shown = h.ask) :
    let next := opened true h.shown h.handOver
    next.ask = h.ask ∧ (next.on (.decide h.ask now)).ask = h.ask ∧ (next.on (.decide h.ask now)).free = true := by
  simp [Hold.handOver, opened, Hold.on, Hold.wait, Hold.right, Hold.target, ha, hs]

/-- Another stream of the film while the TV still changes for the first: the request stays, so the TV changes once -/
theorem same_rate_in_mid_change (h : Hold) (now : Nat) (m : Option Nat) (ha : h.ask ≠ 0) (hs : h.shown ≠ h.ask) :
    let next := opened true h.shown h.handOver m
    next.ask = h.ask ∧ (next.on (.decide h.ask now)).ask = h.ask ∧ (next.on (.decide h.ask now)).free = false := by
  have : ¬ h.ask = h.shown := fun e => hs e.symm
  simp [Hold.handOver, opened, Hold.on, Hold.wait, Hold.right, Hold.target, ha, this]

/-- An unknown rate asks for nothing, and on a TV at home that wasn't seen to change starts at once -/
theorem unknown_asks_nothing (h : Hold) (now : Nat) (hd : h.decided = false) :
    (h.on (.decide 0 now)).ask = 0 ∧ (h.shown = h.home → h.moved = none → (h.on (.decide 0 now)).free = true) := by
  simp only [Hold.on, hd, Hold.wait, Hold.right, Hold.target]
  refine ⟨by simp, ?_⟩
  intro hs hm; simp [hs, hm]

/-- Whenever the film starts with the right mode there, the TV has shown a picture for a while: a change that the TV was
    seen to make is always waited out, also one asked for by the player before -/
theorem never_into_the_black (h : Hold) (pick now t : Nat) (hd : h.decided = false) (ha : h.away = false)
    (hm : h.moved = some t) (hf : (h.on (.decide pick now)).free = true) : t + settle ≤ now := by
  simp only [Hold.on, hd, Hold.wait, Hold.right, Hold.target, ha, hm] at hf
  simp at hf
  exact hf.2

/-- And that wait ends when the picture is back, not later -/
theorem waits_out_the_rest (h : Hold) (now t : Nat) (hd : h.decided = true) (hm : h.moved = some t) (hs : h.target = h.shown) :
    ((h.wait now).on (.tick (t + settle))).free = true := by
  simp only [Hold.wait, Hold.on, hd, hs, hm]
  split
  · simp_all
  · split
    · rfl
    · simp

/-- The wait ends: five seconds at most -/
theorem starts_in_time (h : Hold) (now : Nat) (hd : h.decided = true) (hl : h.since + limit ≤ now) : (h.on (.tick now)).free = true := by
  simp only [Hold.on, hd]
  cases hf : h.free <;> simp [hl, hf]

/-- And doesn't end early: the TV has had the mode for two seconds, or it didn't come in three, or the limit is up -/
theorem not_too_early (h : Hold) (now : Nat) (hf : h.free = false) (ho : (h.on (.tick now)).free = true) :
    (∃ t, h.there = some t ∧ t + settle ≤ now) ∨ (h.there = none ∧ h.since + change ≤ now) ∨ h.since + limit ≤ now := by
  simp only [Hold.on, hf] at ho
  split at ho
  · simp_all
  · split at ho
    · right; right; assumption
    · split at ho
      · rename_i t ht
        split at ho
        · left; exact ⟨t, ht, by assumption⟩
        · simp_all
      · rename_i ht
        split at ho
        · right; left; exact ⟨ht, by assumption⟩
        · simp_all

/-- A mode that didn't come isn't asked for any more: no switch in the middle of the film -/
theorem refused_lets_go (h : Hold) (now : Nat) (hf : h.free = false) (hd : h.decided = true) (ht : h.there = none)
    (hn : h.since + change ≤ now) : (h.on (.tick now)).ask = 0 ∧ (h.on (.tick now)).mine = 0 := by
  simp only [Hold.on, hf, hd, ht]
  by_cases hl : h.since + limit ≤ now <;> simp [hl, hn]

/-- Once it plays, only leaving, coming back and closing change the request -/
theorem steady_while_playing (h : Hold) (hf : h.free = true) (hd : h.decided = true) (p m n : Nat) :
    (h.on (.decide p n)).ask = h.ask ∧ (h.on (.display m n)).ask = h.ask ∧ (h.on (.tick n)).ask = h.ask := by
  simp [Hold.on, hf, hd]

theorem back_asks (h : Hold) (n : Nat) : (h.on (.back n)).ask = h.mine := by
  simp only [Hold.on, Hold.wait]; split <;> rfl

/-- A rate that comes while the viewer is away asks for nothing until they are back -/
theorem not_while_away (h : Hold) (p n b : Nat) (hd : h.decided = false) :
    ((h.on .leave).on (.decide p n)).ask = 0 ∧ (((h.on .leave).on (.decide p n)).on (.back b)).ask = p := by
  rw [back_asks]; simp [Hold.on, Hold.wait, hd]

/-- Home and back: the same mode again -/
theorem comes_back (h : Hold) (n : Nat) (hm : h.mine = h.ask) : ((h.on .leave).on (.back n)).ask = h.ask := by
  rw [back_asks]; simp [Hold.on, hm]

/-- The TV went home meanwhile: the film goes on only when it has changed again -/
theorem back_waits (h : Hold) (n : Nat) (hd : h.decided = true) (hm : h.mine ≠ 0) (hs : h.shown ≠ h.mine) :
    (h.on (.back n)).free = false ∧ (h.on (.back n)).since = n := by
  have : ¬ h.mine = h.shown := fun e => hs e.symm
  simp [Hold.on, Hold.wait, Hold.right, Hold.target, hd, hm, this]

/-- Nothing was asked for, so nobody waits -/
theorem back_without_request (h : Hold) (n : Nat) (hm : h.mine = 0) : ((h.on .leave).on (.back n)).free = true := by
  simp [Hold.on, hm]

/-- A film: asked at 100 ms, the mode there at 900, the picture at 2900. Refused: at 3100 -/
theorem a_film : ((opened true 1 none).run [.decide 8 100, .display 8 900, .tick 2899]).free = false ∧
    ((opened true 1 none).run [.decide 8 100, .display 8 900, .tick 2900]).free = true ∧
    ((opened true 1 none).run [.decide 8 100, .tick 3100]) = { may := true, home := 1, shown := 1, ask := 0, decided := true, since := 100, free := true } := by
  decide

/-- The next film has no rate: home again before it starts -/
theorem then_unknown : let next := opened true 8 (some (1, 8))
    (next.on (.decide 0 0)).ask = 0 ∧ (next.on (.decide 0 0)).free = false ∧
      ((next.on (.decide 0 0)).run [.display 1 700, .tick 2700]).free = true := by decide

/-- Home at 5000, the TV back at 60 Hz, back at 9000: the mode there at 9700, the picture at 11700 -/
theorem home_and_back : let h := (opened true 1 none).run [.decide 8 100, .display 8 900, .tick 2900, .leave, .display 1 6000, .back 9000]
    h.ask = 8 ∧ h.free = false ∧ (h.run [.display 8 9700, .tick 11699]).free = false ∧ (h.run [.display 8 9700, .tick 11700]).free = true := by
  decide

/-- The first stream fails 400 ms after the TV changed: the second waits for the picture, and asks for the same -/
theorem spare_stream : let h := opened true 8 (some (1, 8)) (some 1000)
    h.ask = 8 ∧ (h.run [.decide 8 1500]).free = false ∧ (h.run [.decide 8 1500, .tick 3000]).free = true := by decide

end TvFrameRate
