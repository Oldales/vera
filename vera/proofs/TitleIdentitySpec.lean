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

end TitleIdentity
