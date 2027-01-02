/-
  CatalogStaticSpec.lean — Formal specification for daily static catalog files (`vera-catalog-static`).

  Proves the core routing, audience-safety, miss-vs-error, semantic-completeness, and independent-cooldown
  invariants shared by `tools/catalog-builder/static-assets.mjs`, `vera/reco/catalog.js`, and
  `VeraCatalogClient.kt`:

  1. Audience safety: restricted (`kidsSafe` or `maxAge`) and 18+ (`includeAdult`) requests for
     neighbors, franchises, and browse NEVER route to static files — they always hit live D1 on the Worker.
     Title intelligence (`/v1/title/:id`) is audience-independent on the Worker, so static matches it 1:1.
  2. Miss vs failure: a valid 200 static shard that omits a key is a terminal NotFound (0 Worker fallback
     calls, eliminating missing-title and non-franchise Worker traffic). Any HTTP 404/5xx, network error,
     corrupt JSON, or active static cooldown fails open to the dynamic Worker.
  3. Semantic completeness: when semantic neighbors are requested (`wantSemantic = true`), static is used
     only when the static entry carries a semantic list; otherwise the caller fails open to the Worker.
  4. Independent cooldowns: a static error never cools down the dynamic Worker, and a Worker error never
     cools down static files.
  5. Default-audience neighbor parity: filtering a static entry's hydrated `is_adult = 0` neighbor rows by
     optional media and slicing to `limit` matches the Worker's `handleNeighbors` for default audience.
-/

namespace CatalogStaticSpec

inductive RouteKind where
  | title
  | neighbors
  | franchise
  | browse
  deriving DecidableEq, Repr

structure Audience where
  kidsSafe : Bool
  maxAge : Option Nat
  includeAdult : Bool
  deriving DecidableEq, Repr

def Audience.isDefault (a : Audience) : Bool :=
  !a.kidsSafe && a.maxAge.isNone && !a.includeAdult

/-- Whether a route may read from prebuilt default-audience static files.
    `title` is audience-independent on the Worker (`/v1/title/:id` has no audience filter);
    every other route requires strictly default audience (`!kidsSafe && maxAge = none && !includeAdult`). -/
def staticAllowed (kind : RouteKind) (a : Audience) : Bool :=
  match kind with
  | .title => true
  | .neighbors => a.isDefault
  | .franchise => a.isDefault
  | .browse => a.isDefault

theorem restricted_never_static_neighbors (a : Audience)
    (h : a.kidsSafe = true ∨ a.maxAge.isSome = true ∨ a.includeAdult = true) :
    staticAllowed .neighbors a = false := by
  cases a with
  | mk k m i =>
    simp [staticAllowed, Audience.isDefault] at h ⊢
    rcases h with hk | hm | hi
    · simp [hk]
    · cases m <;> simp at hm ⊢
    · simp [hi]

theorem restricted_never_static_franchise (a : Audience)
    (h : a.kidsSafe = true ∨ a.maxAge.isSome = true ∨ a.includeAdult = true) :
    staticAllowed .franchise a = false := by
  cases a with
  | mk k m i =>
    simp [staticAllowed, Audience.isDefault] at h ⊢
    rcases h with hk | hm | hi
    · simp [hk]
    · cases m <;> simp at hm ⊢
    · simp [hi]

theorem restricted_never_static_browse (a : Audience)
    (h : a.kidsSafe = true ∨ a.maxAge.isSome = true ∨ a.includeAdult = true) :
    staticAllowed .browse a = false := by
  cases a with
  | mk k m i =>
    simp [staticAllowed, Audience.isDefault] at h ⊢
    rcases h with hk | hm | hi
    · simp [hk]
    · cases m <;> simp at hm ⊢
    · simp [hi]

theorem default_audience_allows_all_static (kind : RouteKind) (a : Audience)
    (h : a.isDefault = true) :
    staticAllowed kind a = true := by
  cases kind <;> simp [staticAllowed, h]

/-- Outcome of probing a static shard. -/
inductive StaticFetch (α : Type) where
  | hit (v : α)
  | miss               -- HTTP 200 valid JSON shard, key absent -> definitely not in catalog
  | unavailable        -- HTTP 404/5xx, network/timeout, corrupt JSON, or static cooldown
  deriving DecidableEq, Repr

/-- Final client routing decision after an optional static lookup. -/
inductive ClientAction (α : Type) where
  | returnHit (v : α)
  | returnNotFound
  | callWorker
  deriving DecidableEq, Repr

/-- Decides whether to return directly from static or fall back to the dynamic Worker.
    `semanticOk` must be true whenever semantic neighbors are requested (or irrelevant for other routes). -/
def resolveStatic {α : Type}
    (allowed : Bool)
    (staticEnabled : Bool)
    (fetched : StaticFetch α)
    (semanticOk : α → Bool) : ClientAction α :=
  if !allowed || !staticEnabled then
    .callWorker
  else
    match fetched with
    | .hit v => if semanticOk v then .returnHit v else .callWorker
    | .miss => .returnNotFound
    | .unavailable => .callWorker

