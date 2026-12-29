/- Zero-server seek previews from a small 480p/720p copy (Android phone: SeekPreviewRules.kt, SeekPreviewController.kt,
   SeekPreviewCache.kt, SeekPreviewCard.kt; JS: vera/playback/seek-preview.js).
   A small picture above the finger while dragging the seek bar. The film never suffers: no request while buffering, while
   borrowed sound is busy, on mobile/metered/VPN, on a slow line, on low-RAM hardware, or below strict BorrowPace floors.
   Adult (18+) titles are never written to disk, and revoking 18+ drops every frame immediately. Dragging never seeks the
   video; only letting go does (SeekSpec). -/
namespace SeekPreview

/-! ## 1. Priority under BorrowPace (strictly below Borrow Audio) -/

def oneReq : Nat := 1000
def fullBucket : Nat := 150 * oneReq
def audioReserve : Nat := 20 * oneReq
def dragFloor : Nat := 40 * oneReq
def idleFloor : Nat := 80 * oneReq
def idleBufferMs : Nat := 30000

inductive Mode | idle | drag deriving DecidableEq

def floorFor : Mode → Nat
  | .idle => idleFloor
  | .drag => dragFloor

def maySpendPace (mode : Mode) (left : Nat) : Bool :=
  decide (floorFor mode ≤ left)

def requestsSent (mode : Mode) (left : Nat) : Nat :=
  if maySpendPace mode left then 1 else 0

theorem c2_priority_below_audio_drag (left : Nat) (h : left < dragFloor) :
    requestsSent .drag left = 0 := by
  simp [requestsSent, maySpendPace, floorFor, Nat.not_le.mpr h]

theorem c2_priority_below_audio_idle (left : Nat) (h : left < idleFloor) :
    requestsSent .idle left = 0 := by
  simp [requestsSent, maySpendPace, floorFor, Nat.not_le.mpr h]

theorem c2_preserves_audio_reserve (mode : Mode) (left : Nat) (h : maySpendPace mode left = true) :
    audioReserve ≤ left - oneReq := by
  simp [maySpendPace] at h
  cases mode <;> simp [floorFor, dragFloor, idleFloor, audioReserve, oneReq] at h ⊢ <;> omega

theorem c2_idle_stricter_than_drag : dragFloor < idleFloor := by decide

theorem c2_audio_reserve_below_drag : audioReserve < dragFloor := by decide

/-! ## 2. Environment and donor eligibility (hard off-switches) -/

def maxRes : Nat := 720
/-- 5.0 Mb/s expressed in whole tenths of a Mb/s. -/
def maxRateTenths : Nat := 50
/-- 15.0 Mb/s expressed in whole tenths of a Mb/s. -/
def minSpeedTenths : Nat := 150
def minHeapMb : Nat := 256
def minCores : Nat := 4
def closeMs : Nat := 500

def sameLength (videoMs copyMs : Nat) : Bool :=
  decide (0 < videoMs) && decide (0 < copyMs) &&
  decide (videoMs ≤ copyMs + closeMs) && decide (copyMs ≤ videoMs + closeMs)

structure Env where
  enabled : Bool
  /-- The player is on the screen: not in the background, not the small window -/
  onScreen : Bool
  wifiOrEthernet : Bool
  metered : Bool
  vpn : Bool
  /-- Known connection speed in tenths of a Mb/s, if measured. -/
  speedTenths : Option Nat
  hadBandwidthStall : Bool
  lowRam : Bool
  maxHeapMb : Nat
  cpuCores : Nat
  streaming : Bool
  localFile : Bool
  videoBuffering : Bool
  borrowPriming : Bool
  borrowStarving : Bool
  bufferedMs : Nat
  paceLeft : Nat
  deriving DecidableEq

structure Donor where
  durationMs : Nat
  hasCopyMap : Bool
  res : Nat
  rateTenths : Nat
  eightBitSdr : Bool
  codecSupported : Bool
  ready : Bool          -- `mayOpen`: known to be cached, or the film itself
  offTitle : Bool
  clip : Bool
  cam : Bool
  adultAllowed : Bool   -- live 18+ verdict allowed this donor
  deriving DecidableEq

def speedOk : Option Nat → Bool
  | none => true
  | some s => decide (minSpeedTenths ≤ s)

