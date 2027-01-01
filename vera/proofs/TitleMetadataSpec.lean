/-
  Title Metadata, Brand Deduplication & Search Tier Specification (`vera/proofs/TitleMetadataSpec.lean`)

  Formalizes and proves invariants for:
  1. Movie online/digital release classification (`classifyMovieRelease`):
     - Real non-CAM addon streams always override and suppress "not out online" tags.
     - Past digital/physical/TV release dates always classify as online.
     - Older theatrical titles beyond the 210-day recency window without TMDB digital dates
       are never falsely tagged.
     - Known future digital dates take precedence over generic "In theaters".
     - CAM-only detection works even with no TMDB dates/key.
  2. Network & studio deduplication and canonical winner selection (`dedupeBrands`, `selectSeriesBrands`):
     - Strict deterministic canonical ordering (unadorned > origin country > US > logo > TMDB id > earlier).
     - Output has zero duplicate normalized base keys, preserves every distinct base key,
       is a subset of input, and is idempotent.
     - Series Network row appends at most one production company whose brand family does not
       echo any network already shown, capped at 4 pills.
  3. Industry-standard search ranking tier monotonicity (`searchTierRank`, `prefixFilterKeep`):
     - Exact match < word-prefix match < typo/fuzzy match < acronym < partial share < miss.
     - Year-qualified exact title+year match beats wrong-year title match.
     - Live prefix-narrowing filter keeps exact matches (`tier < 4`) and rejects misses (`tier = 4`).
-/

namespace TitleMetadataSpec

-- =============================================================================
-- Section 1: Movie Online / Digital Release Classification
-- =============================================================================

def RECENT_THEATRICAL_DAYS : Int := 90

inductive TmdbStatus where
  | released
  | upcomingStatus -- Rumored, Planned, In Production, Post Production
  | canceled
  | unknown
  deriving DecidableEq, Repr

inductive StreamState where
  | pending
  | hasUsable
  | camOnly
  | noStreams
  deriving DecidableEq, Repr

inductive StreamSource where
  | remux
  | bluray
  | web
  | hdtv
  | cam
  | other
  deriving DecidableEq, Repr

structure StreamSignal where
  source : StreamSource
  clip : Bool
  pending : Bool
  deriving DecidableEq, Repr

def isVerifiedDigitalSource : StreamSource → Bool
  | .remux | .bluray | .web | .hdtv => true
  | .cam | .other => false

/-- Classifies an addon stream list into `StreamState` for movie release tagging:
    - Only verified digital/disc/broadcast sources (`Remux`, `BluRay`, `WEB`, `HDTV`) override TMDB as `hasUsable`.
    - Untagged `Other` torrents (e.g., misindexed PirateBay SD files or untagged theatrical rips) never falsely
      suppress an upcoming/in-theaters release badge, and never falsely trigger `camOnly` on older movies.
    - Clips/trailers are ignored completely. -/
def classifyStreamState (items : List StreamSignal) (settled : Bool) : StreamState :=
  let nonClips := items.filter (fun s => !s.clip)
  if nonClips.any (fun s => isVerifiedDigitalSource s.source && !s.pending) then
    .hasUsable
  else if !settled then
    .pending
  else if nonClips.any (fun s => isVerifiedDigitalSource s.source) then
    .hasUsable
  else if nonClips.any (fun s => s.source == .cam) && nonClips.all (fun s => s.source == .cam) then
    .camOnly
  else
    .noStreams

theorem other_only_never_overrides_tmdb (items : List StreamSignal) (settled : Bool)
    (hOnlyOther : ∀ s ∈ items, s.source = .other ∨ s.clip = true) :
    classifyStreamState items settled ≠ .hasUsable ∧
    classifyStreamState items settled ≠ .camOnly := by
  unfold classifyStreamState
  have hNoDigReady : (items.filter (fun s => !s.clip)).any (fun s => isVerifiedDigitalSource s.source && !s.pending) = false := by
    rw [List.any_eq_false]
    intro s hs
    rw [List.mem_filter] at hs
    cases hOnlyOther s hs.1 with
    | inl hO => simp [hO, isVerifiedDigitalSource]
    | inr hC => simp [hC] at hs
  have hNoDigAny : (items.filter (fun s => !s.clip)).any (fun s => isVerifiedDigitalSource s.source) = false := by
    rw [List.any_eq_false]
    intro s hs
    rw [List.mem_filter] at hs
    cases hOnlyOther s hs.1 with
    | inl hO => simp [hO, isVerifiedDigitalSource]
    | inr hC => simp [hC] at hs
  have hNoCam : (items.filter (fun s => !s.clip)).any (fun s => s.source == .cam) = false := by
    rw [List.any_eq_false]
    intro s hs
    rw [List.mem_filter] at hs
    cases hOnlyOther s hs.1 with
    | inl hO => simp [hO]
    | inr hC => simp [hC] at hs
  cases settled <;> simp [hNoDigReady, hNoDigAny, hNoCam]