theorem miss_never_calls_worker {α : Type} (semanticOk : α → Bool) :
    resolveStatic true true (.miss : StaticFetch α) semanticOk = .returnNotFound := by
  rfl

theorem unavailable_fails_open_to_worker {α : Type} (allowed enabled : Bool) (semanticOk : α → Bool) :
    resolveStatic allowed enabled (.unavailable : StaticFetch α) semanticOk = .callWorker := by
  cases allowed <;> cases enabled <;> rfl

theorem disallowed_always_calls_worker {α : Type} (enabled : Bool) (f : StaticFetch α) (semanticOk : α → Bool) :
    resolveStatic false enabled f semanticOk = .callWorker := by
  cases enabled <;> rfl

theorem missing_semantic_fails_open {α : Type} (v : α) (semanticOk : α → Bool)
    (h : semanticOk v = false) :
    resolveStatic true true (.hit v) semanticOk = .callWorker := by
  simp [resolveStatic, h]

/-- Independent cooldown state for static asset host vs dynamic Worker. -/
structure Cooldowns where
  staticUntil : Nat
  workerUntil : Nat
  deriving DecidableEq, Repr

def staticReady (c : Cooldowns) (now : Nat) : Bool := decide (now ≥ c.staticUntil)
def workerReady (c : Cooldowns) (now : Nat) : Bool := decide (now ≥ c.workerUntil)

def tripStatic (c : Cooldowns) (deadline : Nat) : Cooldowns := { c with staticUntil := deadline }
def tripWorker (c : Cooldowns) (deadline : Nat) : Cooldowns := { c with workerUntil := deadline }

theorem static_cooldown_preserves_worker (c : Cooldowns) (deadline now : Nat) :
    workerReady (tripStatic c deadline) now = workerReady c now := by
  rfl

theorem worker_cooldown_preserves_static (c : Cooldowns) (deadline now : Nat) :
    staticReady (tripWorker c deadline) now = staticReady c now := by
  rfl

/-- Default Browse preset eligibility: only unfiltered default-audience pages 1..3 with limit=24. -/
structure BrowseQuery where
  audience : Audience
  media : String
  sort : String
  dir : String
  page : Nat
  limit : Nat
  hasImdb : Bool
  hasExtraFilters : Bool
  isAnime : Bool
  defaultTvNoise : Bool
  defaultReleasedBefore : Bool
  deriving DecidableEq, Repr

def validBrowseMedia (m : String) (isAnime : Bool) : Bool :=
  if isAnime then m == "tv"
  else m == "all" || m == "movie" || m == "tv"

def validBrowseSort (s : String) : Bool :=
  s == "score" || s == "popular" || s == "newest" || s == "gem"

def browseStaticEligible (q : BrowseQuery) : Bool :=
  staticAllowed .browse q.audience
    && validBrowseMedia q.media q.isAnime
    && validBrowseSort q.sort
    && q.dir == "desc"
    && q.page ≥ 1 && q.page ≤ 3
    && q.limit == 24
    && q.hasImdb
    && !q.hasExtraFilters
    && q.defaultTvNoise
    && q.defaultReleasedBefore

theorem browse_extra_filters_never_static (q : BrowseQuery) (h : q.hasExtraFilters = true) :
    browseStaticEligible q = false := by
  simp [browseStaticEligible, h]

theorem browse_page_beyond_3_never_static (q : BrowseQuery) (h : q.page > 3) :
    browseStaticEligible q = false := by
  have hle : ¬ (q.page ≤ 3) := Nat.not_le_of_gt h
  simp [browseStaticEligible, hle]

theorem browse_restricted_never_static (q : BrowseQuery)
    (h : q.audience.kidsSafe = true ∨ q.audience.maxAge.isSome = true ∨ q.audience.includeAdult = true) :
    browseStaticEligible q = false := by
  have hna := restricted_never_static_browse q.audience h
  simp [browseStaticEligible, hna]

/-- Neighbor row model for parity proof: static stores all hydrated non-adult rows from the top-24 pointers;
    client filters optional media and takes `limit`, matching Worker `handleNeighbors` for default audience. -/
structure NbRow where
  pk : Nat
  media : String
  isAdult : Bool
  deriving DecidableEq, Repr

def workerDefaultNeighbors (top24 : List NbRow) (wantMedia : Option String) (limit : Nat) : List NbRow :=
  let nonAdult := top24.filter (fun r => !r.isAdult)
  let byMedia := match wantMedia with
    | none => nonAdult
    | some m => nonAdult.filter (fun r => r.media == m)
  byMedia.take limit

def staticPrehydratedNeighbors (top24 : List NbRow) : List NbRow :=
  top24.filter (fun r => !r.isAdult)

def clientSelectNeighbors (prehydrated : List NbRow) (wantMedia : Option String) (limit : Nat) : List NbRow :=
  let byMedia := match wantMedia with
    | none => prehydrated
    | some m => prehydrated.filter (fun r => r.media == m)
  byMedia.take limit

