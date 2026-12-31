/-
A copy with something cut out or put in, or one that runs a thousandth faster or slower, goes with the video in pieces: each has one
shift. This says which place of the copy is heard at which place of the video (section 1), where a cut goes (section 2), how the places
between two known ones are found out (section 3), and what counts as known (section 4).
Kotlin: `BorrowMap.kt`, `BorrowPieces.kt`. Times are whole numbers (microseconds in 1 and 2, milliseconds in 3 and 4).
-/
namespace BorrowPieces

/-! ## 1. Pieces -/

/-- From `a` up to `b` of the video the copy's place is `off` further on -/
structure Piece where
  a : Int
  b : Int
  off : Int
deriving DecidableEq, Repr

/-- `q` comes after `p`, in the video and in the copy -/
def After (p q : Piece) : Prop := p.b ≤ q.a ∧ p.b + p.off ≤ q.a + q.off

def Ordered (l : List Piece) : Prop := l.Pairwise After ∧ ∀ p ∈ l, p.a ≤ p.b

def toFile : List Piece → Int → Option Int
  | [], _ => none
  | p :: l, t => if p.a ≤ t ∧ t < p.b then some (t + p.off) else toFile l t

def toVideo : List Piece → Int → Option Int
  | [], _ => none
  | p :: l, f => if p.a ≤ f - p.off ∧ f - p.off < p.b then some (f - p.off) else toVideo l f

theorem toFile_mem {l : List Piece} {t f : Int} (h : toFile l t = some f) :
    ∃ p ∈ l, p.a ≤ t ∧ t < p.b ∧ f = t + p.off := by
  induction l with
  | nil => simp [toFile] at h
  | cons p l ih =>
    unfold toFile at h
    split at h
    · rename_i hp; injection h with h; exact ⟨p, by simp, hp.1, hp.2, h.symm⟩
    · obtain ⟨q, hq, r⟩ := ih h; exact ⟨q, by simp [hq], r⟩

/-- What is heard at a place of the video belongs exactly there -/
theorem there_and_back {l : List Piece} (o : Ordered l) {t f : Int} (h : toFile l t = some f) : toVideo l f = some t := by
  induction l with
  | nil => simp [toFile] at h
  | cons p l ih =>
    obtain ⟨pw, le⟩ := o
    rw [List.pairwise_cons] at pw
    unfold toFile at h
    unfold toVideo
    split at h
    · rename_i hp
      injection h with h
      have e : f - p.off = t := by omega
      simp [e, hp]
    · obtain ⟨q, hq, h1, h2, h3⟩ := toFile_mem h
      have af := pw.1 q hq
      unfold After at af
      have no : ¬ (p.a ≤ f - p.off ∧ f - p.off < p.b) := by omega
      simp only [no, ite_false]
      exact ih ⟨pw.2, fun x hx => le x (by simp [hx])⟩ h

/-- Later in the video is later in the copy: no word is heard twice, and none before the one that comes first -/
theorem in_order {l : List Piece} (o : Ordered l) {t u f g : Int} (ht : toFile l t = some f) (hu : toFile l u = some g) (h : t < u) :
    f < g := by
  induction l with
  | nil => simp [toFile] at ht
  | cons p l ih =>
    obtain ⟨pw, le⟩ := o
    rw [List.pairwise_cons] at pw
    have rest : Ordered l := ⟨pw.2, fun x hx => le x (by simp [hx])⟩
    unfold toFile at ht hu
    split at ht <;> split at hu
    · injection ht; injection hu; omega
    · injection ht
      obtain ⟨q, hq, h1, h2, h3⟩ := toFile_mem hu
      have af := pw.1 q hq; unfold After at af; omega
    · obtain ⟨q, hq, h1, h2, h3⟩ := toFile_mem ht
      have af := pw.1 q hq; unfold After at af; omega
    · exact ih rest ht hu

/-- One piece without an end is the one shift there was before -/
theorem one_shift (off a b t : Int) (h : a ≤ t ∧ t < b) : toFile [⟨a, b, off⟩] t = some (t + off) := by simp [toFile, h]

/-- A piece whose beginning lies before what the last one used of the copy begins later -/
def follow (p q : Piece) : Piece := { q with a := max q.a (max p.b (p.b + p.off - q.off)) }

theorem follow_after (p q : Piece) : After p (follow p q) := by simp only [After, follow]; omega

/-! ## 2. A cut -/

/-- The copy lacks this much of the video when its shift goes from `l` to `r` -/
def gap (l r : Int) : Int := max 0 (l - r)

def before (a c l : Int) : Piece := ⟨a, c, l⟩
def behind (c b l r : Int) : Piece := ⟨c + gap l r, b, r⟩

/-- It's at `c`, or somewhere from there to `d` when several places are nearly as good -/
theorem cut_in_order (a c d b l r : Int) (h : c ≤ d) : After (before a c l) (behind d b l r) := by
  simp only [After, before, behind, gap]; omega

/-- With something missing in the copy all of the copy is heard, and with something more in it all of the video has sound -/
theorem nothing_else_is_lost (c b l r : Int) :
    ((behind c b l r).a + r = c + l ∧ r ≤ l) ∨ ((behind c b l r).a = c ∧ l ≤ r) := by simp only [behind, gap]; omega

