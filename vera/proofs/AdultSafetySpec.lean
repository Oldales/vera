/-!
# Adult safety (P0-A)

The one rule every last playback decision applies (phone Play, Play Next, player retries and Quality,
saved downloads, new downloads, library files, Watch Party matching, desktop rows), as
`vera/core/adult-safety.js` implements it (`veraAdultVerdict`, `veraAdultTitleClass`), plus the native
handoffs that act on its answer (`Stremio.kt` / `Stremio.swift` phone.play, `VeraSaved.kt` offline play,
`Downloads.kt` stored classification).

* A title is `adult`, `clean` or `unknown` (its details weren't loaded or the lookup failed).
* A stream is `marked` when its file name, labels or link name carry a porn or VR-180 marker.
* The 18+ opt-in only counts for a viewer who isn't a kids profile.
* With 18+ off, only a clean title's unmarked stream is ever allowed: an unknown title is
  `unavailable` (look it up first), never allowed.
* A denial (`deny`) and a lookup failure (`unavailable`) are different answers, and neither plays.
* A watch diary line (`vera/stats/`) leaves the device only when its title is known clean and no stream it was watched
  on is marked; with 18+ off the others are kept and hidden (Section 8).
* A marker word in the title's own words is no marker. For an episode of a clean title those are its show's names and
  that episode's own title, the same ones for the stream list and for Play (Section 9).
* A check that waits (a link read, a title looked up) answers for the setting at its end (Section 11), and a video is
  checked once more as it starts, with a deadline (Section 12).
* A card in a list goes by the marks of the addon's own answer, read before that answer is cut down to a card
  (Section 13).
-/

namespace AdultSafety

inductive TitleClass where
  | adult
  | clean
  | unknown
  deriving DecidableEq, Repr

inductive Verdict where
  | allow
  | deny
  | unavailable
  deriving DecidableEq, Repr

structure Viewer where
  id : Nat
  kids : Bool
  optIn : Bool
  deriving DecidableEq, Repr

/-- The 18+ opt-in, refused for a kids profile. -/
def allowAdult (v : Viewer) : Bool := v.optIn && !v.kids

/-- `veraAdultVerdict({ allowAdult, title, marked })`. -/
def verdict (allow : Bool) (t : TitleClass) (marked : Bool) : Verdict :=
  match t with
  | .adult => if allow then .allow else .deny
  | .clean => if marked then .deny else .allow
  | .unknown =>
    if allow then (if marked then .unavailable else .allow)
    else (if marked then .deny else .unavailable)

/-! ## Section 1: eligibility -/

/-- With 18+ off, only an unmarked stream of a title known to be clean is allowed. -/
theorem off_allows_only_clean (t : TitleClass) (m : Bool) :
    verdict false t m = .allow → t = .clean ∧ m = false := by
  cases t <;> cases m <;> simp [verdict]

/-- A kids profile never plays an adult title, whatever its opt-in says. -/
theorem kids_never_adult (v : Viewer) (m : Bool) (h : v.kids = true) :
    verdict (allowAdult v) .adult m = .deny := by
  simp [allowAdult, h, verdict]

/-- A marked stream of a title that isn't adult is never allowed (PickerSpec Section 9, blockStream). -/
theorem marked_not_allowed (a : Bool) (t : TitleClass) (h : t ≠ .adult) :
    verdict a t true ≠ .allow := by
  cases t <;> cases a <;> simp_all [verdict]

/-- An unknown title is never allowed with 18+ off. -/
theorem unknown_off_never_allowed (m : Bool) : verdict false .unknown m ≠ .allow := by
  cases m <;> simp [verdict]

/-- An opted-in adult viewer plays an adult title's streams (its markers are the title's own). -/
theorem on_adult_allows (m : Bool) : verdict true .adult m = .allow := by
  simp [verdict]

/-- A clean title's unmarked stream is allowed for everyone. -/
theorem clean_unmarked_allowed (a : Bool) : verdict a .clean false = .allow := by
  cases a <;> simp [verdict]

/-! ## Section 2: lookups. A failed lookup is `unknown`, so it is never an allow with 18+ off. -/

inductive Lookup where
  | found (t : TitleClass)
  | failed
  deriving DecidableEq, Repr

def classOf : Lookup → TitleClass
  | .found t => t
  | .failed => .unknown

theorem failed_lookup_off_not_allowed (m : Bool) :
    verdict false (classOf .failed) m ≠ .allow := unknown_off_never_allowed m

/-- A failed lookup with 18+ off is `unavailable` or `deny`: never silently allowed. -/
theorem failed_lookup_off_answer (m : Bool) :
    verdict false (classOf .failed) m = .unavailable ∨ verdict false (classOf .failed) m = .deny := by
  cases m <;> simp [classOf, verdict]

/-- Metadata fields inspected by `veraAdultTitleClass(meta)`. -/
structure MetaInfo where
  marked : Bool
  hasName : Bool
  hasNonEmptyGenre : Bool
  deriving DecidableEq, Repr

/-- `veraAdultTitleClass(meta)`: marked is `adult`; an unnamed stub with empty/blank genres is `unknown` (fail-closed). -/
def titleClass (m : MetaInfo) : TitleClass :=
  if m.marked then .adult
  else if m.hasName || m.hasNonEmptyGenre then .clean
  else .unknown

theorem empty_stub_is_unknown :
    titleClass { marked := false, hasName := false, hasNonEmptyGenre := false } = .unknown := rfl

theorem empty_stub_off_never_allowed (marked : Bool) :
    verdict false (titleClass { marked := false, hasName := false, hasNonEmptyGenre := false }) marked ≠ .allow :=
  unknown_off_never_allowed marked

theorem marked_meta_is_adult (hasName hasNonEmptyGenre : Bool) :
    titleClass { marked := true, hasName, hasNonEmptyGenre } = .adult := rfl

theorem non_empty_genre_meta_is_clean (hasName : Bool) :
    titleClass { marked := false, hasName, hasNonEmptyGenre := true } = .clean := by
  simp [titleClass]

/-- Where a title's genres stand. An addon gives them as `genres`; Stremio's core hands them on as `links` of the
category "Genres" and leaves `genres` out. A genre is `true` when it is an adult one; `flag` is every other mark. -/
structure GenreInfo where
  flag : Bool
  hasName : Bool
  genres : List Bool
  genreLinks : List Bool
  deriving DecidableEq, Repr

/-- What `veraAdultTitleClass(meta)` reads (`veraAdultGenres`): both places, never one instead of the other. -/
def GenreInfo.info (g : GenreInfo) : MetaInfo :=
  let all := g.genres ++ g.genreLinks
  { marked := g.flag || all.any id, hasName := g.hasName, hasNonEmptyGenre := !all.isEmpty }

/-- The same title after Stremio's core has read it. -/
def GenreInfo.throughCore (g : GenreInfo) : GenreInfo :=
  { g with genres := [], genreLinks := g.genres ++ g.genreLinks }

/-- A title has the same class before and after Stremio's core. -/
theorem through_core_same_class (g : GenreInfo) : titleClass g.throughCore.info = titleClass g.info := by
  simp [GenreInfo.throughCore, GenreInfo.info]