theorem static_neighbors_match_worker_default (top24 : List NbRow) (wantMedia : Option String) (limit : Nat) :
    clientSelectNeighbors (staticPrehydratedNeighbors top24) wantMedia limit
      = workerDefaultNeighbors top24 wantMedia limit := by
  rfl

/-- Early speculative prestart of franchise/neighbor lookups before TMDB details resolve is allowed
    only when both the audience is static-eligible AND static assets are enabled (not in cooldown),
    guaranteeing zero speculative dynamic Worker traffic. -/
def prestartStaticAllowed (kind : RouteKind) (a : Audience) (staticEnabled : Bool) : Bool :=
  staticAllowed kind a && staticEnabled

theorem prestart_never_hits_worker_when_static_down (kind : RouteKind) (a : Audience) :
    prestartStaticAllowed kind a false = false := by
  simp [prestartStaticAllowed]

theorem prestart_never_runs_for_restricted_franchise (a : Audience) (staticEnabled : Bool)
    (h : a.kidsSafe = true ∨ a.maxAge.isSome = true ∨ a.includeAdult = true) :
    prestartStaticAllowed .franchise a staticEnabled = false := by
  have hna := restricted_never_static_franchise a h
  simp [prestartStaticAllowed, hna]

theorem prestart_never_runs_for_restricted_neighbors (a : Audience) (staticEnabled : Bool)
    (h : a.kidsSafe = true ∨ a.maxAge.isSome = true ∨ a.includeAdult = true) :
    prestartStaticAllowed .neighbors a staticEnabled = false := by
  have hna := restricted_never_static_neighbors a h
  simp [prestartStaticAllowed, hna]

/-- Minimum unique, released, non-adult, same-media candidates (carrying IMDb ID and poster
    and passing the full-path eligibility filter) required for the C2 static-catalog + TMDB-recs
    fast path to answer without issuing TMDB keyword-discover, studio, network, or credits fan-out. -/
def FAST_CATALOG_MIN : Nat := 12

/-- Whether More Like This may use the C2 fast path (static Layer 2 + Layer 3 shards blended with
    TMDB `recommendations` + `similar` from the parallel detail call, skipping 16x keyword discover,
    studio, network, and credits fan-out):
    - default audience only (`staticAllowed .neighbors` and `.franchise`),
    - static edge assets enabled (not in cooldown),
    - parallel TMDB detail succeeded (`detailOk`, supplying genres, `belongs_to_collection`, and recs/similar),
    - detail carried at least one genre (`hasGenres`),
    - static neighbor lookup succeeded (`catOk`) and returned at least one catalog neighbor (`hasCatalogNeighbors`),
    - franchise lookup completed (`frComplete`),
    - either the catalog returned a Collection OR the title is a standalone movie whose parallel TMDB
      detail confirms `belongs_to_collection` is absent (`hasCollectionOrStandaloneMovie`, preserving
      TMDB/TVDB/AniList and series sibling collection building),
    - at least `FAST_CATALOG_MIN` eligible candidates remain after collection exclusions.
    AI reranking (`wantAi`) is layered directly on top of C2 (synchronous `cachedMoreLike` hit or
    background `refine()` via `fastPathAiRefineAllowed`), since the parallel TMDB detail call already
    carries `credits` and `keywords`.
    Note on adult filtering: static shards and `ids.json` strictly omit `is_adult = 1`, while TMDB-sourced
    recommendations/similar pass the same `isAdultMetaRow` / `adult` filtering as the full path
    (so C2 candidates are a subset of full-path eligibility). -/
def catalogFastPathAllowed
    (a : Audience)
    (staticEnabled : Bool)
    (detailOk : Bool)
    (hasGenres : Bool)
    (catOk : Bool)
    (hasCatalogNeighbors : Bool)
    (frComplete : Bool)
    (hasCollectionOrStandaloneMovie : Bool)
    (validCount : Nat) : Bool :=
  staticAllowed .neighbors a
    && staticAllowed .franchise a
    && staticEnabled
    && detailOk
    && hasGenres
    && catOk
    && hasCatalogNeighbors
    && frComplete
    && hasCollectionOrStandaloneMovie
    && decide (validCount ≥ FAST_CATALOG_MIN)

theorem fast_path_never_for_restricted (a : Audience)
    (staticEnabled detailOk hasGenres catOk hasCatNb frComplete hasColOrStandalone : Bool) (n : Nat)
    (h : a.kidsSafe = true ∨ a.maxAge.isSome = true ∨ a.includeAdult = true) :
    catalogFastPathAllowed a staticEnabled detailOk hasGenres catOk hasCatNb frComplete hasColOrStandalone n = false := by
  have hna := restricted_never_static_neighbors a h
  simp [catalogFastPathAllowed, hna]

theorem fast_path_never_when_static_down (a : Audience)
    (detailOk hasGenres catOk hasCatNb frComplete hasColOrStandalone : Bool) (n : Nat) :
    catalogFastPathAllowed a false detailOk hasGenres catOk hasCatNb frComplete hasColOrStandalone n = false := by
  simp [catalogFastPathAllowed]

