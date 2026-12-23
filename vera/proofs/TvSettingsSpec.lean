/-!
# The TV's native Settings, Home rows, and Avatar menu rules

The pure rules of `tv/app/src/tv/java/com/notdxbi/dxbi/tv/tvui/settings/TvSettingsRules.kt`
and `tv/app/src/tv/java/com/notdxbi/dxbi/tv/tvui/me/TvMeRules.kt`.

1. **Home rows drawer** (`RowsState`):
   - Pressing OK while nothing is lifted toggles visibility (`hidden`).
   - Holding OK lifts a row; while lifted, Up/Down swaps it with its adjacent row without
     losing, duplicating, or changing the length of the row list.
   - Pressing OK or Back while lifted drops the row without toggling visibility or closing
     the drawer; a second Back closes the drawer.
   - Incoming sync updates never move rows while a row is lifted, and are queued as
     `pendingSync` so dropping catches up cleanly without reverting a deliberate local move.

2. **Settings lock gate & Avatar menu eligibility** (`LockDecision`, `MeItems`, `AccountRow`, `AddonActions`):
   - Unknown (`null`) lock check always fails closed and navigates back (never allows).
   - Locked settings without auto-unlock always prompt for the parental PIN.
   - In Kids mode, the Avatar menu contains only Leave Kids (never Settings, Stats, Party,
     Share, Updates, or Sign in).
   - In Guest mode, account-only rows (Sign out, Cloud sync, Sync server, Encrypted key sync,
     Share your setup) are hidden, while Avatar menu offers Sign in.
   - Protected addons never offer Uninstall.
   - Language ordering puts None first, then ranked common languages, then the rest, as a
     true permutation of the input options.
-/

namespace TvSettings

abbrev Key := Nat

/-! ## 1. Home rows state machine -/

inductive MoveDir where
  | up
  | down
deriving Repr, DecidableEq

structure RowsState where
  order : List Key
  hidden : List Key
  lifted : Option Key := none
  pendingSync : Option (List Key × List Key) := none
deriving Repr, DecidableEq

/-- Swap elements at index `i` and `i + 1` in `xs` (no-op if out of bounds). -/
def swapAdj : List Key → Nat → List Key
  | a :: b :: rest, 0 => b :: a :: rest
  | a :: rest, n + 1 => a :: swapAdj rest n
  | xs, _ => xs

theorem swapAdj_length (xs : List Key) (i : Nat) : (swapAdj xs i).length = xs.length := by
  induction xs generalizing i with
  | nil => simp [swapAdj]
  | cons a rest ih =>
    cases i with
    | zero =>
      cases rest with
      | nil => simp [swapAdj]
      | cons b tail => simp [swapAdj]
    | succ n =>
      cases rest with
      | nil => simp [swapAdj]
      | cons b tail =>
        simpa [swapAdj] using ih n

theorem swapAdj_mem (xs : List Key) (i : Nat) (k : Key) : k ∈ swapAdj xs i ↔ k ∈ xs := by
  induction xs generalizing i with
  | nil => simp [swapAdj]
  | cons a rest ih =>
    cases i with
    | zero =>
      cases rest with
      | nil => simp [swapAdj]
      | cons b tail =>
        simp [swapAdj, or_left_comm]
    | succ n =>
      cases rest with
      | nil => simp [swapAdj]
      | cons b tail =>
        simp [swapAdj, ih n]

def indexOfKey (xs : List Key) (k : Key) : Option Nat :=
  let rec go : List Key → Nat → Option Nat
    | [], _ => none
    | x :: rest, i => if x = k then some i else go rest (i + 1)
  go xs 0

def toggleHidden (hidden : List Key) (k : Key) : List Key :=
  if k ∈ hidden then hidden.filter (· ≠ k) else k :: hidden

def dropLifted (s : RowsState) : RowsState :=
  match s.pendingSync with
  | some (ord, hid) => { order := ord, hidden := hid, lifted := none, pendingSync := none }
  | none => { s with lifted := none }

inductive RowsEvent where
  | ok (key : Key)
  | hold (key : Key)
  | move (dir : MoveDir)
  | back
  | sync (order : List Key) (hidden : List Key)
deriving Repr, DecidableEq

inductive RowsOutcome where
  | stay (state : RowsState)
  | close (state : RowsState)
deriving Repr, DecidableEq

def RowsOutcome.state : RowsOutcome → RowsState
  | .stay s => s
  | .close s => s

