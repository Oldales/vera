/- Borrowed sound mixed into the video's own while that goes on (phone player: BorrowMix.kt, BorrowMixer.kt, BorrowDonor.kt,
   BorrowedAudio.kt). The player keeps reading, decoding and timing the video's own sound track. Just before the phone's speaker
   its samples are faded over to the other copy's and back, so nothing is stopped, emptied or read anew.

   Fades are counted in frames (one sample of every channel): 0 is silent, `full` is as loud as it is. -/
namespace BorrowMix

/-! ## 1. A piece of sound goes through once

  The phone's output takes a piece or says "not yet", and then wants the very same piece again. It is mixed the first time only:
  mixed again it would fade twice as fast. -/

structure Line where
  held : Option Nat := none   -- frames of the mixed piece the output hasn't taken yet
  mixed : Nat := 0            -- frames mixed so far
  out : Nat := 0              -- frames the output took

/-- The player offers a piece of `n` frames; `takes`: the output has room for it. The player offers it again until it's taken. -/
def offer (l : Line) (n : Nat) (takes : Bool) : Line :=
  let m := match l.held with | none => { l with held := some n, mixed := l.mixed + n } | some _ => l
  if takes then { m with held := none, out := m.out + (m.held.getD 0) } else m

def fine (l : Line) : Prop := l.mixed = l.out + l.held.getD 0

/-- As many frames come out as went in, whatever is heard: the player's clock counts them, so the picture never notices. -/
theorem same_length (l : Line) (n : Nat) (takes : Bool) (h : fine l) : fine (offer l n takes) := by
  unfold fine at *
  cases hh : l.held <;> cases takes <;> simp_all [offer] <;> omega

theorem refused_is_not_mixed_again (l : Line) (n m : Nat) (h : l.held = some m) : (offer l n false) = l := by
  simp [offer, h]

theorem taken_whole (l : Line) (n : Nat) (h : l.held = none) : (offer l n true).out = l.out + n ∧ (offer l n true).held = none := by
  simp [offer, h]

/-! ## 2. How loud the other copy is

  `left`: how many frames of it are there from this one on, without a gap. -/

/-- One frame further. `up`: it's wanted and there. Whatever is wanted, it's never louder than what's left allows. -/
def step (full gain left : Nat) (up : Bool) : Nat := min (if up then min full (gain + 1) else gain - 1) left

/-- What is heard of it is there. No sound is ever made up, or read from a place that was written over. -/
theorem heard_is_there (full gain left : Nat) (up : Bool) (h : 0 < step full gain left up) : 0 < left := by
  unfold step at h; omega

theorem never_louder (full gain left : Nat) (up : Bool) (h : gain ≤ full) : step full gain left up ≤ full := by
  unfold step; split <;> omega

/-- With a whole fade of it left it never jumps, so it never clicks: a frame changes it by one at most. -/
theorem no_jump (full gain left : Nat) (up : Bool) (hg : gain ≤ full) (hl : full ≤ left) :
    step full gain left up ≤ gain + 1 ∧ gain ≤ step full gain left up + 1 := by
  unfold step; split <;> omega

/-- `goal`: up only while a whole fade more than this piece is there (`has` in the code). -/
def goal (want : Bool) (there frames full : Nat) : Bool := want && decide (frames + full ≤ there)

/-- It runs out: from a piece that had a fade to spare on, it is silent before the last frame that's there, one step at a time.
    `g ≤ left` holds at the start of that piece and stays true. -/
theorem fades_before_the_end (full gain left : Nat) (h : gain ≤ left) :
    step full gain left false ≤ left - 1 ∧ step full gain left false = gain - 1 := by
  unfold step; simp; omega

/-- The next piece begins with a fade to spare: the frames of this one are gone, and `full` more were there. -/
theorem fade_to_spare (want : Bool) (there frames full : Nat) (h : goal want there frames full = true) : full ≤ there - frames := by
  simp [goal] at h; omega

