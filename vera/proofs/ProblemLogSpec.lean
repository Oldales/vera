/-
  What problem logs may take of the sync server's day (vera/sync/worker/logs.js, vera/sync/log-client.js).

  Cloudflare's free plan has 100,000 requests and 100,000 written rows a day for everything, and sync needs most of both.
  What has to hold:
  * `never_raised`, `parts_in_order`: the server's own setting only lowers the day's total, and timings stop before
    other entries, those before crashes and reports.
  * `account_leaves_room`: one account can't take the whole day.
  * `once_a_day`: an app that was told the day is full sends that kind again on a later day only, so a full log costs a
    device one request a kind and day, however much goes wrong on it (`full_day_requests`).
-/

namespace ProblemLog

/-! ## 1. The day's rows -/

/-- The usual total, and what the server's own setting makes of it -/
def daily (usual : Nat) : Option Nat → Nat
  | none => usual
  | some set => min set usual

def ordinary (day : Nat) : Nat := day * 8 / 10
def timing (day : Nat) : Nat := ordinary day / 2

/-- One account's part: a quarter of the total where that is less than its usual limit -/
def account (usual day : Nat) : Nat := min usual (day / 4)

theorem never_raised (usual : Nat) (set : Option Nat) : daily usual set ≤ usual := by
  cases set <;> simp [daily]; omega

theorem parts_in_order (day : Nat) : timing day ≤ ordinary day ∧ ordinary day ≤ day := by
  simp only [timing, ordinary]; omega

theorem account_leaves_room (usual day : Nat) : 4 * account usual day ≤ day := by
  simp only [account]; omega

/-! ## 2. When a full log is asked again -/

/-- The start of the next day, and a part of it so that not every device comes at once -/
def fullUntil (dayMs now spread : Nat) : Nat := (now / dayMs + 1) * dayMs + spread

theorem once_a_day (dayMs now spread : Nat) (h : 0 < dayMs) (at_ : Nat) (later : fullUntil dayMs now spread ≤ at_) :
    now / dayMs < at_ / dayMs := by
  have h1 : (now / dayMs + 1) * dayMs ≤ at_ := by simp only [fullUntil] at later; omega
  have h2 : now / dayMs + 1 ≤ at_ / dayMs := (Nat.le_div_iff_mul_le h).mpr h1
  omega

/-- The sends of one kind that were each answered with "full": no two are on one day -/
def Spaced (dayMs : Nat) : List Nat → Prop
  | [] => True
  | [_] => True
  | a :: b :: rest => (∃ spread, fullUntil dayMs a spread ≤ b) ∧ Spaced dayMs (b :: rest)

theorem full_day_requests (dayMs : Nat) (h : 0 < dayMs) : ∀ (a : Nat) (rest : List Nat), Spaced dayMs (a :: rest) →
    ∀ b ∈ rest, a / dayMs < b / dayMs
  | _, [], _, _, hb => by simp at hb
  | a, c :: rest, hs, b, hb => by
    obtain ⟨⟨spread, hc⟩, hrest⟩ := hs
    have hac := once_a_day dayMs a spread h c hc
    rcases List.mem_cons.mp hb with rfl | hin
    · exact hac
    · exact Nat.lt_trans hac (full_day_requests dayMs h c rest hrest b hin)

end ProblemLog