def stepRows (s : RowsState) (e : RowsEvent) : RowsOutcome :=
  match e with
  | .ok k =>
    match s.lifted with
    | some _ => .stay (dropLifted s)
    | none => .stay { s with hidden := toggleHidden s.hidden k }
  | .hold k =>
    match s.lifted with
    | some _ => .stay (dropLifted s)
    | none => if k ∈ s.order then .stay { s with lifted := some k } else .stay s
  | .move dir =>
    match s.lifted with
    | none => .stay s
    | some k =>
      match indexOfKey s.order k with
      | none => .stay s
      | some idx =>
        match dir with
        | .up =>
          if idx > 0 then .stay { s with order := swapAdj s.order (idx - 1), pendingSync := none }
          else .stay s
        | .down =>
          if idx + 1 < s.order.length then .stay { s with order := swapAdj s.order idx, pendingSync := none }
          else .stay s
  | .back =>
    match s.lifted with
    | some _ => .stay (dropLifted s)
    | none => .close s
  | .sync nextOrder nextHidden =>
    match s.lifted with
    | some _ => .stay { s with pendingSync := some (nextOrder, nextHidden) }
    | none => .stay { order := nextOrder, hidden := nextHidden, lifted := none, pendingSync := none }

theorem move_noop_when_not_lifted (s : RowsState) (d : MoveDir) (h : s.lifted = none) :
    stepRows s (.move d) = .stay s := by
  simp [stepRows, h]

theorem move_preserves_length (s : RowsState) (d : MoveDir) :
    (stepRows s (.move d)).state.order.length = s.order.length := by
  cases hl : s.lifted with
  | none => simp [stepRows, hl, RowsOutcome.state]
  | some k =>
    cases hi : indexOfKey s.order k with
    | none => simp [stepRows, hl, hi, RowsOutcome.state]
    | some idx =>
      cases d with
      | up =>
        by_cases hgt : idx > 0
        · simp [stepRows, hl, hi, hgt, RowsOutcome.state, swapAdj_length]
        · simp [stepRows, hl, hi, hgt, RowsOutcome.state]
      | down =>
        by_cases hlt : idx + 1 < s.order.length
        · simp [stepRows, hl, hi, hlt, RowsOutcome.state, swapAdj_length]
        · simp [stepRows, hl, hi, hlt, RowsOutcome.state]

theorem move_preserves_mem (s : RowsState) (d : MoveDir) (x : Key) :
    x ∈ (stepRows s (.move d)).state.order ↔ x ∈ s.order := by
  cases hl : s.lifted with
  | none => simp [stepRows, hl, RowsOutcome.state]
  | some k =>
    cases hi : indexOfKey s.order k with
    | none => simp [stepRows, hl, hi, RowsOutcome.state]
    | some idx =>
      cases d with
      | up =>
        by_cases hgt : idx > 0
        · simp [stepRows, hl, hi, hgt, RowsOutcome.state, swapAdj_mem]
        · simp [stepRows, hl, hi, hgt, RowsOutcome.state]
      | down =>
        by_cases hlt : idx + 1 < s.order.length
        · simp [stepRows, hl, hi, hlt, RowsOutcome.state, swapAdj_mem]
        · simp [stepRows, hl, hi, hlt, RowsOutcome.state]

theorem move_keeps_lifted (s : RowsState) (d : MoveDir) :
    (stepRows s (.move d)).state.lifted = s.lifted := by
  cases hl : s.lifted with
  | none => simp [stepRows, hl, RowsOutcome.state]
  | some k =>
    cases hi : indexOfKey s.order k with
    | none => simp [stepRows, hl, hi, RowsOutcome.state]
    | some idx =>
      cases d with
      | up =>
        by_cases hgt : idx > 0 <;> simp [stepRows, hl, hi, hgt, RowsOutcome.state]
      | down =>
        by_cases hlt : idx + 1 < s.order.length <;> simp [stepRows, hl, hi, hlt, RowsOutcome.state]

theorem sync_does_not_move_rows_while_lifted (s : RowsState) (k : Key) (ord hid : List Key)
    (h : s.lifted = some k) :
    (stepRows s (.sync ord hid)).state.order = s.order ∧
    (stepRows s (.sync ord hid)).state.hidden = s.hidden ∧
    (stepRows s (.sync ord hid)).state.lifted = some k ∧
    (stepRows s (.sync ord hid)).state.pendingSync = some (ord, hid) := by
  simp [stepRows, h, RowsOutcome.state]

theorem drop_applies_pending_sync_via_ok (s : RowsState) (k x : Key) (ord hid : List Key)
    (h : s.lifted = some k) :
    stepRows (stepRows s (.sync ord hid)).state (.ok x) =
      .stay { order := ord, hidden := hid, lifted := none, pendingSync := none } := by
  simp [stepRows, dropLifted, h, RowsOutcome.state]