theorem fast_path_never_when_detail_failed (a : Audience)
    (staticEnabled hasGenres catOk hasCatNb frComplete hasColOrStandalone : Bool) (n : Nat) :
    catalogFastPathAllowed a staticEnabled false hasGenres catOk hasCatNb frComplete hasColOrStandalone n = false := by
  simp [catalogFastPathAllowed]

theorem fast_path_never_without_genres (a : Audience)
    (staticEnabled detailOk catOk hasCatNb frComplete hasColOrStandalone : Bool) (n : Nat) :
    catalogFastPathAllowed a staticEnabled detailOk false catOk hasCatNb frComplete hasColOrStandalone n = false := by
  simp [catalogFastPathAllowed]

theorem fast_path_never_when_catalog_failed (a : Audience)
    (staticEnabled detailOk hasGenres hasCatNb frComplete hasColOrStandalone : Bool) (n : Nat) :
    catalogFastPathAllowed a staticEnabled detailOk hasGenres false hasCatNb frComplete hasColOrStandalone n = false := by
  simp [catalogFastPathAllowed]

theorem fast_path_never_without_catalog_neighbors (a : Audience)
    (staticEnabled detailOk hasGenres catOk frComplete hasColOrStandalone : Bool) (n : Nat) :
    catalogFastPathAllowed a staticEnabled detailOk hasGenres catOk false frComplete hasColOrStandalone n = false := by
  simp [catalogFastPathAllowed]

theorem fast_path_never_when_franchise_incomplete (a : Audience)
    (staticEnabled detailOk hasGenres catOk hasCatNb hasColOrStandalone : Bool) (n : Nat) :
    catalogFastPathAllowed a staticEnabled detailOk hasGenres catOk hasCatNb false hasColOrStandalone n = false := by
  simp [catalogFastPathAllowed]

theorem fast_path_never_without_collection_or_standalone_movie (a : Audience)
    (staticEnabled detailOk hasGenres catOk hasCatNb frComplete : Bool) (n : Nat) :
    catalogFastPathAllowed a staticEnabled detailOk hasGenres catOk hasCatNb frComplete false n = false := by
  simp [catalogFastPathAllowed]

theorem fast_path_never_when_under_min (a : Audience)
    (staticEnabled detailOk hasGenres catOk hasCatNb frComplete hasColOrStandalone : Bool) (n : Nat)
    (h : n < FAST_CATALOG_MIN) :
    catalogFastPathAllowed a staticEnabled detailOk hasGenres catOk hasCatNb frComplete hasColOrStandalone n = false := by
  have hge : ¬ (n ≥ FAST_CATALOG_MIN) := Nat.not_le.mpr h
  simp [catalogFastPathAllowed, hge]

/-- Whether C2 fast path schedules background AI reranking (`refine()`) after returning the fast row:
    only when AI reranking is active (`wantAi`), detail carried valid `credits` + `keywords` for the
    AI prompt (`detailAiMetaOk`), the initial C2 row resolved completely (`rowComplete`), viewer/AI
    settings did not change mid-flight (`settingsHeld`), and no 14-day cached AI order was already
    applied synchronously (`!hasCachedAi`). -/
def fastPathAiRefineAllowed
    (wantAi : Bool)
    (detailAiMetaOk : Bool)
    (rowComplete : Bool)
    (settingsHeld : Bool)
    (hasCachedAi : Bool) : Bool :=
  wantAi && detailAiMetaOk && rowComplete && settingsHeld && !hasCachedAi

theorem ai_refine_never_when_ai_off (detailAiMetaOk rowComplete settingsHeld hasCachedAi : Bool) :
    fastPathAiRefineAllowed false detailAiMetaOk rowComplete settingsHeld hasCachedAi = false := by
  simp [fastPathAiRefineAllowed]

theorem ai_refine_never_when_cached (wantAi detailAiMetaOk rowComplete settingsHeld : Bool) :
    fastPathAiRefineAllowed wantAi detailAiMetaOk rowComplete settingsHeld true = false := by
  simp [fastPathAiRefineAllowed]

theorem ai_refine_never_when_detail_meta_incomplete (wantAi rowComplete settingsHeld hasCachedAi : Bool) :
    fastPathAiRefineAllowed wantAi false rowComplete settingsHeld hasCachedAi = false := by
  simp [fastPathAiRefineAllowed]

theorem ai_refine_never_when_row_incomplete (wantAi detailAiMetaOk settingsHeld hasCachedAi : Bool) :
    fastPathAiRefineAllowed wantAi detailAiMetaOk false settingsHeld hasCachedAi = false := by
  simp [fastPathAiRefineAllowed]

theorem ai_refine_never_when_settings_changed (wantAi detailAiMetaOk rowComplete hasCachedAi : Bool) :
    fastPathAiRefineAllowed wantAi detailAiMetaOk rowComplete false hasCachedAi = false := by
  simp [fastPathAiRefineAllowed]

