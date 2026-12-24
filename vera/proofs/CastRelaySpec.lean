/- Casting a video whose sound the TV can't play (CastRelayPlan.kt, CastFmp4.kt, CastRelayStream.kt). The phone serves
   it as HLS: the picture as it is, the sound as AAC. The parts are cut at the picture's keyframes and asked for in any
   order (a seek), so what goes in each one can't depend on what was asked before. -/
namespace CastRelay

/-! ## What is converted -/

/-- `surround`: AAC of more than two channels. Only the file says so: a stream's name calls it plain, or says nothing. -/
inductive Sound | dts | dolby | surround | plain | unknown
  deriving DecidableEq

/-- Sound some TVs stay silent for, or (`surround`) end the video over before its first picture. -/
def Sound.risky : Sound → Bool
  | .dts | .dolby | .surround => true
  | .plain | .unknown => false

/-- What was found in the file: the track the viewer is to hear (by their languages), the one the TV would play by itself,
    whether those are two tracks, and whether it can be served in parts (a keyframe index, a picture that can be repacked). -/
structure Found where
  heard : Sound
  tv : Sound
  other : Bool
  servable : Bool
  deriving DecidableEq

/-- Open the file first? Not when its only sound is known to play on every TV: that goes straight there. A stream's name
    doesn't know which languages are in it, so with languages asked for (`asks`) only the player's word will do. -/
def look (said : Sound) (asks : Bool) : Bool := said != .plain || asks

def convert (said : Sound) (asks : Bool) (found : Option Found) : Bool :=
  look said asks && match found with
    | some f => f.servable && (f.heard.risky || f.tv.risky || f.other)
    | none => false

theorem convertedOnlyWhenNeeded (said : Sound) (asks : Bool) (found : Option Found) (h : convert said asks found = true) :
    ∃ f, found = some f ∧ f.servable = true ∧ (f.heard.risky = true ∨ f.tv.risky = true ∨ f.other = true) := by
  cases found with
  | none => simp [convert] at h
  | some f => simp [convert, or_assoc] at h; exact ⟨f, rfl, h.2⟩

/-- The TV's own track, and one that every TV plays: the file goes there itself, whatever was looked into. -/
theorem goodAsItIs (said : Sound) (asks : Bool) (f : Found) (ho : f.other = false) (hh : f.heard.risky = false)
    (ht : f.tv.risky = false) : convert said asks (some f) = false := by simp [convert, ho, hh, ht]

/-- With languages asked for, a file whose own first sound is another one is never left to the TV when it could be served. -/
theorem theirLanguage (said : Sound) (f : Found) (hv : f.servable = true) (ho : f.other = true) :
    convert said true (some f) = true := by simp [convert, look, hv, ho]

/-- A file that couldn't be opened or served is cast as it always was. -/
theorem elseAsBefore (said : Sound) (asks : Bool) (f : Found) (h : f.servable = false) :
    convert said asks none = false ∧ convert said asks (some f) = false := by simp [convert, h]

/-- No sound the TV may not play is left as it is when it could be converted. -/
theorem riskyAlwaysConverted (said : Sound) (asks : Bool) (f : Found) (hs : said ≠ .plain) (hv : f.servable = true)
    (hr : f.heard.risky = true ∨ f.tv.risky = true) : convert said asks (some f) = true := by
  rcases hr with hr | hr <;> simp [convert, look, hs, hv, hr]

/-! ## Which sound: the viewer's and the TV's -/

/-- A sound of the file: `main` is the file's own mark for the one to start with. -/
structure Track where
  id : Nat
  lang : Nat
  main : Bool
  deriving DecidableEq

def marked (ts : List Track) : Option Track := (ts.find? (·.main)).or ts.head?

/-- The one a TV plays by itself: receivers read the mark in MP4 only, and start an MKV's first. -/
def tvs (mp4 : Bool) (ts : List Track) : Option Track := if mp4 then marked ts else ts.head?

