/- Audio from another copy of the same episode or film (phone player: BorrowRules.kt, BorrowedAudio.kt; page:
   vera/playback/borrow-audio.js). The viewer picks a language the video doesn't have. Another copy that does is looked
   at: when its length matches, only its sound is read and played with the picture that's on; otherwise the player
   switches to a copy with that language, as Quality does. The sound is read out of a file that mixes it with the
   picture, in many small pieces, and some hosts lock an address out that asks too often: how often it may ask is
   bounded here. Losing the borrowed sound always goes back to the video's own and never ends the video. -/
namespace BorrowAudio

/-! ## 1. Which copies may lend their sound -/

inductive Verdict | allow | deny | unavailable deriving DecidableEq

structure Copy where
  verdict : Verdict       -- the 18+ check (AdultSafetySpec), asked when the viewer picks
  names : Bool            -- it says it has the language
  web : Bool              -- a plain link to one file (no torrent, no HLS)
  ready : Bool            -- not one a debrid service would first have to download
  rightTitle : Bool       -- it names this title and episode
  cam : Bool              -- filmed in a cinema
  deriving DecidableEq

def lends (c : Copy) : Bool :=
  decide (c.verdict = .allow) && c.names && c.web && c.ready && c.rightTitle && !c.cam

theorem lends_allowed (c : Copy) (h : lends c = true) : c.verdict = .allow := by
  simp [lends] at h; exact h.1.1.1.1.1

theorem never_starts_a_download (c : Copy) (h : c.ready = false) : lends c = false := by simp [lends, h]

/-- Each hop of a range request has to pass both the destination and the response filename check.
    Once blocked, a copy joins the exclusions for a whole-video switch as well as losing its sound. -/
def permitted (hops : List (Bool × Bool)) : Bool := hops.all fun h => h.1 && h.2

def mayUse (eligible : Bool) (hops : List (Bool × Bool)) : Bool := eligible && permitted hops

theorem blocked_hop_excluded (eligible : Bool) (before after : List (Bool × Bool)) (path file : Bool)
    (blocked : path = false ∨ file = false) :
    mayUse eligible (before ++ (path, file) :: after) = false := by
  rcases blocked with h | h <;> simp [mayUse, permitted, h]

theorem blocked_title_not_restored (hops : List (Bool × Bool)) : mayUse false hops = false := rfl

/-- A Viewer may turn 18+ off while a borrowed track is being loaded. -/
def stillAllowed (marked enabled : Bool) := !marked || enabled
theorem revoked_while_loading : stillAllowed true false = false := rfl

/-! ## 2. What opening one found -/

/-- Milliseconds. 23 of 23 web releases whose lengths were this close lined up as they are; of those further apart, half
    didn't (measured 2026-12-27). -/
def closeMs : Nat := 500

def sameLength (video copy : Nat) : Bool :=
  decide (0 < video) && decide (0 < copy) && decide (video ≤ copy + closeMs) && decide (copy ≤ video + closeMs)

theorem sameLength_symm (a b : Nat) : sameLength a b = sameLength b a := by
  unfold sameLength
  cases decide (0 < a) <;> cases decide (0 < b) <;> cases decide (a ≤ b + closeMs) <;> cases decide (b ≤ a + closeMs) <;> rfl

/-- An addon's two-minute "still downloading" video is no copy of an episode. -/
theorem placeholder_never_fits (video : Nat) (h : 130000 ≤ video) : sameLength video 120000 = false := by
  have : ¬ video ≤ 120000 + closeMs := by unfold closeMs; omega
  simp [sameLength, this]

theorem unknown_length_never_fits (n : Nat) : sameLength 0 n = false ∧ sameLength n 0 = false := by
  simp [sameLength]

structure Found where
  opened : Bool           -- its link answered and its tracks could be read
  spoken : Bool           -- a track in the language, of a kind this phone plays, that isn't a commentary
  length : Nat
  pieces : Bool           -- its host sends many small pieces for one request
  deriving DecidableEq

def fits (video : Nat) (f : Found) : Bool := f.opened && f.spoken && sameLength video f.length && f.pieces

inductive Answer
  | borrow (at_ : Nat)    -- the sound of the copy at this place in the list
  | switch                -- play a copy with the language instead
  | stay                  -- nothing found: the video goes on as it was
  deriving DecidableEq

def firstFit (video : Nat) : List Found → Option Nat
  | [] => none
  | f :: rest => if fits video f then some 0 else (firstFit video rest).map (· + 1)

