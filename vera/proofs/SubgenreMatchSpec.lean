/-
  SubgenreMatchSpec: when a tag string names a subgenre alias (`veraGenres.matchSubgenres`,
  vera/reco/genres.js). Strings are modelled as `List Char`; the word-character test is any
  predicate `w` (the JS uses `/[\p{L}\p{N}]/u`), so the theorems hold for every choice of it.

  Rule: a tag hits an alias when they are equal, or when the alias has 5+ characters, the tag does
  not start with "based on " and the alias occurs in the tag with a non-word character (or the
  string's edge) on both sides.

  Title rule (REV 173, `subMatches`): one strong hit (keyword ID, AniList tag or defining genre, a
  tag equal to the key or label by `tagKey`, or an alias `termHit`) tags a title by itself; otherwise
  it needs two different weak concepts hit by two different tags, compared by `tagKey` (`weakPair`).
-/

namespace SubgenreMatch

/-- The alias `a` sits at position `i` of tag `t`, with word boundaries on both sides. -/
def boundedAt (w : Char → Bool) (t a : List Char) (i : Nat) : Bool :=
  (t.drop i).take a.length == a
  && a.length ≤ t.length - i
  && (i == 0 || !(w (t.getD (i - 1) ' ')))
  && (i + a.length == t.length || !(w (t.getD (i + a.length) ' ')))

/-- Some position holds a whole-word occurrence of `a`. -/
def wholeWordIn (w : Char → Bool) (t a : List Char) : Bool :=
  (List.range (t.length + 1)).any (boundedAt w t a)

def basedOn : List Char := "based on ".toList

def aliasHit (w : Char → Bool) (t a : List Char) : Bool :=
  t == a || (5 ≤ a.length && !(basedOn.isPrefixOf t) && wholeWordIn w t a)

/-- An alias always matches a tag equal to it. -/
theorem exact_hits (w : Char → Bool) (t : List Char) : aliasHit w t t = true := by
  simp [aliasHit]

/-- A non-exact hit needs an alias of at least 5 characters. -/
theorem short_alias_only_exact (w : Char → Bool) (t a : List Char)
    (h : aliasHit w t a = true) (hs : a.length < 5) : t = a := by
  simp [aliasHit] at h
  rcases h with h | ⟨h5, _⟩
  · exact h
  · omega

/-- A "based on ..." tag matches only an alias equal to it. -/
theorem based_on_only_exact (w : Char → Bool) (t a : List Char)
    (hb : basedOn.isPrefixOf t = true) (h : aliasHit w t a = true) : t = a := by
  simp [aliasHit, hb] at h
  exact h

/-- Every non-exact hit is a real occurrence of the alias with a word boundary on each side. -/
theorem hit_is_whole_word (w : Char → Bool) (t a : List Char)
    (h : aliasHit w t a = true) (hne : t ≠ a) :
    ∃ i, i ≤ t.length ∧ (t.drop i).take a.length = a
      ∧ (i = 0 ∨ w (t.getD (i - 1) ' ') = false)
      ∧ (i + a.length = t.length ∨ w (t.getD (i + a.length) ' ') = false) := by
  simp [aliasHit, hne, wholeWordIn, boundedAt] at h ⊢
  obtain ⟨_, x, hx, ⟨⟨htake, _⟩, hl⟩, hr⟩ := h
  exact ⟨x, by omega, htake, hl, hr⟩

/-! Cases the catalog showed (2026-12-11), with ASCII letters and digits as word characters. -/

def asciiWord (c : Char) : Bool := c.isAlphanum

example : aliasHit asciiWord "illegal drugs".toList "legal".toList = false := by decide
example : aliasHit asciiWord "legal thriller".toList "legal".toList = true := by decide
example : aliasHit asciiWord "extraterrestrial".toList "trial".toList = false := by decide
example : aliasHit asciiWord "murder trial".toList "trial".toList = true := by decide
example : aliasHit asciiWord "semi autobiographical".toList "biographical".toList = false := by decide
example : aliasHit asciiWord "based on play or musical".toList "musical".toList = false := by decide
example : aliasHit asciiWord "musical".toList "musical".toList = true := by decide
example : aliasHit asciiWord "post-apocalyptic future".toList "apocalyptic".toList = true := by decide
example : aliasHit asciiWord "atheist".toList "heist".toList = false := by decide


/-! ## Strong and weak evidence (REV 173, `matchTitleSubgenres` in tools/catalog-shared/taxonomy.mjs)

  A subgenre has strong evidence (its defining TMDB keyword IDs, terms, AniList tags and genres) and weak
  evidence: concepts, each a list of variant terms ("lawyer", "attorney"). One strong hit is enough. Without
  one, two different weak concepts must be hit by two different tags: a single broad cue (friendship, lawyer, high school, robot,
  space) never tags a title by itself, however many variants of it the title carries. A subgenre's
  `discoverKeywords` and retrieval `anilistGenres` widen Mood's TMDB/AniList queries only: they are not in
  `SubSpec`, so they never tag a title. A title's TMDB keyword named by one of the subgenre's
  `discoverKeywords` ("nature" for Nature) is only weak evidence for it (`weakTags`): never a strong hit. -/

structure SubSpec where
  strongIds : List Nat
  /-- Aliases: strong when a tag hits one as whole words (`termHit`). -/
  strong : List (List Char)
  alTags : List String
  alGenres : List String
  weak : List (List (List Char))
  /-- The key and label: strong only when a tag equals one (by `tagKey`), never inside a longer tag
    ("human nature" is not Nature). -/
  exact : List (List Char) := []

structure Evidence where
  kwIds : List Nat
  tags : List (List Char)
  alTags : List String
  alGenres : List String
  /-- Names of this subgenre's retrieval-only keywords on the title: weak evidence only. -/
  weakTags : List (List Char) := []

def termHit (w : Char → Bool) (tags : List (List Char)) (a : List Char) : Bool :=
  tags.any (fun t => aliasHit w t a)

/-- A tag's identity when comparing evidence: its word characters only ("song and dance!" and
  "song and dance", "neo-noir" and "neo noir" are one tag). JS `veraGenres.tagKey`. -/
