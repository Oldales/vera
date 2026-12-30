/-!
# Subtitles that sync themselves (the phones' players, and a TV Android casts to)

`SyncRules.kt` follows these rules. Vera listens for speech in the sound the player has loaded and works out where in an
addon's subtitle file that sound belongs (`SyncMatch.kt`). What it hears is never certain, so this says what may happen with it:

* Only a timing it is sure of moves the subtitles, and only when that makes a difference someone could see.
* Once the viewer sets the timing with − or +, it stays theirs until they press Reset, turn Auto-sync on, or pick a file.
* A file the viewer picked is never swapped for another one. One that Vera picked is, for one that fits clearly better.
* "These subtitles don't match" is said at most once a file, only after enough sound, and never about one that fitted for
  a good part of it.

A timing is a speed and a shift: a file made for a video that ran 4% faster has every line that much too early or late.
Whatever it is, lines keep their order (`in_order`).
-/

namespace SubtitleSync

/-- The place in the subtitle file for a moment of the video: `num / den` of the moment `shift` later -/
structure Timing where
  num : Nat
  den : Nat
  shift : Int
deriving DecidableEq, Repr

/-- As the file says -/
def Timing.own : Timing := ⟨1, 1, 0⟩

def Timing.at (t : Timing) (video : Int) : Int := t.num * (video + t.shift) / t.den

/-- A later moment of the video is never an earlier place in the file: no line comes before the one it follows. -/
theorem in_order (t : Timing) (a b : Int) (h : a ≤ b) : t.at a ≤ t.at b := by
  unfold Timing.at
  apply Int.ediv_le_ediv_of_nonneg' <;> first
    | exact Int.natCast_nonneg _
    | exact Int.mul_le_mul_of_nonneg_left (by omega) (Int.natCast_nonneg _)
where
  Int.ediv_le_ediv_of_nonneg' {x y c : Int} (hc : 0 ≤ c) (hxy : x ≤ y) : x / c ≤ y / c := by
    rcases Int.lt_or_eq_of_le hc with h | h
    · exact Int.ediv_le_ediv h hxy
    · subst h; simp

theorem own_changes_nothing (v : Int) : Timing.own.at v = v := by simp [Timing.own, Timing.at]

structure State where
  /-- The file that shows -/
  file : Nat
  timing : Timing
  /-- What the viewer added with − and + -/
  nudge : Int
  /-- The timing is the viewer's: Vera leaves it alone -/
  held : Bool
  /-- The viewer picked this very file -/
  picked : Bool
  /-- It was said that this file doesn't match -/
  told : Bool
deriving DecidableEq, Repr

/-- What the listener makes of it: a timing, whether it's sure, and whether what shows now is off by more than can be seen -/
structure Guess where
  timing : Timing
  sure : Bool
  off : Bool

/-- 5-second pieces of sound: how many were heard, and at how many of them this file's timing was sure -/
structure Heard where
  pieces : Nat
  sure : Nat

/-- Ten minutes -/
def enough : Nat := 120
/-- A file of another episode was sure at up to 6 of them by chance; the right one at 14 or more (229 files, 2026-12-27) -/
def chance : Nat := 6

def Heard.wrong (h : Heard) : Bool := enough ≤ h.pieces && h.sure ≤ chance

inductive Event
  | guess (g : Guess)
  /-- Another file fits; `clearly`: by more than chance; `timing`: the one it has here -/
  | better (file : Nat) (clearly : Bool) (timing : Timing)
  | heard (h : Heard)
  /-- − or + -/
  | press (by_ : Int)
  /-- Reset -/
  | again
  /-- The file Vera chose can't be had after all: back to the one before it, at the timing that had -/
  | lost (file : Nat) (timing : Timing)
  /-- Auto-sync turned off and on again, with the player's own file `asked` -/
  | afresh (asked : Nat)
  | pick (file : Nat)

