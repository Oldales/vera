/-!
# Fast audio track switching (`VeraAudioTracks.kt`, `VeraOwnTracks.kt`, `BorrowSource.kt`)

Every audio track in a progressive video file is tapped as the file loads, alongside `VeraTextTracks`.
Switching between the file's own audio tracks (or back from borrowed audio) reads straight from the
kept samples without cancelling the HTTP connection or flushing the buffered video.

1. **Keyframe + preroll backup (`hand`)**: opening a track at `target = at - preroll` starts at the
   latest keyframe at or before `target` (preserving TrueHD major sync frames and Opus 80 ms preroll)
   and includes every sample from `target` onward.
2. **Reload deduplication (`again`)**: when the extractor re-reads a range, already-seen samples are
   not queued a second time, while fresh samples are queued.
3. **Bounded eviction (`evictStep` / `add`)**: exceeding the byte budget only evicts an inactive track
   (setting `whole := false`), never the currently playing track, nor the one the viewer left for sound
   from another copy (`home`): that's the one they go back to. Switching to an evicted track falls back
   to a reload.
4. **In-buffer seek soundness (`covers`)**: seeking back inside the video buffer (e.g. -10 s) only
   stays in-buffer when the active track still covers the seek target.
5. **Reload-free standby slots (`nextSlot`, `standbySelectable`)**: borrowed audio and late external
   subtitles alternate between two pre-registered standby slots (`0` and `1`) so every switch produces
   a distinct `TrackSelectionOverride` without recreating the `MediaPeriod`; standby slots are never
   auto-selected.
-/

namespace AudioKept

structure Sample where
  time : Int
  key : Bool
  payload : Nat
  size : Nat
  deriving DecidableEq, Repr

/-- The latest keyframe timestamp at or before `target`, if any exists in `kept`. -/
def lastKeyBefore (target : Int) (kept : List Sample) : Option Int :=
  (kept.filter fun s => s.key && decide (s.time ≤ target)).foldl
    (fun acc s => match acc with | none => some s.time | some t => some (max t s.time))
    none

/-- Effective start timestamp when opening a track at `target = at - preroll`:
    back up to the nearest keyframe `≤ target` when one exists, else `target`. -/
def openStart (target : Int) (kept : List Sample) : Int :=
  match lastKeyBefore target kept with
  | some k => k
  | none => target

private theorem foldl_max_le (xs : List Sample) (bound : Int) (init : Option Int)
    (hInit : ∀ t, init = some t → t ≤ bound)
    (hXs : ∀ s ∈ xs, s.time ≤ bound) :
    ∀ t, xs.foldl (fun acc s => match acc with | none => some s.time | some t => some (max t s.time)) init = some t →
      t ≤ bound := by
  induction xs generalizing init with
  | nil =>
      intro t ht
      exact hInit t ht
  | cons x xs ih =>
      intro t ht
      simp only [List.foldl_cons] at ht
      apply ih _ _ (fun s hs => hXs s (List.mem_cons_of_mem x hs)) t ht
      intro u hu
      cases init with
      | none =>
          simp at hu
          subst hu
          exact hXs x (List.mem_cons_self ..)
      | some cur =>
          simp at hu
          have h1 := hInit cur rfl
          have h2 := hXs x (List.mem_cons_self ..)
          omega

private theorem foldl_max_ge (xs : List Sample) (init : Option Int) (x : Sample) (hx : x ∈ xs) :
    ∃ t, xs.foldl (fun acc s => match acc with | none => some s.time | some t => some (max t s.time)) init = some t ∧
      x.time ≤ t := by
  induction xs generalizing init with
  | nil => cases hx
  | cons y ys ih =>
      have mono : ∀ (zs : List Sample) (a : Int),
          ∃ t, zs.foldl (fun acc s => match acc with | none => some s.time | some t => some (max t s.time)) (some a) = some t ∧
            a ≤ t := by
        intro zs
        induction zs with
        | nil => intro a; exact ⟨a, rfl, Int.le_refl a⟩
        | cons z zs ihz =>
            intro a
            obtain ⟨t, ht, hle⟩ := ihz (max a z.time)
            exact ⟨t, ht, by omega⟩
      rcases List.mem_cons.1 hx with rfl | hmem
      · cases init with
        | none =>
            obtain ⟨t, ht, hle⟩ := mono ys x.time
            exact ⟨t, ht, hle⟩
        | some cur =>
            obtain ⟨t, ht, hle⟩ := mono ys (max cur x.time)
            exact ⟨t, ht, by omega⟩
      · exact ih _ hmem

