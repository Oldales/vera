/-
  Vera Viewer Safety Specification (Lean 4), REV 195.
  Nine seams around Vera's own viewers (`viewers` in dxbi.plugin.js, `vera/phone/profiles-bridge.js`,
  `vera/tv2/who.js`, `vera/sync/cloud-sync.js`, `vera/profiles/stremio.js`):

  1. Startup lock: a current viewer with "Ask for the PIN", or with a Stremio PIN while Stremio's profiles can't be
     read (Premium ended, or the list is briefly empty), that was not opened in this run (and this account epoch)
     forces the picker, with Who's watching off or a single viewer too, and the picker can't be dismissed into it.
     Opening it (the parental PIN; a Stremio-verified switch; for the main profile a password sign-in to this account
     in this run) lets the app go on. The viewer already selected is guarded exactly like a switch to it.
  2. Names: a device never makes two of its viewers share a name (trim + lower case, the JS boundary). Merging pairs
     two viewers by name only when they came from different sides (made apart on two devices), never two that already
     lived side by side in one copy, and never two different Stremio profiles.
  3. Upload queue: what's waiting to go up is kept per account across a restart; a restart under another account
     never sends it; a mirror save never queues anything.
  4. Last viewer: two devices deleting different ones of the last two never leave an empty list. The one kept is
     picked the same way whichever order the copies meet in (a restricted viewer first, then the smaller id), and it
     keeps its restrictions.
  5. Async edits: a change worked out before an await (the PIN hash, Stremio) is applied only when the account epoch
     and the target viewer are both still the same.
  6. Stremio PIN without Stremio: a viewer with Stremio's PIN never opens while Stremio's profiles can't be read,
     unless the parental PIN set on this device is typed (never a Stremio PIN checked locally), or it is the main
     profile and this account's password was typed to sign in during this run. A locked user can't make the parental
     PIN that would open it, and the owner is never stranded: signing in again opens the main profile.
  7. Removing the parental PIN takes every "Ask for the PIN" lock off with it: no lock outlives the PIN.
  8. Purge: a deleted viewer's own data goes only for a confirmed deletion, never for a viewer in the list, set aside,
     or an alias's either end.
  9. Create: the new Stremio profile is the one new since the request with the name asked for, and only when there is
     exactly one such; another device's new profile is never taken for it.
  10. Held viewer: the viewer in use here, with a kids or age cap, deleted on another device: this device keeps
      that viewer's cap in force (veraHeld) and the picker stays up, so no fallback opens the first viewer (an adult,
      or a locked main profile) without its PIN.
  11. Partial read: a viewer whose Stremio profile is missing from one read of Stremio's list is set aside whole,
      never deleted, and comes back with its kids cap when its profile is listed again.
  12. Title owners: two devices' owners of a title are merged owner by owner against the account's copy both came
      from: one added on either side stays (two viewers saving the same title both own it), one taken off stays off,
      whichever order the devices sync in.
  13. At most eight: two devices that each add the eighth viewer list eight; the extra one waits whole (veraOver),
      never deleted, and comes back when there is room.
  14. Reset floor (store.markReset / store.load): a clear marks a time later than every entry it cleared, and a
      later clear never lowers it (signing out and in again in one millisecond), so a disk copy an interrupted write
      left behind never brings a cleared entry back under the next account.
  15. Watch stats per viewer: a title counts for a viewer only on a plain yes from that viewer's own check. Not known
      yet, or a failed lookup, is a no on a Kids profile, and what is kept out changes no number. An answer judged
      partly under another viewer is dropped. No yes or no is stored; the shared facts about a title only fill gaps.
-/

namespace Vera.ViewerSafety

-- ---------------------------------------------------------------------------
-- 1. Startup lock
-- ---------------------------------------------------------------------------

structure Here where
  whoOn : Bool            -- Who's watching on and more than one viewer
  stremioNeedsPin : Bool  -- veraStremio.needsPin()
  stremioOn : Bool        -- Stremio's own profiles in charge
  currentLocked : Bool    -- current viewer's veraPin = "1"
  currentStremioPin : Bool -- current viewer's stremioPin = "1" (Stremio's own PIN: unreadable while Stremio is away)
  proven : Bool           -- current is the main profile and this account signed in with its password this run
  pinRemoved : Bool       -- the parental PIN was removed on purpose (issue 7: an orphan lock is inert)
  openedId : Option Nat   -- viewers.opened
  openedEpoch : Nat
  current : Nat
  epoch : Nat
  deriving DecidableEq, Repr

def opened (h : Here) : Bool := h.openedId == some h.current && h.openedEpoch == h.epoch
/-- viewers.stremioLockedAway on the current viewer. -/
def awayLocked (h : Here) : Bool := !h.stremioOn && h.currentStremioPin && !h.proven
def lockedNow (h : Here) : Bool :=
  (h.stremioOn && h.stremioNeedsPin) || (((!h.stremioOn && h.currentLocked && !h.pinRemoved) || awayLocked h) && !opened h)
def showPicker (h : Here) : Bool := h.whoOn || h.stremioNeedsPin || lockedNow h
def mayDismiss (h : Here) : Bool := !lockedNow h

/-- Opening the current viewer with the PIN. -/
def openWithPin (h : Here) : Here := { h with openedId := some h.current, openedEpoch := h.epoch }
/-- An account switch moves the epoch on. -/
def switchAccount (h : Here) : Here := { h with epoch := h.epoch + 1 }

theorem locked_forces_picker (h : Here) (hs : h.stremioOn = false) (hl : h.currentLocked = true)
    (hr : h.pinRemoved = false) (ho : opened h = false) : showPicker h = true ∧ mayDismiss h = false := by
  simp [showPicker, mayDismiss, lockedNow, awayLocked, hs, hl, hr, ho]

theorem pin_opens (h : Here) (hw : h.whoOn = false) (hn : h.stremioNeedsPin = false) :
    showPicker (openWithPin h) = false ∧ mayDismiss (openWithPin h) = true := by
  simp [showPicker, mayDismiss, lockedNow, opened, openWithPin, hw, hn]

theorem switch_relocks (h : Here) (hs : h.stremioOn = false) (hl : h.currentLocked = true)
    (hr : h.pinRemoved = false) : showPicker (switchAccount (openWithPin h)) = true := by
  simp [showPicker, lockedNow, opened, switchAccount, openWithPin, hs, hl, hr]

theorem unlocked_single_goes_on (h : Here) (hw : h.whoOn = false) (hn : h.stremioNeedsPin = false)
    (hl : h.currentLocked = false) (hp : h.currentStremioPin = false) : showPicker h = false := by
  simp [showPicker, lockedNow, awayLocked, hw, hn, hl, hp]

/-- The viewer already selected has a Stremio PIN, Stremio's profiles are away (Premium null or []), Who's watching
    is off, one viewer, a parental PIN set or not: the picker shows and can't be dismissed (the fresh-device bug). -/
