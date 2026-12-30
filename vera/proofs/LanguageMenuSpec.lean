/-!
# The player's Subtitles and Audio menus: one row a language

The players and the cast sheet list languages, not files. A tap on a language plays its best version; a tap on the one that
plays opens its versions. `VeraLanguageMenu` (`main/.../playback/VeraLanguageMenu.kt`) mirrors this file and
`VeraLanguageMenuTest` checks the same cases.

* `all`: the languages there are now, each once, in the order the long list has them (by name). More can come while the
  menu is open: other copies are asked as Audio opens, and addons answer late.
* `wanted`: the viewer's own languages, most wanted first.
* `keep`: the language that plays and the one just picked.
* A language gets its place when it is first seen since the menu opened, and keeps it: on the menu itself (`base`) or under
  *More languages* (`more`). Up to `onePage` languages are all on the menu itself. With more, it has the `firstRows` first
  wanted ones. `main` is what the menu shows: `base`, and those of `more` that were in `keep` at some moment.
-/

namespace LanguageMenu

def onePage : Nat := 5
def firstRows : Nat := 3

structure Rows where
  main : List Nat
  base : List Nat
  more : List Nat
deriving Repr, DecidableEq

def Rows.opened : Rows := ⟨[], [], []⟩

/-- The viewer's languages there are. -/
def first (all wanted : List Nat) : List Nat := wanted.eraseDups.filter (· ∈ all)

/-- Whether they all go on the menu itself. -/
def fits (r : Rows) (all : List Nat) : Bool := r.more.isEmpty && decide (all.length ≤ onePage)

/-- The languages that belong on the menu itself; the first there are when it opens and none is the viewer's. -/
def belong (r : Rows) (all wanted : List Nat) : List Nat :=
  if fits r all then first all wanted ++ all.filter (· ∉ first all wanted)
  else (if first all wanted = [] ∧ r.base = [] then all else first all wanted).take firstRows

/-- `l` with those of `new` it doesn't have at its end, each once. -/
def add (l : List Nat) : List Nat → List Nat
  | [] => l
  | x :: new => if x ∈ l then add l new else add (l ++ [x]) new

/-- (one that is under More languages already stays there) -/
def base' (r : Rows) (all wanted : List Nat) : List Nat := add r.base ((belong r all wanted).filter (· ∉ r.more))
def more' (r : Rows) (all wanted : List Nat) : List Nat := add r.more (all.filter (· ∉ base' r all wanted))

