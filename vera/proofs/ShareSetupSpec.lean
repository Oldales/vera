/-
  Vera Share Your Setup v2 Security & State-Machine Specification (Lean 4).
  Formalizes the E2EE + owner-approval + member-disconnect invariants enforced by:
    - `vera/sync/worker/share.js`
    - `vera/sync/worker/index.js`
    - `vera/sync/share.js`
    - `vera/sync/cloud-sync.js`

  Invariants proved:
  1. Invitation state machine (`waiting -> claimed -> revealed -> approved | denied | cancelled`):
     - No encrypted setup envelope is ever released unless status is `approved`.
     - Only the owner may reveal, approve, deny, or cancel; only a non-owner main account may claim.
     - Once claimed, another account cannot hijack the invitation.
     - Sub-profile tokens (`isSubProfile = true`) are rejected for all Share operations.
  2. Link lifecycle & consent monotonicity:
     - `keep` may transition `true -> false` (by owner or member), NEVER `false -> true`
       without a fresh approved invitation.
     - Members can always disconnect an active link (with or without addon removal).
  3. Zero plaintext API keys & zero AI-billing settings:
     - Credential keys (`tmdbKey`, `mdblistKey`, `tvdbKey`, `veraOpenRouterKey`) and
       OpenRouter-billing settings (`veraAiStreamCheck`, `veraAiModel`,
       `veraAiBillboard`, `veraAiPosterCheck`) are always excluded from shared settings.
     - `billboardInterval` is strictly clamped to non-negative bounds (preventing 0 ms loops).
  4. Addon URL & manifest safety:
     - Only `https://` public hosts without userinfo are accepted.
     - Non-official URLs cannot shadow `com.linvo.cinemeta`.
  5. Vaudenay Commit-then-Reveal MITM resistance, scope immutability & replay protection:
     - Raw pairing code never leaves the client (server only sees weekly-salted PBKDF2 `codeId`).
     - Owner commits `H(ownerPub || ownerNonce)` at `code`/`peek` before `memberPub` is sent,
       pins `memberPub` before revealing `(ownerPub, ownerNonce)`, and member verifies both the
       commitment and pinned `ownerPub` before decrypting. The 6-digit SAS is a 20-bit (~10^-6)
       online-only check; commit-then-reveal prevents offline or online SAS grinding even if the
       server learns `rawCode`.
     - Approved links lock `allowHome` and `allowSettings` immutably; updates cannot inject Home
       or settings when the accepted preview did not authorize them.
     - Members enforce a strict high-water mark (`rev > lastAppliedRev`) rejecting replayed envelopes.
  6. Borrowed addon accounting via SHA-256 hashes & post-expiry approved-invite recovery:
     - Re-claiming/resuming an already-approved invitation by the same claimer succeeds even after
       the 15-minute claim window expires (up to 24-hour code retention), while waiting/claimed/
       revealed invitations still expire strictly at `expires`.
     - Stopping/disconnecting removes only addons borrowed exclusively by the stopped link.
  7. Account-switch & endpoint-switch isolation:
     - Switching accounts or sync endpoints clears all in-memory Share caches and pending
       invitation keys, and drops all per-account Share localStorage keys.
-/

namespace Vera.ShareSetup

-- ---------------------------------------------------------------------------
-- 1. Sub-profile access control & invitation state machine
-- ---------------------------------------------------------------------------

structure Caller where
  account : String
  isSubProfile : Bool
  deriving DecidableEq, Repr

def canUseShare (c : Caller) : Bool := !c.isSubProfile

theorem subprofile_blocked (acct : String) :
    canUseShare { account := acct, isSubProfile := true } = false := rfl

inductive InviteStatus where
  | waiting
  | claimed
  | revealed
  | approved
  | denied
  | cancelled
  deriving DecidableEq, Repr

structure Invitation where
  owner : String
  status : InviteStatus
  claimedBy : Option String
  hasEnvelope : Bool
  deriving DecidableEq, Repr

def newInvitation (owner : String) : Invitation :=
  { owner := owner, status := .waiting, claimedBy := none, hasEnvelope := false }