def answer (video : Nat) (found : List Found) (canSwitch : Bool) : Answer :=
  match firstFit video found with
  | some i => .borrow i
  | none => if canSwitch then .switch else .stay

theorem firstFit_fits (video : Nat) : ∀ (l : List Found) (i : Nat), firstFit video l = some i →
    ∃ f, l[i]? = some f ∧ fits video f = true
  | [], i, h => by simp [firstFit] at h
  | f :: rest, i, h => by
    unfold firstFit at h
    split at h
    · rename_i hf; cases h; exact ⟨f, by simp, hf⟩
    · cases hr : firstFit video rest with
      | none => simp [hr] at h
      | some j =>
        simp [hr] at h; subst h
        obtain ⟨g, hg, hfit⟩ := firstFit_fits video rest j hr
        exact ⟨g, by simpa using hg, hfit⟩

/-- Sound is only borrowed from a copy as long as the video. -/
theorem borrowed_lines_up (video : Nat) (l : List Found) (s : Bool) (i : Nat) (h : answer video l s = .borrow i) :
    ∃ f, l[i]? = some f ∧ sameLength video f.length = true ∧ f.spoken = true := by
  unfold answer at h
  split at h
  · rename_i j hj
    cases h
    obtain ⟨f, hf, hfit⟩ := firstFit_fits video l _ hj
    simp [fits] at hfit
    exact ⟨f, hf, hfit.1.2, hfit.1.1.2⟩
  · split at h <;> cases h

theorem firstFit_none (video : Nat) : ∀ l : List Found, firstFit video l = none → ∀ f ∈ l, fits video f = false
  | [], _, f, hf => by simp at hf
  | g :: rest, h, f, hf => by
    unfold firstFit at h
    split at h
    · cases h
    · rename_i hg
      have hr : firstFit video rest = none := by simpa using h
      cases List.mem_cons.mp hf with
      | inl e => subst e; simpa using hg
      | inr m => exact firstFit_none video rest hr f m

/-- The picture is only given up when no copy could lend its sound. -/
theorem switch_is_last (video : Nat) (l : List Found) (s : Bool) (h : answer video l s = .switch) :
    ∀ f ∈ l, fits video f = false := by
  unfold answer at h
  split at h
  · cases h
  · rename_i hn; exact firstFit_none video l hn

