/-
  The size check of a sync that saves (vera/sync/worker/index.js). It runs on what is about to be stored in the place of what
  was read (SyncStoreSpec.lean), so "the same transaction" below is that one row's swap. Before 0009 a database
  trigger did it (tools/profile-sync/migrations/0007_size_once.sql).

  A save first writes everything it was sent and checks the account's size once, in the same transaction. Only when
  that fails is it undone and done again item by item, where what doesn't fit is refused (`keep` below).

  What has to hold:
  * `quick_refuses_nothing`: when the one check passes, going item by item would have refused nothing, so an app gets
    the same answer either way.
  * `careful_fits`: what going item by item keeps never makes an account bigger than allowed, so its own check at the
    end only fails when another device wrote in between.
  * `checked_fits`: whatever other devices did, an account is within its limit after every save that went in.

  Room counts bytes; rows are the same rule with a growth of 0 or 1 (`rows_*`).
-/

namespace SyncQuota

/-- One item to save: whether it is one of the urgent ones, and how many bytes the account grows by (or shrinks). -/
structure Write where
  urgent : Bool
  delta : Int

/-- What an item may fill the account up to: the last part (`reserve`) is for the urgent ones. -/
def cap (max reserve : Int) (w : Write) : Int := if w.urgent then max else max - reserve

/-- An item that doesn't fit. One that shrinks the account always does. -/
def refused (max reserve room : Int) (w : Write) : Bool := decide (0 < w.delta) && decide (cap max reserve w < room + w.delta)

/-- Item by item: what is refused, and the room taken by the rest. -/
def careful (max reserve : Int) : Int → List Write → List Write × Int
  | room, [] => ([], room)
  | room, w :: ws =>
    if refused max reserve room w then
      let r := careful max reserve room ws
      (w :: r.1, r.2)
    else careful max reserve (room + w.delta) ws

def total : List Write → Int
  | [] => 0
  | w :: ws => w.delta + total ws

/-- The limit of the one check: the whole account only when nothing that grows it is ordinary. -/
def quickLimit (max reserve : Int) (ws : List Write) : Int :=
  if ws.any (fun w => decide (0 < w.delta) && !w.urgent) then max - reserve else max

/-- The Worker sorts what shrinks the account to the front. -/
def ShrinksFirst : List Write → Prop
  | [] => True
  | w :: ws => (0 < w.delta → ∀ x ∈ ws, 0 < x.delta) ∧ ShrinksFirst ws

theorem total_nonneg : ∀ ws : List Write, (∀ x ∈ ws, 0 < x.delta) → 0 ≤ total ws
  | [], _ => by simp [total]
  | w :: ws, h => by
    have h1 := h w (by simp)
    have h2 := total_nonneg ws (fun x hx => h x (by simp [hx]))
    simp only [total]; omega

theorem limit_le_max (max reserve : Int) (hr : 0 ≤ reserve) (ws : List Write) : quickLimit max reserve ws ≤ max := by
  unfold quickLimit; split <;> omega

/-- Every item that grows the account may fill it at least up to the one check's limit. -/
theorem limit_le_cap (max reserve : Int) (hr : 0 ≤ reserve) (ws : List Write) (w : Write) (hw : w ∈ ws)
    (hd : 0 < w.delta) : quickLimit max reserve ws ≤ cap max reserve w := by
  unfold cap
  cases hu : w.urgent
  · have : ws.any (fun w => decide (0 < w.delta) && !w.urgent) = true :=
      List.any_eq_true.mpr ⟨w, hw, by simp [hd, hu]⟩
    simp [quickLimit, this]
  · simpa using limit_le_max max reserve hr ws

theorem nothing_refused (max reserve limit : Int) : ∀ (ws : List Write) (room : Int), ShrinksFirst ws →
    (∀ w ∈ ws, 0 < w.delta → limit ≤ cap max reserve w) → room + total ws ≤ limit →
    careful max reserve room ws = ([], room + total ws)
  | [], room, _, _, _ => by simp [careful, total]
  | w :: ws, room, hs, hc, hfit => by
    simp only [total] at hfit
    have hno : refused max reserve room w = false := by
      by_cases hd : 0 < w.delta
      · have h1 := hc w (by simp) hd
        have h2 := total_nonneg ws (hs.1 hd)
        have : ¬ cap max reserve w < room + w.delta := by omega
        simp [refused, this]
      · simp [refused, hd]
    have ih := nothing_refused max reserve limit ws (room + w.delta) hs.2
      (fun x hx => hc x (by simp [hx])) (by omega)
    have e : room + w.delta + total ws = room + (w.delta + total ws) := by omega
    simp [careful, hno, ih, total, e]

