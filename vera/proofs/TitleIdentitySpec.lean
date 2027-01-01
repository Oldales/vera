/-!
# Are two addons talking about the same title?

Several addons can answer for one id. On 2027-01-01 one of them answered
`mal:57557` ("The One Piece", 7 episodes) with `kitsu:13510` ("Beyblade Burst
God", 51 episodes). The title page took the answer with the most episodes, and
the first logo it saw, so it mixed both shows.

The Kotlin object `VeraTitleIdentity` in
`tv/app/src/main/java/com/notdxbi/dxbi/tv/ranking/VeraTitleIdentity.kt` mirrors
this file and `VeraAnimeRulesTest` checks the recorded answers.

* An answer is **direct** when it carries the id that was asked for. Any other
  answer was translated to another database's id by its addon, which can go wrong.
* Each answer names the title in some databases (`ids`: database, number). Two
  answers **clash** when one database has a different number in each, and are the
  **same** when they share a number and nothing clashes. Two seasons can share
  an IMDb id, so a shared number alone is not enough.
* With a direct answer, a translated one only counts when it is the same title.
  With none, the first answer stands, and others count when they are the same.
  "None" is only known once every addon has answered or failed, so a translated
  answer waits for that, and a direct one is the page at once.
* One addon that hangs made that wait 15 seconds. ARM, a public list of anime ids,
  says which numbers belong to the id asked for. A translated answer that agrees
  with it in an anime database, and differs in none, is **listed**: it needn't wait,
  and with no direct answer it goes before the others. ARM silent changes nothing.
  Agreeing on the number that was asked for is no proof: a wrong answer repeats it.
-/

namespace TitleIdentity

structure Answer where
  direct : Bool
  ids : List (Nat × Nat)
deriving Repr, DecidableEq

def clash (a b : Answer) : Bool :=
  a.ids.any fun p => b.ids.any fun q => p.1 == q.1 && p.2 != q.2

def shares (a b : Answer) : Bool := a.ids.any fun p => b.ids.contains p

def same (a b : Answer) : Bool := shares a b && !clash a b

/-- The answers the page may use, in the addons' order. -/
def usable (l : List Answer) : List Answer :=
  match l.find? (·.direct) with
  | some d => l.filter fun a => a.direct || same d a
  | none =>
    match l with
    | [] => []
    | a :: rest => a :: rest.filter (same a)

/-- Nothing is made up: every usable answer was given. -/
theorem usable_sub (l : List Answer) (a : Answer) (h : a ∈ usable l) : a ∈ l := by
  unfold usable at h
  split at h
  · exact (List.mem_filter.mp h).1
  · cases l with
    | nil => simp at h
    | cons b rest =>
      rcases List.mem_cons.mp h with rfl | h
      · exact List.mem_cons_self
      · exact List.mem_cons_of_mem _ (List.mem_filter.mp h).1

/-- With a direct answer, a translated one that clashes with it is never used. -/
theorem clashing_never_used (l : List Answer) (d a : Answer)
    (hd : l.find? (·.direct) = some d) (ht : a.direct = false)
    (hc : clash d a = true) : a ∉ usable l := by
  intro h
  simp [usable, hd, ht, same, hc] at h

/-- Nor is a translated one that shares no number with it. -/
theorem stranger_never_used (l : List Answer) (d a : Answer)
    (hd : l.find? (·.direct) = some d) (ht : a.direct = false)
    (hs : shares d a = false) : a ∉ usable l := by
  intro h
  simp [usable, hd, ht, same, hs] at h

/-- Every direct answer stays usable. -/
theorem direct_kept (l : List Answer) (a : Answer) (h : a ∈ l) (hd : a.direct = true) :
    a ∈ usable l := by
  unfold usable
  split
  · exact List.mem_filter.mpr ⟨h, by simp [hd]⟩
  · rename_i hn
    have := List.find?_eq_none.mp hn a h
    simp [hd] at this

/-- When every addon answers for the id itself, nothing changes. -/
theorem all_direct (l : List Answer) (h : ∀ a ∈ l, a.direct = true) : usable l = l := by
  unfold usable
  split
  · exact List.filter_eq_self.mpr fun a ha => by simp [h a ha]
  · rename_i hn
    cases l with
    | nil => rfl
    | cons b rest =>
      have := List.find?_eq_none.mp hn b List.mem_cons_self
      simp [h b List.mem_cons_self] at this

/-- An answer is never turned into a failure: something given, something usable. -/
theorem usable_nonempty (l : List Answer) (h : l ≠ []) : usable l ≠ [] := by
  unfold usable
  split
  · rename_i d hd
    intro he
    have hm : d ∈ l := List.mem_of_find?_eq_some hd
    have hp : d.direct = true := by simpa using List.find?_some hd
    have : d ∈ l.filter fun a => a.direct || same d a := List.mem_filter.mpr ⟨hm, by simp [hp]⟩
    rw [he] at this
    simp at this
  · cases l with
    | nil => exact absurd rfl h
    | cons b rest => simp

/-! Databases in the cases: 0 IMDb, 1 Kitsu, 2 MyAnimeList. -/

/-- ARM's answer: the database the id asked for is in, and the numbers. -/
structure Known where
  asked : Nat
  ids : List (Nat × Nat)

def listed (k : Known) (a : Answer) : Bool :=
  (a.ids.any fun p => p.1 != k.asked && k.ids.contains p) && !clash ⟨false, k.ids⟩ a

/-- With none listed: those ARM doesn't contradict, and all of them when it contradicts every one. It can be wrong too, and
    a page is better than none. -/
def uncontested (k : Known) (l : List Answer) : List Answer :=
  match l.filter fun a => !clash ⟨false, k.ids⟩ a with
  | [] => l
  | a :: rest => a :: rest

theorem uncontested_nonempty (k : Known) (l : List Answer) (h : l ≠ []) : uncontested k l ≠ [] := by
  unfold uncontested
  split
  · exact h
  · simp

/-- One that ARM contradicts never shows while another answer isn't contradicted. -/
theorem contested_never_used (k : Known) (a b : Answer) (l : List Answer) (hb : b ∈ l)
    (hk : clash ⟨false, k.ids⟩ b = false) (hc : clash ⟨false, k.ids⟩ a = true) : a ∉ usable (uncontested k l) := by
  intro h
  have hm := usable_sub _ _ h
  unfold uncontested at hm
  split at hm
  · rename_i he
    have : b ∈ l.filter fun a => !clash ⟨false, k.ids⟩ a := List.mem_filter.mpr ⟨hb, by simp [hk]⟩
    rw [he] at this
    simp at this
  · rename_i he
    rw [← he] at hm
    simpa [hc] using (List.mem_filter.mp hm).2

/-- The answers the page may use when ARM said `known` (its anime databases only). -/
def usableBy (known : Option Known) (l : List Answer) : List Answer :=
  match known with
  | none => usable l
  | some k =>
    if l.any (·.direct) then usable l
    else match l.find? (listed k) with
      | some c => l.filter fun a => listed k a || (same c a && !clash ⟨false, k.ids⟩ a)
      | none => usable (uncontested k l)

/-- An answer that needn't wait for the other addons. -/
def sure (known : Option Known) (a : Answer) : Bool :=
  a.direct || (match known with | some k => listed k a | none => false)

/-- Translated answers that all name the first one's number in an anime database (not the asked one: a wrong answer
    repeats that) leave nothing to choose. A shared IMDb id alone is no such word: the wrong show can carry it. -/