/-- An adult genre in either place makes the title adult, so it never plays with 18+ off. -/
theorem adult_genre_anywhere_off_denied (g : GenreInfo) (h : true ∈ g.genres ∨ true ∈ g.genreLinks) (m : Bool) :
    verdict false (titleClass g.info) m = .deny := by
  have hm : g.info.marked = true := by simp [GenreInfo.info, h]
  simp [titleClass, hm, verdict]

/-! ## Section 3: phone.play (#8). The answer is decided by the viewer's setting now, never the one the list
was made under, and the native side falls back to the option's own link only on a plain missing answer for
an opted-in viewer. -/

inductive Answer where
  | link (l : String)
  | denied (v : Verdict)
  | missing
  deriving DecidableEq, Repr

/-- `phone.play` for an option listed earlier, re-checked under the current viewer. -/
def playAnswer (listedFor current : Viewer) (t : TitleClass) (marked : Bool) (l : String) : Answer :=
  if listedFor.id ≠ current.id then .denied .unavailable
  else match verdict (allowAdult current) t marked with
    | .allow => .link l
    | v => .denied v

/-- What `Stremio.kt` / `Stremio.swift` hand to the player (`VeraPlayAnswer.link`). -/
def nativeLink (adultOn : Bool) (optionPlay : String) : Answer → Option String
  | .link l => some l
  | .denied _ => none
  | .missing => if adultOn then some optionPlay else none

/-- The listing-time setting plays no part: only the current viewer's does. -/
theorem play_ignores_listing_setting (v w : Viewer) (h : v.id = w.id) (t : TitleClass) (m : Bool) (l : String) :
    playAnswer v w t m l = playAnswer w w t m l := by
  simp [playAnswer, h]

/-- Same viewer, 18+ turned off after listing: an adult title's old option is denied. -/
theorem stale_option_denied (listed now : Viewer) (h : listed.id = now.id) (hoff : allowAdult now = false)
    (m : Bool) (l : String) : playAnswer listed now .adult m l = .denied .deny := by
  simp [playAnswer, h, hoff, verdict]

/-- Another viewer's option is never played. -/
theorem other_viewer_denied (listed now : Viewer) (h : listed.id ≠ now.id) (t : TitleClass) (m : Bool) (l : String) :
    playAnswer listed now t m l = .denied .unavailable := by
  simp [playAnswer, h]

/-- With 18+ off the native side plays only a link the page returned. -/
theorem native_off_no_fallback (p l : String) (a : Answer) :
    nativeLink false p a = some l → a = .link l := by
  cases a <;> simp [nativeLink]

/-- A denial or a lookup failure never reaches the player, whatever the setting. -/
theorem native_denied_none (on : Bool) (p : String) (v : Verdict) : nativeLink on p (.denied v) = none := rfl

/-- End to end: the native side never plays an adult title's option once 18+ is off. -/
theorem play_end_to_end_off (listed now : Viewer) (hoff : allowAdult now = false) (m : Bool) (p l : String) :
    nativeLink (allowAdult now) p (playAnswer listed now .adult m l) = none := by
  unfold playAnswer
  by_cases h : listed.id = now.id
  · simp [h, hoff, verdict, nativeLink]
  · simp [h, nativeLink]

/-! ## Section 4: lists of candidates (#6 Play Next, #11 downloads, #12 retries and Quality). Every list a
pick, a spare, a retry or a download is taken from is filtered first; an empty list ends autoplay. -/

structure Cand where
  title : TitleClass
  marked : Bool
  offTitle : Bool
  deriving DecidableEq, Repr

def safe (a : Bool) (c : Cand) : Bool := verdict a c.title c.marked == .allow && !c.offTitle

def candidates (a : Bool) (l : List Cand) : List Cand := l.filter (safe a)

def firstSafe (a : Bool) (l : List Cand) : Option Cand := (candidates a l).head?

theorem candidates_safe (a : Bool) (l : List Cand) (c : Cand) (h : c ∈ candidates a l) :
    verdict a c.title c.marked = .allow ∧ c.offTitle = false := by
  simp [candidates, safe] at h
  exact ⟨h.2.1, h.2.2⟩

theorem firstSafe_safe (a : Bool) (l : List Cand) (c : Cand) (h : firstSafe a l = some c) :
    verdict a c.title c.marked = .allow ∧ c.offTitle = false := by
  apply candidates_safe a l c
  unfold firstSafe at h
  cases hl : candidates a l with
  | nil => simp [hl] at h
  | cons x xs =>
    simp [hl] at h
    subst h
    simp

theorem firstSafe_none (a : Bool) (l : List Cand) (h : firstSafe a l = none) :
    ∀ c ∈ l, safe a c = false := by
  intro c hc
  unfold firstSafe at h
  have hn : candidates a l = [] := by
    cases hl : candidates a l with
    | nil => rfl
    | cons x xs => simp [hl] at h
  have hnot : c ∉ candidates a l := by simp [hn]
  simp [candidates] at hnot
  cases hs : safe a c
  · rfl
  · exact absurd hs (by simpa using hnot hc)

/-- Play Next: the found stream, else the episode's own fallback link, each only when safe; none ends autoplay. -/
def nextPick (a : Bool) (found fallback : Option Cand) : Option Cand :=
  match found.filter (safe a) with
  | some c => some c
  | none => fallback.filter (safe a)

theorem nextPick_safe (a : Bool) (found fallback : Option Cand) (c : Cand) (h : nextPick a found fallback = some c) :
    safe a c = true := by
  unfold nextPick at h
  cases found with
  | none =>
    cases fallback with
    | none => simp at h
    | some f =>
      by_cases hs : safe a f = true
      · simp [Option.filter, hs] at h; subst h; exact hs
      · simp [Option.filter, hs] at h
  | some s =>
    by_cases hs : safe a s = true
    · simp [Option.filter, hs] at h; subst h; exact hs
    · cases fallback with
      | none => simp [Option.filter, hs] at h
      | some f =>
        by_cases hf : safe a f = true
        · simp [Option.filter, hs, hf] at h; subst h; exact hf
        · simp [Option.filter, hs, hf] at h

/-! ## Section 5: saved downloads (#7). A download keeps the classification made when it was saved; one saved
before P0 has none (`legacy`). Offline, with 18+ off, only a download stored as clean plays; a legacy one asks
to connect once ("Connect once to verify this download"). -/

inductive Stored where
  | adult
  | clean
  | legacy
  deriving DecidableEq, Repr

/-- What `phone.download` stores: clean only when the title is known clean and the file unmarked. -/
def storedAtSave (t : TitleClass) (marked : Bool) : Stored :=
  match t with
  | .adult => .adult
  | .clean => if marked then .adult else .clean
  | .unknown => .legacy

inductive Online where
  | allow
  | deny
  | unavailable
  | offline
  deriving DecidableEq, Repr

inductive Outcome where
  | playOnline
  | playOffline
  | block
  | verify
  deriving DecidableEq, Repr

