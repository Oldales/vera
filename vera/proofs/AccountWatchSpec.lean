/-
  Vera Account Watch State Machine Specification (Lean 4)
  Formalizes `AccountWatchState`, `AccountTransition`, `classifyAccountTransition`,
  and `veraStartupMatchesAccount` (Android `Models.kt` / `VeraSignOut.kt` / `Stremio.kt`, iOS `Models.swift` / `Stremio.swift`).

  Core invariants proved:
  1. Switching between Stremio Premium sub-profiles sharing the same parent account ID
     (`parent_id || _id`) is always `noChange`, regardless of per-profile `email` changes.
  2. Upgrading from a legacy email-keyed cached `ctx` (`hasId = false`) to an ID-keyed live `ctx`
     always yields `upgradeKey` (never clearing account state or unmounting the startup picker).
  3. A signed-in `ctx` carrying neither ID nor email preserves `prev` instead of wiping it.
  4. Distinct account IDs, guest sign-ins, and sign-outs always classify to their exact actions.
  5. Startup-profile account matching rejects signed-out, empty, and foreign-account tags.
  6. A sign-out the page hasn't confirmed yet is never undone by a signed-in `ctx` it still sends (`heldSignOut`).
-/

namespace Vera.AccountWatch

structure Account where
  signedIn : Bool
  email : Option String
  accountId : Option String
  deriving DecidableEq, Repr

structure AccountWatchState where
  key : String := ""
  hasId : Bool := false
  deriving DecidableEq, Repr

inductive AccountTransition where
  | noChange
  | upgradeKey
  | signedIn
  | switchedAccount
  | signedOut
  deriving DecidableEq, Repr

def nonEmpty : Option String -> Option String
  | some s => if s.isEmpty then none else some s
  | none => none

def accountKey (a : Account) : String :=
  if !a.signedIn then ""
  else
    match nonEmpty a.accountId with
    | some id => id
    | none => (nonEmpty a.email).getD ""

def stateFromAccount : Option Account -> AccountWatchState
  | none => {}
  | some a =>
    if !a.signedIn then {}
    else
      match nonEmpty a.accountId with
      | some id => { key := id, hasId := true }
      | none => { key := (nonEmpty a.email).getD "", hasId := false }

def classifyAccountTransition
    (prev : AccountWatchState)
    (next : Option Account)
    (fromGuest : Bool := false) : AccountTransition × AccountWatchState :=
  let cur := stateFromAccount next
  if cur.key.isEmpty then
    match next with
    | some a =>
      if !a.signedIn then
        let action := if !prev.key.isEmpty then AccountTransition.signedOut else AccountTransition.noChange
        (action, {})
      else
        (AccountTransition.noChange, prev)
    | none => (AccountTransition.noChange, prev)
  else if cur.key == prev.key then
    (AccountTransition.noChange, { key := cur.key, hasId := prev.hasId || cur.hasId })
  else if !prev.hasId && !prev.key.isEmpty && cur.hasId then
    (AccountTransition.upgradeKey, cur)
  else
    let action := if !prev.key.isEmpty || fromGuest then AccountTransition.switchedAccount else AccountTransition.signedIn
    (action, cur)

def matchesAccountTag (savedAccount : String) (acct : Option Account) : Bool :=
  if savedAccount.isEmpty then false
  else
    match acct with
    | none => false
    | some a =>
      if !a.signedIn then false
      else
        let key := accountKey a
        if key.isEmpty then false
        else savedAccount == key || (nonEmpty a.email == some savedAccount)

/-- One `ctx` snapshot while a sign-out may still be on its way to the page: `held` (kept across restarts) is whether
    it is, `signedIn` the snapshot's. Returns whether the app takes the snapshot, and whether the sign-out is still held. -/
def heldSignOut (held signedIn : Bool) : Bool × Bool :=
  if held && signedIn then (false, true) else (true, false)

/-- The snapshots the app takes out of those the page sends -/
def taken : Bool → List Bool → List Bool
  | _, [] => []
  | held, s :: rest =>
    if (heldSignOut held s).1 then s :: taken (heldSignOut held s).2 rest else taken (heldSignOut held s).2 rest

-- ---------------------------------------------------------------------------
-- Lemmas & Theorems
-- ---------------------------------------------------------------------------

theorem stateFromAccount_with_id
    (id : String) (email : Option String) (hid : id.isEmpty = false) :
    stateFromAccount (some { signedIn := true, email := email, accountId := some id }) =
      { key := id, hasId := true } := by
  simp [stateFromAccount, nonEmpty, hid]

theorem subprofile_switch_is_no_change
    (id : String) (email1 email2 : Option String) (fromGuest : Bool)
    (hid : id.isEmpty = false) :
    let prev := stateFromAccount (some { signedIn := true, email := email1, accountId := some id })
    let next := some { signedIn := true, email := email2, accountId := some id }
    classifyAccountTransition prev next fromGuest =
      (AccountTransition.noChange, { key := id, hasId := true }) := by
  simp [classifyAccountTransition, stateFromAccount, nonEmpty, hid]

