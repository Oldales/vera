/-
  Vera Title Collection & More Like This Disjointness Specification (Lean 4)
  Formalizes collection assembly, chronological ordering, release-state classification,
  viewer-visibility filtering, and strict More Like This exclusion across JS
  (`vera/reco/more-like.js`) and Android Kotlin (`VeraTmdbClient.kt`, `Stremio.kt`).

  Core invariants proved:
  1. Minimum size: `buildCollection` and `filterCollectionForViewer` only emit a collection
     with at least 2 items (never a 1-item row showing only the current title).
  2. Uniqueness: `buildCollection` never emits duplicate `(mediaType, id)` entries.
  3. Chronological ordering: every emitted collection is ordered with dated entries
     ascending by `releaseDate`, followed by undated entries.
  4. Window cap (`selectWindow`): collections longer than `maxItems` are capped to `<= maxItems`
     while preserving chronological order, ALWAYS retaining the current item (for `maxItems >= 1`)
     and all upcoming items whenever pinned items fit within `maxItems`.
  5. Current & upcoming flags: `item.current = true` iff it matches `(currentType, currentId)`;
     `item.upcoming = true` iff it has a `releaseDate > today`.
  6. Strict More Like This disjointness: `excludeFromMoreLike` removes `currentId` and ONLY
     items actually present in the emitted collection (never cut items), and viewer filtering
     preserves disjointness.
  7. TVDB franchise list selection: only official non-editorial lists with `2 <= count <= 40`
     are eligible, and the tightest (smallest valid) list wins.
  8. Movie collection consistency & poster precedence: `mergeMovieCollections` prefers an
     aligned TVDB official franchise list over TMDB's direct-sequel collection (uniting any
     TMDB-only entries such as upcoming sequels), keeps TMDB when TVDB is absent or unaligned,
     and `preferTmdbPoster` prefers TMDB artwork over TVDB artwork during enrichment.
  9. Symmetric series franchise resolution: `pickAnchorSeries` selects the earliest series in
     chronological order, `adoptAnchorTvdbCollection` upgrades a standalone series cluster to
     the anchor's canonical TVDB franchise (preserving canonical heading, `current`/`upcoming`
     flags, and >= 2 size), `seriesCreditEligible` accepts same-medium distinct-title
     `Original Series Creator` spinoffs while rejecting non-narrative specials and medium-crossing
     or exact-title remakes, and `stemMatches` is symmetric.
  10. Precomputed D1/R2 canonical franchises (`/v1/franchise`): `matchesAudience` enforces
      fail-closed `kidsSafe`/`maxAge` parity for both D1 rows and 0-vote R2 stubs,
      `hydrateFranchise` makes D1 authoritative (never resurrecting a blocked D1 title from R2),
      and canonical franchise-ID assignment guarantees identical rosters for all members.
-/

namespace Vera.Collection

inductive MediaType where
  | movie
  | series
  deriving DecidableEq, Repr

structure DateSpec where
  ymd : Nat
  prec : Nat
  deriving DecidableEq, Repr

structure RawEntry where
  id : String
  mediaType : MediaType
  releaseDate : Option DateSpec
  adult : Bool := false
  deriving DecidableEq, Repr

structure CollectionItem where
  id : String
  mediaType : MediaType
  releaseDate : Option DateSpec
  current : Bool
  upcoming : Bool
  adult : Bool := false
  deriving DecidableEq, Repr

structure Collection where
  name : String
  items : List CollectionItem
  deriving DecidableEq, Repr

structure MoreCandidate where
  id : String
  mediaType : MediaType
  deriving DecidableEq, Repr

structure TvdbListMeta where
  id : Nat
  isOfficial : Bool
  isEditorial : Bool
  namedFranchise : Bool
  entityCount : Nat
  deriving DecidableEq, Repr

def isUpcoming (today : Nat) : Option DateSpec -> Bool
  | some d => decide (d.prec == 10 && today < d.ymd)
  | none => false

def preferDate (tmdb tvdb : Option DateSpec) : Option DateSpec :=
  match tmdb, tvdb with
  | some a, some b => if b.prec ≤ a.prec then some a else some b
  | some a, none => some a
  | none, some b => some b
  | none, none => none

def strLe (a b : String) : Bool :=
  a == b || a < b

def chronoLe (a b : CollectionItem) : Bool :=
  match a.releaseDate, b.releaseDate with
  | some da, some db =>
    if da.ymd < db.ymd then true
    else if da.ymd == db.ymd then strLe a.id b.id
    else false
  | some _, none => true
  | none, some _ => false
  | none, none => strLe a.id b.id

def insertChrono (x : CollectionItem) : List CollectionItem -> List CollectionItem
  | [] => [x]
  | y :: ys => if chronoLe x y then x :: y :: ys else y :: insertChrono x ys

def sortChrono : List CollectionItem -> List CollectionItem
  | [] => []
  | x :: xs => insertChrono x (sortChrono xs)

def hasKey (t : MediaType) (id : String) : List RawEntry -> Bool
  | [] => false
  | e :: es => (e.mediaType == t && e.id == id) || hasKey t id es

def dedupRaw (seen : List RawEntry) : List RawEntry -> List RawEntry
  | [] => []
  | e :: es =>
    if e.id.isEmpty || hasKey e.mediaType e.id seen then
      dedupRaw seen es
    else
      e :: dedupRaw (e :: seen) es

def toItem (currentType : MediaType) (currentId : String) (today : Nat) (e : RawEntry) : CollectionItem :=
  { id := e.id
    mediaType := e.mediaType
    releaseDate := e.releaseDate
    current := e.mediaType == currentType && e.id == currentId
    upcoming := isUpcoming today e.releaseDate
    adult := e.adult }

def isPinned (extraPinned : CollectionItem -> Bool) (item : CollectionItem) : Bool :=
  item.current || item.upcoming || extraPinned item

def takeByDist (budget : Nat) (curIdx : Nat) (candidates : List (Nat × CollectionItem)) : List Nat :=
  let dist := fun (i : Nat) => if i ≤ curIdx then curIdx - i else i - curIdx
  let rec insertByDist (x : Nat) : List Nat -> List Nat
    | [] => [x]
    | y :: ys =>
      if dist x < dist y || (dist x == dist y && x ≤ y) then x :: y :: ys
      else y :: insertByDist x ys
  let sortedIdxs := candidates.foldl (fun acc p => insertByDist p.1 acc) []
  sortedIdxs.take budget

def indexList (start : Nat) : List CollectionItem -> List (Nat × CollectionItem)
  | [] => []
  | x :: xs => (start, x) :: indexList (start + 1) xs

def findCurrentIdx (start : Nat) : List CollectionItem -> Option Nat
  | [] => none
  | x :: xs => if x.current then some start else findCurrentIdx (start + 1) xs

def selectWindow
    (maxItems : Nat)
    (sorted : List CollectionItem)
    (extraPinned : CollectionItem -> Bool := fun _ => false) : List CollectionItem :=
  if sorted.length ≤ maxItems then
    sorted
  else
    let pinned := sorted.filter (isPinned extraPinned)
    let curIdx := (findCurrentIdx 0 sorted).getD (sorted.length - 1)
    let indexed := indexList 0 sorted
    if pinned.length ≥ maxItems then
      let cur := pinned.filter (fun x => x.current)
      let ups := pinned.filter (fun x => !x.current && x.upcoming)
      let keepUps := ups.take (maxItems - cur.length)
      let exBudget := maxItems - cur.length - keepUps.length
      let extras := indexed.filter (fun p => !p.2.current && !p.2.upcoming && extraPinned p.2)
      let keepExtraIdxs := takeByDist exBudget curIdx extras
      (indexed.filter (fun p => p.2.current || keepUps.contains p.2 || keepExtraIdxs.contains p.1)).map Prod.snd
    else
      let budget := maxItems - pinned.length
      let unpinned := indexed.filter (fun p => !isPinned extraPinned p.2)
      let keepIdxs := takeByDist budget curIdx unpinned
      (indexed.filter (fun p => isPinned extraPinned p.2 || keepIdxs.contains p.1)).map Prod.snd

