/-!
# Native TV Search: query editing, Back, right-pane focus target, Kids rules, view phases, and phone parity

The pure rules of `tv/app/src/tv/java/com/notdxbi/dxbi/tv/tvui/search/TvSearchRules.kt`
(checked by `tv/app/src/testTv/java/com/notdxbi/dxbi/tv/tvui/TvSearchRulesTest.kt`).

- **Query editing** (`appendChar`, `backspace`, `clearQuery`): leading spaces are dropped so pressing Space on an empty
  field never starts a blank query; `backspace` shrinks non-empty queries by 1; `clearQuery` always resets to empty.
- **View phases** (`viewPhase`): queries shorter than 2 trimmed characters show the idle screen; once 2+ characters are
  typed, any hits or people show `results` (even if an addon failed), `allFailed` only shows when nothing matched and
  every source failed, and `closeTo` is shown only in `empty` (never alongside hits).
- **Right-pane target** (`rightTarget`): pressing Right from the keyboard enters the first non-empty group in the right
  pane in fixed priority order (`hit`, `pp`, `gr`, `missed`, `err`, `recent`, `sm`, `sg`, `sb`), or `none` while loading.
- **Back** (`backToKeyboard`, on zones; `TvSearchRules.kt` tells a control's zone from its id): Back from any control in the right pane—both typed results and idle discovery—always returns
  to the keyboard first (`TvStep.TO_KEYBOARD`).
- **Kids rules** (`showMoods`, `opensDiscover`, `filterStudios`): Kids hides Moods, keeps only `kidsSafe` studios, and
  never opens Discover from any Search action.
- **Phone parity** (`splitTopAndMore`): promoting `hero` (or the first ranked title when `matching` is true) to Top Hit
  and showing the rest in More matches preserves the exact ranked sequence `[hero] ++ rest` shown by the phone. This is
  the split only: the ranking itself, the 300 ms wait and the 15 s timer are not modelled here.
-/

namespace TvSearch

/-! ## Query editing -/

/-- Append one character to the search query, dropping leading whitespace. -/
def appendChar (q : List Char) (c : Char) : List Char :=
  if q.isEmpty && c.isWhitespace then [] else q ++ [c]

def backspace (q : List Char) : List Char :=
  q.dropLast

def clearQuery : List Char := []

theorem appendChar_no_leading_space (c : Char) (hw : c.isWhitespace = true) :
    appendChar [] c = [] := by
  simp [appendChar, hw]

theorem appendChar_nonspace_nonempty (q : List Char) (c : Char) (hw : c.isWhitespace = false) :
    (appendChar q c).length = q.length + 1 := by
  simp [appendChar, hw]

theorem backspace_append_nonspace (q : List Char) (c : Char) (hw : c.isWhitespace = false) :
    backspace (appendChar q c) = q := by
  simp [appendChar, backspace, hw]

theorem backspace_empty : backspace [] = [] := rfl

/-- Hardware Backspace on an empty query triggers Back; otherwise it deletes one character. -/
def hardwareDeleteGoesBack (q : List Char) : Bool := q.isEmpty

theorem hardwareDelete_empty_goes_back : hardwareDeleteGoesBack [] = true := rfl

theorem hardwareDelete_nonempty_deletes (c : Char) (cs : List Char) :
    hardwareDeleteGoesBack (c :: cs) = false := rfl

/-! ## View phase & Close-to eligibility -/

inductive AnswerView where
  | loading | results | empty | allFailed | partialFailed
deriving Repr, DecidableEq

inductive SearchPhase where
  | idle | loading | results | empty | allFailed
deriving Repr, DecidableEq

def effectiveAnswer (answer : AnswerView) (timedOut : Bool) : AnswerView :=
  if timedOut && answer == .loading then .allFailed else answer

def viewPhase (trimmedLen : Nat) (hasHits hasPeople searching : Bool) (answer : AnswerView) : SearchPhase :=
  if trimmedLen < 2 then .idle
  else if hasHits || hasPeople then .results
  else if searching || answer == .loading then .loading
  else if answer == .allFailed then .allFailed
  else .empty

def showCloseTo (phase : SearchPhase) : Bool :=
  phase == .empty

theorem timeout_loading_is_allFailed : effectiveAnswer .loading true = .allFailed := rfl

theorem timeout_preserves_nonloading (v : AnswerView) (t : Bool) (h : v ≠ .loading) :
    effectiveAnswer v t = v := by
  cases v <;> simp_all [effectiveAnswer]

theorem timeout_with_hits_still_results (n : Nat) (hn : 2 ≤ n) (p : Bool) :
    viewPhase n true p false (effectiveAnswer .loading true) = .results := by
  have hlt : ¬ n < 2 := by omega
  simp [viewPhase, hlt]

theorem timeout_no_hits_is_allFailed (n : Nat) (hn : 2 ≤ n) :
    viewPhase n false false false (effectiveAnswer .loading true) = .allFailed := by
  have hlt : ¬ n < 2 := by omega
  simp [viewPhase, effectiveAnswer, hlt]

theorem short_query_is_idle (n : Nat) (h : n < 2) (a b c : Bool) (v : AnswerView) :
    viewPhase n a b c v = .idle := by
  simp [viewPhase, h]

theorem hits_always_results (n : Nat) (hn : 2 ≤ n) (p s : Bool) (v : AnswerView) :
    viewPhase n true p s v = .results := by
  have hlt : ¬ n < 2 := by omega
  simp [viewPhase, hlt]

theorem closeTo_never_with_hits (n : Nat) (hn : 2 ≤ n) (p s : Bool) (v : AnswerView) :
    showCloseTo (viewPhase n true p s v) = false := by
  rw [hits_always_results n hn p s v]
  rfl

theorem closeTo_only_empty (phase : SearchPhase) :
    showCloseTo phase = true ↔ phase = .empty := by
  cases phase <;> simp [showCloseTo]

theorem allFailed_requires_no_hits (n : Nat) (hHits hPeople s : Bool) (v : AnswerView)
    (h : viewPhase n hHits hPeople s v = .allFailed) :
    2 ≤ n ∧ hHits = false ∧ hPeople = false ∧ s = false ∧ v = .allFailed := by
  unfold viewPhase at h
  split at h
  · cases h
  · next hge =>
    split at h
    · cases h
    · next hnp =>
      split at h
      · cases h
      · next hns =>
        split at h
        · next haf =>
          have h1 : 2 ≤ n := by omega
          have h2 : hHits = false ∧ hPeople = false := by
            cases hHits <;> cases hPeople <;> simp at hnp ⊢
          have h3 : s = false := by
            cases s <;> simp at hns ⊢
          have h4 : v = .allFailed := by
            simpa using haf
          exact ⟨h1, h2.1, h2.2, h3, h4⟩
        · cases h

/-! ## Right-pane target priority -/

inductive RightGroup where
  | hit | pp | gr | missed | err | recent | sm | sg | sb
deriving Repr, DecidableEq

def rightOrder : List RightGroup :=
  [.hit, .pp, .gr, .missed, .err, .recent, .sm, .sg, .sb]

def rightTarget (present : RightGroup → Bool) : Option RightGroup :=
  rightOrder.find? present

theorem rightTarget_present {present : RightGroup → Bool} {g : RightGroup}
    (h : rightTarget present = some g) : present g = true :=
  List.find?_some h

theorem rightTarget_some_if_any (present : RightGroup → Bool) (g : RightGroup) (hg : present g = true) :
    (rightTarget present).isSome = true := by
  rw [rightTarget, List.find?_isSome]
  refine ⟨g, ?_, hg⟩
  cases g <;> simp [rightOrder]

theorem rightTarget_none_iff (present : RightGroup → Bool) :
    rightTarget present = none ↔ ∀ g, present g = false := by
  constructor
  · intro h g
    have hmem : g ∈ rightOrder := by cases g <;> simp [rightOrder]
    have hf := List.find?_eq_none.mp h g hmem
    cases hp : present g with
    | false => rfl
    | true => exact absurd hp hf
  · intro hall
    rw [rightTarget, List.find?_eq_none]
    intro g _
    simp [hall g]

/-! ## Back target classification -/

inductive ControlZone where
  | topBar | keyboard | rightIdle | rightTyped
deriving Repr, DecidableEq

/-- Back from anywhere in the right pane returns to the keyboard first, even when nothing is typed. -/
def backToKeyboard (zone : ControlZone) : Bool :=
  match zone with
  | .rightIdle | .rightTyped => true
  | .topBar | .keyboard => false

theorem back_from_right_always_keyboard (zone : ControlZone)
    (h : zone = .rightIdle ∨ zone = .rightTyped) : backToKeyboard zone = true := by
  rcases h with rfl | rfl <;> rfl

theorem back_from_keyboard_or_bar_leaves (zone : ControlZone)
    (h : zone = .keyboard ∨ zone = .topBar) : backToKeyboard zone = false := by
  rcases h with rfl | rfl <;> rfl

/-! ## Kids eligibility & Discover isolation -/

inductive SearchAction where
  | openMood | openGenre | openStudio | openPerson | openTitle | setQuery
deriving Repr, DecidableEq

def showMoods (kids : Bool) : Bool := !kids

def maxIdleMoods : Nat := 6

def idleMoods {α : Type} (kids : Bool) (moods : List α) : List α :=
  if showMoods kids then moods.take maxIdleMoods else []

theorem kids_idleMoods_empty {α : Type} (moods : List α) :
    idleMoods true moods = [] := rfl

theorem adult_idleMoods_capped {α : Type} (moods : List α) :
    (idleMoods false moods).length ≤ 6 := by
  simp [idleMoods, showMoods, maxIdleMoods]
  omega

def opensDiscover (kids : Bool) (action : SearchAction) : Bool :=
  if kids then false
  else match action with
  | .openMood | .openGenre | .openStudio | .openPerson => true
  | .openTitle | .setQuery => false

structure Studio where
  id : Nat
  kidsSafe : Bool
deriving Repr, DecidableEq

def filterStudios (kids : Bool) (studios : List Studio) : List Studio :=
  studios.filter (fun s => !kids || s.kidsSafe)

theorem kids_hides_moods : showMoods true = false := rfl

theorem kids_never_opens_discover (action : SearchAction) : opensDiscover true action = false := rfl

theorem kids_studios_all_safe (studios : List Studio) (s : Studio)
    (hs : s ∈ filterStudios true studios) : s.kidsSafe = true := by
  simp [filterStudios] at hs
  exact hs.2

/-! ## Top hit + More matches parity with phone -/

/-- Phone displayed list: `hero` first (if present), followed by the rest of `ordered` without `hero`. -/
def phoneDisplayOrder {α : Type} [BEq α] (ordered : List α) (hero : Option α) : List α :=
  match hero with
  | none => ordered
  | some h => h :: ordered.filter (· != h)

/-- TV split into Top Hit card and More matches grid. -/
def tvSplit {α : Type} [BEq α] (ordered : List α) (hero : Option α) (matching : Bool) : Option α × List α :=
  let top := if matching then (hero <|> ordered.head?) else none
  let more := match top with
    | none => ordered
    | some t => ordered.filter (· != t)
  (top, more)

def tvDisplayOrder {α : Type} [BEq α] (ordered : List α) (hero : Option α) (matching : Bool) : List α :=
  let (top, more) := tvSplit ordered hero matching
  match top with
  | none => more
  | some t => t :: more

/-- When a distinct ranked list has an exact `hero` (or no hero), TV's `[top] ++ more` is identical to phone's order. -/
theorem tv_matches_phone_order {α : Type} [BEq α] [LawfulBEq α]
    (ordered : List α) (hero : Option α) (matching : Bool) (hnodup : ordered.Nodup) :
    (hero = none → tvDisplayOrder ordered hero matching = phoneDisplayOrder ordered hero) ∧
    (matching = true → tvDisplayOrder ordered hero matching = phoneDisplayOrder ordered hero) := by
  constructor
  · intro hnone
    subst hnone
    cases matching with
    | false => simp [tvDisplayOrder, tvSplit, phoneDisplayOrder]
    | true =>
      cases ordered with
      | nil => simp [tvDisplayOrder, tvSplit, phoneDisplayOrder]
      | cons a tail =>
        have hnotmem : a ∉ tail := (List.nodup_cons.mp hnodup).1
        have hfilt : tail.filter (· != a) = tail := by
          apply List.filter_eq_self.mpr
          intro x hx
          simp only [bne_iff_ne, ne_eq]
          intro heq
          exact hnotmem (heq ▸ hx)
        simp [tvDisplayOrder, tvSplit, phoneDisplayOrder, hfilt]
  · intro hmatch
    subst hmatch
    cases hero with
    | some h =>
      simp [tvDisplayOrder, tvSplit, phoneDisplayOrder]
    | none =>
      cases ordered with
      | nil => simp [tvDisplayOrder, tvSplit, phoneDisplayOrder]
      | cons a tail =>
        have hnotmem : a ∉ tail := (List.nodup_cons.mp hnodup).1
        have hfilt : tail.filter (· != a) = tail := by
          apply List.filter_eq_self.mpr
          intro x hx
          simp only [bne_iff_ne, ne_eq]
          intro heq
          exact hnotmem (heq ▸ hx)
        simp [tvDisplayOrder, tvSplit, phoneDisplayOrder, hfilt]

end TvSearch