/-- The one check passed: item by item nothing would have been refused, and the account ends up the same size. -/
theorem quick_refuses_nothing (max reserve room : Int) (hr : 0 ≤ reserve) (ws : List Write) (hs : ShrinksFirst ws)
    (hfit : room + total ws ≤ quickLimit max reserve ws) :
    careful max reserve room ws = ([], room + total ws) :=
  nothing_refused max reserve _ ws room hs (fun w hw hd => limit_le_cap max reserve hr ws w hw hd) hfit

/-- Item by item never fills an account past its limit. -/
theorem careful_fits (max reserve : Int) (hr : 0 ≤ reserve) : ∀ (ws : List Write) (room : Int), room ≤ max →
    (careful max reserve room ws).2 ≤ max
  | [], room, h => by simpa [careful] using h
  | w :: ws, room, h => by
    unfold careful
    by_cases hx : refused max reserve room w = true
    · simp only [hx, ite_true]
      exact careful_fits max reserve hr ws room h
    · have hle : room + w.delta ≤ max := by
        simp only [refused, Bool.and_eq_true, decide_eq_true_eq, not_and] at hx
        have hc : cap max reserve w ≤ max := by unfold cap; split <;> omega
        by_cases hd : 0 < w.delta
        · have := hx hd; omega
        · omega
      simp only [hx]
      exact careful_fits max reserve hr ws (room + w.delta) hle

/-! ### Other devices

  A save is one transaction: it goes in only when the account it leaves behind is within the limit it was checked with. -/

/-- One save against the account as it is then, not as the Worker read it: `size` before, `next` after, `limit` checked. -/
def commit (size next limit : Int) : Int := if next ≤ limit then next else size

theorem checked_fits (max size : Int) (h : size ≤ max) : ∀ saves : List (Int × Int),
    (∀ s ∈ saves, s.2 ≤ max) → saves.foldl (fun size s => commit size s.1 s.2) size ≤ max
  | [], _ => h
  | s :: rest, hs => by
    have h1 := hs s (by simp)
    have : commit size s.1 s.2 ≤ max := by unfold commit; split <;> omega
    exact checked_fits max _ this rest (fun x hx => hs x (by simp [hx]))

/-! ### Rows: an item that is new grows the account by one -/

/-- The Worker's rule, `rows >= limit` refuses, is the rule above for a growth of 1. -/
theorem rows_rule (limit rows : Int) : limit ≤ rows ↔ limit < rows + 1 := by omega

/-! ### Examples, in KB: 1024 in all, the last 128 for the urgent ones -/

-- an ordinary item that fits below the reserve: the one check is enough
example : (careful 1024 128 800 [⟨false, 50⟩]).1.length = 0 ∧ 800 + total [⟨false, 50⟩] ≤ quickLimit 1024 128 [⟨false, 50⟩] := by decide
-- it would go into the reserve: the one check fails, and item by item it is refused
example : (careful 1024 128 880 [⟨false, 50⟩]).1.length = 1 ∧ ¬ 880 + total [⟨false, 50⟩] ≤ quickLimit 1024 128 [⟨false, 50⟩] := by decide
-- an urgent one may use the reserve
example : 880 + total [⟨true, 50⟩] ≤ quickLimit 1024 128 [⟨true, 50⟩] := by decide
-- the one check may fail where item by item fits everything: that only costs a second try
example : (careful 1024 128 800 [⟨false, 50⟩, ⟨true, 100⟩]).1.length = 0 ∧
    ¬ 800 + total [⟨false, 50⟩, ⟨true, 100⟩] ≤ quickLimit 1024 128 [⟨false, 50⟩, ⟨true, 100⟩] := by decide

end SyncQuota
