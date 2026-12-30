/- Rules for chapters read from an MKV file and how they interact with skip times
   (VeraChapters.kt, PhoneHooks.kt, PlayerActivity.kt).
   1. Skip-source precedence: PRIMARY (TheIntroDB / AniSkip) > STREMIO > CHAPTERS, whatever order they arrive in.
   2. A chapter-derived Credits segment may show the Skip credits button (when that setting is on) and auto-skip
      only when Skip automatically is "all", but never starts Up Next earlier than the fallback window. Credits
      that run to the end aren't skipped by themselves: that skip ends the episode, which counts it as watched.
   3. Strict chapter-name matching: only explicit intro / recap / credits names count; generic or ambiguous
      names ("Chapter 02", "Prologue", "Epilogue", "Scene 1", ...) never do.
   4. Cleaning the chapter list: hidden, disabled, negative-start, and inverted-end chapters are dropped,
      the list is capped at 200 entries, and an empty list or a single chapter covering everything gives no UI. -/
namespace Chapters

/-! ## 1. Skip-source precedence -/

inductive SkipType where
  | intro | recap | credits
  deriving DecidableEq, Repr

inductive SkipSource where
  | chapters | stremio | primary
  deriving DecidableEq, Repr

def SkipSource.rank : SkipSource → Nat
  | .chapters => 1
  | .stremio => 2
  | .primary => 3

structure Seg where
  kind : SkipType
  startSec : Int
  endSec : Int
  deriving DecidableEq, Repr

/-- Merge an incoming skip segment for one type against the current one (if any).
    Higher rank always wins; equal rank keeps the first one that arrived. -/
def mergeOne (cur : Option (SkipSource × Seg)) (inc : SkipSource × Seg) : Option (SkipSource × Seg) :=
  match cur with
  | none => some inc
  | some c => if inc.1.rank > c.1.rank then some inc else some c

theorem higher_rank_replaces_lower (cur inc : SkipSource × Seg) (h : inc.1.rank > cur.1.rank) :
    mergeOne (some cur) inc = some inc := by
  simp [mergeOne, h]

theorem lower_rank_never_replaces_higher (cur inc : SkipSource × Seg) (h : inc.1.rank < cur.1.rank) :
    mergeOne (some cur) inc = some cur := by
  have hnot : ¬ (inc.1.rank > cur.1.rank) := by omega
  simp [mergeOne, hnot]

theorem equal_rank_keeps_first (cur inc : SkipSource × Seg) (h : inc.1.rank = cur.1.rank) :
    mergeOne (some cur) inc = some cur := by
  have hnot : ¬ (inc.1.rank > cur.1.rank) := by omega
  simp [mergeOne, hnot]

def rankOf : Option (SkipSource × Seg) → Nat
  | none => 0
  | some c => c.1.rank

theorem merge_rank_monotone (cur : Option (SkipSource × Seg)) (inc : SkipSource × Seg) :
    rankOf (mergeOne cur inc) ≥ rankOf cur := by
  cases cur with
  | none => simp [mergeOne, rankOf]
  | some c =>
    dsimp only [mergeOne]
    by_cases h : inc.1.rank > c.1.rank <;> simp [h, rankOf] <;> omega

theorem primary_beats_stremio_and_chapters_any_order (p s c : Seg) :
    mergeOne (mergeOne (some (.chapters, c)) (.stremio, s)) (.primary, p) = some (.primary, p) ∧
    mergeOne (mergeOne (some (.primary, p)) (.stremio, s)) (.chapters, c) = some (.primary, p) ∧
    mergeOne (mergeOne (some (.stremio, s)) (.primary, p)) (.chapters, c) = some (.primary, p) := by
  simp [mergeOne, SkipSource.rank]

theorem stremio_beats_chapters_any_order (s c : Seg) :
    mergeOne (some (.chapters, c)) (.stremio, s) = some (.stremio, s) ∧
    mergeOne (some (.stremio, s)) (.chapters, c) = some (.stremio, s) := by
  simp [mergeOne, SkipSource.rank]

/-! ## 2. Credits from chapters and Up Next / auto-skip -/

