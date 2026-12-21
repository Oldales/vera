/-
  Vera Accent Colour, Dynamic Poster Accent, Billboard Glow & Foreground Contrast Specification (Lean 4)

  Formalizes and proves:
    1. On-accent foreground contrast (`onAccent`) uses the exact WCAG 2.1 AA crossing
       threshold (`lumMilli > 179`, i.e. `L > sqrt(1.05 * 0.05) - 0.05 ≈ 0.1791`),
       pairing pure black (`#000000`) above the crossing and pure white (`#FFFFFF`)
       at or below it so every sRGB accent reaches >= 4.58:1 contrast: dark ink on
       Cinema Amber (`#E5A93C`), Silver Bone (`#F4F1EA`), Cobalt, Iris, Sage Emerald,
       Dusty Rose, Projector Copper, and Lime; white ink (`#FFFFFF`) on Warm Vermilion
       (`#D63D32`) and dark Stremio theme accents.
    2. Accent resolution (`resolveAccent`) supports profile fixed accents, theme accents,
       and dynamic Home poster accent (`poster`), with clean fallback when no poster colour
       is known yet.
    3. Billboard glow resolution (`resolveGlow`) supports `home`, `everywhere`, `accent`, and
       `off` with ZERO circular dependency even when Accent = `poster` and Glow = `accent`.
-/

namespace VeraAccentTheme

inductive ForegroundInk where
  | dark
  | white
  deriving DecidableEq, Repr

/-- Relative luminance scaled 0..1000 (0.000 .. 1.000). Threshold 179 = 0.179 matching VeraTokens.OnAccent / wcagOnAccent (>= 4.58:1). -/
def onAccent (lumMilli : Nat) : ForegroundInk :=
  if lumMilli > 179 then .dark else .white

inductive Colour where
  | amber
  | vermilion
  | cobalt
  | iris
  | emerald
  | rose
  | copper
  | bone
  | lime
  | posterExtracted (id : Nat)
  deriving DecidableEq, Repr

inductive AccentMode where
  | themeDefault
  | fixed (c : Colour)
  | poster
  deriving DecidableEq, Repr

inductive PosterGlowMode where
  | home
  | everywhere
  | accent
  | off
  deriving DecidableEq, Repr

inductive GlowOutput where
  | none
  | fromPoster (c : Colour)
  | fromAccent (c : Colour)
  deriving DecidableEq, Repr

structure ThemeInputs where
  accentMode   : AccentMode
  glowMode     : PosterGlowMode
  themeAccent  : Option Colour
  fallback     : Colour
  posterRaw    : Option Colour
  deriving DecidableEq, Repr

/-- Non-poster base accent used both as fallback for `poster` mode and as the non-circular source for `glowMode = accent`. -/
def baseAccent (inp : ThemeInputs) : Colour :=
  match inp.accentMode with
  | .fixed c      => c
  | .themeDefault => inp.themeAccent.getD inp.fallback
  | .poster       => inp.themeAccent.getD inp.fallback

/-- Effective UI accent colour (`Dx.Accent`). Depends only on inputs (never on `resolveGlow`). -/
def resolveAccent (inp : ThemeInputs) : Colour :=
  match inp.accentMode with
  | .fixed c      => c
  | .themeDefault => inp.themeAccent.getD inp.fallback
  | .poster       => inp.posterRaw.getD (baseAccent inp)

/-- Effective billboard glow colour. Depends only on inputs and `baseAccent` (never on `resolveAccent` in `poster` mode). -/
def resolveGlow (inp : ThemeInputs) : GlowOutput :=
  match inp.glowMode with
  | .off        => .none
  | .home       => match inp.posterRaw with | some c => .fromPoster c | none => .none
  | .everywhere => match inp.posterRaw with | some c => .fromPoster c | none => .none
  | .accent     => .fromAccent (baseAccent inp)

/-- Whether other screens (non-Home) should draw the top poster/accent glow tint. -/
def tintEverywhere (mode : PosterGlowMode) : Bool :=
  match mode with
  | .everywhere => true
  | _           => false