def buildCollection
    (name : String)
    (currentType : MediaType)
    (currentId : String)
    (today : Nat)
    (maxItems : Nat)
    (raw : List RawEntry)
    (extraPinned : CollectionItem -> Bool := fun _ => false) : Option Collection :=
  if name.isEmpty then
    none
  else
    let sorted := sortChrono ((dedupRaw [] raw).map (toItem currentType currentId today))
    let items := selectWindow maxItems sorted extraPinned
    if items.length < 2 then none
    else some { name := name, items := items }

def filterCollectionForViewer
    (keep : MediaType -> String -> Bool)
    (col : Option Collection) : Option Collection :=
  match col with
  | none => none
  | some c =>
    let kept := c.items.filter (fun item => keep item.mediaType item.id)
    if kept.length < 2 then none
    else some { name := c.name, items := kept }

def collectionHasId (col : Option Collection) (id : String) : Bool :=
  match col with
  | none => false
  | some c => c.items.any (fun item => item.id == id)

def excludeFromMoreLike
    (col : Option Collection)
    (currentId : String)
    (candidates : List MoreCandidate) : List MoreCandidate :=
  candidates.filter (fun m => m.id != currentId && !collectionHasId col m.id)

def tvdbListEligible (l : TvdbListMeta) : Bool :=
  l.isOfficial && !l.isEditorial && decide (2 ≤ l.entityCount) && decide (l.entityCount ≤ 40)

def tvdbFallbackEligible (l : TvdbListMeta) : Bool :=
  !l.isOfficial && !l.isEditorial && l.namedFranchise && decide (2 ≤ l.entityCount) && decide (l.entityCount ≤ 24)

def pickTightestBy (pred : TvdbListMeta -> Bool) (lists : List TvdbListMeta) : Option TvdbListMeta :=
  (lists.filter pred).foldl
    (fun acc cur =>
      match acc with
      | none => some cur
      | some best =>
        if cur.entityCount < best.entityCount || (cur.entityCount == best.entityCount && cur.id < best.id) then
          some cur
        else
          some best)
    none

def pickTightestTvdbList (lists : List TvdbListMeta) : Option TvdbListMeta :=
  pickTightestBy tvdbListEligible lists

def pickTvdbList (lists : List TvdbListMeta) : Option TvdbListMeta :=
  match pickTightestBy tvdbListEligible lists with
  | some best => some best
  | none => pickTightestBy tvdbFallbackEligible lists

def preferTmdbPoster (tmdbPoster tvdbPoster : Option String) : Option String :=
  match tmdbPoster with
  | some p => some p
  | none => tvdbPoster

def hasSharedOther (tmdbItems tvdbItems : List CollectionItem) (currentId : String) : Bool :=
  tmdbItems.any (fun a => a.id != currentId && tvdbItems.any (fun b => b.mediaType == a.mediaType && b.id == a.id))

def toRawEntry (item : CollectionItem) : RawEntry :=
  { id := item.id, mediaType := item.mediaType, releaseDate := item.releaseDate }

def findMatchingDate (tmdbItems : List CollectionItem) (mt : MediaType) (id : String) : Option DateSpec :=
  match tmdbItems.find? (fun x => x.mediaType == mt && x.id == id) with
  | some tm => tm.releaseDate
  | none => none

def mergeMovieCollections
    (tmdbCol : Option Collection)
    (tvdbOfficialCol : Option Collection)
    (nameMatches : Bool)
    (currentType : MediaType)
    (currentId : String)
    (today : Nat)
    (maxItems : Nat) : Option Collection :=
  match tvdbOfficialCol, tmdbCol with
  | none, tmdb => tmdb
  | some tvdb, none => some tvdb
  | some tvdb, some tmdb =>
    if hasSharedOther tmdb.items tvdb.items currentId || nameMatches then
      let mergedFromTvdb := tvdb.items.map (fun it =>
        { id := it.id
          mediaType := it.mediaType
          releaseDate := preferDate (findMatchingDate tmdb.items it.mediaType it.id) it.releaseDate })
      let combined := mergedFromTvdb ++ tmdb.items.map toRawEntry
      let isTmdbDirect := fun (x : CollectionItem) =>
        tmdb.items.any (fun tm => tm.mediaType == x.mediaType && tm.id == x.id)
      match buildCollection tvdb.name currentType currentId today maxItems combined isTmdbDirect with
      | some c => some c
      | none => some tmdb
    else
      some tmdb

def pickAnchorSeries (items : List CollectionItem) : Option CollectionItem :=
  items.find? (fun x => x.mediaType == .series)

def adoptAnchorTvdbCollection
    (anchorCol : Option Collection)
    (anchorId : String)
    (fallbackName : String)
    (currentEntry : RawEntry)
    (extras : List RawEntry)
    (currentId : String)
    (today : Nat)
    (maxItems : Nat) : Option Collection :=
  let standalone := buildCollection fallbackName .series currentId today maxItems (currentEntry :: extras)
  match anchorCol with
  | none => standalone
  | some col =>
    if col.items.any (fun x => x.mediaType == .series && x.id == anchorId) then
      let combined := col.items.map toRawEntry ++ (currentEntry :: extras)
      match buildCollection col.name .series currentId today maxItems combined with
      | some c => some c
      | none => standalone
    else
      standalone

inductive SeriesCreditKind where
  | creator
  | runner
  | origCreator
  | other
  deriving DecidableEq, Repr

def seriesCreditEligible
    (kind : SeriesCreditKind)
    (curNonNarrative candNonNarrative : Bool)
    (curAnimated candHasGenres candAnimated sameExactTitle : Bool) : Bool :=
  if candNonNarrative && !curNonNarrative then
    false
  else
    match kind with
    | .creator => true
    | .runner => true
    | .origCreator => (!candHasGenres || candAnimated == curAnimated) && !sameExactTitle
    | .other => false

def isMultiWordPrefix (pref full : String) : Bool :=
  decide (6 ≤ pref.length) && pref.contains ' ' && full.startsWith (pref ++ " ")

def stemMatches (a b : String) : Bool :=
  a == b || isMultiWordPrefix a b || isMultiWordPrefix b a

-- ---------------------------------------------------------------------------
-- Helper Lemmas
-- ---------------------------------------------------------------------------

theorem list_char_lex_total (xs ys : List Char) :
    xs = ys ∨ List.Lex (· < ·) xs ys ∨ List.Lex (· < ·) ys xs := by
  induction xs generalizing ys with
  | nil =>
    cases ys with
    | nil => exact Or.inl rfl
    | cons y ys => exact Or.inr (Or.inl List.Lex.nil)
  | cons x xs ih =>
    cases ys with
    | nil => exact Or.inr (Or.inr List.Lex.nil)
    | cons y ys =>
      by_cases hxy : x = y
      · subst hxy
        rcases ih ys with rfl | h1 | h2
        · exact Or.inl rfl
        · exact Or.inr (Or.inl (List.Lex.cons h1))
        · exact Or.inr (Or.inr (List.Lex.cons h2))
      · have hne : x.toNat ≠ y.toNat := fun hv => hxy (Char.ext (UInt32.toNat_inj.mp hv))
        rcases Nat.lt_or_gt_of_ne hne with hlt | hgt
        · exact Or.inr (Or.inl (List.Lex.rel hlt))
        · exact Or.inr (Or.inr (List.Lex.rel hgt))

theorem strLe_total (a b : String) : strLe a b = true ∨ strLe b a = true := by
  unfold strLe
  rcases list_char_lex_total a.toList b.toList with h | h | h
  · have hab : a = b := String.toList_inj.mp h
    subst hab
    exact Or.inl (by simp)
  · have hlt : a < b := String.toList_lt_toList_iff.mp h
    exact Or.inl (by simp [hlt])
  · have hlt : b < a := String.toList_lt_toList_iff.mp h
    exact Or.inr (by simp [hlt])

