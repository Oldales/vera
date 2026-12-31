/- First-time Setup Wizard state machine and safety invariants.
   Matches `VeraSetupRules.kt` (Android phone reference, shared in `main/` for future iOS/TV/Desktop ports).

   Steps in the full post-sign-in wizard:
   1. Addons & Share setup code (`addons`)
   2. Your profile & optional Kids / PIN (`profile`)
   3. Optional DB API keys: TMDB, TVDB, MDBList (`apiKeys`)
   4. Customise Lumi (`lumi`)

   Returning Vera accounts on a new device get a single-step summary (`returning`) instead of the full
   wizard, with the option to enter the full wizard if they want to review or customise Lumi.
   Existing Stremio users who are brand-new to Vera (having Stremio addons/history/profiles, but no
   Vera-specific synced setup) still receive the full wizard so they see Database API keys and Lumi.

   Key invariants:
   - Fail-closed viewer safety: a PIN-locked startup (`mustChoose`) never opens the wizard. A Kids
     profile never opens the wizard automatically, and explicit reopen from Profile requires the
     parental PIN to be unlocked (`kidsUnlocked`).
   - Completed stays completed: once finished or dismissed for an account key (or guest), later opens
     go straight to Home unless explicitly reopened from Profile.
   - Account isolation: completing setup for one account never suppresses setup for a different
     brand-new account signing in later.
   - Vera-only returning recognition: only Vera-owned signals (Vera multi-viewer profiles, Vera
     parental PIN, saved/shared DB API keys, or active Share Links) classify an account as returning.
   - Existing installs upgrading to this feature (`!justEntered && !pending`) are never ambushed.
   - Step navigation is bounded, monotonic, and Back never signs the user out. -/
namespace SetupWizard

inductive WizardStep where
  | returning
  | addons
  | profile
  | apiKeys
  | lumi
  deriving DecidableEq, Repr

inductive EntryMode where
  | none
  | returning
  | full
  deriving DecidableEq, Repr

/-- Vera-specific signals indicating this account already has an existing Vera setup (as opposed to
    a Stremio account trying Vera for the first time). -/
structure AccountSignals where
  /-- More than one Vera-managed viewer exists (excludes Stremio-side profiles on a first Vera login) -/
  veraMultiViewer : Bool
  /-- Vera's own parental PIN is already set (excludes Stremio profile PINs) -/
  veraParentPin : Bool
  /-- At least one DB API key (TMDB, TVDB, MDBList) is already saved or shared -/
  hasDbKey : Bool
  /-- An active Vera Share Link (sharing or receiving setup) already exists -/
  hasShareLink : Bool
  deriving DecidableEq, Repr

/-- Whether the signed-in account already has an existing Vera setup on another device. -/
def isReturningAccount (signedIn : Bool) (sig : AccountSignals) : Bool :=
  signedIn && (sig.veraMultiViewer || sig.veraParentPin || sig.hasDbKey || sig.hasShareLink)

structure EntryContext where
  /-- Engine and startup profiles have settled -/
  ready : Bool
  /-- Signed into a Stremio account (false in guest mode) -/
  signedIn : Bool
  /-- Browsing as guest -/
  guest : Bool
  /-- Startup requires choosing/unlocking a profile (PIN lock or multi-viewer picker) -/
  mustChoose : Bool
  /-- Active viewer is a Kids profile -/
  isKids : Bool
  /-- Parental PIN has been unlocked in this session (only relevant for explicit reopen) -/
  kidsUnlocked : Bool
  /-- User just signed in or entered guest mode from the signed-out Welcome screen -/
  justEntered : Bool
  /-- Wizard was already started for this account and not yet finished (e.g. process kill mid-wizard) -/
  pending : Bool
  /-- User already completed or skipped setup for this account key on this device -/
  completed : Bool
  /-- User explicitly tapped "Setup guide" from Profile -/
  explicitReopen : Bool
  /-- Vera-specific account signals observed after sign-in -/
  signals : AccountSignals
  deriving DecidableEq, Repr

/-- Decides which wizard mode should open, if any. -/
def decideEntry (c : EntryContext) : EntryMode :=
  if !c.ready then .none
  else if !c.signedIn && !c.guest then .none
  else if c.mustChoose then .none
  else if c.explicitReopen then
    if c.isKids && !c.kidsUnlocked then .none else .full
  else if c.isKids then .none
  else if c.completed then .none
  else if !c.justEntered && !c.pending then .none
  else if c.pending then .full
  else if isReturningAccount c.signedIn c.signals then .returning
  else .full

/-- Initial step when entering the wizard in [mode]. -/
def initialStep : EntryMode → Option WizardStep
  | .none => none
  | .returning => some .returning
  | .full => some .addons

