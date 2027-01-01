/-!
# A notice clip instead of the video (`VeraStandIn.kt`)

Addons answer a link they can't serve with a small clip that says so: "downloading", "download failed", "limit reached".
AIOStreams' are 2:00 long and 20 to 30 KB, Torrentio's 0:30 and 150 KB, Comet's 0:08 and 430 KB. Played, such a clip
counts as the film: it ends, so the title is marked watched, and a resume at 30 minutes lands past its end at once.

The player tells one by its size, before its first picture (Section 1). Only when the server doesn't say how big the file is
does its length count (Section 2). The size rule is the link check's own (`verdict` in `vera/picker/route-health.js`).
-/

namespace StandIn

def mib : Nat := 1048576

/-! ## Section 1: by size -/

/-- The least a real file has: half of what the addon listed, 20 MiB at most; 2 MiB when it listed nothing. -/
def floorBytes (listed : Nat) : Nat :=
  if 0 < listed then min (20 * mib) (listed / 2) else 2 * mib

/-- `bySize`. [total]: what the server says, 0 when it doesn't. [titled]: a film or an episode. [playlist]: HLS, DASH, text
    or sound only, which are small and real. -/
def bySize (total listed : Nat) (titled playlist : Bool) : Bool :=
  !playlist && decide (0 < total) && (titled || decide (0 < listed)) && decide (total < floorBytes listed)

theorem unknown_size_is_never_a_clip (listed : Nat) (t p : Bool) : bySize 0 listed t p = false := by
  simp [bySize]

theorem playlist_is_never_a_clip (total listed : Nat) (t : Bool) : bySize total listed t true = false := by
  simp [bySize]

/-- A file as big as the addon said plays, however small that is. -/
theorem listed_file_plays (listed : Nat) (t p : Bool) : bySize listed listed t p = false := by
  by_cases h : 0 < listed
  · have : ¬ listed < floorBytes listed := by
      simp only [floorBytes, h, ite_true]
      omega
    simp [bySize, this]
  · have : listed = 0 := by omega
    simp [bySize, this]

/-- 20 MiB or more always plays. -/
theorem big_file_plays (total listed : Nat) (t p : Bool) (h : 20 * mib ≤ total) : bySize total listed t p = false := by
  have : ¬ total < floorBytes listed := by
    simp only [floorBytes, mib] at *
    split <;> omega
  simp [bySize, this]

/-- Something that is no film or episode, with no size listed, plays. -/
theorem other_things_play (total : Nat) (p : Bool) : bySize total 0 false p = false := by
  simp [bySize]

/-- Every addon's clips are caught, with and without a listed size (bytes measured 2027-01-01, each one's biggest). -/
theorem known_clips_are_caught :
    ∀ total ∈ [31449, 27966, 174313, 434596, 155660], ∀ listed ∈ [0, 300000000, 5000000000],
      bySize total listed true false = true := by decide

/-! ## Section 2: by length, only when the size isn't known -/

def longestClipMs : Nat := 180000
def shortestTitleSec : Nat := 600

/-- `byLength`. [runtimeSec]: the title's own, 0 when it isn't known. -/
def byLength (sizeKnown : Bool) (durationMs runtimeSec : Nat) : Bool :=
  !sizeKnown && decide (0 < durationMs) && decide (durationMs ≤ longestClipMs) &&
    decide (shortestTitleSec ≤ runtimeSec) && decide (durationMs * 4 ≤ runtimeSec * 1000)

theorem known_size_decides (d r : Nat) : byLength true d r = false := by simp [byLength]

theorem unknown_runtime_plays (k : Bool) (d : Nat) : byLength k d 0 = false := by
  simp [byLength, shortestTitleSec]

/-- A short episode plays: one that runs over a quarter of what its title says. -/
theorem short_episode_plays (k : Bool) (d r : Nat) (h : r * 1000 < d * 4) : byLength k d r = false := by
  have : ¬ d * 4 ≤ r * 1000 := by omega
  simp [byLength, this]

/-- Longer than three minutes is never taken for a clip by its length. -/
theorem long_video_plays (k : Bool) (d r : Nat) (h : longestClipMs < d) : byLength k d r = false := by
  have : ¬ d ≤ longestClipMs := by omega
  simp [byLength, this]

theorem aiostreams_clip_by_length : byLength false 120000 2700 = true := by decide

/-! ## Section 3: what a clip does -/

/-- What the player says at its close. [place], [length]: in milliseconds. -/
structure Close where
  ended : Bool
  failed : Bool
  place : Nat
  length : Nat

/-- The film's own place: where it last was ([filmAt], `filmPlaceMs`), or where it was to start when it never played. -/
def filmPlace (start : Nat) (filmAt : Option Nat) : Nat := filmAt.getD start

/-- A clip closes as a failure, never as an end, at the film's own place ([film]): where the player stands in the clip
    ([at_], cut to the clip's own end) says nothing about the film, and neither does the clip's length. -/
def closeOf (clip reachedEnd : Bool) (film at_ length : Nat) : Close :=
  if clip then { ended := false, failed := true, place := film, length := 0 }
  else { ended := reachedEnd, failed := false, place := at_, length := length }

/-- `veraFinished` (`vera/stats/finished.js`): an error is never finished. -/
def marksWatched (c : Close) : Bool := !c.failed && c.ended

theorem clip_is_never_watched (reachedEnd : Bool) (s a l : Nat) :
    marksWatched (closeOf true reachedEnd s a l) = false := by
  simp [marksWatched, closeOf]

/-- After 30 minutes the connection drops and the link has only a clip left: the next stream goes on at 30 minutes. -/
theorem reconnect_keeps_the_place (s p a l : Nat) (e : Bool) : (closeOf true e (filmPlace s (some p)) a l).place = p := by
  simp [closeOf, filmPlace]

/-- The next stream starts where this one was to: a film left at 30 minutes doesn't go on at the clip's 1:59. -/
theorem clip_keeps_the_place (reachedEnd : Bool) (s a l : Nat) : (closeOf true reachedEnd s a l).place = s := by
  simp [closeOf]

theorem real_video_is_as_before (reachedEnd : Bool) (s a l : Nat) :
    marksWatched (closeOf false reachedEnd s a l) = reachedEnd ∧ (closeOf false reachedEnd s a l).place = a := by
  simp [marksWatched, closeOf]

/-! The length is looked at as soon as the player knows it, before the clip can play: until then a close has no length
    (0), and nothing without a length is finished. -/

end StandIn