/-- `VeraSaved.kt` after `phone.veraSavedLink` answered (or the phone is offline). -/
def savedOutcome (allow : Bool) (s : Stored) : Online → Outcome
  | .allow => if !allow && s == .adult then .block else .playOnline
  | .deny => .block
  | .unavailable | .offline =>
    match s with
    | .clean => .playOffline
    | .adult => if allow then .playOffline else .block
    | .legacy => if allow then .playOffline else .verify

theorem stored_clean_was_clean (t : TitleClass) (m : Bool) (h : storedAtSave t m = .clean) :
    t = .clean ∧ m = false := by
  cases t <;> cases m <;> simp [storedAtSave] at h ⊢

theorem saved_denied_blocks (a : Bool) (s : Stored) : savedOutcome a s .deny = .block := rfl

/-- A fresh title may have lost its adult flag. Even a link from an older page cannot override the saved class. -/
theorem stored_adult_off_blocks (o : Online) : savedOutcome false .adult o = .block := by
  cases o <;> rfl

/-- With 18+ off, offline playback happens only for a download stored as clean. -/
theorem off_offline_only_clean (s : Stored) (o : Online) (h : savedOutcome false s o = .playOffline) :
    s = .clean := by
  cases o <;> cases s <;> simp [savedOutcome] at h ⊢

/-- A legacy download offline with 18+ off asks to connect once; it never plays. -/
theorem legacy_off_verify (o : Online) (h : o = .unavailable ∨ o = .offline) :
    savedOutcome false .legacy o = .verify := by
  rcases h with h | h <;> subst h <;> rfl

/-- A lookup failure never plays an unverified download with 18+ off. -/
theorem off_unavailable_never_plays_unverified (s : Stored) (h : s ≠ .clean) :
    savedOutcome false s .unavailable ≠ .playOffline ∧ savedOutcome false s .unavailable ≠ .playOnline := by
  cases s <;> simp_all [savedOutcome]