theorem verified_ready_stream_always_usable (items : List StreamSignal) (settled : Bool) (s : StreamSignal)
    (hMem : s ∈ items) (hNotClip : s.clip = false) (hNotPending : s.pending = false)
    (hVer : isVerifiedDigitalSource s.source = true) :
    classifyStreamState items settled = .hasUsable := by
  unfold classifyStreamState
  have hAny : (items.filter (fun x => !x.clip)).any (fun x => isVerifiedDigitalSource x.source && !x.pending) = true := by
    rw [List.any_eq_true]
    refine ⟨s, ?_, by simp [hVer, hNotPending]⟩
    rw [List.mem_filter]
    exact ⟨hMem, by simp [hNotClip]⟩
  simp [hAny]

theorem all_cam_settled_is_cam_only (items : List StreamSignal) (s : StreamSignal)
    (hMem : s ∈ items) (hNotClip : s.clip = false)
    (hAllCam : ∀ x ∈ items, x.clip = true ∨ x.source = .cam) :
    classifyStreamState items true = .camOnly := by
  unfold classifyStreamState
  have hNoDigReady : (items.filter (fun x => !x.clip)).any (fun x => isVerifiedDigitalSource x.source && !x.pending) = false := by
    rw [List.any_eq_false]
    intro x hx
    rw [List.mem_filter] at hx
    cases hAllCam x hx.1 with
    | inl hC => simp [hC] at hx
    | inr hCam => simp [hCam, isVerifiedDigitalSource]
  have hNoDigAny : (items.filter (fun x => !x.clip)).any (fun x => isVerifiedDigitalSource x.source) = false := by
    rw [List.any_eq_false]
    intro x hx
    rw [List.mem_filter] at hx
    cases hAllCam x hx.1 with
    | inl hC => simp [hC] at hx
    | inr hCam => simp [hCam, isVerifiedDigitalSource]
  have hSomeCam : (items.filter (fun x => !x.clip)).any (fun x => x.source == .cam) = true := by
    rw [List.any_eq_true]
    refine ⟨s, ?_, ?_⟩
    · rw [List.mem_filter]; exact ⟨hMem, by simp [hNotClip]⟩
    · cases hAllCam s hMem with
      | inl hC => simp [hC] at hNotClip
      | inr hCam => simp [hCam]
  have hEveryCam : (items.filter (fun x => !x.clip)).all (fun x => x.source == .cam) = true := by
    rw [List.all_eq_true]
    intro x hx
    rw [List.mem_filter] at hx
    cases hAllCam x hx.1 with
    | inl hC => simp [hC] at hx
    | inr hCam => simp [hCam]
  simp [hNoDigReady, hNoDigAny, hSomeCam, hEveryCam]

inductive ReleaseVerdict where
  | online
  | canceled
  | upcoming (dateDays : Option Int)
  | digitalScheduled (onlineDays : Int) (camOnly : Bool)
  | inTheaters (camOnly : Bool)
  | camOnly
  deriving DecidableEq, Repr

def earliestFuture (today : Int) (a b : Option Int) : Option Int :=
  match a, b with
  | some x, some y =>
    if x > today && y > today then some (if x <= y then x else y)
    else if x > today then some x
    else if y > today then some y
    else none
  | some x, none => if x > today then some x else none
  | none, some y => if y > today then some y else none
  | none, none => none

def classifyMovieRelease
    (today : Int)
    (status : TmdbStatus)
    (theatricalDays : Option Int)
    (theatricalConfirmed : Bool)
    (onlineDays : Option Int)
    (streams : StreamState) : ReleaseVerdict :=
  if streams == .hasUsable then
    .online
  else
    match onlineDays with
    | some od =>
      if od <= today then
        .online
      else if status == .canceled then
        .canceled
      else
        match theatricalDays with
        | some td =>
          if td > today && streams != .camOnly then
            .upcoming (some (if td <= od then td else od))
          else if today - td <= RECENT_THEATRICAL_DAYS then
            if theatricalConfirmed || streams == .camOnly then
              .digitalScheduled od (streams == .camOnly)
            else
              .upcoming (some od)
          else if streams == .camOnly then
            .camOnly
          else
            .online
        | none =>
          if status == .upcomingStatus && streams != .camOnly then
            .upcoming (some od)
          else
            .digitalScheduled od (streams == .camOnly)
    | none =>
      if status == .canceled then
        .canceled
      else
        match theatricalDays with
        | some td =>
          if td > today then
            if streams == .camOnly then .inTheaters true
            else .upcoming (some td)
          -- (a release on the list is over by now: only the status is behind)
          else if status == .upcomingStatus && !theatricalConfirmed then
            if streams == .camOnly then .inTheaters true
            else .upcoming none
          else if theatricalConfirmed && today - td <= RECENT_THEATRICAL_DAYS then
            .inTheaters (streams == .camOnly)
          else if streams == .camOnly then
            .camOnly
          else
            .online
        | none =>
          if status == .upcomingStatus then
            if streams == .camOnly then .camOnly else .upcoming none
          else if streams == .camOnly then
            .camOnly
          else
            .online

