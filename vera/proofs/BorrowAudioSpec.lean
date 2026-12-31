/- Audio from another copy of the same episode or film (phone player: BorrowRules.kt, BorrowedAudio.kt; page:
   vera/playback/borrow-audio.js). The viewer picks a language the video doesn't have. Another copy that does is looked
   at: when its length matches, only its sound is read and played with the picture that's on (how: BorrowMixSpec.lean);
   otherwise the viewer is asked, and only then the player switches to a copy with that language, as Quality does. The sound is read out of a file that mixes it with the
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

/-- On the phone a copy of another length may lend its sound too, since what plays was compared with the video first
    (`BorrowSyncSpec.lean` section 5). Further off than this it's no longer worth a look: it's cut anew, or it isn't the film. -/
def nearMs : Nat := 120000

def nearLength (video copy : Nat) : Bool :=
  decide (0 < video) && decide (0 < copy) && decide (video ≤ copy + nearMs) && decide (copy ≤ video + nearMs)

/-- [compares]: this device can compare them -/
def lengthFits (compares : Bool) (video copy : Nat) : Bool := if compares then nearLength video copy else sameLength video copy

theorem nothing_new_without_comparing (a b : Nat) : lengthFits false a b = sameLength a b := rfl

theorem same_is_near (a b : Nat) (h : sameLength a b = true) : nearLength a b = true := by
  simp only [sameLength, nearLength, Bool.and_eq_true, decide_eq_true_eq] at *
  unfold closeMs at h
  unfold nearMs
  omega

theorem placeholder_never_looked_at (video : Nat) (h : 240001 ≤ video) (c : Bool) : lengthFits c video 120000 = false := by
  have h1 : ¬ video ≤ 120000 + closeMs := by unfold closeMs; omega
  have h2 : ¬ video ≤ 120000 + nearMs := by unfold nearMs; omega
  cases c <;> simp [lengthFits, sameLength, nearLength, h1, h2]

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
  | ask                   -- it can't be told whether its sound fits the video (`BorrowSyncSpec.lean`, `outcome`)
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

/-- The film isn't given up for a copy that was just seen to be gone either: its server can't be reached, or says the file isn't
    there. With only such copies the film goes on in its own sound, and the menu says it couldn't be had. -/
def switchToLive (l : List (Instead × Bool)) : Option (Instead × Bool) := l.find? fun c => maySwitch c.1 && !c.2

theorem never_switches_to_one_thats_gone (l : List (Instead × Bool)) (c : Instead × Bool) (h : switchToLive l = some c) :
    c.2 = false ∧ maySwitch c.1 = true := by
  have := List.find?_some h
  simp at this
  exact ⟨this.2, this.1⟩

theorem stays_when_all_are_gone (video : Nat) (found : List Found) (l : List (Instead × Bool))
    (none_lends : firstFit video found = none) (h : ∀ c ∈ l, c.2 = true) :
    answer video found (switchToLive l).isSome = .stay := by
  have : switchToLive l = none := by
    simp only [switchToLive, List.find?_eq_none]
    intro c hc
    simp [h c hc]
  simp [answer, none_lends, this]

