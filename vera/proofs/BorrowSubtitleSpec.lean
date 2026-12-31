/- Subtitles and their fonts from another copy of the same episode or film (Android phone: BorrowSubtitles.kt,
   BorrowedSubtitles.kt, VeraLanguageMenu.kt, PlayerTrackController.kt, vera/playback/borrow-audio.js).
   Which tracks are offered and where they stand in the menu, when a request may go out (section 3), what becomes of
   a pick, and how much of an untrusted file is ever held. -/
namespace BorrowSubtitle

/-! ## 1. Supported codecs and offer eligibility -/

inductive Codec | srt | ass | ssa | webvtt | pgs | vobsub | dvb | other
  deriving DecidableEq

def isTextCodec : Codec → Bool
  | .srt | .ass | .ssa | .webvtt => true
  | .pgs | .vobsub | .dvb | .other => false

def needsFonts : Codec → Bool
  | .ass | .ssa => true
  | _ => false

theorem pgs_never_offered : isTextCodec .pgs = false := rfl
theorem vobsub_never_offered : isTextCodec .vobsub = false := rfl
theorem dvb_never_offered : isTextCodec .dvb = false := rfl

inductive Verdict | allow | deny | unavailable
  deriving DecidableEq

structure Candidate where
  codec : Codec
  indexed : Bool          -- Cues has CueTrack + CueRelativePosition (never cluster-walk)
  verdict : Verdict       -- live 18+ check
  web : Bool              -- plain HTTP(S), not torrent/HLS/DASH
  ready : Bool            -- cached at debrid service (or list doesn't mark cached)
  rightTitle : Bool       -- same title and episode
  cam : Bool
  durationMs : Nat        -- 0 means unknown
  deriving DecidableEq

def mayOffer (c : Candidate) : Bool :=
  isTextCodec c.codec &&
  c.indexed &&
  decide (c.verdict = .allow) &&
  c.web &&
  c.ready &&
  c.rightTitle &&
  !c.cam &&
  decide (0 < c.durationMs)

theorem unindexed_never_offered (c : Candidate) (h : c.indexed = false) :
    mayOffer c = false := by
  simp [mayOffer, h]

theorem unknown_length_never_offered (c : Candidate) (h : c.durationMs = 0) :
    mayOffer c = false := by
  simp [mayOffer, h]

theorem uncached_never_offered (c : Candidate) (h : c.ready = false) :
    mayOffer c = false := by
  simp [mayOffer, h]

theorem denied_never_offered (c : Candidate) (h : c.verdict ≠ .allow) :
    mayOffer c = false := by
  simp [mayOffer, h]

theorem bitmap_never_offered (c : Candidate) (h : isTextCodec c.codec = false) :
    mayOffer c = false := by
  simp [mayOffer, h]

/-! ## 2. Source kinds (SavedSubtitles backward compatibility) and menu rank -/

inductive Source | inFile | withStream | fromAddon | fromOtherCopy
  deriving DecidableEq

/-- Existing saved-pref indices (0, 1, 2) must stay unchanged; fromOtherCopy appends at 3. -/
def sourceIndex : Source → Nat
  | .inFile => 0
  | .withStream => 1
  | .fromAddon => 2
  | .fromOtherCopy => 3

theorem saved_kinds_backward_compat :
    sourceIndex .inFile = 0 ∧ sourceIndex .withStream = 1 ∧ sourceIndex .fromAddon = 2 ∧ sourceIndex .fromOtherCopy = 3 :=
  ⟨rfl, rfl, rfl, rfl⟩

/-- Menu rank within a language (lower wins). Same-length borrowed copy ranks ahead of addon;
    different-length borrowed copy ranks below addon. -/
def menuRank (s : Source) (sameLength : Bool) : Nat :=
  match s with
  | .inFile => 0
  | .withStream => 2
  | .fromOtherCopy => if sameLength then 3 else 6
  | .fromAddon => 4

theorem same_length_copy_beats_addon :
    menuRank .fromOtherCopy true < menuRank .fromAddon false ∧
    menuRank .fromOtherCopy true < menuRank .fromAddon true := by
  simp [menuRank]

theorem diff_length_copy_below_addon :
    menuRank .fromAddon false < menuRank .fromOtherCopy false ∧
    menuRank .fromAddon true < menuRank .fromOtherCopy false := by
  simp [menuRank]

theorem embedded_and_stream_beat_copy (sl : Bool) :
    menuRank .inFile false < menuRank .fromOtherCopy sl ∧
    menuRank .withStream false < menuRank .fromOtherCopy sl := by
  cases sl <;> simp [menuRank]

/-! ## 3. The look: only while the menu is open, never while the film or the borrowed sound needs the line -/

def maxNewCopies : Nat := 2
def maxStarts : Nat := 3

/-- `begun`: copies nobody had opened that were begun. `starts`: how often the one now was begun (a menu that closes stops it).
    `asking`: a request is under way. -/
structure Look where
  menu : Bool := false
  busy : Bool := false
  asking : Bool := false
  begun : Nat := 0
  starts : Nat := 0

inductive Event
  | menuOpens | menuCloses
  | busy | free          -- the film buffers or borrowed sound gets ready, and when that's over
  | next                 -- the next copy
  | again                -- the same one, after it was stopped
  | ask | answered
  deriving DecidableEq

def step (s : Look) : Event → Look
  | .menuOpens => { s with menu := true }
  | .menuCloses => { s with menu := false, asking := false }
  | .busy => { s with busy := true, asking := false }
  | .free => { s with busy := false }
  | .next => if s.menu && decide (s.begun < maxNewCopies) then { s with begun := s.begun + 1, starts := 1, asking := false } else s
  | .again => if s.menu && decide (s.starts < maxStarts) then { s with starts := s.starts + 1 } else s
  | .ask => if s.menu && !s.busy && decide (0 < s.begun) then { s with asking := true } else s
  | .answered => { s with asking := false }

def run (s : Look) (es : List Event) : Look := es.foldl step s

def Good (s : Look) : Prop :=
  (s.asking = true → s.menu = true ∧ s.busy = false) ∧ s.begun ≤ maxNewCopies ∧ s.starts ≤ maxStarts

theorem step_good (s : Look) (e : Event) (h : Good s) : Good (step s e) := by
  obtain ⟨h1, h2, h3⟩ := h
  cases e <;> simp only [step] <;> (try split) <;> refine ⟨fun h => ?_, ?_, ?_⟩ <;> simp_all [maxNewCopies, maxStarts] <;>
    (rename_i hh; have := of_decide_eq_true hh.2; omega)

theorem run_good (es : List Event) : ∀ s, Good s → Good (run s es) := by
  induction es with
  | nil => intro s h; exact h
  | cons e es ih => intro s h; exact ih _ (step_good s e h)

theorem start_good : Good {} := by simp [Good]

/-- Whatever happens in whatever order: a request is under way only with the menu open and the film and sound at ease -/
theorem asks_only_when_free (es : List Event) (h : (run {} es).asking = true) :
    (run {} es).menu = true ∧ (run {} es).busy = false := (run_good es {} start_good).1 h

/-- However often the menu opens and closes, and whether or not they could be read -/
theorem at_most_two_new_copies (es : List Event) : (run {} es).begun ≤ 2 := (run_good es {} start_good).2.1

theorem never_before_the_menu (es : List Event) (h : ∀ e ∈ es, e ≠ .menuOpens) (s : Look) (hs : s.menu = false) (ha : s.asking = false) :
    (run s es).asking = false := by
  induction es generalizing s with
  | nil => exact ha
  | cons e es ih =>
    have he := h e (by simp)
    apply ih (fun x hx => h x (by simp [hx]))
    · cases e <;> simp_all [step]
    · cases e <;> simp_all [step]

theorem closing_stops (s : Look) : (step s .menuCloses).asking = false := rfl
theorem busy_stops (s : Look) : (step s .busy).asking = false := rfl

/-- The sound's share of what a host allows stays (`BorrowPace.ask(reserve)`) -/
def paceOne : Nat := 1000
def paceReserve : Nat := 20000
def pace (left : Nat) : Option Nat := if paceReserve + paceOne ≤ left then some (left - paceOne) else none

theorem reserve_stays (left after : Nat) (h : pace left = some after) : paceReserve ≤ after := by
  unfold pace at h
  split at h
  · simp at h; simp only [paceReserve, paceOne] at *; omega
  · simp at h

/-! ## 3b. Which copy's tracks are offered, by length (milliseconds, 0 unknown) -/

def close : Nat := 500
def apart (a b : Nat) : Nat := (a - b) + (b - a)
def sameLength (film copy : Nat) : Bool := decide (0 < film) && decide (0 < copy) && decide (apart film copy ≤ close)

/-- Another length needs Auto-sync to find the timing, and isn't too far off to be the same cut -/
def offersLength (film copy : Nat) (autoSync : Bool) : Bool :=
  sameLength film copy || (autoSync && decide (0 < film) && decide (0 < copy) && decide (10 * apart film copy ≤ film))

theorem unknown_film_never (c : Nat) (a : Bool) : offersLength 0 c a = false := by simp [offersLength, sameLength]
theorem unknown_copy_never (f : Nat) (a : Bool) : offersLength f 0 a = false := by simp [offersLength, sameLength]
theorem without_sync_only_same (f c : Nat) (h : offersLength f c false = true) : sameLength f c = true := by
  simpa [offersLength] using h
theorem same_always (f c : Nat) (a : Bool) (h : sameLength f c = true) : offersLength f c a = true := by simp [offersLength, h]

/-! ## 4. Fonts posted before slot activation (libass cache safety) -/

inductive StageEvent
  | postFont (name : String)
  | activateTrack (trackId : String)
  deriving DecidableEq

def loadAssSequence (fonts : List String) (trackId : String) : List StageEvent :=
  fonts.map StageEvent.postFont ++ [StageEvent.activateTrack trackId]

def fontsBeforeActivate (events : List StageEvent) (trackId : String) : Prop :=
  ∀ (i j : Nat) (f : String),
    events[i]? = some (StageEvent.activateTrack trackId) →
    events[j]? = some (StageEvent.postFont f) →
    j < i

theorem ass_posts_all_fonts_before_activate (fonts : List String) (trackId : String) :
    fontsBeforeActivate (loadAssSequence fonts trackId) trackId := by
  intro i j f hi hj
  unfold loadAssSequence at hi hj
  have hlen : (fonts.map StageEvent.postFont).length = fonts.length := List.length_map ..
  have hact : i = fonts.length := by
    by_cases h : i < fonts.length
    · rw [List.getElem?_append_left (by omega)] at hi
      rw [List.getElem?_map] at hi
      cases hf : fonts[i]? <;> simp [hf] at hi
    · rw [List.getElem?_append_right (by omega)] at hi
      have : i - fonts.length = 0 := by
        cases hsub : i - fonts.length with
        | zero => rfl
        | succ k => simp [hlen, hsub] at hi
      omega
  have hfont : j < fonts.length := by
    by_cases h : j < fonts.length
    · exact h
    · rw [List.getElem?_append_right (by omega)] at hj
      cases hsub : j - fonts.length with
      | zero => simp [hlen, hsub] at hj
      | succ k => simp [hlen, hsub] at hj
  omega

/-! ## 5. Live 18+ revocation, viewer check, and stale pick rejection -/

inductive FetchOutcome
  | activate
  | drop
  | ignoreStale
  deriving DecidableEq

def finishFetch (reqTurn curTurn : Nat) (stillAllowed viewerMatches hopPermitted gotData : Bool) : FetchOutcome :=
  if reqTurn ≠ curTurn then .ignoreStale
  else if !stillAllowed || !viewerMatches || !hopPermitted || !gotData then .drop
  else .activate

theorem stale_fetch_ignored (rt ct : Nat) (sa vm hp gd : Bool) (h : rt ≠ ct) :
    finishFetch rt ct sa vm hp gd = .ignoreStale := by
  simp [finishFetch, h]

theorem revoked_adult_drops (ct : Nat) (vm hp gd : Bool) :
    finishFetch ct ct false vm hp gd = .drop := by
  simp [finishFetch]

theorem activated_implies_all_checks (rt ct : Nat) (sa vm hp gd : Bool)
    (h : finishFetch rt ct sa vm hp gd = .activate) :
    rt = ct ∧ sa = true ∧ vm = true ∧ hp = true ∧ gd = true := by
  unfold finishFetch at h
  split at h
  · cases h
  · rename_i ht
    have hrt : rt = ct := by omega
    cases sa <;> cases vm <;> cases hp <;> cases gd <;> simp at h
    exact ⟨hrt, rfl, rfl, rfl, rfl⟩

theorem adult_revoked_never_activates (rt ct : Nat) (vm hp gd : Bool) :
    finishFetch rt ct false vm hp gd ≠ .activate := by
  intro h
  have := (activated_implies_all_checks rt ct false vm hp gd h).2.1
  cases this

theorem viewer_mismatch_never_activates (rt ct : Nat) (sa hp gd : Bool) :
    finishFetch rt ct sa false hp gd ≠ .activate := by
  intro h
  have := (activated_implies_all_checks rt ct sa false hp gd h).2.2.1
  cases this

theorem blocked_hop_never_activates (rt ct : Nat) (sa vm gd : Bool) :
    finishFetch rt ct sa vm false gd ≠ .activate := by
  intro h
  have := (activated_implies_all_checks rt ct sa vm false gd h).2.2.2.1
  cases this

/-! ## 6. SubtitleSync interaction and auto-pick discipline -/

/-- Same-length borrowed subtitles skip SubtitleSync; different-length ones enter it. -/
def entersSubtitleSync (isBorrowedCopy sameLength : Bool) : Bool :=
  !isBorrowedCopy || !sameLength

theorem same_length_skips_sync : entersSubtitleSync true true = false := rfl
theorem diff_length_enters_sync : entersSubtitleSync true false = true := rfl
theorem addon_enters_sync (sl : Bool) : entersSubtitleSync false sl = true := rfl

/-- SubtitleSync `others` never includes an unfetched borrowed subtitle (prevents speculative downloads). -/
def mayEnterSyncOthers (isBorrowedCopy loaded : Bool) : Bool :=
  !isBorrowedCopy || loaded

theorem unfetched_copy_never_in_sync_others : mayEnterSyncOthers true false = false := rfl

/-- Auto-selection before a manual pick never picks a borrowed copy track on its own. -/
def mayAutoPick (source : Source) (userTouched : Bool) : Bool :=
  userTouched || decide (source ≠ .fromOtherCopy)

theorem auto_pick_excludes_copy : mayAutoPick .fromOtherCopy false = false := rfl

/-- "What did they say?" (replay on jump back) never starts a look into other copies;
    it may only use a track that is already loaded. -/
def replayMayUse (isBorrowedCopy alreadyLoaded : Bool) : Bool × Bool :=
  (false, !isBorrowedCopy || alreadyLoaded)

theorem replay_never_starts_look (b l : Bool) : (replayMayUse b l).1 = false := rfl
theorem replay_uses_loaded_copy : (replayMayUse true true).2 = true := rfl
theorem replay_skips_unloaded_copy : (replayMayUse true false).2 = false := rfl

/-! ## 7. Picks: the last one counts, and one that failed can be tried again -/

/-- `want`: the row that was tapped last and isn't there yet. `failed`: rows that say so. -/
structure Picks where
  want : Option Nat := none
  failed : List Nat := []

/-- `none`: another subtitle than a borrowed one, or off -/
def pick (s : Picks) (row : Option Nat) : Picks :=
  { want := row, failed := match row with | none => s.failed | some r => s.failed.filter (· ≠ r) }

/-- Only what was picked is read: nothing else (a replay's own choice, `SubtitleSync`) ever fetches one -/
def mayFetch (s : Picks) (row : Nat) : Bool := s.want == some row

def fails (s : Picks) (row : Nat) : Picks := if s.want = some row then { want := none, failed := row :: s.failed } else s

theorem last_pick_only (s : Picks) (a b : Nat) (h : mayFetch (pick (pick s (some a)) (some b)) a = true) : a = b := by
  simp [mayFetch, pick] at h; exact h.symm
theorem off_stops (s : Picks) (r : Nat) : mayFetch (pick s none) r = false := by simp [mayFetch, pick]
theorem tried_again (s : Picks) (r : Nat) : r ∉ (pick (fails s r) (some r)).failed ∧ mayFetch (pick (fails s r) (some r)) r = true := by
  simp [pick, mayFetch]
theorem nothing_unpicked (r : Nat) : mayFetch {} r = false := rfl

/-! ## 8. How much of an untrusted file is held: whole within its bounds, or refused, never a part of it -/

/-- Adds up as it goes and stops before what would be too much is taken -/
def hold (most : Nat) : Nat → List Nat → Option Nat
  | sum, [] => some sum
  | sum, n :: rest => if sum + n ≤ most then hold most (sum + n) rest else none

theorem hold_bounded (most : Nat) (l : List Nat) : ∀ sum total, sum ≤ most → hold most sum l = some total → total ≤ most := by
  induction l with
  | nil => intro sum total h e; simp [hold] at e; omega
  | cons n rest ih =>
    intro sum total h e
    simp only [hold] at e
    split at e
    · exact ih _ _ (by assumption) e
    · simp at e

theorem hold_whole (most : Nat) (l : List Nat) : ∀ sum total, hold most sum l = some total → total = sum + l.sum := by
  induction l with
  | nil => intro sum total e; simp [hold] at e; simp [e]
  | cons n rest ih =>
    intro sum total e
    simp only [hold] at e
    split at e
    · have := ih _ _ e; simp; omega
    · simp at e

/-- Lines that don't say how long they show are left out; a file with many of them is refused, as is one with none left -/
def enough (lines without : Nat) : Bool := decide (without < lines) && decide (10 * without ≤ lines)

theorem nothing_is_not_enough : enough 0 0 = false := rfl
theorem half_is_not_enough (n : Nat) (h : 0 < n) : enough (2 * n) n = false := by simp [enough]; omega

/-- Stretches of the file, in its order, those that touch joined: servers refuse a request whose parts overlap -/
def join : Nat × Nat → List (Nat × Nat) → List (Nat × Nat)
  | now, [] => [now]
  | now, next :: rest => if next.1 ≤ now.2 then join (now.1, max now.2 next.2) rest else now :: join next rest

def Apart : List (Nat × Nat) → Prop
  | a :: b :: rest => a.2 < b.1 ∧ Apart (b :: rest)
  | _ => True

theorem join_begins (l : List (Nat × Nat)) : ∀ now, ∃ e rest, join now l = (now.1, e) :: rest := by
  induction l with
  | nil => intro now; exact ⟨now.2, [], rfl⟩
  | cons n l ih =>
    intro now
    simp only [join]
    split
    · exact ih _
    · exact ⟨now.2, join n l, rfl⟩

theorem join_apart (l : List (Nat × Nat)) : ∀ now, Apart (join now l) := by
  induction l with
  | nil => intro now; trivial
  | cons n l ih =>
    intro now
    simp only [join]
    split
    · exact ih _
    · rename_i h
      obtain ⟨e, rest, he⟩ := join_begins l n
      have := ih n
      rw [he] at this ⊢
      exact ⟨by simp at h ⊢; omega, this⟩

/-! ## 9. "No English subtitles" is only said when the menu has none either -/

def saysNone (waited said ownHas copyHas : Bool) : Bool := waited && !said && !ownHas && !copyHas

theorem never_next_to_one_in_the_menu (w s o : Bool) : saysNone w s o true = false := by simp [saysNone]
theorem said_when_there_is_none : saysNone true false false false = true := rfl

/-! ## 10. Rows that come in move the others, as the sheet stands on the screen's bottom edge. A finger on its way then meets
    another row than it was meant for, so for a moment a tap there does nothing. -/

def settleMs : Nat := 600
def tapCounts (now moved : Nat) : Bool := decide (moved + settleMs ≤ now)

theorem not_while_they_move (moved d : Nat) (h : d < settleMs) : tapCounts (moved + d) moved = false := by simp [tapCounts]; omega
theorem always_again (moved d : Nat) (h : settleMs ≤ d) : tapCounts (moved + d) moved = true := by simp [tapCounts]; omega

/-- Only rows that weren't there move the others. Most files that come in are of a language the menu has already: with those the
    time stays what it was, and no tap is lost. -/
def movedAt (before after : List String) (was now : Nat) : Nat := if before = after then was else now

theorem same_rows_lose_no_tap (rows : List String) (was arrives tap : Nat) (h : tapCounts tap was = true) :
    tapCounts tap (movedAt rows rows was arrives) = true := by simpa [movedAt] using h

/-! A file the viewer tapped can take a while. What turns on by itself meanwhile (the subtitles that come with other sound) makes way
  for it once it's there; their next tap is another turn. One that nobody tapped makes way instead. -/

def showsOnceThere (byViewer sameTurn sameChoice : Bool) : Bool := sameTurn && (byViewer || sameChoice)

theorem a_tap_isnt_lost (c : Bool) : showsOnceThere true true c = true := rfl
theorem the_last_tap_counts (v c : Bool) : showsOnceThere v false c = false := rfl
theorem by_itself_it_gives_way : showsOnceThere false true false = false := rfl

/-- What wants to turn on by itself while a tapped one is on its way is kept for when that can't be had, and ends nothing. -/
def shows (tappedComing tappedThere : Bool) (tapped byItself : α) : α := if tappedComing && tappedThere then tapped else byItself

theorem the_tapped_one (a b : α) : shows true true a b = a := rfl
theorem else_the_other (a b : α) : shows true false a b = b := rfl

/-! ## 11. One-pass cluster header length inference (`inferHeaderLen`)

  An EBML Cluster header is always 5..12 bytes (4-byte ID `0x1F43B675` + 1..8-byte VINT size).
  Reading from `cluster + 5 + place` with 7 extra bytes covers every possible header length `h ∈ [5..12]`.
  Testing ALL 8 candidate header lengths with structural invariants that every well-formed subtitle block
  satisfies (`valid hTrue = true`) and accepting ONLY a unique match guarantees zero false positives;
  0 or ≥2 matches fall back to fetching the cluster's 12-byte header explicitly. -/

def headerLengths : List Nat := [5, 6, 7, 8, 9, 10, 11, 12]

def inferHeaderLen (valid : Nat → Bool) : Option Nat :=
  match headerLengths.filter valid with
  | [h] => some h
  | _ => none

theorem mem_headerLengths (h : Nat) (hLo : 5 ≤ h) (hHi : h ≤ 12) : h ∈ headerLengths := by
  simp [headerLengths]
  omega

/-- **Unique match soundness**: if the true header length `hTrue ∈ [5..12]` always passes `valid`,
    then any unique inferred match MUST equal `hTrue`. -/
theorem unique_match_is_true_header (valid : Nat → Bool) (hTrue h : Nat)
    (hLo : 5 ≤ hTrue) (hHi : hTrue ≤ 12) (hValid : valid hTrue = true)
    (hInf : inferHeaderLen valid = some h) : h = hTrue := by
  unfold inferHeaderLen at hInf
  cases hf : headerLengths.filter valid with
  | nil => simp [hf] at hInf
  | cons a rest =>
    cases rest with
    | nil =>
      simp [hf] at hInf
      subst hInf
      have hMem : hTrue ∈ headerLengths.filter valid :=
        List.mem_filter.mpr ⟨mem_headerLengths hTrue hLo hHi, hValid⟩
      rw [hf] at hMem
      simp at hMem
      exact hMem.symm
    | cons b tl => simp [hf] at hInf

/-- **Ambiguity always falls back**: if two distinct header lengths in `5..12` both pass `valid`,
    `inferHeaderLen` returns `none` (forcing the explicit 12-byte cluster header fetch). -/
theorem ambiguous_falls_back (valid : Nat → Bool) (h1 h2 : Nat)
    (h1Lo : 5 ≤ h1) (h1Hi : h1 ≤ 12) (h2Lo : 5 ≤ h2) (h2Hi : h2 ≤ 12)
    (hNe : h1 ≠ h2) (hv1 : valid h1 = true) (hv2 : valid h2 = true) :
    inferHeaderLen valid = none := by
  unfold inferHeaderLen
  cases hf : headerLengths.filter valid with
  | nil => rfl
  | cons a rest =>
    cases rest with
    | nil =>
      have m1 : h1 ∈ [a] := by rw [← hf]; exact List.mem_filter.mpr ⟨mem_headerLengths h1 h1Lo h1Hi, hv1⟩
      have m2 : h2 ∈ [a] := by rw [← hf]; exact List.mem_filter.mpr ⟨mem_headerLengths h2 h2Lo h2Hi, hv2⟩
      simp at m1 m2
      exact absurd (m1.trans m2.symm) hNe
    | cons b tl => rfl

end BorrowSubtitle