def inLanguage (ts : List Track) (l : Nat) : Option Track :=
  (ts.find? fun t => t.lang == l && t.main).or (ts.find? fun t => t.lang == l)

/-- The one the viewer is to hear: in the first of their languages the file has, there the marked one if any. -/
def heard (ts : List Track) (langs : List Nat) : Option Track := (langs.findSome? (inLanguage ts)).or (marked ts)

theorem inLanguage_lang (ts : List Track) (l : Nat) (t : Track) (h : inLanguage ts l = some t) : t.lang = l := by
  unfold inLanguage at h
  rcases Option.or_eq_some_iff.mp h with h | ⟨_, h⟩
  · have := List.find?_some h; simp at this; exact this.1
  · have := List.find?_some h; simpa using this

/-- Their first language, when the file has it. -/
theorem heardInTheirLanguage (ts : List Track) (l : Nat) (ls : List Nat) (h : ∃ t ∈ ts, t.lang = l) :
    ∃ t, heard ts (l :: ls) = some t ∧ t.lang = l := by
  obtain ⟨t, ht, hl⟩ := h
  have some' : (inLanguage ts l).isSome := by
    unfold inLanguage
    rw [Option.isSome_or]
    simp only [Bool.or_eq_true]
    exact Or.inr (List.find?_isSome.mpr ⟨t, ht, by simp [hl]⟩)
  obtain ⟨u, hu⟩ := Option.isSome_iff_exists.mp some'
  exact ⟨u, by simp [heard, List.findSome?, hu], inLanguage_lang ts l u hu⟩

/-- Of several in that language (audio description, say) the marked one. -/
theorem heardTheMarkedOne (ts : List Track) (l : Nat) (ls : List Nat) (h : ∃ t ∈ ts, t.lang = l ∧ t.main = true) :
    ∃ t, heard ts (l :: ls) = some t ∧ t.lang = l ∧ t.main = true := by
  obtain ⟨t, ht, hl, hm⟩ := h
  have some' : (ts.find? fun t => t.lang == l && t.main).isSome := List.find?_isSome.mpr ⟨t, ht, by simp [hl, hm]⟩
  obtain ⟨u, hu⟩ := Option.isSome_iff_exists.mp some'
  have hp := List.find?_some hu
  simp at hp
  exact ⟨u, by simp [heard, List.findSome?, inLanguage, hu], hp⟩

/-- A file with one sound never goes through the phone for its language. -/
theorem oneSound (mp4 : Bool) (t : Track) (langs : List Nat) : heard [t] langs = tvs mp4 [t] := by
  have one : marked [t] = some t := by cases h : t.main <;> simp [marked, h]
  have tv : tvs mp4 [t] = some t := by cases mp4 <;> simp [tvs, one]
  have each : ∀ l u, inLanguage [t] l = some u → u = t := by
    intro l u h
    unfold inLanguage at h
    rcases Option.or_eq_some_iff.mp h with h | ⟨_, h⟩ <;> simpa using List.mem_of_find?_eq_some h
  rw [tv]
  unfold heard
  cases h : langs.findSome? (inLanguage [t]) with
  | none => simp [one]
  | some u =>
    obtain ⟨l, _, hl⟩ := List.exists_of_findSome?_eq_some h
    simp [each l u hl]

/-- An MKV with the dub first and the original marked: the TV would start the dub. -/
example : heard [⟨1, 0, false⟩, ⟨2, 1, true⟩] [1, 0] = some ⟨2, 1, true⟩ ∧ tvs false [⟨1, 0, false⟩, ⟨2, 1, true⟩] = some ⟨1, 0, false⟩ := by
  decide

/-! ## Where the parts begin -/

/-- Keyframe times at least `gap` apart, after `last`. -/
def cutsAfter (gap last : Nat) : List Nat → List Nat
  | [] => []
  | k :: ks => if last + gap ≤ k then k :: cutsAfter gap k ks else cutsAfter gap last ks

