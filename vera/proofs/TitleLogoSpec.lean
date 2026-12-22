/-!
# A dark logo on a title's page

The logo over a title's art is shown in its own colours when it can be read there.
One in dark ink is never shown dark, and nothing is lit up behind it: a white logo
of the title is used when there is one, else the logo itself is painted white, and
one that would lose its letters that way gives way to the title in white words.
`veraLogoLook` in `phone/ui/detail/VeraTitleInkRules.kt` mirrors this file and
`VeraTitleInkTest` checks the same cases.

* `dark` is the logo's own ink being too dark for the page.
* `white` is having a white logo of the title in hand.
* `paints` is the logo's shape alone still spelling the title: it isn't a filled
  box, and few of its edges are between two colours inside the letters.
-/

namespace TitleLogo

inductive Look where
  | asIs     -- the addon's logo in its own colours
  | white    -- another logo of the title, a white one
  | painted  -- the addon's logo, painted white
  | written  -- the title in white words
deriving Repr, DecidableEq

def look (dark white paints : Bool) : Look :=
  if !dark then .asIs
  else if white then .white
  else if paints then .painted
  else .written

/-- A logo that can be read keeps its colours, whatever else is on offer. -/
theorem readable_kept (w p : Bool) : look false w p = .asIs := by
  cases w <;> cases p <;> rfl

/-- A dark one is never shown dark. -/
theorem dark_never_as_is (w p : Bool) : look true w p ≠ .asIs := by
  cases w <;> cases p <;> decide

/-- A real white logo comes before painting one. -/
theorem white_first (p : Bool) : look true true p = .white := by
  cases p <;> rfl

/-- Only a logo that keeps its letters is painted. -/
theorem painted_only_if_paints (d w p : Bool) (h : look d w p = .painted) : p = true := by
  cases d <;> cases w <;> cases p <;> simp_all [look]

/-- The words stand in only when nothing else can be read. -/
theorem written_iff (d w p : Bool) :
    look d w p = .written ↔ d = true ∧ w = false ∧ p = false := by
  cases d <;> cases w <;> cases p <;> simp [look]

/-- When the white logo doesn't load, or takes too long to find, the logo itself decides:
still not dark, and never the white one again. -/
theorem without_white (p : Bool) :
    look true false p ≠ .asIs ∧ look true false p ≠ .white := by
  cases p <;> decide

end TitleLogo