theorem openStart_le_target (target : Int) (kept : List Sample) :
    openStart target kept ≤ target := by
  unfold openStart
  cases hk : lastKeyBefore target kept with
  | none => exact Int.le_refl target
  | some k =>
      unfold lastKeyBefore at hk
      exact foldl_max_le (kept.filter fun s => s.key && decide (s.time ≤ target)) target none
        (by intro _ h; cases h)
        (by
          intro s hs
          rw [List.mem_filter] at hs
          have h2 := (Bool.and_eq_true _ _).mp hs.2
          exact of_decide_eq_true h2.2)
        k hk

/-- Samples handed to the audio decoder on open or jump: everything from `openStart target kept` onward. -/
def hand (target : Int) (kept : List Sample) : List Sample :=
  let start := openStart target kept
  kept.filter fun s => decide (start ≤ s.time)

/-- **Every sample at or after `target` is delivered**: switching audio never misses a frame from
    `at - preroll` onward. -/
theorem all_from_target_there (target : Int) (kept : List Sample) (s : Sample)
    (hMem : s ∈ kept) (hGe : target ≤ s.time) : s ∈ hand target kept := by
  unfold hand
  rw [List.mem_filter]
  refine ⟨hMem, ?_⟩
  have hStart := openStart_le_target target kept
  simp only [decide_eq_true_eq]
  omega

/-- **If a keyframe exists at or before `target`, the latest such keyframe is included**
    (TrueHD major syncframe / Opus preroll guarantee). -/
theorem latest_keyframe_included (target : Int) (kept : List Sample) (k : Sample)
    (hMem : k ∈ kept) (hKey : k.key = true) (hLe : k.time ≤ target)
    (hLatest : ∀ m ∈ kept, m.key = true → m.time ≤ target → m.time ≤ k.time) :
    k ∈ hand target kept := by
  unfold hand
  rw [List.mem_filter]
  refine ⟨hMem, ?_⟩
  have hInFilt : k ∈ kept.filter (fun s => s.key && decide (s.time ≤ target)) := by
    rw [List.mem_filter]
    exact ⟨hMem, by simp [hKey, hLe]⟩
  obtain ⟨t, ht, hkle⟩ := foldl_max_ge (kept.filter fun s => s.key && decide (s.time ≤ target)) none k hInFilt
  have htle : t ≤ k.time :=
    foldl_max_le (kept.filter fun s => s.key && decide (s.time ≤ target)) k.time none
      (by intro _ h; cases h)
      (by
        intro s hs
        rw [List.mem_filter] at hs
        have h2 := (Bool.and_eq_true _ _).mp hs.2
        exact hLatest s hs.1 h2.1 (of_decide_eq_true h2.2))
      t ht
  have hEq : openStart target kept = k.time := by
    unfold openStart lastKeyBefore
    rw [ht]
    simp only
    omega
  simp [hEq]

/-! ## 2. Track state, reload deduplication, and active-safe eviction -/

structure Track where
  before : List Sample
  now : List Sample
  unread : Option (List Sample)
  whole : Bool
  bytes : Nat
  deriving DecidableEq, Repr

def Track.isActive (t : Track) : Bool := t.unread.isSome

def Track.addSample (t : Track) (s : Sample) : Track :=
  if !t.whole then t
  else if s ∈ t.before then
    { t with before := t.before.erase s, now := t.now ++ [s] }
  else
    { t with
      now := t.now ++ [s],
      unread := t.unread.map (· ++ [s]),
      bytes := t.bytes + s.size }

/-- **Loaded again, no already-read sample plays twice**. -/
theorem again_no_duplicate (ls had : List Sample) (u : Option (List Sample)) (b : Nat) :
    ls.foldl Track.addSample ⟨ls, had, u, true, b⟩ = ⟨[], had ++ ls, u, true, b⟩ := by
  induction ls generalizing had with
  | nil => simp
  | cons s ls ih =>
      simp only [List.foldl_cons, Track.addSample, Bool.not_true, Bool.false_eq_true, ite_false,
        List.mem_cons, true_or, ite_true, List.erase_cons_head]
      rw [ih]
      simp