/-! ### Reclassifying a saved download online (`phone.veraSavedLink`'s `veraAdult`, `VeraPlayAnswer.reclassify`,
`Downloads.reclassify`, iOS `Downloads.reclassify`). Connected, the page reports the class the download would have
been stored as now (`storedAtSave` of the title it found and the file's marker, checked with the title's and
episode's own words as in Section 9), or nothing when the lookup failed.

* A `legacy` download takes a found `clean` or `adult` class.
* A stored `clean` download is replaced when the online check finds `adult` (for example, a title whose adult
  genre arrived only in `links` and was saved as `clean` before `through_core_same_class`).
* An `adult` download never becomes `clean` by itself.
* A failed or unknown lookup changes nothing — even when the raw file name carries a marker word.
* **Marker-only `adult` decision:** a found `adult` that comes only from a marker in the file name on a clean title
  (`foundStored (.found .clean) true = some .adult`) DOES replace a stored `clean`, because `foundStored` only fires
  after the title's details were loaded and `streamMarked` already excused the title's and episode's own words
  (Section 9 `forEpisode`: `"xXx"`, `"Stepmom"`, `"MILF Island"` give `marked = false`, keeping `.clean`, while a
  failed lookup gives `none`, also keeping `.clean`). A genuine marker outside those words (e.g. a newly added porn
  or VR-180 marker on a clean title) therefore stays blocked offline too. This relies on the found metadata carrying
  the title's name and (for episodes) its episode titles; if a broken addon omits episode titles, it fails closed to
  `.adult` (still playable with 18+ on). -/

/-- What `phone.veraSavedLink` reports as `veraAdult`: the stored class from a found title, never `legacy`. -/
def foundStored (l : Lookup) (marked : Bool) : Option Stored :=
  match l with
  | .found t =>
    match storedAtSave t marked with
    | .legacy => none
    | s => some s
  | .failed => none

/-- The class a download keeps after an online answer ([found] `none`: unavailable, failed or no answer). -/
def reclassify (s : Stored) (found : Option Stored) : Stored :=
  match s, found with
  | .legacy, some .clean => .clean
  | .legacy, some .adult => .adult
  | .clean, some .adult => .adult
  | s, _ => s

theorem foundStored_never_legacy (l : Lookup) (m : Bool) : foundStored l m ≠ some .legacy := by
  cases l with
  | failed => simp [foundStored]
  | found t => cases t <;> cases m <;> simp [foundStored, storedAtSave]

/-- A failed lookup reports nothing. -/
theorem foundStored_failed (m : Bool) : foundStored .failed m = none := rfl

/-- An unknown title (looked up but nothing said) reports nothing either. -/
theorem foundStored_unknown (m : Bool) : foundStored (.found .unknown) m = none := rfl

/-- No answer (unavailable, failed, missing): the stored class is kept. -/
theorem reclassify_none (s : Stored) : reclassify s none = s := by
  cases s <;> rfl

theorem reclassify_failed_keeps (s : Stored) (m : Bool) : reclassify s (foundStored .failed m) = s :=
  reclassify_none s

/-- An unknown title (empty stub) changes nothing either, even when the raw file name looks marked. -/
theorem reclassify_unknown_keeps (s : Stored) (m : Bool) : reclassify s (foundStored (.found .unknown) m) = s :=
  reclassify_none s

/-- An adult download is never made clean, whatever the answer. -/
theorem reclassify_keeps_adult (f : Option Stored) : reclassify .adult f = .adult := by
  cases f with
  | none => rfl
  | some x => cases x <;> rfl

/-- A class found adult online replaces a stored clean download. -/
theorem reclassify_clean_to_adult : reclassify .clean (some .adult) = .adult := rfl

/-- Anything other than a found adult class leaves a clean download clean. -/
theorem reclassify_clean_keeps_unless_adult (f : Option Stored) (h : f ≠ some .adult) :
    reclassify .clean f = .clean := by
  cases f with
  | none => rfl
  | some x => cases x <;> simp_all [reclassify]

/-- Reclassification only ever moves legacy to clean or adult, or clean to adult — never adult to clean or anything to legacy. -/
theorem reclassify_changes (s : Stored) (f : Option Stored) (h : reclassify s f ≠ s) :
    (s = .legacy ∧ f = some .clean ∧ reclassify s f = .clean) ∨
    ((s = .legacy ∨ s = .clean) ∧ f = some .adult ∧ reclassify s f = .adult) := by
  cases s with
  | adult => exact absurd (reclassify_keeps_adult f) h
  | clean =>
    cases f with
    | none => exact absurd rfl h
    | some x => cases x <;> simp [reclassify] at h ⊢
  | legacy =>
    cases f with
    | none => exact absurd rfl h
    | some x => cases x <;> simp [reclassify] at h ⊢

/-- A download becomes clean online only from a found clean title and an unmarked file. -/
theorem reclassify_clean_from_found (l : Lookup) (m : Bool) (h : reclassify .legacy (foundStored l m) = .clean) :
    l = .found .clean ∧ m = false := by
  cases l with
  | failed => simp [foundStored, reclassify] at h
  | found t => cases t <;> cases m <;> simp [foundStored, storedAtSave, reclassify] at h ⊢

/-- After any online answer, with 18+ off, an offline play is impossible once a lookup found adult; it still needs
a clean class that wasn't replaced (or a found clean lookup for a legacy download). -/
theorem reclassified_off_offline (s : Stored) (l : Lookup) (m : Bool) (o : Online)
    (h : savedOutcome false (reclassify s (foundStored l m)) o = .playOffline) :
    (s = .clean ∧ foundStored l m ≠ some .adult) ∨ (s = .legacy ∧ l = .found .clean ∧ m = false) := by
  have hc := off_offline_only_clean _ o h
  cases s with
  | clean =>
    refine Or.inl ⟨rfl, ?_⟩
    intro ha
    rw [ha] at hc
    cases hc
  | adult => rw [reclassify_keeps_adult] at hc; cases hc
  | legacy => exact Or.inr ⟨rfl, reclassify_clean_from_found l m hc⟩

/-- A title saved as clean before `links` genres were read becomes adult once found online, and is blocked offline with 18+ off. -/
theorem reclassify_genre_link_adult_replaces_clean (g : GenreInfo) (h : true ∈ g.genres ∨ true ∈ g.genreLinks) (m : Bool) :
    reclassify .clean (foundStored (.found (titleClass g.throughCore.info)) m) = .adult ∧
    savedOutcome false (reclassify .clean (foundStored (.found (titleClass g.throughCore.info)) m)) .offline = .block := by
  have hm : g.throughCore.info.marked = true := by simp [GenreInfo.throughCore, GenreInfo.info, h]
  simp [titleClass, hm, foundStored, storedAtSave, reclassify, savedOutcome]

-- legacy -> clean, legacy -> adult, clean -> adult; failed lookup leaves clean/legacy as they were; adult stays adult.
example : reclassify .legacy (foundStored (.found .clean) false) = .clean := by decide
example : reclassify .legacy (foundStored (.found .clean) true) = .adult := by decide
example : reclassify .legacy (foundStored (.found .adult) false) = .adult := by decide
example : reclassify .legacy (foundStored .failed false) = .legacy := by decide
example : reclassify .clean (foundStored (.found .adult) false) = .adult := by decide
example : reclassify .clean (foundStored (.found .clean) true) = .adult := by decide
example : reclassify .clean (foundStored (.found .clean) false) = .clean := by decide
example : reclassify .clean (foundStored .failed true) = .clean := by decide
example : reclassify .clean (foundStored (.found .unknown) true) = .clean := by decide
example : reclassify .adult (foundStored (.found .clean) false) = .adult := by decide

/-! ## Section 6: desktop rows (#13, #14). A row is offered (Best match, `available`) only after its check
succeeded and its verdict allowed it; pending, rejected or failed checks keep it unavailable. External rows
are checked by the same rule. -/

inductive RowCheck where
  | pending
  | checked (v : Verdict)
  | failed
  deriving DecidableEq, Repr

def rowAvailable : RowCheck → Bool
  | .checked .allow => true
  | _ => false

theorem pending_unavailable : rowAvailable .pending = false := rfl
theorem failed_unavailable : rowAvailable .failed = false := rfl

theorem available_means_allowed (r : RowCheck) (h : rowAvailable r = true) : r = .checked .allow := by
  cases r with
  | pending => simp [rowAvailable] at h
  | failed => simp [rowAvailable] at h
  | checked v => cases v <;> simp [rowAvailable] at h ⊢

/-! ## Section 7: the 5-state matrix (18+ on, 18+ off, kids, same-viewer toggle, different viewer) -/

def adultOn : Viewer := ⟨1, false, true⟩
def adultOff : Viewer := ⟨1, false, false⟩
def kidsOptIn : Viewer := ⟨2, true, true⟩
def other : Viewer := ⟨3, false, true⟩

-- (1) 18+ on: an adult title plays; a porn-marked file on a clean title doesn't.
example : verdict (allowAdult adultOn) .adult true = .allow := by decide
example : verdict (allowAdult adultOn) .clean true = .deny := by decide
-- (2) 18+ off: an adult title is denied; an unknown title is a lookup, not a play.
example : verdict (allowAdult adultOff) .adult false = .deny := by decide
example : verdict (allowAdult adultOff) .unknown false = .unavailable := by decide
-- (3) kids: the opt-in doesn't count.
example : verdict (allowAdult kidsOptIn) .adult false = .deny := by decide
example : savedOutcome (allowAdult kidsOptIn) .legacy .offline = .verify := by decide
-- (4) same viewer turns 18+ off after listing: the old option is denied, and the native side plays nothing.
example : playAnswer adultOn adultOff .adult false "l" = .denied .deny := by decide
example : nativeLink (allowAdult adultOff) "l" (playAnswer adultOn adultOff .adult false "l") = none := by decide
-- (5) a different viewer: never played.
example : playAnswer adultOn other .clean false "l" = .denied .unavailable := by decide

/-! ## Section 8: the watch diary. A line leaves the device only when its title's full details say clean and none of
the streams it was watched on carries a marker. A line takes a new stream at every retry or change of quality, so it
keeps one check for each. -/

/-- A title's full details: what `veraAdultTitleClass` reads, and the words of its names (the marker's exceptions:
xXx, Stepmom). -/
structure FullMeta where
  info : MetaInfo
  name : List Nat
  deriving DecidableEq, Repr

/-- `veraStreamAdultMarked(stream, meta)`: a marker word that isn't in the title's own name. `mk` is the picker's list
of markers. -/
def streamMarked (mk : Nat → Bool) (text : List Nat) (m : FullMeta) : Bool :=
  text.any fun w => mk w && !m.name.contains w

/-- What a line keeps of one stream: the answer, when the title's details were there; else the start of its text
(`classPending`), and whether the text went on. -/
inductive StreamCheck where
  | known (marked : Bool)
  | pending (stub : List Nat) (cut : Bool)
  deriving DecidableEq, Repr

def noteStream (mk : Nat → Bool) (room : Nat) (text : List Nat) : Option FullMeta → StreamCheck
  | some m => .known (streamMarked mk text m)
  | none => .pending (text.take room) (decide (room < text.length))

/-- The marker's answer once the title's details are there. `none`: the text was cut, so what is left can't clear it. -/
def answered (mk : Nat → Bool) (m : FullMeta) : StreamCheck → Option Bool
  | .known b => some b
  | .pending stub cut => if streamMarked mk stub m then some true else if cut then none else some false

/-- A line's class. No full details (a player stub, a bare library item): `legacy`, whatever name it has. -/
def lineClass (mk : Nat → Bool) (checks : List StreamCheck) : Option FullMeta → Stored
  | none => .legacy
  | some m =>
    if checks.any fun c => answered mk m c == some true then storedAtSave (titleClass m.info) true
    else if checks.any fun c => answered mk m c == none then
      (if titleClass m.info == .adult then .adult else .legacy)
    else storedAtSave (titleClass m.info) false

/-- What the device sends, and what the Worker takes. -/
def leaves (s : Stored) : Bool := s == .clean

