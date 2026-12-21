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
  | .allow => .playOnline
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

/-! ### Reclassifying a legacy download online (`phone.veraSavedLink`'s `veraAdult`, `VeraPlayAnswer.reclassify`,
`Downloads.reclassify`, iOS `Downloads.reclassify`). Connected, the page reports the class the download would have
been stored as now (`storedAtSave` of the title it found and the file's marker), or nothing when the lookup failed.
Only a legacy download takes that class; a clean or adult one keeps what it was saved as, and a failed lookup or a
missing answer changes nothing. -/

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

/-- An adult download is never made clean, whatever the answer. -/
theorem reclassify_keeps_adult (f : Option Stored) : reclassify .adult f = .adult := by
  cases f with
  | none => rfl
  | some x => cases x <;> rfl

/-- A clean download stays clean (the page's verdict online still refuses a title found adult since). -/
theorem reclassify_keeps_clean (f : Option Stored) : reclassify .clean f = .clean := by
  cases f with
  | none => rfl
  | some x => cases x <;> rfl

/-- Reclassification only ever moves legacy to clean or adult, and only to the class that was found. -/
theorem reclassify_changes_only_legacy (s : Stored) (f : Option Stored) (h : reclassify s f ≠ s) :
    s = .legacy ∧ ((f = some .clean ∧ reclassify s f = .clean) ∨ (f = some .adult ∧ reclassify s f = .adult)) := by
  cases s with
  | adult => exact absurd (reclassify_keeps_adult f) h
  | clean => exact absurd (reclassify_keeps_clean f) h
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

/-- After any online answer, with 18+ off, an offline play still needs a clean class that a found lookup gave
(or that was stored at save). -/
theorem reclassified_off_offline (s : Stored) (l : Lookup) (m : Bool) (o : Online)
    (h : savedOutcome false (reclassify s (foundStored l m)) o = .playOffline) :
    s = .clean ∨ (s = .legacy ∧ l = .found .clean ∧ m = false) := by
  have hc := off_offline_only_clean _ o h
  cases s with
  | clean => exact Or.inl rfl
  | adult => rw [reclassify_keeps_adult] at hc; cases hc
  | legacy => exact Or.inr ⟨rfl, reclassify_clean_from_found l m hc⟩

-- legacy -> clean and legacy -> adult from a found lookup; an unavailable answer leaves legacy as it was.
example : reclassify .legacy (foundStored (.found .clean) false) = .clean := by decide
example : reclassify .legacy (foundStored (.found .clean) true) = .adult := by decide
example : reclassify .legacy (foundStored (.found .adult) false) = .adult := by decide
example : reclassify .legacy (foundStored .failed false) = .legacy := by decide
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

end AdultSafety