/-- Whether an async C2 `refine()` result may replace the cached More Like This row:
    must not be aborted, IMDb resolution must succeed completely (`ok`), at least `FAST_CATALOG_MIN`
    titles must survive, and `aiValid` (`Date.now() < aiUntil && settingsHeld()`) must still hold. -/
def fastPathAiRefineAccept (aborted ok : Bool) (listLen : Nat) (aiValid : Bool) : Bool :=
  !aborted && ok && decide (listLen ≥ FAST_CATALOG_MIN) && aiValid

theorem ai_refine_accept_never_when_aborted (ok : Bool) (n : Nat) (aiValid : Bool) :
    fastPathAiRefineAccept true ok n aiValid = false := by
  simp [fastPathAiRefineAccept]

theorem ai_refine_accept_never_when_under_min (aborted ok : Bool) (n : Nat) (aiValid : Bool)
    (h : n < FAST_CATALOG_MIN) :
    fastPathAiRefineAccept aborted ok n aiValid = false := by
  have hge : ¬ (n ≥ FAST_CATALOG_MIN) := Nat.not_le.mpr h
  simp [fastPathAiRefineAccept, hge]

theorem ai_refine_accept_never_when_invalid (aborted ok : Bool) (n : Nat) :
    fastPathAiRefineAccept aborted ok n false = false := by
  simp [fastPathAiRefineAccept]

/-- Whether a C2 fast-path return is marked `complete` (eligible for caching / AI refine):
    requires IMDb row resolution `rowOk`, unchanged viewer/AI settings (`settingsHeld`), and — when
    AI reranking is enabled — valid `credits` + `keywords` from TMDB detail (`detailAiMetaOk`). -/
def fastPathComplete (rowOk settingsHeld wantAi detailAiMetaOk : Bool) : Bool :=
  rowOk && settingsHeld && (!wantAi || detailAiMetaOk)

theorem fast_path_incomplete_when_ai_missing_detail_meta (rowOk settingsHeld : Bool) :
    fastPathComplete rowOk settingsHeld true false = false := by
  simp [fastPathComplete]

theorem fast_path_complete_ignores_detail_meta_when_ai_off (rowOk settingsHeld detailAiMetaOk : Bool) :
    fastPathComplete rowOk settingsHeld false detailAiMetaOk = (rowOk && settingsHeld) := by
  simp [fastPathComplete]

/-- AI rerank cache (`vera.moreLikeAi`) tags candidate pool provenance (`poolTag = "c2"` vs `""`)
    so C2's ~40-title pool and the full path's pool never collide or block fresh AI scoring. -/
inductive AiPoolKind where
  | full
  | c2
  deriving DecidableEq, Repr

def aiPoolTag : AiPoolKind → String
  | .full => ""
  | .c2 => "c2"

def aiMoreCacheKey (base : String) (pool : AiPoolKind) : String :=
  match aiPoolTag pool with
  | "" => base
  | tag => base ++ ":" ++ tag

theorem c2_and_full_ai_cache_keys_distinct (base : String) :
    aiMoreCacheKey base .c2 ≠ aiMoreCacheKey base .full := by
  intro h
  have hlen : (aiMoreCacheKey base .c2).length = (aiMoreCacheKey base .full).length := congrArg String.length h
  simp [aiMoreCacheKey, aiPoolTag] at hlen
  have h1 : (":").length = 1 := by decide
  have h2 : ("c2").length = 2 := by decide
  omega

/-- Static bidirectional TMDB<->IMDb ID map (`/s/v1/ids.json`) emits only non-adult rows with valid
    positive 32-bit IDs (`<= 2^31 - 1`), is only read/warmed for the default audience when static
    assets are enabled, and uses an isolated backoff so a 404 or error never trips main static cooldown. -/
def MAX_STATIC_INT32 : Nat := 2147483647

def staticIdMapIncludes (isAdult : Bool) (tmdbId : Nat) (imdbNum : Nat) : Bool :=
  !isAdult && decide (tmdbId > 0) && decide (tmdbId ≤ MAX_STATIC_INT32)
    && decide (imdbNum > 0) && decide (imdbNum ≤ MAX_STATIC_INT32)

theorem static_id_map_never_includes_adult (tmdbId imdbNum : Nat) :
    staticIdMapIncludes true tmdbId imdbNum = false := by
  simp [staticIdMapIncludes]

def staticIdMapAllowed (a : Audience) (staticEnabled : Bool) : Bool :=
  staticAllowed .neighbors a && staticEnabled

theorem static_id_map_never_for_restricted (a : Audience) (staticEnabled : Bool)
    (h : a.kidsSafe = true ∨ a.maxAge.isSome = true ∨ a.includeAdult = true) :
    staticIdMapAllowed a staticEnabled = false := by
  have hna := restricted_never_static_neighbors a h
  simp [staticIdMapAllowed, hna]

theorem static_id_map_never_when_static_down (a : Audience) :
    staticIdMapAllowed a false = false := by
  simp [staticIdMapAllowed]

structure StaticIdMapCooldownState where
  mainStaticDown : Bool
  idMapBackoff : Bool
  deriving DecidableEq, Repr

