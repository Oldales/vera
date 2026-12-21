import Std

namespace LumiWardrobe

inductive Size | slimmest | slim | normal | full | fullest
  deriving DecidableEq, Repr

def rig : Size → Nat × Nat
  | .slimmest => (25, 890)
  | .slim => (39, 620)
  | .normal => (53, 350)
  | .full => (89, 223)
  | .fullest => (125, 95)

theorem linked (s : Size) :
    let (c, f) := rig s
    25 ≤ c ∧ c ≤ 125 ∧ f = if c ≤ 53 then
      (890*(53-c)+350*(c-25)+14)/28 else (350*(125-c)+95*(c-53)+36)/72 := by
  cases s <;> decide

-- Group artwork by the area occupied through the hop.
inductive Crown | bare | halo | high | low | wide
  deriving DecidableEq
inductive Sides | bare | ears | tall | low | gills
  deriving DecidableEq

def fits : Crown → Sides → Bool
  | .bare, _ | _, .bare => true
  | .halo, .tall => false
  | .halo, _ | .high, .low | .high, .gills | .low, .low => true
  | _, _ => false

structure Look where
  crown : Crown
  sides : Sides
  glasses : Bool
  size : Size

def head (l : Look) (h : Crown) : Look :=
  { l with crown := h, sides := if fits h l.sides then l.sides else .bare }

def side (l : Look) (s : Sides) : Look :=
  { l with sides := s, crown := if fits l.crown s then l.crown else .bare }

theorem safeHead (l : Look) (h : Crown) :
    fits (head l h).crown (head l h).sides ∧ (head l h).crown = h ∧
    (head l h).glasses = l.glasses ∧ (head l h).size = l.size ∧
    (fits h l.sides → (head l h).sides = l.sides) := by
  cases l with | mk c s => cases h <;> cases s <;> simp [head, fits]

theorem safeSide (l : Look) (s : Sides) :
    fits (side l s).crown (side l s).sides ∧ (side l s).sides = s ∧
    (side l s).glasses = l.glasses ∧ (side l s).size = l.size ∧
    (fits l.crown s → (side l s).crown = l.crown) := by
  cases l with | mk c => cases c <;> cases s <;> simp [side, fits]

inductive Old | hat (c : Crown) | cat | glasses
  deriving DecidableEq

def upgrade : Old → Look
  | .hat c => ⟨c, .bare, false, .normal⟩
  | .cat => ⟨.bare, .ears, false, .normal⟩
  | .glasses => ⟨.bare, .bare, true, .normal⟩

def single (l : Look) : Old :=
  if l.glasses then .glasses else if l.sides == .ears then .cat else .hat l.crown

theorem legacy (o : Old) : single (upgrade o) = o ∧ (upgrade o).size = .normal := by
  cases o <;> exact ⟨rfl, rfl⟩

end LumiWardrobe
