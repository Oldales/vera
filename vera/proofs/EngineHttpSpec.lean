/- One request of the iPhone's shared engine, followed over its redirects (tv/engine-ios/src/nativeMain/kotlin/vera/VeraHttp.kt,
   `Walk`), and which answers may be kept on the phone. URLSession is told to follow none, so this is all that decides:

   1. headers (they can hold an API key) go to the exact site they were given for, and to no other
   2. nothing goes on to an address without https once one with it was asked
   3. no more requests than the redirects allowed, plus the first
   4. an answer that could hold a key, that such an address led to, or that the site says not to keep, isn't written down -/
namespace EngineHttp

/-- `site` is the host and port. Two addresses are the same place when both parts are. -/
structure Address where
  secure : Bool
  site : Nat
deriving DecidableEq, Repr

structure Request where
  to : Address
  headers : Bool
deriving DecidableEq, Repr

/-- `redirects` is where each stop leads, in turn; the walk ends at the first one that answers itself (the list's end),
    that may not be followed, or that's one too many. Every request made, in order. -/
def walk (origin at_ : Address) : Nat → List Address → List Request
  | _, [] => [⟨at_, at_ = origin⟩]
  | 0, _ => [⟨at_, at_ = origin⟩]
  | left + 1, next :: rest =>
    ⟨at_, at_ = origin⟩ :: if at_.secure && !next.secure then [] else walk origin next left rest

def requests (origin : Address) (most : Nat) (redirects : List Address) : List Request := walk origin origin most redirects

theorem walk_headers (origin at_ : Address) (left : Nat) (redirects : List Address) :
    ∀ r ∈ walk origin at_ left redirects, r.headers = true → r.to = origin := by
  induction redirects generalizing at_ left with
  | nil => cases left <;> simp [walk]
  | cons next rest ih =>
    cases left with
    | zero => simp [walk]
    | succ left =>
      intro r hr hh
      simp only [walk, List.mem_cons] at hr
      rcases hr with h | h
      · subst h; simpa using hh
      · split at h
        · simp at h
        · exact ih next left r h hh

/-- 1. What carries the headers goes to the site they're for. -/
theorem headers_stay (origin : Address) (most : Nat) (redirects : List Address) :
    ∀ r ∈ requests origin most redirects, r.headers = true → r.to = origin :=
  walk_headers origin origin most redirects

theorem walk_secure (origin at_ : Address) (left : Nat) (redirects : List Address) (h : at_.secure = true) :
    ∀ r ∈ walk origin at_ left redirects, r.to.secure = true := by
  induction redirects generalizing at_ left with
  | nil => cases left <;> simp [walk, h]
  | cons next rest ih =>
    cases left with
    | zero => simp [walk, h]
    | succ left =>
      intro r hr
      simp only [walk, List.mem_cons] at hr
      rcases hr with hr | hr
      · subst hr; exact h
      · split at hr
        · simp at hr
        · rename_i hn
          exact ih next left (by simpa [h] using hn) r hr

/-- 2. A secure address never leads to a request that isn't. -/
theorem never_downgraded (origin : Address) (most : Nat) (redirects : List Address) (h : origin.secure = true) :
    ∀ r ∈ requests origin most redirects, r.to.secure = true :=
  walk_secure origin origin most redirects h

theorem walk_length (origin at_ : Address) (left : Nat) (redirects : List Address) :
    (walk origin at_ left redirects).length ≤ left + 1 := by
  induction redirects generalizing at_ left with
  | nil => cases left <;> simp [walk]
  | cons next rest ih =>
    cases left with
    | zero => simp [walk]
    | succ left =>
      simp only [walk, List.length_cons]
      split
      · simp
      · have := ih next left; omega

/-- 3. A site that leads on for ever is left. -/
theorem ends (origin : Address) (most : Nat) (redirects : List Address) :
    (requests origin most redirects).length ≤ most + 1 :=
  walk_length origin origin most redirects

/-! ## What may be kept -/

structure Answer where
  ok : Bool
  /-- An addon's address with its settings in it (`isPrivateAddonUrl`) -/
  addonSettings : Bool
  /-- `api_key` and the like in the address (`hasSecretQueryParam`) -/
  secretQuery : Bool
  authorization : Bool
  /-- The site said `no-store` or `private` -/
  forbidden : Bool

def mayRead (a : Answer) : Bool := !a.addonSettings && !a.secretQuery && !a.authorization
def mayWrite (a : Answer) : Bool := a.ok && mayRead a && !a.forbidden

/-- 4. What's written down has no key in its address and none was sent for it. -/
theorem no_key_is_kept (a : Answer) (h : mayWrite a = true) :
    a.addonSettings = false ∧ a.secretQuery = false ∧ a.authorization = false ∧ a.forbidden = false := by
  simp [mayWrite, mayRead] at h; simp [h]

/-- And one with a key isn't answered from what's kept either: another account's settings can't be met there. -/
theorem no_key_is_read (a : Answer) (h : a.addonSettings = true ∨ a.secretQuery = true ∨ a.authorization = true) :
    mayRead a = false := by
  rcases h with h | h | h <;> simp [mayRead, h]

/-- Over redirects: `hops` is every address asked, the first one first. An answer is read or written only when all of them
    may be, so what an addon's private address led to isn't kept under the plain address it came from. -/
def chainMayRead (hops : List Answer) : Bool := hops.all mayRead
def chainMayWrite (hops : List Answer) (last : Answer) : Bool := chainMayRead hops && mayWrite last

theorem a_private_start_is_never_kept (hops : List Answer) (last a : Answer) (ha : a ∈ hops) (h : mayRead a = false) :
    chainMayRead hops = false ∧ chainMayWrite hops last = false := by
  have : chainMayRead hops = false := by
    simp only [chainMayRead, List.all_eq_false]
    exact ⟨a, ha, by simp [h]⟩
  simp [chainMayWrite, this]

/-- A copy is new for `fresh` ms after `at_`, and none is younger than now: a clock set back makes it old, not new for ever. -/
def isFresh (now at_ fresh : Int) : Bool := decide (0 ≤ now - at_) && decide (now - at_ < fresh)

theorem clock_set_back (now at_ fresh : Int) (h : now < at_) : isFresh now at_ fresh = false := by
  simp [isFresh]; omega

example : requests ⟨true, 1⟩ 5 [⟨true, 2⟩, ⟨true, 1⟩] = [⟨⟨true, 1⟩, true⟩, ⟨⟨true, 2⟩, false⟩, ⟨⟨true, 1⟩, true⟩] := by decide
example : requests ⟨true, 1⟩ 5 [⟨false, 1⟩] = [⟨⟨true, 1⟩, true⟩] := by decide

end EngineHttp
