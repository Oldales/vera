/-!
# Sound that changes its channels on the way (`VeraSoundShape.kt`, `cpp/veraffmpeg.c`)

A copy's sound can go from stereo to 5.1 and back, at a studio's logo for one. Media3's FFmpeg decoder sets itself up for the first
sound it gets and never again: with fewer channels later it reads from nowhere, and that closes the app. So a decoder only gets sound
of one shape: at the first sample of another one it's drained and a new one goes on. A sample whose shape can't be told changes nothing.
-/

structure Sample where
  time : Int
  /-- `none`: it can't be told (another kind of sound, a damaged start) -/
  shape : Option Nat
  deriving DecidableEq, Repr

/-- What a decoder has been set up for, after a sample -/
def after (now : Option Nat) (s : Sample) : Option Nat := if s.shape.isSome then s.shape else now

/-- Whether this sample needs a decoder of its own -/
def another (now : Option Nat) (s : Sample) : Bool := now.isSome && s.shape.isSome && now != s.shape

/-- What each decoder gets; the first list goes to the one there is, set up for `now` -/
def feed (now : Option Nat) : List Sample → List (List Sample)
  | [] => [[]]
  | s :: rest => match feed (after now s) rest, another now s with
    | mine :: later, false => (s :: mine) :: later
    | mine :: later, true => [] :: (s :: mine) :: later
    | [], _ => [[s]]

theorem feed_ne (now : Option Nat) (l : List Sample) : feed now l ≠ [] := by
  cases l with
  | nil => simp [feed]
  | cons s rest => unfold feed; split <;> simp

/-- **Nothing is lost and the order stays** -/
theorem all_in_order (now : Option Nat) (l : List Sample) : (feed now l).flatten = l := by
  induction l generalizing now with
  | nil => simp [feed]
  | cons s rest ih =>
    have h := ih (after now s)
    have n := feed_ne (after now s) rest
    unfold feed
    split
    · rename_i e _; rw [e] at h; simpa using h
    · rename_i e _; rw [e] at h; simpa using h
    · rename_i e; exact absurd e n

/-- All the shapes in it that can be told are this one -/
def Only (n : Nat) (l : List Sample) : Prop := ∀ s ∈ l, ∀ m, s.shape = some m → m = n

/-- **A decoder gets one shape only**: the one there is what it's set up for, each later one a shape of its own -/
theorem one_shape (now : Option Nat) (l : List Sample) :
    (∀ d ∈ feed now l, ∃ n, Only n d) ∧ ∀ n, now = some n → ∀ mine later, feed now l = mine :: later → Only n mine := by
  induction l generalizing now with
  | nil =>
    constructor
    · intro d h; simp [feed] at h; subst h; exact ⟨0, by intro s h; simp at h⟩
    · intro n _ mine later e; simp [feed] at e; rw [e.1]; intro s h; simp at h
  | cons s rest ih =>
    have ⟨each, first⟩ := ih (after now s)
    have n := feed_ne (after now s) rest
    -- what goes with `s` is of its shape
    have with_s : ∀ mine later, feed (after now s) rest = mine :: later → ∃ k, Only k (s :: mine) ∧ ∀ m, after now s = some m → k = m := by
      intro mine later e
      cases h : after now s with
      | some k =>
        refine ⟨k, ?_, by intro m e; simpa using e⟩
        intro t ht m hm
        rcases List.mem_cons.mp ht with rfl | ht
        · simp [after, hm] at h; exact h
        · exact first k h mine later e t ht m hm
      | none =>
        have ⟨k, hk⟩ := each mine (by rw [e]; simp)
        refine ⟨k, ?_, by intro m e; simp at e⟩
        intro t ht m hm
        rcases List.mem_cons.mp ht with rfl | ht
        · simp [after, hm] at h
        · exact hk t ht m hm
    unfold feed
    split
    · rename_i mine later e same
      have ⟨k, hk, ha⟩ := with_s mine later e
      constructor
      · intro d hd
        rcases List.mem_cons.mp hd with rfl | hd
        · exact ⟨k, hk⟩
        · exact each d (by rw [e]; exact List.mem_cons_of_mem _ hd)
      · intro n hn mine' later' e'
        injection e' with e1 _
        have : after now s = some n := by
          cases hs : s.shape with
          | none => simp [after, hs, hn]
          | some m => simp [another, hs, hn] at same; simp [after, hs, same]
        rw [← e1, ← ha n this]; exact hk
    · rename_i mine later e _
      have ⟨k, hk, _⟩ := with_s mine later e
      constructor
      · intro d hd
        rcases List.mem_cons.mp hd with rfl | hd
        · exact ⟨0, by intro s h; simp at h⟩
        rcases List.mem_cons.mp hd with rfl | hd
        · exact ⟨k, hk⟩
        · exact each d (by rw [e]; exact List.mem_cons_of_mem _ hd)
      · intro n _ mine' later' e'
        injection e' with e1 _
        rw [← e1]; intro s h; simp at h
    · rename_i e; exact absurd e n