/-! ## 3. Between two places -/

/-- `a` and `b` are places where the shift is known, `w` is how much is compared at each. A look at `t` between them that finds one of
the two shifts takes that one's place. -/
def open_ (w a b : Int) : Int := b - (a + w)

theorem gets_smaller (w a b t : Int) (h1 : a < t) (h2 : t < b) : open_ w t b < open_ w a b ∧ open_ w a t < open_ w a b := by
  simp only [open_]; omega

/-- In the middle it's half of it each time, and what was compared is gone too -/
theorem halves (w a b t : Int) (h : 2 * t = a + w + b - w) (hw : 0 ≤ w) :
    2 * open_ w t b ≤ open_ w a b ∧ 2 * open_ w a t ≤ open_ w a b := by simp only [open_]; omega

/-- So half an hour is down to less than what's compared with the sound itself after eight looks -/
def left : Nat → Int → Int
  | 0, x => x
  | n + 1, x => left n (x / 2)

theorem eight_looks : left 8 1_800_000 ≤ 8_000 := by decide

/-- What's said about the stretch between two places -/
inductive Between where
  | same | cut (c d : Int) | unknown
deriving DecidableEq, Repr

def near (x y : Int) : Bool := decide (-60 ≤ x - y ∧ x - y ≤ 60)

/-- `found`: where the sound itself says the cut is, or from where to where it can be, when it says so -/
def between (l r : Int) (found : Option (Int × Int)) : Between :=
  if near l r then .same else match found with | some (c, d) => .cut c d | none => .unknown

/-- The other copy's sound may be heard at `t` between `a` and `b`; `none` is the video's own -/
def heard (w a b l r : Int) (what : Between) (t : Int) : Option Int :=
  match what with
  | .same => some l
  | .cut c d => if t < c then some l else if d + gap l r ≤ t then some r else none
  | .unknown => if t < a + w then some l else if b ≤ t then some r else none

/-- With two different shifts and no cut found nothing is guessed: only what was compared itself is heard -/
theorem never_guessed (w a b l r t : Int) (h : near l r = false) (h1 : a + w ≤ t) (h2 : t < b) :
    heard w a b l r (between l r none) t = none := by
  have x : ¬ t < a + w := by omega
  have y : ¬ b ≤ t := by omega
  simp [between, heard, h, x, y]

/-- Nor where the cut can be in several places -/
theorem not_where_it_could_be (w a b l r c d t : Int) (h1 : c ≤ t) (h2 : t < d + gap l r) : heard w a b l r (.cut c d) t = none := by
  have x : ¬ t < c := by omega
  have y : ¬ d + gap l r ≤ t := by omega
  simp [heard, x, y]

/-- Whatever is heard has a shift that was found -/
theorem only_what_was_found (w a b l r t x : Int) (what : Between) (h : heard w a b l r what t = some x) : x = l ∨ x = r := by
  unfold heard at h
  split at h
  · injection h with h; exact .inl h.symm
  · split at h
    · injection h with h; exact .inl h.symm
    · split at h
      · injection h with h; exact .inr h.symm
      · simp at h
  · split at h
    · injection h with h; exact .inl h.symm
    · split at h
      · injection h with h; exact .inr h.symm
      · simp at h

/-! ## 4. What counts -/

/-- A shift that's new has to be found at a second place close by. -/
def takes (known : List Int) (x : Int) (second : Option Int) : Bool :=
  known.any (near x) || match second with | some y => near x y | none => false

theorem new_ones_twice (known : List Int) (x : Int) (h : takes known x none = true) : ∃ y ∈ known, near x y = true := by
  simpa [takes] using h

/-- Another speed: with the slope taken off, all places have one shift. `k` in thousandths. -/
def level (k t s : Int) : Int := s * 1000 - k * t

def slope (k : Int) (l : List (Int × Int)) (m : Int) : Bool :=
  decide (4 ≤ l.length) && l.all fun (t, s) => decide (-60_000 ≤ level k t s - m ∧ level k t s - m ≤ 60_000)

theorem slope_needs_four (k m : Int) (l : List (Int × Int)) (h : slope k l m = true) : 4 ≤ l.length := by
  simp [slope] at h; exact h.1

/-- Four minutes apart, places can't have one shift and that slope too -/
theorem slope_or_shift (t u s v m : Int) (far : 240_000 < u - t) (h : slope 1 [(t, s), (u, v), (t, s), (u, v)] m = true) : s ≠ v := by
  simp [slope, level] at h; omega

/-- The player looks this far ahead, and at a place at least this often -/
def everyMs : Int := 300_000
def aheadMs : Int := 600_000

/-- Two places with one shift are only taken to have it all the way when they're close, or one between them has it too (or can't be told). -/
def settled (a b : Int) (askedBetween : Bool) : Bool := decide (b - a ≤ everyMs) || askedBetween

theorem far_apart_is_asked (a b : Int) (h : everyMs < b - a) : settled a b false = false := by simp [settled]; omega

end BorrowPieces