def step (s : State) : Event → State
  | .guess g => if !s.held && g.sure && g.off then { s with timing := g.timing } else s
  | .better f clearly t =>
    if !s.held && !s.picked && clearly && f != s.file then { s with file := f, timing := t, told := false } else s
  | .heard h => if !s.held && h.wrong then { s with told := true } else s
  | .press d => { s with nudge := s.nudge + d, held := true }
  | .again => { s with nudge := 0, held := false }
  | .lost f t => if !s.held && !s.picked then { s with file := f, timing := t, told := false } else s
  | .afresh a => { file := a, timing := .own, nudge := 0, held := false, picked := s.picked && a == s.file, told := false }
  | .pick f => { file := f, timing := .own, nudge := 0, held := false, picked := true, told := false }

/-- Whether this event brings the message -/
def says (s : State) (e : Event) : Bool := !s.told && (step s e).told

/-- What isn't sure never moves the subtitles. -/
theorem unsure_stays (s : State) (g : Guess) (h : g.sure = false) : step s (.guess g) = s := by simp [step, h]

/-- What can't be seen doesn't either, so a line on screen isn't made to jump for nothing. -/
theorem unseen_stays (s : State) (g : Guess) (h : g.off = false) : step s (.guess g) = s := by simp [step, h]

/-- Vera's own doing: everything but the viewer's − and +, Reset and picks -/
def Event.veras : Event → Bool
  | .guess _ | .better .. | .heard _ | .lost .. => true
  | _ => false

/-- After − or +, nothing Vera hears changes anything. -/
theorem viewers_stays (s : State) (e : Event) (h : s.held = true) (v : e.veras = true) : step s e = s := by
  cases e <;> simp_all [step, Event.veras]

theorem viewers_stays_all (s : State) (es : List Event) (h : s.held = true) (v : ∀ e ∈ es, e.veras = true) :
    es.foldl step s = s := by
  induction es with
  | nil => rfl
  | cons e es ih =>
    rw [List.foldl_cons, viewers_stays s e h (v e (by simp))]
    exact ih fun x m => v x (by simp [m])

/-- A press moves the subtitles by just that much from where they are, whoever put them there. -/
theorem press_adds (s : State) (d : Int) :
    (step s (.press d)).timing = s.timing ∧ (step s (.press d)).file = s.file ∧ (step s (.press d)).nudge = s.nudge + d := by
  simp [step]

/-- Reset gives them back to Vera with nothing left of the viewer's, and keeps what it had found. -/
theorem again_listens (s : State) :
    (step s .again).held = false ∧ (step s .again).nudge = 0 ∧ (step s .again).timing = s.timing := by simp [step]

/-- A picked file stays, whatever Vera hears. -/
theorem picked_stays (s : State) (es : List Event) (h : s.picked = true) (v : ∀ e ∈ es, e.veras = true) :
    (es.foldl step s).file = s.file := by
  suffices ∀ es : List Event, ∀ s : State, s.picked = true → (∀ e ∈ es, e.veras = true) →
      (es.foldl step s).file = s.file ∧ (es.foldl step s).picked = true from (this es s h v).1
  intro es
  induction es with
  | nil => intro s h _; exact ⟨rfl, h⟩
  | cons e es ih =>
    intro s h v
    have one : (step s e).file = s.file ∧ (step s e).picked = true := by
      have := v e (by simp)
      cases e <;> simp_all [step, Event.veras] <;> split <;> simp_all
    have rest := ih (step s e) one.2 fun x m => v x (by simp [m])
    exact ⟨rest.1.trans one.1, rest.2⟩

/-- Turning Auto-sync off and on doesn't make a picked file one that Vera may swap. -/
theorem picked_through_the_switch (s : State) (es : List Event) (h : s.picked = true) (v : ∀ e ∈ es, e.veras = true) :
    (es.foldl step (step s (.afresh s.file))).file = s.file :=
  picked_stays (step s (.afresh s.file)) es (by simp [step, h]) v

/-- Vera itself never sets a file as picked by the viewer. -/
theorem vera_never_picks (s : State) (e : Event) (v : e.veras = true) : (step s e).picked = s.picked := by
  cases e <;> simp_all [step, Event.veras] <;> split <;> simp_all

