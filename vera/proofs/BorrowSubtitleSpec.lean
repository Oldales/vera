/- Subtitles and their fonts borrowed from another copy of the same episode or film (Android phone:
   BorrowSubtitles.kt, BorrowMkv.kt, VeraLanguageMenu.kt, PlayerTrackController.kt, vera/playback/borrow-audio.js).
   Models: which tracks are offered, how they rank against embedded/stream/addon tracks, SavedSubtitles kind
   compatibility, budget/reserve gating so the film and borrowed audio never suffer, FIFO fonts-before-activate
   ordering for libass, live 18+ revocation, stale-turn rejection, SubtitleSync scoping, and untrusted-file caps. -/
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

/-! ## 3. Probe budget, buffering pause, and BorrowPace reserve -/

def maxNewCopies : Nat := 2
def paceOne : Nat := 1000
def paceReserve : Nat := 20000

def maySendRequest (buffering audioGetting : Bool) (left : Nat) : Bool :=
  !buffering && !audioGetting && decide (paceReserve + paceOne ≤ left)

theorem never_sends_while_buffering (ag : Bool) (left : Nat) :
    maySendRequest true ag left = false := rfl

theorem never_sends_while_audio_getting (buf : Bool) (left : Nat) :
    maySendRequest buf true left = false := by
  cases buf <;> rfl

theorem never_dips_into_reserve (buf ag : Bool) (left : Nat)
    (h : left < paceReserve + paceOne) :
    maySendRequest buf ag left = false := by
  have : ¬ (paceReserve + paceOne ≤ left) := by omega
  simp [maySendRequest, this]

theorem reserve_preserved_after_send (buf ag : Bool) (left : Nat)
    (h : maySendRequest buf ag left = true) :
    paceReserve ≤ left - paceOne := by
  simp [maySendRequest] at h
  omega

/-- Reused B2-opened copies do not count against the 2-new-copy cap. -/
def mayProbeCopy (alreadyOpened : Bool) (newOpenedSoFar : Nat) (menuOpened : Bool) : Bool :=
  menuOpened && (alreadyOpened || decide (newOpenedSoFar < maxNewCopies))

theorem never_probes_before_menu_opens (ao : Bool) (n : Nat) :
    mayProbeCopy ao n false = false := rfl

theorem at_most_two_new_copies (n : Nat) (h : maxNewCopies ≤ n) :
    mayProbeCopy false n true = false := by
  have : ¬ (n < maxNewCopies) := by omega
  simp [mayProbeCopy, this]

theorem reused_copy_always_allowed (n : Nat) :
    mayProbeCopy true n true = true := rfl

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

/-! ## 7. Untrusted MKV bounds -/

def maxBlockBytes : Nat := 1048576      -- 1 MiB (compressed or inflated)
def maxFileBytes : Nat := 10485760      -- 10 MiB reconstructed text file
def maxCueEntries : Nat := 20000
def maxAttachments : Nat := 512
def clusterMagic : Nat := 0x1F43B675

def validBlockRead (magic : Nat) (offset len fileSize inflatedLen : Nat) : Bool :=
  decide (magic = clusterMagic) &&
  decide (0 < len) &&
  decide (len ≤ maxBlockBytes) &&
  decide (inflatedLen ≤ maxBlockBytes) &&
  decide (offset + len ≤ fileSize)

theorem bad_cluster_magic_refused (magic o l fs il : Nat) (h : magic ≠ clusterMagic) :
    validBlockRead magic o l fs il = false := by
  simp [validBlockRead, h]

theorem zlib_bomb_refused (magic o l fs il : Nat) (h : maxBlockBytes < il) :
    validBlockRead magic o l fs il = false := by
  have : ¬ (il ≤ maxBlockBytes) := by omega
  simp [validBlockRead, this]

theorem out_of_bounds_refused (magic o l fs il : Nat) (h : fs < o + l) :
    validBlockRead magic o l fs il = false := by
  have : ¬ (o + l ≤ fs) := by omega
  simp [validBlockRead, this]

end BorrowSubtitle