def envAllowed (e : Env) : Bool :=
  e.enabled &&
  e.onScreen &&
  e.wifiOrEthernet &&
  !e.metered &&
  !e.vpn &&
  speedOk e.speedTenths &&
  !e.hadBandwidthStall &&
  !e.lowRam &&
  decide (minHeapMb ≤ e.maxHeapMb) &&
  decide (minCores ≤ e.cpuCores) &&
  e.streaming &&
  !e.localFile &&
  !e.videoBuffering &&
  !e.borrowPriming &&
  !e.borrowStarving

def donorEligible (videoMs : Nat) (d : Donor) : Bool :=
  (sameLength videoMs d.durationMs || d.hasCopyMap) &&
  decide (0 < d.res) && decide (d.res ≤ maxRes) &&
  decide (0 < d.rateTenths) && decide (d.rateTenths ≤ maxRateTenths) &&
  d.eightBitSdr &&
  d.codecSupported &&
  d.ready &&
  !d.offTitle &&
  !d.clip &&
  !d.cam &&
  d.adultAllowed

def canFetch (mode : Mode) (e : Env) (videoMs : Nat) (d : Donor) : Bool :=
  envAllowed e &&
  donorEligible videoMs d &&
  maySpendPace mode e.paceLeft &&
  match mode with
  | .idle => decide (idleBufferMs ≤ e.bufferedMs)
  | .drag => true

theorem c2_off_when_not_on_screen (mode : Mode) (e : Env) (v : Nat) (d : Donor) (h : e.onScreen = false) :
    canFetch mode e v d = false := by
  simp [canFetch, envAllowed, h]

/-- Nobody asked for these copies, so one that doesn't say it's cached is left alone, also when no copy in the list says so.
    (Borrowed sound, which the viewer picks, takes one then.) -/
def mayOpen (saysCached itself : Bool) : Bool := saysCached || itself

theorem c2_unsaid_cache_is_not_opened : mayOpen false false = false := rfl

/-- A film whose length isn't known yet has no copy of the same length. -/
theorem c2_unknown_length_never_matches (copyMs : Nat) : sameLength 0 copyMs = false := by
  simp [sameLength]

theorem c2_off_when_metered (mode : Mode) (e : Env) (v : Nat) (d : Donor) (h : e.metered = true) :
    canFetch mode e v d = false := by
  simp [canFetch, envAllowed, h]

theorem c2_off_when_not_wifi_or_eth (mode : Mode) (e : Env) (v : Nat) (d : Donor) (h : e.wifiOrEthernet = false) :
    canFetch mode e v d = false := by
  simp [canFetch, envAllowed, h]

theorem c2_off_when_vpn (mode : Mode) (e : Env) (v : Nat) (d : Donor) (h : e.vpn = true) :
    canFetch mode e v d = false := by
  simp [canFetch, envAllowed, h]

theorem c2_off_when_slow (mode : Mode) (e : Env) (v : Nat) (d : Donor) (s : Nat)
    (hs : e.speedTenths = some s) (hlow : s < minSpeedTenths) :
    canFetch mode e v d = false := by
  simp [canFetch, envAllowed, hs, speedOk, Nat.not_le.mpr hlow]

theorem c2_off_when_low_ram (mode : Mode) (e : Env) (v : Nat) (d : Donor) (h : e.lowRam = true) :
    canFetch mode e v d = false := by
  simp [canFetch, envAllowed, h]

theorem c2_off_when_buffering (mode : Mode) (e : Env) (v : Nat) (d : Donor) (h : e.videoBuffering = true) :
    canFetch mode e v d = false := by
  simp [canFetch, envAllowed, h]

theorem c2_off_when_borrow_busy (mode : Mode) (e : Env) (v : Nat) (d : Donor)
    (h : e.borrowPriming = true ∨ e.borrowStarving = true) :
    canFetch mode e v d = false := by
  rcases h with hp | hs
  · simp [canFetch, envAllowed, hp]
  · simp [canFetch, envAllowed, hs]

theorem c2_off_when_mismatch (mode : Mode) (e : Env) (v : Nat) (d : Donor)
    (hl : sameLength v d.durationMs = false) (hm : d.hasCopyMap = false) :
    canFetch mode e v d = false := by
  simp [canFetch, donorEligible, hl, hm]

theorem c2_off_when_too_big (mode : Mode) (e : Env) (v : Nat) (d : Donor)
    (h : maxRes < d.res ∨ maxRateTenths < d.rateTenths) :
    canFetch mode e v d = false := by
  rcases h with hr | hb
  · simp [canFetch, donorEligible, Nat.not_le.mpr hr]
  · simp [canFetch, donorEligible, Nat.not_le.mpr hb]