/-- The answer kept for a stream never clears one that is marked, whether the details were there then or came later. -/
theorem kept_check_never_clears (mk : Nat → Bool) (room : Nat) (text : List Nat) (m : FullMeta) (then_ : Option FullMeta)
    (ht : then_ = none ∨ then_ = some m) (h : streamMarked mk text m = true) :
    answered mk m (noteStream mk room text then_) ≠ some false := by
  rcases ht with rfl | rfl
  · simp only [noteStream, answered]
    split
    · simp
    · split
      · simp
      · rename_i h1 h2
        have : text.take room = text := List.take_of_length_le (by simpa using h2)
        rw [this] at h1
        exact absurd h h1
  · simp [noteStream, answered, h]

/-- A line leaves the device only when its title is known clean and every stream it played, read whole, is unmarked. -/
theorem only_clean_leaves (mk : Nat → Bool) (room : Nat) (streams : List (List Nat × Option FullMeta))
    (now : Option FullMeta) (ht : ∀ s ∈ streams, ∀ m, now = some m → s.2 = none ∨ s.2 = some m)
    (h : leaves (lineClass mk (streams.map fun s => noteStream mk room s.1 s.2) now) = true) :
    ∃ m, now = some m ∧ titleClass m.info = .clean ∧ ∀ s ∈ streams, streamMarked mk s.1 m = false := by
  cases now with
  | none => simp [leaves, lineClass] at h
  | some m =>
    simp only [leaves, beq_iff_eq, lineClass] at h
    split at h
    · exact absurd (stored_clean_was_clean _ _ h).2 (by simp)
    · split at h
      · split at h <;> simp at h
      · rename_i h1 h2
        refine ⟨m, rfl, (stored_clean_was_clean _ _ h).1, fun s hs => ?_⟩
        cases hm : streamMarked mk s.1 m with
        | false => rfl
        | true =>
          have hk := kept_check_never_clears mk room s.1 m s.2 (ht s hs m rfl) hm
          simp only [List.any_map, List.any_eq_true, not_exists, not_and, Function.comp, beq_iff_eq] at h1 h2
          have a := h1 s hs
          have b := h2 s hs
          cases hc : answered mk m (noteStream mk room s.1 s.2) with
          | none => exact absurd hc b
          | some x => cases x <;> simp_all

/-- One marked stream is enough: no later check, stream or retry makes the line clean. -/
theorem marked_line_never_clean (mk : Nat → Bool) (room : Nat) (streams : List (List Nat × Option FullMeta))
    (now : Option FullMeta) (ht : ∀ s ∈ streams, ∀ m, now = some m → s.2 = none ∨ s.2 = some m)
    (s : List Nat × Option FullMeta) (hs : s ∈ streams) (hm : ∀ m, now = some m → streamMarked mk s.1 m = true) :
    lineClass mk (streams.map fun s => noteStream mk room s.1 s.2) now ≠ .clean := by
  intro h
  obtain ⟨m, hn, _, hall⟩ := only_clean_leaves mk room streams now ht (by simp [leaves, h])
  exact absurd (hall s hs) (by simp [hm m hn])

/-- A pending line whose text was kept whole gets the class it would have had with the details there at the start. -/
theorem late_details_same_class (mk : Nat → Bool) (room : Nat) (texts : List (List Nat)) (m : FullMeta)
    (hw : ∀ t ∈ texts, t.length ≤ room) :
    lineClass mk (texts.map fun t => noteStream mk room t none) (some m) =
      lineClass mk (texts.map fun t => noteStream mk room t (some m)) (some m) := by
  have : ∀ t ∈ texts, answered mk m (noteStream mk room t none) = answered mk m (noteStream mk room t (some m)) := by
    intro t ht
    have e := hw t ht
    simp only [noteStream, answered, List.take_of_length_le e]
    have : ¬ room < t.length := by omega
    cases streamMarked mk t m <;> simp [this]
  have key : ∀ x : Option Bool, (texts.map fun t => noteStream mk room t none).any (fun c => answered mk m c == x) =
      (texts.map fun t => noteStream mk room t (some m)).any (fun c => answered mk m c == x) := by
    intro x
    simp only [List.any_map]
    rw [Bool.eq_iff_iff]
    simp only [List.any_eq_true, Function.comp]
    constructor <;> rintro ⟨t, ht, hx⟩ <;> refine ⟨t, ht, ?_⟩
    · rw [← this t ht]; exact hx
    · rw [this t ht]; exact hx
  simp only [lineClass, key]

/-- An opinion with no watch behind it has its title's class: an adult or unknown title's stays on the device. -/
theorem opinion_has_its_titles_class (mk : Nat → Bool) (now : Option FullMeta) :
    leaves (lineClass mk [] now) = true ↔ ∃ m, now = some m ∧ titleClass m.info = .clean := by
  cases now with
  | none => simp [leaves, lineClass]
  | some m => cases h : titleClass m.info <;> simp [leaves, lineClass, storedAtSave, h]

/-- The marker words of the examples. -/
def isMark (w : Nat) : Bool := w == 18
def cleanFilm : FullMeta := { info := { marked := false, hasName := true, hasNonEmptyGenre := true }, name := [1, 2] }
def namedLikeOne : FullMeta := { cleanFilm with name := [18] }

-- the title's own name is no marker, once its details are there to say so
example : lineClass isMark [noteStream isMark 5 [18, 4] none] none = .legacy := by decide
example : lineClass isMark [noteStream isMark 5 [18, 4] none] (some namedLikeOne) = .clean := by decide
example : lineClass isMark [noteStream isMark 5 [18, 4] none] (some cleanFilm) = .adult := by decide

/-- The marker comes after the part that was kept. Checking the kept part alone, the line would pass as clean; knowing
    it was cut, it stays on the device. -/
theorem cut_stub_hides_a_marker :
    streamMarked isMark ([1, 2, 3, 4, 5, 18].take 5) cleanFilm = false ∧
    lineClass isMark [noteStream isMark 5 [1, 2, 3, 4, 5, 18] none] (some cleanFilm) = .legacy := by decide

/-- A line begun on a marked stream and continued on a clean one: the newest stream alone would clear it. -/
theorem newest_stream_alone_clears :
    let checks := [[1, 18], [1, 2]].map fun t => noteStream isMark 5 t (some cleanFilm)
    lineClass isMark (checks.drop 1) (some cleanFilm) = .clean ∧ lineClass isMark checks (some cleanFilm) = .adult := by
  decide

/-- One sync of a line. One that went up clean and has since met a marked stream, or whose title is now known to be
    adult, is taken off the server again. (The device keeps it under a new id: its own tombstone comes back to it.) -/
def syncLine (server : List Nat) (id : Nat) (s : Stored) : List Nat :=
  if leaves s then (if server.contains id then server else id :: server) else server.filter (· != id)

theorem server_has_only_clean (server : List Nat) (id : Nat) (s : Stored) : id ∈ syncLine server id s ↔ s = .clean := by
  cases s
  · simp [syncLine, leaves]
  · simp only [syncLine, leaves, beq_self_eq_true, ite_true, iff_true]
    split
    · rename_i h; simpa using h
    · simp
  · simp [syncLine, leaves]