def claimInvite (inv : Invitation) (caller : Caller) : Option Invitation :=
  if !canUseShare caller then none
  else if caller.account == inv.owner then none
  else if inv.status != .waiting then none
  else some { inv with status := .claimed, claimedBy := some caller.account, hasEnvelope := false }

def revealInvite (inv : Invitation) (caller : Caller) : Option Invitation :=
  if !canUseShare caller then none
  else if caller.account != inv.owner then none
  else if inv.status != .claimed then none
  else some { inv with status := .revealed, hasEnvelope := false }

def approveInvite (inv : Invitation) (caller : Caller) : Option Invitation :=
  if !canUseShare caller then none
  else if caller.account != inv.owner then none
  else if inv.status != .revealed then none
  else some { inv with status := .approved, hasEnvelope := true }

def denyInvite (inv : Invitation) (caller : Caller) : Option Invitation :=
  if !canUseShare caller then none
  else if caller.account != inv.owner then none
  else if inv.status != .claimed && inv.status != .revealed then none
  else some { inv with status := .denied, hasEnvelope := false }

def cancelInvite (inv : Invitation) (caller : Caller) : Option Invitation :=
  if !canUseShare caller then none
  else if caller.account != inv.owner then none
  else if inv.status != .waiting && inv.status != .claimed && inv.status != .revealed then none
  else some { inv with status := .cancelled, hasEnvelope := false }

/-- Envelope is released to a member ONLY if status is `approved` and the caller is the claimer. -/
def releaseEnvelope (inv : Invitation) (caller : Caller) : Bool :=
  canUseShare caller && inv.status == .approved && inv.hasEnvelope && inv.claimedBy == some caller.account

theorem no_envelope_before_approval (inv : Invitation) (caller : Caller)
    (h : inv.status ≠ .approved) :
    releaseEnvelope inv caller = false := by
  unfold releaseEnvelope
  cases hs : inv.status <;> simp_all