theorem usable_stream_always_online
    (today : Int) (status : TmdbStatus) (td : Option Int) (tc : Bool) (od : Option Int) :
    classifyMovieRelease today status td tc od .hasUsable = .online := by
  rfl

theorem past_online_release_always_online
    (today : Int) (status : TmdbStatus) (td : Option Int) (tc : Bool) (od : Int) (s : StreamState)
    (h : od <= today) :
    classifyMovieRelease today status td tc (some od) s = .online := by
  unfold classifyMovieRelease
  cases s <;> simp [h]

theorem old_theatrical_never_false_tagged
    (today td : Int) (tc : Bool) (s : StreamState)
    (hPast : td <= today)
    (hOld : today - td > RECENT_THEATRICAL_DAYS)
    (hNotCam : s != .camOnly) :
    classifyMovieRelease today .released (some td) tc none s = .online := by
  unfold classifyMovieRelease
  have h1 : ¬ (today < td) := by omega
  have h2 : ¬ (today - td <= RECENT_THEATRICAL_DAYS) := by omega
  cases s <;> simp at hNotCam ⊢ <;> simp [h1, h2]

theorem old_movie_future_rerelease_never_in_theaters
    (today td od : Int) (tc : Bool) (s : StreamState)
    (hPastTh : td <= today)
    (hOld : today - td > RECENT_THEATRICAL_DAYS)
    (hFutOd : od > today)
    (hNotCam : s != .camOnly) :
    classifyMovieRelease today .released (some td) tc (some od) s = .online := by
  unfold classifyMovieRelease
  have h1 : ¬ (od <= today) := by omega
  have h2 : ¬ (today < td) := by omega
  have h3 : ¬ (today - td <= RECENT_THEATRICAL_DAYS) := by omega
  cases s
  · simp [h1, h2, h3]
  · rfl
  · simp at hNotCam
  · simp [h1, h2, h3]

theorem unconfirmed_past_release_never_claims_in_theaters
    (today td : Int) (s : StreamState)
    (hPast : td <= today)
    (hNotCam : s != .camOnly) :
    classifyMovieRelease today .released (some td) false none s = .online := by
  unfold classifyMovieRelease
  have h1 : ¬ (today < td) := by omega
  cases s
  · simp [h1]
  · rfl
  · simp at hNotCam
  · simp [h1]

theorem future_digital_beats_generic_in_theaters
    (today td od : Int) (s : StreamState)
    (hNotUsable : s ≠ .hasUsable)
    (hPastTh : td <= today)
    (hRecent : today - td <= RECENT_THEATRICAL_DAYS)
    (hFutDig : od > today) :
    classifyMovieRelease today .released (some td) true (some od) s =
      .digitalScheduled od (s == .camOnly) := by
  unfold classifyMovieRelease
  have h1 : ¬ (od <= today) := by omega
  have h2 : ¬ (today < td) := by omega
  cases s
  · simp [h1, h2, hRecent]
  · contradiction
  · simp [h1, h2, hRecent]
  · simp [h1, h2, hRecent]

theorem festival_to_streaming_reports_upcoming
    (today td od : Int) (s : StreamState)
    (hNotUsable : s ≠ .hasUsable)
    (hNotCam : s ≠ .camOnly)
    (hPastPremiere : td <= today)
    (hRecent : today - td <= RECENT_THEATRICAL_DAYS)
    (hFutDig : od > today) :
    classifyMovieRelease today .released (some td) false (some od) s =
      .upcoming (some od) := by
  unfold classifyMovieRelease
  have h1 : ¬ (od <= today) := by omega
  have h2 : ¬ (today < td) := by omega
  cases s
  · simp [h1, h2, hRecent]
  · contradiction
  · contradiction
  · simp [h1, h2, hRecent]

theorem cam_only_without_dates_reports_cam_only (today : Int) (tc : Bool) :
    classifyMovieRelease today .released none tc none .camOnly = .camOnly := by
  rfl

theorem future_theatrical_reports_upcoming
    (today td : Int) (tc : Bool) (s : StreamState)
    (hNotUsable : s ≠ .hasUsable)
    (hNotCam : s ≠ .camOnly)
    (hFut : td > today) :
    classifyMovieRelease today .released (some td) tc none s = .upcoming (some td) := by
  unfold classifyMovieRelease
  cases s <;> simp_all

theorem canceled_without_usable_or_past_online
    (today : Int) (td : Option Int) (tc : Bool) (s : StreamState)
    (hNotUsable : s ≠ .hasUsable) :
    classifyMovieRelease today .canceled td tc none s = .canceled := by
  unfold classifyMovieRelease
  cases s <;> simp_all

-- =============================================================================
-- Section 1b: "Coming ..." in place of Play (`comingWhen`)
-- =============================================================================