/-- Before it says that it couldn't be had, it tries once more: a service that has just refused, or couldn't be reached, often
    answers a moment later. [wire]: a copy failed by its connection, not by what's in it. [offered]: the page named any at all
    (the menu had the language, so none is a page that wasn't ready). [link]: there's a copy to play instead. A sound that comes
    by itself never changes the video, so for that one a link counts for nothing. -/
def triesAgain (round : Nat) (found byItself link offered wire : Bool) : Bool :=
  round == 0 && !found && (byItself || !link) && (wire || !offered)

theorem tries_twice_at_most (round : Nat) (f b l o w : Bool) (h : 0 < round) : triesAgain round f b l o w = false := by
  cases round with
  | zero => omega
  | succ n => simp [triesAgain]

/-- Copies that were read and don't fit aren't read again. -/
theorem not_again_for_whats_in_them (round : Nat) (f b l : Bool) : triesAgain round f b l true false = false := by
  simp [triesAgain]

/-- With sound there, or a copy the viewer's own pick can go on with, nobody waits for a second round. -/
theorem no_wait_with_an_answer (round : Nat) (b l o w : Bool) :
    triesAgain round true b l o w = false ∧ triesAgain round false false true o w = false := by
  simp [triesAgain]

/-- It never says so after one round in which only the connection failed. -/
theorem no_giving_up_on_the_connection (o : Bool) : triesAgain 0 false false false o true = true := by
  simp [triesAgain]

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
  file are read side by side (hopping). With cluster lengths, hopping fetches tens of seconds in ~25–40 small requests (~2–3%
  of the file's bytes), so whenever the host has request allowance (`reserve ≤ left`) the reader hops from the start and
  leaves the line to the film. Whole-file streaming is only for low request tokens (`left < reserve`), and when the film has
  little buffered (`filmBufMs < filmLowMs`) a stream stops at `readyMarginMs` or after `maxStreamMs`, and opens again below
  `readyMs`. Such a film also has the line to itself while there are `frontMs` of sound, and one that's about to stop
  (`filmEmptyMs`) from `readyMarginMs` on. -/

def frontMs : Nat := 15000
/-- A low-token stream goes on until there's this much when the film has enough buffered. -/
def enoughMs : Nat := frontMs + 5000
/-- When the film has little buffered, a low-token stream stops once sound is ready plus a small margin. -/
def readyMarginMs : Nat := 5500
/-- The player turns to borrowed sound with this much there (section 7). -/
def readyMs : Nat := 3500
/-- Below this much video buffered, the film must not share half the line for long. -/
def filmLowMs : Nat := 10000
/-- With less than this the film is about to stop. -/
def filmEmptyMs : Nat := 1000
/-- Longest a thin-buffer film may be made to share a low-token whole-file stream. -/
def maxStreamMs : Nat := 8000
def sideBySide : Nat := 100
/-- Kept back for whole-file streaming when the host is nearly out of requests. -/
def reserve : Nat := 20 * one
/-- With fewer requests left than this it streams. One that's open goes on until there are twice as many again: hopping takes a
    request a round, so it would stream again a moment later, and each time open another. -/
def fewer (streams : Bool) : Nat := if streams then 2 * reserve else reserve

theorem reserve_le_fewer (streams : Bool) : reserve ≤ fewer streams := by
  cases streams <;> decide

/-- After a stream ended for the requests that came back, that many rounds go out before the next can open. -/
theorem rounds_before_the_next_stream (left rounds : Nat) (h : fewer true ≤ left) (hr : left - rounds * one < fewer false) :
    20 < rounds := by
  simp only [fewer, reserve, one, ite_true, Bool.false_eq_true, ite_false] at *
  omega
/-- A non-seek discontinuity only restarts loading if it moves the position at least this far. -/
def jumpMs : Nat := 500

def isJump (oldMs newMs : Int) (seek : Bool) : Bool :=
  decide (0 ≤ newMs) && (seek || decide (oldMs < 0) || decide (jumpMs ≤ (newMs - oldMs).natAbs))

theorem same_pos_internal_not_jump (pos : Nat) : isJump pos pos false = false := by
  simp [isJump, jumpMs]

theorem real_seek_always_jumps (oldMs newMs : Nat) : isJump oldMs newMs true = true := by
  simp [isJump]

/-- Less than this ahead, a low-token link may stream whole. -/
def limit (streams : Bool) (filmBufMs : Nat) : Nat :=
  if filmBufMs < filmLowMs then (if streams then readyMarginMs else readyMs)
  else if streams then enoughMs else frontMs

/-- Whether the rule allows opening or continuing a whole-file stream. -/
def mayStream (ahead left filmBufMs streamMs : Nat) (streams : Bool) : Bool :=
  decide (left < fewer streams) &&
  decide (ahead < limit streams filmBufMs) &&
  (decide (filmLowMs ≤ filmBufMs) || decide (streamMs < maxStreamMs))

/-- There's sound enough for the film to have the line to itself. -/
def filmFirst (ahead filmBufMs : Nat) : Prop :=
  (filmBufMs < filmLowMs ∧ frontMs ≤ ahead) ∨ (filmBufMs < filmEmptyMs ∧ readyMarginMs ≤ ahead)

instance (ahead filmBufMs : Nat) : Decidable (filmFirst ahead filmBufMs) := by unfold filmFirst; infer_instance

/-- It never holds back what the player needs to turn to the sound, or to go on with it. -/
theorem sound_is_ready_first (ahead filmBufMs : Nat) (h : filmFirst ahead filmBufMs) : readyMs < ahead := by
  unfold filmFirst frontMs readyMarginMs at h; unfold readyMs; omega

inductive Read | whole | round (places : Nat) | widen | rest deriving DecidableEq

/-- `ahead`: sound without a gap from where the video is. `open_`: places begun and not finished. `low`: how little ahead
    starts a new lot. `filmBufMs`: video buffered ahead. `streamMs`: elapsed time of the current stream (or capped). -/
def next (ahead low left open_ : Nat) (more streams : Bool) (filmBufMs streamMs : Nat) : Read :=
  if mayStream ahead left filmBufMs streamMs streams then
    (if open_ = 0 ∧ !more then .rest else if open_ = 0 then .widen else .whole) else
  if open_ > 0 then (if left < reserve ∨ filmFirst ahead filmBufMs then .rest else .round (min open_ sideBySide)) else
  if more ∧ ahead < low then .widen else .rest

theorem hops_when_tokens_allow (ahead low left open_ : Nat) (more streams : Bool) (filmBufMs streamMs : Nat)
    (hl : fewer streams ≤ left) (ho : 0 < open_) (hf : ¬ filmFirst ahead filmBufMs) :
    next ahead low left open_ more streams filmBufMs streamMs = .round (min open_ sideBySide) := by
  have hnot : ¬ left < fewer streams := by omega
  have hres : ¬ left < reserve := by have := reserve_le_fewer streams; omega
  simp only [next, mayStream, hnot, hres, decide_false, Bool.false_and, Bool.false_eq_true, ite_false, false_or]
  rw [ite_eq_left ho, ite_eq_right hf]

/-- A film with little buffered shares its line with nothing while there's enough sound. -/
theorem thin_film_comes_first (ahead low left open_ : Nat) (more streams : Bool) (filmBufMs streamMs : Nat)
    (hf : filmFirst ahead filmBufMs) (ho : 0 < open_) :
    next ahead low left open_ more streams filmBufMs streamMs = .rest := by
  have hm : mayStream ahead left filmBufMs streamMs streams = false := by
    have h : ¬ ahead < limit streams filmBufMs := by
      have hlow : filmBufMs < filmLowMs := by unfold filmFirst filmEmptyMs at hf; unfold filmLowMs at *; omega
      unfold filmFirst frontMs readyMarginMs at hf
      cases streams <;> simp only [limit, hlow, ite_true, ite_false, Bool.false_eq_true] <;>
        simp only [readyMarginMs, readyMs] <;> omega
    simp [mayStream, h]
  simp only [next, hm, Bool.false_eq_true, ite_false]
  rw [ite_eq_left ho, ite_eq_left (Or.inr hf)]

/-! A round only takes the places up to `window` past the last sound, so the first sound doesn't wait for what's far off. -/

def windowMs : Nat := 8000
def window (ahead : Nat) : Nat := max windowMs (4 * ahead)

/-- Always past what makes the sound ready, and only as far as what's there allows. -/
theorem window_covers_ready (ahead : Nat) : readyMs < window ahead := by
  unfold window windowMs readyMs; omega
theorem window_grows (a b : Nat) (h : a ≤ b) : window a ≤ window b := by
  unfold window; omega
theorem nothing_there_looks_near : window 0 = 8000 := by decide

theorem streams_only_when_low_and_short (ahead low left open_ : Nat) (more streams : Bool) (filmBufMs streamMs : Nat)
    (h : next ahead low left open_ more streams filmBufMs streamMs = .whole) :
    left < fewer streams ∧ ahead < limit streams filmBufMs ∧ (filmLowMs ≤ filmBufMs ∨ streamMs < maxStreamMs) := by
  unfold next at h
  split at h
  · rename_i hm
    simp [mayStream] at hm
    exact ⟨hm.1.1, hm.1.2, hm.2⟩
  · split at h
    · split at h <;> cases h
    · split at h <;> cases h

theorem thin_film_bounded (ahead low left open_ : Nat) (more streams : Bool) (filmBufMs streamMs : Nat)
    (hfilm : filmBufMs < filmLowMs) (htime : maxStreamMs ≤ streamMs) :
    next ahead low left open_ more streams filmBufMs streamMs ≠ .whole := by
  intro hw
  have h := (streams_only_when_low_and_short _ _ _ _ _ _ _ _ hw).2.2
  omega

theorem thin_film_stops_at_margin (ahead low left open_ : Nat) (more streams : Bool) (filmBufMs streamMs : Nat)
    (hfilm : filmBufMs < filmLowMs) (ha : readyMarginMs ≤ ahead) :
    next ahead low left open_ more streams filmBufMs streamMs ≠ .whole := by
  intro hw
  have h := (streams_only_when_low_and_short _ _ _ _ _ _ _ _ hw).2.1
  unfold readyMarginMs at ha
  cases streams <;> simp [limit, hfilm, readyMarginMs, readyMs] at h <;> omega

/-- Once a thin-buffer film has shared for `maxStreamMs`, the decision is always hopping (when tokens allow) or resting/done. -/
theorem stream_ends_in_hop_or_done (ahead low left open_ : Nat) (more streams : Bool) (filmBufMs streamMs : Nat)
    (hfilm : filmBufMs < filmLowMs) (htime : maxStreamMs ≤ streamMs) :
    match next ahead low left open_ more streams filmBufMs streamMs with
    | .whole => False
    | .round n => 0 < n ∧ n ≤ sideBySide ∧ reserve ≤ left
    | .widen => more = true ∧ open_ = 0
    | .rest => True := by
  have hm : mayStream ahead left filmBufMs streamMs streams = false := by
    have h1 : ¬ filmLowMs ≤ filmBufMs := by omega
    have h2 : ¬ streamMs < maxStreamMs := by omega
    simp [mayStream, h1, h2]
  simp only [next, hm, Bool.false_eq_true, ite_false]
  by_cases ho : open_ > 0
  · rw [ite_eq_left ho]
    by_cases hr : left < reserve ∨ filmFirst ahead filmBufMs
    · rw [ite_eq_left hr]; trivial
    · rw [ite_eq_right hr]; dsimp only [sideBySide]; exact ⟨by omega, by omega, by omega⟩
  · rw [ite_eq_right ho]
    by_cases hma : more = true ∧ ahead < low
    · rw [ite_eq_left hma]; exact ⟨hma.1, by omega⟩
    · rw [ite_eq_right hma]; trivial

/-! ### Bounded first MKV read (`mayBurst`, `burstBytes`)

  When priming an MKV donor from scratch on a fast line with plenty of film buffered (`filmBufMs ≥ 12.5 s`),
  a single time- and size-bounded range read over `Front` replaces ~100 serial block-hopping RTTs inside the
  first cluster. Hard-closing at `burstMaxMs` (2.5 s) guarantees the film stays at or above `filmLowMs` (10 s)
  even if the film downloads 0 bytes during the burst, and stopping early at `readyMarginMs` (5.5 s) avoids
  downloading beyond what priming needs. -/

def burstMaxMs : Nat := 2500
def burstFilmMinMs : Nat := filmLowMs + burstMaxMs
def burstMaxBytes : Nat := 32 * 1024 * 1024
def burstMobileMaxBytes : Nat := 8 * 1024 * 1024

/-- Allowed only when not yet done, audio is below `readyMarginMs`, film has at least `12.5 s` buffered,
    clock is under `2.5 s`, and half the measured line is at least 1.5× the donor bitrate (`3 * donorBps ≤ lineBps`). -/
def mayBurst (ahead filmBufMs burstElapsedMs lineBps donorBps : Nat) (burstDone : Bool) : Bool :=
  !burstDone &&
  decide (ahead < readyMarginMs) &&
  decide (burstFilmMinMs ≤ filmBufMs) &&
  decide (burstElapsedMs < burstMaxMs) &&
  decide (0 < lineBps) &&
  decide (0 < donorBps) &&
  decide (donorBps * 3 ≤ lineBps)

/-- Even if the film receives zero bytes for the entire `burstMaxMs` window, its buffer never drops below `filmLowMs`. -/
theorem burst_preserves_film_low (ahead filmBufMs burstElapsedMs lineBps donorBps : Nat) (burstDone : Bool)
    (h : mayBurst ahead filmBufMs burstElapsedMs lineBps donorBps burstDone = true) :
    filmLowMs ≤ filmBufMs - burstMaxMs := by
  simp only [mayBurst, Bool.and_eq_true, decide_eq_true_eq] at h
  have hBuf : burstFilmMinMs ≤ filmBufMs := h.1.1.1.1.2
  unfold burstFilmMinMs at hBuf
  omega

theorem burst_stops_at_ready_margin (ahead filmBufMs burstElapsedMs lineBps donorBps : Nat) (burstDone : Bool)
    (h : readyMarginMs ≤ ahead) :
    mayBurst ahead filmBufMs burstElapsedMs lineBps donorBps burstDone = false := by
  have hNot : ¬ ahead < readyMarginMs := by omega
  simp [mayBurst, hNot]

theorem burst_stops_at_clock (ahead filmBufMs burstElapsedMs lineBps donorBps : Nat) (burstDone : Bool)
    (h : burstMaxMs ≤ burstElapsedMs) :
    mayBurst ahead filmBufMs burstElapsedMs lineBps donorBps burstDone = false := by
  have hNot : ¬ burstElapsedMs < burstMaxMs := by omega
  simp [mayBurst, hNot]

theorem burst_requires_speed_headroom (ahead filmBufMs burstElapsedMs lineBps donorBps : Nat) (burstDone : Bool)
    (h : lineBps < donorBps * 3) :
    mayBurst ahead filmBufMs burstElapsedMs lineBps donorBps burstDone = false := by
  have hNot : ¬ donorBps * 3 ≤ lineBps := by omega
  simp [mayBurst, hNot]

/-- Exact byte cap for a bounded first MKV read: `min(cueSpan, halfLine × 2.5 s, cap)`.
    Half of `lineBps` bits/s over 2.5 s = `lineBps * 5 / 32` bytes. -/
def burstBytes (cueSpan lineBps cap : Nat) : Nat :=
  min cueSpan (min (lineBps * 5 / 32) cap)

theorem burstBytes_bounded (cueSpan lineBps cap : Nat) :
    burstBytes cueSpan lineBps cap ≤ cap ∧ burstBytes cueSpan lineBps cap ≤ cueSpan := by
  unfold burstBytes
  omega

theorem front_le (streams : Bool) (filmBufMs : Nat) (hf : filmLowMs ≤ filmBufMs) : frontMs ≤ limit streams filmBufMs := by
  have hn : ¬ filmBufMs < filmLowMs := by omega
  cases streams
  · show frontMs ≤ (if filmBufMs < filmLowMs then readyMs else frontMs)
    rw [ite_eq_right hn]; exact Nat.le_refl _
  · show frontMs ≤ (if filmBufMs < filmLowMs then readyMarginMs else enoughMs)
    rw [ite_eq_right hn]; exact Nat.le_add_right _ _

theorem urgent_reads_whole (ahead low left open_ : Nat) (more streams : Bool) (filmBufMs streamMs : Nat)
    (hl : left < reserve) (hf : filmLowMs ≤ filmBufMs) (h : ahead < frontMs) (ho : 0 < open_) :
    next ahead low left open_ more streams filmBufMs streamMs = .whole := by
  have h1 : open_ ≠ 0 := by omega
  have h2 := Nat.lt_of_lt_of_le h (front_le streams filmBufMs hf)
  have h3 := Nat.lt_of_lt_of_le hl (reserve_le_fewer streams)
  simp [next, mayStream, h3, h1, h2, hf]

theorem round_is_small (ahead low left open_ n : Nat) (more streams : Bool) (filmBufMs streamMs : Nat)
    (h : next ahead low left open_ more streams filmBufMs streamMs = .round n) :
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

/-- With sound still to come, it never rests when either tokens allow hopping an open walk or a low-token stream is allowed. -/
theorem never_idle_when_short (ahead low left open_ : Nat) (more streams : Bool) (filmBufMs streamMs : Nat)
    (hl : left < reserve) (hf : filmLowMs ≤ filmBufMs) (h : ahead < frontMs) (hm : 0 < open_ ∨ more = true) :
    next ahead low left open_ more streams filmBufMs streamMs ≠ .rest := by
  have h2 := Nat.lt_of_lt_of_le h (front_le streams filmBufMs hf)
  have h3 := Nat.lt_of_lt_of_le hl (reserve_le_fewer streams)
  have hms : mayStream ahead left filmBufMs streamMs streams = true := by
    simp [mayStream, h3, h2, hf]
  simp only [next, hms, ite_true]
  split
  · rename_i hc
    cases hm with
    | inl a => omega
    | inr a => simp [a] at hc
  · split <;> simp

/-! ### How much is ahead

  From where the player is, which it's told apart from what was read: while the sound is only being loaded, nobody reads it,
  and its first stays where it is as the video goes on. Milliseconds. -/

/-- `last`: the end of what's loaded. `first`: the next one the player reads. `place`: where the player is. -/
def ahead (last first place : Nat) : Nat := last - max first place

theorem never_more_than_the_player_has (last first place : Nat) : ahead last first place ≤ last - place := by
  unfold ahead; omega

/-- On a low-token link with a full film buffer, sound is streamed until ready (`readyMs`, section 7). -/
theorem hurries_until_ready (last first place low left open_ : Nat) (more streams : Bool) (filmBufMs streamMs : Nat)
    (hl : left < reserve) (hf : filmLowMs ≤ filmBufMs) (h : last - place < 3500) (ho : 0 < open_) :
    next (ahead last first place) low left open_ more streams filmBufMs streamMs = .whole := by
  apply urgent_reads_whole _ _ _ _ _ _ _ _ hl hf _ ho
  have := never_more_than_the_player_has last first place
  unfold frontMs
  omega

/-- Measured from the first one it stopped hurrying; with tokens available it hops instead of streaming. -/
theorem from_the_first_it_did_not :
    next (ahead 20000 0 0) 60000 0 3 true false filmLowMs 0 ≠ .whole ∧
    next (ahead 20000 0 19000) 60000 0 3 true false filmLowMs 0 = .whole ∧
    next (ahead 20000 0 19000) 60000 full 3 true false filmLowMs 0 = .round 3 := by
  refine ⟨?_, ?_, ?_⟩
  · have hm : mayStream (ahead 20000 0 0) 0 filmLowMs 0 false = false := by
      have h : ¬ ahead 20000 0 0 < limit false filmLowMs := by
        show ¬ 20000 - max 0 0 < (if filmLowMs < filmLowMs then readyMs else frontMs)
        rw [ite_eq_right (Nat.lt_irrefl _)]; unfold frontMs; omega
      simp [mayStream, h]
    simp only [next, hm, Bool.false_eq_true, ite_false]
    have hr : 0 < reserve := by unfold reserve one; omega
    have h3 : (3 : Nat) > 0 := by omega
    rw [ite_eq_left h3, ite_eq_left (Or.inl hr)]
    exact Read.noConfusion
  · exact hurries_until_ready _ _ _ _ _ _ _ _ _ _ (by simp [reserve, one]) (Nat.le_refl _) (by omega) (by omega)
  · exact hops_when_tokens_allow _ _ _ _ _ _ _ _ (by decide) (by omega) (by decide)

/-! ### How often a stream is opened (low-token case)

  An open counts as a request like any other (section 3). It also takes a new connection, so it shouldn't happen every moment:
  this model counts buffer-driven opens during uninterrupted loading when `left < reserve`. `front`: below it one opens, and it
  closes `gap` later: 15 and 5 seconds, or 3.5 and 2 for a film with little buffered. -/

def limitLow (front gap : Nat) (streams : Bool) : Nat := if streams then front + gap else front

theorem limitLow_is_limit (streams : Bool) (filmBufMs : Nat) :
    limit streams filmBufMs = if filmBufMs < filmLowMs then limitLow readyMs 2000 streams else limitLow frontMs 5000 streams := by
  cases streams <;> rfl

structure Front where
  ahead : Nat
  streams : Bool
  opens : Nat

inductive Move
  | look                -- the rule is asked, and followed
  | heard (ms : Nat)
  | loaded (ms : Nat)

def move (front gap : Nat) (f : Front) : Move → Front
  | .look =>
    if f.ahead < limitLow front gap f.streams then ⟨f.ahead, true, f.opens + (if f.streams then 0 else 1)⟩
    else ⟨f.ahead, false, f.opens⟩
  | .heard ms => { f with ahead := f.ahead - ms }
  | .loaded ms => { f with ahead := f.ahead + ms }

def moves (front gap : Nat) (f : Front) (l : List Move) : Front := l.foldl (move front gap) f

def heardIn : List Move → Nat
  | [] => 0
  | .heard ms :: rest => ms + heardIn rest
  | _ :: rest => heardIn rest

/-- A borrowed sound picked again after the video's own played for a while: whether the player turns to it at once. Else the
    video's own plays until it does, as with a first pick. -/
def turnsNow (plays : Bool) (aheadMs : Nat) : Bool := plays || decide (readyMs ≤ aheadMs)

/-- So the picture never waits for a sound that isn't there: what it turns to plays already, or has its first seconds. -/
theorem again_never_stops_the_film (plays : Bool) (aheadMs : Nat) (h : turnsNow plays aheadMs = true) :
    plays = true ∨ readyMs ≤ aheadMs := by simpa [turnsNow] using h

/-- One that has it all there comes at once, and one that has nothing never does. -/
theorem again_at_once (aheadMs : Nat) (h : readyMs ≤ aheadMs) : turnsNow false aheadMs = true := by simp [turnsNow, h]
theorem again_waits_for_sound : turnsNow false 0 = false := by decide

/-- What was already heard toward the next open -/
def toward (front gap : Nat) (f : Front) : Nat := if f.streams then 0 else front + gap - f.ahead

theorem opens_bound (front gap : Nat) : ∀ (l : List Move) (f : Front),
    (moves front gap f l).opens * gap ≤ f.opens * gap + toward front gap f + heardIn l
  | [], f => by simp [moves, heardIn]
  | m :: rest, f => by
    have h := opens_bound front gap rest (move front gap f m)
    have e : moves front gap f (m :: rest) = moves front gap (move front gap f m) rest := rfl
    rw [e]
    refine Nat.le_trans h ?_
    obtain ⟨a, s, o⟩ := f
    have more : (o + 1) * gap = o * gap + gap := Nat.succ_mul o gap
    cases m with
    | look =>
      by_cases c : a < limitLow front gap s
      · rw [show move front gap ⟨a, s, o⟩ .look = ⟨a, true, o + (if s then 0 else 1)⟩ from ite_eq_left c]
        cases s
        · have c2 : a < front := c
          show (o + 1) * gap + 0 + heardIn rest ≤ o * gap + (front + gap - a) + heardIn rest
          omega
        · exact Nat.le_refl _
      · rw [show move front gap ⟨a, s, o⟩ .look = ⟨a, false, o⟩ from ite_eq_right c]
        cases s
        · exact Nat.le_refl _
        · have c2 : ¬ a < front + gap := c
          show o * gap + (front + gap - a) + heardIn rest ≤ o * gap + 0 + heardIn rest
          omega
    | heard ms =>
      cases s
      · show o * gap + (front + gap - (a - ms)) + heardIn rest ≤ o * gap + (front + gap - a) + (ms + heardIn rest)
        omega
      · show o * gap + 0 + heardIn rest ≤ o * gap + 0 + (ms + heardIn rest)
        omega
    | loaded ms =>
      cases s
      · show o * gap + (front + gap - (a + ms)) + heardIn rest ≤ o * gap + (front + gap - a) + heardIn rest
        omega
      · exact Nat.le_refl _

/-- Once the buffer has been filled, each buffer-driven open costs at least another `gap` of playback: five seconds, or two for
    a film with little buffered. That's slower than the requests come back (section 3). -/
theorem seldom_opened (front gap : Nat) (l : List Move) (a : Nat) (h : front + gap ≤ a) :
    (moves front gap ⟨a, false, 0⟩ l).opens * gap ≤ heardIn l := by
  have b := opens_bound front gap l ⟨a, false, 0⟩
  have t : toward front gap ⟨a, false, 0⟩ = 0 := Nat.sub_eq_zero_of_le h
  rw [t] at b
  simpa only [Nat.zero_mul, Nat.zero_add] using b

/-! ### Stopping an open response

  The loader alone opens and closes bodies. On a seek or deselection the controller cancels the call and marks its state
  for reset. A restart releases that response before reading again, even when a seek uses already buffered samples. -/

inductive Body | waiting | reading | canceled deriving DecidableEq

def stopBody : Body → Body
  | .waiting => .waiting
  | _ => .canceled

def loaderReset : Body → Body
  | .canceled => .waiting
  | b => b

def beginBody : Body → Body
  | .waiting => .reading
  | b => b

theorem stop_prevents_reuse (b : Body) : beginBody (stopBody b) ≠ .reading ↔ b ≠ .waiting := by
  cases b <;> decide

/-- A buffered tail that arrived with EOF is drained once instead of failing immediately, and fails if it cannot finish. -/
inductive FrontEnd | ok | drain | refused deriving DecidableEq

def frontMore (ended hasHeld gotEmpty : Bool) : FrontEnd :=
  if ended then .refused
  else if gotEmpty then (if hasHeld then .drain else .refused)
  else .ok

theorem buffered_tail_drained_once : frontMore false true true = .drain ∧ frontMore true true true = .refused := by
  decide

theorem restart_releases_first (b : Body) : loaderReset (stopBody b) = .waiting := by
  cases b <;> rfl

/-! ### From cluster to cluster

  The index only names clusters that begin with a keyframe, and up to ten seconds of others can follow each. The head of a
  cluster says how long it is, so where the next one begins is known before its blocks are gone through, and both are read
  side by side. A length can be wrong, or not be there: the place it leads to is only used when a cluster begins there, and
  what was read from it only when the blocks before it end there exactly.

  `size p`: how far it is from what stands at byte `p` of the file to the next, less one. (For a cluster: to its first part.) -/

/-- Every place a reader comes by that steps from `at_` to `end_` -/
def walk (size : Nat → Nat) (at_ end_ : Nat) : List Nat :=
  if at_ < end_ then at_ :: walk size (at_ + size at_ + 1) end_ else []
termination_by end_ - at_

/-- Where it stands once it's at `hop` or past it -/
def lands (size : Nat → Nat) (at_ hop : Nat) : Nat :=
  if at_ < hop then lands size (at_ + size at_ + 1) hop else at_
termination_by hop - at_

theorem walk_in_two (size : Nat → Nat) (at_ hop end_ : Nat) (h : hop ≤ end_) :
    walk size at_ end_ = walk size at_ hop ++ walk size (lands size at_ hop) end_ := by
  by_cases c : at_ < hop
  · have ih := walk_in_two size (at_ + size at_ + 1) hop end_ h
    have c2 : at_ < end_ := by omega
    rw [walk, ite_eq_left c2, ih]
    conv => rhs; rw [walk, ite_eq_left c, lands, ite_eq_left c]
    rfl
  · conv => rhs; rw [walk, ite_eq_right c, lands, ite_eq_right c]
    rfl
termination_by hop - at_

/-- What the reader hands out, with the lengths' word for where clusters begin (`hops`): each stretch by itself, and on from
    where the one before really ended when that's somewhere else. -/
def lanes (size : Nat → Nat) (at_ end_ : Nat) : List Nat → List Nat
  | [] => walk size at_ end_
  | hop :: rest =>
    if hop < end_ then
      walk size at_ hop ++ (if lands size at_ hop = hop then lanes size hop end_ rest else walk size (lands size at_ hop) end_)
    else walk size at_ end_

/-- Whatever the lengths say, the same blocks come out as without them. -/
theorem lanes_find_the_same (size : Nat → Nat) (end_ : Nat) : ∀ (hops : List Nat) (at_ : Nat),
    lanes size at_ end_ hops = walk size at_ end_
  | [], _ => rfl
  | hop :: rest, at_ => by
    unfold lanes
    split
    · rename_i h
      rw [walk_in_two size at_ hop end_ (Nat.le_of_lt h)]
      split
      · rename_i e; rw [lanes_find_the_same size end_ rest hop, e]
      · rfl
    · rfl

theorem walk_from (size : Nat → Nat) (at_ end_ : Nat) : ∀ p ∈ walk size at_ end_, at_ ≤ p ∧ p < end_ := by
  intro p hp
  rw [walk] at hp
  split at hp
  · rename_i h
    cases List.mem_cons.mp hp with
    | inl e => subst e; exact ⟨Nat.le_refl _, h⟩
    | inr m => have := walk_from size (at_ + size at_ + 1) end_ p m; omega
  · cases hp
termination_by end_ - at_

/-- In the file's order, and none twice. -/
theorem in_order (size : Nat → Nat) (at_ end_ : Nat) (hops : List Nat) : (lanes size at_ end_ hops).Pairwise (· < ·) := by
  rw [lanes_find_the_same]
  exact go at_
where
  go (at_ : Nat) : (walk size at_ end_).Pairwise (· < ·) := by
    rw [walk]
    split
    · refine List.Pairwise.cons ?_ (go (at_ + size at_ + 1))
      intro p hp
      have := walk_from size _ end_ p hp
      omega
    · exact List.Pairwise.nil
  termination_by end_ - at_

/-- Requests to go through clusters of so many blocks: each step of all of them is one, and a cluster is found with the first
    step in the one before. -/
def rounds : List Nat → Nat
  | [] => 0
  | blocks :: rest => max blocks (1 + rounds rest)

/-- About as many as its longest cluster has blocks, not as many as all of them together. -/
theorem rounds_of_the_longest : ∀ (l : List Nat) (most : Nat), (∀ n ∈ l, n ≤ most) → rounds l ≤ l.length + most
  | [], _, _ => by simp [rounds]
  | n :: rest, most, h => by
    have h1 := rounds_of_the_longest rest most (fun x hx => h x (List.mem_cons_of_mem _ hx))
    have h2 := h n (by simp)
    simp only [rounds, List.length_cons]
    omega

theorem never_more_rounds : ∀ l : List Nat, (∀ n ∈ l, 0 < n) → rounds l ≤ l.sum
  | [], _ => by simp [rounds]
  | n :: rest, h => by
    have h1 := never_more_rounds rest (fun x hx => h x (List.mem_cons_of_mem _ hx))
    have h2 := h n (by simp)
    simp only [rounds, List.sum_cons]
    omega

/-! ## 5. The player -/

inductive Sound
  | own                       -- the video's own
  | getting (turn : Nat)      -- the video's own plays on while another copy is looked at
  | borrowed (turn : Nat)
  deriving DecidableEq

structure Player where
  sound : Sound := .own
  turn : Nat := 0
  offer : Bool := false       -- "Only another stream has it": the viewer is asked
  anyway : Bool := false      -- "Can't tell if it fits": the viewer is asked
  playing : Bool := true      -- the player is open
  moved : Bool := false       -- it closed to go on with another copy
  deriving DecidableEq

inductive Event
  | pick                      -- a language from another copy
  | pickOwn                   -- one of the video's own tracks
  | found (turn : Nat) (a : Answer)
  | lost (turn : Nat)         -- the other copy's link failed, or its sound didn't keep up
  | yes                       -- the viewer takes the offer, or plays it anyway
  | expired                   -- they let it pass
  deriving DecidableEq

def step (p : Player) : Event → Player
  | .pick => { p with sound := match p.sound with | .borrowed t => .borrowed t | _ => .getting (p.turn + 1), turn := p.turn + 1, offer := false, anyway := false }
  | .pickOwn => { p with sound := .own, turn := p.turn + 1, offer := false, anyway := false }
  | .found t a =>
    if t ≠ p.turn ∨ !p.playing then p else
    match a with
    | .borrow _ => { p with sound := .borrowed t }
    | .switch => { p with sound := match p.sound with | .getting _ => .own | s => s, offer := true }
    | .ask => { p with sound := match p.sound with | .getting _ => .own | s => s, anyway := true }
    | .stay => { p with sound := match p.sound with | .getting _ => .own | s => s }
  | .lost t => match p.sound with
    | .borrowed u => if t = u then { p with sound := .own } else p
    | _ => p
  | .yes =>
    if p.anyway then { p with sound := match p.sound with | .borrowed t => .borrowed t | _ => .getting (p.turn + 1), turn := p.turn + 1, anyway := false }
    else if p.offer && p.playing then { p with playing := false, moved := true, offer := false } else p
  | .expired => { p with offer := false, anyway := false }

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

/-- The player only closes when the viewer says yes to going on with another stream. -/
theorem closes_only_on_yes (p : Player) (e : Event) (h : p.playing = true) (hc : (step p e).playing = false) :
    e = .yes ∧ p.offer = true := by
  cases e with
  | pick => simp [step, h] at hc
  | pickOwn => simp [step, h] at hc
  | found t a =>
    by_cases ht : t = p.turn
    · subst ht
      cases a <;> simp [step, h] at hc
    · simp [step, ht, h] at hc
  | lost t => have := (lost_goes_on p t h).1; simp [this] at hc
  | yes =>
    cases ha : p.anyway <;> cases ho : p.offer <;> simp_all [step]
  | expired => simp [step, h] at hc

/-- It's only asked after the viewer's own last pick, and what was heard goes on meanwhile. -/
theorem asked_for_the_last_pick (p : Player) (e : Event) (h : p.offer = false) (ho : (step p e).offer = true) :
    e = .found p.turn .switch ∧ ∀ t, p.sound = .borrowed t → (step p e).sound = .borrowed t := by
  cases e with
  | pick => simp [step] at ho
  | pickOwn => simp [step] at ho
  | found t a =>
    by_cases ht : t = p.turn
    · subst ht
      cases hp : p.playing <;> cases a <;> simp [step, h, hp] at ho ⊢
      intro t hs; simp [hs]
    · simp [step, ht, h] at ho
  | lost t => simp only [step] at ho; split at ho <;> (try split at ho) <;> simp_all
  | yes => cases ha : p.anyway <;> simp [step, h, ha] at ho
  | expired => simp [step] at ho

/-- Playing it anyway is a pick like any other: this picture goes on, and a later answer counts for that pick only. -/
theorem anyway_keeps_the_picture (p : Player) (h : p.anyway = true) :
    (step p .yes).playing = p.playing ∧ (step p .yes).turn = p.turn + 1 ∧ (step p .yes).anyway = false := by simp [step, h]

/-- One that can't be told goes on being listened to since turn `t`. Once it's known to fit it comes on by itself, as if picked, but
    only when the viewer has chosen nothing since. -/
def comesOn (p : Player) (t : Nat) : Player :=
  if t = p.turn ∧ p.playing then step (step p .pick) (.found (p.turn + 1) (.borrow 0)) else p

theorem comes_on (p : Player) (h : p.playing = true) : (comesOn p p.turn).sound = .borrowed (p.turn + 1) ∧ (comesOn p p.turn).playing = true := by
  simp [comesOn, h, step]

theorem never_over_a_newer_choice (p : Player) :
    comesOn (step p .pickOwn) p.turn = step p .pickOwn ∧ comesOn (step p .pick) p.turn = step p .pick := by
  constructor <;> simp [comesOn, step]

/-- Another choice takes the question away. -/
theorem another_pick_ends_it (p : Player) : (step p .pick).offer = false ∧ (step p .pickOwn).offer = false ∧
    (step p .pick).anyway = false ∧ (step p .pickOwn).anyway = false := ⟨rfl, rfl, rfl, rfl⟩

/-- The video's own track is always one tap away. -/
theorem own_always_works (p : Player) : (step p .pickOwn).sound = .own ∧ ∀ a, step (step p .pickOwn) (.found p.turn a) = step p .pickOwn := by
  refine ⟨rfl, fun a => late_answer_ignored _ _ _ ?_⟩
  simp [step]

/-! ## 6. The next episode

  A borrowed language is remembered for the series. The next episode borrows it again on its own, but never asks to switch
  the video on its own. It may ask whether a sound is to play that can't be told to fit: that keeps the picture. -/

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

/-! ## 7. Four copies at once, and a spare

  Up to four copies are opened side by side, only as far as their index. The wait ends two seconds after the first that fits,
  the cheapest is played, and of the next best the index is kept. When the one that plays is lost, that one takes over, once. -/

def mostCopies : Nat := 4
def mostOpenAsks : Nat := 12

/-- `BorrowLook`: what a file's index is looked for in. [there]: the place came with a request that was made already. After the
    last one that's allowed the file is refused (`none`). -/
def asksFor : List Bool → Nat → Option Nat
  | [], asked => some asked
  | true :: rest, asked => asksFor rest asked
  | false :: rest, asked => if asked + 1 > mostOpenAsks then none else asksFor rest (asked + 1)

theorem asks_bounded : ∀ (l : List Bool) (asked n : Nat), asked ≤ mostOpenAsks → asksFor l asked = some n → n ≤ mostOpenAsks
  | [], asked, n, h, e => by simp [asksFor] at e; omega
  | true :: rest, asked, n, h, e => asks_bounded rest asked n h (by simpa [asksFor] using e)
  | false :: rest, asked, n, _, e => by
    simp only [asksFor] at e
    split at e
    · cases e
    · rename_i h'; exact asks_bounded rest (asked + 1) n (by omega) e

/-- However many parts a file has: what's there already costs nothing, so it isn't refused for them. -/
theorem parts_that_are_there_are_free (l : List Bool) (h : ∀ x ∈ l, x = true) (asked : Nat) : asksFor l asked = some asked := by
  induction l with
  | nil => rfl
  | cons x rest ih =>
    have hx := h x (by simp)
    subst hx
    exact ih (fun y hy => h y (by simp [hy]))

/-- One request before that and one after it, for each of four: under 60, and well under what a host is sent at once. -/
theorem open_budget (a b c d : Nat) (ha : a ≤ mostOpenAsks) (hb : b ≤ mostOpenAsks) (hc : c ≤ mostOpenAsks) (hd : d ≤ mostOpenAsks) :
    (1 + a + 1) + (1 + b + 1) + (1 + c + 1) + (1 + d + 1) < 60 ∧ 60 < most := by
  simp only [mostOpenAsks, most] at *; omega

/-! Which one plays -/

structure Candidate where
  region : Nat            -- 0: the kind of the language that was asked for, 1: it doesn't say, 2: another one
  milli : Option Nat      -- requests a second it's expected to need, in thousandths
  mp4 : Bool
  sameHost : Bool         -- as the video
  channels : Nat          -- 0: it doesn't say
  deriving DecidableEq

def dear (c : Candidate) : Bool := match c.milli with | some m => decide (1000 < m) | none => false

def channelRank (n : Nat) : Nat := if n ≥ 6 then 0 else if n ≥ 3 then 1 else if n = 2 then 2 else if n = 1 then 3 else 4

/-- Everything but the channels. -/
def front (c : Candidate) : List Nat :=
  [if c.region ≥ 2 then 1 else 0, if dear c then 1 else 0, if c.mp4 then 0 else 1,
   match c.milli with | some m => (m + 50) / 100 | none => 10, if c.sameHost then 1 else 0]

def key (c : Candidate) : List Nat := front c ++ [channelRank c.channels]

def less : List Nat → List Nat → Bool
  | a :: as, b :: bs => if a = b then less as bs else decide (a < b)
  | _, _ => false

/-- The best of a list, the earlier one of two that are alike. -/
def best : Candidate → List Candidate → Candidate
  | c, [] => c
  | c, d :: rest => best (if less (key d) (key c) then d else c) rest

theorem best_is_one_of_them : ∀ (l : List Candidate) (c : Candidate), best c l = c ∨ best c l ∈ l
  | [], _ => .inl rfl
  | d :: rest, c => by
    simp only [best]
    split
    · cases best_is_one_of_them rest d with
      | inl h => right; simp [h]
      | inr h => right; simp [h]
    · cases best_is_one_of_them rest c with
      | inl h => left; exact h
      | inr h => right; simp [h]

/-- A copy that says it speaks another region's kind never comes before one that doesn't, whatever else it has. -/
theorem right_region_first (a b : Candidate) (ha : a.region < 2) (hb : b.region ≥ 2) :
    less (key a) (key b) = true ∧ less (key b) (key a) = false := by
  have h : ¬ a.region ≥ 2 := by omega
  simp [key, front, less, hb, h]

/-- One that costs more than a request a second only plays when there's no other of its kind. -/
theorem dear_after_cheap (a b : Candidate) (hr : (a.region ≥ 2) = (b.region ≥ 2)) (ha : dear a = false) (hb : dear b = true) :
    less (key a) (key b) = true ∧ less (key b) (key a) = false := by
  simp [key, front, less, hr, ha, hb]

theorem less_before_the_rest : ∀ (l r x y : List Nat), less l r = true → less (l ++ x) (r ++ y) = true
  | [], _, _, _, h => by simp [less] at h
  | _ :: _, [], _, _, h => by simp [less] at h
  | a :: l, b :: r, x, y, h => by
    simp only [List.cons_append, less] at h ⊢
    split at h
    · rename_i e; rw [ite_eq_left e]; exact less_before_the_rest l r x y h
    · rename_i e; rw [ite_eq_right e]; exact h

/-- More channels never outweigh anything else. -/
theorem channels_last (a b : Candidate) (h : less (front a) (front b) = true) : less (key a) (key b) = true :=
  less_before_the_rest _ _ _ _ h

/-- The order within one file: the region, then the channels. -/
def trackBetter (regA chA regB chB : Nat) : Bool := less [regA, channelRank chA] [regB, channelRank chB]

theorem track_region_first (regA chA regB chB : Nat) (h : regA < regB) : trackBetter regA chA regB chB = true := by
  have : regA ≠ regB := by omega
  simp [trackBetter, less, h, this]

/-- The spare: [good] are the ones as cheap and as right as the best that's left, [others] all that's left. [other]: on another
    service than the one that plays. -/
def spareOf (other : Candidate → Bool) (good others : List Candidate) : Option Candidate := (good.find? other).or others.head?

/-- Whenever a second copy fits there's a spare, a dear one too, and it's one that was opened. -/
theorem always_a_spare (other : Candidate → Bool) (good others : List Candidate) (h : others ≠ []) : (spareOf other good others).isSome = true := by
  cases others with
  | nil => exact absurd rfl h
  | cons x rest => cases hf : good.find? other <;> simp [spareOf, hf]

theorem spare_was_opened (other : Candidate → Bool) (good others : List Candidate) (hg : ∀ c ∈ good, c ∈ others) (c : Candidate)
    (h : spareOf other good others = some c) : c ∈ others := by
  unfold spareOf at h
  cases hf : good.find? other with
  | some d =>
    simp [hf] at h; subst h
    exact hg d (List.mem_of_find?_eq_some hf)
  | none =>
    simp [hf] at h
    cases others with
    | nil => simp at h
    | cons x rest => simp at h; simp [h]

/-- The index that was kept is only good for the file it came from: the link has to say that length again. -/
def sameFile (expects told : Nat) : Bool := decide (expects = told)

theorem another_file_is_refused (expects told : Nat) (h : expects ≠ told) : sameFile expects told = false := by simp [sameFile, h]

/-! Taking over -/

structure Spared where
  player : Player
  spare : Bool
  failing : Bool := false     -- the one that played was lost, the spare gets ready
  deriving DecidableEq

/-- No borrowed sound any more. -/
def drop (s : Spared) : Spared :=
  { player := match s.player.sound with | .borrowed t => step s.player (.lost t) | _ => s.player, spare := false }

/-- [looking]: another language is on its way. [allowed]: 18+, the viewer, and where the spare led and what it's called, asked now. -/
def lose (s : Spared) (looking allowed : Bool) : Spared :=
  if s.failing then s else
  match s.player.sound with
  | .borrowed _ => if s.spare && !looking && allowed then { s with spare := false, failing := true } else drop s
  | _ => drop s

/-- [ok]: the spare has enough loaded. [allowed]: 18+ and the viewer, asked again after that wait. -/
def arrive (s : Spared) (ok allowed : Bool) : Spared :=
  if !s.failing then s else if ok && allowed then { s with failing := false } else drop s

/-- The viewer picks something else. What was on its way is closed. -/
def leave (s : Spared) (e : Event) : Spared :=
  let d := if s.failing then drop s else s
  { d with player := step d.player e }

theorem drop_is_own (s : Spared) (t : Nat) (h : s.player.sound = .borrowed t) :
    (drop s).player.sound = .own ∧ (drop s).spare = false ∧ (drop s).failing = false := by
  simp [drop, h, step]

/-- A spare that isn't allowed when it's needed, or no longer is when it's ready, is never heard. -/
theorem spare_needs_a_fresh_yes (s : Spared) (looking ok : Bool) (t : Nat) (h : s.player.sound = .borrowed t) :
    (s.failing = false → (lose s looking false).player.sound = .own) ∧ (s.failing = true → (arrive s ok false).player.sound = .own) := by
  constructor
  · intro hf; simp [lose, hf, h, (drop_is_own s t h).1]
  · intro hf; simp [arrive, hf, (drop_is_own s t h).1]

/-- It takes over once: losing it as well ends with the video's own sound. There's no going round. -/
theorem no_second_spare (s : Spared) (t : Nat) (l1 l2 a1 a2 : Bool) (h : s.player.sound = .borrowed t) (hf : s.failing = false) :
    (lose (arrive (lose s l1 a1) true true) l2 a2).player.sound = .own := by
  by_cases hc : (s.spare && !l1 && a1) = true
  · simp [lose, hf, h, hc, arrive, drop, step]
  · simp [lose, hf, h, hc, arrive, drop, step]

/-- Whatever the viewer picks meanwhile, nothing goes on getting ready behind it. -/
theorem leaving_stops_it (s : Spared) (e : Event) : (leave s e).failing = false := by
  unfold leave
  cases hf : s.failing <;> simp [hf, drop]

/-- None of it ends the video. -/
theorem spare_goes_on (s : Spared) (looking allowed ok fresh : Bool) (h : s.player.playing = true) :
    (lose s looking allowed).player.playing = true ∧ (arrive s ok fresh).player.playing = true := by
  have hd : (drop s).player.playing = true := by
    cases hs : s.player.sound <;> simp [drop, hs, step, h]
  constructor
  · unfold lose; split
    · exact h
    · split
      · split
        · exact h
        · exact hd
      · exact hd
  · unfold arrive; split
    · exact h
    · split
      · exact h
      · exact hd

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

def serves (place loaded : Nat) : Bool := decide (startMs ≤ loaded - place)

/-- The video may go on for a second and a half before the player takes the sound, and that still starts without a wait. -/
theorem ready_starts_at_once (place loaded moved : Nat) (h : readyMs ≤ loaded - place) (hm : moved ≤ 1500) :
    serves (place + moved) loaded = true := by
  simp only [serves, decide_eq_true_eq]
  unfold readyMs at h
  unfold startMs
  omega

/-! ## 8. When the last episode's borrowed sound is looked for

  Not while the film itself still has little there: both would wait. Milliseconds. `left`: of the film, from where it is.
  `loading`: false when the film's buffer is full, or all of it is there. `played`: since it started. -/

def resumeBufferMs : Nat := 5000
def resumeWaitMs : Nat := 30000

def mayResume (video ahead left : Nat) (loading playing : Bool) (played : Nat) : Bool :=
  decide (0 < video) && playing && (decide (min resumeBufferMs left ≤ ahead) || !loading || decide (resumeWaitMs ≤ played))

/-- The length is what tells a copy that lines up from one that doesn't (`sameLength`). -/
theorem not_before_the_length (ahead left : Nat) (loading playing : Bool) (played : Nat) :
    mayResume 0 ahead left loading playing played = false := by simp [mayResume]

theorem film_first (video ahead left played : Nat) (playing : Bool) (h : ahead < min resumeBufferMs left) (hp : played < resumeWaitMs) :
    mayResume video ahead left true playing played = false := by
  simp [mayResume, Nat.not_le.mpr h, Nat.not_le.mpr hp]

/-- It always comes: a short film, the end of one, a small phone's full buffer, a line that never gets far ahead. -/
theorem always_comes (video ahead left played : Nat) (loading : Bool) (hv : 0 < video)
    (h : left ≤ ahead ∨ loading = false ∨ resumeWaitMs ≤ played) : mayResume video ahead left loading true played = true := by
  rcases h with h | h | h
  · have : min resumeBufferMs left ≤ ahead := by omega
    simp [mayResume, hv, this]
  · simp [mayResume, hv, h]
  · simp [mayResume, hv, h]

/-! When the player goes down with it. Two ways: the player says it can't go on (`itsFault`), or the whole app closes
  (`wentDown`, looked at the next time: it was marked as playing, and the app's last end was a crash). Either way the film has its own
  sound to go on with, so a borrowed one costs the viewer their film once at most. -/

/-- `renderer`: what failed is what plays a track, and `sound`: that track is a sound. `unexpected`: the player doesn't say what. -/
def itsFault (borrowedPlays renderer sound unexpected : Bool) : Bool := borrowedPlays && ((renderer && sound) || unexpected)

def wentDown (marked crashedSince : Bool) : Bool := marked && crashedSince

def comesBack (saved has down : Bool) : Bool := saved && !has && !down

/-- A film that fails with its own sound on, or for its picture, fails as it did before there was any borrowing. -/
theorem films_own_failure_stays (r s u : Bool) : itsFault false r s u = false ∧ itsFault true true false false = false := by
  simp [itsFault]

/-- After `itsFault` the video's own sound plays, which is never at fault itself: there's no second round. -/
theorem fails_with_it_once (p : Player) (t : Nat) (r s u : Bool) (h : p.sound = .borrowed t) :
    itsFault (decide ((step p (.lost t)).sound ≠ .own)) r s u = false := by simp [itsFault, step, h]

theorem not_back_after_a_crash (saved has : Bool) : comesBack saved has (wentDown true true) = false := by simp [comesBack, wentDown]

/-- Closed by the viewer or by the phone, with the sound still marked: it comes back as ever. -/
theorem back_after_any_other_end (marked : Bool) : comesBack true false (wentDown marked false) = true := by simp [comesBack, wentDown]

/-! Before it's borrowed at all (`BorrowRules.opens`): the player only sees a stand-in's format when it chooses, so what a decoder and the
  phone's sound output need of the real one is asked here. A copy that can't be opened is passed over like one without the language. -/

/-- `needsSetup`: its decoder takes a setup from the file's header, `setup`: which is there. `out`: the phone's sound output takes that
    many channels at that rate (or the header doesn't say, and the decoder will). -/
def opens (compiled needsSetup setup out : Bool) : Bool := compiled && (!needsSetup || setup) && out

theorem opens_only_what_plays (c n s o : Bool) (h : opens c n s o = true) : c = true ∧ (n = true → s = true) ∧ o = true := by
  cases c <;> cases n <;> cases s <;> cases o <;> simp_all [opens]

/-- The piece of sound that is compared with the video's (`BorrowTrack.window`) ends no earlier than it begins, in whatever order a file's
    times are: its end is looked for from its beginning on, and the last sample is one. -/
theorem window_has_an_end (time : Nat → Nat) (n first till : Nat) (hf : first < n) (hl : till ≤ time (n - 1)) :
    ∃ last, first ≤ last ∧ last < n ∧ till ≤ time last := ⟨n - 1, by omega, by omega, hl⟩

/-! When it's given up (`BorrowRules.givenUp`). A host that says no is lost at once. One that can't be reached any more says
  nothing: it's asked again and again, so a clock decides. All in milliseconds; [silent] counts for as long as the sound has
  nothing to play, whatever state the player says it's in.

  [mixed]: on the phone the video's own sound is heard meanwhile, so nothing stands still. Without a spare it may take a minute then: the
  sound comes back by itself once enough is loaded (`BorrowMixSpec.lean` section 11). With one there's no reason to go through that
  again: it's tried when the sound ran out twice within a minute ([falls]), when nothing came for a while and little is left
  ([thin]), before anything is heard of it, or when it ran out and the video's own is heard for that long ([out]) (`triesSpare`). -/

def starvedMs : Nat := 10000
def mixedStarvedMs : Nat := 60000
def unreachableMs : Nat := 6000
def spareAheadMs : Nat := 20000
def fallsMost : Nat := 2
def thinMs : Nat := 3000
def littleMs : Nat := 6000

structure Trouble where
  silent : Nat := 0
  unreachable : Nat := 0
  ahead : Nat := 0
  spare : Bool := false
  mixed : Bool := false
  falls : Nat := 0
  thin : Nat := 0
  out : Nat := 0

def patience (t : Trouble) : Nat := if t.mixed && !t.spare then mixedStarvedMs else starvedMs

def givenUp (t : Trouble) : Bool :=
  decide (patience t ≤ t.silent) || (t.spare && decide (unreachableMs ≤ t.unreachable) && decide (t.ahead < spareAheadMs))

def triesSpare (t : Trouble) : Bool :=
  t.spare && t.mixed && (decide (fallsMost ≤ t.falls) || decide (thinMs ≤ t.thin) || decide (thinMs ≤ t.out))

/-- The video never stands still for longer than ten seconds, whatever else is so. -/
theorem silence_ends (t : Trouble) (hm : t.mixed = false) (h : starvedMs ≤ t.silent) : givenUp t = true := by
  simp [givenUp, patience, hm, h]

/-- Mixed in, the other language is waited for no longer than a minute. -/
theorem waiting_ends (t : Trouble) (h : mixedStarvedMs ≤ t.silent) : givenUp t = true := by
  have h2 : starvedMs ≤ t.silent := by unfold mixedStarvedMs at h; unfold starvedMs; omega
  simp only [givenUp, patience]
  split <;> simp [h, h2]

/-- With a spare it doesn't come to a silence: a dead host is left with sound still to play. -/
theorem spare_before_silence (t : Trouble) (hs : t.spare = true) (hu : unreachableMs ≤ t.unreachable) (ha : t.ahead < spareAheadMs) :
    givenUp t = true := by simp [givenUp, hs, hu, ha]

/-- It ran out twice: the spare is tried, however quickly it recovered each time. -/
theorem not_a_third_time (t : Trouble) (hs : t.spare = true) (hm : t.mixed = true) (h : fallsMost ≤ t.falls) : triesSpare t = true := by
  simp [triesSpare, hs, hm, h]

/-- With a spare nobody hears the video's own for longer than three seconds before something is done about it. -/
theorem not_left_waiting (t : Trouble) (hs : t.spare = true) (hm : t.mixed = true) (h : thinMs ≤ t.out) : triesSpare t = true := by
  simp [triesSpare, hs, hm, h]

/-- A TV and a sound the player reads itself go on as before. -/
theorem only_when_mixed (t : Trouble) (h : t.mixed = false) : triesSpare t = false := by simp [triesSpare, h]

inductive Next | stay | spare | own deriving DecidableEq

/-- What plays after that. `had`: the spare could be opened. `goesOn`: the one that plays hasn't been lost for good meanwhile. -/
def after (t : Trouble) (had goesOn : Bool) : Next :=
  if givenUp t then (if t.spare && had then .spare else .own)
  else if triesSpare t then (if had then .spare else if goesOn then .stay else .own)
  else .stay

/-- Trying the spare early never costs the viewer a sound that still plays. -/
theorem trying_costs_nothing (t : Trouble) (h : givenUp t = false) (had : Bool) : after t had true ≠ .own := by
  unfold after; rw [h]; cases triesSpare t <;> cases had <;> simp

/-- And it's tried once: there's only one. -/
theorem tried_once (t : Trouble) : triesSpare { t with spare := false } = false := by simp [triesSpare]

/-- A host that answers is kept, and so is one that only failed for a moment or while there's plenty loaded. -/
theorem kept_while_it_can (t : Trouble) (hs : t.silent < starvedMs) (hf : t.falls < fallsMost) (ht : t.thin < thinMs) (ho : t.out < thinMs)
    (h : t.unreachable < unreachableMs ∨ spareAheadMs ≤ t.ahead) (had goesOn : Bool) : after t had goesOn = .stay := by
  have h1 : ¬ patience t ≤ t.silent := by unfold patience; unfold starvedMs at *; unfold mixedStarvedMs; split <;> omega
  have h2 : ¬ fallsMost ≤ t.falls := by omega
  have h3 : ¬ thinMs ≤ t.thin := by omega
  have h5 : ¬ thinMs ≤ t.out := by omega
  rcases h with h | h
  · have h4 : ¬ unreachableMs ≤ t.unreachable := by omega
    simp [after, triesSpare, givenUp, h1, h2, h3, h4, h5]
  · have h4 : ¬ t.ahead < spareAheadMs := by omega
    simp [after, triesSpare, givenUp, h1, h2, h3, h4, h5]

/-- Without a spare a sound is never given up for running out: it's all there is of that language. -/
theorem kept_without_a_spare (t : Trouble) (hs : t.spare = false) (hm : t.mixed = true) (h : t.silent < mixedStarvedMs) :
    givenUp t = false := by
  simp [givenUp, patience, hs, hm]; omega

/-- For how long nothing came in with little left. Each look: `ahead` is there now, `before` at the last one. A film that needs the
    line itself holds the sound back on purpose, so that doesn't count. `had`: there was enough once since the start or the last jump. -/
def thinNext (had : Bool) (ahead before film thin tick : Nat) : Nat :=
  if had = true ∧ ahead < littleMs ∧ 0 < ahead ∧ ahead < before ∧ filmLowMs ≤ film then thin + tick else 0

theorem not_while_it_begins (ahead before film thin tick : Nat) : thinNext false ahead before film thin tick = 0 := by simp [thinNext]

theorem anything_that_comes_counts_anew (had : Bool) (ahead before film thin tick : Nat) (h : before ≤ ahead) : thinNext had ahead before film thin tick = 0 := by
  unfold thinNext; rw [ite_eq_right]; omega

theorem not_with_plenty (had : Bool) (ahead before film thin tick : Nat) (h : littleMs ≤ ahead) : thinNext had ahead before film thin tick = 0 := by
  unfold thinNext; rw [ite_eq_right]; omega

theorem the_film_comes_first (had : Bool) (ahead before film thin tick : Nat) (h : film < filmLowMs) : thinNext had ahead before film thin tick = 0 := by
  unfold thinNext; rw [ite_eq_right]; omega

/-! ## 8. Small MKVs from single-piece hosts

  A server that answers multi-range probes with only one piece can still lend sound from a small MKV (total bitrate at most
  5 Mb/s), read sequentially from one open stream. MP4 is never allowed. It ranks strictly below every multipart copy, only
  runs when the measured line clearly fits both the film and the donor (70% cap), pauses at 30 s ahead, resumes below 15 s, and is given up when the film loses to it after all. -/

def smallMkvMaxBps : Nat := 5000000
def seqCapMs : Nat := 30000
def seqResumeMs : Nat := 15000

/-- Extended fit rule matching `BorrowRules.fits`. -/
def fitsC4 (video : Nat) (opened spoken : Bool) (length : Nat) (pieces isMkv sequentialOnly : Bool) (totalBps : Nat) : Bool :=
  opened && spoken && sameLength video length &&
    (pieces || (isMkv && sequentialOnly && decide (0 < totalBps) && decide (totalBps ≤ smallMkvMaxBps)))

theorem seq_only_small_mkv (video : Nat) (opened spoken : Bool) (length : Nat) (isMkv sequentialOnly : Bool) (totalBps : Nat)
    (h : fitsC4 video opened spoken length false isMkv sequentialOnly totalBps = true) :
    isMkv = true ∧ sequentialOnly = true ∧ 0 < totalBps ∧ totalBps ≤ smallMkvMaxBps := by
  simp [fitsC4] at h
  exact ⟨h.2.1.1.1, h.2.1.1.2, h.2.1.2, h.2.2⟩

theorem mp4_never_seq (video : Nat) (opened spoken : Bool) (length : Nat) (sequentialOnly : Bool) (totalBps : Nat) :
    fitsC4 video opened spoken length false false sequentialOnly totalBps = false := by
  simp [fitsC4]

theorem unknown_bps_never_seq (video : Nat) (opened spoken : Bool) (length : Nat) (isMkv sequentialOnly : Bool) :
    fitsC4 video opened spoken length false isMkv sequentialOnly 0 = false := by
  simp [fitsC4]

theorem large_mkv_never_seq (video : Nat) (opened spoken : Bool) (length : Nat) (isMkv sequentialOnly : Bool) (totalBps : Nat)
    (h : smallMkvMaxBps < totalBps) :
    fitsC4 video opened spoken length false isMkv sequentialOnly totalBps = false := by
  have hn : ¬ totalBps ≤ smallMkvMaxBps := by omega
  simp [fitsC4, hn]

/-- Ranking key with `sequentialOnly` strictly first so every multipart donor beats every sequential donor. -/
structure CandidateC4 extends Candidate where
  sequentialOnly : Bool := false
  deriving DecidableEq

def keyC4 (c : CandidateC4) : List Nat := (if c.sequentialOnly then 1 else 0) :: key c.toCandidate

theorem seq_ranks_below_multipart (a b : CandidateC4) (ha : a.sequentialOnly = false) (hb : b.sequentialOnly = true) :
    less (keyC4 a) (keyC4 b) = true ∧ less (keyC4 b) (keyC4 a) = false := by
  simp [keyC4, ha, hb, less]

/-- Combined film + sequential donor rate must stay within 70% of the measured line; unknown rates fail closed. -/
def hasSeqHeadroom (lineBps filmBps donorBps : Nat) : Bool :=
  decide (0 < lineBps) && decide (0 < filmBps) && decide (0 < donorBps) &&
    decide (donorBps ≤ smallMkvMaxBps) &&
    decide ((filmBps + donorBps) * 10 ≤ lineBps * 7)

theorem seq_headroom_required (lineBps filmBps donorBps : Nat) (h : hasSeqHeadroom lineBps filmBps donorBps = true) :
    0 < lineBps ∧ 0 < filmBps ∧ 0 < donorBps ∧ donorBps ≤ smallMkvMaxBps ∧ (filmBps + donorBps) * 10 ≤ lineBps * 7 := by
  simp [hasSeqHeadroom] at h
  exact ⟨h.1.1.1.1, h.1.1.1.2, h.1.1.2, h.1.2, h.2⟩

theorem unknown_line_refuses_seq (filmBps donorBps : Nat) : hasSeqHeadroom 0 filmBps donorBps = false := by
  simp [hasSeqHeadroom]

/-- Whether a file read whole waits (`seqNextPaused`). It brings its picture along: a film with little loaded gets the line as
  soon as the sound can play. -/
def seqStopMs (filmBufMs : Nat) : Nat := if filmBufMs < filmLowMs then readyMarginMs else seqCapMs
def seqAgainMs (filmBufMs : Nat) : Nat := if filmBufMs < filmLowMs then readyMs else seqResumeMs

def seqNextPaused (paused : Bool) (aheadMs filmBufMs : Nat) : Bool :=
  decide (seqStopMs filmBufMs ≤ aheadMs) || (paused && decide (seqAgainMs filmBufMs ≤ aheadMs))

theorem seq_pauses_at_cap (paused : Bool) (aheadMs filmBufMs : Nat) (h : seqCapMs ≤ aheadMs) :
    seqNextPaused paused aheadMs filmBufMs = true := by
  have : seqStopMs filmBufMs ≤ aheadMs := by
    unfold seqStopMs readyMarginMs; unfold seqCapMs at *; split <;> omega
  simp [seqNextPaused, this]

theorem seq_thin_film_gets_line (paused : Bool) (aheadMs filmBufMs : Nat)
    (hf : filmBufMs < filmLowMs) (ha : readyMarginMs ≤ aheadMs) :
    seqNextPaused paused aheadMs filmBufMs = true := by
  simp [seqNextPaused, seqStopMs, hf, ha]

/-- Once it waits it goes on waiting until there's at least two seconds less sound: no request for every bit of sound. -/
theorem seq_waits_through_the_gap (aheadMs filmBufMs : Nat) (h : seqAgainMs filmBufMs ≤ aheadMs) :
    seqNextPaused true aheadMs filmBufMs = true := by
  simp [seqNextPaused, h]

theorem seq_gap (filmBufMs : Nat) : seqAgainMs filmBufMs + 2000 ≤ seqStopMs filmBufMs := by
  unfold seqAgainMs seqStopMs readyMs readyMarginMs seqResumeMs seqCapMs; split <;> omega

/-- The sound itself never waits for the film: with less than what starts it, it's read. -/
theorem seq_reads_when_needed (paused : Bool) (aheadMs filmBufMs : Nat) (h : aheadMs < readyMs) :
    seqNextPaused paused aheadMs filmBufMs = false := by
  have h1 : ¬ seqStopMs filmBufMs ≤ aheadMs := by
    unfold seqStopMs readyMarginMs seqCapMs; unfold readyMs at h; split <;> omega
  have h2 : ¬ seqAgainMs filmBufMs ≤ aheadMs := by
    unfold seqAgainMs seqResumeMs; unfold readyMs at *; split <;> omega
  simp [seqNextPaused, h1, h2]

/-! The line was measured once, before the copy was taken. `BorrowFilmWatch` looks at the film from then on: with little of it
  loaded and nothing gained for `filmLosesMs`, the file read whole is given up. -/

def filmLosesMs : Nat := 6000
def filmJumpedMs : Nat := 2000

/-- The most video there was since `since`, and how much there was last; `none`: nothing to watch. -/
structure FilmWatch where
  most : Nat
  last : Nat
  since : Nat

def filmStep (w : Option FilmWatch) (now buf : Nat) : Option FilmWatch × Bool :=
  if filmLowMs ≤ buf then (none, false)
  else
    let n : FilmWatch := match w with
      | none => ⟨buf, buf, now⟩
      | some w => if w.most < buf ∨ buf + filmJumpedMs < w.last then ⟨buf, buf, now⟩ else { w with last := buf }
    (some n, decide (n.since + filmLosesMs ≤ now))

theorem enough_film_is_never_losing (w : Option FilmWatch) (now buf : Nat) (h : filmLowMs ≤ buf) :
    (filmStep w now buf).2 = false := by simp [filmStep, h]

/-- A film that gains isn't losing, however little of it there is: after a jump, or at its start. -/
theorem a_gaining_film_is_never_losing (w : FilmWatch) (now buf : Nat) (h : w.most < buf) :
    (filmStep (some w) now buf).2 = false := by
  unfold filmStep
  split
  · rfl
  · simp [h, filmLosesMs]

theorem a_jump_begins_anew (w : FilmWatch) (now buf : Nat) (h : buf + filmJumpedMs < w.last) :
    (filmStep (some w) now buf).2 = false := by
  unfold filmStep
  split
  · rfl
  · simp [h, filmLosesMs]

/-- One look at a film with little loaded that gained nothing. -/
def losingLook (w : FilmWatch) (buf : Nat) : Prop := buf < filmLowMs ∧ buf ≤ w.most ∧ w.last ≤ buf + filmJumpedMs

theorem losing_look_keeps_the_clock (w : FilmWatch) (now buf : Nat) (h : losingLook w buf) :
    filmStep (some w) now buf = (some { w with last := buf }, decide (w.since + filmLosesMs ≤ now)) := by
  obtain ⟨h1, h2, h3⟩ := h
  have a : ¬ filmLowMs ≤ buf := by omega
  have b : ¬ (w.most < buf ∨ buf + filmJumpedMs < w.last) := by omega
  simp [filmStep, a, b]

/-- Every look in a row was such a one. -/
def losingLooks : FilmWatch → List (Nat × Nat) → Prop
  | _, [] => True
  | w, (_, buf) :: rest => losingLook w buf ∧ losingLooks { w with last := buf } rest

def filmRun : FilmWatch → List (Nat × Nat) → FilmWatch
  | w, [] => w
  | w, (now, buf) :: rest => match (filmStep (some w) now buf).1 with
    | some n => filmRun n rest
    | none => filmRun w rest

theorem losing_run_keeps_the_clock (looks : List (Nat × Nat)) : ∀ (w : FilmWatch), losingLooks w looks →
    (filmRun w looks).since = w.since ∧ (filmRun w looks).most = w.most := by
  induction looks with
  | nil => intro w _; exact ⟨rfl, rfl⟩
  | cons l rest ih =>
    intro w h
    obtain ⟨now, buf⟩ := l
    have hk := losing_look_keeps_the_clock w now buf h.1
    have := ih { w with last := buf } h.2
    simpa [filmRun, hk] using this

/-- However often it was looked at in between: `filmLosesMs` without a gain and it's given up. -/
theorem a_losing_film_gets_the_line (w : FilmWatch) (looks : List (Nat × Nat)) (now buf : Nat)
    (h : losingLooks w looks) (hl : losingLook (filmRun w looks) buf) (ht : w.since + filmLosesMs ≤ now) :
    (filmStep (some (filmRun w looks)) now buf).2 = true := by
  rw [losing_look_keeps_the_clock _ now buf hl]
  simp [(losing_run_keeps_the_clock looks w h).1, ht]

/-! ## 9. Android TV: who decodes it, and its memory

  On Android TV, `DefaultAudioSink.supportsFormat` reports HDMI passthrough (AC-3, E-AC-3, Atmos, DTS) before
  `MediaCodecSelector` is consulted. So blocking a MIME type in the selector does not stop `MediaCodecAudioRenderer` from
  claiming a standby FFmpeg slot (`BORROW_FF_IDS`). Version 1 masks `BORROW_FF_IDS` off `MediaCodecAudioRenderer` directly,
  leaving the TV's own tracks untouched. In the web TV app nothing of it is made (`TvPlayerHooks.borrowed` is null). -/

inductive AudioRenderer | mediacodec | ffmpeg | none deriving DecidableEq

/-- `FORMAT_HANDLED` is 4, `FORMAT_UNSUPPORTED_TYPE` is 0. -/
def mediaCodecSupport (isBorrowFfSlot sinkSupports codecSupports : Bool) : Nat :=
  if isBorrowFfSlot then 0 else if sinkSupports || codecSupports then 4 else 0

def ffmpegSupport (ffmpegCompiled pcmSinkSupports : Bool) : Nat :=
  if ffmpegCompiled && pcmSinkSupports then 4 else 0

/-- `MappingTrackSelector.findRenderer` with `EXTENSION_RENDERER_MODE_ON` (`MediaCodecAudioRenderer` precedes `FfmpegAudioRenderer`). -/
def pickRenderer (mc ff : Nat) : AudioRenderer :=
  if mc ≥ ff && mc > 0 then .mediacodec else if ff > mc then .ffmpeg else .none

/-- `BORROW_FF_IDS` can never be stolen by `MediaCodecAudioRenderer`, even when the sink says yes to everything. -/
theorem ff_slot_never_on_mediacodec (sinkSupports codecSupports ffmpegCompiled pcmSinkSupports : Bool) :
    pickRenderer (mediaCodecSupport true sinkSupports codecSupports) (ffmpegSupport ffmpegCompiled pcmSinkSupports) ≠ .mediacodec := by
  cases ffmpegCompiled <;> cases pcmSinkSupports <;> simp [mediaCodecSupport, ffmpegSupport, pickRenderer]

/-- Whenever FFmpeg supports the slot's dummy format and PCM output, `BORROW_FF_IDS` binds to `FfmpegAudioRenderer`. -/
theorem ff_slot_picks_ffmpeg_when_available (sinkSupports codecSupports : Bool) :
    pickRenderer (mediaCodecSupport true sinkSupports codecSupports) (ffmpegSupport true true) = .ffmpeg := by
  simp [mediaCodecSupport, ffmpegSupport, pickRenderer]

/-- The TV's own audio tracks (passthrough and hardware decoders) keep the exact same MediaCodec support as before. -/
theorem own_track_keeps_mediacodec (sinkSupports codecSupports : Bool) :
    mediaCodecSupport false sinkSupports codecSupports = if sinkSupports || codecSupports then 4 else 0 := rfl

/-! ### A TV's memory

  `BorrowRules.tvLimits` and `tvHeld`, in KiB. A box is small when it has little memory (`tvWeak`) or its app gets less than 384 MiB.
  What is counted is what the code can hold at once at its worst: the language that plays goes on while another one's copies are opened. -/

def mib : Nat := 1024

structure TvCaps where
  atOnce : Nat
  mp4Index : Nat
  mkvPart : Nat
  /-- samples of one track of an MP4 -/
  samples : Nat
  lot : Nat
  behind : Nat
  room : Nat
  deriving DecidableEq

def smallBox (weak : Bool) (heap : Nat) : Bool := weak || decide (heap < 384 * mib)

/-- `behindBudgetBytes` says 3 MiB for just the boxes that are small here. -/
def tvCaps (small : Bool) : TvCaps :=
  if small then ⟨2, 8 * mib, 3 * mib, 450000, 8 * mib, 3 * mib, 72 * mib⟩
  else ⟨4, 8 * mib, 3 * mib, 1000000, 16 * mib, 12 * mib, 160 * mib⟩

/-- A track's table of an MP4: 20 bytes a sample (where, how long, when). -/
def table (c : TvCaps) : Nat := c.samples * 20 / 1024

/-- Taking an MP4's index apart: a file with one track for the player's own reader, and either that reader's 24 bytes a sample or our
  20. -/
def takeMp4 (c : TvCaps) : Nat := c.mp4Index + c.samples * 24 / 1024

/-- Taking an MKV's list apart, on top of the list: each place takes at least 17 bytes there, 32 as a part of it, 80 while they're put in
  order and 16 at the end. -/
def takeMkv (c : TvCaps) : Nat := c.mkvPart * 128 / 17

/-- Every copy that may be held has its index there (the last ones as they came), and one at a time is taken apart (`INDEX`). -/
def opening (c : TvCaps) : Nat :=
  (c.atOnce - 1) * max c.mp4Index c.mkvPart + max (c.mp4Index + takeMp4 c) (c.mkvPart + takeMkv c)

/-- The most sound ahead: more is loaded below half a lot, a lot at a time, and the last stretch isn't cut (`BorrowTvLotsTest`). -/
def tvAhead (c : TvCaps) : Nat := c.lot + c.lot / 2 + mib

/-- The sound there is: ahead, what's behind with the slack of `trimSlackBytes`, a round on its way (a quarter of a lot, as
  it came and cut in pieces), and the tables of the copy and its spare. -/
def playing (c : TvCaps) : Nat := tvAhead c + (c.behind + 256) + 2 * (c.lot / 4) + 2 * table c

def tvWorst (c : TvCaps) : Nat := opening c + playing c

theorem tv_worst_fits (small : Bool) : tvWorst (tvCaps small) ≤ (tvCaps small).room := by
  cases small <;> decide

/-- `room` of `tvLimits`: [held] is the film's buffer, its own sound kept aside, the pictures and the app. -/
def tvRoom (small : Bool) (heap held : Nat) : Bool := decide (held + (tvCaps small).room ≤ heap)

/-- Where it's offered, all of it fits beside the film at once. -/
theorem offered_only_with_room (small : Bool) (heap held : Nat) (h : tvRoom small heap held = true) :
    held + tvWorst (tvCaps small) ≤ heap := by
  have := tv_worst_fits small
  simp [tvRoom] at h
  omega

/-- `tvHeld`: `veraTvBufferBytes`, the two budgets of `VeraOwnText` and `pictureMemory`. -/
def tvHeld (lowRam weak : Bool) (heap : Nat) : Nat :=
  max (32 * mib) (min (heap / 4) (if lowRam then 64 * mib else 96 * mib)) +
    (if lowRam then 0 else min (12 * mib) (heap / 16) + min (16 * mib) (heap / 12)) +
    (if weak then min (40 * mib) (heap / 8) else min (80 * mib) (heap / 6)) + 20 * mib

/-- An app with 192 MiB on a weak box has it, one with 128 doesn't, and every box that isn't small does. -/
theorem weak_192 (lowRam : Bool) : tvRoom true (192 * mib) (tvHeld lowRam true (192 * mib)) = true := by cases lowRam <;> decide
theorem weak_128 (lowRam : Bool) : tvRoom true (128 * mib) (tvHeld lowRam true (128 * mib)) = false := by cases lowRam <;> decide
theorem large_always (heap : Nat) (h : smallBox false heap = false) : tvRoom false heap (tvHeld false false heap) = true := by
  have big : 384 * 1024 ≤ heap := by
    have := of_decide_eq_false (by simpa [smallBox] using h : decide (heap < 384 * mib) = false)
    simp only [mib] at this
    omega
  simp [tvRoom, tvHeld, tvCaps, mib]
  omega

/-! Which copies get their turn (`BorrowPool`): `fits` says for each whether it's one that can be used. At most `atOnce` are held, and one
  that's no good makes room for the next, so a good copy is never passed over because two bad ones came first. -/

/-- How many are opened: from the front, until `atOnce` of them fit. -/
def opened : Nat → List Bool → Nat
  | 0, _ => 0
  | _, [] => 0
  | n + 1, true :: rest => opened n rest + 1
  | n + 1, false :: rest => opened (n + 1) rest + 1

theorem held_at_most (atOnce : Nat) (fits : List Bool) : ((fits.take (opened atOnce fits)).filter id).length ≤ atOnce := by
  induction fits generalizing atOnce with
  | nil => cases atOnce <;> simp [opened]
  | cons f rest ih =>
    cases atOnce with
    | zero => simp [opened]
    | succ n =>
      cases f
      · simpa [opened] using ih (n + 1)
      · simpa [opened] using ih n

theorem bad_ones_dont_hide_a_good_one (atOnce : Nat) (h : 0 < atOnce) (bad : Nat) (rest : List Bool) :
    bad < opened atOnce (List.replicate bad false ++ true :: rest) := by
  obtain ⟨n, rfl⟩ : ∃ n, atOnce = n + 1 := ⟨atOnce - 1, by omega⟩
  induction bad with
  | zero => simp [opened]
  | succ k ih => simpa [List.replicate_succ, opened] using ih

/-! Who hears the sound output: each renderer says so as it's made, and the last one is heard. -/

def heardBy (made : List AudioRenderer) : Option AudioRenderer := made.getLast?

/-- Ours is made where Media3 made its own, before FFmpeg's: the same one is heard as without it. -/
theorem same_one_hears : heardBy [.mediacodec, .mediacodec, .ffmpeg] = heardBy [.mediacodec, .ffmpeg] := rfl

/-- Made after them all, it would have been another one. -/
theorem made_last_changes_it : heardBy [.mediacodec, .ffmpeg, .mediacodec] ≠ heardBy [.mediacodec, .ffmpeg] := by decide

/-! ## 10. Matching subtitles from the borrowed copy

  When the borrowed copy also carries a full text subtitle track in the borrowed language (on the phone, where the TV's
  fixed memory budget is not in effect), it is read alongside the borrowed audio and offered through a standby text slot
  while that borrowed audio plays. Bitmap subtitles, signs-only tracks, and other languages are skipped, and the borrowed
  subtitle disappears as soon as playback returns to the video's own sound or the borrowed audio is lost. -/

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

/-- While the borrowed audio's standby subtitle slot is active, hide the duplicate *From another copy* row for the
    same copy and track (unless the viewer already has that row selected). -/
def hideCopyRow (slotActive sameCopy sameTrack rowSelected : Bool) : Bool :=
  slotActive && sameCopy && sameTrack && !rowSelected

theorem duplicate_row_hidden_when_slot_active :
    hideCopyRow true true true false = true := rfl

theorem copy_row_kept_when_slot_inactive (sameCopy sameTrack rowSelected : Bool) :
    hideCopyRow false sameCopy sameTrack rowSelected = false := by
  simp [hideCopyRow]

theorem different_copy_or_track_never_hidden (slotActive rowSelected : Bool) :
    hideCopyRow slotActive false true rowSelected = false ∧
    hideCopyRow slotActive true false rowSelected = false := by
  simp [hideCopyRow]

theorem selected_copy_row_never_hidden (slotActive sameCopy sameTrack : Bool) :
    hideCopyRow slotActive sameCopy sameTrack true = false := by
  simp [hideCopyRow]

/-- Lines from the borrowed copy share the borrowed audio's timing shift (`audioLaterUs`, positive = later),
    on top of the viewer's own subtitle delay (`subDelayUs`). -/
def subCueVideoTime (fileTimeUs audioLaterUs subDelayUs : Int) : Int :=
  fileTimeUs + audioLaterUs + subDelayUs

/-- Shifting borrowed sound by `delta` moves its lines by the exact same `delta`. -/
theorem sub_moves_with_borrowed_audio (t later subDelay delta : Int) :
    subCueVideoTime t (later + delta) subDelay = subCueVideoTime t later subDelay + delta := by
  simp [subCueVideoTime]; omega

/-- Shifting borrowed audio and shifting back restores the exact original time. -/
theorem sub_shift_roundtrip (t later subDelay : Int) :
    subCueVideoTime t (later - later) subDelay = subCueVideoTime t 0 subDelay := by
  simp [subCueVideoTime]

/-- On TV, keeping a single own audio track in `VeraAudioTracks` when borrowed audio is active uses the
    exact `defaultAudioBudget + defaultActiveAudioBudget` already reserved in `tvHeld`, so §9's bound stays intact. -/
def tvRequireMultipleAudio (isTv borrowPossible : Bool) : Bool := isTv && !borrowPossible

theorem tv_with_borrow_keeps_single_own_track :
    tvRequireMultipleAudio true true = false ∧ tvRequireMultipleAudio true false = true := ⟨rfl, rfl⟩

/-- On failover to a spare copy that also carries a matching subtitle, an active borrowed subtitle stays on
    (re-targeted to the spare's slot). When switching languages or returning to the video's own sound (or on
    failover without a spare sub), fall back to the best available subtitle in the same language rather than
    turning subtitles off. -/
inductive TextAction | keepSpare | fallbackSameLang | leaveAlone deriving DecidableEq

def playTextAction (borrowSubSelected isFailover spareHasSub : Bool) : TextAction :=
  if !borrowSubSelected then .leaveAlone
  else if isFailover && spareHasSub then .keepSpare
  else .fallbackSameLang

theorem failover_with_spare_sub_keeps_subtitles :
    playTextAction true true true = .keepSpare := rfl

theorem non_borrow_sub_untouched (isFailover spareHasSub : Bool) :
    playTextAction false isFailover spareHasSub = .leaveAlone := rfl

theorem switch_language_or_missing_spare_falls_back (spareHasSub : Bool) :
    playTextAction true false spareHasSub = .fallbackSameLang ∧
    playTextAction true true false = .fallbackSameLang := ⟨rfl, rfl⟩

/-! ## 11. The iPhone app (`BorrowRules.swift`)

It has no stream that stays open: `whole` there is one bounded stretch of the file (4 MB at most), and what is read next is
asked again after each. `left` is the host's bucket, `filmBufMs` how much of the video itself is loaded. -/

namespace Phone

inductive Read | whole | round | widen | rest deriving DecidableEq

def wholeBelow (left filmBufMs : Nat) : Nat :=
  if filmBufMs < filmLowMs then readyMs else if left < reserve then frontMs else readyMarginMs

/-- `none`: the film has so much loaded that the sound never has to give way. -/
def restAt (filmBufMs : Nat) : Option Nat :=
  if filmBufMs < filmEmptyMs then some readyMarginMs else if filmBufMs < filmLowMs then some frontMs else none

def givesWay (ahead filmBufMs : Nat) : Bool :=
  match restAt filmBufMs with
  | some most => decide (most ≤ ahead)
  | none => false

def next (ahead low left open_ : Nat) (more : Bool) (filmBufMs : Nat) : Read :=
  if ahead < wholeBelow left filmBufMs then
    if 0 < open_ then .whole else if more then .widen else .rest
  else if 0 < open_ then
    if left < reserve ∨ givesWay ahead filmBufMs = true then .rest else .round
  else if more = true ∧ ahead < low then .widen
  else .rest

/-- Whole stretches are for the start, and for a host that is nearly out of requests. -/
theorem whole_only_when_short (ahead low left open_ : Nat) (more : Bool) (filmBufMs : Nat)
    (h : next ahead low left open_ more filmBufMs = .whole) :
    ahead < readyMarginMs ∨ (left < reserve ∧ ahead < frontMs) := by
  unfold next at h
  split at h
  · next hw =>
    unfold wholeBelow at hw
    split at hw
    · left; simp only [readyMs, readyMarginMs] at *; omega
    · split at hw
      · next hl => exact Or.inr ⟨hl, hw⟩
      · exact Or.inl hw
  · split at h
    · split at h <;> simp at h
    · split at h <;> simp at h

/-- With little of the film loaded the sound takes the whole line only until it can be heard. -/
theorem thin_film_whole_until_ready (ahead low left open_ : Nat) (more : Bool) (filmBufMs : Nat)
    (hf : filmBufMs < filmLowMs) (ha : readyMs ≤ ahead) : next ahead low left open_ more filmBufMs ≠ .whole := by
  have hw : ¬ ahead < wholeBelow left filmBufMs := by simp only [wholeBelow, hf, ite_true]; omega
  unfold next
  rw [ite_eq_right hw]
  split
  · split <;> simp
  · split <;> simp

/-- A film about to stop has the line to itself as soon as the sound has its margin, however much there is to finish. -/
theorem empty_film_first (ahead low left open_ : Nat) (more : Bool) (filmBufMs : Nat)
    (hf : filmBufMs < filmEmptyMs) (ha : readyMarginMs ≤ ahead) (ho : 0 < open_) :
    next ahead low left open_ more filmBufMs = .rest := by
  have hlow : filmBufMs < filmLowMs := by simp only [filmEmptyMs, filmLowMs] at *; omega
  have hw : ¬ ahead < wholeBelow left filmBufMs := by
    simp only [wholeBelow, hlow, ite_true, readyMs, readyMarginMs] at *; omega
  have hg : givesWay ahead filmBufMs = true := by simp [givesWay, restAt, hf, ha]
  unfold next
  rw [ite_eq_right hw, ite_eq_left ho, ite_eq_left (Or.inr hg)]

/-- A round of small requests never goes to a host that is nearly out of them. -/
theorem round_keeps_the_reserve (ahead low left open_ : Nat) (more : Bool) (filmBufMs : Nat)
    (h : next ahead low left open_ more filmBufMs = .round) : reserve ≤ left := by
  unfold next at h
  split at h
  · split at h
    · simp at h
    · split at h <;> simp at h
  · split at h
    · split at h
      · simp at h
      · next hn => exact Nat.le_of_not_lt fun hl => hn (Or.inl hl)
    · split at h <;> simp at h

/-- It never rests before the sound can be heard while there is something left to read. -/
theorem never_rests_before_ready (ahead low left open_ : Nat) (more : Bool) (filmBufMs : Nat)
    (ha : ahead < readyMs) (hm : 0 < open_ ∨ more = true) : next ahead low left open_ more filmBufMs ≠ .rest := by
  have hw : ahead < wholeBelow left filmBufMs := by
    unfold wholeBelow
    split
    · exact ha
    · split <;> (simp only [readyMs, frontMs, readyMarginMs] at *; omega)
  unfold next
  rw [ite_eq_left hw]
  split
  · simp
  · next ho =>
    have : more = true := hm.resolve_left ho
    simp [this]

/-- After a jump the player can still say where it was before. For five seconds a place more than five seconds from where it
    jumped to says nothing (microseconds, and milliseconds since the jump). -/
def staleAfterJump (place sought sinceMs : Nat) : Bool :=
  decide (sinceMs < 5000) && decide (5000000 < (place - sought) + (sought - place))

/-- Where it jumped to always counts, and so does whatever it says once the five seconds are over. -/
theorem jump_place_counts (sought sinceMs : Nat) : staleAfterJump sought sought sinceMs = false := by
  simp [staleAfterJump]

theorem place_counts_in_the_end (place sought sinceMs : Nat) (h : 5000 ≤ sinceMs) :
    staleAfterJump place sought sinceMs = false := by
  have : ¬ sinceMs < 5000 := by omega
  simp [staleAfterJump, this]

/-- The old place after a jump back says nothing: what was loaded for the new one isn't "long played". -/
theorem old_place_says_nothing (place sought sinceMs : Nat) (h : sinceMs < 5000) (hp : sought + 5000000 < place) :
    staleAfterJump place sought sinceMs = true := by
  have : 5000000 < (place - sought) + (sought - place) := by omega
  simp [staleAfterJump, h, this]

/-- A block that says it holds `count` sounds in `bytes` bytes, none of them empty, holds no more sounds than bytes. -/
theorem no_sound_of_nothing : ∀ lengths : List Nat, (∀ n ∈ lengths, 0 < n) → lengths.length ≤ lengths.sum
  | [], _ => by simp
  | n :: rest, h => by
    have hn : 0 < n := h n (by simp)
    have := no_sound_of_nothing rest fun m hm => h m (by simp [hm])
    simp only [List.length_cons, List.sum_cons]; omega

end Phone

end BorrowAudio
