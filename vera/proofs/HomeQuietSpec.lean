/-!
# Quiet Home updates

Home opens with the rows it saved and asks for new ones. This spec fixes what
happens to the screen when the new rows arrive while someone is looking: the
rows on screen stay as they are and where they are, everything off screen takes
the new answer. The Kotlin function `veraSettleHome` in
`phone/ui/home/VeraHomeQuiet.kt` mirrors it and `VeraHomeQuietTest` checks the
same cases.

* `shown`   — the rows Home shows now.
* `wanted`  — the rows Home would show if it opened now.
* `visible` — the keys of the rows on screen.
* `pinned`  — something above the rows (the billboard, Continue Watching) is on
  screen too, so nothing may be put between it and the first visible row.

When Home takes the new rows whole (just opened, another viewer, filter, layout
or rules) the caller passes no visible keys. After a pull to refresh it does so
for every answer until the last one is in (`answers`).
-/

namespace HomeQuiet

structure Row where
  key : Nat
  content : Nat
  /-- The row has titles (false: still loading). -/
  filled : Bool
deriving Repr, DecidableEq

def hasKey (rows : List Row) (k : Nat) : Bool := rows.any (fun r => r.key == k)

def find (rows : List Row) (k : Nat) : Option Row := rows.find? (fun r => r.key == k)

/-- The rows on screen. -/
def held (shown : List Row) (visible : List Nat) : List Row :=
  shown.filter (fun r => visible.contains r.key)

/-- What the rows on screen become: titles stay, a loading row takes its answer (or leaves). -/
def keep (wanted h : List Row) : List Row :=
  h.filterMap (fun r => if r.filled then some r else find wanted r.key)

/-- An off-screen row's new version, unless that is only a loading row over titles. -/
def fresher (shown : List Row) (r : Row) : Row :=
  match find shown r.key with
  | some o => if o.filled && !r.filled then o else r
  | none => r

/-- The rows put above the ones on screen. -/
def before (v rest : List Row) (pinned : Bool) : List Row :=
  if pinned || !(rest.any (fun r => hasKey v r.key)) then []
  else rest.takeWhile (fun r => !hasKey v r.key)

def settle (shown wanted : List Row) (visible : List Nat) (pinned : Bool) : List Row :=
  let h := held shown visible
  if h.any (fun r => r.filled) then
    let v := keep wanted h
    let rest := wanted.map (fresher shown)
    let b := before v rest pinned
    b ++ v ++ (rest.drop b.length).filter (fun r => !hasKey v r.key)
  else wanted

/-! ## Helpers -/

theorem hasKey_iff (rows : List Row) (k : Nat) :
    hasKey rows k = true ↔ k ∈ rows.map Row.key := by
  simp [hasKey]

theorem find_key {rows : List Row} {k : Nat} {r : Row} (h : find rows k = some r) :
    r.key = k := by
  have := List.find?_some h
  simpa using this

theorem fresher_key (shown : List Row) (r : Row) : (fresher shown r).key = r.key := by
  unfold fresher
  split
  · rename_i o ho
    split
    · exact find_key ho
    · rfl
  · rfl

theorem rest_keys (shown wanted : List Row) :
    (wanted.map (fresher shown)).map Row.key = wanted.map Row.key := by
  simp [List.map_map, Function.comp_def, fresher_key]

theorem before_prefix (v rest : List Row) (pinned : Bool) : before v rest pinned <+: rest := by
  unfold before
  split
  · exact List.nil_prefix
  · exact List.takeWhile_prefix _

theorem before_apart (v rest : List Row) (pinned : Bool) (r : Row)
    (h : r ∈ before v rest pinned) : hasKey v r.key = false := by
  unfold before at h
  split at h
  · simp at h
  · have := List.all_eq_true.mp (List.all_takeWhile (l := rest) (p := fun r => !hasKey v r.key)) r h
    simpa using this

theorem split_rest (v rest : List Row) (pinned : Bool) :
    before v rest pinned ++ rest.drop (before v rest pinned).length = rest :=
  List.prefix_iff_eq_append.mp (before_prefix v rest pinned)