/-- When a title that isn't out comes: a day, only a year, or nobody knows. -/
inductive ComingWhen where
  | day (d : Int)
  | year (y : Int)
  | soon
  deriving DecidableEq, Repr

/-- What is known of an episode: its day, and whether its addon marked it as still to come. -/
structure EpisodeFact where
  day : Option Int
  upcoming : Bool
  deriving DecidableEq, Repr

def EpisodeFact.aired (today : Int) (e : EpisodeFact) : Bool :=
  match e.day with | some d => decide (d ≤ today) | none => false

def EpisodeFact.toCome (today : Int) (e : EpisodeFact) : Bool :=
  match e.day with | some d => decide (d > today) | none => e.upcoming

/-- `placeholder`: January 1st, which databases write when they only know the year. -/
structure ComingFacts where
  today : Int
  thisYear : Int
  /-- they're in it, have seen it or have it downloaded -/
  started : Bool
  streams : StreamState
  /-- its addon says "Not yet aired" -/
  saidNotOut : Bool
  released : Option Int
  placeholder : Bool
  year : Option Int
  deriving DecidableEq, Repr

def later (f : ComingFacts) : ComingWhen :=
  let known := match f.released with | some d => decide (d > f.today) && !f.placeholder | none => false
  match known, f.released, f.year with
  | true, some d, _ => .day d
  | _, _, some y => if y ≥ f.thisYear then .year y else .soon
  | _, _, none => .soon

/-- Its addon's own date or year is still to come. -/
def ahead (f : ComingFacts) : Bool :=
  (match f.released with | some d => decide (d > f.today) | none => false) ||
  (match f.year with | some y => decide (y > f.thisYear) | none => false)

/-- A film. `verdict`: what its release dates say, if any are known; `confirmed`: they come from a list of releases. -/
def comingFilm (f : ComingFacts) (verdict : Option ReleaseVerdict) (confirmed : Bool) : Option ComingWhen :=
  if f.started || f.streams == .hasUsable || f.streams == .camOnly then none
  else match verdict with
    | some (.upcoming (some d)) => if f.placeholder && !confirmed then some (later f) else some (.day d)
    | some (.upcoming none) => some (later f)
    | some _ => if f.saidNotOut && !confirmed then some (later f) else none
    | none => if f.saidNotOut || ahead f then some (later f) else none

def firstDay (today : Int) (l : List EpisodeFact) : Option Int :=
  (l.filterMap (·.day)).filter (fun d => decide (d > today)) |>.min?

/-- A show, by its regular episodes. -/
def comingShow (f : ComingFacts) (episodes : List EpisodeFact) : Option ComingWhen :=
  if f.started || f.streams == .hasUsable then none
  else if episodes.any (·.aired f.today) then none
  else if f.saidNotOut || (!episodes.isEmpty && episodes.all (·.toCome f.today)) || ahead f then
    some (match firstDay f.today episodes with | some d => .day d | none => later f)
  else none

/-- A stream that can play always leaves Play there. -/
theorem usable_stream_keeps_play (f : ComingFacts) (h : f.streams = .hasUsable) v c e :
    comingFilm f v c = none ∧ comingShow f e = none := by
  simp [comingFilm, comingShow, h]

/-- So does having started it, seen it or saved it. -/
theorem started_keeps_play (f : ComingFacts) (h : f.started = true) v c e :
    comingFilm f v c = none ∧ comingShow f e = none := by
  simp [comingFilm, comingShow, h]

/-- One episode that's out is enough, whatever the addon says about the show. -/
theorem aired_episode_keeps_play (f : ComingFacts) (l : List EpisodeFact) (e : EpisodeFact)
    (hm : e ∈ l) (ha : e.aired f.today = true) : comingShow f l = none := by
  have : l.any (·.aired f.today) = true := List.any_eq_true.mpr ⟨e, hm, ha⟩
  simp [comingShow, this]

/-- With nothing that says it isn't out, Play stays: not knowing is no reason to take it away. -/
theorem unknown_keeps_play (f : ComingFacts) (hs : f.saidNotOut = false) (ha : ahead f = false) :
    comingFilm f none false = none ∧ comingShow f [] = none := by
  simp [comingFilm, comingShow, hs, ha]

/-- A film whose releases are known to be out keeps Play, also when an addon is behind. -/
theorem confirmed_release_keeps_play (f : ComingFacts) : comingFilm f (some .online) true = none := by
  simp [comingFilm]

/-- Nor does a status that's behind take Play from a film whose release, from that list, is over. -/
theorem stale_status_keeps_play (f : ComingFacts) (today td : Int) (status : TmdbStatus) (s : StreamState) (h : td ≤ today) :
    comingFilm f (some (classifyMovieRelease today status (some td) true none s)) true = none := by
  have h1 : ¬ today < td := by omega
  by_cases h2 : today - td ≤ RECENT_THEATRICAL_DAYS <;> cases s <;> cases status <;>
    simp [classifyMovieRelease, comingFilm, h1, h2]