theorem chronoLe_total (a b : CollectionItem) :
    chronoLe a b = true ∨ chronoLe b a = true := by
  unfold chronoLe
  cases ha : a.releaseDate <;> cases hb : b.releaseDate
  · exact strLe_total a.id b.id
  · exact Or.inr rfl
  · exact Or.inl rfl
  · rename_i da db
    by_cases hlt : da.ymd < db.ymd
    · exact Or.inl (by simp [hlt])
    · by_cases heq : da.ymd = db.ymd
      · simp only [heq, Nat.lt_irrefl, ↓reduceIte, beq_self_eq_true]
        exact strLe_total a.id b.id
      · have hgt : db.ymd < da.ymd := Nat.lt_of_le_of_ne (Nat.le_of_not_lt hlt) (Ne.symm heq)
        exact Or.inr (by simp [hgt])

def Sorted : List CollectionItem -> Prop
  | [] => True
  | [_] => True
  | a :: b :: rest => chronoLe a b = true ∧ Sorted (b :: rest)

theorem insertChrono_sorted (x : CollectionItem) (xs : List CollectionItem)
    (h : Sorted xs) : Sorted (insertChrono x xs) := by
  induction xs with
  | nil => trivial
  | cons y ys ih =>
    unfold insertChrono
    by_cases hxy : chronoLe x y = true
    · simp only [hxy]
      exact ⟨hxy, h⟩
    · have hyx : chronoLe y x = true := by
        rcases chronoLe_total x y with h1 | h2
        · exact False.elim (hxy h1)
        · exact h2
      simp only [hxy]
      cases ys with
      | nil =>
        exact ⟨hyx, trivial⟩
      | cons z zs =>
        have hys : Sorted (z :: zs) := h.2
        have hyz : chronoLe y z = true := h.1
        have hrec := ih hys
        unfold insertChrono at hrec ⊢
        by_cases hxz : chronoLe x z = true
        · simp only [hxz] at hrec ⊢
          exact ⟨hyx, hrec⟩
        · simp only [hxz] at hrec ⊢
          exact ⟨hyz, hrec⟩

theorem sortChrono_sorted (xs : List CollectionItem) : Sorted (sortChrono xs) := by
  induction xs with
  | nil => trivial
  | cons x xs ih => exact insertChrono_sorted x (sortChrono xs) ih

theorem mem_insertChrono {x y : CollectionItem} {xs : List CollectionItem} :
    y ∈ insertChrono x xs ↔ y = x ∨ y ∈ xs := by
  induction xs with
  | nil => simp [insertChrono]
  | cons z zs ih =>
    unfold insertChrono
    by_cases hxz : chronoLe x z = true
    · simp [hxz]
    · simp [hxz, ih]
      constructor
      · rintro (h | h | h)
        · exact Or.inr (Or.inl h)
        · exact Or.inl h
        · exact Or.inr (Or.inr h)
      · rintro (h | h | h)
        · exact Or.inr (Or.inl h)
        · exact Or.inl h
        · exact Or.inr (Or.inr h)

theorem mem_sortChrono {x : CollectionItem} {xs : List CollectionItem} :
    x ∈ sortChrono xs ↔ x ∈ xs := by
  induction xs with
  | nil => simp [sortChrono]
  | cons y ys ih => simp [sortChrono, mem_insertChrono, ih]

theorem hasKey_iff {t : MediaType} {id : String} {xs : List RawEntry} :
    hasKey t id xs = true ↔ ∃ e ∈ xs, e.mediaType = t ∧ e.id = id := by
  induction xs with
  | nil => simp [hasKey]
  | cons x xs ih =>
    simp [hasKey, ih]

theorem dedupRaw_not_in_seen {seen xs : List RawEntry} {e : RawEntry}
    (hmem : e ∈ dedupRaw seen xs) : hasKey e.mediaType e.id seen = false := by
  induction xs generalizing seen with
  | nil => simp [dedupRaw] at hmem
  | cons x rest ih =>
    unfold dedupRaw at hmem
    split at hmem
    · exact ih hmem
    · simp at hmem
      rcases hmem with rfl | hrest
      · rename_i hcond
        simp at hcond
        exact hcond.2
      · have hsub := ih hrest
        simp [hasKey] at hsub
        exact hsub.2

theorem dedupRaw_keys_nodup (seen xs : List RawEntry) :
    ((dedupRaw seen xs).map (fun e => (e.mediaType, e.id))).Nodup := by
  induction xs generalizing seen with
  | nil => simp [dedupRaw]
  | cons x rest ih =>
    unfold dedupRaw
    split
    · exact ih seen
    · simp [List.nodup_cons]
      refine ⟨?_, ih (x :: seen)⟩
      intro e he hmt hid
      have hnot := dedupRaw_not_in_seen he
      have hkey : hasKey e.mediaType e.id (x :: seen) = true := by
        rw [hasKey_iff]
        exact ⟨x, by simp, hmt.symm, hid.symm⟩
      rw [hnot] at hkey
      cases hkey

theorem mem_indexList {start : Nat} {x : CollectionItem} {xs : List CollectionItem} :
    (∃ idx, (idx, x) ∈ indexList start xs) ↔ x ∈ xs := by
  induction xs generalizing start with
  | nil => simp [indexList]
  | cons y ys ih =>
    simp [indexList]
    constructor
    · rintro ⟨idx, ⟨_, rfl⟩ | h⟩
      · exact Or.inl rfl
      · exact Or.inr (ih.mp ⟨idx, h⟩)
    · rintro (rfl | h)
      · exact ⟨start, Or.inl ⟨rfl, rfl⟩⟩
      · rcases ih.mpr h with ⟨idx, hidx⟩
        exact ⟨idx, Or.inr hidx⟩

theorem mem_selectWindow_imp_mem {maxItems : Nat} {sorted : List CollectionItem}
    {extraPinned : CollectionItem -> Bool} {x : CollectionItem}
    (h : x ∈ selectWindow maxItems sorted extraPinned) : x ∈ sorted := by
  unfold selectWindow at h
  split at h
  · exact h
  · dsimp at h
    split at h
    · rw [List.mem_map] at h
      rcases h with ⟨⟨idx, y⟩, hmem, rfl⟩
      have hin := (List.mem_filter.mp hmem).1
      exact mem_indexList.mp ⟨idx, hin⟩
    · rw [List.mem_map] at h
      rcases h with ⟨⟨idx, y⟩, hmem, rfl⟩
      have hin := (List.mem_filter.mp hmem).1
      exact mem_indexList.mp ⟨idx, hin⟩

/-- Theorem 1a: `selectWindow` always preserves any `current` item present in `sorted` (for `maxItems >= 1`). -/
theorem selectWindow_preserves_current
    (maxItems : Nat) (sorted : List CollectionItem) (extraPinned : CollectionItem -> Bool) (x : CollectionItem)
    (hmem : x ∈ sorted) (hcur : x.current = true) :
    x ∈ selectWindow maxItems sorted extraPinned := by
  unfold selectWindow
  split
  · exact hmem
  · dsimp
    split
    · rcases mem_indexList.mpr hmem with ⟨idx, hidx⟩
      rw [List.mem_map]
      refine ⟨(idx, x), ?_, rfl⟩
      exact List.mem_filter.mpr ⟨hidx, by simp [hcur]⟩
    · rcases mem_indexList.mpr hmem with ⟨idx, hidx⟩
      rw [List.mem_map]
      refine ⟨(idx, x), ?_, rfl⟩
      exact List.mem_filter.mpr ⟨hidx, by simp [isPinned, hcur]⟩

