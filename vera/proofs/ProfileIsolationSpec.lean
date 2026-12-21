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

end Vera.ProfileIsolation
