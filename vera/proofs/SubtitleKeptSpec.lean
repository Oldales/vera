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