/-- An episode's day is the one in UTC, as `today` is: `minutes` past midnight on the day as written, `offset` minutes
    ahead of UTC there. -/
def utcDay (written minutes offset : Int) : Int := written + (minutes - offset) / 1440

theorem utcDay_same (d m : Int) (h0 : 0 ≤ m) (h1 : m < 1440) : utcDay d m 0 = d := by
  unfold utcDay; omega

/-- "2027-01-02T00:05+09:00" is January 1st, "2027-01-01T20:00-05:00" the 2nd. -/
example : utcDay 2 5 540 = 1 := by decide
example : utcDay 1 1200 (-300) = 2 := by decide

theorem later_day_is_ahead (f : ComingFacts) (d : Int) (h : later f = .day d) : d > f.today := by
  unfold later at h
  cases hr : f.released with
  | none => cases hy : f.year <;> simp [hr, hy] at h <;> split at h <;> simp at h
  | some x =>
    by_cases hx : x > f.today <;> cases hp : f.placeholder <;> cases hy : f.year <;>
      simp [hr, hx, hp, hy] at h <;> first | (subst h; exact hx) | (split at h <;> simp at h)

theorem firstDay_ahead (today : Int) (l : List EpisodeFact) (d : Int) (h : firstDay today l = some d) : d > today := by
  unfold firstDay at h
  have hm := List.min?_mem h
  simpa using (List.mem_filter.mp hm).2

/-- A day on a show's button is always still ahead. -/
theorem show_day_is_ahead (f : ComingFacts) (l : List EpisodeFact) (d : Int)
    (h : comingShow f l = some (.day d)) : d > f.today := by
  unfold comingShow at h
  split at h
  · simp at h
  · split at h
    · simp at h
    · split at h
      · cases hf : firstDay f.today l with
        | some x =>
          simp [hf] at h
          subst h
          exact firstDay_ahead f.today l x hf
        | none =>
          simp [hf] at h
          exact later_day_is_ahead f d h
      · simp at h

/-! The page this is for: "Kaiju No. 8: The Final Mission", 2027-01-01. Its addon says "Not yet aired", and January 1st
    for a film of which only the year is known. Days are counted from that day. -/
def kaiju : ComingFacts := ⟨0, 2027, false, .noStreams, true, some 0, true, some 2027⟩
example : comingFilm kaiju (some .online) false = some (.year 2027) := by decide
example : comingFilm { kaiju with streams := .hasUsable } (some .online) false = none := by decide
/-- A show that starts on the 9th, and one in the middle of its season. -/
example : comingShow ⟨0, 2027, false, .pending, false, none, false, none⟩ [⟨some 8, true⟩, ⟨some 15, true⟩] = some (.day 8) := by decide
example : comingShow ⟨0, 2027, false, .pending, true, none, false, none⟩ [⟨some (-7), false⟩, ⟨some 7, true⟩] = none := by decide

-- =============================================================================
-- Section 2: Network & Studio Deduplication / Canonicalization
-- =============================================================================

structure Brand where
  baseKey : Nat
  familyKey : Nat
  unadorned : Bool
  matchesOrigin : Bool
  isUS : Bool
  hasLogo : Bool
  hasId : Bool
  origIdx : Nat
  deriving DecidableEq, Repr

def boolScore (b : Bool) : Nat := if b then 1 else 0

/-- Bit-packed priority score: unadorned > matchesOrigin > isUS > hasLogo > hasId. -/
def brandQuality (b : Brand) : Nat :=
  boolScore b.unadorned * 16 +
  boolScore b.matchesOrigin * 8 +
  boolScore b.isUS * 4 +
  boolScore b.hasLogo * 2 +
  boolScore b.hasId

/-- Strict deterministic preference: higher quality wins; ties broken by smaller original index. -/
def brandBetter (a b : Brand) : Bool :=
  if brandQuality a != brandQuality b then brandQuality a > brandQuality b
  else a.origIdx < b.origIdx

theorem brandBetter_irrefl (a : Brand) : brandBetter a a = false := by
  simp [brandBetter]

theorem brandBetter_asymm (a b : Brand) (h : brandBetter a b = true) :
    brandBetter b a = false := by
  unfold brandBetter at h ⊢
  by_cases hq : brandQuality a = brandQuality b
  · simp [hq] at h ⊢; omega
  · have hne1 : (brandQuality a != brandQuality b) = true := by simp [hq]
    have hne2 : (brandQuality b != brandQuality a) = true := by simp [Ne.symm hq]
    simp [hne1] at h
    simp [hne2]
    omega

/-- Insert brand `x` into a deduplicated accumulator list, replacing any entry with the same `baseKey`
    only when `brandBetter x existing` holds (preserving first-seen slot order). -/
def insertBrand (acc : List Brand) (x : Brand) : List Brand :=
  match acc with
  | [] => [x]
  | h :: t =>
    if h.baseKey == x.baseKey then
      (if brandBetter x h then x else h) :: t
    else
      h :: insertBrand t x