/-- The first keyframe always begins the first part. -/
def cuts (gap : Nat) : List Nat → List Nat
  | [] => []
  | k :: ks => k :: cutsAfter gap k ks

theorem cutsAfter_mem (gap : Nat) : ∀ (ks : List Nat) (last t : Nat), t ∈ cutsAfter gap last ks → t ∈ ks ∧ last + gap ≤ t := by
  intro ks
  induction ks with
  | nil => intro _ _ h; simp [cutsAfter] at h
  | cons k ks ih =>
    intro last t h
    unfold cutsAfter at h
    split at h
    · rcases List.mem_cons.mp h with rfl | h
      · exact ⟨by simp, by assumption⟩
      · have := ih k t h; exact ⟨by simp [this.1], by omega⟩
    · have := ih last t h; exact ⟨by simp [this.1], this.2⟩

/-- Every part begins at a keyframe of the file. -/
theorem cutsAreKeyframes (gap : Nat) (ks : List Nat) (t : Nat) (h : t ∈ cuts gap ks) : t ∈ ks := by
  cases ks with
  | nil => simp [cuts] at h
  | cons k ks =>
    rcases List.mem_cons.mp h with rfl | h
    · simp
    · simp [(cutsAfter_mem gap ks k t h).1]

theorem cutsAfter_apart (gap : Nat) : ∀ (ks : List Nat) (last : Nat), (cutsAfter gap last ks).Pairwise (fun a b => a + gap ≤ b) := by
  intro ks
  induction ks with
  | nil => intro _; simp [cutsAfter]
  | cons k ks ih =>
    intro last
    unfold cutsAfter
    split
    · exact List.Pairwise.cons (fun t h => (cutsAfter_mem gap ks k t h).2) (ih k)
    · exact ih last

/-- Parts are never shorter than asked for (the last one may be), and so in order. -/
theorem cutsApart (gap : Nat) (ks : List Nat) : (cuts gap ks).Pairwise (fun a b => a + gap ≤ b) := by
  cases ks with
  | nil => simp [cuts]
  | cons k ks => exact List.Pairwise.cons (fun t h => (cutsAfter_mem gap ks k t h).2) (cutsAfter_apart gap ks k)

/-! ## Which part a picture or a sound frame goes in -/

/-- The part a time is in: how many later parts have begun by then. -/
def part (cs : List Nat) (t : Nat) : Nat := (cs.filter (· ≤ t)).length - 1

/-- The part never goes back as time goes on. -/
theorem partMono (cs : List Nat) (a b : Nat) (h : a ≤ b) : part cs a ≤ part cs b := by
  have : (cs.filter (· ≤ a)).length ≤ (cs.filter (· ≤ b)).length := by
    induction cs with
    | nil => simp
    | cons c cs ih => simp only [List.filter_cons]; split <;> split <;> simp_all <;> omega
  unfold part; omega

/-- Sound frame `k` (1024 samples each) starts at `k * 1024 / rate` seconds; `cut` is in microseconds. -/
def firstFrame (rate cut : Nat) : Nat := (cut * rate + (1024 * 1000000 - 1)) / (1024 * 1000000)

theorem firstFrame_le (rate cut k : Nat) : firstFrame rate cut ≤ k ↔ cut * rate ≤ k * (1024 * 1000000) := by
  unfold firstFrame; omega

/-- Counting frames from each cut puts every one in exactly one part: the one its start is in. None is missing or sent
    twice where two parts meet, whichever was asked for first. -/
theorem everyFrameOnce (rate k : Nat) (a b : Nat) :
    (firstFrame rate a ≤ k ∧ k < firstFrame rate b) ↔ (a * rate ≤ k * (1024 * 1000000) ∧ k * (1024 * 1000000) < b * rate) := by
  have hb := firstFrame_le rate b k
  rw [firstFrame_le]; omega