theorem away_current_forces_picker (h : Here) (hs : h.stremioOn = false) (hp : h.currentStremioPin = true)
    (hv : h.proven = false) (ho : opened h = false) : showPicker h = true ∧ mayDismiss h = false := by
  simp [showPicker, mayDismiss, lockedNow, awayLocked, hs, hp, hv, ho]

/-- An account switch locks it again too. -/
theorem away_switch_relocks (h : Here) (hs : h.stremioOn = false) (hp : h.currentStremioPin = true)
    (hv : h.proven = false) : showPicker (switchAccount (openWithPin h)) = true := by
  simp [showPicker, lockedNow, awayLocked, opened, switchAccount, openWithPin, hs, hp, hv]

/-- Stremio's profiles back: Stremio's own PIN screen decides (stremioNeedsPin), not this lock. -/
theorem stremio_back_lifts_away (h : Here) (hs : h.stremioOn = true) : awayLocked h = false := by
  simp [awayLocked, hs]

/-- Stremio's own PIN active on the current profile: picker shows and cannot be dismissed into the locked profile. -/
theorem stremio_pin_forces_no_dismiss (h : Here) (hs : h.stremioOn = true) (hn : h.stremioNeedsPin = true) :
    showPicker h = true ∧ mayDismiss h = false := by
  simp [showPicker, mayDismiss, lockedNow, hs, hn]

-- ---------------------------------------------------------------------------
-- 1a. Android closed the app in the background (VeraStartup.kt, `veraStartupOpens`)
--     Only that it was open is kept. That skips Who's watching for a profile without a PIN, never for one with a PIN:
--     the PIN was typed in a run of the app that is gone.
-- ---------------------------------------------------------------------------

structure Again where
  fresh : Bool       -- the engine's own answer, not the profiles saved last time
  cachedSafe : Bool  -- the saved ones prove a single profile without any PIN (veraStartupCanOpenCached)
  picker : Bool      -- Who's watching is asked for
  mustChoose : Bool  -- the engine's lockedNow
  currentPin : Bool  -- the profile in use has a PIN (isPinLockedProfile), or there is no list to tell by
  notedPin : Bool    -- this phone last noted a PIN on it (lastPinLocked): newer than the saved profiles
  wasOpen : Bool     -- the app was open when Android closed it
  deriving DecidableEq, Repr

/-- As on any start, with nothing kept. -/
def opensCold (a : Again) : Bool := if a.fresh then !a.picker && !a.mustChoose else a.cachedSafe && !a.notedPin
def hasPin (a : Again) : Bool := a.mustChoose || a.currentPin || (!a.fresh && a.notedPin)
def opensAgain (a : Again) : Bool := opensCold a || (a.wasOpen && !hasPin a)

/-- **What was kept never opens a profile with a PIN**: with one, it opens only if it would on any start. -/
theorem kept_never_skips_pin (a : Again) (h : hasPin a = true) : opensAgain a = opensCold a := by
  simp [opensAgain, h]

/-- The engine says the profile in use is locked: it is asked for, whatever was kept. -/
theorem locked_asks_again (a : Again) (hf : a.fresh = true) (hm : a.mustChoose = true) : opensAgain a = false := by
  simp [opensAgain, opensCold, hasPin, hf, hm]

/-- A PIN set after the profiles were saved counts before the engine has answered. -/
theorem noted_pin_waits (a : Again) (hf : a.fresh = false) (hn : a.notedPin = true) : opensAgain a = false := by
  simp [opensAgain, opensCold, hasPin, hf, hn]

/-- Without a PIN the app comes back as it was, with Who's watching on too. -/
theorem no_pin_comes_back (a : Again) (hw : a.wasOpen = true) (hp : hasPin a = false) : opensAgain a = true := by
  simp [opensAgain, hw, hp]

/-- With nothing kept it is as on any start. -/
theorem cold_start_same (a : Again) (hw : a.wasOpen = false) : opensAgain a = opensCold a := by
  simp [opensAgain, hw]

/-- What is kept after an answer: once it had to ask, that it was open counts no more. -/
def after (a : Again) : Again := { a with wasOpen := a.wasOpen && opensAgain a }

/-- **Asked stays asked**: with Who's watching up, a later answer that wants it too can't take it away. -/
theorem asked_stays (a b : Again) (ha : opensAgain a = false) (hf : b.fresh = true) (hp : b.picker = true)
    (hb : b.wasOpen = (after a).wasOpen) : opensAgain b = false := by
  simp [after, ha] at hb
  simp [opensAgain, opensCold, hf, hp, hb]

