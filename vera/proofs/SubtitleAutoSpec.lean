namespace SubtitleAuto

/-! Automatic subtitle choice in the player (`PlayerTrackController.autoStep`, shared by phone and TV).

The viewer's language is `T`: the language they last picked for this show, else their subtitle
language when "Start subtitles automatically" is on. A subtitle *fits*:
- `good`    : in `T` and of the kind wanted: full (unless the viewer last picked a signs-only one),
              and from where the viewer last picked one for this show (the file, the stream, an addon)
- `part`    : a full subtitle in `T` but of another kind (from elsewhere than last picked, or full
              when the viewer last picked signs-only)
- `second`  : a full subtitle in the viewer's second subtitle language (only with nothing remembered)
- `signs`   : a signs-only subtitle in `T` when the viewer didn't pick signs-only: shown when nothing
              better is there, but it isn't the language, so a full one in the second language
              replaces it after the wait
- `none`    : anything else.

The player only ever moves *up* this order on its own, never sideways or down, so it never swaps one
wrong language for another and changes at most four times. Turning subtitles off is allowed only
when what's showing fits `none`, the viewer turned them off for this show, or "Start subtitles
automatically" is off and the show remembers nothing (then subtitles stay off until the viewer acts).

With nothing to aim for, the only automatic turn-on is `turnOn`: "Start subtitles automatically" is
off and the show remembers subtitles on without a language, and nothing shows. It turns on an
untagged subtitle from where the viewer last picked one, else (after the wait) the CC button's
order (the settings language, then any subtitle), and keeps watching until it can. -/

inductive Fit | none | signs | second | part | good
  deriving DecidableEq, Repr

def Fit.rank : Fit → Nat
  | .none => 0
  | .signs => 1
  | .second => 2
  | .part => 3
  | .good => 4

inductive Saved | nothing | off | on
  deriving DecidableEq, Repr

structure Ctx where
  saved : Saved
  /-- there is a language `T` to aim for -/
  hasTarget : Bool
  /-- a second subtitle language is set -/
  hasSecond : Bool
  /-- the viewer picked or turned off a subtitle in this video -/
  touched : Bool
  /-- the phone's "Start subtitles automatically" is off -/
  startOff : Bool

/-- What is available now (attached or arriving late), best of each fit -/
structure Offer where
  good : Bool
  part : Bool
  second : Bool
  signs : Bool
  /-- (nothing to aim for) an untagged subtitle from where the viewer last picked one for this show -/
  remembered : Bool
  /-- (nothing to aim for) a subtitle the CC button's order finds: the settings language, else any -/
  any : Bool

