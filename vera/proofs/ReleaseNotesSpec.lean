/- Per-device, category-grouped release notes extraction and merging.
   Matches `releaseNotesFor` (`ReleaseNotes.kt`), `Updates.releaseNotes` (`Updates.swift`),
   `Updater.extractWindowsReleaseNotes` (`Updater.ts`), and `extractDeviceNotes` (`vera/release-notes.mjs`).

   A release body is read only inside `## What's new` (stopping at the next `#` or `##` heading,
   such as `## Which file do I download?` or `## About this beta`). Under each device `###`
   heading, optional `####` category headings (`New`, `Improved`, `Fixed`) route bullets (and
   their wrapped continuation lines) into category buckets; unknown `####` headings discard
   bullets until the next known heading. Merging keeps `All devices` before the target device
   in every bucket, emits categories in canonical order (`general` -> `New` -> `Improved` ->
   `Fixed`), omits empty categories, and returns `none` when no bullets exist for the device. -/
namespace ReleaseNotes

inductive Device where
  | phone | tv | windows | ios
  deriving DecidableEq, Repr

inductive Section where
  | all
  | device (d : Device)
  | other
  deriving DecidableEq, Repr

/-- Only the three recognized `####` category headings can appear as headings in output. -/
inductive HeadingCategory where
  | new | improved | fixed
  deriving DecidableEq, Repr

inductive Category where
  | general
  | grouped (h : HeadingCategory)
  deriving DecidableEq, Repr

inductive Line where
  | whatsNewHeading
  | topHeading
  | deviceHeading (s : Section)
  | categoryHeading (h : HeadingCategory)
  | unknownSubHeading
  | bullet (text : String)
  | continuation (text : String)
  | blank
  deriving DecidableEq, Repr

inductive OutputLine where
  | heading (h : HeadingCategory)
  | bullet (text : String)
  deriving DecidableEq, Repr

structure Buckets where
  general : List String := []
  new : List String := []
  improved : List String := []
  fixed : List String := []
  deriving DecidableEq, Repr

def appendToLast (xs : List String) (extra : String) : List String :=
  match xs with
  | [] => []
  | [last] => [last ++ " " ++ extra]
  | x :: rest => x :: appendToLast rest extra

def Buckets.push (b : Buckets) (c : Category) (text : String) : Buckets :=
  match c with
  | .general => { b with general := b.general ++ [text] }
  | .grouped .new => { b with new := b.new ++ [text] }
  | .grouped .improved => { b with improved := b.improved ++ [text] }
  | .grouped .fixed => { b with fixed := b.fixed ++ [text] }

def Buckets.continueLast (b : Buckets) (c : Category) (text : String) : Buckets :=
  match c with
  | .general => { b with general := appendToLast b.general text }
  | .grouped .new => { b with new := appendToLast b.new text }
  | .grouped .improved => { b with improved := appendToLast b.improved text }
  | .grouped .fixed => { b with fixed := appendToLast b.fixed text }

def Buckets.merge (a b : Buckets) : Buckets :=
  { general := a.general ++ b.general
    new := a.new ++ b.new
    improved := a.improved ++ b.improved
    fixed := a.fixed ++ b.fixed }

def Buckets.isEmpty (b : Buckets) : Bool :=
  b.general.isEmpty && b.new.isEmpty && b.improved.isEmpty && b.fixed.isEmpty

def Buckets.hasCategories (b : Buckets) : Bool :=
  !b.new.isEmpty || !b.improved.isEmpty || !b.fixed.isEmpty

structure ParseState where
  inWhatsNew : Bool := false
  stopped : Bool := false
  curSection : Option Section := none
  curCategory : Option Category := none
  inBullet : Bool := false
  all : Buckets := {}
  dev : Buckets := {}
  deriving DecidableEq, Repr