/-- Not wanted, or not there: it's the video's own again after one fade, and nothing waited. -/
theorem back_to_own (full : Nat) : ∀ gain left, gain ≤ full → full ≤ left →
    (Nat.repeat (fun g => step full g left false) full gain) = 0 := by
  have go : ∀ n gain left, full ≤ left → gain ≤ full → (Nat.repeat (fun g => step full g left false) n gain) = gain - n := by
    intro n
    induction n with
    | zero => intros; simp [Nat.repeat]
    | succ n ih =>
      intro gain left hl hg
      simp only [Nat.repeat]
      rw [ih gain left hl hg]
      unfold step; simp; omega
  intro gain left hg hl
  rw [go full gain left hl hg]; omega

/-! ### Several at once

  Another language, or the same one moved earlier or later, is one more voice: it rises while the others sink. The video's own
  has what's left of `full`. -/

def total (gains : List Nat) : Nat := gains.foldr (· + ·) 0

theorem total_cons (g : Nat) (rest : List Nat) : total (g :: rest) = g + total rest := rfl

/-- The others sink together -/
def sink (gains : List Nat) : List Nat := gains.map (· - 1)

theorem sink_less (gains : List Nat) : total (sink gains) ≤ total gains := by
  induction gains with
  | nil => simp [sink, total]
  | cons g rest ih =>
    have := total_cons g rest
    have h2 : total (sink (g :: rest)) = (g - 1) + total (sink rest) := rfl
    omega

theorem sink_some (gains : List Nat) (h : 0 < total gains) : total (sink gains) + 1 ≤ total gains := by
  induction gains with
  | nil => simp [total] at h
  | cons g rest ih =>
    have h1 := total_cons g rest
    have h2 : total (sink (g :: rest)) = (g - 1) + total (sink rest) := rfl
    have h3 := sink_less rest
    by_cases hg : g = 0
    · subst hg; have := ih (by omega); omega
    · omega

/-- Together they're never louder than one alone, so the video's own is never below nothing and the sum never clips by itself. -/
theorem never_over_full (full gain left : Nat) (others : List Nat) (h : gain + total others ≤ full) :
    step full gain left true + total (sink others) ≤ full := by
  have h1 := sink_less others
  by_cases h0 : 0 < total others
  · have := sink_some others h0
    unfold step; simp; omega
  · unfold step; simp; omega

/-- One that is still to come leaves the one that's heard alone. The others begin to sink with its first frame (`begun`) and don't
    stop halfway, whatever becomes of it. -/
def sinks (want targetThere begun : Bool) : Bool := !want || targetThere || begun

theorem the_old_one_waits_for_the_new : sinks true false false = false := rfl
theorem never_stuck_halfway (want targetThere : Bool) : sinks want targetThere true = true := by simp [sinks]

/-- Until then the old one stays as loud as it is, and it runs out as any other -/
def stay (gain left : Nat) : Nat := min gain left

theorem staying_is_there (gain left : Nat) (h : 0 < stay gain left) : 0 < left := by unfold stay at h; omega

/-- The first piece after a jump has nothing before it to fade from, so it's the other copy at once. -/
def fresh (full there frames : Nat) (want : Bool) : Nat := if goal want there frames full then full else 0

theorem fresh_is_there (full there frames : Nat) (want : Bool) (h : 0 < fresh full there frames want) : frames + full ≤ there := by
  unfold fresh at h
  split at h
  · rename_i hg; simp [goal] at hg; exact hg.2
  · omega

/-! ## 3. After a jump

  The sound was emptied. The other copy has to be decoded from its new place first, which takes some ten milliseconds when it's
  loaded. Without a short wait the video's own would be heard for a moment at each jump. `held`: how long it has waited while
  the video wants to play. -/

def most : Nat := 1200

/-- Whether the piece is held back. `first`: nothing was let through since the jump. `spent`: the last wait was for nothing. -/
def waits (want there first spent : Bool) (held : Nat) : Bool := want && !there && first && !spent && decide (held < most)

theorem never_for_long (want there first spent : Bool) (held : Nat) (h : most ≤ held) : waits want there first spent held = false := by
  simp [waits]; intros; omega

/-- Once sound goes through it's never held back again until the next jump: what's missing then is the video's own. -/
theorem only_after_a_jump (want there spent : Bool) (held : Nat) : waits want there false spent held = false := by
  simp [waits]