def agreed (anime : Nat → Bool) (asked : Nat) : List Answer → Bool
  | [] => true
  | a :: rest => rest.all fun b => (a.ids.any fun p => p.1 != asked && anime p.1 && b.ids.contains p) && !clash a b

/-- Everyone has answered while ARM is still looking: only then the page needn't wait for it. -/
def mayClose (anime : Nat → Bool) (asked : Nat) (l : List Answer) : Bool := l.any (·.direct) || agreed anime asked l

/-- No answer has an anime number besides the one that was asked for (`pair`): then ARM isn't waited for either. -/
def nothingToAsk (anime : Nat → Bool) (pair : Nat × Nat) (l : List Answer) : Bool :=
  l.all fun a => a.ids.all fun p => !anime p.1 || p == pair


/-- Closed without ARM and without a direct answer, every answer is used: none was dropped or chosen over another. -/
theorem closed_early_drops_nobody (anime : Nat → Bool) (asked : Nat) (l : List Answer)
    (hd : l.any (·.direct) = false) (h : mayClose anime asked l = true) : usable l = l := by
  simp only [mayClose, hd, Bool.false_or] at h
  have hn : l.find? (·.direct) = none := by
    rw [List.find?_eq_none]
    intro a ha
    have := List.any_eq_false.mp hd a ha
    simpa using this
  cases l with
  | nil => simp [usable]
  | cons a rest =>
    simp only [usable, hn]
    congr 1
    rw [List.filter_eq_self]
    intro b hb
    have hb' := List.all_eq_true.mp h b hb
    simp only [Bool.and_eq_true] at hb'
    obtain ⟨hs, hc⟩ := hb'
    simp only [same, Bool.and_eq_true]
    refine ⟨?_, hc⟩
    obtain ⟨p, hp, hq⟩ := List.any_eq_true.mp hs
    simp only [Bool.and_eq_true] at hq
    exact List.any_eq_true.mpr ⟨p, hp, hq.2⟩