/-- What the player shows now -/
structure Shown where
  fit : Fit
  /-- a subtitle is on (with `fit = none` that's one in a wrong language) -/
  on : Bool

inductive Step
  | keep
  | settle
  | disable (note : Bool)
  | apply (f : Fit)
  /-- nothing to aim for, show remembered on: turn a subtitle on (then it is settled) -/
  | turnOn
  deriving DecidableEq, Repr

/-- Nothing to aim for (`autoStep` with `hasTarget = false`). Without the phone's switch the player's
own pick stays. With the switch off and the show remembered on without a language, the player's own
pick stays, else one is turned on: an untagged one from the remembered source at once, any the CC
button finds after the wait (`waited` also when the remembered source is the file, which has all its
tracks at once), watching until then. With the switch off and nothing remembered, subtitles stay off
(re-checked on every event, since the player can still pick a default track later). -/
def idleStep (c : Ctx) (cur : Shown) (o : Offer) (waited : Bool) : Step :=
  if !c.startOff then .settle
  else if c.saved = .on then
    (if cur.on then .settle
     else if cur.fit = .none && (o.remembered || (waited && o.any)) then .turnOn
     else .keep)
  else if c.saved = .nothing then (if cur.on then .disable false else .keep)
  else .settle

def autoStep (c : Ctx) (cur : Shown) (o : Offer) (waited : Bool) : Step :=
  if c.touched then .settle
  else if c.saved = .off then .disable false
  else if !c.hasTarget then idleStep c cur o waited
  else if o.good then (if cur.fit = .good then .settle else .apply .good)
  else if o.part && decide (cur.fit.rank < Fit.part.rank) then .apply .part
  else if waited && c.hasSecond && c.saved = .nothing && o.second && decide (cur.fit.rank < Fit.second.rank) then
    .apply .second
  else if o.signs && decide (cur.fit.rank < Fit.signs.rank) then .apply .signs
  else if cur.fit = .none && cur.on then .disable waited
  else if cur.fit = .none && waited then .disable true
  else .keep

/-- Everything `idleStep` can do -/
def IdleOk (c : Ctx) (cur : Shown) : Step → Prop
  | .settle => True
  | .keep => True
  | .disable n => n = false ∧ c.startOff = true ∧ c.saved = .nothing ∧ cur.on = true
  | .turnOn => c.startOff = true ∧ c.saved = .on ∧ cur.on = false ∧ cur.fit = .none
  | .apply _ => False

theorem idle_spec (c cur o w s) (h : idleStep c cur o w = s) : IdleOk c cur s := by
  subst h
  rcases cur with ⟨fit, on⟩
  rcases c with ⟨saved, hasTarget, hasSecond, touched, startOff⟩
  cases saved <;> cases startOff <;> cases on <;> cases fit <;> cases w <;>
    cases hr : o.remembered <;> cases ha : o.any <;> simp [idleStep, IdleOk, hr, ha]

/-- Case on what's shown, unfold one step, split every `if`, and close each branch. -/
macro "step_cases " h:ident cur:ident : tactic =>
  `(tactic| (rcases $cur:ident with ⟨fit, on⟩
             cases fit <;> (unfold autoStep at $h:ident; repeat' split at $h:ident) <;>
               (try have := idle_spec _ _ _ _ _ $h:ident) <;>
               (try (injection $h:ident with $h:ident)) <;> (try subst_vars) <;>
               simp_all [Fit.rank, IdleOk]))

/-- 1. Never turns on a subtitle that fits nothing (no "any language" fallback). -/
theorem never_applies_unwanted (c cur o w f) (h : autoStep c cur o w = .apply f) : f ≠ .none := by
  step_cases h cur

/-- 2. Only ever moves up: an automatic change lands on a strictly better fit. -/
theorem applies_strictly_better (c cur o w f) (h : autoStep c cur o w = .apply f) :
    cur.fit.rank < f.rank := by
  step_cases h cur

/-- 3. Turns subtitles off only over a wrong-language one, when this show's choice is "off", or when
subtitles don't start on their own and this show remembers nothing. -/
theorem disables_only_wrong_or_off (c cur o w n) (h : autoStep c cur o w = .disable n) :
    cur.fit = .none ∨ c.saved = .off ∨
      (c.hasTarget = false ∧ c.startOff = true ∧ c.saved = .nothing) := by
  step_cases h cur

/-- 4. Once the viewer picks or turns off a subtitle, nothing automatic happens. -/
theorem touched_settles (c cur o w) (h : c.touched = true) : autoStep c cur o w = .settle := by
  simp [autoStep, h]

/-- 5. "Off" for this show never turns a subtitle on. -/
theorem off_never_applies (c cur o w f) (h : c.saved = .off) : autoStep c cur o w ≠ .apply f := by
  intro h'
  step_cases h' cur

/-- 6. The second language waits the full wait, and only when nothing is remembered. -/
theorem second_needs_wait (c cur o) : autoStep c cur o false ≠ .apply .second := by
  intro h
  step_cases h cur

theorem second_needs_nothing_saved (c cur o w) (h : autoStep c cur o w = .apply .second) :
    c.saved = .nothing := by
  step_cases h cur

/-- 7. A full subtitle in the viewer's language, when there is one, is what plays. -/
theorem good_wins (c cur o w) (hc : c.touched = false) (hs : c.saved ≠ .off) (ht : c.hasTarget = true)
    (hg : o.good = true) (hn : cur.fit ≠ .good) : autoStep c cur o w = .apply .good := by
  simp [autoStep, hc, hs, ht, hg, hn]

/-- 8. No language to aim for: never applies a fit (the only turn-on there is `turnOn`, below). With
the phone's switch off and nothing remembered a shown one is turned off; otherwise (a TV, where the
desktop setting decides) the player's own pick stays. -/
theorem no_target_never_applies (c cur o w f) (ht : c.hasTarget = false) :
    autoStep c cur o w ≠ .apply f := by
  intro h
  step_cases h cur

theorem no_target_leaves_alone (c cur o w) (hc : c.touched = false) (hs : c.saved ≠ .off)
    (ht : c.hasTarget = false) (hso : c.startOff = false) : autoStep c cur o w = .settle := by
  simp [autoStep, idleStep, hc, hs, ht, hso]

theorem start_off_turns_off (c cur o w) (hc : c.touched = false) (hs : c.saved = .nothing)
    (ht : c.hasTarget = false) (hso : c.startOff = true) (hon : cur.on = true) :
    autoStep c cur o w = .disable false := by
  simp [autoStep, idleStep, hc, hs, ht, hso, hon]

/-- A show that remembers subtitles on without a language (nothing to aim for): a subtitle that is
on stays on, as the player picked it. -/
theorem remembered_on_kept_on (c cur o w) (hc : c.touched = false) (hs : c.saved = .on)
    (ht : c.hasTarget = false) (hon : cur.on = true) : autoStep c cur o w = .settle := by
  cases hso : c.startOff <;> simp [autoStep, idleStep, hc, hs, ht, hon, hso]

/-- With the phone's switch off, a show remembered on without a language and nothing showing: an
untagged subtitle from the remembered source is turned on at once, any the CC button finds after the
wait. -/
theorem start_off_remembered_on_turns_on (c o w) (hc : c.touched = false) (hs : c.saved = .on)
    (ht : c.hasTarget = false) (hso : c.startOff = true)
    (ho : o.remembered = true ∨ (w = true ∧ o.any = true)) :
    autoStep c ⟨.none, false⟩ o w = .turnOn := by
  rcases ho with h | ⟨hw, h⟩
  · simp [autoStep, idleStep, hc, hs, ht, hso, h]
  · simp [autoStep, idleStep, hc, hs, ht, hso, hw, h]

/-- With the phone's switch off, a show remembered on without a language is never turned off, and
while nothing shows the player keeps watching (never settles) until it can turn one on. -/
theorem start_off_remembered_on_never_off (c cur o w) (hc : c.touched = false) (hs : c.saved = .on)
    (ht : c.hasTarget = false) (hso : c.startOff = true) :
    (∀ n, autoStep c cur o w ≠ .disable n) ∧ (cur.on = false → autoStep c cur o w ≠ .settle) := by
  rcases cur with ⟨fit, on⟩
  constructor
  · intro n
    cases on <;> simp [autoStep, idleStep, hc, ht, hso, hs] <;> split <;> simp
  · intro hon
    simp only at hon
    subst hon
    simp [autoStep, idleStep, hc, ht, hso, hs]
    split <;> simp

/-- `turnOn` happens only there: switch off, show remembered on without a language, nothing showing. -/
theorem turn_on_only_remembered_on (c cur o w) (h : autoStep c cur o w = .turnOn) :
    c.touched = false ∧ c.saved = .on ∧ c.hasTarget = false ∧ c.startOff = true ∧
      cur.on = false ∧ cur.fit = .none := by
  step_cases h cur

/-- With the phone's switch off and nothing remembered, the player keeps watching (it never settles
on its own) so a subtitle it selects later is turned off too, until the viewer acts. -/
theorem start_off_never_settles (c cur o w) (hc : c.touched = false) (hs : c.saved = .nothing)
    (ht : c.hasTarget = false) (hso : c.startOff = true) : autoStep c cur o w ≠ .settle := by
  rcases cur with ⟨fit, on⟩
  cases on <;> simp [autoStep, idleStep, hc, hs, ht, hso]

/-- 10. A signs-only subtitle in the viewer's language shows at once when nothing better is there. -/
theorem signs_shows_when_nothing_better (c cur o) (hc : c.touched = false) (hs : c.saved ≠ .off)
    (ht : c.hasTarget = true) (hg : o.good = false) (hp : o.part = false) (hsg : o.signs = true)
    (hn : cur.fit = .none) : autoStep c cur o false = .apply .signs := by
  rcases cur with ⟨fit, on⟩
  simp only at hn
  subst hn
  simp [autoStep, hc, hs, ht, hg, hp, hsg, Fit.rank]

/-- 11. After the wait, a full subtitle in the second language replaces a signs-only one (when the show
remembers nothing). -/
theorem second_replaces_signs (c cur o) (hc : c.touched = false) (hs : c.saved = .nothing)
    (ht : c.hasTarget = true) (h2 : c.hasSecond = true) (hg : o.good = false) (hp : o.part = false)
    (ho : o.second = true) (hcur : cur.fit = .signs) : autoStep c cur o true = .apply .second := by
  rcases cur with ⟨fit, on⟩
  simp only at hcur
  subst hcur
  simp [autoStep, hc, hs, ht, h2, hg, hp, ho, Fit.rank]

/-- 12. A full subtitle in the viewer's language replaces a signs-only or second-language one. -/
theorem good_replaces_signs_or_second (c cur o w) (hc : c.touched = false) (hs : c.saved ≠ .off)
    (ht : c.hasTarget = true) (hg : o.good = true) (hcur : cur.fit = .signs ∨ cur.fit = .second) :
    autoStep c cur o w = .apply .good :=
  good_wins c cur o w hc hs ht hg (by rcases hcur with h | h <;> rw [h] <;> decide)

/-- 13. A signs-only subtitle never replaces a second-language one (it ranks below it). -/
theorem signs_never_replaces_second (c cur o w) (h2 : cur.fit = .second) :
    autoStep c cur o w ≠ .apply .signs := by
  intro h
  have := applies_strictly_better c cur o w .signs h
  rw [h2] at this
  simp [Fit.rank] at this

/-! A whole video: the player re-runs `autoStep` each time tracks change, late subtitles arrive or
the wait ends. `apply f` makes `f` what's shown; `disable` turns subtitles off; `settle` ends it. -/

def next (cur : Shown) : Step → Shown
  | .apply f => ⟨f, true⟩
  | .disable _ => ⟨.none, false⟩
  | _ => cur

/-- How many times the player changes subtitles on its own over a run of events -/
def switches (c : Ctx) : Shown → List (Offer × Bool) → Nat
  | _, [] => 0
  | cur, (o, w) :: rest =>
    match autoStep c cur o w with
    | .settle => 0
    | .apply f => 1 + switches c ⟨f, true⟩ rest
    | .turnOn => 1
    | s => switches c (next cur s) rest

theorem fit_rank_le (f : Fit) : f.rank ≤ 4 := by cases f <;> simp [Fit.rank]

/-- A context where no step ever turns a subtitle on never switches, however many events come. -/
theorem quiet_switches_zero (c : Ctx) (hq : ∀ cur o w f, autoStep c cur o w ≠ .apply f)
    (hn : ∀ cur o w, autoStep c cur o w ≠ .turnOn) :
    ∀ (xs : List (Offer × Bool)) (cur : Shown), switches c cur xs = 0 := by
  intro xs
  induction xs with
  | nil => intro cur; simp [switches]
  | cons x rest ih =>
    intro cur
    rcases x with ⟨o, w⟩
    cases hs : autoStep c cur o w with
    | settle => simp [switches, hs]
    | apply f => exact absurd hs (hq cur o w f)
    | turnOn => exact absurd hs (hn cur o w)
    | keep => simp only [switches, hs, next]; exact ih cur
    | disable n => simp only [switches, hs, next]; exact ih _

/-- 9. However many events arrive, the player changes subtitle at most `4 - rank` more times:
at most four in a whole video, and none once a good one is showing. -/
theorem switches_bounded (c : Ctx) : ∀ (xs : List (Offer × Bool)) (cur : Shown),
    switches c cur xs ≤ 4 - cur.fit.rank := by
  intro xs
  induction xs with
  | nil => intro cur; simp [switches]
  | cons x rest ih =>
    intro cur
    rcases x with ⟨o, w⟩
    cases hs : autoStep c cur o w with
    | settle => simp [switches, hs]
    | apply f =>
      have hlt := applies_strictly_better c cur o w f hs
      have hle := fit_rank_le f
      have := ih ⟨f, true⟩
      simp only [switches, hs]
      simp only at this
      omega
    | keep => simp only [switches, hs, next]; exact ih cur
    | disable n =>
      simp only [switches, hs, next]
      rcases disables_only_wrong_or_off c cur o w n hs with hn | hoff | ⟨hnt, -, hnothing⟩
      · have := ih ⟨.none, false⟩
        simp only [Fit.rank] at this
        rw [hn]; simp only [Fit.rank]; exact this
      · rw [quiet_switches_zero c (fun cur o w f => off_never_applies c cur o w f hoff)
          (fun cur o w h => by have := (turn_on_only_remembered_on c cur o w h).2.1; simp_all) rest]; omega
      · rw [quiet_switches_zero c (fun cur o w f => no_target_never_applies c cur o w f hnt)
          (fun cur o w h => by have := (turn_on_only_remembered_on c cur o w h).2.1; simp_all) rest]; omega
    | turnOn =>
      have := (turn_on_only_remembered_on c cur o w hs).2.2.2.2.2
      simp only [switches, hs]
      rw [this]; simp [Fit.rank]

end SubtitleAuto

#print axioms SubtitleAuto.never_applies_unwanted
#print axioms SubtitleAuto.applies_strictly_better
#print axioms SubtitleAuto.disables_only_wrong_or_off
#print axioms SubtitleAuto.off_never_applies
#print axioms SubtitleAuto.second_needs_wait
#print axioms SubtitleAuto.second_needs_nothing_saved
#print axioms SubtitleAuto.good_wins
#print axioms SubtitleAuto.no_target_never_applies
#print axioms SubtitleAuto.start_off_turns_off
#print axioms SubtitleAuto.switches_bounded
#print axioms SubtitleAuto.start_off_never_settles
#print axioms SubtitleAuto.remembered_on_kept_on
#print axioms SubtitleAuto.start_off_remembered_on_turns_on
#print axioms SubtitleAuto.start_off_remembered_on_never_off
#print axioms SubtitleAuto.turn_on_only_remembered_on
#print axioms SubtitleAuto.signs_shows_when_nothing_better
#print axioms SubtitleAuto.second_replaces_signs
#print axioms SubtitleAuto.good_replaces_signs_or_second
#print axioms SubtitleAuto.signs_never_replaces_second
