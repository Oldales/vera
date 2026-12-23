/-
Delete my data: `vera/sync/worker/erase.js` (server) and `veraDeleteData` in `dxbi.plugin.js` (device).

Server: one transaction. Everything stored under the account goes, except what is kept on purpose:
- a stopped share link whose addons are still in the member's Stremio account (their Vera takes them off, then it goes),
- one-way key fingerprints (they expire),
- the code-guess and log counters (deleting them would reset the limits), and
- the two-minute lock of a device that is changing the account's addons right now.
Nobody else's rows change, except that sharing with the account stops.

Device: Cloud sync goes off and requests are held before the delete goes out, so nothing of this device lands after it.
Only a server that said it deleted makes the device change anything else: then the addons of shared setups come off the
Stremio account and the keys they brought leave the device. A refusal leaves everything as it was. An answer that never
came leaves Cloud sync off and starts the next sync over.
-/
namespace Vera.DeleteData

-- ---------------------------------------------------------------------------
-- 1. Server
-- ---------------------------------------------------------------------------

inductive Kind where
  | synced | activity | log | diary | offer | code | fingerprint | counter | lock
  deriving DecidableEq, Repr

structure Row where
  account : Nat
  kind : Kind
  deriving DecidableEq, Repr

structure Link where
  owner : Nat
  member : Nat
  stopped : Bool
  addons : Bool          -- the member's Stremio account still has addons this share added
  memberNamed : Bool     -- the row holds the member's name and e-mail
  deriving DecidableEq, Repr

/-- What only a live share has: the pending copy and the key grant. -/
structure Grant where
  owner : Nat
  member : Nat
  deriving DecidableEq, Repr

structure Server where
  rows : List Row
  links : List Link
  grants : List Grant
  deriving DecidableEq, Repr

def keptKind : Kind → Bool
  | .fingerprint | .counter | .lock => true
  | _ => false

def Link.has (l : Link) (a : Nat) : Bool := l.owner == a || l.member == a

def endLink (a : Nat) (l : Link) : Link :=
  if l.has a then { l with stopped := true, memberNamed := l.memberNamed && l.member != a } else l

def erase (a : Nat) (s : Server) : Server :=
  { rows := s.rows.filter fun r => r.account != a || keptKind r.kind
    links := (s.links.filter fun l => !l.has a || l.addons).map (endLink a)
    grants := s.grants.filter fun g => g.owner != a && g.member != a }

/-- Nothing of the account is left but what is kept on purpose. -/
theorem erase_leaves_only_kept (a : Nat) (s : Server) :
    ∀ r ∈ (erase a s).rows, r.account = a → keptKind r.kind = true := by
  intro r hr ha
  simp [erase] at hr
  rcases hr.2 with h | h
  · exact absurd ha h
  · exact h

/-- Another account's rows all stay. -/
theorem erase_keeps_others (a : Nat) (s : Server) (r : Row) (h : r ∈ s.rows) (hne : r.account ≠ a) :
    r ∈ (erase a s).rows := by
  simp [erase, h, hne]

/-- Two other accounts sharing with each other notice nothing. -/
theorem erase_keeps_other_links (a : Nat) (s : Server) (l : Link) (h : l ∈ s.links) (hno : l.has a = false) :
    l ∈ (erase a s).links := by
  simp only [erase, List.mem_map, List.mem_filter]
  exact ⟨l, ⟨h, by simp [hno]⟩, by simp [endLink, hno]⟩

/-- A link of the account that is left is stopped, still has addons to take off, and doesn't name the account. -/
theorem erase_links_are_cleanup_only (a : Nat) (s : Server) :
    ∀ l ∈ (erase a s).links, l.has a = true →
      l.stopped = true ∧ l.addons = true ∧ (l.member = a → l.memberNamed = false) := by
  intro l hl ha
  simp only [erase, List.mem_map, List.mem_filter] at hl
  rcases hl with ⟨o, ⟨_, hk⟩, rfl⟩
  by_cases ho : o.has a = true
  · simp [ho] at hk
    simp only [endLink, ho, hk, ite_true, true_and]
    intro hm; simp [hm]
  · simp [endLink, ho] at ha

/-- No key or pending copy can be read through the account any more, either way. -/
theorem erase_ends_grants (a : Nat) (s : Server) :
    ∀ g ∈ (erase a s).grants, g.owner ≠ a ∧ g.member ≠ a := by
  intro g hg
  simpa [erase] using (List.mem_filter.mp hg).2