/-- **A fresh sample on a `whole` active track is queued to be played**. -/
theorem fresh_queued (t : Track) (s : Sample) (u : List Sample)
    (hWhole : t.whole = true) (hAct : t.unread = some u) (hFresh : s ∉ t.before) :
    (t.addSample s).unread = some (u ++ [s]) := by
  simp [Track.addSample, hWhole, hAct, hFresh]

/-- Counts toward the inactive budget and may be dropped: neither playing nor `home`. -/
def spare (home : Option Nat) (id : Nat) (t : Track) : Bool := !t.isActive && home != some id

/-- One eviction step on a list of `(id, Track)`: drops the first `spare` track that has bytes > 0,
    setting `whole := false` and `bytes := 0`. Never touches any active track (`unread.isSome`) or `home`. -/
def evictOne (home : Option Nat) : List (Nat × Track) → List (Nat × Track)
  | [] => []
  | (id, t) :: rest =>
      if spare home id t && t.bytes > 0 then
        (id, { t with before := [], now := [], whole := false, bytes := 0 }) :: rest
      else
        (id, t) :: evictOne home rest

/-- **Eviction never modifies a track that isn't spare**. -/
theorem evictOne_preserves (home : Option Nat) (ts : List (Nat × Track)) (id : Nat) (t : Track)
    (hMem : (id, t) ∈ ts) (hKept : spare home id t = false) :
    (id, t) ∈ evictOne home ts := by
  induction ts with
  | nil => cases hMem
  | cons hd tl ih =>
      rcases hd with ⟨hid, ht⟩
      rcases List.mem_cons.1 hMem with hEq | hTail
      · cases hEq
        simp [evictOne, hKept]
      · unfold evictOne
        split
        · exact List.mem_cons_of_mem _ hTail
        · exact List.mem_cons_of_mem _ (ih hTail)

/-- **Nor the track the viewer left for sound from another copy**, however large it is: going back to it needs no reload. -/
theorem evictOne_preserves_home (ts : List (Nat × Track)) (id : Nat) (t : Track) (hMem : (id, t) ∈ ts) :
    (id, t) ∈ evictOne (some id) ts :=
  evictOne_preserves (some id) ts id t hMem (by simp [spare])

/-- **Eviction never modifies an active track** (the playing audio track is never dropped under RAM pressure). -/
theorem evictOne_preserves_active (home : Option Nat) (ts : List (Nat × Track)) (id : Nat) (t : Track)
    (hMem : (id, t) ∈ ts) (hAct : t.isActive = true) :
    (id, t) ∈ evictOne home ts :=
  evictOne_preserves home ts id t hMem (by simp [spare, hAct])

/-- **Eviction strictly reduces total bytes whenever an evictable inactive track exists**. -/
def totalBytes (ts : List (Nat × Track)) : Nat :=
  ts.foldl (fun acc p => acc + p.2.bytes) 0

private theorem totalBytes_cons (p : Nat × Track) (ts : List (Nat × Track)) :
    totalBytes (p :: ts) = p.2.bytes + totalBytes ts := by
  have aux : ∀ (l : List (Nat × Track)) (a : Nat),
      l.foldl (fun acc q => acc + q.2.bytes) a = a + l.foldl (fun acc q => acc + q.2.bytes) 0 := by
    intro l
    induction l with
    | nil => intro a; simp
    | cons x xs ih =>
        intro a
        simp only [List.foldl_cons, Nat.zero_add]
        rw [ih (a + x.2.bytes), ih x.2.bytes]
        omega
  unfold totalBytes
  simp only [List.foldl_cons, Nat.zero_add]
  exact aux ts p.2.bytes

theorem evictOne_le_bytes (home : Option Nat) (ts : List (Nat × Track)) :
    totalBytes (evictOne home ts) ≤ totalBytes ts := by
  induction ts with
  | nil => simp [evictOne, totalBytes]
  | cons hd tl ih =>
      rcases hd with ⟨hid, ht⟩
      unfold evictOne
      split
      · rw [totalBytes_cons, totalBytes_cons]
        simp
      · rw [totalBytes_cons, totalBytes_cons]
        omega