theorem firstFrameMono (rate a b : Nat) (h : a ≤ b) : firstFrame rate a ≤ firstFrame rate b := by
  rw [firstFrame_le]
  exact Nat.le_trans (Nat.mul_le_mul_right rate h) ((firstFrame_le rate b _).mp (Nat.le_refl _))

/-! ## Decoding times

The file only says when each picture is shown (`p`), in the order they are decoded. Its decoding time is the smallest
shown time still waiting (`m`), but never later than the picture itself or any that waits is shown, all of them `d`
later, nor earlier than the one before. -/

def minOf : List Nat → Nat → Nat
  | [], m => m
  | p :: ps, m => minOf ps (min p m)

theorem minOf_le (ps : List Nat) : ∀ m, minOf ps m ≤ m ∧ ∀ p ∈ ps, minOf ps m ≤ p := by
  induction ps with
  | nil => intro m; simp [minOf]
  | cons q ps ih =>
    intro m
    have h := ih (min q m)
    simp only [minOf, List.mem_cons, forall_eq_or_imp]
    exact ⟨by omega, by omega, h.2⟩

/-- `waiting`: the shown times (already `d` later) of this picture and those read after it. -/
def decodeAt (last m : Nat) (p : Nat) (waiting : List Nat) : Nat := max last (min m (minOf waiting p))

/-- No picture is decoded after it is shown, as long as the one before wasn't later than any that waited then. -/
theorem decodedBeforeShown (last m p : Nat) (waiting : List Nat) (h : last ≤ minOf waiting p) :
    decodeAt last m p waiting ≤ p ∧ ∀ q ∈ waiting, decodeAt last m p waiting ≤ q := by
  have := minOf_le waiting p
  unfold decodeAt
  exact ⟨by omega, fun q hq => by have := this.2 q hq; omega⟩

theorem decodedInOrder (last m p : Nat) (waiting : List Nat) : last ≤ decodeAt last m p waiting := by
  unfold decodeAt; omega

/-! ## Which part comes next -/

/-- The stream is ready for `at` when the part before it was sent whole; otherwise it begins again at that part. -/
structure Stream where
  next : Nat
  whole : Bool
  deriving DecidableEq

def asked (s : Stream) (n : Nat) : Bool := s.whole && s.next == n  -- carry on, or begin again

/-- A part that was cut off is never carried on from its middle. -/
theorem cutOffBeginsAgain (n m : Nat) : asked { next := n, whole := false } m = false := by simp [asked]

theorem carriesOnOnlyInOrder (s : Stream) (n : Nat) (h : asked s n = true) : s.next = n ∧ s.whole = true := by
  simp [asked] at h; exact ⟨h.2, h.1⟩

/-! ## Whose turn it is

One reader makes every part, one at a time. `line` holds the asks not yet answered, in the order of the video; the
first one is being sent (CastRelayQueue.kt). An ask is its part and a number of its own: the TV can drop a part it
waits for and ask for it again. -/

abbrev Asks := List (Nat × Nat)

def isIn (line : Asks) (n : Nat) : Bool := line.any (·.1 == n)

def follows (line : Asks) (n : Nat) : Bool := match line.getLast? with
  | some a => a.1 + 1 == n
  | none => false

/-- The next part waits for those before it. One asked for again takes the place it had. Any other ends the rest: the TV
    went elsewhere. -/
def ask (line : Asks) (n who : Nat) : Asks :=
  if isIn line n then line.map fun a => if a.1 = n then (n, who) else a
  else if follows line n then line ++ [(n, who)]
  else [(n, who)]

/-- Sent, or given up by the TV. -/
def done (line : Asks) (a : Nat × Nat) : Asks := line.filter (· != a)

def sending (line : Asks) : Option (Nat × Nat) := line.head?