/-- A copy that is gone costs one wait, not one at each jump. -/
theorem once_for_nothing (want there first : Bool) (held : Nat) : waits want there first true held = false := by
  simp [waits]

theorem the_videos_own_never_waits (there first spent : Bool) (held : Nat) : waits false there first spent held = false := rfl

/-! ## 4. Which moment a piece is

  Files round their times (a Matroska file to a millisecond, 48 frames), so a piece's own time is up to that much off. The phone's
  output goes by counting and only looks at the time again when it's 200 ms off. The mixer has to go by the same count, or the
  other copy would move back and forth a little at every piece. All in frames. -/

def place (tolerance : Nat) (counted told : Int) : Int := if (told - counted).natAbs ≤ tolerance then counted else told

/-- Pieces whose times are rounded follow on from each other to the frame. -/
theorem rounding_moves_nothing (tolerance : Nat) (counted off : Int) (h : off.natAbs ≤ tolerance) : place tolerance counted (counted + off) = counted := by
  unfold place
  rw [ite_eq_left]
  have : counted + off - counted = off := by omega
  rw [this]; exact h

theorem a_real_jump_is_followed (tolerance : Nat) (counted told : Int) (h : tolerance < (told - counted).natAbs) : place tolerance counted told = told := by
  unfold place; rw [ite_eq_right]; omega

/-- Where in its own file the other copy is read, when the viewer wants it `later` -/
def fileAt (film later : Int) : Int := film - later

theorem later_is_later (film later : Int) : fileAt (film + later) later = film := by unfold fileAt; omega

/-! ## 5. When it's mixed, and when the player changes tracks as before -/

/-- `plain`: the phone gets samples, not Dolby or DTS for a receiver to decode. `ownOn`: the video's own track is the one selected.
    `decodes`: the decoder beside the player has this kind of sound. -/
def mixes (hasMixer plain ownOn decodes : Bool) : Bool := hasMixer && plain && ownOn && decodes

theorem a_receivers_sound_is_left_alone (m o d : Bool) : mixes m false o d = false := by cases m <;> rfl
theorem a_tv_changes_tracks (p o d : Bool) : mixes false p o d = false := rfl

inductive Way | mixed | track deriving DecidableEq

/-- What the player has selected afterwards: `none` leaves it alone. -/
def selects (w : Way) (slot : Nat) : Option Nat := match w with | .mixed => none | .track => some slot

theorem mixing_never_touches_the_player (slot : Nat) : selects .mixed slot = none := rfl

/-- The player failed. Mixed in, the other copy isn't something the player reads, so it isn't its fault. -/
def itsFault (borrowedPlays : Bool) (w : Way) : Bool := borrowedPlays && w == .track

theorem not_when_mixed (b : Bool) : itsFault b .mixed = false := by cases b <;> rfl

/-! ## 6. Another stream only when the viewer says so

  When no copy lends its sound, the player can only go on with another stream, which starts anew. It asks first. -/

inductive Ask
  | none
  | asked (language : Nat)
  deriving DecidableEq

structure Screen where
  ask : Ask := .none
  left : Bool := false        -- the player closed to go on with another stream

inductive Tap
  | onlyElsewhere (language : Nat)   -- the look for a language came to nothing but another stream
  | yes
  | no
  | pick (language : Nat)            -- in the menu
  | own
  deriving DecidableEq

def tap (allowed : Bool) (s : Screen) : Tap → Screen
  | .onlyElsewhere l => { s with ask := .asked l }
  | .yes => match s.ask with | .asked _ => if allowed then { ask := .none, left := true } else { s with ask := .none } | .none => s
  | .no => { s with ask := .none }
  | .pick l => if s.ask = .asked l && allowed then { ask := .none, left := true } else { s with ask := .none }
  | .own => { s with ask := .none }