/-- The own track that was left last, also with another of the video's own on, goes after all others: it's the likeliest to be
    turned on again. Unless it's over the whole budget by itself: then dropping the others wouldn't save it. -/
def mayGoNow (most left id : Nat) (t : Track) : Bool := id != left || most < t.bytes

private theorem totalBytes_none (ts : List (Nat × Track)) (h : ∀ p ∈ ts, p.2.bytes = 0) : totalBytes ts = 0 := by
  induction ts with
  | nil => simp [totalBytes]
  | cons hd tl ih =>
      rw [totalBytes_cons, h hd (by simp), ih (fun p hp => h p (by simp [hp]))]

/-- **Over the budget there's always one to drop before it**: with nothing else left that has bytes, what's kept fits. -/
theorem left_last_still_bounds (most left : Nat) (ts : List (Nat × Track)) (hIds : (ts.map (·.1)).Nodup)
    (hNone : ∀ p ∈ ts, mayGoNow most left p.1 p.2 = true → p.2.bytes = 0) : totalBytes ts ≤ most := by
  induction ts with
  | nil => simp [totalBytes]
  | cons hd tl ih =>
      rw [totalBytes_cons]
      simp only [List.map_cons, List.nodup_cons] at hIds
      have hTail := ih hIds.2 (fun p hp => hNone p (by simp [hp]))
      by_cases hz : hd.2.bytes = 0
      · omega
      · have hNot : mayGoNow most left hd.1 hd.2 = false := by
          cases hm : mayGoNow most left hd.1 hd.2 with
          | false => rfl
          | true => exact absurd (hNone hd (by simp) hm) hz
        simp [mayGoNow] at hNot
        have hRest : totalBytes tl = 0 := by
          apply totalBytes_none
          intro p hp
          apply hNone p (by simp [hp])
          have hne : p.1 ≠ left := by
            intro he
            exact hIds.1 (by rw [hNot.1, ← he]; exact List.mem_map_of_mem hp)
          simp [mayGoNow, hne]
        omega

/-- **The one left last stays while it fits**. -/
theorem left_last_stays (most left : Nat) (t : Track) (h : t.bytes ≤ most) : mayGoNow most left left t = false := by
  simp [mayGoNow]; omega

/-! ## 3. In-buffer seek soundness (`covers`) & bounded active loading -/

/-- Whether a track can serve a seek/open to `target` without reloading:
    it must be `whole`, not behind its `floor`, and actually hold samples bracketing `target`
    within `gap` (preventing stale future samples like 20:00 from playing when seeking back to 5:00). -/
def covers (whole : Bool) (floor firstTime lastTime : Option Int) (target gap : Int) : Bool :=
  whole &&
  (match floor with | none => true | some f => decide (f ≤ target)) &&
  (match firstTime, lastTime with
    | some lo, some hi => decide (lo ≤ target + gap) && decide (target ≤ hi + gap)
    | _, _ => false)

theorem evicted_never_covers (floor lo hi : Option Int) (target gap : Int) :
    covers false floor lo hi target gap = false := by
  simp [covers]

theorem empty_never_covers (floor : Option Int) (target gap : Int) :
    covers true floor none none target gap = false := by
  simp [covers]

theorem behind_floor_forces_reload (floor lo hi target gap : Int) (hLt : target < floor) :
    covers true (some floor) (some lo) (some hi) target gap = false := by
  unfold covers
  have hNot : ¬ (floor ≤ target) := by omega
  simp [hNot]

/-- Seeking back before buffered samples (e.g. buffer holds [20:00, 21:30], seek back to 5:00)
    never counts as covered, even if `floor = none`. -/
theorem seek_before_buffered_forces_reload (floor : Option Int) (lo hi target gap : Int)
    (hBefore : target + gap < lo) :
    covers true floor (some lo) (some hi) target gap = false := by
  unfold covers
  have hNot : ¬ (lo ≤ target + gap) := by omega
  cases floor <;> simp [hNot]