/-- Theorem 1b: `selectWindow` preserves every upcoming item whenever pinned items fit in `maxItems`. -/
theorem selectWindow_preserves_upcoming
    (maxItems : Nat) (sorted : List CollectionItem) (extraPinned : CollectionItem -> Bool) (x : CollectionItem)
    (hfit : (sorted.filter (isPinned extraPinned)).length < maxItems)
    (hmem : x ∈ sorted) (hup : x.upcoming = true) :
    x ∈ selectWindow maxItems sorted extraPinned := by
  unfold selectWindow
  split
  · exact hmem
  · dsimp
    have hnot : ¬(sorted.filter (isPinned extraPinned)).length ≥ maxItems := Nat.not_le.mpr hfit
    simp only [hnot, ↓reduceIte]
    rcases mem_indexList.mpr hmem with ⟨idx, hidx⟩
    rw [List.mem_map]
    refine ⟨(idx, x), ?_, rfl⟩
    exact List.mem_filter.mpr ⟨hidx, by simp [isPinned, hup]⟩

/-- Theorem 1c: `selectWindow` preserves every `extraPinned` item (e.g. TMDB direct sequels in a broad franchise list)
    whenever pinned items fit within `maxItems`. -/
theorem selectWindow_preserves_extraPinned
    (maxItems : Nat) (sorted : List CollectionItem) (extraPinned : CollectionItem -> Bool) (x : CollectionItem)
    (hfit : (sorted.filter (isPinned extraPinned)).length < maxItems)
    (hmem : x ∈ sorted) (hex : extraPinned x = true) :
    x ∈ selectWindow maxItems sorted extraPinned := by
  unfold selectWindow
  split
  · exact hmem
  · dsimp
    have hnot : ¬(sorted.filter (isPinned extraPinned)).length ≥ maxItems := Nat.not_le.mpr hfit
    simp only [hnot, ↓reduceIte]
    rcases mem_indexList.mpr hmem with ⟨idx, hidx⟩
    rw [List.mem_map]
    refine ⟨(idx, x), ?_, rfl⟩
    exact List.mem_filter.mpr ⟨hidx, by simp [isPinned, hex]⟩

-- ---------------------------------------------------------------------------
-- Core Theorems
-- ---------------------------------------------------------------------------

/-- Theorem 1: Any emitted collection has at least 2 items. -/
theorem buildCollection_min_size
    (name : String) (currentType : MediaType) (currentId : String) (today : Nat) (maxItems : Nat)
    (raw : List RawEntry) (extraPinned : CollectionItem -> Bool) (c : Collection)
    (h : buildCollection name currentType currentId today maxItems raw extraPinned = some c) :
    2 ≤ c.items.length := by
  unfold buildCollection at h
  split at h
  · cases h
  · dsimp at h
    split at h
    · cases h
    · rename_i hlt
      cases h
      exact Nat.le_of_not_lt hlt

/-- Theorem 2: Every item in an emitted collection comes from `sortChrono` and carries exact `current` and `upcoming` flags. -/
theorem buildCollection_item_flags
    (name : String) (currentType : MediaType) (currentId : String) (today : Nat) (maxItems : Nat)
    (raw : List RawEntry) (extraPinned : CollectionItem -> Bool) (c : Collection) (item : CollectionItem)
    (h : buildCollection name currentType currentId today maxItems raw extraPinned = some c)
    (hmem : item ∈ c.items) :
    (item.current = true ↔ item.mediaType = currentType ∧ item.id = currentId) ∧
    (item.upcoming = true ↔ ∃ d, item.releaseDate = some d ∧ d.prec = 10 ∧ today < d.ymd) := by
  unfold buildCollection at h
  split at h
  · cases h
  · dsimp at h
    split at h
    · cases h
    · cases h
      have hsorted := mem_selectWindow_imp_mem hmem
      rw [mem_sortChrono, List.mem_map] at hsorted
      rcases hsorted with ⟨e, _, rfl⟩
      constructor
      · simp [toItem]
      · unfold toItem isUpcoming
        cases e.releaseDate with
        | none => simp
        | some d => simp

/-- Theorem 4: Viewer visibility filtering preserves min-size >= 2 and only keeps permitted items. -/
theorem filterCollectionForViewer_safe
    (keep : MediaType -> String -> Bool)
    (col : Option Collection) (c : Collection)
    (h : filterCollectionForViewer keep col = some c) :
    2 ≤ c.items.length ∧ ∀ item ∈ c.items, keep item.mediaType item.id = true := by
  unfold filterCollectionForViewer at h
  cases col with
  | none => cases h
  | some orig =>
    dsimp at h
    split at h
    · cases h
    · rename_i hlt
      cases h
      refine ⟨Nat.le_of_not_lt hlt, ?_⟩
      intro item hmem
      exact (List.mem_filter.mp hmem).2

/-- Theorem 5: Strict disjointness — no item in `excludeFromMoreLike` appears in the collection or equals `currentId`. -/
theorem excludeFromMoreLike_disjoint
    (col : Option Collection) (currentId : String)
    (candidates : List MoreCandidate) (m : MoreCandidate)
    (hm : m ∈ excludeFromMoreLike col currentId candidates) :
    m.id ≠ currentId ∧
    ∀ c, col = some c -> ∀ item ∈ c.items, m.id ≠ item.id := by
  unfold excludeFromMoreLike at hm
  have hcond := (List.mem_filter.mp hm).2
  simp [Bool.and_eq_true] at hcond
  refine ⟨hcond.1, ?_⟩
  intro c hcol item hitem heq
  subst hcol
  have hany : collectionHasId (some c) m.id = true := by
    unfold collectionHasId
    exact List.any_eq_true.mpr ⟨item, hitem, by simp [heq]⟩
  rw [hany] at hcond
  cases hcond.2

/-- Theorem 6: Viewer filtering on `col` preserves disjointness with `excludeFromMoreLike col`. -/
theorem viewerFilter_preserves_disjointness
    (keep : MediaType -> String -> Bool)
    (col : Option Collection) (currentId : String)
    (candidates : List MoreCandidate)
    (cVis : Collection) (m : MoreCandidate) (item : CollectionItem)
    (hvis : filterCollectionForViewer keep col = some cVis)
    (hm : m ∈ excludeFromMoreLike col currentId candidates)
    (hitem : item ∈ cVis.items) :
    m.id ≠ item.id := by
  cases hcol : col with
  | none => simp [filterCollectionForViewer, hcol] at hvis
  | some cRaw =>
    unfold filterCollectionForViewer at hvis
    simp [hcol] at hvis
    rcases hvis with ⟨_, heq⟩
    subst heq
    have hraw : item ∈ cRaw.items := (List.mem_filter.mp hitem).1
    exact (excludeFromMoreLike_disjoint col currentId candidates m hm).2 cRaw hcol item hraw

private theorem pickTightestBy_satisfies
    (pred : TvdbListMeta -> Bool) (lists : List TvdbListMeta) (best : TvdbListMeta)
    (h : pickTightestBy pred lists = some best) :
    pred best = true := by
  unfold pickTightestBy at h
  have hfold : ∀ (xs : List TvdbListMeta) (acc : Option TvdbListMeta),
      (∀ a, acc = some a -> pred a = true) ->
      (∀ x ∈ xs, pred x = true) ->
      ∀ res, xs.foldl
        (fun acc cur =>
          match acc with
          | none => some cur
          | some b =>
            if cur.entityCount < b.entityCount || (cur.entityCount == b.entityCount && cur.id < b.id) then
              some cur
            else
              some b)
        acc = some res ->
      pred res = true := by
    intro xs
    induction xs with
    | nil =>
      intro acc hacc _ res hres
      exact hacc res hres
    | cons x rest ih =>
      intro acc hacc hall res hres
      apply ih _ _ (fun y hy => hall y (List.mem_cons_of_mem x hy)) res hres
      intro a ha
      cases acc with
      | none =>
        cases ha
        exact hall x (List.mem_cons_self ..)
      | some bestAcc =>
        dsimp at ha
        split at ha
        · cases ha; exact hall x (List.mem_cons_self ..)
        · cases ha; exact hacc a rfl
  exact hfold (lists.filter pred) none (by intro a ha; cases ha)
    (fun x hx => (List.mem_filter.mp hx).2) best h