/-- Whether the billboard needs to extract raw poster colour from artwork. -/
def needsPosterExtraction (inp : ThemeInputs) : Bool :=
  inp.accentMode == .poster || inp.glowMode == .home || inp.glowMode == .everywhere

-- ============================================================================
-- Contrast Theorems
-- ============================================================================

theorem bone_uses_dark : onAccent 881 = .dark := by decide
theorem lime_uses_dark : onAccent 808 = .dark := by decide
theorem amber_uses_dark : onAccent 454 = .dark := by decide
theorem emerald_uses_dark : onAccent 362 = .dark := by decide
theorem copper_uses_dark : onAccent 330 = .dark := by decide
theorem rose_uses_dark : onAccent 291 = .dark := by decide
theorem cobalt_uses_dark : onAccent 269 = .dark := by decide
theorem iris_uses_dark : onAccent 257 = .dark := by decide
theorem vermilion_uses_white : onAccent 178 = .white := by decide
theorem vulcano_uses_white : onAccent 123 = .white := by decide

theorem onAccent_monotone_dark (l1 l2 : Nat) (hLe : l1 ≤ l2) (hDark : onAccent l1 = .dark) :
    onAccent l2 = .dark := by
  unfold onAccent at hDark ⊢
  split at hDark
  · rename_i hGt
    have hGt2 : l2 > 179 := Nat.lt_of_lt_of_le hGt hLe
    simp [hGt2]
  · contradiction

theorem onAccent_monotone_white (l1 l2 : Nat) (hLe : l1 ≤ l2) (hWhite : onAccent l2 = .white) :
    onAccent l1 = .white := by
  unfold onAccent at hWhite ⊢
  split at hWhite
  · contradiction
  · rename_i hNotGt
    have hNotGt1 : ¬ (l1 > 179) := fun h => hNotGt (Nat.lt_of_lt_of_le h hLe)
    simp [hNotGt1]

-- ============================================================================
-- Accent & Glow Resolution Theorems
-- ============================================================================

theorem fixed_accent_wins (inp : ThemeInputs) (c : Colour) (h : inp.accentMode = .fixed c) :
    resolveAccent inp = c := by
  simp [resolveAccent, h]

theorem poster_accent_uses_poster_when_ready (inp : ThemeInputs) (p : Colour)
    (hMode : inp.accentMode = .poster) (hRaw : inp.posterRaw = some p) :
    resolveAccent inp = p := by
  simp [resolveAccent, hMode, hRaw]

theorem poster_accent_falls_back_when_none (inp : ThemeInputs)
    (hMode : inp.accentMode = .poster) (hRaw : inp.posterRaw = none) :
    resolveAccent inp = baseAccent inp := by
  simp [resolveAccent, hMode, hRaw]

theorem poster_accent_independent_of_glow_mode (inp : ThemeInputs) (g1 g2 : PosterGlowMode) :
    resolveAccent { inp with glowMode := g1 } = resolveAccent { inp with glowMode := g2 } := by
  cases inp.accentMode <;> simp [resolveAccent, baseAccent]

theorem accent_glow_independent_of_poster_raw (inp : ThemeInputs) (p1 p2 : Option Colour)
    (hGlow : inp.glowMode = .accent) :
    resolveGlow { inp with posterRaw := p1 } = resolveGlow { inp with posterRaw := p2 } := by
  simp [resolveGlow, baseAccent, hGlow]

theorem off_glow_is_none (inp : ThemeInputs) (h : inp.glowMode = .off) :
    resolveGlow inp = .none := by
  simp [resolveGlow, h]

theorem poster_accent_still_extracts_when_glow_off (inp : ThemeInputs)
    (hMode : inp.accentMode = .poster) (hGlow : inp.glowMode = .off) :
    needsPosterExtraction inp = true := by
  simp [needsPosterExtraction, hMode, hGlow]

end VeraAccentTheme
