/-!
# A dark logo on a title's page

The logo over a title's art is shown in its own colours when it can be read there.
Nothing is ever lit up behind one in dark ink: a white logo of the title is used when
there is one. Else a logo whose letters are drawn in a second colour stays as it is,
since that colour is what is read (and painting it would lose the letters), a plain
one is painted white, and one with no letters to see gives way to the title in words.
`veraLogoLook` in `phone/ui/detail/VeraTitleInkRules.kt` mirrors this file and
`VeraTitleInkTest` checks the same cases.

* `dark` is the logo's own ink being too dark for the page.
* `white` is having a white logo of the title in hand.
* `edged` is the logo's letters being drawn by a second colour inside its ink.
* `paints` is the logo's shape alone still spelling the title: it has letters, not only a
  box or a disc, and isn't too faint to be seen in white.
-/

namespace TitleLogo

inductive Look where
  | asIs     -- the addon's logo in its own colours
  | white    -- another logo of the title, a white one
  | painted  -- the addon's logo, painted white
  | written  -- the title in white words
deriving Repr, DecidableEq

def look (dark white edged paints : Bool) : Look :=
  if !dark then .asIs
  else if white then .white
  else if edged then .asIs
  else if paints then .painted
  else .written

/-- A logo that can be read keeps its colours, whatever else is on offer. -/
theorem readable_kept (w e p : Bool) : look false w e p = .asIs := by
  cases w <;> cases e <;> cases p <;> rfl

/-- A dark one is shown as it is only when a second colour draws its letters. -/
theorem dark_as_is_only_if_edged (w e p : Bool) (h : look true w e p = .asIs) : e = true := by
  cases w <;> cases e <;> cases p <;> simp_all [look]

/-- A real white logo comes before the title's own dark one. -/
theorem white_first (e p : Bool) : look true true e p = .white := by
  cases e <;> cases p <;> rfl

/-- Only a logo that keeps its letters is painted. -/
theorem painted_only_if_keeps_letters (d w e p : Bool) (h : look d w e p = .painted) :
    p = true ∧ e = false := by
  cases d <;> cases w <;> cases e <;> cases p <;> simp_all [look]

/-- The words stand in only when nothing else can be read. -/
theorem written_iff (d w e p : Bool) :
    look d w e p = .written ↔ d = true ∧ w = false ∧ e = false ∧ p = false := by
  cases d <;> cases w <;> cases e <;> cases p <;> simp [look]

/-- When the white logo doesn't load, or takes too long to find, the logo itself decides,
and never for the white one again. -/
theorem without_white (e p : Bool) : look true false e p ≠ .white := by
  cases e <;> cases p <;> decide

end TitleLogo
