/-!
# Subtitle lines that would be drawn over each other (phone and TV player)

`VeraSubtitleStack.kt` follows these rules. The player draws each line on its own and never moves one out of
the way, so when two people talk at once both lines land on the same spot. Lines that share a spot are joined into
one block, one under the other, before they are drawn:

* no two blocks share a spot;
* nothing said is lost, and nothing is added;
* the same words on the same spot (a glow or a shadow, drawn as copies of the line) show once;
* a line that shares its spot with nothing stays as it was;
* the oldest line stays where it is when another comes: lowest at the bottom of the picture, highest elsewhere.

Lines come oldest first, as the player lists them.
-/

namespace SubtitleStack

variable {S T : Type} [DecidableEq S] [DecidableEq T]

/-- A block: its spot and its lines, oldest first -/
abbrev Block (S T : Type) := S × List T

/-- Put one line in: under its spot's other lines, or in a block of its own -/
def add (s : S) (t : T) : List (Block S T) → List (Block S T)
  | [] => [(s, [t])]
  | (s', ts) :: rest =>
    if s' = s then (s', if t ∈ ts then ts else ts ++ [t]) :: rest else (s', ts) :: add s t rest

def stackOnto (blocks : List (Block S T)) (cues : List (S × T)) : List (Block S T) :=
  cues.foldl (fun b c => add c.1 c.2 b) blocks

def stack (cues : List (S × T)) : List (Block S T) := stackOnto [] cues

/-- A block's lines from top to bottom -/
def drawn (atBottom : Bool) (ts : List T) : List T := if atBottom then ts.reverse else ts

/-! ## No two blocks share a spot -/

theorem spots_add (s : S) (t : T) (b : List (Block S T)) (x : S) :
    x ∈ (add s t b).map (·.1) ↔ x = s ∨ x ∈ b.map (·.1) := by
  induction b with
  | nil => simp [add]
  | cons h rest ih =>
    obtain ⟨s', ts⟩ := h
    by_cases e : s' = s
    · subst e; simp [add]
    · simp only [add, ite_eq_right e, List.map_cons, List.mem_cons, ih]
      constructor
      · rintro (h | h | h) <;> simp [h]
      · rintro (h | h | h) <;> simp [h]

theorem nodup_add (s : S) (t : T) (b : List (Block S T)) (h : (b.map (·.1)).Nodup) :
    ((add s t b).map (·.1)).Nodup := by
  induction b with
  | nil => simp [add]
  | cons hd rest ih =>
    obtain ⟨s', ts⟩ := hd
    simp only [List.map_cons, List.nodup_cons] at h
    by_cases e : s' = s
    · subst e; simpa [add] using h
    · simp only [add, ite_eq_right e, List.map_cons, List.nodup_cons]
      refine ⟨fun m => ?_, ih h.2⟩
      rcases (spots_add s t rest s').1 m with r | r
      · exact e r
      · exact h.1 r

theorem nodup_onto (cues : List (S × T)) (b : List (Block S T)) (h : (b.map (·.1)).Nodup) :
    ((stackOnto b cues).map (·.1)).Nodup := by
  induction cues generalizing b with
  | nil => simpa [stackOnto] using h
  | cons c rest ih => exact ih _ (nodup_add c.1 c.2 b h)

theorem no_two_share_a_spot (cues : List (S × T)) : ((stack cues).map (·.1)).Nodup :=
  nodup_onto cues [] (by simp)

/-! ## Nothing lost, nothing added -/

/-- These words show on this spot -/
def shows (b : List (Block S T)) (s : S) (t : T) : Prop := ∃ ts, (s, ts) ∈ b ∧ t ∈ ts

theorem shows_add (s : S) (t : T) (b : List (Block S T)) (s₀ : S) (t₀ : T) :
    shows (add s t b) s₀ t₀ ↔ (s₀ = s ∧ t₀ = t) ∨ shows b s₀ t₀ := by
  induction b with
  | nil =>
    constructor
    · rintro ⟨ts, m, i⟩
      simp only [add, List.mem_singleton, Prod.mk.injEq] at m
      obtain ⟨a, c⟩ := m
      subst c; exact .inl ⟨a, List.mem_singleton.1 i⟩
    · rintro (⟨a, c⟩ | ⟨ts, m, _⟩)
      · subst a; subst c; exact ⟨[t₀], by simp [add], by simp⟩
      · cases m
  | cons hd rest ih =>
    obtain ⟨s', ts⟩ := hd
    have split (l : List T) (r : List (Block S T)) :
        shows ((s', l) :: r) s₀ t₀ ↔ (s₀ = s' ∧ t₀ ∈ l) ∨ shows r s₀ t₀ := by
      constructor
      · rintro ⟨us, m, i⟩
        rcases List.mem_cons.1 m with m | m
        · injection m with a c; subst a; subst c; exact .inl ⟨rfl, i⟩
        · exact .inr ⟨us, m, i⟩
      · rintro (⟨a, i⟩ | ⟨us, m, i⟩)
        · subst a; exact ⟨l, by simp, i⟩
        · exact ⟨us, by simp [m], i⟩
    by_cases e : s' = s
    · subst e
      simp only [add, ite_true, split]
      by_cases k : t ∈ ts
      · simp only [ite_eq_left k]
        constructor
        · exact .inr
        · rintro (⟨a, c⟩ | h)
          · subst a; subst c; exact .inl ⟨rfl, k⟩
          · exact h
      · simp only [ite_eq_right k, List.mem_append, List.mem_singleton]
        constructor
        · rintro (⟨a, c | c⟩ | h)
          · exact .inr (.inl ⟨a, c⟩)
          · exact .inl ⟨a, c⟩
          · exact .inr (.inr h)
        · rintro (⟨a, c⟩ | ⟨a, c⟩ | h)
          · exact .inl ⟨a, .inr c⟩
          · exact .inl ⟨a, .inl c⟩
          · exact .inr h
    · simp only [add, ite_eq_right e, split, ih]
      constructor
      · rintro (h | h | h)
        · exact .inr (.inl h)
        · exact .inl h
        · exact .inr (.inr h)
      · rintro (h | h | h)
        · exact .inr (.inl h)
        · exact .inl h
        · exact .inr (.inr h)

theorem shows_onto (cues : List (S × T)) (b : List (Block S T)) (s : S) (t : T) :
    shows (stackOnto b cues) s t ↔ (s, t) ∈ cues ∨ shows b s t := by
  induction cues generalizing b with
  | nil => simp [stackOnto]
  | cons c rest ih =>
    have := ih (add c.1 c.2 b)
    simp only [stackOnto, List.foldl_cons] at this ⊢
    rw [this, shows_add, List.mem_cons, Prod.ext_iff]
    constructor
    · rintro (h | h | h)
      · exact .inl (.inr h)
      · exact .inl (.inl h)
      · exact .inr h
    · rintro ((h | h) | h)
      · exact .inr (.inl h)
      · exact .inl h
      · exact .inr (.inr h)

/-- What shows is what the subtitles say at that moment, each on its own spot. -/
theorem nothing_lost_or_added (cues : List (S × T)) (s : S) (t : T) :
    shows (stack cues) s t ↔ (s, t) ∈ cues := by
  rw [stack, shows_onto]
  constructor
  · rintro (h | ⟨_, m, _⟩)
    · exact h
    · cases m
  · exact .inl

/-! ## The same words on the same spot show once -/

theorem once_add (s : S) (t : T) (b : List (Block S T)) (h : ∀ x ∈ b, x.2.Nodup) :
    ∀ x ∈ add s t b, x.2.Nodup := by
  induction b with
  | nil => simp [add]
  | cons hd rest ih =>
    obtain ⟨s', ts⟩ := hd
    have h1 : ts.Nodup := h (s', ts) (by simp)
    have h2 := ih (fun x m => h x (by simp [m]))
    intro x m
    by_cases e : s' = s
    · simp only [add, ite_eq_left e, List.mem_cons] at m
      rcases m with m | m
      · subst m
        by_cases k : t ∈ ts
        · simpa [k] using h1
        · simp only [ite_eq_right k]
          rw [List.nodup_append]
          refine ⟨h1, by simp, fun a ha c hc => ?_⟩
          rw [List.mem_singleton] at hc
          subst hc; exact fun q => k (q ▸ ha)
      · exact h x (by simp [m])
    · simp only [add, ite_eq_right e, List.mem_cons] at m
      rcases m with m | m
      · subst m; exact h1
      · exact h2 x m

theorem once_onto (cues : List (S × T)) (b : List (Block S T)) (h : ∀ x ∈ b, x.2.Nodup) :
    ∀ x ∈ stackOnto b cues, x.2.Nodup := by
  induction cues generalizing b with
  | nil => simpa [stackOnto] using h
  | cons c rest ih => exact ih _ (once_add c.1 c.2 b h)

theorem copies_show_once (cues : List (S × T)) : ∀ x ∈ stack cues, x.2.Nodup :=
  once_onto cues [] (by simp)

/-! ## Lines on spots of their own stay as they were -/

theorem add_new (s : S) (t : T) (b : List (Block S T)) (h : s ∉ b.map (·.1)) : add s t b = b ++ [(s, [t])] := by
  induction b with
  | nil => rfl
  | cons hd rest ih =>
    obtain ⟨s', ts⟩ := hd
    simp only [List.map_cons, List.mem_cons, not_or] at h
    simp [add, Ne.symm h.1, ih h.2]

theorem alone_onto (cues : List (S × T)) (b : List (Block S T))
    (h : (b.map (·.1) ++ cues.map (·.1)).Nodup) :
    stackOnto b cues = b ++ cues.map (fun c => (c.1, [c.2])) := by
  induction cues generalizing b with
  | nil => simp [stackOnto]
  | cons c rest ih =>
    have fresh : c.1 ∉ b.map (·.1) := by
      intro m
      rw [List.nodup_append] at h
      exact h.2.2 c.1 m c.1 (by simp) rfl
    have := ih (b ++ [(c.1, [c.2])]) (by simpa using h)
    simp only [stackOnto, List.foldl_cons] at this ⊢
    rw [add_new _ _ _ fresh, this]
    simp

/-- With no spot shared, every line is a block of its own, in the order it came. -/
theorem alone_unchanged (cues : List (S × T)) (h : (cues.map (·.1)).Nodup) :
    stack cues = cues.map (fun c => (c.1, [c.2])) := by
  simpa [stack] using alone_onto cues [] (by simpa using h)

/-! ## The oldest line doesn't move when another comes -/

omit [DecidableEq T] in
theorem bottom_keeps_oldest_lowest (t : T) (ts : List T) : (drawn true (t :: ts)).getLast? = some t := by
  simp [drawn]

omit [DecidableEq T] in
theorem elsewhere_keeps_oldest_highest (t : T) (ts : List T) : (drawn false (t :: ts)).head? = some t := by
  simp [drawn]

omit [DecidableEq T] in
/-- What was drawn keeps its rows at the bottom, whatever comes on top. -/
theorem bottom_only_grows_up (ts new : List T) : drawn true (ts ++ new) = drawn true new ++ drawn true ts := by
  simp [drawn]

/-! ## The moments it was made for (Jujutsu Kaisen, season 3, episode 2) -/

example : stack [("bottom", "Because of me, so many people died!"), ("bottom", "Because of us.")] =
    [("bottom", ["Because of me, so many people died!", "Because of us."])] := by decide

example : stack [("a", "One More Time"), ("b", "Episode 49"), ("a", "One More Time")] =
    [("a", ["One More Time"]), ("b", ["Episode 49"])] := by decide

end SubtitleStack