/-- What ARM says (anime numbers only, one a database, the asked one among them) would change nothing there. -/
theorem nothing_to_ask_changes_nothing (anime : Nat → Bool) (k : Known) (n : Nat) (l : List Answer)
    (ha : ∀ p ∈ k.ids, anime p.1 = true) (hone : ∀ p ∈ k.ids, p.1 = k.asked → p.2 = n)
    (h : nothingToAsk anime (k.asked, n) l = true) : usableBy (some k) l = usable l := by
  have key : ∀ a ∈ l, ∀ p ∈ a.ids, anime p.1 = true → p = (k.asked, n) := by
    intro a hm p hp hx
    have := List.all_eq_true.mp (List.all_eq_true.mp h a hm) p hp
    simpa [hx] using this
  have hc : ∀ a ∈ l, clash ⟨false, k.ids⟩ a = false := by
    intro a hm
    unfold clash
    rw [List.any_eq_false]
    intro p hp hany
    obtain ⟨q, hq, hpq⟩ := List.any_eq_true.mp hany
    simp only [Bool.and_eq_true, beq_iff_eq, bne_iff_ne] at hpq
    have hq' := key a hm q hq (hpq.1 ▸ ha p hp)
    have h1 : p.1 = k.asked := by rw [hpq.1, hq']
    exact hpq.2 (by rw [hone p hp h1, hq'])
  have hl : ∀ a ∈ l, listed k a = false := by
    intro a hm
    unfold listed
    have : (a.ids.any fun p => p.1 != k.asked && k.ids.contains p) = false := by
      rw [List.any_eq_false]
      intro p hp hand
      simp only [Bool.and_eq_true, bne_iff_ne, List.contains_iff_mem] at hand
      have := key a hm p hp (ha p hand.2)
      exact hand.1 (by rw [this])
    simp only [this, Bool.false_and]
  have hf : l.find? (listed k) = none := by
    rw [List.find?_eq_none]
    intro a hm
    simp [hl a hm]
  have hu : uncontested k l = l := by
    have : (l.filter fun a => !clash ⟨false, k.ids⟩ a) = l := by
      rw [List.filter_eq_self]
      intro a hm
      simp [hc a hm]
    unfold uncontested
    rw [this]
    cases l <;> rfl
  simp [usableBy, hf, hu]

theorem silent_list_changes_nothing (l : List Answer) : usableBy none l = usable l := rfl

/-- A direct answer still decides, whatever the list says. -/
theorem direct_still_decides (k : Known) (l : List Answer) (h : l.any (·.direct) = true) :
    usableBy (some k) l = usable l := by
  simp [usableBy, h]

/-- A translated answer that differs from the list never shows without waiting. -/
theorem clashing_never_sure (k : Known) (a : Answer) (ht : a.direct = false)
    (hc : clash ⟨false, k.ids⟩ a = true) :
    sure (some k) a = false := by
  simp [sure, listed, ht, hc]

/-- Nor does one that only repeats the number that was asked for. -/
theorem echo_never_sure (k : Known) (a : Answer) (ht : a.direct = false)
    (he : ∀ p ∈ a.ids, k.ids.contains p = true → p.1 = k.asked) : sure (some k) a = false := by
  have : (a.ids.any fun p => p.1 != k.asked && k.ids.contains p) = false := by
    rw [List.any_eq_false]
    intro p hp
    cases hc : k.ids.contains p with
    | true => simp [he p hp hc]
    | false => simp only [Bool.and_false, Bool.false_eq_true, not_false_eq_true]
  simp only [sure, listed, ht, this, Bool.false_and, Bool.or_false]

/-- What showed without waiting stays usable, as long as no direct answer comes. -/
theorem listed_stays (k : Known) (a : Answer) (l : List Answer) (h : a ∈ l) (hl : listed k a = true)
    (hd : l.any (·.direct) = false) : a ∈ usableBy (some k) l := by
  simp only [usableBy, hd]
  cases hf : l.find? (listed k) with
  | none =>
    have := List.find?_eq_none.mp hf a h
    simp [hl] at this
  | some c => exact List.mem_filter.mpr ⟨h, by simp [hl]⟩

/-- Once one is listed, an answer that differs from the list is out, also when it shares an IMDb id with the listed one. -/
theorem clashing_list_never_used (k : Known) (a c : Answer) (l : List Answer)
    (hd : l.any (·.direct) = false) (hf : l.find? (listed k) = some c)
    (hc : clash ⟨false, k.ids⟩ a = true) : a ∉ usableBy (some k) l := by
  intro h
  simp [usableBy, hd, hf, listed, hc] at h

/-- The list never turns an answer into a failure either. -/
theorem usableBy_nonempty (k : Option Known) (l : List Answer) (h : l ≠ []) : usableBy k l ≠ [] := by
  cases k with
  | none => exact usable_nonempty l h
  | some k =>
    unfold usableBy
    by_cases hd : l.any (·.direct) = true
    · simp only [hd, ite_true]; exact usable_nonempty l h
    · simp only [hd]
      cases hf : l.find? (listed k) with
      | none => simpa using usable_nonempty _ (uncontested_nonempty k l h)
      | some c =>
        intro he
        have hm : c ∈ l := List.mem_of_find?_eq_some hf
        have hp : listed k c = true := List.find?_some hf
        have : c ∈ l.filter fun a => listed k a || (same c a && !clash ⟨false, k.ids⟩ a) := List.mem_filter.mpr ⟨hm, by simp [hp]⟩
        simp only [Bool.false_eq_true, ite_false] at he
        rw [he] at this
        simp at this

def onePiece : Answer := ⟨true, [(2, 57557), (1, 48322)]⟩
def beyblade : Answer := ⟨false, [(1, 13510), (0, 6348126)]⟩
def munchkin : Answer := ⟨true, [(2, 60253), (1, 49923)]⟩
def munchkinKitsu : Answer := ⟨false, [(1, 49923), (0, 37038572)]⟩

/-- The recorded case, in both orders. -/
example : usable [onePiece, beyblade] = [onePiece] := by decide
example : usable [beyblade, onePiece] = [onePiece] := by decide
/-- The same title under another database's id still fills in what's missing. -/
example : usable [munchkin, munchkinKitsu] = [munchkin, munchkinKitsu] := by decide
/-- Alone, a translated answer is all there is. -/
example : usable [munchkinKitsu] = [munchkinKitsu] := by decide
/-- ARM's answer for mal:57557. The right show under Kitsu's id needn't wait, Beyblade does, and comes second to it. -/
example : mayClose (· != 0) 2 [⟨false, [(1, 48322), (0, 5)]⟩, ⟨false, [(3, 999), (0, 5)]⟩] = false := by decide
example : mayClose (· != 0) 2 [⟨false, [(1, 48322), (0, 5)]⟩, ⟨false, [(1, 48322)]⟩] = true := by decide
def armPiece : Known := ⟨2, [(2, 57557), (1, 48322)]⟩
def onePieceKitsu : Answer := ⟨false, [(1, 48322)]⟩
example : sure (some armPiece) onePieceKitsu = true := by decide
example : sure (some armPiece) beyblade = false := by decide
example : sure (some armPiece) ⟨false, [(3, 67667), (2, 57557)]⟩ = false := by decide
example : sure none onePieceKitsu = false := by decide
example : usableBy (some armPiece) [beyblade, onePieceKitsu] = [onePieceKitsu] := by decide
/-- Beyblade, and the right show by its IMDb id alone. Beyblade alone stays: there's nothing else to show. -/
example : usableBy (some armPiece) [beyblade, ⟨false, [(0, 30476502)]⟩] = [⟨false, [(0, 30476502)]⟩] := by decide
example : usableBy (some armPiece) [beyblade] = [beyblade] := by decide
/-- A wrong number next to the right show's IMDb id. -/
example : usableBy (some ⟨2, [(2, 57557), (1, 48322), (3, 171630)]⟩) [⟨false, [(1, 48322), (0, 5)]⟩, ⟨false, [(3, 999), (0, 5)]⟩]
    = [⟨false, [(1, 48322), (0, 5)]⟩] := by decide

end TitleIdentity