/-- Only Stremio or primary credits drive Up Next timing and closed-in-credits completion. -/
def creditsForUpNext (entry : Option (SkipSource × Seg)) : Option Seg :=
  match entry with
  | some (.chapters, _) => none
  | some (_, seg) => if seg.kind = .credits then some seg else none
  | none => none

theorem chapter_credits_never_trigger_up_next (seg : Seg) :
    creditsForUpNext (some (.chapters, seg)) = none := rfl

theorem confirmed_credits_trigger_up_next (src : SkipSource) (seg : Seg)
    (hs : src ≠ .chapters) (hk : seg.kind = .credits) :
    creditsForUpNext (some (src, seg)) = some seg := by
  cases src <;> simp_all [creditsForUpNext]

inductive AutoSkipMode where
  | off | intro | all
  deriving DecidableEq, Repr

/-- `veraAutoSkips`: `all` covers everything, `intro` covers intro & recap, `off` covers nothing. A skip to the end of
    the video closes it as watched: for that the credits have to be `armed` (played from before them) and not the file's word alone. -/
def canAutoSkip (mode : AutoSkipMode) (src : SkipSource) (kind : SkipType) (runsToEnd armed : Bool) : Bool :=
  (match mode with
    | .all => true
    | .intro => kind != .credits
    | .off => false) &&
  (!runsToEnd || (armed && src != .chapters))

theorem credits_skipped_only_on_all (mode : AutoSkipMode) (src : SkipSource) (toEnd armed : Bool)
    (h : canAutoSkip mode src .credits toEnd armed = true) : mode = .all := by
  cases mode <;> simp_all [canAutoSkip]

/-- Whatever the setting, a chapter never ends the episode by itself -/
theorem chapters_never_end_the_episode (mode : AutoSkipMode) (kind : SkipType) (armed : Bool) :
    canAutoSkip mode .chapters kind true armed = false := by
  simp [canAutoSkip]

/-- For every other source, and for a part that stops before the end, nothing changed -/
theorem other_sources_as_before (mode : AutoSkipMode) (src : SkipSource) (kind : SkipType) (toEnd armed : Bool)
    (h : src ≠ .chapters ∨ toEnd = false) :
    canAutoSkip mode src kind toEnd armed = (canAutoSkip mode .primary kind false armed && (!toEnd || armed)) := by
  cases src <;> cases toEnd <;> cases mode <;> cases kind <;> cases armed <;> first | rfl | simp_all

/-- `toSegments`: discs call a film's first scene "Opening" too, so a chapter longer than an intro gets is none -/
def longestIntroSec : Int := 180

def chapterIsPart (s : Seg) : Bool :=
  s.kind == .credits || s.endSec - s.startSec ≤ longestIntroSec

theorem long_opening_is_no_intro (s : Seg) (hk : s.kind = .intro) (hl : s.endSec - s.startSec > longestIntroSec) :
    chapterIsPart s = false := by
  simp only [chapterIsPart, hk, Bool.or_eq_false_iff, decide_eq_false_iff_not]
  exact ⟨by decide, by omega⟩

theorem credits_have_no_longest (s : Seg) (hk : s.kind = .credits) : chapterIsPart s = true := by
  simp [chapterIsPart, hk]

/-! ## 3. Strict chapter-name classification -/

/-- Explicit allowlist applied to a normalized (trimmed, lowercased, single-spaced) chapter title. -/
def classifyNormalized (name : String) : Option SkipType :=
  if name ∈ ["intro", "opening", "op", "op1", "op 1", "op2", "op 2", "opening theme", "opening credits"] then
    some .intro
  else if name ∈ ["recap", "previously on"] then
    some .recap
  else if name ∈ ["credits", "end credits", "ending", "ed", "ed1", "ed 1", "ed2", "ed 2", "ending theme", "outro"] then
    some .credits
  else
    none

theorem ambiguous_and_generic_names_rejected :
    classifyNormalized "" = none ∧
    classifyNormalized "chapter 01" = none ∧
    classifyNormalized "chapter 02" = none ∧
    classifyNormalized "chapter 12" = none ∧
    classifyNormalized "prologue" = none ∧
    classifyNormalized "epilogue" = none ∧
    classifyNormalized "cold open" = none ∧
    classifyNormalized "teaser" = none ∧
    classifyNormalized "post-credits" = none ∧
    classifyNormalized "post credits" = none ∧
    classifyNormalized "stinger" = none ∧
    classifyNormalized "part 1" = none ∧
    classifyNormalized "scene 1" = none ∧
    classifyNormalized "preview" = none ∧
    classifyNormalized "next episode preview" = none := by
  decide