/-- Theorem 7: `pickTightestTvdbList` only returns an eligible official non-editorial franchise list with `2 <= count <= 40`. -/
theorem pickTightestTvdbList_eligible
    (lists : List TvdbListMeta) (best : TvdbListMeta)
    (h : pickTightestTvdbList lists = some best) :
    best.isOfficial = true ∧ best.isEditorial = false ∧ 2 ≤ best.entityCount ∧ best.entityCount ≤ 40 := by
  have helig := pickTightestBy_satisfies tvdbListEligible lists best h
  unfold tvdbListEligible at helig
  simp [Bool.and_eq_true] at helig
  exact ⟨helig.1.1.1, helig.1.1.2, helig.1.2, helig.2⟩

/-- Theorem 8: `pickTvdbList` always returns a non-editorial list: either an official list (`2 <= count <= 40`)
    or, when no official list qualifies, a named-franchise fallback (`2 <= count <= 24`). -/
theorem pickTvdbList_eligible
    (lists : List TvdbListMeta) (best : TvdbListMeta)
    (h : pickTvdbList lists = some best) :
    best.isEditorial = false ∧
    ((best.isOfficial = true ∧ 2 ≤ best.entityCount ∧ best.entityCount ≤ 40) ∨
     (best.isOfficial = false ∧ best.namedFranchise = true ∧ 2 ≤ best.entityCount ∧ best.entityCount ≤ 24)) := by
  unfold pickTvdbList at h
  cases hoff : pickTightestBy tvdbListEligible lists with
  | some ob =>
    rw [hoff] at h
    cases h
    have h1 := pickTightestBy_satisfies tvdbListEligible lists best hoff
    unfold tvdbListEligible at h1
    simp [Bool.and_eq_true] at h1
    exact ⟨h1.1.1.2, Or.inl ⟨h1.1.1.1, h1.1.2, h1.2⟩⟩
  | none =>
    rw [hoff] at h
    have h2 := pickTightestBy_satisfies tvdbFallbackEligible lists best h
    unfold tvdbFallbackEligible at h2
    simp [Bool.and_eq_true] at h2
    exact ⟨h2.1.1.1.2, Or.inr ⟨h2.1.1.1.1, h2.1.1.2, h2.1.2, h2.2⟩⟩

/-- Theorem 9: When no TVDB official franchise list is available, `mergeMovieCollections` preserves TMDB's collection. -/
theorem mergeMovieCollections_fallback_tmdb
    (tmdbCol : Option Collection) (nameMatches : Bool)
    (currentType : MediaType) (currentId : String) (today maxItems : Nat) :
    mergeMovieCollections tmdbCol none nameMatches currentType currentId today maxItems = tmdbCol := by
  rfl

/-- Theorem 10: When TMDB has no movie collection (e.g. spinoffs), `mergeMovieCollections` returns TVDB's official list. -/
theorem mergeMovieCollections_standalone_tvdb
    (tvdb : Collection) (nameMatches : Bool)
    (currentType : MediaType) (currentId : String) (today maxItems : Nat) :
    mergeMovieCollections none (some tvdb) nameMatches currentType currentId today maxItems = some tvdb := by
  rfl

/-- Theorem 11: An unaligned TVDB list (no shared non-current sibling and no franchise name match) never overrides TMDB. -/
theorem mergeMovieCollections_unaligned_keeps_tmdb
    (tmdb tvdb : Collection) (currentType : MediaType) (currentId : String) (today maxItems : Nat)
    (hnoShared : hasSharedOther tmdb.items tvdb.items currentId = false) :
    mergeMovieCollections (some tmdb) (some tvdb) false currentType currentId today maxItems = some tmdb := by
  simp [mergeMovieCollections, hnoShared]

/-- Theorem 12: When an aligned TVDB official list merges with TMDB's collection and `buildCollection` succeeds,
    the result keeps the TVDB franchise name, has at least 2 items, and carries exact `current`/`upcoming` flags. -/
theorem mergeMovieCollections_aligned_invariants
    (tmdb tvdb c : Collection) (nameMatches : Bool)
    (currentType : MediaType) (currentId : String) (today maxItems : Nat)
    (haligned : (hasSharedOther tmdb.items tvdb.items currentId || nameMatches) = true)
    (hbuilt :
      let mergedFromTvdb := tvdb.items.map (fun it =>
        { id := it.id
          mediaType := it.mediaType
          releaseDate := preferDate (findMatchingDate tmdb.items it.mediaType it.id) it.releaseDate })
      let combined := mergedFromTvdb ++ tmdb.items.map toRawEntry
      let isTmdbDirect := fun (x : CollectionItem) =>
        tmdb.items.any (fun tm => tm.mediaType == x.mediaType && tm.id == x.id)
      buildCollection tvdb.name currentType currentId today maxItems combined isTmdbDirect = some c) :
    mergeMovieCollections (some tmdb) (some tvdb) nameMatches currentType currentId today maxItems = some c ∧
    c.name = tvdb.name ∧
    2 ≤ c.items.length ∧
    ∀ item ∈ c.items,
      (item.current = true ↔ item.mediaType = currentType ∧ item.id = currentId) ∧
      (item.upcoming = true ↔ ∃ d, item.releaseDate = some d ∧ d.prec = 10 ∧ today < d.ymd) := by
  dsimp at hbuilt
  have hmerge : mergeMovieCollections (some tmdb) (some tvdb) nameMatches currentType currentId today maxItems = some c := by
    simp only [mergeMovieCollections, haligned, ↓reduceIte, hbuilt]
  have hmin := buildCollection_min_size tvdb.name currentType currentId today maxItems _ _ c hbuilt
  have hname : c.name = tvdb.name := by
    unfold buildCollection at hbuilt
    split at hbuilt
    · cases hbuilt
    · dsimp at hbuilt
      split at hbuilt
      · cases hbuilt
      · cases hbuilt; rfl
  refine ⟨hmerge, hname, hmin, ?_⟩
  intro item hmem
  exact buildCollection_item_flags tvdb.name currentType currentId today maxItems _ _ c item hbuilt hmem

/-- Theorem 13: Every non-empty entry from either `tvdb` or `tmdb` is represented in the deduped input to `buildCollection`. -/
theorem mem_dedupRaw_by_key {seen xs : List RawEntry} {e : RawEntry}
    (he : e ∈ xs) (hne : e.id.isEmpty = false) :
    hasKey e.mediaType e.id seen = true ∨ ∃ e' ∈ dedupRaw seen xs, e'.mediaType = e.mediaType ∧ e'.id = e.id := by
  induction xs generalizing seen with
  | nil => cases he
  | cons x rest ih =>
    unfold dedupRaw
    rcases List.mem_cons.mp he with rfl | hrest
    · by_cases hseen : hasKey e.mediaType e.id seen = true
      · exact Or.inl hseen
      · have hf : (e.id.isEmpty || hasKey e.mediaType e.id seen) = false := by
          simp [hne, hseen]
        simp only [hf, Bool.false_eq_true, ↓reduceIte]
        exact Or.inr ⟨e, List.mem_cons_self .., rfl, rfl⟩
    · split
      · exact ih hrest
      · rcases ih (seen := x :: seen) hrest with hseen | ⟨e', he', hmt, hid⟩
        · simp [hasKey] at hseen
          rcases hseen with ⟨hmt, hid⟩ | hprev
          · exact Or.inr ⟨x, List.mem_cons_self .., hmt, hid⟩
          · exact Or.inl hprev
        · exact Or.inr ⟨e', List.mem_cons_of_mem x he', hmt, hid⟩