/-- A copy to play instead, with what opening it found (`none`: it wasn't opened). [lacks]: its tracks were read, and none of
    them is in the language in a kind this phone plays, whatever its name says. -/
structure Instead where
  opened : Bool
  lacks : Bool
  deriving DecidableEq

def maySwitch (c : Instead) : Bool := !(c.opened && c.lacks)

def switchTo (l : List Instead) : Option Instead := l.find? maySwitch

/-- The player never goes on with a file that was just seen not to have the language. -/
theorem never_switches_to_one_without_it (l : List Instead) (c : Instead) (h : switchTo l = some c) :
    (c.opened && c.lacks) = false := by
  have := List.find?_some h
  unfold maySwitch at this
  cases hx : (c.opened && c.lacks) <;> simp_all

/-- And gives up only when that's true of all of them. -/
theorem stays_only_without_any (l : List Instead) (h : switchTo l = none) : ∀ c ∈ l, c.opened = true ∧ c.lacks = true := by
  intro c hc
  have := List.find?_eq_none.mp h c hc
  simpa [maySwitch] using this

/-! ## 3. How often a host is asked

  A bucket of `most` requests that fills by one a second. Times in milliseconds, the bucket in thousandths of a request. -/

def most : Nat := 150
def full : Nat := most * 1000
def one : Nat := 1000

inductive Tick | wait (ms : Nat) | ask deriving DecidableEq

/-- Asking with less than a whole request in the bucket doesn't happen: the reader waits. -/
def tick (left : Nat) : Tick → Nat × Nat    -- what's left, requests sent
  | .wait ms => (min full (left + ms), 0)
  | .ask => if one ≤ left then (left - one, 1) else (left, 0)

def run (left : Nat) : List Tick → Nat × Nat
  | [] => (left, 0)
  | t :: rest => let a := tick left t; let b := run a.1 rest; (b.1, a.2 + b.2)

def lasted : List Tick → Nat
  | [] => 0
  | .wait ms :: rest => ms + lasted rest
  | .ask :: rest => lasted rest

theorem run_bound : ∀ (l : List Tick) (left : Nat), (run left l).1 + one * (run left l).2 ≤ left + lasted l
  | [], left => by simp [run, lasted]
  | .wait ms :: rest, left => by
    have h := run_bound rest (min full (left + ms))
    simp only [run, tick, lasted, one, Nat.zero_add] at *
    omega
  | .ask :: rest, left => by
    simp only [run, tick, lasted]
    split
    · have h := run_bound rest (left - one)
      simp only [one] at *; omega
    · have h := run_bound rest left
      simp only [one] at *; omega

theorem run_full : ∀ (l : List Tick) (left : Nat), left ≤ full → (run left l).1 ≤ full
  | [], _, h => by simpa [run] using h
  | .wait ms :: rest, left, _ => by
    have h : min full (left + ms) ≤ full := Nat.min_le_left _ _
    simpa only [run, tick] using run_full rest (min full (left + ms)) h
  | .ask :: rest, left, h => by
    simp only [run, tick]
    split
    · exact run_full rest (left - one) (Nat.le_trans (Nat.sub_le _ _) h)
    · exact run_full rest left h

theorem from_any_bucket (left : Nat) (minute : List Tick) (hl : left ≤ full) (h : lasted minute ≤ 60000) :
    (run left minute).2 ≤ 210 := by
  have h2 := run_bound minute left
  generalize run left minute = r at *
  unfold full most at hl
  unfold one at h2
  omega

/-- In any minute, whatever was asked before it, at most 210 requests go to one host. TorBox locks an address out at about
    300. -/
theorem under_the_limit (first : Nat) (before minute : List Tick) (hf : first ≤ full) (h : lasted minute ≤ 60000) :
    (run (run first before).1 minute).2 ≤ 210 :=
  from_any_bucket _ minute (run_full before first hf) h

/-! ## 4. What is read next

  An MKV has no index of its sound, so a reader steps from block to block; to make that worth a request, many places in the
  file are read side by side. Whenever little sound is ahead of the picture, the next stretch is read whole instead. -/

def frontMs : Nat := 15000
def sideBySide : Nat := 100
/-- Kept back for the next stretch when it's needed at once. -/
def reserve : Nat := 20 * one

inductive Read | whole | round (places : Nat) | widen | rest deriving DecidableEq

/-- `ahead`: sound without a gap from where the video is. `open_`: places begun and not finished. `low`: how little ahead
    starts a new lot. -/
def next (ahead low left open_ : Nat) (more : Bool) : Read :=
  if ahead < frontMs then (if open_ = 0 ∧ !more then .rest else if open_ = 0 then .widen else .whole) else
  if open_ > 0 then (if left < reserve then .rest else .round (min open_ sideBySide)) else
  if more ∧ ahead < low then .widen else .rest

theorem urgent_reads_whole (ahead low left open_ : Nat) (more : Bool) (h : ahead < frontMs) (ho : 0 < open_) :
    next ahead low left open_ more = .whole := by
  have : open_ ≠ 0 := by omega
  simp [next, h, this]

theorem round_is_small (ahead low left open_ n : Nat) (more : Bool) (h : next ahead low left open_ more = .round n) :
    0 < n ∧ n ≤ 100 ∧ reserve ≤ left := by
  unfold next at h
  split at h
  · split at h
    · cases h
    · split at h <;> cases h
  · split at h
    · split at h
      · cases h
      · cases h; simp only [sideBySide]; refine ⟨?_, ?_, ?_⟩ <;> omega
    · split at h <;> cases h

/-- With sound still to come and little of it ahead, it never rests. -/
theorem never_idle_when_short (ahead low left open_ : Nat) (more : Bool) (h : ahead < frontMs) (hm : 0 < open_ ∨ more = true) :
    next ahead low left open_ more ≠ .rest := by
  unfold next
  rw [ite_eq_left h]
  split
  · rename_i hc
    cases hm with
    | inl a => omega
    | inr a => simp [a] at hc
  · split <;> simp

/-! ## 5. The player -/

inductive Sound
  | own                       -- the video's own
  | getting (turn : Nat)      -- the video's own plays on while another copy is looked at
  | borrowed (turn : Nat)
  deriving DecidableEq

structure Player where
  sound : Sound := .own
  turn : Nat := 0
  playing : Bool := true      -- the player is open
  moved : Bool := false       -- it closed to go on with another copy
  deriving DecidableEq

inductive Event
  | pick                      -- a language from another copy
  | pickOwn                   -- one of the video's own tracks
  | found (turn : Nat) (a : Answer)
  | lost (turn : Nat)         -- the other copy's link failed, or its sound didn't keep up
  deriving DecidableEq

def step (p : Player) : Event → Player
  | .pick => { p with sound := match p.sound with | .borrowed t => .borrowed t | _ => .getting (p.turn + 1), turn := p.turn + 1 }
  | .pickOwn => { p with sound := .own, turn := p.turn + 1 }
  | .found t a =>
    if t ≠ p.turn ∨ !p.playing then p else
    match a with
    | .borrow _ => { p with sound := .borrowed t }
    | .switch => { p with playing := false, moved := true }
    | .stay => { p with sound := match p.sound with | .getting _ => .own | s => s }
  | .lost t => match p.sound with
    | .borrowed u => if t = u then { p with sound := .own } else p
    | _ => p

/-- An answer that comes after the viewer chose something else changes nothing. -/
theorem late_answer_ignored (p : Player) (t : Nat) (a : Answer) (h : t ≠ p.turn) : step p (.found t a) = p := by
  simp [step, h]

/-- Losing the borrowed sound never closes the player, and leaves the video's own sound on. -/
theorem lost_goes_on (p : Player) (t : Nat) (h : p.playing = true) :
    (step p (.lost t)).playing = true ∧ (p.sound = .borrowed t → (step p (.lost t)).sound = .own) := by
  constructor
  · simp only [step]; split
    · split <;> simp [h]
    · exact h
  · intro hs; simp [step, hs]

/-- The player only closes for the answer to the viewer's own last pick. -/
theorem closes_only_to_switch (p : Player) (e : Event) (h : p.playing = true) (hc : (step p e).playing = false) :
    e = .found p.turn .switch := by
  cases e with
  | pick => simp [step, h] at hc
  | pickOwn => simp [step, h] at hc
  | found t a =>
    by_cases ht : t = p.turn
    · subst ht
      cases a <;> simp [step, h] at hc ⊢
    · simp [step, ht, h] at hc
  | lost t => have := (lost_goes_on p t h).1; simp [this] at hc

/-- The video's own track is always one tap away. -/
theorem own_always_works (p : Player) : (step p .pickOwn).sound = .own ∧ ∀ a, step (step p .pickOwn) (.found p.turn a) = step p .pickOwn := by
  refine ⟨rfl, fun a => late_answer_ignored _ _ _ ?_⟩
  simp [step]

/-! ## 6. The next episode

  A borrowed language is remembered for the series. The next episode borrows it again on its own, but never switches the
  video on its own. -/

def byItself (a : Answer) : Answer := match a with | .switch => .stay | a => a

theorem never_switches_by_itself (a : Answer) : byItself a ≠ .switch := by cases a <;> simp [byItself]

/-! What the series remembers for the next pick (`rememberQuickPlay` in `vera/picker/route-health.js`) is the language that was
  heard at the end. The player tells one only when another copy's sound plays then, on this player; else the page goes by
  the file's name, as it does without borrowing. -/

/-- It takes the current borrowed slot actually selected by the player, with sound that advanced on it. -/
def heard (p : Player) (lang active selected : Option Nat) (played elsewhere : Bool) : Option Nat :=
  match p.sound, active with
  | .borrowed _, some slot => if selected == some slot && played && !elsewhere then lang else none
  | _, _ => none

def keptLanguages (told : Option Nat) (file : List Nat) : List Nat := match told with | some l => [l] | none => file

theorem selected_and_played (p : Player) (lang slot selected : Option Nat) (played : Bool) (l : Nat)
    (h : heard p lang slot selected played false = some l) :
    ∃ n, slot = some n ∧ selected = some n ∧ played = true ∧ lang = some l := by
  cases hs : p.sound <;> cases slot <;> simp_all [heard]
theorem switching_isnt_heard (p : Player) (lang : Option Nat) (turn oldSlot newSlot : Nat)
    (h : p.sound = .borrowed turn) (different : oldSlot ≠ newSlot) :
    heard p lang (some newSlot) (some oldSlot) true false = none := by
  simp [heard, h, different]

theorem lost_isnt_kept (p : Player) (lang slot selected : Option Nat) (t : Nat) (played : Bool) (file : List Nat)
    (h : p.sound = .borrowed t) :
    keptLanguages (heard (step p (.lost t)) lang slot selected played false) file = file ∧
    keptLanguages (heard (step p .pickOwn) lang slot selected played false) file = file := by
  cases slot <;> simp [heard, step, h, keptLanguages]

/-- The languages the series' choice has after a close. A stream the viewer picked brings its own; one that started by itself
    (Play Next, a resume) changes only what the player told, and nothing when it told nothing. -/
def choiceAfter (picked : Bool) (told : Option Nat) (file old : List Nat) : List Nat :=
  if picked then keptLanguages told file else keptLanguages told old

theorem heard_is_kept_however_it_started (picked : Bool) (l : Nat) (file old : List Nat) :
    choiceAfter picked (some l) file old = [l] := by
  cases picked <;> rfl
theorem automatic_start_alone_changes_nothing (file old : List Nat) : choiceAfter false none file old = old := rfl

/-- With a known heard language, a prepared pick must explicitly match it or have been picked with it. -/
def reuseNext (heard picked : Option Nat) (fits : Bool) : Bool :=
  heard.isNone || heard == picked || fits

theorem keep_matching_next (l : Nat) (picked : Option Nat) : reuseNext (some l) picked true = true := by
  simp [reuseNext]

theorem redo_mismatched_next (l : Nat) (picked : Option Nat) (h : picked ≠ some l) :
    reuseNext (some l) picked false = false := by
  simp [reuseNext, Ne.symm h]

/-! ## 7. How much is there before it plays

  Milliseconds of sound. The track serves the player once it has `startMs` ahead of it (`BorrowTrack.START_US`), and the
  player only turns to it with `readyMs` there (`BorrowedAudio.READY_US`). Until then the video plays on with its own. -/

def startMs : Nat := 2000
def readyMs : Nat := 3500

def serves (place loaded : Nat) : Bool := decide (startMs ≤ loaded - place)

/-- The video may go on for a second and a half before the player takes the sound, and that still starts without a wait. -/
theorem ready_starts_at_once (place loaded moved : Nat) (h : readyMs ≤ loaded - place) (hm : moved ≤ 1500) :
    serves (place + moved) loaded = true := by
  simp only [serves, decide_eq_true_eq]
  unfold readyMs at h
  unfold startMs
  omega

/-! ## 8. Matching subtitles from the borrowed copy

  When the borrowed copy also carries a full text subtitle track in the borrowed language, it is read alongside the borrowed
  audio and offered through a standby text slot while that borrowed audio plays. Bitmap subtitles, signs-only tracks, and
  other languages are skipped, and the borrowed subtitle disappears as soon as playback returns to the video's own sound or
  the borrowed audio is lost. -/

structure BorrowSubCandidate where
  text : Bool       -- supported text format (SRT, ASS, VTT, TX3G, MP4VTT, TTML), never bitmap
  sameLang : Bool   -- in the borrowed audio language
  full : Bool       -- not signs-only, forced, or commentary
  caption : Bool    -- explicit dub / CC / SDH
  regionRank : Nat  -- 0 = exact region match, 1 = unspecified, 2 = other region
  deriving DecidableEq

def borrowsSub (c : BorrowSubCandidate) : Bool := c.text && c.sameLang && c.full

def borrowSubRank (c : BorrowSubCandidate) : Nat :=
  (if c.caption then 0 else 4) + min c.regionRank 2

/-- Only full text subtitles in the borrowed language may be borrowed. -/
theorem borrowed_sub_requires_text_full_same_lang (c : BorrowSubCandidate) (h : borrowsSub c = true) :
    c.text = true ∧ c.sameLang = true ∧ c.full = true := by
  simp [borrowsSub] at h
  exact ⟨h.1.1, h.1.2, h.2⟩

/-- Among eligible borrowed subtitle tracks, an explicit caption/SDH track beats a plain one regardless of region. -/
theorem borrowed_sub_caption_first (a b : BorrowSubCandidate) (ha : a.caption = true) (hb : b.caption = false) :
    borrowSubRank a < borrowSubRank b := by
  simp [borrowSubRank, ha, hb]
  omega

/-- A borrowed subtitle slot is offered only while its borrowed audio is active and selected. -/
def subActive (p : Player) (audioSlot selectedAudio : Option Nat) (hasSub : Bool) : Bool :=
  match p.sound, audioSlot with
  | .borrowed _, some slot => selectedAudio == some slot && hasSub
  | _, _ => false

/-- Returning to the video's own audio or losing the borrowed sound deactivates the borrowed subtitle at once. -/
theorem borrowed_sub_gone_when_own_or_lost (p : Player) (slot selected : Option Nat) (t : Nat) (hasSub : Bool)
    (h : p.sound = .borrowed t) :
    subActive (step p .pickOwn) slot selected hasSub = false ∧
    subActive (step p (.lost t)) slot selected hasSub = false := by
  cases slot <;> simp [subActive, step, h]

end BorrowAudio
