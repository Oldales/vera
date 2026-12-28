/- A preview, poster, biography or trailer inherits its parent's mark. A projection may
   learn a new mark from a second source, but may never clear the first. Eligibility
   must hold when the result is used, even after an async lookup or a cache hit. -/
namespace DiscoverySafety

def project (parent detail : Bool) : Bool := parent || detail

def visible (marked optedIn restricted : Bool) : Bool :=
  !marked || (optedIn && !restricted)

def deliver (parent detail startAllowed nowAllowed : Bool) : Bool :=
  visible (project parent detail) (startAllowed && nowAllowed) false

theorem cannot_lose_parent (detail : Bool) : project true detail = true := by
  simp [project]

theorem no_marked_card_for_kids (optedIn : Bool) :
    visible true optedIn true = false := by
  simp [visible]

theorem no_replay_after_opt_out (parent detail started : Bool)
    (h : parent || detail) : deliver parent detail started false = false := by
  simp [deliver, visible, project, h]

theorem no_marked_result_from_off_request (parent detail now : Bool)
    (h : parent || detail) : deliver parent detail false now = false := by
  simp [deliver, visible, project, h]

theorem clean_survives (started now : Bool) :
    deliver false false started now = true := by
  simp [deliver, visible, project]

theorem explicit_opt_in :
    deliver true false true true = true := by decide

-- One genre supplied as text and the same genre in a list carry the same mark.
def markedGenres (marked : String → Bool) (input : String ⊕ List String) : Bool :=
  match input with
  | .inl name => marked name
  | .inr names => names.any marked

theorem scalar_is_singleton (marked : String → Bool) (name : String) :
    markedGenres marked (.inl name) = markedGenres marked (.inr [name]) := by
  simp [markedGenres]

-- Required genres default to the first visible option. No eligible option means no request.
def allowedGenres (on : Bool) (marks : List Bool) : List Bool :=
  marks.filter (fun marked => visible marked on false)

theorem no_adult_option_when_off (marks : List Bool) :
    true ∉ allowedGenres false marks := by simp [allowedGenres, visible]

theorem default_skips_marked (rest : List Bool) :
    (allowedGenres false (true :: false :: rest)).head? = some false := by
  simp [allowedGenres, visible]

theorem no_marked_only_request (n : Nat) :
    (allowedGenres false (List.replicate n true)).head? = none := by
  simp [allowedGenres, visible]

-- Marked add-ons and catalogs protect the request itself and every row of their answer.
def sourceAllowed (manifest catalog startAllowed nowAllowed : Bool) : Bool :=
  visible (project manifest catalog) (startAllowed && nowAllowed) false

theorem marked_source_not_requested (catalog now : Bool) :
    sourceAllowed true catalog false now = false := by simp [sourceAllowed, visible, project]

theorem source_mark_survives_projection (catalog row started : Bool) :
    deliver (project true catalog) row started false = false := by
  simp [deliver, visible, project]

theorem ordinary_source_respects_row (row started now : Bool) :
    deliver (project false false) row started now = deliver false row started now := rfl

end DiscoverySafety