theorem sync_leaves_other_lines (server : List Nat) (id other : Nat) (s : Stored) (h : other ≠ id) :
    other ∈ syncLine server id s ↔ other ∈ server := by
  unfold syncLine
  split
  · split <;> simp [h]
  · simp [h]

/-- The lines a viewer's stats and History are made from. Nothing is deleted. -/
def diaryShown {α : Type} (v : Viewer) (lines : List (α × Stored)) : List (α × Stored) :=
  lines.filter fun l => allowAdult v || l.2 == .clean

/-- With 18+ off, or for a kids profile whatever its opt-in says, only clean lines show. -/
theorem off_hides_the_rest {α : Type} (v : Viewer) (h : v.kids = true ∨ v.optIn = false) (lines : List (α × Stored))
    (l : α × Stored) : l ∈ diaryShown v lines ↔ l ∈ lines ∧ l.2 = .clean := by
  have : allowAdult v = false := by rcases h with h | h <;> simp [allowAdult, h]
  simp [diaryShown, this]

/-- Turning 18+ back on shows every line again. -/
theorem back_on_shows_all {α : Type} (v : Viewer) (hk : v.kids = false) (lines : List (α × Stored)) :
    diaryShown { v with optIn := true } lines = lines := by
  simp [diaryShown, allowAdult, hk]

/-! ## Section 9: the title's own words (`veraTitleOwnNorm`), one rule for the stream list and for the last check before
Play. The list let "30.Rock.S02E11.MILF.Island" through on its episode's title, and Play then refused it. -/

/-- A title with its episodes' own titles (their aliases included), by video id. -/
structure EpisodeMeta where
  title : FullMeta
  episodes : List (Nat × List Nat)
  deriving DecidableEq, Repr

/-- The words of the wanted episode's title: only that episode's, and only on a title known to be clean. -/
def episodeWords (m : EpisodeMeta) (want : Option Nat) : List Nat :=
  if titleClass m.title.info == .clean then
    match want with
    | none => []
    | some id => (m.episodes.filter (·.1 == id)).flatMap (·.2)
  else []

/-- `veraTitleOwnNorm(meta, { videoId })`: the title as `streamMarked` reads it for [want]. -/
def forEpisode (m : EpisodeMeta) (want : Option Nat) : FullMeta :=
  { m.title with name := m.title.name ++ episodeWords m want }

/-- An unmarked stream's every marker word is really in the title's names or in the wanted episode's own title. -/
theorem excused_word_is_own (mk : Nat → Bool) (text : List Nat) (m : EpisodeMeta) (want : Option Nat)
    (h : streamMarked mk text (forEpisode m want) = false) (w : Nat) (hw : w ∈ text) (hm : mk w = true) :
    w ∈ m.title.name ∨ (titleClass m.title.info = .clean ∧ ∃ id ws, want = some id ∧ (id, ws) ∈ m.episodes ∧ w ∈ ws) := by
  have h1 : (mk w && !(forEpisode m want).name.contains w) = false := by
    have := List.any_eq_false.mp h w hw
    simpa using this
  have h2 : w ∈ (forEpisode m want).name := by simpa [hm] using h1
  simp only [forEpisode, List.mem_append] at h2
  rcases h2 with h2 | h2
  · exact .inl h2
  · refine .inr ?_
    unfold episodeWords at h2
    split at h2
    · rename_i hc
      refine ⟨by simpa using hc, ?_⟩
      cases want with
      | none => simp at h2
      | some id =>
        simp only [List.mem_flatMap, List.mem_filter, beq_iff_eq] at h2
        obtain ⟨⟨i, ws⟩, ⟨hin, hid⟩, hws⟩ := h2
        exact ⟨id, ws, rfl, by simpa [← hid] using hin, hws⟩
    · simp at h2

/-- No episode's title excuses anything on an adult or unknown title. -/
theorem only_clean_titles_excuse (m : EpisodeMeta) (want : Option Nat) (h : titleClass m.title.info ≠ .clean) :
    forEpisode m want = m.title := by
  simp [forEpisode, episodeWords, h]

/-- An episode's own title never makes a stream marked that wasn't. -/
theorem own_words_never_mark (mk : Nat → Bool) (text : List Nat) (m : EpisodeMeta) (want : Option Nat)
    (h : streamMarked mk text m.title = false) : streamMarked mk text (forEpisode m want) = false := by
  simp only [streamMarked, forEpisode, List.any_eq_false, List.contains_append] at h ⊢
  intro w hw
  have := h w hw
  cases hk : mk w <;> cases hc : m.title.name.contains w <;> simp_all

/-- What the list keeps for its adult check, Play allows: both read `forEpisode` with the same video. -/
theorem listed_is_played (allow : Bool) (mk : Nat → Bool) (text : List Nat) (m : EpisodeMeta) (want : Option Nat)
    (hc : titleClass m.title.info = .clean) (h : streamMarked mk text (forEpisode m want) = false) :
    verdict allow (titleClass (forEpisode m want).info) (streamMarked mk text (forEpisode m want)) = .allow := by
  have : (forEpisode m want).info = m.title.info := rfl
  rw [this, hc, h]; cases allow <;> rfl

/-- "MILF Island" (word 18) is episode 11 of a clean show; 19 is a second marker word. -/
def rock : EpisodeMeta := { title := cleanFilm, episodes := [(11, [18, 5]), (12, [6])] }
def isMark2 (w : Nat) : Bool := w == 18 || w == 19

example : streamMarked isMark2 [1, 2, 18, 5] (forEpisode rock (some 11)) = false := by decide
-- another episode, no episode, a second marker word, an adult show: none is excused
example : streamMarked isMark2 [1, 2, 18, 5] (forEpisode rock (some 12)) = true := by decide
example : streamMarked isMark2 [1, 2, 18, 5] (forEpisode rock none) = true := by decide
example : streamMarked isMark2 [1, 2, 18, 5, 19] (forEpisode rock (some 11)) = true := by decide
example : forEpisode { rock with title := { cleanFilm with info := { cleanFilm.info with marked := true } } } (some 11) =
    { cleanFilm with info := { cleanFilm.info with marked := true } } := by decide

/-! ## Section 10: a marked stream whose title isn't loaded. The marker may be the title's own word, so the title is
looked up before anything but `allow` is answered; only a found clean title that has the word lets it play. -/

/-- [marked0]: with no title known; [found]: the title's class and the marker read again with its own words. -/
def lookedUp (allow marked0 : Bool) (found : Option (TitleClass × Bool)) : Verdict :=
  match verdict allow .unknown marked0 with
  | .allow => .allow
  | v => match found with
    | none => v
    | some (t, marked) => verdict allow t marked

/-- With 18+ off nothing plays without a found, clean title and no marker left. -/
theorem looked_up_off_needs_clean (marked0 : Bool) (found : Option (TitleClass × Bool))
    (h : lookedUp false marked0 found = .allow) : found = some (.clean, false) := by
  cases marked0 <;> rcases found with _ | ⟨t, m⟩ <;> (try cases t) <;> (try cases m) <;> simp_all [lookedUp, verdict]

