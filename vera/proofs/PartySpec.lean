/-
  Vera Watch Party Specification (Lean 4)

  How the watch party (dxbi.plugin.js, `watchParty`; dx.bi TV/phone glue in dxbi-tv.js) is meant to work, proved
  before the code changes it (REV 145). Each section is one of `partyRules`' pure functions in dxbi.plugin.js;
  `main` writes vera/test/fixtures/party-spec.json and vera/test/party-spec.test.mjs replays every case
  against the JavaScript:

    lean --run vera/proofs/PartySpec.lean > vera/test/fixtures/party-spec.json

  1. The shared timeline. Every play, pause, seek or new title is a revision {rev, by, at, t, playing}.
     A peer keeps the newest. `newer` is a strict total order on (rev ↑, author ↓, anchor ↑), so peers that got
     the same revisions in any order keep the same one (`converge`). Before REV 145, a re-anchor with the same position and
     play state but a later anchor didn't count as newer. Two peers could then keep different timelines from the same
     two messages, depending on arrival order (`doc_old_order_matters`).
  2. Who may steer. The owner always can; with "everyone can control" anyone can; mods can. With the owner away and no
     mod online, the stand-in host can, so somebody online always can (`someone_controls`). Nobody removes the owner
     or themselves, and a mod never removes a mod. A viewer whose buffering pauses everyone gets three waits per
     five minutes (`waits_bounded`).
  3. The stand-in host is the same on every device that sees the same people (`host_agrees`). That is the creator,
     else the earliest mod, else the earliest member (joinedAt, then id).
  4. Following the host never takes a viewer out of a stream that is playing (`party_never_closes_player`,
     `trace_keeps_player`). Only a replacement for the host's title does. A guest already playing the host's title
     doesn't reopen it (`no_reopen_same`). A follow that finds nothing, times out, fails or is overtaken returns to
     the player still open underneath (`missPlan`). Before REV 145 it closed that player and left the viewer on the
     title page (`doc_old_kicks_out`).
  5. A pause for someone loading always ends. Within 25 s the host carries on without them (`wait_ends`).
  6. The drift nudge stays within 0.9×–1.1× and is always undone (`nudge_bounds`, `nudge_resettable`). Before REV 145,
     1.1× and 0.9× were never reset (`doc_old_reset_misses_edge`).
  7. A party is the viewer's who joined it. Whatever order viewers are chosen, parties asked for and left, the one in
     the party is the one using the device (`party_is_current`), and the code offered for "Rejoin last party" is one
     that viewer asked for (`rejoin_is_own`). Choosing the same viewer again changes nothing (`same_viewer_keeps`).
     Before, the next viewer stayed in the last one's party and was offered its code (`doc_old_carries_over`,
     `doc_old_offers_code`), and so did one who came while a party was being joined (`doc_old_late_join`).

  No sorry, no axioms beyond Lean's core.
-/

namespace VeraParty

/-! ## 1. The shared timeline -/

/-- A timeline revision: `author` is the peer id (the JS compares id strings; ids here are numbers in the same order),
    `anchor` the host-clock time it was stated at (ms), `t` the position then (ms). -/
structure Tl where
  rev : Nat
  author : Nat
  anchor : Nat
  t : Nat
  playing : Bool
  deriving DecidableEq, Repr

/-- REV 145: (rev ↑, author ↓, anchor ↑). The highest revision wins, a tie goes to the lower id, and the same revision
    re-anchored later by its author wins. -/
def newer (a b : Tl) : Bool :=
  decide (b.rev < a.rev ∨ (a.rev = b.rev ∧ (a.author < b.author ∨ (a.author = b.author ∧ b.anchor < a.anchor))))

/-- Before REV 145: a later anchor counted only if the position or play state changed too. -/
def newerOld (a b : Tl) : Bool :=
  decide (b.rev < a.rev ∨ (a.rev = b.rev ∧ (a.author < b.author ∨
    (a.author = b.author ∧ b.anchor < a.anchor ∧ (a.t ≠ b.t ∨ a.playing ≠ b.playing)))))

def acceptWith (rule : Tl → Tl → Bool) (cur : Option Tl) (s : Tl) : Option Tl :=
  match cur with
  | none => some s
  | some c => if rule s c then some s else some c

def accept := acceptWith newer

/-- Two revisions are told apart by (rev, author, anchor). One author never states two timelines at the same anchor. -/
def sameKey (a b : Tl) : Prop := a.rev = b.rev ∧ a.author = b.author ∧ a.anchor = b.anchor

theorem newer_irrefl (a : Tl) : newer a a = false := by
  simp [newer]

theorem newer_asymm (a b : Tl) (h : newer a b = true) : newer b a = false := by
  simp [newer] at *; omega

theorem newer_trans (a b c : Tl) (hab : newer a b = true) (hbc : newer b c = true) : newer a c = true := by
  simp [newer] at *; omega

theorem newer_total (a b : Tl) (h : ¬ sameKey a b) : newer a b = true ∨ newer b a = true := by
  simp [sameKey] at h; simp [newer]; omega

theorem newer_sameKey (a b x : Tl) (h : sameKey a b) : newer x a = newer x b ∧ newer a x = newer b x := by
  obtain ⟨r1, r2, r3⟩ := h; simp [newer, r1, r2, r3]

/-- What a peer keeps after a list of revisions -/
def received (l : List Tl) : Option Tl := l.foldl accept none

theorem accept_cases (c : Option Tl) (s : Tl) :
    ∃ m, accept c s = some m ∧ (m = s ∨ c = some m) ∧ newer s m = false ∧ (∀ x, c = some x → newer x m = false) := by
  cases c with
  | none => exact ⟨s, rfl, Or.inl rfl, newer_irrefl s, by intro x hx; cases hx⟩
  | some cc =>
    by_cases hn : newer s cc = true
    · refine ⟨s, by simp [accept, acceptWith, hn], Or.inl rfl, newer_irrefl s, ?_⟩
      intro x hx; cases hx; exact newer_asymm _ _ hn
    · refine ⟨cc, by simp [accept, acceptWith, hn], Or.inr rfl, by simpa using hn, ?_⟩
      intro x hx; cases hx; exact newer_irrefl _