/-- The keys on screen keep their order, with some possibly gone. -/
theorem keep_keys_sublist (wanted : List Row) : ∀ h : List Row,
    ((keep wanted h).map Row.key).Sublist (h.map Row.key)
  | [] => by simp [keep]
  | r :: t => by
      have ih := keep_keys_sublist wanted t
      unfold keep at ih ⊢
      rw [List.filterMap_cons]
      split
      · exact ih.cons _
      · rename_i b hb
        have hk : b.key = r.key := by
          split at hb
          · cases hb; rfl
          · exact find_key hb
        simp only [List.map_cons, hk]
        exact ih.cons_cons _

/-! ## The rules -/

/-- With no titles on screen (a first load, or a fresh open) Home shows exactly the new rows. -/
theorem fresh_takes_all (shown wanted : List Row) (visible : List Nat) (pinned : Bool)
    (h : (held shown visible).any (fun r => r.filled) = false) :
    settle shown wanted visible pinned = wanted := by
  simp [settle, h]

theorem no_visible_takes_all (shown wanted : List Row) (pinned : Bool) :
    settle shown wanted [] pinned = wanted := by
  apply fresh_takes_all
  simp [held]

/-- One answer after another, each with the rows on screen at that moment. -/
def answers (pulled : Bool) (shown : List Row) : List (List Row × List Nat × Bool) → List Row
  | [] => shown
  | (wanted, visible, pinned) :: t =>
    answers pulled (settle shown wanted (if pulled then [] else visible) pinned) t

/-- After a pull to refresh Home shows exactly the newest rows, whatever is on screen: nothing waits. -/
theorem pulled_shows_newest (shown last : List Row) (visible : List Nat) (pinned : Bool) :
    ∀ earlier : List (List Row × List Nat × Bool),
      answers true shown (earlier ++ [(last, visible, pinned)]) = last := by
  intro earlier
  induction earlier generalizing shown with
  | nil => simp [answers, no_visible_takes_all]
  | cons a t ih => simpa [answers] using ih _

/-! ### Airing This Week

It has a place of its own between Continue Watching and the rows. `between`: something above that place and a row with
titles below it are both on screen, so putting it in would push that row down. `veraAiringPlace` mirrors `place`. -/

/-- Airing coming or going waits while that would move what is on screen; its own titles are always the newest. -/
def place {α : Type} (shown wanted : List α) (onScreen between : Bool) : List α :=
  if (shown.isEmpty && between) || (wanted.isEmpty && onScreen) then shown else wanted

/-- It isn't put in above a row being looked at. -/
theorem place_not_put_in {α : Type} (wanted : List α) (o : Bool) : place [] wanted o true = [] := by
  simp [place]

/-- It isn't taken away while it's on screen. -/
theorem place_not_taken {α : Type} (shown wanted : List α) (b : Bool) (h : shown ≠ []) :
    place shown wanted true b ≠ [] := by
  unfold place
  split
  · exact h
  · rename_i hc
    intro hw
    simp [hw] at hc

/-- With neither on screen (also: Home takes everything whole) it's exactly the new answer. -/
theorem place_takes_new {α : Type} (shown wanted : List α) : place shown wanted false false = wanted := by
  simp [place]

/-! ### Rows made under other limits

A profile's limits (kids or not, 18+ on or not) are a number here. Rows saved last time carry the limits they were
made under; `VeraHomeLimits` in `phone/VeraHomeLimits.kt` mirrors `seen`. -/

/-- The rows in place once the profile's limits are known: gone when made under others. -/
def seen (made now : Nat) (rows : List Row) : List Row := if made = now then rows else []

/-- Home's update when the limits are known: a change takes the new rows whole. -/
def limited (made now : Nat) (shown wanted : List Row) (visible : List Nat) (pinned : Bool) : List Row :=
  settle shown wanted (if made = now then visible else []) pinned

/-- An answer counts only when the limits after it are the ones it was asked for under (`none`: not known yet), so one
asked for before they were known is asked for again. `VeraHomeLimits.Asking` mirrors it. -/
def counts (asked after : Option Nat) : Bool := asked == after

theorem unknown_then_known_asks_again (l : Nat) : counts none (some l) = false := rfl

theorem counted_is_current (asked after : Option Nat) (h : counts asked after = true) : asked = after := by
  simpa [counts] using h

/-- The same limits as last time: the saved rows stay. -/
theorem same_limits_keep (l : Nat) (rows : List Row) : seen l l rows = rows := by simp [seen]