/-- Asking for the next part early never ends the one being sent. -/
theorem nextWaits (line : Asks) (n who : Nat) (hi : isIn line n = false) (h : follows line n = true) :
    sending (ask line n who) = sending line := by
  cases line with
  | nil => simp [follows] at h
  | cons a as => simp [ask, sending, hi, h]

/-- Nor does asking again for one that waits: a TV that gave up on it too early can't stop the one before it. -/
theorem waitingAgainWaits (a : Nat × Nat) (as : Asks) (n who : Nat) (h : isIn as n = true) (hn : a.1 ≠ n) :
    sending (ask (a :: as) n who) = some a := by
  have : isIn (a :: as) n = true := by simp_all [isIn]
  simp [ask, sending, this, hn]

/-- A skip is sent at once, and so is the part being sent when it's asked for again. -/
theorem elsewhereAtOnce (line : Asks) (n who : Nat) (hi : isIn line n = false) (h : follows line n = false) :
    sending (ask line n who) = some (n, who) := by simp [ask, sending, hi, h]

theorem againAtOnce (a : Nat × Nat) (as : Asks) (who : Nat) : sending (ask (a :: as) a.1 who) = some (a.1, who) := by
  have : isIn (a :: as) a.1 = true := by simp [isIn]
  simp [ask, sending, this]

/-- What was asked for last is always in the line, and the line only gets shorter: it gets its turn. -/
theorem lastAskIsKept (line : Asks) (n who : Nat) : (n, who) ∈ ask line n who := by
  unfold ask
  split
  · rename_i h
    obtain ⟨a, ha, hn⟩ := List.any_eq_true.mp h
    exact List.mem_map.mpr ⟨a, ha, by simp_all⟩
  · split <;> simp

theorem doneShortens (line : Asks) (a : Nat × Nat) (h : sending line = some a) : (done line a).length < line.length := by
  cases line with
  | nil => simp [sending] at h
  | cons b as =>
    simp only [sending, List.head?_cons, Option.some.injEq] at h
    have := List.length_filter_le (· != a) as
    simp [done, h]; omega

/-- One ask for each part, in the order of the video. -/
def Ordered (line : Asks) : Prop := (line.map (·.1)).Pairwise (· < ·)

theorem Ordered.last (line : Asks) (h : Ordered line) (z : Nat × Nat) (hz : line.getLast? = some z) :
    ∀ a ∈ line, a.1 ≤ z.1 := by
  obtain ⟨front, rfl⟩ := List.getLast?_eq_some_iff.mp hz
  intro a ha
  rcases List.mem_append.mp ha with ha | ha
  · simp only [Ordered, List.map_append, List.pairwise_append] at h
    exact Nat.le_of_lt (h.2.2 a.1 (List.mem_map_of_mem ha) z.1 (by simp))
  · simp at ha; simp [ha]

theorem askInOrder (line : Asks) (n who : Nat) (h : Ordered line) : Ordered (ask line n who) := by
  unfold ask
  split
  · have : (line.map fun a => if a.1 = n then (n, who) else a).map (·.1) = line.map (·.1) := by
      simp only [List.map_map]
      exact List.map_congr_left fun a _ => by simp only [Function.comp]; split <;> simp_all
    simpa [Ordered, this] using h
  · split
    · rename_i hf
      unfold follows at hf
      split at hf
      · rename_i z hz
        have hl := Ordered.last line h z hz
        simp only [Ordered, List.map_append, List.pairwise_append]
        refine ⟨h, by simp, fun a ha b hb => ?_⟩
        obtain ⟨c, hc, rfl⟩ := List.mem_map.mp ha
        have := hl c hc
        simp at hb hf
        omega
      · simp at hf
    · simp [Ordered]

theorem doneInOrder (line : Asks) (a : Nat × Nat) (h : Ordered line) : Ordered (done line a) :=
  h.sublist (List.filter_sublist.map _)

end CastRelay