theorem c2_off_when_hdr_or_10bit (mode : Mode) (e : Env) (v : Nat) (d : Donor) (h : d.eightBitSdr = false) :
    canFetch mode e v d = false := by
  simp [canFetch, donorEligible, h]

theorem c2_never_opens_uncached (mode : Mode) (e : Env) (v : Nat) (d : Donor) (h : d.ready = false) :
    canFetch mode e v d = false := by
  simp [canFetch, donorEligible, h]

theorem c2_idle_waits_for_buffer (e : Env) (v : Nat) (d : Donor) (h : e.bufferedMs < idleBufferMs) :
    canFetch .idle e v d = false := by
  simp [canFetch, Nat.not_le.mpr h]

/-! ## 3. 18+ and viewer isolation -/

/-- [adult]: marked when it started or by the time the copies were asked for. [cleared]: the viewer's pictures were deleted
    (signing out, Delete my data) since this player opened. -/
def mayWriteDisk (adult stillAllowed viewerKnown cleared : Bool) : Bool :=
  !adult && stillAllowed && viewerKnown && !cleared

def mayShowFrame (stillAllowed : Bool) : Bool :=
  stillAllowed

theorem c2_adult_never_on_disk (stillAllowed viewerKnown cleared : Bool) :
    mayWriteDisk true stillAllowed viewerKnown cleared = false := by simp [mayWriteDisk]

theorem c2_revoked_blocks_disk (adult viewerKnown cleared : Bool) :
    mayWriteDisk adult false viewerKnown cleared = false := by simp [mayWriteDisk]

theorem c2_unknown_viewer_never_on_disk (adult stillAllowed cleared : Bool) :
    mayWriteDisk adult stillAllowed false cleared = false := by simp [mayWriteDisk]

theorem c2_nothing_comes_back_after_clearing (adult stillAllowed viewerKnown : Bool) :
    mayWriteDisk adult stillAllowed viewerKnown true = false := by simp [mayWriteDisk]

theorem c2_revoked_blocks_display :
    mayShowFrame false = false := rfl

/-! ## 4. Near-finger priority ordering -/

def slotDist (target slot : Nat) : Nat :=
  if slot ≥ target then slot - target else target - slot

def closer (target a b : Nat) : Bool :=
  slotDist target a < slotDist target b || (slotDist target a == slotDist target b && a < b)

def pickBest (target : Nat) : List Nat → Option Nat
  | [] => none
  | x :: xs =>
    match pickBest target xs with
    | none => some x
    | some y => if closer target x y then some x else some y

theorem pickBest_mem (target : Nat) : ∀ (xs : List Nat) (r : Nat), pickBest target xs = some r → r ∈ xs
  | [], _, h => by simp [pickBest] at h
  | x :: xs, r, h => by
    unfold pickBest at h
    split at h
    · cases h; exact List.mem_cons_self
    · rename_i y hy
      split at h
      · cases h; exact List.mem_cons_self
      · exact List.mem_cons_of_mem x (pickBest_mem target xs r (by simpa [hy] using h))

theorem pickBest_min_dist (target : Nat) : ∀ (xs : List Nat) (r : Nat), pickBest target xs = some r →
    ∀ z ∈ xs, slotDist target r ≤ slotDist target z
  | [], _, h, _, _ => by simp [pickBest] at h
  | [x], r, h, z, hz => by
    simp [pickBest] at h
    subst h
    simp at hz
    subst hz
    exact Nat.le_refl _
  | x :: a :: as, r, h, z, hz => by
    have hcons : ∃ y, pickBest target (a :: as) = some y := by
      unfold pickBest
      cases pickBest target as with
      | none => exact ⟨a, rfl⟩
      | some w => cases hc : closer target a w <;> simp [hc]
    obtain ⟨y, hy⟩ := hcons
    have ih := pickBest_min_dist target (a :: as) y hy
    rw [pickBest.eq_2, hy] at h
    dsimp only at h
    by_cases hcl : closer target x y = true
    · rw [ite_eq_left hcl] at h; cases h
      rcases List.mem_cons.mp hz with rfl | hmem
      · exact Nat.le_refl _
      · have hyz := ih z hmem
        simp [closer] at hcl
        rcases hcl with hlt | ⟨heq, _⟩ <;> omega
    · rw [ite_eq_right hcl] at h; cases h
      rcases List.mem_cons.mp hz with rfl | hmem
      · simp [closer] at hcl; omega
      · exact ih z hmem