theorem distinct_account_ids_switch
    (id1 id2 : String) (email1 email2 : Option String) (fromGuest : Bool)
    (hid1 : id1.isEmpty = false) (hid2 : id2.isEmpty = false) (hne : id2 ≠ id1) :
    let prev := stateFromAccount (some { signedIn := true, email := email1, accountId := some id1 })
    let next := some { signedIn := true, email := email2, accountId := some id2 }
    classifyAccountTransition prev next fromGuest =
      (AccountTransition.switchedAccount, { key := id2, hasId := true }) := by
  have hbeq : (id2 == id1) = false := beq_false_of_ne hne
  simp [classifyAccountTransition, stateFromAccount, nonEmpty, hid1, hid2, hbeq]

theorem legacy_upgrade_never_clears
    (legacyEmail id : String) (liveEmail : Option String) (fromGuest : Bool)
    (hleg : legacyEmail.isEmpty = false) (hid : id.isEmpty = false) (hne : id ≠ legacyEmail) :
    let prev : AccountWatchState := { key := legacyEmail, hasId := false }
    let next := some { signedIn := true, email := liveEmail, accountId := some id }
    classifyAccountTransition prev next fromGuest =
      (AccountTransition.upgradeKey, { key := id, hasId := true }) := by
  have hbeq : (id == legacyEmail) = false := beq_false_of_ne hne
  simp [classifyAccountTransition, stateFromAccount, nonEmpty, hleg, hid, hbeq]

theorem signed_in_empty_key_preserves_state
    (prev : AccountWatchState) (fromGuest : Bool) :
    classifyAccountTransition prev (some { signedIn := true, email := none, accountId := none }) fromGuest =
      (AccountTransition.noChange, prev) := by
  simp [classifyAccountTransition, stateFromAccount, nonEmpty]

theorem none_account_preserves_state
    (prev : AccountWatchState) (fromGuest : Bool) :
    classifyAccountTransition prev none fromGuest =
      (AccountTransition.noChange, prev) := by
  simp [classifyAccountTransition, stateFromAccount]

theorem sign_out_clears_active_state
    (prev : AccountWatchState) (email accountId : Option String) (fromGuest : Bool)
    (hprev : prev.key.isEmpty = false) :
    classifyAccountTransition prev (some { signedIn := false, email := email, accountId := accountId }) fromGuest =
      (AccountTransition.signedOut, {}) := by
  simp [classifyAccountTransition, stateFromAccount, hprev]

theorem sign_out_when_already_signed_out_is_no_change
    (email accountId : Option String) (fromGuest : Bool) :
    classifyAccountTransition {} (some { signedIn := false, email := email, accountId := accountId }) fromGuest =
      (AccountTransition.noChange, {}) := by
  simp [classifyAccountTransition, stateFromAccount]

theorem first_sign_in_vs_guest_sign_in
    (id : String) (email : Option String) (hid : id.isEmpty = false) :
    let next := some { signedIn := true, email := email, accountId := some id }
    classifyAccountTransition {} next false = (AccountTransition.signedIn, { key := id, hasId := true }) ∧
    classifyAccountTransition {} next true = (AccountTransition.switchedAccount, { key := id, hasId := true }) := by
  have hne : (id == "") = false := by
    cases h : id == ""
    · rfl
    · have : id = "" := eq_of_beq h
      subst this
      simp at hid
  simp [classifyAccountTransition, stateFromAccount, nonEmpty, hid, hne]

theorem matches_tag_rejects_signed_out (tag : String) (email accountId : Option String) :
    matchesAccountTag tag (some { signedIn := false, email := email, accountId := accountId }) = false := by
  unfold matchesAccountTag
  by_cases h : tag.isEmpty = true <;> simp [h]

theorem matches_tag_accepts_id_and_legacy_email
    (id email : String) (hid : id.isEmpty = false) (hemail : email.isEmpty = false) :
    let acct := some { signedIn := true, email := some email, accountId := some id }
    matchesAccountTag id acct = true ∧ matchesAccountTag email acct = true := by
  simp [matchesAccountTag, accountKey, nonEmpty, hid, hemail]

theorem matches_tag_rejects_foreign
    (tag id email : String) (htag : tag.isEmpty = false) (hid : id.isEmpty = false)
    (hemail : email.isEmpty = false) (hneId : tag ≠ id) (hneEmail : tag ≠ email) :
    matchesAccountTag tag (some { signedIn := true, email := some email, accountId := some id }) = false := by
  have h1 : (tag == id) = false := beq_false_of_ne hneId
  have h2 : (email == tag) = false := beq_false_of_ne (Ne.symm hneEmail)
  simp [matchesAccountTag, accountKey, nonEmpty, htag, hid, hemail, h1, h2]

/-- However many signed-in snapshots the page still sends, the first one taken after a sign-out is a signed-out one -/
theorem sign_out_is_never_undone (snapshots : List Bool) : (taken true snapshots).head? ≠ some true := by
  induction snapshots with
  | nil => simp [taken]
  | cons s rest ih => cases s <;> simp [taken, heldSignOut, ih]

theorem signed_out_snapshot_ends_the_hold (held : Bool) : heldSignOut held false = (true, false) := by
  simp [heldSignOut]

theorem without_a_sign_out_every_snapshot_is_taken (snapshots : List Bool) : taken false snapshots = snapshots := by
  induction snapshots with
  | nil => rfl
  | cons s rest ih => simp [taken, heldSignOut, ih]

end Vera.AccountWatch