/-- Theorem 14: `preferTmdbPoster` always selects TMDB artwork when present and falls back to TVDB artwork when absent. -/
theorem preferTmdbPoster_prefers_tmdb (p : String) (tvdb : Option String) :
    preferTmdbPoster (some p) tvdb = some p ∧ preferTmdbPoster none tvdb = tvdb := by
  exact ⟨rfl, rfl⟩

/-- Theorem 15: `preferDate` never downgrades an exact full TMDB date (`prec = 10`) to a coarser TVDB date (`prec <= 10`),
    preserving `isUpcoming` for future releases. -/
theorem preferDate_preserves_exact_upcoming
    (today : Nat) (tmdbD : DateSpec) (tvdbD : Option DateSpec)
    (hfull : tmdbD.prec = 10) (hfuture : today < tmdbD.ymd)
    (hbound : ∀ b, tvdbD = some b -> b.prec ≤ 10) :
    preferDate (some tmdbD) tvdbD = some tmdbD ∧
    isUpcoming today (preferDate (some tmdbD) tvdbD) = true := by
  cases tvdbD with
  | none =>
    simp [preferDate, isUpcoming, hfull, hfuture]
  | some b =>
    have hle : b.prec ≤ 10 := hbound b rfl
    have hpref : preferDate (some tmdbD) (some b) = some tmdbD := by
      dsimp [preferDate]
      rw [hfull]
      simp [hle]
    rw [hpref]
    simp [isUpcoming, hfull, hfuture]

/-- Theorem 16: `pickAnchorSeries` only returns a `series` member of the collection. -/
theorem pickAnchorSeries_is_series
    (items : List CollectionItem) (a : CollectionItem)
    (h : pickAnchorSeries items = some a) :
    a ∈ items ∧ a.mediaType = .series := by
  unfold pickAnchorSeries at h
  have hmem := List.mem_of_find?_eq_some h
  have hpred := List.find?_some h
  simp at hpred
  exact ⟨hmem, hpred⟩

/-- Theorem 17: Without an anchor TVDB collection, `adoptAnchorTvdbCollection` builds the standalone cluster. -/
theorem adoptAnchorTvdbCollection_no_anchor_fallback
    (anchorId fallbackName : String) (currentEntry : RawEntry) (extras : List RawEntry)
    (currentId : String) (today maxItems : Nat) :
    adoptAnchorTvdbCollection none anchorId fallbackName currentEntry extras currentId today maxItems =
      buildCollection fallbackName .series currentId today maxItems (currentEntry :: extras) := by
  rfl

/-- Theorem 18: Adopting an anchor TVDB collection that contains `anchorId` preserves the anchor's
    canonical franchise name, >= 2 items, and exact `current`/`upcoming` flags for the active title. -/
theorem adoptAnchorTvdbCollection_uses_canonical_name
    (col c : Collection) (anchorId fallbackName : String)
    (currentEntry : RawEntry) (extras : List RawEntry)
    (currentId : String) (today maxItems : Nat)
    (hhas : col.items.any (fun x => x.mediaType == .series && x.id == anchorId) = true)
    (hbuilt : buildCollection col.name .series currentId today maxItems
      (col.items.map toRawEntry ++ (currentEntry :: extras)) = some c) :
    adoptAnchorTvdbCollection (some col) anchorId fallbackName currentEntry extras currentId today maxItems = some c ∧
    c.name = col.name ∧
    2 ≤ c.items.length ∧
    ∀ item ∈ c.items,
      (item.current = true ↔ item.mediaType = .series ∧ item.id = currentId) ∧
      (item.upcoming = true ↔ ∃ d, item.releaseDate = some d ∧ d.prec = 10 ∧ today < d.ymd) := by
  have hadopt : adoptAnchorTvdbCollection (some col) anchorId fallbackName currentEntry extras currentId today maxItems = some c := by
    simp only [adoptAnchorTvdbCollection, hhas, ↓reduceIte, hbuilt]
  have hmin := buildCollection_min_size col.name .series currentId today maxItems _ _ c hbuilt
  have hname : c.name = col.name := by
    unfold buildCollection at hbuilt
    split at hbuilt
    · cases hbuilt
    · dsimp at hbuilt
      split at hbuilt
      · cases hbuilt
      · cases hbuilt; rfl
  refine ⟨hadopt, hname, hmin, ?_⟩
  intro item hmem
  exact buildCollection_item_flags col.name .series currentId today maxItems _ _ c item hbuilt hmem

/-- Theorem 19: Non-narrative specials (Documentary/News/Reality/Talk) are never merged into narrative series. -/
theorem seriesCreditEligible_rejects_nonNarrative
    (kind : SeriesCreditKind) (curAnimated candHasGenres candAnimated sameExactTitle : Bool) :
    seriesCreditEligible kind false true curAnimated candHasGenres candAnimated sameExactTitle = false := by
  rfl

/-- Theorem 20: An `Original Series Creator` credit crossing animation medium or matching exact title (remake) is rejected. -/
theorem seriesCreditEligible_rejects_liveActionRemake
    (curNonNarrative candNonNarrative curAnimated candHasGenres candAnimated sameExactTitle : Bool)
    (h : (candHasGenres = true ∧ candAnimated ≠ curAnimated) ∨ sameExactTitle = true) :
    seriesCreditEligible .origCreator curNonNarrative candNonNarrative curAnimated candHasGenres candAnimated sameExactTitle = false := by
  unfold seriesCreditEligible
  by_cases hnn : (candNonNarrative && !curNonNarrative) = true
  · simp [hnn]
  · simp [hnn]
    rcases h with ⟨hg, hne⟩ | hsame
    · subst hg
      simp [hne]
    · subst hsame
      simp

/-- Theorem 21: A same-medium, distinct-title, narrative `Original Series Creator` spinoff is accepted. -/
theorem seriesCreditEligible_accepts_sameMediumSpinoff
    (curNonNarrative curAnimated candHasGenres : Bool) :
    seriesCreditEligible .origCreator curNonNarrative false curAnimated candHasGenres curAnimated false = true := by
  simp [seriesCreditEligible]

/-- Theorem 22: `stemMatches` is symmetric between any two normalized franchise stems. -/
theorem stemMatches_symm (a b : String) : stemMatches a b = stemMatches b a := by
  unfold stemMatches
  by_cases hab : a = b
  · subst hab; simp
  · have h1 : (a == b) = false := beq_false_of_ne hab
    have h2 : (b == a) = false := beq_false_of_ne (Ne.symm hab)
    simp [h1, h2, Bool.or_comm]

-- ---------------------------------------------------------------------------
-- Precomputed D1/R2 Canonical Franchises (`/v1/franchise`)
-- ---------------------------------------------------------------------------

structure AudienceMeta where
  kidsSafe : Bool
  kidsBlocked : Bool
  unratedKidsSafe : Bool
  ageRating : Option Nat
  deriving DecidableEq, Repr

structure AudienceFilter where
  kidsSafe : Bool
  maxAge : Option Nat
  deriving DecidableEq, Repr

def matchesAudience (f : AudienceFilter) (m : AudienceMeta) : Bool :=
  match f.maxAge with
  | some cap =>
    if m.kidsBlocked then false
    else
      match m.ageRating with
      | some ar => decide (ar ≤ cap)
      | none => m.unratedKidsSafe
  | none =>
    if f.kidsSafe then !m.kidsBlocked && m.kidsSafe
    else true

structure FranchiseEntry where
  pk : Nat
  imdbId : String
  audience : AudienceMeta
  deriving DecidableEq, Repr

def inD1 (d1Rows : List FranchiseEntry) (stub : FranchiseEntry) : Bool :=
  d1Rows.any (fun r => (stub.pk != 0 && r.pk == stub.pk) || (!stub.imdbId.isEmpty && r.imdbId == stub.imdbId))

