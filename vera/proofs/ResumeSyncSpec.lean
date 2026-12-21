/-
  Foreground Resume Sync Formal Specification & Invariant Proofs (`vera/proofs/ResumeSyncSpec.lean`)

  Formalizes the consolidated `coreHub.resumeSync` state machine (`vera/bridge/core-hub.js`):
  1. Per-profile 30 s cooldown keyed on `(accountId, viewerId, stremioId)`.
  2. Signed-out, unsettled-profile, not-ready, and in-flight dedup guards.
  3. Account-switch & sign-out cooldown reset (via CoreEvent, account change, or signed-out observation).
  4. Offline `PullNotifications` skip (5 Ctx actions online, 4 offline).
  5. Pre-throttle Continue Watching repush (`veraRepush(["continue_watching_preview"])`) and
     non-iOS `Err` StreamingServer reload (`!window.__dxbiIos`).
  6. `online` reconnect 10 s flap throttle that bypasses the 30 s per-profile cooldown
     (fixing the stale-map bug where a reconnect 10-29 s after an offline freshen was skipped)
     while still enforcing signed-out, unsettled, and online-still-true checks.
  7. Unbypassable `safeResumeSync` public wrapper contract (strips caller options).
-/

namespace ResumeSyncSpec

def DEFAULT_COOLDOWN_MS : Nat := 30000
def RECONNECT_FLAP_MS : Nat := 10000

inductive CtxAction where
  | PullAddonsFromAPI
  | PullUserFromAPI
  | SyncLibraryWithAPI
  | PullNotifications
  | RemoteConfig
  deriving DecidableEq, Repr

def CORE_RESUME_SYNC_ACTIONS : List CtxAction :=
  [ .PullAddonsFromAPI
  , .PullUserFromAPI
  , .SyncLibraryWithAPI
  , .PullNotifications
  , .RemoteConfig
  ]

structure ProfileKey where
  accountId : Nat
  viewerId : Nat
  stremioId : Nat
  deriving DecidableEq, Repr

inductive SkipReason where
  | notReady
  | inFlight
  | signedOut
  | unsettled
  | rateLimited
  deriving DecidableEq, Repr

structure SyncState where
  lastSyncByProfile : List (ProfileKey × Nat)
  lastSyncAt : Option Nat
  lastAccountId : Option Nat
  resetEpoch : Nat
  inFlight : Bool
  pendingForcedEpoch : Option Nat
  onlineTimerAt : Option Nat
  deriving DecidableEq, Repr

def SyncState.empty : SyncState :=
  { lastSyncByProfile := []
  , lastSyncAt := none
  , lastAccountId := none
  , resetEpoch := 0
  , inFlight := false
  , pendingForcedEpoch := none
  , onlineTimerAt := none
  }

