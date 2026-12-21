/-
  Vera Sync Endpoint Migration, Resolution & Vault Gating Specification (Lean 4).
  Mirrors the client-side sync endpoint resolution, endpoint-change migration,
  and vault-gated credential upload invariants in:
    - `vera/sync/cloud-sync.js`
    - `vera/sync/session.js`
    - `vera/sync/vault.mjs`
    - `vera/sync/share.js`

  Invariants proved:
  1. Two-layer `SYNC_ENDPOINT` resolution keeps `"default"`, `"disabled"`, and
     `"custom"` distinct, and preserves a persisted private endpoint across a
     build-default flip (`vera-sync` -> `vera-sync-public`).
  2. Switching the active endpoint (or reconciling a mismatch against the last
     synced endpoint) bumps the session epoch, resets `since` to 0, strips all
     stale remote `e.b` base revisions, marks every existing local synced key
     dirty, and clears cached Share state tied to the old server.
  3. Any in-flight reply from the prior endpoint/epoch is rejected after a
     switch.
  4. Legacy already-synced devices (`lastSyncedEndpoint = none`, `since > 0`)
     keep their cursor when binding their persisted endpoint for the first time.
  5. Without a vault recovery key, outbound `settings` omit `CREDENTIAL_KEYS`
     while preserving ordinary settings; enabling vault encryption immediately
     marks `settings` dirty and emits encrypted credential envelopes.
-/

namespace Vera.SyncEndpoint

-- ---------------------------------------------------------------------------
-- 1. Two-layer SYNC_ENDPOINT resolution
-- ---------------------------------------------------------------------------

/-- Local-only user preference for the sync server endpoint. -/
inductive EndpointPref where
  | useDefault               -- "" (follow build-time default)
  | disabled                 -- explicit "off" sentinel
  | custom (url : String)    -- validated normalized https://.../sync URL
  deriving DecidableEq, Repr

/-- Resolve the active sync endpoint from the enable toggle, local preference,
    and build-time default URL (`__VERA_SYNC_ENDPOINT__`). -/
def resolveEndpoint (syncEnabled : Bool) (pref : EndpointPref) (buildDefault : Option String) : Option String :=
  if !syncEnabled then none
  else
    match pref with
    | .disabled => none
    | .useDefault => buildDefault
    | .custom url => some url

theorem resolve_disabled_toggle (pref : EndpointPref) (d : Option String) :
    resolveEndpoint false pref d = none := rfl

theorem resolve_disabled_pref (syncEnabled : Bool) (d : Option String) :
    resolveEndpoint syncEnabled .disabled d = none := by
  cases syncEnabled <;> rfl

theorem resolve_default_uses_build_default (d : Option String) :
    resolveEndpoint true .useDefault d = d := rfl

theorem resolve_custom_overrides_default (u : String) (d₁ d₂ : Option String) :
    resolveEndpoint true (.custom u) d₁ = some u ∧
    resolveEndpoint true (.custom u) d₂ = some u :=
  ⟨rfl, rfl⟩

theorem default_distinct_from_disabled (u : String) :
    resolveEndpoint true .useDefault (some u) ≠ resolveEndpoint true .disabled (some u) := by
  simp [resolveEndpoint]

-- ---------------------------------------------------------------------------
-- 2. Endpoint-aware migration & in-flight reply isolation
-- ---------------------------------------------------------------------------

structure LocalEntry where
  key : String
  hasValue : Bool
  baseRev : Option Nat       -- remote `e.b` base revision snapshot
  dirty : Bool
  deriving DecidableEq, Repr

structure SyncState where
  epoch : Nat
  activeEndpoint : Option String
  lastSyncedEndpoint : Option String
  since : Nat
  entries : List LocalEntry
  shareCacheNonEmpty : Bool
  deriving DecidableEq, Repr

def resetEntryForSwitch (e : LocalEntry) : LocalEntry :=
  { e with baseRev := none, dirty := if e.hasValue then true else e.dirty }

