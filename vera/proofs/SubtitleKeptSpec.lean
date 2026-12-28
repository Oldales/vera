/-!
# The subtitle lines a video file has loaded (`VeraTextTracks.kt`)

Every subtitle track's lines are kept as the video loads, also of the tracks that are off. A track that is turned on takes
its lines from there, so the one being said shows at once and the video doesn't load again. When the video does load again
(the audio was changed), the same lines come a second time and must not show twice.
-/

structure Line where
  start : Int
  /-- `none`: until the next one (a picture) -/
  stop : Option Int
  text : String
  deriving DecidableEq, Repr

def Line.shows (l : Line) (now : Int) : Prop := l.start ≤ now ∧ ∀ s, l.stop = some s → now < s

/-- The lines a track hands over when it's turned on, or after a jump: what isn't over at `since`. That is a quarter of a
second before where the video is, since the picture on screen can be a little older than that, and signs drawn once for each
picture are shown by it. -/
def hand (since : Int) (kept : List Line) : List Line :=
  kept.filter fun l => match l.stop with
    | some s => decide (since < s)
    | none => decide (since ≤ l.start) || !kept.any fun m => decide (l.start < m.start ∧ m.start ≤ since)

/-- **A line showing at any time from then on is there**: the one being said, those of the picture on screen, and every
later one. One without an end shows unless a later one has taken its place. -/
theorem all_there (since now : Int) (kept : List Line) (l : Line) (m : l ∈ kept) (h : since ≤ now) (s : l.shows now)
    (last : l.stop = none → ∀ k ∈ kept, k.start ≤ now → k.start ≤ l.start) : l ∈ hand since kept := by
  unfold hand
  rw [List.mem_filter]
  refine ⟨m, ?_⟩
  cases e : l.stop with
  | some t => have := s.2 t e; simp; omega
  | none =>
    simp only [Bool.or_eq_true, decide_eq_true_eq, Bool.not_eq_true', List.any_eq_false]
    right
    intro k hk h
    have := last e k hk (by omega)
    omega

/-- What a track holds while the video loads: the lines of an earlier load that haven't come again, those of this load,
and those the player hasn't read. -/
structure Track where
  before : List Line
  now : List Line
  unread : List Line

def Track.add (t : Track) (l : Line) : Track :=
  if l ∈ t.before then { t with before := t.before.erase l, now := t.now ++ [l] }
  else { t with now := t.now ++ [l], unread := t.unread ++ [l] }

/-- **Loaded again, nothing shows twice**: the same lines leave what is unread as it was, also when a file has the very
same line twice at one time (some draw a sign that way). -/
theorem again (ls had unread : List Line) :
    ls.foldl Track.add ⟨ls, had, unread⟩ = ⟨[], had ++ ls, unread⟩ := by
  induction ls generalizing had with
  | nil => simp
  | cons l ls ih =>
    simp only [List.foldl_cons, Track.add, List.mem_cons, true_or, ite_true, List.erase_cons_head]
    rw [ih]
    simp

/-- A line that wasn't there before is read. -/
theorem fresh (t : Track) (l : Line) (h : l ∉ t.before) : l ∈ (t.add l).unread := by
  simp [Track.add, h]

/-- A jump to `at`, also one the player didn't ask for (a server that lost the video starts it over) -/
def Track.jump (t : Track) (since : Int) : Track := { t with unread := hand since (t.before ++ t.now) }

/-- Nothing that is still to show is missing from what the player will read -/
def Whole (since : Int) (t : Track) : Prop := ∀ l ∈ t.before, ∀ s, l.stop = some s → since < s → l ∈ t.unread

theorem whole_jump (t : Track) (since : Int) : Whole since (t.jump since) := by
  intro l m s e h
  simp only [Track.jump, hand, List.mem_filter, List.mem_append]
  exact ⟨.inl m, by simp [e, h]⟩

theorem unread_stays (t : Track) (k l : Line) (h : l ∈ t.unread) : l ∈ (t.add k).unread := by
  unfold Track.add; split <;> simp [h]

theorem whole_add (t : Track) (k : Line) (since : Int) (h : Whole since t) : Whole since (t.add k) := by
  intro l m s e a
  apply unread_stays
  refine h l ?_ s e a
  unfold Track.add at m
  split at m
  · exact List.mem_of_mem_erase m
  · exact m

/-- **After a jump, every line that loads is there to read**, whether the player had read it before or not. (Without the
jump, one it had read is not: `again`.) -/
theorem reload (ls : List Line) (t : Track) (since : Int) (h : Whole since t) :
    ∀ l ∈ ls, ∀ s, l.stop = some s → since < s → l ∈ (ls.foldl Track.add t).unread := by
  induction ls generalizing t with
  | nil => simp
  | cons k ks ih =>
    intro l m s e a
    simp only [List.foldl_cons]
    rcases List.mem_cons.1 m with rfl | m
    · have there : l ∈ (t.add l).unread := by
        by_cases b : l ∈ t.before
        · exact unread_stays _ _ _ (h l b s e a)
        · exact fresh t l b
      have : ∀ (ks : List Line) (u : Track), l ∈ u.unread → l ∈ (ks.foldl Track.add u).unread := by
        intro ks
        induction ks with
        | nil => simp
        | cons k ks ih => intro u h; exact ih _ (unread_stays _ _ _ h)
      exact this ks _ there
    · exact ih (t.add k) (whole_add t k since h) l m s e a

/-! ## The viewer's timing (− and +), without a seek

`DelayedText.kt` and `VeraOwnText.kt`. Subtitles have a clock of their own: the video's, less the viewer's delay. When the
delay changes, only the lines are read again, from where that clock is now. -/

/-- The subtitles' clock -/
def clock (video delay : Int) : Int := video - delay

/-- **After − or + the line that belongs there shows**, also one the player had passed long ago (`picture`: how much older the
picture on screen can be). -/
theorem shift_shows (video delay picture : Int) (kept : List Line) (l : Line) (m : l ∈ kept) (p : 0 ≤ picture)
    (s : l.shows (clock video delay))
    (last : l.stop = none → ∀ k ∈ kept, k.start ≤ clock video delay → k.start ≤ l.start) :
    l ∈ hand (clock video delay - picture) kept :=
  all_there _ _ kept l m (by omega) s last

/-- What is over by the new timing isn't read again. -/
theorem shift_drops_over (since : Int) (kept : List Line) (l : Line) (t : Int) (e : l.stop = some t) (h : t ≤ since) :
    l ∉ hand since kept := by
  simp only [hand, List.mem_filter, e, decide_eq_true_eq, not_and]
  omega

/-- Reading from the video's own place instead would miss it: at 21 s and 8 s later, the line of 10 to 14 s is the one. -/
example : let l : Line := ⟨10, some 14, "a"⟩
    l.shows (clock 21 8) ∧ l ∉ hand 21 [l] ∧ l ∈ hand (clock 21 8) [l] := by
  refine ⟨⟨by decide, ?_⟩, by decide, by decide⟩
  intro s h
  cases h
  decide

/-- Lines go once they're behind both the video and the subtitles' clock (`passed`), so a later timing finds its own. -/
def dropBefore (video delay behind : Int) : Int := min video (clock video delay) - behind

theorem later_still_kept (video delay behind : Int) (l : Line) (s : l.shows (clock video delay)) (b : 0 ≤ behind) :
    ∀ t, l.stop = some t → dropBefore video delay behind < t := by
  intro t e
  have := s.2 t e
  unfold dropBefore
  omega

/-- Where the lines the player reads come from -/
inductive From | vera | media3
  deriving DecidableEq, Repr

/-- The player: where the video is, how often it had to jump or load again, and the subtitle that is on -/
structure Player where
  video : Int
  delay : Int
  seeks : Nat
  /-- a file made to follow the sound shows instead (`VeraSubtitleLead`) -/
  led : Bool
  text : Option From
  /-- the delay the lines were last read by -/
  readBy : Int
  deriving DecidableEq, Repr

/-- The next draw: lines of Vera's own are read again when they were read by another delay, but not under a led file -/
def Player.draw (p : Player) : Player :=
  if p.text = some From.vera ∧ p.led = false then { p with readBy := p.delay } else p

/-- − or +. Only Media3's own lines need a seek. -/
def Player.shift (p : Player) (delay : Int) : Player :=
  { p with delay, seeks := if p.text = some From.media3 ∧ p.led = false then p.seeks + 1 else p.seeks }.draw

/-- **Vera's own lines move without a seek**, however often it's pressed. -/
theorem shift_never_seeks (ds : List Int) (p : Player) (h : p.text = some From.vera) :
    (ds.foldl Player.shift p).seeks = p.seeks ∧ (ds.foldl Player.shift p).video = p.video := by
  induction ds generalizing p with
  | nil => exact ⟨rfl, rfl⟩
  | cons d ds ih =>
    have t : (p.shift d).text = some From.vera := by simp only [Player.shift, Player.draw, h]; split <;> rfl
    have s : (p.shift d).seeks = p.seeks ∧ (p.shift d).video = p.video := by
      simp only [Player.shift, Player.draw, h]; split <;> simp
    have := ih (p.shift d) t
    exact ⟨this.1.trans s.1, this.2.trans s.2⟩

/-- and are read by the new timing at the next draw. -/
theorem shift_read (p : Player) (d : Int) (h : p.text = some From.vera) (l : p.led = false) : (p.shift d).readBy = d := by
  simp [Player.shift, Player.draw, h, l]

/-- A timing changed under a led file has its turn when that is over. -/
theorem read_after_lead (p : Player) (d : Int) (h : p.text = some From.vera) :
    ({ p.shift d with led := false }.draw).readBy = d := by
  cases l : p.led <;> simp [Player.shift, Player.draw, h, l]

/-- With subtitles off nothing seeks either. -/
theorem off_never_seeks (p : Player) (d : Int) (h : p.text = none) : (p.shift d).seeks = p.seeks := by
  simp [Player.shift, Player.draw, h]

/-! ## The subtitle files next to a video (`VeraTextSwitch.kt`)

All of them, from the start or come later, are read when they're picked and turned on through a slot. -/

/-- What was asked for last (`turn`), and which subtitle the player was told to show (`chosen`; 0: none) -/
structure Asked where
  turn : Nat
  chosen : Nat
  deriving DecidableEq, Repr

/-- A file that was asked for at `was` arrives -/
def Asked.arrives (now was : Asked) (file : Nat) : Asked :=
  if now.turn = was.turn ∧ now.chosen = was.chosen then { now with chosen := file } else now

/-- **A file that comes too late changes nothing**: another was asked for, or the player shows something else by now. -/
theorem late_changes_nothing (now was : Asked) (file : Nat) (h : now ≠ was) : now.arrives was file = now := by
  unfold Asked.arrives
  split
  · next e => exact absurd (by cases now; cases was; simp_all) h
  · rfl

theorem in_time_shows (was : Asked) (file : Nat) : (was.arrives was file).chosen = file := by
  simp [Asked.arrives]