/-- **Sound that stays as it is keeps its decoder** -/
theorem no_needless_one (n : Nat) (l : List Sample) (h : Only n l) : feed (some n) l = [l] := by
  induction l with
  | nil => simp [feed]
  | cons s rest ih =>
    have r := ih (fun t ht => h t (List.mem_cons_of_mem _ ht))
    have hs := h s (by simp)
    have a : after (some n) s = some n := by
      cases e : s.shape with
      | none => simp [after, e]
      | some m => simp [after, e, hs m e]
    have b : another (some n) s = false := by
      cases e : s.shape with
      | none => simp [another, e]
      | some m => simp [another, e, hs m e]
    unfold feed
    rw [a, r, b]

/-!
## What no sample says (`cpp/veraffmpeg.c`)

Not every kind of sound says its shape from the outside, and a decoder can make other channels of the same sample (a part of it is damaged).
So the step that turns what FFmpeg decoded into what the player takes looks at each piece: `takes` is what its converter was set up for.
-/

structure Piece where
  /-- its channels, kind of number and rate -/
  kind : Nat
  /-- every channel it says it has is there -/
  whole : Bool
  deriving DecidableEq, Repr

structure Converter where
  takes : Nat
  makes : Nat
  deriving DecidableEq, Repr

/-- The converter after a piece, and the one it went through; `can` says whether FFmpeg has one from the first kind to the second -/
def convert (can : Nat → Nat → Bool) (now : Option Converter) (p : Piece) : Option Converter × Option Converter :=
  if !p.whole then (now, none) else
  match now with
  | some c => if c.takes = p.kind then (now, now)
    else if can p.kind c.makes then (some ⟨p.kind, c.makes⟩, some ⟨p.kind, c.makes⟩) else (now, none)
  | none => if can p.kind p.kind then (some ⟨p.kind, p.kind⟩, some ⟨p.kind, p.kind⟩) else (none, none)

/-- **No converter gets a piece it wasn't set up for, or one with a channel missing**: nothing is read from nowhere -/
theorem fits (can : Nat → Nat → Bool) (now : Option Converter) (p : Piece) (c : Converter) (h : (convert can now p).2 = some c) :
    c.takes = p.kind ∧ p.whole = true := by
  unfold convert at h
  cases w : p.whole <;> simp [w] at h
  cases now with
  | none => simp at h; split at h <;> simp at h; exact ⟨by rw [← h], rfl⟩
  | some d =>
    simp at h
    split at h
    · rename_i e; simp at h; exact ⟨h ▸ e, rfl⟩
    · split at h <;> simp at h; exact ⟨by rw [← h], rfl⟩

/-- **What comes out stays the same kind**, which is what the player was told once -/
theorem same_out (can : Nat → Nat → Bool) (d : Converter) (p : Piece) :
    ∃ e, (convert can (some d) p).1 = some e ∧ e.makes = d.makes ∧ ∀ c, (convert can (some d) p).2 = some c → c.makes = d.makes := by
  unfold convert
  cases p.whole <;> simp
  split
  · simp
  · split <;> simp