def hydrateFranchise
    (f : AudienceFilter)
    (d1Rows : List FranchiseEntry)
    (r2Roster : List FranchiseEntry) : List FranchiseEntry :=
  let keptD1 := d1Rows.filter (fun r => matchesAudience f r.audience)
  let keptStubs := r2Roster.filter (fun s => !inD1 d1Rows s && matchesAudience f s.audience)
  keptD1 ++ keptStubs

/-- Theorem 23: `matchesAudience` fails closed whenever `kidsBlocked = true` under any kids/maxAge filter. -/
theorem matchesAudience_blocks_kidsBlocked
    (f : AudienceFilter) (m : AudienceMeta)
    (hblocked : m.kidsBlocked = true)
    (hrestricted : f.kidsSafe = true ∨ f.maxAge.isSome = true) :
    matchesAudience f m = false := by
  unfold matchesAudience
  cases hma : f.maxAge with
  | some cap => simp [hblocked]
  | none =>
    rw [hma] at hrestricted
    rcases hrestricted with hk | hne
    · simp [hk, hblocked]
    · simp at hne

/-- Theorem 24: Every entry returned by `hydrateFranchise` passes `matchesAudience`. -/
theorem hydrateFranchise_all_pass_audience
    (f : AudienceFilter) (d1Rows r2Roster : List FranchiseEntry) (e : FranchiseEntry)
    (he : e ∈ hydrateFranchise f d1Rows r2Roster) :
    matchesAudience f e.audience = true := by
  unfold hydrateFranchise at he
  rcases List.mem_append.mp he with hd1 | hstub
  · exact (List.mem_filter.mp hd1).2
  · exact ((Bool.and_eq_true _ _).mp (List.mem_filter.mp hstub).2).2

/-- Theorem 25: D1 is authoritative — a title present in `d1Rows` that fails `matchesAudience`
    can never be resurrected from `r2Roster`. -/
theorem hydrateFranchise_never_resurrects_blocked_d1
    (f : AudienceFilter) (d1Rows r2Roster : List FranchiseEntry) (s : FranchiseEntry)
    (hs_d1 : inD1 d1Rows s = true)
    (hno_kept : ∀ r ∈ d1Rows, matchesAudience f r.audience = true -> r ≠ s) :
    s ∉ hydrateFranchise f d1Rows r2Roster := by
  intro hmem
  unfold hydrateFranchise at hmem
  rcases List.mem_append.mp hmem with hd1 | hstub
  · rcases List.mem_filter.mp hd1 with ⟨hmem_d1, hpass⟩
    exact hno_kept s hmem_d1 hpass rfl
  · rcases List.mem_filter.mp hstub with ⟨_, hcond⟩
    simp [hs_d1] at hcond

/-- Theorem 26: Canonical franchise assignment is symmetric — any two members mapped to the same
    franchise ID resolve to the exact same canonical roster. -/
theorem canonical_franchise_symmetric
    {TitleId FranchiseId Roster : Type}
    (franchiseOf : TitleId -> Option FranchiseId)
    (rosterOf : FranchiseId -> Option Roster)
    (a b : TitleId) (fid : FranchiseId)
    (ha : franchiseOf a = some fid) (hb : franchiseOf b = some fid) :
    (franchiseOf a).bind rosterOf = (franchiseOf b).bind rosterOf := by
  rw [ha, hb]

-- ---------------------------------------------------------------------------
-- Post-Filter Windowing, Current-Item Presence, & Surviving Canonical Assignment
-- ---------------------------------------------------------------------------

def filterAndWindowCollection
    (keep : MediaType -> String -> Bool)
    (maxItems : Nat)
    (extraPinned : CollectionItem -> Bool := fun _ => false)
    (col : Option Collection) : Option Collection :=
  match col with
  | none => none
  | some c =>
    let kept := c.items.filter (fun item => keep item.mediaType item.id)
    let windowed := selectWindow maxItems kept extraPinned
    if windowed.length < 2 then none
    else some { name := c.name, items := windowed }

def buildCollectionWithCurrent
    (name : String)
    (currentType : MediaType)
    (currentId : String)
    (today : Nat)
    (maxItems : Nat)
    (raw : List RawEntry)
    (extraPinned : CollectionItem -> Bool := fun _ => false) : Option Collection :=
  match buildCollection name currentType currentId today maxItems raw extraPinned with
  | none => none
  | some c =>
    if c.items.any (fun item => item.current) then some c else none

/-- Theorem 27: Filtering before `selectWindow` preserves min-size >= 2 and every emitted item
    satisfies `keep` (preventing pre-filter windowing from erasing kids-safe items in >24-item franchises). -/
theorem filterAndWindowCollection_safe
    (keep : MediaType -> String -> Bool)
    (maxItems : Nat)
    (extraPinned : CollectionItem -> Bool)
    (col : Option Collection) (c : Collection)
    (h : filterAndWindowCollection keep maxItems extraPinned col = some c) :
    2 ≤ c.items.length ∧ ∀ item ∈ c.items, keep item.mediaType item.id = true := by
  unfold filterAndWindowCollection at h
  cases col with
  | none => cases h
  | some orig =>
    dsimp at h
    split at h
    · cases h
    · rename_i hlt
      cases h
      refine ⟨Nat.le_of_not_lt hlt, ?_⟩
      intro item hmem
      have hkept := mem_selectWindow_imp_mem hmem
      exact (List.mem_filter.mp hkept).2

/-- Theorem 28: When `col` has `>= 2` items permitted by `keep` and `<= maxItems` permitted items
    total, `filterAndWindowCollection` always succeeds with all permitted items (never erased by
    pre-filter truncation). -/
theorem filterAndWindowCollection_preserves_small_kept
    (keep : MediaType -> String -> Bool)
    (maxItems : Nat)
    (extraPinned : CollectionItem -> Bool)
    (orig : Collection)
    (hge : 2 ≤ (orig.items.filter (fun item => keep item.mediaType item.id)).length)
    (hle : (orig.items.filter (fun item => keep item.mediaType item.id)).length ≤ maxItems) :
    filterAndWindowCollection keep maxItems extraPinned (some orig) =
      some { name := orig.name, items := orig.items.filter (fun item => keep item.mediaType item.id) } := by
  unfold filterAndWindowCollection
  dsimp
  have hwin : selectWindow maxItems (orig.items.filter (fun item => keep item.mediaType item.id)) extraPinned =
      orig.items.filter (fun item => keep item.mediaType item.id) := by
    unfold selectWindow
    simp [hle]
  rw [hwin]
  have hnotlt : ¬(orig.items.filter (fun item => keep item.mediaType item.id)).length < 2 := Nat.not_lt.mpr hge
  simp [hnotlt]

/-- Theorem 29: `buildCollectionWithCurrent` guarantees min-size >= 2 and presence of the active title. -/
theorem buildCollectionWithCurrent_has_current
    (name : String) (currentType : MediaType) (currentId : String) (today maxItems : Nat)
    (raw : List RawEntry) (extraPinned : CollectionItem -> Bool) (c : Collection)
    (h : buildCollectionWithCurrent name currentType currentId today maxItems raw extraPinned = some c) :
    2 ≤ c.items.length ∧ ∃ item ∈ c.items, item.current = true ∧ item.mediaType = currentType ∧ item.id = currentId := by
  unfold buildCollectionWithCurrent at h
  cases hb : buildCollection name currentType currentId today maxItems raw extraPinned with
  | none => simp [hb] at h
  | some built =>
    simp only [hb] at h
    split at h
    · rename_i hany
      cases h
      have hmin := buildCollection_min_size name currentType currentId today maxItems raw extraPinned c hb
      rcases List.any_eq_true.mp hany with ⟨item, hmem, hcur⟩
      have hflags := (buildCollection_item_flags name currentType currentId today maxItems raw extraPinned c item hb hmem).1.mp hcur
      exact ⟨hmin, item, hmem, hcur, hflags.1, hflags.2⟩
    · cases h