/-- Whether Share setup code is available on the Addons step (requires a signed-in Stremio account). -/
def canUseShareCode (signedIn : Bool) (isKids : Bool) (kidsUnlocked : Bool) : Bool :=
  signedIn && (!isKids || kidsUnlocked)

/-- Whether the Profile step is included in the flow (guests have no account profiles to manage). -/
def includesProfileStep (signedIn : Bool) (canManage : Bool) : Bool :=
  signedIn && canManage

/-- Next step after [step]; `none` means the wizard finishes and enters Home (or returns to Profile). -/
def nextStep (step : WizardStep) (signedIn : Bool) (canManage : Bool) : Option WizardStep :=
  match step with
  | .returning => none
  | .addons => if includesProfileStep signedIn canManage then some .profile else some .apiKeys
  | .profile => some .apiKeys
  | .apiKeys => some .lumi
  | .lumi => none

/-- Previous step before [step]; `none` means we are at the first step (never pops back to signed-out Welcome). -/
def prevStep (step : WizardStep) (signedIn : Bool) (canManage : Bool) : Option WizardStep :=
  match step with
  | .returning => none
  | .addons => none
  | .profile => some .addons
  | .apiKeys => if includesProfileStep signedIn canManage then some .profile else some .addons
  | .lumi => some .apiKeys

/-- Whether [step] belongs to the active full-wizard sequence for `(signedIn, canManage)`. -/
def isActiveFullStep (step : WizardStep) (signedIn : Bool) (canManage : Bool) : Bool :=
  match step with
  | .returning => false
  | .addons => true
  | .profile => includesProfileStep signedIn canManage
  | .apiKeys => true
  | .lumi => true

/-- Per-account completion store modeled as a function from hashed account key to completion flag. -/
def markCompleted (store : String → Bool) (accountHash : String) : String → Bool :=
  fun k => if k == accountHash then true else store k

-- ---------------------------------------------------------------------------
-- Core Safety & UX Theorems
-- ---------------------------------------------------------------------------

/-- A PIN-locked startup (`mustChoose`) never opens the wizard, even if explicitly reopened or pending. -/
theorem wizardNeverBypassesLock (c : EntryContext) (h : c.mustChoose = true) :
    decideEntry c = .none := by
  unfold decideEntry
  simp [h]

/-- A Kids profile never opens the wizard automatically (even if unlocked earlier). -/
theorem kidsNeverAutoOpensWizard (c : EntryContext) (hk : c.isKids = true) (he : c.explicitReopen = false) :
    decideEntry c = .none := by
  unfold decideEntry
  cases c.ready <;> cases c.signedIn <;> cases c.guest <;> cases c.mustChoose <;> simp [hk, he]

/-- A locked Kids profile never opens the wizard, even on explicit reopen. -/
theorem lockedKidsNeverOpensWizard (c : EntryContext) (hk : c.isKids = true) (hu : c.kidsUnlocked = false) :
    decideEntry c = .none := by
  unfold decideEntry
  cases c.ready <;> cases c.signedIn <;> cases c.guest <;> cases c.mustChoose <;> cases c.explicitReopen <;>
    simp [hk, hu]

/-- Signed-out sessions (neither signed in nor guest) never open the post-sign-in wizard. -/
theorem signedOutNeverOpensPostWizard (c : EntryContext) (hs : c.signedIn = false) (hg : c.guest = false) :
    decideEntry c = .none := by
  unfold decideEntry
  simp [hs, hg]

/-- Existing installs that didn't just enter from Sign-in and have no pending wizard are never ambushed. -/
theorem existingInstallNotAmbushed (c : EntryContext)
    (he : c.explicitReopen = false) (hj : c.justEntered = false) (hp : c.pending = false) :
    decideEntry c = .none := by
  unfold decideEntry
  cases c.ready <;> cases c.signedIn <;> cases c.guest <;> cases c.mustChoose <;> cases c.isKids <;> cases c.completed <;>
    simp [he, hj, hp]

/-- Once completed for an account, automatic entry stays quiet (explicit reopen still works). -/
theorem completedStaysQuiet (c : EntryContext)
    (he : c.explicitReopen = false) (hc : c.completed = true) :
    decideEntry c = .none := by
  unfold decideEntry
  cases c.ready <;> cases c.signedIn <;> cases c.guest <;> cases c.mustChoose <;> cases c.isKids <;>
    simp [he, hc]

/-- Completing setup for account `a` leaves a different account `b`'s completion state untouched. -/
theorem accountIsolation (store : String → Bool) (a b : String) (hne : b ≠ a) :
    markCompleted store a b = store b := by
  unfold markCompleted
  have hbeq : (b == a) = false := beq_false_of_ne hne
  simp [hbeq]

/-- Marking account `a` completed makes `a` completed. -/
theorem markCompletedSets (store : String → Bool) (a : String) :
    markCompleted store a a = true := by
  simp [markCompleted]

