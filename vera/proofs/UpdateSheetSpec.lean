/- The phone's update sheet (`VeraUpdateSheet.kt`, `Updates.kt`): which phase it shows, and when it may download.

   Phases (`Updates.Phase`): no offer (`idle`), an offer (`available`), Android's "Install unknown apps" missing
   (`needsPermission`), the three active phases (`downloading`, `verifying`, `installing`), and `failed`.

   `armed` is `Updates.pendingInstall`: "start the download when the viewer comes back from Settings". It is in
   memory only, so it is lost with the process, and the viewer then taps Update now again.

   Kotlin mapping: `tap permitted` = `startDownload` (Update now / Try again), `openSettings` =
   `openInstallPermissionSettings`, `permissionBack` and `resume` = `onResume`, `downloaded` = `onVerifying`,
   `verified` = the last package check passing, `attemptFailed f n` = `fetchApkWith` returning a problem on attempt
   `n` of the loop in `download` (`retryAgain` there), `fail` = a problem outside that loop (no checksums, no
   installer), `installFailed` / `installAborted` / `cancelInstall` = the phase effects of `UpdateInstallSpec.lean`,
   which has the install sessions themselves, `killed` = the process dying (also a finished install). -/
namespace UpdateSheet

inductive Phase where
  | idle | available | needsPermission | downloading | verifying | installing | failed
  deriving DecidableEq, Repr

def Phase.active : Phase → Bool
  | .downloading | .verifying | .installing => true
  | _ => false

/-- Why a download attempt gave up. Only the first three can pass on another try. -/
inductive Failure where
  | network | storage | serverBusy
  | serverRefused | checksum | untrusted | notVera
  deriving DecidableEq, Repr

def Failure.retryable : Failure → Bool
  | .network | .storage | .serverBusy => true
  | _ => false

/-- `Updates.MAX_DOWNLOAD_ATTEMPTS`. -/
def maxAttempts : Nat := 3

/-- The download loop (attempt counts from 1): another try only for a failure that can pass. -/
def retryAgain (f : Failure) (attempt : Nat) : Bool :=
  f.retryable && attempt < maxAttempts

inductive Event where
  | offer
  | tap (permitted : Bool)
  | openSettings
  | permissionBack (granted : Bool)
  | progress
  | downloaded
  | verified
  | attemptFailed (f : Failure) (attempt : Nat)
  | fail
  | resume (sessionExists : Bool)
  | installFailed
  | installAborted
  | cancelInstall
  | dismiss
  | skip
  | killed
  deriving DecidableEq, Repr

structure State where
  phase : Phase
  armed : Bool
  visible : Bool
  deriving DecidableEq, Repr

def startable : Phase → Bool
  | .available | .failed => true
  | _ => false

def step (s : State) : Event → State
  | .offer => if s.phase = .idle then ⟨.available, false, true⟩ else s
  | .tap permitted =>
      if startable s.phase then
        { s with phase := if permitted then .downloading else .needsPermission, visible := true }
      else s
  | .openSettings => if s.phase = .needsPermission then { s with armed := true } else s
  | .permissionBack granted =>
      if s.armed && granted then ⟨.downloading, false, true⟩ else s
  | .progress => s
  | .downloaded => if s.phase = .downloading then { s with phase := .verifying } else s
  | .verified => if s.phase = .verifying then { s with phase := .installing } else s
  | .attemptFailed f n =>
      if s.phase = .downloading ∨ s.phase = .verifying then
        if retryAgain f n then { s with phase := .downloading }
        else { s with phase := .failed, visible := true }
      else s
  | .fail => if s.phase.active then { s with phase := .failed, visible := true } else s
  | .resume sessionExists =>
      if s.phase = .installing ∧ sessionExists = false then { s with phase := .available, visible := true } else s
  | .installFailed => if s.phase = .installing then { s with phase := .failed, visible := true } else s
  | .installAborted | .cancelInstall =>
      if s.phase = .installing then { s with phase := .available, visible := true } else s
  | .dismiss => if s.phase.active then { s with visible := false } else ⟨.idle, false, false⟩
  | .skip => if s.phase = .available then ⟨.idle, false, false⟩ else s
  | .killed => ⟨.idle, false, false⟩

def run (s : State) : List Event → State
  | [] => s
  | e :: es => run (step s e) es

/-! ## Nothing gets stuck in an active phase -/

theorem failureLeavesActive (s : State) (h : s.phase.active = true) :
    (step s .fail).phase = .failed ∧ (step s .fail).visible = true := by
  simp [step, h]

/-- Whatever goes wrong each time, the last attempt ends on the failure screen, brought back if it was hidden. -/
theorem lastAttemptEnds (s : State) (h : s.phase = .downloading ∨ s.phase = .verifying) (f : Failure) (n : Nat)
    (hn : maxAttempts ≤ n) :
    (step s (.attemptFailed f n)).phase = .failed ∧ (step s (.attemptFailed f n)).visible = true := by
  have hr : retryAgain f n = false := by simp [retryAgain]; intro _; omega
  simp [step, h, hr]