def dedupeBrands (xs : List Brand) : List Brand :=
  xs.foldl insertBrand []

def hasBaseKey (xs : List Brand) (k : Nat) : Bool :=
  xs.any (fun b => b.baseKey == k)

def noDupBaseKeys : List Brand → Prop
  | [] => True
  | h :: t => (∀ y ∈ t, y.baseKey ≠ h.baseKey) ∧ noDupBaseKeys t

theorem insertBrand_mem (acc : List Brand) (x y : Brand) (hy : y ∈ insertBrand acc x) :
    y = x ∨ y ∈ acc := by
  induction acc with
  | nil =>
    simp [insertBrand] at hy
    exact Or.inl hy
  | cons h t ih =>
    unfold insertBrand at hy
    by_cases hk : h.baseKey = x.baseKey
    · simp [hk] at hy
      split at hy
      · cases hy with
        | inl h1 => exact Or.inl h1
        | inr h2 => exact Or.inr (List.mem_cons_of_mem h h2)
      · cases hy with
        | inl h1 => exact Or.inr (h1 ▸ List.mem_cons_self ..)
        | inr h2 => exact Or.inr (List.mem_cons_of_mem h h2)
    · simp [hk] at hy
      cases hy with
      | inl h1 => exact Or.inr (h1 ▸ List.mem_cons_self ..)
      | inr h2 =>
        cases ih h2 with
        | inl h1 => exact Or.inl h1
        | inr h3 => exact Or.inr (List.mem_cons_of_mem h h3)

theorem insertBrand_preserves_noDup (acc : List Brand) (x : Brand)
    (hAcc : noDupBaseKeys acc) : noDupBaseKeys (insertBrand acc x) := by
  induction acc with
  | nil =>
    simp [insertBrand, noDupBaseKeys]
  | cons h t ih =>
    rcases hAcc with ⟨hHead, hTail⟩
    unfold insertBrand
    by_cases hk : h.baseKey = x.baseKey
    · simp [hk]
      split
      · exact ⟨fun y hy => hk ▸ hHead y hy, hTail⟩
      · exact ⟨hHead, hTail⟩
    · simp [hk, noDupBaseKeys]
      refine ⟨?_, ih hTail⟩
      intro y hy
      cases insertBrand_mem t x y hy with
      | inl hEq => rw [hEq]; exact Ne.symm hk
      | inr hIn => exact hHead y hIn

theorem foldl_insertBrand_noDup (xs acc : List Brand) (hAcc : noDupBaseKeys acc) :
    noDupBaseKeys (xs.foldl insertBrand acc) := by
  induction xs generalizing acc with
  | nil => exact hAcc
  | cons x rest ih => exact ih (insertBrand acc x) (insertBrand_preserves_noDup acc x hAcc)

theorem dedupeBrands_no_dup_base (xs : List Brand) : noDupBaseKeys (dedupeBrands xs) :=
  foldl_insertBrand_noDup xs [] trivial

theorem foldl_insertBrand_subset (xs acc : List Brand) (y : Brand)
    (hy : y ∈ xs.foldl insertBrand acc) : y ∈ xs ∨ y ∈ acc := by
  induction xs generalizing acc with
  | nil => exact Or.inr hy
  | cons x rest ih =>
    cases ih (insertBrand acc x) hy with
    | inl hInRest => exact Or.inl (List.mem_cons_of_mem x hInRest)
    | inr hInIns =>
      cases insertBrand_mem acc x y hInIns with
      | inl hEq => exact Or.inl (hEq ▸ List.mem_cons_self ..)
      | inr hInAcc => exact Or.inr hInAcc

theorem dedupeBrands_subset (xs : List Brand) (y : Brand) (hy : y ∈ dedupeBrands xs) :
    y ∈ xs := by
  cases foldl_insertBrand_subset xs [] y hy with
  | inl h => exact h
  | inr h => cases h

theorem insertBrand_has_self (acc : List Brand) (x : Brand) :
    ∃ y ∈ insertBrand acc x, y.baseKey = x.baseKey := by
  induction acc with
  | nil => exact ⟨x, by simp [insertBrand], rfl⟩
  | cons h t ih =>
    unfold insertBrand
    by_cases hk : h.baseKey = x.baseKey
    · simp [hk]
      split
      · exact Or.inl rfl
      · exact Or.inl hk
    · simp only [hk, beq_iff_eq, ite_false]
      rcases ih with ⟨y, hy, hyk⟩
      exact ⟨y, List.mem_cons_of_mem h hy, hyk⟩