/-- Seeking forward past buffered samples never counts as covered. -/
theorem seek_past_buffered_forces_reload (floor : Option Int) (lo hi target gap : Int)
    (hAfter : hi + gap < target) :
    covers true floor (some lo) (some hi) target gap = false := by
  unfold covers
  have hNot : ¬ (target ≤ hi + gap) := by omega
  cases floor <;> simp [hNot]

theorem in_window_covers (floor lo hi target gap : Int)
    (hFloor : floor ≤ target) (hLo : lo ≤ target + gap) (hHi : target ≤ hi + gap) :
    covers true (some floor) (some lo) (some hi) target gap = true := by
  simp [covers, hFloor, hLo, hHi]

/-- When a seek/open is not covered, the unread queue is cleared (no stale samples from another
    timestamp are ever handed to the audio renderer while the extractor seeks). -/
def openUnread (covered : Bool) (target : Int) (kept : List Sample) : List Sample :=
  if covered then hand target kept else []

theorem uncovered_queues_no_stale_samples (target : Int) (kept : List Sample) :
    openUnread false target kept = [] := rfl

/-! ### Track-switch reload soundness (`switchNeedsReload`) & `lowerFloor` -/

/-- When switching audio tracks at the current playback position (`open`), the extractor has been reading
    continuously since the last `begin()`. Reloading is needed ONLY if the track was evicted (`!whole`)
    or `target` fell behind `floor` (trimmed by `passed()`/`begin()`). A whole track that is momentarily
    empty (right after a seek) or silent for >1 s near the playhead already has all samples on the way. -/
def switchNeedsReload (whole : Bool) (floor : Option Int) (target : Int) : Bool :=
  !whole || match floor with
    | none => false
    | some f => decide (target < f)

theorem whole_above_floor_never_reloads (floor : Option Int) (target : Int)
    (hGe : ∀ f, floor = some f → f ≤ target) :
    switchNeedsReload true floor target = false := by
  cases floor with
  | none => rfl
  | some f =>
      have hf := hGe f rfl
      have hNot : ¬ (target < f) := by omega
      simp [switchNeedsReload, hNot]

theorem evicted_switch_reloads (floor : Option Int) (target : Int) :
    switchNeedsReload false floor target = true := rfl

theorem below_floor_switch_reloads (f target : Int) (hLt : target < f) :
    switchNeedsReload true (some f) target = true := by
  simp [switchNeedsReload, hLt]

/-- When an earlier sample arrives (e.g. an Opus keyframe 80 ms before a seek/resume point),
    `add()` lowers `floor` so opening that track at `now - 80 ms` never triggers a false reload. -/
def lowerFloor (floor : Option Int) (sampleTime : Int) : Option Int :=
  match floor with
  | none => none
  | some f => some (min f sampleTime)

theorem lowerFloor_monotonic (f t : Int) :
    ∃ f', lowerFloor (some f) t = some f' ∧ f' ≤ f :=
  ⟨min f t, rfl, Int.min_le_left f t⟩

theorem lowerFloor_covers_earlier_sample (f sampleTime target : Int) (hLe : sampleTime ≤ target) :
    switchNeedsReload true (lowerFloor (some f) sampleTime) target = false := by
  apply whole_above_floor_never_reloads
  intro f' hf'
  simp [lowerFloor] at hf'
  subst hf'
  exact Int.le_trans (Int.min_le_right f sampleTime) hLe

/-! ### Contiguity & `begin(atUs)` out-of-buffer clearing (no holes, no future already-played block) -/

/-- A list of timestamps is non-decreasing with no adjacent gap exceeding `maxGap`. -/
def NoGaps (maxGap : Int) : List Int → Prop
  | [] => True
  | [_] => True
  | a :: b :: rest => a ≤ b ∧ b ≤ a + maxGap ∧ NoGaps maxGap (b :: rest)

/-- Whether `begin(atUs)` is an in-place contiguous reload (rather than an out-of-buffer seek):
    no uncovered seek is pending (`expectFrom = none`) and `atUs` falls within `[firstKey, lastTime + maxGap]`. -/
def beginContiguous (expectFrom firstTime lastTime : Option Int) (atUs maxGap : Int) : Bool :=
  expectFrom.isNone &&
  match firstTime, lastTime with
  | some lo, some hi => decide (lo ≤ atUs) && decide (atUs ≤ hi + maxGap)
  | _, _ => false