-- ---------------------------------------------------------------------------
-- 1b. Security hardening invariants (Add viewer, Watch Party Kids gate, PIN lockout, Locked Who's Watching)
-- ---------------------------------------------------------------------------

/-- Adding a viewer is refused while the current profile is locked or on a Kids profile without PIN verification. -/
def mayAddViewer (lockedNowB : Bool) (kidsAge : Nat) (unlocked pinVerified : Bool) : Bool :=
  !lockedNowB && (kidsAge == 0 || unlocked || pinVerified)

theorem locked_never_adds_viewer (kidsAge : Nat) (unlocked pinVerified : Bool) :
    mayAddViewer true kidsAge unlocked pinVerified = false := by
  simp [mayAddViewer]

theorem kids_without_pin_never_adds_viewer (kidsAge : Nat) (hk : kidsAge > 0) :
    mayAddViewer false kidsAge false false = false := by
  have hne : (kidsAge == 0) = false := by simp [Nat.ne_of_gt hk]
  simp [mayAddViewer, hne]

/-- Desktop Who's Watching vault & sync-server actions require both no Kids restriction and not locked. -/
def mayAccessSyncVaultOnWho (kidsAge : Nat) (lockedNowB : Bool) : Bool :=
  kidsAge == 0 && !lockedNowB

theorem locked_hides_sync_vault (kidsAge : Nat) :
    mayAccessSyncVaultOnWho kidsAge true = false := by
  simp [mayAccessSyncVaultOnWho]

/-- Watch Party follow / playback requires both explicit-18+ allow AND Kids verdict allow when restricted. -/
def partyFollowAllowed (adultAllow : Bool) (kidsAge : Nat) (unlocked : Bool) (kidsVerdict : Option Bool) : Bool :=
  adultAllow && (kidsAge == 0 || unlocked || kidsVerdict == some true)

theorem party_follow_blocks_kids_denied (adultAllow : Bool) (kidsAge : Nat) (hk : kidsAge > 0) :
    partyFollowAllowed adultAllow kidsAge false (some false) = false := by
  have hne : (kidsAge == 0) = false := by simp [Nat.ne_of_gt hk]
  simp [partyFollowAllowed, hne]

theorem party_follow_blocks_kids_unknown (adultAllow : Bool) (kidsAge : Nat) (hk : kidsAge > 0) :
    partyFollowAllowed adultAllow kidsAge false none = false := by
  have hne : (kidsAge == 0) = false := by simp [Nat.ne_of_gt hk]
  simp [partyFollowAllowed, hne]

/-- Interactive parental PIN attempt rate limiting: once cooldown is active, guesses are refused before checking. -/
structure PinRate where
  fails : Nat
  lockedUntil : Nat
  deriving DecidableEq, Repr

def pinCooldownMs (fails : Nat) : Nat :=
  if fails < 5 then 0 else 30000 * (2 ^ (min (fails - 5) 5))

def pinMayAttempt (r : PinRate) (now : Nat) : Bool :=
  !(now < r.lockedUntil)

def pinRecordFail (r : PinRate) (now : Nat) : PinRate :=
  let next := r.fails + 1
  let wait := pinCooldownMs next
  { fails := next, lockedUntil := if wait > 0 then now + wait else 0 }

theorem fifth_fail_locks_out (r : PinRate) (now : Nat) (hf : r.fails = 4) :
    pinMayAttempt (pinRecordFail r now) now = false := by
  simp [pinMayAttempt, pinRecordFail, pinCooldownMs, hf]

theorem cooldown_blocks_before_expiry (r : PinRate) (now : Nat) (h : now < r.lockedUntil) :
    pinMayAttempt r now = false := by
  simp [pinMayAttempt, h]

-- ---------------------------------------------------------------------------
-- 2. Names (keys are already normalised: trim + lower case is the JS boundary)
-- ---------------------------------------------------------------------------

structure V where
  id : Nat
  key : Nat
  stremio : Option Nat
  deriving DecidableEq, Repr

def keyTaken (l : List V) (self : Option Nat) (k : Nat) : Bool :=
  l.any (fun x => x.key == k && some x.id != self)

/-- Add: refused (none) when the name is taken. -/
def addV (l : List V) (id k : Nat) : Option (List V) :=
  if keyTaken l none k then none else some (l ++ [{ id := id, key := k, stremio := none }])

/-- Rename: refused when another viewer has the name. -/
def renameV (l : List V) (id k : Nat) : Option (List V) :=
  if keyTaken l (some id) k then none else some (l.map (fun x => if x.id == id then { x with key := k } else x))

theorem add_refuses_taken (l : List V) (id k : Nat) (h : keyTaken l none k = true) : addV l id k = none := by
  simp [addV, h]

theorem rename_refuses_taken (l : List V) (id k : Nat) (h : keyTaken l (some id) k = true) :
    renameV l id k = none := by
  simp [renameV, h]

/-- Pairing by name in `syncMerge.viewers`: same key, not both from one side, not two different Stremio profiles. -/
def pairs (mine theirs : List Nat) (a b : V) : Bool :=
  a.key == b.key && a.id != b.id
    && !((mine.contains a.id && mine.contains b.id) || (theirs.contains a.id && theirs.contains b.id))
    && !(match a.stremio, b.stremio with
         | some x, some y => x != y
         | _, _ => false)

theorem side_by_side_kept (mine theirs : List Nat) (a b : V) (ha : mine.contains a.id = true)
    (hb : mine.contains b.id = true) : pairs mine theirs a b = false := by
  unfold pairs; rw [ha, hb]; simp

theorem distinct_premium_kept (mine theirs : List Nat) (a b : V) (x y : Nat) (hx : a.stremio = some x)
    (hy : b.stremio = some y) (hne : x ≠ y) : pairs mine theirs a b = false := by
  simp [pairs, hx, hy, hne]

-- the cross-device alias still happens: Sam made on A (id 5), Sam made on B (id 9)
example : pairs [5] [9] ⟨5, 1, none⟩ ⟨9, 1, none⟩ = true := by decide
-- Sam and " sam " made on one device (5 and 9 both in mine): kept apart
example : pairs [5, 9] [5] ⟨5, 1, none⟩ ⟨9, 1, none⟩ = false := by decide

-- ---------------------------------------------------------------------------
-- 3. Upload queue
-- ---------------------------------------------------------------------------

structure Q where
  marker : Option Nat          -- dxbi.syncAccount
  pending : List Nat           -- in memory
  saved : List (Nat × List Nat) -- vera.syncQueue:<account>
  deriving DecidableEq, Repr

def savedFor (q : Q) (a : Nat) : List Nat := ((q.saved.find? (fun p => p.1 == a)).map (·.2)).getD []

def persist (q : Q) : Q :=
  match q.marker with
  | none => q
  | some a => { q with saved := (a, q.pending) :: q.saved.filter (fun p => p.1 != a) }

def edit (q : Q) (k : Nat) : Q := persist { q with pending := k :: q.pending }
def mirror (q : Q) (_k : Nat) : Q := q
def restart (q : Q) (auth : Option Nat) : Q :=
  match q.marker with
  | none => { q with pending := [] }
  | some a =>
    if auth == none || auth == some a then { q with pending := savedFor q a }
    else -- another account: the last one's data and queue are forgotten
      { marker := auth, pending := [], saved := q.saved.filter (fun p => p.1 != a) }

theorem edit_survives_restart (q : Q) (a k : Nat) (hm : q.marker = some a) :
    k ∈ (restart (edit q k) (some a)).pending := by
  simp [edit, persist, restart, hm, savedFor]

theorem edit_survives_cold_null (q : Q) (a k : Nat) (hm : q.marker = some a) :
    k ∈ (restart (edit q k) none).pending := by
  simp [edit, persist, restart, hm, savedFor]

theorem other_account_never_sends (q : Q) (a b k : Nat) (hm : q.marker = some a) (hab : b ≠ a) :
    (restart (edit q k) (some b)).pending = [] := by
  have : (some b == some a) = false := by simp [hab]
  simp [edit, persist, restart, hm, this]

theorem mirror_queues_nothing (q : Q) (k : Nat) : (mirror q k).pending = q.pending := rfl

-- ---------------------------------------------------------------------------
-- 4. Last viewer
-- ---------------------------------------------------------------------------

structure P where
  id : Nat
  restricted : Bool   -- a kids age or a lock
  deriving DecidableEq, Repr

/-- a is kept over b: restricted first, then the smaller id. -/
def better (a b : P) : Bool := (a.restricted && !b.restricted) || (a.restricted == b.restricted && a.id < b.id)
def pick (a b : P) : P := if better a b then a else b

theorem pick_comm (a b : P) (h : a.id ≠ b.id) : pick a b = pick b a := by
  unfold pick better
  cases ha : a.restricted <;> cases hb : b.restricted <;> simp
  all_goals
    rcases Nat.lt_trichotomy a.id b.id with hlt | heq | hgt
    · simp [hlt, Nat.not_lt.mpr (Nat.le_of_lt hlt)]
    · exact absurd heq h
    · simp [hgt, Nat.not_lt.mpr (Nat.le_of_lt hgt)]

structure L where
  list : List P
  removed : List Nat
  deriving DecidableEq, Repr

def best : List P → Option P
  | [] => none
  | x :: xs => some (xs.foldl pick x)

/-- `syncMerge.viewers`' list and removed ids, with the last-viewer rule. -/
def mergeL (mine theirs : L) : L :=
  let removed := (mine.removed ++ theirs.removed).eraseDups
  let all := (mine.list ++ theirs.list).eraseDups
  let kept := all.filter (fun x => !removed.contains x.id)
  if kept.isEmpty then
    match best all with
    | none => { list := [], removed := removed }
    | some s => { list := [s], removed := removed.filter (· != s.id) }
  else { list := kept, removed := removed }

-- A: kids profile, B: owner. Device 1 deleted A, device 2 deleted B, before either synced.
def kidsA : P := ⟨1, true⟩
def ownerB : P := ⟨2, false⟩
def dev1 : L := ⟨[ownerB], [1]⟩
def dev2 : L := ⟨[kidsA], [2]⟩

example : mergeL dev1 dev2 = ⟨[kidsA], [2]⟩ := by decide
example : mergeL dev2 dev1 = ⟨[kidsA], [2]⟩ := by decide
-- and once settled, meeting either stale copy again keeps it
example : mergeL ⟨[kidsA], [2]⟩ dev1 = ⟨[kidsA], [2]⟩ := by decide
example : mergeL dev2 ⟨[kidsA], [2]⟩ = ⟨[kidsA], [2]⟩ := by decide
-- an ordinary deletion with others left is untouched
example : mergeL ⟨[kidsA, ownerB, ⟨3, false⟩], []⟩ ⟨[ownerB, ⟨3, false⟩], [1]⟩ = ⟨[ownerB, ⟨3, false⟩], [1]⟩ := by decide

theorem merge_never_empties (mine theirs : L) (x : P) (xs : List P)
    (h : (mine.list ++ theirs.list).eraseDups = x :: xs) : (mergeL mine theirs).list ≠ [] := by
  unfold mergeL
  simp only [h]
  split
  · simp [best]
  · rename_i hk
    intro he
    apply hk
    simp only at he
    rw [he]
    rfl

-- ---------------------------------------------------------------------------
-- 5. Async edits
-- ---------------------------------------------------------------------------

/-- The edit lands only when the epoch and the target are the same as when it began. -/
def lands (epochAt epochNow : Nat) (targetAt targetNow : Option Nat) : Bool :=
  epochAt == epochNow && targetAt.isSome && targetAt == targetNow

theorem account_switch_drops (e : Nat) (t : Option Nat) : lands e (e + 1) t t = false := by
  simp [lands]

theorem target_gone_drops (e : Nat) (t : Nat) : lands e e (some t) none = false := by
  simp [lands]

-- ---------------------------------------------------------------------------
-- 6. Stremio PIN without Stremio
-- ---------------------------------------------------------------------------

inductive Out where
  | opens
  | needPin
  | wrongPin
  | refused
  deriving DecidableEq, Repr

/-- A viewer with Stremio's PIN while Stremio's profiles are away: only the parental PIN set on this device opens it. -/
def chooseAway (parentSet : Bool) (typed : Option Bool) : Out :=
  if !parentSet then .refused
  else match typed with
    | none => .needPin
    | some true => .opens
    | some false => .wrongPin

theorem away_never_opens_without_parent_pin (typed : Option Bool) : chooseAway false typed = .refused := by
  simp [chooseAway]

theorem away_opens_only_with_right_pin (p : Bool) (typed : Option Bool) (h : chooseAway p typed = .opens) :
    p = true ∧ typed = some true := by
  cases p <;> cases typed with
  | none => simp [chooseAway] at h
  | some b => cases b <;> simp [chooseAway] at h ⊢
  all_goals simp [chooseAway] at h

/-- Choosing a viewer with a Stremio PIN while Stremio is away. Whether it is the one already selected changes
    nothing: it goes through the same gate as a switch to it. `proven`: it is the main profile and this account's
    password was typed to sign in during this run. -/
def chooseStremioPinned (_isCurrent : Bool) (proven parentSet : Bool) (typed : Option Bool) : Out :=
  if proven then .opens else chooseAway parentSet typed

theorem current_guarded_like_switch (proven p : Bool) (typed : Option Bool) :
    chooseStremioPinned true proven p typed = chooseStremioPinned false proven p typed := rfl

theorem current_never_opens_unproven_without_parent_pin (typed : Option Bool) :
    chooseStremioPinned true false false typed = .refused := by
  simp [chooseStremioPinned, chooseAway]

/-- The proof is bound to the account that signed in (viewers.provenId): another account or a sign-out and it is
    gone, and it only ever counts for the main profile. -/
def provenFor (master : Bool) (provenId authId : Option Nat) : Bool :=
  master && provenId.isSome && provenId == authId

theorem proof_is_per_account (m : Bool) (a b : Nat) (h : a ≠ b) : provenFor m (some a) (some b) = false := by
  simp [provenFor, h]

theorem proof_needs_sign_in (m : Bool) (auth : Option Nat) : provenFor m none auth = false := by
  simp [provenFor]

theorem proof_only_main (p auth : Option Nat) : provenFor false p auth = false := by
  simp [provenFor]

/-- No owner is stranded: signing in again with the account's password opens the main profile, with no parental
    PIN and no Stremio. -/
theorem owner_recovers (a : Nat) (p : Bool) (typed : Option Bool) :
    chooseStremioPinned true (provenFor true (some a) (some a)) p typed = .opens := by
  simp [chooseStremioPinned, provenFor]

/-- parentPin.mayCreate: a new parental PIN opens Stremio-PIN viewers, so it is never made while the viewer in use
    is still locked (an override the locked user would make for themselves), and otherwise only from a profile that
    could open them (one with a Stremio PIN, the main one, or when no other has one). -/
def mayCreate (pinSet lockedNowB curStremioPin curMaster otherStremioPin : Bool) : Bool :=
  pinSet || (!lockedNowB && (curStremioPin || curMaster || !otherStremioPin))

theorem locked_never_creates (s m o : Bool) : mayCreate false true s m o = false := by
  simp [mayCreate]

theorem opened_owner_creates (o : Bool) : mayCreate false false false true o = true := by
  simp [mayCreate]

-- ---------------------------------------------------------------------------
-- 7. Removing the parental PIN
-- ---------------------------------------------------------------------------

structure Pins where
  parent : Bool
  locks : List Bool  -- each viewer's veraPin
  deriving DecidableEq, Repr

def clearParent (p : Pins) : Pins := { parent := false, locks := p.locks.map (fun _ => false) }

theorem no_orphan_lock (p : Pins) : (clearParent p).locks.all (· == false) = true := by
  simp [clearParent]

-- ---------------------------------------------------------------------------
-- 8. Purge
-- ---------------------------------------------------------------------------

/-- A viewer's own data goes only when its deletion is confirmed and nothing else claims the id. -/
def purge (confirmed listed aside aliasEnds : List Nat) (id : Nat) : Bool :=
  confirmed.contains id && !listed.contains id && !aside.contains id && !aliasEnds.contains id

theorem purge_spares_listed (c l a e : List Nat) (id : Nat) (h : l.contains id = true) : purge c l a e id = false := by
  unfold purge; rw [h]; simp

theorem purge_spares_aside (c l a e : List Nat) (id : Nat) (h : a.contains id = true) : purge c l a e id = false := by
  unfold purge; rw [h]; simp

theorem purge_spares_alias (c l a e : List Nat) (id : Nat) (h : e.contains id = true) : purge c l a e id = false := by
  unfold purge; rw [h]; simp

theorem purge_needs_confirmed (c l a e : List Nat) (id : Nat) (h : c.contains id = false) : purge c l a e id = false := by
  unfold purge; rw [h]; simp

/-- What a purge cleared is kept on the deleting device (stash) while the id is still deleted. -/
structure Kept where
  live : Option Nat
  stash : Option Nat

def purgeStep (go : Bool) (k : Kept) : Kept :=
  if go then { live := none, stash := k.live } else k

/-- Back in the list (two devices each deleted one of the last two, and this one was kept): its data comes back. -/
def restoreStep (listed : Bool) (k : Kept) : Kept :=
  if listed then
    match k.live with
    | none => { live := k.stash, stash := none }
    | some _ => { k with stash := none }
  else k

theorem overruled_comes_back (d : Nat) :
    (restoreStep true (purgeStep true { live := some d, stash := none })).live = some d := by
  simp [purgeStep, restoreStep]

theorem restore_never_overwrites (k : Kept) (d : Nat) (h : k.live = some d) : (restoreStep true k).live = some d := by
  unfold restoreStep; simp [h]

-- ---------------------------------------------------------------------------
-- 9. Create
-- ---------------------------------------------------------------------------

structure SP where
  id : Nat
  name : Nat
  deriving DecidableEq, Repr

def created (before : List Nat) (now : List SP) (name : Nat) : Option Nat :=
  match now.filter (fun p => !before.contains p.id && p.name == name) with
  | [p] => some p.id
  | _ => none

theorem created_is_named (before : List Nat) (now : List SP) (name id : Nat)
    (h : created before now name = some id) : ∃ p ∈ now, p.id = id ∧ p.name = name ∧ !before.contains p.id := by
  unfold created at h
  split at h
  · rename_i p hp
    have hm : p ∈ now.filter (fun p => !before.contains p.id && p.name == name) := by rw [hp]; simp
    simp at hm h
    exact ⟨p, hm.1, h, by simpa using hm.2.2, by simpa using hm.2.1⟩
  · simp at h

-- 'Other' from another device appears first, then 'New': New's id, not Other's
example : created [1] [⟨1, 0⟩, ⟨7, 5⟩, ⟨8, 6⟩] 6 = some 8 := by decide
-- two new profiles of the asked name (made on two devices at once): neither is claimed
example : created [1] [⟨1, 0⟩, ⟨7, 6⟩, ⟨8, 6⟩] 6 = none := by decide

-- ---------------------------------------------------------------------------
-- 10. Held viewer (syncMerge.viewers veraHeld, viewers.current / held / lockedNow)
-- ---------------------------------------------------------------------------

structure CV where
  id : Nat
  cap : Nat  -- kids or age cap, 0 = none
  deriving DecidableEq, Repr

/-- The merge's current viewer and held copy: `here` kept when it's still listed; deleted elsewhere with a cap, it is
held (its copy from this device); otherwise the first viewer. -/
def mergeCur (list : List CV) (here : Nat) (was : Option CV) : Nat × Option CV :=
  if list.any (fun x => x.id == here) then (here, none)
  else match was with
    | some w => if w.id == here && w.cap > 0 then (here, some w) else ((list.head?.map (·.id)).getD here, none)
    | none => ((list.head?.map (·.id)).getD here, none)

/-- viewers.current(): the listed one, else the held copy, else the first. -/
def effective (list : List CV) (st : Nat × Option CV) : Option CV :=
  match list.find? (fun x => x.id == st.1) with
  | some x => some x
  | none => match st.2 with
    | some h => if h.id == st.1 then some h else list.head?
    | none => list.head?

/-- viewers.lockedNow(): a held viewer always forces the picker. -/
def lockedHeld (st : Nat × Option CV) (base : Bool) : Bool := st.2.isSome || base

theorem held_keeps_cap (list : List CV) (w : CV) (hn : list.any (fun x => x.id == w.id) = false) (hc : w.cap > 0) :
    (effective list (mergeCur list w.id (some w))).map (·.cap) = some w.cap := by
  have hf : list.find? (fun x => x.id == w.id) = none := by
    rw [List.find?_eq_none]
    intro x hx
    have := List.any_eq_false.mp hn x hx
    simpa using this
  simp [mergeCur, hn, hc, effective, hf]

theorem held_forces_picker (list : List CV) (w : CV) (base : Bool) (hn : list.any (fun x => x.id == w.id) = false)
    (hc : w.cap > 0) : lockedHeld (mergeCur list w.id (some w)) base = true := by
  simp [mergeCur, hn, hc, lockedHeld]

-- the audit's case: kids Sam (cap 7) deleted elsewhere, Me (locked adult) left: Sam's cap stays in force
example : (effective [⟨1, 0⟩] (mergeCur [⟨1, 0⟩] 2 (some ⟨2, 7⟩))).map (·.cap) = some 7 := by decide
-- an adult deleted elsewhere: nothing to hold, the first viewer
example : mergeCur [⟨1, 0⟩] 2 (some ⟨2, 0⟩) = (1, none) := by decide

-- ---------------------------------------------------------------------------
-- 11. Partial read (veraStremio.reconcile)
-- ---------------------------------------------------------------------------

structure SV where
  id : Nat
  sid : Option Nat  -- the Stremio profile it follows
  kids : Nat
  deriving DecidableEq, Repr

def listed (read : List Nat) (y : SV) : Bool := read.any (fun s => y.sid == some s)

/-- One read of Stremio's list: the ones listed (found by profile among the list and the ones set aside) and the ones
set aside. Nothing is deleted (there is no `removed`). -/
def reconcileP (list aside : List SV) (read : List Nat) : List SV × List SV :=
  (read.filterMap (fun s => (list ++ aside).find? (fun y => y.sid == some s)),
   (list ++ aside).filter (fun y => !listed read y))

theorem partial_read_keeps (list aside : List SV) (read : List Nat) (y : SV) (hy : y ∈ list ++ aside)
    (hn : listed read y = false) : y ∈ (reconcileP list aside read).2 := by
  simp only [reconcileP, List.mem_filter]
  exact ⟨hy, by simp [hn]⟩

theorem listed_comes_back_whole (list aside : List SV) (read : List Nat) (y : SV) (s : Nat) (hs : s ∈ read)
    (hy : (list ++ aside).find? (fun z => z.sid == some s) = some y) : y ∈ (reconcileP list aside read).1 := by
  simp only [reconcileP, List.mem_filterMap]
  exact ⟨s, hs, hy⟩

-- the audit's case: Owner (profile 1) and Sam (profile 2, kids 7); a stale read lists only the owner: Sam is set aside
-- whole; the full list again brings Sam back with kids 7
def ownerSV : SV := ⟨10, some 1, 0⟩
def samSV : SV := ⟨11, some 2, 7⟩
example : reconcileP [ownerSV, samSV] [] [1] = ([ownerSV], [samSV]) := by decide
example : reconcileP [ownerSV] [samSV] [1, 2] = ([ownerSV, samSV], []) := by decide

-- ---------------------------------------------------------------------------
-- 12. Title owners (syncMerge.owners, libraryOwners with a base)
-- ---------------------------------------------------------------------------

/-- One title's owners from two devices and the account's copy both came from: an owner either side added stays,
one either side took off (it was in the base) goes. -/
def ownersMerge (b m t : List Nat) : List Nat :=
  (m ++ t).filter (fun x => !(b.contains x && (!m.contains x || !t.contains x)))

theorem owner_added_kept (b m t : List Nat) (x : Nat) (hb : b.contains x = false) (hx : x ∈ m ∨ x ∈ t) :
    x ∈ ownersMerge b m t := by
  simp only [ownersMerge, List.mem_filter, List.mem_append, hb, Bool.false_and, Bool.not_false, and_true]
  exact hx

theorem owner_removed_gone (b m t : List Nat) (x : Nat) (hb : b.contains x = true) (hm : m.contains x = false) :
    x ∉ ownersMerge b m t := by
  intro h
  have h2 := (List.mem_filter.mp h).2
  rw [hb, hm] at h2
  simp at h2

theorem owners_order_free (b m t : List Nat) (x : Nat) : x ∈ ownersMerge b m t ↔ x ∈ ownersMerge b t m := by
  simp only [ownersMerge, List.mem_filter, List.mem_append]
  constructor
  · rintro ⟨h1, h2⟩; exact ⟨h1.symm, by rw [Bool.or_comm]; exact h2⟩
  · rintro ⟨h1, h2⟩; exact ⟨h1.symm, by rw [Bool.or_comm]; exact h2⟩

-- the audit's case: main adds the title on one device, Pat on the other, before either syncs: both own it
example : ownersMerge [] [1] [2] = [1, 2] := by decide
-- Pat took it off on one device: it stays off
example : ownersMerge [1, 2] [1] [1, 2] = [1, 1] := by decide

-- ---------------------------------------------------------------------------
-- 13. At most eight (syncMerge.viewers, veraOver)
-- ---------------------------------------------------------------------------

def MAXV : Nat := 8

/-- The viewers ranked (the main one and Stremio's profiles first, then restricted ones, then the older id): the first
eight are listed, the rest wait whole in veraOver. -/
def capV (ranked : List Nat) : List Nat × List Nat := (ranked.take MAXV, ranked.drop MAXV)

theorem cap_holds (ranked : List Nat) : (capV ranked).1.length ≤ MAXV := by
  simp only [capV, List.length_take]
  exact Nat.min_le_left _ _

theorem cap_loses_none (ranked : List Nat) : (capV ranked).1 ++ (capV ranked).2 = ranked := by
  simp [capV, List.take_append_drop]

-- two devices at seven each add an eighth: nine ranked, eight listed, one waiting
example : capV [1, 2, 3, 4, 5, 6, 7, 8, 9] = ([1, 2, 3, 4, 5, 6, 7, 8], [9]) := by decide

-- ---------------------------------------------------------------------------
-- 14. Reset floor (store.markReset, cloudSync.forgetAccountStorage, store.load)
-- ---------------------------------------------------------------------------

/-- forgetAccountStorage's time: the clock, or one past the newest entry it clears. -/
def clearAt (clock : Nat) (entries : List Nat) : Nat := entries.foldl (fun n t => if t ≥ n then t + 1 else n) clock
/-- markReset: never earlier than the last clear. -/
def markReset (floor at_ : Nat) : Nat := max at_ floor
/-- store.load: a disk entry older than the floor is the cleared one's (written again cleared, not read back). -/
def revived (floor t : Nat) : Bool := !(t < floor)

theorem clear_after_entry (clock : Nat) (entries : List Nat) (t : Nat) (h : t ∈ entries) : t < clearAt clock entries := by
  unfold clearAt
  suffices ∀ (l : List Nat) (n : Nat), (t ∈ l → t < l.foldl (fun n t => if t ≥ n then t + 1 else n) n) ∧
      n ≤ l.foldl (fun n t => if t ≥ n then t + 1 else n) n from (this entries clock).1 h
  intro l
  induction l with
  | nil => intro n; simp
  | cons x xs ih =>
    intro n
    simp only [List.foldl_cons, List.mem_cons]
    have step : x < (if x ≥ n then x + 1 else n) ∧ n ≤ (if x ≥ n then x + 1 else n) := by
      split <;> omega
    refine ⟨?_, Nat.le_trans step.2 (ih _).2⟩
    rintro (rfl | hm)
    · exact Nat.lt_of_lt_of_le step.1 (ih _).2
    · exact (ih _).1 hm

theorem reset_monotone (floor at_ : Nat) : floor ≤ markReset floor at_ := Nat.le_max_right _ _

/-- A cleared entry stays cleared through any number of later clears, whatever their clock says. -/
theorem cleared_stays (clock : Nat) (entries : List Nat) (t : Nat) (h : t ∈ entries) (later : List Nat) :
    revived (later.foldl markReset (clearAt clock entries)) t = false := by
  have hlt := clear_after_entry clock entries t h
  suffices ∀ (l : List Nat) (f : Nat), t < f → t < l.foldl markReset f by simp [revived, this later _ hlt]
  intro l
  induction l with
  | nil => intro f hf; exact hf
  | cons x xs ih => intro f hf; exact ih _ (Nat.lt_of_lt_of_le hf (reset_monotone f x))

-- the audit's case: A's viewers written at 874, cleared at sign-out (875), then signing in to B in the same ms (874)
example : revived ([874].foldl markReset (clearAt 874 [874])) 874 = false := by decide
-- without markReset's max the second clear lowered the floor to 874 and A's copy came back
example : revived 874 874 = true := by decide

-- ---------------------------------------------------------------------------
-- 15. Watch stats per viewer (restrict.verdict / restrict.decide, every veraStats list method)
-- ---------------------------------------------------------------------------

/-- What `ages` knows about a title: never asked, a source didn't answer, looked up without a rating, or an age. -/
inductive Age where
  | unasked | failed | unrated | rated (age : Nat)
  deriving DecidableEq, Repr

/-- KID_GENRES, GROWN_GENRES, anything else. -/
inductive Genre where
  | kid | grown | other
  deriving DecidableEq, Repr

/-- What is known about a title. The same for every viewer. -/
structure Facts where
  age : Age := .unasked
  core : List Genre := []           -- coreMeta's genres; empty says nothing
  asked : Option (List Genre) := none -- restrict.genres: some [] = looked up, none found
  deriving DecidableEq, Repr

/-- "type:id". -/
abbrev Title := Nat × Nat

/-- The current viewer as `restrict` reads it. `limit` 0 is no Kids or age limit. -/
structure Looker where
  id : Nat
  limit : Nat := 0
  hidden : List Title := []
  statsHidden : List Title := []
  deriving DecidableEq, Repr

def genresOf (f : Facts) : Option (List Genre) := if f.core.isEmpty then f.asked else some f.core

/-- restrict.verdict: some true shows, some false keeps out, none isn't known yet. `allowed` is kidsAllow. -/
def verdict (allowed : List Title) (f : Facts) (v : Looker) (t : Title) : Option Bool :=
  if v.hidden.contains t then some false
  else if v.limit == 0 || allowed.contains t then some true
  else match f.age with
    | .unasked => none
    | .rated n => some (decide (n ≤ v.limit))
    | .failed => some false
    | .unrated => (genresOf f).map fun g => g.contains .kid && !g.contains .grown

/-- The stats filter: only a plain yes counts, and never a title under Hide from stats. -/
def statsShow (allowed : List Title) (f : Facts) (v : Looker) (t : Title) : Bool :=
  verdict allowed f v t == some true && !v.statsHidden.contains t

/-- A diary line, a watch day or a listed title: anything about one title. -/
structure Item where
  title : Title
  secs : Nat := 0
  deriving DecidableEq, Repr

/-- What History, totals, people, streaks, slides and lists are worked out from. -/
def visible (allowed : List Title) (facts : Title → Facts) (v : Looker) (items : List Item) : List Item :=
  items.filter fun i => statsShow allowed (facts i.title) v i.title

theorem unknown_is_excluded (allowed : List Title) (f : Facts) (v : Looker) (t : Title)
    (h : verdict allowed f v t = none) : statsShow allowed f v t = false := by simp [statsShow, h]

/-- Only a viewer with a limit ever has to wait for a lookup, so only Kids stats can miss a title for that. -/
theorem no_limit_never_waits (allowed : List Title) (f : Facts) (v : Looker) (t : Title) (h : v.limit = 0) :
    verdict allowed f v t = some (!v.hidden.contains t) := by
  unfold verdict
  cases v.hidden.contains t <;> simp [h]

/-- A title in a Kids viewer's stats was let through by a parent, is rated within the limit, or has no rating, a
kids genre and no grown-up one. A failed lookup is none of these. -/
theorem kids_see_only (allowed : List Title) (f : Facts) (v : Looker) (t : Title) (hk : v.limit ≠ 0)
    (h : statsShow allowed f v t = true) :
    v.hidden.contains t = false ∧ v.statsHidden.contains t = false ∧
    (allowed.contains t = true ∨ (∃ n, f.age = .rated n ∧ n ≤ v.limit) ∨
      (f.age = .unrated ∧ ∃ g, genresOf f = some g ∧ g.contains .kid = true ∧ g.contains .grown = false)) := by
  simp only [statsShow, Bool.and_eq_true, beq_iff_eq, Bool.not_eq_true'] at h
  obtain ⟨hv, hs⟩ := h
  unfold verdict at hv
  cases hh : v.hidden.contains t with
  | true => simp only [hh, ite_true] at hv; simp at hv
  | false =>
    refine ⟨rfl, hs, ?_⟩
    cases ha : allowed.contains t with
    | true => exact Or.inl rfl
    | false =>
      have hl : (v.limit == 0) = false := by simp [hk]
      rw [hh, ha, hl] at hv
      simp only [Bool.false_or, Bool.false_eq_true, ite_false] at hv
      cases hage : f.age with
      | unasked => simp [hage] at hv
      | failed => simp [hage] at hv
      | rated n => simp only [hage, Option.some.injEq, decide_eq_true_eq] at hv; exact Or.inr (Or.inl ⟨n, rfl, hv⟩)
      | unrated =>
        simp only [hage, Option.map_eq_some_iff, Bool.and_eq_true, Bool.not_eq_true'] at hv
        obtain ⟨g, hg, hkid, hgrown⟩ := hv
        exact Or.inr (Or.inr ⟨rfl, g, hg, hkid, hgrown⟩)

/-- The viewer's own Hide wins over a parent's allow list. -/
theorem hidden_beats_allowed (allowed : List Title) (f : Facts) (v : Looker) (t : Title)
    (h : v.hidden.contains t = true) : statsShow allowed f v t = false := by
  unfold statsShow verdict
  rw [h]
  rfl

/-- A title kept out changes no number, whatever is counted from the lines. -/
theorem excluded_changes_nothing {α : Type} (count : List Item → α) (allowed : List Title) (facts : Title → Facts)
    (v : Looker) (a b : List Item) (x : Item) (h : statsShow allowed (facts x.title) v x.title = false) :
    count (visible allowed facts v (a ++ x :: b)) = count (visible allowed facts v (a ++ b)) := by
  simp [visible, List.filter_append, h]

/-- A younger limit never shows a title an older one keeps out. -/
theorem younger_sees_no_more (allowed : List Title) (f : Facts) (v : Looker) (young : Nat) (t : Title)
    (hy : young ≠ 0) (hle : young ≤ v.limit) (h : statsShow allowed f { v with limit := young } t = true) :
    statsShow allowed f v t = true := by
  have hv : v.limit ≠ 0 := by omega
  have e1 : (young == 0) = false := by simp [hy]
  have e2 : (v.limit == 0) = false := by simp [hv]
  revert h
  simp only [statsShow, verdict, e1, e2]
  cases v.hidden.contains t <;> cases allowed.contains t <;> cases f.age <;> simp
  intro h1 h2
  exact ⟨by omega, h2⟩

-- Whose verdict ----------------------------------------------------------------

/-- One stats answer. A title's facts can take seconds to arrive, and `restrict` reads whoever is current when it is
asked, so each item carries the viewer it was judged under. Anything not judged under the asking viewer, as that
viewer still is, drops the whole answer. -/
def statsAnswer (allowed : List Title) (facts : Title → Facts) (asker : Looker) (judged : List (Looker × Item)) :
    Option (List Item) :=
  if judged.all (fun p => p.1 == asker) then
    some ((judged.filter fun p => statsShow allowed (facts p.2.title) p.1 p.2.title).map (·.2))
  else none

theorem answer_is_the_askers (allowed : List Title) (facts : Title → Facts) (asker : Looker)
    (judged : List (Looker × Item)) (out : List Item) (h : statsAnswer allowed facts asker judged = some out) :
    out = visible allowed facts asker (judged.map (·.2)) := by
  unfold statsAnswer at h
  split at h
  · rename_i hall
    rw [← Option.some.inj h]
    clear h
    induction judged with
    | nil => rfl
    | cons p ps ih =>
      simp only [List.all_cons, Bool.and_eq_true, beq_iff_eq] at hall
      have := ih hall.2
      simp only [visible, List.map_cons, List.filter_cons, hall.1] at this ⊢
      split <;> simp [this]
  · exact absurd h (by simp)

private def film : Title := (0, 1)
private def grown : Facts := { age := .rated 17 }
private def parent : Looker := { id := 1 }
private def child : Looker := { id := 2, limit := 7 }

/-- A switch while an answer is worked out drops it. -/
theorem switch_drops_the_answer (allowed : List Title) (facts : Title → Facts) (a b : Looker) (x y : Item)
    (h : a ≠ b) : statsAnswer allowed facts a [(a, x), (b, y)] = none := by
  simp [statsAnswer, Ne.symm h]

example : statsAnswer [] (fun _ => grown) parent [(parent, ⟨film, 60⟩)] = some [⟨film, 60⟩] := by decide
example : statsAnswer [] (fun _ => grown) child [(child, ⟨film, 60⟩)] = some [] := by decide

/-- Why no verdict is stored: `cache` as "title -> yes or no" hands the parent's yes to the child... -/
def fromCache (cache : List (Title × Bool)) (fresh : Bool) (t : Title) : Bool :=
  ((cache.find? fun p => p.1 == t).map (·.2)).getD fresh

theorem stored_verdict_leaks :
    ∃ (p c : Looker) (f : Facts) (t : Title), statsShow [] f c t = false ∧
      fromCache [(t, statsShow [] f p t)] (statsShow [] f c t) t = true :=
  ⟨parent, child, grown, film, by decide, by decide⟩

/-- ...and one stored per viewer is wrong as soon as a parent lowers that viewer's limit. -/
theorem stored_per_viewer_goes_stale :
    ∃ (before after : Looker) (f : Facts) (t : Title), before.id = after.id ∧ statsShow [] f after t = false ∧
      fromCache [(t, statsShow [] f before t)] (statsShow [] f after t) t = true :=
  ⟨{ child with limit := 17 }, child, grown, film, rfl, by decide, by decide⟩

-- Warming the facts ------------------------------------------------------------

/-- `ages.get`: a title already looked up isn't asked again. -/
def withAge (gotAge : Age) (f : Facts) : Facts := if f.age = .unasked then { f with age := gotAge } else f

/-- restrict.decide: nothing when the viewer already has an answer; else the age, then the genres if that wasn't
enough. `gotGenres` none is a failed details lookup: nothing is stored, the genres stay unknown. (`restrict.decide`
stores a failure as "no genres" until the stats service lands; `failed_details_as_no_genres` is why that changes.) -/
def warm (allowed : List Title) (v : Looker) (t : Title) (gotAge : Age) (gotGenres : Option (List Genre))
    (f : Facts) : Facts :=
  if (verdict allowed f v t).isSome then f
  else
    if (verdict allowed (withAge gotAge f) v t).isSome then withAge gotAge f
    else { withAge gotAge f with asked := gotGenres }

/-- After it, with the details in, a title is a yes or a no: nothing stays excluded for being unknown. -/
theorem warm_answers (allowed : List Title) (v : Looker) (t : Title) (a : Age) (g : Option (List Genre)) (f : Facts)
    (ha : a ≠ .unasked) (hg : g ≠ none) : (verdict allowed (warm allowed v t a g f) v t).isSome = true := by
  obtain ⟨g, rfl⟩ := Option.ne_none_iff_exists'.mp hg
  unfold warm
  split
  · assumption
  · split
    · assumption
    · have hw : (withAge a f).age ≠ .unasked := by
        unfold withAge
        split
        · exact ha
        · assumption
      generalize withAge a f = k at hw ⊢
      unfold verdict genresOf
      cases v.hidden.contains t <;> cases (v.limit == 0 || allowed.contains t) <;> cases hk : k.age <;>
        cases hc : k.core.isEmpty <;> simp_all

/-- The facts are shared, the answers aren't: one viewer's lookup only fills gaps, it never turns another viewer's
yes or no around. -/
theorem warming_spares_other_viewers (allowed : List Title) (v w : Looker) (t : Title) (a : Age)
    (g : Option (List Genre)) (f : Facts) (b : Bool) (h : verdict allowed f w t = some b) :
    verdict allowed (warm allowed v t a g f) w t = some b := by
  unfold warm
  split
  · exact h
  · rename_i h1
    revert h h1
    unfold withAge verdict genresOf
    cases v.hidden.contains t <;> cases w.hidden.contains t <;> cases allowed.contains t <;>
      cases (v.limit == 0) <;> cases (w.limit == 0) <;> cases hf : f.age <;> cases hc : f.core.isEmpty <;>
      cases ho : f.asked <;> simp_all

/-- A failed details lookup leaves a children's film without a rating unknown: out of Kids stats for now (`statsShow` is
no), asked again next time, and in as soon as a lookup works. -/
theorem failed_details_are_asked_again :
    let f := warm [] child film .unrated none {}
    verdict [] f child film = none ∧ statsShow [] f child film = false ∧
    ∃ g, verdict [] (warm [] child film .unrated (some g) f) child film = some true := by
  exact ⟨rfl, rfl, [.kid], rfl⟩

/-- Stored as "no genres" it is an answer, and `decide` never asks again: out until the app restarts. -/
theorem failed_details_as_no_genres (g : Option (List Genre)) :
    let f := warm [] child film .unrated (some []) {}
    verdict [] f child film = some false ∧ warm [] child film .unrated g f = f := by
  exact ⟨rfl, rfl⟩

/-! ## A PIN whose check ends after a switch -/

/-- What the parental PIN opens (Settings, "Allow with PIN"): the viewer it was given for, while they and their account
are still the ones here. `asked` and `here` are viewer and account; `here` is read in the same step that opens, not when
the check ended. -/
def pinOpens (asked here : Nat × Nat) (right : Bool) : Bool := right && asked == here

theorem late_pin_opens_nothing (asked here : Nat × Nat) (right : Bool) (h : asked ≠ here) :
    pinOpens asked here right = false := by
  simp [pinOpens, h]

theorem wrong_pin_opens_nothing (asked here : Nat × Nat) : pinOpens asked here false = false := by
  simp [pinOpens]

theorem right_pin_opens (asked : Nat × Nat) : pinOpens asked asked true = true := by
  simp [pinOpens]

end Vera.ViewerSafety