theorem insertBrand_preserves_existing_key (acc : List Brand) (x : Brand) (k : Nat)
    (hEx : ∃ y ∈ acc, y.baseKey = k) :
    ∃ y ∈ insertBrand acc x, y.baseKey = k := by
  induction acc with
  | nil => rcases hEx with ⟨_, h, _⟩; cases h
  | cons h t ih =>
    rcases hEx with ⟨y, hy, hyk⟩
    unfold insertBrand
    by_cases hk : h.baseKey = x.baseKey
    · simp [hk]
      cases hy with
      | head =>
        split
        · exact Or.inl (hk.symm.trans hyk)
        · exact Or.inl hyk
      | tail _ hInT =>
        split
        · exact Or.inr ⟨y, hInT, hyk⟩
        · exact Or.inr ⟨y, hInT, hyk⟩
    · simp [hk]
      cases hy with
      | head => exact Or.inl hyk
      | tail _ hInT =>
        rcases ih ⟨y, hInT, hyk⟩ with ⟨z, hz, hzk⟩
        exact Or.inr ⟨z, hz, hzk⟩

theorem foldl_insertBrand_preserves_key (xs acc : List Brand) (k : Nat)
    (hEx : (∃ y ∈ xs, y.baseKey = k) ∨ (∃ y ∈ acc, y.baseKey = k)) :
    ∃ y ∈ xs.foldl insertBrand acc, y.baseKey = k := by
  induction xs generalizing acc with
  | nil =>
    cases hEx with
    | inl h => rcases h with ⟨_, hm, _⟩; cases hm
    | inr h => exact h
  | cons x rest ih =>
    apply ih (insertBrand acc x)
    cases hEx with
    | inl h =>
      rcases h with ⟨y, hy, hyk⟩
      cases hy with
      | head =>
        exact Or.inr (hyk ▸ insertBrand_has_self acc x)
      | tail _ hInRest =>
        exact Or.inl ⟨y, hInRest, hyk⟩
    | inr h =>
      exact Or.inr (insertBrand_preserves_existing_key acc x k h)

theorem dedupeBrands_preserves_keys (xs : List Brand) (x : Brand) (hx : x ∈ xs) :
    ∃ y ∈ dedupeBrands xs, y.baseKey = x.baseKey :=
  foldl_insertBrand_preserves_key xs [] x.baseKey (Or.inl ⟨x, hx, rfl⟩)

theorem insertBrand_noop_when_present (acc : List Brand) (x : Brand)
    (hNoDup : noDupBaseKeys acc) (hIn : x ∈ acc) :
    insertBrand acc x = acc := by
  induction acc with
  | nil => cases hIn
  | cons h t ih =>
    rcases hNoDup with ⟨hHead, hTail⟩
    unfold insertBrand
    cases hIn with
    | head =>
      simp [brandBetter_irrefl]
    | tail _ hInT =>
      have hne : h.baseKey ≠ x.baseKey := Ne.symm (hHead x hInT)
      simp [hne, ih hTail hInT]

theorem insertBrand_append_distinct (a : List Brand) (x : Brand)
    (hFresh : ∀ y ∈ a, y.baseKey ≠ x.baseKey) :
    insertBrand a x = a ++ [x] := by
  induction a with
  | nil => rfl
  | cons h t ih =>
    have hne : h.baseKey ≠ x.baseKey := hFresh h (List.mem_cons_self ..)
    have hFreshT : ∀ y ∈ t, y.baseKey ≠ x.baseKey := fun y hy => hFresh y (List.mem_cons_of_mem h hy)
    simp [insertBrand, hne, ih hFreshT]

theorem foldl_insertBrand_already_dedup (ys acc : List Brand)
    (hNoDup : noDupBaseKeys ys)
    (hDisj : ∀ y ∈ ys, ∀ a ∈ acc, a.baseKey ≠ y.baseKey) :
    ys.foldl insertBrand acc = acc ++ ys := by
  induction ys generalizing acc with
  | nil => simp
  | cons y rest ih =>
    rcases hNoDup with ⟨hHead, hTail⟩
    have hStep : insertBrand acc y = acc ++ [y] :=
      insertBrand_append_distinct acc y (fun a ha => hDisj y (List.mem_cons_self ..) a ha)
    rw [List.foldl_cons, hStep]
    have hDisjRest : ∀ r ∈ rest, ∀ a ∈ acc ++ [y], a.baseKey ≠ r.baseKey := by
      intro r hr a ha
      rw [List.mem_append] at ha
      cases ha with
      | inl haAcc => exact hDisj r (List.mem_cons_of_mem y hr) a haAcc
      | inr haY =>
        simp at haY
        rw [haY]
        exact Ne.symm (hHead r hr)
    rw [ih (acc ++ [y]) hTail hDisjRest]
    simp [List.append_assoc]

theorem dedupeBrands_idempotent (xs : List Brand) :
    dedupeBrands (dedupeBrands xs) = dedupeBrands xs := by
  unfold dedupeBrands
  have h := foldl_insertBrand_already_dedup (xs.foldl insertBrand []) []
    (dedupeBrands_no_dup_base xs) (fun _ _ _ ha => by cases ha)
  simpa using h

/-- Series Network row: deduped networks + at most 1 production company whose `familyKey`
    does not match any network's `familyKey`, capped at 4 pills. -/