def tagKey (w : Char → Bool) (t : List Char) : List Char := t.filter w

/-- Some tag equals the term `k`, by `tagKey`. -/
def exactHit (w : Char → Bool) (tags : List (List Char)) (k : List Char) : Bool :=
  tags.any (fun t => tagKey w t == tagKey w k)

def strongHit (w : Char → Bool) (s : SubSpec) (e : Evidence) : Bool :=
  s.strongIds.any (fun k => e.kwIds.contains k)
  || s.strong.any (termHit w e.tags)
  || s.alTags.any (fun t => e.alTags.contains t)
  || s.alGenres.any (fun g => e.alGenres.contains g)
  || s.exact.any (exactHit w e.tags)

/-- A tag string hits a concept when it hits one of the concept's terms. -/
def tagHits (w : Char → Bool) (t : List Char) (c : List (List Char)) : Bool :=
  c.any (aliasHit w t)

/-- Two different weak concepts, each hit by a different tag (by `tagKey`). One tag that names two concepts
  ("space war" hits both "space" and "space war"), or two spellings of one tag, is still one cue. -/
def weakPair (w : Char → Bool) (s : SubSpec) (e : Evidence) : Bool :=
  (List.range s.weak.length).any fun i => (List.range s.weak.length).any fun j =>
    decide (i ≠ j) && (e.tags ++ e.weakTags).any fun t1 => (e.tags ++ e.weakTags).any fun t2 =>
      decide (tagKey w t1 ≠ tagKey w t2) && tagHits w t1 (s.weak.getD i []) && tagHits w t2 (s.weak.getD j [])

def subMatches (w : Char → Bool) (s : SubSpec) (e : Evidence) : Bool :=
  strongHit w s e || weakPair w s e