/-- A failed lookup leaves the answer as it was: never `allow`. -/
theorem failed_lookup_never_allows (marked0 : Bool) : lookedUp false marked0 none ≠ .allow := by
  cases marked0 <;> decide

example : lookedUp false true (some (.clean, false)) = .allow := by decide   -- "MILF Island", xXx
example : lookedUp false true (some (.clean, true)) = .deny := by decide
example : lookedUp false true (some (.adult, false)) = .deny := by decide

/-- A saved file whose title can't be looked up counts as `unavailable`, marked or not: what it was saved as decides. -/
def savedOnline (allow marked0 : Bool) (s : Stored) (found : Option (TitleClass × Bool)) : Online :=
  if !allow && s == .adult then .deny else
  match lookedUp allow marked0 found with
  | .allow => .allow
  | .unavailable => .unavailable
  | .deny => if found.isNone && s == .clean then .unavailable else .deny

/-- The queue checks the stored class for each episode even when the series metadata looks clean. -/
theorem saved_queue_stops_at_adult (marked0 : Bool) (found : Option (TitleClass × Bool)) :
    savedOnline false marked0 .adult found = .deny := rfl

/-- With 18+ off a saved file plays only when it was saved as clean, or a found clean title has every marker in it. -/
theorem saved_off_needs_clean (marked0 : Bool) (s : Stored) (found : Option (TitleClass × Bool))
    (h : savedOutcome false s (savedOnline false marked0 s found) = .playOnline ∨
      savedOutcome false s (savedOnline false marked0 s found) = .playOffline) :
    s = .clean ∨ found = some (.clean, false) := by
  cases marked0 <;> cases s <;> rcases found with _ | ⟨t, m⟩ <;> (try cases t) <;> (try cases m) <;>
    simp_all [savedOnline, lookedUp, verdict, savedOutcome]

/-- A title found adult, or a marker that isn't its own, still blocks a file saved as clean. -/
theorem found_adult_blocks_saved (marked0 m : Bool) :
    savedOutcome false .clean (savedOnline false marked0 .clean (some (.adult, m))) = .block ∧
    savedOutcome false .clean (savedOnline false marked0 .clean (some (.clean, true))) = .block := by
  cases marked0 <;> cases m <;> decide

/-! ## Section 11: a check that waits (`veraPlayerLinkVerdict`)
Reading the link and looking the title up take time, in which 18+ can be switched off. The setting is read after them. -/

/-- What it did before: the setting as the check began. Switched off meanwhile, an adult title still came out allowed. -/
theorem setting_at_the_start_leaks : verdict true .adult false = .allow ∧ verdict false .adult false = .deny := by decide

/-! ## Section 12: as a video starts (`veraAdultStartVerdict`, `mayStart` in `playback.js`, `play` in `engine-rpc.js`)
The last check covers every destination. Only an unchanged link can reuse its pass. An opt-in
allows adult titles and still requires a verdict for an ordinary title. -/

/-- `veraAdultPass`: given for ten seconds, only for a yes with 18+ off; any other answer ends it. -/
def pass (allow : Bool) (answer : Verdict) (now : Nat) : Option Nat :=
  if !allow && answer == .allow then some (now + 10000) else none

def holds (p : Option Nat) (now : Nat) : Bool := p.any (now < ·)

/-- A pass is a clean title's unmarked stream: it may start whoever watches by then, whatever their setting. -/
theorem pass_is_safe_for_everyone (allow now : Bool) (t : TitleClass) (m : Bool) (at_ : Nat)
    (h : (pass allow (verdict allow t m) at_).isSome) : verdict now t m = .allow := by
  cases allow <;> cases now <;> cases t <;> cases m <;> simp_all [pass, verdict]

theorem no_pass_with_adult_on (answer : Verdict) (now : Nat) : pass true answer now = none := by simp [pass]

theorem denial_ends_the_pass (allow : Bool) (now : Nat) : pass allow .deny now = none := by
  cases allow <;> rfl

theorem pass_ends (now : Nat) : holds (pass false .allow now) (now + 10000) = false := by simp [holds, pass]

/-- [adult]: the details the player has mark the title adult. [answer]: the check's, `none` when the deadline comes
first. -/
def startVerdict (allow adult held : Bool) (answer : Option Verdict) : Verdict :=
  if !allow && adult then .deny else if held then .allow else answer.getD .unavailable

def usablePass (checked held changed : Bool) : Bool := checked && held && !changed

theorem changed_destination_needs_check (allow adult checked held : Bool) :
    startVerdict allow adult (usablePass checked held true) none ≠ .allow := by
  cases allow <;> cases adult <;> simp [startVerdict, usablePass]

theorem missing_checker_never_starts (allow adult held changed : Bool) :
    startVerdict allow adult (usablePass false held changed) none ≠ .allow := by
  cases allow <;> cases adult <;> simp [startVerdict, usablePass]

theorem opted_in_marker_on_clean_title_denied (held : Bool) :
    startVerdict true false (usablePass true held true) (some (verdict true .clean true)) = .deny := by
  cases held <;> decide

theorem known_adult_never_starts (held : Bool) (answer : Option Verdict) :
    startVerdict false true held answer = .deny := rfl

theorem no_answer_in_time : startVerdict false false false none = .unavailable := rfl

/-- [savedClean]: a download stored as clean, which plays when its title can't be looked up (Section 5). -/
def handoffAllowed (v : Verdict) (savedClean : Bool) : Bool := v == .allow || (savedClean && v == .unavailable)

theorem denied_never_starts (savedClean : Bool) : handoffAllowed .deny savedClean = false := by
  cases savedClean <;> decide

theorem failed_check_needs_a_clean_download (savedClean : Bool) :
    handoffAllowed .unavailable savedClean = savedClean := by cases savedClean <;> decide

/-- With 18+ off and no download, what starts was allowed: just now, or by a pass. -/
theorem started_was_allowed (adult held : Bool) (answer : Option Verdict)
    (h : handoffAllowed (startVerdict false adult held answer) false = true) :
    adult = false ∧ (held = true ∨ answer = some .allow) := by
  cases adult <;> cases held <;> cases answer with
  | none => simp_all [startVerdict, handoffAllowed]
  | some v => cases v <;> simp_all [startVerdict, handoffAllowed]
/-- A clean title's own word or its episode's own word ("MILF Island") never causes `reclassify` to replace a stored `clean`. -/
theorem reclassify_own_word_keeps_clean (mk : Nat → Bool) (text : List Nat) (m : EpisodeMeta) (want : Option Nat)
    (hc : titleClass m.title.info = .clean) (h : streamMarked mk text (forEpisode m want) = false) :
    reclassify .clean (foundStored (.found (titleClass m.title.info)) (streamMarked mk text (forEpisode m want))) = .clean := by
  rw [hc, h]; rfl

/-- Only a marker that remains after checking the found clean title's own words turns a stored `clean` into `adult`. -/
theorem reclassify_clean_marked_not_own_becomes_adult (mk : Nat → Bool) (text : List Nat) (m : EpisodeMeta) (want : Option Nat)
    (hc : titleClass m.title.info = .clean) (h : streamMarked mk text (forEpisode m want) = true) :
    reclassify .clean (foundStored (.found (titleClass m.title.info)) (streamMarked mk text (forEpisode m want))) = .adult := by
  rw [hc, h]; rfl