theorem endLink_twice (a : Nat) (l : Link) : endLink a (endLink a l) = endLink a l := by
  by_cases h : l.has a = true
  · have h2 : ({ l with stopped := true, memberNamed := l.memberNamed && l.member != a } : Link).has a = true := h
    simp [endLink, h, h2]
  · simp [endLink, h]

theorem endLink_has (a : Nat) (l : Link) : (endLink a l).has a = l.has a := by
  unfold endLink; split <;> rfl

theorem endLink_addons (a : Nat) (l : Link) : (endLink a l).addons = l.addons := by
  unfold endLink; split <;> rfl

/-- Trying again after an answer that got lost is safe. -/
theorem erase_twice (a : Nat) (s : Server) : erase a (erase a s) = erase a s := by
  simp only [erase, List.filter_filter, Bool.and_self, List.filter_map, List.map_map, Server.mk.injEq, true_and, and_true]
  have hf : ((fun l => !Link.has l a || l.addons) ∘ endLink a) = fun l => !Link.has l a || l.addons := by
    funext l; simp [Function.comp, endLink_has, endLink_addons]
  have hm : endLink a ∘ endLink a = endLink a := by
    funext l; simp [Function.comp, endLink_twice]
  rw [hf, hm]
  simp

/-- The device took the addons of `a`'s ended setups off, and asks again: no link of `a` as a member is left. -/
theorem erase_after_cleanup (a : Nat) (s : Server) (h : ∀ l ∈ s.links, l.member = a → l.addons = false) :
    ∀ l ∈ (erase a s).links, l.member ≠ a := by
  intro l hl hm
  have hs := (erase_links_are_cleanup_only a s l hl (by simp [Link.has, hm])).2.1
  simp only [erase, List.mem_map, List.mem_filter] at hl
  rcases hl with ⟨o, ⟨ho, _⟩, rfl⟩
  have hom : (endLink a o).member = o.member := by unfold endLink; split <;> rfl
  rw [endLink_addons] at hs
  rw [hom] at hm
  simp [h o ho hm] at hs

/-- Who asks: Stremio's `_id`, and the account it stands for (`parent_id`, or itself). -/
structure Asker where
  self : Nat
  account : Nat
  deriving DecidableEq, Repr

/-- A Stremio profile of an account shares its data, but isn't the one to delete it for everybody. -/
def mayErase (w : Asker) : Bool := w.self == w.account

/-- `/delete`: what is stored afterwards, and whether the answer is "deleted". -/
def eraseFor (w : Asker) (s : Server) : Server × Bool :=
  if mayErase w then (erase w.account s, true) else (s, false)

/-- A Stremio profile is refused, and nothing at all changes. -/
theorem profile_changes_nothing (w : Asker) (s : Server) (h : w.self ≠ w.account) :
    eraseFor w s = (s, false) := by
  simp [eraseFor, mayErase, h]

/-- The account itself isn't kept from it. -/
theorem main_profile_erases (a : Nat) (s : Server) : eraseFor ⟨a, a⟩ s = (erase a s, true) := by
  simp [eraseFor, mayErase]

/-- "Deleted" is only said to the account itself. -/
theorem deleted_only_for_the_main_profile (w : Asker) (s : Server) (h : (eraseFor w s).2 = true) :
    w.self = w.account := by
  by_cases e : w.self = w.account
  · exact e
  · simp [profile_changes_nothing w s e] at h

-- ---------------------------------------------------------------------------
-- 2. Device
-- ---------------------------------------------------------------------------

inductive Answer where
  | deleted      -- the server said so
  | refused      -- it said no: nothing was deleted
  | unknown      -- no answer, or a server error: it may have been
  deriving DecidableEq, Repr

structure Device where
  syncOn : Bool
  held : Bool            -- while the delete runs no other request leaves the device
  cursor : Nat           -- `vera.syncSince`: 0 means the next sync starts over
  inFlight : Nat         -- requests of this device still on their way
  sharedAddons : Bool    -- addons of a setup someone shared are in the Stremio account
  sharedKeys : Bool      -- API keys that setup brought are on this device
  deriving DecidableEq, Repr

/-- Off and held, and what is on its way has landed: only now does the delete go out. -/
def quiet (d : Device) : Device := { d with syncOn := false, held := true, inFlight := 0 }