def applyEndpointMigration (st : SyncState) (nextEndpoint : Option String) : SyncState :=
  { epoch := st.epoch + 1
    activeEndpoint := nextEndpoint
    lastSyncedEndpoint := nextEndpoint
    since := 0
    entries := st.entries.map resetEntryForSwitch
    shareCacheNonEmpty := false }

/-- User or settings changes the active sync endpoint. -/
def setEndpoint (st : SyncState) (nextEndpoint : Option String) : SyncState :=
  if nextEndpoint == st.activeEndpoint then st
  else applyEndpointMigration st nextEndpoint

/-- Startup / pre-sync reconciliation between `activeEndpoint` and the
    persisted `lastSyncedEndpoint` for this account. -/
def reconcileEndpoint (st : SyncState) : SyncState :=
  match st.lastSyncedEndpoint with
  | none => { st with lastSyncedEndpoint := st.activeEndpoint }
  | some prev =>
      if some prev == st.activeEndpoint then st
      else applyEndpointMigration st st.activeEndpoint

/-- Guard applied before accepting an in-flight `/sync` or `/share` reply. -/
def acceptReply (st : SyncState) (reqEpoch : Nat) (reqEndpoint : String) : Bool :=
  reqEpoch == st.epoch && st.activeEndpoint == some reqEndpoint

theorem switch_same_endpoint_idempotent (st : SyncState) :
    setEndpoint st st.activeEndpoint = st := by
  simp [setEndpoint]

theorem switch_bumps_epoch (st : SyncState) (next : Option String)
    (h : next ≠ st.activeEndpoint) :
    (setEndpoint st next).epoch = st.epoch + 1 ∧ st.epoch < (setEndpoint st next).epoch := by
  have hbeq : (next == st.activeEndpoint) = false := beq_false_of_ne h
  simp [setEndpoint, hbeq, applyEndpointMigration]

theorem switch_resets_since (st : SyncState) (next : Option String)
    (h : next ≠ st.activeEndpoint) :
    (setEndpoint st next).since = 0 := by
  have hbeq : (next == st.activeEndpoint) = false := beq_false_of_ne h
  simp [setEndpoint, hbeq, applyEndpointMigration]

theorem switch_drops_all_bases (st : SyncState) (next : Option String)
    (h : next ≠ st.activeEndpoint) :
    ∀ e ∈ (setEndpoint st next).entries, e.baseRev = none := by
  have hbeq : (next == st.activeEndpoint) = false := beq_false_of_ne h
  simp [setEndpoint, hbeq, applyEndpointMigration, resetEntryForSwitch]

theorem switch_marks_existing_keys_dirty (st : SyncState) (next : Option String)
    (h : next ≠ st.activeEndpoint) :
    ∀ e ∈ (setEndpoint st next).entries, e.hasValue = true → e.dirty = true := by
  have hbeq : (next == st.activeEndpoint) = false := beq_false_of_ne h
  intro e he hval
  simp [setEndpoint, hbeq, applyEndpointMigration, resetEntryForSwitch] at he
  rcases he with ⟨orig, _, rfl⟩
  simp at hval
  simp [hval]

theorem switch_clears_share_cache (st : SyncState) (next : Option String)
    (h : next ≠ st.activeEndpoint) :
    (setEndpoint st next).shareCacheNonEmpty = false := by
  have hbeq : (next == st.activeEndpoint) = false := beq_false_of_ne h
  simp [setEndpoint, hbeq, applyEndpointMigration]

theorem switch_rejects_inflight_reply (st : SyncState) (next : Option String)
    (reqEndpoint : String) (h : next ≠ st.activeEndpoint) :
    acceptReply (setEndpoint st next) st.epoch reqEndpoint = false := by
  have hbeq : (next == st.activeEndpoint) = false := beq_false_of_ne h
  have hne : st.epoch ≠ st.epoch + 1 := Nat.ne_of_lt (Nat.lt_succ_self st.epoch)
  simp [acceptReply, setEndpoint, hbeq, applyEndpointMigration, beq_false_of_ne hne]