/-- The player closes for a yes, or for the same language picked again while the question is there. Nothing else closes it. -/
theorem leaves_only_when_told (allowed : Bool) (s : Screen) (t : Tap) (h : s.left = false) (h' : (tap allowed s t).left = true) :
    allowed = true ∧ ∃ l, s.ask = .asked l ∧ (t = .yes ∨ t = .pick l) := by
  cases t with
  | onlyElsewhere l => simp [tap, h] at h'
  | no => simp [tap, h] at h'
  | own => simp [tap, h] at h'
  | yes =>
    cases ha : s.ask with
    | none => simp [tap, ha, h] at h'
    | asked l =>
      cases allowed with
      | false => simp [tap, ha, h] at h'
      | true => exact ⟨rfl, l, rfl, Or.inl rfl⟩
  | pick l =>
    by_cases hc : s.ask = .asked l
    · cases allowed with
      | false => simp [tap, hc, h] at h'
      | true => exact ⟨rfl, l, hc, Or.inr rfl⟩
    · simp [tap, hc, h] at h'

/-- The look by itself never closes it. -/
theorem a_look_never_leaves (allowed : Bool) (s : Screen) (l : Nat) : (tap allowed s (.onlyElsewhere l)).left = s.left := rfl

/-! ## 7. The viewer's other language, got ready before it's asked for

  Nobody asked, so it takes little and only what's free: on Wi-Fi, beside a film that has plenty loaded, once a video, and only a
  copy the list says is ready (opening another could start a download with a debrid service). -/

structure Now where
  mixer : Bool
  freeLine : Bool        -- not mobile data, nor a connection that counts its data
  lowMemory : Bool
  playing : Bool
  playedMs : Nat
  aheadMs : Nat
  done : Bool            -- it was tried for this video
  busy : Bool            -- another sound is on its way, or one plays

def playedFirst : Nat := 15000
def aheadFirst : Nat := 30000

def early (n : Now) : Bool :=
  n.mixer && n.freeLine && !n.lowMemory && n.playing && decide (playedFirst ≤ n.playedMs) && decide (aheadFirst ≤ n.aheadMs) && !n.done && !n.busy

theorem never_on_mobile_data (n : Now) (h : n.freeLine = false) : early n = false := by simp [early, h]
theorem never_before_the_film (n : Now) (h : n.aheadMs < aheadFirst) : early n = false := by
  simp [early]; intros; omega
theorem once_a_video (n : Now) (h : n.done = true) : early n = false := by simp [early, h]
theorem never_beside_another (n : Now) (h : n.busy = true) : early n = false := by simp [early, h]

/-- Which one: the first of the viewer's languages that another copy has and this video doesn't. -/
def which (wanted others : List Nat) : Option Nat := wanted.find? (others.contains ·)

theorem only_one_of_theirs (wanted others : List Nat) (l : Nat) (h : which wanted others = some l) : l ∈ wanted ∧ l ∈ others := by
  unfold which at h
  exact ⟨List.mem_of_find?_eq_some h, by simpa using List.find?_some h⟩

theorem nobody_said_nothing_loads (others : List Nat) : which [] others = none := rfl

/-- What it may read of a copy: only one that's marked as ready. -/
def mayOpenEarly (readyMark : Bool) : Bool := readyMark

/-- How long a sound that isn't heard goes on loading: a minute after the viewer left it, or while they're choosing. -/
def warm (freeLine : Bool) (sinceMs : Nat) : Bool := decide (sinceMs < if freeLine then 60000 else 10000)

theorem it_ends (freeLine : Bool) (sinceMs : Nat) (h : 60000 ≤ sinceMs) : warm freeLine sinceMs = false := by
  unfold warm; cases freeLine <;> simp <;> omega

/-- The connection can change while it loads. On one that counts its data it goes on only for a viewer who has asked by now. -/
def goesOn (freeLine asked : Bool) : Bool := freeLine || asked

theorem stops_on_mobile_data : goesOn false false = false := rfl
theorem never_taken_from_who_asked (freeLine : Bool) : goesOn freeLine true = true := by cases freeLine <;> rfl

/-! ### When the early look can't tell

  Then it goes on listening, as after a pick (`BorrowSyncSpec.lean` section 6), and loads the copy that turns out to fit. Nobody asked, so
  there is a limit to the data it takes, nothing of it is heard or said, and a pick takes over what is known by then. -/

inductive Stage | looking | listening | loading | ready | over
  deriving DecidableEq

structure Ahead where
  stage : Stage := .looking
  places : Nat := 0        -- of the copy that were compared, kept for the pick
  spent : Nat := 0         -- bytes read for it
  heard : Bool := false    -- the other sound is on
  said : Bool := false     -- the menu or a message says something of it
  deriving DecidableEq

/-- The line and the viewer, at each step. `asked`: they picked that language by now. -/
structure World where
  freeLine : Bool
  allowed : Bool
  asked : Bool

def mostEarly : Nat := 300 * 1024 * 1024

def worksOn (w : World) (spent : Nat) : Bool := w.freeLine && w.allowed && !w.asked && decide (spent < mostEarly)

theorem not_on_counted_data (w : World) (n : Nat) (h : w.freeLine = false) : worksOn w n = false := by simp [worksOn, h]
theorem not_for_another_viewer (w : World) (n : Nat) (h : w.allowed = false) : worksOn w n = false := by simp [worksOn, h]
theorem makes_way_for_the_pick (w : World) (n : Nat) (h : w.asked = true) : worksOn w n = false := by simp [worksOn, h]
theorem not_past_the_limit (w : World) (n : Nat) (h : mostEarly ≤ n) : worksOn w n = false := by simp [worksOn]; omega

/-- What one step finds: a piece of a file was read, one more place was compared, the copy fits, its sound is there, or there's nothing more to find. -/
inductive Found | bytes (n : Nat) | place | fits | loaded | nothing

def work (a : Ahead) (e : World × Found) : Ahead :=
  if a.stage = .ready ∨ a.stage = .over then a
  else if !worksOn e.1 a.spent then { a with stage := .over }
  else match e.2 with
    | .bytes n => { a with spent := a.spent + n }
    | .place => { a with stage := .listening, places := a.places + 1 }
    | .fits => { a with stage := .loading }
    | .loaded => { a with stage := if a.stage = .loading then .ready else a.stage }
    | .nothing => { a with stage := .over }

theorem work_is_silent (a : Ahead) (e : World × Found) : (work a e).heard = a.heard ∧ (work a e).said = a.said := by
  unfold work; split
  · exact ⟨rfl, rfl⟩
  · split
    · exact ⟨rfl, rfl⟩
    · split <;> exact ⟨rfl, rfl⟩

/-- Whatever it finds, nothing is heard and nothing is said before the viewer picks it. -/
theorem nobody_notices (es : List (World × Found)) : ∀ a : Ahead, a.heard = false → a.said = false →
    (es.foldl work a).heard = false ∧ (es.foldl work a).said = false := by
  induction es with
  | nil => intro a h s; exact ⟨h, s⟩
  | cons e rest ih =>
    intro a h s
    have := work_is_silent a e
    exact ih _ (this.1.trans h) (this.2.trans s)

/-- It stops within a piece of the limit: that's looked at before each one is asked for, and as it comes in. -/
theorem takes_so_much_at_most (most : Nat) (es : List (World × Found)) (hp : ∀ e ∈ es, ∀ n, e.2 = .bytes n → n ≤ most) :
    ∀ a : Ahead, a.spent ≤ mostEarly + most → (es.foldl work a).spent ≤ mostEarly + most := by
  induction es with
  | nil => intro a h; exact h
  | cons e rest ih =>
    intro a h
    refine ih (fun x hx => hp x (by simp [hx])) _ ?_
    unfold work; split
    · exact h
    · split
      · exact h
      · rename_i hw
        have hs : a.spent < mostEarly := by
          simp only [worksOn, Bool.not_eq_true', Bool.not_eq_false, Bool.and_eq_true, decide_eq_true_eq] at hw; exact hw.2
        split
        · rename_i n hn
          have := hp e (by simp) n hn
          simp only; omega
        all_goals exact h

/-- On data that's counted it takes nothing more, whatever else happens. -/
theorem counted_data_is_left_alone (a : Ahead) (w : World) (f : Found) (h : w.freeLine = false) : (work a (w, f)).spent = a.spent := by
  unfold work; split
  · rfl
  · simp [worksOn, h]

theorem places_are_kept (a : Ahead) (e : World × Found) : a.places ≤ (work a e).places := by
  unfold work; split
  · exact Nat.le_refl _
  · split
    · exact Nat.le_refl _
    · split <;> simp

/-- What a pick does with it: what's ready is heard at once, and else the listening goes on from the places there are. -/
inductive Pick | plays | listensFrom (places : Nat)
  deriving DecidableEq

def pickTakes (a : Ahead) : Pick := if a.stage = .ready then .plays else .listensFrom a.places

/-- How many places are still to be compared after the pick, of those the copy needs -/
def leftAfter (need : Nat) : Pick → Nat
  | .plays => 0
  | .listensFrom n => need - n

/-- A pick never has more to do for the early work, wherever that was. This counts places: what it waits for is the one copy that's being compared, as
  `makes_way_for_the_pick` ends the early work before the next one. -/
theorem never_slower (need : Nat) (es : List (World × Found)) : ∀ a : Ahead,
    leftAfter need (pickTakes (es.foldl work a)) ≤ leftAfter need (.listensFrom a.places) := by
  induction es with
  | nil => intro a; by_cases h : a.stage = .ready <;> simp [pickTakes, leftAfter, h]
  | cons e rest ih =>
    intro a
    have h := ih (work a e)
    have := places_are_kept a e
    simp only [leftAfter, List.foldl_cons] at h ⊢; omega

/-! What the viewer picked last, for any title, comes right after this title's own pick. It only says what's got ready. -/

def wantedOnes (title last : Option Nat) (settings : List Nat) : List Nat := title.toList ++ last.toList ++ settings

theorem this_title_goes_first (t : Nat) (last : Option Nat) (settings others : List Nat) (h : t ∈ others) :
    which (wantedOnes (some t) last settings) others = some t := by
  simp [which, wantedOnes, h]

theorem then_the_last_pick (l : Nat) (settings others : List Nat) (h : l ∈ others) : which (wantedOnes none (some l) settings) others = some l := by
  simp [which, wantedOnes, h]

theorem nothing_picked_changes_nothing (settings : List Nat) : wantedOnes none none settings = settings := rfl

/-! ## 8. A hole in the other copy

  What's decoded is one stretch without a gap, `start` to `stop`; the mixer is at `need`. A short hole is silence with soft edges, so
  the language doesn't change for a piece or two that got lost: the video's own would be heard for longer than the hole. In a longer
  one the video's own is heard, so what comes after it begins a new stretch, and only once the mixer is through with the last. -/

/-- A tenth of a second (`BorrowMixRules.HOLE_MS`), in frames -/
def holeFrames (rate : Nat) : Nat := rate / 10

def silent (rate hole : Nat) : Bool := decide (hole ≤ holeFrames rate)

/-- One lost piece never changes the language: 1024 frames of AAC, 1536 of AC-3, and as many as two in a row of either. -/
theorem lost_pieces_are_silence (rate hole : Nat) (hr : 32000 ≤ rate) (h : hole ≤ 2 * 1536) : silent rate hole = true := by
  unfold silent holeFrames; exact decide_eq_true (by omega)

theorem silence_is_short (rate hole : Nat) (h : silent rate hole = true) : 10 * hole ≤ rate := by
  unfold silent holeFrames at h; have := of_decide_eq_true h; omega

/-- A long one is the video's own, never a long silence. -/
theorem a_long_hole_is_the_videos_own (rate hole : Nat) (h : rate < 10 * hole) : silent rate hole = false := by
  unfold silent holeFrames; exact decide_eq_false (by omega)

def beginsAnew (stop need : Nat) : Bool := decide (stop ≤ need)

/-- Nothing that was still to be heard is thrown away, however close two holes are. -/
theorem nothing_lost (stop need frame : Nat) (h : beginsAnew stop need = true) (hf : frame < stop) : frame < need := by
  simp [beginsAnew] at h; omega

/-- A known hole, `a` to `b`, reaches into the frames from `at` up to `to` -/
def lacks (a b start stop : Nat) : Bool := decide (a < stop) && decide (start < b)

/-- After a jump nobody waits for a piece with a hole in it or within a fade after it (it counts as `spent`): there can't ever be enough. -/
theorem waiting_would_be_for_nothing (want : Bool) (a b start frames full there : Nat) (hl : lacks a b start (start + frames + full) = true)
    (ht : there ≤ a - start) (hp : 0 < frames + full) : goal want there frames full = false := by
  simp [lacks] at hl; simp [goal]; intros; omega

/-! ### Sound that slipped

  Pieces are placed by counting. A piece that is missing in the file moves all that follow, by less than what a real gap is told from
  (`far`), and then their times stay off by as much. Times that are only rounded or uneven come back within a few pieces. -/

/-- How many pieces in a row are off by more than `slip` -/
def row (slip off before : Nat) : Nat := if slip < off then before + 1 else 0

def torn (far few off inRow : Nat) : Bool := decide (far < off) || decide (few ≤ inRow)

def rows (slip : Nat) (offs : List Nat) : Nat := offs.foldl (fun n off => row slip off n) 0

theorem rounded_times_never_tear (slip far few : Nat) (offs : List Nat) (off : Nat) (hs : slip ≤ far) (hf : 0 < few)
    (h : off ≤ slip) : torn far few off (rows slip (offs ++ [off])) = false := by
  have : rows slip (offs ++ [off]) = 0 := by
    unfold rows; rw [List.foldl_append]; simp [row]; omega
  rw [this]; simp [torn]; omega

theorem a_slip_that_stays_is_found (slip far off : Nat) (h : slip < off) : ∀ few, torn far few off (rows slip (List.replicate few off)) = true := by
  have go : ∀ n b, (List.replicate n off).foldl (fun n off => row slip off n) b = b + n := by
    intro n
    induction n with
    | zero => intro b; rfl
    | succ n ih => intro b; simp only [List.replicate_succ, List.foldl_cons]; rw [ih]; unfold row; simp [h]; omega
  intro few
  unfold rows; rw [go]; simp [torn]

/-- Until that's known the pieces are held back: the decoder is two seconds ahead, so there's time. If the slip stays, the first
    of them goes to its own time and the rest follow by counting, so each is where its time says. If not, they follow on as counted. -/
def placed (counted off : Int) (stays : Bool) (len k : Nat) : Int := (if stays then counted + off else counted) + len * k

theorem none_goes_in_the_wrong_place (counted off : Int) (len k : Nat) :
    placed counted off true len k = (counted + len * k) + off := by
  unfold placed; simp; omega

/-! ## 9. One reader

  The decoder beside the player and the player itself read the borrowed track by the same place in it. With both at once each would
  miss what the other took. -/

structure Reads where
  beside : Bool
  player : Bool
  deriving DecidableEq

def reads : Way → Reads
  | .mixed => { beside := true, player := false }
  | .track => { beside := false, player := true }

theorem never_both (w : Way) : ((reads w).beside && (reads w).player) = false := by cases w <;> rfl

/-- What's read can't be mixed any more. Turning to the borrowed track is a choice of its own, so it is asked once more whether this
    viewer may have it (18+, another viewer); if not, the video's own goes on and nobody reads the other. -/
def unmix (allowed : Bool) : Reads := if allowed then reads .track else { beside := false, player := false }

theorem never_turned_to_unasked : (unmix false).player = false := rfl
theorem the_decoder_always_stops (allowed : Bool) : (unmix allowed).beside = false := by cases allowed <;> rfl

/-- Stopping is a flag. The decoder looks at it and takes its next piece as one step, so once it's set nothing more is taken. -/
def takes (closed : Bool) (at_ : Nat) : Nat := if closed then at_ else at_ + 1

theorem nothing_after_it_stopped (at_ : Nat) : ∀ n, Nat.repeat (takes true) n at_ = at_ := by
  intro n
  induction n with
  | zero => rfl
  | succ n ih => simp only [Nat.repeat]; rw [ih]; rfl

/-! ## 10. What counts as heard

  The next episode goes on in the language that's heard. `loud`: whose sound went out alone in the last piece. -/

def heard (on : Bool) (wanted loud : Option Nat) : Bool := on && loud.isSome && loud == wanted

/-- Another language was picked and nothing of it came yet: it isn't the last one's sound that makes it heard. -/
theorem not_by_the_last_one (on : Bool) (a b : Nat) (h : a ≠ b) : heard on (some b) (some a) = false := by
  simp [heard, h]

/-! ## 11. When it runs out

  The connection stalls, and what was decoded is used up: the video's own comes in. It mustn't come and go with every bit that
  arrives, so the other copy is only heard again once enough of it is loaded. Until it has run out nothing waits: what arrives in time is
  decoded at once and nobody notices the stall. Milliseconds. `falls`: how often that happened within the last minute. -/

def backMs (falls : Nat) : Nat := if falls ≤ 1 then 8000 else 12000

/-- `known`: it's no shortage. The copy has a hole there, or it's at its end. -/
structure Piece where
  there : Bool
  known : Bool
  ahead : Nat

structure Hearing where
  up : Bool := false       -- the other copy is heard
  out : Bool := false      -- it ran out, and the video's own is heard until enough is loaded
  falls : Nat := 0
  deriving DecidableEq

def hear (s : Hearing) (p : Piece) : Hearing :=
  if s.up && !p.there && !p.known then { up := false, out := true, falls := s.falls + 1 }
  else if s.out && !(p.there && decide (backMs s.falls ≤ p.ahead)) then { s with up := false }
  else { s with up := p.there, out := false }

theorem back_is_seconds (falls : Nat) : 8000 ≤ backMs falls := by unfold backMs; split <;> omega

/-- The loader stops at 15 seconds at the earliest (`BorrowRules.FRONT_MS`), so there can be enough. Where a film with little loaded holds it
    back sooner (a file read whole), the video's own goes on until the film has more, or `givenUp` ends it. -/
theorem back_can_be_reached (falls : Nat) : backMs falls < 15000 := by unfold backMs; split <;> omega

/-- It ran out: the video's own from this piece on. -/
theorem runs_out (s : Hearing) (p : Piece) (hu : s.up = true) (ht : p.there = false) (hk : p.known = false) :
    (hear s p).up = false ∧ (hear s p).out = true ∧ (hear s p).falls = s.falls + 1 := by
  simp [hear, hu, ht, hk]

/-- However it trickles in, the language doesn't change while there isn't enough: no going back and forth. -/
theorem stays_while_little (l : List Piece) : ∀ s : Hearing, s.up = false → s.out = true → (∀ p ∈ l, p.ahead < backMs s.falls) →
    l.foldl hear s = s := by
  induction l with
  | nil => intros; rfl
  | cons p rest ih =>
    intro s hu ho hl
    have hp := hl p (by simp)
    have h1 : hear s p = s := by
      have : ¬ backMs s.falls ≤ p.ahead := by omega
      cases s; simp_all [hear]
    rw [List.foldl_cons, h1]
    exact ih s hu ho (fun q hq => hl q (by simp [hq]))

/-- With enough there it's back at the next piece: nobody is left in the wrong language. -/
theorem comes_back (s : Hearing) (p : Piece) (hu : s.up = false) (ht : p.there = true) (ha : backMs s.falls ≤ p.ahead) :
    (hear s p).up = true ∧ (hear s p).out = false := by
  simp [hear, hu, ht, ha]

/-- It never comes back with less than eight seconds, so even a line that brings nothing more gives eight seconds until the next time:
    `passed` of them are played, and something is still there. -/
theorem not_again_for_seconds (s : Hearing) (p : Piece) (passed : Nat) (ho : s.out = true) (hu : s.up = false)
    (h : (hear s p).up = true) (hp : passed < 8000) : 0 < p.ahead - passed := by
  have hb := back_is_seconds s.falls
  by_cases ha : backMs s.falls ≤ p.ahead
  · omega
  · simp [hear, hu, ho, ha] at h

/-- A hole in the copy or its end is no shortage: what follows is heard as soon as it's there. -/
theorem a_hole_makes_nobody_wait (s : Hearing) (p q : Piece) (hs : s.out = false) (hk : p.known = true) (ht : p.there = false)
    (hq : q.there = true) : (hear (hear s p) q).up = true := by
  simp [hear, hs, hk, ht, hq]

/-- What the decoder gets of a track that ran dry (`BorrowTrack.take`). While there's still sound decoded (`going`), whatever arrives;
    to begin with two seconds have to be there. -/
def gets (going enough some_ : Bool) : Bool := some_ && (going || enough)

theorem a_stall_nobody_hears (enough : Bool) : gets true enough true = true := by simp [gets]
theorem begins_with_enough : gets false false true = false := rfl

end BorrowMix