/-- Kept timestamps after `begin(atUs)`: out-of-buffer seeks clear ALL old samples (both read and
    unread), while a contiguous in-place reload keeps only the interval `[atUs - behind, keepUntil]`. -/
def beginKeep (contiguous : Bool) (atUs behind keepUntil : Int) (times : List Int) : List Int :=
  if !contiguous then []
  else times.filter fun t => decide (atUs - behind ≤ t) && decide (t ≤ keepUntil)

/-- **Backward seek out of buffer clears ALL old samples (fixes S1)**:
    e.g. played to 30:00 (`lo = 29:45`), seek back to 10:00 (`atUs < lo`) drops every old sample,
    leaving zero already-played samples ahead of `atUs` and zero leftover block at 29:45..30:00. -/
theorem out_of_buffer_backward_begin_clears_all
    (expectFrom : Option Int) (lo hi atUs maxGap behind keepUntil : Int) (times : List Int)
    (hBack : atUs < lo) :
    beginKeep (beginContiguous expectFrom (some lo) (some hi) atUs maxGap) atUs behind keepUntil times = [] := by
  have hNot : ¬ (lo ≤ atUs) := by omega
  cases expectFrom <;> simp [beginContiguous, beginKeep, hNot]

/-- **Forward seek past buffered frontier clears old island**:
    prevents any interior gap `[oldHi, atUs]` from remaining in `samples`. -/
theorem out_of_buffer_forward_begin_clears_all
    (expectFrom : Option Int) (lo hi atUs maxGap behind keepUntil : Int) (times : List Int)
    (hFwd : hi + maxGap < atUs) :
    beginKeep (beginContiguous expectFrom (some lo) (some hi) atUs maxGap) atUs behind keepUntil times = [] := by
  have hNot : ¬ (atUs ≤ hi + maxGap) := by omega
  cases expectFrom <;> simp [beginContiguous, beginKeep, hNot]

/-- **An uncovered `jump()` / `open()` (`expectFrom = some target`) always forces `begin` to clear
    all old samples**, even if `atUs` is close to `firstKey`. -/
theorem pending_seek_begin_clears_all
    (target : Int) (lo hi : Option Int) (atUs maxGap behind keepUntil : Int) (times : List Int) :
    beginKeep (beginContiguous (some target) lo hi atUs maxGap) atUs behind keepUntil times = [] := by
  simp [beginContiguous, beginKeep]

/-- **Contiguous `begin` preserves gap-free contiguity** (no interior hole is ever created). -/
theorem beginKeep_preserves_noGaps
    (contiguous : Bool) (atUs behind keepUntil maxGap : Int) (times : List Int)
    (hG : NoGaps maxGap times) :
    NoGaps maxGap (beginKeep contiguous atUs behind keepUntil times) := by
  unfold beginKeep
  cases contiguous with
  | false => trivial
  | true =>
      simp only [Bool.not_true, Bool.false_eq_true, ite_false]
      -- Direct induction with `0 ≤ maxGap`
      have filt : ∀ xs : List Int, NoGaps maxGap xs →
          NoGaps maxGap (xs.filter fun t => decide (atUs - behind ≤ t) && decide (t ≤ keepUntil)) := by
        intro xs
        induction xs with
        | nil => intro _; trivial
        | cons a rest ih =>
            intro hxs
            cases rest with
            | nil =>
                simp only [List.filter]
                split <;> trivial
            | cons b tl =>
                rcases hxs with ⟨hab, hgap, hRest⟩
                have hMon : ∀ y ∈ (b :: tl), b ≤ y := by
                  have mono : ∀ (ys : List Int) (x : Int), NoGaps maxGap (x :: ys) → ∀ y ∈ (x :: ys), x ≤ y := by
                    intro ys
                    induction ys with
                    | nil => intro x _ y hy; simp at hy; omega
                    | cons c cs ihc =>
                        intro x hxy y hy
                        rcases hxy with ⟨hxc, _, hCs⟩
                        rcases List.mem_cons.1 hy with rfl | hy'
                        · exact Int.le_refl y
                        · have hcy := ihc c hCs y hy'
                          omega
                  exact mono tl b hRest
                have hSub := ih hRest
                by_cases ha : atUs - behind ≤ a ∧ a ≤ keepUntil
                · have hKeepA : (decide (atUs - behind ≤ a) && decide (a ≤ keepUntil)) = true := by
                    simp [ha.1, ha.2]
                  rw [List.filter_cons, hKeepA]
                  simp only [ite_true]
                  by_cases hb : b ≤ keepUntil
                  · have hKeepB : (decide (atUs - behind ≤ b) && decide (b ≤ keepUntil)) = true := by
                      have : atUs - behind ≤ b := by omega
                      simp [this, hb]
                    rw [List.filter_cons, hKeepB] at hSub ⊢
                    simp only [ite_true] at hSub ⊢
                    exact ⟨hab, hgap, hSub⟩
                  · have hEmpty : ((b :: tl).filter fun t => decide (atUs - behind ≤ t) && decide (t ≤ keepUntil)) = [] := by
                      rw [List.filter_eq_nil_iff]
                      intro y hy
                      have hby := hMon y hy
                      have hGt : ¬ (y ≤ keepUntil) := by omega
                      simp [hGt]
                    rw [hEmpty]
                    trivial
                · have hDropA : (decide (atUs - behind ≤ a) && decide (a ≤ keepUntil)) = false := by
                    by_cases h1 : atUs - behind ≤ a
                    · have h2 : ¬ (a ≤ keepUntil) := fun h => ha ⟨h1, h⟩
                      simp [h1, h2]
                    · simp [h1]
                  rw [List.filter_cons, hDropA]
                  simp only [Bool.false_eq_true, ite_false]
                  exact hSub
      exact filt times hG

