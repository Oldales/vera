/-
  One lock for each object, on the iPhone (`tv/engine-ios/.../standin/Locks.kt`).

  Kotlin/Native objects have no lock of their own, so a table has an entry for each object somebody holds or waits for. The
  worry is taking an entry out too early: then the next thread makes a new one, and two threads are inside at once. Here is
  the table's place for one object. Each step is one the table's own lock covers, or the entry's lock:

  * `arrive`: finds the entry or makes one, and counts itself in (`Monitors.enter`, under the shard's lock)
  * `acquire`: gets the entry's lock, when nobody has it
  * `release`: gives it back, still counted (`Monitors.exit`)
  * `leave`: counts itself out, and takes the entry out when it was the last (under the shard's lock)

  A thread that is inside already gets the same lock again without waiting (it's reentrant), so only its first time counts.
-/

namespace EngineLock

variable {T : Type} [DecidableEq T]

structure State (T : Type) where
  /-- The table's entry for the object, by number -/
  entry : Option Nat
  /-- Who is counted in, and the entry each was given -/
  users : List (T × Nat)
  /-- Which threads hold which entry's lock -/
  holds : List (T × Nat)
  /-- The next entry's number: no two entries are the same -/
  next : Nat

def start : State T := ⟨none, [], [], 0⟩

inductive Step : State T → State T → Prop
  | arriveNew (s t) (h : s.entry = none) :
      Step s { s with entry := some s.next, users := (t, s.next) :: s.users, next := s.next + 1 }
  | arriveOld (s t e) (h : s.entry = some e) : Step s { s with users := (t, e) :: s.users }
  | acquire (s t e) (counted : (t, e) ∈ s.users) (free : ∀ p ∈ s.holds, p.2 ≠ e) :
      Step s { s with holds := (t, e) :: s.holds }
  | release (s t e) (h : (t, e) ∈ s.holds) : Step s { s with holds := s.holds.filter (· ≠ (t, e)) }
  | leave (s t e) (counted : (t, e) ∈ s.users) (released : (t, e) ∉ s.holds) :
      Step s { s with users := s.users.filter (· ≠ (t, e)),
                      entry := if s.users.filter (· ≠ (t, e)) = [] then none else s.entry }

inductive Reach : State T → Prop
  | start : Reach start
  | step {a b} : Reach a → Step a b → Reach b

/-- Everybody counted in has the table's entry, whoever holds a lock is counted in, and one lock has one holder -/
structure Good (s : State T) : Prop where
  same : ∀ p ∈ s.users, s.entry = some p.2
  counted : ∀ p ∈ s.holds, p ∈ s.users
  one : ∀ p ∈ s.holds, ∀ q ∈ s.holds, p.2 = q.2 → p = q
  empty : s.users = [] → s.entry = none

omit [DecidableEq T] in
theorem good_start : Good (start : State T) := by
  constructor <;> simp [start]

theorem good_step {a b : State T} (g : Good a) (h : Step a b) : Good b := by
  cases h with
  | arriveNew t h =>
    have none : a.users = [] := by
      cases hu : a.users with
      | nil => rfl
      | cons p _ => have := g.same p (by simp [hu]); simp [h] at this
    refine ⟨?_, ?_, g.one, by simp⟩
    · intro p hp; simp [none] at hp; simp [hp]
    · intro p hp; have := g.counted p hp; simp [none] at this
  | arriveOld t e h =>
    refine ⟨?_, fun p hp => List.mem_cons_of_mem _ (g.counted p hp), g.one, by simp⟩
    intro p hp
    cases List.mem_cons.mp hp with
    | inl q => simp [q, h]
    | inr q => exact g.same p q
  | acquire t e counted free =>
    refine ⟨g.same, ?_, ?_, g.empty⟩
    · intro p hp
      cases List.mem_cons.mp hp with
      | inl q => exact q ▸ counted
      | inr q => exact g.counted p q
    · intro p hp q hq hpq
      cases List.mem_cons.mp hp with
      | inl x =>
        cases List.mem_cons.mp hq with
        | inl y => rw [x, y]
        | inr y => subst x; exact absurd hpq.symm (free q y)
      | inr x =>
        cases List.mem_cons.mp hq with
        | inl y => subst y; exact absurd hpq (free p x)
        | inr y => exact g.one p x q y hpq
  | release t e h =>
    exact ⟨g.same, fun p hp => g.counted p (List.mem_filter.mp hp).1,
      fun p hp q hq => g.one p (List.mem_filter.mp hp).1 q (List.mem_filter.mp hq).1, g.empty⟩
  | leave t e counted released =>
    refine ⟨?_, ?_, g.one, ?_⟩
    · intro p hp
      have some := g.same p (List.mem_filter.mp hp).1
      have : a.users.filter (· ≠ (t, e)) ≠ [] := List.ne_nil_of_mem hp
      simp only [this, ite_false]
      exact some
    · intro p hp
      refine List.mem_filter.mpr ⟨g.counted p hp, ?_⟩
      have : p ≠ (t, e) := fun same => released (same ▸ hp)
      simp [this]
    · intro h
      simp only at h
      simp only [h, ite_true]

theorem good {s : State T} (r : Reach s) : Good s := by
  induction r with
  | start => exact good_start
  | step _ h g => exact good_step g h

/-- Two threads are never inside the same object at once -/
theorem one_inside {s : State T} (r : Reach s) {p q : T × Nat} (hp : p ∈ s.holds) (hq : q ∈ s.holds) : p = q := by
  have g := good r
  have a := g.same p (g.counted p hp)
  have b := g.same q (g.counted q hq)
  exact g.one p hp q hq (by simpa [a] using b)

/-- Nothing is kept of an object nobody holds or waits for -/
theorem nothing_kept {s : State T} (r : Reach s) (h : s.users = []) : s.entry = none := (good r).empty h

/-- An entry somebody holds or waits for stays in the table -/
theorem entry_stays {s : State T} (r : Reach s) {p : T × Nat} (h : p ∈ s.users) : s.entry = some p.2 := (good r).same p h

end EngineLock