theorem c2_finger_order (target : Nat) (uncached : List Nat) (r : Nat) (h : pickBest target uncached = some r) :
    r ∈ uncached ∧ ∀ z ∈ uncached, slotDist target r ≤ slotDist target z :=
  ⟨pickBest_mem target uncached r h, pickBest_min_dist target uncached r h⟩

/-! ## 5. Drag never seeks (composes with SeekSpec) -/

inductive Touch | start | move | finish | cancel deriving DecidableEq

structure DragResult where
  previewActive : Bool
  seekIssued : Bool
  deriving DecidableEq

def onTouch : Touch → DragResult
  | .start => ⟨true, false⟩
  | .move => ⟨true, false⟩
  | .finish => ⟨false, true⟩
  | .cancel => ⟨false, false⟩

theorem c2_drag_never_seeks : (onTouch .start).seekIssued = false ∧ (onTouch .move).seekIssued = false :=
  ⟨rfl, rfl⟩

theorem c2_cancel_never_seeks : (onTouch .cancel).seekIssued = false := rfl

theorem c2_finish_seeks_and_hides_preview : (onTouch .finish) = ⟨false, true⟩ := rfl

/-! ## 6. Card horizontal clamping -/

def clampLeft (containerW centerX cardW : Nat) : Nat :=
  let half := cardW / 2
  if cardW ≥ containerW then 0
  else if centerX ≤ half then 0
  else if centerX - half ≥ containerW - cardW then containerW - cardW
  else centerX - half

theorem c2_card_clamped (containerW centerX cardW : Nat) (hfit : cardW ≤ containerW) :
    clampLeft containerW centerX cardW + cardW ≤ containerW := by
  unfold clampLeft
  dsimp only
  split
  · omega
  · split
    · omega
    · split <;> omega

/-! ## 7. Adaptive MKV read window bounds -/

def minWindowBytes : Nat := 24 * 1024
def maxWindowBytes : Nat := 128 * 1024

def clampWindow (bytes : Nat) : Nat :=
  min maxWindowBytes (max minWindowBytes bytes)

theorem c2_window_bounded (bytes : Nat) :
    minWindowBytes ≤ clampWindow bytes ∧ clampWindow bytes ≤ maxWindowBytes := by
  unfold clampWindow minWindowBytes maxWindowBytes
  omega

/-! ## 8. Never an empty box for long -/

def mostWaitMs : Nat := 2000

inductive Shown | picture | tile | timePill deriving DecidableEq

/-- What's above the finger. [coming]: a request for this drag went out and hasn't ended. -/
def shown (hasPicture coming : Bool) (waitedMs : Nat) : Shown :=
  if hasPicture then .picture
  else if coming && decide (waitedMs < mostWaitMs) then .tile
  else .timePill

theorem c2_no_tile_without_a_request (hasPicture : Bool) (ms : Nat) : shown hasPicture false ms ≠ .tile := by
  cases hasPicture <;> simp [shown]

theorem c2_tile_ends (hasPicture coming : Bool) (ms : Nat) (h : mostWaitMs ≤ ms) : shown hasPicture coming ms ≠ .tile := by
  cases hasPicture <;> simp [shown, Nat.not_lt.mpr h]

/-! ## 9. Each picture is fetched once while nobody drags -/

/-- The pictures fetched ahead, in order. One counts as known once it was tried, also when it failed or left the memory. -/
def ahead : List Nat → List Nat → List Nat
  | [], _ => []
  | s :: rest, known => if s ∈ known then ahead rest known else s :: ahead rest (s :: known)

theorem ahead_skips_known : ∀ (slots known : List Nat) (s : Nat), s ∈ known → s ∉ ahead slots known
  | [], _, _, _ => by simp [ahead]
  | x :: rest, known, s, h => by
    unfold ahead
    split
    · exact ahead_skips_known rest known s h
    · rename_i hx
      intro hm
      rcases List.mem_cons.mp hm with rfl | hm
      · exact hx h
      · exact ahead_skips_known rest (x :: known) s (List.mem_cons_of_mem x h) hm

theorem c2_ahead_once : ∀ (slots known : List Nat), (ahead slots known).Nodup
  | [], _ => by simp [ahead]
  | x :: rest, known => by
    unfold ahead
    split
    · exact c2_ahead_once rest known
    · exact List.nodup_cons.mpr
        ⟨ahead_skips_known rest (x :: known) x List.mem_cons_self, c2_ahead_once rest (x :: known)⟩

end SeekPreview
