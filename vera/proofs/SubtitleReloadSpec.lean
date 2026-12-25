/-!
# A subtitle track turned on while the video plays (`VeraTextReload.kt`)

Only the tracks that play are loaded. So when a subtitle track is turned on, nothing of it is there for the part of the
video that already is. Media3 1.9.4 calls that part good enough when the picture and the sound have it, and then the
words stay away until it is over. Loading again from where the video is brings them back.

Times are whole numbers. `video` and `text` say from when until when each is loaded.
-/

structure Loaded where
  from_ : Int
  to : Int
  deriving DecidableEq, Repr

def Loaded.has (l : Loaded) (t : Int) : Prop := l.from_ ≤ t ∧ t ≤ l.to

structure Buffer where
  video : Loaded
  text : Loaded

/-- Loading goes on for both, from where the picture is loaded until `to` -/
def Buffer.loadOn (b : Buffer) (to : Int) : Buffer :=
  { video := { b.video with to := max b.video.to to }, text := { b.text with to := max b.text.to to } }

/-- A track just turned on: loaded from where loading is now, so nothing of it yet -/
def turnedOn (video : Loaded) : Buffer := { video, text := ⟨video.to, video.to⟩ }

/-- Loading again from where the video is -/
def again (now : Int) : Buffer := { video := ⟨now, now⟩, text := ⟨now, now⟩ }

/-- How much a video that is only starting may have without the words: loading again would make it start later -/
def slack (starting : Bool) : Int := if starting then 1000000 else 0

/-- `veraReload`: there is something ahead, so words are missing from it -/
def reload (own starting : Bool) (now ahead : Int) : Bool := own && decide (now + slack starting < ahead)

/-- What the player does when the track is turned on -/
def turnOn (starting : Bool) (now : Int) (video : Loaded) : Buffer :=
  if reload true starting now video.to then again now else turnedOn video

/-- What went wrong: with ten seconds loaded, a line two seconds ahead is never there, however long it loads. -/
theorem lost (to : Int) : ¬((turnedOn ⟨0, 10⟩).loadOn to).text.has 2 := by
  simp only [turnedOn, Buffer.loadOn, Loaded.has]
  omega

/-- **Every line comes**, once loading has got to it: from now on while it plays, and at a start from a second in. -/
theorem comes (starting : Bool) (now t to : Int) (video : Loaded)
    (later : now + slack starting ≤ t) (loaded : t ≤ to) : ((turnOn starting now video).loadOn to).text.has t := by
  have : 0 ≤ slack starting := by cases starting <;> decide
  unfold turnOn reload
  split
  · simp only [again, Buffer.loadOn, Loaded.has]; omega
  · rename_i h
    simp at h
    simp only [turnedOn, Buffer.loadOn, Loaded.has]
    omega

/-- A subtitle file of its own never makes the video load again: it's loaded whole, on its own. -/
theorem file_never (starting : Bool) (now ahead : Int) : reload false starting now ahead = false := rfl