/-- After a change nothing made under the old limits is on screen, not even a row being looked at. -/
theorem other_limits_leave (made now : Nat) (h : made ≠ now) (saved shown : List Row) (visible : List Nat)
    (pinned : Bool) : limited made now shown (seen made now saved) visible pinned = [] := by
  simp [limited, seen, h, no_visible_takes_all]

theorem other_limits_take_all (made now : Nat) (h : made ≠ now) (shown wanted : List Row) (visible : List Nat)
    (pinned : Bool) : limited made now shown wanted visible pinned = wanted := by
  simp [limited, h, no_visible_takes_all]

/-- The rows on screen stay together, in order: nothing is put between them. -/
theorem visible_together (shown wanted : List Row) (visible : List Nat) (pinned : Bool)
    (h : (held shown visible).any (fun r => r.filled) = true) :
    keep wanted (held shown visible) <:+: settle shown wanted visible pinned := by
  simp only [settle, h, ite_true]
  exact ⟨_, _, rfl⟩

/-- A row on screen with titles is still there with the same titles. -/
theorem visible_unchanged (shown wanted : List Row) (visible : List Nat) (pinned : Bool) (r : Row)
    (hs : r ∈ shown) (hv : r.key ∈ visible) (hf : r.filled = true) :
    r ∈ settle shown wanted visible pinned := by
  have hh : r ∈ held shown visible := by simp [held, hs, hv]
  have ha : (held shown visible).any (fun r => r.filled) = true :=
    List.any_eq_true.mpr ⟨r, hh, hf⟩
  have hk : r ∈ keep wanted (held shown visible) := by
    unfold keep
    exact List.mem_filterMap.mpr ⟨r, hh, by simp [hf]⟩
  exact (visible_together shown wanted visible pinned ha).subset hk

/-- With the billboard or Continue Watching on screen, nothing goes between it and the rows. -/
theorem pinned_first (shown wanted : List Row) (visible : List Nat)
    (h : (held shown visible).any (fun r => r.filled) = true) :
    keep wanted (held shown visible) <+: settle shown wanted visible true := by
  simp [settle, h, before]

/-- No new row is lost: each is on screen already, or off screen waiting. -/
theorem nothing_lost (shown wanted : List Row) (visible : List Nat) (pinned : Bool) (r : Row)
    (hr : r ∈ wanted) : r.key ∈ (settle shown wanted visible pinned).map Row.key := by
  unfold settle
  simp only
  split
  · generalize hv : keep wanted (held shown visible) = v
    generalize hq : wanted.map (fresher shown) = rest
    have hm : r.key ∈ rest.map Row.key := by
      rw [← hq, rest_keys]; exact List.mem_map_of_mem hr
    obtain ⟨x, hx, hxk⟩ := List.mem_map.mp hm
    rw [← split_rest v rest pinned] at hx
    simp only [List.map_append, List.mem_append]
    rcases List.mem_append.mp hx with hb | ha
    · exact Or.inl (Or.inl (hxk ▸ List.mem_map_of_mem hb))
    · by_cases hc : hasKey v x.key = true
      · exact Or.inl (Or.inr (hxk ▸ (hasKey_iff v x.key).mp hc))
      · refine Or.inr (hxk ▸ List.mem_map_of_mem (List.mem_filter.mpr ⟨ha, ?_⟩))
        simp [hc]
  · exact List.mem_map_of_mem hr

/-- Nothing old lingers off screen: every row shown is on screen or among the new ones. -/
theorem nothing_stale (shown wanted : List Row) (visible : List Nat) (pinned : Bool) (k : Nat)
    (hk : k ∈ (settle shown wanted visible pinned).map Row.key) :
    k ∈ visible ∨ k ∈ wanted.map Row.key := by
  unfold settle at hk
  simp only at hk
  split at hk
  · generalize hq : wanted.map (fresher shown) = rest at hk
    have hr : rest.map Row.key = wanted.map Row.key := by rw [← hq, rest_keys]
    simp only [List.map_append, List.mem_append] at hk
    rcases hk with (hb | hv) | ha
    · right
      rw [← hr]
      exact ((before_prefix _ _ _).sublist.map Row.key).subset hb
    · left
      have := (keep_keys_sublist wanted (held shown visible)).subset hv
      obtain ⟨x, hx, rfl⟩ := List.mem_map.mp this
      have := (List.mem_filter.mp hx).2
      simpa using this
    · right
      rw [← hr]
      exact ((List.filter_sublist.trans (List.drop_sublist _ _)).map Row.key).subset ha
  · exact Or.inr hk