def onIdMapFailure (s : StaticIdMapCooldownState) : StaticIdMapCooldownState :=
  { s with idMapBackoff := true }

theorem id_map_failure_preserves_main_static_cooldown (s : StaticIdMapCooldownState) :
    (onIdMapFailure s).mainStaticDown = s.mainStaticDown := by
  rfl

/-- Title card hover/press prefetch may warm static catalog shards ONLY for the default audience when
    static assets are enabled, and MUST use static-only entry points (never falling back to the Worker). -/
def staticPrefetchAllowed (a : Audience) (staticEnabled : Bool) : Bool :=
  staticAllowed .franchise a && staticAllowed .neighbors a && staticEnabled

theorem static_prefetch_never_for_restricted (a : Audience) (staticEnabled : Bool)
    (h : a.kidsSafe = true ∨ a.maxAge.isSome = true ∨ a.includeAdult = true) :
    staticPrefetchAllowed a staticEnabled = false := by
  have hfr := restricted_never_static_franchise a h
  simp [staticPrefetchAllowed, hfr]

theorem static_prefetch_never_when_static_down (a : Audience) :
    staticPrefetchAllowed a false = false := by
  simp [staticPrefetchAllowed]

/-- Direct `/s/v1/fr/<shard>.json` lookup from a cached title's `collectionId` skips the `frt` hop
    only when `isTmdbColAlias = false`; a miss in `fr` still falls back to `frt -> fr`. -/
def directFranchiseTry (hasCachedCid : Bool) (isTmdbColAlias : Bool) : Bool :=
  hasCachedCid && !isTmdbColAlias

theorem tmdb_col_alias_never_skips_frt (hasCachedCid : Bool) :
    directFranchiseTry hasCachedCid true = false := by
  simp [directFranchiseTry]

/-- Decoupled C2 candidate eligibility: candidate generation skips TMDB keyword-discover, studio,
    and network fan-out whenever static catalog + TMDB detail yield at least `FAST_CATALOG_MIN`
    eligible picks, independent of whether the franchise collection still needs a live lookup. -/
def catalogFastPathCandidatesAllowed
    (a : Audience)
    (staticEnabled : Bool)
    (detailOk : Bool)
    (hasGenres : Bool)
    (catOk : Bool)
    (hasCatalogNeighbors : Bool)
    (validCount : Nat) : Bool :=
  staticAllowed .neighbors a
    && staticEnabled
    && detailOk
    && hasGenres
    && catOk
    && hasCatalogNeighbors
    && decide (validCount ≥ FAST_CATALOG_MIN)

theorem decoupled_c2_never_for_restricted (a : Audience)
    (staticEnabled detailOk hasGenres catOk hasCatNb : Bool) (n : Nat)
    (h : a.kidsSafe = true ∨ a.maxAge.isSome = true ∨ a.includeAdult = true) :
    catalogFastPathCandidatesAllowed a staticEnabled detailOk hasGenres catOk hasCatNb n = false := by
  have hna := restricted_never_static_neighbors a h
  simp [catalogFastPathCandidatesAllowed, hna]

theorem decoupled_c2_never_when_under_min (a : Audience)
    (staticEnabled detailOk hasGenres catOk hasCatNb : Bool) (n : Nat)
    (h : n < FAST_CATALOG_MIN) :
    catalogFastPathCandidatesAllowed a staticEnabled detailOk hasGenres catOk hasCatNb n = false := by
  have hge : ¬ (n ≥ FAST_CATALOG_MIN) := Nat.not_le.mpr h
  simp [catalogFastPathCandidatesAllowed, hge]

/-- Parallel TVDB + AniList anime collection resolution: TVDB keeps strict priority over AniList,
    and an AniList failure never invalidates completeness when TVDB already produced a collection. -/
structure ParallelAnimeColResult where
  hasCollection : Bool
  fromTvdb : Bool
  complete : Bool
  deriving DecidableEq, Repr

def resolveParallelAnimeCollection
    (tvdbFound : Bool) (tvdbFailed : Bool)
    (aniFound : Bool) (aniFailed : Bool) : ParallelAnimeColResult :=
  if tvdbFound then
    { hasCollection := true, fromTvdb := true, complete := !tvdbFailed }
  else if aniFound then
    { hasCollection := true, fromTvdb := false, complete := !tvdbFailed && !aniFailed }
  else
    { hasCollection := false, fromTvdb := false, complete := !tvdbFailed && !aniFailed }

theorem parallel_anime_tvdb_wins_over_anilist (tvdbFailed aniFound aniFailed : Bool) :
    let r := resolveParallelAnimeCollection true tvdbFailed aniFound aniFailed
    r.hasCollection = true ∧ r.fromTvdb = true ∧ r.complete = !tvdbFailed := by
  simp [resolveParallelAnimeCollection]

theorem parallel_anime_anilist_failure_does_not_taint_tvdb :
    (resolveParallelAnimeCollection true false false true).complete = true := by
  rfl