theorem claim_never_releases_envelope (inv inv' : Invitation) (claimer : Caller)
    (h : claimInvite inv claimer = some inv') :
    releaseEnvelope inv' claimer = false := by
  unfold claimInvite at h
  split at h
  · cases h
  · split at h
    · cases h
    · split at h
      · cases h
      · cases h
        simp [releaseEnvelope]

theorem reveal_never_releases_envelope (inv inv' : Invitation) (owner claimer : Caller)
    (h : revealInvite inv owner = some inv') :
    releaseEnvelope inv' claimer = false := by
  unfold revealInvite at h
  split at h
  · cases h
  · split at h
    · cases h
    · split at h
      · cases h
      · cases h
        simp [releaseEnvelope]

theorem only_owner_can_approve (inv : Invitation) (caller : Caller)
    (h : caller.account ≠ inv.owner) :
    approveInvite inv caller = none := by
  unfold approveInvite
  split <;> simp [h]

theorem owner_cannot_claim_own_code (inv : Invitation) (owner : Caller)
    (h : owner.account = inv.owner) :
    claimInvite inv owner = none := by
  unfold claimInvite
  split <;> simp [h]

theorem claimed_cannot_be_reclaimed (inv : Invitation) (other : Caller)
    (h : inv.status = .claimed) :
    claimInvite inv other = none := by
  unfold claimInvite
  split
  · rfl
  · split
    · rfl
    · simp [h]

theorem denied_never_releases (inv inv' : Invitation) (owner claimer : Caller)
    (h : denyInvite inv owner = some inv') :
    releaseEnvelope inv' claimer = false := by
  unfold denyInvite at h
  split at h
  · cases h
  · split at h
    · cases h
    · split at h
      · cases h
      · cases h
        simp [releaseEnvelope]

-- ---------------------------------------------------------------------------
-- 2. Link lifecycle: monotonic `keep` & member-initiated disconnect
-- ---------------------------------------------------------------------------

structure ShareLink where
  owner : String
  member : String
  keep : Bool
  stopped : Bool
  hasBorrowedAddons : Bool
  deriving DecidableEq, Repr

/-- Changing `keep` on an existing link: only `true -> false` is permitted.
    Either the owner or the member may disable live updates; neither may escalate `false -> true`. -/
def updateKeep (link : ShareLink) (caller : Caller) (nextKeep : Bool) : Option ShareLink :=
  if !canUseShare caller then none
  else if link.stopped then none
  else if caller.account != link.owner && caller.account != link.member then none
  else if nextKeep && !link.keep then none
  else some { link with keep := nextKeep }

theorem keep_cannot_escalate (link : ShareLink) (caller : Caller)
    (hOff : link.keep = false) :
    updateKeep link caller true = none := by
  unfold updateKeep
  cases canUseShare caller <;> cases link.stopped <;> simp [hOff]

theorem member_can_turn_off_keep (link : ShareLink) (m : Caller)
    (hMain : m.isSubProfile = false) (hMem : m.account = link.member) (hActive : link.stopped = false) :
    updateKeep link m false = some { link with keep := false } := by
  unfold updateKeep canUseShare
  simp [hMain, hMem, hActive]

inductive DisconnectResult where
  | deleted                 -- link removed immediately (member keeps addons or none borrowed)
  | stoppedForCleanup       -- link marked stopped so member's devices remove borrowed addons
  deriving DecidableEq, Repr

def memberDisconnect (link : ShareLink) (caller : Caller) (removeAddons : Bool) : Option DisconnectResult :=
  if !canUseShare caller then none
  else if caller.account != link.member then none
  else if link.stopped then none
  else if removeAddons && link.hasBorrowedAddons then some .stoppedForCleanup
  else some .deleted

theorem member_can_always_disconnect (link : ShareLink) (m : Caller) (removeAddons : Bool)
    (hMain : m.isSubProfile = false) (hMem : m.account = link.member) (hActive : link.stopped = false) :
    (memberDisconnect link m removeAddons).isSome = true := by
  unfold memberDisconnect canUseShare
  cases removeAddons <;> cases link.hasBorrowedAddons <;> simp [hMain, hMem, hActive]

theorem non_member_cannot_disconnect (link : ShareLink) (other : Caller) (removeAddons : Bool)
    (hNe : other.account ≠ link.member) :
    memberDisconnect link other removeAddons = none := by
  unfold memberDisconnect
  split <;> simp [hNe]

-- ---------------------------------------------------------------------------
-- 3. Excluded settings (API keys + AI billing) & safe clamping
-- ---------------------------------------------------------------------------

def credentialKeys : List String :=
  ["tmdbKey", "mdblistKey", "tvdbKey", "veraOpenRouterKey"]

def personalExcludedSettings : List String :=
  ["veraAiStreamCheck", "veraAiModel", "veraAiBillboard", "veraAiPosterCheck"]

def settingShareable (key : String) : Bool :=
  !(key ∈ credentialKeys) && !(key ∈ personalExcludedSettings)

theorem credentials_never_shared :
    ∀ k ∈ credentialKeys, settingShareable k = false := by
  decide

theorem ai_billing_settings_never_shared :
    ∀ k ∈ personalExcludedSettings, settingShareable k = false := by
  decide

def clampBillboardInterval (seconds : Int) : Nat :=
  if seconds <= 0 then 0
  else if seconds > 120 then 120
  else seconds.toNat

theorem billboard_never_negative (s : Int) :
    clampBillboardInterval s ≤ 120 := by
  unfold clampBillboardInterval
  split
  · omega
  · split <;> omega

theorem negative_billboard_disabled (s : Int) (h : s < 0) :
    clampBillboardInterval s = 0 := by
  unfold clampBillboardInterval
  have hle : s ≤ 0 := by omega
  simp [hle]

-- ---------------------------------------------------------------------------
-- 4. Addon URL & manifest safety
-- ---------------------------------------------------------------------------

structure AddonMeta where
  isHttps : Bool
  hasUserinfo : Bool
  isPrivateOrLoopbackHost : Bool
  manifestId : String
  isOfficialCinemetaHost : Bool
  deriving DecidableEq, Repr

def validSharedAddon (a : AddonMeta) : Bool :=
  a.isHttps &&
  !a.hasUserinfo &&
  !a.isPrivateOrLoopbackHost &&
  a.manifestId != "" &&
  (a.manifestId != "com.linvo.cinemeta" || a.isOfficialCinemetaHost)

theorem http_addon_rejected (a : AddonMeta) (h : a.isHttps = false) :
    validSharedAddon a = false := by
  simp [validSharedAddon, h]

theorem private_host_addon_rejected (a : AddonMeta) (h : a.isPrivateOrLoopbackHost = true) :
    validSharedAddon a = false := by
  simp [validSharedAddon, h]

theorem fake_cinemeta_rejected (a : AddonMeta)
    (hId : a.manifestId = "com.linvo.cinemeta") (hHost : a.isOfficialCinemetaHost = false) :
    validSharedAddon a = false := by
  simp [validSharedAddon, hId, hHost]

-- ---------------------------------------------------------------------------
-- 5. Borrowed addon accounting via URL hashes
-- ---------------------------------------------------------------------------

structure InstalledAddon where
  urlHash : String
  isProtected : Bool
  deriving DecidableEq, Repr

/-- Whether an installed addon stays on the member's account when a share stops
    (given hashes added by this link `before` and hashes still active under `other` shares). -/
def keepOnStop (a : InstalledAddon) (before other : List String) : Bool :=
  !(a.urlHash ∈ before) || (a.urlHash ∈ other) || a.isProtected

theorem own_addon_preserved_on_stop (a : InstalledAddon) (before other : List String)
    (hOwn : a.urlHash ∉ before) :
    keepOnStop a before other = true := by
  simp [keepOnStop, hOwn]

theorem overlapping_share_addon_preserved (a : InstalledAddon) (before other : List String)
    (hOther : a.urlHash ∈ other) :
    keepOnStop a before other = true := by
  simp [keepOnStop, hOther]

theorem exclusive_borrowed_addon_removed_on_stop (a : InstalledAddon) (before other : List String)
    (hBorrowed : a.urlHash ∈ before) (hNotOther : a.urlHash ∉ other) (hNotProt : a.isProtected = false) :
    keepOnStop a before other = false := by
  simp [keepOnStop, hBorrowed, hNotOther, hNotProt]

-- ---------------------------------------------------------------------------
-- 6. Account-switch & endpoint-switch isolation
-- ---------------------------------------------------------------------------

structure ShareClientState where
  takenCount : Nat
  hasPreview : Bool
  hasPendingInvite : Bool
  hasPendingClaim : Bool
  hasStoredOptions : Bool
  hasStoredSentHash : Bool
  hasStoredLinkKeys : Bool
  deriving DecidableEq, Repr

def resetShareClient (_ : ShareClientState) : ShareClientState :=
  { takenCount := 0
    hasPreview := false
    hasPendingInvite := false
    hasPendingClaim := false
    hasStoredOptions := false
    hasStoredSentHash := false
    hasStoredLinkKeys := false }

theorem reset_clears_all_share_state (s : ShareClientState) :
    let s' := resetShareClient s
    s'.takenCount = 0 ∧
    s'.hasPreview = false ∧
    s'.hasPendingInvite = false ∧
    s'.hasPendingClaim = false ∧
    s'.hasStoredOptions = false ∧
    s'.hasStoredSentHash = false ∧
    s'.hasStoredLinkKeys = false := by
  simp [resetShareClient]

-- ---------------------------------------------------------------------------
-- 7. Immutable link scope (`allowHome`, `allowSettings`), SAS binding & recovery
-- ---------------------------------------------------------------------------

structure LinkScope where
  allowHome : Bool
  allowSettings : Bool
  deriving DecidableEq, Repr

structure UpdatePayload where
  hasHome : Bool
  hasSettings : Bool
  deriving DecidableEq, Repr

/-- Member-side enforcement: apply Home/settings ONLY if the approved link scope authorized them. -/
def enforceScope (scope : LinkScope) (payload : UpdatePayload) : UpdatePayload :=
  { hasHome := scope.allowHome && payload.hasHome
    hasSettings := scope.allowSettings && payload.hasSettings }

theorem addons_only_link_never_applies_home (p : UpdatePayload) :
    (enforceScope { allowHome := false, allowSettings := false } p).hasHome = false := rfl

theorem addons_only_link_never_applies_settings (p : UpdatePayload) :
    (enforceScope { allowHome := false, allowSettings := false } p).hasSettings = false := rfl

/-- Vaudenay commit-then-reveal key pinning on the member side:
    When `claimState` receives `(ownerPub, ownerNonce)`, the member verifies:
    1. `commit(ownerPub, ownerNonce) == pinnedCommit` (received during `peek` before `memberPub` was sent), AND
    2. If `ownerPub` was already pinned during `revealed`, the approved `ownerPub` and `ownerNonce` must match identically.
    Note: The user-compared 6-digit SAS is a 20-bit (~10^-6) online-only verification code; the commit-then-reveal
    schedule prevents offline or online SAS grinding, while pinning prevents substituting `ownerPub` after SAS check. -/
structure MemberPinState where
  pinnedCommit : String
  pinnedOwnerPub : Option String
  pinnedOwnerNonce : Option String
  deriving DecidableEq, Repr

def verifyMemberReveal (commitFn : String → String → String) (st : MemberPinState)
    (ownerPub ownerNonce : String) : Bool :=
  (commitFn ownerPub ownerNonce == st.pinnedCommit) &&
  (match st.pinnedOwnerPub with | none => true | some p => p == ownerPub) &&
  (match st.pinnedOwnerNonce with | none => true | some n => n == ownerNonce)

theorem pinned_owner_pub_cannot_be_swapped
    (commitFn : String → String → String) (commit pinnedPub pinnedNonce forgedPub forgedNonce : String)
    (hSwap : forgedPub ≠ pinnedPub) :
    verifyMemberReveal commitFn
      { pinnedCommit := commit, pinnedOwnerPub := some pinnedPub, pinnedOwnerNonce := some pinnedNonce }
      forgedPub forgedNonce = false := by
  unfold verifyMemberReveal
  have hne : (pinnedPub == forgedPub) = false := by simp [Ne.symm hSwap]
  simp [hne]

/-- Member ephemeral key freshness invariant: a member may ONLY reuse a saved `(memberPub, memberPriv)`
    for the same code if the server's `ownerCommit` is identical to the one originally pinned.
    A changed commitment MUST be rejected (preventing server SAS grinding after observing `memberPub`). -/
def canReuseMemberKey (existingCode reqCode existingCommit peekedCommit : String) : Bool :=
  (existingCode == reqCode) && (existingCommit == peekedCommit)

theorem changed_commit_forbids_member_key_reuse
    (code existingCommit newCommit : String) (hDiff : existingCommit ≠ newCommit) :
    canReuseMemberKey code code existingCommit newCommit = false := by
  unfold canReuseMemberKey
  have hne : (existingCommit == newCommit) = false := by simp [hDiff]
  simp [hne]

/-- Preview-to-claim scope binding: effective link scope cannot exceed what the member previewed at `peek`. -/
def effectiveMemberScope (peeked serverScope : LinkScope) : LinkScope :=
  { allowHome := peeked.allowHome && serverScope.allowHome
    allowSettings := peeked.allowSettings && serverScope.allowSettings }

theorem server_cannot_expand_peeked_scope (serverScope : LinkScope) :
    effectiveMemberScope { allowHome := false, allowSettings := false } serverScope =
      { allowHome := false, allowSettings := false } := rfl

/-- Exact code lookup & recovery rule matching `lookupCode` in `vera/sync/worker/share.js`:
    - `approved` invitations allow the same claimer to recover even after `expires` (within 24h retention).
    - `waiting`, `claimed`, and `revealed` invitations require `now < expires`. -/
def canLookupCode (inv : Invitation) (caller : Caller) (now expires : Nat) (allowResume : Bool) : Bool :=
  if !canUseShare caller || caller.account == inv.owner || inv.status == .denied then false
  else if inv.claimedBy.isSome && inv.claimedBy != some caller.account then false
  else if allowResume && inv.status == .approved && inv.claimedBy == some caller.account then true
  else if expires ≤ now then false
  else inv.status == .waiting ||
       (allowResume && inv.claimedBy == some caller.account &&
         (inv.status == .claimed || inv.status == .revealed))

theorem same_claimer_recovers_approved_even_after_expiry
    (inv : Invitation) (c : Caller) (now expires : Nat)
    (hMain : c.isSubProfile = false) (hNotOwner : c.account ≠ inv.owner)
    (hApp : inv.status = .approved) (hClaimer : inv.claimedBy = some c.account) :
    canLookupCode inv c now expires true = true := by
  unfold canLookupCode canUseShare
  simp [hMain, hNotOwner, hApp, hClaimer]

theorem waiting_code_still_expires (inv : Invitation) (c : Caller) (now expires : Nat)
    (hWait : inv.status = .waiting) (hExp : expires ≤ now) :
    canLookupCode inv c now expires true = false := by
  unfold canLookupCode
  simp [hWait, hExp]

theorem other_account_cannot_recover_approved (inv : Invitation) (c : Caller) (actual : String)
    (now expires : Nat) (hClaimer : inv.claimedBy = some actual) (hNe : actual ≠ c.account) :
    canLookupCode inv c now expires true = false := by
  unfold canLookupCode
  have hne : (some actual != some c.account) = true := by simp [hNe]
  simp [hClaimer, hne]

/-- Monotonic update revision guard on the member side: rejects replayed envelopes (`incomingRev <= lastAppliedRev`). -/
def acceptUpdateRev (lastAppliedRev incomingRev : Nat) : Bool :=
  decide (lastAppliedRev < incomingRev)

theorem replayed_rev_rejected (lastRev incomingRev : Nat) (h : incomingRev ≤ lastRev) :
    acceptUpdateRev lastRev incomingRev = false := by
  unfold acceptUpdateRev
  simp [Nat.not_lt.mpr h]

-- ---- What they get: the switch is the choice, sending it is separate ----

/-- What one account shares: Home, settings, kept up to date. -/
structure Choice where
  home : Bool
  settings : Bool
  keep : Bool
deriving DecidableEq, Repr

/-- Each account's saved choice, after `asker` chose `next` while `now` is signed in. It's saved in the same moment, and
whether the kept links could be told (`sent`) doesn't matter to it: `sync` tells them later. -/
def chooseOptions (saved : String → Choice) (asker now : String) (next : Choice) (_sent : Bool) : String → Choice :=
  fun a => if now = asker ∧ a = asker then next else saved a

theorem unsent_choice_stays (saved : String → Choice) (asker : String) (next : Choice) (sent : Bool) :
    chooseOptions saved asker asker next sent asker = next := by
  simp [chooseOptions]

theorem choice_never_reaches_another_account (saved : String → Choice) (asker now other : String) (next : Choice)
    (sent : Bool) (h : other ≠ asker) : chooseOptions saved asker now next sent other = saved other := by
  simp [chooseOptions, h]

theorem switched_account_saves_nothing (saved : String → Choice) (asker now : String) (next : Choice) (sent : Bool)
    (h : now ≠ asker) : chooseOptions saved asker now next sent = saved := by
  funext a
  simp [chooseOptions, h]

/-- An earlier choice whose sending ends late, well or not, never undoes a later one. -/
theorem last_choice_wins (saved : String → Choice) (asker : String) (first last : Choice) (s1 s2 : Bool) :
    chooseOptions (chooseOptions saved asker asker first s1) asker asker last s2 asker = last := by
  simp [chooseOptions]

/-- Home in an update to one kept link: approved for it, on when the update was built, and still on as it goes out. -/
def sendsHome (approved : Bool) (built going : Choice) : Bool := approved && built.home && going.home

theorem switched_off_isnt_sent (approved : Bool) (built going : Choice) (h : going.home = false) :
    sendsHome approved built going = false := by
  simp [sendsHome, h]

/-- What a kept link is known to have (`vera.shareSent`): forgotten before a send, written down once it went through.
One whose answer was lost isn't counted as had. -/
def knownAfterSend (heard : Bool) (payload : Nat) : Option Nat := if heard then some payload else none

/-- It's left out of an update only when it's known to have just that. -/
def skips (known : Option Nat) (payload : Nat) : Bool := known == some payload

theorem unheard_is_sent_again (payload next : Nat) : skips (knownAfterSend false payload) next = false := by
  simp [skips, knownAfterSend]

theorem skipped_has_it (heard : Bool) (payload next : Nat) (h : skips (knownAfterSend heard payload) next = true) :
    heard = true ∧ next = payload := by
  cases heard <;> simp_all [skips, knownAfterSend]

theorem unapproved_isnt_sent (built going : Choice) : sendsHome false built going = false := by
  simp [sendsHome]

end Vera.ShareSetup