/-- The rows after a look at the languages there are now. -/
def look (r : Rows) (all wanted keep : List Nat) : Rows :=
  { main := add (add r.main (base' r all wanted)) (keep.filter (· ∈ all))
    base := base' r all wanted
    more := more' r all wanted }

theorem add_keeps (l new : List Nat) : l <+: add l new := by
  induction new generalizing l with
  | nil => exact List.prefix_refl l
  | cons x new ih =>
    unfold add
    split
    · exact ih l
    · exact (List.prefix_append l [x]).trans (ih _)

theorem mem_add {l new : List Nat} {x : Nat} : x ∈ add l new ↔ x ∈ l ∨ x ∈ new := by
  induction new generalizing l with
  | nil => simp [add]
  | cons y new ih =>
    unfold add
    split
    · rename_i h
      rw [ih, List.mem_cons]
      constructor
      · rintro (h' | h') <;> simp [h']
      · rintro (h' | rfl | h')
        · exact .inl h'
        · exact .inl h
        · exact .inr h'
    · rw [ih]; simp [or_assoc]

theorem add_once {l : List Nat} (new : List Nat) (h : l.Nodup) : (add l new).Nodup := by
  induction new generalizing l with
  | nil => exact h
  | cons x new ih =>
    unfold add
    split
    · exact ih h
    · rename_i hx
      refine ih ?_
      rw [List.nodup_append]
      refine ⟨h, by simp, ?_⟩
      intro a ha b hb
      simp at hb
      subst hb
      intro he
      exact hx (he ▸ ha)

theorem add_nothing (l new : List Nat) (h : ∀ x ∈ new, x ∈ l) : add l new = l := by
  induction new with
  | nil => rfl
  | cons x new ih =>
    unfold add
    simp only [h x (by simp), ite_true]
    exact ih (fun y hy => h y (by simp [hy]))

/-- No row moves or goes, whatever is picked, turned off, or comes in late: new ones only come after those there were. -/
theorem no_row_moves (r : Rows) (all wanted keep : List Nat) : r.main <+: (look r all wanted keep).main :=
  (add_keeps _ _).trans (add_keeps _ _)

/-- Nor under More languages. -/
theorem no_row_moves_in_more (r : Rows) (all wanted keep : List Nat) : r.more <+: (look r all wanted keep).more :=
  add_keeps _ _

/-- No row is there twice (two with one key close the app). -/
theorem each_once (r : Rows) (all wanted keep : List Nat) (hm : r.main.Nodup) (ho : r.more.Nodup) :
    (look r all wanted keep).main.Nodup ∧ (look r all wanted keep).more.Nodup :=
  ⟨add_once _ (add_once _ hm), add_once _ ho⟩

/-- No language is lost: each one is on the menu or under More languages. -/
theorem every_language_listed (r : Rows) (all wanted keep : List Nat) (l : Nat) (h : l ∈ all) :
    l ∈ (look r all wanted keep).main ∨ l ∈ (look r all wanted keep).more := by
  by_cases hb : l ∈ base' r all wanted
  · left; simp [look, mem_add, hb]
  · right; simp [look, more', mem_add, h, hb]

/-- The language that plays is always on the menu itself, with its tick. -/
theorem playing_on_the_menu (r : Rows) (all wanted keep : List Nat) (l : Nat) (there : l ∈ all) (plays : l ∈ keep) :
    l ∈ (look r all wanted keep).main := by
  simp [look, mem_add, there, plays]

theorem belong_there (r : Rows) (all wanted : List Nat) (x : Nat) (hx : x ∈ belong r all wanted) : x ∈ all := by
  unfold belong at hx
  split at hx
  · rcases List.mem_append.1 hx with h | h
    · simp [first] at h; exact h.2
    · exact (List.mem_filter.1 h).1
  · have h := List.mem_of_mem_take hx
    split at h
    · exact h
    · simp [first] at h; exact h.2

/-- Looking again at the same languages changes nothing, so it doesn't matter how often the menu is drawn. -/
theorem looking_twice (r : Rows) (all wanted keep : List Nat) :
    look (look r all wanted keep) all wanted keep = look r all wanted keep := by
  have hb : base' (look r all wanted keep) all wanted = base' r all wanted := by
    show add (base' r all wanted) _ = _
    apply add_nothing
    intro x hx
    have hx := List.mem_filter.1 hx
    have hn : x ∉ more' r all wanted := of_decide_eq_true hx.2
    by_cases h : x ∈ base' r all wanted
    · exact h
    · exact absurd (by simp [more', mem_add, belong_there _ _ _ _ hx.1, h]) hn
  have hm : more' (look r all wanted keep) all wanted = more' r all wanted := by
    unfold more'
    rw [hb]
    show add (more' r all wanted) _ = _
    apply add_nothing
    intro x hx
    unfold more'
    exact mem_add.2 (.inr hx)
  have hmain : (look (look r all wanted keep) all wanted keep).main = (look r all wanted keep).main := by
    show add (add (look r all wanted keep).main (base' (look r all wanted keep) all wanted)) _ = _
    rw [hb, add_nothing (look r all wanted keep).main (base' r all wanted) (by intro x hx; simp [look, mem_add, hx])]
    apply add_nothing
    intro x hx
    exact mem_add.2 (.inr hx)
  calc look (look r all wanted keep) all wanted keep
      = ⟨(look (look r all wanted keep) all wanted keep).main, base' (look r all wanted keep) all wanted,
          more' (look r all wanted keep) all wanted⟩ := rfl
    _ = _ := by rw [hmain, hb, hm]; rfl

/-! ## The version a tap on a language plays -/

/-- `plays`: this phone can play it. `partial_`: signs only, or a commentary. `far`: from another copy, or an addon's file
rather than the video's own (the higher, the further). -/
structure Version where
  plays : Bool
  partial_ : Bool
  far : Nat
deriving Repr, DecidableEq

def cost (v : Version) : Nat × Nat × Nat := (if v.plays then 0 else 1, if v.partial_ then 1 else 0, v.far)

/-- Whether `a` comes before `b` for good reason. -/
def better (a b : Version) : Bool :=
  let (a1, a2, a3) := cost a
  let (b1, b2, b3) := cost b
  a1 < b1 || (a1 == b1 && (a2 < b2 || (a2 == b2 && a3 < b3)))

/-- The first of the best ones: a later one only takes over when it is better. -/
def best : List Version → Option Version
  | [] => none
  | v :: rest => match best rest with
    | none => some v
    | some b => if better b v then some b else some v

theorem best_there : ∀ (l : List Version) (b : Version), best l = some b → b ∈ l
  | [], _, h => by simp [best] at h
  | v :: rest, b, h => by
    unfold best at h
    split at h
    · simp_all
    · rename_i c hc
      split at h
      · have := best_there rest c hc; simp_all
      · simp_all

theorem best_of_some : ∀ l : List Version, l ≠ [] → ∃ b, best l = some b
  | [], h => absurd rfl h
  | v :: rest, _ => by
    unfold best
    split
    · exact ⟨v, rfl⟩
    · split
      · exact ⟨_, rfl⟩
      · exact ⟨v, rfl⟩

/-- `a` is one a tap may play: a whole one this phone can play. -/
def whole (v : Version) : Bool := v.plays && !v.partial_

theorem whole_wins (a b : Version) (ha : whole a = true) (hb : whole b = false) : better a b = true ∧ better b a = false := by
  obtain ⟨ap, aq, af⟩ := a
  obtain ⟨bp, bq, bf⟩ := b
  cases ap <;> cases aq <;> cases bp <;> cases bq <;> simp_all [whole, better, cost]

/-- A tap on a language never plays signs only, a commentary or one the phone can't play while it has a whole one. -/
theorem tap_plays_a_whole_one : ∀ (l : List Version), (∃ v ∈ l, whole v = true) → ∃ b, best l = some b ∧ whole b = true
  | [], h => by simp at h
  | v :: rest, h => by
    unfold best
    by_cases hr : ∃ w ∈ rest, whole w = true
    · obtain ⟨b, hb, hw⟩ := tap_plays_a_whole_one rest hr
      rw [hb]
      simp only
      by_cases hv : whole v = true
      · split
        · exact ⟨b, rfl, hw⟩
        · exact ⟨v, rfl, hv⟩
      · have := (whole_wins b v hw (by simpa using hv)).1
        simp [this, hw]
    · have hv : whole v = true := by
        obtain ⟨w, hw, hp⟩ := h
        rcases List.mem_cons.1 hw with rfl | hw
        · exact hp
        · exact absurd ⟨w, hw, hp⟩ hr
      split
      · exact ⟨v, rfl, hv⟩
      · rename_i c hc
        have hcw : whole c = false := by
          have := best_there rest c hc
          cases hx : whole c
          · rfl
          · exact absurd ⟨c, this, hx⟩ hr
        have := (whole_wins v c hv hcw).2
        simp [this, hv]

/-- One that couldn't be had makes way for the next; when none is left, the best one is tried again. -/
def choice (l : List (Version × Bool)) : Option Version :=
  match best ((l.filter (fun v => !v.2)).map (·.1)) with
  | some b => some b
  | none => best (l.map (·.1))

/-- A failure doesn't make a tap play signs or a commentary while there is another whole one to try. -/
theorem choice_plays_a_whole_one (l : List (Version × Bool)) (h : ∃ v ∈ l, whole v.1 = true ∧ v.2 = false) :
    ∃ b, choice l = some b ∧ whole b = true := by
  obtain ⟨v, hv, hw, hf⟩ := h
  obtain ⟨b, hb, hbw⟩ := tap_plays_a_whole_one ((l.filter (fun v => !v.2)).map (·.1))
    ⟨v.1, List.mem_map.2 ⟨v, List.mem_filter.2 ⟨hv, by simp [hf]⟩, rfl⟩, hw⟩
  exact ⟨b, by simp [choice, hb], hbw⟩

/-- A tap always has something to play. -/
theorem choice_there (l : List (Version × Bool)) (h : l ≠ []) : ∃ b, choice l = some b := by
  unfold choice
  split
  · exact ⟨_, rfl⟩
  · exact best_of_some _ (by simpa using h)

/-! ## What a tap on a language does -/

inductive Tap where
  /-- plays its best version -/
  | play
  /-- opens its versions, or closes them -/
  | versions
  /-- another language was on its way: this one stays -/
  | keep
  | nothing
deriving Repr, DecidableEq

/-- `plays`: it's the language that plays. `getting`: another copy's sound is on its way. `count`: its versions. -/
def tap (plays getting : Bool) (count : Nat) : Tap :=
  if !plays then .play else if getting then .keep else if count > 1 then .versions else .nothing

/-- A tap never starts the language that plays anew. -/
theorem playing_never_restarts (getting : Bool) (count : Nat) : tap true getting count ≠ .play := by
  unfold tap
  cases getting <;> by_cases h : count > 1 <;> simp [h]

/-- One with a single version has nothing to open. -/
theorem single_opens_nothing (plays getting : Bool) : tap plays getting 1 ≠ .versions := by
  cases plays <;> cases getting <;> simp [tap]

/-! ## Dub-matching subtitle versions

When the audio that plays is a dub (`audio ≠ orig`, or it comes from another copy via Borrow Audio) and the viewer picks
subtitles in that same language, the versions that match the dub rank first:
1. the borrowed copy's own subtitle track (caption/SDH before plain),
2. explicit dub / CC / SDH tracks (in-file, with-stream, from-addon),
3. regular full tracks (in-file, with-stream, from-addon).

When the audio is NOT a dub (or for any other subtitle language), regular full tracks stay ahead of CC/SDH within each
source, and closer sources still beat farther ones. Signs-only tracks stay partial and never beat a full track. -/

/-- The spoken language of a dub, or `none` when the audio is original or unknown. -/
def dubLanguage (audio orig : Option Nat) (borrowed : Bool) : Option Nat :=
  match audio with
  | none => none
  | some a =>
    if borrowed then some a
    else match orig with
      | some o => if a ≠ o then some a else none
      | none => none

/-- A subtitle track in one language. `source`: 0 = in file, 1 = with stream, 2 = from addon, 3 = from another copy. -/
structure SubTrack where
  signs : Bool
  borrowed : Bool
  caption : Bool
  source : Nat
deriving Repr, DecidableEq

def subFar (dub : Bool) (t : SubTrack) : Nat :=
  if dub then
    if t.borrowed then (if t.caption then 0 else 1)
    else if t.caption then 2 + t.source
    else 6 + t.source
  else
    if t.borrowed then 8
    else 2 * t.source + (if t.caption then 1 else 0)

def subVersion (dub : Bool) (t : SubTrack) : Version :=
  { plays := true, partial_ := t.signs, far := subFar dub t }

/-- Playing the title's own language is not a dub. -/
theorem original_audio_not_dub (l : Nat) : dubLanguage (some l) (some l) false = none := by
  simp [dubLanguage]

/-- Without a known original language, an in-file audio track is not assumed to be a dub. -/
theorem unknown_original_not_dub (l : Nat) : dubLanguage (some l) none false = none := rfl

/-- Playing a different language than the title was made in is a dub. -/
theorem different_audio_is_dub (a o : Nat) (h : a ≠ o) : dubLanguage (some a) (some o) false = some a := by
  simp [dubLanguage, h]

/-- Borrowed audio is always treated as a dub for matching its copy's subtitles. -/
theorem borrowed_audio_is_dub (a : Nat) (orig : Option Nat) : dubLanguage (some a) orig true = some a := by
  simp [dubLanguage]

/-- On a dub, a full subtitle from the borrowed copy beats every non-borrowed track. -/
theorem dub_borrowed_beats_own (a b : SubTrack) (ha : a.signs = false) (hb : b.signs = false)
    (hab : a.borrowed = true) (hbb : b.borrowed = false) :
    better (subVersion true a) (subVersion true b) = true := by
  obtain ⟨as, ab, ac, asrc⟩ := a
  obtain ⟨bs, bb, bc, bsrc⟩ := b
  subst ha; subst hb; subst hab; subst hbb
  cases ac <;> cases bc <;> simp [subVersion, subFar, better, cost] <;> omega

/-- On a dub, among full borrowed tracks, an explicit caption/SDH track beats a plain one. -/
theorem dub_borrowed_caption_first (a b : SubTrack) (ha : a.signs = false) (hb : b.signs = false)
    (hab : a.borrowed = true) (hbb : b.borrowed = true) (hac : a.caption = true) (hbc : b.caption = false) :
    better (subVersion true a) (subVersion true b) = true := by
  simp [subVersion, subFar, better, cost, ha, hb, hab, hbb, hac, hbc]

/-- On a dub, an explicit dub/CC/SDH track (`source ≤ 3`, including from another copy) beats every regular non-borrowed track. -/
theorem dub_caption_beats_regular (a b : SubTrack) (ha : a.signs = false) (hb : b.signs = false)
    (hab : a.borrowed = false) (hbb : b.borrowed = false) (hac : a.caption = true) (hbc : b.caption = false)
    (hs : a.source ≤ 3) :
    better (subVersion true a) (subVersion true b) = true := by
  simp [subVersion, subFar, better, cost, ha, hb, hab, hbb, hac, hbc]
  omega

/-- Phone menu rank (`BorrowSubtitleRules.phoneMenuRank`): rows that came while the sheet was open stay last (100);
    on a dub, `subFar true`; otherwise same-length copy (3) ahead of addon (4) with plain before SDH within each place. -/
def phoneCopyPlace (source : Nat) (sameLength : Bool) : Nat :=
  if source == 3 then (if sameLength then 3 else 6) else source * 2

def phoneFar (dub sameLength cameLate : Bool) (t : SubTrack) : Nat :=
  if cameLate then 100
  else if dub then subFar true t
  else if t.borrowed then 14
  else phoneCopyPlace t.source sameLength * 2 + (if t.caption then 1 else 0)

theorem phone_came_late_is_last (dub sameLength : Bool) (t : SubTrack) (hs : t.source ≤ 3) :
    phoneFar dub sameLength false t < phoneFar dub sameLength true t := by
  obtain ⟨s, b, c, src⟩ := t
  simp only at hs
  cases dub <;> cases sameLength <;> cases b <;> cases c <;>
    simp [phoneFar, subFar, phoneCopyPlace] <;>
    (try split) <;> omega

theorem phone_not_dub_same_length_copy_beats_addon (ca cb : Bool) :
    phoneFar false true false ⟨false, false, ca, 3⟩ < phoneFar false false false ⟨false, false, cb, 2⟩ := by
  cases ca <;> cases cb <;> decide

theorem phone_not_dub_plain_beats_caption (source : Nat) (sameLength : Bool) :
    phoneFar false sameLength false ⟨false, false, false, source⟩ <
    phoneFar false sameLength false ⟨false, false, true, source⟩ := by
  simp [phoneFar]

/-- Not on a dub, a regular full track beats a CC/SDH track from the same source. -/
theorem not_dub_regular_beats_caption (a b : SubTrack) (ha : a.signs = false) (hb : b.signs = false)
    (hab : a.borrowed = false) (hbb : b.borrowed = false) (hac : a.caption = false) (hbc : b.caption = true)
    (hs : a.source = b.source) :
    better (subVersion false a) (subVersion false b) = true := by
  simp [subVersion, subFar, better, cost, ha, hb, hab, hbb, hac, hbc, hs]

/-- Not on a dub, a closer source (e.g. with-stream SDH) still beats a farther source (from-addon regular). -/
theorem not_dub_closer_source_wins (a b : SubTrack) (ha : a.signs = false) (hb : b.signs = false)
    (hab : a.borrowed = false) (hbb : b.borrowed = false) (hs : a.source < b.source) :
    better (subVersion false a) (subVersion false b) = true := by
  obtain ⟨as, ab, ac, asrc⟩ := a
  obtain ⟨bs, bb, bc, bsrc⟩ := b
  subst ha; subst hb; subst hab; subst hbb
  simp only at hs
  cases ac <;> cases bc <;> simp [subVersion, subFar, better, cost] <;> omega

/-- Even on a dub, a signs-only track (even borrowed or flagged caption) never beats a full track. -/
theorem dub_whole_beats_signs (dub : Bool) (l : List SubTrack) (h : ∃ t ∈ l, t.signs = false) :
    ∃ b, best (l.map (subVersion dub)) = some b ∧ whole b = true := by
  obtain ⟨t, ht, hs⟩ := h
  exact tap_plays_a_whole_one _ ⟨subVersion dub t, List.mem_map.2 ⟨t, ht, rfl⟩, by simp [subVersion, whole, hs]⟩

/-! ## Cases the Kotlin test has too -/

def opening (all wanted keep : List Nat) : Rows := look .opened all wanted keep

example : (opening [1, 2] [2] []).main = [2, 1] := by decide
example : (opening [1, 2, 3, 4, 5, 6] [4, 9, 2] [6]).main = [4, 2, 6] := by decide
example : (opening [1, 2, 3, 4, 5, 6] [4, 9, 2] [6]).more = [1, 3, 5, 6] := by decide
example : (opening [1, 2, 3, 4, 5, 6] [] [5]).main = [1, 2, 3, 5] := by decide
example : (opening [1, 2, 3, 4, 5] [4] []).more = [] := by decide
/-- Two more come in from other copies: the five there were stay, and the two go under More languages. -/
example : look (opening [1, 3, 5, 6, 7] [3] [3]) [1, 2, 3, 4, 5, 6, 7] [3] [3] = ⟨[3, 1, 5, 6, 7], [3, 1, 5, 6, 7], [2, 4]⟩ := by decide
/-- One more, and there's room. -/
example : (look (opening [1, 5] [5] [5]) [1, 3, 5] [5] [5]).main = [5, 1, 3] := by decide
/-- One of the viewer's own comes in late: a row at the end, not in between. -/
example : (look (opening [1, 2, 3, 4, 5, 6] [4, 9, 2] [6]) [1, 2, 3, 4, 5, 6, 9] [4, 9, 2] [6]).main = [4, 2, 6, 9] := by decide
/-- The language that plays is turned off: it keeps its row, and a later pick comes after it. -/
example : (look (look (opening [1, 2, 3, 4, 5, 6] [4] [6]) [1, 2, 3, 4, 5, 6] [4] []) [1, 2, 3, 4, 5, 6] [4] [5]).main = [4, 6, 5] := by decide

/-! ## What the Audio menu says of other copies

A film that has all its languages itself shows no *More languages*, and nothing said whether Vera had looked. -/

inductive Note where | nothing | looking | missed | none
deriving Repr, DecidableEq

/-- `found`: how many languages of other copies are on the menu; `none` when there was no list to look in. -/
def note (possible looking : Bool) (found : Option Nat) : Note :=
  if !possible then .nothing
  else if looking then .looking
  else match found with
    | .none => .missed
    | some 0 => .none
    | some _ => .nothing

/-- The menu is only silent about other copies when it shows a language of one, or can't borrow at all. -/
theorem silent_only_with_rows (looking : Bool) (found : Option Nat) (h : note true looking found = .nothing) :
    ∃ n, found = some (n + 1) := by
  cases looking <;> rcases found with _ | _ | n <;> simp_all [note]

/-- It says there are none only after a look that had a list. -/
theorem none_is_known (possible looking : Bool) (found : Option Nat) (h : note possible looking found = .none) :
    looking = false ∧ found = some 0 := by
  cases possible <;> cases looking <;> rcases found with _ | _ | n <;> simp_all [note]

/-- Whether opening the menu looks again: not once something was found. -/
def looks (looking : Bool) (found : Option Nat) : Bool := !looking && (found.getD 0 == 0)

theorem a_miss_is_looked_for_again (found : Option Nat) (h : note true false found ≠ .nothing) : looks false found = true := by
  rcases found with _ | _ | n <;> simp_all [note, looks]

end LanguageMenu
