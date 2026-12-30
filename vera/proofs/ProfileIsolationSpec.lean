/-
  Vera Profile Isolation Specification (Lean 4), REV 194.
  Mirrors three seams in `vera/sync/cloud-sync.js` and `vera/profiles/stremio.js`:

  1. Guest → account (`cloudSync.reconcileAccount`, `noteGuest`): what a device made while signed out with no
     account marker of its own (a guest, `vera.guestData`) never becomes the account's that signs in next. The
     guest's data is kept until an account really signs in (a cancelled or failed sign-in changes nothing), a
     signed-in device that never had a marker (an upgrade from before markers) still adopts its own data, and a
     restart under the same account keeps everything. Choosing to go on without an account (`enterGuest`) while an
     account's marker is still here is a sign-out only when Stremio's page confirms no one is signed in.
  2. Stale profile reads (`veraStremio.read`): a ctx read is applied only when the account epoch did not move while it
     was read, no newer read was applied first, and the ctx's account is the signed-in one.
  3. Profile matching (`veraStremio.reconcile`): exact Stremio ids first, for every profile; then names, over the
     viewer list and the viewers set aside (`veraOutside`); then a bare viewer minted for a profile gives way to a
     saved viewer of the same name; then the main profile falls back to the viewer "main". No viewer is taken twice.
     (Name normalisation, trim + lower case, is the JS boundary: modelled here as plain equality.)

  And the watch diary (`vera/stats/sync.js`, `store.js`, `import.js`, `vera/sync/worker/diary.js`):

  4. Per viewer: a line answers only for the viewer it was made for, or the one that viewer was merged into.
  5. Merged viewers: `rekeyViewer` can be repeated, moves lines so that every device pulls them, and a late upload under
     the old id ends where an early one would have. Every line keeps the id it was made under, so it can be sent again,
     to a new server too; Delete all covers the ids it is sent with and no others.
  6. Deleted viewers: hidden first and brought back whole if the deletion is overruled; gone after 30 days hidden on that
     server, never through an alias; lines for a gone viewer are refused. A device that was away from the hide to the
     restore drops exactly the lines that went (`emptiedSeq`).
  7. Viewer records and aliases reach every device; a hide for a viewer still in the list ends in a restore.
  8. Import: only this viewer's titles, from this account's (or this Stremio profile's) library copy.
  9. Account switch: one database per account; what was queued or being written is dropped.
-/

namespace Vera.ProfileIsolation

-- ---------------------------------------------------------------------------
-- 1. Guest → account
-- ---------------------------------------------------------------------------

/-- Whose the device's local store is. -/
inductive Owner where
  | empty
  | guest
  | legacy               -- a signed-in device's data from before account markers
  | account (id : String)
  deriving DecidableEq, Repr

structure Dev where
  marker : Option String   -- `dxbi.syncAccount`
  guestMark : Bool         -- `vera.guestData`
  data : Owner
  deriving DecidableEq, Repr

inductive Act where
  | keep      -- same account
  | migrate   -- a Stremio profile's own id was saved: the account's id replaces it
  | adopt     -- no marker, no guest mark: a signed-in device's first marker
  | isolate   -- another account, or a guest's data: switchAccount
  deriving DecidableEq, Repr

def decideAct (marker : Option String) (guestMark : Bool) (id self : String) : Act :=
  match marker with
  | none => if guestMark then .isolate else .adopt
  | some p => if p == id then .keep else if p == self then .migrate else .isolate

def signIn (d : Dev) (id self : String) : Dev :=
  match decideAct d.marker d.guestMark id self with
  | .keep => d
  | .migrate => { d with marker := some id }
  | .adopt => { d with marker := some id }
  | .isolate => { marker := some id, guestMark := false, data := .empty }

/-- start / watch / reconcile seeing no account: the device is a guest's while it has no marker. -/
def noteGuest (d : Dev) : Dev :=
  match d.marker with
  | none => { d with guestMark := true }
  | some _ => d

/-- A change made signed out (after noteGuest, which every signed-out start or look runs first). -/
def editSignedOut (d : Dev) : Dev :=
  match d.marker with
  | none => { d with guestMark := true, data := .guest }
  | some _ => d

/-- A clean sign-out: everything forgotten, marker removed, and what comes next is a guest's. -/
def signOut (_ : Dev) : Dev := noteGuest { marker := none, guestMark := false, data := .empty }

/-- The person chose to go on without an account (`cloudSync.enterGuest`). With an account's marker still here, it
    counts as a sign-out only when Stremio's page confirms no one is signed in (`confirmed`): a cold start that just
    doesn't see the account yet is never one. -/
def enterGuest (d : Dev) (confirmed : Bool) : Dev :=
  match d.marker with
  | none => noteGuest d
  | some _ => if confirmed then signOut d else d

/-- Guest data is only ever held with no marker and the guest mark set. -/
def Inv (d : Dev) : Prop := d.data = .guest → d.marker = none ∧ d.guestMark = true

theorem inv_editSignedOut (d : Dev) (h : Inv d) : Inv (editSignedOut d) := by
  unfold editSignedOut Inv at *
  cases hm : d.marker with
  | none => simp
  | some _ => simpa [hm] using h

theorem inv_noteGuest (d : Dev) (h : Inv d) : Inv (noteGuest d) := by
  unfold noteGuest Inv at *
  cases hm : d.marker with
  | none => intro hd; simp_all
  | some _ => simpa [hm] using h

theorem inv_signOut (d : Dev) : Inv (signOut d) := by
  simp [signOut, noteGuest, Inv]

theorem signIn_never_keeps_guest (d : Dev) (id self : String) (h : Inv d) :
    (signIn d id self).data ≠ .guest := by
  intro hg
  unfold signIn decideAct at hg
  cases hm : d.marker with
  | none =>
    cases hgm : d.guestMark with
    | true => simp [hm, hgm] at hg
    | false =>
      simp [hm, hgm] at hg
      have := (h hg).2
      simp [hgm] at this
  | some p =>
    simp only [hm] at hg
    by_cases h1 : (p == id) = true
    · simp [h1] at hg; exact absurd (h hg).1 (by simp [hm])
    · by_cases h2 : (p == self) = true
      · simp [h1, h2] at hg; exact absurd (h hg).1 (by simp [hm])
      · simp [h1, h2] at hg

theorem inv_signIn (d : Dev) (id self : String) (h : Inv d) : Inv (signIn d id self) := by
  intro hg
  exact absurd hg (signIn_never_keeps_guest d id self h)

theorem inv_enterGuest (d : Dev) (c : Bool) (h : Inv d) : Inv (enterGuest d c) := by
  unfold enterGuest
  cases hm : d.marker with
  | none => simpa [hm] using inv_noteGuest d h
  | some _ => cases c <;> simp [h, inv_signOut]

/-- A cold start with no account yet, unconfirmed: the account's data and marker stay. -/
theorem unconfirmed_guest_entry_keeps (a : String) (g : Bool) (data : Owner) :
    enterGuest { marker := some a, guestMark := g, data := data } false =
      { marker := some a, guestMark := g, data := data } := rfl

/-- Confirmed guest entry over account A's marker, a guest's change, then A signs in again: the guest's change is
    forgotten, never sent as A's. -/
theorem guest_entry_edit_then_same_account_isolates (a : String) (g : Bool) (data : Owner) (self : String) :
    signIn (editSignedOut (enterGuest { marker := some a, guestMark := g, data := data } true)) a self =
      { marker := some a, guestMark := false, data := .empty } := by
  simp [enterGuest, signOut, noteGuest, editSignedOut, signIn, decideAct]

/-- A guest that signs in: their data is set aside, never adopted. -/
theorem guest_sign_in_isolates (data : Owner) (id self : String) :
    signIn { marker := none, guestMark := true, data := data } id self =
      { marker := some id, guestMark := false, data := .empty } := by
  simp [signIn, decideAct]

/-- A cancelled or failed sign-in never reaches signIn: looking again while signed out keeps the guest's data. -/
theorem guest_kept_while_signed_out (d : Dev) : (noteGuest d).data = d.data := by
  unfold noteGuest; cases d.marker <;> rfl

/-- An upgrade from a Vera without the guest mark: the first signed-out start marks the guest's data. -/
theorem upgrade_guest_gets_marked :
    noteGuest { marker := none, guestMark := false, data := .guest } =
      { marker := none, guestMark := true, data := .guest } := rfl

/-- A signed-in device's first marker (no guest mark): its own data is the account's, as before. -/
theorem legit_first_sign_in_adopts (data : Owner) (id self : String) :
    signIn { marker := none, guestMark := false, data := data } id self =
      { marker := some id, guestMark := false, data := data } := by
  simp [signIn, decideAct]

/-- A restart (or any look) under the same account changes nothing. -/
theorem restart_same_account_keeps (g : Bool) (data : Owner) (id self : String) :
    signIn { marker := some id, guestMark := g, data := data } id self =
      { marker := some id, guestMark := g, data := data } := by
  simp [signIn, decideAct]

/-- Signed in already: a signed-out look (noteGuest) never marks the account's data as a guest's. -/
theorem marked_account_never_guest (a : String) (g : Bool) (data : Owner) :
    noteGuest { marker := some a, guestMark := g, data := data } = { marker := some a, guestMark := g, data := data } := rfl

theorem other_account_isolates (p id self : String) (g : Bool) (data : Owner) (h1 : p ≠ id) (h2 : p ≠ self) :
    (signIn { marker := some p, guestMark := g, data := data } id self).data = .empty := by
  have e1 : (p == id) = false := beq_false_of_ne h1
  have e2 : (p == self) = false := beq_false_of_ne h2
  simp [signIn, decideAct, e1, e2]

-- ---------------------------------------------------------------------------
-- 2. Stale profile reads
-- ---------------------------------------------------------------------------

structure ReadStart where
  seq : Nat
  epoch : Nat
  deriving DecidableEq, Repr

def acceptRead (r : ReadStart) (epochNow applied : Nat) (ctxAcct storeAcct : Option String) : Bool :=
  r.epoch == epochNow && applied < r.seq && ctxAcct == storeAcct

theorem reject_after_account_switch (r : ReadStart) (e applied : Nat) (c s : Option String) (h : r.epoch ≠ e) :
    acceptRead r e applied c s = false := by
  simp [acceptRead, h]

theorem reject_obsolete (r : ReadStart) (e applied : Nat) (c s : Option String) (h : r.seq ≤ applied) :
    acceptRead r e applied c s = false := by
  have : ¬ applied < r.seq := Nat.not_lt.mpr h
  simp [acceptRead, this]

theorem reject_other_account (r : ReadStart) (e applied : Nat) (c s : Option String) (h : c ≠ s) :
    acceptRead r e applied c s = false := by
  simp [acceptRead, h]

/-- What is applied moves only forward: an older read can never land after a newer one. -/
theorem accepted_moves_forward (r : ReadStart) (e applied : Nat) (c s : Option String)
    (h : acceptRead r e applied c s = true) : applied < r.seq := by
  simp [acceptRead] at h
  exact h.1.2

-- ---------------------------------------------------------------------------
-- 3. Profile matching
-- ---------------------------------------------------------------------------

structure Viewer where
  id : String
  name : String
  sid : Option String   -- stremioId
  bare : Bool           -- minted for its profile with nothing of Vera's set on it (id = stremioId)
  deriving DecidableEq, Repr

structure Profile where
  id : String
  name : String
  master : Bool
  deriving DecidableEq, Repr

def free (used : List String) (v : Viewer) : Bool := v.sid.isNone && !(used.contains v.id)

/-- One pass over the profiles: `choose` may (re)assign a viewer not taken yet. -/
def runPass (choose : List String → Profile → Option Viewer → Option Viewer) :
    List Profile → List (Option Viewer) → List String → List (Option Viewer) × List String
  | p :: ps, m :: ms, used =>
    match choose used p m with
    | some v =>
      if used.contains v.id then
        let r := runPass choose ps ms used
        (m :: r.1, r.2)
      else
        let r := runPass choose ps ms (v.id :: used)
        (some v :: r.1, r.2)
    | none =>
      let r := runPass choose ps ms used
      (m :: r.1, r.2)
  | _, _, used => ([], used)

def exact (pool : List Viewer) (used : List String) (p : Profile) (m : Option Viewer) : Option Viewer :=
  if m.isSome then none else pool.find? (fun v => v.sid == some p.id && !(used.contains v.id))

def byName (pool : List Viewer) (used : List String) (p : Profile) (m : Option Viewer) : Option Viewer :=
  if m.isSome then none else pool.find? (fun v => free used v && v.name == p.name)

def adopt (pool : List Viewer) (used : List String) (p : Profile) (m : Option Viewer) : Option Viewer :=
  match m with
  | some y => if y.id == p.id && y.bare then pool.find? (fun v => free used v && v.name == p.name) else none
  | none => none

def masterMain (pool : List Viewer) (used : List String) (p : Profile) (m : Option Viewer) : Option Viewer :=
  if m.isSome || !p.master then none else pool.find? (fun v => free used v && v.id == "main")

def matchAll (pool : List Viewer) (ps : List Profile) : List (Option String) :=
  let r1 := runPass (exact pool) ps (ps.map fun _ => none) []
  let r2 := runPass (byName pool) ps r1.1 r1.2
  let r3 := runPass (adopt pool) ps r2.1 r2.2
  let r4 := runPass (masterMain pool) ps r3.1 r3.2
  r4.1.map (Option.map Viewer.id)

/-- A pass only adds ids it has not taken yet: the taken ids stay distinct. -/
theorem runPass_nodup (choose : List String → Profile → Option Viewer → Option Viewer) :
    ∀ (ps : List Profile) (ms : List (Option Viewer)) (used : List String),
      used.Nodup → (runPass choose ps ms used).2.Nodup := by
  intro ps
  induction ps with
  | nil => intro ms used h; cases ms <;> simpa [runPass] using h
  | cons p ps ih =>
    intro ms used h
    cases ms with
    | nil => simpa [runPass] using h
    | cons m ms =>
      simp only [runPass]
      cases hc : choose used p m with
      | none => exact ih ms used h
      | some v =>
        by_cases hu : used.contains v.id = true
        · simp only [hu, ite_true]; exact ih ms used h
        · simp only [hu]
          apply ih
          have : v.id ∉ used := by simpa using hu
          exact List.nodup_cons.mpr ⟨this, h⟩

/-- Taken ids are never given back. -/
theorem runPass_keeps_used (choose : List String → Profile → Option Viewer → Option Viewer) :
    ∀ (ps : List Profile) (ms : List (Option Viewer)) (used : List String) (x : String),
      x ∈ used → x ∈ (runPass choose ps ms used).2 := by
  intro ps
  induction ps with
  | nil => intro ms used x h; cases ms <;> simpa [runPass] using h
  | cons p ps ih =>
    intro ms used x h
    cases ms with
    | nil => simpa [runPass] using h
    | cons m ms =>
      simp only [runPass]
      cases hc : choose used p m with
      | none => exact ih ms used x h
      | some v =>
        by_cases hu : used.contains v.id = true
        · simp only [hu, ite_true]; exact ih ms used x h
        · simp only [hu]; exact ih ms (v.id :: used) x (List.mem_cons_of_mem _ h)

-- Regression cases (the reproduced bugs)

def owner : Profile := { id := "o", name := "Owner", master := true }
def sam : Profile := { id := "s", name := "Sam", master := false }
def mainSam : Viewer := { id := "main", name := "Sam", sid := none, bare := false }
def ownerV : Viewer := { id := "o", name := "Owner", sid := some "o", bare := false }
def savedSam : Viewer := { id := "vsam", name := "Sam", sid := none, bare := false }
def mintedSam : Viewer := { id := "s", name := "Sam", sid := some "s", bare := true }
def usedSam : Viewer := { id := "s", name := "Sam", sid := some "s", bare := false }

/-- Local "main" named Sam: Sam keeps it whichever order Stremio lists the profiles in; Owner gets a new viewer. -/
theorem main_named_sam_owner_first : matchAll [mainSam] [owner, sam] = [none, some "main"] := by decide
theorem main_named_sam_sam_first : matchAll [mainSam] [sam, owner] = [some "main", none] := by decide

/-- Sam set aside (veraOutside) while only Owner was a profile: Stremio adding Sam brings the saved Sam back. -/
theorem set_aside_sam_comes_back : matchAll [ownerV, savedSam] [owner, sam] = [some "o", some "vsam"] := by decide

/-- Another device minted a bare Sam before the saved one arrived by sync: the saved one is taken. -/
theorem bare_minted_gives_way : matchAll [ownerV, mintedSam, savedSam] [owner, sam] = [some "o", some "vsam"] := by decide

/-- A Sam already in use (anything of Vera's set on it) keeps its own id. -/
theorem used_id_not_hijacked : matchAll [ownerV, usedSam, savedSam] [owner, sam] = [some "o", some "s"] := by decide

/-- Two Stremio profiles named Sam: one saved Sam, one new viewer, never the same viewer twice. -/
theorem two_sams_distinct :
    matchAll [ownerV, savedSam] [owner, { id := "s1", name := "Sam", master := false }, { id := "s2", name := "Sam", master := false }] =
      [some "o", some "vsam", none] := by decide

-- ---------------------------------------------------------------------------
-- 4. The watch diary on the server: one viewer's lines never answer for another
-- ---------------------------------------------------------------------------

/-- The diary's record of a viewer (`info` in `diary_heads`). Whether lines show is read from it, never from a mark on each line. -/
inductive VState
  | shown
  | hidden (since : Nat)
  | gone
  deriving DecidableEq, Repr

/-- One accepted write. The stored line of `[viewer, key]` is the join of its writes (WatchDiarySpec, 2), so writes that
    meet under one key after a merge are one line. `key` holds no viewer. `start` is in server time. `made` is the id the
    line was made under (`madeUnder`): a merge changes `viewer`, never `made`. -/
structure Row where
  viewer : Nat
  made : Nat
  key : Nat
  start : Nat
  edit : Nat
  seq : Nat
  deriving DecidableEq, Repr

structure Server where
  alias_ : Nat → Nat        -- the alias: the kept viewer, or the viewer itself
  state : Nat → VState      -- its record
  stateSeq : Nat → Nat      -- the change cursor of a viewer's record and alias
  cut : Nat → Nat           -- `deletedAt`, by the id the lines were made under (0: never)
  imported : Nat → Bool     -- the import marker
  rows : List Row
  seq : Nat

def empty : Server :=
  { alias_ := id, state := fun _ => .shown, stateSeq := fun _ => 0, cut := fun _ => 0,
    imported := fun _ => false, rows := [], seq := 0 }

/-- The Worker's check of one uploaded line, sent under the viewer it was made for: the viewer isn't deleted and the
    line started after that viewer's own Delete all. -/
def accepts (s : Server) (v start : Nat) : Bool :=
  decide (s.state (s.alias_ v) ≠ .gone) && decide (s.cut v < start)

def upload (s : Server) (v key start edit : Nat) : Server :=
  if accepts s v start then
    { s with rows := { viewer := s.alias_ v, made := v, key, start, edit, seq := s.seq + 1 } :: s.rows, seq := s.seq + 1 }
  else s

/-- `rekeyViewer(from, to)`. Does nothing when `from` was merged before, or when `to` already lives under `from` (two
    devices merged the pair in opposite directions). The kept viewer is in use, so a record hiding it is undone. The
    moved lines get a new `seq`, one for all of them, as everything that one save changes (DiaryStoreSpec). The import counts as done only when it was done for both. -/
def rekey (s : Server) (f t : Nat) : Server :=
  if s.alias_ f ≠ f ∨ s.alias_ t = f then s
  else
    { alias_ := fun v => if s.alias_ v = f then s.alias_ t else s.alias_ v
      state := fun v => if v = s.alias_ t then .shown else s.state v
      stateSeq := fun v => if s.alias_ v = f ∨ v = s.alias_ t then s.seq + 1 else s.stateSeq v
      cut := s.cut
      imported := fun v => if v = s.alias_ t then s.imported f && s.imported (s.alias_ t) else s.imported v
      rows := s.rows.map fun r => if r.viewer = f then { r with viewer := s.alias_ t, seq := s.seq + 1 } else r
      seq := s.seq + 1 }

/-- `hideViewer(id)`: only a viewer that is shown and was not merged into another. -/
def hideViewer (s : Server) (v now : Nat) : Server :=
  if s.alias_ v = v ∧ s.state v = .shown then
    { s with state := fun w => if w = v then .hidden now else s.state w
             stateSeq := fun w => if w = v then s.seq + 1 else s.stateSeq w
             seq := s.seq + 1 }
  else s

/-- `restoreViewer(id)`: the id is back in the list, after a hard delete too (it starts empty then). -/
def restoreViewer (s : Server) (v : Nat) : Server :=
  if s.state (s.alias_ v) = .shown then s
  else
    { s with state := fun w => if w = s.alias_ v then .shown else s.state w
             stateSeq := fun w => if w = s.alias_ v then s.seq + 1 else s.stateSeq w
             seq := s.seq + 1 }

/-- Delete all, for the ids it is sent with: the viewer's own and those the device knew as merged into it when it was
    pressed, so a late upload under an old id is covered too. The server adds no id by itself. -/
def deleteAll (s : Server) (vs : List Nat) (t : Nat) : Server :=
  { s with cut := fun w => if w ∈ vs then max (s.cut w) t else s.cut w
           rows := s.rows.filter fun r => !(decide (r.made ∈ vs) && decide (r.start ≤ t)) }

/-- 30 days, in milliseconds. -/
def keepHidden : Nat := 30 * 24 * 60 * 60 * 1000

/-- The Worker's daily prune takes this viewer's lines for good. -/
def due (s : Server) (now v : Nat) : Bool :=
  match s.state v with
  | .hidden since => decide (s.alias_ v = v) && decide (since + keepHidden ≤ now)
  | _ => false

def prune (s : Server) (now : Nat) : Server :=
  { s with state := fun v => if due s now v then .gone else s.state v
           stateSeq := fun v => if due s now v then s.seq + 1 else s.stateSeq v
           rows := s.rows.filter fun r => !due s now r.viewer
           seq := s.seq + 1 }

/-- What the diary of viewer `v` is made from. -/
def linesOf (s : Server) (v : Nat) : List Row :=
  if s.state (s.alias_ v) = .shown then s.rows.filter fun r => r.viewer == s.alias_ v else []

inductive Op
  | upload (v key start edit : Nat)
  | rekey (f t : Nat)
  | hide (v now : Nat)
  | restore (v : Nat)
  | deleteAll (vs : List Nat) (t : Nat)
  | prune (now : Nat)

def step (s : Server) : Op → Server
  | .upload v k st e => upload s v k st e
  | .rekey f t => rekey s f t
  | .hide v now => hideViewer s v now
  | .restore v => restoreViewer s v
  | .deleteAll vs t => deleteAll s vs t
  | .prune now => prune s now

/-- Aliases point straight at the kept viewer, no line is left under a merged id, and `seq` is the newest cursor. -/
structure Settled (s : Server) : Prop where
  flat : ∀ v, s.alias_ (s.alias_ v) = s.alias_ v
  placed : ∀ r ∈ s.rows, s.alias_ r.viewer = r.viewer
  rowSeq : ∀ r ∈ s.rows, r.seq ≤ s.seq
  recSeq : ∀ v, s.stateSeq v ≤ s.seq

theorem empty_settled : Settled empty :=
  ⟨fun _ => rfl, by simp [empty], by simp [empty], fun _ => Nat.le_refl _⟩

theorem upload_settled (s : Server) (h : Settled s) (v k st e : Nat) : Settled (upload s v k st e) := by
  unfold upload
  split
  · refine ⟨h.flat, ?_, ?_, fun w => Nat.le_succ_of_le (h.recSeq w)⟩
    · intro r hr
      rcases List.mem_cons.mp hr with rfl | hr
      · exact h.flat v
      · exact h.placed r hr
    · intro r hr
      rcases List.mem_cons.mp hr with rfl | hr
      · exact Nat.le_refl _
      · exact Nat.le_succ_of_le (h.rowSeq r hr)
  · exact h

theorem rekey_settled (s : Server) (h : Settled s) (f t : Nat) : Settled (rekey s f t) := by
  unfold rekey
  split
  · exact h
  · rename_i hc
    have hf : s.alias_ f = f := Classical.byContradiction fun x => hc (Or.inl x)
    have ht : s.alias_ t ≠ f := fun x => hc (Or.inr x)
    refine ⟨?_, ?_, ?_, ?_⟩
    · intro v
      show (if s.alias_ (if s.alias_ v = f then s.alias_ t else s.alias_ v) = f then s.alias_ t
        else s.alias_ (if s.alias_ v = f then s.alias_ t else s.alias_ v)) = (if s.alias_ v = f then s.alias_ t else s.alias_ v)
      by_cases hv : s.alias_ v = f
      · simp only [hv, ite_true, h.flat t, ht, ite_false]
      · simp only [hv, ite_false, h.flat v]
    · intro r hr
      obtain ⟨q, hq, rfl⟩ := List.mem_map.mp hr
      show (if s.alias_ _ = f then s.alias_ t else s.alias_ _) = _
      by_cases hv : q.viewer = f
      · simp only [hv, ite_true, h.flat t, ht, ite_false]
      · have := h.placed q hq
        simp only [hv, ite_false, this]
    · intro r hr
      obtain ⟨q, hq, rfl⟩ := List.mem_map.mp hr
      by_cases hv : q.viewer = f
      · simp only [hv, ite_true]; exact Nat.le_refl _
      · simp only [hv, ite_false]; exact Nat.le_succ_of_le (h.rowSeq q hq)
    · intro v
      show (if s.alias_ v = f ∨ v = s.alias_ t then s.seq + 1 else s.stateSeq v) ≤ s.seq + 1
      split
      · exact Nat.le_refl _
      · exact Nat.le_succ_of_le (h.recSeq v)

theorem hide_settled (s : Server) (h : Settled s) (v now : Nat) : Settled (hideViewer s v now) := by
  unfold hideViewer
  split
  · refine ⟨h.flat, h.placed, fun r hr => Nat.le_succ_of_le (h.rowSeq r hr), fun w => ?_⟩
    show (if w = v then s.seq + 1 else s.stateSeq w) ≤ s.seq + 1
    split
    · exact Nat.le_refl _
    · exact Nat.le_succ_of_le (h.recSeq w)
  · exact h

theorem restore_settled (s : Server) (h : Settled s) (v : Nat) : Settled (restoreViewer s v) := by
  unfold restoreViewer
  split
  · exact h
  · refine ⟨h.flat, h.placed, fun r hr => Nat.le_succ_of_le (h.rowSeq r hr), fun w => ?_⟩
    show (if w = s.alias_ v then s.seq + 1 else s.stateSeq w) ≤ s.seq + 1
    split
    · exact Nat.le_refl _
    · exact Nat.le_succ_of_le (h.recSeq w)

theorem deleteAll_settled (s : Server) (h : Settled s) (vs : List Nat) (t : Nat) : Settled (deleteAll s vs t) :=
  ⟨h.flat, fun r hr => h.placed r (List.mem_filter.mp hr).1, fun r hr => h.rowSeq r (List.mem_filter.mp hr).1, h.recSeq⟩

theorem prune_settled (s : Server) (h : Settled s) (now : Nat) : Settled (prune s now) := by
  refine ⟨h.flat, fun r hr => h.placed r (List.mem_filter.mp hr).1,
    fun r hr => Nat.le_succ_of_le (h.rowSeq r (List.mem_filter.mp hr).1), fun w => ?_⟩
  show (if due s now w = true then s.seq + 1 else s.stateSeq w) ≤ s.seq + 1
  split
  · exact Nat.le_refl _
  · exact Nat.le_succ_of_le (h.recSeq w)

/-- Whatever the calls and their order, no line is stranded under a merged id. -/
theorem no_line_stranded (ops : List Op) : Settled (ops.foldl step empty) := by
  suffices ∀ s, Settled s → Settled (ops.foldl step s) from this _ empty_settled
  induction ops with
  | nil => exact fun _ h => h
  | cons o os ih =>
    intro s h
    apply ih
    cases o with
    | upload v k st e => exact upload_settled s h v k st e
    | rekey f t => exact rekey_settled s h f t
    | hide v now => exact hide_settled s h v now
    | restore v => exact restore_settled s h v
    | deleteAll vs t => exact deleteAll_settled s h vs t
    | prune now => exact prune_settled s h now

/-- Every line is under the viewer the id it was made under is kept as, and is newer than that id's own Delete all. -/
def Filed (s : Server) : Prop := ∀ r ∈ s.rows, s.alias_ r.made = r.viewer ∧ s.cut r.made < r.start

theorem step_filed (s : Server) (h : Filed s) (o : Op) : Filed (step s o) := by
  cases o with
  | upload v k st e =>
    unfold step upload
    dsimp only
    split
    · rename_i ha
      intro r hr
      rcases List.mem_cons.mp hr with rfl | hr
      · simp only [accepts, Bool.and_eq_true, decide_eq_true_eq] at ha
        exact ⟨rfl, ha.2⟩
      · exact h r hr
    · exact h
  | rekey f t =>
    unfold step rekey
    dsimp only
    split
    · exact h
    · intro r hr
      obtain ⟨q, hq, rfl⟩ := List.mem_map.mp hr
      obtain ⟨h1, h2⟩ := h q hq
      by_cases hv : q.viewer = f
      · simp only [hv, ite_true, h1]; exact ⟨trivial, h2⟩
      · simp only [hv, ite_false, h1]; exact ⟨trivial, h2⟩
  | hide v now => unfold step hideViewer; dsimp only; split <;> exact h
  | restore v => unfold step restoreViewer; dsimp only; split <;> exact h
  | deleteAll vs t =>
    intro r hr
    obtain ⟨hr, hk⟩ := List.mem_filter.mp hr
    obtain ⟨h1, h2⟩ := h r hr
    refine ⟨h1, ?_⟩
    show (if r.made ∈ vs then max (s.cut r.made) t else s.cut r.made) < r.start
    by_cases hm : r.made ∈ vs
    · simp [hm] at hk
      simp only [hm, ite_true]; omega
    · simpa only [hm, ite_false] using h2
  | prune now => exact fun r hr => h r (List.mem_filter.mp hr).1

theorem always_filed (ops : List Op) : Filed (ops.foldl step empty) := by
  suffices ∀ s, Filed s → Filed (ops.foldl step s) from this _ (by simp [Filed, empty])
  induction ops with
  | nil => exact fun _ h => h
  | cons o os ih => exact fun s h => ih _ (step_filed s h o)

/-- An upload for `v` changes no diary but that of the viewer `v` is kept as. -/
theorem upload_stays_in_its_diary (s : Server) (v k st e u : Nat) (h : s.alias_ u ≠ s.alias_ v) :
    linesOf (upload s v k st e) u = linesOf s u := by
  unfold upload
  split
  · simp [linesOf, Ne.symm h]
  · rfl

/-- Two viewers never merged share no line. -/
theorem diaries_apart (s : Server) (u v : Nat) (h : s.alias_ u ≠ s.alias_ v) (r : Row)
    (hu : r ∈ linesOf s u) : r ∉ linesOf s v := by
  intro hv
  unfold linesOf at hu hv
  split at hu
  · split at hv
    · have h1 := (List.mem_filter.mp hu).2
      have h2 := (List.mem_filter.mp hv).2
      simp only [beq_iff_eq] at h1 h2
      exact h (h1.symm.trans h2)
    · simp at hv
  · simp at hu

/-- Delete all for one viewer leaves everyone else's diary as it was. -/
theorem delete_all_is_per_viewer (s : Server) (hs : Filed s) (vs : List Nat) (v t u : Nat)
    (hv : ∀ w ∈ vs, s.alias_ w = s.alias_ v) (h : s.alias_ u ≠ s.alias_ v) :
    linesOf (deleteAll s vs t) u = linesOf s u := by
  simp only [linesOf, deleteAll, List.filter_filter]
  split
  · apply List.filter_congr
    intro r hr
    by_cases hr' : r.viewer = s.alias_ u
    · have : r.made ∉ vs := fun hm => h (by rw [← hr', ← (hs r hr).1, hv _ hm])
      simp [this]
    · simp [hr']
  · rfl

/-- Sent with every id merged into the viewer, it leaves only what started after it. -/
theorem delete_all_empties (s : Server) (hs : Filed s) (vs : List Nat) (v t : Nat)
    (hv : ∀ w, s.alias_ w = s.alias_ v → w ∈ vs) (r : Row) (hr : r ∈ linesOf (deleteAll s vs t) v) : t < r.start := by
  unfold linesOf at hr
  split at hr
  · obtain ⟨h1, h2⟩ := List.mem_filter.mp hr
    obtain ⟨h1, h3⟩ := List.mem_filter.mp h1
    have : r.made ∈ vs := hv _ ((hs r h1).1.trans (by simpa [deleteAll] using h2))
    simpa [this] using h3
  · simp at hr

-- ---------------------------------------------------------------------------
-- 5. Merged viewers (`rekeyViewer`)
-- ---------------------------------------------------------------------------

/-- Where every id ends up after a merge that isn't a repeat. -/
theorem rekey_alias (s : Server) (f t v : Nat) (hf : s.alias_ f = f) (ht : s.alias_ t ≠ f) :
    (rekey s f t).alias_ v = if s.alias_ v = f then s.alias_ t else s.alias_ v := by
  have hc : ¬(s.alias_ f ≠ f ∨ s.alias_ t = f) := by simp [hf, ht]
  simp only [rekey, hc, ite_false]

/-- A second call, from another device or a retry after the app was killed, changes nothing. -/
theorem rekey_twice (s : Server) (f t : Nat) : rekey (rekey s f t) f t = rekey s f t := by
  by_cases hc : s.alias_ f ≠ f ∨ s.alias_ t = f
  · have : rekey s f t = s := by simp only [rekey, hc, ite_true]
    rw [this, this]
  · have hf : s.alias_ f = f := Classical.byContradiction fun x => hc (Or.inl x)
    have ht : s.alias_ t ≠ f := fun x => hc (Or.inr x)
    have ha : (rekey s f t).alias_ f = s.alias_ t := by rw [rekey_alias s f t f hf ht]; simp only [hf, ite_true]
    generalize rekey s f t = s' at ha
    have hc' : s'.alias_ f ≠ f ∨ s'.alias_ t = f := Or.inl (by rw [ha]; exact ht)
    simp only [rekey, hc', ite_true]

/-- After a merge both ids are one viewer. -/
theorem merged_is_one (s : Server) (f t : Nat) (hf : s.alias_ f = f) :
    (rekey s f t).alias_ f = (rekey s f t).alias_ t := by
  by_cases ht : s.alias_ t = f
  · have : rekey s f t = s := by simp only [rekey, ht, or_true, ite_true]
    rw [this, hf, ht]
  · rw [rekey_alias s f t f hf ht, rekey_alias s f t t hf ht]
    simp only [hf, ht, ite_true, ite_false]

/-- Two devices merge the same pair in opposite directions: the first call decides and nothing goes round in circles. -/
theorem opposite_merges_settle (s : Server) (f t : Nat) (hf : s.alias_ f = f) (ht : s.alias_ t = t) (hne : f ≠ t) :
    rekey (rekey s f t) t f = rekey s f t := by
  have ha : (rekey s f t).alias_ f = t := by
    rw [rekey_alias s f t f hf (by rw [ht]; exact Ne.symm hne)]; simp only [hf, ht, ite_true]
  generalize rekey s f t = s' at ha
  have hc : s'.alias_ t ≠ t ∨ s'.alias_ f = t := Or.inr ha
  simp only [rekey, hc, ite_true]

/-- A viewer who isn't part of a merge keeps id, lines and state. -/
theorem merge_spares_others (s : Server) (f t u : Nat) (h1 : s.alias_ u ≠ f) (h2 : s.alias_ u ≠ s.alias_ t) :
    linesOf (rekey s f t) u = linesOf s u := by
  unfold rekey
  split
  · rfl
  · simp only [linesOf, h1, h2, ite_false]
    split
    · induction s.rows with
      | nil => rfl
      | cons r rs ih =>
        simp only [List.map_cons, List.filter_cons, ih]
        by_cases hr : r.viewer = f
        · have a1 : (s.alias_ t == s.alias_ u) = false := by simpa using Ne.symm h2
          have a2 : (r.viewer == s.alias_ u) = false := by rw [hr]; simpa using Ne.symm h1
          simp only [hr, ite_true, a1]
          simp [Ne.symm h1]
        · simp only [hr, ite_false]
    · rfl

/-- A line without its accept order. -/
def content (r : Row) : Nat × Nat × Nat × Nat × Nat := (r.viewer, r.made, r.key, r.start, r.edit)

/-- A device that was offline during the merge: its upload under the old id ends exactly where it would have, had it
    come before the merge. The Worker needs the id the line was made under, so that id's own Delete all is the one
    asked. -/
theorem late_upload_as_if_early (s : Server) (f t v k st e : Nat)
    (h1 : s.state (s.alias_ v) ≠ .gone) (h2 : (rekey s f t).state ((rekey s f t).alias_ v) ≠ .gone) :
    (upload (rekey s f t) v k st e).rows.map content = (rekey (upload s v k st e) f t).rows.map content := by
  have hcut : (rekey s f t).cut = s.cut := by unfold rekey; split <;> rfl
  by_cases hs : s.cut v < st
  · have a1 : accepts s v st = true := by simp [accepts, h1, hs]
    have a2 : accepts (rekey s f t) v st = true := by simp [accepts, h2, hcut, hs]
    unfold upload
    simp only [a1, a2, ite_true]
    unfold rekey
    by_cases hc : s.alias_ f ≠ f ∨ s.alias_ t = f
    · simp only [hc, ite_true]
    · simp only [hc, ite_false, List.map_cons, List.map_map]
      congr 1
      · by_cases hv : s.alias_ v = f <;> simp [content, hv]
      · apply List.map_congr_left
        intro r _
        by_cases hr : r.viewer = f <;> simp [content, hr]
  · have a1 : accepts s v st = false := by simp [accepts, hs]
    have a2 : accepts (rekey s f t) v st = false := by simp [accepts, hcut, hs]
    simp [upload, a1, a2]

/-- A late upload under the old id is in the kept viewer's diary. -/
theorem late_upload_lands (s : Server) (v k st e : Nat) (h : accepts s v st = true)
    (hs : s.state (s.alias_ v) = .shown) :
    ∃ r ∈ linesOf (upload s v k st e) v, r.key = k ∧ r.edit = e := by
  refine ⟨{ viewer := s.alias_ v, made := v, key := k, start := st, edit := e, seq := s.seq + 1 }, ?_, rfl, rfl⟩
  simp [linesOf, upload, h, hs]

/-- Every moved line has a new `seq`, so every other device pulls it, whatever its cursor. -/
theorem moved_lines_are_pulled (s : Server) (f t cursor : Nat) (hc : cursor ≤ s.seq)
    (hf : s.alias_ f = f) (ht : s.alias_ t ≠ f) (r : Row) (hr : r ∈ s.rows) (hv : r.viewer = f) :
    ∃ q ∈ (rekey s f t).rows, q.viewer = s.alias_ t ∧ q.key = r.key ∧ cursor < q.seq := by
  have hn : ¬(s.alias_ f ≠ f ∨ s.alias_ t = f) := by simp [hf, ht]
  refine ⟨{ r with viewer := s.alias_ t, seq := s.seq + 1 }, ?_, rfl, rfl, Nat.lt_succ_of_le hc⟩
  simp only [rekey, hn, ite_false]
  exact List.mem_map.mpr ⟨r, hr, by simp [hv]⟩

/-- Changing only the viewer column (as item 17 has it) leaves the lines behind a device's cursor. -/
theorem viewer_column_alone_is_never_pulled :
    let rows : List Row := [{ viewer := 1, made := 1, key := 7, start := 10, edit := 10, seq := 3 }]
    let moved := rows.map fun r => if r.viewer = 1 then { r with viewer := 2 } else r
    (moved.filter fun r => decide (3 < r.seq)) = [] := by decide

/-- Which is why a pull isn't paged in `seq` order. Three lines moved by one merge, pages of two: after the last `seq` of the
    first page there is nothing, and the third is never pulled. It goes by the parts of the store, up to a `seq` that the
    first answer gives (DiaryStoreSpec, `nothing_is_left_out`). -/
theorem a_page_in_seq_order_would_miss_a_line :
    ([5, 5, 5] : List Nat).filter (fun q => decide (5 < q)) = [] ∧ ([5, 5, 5] : List Nat).drop 2 = [5] := by decide

/-- Delete all covers late uploads under every id it was sent with. -/
theorem delete_all_covers_old_ids (s : Server) (vs : List Nat) (w t start : Nat) (h : w ∈ vs) (hs : start ≤ t) :
    accepts (deleteAll s vs t) w start = false := by
  have : ¬ max (s.cut w) t < start := by omega
  simp [accepts, deleteAll, h, this]

/-- Any line a device can hold is accepted when it is sent again under the id it was made under. -/
theorem line_sent_again_is_taken (s : Server) (hs : Filed s) (v : Nat) (r : Row) (hr : r ∈ linesOf s v) :
    accepts s r.made r.start = true := by
  unfold linesOf at hr
  split at hr
  · rename_i hst
    obtain ⟨h1, h2⟩ := List.mem_filter.mp hr
    obtain ⟨h3, h4⟩ := hs r h1
    have : s.alias_ r.made = s.alias_ v := h3.trans (by simpa using h2)
    simp [accepts, this, hst, h4]
  · simp at hr

/-- ...by a new server too, once it holds the same Delete alls. -/
theorem new_server_takes_the_line (s s' : Server) (hs : Filed s) (r : Row) (hr : r ∈ s.rows)
    (hc : s'.cut r.made ≤ s.cut r.made) (hg : s'.state (s'.alias_ r.made) ≠ .gone) :
    accepts s' r.made r.start = true := by
  have := (hs r hr).2
  simp only [accepts, Bool.and_eq_true, decide_eq_true_eq]
  exact ⟨hg, by omega⟩

/-- Sent again under the kept id instead: viewer 2 deleted everything at 100, viewer 1's line of 50 came in by the merge
    and is refused by viewer 2's Delete all. -/
theorem kept_id_on_a_resend_loses_the_line :
    let s := rekey (upload (deleteAll empty [2] 100) 1 7 50 50) 1 2
    s.rows.map (fun r => (r.viewer, r.made)) = [(2, 1)] ∧ accepts s 2 50 = false ∧ accepts s 1 50 = true := by decide

/-- A new server gets the merge and viewer 2's Delete all of 100 again. A server that spread it over everyone merged
    into 2 would take away viewer 1's line of 50, which that Delete all never covered; the list it was sent with (each
    id with its own time) doesn't. -/
theorem spreading_on_a_resend_wipes_a_line :
    let s := rekey (upload empty 1 7 50 50) 1 2
    (deleteAll s [1, 2] 100).rows.length = 0 ∧ (deleteAll s [2] 100).rows.length = 1 := by decide

/-- Each id keeps its own Delete all through a merge: neither is lowered, and neither covers the other's lines. -/
theorem merge_keeps_each_cut (s : Server) (f t : Nat) : (rekey s f t).cut = s.cut := by
  unfold rekey; split <;> rfl

/-- Viewer 2 deleted everything at 100; viewer 1 is merged into 2 and holds a line of 50. -/
def cutTwo : Server := { empty with cut := fun v => if v = 2 then 100 else 0 }

/-- A client that writes the kept id into its lines before it uploads them loses the line; one that sends the id the
    line was made under keeps it, as when it had uploaded before the merge. -/
theorem rewriting_first_loses_the_line :
    let s := rekey cutTwo 1 2
    (upload s 2 7 50 50).rows.length = 0 ∧ (upload s 1 7 50 50).rows.length = 1 ∧
    (rekey (upload cutTwo 1 7 50 50) 1 2).rows.length = 1 := by decide

/-- Titles an import has still to add: those of its library with no line, deleted ones included. -/
def importTodo (done : Bool) (library present : List Nat) : List Nat :=
  if done then [] else library.filter fun t => !present.contains t

/-- The import marker after a merge. Viewer 1 imported titles 10 and 11, viewer 2 (title 20) hadn't yet: moving 1's
    marker over would leave 20 out for good. -/
theorem moved_marker_loses_a_library :
    importTodo (true || false) [10, 11, 20] [10, 11] = [] ∧
    importTodo (true && false) [10, 11, 20] [10, 11] = [20] := by decide

/-- Running it again adds no title twice and brings no deleted one back. -/
theorem import_again_is_harmless (done : Bool) (library present : List Nat) (t : Nat) (h : t ∈ importTodo done library present) :
    t ∈ library ∧ t ∉ present := by
  unfold importTodo at h
  split at h
  · simp at h
  · simpa using h

-- ---------------------------------------------------------------------------
-- 6. Deleted viewers: hidden first, gone after 30 days
-- ---------------------------------------------------------------------------

/-- Two devices each deleted one of the last two and this one was kept: every line comes back (ViewerSafetySpec's
    `overruled_comes_back`, for the diary). -/
theorem overruled_diary_comes_back (s : Server) (v now : Nat) (h : s.alias_ v = v) (hs : s.state v = .shown) :
    linesOf (restoreViewer (hideViewer s v now) v) v = linesOf s v := by
  simp [linesOf, restoreViewer, hideViewer, h, hs]

/-- While hidden, nothing shows. -/
theorem hidden_shows_nothing (s : Server) (v now : Nat) (h : s.alias_ v = v) (hs : s.state v = .shown) :
    linesOf (hideViewer s v now) v = [] := by
  simp [linesOf, hideViewer, h, hs]

/-- A line uploaded while its viewer is hidden is kept, doesn't show, and is there after a restore. -/
theorem upload_while_hidden (s : Server) (v k st e since : Nat) (h : s.alias_ v = v) (hs : s.state v = .hidden since)
    (hc : s.cut v < st) :
    linesOf (upload s v k st e) v = [] ∧
    ∃ r ∈ linesOf (restoreViewer (upload s v k st e) v) v, r.key = k ∧ r.edit = e := by
  have a : accepts s v st = true := by simp [accepts, h, hs, hc]
  constructor
  · simp [linesOf, upload, a, h, hs]
  · refine ⟨{ viewer := v, made := v, key := k, start := st, edit := e, seq := s.seq + 1 }, ?_, rfl, rfl⟩
    simp [linesOf, restoreViewer, upload, a, h, hs]

/-- A late `hideViewer` for an id that was merged away hides nothing: the kept viewer is in use. -/
theorem hide_spares_the_kept (s : Server) (v now : Nat) (h : s.alias_ v ≠ v) : hideViewer s v now = s := by
  simp [hideViewer, h]

/-- `purgeDeleted` asks again on every pull: the 30 days still run from the first time. -/
theorem hide_again_keeps_the_date (s : Server) (v a b : Nat) : hideViewer (hideViewer s v a) v b = hideViewer s v a := by
  by_cases h : s.alias_ v = v ∧ s.state v = .shown
  · have : (hideViewer s v a).state v = .hidden a := by simp [hideViewer, h]
    generalize hideViewer s v a = s' at this
    simp [hideViewer, this]
  · have : hideViewer s v a = s := by simp only [hideViewer, h, ite_false]
    rw [this]
    simp only [hideViewer, h, ite_false]

theorem restore_twice (s : Server) (v : Nat) : restoreViewer (restoreViewer s v) v = restoreViewer s v := by
  have hs : (restoreViewer s v).state ((restoreViewer s v).alias_ v) = .shown := by
    unfold restoreViewer; split
    · assumption
    · simp
  generalize restoreViewer s v = s' at hs
  simp [restoreViewer, hs]

/-- The 30 days start when the hide reaches the server, so no line goes sooner after that... -/
theorem hidden_keeps_thirty_days (s : Server) (v now later : Nat) (h : s.alias_ v = v) (hs : s.state v = .shown)
    (hl : later < now + keepHidden) : due (hideViewer s v now) later v = false := by
  have : ¬ now + keepHidden ≤ later := by omega
  simp [due, hideViewer, h, hs, this]

/-- ...while a time sent along by a device that was offline for 40 days would leave none: hidden and gone the same day,
    before the device that still has the viewer in its list could ask for it back. -/
example : due (hideViewer empty 1 0) (40 * 24 * 60 * 60 * 1000) 1 = true := by decide

/-- A line is only ever pruned when its viewer was hidden 30 days ago or more and isn't an id merged into another. -/
theorem hard_delete_after_thirty_days (s : Server) (now : Nat) (r : Row) (hr : r ∈ s.rows) (hg : r ∉ (prune s now).rows) :
    ∃ since, s.state r.viewer = .hidden since ∧ since + keepHidden ≤ now ∧ s.alias_ r.viewer = r.viewer := by
  have hd : due s now r.viewer = true := by
    cases hx : due s now r.viewer with
    | true => rfl
    | false => exact absurd (List.mem_filter.mpr ⟨hr, by simp [hx]⟩) hg
  unfold due at hd
  split at hd
  · rename_i since hs
    simp only [Bool.and_eq_true, decide_eq_true_eq] at hd
    exact ⟨since, hs, hd.2, hd.1⟩
  · simp at hd

/-- Never through an alias: a deleted viewer that was merged into one still in use loses no line, however long ago it
    was hidden. -/
theorem merged_lines_survive_prune (s : Server) (f t now : Nat) (hf : s.alias_ f = f)
    (ht : s.alias_ t ≠ f) (r : Row) (hr : r ∈ s.rows) (hv : r.viewer = f) :
    ∃ q ∈ linesOf (prune (rekey s f t) now) t, q.key = r.key ∧ q.edit = r.edit := by
  have hn : ¬(s.alias_ f ≠ f ∨ s.alias_ t = f) := by simp [hf, ht]
  have hst : (rekey s f t).state (s.alias_ t) = .shown := by simp only [rekey, hn, ite_false, ite_true]
  have hal : (rekey s f t).alias_ t = s.alias_ t := by rw [rekey_alias s f t t hf ht]; simp only [ht, ite_false]
  have hmem : { r with viewer := s.alias_ t, seq := s.seq + 1 } ∈ (rekey s f t).rows := by
    simp only [rekey, hn, ite_false]
    exact List.mem_map.mpr ⟨r, hr, by simp [hv]⟩
  generalize rekey s f t = s' at hst hal hmem
  have hd : due s' now (s.alias_ t) = false := by simp [due, hst]
  refine ⟨{ r with viewer := s.alias_ t, seq := s.seq + 1 }, ?_, rfl, rfl⟩
  simp only [linesOf, prune, hal, hd, hst]
  simp [hmem, hd]

/-- Lines for a deleted viewer are refused. -/
theorem gone_is_refused (s : Server) (v k st e : Nat) (h : s.state (s.alias_ v) = .gone) : upload s v k st e = s := by
  simp [upload, accepts, h]

/-- A viewer back in the list after its lines were deleted for good can record again. Without the restore every line it
    ever makes would be refused. -/
theorem back_after_gone_records (s : Server) (v start : Nat) (hc : s.cut v < start) :
    accepts (restoreViewer s v) v start = true := by
  unfold restoreViewer
  split
  · rename_i h; simp [accepts, h, hc]
  · simp [accepts, hc]

/-! A device that was offline from the hide to the restore only ever pulls "restored", so the state alone never tells it
that its copies are gone from the server. The record keeps the `seq` of the hard delete (`emptiedSeq`), and the device
drops the rows of that viewer whose `seq` is at or before it, before it looks at the lines of the pull
(`emptied_before_lines`). Aliases carry no such number: what the device still has under an id that was merged away goes when
the pull is done, and a line that had been moved comes in the same pull (`moved_lines_are_pulled`). -/

/-- A row as a device has it: the number it came with, and what it is made of. -/
structure Held where
  seq : Nat
  parts : List Nat

def emptiedAt (e : Nat) (h : Option Held) : Option Held := h.filter fun r => decide (e < r.seq)

/-- A pulled line joins the row that is there, and the row has the line's number from then on. -/
def joinedWith (h : Option Held) (line : Held) : Held :=
  match h with
  | some r => ⟨max r.seq line.seq, r.parts ++ line.parts⟩
  | none => line

/-- A line that went and was made again under the same id: when the row goes first the device has the line as the server
    has it. The other way round the row has the new number by then, and keeps what had gone. -/
theorem emptied_before_lines (e : Nat) (row line : Held) (went : row.seq ≤ e) (since : e < line.seq) :
    joinedWith (emptiedAt e (some row)) line = line ∧
    emptiedAt e (some (joinedWith (some row) line)) = some ⟨line.seq, row.parts ++ line.parts⟩ := by
  constructor
  · simp [emptiedAt, joinedWith, Option.filter, Nat.not_lt.mpr went]
  · have : max row.seq line.seq = line.seq := by omega
    simp [emptiedAt, joinedWith, Option.filter, this, since]

/-- Every line the server had then is at or before it, whatever `seq` a device holds it with... -/
theorem emptied_covers_what_went (s : Server) (now : Nat) (h : Settled s) (r : Row) (hr : r ∈ s.rows) :
    r.seq ≤ (prune s now).seq :=
  Nat.le_succ_of_le (h.rowSeq r hr)

/-- ...and every line the viewer has got since is after it, moved ones too, so none is dropped by mistake, however many
    pages the pull takes and in whatever order the record and the lines come. -/
theorem lines_since_are_spared (s : Server) (now v : Nat) (hd : due s now v = true) (ops : List Op) (r : Row)
    (hr : r ∈ (ops.foldl step (prune s now)).rows) (hv : r.viewer = v) : (prune s now).seq < r.seq := by
  have one : ∀ (t : Server) (e : Nat) (o : Op), e ≤ t.seq → (∀ q ∈ t.rows, q.viewer = v → e < q.seq) →
      e ≤ (step t o).seq ∧ ∀ q ∈ (step t o).rows, q.viewer = v → e < q.seq := by
    intro t e o he ht
    cases o with
    | upload w k st ed =>
      unfold step upload
      dsimp only
      split
      · refine ⟨Nat.le_succ_of_le he, fun q hq hqv => ?_⟩
        rcases List.mem_cons.mp hq with rfl | hq
        · exact Nat.lt_succ_of_le he
        · exact ht q hq hqv
      · exact ⟨he, ht⟩
    | rekey f g =>
      unfold step rekey
      dsimp only
      split
      · exact ⟨he, ht⟩
      · refine ⟨Nat.le_succ_of_le he, fun q hq hqv => ?_⟩
        obtain ⟨p, hp, hpq⟩ := List.mem_map.mp hq
        by_cases hf : p.viewer = f
        · simp only [hf, ite_true] at hpq
          subst hpq
          exact Nat.lt_succ_of_le he
        · simp only [hf, ite_false] at hpq
          subst hpq
          exact ht p hp hqv
    | hide w at_ =>
      unfold step hideViewer
      dsimp only
      split
      · exact ⟨Nat.le_succ_of_le he, ht⟩
      · exact ⟨he, ht⟩
    | restore w =>
      unfold step restoreViewer
      dsimp only
      split
      · exact ⟨he, ht⟩
      · exact ⟨Nat.le_succ_of_le he, ht⟩
    | deleteAll vs at_ => exact ⟨he, fun q hq => ht q (List.mem_filter.mp hq).1⟩
    | prune at_ => exact ⟨Nat.le_succ_of_le he, fun q hq => ht q (List.mem_filter.mp hq).1⟩
  have all : ∀ (os : List Op) (t : Server) (e : Nat), e ≤ t.seq → (∀ q ∈ t.rows, q.viewer = v → e < q.seq) →
      ∀ q ∈ (os.foldl step t).rows, q.viewer = v → e < q.seq := by
    intro os
    induction os with
    | nil => exact fun _ _ _ ht => ht
    | cons o os ih => exact fun t e he ht => ih _ e (one t e o he ht).1 (one t e o he ht).2
  refine all ops (prune s now) _ (Nat.le_refl _) (fun q hq hqv => ?_) r hr hv
  have := (List.mem_filter.mp hq).2
  rw [hqv, hd] at this
  exact absurd this (by decide)

-- ---------------------------------------------------------------------------
-- 7. What the server knows about viewers reaches every device
-- ---------------------------------------------------------------------------

/-- What a device keeps in `meta`: the records and aliases it pulled, and its cursor. Its own lines, device-only ones
    too, show by these. -/
structure Seen where
  state : Nat → VState
  alias_ : Nat → Nat
  cursor : Nat

def fresh : Seen := { state := fun _ => .shown, alias_ := id, cursor := 0 }

/-- `/diary` pull: the records that changed after the cursor. -/
def pull (d : Seen) (s : Server) : Seen :=
  { state := fun v => if d.cursor < s.stateSeq v then s.state v else d.state v
    alias_ := fun v => if d.cursor < s.stateSeq v then s.alias_ v else d.alias_ v
    cursor := s.seq }

/-- A record this device could already have is as the device has it. -/
def InStep (d : Seen) (s : Server) : Prop :=
  d.cursor ≤ s.seq ∧ ∀ v, s.stateSeq v ≤ d.cursor → d.state v = s.state v ∧ d.alias_ v = s.alias_ v

/-- A record that changed is after every cursor given out before; one that didn't is as it was. -/
def Moves (s s' : Server) : Prop :=
  s.seq ≤ s'.seq ∧ ∀ v, s.seq < s'.stateSeq v ∨
    (s'.stateSeq v = s.stateSeq v ∧ s'.state v = s.state v ∧ s'.alias_ v = s.alias_ v)

theorem step_moves (s : Server) (o : Op) : Moves s (step s o) := by
  cases o with
  | upload v k st e =>
    unfold step upload
    dsimp only
    split
    · exact ⟨Nat.le_succ _, fun _ => Or.inr ⟨rfl, rfl, rfl⟩⟩
    · exact ⟨Nat.le_refl _, fun _ => Or.inr ⟨rfl, rfl, rfl⟩⟩
  | rekey f t =>
    unfold step rekey
    dsimp only
    split
    · exact ⟨Nat.le_refl _, fun _ => Or.inr ⟨rfl, rfl, rfl⟩⟩
    · refine ⟨Nat.le_succ _, fun v => ?_⟩
      by_cases h : s.alias_ v = f ∨ v = s.alias_ t
      · left; simp only [h, ite_true]; exact Nat.lt_succ_self _
      · right
        have h1 : s.alias_ v ≠ f := fun x => h (Or.inl x)
        have h2 : v ≠ s.alias_ t := fun x => h (Or.inr x)
        simp only [h1, h2, or_self, ite_false, and_self]
  | hide v now =>
    unfold step hideViewer
    dsimp only
    split
    · refine ⟨Nat.le_succ _, fun w => ?_⟩
      by_cases h : w = v
      · left; simp only [h, ite_true]; exact Nat.lt_succ_self _
      · right; simp only [h, ite_false, and_self]
    · exact ⟨Nat.le_refl _, fun _ => Or.inr ⟨rfl, rfl, rfl⟩⟩
  | restore v =>
    unfold step restoreViewer
    dsimp only
    split
    · exact ⟨Nat.le_refl _, fun _ => Or.inr ⟨rfl, rfl, rfl⟩⟩
    · refine ⟨Nat.le_succ _, fun w => ?_⟩
      by_cases h : w = s.alias_ v
      · left; simp only [h, ite_true]; exact Nat.lt_succ_self _
      · right; simp only [h, ite_false, and_self]
  | deleteAll vs t => exact ⟨Nat.le_refl _, fun _ => Or.inr ⟨rfl, rfl, rfl⟩⟩
  | prune now =>
    refine ⟨Nat.le_succ _, fun w => ?_⟩
    show s.seq < (if due s now w = true then s.seq + 1 else s.stateSeq w) ∨ _
    by_cases h : due s now w = true
    · left; simp only [h, ite_true]; exact Nat.lt_succ_self _
    · right; simp only [step, prune, h]; simp

theorem inStep_step (d : Seen) (s : Server) (o : Op) (h : InStep d s) : InStep d (step s o) := by
  obtain ⟨m1, m2⟩ := step_moves s o
  refine ⟨Nat.le_trans h.1 m1, fun v hv => ?_⟩
  rcases m2 v with hm | ⟨a, b, c⟩
  · exact absurd (Nat.lt_of_lt_of_le hm (Nat.le_trans hv h.1)) (Nat.lt_irrefl _)
  · rw [b, c]; exact h.2 v (a ▸ hv)

/-- However long a device was away, one pull gives it every hide, restore, delete and merge made on any other. -/
theorem viewer_state_reaches_devices (d : Seen) (s : Server) (h : InStep d s) (ops : List Op) :
    (pull d (ops.foldl step s)).state = (ops.foldl step s).state ∧
    (pull d (ops.foldl step s)).alias_ = (ops.foldl step s).alias_ := by
  have : ∀ (os : List Op) (s : Server), InStep d s → InStep d (os.foldl step s) := by
    intro os
    induction os with
    | nil => exact fun _ h => h
    | cons o os ih => exact fun s h => ih _ (inStep_step d s o h)
  have hi := this ops s h
  generalize ops.foldl step s = s' at hi
  constructor <;> funext v <;> simp only [pull] <;> split
  · rfl
  · exact (hi.2 v (by omega)).1
  · rfl
  · exact (hi.2 v (by omega)).2

theorem fresh_in_step (ops : List Op) : InStep fresh (ops.foldl step empty) := by
  suffices ∀ s, InStep fresh s → InStep fresh (ops.foldl step s) from
    this empty ⟨Nat.le_refl _, fun _ _ => ⟨rfl, rfl⟩⟩
  induction ops with
  | nil => exact fun _ h => h
  | cons o os ih => exact fun s h => ih _ (inStep_step fresh s o h)

/-- A line of the device's own shows by the record of the viewer it is kept under, device-only or not. -/
def showsHere (d : Seen) (viewer : Nat) : Bool := decide (d.state (d.alias_ viewer) = .shown)

/-- Hiding a viewer on one device hides the device-only lines on another once it pulls. -/
theorem hide_reaches_device_only_lines (d : Seen) (s : Server) (h : InStep d s) (v now : Nat) (ha : s.alias_ v = v)
    (hs : s.state v = .shown) : showsHere (pull d (hideViewer s v now)) v = false := by
  have := viewer_state_reaches_devices d s h [.hide v now]
  simp only [List.foldl_cons, List.foldl_nil, step] at this
  unfold showsHere
  rw [this.1, this.2]
  simp [hideViewer, ha, hs]

/-- Asked after every pull and after every merge of `viewers`, over the kept records and not just the ones that came
    with this pull: a viewer in the list, once the list has synced, is wanted back. -/
def wantsRestore (synced : Bool) (listed : Nat → Bool) (d : Seen) (v : Nat) : Bool :=
  synced && listed v && !showsHere d v

/-- A pulled hide (or hard delete) for a viewer still in the list ends in the viewer shown again. -/
theorem listed_viewer_ends_shown (s : Server) (v : Nat) :
    (restoreViewer s v).state ((restoreViewer s v).alias_ v) = .shown := by
  unfold restoreViewer
  split
  · assumption
  · simp

theorem pulled_hide_asks_for_restore (d : Seen) (s : Server) (h : InStep d s) (v now : Nat) (listed : Nat → Bool)
    (ha : s.alias_ v = v) (hs : s.state v = .shown) (hl : listed v = true) :
    wantsRestore true listed (pull d (hideViewer s v now)) v = true := by
  simp [wantsRestore, hl, hide_reaches_device_only_lines d s h v now ha hs]

/-- Nothing is asked for a viewer not in the list, nor before the list has synced once. -/
theorem no_restore_unasked (synced : Bool) (listed : Nat → Bool) (d : Seen) (v : Nat)
    (h : synced = false ∨ listed v = false) : wantsRestore synced listed d v = false := by
  rcases h with h | h <;> simp [wantsRestore, h]

/-- The hide is pulled before the list first syncs. The next pull doesn't carry the record again, so a check of only
    what this pull brought would leave the viewer hidden; the kept record still asks. -/
theorem hide_before_first_list_sync :
    let s := hideViewer empty 1 5
    let d := pull fresh s
    wantsRestore false (· == 1) d 1 = false ∧ decide (d.cursor < s.stateSeq 1) = false ∧
    wantsRestore true (· == 1) (pull d s) 1 = true := by decide

-- ---------------------------------------------------------------------------
-- 8. "Before Vera" import: this viewer's titles from this account's library
-- ---------------------------------------------------------------------------

/-- A library copy in localStorage (`library`, `library_recent`), under the uid that wrote it. -/
structure Copy where
  uid : Option Nat
  items : List Nat
  deriving DecidableEq, Repr

/-- `viewerLibrary.raw(uid)`: with no uid it reads the copy of `veraLibraryOwner()` (none signed out). -/
def readLibrary (copies : List Copy) (owner want : Option Nat) : List Nat :=
  (copies.filter fun c => match want with
    | some u => c.uid == some u
    | none => c.uid == owner).flatMap Copy.items

/-- What the import reads for the current viewer. `none`: nothing this launch. -/
def importRead (copies : List Copy) (owner : Option Nat) (stremioProfiles : Bool) (stremioId : Option Nat)
    (mine : Nat → Bool) : Option (List Nat) :=
  if stremioProfiles then
    match stremioId with
    | none => none
    | some u => some (readLibrary copies owner (some u))
  else some ((readLibrary copies owner none).filter mine)

/-- With Stremio profiles on, only the viewer's own profile is read. -/
theorem import_reads_own_profile (copies : List Copy) (owner : Option Nat) (u : Nat) (mine : Nat → Bool) (l : List Nat)
    (h : importRead copies owner true (some u) mine = some l) (t : Nat) (ht : t ∈ l) :
    ∃ c ∈ copies, c.uid = some u ∧ t ∈ c.items := by
  simp only [importRead, ite_true, Option.some.injEq] at h
  subst h
  simp only [readLibrary, List.mem_flatMap, List.mem_filter, beq_iff_eq] at ht
  obtain ⟨c, ⟨hc, hu⟩, hi⟩ := ht
  exact ⟨c, hc, hu, hi⟩

/-- Without them, only the signed-in account's copy, and of that only this viewer's titles. -/
theorem import_reads_own_titles (copies : List Copy) (owner sid : Option Nat) (mine : Nat → Bool) (l : List Nat)
    (h : importRead copies owner false sid mine = some l) (t : Nat) (ht : t ∈ l) :
    mine t = true ∧ ∃ c ∈ copies, c.uid = owner ∧ t ∈ c.items := by
  simp only [importRead, Bool.false_eq_true, ite_false, Option.some.injEq] at h
  subst h
  simp only [readLibrary, List.mem_flatMap, List.mem_filter, beq_iff_eq] at ht
  obtain ⟨⟨c, ⟨hc, hu⟩, hi⟩, hm⟩ := ht
  exact ⟨hm, c, hc, hu, hi⟩

/-- And nothing of theirs is left out: every such title is read. -/
theorem import_misses_nothing (copies : List Copy) (owner sid : Option Nat) (mine : Nat → Bool) (c : Copy)
    (hc : c ∈ copies) (hu : c.uid = owner) (t : Nat) (ht : t ∈ c.items) (hm : mine t = true) :
    ∃ l, importRead copies owner false sid mine = some l ∧ t ∈ l := by
  refine ⟨_, by simp only [importRead, Bool.false_eq_true, ite_false]; rfl, ?_⟩
  simp only [readLibrary, List.mem_flatMap, List.mem_filter, beq_iff_eq]
  exact ⟨⟨c, ⟨hc, hu⟩, ht⟩, hm⟩

/-- Another account's leftover library is never read. -/
theorem leftover_library_ignored :
    importRead [{ uid := some 9, items := [1, 2] }] (some 4) false none (fun _ => true) = some [] ∧
    importRead [{ uid := some 9, items := [1, 2] }] (some 4) true (some 5) (fun _ => true) = some [] := by decide

/-- Stremio profiles on but this viewer's id not known yet: nothing is read. Calling `raw` with the empty id would read
    the owner's library into this viewer's diary. -/
theorem no_profile_id_no_import (copies : List Copy) (owner : Option Nat) (mine : Nat → Bool) :
    importRead copies owner true none mine = none := rfl
example : readLibrary [{ uid := some 4, items := [1, 2] }] (some 4) none = [1, 2] := by decide

/-- The import so far: its marker, and every title with a line (a deleted one keeps its tombstone, so it counts). -/
structure Import where
  done : Bool
  present : List Nat
  deriving DecidableEq, Repr

/-- One launch: up to `cap` titles more. The marker is written when nothing is left over and Stremio's library had
    finished loading for that uid. -/
def launch (cap : Nat) (i : Import) (loaded : Bool) (library : List Nat) : Import :=
  let todo := importTodo i.done library i.present
  { done := i.done || (loaded && decide (todo.length ≤ cap)), present := i.present ++ todo.take cap }

/-- When a launch writes the marker, the library was loaded and every title of it has its line. -/
theorem marker_means_all_in (cap : Nat) (i : Import) (loaded : Bool) (library : List Nat) (h0 : i.done = false)
    (h : (launch cap i loaded library).done = true) :
    loaded = true ∧ ∀ t ∈ library, t ∈ (launch cap i loaded library).present := by
  simp only [launch, h0, Bool.false_or, Bool.and_eq_true, decide_eq_true_eq] at h ⊢
  refine ⟨h.1, fun t ht => ?_⟩
  rw [List.take_of_length_le h.2]
  by_cases hp : t ∈ i.present
  · exact List.mem_append_left _ hp
  · exact List.mem_append_right _ (by simp [importTodo, ht, hp])

/-- A cold start that reads an empty library before Stremio has loaded it leaves the import to be done. -/
example : launch 300 { done := false, present := [] } false [] = { done := false, present := [] } := by decide
example : launch 300 { done := false, present := [] } true [] = { done := true, present := [] } := by decide

/-- A capped import gets on at every launch: it is done, or fewer titles are left. -/
theorem import_gets_on (cap : Nat) (hcap : 0 < cap) (i : Import) (library : List Nat) (h0 : i.done = false) :
    (launch cap i true library).done = true ∨
    (importTodo false library (launch cap i true library).present).length < (importTodo false library i.present).length := by
  by_cases hl : (importTodo false library i.present).length ≤ cap
  · left; simp [launch, h0, hl]
  · right
    have e : importTodo false library (launch cap i true library).present =
        (importTodo false library i.present).filter
          (fun t => !((importTodo false library i.present).take cap).contains t) := by
      simp only [launch, h0]
      generalize (importTodo false library i.present).take cap = l
      simp only [importTodo, Bool.false_eq_true, ite_false, List.filter_filter]
      apply List.filter_congr
      intro t _
      by_cases a : t ∈ i.present <;> by_cases b : t ∈ l <;> simp [a, b]
    rw [e]
    cases ht : importTodo false library i.present with
    | nil => rw [ht] at hl; simp at hl
    | cons x xs =>
      obtain ⟨n, rfl⟩ : ∃ n, cap = n + 1 := ⟨cap - 1, by omega⟩
      rw [List.length_filter_lt_length_iff_exists]
      exact ⟨x, List.mem_cons_self, by simp⟩

-- ---------------------------------------------------------------------------
-- 9. Diary and account switch
-- ---------------------------------------------------------------------------

/-- The local database: the signed-in account's, else that of the `dxbi.syncAccount` marker (Stremio's profile is still
    loading), else `none`, the guest's. -/
def dbOf (auth marker : Option Nat) : Option Nat := auth <|> marker

/-- `dbs` holds each database's lines, `queue` what waits to go up and for whom, `gen` the reset generation. -/
structure DiaryStore where
  dbs : Option Nat → List Nat
  queue : List (Nat × Nat)
  gen : Nat

/-- A write that began under database `db` and generation `gen`. -/
def write (s : DiaryStore) (now db : Option Nat) (gen line : Nat) : DiaryStore :=
  if db = now ∧ gen = s.gen then
    { s with dbs := fun d => if d = db then line :: s.dbs d else s.dbs d
             queue := match db with | some a => (a, line) :: s.queue | none => s.queue }
  else s

/-- The account-switch hook: the database being left is wiped, the guest's too, and the queue is dropped. -/
def leave (s : DiaryStore) (db : Option Nat) : DiaryStore :=
  { dbs := fun d => if d = db ∨ d = none then [] else s.dbs d, queue := [], gen := s.gen + 1 }

/-- What goes up with account `a` signed in. -/
def sends (s : DiaryStore) (auth : Option Nat) : List Nat :=
  match auth with
  | some a => (s.queue.filter fun q => q.1 == a).map Prod.snd
  | none => []

/-- A cold start, before Stremio's profile has loaded, opens the database the account's lines are in. -/
theorem cold_start_opens_the_same (a : Nat) : dbOf none (some a) = dbOf (some a) (some a) := rfl

/-- Leaving takes the account's lines off the device, and a guest's never become the next account's. -/
theorem leave_wipes (s : DiaryStore) (db : Option Nat) : (leave s db).dbs db = [] ∧ (leave s db).dbs none = [] := by
  simp [leave]

/-- Nothing queued before a switch is sent after it, to any account. -/
theorem queue_dies_with_the_switch (s : DiaryStore) (db auth : Option Nat) : sends (leave s db) auth = [] := by
  cases auth <;> simp [leave, sends]

/-- What is sent was queued under the account it is sent to. -/
theorem sent_to_its_own_account (s : DiaryStore) (a line : Nat) (h : line ∈ sends s (some a)) : (a, line) ∈ s.queue := by
  simp only [sends, List.mem_map, List.mem_filter, beq_iff_eq] at h
  obtain ⟨q, ⟨hq, ha⟩, rfl⟩ := h
  rw [← ha]; exact hq

/-- A write that began before a switch never lands after it, back in the same account too. -/
theorem late_write_dropped (s : DiaryStore) (left now db : Option Nat) (line : Nat) :
    write (leave s left) now db s.gen line = leave s left := by
  have : ¬ s.gen = (leave s left).gen := by simp [leave]
  simp only [write, this, and_false, ite_false]

/-- Checking the account alone lets a write from before sign-out land after signing in to the same account again. -/
theorem account_check_alone_is_not_enough :
    let s := leave { dbs := fun _ => [], queue := [], gen := 0 } (some 1)
    (write s (some 1) (some 1) s.gen 7).dbs (some 1) = [7] ∧ (write s (some 1) (some 1) 0 7).dbs (some 1) = [] := by decide

/-- A write touches no other account's lines. -/
theorem write_stays_in_its_account (s : DiaryStore) (now db other : Option Nat) (gen line : Nat) (h : other ≠ db) :
    (write s now db gen line).dbs other = s.dbs other := by
  unfold write; split
  · simp [h]
  · rfl

end Vera.ProfileIsolation
