/-
  Vera Watch Diary Specification (Lean 4).
  The rules of the stats diary, as `vera/stats/merge.js` (Worker and plugin), the recorder, the store, the sync queue
  and the stats engine implement them. Every definition is executable, so a fixture test can name the theorem it checks.

  1. Order: two copies of a field group are compared by a list of numbers, so no tie is left open.
  2. Merge: a row is three registers (session, opinion, delete stamp) plus the viewer's `wiped` (Delete all). Merging
     takes the later of each register; `norm` strips what a delete covers. The result depends only on which writes
     arrived, never on their order, repeats or lateness.
  3. Why one `deleted` flag is not enough: counterexamples to the simpler row.
  4. Server time: `toServer`, times that are known already, floors, what clocks and the network delay can and can't decide.
  5. Delete all: offline, late lines, the device's own copy, the 120-day prune.
  6. Pulls use `seq`, merges use edit times.
  7. Recorder: ticks -> sessions -> lines (10-minute retry, 5-minute rule, viewer of the playback, switch off).
  8. Finished (`veraFinished`), gave up, dropped.
  9. Opinions: `note`, the title's newest opinion, moving an opinion off a deleted line.
  10. Overlap: one video on two devices at once is counted once.
  11. Old stats: the cutover day, old titles, estimated lines and their tombstones.
  12. Filters come before counting.
  13. Upload queue: answers other than 2xx, refused lines, Cloud sync turned back on.
  14. The 18+ class of two copies that meet.
  15. A delete that stays on the device (`local`): never one of a line that the server is known to have.
  16. Two viewers merged: the server makes one line of two, a device only reads them as one, and writes past them all.
  17. A stream judged before its title is known: what may be decided at once, and what is kept for later.

  Ids, titles, videos, viewers and devices are numbers here; the JS compares strings the same way (one total order).

  Check with:
    lean vera/proofs/WatchDiarySpec.lean
-/

namespace Vera.WatchDiary

-- ---------------------------------------------------------------------------
-- 1. Order
-- ---------------------------------------------------------------------------

/-- Compare field by field; the first difference decides. -/
def lexLe : List Nat → List Nat → Bool
  | [], _ => true
  | _ :: _, [] => false
  | a :: as, b :: bs => decide (a < b) || (a == b && lexLe as bs)

theorem lexLe_refl : ∀ a, lexLe a a = true
  | [] => rfl
  | a :: as => by simp [lexLe, lexLe_refl as]