theorem weakPair_iff (w : Char → Bool) (s : SubSpec) (e : Evidence) :
    weakPair w s e = true ↔ ∃ i j t1 t2, i < s.weak.length ∧ j < s.weak.length ∧ i ≠ j
      ∧ t1 ∈ e.tags ++ e.weakTags ∧ t2 ∈ e.tags ++ e.weakTags ∧ tagKey w t1 ≠ tagKey w t2
      ∧ tagHits w t1 (s.weak.getD i []) = true ∧ tagHits w t2 (s.weak.getD j []) = true := by
  simp only [weakPair, List.any_eq_true, List.mem_range, Bool.and_eq_true, decide_eq_true_eq]
  constructor
  · rintro ⟨i, hi, j, hj, hij, t1, h1, t2, h2, ⟨hne, ha⟩, hb⟩
    exact ⟨i, j, t1, t2, hi, hj, hij, h1, h2, hne, ha, hb⟩
  · rintro ⟨i, j, t1, t2, hi, hj, hij, h1, h2, hne, ha, hb⟩
    exact ⟨i, hi, j, hj, hij, t1, h1, t2, h2, ⟨hne, ha⟩, hb⟩

/-- One strong hit tags the title. -/
theorem strong_suffices (w : Char → Bool) (s : SubSpec) (e : Evidence)
    (h : strongHit w s e = true) : subMatches w s e = true := by
  simp [subMatches, h]

/-- Two different weak concepts, hit by two different tags, tag the title. -/
theorem two_weak_suffice (w : Char → Bool) (s : SubSpec) (e : Evidence) (i j : Nat) (t1 t2 : List Char)
    (hi : i < s.weak.length) (hj : j < s.weak.length) (hij : i ≠ j)
    (h1 : t1 ∈ e.tags ++ e.weakTags) (h2 : t2 ∈ e.tags ++ e.weakTags) (hne : tagKey w t1 ≠ tagKey w t2)
    (ha : tagHits w t1 (s.weak.getD i []) = true) (hb : tagHits w t2 (s.weak.getD j []) = true) :
    subMatches w s e = true := by
  have : weakPair w s e = true := (weakPair_iff w s e).mpr ⟨i, j, t1, t2, hi, hj, hij, h1, h2, hne, ha, hb⟩
  simp [subMatches, this]

/-- Without a strong hit, one weak concept is never enough, however many of its terms hit. -/
theorem one_weak_insufficient (w : Char → Bool) (s : SubSpec) (e : Evidence) (k : Nat)
    (h : strongHit w s e = false)
    (hk : ∀ i t, t ∈ e.tags ++ e.weakTags → tagHits w t (s.weak.getD i []) = true → i = k) :
    subMatches w s e = false := by
  cases hp : weakPair w s e
  · simp [subMatches, h, hp]
  · obtain ⟨i, j, t1, t2, _, _, hij, h1, h2, _, ha, hb⟩ := (weakPair_iff w s e).mp hp
    exact absurd ((hk i t1 h1 ha).trans (hk j t2 h2 hb).symm) hij

/-- Without a strong hit, one tag is never enough, even one that names two concepts or comes in several
  spellings. -/
theorem one_tag_insufficient (w : Char → Bool) (s : SubSpec) (e : Evidence) (t : List Char)
    (h : strongHit w s e = false) (ht : ∀ x, x ∈ e.tags ++ e.weakTags → tagKey w x = tagKey w t) :
    subMatches w s e = false := by
  cases hp : weakPair w s e
  · simp [subMatches, h, hp]
  · obtain ⟨_, _, t1, t2, _, _, _, h1, h2, hne, _, _⟩ := (weakPair_iff w s e).mp hp
    exact absurd ((ht t1 h1).trans (ht t2 h2).symm) hne

/-- A spec with fewer than two weak concepts matches only on strong evidence. -/
theorem few_concepts_strong_only (w : Char → Bool) (s : SubSpec) (e : Evidence)
    (hl : s.weak.length ≤ 1) (h : subMatches w s e = true) : strongHit w s e = true := by
  simp only [subMatches, Bool.or_eq_true] at h
  rcases h with h2 | h2
  · exact h2
  · obtain ⟨i, j, _, _, hi, hj, hij, _⟩ := (weakPair_iff w s e).mp h2
    omega

/-- No evidence, no subgenre. -/
theorem empty_evidence (w : Char → Bool) (s : SubSpec) :
    subMatches w s ⟨[], [], [], [], []⟩ = false := by
  have hs : strongHit w s ⟨[], [], [], [], []⟩ = false := by
    simp [strongHit, termHit, exactHit]
  exact one_tag_insufficient w s _ [] hs (fun x hx => by simp at hx)

/-! ### Monotonicity: more evidence never removes a subgenre -/