theorem reconcile_mismatch_migrates (st : SyncState) (prev : String)
    (hlast : st.lastSyncedEndpoint = some prev)
    (hdiff : some prev ≠ st.activeEndpoint) :
    let st' := reconcileEndpoint st
    st'.epoch = st.epoch + 1 ∧
    st'.since = 0 ∧
    st'.shareCacheNonEmpty = false ∧
    st'.lastSyncedEndpoint = st.activeEndpoint ∧
    (∀ e ∈ st'.entries, e.baseRev = none) ∧
    (∀ e ∈ st'.entries, e.hasValue = true → e.dirty = true) := by
  have hbeq : (some prev == st.activeEndpoint) = false := beq_false_of_ne hdiff
  simp only [reconcileEndpoint, hlast, hbeq, applyEndpointMigration]
  refine ⟨rfl, rfl, rfl, rfl, ?_, ?_⟩
  · intro e he
    simp [resetEntryForSwitch] at he
    rcases he with ⟨orig, _, rfl⟩
    rfl
  · intro e he hval
    simp [resetEntryForSwitch] at he
    rcases he with ⟨orig, _, rfl⟩
    simp at hval
    simp [hval]

theorem reconcile_legacy_pinned_preserves_since (st : SyncState)
    (hlast : st.lastSyncedEndpoint = none) :
    let st' := reconcileEndpoint st
    st'.since = st.since ∧
    st'.entries = st.entries ∧
    st'.epoch = st.epoch ∧
    st'.lastSyncedEndpoint = st.activeEndpoint := by
  simp [reconcileEndpoint, hlast]

-- ---------------------------------------------------------------------------
-- 3. Vault-gated CREDENTIAL_KEYS upload invariant
-- ---------------------------------------------------------------------------

structure SettingField where
  name : String
  isCredential : Bool
  encrypted : Bool
  deriving DecidableEq, Repr

structure VaultSyncState where
  vaultEnabled : Bool
  settingsDirty : Bool
  fields : List SettingField
  deriving DecidableEq, Repr

/-- Prepare outbound `settings` fields for `/sync`:
    - When vault is disabled, omit `CREDENTIAL_KEYS` so plaintext secrets never leave
      the device while ordinary settings still sync.
    - When vault is enabled, encrypt all credential fields. -/
def outboundSettings (vaultEnabled : Bool) (fields : List SettingField) : List SettingField :=
  if vaultEnabled then
    fields.map fun f => if f.isCredential then { f with encrypted := true } else f
  else
    fields.filter fun f => !f.isCredential

/-- Enabling vault immediately marks `settings` dirty so previously skipped API
    keys upload encrypted on the next sync. -/
def enableVault (vs : VaultSyncState) : VaultSyncState :=
  { vs with vaultEnabled := true, settingsDirty := true }

theorem no_vault_omits_credentials (fields : List SettingField) :
    ∀ f ∈ outboundSettings false fields, f.isCredential = false := by
  intro f hf
  simp [outboundSettings] at hf
  exact hf.2

theorem no_vault_preserves_ordinary (fields : List SettingField) (f : SettingField)
    (hmem : f ∈ fields) (hord : f.isCredential = false) :
    f ∈ outboundSettings false fields := by
  simp [outboundSettings, hmem, hord]

theorem enable_vault_marks_dirty_and_encrypts (vs : VaultSyncState) :
    let vs' := enableVault vs
    vs'.vaultEnabled = true ∧
    vs'.settingsDirty = true ∧
    (∀ f ∈ outboundSettings vs'.vaultEnabled vs'.fields, f.isCredential = true → f.encrypted = true) := by
  refine ⟨rfl, rfl, ?_⟩
  intro f hf hcred
  simp [enableVault, outboundSettings] at hf
  rcases hf with ⟨orig, _, rfl⟩
  by_cases hc : orig.isCredential = true
  · simp [hc]
  · simp [hc] at hcred

end Vera.SyncEndpoint