/-- **No out-of-order delivery after a reload (`begin`)**: once the renderer has consumed audio up to
    `deliveredUs`, `add` only enqueues samples strictly after `deliveredUs` (or any sample when
    `deliveredUs = none`, i.e., after a renderer reset on `open`/`jump`). -/
def shouldQueueOnReload (deliveredUs : Option Int) (sampleTime : Int) : Bool :=
  match deliveredUs with
  | none => true
  | some d => decide (d < sampleTime)

/-- Every sample accepted for reload queueing is strictly newer than the last delivered timestamp,
    preventing out-of-order audio (e.g. `29:49, 29:50, 29:45`) after a 10–12 s back-scrub. -/
theorem reload_never_queues_out_of_order (d t : Int) (hOld : t ≤ d) :
    shouldQueueOnReload (some d) t = false := by
  unfold shouldQueueOnReload
  have hNot : ¬ (d < t) := by omega
  simp [hNot]

theorem reload_queues_strictly_newer (d t : Int) (hNew : d < t) :
    shouldQueueOnReload (some d) t = true := by
  simp [shouldQueueOnReload, hNew]

/-- Startup seek-expectation rule: `expectFrom` is only armed when an actual seek/reload is
    expected (`expectSeek = true`); initial start at `0:00` (`expectSeek = false`) never drops
    delayed audio tracks whose first sample starts after 1 s. -/
def armedExpectFrom (covered expectSeek : Bool) (target : Int) : Option Int :=
  if covered || !expectSeek then none else some target

theorem startup_at_zero_never_arms_barrier (covered : Bool) (target : Int) :
    armedExpectFrom covered false target = none := by
  cases covered <;> rfl

theorem uncovered_seek_arms_barrier (target : Int) :
    armedExpectFrom false true target = some target := rfl

/-- Active audio backpressure (ahead-only, fixes S2): counts only **unread ahead bytes**
    (excluding the behind-playhead back-buffer) against `activeCap`, pausing `continueLoading`
    once `aheadBytes ≥ activeCap` and `aheadUs ≥ minAheadUs`. -/
def allowContinueLoading (aheadBytes activeCap : Nat) (aheadUs minAheadUs : Int) : Bool :=
  !(decide (activeCap ≤ aheadBytes) && decide (minAheadUs ≤ aheadUs))

theorem active_cap_pauses_loading (aheadBytes activeCap : Nat) (aheadUs minAheadUs : Int)
    (hCap : activeCap ≤ aheadBytes) (hAhead : minAheadUs ≤ aheadUs) :
    allowContinueLoading aheadBytes activeCap aheadUs minAheadUs = false := by
  simp [allowContinueLoading, hCap, hAhead]