def step (target : Device) (st : ParseState) (line : Line) : ParseState :=
  if st.stopped then st
  else if !st.inWhatsNew then
    match line with
    | .whatsNewHeading => { st with inWhatsNew := true }
    | _ => st
  else
    match line with
    | .whatsNewHeading | .topHeading =>
        { st with stopped := true, curSection := none, curCategory := none, inBullet := false }
    | .deviceHeading s =>
        { st with curSection := some s, curCategory := some .general, inBullet := false }
    | .categoryHeading h =>
        match st.curSection with
        | some .all | some (.device _) => { st with curCategory := some (.grouped h), inBullet := false }
        | _ => { st with curCategory := none, inBullet := false }
    | .unknownSubHeading =>
        { st with curCategory := none, inBullet := false }
    | .blank =>
        { st with inBullet := false }
    | .bullet text =>
        match st.curSection, st.curCategory with
        | some .all, some c => { st with all := st.all.push c text, inBullet := true }
        | some (.device d), some c =>
            if d == target then { st with dev := st.dev.push c text, inBullet := true } else st
        | _, _ => st
    | .continuation text =>
        if !st.inBullet then st
        else
          match st.curSection, st.curCategory with
          | some .all, some c => { st with all := st.all.continueLast c text }
          | some (.device d), some c =>
              if d == target then { st with dev := st.dev.continueLast c text } else st
          | _, _ => st

def parse (target : Device) (lines : List Line) : ParseState :=
  lines.foldl (step target) {}

def emitGroup (h : HeadingCategory) (items : List String) : List OutputLine :=
  if items.isEmpty then []
  else .heading h :: items.map OutputLine.bullet

def render (b : Buckets) : Option (List OutputLine) :=
  if b.isEmpty then none
  else if !b.hasCategories then
    some (b.general.map OutputLine.bullet)
  else
    some (
      b.general.map OutputLine.bullet ++
      emitGroup .new b.new ++
      emitGroup .improved b.improved ++
      emitGroup .fixed b.fixed
    )

def extract (target : Device) (lines : List Line) : Option (List OutputLine) :=
  let st := parse target lines
  render (Buckets.merge st.all st.dev)

/-! ## Core invariants -/

/-- Stopping at a top-level heading (`## Which file do I download?`, `## About this beta`) freezes the state. -/
theorem stoppedNeverChanges (target : Device) (st : ParseState) (h : st.stopped = true) (l : Line) :
    step target st l = st := by
  simp [step, h]

theorem stoppedFoldNeverChanges (target : Device) (st : ParseState) (h : st.stopped = true) (ls : List Line) :
    ls.foldl (step target) st = st := by
  induction ls with
  | nil => rfl
  | cons l rest ih =>
      simp only [List.foldl_cons, stoppedNeverChanges target st h l]
      exact ih

/-- A bullet under another device's section leaves `all` and `dev` completely unchanged. -/
theorem otherDeviceBulletIgnored (target other : Device) (h : other ≠ target)
    (st : ParseState) (c : Option Category) (text : String)
    (hs : st.curSection = some (.device other)) (hc : st.curCategory = c) :
    (step target st (.bullet text)).all = st.all ∧ (step target st (.bullet text)).dev = st.dev := by
  unfold step
  split
  · exact ⟨rfl, rfl⟩
  · split
    · exact ⟨rfl, rfl⟩
    · rw [hs, hc]
      cases c with
      | none => exact ⟨rfl, rfl⟩
      | some cat =>
          have hne : (other == target) = false := beq_false_of_ne h
          simp [hne]

/-- A bullet under an unknown `####` heading (`curCategory = none`) is never collected. -/
theorem unknownSubheadingBulletIgnored (target : Device) (st : ParseState) (text : String)
    (hc : st.curCategory = none) :
    (step target st (.bullet text)).all = st.all ∧ (step target st (.bullet text)).dev = st.dev := by
  unfold step
  split
  · exact ⟨rfl, rfl⟩
  · split
    · exact ⟨rfl, rfl⟩
    · cases hsec : st.curSection <;> simp [hc]

/-- A continuation line after a blank line (`inBullet = false`) never modifies buckets. -/
theorem continuationAfterBlankIgnored (target : Device) (st : ParseState) (text : String)
    (hb : st.inBullet = false) :
    step target st (.continuation text) = st := by
  unfold step
  split
  · rfl
  · split
    · rfl
    · simp [hb]