theorem lexLe_total : ∀ a b, lexLe a b = true ∨ lexLe b a = true
  | [], _ => Or.inl rfl
  | _ :: _, [] => Or.inr rfl
  | a :: as, b :: bs => by
    simp only [lexLe, Bool.or_eq_true, Bool.and_eq_true, decide_eq_true_eq, beq_iff_eq]
    rcases Nat.lt_trichotomy a b with h | h | h
    · exact Or.inl (Or.inl h)
    · rcases lexLe_total as bs with h' | h'
      · exact Or.inl (Or.inr ⟨h, h'⟩)
      · exact Or.inr (Or.inr ⟨h.symm, h'⟩)
    · exact Or.inr (Or.inl h)

theorem lexLe_antisymm : ∀ a b, lexLe a b = true → lexLe b a = true → a = b
  | [], [], _, _ => rfl
  | [], _ :: _, _, h => by simp [lexLe] at h
  | _ :: _, [], h, _ => by simp [lexLe] at h
  | a :: as, b :: bs, h1, h2 => by
    simp only [lexLe, Bool.or_eq_true, Bool.and_eq_true, decide_eq_true_eq, beq_iff_eq] at h1 h2
    rcases h1 with h1 | ⟨h1, h1'⟩ <;> rcases h2 with h2 | ⟨h2, h2'⟩
    · omega
    · omega
    · omega
    · rw [h1, lexLe_antisymm as bs h1' h2']

theorem lexLe_trans : ∀ a b c, lexLe a b = true → lexLe b c = true → lexLe a c = true
  | [], _, _, _, _ => rfl
  | _ :: _, [], _, h, _ => by simp [lexLe] at h
  | _ :: _, _ :: _, [], _, h => by simp [lexLe] at h
  | a :: as, b :: bs, c :: cs, h1, h2 => by
    simp only [lexLe, Bool.or_eq_true, Bool.and_eq_true, decide_eq_true_eq, beq_iff_eq] at *
    rcases h1 with h1 | ⟨h1, h1'⟩ <;> rcases h2 with h2 | ⟨h2, h2'⟩
    · exact Or.inl (by omega)
    · exact Or.inl (by omega)
    · exact Or.inl (by omega)
    · exact Or.inr ⟨by omega, lexLe_trans as bs cs h1' h2'⟩

/-- A field group's sort key. `inj`: the key holds every field, so equal keys are equal values. -/
class Keyed (α : Type) where
  key : α → List Nat
  inj : ∀ a b, key a = key b → a = b

open Keyed (key)

def le [Keyed α] (a b : α) : Bool := lexLe (key a) (key b)

/-- The later of two values. -/
def pick [Keyed α] (a b : α) : α := if le a b then b else a

theorem le_refl [Keyed α] (a : α) : le a a = true := lexLe_refl _
theorem le_total [Keyed α] (a b : α) : le a b = true ∨ le b a = true := lexLe_total _ _
theorem le_antisymm [Keyed α] {a b : α} (h1 : le a b = true) (h2 : le b a = true) : a = b :=
  Keyed.inj a b (lexLe_antisymm _ _ h1 h2)
theorem le_trans [Keyed α] {a b c : α} (h1 : le a b = true) (h2 : le b c = true) : le a c = true :=
  lexLe_trans _ _ _ h1 h2

theorem pick_idem [Keyed α] (a : α) : pick a a = a := by simp [pick]

theorem pick_comm [Keyed α] (a b : α) : pick a b = pick b a := by
  unfold pick
  by_cases h1 : le a b = true <;> by_cases h2 : le b a = true
  · rw [le_antisymm h1 h2]
  · simp [h1, h2]
  · simp [h1, h2]
  · exact absurd (le_total a b) (by simp [h1, h2])

theorem pick_assoc [Keyed α] (a b c : α) : pick (pick a b) c = pick a (pick b c) := by
  unfold pick
  by_cases h1 : le a b = true <;> by_cases h2 : le b c = true
  · simp [h1, h2, le_trans h1 h2]
  · simp [h1, h2]
  · simp [h1, h2]
  · have hba : le b a = true := (le_total a b).resolve_left h1
    have hcb : le c b = true := (le_total b c).resolve_left h2
    by_cases h3 : le a c = true
    · exact absurd (le_trans h3 hcb) h1
    · simp [h1, h2, h3]

/-- A missing register loses to any value. -/
def joinReg [Keyed α] : Option α → Option α → Option α
  | none, y => y
  | x, none => x
  | some a, some b => some (pick a b)

theorem joinReg_none [Keyed α] (x : Option α) : joinReg x none = x := by cases x <;> rfl
theorem joinReg_idem [Keyed α] (x : Option α) : joinReg x x = x := by
  cases x <;> simp [joinReg, pick_idem]
theorem joinReg_comm [Keyed α] (x y : Option α) : joinReg x y = joinReg y x := by
  cases x <;> cases y <;> simp [joinReg, pick_comm]
theorem joinReg_assoc [Keyed α] (x y z : Option α) : joinReg (joinReg x y) z = joinReg x (joinReg y z) := by
  cases x <;> cases y <;> cases z <;> simp [joinReg, pick_assoc]

-- ---------------------------------------------------------------------------
-- 2. The row and its merge
-- ---------------------------------------------------------------------------

/-- Session fields. Ties on `editedAt` go to the device id; the same device writing twice in one millisecond keeps
    the later end, then the longer play (the other fields follow, so nothing is left open). -/
structure Sess where
  editedAt : Nat
  dev : Nat
  stop : Nat
  secs : Nat
  finished : Bool
  info : Nat          -- name, cast, year ...: one canonical text
  deriving DecidableEq, Repr

instance : Keyed Sess where
  key s := [s.editedAt, s.dev, s.stop, s.secs, s.finished.toNat, s.info]
  inj a b h := by
    cases a; cases b
    simp only [List.cons.injEq, and_true] at h
    obtain ⟨h1, h2, h3, h4, h5, h6⟩ := h
    simp only [Sess.mk.injEq]
    refine ⟨h1, h2, h3, h4, ?_, h6⟩
    revert h5
    rename_i f1 _ _ _ _ _ f2 _
    cases f1 <;> cases f2 <;> simp

inductive Rating where
  | dislike
  | like
  | clear
  deriving DecidableEq, Repr

def Rating.rank : Rating → Nat
  | .dislike => 0
  | .like => 1
  | .clear => 2

/-- Opinion fields. A tie on `at_` goes to a clear, then the device id, then the rating itself. -/
structure Op where
  at_ : Nat
  rating : Rating
  dev : Nat
  deriving DecidableEq, Repr

instance : Keyed Op where
  key o := [o.at_, (o.rating == .clear).toNat, o.dev, o.rating.rank]
  inj a b h := by
    obtain ⟨t1, r1, d1⟩ := a
    obtain ⟨t2, r2, d2⟩ := b
    simp only [List.cons.injEq, and_true] at h
    obtain ⟨h1, _, h3, h4⟩ := h
    subst h1; subst h3
    cases r1 <;> cases r2 <;> simp [Rating.rank] at h4 ⊢

/-- A stamp: the later one. -/
instance : Keyed Nat where
  key n := [n]
  inj a b h := by simpa using h

/-- One row as the server and the devices hold it. `del`: when this row was deleted (never forgotten, also when an
    opinion brings the row back). `wiped`: the viewer's `deletedAt`. -/
structure Cell where
  sess : Option Sess
  op : Option Op
  del : Option Nat
  wiped : Option Nat
  deriving DecidableEq, Repr

def empty : Cell := ⟨none, none, none, none⟩

/-- Register by register: `merge.js`. -/
def join (a b : Cell) : Cell :=
  ⟨joinReg a.sess b.sess, joinReg a.op b.op, joinReg a.del b.del, joinReg a.wiped b.wiped⟩

theorem join_empty (a : Cell) : join a empty = a := by simp [join, empty, joinReg_none]
theorem empty_join (a : Cell) : join empty a = a := by simp [join, empty, joinReg]
theorem join_idem (a : Cell) : join a a = a := by simp [join, joinReg_idem]
theorem join_comm (a b : Cell) : join a b = join b a := by
  simp [join, joinReg_comm a.sess, joinReg_comm a.op, joinReg_comm a.del, joinReg_comm a.wiped]
theorem join_assoc (a b c : Cell) : join (join a b) c = join a (join b c) := by
  simp [join, joinReg_assoc]

/-- Strictly after a stamp (no stamp: always). -/
def after : Option Nat → Nat → Bool
  | none, _ => true
  | some d, t => decide (d < t)

/-- What a delete covers is stripped. Session fields go for good with the row's delete, and with a Delete all at or
    after the row's `start`; the opinion goes unless it is newer than both. `start` is the row's own, fixed when the
    row is first accepted. -/
def norm (start : Nat) (c : Cell) : Cell :=
  { c with
    sess := if c.del.isNone && after c.wiped start then c.sess else none
    op := c.op.filter fun o => after c.del o.at_ && after c.wiped o.at_ }

theorem after_joinReg (x y : Option Nat) (t : Nat) : after (joinReg x y) t = (after x t && after y t) := by
  cases x <;> cases y <;> simp only [joinReg, after, Bool.true_and, Bool.and_true]
  rename_i a b
  simp only [pick, le, key, lexLe, Bool.and_true, Bool.or_eq_true, decide_eq_true_eq, beq_iff_eq]
  rw [Bool.eq_iff_iff]
  simp only [Bool.and_eq_true, decide_eq_true_eq]
  split <;> omega

theorem isNone_joinReg [Keyed α] (x y : Option α) : (joinReg x y).isNone = (x.isNone && y.isNone) := by
  cases x <;> cases y <;> rfl

theorem le_at {o p : Op} (h : le o p = true) : o.at_ ≤ p.at_ := by
  simp only [le, key, lexLe, Bool.or_eq_true, Bool.and_eq_true, decide_eq_true_eq, beq_iff_eq] at h
  rcases h with h | h <;> omega

theorem after_mono {d : Option Nat} {t u : Nat} (h : t ≤ u) (ha : after d t = true) : after d u = true := by
  cases d with
  | none => rfl
  | some d => simp only [after, decide_eq_true_eq] at *; omega

/-- Dropping a covered opinion early never changes what a later merge keeps. -/
theorem filter_joinReg (ga gb : Op → Bool) (up : ∀ o p, le o p = true → ga o = true → ga p = true)
    (x y : Option Op) :
    (joinReg (x.filter ga) y).filter (fun o => ga o && gb o) = (joinReg x y).filter (fun o => ga o && gb o) := by
  cases x with
  | none => rfl
  | some a =>
    cases hga : ga a with
    | true => simp [Option.filter, hga]
    | false =>
      cases y with
      | none => simp [Option.filter, hga, joinReg]
      | some b =>
        simp only [Option.filter, hga, joinReg, pick]
        by_cases h : le a b = true
        · simp [h]
        · have hba : le b a = true := (le_total a b).resolve_left h
          have hgb : ga b = false := by
            cases hb : ga b with
            | false => rfl
            | true => rw [up b a hba hb] at hga; cases hga
          simp [h, hga, hgb]

/-- Stripping first or merging first gives the same row. -/
theorem norm_join (start : Nat) (a b : Cell) : norm start (join (norm start a) b) = norm start (join a b) := by
  obtain ⟨s1, o1, d1, w1⟩ := a
  obtain ⟨s2, o2, d2, w2⟩ := b
  simp only [norm, join, isNone_joinReg, after_joinReg, Cell.mk.injEq, and_true]
  constructor
  · cases h1 : (d1.isNone && after w1 start) with
    | true => simp
    | false =>
      have hz : (d1.isNone && d2.isNone && (after w1 start && after w2 start)) = false := by
        cases hd : d1.isNone <;> cases hw : after w1 start <;> simp_all
      simp [hz]
  · have key := filter_joinReg (fun o => after d1 o.at_ && after w1 o.at_)
      (fun o => after d2 o.at_ && after w2 o.at_)
      (fun o p h hg => by
        simp only [Bool.and_eq_true] at hg ⊢
        exact ⟨after_mono (le_at h) hg.1, after_mono (le_at h) hg.2⟩) o1 o2
    have e : (fun o : Op => after d1 o.at_ && after d2 o.at_ && (after w1 o.at_ && after w2 o.at_)) =
        (fun o : Op => after d1 o.at_ && after w1 o.at_ && (after d2 o.at_ && after w2 o.at_)) := by
      funext o
      cases after d1 o.at_ <;> cases after d2 o.at_ <;> cases after w1 o.at_ <;> cases after w2 o.at_ <;> rfl
    rw [e]
    exact key

theorem norm_idem (start : Nat) (a : Cell) : norm start (norm start a) = norm start a := by
  have h := norm_join start a empty
  rwa [join_empty, join_empty] at h

/-- What the store does with a write: merge, then strip. -/
def step (start : Nat) (c w : Cell) : Cell := norm start (join c w)

def run (start : Nat) (ws : List Cell) : Cell := ws.foldl (step start) empty
def joinAll (ws : List Cell) : Cell := ws.foldl join empty

/-- The merge itself, on stripped rows: idempotent, commutative and associative. -/
theorem step_idem (start : Nat) (a : Cell) : step start a a = norm start a := by simp [step, join_idem]
theorem step_comm (start : Nat) (a b : Cell) : step start a b = step start b a := by simp [step, join_comm a b]
theorem step_assoc (start : Nat) (a b c : Cell) :
    step start (step start a b) c = step start a (step start b c) := by
  unfold step
  rw [norm_join, join_assoc, join_comm a (norm start (join b c)), norm_join, join_comm _ a]

theorem foldl_step (start : Nat) : ∀ (ws : List Cell) (c d : Cell), norm start c = norm start d →
    norm start (ws.foldl (step start) c) = norm start (ws.foldl join d)
  | [], _, _, h => h
  | w :: ws, c, d, h => by
    simp only [List.foldl_cons]
    apply foldl_step start ws
    rw [step, norm_idem, ← norm_join, h, norm_join]

theorem norm_run (start : Nat) (ws : List Cell) : norm start (run start ws) = run start ws := by
  unfold run
  rcases List.eq_nil_or_concat ws with h | ⟨l, w, h⟩
  · subst h; cases start <;> rfl
  · subst h; simp [step, norm_idem]

/-- Stripping on every write equals merging everything and stripping once. -/
theorem run_eq (start : Nat) (ws : List Cell) : run start ws = norm start (joinAll ws) := by
  rw [← norm_run]
  exact foldl_step start ws empty empty rfl

theorem foldl_join (ws : List Cell) (c : Cell) : ws.foldl join c = join c (joinAll ws) := by
  induction ws generalizing c with
  | nil => simp [joinAll, join_empty]
  | cons w ws ih => simp only [joinAll, List.foldl_cons, empty_join]; rw [ih, ih w, join_assoc]

theorem joinAll_cons (w : Cell) (ws : List Cell) : joinAll (w :: ws) = join w (joinAll ws) := by
  simp only [joinAll, List.foldl_cons, empty_join]; exact foldl_join ws w

theorem joinAll_append (xs ys : List Cell) : joinAll (xs ++ ys) = join (joinAll xs) (joinAll ys) := by
  unfold joinAll; rw [List.foldl_append]; exact foldl_join ys _

theorem joinAll_absorbs {w : Cell} : ∀ {ws : List Cell}, w ∈ ws → join w (joinAll ws) = joinAll ws
  | x :: xs, h => by
    rw [joinAll_cons]
    rcases List.mem_cons.mp h with h | h
    · subst h; rw [← join_assoc, join_idem]
    · rw [← join_assoc, join_comm w x, join_assoc, joinAll_absorbs h]

theorem joinAll_subset {ys : List Cell} : ∀ {xs : List Cell}, (∀ w ∈ xs, w ∈ ys) →
    join (joinAll xs) (joinAll ys) = joinAll ys
  | [], _ => empty_join _
  | x :: xs, h => by
    rw [joinAll_cons, join_assoc, joinAll_subset fun w hw => h w (List.mem_cons_of_mem _ hw)]
    exact joinAll_absorbs (h x List.mem_cons_self)

/-- The row depends only on which writes arrived: any order, any repeats, however late. -/
theorem converges (start : Nat) (xs ys : List Cell) (h : ∀ w, w ∈ xs ↔ w ∈ ys) : run start xs = run start ys := by
  rw [run_eq, run_eq]
  have h1 := joinAll_subset (xs := xs) (ys := ys) fun w hw => (h w).mp hw
  have h2 := joinAll_subset (xs := ys) (ys := xs) fun w hw => (h w).mpr hw
  rw [← h1, join_comm, h2]

-- The writes

def sessionWrite (s : Sess) : Cell := { empty with sess := some s }
def opinionWrite (o : Op) : Cell := { empty with op := some o }
def rowDelete (t : Nat) : Cell := { empty with del := some t }
def deleteAll (t : Nat) : Cell := { empty with wiped := some t }

theorem joinAll_del {t : Nat} {ws : List Cell} (h : rowDelete t ∈ ws) : ∃ d, (joinAll ws).del = some d ∧ t ≤ d := by
  rw [← joinAll_absorbs h]
  simp only [join, rowDelete]
  cases (joinAll ws).del with
  | none => exact ⟨t, rfl, Nat.le_refl t⟩
  | some d =>
    refine ⟨pick t d, rfl, ?_⟩
    simp only [pick, le, key, lexLe, Bool.and_true, Bool.or_eq_true, decide_eq_true_eq, beq_iff_eq]
    split <;> omega

theorem joinAll_wiped {t : Nat} {ws : List Cell} (h : deleteAll t ∈ ws) :
    ∃ d, (joinAll ws).wiped = some d ∧ t ≤ d := by
  rw [← joinAll_absorbs h]
  simp only [join, deleteAll]
  cases (joinAll ws).wiped with
  | none => exact ⟨t, rfl, Nat.le_refl t⟩
  | some d =>
    refine ⟨pick t d, rfl, ?_⟩
    simp only [pick, le, key, lexLe, Bool.and_true, Bool.or_eq_true, decide_eq_true_eq, beq_iff_eq]
    split <;> omega

/-- A row tombstone is final for session fields, whatever else arrives, before or after. -/
theorem tombstone_final (start t : Nat) (ws : List Cell) (h : rowDelete t ∈ ws) : (run start ws).sess = none := by
  obtain ⟨d, hd, _⟩ := joinAll_del h
  simp [run_eq, norm, hd]

/-- Delete all is final for every line that started at or before it, however late the line arrives. -/
theorem wiped_final (start d : Nat) (ws : List Cell) (h : deleteAll d ∈ ws) (hs : start ≤ d) :
    (run start ws).sess = none := by
  obtain ⟨e, he, hle⟩ := joinAll_wiped h
  have : after (some e) start = false := by simp only [after, decide_eq_false_iff_not]; omega
  simp [run_eq, norm, he, this]

/-- No opinion at or before a Delete all or the row's own delete is shown (opinion-only lines too: they have no
    session, so `opinionAt` alone decides). -/
theorem no_old_opinion (start : Nat) (ws : List Cell) (o : Op) (h : (run start ws).op = some o) :
    (∀ t, rowDelete t ∈ ws → t < o.at_) ∧ (∀ d, deleteAll d ∈ ws → d < o.at_) := by
  rw [run_eq] at h
  simp only [norm, Option.filter_eq_some_iff, Bool.and_eq_true] at h
  constructor
  · intro t ht
    obtain ⟨d, hd, hle⟩ := joinAll_del ht
    have := h.2.1
    simp only [hd, after, decide_eq_true_eq] at this; omega
  · intro t ht
    obtain ⟨d, hd, hle⟩ := joinAll_wiped ht
    have := h.2.2
    simp only [hd, after, decide_eq_true_eq] at this; omega

/-- A session write never touches the opinion: wherever it lands among the other writes, the opinion is the same. -/
theorem opinion_survives_session (start : Nat) (s : Sess) (xs ys : List Cell) :
    (run start (xs ++ sessionWrite s :: ys)).op = (run start (xs ++ ys)).op := by
  simp only [run_eq, joinAll_append, joinAll_cons]
  simp [norm, join, sessionWrite, empty, joinReg]

/-- And an opinion never touches the session fields. -/
theorem session_survives_opinion (start : Nat) (o : Op) (xs ys : List Cell) :
    (run start (xs ++ opinionWrite o :: ys)).sess = (run start (xs ++ ys)).sess := by
  simp only [run_eq, joinAll_append, joinAll_cons]
  simp [norm, join, opinionWrite, empty, joinReg]

theorem joinAll_op {o : Op} {ws : List Cell} (h : opinionWrite o ∈ ws) :
    ∃ p, (joinAll ws).op = some p ∧ le o p = true := by
  rw [← joinAll_absorbs h]
  simp only [join, opinionWrite]
  cases (joinAll ws).op with
  | none => exact ⟨o, rfl, le_refl o⟩
  | some q =>
    refine ⟨pick o q, rfl, ?_⟩
    unfold pick
    split
    · assumption
    · exact le_refl o

/-- An opinion strictly newer than every delete that arrived is not lost, and the row it brings back is opinion-only:
    what shows is that opinion or a later one, with no session fields. -/
theorem newer_opinion_revives (start t : Nat) (o : Op) (ws : List Cell) (hdel : rowDelete t ∈ ws)
    (ho : opinionWrite o ∈ ws) (h1 : after (joinAll ws).del o.at_ = true)
    (h2 : after (joinAll ws).wiped o.at_ = true) :
    (run start ws).sess = none ∧ ∃ p, (run start ws).op = some p ∧ le o p = true := by
  refine ⟨tombstone_final start t ws hdel, ?_⟩
  obtain ⟨p, hp, hle⟩ := joinAll_op ho
  refine ⟨p, ?_, hle⟩
  rw [run_eq]
  simp [norm, hp, Option.filter, after_mono (le_at hle) h1, after_mono (le_at hle) h2]

/-- An opinion at the delete's own stamp doesn't bring the row back: only a strictly newer one does. -/
theorem same_stamp_opinion_stays_deleted (start t : Nat) (r : Rating) (d : Nat) :
    run start [rowDelete t, opinionWrite ⟨t, r, d⟩] = rowDelete t := by
  simp [run_eq, joinAll, join, rowDelete, opinionWrite, empty, joinReg, norm, after, Option.filter]

/-- Two opinions at one stamp: the clear wins, whichever device gave it and whichever came first. -/
theorem clear_wins_tie (t d e : Nat) (r : Rating) : pick (⟨t, r, d⟩ : Op) ⟨t, .clear, e⟩ = ⟨t, .clear, e⟩ ∨
    r = .clear := by
  cases r
  · left; simp [pick, le, key, lexLe]
  · left; simp [pick, le, key, lexLe]
  · right; rfl

/-- Two ratings at one stamp: the higher device id wins. -/
theorem device_breaks_tie (t d e : Nat) (r q : Rating) (hr : r ≠ .clear) (hq : q ≠ .clear) (h : d < e) :
    pick (⟨t, r, d⟩ : Op) ⟨t, q, e⟩ = ⟨t, q, e⟩ := by
  have hl : le (⟨t, r, d⟩ : Op) ⟨t, q, e⟩ = true := by
    cases r <;> cases q <;> first
      | exact absurd rfl hr
      | exact absurd rfl hq
      | (show lexLe [t, 0, d, _] [t, 0, e, _] = true; simp [lexLe, h])
  simp [pick, hl]

/-- A newer opinion wins over any older one, a clear included. -/
theorem newest_opinion_wins (o p : Op) (h : o.at_ < p.at_) : pick o p = p := by
  simp [pick, le, key, lexLe, h]

/-- The same for session fields. -/
theorem newest_edit_wins (s t : Sess) (h : s.editedAt < t.editedAt) : pick s t = t := by
  simp [pick, le, key, lexLe, h]

/-- What History and the counts see: a clear shows as no opinion. -/
def shownRating (c : Cell) : Option Rating :=
  match c.op with
  | some o => if o.rating = .clear then none else some o.rating
  | none => none

def shown (c : Cell) : Bool := c.sess.isSome || (shownRating c).isSome

-- ---------------------------------------------------------------------------
-- 3. Why the row keeps its delete stamp for good
-- ---------------------------------------------------------------------------

/-- The simpler row: one `deleted` flag and one `editedAt`; an opinion newer than the delete clears the flag. -/
structure FlagRow where
  deleted : Bool
  editedAt : Nat
  sess : Option Sess
  op : Option Op
  deriving DecidableEq, Repr

def flagMerge (a b : FlagRow) : FlagRow :=
  let op := joinReg a.op b.op
  let d := max (if a.deleted then a.editedAt else 0) (if b.deleted then b.editedAt else 0)
  if a.deleted || b.deleted then
    match op with
    | some o => if d < o.at_ then ⟨false, d, none, some o⟩ else ⟨true, d, none, none⟩
    | none => ⟨true, d, none, none⟩
  else ⟨false, max a.editedAt b.editedAt, joinReg a.sess b.sess, op⟩

def lateSess : Sess := ⟨50, 1, 40, 600, true, 0⟩
def fSess : FlagRow := ⟨false, 50, some lateSess, none⟩
def fDel : FlagRow := ⟨true, 100, none, none⟩
def fLike : FlagRow := ⟨false, 0, none, some ⟨200, .like, 2⟩⟩

/-- With the flag alone, delete, then like, then a late session upload brings the deleted session back ... -/
theorem flag_row_revives_session : (flagMerge (flagMerge fDel fLike) fSess).sess = some lateSess := by decide

/-- ... while another order keeps it deleted: two devices end up with different rows for good. -/
theorem flag_row_not_assoc : flagMerge (flagMerge fDel fLike) fSess ≠ flagMerge fDel (flagMerge fLike fSess) := by
  decide

/-- The kept stamp gives one answer in both orders: the like, no session. -/
example : run 10 [rowDelete 100, opinionWrite ⟨200, .like, 2⟩, sessionWrite lateSess] =
    run 10 [sessionWrite lateSess, opinionWrite ⟨200, .like, 2⟩, rowDelete 100] := by decide
example : (run 10 [rowDelete 100, opinionWrite ⟨200, .like, 2⟩, sessionWrite lateSess]).sess = none := by decide

/-- A tie left open (same `editedAt`, same device, other content; "keep mine") depends on the order. -/
def keepMine (a b : Sess) : Sess := if a.editedAt < b.editedAt then b else a

theorem open_tie_not_comm : ∃ a b : Sess, a.editedAt = b.editedAt ∧ a.dev = b.dev ∧ keepMine a b ≠ keepMine b a :=
  ⟨⟨5, 1, 10, 300, false, 0⟩, ⟨5, 1, 20, 600, false, 0⟩, rfl, rfl, by decide⟩

/-- `start` has to be the row's fixed one. If each upload shifted it again, stripping would depend on the order:
    here one device saw start 90 (covered by the Delete all at 95) and the other 100 (not covered). -/
example : (run 90 [deleteAll 95, sessionWrite lateSess]).sess ≠ (run 100 [deleteAll 95, sessionWrite lateSess]).sess := by
  decide

-- ---------------------------------------------------------------------------
-- 4. Server time
-- ---------------------------------------------------------------------------

/-- A device stamp in server time: `min(t, sentAt) + (now - sentAt)`, where `now` is the server's clock when the
    batch arrives and `sentAt` the device's when it left. Device readings are `Int`: a device clock can be anything. -/
def toServer (now sentAt t : Int) : Int := min t sentAt + (now - sentAt)

/-- "Capped at server now" follows from setting later events to `sentAt`: no second cap is needed. -/
theorem never_after_now (now sentAt t : Int) : toServer now sentAt t ≤ now := by unfold toServer; omega

/-- A clock that is wrong by the same amount when the event happens and when it is sent changes nothing. -/
theorem constant_skew_cancels (now sent t skew : Int) :
    toServer now (sent + skew) (t + skew) = toServer now sent t := by unfold toServer; omega

/-- What is left is the time the request took: an event at `t`, sent at `sent`, gets `t + delay`. -/
theorem shift_is_true_time_plus_delay (now sent t skew : Int) (h : t ≤ sent) :
    toServer now (sent + skew) (t + skew) = t + (now - sent) := by unfold toServer; omega

/-- One batch keeps its order (two events can meet at the cap, never swap). -/
theorem shift_mono (now sent a b : Int) (h : a ≤ b) : toServer now sent a ≤ toServer now sent b := by
  unfold toServer; omega

theorem shift_strict (now sent a b : Int) (h : a < b) (hb : b ≤ sent) :
    toServer now sent a < toServer now sent b := by unfold toServer; omega

/-- A line and a Delete all from two devices, each clock wrong by its own amount: the answer can only be wrong when
    the two are closer together than the difference between the two requests' delays. Survived though it should go: -/
theorem survives_only_within_delay (tl sl nl kl td sd nd kd : Int) (hl : tl ≤ sl) (hd : td ≤ sd)
    (h : ¬ toServer nl (sl + kl) (tl + kl) ≤ toServer nd (sd + kd) (td + kd)) :
    td - tl < (nl - sl) - (nd - sd) := by unfold toServer at h; omega

/-- ... and gone though it started after. -/
theorem lost_only_within_delay (tl sl nl kl td sd nd kd : Int) (hl : tl ≤ sl) (hd : td ≤ sd)
    (h : toServer nl (sl + kl) (tl + kl) ≤ toServer nd (sd + kd) (td + kd)) :
    tl - td ≤ (nd - sd) - (nl - sl) := by unfold toServer at h; omega

/-- The half that matters: a line started before the Delete all by more than its own request's delay never survives,
    whatever either device's clock says. -/
theorem no_line_survives_by_clock (tl sl nl kl td sd nd kd : Int) (hl : tl ≤ sl) (hd : td ≤ sd) (hnd : sd ≤ nd)
    (h : tl + (nl - sl) ≤ td) :
    toServer nl (sl + kl) (tl + kl) ≤ toServer nd (sd + kd) (td + kd) := by unfold toServer; omega

/-- A line and a Delete all in one request from one device: a line started no later than the delete is always
    covered, even when the clock jumped, because "covered" is `start ≤ deletedAt`. -/
theorem same_request_delete_covers (now sent tl td : Int) (h : tl ≤ td) :
    toServer now sent tl ≤ toServer now sent td := shift_mono now sent tl td h

/-- With `start < deletedAt` instead, two stamps set to `sentAt` meet and the line survives its own Delete all. -/
theorem strict_compare_lets_capped_line_live :
    ∃ now sent tl td : Int, tl < td ∧ ¬ toServer now sent tl < toServer now sent td :=
  ⟨1000, 100, 200, 300, by decide, by decide⟩

/-- The limit of the shift: a clock corrected between recording and sending. The line started at 1000 with the clock
    an hour fast (4600), history was deleted at 2000, the clock was put right, the line went out at 3000: it counts as
    started at 3000 and survives. `constant_skew_cancels` needs one skew for both readings. -/
theorem corrected_clock_survives : ¬ toServer 3000 3000 (1000 + 3600) ≤ 2000 := by decide

/-- An event after `sentAt` always means the clock went back, so the server can tell and refuse such a line for a
    viewer with a `deletedAt` instead of giving it today's date. (A smaller correction leaves no trace.) -/
theorem later_than_sent_means_clock_moved (t sent k1 k2 : Int) (h : t ≤ sent) (later : sent + k2 < t + k1) :
    k2 < k1 := by omega

/-- `sentAt` belongs to one attempt. A retry that keeps the first attempt's `sentAt` (200) and arrives at 1000 moves a
    line started at 100 to 900, past a Delete all at 500. Stamped again (990), it stays covered. -/
example : ¬ toServer 1000 200 100 ≤ 500 := by decide
example : toServer 1000 990 100 ≤ 500 := by decide

/-- A stamp in server time (100) is not a device stamp: shifted like one, from a device an hour behind, it becomes 3700. -/
example : toServer 5000 (5000 - 3600) 100 = 3700 := by decide

/-- So a time the server gave is sent as that, beside the device's own, and nothing is shifted: a new server only makes
    sure that it isn't in its future. No clock of the sender is in it, so none can spoil it. -/
def known (now srv : Int) : Int := min srv now

theorem known_stays (now srv : Int) (h : srv ≤ now) : known now srv = srv := by unfold known; omega

/-- Turned into the device's clock with one answer's clocks and back with another request's, it moves by whatever differs
    between the two. Here the app slept for an hour before it read the answer: a stamp of 1000 becomes 4600. -/
example : toServer 9000 9000 (1000 + ((5000 + 3600) - 5000)) = 4600 := by decide

/-- A line's own `start` is the recorder's reading: the id and the day come from it, so it is never rewritten. A phone
    whose clock is an hour fast starts a line at 1000 and reads 4600. Sent on as a device stamp by a tablet with a right
    clock, or by that phone once its clock is right, the line starts an hour late, after a Delete all of 2000 that
    covered it. The start the server gave it stays covered. -/
example : ¬ toServer 9000 9000 4600 ≤ 2000 ∧ known 9000 1000 ≤ 2000 := by decide

/-- Two writes of one device that go out in two requests can change places: the first request took longer (30 against 1),
    so a like at 100 is stamped 130 and the clear at 105 only 106. -/
example : ¬ toServer 131 101 100 < toServer 107 106 105 := by decide

/-- So a write says what it is newer than: `after`, the server's stamp of what it replaces. -/
def stampAfter (now sentAt t after : Int) : Int := max (toServer now sentAt t) (after + 1)

/-- Then it wins, whatever the clocks and the delays were. `after` isn't capped: the Worker's own clock may be some
    milliseconds behind the one that gave it. -/
theorem newer_write_wins (now sentAt t after : Int) : after < stampAfter now sentAt t after := by
  unfold stampAfter; omega

/-- It costs nothing where the shifted stamp was newer already. -/
theorem floor_only_when_needed (now sentAt t after : Int) (h : after < toServer now sentAt t) :
    stampAfter now sentAt t after = toServer now sentAt t := by unfold stampAfter; omega

/-- And it never dates a write later than its own request, but for that one step past what it replaces. -/
theorem floor_stays_near (now sentAt t after : Int) : stampAfter now sentAt t after ≤ max now (after + 1) := by
  unfold stampAfter toServer; omega

/-- A chain of writes, each made while the one before was on its way: with the stamp the server gave the last one as the
    floor of the next, they keep the order they were made in. A floor of a floor is enough when the middle one was never
    sent. -/
theorem chain_keeps_order (n1 s1 t1 n2 s2 t2 a : Int) :
    stampAfter n1 s1 t1 a < stampAfter n2 s2 t2 (stampAfter n1 s1 t1 a) ∧
    a < stampAfter n2 s2 t2 (a + 1) := by
  constructor
  · exact newer_write_wins ..
  · have := newer_write_wins n2 s2 t2 (a + 1); omega

/-- A row that was deleted and rated again goes out as one line, and the rating has to stay the newer of the two. Both
    stamps can meet at `sentAt` after the clock was set back, so the rating's floor is the delete's own time. -/
theorem rating_after_its_delete (now sentAt d o after : Int) :
    stampAfter now sentAt d after < stampAfter now sentAt o (stampAfter now sentAt d after) := newer_write_wins ..

example : toServer 1000 100 300 = toServer 1000 100 200 := by decide

/-- The first accepted start stays. A line sent again from a clock put back in between has `start > sentAt`, which proves
    nothing about a line the server already placed: only a line with no accepted start is taken as covered then. -/
def placed (wiped : Int) (first : Option Int) (now sentAt start : Int) : Int :=
  match first with
  | some f => f
  | none => if sentAt < start then min wiped (toServer now sentAt start) else toServer now sentAt start

theorem accepted_start_stays (wiped f now sentAt start : Int) : placed wiped (some f) now sentAt start = f := rfl

theorem set_back_clock_is_covered (wiped now sentAt start : Int) (h : sentAt < start) :
    placed wiped none now sentAt start ≤ wiped := by simp only [placed, h, ite_true]; omega

/-- The `serverStart` of two copies that meet. 0 (an opinion that never had a session) is none; else the server's, and of two
    lines that the server makes one the earlier. -/
def firstStart (pulled : Bool) (mine theirs : Nat) : Nat :=
  if theirs = 0 then mine else if mine = 0 || pulled then theirs else min mine theirs

/-- A rating without a session never takes a start away, on either side. -/
theorem no_start_takes_nothing (pulled : Bool) (s : Nat) : firstStart pulled s 0 = s ∧ firstStart pulled 0 s = s := by
  unfold firstStart; constructor
  · simp
  · by_cases h : s = 0 <;> simp [h]

theorem firstStart_comm (a b : Nat) : firstStart false a b = firstStart false b a := by
  unfold firstStart
  by_cases ha : a = 0 <;> by_cases hb : b = 0 <;> simp [ha, hb, Nat.min_comm]

/-- Taking the pulled one whatever it is would: the session's start is gone, and a late Delete all covers nothing. -/
example : firstStart true 500 0 = 500 ∧ (0 : Nat) ≠ 500 := by decide

/-- What a device compares with a pulled copy: only the parts the server hasn't accepted yet. `x` is a part it accepted, `s`
    the server's register right after, `t` whatever came later: the full join is the server's own copy. -/
theorem settled_takes_theirs [Keyed α] (x s t : Option α) (h : joinReg x s = s) :
    joinReg x (joinReg s t) = joinReg s t := by rw [← joinReg_assoc, h]

/-- A part it hasn't accepted has to be compared, or a newer write here is lost. -/
example : joinReg (some 5) (some 3) ≠ some (3 : Nat) := by decide

/-- And merging one server stamp with one device stamp picks the wrong edit: the older edit (server time 1000) beats
    this device's newer one (true time 2000, clock an hour behind). With the difference added the newer one wins. -/
example : ¬ (1000 : Int) < 2000 - 3600 := by decide
example : (1000 : Int) < (2000 - 3600) + 3600 := by decide

/-- That difference comes from one request, so between two copies of this device's own it decides nothing: its write that
    is still waiting (105, stamped 106 by a quick request) is newer than its own that a slow one got to the server (130).
    The pulled copy names its writer, so the waiting one gets the pulled stamp as its floor. -/
example : ¬ (130 : Int) < 105 + 1 ∧ (130 : Int) < stampAfter 107 106 105 130 := by decide

/-- What a device compares a waiting write by: its own stamp plus the difference it measured, or its floor if that is later. -/
def guess (t skew after : Int) : Int := max (t + skew) (after + 1)

/-- Two devices could keep different rows for good: this one takes its write (100, difference 40) for newer than a pulled one
    of another device (130), and the Worker stamps it 106. -/
example : ¬ guess 100 40 0 < 130 ∧ stampAfter 107 106 105 0 < 130 := by decide

/-- So a waiting write that isn't before the pulled one gets it as its floor, and the Worker agrees with the device. -/
theorem winner_here_wins_there (now sentAt t after theirs : Int) :
    theirs < stampAfter now sentAt t (max after theirs) := by unfold stampAfter; omega

/-- That floor changes nothing about what the write beats on the device: it still isn't before anything it wasn't before,
    and a tie with that pulled write is now won. -/
theorem floor_keeps_guess (t skew after theirs : Int) (h : theirs < guess t skew after) :
    guess t skew (max after theirs) = guess t skew after := by unfold guess at *; omega

theorem floor_wins_tie (t skew after : Int) :
    guess t skew after < guess t skew (max after (guess t skew after)) := by unfold guess; omega

-- ---------------------------------------------------------------------------
-- 5. Delete all
-- ---------------------------------------------------------------------------

/-- A rating at `t`, whose slow upload (sent `s1`, heard `n1`) was on its way at the press `p`, can get a later time than the
    Delete all (sent `s2`, heard `n2`): 0 → 9000 against 1000 → 1100. -/
example : ¬ toServer 9000 0 0 ≤ toServer 9200 9100 1000 := by decide

/-- A second Delete all, at the time that rating got, takes it. The later of the two counts, so the first one loses
    nothing. -/
theorem second_delete_takes_it (n1 s1 t first : Int) : toServer n1 s1 t ≤ max first (toServer n1 s1 t) := by omega

/-- A Delete all made at `td` with no connection: applied here at once (`deleteAll` on this device's clock) and
    queued with its device time. When it is sent, the server gets the delete's own time plus the delay, not the time
    sync came back. -/
def sendQueuedDelete (now sentAt : Int) (queuedAt : Int) : Int := toServer now sentAt queuedAt

theorem offline_delete_keeps_its_time (td sd nd kd : Int) (h : td ≤ sd) :
    sendQueuedDelete nd (sd + kd) (td + kd) = td + (nd - sd) := shift_is_true_time_plus_delay nd sd td kd h

/-- It reaches every device: once any of them has merged it, no line started by then is left, whether that line was
    there first or comes later. -/
theorem offline_delete_reaches (start d : Nat) (before later : List Cell) (h : start ≤ d) :
    (run start (before ++ deleteAll d :: later)).sess = none :=
  wiped_final start d _ (by simp) h

/-- A line started after it stays. -/
theorem later_line_stays (start d : Nat) (s : Sess) (h : d < start) :
    (run start [deleteAll d, sessionWrite s]).sess = some s := by
  simp [run_eq, joinAll, join, deleteAll, sessionWrite, empty, joinReg, norm, after, h]

/-- An opinion given after the Delete all on a line started before it stays as opinion-only: the line's session is
    refused, not the whole write (watching at 40, Delete all at 95 on another device, liked at 120). -/
theorem opinion_after_wipe_stays (start d : Nat) (s : Sess) (o : Op) (h1 : start ≤ d) (h2 : d < o.at_) :
    run start [deleteAll d, { sessionWrite s with op := some o }] = { deleteAll d with op := some o } := by
  have hn : ¬ d < start := by omega
  simp [run_eq, joinAll, join, deleteAll, sessionWrite, empty, joinReg, norm, after, hn, h2, Option.filter]

/-- After the 120-day prune the server is empty. A device that keeps its own copy of the marker brings it back: what
    the new server holds is exactly the device's row, so nothing covered comes back. -/
theorem pruned_server_relearns (start : Nat) (c : Cell) : run start [norm start c] = norm start c := by
  rw [run_eq]; simp [joinAll, empty_join, norm_idem]

theorem device_marker_blocks_old_lines (start d : Nat) (ws : List Cell) (h : deleteAll d ∈ ws) (hs : start ≤ d) :
    (run start [run start ws]).sess = none := by
  rw [run_eq start ws, pruned_server_relearns, ← run_eq]; exact wiped_final start d ws h hs

/-- The gap: a device that never pulled the marker before the prune brings its old lines back, until a device that
    knows the marker syncs. -/
example : (run 40 [sessionWrite lateSess]).sess = some lateSess ∧
    (run 40 [sessionWrite lateSess, deleteAll 95]).sess = none := by decide

-- ---------------------------------------------------------------------------
-- 6. Pulls by accept order, merges by edit time
-- ---------------------------------------------------------------------------

/-- The server's rows with the change number each was last changed at. -/
structure Server where
  row : Nat → Cell
  seq : Nat → Nat
  last : Nat

/-- Accepting a write: merged by edit time; the row gets the next number. -/
def accept (s : Server) (id : Nat) (w : Cell) : Server :=
  { row := fun i => if i = id then join (s.row i) w else s.row i
    seq := fun i => if i = id then s.last + 1 else s.seq i
    last := s.last + 1 }

structure Client where
  row : Nat → Cell
  cursor : Nat

/-- One page: every row changed after the cursor, up to number `upTo`. -/
def pull (s : Server) (c : Client) (upTo : Nat) : Client :=
  { row := fun i => if c.cursor < s.seq i ∧ s.seq i ≤ upTo then join (c.row i) (s.row i) else c.row i
    cursor := max c.cursor upTo }

/-- Everything up to the cursor is already in the device's rows. -/
def CaughtUp (s : Server) (c : Client) : Prop :=
  ∀ i, s.seq i ≤ c.cursor → join (c.row i) (s.row i) = c.row i

theorem accept_keeps (s : Server) (c : Client) (id : Nat) (w : Cell) (hc : c.cursor ≤ s.last) (h : CaughtUp s c) :
    CaughtUp (accept s id w) c := by
  intro i hi
  by_cases e : i = id
  · simp only [accept, e, ite_true] at hi; omega
  · simp only [accept, e, ite_false] at hi ⊢; exact h i hi

theorem pull_keeps (s : Server) (c : Client) (upTo : Nat) (h : CaughtUp s c) : CaughtUp s (pull s c upTo) := by
  intro i hi
  simp only [pull] at hi ⊢
  by_cases hin : c.cursor < s.seq i ∧ s.seq i ≤ upTo
  · simp only [hin, and_self, ite_true]; rw [join_assoc, join_idem]
  · simp only [hin, ite_false]; exact h i (by omega)

/-- Pulled to the last number, page by page or at once, with writes accepted in between: the device misses nothing. -/
theorem pull_misses_nothing (s : Server) (c : Client) (h : CaughtUp s c) (hs : ∀ i, s.seq i ≤ s.last) (i : Nat) :
    join ((pull s c s.last).row i) (s.row i) = (pull s c s.last).row i :=
  pull_keeps s c s.last h i (Nat.le_trans (hs i) (Nat.le_max_right _ _))

/-- Accept order never decides a merge: an old edit accepted last changes nothing about the newer one. -/
theorem late_old_edit_loses (start : Nat) (s t : Sess) (h : s.editedAt < t.editedAt) (ha : after none start = true) :
    (run start [sessionWrite t, sessionWrite s]).sess = some t := by
  rw [step_order]
  simp [run_eq, joinAll, join, sessionWrite, empty, joinReg, norm, ha, newest_edit_wins s t h]
where
  step_order : run start [sessionWrite t, sessionWrite s] = run start [sessionWrite s, sessionWrite t] :=
    converges start _ _ fun w => by simp [or_comm]

-- ---------------------------------------------------------------------------
-- 7. Recorder: ticks -> sessions -> lines (times in seconds)
-- ---------------------------------------------------------------------------

def minPlay : Nat := 300
def retryGap : Nat := 600

/-- One progress report. `viewer` is who the playback started for (`pending.viewer`), `secs` what was played since
    the last report. -/
structure Tick where
  at_ : Nat
  viewer : Nat
  video : Nat
  secs : Nat
  finished : Bool
  deriving DecidableEq, Repr

structure Session where
  viewer : Nat
  video : Nat
  start : Nat
  last : Nat
  secs : Nat
  finished : Bool
  deriving DecidableEq, Repr

structure Rec where
  on : Bool                  -- the Watch stats switch
  live : Option Session
  done : List Session
  deriving DecidableEq, Repr

/-- Same viewer, same video, within 10 minutes of the last report: a retry, a quality switch, a WebView restart. -/
def joins (o : Session) (t : Tick) : Bool :=
  o.viewer == t.viewer && o.video == t.video && decide (t.at_ ≤ o.last + retryGap)

def extend (o : Session) (t : Tick) : Session :=
  { o with last := max o.last t.at_, secs := o.secs + t.secs, finished := o.finished || t.finished }

def fresh (t : Tick) : Session := ⟨t.viewer, t.video, t.at_, t.at_, t.secs, t.finished⟩

def feed (r : Rec) (t : Tick) : Rec :=
  if r.on then
    match r.live with
    | none => { r with live := some (fresh t) }
    | some o => if joins o t then { r with live := some (extend o t) } else { r with live := some (fresh t), done := o :: r.done }
  else r

def sessions (r : Rec) : List Session := r.live.toList ++ r.done

/-- A session is a line once 5 minutes were played. -/
def lines (r : Rec) : List Session := (sessions r).filter fun o => decide (minPlay ≤ o.secs)

theorem line_iff_five_minutes (r : Rec) (o : Session) : o ∈ lines r ↔ o ∈ sessions r ∧ minPlay ≤ o.secs := by
  simp [lines]

/-- Every report within 10 minutes of the one before. -/
def chained : Session → List Tick → Prop
  | _, [] => True
  | o, t :: ts => joins o t = true ∧ chained (extend o t) ts

/-- However many retries: one session, the same start (so the same line id), the same viewer, the time added up. -/
theorem retries_are_one_session (d : List Session) : ∀ (ts : List Tick) (o : Session), chained o ts →
    ∃ o', ts.foldl feed ⟨true, some o, d⟩ = ⟨true, some o', d⟩ ∧ o'.start = o.start ∧ o'.viewer = o.viewer ∧
      o'.video = o.video ∧ o'.secs = o.secs + (ts.map Tick.secs).sum
  | [], o, _ => ⟨o, rfl, rfl, rfl, rfl, by simp⟩
  | t :: ts, o, h => by
    obtain ⟨o', e, h1, h2, h3, h4⟩ := retries_are_one_session d ts (extend o t) h.2
    refine ⟨o', ?_, h1, h2, h3, ?_⟩
    · simpa [feed, h.1] using e
    · rw [h4]; simp [extend]; omega

/-- Two short tries of 3 minutes, 5 minutes apart: one line. 11 minutes apart: none. -/
example : (lines ([⟨100, 1, 7, 180, false⟩, ⟨400, 1, 7, 180, false⟩].foldl feed ⟨true, none, []⟩)).length = 1 := by decide
example : lines ([⟨100, 1, 7, 180, false⟩, ⟨761, 1, 7, 180, false⟩].foldl feed ⟨true, none, []⟩) = [] := by decide

def playedBy (v k : Nat) (r : Rec) : Nat :=
  (((sessions r).filter fun o => o.viewer == v && o.video == k).map Session.secs).sum

/-- Every second goes to exactly the viewer and video it was played for: none lost, none twice, and who is the
    current viewer when it is saved plays no part. -/
theorem seconds_conserved (v k : Nat) (r : Rec) (t : Tick) (h : r.on = true) :
    playedBy v k (feed r t) = playedBy v k r + (if t.viewer = v ∧ t.video = k then t.secs else 0) := by
  obtain ⟨on, live, done⟩ := r
  simp only at h
  subst h
  cases live with
  | none =>
    simp only [feed, playedBy, sessions, Option.toList, List.nil_append, List.cons_append, List.filter_cons, fresh,
      ite_true, Bool.and_eq_true, beq_iff_eq]
    split <;> simp <;> omega
  | some o =>
    cases hj : joins o t with
    | true =>
      have hj' := hj
      simp only [joins, Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq] at hj'
      simp only [feed, hj, playedBy, sessions, Option.toList, List.nil_append, List.cons_append, List.filter_cons,
        extend, ite_true, Bool.and_eq_true, beq_iff_eq, ← hj'.1.1, ← hj'.1.2]
      split <;> simp <;> omega
    | false =>
      simp only [feed, hj, playedBy, sessions, Option.toList, List.nil_append, List.cons_append, List.filter_cons,
        fresh, ite_true, Bool.and_eq_true, beq_iff_eq, Bool.false_eq_true, ite_false]
      split <;> split <;> simp <;> omega

/-- Turning the switch off closes the open session: what was played while it was on stays (a line if 5 minutes). -/
def turnOff (r : Rec) : Rec := { on := false, live := none, done := sessions r }

theorem turn_off_keeps_lines (r : Rec) : lines (turnOff r) = lines r := by
  simp [lines, turnOff, sessions]

/-- While it is off nothing is recorded, whatever plays. -/
theorem off_records_nothing (r : Rec) (h : r.on = false) (ts : List Tick) : ts.foldl feed r = r := by
  induction ts with
  | nil => rfl
  | cons t ts ih => simp only [List.foldl_cons]; rw [show feed r t = r by simp [feed, h]]; exact ih

/-- A recorder that pulls a tombstone for its open line goes on under a new id. The id is built from the start, so
    the new start must differ from the deleted one. -/
def restartAfterDelete (o : Session) (now : Nat) : Session :=
  { o with start := max now (o.start + 1), last := max now (o.start + 1), secs := 0, finished := false }

theorem restart_has_new_id (o : Session) (now : Nat) : (restartAfterDelete o now).start ≠ o.start := by
  simp only [restartAfterDelete]; omega

/-! What one report of the native player adds (`playedSince` in `vera/bridge/playback/diary.js`, in milliseconds). `passed`:
    since the last report, `moved`: how far the place went on, 0 when it went back. -/

def tickGap : Nat := 15000

/-- A gap of 15 s and more is a phone that slept: only a TV can have played on meanwhile, and its place says how long. A
    report of a pause comes some time after it, and there the place says it too. -/
def playedSince (passed moved : Nat) (paused cast : Bool) : Nat :=
  if tickGap ≤ passed then (if cast then min passed moved else 0) else if paused then min passed moved else passed

/-- Never more than the time that passed, whatever is skipped to. -/
theorem never_more_than_passed (p m : Nat) (paused cast : Bool) : playedSince p m paused cast ≤ p := by
  unfold playedSince; split <;> split <;> omega

example : playedSince 5000 5000 false false = 5000 ∧ playedSince 5000 3600000 true false = 5000 ∧
    playedSince 600000 600000 false false = 0 ∧ playedSince 600000 590000 false true = 590000 ∧
    playedSince 600000 0 true true = 0 := by decide

/-- The close: the page counted `page`, the player itself `player` (0 when it doesn't say, or played on a TV). The recorder
    adds what the player has more. -/
def atClose (page player : Nat) : Nat := page + (player - page)

/-- So a page that slept or restarted loses nothing, and nothing counts twice. -/
theorem close_takes_the_longer (page player : Nat) : atClose page player = max page player := by
  unfold atClose; omega

theorem close_within_the_time (page player time : Nat) (h : page ≤ time) (h' : player ≤ time) : atClose page player ≤ time := by
  rw [close_takes_the_longer]; omega

-- ---------------------------------------------------------------------------
-- 8. Finished, gave up, dropped
-- ---------------------------------------------------------------------------

/-- `veraFinished` (`playback-session.js`), in whole milliseconds. -/
def finishedAt (t dur : Nat) (ended error : Bool) (credits : List Nat) : Bool :=
  if error then false
  else if ended then true
  else if dur = 0 ∨ t = 0 then false
  else if 9 * dur ≤ 10 * t then true
  else credits.any fun c => decide (3 * dur < 5 * c) && decide (c + 5000 ≤ dur) && decide (dur < 2 * t) &&
    decide (c ≤ t + min 10000 (dur / 50))

theorem error_never_finishes (t dur : Nat) (e : Bool) (cs : List Nat) : finishedAt t dur e true cs = false := rfl

theorem ninety_percent_finishes (t dur : Nat) (e : Bool) (cs : List Nat) (hd : 0 < dur) (h : 9 * dur ≤ 10 * t) :
    finishedAt t dur e false cs = true := by
  have : ¬ (dur = 0 ∨ t = 0) := by omega
  cases e <;> simp [finishedAt, this, h]

/-- Without the player's own "ended", nothing counts as finished before half way, whatever the credits marks say. -/
theorem finished_past_half (t dur : Nat) (cs : List Nat) (h : finishedAt t dur false false cs = true) :
    dur < 2 * t := by
  unfold finishedAt at h
  simp only [Bool.false_eq_true, ite_false] at h
  split at h
  · cases h
  · split at h
    · omega
    · simp only [List.any_eq_true, Bool.and_eq_true, decide_eq_true_eq] at h
      obtain ⟨_, _, h, _⟩ := h
      exact h.2

/-- A line as the page reads it. A film's video is its title. -/
structure Line where
  viewer : Nat
  title : Nat
  video : Nat
  start : Nat
  stop : Nat
  secs : Nat
  finished : Bool
  deriving DecidableEq, Repr

instance : Keyed Line where
  key l := [l.start, l.stop, l.secs, l.finished.toNat, l.viewer, l.title, l.video]
  inj a b h := by
    obtain ⟨v1, t1, k1, a1, b1, c1, f1⟩ := a
    obtain ⟨v2, t2, k2, a2, b2, c2, f2⟩ := b
    simp only [List.cons.injEq, and_true] at h
    obtain ⟨h1, h2, h3, h4, h5, h6, h7⟩ := h
    subst h1 h2 h3 h5 h6 h7
    cases f1 <;> cases f2 <;> simp at h4 ⊢

def week : Nat := 7 * 86400
def month : Nat := 30 * 86400

def resumes (l m : Line) : Bool :=
  m.viewer == l.viewer && m.video == l.video && decide (l.start < m.start) && decide (m.start ≤ l.stop + week)

/-- Worked out when the page is read, never stored. -/
def gaveUp (now : Nat) (ls : List Line) (l : Line) : Bool :=
  !l.finished && decide (l.stop + week < now) && !ls.any (resumes l)

theorem finished_never_gave_up (now : Nat) (ls : List Line) (l : Line) (h : l.finished = true) :
    gaveUp now ls l = false := by simp [gaveUp, h]

theorem not_gave_up_for_a_week (now : Nat) (ls : List Line) (l : Line) (h : now ≤ l.stop + week) :
    gaveUp now ls l = false := by
  have : ¬ l.stop + week < now := by omega
  simp [gaveUp, this]

/-- A line that resumes it, however late it is uploaded and wherever it lands in the list, takes "gave up" back. -/
theorem resumed_never_gave_up (now : Nat) (ls : List Line) (l m : Line) (hm : m ∈ ls) (h : resumes l m = true) :
    gaveUp now ls l = false := by
  have : ls.any (resumes l) = true := List.any_eq_true.mpr ⟨m, hm, h⟩
  simp [gaveUp, this]

/-- With no new lines it stays given up. -/
theorem gave_up_stays (now later : Nat) (ls : List Line) (l : Line) (h : now ≤ later) (hg : gaveUp now ls l = true) :
    gaveUp later ls l = true := by
  simp only [gaveUp, Bool.and_eq_true, decide_eq_true_eq] at *
  exact ⟨⟨hg.1.1, by omega⟩, hg.2⟩

def latest (ls : List Line) : Option Line := ls.foldl (fun a l => joinReg a (some l)) none

/-- Lines arriving in another order give the same latest line. -/
theorem latest_any_order {xs ys : List Line} (h : xs.Perm ys) : latest xs = latest ys := by
  unfold latest
  apply h.foldl_eq'
  intro x _ y _ z
  rw [joinReg_assoc, joinReg_comm (some x), ← joinReg_assoc]

/-- The rule as written: the film's latest line gave up. `ls`: one viewer's lines of one film. -/
def filmDroppedByLatest (now : Nat) (ls : List Line) : Bool :=
  match latest ls with
  | some l => gaveUp now ls l
  | none => false

/-- And never one that was watched to the end before, here or before the diary. `seen`: the videos of its finished
    imports, also of those that a real line covers and that count nowhere else. -/
def filmDropped (now : Nat) (seen : List Nat) (ls : List Line) : Bool :=
  filmDroppedByLatest now ls && !ls.any (·.finished) && !ls.any fun l => seen.contains l.video

def seenFilm : Line := ⟨1, 5, 5, 1000, 8000, 7000, true⟩
def sampledAgain : Line := ⟨1, 5, 5, 900000, 900400, 400, false⟩

/-- As written, a film watched to the end and later sampled again for 6 minutes is listed as dropped. -/
example : filmDroppedByLatest 9000000 [seenFilm, sampledAgain] = true := by decide

theorem finished_film_never_dropped (now : Nat) (seen : List Nat) (ls : List Line) (l : Line) (hl : l ∈ ls)
    (h : l.finished = true) : filmDropped now seen ls = false := by
  have : ls.any (·.finished) = true := List.any_eq_true.mpr ⟨l, hl, h⟩
  simp [filmDropped, this]

/-- Finished before the diary and only sampled in it: the sample covers the import, and still it isn't dropped. -/
theorem imported_film_never_dropped (now : Nat) (seen : List Nat) (ls : List Line) (l : Line) (hl : l ∈ ls)
    (h : l.video ∈ seen) : filmDropped now seen ls = false := by
  have : (ls.any fun l => seen.contains l.video) = true := List.any_eq_true.mpr ⟨l, hl, by simpa using h⟩
  simp only [filmDropped, this, Bool.not_true, Bool.and_false]

example : filmDropped 9000000 [] [sampledAgain] = true ∧ filmDropped 9000000 [5] [sampledAgain] = false := by decide

/-- An episode and when it aired. -/
abbrev Ep := Nat × Nat

def unwatched (seen : List Nat) (ls : List Line) (e : Ep) : Bool :=
  !seen.contains e.1 && !ls.any fun l => l.video == e.1 && l.finished

/-- Shows as written: an aired episode not watched, and no line for 30 days. `ls`: one viewer's lines of one show. -/
def showDroppedByAired (now : Nat) (eps : List Ep) (seen : List Nat) (ls : List Line) : Bool :=
  !ls.isEmpty && ls.all (fun l => decide (l.stop + month ≤ now)) &&
    eps.any fun e => decide (e.2 ≤ now) && unwatched seen ls e

/-- Only an episode that has been out for 30 days counts. -/
def showDropped (now : Nat) (eps : List Ep) (seen : List Nat) (ls : List Line) : Bool :=
  !ls.isEmpty && ls.all (fun l => decide (l.stop + month ≤ now)) &&
    eps.any fun e => decide (e.2 + month ≤ now) && unwatched seen ls e

/-- As written, a caught-up viewer "drops" the show the second a new season airs. -/
example : showDroppedByAired 40000000 [(1, 100), (2, 40000000)] [] [⟨1, 9, 1, 1000, 4000, 2900, true⟩] = true := by decide
example : showDropped 40000000 [(1, 100), (2, 40000000)] [] [⟨1, 9, 1, 1000, 4000, 2900, true⟩] = false := by decide

/-- Both episodes were seen before the diary and the first is begun again: its line covers that import. Without the
    covered import the show has an episode left. -/
example : showDropped 40000000 [(1, 100), (2, 100)] [2] [⟨1, 9, 1, 1000, 1400, 400, false⟩] = true ∧
    showDropped 40000000 [(1, 100), (2, 100)] [1, 2] [⟨1, 9, 1, 1000, 1400, 400, false⟩] = false := by decide

/-- The app only has how many episodes came out, not which. A special (5) isn't one of them, so counted as watched it hides
    the episode that is left. -/
example : let ls : List Line := [⟨1, 9, 1, 1000, 1400, 400, true⟩, ⟨2, 9, 5, 1000, 1400, 400, true⟩]
    showDropped 40000000 [(1, 100), (2, 100)] [] ls = true ∧ ¬ ls.length < 2 ∧ (ls.filter (·.video ≠ 5)).length < 2 := by decide

theorem recent_line_not_dropped (now : Nat) (eps : List Ep) (seen : List Nat) (ls : List Line) (l : Line) (hl : l ∈ ls)
    (h : now < l.stop + month) : showDropped now eps seen ls = false := by
  have : ls.all (fun l => decide (l.stop + month ≤ now)) = false := by
    rw [List.all_eq_false]; exact ⟨l, hl, by simp; omega⟩
  simp [showDropped, this]

/-- Caught up on everything that aired more than 30 days ago: not dropped. -/
theorem caught_up_not_dropped (now : Nat) (eps : List Ep) (seen : List Nat) (ls : List Line)
    (h : ∀ e ∈ eps, e.2 + month ≤ now → unwatched seen ls e = false) : showDropped now eps seen ls = false := by
  have : (eps.any fun e => decide (e.2 + month ≤ now) && unwatched seen ls e) = false := by
    rw [List.any_eq_false]
    intro e he
    by_cases hm : e.2 + month ≤ now
    · simp [h e he hm]
    · simp [hm]
  simp [showDropped, this]

theorem dropped_implies_as_written (now : Nat) (eps : List Ep) (seen : List Nat) (ls : List Line)
    (h : showDropped now eps seen ls = true) : showDroppedByAired now eps seen ls = true := by
  simp only [showDropped, showDroppedByAired, Bool.and_eq_true, List.any_eq_true, decide_eq_true_eq] at *
  obtain ⟨h1, e, he, h2, h3⟩ := h
  exact ⟨h1, e, he, by omega, h3⟩

-- ---------------------------------------------------------------------------
-- 9. Opinions
-- ---------------------------------------------------------------------------

/-- What an opinion shows: a clear and "never rated" look the same. -/
def reveal : Option Op → Option Rating
  | some o => if o.rating = .clear then none else some o.rating
  | none => none

def titleOpinion (ops : List Op) : Option Op := ops.foldl (fun a o => joinReg a (some o)) none

/-- The listener. `prev` is the TITLE's newest opinion over all its lines, clears included; `rating` is what
    `titleRating` returned (never worked out from the kind). `none`: nothing to write. -/
def note (prev : Option Op) (stamp dev : Nat) (rating : Rating) : Option Op :=
  if reveal prev = reveal (some ⟨stamp, rating, dev⟩) then none
  else match prev with
    | none => some ⟨stamp, rating, dev⟩
    | some p => some ⟨max stamp (p.at_ + 1), rating, dev⟩

/-- A clear over nothing, a second like over a like: nothing is written. -/
theorem unchanged_writes_nothing (prev : Option Op) (stamp dev : Nat) (r : Rating)
    (h : reveal prev = reveal (some ⟨0, r, 0⟩)) : note prev stamp dev r = none := by
  have : reveal (some ⟨stamp, r, dev⟩) = reveal (some ⟨0, r, 0⟩) := rfl
  simp [note, h, this]

theorem titleOpinion_append (ops : List Op) (o : Op) :
    titleOpinion (ops ++ [o]) = joinReg (titleOpinion ops) (some o) := by simp [titleOpinion]

theorem titleOpinion_any_order {xs ys : List Op} (h : xs.Perm ys) : titleOpinion xs = titleOpinion ys := by
  unfold titleOpinion
  apply h.foldl_eq'
  intro x _ y _ z
  rw [joinReg_assoc, joinReg_comm (some x), ← joinReg_assoc]

/-- After the listener ran, the title shows exactly the rating just given, however slow this device's clock is. -/
theorem last_choice_shows (ops : List Op) (stamp dev : Nat) (r : Rating) :
    reveal (titleOpinion (ops ++ (note (titleOpinion ops) stamp dev r).toList)) = reveal (some ⟨stamp, r, dev⟩) := by
  unfold note
  split
  · rename_i h; simpa using h
  · cases hp : titleOpinion ops with
    | none => simp only [Option.toList]; rw [titleOpinion_append, hp]; rfl
    | some p =>
      simp only [Option.toList]
      rw [titleOpinion_append, hp]
      simp only [joinReg]
      rw [newest_opinion_wins p _ (by simp only; omega)]
      rfl

/-- `prev` has to be the title's, not the line's: with the line's own (none here) a dislike from a slow clock (400)
    loses to the like another line holds (500). -/
example : reveal (titleOpinion ([⟨500, .like, 1⟩] ++ (note none 400 1 .dislike).toList)) = some .like := by decide

/-- A clear is a write with a stamp, never an erased field: erasing it lets the older like on another line show. -/
example : reveal (titleOpinion [⟨10, .dislike, 1⟩, ⟨20, .like, 1⟩, ⟨30, .clear, 1⟩]) = none := by decide
example : reveal (titleOpinion [⟨10, .dislike, 1⟩, ⟨20, .like, 1⟩]) = some .like := by decide

/-- Later than everything the row holds: its opinion, its delete and the viewer's Delete all. -/
def stampFor (c : Cell) (now : Nat) : Nat :=
  max now (max ((c.op.map Op.at_).getD 0) (max (c.del.getD 0) (c.wiped.getD 0)) + 1)

/-- Moving an opinion to another row (a line, or `opinion:titleId`, itself maybe a tombstone) lands when it is stamped
    with `stampFor` that row. -/
theorem moved_opinion_lands (start : Nat) (c : Cell) (r : Rating) (dev now : Nat) :
    (step start c (opinionWrite ⟨stampFor c now, r, dev⟩)).op = some ⟨stampFor c now, r, dev⟩ := by
  obtain ⟨s, o, d, w⟩ := c
  have hd : after d (stampFor ⟨s, o, d, w⟩ now) = true := by
    cases d with
    | none => rfl
    | some x => exact decide_eq_true (by simp only [stampFor, Option.getD_some]; omega)
  have hw : after w (stampFor ⟨s, o, d, w⟩ now) = true := by
    cases w with
    | none => rfl
    | some x => exact decide_eq_true (by simp only [stampFor, Option.getD_some]; omega)
  have ho : joinReg o (some (⟨stampFor ⟨s, o, d, w⟩ now, r, dev⟩ : Op)) =
      some ⟨stampFor ⟨s, o, d, w⟩ now, r, dev⟩ := by
    cases o with
    | none => rfl
    | some p =>
      simp only [joinReg]
      rw [newest_opinion_wins p _ (by simp [stampFor]; omega)]
  simp [step, norm, join, opinionWrite, empty, joinReg_none, ho, Option.filter, hd, hw]

/-- With its old stamp it is lost when the `opinion:` row was deleted since. -/
example : (run 0 [rowDelete 60, opinionWrite ⟨50, .like, 1⟩]).op = none := by decide

/-- What moving can't get right: the tablet disliked at 100; the phone, not knowing, deleted that line at 200 and moved
    the like it saw. The like wins on every device, though the dislike was the person's last word. -/
example :
    let line := run 10 [opinionWrite ⟨50, .like, 1⟩, opinionWrite ⟨100, .dislike, 2⟩, rowDelete 200]
    let previous := run 5 [opinionWrite ⟨201, .like, 1⟩]
    reveal (joinReg line.op previous.op) = some .like := by decide

/-- One `opinion:titleId` row per title, joined to its lines when read, has nothing to move: the line's delete is
    another row's, and the dislike stays. -/
example :
    let titleRow := run 0 [opinionWrite ⟨50, .like, 1⟩, opinionWrite ⟨100, .dislike, 2⟩]
    let line := run 10 [sessionWrite lateSess, rowDelete 200]
    reveal (joinReg line.op titleRow.op) = some .dislike := by decide

/-- The first-launch copy of old likes is an opinion write with its own old stamp: a Delete all since covers it, and
    any opinion given since wins over it. -/
theorem copied_opinion_respects_delete (start d : Nat) (o : Op) (ws : List Cell) (hd : deleteAll d ∈ ws)
    (h : o.at_ ≤ d) : (run start (opinionWrite o :: ws)).op ≠ some o := by
  intro he
  have := (no_old_opinion start _ o he).2 d (List.mem_cons_of_mem _ hd)
  omega

/-- "You changed your mind": the likes and dislikes of one title, oldest first. A clear says nothing, and the same opinion
    in a row counts once: every rating is saved on the title and on its latest line, with one stamp. -/
def turns (rs : List Rating) : List Rating :=
  (rs.filter fun r => decide (r ≠ .clear)).foldr (fun r out => if out.head? = some r then out else r :: out) []

theorem saved_twice_is_no_change (xs ys : List Rating) (r : Rating) :
    turns (xs ++ r :: r :: ys) = turns (xs ++ r :: ys) := by
  unfold turns
  simp only [List.filter_append, List.foldr_append]
  congr 1
  by_cases h : r = .clear
  · simp [h]
  · simp only [List.filter_cons, h, ne_eq, not_false_eq_true, decide_true, ite_true, List.foldr_cons]
    split <;> simp_all

theorem clear_is_no_change (xs ys : List Rating) : turns (xs ++ .clear :: ys) = turns (xs ++ ys) := by
  simp [turns, List.filter_append]

example : turns [.like, .like, .clear, .like] = [.like] := by decide
example : turns [.dislike, .dislike, .clear, .like, .like] = [.dislike, .like] := by decide

-- ---------------------------------------------------------------------------
-- 10. Overlap: one video at one time is counted once
-- ---------------------------------------------------------------------------

/-- One line's time. `secs` can be less than the length (pauses). -/
structure Span where
  start : Nat
  stop : Nat
  secs : Nat
  deriving DecidableEq, Repr

instance : Keyed Span where
  key s := [s.start, s.stop, s.secs]
  inj a b h := by cases a; cases b; simp at h ⊢; exact h

def valid (s : Span) : Prop := s.start < s.stop ∧ s.secs ≤ s.stop - s.start

/-- Overlap isn't transitive (A meets B, B meets C, A doesn't meet C), so merging pairs as they come depends on the
    order. Sorting first and sweeping once doesn't. -/
def overlaps (a b : Span) : Bool := decide (a.start < b.stop) && decide (b.start < a.stop)
example : overlaps ⟨0, 10, 10⟩ ⟨9, 20, 11⟩ = true ∧ overlaps ⟨9, 20, 11⟩ ⟨19, 30, 11⟩ = true ∧
    overlaps ⟨0, 10, 10⟩ ⟨19, 30, 11⟩ = false := by decide

def ins (a : Span) : List Span → List Span
  | [] => [a]
  | x :: xs => if le a x then a :: x :: xs else x :: ins a xs

def sort (l : List Span) : List Span := l.foldr ins []

/-- `total` / `plays`: groups closed so far. `first`, `stop`, `secs`: the open group. -/
structure Sweep where
  total : Nat
  plays : Nat
  first : Nat
  stop : Nat
  secs : Nat
  deriving DecidableEq, Repr

/-- A line that starts before the open group ends joins it. It adds only the time it played outside the part already
    covered; the group is never shorter than its longest line. -/
def addSpan (g : Sweep) (s : Span) : Sweep :=
  if s.start < g.stop then
    { g with stop := max g.stop s.stop
             secs := max (g.secs + (s.secs - (min g.stop s.stop - s.start))) s.secs }
  else ⟨g.total + g.secs, g.plays + 1, s.start, s.stop, s.secs⟩

def sweep (l : List Span) : Sweep := l.foldl addSpan ⟨0, 0, 0, 0, 0⟩
def counted (l : List Span) : Nat := (sweep (sort l)).total + (sweep (sort l)).secs
def plays (l : List Span) : Nat := (sweep (sort l)).plays

-- The same hour on two devices; a move from one device to the other with a minute of both; two real plays.
example : (counted [⟨0, 3600, 3600⟩, ⟨0, 3600, 3600⟩], plays [⟨0, 3600, 3600⟩, ⟨0, 3600, 3600⟩]) = (3600, 1) := by decide
example : (counted [⟨3000, 7000, 4000⟩, ⟨0, 3060, 3060⟩], plays [⟨3000, 7000, 4000⟩, ⟨0, 3060, 3060⟩]) = (7000, 1) := by decide
example : (counted [⟨5000, 8000, 3000⟩, ⟨0, 3000, 3000⟩], plays [⟨5000, 8000, 3000⟩, ⟨0, 3000, 3000⟩]) = (6000, 2) := by decide

theorem ins_comm (a b : Span) : ∀ l, ins a (ins b l) = ins b (ins a l)
  | [] => by
    by_cases h1 : le a b = true <;> by_cases h2 : le b a = true
    · rw [le_antisymm h1 h2]
    · simp [ins, h1, h2]
    · simp [ins, h1, h2]
    · exact absurd (le_total a b) (by simp [h1, h2])
  | x :: xs => by
    by_cases hax : le a x = true <;> by_cases hbx : le b x = true
    · by_cases h1 : le a b = true <;> by_cases h2 : le b a = true
      · rw [le_antisymm h1 h2]
      · simp [ins, h1, h2, hax, hbx]
      · simp [ins, h1, h2, hax, hbx]
      · exact absurd (le_total a b) (by simp [h1, h2])
    · have hba : ¬ le b a = true := fun h => hbx (le_trans h hax)
      simp [ins, hax, hbx, hba]
    · have hab : ¬ le a b = true := fun h => hax (le_trans h hbx)
      simp [ins, hax, hbx, hab]
    · simp [ins, hax, hbx, ins_comm a b xs]

theorem sort_any_order {xs ys : List Span} (h : xs.Perm ys) : sort xs = sort ys := by
  induction h with
  | nil => rfl
  | cons a _ ih => simp only [sort, List.foldr_cons] at *; rw [ih]
  | swap a b l => simp only [sort, List.foldr_cons]; exact ins_comm b a _
  | trans _ _ ih1 ih2 => rw [ih1, ih2]

/-- The time and the number of plays don't depend on the order the lines arrived in. -/
theorem counted_any_order {xs ys : List Span} (h : xs.Perm ys) : counted xs = counted ys ∧ plays xs = plays ys := by
  simp [counted, plays, sort_any_order h]

theorem mem_ins (a x : Span) : ∀ l, x ∈ ins a l ↔ x = a ∨ x ∈ l
  | [] => by simp [ins]
  | y :: ys => by
    unfold ins
    split
    · simp
    · simp only [List.mem_cons, mem_ins a x ys]
      constructor <;> intro h <;> rcases h with h | h | h <;> simp [h]

theorem mem_sort (x : Span) : ∀ l, x ∈ sort l ↔ x ∈ l
  | [] => by simp [sort]
  | y :: ys => by
    have := mem_sort x ys
    simp only [sort, List.foldr_cons, mem_ins, List.mem_cons] at *
    rw [this]

def Sorted (l : List Span) : Prop := l.Pairwise fun a b => le a b = true

theorem ins_sorted (a : Span) : ∀ l, Sorted l → Sorted (ins a l)
  | [], _ => by simp [ins, Sorted]
  | x :: xs, h => by
    have hx := List.pairwise_cons.mp h
    unfold ins
    split
    · rename_i hax
      refine List.pairwise_cons.mpr ⟨?_, h⟩
      intro y hy
      rcases List.mem_cons.mp hy with rfl | hy
      · exact hax
      · exact le_trans hax (hx.1 y hy)
    · rename_i hax
      refine List.pairwise_cons.mpr ⟨?_, ins_sorted a xs hx.2⟩
      intro y hy
      rcases (mem_ins a y xs).mp hy with rfl | hy
      · exact (le_total x y).resolve_right hax
      · exact hx.1 y hy

theorem sort_sorted : ∀ l, Sorted (sort l)
  | [] => List.Pairwise.nil
  | x :: xs => ins_sorted x _ (sort_sorted xs)

theorem ins_dup (a : Span) : ∀ l, Sorted l → a ∈ l → ∃ p q, l = p ++ a :: q ∧ ins a l = p ++ a :: a :: q
  | x :: xs, h, ha => by
    have hx := List.pairwise_cons.mp h
    by_cases hax : le a x = true
    · have : a = x := by
        rcases List.mem_cons.mp ha with h' | h'
        · exact h'
        · exact le_antisymm hax (hx.1 a h')
      subst this
      exact ⟨[], xs, rfl, by simp [ins, le_refl]⟩
    · have ha' : a ∈ xs := by
        rcases List.mem_cons.mp ha with h' | h'
        · subst h'; exact absurd (le_refl a) hax
        · exact h'
      obtain ⟨p, q, e1, e2⟩ := ins_dup a xs hx.2 ha'
      exact ⟨x :: p, q, by simp [e1], by simp [ins, hax, e2]⟩

theorem addSpan_twice (g : Sweep) (s : Span) (h : valid s) : addSpan (addSpan g s) s = addSpan g s := by
  obtain ⟨h1, h2⟩ := h
  unfold addSpan
  by_cases hj : s.start < g.stop
  · have : s.start < max g.stop s.stop := by omega
    simp only [hj, this, ite_true, Sweep.mk.injEq, true_and]
    constructor <;> omega
  · simp only [hj, ite_false, h1, ite_true, Sweep.mk.injEq, true_and]
    constructor <;> omega

/-- The same line twice (two devices recorded it alike) changes neither the time nor the number of plays. -/
theorem repeated_line_counts_once (s : Span) (xs : List Span) (h : valid s) (hm : s ∈ xs) :
    counted (s :: xs) = counted xs ∧ plays (s :: xs) = plays xs := by
  obtain ⟨p, q, e1, e2⟩ := ins_dup s (sort xs) (sort_sorted xs) ((mem_sort s xs).mpr hm)
  have : sweep (sort (s :: xs)) = sweep (sort xs) := by
    have e3 : sort (s :: xs) = p ++ s :: s :: q := e2
    rw [e3, e1]
    simp only [sweep, List.foldl_append, List.foldl_cons]
    rw [addSpan_twice _ s h]
  simp [counted, plays, this]

theorem start_le {a b : Span} (h : le a b = true) : a.start ≤ b.start := by
  simp only [le, key, lexLe, Bool.or_eq_true, Bool.and_eq_true, decide_eq_true_eq, beq_iff_eq] at h
  rcases h with h | h <;> omega

theorem sweep_bound (lo hi : Nat) : ∀ (l : List Span) (g : Sweep), Sorted l →
    (∀ s ∈ l, valid s ∧ lo ≤ s.start ∧ s.stop ≤ hi ∧ g.first ≤ s.start) →
    g.total ≤ g.first - lo → g.secs ≤ g.stop - g.first → g.first ≤ g.stop → g.stop ≤ hi → (lo ≤ g.first ∨ g.stop = 0) →
    (l.foldl addSpan g).total + (l.foldl addSpan g).secs ≤ hi - lo
  | [], g, _, _, h1, h2, h3, h4, h5 => by simp only [List.foldl_nil]; omega
  | s :: l, g, hs, ha, h1, h2, h3, h4, h5 => by
    have hp := List.pairwise_cons.mp hs
    obtain ⟨⟨v1, v2⟩, b1, b2, b3⟩ := ha s List.mem_cons_self
    simp only [List.foldl_cons]
    by_cases hj : s.start < g.stop
    · have e : addSpan g s = { g with stop := max g.stop s.stop, secs := max (g.secs + (s.secs - (min g.stop s.stop - s.start))) s.secs } := by
        simp [addSpan, hj]
      rw [e]
      apply sweep_bound lo hi l _ hp.2
      · intro t ht
        obtain ⟨a1, a2, a3, a4⟩ := ha t (List.mem_cons_of_mem _ ht)
        exact ⟨a1, a2, a3, a4⟩
      · exact h1
      · simp only; omega
      · simp only; omega
      · simp only; omega
      · simp only; omega
    · have e : addSpan g s = ⟨g.total + g.secs, g.plays + 1, s.start, s.stop, s.secs⟩ := by simp [addSpan, hj]
      rw [e]
      apply sweep_bound lo hi l _ hp.2
      · intro t ht
        obtain ⟨a1, a2, a3, _⟩ := ha t (List.mem_cons_of_mem _ ht)
        exact ⟨a1, a2, a3, start_le (hp.1 t ht)⟩
      · simp only; omega
      · simp only; omega
      · simp only; omega
      · simp only; omega
      · simp only; omega

/-- Between `lo` and `hi` no video counts for more time than there was, on however many devices it played. -/
theorem never_more_than_the_clock (lo hi : Nat) (l : List Span)
    (h : ∀ s ∈ l, valid s ∧ lo ≤ s.start ∧ s.stop ≤ hi) : counted l ≤ hi - lo := by
  apply sweep_bound lo hi (sort l) _ (sort_sorted l)
  · intro s hs
    obtain ⟨a, b, c⟩ := h s ((mem_sort s l).mp hs)
    exact ⟨a, b, c, Nat.zero_le _⟩
  all_goals simp

theorem sweep_grows : ∀ (l : List Span) (g : Sweep), g.total + g.secs ≤
    (l.foldl addSpan g).total + (l.foldl addSpan g).secs
  | [], _ => Nat.le_refl _
  | s :: l, g => by
    refine Nat.le_trans ?_ (sweep_grows l (addSpan g s))
    unfold addSpan; split <;> simp only <;> omega

/-- No line's own time is lost to an overlap. -/
theorem never_less_than_one_line (l : List Span) (s : Span) (h : s ∈ l) : s.secs ≤ counted l := by
  obtain ⟨p, q, e⟩ := List.append_of_mem ((mem_sort s l).mpr h)
  unfold counted sweep
  rw [e, List.foldl_append, List.foldl_cons]
  refine Nat.le_trans ?_ (sweep_grows q _)
  unfold addSpan; split <;> simp only <;> omega

/-- Lines overlap only within one viewer and one video. -/
def timeOf (v k : Nat) (ls : List Line) : Nat :=
  counted ((ls.filter fun l => l.viewer == v && l.video == k).map fun l => ⟨l.start, l.stop, l.secs⟩)

theorem timeOf_any_order (v k : Nat) {xs ys : List Line} (h : xs.Perm ys) : timeOf v k xs = timeOf v k ys :=
  (counted_any_order ((h.filter _).map _)).1

theorem other_viewer_changes_nothing (v k : Nat) (l : Line) (ls : List Line) (h : l.viewer ≠ v ∨ l.video ≠ k) :
    timeOf v k (l :: ls) = timeOf v k ls := by
  have : (l.viewer == v && l.video == k) = false := by rcases h with h | h <;> simp [h]
  simp [timeOf, this]

-- ---------------------------------------------------------------------------
-- 11. Old stats (days are numbers)
-- ---------------------------------------------------------------------------

/-- The cutover marker is written by the first line, with the day that line STARTED on. -/
def writeMarker (marker : Option Nat) (day : Nat) : Option Nat := some (marker.getD day)

/-- What happens to a device later: another line, a line deleted, everything deleted. Only a first line writes. -/
inductive DiaryEvent where
  | line (day : Nat)
  | deleteLine
  | deleteAll

def markerAfter (m : Option Nat) : DiaryEvent → Option Nat
  | .line d => writeMarker m d
  | _ => m

/-- Once written it never moves. -/
theorem cutover_never_moves (m : Nat) (es : List DiaryEvent) : es.foldl markerAfter (some m) = some m := by
  induction es with
  | nil => rfl
  | cons e es ih => cases e <;> simpa [markerAfter, writeMarker] using ih

/-- An old daily total counts before the device's cutover and after the viewer's Delete all day. -/
def oldDayCounts (marker wipedDay : Option Nat) (day : Nat) : Bool :=
  after wipedDay day && marker.all fun m => decide (day < m)

/-- As written: before the later of the two, and nothing before `deletedAt`. -/
def oldDayByLater (marker wiped day : Nat) : Bool := decide (day < max marker wiped) && decide (wiped < day)

/-- The "later of" adds nothing: with the second rule it is only the marker. On its own it would let the days between
    the cutover and the Delete all count (day 12: marker 10, deleted on 15). -/
theorem later_of_is_the_marker (marker wiped day : Nat) :
    oldDayByLater marker wiped day = oldDayCounts (some marker) (some wiped) day := by
  simp only [oldDayByLater, oldDayCounts, after, Option.all]
  rw [Bool.eq_iff_iff]; simp only [Bool.and_eq_true, decide_eq_true_eq]; omega
example : (12 : Nat) < max 10 15 := by decide

theorem nothing_old_before_delete (marker : Option Nat) (wiped day : Nat) (h : day ≤ wiped) :
    oldDayCounts marker (some wiped) day = false := by
  have : ¬ wiped < day := by omega
  simp [oldDayCounts, after, this]

/-- No day of one device counts from both: its lines are from the marker's day on. -/
theorem no_day_twice (marker day : Nat) (w : Option Nat) (h : marker ≤ day) :
    oldDayCounts (some marker) w day = false := by
  have : ¬ day < marker := by omega
  simp [oldDayCounts, this]

/-- With the day the line was SAVED on instead, a film started before midnight counts twice on day 9. -/
example : oldDayCounts (writeMarker none 10) none 9 = true ∧ oldDayCounts (writeMarker none 9) none 9 = false := by decide

/-- A device's old titles, whose totals can't be split by day: all or none. -/
def oldTitles (wipedDay : Option Nat) (startedDay : Nat) (titles : List Nat) : List Nat :=
  if after wipedDay startedDay then titles else []

theorem old_titles_before_delete_gone (wiped started : Nat) (ts : List Nat) (h : started ≤ wiped) :
    oldTitles (some wiped) started ts = [] := by
  have : ¬ wiped < started := by omega
  simp [oldTitles, after, this]

/-! The old total of a title has no days, so it is frozen as it was when the device's first line began (`veraBefore` and
    `veraCutover` in `vera/stats/legacy.js`): the old stats go on counting what the lines count. The line is saved later, after
    hours even when the page slept behind the player, and other films can have been played by then. So each start brings the
    total of that moment along, and the first one that is saved counts. -/

/-- `before`: the old total when the line that is saved now began. -/
def freeze (kept : Option Nat) (before : Nat) : Option Nat := some (kept.getD before)

/-- Later saves don't move it. -/
theorem frozen_never_moves (kept : Nat) (saves : List Nat) : saves.foldl freeze (some kept) = some kept := by
  induction saves with
  | nil => rfl
  | cons s saves ih => simpa [freeze] using ih

/-- What the old total was at each start, for lines of so many seconds one after the other. -/
def startsAt (before : Nat) : List Nat → List Nat
  | [] => []
  | line :: lines => before :: startsAt (before + line) lines

/-- However late the lines are saved, the frozen total and the lines hold every second once. The running old total has the
    lines in it already. -/
theorem every_second_once (before line : Nat) (lines : List Nat) :
    ((startsAt before (line :: lines)).foldl freeze none).getD 0 + (line :: lines).sum = before + (line :: lines).sum := by
  have : (startsAt before (line :: lines)).foldl freeze none = some before := by
    simp only [startsAt, List.foldl_cons]
    exact frozen_never_moves before _
  rw [this]; rfl

/-! Of a title the running old stats also say how much of it was in which year (`y` in `vera/stats/legacy.js`), the frozen total
    doesn't. But the lines only add to the year of the first one and later ones, so the years before it are still right, and
    that year has what is left of the frozen total (`yearsOf` in `vera/stats/import.js`). -/

/-- The seconds of the years before `n`. -/
def yearsTo (by_ : Nat → Nat) : Nat → Nat
  | 0 => 0
  | n + 1 => yearsTo by_ n + by_ n

/-- `cut`: the year of the first line. -/
def frozenIn (frozen : Nat) (running : Nat → Nat) (cut year : Nat) : Nat :=
  if year < cut then running year else if year = cut then frozen - yearsTo running cut else 0

theorem years_same (a b : Nat → Nat) (n : Nat) (h : ∀ y, y < n → a y = b y) : yearsTo a n = yearsTo b n := by
  induction n with
  | zero => rfl
  | succ n ih => simp only [yearsTo, ih fun y hy => h y (by omega), h n (by omega)]

/-- However much the lines added to the running ones since, each year gets what it had when the first line began. -/
theorem frozen_years_exact (before running : Nat → Nat) (cut year : Nat) (same : ∀ y, y < cut → running y = before y)
    (h : year ≤ cut) : frozenIn (yearsTo before (cut + 1)) running cut year = before year := by
  unfold frozenIn
  split
  · exact same year (by assumption)
  · have hy : year = cut := by omega
    simp only [hy, ite_true, yearsTo, years_same running before cut same]
    omega

/-- All years together are the frozen total: none of it is lost or counted twice. -/
theorem frozen_years_add_up (frozen : Nat) (running : Nat → Nat) (cut : Nat) (h : yearsTo running cut ≤ frozen) :
    yearsTo (frozenIn frozen running cut) (cut + 1) = frozen := by
  have : yearsTo (frozenIn frozen running cut) cut = yearsTo running cut :=
    years_same _ _ cut fun y hy => by simp [frozenIn, hy]
  simp only [yearsTo, this]
  simp [frozenIn]
  omega

/-! An import has no dates, but Stremio's library says when a title was added and when it was played last (`yearOf` in
    `vera/stats/import.js`). Every episode was watched between the two, so when both are in one year, all of them were. Else a
    series is in no year. (A film is one watch: the last one's year, an estimate.) -/
theorem one_year_holds_all (year : Nat → Nat) (later : ∀ a b, a ≤ b → year a ≤ year b) (added watched last : Nat)
    (from_ : added ≤ watched) (to : watched ≤ last) (same : year added = year last) : year watched = year added := by
  have := later _ _ from_
  have := later _ _ to
  omega

/-! What waits while the page sleeps is noted with only the last tick of a playback (`note` in `vera/stats/recorder.js`). `tick`:
    the seconds so far and the count they are from; a count that is lower than before began again. -/

def tick (one : Nat × Nat) (played : Nat) : Nat × Nat :=
  if one.2 ≤ played then (one.1 + (played - one.2), played) else (one.1 + played, played)

/-- The count goes up from `had` over these to `last`. -/
def Up (had : Nat) (last : Nat) : List Nat → Prop
  | [] => had ≤ last
  | played :: rest => had ≤ played ∧ Up played last rest

theorem up_le {had last : Nat} {ps : List Nat} (h : Up had last ps) : had ≤ last := by
  induction ps generalizing had with
  | nil => exact h
  | cons p ps ih => exact Nat.le_trans h.1 (ih h.2)

/-- The last tick alone gives what all of them do. -/
theorem last_is_enough (sum had last : Nat) (ps : List Nat) (h : Up had last ps) :
    tick (ps.foldl tick (sum, had)) last = tick (sum, had) last := by
  induction ps generalizing sum had with
  | nil => rfl
  | cons p ps ih =>
    have le := up_le h.2
    have hp := h.1
    have e : tick (sum, had) p = (sum + (p - had), p) := by simp [tick, hp]
    rw [List.foldl_cons, e, ih _ _ h.2]
    simp only [tick, le, Nat.le_trans hp le, ite_true, Prod.mk.injEq, and_true]
    omega

/-- Done a second time it adds nothing. -/
theorem twice_is_once (sum had last : Nat) : tick (tick (sum, had) last) last = tick (sum, had) last := by
  unfold tick; split <;> simp

/-! The app can be closed after the page has done and saved some of what the note says. An entry is saved together with the
    number of the last thing it has (`has` in `vera/stats/recorder.js`), and the next page skips what it has. -/

def take {S T : Type} (f : S → T → S) (s : S × Nat) (one : Nat × T) : S × Nat :=
  if one.1 ≤ s.2 then s else (f s.1 one.2, one.1)

theorem skips {S T : Type} (f : S → T → S) (s : S × Nat) (done : List (Nat × T)) (h : ∀ one ∈ done, one.1 ≤ s.2) :
    done.foldl (take f) s = s := by
  induction done with
  | nil => rfl
  | cons one rest ih =>
    have e : take f s one = s := by simp [take, h one (by simp)]
    rw [List.foldl_cons, e]
    exact ih fun x hx => h x (by simp [hx])

/-- The number only goes up, and is at least that of everything done. -/
theorem has_all {S T : Type} (f : S → T → S) (s : S × Nat) (done : List (Nat × T)) :
    s.2 ≤ (done.foldl (take f) s).2 ∧ ∀ one ∈ done, one.1 ≤ (done.foldl (take f) s).2 := by
  induction done generalizing s with
  | nil => simp
  | cons one rest ih =>
    have le : s.2 ≤ (take f s one).2 ∧ one.1 ≤ (take f s one).2 := by
      unfold take; split <;> simp <;> omega
    obtain ⟨up, all⟩ := ih (take f s one)
    refine ⟨Nat.le_trans le.1 up, fun x hx => ?_⟩
    rcases List.mem_cons.mp hx with rfl | hx
    · exact Nat.le_trans le.2 up
    · exact all x hx

/-- Closed after any part of it was saved, the whole note done again ends the same as done once. -/
theorem done_again {S T : Type} (f : S → T → S) (s : S × Nat) (done rest : List (Nat × T)) :
    (done ++ rest).foldl (take f) (done.foldl (take f) s) = (done ++ rest).foldl (take f) s := by
  rw [List.foldl_append, List.foldl_append, skips f _ done (has_all f s done).2]

/-- An estimated line: `import:title[:S:E]`, or `legacy:title` with no video. -/
structure Est where
  imported : Bool
  title : Nat
  video : Option Nat
  deriving DecidableEq, Repr

/-- A real line of an import's title, and of the same video when it names one. Never asked for a `legacy:` title: its
    days are before the cutover and the lines after, so the two never count the same time. -/
def coveredBy (ls : List Line) (e : Est) : Bool :=
  e.imported && ls.any fun l => l.title == e.title && (e.video.isNone || e.video == some l.video)

def estCounts (tombs : List Est) (wiped : Option Nat) (ls : List Line) (day : Nat) (e : Est) : Bool :=
  !tombs.contains e && after wiped day && !coveredBy ls e

/-- A deleted title never comes back from old stats or from a new import. -/
theorem estimated_tombstone_final (tombs : List Est) (w : Option Nat) (ls : List Line) (day : Nat) (e : Est)
    (h : e ∈ tombs) : estCounts tombs w ls day e = false := by simp [estCounts, h]

theorem estimated_before_delete_gone (tombs : List Est) (wiped day : Nat) (ls : List Line) (e : Est)
    (h : day ≤ wiped) : estCounts tombs (some wiped) ls day e = false := by
  have : ¬ wiped < day := by omega
  simp [estCounts, after, this]

/-- An imported title and a real line of the same video never both count. -/
theorem estimated_never_doubles (tombs : List Est) (w : Option Nat) (ls : List Line) (day : Nat) (e : Est) (l : Line)
    (hi : e.imported = true) (hl : l ∈ ls) (ht : l.title = e.title) (hv : e.video = none ∨ e.video = some l.video) :
    estCounts tombs w ls day e = false := by
  have : coveredBy ls e = true := by
    simp only [coveredBy, hi, Bool.true_and]
    apply List.any_eq_true.mpr
    refine ⟨l, hl, ?_⟩
    rcases hv with hv | hv <;> simp [ht, hv]
  simp [estCounts, this]

def oneLine : Line := ⟨1, 7, 71, 100, 3000, 2900, true⟩

/-- Deleting that one real line brings the estimate back into the totals: the person deletes a watch and it is still
    counted ... -/
example : estCounts [] none [oneLine] 1 ⟨true, 7, some 71⟩ = false ∧ estCounts [] none [] 1 ⟨true, 7, some 71⟩ = true := by
  decide

/-- ... unless a line's delete also writes the tombstones of its own estimated ids. -/
def tombsForLine (l : Line) : List Est := [⟨true, l.title, some l.video⟩, ⟨true, l.title, none⟩]

theorem deleted_line_stays_gone (tombs : List Est) (w : Option Nat) (ls : List Line) (day : Nat) (l : Line) :
    estCounts (tombsForLine l ++ tombs) w ls day ⟨true, l.title, some l.video⟩ = false :=
  estimated_tombstone_final _ w ls day _ (by simp [tombsForLine])

/-- The seconds of a title's imports in one form, `split`: its episodes, or else its whole title. A deleted one has none. -/
def formTime (tombs es : List Est) (sec : Est → Nat) (title : Nat) (split : Bool) : Nat :=
  ((es.filter fun x => x.imported && x.title == title && x.video.isSome == split && !tombs.contains x).map sec).sum

/-- Two devices, two launches, or two viewers that are one now, chose differently for one series, and have the same time in
    both forms, or some of it when one stopped halfway: the form with less of it doesn't count (`twice` in
    `vera/stats/import.js`). -/
def otherForm (tombs es : List Est) (sec : Est → Nat) (e : Est) : Bool :=
  let whole := formTime tombs es sec e.title false
  let split := formTime tombs es sec e.title true
  e.imported && if e.video.isSome then decide (split < whole) else decide (whole ≤ split)

def importCounts (tombs : List Est) (wiped : Option Nat) (ls : List Line) (es : List Est) (sec : Est → Nat) (day : Nat)
    (e : Est) : Bool := estCounts tombs wiped ls day e && !otherForm tombs es sec e

/-- Whatever was imported where, a title's time counts in one form. -/
theorem one_form (tombs : List Est) (w : Option Nat) (ls : List Line) (es : List Est) (sec : Est → Nat) (day : Nat)
    (whole ep : Est) (hw : whole.imported = true) (hn : whole.video.isSome = false) (hi : ep.imported = true)
    (ht : ep.title = whole.title) (hv : ep.video.isSome = true) :
    (importCounts tombs w ls es sec day whole && importCounts tombs w ls es sec day ep) = false := by
  by_cases h : formTime tombs es sec whole.title false ≤ formTime tombs es sec whole.title true
  · have : otherForm tombs es sec whole = true := by simp [otherForm, hw, hn, h]
    simp [importCounts, this]
  · have : otherForm tombs es sec ep = true := by simp [otherForm, hi, hv, ht]; omega
    simp [importCounts, this]

/-- And it is never less than either of them had: an import that stopped halfway hides nothing. -/
theorem longer_form_counts (tombs es : List Est) (sec : Est → Nat) (title : Nat) (a b : Option Nat)
    (ha : a.isSome = false) (hb : b.isSome = true) :
    (if otherForm tombs es sec ⟨true, title, a⟩ then 0 else formTime tombs es sec title false) +
      (if otherForm tombs es sec ⟨true, title, b⟩ then 0 else formTime tombs es sec title true) =
    max (formTime tombs es sec title false) (formTime tombs es sec title true) := by
  simp only [otherForm, ha, hb, Bool.true_and, ite_true, Bool.false_eq_true, ite_false, decide_eq_true_eq]
  split <;> split <;> omega

/-- No episode of it was imported: the whole title counts as it did. -/
theorem whole_alone_counts (tombs : List Est) (w : Option Nat) (ls : List Line) (es : List Est) (sec : Est → Nat) (day : Nat)
    (e : Est) (hv : e.video.isSome = false) (hs : 0 < formTime tombs es sec e.title false)
    (h : formTime tombs es sec e.title true = 0) : importCounts tombs w ls es sec day e = estCounts tombs w ls day e := by
  have : otherForm tombs es sec e = false := by simp [otherForm, hv, h]; omega
  simp [importCounts, this]

/-- Deleting an episode's line takes the whole title's import along, so it can't come back for the episodes that are left. -/
theorem deleted_line_takes_whole (tombs : List Est) (w : Option Nat) (ls : List Line) (es : List Est) (sec : Est → Nat)
    (day : Nat) (l : Line) : importCounts (tombsForLine l ++ tombs) w ls es sec day ⟨true, l.title, none⟩ = false := by
  simp [importCounts, estimated_tombstone_final (tombsForLine l ++ tombs) w ls day ⟨true, l.title, none⟩ (by simp [tombsForLine])]

/-! An imported series has one total for all its episodes. It is shared among the watched ones in whole seconds (`shares` in
    `vera/stats/import.js`): each gets the quotient, and the first ones a second of what is left. -/

def shareOf (seconds count i : Nat) : Nat := seconds / count + if i < seconds % count then 1 else 0

def sharesTo (seconds count : Nat) : Nat → Nat
  | 0 => 0
  | k + 1 => sharesTo seconds count k + shareOf seconds count k

theorem shares_so_far (seconds count k : Nat) :
    sharesTo seconds count k = k * (seconds / count) + min k (seconds % count) := by
  induction k with
  | zero => simp [sharesTo]
  | succ k ih =>
    simp only [sharesTo, shareOf, ih, Nat.succ_mul]
    split <;> omega

/-- Nothing is lost or made up: the episodes' seconds are the series'. -/
theorem shares_add_up (seconds count : Nat) (h : 0 < count) : sharesTo seconds count count = seconds := by
  rw [shares_so_far, Nat.min_eq_right (Nat.le_of_lt (Nat.mod_lt _ h))]
  exact Nat.div_add_mod seconds count

/-- A title with both an import and an old total: both are the time from before the diary, so the longer one counts, not
    the two together. -/
def beforeDiary (imported old : Nat) : Nat := max imported old

/-- All time counts the old days already. It adds only what the import has more than the old total, and then it holds what
    the title's own row shows. -/
theorem all_time_adds_only_what_is_missing (imported old : Nat) :
    old + (imported - old) = beforeDiary imported old := by simp only [beforeDiary]; omega

/-- `legacy:title` has no video: asked the same question, one new episode would take a show's whole old total away. -/
example : estCounts [] none [oneLine] 1 ⟨false, 7, none⟩ = true ∧ estCounts [] none [oneLine] 1 ⟨true, 7, none⟩ = false := by
  decide

-- ---------------------------------------------------------------------------
-- 12. Filters come before counting
-- ---------------------------------------------------------------------------

/-- Every number, list and slide, and History, is worked out from the kept lines. -/
def answer (keep : Line → Bool) (count : List Line → α) (ls : List Line) : α := count (ls.filter keep)

/-- So a hidden line changes nothing at all, whatever is counted and wherever it sits. -/
theorem hidden_lines_change_nothing (keep : Line → Bool) (count : List Line → α) (xs hidden ys : List Line)
    (h : ∀ l ∈ hidden, keep l = false) : answer keep count (xs ++ hidden ++ ys) = answer keep count (xs ++ ys) := by
  have : hidden.filter keep = [] := by
    rw [List.filter_eq_nil_iff]; intro l hl; simp [h l hl]
  simp [answer, this]

/-- A split show's line is judged under its own title and under the merged show's (`shown` in series-merge.js). -/
def keepSplit (refused : List Nat) (merged : Nat → Nat) (l : Line) : Bool :=
  !refused.contains l.title && !refused.contains (merged l.title)

theorem refused_under_either_id (refused : List Nat) (merged : Nat → Nat) (l : Line)
    (h : l.title ∈ refused ∨ merged l.title ∈ refused) : keepSplit refused merged l = false := by
  rcases h with h | h <;> simp [keepSplit, h]

/-- History's rows carry the merged show's id, 9, so that is the one a Hide stores. Judged by its own id, 7, the line
    stays. -/
example : ([9] : List Nat).contains oneLine.title = false ∧
    keepSplit [9] (fun t => if t = 7 then 9 else t) oneLine = false := by decide

/-- Showing a show again takes every stored id of it out (`idsOf`). -/
def showAgain (merged : Nat → Nat) (show_ : Nat) (hidden : List Nat) : List Nat := hidden.filter fun h => merged h != show_

theorem shown_again (merged : Nat → Nat) (show_ : Nat) (hidden : List Nat) (l : Line) (hl : merged l.title = show_)
    (hs : merged show_ = show_) : keepSplit (showAgain merged show_ hidden) merged l = true := by
  simp [keepSplit, showAgain, hl, hs]

theorem others_stay_hidden (merged : Nat → Nat) (show_ : Nat) (hidden : List Nat) (h : Nat) (hh : h ∈ hidden)
    (hn : merged h ≠ show_) : h ∈ showAgain merged show_ hidden := by
  simp [showAgain, hh, hn]

/-- 7 was hidden before it was known to be a split of 9. The list offers 9; taking only that out leaves 7 hidden for good. -/
example : let merged := fun t => if t = 7 then 9 else t
    keepSplit (([7] : List Nat).filter (· ≠ 9)) merged oneLine = false ∧ keepSplit (showAgain merged 9 [7]) merged oneLine = true := by
  decide

/-- A clear is written on every id of the show that has an opinion. An id without one gets nothing, as before. -/
def clearShow (c : Op) (ops : List (Option Op)) : List (Option Op) := ops.map fun o => o.map fun _ => c

def showOpinion (ops : List (Option Op)) : Option Op := ops.foldl joinReg none

/-- The like is on the split (7), and the row in History is the merged show's (9). Cleared there only, nothing is written. -/
example : let ops := [some (⟨50, .like, 1⟩ : Op), none]
    showOpinion (ops.take 1 ++ clearShow ⟨60, .clear, 1⟩ (ops.drop 1)) = some ⟨50, .like, 1⟩ ∧
    showOpinion (clearShow ⟨60, .clear, 1⟩ ops) = some ⟨60, .clear, 1⟩ := by decide

theorem cleared_show (c : Op) (ops : List (Option Op)) :
    showOpinion (clearShow c ops) = none ∨ showOpinion (clearShow c ops) = some c := by
  have : ∀ (os : List (Option Op)) (a : Option Op), a = none ∨ a = some c →
      (clearShow c os).foldl joinReg a = none ∨ (clearShow c os).foldl joinReg a = some c := by
    intro os
    induction os with
    | nil => intro a h; exact h
    | cons o os ih =>
      intro a h
      apply ih
      rcases h with h | h <;> cases o <;> simp [h, joinReg, pick_idem]
  exact this ops none (Or.inl rfl)

/-- Filtering a finished list instead leaves a hole: a hidden title at the top takes the only place. -/
example : ((([3, 1, 2] : List Nat).take 1).filter (· ≠ 3), (([3, 1, 2] : List Nat).filter (· ≠ 3)).take 1) = ([], [1]) := by
  decide

-- ---------------------------------------------------------------------------
-- 13. The upload queue
-- ---------------------------------------------------------------------------

/-- A row waiting to go up. `rev`: which edit of it. `day`: its start, or `opinionAt` for an opinion-only row. -/
structure Item where
  id : Nat
  rev : Nat
  clean : Bool
  hiddenFromStats : Bool
  day : Nat
  deriving DecidableEq, Repr

structure Queue where
  pending : List Item
  refused : List Item
  deriving DecidableEq, Repr

inductive Answer where
  | ok (accepted : Item → Bool)   -- 2xx: one verdict per line
  | quotaFull
  | failed                        -- any other status, or no answer

/-- `sent`: the batch as it left. An `ok` takes exactly those edits off the queue, whatever the verdicts. -/
def settle (sent : List Item) (q : Queue) : Answer → Queue
  | .ok accepted =>
    { pending := q.pending.filter fun i => !sent.contains i
      refused := q.refused ++ sent.filter fun i => !accepted i }
  | _ => q

/-- Not a 2xx: every line stays queued. -/
theorem no_ok_keeps_everything (sent : List Item) (q : Queue) : settle sent q .failed = q ∧ settle sent q .quotaFull = q :=
  ⟨rfl, rfl⟩

/-- The verdicts play no part in what is left to send. -/
theorem refusal_never_blocks (sent : List Item) (q : Queue) (f g : Item → Bool) :
    (settle sent q (.ok f)).pending = (settle sent q (.ok g)).pending := rfl

/-- A refused line is kept on the device, off the queue. -/
theorem refused_is_kept (sent : List Item) (q : Queue) (f : Item → Bool) (i : Item) (hi : i ∈ sent) (h : f i = false) :
    i ∈ (settle sent q (.ok f)).refused ∧ i ∉ (settle sent q (.ok f)).pending := by simp [settle, hi, h]

/-- An edit made while the batch was on its way stays queued: the answer was for the older one. -/
theorem newer_edit_stays_queued (sent : List Item) (q : Queue) (f : Item → Bool) (i : Item) (hi : i ∈ q.pending)
    (h : ∀ s ∈ sent, s.id = i.id → s.rev ≠ i.rev) : i ∈ (settle sent q (.ok f)).pending := by
  simp only [settle, List.mem_filter, Bool.not_eq_true', List.contains_eq_mem, decide_eq_false_iff_not]
  exact ⟨hi, fun hs => h i hs rfl rfl⟩

/-- One answered batch of the first `n`. -/
def sendRound (n : Nat) (f : Item → Bool) (q : Queue) : Queue := settle (q.pending.take n) q (.ok f)

theorem round_shrinks (n : Nat) (f : Item → Bool) (q : Queue) :
    (sendRound n f q).pending.length ≤ q.pending.length - n := by
  have e : (sendRound n f q).pending = (q.pending.drop n).filter fun i => !(q.pending.take n).contains i := by
    simp only [sendRound, settle]
    conv => lhs; rw [← List.take_append_drop n q.pending]
    rw [List.filter_append]
    have : (List.take n q.pending).filter (fun i => !(List.take n (List.take n q.pending ++ List.drop n q.pending)).contains i) = [] := by
      rw [List.take_append_drop, List.filter_eq_nil_iff]; intro i hi; simp [hi]
    rw [this, List.take_append_drop, List.nil_append]
  rw [e]
  exact Nat.le_trans (List.length_filter_le _ _) (by simp)

/-- Whatever is refused, the queue empties in as many answers as it has batches. -/
theorem queue_drains (n : Nat) (f : Item → Bool) : ∀ (k : Nat) (q : Queue), q.pending.length ≤ k * n →
    (Nat.repeat (sendRound n f) k q).pending = []
  | 0, q, h => by
    have : q.pending.length = 0 := by omega
    simpa [Nat.repeat] using List.length_eq_zero_iff.mp this
  | k + 1, q, h => by
    have comm : ∀ (m : Nat) (q : Queue), Nat.repeat (sendRound n f) (m + 1) q = Nat.repeat (sendRound n f) m (sendRound n f q) := by
      intro m
      induction m with
      | zero => intro q; rfl
      | succ m ih => intro q; simp only [Nat.repeat] at *; rw [ih q]
    rw [comm]
    apply queue_drains n f k
    have := round_shrinks n f q
    rw [Nat.succ_mul] at h
    omega

/-- Adding looks at the Watch stats switch; sending never does, so what was recorded while it was on still goes. -/
def enqueue (statsOn : Bool) (q : Queue) (i : Item) : Queue :=
  if statsOn then { q with pending := q.pending ++ [i] } else q

theorem switch_off_queues_nothing (q : Queue) (i : Item) : enqueue false q i = q := rfl

/-- Cloud sync turned back on: the device-only rows that go up. -/
def uploadable (wiped : Option Nat) (rows : List Item) : List Item := rows.filter fun i => i.clean && after wiped i.day

/-- Exactly the clean ones after the viewer's Delete all; "Hide from stats" plays no part. -/
theorem turned_on_uploads (w : Option Nat) (rows : List Item) (i : Item) :
    i ∈ uploadable w rows ↔ i ∈ rows ∧ i.clean = true ∧ after w i.day = true := by simp [uploadable]

example : uploadable (some 10) [⟨1, 1, true, true, 11⟩, ⟨2, 1, false, false, 11⟩, ⟨3, 1, true, false, 10⟩] =
    [⟨1, 1, true, true, 11⟩] := by decide

-- ---------------------------------------------------------------------------
-- 14. The class of two copies that meet
-- ---------------------------------------------------------------------------

inductive Class
  | clean | legacy | adult
  deriving DecidableEq, Repr

/-- `none`: a tombstone, which has no class. -/
def joinClass : Option Class → Option Class → Option Class
  | none, c | c, none => c
  | some .adult, _ | _, some .adult => some .adult
  | some .legacy, _ | _, some .legacy => some .legacy
  | some .clean, some .clean => some .clean

/-- Only a line that every copy with a class calls clean may be sent: another device's answer never lets one out. -/
theorem clean_only_if_all (a b : Option Class) :
    joinClass a b = some .clean ↔ (a = some .clean ∨ a = none) ∧ (b = some .clean ∨ b = none) ∧ ¬(a = none ∧ b = none) := by
  rcases a with _ | (_ | _ | _) <;> rcases b with _ | (_ | _ | _) <;> decide

/-- An old total has no class of its own (`legacyLines`): 18+ when a row of its title is, else clean when a row or the
    title's details say so, else not known, and then it is left out with 18+ off. -/
def oldTitleClass (rows : List Class) (details : Option Class) : Class :=
  if rows.contains .adult || details == some .adult then .adult
  else if rows.contains .clean || details == some .clean then .clean
  else .legacy

theorem old_title_clean (rows : List Class) (details : Option Class) (h : oldTitleClass rows details = .clean) :
    .adult ∉ rows ∧ details ≠ some .adult ∧ (.clean ∈ rows ∨ details = some .clean) := by
  unfold oldTitleClass at h
  split at h
  · cases h
  · split at h
    · simp_all
    · cases h

example : oldTitleClass [] none = .legacy ∧ oldTitleClass [.clean, .adult] none = .adult ∧
    oldTitleClass [.legacy] (some .clean) = .clean := by decide

theorem joinClass_comm (a b : Option Class) : joinClass a b = joinClass b a := by
  rcases a with _ | (_ | _ | _) <;> rcases b with _ | (_ | _ | _) <;> rfl

theorem joinClass_assoc (a b c : Option Class) : joinClass (joinClass a b) c = joinClass a (joinClass b c) := by
  rcases a with _ | (_ | _ | _) <;> rcases b with _ | (_ | _ | _) <;> rcases c with _ | (_ | _ | _) <;> rfl

-- ---------------------------------------------------------------------------
-- 15. A delete that stays on the device
-- ---------------------------------------------------------------------------

/-- A row as far as `local` goes. `seq`: the server gave it one. `told`: this device has heard that the present server holds
    the line (a pull brought it, or an answer accepted it). -/
structure Copy where
  seq : Bool
  clean : Bool
  gone : Bool
  loc : Bool
  told : Bool
  deriving DecidableEq, Repr

/-- A server can have this one: it has a `seq`, it may be sent, or its delete is one that is sent. -/
def reachable (r : Copy) : Bool := r.seq || r.clean || (r.gone && !r.loc)

/-- The row of an id when the line `by_` is deleted (itself, or the line whose delete covers this id). -/
def remove (by_ r : Copy) : Copy := { r with clean := false, gone := true, loc := !reachable by_ && !reachable r }

/-- What happens to a row. -/
inductive Change
  | hear                 -- accepted, or pulled
  | write                -- played or rated: nothing here changes
  | delete (by_ : Copy)
  | adult                -- not clean after all (reclassify): the old id's row
  | clean                -- clean after all
  | newServer            -- the `seq` goes, and everything is pulled again

def change (r : Copy) : Change → Copy
  | .hear => { r with seq := true, told := true, loc := false }
  | .write => r
  | .delete by_ => remove by_ r
  | .adult => if r.clean || r.seq then remove r r else r
  | .clean => { r with clean := true, loc := false }
  | .newServer => { r with seq := false, told := false }

/-- A row that the server is known to have has its `seq`, and its delete is one that is sent. -/
def Sent (r : Copy) : Prop := r.told = true → r.seq = true ∧ r.loc = false

theorem change_keeps_sent (r : Copy) (c : Change) (h : Sent r) : Sent (change r c) := by
  cases c with
  | hear => intro _; exact ⟨rfl, rfl⟩
  | write => exact h
  | delete by_ => intro t; have := h t; simp [change, remove, reachable, this.1]
  | adult =>
    intro t
    by_cases hc : (r.clean || r.seq) = true
    · simp only [change, hc, ite_true, remove] at t
      have := h t
      simp [change, remove, reachable, this.1]
    · simp only [change, hc] at t
      have := h t
      simp [this.1] at hc
  | clean => intro t; exact ⟨(h t).1, rfl⟩
  | newServer => intro t; exact absurd t (by simp [change])

/-- So however a row got here, a line that the server is known to have is never deleted on this device alone. -/
theorem known_line_is_deleted_there (cs : List Change) : ∀ (r : Copy), Sent r → Sent (cs.foldl change r) := by
  induction cs with
  | nil => intro r h; exact h
  | cons c cs ih => intro r h; exact ih _ (change_keeps_sent r c h)

/-- Several lines deleted in one go: each takes along what it covers, and an id can be covered by more than one. Its
    tombstone stays here only when no server can have the row or any of those lines, so their order doesn't matter. -/
theorem deletes_together (bys : List Copy) : ∀ (r : Copy), bys ≠ [] →
    reachable (bys.foldl (fun r b => remove b r) r) = (bys.any reachable || reachable r) := by
  induction bys with
  | nil => intro r h; exact absurd rfl h
  | cons b bs ih =>
    intro r _
    have one : reachable (remove b r) = (reachable b || reachable r) := by
      by_cases hs : r.seq = true
      · simp [remove, reachable, hs]
      · simp only [remove, reachable, hs, Bool.false_or, Bool.true_and, Bool.not_and, Bool.not_not]
    by_cases hb : bs = []
    · subst hb; simpa using one
    · rw [List.foldl_cons, ih _ hb, one, List.any_cons, Bool.or_left_comm, Bool.or_assoc]

/-- An upload whose answer got lost isn't known here, and its delete can be `local`. The next pull brings that line, and
    from then on the delete is sent. -/
theorem pulled_line_ends_local (r : Copy) : (change r .hear).loc = false := rfl

/-- The class alone doesn't tell. A clean line that a pull added to a row whose class isn't known yet leaves that row
    "legacy"; its delete would have stayed here, and the server keeps the line for good. -/
def removeByClass (r : Copy) : Copy := { r with clean := false, gone := true, loc := !r.clean && !(r.gone && !r.loc) }

example : (removeByClass (change ⟨false, false, false, false, false⟩ .hear)).loc = true ∧
    (change (change ⟨false, false, false, false, false⟩ .hear) (.delete ⟨false, false, false, false, false⟩)).loc = false := by
  decide

-- ---------------------------------------------------------------------------
-- 16. Two viewers merged: the device moves no row, and reads those of one id as one
-- ---------------------------------------------------------------------------

/-- What the rows of one line show, whatever their order. Only the server makes one line of two. -/
def readAs (start : Nat) (rows : List Cell) : Cell := run start rows

theorem read_any_order (start : Nat) (xs ys : List Cell) (h : ∀ r, r ∈ xs ↔ r ∈ ys) : readAs start xs = readAs start ys :=
  converges start xs ys h

/-- The server got all that made the row (`rs`), and maybe more (`ws`); its line is pulled. The row beside it shows nothing
    that the line doesn't, so it can go, whatever a delete has taken of either since. -/
theorem dropped_row_changes_nothing (start : Nat) (rs ws : List Cell) (h : ∀ w ∈ rs, w ∈ ws) :
    readAs start [run start rs, run start ws] = readAs start [run start ws] := by
  have hs : join (joinAll rs) (joinAll ws) = joinAll ws := joinAll_subset h
  have two : ∀ a b : Cell, run start [a, b] = norm start (join a b) := fun a b => by
    rw [run_eq]; simp [joinAll, empty_join]
  have one : ∀ a : Cell, run start [a] = norm start a := fun a => by rw [run_eq]; simp [joinAll, empty_join]
  unfold readAs
  rw [two, one, run_eq start rs, run_eq start ws, norm_join, join_comm, norm_join, join_comm, hs, norm_idem]

/-- A row with a write that the server hasn't got can't: the rating would be gone. -/
example : let like := opinionWrite ⟨50, .like, 1⟩
    (readAs 10 [like, empty]).op = some ⟨50, .like, 1⟩ ∧ (readAs 10 [empty]).op = none := by decide

/-- As far as dropping goes: where the row is, the id it was made under, whether something is unsent or stays here for good,
    and its place in the pull. -/
structure Held where
  viewer : Nat
  made : Nat
  waits : Bool
  loc : Bool
  seq : Nat           -- 0: none
  deriving DecidableEq, Repr

/-- Where the server has the line. `heard`: the merges that a pull brought. One that was only made here doesn't count. -/
def home (heard : Nat → Option Nat) (r : Held) : Nat := (heard r.made).getD r.made

def goes (heard : Nat → Option Nat) (cursor : Nat) (r : Held) : Bool :=
  home heard r != r.viewer && !r.waits && !r.loc && decide (r.seq ≤ cursor)

theorem goes_only_when_sent (heard : Nat → Option Nat) (cursor : Nat) (r : Held) (h : goes heard cursor r = true) :
    r.waits = false ∧ r.loc = false ∧ home heard r ≠ r.viewer := by
  simp only [goes, Bool.and_eq_true, Bool.not_eq_true', bne_iff_ne, ne_eq] at h
  exact ⟨h.1.1.2, h.1.2, h.1.1.1⟩

/-- A merge that the server hasn't confirmed takes no row away, so an app that stops at any moment has lost nothing. -/
theorem own_merge_drops_nothing (cursor : Nat) (r : Held) (h : r.made = r.viewer) : goes (fun _ => none) cursor r = false := by
  simp [goes, home, h]

/-- A new server can merge the id into another one than the last server did. The row's viewer doesn't tell, its id does. -/
example : goes (fun v => if v = 2 then some 3 else none) 9 ⟨1, 2, false, false, 5⟩ = true := by decide

/-- A line on the server has a place in the pull after 0, so a pull from the start to the end brings it. After a Delete all
    was answered the device pulls like that: until then it only had its own guess of the server's clock, and that can have
    taken a row that the server keeps. The same when a pulled Delete all takes a write that waits here off a row. -/
theorem from_the_start_brings_all (s : Server) (i : Nat) (h : 0 < s.seq i) (hs : s.seq i ≤ s.last) (r : Nat → Cell) :
    (pull s ⟨r, 0⟩ s.last).row i = join (r i) (s.row i) := by simp [pull, h, hs]

/-- Why the second one: the write that waits won from the pulled one, so that isn't here any more when a Delete all at 100
    takes the waiting one. The server never heard of the waiting one and still has the other. -/
example : let waiting : Op := ⟨90, .like, 1⟩
    let there : Op := ⟨80, .clear, 2⟩
    let left := fun (o : Option Op) => o.filter fun x => decide (x ≠ waiting)
    left (joinReg (some waiting) (some there)) = none ∧ joinReg none (some there) = some there := by decide

/-- And why a device takes what is covered off its own row before it joins a pulled line. A Delete all at 100 covers the
    like that waits, but never a clear on a tombstone, so the server keeps that. Joined first, both are gone here. -/
example : let waiting : Op := ⟨90, .like, 1⟩
    let there : Op := ⟨80, .clear, 2⟩
    let kept := fun (o : Option Op) => o.filter fun x => decide (100 < x.at_) || decide (x.rating = Rating.clear)
    kept (joinReg (some waiting) (some there)) = none ∧ joinReg (kept (some waiting)) (some there) = some there := by decide

/-- A write goes to one of the rows, and has to beat what is on all of them: its floor is the latest. -/
def floorOf (rows : List Int) : Int := rows.foldl max 0

theorem le_foldl_max : ∀ (xs : List Int) (a : Int), a ≤ xs.foldl max a ∧ ∀ x ∈ xs, x ≤ xs.foldl max a
  | [], a => ⟨Int.le_refl a, by simp⟩
  | y :: ys, a => by
    have ⟨h1, h2⟩ := le_foldl_max ys (max a y)
    simp only [List.foldl_cons]
    refine ⟨by omega, fun x hx => ?_⟩
    rcases List.mem_cons.mp hx with h | h
    · subst h; omega
    · exact h2 x h

theorem write_beats_every_row (rows : List Int) (now sentAt t x : Int) (h : x ∈ rows) :
    x < stampAfter now sentAt t (floorOf rows) := by
  have h1 := (le_foldl_max rows 0).2 x h
  have h2 := newer_write_wins now sentAt t (floorOf rows)
  unfold floorOf at *; omega

/-- With only its own row's floor (0) it can lose to the row beside it, though it was made after it. -/
example : ¬ 130 < stampAfter 107 106 105 0 ∧ 130 < stampAfter 107 106 105 (floorOf [0, 130]) := by decide

/-- One device's writes of one part: the own stamp, the server's time once it is known here, and the floor. -/
structure Stamped where
  own : Int
  srv : Option Int
  floor : Int
  deriving DecidableEq, Repr

/-- The next write there, with the clock at `now` (`nextStamp`, `least`). -/
def nextWrite (w : Stamped) (now : Int) : Stamped where
  own := match w.srv with
    | none => max now (w.own + 1)
    | some _ => if w.own = now then now + 1 else now
  srv := none
  floor := w.srv.getD (w.floor + 1)

/-- A pulled write `t` of this same device, with the server's time `ts`, against one that waits here: is mine the later?
    Its floor says so, else the two own stamps decide. No guess of the server's clock. -/
def mineIsLater (m t : Stamped) (ts : Int) : Bool := decide (ts ≤ m.floor) || decide (t.own < m.own)

/-- Any number of writes with nothing heard in between: the stamps and the floors go up, also when the clock goes back. -/
theorem writes_go_up : ∀ (nows : List Int) (w : Stamped), w.srv = none → nows ≠ [] →
    w.own < (nows.foldl nextWrite w).own ∧ w.floor < (nows.foldl nextWrite w).floor ∧ (nows.foldl nextWrite w).srv = none
  | [], _, _, h => absurd rfl h
  | now :: ns, w, hw, _ => by
    have h1 : w.own < (nextWrite w now).own := by simp only [nextWrite, hw]; omega
    have h2 : w.floor < (nextWrite w now).floor := by simp only [nextWrite, hw, Option.getD_none]; omega
    rcases ns with _ | ⟨n, ns⟩
    · exact ⟨h1, h2, rfl⟩
    · have ⟨g1, g2, g3⟩ := writes_go_up (n :: ns) (nextWrite w now) rfl (by simp)
      simp only [List.foldl_cons] at *
      exact ⟨by omega, by omega, g3⟩

/-- Mine was made after the pulled one, whose answer never came: mine is the later. -/
theorem later_than_a_lost_answer (t : Stamped) (nows : List Int) (ts : Int) (ht : t.srv = none) (hn : nows ≠ []) :
    mineIsLater (nows.foldl nextWrite t) t ts = true := by
  simp [mineIsLater, (writes_go_up nows t ht hn).1]

/-- Mine was made after the pulled one was answered, maybe with the clock set back since: the floor tells. -/
theorem later_than_an_answered_one (own floor ts : Int) (now : Int) (nows : List Int) (t : Stamped) :
    mineIsLater ((now :: nows).foldl nextWrite ⟨own, some ts, floor⟩) t ts = true := by
  have h : ts ≤ ((now :: nows).foldl nextWrite ⟨own, some ts, floor⟩).floor := by
    by_cases h : nows = []
    · subst h; exact Int.le_refl ts
    · exact Int.le_of_lt (writes_go_up nows (nextWrite ⟨own, some ts, floor⟩ now) rfl h).2.1
  simp only [mineIsLater, decide_eq_true h, Bool.true_or]

/-- The pulled one was made after mine (on the row beside it, from an app that stopped before it heard the answer). The
    server stamps it past its floor, so mine is the older. -/
theorem older_than_the_next (m : Stamped) (nows : List Int) (ts : Int) (hm : m.srv = none) (hn : nows ≠ [])
    (hs : (nows.foldl nextWrite m).floor < ts) : mineIsLater m (nows.foldl nextWrite m) ts = false := by
  have ⟨h1, h2, _⟩ := writes_go_up nows m hm hn
  simp only [mineIsLater, Bool.or_eq_false_iff, decide_eq_false_iff_not]
  omega

/-- The guess can say otherwise: mine (105) is the older, the server took the later one (110) at 112, and a slow answer
    made the difference 40. -/
example : mineIsLater ⟨105, none, 0⟩ ⟨110, none, 1⟩ 112 = false ∧ 112 < guess 105 40 0 := by decide

/-- A viewer record with a Delete all: whose, and at what time. -/
structure Wipe where
  viewer : Nat
  at_ : Nat
  deriving DecidableEq, Repr

def cutFor (ws : List Wipe) (v : Nat) : Nat := ws.foldl (fun n w => if w.viewer = v then max n w.at_ else n) 0

/-- Which id the server keeps two lines under that it makes one: the one with the older Delete all, then the kept viewer.
    A later copy of that line is judged by this id's Delete all. -/
def keptUnder (ws : List Wipe) (kept other : Nat) : Nat := if cutFor ws other < cutFor ws kept then other else kept

/-- So what one of the two Delete alls left alone stays, whichever of the two ids the line had. -/
theorem kept_under_the_older (ws : List Wipe) (kept other : Nat) :
    cutFor ws (keptUnder ws kept other) = min (cutFor ws kept) (cutFor ws other) := by
  unfold keptUnder; split <;> omega

/-- And the device doesn't work that id out itself: a pulled line says it. With a Delete all it hasn't heard yet it would
    keep the row under another one. -/
example : keptUnder [⟨1, 50⟩] 1 2 = 2 ∧ keptUnder [⟨1, 50⟩, ⟨2, 50⟩] 1 2 = 1 := by decide

/-- The opinion of a row, and the id whose Delete all counts for it. -/
structure Rated where
  made : Nat
  op : Option Op
  deriving DecidableEq, Repr

/-- What the Delete all of its id covers goes off a row (`removeBefore`). -/
def cutRow (ws : List Wipe) (r : Rated) : Rated := { r with op := r.op.filter fun o => decide (cutFor ws r.made < o.at_) }

/-- A pulled line next to the row here: the later opinion, and always the line's own id. -/
def pullLine (mine theirs : Rated) : Rated := ⟨theirs.made, joinReg mine.op theirs.op⟩

/-- Every Delete all of a pull first, then its lines: what is left is the Worker's, or came after the Delete all of the id
    that it was given under. So the joined row needs no second look at a Delete all. Next to a live line `mergeLines` still
    takes one, which finds nothing more; next to a tombstone it must not (below). This is about the opinion, with every
    Delete all known. A session follows the same rule with its start (`merge.js`), and isn't proved here. -/
theorem deletes_before_lines (ws : List Wipe) (mine theirs : Rated) (o : Op)
    (h : (pullLine (cutRow ws mine) theirs).op = some o) :
    theirs.op = some o ∨ (mine.op = some o ∧ cutFor ws mine.made < o.at_) := by
  have one : ∀ a b : Option Op, joinReg a b = some o → a = some o ∨ b = some o := by
    intro a b
    cases a <;> cases b <;> simp only [joinReg, pick] <;> (try split) <;> simp_all
  rcases one _ _ h with h | h
  · right
    simpa [cutRow, Option.filter_eq_some_iff] using h
  · exact Or.inl h

/-- In the order of the changes a line can come first: the record of viewer 1 has its Delete all at 100, and a hide moved it
    behind the line, that was made under 2 and joined into 1. The rating of 90 goes to the other id, and stays. -/
example : let ws : List Wipe := [⟨1, 100⟩]
    let waiting : Rated := ⟨1, some ⟨90, .like, 1⟩⟩
    let line : Rated := ⟨2, none⟩
    cutRow ws (pullLine waiting line) = ⟨2, some ⟨90, .like, 1⟩⟩ ∧ pullLine (cutRow ws waiting) line = ⟨2, none⟩ := by decide

/-- And a second look takes too much: the clear of a tombstone, that the Worker keeps. -/
example : let ws : List Wipe := [⟨1, 100⟩]
    let row : Rated := ⟨1, none⟩
    let tombstone : Rated := ⟨1, some ⟨80, .clear, 2⟩⟩
    cutRow ws (pullLine (cutRow ws row) tombstone) = ⟨1, none⟩ ∧ pullLine (cutRow ws row) tombstone = tombstone := by decide

-- ---------------------------------------------------------------------------
-- 17. A stream judged before its title is known
-- ---------------------------------------------------------------------------

/-! `judged` in `vera/stats/plays.js`. The markers are looked for in the whole text of a stream at once (`veraAdultMarkers`):
    all its names and folders, one after the other, so one that is split over two lines or folders is found too. A marker
    counts unless it is one of the title's own words (`veraStreamAdultMarked`). `flag`: an addon said 18+ of the stream
    itself, which holds unless the title is 18+ anyway. -/

structure Strm where
  markers : List Nat
  flag : Bool

/-- With `own`, the title's own words. The strictest reading is `own = []`: what is used while the title isn't known. -/
def anyMarker (own markers : List Nat) : Bool := markers.any fun w => !own.contains w

def strmMarked (own : List Nat) (s : Strm) : Bool := s.flag || anyMarker own s.markers

/-- What is kept of it: every marker that was found, each once. Not the names they were in. -/
def keptMarkers (s : Strm) : List Nat := s.markers.eraseDups

/-- Without a marker while the title isn't known: without one whatever the title is. Nothing has to be kept. -/
theorem unmarked_for_every_title (own : List Nat) (s : Strm) (h : strmMarked [] s = false) : strmMarked own s = false := by
  simp only [strmMarked, anyMarker, Bool.or_eq_false_iff, List.any_eq_false] at h ⊢
  exact ⟨h.1, fun w hw => absurd (by simp) (h.2 w hw)⟩

/-- The kept markers say the same as the whole stream, once the title is known. -/
theorem kept_says_the_same (own : List Nat) (s : Strm) (hf : s.flag = false) :
    anyMarker own (keptMarkers s) = strmMarked own s := by
  rw [Bool.eq_iff_iff]
  simp only [strmMarked, hf, Bool.false_or, anyMarker, keptMarkers, List.any_eq_true, List.mem_eraseDups]

/-- Looking line by line isn't enough. Word 7 is a marker, and so is 1 followed by 2 (then called 12). A title whose own word
    is 7, with 1 and 2 in two folders: line by line only 7 is found, and the stream would be clean. -/
def finds : List Nat → List Nat
  | 1 :: 2 :: rest => 12 :: finds rest
  | 7 :: rest => 7 :: finds rest
  | _ :: rest => finds rest
  | [] => []

example : let pieces := [[7, 3], [1], [2]]
    anyMarker [7] (pieces.flatMap finds) = false ∧ anyMarker [7] (finds pieces.flatten) = true := by decide

end Vera.WatchDiary