theorem parallel_anime_tvdb_partial_marks_incomplete (aniFound aniFailed : Bool) :
    (resolveParallelAnimeCollection true true aniFound aniFailed).complete = false := by
  rfl

theorem parallel_anime_anilist_partial_marks_incomplete (tvdbFailed : Bool) :
    (resolveParallelAnimeCollection false tvdbFailed true true).complete = false := by
  cases tvdbFailed <;> rfl

theorem parallel_anime_both_miss_anilist_fail_marks_incomplete (tvdbFailed : Bool) :
    (resolveParallelAnimeCollection false tvdbFailed false true).complete = false := by
  cases tvdbFailed <;> rfl

/-- Typed static franchise evidence distinguishing a confirmed `frt` static miss from ambiguous
    failures, Worker 404s, or unbuildable franchises (Step 5). -/
inductive FranchiseEvidence where
  | built
  | staticMiss
  | unbuildable
  | notFoundByWorker
  | unavailable
  deriving DecidableEq, Repr

/-- Skipping live AniList collection lookups on a static `frt` miss is allowed ONLY when:
    - typed `staticMiss` (never `built`, `unbuildable`, `notFoundByWorker`, or `unavailable`),
    - `franchiseChecked = true` from the static `t` shard (a builder-supplied input bit emitted on
      complete full builds for non-adult anime whose AniList relations had zero unresolved edges —
      absent on pre-deploy shards, daily partial additions, crossovers, and unresolved relations),
    - non-empty Layer 2 neighbors (`hasL2Neighbors = true`),
    - no TMDB movie `belongs_to_collection` (`hasTmdbMovieCollection = false`).
    Live TVDB still runs whenever a TVDB key is configured (because the builder indexes only official
    TVDB lists while live TVDB also checks unofficial franchise lists), and series creator sibling
    expansion (`created_by`) remains independent. -/
def liveAnimeCollectionSkipAllowed
    (ev : FranchiseEvidence)
    (franchiseChecked : Bool)
    (hasL2Neighbors : Bool)
    (hasTmdbMovieCollection : Bool) : Bool :=
  match ev with
  | .staticMiss => franchiseChecked && hasL2Neighbors && !hasTmdbMovieCollection
  | _ => false

/-- Live TVDB collection lookups are never skipped when a TVDB key is configured, because the static
    catalog builder only indexes official TVDB lists while live TVDB also checks unofficial fan lists. -/
def liveTvdbSkipAllowed (hasTvdbKey : Bool) : Bool :=
  !hasTvdbKey

theorem tvdb_key_never_skips_live_tvdb :
    liveTvdbSkipAllowed true = false := by
  rfl

theorem non_static_miss_never_skips_live_anime_collection
    (ev : FranchiseEvidence) (h : ev ≠ .staticMiss)
    (franchiseChecked hasL2Neighbors hasTmdbMovieCollection : Bool) :
    liveAnimeCollectionSkipAllowed ev franchiseChecked hasL2Neighbors hasTmdbMovieCollection = false := by
  cases ev <;> simp_all [liveAnimeCollectionSkipAllowed]

theorem unchecked_title_never_skips_live_anime_collection
    (ev : FranchiseEvidence) (hasL2Neighbors hasTmdbMovieCollection : Bool) :
    liveAnimeCollectionSkipAllowed ev false hasL2Neighbors hasTmdbMovieCollection = false := by
  cases ev <;> rfl

theorem no_l2_neighbors_never_skips_live_anime_collection
    (ev : FranchiseEvidence) (franchiseChecked hasTmdbMovieCollection : Bool) :
    liveAnimeCollectionSkipAllowed ev franchiseChecked false hasTmdbMovieCollection = false := by
  cases ev <;> simp [liveAnimeCollectionSkipAllowed]

theorem tmdb_movie_collection_never_skips_live_collection
    (ev : FranchiseEvidence) (franchiseChecked hasL2Neighbors : Bool) :
    liveAnimeCollectionSkipAllowed ev franchiseChecked hasL2Neighbors true = false := by
  cases ev <;> simp [liveAnimeCollectionSkipAllowed]

theorem static_miss_with_full_proof_allows_skip :
    liveAnimeCollectionSkipAllowed .staticMiss true true false = true := by
  rfl

/-- Outcome of a C2 fallback when fewer than `FAST_CATALOG_MIN` candidates remain beside a resolved
    collection: if the bounded discover fallback finishes before the soft deadline, its merged result
    is returned; if it times out, the already-resolved collection and partial C2 picks are preserved
    with `complete = false` rather than letting the outer deadline wipe them out. -/
inductive FallbackStatus where
  | completed
  | timedOut
  deriving DecidableEq, Repr

structure C2FallbackResult where
  hasCollection : Bool
  pickCount : Nat
  complete : Bool
  deriving DecidableEq, Repr

def resolveC2Fallback
    (hadCollection : Bool)
    (partialPicks : Nat)
    (status : FallbackStatus)
    (fullPicks : Nat)
    (fullComplete : Bool) : C2FallbackResult :=
  match status with
  | .completed => { hasCollection := hadCollection, pickCount := fullPicks, complete := fullComplete }
  | .timedOut => { hasCollection := hadCollection, pickCount := partialPicks, complete := false }