/-- No row is there twice (a repeated key stops the list). -/
theorem no_repeats (shown wanted : List Row) (visible : List Nat) (pinned : Bool)
    (hs : (shown.map Row.key).Nodup) (hw : (wanted.map Row.key).Nodup) :
    ((settle shown wanted visible pinned).map Row.key).Nodup := by
  unfold settle
  simp only
  split
  · have hvn : ((keep wanted (held shown visible)).map Row.key).Nodup :=
      (keep_keys_sublist wanted _).nodup ((List.filter_sublist.map Row.key).nodup hs)
    generalize keep wanted (held shown visible) = v at hvn ⊢
    have hrn : ((wanted.map (fresher shown)).map Row.key).Nodup := by rw [rest_keys]; exact hw
    generalize wanted.map (fresher shown) = rest at hrn ⊢
    have hsplit := split_rest v rest pinned
    have hapart := before_apart v rest pinned
    generalize before v rest pinned = b at hsplit hapart ⊢
    generalize rest.drop b.length = d at hsplit ⊢
    rw [← hsplit, List.map_append, List.nodup_append] at hrn
    obtain ⟨hb, hd, hbd⟩ := hrn
    rw [List.map_append, List.map_append, List.nodup_append, List.nodup_append]
    refine ⟨⟨hb, hvn, ?_⟩, (List.filter_sublist.map Row.key).nodup hd, ?_⟩
    · intro a ha c hc hac
      obtain ⟨x, hx, rfl⟩ := List.mem_map.mp ha
      have h1 := hapart x hx
      have h2 := (hasKey_iff v x.key).mpr (hac ▸ hc)
      simp [h1] at h2
    · intro a ha c hc hac
      obtain ⟨y, hy, rfl⟩ := List.mem_map.mp hc
      obtain ⟨hyd, hyv⟩ := List.mem_filter.mp hy
      rcases List.mem_append.mp ha with h | h
      · exact hbd a h y.key (List.mem_map_of_mem hyd) hac
      · have := (hasKey_iff v y.key).mpr (hac ▸ h)
        simp [this] at hyv
  · exact hw

/-- An off-screen row with titles never goes back to loading. -/
theorem fresher_keeps_titles (shown : List Row) (r o : Row)
    (h : find shown r.key = some o) (hf : o.filled = true) :
    (fresher shown r).filled = true := by
  unfold fresher
  rw [h]
  cases hr : r.filled <;> simp [hf, hr]

/-! ## Cases the test repeats -/

private def a : Row := ⟨1, 10, true⟩
private def b : Row := ⟨2, 20, true⟩
private def c : Row := ⟨3, 30, true⟩
private def d : Row := ⟨4, 40, true⟩

/-- Off-screen rows change, the two on screen do not. -/
example : settle [a, b, c] [⟨1, 11, true⟩, ⟨2, 21, true⟩, ⟨3, 31, true⟩] [1, 2] true
    = [a, b, ⟨3, 31, true⟩] := by decide
/-- A new first row waits under the visible ones while the billboard shows… -/
example : settle [a, b] [d, a, b] [1] true = [a, d, b] := by decide
/-- …and goes above them once Home is scrolled past it. -/
example : settle [a, d, b] [d, a, b] [2] false = [d, a, b] := by decide
/-- The same rows again change nothing. -/
example : settle [a, b, c, d] [a, b, c, d] [2, 3] false = [a, b, c, d] := by decide
/-- A row gone from the new answer leaves only once it is off screen. -/
example : settle [a, b, c] [a, c] [2] false = [b, a, c] := by decide
example : settle [b, a, c] [a, c] [1] false = [a, c] := by decide
/-- A loading row on screen takes its answer; one that has none leaves. -/
example : settle [a, ⟨2, 0, false⟩, ⟨3, 0, false⟩] [a, b] [1, 2, 3] true = [a, b] := by decide

end HomeQuiet