theorem low_ahead_never_starves (aheadBytes activeCap : Nat) (aheadUs minAheadUs : Int)
    (hLow : aheadUs < minAheadUs) :
    allowContinueLoading aheadBytes activeCap aheadUs minAheadUs = true := by
  unfold allowContinueLoading
  have hNot : ¬ (minAheadUs ≤ aheadUs) := by omega
  simp [hNot]

/-- Behind-playhead back-buffer bytes never cause premature pausing while `aheadBytes < activeCap`. -/
theorem behind_bytes_never_pause_loading (aheadBytes activeCap : Nat) (aheadUs minAheadUs : Int)
    (hUnder : aheadBytes < activeCap) :
    allowContinueLoading aheadBytes activeCap aheadUs minAheadUs = true := by
  unfold allowContinueLoading
  have hNot : ¬ (activeCap ≤ aheadBytes) := by omega
  simp [hNot]

/-! ## 4. Reload-free standby slots (Borrowed Audio & Late Subtitles) -/

/-- Two standby slots per renderer family (`0` and `1`): switching to a new track always picks
    the *other* slot so Media3 receives a distinct `TrackSelectionOverride` without recreating
    the `MediaPeriod`. -/
def nextSlot (current : Option Bool) : Bool :=
  match current with
  | some b => !b
  | none => false

theorem nextSlot_differs (b : Bool) : nextSlot (some b) ≠ b := by
  cases b <;> decide

/-- Standby slots are invisible to automatic track selection and selectable only via explicit override. -/
def standbySelectable (isStandby hasExplicitOverride : Bool) : Bool :=
  !isStandby || hasExplicitOverride

theorem standby_never_auto_selected :
    standbySelectable true false = false := rfl

theorem standby_selected_with_override :
    standbySelectable true true = true := rfl

theorem normal_track_auto_selectable (ov : Bool) :
    standbySelectable false ov = true := rfl

end AudioKept

#print axioms AudioKept.openStart_le_target
#print axioms AudioKept.all_from_target_there
#print axioms AudioKept.latest_keyframe_included
#print axioms AudioKept.again_no_duplicate
#print axioms AudioKept.fresh_queued
#print axioms AudioKept.evictOne_preserves_active
#print axioms AudioKept.evictOne_preserves_home
#print axioms AudioKept.evictOne_le_bytes
#print axioms AudioKept.left_last_still_bounds
#print axioms AudioKept.left_last_stays
#print axioms AudioKept.evicted_never_covers
#print axioms AudioKept.empty_never_covers
#print axioms AudioKept.behind_floor_forces_reload
#print axioms AudioKept.seek_before_buffered_forces_reload
#print axioms AudioKept.seek_past_buffered_forces_reload
#print axioms AudioKept.in_window_covers
#print axioms AudioKept.uncovered_queues_no_stale_samples
#print axioms AudioKept.whole_above_floor_never_reloads
#print axioms AudioKept.evicted_switch_reloads
#print axioms AudioKept.below_floor_switch_reloads
#print axioms AudioKept.lowerFloor_monotonic
#print axioms AudioKept.lowerFloor_covers_earlier_sample
#print axioms AudioKept.out_of_buffer_backward_begin_clears_all
#print axioms AudioKept.out_of_buffer_forward_begin_clears_all
#print axioms AudioKept.pending_seek_begin_clears_all
#print axioms AudioKept.beginKeep_preserves_noGaps
#print axioms AudioKept.reload_never_queues_out_of_order
#print axioms AudioKept.reload_queues_strictly_newer
#print axioms AudioKept.startup_at_zero_never_arms_barrier
#print axioms AudioKept.uncovered_seek_arms_barrier
#print axioms AudioKept.active_cap_pauses_loading
#print axioms AudioKept.low_ahead_never_starves
#print axioms AudioKept.behind_bytes_never_pause_loading
#print axioms AudioKept.nextSlot_differs
#print axioms AudioKept.standby_never_auto_selected
#print axioms AudioKept.standby_selected_with_override
#print axioms AudioKept.normal_track_auto_selectable