/-- Someone turns Cloud sync on in Settings while the delete runs. -/
def turnedOn (d : Device) : Device := { d with syncOn := true }

/-- `d` is the device when the answer is in, `before` as it was. -/
def finish (before d : Device) (ans : Answer) : Device :=
  match ans with
  | .refused => { d with syncOn := before.syncOn || d.syncOn, held := false }
  | .deleted => { d with syncOn := false, held := false, cursor := 0, sharedAddons := false, sharedKeys := false }
  | .unknown => { d with syncOn := false, held := false, cursor := 0 }

def canUpload (d : Device) : Bool := (d.syncOn && !d.held) || d.inFlight != 0

theorem nothing_lands_after_the_delete (d : Device) :
    canUpload (quiet d) = false ∧ canUpload (turnedOn (quiet d)) = false := by
  simp [canUpload, quiet, turnedOn]

/-- Deleted, or maybe deleted: nothing goes back up by itself, also when sync was turned on meanwhile, and turning it
on later starts over. -/
theorem stays_off_unless_refused (d : Device) (ans : Answer) (h : ans ≠ .refused) :
    canUpload (finish d (quiet d) ans) = false ∧ canUpload (finish d (turnedOn (quiet d)) ans) = false ∧
      (finish d (quiet d) ans).cursor = 0 := by
  cases ans <;> simp_all [finish, quiet, turnedOn, canUpload]

/-- `finish` when `now` is the account signed in by then. Only another account gets its sync back. -/
def finishAs (started now : Nat) (before d : Device) (ans : Answer) : Device :=
  if now = started then finish before d ans
  else { d with syncOn := before.syncOn || d.syncOn, held := false, cursor := 0 }

/-- A Stremio profile of the same account, or a new sign-in to it, is the same account: sync stays off. -/
theorem same_account_stays_off (a : Nat) (d : Device) (ans : Answer) (h : ans ≠ .refused) :
    canUpload (finishAs a a d (quiet d) ans) = false := by
  simp [finishAs, (stays_off_unless_refused d ans h).1]

/-- Refused: Cloud sync, its cursor, the shared addons and their keys are as they were. -/
theorem refused_changes_nothing (d : Device) (h : d.held = false) :
    finish d (quiet d) .refused = { d with inFlight := 0 } := by
  cases d; simp_all [finish, quiet]

/-- The addons and keys of a shared setup only go once the server said it deleted. -/
theorem shared_setup_kept_unless_deleted (d : Device) (ans : Answer) (h : ans ≠ .deleted) :
    (finish d (quiet d) ans).sharedAddons = d.sharedAddons ∧ (finish d (quiet d) ans).sharedKeys = d.sharedKeys := by
  cases ans <;> simp_all [finish, quiet]

/-- Never turns on sync that was off. -/
theorem never_turns_sync_on (d : Device) (ans : Answer) (h : d.syncOn = false) :
    (finish d (quiet d) ans).syncOn = false := by
  cases ans <;> simp [finish, quiet, h]

-- ---------------------------------------------------------------------------
-- 3. Which server is asked
-- ---------------------------------------------------------------------------

/-- The first one there is: the active one, the last one synced with, the one in use before sync was switched "off",
the one typed in, the built-in one. -/
def target (active last beforeOff stored builtIn : Option Nat) : Option Nat :=
  active <|> last <|> beforeOff <|> stored <|> builtIn

/-- Typing "off" doesn't send the delete to the built-in server when another one has the data. -/
theorem off_still_asks_the_server_used (used builtIn : Nat) :
    target none none (some used) none (some builtIn) = some used := rfl

/-- The accounts a delete is asked for: `started` is the one that confirmed, `signedIn` the account signed in at each
request (the delete, then the second one after the clean-up). Every request carries the key it started with, and isn't
sent once another account is signed in. -/
def asked (started : Nat) (signedIn : List Nat) : List Nat :=
  (signedIn.filter (· == started)).map fun _ => started

/-- Whoever signs in while it runs, no other account is ever asked to be deleted. -/
theorem only_the_confirmed_account (started : Nat) (signedIn : List Nat) :
    ∀ a ∈ asked started signedIn, a = started := by
  intro a h
  simp only [asked, List.mem_map] at h
  obtain ⟨_, _, h⟩ := h
  exact h.symm

end Vera.DeleteData