def selectSeriesBrands (networks companies : List Brand) : List Brand :=
  let nets := dedupeBrands networks
  let comps := dedupeBrands companies
  let extra := comps.filter (fun c => nets.all (fun n => n.familyKey != c.familyKey))
  (nets ++ extra.take 1).take 4

theorem seriesBrands_bounded (networks companies : List Brand) :
    (selectSeriesBrands networks companies).length ≤ 4 := by
  unfold selectSeriesBrands
  exact List.length_take_le 4 _

theorem seriesBrands_extra_no_family_echo (networks companies : List Brand) (c : Brand)
    (hc : c ∈ (dedupeBrands companies).filter (fun c => (dedupeBrands networks).all (fun n => n.familyKey != c.familyKey)))
    (n : Brand) (hn : n ∈ dedupeBrands networks) :
    n.familyKey ≠ c.familyKey := by
  rw [List.mem_filter] at hc
  have hall := List.all_eq_true.mp hc.2 n hn
  simpa using hall

-- =============================================================================
-- Section 3: Industry-Standard Search Ranking Tier Monotonicity
-- =============================================================================

/-- Discrete scaled tier (×100 of `searchPlace` Double) for exact integer reasoning:
    - Exact as-typed match: 0, 100, 200, 300
    - Year-qualified exact title+year match: 0 (beats wrong-year match at 105)
    - Word-prefix match (all query words prefix-match title words): 150 (lead), 250 (ordered), 302 (any order)
    - Fuzzy / typo / phonetic / consonant-subsequence match: 305, 310, 315, 320
    - Acronym / initials match: 322
    - Partial word share (1..99%): 325..345
    - AI catalog fallback: 350
    - Miss: 400 -/
inductive MatchKind where
  | exactAsTyped (sub : Nat)        -- 0..3 -> 0, 100, 200, 300
  | wordPrefixLead                  -- 150 ("break bad" -> "Breaking Bad")
  | wordPrefixOrdered               -- 250 ("lord ring" -> "The Lord of the Rings")
  | wordPrefixAny                   -- 302
  | fuzzy (sub : Nat)               -- 0..3 -> 305, 310, 315, 320
  | acronym                         -- 322 ("lotr" -> "Lord of the Rings")
  | partialShare (missedPct : Nat)  -- 0..100 -> 325 + missedPct/5 (<= 345)
  | aiPick                          -- 350
  | miss                            -- 400
  deriving DecidableEq, Repr

def tierRank : MatchKind → Nat
  | .exactAsTyped sub => sub * 100
  | .wordPrefixLead => 150
  | .wordPrefixOrdered => 250
  | .wordPrefixAny => 302
  | .fuzzy sub => 305 + sub * 5
  | .acronym => 322
  | .partialShare missedPct => 325 + missedPct / 5
  | .aiPick => 350
  | .miss => 400

/-- Year-qualified boost: when query specifies a year, title+year match gets 0 while
    same title with a mismatched year is placed behind (105). -/
def yearAdjustedRank (base : MatchKind) (queryHasYear : Bool) (titleYearMatches : Bool) : Nat :=
  if queryHasYear && base == .exactAsTyped 0 then
    if titleYearMatches then 0 else 105
  else
    tierRank base

/-- Live prefix-narrowing filter predicate: keeps any non-miss (`tier < 400`), rejects misses (`400`).
    Formally prevents the inverted `> 0` bug that dropped exact matches (`0`) and kept misses (`400`). -/
def prefixFilterKeep (k : MatchKind) : Bool :=
  tierRank k < 400

theorem exact0_beats_prefix :
    tierRank (.exactAsTyped 0) < tierRank .wordPrefixLead ∧
    tierRank .wordPrefixLead < tierRank .wordPrefixOrdered ∧
    tierRank .wordPrefixOrdered < tierRank .wordPrefixAny := by
  decide

theorem prefix_beats_fuzzy (sub : Nat) :
    tierRank .wordPrefixAny < tierRank (.fuzzy sub) := by
  simp [tierRank]; omega

theorem fuzzy_beats_acronym (sub : Nat) (h : sub ≤ 3) :
    tierRank (.fuzzy sub) < tierRank .acronym := by
  simp [tierRank]; omega

theorem acronym_beats_partial_share (missedPct : Nat) :
    tierRank .acronym < tierRank (.partialShare missedPct) := by
  simp [tierRank]; omega

theorem year_match_beats_wrong_year :
    yearAdjustedRank (.exactAsTyped 0) true true <
    yearAdjustedRank (.exactAsTyped 0) true false := by
  decide

theorem prefix_filter_keeps_exact_and_rejects_miss :
    prefixFilterKeep (.exactAsTyped 0) = true ∧
    prefixFilterKeep .wordPrefixLead = true ∧
    prefixFilterKeep (.fuzzy 0) = true ∧
    prefixFilterKeep .miss = false := by
  decide

end TitleMetadataSpec