-- Concrete check on "30 Rock" S02E11 ("MILF Island"): own word stays clean; a real marker outside it becomes adult.
example : reclassify .clean (foundStored (.found (titleClass rock.title.info)) (streamMarked isMark2 [1, 2, 18, 5] (forEpisode rock (some 11)))) = .clean := by decide
example : reclassify .clean (foundStored (.found (titleClass rock.title.info)) (streamMarked isMark2 [1, 2, 18, 5, 19] (forEpisode rock (some 11)))) = .adult := by decide

/-- Desktop download playback (`dxbi.plugin.js` `downloads.play`) with 18+ off: an adult download stays blocked without
a lookup; any other (including stored `clean`) is looked up online, keeping its saved class only when the lookup fails. -/
def desktopSavedPlay (marked0 : Bool) (s : Stored) (found : Option (TitleClass × Bool)) : Outcome :=
  match s with
  | .adult => .block
  | _ => savedOutcome false s (savedOnline false marked0 s found)

/-- On desktop with 18+ off, a stored `clean` download whose title is found adult online is blocked,
while a failed lookup keeps the saved `clean` class and plays offline. -/
theorem desktop_clean_blocks_found_adult_and_keeps_on_fail (marked0 m : Bool) :
    desktopSavedPlay marked0 .clean (some (.adult, m)) = .block ∧
    desktopSavedPlay marked0 .clean none = .playOffline := by
  cases marked0 <;> cases m <;> decide

/-- On desktop with 18+ off, an adult download is always blocked regardless of lookup result. -/
theorem desktop_adult_always_blocked (marked0 : Bool) (found : Option (TitleClass × Bool)) :
    desktopSavedPlay marked0 .adult found = .block := rfl

/-! ## Section 13: a card in a list (`previewJson` and `filterItems` on phone, TV and iPhone, `preview` in `views.js`,
with `veraKeep` in `engine-rpc.js`, `normalizeMetaItem` and `veraKeep` on the web TV, `restrict.card` on Windows)

An addon's answer is cut down to what a card draws, and the list is filtered after that. So the mark is worked out from
the whole answer and goes along with the card. -/

/-- What an addon says of a title. Its genres come as `links` or as `genres`: a card draws the first that has any. -/
structure Listed where
  flag : Bool
  cert : Bool
  hasLinks : Bool
  linkGenre : Bool
  ownGenre : Bool
  deriving DecidableEq, Repr

/-- `veraAdultTitleMarked`, `titleMarkedAdult`. -/
def listedMarked (l : Listed) : Bool := l.flag || l.cert || (l.hasLinks && l.linkGenre) || l.ownGenre

structure Card where
  mark : Bool
  genre : Bool
  deriving DecidableEq, Repr

def drawnGenre (l : Listed) : Bool := if l.hasLinks then l.linkGenre else l.ownGenre

def toCard (l : Listed) : Card := { mark := listedMarked l, genre := drawnGenre l }

def cardMarked (c : Card) : Bool := c.mark || c.genre

/-- `filterItems`: `rest` is what the hidden titles and the age limit say, with a parent's Allow in it. -/
def cardShown (v : Viewer) (rest : Bool) (c : Card) : Bool := (allowAdult v || !cardMarked c) && rest

/-- Cutting an answer down to a card neither loses a mark nor makes one up. -/
theorem card_keeps_the_mark (l : Listed) : cardMarked (toCard l) = listedMarked l := by
  rcases l with ⟨f, c, h, g, o⟩
  cases f <;> cases c <;> cases h <;> cases g <;> cases o <;> rfl

/-- With 18+ off no marked title is a card, whatever its age rating says and whatever a parent allowed. -/
theorem off_shows_no_marked_card (v : Viewer) (h : allowAdult v = false) (rest : Bool) (l : Listed)
    (hm : listedMarked l = true) : cardShown v rest (toCard l) = false := by
  simp [cardShown, h, card_keeps_the_mark, hm]

/-- So a Kids profile has none, also with an opt-in left over from before. -/
theorem kids_have_no_marked_card (v : Viewer) (hk : v.kids = true) (rest : Bool) (l : Listed)
    (hm : listedMarked l = true) : cardShown v rest (toCard l) = false :=
  off_shows_no_marked_card v (by simp [allowAdult, hk]) rest l hm

/-- Every other title is shown as before. -/
theorem unmarked_card_unchanged (v : Viewer) (rest : Bool) (l : Listed) (hm : listedMarked l = false) :
    cardShown v rest (toCard l) = rest := by
  simp [cardShown, card_keeps_the_mark, hm]

/-- With 18+ on the mark hides nothing. -/
theorem on_shows_marked_card (v : Viewer) (h : allowAdult v = true) (rest : Bool) (c : Card) :
    cardShown v rest c = rest := by
  simp [cardShown, h]

/-- What's kept of Home for the next start (`scrubForDisk`): no marked title, so it doesn't matter whether 18+ is still on
by then. -/
def savedCards (cs : List Card) : List Card := cs.filter (fun c => !cardMarked c)

theorem saved_home_shows_no_marked_card (cs : List Card) (c : Card) (h : c ∈ savedCards cs) : cardMarked c = false := by
  simp [savedCards] at h
  exact h.2

theorem saved_home_keeps_the_others (cs : List Card) (c : Card) (h : c ∈ cs) (hm : cardMarked c = false) :
    c ∈ savedCards cs := by
  simp [savedCards, h, hm]

/-- A card with only its drawn genres (what lists had up to 2.38.632) loses a flag, a certificate and an own genre beside
links: such a card, saved with Home from last time, can't be told from a clean one. -/
example : drawnGenre { flag := true, cert := false, hasLinks := true, linkGenre := false, ownGenre := false } = false ∧
    drawnGenre { flag := false, cert := true, hasLinks := false, linkGenre := false, ownGenre := false } = false ∧
    drawnGenre { flag := false, cert := false, hasLinks := true, linkGenre := false, ownGenre := true } = false := by decide

-- Desktop Downloads rechecks the viewer and opt-in after preparing an address.
def desktopLaunch (sameViewer before after : Bool) (answer : Verdict) : Bool :=
  sameViewer && before == after && answer == .allow

theorem desktop_opt_out_stops_launch (same : Bool) (answer : Verdict) :
    desktopLaunch same true false answer = false := by simp [desktopLaunch]

theorem desktop_ordinary_mismatch_never_plays (same on : Bool) :
    desktopLaunch same on on (verdict on .clean true) = false := by cases on <;> simp [desktopLaunch, verdict]

-- A stored adult classification hides a download even when the current Viewer is unknown.
def showSaved (optedIn : Bool) (s : Stored) : Bool := optedIn || s != .adult
theorem hide_marked_download : showSaved false .adult = false := by decide
theorem keep_clean_download (on : Bool) : showSaved on .clean = true := by cases on <;> decide

end AdultSafety
