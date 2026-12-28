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

/-- What the viewer does with the subtitles, on the phone and on a TV alike (`PlayerHost.userSubtitleAction`): whatever was on
its way isn't wanted any more, also when the player goes on showing what it did -/
def Asked.acts (a : Asked) (chosen : Nat) : Asked := ⟨a.turn + 1, chosen⟩

/-- **Picking what already shows, or Off once more, drops the file on its way** (by `chosen` alone it would still come). -/
theorem act_drops_late (was : Asked) (chosen file : Nat) : (was.acts chosen).arrives was file = was.acts chosen := by
  apply late_changes_nothing
  intro h
  have := congrArg Asked.turn h
  simp only [Asked.acts] at this
  omega

/-! ## A slot's next file, and what was made for the one before

There are two slots, so a third file is in the first one's again. A lead (`VeraSubtitleLead`) therefore says which file it's
for, not which slot. -/

/-- What a slot has -/
structure Slot where
  slot : Nat
  file : Nat
  deriving DecidableEq, Repr

/-- Whether the lead made for the file `made` shows instead of what this slot has -/
def leads (made : Nat) (now : Slot) : Bool := decide (made = now.file)

/-- **A lead never shows over another file**, whichever slot that is in. -/
theorem lead_only_its_file (made : Nat) (now : Slot) (h : now.file ≠ made) : leads made now = false := by
  simp [leads, Ne.symm h]

/-- In the other slot the same file is still its file. -/
theorem lead_follows_its_file (made slot : Nat) : leads made ⟨slot, made⟩ = true := by simp [leads]

/-- The slot alone can't tell: file 1 in slot 0, file 2 in slot 1, file 3 in slot 0. -/
example : let first : Slot := ⟨0, 1⟩
    let third : Slot := ⟨0, 3⟩
    first.slot = third.slot ∧ leads first.file third = false := by decide

/-! ## Turned on while the video is stopped

Media3's renderer reads once each time it draws, and what comes out first is only what kind of lines they are. A stopped video
hardly draws, so the first drawing reads on by itself (`TimedSigns.late` in `DelayedText.kt`). -/

/-- What one read brings -/
inductive Read | kind | line (l : Line)
  deriving DecidableEq, Repr

/-- The lines read in one drawing: on past the kind, and until one starts after `soon` -/
def readOn (soon : Int) : List Read → List Line
  | [] => []
  | .kind :: rest => readOn soon rest
  | .line l :: rest => if l.start ≤ soon then l :: readOn soon rest else [l]

/-- **Every line that has started is read in the first drawing** (they come in the order they start). -/
theorem first_drawing_has_it (soon : Int) (ls : List Line) (o : ls.Pairwise fun a b => a.start ≤ b.start) (l : Line)
    (m : l ∈ ls) (h : l.start ≤ soon) : l ∈ readOn soon (.kind :: ls.map .line) := by
  simp only [readOn]
  induction ls with
  | nil => simp at m
  | cons k ks ih =>
    rw [List.pairwise_cons] at o
    simp only [List.map_cons, readOn]
    rcases List.mem_cons.1 m with rfl | m
    · simp [h]
    · have := o.1 l m
      rw [ite_eq_left (by omega)]
      exact List.mem_cons_of_mem _ (ih o.2 m)

/-!
## Pictures (`VeraPictures.kt`)

PGS, VobSub and DVB lines are kept packed, and only those of the track that is on are unpacked, a few ahead
of the player. A DVB packet can say only what changes on the page, so unpacking is a fold over what came before. A `fresh` one
starts the page anew; every PGS and VobSub packet does.

A DVB file also says things that a new page leaves as they are, in Media3's `DvbParser` too: how big the screen is (the display
definition), and the colours and shapes of the ancillary page. Those are a packet's `lasts`, each with what it is about.
-/

structure Packet where
  fresh : Bool
  data : String
  lasts : List (Nat × String) := []
  deriving DecidableEq, Repr

/-- What is unpacked again after a jump: from the last fresh one on (all there is, when none is) -/
def fromFresh : List Packet → List Packet
  | [] => []
  | p :: ps => if ps.any (·.fresh) then fromFresh ps else p :: ps