/-- Every way an install can end while Vera is still open leaves Installing, for a phase with a button:
    Update now (`available`) or Try again (`failed`). -/
theorem installOutcomesLeaveInstalling (a v : Bool) (e : Event)
    (he : e = .cancelInstall ∨ e = .resume false ∨ e = .installAborted ∨ e = .installFailed) :
    let s' := step ⟨.installing, a, v⟩ e
    s'.visible = true ∧ startable s'.phase = true := by
  rcases he with rfl | rfl | rfl | rfl <;> simp [step, startable]

/-- After Cancel install, Update now downloads again. -/
theorem cancelInstallThenUpdate (a v : Bool) :
    (run ⟨.installing, a, v⟩ [.cancelInstall, .tap true]).phase = .downloading := by
  simp [run, step, startable]

/-- Coming back to Vera never interrupts a download, a check or an install Android still has. -/
theorem resumeKeepsWork (s : State) (exists_ : Bool)
    (h : s.phase = .downloading ∨ s.phase = .verifying ∨ (s.phase = .installing ∧ exists_ = true)) :
    step s (.resume exists_) = s := by
  rcases h with h | h | ⟨h, rfl⟩ <;> simp [step, h]

/-! ## Failures that will fail again are never retried on their own -/

theorem permanentNeverRetried (f : Failure) (h : f.retryable = false) (attempt : Nat) :
    retryAgain f attempt = false := by
  simp [retryAgain, h]

theorem retriesAreBounded (f : Failure) (attempt : Nat) (h : maxAttempts ≤ attempt) :
    retryAgain f attempt = false := by
  simp [retryAgain]; intro _; omega

theorem unsafeFilesArePermanent :
    Failure.checksum.retryable = false ∧ Failure.notVera.retryable = false ∧
      Failure.untrusted.retryable = false := by decide

/-- A damaged, untrusted or wrong file ends on the failure screen at the first attempt. -/
theorem permanentStopsAtOnce (s : State) (h : s.phase = .downloading ∨ s.phase = .verifying) (f : Failure)
    (hf : f.retryable = false) (n : Nat) : (step s (.attemptFailed f n)).phase = .failed := by
  simp [step, h, permanentNeverRetried f hf n]

def Event.isTap : Event → Bool
  | .tap _ => true
  | _ => false

/-- `armed` only ever sits beside the permission screen that set it. -/
def Inv (s : State) : Prop := s.armed = true → s.phase = .needsPermission

theorem invStep (s : State) (e : Event) (h : Inv s) : Inv (step s e) := by
  rcases s with ⟨p, a, v⟩
  cases a
  · cases e <;> simp only [step] <;> (repeat' split) <;> simp_all [Inv]
  · have hp : p = .needsPermission := h rfl
    subst hp; clear h
    cases e <;> simp only [step] <;> (repeat' split) <;> simp_all [Inv, startable, Phase.active]

theorem invRun (s : State) (es : List Event) (h : Inv s) : Inv (run s es) := by
  induction es generalizing s with
  | nil => exact h
  | cons e es ih => exact ih _ (invStep s e h)

/-- The phases a failed sheet can drift to without a tap. -/
def Drift (s : State) : Prop :=
  s.armed = false ∧ (s.phase = .failed ∨ s.phase = .idle ∨ s.phase = .available)

theorem driftStep (s : State) (e : Event) (hs : Drift s) (he : e.isTap = false) : Drift (step s e) := by
  rcases s with ⟨p, a, v⟩
  rcases hs with ⟨ha, hp⟩
  simp at ha hp
  subst ha
  cases e <;> simp_all [Event.isTap] <;>
    rcases hp with rfl | rfl | rfl <;> simp [step, Drift, Phase.active]

theorem driftRun (s : State) (es : List Event) (hs : Drift s) (hes : ∀ e ∈ es, e.isTap = false) :
    Drift (run s es) := by
  induction es generalizing s with
  | nil => exact hs
  | cons e es ih =>
      exact ih (step s e) (driftStep s e hs (hes e (by simp))) (fun x hx => hes x (by simp [hx]))

/-- After the failure screen, nothing but the viewer's tap (Try again, Update now) starts another download:
    no number of checks, resumes, installer messages, permission returns or restarts does. -/
theorem failedNeverDownloadsWithoutTap (s : State) (hp : s.phase = .failed) (hinv : Inv s)
    (es : List Event) (hes : ∀ e ∈ es, e.isTap = false) :
    (run s es).phase ≠ .downloading := by
  have ha : s.armed = false := by
    cases h : s.armed
    · rfl
    · have := hinv h; rw [hp] at this; simp at this
  rcases driftRun s es ⟨ha, Or.inl hp⟩ hes with ⟨_, h | h | h⟩ <;> simp [h]

/-! ## Dismiss never drops work in progress -/

theorem dismissKeepsActive (s : State) (h : s.phase.active = true) :
    (step s .dismiss).phase = s.phase ∧ (step s .dismiss).visible = false := by
  simp [step, h]

theorem dismissClearsRest (s : State) (h : s.phase.active = false) :
    step s .dismiss = ⟨.idle, false, false⟩ := by
  simp [step, h]

end UpdateSheet