theorem drop_applies_pending_sync_via_back (s : RowsState) (k : Key) (ord hid : List Key)
    (h : s.lifted = some k) :
    stepRows (stepRows s (.sync ord hid)).state .back =
      .stay { order := ord, hidden := hid, lifted := none, pendingSync := none } := by
  simp [stepRows, dropLifted, h, RowsOutcome.state]

theorem ok_while_lifted_without_pending_sync_keeps_local_order (s : RowsState) (k x : Key)
    (h : s.lifted = some k) (hp : s.pendingSync = none) :
    stepRows s (.ok x) = .stay { s with lifted := none } := by
  simp [stepRows, dropLifted, h, hp]

theorem back_drops_before_closing (s : RowsState) (k : Key) (h : s.lifted = some k) :
    stepRows s .back = .stay (dropLifted s) := by
  simp [stepRows, h]

theorem back_closes_when_not_lifted (s : RowsState) (h : s.lifted = none) :
    stepRows s .back = .close s := by
  simp [stepRows, h]

/-! ## 2. Settings lock gate -/

inductive LockCheck where
  | unlocked
  | locked
  | unknown
deriving Repr, DecidableEq

inductive LockDecision where
  | allow
  | promptPin
  | failClosedBack
deriving Repr, DecidableEq

/-- Resolves `stremio.veraLocked()` + auto-unlock check: unknown (`null`) always fails closed. -/
def resolveSettingsLock (check : LockCheck) (autoUnlocked : Bool) : LockDecision :=
  match check with
  | .unlocked => .allow
  | .locked => if autoUnlocked then .allow else .promptPin
  | .unknown => .failClosedBack

theorem unknown_lock_fails_closed (autoUnlocked : Bool) :
    resolveSettingsLock .unknown autoUnlocked = .failClosedBack := rfl

theorem unknown_lock_never_allows (autoUnlocked : Bool) :
    resolveSettingsLock .unknown autoUnlocked ≠ .allow := by
  simp [resolveSettingsLock]

theorem locked_without_autoUnlock_prompts_pin :
    resolveSettingsLock .locked false = .promptPin := rfl

theorem locked_with_autoUnlock_allows :
    resolveSettingsLock .locked true = .allow := rfl

theorem unlocked_allows (autoUnlocked : Bool) :
    resolveSettingsLock .unlocked autoUnlocked = .allow := rfl

/-! ## 3. Avatar menu, guest rows, addon uninstall, and language ordering -/

inductive MeItem where
  | stats
  | party
  | share
  | updates
  | settings
  | who
  | leaveKids
  | signIn
deriving Repr, DecidableEq

def meMenuItems (inKids guest : Bool) : List MeItem :=
  if inKids then
    [.leaveKids]
  else
    let base : List MeItem := [.stats, .party]
    let shareItem : List MeItem := if guest then [] else [.share]
    let tail : List MeItem := [.updates, .settings, .who]
    let signInItem : List MeItem := if guest then [.signIn] else []
    base ++ shareItem ++ tail ++ signInItem

theorem kids_menu_only_leaveKids (guest : Bool) :
    meMenuItems true guest = [.leaveKids] := by
  simp [meMenuItems]

theorem kids_menu_has_no_settings (guest : Bool) :
    MeItem.settings ∉ meMenuItems true guest := by
  simp [meMenuItems]

theorem guest_menu_has_no_share :
    MeItem.share ∉ meMenuItems false true := by
  simp [meMenuItems]

theorem guest_menu_has_signIn :
    MeItem.signIn ∈ meMenuItems false true := by
  simp [meMenuItems]

theorem signedIn_menu_has_share_not_signIn :
    MeItem.share ∈ meMenuItems false false ∧ MeItem.signIn ∉ meMenuItems false false := by
  simp [meMenuItems]

/-- Whether an account-only setting row is visible. -/
def showAccountRow (guest : Bool) : Bool := !guest

theorem guest_hides_account_row : showAccountRow true = false := rfl

/-- Whether an addon offers Uninstall. -/
def canUninstallAddon (installed isProtected : Bool) : Bool := installed && !isProtected

theorem protected_addon_never_uninstalls (installed : Bool) :
    canUninstallAddon installed true = false := by
  cases installed <;> rfl

/-- Rank of a language option within `common` (`none` = 0, common code = its index in `common`). -/
def langRank (common : List Key) : Option Key → Nat
  | none => 0
  | some c => (indexOfKey common c).getD common.length

def insertByRank (common : List Key) (x : Option Key) : List (Option Key) → List (Option Key)
  | [] => [x]
  | y :: ys =>
    if langRank common x ≤ langRank common y then x :: y :: ys
    else y :: insertByRank common x ys