/-- A returning signed-in Vera account on a new device gets the 1-step `returning` summary. -/
theorem returningAccountGetsSummary (c : EntryContext)
    (hr : c.ready = true) (hs : c.signedIn = true) (hm : c.mustChoose = false) (hk : c.isKids = false)
    (he : c.explicitReopen = false) (hc : c.completed = false) (hj : c.justEntered = true) (hp : c.pending = false)
    (hret : isReturningAccount true c.signals = true) :
    decideEntry c = .returning := by
  unfold decideEntry
  simp [hr, hs, hm, hk, he, hc, hj, hp, hret]

/-- A brand-new Vera account (even an existing Stremio user with no Vera-specific signals) gets the full wizard. -/
theorem freshAccountGetsFullWizard (c : EntryContext)
    (hr : c.ready = true) (hs : c.signedIn = true) (hm : c.mustChoose = false) (hk : c.isKids = false)
    (he : c.explicitReopen = false) (hc : c.completed = false) (hj : c.justEntered = true) (hp : c.pending = false)
    (hfresh : isReturningAccount true c.signals = false) :
    decideEntry c = .full := by
  unfold decideEntry
  simp [hr, hs, hm, hk, he, hc, hj, hp, hfresh]

/-- Guests are never classified as returning accounts and never get Share setup code access. -/
theorem guestRules (sig : AccountSignals) (kids unlocked : Bool) :
    isReturningAccount false sig = false ∧ canUseShareCode false kids unlocked = false := by
  simp [isReturningAccount, canUseShareCode]

/-- Advancing from an active full-wizard step only ever lands on another active step. -/
theorem nextStepPreservesActive (s t : WizardStep) (signedIn canManage : Bool)
    (h : nextStep s signedIn canManage = some t) :
    isActiveFullStep t signedIn canManage = true := by
  cases s <;> cases signedIn <;> cases canManage <;>
    simp [nextStep, includesProfileStep] at h <;> subst h <;>
    simp [isActiveFullStep, includesProfileStep]

/-- Step navigation is reversible on all active steps: moving forward then backward returns to the exact prior step. -/
theorem nextPrevRoundTrip (s t : WizardStep) (signedIn canManage : Bool)
    (ha : isActiveFullStep s signedIn canManage = true)
    (h : nextStep s signedIn canManage = some t) :
    prevStep t signedIn canManage = some s := by
  cases s <;> cases signedIn <;> cases canManage <;>
    simp [isActiveFullStep, nextStep, includesProfileStep] at ha h <;> subst h <;>
    simp [prevStep, includesProfileStep]

/-- Reaching `lumi` and advancing always terminates the wizard (`none`), and `returning` always terminates in 1 step. -/
theorem terminalStepsFinish (signedIn canManage : Bool) :
    nextStep .lumi signedIn canManage = none ∧ nextStep .returning signedIn canManage = none := by
  simp [nextStep]

/-- Back from the first step (`addons` or `returning`) never navigates to another step (never signs out). -/
theorem firstStepBackStaysBounded (signedIn canManage : Bool) :
    prevStep .addons signedIn canManage = none ∧ prevStep .returning signedIn canManage = none := by
  simp [prevStep]

-- ---------------------------------------------------------------------------
-- The check at the start (iPhone: `SetupGateView`)
-- ---------------------------------------------------------------------------

/-- Whether a start has anything to check. Only then does "Checking your setup" stand before the tabs. -/
def checksAtStart (completed justEntered pending : Bool) : Bool := !completed && (justEntered || pending)

inductive Gate where
  | tabs
  | checking
  | ask
  deriving DecidableEq, Repr

/-- `waited`: the page had its few seconds and still isn't there. -/
def gate (checks ready waited : Bool) : Gate :=
  if !checks then .tabs else if ready then .ask else if waited then .tabs else .checking

/-- Offline, or with a page that doesn't start, nobody is kept from Vera. -/
theorem gateOpensWithoutPage (checks ready : Bool) : gate checks ready true ≠ .checking := by
  cases checks <;> cases ready <;> decide

/-- What stays after a Kids profile was found, or its lock left: `(justEntered, pending)`. -/
def afterKids (_justEntered _pending : Bool) : Bool × Bool := (false, false)

/-- A Kids profile isn't checked again at every start. -/
theorem kidsNotCheckedEveryStart (completed justEntered pending : Bool) :
    checksAtStart completed (afterKids justEntered pending).1 (afterKids justEntered pending).2 = false := by
  cases completed <;> rfl

/-- An answer that was asked for one viewer says nothing about the next. -/
def useAnswer (askedFor now : Nat) (answer : EntryMode) : Option EntryMode :=
  if askedFor = now then some answer else none

theorem answerOfAnotherViewerUnused (askedFor now : Nat) (answer : EntryMode) (h : askedFor ≠ now) :
    useAnswer askedFor now answer = none := by simp [useAnswer, h]

end SetupWizard
