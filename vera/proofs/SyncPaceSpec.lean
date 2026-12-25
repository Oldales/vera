/- When a device talks to the sync service (vera/sync/pace.js, vera/sync/cloud-sync.js), and how what it sends is stored
   (vera/sync/worker/common.js).

   A device used to ask every 3 minutes and at each return to it, and sent a place or a viewing time every minute while
   something played. Most accounts have one device: nothing ever came back. Now a device asks as often as another
   device of the account was heard lately, and what playing makes waits for the pause or the end. All times are
   seconds. -/
namespace SyncPace

/-- What a device knows of the account's other devices: one wrote within the half hour, one within 30 days, or none -/
inductive Others
  | active | known | alone
  deriving DecidableEq

/-- When it looks: the app starts, comes back to the front, or stays open -/
inductive Moment
  | start | back | open_
  deriving DecidableEq

def activeFor : Nat := 1800
def knownFor : Nat := 30 * 86400
def day : Nat := 86400

/-- `ago`: how long ago another device's change was made. none: never heard. `shared`: a setup is shared with this
    account or by it, so changes come from another account too. -/
def others (ago : Option Nat) (shared : Bool) : Others :=
  match ago with
  | some a => if a ≤ activeFor then .active else if a ≤ knownFor || shared then .known else .alone
  | none => if shared then .known else .alone

/-- How long after the last exchange it asks again -/
def every (o : Others) (m : Moment) (playing : Bool) : Nat :=
  match o, m, playing with
  | .active, .open_, false => 180
  | .active, .open_, true => 900
  | .active, _, _ => 15
  | .known, .open_, false => 900
  | .known, .open_, true => 1800
  | .known, _, _ => 300
  | .alone, .start, _ => 900
  | .alone, _, _ => day

def due (o : Others) (m : Moment) (playing : Bool) (since : Nat) : Bool := decide (every o m playing ≤ since)

/-- No device goes longer than a day without asking, whatever it believes about the others. -/
theorem asks_daily (o : Others) (m : Moment) (p : Bool) (since : Nat) (h : day ≤ since) : due o m p since = true := by
  unfold due
  apply decide_eq_true
  apply Nat.le_trans _ h
  cases o <;> cases m <;> cases p <;> decide

/-- A device that heard another lately never asks later than one that didn't. -/
theorem closer_asks_sooner (m : Moment) (p : Bool) :
    every .active m p ≤ every .known m p ∧ every .known m p ≤ every .alone m p := by
  cases m <;> cases p <;> decide

/-- Once another device was heard, coming back to the app asks within five minutes for the 30 days after. -/
theorem heard_then_quick (a since : Nat) (shared p : Bool) (h : a ≤ knownFor) (s : 300 ≤ since) :
    due (others (some a) shared) .back p since = true := by
  unfold others
  by_cases h1 : a ≤ activeFor
  · simp only [h1, ite_true]
    cases p <;> exact decide_eq_true (Nat.le_trans (by decide) s)
  · simp only [h1, ite_false, h, decide_true, Bool.true_or, ite_true]
    cases p <;> exact decide_eq_true s