def sortByRank (common : List Key) : List (Option Key) → List (Option Key)
  | [] => []
  | x :: xs => insertByRank common x (sortByRank common xs)

theorem insertByRank_perm (common : List Key) (x : Option Key) (xs : List (Option Key)) :
    List.Perm (insertByRank common x xs) (x :: xs) := by
  induction xs with
  | nil => simp [insertByRank]
  | cons y ys ih =>
    simp only [insertByRank]
    split
    · exact List.Perm.refl _
    · exact (List.Perm.cons y ih).trans (List.Perm.swap x y ys)

theorem sortByRank_perm (common : List Key) (xs : List (Option Key)) :
    List.Perm (sortByRank common xs) xs := by
  induction xs with
  | nil => simp [sortByRank]
  | cons x xs ih =>
    simp only [sortByRank]
    exact (insertByRank_perm common x (sortByRank common xs)).trans (List.Perm.cons x ih)

private theorem filter_partition_perm {α : Type} (p : α → Bool) (xs : List α) :
    List.Perm (xs.filter p ++ xs.filter (fun x => !p x)) xs := by
  induction xs with
  | nil => simp
  | cons x xs ih =>
    cases hp : p x with
    | true =>
      simp only [List.filter_cons, hp, Bool.not_true]
      exact List.Perm.cons x ih
    | false =>
      simp only [List.filter_cons, hp, Bool.not_false]
      exact List.perm_middle.trans (List.Perm.cons x ih)

/-- Mirrors `tvOrderLanguageOptions`: `none` ("None") first, then `common` ranked by index, then rest. -/
def orderLanguages (common : List Key) (all : List (Option Key)) : List (Option Key) :=
  let nones := all.filter (·.isNone)
  let nonNull := all.filter (·.isSome)
  let isCommon : Option Key → Bool
    | some c => decide (c ∈ common)
    | none => false
  let first := sortByRank common (nonNull.filter isCommon)
  let rest := nonNull.filter (fun o => !isCommon o)
  nones ++ first ++ rest

theorem orderLanguages_perm (common : List Key) (all : List (Option Key)) :
    List.Perm (orderLanguages common all) all := by
  unfold orderLanguages
  dsimp only
  let nones := all.filter (·.isNone)
  let nonNull := all.filter (·.isSome)
  let isCommon : Option Key → Bool := fun
    | some c => decide (c ∈ common)
    | none => false
  have h1 : List.Perm (sortByRank common (nonNull.filter isCommon) ++ nonNull.filter (fun o => !isCommon o)) nonNull :=
    (List.Perm.append_right _ (sortByRank_perm common _)).trans (filter_partition_perm isCommon nonNull)
  have h2 : List.Perm (nones ++ (sortByRank common (nonNull.filter isCommon) ++ nonNull.filter (fun o => !isCommon o))) (nones ++ nonNull) :=
    List.Perm.append_left nones h1
  have hnonNull : nonNull = all.filter (fun o => !o.isNone) := by
    change all.filter (·.isSome) = all.filter (fun o => !o.isNone)
    congr 1
    funext o
    cases o <;> rfl
  have h3 : List.Perm (nones ++ nonNull) all := by
    rw [hnonNull]
    exact filter_partition_perm (·.isNone) all
  rw [List.append_assoc]
  exact h2.trans h3

theorem orderLanguages_mem (common : List Key) (all : List (Option Key)) (x : Option Key) :
    x ∈ orderLanguages common all ↔ x ∈ all :=
  (orderLanguages_perm common all).mem_iff

theorem orderLanguages_length (common : List Key) (all : List (Option Key)) :
    (orderLanguages common all).length = all.length :=
  (orderLanguages_perm common all).length_eq

theorem orderLanguages_none_head (common : List Key) (all : List (Option Key))
    (h : none ∈ all) :
    (orderLanguages common all).head? = some none := by
  unfold orderLanguages
  dsimp only
  have hne : (all.filter (·.isNone)) ≠ [] := by
    intro hemp
    have : none ∈ all.filter (·.isNone) := List.mem_filter.mpr ⟨h, rfl⟩
    rw [hemp] at this
    exact List.not_mem_nil this
  cases hf : all.filter (·.isNone) with
  | nil => exact absurd hf hne
  | cons a rest =>
    have ha : a ∈ all.filter (·.isNone) := by rw [hf]; exact List.mem_cons_self
    have his : a.isNone = true := (List.mem_filter.mp ha).2
    cases a with
    | none => simp
    | some _ => simp at his

end TvSettings