theorem c2_fallback_timeout_preserves_resolved_collection
    (partialPicks fullPicks : Nat) (fullComplete : Bool) :
    (resolveC2Fallback true partialPicks .timedOut fullPicks fullComplete).hasCollection = true := by
  rfl

theorem c2_fallback_timeout_marks_incomplete
    (hadCol : Bool) (partialPicks fullPicks : Nat) (fullComplete : Bool) :
    (resolveC2Fallback hadCol partialPicks .timedOut fullPicks fullComplete).complete = false := by
  rfl

theorem c2_fallback_timeout_preserves_partial_picks
    (hadCol : Bool) (partialPicks fullPicks : Nat) (fullComplete : Bool) :
    (resolveC2Fallback hadCol partialPicks .timedOut fullPicks fullComplete).pickCount = partialPicks := by
  rfl

/-- Reusing an already-resolved static catalog collection MUST happen before checking the live-collection
    time budget, so an already-resolved catalog collection survives regardless of remaining budget. -/
def resolveCollectionWithBudget
    (preAwaitedCatalogCol : Bool)
    (budgetEnough : Bool)
    (liveCol : Bool) : Bool :=
  if preAwaitedCatalogCol then true
  else if budgetEnough then liveCol
  else false

theorem preawaited_catalog_collection_survives_any_budget
    (budgetEnough liveCol : Bool) :
    resolveCollectionWithBudget true budgetEnough liveCol = true := by
  rfl

theorem c2_fallback_with_preawaited_catalog_collection_never_drops_it
    (budgetEnough liveCol : Bool) (partialPicks fullPicks : Nat) (status : FallbackStatus) (fullComplete : Bool) :
    (resolveC2Fallback (resolveCollectionWithBudget true budgetEnough liveCol) partialPicks status fullPicks fullComplete).hasCollection = true := by
  cases status <;> rfl

/-- Startup pre-warm of `/s/v1/ids.json` is allowed ONLY for the default audience, with static hosting enabled,
    and on an unmetered / full-preload connection. -/
def staticIdMapWarmAllowed (a : Audience) (staticEnabled : Bool) (unmetered : Bool) : Bool :=
  staticIdMapAllowed a staticEnabled && unmetered

theorem static_id_map_warm_requires_default_unmetered (a : Audience) (staticEnabled unmetered : Bool)
    (h : staticIdMapWarmAllowed a staticEnabled unmetered = true) :
    staticAllowed .neighbors a = true ∧ staticEnabled = true ∧ unmetered = true := by
  simp [staticIdMapWarmAllowed, staticIdMapAllowed] at h
  exact ⟨h.1.1, h.1.2, h.2⟩

theorem static_id_map_warm_never_restricted (a : Audience) (staticEnabled unmetered : Bool)
    (h : a.kidsSafe = true ∨ a.maxAge.isSome = true ∨ a.includeAdult = true) :
    staticIdMapWarmAllowed a staticEnabled unmetered = false := by
  have hna := restricted_never_static_neighbors a h
  simp [staticIdMapWarmAllowed, staticIdMapAllowed, hna]

theorem static_id_map_warm_never_metered (a : Audience) (staticEnabled : Bool) :
    staticIdMapWarmAllowed a staticEnabled false = false := by
  simp [staticIdMapWarmAllowed]

/-- Recent, well-known titles for Home's billboard (`/s/v1/browse/recent-<films|series|anime>.json`, `fetchRecent`): a
    browse answer, so it is read for the default audience only. Like the ID map it has a backoff of its own: until the
    daily build has made it, a 404 leaves every other static file in use, and the Worker answers instead. -/
def recentStaticAllowed (a : Audience) (staticEnabled recentBackoff : Bool) : Bool :=
  staticAllowed .browse a && staticEnabled && !recentBackoff

theorem recent_static_never_for_restricted (a : Audience) (staticEnabled recentBackoff : Bool)
    (h : a.kidsSafe = true ∨ a.maxAge.isSome = true ∨ a.includeAdult = true) :
    recentStaticAllowed a staticEnabled recentBackoff = false := by
  have hb := restricted_never_static_browse a h
  simp [recentStaticAllowed, hb]

structure RecentCooldownState where
  mainStaticDown : Bool
  recentBackoff : Bool
  deriving DecidableEq, Repr

def onRecentFailure (s : RecentCooldownState) : RecentCooldownState := { s with recentBackoff := true }

theorem recent_failure_preserves_main_static_cooldown (s : RecentCooldownState) :
    (onRecentFailure s).mainStaticDown = s.mainStaticDown := rfl

theorem recent_failure_goes_to_worker (a : Audience) (staticEnabled : Bool) (s : RecentCooldownState) :
    recentStaticAllowed a staticEnabled (onRecentFailure s).recentBackoff = false := by
  simp [recentStaticAllowed, onRecentFailure]

end CatalogStaticSpec