/-- An account with a shared setup is never treated as alone (a stopped share's keys go at the next opening). -/
theorem shared_not_alone (ago : Option Nat) : others ago true ≠ .alone := by
  unfold others
  cases ago with
  | none => simp
  | some a => by_cases h : a ≤ activeFor <;> simp [h]

/-- Left open for a whole day, a device on its own asks once. -/
theorem alone_once_a_day (p : Bool) (since : Nat) (h : since < day) : due .alone .open_ p since = false := by
  unfold due
  apply decide_eq_false
  cases p <;> exact Nat.not_le_of_gt h

/-! ## What waits to go up -/

/-- `settings`; `edit`: something the person did (profiles, ages, hidden titles…); `watching`: places, viewing time and
    watched marks; `made`: the For you list and its signals, which Vera makes by itself -/
inductive Kind
  | settings | edit | watching | made
  deriving DecidableEq

/-- How long what playing makes may wait. On an account's only device nobody waits for it, and it is kept on the device
    all the while, so a whole film goes at once. -/
def holdMax (o : Others) : Nat := if o = .alone then 10800 else 1800

/-- How long a change waits after the last one to the same thing (and `atMost` after the first). none: until the next
    exchange (`every` brings one within a day, `asks_daily`), or until something else goes. -/
def wait (k : Kind) (o : Others) (playing : Bool) : Option Nat :=
  match k, o, playing with
  | .made, .alone, _ => none
  | .made, _, true | .watching, _, true => some (holdMax o)
  | _, .alone, _ => some 60
  | .settings, _, _ => some 2
  | _, _, _ => some 20

def atMost (n : Nat) : Nat := max 60 n

/-- With another device about, everything goes up within half an hour, however often it changes and whatever plays. -/
theorem goes_within_half_hour (k : Kind) (o : Others) (p : Bool) (h : o ≠ .alone) : ∃ n, wait k o p = some n ∧ atMost n ≤ 1800 := by
  cases o <;> cases k <;> cases p <;> first | exact absurd rfl h | exact ⟨_, rfl, by decide⟩

/-- On an account's only device, whatever isn't Vera's own list goes within three hours, and within a minute once
    nothing plays. -/
theorem goes_within_three_hours (k : Kind) (p : Bool) (h : k ≠ .made) :
    (∃ n, wait k .alone p = some n ∧ atMost n ≤ 10800) ∧ ∃ n, wait k .alone false = some n ∧ atMost n ≤ 60 := by
  cases k <;> cases p <;> first | exact absurd rfl h | exact ⟨⟨_, rfl, by decide⟩, ⟨_, rfl, by decide⟩⟩

/-- What the person changes never waits for the end of what is playing. -/
theorem edits_dont_wait_for_playing (o : Others) (p : Bool) :
    wait .edit o p = wait .edit o false ∧ wait .settings o p = wait .settings o false := by
  cases o <;> cases p <;> decide

/-- With another device about, everything is as quick as it was once nothing plays. -/
theorem others_as_before (k : Kind) (o : Others) (h : o ≠ .alone) : ∃ n, wait k o false = some n ∧ n ≤ 20 := by
  cases o <;> cases k <;> first | exact absurd rfl h | exact ⟨_, rfl, by decide⟩

/-- Several waiting: the soonest one takes the others with it. -/
def soonest : List (Option Nat) → Option Nat
  | [] => none
  | none :: rest => soonest rest
  | some n :: rest => match soonest rest with
    | none => some n
    | some m => some (min n m)

theorem soonest_le (l : List (Option Nat)) (n : Nat) (h : some n ∈ l) : ∃ m, soonest l = some m ∧ m ≤ n := by
  induction l with
  | nil => cases h
  | cons x rest ih =>
    cases h with
    | head =>
      unfold soonest
      cases soonest rest with
      | none => exact ⟨n, rfl, Nat.le_refl _⟩
      | some m => exact ⟨min n m, rfl, Nat.min_le_left _ _⟩
    | tail _ h =>
      obtain ⟨m, e, le⟩ := ih h
      cases x with
      | none => exact ⟨m, e, le⟩
      | some k => exact ⟨min k m, by simp [soonest, e], Nat.le_trans (Nat.min_le_right _ _) le⟩

/-- When a device sends by itself: the change's own time, never before `retry` (the service said so, or it failed), and
    never sooner than `rest` after the last run ended, whatever stopped that one (cloudSync.sendAt). -/
def sendAt (due retry ranAt rest : Nat) : Nat := max (max due retry) (ranAt + rest)

/-- What a run leaves behind never makes it run again at once, however long ago the change was. -/
theorem runs_apart (due retry ranAt rest : Nat) : ranAt + rest ≤ sendAt due retry ranAt rest := Nat.le_max_right _ _

/-- The rest never puts off a change made after it: one waits as long itself (`others_as_before`: 2 and 20 s). -/
theorem rest_costs_nothing (changed w retry ranAt rest : Nat) (h : rest ≤ w) (after : ranAt ≤ changed) :
    sendAt (changed + w) retry ranAt rest = max (changed + w) retry := by unfold sendAt; omega

/-! ## Two devices changing the same thing

    A device that asks once a day can change its Home rows on a copy another device has changed since. The service keeps
    the newer row and sends it back (`stale_base_always_behind`, ViewerSyncSpec.lean), and the two are put together part
    by part (syncMerge.layout, syncMerge.categories). `P`: a part (the order, one hidden row, one name, one category). -/

def three {A : Type} [DecidableEq A] (base mine theirs : A) (theirsNewer : Bool) : A :=
  if mine = base then theirs else if theirs = base then mine else if theirsNewer then theirs else mine

def merged {P A : Type} [DecidableEq A] (base mine theirs : P → A) (theirsNewer : Bool) : P → A :=
  fun p => three (base p) (mine p) (theirs p) theirsNewer

/-- What only one of them changed stays, whichever copy is newer. -/
theorem both_edits_stay {P A : Type} [DecidableEq A] (base mine theirs : P → A) (n : Bool) (p : P) :
    (theirs p = base p → merged base mine theirs n p = mine p) ∧ (mine p = base p → merged base mine theirs n p = theirs p) := by
  unfold merged three
  constructor
  · intro h
    by_cases m : mine p = base p
    · simp [m, h]
    · simp [m, h]
  · intro h; simp [h]

/-- A copy with everything taken out is stored as nothing at all. It is merged as one whose parts are all empty. -/
def partsOf {P A : Type} (empty : A) : Option (P → A) → P → A
  | some v => v
  | none => fun _ => empty

/-- So taking out the last thing here doesn't take what the other device added since. -/
theorem emptied_copy_keeps_theirs {P A : Type} [DecidableEq A] (empty : A) (base theirs : P → A) (n : Bool) (p : P)
    (added : base p = empty) : merged base (partsOf empty none) theirs n p = theirs p := by
  simp [merged, three, partsOf, added]

/-- Two devices that each made the first copy, neither having seen the other's: both are merged as made from nothing
    (`base` empty), so what only one of them has stays. -/
theorem first_copies_both_stay {P A : Type} [DecidableEq A] (empty : A) (mine theirs : P → A) (n : Bool) (p : P)
    (only_mine : theirs p = empty) : merged (partsOf empty none) mine theirs n p = mine p :=
  (both_edits_stay (partsOf empty none) mine theirs n p).1 only_mine

/-- What both changed is the newer copy's, as it was when the newer copy replaced the other whole. -/
theorem both_changed_newer_wins {P A : Type} [DecidableEq A] (base mine theirs : P → A) (n : Bool) (p : P)
    (m : mine p ≠ base p) (t : theirs p ≠ base p) : merged base mine theirs n p = if n then theirs p else mine p := by
  simp [merged, three, m, t]

/-! ## Packed values

    An app that can packs a big value before it sends it, and the service stores what it was sent. An app that says it
    can unpack gets it so; any other gets the value itself. -/

variable {V : Type}

/-- A value as it is stored -/
inductive Stored (V : Type)
  | plain (v : V)
  | packed (v : V)

/-- What an app reads: the value, or nothing it understands -/
def Stored.read (canUnpack : Bool) : Stored V → Option V
  | .plain v => some v
  | .packed v => if canUnpack then some v else none

/-- The service's answer. `opens`: the service could unpack it. It can what an app packed: only a value up to the size
    limit goes up (cloudSync.run), and the same limit bounds the unpacking (SYNC_PACK_MAX). A damaged row is left out. -/
def answer (canUnpack opens : Bool) : Stored V → Option (Stored V)
  | .plain v => some (.plain v)
  | .packed v => if canUnpack then some (.packed v) else if opens then some (.plain v) else none

/-- Every app reads a value the service can unpack, whether it knows packed values or not. -/
theorem everyone_reads_it (c : Bool) (s : Stored V) : (answer c true s).bind (Stored.read c) =
    some (match s with | .plain v => v | .packed v => v) := by
  cases s <;> cases c <;> rfl

/-- An app never gets something it can't read: at worst the row is left out. -/
theorem never_unreadable (c o : Bool) (s : Stored V) : ∀ a, answer c o s = some a → (a.read c).isSome = true := by
  intro a h
  cases s <;> cases c <;> cases o <;> simp [answer] at h <;> subst h <;> rfl

/-! ## The session in the body

    A browser asks the service for permission (a second request) before one with an Authorization header. With the
    session in a plain text body it doesn't. Only a service that said it reads one (`api` 3) gets it so. -/

inductive Reply
  | ok | noSession | refused
  deriving DecidableEq

/-- A service that doesn't read the body for a session answers noSession before storing anything. -/
def service (readsBody inBody valid : Bool) : Reply :=
  if inBody && !readsBody then .noSession else if valid then .ok else .noSession

/-- One request, and once more with the header when a session in the body wasn't taken. The count says how many. -/
def send (believed readsBody valid : Bool) : Reply × Nat :=
  if believed then
    match service readsBody true valid with
    | .noSession => (service readsBody false valid, 2)
    | r => (r, 1)
  else (service readsBody false valid, 1)

/-- A service put back to an older version still gets every sync, at the cost of one more request. -/
theorem older_service_still_answers (believed readsBody valid : Bool) :
    (send believed readsBody valid).1 = service readsBody false valid ∧ (send believed readsBody valid).2 ≤ 2 := by
  cases believed <;> cases readsBody <;> cases valid <;> decide

/-! ## What is shared with the account

    The sync answer says whether the account has anything shared, with its keys; `/share` pulls say it too. -/

/-- `nothing`: the last answer said nothing is shared. `turn` moves on with everything asked of /share. -/
structure Share where
  nothing : Bool
  turn : Nat

/-- Whether something may be shared with this account (`others`): what the last sync answer said, and yes while nothing
    was said. -/
def mayBeShared (told : Option Bool) : Bool := told.getD true

/-- `some false` is said only with no shared key left here (veraShare.heard). -/
def saysNothing (said : Bool) (hasKey : Bool) : Option Bool := if said then some true else if hasKey then none else some false

/-- A device with a shared key never falls back to asking once a day, whatever the last answer said or left out: a key
    taken off goes at the pace of an account with others. -/
theorem key_never_alone (said : Bool) (ago : Option Nat) :
    others ago (mayBeShared (saysNothing said true)) ≠ .alone ∧ others ago (mayBeShared none) ≠ .alone := by
  cases said <;> exact ⟨shared_not_alone ago, shared_not_alone ago⟩

/-- Something is asked of /share. A change (not a look) forgets what was said. -/
def Share.ask (s : Share) (change : Bool) : Share := ⟨s.nothing && !change, s.turn + 1⟩

/-- A sync answer, asked for at `turn`. One from before something was asked of /share since says nothing. -/
def Share.heard (s : Share) (turn : Nat) (nothing : Bool) : Share := if turn = s.turn then ⟨nothing, s.turn⟩ else s

/-- After a setup is shared or taken here, no sync answer already on its way stops Vera from asking about it. -/
theorem change_asks_again (s : Share) (turn : Nat) (nothing : Bool) (h : turn ≤ s.turn) :
    ((s.ask true).heard turn nothing).nothing = false := by
  have : turn ≠ s.turn + 1 := by omega
  simp [Share.ask, Share.heard, this]

/-- A request for the shared keys: sent, read by the service, and its answer saved here. -/
structure Asked where
  sent : Nat
  read : Nat
  saved : Nat
  sent_read : sent ≤ read
  read_saved : read ≤ saved

/-- A sync asks for the keys only with no pull on its way, and its keys are saved only if no pull was sent since. So of a
    sync and a pull the one saved last is the one read last: keys taken off never come back from an older answer. -/
theorem saved_in_order (sync pull : Asked) (none_on_its_way : pull.saved ≤ sync.sent ∨ sync.sent ≤ pull.sent)
    (none_since : ¬ (sync.sent ≤ pull.sent ∧ pull.sent ≤ sync.saved)) :
    (pull.saved ≤ sync.saved ∧ pull.read ≤ sync.read) ∨ (sync.saved ≤ pull.saved ∧ sync.read ≤ pull.read) := by
  have := sync.sent_read; have := sync.read_saved; have := pull.sent_read; have := pull.read_saved
  omega

end SyncPace