/-- Not said before ten minutes were heard, nor about a file that was sure more often than by chance, nor twice. -/
theorem says_only_when_wrong (s : State) (e : Event) (h : says s e = true) :
    ∃ x : Heard, e = .heard x ∧ enough ≤ x.pieces ∧ x.sure ≤ chance ∧ s.told = false ∧ s.held = false := by
  cases e with
  | heard x =>
    refine ⟨x, rfl, ?_⟩
    by_cases c : (!s.held && x.wrong) = true
    · simp only [says, step, c, ite_true, Bool.and_true, Bool.not_eq_true'] at h
      simp only [Heard.wrong, Bool.and_eq_true, Bool.not_eq_true', decide_eq_true_eq] at c
      exact ⟨c.2.1, c.2.2, h, c.1⟩
    · simp [says, step, c] at h
  | _ => simp only [says, step] at h <;> (try split at h) <;> simp_all

theorem says_once (s : State) (e : Event) (v : e.veras = true) (h : s.told = true) (same : (step s e).file = s.file)
    (real : ∀ f t, e = .lost f t → f ≠ s.file) :
    (step s e).told = true := by
  cases e with
  | better f c t =>
    simp only [step] at same ⊢
    split
    · next go => simp_all
    · exact h
  | lost f t =>
    simp only [step] at same ⊢
    split
    · next go => simp only [go, ite_true] at same; exact absurd same (real f t rfl)
    · exact h
  | _ => simp_all [step, Event.veras] <;> split <;> simp_all

/-- A new file starts with a clean slate. -/
theorem pick_starts_over (s : State) (f : Nat) :
    (step s (.pick f)).held = false ∧ (step s (.pick f)).told = false ∧ (step s (.pick f)).timing = .own := by simp [step]

/-! ## What is on screen

What the rules decide reaches the screen a moment later, and the viewer can press in between. `Shown` is the screen's side:
the file and timing Vera has put there, none while the player shows its own file by itself. -/

structure Shown where
  file : Nat
  timing : Timing
deriving DecidableEq, Repr

/-- What is on screen after an answer comes in; `asked`: the player's own file -/
def onScreen (asked : Nat) (now : Option Shown) (s : State) : Option Shown :=
  if s.held then now
  else if now.isNone && s.file == asked && s.timing == .own then none
  else some ⟨s.file, s.timing⟩

/-- After a press nothing that was still on its way gets on screen, also when Vera had put nothing there yet. -/
theorem held_screen_stays (asked : Nat) (now : Option Shown) (s : State) (h : s.held = true) : onScreen asked now s = now := by
  simp [onScreen, h]

theorem press_then_late (asked : Nat) (now : Option Shown) (s : State) (d : Int) (es : List Event) (v : ∀ e ∈ es, e.veras = true) :
    onScreen asked now (es.foldl step (step s (.press d))) = now := by
  have held : (step s (.press d)).held = true := by simp [step]
  rw [viewers_stays_all _ es held v]
  exact held_screen_stays asked now _ held

/-- Otherwise the screen has what was decided: also the timing a TV had, before anything was found. -/
theorem screen_follows (asked : Nat) (now : Option Shown) (s : State) (h : s.held = false) :
    (onScreen asked now s).getD ⟨asked, .own⟩ = ⟨s.file, s.timing⟩ := by
  simp only [onScreen, h, Bool.false_eq_true, ite_false]
  split
  · next c => simp only [Bool.and_eq_true, beq_iff_eq] at c; simp [c.1.2, c.2]
  · rfl

/-- So Reset right after a press brings back what Vera has found, with nothing of the viewer's left. -/
theorem reset_shows_found (asked : Nat) (now : Option Shown) (s : State) (d : Int) :
    (onScreen asked now (step (step s (.press d)) .again)).getD ⟨asked, .own⟩ = ⟨s.file, s.timing⟩ := by
  rw [screen_follows _ _ _ (by simp [step])]
  simp [step]

/-! ## What is listened to (`SyncHearing.kt`)

While a TV plays the video the phone has no sound of its own: it reads the video from its link a second time, which costs
data. So once the timing is sure it listens only to the end of every stretch, well ahead of the TV. The same timing there means that
nothing changed on the way. Another one means that something did: then the stretch is heard after all, before the TV gets to it. -/

structure Plan where
  /-- Pieces at the end of a stretch that are always heard -/
  window : Nat
  /-- The length of a stretch -/
  every : Nat
  /-- How far ahead of the TV a stretch may end -/
  ahead : Nat
  /-- The same, for one piece after the other -/
  near : Nat

inductive Next
  /-- Get this piece -/
  | hear (piece : Nat)
  /-- All before this piece is known well enough -/
  | close (upTo : Nat)
  /-- Nothing for the moment -/
  | rest
deriving DecidableEq, Repr

/-- The first of the `n` pieces from `start` on that wasn't heard -/
def firstUnheard (heard : Nat → Bool) (start : Nat) : Nat → Option Nat
  | 0 => none
  | n + 1 => if heard start then firstUnheard heard (start + 1) n else some start

/-- All before `closed` is known well enough; the TV is at `now`. `settled`: the timing was sure for a while. `same`: at the end of
    the stretch it's sure too, and the same as before it. -/
def Plan.next (p : Plan) (heard : Nat → Bool) (now closed : Nat) (settled same : Bool) : Next :=
  if settled then
    if closed + p.every > now + p.ahead then .rest
    else match firstUnheard heard (closed + p.every - p.window) p.window with
      | some piece => .hear piece
      | none => if same then .close (closed + p.every) else match firstUnheard heard closed p.every with
        | some piece => .hear piece
        | none => .close (closed + p.every)
  else if closed > now + p.near then .rest
  else if heard closed then .close (closed + 1) else .hear closed

theorem firstUnheard_some (heard : Nat → Bool) (start n piece : Nat) (h : firstUnheard heard start n = some piece) :
    heard piece = false ∧ start ≤ piece ∧ piece < start + n := by
  induction n generalizing start with
  | zero => simp [firstUnheard] at h
  | succ n ih =>
    simp only [firstUnheard] at h
    split at h
    · have := ih _ h; exact ⟨this.1, by omega, by omega⟩
    · next hh => cases h; exact ⟨by simpa using hh, by omega, by omega⟩

theorem firstUnheard_none (heard : Nat → Bool) (start n : Nat) (h : firstUnheard heard start n = none) (piece : Nat)
    (a : start ≤ piece) (b : piece < start + n) : heard piece = true := by
  induction n generalizing start with
  | zero => omega
  | succ n ih =>
    simp only [firstUnheard] at h
    split at h
    · next hh =>
      by_cases e : piece = start
      · exact e ▸ hh
      · exact ih _ h (by omega) (by omega)
    · simp at h

/-- Nothing is got twice, nothing from before what is known, and nothing further ahead than allowed. -/
theorem hears_only_what_it_needs (p : Plan) (heard : Nat → Bool) (now closed piece : Nat) (settled same : Bool) (w : p.window ≤ p.every)
    (h : p.next heard now closed settled same = .hear piece) :
    heard piece = false ∧ closed ≤ piece ∧ piece ≤ now + max p.ahead p.near := by
  simp only [Plan.next] at h
  repeat' split at h
  all_goals first
    | (simp at h; done)
    | (next hh => cases h; have := firstUnheard_some _ _ _ _ hh; exact ⟨this.1, by omega, by omega⟩)
    | (cases h; next hh => exact ⟨by simpa using hh, by omega, by omega⟩)

/-- A piece is left out only with a sure timing on both sides of it that is the same. -/
theorem left_out_only_between_the_same (p : Plan) (heard : Nat → Bool) (now closed upTo piece : Nat) (settled same : Bool)
    (h : p.next heard now closed settled same = .close upTo) (a : closed ≤ piece) (b : piece < upTo) (out : heard piece = false) :
    settled = true ∧ same = true ∧ ∀ q, upTo - p.window ≤ q → q < upTo → heard q = true := by
  simp only [Plan.next] at h
  repeat' split at h
  all_goals first
    | (simp at h; done)
    | (cases h; next hn hs => exact ⟨by assumption, hs, fun q x y => firstUnheard_none _ _ _ hn q x (by omega)⟩)
    | (cases h; next hn => have := firstUnheard_none _ _ _ hn piece a b; simp_all)
    | (cases h; next hh => have : piece = closed := by omega
                           simp_all)

/-- When the timing at the end isn't the same, all of the stretch gets heard. -/
theorem goes_back_for_the_rest (p : Plan) (heard : Nat → Bool) (now closed piece : Nat) (settled : Bool)
    (a : closed ≤ piece) (b : piece < closed + p.every) (out : heard piece = false) :
    p.next heard now closed settled false ≠ .close (closed + p.every) ∨ p.every = 1 := by
  by_cases one : p.every = 1
  · exact .inr one
  · refine .inl fun h => ?_
    have := left_out_only_between_the_same p heard now closed _ piece settled false h a b out
    simp at this

/-! ### Several pieces in one go (the iPhone)

Reading a piece means opening the video there, so the iPhone gets those that are next anyway together: from the piece it was told
to get, as long as they weren't heard either and `next` could ask for them too. -/

/-- The first piece that isn't wanted any more by the same look -/
def Plan.stop (p : Plan) (now closed : Nat) (settled : Bool) : Nat :=
  if settled then closed + p.every else now + p.near + 1

/-- How many pieces from `start` on are read in one go, `most` at the most -/
def together (heard : Nat → Bool) (start stop : Nat) : Nat → Nat
  | 0 => 0
  | most + 1 => if start < stop && !heard start then together heard (start + 1) stop most + 1 else 0

theorem together_unheard (heard : Nat → Bool) (start stop most k : Nat) (h : k < together heard start stop most) :
    heard (start + k) = false ∧ start + k < stop := by
  induction most generalizing start k with
  | zero => simp [together] at h
  | succ most ih =>
    simp only [together] at h
    split at h
    · next c =>
      simp only [Bool.and_eq_true, decide_eq_true_eq, Bool.not_eq_true'] at c
      cases k with
      | zero => exact ⟨c.2, c.1⟩
      | succ k =>
        have := ih (start + 1) k (by omega)
        rw [show start + (k + 1) = start + 1 + k by omega]
        exact this
    · omega

/-- It never reads what was heard already, nor further ahead than one piece after the other would. -/
theorem together_is_what_it_needs (p : Plan) (heard : Nat → Bool) (now closed piece most k : Nat) (settled same : Bool)
    (h : p.next heard now closed settled same = .hear piece)
    (r : k < together heard piece (p.stop now closed settled) most) :
    heard (piece + k) = false ∧ piece + k ≤ now + max p.ahead p.near := by
  have ⟨unheard, before⟩ := together_unheard _ _ _ _ _ r
  refine ⟨unheard, ?_⟩
  cases settled
  · simp only [Plan.stop, Bool.false_eq_true, ite_false] at before; omega
  · simp only [Plan.stop, ite_true] at before
    simp only [Plan.next, ite_true] at h
    split at h
    · simp at h
    · omega

/-! ## The iPhone's player

mpv has two settings for subtitles, a speed and a delay, and shows at `video` what is at `(video - delay) / speed` in the file.
`SubtitleAutoSync.swift` gives it Vera's timing and what the viewer added with − and + as those two (`SubtitleTiming`). -/

/-- mpv's `sub-delay`, for a timing and the viewer's own milliseconds -/
def mpvDelay (t : Timing) (viewer : Int) : Int := viewer - t.shift

/-- What mpv shows with `sub-speed` at `den / num` -/
def mpvAt (t : Timing) (delay video : Int) : Int := t.num * (video - delay) / t.den

/-- The lines are where the timing has them, as much later as the viewer asked for. -/
theorem mpv_shows_the_timing (t : Timing) (viewer video : Int) : mpvAt t (mpvDelay t viewer) video = t.at (video - viewer) := by
  unfold mpvAt mpvDelay Timing.at
  rw [show video - (viewer - t.shift) = video - viewer + t.shift by omega]

/-- + moves every line just that much later, whatever Vera's timing is. -/
theorem mpv_press_moves (t : Timing) (viewer d video : Int) :
    mpvAt t (mpvDelay t (viewer + d)) (video + d) = mpvAt t (mpvDelay t viewer) video := by
  rw [mpv_shows_the_timing, mpv_shows_the_timing, show video + d - (viewer + d) = video - viewer by omega]

/-! ### Which file its list says is on

mpv says a moment later which subtitle is on, so its list can still be of before the last choice: the viewer tapped two files
quickly, or the stream was opened again and what was on is being put back. Such a list is left alone (`Asked.isOn`), but never
for long: a choice mpv couldn't follow mustn't stop everything. -/

/-- mpv was asked for a track (`none`: no subtitles) and has until then to say it's on -/
structure Asked where
  id : Option Nat
  til : Nat

/-- The list, with `on` selected, is about what was asked for last -/
def Asked.isOn (a : Asked) (on : Option Nat) (now : Nat) : Bool := on == a.id || a.til ≤ now

inductive Report where
  | early | picked | new | same
  deriving DecidableEq

/-- `on`: the selected track, `file`: the added file it is. `tapped`: the file the viewer tapped; `asked`, `shown`: what is synced -/
def report (a : Option Asked) (on : Option Nat) (now file : Nat) (tapped asked shown : Option Nat) : Report :=
  if a.any (!·.isOn on now) then .early
  else if tapped = some file then .picked
  else if asked = some file ∨ shown = some file then .same else .new

/-- A tap is forgotten with the first list that isn't early, and by no other -/
def tapLeft (r : Report) (tapped : Option Nat) : Option Nat := if r = .early then tapped else none

/-- While another track than the one asked for is on, nothing changes: not the file, its timing, nor what was tapped. -/
theorem another_track_waits (id on : Option Nat) (til now file : Nat) (tapped asked shown : Option Nat) (o : on ≠ id) (t : now < til) :
    report (some ⟨id, til⟩) on now file tapped asked shown = .early := by
  simp [report, Asked.isOn, o, Nat.not_le.mpr t]

/-- Whatever was still on its way, the tapped file counts as the viewer's own once its track is on. -/
theorem tap_survives (id : Option Nat) (til t : Nat) (before : List (Option Nat × Nat × Nat)) (now : Nat) (asked shown : Option Nat)
    (h : ∀ l ∈ before, l.1 ≠ id ∧ l.2.1 < til) :
    let tapped := before.foldl (fun tapped l => tapLeft (report (some ⟨id, til⟩) l.1 l.2.1 l.2.2 tapped asked shown) tapped) (some t)
    report (some ⟨id, til⟩) id now t tapped asked shown = .picked := by
  suffices s : before.foldl (fun tapped l => tapLeft (report (some ⟨id, til⟩) l.1 l.2.1 l.2.2 tapped asked shown) tapped) (some t) = some t by
    simp only [s]; simp [report, Asked.isOn]
  induction before with
  | nil => rfl
  | cons l rest ih =>
    have ⟨o, u⟩ := h l (by simp)
    simp only [List.foldl_cons, another_track_waits _ _ _ _ _ _ _ _ o u, tapLeft, ite_true]
    exact ih fun n m => h n (by simp [m])

/-- It never waits for ever, whatever mpv does. -/
theorem never_stuck (id on : Option Nat) (til now file : Nat) (tapped asked shown : Option Nat) (t : til ≤ now) :
    report (some ⟨id, til⟩) on now file tapped asked shown ≠ .early := by
  have on' : (⟨id, til⟩ : Asked).isOn on now = true := by simp [Asked.isOn, t]
  simp only [report, Option.any_some, on', Bool.not_true, Bool.false_eq_true, ite_false]
  split <;> (try split) <;> simp

/-- What was on before the stream was opened again goes on as it was, with its timing and − and +. -/
theorem put_back_goes_on (id : Option Nat) (til now file : Nat) (shown : Option Nat) :
    report (some ⟨id, til⟩) id now file none (some file) shown = .same := by simp [report, Asked.isOn]

end SubtitleSync