def lookupProfile (m : List (ProfileKey × Nat)) (k : ProfileKey) : Option Nat :=
  match m with
  | [] => none
  | (k', t) :: rest => if k' == k then some t else lookupProfile rest k

def setProfile (m : List (ProfileKey × Nat)) (k : ProfileKey) (t : Nat) : List (ProfileKey × Nat) :=
  (k, t) :: m.filter (fun p => p.1 != k)

@[simp] theorem lookupProfile_nil (k : ProfileKey) :
    lookupProfile [] k = none := rfl

theorem lookupProfile_setProfile_same (m : List (ProfileKey × Nat)) (k : ProfileKey) (t : Nat) :
    lookupProfile (setProfile m k t) k = some t := by
  simp [setProfile, lookupProfile]

theorem lookupProfile_filter_ne (m : List (ProfileKey × Nat)) (k1 k2 : ProfileKey) (hne : k2 ≠ k1) :
    lookupProfile (m.filter (fun p => p.1 != k1)) k2 = lookupProfile m k2 := by
  induction m with
  | nil => rfl
  | cons hd tl ih =>
    rcases hd with ⟨k', t'⟩
    by_cases h1 : k' = k1
    · subst h1
      have hne' : (k' == k2) = false := beq_false_of_ne (Ne.symm hne)
      simp [List.filter, lookupProfile, hne', ih]
    · have hneq : (k' != k1) = true := by
        simp [bne, h1]
      simp only [List.filter, hneq, lookupProfile]
      by_cases h2 : k' = k2
      · subst h2; simp
      · have h2f : (k' == k2) = false := beq_false_of_ne h2
        simp [h2f, ih]

theorem lookupProfile_setProfile_ne (m : List (ProfileKey × Nat)) (k1 k2 : ProfileKey) (t : Nat)
    (hne : k2 ≠ k1) :
    lookupProfile (setProfile m k1 t) k2 = lookupProfile m k2 := by
  have hne' : (k1 == k2) = false := beq_false_of_ne (Ne.symm hne)
  simp only [setProfile, lookupProfile, hne']
  exact lookupProfile_filter_ne m k1 k2 hne

structure ResumeEnv where
  coreReady : Bool
  signedIn : Bool
  profileSettled : Bool
  key : ProfileKey
  online : Bool
  isIos : Bool
  serverErr : Bool
  now : Nat
  deriving DecidableEq, Repr

structure ResumeOpts where
  minIntervalMs : Nat := DEFAULT_COOLDOWN_MS
  bypassCooldown : Bool := false
  deriving DecidableEq, Repr

structure ResumeOutcome where
  repushRan : Bool
  skipped : Option SkipReason
  dispatched : List CtxAction
  serverReloaded : Bool
  librarySyncNoted : Bool
  nextState : SyncState
  deriving DecidableEq, Repr

/-- Clear all cooldown tracking, increment `resetEpoch`, clear queued forced reconnect, and cancel reconnect timer. -/
def resetCooldowns (s : SyncState) : SyncState :=
  { s with
    lastSyncByProfile := []
    lastSyncAt := none
    lastAccountId := none
    resetEpoch := s.resetEpoch + 1
    pendingForcedEpoch := none
    onlineTimerAt := none
  }

/-- Actions dispatched for a given online flag (5 online, 4 offline without `PullNotifications`). -/
def actionsForOnline (online : Bool) : List CtxAction :=
  if online then
    CORE_RESUME_SYNC_ACTIONS
  else
    CORE_RESUME_SYNC_ACTIONS.filter (fun a => a != CtxAction.PullNotifications)

/-- One step of `coreHub.resumeSync`. -/
def stepResumeSync (s : SyncState) (env : ResumeEnv) (opts : ResumeOpts := {}) : ResumeOutcome :=
  -- Continue Watching repush always runs before cooldown/throttle checks.
  let repush := true
  if !env.coreReady then
    { repushRan := repush, skipped := some .notReady, dispatched := [], serverReloaded := false, librarySyncNoted := false, nextState := s }
  else if s.inFlight then
    let nextS := if opts.bypassCooldown then { s with pendingForcedEpoch := some s.resetEpoch } else s
    { repushRan := repush, skipped := some .inFlight, dispatched := [], serverReloaded := false, librarySyncNoted := false, nextState := nextS }
  else if !env.signedIn then
    { repushRan := repush, skipped := some .signedOut, dispatched := [], serverReloaded := false, librarySyncNoted := false, nextState := resetCooldowns s }
  else if !env.profileSettled then
    { repushRan := repush, skipped := some .unsettled, dispatched := [], serverReloaded := false, librarySyncNoted := false, nextState := s }
  else
    -- If account changed since last sync, clear stale cooldowns before checking per-profile throttle.
    let base :=
      match s.lastAccountId with
      | some prevAcc => if prevAcc != env.key.accountId then resetCooldowns s else s
      | none => s
    let throttled :=
      if opts.bypassCooldown then
        false
      else
        match lookupProfile base.lastSyncByProfile env.key with
        | some lastAt => env.now < lastAt + opts.minIntervalMs
        | none => false
    if throttled then
      { repushRan := repush, skipped := some .rateLimited, dispatched := [], serverReloaded := false, librarySyncNoted := false, nextState := base }
    else
      let actions := actionsForOnline env.online
      let reload := !env.isIos && env.serverErr
      let noted := actions.contains CtxAction.SyncLibraryWithAPI
      let next : SyncState :=
        { base with
          lastSyncByProfile := setProfile base.lastSyncByProfile env.key env.now
          lastSyncAt := some env.now
          lastAccountId := some env.key.accountId
        }
      { repushRan := repush, skipped := none, dispatched := actions, serverReloaded := reload, librarySyncNoted := noted, nextState := next }

/-- Public `safeResumeSync` wrapper: ignores any caller-supplied options. -/
def safeResumeSync (s : SyncState) (env : ResumeEnv) (_callerOpts : ResumeOpts) : ResumeOutcome :=
  stepResumeSync s env { minIntervalMs := DEFAULT_COOLDOWN_MS, bypassCooldown := false }

inductive ReconnectOutcome where
  | ignoredAlreadyArmed (nextState : SyncState)
  | deferred (fireAt : Nat) (nextState : SyncState)
  | skippedOffline (nextState : SyncState)
  | ran (res : ResumeOutcome)
  deriving DecidableEq, Repr

/-- `online` event handler inside `coreHub`. -/
def onOnlineEvent (s : SyncState) (env : ResumeEnv) : ReconnectOutcome :=
  match s.onlineTimerAt with
  | some _ => .ignoredAlreadyArmed s
  | none =>
    match s.lastSyncAt with
    | some lastAt =>
      if env.now < lastAt + RECONNECT_FLAP_MS then
        let fireAt := lastAt + RECONNECT_FLAP_MS
        .deferred fireAt { s with onlineTimerAt := some fireAt }
      else if !env.online then
        .skippedOffline s
      else
        .ran (stepResumeSync s env { minIntervalMs := DEFAULT_COOLDOWN_MS, bypassCooldown := true })
    | none =>
      if !env.online then
        .skippedOffline s
      else
        .ran (stepResumeSync s env { minIntervalMs := DEFAULT_COOLDOWN_MS, bypassCooldown := true })

/-- Timer callback when a deferred `online` reconnect fires. -/
def onOnlineTimerFire (s : SyncState) (env : ResumeEnv) : ReconnectOutcome :=
  let cleared := { s with onlineTimerAt := none }
  if !env.online then
    .skippedOffline cleared
  else
    match cleared.lastSyncAt with
    | some lastAt =>
      if env.now < lastAt + RECONNECT_FLAP_MS then
        let fireAt := lastAt + RECONNECT_FLAP_MS
        .deferred fireAt { cleared with onlineTimerAt := some fireAt }
      else
        .ran (stepResumeSync cleared env { minIntervalMs := DEFAULT_COOLDOWN_MS, bypassCooldown := true })
    | none =>
      .ran (stepResumeSync cleared env { minIntervalMs := DEFAULT_COOLDOWN_MS, bypassCooldown := true })

/-- Guard checked by an in-flight run after `await getState("ctx")`: if `resetEpoch` advanced
    while it awaited, it aborts as `signedOut` without dispatching. -/
def completeInFlightCheck (s : SyncState) (runEpoch : Nat) : Option SkipReason :=
  if runEpoch != s.resetEpoch then some .signedOut else none

/-- Transition when an in-flight run settles (regardless of `_failed` outcome flag):
    if a forced reconnect was queued for the current `resetEpoch` and the device is online,
    immediately execute the forced sync; otherwise stay idle. -/
def finishInFlight (s : SyncState) (env : ResumeEnv) (_failed : Bool := false) : Option ResumeOutcome :=
  let idle := { s with inFlight := false, pendingForcedEpoch := none }
  match s.pendingForcedEpoch with
  | some qEpoch =>
    if qEpoch == s.resetEpoch && env.online then
      some (stepResumeSync idle env { minIntervalMs := DEFAULT_COOLDOWN_MS, bypassCooldown := true })
    else
      none
  | none => none

/-! ## Core Invariant Proofs -/

/-- 1. Continue Watching repush ALWAYS runs, even when rate-limited or skipped. -/
theorem repush_always_runs (s : SyncState) (env : ResumeEnv) (opts : ResumeOpts) :
    (stepResumeSync s env opts).repushRan = true := by
  unfold stepResumeSync
  cases h1 : env.coreReady <;> simp
  cases h2 : s.inFlight <;> simp
  cases h3 : env.signedIn <;> simp
  cases h4 : env.profileSettled <;> simp
  split <;> split <;> rfl

/-- 2. Signed-out never dispatches any Ctx action and clears cooldown state. -/
theorem signed_out_no_dispatch_and_clears (s : SyncState) (env : ResumeEnv) (opts : ResumeOpts)
    (hReady : env.coreReady = true) (hNotInFlight : s.inFlight = false) (hOut : env.signedIn = false) :
    let r := stepResumeSync s env opts
    r.skipped = some .signedOut ∧ r.dispatched = [] ∧ r.serverReloaded = false ∧
    r.nextState.lastSyncByProfile = [] ∧ r.nextState.lastSyncAt = none := by
  simp [stepResumeSync, resetCooldowns, hReady, hNotInFlight, hOut]

/-- 3. Unsettled profile never dispatches any Ctx action and preserves state. -/
theorem unsettled_no_dispatch (s : SyncState) (env : ResumeEnv) (opts : ResumeOpts)
    (hReady : env.coreReady = true) (hNotInFlight : s.inFlight = false)
    (hIn : env.signedIn = true) (hUnsettled : env.profileSettled = false) :
    let r := stepResumeSync s env opts
    r.skipped = some .unsettled ∧ r.dispatched = [] ∧ r.nextState = s := by
  simp [stepResumeSync, hReady, hNotInFlight, hIn, hUnsettled]

/-- 4. In-flight dedup dispatches nothing new. -/
theorem inflight_dedup (s : SyncState) (env : ResumeEnv) (opts : ResumeOpts)
    (hReady : env.coreReady = true) (hInFlight : s.inFlight = true) :
    let r := stepResumeSync s env opts
    r.skipped = some .inFlight ∧ r.dispatched = [] := by
  simp [stepResumeSync, hReady, hInFlight]

/-- 5. Online dispatches all 5 actions; offline dispatches 4 and omits `PullNotifications`. -/
theorem online_dispatches_five :
    (actionsForOnline true).length = 5 ∧ (actionsForOnline true).contains .PullNotifications = true := by
  decide

theorem offline_dispatches_four_without_notifications :
    (actionsForOnline false).length = 4 ∧
    (actionsForOnline false).contains .PullNotifications = false ∧
    (actionsForOnline false).contains .SyncLibraryWithAPI = true := by
  decide

/-- 6. iOS NEVER triggers StreamingServer/Reload even when `serverErr = true`. -/
theorem ios_never_reloads_server (s : SyncState) (env : ResumeEnv) (opts : ResumeOpts)
    (hIos : env.isIos = true) :
    (stepResumeSync s env opts).serverReloaded = false := by
  unfold stepResumeSync
  cases h1 : env.coreReady <;> simp
  cases h2 : s.inFlight <;> simp
  cases h3 : env.signedIn <;> simp
  cases h4 : env.profileSettled <;> simp
  split <;> split <;> simp [hIos]

/-- 7. Same profile within 30 s is rate-limited; `safeResumeSync` cannot be bypassed by caller options. -/
theorem safe_resume_unbypassable_cooldown (s : SyncState) (env1 env2 : ResumeEnv) (callerOpts : ResumeOpts)
    (hReady1 : env1.coreReady = true) (hIn1 : env1.signedIn = true) (hSet1 : env1.profileSettled = true)
    (hNotInFlight : s.inFlight = false) (hNoPrev : lookupProfile s.lastSyncByProfile env1.key = none)
    (hSameAccOrNone : s.lastAccountId = none ∨ s.lastAccountId = some env1.key.accountId)
    (hReady2 : env2.coreReady = true) (hIn2 : env2.signedIn = true) (hSet2 : env2.profileSettled = true)
    (hSameKey : env2.key = env1.key)
    (hWithin : env2.now < env1.now + DEFAULT_COOLDOWN_MS) :
    let r1 := safeResumeSync s env1 callerOpts
    let r2 := safeResumeSync r1.nextState env2 callerOpts
    r1.skipped = none ∧ r2.skipped = some .rateLimited ∧ r2.dispatched = [] := by
  have hBase1 :
      (match s.lastAccountId with
        | some prevAcc => if prevAcc != env1.key.accountId then resetCooldowns s else s
        | none => s) = s := by
    rcases hSameAccOrNone with h | h <;> simp [h]
  simp only [safeResumeSync, stepResumeSync, hReady1, hNotInFlight, hIn1, hSet1, hBase1, hNoPrev,
    hReady2, hIn2, hSet2, hSameKey, Bool.not_true, Bool.false_eq_true, ↓reduceIte, bne_self_eq_false,
    lookupProfile_setProfile_same, hWithin, decide_true, and_self]

/-- 8. Switching to a different profile within 30 s immediately dispatches (per-profile cooldown). -/
theorem profile_switch_syncs_immediately (env1 env2 : ResumeEnv)
    (hReady1 : env1.coreReady = true) (hIn1 : env1.signedIn = true) (hSet1 : env1.profileSettled = true)
    (hReady2 : env2.coreReady = true) (hIn2 : env2.signedIn = true) (hSet2 : env2.profileSettled = true)
    (hSameAcc : env2.key.accountId = env1.key.accountId)
    (hDiffKey : env2.key ≠ env1.key) :
    let r1 := stepResumeSync SyncState.empty env1
    let r2 := stepResumeSync r1.nextState env2
    r1.skipped = none ∧ r2.skipped = none ∧ r2.dispatched = actionsForOnline env2.online := by
  have hLook : lookupProfile (setProfile [] env1.key env1.now) env2.key = none := by
    rw [lookupProfile_setProfile_ne [] env1.key env2.key env1.now hDiffKey]
    rfl
  simp [stepResumeSync, SyncState.empty, hReady1, hIn1, hSet1, hReady2, hIn2, hSet2, hSameAcc, hLook]

/-- 9. Account switch clears cooldowns so the new account syncs immediately even within 30 s. -/
theorem account_switch_syncs_immediately (env1 env2 : ResumeEnv)
    (hReady1 : env1.coreReady = true) (hIn1 : env1.signedIn = true) (hSet1 : env1.profileSettled = true)
    (hReady2 : env2.coreReady = true) (hIn2 : env2.signedIn = true) (hSet2 : env2.profileSettled = true)
    (hDiffAcc : env1.key.accountId ≠ env2.key.accountId) :
    let r1 := stepResumeSync SyncState.empty env1
    let r2 := stepResumeSync r1.nextState env2
    r1.skipped = none ∧ r2.skipped = none ∧ r2.dispatched = actionsForOnline env2.online := by
  have hBne : (env1.key.accountId != env2.key.accountId) = true := by
    simp [bne, hDiffAcc]
  simp [stepResumeSync, SyncState.empty, resetCooldowns, hReady1, hIn1, hSet1, hReady2, hIn2, hSet2, hBne]

/-- 10. Online reconnect 10-29 s after an offline freshen dispatches all 5 online actions
    (fixes the stale `freshenByProfile` skip bug). -/
theorem online_reconnect_after_offline_dispatches (envOff envOn : ResumeEnv)
    (hReady1 : envOff.coreReady = true) (hIn1 : envOff.signedIn = true) (hSet1 : envOff.profileSettled = true)
    (hOff : envOff.online = false)
    (hReady2 : envOn.coreReady = true) (hIn2 : envOn.signedIn = true) (hSet2 : envOn.profileSettled = true)
    (hOn : envOn.online = true)
    (hSameKey : envOn.key = envOff.key)
    (hPastFlap : envOff.now + RECONNECT_FLAP_MS ≤ envOn.now) :
    let rOff := stepResumeSync SyncState.empty envOff
    match onOnlineEvent rOff.nextState envOn with
    | .ran rOn => rOn.skipped = none ∧ rOn.dispatched.length = 5 ∧ rOn.dispatched.contains .PullNotifications = true
    | _ => False := by
  have hNotLt : ¬ (envOn.now < envOff.now + RECONNECT_FLAP_MS) := Nat.not_lt.mpr hPastFlap
  simp [stepResumeSync, SyncState.empty, onOnlineEvent, hReady1, hIn1, hSet1, hOff,
    hReady2, hIn2, hSet2, hOn, hSameKey, hNotLt]
  decide

/-- 11. Online reconnect < 10 s after a sync defers to `lastSyncAt + 10_000` without flapping. -/
theorem online_reconnect_flapping_defers (env1 envOn : ResumeEnv)
    (hReady1 : env1.coreReady = true) (hIn1 : env1.signedIn = true) (hSet1 : env1.profileSettled = true)
    (hTooSoon : envOn.now < env1.now + RECONNECT_FLAP_MS) :
    let r1 := stepResumeSync SyncState.empty env1
    match onOnlineEvent r1.nextState envOn with
    | .deferred fireAt nextS => fireAt = env1.now + RECONNECT_FLAP_MS ∧ nextS.onlineTimerAt = some fireAt
    | _ => False := by
  simp [stepResumeSync, SyncState.empty, onOnlineEvent, hReady1, hIn1, hSet1, hTooSoon]

/-- 12. A forced reconnect arriving while a non-forced run is in-flight queues `pendingForcedEpoch`
    and executes all 5 online actions as soon as the in-flight run settles — even if that run rejected/threw. -/
theorem forced_during_inflight_runs_after_settle (s : SyncState) (envDuring envAfter : ResumeEnv) (failed : Bool)
    (hInFlight : s.inFlight = true)
    (hReady1 : envDuring.coreReady = true)
    (hReady2 : envAfter.coreReady = true) (hIn2 : envAfter.signedIn = true)
    (hSet2 : envAfter.profileSettled = true) (hOn2 : envAfter.online = true) :
    let rDuring := stepResumeSync s envDuring { minIntervalMs := DEFAULT_COOLDOWN_MS, bypassCooldown := true }
    rDuring.nextState.pendingForcedEpoch = some s.resetEpoch ∧
    match finishInFlight rDuring.nextState envAfter failed with
    | some rAfter => rAfter.skipped = none ∧ rAfter.dispatched.length = 5 ∧ rAfter.dispatched.contains .PullNotifications = true
    | none => False := by
  simp only [stepResumeSync, finishInFlight, hInFlight, hReady1, hReady2, hIn2, hSet2, hOn2,
    Bool.not_true, Bool.false_eq_true, ↓reduceIte, beq_self_eq_true, Bool.and_true]
  constructor
  · trivial
  · decide

/-- 13. Account reset / logout increments `resetEpoch`, clears queued forced reconnect, and cancels
    any in-flight run captured under the old epoch. -/
theorem reset_clears_pending_forced_and_cancels_old_epoch (s : SyncState) (envAfter : ResumeEnv) (failed : Bool) :
    (resetCooldowns s).pendingForcedEpoch = none ∧
    finishInFlight (resetCooldowns s) envAfter failed = none ∧
    completeInFlightCheck (resetCooldowns s) s.resetEpoch = some .signedOut := by
  have hbne : (s.resetEpoch != s.resetEpoch + 1) = true := by simp [bne]
  simp [resetCooldowns, finishInFlight, completeInFlightCheck, hbne]

/-- 14. Re-queueing a forced reconnect AFTER a reset while an old run is still in-flight
    captures the new `resetEpoch` and runs all 5 online actions once the old run settles. -/
theorem requeue_after_reset_before_settle_runs (s : SyncState) (envDuring envAfter : ResumeEnv) (failed : Bool)
    (hInFlight : s.inFlight = true)
    (hReady1 : envDuring.coreReady = true)
    (hReady2 : envAfter.coreReady = true) (hIn2 : envAfter.signedIn = true)
    (hSet2 : envAfter.profileSettled = true) (hOn2 : envAfter.online = true) :
    let sReset := resetCooldowns s
    let rNew := stepResumeSync sReset envDuring { minIntervalMs := DEFAULT_COOLDOWN_MS, bypassCooldown := true }
    rNew.nextState.pendingForcedEpoch = some (s.resetEpoch + 1) ∧
    match finishInFlight rNew.nextState envAfter failed with
    | some rAfter => rAfter.skipped = none ∧ rAfter.dispatched.length = 5 ∧ rAfter.dispatched.contains .PullNotifications = true
    | none => False := by
  simp only [resetCooldowns, stepResumeSync, finishInFlight, hInFlight, hReady1, hReady2, hIn2, hSet2, hOn2,
    Bool.not_true, Bool.false_eq_true, ↓reduceIte, beq_self_eq_true, Bool.and_true]
  constructor
  · trivial
  · decide

end ResumeSyncSpec