/-- Render returns `none` iff the merged buckets are empty. -/
theorem renderNoneIffEmpty (b : Buckets) :
    render b = none ↔ b.isEmpty = true := by
  unfold render
  cases h : b.isEmpty
  · cases hc : b.hasCategories <;> simp
  · simp

/-- Backward compatibility: when no category buckets are used, rendered output contains no heading lines. -/
theorem legacyFormatEmitsNoHeadings (b : Buckets) (hcat : b.hasCategories = false)
    (out : List OutputLine) (hr : render b = some out) :
    ∀ line ∈ out, ∀ h, line ≠ OutputLine.heading h := by
  unfold render at hr
  cases he : b.isEmpty
  · simp [he, hcat] at hr
    subst hr
    intro line hmem h
    rcases List.mem_map.mp hmem with ⟨t, _, rfl⟩
    simp
  · simp [he] at hr

/-- Empty category buckets never produce a heading line in rendered output. -/
theorem emitGroupEmpty (h : HeadingCategory) : emitGroup h [] = [] := rfl

theorem noEmptyCategoryHeadings (b : Buckets) (out : List OutputLine) (hr : render b = some out) :
    (b.new = [] → OutputLine.heading .new ∉ out) ∧
    (b.improved = [] → OutputLine.heading .improved ∉ out) ∧
    (b.fixed = [] → OutputLine.heading .fixed ∉ out) := by
  unfold render at hr
  cases he : b.isEmpty
  · cases hc : b.hasCategories
    · simp [he, hc] at hr
      subst hr
      refine ⟨fun _ h => ?_, fun _ h => ?_, fun _ h => ?_⟩ <;>
        (rcases List.mem_map.mp h with ⟨_, _, hEq⟩; cases hEq)
    · simp [he, hc] at hr
      subst hr
      refine ⟨?_, ?_, ?_⟩
      · intro hnil hmem; cases h1 : b.improved <;> cases h2 : b.fixed <;> simp [hnil, h1, h2, emitGroup] at hmem
      · intro hnil hmem; cases h1 : b.new <;> cases h2 : b.fixed <;> simp [hnil, h1, h2, emitGroup] at hmem
      · intro hnil hmem; cases h1 : b.new <;> cases h2 : b.improved <;> simp [hnil, h1, h2, emitGroup] at hmem
  · simp [he] at hr

/-- `All devices` items always come before target device items in every merged bucket. -/
theorem allDevicesPrecedesDevice (a d : Buckets) :
    (Buckets.merge a d).general = a.general ++ d.general ∧
    (Buckets.merge a d).new = a.new ++ d.new ∧
    (Buckets.merge a d).improved = a.improved ++ d.improved ∧
    (Buckets.merge a d).fixed = a.fixed ++ d.fixed :=
  ⟨rfl, rfl, rfl, rfl⟩

/-- Concrete check: `All devices` + `phone` merges `New` and `Fixed` in canonical order,
    joins wrapped continuation lines, drops `tv` and unknown `####`, and stops at `##`. -/
theorem mergeExample :
    extract .phone [
      .whatsNewHeading,
      .deviceHeading .all,
      .categoryHeading .fixed,
      .bullet "Shared fix",
      .continuation "across screens",
      .categoryHeading .new,
      .bullet "Shared feature",
      .unknownSubHeading,
      .bullet "Dropped",
      .deviceHeading (.device .tv),
      .categoryHeading .new,
      .bullet "TV only",
      .deviceHeading (.device .phone),
      .categoryHeading .new,
      .bullet "Phone feature",
      .categoryHeading .fixed,
      .bullet "Phone fix",
      .topHeading,
      .deviceHeading .all,
      .bullet "After download section"
    ] = some [
      .heading .new,
      .bullet "Shared feature",
      .bullet "Phone feature",
      .heading .fixed,
      .bullet "Shared fix across screens",
      .bullet "Phone fix"
    ] := by decide

end ReleaseNotes
