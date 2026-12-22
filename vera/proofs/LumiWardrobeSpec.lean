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
inductive Crown | bare | high | low | wide
  deriving DecidableEq
inductive Sides | bare | ears | tall | low | gills
  deriving DecidableEq

def fits : Crown → Sides → Bool
  | .bare, _ | _, .bare => true
  | .high, .low | .high, .gills | .low, .low => true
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

theorem legacy (o : Old) :
    fits (upgrade o).crown (upgrade o).sides ∧ (upgrade o).size = .normal := by
  cases o with
  | hat c => cases c <;> exact ⟨rfl, rfl⟩
  | cat => exact ⟨rfl, rfl⟩
  | glasses => exact ⟨rfl, rfl⟩

-- Headwear alone at the default size keeps the five-field save. Anything else writes all eight.
inductive Saved | five (c : Crown) | eight (l : Look)

def encode (l : Look) : Saved :=
  if l.sides = .bare ∧ l.glasses = false ∧ l.size = .normal then .five l.crown else .eight l

def decode : Saved → Look
  | .five c => upgrade (.hat c)
  | .eight l => l

theorem roundTrip (l : Look) : decode (encode l) = l := by
  cases l with | mk c s g z => cases s <;> cases g <;> cases z <;> simp [encode, decode, upgrade]

-- Halo retired without a successor. Every other retired piece became one from its own group,
-- so opening an older look never costs it another piece.
inductive Retired | halo | kept (c : Crown)

def oldFits : Retired → Sides → Bool
  | .halo, s => s != .tall
  | .kept c, s => fits c s

def current : Retired → Crown
  | .halo => .bare
  | .kept c => c

theorem retiredKeepsTheRest (r : Retired) (s : Sides) (h : oldFits r s) : fits (current r) s := by
  cases r with
  | halo => rfl
  | kept c => exact h

-- The first colours, eyes and mouths retired later. A saved look keeps the nearest option that is left,
-- in the same slot, so opening it never changes a part whose option still exists.
inductive Slot | body | star | eyes | mouth
  deriving DecidableEq

inductive Choice
  | porcelain | pink | peach | honey | sage | mint | sky | periwinkle
  | charcoal | blossom | matcha | cloud | taro
  | amber | coral | rose | tangerine | lemon | blue
  | sakura | glacier | aurora | amethyst
  | dots | cozy | smug | starry | button | sparkle
  | simple | cat | bean | tiny | adventure
  deriving DecidableEq

def slot : Choice → Slot
  | .porcelain | .pink | .peach | .honey | .sage | .mint | .sky | .periwinkle
  | .blossom | .matcha | .cloud | .taro | .charcoal => .body
  | .amber | .coral | .rose | .tangerine | .lemon | .blue
  | .sakura | .glacier | .aurora | .amethyst => .star
  | .dots | .cozy | .smug | .starry | .button | .sparkle => .eyes
  | .simple | .cat | .bean | .tiny | .adventure => .mouth

def offered : Choice → Bool
  | .blossom | .matcha | .cloud | .taro
  | .sakura | .glacier | .aurora | .amethyst
  | .starry | .button | .sparkle | .adventure => false
  | _ => true

def successor : Choice → Choice
  | .blossom => .pink
  | .matcha => .sage
  | .cloud => .sky
  | .taro => .periwinkle
  | .sakura => .rose
  | .glacier => .blue
  | .aurora | .amethyst => .amber
  | .starry | .button | .sparkle => .dots
  | .adventure => .simple
  | c => c

theorem successorOffered (c : Choice) : offered (successor c) := by cases c <;> rfl

theorem successorSlot (c : Choice) : slot (successor c) = slot c := by cases c <;> rfl

theorem offeredUnchanged (c : Choice) (h : offered c) : successor c = c := by
  cases c <;> first | rfl | exact absurd h (by decide)

theorem successorOnce (c : Choice) : successor (successor c) = successor c :=
  offeredUnchanged _ (successorOffered c)

end LumiWardrobe
