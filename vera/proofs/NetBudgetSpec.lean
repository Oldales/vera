/-
  Formal specification and machine-checked Lean 4 proofs for Vera's adaptive connection cap:
  the per-network speed learner (`tv/app/src/main/java/com/notdxbi/dxbi/tv/VeraNetSpeed.kt`,
  `VeraNetSpeedCore`), the stall/healthy call sites that feed it (`VeraPlayback.kt`), and the cap the
  picker applies (`vera/picker/prefs.js`: `veraPick.adaptiveCap`, `cap`, `capTier`).

  What the system should do, from its own documentation:
    D1  README "Per-network speed learning & adaptive cap": one estimate per transport (wifi, mobile data,
        vpn, ethernet), a 24-hour TTL, reset in-session when Android's networkHandle changes, asymmetric
        EWMA (up 0.50, down 0.30), a confirmed bandwidth-bound stall (0 < stall < 0.90 x file rate)
        drops the estimate to min(old x 0.75, stall), headroom 0.70 (Wi-Fi, ethernet) / 0.60 (VPN,
        mobile data), a 6 Mbit/s floor, and `veraPick.cap()` = min(veraMaxRate, adaptive cap).
    D2  VeraNetSpeed.kt's header: server drops / offline stalls are ignored "so a broken host never
        poisons the connection estimate"; the floor is there "so one bad link never traps the viewer".
    D3  Settings (VeraSettings.kt): "Picks lighter streams when Wi-Fi, mobile data or VPN is slower";
        its info text: "picks lighter files when it is slower than your usual limit. Never exceeds
        Biggest stream to pick."
    D4  PickerSpec.lean: a stream within the cap always ranks ahead of one known to be over it.
        (REV 144, fix 3: that cap is now "Biggest stream to pick" alone, `veraPick.cap()`. The network's budget is
        `veraPick.net()`, a soft limit: PickerSpec.lean's `netTier`, ranked after resolution and Target resolution
        (`network_after_resolution`), so it only orders streams of one resolution (`network_orders_same_resolution`).
        `effectiveCap` below stays the lowest the two allow together; it is no longer what a pick applies as hard.)

  Proved here (zero `sorry`s, no axioms beyond Lean's own):
    1. `effectiveCap_le_manual`, `effectiveCap_off`, `effectiveCap_lowers_iff`: the cap never exceeds
       "Biggest stream to pick", is exactly it with the switch off, and is lower only when the learned
       budget is (D1, D3). (REV 144: the soft and hard limits together, see D4.)
    2. `capOf_floor`, `query_floor`: a budget is never below 6 Mbit/s (D1, D2).
    3. `step_other_bucket`: an event on one network never changes another network's estimate (D1).
    4. `query_expired`, `query_handle_change`: a sample older than 24 h, or a changed network handle,
       gives no adaptive cap (D1).
    5. `ewma_between`, `ewma_up_half`: a healthy measurement moves the estimate toward it, never past
       it, and closes at least half the gap upward, rounded down to a tenth (D1).
    6. `drop_le_prior`, `drop_le_stall`, `drop_ge_min`: a counted stall never raises the estimate and
       sinks it to the stall's speed (D1).
    7. `doc_server_drop_ignored`: a silent server (stall at 0) never changes anything (D2).

  The documented mechanism against the documented goal D2 (the gap):
    8. `doc_counts_blind_to_line`, `doc_slow_host_poisons`, `doc_poison_lasts_a_day`: the documented
       stall rule never looks at how fast the connection itself was measured. One stall on a slow host
       (1 Mbit/s for a 10 Mbit/s file) on a VPN measured at 230 Mbit/s moments earlier sets the VPN
       estimate to 1 Mbit/s, the budget to the 6 Mbit/s floor, and keeps it there for 24 hours.
       `andor_doc`: with that budget and Biggest stream to pick at 15 Mbit/s, Andor S01E01's 4K
       (about 13.3 Mbit/s) and 2.7 GB 1080p WEB-DL (about 9.2) are over the cap and its 953 MB file
       (about 3.3) is the only one within it, so it is picked (D4).

  The shipped model (REV 143, `smartRule`: what D2 asks for, and smarter), proved to keep every guarantee above
  (1-7 are proved for any stall rule, so they hold for it too):
    9. `smart_ignores_host_stall`: a stall in a playback whose own recent measurements (`lineMbps`: the median
       of its bursts on this network in the last minute, section 14) show the connection carried at least
       0.90 x the file's rate leaves every estimate untouched. `smart_slow_host_harmless`, `andor_smart`: the
       same Andor scenario keeps the 15 Mbit/s limit and the 4K stream within it. This protects only when fast
       bursts were measured: a host that is slow for the whole minute also gives a slow `lineMbps`, and that
       stall counts as the connection's (the learner cannot tell the two apart).
   10. `smart_sinks_to_line`, `smart_never_below_doc`, `smart_never_below_line`, `smart_repeat_floor`: a stall
       that does count (the connection itself was measured too slow for the file) sinks the estimate toward that
       measured speed, never below the lower of the prior estimate and that speed, however often it is written,
       and never below where the documented rule would put it. `smart_le_target`, `smart_counted_may_keep`: nor above
       the faster of the stall's speed and the measured speed (it need not sink to the stall's own speed);
       `smart_server_drop_ignored`: a stall at 0 (a silent server) changes nothing.
       `smart_real_slowness_counts`, `smart_real_slowness_lowers`: a connection measured too slow still
       lowers the limit (28 -> 10.5 Mbit/s in `slowWifiTrace`, where the documented rule went to the floor).
   11. `smart_refines_doc_without_line`: with no connection measurement (a stall before any burst was
       measured) it is exactly the documented model.

  Starting fresh (REV 143: once when it installs, and Settings → Streams → Forget learned speeds):
   12. `forget_no_cap`: after forgetting, no network has an adaptive cap (Biggest stream to pick alone), whatever the
       handle or time; `fresh_start_learns`: the first healthy measurement afterwards is the estimate, as on a new
       phone. The limit Settings shows is `effectiveCap` itself (VeraNetSpeed.veraEffectiveCap, replayed against the
       fixture's caps), so `effectiveCap_lowers_iff` is exactly when it says the limit is lower now.

  Writing it once per stall, against fresh evidence (REV 143):
   13. `gate_writes_le_begins`, `gate_one_per_episode`, `gate_first_taken_writes`, `gate_refused_keeps_open`:
       `VeraStallGate` lets one buffering episode write to the learner at most once, however many 500 ms ticks it
       lasts: the first try the learner takes. A try it refuses leaves the episode's write for a later tick.
   14. `line_new_network_empty`, `line_old_ignored`, `line_window_only`: the connection speed a stall is judged
       against (`VeraLineWindow`) only uses bursts from the current network in the last 60 s; right after a
       network change there is none, so the stall is judged as the documented rule would (11). A burst belongs to
       the network it began on: `VeraThroughput` counts network changes (its epoch) and drops a burst in progress,
       and every read or close from a connection opened (or still opening) before, at a change. The burst in
       progress is one of the samples once it has measured enough (1 MiB over 500 ms), dated by its last read: a host
       that goes quiet before the burst's first 4 MiB doesn't hide what the connection had shown.

   15. `admits_iff`, `admits_old_socket`, `admits_crossed`, `admits_after_change`: a connection's bytes count only
       when the open was asked for on the current network and the socket it got was made on it, so a pooled socket
       from before a network change (still alive, or not yet evicted) never counts for the new one.
       `connEpoch_same_network`, `connEpoch_unstamped`, `probe_socket_other_network`, `stamped_before_change`,
       `stamped_back_and_forth`: the stream pool is shared, so a socket another client made (a link check's, an
       earlier playback's) is given the epoch whose span holds its stamp only when it was made on that epoch's network;
       unstamped, or made on another network, it counts for none (`admitsC`).
   16. `healthy_waits_after_stall`, `healthy_after_smooth`, `healthy_other_network`: after the learner is told of a
       stall (counted or refused), the same playback keeps no healthy speed on that network until it has played
       smoothly for 15 s more: a refused stall's slower bursts can't lower the estimate as "healthy" at the close.

  Smooth playing is proof (REV 144, fix 3):
   17. `played_proves`, `played_never_lowers`, `playedNeed_allows`, `played_lifts_the_floor`: two minutes of a file
       at R Mbit/s playing on a network with no stall since (VeraPlayback.maybeRecordPlayed, once a playback, the
       count starting again at each stall and network change) lift that network's estimate so its budget allows R,
       never lowering it, dated now: a network that just carried a file is never held to less than it.

  Running it against the build: `lean --run vera/proofs/NetBudgetSpec.lean > vera/test/fixtures/netbudget-spec.json`
  writes deterministic traces with the documented model's (REV 142) and the shipped model's (REV 143) expected outputs,
  rounding ties and exact threshold ratios included: `VeraNetSpeedCore` computes in whole tenths with the same
  integer formulas (`roundDiv`, half to even), so it agrees on every one. `VeraNetBudgetSpecTest.kt`
  replays them through `VeraNetSpeedCore` exactly as `VeraPlayback` calls it (with the playback's `medianMbps`), and
  `vera/test/netbudget-spec.test.mjs` replays the cap cases through `veraPick`.

  Units: speeds in tenths of a Mbit/s (`Nat`), times in ms. Kotlin turns each measured speed into whole tenths
  once (`veraTenths`) and keeps and computes every stored speed, ratio and budget in whole tenths, so these
  definitions are its arithmetic exactly.
-/

set_option maxHeartbeats 100000

namespace VeraNetBudget

/-! ## Rounding as Kotlin does it -/

/-- `kotlin.math.round(x / d)`: to the nearest, ties to even. -/
def roundDiv (x d : Nat) : Nat :=
  if 2 * (x % d) > d ∨ (2 * (x % d) = d ∧ (x / d) % 2 = 1) then x / d + 1 else x / d

/-- Whether `x / d` is exactly halfway (the fixture leaves such traces out: Doubles may land either side). -/
def tieDiv (x d : Nat) : Bool := decide (2 * (x % d) = d)

/-! ## Networks and the learner's state -/

inductive Bucket where
  | wifi | mobile | vpn | ethernet
  deriving Repr, DecidableEq, Inhabited

def Bucket.name : Bucket → String
  | .wifi => "wifi" | .mobile => "mobile data" | .vpn => "vpn" | .ethernet => "ethernet"

/-- VBR headroom in percent: 0.70 on Wi-Fi and ethernet, 0.60 on VPN and mobile data. -/
def headroom : Bucket → Nat
  | .wifi => 70 | .ethernet => 70 | .mobile => 60 | .vpn => 60

structure Sample where
  v : Nat      -- tenths of a Mbit/s
  atMs : Nat
  deriving Repr, DecidableEq

/-- Stored samples (`samples`) and the last network handle seen per bucket (`lastHandle`). -/
structure St where
  samp : Bucket → Option Sample
  hnd : Bucket → Option Nat

def St.empty : St := ⟨fun _ => none, fun _ => none⟩

def St.setS (s : St) (b : Bucket) (x : Option Sample) : St :=
  { s with samp := fun b' => if b' = b then x else s.samp b' }

def St.setH (s : St) (b : Bucket) (h : Option Nat) : St :=
  { s with hnd := fun b' => if b' = b then h else s.hnd b' }

/-- `coerceIn(MIN_MBPS = 1.0, MAX_MBPS = 2000.0)` -/
def clampV (v : Nat) : Nat := max 10 (min 20000 v)

/-- `checkHandleReset` -/
def resetH (s : St) (b : Bucket) : Option Nat → St
  | none => s
  | some h =>
    match s.hnd b with
    | some p => if p = h then s.setH b (some h) else (s.setS b none).setH b (some h)
    | none => s.setH b (some h)

/-- `freshSample`: older than 24 h (DECAY_MS), or more than 5 min in the future (CLOCK_SKEW_MS), is dropped. -/
def stale (x : Sample) (now : Nat) : Prop := now > x.atMs + 86400000 ∨ now + 300000 < x.atMs

instance (x : Sample) (now : Nat) : Decidable (stale x now) := by unfold stale; infer_instance

def freshV (s : St) (b : Bucket) (now : Nat) : Option Sample :=
  match s.samp b with
  | none => none
  | some x => if stale x now then none else some x

/-- The state after `freshSample`: the bucket keeps its sample only while it is fresh. -/
def freshS (s : St) (b : Bucket) (now : Nat) : St := s.setS b (freshV s b now)

/-! ## The learner's arithmetic -/

/-- Healthy EWMA before rounding, in hundredths: up with alpha 0.50, down with alpha 0.30. -/
def ewmaRaw (p m : Nat) : Nat := if m > p then p * 10 + 5 * (m - p) else p * 10 - 3 * (p - m)
def ewma (p m : Nat) : Nat := roundDiv (ewmaRaw p m) 10

/-- A counted stall, before rounding (in hundredths of a tenth): min(old x 0.75, stall), then at least 1 Mbit/s. -/
def dropRaw (p m : Nat) : Nat := max 1000 (min (p * 75) (m * 100))
def drop (p m : Nat) : Nat := roundDiv (dropRaw p m) 100

/-- The budget, before rounding: max(6 Mbit/s, estimate x headroom). -/
def capRaw (b : Bucket) (v : Nat) : Nat := max 6000 (v * headroom b)
def capOf (b : Bucket) (v : Nat) : Nat := roundDiv (capRaw b v) 100

/-! ## Which stalls count -/

/-- Given a stall's speed, the file's rate and (if measured) the connection's own speed in that playback. -/
abbrev Counts := Nat → Nat → Option Nat → Bool

/-- The documented rule (`recordStall`, and `VeraPlayback`'s two call sites): 0 < stall < 0.90 x file. -/
def docCounts : Counts := fun st fl _ => decide (0 < st) && decide (0 < fl) && decide (st * 10 < fl * 9)

/-- The playback's own active-fill measurements (`VeraThroughput.medianMbps`) show the connection carried
    at least 0.90 x the file's rate: the stall was the host (or a moment), not the connection. -/
def lineCarries (fl : Nat) : Option Nat → Bool
  | none => false
  | some l => decide (fl * 9 ≤ l * 10)

/-- The rule D2 asks for: as documented, unless the connection was shown fast enough. -/
def goalCounts : Counts := fun st fl line => docCounts st fl line && !lineCarries fl line

/-- Which stalls count, the speed a counted one sinks the estimate toward, and the lowest it may leave a prior
    estimate at (given that prior and the connection measurement). -/
structure Rule where
  counts : Counts
  target : Nat → Option Nat → Nat
  floor : Nat → Option Nat → Nat

/-- REV 142 and before: every confirmed bandwidth-bound stall, toward the stall's own speed, no floor. -/
def docRule : Rule := ⟨docCounts, fun st _ => st, fun _ _ => 0⟩

/-- REV 143: the connection measured with the stall (the playback's bursts on this network in the last minute).
    Not counted when that shows the connection fast enough (D2); otherwise toward the faster of the stall's speed
    and the connection's measured speed, and never below the lower of the prior estimate and that measured speed:
    however many times one slow stretch is written, it cannot sink the estimate under what the connection was
    measured carrying. -/
def smartRule : Rule :=
  ⟨goalCounts, fun st line => max st (line.getD 0), fun p line => match line with | none => 0 | some l => min p (clampV l)⟩

/-! ## Events -/

structure Out where
  st : St
  budget : Option (Nat × Nat)  -- a query's (cap, estimate)
  tie : Bool                   -- a rounding tie or a ratio exactly at a threshold

inductive Ev where
  | healthy (b : Bucket) (h : Option Nat) (m now : Nat)
  | played (b : Bucket) (h : Option Nat) (fl now : Nat)
  | stall (b : Bucket) (h : Option Nat) (st fl : Nat) (line : Option Nat) (now : Nat)
  | query (b : Bucket) (h : Option Nat) (now : Nat)

def Ev.bucket : Ev → Bucket
  | .healthy b .. => b
  | .played b .. => b
  | .stall b .. => b
  | .query b .. => b

/-- `recordHealthy` -/
def healthy (s : St) (b : Bucket) (h : Option Nat) (m now : Nat) : Out :=
  if m = 0 then ⟨s, none, false⟩ else
  match freshV (resetH s b h) b now with
  | none => ⟨(freshS (resetH s b h) b now).setS b (some ⟨clampV m, now⟩), none, false⟩
  | some p => ⟨(freshS (resetH s b h) b now).setS b (some ⟨ewma p.v (clampV m), now⟩), none,
      tieDiv (ewmaRaw p.v (clampV m)) 10⟩

def ceilDiv (x d : Nat) : Nat := (x + d - 1) / d

/-- (REV 144, fix 3) The estimate a file at [fl] needs for the network's limit to allow it: fl / headroom, rounded up. -/
def playedNeed (b : Bucket) (fl : Nat) : Nat := clampV (ceilDiv (fl * 100) (headroom b))

/-- (REV 144, fix 3) `recordPlayed`: a file at [fl] (tenths of a Mbit/s) played two minutes on this network with no
    stall, so the network carries it: the estimate rises to at least `playedNeed`, never falls, and is dated now.
    Smooth playing is proof: a buffer that stays full shows the network carries the stream
    (`played_proves`, `played_never_lowers`). -/
def played (s : St) (b : Bucket) (h : Option Nat) (fl now : Nat) : Out :=
  if fl = 0 then ⟨s, none, false⟩ else
  match freshV (resetH s b h) b now with
  | none => ⟨(freshS (resetH s b h) b now).setS b (some ⟨playedNeed b fl, now⟩), none, false⟩
  | some p => ⟨(freshS (resetH s b h) b now).setS b (some ⟨max p.v (playedNeed b fl), now⟩), none, false⟩

/-- `recordStall`, with the rule for which stalls count and what they sink toward -/
def stall (r : Rule) (s : St) (b : Bucket) (h : Option Nat) (st fl : Nat) (line : Option Nat)
    (now : Nat) : Out :=
  let edge := decide (st * 10 = fl * 9) || (match line with | some l => decide (fl * 9 = l * 10) | none => false)
  if r.counts st fl line then
    match freshV (resetH s b h) b now with
    | none => ⟨(freshS (resetH s b h) b now).setS b (some ⟨clampV (r.target st line), now⟩), none, edge⟩
    | some p => ⟨(freshS (resetH s b h) b now).setS b
          (some ⟨max (drop p.v (clampV (r.target st line))) (r.floor p.v line), now⟩), none,
        edge || tieDiv (dropRaw p.v (clampV (r.target st line))) 100⟩
  else ⟨s, none, edge⟩

def budgetOf (s : St) (b : Bucket) (now : Nat) : Out :=
  match freshV s b now with
  | none => ⟨freshS s b now, none, false⟩
  | some x => ⟨freshS s b now, some (capOf b x.v, x.v), tieDiv (capRaw b x.v) 100⟩

/-- `budget`: a changed handle drops the bucket's sample and gives no budget this time -/
def query (s : St) (b : Bucket) (h : Option Nat) (now : Nat) : Out :=
  match h with
  | none => budgetOf s b now
  | some hv =>
    match s.hnd b with
    | some p => if p = hv then budgetOf (s.setH b (some hv)) b now else ⟨(s.setS b none).setH b (some hv), none, false⟩
    | none => budgetOf (s.setH b (some hv)) b now

/-- Settings' read (`VeraNetSpeed.peek`): the budget `query` would give, with the state left exactly as it was (a
    changed handle or a stale sample gives none, but nothing is dropped until the next pick's own `query`). -/
def peek (s : St) (b : Bucket) (h : Option Nat) (now : Nat) : Option (Nat × Nat) := (query s b h now).budget

def step (r : Rule) (s : St) : Ev → Out
  | .healthy b h m now => healthy s b h m now
  | .played b h fl now => played s b h fl now
  | .stall b h st fl line now => stall r s b h st fl line now
  | .query b h now => query s b h now

def run (r : Rule) : St → List Ev → List Out
  | _, [] => []
  | s, e :: es => let o := step r s e; o :: run r o.st es

/-! ## The cap the picker applies (`veraPick.adaptiveCap`, `cap`) and its tier (`capTier`, as PickerSpec.lean) -/

/-- `adaptiveCap()`: 0 with the switch off or no budget (`{}`, or no bridge on the computer). -/
def adaptive (on : Bool) (budget : Option Nat) : Nat := if on then budget.getD 0 else 0

/-- min(manual, adaptive) when both are set, else whichever is (0 = no limit): `cap()` before REV 144; now `cap()` is
    the manual limit alone and `net()` the adaptive one, a soft limit (D4), and this is the two together. -/
def effectiveCap (manual : Nat) (on : Bool) (budget : Option Nat) : Nat :=
  if 0 < manual ∧ 0 < adaptive on budget then min manual (adaptive on budget)
  else if 0 < manual then manual else adaptive on budget

/-- Identical to `VeraPicker.capTier` (PickerSpec.lean): 2 within, 1 no stated rate, 0 over. -/
def capTier (cap rate : Nat) (rateEst : Bool) : Nat :=
  if cap == 0 then 2
  else if rate == 0 then 1
  else if rate * 100 ≤ cap * (if rateEst then 115 else 100) then 2 else 0

/-! ## 1. The cap never exceeds "Biggest stream to pick" (D1, D3) -/

theorem effectiveCap_le_manual (m : Nat) (on : Bool) (bud : Option Nat) (hm : 0 < m) :
    effectiveCap m on bud ≤ m := by
  unfold effectiveCap; split <;> omega

theorem effectiveCap_off (m : Nat) (bud : Option Nat) : effectiveCap m false bud = m := by
  simp [effectiveCap, adaptive]; omega

/-- With a limit set, the cap is below it exactly when the learned budget is. -/
theorem effectiveCap_lowers_iff (m a : Nat) (hm : 0 < m) :
    effectiveCap m true (some a) < m ↔ 0 < a ∧ a < m := by
  simp [effectiveCap, adaptive]; split <;> omega

/-! ## 2. Never below the 6 Mbit/s floor (D1, D2) -/

theorem roundDiv_ge (x d : Nat) : x / d ≤ roundDiv x d := by
  unfold roundDiv; split <;> omega

theorem roundDiv_le_of (x d n : Nat) (hd : 0 < d) (h : x ≤ n * d) : roundDiv x d ≤ n := by
  have hq : x / d ≤ n := Nat.div_le_of_le_mul (by rw [Nat.mul_comm]; exact h)
  unfold roundDiv
  split
  · rename_i hc
    have hmod := Nat.mod_add_div x d
    have : x / d < n := by
      apply Nat.lt_of_le_of_ne hq
      intro heq
      have : x % d = 0 := by
        have h2 : d * (x / d) = n * d := by rw [heq, Nat.mul_comm]
        omega
      omega
    omega
  · exact hq

theorem capOf_floor (b : Bucket) (v : Nat) : 60 ≤ capOf b v := by
  have h1 := roundDiv_ge (capRaw b v) 100
  have h2 : 6000 ≤ capRaw b v := by unfold capRaw; omega
  unfold capOf; omega

theorem budgetOf_floor (s : St) (b : Bucket) (now c v : Nat)
    (h : (budgetOf s b now).budget = some (c, v)) : 60 ≤ c := by
  unfold budgetOf at h
  split at h
  · simp at h
  · simp at h; rw [← h.1]; exact capOf_floor _ _

theorem query_floor (s : St) (b : Bucket) (hd : Option Nat) (now c v : Nat)
    (h : (query s b hd now).budget = some (c, v)) : 60 ≤ c := by
  unfold query at h
  split at h
  · exact budgetOf_floor _ _ _ _ _ h
  · split at h
    · split at h
      · exact budgetOf_floor _ _ _ _ _ h
      · simp at h
    · exact budgetOf_floor _ _ _ _ _ h

/-! ## 3. Networks are independent (D1) -/

section Other
variable {s : St} {b b' : Bucket} (hne : b' ≠ b)
include hne

theorem setS_other (x : Option Sample) : (s.setS b x).samp b' = s.samp b' ∧ (s.setS b x).hnd b' = s.hnd b' := by
  simp [St.setS, hne]

theorem setH_other (h : Option Nat) : (s.setH b h).samp b' = s.samp b' ∧ (s.setH b h).hnd b' = s.hnd b' := by
  simp [St.setH, hne]

theorem resetH_other (h : Option Nat) :
    (resetH s b h).samp b' = s.samp b' ∧ (resetH s b h).hnd b' = s.hnd b' := by
  unfold resetH
  split
  · exact ⟨rfl, rfl⟩
  · split
    · split
      · exact setH_other hne _
      · simp [St.setS, St.setH, hne]
    · exact setH_other hne _

theorem freshS_other (now : Nat) :
    (freshS s b now).samp b' = s.samp b' ∧ (freshS s b now).hnd b' = s.hnd b' := by
  exact setS_other hne _

theorem budgetOf_other (now : Nat) :
    (budgetOf s b now).st.samp b' = s.samp b' ∧ (budgetOf s b now).st.hnd b' = s.hnd b' := by
  unfold budgetOf
  split <;> exact freshS_other hne now

end Other

theorem step_other_bucket (counts : Rule) (s : St) (e : Ev) (b' : Bucket) (hne : b' ≠ e.bucket) :
    (step counts s e).st.samp b' = s.samp b' ∧ (step counts s e).st.hnd b' = s.hnd b' := by
  cases e with
  | healthy b h m now =>
    simp only [Ev.bucket] at hne
    have r := resetH_other (s := s) hne h
    have f := freshS_other (s := resetH s b h) hne now
    simp only [step, healthy]
    split
    · exact ⟨rfl, rfl⟩
    · split <;> simp [St.setS, hne, f.1, f.2, r.1, r.2]
  | played b h fl now =>
    simp only [Ev.bucket] at hne
    have r := resetH_other (s := s) hne h
    have f := freshS_other (s := resetH s b h) hne now
    simp only [step, played]
    split
    · exact ⟨rfl, rfl⟩
    · split <;> simp [St.setS, hne, f.1, f.2, r.1, r.2]
  | stall b h st fl line now =>
    simp only [Ev.bucket] at hne
    have r := resetH_other (s := s) hne h
    have f := freshS_other (s := resetH s b h) hne now
    simp only [step, stall]
    split
    · split <;> simp [St.setS, hne, f.1, f.2, r.1, r.2]
    · exact ⟨rfl, rfl⟩
  | query b h now =>
    simp only [Ev.bucket] at hne
    cases h with
    | none => simp only [step, query]; exact budgetOf_other hne now
    | some hv =>
      have k := setH_other (s := s) hne (some hv)
      have g := budgetOf_other (s := s.setH b (some hv)) hne now
      cases hp : s.hnd b with
      | none => simp only [step, query, hp]; exact ⟨g.1.trans k.1, g.2.trans k.2⟩
      | some p =>
        by_cases hpq : p = hv
        · subst hpq; simp only [step, query, hp, ↓reduceIte]; exact ⟨g.1.trans k.1, g.2.trans k.2⟩
        · simp only [step, query, hp, hpq, ↓reduceIte]; simp [St.setS, St.setH, hne]

/-! ## 4. A day-old sample, or a new network handle, gives no adaptive cap (D1) -/

theorem query_expired (s : St) (b : Bucket) (x : Sample) (now : Nat)
    (hs : s.samp b = some x) (hold : now > x.atMs + 86400000) :
    (query s b none now).budget = none := by
  have : stale x now := Or.inl hold
  simp [query, budgetOf, freshV, hs, this]

theorem query_handle_change (s : St) (b : Bucket) (p q now : Nat) (hp : s.hnd b = some p) (hq : p ≠ q) :
    (query s b (some q) now).budget = none ∧ (query s b (some q) now).st.samp b = none := by
  simp [query, hp, hq, St.setS, St.setH]

/-! ## 5. Healthy measurements move toward what was measured (D1) -/

theorem ewma_between (p m : Nat) : min p m ≤ ewma p m ∧ ewma p m ≤ max p m := by
  unfold ewma ewmaRaw
  constructor
  · by_cases h : m > p
    · have := roundDiv_ge (p * 10 + 5 * (m - p)) 10; simp only [h, ↓reduceIte]; omega
    · have := roundDiv_ge (p * 10 - 3 * (p - m)) 10; simp only [h, ↓reduceIte]; omega
  · split
    · exact roundDiv_le_of _ 10 _ (by omega) (by omega)
    · exact roundDiv_le_of _ 10 _ (by omega) (by omega)

/-- One healthy measurement above the estimate closes at least half the gap. -/
theorem ewma_up_half (p m : Nat) (h : m > p) : (p + m) / 2 ≤ ewma p m := by
  have := roundDiv_ge (ewmaRaw p m) 10
  unfold ewma; unfold ewmaRaw at this ⊢; simp [h] at this ⊢; omega

/-! ## 6. A counted stall never raises the estimate, and sinks it to the stall's speed (D1) -/

theorem drop_le_prior (p m : Nat) (hp : 10 ≤ p) : drop p m ≤ p := by
  unfold drop dropRaw; exact roundDiv_le_of _ 100 _ (by omega) (by omega)

theorem drop_le_stall (p m : Nat) (hm : 10 ≤ m) : drop p m ≤ m := by
  unfold drop dropRaw; exact roundDiv_le_of _ 100 _ (by omega) (by omega)

theorem drop_ge_min (p m : Nat) : 10 ≤ drop p m := by
  have h1 := roundDiv_ge (dropRaw p m) 100
  have h2 : 1000 ≤ dropRaw p m := by unfold dropRaw; omega
  unfold drop; omega

/-! ## 7. A silent server never changes anything (D2, the case the docs handle) -/

theorem doc_server_drop_ignored (s : St) (b : Bucket) (h : Option Nat) (fl : Nat) (line : Option Nat) (now : Nat) :
    (step docRule s (.stall b h 0 fl line now)).st = s := by
  simp [step, stall, docRule, docCounts]

/-! ## 8. The gap: the documented stall rule lets a slow host poison the estimate (against D2) -/

/-- The documented rule cannot see the connection's own speed at all. -/
theorem doc_counts_blind_to_line (st fl l : Nat) : docCounts st fl (some l) = docCounts st fl none := rfl

/-- The VPN measured at 230 Mbit/s (healthy), then one stall at 1 Mbit/s on a 10 Mbit/s file while that
    playback's own measurements still show 230 Mbit/s, then the next pick asks for the budget. -/
def poisonTrace : List Ev :=
  [ .healthy .vpn (some 7) 2300 1000000,
    .stall .vpn (some 7) 10 100 (some 2300) 1060000,
    .query .vpn (some 7) 1120000 ]

theorem doc_slow_host_poisons :
    ((run docRule St.empty poisonTrace).getLast?.bind Out.budget) = some (60, 10) := by decide

/-- 23 hours later the floor still holds the pick down. -/
theorem doc_poison_lasts_a_day :
    ((run docRule St.empty (poisonTrace ++ [.query .vpn (some 7) (1060000 + 82800000)])).getLast?.bind Out.budget)
      = some (60, 10) := by decide

/-- And in general: whatever the connection measured, one counted stall at or below 10 Mbit/s leaves a VPN or
    mobile-data budget at the 6 Mbit/s floor. -/
theorem doc_stall_floors_budget (p st : Nat) (hst : 10 ≤ st) (hlow : st ≤ 100) :
    capOf .vpn (drop p st) = 60 := by
  have h1 := drop_le_stall p st hst
  have h2 : capRaw .vpn (drop p st) = 6000 := by simp only [capRaw, headroom]; omega
  unfold capOf; rw [h2]; decide

/-- Andor S01E01 (about 39 min) with Biggest stream to pick at 15 Mbit/s and that budget: the 4K DV WEB-DL
    (3.9 GB, about 13.3 Mbit/s) and the 1080p WEB-DL (2.7 GB, about 9.2) are over the cap, the 953 MB file
    (about 3.3) within it, so PickerSpec's capTier step picks the 953 MB file (D4). -/
theorem andor_doc :
    effectiveCap 150 true (some 60) = 60 ∧
    capTier 60 133 true = 0 ∧ capTier 60 92 true = 0 ∧ capTier 60 33 true = 2 := by decide

/-! ## 9–11. The shipped model (REV 143): what D2 asks for, and smarter -/

/-- The stall is attributed to the host (or a moment) when the connection was measured carrying the file. -/
theorem smart_ignores_host_stall (s : St) (b : Bucket) (h : Option Nat) (st fl : Nat) (line : Option Nat) (now : Nat)
    (hl : lineCarries fl line = true) : (step smartRule s (.stall b h st fl line now)).st = s := by
  simp [step, stall, smartRule, goalCounts, hl]

theorem smart_refines_doc_without_line (s : St) (e : Ev)
    (he : ∀ b h st fl line now, e = .stall b h st fl line now → line = none) :
    step smartRule s e = step docRule s e := by
  cases e with
  | healthy => rfl
  | played => rfl
  | query => rfl
  | stall b h st fl line now =>
    have hl := he b h st fl line now rfl
    subst hl
    simp [step, stall, smartRule, docRule, goalCounts, lineCarries]

/-- A stall the documented rule counts, which the connection measurement doesn't contradict, counts here too. -/
theorem smart_real_slowness_counts (st fl l : Nat) (hd : docCounts st fl (some l) = true) (hl : l * 10 < fl * 9) :
    smartRule.counts st fl (some l) = true := by
  simp only [smartRule, goalCounts, hd, lineCarries]; simp; omega

theorem roundDiv_mono100 (x y : Nat) (h : x ≤ y) : roundDiv x 100 ≤ roundDiv y 100 := by
  unfold roundDiv; split <;> split <;> omega

theorem drop_mono (p m m' : Nat) (h : m ≤ m') : drop p m ≤ drop p m' := by
  unfold drop; apply roundDiv_mono100; unfold dropRaw; omega

/-- What a counted stall leaves a prior estimate `p` at, under a rule. -/
def stallTo (r : Rule) (p st : Nat) (line : Option Nat) : Nat := max (drop p (clampV (r.target st line))) (r.floor p line)

/-- Never lower than where the documented rule puts the estimate. -/
theorem smart_never_below_doc (p st : Nat) (line : Option Nat) :
    stallTo docRule p st line ≤ stallTo smartRule p st line := by
  have := drop_mono p (clampV st) (clampV (max st (line.getD 0))) (by simp only [clampV]; omega)
  simp only [stallTo, docRule, smartRule]; omega

/-- With a connection measurement, never below the lower of the prior estimate and that measured speed. -/
theorem smart_never_below_line (p st l : Nat) : min p (clampV l) ≤ stallTo smartRule p st (some l) := by
  simp only [stallTo, smartRule]; omega

/-- `f` applied `n` times. -/
def times (f : Nat → Nat) : Nat → Nat → Nat
  | 0, p => p
  | n + 1, p => times f n (f p)

/-- ...however many times the same slow stretch is written (the gate makes it once; this holds regardless). -/
theorem smart_repeat_floor (p st l n : Nat) : min p (clampV l) ≤ times (fun q => stallTo smartRule q st (some l)) n p := by
  induction n generalizing p with
  | zero => simp only [times]; omega
  | succ n ih =>
    simp only [times]
    have h1 := ih (stallTo smartRule p st (some l))
    have h2 := smart_never_below_line p st l
    omega

/-- And never above the prior: a stall still never raises the estimate. -/
theorem smart_le_prior (p st : Nat) (line : Option Nat) (hp : 10 ≤ p) : stallTo smartRule p st line ≤ p := by
  cases line with
  | none =>
    have := drop_le_prior p (clampV st) hp
    simp only [stallTo, smartRule, Option.getD, Nat.max_zero]; omega
  | some l =>
    have := drop_le_prior p (clampV (max st l)) hp
    simp only [stallTo, smartRule, Option.getD]; omega

/-- The shipped rule's own upper bound: a counted stall leaves the estimate at most the faster of the stall's speed and
    the connection's measured speed (`drop_le_stall` bounds only the `drop` step, the documented rule's whole move). -/
theorem smart_le_target (p st : Nat) (line : Option Nat) :
    stallTo smartRule p st line ≤ clampV (max st (line.getD 0)) := by
  have h1 := drop_le_stall p (clampV (max st (line.getD 0))) (by simp only [clampV]; omega)
  cases line with
  | none => simp only [stallTo, smartRule, Option.getD] at h1 ⊢; omega
  | some l => simp only [stallTo, smartRule, Option.getD, clampV] at h1 ⊢; omega

/-- So it need not sink to the stall's speed: a 20 Mbit/s stall on a connection measured at 30 leaves a 30 Mbit/s
    estimate at 30 (the floor: never below the lower of the prior and the measured speed). -/
theorem smart_counted_may_keep : stallTo smartRule 300 200 (some 300) = 300 := by decide

/-- A silent server (a stall at 0) changes nothing under the shipped rule either, whatever the connection measured. -/
theorem smart_server_drop_ignored (s : St) (b : Bucket) (h : Option Nat) (fl : Nat) (line : Option Nat) (now : Nat) :
    (step smartRule s (.stall b h 0 fl line now)).st = s := by
  simp [step, stall, smartRule, goalCounts, docCounts]

/-- The learner stores exactly `stallTo` for a counted stall with a fresh prior. -/
theorem stall_stores (r : Rule) (s : St) (b : Bucket) (h : Option Nat) (st fl : Nat) (line : Option Nat) (now : Nat)
    (p : Sample) (hp : freshV (resetH s b h) b now = some p) (hc : r.counts st fl line = true) :
    (step r s (.stall b h st fl line now)).st.samp b = some ⟨stallTo r p.v st line, now⟩ := by
  simp only [step, stall, hc, ↓reduceIte, hp, St.setS, stallTo]

/-- A counted stall sinks the estimate no lower than the connection's own measured speed (when that is below
    where the 0.75 step would take it): the stall's worst seconds are not the connection. -/
theorem smart_sinks_to_line (p st l : Nat) (hl : 10 ≤ l) (hmax : l ≤ 20000) (hlp : l * 100 ≤ p * 75) :
    l ≤ stallTo smartRule p st (some l) := by
  have h1 := roundDiv_ge (dropRaw p (clampV (smartRule.target st (some l)))) 100
  have h2 : l * 100 ≤ dropRaw p (clampV (smartRule.target st (some l))) := by
    simp only [dropRaw, clampV, smartRule, Option.getD]; omega
  simp only [stallTo]; unfold drop at *; omega

theorem smart_slow_host_harmless :
    ((run smartRule St.empty poisonTrace).getLast?.bind Out.budget) = some (1380, 2300) := by decide

theorem andor_smart :
    effectiveCap 150 true (some 1380) = 150 ∧
    capTier 150 133 true = 2 ∧ capTier 150 92 true = 2 ∧ capTier 150 33 true = 2 := by decide

/-- Wi-Fi learned at 40 Mbit/s, then a 20 Mbit/s file stalls at 2 Mbit/s while the playback measured the
    connection at 15 Mbit/s: the connection really is too slow for the file. -/
def slowWifiTrace : List Ev :=
  [ .healthy .wifi none 400 0,
    .stall .wifi none 20 200 (some 150) 1000,
    .query .wifi none 2000 ]

/-- The documented rule sinks to the stall's 2 Mbit/s (the 6 Mbit/s floor); the shipped one to the measured
    15 Mbit/s, a 10.5 Mbit/s limit: lower than before (28), as it should be, but not the floor. -/
theorem smart_real_slowness_lowers :
    ((run docRule St.empty slowWifiTrace).getLast?.bind Out.budget) = some (60, 20) ∧
    ((run smartRule St.empty slowWifiTrace).getLast?.bind Out.budget) = some (105, 150) := by decide

/-! ## 11b. Smooth playing is proof (REV 144, fix 3) -/

theorem capOf_allows (b : Bucket) (v fl : Nat) (h : fl * 100 ≤ v * headroom b) : fl ≤ capOf b v := by
  have h1 := roundDiv_ge (capRaw b v) 100
  have h2 : fl * 100 ≤ capRaw b v := by unfold capRaw; omega
  have h3 : fl ≤ capRaw b v / 100 := by
    rw [Nat.le_div_iff_mul_le (by decide)]; exact h2
  unfold capOf; omega

theorem playedNeed_allows (b : Bucket) (fl : Nat) (hmax : fl ≤ 12000) : fl * 100 ≤ playedNeed b fl * headroom b := by
  cases b <;> simp only [playedNeed, ceilDiv, clampV, headroom] <;> omega

/-- Theorem 16 (smooth playing is proof): right after a file at [fl] played two minutes with no stall, the network's
    limit allows it, whatever was learned before (a counted stall included), up to 1,200 Mbit/s. -/
theorem played_proves (r : Rule) (s : St) (b : Bucket) (fl now : Nat) (hfl : 0 < fl) (hmax : fl ≤ 12000) :
    ∃ c v, (query (step r s (.played b none fl now)).st b none now).budget = some (c, v) ∧ fl ≤ c := by
  have hne : fl ≠ 0 := by omega
  have hall := playedNeed_allows b fl hmax
  simp only [step, played, hne, ↓reduceIte, resetH]
  split
  · have hs : ¬ stale ⟨playedNeed b fl, now⟩ now := by unfold stale; simp
    refine ⟨capOf b (playedNeed b fl), playedNeed b fl, ?_, capOf_allows b _ fl hall⟩
    simp [query, budgetOf, freshV, freshS, St.setS, hs]
  · rename_i p _
    have hs : ¬ stale ⟨max p.v (playedNeed b fl), now⟩ now := by unfold stale; simp
    refine ⟨capOf b (max p.v (playedNeed b fl)), max p.v (playedNeed b fl), ?_, capOf_allows b _ fl ?_⟩
    · simp [query, budgetOf, freshV, freshS, St.setS, hs]
    · exact Nat.le_trans hall (Nat.mul_le_mul_right _ (Nat.le_max_right _ _))

/-- A smooth play never lowers what was learned on the network. -/
theorem played_never_lowers (s : St) (b : Bucket) (fl now : Nat) (p : Sample) (hfl : 0 < fl)
    (hp : freshV s b now = some p) : ∃ x, (played s b none fl now).st.samp b = some x ∧ p.v ≤ x.v := by
  have hne : fl ≠ 0 := by omega
  simp only [played, hne, ↓reduceIte, resetH, hp]
  exact ⟨⟨max p.v (playedNeed b fl), now⟩, by simp [St.setS], Nat.le_max_left _ _⟩

/-- The owner's case: a slow server's stall left the VPN at the 6 Mbit/s floor (REV 142), then a 13.3 Mbit/s 4K played
    two minutes with no stall: the VPN's limit is back above it at once, not a day later. -/
def playedTrace : List Ev :=
  [ .healthy .vpn none 2300 0,
    .stall .vpn none 10 100 none 1000,
    .query .vpn none 2000,
    .played .vpn none 133 200000,
    .query .vpn none 300000 ]

theorem played_lifts_the_floor :
    ((run docRule St.empty playedTrace).getLast?.bind Out.budget) = some (133, 222) := by decide

/-! ## 12. Starting fresh -/

/-- `VeraNetSpeed.forget`: every sample and every remembered handle gone. -/
def forget (_ : St) : St := St.empty

theorem forget_no_cap (s : St) (b : Bucket) (h : Option Nat) (now : Nat) :
    (query (forget s) b h now).budget = none := by
  cases h <;> simp [forget, St.empty, query, budgetOf, freshV, St.setH]

theorem fresh_start_learns (r : Rule) (s : St) (b : Bucket) (m now : Nat) (hm : 0 < m) :
    (query (step r (forget s) (.healthy b none m now)).st b none now).budget = some (capOf b (clampV m), clampV m) := by
  have hne : m ≠ 0 := by omega
  have hs : ¬ stale ⟨clampV m, now⟩ now := by unfold stale; simp
  simp [forget, St.empty, step, healthy, hne, resetH, freshV, freshS, St.setS, query, budgetOf, hs]

/-! ## 13. One buffering episode, one write (`VeraStallGate`) -/

/-- What `VeraPlayback` tells the gate: a stall began (STATE_BUFFERING), it tries to write (a 500 ms tick or the
    stall's end) and whether the learner took it (`recordStall`'s answer), the stall ended. -/
inductive GEv where
  | begin | attempt (taken : Bool) | finish
  deriving Repr, DecidableEq

structure Gate where
  isOpen : Bool
  used : Bool
  deriving Repr, DecidableEq

def Gate.closed : Gate := ⟨false, false⟩

/-- The gate's step: whether this event writes to the learner. A try goes ahead while the episode has written
    nothing yet; one the learner refuses (the stall didn't count after all) leaves the gate open for a later tick. -/
def gateStep (g : Gate) : GEv → Gate × Bool
  | .begin => (⟨true, false⟩, false)
  | .attempt taken => if g.isOpen && !g.used then (⟨true, taken⟩, taken) else (g, false)
  | .finish => (Gate.closed, false)

/-- Whether the gate lets a try reach the learner at all (`VeraStallGate.open`) -/
def gateOpen (g : Gate) : Bool := g.isOpen && !g.used

def gateRun : Gate → List GEv → List Bool
  | _, [] => []
  | g, e :: es => (gateStep g e).2 :: gateRun (gateStep g e).1 es

def writes (g : Gate) (es : List GEv) : Nat := (gateRun g es).count true
def begins (es : List GEv) : Nat := es.count .begin

theorem gate_writes_le (g : Gate) (es : List GEv) :
    writes g es ≤ begins es + (if g.isOpen && !g.used then 1 else 0) := by
  induction es generalizing g with
  | nil => simp [writes, gateRun]
  | cons e es ih =>
    have := ih (gateStep g e).1
    cases e with
    | begin => simp only [writes, begins, gateRun, List.count_cons] at this ⊢; simp [gateStep] at this ⊢; omega
    | finish => simp only [writes, begins, gateRun, List.count_cons] at this ⊢; simp [gateStep, Gate.closed] at this ⊢; omega
    | attempt t =>
      simp only [writes, begins, gateRun, List.count_cons] at this ⊢
      cases ho : g.isOpen <;> cases hu : g.used <;> cases t <;> simp [gateStep, ho, hu] at this ⊢ <;> omega

/-- Over a whole playback: never more writes than stalls began. -/
theorem gate_writes_le_begins (es : List GEv) : writes Gate.closed es ≤ begins es := by
  have := gate_writes_le Gate.closed es; simp [Gate.closed] at this ⊢; omega

/-- Within one episode (from its start, no new begin), at most one write, whatever the number of ticks. -/
theorem gate_one_per_episode (es : List GEv) (h : begins es = 0) : writes ⟨true, false⟩ es ≤ 1 := by
  have := gate_writes_le ⟨true, false⟩ es; simp at this; omega

/-- The episode's first try the learner takes is the one that writes... -/
theorem gate_first_taken_writes (g : Gate) : (gateStep (gateStep g .begin).1 (.attempt true)).2 = true := by
  simp [gateStep]

/-- ...and a refused try doesn't use the episode's write up: a later one still goes ahead. -/
theorem gate_refused_keeps_open (g : Gate) (h : gateOpen g = true) : gateOpen (gateStep g (.attempt false)).1 = true := by
  simp only [gateOpen, Bool.and_eq_true, Bool.not_eq_true'] at h
  simp [gateStep, gateOpen, h.1, h.2]

/-! ## 14. The connection speed a stall is judged against (`VeraLineWindow`) -/

/-- One measured burst: when it ended (ms), on which network (counted up at every network change), its speed. -/
structure LSample where
  t : Nat
  net : Nat
  v : Nat
  deriving Repr, DecidableEq

def lineWindowMs : Nat := 60000

/-- A burst counts when it is from the current network and ended within the last minute. -/
def inWindow (now net : Nat) (x : LSample) : Bool := x.net == net && decide (x.t ≤ now) && decide (now ≤ x.t + lineWindowMs)

/-- The bursts `lineMbps` takes the median of (none: no connection measurement, `line = none`). -/
def lineSamples (ss : List LSample) (now net : Nat) : List LSample := ss.filter (inWindow now net)

theorem line_new_network_empty (ss : List LSample) (now net : Nat) (h : ∀ x ∈ ss, x.net < net) :
    lineSamples ss now net = [] := by
  unfold lineSamples
  rw [List.filter_eq_nil_iff]
  intro x hx
  have := h x hx
  simp [inWindow]; intro he; omega

theorem line_old_ignored (x : LSample) (now net : Nat) (h : now > x.t + lineWindowMs) : inWindow now net x = false := by
  simp [inWindow]; intro _ _; omega

theorem line_window_only (ss : List LSample) (now net : Nat) :
    ∀ x ∈ lineSamples ss now net, x.net = net ∧ x.t ≤ now ∧ now ≤ x.t + lineWindowMs := by
  intro x hx
  simp [lineSamples, inWindow] at hx
  exact ⟨hx.2.1.1, hx.2.1.2, hx.2.2⟩

/-- Ascending order (insertion sort). -/
def insertAsc (x : Nat) : List Nat → List Nat
  | [] => [x]
  | y :: ys => if x ≤ y then x :: y :: ys else y :: insertAsc x ys

def sortAsc : List Nat → List Nat := List.foldr insertAsc []

/-- The connection speed a stall is judged against (`VeraLineWindow.mbps`): the median of the window's bursts (speeds
    in tenths), in hundredths of a Mbit/s so an even count's mean of the middle two is exact; none with no bursts. -/
def lineMedian (vs : List Nat) : Option Nat :=
  let s := sortAsc vs
  let n := s.length
  if n = 0 then none
  else if n % 2 = 1 then some (s.getD (n / 2) 0 * 10)
  else some ((s.getD (n / 2 - 1) 0 + s.getD (n / 2) 0) * 5)

/-- Codex round 7's case: bursts of 0.4, 2 and 4 Mbit/s judge a stall against 2 Mbit/s (not the slowest, 0.4), and
    with a fourth of 3 Mbit/s against 2.5. -/
theorem lineMedian_middle : lineMedian [40, 200, 400] = some 2000 ∧ lineMedian [400, 40, 300, 200] = some 2500 := by
  decide

theorem lineMedian_empty : lineMedian [] = none := rfl

/-! ## 15. Which connection's bytes count (`VeraThroughput.onOpen`, `veraAdmits`) -/

/-- An open's reads count when it was asked for on the current network (`asked`, the epoch when the open began) and
    the connection it got was made on it (`conn`: the epoch when that socket connected; one made before this playback
    tracked anything is 0, the network the playback started on). A pooled socket from before a network change has an
    older `conn`, so its bytes count for neither network. -/
def admits (epoch asked conn : Nat) : Bool := asked == epoch && conn == epoch

theorem admits_iff (epoch asked conn : Nat) : admits epoch asked conn = true ↔ asked = epoch ∧ conn = epoch := by
  simp [admits]

/-- A socket from before the change never counts, even for an open asked for after it. -/
theorem admits_old_socket (epoch asked conn : Nat) (h : conn < epoch) : admits epoch asked conn = false := by
  simp [admits]; intro _; omega

/-- An open a change crossed never counts, whatever socket it got. -/
theorem admits_crossed (epoch asked conn : Nat) (h : asked ≠ epoch) : admits epoch asked conn = false := by
  simp [admits, h]

/-- Whatever counted before a change counts no more after it. -/
theorem admits_after_change (epoch asked conn : Nat) (h : admits epoch asked conn = true) :
    admits (epoch + 1) asked conn = false := by
  simp [admits] at h ⊢; omega

/-! ### Sockets another client made (`VeraHttp.VeraConnStamp`, `veraConnEpoch`)

    The stream pool is shared: link checks and every playback use it. A playback knows the epoch of each socket it made
    itself (`own`). Every client on the pool stamps the sockets it makes: when it began connecting (`t`) and Android's
    default network then (`net`, its handle; none when unknown). A playback keeps each epoch's start and handle
    (`nets`, oldest first; epoch 0's start is 0: anything made before the playback is on its first network). -/

structure Stamp where
  t : Nat
  net : Option Nat
  deriving Repr, DecidableEq

/-- The epoch a socket's stamp points at: the playback's own note (`own`, the epoch it began connecting in) or, for a
    socket another client made, the epoch whose span holds the stamp's start `t`. -/
def connCandidate (own : Option Nat) (nets : List (Nat × Option Nat)) (t : Nat) : Option Nat :=
  match own with
  | some e => some e
  | none =>
    let n := (nets.filter (fun p => decide (p.1 ≤ t))).length
    if n = 0 then none else some (n - 1)

/-- The epoch a socket was made on, none when it can't be known: the candidate epoch, only when the stamp's network is
    that epoch's network. That holds for the playback's own sockets too: one it opened after Android's default network
    moved but before the playback heard of it (its callback still queued) carries the new network's stamp and the old
    epoch, so it counts for neither. -/
def connEpoch (own : Option Nat) (nets : List (Nat × Option Nat)) (s : Option Stamp) : Option Nat :=
  match s with
  | none => none
  | some st =>
    match st.net, connCandidate own nets st.t with
    | some h, some e =>
      match nets[e]? with
      | some (_, some h') => if h' = h then some e else none
      | _ => none
    | _, _ => none

/-- Whether an open's bytes count, with a socket of unknown origin counting for none. -/
def admitsC (epoch asked : Nat) : Option Nat → Bool
  | some c => admits epoch asked c
  | none => false

theorem admitsC_unknown (epoch asked : Nat) : admitsC epoch asked none = false := rfl

/-- The playback's own socket, made on its epoch's network, keeps the epoch it noted. -/
theorem connEpoch_own (e t h t₀ : Nat) (nets : List (Nat × Option Nat)) (hn : nets[e]? = some (t₀, some h)) :
    connEpoch (some e) nets (some ⟨t, some h⟩) = some e := by
  simp [connEpoch, connCandidate, hn]

/-- A socket nobody stamped, or stamped with no known network, counts for none, the playback's own included. -/
theorem connEpoch_unstamped (own : Option Nat) (nets : List (Nat × Option Nat)) : connEpoch own nets none = none := rfl
theorem connEpoch_no_net (own : Option Nat) (nets : List (Nat × Option Nat)) (t : Nat) :
    connEpoch own nets (some ⟨t, none⟩) = none := by
  simp [connEpoch]

/-- Any socket, the playback's own or another client's, is given an epoch only when it was made on that epoch's
    network. -/
theorem connEpoch_same_network (own : Option Nat) (nets : List (Nat × Option Nat)) (s : Stamp) (e : Nat)
    (h : connEpoch own nets (some s) = some e) : ∃ h₀ t₀, s.net = some h₀ ∧ nets[e]? = some (t₀, some h₀) := by
  simp only [connEpoch] at h
  split at h
  · rename_i h₀ e₀ hn hc
    split at h
    · rename_i t₀ h' hget
      split at h
      · rename_i heq
        simp only [Option.some.injEq] at h
        subst h; subst heq
        exact ⟨h', t₀, hn, hget⟩
      · simp at h
    · simp at h
  · simp at h

/-- Codex round 7's case: the default network moves from Wi-Fi (1) to mobile data (2) while the playback's callback is
    still queued; a socket the playback opens then is stamped with mobile data but noted in the Wi-Fi epoch: it counts
    for neither. -/
theorem own_socket_before_callback : connEpoch (some 0) [(0, some 1)] (some ⟨5, some 2⟩) = none := by decide

/-- Codex round 6's case: a link check makes a socket on Wi-Fi (network 1); the phone moves to mobile data (2) and a
    playback starts there and reuses the pooled socket: it counts for neither network. -/
theorem probe_socket_other_network : connEpoch none [(0, some 2)] (some ⟨5, some 1⟩) = none := by decide

/-- A socket made on the playback's first network before its change counts as epoch 0's, so not for epoch 1. -/
theorem stamped_before_change :
    connEpoch none [(0, some 1), (10, some 2)] (some ⟨5, some 1⟩) = some 0 ∧
    admitsC 1 1 (connEpoch none [(0, some 1), (10, some 2)] (some ⟨5, some 1⟩)) = false := by decide

/-- Back on the first network (Wi-Fi, mobile data, Wi-Fi again): a socket from the first stretch is epoch 0's, not the
    third's, so it still doesn't count. -/
theorem stamped_back_and_forth :
    admitsC 2 2 (connEpoch none [(0, some 1), (10, some 2), (20, some 1)] (some ⟨5, some 1⟩)) = false := by decide

/-- Whether the socket a call acquired is the one it just connected (`veraMadeHere`, used before stamping it or noting
    its epoch): it connected (TCP, and TLS if any) and the acquired socket's TLS handshake is the very one it made
    (`tls`, `got`: handshakes by identity); with no TLS, only a socket calls can't share (`multiplexed` false). OkHttp
    hands a call that raced another for the same host a pooled multiplexed socket and drops its own (HTTP/2
    coalescing): that socket keeps the stamp of the client that made it. -/
def madeHere (connected : Bool) (tls got : Option Nat) (multiplexed : Bool) : Bool :=
  connected && match tls, got with
    | some a, some b => a == b
    | none, none => !multiplexed
    | _, _ => false

/-- A call handed another socket than the one it connected doesn't claim it. -/
theorem madeHere_raced (a b : Nat) (m : Bool) (h : a ≠ b) : madeHere true (some a) (some b) m = false := by
  simp [madeHere, h]

/-- A call whose connect failed claims nothing it's handed after (a pooled socket). -/
theorem madeHere_failed (tls got : Option Nat) (m : Bool) : madeHere false tls got m = false := rfl

/-- Without TLS, a shareable socket can't be told apart, so it's never claimed. -/
theorem madeHere_plain_shared : madeHere true none none true = false := rfl

/-- Its own socket, and only that, is claimed. -/
theorem madeHere_own (a : Nat) (m : Bool) : madeHere true (some a) (some a) m = true := by simp [madeHere]

/-! ## 16. No healthy write straight after a stall (`VeraPlayback.maybeRecordHealthy`, `veraHealthyOk`) -/

/-- The smooth playing a healthy write needs after the playback's last stall the learner was told of. -/
def healthyMs : Nat := 15000

/-- A healthy write is allowed unless the learner was told of a stall (counted or refused) on this same network
    (`stall = some (its epoch, the playing time then)`) less than `healthyMs` of playing ago. A stall whose fast bursts
    showed the host was slow must not let the same playback's slower bursts lower the estimate as "healthy". -/
def healthyOk (epoch played : Nat) : Option (Nat × Nat) → Bool
  | none => true
  | some (e, tp) => e != epoch || decide (tp + healthyMs ≤ played)

theorem healthy_waits_after_stall (epoch played tp : Nat) (h : played < tp + healthyMs) :
    healthyOk epoch played (some (epoch, tp)) = false := by
  simp [healthyOk]; omega

theorem healthy_after_smooth (epoch e played tp : Nat) (h : tp + healthyMs ≤ played) :
    healthyOk epoch played (some (e, tp)) = true := by
  simp [healthyOk]; omega

theorem healthy_other_network (epoch e played tp : Nat) (h : e ≠ epoch) :
    healthyOk epoch played (some (e, tp)) = true := by
  simp [healthyOk, h]

theorem healthy_no_stall (epoch played : Nat) : healthyOk epoch played none = true := by simp [healthyOk]

end VeraNetBudget

/-! ## The fixture: deterministic traces with both models' expected outputs -/

open VeraNetBudget

def lcg (x : Nat) : Nat := (x * 1103515245 + 12345) % 2147483648

def rnd (n : Nat) : StateM Nat Nat := do
  let x := lcg (← get)
  set x
  pure ((x / 65536) % n)

def fmt (v : Nat) : String := s!"{v / 10}.{v % 10}"

/-- Hundredths as a decimal -/
def fmtH (v : Nat) : String := s!"{v / 100}." ++ (if v % 100 < 10 then "0" else "") ++ s!"{v % 100}"

def jOpt (f : α → String) : Option α → String
  | none => "null"
  | some a => f a

def jHandle : Option Nat → String := jOpt toString

def Ev.json : Ev → String
  | .healthy b h m now => s!"\{\"op\":\"healthy\",\"bucket\":\"{b.name}\",\"handle\":{jHandle h},\"mbps\":{fmt m},\"t\":{now}}"
  | .played b h fl now => s!"\{\"op\":\"played\",\"bucket\":\"{b.name}\",\"handle\":{jHandle h},\"file\":{fmt fl},\"t\":{now}}"
  | .stall b h st fl line now =>
    s!"\{\"op\":\"stall\",\"bucket\":\"{b.name}\",\"handle\":{jHandle h},\"stall\":{fmt st},\"file\":{fmt fl},\"line\":{jOpt fmt line},\"hostBound\":{lineCarries fl line && docCounts st fl line},\"lineCounts\":{docCounts st fl line && line.isSome},\"t\":{now}}"
  | .query b h now => s!"\{\"op\":\"query\",\"bucket\":\"{b.name}\",\"handle\":{jHandle h},\"t\":{now}}"

def outJson (e : Ev) (o : Out) : String :=
  let sample := jOpt (fun (x : Sample) => fmt x.v) (o.st.samp e.bucket)
  let budget := jOpt (fun (cv : Nat × Nat) => s!"\{\"cap\":{fmt cv.1},\"mbps\":{fmt cv.2}}") o.budget
  s!"\{\"sample\":{sample},\"budget\":{budget}}"

def buckets : List Bucket := [.wifi, .mobile, .vpn, .ethernet]

def genEv (t : Nat) : StateM Nat (Ev × Nat) := do
  let b := buckets.getD (← rnd 4) .wifi
  let h := match (← rnd 5) with | 0 => none | 1 => some 2 | _ => some 1
  let dt ← match (← rnd 10) with
    | 0 => do pure (86400000 + (← rnd 3600000))
    | 1 => do pure (85000000 + (← rnd 3000000))
    | _ => rnd 600000
  let back ← rnd 25
  let skew ← rnd 900000
  let now := if back == 0 then t - skew else t + dt
  let mbps ← match (← rnd 8) with
    | 0 => do pure (1 + (← rnd 9))
    | 1 => do pure (20000 + (← rnd 9000))
    | _ => do pure (1 + (← rnd 3000))
  let fl := 10 + (← rnd 400)
  let st ← match (← rnd 6) with
    | 0 => pure 0
    | _ => rnd 400
  let line ← match (← rnd 4) with
    | 0 => pure none
    | 1 => do pure (some (1 + (← rnd fl)))
    | _ => do pure (some (1 + (← rnd 3000)))
  let e := match (← rnd 11) with
    | 0 | 1 | 2 | 3 => Ev.healthy b h mbps now
    | 4 | 5 | 6 => Ev.stall b h st fl line now
    | 7 => Ev.played b h fl now
    | _ => Ev.query b h now
  pure (e, now)

def genTrace : StateM Nat (List Ev) := do
  let n := 1 + (← rnd 14)
  let mut t := 1765000000000
  let mut out : Array Ev := #[]
  for _ in [0:n] do
    let (e, t') ← genEv t
    out := out.push e
    t := t'
  pure out.toList

def handTraces : List (String × List Ev) :=
  [ ("slow host on a fast VPN (the Andor pick)", poisonTrace),
    ("a day later", poisonTrace ++ [.query .vpn (some 7) (1060000 + 82800000), .query .vpn (some 7) (1060000 + 86400001)]),
    ("VPN reconnect drops the estimate", [.healthy .vpn (some 7) 400 0, .query .vpn (some 7) 10, .query .vpn (some 8) 20, .query .vpn (some 8) 30]),
    ("a real slow connection still counts", [.healthy .mobile (some 3) 400 0, .stall .mobile (some 3) 30 80 (some 35) 1000, .query .mobile (some 3) 2000]),
    ("slow Wi-Fi sinks to the measured speed", slowWifiTrace),
    ("a stall before anything was measured", [.healthy .vpn none 900 0, .stall .vpn none 15 120 none 1000, .query .vpn none 2000]),
    ("a silent server never counts", [.healthy .wifi none 500 0, .stall .wifi none 0 80 none 1000, .query .wifi none 2000]),
    ("clock set back", [.healthy .ethernet none 900 1000000000, .query .ethernet none 999000000, .query .ethernet none 1000000000]),
    ("a smooth play proves the network", playedTrace),
    ("a smooth play never lowers", [.healthy .wifi none 900 0, .played .wifi none 80 1000, .query .wifi none 2000]) ]

def anyTie (outs : List Out) : Bool := outs.any (·.tie)

def traceJson (id : String) (es : List Ev) : Option String :=
  let d := run docRule St.empty es
  let g := run smartRule St.empty es
  let ties := anyTie d || anyTie g
  let evs := ",".intercalate (es.map Ev.json)
  let dj := ",".intercalate ((es.zip d).map fun (e, o) => outJson e o)
  let gj := ",".intercalate ((es.zip g).map fun (e, o) => outJson e o)
  some s!"\{\"id\":{id},\"ties\":{ties},\"events\":[{evs}],\"doc\":[{dj}],\"smart\":[{gj}]}"

def capCases : List String := Id.run do
  let mut out : Array String := #[]
  for m in [0, 60, 150, 250] do
    for on in [true, false] do
      for bud in [none, some 60, some 72, some 138, some 400] do
        let bj := jOpt fmt bud
        out := out.push s!"\{\"manual\":{fmt m},\"adaptive\":{on},\"budget\":{bj},\"cap\":{fmt (effectiveCap m on bud)}}"
  pure out.toList

def tierCases : List String := Id.run do
  let mut out : Array String := #[]
  for c in [0, 60, 72, 150, 250] do
    for r in [0, 33, 69, 92, 133, 150, 172, 173, 288] do
      for est in [true, false] do
        out := out.push s!"\{\"cap\":{fmt c},\"rate\":{fmt r},\"rateEst\":{est},\"tier\":{capTier c r est}}"
  pure out.toList

def freshCases : List String := Id.run do
  let mut out : Array String := #[]
  for b in buckets do
    for m in [5, 10, 33, 80, 150, 230, 999, 2300, 25000] do
      let st := (step smartRule (forget St.empty) (.healthy b none m 1000)).st
      let o := query st b none 1000
      out := out.push s!"\{\"bucket\":\"{b.name}\",\"mbps\":{fmt m},\"budget\":{jOpt (fun (cv : Nat × Nat) => s!"\{\"cap\":{fmt cv.1},\"mbps\":{fmt cv.2}}") o.budget}}"
  pure out.toList

def GEv.json : GEv → String
  | .begin => "\"begin\"" | .attempt true => "\"taken\"" | .attempt false => "\"refused\"" | .finish => "\"finish\""

def genGate : StateM Nat String := do
  let n := 1 + (← rnd 20)
  let mut es : Array GEv := #[]
  for _ in [0:n] do
    let e := match (← rnd 7) with | 0 => GEv.begin | 1 => GEv.finish | 2 | 3 => GEv.attempt false | _ => GEv.attempt true
    es := es.push e
  let w := gateRun Gate.closed es.toList
  pure s!"\{\"events\":[{",".intercalate (es.toList.map GEv.json)}],\"writes\":[{",".intercalate (w.map toString)}]}"

/-- A line-window trace: bursts, network changes and queries (each query with the bursts it should use). -/
def genLine : StateM Nat String := do
  let n := 1 + (← rnd 24)
  let mut t := 100000
  let mut net := 0
  let mut ss : List LSample := []
  let mut out : Array String := #[]
  for _ in [0:n] do
    t := t + (← rnd 40000)
    match (← rnd 7) with
    | 0 =>
      net := net + 1
      out := out.push "{\"op\":\"network\"}"
    | 1 | 2 =>
      -- (sometimes with the burst in progress: dated by its last read, on the current network, maybe outside the window)
      let mut extra : Option LSample := none
      if (← rnd 3) == 0 then
        let back ← rnd 70000
        let v ← rnd 3000
        extra := some ⟨t - back, net, 1 + v⟩
      let used := lineSamples (ss ++ extra.toList) t net
      let want := used.map (fmt ·.v)
      let med := match lineMedian (used.map (·.v)) with | none => "null" | some m => fmtH m
      let exs := match extra with | none => "" | some x => s!",\"extra\":[{x.t},{fmt x.v}]"
      out := out.push s!"\{\"op\":\"query\",\"t\":{t},\"want\":[{",".intercalate want}],\"median\":{med}{exs}}"
    | _ =>
      let v := 1 + (← rnd 3000)
      ss := ss ++ [⟨t, net, v⟩]
      out := out.push s!"\{\"op\":\"burst\",\"t\":{t},\"mbps\":{fmt v}}"
  pure s!"[{",".intercalate out.toList}]"

def admitCases : List String := Id.run do
  let mut out : List String := []
  for e in [0:4] do
    for a in [0:4] do
      for c in [0:4] do
        out := out ++ [s!"\{\"epoch\":{e},\"asked\":{a},\"conn\":{c},\"admits\":{admits e a c}}"]
  out

def jNets (nets : List (Nat × Option Nat)) : String :=
  "[" ++ ",".intercalate (nets.map fun (t, h) => s!"[{t},{jHandle h}]") ++ "]"

def connCases : List String := Id.run do
  let netss : List (List (Nat × Option Nat)) :=
    [[], [(0, some 1)], [(0, none)], [(0, some 1), (10, some 2)], [(0, some 1), (10, some 2), (20, some 1)],
     [(0, none), (10, some 2)], [(0, some 2), (10, none), (20, some 2)]]
  let stamps : List (Option Stamp) := none :: (Id.run do
    let mut acc : List (Option Stamp) := []
    for t in [0, 5, 10, 15, 20, 25] do
      for h in [none, some 1, some 2] do
        acc := acc ++ [some ⟨t, h⟩]
    acc)
  let mut out : List String := []
  for own in [none, some 0, some 2] do
    for nets in netss do
      for st in stamps do
        let js := match st with | none => "null" | some x => s!"[{x.t},{jHandle x.net}]"
        out := out ++ [s!"\{\"own\":{jHandle own},\"nets\":{jNets nets},\"stamp\":{js},\"epoch\":{jHandle (connEpoch own nets st)}}"]
  out

def madeCases : List String := Id.run do
  let ids : List (Option Nat) := [none, some 1, some 2]
  let mut out : List String := []
  for c in [false, true] do
    for tls in ids do
      for got in ids do
        for m in [false, true] do
          out := out ++ [s!"\{\"connected\":{c},\"tls\":{jHandle tls},\"got\":{jHandle got},\"multiplexed\":{m},\"made\":{madeHere c tls got m}}"]
  out

def healthyCases : List String := Id.run do
  let mut out : List String := []
  for e in [0:3] do
    for played in [0, 14999, 15000, 20000, 29999, 30000, 45000] do
      out := out ++ [s!"\{\"epoch\":{e},\"played\":{played},\"stall\":null,\"ok\":{healthyOk e played none}}"]
      for se in [0:3] do
        for tp in [0, 5000, 15000] do
          out := out ++ [s!"\{\"epoch\":{e},\"played\":{played},\"stall\":[{se},{tp}],\"ok\":{healthyOk e played (some (se, tp))}}"]
  out

def main : IO Unit := do
  let hand := (handTraces.map fun (name, es) => traceJson s!"\"{name}\"" es).filterMap id
  let (rand, _) := (do
      let mut acc : Array String := #[]
      for i in [0:600] do
        let es ← genTrace
        if let some j := traceJson s!"{i}" es then acc := acc.push j
      pure acc : StateM Nat (Array String)).run 20261205
  let (gates, _) := (do
      let mut acc : Array String := #[]
      for _ in [0:200] do acc := acc.push (← genGate)
      pure acc : StateM Nat (Array String)).run 7
  let (lines, _) := (do
      let mut acc : Array String := #[]
      for _ in [0:200] do acc := acc.push (← genLine)
      pure acc : StateM Nat (Array String)).run 11
  let traces := ",\n".intercalate (hand ++ rand.toList)
  IO.println s!"\{\"spec\":\"vera/proofs/NetBudgetSpec.lean\",\n\"traces\":[\n{traces}\n],\n\"caps\":[{",".intercalate capCases}],\n\"tiers\":[{",".intercalate tierCases}],\n\"fresh\":[{",".intercalate freshCases}],\n\"gate\":[{",\n".intercalate gates.toList}],\n\"line\":[{",\n".intercalate lines.toList}],\n\"admit\":[{",".intercalate admitCases}],\n\"conn\":[{",".intercalate connCases}],\n\"made\":[{",".intercalate madeCases}],\n\"healthy\":[{",".intercalate healthyCases}]}"