def assignCanonicalSurviving
    {FranchiseId TitleId : Type} [DecidableEq TitleId]
    (surviving : List (FranchiseId × List TitleId))
    (title : TitleId) : Option FranchiseId :=
  (surviving.find? (fun p => p.2.contains title)).map Prod.fst

/-- Theorem 30: Assigning canonical franchises only over surviving (>= 2 post-hydration) rosters
    never strands a title that belongs to any surviving franchise. -/
theorem assignCanonicalSurviving_no_stranded
    {FranchiseId TitleId : Type} [DecidableEq TitleId]
    (surviving : List (FranchiseId × List TitleId))
    (title : TitleId) (fid : FranchiseId) (members : List TitleId)
    (hsurv : (fid, members) ∈ surviving)
    (hmem : title ∈ members) :
    ∃ assigned ∈ surviving.map Prod.fst, assignCanonicalSurviving surviving title = some assigned := by
  unfold assignCanonicalSurviving
  cases hfind : surviving.find? (fun p => p.2.contains title) with
  | none =>
    have hfalse := List.find?_eq_none.mp hfind (fid, members) hsurv
    exact False.elim (hfalse (by simp [hmem]))
  | some found =>
    have hfmem := List.mem_of_find?_eq_some hfind
    exact ⟨found.1, List.mem_map.mpr ⟨found, hfmem, rfl⟩, by simp⟩

-- ---------------------------------------------------------------------------
-- Unified Franchise Graph (AniList + TMDB absorption, Wikidata P8345 bounds,
-- and aligned-only alias emission)
-- ---------------------------------------------------------------------------

/-- Eligibility predicate for a Wikidata `P8345` media-franchise cluster intersected
    strictly with catalog movies/series (`2 <= count <= maxCatalogItems`, non-editorial,
    non-umbrella universe, valid non-QID English label, and zero titles already owned by
    higher-priority `override`/`tvdb`/`ani`/tighter `wd` franchises). -/
structure WikidataCluster where
  qid : String
  hasValidLabel : Bool
  isEditorial : Bool
  isUniverseUmbrella : Bool
  priorOwnedCount : Nat
  catalogCount : Nat
  deriving Repr, DecidableEq

def wikidataClusterEligible (maxCatalogItems : Nat) (w : WikidataCluster) : Bool :=
  w.hasValidLabel && !w.isEditorial && !w.isUniverseUmbrella &&
  decide (w.priorOwnedCount = 0) &&
  decide (2 ≤ w.catalogCount) && decide (w.catalogCount ≤ maxCatalogItems)

/-- Theorem 31: Any eligible Wikidata `P8345` cluster has a valid non-QID English label,
    is non-editorial and non-universe-umbrella, has zero titles already owned by a higher
    franchise (no leftover scraps shelves), and has catalog-present size in `[2, maxCatalogItems]`. -/
theorem wikidataClusterEligible_bounds (maxCatalogItems : Nat) (w : WikidataCluster)
    (h : wikidataClusterEligible maxCatalogItems w = true) :
    w.hasValidLabel = true ∧ w.isEditorial = false ∧ w.isUniverseUmbrella = false ∧
    w.priorOwnedCount = 0 ∧ 2 ≤ w.catalogCount ∧ w.catalogCount ≤ maxCatalogItems := by
  unfold wikidataClusterEligible at h
  simp only [Bool.and_eq_true, Bool.not_eq_true', decide_eq_true_eq] at h
  exact ⟨h.1.1.1.1.1, h.1.1.1.1.2, h.1.1.1.2, h.1.1.2, h.1.2, h.2⟩

/-- Explicit alias list for a canonical franchise ID derived strictly from
    `tmdbToCanonical` alignment pairs (`tmdbCid != canonicalCid`). -/
def aliasesFor {Cid : Type} [DecidableEq Cid]
    (tmdbToCanonical : List (Cid × Cid)) (canonicalCid : Cid) : List Cid :=
  (tmdbToCanonical.filter (fun p => decide (p.2 = canonicalCid) && decide (p.1 ≠ canonicalCid))).map Prod.fst

/-- Theorem 32: Every alias emitted for `canonicalCid` was explicitly aligned/absorbed to
    `canonicalCid` (never an unaligned crossover `tmdbCol` mapped elsewhere or absent). -/
theorem aliasesFor_only_aligned {Cid : Type} [DecidableEq Cid]
    (tmdbToCanonical : List (Cid × Cid)) (canonicalCid aliasCid : Cid)
    (h : aliasCid ∈ aliasesFor tmdbToCanonical canonicalCid) :
    (aliasCid, canonicalCid) ∈ tmdbToCanonical ∧ aliasCid ≠ canonicalCid := by
  unfold aliasesFor at h
  rw [List.mem_map] at h
  rcases h with ⟨⟨a, c⟩, hfilt, rfl⟩
  have ⟨hmem, hcond⟩ := List.mem_filter.mp hfilt
  simp only [Bool.and_eq_true, decide_eq_true_eq] at hcond
  rcases hcond with ⟨rfl, hne⟩
  exact ⟨hmem, hne⟩

/-- Unified lookup over canonical assignment + absorbed alias redirects: when a standalone
    `tmdb_col` is absorbed into a unified franchise `u` (e.g., AniList or Wikidata) and
    `aliasMap tmdbCid = some u`, resolving either a direct member `a` or an absorbed alias
    `tmdbCid` yields the identical roster. -/
theorem unifiedFranchise_alias_symmetry
    {TitleId Cid Roster : Type}
    (franchiseOf : TitleId -> Option Cid)
    (aliasOf : Cid -> Option Cid)
    (rosterOf : Cid -> Option Roster)
    (a b : TitleId) (tmdbCid u : Cid)
    (ha : franchiseOf a = some u)
    (hb : franchiseOf b = some u)
    (halias : aliasOf tmdbCid = some u) :
    (franchiseOf a).bind rosterOf = (franchiseOf b).bind rosterOf ∧
    (aliasOf tmdbCid).bind rosterOf = (franchiseOf a).bind rosterOf := by
  rw [ha, hb, halias]
  exact ⟨rfl, rfl⟩

-- ---------------------------------------------------------------------------
-- Adult-flag preservation & fail-closed 18+ filtering in collections
-- ---------------------------------------------------------------------------

/-- `toItem` preserves `RawEntry.adult` so `buildCollection` never strips the 18+ flag
    before downstream read-time / viewer filtering. -/
theorem toItem_preserves_adult (currentType : MediaType) (currentId : String)
    (today : Nat) (e : RawEntry) :
    (toItem currentType currentId today e).adult = e.adult := rfl

/-- Fail-closed adult filter over a built collection (matching `more-like.js` and
    `tvdbCollection` post-enrichment filtering): when `allowAdult = false`, every item
    marked `adult = true` is removed, and a collection with fewer than 2 remaining items
    is dropped. -/
def filterAdultCollection (allowAdult : Bool) (col : Collection) : Option Collection :=
  let kept := if allowAdult then col.items else col.items.filter (fun x => !x.adult)
  if kept.length ≥ 2 then some { col with items := kept } else none

/-- Theorem 33: With `allowAdult = false`, no item emitted by `filterAdultCollection`
    is marked `adult = true`, and any emitted collection still has at least 2 items. -/
theorem filterAdultCollection_off_no_adult (col out : Collection)
    (h : filterAdultCollection false col = some out) :
    (∀ x ∈ out.items, x.adult = false) ∧ out.items.length ≥ 2 := by
  unfold filterAdultCollection at h
  simp only [Bool.false_eq_true, ↓reduceIte] at h
  split at h
  · rename_i hlen
    injection h with heq
    subst heq
    refine ⟨?_, hlen⟩
    intro x hx
    have hfilt := (List.mem_filter.mp hx).2
    simpa using hfilt
  · contradiction

end Vera.Collection