/-- `step` is the unpacker, `S` what it remembers of the page: after a fresh packet nothing of what came before is left. (What
lasts isn't part of it: see `Lasting`.) -/
def Forgets {S : Type} (step : S → Packet → S) : Prop := ∀ p : Packet, p.fresh = true → ∀ s t, step s p = step t p

/-- **The page unpacked after a jump is the one there would be had the whole file been unpacked**, whatever the unpacker
did before. -/
theorem jump_same {S : Type} (step : S → Packet → S) (f : Forgets step) (ps : List Packet) (h : ps.any (·.fresh) = true)
    (s t : S) : (fromFresh ps).foldl step s = ps.foldl step t := by
  induction ps generalizing s t with
  | nil => simp at h
  | cons p ps ih =>
    unfold fromFresh
    split
    · next a => exact ih a s (step t p)
    · next a =>
      have : p.fresh = true := by simpa [a] using h
      simp only [List.foldl_cons, f p this s t]

/-- **A fresh one needs none before it**, so for PGS and VobSub a jump unpacks one picture. -/
theorem fresh_alone (ps : List Packet) (p : Packet) (h : p.fresh = true) : fromFresh (ps ++ [p]) = [p] := by
  induction ps with
  | nil => simp [fromFresh]
  | cons q qs ih => simp [fromFresh, h, ih]

theorem fromFresh_append (a b : List Packet) (h : a.any (·.fresh) = true) :
    fromFresh (a ++ b) = if b.any (·.fresh) then fromFresh b else fromFresh a ++ b := by
  induction a with
  | nil => simp at h
  | cons p a ih =>
    by_cases q : a.any (·.fresh) = true
    · have : (a ++ b).any (·.fresh) = true := by simp only [List.any_append, q, Bool.true_or]
      simp only [List.cons_append, fromFresh, this, q, ite_true]
      exact ih q
    · have q : a.any (·.fresh) = false := by simpa using q
      by_cases r : b.any (·.fresh) = true
      · simp only [List.cons_append, fromFresh, List.any_append, r, Bool.or_true, ite_true]
        clear ih h
        induction a with
        | nil => rfl
        | cons k a ih =>
          simp only [List.any_cons, Bool.or_eq_false_iff] at q
          simp only [List.cons_append, fromFresh, List.any_append, r, Bool.or_true, ite_true]
          exact ih (by simp [q.2]) q.2
      · have r : b.any (·.fresh) = false := by simpa using r
        simp [fromFresh, List.any_append, q, r]

theorem fromFresh_fresh (a : List Packet) (h : a.any (·.fresh) = true) : (fromFresh a).any (·.fresh) = true := by
  induction a with
  | nil => simp at h
  | cons p a ih =>
    unfold fromFresh
    split
    · next q => exact ih q
    · exact h

/-- **What is long over can go**: of `a`, what the video has passed, only what starts at its last fresh one stays, and every
later picture still unpacks the same. -/
theorem trim_same (a b : List Packet) (h : a.any (·.fresh) = true) : fromFresh (fromFresh a ++ b) = fromFresh (a ++ b) := by
  rw [fromFresh_append a b h, fromFresh_append _ b (fromFresh_fresh a h)]
  have : fromFresh (fromFresh a) = fromFresh a := by
    clear b
    induction a with
    | nil => rfl
    | cons p a ih =>
      by_cases q : a.any (·.fresh) = true
      · simp only [fromFresh, q, ite_true]; exact ih q
      · simp [fromFresh, q]
  rw [this]

/-- What the unpacker remembers next to the page, whatever page starts: the last one said of each thing -/
abbrev Lasting := Nat → Option String

def nothing : Lasting := fun _ => none

def Lasting.set (k : Lasting) (x : Nat × String) : Lasting := fun n => if x.1 = n then some x.2 else k n

def Lasting.put (k : Lasting) (l : List (Nat × String)) : Lasting := l.foldl Lasting.set k

/-- What a line keeps of all that was said before it: the last of each -/
def setup (l : List (Nat × String)) : List (Nat × String) := l.foldl (fun l x => l.filter (fun y => y.1 != x.1) ++ [x]) []

theorem put_append (k : Lasting) (a b : List (Nat × String)) : k.put (a ++ b) = (k.put a).put b := by simp [Lasting.put]

theorem put_filter (l : List (Nat × String)) (m n : Nat) (ne : m ≠ n) (j k : Lasting) (h : j n = k n) :
    j.put (l.filter fun y => y.1 != m) n = k.put l n := by
  induction l generalizing j k with
  | nil => exact h
  | cons x l ih =>
    by_cases e : x.1 = m
    · rw [List.filter_cons_of_neg (by simp [e])]
      exact ih j (k.set x) (by simp [Lasting.set, e, ne, h])
    · rw [List.filter_cons_of_pos (by simp [e])]
      exact ih (j.set x) (k.set x) (by simp [Lasting.set, h])

/-- **The last of each says as much as all of them.** -/
theorem setup_same (k : Lasting) (l : List (Nat × String)) : k.put (setup l) = k.put l := by
  have : ∀ (l a : List (Nat × String)), k.put (l.foldl (fun l x => l.filter (fun y => y.1 != x.1) ++ [x]) a) = k.put (a ++ l) := by
    intro l
    induction l with
    | nil => simp
    | cons x l ih =>
      intro a
      rw [List.foldl_cons, ih, put_append, put_append k a, put_append]
      have : (k.put (a.filter fun y => y.1 != x.1)).put [x] = (k.put a).set x := by
        funext n
        simp only [Lasting.put, List.foldl_cons, List.foldl_nil, Lasting.set]
        split
        · rfl
        · next ne => exact put_filter a x.1 n ne k k rfl
      rw [this]
      rfl
  simpa [setup] using this l []

/-- The whole unpacker: the page, and what lasts. A picture is drawn from both, once its packet is read. -/
def unpack {S : Type} (step : S → Packet → S) (s : S × Lasting) (ps : List Packet) : S × Lasting :=
  ps.foldl (fun s p => (step s.1 p, s.2.put p.lasts)) s

theorem unpack_both {S : Type} (step : S → Packet → S) (ps : List Packet) (s : S × Lasting) :
    unpack step s ps = (ps.foldl step s.1, s.2.put (ps.flatMap (·.lasts))) := by
  induction ps generalizing s with
  | nil => rfl
  | cons p ps ih =>
    have := ih (step s.1 p, s.2.put p.lasts)
    simp only [unpack, List.foldl_cons, List.flatMap_cons, put_append] at this ⊢
    exact this

theorem fromFresh_end (ps : List Packet) : ∃ a, ps = a ++ fromFresh ps := by
  induction ps with
  | nil => exact ⟨[], rfl⟩
  | cons p ps ih =>
    unfold fromFresh
    split
    · obtain ⟨a, e⟩ := ih; exact ⟨p :: a, by rw [List.cons_append, ← e]⟩
    · exact ⟨[], rfl⟩

/-- **A picture unpacked after a jump is the one that would show had the whole file been unpacked**: the unpacker starts from
nothing, gets the last of each thing said before the fresh packet, and then the packets from that one on. -/
theorem picture_same {S : Type} (step : S → Packet → S) (f : Forgets step) (ps : List Packet) (h : ps.any (·.fresh) = true) :
    ∃ a, ps = a ++ fromFresh ps ∧ ∀ s t,
      unpack step (s, nothing.put (setup (a.flatMap (·.lasts)))) (fromFresh ps) = unpack step (t, nothing) ps := by
  obtain ⟨a, e⟩ := fromFresh_end ps
  refine ⟨a, e, fun s t => ?_⟩
  have both : ps.flatMap (·.lasts) = a.flatMap (·.lasts) ++ (fromFresh ps).flatMap (·.lasts) := by
    rw [← List.flatMap_append, ← e]
  simp only [unpack_both, jump_same step f ps h s t, setup_same, both, put_append]

/-- Without it the size of the screen, said once at the start, would be lost with the first fresh packet. -/
example : let ps : List Packet := [⟨true, "a", [(0, "1920x1080")]⟩, ⟨true, "b", []⟩]
    nothing.put ((fromFresh ps).flatMap (·.lasts)) 0 = none ∧ nothing.put (ps.flatMap (·.lasts)) 0 = some "1920x1080" := by decide

/-- **A load that began further on doesn't contradict one that began before it**: whatever it knows (`b`), the other knows the
same. So a line that comes again can keep what it knew. -/
theorem longer_agrees (a b : List (Nat × String)) (n : Nat) (h : (nothing.put b n).isSome) :
    nothing.put (a ++ b) n = nothing.put b n := by
  have : ∀ (b : List (Nat × String)) (j k : Lasting), (j n = k n ∨ j n = none) → (j.put b n).isSome → k.put b n = j.put b n := by
    intro b
    induction b with
    | nil =>
      intro j k e h
      rcases e with e | e
      · exact e.symm
      · simp [Lasting.put, e] at h
    | cons x b ih =>
      intro j k e h
      refine ih (j.set x) (k.set x) ?_ h
      simp only [Lasting.set]
      split
      · exact .inl rfl
      · exact e
  rw [put_append]
  exact this b nothing (nothing.put a) (.inr rfl) h

/-- The pictures of one turn: read by the player, waiting for it, being unpacked, and not yet unpacked -/
structure Reader where
  turn : Nat
  read : List Packet
  ready : List Packet
  /-- with the turn it was taken in -/
  busy : Option (Nat × Packet)
  unread : List Packet

/-- The one being unpacked, if it is still wanted -/
def Reader.wanted (r : Reader) : List Packet :=
  match r.busy with
  | some (t, p) => if t = r.turn then [p] else []
  | none => []

def Reader.all (r : Reader) : List Packet := r.read ++ r.ready ++ r.wanted ++ r.unread

/-- The next one to unpack, when fewer than `ahead` wait -/
def Reader.take (ahead : Nat) (r : Reader) : Reader :=
  match r.busy, r.unread with
  | none, p :: ps => if r.ready.length < ahead then { r with busy := some (r.turn, p), unread := ps } else r
  | _, _ => r

def Reader.done (r : Reader) : Reader := { r with ready := r.ready ++ r.wanted, busy := none }

def Reader.give (r : Reader) : Reader :=
  match r.ready with
  | p :: ps => { r with read := r.read ++ [p], ready := ps }
  | [] => r

/-- A jump, or the track turned off and on: `ps` is what the player reads now -/
def Reader.turned (r : Reader) (ps : List Packet) : Reader := { r with turn := r.turn + 1, read := [], ready := [], unread := ps }

/-- **Nothing is lost, doubled or out of order** on its way through the other thread. -/
theorem take_all (ahead : Nat) (r : Reader) : (r.take ahead).all = r.all := by
  unfold Reader.take
  split
  · next b u => split <;> simp [Reader.all, Reader.wanted, b, u]
  · rfl

theorem done_all (r : Reader) : r.done.all = r.all := by simp [Reader.done, Reader.all, Reader.wanted]

theorem give_all (r : Reader) : r.give.all = r.all := by
  unfold Reader.give
  split
  · next e => simp [Reader.all, Reader.wanted, e]
  · rfl

/-- **After a jump only what belongs there comes**: a picture that was being unpacked for the time before it doesn't. -/
theorem turned_all (r : Reader) (ps : List Packet) (h : ∀ t p, r.busy = some (t, p) → t ≤ r.turn) : (r.turned ps).all = ps := by
  unfold Reader.all Reader.turned Reader.wanted
  cases b : r.busy with
  | none => simp
  | some x =>
    have := h x.1 x.2 b
    have : ¬ x.1 = r.turn + 1 := by omega
    simp [this]

/-- What the player asks before it takes the subtitles for finished -/
def Reader.over (r : Reader) : Prop := r.unread = [] ∧ r.ready = [] ∧ r.busy = none

/-- **It doesn't end with a picture still on its way.** -/
theorem over_all (r : Reader) (h : r.over) : r.read = r.all := by
  obtain ⟨u, y, b⟩ := h
  simp [Reader.all, Reader.wanted, u, y, b]

/-- No more than `ahead` wait for the player, with the one being unpacked -/
def Reader.Few (ahead : Nat) (r : Reader) : Prop := r.ready.length + r.wanted.length ≤ ahead

/-- **Only a few are unpacked ahead of the player**, whatever it does. -/
theorem take_few (ahead : Nat) (r : Reader) (h : r.Few ahead) : (r.take ahead).Few ahead := by
  unfold Reader.take
  split
  · split
    · simp only [Reader.Few, Reader.wanted, ite_true, List.length_singleton]; omega
    · exact h
  · exact h

theorem done_few (ahead : Nat) (r : Reader) (h : r.Few ahead) : r.done.Few ahead := by
  simpa [Reader.Few, Reader.done, Reader.wanted] using h

theorem give_few (ahead : Nat) (r : Reader) (h : r.Few ahead) : r.give.Few ahead := by
  unfold Reader.give
  split
  · next e => simp only [Reader.Few, Reader.wanted, e, List.length_cons] at h ⊢; omega
  · exact h

theorem turned_few (ahead : Nat) (r : Reader) (ps : List Packet) (h : ∀ t p, r.busy = some (t, p) → t ≤ r.turn) :
    (r.turned ps).Few ahead := by
  unfold Reader.Few Reader.turned Reader.wanted
  cases b : r.busy with
  | none => simp
  | some x =>
    have := h x.1 x.2 b
    have : ¬ x.1 = r.turn + 1 := by omega
    simp [this]

/-!
### With the video stopped

`first_drawing_has_it` counts on a line being there when it's asked for, and a picture may still be packed. So a stopped player
waits for those that have started (`Track.due` in `VeraTextTracks.kt`), but on its own thread, so not for long: after a turn there is
one deadline for all of them together (`Track.until`). Only what is unpacked by then is sure to be in the first drawing. The rest
isn't lost: it comes with a later one.
-/

/-- What the player gets, one ask after another, and the time it is then. `done` is when a picture is unpacked, `t` is now. For one
that isn't there it stays only if it `waits` for that one, and never past `deadline`. (Only the waiting takes time here.) -/
def asks (waits : Line → Bool) (done : Line → Nat) (deadline : Nat) : Nat → List Line → List Line × Nat
  | t, [] => ([], t)
  | t, l :: ls =>
    if done l ≤ t then
      let r := asks waits done deadline t ls
      (l :: r.1, r.2)
    else if waits l then
      if done l ≤ deadline then
        let r := asks waits done deadline (done l) ls
        (l :: r.1, r.2)
      else ([], max t deadline)
    else ([], t)

/-- **Every picture that has started by `now` is read, as long as those that have started are unpacked before the deadline.**
Past it nothing is promised about the first drawing. -/
theorem started_all_read (now : Int) (done : Line → Nat) (deadline : Nat) (ls : List Line)
    (o : ls.Pairwise fun a b => a.start ≤ b.start) (inTime : ∀ k ∈ ls, k.start ≤ now → done k ≤ deadline)
    (l : Line) (m : l ∈ ls) (h : l.start ≤ now) (t : Nat) :
    l ∈ (asks (fun k => decide (k.start ≤ now)) done deadline t ls).1 := by
  induction ls generalizing t with
  | nil => simp at m
  | cons k ks ih =>
    rw [List.pairwise_cons] at o
    have started : k.start ≤ now := by
      rcases List.mem_cons.1 m with rfl | m
      · exact h
      · have := o.1 l m
        omega
    have soon := inTime k List.mem_cons_self started
    have rest := ih o.2 fun j i => inTime j (List.mem_cons_of_mem _ i)
    simp only [asks, started, decide_true, soon, ite_true]
    split <;> rcases List.mem_cons.1 m with rfl | m
    · exact List.mem_cons_self
    · exact List.mem_cons_of_mem _ (rest m _)
    · exact List.mem_cons_self
    · exact List.mem_cons_of_mem _ (rest m _)

/-- **The player never waits past the deadline**, however many pictures have started and however slow they are. -/
theorem waits_bounded (waits : Line → Bool) (done : Line → Nat) (deadline : Nat) (ls : List Line) (t : Nat) :
    (asks waits done deadline t ls).2 ≤ max t deadline := by
  induction ls generalizing t with
  | nil => simp only [asks]; omega
  | cons k ks ih =>
    simp only [asks]
    split
    · exact ih t
    · split
      · split
        · have := ih (done k)
          simp only
          omega
        · exact Nat.le_refl _
      · simp only
        omega

/-- Waiting for the first one alone misses the empty one that takes it away again. -/
example : let a : Line := ⟨1, none, "a"⟩
    let gone : Line := ⟨6, none, ""⟩
    (asks (fun k => decide (k = a)) (fun k => if k = a then 20 else 40) 200 0 [a, gone]).1 = [a] := by decide

/-- One that takes too long isn't in the first drawing, and the player goes on at the deadline. -/
example : let a : Line := ⟨1, none, "a"⟩
    let slow : Line := ⟨6, none, "slow"⟩
    asks (fun _ => true) (fun k => if k = a then 20 else 900) 200 0 [a, slow] = ([a], 200) := by decide

/-!
### Back ten seconds

The player reads on for as long as there is something, so soon all that has loaded is unpacked, and a small jump back asks for
all of it once more. What was unpacked is therefore kept for the track that is on, within `room`. A picture is a number here, its
place in the file: that settles what it looks like (`picture_same`).
-/

/-- What pictures take, once unpacked -/
def takes (size : Nat → Nat) (c : List Nat) : Nat := (c.map size).sum

/-- One after another goes until there is room -/
def fit (room : Nat) (size : Nat → Nat) (pick : List Nat → Nat) : Nat → List Nat → List Nat
  | 0, _ => []
  | n + 1, c => if takes size c ≤ room then c else fit room size pick n (c.eraseIdx (pick c))

/-- The player reads `i`: it's only unpacked when it isn't there -/
def readOne (room : Nat) (size : Nat → Nat) (pick : List Nat → Nat) (c : List Nat) (i : Nat) : List Nat :=
  if i ∈ c then c else fit room size pick (c.length + 1) (c ++ [i])

/-- **They never take more than `room`.** -/
theorem fit_room (room : Nat) (size : Nat → Nat) (pick : List Nat → Nat) (n : Nat) (c : List Nat) :
    takes size (fit room size pick n c) ≤ room := by
  induction n generalizing c with
  | zero => simp [fit, takes]
  | succ n ih =>
    unfold fit
    split
    · assumption
    · exact ih _

/-- **A jump back unpacks nothing again** when what has loaded fits: every picture read since the track was turned on is there. -/
theorem back_free (room : Nat) (size : Nat → Nat) (pick : List Nat → Nat) (loaded c : List Nat)
    (h : takes size c + takes size loaded ≤ room) :
    ∀ i, i ∈ c ∨ i ∈ loaded → i ∈ loaded.foldl (readOne room size pick) c := by
  induction loaded generalizing c with
  | nil => simp
  | cons k ks ih =>
    intro i m
    have h : takes size c + (size k + takes size ks) ≤ room := by simpa [takes] using h
    simp only [List.foldl_cons]
    by_cases q : k ∈ c
    · have e : readOne room size pick c k = c := by simp [readOne, q]
      rw [e]
      refine ih c (by omega) i ?_
      rcases m with m | m
      · exact .inl m
      · rcases List.mem_cons.1 m with rfl | m
        · exact .inl q
        · exact .inr m
    · have more : takes size (c ++ [k]) = takes size c + size k := by simp [takes]
      have e : readOne room size pick c k = c ++ [k] := by
        have : takes size (c ++ [k]) ≤ room := by omega
        simp [readOne, q, fit, this]
      rw [e]
      refine ih (c ++ [k]) (by omega) i ?_
      rcases m with m | m
      · exact .inl (by simp [m])
      · rcases List.mem_cons.1 m with rfl | m
        · exact .inl (by simp)
        · exact .inr m

/-!
### Too much
-/

/-- What the tracks take, and whether each is on -/
def total (ts : List (Nat × Bool)) : Nat := (ts.map (·.1)).sum

/-- Only a track that is off is ever picked to go -/
def OnlyOff (pick : List (Nat × Bool) → Option Nat) : Prop := ∀ ts i, pick ts = some i → ∀ t, ts[i]? = some t → t.2 = false

/-- One track after another loses its lines, as long as they take more than `most` and there is one to pick -/
def evict (most : Nat) (pick : List (Nat × Bool) → Option Nat) : Nat → List (Nat × Bool) → List (Nat × Bool)
  | 0, ts => ts
  | n + 1, ts =>
    if total ts ≤ most then ts else
      match pick ts with
      | none => ts
      | some i => evict most pick n (ts.set i (0, false))

/-- **Within the room there is, every track stays whole**, so turning one on loads nothing again. -/
theorem roomy (most n : Nat) (pick : List (Nat × Bool) → Option Nat) (ts : List (Nat × Bool)) (h : total ts ≤ most) :
    evict most pick n ts = ts := by
  cases n <;> simp [evict, h]

/-- **The track that is on never loses a line this way**, however much there is. -/
theorem on_stays (most n : Nat) (pick : List (Nat × Bool) → Option Nat) (off : OnlyOff pick) (ts : List (Nat × Bool)) (i : Nat)
    (t : Nat × Bool) (e : ts[i]? = some t) (on : t.2 = true) : (evict most pick n ts)[i]? = some t := by
  induction n generalizing ts with
  | zero => exact e
  | succ n ih =>
    unfold evict
    split
    · exact e
    · split
      · exact e
      · next j p =>
        apply ih
        have : j ≠ i := by
          rintro rfl
          simp [off ts j p t e] at on
        rw [List.getElem?_set_ne this]
        exact e