theorem any_mono {α : Type} (l : List α) (p q : α → Bool) (h : ∀ a, p a = true → q a = true)
    (hp : l.any p = true) : l.any q = true := by
  rw [List.any_eq_true] at hp ⊢
  obtain ⟨a, ha, hpa⟩ := hp
  exact ⟨a, ha, h a hpa⟩

/-- Evidence `e'` holds everything `e` does. -/
def Evidence.Sub (e e' : Evidence) : Prop :=
  (∀ k, k ∈ e.kwIds → k ∈ e'.kwIds) ∧ (∀ t, t ∈ e.tags → t ∈ e'.tags)
  ∧ (∀ t, t ∈ e.alTags → t ∈ e'.alTags) ∧ (∀ g, g ∈ e.alGenres → g ∈ e'.alGenres)
  ∧ (∀ t, t ∈ e.weakTags → t ∈ e'.tags ++ e'.weakTags)

theorem termHit_mono (w : Char → Bool) (ts ts' : List (List Char)) (h : ∀ t, t ∈ ts → t ∈ ts')
    (a : List Char) (hh : termHit w ts a = true) : termHit w ts' a = true := by
  unfold termHit at hh ⊢
  rw [List.any_eq_true] at hh ⊢
  obtain ⟨t, ht, hx⟩ := hh
  exact ⟨t, h t ht, hx⟩

theorem exactHit_mono (w : Char → Bool) (ts ts' : List (List Char)) (h : ∀ t, t ∈ ts → t ∈ ts')
    (k : List Char) (hh : exactHit w ts k = true) : exactHit w ts' k = true := by
  unfold exactHit at hh ⊢
  rw [List.any_eq_true] at hh ⊢
  obtain ⟨t, ht, hx⟩ := hh
  exact ⟨t, h t ht, hx⟩

theorem strongHit_mono (w : Char → Bool) (s : SubSpec) (e e' : Evidence) (hs : e.Sub e')
    (h : strongHit w s e = true) : strongHit w s e' = true := by
  obtain ⟨hk, ht, ha, hg, _⟩ := hs
  simp only [strongHit, Bool.or_eq_true] at h ⊢
  rcases h with (((h | h) | h) | h) | h
  · left; left; left; left
    exact any_mono _ _ _ (fun k hk' => by simp at hk' ⊢; exact hk k hk') h
  · left; left; left; right
    exact any_mono _ _ _ (termHit_mono w _ _ ht) h
  · left; left; right
    exact any_mono _ _ _ (fun k hk' => by simp at hk' ⊢; exact ha k hk') h
  · left; right
    exact any_mono _ _ _ (fun k hk' => by simp at hk' ⊢; exact hg k hk') h
  · right
    exact any_mono _ _ _ (exactHit_mono w _ _ ht) h

theorem weakPair_mono (w : Char → Bool) (s : SubSpec) (e e' : Evidence) (hs : e.Sub e')
    (h : weakPair w s e = true) : weakPair w s e' = true := by
  obtain ⟨i, j, t1, t2, hi, hj, hij, h1, h2, hne, ha, hb⟩ := (weakPair_iff w s e).mp h
  have hm : ∀ t, t ∈ e.tags ++ e.weakTags → t ∈ e'.tags ++ e'.weakTags := fun t ht => by
    rcases List.mem_append.mp ht with ht | ht
    · exact List.mem_append_left _ (hs.2.1 t ht)
    · exact hs.2.2.2.2 t ht
  exact (weakPair_iff w s e').mpr ⟨i, j, t1, t2, hi, hj, hij, hm t1 h1, hm t2 h2, hne, ha, hb⟩

/-- A retrieval-only keyword name is never strong evidence. -/
theorem weakTags_not_strong (w : Char → Bool) (s : SubSpec) (e : Evidence) (x : List (List Char)) :
    strongHit w s { e with weakTags := x } = strongHit w s e := rfl

/-- A retrieval-only keyword on its own never tags a title. -/
theorem retrieval_keyword_alone (w : Char → Bool) (s : SubSpec) (t : List Char) :
    subMatches w s ⟨[], [], [], [], [t]⟩ = false := by
  have hs : strongHit w s ⟨[], [], [], [], [t]⟩ = false := by
    simp [strongHit, termHit, exactHit]
  exact one_tag_insufficient w s _ t hs (fun x hx => by simp at hx; rw [hx])

theorem subMatches_mono (w : Char → Bool) (s : SubSpec) (e e' : Evidence) (hs : e.Sub e')
    (h : subMatches w s e = true) : subMatches w s e' = true := by
  simp only [subMatches, Bool.or_eq_true] at h ⊢
  rcases h with h2 | h2
  · exact Or.inl (strongHit_mono w s e e' hs h2)
  · exact Or.inr (weakPair_mono w s e e' hs h2)

/-- Repeating a tag (the same keyword name from TMDB and an AniList tag) changes nothing. -/
theorem subMatches_dup_tag (w : Char → Bool) (s : SubSpec) (e : Evidence) (t : List Char)
    (ht : t ∈ e.tags) : subMatches w s { e with tags := t :: e.tags } = subMatches w s e := by
  have h1 : e.Sub { e with tags := t :: e.tags } :=
    ⟨fun _ h => h, fun _ h => List.mem_cons_of_mem _ h, fun _ h => h, fun _ h => h,
      fun _ h => List.mem_append_right _ h⟩
  have h2 : Evidence.Sub { e with tags := t :: e.tags } e :=
    ⟨fun _ h => h, fun x h => by
      rcases List.mem_cons.mp h with rfl | h
      · exact ht
      · exact h, fun _ h => h, fun _ h => h, fun _ h => List.mem_append_right _ h⟩
  cases hm : subMatches w s e
  · cases hm' : subMatches w s { e with tags := t :: e.tags }
    · rfl
    · have := subMatches_mono w s _ _ h2 hm'; rw [hm] at this; exact this.symm
  · exact subMatches_mono w s _ _ h1 hm

/-! Cases the catalog showed (2026-12-11 snapshot), ASCII word characters. `exact` holds the subgenre's
  key and label, `strong` its aliases, as in `veraGenres.matchSpec`. -/

private def lc (s : String) : List Char := s.toList

/-- Courtroom: a legal-drama keyword or term is strong; lawyer, trial and judge are weak. The lawyer
  keyword (10909) is only a discover keyword. -/
def courtroom : SubSpec :=
  { strongIds := [33519, 214780, 222517],
    exact := [lc "courtroom", lc "courtroom"],
    strong := [lc "courtroom", lc "legal drama", lc "legal thriller", lc "courtroom drama"],
    alTags := [], alGenres := [],
    weak := [[lc "lawyer", lc "attorney", lc "law firm", lc "prosecutor"], [lc "trial", lc "jury", lc "court case"],
      [lc "judge"]] }

-- Breaking Bad: the lawyer keyword and "criminal lawyer" are one weak concept.
example : subMatches asciiWord courtroom
    ⟨[10909], [lc "criminal lawyer", lc "drug dealer", lc "high school teacher"], [], [], []⟩ = false := by decide
-- A trial film: lawyer + jury.
example : subMatches asciiWord courtroom ⟨[], [lc "defense attorney", lc "jury"], [], [], []⟩ = true := by decide
example : subMatches asciiWord courtroom ⟨[222517], [], [], [], []⟩ = true := by decide

/-- Slow burn: no AniList tag at all; atmospheric alone is not enough. -/
def slowBurn : SubSpec :=
  { strongIds := [277551], exact := [lc "slow-burn", lc "slow burn"], strong := [lc "slow burn", lc "slow-burn", lc "meditative"], alTags := [], alGenres := [],
    weak := [[lc "atmospheric"], [lc "character study"], [lc "melancholy", lc "melancholic", lc "contemplative"],
      [lc "minimalism", lc "minimalist"], [lc "existentialism", lc "existential"]] }

-- Bleach: AniList Philosophy is no evidence.
example : subMatches asciiWord slowBurn
    ⟨[], [lc "shounen", lc "swordplay", lc "philosophy"], ["Philosophy"], ["Action"], []⟩ = false := by decide
example : subMatches asciiWord slowBurn ⟨[], [lc "atmospheric", lc "character study"], [], [], []⟩ = true := by decide
example : subMatches asciiWord slowBurn ⟨[155800], [lc "atmospheric"], [], [], []⟩ = false := by decide

/-- Folk horror: a horror concept and a folk concept; pagan rituals in a historical drama are one concept. -/
def folkHorror : SubSpec :=
  { strongIds := [209568], exact := [lc "folk-horror", lc "folk horror"], strong := [lc "folk horror", lc "folk-horror", lc "rural horror"], alTags := [], alGenres := [],
    weak := [[lc "horror", lc "supernatural horror"], [lc "pagan", lc "paganism", lc "folklore", lc "folk tale"]] }

example : subMatches asciiWord folkHorror ⟨[], [lc "pagan", lc "viking", lc "folklore"], [], [], []⟩ = false := by decide
example : subMatches asciiWord folkHorror ⟨[], [lc "pagan", lc "supernatural horror"], [], [], []⟩ = true := by decide
example : subMatches asciiWord folkHorror ⟨[209568], [], [], [], []⟩ = true := by decide

-- One tag naming two weak concepts is one cue; a second tag makes it two.
def spaceWeak : SubSpec := ⟨[], [], [], [], [[lc "space"], [lc "space war", lc "alien"]], []⟩
example : subMatches asciiWord spaceWeak ⟨[], [lc "space war"], [], [], []⟩ = false := by decide
example : subMatches asciiWord spaceWeak ⟨[], [lc "space war", lc "space war"], [], [], []⟩ = false := by decide
example : subMatches asciiWord spaceWeak ⟨[], [lc "space war", lc "space station"], [], [], []⟩ = true := by decide

-- Nature (as in genres.js): the key and label "nature" are exact terms, wildlife (9902) the defining keyword.
-- The retrieval-only keyword "nature" (18330) is weak evidence: alone it can't tag, with "animals" it can.
def natureSpec : SubSpec :=
  { strongIds := [9902], exact := [lc "nature", lc "nature"],
    strong := [lc "wildlife", lc "nature documentary", lc "planet earth"], alTags := [], alGenres := [],
    weak := [[lc "nature"], [lc "animals", lc "animal"], [lc "ocean", lc "sea life", lc "marine life"],
      [lc "outdoors", lc "outdoor activities"]] }
example : subMatches asciiWord natureSpec ⟨[18330], [], [], [], [lc "nature"]⟩ = false := by decide
example : subMatches asciiWord natureSpec ⟨[18330], [lc "animals"], [], [], [lc "nature"]⟩ = true := by decide
example : subMatches asciiWord natureSpec ⟨[], [lc "nature"], [], [], []⟩ = true := by decide
example : subMatches asciiWord natureSpec ⟨[9902], [], [], [], []⟩ = true := by decide
-- The key never matches inside a longer tag.
example : subMatches asciiWord natureSpec ⟨[], [lc "human nature"], [], [], []⟩ = false := by decide

-- Creature feature: "monster truck" names the weak monster concept only.
def monsterSpec : SubSpec :=
  { strongIds := [1299, 161791, 11100], exact := [lc "monster", lc "creature feature"],
    strong := [lc "kaiju", lc "creature feature", lc "giant monster", lc "monster movie"], alTags := ["Kaiju"], alGenres := [],
    weak := [[lc "monster", lc "monsters", lc "creature", lc "creatures"], [lc "alien", lc "aliens"],
      [lc "giant animal", lc "dinosaur", lc "dinosaurs"]] }
example : subMatches asciiWord monsterSpec ⟨[], [lc "monster truck"], [], [], []⟩ = false := by decide
example : subMatches asciiWord monsterSpec ⟨[], [lc "monster"], [], [], []⟩ = true := by decide

-- Musical: one keyword in two spellings is one cue.
def musicalSpec : SubSpec :=
  { strongIds := [4344], exact := [lc "musical", lc "musical"],
    strong := [lc "musical", lc "musical comedy", lc "musical drama", lc "jukebox musical", lc "rock opera"],
    alTags := [], alGenres := [],
    weak := [[lc "singing", lc "song and dance"], [lc "dance", lc "dancing"], [lc "broadway", lc "stage musical"]] }
example : subMatches asciiWord musicalSpec ⟨[], [lc "song and dance!", lc "song and dance"], [], [], []⟩ = false := by decide
example : subMatches asciiWord musicalSpec ⟨[], [lc "song and dance", lc "broadway"], [], [], []⟩ = true := by decide

end SubgenreMatch