theorem explicit_names_accepted :
    classifyNormalized "intro" = some .intro ∧
    classifyNormalized "opening" = some .intro ∧
    classifyNormalized "op" = some .intro ∧
    classifyNormalized "op 1" = some .intro ∧
    classifyNormalized "opening theme" = some .intro ∧
    classifyNormalized "opening credits" = some .intro ∧
    classifyNormalized "recap" = some .recap ∧
    classifyNormalized "previously on" = some .recap ∧
    classifyNormalized "credits" = some .credits ∧
    classifyNormalized "end credits" = some .credits ∧
    classifyNormalized "ending" = some .credits ∧
    classifyNormalized "ed" = some .credits ∧
    classifyNormalized "ed 1" = some .credits ∧
    classifyNormalized "ending theme" = some .credits ∧
    classifyNormalized "outro" = some .credits := by
  decide

/-! ## 4. Cleaning the chapter list and UI suppression -/

structure RawChapter where
  startMs : Int
  endMs : Int   -- -1 means unknown / runs to next chapter or end of video
  hidden : Bool
  enabled : Bool
  title : String
  deriving DecidableEq, Repr

structure Chapter where
  startMs : Nat
  endMs : Int
  title : String
  deriving DecidableEq, Repr

def maxChapters : Nat := 200

def keepRaw (c : RawChapter) : Bool :=
  !c.hidden && c.enabled && c.startMs ≥ 0 && (c.endMs < 0 || c.endMs > c.startMs)

theorem hidden_chapter_dropped (c : RawChapter) (h : c.hidden = true) : keepRaw c = false := by
  simp [keepRaw, h]

theorem disabled_chapter_dropped (c : RawChapter) (h : c.enabled = false) : keepRaw c = false := by
  simp [keepRaw, h]

theorem negative_start_dropped (c : RawChapter) (h : c.startMs < 0) : keepRaw c = false := by
  simp [keepRaw]
  intro _ _
  omega

theorem inverted_end_dropped (c : RawChapter) (h0 : 0 ≤ c.endMs) (h1 : c.endMs ≤ c.startMs) :
    keepRaw c = false := by
  simp [keepRaw]
  intro _ _ _
  omega

def capChapters (cs : List Chapter) : List Chapter := cs.take maxChapters

theorem capped_length (cs : List Chapter) : (capChapters cs).length ≤ maxChapters := by
  simp [capChapters, List.length_take]
  exact Nat.min_le_left _ _

/-- Whether a single chapter covers the whole file (within 1 s of start and 2 s of end, or open-ended). -/
def coversWhole (c : Chapter) (durationMs : Nat) : Bool :=
  c.startMs ≤ 1000 && (c.endMs < 0 || (durationMs > 0 && c.endMs + 2000 ≥ durationMs))

/-- Chapters shown in the seek bar and Chapters menu. Empty or a single whole-file chapter hides all UI. -/
def chaptersForUi (durationMs : Nat) (cs : List Chapter) : List Chapter :=
  match cs with
  | [] => []
  | [c] => if coversWhole c durationMs then [] else [c]
  | _ => cs

theorem empty_has_no_ui (dur : Nat) : chaptersForUi dur [] = [] := rfl

theorem whole_single_has_no_ui (dur : Nat) (c : Chapter)
    (hs : c.startMs ≤ 1000) (he : c.endMs < 0 ∨ (dur > 0 ∧ c.endMs + 2000 ≥ dur)) :
    chaptersForUi dur [c] = [] := by
  have hc : coversWhole c dur = true := by
    simp only [coversWhole, Bool.and_eq_true, decide_eq_true_eq, Bool.or_eq_true]
    exact ⟨hs, he⟩
  simp [chaptersForUi, hc]

theorem multi_chapters_shown (dur : Nat) (c1 c2 : Chapter) (rest : List Chapter) :
    chaptersForUi dur (c1 :: c2 :: rest) = c1 :: c2 :: rest := rfl

end Chapters