/-- Not newer than b, and b not newer than m: not newer than m -/
theorem not_newer_chain (x b m : Tl) (h1 : newer x b = false) (h2 : newer b m = false) : newer x m = false := by
  simp [newer] at *; omega

/-- The kept revision is one of those received, and nothing received is newer than it -/
theorem fold_max (l : List Tl) : ∀ (c : Option Tl) (m : Tl), l.foldl accept c = some m →
    (c = some m ∨ m ∈ l) ∧ (∀ x ∈ l, newer x m = false) ∧ (∀ x, c = some x → newer x m = false) := by
  induction l with
  | nil => intro c m h; simp at h; subst h; simp [newer_irrefl]
  | cons s rest ih =>
    intro c m h
    simp only [List.foldl] at h
    obtain ⟨c', hc', hk1, hk2, hk3⟩ := accept_cases c s
    rw [hc'] at h
    obtain ⟨hmem, hmax, hcm⟩ := ih (some c') m h
    have hcmax := hcm c' rfl
    refine ⟨?_, ?_, ?_⟩
    · rcases hmem with h1 | h1
      · cases h1; rcases hk1 with h2 | h2
        · subst h2; right; simp
        · left; exact h2
      · right; simp [h1]
    · intro x hx
      simp at hx
      rcases hx with hx | hx
      · subst hx; exact not_newer_chain _ _ _ hk2 hcmax
      · exact hmax x hx
    · intro x hx
      exact not_newer_chain _ _ _ (hk3 x hx) hcmax

/-- Peers that received the same revisions, in any order and with any repeats, keep the same one -/
theorem converge (l1 l2 : List Tl) (same : ∀ x, x ∈ l1 ↔ x ∈ l2)
    (keyed : ∀ a ∈ l1, ∀ b ∈ l1, sameKey a b → a = b) (m1 m2 : Tl)
    (h1 : received l1 = some m1) (h2 : received l2 = some m2) : m1 = m2 := by
  obtain ⟨mem1, max1, _⟩ := fold_max l1 none m1 h1
  obtain ⟨mem2, max2, _⟩ := fold_max l2 none m2 h2
  have m1in : m1 ∈ l1 := by
    rcases mem1 with h | h
    · cases h
    · exact h
  have m2in : m2 ∈ l1 := by
    rcases mem2 with h | h
    · cases h
    · exact (same m2).2 h
  have a := max1 m2 m2in
  have b := max2 m1 ((same m1).1 m1in)
  by_cases hk : sameKey m1 m2
  · exact keyed m1 m1in m2 m2in hk
  · rcases newer_total m1 m2 hk with h | h
    · rw [h] at b; cases b
    · rw [h] at a; cases a

theorem accept_rev_mono (m s : Tl) : ∃ k, accept (some m) s = some k ∧ m.rev ≤ k.rev := by
  by_cases hn : newer s m = true
  · refine ⟨s, by simp [accept, acceptWith, hn], ?_⟩
    simp [newer] at hn; omega
  · exact ⟨m, by simp [accept, acceptWith, hn], Nat.le_refl _⟩

/-- Before REV 145: the same two revisions, received in the other order, left two peers on different timelines
    (the host re-anchored at the same position, a stall, 5 s later) -/
def oldA : Tl := { rev := 3, author := 1, anchor := 1000, t := 60000, playing := true }
def oldB : Tl := { rev := 3, author := 1, anchor := 6000, t := 60000, playing := true }

theorem doc_old_order_matters :
    [oldA, oldB].foldl (acceptWith newerOld) none ≠ [oldB, oldA].foldl (acceptWith newerOld) none := by decide

theorem doc_new_order_free :
    [oldA, oldB].foldl accept none = [oldB, oldA].foldl accept none := by decide

/-! ## 2. Who may steer -/

/-- `partyRules.mayControl`: owner 0 is "no owner known yet" (ids are never 0) -/
def mayControl (id owner : Nat) (ownerHere isOpen : Bool) (mods online : List Nat) (host : Nat) : Bool :=
  id == owner || isOpen || mods.contains id ||
    (!ownerHere && !(online.any fun o => mods.contains o) && id == host)

def mayRemove (by_ target owner : Nat) (mods : List Nat) : Bool :=
  target != owner && by_ != target && (by_ == owner || (mods.contains by_ && !mods.contains target))

def recentWaits (times : List Nat) (now : Nat) : List Nat := times.filter fun t => now - t < 300000

def mayWait (times : List Nat) (now : Nat) : Bool := decide ((recentWaits times now).length < 3)

theorem owner_controls (owner : Nat) (oh o : Bool) (mods online : List Nat) (host : Nat) :
    mayControl owner owner oh o mods online host = true := by simp [mayControl]

theorem owner_here_closed (id owner host : Nat) (mods online : List Nat) (h : id ≠ owner) (hm : id ∉ mods) :
    mayControl id owner true false mods online host = false := by
  simp [mayControl, h, hm]

/-- Somebody online can always steer, whoever went away -/
theorem someone_controls (owner host : Nat) (isOpen : Bool) (mods online : List Nat)
    (hhost : host ∈ online) :
    ∃ m ∈ online, mayControl m owner (decide (owner ∈ online)) isOpen mods online host = true := by
  by_cases ho : owner ∈ online
  · exact ⟨owner, ho, by simp [mayControl]⟩
  · by_cases hm : ∃ x ∈ online, x ∈ mods
    · obtain ⟨x, hx, hxm⟩ := hm
      exact ⟨x, hx, by simp [mayControl, hxm]⟩
    · refine ⟨host, hhost, ?_⟩
      simp only [mayControl, ho, decide_false, Bool.not_false, beq_self_eq_true, Bool.and_true, Bool.true_and,
        Bool.or_eq_true]
      right
      simp only [Bool.not_eq_true', List.any_eq_false, List.contains_iff_mem]
      intro x hx; exact fun h => hm ⟨x, hx, h⟩

theorem owner_never_removed (by_ owner : Nat) (mods : List Nat) : mayRemove by_ owner owner mods = false := by
  simp [mayRemove]

theorem no_self_removal (x owner : Nat) (mods : List Nat) : mayRemove x x owner mods = false := by
  simp [mayRemove]

theorem mod_keeps_mods (by_ target owner : Nat) (mods : List Nat) (hb : by_ ≠ owner) (ht : target ∈ mods) :
    mayRemove by_ target owner mods = false := by
  simp [mayRemove, hb, ht]

theorem viewer_removes_nobody (by_ target owner : Nat) (mods : List Nat) (hb : by_ ≠ owner) (hm : by_ ∉ mods) :
    mayRemove by_ target owner mods = false := by
  simp [mayRemove, hb, hm]

/-- A wait granted now still leaves at most three in the five minutes, this one included -/
theorem waits_bounded (times : List Nat) (now : Nat) (h : mayWait times now = true) :
    (recentWaits (now :: times) now).length ≤ 3 := by
  simp only [mayWait, decide_eq_true_eq] at h
  simp only [recentWaits, List.filter_cons, Nat.sub_self] at *
  simp only [show (0 : Nat) < 300000 by decide, decide_true, ite_true, List.length_cons]
  omega

/-! ## 3. The stand-in host -/

structure Member where
  id : Nat
  joined : Nat
  creator : Bool
  isMod : Bool
  deriving DecidableEq, Repr

/-- Earlier joined first, then the lower id (the JS: `a.joinedAt - b.joinedAt || (a.id < b.id ? -1 : 1)`) -/
def before (a b : Member) : Bool := decide (a.joined < b.joined ∨ (a.joined = b.joined ∧ a.id < b.id))

def earliest : List Member → Option Member
  | [] => none
  | x :: rest => match earliest rest with
    | none => some x
    | some y => if before y x then some y else some x

/-- `partyRules.hostOf`: the creator, else the earliest mod (owned parties only: `isMod` false otherwise),
    else the earliest member -/
def hostOf (ms : List Member) : Option Nat :=
  match ms.find? (·.creator) with
  | some c => some c.id
  | none => match earliest (ms.filter (·.isMod)) with
    | some m => some m.id
    | none => (earliest ms).map (·.id)

theorem before_irrefl (a : Member) : before a a = false := by simp [before]

theorem before_total (a b : Member) (h : a.id ≠ b.id) : before a b = true ∨ before b a = true := by
  simp [before]; omega

theorem before_trans (a b c : Member) (h1 : before a b = true) (h2 : before b c = true) : before a c = true := by
  simp [before] at *; omega

theorem before_asymm (a b : Member) (h : before a b = true) : before b a = false := by
  simp [before] at *; omega

theorem not_before_chain (x b m : Member) (h1 : before x b = false) (h2 : before b m = false) : before x m = false := by
  simp [before] at *; omega

theorem earliest_none (l : List Member) (h : earliest l = none) : l = [] := by
  cases l with
  | nil => rfl
  | cons x rest =>
    simp only [earliest] at h
    cases hr : earliest rest with
    | none => rw [hr] at h; cases h
    | some y =>
      rw [hr] at h
      by_cases hb : before y x = true
      · simp [hb] at h
      · simp [hb] at h

theorem earliest_spec (l : List Member) (m : Member) (h : earliest l = some m) :
    m ∈ l ∧ ∀ x ∈ l, before x m = false := by
  induction l generalizing m with
  | nil => simp [earliest] at h
  | cons x rest ih =>
    simp only [earliest] at h
    cases hr : earliest rest with
    | none =>
      rw [hr] at h; simp at h; subst h
      have := earliest_none rest hr
      subst this; simp [before_irrefl]
    | some y =>
      rw [hr] at h
      obtain ⟨hy, hymin⟩ := ih y hr
      by_cases hb : before y x = true
      · simp [hb] at h; subst h
        refine ⟨by simp [hy], ?_⟩
        intro z hz; simp at hz
        rcases hz with hz | hz
        · subst hz; exact before_asymm _ _ hb
        · exact hymin z hz
      · simp [hb] at h; subst h
        refine ⟨by simp, ?_⟩
        intro z hz; simp at hz
        rcases hz with hz | hz
        · subst hz; exact before_irrefl _
        · exact not_before_chain z y _ (hymin z hz) (by simpa using hb)

theorem earliest_isSome (l : List Member) (h : l ≠ []) : (earliest l).isSome := by
  cases l with
  | nil => exact absurd rfl h
  | cons x rest => simp only [earliest]; cases earliest rest <;> simp; split <;> simp

/-- Ids name members: one id, one member -/
def distinctIds (l : List Member) : Prop := ∀ a ∈ l, ∀ b ∈ l, a.id = b.id → a = b

theorem earliest_agrees (l1 l2 : List Member) (same : ∀ x, x ∈ l1 ↔ x ∈ l2) (d : distinctIds l1)
    (m1 m2 : Member) (h1 : earliest l1 = some m1) (h2 : earliest l2 = some m2) : m1 = m2 := by
  obtain ⟨i1, n1⟩ := earliest_spec l1 m1 h1
  obtain ⟨i2, n2⟩ := earliest_spec l2 m2 h2
  have i2' := (same m2).2 i2
  by_cases hid : m1.id = m2.id
  · exact d m1 i1 m2 i2' hid
  · rcases before_total m1 m2 hid with h | h
    · rw [n2 m1 ((same m1).1 i1)] at h; cases h
    · rw [n1 m2 i2'] at h; cases h

theorem find_creator_agrees (l1 l2 : List Member) (same : ∀ x, x ∈ l1 ↔ x ∈ l2)
    (one : ∀ a ∈ l1, ∀ b ∈ l1, a.creator = true → b.creator = true → a = b) :
    l1.find? (·.creator) = l2.find? (·.creator) := by
  cases h1 : l1.find? (·.creator) with
  | none =>
    cases h2 : l2.find? (·.creator) with
    | none => rfl
    | some c =>
      have hc := List.mem_of_find?_eq_some h2
      have hcr := List.find?_some h2
      rw [List.find?_eq_none] at h1
      exact absurd hcr (by simpa using h1 c ((same c).2 hc))
  | some c =>
    have hc := List.mem_of_find?_eq_some h1
    have hcr := List.find?_some h1
    cases h2 : l2.find? (·.creator) with
    | none =>
      rw [List.find?_eq_none] at h2
      exact absurd hcr (by simpa using h2 c ((same c).1 hc))
    | some c' =>
      have hc' := (same c').2 (List.mem_of_find?_eq_some h2)
      have hcr' := List.find?_some h2
      rw [one c hc c' hc' (by simpa using hcr) (by simpa using hcr')]

/-- Every device that sees the same people picks the same stand-in host -/
theorem host_agrees (l1 l2 : List Member) (same : ∀ x, x ∈ l1 ↔ x ∈ l2) (d : distinctIds l1)
    (one : ∀ a ∈ l1, ∀ b ∈ l1, a.creator = true → b.creator = true → a = b) : hostOf l1 = hostOf l2 := by
  unfold hostOf
  rw [find_creator_agrees l1 l2 same one]
  cases l2.find? (·.creator) with
  | some c => rfl
  | none =>
    have sameM : ∀ x, x ∈ l1.filter (·.isMod) ↔ x ∈ l2.filter (·.isMod) := by
      intro x; simp [same x]
    have dM : distinctIds (l1.filter (·.isMod)) := by
      intro a ha b hb; exact d a ((List.mem_filter.1 ha).1) b ((List.mem_filter.1 hb).1)
    cases e1 : earliest (l1.filter (·.isMod)) with
    | some m1 =>
      cases e2 : earliest (l2.filter (·.isMod)) with
      | some m2 => simp [earliest_agrees _ _ sameM dM m1 m2 e1 e2]
      | none =>
        obtain ⟨i1, _⟩ := earliest_spec _ m1 e1
        have : l2.filter (·.isMod) ≠ [] := List.ne_nil_of_mem ((sameM m1).1 i1)
        have := earliest_isSome _ this
        rw [e2] at this; cases this
    | none =>
      cases e2 : earliest (l2.filter (·.isMod)) with
      | some m2 =>
        obtain ⟨i2, _⟩ := earliest_spec _ m2 e2
        have : l1.filter (·.isMod) ≠ [] := List.ne_nil_of_mem ((sameM m2).2 i2)
        have := earliest_isSome _ this
        rw [e1] at this; cases this
      | none =>
        cases f1 : earliest l1 with
        | some m1 =>
          cases f2 : earliest l2 with
          | some m2 => simp [earliest_agrees _ _ same d m1 m2 f1 f2]
          | none =>
            obtain ⟨i1, _⟩ := earliest_spec _ m1 f1
            have := earliest_isSome l2 (List.ne_nil_of_mem ((same m1).1 i1))
            rw [f2] at this; cases this
        | none =>
          cases f2 : earliest l2 with
          | none => rfl
          | some m2 =>
            obtain ⟨i2, _⟩ := earliest_spec _ m2 f2
            have := earliest_isSome l1 (List.ne_nil_of_mem ((same m2).2 i2))
            rw [f1] at this; cases this

theorem host_present (l : List Member) (h : l ≠ []) : ∃ m ∈ l, hostOf l = some m.id := by
  unfold hostOf
  cases hc : l.find? (·.creator) with
  | some c => exact ⟨c, List.mem_of_find?_eq_some hc, rfl⟩
  | none =>
    cases hm : earliest (l.filter (·.isMod)) with
    | some m => exact ⟨m, (List.mem_filter.1 (earliest_spec _ m hm).1).1, rfl⟩
    | none =>
      have hs := earliest_isSome l h
      cases he : earliest l with
      | none => rw [he] at hs; cases hs
      | some m => exact ⟨m, (earliest_spec l m he).1, rfl⟩

/-! ## 4. Following the host -/

/-- What this device shows. `holding v target`: the player for `v` is still open while the title page for the
    host's `target` resolves a stream under it (dxbi-tv.js holdPartyRoute) -/
inductive Screen where
  | browsing
  | watching (v : Nat)
  | holding (v target : Nat)
  | detail (target : Nat)
  deriving DecidableEq, Repr

def Screen.playerOpen : Screen → Bool
  | .watching _ => true
  | .holding _ _ => true
  | _ => false

/-- The video playing here, the held one included -/
def Screen.here : Screen → Option Nat
  | .watching v => some v
  | .holding v _ => some v
  | _ => none

inductive Plan where
  | stay   -- nothing to do (host, follow off, or already playing it)
  | hold   -- resolve the host's title under the open player
  | detail -- open the host's title page (nothing playing here)
  deriving DecidableEq, Repr

/-- `partyRules.followPlan`: what a newer host title does here -/
def followPlan (iAmHost followOn : Bool) (here : Option Nat) (playerOpen : Bool) (target : Nat) : Plan :=
  if iAmHost || !followOn then .stay
  else if here == some target then .stay
  else if playerOpen then .hold
  else .detail

inductive Miss where
  | restore -- back to the player still open underneath
  | detail  -- stay on the title page (nothing was playing)
  deriving DecidableEq, Repr

/-- `partyRules.missPlan`: a follow that found nothing, timed out, failed or was overtaken -/
def missPlan (held : Bool) : Miss := if held then .restore else .detail

inductive Ev where
  | hostMedia (target : Nat) (iAmHost followOn : Bool)
  | found (target : Nat)
  | miss (target : Nat)
  | userClose
  | userOpen (v : Nat)
  deriving DecidableEq, Repr

def step (s : Screen) : Ev → Screen
  | .hostMedia target host on =>
    match followPlan host on s.here s.playerOpen target with
    | .stay => match s with
      | .holding v _ => .watching v -- the host came back to what plays here: the lookup is called off
      | _ => s
    | .hold => match s with
      | .watching v => .holding v target
      | .holding v _ => .holding v target
      | _ => .detail target
    | .detail => .detail target
  | .found target => match s with
    | .holding _ t => if t == target then .watching target else s
    | .detail t => if t == target then .watching target else s
    | _ => s
  | .miss target => match s with
    | .holding v t => if t == target then (match missPlan true with | .restore => .watching v | .detail => .detail t) else s
    | .detail t => if t == target then (match missPlan false with | .restore => .browsing | .detail => .detail t) else s
    | _ => s
  | .userClose => match s with
    | .watching _ => .browsing
    | .holding _ t => .detail t
    | _ => s
  | .userOpen v => .watching v

/-- Before REV 145: a miss while holding released the route and closed the held player -/
def stepOld (s : Screen) : Ev → Screen
  | .miss target => match s with
    | .holding _ t => if t == target then .detail t else s
    | _ => step s (.miss target)
  | e => step s e

/-- Nothing the party does takes a viewer out of a playing stream: only the viewer closing it does -/
theorem party_never_closes_player (s : Screen) (e : Ev) (he : e ≠ .userClose) (h : s.playerOpen = true) :
    (step s e).playerOpen = true := by
  cases s with
  | browsing => simp [Screen.playerOpen] at h
  | detail _ => simp [Screen.playerOpen] at h
  | watching v =>
    cases e with
    | hostMedia target host on =>
      simp only [step]; cases hp : followPlan host on (Screen.watching v).here (Screen.watching v).playerOpen target <;>
        simp [Screen.playerOpen]
      simp [followPlan, Screen.playerOpen] at hp
      split at hp <;> (try split at hp) <;> simp_all
    | found _ => simp [step, Screen.playerOpen]
    | miss _ => simp [step, Screen.playerOpen]
    | userClose => exact absurd rfl he
    | userOpen _ => simp [step, Screen.playerOpen]
  | holding v t =>
    cases e with
    | hostMedia target host on =>
      simp only [step]; cases hp : followPlan host on (Screen.holding v t).here (Screen.holding v t).playerOpen target <;>
        simp [Screen.playerOpen]
      simp [followPlan, Screen.playerOpen] at hp
      split at hp <;> (try split at hp) <;> simp_all
    | found target => simp only [step]; split <;> simp [Screen.playerOpen]
    | miss target => simp only [step, missPlan]; split <;> simp [Screen.playerOpen]
    | userClose => exact absurd rfl he
    | userOpen _ => simp [step, Screen.playerOpen]

/-- Over a whole evening: with the player open at the start, it is open at the end unless the viewer closed it -/
theorem trace_keeps_player (es : List Ev) (hes : ∀ e ∈ es, e ≠ .userClose) :
    ∀ s : Screen, s.playerOpen = true → (es.foldl step s).playerOpen = true := by
  induction es with
  | nil => intro s h; simpa using h
  | cons e rest ih =>
    intro s h
    simp only [List.foldl]
    exact ih (fun x hx => hes x (by simp [hx])) _ (party_never_closes_player s e (hes e (by simp)) h)

/-- A guest already playing the host's title keeps playing it: no close and reopen -/
theorem no_reopen_same (v : Nat) (host on : Bool) : step (.watching v) (.hostMedia v host on) = .watching v := by
  simp [step, followPlan, Screen.here]

/-- The host itself never follows anyone -/
theorem host_never_follows (s : Screen) (target : Nat) (on : Bool) (h : ∀ v t, s ≠ .holding v t) :
    step s (.hostMedia target true on) = s := by
  cases s <;> simp_all [step, followPlan]

/-- A found stream for the wanted title lands on it -/
theorem found_lands (v t : Nat) : step (.holding v t) (.found t) = .watching t := by simp [step]

/-- A miss keeps the viewer on the stream they had -/
theorem miss_restores (v t : Nat) : step (.holding v t) (.miss t) = .watching v := by simp [step, missPlan]

/-- Before REV 145 the same miss closed the player and left the viewer on the title page -/
theorem doc_old_kicks_out : (Screen.holding 1 2).playerOpen = true ∧
    (stepOld (.holding 1 2) (.miss 2)).playerOpen = false := by decide

/-! ## 5. Waiting for someone loading -/

inductive WaitAct where
  | pause | resume | giveup | none
  deriving DecidableEq, Repr

/-- `partyRules.waitStep`, the host's: pause while someone allowed to stalls, resume once all are ready, carry on
    without them after 25 s -/
def waitStep (playing waiting : Bool) (stalled : Nat) (everyoneReady : Bool) (since now : Nat) : WaitAct :=
  if stalled > 0 && playing then .pause
  else if waiting && !playing then
    if everyoneReady then .resume else if now - since > 25000 then .giveup else .none
  else .none

theorem wait_ends (stalled : Nat) (ready : Bool) (since now : Nat) (h : now > since + 25000) :
    waitStep false true stalled ready since now = .resume ∨ waitStep false true stalled ready since now = .giveup := by
  unfold waitStep
  cases ready <;> simp <;> omega

theorem no_pause_while_paused (waiting : Bool) (stalled : Nat) (ready : Bool) (since now : Nat) :
    waitStep false waiting stalled ready since now ≠ .pause := by
  unfold waitStep; cases waiting <;> cases ready <;> simp <;> split <;> simp

/-! ## 6. The drift nudge (thousandths of normal speed, drift in ms; ahead is positive) -/

def clampI (x lo hi : Int) : Int := max lo (min hi x)

/-- `1 - clamp(diff, -1.25, 1.25) * 0.08` in thousandths: drift 25 ms steps are exact -/
def nudge (diffMs : Int) : Int := 1000 - clampI diffMs (-1250) 1250 * 2 / 25

/-- REV 145: a speed the party set itself, 0.9× to 1.1× both included -/
def ownRate (r : Int) : Bool := decide (900 ≤ r) && decide (r ≤ 1100) && r != 1000

def ownRateOld (r : Int) : Bool := decide (900 < r) && decide (r < 1100) && r != 1000

theorem nudge_bounds (d : Int) : 900 ≤ nudge d ∧ nudge d ≤ 1100 := by
  unfold nudge clampI; omega

theorem nudge_resettable (d : Int) (h : nudge d ≠ 1000) : ownRate (nudge d) = true := by
  have := nudge_bounds d
  simp [ownRate, this.1, this.2, h]

theorem doc_old_reset_misses_edge : nudge (-1250) = 1100 ∧ ownRateOld (nudge (-1250)) = false := by decide

/-! ## 7. Whose party it is -/

/-- One device. `turn` counts what was asked for or called off, so a start that comes back late sees that it's no longer
wanted. `joining`: asked for, not in it yet. `inParty`: in it. `viewer` and `code` belong to those two. `last` is each
viewer's code for "Rejoin last party". `asked` is only for the proof: who asked for which code. -/
structure Device where
  current : Nat
  turn : Nat := 0
  joining : Bool := false
  inParty : Bool := false
  viewer : Nat := 0
  code : Nat := 0
  last : Nat → Option Nat := fun _ => none
  asked : List (Nat × Nat) := []

inductive Act
  /-- a viewer is chosen, another one or the same -/
  | choose (v : Nat)
  /-- Start, Join or Rejoin is pressed, for this code -/
  | begin (code : Nat)
  /-- the start of turn `t` has its key and its room, sooner or later -/
  | ready (t : Nat)
  | leave
  deriving DecidableEq, Repr

def Device.left (d : Device) : Device :=
  if d.joining || d.inParty then { d with turn := d.turn + 1, joining := false, inParty := false } else d

def Device.act (d : Device) : Act → Device
  | .choose v => { (if d.viewer = v then d else d.left) with current := v }
  | .begin c => { d.left with turn := d.left.turn + 1, joining := true, viewer := d.current, code := c, asked := (d.current, c) :: d.asked }
  | .ready t =>
    if t = d.turn ∧ d.joining = true then
      { d with joining := false, inParty := true, last := fun v => if v = d.viewer then some d.code else d.last v }
    else d
  | .leave => d.left

/-- What holds at every moment: the party, or the one on its way, is the current viewer's and was asked for by them, and
every code kept is one its viewer asked for. -/
def Device.Good (d : Device) : Prop :=
  ((d.joining = true ∨ d.inParty = true) → d.viewer = d.current ∧ (d.viewer, d.code) ∈ d.asked) ∧
  ∀ v c, d.last v = some c → (v, c) ∈ d.asked

theorem left_out (d : Device) : d.left.joining = false ∧ d.left.inParty = false := by
  unfold Device.left; split
  · simp
  · rename_i h; simpa using h

theorem left_keeps (d : Device) : d.left.last = d.last ∧ d.left.asked = d.asked ∧ d.left.current = d.current := by
  unfold Device.left; split <;> simp

theorem act_good (d : Device) (a : Act) (h : d.Good) : (d.act a).Good := by
  obtain ⟨hp, hl⟩ := h
  have lo := left_out d
  have lk := left_keeps d
  cases a with
  | choose v =>
    by_cases hv : d.viewer = v
    · refine ⟨fun hj => ?_, ?_⟩
      · subst hv
        simp only [Device.act, ite_true] at hj ⊢
        exact ⟨trivial, (hp hj).2⟩
      · simpa [Device.act, hv] using hl
    · refine ⟨fun hj => ?_, ?_⟩
      · simp [Device.act, hv, lo.1, lo.2] at hj
      · simpa [Device.act, hv, lk.1, lk.2.1] using hl
  | begin c =>
    refine ⟨fun _ => ?_, fun v c' hc => ?_⟩
    · simp [Device.act, lk.2.2]
    · simp only [Device.act, lk.1] at hc ⊢
      exact List.mem_cons_of_mem _ (hl v c' hc)
  | ready t =>
    by_cases ht : t = d.turn ∧ d.joining = true
    · have own := hp (Or.inl ht.2)
      refine ⟨fun _ => ?_, fun v c hc => ?_⟩
      · simpa [Device.act, ht] using own
      · simp only [Device.act, ht, and_self, ite_true] at hc ⊢
        by_cases hv : v = d.viewer
        · simp only [hv, ite_true, Option.some.injEq] at hc
          subst hc; subst hv; exact own.2
        · simp only [hv, ite_false] at hc
          exact hl v c hc
    · have same : d.act (.ready t) = d := by simp [Device.act, ht]
      rw [same]; exact ⟨hp, hl⟩
  | leave =>
    refine ⟨fun hj => ?_, ?_⟩
    · simp [Device.act, lo.1, lo.2] at hj
    · simpa [Device.act, lk.1, lk.2.1] using hl

def Device.run (d : Device) (l : List Act) : Device := l.foldl Device.act d

theorem run_good (l : List Act) : ∀ d : Device, d.Good → (d.run l).Good := by
  induction l with
  | nil => intro d h; exact h
  | cons a l ih => intro d h; exact ih _ (act_good d a h)

theorem fresh_good (v : Nat) : ({ current := v } : Device).Good := by simp [Device.Good]

/-- Whoever uses the device, the party on it (or on its way) is theirs. -/
theorem party_is_current (v : Nat) (l : List Act) :
    let d := ({ current := v } : Device).run l
    (d.joining = true ∨ d.inParty = true) → d.viewer = d.current :=
  fun h => ((run_good l _ (fresh_good v)).1 h).1

/-- "Rejoin last party" only offers a viewer a code they asked for themselves. -/
theorem rejoin_is_own (v : Nat) (l : List Act) (who c : Nat)
    (h : (({ current := v } : Device).run l).last who = some c) : (who, c) ∈ (({ current := v } : Device).run l).asked :=
  (run_good l _ (fresh_good v)).2 who c h

/-- Choosing the viewer who is in the party already leaves everything as it is. -/
theorem same_viewer_keeps (d : Device) (h : d.Good) (hp : d.joining = true ∨ d.inParty = true) : d.act (.choose d.current) = d := by
  have own := (h.1 hp).1
  cases d
  simp only at own
  subst own
  simp [Device.act]

/-- Before: a switch only changed the viewer, one code was kept for the whole device, and a start went on whatever happened. -/
def Device.actOld (d : Device) : Act → Device
  | .choose v => { d with current := v }
  | .ready _ => if d.joining then { d with joining := false, inParty := true, last := fun _ => some d.code } else d
  | a => d.act a

theorem doc_old_carries_over :
    let d := ([Act.begin 7, .ready 1, .choose 2].foldl Device.actOld { current := 1 })
    d.inParty = true ∧ d.current = 2 ∧ d.viewer = 1 := by decide

theorem doc_old_offers_code :
    let d := ([Act.begin 7, .ready 1, .leave, .choose 2].foldl Device.actOld { current := 1 })
    d.current = 2 ∧ d.last d.current = some 7 ∧ (2, 7) ∉ d.asked := by decide

theorem doc_old_late_join :
    let d := ([Act.begin 7, .choose 2, .ready 1].foldl Device.actOld { current := 1 })
    d.inParty = true ∧ d.current = 2 ∧ d.viewer = 1 := by decide

/-! ## 8. Coming back

A peer is one person's session: its number, and when it began by that person's own clock. What a relay still delivers of
an earlier session doesn't count (`isOver`), nor does its goodbye. -/

structure Session where
  sid : Nat
  since : Nat
deriving DecidableEq, Repr

inductive Heard
  | here (s : Session)
  | bye (s : Session)

def Heard.session : Heard → Session
  | .here s => s
  | .bye s => s

def isOver (p : Option Session) (s : Session) : Bool :=
  match p with
  | none => false
  | some q => s.sid != q.sid && decide (s.since < q.since)

def hear (p : Option Session) (m : Heard) : Option Session :=
  if isOver p m.session then p else
    match m with
    | .here s => some s
    | .bye s => if p.map Session.sid = some s.sid then none else p

/-- Whatever still arrives of earlier sessions, in whatever order: the person who came back stays. -/
theorem older_is_over (now : Session) (l : List Heard) (h : ∀ m ∈ l, m.session.sid ≠ now.sid ∧ m.session.since < now.since) :
    l.foldl hear (some now) = some now := by
  induction l with
  | nil => rfl
  | cons m l ih =>
    have hm := h m (List.mem_cons_self ..)
    have step : hear (some now) m = some now := by simp [hear, isOver, hm.1, hm.2]
    rw [List.foldl_cons, step]
    exact ih fun x hx => h x (List.mem_cons_of_mem _ hx)

/-- Their own goodbye still counts. -/
theorem own_bye_counts (now : Session) : hear (some now) (.bye now) = none := by simp [hear, isOver, Heard.session]

/-- Before: a late presence of the last session took the person back into it, and its goodbye then took them away. -/
def hearOld (p : Option Session) : Heard → Option Session
  | .here s => some s
  | .bye s => if p.map Session.sid = some s.sid then none else p

theorem doc_old_late_goodbye : [Heard.here ⟨1, 10⟩, .bye ⟨1, 10⟩].foldl hearOld (some ⟨2, 20⟩) = none := by decide

/-! ## 9. The key someone comes back with (`keyFor`)

Sync can make one viewer of two who both have a key for a party. -/

structure Key where
  viewer : Nat
  room : Nat
  owner : Bool
deriving DecidableEq, Repr

def keyFor (l : List Key) (viewer room : Nat) : Option Key :=
  let theirs := l.filter fun k => k.viewer == viewer && k.room == room
  (theirs.find? (·.owner)).or theirs.head?

/-- Whoever has the host's key of a party comes back as its host. -/
theorem host_comes_back (l : List Key) (k : Key) (hk : k ∈ l) (ho : k.owner = true) :
    ∃ got, keyFor l k.viewer k.room = some got ∧ got.owner = true := by
  have hm : k ∈ l.filter fun x => x.viewer == k.viewer && x.room == k.room := by simp [hk]
  cases hf : (l.filter fun x => x.viewer == k.viewer && x.room == k.room).find? (·.owner) with
  | none => exact absurd ho (by simpa using List.find?_eq_none.mp hf k hm)
  | some got => exact ⟨got, by simp [keyFor, hf], by simpa using List.find?_some hf⟩

/-- Before: the first one counted. -/
theorem doc_old_guest_key : [Key.mk 1 7 false, .mk 1 7 true].head? = some ⟨1, 7, false⟩ := rfl

/-! ## Fixture -/

def jb (b : Bool) : String := if b then "true" else "false"
def jl (l : List Nat) : String := "[" ++ ",".intercalate (l.map toString) ++ "]"
def tlJson (a : Tl) : String :=
  s!"\{\"rev\":{a.rev},\"by\":{a.author},\"at\":{a.anchor},\"t\":{a.t},\"playing\":{jb a.playing}}"

def tls : List Tl := Id.run do
  let mut out := []
  for r in [1, 2] do
    for au in [1, 2] do
      for an in [0, 5] do
        for t in [0, 7] do
          for p in [false, true] do
            out := out ++ [{ rev := r, author := au, anchor := an, t := t, playing := p }]
  return out

def newerCases : List String :=
  tls.flatMap fun a => tls.map fun b =>
    s!"\{\"a\":{tlJson a},\"b\":{tlJson b},\"newer\":{jb (newer a b)}}"

def subsets : List (List Nat) := [[], [2], [3], [2, 3]]

def controlCases : List String := Id.run do
  let mut out := []
  for id in [1, 2, 3, 4] do
    for owner in [0, 1] do
      for here in [false, true] do
        for o in [false, true] do
          for mods in subsets do
            for online in [[1, 2, 3, 4], [2, 4], [4], [3, 4]] do
              for host in [2, 4] do
                out := out ++ [s!"\{\"id\":{id},\"owner\":{owner},\"ownerHere\":{jb here},\"open\":{jb o},\"mods\":{jl mods},\"online\":{jl online},\"host\":{host},\"may\":{jb (mayControl id owner here o mods online host)}}"]
  return out

def removeCases : List String := Id.run do
  let mut out := []
  for by_ in [1, 2, 3, 4] do
    for target in [1, 2, 3, 4] do
      for mods in subsets do
        out := out ++ [s!"\{\"by\":{by_},\"target\":{target},\"owner\":1,\"mods\":{jl mods},\"may\":{jb (mayRemove by_ target 1 mods)}}"]
  return out

def waitCases : List String :=
  let lists : List (List Nat) := [[], [100000], [100000, 200000], [100000, 200000, 300000], [10, 20, 30],
    [10, 20, 30, 400000], [399999, 400000], [0, 1, 2, 3]]
  lists.flatMap fun l => [400000, 500000, 700000].map fun now =>
    s!"\{\"times\":{jl l},\"now\":{now},\"may\":{jb (mayWait l now)}}"

def memJson (m : Member) : String :=
  s!"\{\"id\":{m.id},\"joinedAt\":{m.joined},\"creator\":{jb m.creator},\"mod\":{jb m.isMod}}"

def hostLists : List (List Member) :=
  let a : Member := { id := 3, joined := 10, creator := false, isMod := false }
  let b : Member := { id := 1, joined := 20, creator := false, isMod := false }
  let c : Member := { id := 2, joined := 10, creator := false, isMod := false }
  let bm : Member := { b with isMod := true }
  let cm : Member := { c with isMod := true }
  let d : Member := { id := 4, joined := 30, creator := true, isMod := false }
  [[a], [a, b], [b, a], [a, b, c], [c, b, a], [b, c, a], [a, bm], [bm, a, c], [a, cm, bm], [bm, cm], [cm, bm],
    [a, b, d], [d, c, a], [bm, d], [a, b, cm, d]]

def hostCases : List String := hostLists.map fun l =>
  let h := match hostOf l with | some i => toString i | none => "null"
  s!"\{\"members\":[{",".intercalate (l.map memJson)}],\"host\":{h}}"

def planName : Plan → String
  | .stay => "stay" | .hold => "hold" | .detail => "detail"

def followCases : List String := Id.run do
  let mut out := []
  for host in [false, true] do
    for on in [false, true] do
      for here in [none, some 1, some 2] do
        for po in [false, true] do
          for target in [1, 2] do
            let h := match here with | some v => toString v | none => "null"
            out := out ++ [s!"\{\"host\":{jb host},\"followOn\":{jb on},\"here\":{h},\"playerOpen\":{jb po},\"target\":{target},\"plan\":\"{planName (followPlan host on here po target)}\"}"]
  return out

def missCases : List String := [false, true].map fun held =>
  s!"\{\"held\":{jb held},\"plan\":\"{match missPlan held with | .restore => "restore" | .detail => "detail"}\"}"

def waitName : WaitAct → String
  | .pause => "pause" | .resume => "resume" | .giveup => "giveup" | .none => "none"

def waitStepCases : List String := Id.run do
  let mut out := []
  for playing in [false, true] do
    for waiting in [false, true] do
      for stalled in [0, 1, 2] do
        for ready in [false, true] do
          for now in [1000, 26000, 26001, 40000] do
            out := out ++ [s!"\{\"playing\":{jb playing},\"waiting\":{jb waiting},\"stalled\":{stalled},\"everyoneReady\":{jb ready},\"since\":1000,\"now\":{now},\"act\":\"{waitName (waitStep playing waiting stalled ready 1000 now)}\"}"]
  return out

def nudgeCases : List String :=
  (List.range 241).map fun i =>
    let d : Int := (Int.ofNat i - 120) * 25
    s!"\{\"diffMs\":{d},\"rate\":{nudge d},\"own\":{jb (ownRate (nudge d))}}"

def ownCases : List String :=
  [850, 899, 900, 901, 950, 999, 1000, 1001, 1050, 1099, 1100, 1101, 1250, 1500].map fun (r : Int) =>
    s!"\{\"rate\":{r},\"own\":{jb (ownRate r)}}"

/-- What a test does to a device: `settle` lets every start that was asked for come back, the ones called off too. -/
inductive Move
  | choose (v : Nat) | begin | settle | leave

def Move.name : Move → String
  | .choose v => s!"choose{v}" | .begin => "begin" | .settle => "settle" | .leave => "leave"

/-- Codes are 0, 1, 2… in the order they're asked for -/
def moved (d : Device) : Move → Device
  | .choose v => d.act (.choose v)
  | .begin => d.act (.begin d.asked.length)
  | .settle => (List.range (d.turn + 1)).foldl (fun d t => d.act (.ready t)) d
  | .leave => d.act .leave

/-- Every order of four moves -/
def moveLists : Nat → List (List Move)
  | 0 => [[]]
  | n + 1 => (moveLists n).flatMap fun l => [.choose 1, .choose 2, .begin, .settle, .leave].map fun m => l ++ [m]

def viewerCases : List String := (moveLists 4).map fun l =>
  let d := l.foldl moved { current := 1 }
  let opt (o : Option Nat) := match o with | some c => toString c | none => "null"
  let party := if d.inParty then toString d.viewer else "null"
  s!"\{\"events\":[{",".intercalate (l.map fun m => "\"" ++ m.name ++ "\"")}],\"party\":{party},\"current\":{d.current},\"last\":[{opt (d.last 1)},{opt (d.last 2)}]}"

def main : IO Unit := do
  let arr (l : List String) := "[\n" ++ ",\n".intercalate l ++ "\n]"
  IO.println s!"\{\"spec\":\"vera/proofs/PartySpec.lean\",\n\"newer\":{arr newerCases},\n\"control\":{arr controlCases},\n\"remove\":{arr removeCases},\n\"wait\":{arr waitCases},\n\"host\":{arr hostCases},\n\"follow\":{arr followCases},\n\"miss\":{arr missCases},\n\"waitStep\":{arr waitStepCases},\n\"nudge\":{arr nudgeCases},\n\"own\":{arr ownCases},\n\"viewer\":{arr viewerCases}}"

end VeraParty

def main : IO Unit := VeraParty.main
