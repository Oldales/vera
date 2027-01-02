# Vera Brand & Design System

**Vera** (*verus*, true) paired with **Lumi** (*lumen*, light) is a personal, cross-platform screening room spanning Android phone, iOS, Android TV, Windows desktop, and public web/share surfaces.

This document is the single source of truth for Vera's visual identity, typography, color tokens, surfaces, motion, Rive character direction, voice, and cross-platform adaptations.

> **Rollout note:** This specification defines Vera's target rebrand (replacing the legacy dx.bi `#E50914` Cinema Red, `Anton` wordmark, 3D ticket icon, and per-platform dark-ground drift). Existing client code migrates to these tokens deliberately in dedicated implementation PRs; do not mix legacy and rebrand tokens on the same screen.

> **Every screen as it is now:** the Android phone app is the reference for the other apps. Pictures of all its screens,
> sheets and menus, the player and the cast screens are on the [`screens` branch](https://github.com/Oldales/vera/tree/screens),
> on made-up films. GitHub takes them again whenever the app changes on `main`. Look at them before designing or building a
> screen: `python tools/android-screens.py --fetch` puts them in `design/android-screens/` and says **OLD** if the app
> has changed since. Don't work from saved screenshots or older mockups when these show the screen. The TV app isn't in them.

---

## 1. Brand Core — Projection Darkroom

When someone opens Vera, the room should feel like a **quiet, private dark-room screening room**: calm, color-accurate, artwork-first, and human. Power features (addons, route health, multi-database ratings, Watch Party, Share Bundles) live calmly underneath without turning the app into a noisy dashboard.

### Principles
1. **Artwork owns the room.** Keep chrome nearly achromatic so posters, stills, and trailers carry the screen's color accurately.
2. **Warmth without noise.** Personality comes from thoughtful typography, tungsten light, concise human copy, and **Lumi** in quiet moments — never from glowing borders, neon buttons, shimmer skeletons, or bouncy UI chrome.
3. **Precision underneath.** Every contrast ratio, focus ring, touch target, transition curve, and tabular numeral is measured and intentional.
4. **Always dark.** Vera is built exclusively for low-light viewing. Never add a light mode or offer Stremio's `Paper` theme.

### Absolute Bans
- Never use raw hex literals in UI components — always bind semantic tokens.
- Never use purple/indigo text on dark grounds, zero-offset colored neon halos, glowing colored card borders, or gradient text.
- Never nest cards inside cards, use one-sided colored accent bars on rounded containers, or stack eyebrow/kicker labels above headings.
- Never use Unicode emoji as structural UI icons.
- Never use `transition: all`, shimmer loading skeletons, or spring bounce on standard UI controls.

---

## 2. Logo, Wordmark & Lumi Companion

Vera uses a **split identity** so browsing stays quiet and adult while touchpoints carry unforgettable warmth:

| Surface | Mark Used | Treatment |
|---|---|---|
| **In-app navigation chrome** (Home, Detail, Desktop nav, TV header) | **`Vera` Wordmark** | Flat typographic `Vera` set in `Bricolage Grotesque` (weight `700`, `#F4F1EA` Silver-Screen Ivory) with a small circular `#E5A93C` tungsten full-stop dot (optional in ultra-compact bars). Zero neon glow, zero drop shadow blur halo. |
| **App Icon** (Android, iOS, Windows `.ico`/`.icns`, macOS) | **Cinema Amber Ticket** | Full-bleed darkroom icon (`#09090B`) featuring a tactile cardstock Cinema Amber (`#E5A93C`) cinema ticket tilted `-10°` with semicircular side notches, perforation slots, and a 4-point star cutout. Android Settings (*App logo*) also offers **Luminous Lumi** (in the tungsten beam), Wick–Porcelain **Lumi**, plus additional single-ticket and connected-roll colour pairs. |
| **Small / Monochrome Icon** (`16px` favicon, Android themed monochrome icon, tray, TV corner bug) | **Ticket Silhouette / Lumi Mark** | Simplified single-color silhouette: Cinema Amber ticket silhouette with 4-point star cutout for the default Android themed icon, or Wick–Porcelain Lumi silhouette + 4-point star for companion/Lumi marks. No gradients, no thin hairlines below `1.5px` at `24px` grid. |
| **Living Human Moments** (Splash, empty states like *"Make it yours."*, onboarding, loading/error recovery, Watch Party lobby, Kids mode, `/share` invites, GitHub README) | **Lumi (Rive + SVG fallback)** | Expressive stylized Rive vector illustration paired with short, plain copy. Never overlaid on top of movie posters or active playback. |

### Wordmark Lockup & Clearspace
- Minimum clearspace around the `Vera` wordmark equals the cap-height of the `V` (`1× V`) on all four sides.
- Minimum digital render height: `18px` for wordmark, `16px` for Lumi Silhouette Mark, `48px` for full shaded Lumi icon.
- Never stretch, outline, recolor with Viewer accents on external marketing assets, or pair the wordmark with legacy `Anton` or the old 3D red ticket. (The Cinema Amber cardstock ticket app icon keeps its fixed `-10°` tilt.)

### Lumi Art Direction & Color Research

**Android phone and tablet** use the Wick–Porcelain study, v10, for launch, companion marks and the default loading character. Use an ivory `#F4F1EA` dome with a flexible tuft, plain `#0E0E12` dot eyes and a small smile. Fade `#7B654F` from transparent to a peak determined by resting dome width. Use 14.5% below 96 dp, about 24.5% from 96 to under 200 dp (including launch), and 30% at 200 dp or wider. The body colours (Pink, Peach, Honey, Sage, Mint, Sky, Periwinkle) and star colours (Coral, Rose, Tangerine, Lemon, Blue) are the character guide's: one body colour with its own base shadow and cheeks, and one flat star colour with no gradient. Charcoal is Vera's own extra: `#444258` with cream eyes and mouth, a thin `#8E8EA4` rim on the body and ears so it stays readable on the dark app, and gold glasses. Keep silhouettes clear under motion. Keep amber confined to the rounded star and a 16-unit tint on the tip that fades out at takeoff. The flat copy drops both tints. For **Lumi** (Peek and Catch), let the eyes find the light on the left before the hop. Offset Spiral’s hop by 440 ms. Catch the light near 940 ms and open it into a four-point star by 1120 ms. Leave four units above the moving wick or fitted crown. Use the original Delight from 1165 ms and settle by 1820 ms. For **Soft Landing** on launch, hold the splash outline through 95 ms, then ease into the soft contour by 210 ms. Sample the same hop as Spiral 40 ms ahead. Round the belly on takeoff at 270 ms, lift the cheeks before contact at 650 ms, then let the belly spread in place. Keep the delayed gaze and the smaller hop as the star returns. The **Lumi spiral** loading screen defaults to 53% cheeks and 35% firmness. Each of the five sizes pairs cheek volume with firmness. Keep the hop timing identical across sizes. Halve the vertical squash and stretch for the loading screen, compensating in width. Keep the belly round in flight, lift the cheeks before touchdown at 690 ms and let the belly spread from the centre. Share Flare’s continuous Wonder mouth. The star rises, makes one golden-ratio loop below the title and returns to its starting point. Follow the model sheet's looks page for hats. Sailor and Acorn cover the whole wick and its tint. Keep their brims continuous through the hop, landing and star catch. At rest, float the star 4 units higher for Sailor and 9 higher for Acorn. Compensate for crown stiffness during squash. The felt, ribbon, leaf and pom follow the action and settle at rest. Draw the wick in front of Director and Nightcap. Acorn freckles replace the cheeks. Use no beams or full-screen light. Calm keeps the star at rest. The palettes below still apply to the other brand illustrations.

Eyes are **Dots**, **Cozy** (the same dot under an arched lid, lower on the outside, because a flat or sagging lid looks bored) or **Smug** (a flat, heavy lid that reaches past the dot, for that unbothered look). Mouths are **Simple**, **Cat** (the guide's Catnap mouth), **Soft bean** and **Tiny**. All are flat `#0E0E12` ink (cream on Charcoal), keep their character through blinks, wonder and joy, and stay one stroke or shape. On the three loading screens a poke plays sheet 05's **Happy** (the guide's Delight), **Irritated** and **Sad** (`LumiMoodFace`). Happy shuts the look's own eyes into arcs. For Irritated and Sad, in every look, the lid cuts across the plain dot over the guide's own mouth. They arrive and leave on the guide's times, each turns straight into the next (`LumiMoodSpec.lean`), and the face says it alone: no hearts, anger marks, steam, gloom lines, eyebrow lines or tears. Blinks there are the guide's too: 60 ms down, 24 ms shut, 106 ms up. After little Lumi's triple-tap cheer it stands upright until the next idle loop's glance. Add new options in the guide's style. A removed option opens as the closest one left (`LumiCatalog.currentId`, proved in `LumiWardrobeSpec.lean`).

**How Lumi moves on the loading screens (Android phone and tablet).** Lumi is soft and has weight, and so does the star.

- **Flare's entrance:** Lumi stretches toward the light as it brakes, sinks and holds its breath, then starts with the
  burst (the guide's *Startled*). The scene's light falls on Lumi's own skin, never as a glow around it. The star lands
  hard enough to squash Lumi, then bounces once, `9.5` units (`LumiFlareSpec.lean`).
- **One blow** (`LumiLife.kt`, `LumiLifeSpec.lean`): the star's landing travels. First the tuft, then the body, the
  face, and last the cheeks, each starting while the one before still moves. It lands right of the middle, so it tips
  Lumi, and it bounces once. Peek and Spiral share one landing, a little lighter than Flare's long fall.
- **The tuft is loose:** it trails the head, swings past and settles, and the star rides on it. Under a hat that covers it,
  it doesn't move.
- **Eyes first:** the eyes go ahead of the face and the face ahead of the body. They stay inside the face (`3.8` units to
  the side, `3` up or down), dart a little, and blink with a big look. On Flare and Peek, Lumi looks up at the star once
  its first smile is over.
- **Never quite still:** in, a longer breath out, a short rest, every `3.8 s` (`5.4 s` and deeper under a hand). The face
  follows the chest about `0.2 s` later.
- **Spiral:** no two loops in a row are alike. Five of them differ in direction, size and how glad Lumi is after, then
  they start again. The first is the full one, and none is larger.
- **Touch**, the same on Flare, Peek and Spiral (`LumiTouch.kt`, `LumiTouchSpec.lean`): the body gives as the finger lands
  and leans away from that side. A tap brings the next mood when it lifts. Holding still for `400 ms` pets: eyes shut, a
  small press, the hand followed, a cross Lumi calmed, Delight after. Three quick strokes bring the guide's *Giggle*. A
  pull stretches Lumi, less and less the further it goes. One touch has one meaning. One that starts early in the
  entrance (Peek: before `0.74 s`; Flare: until just after the star lands) only squashes, lightly. A tap beside or above
  Lumi only draws its eyes: no touch ever starts the entrance over.
- **The star** leans about the tip it rests on when the tuft moves. A tap throws it for one turn. Lumi watches with an open
  mouth, and is glad when it lands. In the Spiral it is always home before its loop.
- **A long wait** (Flare and Peek): two glances up, a yawn, heavy lids, then a doze after about `16 s` of quiet. The next
  touch only wakes Lumi. Lumi never dozes while it is being dressed.
- **Goodbye:** when the video is ready everything else fades in the same `180 ms` as before, while Lumi ducks off the
  bottom of the screen, glad unless it was cross or sad. The picture waits for nothing.
- Vibration only answers a finger: a press, a hold, a giggle, letting go of a pull, a caught star. With *Remove
  animations* on, none of this runs.

**How little Lumi moves (Android phone and tablet).** The same rules, for the small Lumi on Home, empty pages, errors and
sheets (`LumiMarkLife.kt`, `LumiMarkSpec.lean`). The TV keeps its simple loops for now (`lively = false`).

- **A look with a reason:** right, left, up at its star, a double blink, all the way across, with uneven rests between
  (`1.5` to `4 s`). No two in a row are alike. On an empty page it searches side to side. The eyes go first, the face
  follows, the body tips last. It sleeps between looks to save the battery, so it does not breathe.
- **Loading:** it keeps its star up, a small toss to each side, and every fourth one turns.
- **Something went wrong:** a sigh. The eyes drop, a breath in, a longer one out, the tuft droops. The next one goes the
  other way.
- **Touch:** the body gives as the finger lands, and a scroll lets it go again without a hop. A tap in mid-hop flows into
  the next hop. The tuft trails, and the star comes down a moment after Lumi. The star always fits its slot.
- **The cheer** (three quick taps) and petting are as they were. Lumi stands upright for `2.48 s` after a cheer.
- **Launch:** the eyes keep up with the star, the face is a moment behind, the body turns last. Both landings travel up to
  the cheeks and the tuft. Everything after the first landing (`650 ms`) runs `1.28` times as fast as it was drawn, so the
  light is out after `1.93 s`: people see this at every cold start.

The system splash always shows the default look. Fade in the saved look between 95 and 210 ms. Headwear,
ears or wings, and glasses occupy separate layers. Keep glasses below low brims and fit the whole silhouette
inside compact marks. When two pieces overlap, show which one will be removed before applying the new choice.
Keep the connection error mark grey with a dim star.

**One Lumi at a time (Android phone and tablet).** The newest Lumi stays and the earlier one fades out (150 ms). When
the newer one goes, the earlier one fades back in (200 ms). Its space stays the same, so nothing around it moves. The
Home header keeps its star while Lumi is away, and never hides another Lumi. A sheet or the loading screen keeps its
Lumi when one loads on the page behind it. With *Remove animations* on, the change is
instant. Pages that swap (tabs, screens) leave each other's Lumi alone, so a swipe never flickers. The customiser's
previews don't count. The rule is `LumiOnScreen.kt`, proved in `OneLumiSpec.lean`.

Lumi is a small, squishy, round cinema spirit sitting in the front row of a darkroom, gazing upward into a warm projector beam. Clean geometric Rive vector shapes — never sketchy brush strokes, muddy flat brown, or harsh neon yellow.

**Why Silver-Screen Porcelain wins as Lumi's canonical body palette:**
1. **Darkroom figure-ground separation:** On `#09090B` Neutral Film Charcoal, a pale warm-porcelain dome (`#F2ECE2` crown) achieves **16.93:1** contrast without needing heavy cartoon outlines, staying crisp from `48px` launcher icons to `1024px` store artwork.
2. **True tungsten lighting physics:** A warm off-white surface naturally catches Cinema Amber (`#E5A93C`) rim light along its crown and rolls smoothly into smoked stone shadow (`#7D756C`) at the base — avoiding the muddy khaki cast that mid-browns suffer on dark OLED screens.
3. **Triad unity:** Lumi embodies Vera's exact Silver-Screen Ivory + Cinema Amber + Neutral Charcoal brand triad instead of introducing an unrelated hue.

| Lumi Part | Canonical Token (Silver-Screen Porcelain) | Hex | Notes |
|---|---|---|---|
| **Beam Core** | `lumi-beam-core` | `#FFF4D2` | Warm white-gold filament center, fades upward |
| **Beam Body** | `lumi-beam-amber` | `#E5A93C` | Signature Cinema Amber cone + radiating kinetic lines |
| **Beam Edge / Warmth** | `lumi-beam-copper` | `#DF863A` | Outer filament warmth & sparkle stars (`✦`) |
| **Body Crown (lit)** | `lumi-body-crown` | `#F2ECE2` | Soft warm porcelain catching overhead tungsten light |
| **Body Midtone** | `lumi-body-mid` | `#C9C0B4` | Warm linen-stone transition |
| **Body Base Shadow** | `lumi-body-shadow` | `#7D756C` | Cool-neutral smoked shadow grounding Lumi into `#09090B` |
| **Eyes** | `lumi-eye` | `#0E0E12` | Glossy deep obsidian ovals, positioned wide & looking upward |
| **Eye Catchlights** | `lumi-catchlight` | `#FFF8EB` | Two crisp circles per eye (large upper-left + smaller lower-right) |
| **Blush & Tongue** | `lumi-blush` | `#E68A7E` | Muted coral-peach pill ovals on cheeks + tongue curve inside `#191416` mouth |

*Researched alternate studies:* **Moonlit Slate** (`#95A3B8` → `#4E586B`, cool-vs-warm complementary grading) and **Toasted Mochi** (`#C4AA96` → `#6D5A4F`, warm-taupe refinement of the original colored sketch).

### Rive Integration & Mandatory Fallback Spec
- **Progressive enhancement:** Rive is used strictly for **Lumi character islands** (never standard navigation bars, tabs, or scrolling grids). Every Lumi slot must ship a static SVG fallback (and Android Vector Drawable / SwiftUI vector) so screens render identically if Rive is absent or disabled (e.g., low-RAM TV WebViews).
- **State Machine contract (`LumiCompanion`):**
  - `lookX` (`Number`, `-1..1`) & `lookY` (`Number`, `-1..1`): gentle eye + catchlight tracking toward the projector beam or pointer/focus.
  - `beamIntensity` (`Number`, `0..1`): soft breathing tungsten glow (`3.6s` sine cycle at idle).
  - `mood` (`Enum`: `idle`, `welcome`, `empty`, `loading`, `error`, `party`, `kids`): shifts mouth/blink cadence and beam warmth (e.g., dim flickered beam on `error`, gentle upward wonder on `loading`, twin side-glints on `party`).
- **Reduce Motion contract:** When OS `prefers-reduced-motion: reduce` or Android *Remove animations* is active, lock Rive to its calm static pose for the current mood (frozen motion, steady beam at `0.75` or `0.34` on `error`) or swap directly to the static SVG.

---

## 3. Color System

All contrast ratios below are mathematically verified against WCAG 2.1 sRGB relative luminance (`L`).

### Neutral Film Charcoal Ramp (Unified Across All Platforms)
Colorist-grade neutral charcoal with zero blue or sepia cast so every genre's artwork stays color-accurate.

| Semantic Token | Hex | Role | Contrast vs Ground |
|---|---|---|---|
| `--vera-oled` | `#000000` | Full-screen video player backdrop & pure-black cinema frame only | — |
| `--vera-ground` | `#09090B` | Primary screen canvas across Phone, iOS, TV, Desktop, Web | `1.00:1` |
| `--vera-surface` | `#121215` | Cards, bottom sheets, menus, panels, list tiles | `1.07:1` |
| `--vera-raised` | `#1B1B20` | Elevated controls, inputs, hover fills, secondary containers | `1.15:1` |
| `--vera-hairline` | `rgba(255, 255, 255, 0.08)` | Subtle container borders & section dividers | — |
| `--vera-border` | `rgba(255, 255, 255, 0.14)` | Interactive control outlines & focusable edges | — |
| `--vera-border-strong` | `rgba(255, 255, 255, 0.24)` | Active input outlines & focused borders | — |

### Text & Ink Ramp (WCAG AA Verified on Ground, Surface & Raised)
| Semantic Token | Hex | Role | On `#09090B` | On `#121215` | On `#1B1B20` |
|---|---|---|---|---|---|
| `--vera-ivory` | `#F4F1EA` | Primary buttons (Play, active pills), `Vera` wordmark, display titles | `17.64:1` (AAA) | `16.58:1` (AAA) | `15.21:1` (AAA) |
| `--vera-text` | `#F4F4F6` | Primary UI body text, labels, metadata values | `18.11:1` (AAA) | `17.02:1` (AAA) | `15.62:1` (AAA) |
| `--vera-text-secondary` | `#C8C8D0` | Synopses, subtitles, secondary descriptions | `11.96:1` (AAA) | `11.24:1` (AAA) | `10.32:1` (AAA) |
| `--vera-text-muted` | `#9E9EA9` | Supporting metadata, timestamps, inactive tab labels (Android phone `Dx.Muted`: `#A2A2AD`, so it still reads 4.5:1 on `Surface3` over `Raised`) | `7.54:1` (AAA) | `7.09:1` (AAA) | `6.50:1` (AA+) |
| `--vera-text-quiet` | `#858592` | Placeholders, helper text, tertiary captions (hard AA floor; Android `VeraTokens.TextTertiary`, a Stremio theme computes its own, checked by `VeraContrastTest`) | `5.46:1` (AA) | `5.14:1` (AA) | `4.71:1` (AA) |
| `--vera-ink-on-light` | `#09090B` | Text/icons over `#F4F1EA` Silver-Screen Ivory fills | `17.64:1` (AAA) | — | — |

> **Rule:** Never place readable body or placeholder copy dimmer than `#858592` (`4.71:1` on `Raised`). Reserve lower opacity strictly for disabled controls (`opacity: 0.45`) and non-text decorative dividers.

### Brand Signature vs. Interactive Chrome
- **Primary Interactive Chrome (`#F4F1EA` Silver-Screen Ivory with `#09090B` ink):** Used for primary CTAs (`Quick Play`; on the phone Play takes the accent, see below), selected type pills (`All / Films / Series`), and high-visibility focus states so bright accent colors never compete with movie artwork.
  - Text actions follow the same rule: a dialog's confirm (Android `VeraDialog`'s default, `OK`, `Done`, `Set a PIN`) is Ivory text, a destructive confirm uses `Destructive`, and a link (e.g. `Read more on Wikipedia`) uses the text colour with an underline. The Viewer accent never marks an action or a link, except Play on the phone.
  - **Play on the phone:** *Play* / *Continue* on a title page and on Home's billboard, and the rating thumbs that slide out of it, are filled with the Viewer accent with `onAccent` ink. *Restart* next to it follows, or stays `Surface3` with a `Divider` border (Settings, *Look & sound*, *Restart button*).
- **Canonical Brand Signature (`#E5A93C` Cinema Amber):** Reserved for the brand identity (Lumi's beam, wordmark dot, marketing), watch progress bars, active rating highlights, and live/focus signifiers when no Viewer override is active.
  - `--vera-amber`: `#E5A93C` (`9.54:1` on `#09090B`, `10.07:1` with `#000000` `wcagOnAccent` ink)
  - `--vera-amber-soft`: `#E5B567` (`10.55:1` on `#09090B` — text tint & soft highlights on dark)
  - `--vera-amber-deep`: `#DF863A` (`7.21:1` on `#09090B` — tungsten filament core & active press depth)
  - `--vera-amber-wash`: `rgba(229, 169, 60, 0.14)` (subtle badge/chip tint)

### Viewer Personalization & Accent Contrast Law
External marketing, splash, and the brand mark stay locked to **Cinema Amber (`#E5A93C`)**. Inside the app, each Viewer keeps 8 cinema-graded accent swatches plus `"Use theme accent"`, `"Home's poster"` (Sonnenfeld shadow-graded via `gradeCinemaShadow`), and Stremio Premium dark themes (`Blueberry`, `Lime`, `Night`, `Ocean`, `Vulcano`):

| Slot | Stored Key | Name | Hex | On `#09090B` | Required `onAccent` Ink | Ink Contrast |
|---|---|---|---|---|---|---|
| 1 (Default) | `amber` | Cinema Amber | `#E5A93C` | `9.54:1` | `#000000` | `10.07:1` |
| 2 | `red` | Warm Vermilion | `#D63D32` | `4.33:1` | `#FFFFFF` | `4.59:1` |
| 3 | `blue` | Cobalt | `#4B8FE6` | `6.04:1` | `#000000` | `6.37:1` |
| 4 | `purple` | Iris | `#9277F2` | `5.82:1` | `#000000` | `6.14:1` |
| 5 | `green` | Sage Emerald | `#32B874` | `7.81:1` | `#000000` | `8.22:1` |
| 6 | `pink` | Dusty Rose | `#E36C94` | `6.48:1` | `#000000` | `6.84:1` |
| 7 | `copper` | Projector Copper | `#DF863A` | `7.21:1` | `#000000` | `7.61:1` |
| 8 | `white` | Silver Bone | `#F4F1EA` | `17.64:1` | `#000000` | `18.62:1` |

> **WCAG `onAccent` Invariant (supersedes legacy `L > 0.4`):** Always compute foreground ink on any accent or poster-derived fill via `wcagOnAccent` (`blackContrast >= whiteContrast → #000000`, else `#FFFFFF`, crossing at `L = sqrt(1.05 * 0.05) - 0.05 ≈ 0.179`), which guarantees **≥ 4.58:1** contrast across every possible sRGB color (`AccentThemeSpec.lean`). Legacy saved `"crimson"` keys alias cleanly to `"red"` (Warm Vermilion).
> **Dynamic Poster Washes:** Keep `VeraLook.gradeCinemaShadow` (anti-mud yellow-to-amber bend, green-to-emerald cool, `lumCap = 0.042`, 22% blend toward `--vera-ground`) so poster glows stay velvety dark and never wash out white or ivory text.

### Semantic Status & External Rating Tokens
| Token | Hex | Soft Surface | Use |
|---|---|---|---|
| `--vera-ok` | `#34D374` | `rgba(52, 211, 116, 0.14)` | Synced, cached stream, download complete |
| `--vera-warn` | `#E5A93C` | `rgba(229, 169, 60, 0.14)` | Transient fallback, unverified route, caution |
| `--vera-danger` | `#F05252` | `rgba(240, 82, 82, 0.14)` | Destructive action, permanent route failure, error |
| `VeraTokens.DestructiveFill` (Android) | `#C93A3A` | | The filled button that deletes for good (*Delete all history*), with white words |
| `--vera-imdb` | `#F5C518` | — | Official IMDb score badge only |

---

## 4. Typography

Two open-license (SIL OFL) families, each assigned one strict, non-overlapping role so hierarchy feels cohesive and cinema-native (no serif "notebook" contrast against darkroom UI):

| Role | Family | Weights Loaded | Where Used |
|---|---|---|---|
| **Display & App Headings** | **`Bricolage Grotesque`** (variable, `opsz` auto) | `600`, `700` | `Vera` wordmark, screen titles (*Library*, *Search*, *Discover*), shelf/rail headers, Title-page headings, Mood spotlights, empty-state headlines, dialog/sheet titles |
| **UI & Metadata** | **`Inter`** (native `Roboto` / `SF Pro` allowed as mobile body fallback until bundled) | `400`, `500`, `600`, `700` | Body descriptions, buttons, pills, tabs, settings rows, ratings, runtimes, 10-foot TV labels |

### Semantic Type Scale
Unitless line-heights scale cleanly across Dynamic Type and Android font-size scaling. Never drop below weight `400` under `18px`.

| Token | Font | Size | Weight | Line Height | Tracking | Example |
|---|---|---|---|---|---|---|
| `type-hero` | `Bricolage Grotesque` | `clamp(2rem, 3.6vw, 3.25rem)` (32–52px) | `700` | `1.08` | `-0.025em` | Marketing hero, Billboard title |
| `type-editorial` | `Bricolage Grotesque` | `22–28px` | `700` | `1.18` | `-0.025em` | *"Make it yours."*, Mood card feature |
| `type-screen` | `Bricolage Grotesque` | `24–28px` | `700` | `1.18` | `-0.025em` | *Library*, *Search*, Title detail H1 |
| `type-section` | `Bricolage Grotesque` | `18–20px` | `600` | `1.25` | `-0.015em` | Shelf headers (*More Like This*, *Collection*) |
| `type-card-title` | `Bricolage Grotesque` | `15–16px` | `600` | `1.30` | `-0.01em` | Episode title, sheet title, card heading |
| `type-body` | `Inter` | `14–15px` | `400` | `1.50` | `0` | Synopses, settings descriptions, dialog copy |
| `type-control` | `Inter` | `14–15px` | `600` | `1.20` | `0` | Buttons, tabs, filter pills, nav links |
| `type-meta` | `Inter` | `12–13px` | `500` | `1.35` | `0` | `8.1 · 2023 · 1h 46m · 4K HDR` (`tabular-nums`) |
| `type-micro` | `Inter` | `11px` | `600` | `1.25` | `0.05em` | Uppercase technical badges (`4K`, `HDR`, `DOLBY`) only — never body text |

### Typography Rules (`better-typography`)
- **Tabular numerals:** Set `font-variant-numeric: tabular-nums` (Compose `fontFeatureSettings = "tnum"`) on every rating, runtime, episode number, year, count, and playback scrubber timestamp so digits never jitter.
- **Measure & wrapping:** Cap synopses and paragraphs at `60–75ch`. Apply `text-wrap: balance` to headings and short 1–3 line blurbs; `text-wrap: pretty` to paragraphs.
- **No synthetic weights:** Load only actual font weights in use; disable browser faux-bold/faux-italic synthesis when bundled.
- **No eyebrow kickers:** Do not place small all-caps labels directly above headings; let the heading stand on its own.
- **Typography-aware underlines:** Use `text-underline-offset: 0.28em` and `text-decoration-thickness: from-font` for inline text links.

---

## 5. Surfaces, Optical Glass, Spacing & Posters

### Matte Darkroom + Selective Optical Glass
- **Default surfaces are solid matte charcoal:** Cards, dialogs, bottom sheets, dropdown menus, and side drawers use `--vera-surface` (`#121215`) or `--vera-raised` (`#1B1B20`) with `1px` `--vera-hairline` borders. Never turn scrolling content containers into blurred glass.
- **Optical Cinema Glass is reserved strictly for floating chrome:** Floating bottom tab bar, scrolled sticky top nav, and on-screen video player HUD controls use:
  - Fill: `rgba(18, 18, 22, 0.86)` + `backdrop-filter: blur(20px) saturate(135%)`
  - Top-lit specular rim: `1px` vertical gradient from `rgba(255,255,255,0.20)` (top) → `rgba(255,255,255,0.08)` (mid) → `rgba(255,255,255,0.04)` (bottom)
  - Elevation shadow: soft vertical offset (`0 16px 40px rgba(0, 0, 0, 0.55)`), never a zero-offset colored glow.

### Notices (Android phone and tablet)
- **A solid pill, as wide as its words:** `--vera-raised` with the glass's top-lit rim and a soft shadow, never see-through: it lies over rows and posters, and what's under it must not read through. At least `48dp` tall with `24dp` corners, so more lines make a soft card; at most `480dp` wide, and `20dp` from the screen's sides. Body type at Medium weight, in the middle; with an action the words start at the left and the action (*Undo*) is Ivory text.
- **In the middle, `12dp` over the tab bar** (or the cast's bar on top of it), else over the bottom edge.
- **Motion:** it rises a third of its height while it fades in (`Ui 200`, `Move 320`) and fades out over `Exit 150`. One that takes another's place doesn't rise: the old one goes (`Press 100`), then the new one fades in. With *Remove animations* it's there at once.
- **What a row does, the row says:** an answer to a tap on a row goes in that row, when it has a line for it, so that nothing covers what was tapped. *Check for updates* says *Looking for an update…*, *You have the latest* or *Couldn't check right now. Tap to try again.* in its own line, with a spinner or a green tick in the chevron's place.

### Corner Radius Scale (Uniform Across Clients)
| Token | Value | Use |
|---|---|---|
| `radius-micro` | `4px / 4dp` | Technical badges (`4K`, `HDR`), progress tracks |
| `radius-small` | `6px / 6dp` | Compact chips, keyboard hint caps (`K`, `/`) |
| `radius-poster` | `8px–10px / 8–10dp` | Poster wall tiles (`8dp` compact rails, `10dp` Library/Search grids) |
| `radius-control` | `10px / 10dp` | Buttons, inputs, menu rows, dropdowns |
| `radius-sheet` | `16px / 16dp` | Bottom sheets, modals, anchored popovers |
| `radius-hero` | `18px / 18dp` | Featured Billboard card, promo banners |
| `radius-pill` | `999px` | Type pills (`All / Films / Series`), floating tab bar, avatars |

### Spacing & Poster Wall Discipline
- Base grid: `4px / 4dp` increments. Outer screen margins: `20dp` on Phone, `48px` on TV (1080p scale), `clamp(20px, 4vw, 64px)` on Desktop. Always leave more space above a section heading than below it (`24dp` top / `12dp` bottom). On phone Home the billboard sits `16dp` above the first row (`VeraSpace.billboardGap`), and poster cards sit `8dp` apart horizontally (`VeraSpace.posterGap`).
- Android phone spacing steps (`VeraSpace`): `xs 4`, `sm 8`, `md 12`, `lg 16`, `xl 20`, `xxl 24`, `section 28`, `xxxl 32` dp for every padding, gap and spacer. The only off-grid values are `hair 2dp` (badge and chip insides) and `nudge 1dp` (optical side bearing). Larger layout clearances (40 dp and up) stay explicit at their call site.
- **Posters are artwork-only by default:** `2:3` aspect ratio, no text titles underneath unless the Viewer turns on *Poster labels*.
  - **In progress:** `3dp` progress bar along bottom edge in active accent (`#E5A93C` default).
  - **Watched:** crisp check badge top-right + slightly dimmed poster art (`0.68` alpha).
  - **Downloaded:** small download-arrow badge bottom-left on dark scrim pill.
- **Phone Home row header:** `48dp` tall: the title, a chevron after it (the whole title opens See all), and `⋮` at the right edge on every row Home can move (Move up, Move down, Hide row, Edit Home; hiding acts at once with `Undo`). With a `48dp` header the gap under it (`rowHeadBottom`) is `0`. Home ends with an `Edit Home` secondary button and one line under it.
- **Continue Watching card (phone):** the row's poster width, `2:3` art with the progress line on the art's bottom edge (inside its rounded clip), and under it Info and `⋮` as two `48dp`-tall halves of the card. Tapping the art plays; `⋮` or a long press opens options.
- **Phone billboard:** `0.77` upright ratio; it may give up to `15%` of its height (`MOST_CUT` `0.15`) so Continue Watching's play circles clear the floating bar on first view. A shorter card crops the title and art.
- **Phone Search Home:** section titles are `48dp` heading rows (title left, a text button with a chevron right: *Clear*, *All moods*, *All genres*; Studios/Networks list every curated name, with no button). Rows are `56dp` (Recent `48dp`) with a `36dp` lead slot, `14dp` to the words and a hairline from `70dp`; Genres and Studios/Networks are two-column `52dp` name rows. One Browse card (`168dp`, `radius-hero`, a fan of three posters) that pages only when swiped, with `6dp` dots (`16dp` for the current one). NEW badges are neutral (secondary text, strong border).
- **Phone Filter and Sort sheets (Search, Browse):** rest at `0.50 ×` the window's height, rounded down to `8dp` and never shorter than the Sort list; grow to `0.70 ×` (the thumb-reach limit). Scrolling up grows the sheet before its list scrolls; scrolling down brings the list to its top, then shrinks the sheet to rest, and past rest `− 96dp` it closes on release. The sheet follows the finger 1:1 and a fling carries to the next stop. Both tabs share one height, and a sheet always opens at its top. Library's Filter/Sort sheet uses the same reach. Options are ordered most-used first; a long list (Genres) is its own sub-page at the same height (`SheetReach`).
- **Buttons (phone):** `48dp` tall, `radius-control`, `20dp` icon: primary is Ivory with ink, secondary is `--vera-raised` with a `1dp` `--vera-border-subtle` border (`VeraButton`).
- **Loading placeholders:** Fixed muted charcoal tiles (`#16161B`) matching exact final poster geometry (`CLS < 0.05`). No moving shimmer sweeps.
- **Reserve every line that can appear; fill late parts in one crossfade.** A screen that fills in from several sources holds the space of every line it may show from its first frame (a `#16161B` tile the size of what comes), so nothing below moves once the screen is up; the late parts replace their tiles together in one `Reveal` (`120ms`) crossfade once every source has answered, or after `RatingsWait` (`800ms`). Phone title page: the ratings line is `18dp` (`VeraSize.ratingLine`) with tiles IMDb `54`, RT `47`, MC `38`, TMDB `60` dp, `12dp` apart; *Directed by* / *Created by* is held by a `120 × 12dp` tile (`makerTileWidth`/`makerTileHeight`); Production / Network by `28dp` pill tiles (`brandPill`, `brandPillWidth 92`); the story's *more* is decided before the first frame.
- **A dark logo turns white (phone title page):** never put a glow, shadow or plate behind it. Use the title's own white logo first. Without one, a logo whose letters are drawn in a second colour (Spider-Verse) stays as it is, a plain one is painted white (faint shadow pixels dropped), and a solid dark box gives way to the title in white words. A logo that reads as it is keeps its colours, and one already on screen never changes.
- **A stream is a paper ticket (Android phone and tablet).** Dark paper `#2A2A31` with ivory ink; only Vera's own pick is amber. A
  `66dp` stub has the quality with HDR or Dolby Vision under it (the play mark on Vera's pick), then a line of `3.5dp` holes every
  `6.6dp` between two `7dp` notches; the half you keep has the source as its title, the facts in one line, then where it's from and the
  file name. At least `96dp` tall, taller with larger text; the stub stays as wide. Every ink has at least 4.5:1 on its paper where it
  is lightest and darkest (`VeraTicketTest`). No pills, borders or glow on it.
- **Picking one rips it, and that is the way to the loading screen.** The half you keep pulls: the paper gives for `55ms`, tears hole by
  hole, faster and faster, until `235ms`, snaps, and flies on with the speed it had to the title's place on the loading screen
  (`470ms`, no bounce) as the film's name replaces its print; the stub flicks back and drops. The list goes dark behind it.
  The stream was asked for with the tap: nothing waits for the ticket. A stream that never showed a picture keeps its ticket, torn and
  duller, with *Retry* where its stub was and its quality after *Didn't play*. A long file name goes on after one of its dots. Reduced motion: the ticket fades in at rest. Casting, downloading and another app don't rip it.
- **Detail action row: at most 4 circles, one-line labels, the rest under More.** Phone title pages show **My List · Download · Streams · More** on films and series: a `72dp` row (`VeraSize.actionRow`: `48dp` circle, `8dp` gap, one `16dp` label line) of four even slots with `12dp` sides. Anything else (Mark as watched at the top, then Your rating) lives in the More sheet. Above about `1.5×` text the row scrolls sideways rather than wrapping labels.
- **Title page error (phone):** the failure block starts `31dp` below the hero (`VeraSize.detailFailTop`); `Try again` fades it out over `150ms` and asks again in place, keeping the failed layout until the sources are seen asking (or `RefetchSettle`, `800ms`, should they fail again at once).

- **One screen header (phone, `VeraScreenHeader`):** a `56dp` row with a `48dp` leading slot (back arrow, Home's Lumi mark, or Library's dot), the title in Bricolage Grotesque `600 21.4` on a `74dp` cap line starting `56dp` in, and trailing actions centred near the right edge. It grows taller with large text rather than cutting the title. Every pushed and tab screen uses it except Search (its field is the header) and title pages (the hero is). Home's *Welcome, <name>* and Library's folded title use the same title style.
- **One menu recipe:** a header with the title and a short meta line (secondary text, *Films · Cinemeta*, *Film · 2003 · 2h 5m*; missing parts left out), a divider, `48–51dp` rows, and dividers only between groups, never inside one. The hold menu, Home's row ⋮ menu and a title page's More sheet follow it; the floating hold card keeps its own `16dp` inside.
- **Subtitles and Audio (phone player, Android and iPhone):** a list of languages, one `44dp` row each: the tick on the left when it plays, then the number of its versions and an arrow when it has more than one. A tap plays it, a tap on the one that plays opens its versions under it (`40dp`, `48dp` in). Up to five languages are all on the menu; with more, the viewer's first three and what plays, then *More languages*. Where a version is from shows only among the versions. On and off is a switch in the header, never a row. What isn't a language (*Size and timing*, *Sound*) is one row with its value under a hairline at the sheet's end, which stays while the languages scroll.
  The cast sheet has the same rows, with the switch as its first row (*Show subtitles*), since its tabs take the header. So does the TV player's panel, in `42dp` rows with a white row under the remote; its switch is ivory, as in TV Settings.
- **Sheet gutter:** every sheet and modal header sits on the `20dp` screen margins (`VeraSpace.gutter`), including the hold menu's sheet fallback (large text, small screens). Floating cards keep their own inside padding.
- **Settings keys in use:** one plain line in the row's secondary text, names joined with ` · ` (*TMDB · TVDB · MDBList*). A key's own row says *Added*, *Not added* or *Shared by …*, then what the key is for, in the same line. No status pills.
- **Picking titles (phone Library):** a ticked poster eases to `95%` inside a `2dp` Ivory ring at `90%` with `2dp` of ground before it; its tick is an Ivory circle with an ink check, an unticked one a hollow `24dp` circle. While picking, the floating bar swaps its tabs for ✕ (`48dp` touch) and *N selected* (Inter 600 16, tabular numbers) and its profile circle for **Confirm**: an Ivory `58dp` circle with an ink check (never the accent: amber stays off the bar), at `45%` and inert with nothing ticked (*Select titles*). A long press while picking ticks the range from the first ticked title. Done ends in a snackbar with *Undo*.
- **Brand name pills grow with text:** a production/network name pill is at least `28 × 92dp`, as tall as one line of its label needs and as wide as the name (up to the space between the margins); logo pills keep their fixed size.

---

## 6. Iconography

- **Canonical sources:** [`tools/icons/vera-icons.js`](tools/icons/vera-icons.js) (Search Mood & Genre icons compiled to Compose vectors via [`icons2kt.py`](tools/icons/icons2kt.py)) and [`VeraUiIcons.kt`](tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/shared/VeraUiIcons.kt) (Android phone UI, navigation, player HUD, and settings icons on the same `24×24` / `1.9dp` rounded-stroke grid).
- **Grid & stroke:** Single `24×24` viewBox, consistent `1.8–2.0px` stroke weight (`1.45dp` reserved for inner micro-glyphs like `"10"` in skip arcs and `"HD"` in quality), `stroke-linecap="round"`, `stroke-linejoin="round"`.
- **Two deliberate styles:**
  - **UI & Genre icons:** Clean stroke-only (`1.8–2.0dp` stroke; solid fills reserved for optically centered `Play`/`Pause`, `MoreVert` dots, `Star`, and active saved/liked marks; active bottom-tab icons use a `0.22` soft tinted fill beneath the stroke).
  - **Mood icons:** Soft translucent tinted shape (`16–22%` alpha) layered underneath the crisp `1.9dp` line drawing.
- **Optical alignment:** Nudge play triangles right by `1px` inside circular containers so they center optically, not mathematically.
- **Accessibility:** Icon-only controls require an explicit action label (`"Close filters"`, `"Play trailer"`, never `"X"` or `"Trash icon"`).

---

## 7. Motion, Haptics & Accessibility

UI chrome stays quiet, fast, and bounce-free; expressive physics belong strictly to **Lumi** inside Rive islands.

### Timing & Easing Tokens
| Token | Value | Use |
|---|---|---|
| `--ease-out` | `cubic-bezier(0.16, 1, 0.3, 1)` | Entrances, sheets opening, focus reveal, drawer slide |
| `--ease-standard` | `cubic-bezier(0.2, 0, 0, 1)` | State toggles, tab switches, grid reflow |
| `--dur-press` | `100ms` | Touch/click down compression |
| `--dur-exit` | `150–200ms` | Closing sheets, dismissing popovers, fading overlays (**always faster than enter**) |
| `--dur-ui` | `180–240ms` | Filter toggles, chip changes, search expansion, grid item glide |
| `--dur-sheet` | `280–300ms` | Bottom sheets, modals, filter drawers entering |

Android phone uses one value per role from `VeraMotion.Dur`: `Press 100`, `Exit 150`, `Ui 200`, `Move 320` (sheets, page steps and Search's header/grid moves, matching the Search grid mockup), `Slow 480` (ambient washes), `SlideOff 180` / `Arrive 260` (a mood page's title leaving and Browse fading in after the swipe), `Nudge 240` (a one-time hint movement), `Reveal 120` (a title page's rating logos replacing their held tiles, all at once) with `RatingsWait 800` (the longest a title page waits for every rating source), `RefetchSettle 800` (how long a title page's Try again keeps the failed layout when the sources fail again at once), and `Calm 120` for the reduced-motion cross-fade between screens. The player's controls, cards and menus use the same values. Endless loops (shimmer, spinners, breathing) and the launch intro keep their own timings.

### Motion Rules
- **Press feedback:** Scale enabled interactive posters and buttons to `0.96` (`0.965` on Desktop) on touch-down/active. Never apply press scale to disabled controls.
- **No bounce on UI chrome:** Spring damping = critically damped (`bounce: 0`). Single permitted micro-overshoot: sort-direction arrow flip (`280ms`). The phone bar's lens and the quick-switch capsule use damping ratio `1.0`; the lens moving from the pill to the profile circle is a fade, not a slide across the gap.
- **Modals & popovers:** Enter from `scale(0.98)` + `opacity: 0` (never `scale(0)`), anchored to their trigger's `transform-origin`.
- **Exact properties only:** Animate `transform`, `opacity`, `clip-path`, and `filter` explicitly — never `transition: all`, never animate `width`/`height` layout geometry.
- **Hover hygiene:** Gate hover effects inside `@media (hover: hover) and (pointer: fine)` so touch taps never leave stuck hover states.
- **Theme-switch suppression:** Temporarily disable CSS color transitions for one frame during theme or Viewer accent swaps so the whole screen does not smear.
- **Reduced Motion:** Under `prefers-reduced-motion: reduce` / Android *Remove animations*, replace movement/scale entrances with a crisp `120ms` opacity cross-fade, snap layout changes, and freeze Lumi to a static pose. (Brief `0.96` press scale may remain as tactile feedback.) On the Android phone that fade is for whole screens: a tab, a pushed screen, a Settings section and Back all fade over `Calm 120`, the tab bar with them, and nothing moves. Smaller parts (chips, ticks, menus, the bar's lens, a screen's own title) change at once: with *Remove animations* on, Android's animation scale is 0 and Compose ends every tween in its first frame, so a `tween(Calm)` there shows as a cut. A fade that must be seen counts frames itself (`VeraCalmFade.kt`, `VeraTitlePage.fly`). It's a plain cut before Android 10, and with the phone on its side where the tabs' rail comes or goes.

- **Poster to title page (phone):** a tapped poster grows into its title page (`256ms`, Standard) while the screen behind dims over `120ms`; the picture cross-fades into the page's own (`32–152ms`), the facts and buttons arrive from `64ms` and the logo from `112ms`. Back shrinks the page into the poster's slot (`208ms`), where the poster takes over again. If the poster is no longer on screen, the page shrinks to `92%` and fades. While the page's picture is late, the tapped poster stands in with its foot shaded, and the logo comes in over it on time: a title page never waits for its picture to say its name. A wide card's words, badges and play circle fade in the first quarter of the way instead of growing.
- **Swipe down to leave a title page (phone):** from the top of the page only. For the first `56dp` the page follows the finger at full size with its corners rounding to `28dp`; then `size = 1 − .42 · e²/(e² + 260²)` for `e` dp past that. It leaves when the pull plus `250ms` of the finger's speed passes `110dp`, on a spring without bounce (`272ms`) that keeps that speed; otherwise it returns to full (`240ms`) without passing it. It can be caught on its way. Android's back swipe ends in the same flight. Reduced motion: the page follows the finger, then fades over `Calm 120`; opening shows the page at once and fades only its picture. On its side the phone keeps the plain page step.
- **Hold Back (phone title pages):** a tap on the Back arrow leaves one title. A long press leaves every title opened from another one (More Like This, an actor's search) and lands on the screen the first was opened from, with the `LONG_PRESS` haptic and the plain page step (`Move 320`) instead of the poster's flight. On the first title it's an ordinary Back. A one-time notice, *Hold the back arrow to return to where you started*, comes on the third title deep, and TalkBack gets *Go back to where you started* on the arrow. While it's held, a `3dp` ring just inside the arrow's `40dp` circle fills clockwise in the active accent, over a white track at `24%`: nothing for the first `100 ms`, so a tap never flashes it, full at `550 ms` (or Android's own longer time) as the haptic comes. Let go early and it empties in `150 ms`. It runs by the clock, also with *Remove animations*, since it tells how far the hold is.
- **Swipe-to-leave titles (phone mood pages):** the title follows the finger; past `96dp` (or a `1500dp/s` fling after `24dp`) a haptic fires and the visible cue (*← Browse*) turns ivory and reads *Let go for Browse*; on release the title slides off (`SlideOff`) and the next page fades in (`Arrive`). Short swipes spring back. The title is clipped to its own box, so it never slides over the back arrow. Reduced motion: a `120ms` fade. A one-time `24dp` nudge (`Nudge`) teaches it, and TalkBack gets a *Go to Browse* action plus a visible back arrow.

- **Tab bar gestures (phone):** the first tap never waits for a second. A double tap (`300ms`, Android's double-tap timeout) or a long press may add exactly one action to a tab (Search: ready to type; Library: its Filter and Sort sheet; Profile: Settings), and each is also a TalkBack custom action on that tab. Tapping the tab you're on glides it to the top: two rows' worth jump, then `Move 320` ease-out (reduced motion: a `Calm 120` fade), and the header returns with it so nothing overlaps.
- **Picking titles motion:** start (`320ms`): tabs and avatar leave (`Exit`, Accelerate, up `8dp` / scale `0.6`), Confirm arrives (`Ui`, scale `0.69 → 1`), ✕ and the count rise from `+8dp`, ticks fade in. Leave (`300ms`) runs the reverse with the tabs back over `Ui`. The count's digits roll up as it grows and down as it shrinks. Reduced motion: one `Calm 120` cross-fade; haptics stay.

### The December Story (Android phone and tablet)

Every slide has one flat, calm ground, one text colour and one key colour (`StoryInk`), and no gradient, glow or glass: the
posters and stills are the strongest colours on it. A slide about one title or person takes both from the artwork (`StoryColours.kt`): its
strongest hue and the one there is most of beside that, the cooler for the ground and the warmer for the headline, or the other way around when
the slide beside it needs it. Grounds are a pale tint (OKLCH lightness `.915`, strength `.03`) or a deep one (`.3`, `.05`), and take turns.
Never a dark yellow (brown), a dark lime (olive) or a light orange (salmon): those go to rust, green and gold. Text has `9:1`, the headline's
colour `4:1`; artwork without colour leaves the slide its own. What moves is the year itself: one block for every play, the same blocks on every slide, filled with the posters and
stills of what was played. The ground opens from where the finger was (`560 ms`), the blocks fly to their next place in `860 ms`, and the
headline comes up line by line from behind an edge. Headlines are Bricolage Grotesque 700 at `48`, small text Inter 500 at `17`, on a stage of
`412 × 860`. Lumi stands on the slide's shapes, never on a poster. It wears the viewer's own look, with an extra only on four slides
(headphones, reading glasses, nightcap, beret), and always just its own on the last.

### Cast Screen (Android)

- The still fades into the ground well above its bottom edge; title and controls sit on the ground, never on the picture.
  Lumi doesn't come here.
- Folding into the bar over the tabs: the still flies for 320 ms (`Move`, `Standard`). The words are gone in 100 ms,
  before the page under them shows, and come 100 ms after it is covered, so two pages of words never cross.
- *Remove animations*: one 120 ms cross-fade, nothing flies.
- Seek bar: 4 dp with a 12 dp thumb, 6 and 18 dp while held; intro and credits are separate pieces in amber at 26 %.
  The time bubble takes the place of the time it would cover.

### Mobile Haptics (Android / iOS)
- `CLOCK_TICK` / light selection: filter/sort taps, chip removal, segment switch.
- `LONG_PRESS` / medium impact: holding a poster to lift its context menu.
- `CONFIRM` / notification success: completing a menu action (paired with Undo snackbar).

### Accessibility Floor (WCAG 2.2 AA — `better-accessibility`)
- **Targets:** `44×44dp` minimum on touch (Phone/iOS), `40×40px` on Desktop, `48px+` focusable targets on TV, ≥ `8dp` separation between adjacent interactive targets.
- **Visible focus rings:** Style `:focus-visible` (never strip outlines without replacement) with a `2px` solid `#F4F1EA` ring + `3px` offset (`≥ 15:1` contrast against every neutral surface).
- **Sticky chrome clearance:** Pad scroll containers (`scroll-padding-block`) by sticky header and floating tab bar heights so focused items are never hidden underneath chrome.
- **Overlays:** Trap focus inside open dialogs/sheets, close on `Escape` / Android `Back`, set background inert, and restore focus to the opener on close.
- **Decorative layers:** Always set `pointer-events: none` on ambient poster washes, beams, and glows so they never intercept taps or clicks.
- **Overlay headers read first:** a header drawn over its content (Home, Search, Library, a title page's top bar) is a traversal group read before the content, screen titles are headings, and a header title that is still invisible (a title page's bar before it fills in) is hidden from TalkBack.
- **Browser chrome:** Theme `::selection` (`#F4F1EA` background / `#09090B` ink), `caret-color` (`#E5A93C`), and thin dark scrollbars so unstyled browser defaults never leak into Desktop or Web views.

---

## 8. Voice, Copy & Terminology

Vera speaks like a **thoughtful, quiet film friend** — warm, plain, concise, never corporate, never chatty, never robotic.

### Writing Rules (`better-writing`)
- **One case:** Sentence case everywhere (*"Quick play"* -> exception: canonical proper feature names in `CONTEXT.md` like *Quick Play*, *Watch Party*, *More Like This* keep title case; all ordinary buttons, labels, sheet titles, and settings use sentence case: *"Clear filters"*, *"Mark as watched"*, *"Remove from My List"*).
- **No fluff or fake cheer:** Never write *"Oops!"*, *"Something went wrong"*, *"Successfully saved"*, *"Please"*, or exclamation marks in errors and confirmations.
- **Errors say what broke and how to recover:** *"Library didn't load."* + `Retry`. *"Couldn't connect to sync. Check your network and try again."*
- **"Couldn't reach" states:** when a screen has nothing because its sources failed (phone Home: every addon failed, or `15s` with nothing loaded), show a still Lumi in muted grey, a headline that names what broke (*"Couldn't reach your addons"*), one line on what still works, and a primary plus a secondary button (`Try again`, `Downloads`). No shimmer once the failure is known; anything already loaded (Continue Watching) stays above it. Typed Search uses the same screen when every source failed, and retries by itself when the phone is back online (the screen fades out in `150ms`, *Searching…*, the answer fades in over `200ms`). When only one source failed, the answer shows with one muted line naming it (*"IMDb suggestions didn't load."*) and its own `Try again`. A title page whose details failed keeps its hero with the details (art, title or logo, facts, ratings) at `50%` opacity (`VeraTokens.DetailsFaded`, the one exception to the dim-text rule: the failure block below is the readable copy), drops Play and the actions, and offers `Try again` plus `Downloads`, or `Play downloaded` when the title is saved on the phone.
- **No results name the query:** *Nothing called “x” with these filters.* + `Clear filters` and the best matches without them; without filters *Nothing called “x”.*, one line of what to try, and *Close to “x”* (hidden when nothing is close).
- **Empty states point forward:** Name what belongs here + one clear action. Example: *"Make it yours."* + `Find titles`, or *"Saved, but hidden."* + `Clear filters`.
- **Undo beats confirmation:** For reversible actions (*Mark as watched*, *Remove from My List*, *Hide title*), act immediately and show a snackbar with `Undo`. Reserve confirmation dialogs for irreversible or shared actions; name the action and object on the button (`Delete Viewer`, `Cancel` — never `OK`, `Yes`, `No`, or *"Are you sure?"*).
- **Toggles describe the ON state:** *"Show poster labels"*, never *"Hide poster labels"* or *"Don't show…"*.
- **Placeholders show examples, never instructions:** `Search films, series, or moods…` or `Dune, sci-fi, 90s thriller`.

### User-Facing vs. Internal Language (Aligned with [`CONTEXT.md`](CONTEXT.md))
| Use in UI & Docs | Avoid in UI | Internal-Only (Never expose to Viewers) |
|---|---|---|
| **Viewer** | User, Profile | `Account Session`, switch epoch |
| **Title** (or Film / Series) | Media item, Meta | `Catalog Layer 1 / 2 / 3` |
| **Collection** (UI shelf) | Series group | `Franchise`, `Anchor`, `Source Pin` |
| **Mood** | Vibe, Filter pack | `Mood Lens`, `Taste Profile`, `Signal` |
| **Billboard** | Hero banner | `Route Health` (say *"Playback route"* or *"Stream"*) |
| **Quick Play** | Auto-play | `Problem Log` (in UI: *"Diagnostics"* / *"Report a problem"*) |
| **Watch Party** (`Host` / `Guest`) | Sync room | `Key Vault` (in UI: *"Recovery key"*) |
| **Share Bundle** (`Share Link`) | Config export | — |
| **Not started** | Not watched | — |

---

## 9. Platform Adaptation Deltas

Every client inherits the Shared Brand Core above and adapts only for real input, viewing distance, and OS ergonomics:

| Dimension | Android Phone (`tv/.../mobile`) | iOS (`ios/Dxbi`) | Android TV (`tv/.../tvui`, 10-foot; sizes in px at 1920×1080) | Windows Desktop (`vera/desktop`) | Public / Web (`/share`, README, Store) |
|---|---|---|---|---|---|
| **Canvas Ground** | `#09090B` (`#000000` in player) | `#09090B` (`#000000` in player) | `#09090B` | `#09090B` (migrate off `#08090C`) | `#09090B` darkroom primary |
| **Typography** | `Bricolage Grotesque` (headers) + `Inter` or Roboto fallback | `Bricolage Grotesque` + `Inter`, growing with the phone's text size (`VeraType`) | `Bricolage Grotesque` (screen titles `68px`) + `Inter` (`24px` body, `20px` smallest) | `Bricolage Grotesque` + `Inter` (`clamp(14px, 1.05vw, 16px)`) | Bundled `Bricolage Grotesque` + `Inter` |
| **Primary Navigation** | Floating optical glass: a pill (`Home · Search · Library`) plus a circle with the Viewer's picture (Profile), `12dp` apart (`barOpacity` default `0.86`). The selected tab is white text on the lens; the selected circle is a `46dp` lens with a `2dp` Ivory ring around a `36dp` picture. Amber stays off the bar. Holding the circle opens the `70dp` quick-switch capsule (`29dp` corner radius matching the pill, `5dp` concentric glass lens drawn behind `40dp` avatars and bold names, subtle hairline above the active circle); Profile's `Switch profile` button opens Who's watching, and TalkBack offers *Switch to <name>* on the circle. | Apple's own tab bar in Vera's colours: `Home · Search · Library` and Profile with the Viewer's picture. Every catalog is behind *Browse* in Search | `120px` top bar: `Vera.`, `Home · Search · Discover · Library`, then Watch party, Settings and the Viewer's picture; clear over Home's billboard, solid everywhere else. A Kids Viewer gets Lumi and *Kids* beside the wordmark, and no Discover, Watch party or Settings. The picture opens a `500px` menu under it. Back steps out: layer, page, Home, then *Press Back again to leave Vera* | Translucent sticky top bar with keyboard shortcuts (`K`, `/`, `Esc`) | Minimal top header with `Vera` wordmark + single CTA |
| **Focus & Pointer** | Touch `44×44dp`, press `0.96`, haptics, no sticky hover | Touch `44×44pt`, press `0.96`, UIKit haptics, interactive back swipe | `#F4F1EA` ring, `4px` wide and `4px` off the control (`5px` and `6px` on faces), drawn by Vera (never Compose's focus); lift `1.06` on buttons, `1.08` on faces, `1.10` on keyboard keys (`1.04` on wide ones), which also fill Ivory. A Home row picked up in Settings keeps light text on `#34343D`. Colour `160ms`, lift `200ms`. Hold OK `480ms`. Always exactly one ring | Pointer hover + `2px` `#F4F1EA` `:focus-visible` ring + `active: scale(0.965)` | Full keyboard nav + `:focus-visible` + `@media (hover: hover)` |
| **Poster Grid** | 3 cols portrait (`20dp` margin, `8dp` gap, `10dp` radius); 5–7 cols tablet/landscape | Same responsive breakpoints (`3 / 5 / 6 / 7`) | Horizontal rails + 5–6 col Browse grids (`10px` radius, safe overscan `48px`) | Fluid responsive grid (`clamp` gutter, `10px` radius) | Showcase frames with `16px` radius & soft darkroom shadow |
| **Lumi & Rive** | Rive runtime for Welcome, Empty, Watch Party, Kids; static vector fallback | Rive iOS runtime + SwiftUI vector fallback | The phone's own drawn Lumi: one moving Lumi per screen at most, still on weak sticks (`isLowRamDevice` or under 2.5 GB) | Rive WebAssembly or crisp animated SVG + static fallback | Hero Lumi emblem on README, store banners, `/share` invite cards |

### Migration Checklist (Legacy → Rebrand)
When migrating an existing surface in future PRs, check off:
1. Replace `#E50914` / `#EF202B` / `#F61C2B` defaults with `#F4F1EA` primary interactive fills + `#E5A93C` Cinema Amber signature.
2. Unify `#08090C` (Phone/Desktop), `#0B0B0D` (TV2), and `#000000` UI grounds (iOS) onto `#09090B` / `#121215` / `#1B1B20`.
3. Replace `Anton` wordmark (and iOS red neon glow shadow) with flat `Bricolage Grotesque` `Vera` wordmark (`#F4F1EA` + `#E5A93C` dot).
4. Replace legacy 3D red ticket icon assets with the **Cinema Amber Ticket** (plus monochrome ticket silhouette; Wick–Porcelain **Lumi** stays available in the Android icon picker).
5. Upgrade `onAccent` ink selection from `L > 0.4` to `wcagOnAccent` (`L > 0.179`, ≥ `4.58:1`) and update the 8 Viewer swatches to Section 3's cinema-graded palette.
6. Ensure `TextTertiary` floor never drops below `#858592` (`4.71:1` on `Raised`).
