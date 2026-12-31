/-
  Formal specification and machine-checked Lean 4 proofs for Vera's stream picker
  (`vera/picker/prefs.js`, `vera/picker/rules.js`, `vera/picker/play.js`, `dxbi.plugin.js`).

  Verified with Lean 4 (zero `sorry`s, zero axioms beyond standard Lean):
  1. `compareStream` is a strict weak order (irreflexive, antisymmetric, transitive,
     equivalence-transitive) — zero sort cycles.
  2. `stages` selects the exact subset of usable streams achieving the maximal
     eligibility prefix:
       (usable, playable, langTier, limitTier, instant, capTier, !multiEp)
     In particular, `langTier` comes BEFORE `limit`, `instant`, and `capTier`, so
     a foreign-only dub can NEVER beat a desired-language stream due to a bitrate
     cap or resolution limit.
  3. Best match (`order[0]`) and Just press Play (`choose` without memory) ALWAYS
     pick streams with the exact same `rankKey`, for every stream list and every
     configuration (including any `Prefer` predicate).
  4. Single-episode dominance: whenever an eligible single-episode stream exists
     in the desired language, neither `bestMatch` nor `justPressPlay` (even with
     `Prefer` rules) can ever pick a multi-episode stream ahead of it.
  5. Desired-language dominance: whenever a usable, playable stream in the desired
     language (or unlabeled) exists, an explicit foreign-only stream NEVER beats it
     — even if the foreign-only stream fits a tighter bitrate cap or quality limit.
  6. Universal baseline codec safety (`h264`): `failsHere` only tracks device-dependent
     traits (never baseline `h264`), so bad H.264 files can never poison all H.264 streams.
  7. Bare numeric episode filename validation (`07-08.avi` for S07E22 is rejected;
     `07-22.avi` is accepted as single-episode; `21-22.avi` is accepted as multi-episode).
  8. "Target resolution" (REV 143, `veraPick.target`, `targetGroup`/`targetDist` in the tiebreaks where resolution
     was): with no target it is exactly the old resolution step (`target_none_is_resolution`); with one, among streams
     equal in every eligibility step (usable, playable, language, quality limit, ready, bitrate cap, one episode) and
     in `lesser`, the target comes first (`target_first`), then the closest above it (`target_above_before_below`,
     `target_closest_above`), then the highest below (`target_highest_below`). It never outranks an eligibility step:
     `prefix_dominates_compare` holds for every target, so a 4K target never picks a stream over the bitrate cap, beyond
     "Highest quality to pick" or in the wrong language.
  8b. Just press Play's early start (`quickStart`, `quick_start_top`, `quick_start_waits_for_remembered`,
     `settled_is_top`): a ready stream starts without waiting for slower addons only when nothing remembered for the
     title could still arrive and it already tops every step before the target's (language, quality limit,
     bitrate cap, one episode, not a lesser copy), is a Prefer match whenever Prefer has words, and is at the best
     resolution the target allows: no stream arriving later can come ahead of it on any of those steps. A stream chosen last time ("same"), or like last time's ("similar"), still starts at once: remembered
     choices and "Prefer" rules come before the target.
  9. `capTier` is exact at its boundary (`capTier_exact_boundary`: an estimated 6.9 Mbit/s is within a 6 Mbit/s cap,
     6.9 = 6 x 1.15); prefs.js compares in integers to match (REV 143).
  10. Remembered choices (REV 144, Section 4): "For each series" reads only that series' own choice, never the last
     one made anywhere (`series_memory_is_own`, `no_memory_without_own_entry`), and forgets one older than 30 days
     (`old_memory_forgotten`). Whatever is remembered (the same file, release, binge group, provider, resolution, last
     time's stream on a fresh start), the pick ties Best match on every eligibility step,
     `lesser` and resolution (`memory_pick_ties_top`, `memory_pick_ties_best_match`: the same resolution), and keeps
     the language and one-episode guarantees (`memory_pick_lang_single_ep`). A language heard last time that isn't
     the viewer's own comes before the resolution: with a usable stream in it listed, the pick is in it and ties Best
     match among those (`heardPool`, `memory_pick_heard`), only when one of those is usable, playable here and within
     the bitrate limit, so the pick stays playable (`memory_pick_heard_playable`).
  11. Kinds of file that fail here (REV 144, Section 5): only the decoders' or the audio output's failures count
     (`other_errors_never_count`); a kind is the failed file's traits but H.264 and skips only streams with all of
     them (`h264_only_never_skipped`), after three failures (`two_failures_never_skip`); a failure also counts for
     what it shares, two traits or more, with a kind still counted (`shared_kind_adds_up`, `three_dv_files_skip_dv`); one is forgiven every 3 days
     (`failures_forgiven`), all after 30 days (`failures_expire`), forgetting only goes one way
     (`skipped_later_skipped_earlier`), a new version starts over (`new_version_starts_over`), and a stream that
     played two minutes is never skipped for what came before (`played_is_not_skipped`).
  12. Sound while casting (REV 229, `Sound`, `playableOn`, `castTier`): with no cast device nothing changes
     (`not_casting_changes_nothing`). With one, DTS and TrueHD count as not playable, so Play never picks them while
     another usable, playable stream is listed (`cast_pick_is_heard`), and Dolby comes after sound every device plays
     only at the same resolution (`cast_sound_after_resolution`, `cast_sound_orders_same_resolution`). The sound
     never lets another film in (`film_pool_right_film`, `cast_film_before_sound`), and a torrent, which only plays
     on the phone, gives way to a stream the TV can reach that is no worse in film, language and decoding (`cast_choose_tv`,
     `cast_choose_right_film`, `cast_choose_keeps_language`, `cast_choose_decodes`).
     The picture is asked of the TV too (`Codec`, `castShows`, `decodesOn`): what this phone decodes, or failed at, says
     nothing there (`cast_ignores_this_phone`), and AV1, VC-1, MPEG-2 and Dolby Vision are never picked while another
     usable, playable stream is listed (`cast_pick_is_shown`).
  13. Dolby Vision (Section 10): on an app that tells its profiles a stream is allowed exactly when the player shows what
     its name most likely is, as Dolby Vision or as the plain picture under it (`dv_allowed_iff_shown`,
     `dv_on_a_device_without`). Older apps get the answer from before (`dv_without_profiles_as_before`), a list for a TV
     has its own (point 12), and a device with a Profile 7 decoder keeps using it unless its display is known to show no
     Dolby Vision (`p7_decoder_kept`).
-/

namespace VeraPicker

/-- Bitrate cap tier: 2 = within cap (or uncapped), 1 = no stated bitrate, 0 = over cap. -/
def capTier (cap rate : Nat) (rateEst : Bool) : Nat :=
  if cap == 0 then 2
  else if rate == 0 then 1
  else if rate * 100 ≤ cap * (if rateEst then 115 else 100) then 2 else 0

/-- Traits tracked by `veraPick.failsHere` (device-dependent codecs/HDR/audio only;
    baseline `h264` is universally decoded and must NEVER be poisoned). -/
inductive Trait where
  | h264 | hevc | av1 | vp9 | vc1 | mpeg2 | tenBit | dv | hdr10p | atmos | truehd | dts | eac3 | opus | uhd
  deriving Repr, DecidableEq

def isTrackableFailTrait : Trait → Bool
  | .h264 => false
  | _     => true

theorem h264_never_poisoned : isTrackableFailTrait .h264 = false := rfl

/-- Bare numeric filename classification (when a file has no SxxEyy / NxNN / Season-Episode tag),
    e.g. `07-08.avi`, `07-22.avi`, `21-22.avi`, `22.avi`, `221.mkv`. -/
inductive BareVerdict where
  | drop
  | single
  | multi
  deriving Repr, DecidableEq

/-- Classify a bare leading number `a` (and optional second number `b`) against
    `(season, episode, absEp)` where `absEp = 0` means unknown absolute episode number. -/
def classifyBareEp (season episode absEp a : Nat) (b : Option Nat) : BareVerdict :=
  match b with
  | none =>
    if a == episode || (absEp > 0 && a == absEp) then .single else .drop
  | some bVal =>
    if a == season && bVal == episode then .single
    else if a < bVal && bVal - a ≤ 25 &&
      ((a ≤ episode && episode ≤ bVal) || (absEp > 0 && a ≤ absEp && absEp ≤ bVal)) then .multi
    else .drop

/-- Concrete verification of `07-08.avi` on Adventure Time S07E22 (abs ep 221) plus valid forms. -/
theorem bare_ep_cases :
    classifyBareEp 7 22 221 7 (some 8) = .drop ∧
    classifyBareEp 7 22 221 7 (some 22) = .single ∧
    classifyBareEp 7 22 221 21 (some 22) = .multi ∧
    classifyBareEp 7 22 221 22 none = .single ∧
    classifyBareEp 7 22 221 221 none = .single ∧
    classifyBareEp 7 22 221 8 none = .drop := by
  decide

/-- A number with an episode's place but no season ("Show - 06", "EP06", "Cap.103", ".103.720p"): this episode's number
    in its season, its number in the whole show, or season and episode run together ("103" for S1E3, where the season
    has no episode 103). -/
def numberFits (season episode absEp seasonMax n : Nat) : Bool :=
  n == episode || (absEp > 0 && n == absEp) || (n > seasonMax && n ≥ 100 && n == season * 100 + episode)

/-- The numbers a season lists run with no gap, from 1 or from where the season before stopped (some catalogs keep
    counting through the seasons). -/
def seasonRuns (before : Nat) (nums : List Nat) : Bool :=
  match nums with
  | [] => false
  | first :: _ => (first == 1 || first == before + 1) && nums == List.range' first nums.length

/-- The wanted episode's number in the whole show, counted over the seasons up to its own ([seasons], the last one cut
    at the wanted episode); 0 when the list misses any of them, since it can't be counted then. A player link's title
    may have no list at all: only the wanted episode is known, and it isn't the show's first. -/
def wholeNumber (seasons : List (List Nat)) : Nat :=
  go 0 0 seasons
where
  go (before count : Nat) : List (List Nat) → Nat
    | [] => count
    | nums :: rest => if seasonRuns before nums then go (nums.getLastD 0) (count + nums.length) rest else 0

theorem a_missing_season_counts_nothing (before count : Nat) (rest : List (List Nat)) :
    wholeNumber.go before count ([] :: rest) = 0 := by
  simp [wholeNumber.go, seasonRuns]

/-- In the first season the number in the whole show is the episode's own, or isn't known. -/
theorem first_season_number_is_its_own (nums : List Nat) (h : nums.head? = some 1) :
    wholeNumber [nums] = 0 ∨ wholeNumber [nums] = nums.length := by
  cases nums with
  | nil => simp at h
  | cons a t =>
    by_cases hr : seasonRuns 0 (a :: t) = true
    · right; simp [wholeNumber, wholeNumber.go, hr]
    · left; simp [wholeNumber, wholeNumber.go, hr]

/-- S1E5 alone, S1E5 and E6 alone, a hole before it, S2E5 after ten, a second season that keeps counting. -/
theorem whole_number_cases :
    wholeNumber [[5]] = 0 ∧ wholeNumber [[5, 6]] = 0 ∧ wholeNumber [[1, 2, 4, 5]] = 0 ∧
    wholeNumber [[1, 2, 3, 4, 5]] = 5 ∧ wholeNumber [List.range' 1 10, [1, 2, 3, 4, 5]] = 15 ∧
    wholeNumber [[], [1, 2]] = 0 ∧ wholeNumber [List.range' 1 61, [62, 63]] = 63 := by
  decide

/-- "103" is season 1 episode 3 where the show has that episode and no season is long enough to reach 103 itself. -/
def isTogether (season seasonMax n : Nat) : Bool :=
  seasonMax < 100 && n / 100 == season && 1 ≤ n % 100 && n % 100 ≤ seasonMax

/-- [absSeen]: a listed file carries this episode's number in the whole show as Vera counts it. When none does, the
    addons may count otherwise (specials, double episodes), so a number past the season's last proves nothing.
    [alone]: the title holds this season only, and its list is whole (Kitsu keeps each season as its own title; not a list
    made up from a player link): files numbered through the whole show go past its last episode.
    [laterPart]: "Part 2 - 02", "Cour 2 - 02": counted from the part's start, which is somewhere before the episode. -/
def classifyNumber (season episode absEp seasonMax : Nat) (absSeen alone laterPart : Bool) (n : Nat) : BareVerdict :=
  if numberFits season episode absEp seasonMax n then .single
  else if laterPart && n < episode then .single
  else if n > seasonMax && ((season > 1 && !absSeen) || (alone && !isTogether season seasonMax n)) then .single
  else .drop

theorem own_number_kept (season episode absEp seasonMax : Nat) (seen alone part : Bool) :
    classifyNumber season episode absEp seasonMax seen alone part episode = .single := by
  simp [classifyNumber, numberFits]

theorem own_whole_show_number_kept (season episode absEp seasonMax : Nat) (seen alone part : Bool) (h : absEp > 0) :
    classifyNumber season episode absEp seasonMax seen alone part absEp = .single := by
  simp [classifyNumber, numberFits, h]

/-- Another episode of the same season is dropped, whatever else is listed, unless a later part counts it from its own
    start. -/
theorem other_episode_number_dropped (season episode absEp seasonMax n : Nat) (seen alone : Bool)
    (hn : n ≤ seasonMax) (he : n ≠ episode) (ha : n ≠ absEp) :
    classifyNumber season episode absEp seasonMax seen alone false n = .drop := by
  simp [classifyNumber, numberFits, he, ha, Nat.not_lt.mpr hn]

/-- A part starts after the season's first episode, so its own number is below the episode's: one above it isn't it. -/
theorem later_part_past_the_episode_dropped (season episode absEp seasonMax n : Nat) (seen alone : Bool)
    (hn : n ≤ seasonMax) (he : episode < n) (ha : n ≠ absEp) :
    classifyNumber season episode absEp seasonMax seen alone true n = .drop := by
  have h1 : n ≠ episode := by omega
  simp [classifyNumber, numberFits, h1, ha, Nat.not_lt.mpr hn, Nat.not_lt.mpr (Nat.le_of_lt he)]

/-- A number tag also covers the wanted episode by its number in the whole show ("S21E1071", "S01E33" for S2E5), only
    where the season it names has no such episode itself. From 1000 on no season counts that far on its own, so which one
    the name puts it in ("S22E1089") says nothing: catalogs cut a show that long up differently, or not at all. -/
def tagCovers (season episode absEp : Nat) (has : Nat → Nat → Bool) (s e : Nat) : Bool :=
  (s == season && e == episode) ||
  (!has s e && ((absEp > 0 && e == absEp && (s == season || s == 1)) || (e ≥ 1000 && (e == absEp || e == episode))))

theorem tag_of_a_real_episode_is_that_episode (season episode absEp : Nat) (has : Nat → Nat → Bool) (s e : Nat)
    (hh : has s e = true) (h : tagCovers season episode absEp has s e = true) : s = season ∧ e = episode := by
  simpa [tagCovers, hh] using h

/-- Whatever the tag, the number is the episode's own or its number in the whole show. -/
theorem another_number_never_covers (season episode absEp : Nat) (has : Nat → Nat → Bool) (s e : Nat)
    (h1 : e ≠ episode) (h2 : e ≠ absEp) : tagCovers season episode absEp has s e = false := by
  simp [tagCovers, h1, h2]

/-- With no whole number to go by, only the episode's own tag covers it, unless it's past 1000. -/
theorem no_whole_number_covers_only_itself (season episode : Nat) (has : Nat → Nat → Bool) (s e : Nat)
    (hn : e < 1000) (h : tagCovers season episode 0 has s e = true) : s = season ∧ e = episode := by
  have : ¬ 1000 ≤ e := by omega
  simpa [tagCovers, this] using h

/-- One Piece's 1089th, in one long season (Kitsu) and as S21E198: "S21E1089", "S22E1089" and "S01E1089" are it, "S21E1090"
    isn't. -/
theorem long_show_tags :
    let kitsu := fun s e => s == 1 && 1 ≤ e && e ≤ 1100
    let imdb := fun s e => s == 21 && 1 ≤ e && e ≤ 200
    tagCovers 1 1089 1089 kitsu 21 1089 = true ∧ tagCovers 1 1089 0 kitsu 22 1089 = true ∧
    tagCovers 1 1089 1089 kitsu 21 1090 = false ∧ tagCovers 21 198 1089 imdb 22 1089 = true ∧
    tagCovers 21 198 1089 imdb 1 1089 = true ∧ tagCovers 21 198 1089 imdb 21 1090 = false := by
  decide

/-- "S01E0102" is episodes 1 and 2, unless the show really has an episode 102 there (or it's the wanted one's number in
    the whole show). [a] and [b]: the two halves. -/
def pairCovers (season episode absEp : Nat) (has : Nat → Nat → Bool) (s a b : Nat) : BareVerdict :=
  let whole := a * 100 + b
  if has s whole || tagCovers season episode absEp has s whole then
    if tagCovers season episode absEp has s whole then .single else .drop
  else if s == season && (episode == a || episode == b) then .multi else .drop

theorem a_real_episode_is_no_pair (season episode absEp : Nat) (has : Nat → Nat → Bool) (s a b : Nat)
    (h : has s (a * 100 + b) = true) : pairCovers season episode absEp has s a b ≠ .multi := by
  simp only [pairCovers, h, Bool.true_or, ite_true]
  split <;> simp

/-- Detective Conan's one long season has episode 102; Breaking Bad's first has seven. -/
theorem pair_cases :
    let conan := fun s e => s == 1 && 1 ≤ e && e ≤ 300
    let bad := fun s e => s == 1 && 1 ≤ e && e ≤ 7
    pairCovers 1 102 102 conan 1 1 2 = .single ∧ pairCovers 1 2 2 conan 1 1 2 = .drop ∧
    pairCovers 1 2 2 bad 1 1 2 = .multi ∧ pairCovers 1 5 5 bad 1 1 2 = .drop := by
  decide

/-- A name's words with the show's own name taken out where it's first written in full: what's left is read for an
    episode's number, so the title's numbers are never one, and one after the title is, even the same ("Station 19 - 19"). -/
def withoutName (name : List Nat) : List Nat → List Nat
  | [] => []
  | w :: rest => if name.isPrefixOf (w :: rest) then (w :: rest).drop name.length else w :: withoutName name rest

theorem the_name_alone_has_no_number (name : List Nat) : withoutName name name = [] := by
  cases name <;> simp [withoutName]

theorem what_follows_the_name_is_read (name rest : List Nat) (h : name ≠ []) : withoutName name (name ++ rest) = rest := by
  cases name with
  | nil => exact absurd rfl h
  | cons a t => simp [withoutName]

/-- The end of a span of numbers ("- 01-28"), 0 when what follows the number is a year ("- 02 - 2011") or a picture's
    height ("- 05 - 1080"), or comes before it. -/
def spanEnd (first last : Nat) : Nat :=
  if last ≤ first || (1900 ≤ last && last < 2100) || ([2160, 1080, 720, 576, 540, 480].contains last && last > first + 100) then 0
  else last

theorem a_year_ends_no_span (first year : Nat) (h : 1900 ≤ year) (h2 : year < 2100) : spanEnd first year = 0 := by
  simp [spanEnd, h, h2]

theorem span_cases : spanEnd 1 28 = 28 ∧ spanEnd 2 2011 = 0 ∧ spanEnd 5 1080 = 0 ∧ spanEnd 5 4 = 0 ∧ spanEnd 700 720 = 720 := by
  decide

/-- Which of a name's numbers is read: one after a whole word for it, or with two digits ("EP05", "E05"), first. A bare
    "E4" is also a TV network, so a number the name gives before it counts ("Misfits - 05 [E4 720p]"). -/
def readNumber (word : Option Nat) (bareE : Bool) (before other : Option Nat) : Option Nat :=
  match word with
  | some n => if bareE then before.orElse (fun _ => some n) else some n
  | none => before.orElse (fun _ => other)

theorem a_clear_word_wins (n : Nat) (before other : Option Nat) : readNumber (some n) false before other = some n := rfl

theorem network_cases :
    readNumber (some 4) true (some 5) none = some 5 ∧ readNumber (some 4) true none (some 2) = some 4 ∧
    readNumber none false none (some 2) = some 2 := by decide

/-- A whole-season name ("Season 1 Complete", "S01-S03"): a pack when it holds the season. Another season's is dropped
    only when the title really has that season (a catalog may keep each season as its own title). -/
def classifySeasonPack (season : Nat) (known : Nat → Bool) (named : List Nat) : BareVerdict :=
  if named.contains season then .multi else if named.all known then .drop else .multi

theorem pack_with_the_season_is_kept (season : Nat) (known : Nat → Bool) (named : List Nat) (h : season ∈ named) :
    classifySeasonPack season known named = .multi := by
  simp [classifySeasonPack, h]

/-- Frieren S1E5 (28 episodes) and S2E5 (33rd of the show); One Piece S21E180 as the show's 1071st; Attack on Titan S4E18
    as "Part 2 - 02"; Jujutsu Kaisen's second season as its own title of 23, where the files say 29 for its fifth. -/
theorem number_cases :
    classifyNumber 1 5 5 28 false false false 6 = .drop ∧ classifyNumber 1 5 5 28 false false false 5 = .single ∧
    classifyNumber 2 5 33 10 true false false 33 = .single ∧ classifyNumber 2 5 33 10 true false false 34 = .drop ∧
    classifyNumber 2 5 33 10 false false false 34 = .single ∧
    classifyNumber 21 180 1071 197 true false false 1072 = .drop ∧
    classifyNumber 1 2 2 7 false true false 102 = .single ∧ classifyNumber 1 2 2 7 false true false 103 = .drop ∧
    classifyNumber 4 18 77 30 true false true 2 = .single ∧ classifyNumber 4 18 77 30 true false true 20 = .drop ∧
    classifyNumber 1 5 5 23 true true false 29 = .single ∧ classifyNumber 1 5 5 23 true true false 6 = .drop := by
  decide

/-- Whether a film's name says another film of its series: another part than its own after the film's words
    (`namesOtherPart`); or no year that matches, and right after the name a number ("Rocky.II", "Toy.Story.3") or a word
    that isn't the film's ("Alien.Covenant"), or "The" before it ("The.Arrival"). It ranks below the copies that name the film (`filmPool`); it is never dropped for it. -/
def filmOffTitle (weakPlace yearMatches sequelNumber otherPart otherWord theBefore : Bool) : Bool :=
  weakPlace || otherPart || (!yearMatches && (sequelNumber || otherWord || theBefore))

theorem matching_year_is_no_sequel (sequelNumber otherWord theBefore : Bool) :
    filmOffTitle false true sequelNumber false otherWord theBefore = false := by
  simp [filmOffTitle]

/-- A year a year off still counts as matching, and parts come out a year apart: another part is another film anyway. -/
theorem other_part_whatever_the_year (weakPlace yearMatches sequelNumber otherWord theBefore : Bool) :
    filmOffTitle weakPlace yearMatches sequelNumber true otherWord theBefore = true := by
  simp [filmOffTitle]

/-- "Part 1" for a film that is itself a "Part 2". A film with no part of its own may be sold as "Part One" ("Dune"). -/
def namesOtherPart (own : List Nat) (said : Option Nat) : Bool :=
  match said with
  | some n => !own.isEmpty && !own.contains n
  | none => false

theorem own_part_is_no_other (own : List Nat) (n : Nat) (h : n ∈ own) : namesOtherPart own (some n) = false := by
  simp [namesOtherPart, h]

theorem part_cases :
    namesOtherPart [2] (some 1) = true ∧ namesOtherPart [2] (some 2) = false ∧ namesOtherPart [] (some 1) = false := by
  decide

/-- What a stream says its sound is (`veraSoundOf`; the hardest to play when it names several). -/
inductive Sound where
  | plain     -- AAC, Opus, MP3, FLAC, Vorbis: every cast device plays them
  | unstated
  | dolby     -- Dolby Digital, Digital Plus, Atmos: only where the TV or its receiver decodes them
  | dts       -- DTS and TrueHD: not in Google's list for cast devices
  deriving Repr, DecidableEq

/-- What a stream says its picture is (`d.codec`). -/
inductive Codec where
  | h264 | hevc | av1 | vc1 | mpeg2
  | unstated
  deriving Repr, DecidableEq

/-- `veraPick.castShows`: a picture to pick for a TV. Vera isn't told which TV it is, so it goes by Google's list for cast
    devices: AV1 is there for one of them only (which has HEVC as well), Dolby Vision ([dv]) too, VC-1 and MPEG-2 for none. -/
def castShows (c : Codec) (dv : Bool) : Bool :=
  !dv && match c with
    | .h264 | .hevc | .unstated => true
    | .av1 | .vc1 | .mpeg2 => false

/-- `veraPick.decodes`: while casting the TV's answer, else this device's own ([here]: its decoders and what failed on it). -/
def decodesOn (casting here : Bool) (c : Codec) (dv : Bool) : Bool :=
  if casting then castShows c dv else here

/-- What this phone can or can't play changes nothing on the TV. -/
theorem cast_ignores_this_phone (here other : Bool) (c : Codec) (dv : Bool) :
    decodesOn true here c dv = decodesOn true other c dv := rfl

/-- And with nothing cast, only this device counts. -/
theorem not_casting_is_this_device (here : Bool) (c : Codec) (dv : Bool) : decodesOn false here c dv = here := rfl

theorem cast_shows_iff (c : Codec) (dv : Bool) :
    castShows c dv = true ↔ dv = false ∧ c ≠ .av1 ∧ c ≠ .vc1 ∧ c ≠ .mpeg2 := by
  cases c <;> cases dv <;> decide

/-- `veraPick.playable`: what is decoded there ([device], `decodesOn`); while casting, not a sound the TV can't play. -/
def playableOn (casting device : Bool) (snd : Sound) : Bool :=
  device && !(casting && snd == .dts)

/-- `veraPick.castTier`: 2 for every stream with no cast device. -/
def castTier (casting : Bool) (snd : Sound) : Nat :=
  if casting then
    match snd with
    | .plain => 2
    | .unstated => 1
    | .dolby => 0
    | .dts => 0
  else 2

theorem not_casting_changes_nothing (device : Bool) (snd : Sound) :
    playableOn false device snd = device ∧ castTier false snd = 2 := by
  simp [playableOn, castTier]

theorem castTier_le_two (casting : Bool) (snd : Sound) : castTier casting snd ≤ 2 := by
  cases casting <;> cases snd <;> decide

/-- Normalized stream descriptor used by `compare`, `stages`, `prefer`, and `choose`. -/
structure Stream where
  id           : Nat
  cam          : Bool
  clip         : Bool  -- (REV 146) a film's trailer, sample or extra, not the film: `clipOf` (Section 6)
  pending      : Bool
  torrent      : Bool
  playable     : Bool
  res          : Nat
  instant      : Bool
  rate         : Nat
  rateEst      : Bool
  langTier     : Nat   -- 1 = matches desired language or unlabeled, 0 = explicit foreign-only
  langExtra    : Nat   -- count of unwanted extra audio tracks
  multiEp      : Bool  -- true if stream holds >1 episode (range, separate tags, or 2 ep titles)
  lesser       : Bool  -- AI upscale / HFR / 3D / SBS
  look         : Int   -- HDR/DV vs SDR score for the current screen
  sourceScore  : Nat   -- scaled by 2: BluRay/WEB-DL=6, WEBRip=5, Remux=4, HDTV=2, Other=0
  epTitled     : Bool  -- filename confirms requested episode's title
  seeds        : Nat
  satBucket    : Nat
  lossless     : Bool
  trustedGroup : Bool
  size         : Nat   -- 0 = unknown
  preferred    : Bool  -- matches viewer's "Prefer streams with"
  idConfirmed  : Bool := false -- positively confirms requested title on a namesake collision (year or epTitled)
  castSound    : Nat := 2 -- (REV 229) `castTier`: 2 whenever nothing is cast
  deriving Repr, DecidableEq

structure Config where
  limit       : Nat   -- 0 = no limit (Infinity)
  torrents    : Bool
  cap         : Nat   -- "Biggest stream to pick", Mbit/s: 0 = no bitrate cap (a hard limit, in prefixKey)
  isPhone     : Bool
  target      : Nat   -- "Target resolution": 0 = none (Best available)
  net         : Nat   -- (REV 144) the network's learned limit ("Adapt to connection speed"): 0 = none. A soft one: it
                      -- only orders streams of the same resolution, after the target's steps (`network_after_resolution`)
  hasNamesake : Bool := false -- true when Vera Catalog flags a same-media title collision (e.g. Avatar 2005 vs 2024)
  deriving Repr, DecidableEq

@[inline] def b2i (b : Bool) : Int := if b then 1 else 0

theorem b2i_inj {a b : Bool} (h : b2i a = b2i b) : a = b := by
  cases a <;> cases b <;> simp [b2i] at h ⊢

def isUsable (cfg : Config) (s : Stream) : Bool :=
  !s.cam && !s.clip && !s.pending && (cfg.torrents || !s.torrent)

def limitPair (cfg : Config) (s : Stream) : Int × Int :=
  if cfg.limit == 0 then (1, 0)
  else if s.res ≤ cfg.limit then (1, 0)
  else (0, -(s.res : Int))

def lexDesc : List Int → List Int → Ordering
  | [], [] => .eq
  | [], _  => .eq
  | _, []  => .eq
  | x :: xs, y :: ys =>
    if y < x then .lt
    else if x < y then .gt
    else lexDesc xs ys

def idTier (cfg : Config) (s : Stream) : Int :=
  if cfg.hasNamesake then b2i s.idConfirmed else 0

/-- Prefix key defining the eligibility stages (`stages`):
      1. usable (!CAM, !clip, !pending, torrent allowed)
      2. playable on this device
      3. language fit tier (1 = desired/unlabeled > 0 = explicit foreign-only)
      4. within quality limit (else lowest over-limit resolution)
      5. instant (ready to play)
      6. bitrate cap tier (2 > 1 > 0)
      7. single episode (!multiEp: 1 > 0)
      8. namesake identity confirmation (when cfg.hasNamesake: idConfirmed 1 > 0; else 0)
-/
def prefixKey (cfg : Config) (s : Stream) : List Int :=
  let lp := limitPair cfg s
  [ b2i (isUsable cfg s)
  , b2i s.playable
  , (s.langTier : Int)
  , lp.1
  , lp.2
  , b2i s.instant
  , (capTier cfg.cap s.rate s.rateEst : Int)
  , b2i (!s.multiEp)
  , idTier cfg s
  ]

/-- "Target resolution" group: 2 = at the target, 1 = above it, 0 = below it; 0 for every stream with no target. -/
def targetGroup (t res : Nat) : Int :=
  if t == 0 then 0 else if res == t then 2 else if t < res then 1 else 0

/-- Within a group: above the target the closest (lowest) first; at or below it, and with no target, the highest. -/
def targetDist (t res : Nat) : Int :=
  if t != 0 && t < res then -(res : Int) else (res : Int)

def suffixKey (cfg : Config) (s : Stream) : List Int :=
  [ b2i (!s.lesser)
  , targetGroup cfg.target s.res
  , targetDist cfg.target s.res
  , (capTier cfg.net s.rate s.rateEst : Int)
  , (s.castSound : Int)
  , s.look
  , (s.sourceScore : Int)
  , b2i s.epTitled
  , if !s.instant then (s.seeds : Int) else 0
  , (s.satBucket : Int)
  , -(s.langExtra : Int)
  , if cfg.isPhone then b2i (!s.lossless) else 0
  , b2i s.trustedGroup
  , if s.instant then b2i (s.size > 0) else 0
  , if s.instant && s.size > 0 then -(s.size : Int) else 0
  , if s.instant then b2i (s.rate > 0) else 0
  , if s.instant && s.rate > 0 then -(s.rate : Int) else 0
  , (s.seeds : Int)
  ]

def rankKey (cfg : Config) (s : Stream) : List Int :=
  prefixKey cfg s ++ suffixKey cfg s

def compareStream (cfg : Config) (a b : Stream) : Ordering :=
  lexDesc (rankKey cfg a) (rankKey cfg b)

/-! ## Section 1: Strict Weak Ordering Proofs -/

theorem lexDesc_refl (xs : List Int) : lexDesc xs xs = .eq := by
  induction xs with
  | nil => rfl
  | cons x xs ih => simp [lexDesc, ih]

theorem lexDesc_antisymm (xs ys : List Int) (hlen : xs.length = ys.length) :
    lexDesc xs ys = (lexDesc ys xs).swap := by
  induction xs generalizing ys with
  | nil =>
    cases ys with
    | nil => rfl
    | cons _ _ => simp at hlen
  | cons x xs ih =>
    cases ys with
    | nil => simp at hlen
    | cons y ys =>
      simp only [List.length_cons, Nat.succ.injEq] at hlen
      unfold lexDesc
      by_cases h1 : y < x
      · have h2 : ¬ (x < y) := by omega
        simp [h1, h2, Ordering.swap]
      · by_cases h2 : x < y
        · simp [h1, h2, Ordering.swap]
        · have heq : x = y := by omega
          subst heq
          simp [ih ys hlen]

theorem lexDesc_trans_lt (xs ys zs : List Int)
    (hxy : xs.length = ys.length) (hyz : ys.length = zs.length)
    (h1 : lexDesc xs ys = .lt) (h2 : lexDesc ys zs = .lt) :
    lexDesc xs zs = .lt := by
  induction xs generalizing ys zs with
  | nil =>
    cases ys <;> cases zs <;> simp [lexDesc] at h1
  | cons x xs ih =>
    cases ys with
    | nil => simp at hxy
    | cons y ys =>
      cases zs with
      | nil => simp at hyz
      | cons z zs =>
        simp only [List.length_cons, Nat.succ.injEq] at hxy hyz
        unfold lexDesc at h1 h2 ⊢
        by_cases hxy1 : y < x
        · by_cases hyz1 : z < y
          · have : z < x := by omega
            simp [this]
          · by_cases hyz2 : y < z
            · simp [hyz1, hyz2] at h2
            · have : z < x := by omega
              simp [this]
        · by_cases hxy2 : x < y
          · simp [hxy1, hxy2] at h1
          · have hxy_eq : x = y := by omega
            subst hxy_eq
            by_cases hyz1 : z < x
            · simp [hyz1]
            · by_cases hyz2 : x < z
              · simp [hyz1, hyz2] at h2
              · have hxz_eq : x = z := by omega
                subst hxz_eq
                simp only [Int.lt_irrefl, ite_false] at h1 h2 ⊢
                exact ih ys zs hxy hyz h1 h2

theorem lexDesc_eq_iff (xs ys : List Int) (hlen : xs.length = ys.length) :
    lexDesc xs ys = .eq ↔ xs = ys := by
  induction xs generalizing ys with
  | nil =>
    cases ys with
    | nil => simp [lexDesc]
    | cons _ _ => simp at hlen
  | cons x xs ih =>
    cases ys with
    | nil => simp at hlen
    | cons y ys =>
      simp only [List.length_cons, Nat.succ.injEq] at hlen
      unfold lexDesc
      constructor
      · intro h
        by_cases h1 : y < x
        · simp [h1] at h
        · by_cases h2 : x < y
          · simp [h1, h2] at h
          · have hxy : x = y := by omega
            subst hxy
            simp only [Int.lt_irrefl, ite_false] at h
            rw [(ih ys hlen).mp h]
      · intro h
        injection h with hxy htl
        subst hxy; subst htl
        simp [lexDesc_refl]

theorem lexDesc_append (p1 p2 s1 s2 : List Int) (hp : p1.length = p2.length) :
    lexDesc (p1 ++ s1) (p2 ++ s2) =
      match lexDesc p1 p2 with
      | .eq => lexDesc s1 s2
      | ord => ord := by
  induction p1 generalizing p2 with
  | nil =>
    cases p2 with
    | nil => rfl
    | cons _ _ => simp at hp
  | cons x xs ih =>
    cases p2 with
    | nil => simp at hp
    | cons y ys =>
      simp only [List.length_cons, Nat.succ.injEq] at hp
      simp only [List.cons_append]
      by_cases h1 : y < x
      · simp [lexDesc, h1]
      · by_cases h2 : x < y
        · simp [lexDesc, h1, h2]
        · have heq : x = y := by omega
          subst heq
          have hl : lexDesc (x :: (xs ++ s1)) (x :: (ys ++ s2)) = lexDesc (xs ++ s1) (ys ++ s2) := by simp [lexDesc]
          have hr : lexDesc (x :: xs) (x :: ys) = lexDesc xs ys := by simp [lexDesc]
          rw [hl, hr]
          exact ih ys hp

theorem prefixKey_length (cfg : Config) (s : Stream) : (prefixKey cfg s).length = 9 := by
  simp [prefixKey]

theorem suffixKey_length (cfg : Config) (s : Stream) : (suffixKey cfg s).length = 18 := by
  simp [suffixKey]

theorem rankKey_length (cfg : Config) (s : Stream) : (rankKey cfg s).length = 27 := by
  simp [rankKey, prefixKey_length, suffixKey_length]

theorem compareStream_refl (cfg : Config) (a : Stream) : compareStream cfg a a = .eq :=
  lexDesc_refl (rankKey cfg a)

theorem compareStream_antisymm (cfg : Config) (a b : Stream) :
    compareStream cfg a b = (compareStream cfg b a).swap :=
  lexDesc_antisymm _ _ (by rw [rankKey_length, rankKey_length])

theorem compareStream_trans (cfg : Config) (a b c : Stream)
    (h1 : compareStream cfg a b = .lt) (h2 : compareStream cfg b c = .lt) :
    compareStream cfg a c = .lt :=
  lexDesc_trans_lt _ _ _ (by rw [rankKey_length, rankKey_length])
    (by rw [rankKey_length, rankKey_length]) h1 h2

theorem compareStream_equiv_trans (cfg : Config) (a b c : Stream)
    (h1 : compareStream cfg a b = .eq) (h2 : compareStream cfg b c = .eq) :
    compareStream cfg a c = .eq := by
  unfold compareStream at *
  rw [lexDesc_eq_iff _ _ (by rw [rankKey_length, rankKey_length])] at h1 h2 ⊢
  exact h1.trans h2

/-! ## Section 2: Dominance Theorems -/

theorem prefix_dominates_compare (cfg : Config) (a b : Stream)
    (h : lexDesc (prefixKey cfg a) (prefixKey cfg b) = .lt) :
    compareStream cfg a b = .lt := by
  unfold compareStream rankKey
  rw [lexDesc_append _ _ _ _ (by rw [prefixKey_length, prefixKey_length]), h]

/-- Theorem 2 (Desired-language dominance over bitrate cap & quality limit):
    Whenever `a` and `b` are equally usable and playable, and `a` matches the viewer's
    language (`langTier = 1`) while `b` is explicit foreign-only (`langTier = 0`),
    `a` STRICTLY beats `b` — even if `b` fits a tighter bitrate cap or quality limit! -/
theorem desired_lang_beats_foreign_even_over_cap (cfg : Config) (a b : Stream)
    (hUsable   : isUsable cfg a = isUsable cfg b)
    (hPlayable : a.playable = b.playable)
    (hLang     : b.langTier < a.langTier) :
    compareStream cfg a b = .lt := by
  apply prefix_dominates_compare
  simp [prefixKey, hUsable, hPlayable, lexDesc, hLang]

/-- Theorem 3 (Single-episode dominance):
    Single-episode (`multiEp = false`) strictly beats multi-episode (`multiEp = true`)
    even if the multi-episode stream has a confirmed episode title, higher resolution,
    HDR, BluRay/WEB-DL vs WEBRip, or a trusted release group. -/
theorem single_episode_beats_multi_episode (cfg : Config) (a b : Stream)
    (hUsable   : isUsable cfg a = isUsable cfg b)
    (hPlayable : a.playable = b.playable)
    (hLang     : a.langTier = b.langTier)
    (hLimit    : limitPair cfg a = limitPair cfg b)
    (hInstant  : a.instant = b.instant)
    (hCap      : capTier cfg.cap a.rate a.rateEst = capTier cfg.cap b.rate b.rateEst)
    (haSingle  : a.multiEp = false)
    (hbMulti   : b.multiEp = true) :
    compareStream cfg a b = .lt := by
  apply prefix_dominates_compare
  simp [prefixKey, hUsable, hPlayable, hLang, hLimit, hInstant, hCap, haSingle, hbMulti, b2i, lexDesc]

/-- Theorem 4 (Bitrate cap tier dominance within the viewer's language). -/
theorem cap_tier_dominates (cfg : Config) (a b : Stream)
    (hUsable   : isUsable cfg a = isUsable cfg b)
    (hPlayable : a.playable = b.playable)
    (hLang     : a.langTier = b.langTier)
    (hLimit    : limitPair cfg a = limitPair cfg b)
    (hInstant  : a.instant = b.instant)
    (hCap      : capTier cfg.cap b.rate b.rateEst < capTier cfg.cap a.rate a.rateEst) :
    compareStream cfg a b = .lt := by
  apply prefix_dominates_compare
  simp [prefixKey, hUsable, hPlayable, hLang, hLimit, hInstant, lexDesc, hCap]

theorem capTier_measured_vs_estimated :
    capTier 25 28 false = 0 ∧ capTier 25 18 false = 2 ∧ capTier 25 28 true = 2 ∧ capTier 25 0 false = 1 := by
  decide

/-- Exact at the boundary, in tenths: an estimated 6.9 Mbit/s under a 6 Mbit/s cap is within it (6.9 = 6 x 1.15), 7.0 is
    over; a stated 6.0 is within, 6.1 over. -/
theorem capTier_exact_boundary :
    capTier 60 69 true = 2 ∧ capTier 60 70 true = 0 ∧ capTier 60 60 false = 2 ∧ capTier 60 61 false = 0 := by
  decide

/-! ## Section 2b: Target resolution -/

/-- With no target, the two new entries are exactly the old resolution step (a constant, then the resolution). -/
theorem target_none_is_resolution (res : Nat) : targetGroup 0 res = 0 ∧ targetDist 0 res = (res : Int) := by
  simp [targetGroup, targetDist]

/-- Equal in every eligibility step, the tiebreaks decide. -/
theorem compare_of_prefix_eq (cfg : Config) (a b : Stream) (h : prefixKey cfg a = prefixKey cfg b) :
    compareStream cfg a b = lexDesc (suffixKey cfg a) (suffixKey cfg b) := by
  unfold compareStream rankKey
  rw [lexDesc_append _ _ _ _ (by rw [prefixKey_length, prefixKey_length]), h, lexDesc_refl]

/-- After `lesser`, the target group decides when it differs. -/
theorem target_group_decides (cfg : Config) (a b : Stream) (hp : prefixKey cfg a = prefixKey cfg b)
    (hl : a.lesser = b.lesser) (hg : targetGroup cfg.target b.res < targetGroup cfg.target a.res) :
    compareStream cfg a b = .lt := by
  rw [compare_of_prefix_eq cfg a b hp]
  simp [suffixKey, hl, lexDesc, hg]

/-- Within the same target group, the distance step decides when it differs. -/
theorem target_dist_decides (cfg : Config) (a b : Stream) (hp : prefixKey cfg a = prefixKey cfg b)
    (hl : a.lesser = b.lesser) (hg : targetGroup cfg.target a.res = targetGroup cfg.target b.res)
    (hd : targetDist cfg.target b.res < targetDist cfg.target a.res) :
    compareStream cfg a b = .lt := by
  rw [compare_of_prefix_eq cfg a b hp]
  simp [suffixKey, hl, lexDesc, hg, hd]

/-- (REV 144, fix 3) The network's learned limit comes after the resolution: a stream at a better resolution (or nearer
    the target) is first whatever the network's limit says of either (`target_group_decides`, `target_dist_decides`
    hold for any `cfg.net`). Only "Biggest stream to pick" (`cfg.cap`) can put a lower resolution first. -/
theorem network_after_resolution (cfg : Config) (a b : Stream) (hp : prefixKey cfg a = prefixKey cfg b)
    (hl : a.lesser = b.lesser) (hres : a.res > b.res) (ht : cfg.target = 0) :
    compareStream cfg a b = .lt := by
  apply target_dist_decides cfg a b hp hl
  · simp [targetGroup, ht]
  · simp [targetDist, ht]; omega

/-- (REV 144, fix 3) Between streams of the same resolution, the one within the network's limit is first. -/
theorem network_orders_same_resolution (cfg : Config) (a b : Stream) (hp : prefixKey cfg a = prefixKey cfg b)
    (hl : a.lesser = b.lesser) (hres : a.res = b.res)
    (hn : capTier cfg.net b.rate b.rateEst < capTier cfg.net a.rate a.rateEst) :
    compareStream cfg a b = .lt := by
  rw [compare_of_prefix_eq cfg a b hp]
  have hn' : ((capTier cfg.net b.rate b.rateEst : Nat) : Int) < ((capTier cfg.net a.rate a.rateEst : Nat) : Int) := by
    exact_mod_cast hn
  simp [suffixKey, hl, hres, lexDesc, hn']

/-- (REV 229) While casting, a better resolution still comes first, whatever the sound of either
    (among streams `playableOn` keeps). -/
theorem cast_sound_after_resolution (cfg : Config) (a b : Stream) (hp : prefixKey cfg a = prefixKey cfg b)
    (hl : a.lesser = b.lesser) (hres : a.res > b.res) (ht : cfg.target = 0) (_ : a.castSound < b.castSound) :
    compareStream cfg a b = .lt :=
  network_after_resolution cfg a b hp hl hres ht

/-- (REV 229) At the same resolution and network step, the sound more cast devices play is first, before HDR,
    source and bitrate. -/
theorem cast_sound_orders_same_resolution (cfg : Config) (a b : Stream) (hp : prefixKey cfg a = prefixKey cfg b)
    (hl : a.lesser = b.lesser) (hres : a.res = b.res)
    (hn : capTier cfg.net a.rate a.rateEst = capTier cfg.net b.rate b.rateEst) (hs : b.castSound < a.castSound) :
    compareStream cfg a b = .lt := by
  rw [compare_of_prefix_eq cfg a b hp]
  simp [suffixKey, hl, hres, hn, lexDesc, hs]

theorem target_first (cfg : Config) (a b : Stream) (hp : prefixKey cfg a = prefixKey cfg b) (hl : a.lesser = b.lesser)
    (ht : cfg.target ≠ 0) (ha : a.res = cfg.target) (hb : b.res ≠ cfg.target) :
    compareStream cfg a b = .lt := by
  apply target_group_decides cfg a b hp hl
  unfold targetGroup
  have h1 : (cfg.target == 0) = false := by simp [ht]
  have h2 : (a.res == cfg.target) = true := by simp [ha]
  have h3 : (b.res == cfg.target) = false := by simp [hb]
  simp only [h1, h2, h3, Bool.false_eq_true, ↓reduceIte]
  split <;> omega

theorem target_above_before_below (cfg : Config) (a b : Stream) (hp : prefixKey cfg a = prefixKey cfg b)
    (hl : a.lesser = b.lesser) (ha : cfg.target < a.res) (hb : b.res < cfg.target) :
    compareStream cfg a b = .lt := by
  apply target_group_decides cfg a b hp hl
  have h1 : (cfg.target == 0) = false := by simp; omega
  have h2 : (a.res == cfg.target) = false := by simp; omega
  have h3 : (b.res == cfg.target) = false := by simp; omega
  simp only [targetGroup, h1, h2, h3, Bool.false_eq_true, ↓reduceIte]
  simp [ha]; omega

theorem target_closest_above (cfg : Config) (a b : Stream) (hp : prefixKey cfg a = prefixKey cfg b)
    (hl : a.lesser = b.lesser) (ha : cfg.target < a.res) (hab : a.res < b.res) (ht : cfg.target ≠ 0) :
    compareStream cfg a b = .lt := by
  apply target_dist_decides cfg a b hp hl
  · have h1 : (cfg.target == 0) = false := by simp [ht]
    have h2 : (a.res == cfg.target) = false := by simp; omega
    have h3 : (b.res == cfg.target) = false := by simp; omega
    simp only [targetGroup, h1, h2, h3, Bool.false_eq_true, ↓reduceIte]
    have h4 : cfg.target < b.res := by omega
    simp [ha, h4]
  · have h4 : cfg.target < b.res := by omega
    simp [targetDist, ht, ha, h4]; omega

theorem target_highest_below (cfg : Config) (a b : Stream) (hp : prefixKey cfg a = prefixKey cfg b)
    (hl : a.lesser = b.lesser) (hba : b.res < a.res) (ha : a.res < cfg.target) :
    compareStream cfg a b = .lt := by
  apply target_dist_decides cfg a b hp hl
  · have h1 : (cfg.target == 0) = false := by simp; omega
    have h2 : (a.res == cfg.target) = false := by simp; omega
    have h3 : (b.res == cfg.target) = false := by simp; omega
    simp only [targetGroup, h1, h2, h3, Bool.false_eq_true, ↓reduceIte]
    have h4 : ¬ cfg.target < a.res := by omega
    have h5 : ¬ cfg.target < b.res := by omega
    simp [h4, h5]
  · have h4 : ¬ cfg.target < a.res := by omega
    have h5 : ¬ cfg.target < b.res := by omega
    simp [targetDist, h4, h5]; omega

/-- Just press Play's early start (`veraPick.settledRes`, both apps): a ready stream within the limits starts without
    waiting for slower addons only at the best resolution the target allows: the target itself when "Highest quality
    to pick" allows it, else (and with no target) the highest allowed, up to 4K. -/
def settledRes (t limit res : Nat) : Bool :=
  if t != 0 && t ≤ limit then res == t else decide (min limit 2160 ≤ res)

/-- A stream it starts early for is never beaten on the target steps by any stream that could still arrive within
    the limits (resolutions up to 4K): so starting it never skips a better-placed one. -/
theorem settled_is_top (t limit res r : Nat) (hres : res ≤ limit) (hr : r ≤ limit) (hr2 : r ≤ 2160)
    (hq : settledRes t limit res = true) :
    targetGroup t r < targetGroup t res ∨ (targetGroup t r = targetGroup t res ∧ targetDist t r ≤ targetDist t res) := by
  unfold settledRes at hq
  by_cases ht : t = 0
  · subst ht
    simp at hq
    right; simp [targetGroup, targetDist]; omega
  · by_cases hl : t ≤ limit
    · have hq' : res = t := by simpa [ht, hl] using hq
      subst hq'
      by_cases hrt : r = res
      · subst hrt; right; simp
      · left
        have h1 : (res == 0) = false := by simp; omega
        have h2 : (r == res) = false := by simp; omega
        simp only [targetGroup, h1, h2, Bool.false_eq_true, ↓reduceIte, beq_self_eq_true]
        split <;> omega
    · have hq' : min limit 2160 ≤ res := by simpa [ht, hl] using hq
      right
      have h1 : (t == 0) = false := by simp; omega
      have h2 : (res == t) = false := by simp; omega
      have h3 : (r == t) = false := by simp; omega
      have h4 : ¬ t < res := by omega
      have h5 : ¬ t < r := by omega
      simp only [targetGroup, targetDist, h1, h2, h3, h4, h5, Bool.false_eq_true, ↓reduceIte, decide_false,
        Bool.and_false]
      exact ⟨trivial, by omega⟩

theorem lex_cons_ne_gt {x y : Int} {xs ys : List Int} (h : y ≤ x) (ht : y = x → lexDesc xs ys ≠ .gt) :
    lexDesc (x :: xs) (y :: ys) ≠ .gt := by
  simp only [lexDesc]
  by_cases h1 : y < x
  · simp [h1]
  · have h2 : ¬ x < y := by omega
    simp only [h1, h2, ↓reduceIte]
    exact ht (by omega)

theorem capTier_le_two (cap rate : Nat) (e : Bool) : capTier cap rate e ≤ 2 := by
  unfold capTier; repeat (first | omega | split)

theorem b2i_le_one (b : Bool) : b2i b ≤ 1 := by cases b <;> simp [b2i]

/-- "Highest quality to pick" as `settledRes` reads it: no limit is above every resolution. -/
def limOf (cfg : Config) : Nat := if cfg.limit == 0 then 4320 else cfg.limit

/-- Just press Play's early start (`veraPick.quickStart`): the ready stream starts without waiting for slower addons
    only when nothing remembered for this title could still arrive ([remembered]: a stream kept from last time, or the
    series' remembered choice, that the answers so far don't hold: when it comes, it is Play's pick before anything
    Best match orders), it already tops every step before the target's (usable, playable, the viewer's language,
    within the quality limit, ready, within the bitrate cap, one episode, not a lesser copy), it is a Prefer match
    whenever Prefer has words ([rules]), and it is at the best resolution the target allows (`settledRes`). While
    casting, its sound is also one every cast device plays. -/
def quickStart (cfg : Config) (remembered rules : Bool) (s : Stream) : Bool :=
  !remembered && isUsable cfg s && s.playable && s.langTier == 1 && (cfg.limit == 0 || decide (s.res ≤ cfg.limit)) && s.instant &&
  capTier cfg.cap s.rate s.rateEst == 2 && !s.multiEp && (!cfg.hasNamesake || s.idConfirmed) && !s.lesser && (!rules || s.preferred) &&
  settledRes cfg.target (limOf cfg) s.res && capTier cfg.net s.rate s.rateEst == 2 && s.castSound == 2

/-- What decides before the tiebreaks after the target: the eligibility steps, `lesser`, the target's two, the
    network's, then the cast device's sound. -/
def headKey (cfg : Config) (s : Stream) : List Int :=
  prefixKey cfg s ++ [b2i (!s.lesser), targetGroup cfg.target s.res, targetDist cfg.target s.res,
    (capTier cfg.net s.rate s.rateEst : Int), (s.castSound : Int)]

/-- A remembered stream still to come always waits: Play never starts early ahead of it. -/
theorem quick_start_waits_for_remembered (cfg : Config) (rules : Bool) (s : Stream) : quickStart cfg true rules s = false := by
  simp [quickStart]

/-- No stream that arrives later (resolutions up to 4K) comes ahead of an early start on any of those steps: it could
    only tie, and then the remaining tiebreaks (look, source, ...) decide, as they would have anyway. (Prefer, applied
    after the order, can't put a later stream first either: with words, the early start is itself a Prefer match.) -/
theorem quick_start_top (cfg : Config) (remembered rules : Bool) (s r : Stream) (hq : quickStart cfg remembered rules s = true)
    (hs2 : s.res ≤ 2160) (hl : r.langTier ≤ 1) (hr2 : r.res ≤ 2160) (hrs : r.castSound ≤ 2) :
    lexDesc (headKey cfg s) (headKey cfg r) ≠ .gt := by
  simp only [quickStart, Bool.and_eq_true, beq_iff_eq, Bool.not_eq_true', Bool.or_eq_true, decide_eq_true_eq] at hq
  obtain ⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨_, hu⟩, hp⟩, hlang⟩, hlim⟩, hi⟩, hcap⟩, hm⟩, hid⟩, hles⟩, _⟩, hset⟩, hnet⟩, hsnd⟩ := hq
  have hsl : limitPair cfg s = (1, 0) := by
    unfold limitPair
    rcases hlim with h0 | h0
    · simp [h0]
    · by_cases hz : cfg.limit = 0
      · simp [hz]
      · have : (cfg.limit == 0) = false := by simp [hz]
        simp [this, h0]
  have hrl : (limitPair cfg r).1 ≤ 1 ∧ (limitPair cfg r).2 ≤ 0 := by
    unfold limitPair; split
    · simp
    · split <;> simp
  have hrl1 : (limitPair cfg r).1 = 1 → r.res ≤ limOf cfg := by
    unfold limitPair limOf
    by_cases hz : cfg.limit = 0
    · simp [hz]; omega
    · have : (cfg.limit == 0) = false := by simp [hz]
      simp only [this, Bool.false_eq_true, ↓reduceIte]
      split
      · intro _; omega
      · simp
  have hres : s.res ≤ limOf cfg := by
    unfold limOf
    by_cases hz : cfg.limit = 0
    · simp [hz]; omega
    · have : (cfg.limit == 0) = false := by simp [hz]
      simp only [this, Bool.false_eq_true, ↓reduceIte]
      rcases hlim with h0 | h0
      · exact absurd h0 hz
      · exact h0
  have htop : (limitPair cfg r).1 = 1 →
      targetGroup cfg.target r.res < targetGroup cfg.target s.res ∨
      (targetGroup cfg.target r.res = targetGroup cfg.target s.res ∧
        targetDist cfg.target r.res ≤ targetDist cfg.target s.res) :=
    fun h1 => settled_is_top cfg.target (limOf cfg) s.res r.res hres (hrl1 h1) hr2 hset
  have hrc := capTier_le_two cfg.cap r.rate r.rateEst
  have e1 : b2i (isUsable cfg s) = 1 := by simp [hu, b2i]
  have e2 : b2i s.playable = 1 := by simp [hp, b2i]
  have e3 : ((s.langTier : Nat) : Int) = 1 := by simp [hlang]
  have e4 : b2i s.instant = 1 := by simp [hi, b2i]
  have e5 : ((capTier cfg.cap s.rate s.rateEst : Nat) : Int) = 2 := by simp [hcap]
  have e6 : b2i (!s.multiEp) = 1 := by simp [hm, b2i]
  have e7 : b2i (!s.lesser) = 1 := by simp [hles, b2i]
  have e8 : ((capTier cfg.net s.rate s.rateEst : Nat) : Int) = 2 := by simp [hnet]
  have hrn := capTier_le_two cfg.net r.rate r.rateEst
  have hid_le : idTier cfg r ≤ idTier cfg s := by
    unfold idTier
    rcases hid with hno | hconf
    · simp [hno]
    · split
      · rw [hconf]; exact b2i_le_one _
      · exact Int.le_refl 0
  simp only [headKey, prefixKey, List.cons_append, List.nil_append, hsl, e1, e2, e3, e4, e5, e6, e7, e8]
  apply lex_cons_ne_gt (b2i_le_one _); intro _
  apply lex_cons_ne_gt (b2i_le_one _); intro _
  apply lex_cons_ne_gt (by omega); intro _
  apply lex_cons_ne_gt hrl.1; intro h1
  apply lex_cons_ne_gt hrl.2; intro _
  apply lex_cons_ne_gt (b2i_le_one _); intro _
  apply lex_cons_ne_gt (by omega); intro _
  apply lex_cons_ne_gt (b2i_le_one _); intro _
  apply lex_cons_ne_gt hid_le; intro _
  apply lex_cons_ne_gt (b2i_le_one _); intro _
  rcases htop h1 with hg | ⟨hg, hd⟩
  · apply lex_cons_ne_gt (Int.le_of_lt hg); intro he; omega
  · apply lex_cons_ne_gt (Int.le_of_eq hg); intro _
    apply lex_cons_ne_gt hd; intro _
    apply lex_cons_ne_gt (by omega); intro _
    apply lex_cons_ne_gt (by omega); intro _
    simp [lexDesc]

/-! ## Section 3: `stages`, `prefer`, `bestMatch`, `justPressPlay` & Parity Proof -/

def keepIfAny (p : Stream → Bool) (xs : List Stream) : List Stream :=
  let hit := xs.filter p
  if hit.isEmpty then xs else hit

def maxNat (f : Stream → Nat) : List Stream → Nat
  | [] => 0
  | x :: xs => xs.foldl (fun acc y => Nat.max acc (f y)) (f x)

def minNat (f : Stream → Nat) : List Stream → Nat
  | [] => 0
  | x :: xs => xs.foldl (fun acc y => Nat.min acc (f y)) (f x)

/-- Exact model of `veraPick.stages(list, cfg)`:
    1. usable
    2. playable
    3. highest langTier (1 > 0) — BEFORE limit, instant, and capTier!
    4. within quality limit (else lowest res)
    5. instant
    6. highest capTier (when cap > 0)
    7. single-episode !multiEp (when any)
-/
def stages (cfg : Config) (xs : List Stream) : List Stream :=
  let s1 := xs.filter (isUsable cfg)
  let s2 := keepIfAny (fun s => s.playable) s1
  let s3 :=
    let top := maxNat (fun s => s.langTier) s2
    s2.filter (fun s => s.langTier == top)
  let s4 :=
    if cfg.limit == 0 then s3
    else
      let within := s3.filter (fun s => s.res ≤ cfg.limit)
      if !within.isEmpty then within
      else
        let lo := minNat (fun s => s.res) s3
        s3.filter (fun s => s.res == lo)
  let s5 := keepIfAny (fun s => s.instant) s4
  let s6 :=
    if cfg.cap == 0 then s5
    else
      let top := maxNat (fun s => capTier cfg.cap s.rate s.rateEst) s5
      s5.filter (fun s => capTier cfg.cap s.rate s.rateEst == top)
  let s7 := keepIfAny (fun s => !s.multiEp) s6
  if cfg.hasNamesake then keepIfAny (fun s => s.idConfirmed) s7 else s7

def applyPrefer (cfg : Config) (xs : List Stream) : List Stream :=
  let mine := (stages cfg xs).filter (fun s => s.preferred)
  if mine.isEmpty then xs else mine

def pickFold (cfg : Config) (acc : Stream) (xs : List Stream) : Stream :=
  xs.foldl (fun best y => if compareStream cfg y best == .lt then y else best) acc

def bestOf (cfg : Config) : List Stream → Option Stream
  | [] => none
  | x :: xs => some (pickFold cfg x xs)

def bestMatch (cfg : Config) (xs : List Stream) : Option Stream :=
  let mine := (stages cfg xs).filter (fun s => s.preferred)
  if mine.isEmpty then bestOf cfg xs else bestOf cfg mine

def justPressPlay (cfg : Config) (xs : List Stream) : Option Stream :=
  bestOf cfg (stages cfg (applyPrefer cfg xs))

private theorem pickFold_ge (cfg : Config) (acc : Stream) (xs : List Stream) :
    compareStream cfg (pickFold cfg acc xs) acc ≠ .gt ∧
    ∀ y ∈ xs, compareStream cfg (pickFold cfg acc xs) y ≠ .gt := by
  induction xs generalizing acc with
  | nil => exact ⟨by simp [pickFold, compareStream_refl], fun _ h => nomatch h⟩
  | cons z zs ih =>
    unfold pickFold at ih ⊢
    simp only [List.foldl_cons]
    by_cases hlt : compareStream cfg z acc = .lt
    · have hcond : (compareStream cfg z acc == .lt) = true := by simp [hlt]
      rw [hcond]; simp only [ite_true]
      obtain ⟨hacc, hzs⟩ := ih z
      refine ⟨?_, ?_⟩
      · intro hgt
        have h_acc_lt : compareStream cfg acc (zs.foldl (fun best y => if compareStream cfg y best == .lt then y else best) z) = .lt := by
          have := compareStream_antisymm cfg acc (zs.foldl (fun best y => if compareStream cfg y best == .lt then y else best) z)
          rw [hgt] at this; exact this
        have h_z_lt := compareStream_trans cfg z acc _ hlt h_acc_lt
        have h_res_gt : compareStream cfg (zs.foldl (fun best y => if compareStream cfg y best == .lt then y else best) z) z = .gt := by
          have := compareStream_antisymm cfg (zs.foldl (fun best y => if compareStream cfg y best == .lt then y else best) z) z
          rw [h_z_lt] at this; exact this
        exact hacc h_res_gt
      · intro y hy
        cases hy with
        | head => exact hacc
        | tail _ hm => exact hzs y hm
    · have hcond : (compareStream cfg z acc == .lt) = false := by simp [hlt]
      rw [hcond]; simp only [Bool.false_eq_true, ite_false]
      obtain ⟨hacc, hzs⟩ := ih acc
      refine ⟨hacc, ?_⟩
      intro y hy
      cases hy with
      | head =>
        intro hgt
        have h_z_lt : compareStream cfg z (zs.foldl (fun best y => if compareStream cfg y best == .lt then y else best) acc) = .lt := by
          have := compareStream_antisymm cfg z (zs.foldl (fun best y => if compareStream cfg y best == .lt then y else best) acc)
          rw [hgt] at this; exact this
        cases hza : compareStream cfg z acc with
        | lt => exact hlt hza
        | eq =>
          have hkey : rankKey cfg z = rankKey cfg acc :=
            (lexDesc_eq_iff _ _ (by rw [rankKey_length, rankKey_length])).mp hza
          have h_acc_lt_res : compareStream cfg acc (zs.foldl (fun best y => if compareStream cfg y best == .lt then y else best) acc) = .lt := by
            unfold compareStream at h_z_lt ⊢
            rwa [← hkey]
          have h_res_gt : compareStream cfg (zs.foldl (fun best y => if compareStream cfg y best == .lt then y else best) acc) acc = .gt := by
            have := compareStream_antisymm cfg (zs.foldl (fun best y => if compareStream cfg y best == .lt then y else best) acc) acc
            rw [h_acc_lt_res] at this; exact this
          exact hacc h_res_gt
        | gt =>
          have h_acc_lt_z : compareStream cfg acc z = .lt := by
            have := compareStream_antisymm cfg acc z
            rw [hza] at this; exact this
          have h_acc_lt_res := compareStream_trans cfg acc z _ h_acc_lt_z h_z_lt
          have h_res_gt : compareStream cfg (zs.foldl (fun best y => if compareStream cfg y best == .lt then y else best) acc) acc = .gt := by
            have := compareStream_antisymm cfg (zs.foldl (fun best y => if compareStream cfg y best == .lt then y else best) acc) acc
            rw [h_acc_lt_res] at this; exact this
          exact hacc h_res_gt
      | tail _ hm => exact hzs y hm

private theorem pickFold_mem (cfg : Config) (acc : Stream) (xs : List Stream) :
    pickFold cfg acc xs = acc ∨ pickFold cfg acc xs ∈ xs := by
  induction xs generalizing acc with
  | nil => exact Or.inl rfl
  | cons z zs ih =>
    unfold pickFold at ih ⊢
    simp only [List.foldl_cons]
    by_cases hlt : compareStream cfg z acc = .lt
    · have hcond : (compareStream cfg z acc == .lt) = true := by simp [hlt]
      rw [hcond]; simp only [ite_true]
      rcases ih z with h | h
      · exact Or.inr (by rw [h]; exact List.Mem.head _)
      · exact Or.inr (List.Mem.tail _ h)
    · have hcond : (compareStream cfg z acc == .lt) = false := by simp [hlt]
      rw [hcond]; simp only [Bool.false_eq_true, ite_false]
      rcases ih acc with h | h
      · exact Or.inl h
      · exact Or.inr (List.Mem.tail _ h)

theorem bestOf_mem (cfg : Config) (xs : List Stream) (a : Stream) (h : bestOf cfg xs = some a) :
    a ∈ xs := by
  cases xs with
  | nil => simp [bestOf] at h
  | cons x xtl =>
    simp only [bestOf, Option.some.injEq] at h
    rcases pickFold_mem cfg x xtl with hm | hm
    · rw [← h, hm]; exact List.Mem.head _
    · rw [← h]; exact List.Mem.tail _ hm

theorem bestOf_ge_all (cfg : Config) (xs : List Stream) (a : Stream) (h : bestOf cfg xs = some a) :
    ∀ y ∈ xs, compareStream cfg a y ≠ .gt := by
  cases xs with
  | nil => simp [bestOf] at h
  | cons x xtl =>
    simp only [bestOf, Option.some.injEq] at h
    obtain ⟨h1, h2⟩ := pickFold_ge cfg x xtl
    rw [h] at h1 h2
    intro y hy
    cases hy with
    | head => exact h1
    | tail _ hm => exact h2 y hm

theorem bestOf_rankKey_perm_invariant (cfg : Config) (xs ys : List Stream)
    (a b : Stream) (ha : bestOf cfg xs = some a) (hb : bestOf cfg ys = some b)
    (hsame : ∀ s, s ∈ xs ↔ s ∈ ys) :
    rankKey cfg a = rankKey cfg b := by
  have hab := bestOf_ge_all cfg xs a ha b ((hsame b).mpr (bestOf_mem cfg ys b hb))
  have hba := bestOf_ge_all cfg ys b hb a ((hsame a).mp (bestOf_mem cfg xs a ha))
  have heq : compareStream cfg a b = .eq := by
    cases h : compareStream cfg a b with
    | eq => rfl
    | gt => exact absurd h hab
    | lt =>
      have hrev := compareStream_antisymm cfg b a
      rw [h] at hrev; exact absurd hrev hba
  exact (lexDesc_eq_iff _ _ (by rw [rankKey_length, rankKey_length])).mp heq

private theorem foldl_maxNat_ge (f : Stream → Nat) (acc : Nat) (xs : List Stream) :
    acc ≤ xs.foldl (fun a y => Nat.max a (f y)) acc ∧
    ∀ y ∈ xs, f y ≤ xs.foldl (fun a z => Nat.max a (f z)) acc := by
  induction xs generalizing acc with
  | nil => exact ⟨Nat.le_refl _, fun _ h => nomatch h⟩
  | cons z zs ih =>
    simp only [List.foldl_cons]
    obtain ⟨h1, h2⟩ := ih (Nat.max acc (f z))
    refine ⟨Nat.le_trans (Nat.le_max_left _ _) h1, fun y hy => ?_⟩
    cases hy with
    | head => exact Nat.le_trans (Nat.le_max_right _ _) h1
    | tail _ hm => exact h2 y hm

private theorem maxNat_ge (f : Stream → Nat) (xs : List Stream) (y : Stream) (hy : y ∈ xs) :
    f y ≤ maxNat f xs := by
  cases xs with
  | nil => cases hy
  | cons a as =>
    obtain ⟨h1, h2⟩ := foldl_maxNat_ge f (f a) as
    cases hy with
    | head => exact h1
    | tail _ hm => exact h2 y hm

private theorem maxNat_exists (f : Stream → Nat) (xs : List Stream) (hne : xs ≠ []) :
    ∃ m ∈ xs, f m = maxNat f xs := by
  cases xs with
  | nil => exact absurd rfl hne
  | cons x xt =>
    suffices ∀ (acc : Stream) (ys : List Stream),
        ∃ m, (m = acc ∨ m ∈ ys) ∧ f m = ys.foldl (fun a z => Nat.max a (f z)) (f acc) by
      obtain ⟨m, hm, heq⟩ := this x xt
      exact ⟨m, hm.elim (fun h => h ▸ List.Mem.head _) (List.Mem.tail _), heq⟩
    intro acc ys
    induction ys generalizing acc with
    | nil => exact ⟨acc, Or.inl rfl, rfl⟩
    | cons z zs ih =>
      simp only [List.foldl_cons]
      by_cases h : f acc ≤ f z
      · have hm : (f acc).max (f z) = f z := by simp only [Nat.max]; omega
        rw [hm]
        obtain ⟨m, hm, heq⟩ := ih z
        exact ⟨m, hm.elim (fun h => Or.inr (h ▸ List.Mem.head _)) (fun h => Or.inr (List.Mem.tail _ h)), heq⟩
      · have hm : (f acc).max (f z) = f acc := by simp only [Nat.max]; omega
        rw [hm]
        obtain ⟨m, hm, heq⟩ := ih acc
        exact ⟨m, hm.elim Or.inl (fun h => Or.inr (List.Mem.tail _ h)), heq⟩

private theorem foldl_minNat_le (f : Stream → Nat) (acc : Nat) (xs : List Stream) :
    xs.foldl (fun a y => Nat.min a (f y)) acc ≤ acc ∧
    ∀ y ∈ xs, xs.foldl (fun a z => Nat.min a (f z)) acc ≤ f y := by
  induction xs generalizing acc with
  | nil => exact ⟨Nat.le_refl _, fun _ h => nomatch h⟩
  | cons z zs ih =>
    simp only [List.foldl_cons]
    obtain ⟨h1, h2⟩ := ih (Nat.min acc (f z))
    refine ⟨Nat.le_trans h1 (Nat.min_le_left _ _), fun y hy => ?_⟩
    cases hy with
    | head => exact Nat.le_trans h1 (Nat.min_le_right _ _)
    | tail _ hm => exact h2 y hm

private theorem minNat_le (f : Stream → Nat) (xs : List Stream) (y : Stream) (hy : y ∈ xs) :
    minNat f xs ≤ f y := by
  cases xs with
  | nil => cases hy
  | cons a as =>
    obtain ⟨h1, h2⟩ := foldl_minNat_le f (f a) as
    cases hy with
    | head => exact h1
    | tail _ hm => exact h2 y hm

private theorem minNat_exists (f : Stream → Nat) (xs : List Stream) (hne : xs ≠ []) :
    ∃ m ∈ xs, f m = minNat f xs := by
  cases xs with
  | nil => exact absurd rfl hne
  | cons x xt =>
    suffices ∀ (acc : Stream) (ys : List Stream),
        ∃ m, (m = acc ∨ m ∈ ys) ∧ f m = ys.foldl (fun a z => Nat.min a (f z)) (f acc) by
      obtain ⟨m, hm, heq⟩ := this x xt
      exact ⟨m, hm.elim (fun h => h ▸ List.Mem.head _) (List.Mem.tail _), heq⟩
    intro acc ys
    induction ys generalizing acc with
    | nil => exact ⟨acc, Or.inl rfl, rfl⟩
    | cons z zs ih =>
      simp only [List.foldl_cons]
      by_cases h : f acc ≤ f z
      · have hm : (f acc).min (f z) = f acc := by simp only [Nat.min]; omega
        rw [hm]
        obtain ⟨m, hm, heq⟩ := ih acc
        exact ⟨m, hm.elim Or.inl (fun h => Or.inr (List.Mem.tail _ h)), heq⟩
      · have hm : (f acc).min (f z) = f z := by simp only [Nat.min]; omega
        rw [hm]
        obtain ⟨m, hm, heq⟩ := ih z
        exact ⟨m, hm.elim (fun h => Or.inr (h ▸ List.Mem.head _)) (fun h => Or.inr (List.Mem.tail _ h)), heq⟩

private theorem mem_keepIfAny_iff (p : Stream → Bool) (xs : List Stream) (s : Stream) :
    s ∈ keepIfAny p xs ↔ s ∈ xs ∧ ((∃ y ∈ xs, p y = true) → p s = true) := by
  unfold keepIfAny
  cases hempty : (xs.filter p).isEmpty with
  | true =>
    simp only [hempty, ite_true]
    have hnone : ∀ y ∈ xs, p y = false := by
      intro y hy
      cases hpy : p y with
      | false => rfl
      | true =>
        have hmem : y ∈ xs.filter p := List.mem_filter.mpr ⟨hy, hpy⟩
        cases hf : xs.filter p with
        | nil => rw [hf] at hmem; cases hmem
        | cons _ _ => rw [hf] at hempty; simp at hempty
    exact ⟨fun hs => ⟨hs, fun ⟨y, hy, hpy⟩ => by rw [hnone y hy] at hpy; cases hpy⟩, fun h => h.1⟩
  | false =>
    simp only [hempty, Bool.false_eq_true, ite_false, List.mem_filter]
    have hex : ∃ y ∈ xs, p y = true := by
      cases hf : xs.filter p with
      | nil => rw [hf] at hempty; simp at hempty
      | cons y _ =>
        have hmem : y ∈ xs.filter p := by rw [hf]; exact List.Mem.head _
        exact ⟨y, (List.mem_filter.mp hmem).1, (List.mem_filter.mp hmem).2⟩
    exact ⟨fun ⟨hs, hps⟩ => ⟨hs, fun _ => hps⟩, fun ⟨hs, himp⟩ => ⟨hs, himp hex⟩⟩

private theorem keepIfAny_ne_nil (p : Stream → Bool) (xs : List Stream) (hne : xs ≠ []) :
    keepIfAny p xs ≠ [] := by
  intro hnil
  cases xs with
  | nil => exact hne rfl
  | cons a as =>
    by_cases hex : ∃ y ∈ a :: as, p y = true
    · obtain ⟨y, hy, hpy⟩ := hex
      have hmem := (mem_keepIfAny_iff p (a :: as) y).mpr ⟨hy, fun _ => hpy⟩
      rw [hnil] at hmem; cases hmem
    · have hmem := (mem_keepIfAny_iff p (a :: as) a).mpr ⟨List.Mem.head _, fun h => absurd h hex⟩
      rw [hnil] at hmem; cases hmem

private theorem lexDesc_cons_gt {x y : Int} {xs ys : List Int} (h : y < x) :
    lexDesc (x :: xs) (y :: ys) = .lt := by
  simp [lexDesc, h]

private theorem lexDesc_cons_eq {x : Int} {xs ys : List Int} :
    lexDesc (x :: xs) (x :: ys) = lexDesc xs ys := by
  simp [lexDesc]

/-- Theorem 6 (`stages` characterizes exact `prefixKey` maximality with `langTier` before `limit`/`capTier`). -/
theorem stages_exact_prefix_max (cfg : Config) (xs : List Stream)
    (hus : ∃ u ∈ xs, isUsable cfg u = true) :
    (stages cfg xs ≠ []) ∧
    (∀ s ∈ stages cfg xs, s ∈ xs ∧ ∀ y ∈ xs, lexDesc (prefixKey cfg s) (prefixKey cfg y) ≠ .gt) ∧
    (∀ s ∈ xs, (∀ y ∈ xs, lexDesc (prefixKey cfg s) (prefixKey cfg y) ≠ .gt) → s ∈ stages cfg xs) := by
  let s1 := xs.filter (isUsable cfg)
  let s2 := keepIfAny (fun s => s.playable) s1
  let s3 :=
    let top := maxNat (fun s => s.langTier) s2
    s2.filter (fun s => s.langTier == top)
  let s4 :=
    if cfg.limit == 0 then s3
    else
      let within := s3.filter (fun s => s.res ≤ cfg.limit)
      if !within.isEmpty then within
      else
        let lo := minNat (fun s => s.res) s3
        s3.filter (fun s => s.res == lo)
  let s5 := keepIfAny (fun s => s.instant) s4
  let s6 :=
    if cfg.cap == 0 then s5
    else
      let top := maxNat (fun s => capTier cfg.cap s.rate s.rateEst) s5
      s5.filter (fun s => capTier cfg.cap s.rate s.rateEst == top)
  let s7 := keepIfAny (fun s => !s.multiEp) s6
  let s8 := if cfg.hasNamesake then keepIfAny (fun s => s.idConfirmed) s7 else s7

  have hs1_ne : s1 ≠ [] := by
    obtain ⟨u, hu, husu⟩ := hus
    intro hnil
    have hmem : u ∈ s1 := List.mem_filter.mpr ⟨hu, husu⟩
    rw [hnil] at hmem; cases hmem
  have hs2_ne : s2 ≠ [] := keepIfAny_ne_nil _ s1 hs1_ne
  have hs3_ne : s3 ≠ [] := by
    obtain ⟨m, hm, hmax⟩ := maxNat_exists (fun s => s.langTier) s2 hs2_ne
    intro hnil
    have hmem : m ∈ s3 := List.mem_filter.mpr ⟨hm, by simp [hmax]⟩
    rw [hnil] at hmem; cases hmem
  have hs4_ne : s4 ≠ [] := by
    dsimp only [s4]
    cases hlim0 : (cfg.limit == 0) with
    | true => simp [hs3_ne]
    | false =>
      simp only [Bool.false_eq_true, ite_false]
      cases hwin : !(s3.filter (fun s => s.res ≤ cfg.limit)).isEmpty with
      | true =>
        simp only [ite_true]
        intro hnil; rw [hnil] at hwin; simp at hwin
      | false =>
        simp only [Bool.false_eq_true, ite_false]
        obtain ⟨m, hm, hmin⟩ := minNat_exists (fun s => s.res) s3 hs3_ne
        intro hnil
        have hmem : m ∈ s3.filter (fun s => s.res == minNat (fun s => s.res) s3) :=
          List.mem_filter.mpr ⟨hm, by simp [hmin]⟩
        rw [hnil] at hmem; cases hmem
  have hs5_ne : s5 ≠ [] := keepIfAny_ne_nil _ s4 hs4_ne
  have hs6_ne : s6 ≠ [] := by
    dsimp only [s6]
    split
    · exact hs5_ne
    · obtain ⟨m, hm, hmax⟩ := maxNat_exists (fun s => capTier cfg.cap s.rate s.rateEst) s5 hs5_ne
      intro hnil
      have hmem : m ∈ s5.filter (fun s => capTier cfg.cap s.rate s.rateEst == maxNat (fun s => capTier cfg.cap s.rate s.rateEst) s5) :=
        List.mem_filter.mpr ⟨hm, by simp [hmax]⟩
      rw [hnil] at hmem; cases hmem
  have hs7_ne : s7 ≠ [] := keepIfAny_ne_nil _ s6 hs6_ne
  have hs8_ne : s8 ≠ [] := by
    dsimp only [s8]
    split
    · exact keepIfAny_ne_nil _ s7 hs7_ne
    · exact hs7_ne

  have h87 : ∀ s ∈ s8, s ∈ s7 := by
    intro s h; dsimp only [s8] at h; split at h
    · exact ((mem_keepIfAny_iff _ _ _).mp h).1
    · exact h
  have h76 : ∀ s ∈ s7, s ∈ s6 := fun s h => ((mem_keepIfAny_iff _ _ _).mp h).1
  have h65 : ∀ s ∈ s6, s ∈ s5 := by
    intro s h; dsimp only [s6] at h; split at h
    · exact h
    · exact (List.mem_filter.mp h).1
  have h54 : ∀ s ∈ s5, s ∈ s4 := fun s h => ((mem_keepIfAny_iff _ _ _).mp h).1
  have h43 : ∀ s ∈ s4, s ∈ s3 := by
    intro s h; dsimp only [s4] at h; split at h
    · exact h
    · split at h <;> exact (List.mem_filter.mp h).1
  have h32 : ∀ s ∈ s3, s ∈ s2 := fun s h => (List.mem_filter.mp h).1
  have h21 : ∀ s ∈ s2, s ∈ s1 := fun s h => ((mem_keepIfAny_iff _ _ _).mp h).1
  have h10 : ∀ s ∈ s1, s ∈ xs := fun s h => (List.mem_filter.mp h).1

  have hlim_step : ∀ s ∈ s4, ∀ y ∈ s3,
      lexDesc [(limitPair cfg s).1, (limitPair cfg s).2] [(limitPair cfg y).1, (limitPair cfg y).2] ≠ .gt ∧
      (limitPair cfg s = limitPair cfg y → y ∈ s4) := by
    intro s hs4 y hy3
    dsimp only [s4] at hs4 ⊢
    cases hlim0 : (cfg.limit == 0) with
    | true => simp [limitPair, hlim0, lexDesc, hy3]
    | false =>
      simp only [hlim0, Bool.false_eq_true, ite_false] at hs4 ⊢
      cases hwin : !(s3.filter (fun z => z.res ≤ cfg.limit)).isEmpty with
      | true =>
        simp only [hwin, ite_true, List.mem_filter] at hs4 ⊢
        have hsle : s.res ≤ cfg.limit := of_decide_eq_true hs4.2
        constructor
        · by_cases hyle : y.res ≤ cfg.limit
          · simp [limitPair, hlim0, hsle, hyle, lexDesc]
          · simp [limitPair, hlim0, hsle, hyle, lexDesc]
        · intro heq
          refine ⟨hy3, ?_⟩
          by_cases hyle : y.res ≤ cfg.limit
          · exact decide_eq_true hyle
          · simp [limitPair, hlim0, hsle, hyle] at heq
      | false =>
        simp only [hwin, Bool.false_eq_true, ite_false, List.mem_filter, beq_iff_eq] at hs4 ⊢
        have hnotle : ∀ z ∈ s3, ¬ (z.res ≤ cfg.limit) := by
          intro z hz hle
          have hmem : z ∈ s3.filter (fun w => w.res ≤ cfg.limit) := List.mem_filter.mpr ⟨hz, decide_eq_true hle⟩
          cases hf : s3.filter (fun w => w.res ≤ cfg.limit) with
          | nil => rw [hf] at hmem; cases hmem
          | cons _ _ => rw [hf] at hwin; simp at hwin
        have hs_gt := hnotle s hs4.1
        have hy_gt := hnotle y hy3
        have hs_le_y : s.res ≤ y.res := by rw [hs4.2]; exact minNat_le (fun z => z.res) s3 y hy3
        constructor
        · simp only [limitPair, hlim0, Bool.false_eq_true, ite_false, hs_gt, hy_gt, lexDesc]
          have hnot : ¬ (-(s.res : Int) < -(y.res : Int)) := by omega
          by_cases hlt : -(y.res : Int) < -(s.res : Int)
          · simp [hlt]
          · simp [hlt, hnot]
        · intro heq
          refine ⟨hy3, ?_⟩
          simp [limitPair, hlim0, hs_gt, hy_gt] at heq
          omega

  have hs8_max : ∀ s ∈ s8, ∀ y ∈ xs, lexDesc (prefixKey cfg s) (prefixKey cfg y) ≠ .gt := by
    intro s hs y hy
    have hs7 := h87 s hs
    have hs6 := h76 s hs7; have hs5 := h65 s hs6; have hs4 := h54 s hs5
    have hs3 := h43 s hs4; have hs2 := h32 s hs3; have hs1 := h21 s hs2
    have hsu : isUsable cfg s = true := (List.mem_filter.mp hs1).2
    unfold prefixKey
    -- Stage 1: usable
    by_cases hyu : isUsable cfg y = true
    · rw [hsu, hyu, lexDesc_cons_eq]
      have hy1 : y ∈ s1 := List.mem_filter.mpr ⟨hy, hyu⟩
      -- Stage 2: playable
      by_cases hplay : b2i y.playable < b2i s.playable
      · rw [lexDesc_cons_gt hplay]; decide
      · have hplay_eq : s.playable = y.playable := by
          cases hsp : s.playable <;> cases hyp : y.playable
          · rfl
          · have := ((mem_keepIfAny_iff _ _ _).mp hs2).2 ⟨y, hy1, hyp⟩; simp [hsp] at this
          · simp [hsp, hyp, b2i] at hplay
          · rfl
        rw [hplay_eq, lexDesc_cons_eq]
        have hy2 : y ∈ s2 := (mem_keepIfAny_iff _ _ _).mpr ⟨hy1, fun hex => by
          rw [← hplay_eq]; exact ((mem_keepIfAny_iff _ _ _).mp hs2).2 hex⟩
        -- Stage 3: langTier
        have hlang_ge : y.langTier ≤ s.langTier := by
          dsimp only [s3] at hs3
          simp only [List.mem_filter, beq_iff_eq] at hs3
          rw [hs3.2]; exact maxNat_ge (fun z => z.langTier) s2 y hy2
        by_cases hlang_lt : (y.langTier : Int) < (s.langTier : Int)
        · rw [lexDesc_cons_gt hlang_lt]; decide
        · have hlang_eq : s.langTier = y.langTier := by omega
          rw [hlang_eq, lexDesc_cons_eq]
          have hy3 : y ∈ s3 := by
            dsimp only [s3] at hs3 ⊢
            simp only [List.mem_filter, beq_iff_eq] at hs3 ⊢
            exact ⟨hy2, by rw [← hlang_eq, hs3.2]⟩
          -- Stage 4: limitPair
          obtain ⟨hlim_ge, hlim_mem⟩ := hlim_step s hs4 y hy3
          by_cases hlim_lt : lexDesc [(limitPair cfg s).1, (limitPair cfg s).2] [(limitPair cfg y).1, (limitPair cfg y).2] = .lt
          · have happ := lexDesc_append [(limitPair cfg s).1, (limitPair cfg s).2] [(limitPair cfg y).1, (limitPair cfg y).2]
              [b2i s.instant, (capTier cfg.cap s.rate s.rateEst : Int), b2i (!s.multiEp), idTier cfg s]
              [b2i y.instant, (capTier cfg.cap y.rate y.rateEst : Int), b2i (!y.multiEp), idTier cfg y] rfl
            simp only [List.cons_append, List.nil_append, hlim_lt] at happ
            rw [happ]; decide
          · have hlim_eq_ord : lexDesc [(limitPair cfg s).1, (limitPair cfg s).2] [(limitPair cfg y).1, (limitPair cfg y).2] = .eq := by
              cases h : lexDesc [(limitPair cfg s).1, (limitPair cfg s).2] [(limitPair cfg y).1, (limitPair cfg y).2] with
              | eq => rfl
              | lt => exact absurd h hlim_lt
              | gt => exact absurd h hlim_ge
            have hlim_eq : limitPair cfg s = limitPair cfg y := by
              have hl := (lexDesc_eq_iff [(limitPair cfg s).1, (limitPair cfg s).2] [(limitPair cfg y).1, (limitPair cfg y).2] rfl).mp hlim_eq_ord
              cases hls : limitPair cfg s; cases hly : limitPair cfg y
              rw [hls, hly] at hl
              simp only [List.cons.injEq] at hl
              simp [hl.1, hl.2.1]
            rw [hlim_eq, lexDesc_cons_eq, lexDesc_cons_eq]
            have hy4 : y ∈ s4 := hlim_mem hlim_eq
            -- Stage 5: instant
            by_cases hinst : b2i y.instant < b2i s.instant
            · rw [lexDesc_cons_gt hinst]; decide
            · have hinst_eq : s.instant = y.instant := by
                cases hsi : s.instant <;> cases hyi : y.instant
                · rfl
                · have := ((mem_keepIfAny_iff _ _ _).mp hs5).2 ⟨y, hy4, hyi⟩; simp [hsi] at this
                · simp [hsi, hyi, b2i] at hinst
                · rfl
              rw [hinst_eq, lexDesc_cons_eq]
              have hy5 : y ∈ s5 := (mem_keepIfAny_iff _ _ _).mpr ⟨hy4, fun hex => by
                rw [← hinst_eq]; exact ((mem_keepIfAny_iff _ _ _).mp hs5).2 hex⟩
              -- Stage 6: capTier
              have hcap_ge : capTier cfg.cap y.rate y.rateEst ≤ capTier cfg.cap s.rate s.rateEst := by
                cases hcap0 : (cfg.cap == 0) with
                | true => simp [capTier, hcap0]
                | false =>
                  dsimp only [s6] at hs6
                  simp only [hcap0, Bool.false_eq_true, ite_false, List.mem_filter, beq_iff_eq] at hs6
                  rw [hs6.2]; exact maxNat_ge (fun z => capTier cfg.cap z.rate z.rateEst) s5 y hy5
              by_cases hcap_lt : (capTier cfg.cap y.rate y.rateEst : Int) < (capTier cfg.cap s.rate s.rateEst : Int)
              · rw [lexDesc_cons_gt hcap_lt]; decide
              · have hcap_eq : capTier cfg.cap s.rate s.rateEst = capTier cfg.cap y.rate y.rateEst := by omega
                rw [hcap_eq, lexDesc_cons_eq]
                have hy6 : y ∈ s6 := by
                  dsimp only [s6] at hs6 ⊢
                  cases hcap0 : (cfg.cap == 0) with
                  | true => simp [hy5]
                  | false =>
                    simp only [hcap0, Bool.false_eq_true, ite_false, List.mem_filter, beq_iff_eq] at hs6 ⊢
                    exact ⟨hy5, by rw [← hcap_eq, hs6.2]⟩
                -- Stage 7: !multiEp
                by_cases hmult : b2i (!y.multiEp) < b2i (!s.multiEp)
                · rw [lexDesc_cons_gt hmult]; decide
                · have hmult_eq : s.multiEp = y.multiEp := by
                    cases hsm : s.multiEp <;> cases hym : y.multiEp
                    · rfl
                    · simp [hsm, hym, b2i] at hmult
                    · have := ((mem_keepIfAny_iff _ _ _).mp hs7).2 ⟨y, hy6, by simp [hym]⟩
                      simp [hsm] at this
                    · rfl
                  rw [hmult_eq, lexDesc_cons_eq]
                  have hy7 : y ∈ s7 := (mem_keepIfAny_iff _ _ _).mpr ⟨hy6, fun hex => by
                    rw [← hmult_eq]; exact ((mem_keepIfAny_iff _ _ _).mp hs7).2 hex⟩
                  -- Stage 8: idTier (when cfg.hasNamesake)
                  cases hns : cfg.hasNamesake with
                  | false => simp [idTier, hns, lexDesc]
                  | true =>
                    dsimp only [s8] at hs
                    simp only [hns, ite_true] at hs
                    cases hsi : s.idConfirmed <;> cases hyi : y.idConfirmed
                    · simp [idTier, hns, hsi, hyi, lexDesc]
                    · have := ((mem_keepIfAny_iff _ _ _).mp hs).2 ⟨y, hy7, hyi⟩
                      simp [hsi] at this
                    · simp [idTier, hns, hsi, hyi, b2i, lexDesc]
                    · simp [idTier, hns, hsi, hyi, lexDesc]
    · have hyuf : isUsable cfg y = false := by cases h : isUsable cfg y <;> simp_all
      rw [hsu, hyuf]; simp [b2i, lexDesc]

  have hmax_in_s8 : ∀ s ∈ xs, (∀ y ∈ xs, lexDesc (prefixKey cfg s) (prefixKey cfg y) ≠ .gt) → s ∈ s8 := by
    intro s hs hmax
    cases hs8c : s8 with
    | nil => exact absurd hs8c hs8_ne
    | cons w ws =>
      have hw : w ∈ s8 := by rw [hs8c]; exact List.Mem.head _
      have hw7 := h87 w hw
      have hw_xs : w ∈ xs := h10 w (h21 w (h32 w (h43 w (h54 w (h65 w (h76 w hw7))))))
      have hsw := hmax w hw_xs
      have hws := hs8_max w hw s hs
      have heq_ord : lexDesc (prefixKey cfg s) (prefixKey cfg w) = .eq := by
        cases h : lexDesc (prefixKey cfg s) (prefixKey cfg w) with
        | eq => rfl
        | gt => exact absurd h hsw
        | lt =>
          have hrev := lexDesc_antisymm (prefixKey cfg w) (prefixKey cfg s) (by rw [prefixKey_length, prefixKey_length])
          rw [h] at hrev; exact absurd hrev hws
      have hp_eq := (lexDesc_eq_iff _ _ (by rw [prefixKey_length, prefixKey_length])).mp heq_ord
      simp only [prefixKey, List.cons.injEq] at hp_eq
      obtain ⟨hu_eq, hp_eq2, hlang_eq, hl1_eq, hl2_eq, hi_eq, hc_eq, hm_eq, hid_eq⟩ := hp_eq
      have hu := b2i_inj hu_eq
      have hp := b2i_inj hp_eq2
      have hlang : s.langTier = w.langTier := by omega
      have hi := b2i_inj hi_eq
      have hc : capTier cfg.cap s.rate s.rateEst = capTier cfg.cap w.rate w.rateEst := by omega
      have hm := b2i_inj hm_eq
      have hw6 := h76 w hw7; have hw5 := h65 w hw6; have hw4 := h54 w hw5
      have hw3 := h43 w hw4; have hw2 := h32 w hw3; have hw1 := h21 w hw2
      have hs1 : s ∈ s1 := List.mem_filter.mpr ⟨hs, by rw [hu]; exact (List.mem_filter.mp hw1).2⟩
      have hs2 : s ∈ s2 := (mem_keepIfAny_iff _ _ _).mpr ⟨hs1, fun hex => by rw [hp]; exact ((mem_keepIfAny_iff _ _ _).mp hw2).2 hex⟩
      have hs3 : s ∈ s3 := by
        dsimp only [s3] at hw3 ⊢
        simp only [List.mem_filter, beq_iff_eq] at hw3 ⊢
        exact ⟨hs2, by rw [hlang, hw3.2]⟩
      have hlim_eq : limitPair cfg w = limitPair cfg s := by
        cases hlw : limitPair cfg w; cases hls : limitPair cfg s
        rw [hlw, hls] at hl1_eq hl2_eq
        exact Prod.ext hl1_eq.symm hl2_eq.symm
      have hs4 : s ∈ s4 := (hlim_step w hw4 s hs3).2 hlim_eq
      have hs5 : s ∈ s5 := (mem_keepIfAny_iff _ _ _).mpr ⟨hs4, fun hex => by rw [hi]; exact ((mem_keepIfAny_iff _ _ _).mp hw5).2 hex⟩
      have hs6 : s ∈ s6 := by
        dsimp only [s6] at hw6 ⊢
        cases hcap0 : (cfg.cap == 0) with
        | true => simp [hs5]
        | false =>
          simp only [hcap0, Bool.false_eq_true, ite_false, List.mem_filter, beq_iff_eq] at hw6 ⊢
          exact ⟨hs5, by rw [hc, hw6.2]⟩
      have hs7 : s ∈ s7 :=
        (mem_keepIfAny_iff (fun s => !s.multiEp) s6 s).mpr ⟨hs6, fun hex => by rw [hm]; exact ((mem_keepIfAny_iff (fun s => !s.multiEp) s6 w).mp hw7).2 hex⟩
      rw [← hs8c]
      dsimp only [s8] at hw ⊢
      cases hns : cfg.hasNamesake with
      | false => simp [hs7]
      | true =>
        simp only [hns, ite_true] at hw ⊢
        have hid_b : s.idConfirmed = w.idConfirmed := by
          unfold idTier at hid_eq
          simp only [hns, ite_true] at hid_eq
          exact b2i_inj hid_eq.1
        exact (mem_keepIfAny_iff (fun s => s.idConfirmed) s7 s).mpr ⟨hs7, fun hex => by rw [hid_b]; exact ((mem_keepIfAny_iff (fun s => s.idConfirmed) s7 w).mp hw).2 hex⟩

  exact ⟨hs8_ne, fun s hs => ⟨h10 s (h21 s (h32 s (h43 s (h54 s (h65 s (h76 s (h87 s hs))))))), hs8_max s hs⟩, hmax_in_s8⟩

theorem stages_on_subset_eq (cfg : Config) (xs sub : List Stream)
    (hus : ∃ u ∈ xs, isUsable cfg u = true)
    (hne : sub ≠ [])
    (hsub : ∀ s ∈ sub, s ∈ stages cfg xs) :
    ∀ s, s ∈ stages cfg sub ↔ s ∈ sub := by
  obtain ⟨_, hmax, _⟩ := stages_exact_prefix_max cfg xs hus
  have hus_sub : ∃ u ∈ sub, isUsable cfg u = true := by
    cases sub with
    | nil => exact absurd rfl hne
    | cons u _ =>
      have hu_st := hsub u (List.Mem.head _)
      obtain ⟨w, hw, hwu⟩ := hus
      have hge := (hmax u hu_st).2 w hw
      refine ⟨u, List.Mem.head _, ?_⟩
      cases hu : isUsable cfg u with
      | true => rfl
      | false => simp [prefixKey, hu, hwu, b2i, lexDesc] at hge
  obtain ⟨_, hsub_in, hsub_max⟩ := stages_exact_prefix_max cfg sub hus_sub
  intro s
  exact ⟨fun h => (hsub_in s h).1, fun hs => hsub_max s hs (fun y hy => (hmax s (hsub s hs)).2 y (hmax y (hsub y hy)).1)⟩

/-- Theorem 7 (MAIN PARITY THEOREM: `bestMatch` ≡ `justPressPlay`). -/
theorem bestMatch_eq_justPressPlay_rankKey (cfg : Config) (xs : List Stream)
    (hus : ∃ u ∈ xs, isUsable cfg u = true) :
    ∃ a b, bestMatch cfg xs = some a ∧ justPressPlay cfg xs = some b ∧
      rankKey cfg a = rankKey cfg b := by
  obtain ⟨hst_ne, hst_max, hst_in⟩ := stages_exact_prefix_max cfg xs hus
  unfold bestMatch justPressPlay applyPrefer
  cases hmine : ((stages cfg xs).filter (fun s => s.preferred)).isEmpty with
  | true =>
    simp only [hmine, ite_true]
    cases hxs : xs with
    | nil => obtain ⟨u, hu, _⟩ := hus; rw [hxs] at hu; cases hu
    | cons x xtl =>
      rw [hxs] at hst_ne hst_max hst_in
      cases hst : stages cfg (x :: xtl) with
      | nil => exact absurd hst hst_ne
      | cons e etl =>
        refine ⟨pickFold cfg x xtl, pickFold cfg e etl, rfl, rfl, ?_⟩
        have ha_mem := bestOf_mem cfg (x :: xtl) _ rfl
        have ha_ge := bestOf_ge_all cfg (x :: xtl) _ rfl
        have hb_mem_st : pickFold cfg e etl ∈ stages cfg (x :: xtl) := by
          rw [hst]; exact bestOf_mem cfg (e :: etl) _ rfl
        have hb_mem_xs := (hst_max _ hb_mem_st).1
        have ha_in_st : pickFold cfg x xtl ∈ stages cfg (x :: xtl) :=
          hst_in _ ha_mem (fun y hy hgt => ha_ge y hy (by
            unfold compareStream rankKey
            rw [lexDesc_append _ _ _ _ (by rw [prefixKey_length, prefixKey_length]), hgt]))
        rw [hst] at ha_in_st
        have hb_ge_a := bestOf_ge_all cfg (e :: etl) _ rfl _ ha_in_st
        have ha_ge_b := ha_ge _ hb_mem_xs
        have heq : compareStream cfg (pickFold cfg x xtl) (pickFold cfg e etl) = .eq := by
          cases h : compareStream cfg (pickFold cfg x xtl) (pickFold cfg e etl) with
          | eq => rfl
          | gt => exact absurd h ha_ge_b
          | lt =>
            have hrev := compareStream_antisymm cfg (pickFold cfg e etl) (pickFold cfg x xtl)
            rw [h] at hrev; exact absurd hrev hb_ge_a
        exact (lexDesc_eq_iff _ _ (by rw [rankKey_length, rankKey_length])).mp heq
  | false =>
    simp only [hmine, Bool.false_eq_true, ite_false]
    have hmine_ne : (stages cfg xs).filter (fun s => s.preferred) ≠ [] := by
      intro hnil; rw [hnil] at hmine; simp at hmine
    have hsame := stages_on_subset_eq cfg xs ((stages cfg xs).filter (fun s => s.preferred))
      hus hmine_ne (fun s hs => (List.mem_filter.mp hs).1)
    cases hm : (stages cfg xs).filter (fun s => s.preferred) with
    | nil => exact absurd hm hmine_ne
    | cons m mtl =>
      have hst_mine_ne : stages cfg (m :: mtl) ≠ [] := by
        intro hnil
        have h1 : m ∈ stages cfg (m :: mtl) := by
          have := (hsame m).mpr (by rw [hm]; exact List.Mem.head _)
          rwa [hm] at this
        rw [hnil] at h1; cases h1
      cases hsm : stages cfg (m :: mtl) with
      | nil => exact absurd hsm hst_mine_ne
      | cons k ktl =>
        refine ⟨pickFold cfg m mtl, pickFold cfg k ktl, rfl, rfl, ?_⟩
        apply bestOf_rankKey_perm_invariant cfg (m :: mtl) (k :: ktl) _ _ rfl rfl
        intro s
        have hs := (hsame s).symm
        rw [hm, hsm] at hs
        exact hs

/-- Theorem 8 (Final pick obeys BOTH desired-language AND single-episode invariants). -/
theorem final_pick_is_desired_lang_and_single_ep (cfg : Config) (xs : List Stream)
    (hus : ∃ u ∈ xs, isUsable cfg u = true)
    (hgood : ∃ s ∈ stages cfg xs, s.langTier ≥ 1 ∧ s.multiEp = false) :
    ∀ a, (bestMatch cfg xs = some a ∨ justPressPlay cfg xs = some a) →
      a.langTier ≥ 1 ∧ a.multiEp = false := by
  obtain ⟨_, hst_max, hst_in⟩ := stages_exact_prefix_max cfg xs hus
  have hall_good : ∀ s ∈ stages cfg xs, s.langTier ≥ 1 ∧ s.multiEp = false := by
    intro s hs
    obtain ⟨w, hw, hwl, hwm⟩ := hgood
    have hge := (hst_max s hs).2 w (hst_max w hw).1
    have hle := (hst_max w hw).2 s (hst_max s hs).1
    have heq_ord : lexDesc (prefixKey cfg s) (prefixKey cfg w) = .eq := by
      cases h : lexDesc (prefixKey cfg s) (prefixKey cfg w) with
      | eq => rfl
      | gt => exact absurd h hge
      | lt =>
        have hrev := lexDesc_antisymm (prefixKey cfg w) (prefixKey cfg s) (by rw [prefixKey_length, prefixKey_length])
        rw [h] at hrev; exact absurd hrev hle
    have hp := (lexDesc_eq_iff _ _ (by rw [prefixKey_length, prefixKey_length])).mp heq_ord
    simp only [prefixKey, List.cons.injEq] at hp
    have hlang : s.langTier = w.langTier := by omega
    have hm_eq := b2i_inj hp.2.2.2.2.2.2.2.1
    refine ⟨by omega, ?_⟩
    cases hsm : s.multiEp <;> simp [hsm, hwm] at hm_eq ⊢
  intro a hpick
  rcases hpick with hbm | hjpp
  · unfold bestMatch at hbm
    cases hmine : ((stages cfg xs).filter (fun s => s.preferred)).isEmpty with
    | true =>
      simp only [hmine, ite_true] at hbm
      have ha_mem := bestOf_mem cfg xs a hbm
      have ha_ge := bestOf_ge_all cfg xs a hbm
      have ha_in_st := hst_in a ha_mem (fun y hy hgt => ha_ge y hy (by
        unfold compareStream rankKey
        rw [lexDesc_append _ _ _ _ (by rw [prefixKey_length, prefixKey_length]), hgt]))
      exact hall_good a ha_in_st
    | false =>
      simp only [hmine, Bool.false_eq_true, ite_false] at hbm
      exact hall_good a (List.mem_filter.mp (bestOf_mem cfg _ a hbm)).1
  · unfold justPressPlay applyPrefer at hjpp
    cases hmine : ((stages cfg xs).filter (fun s => s.preferred)).isEmpty with
    | true =>
      simp only [hmine, ite_true] at hjpp
      exact hall_good a (bestOf_mem cfg _ a hjpp)
    | false =>
      simp only [hmine, Bool.false_eq_true, ite_false] at hjpp
      have hmine_ne : (stages cfg xs).filter (fun s => s.preferred) ≠ [] := by
        intro h; rw [h] at hmine; simp at hmine
      have hsame := stages_on_subset_eq cfg xs _ hus hmine_ne (fun s hs => (List.mem_filter.mp hs).1)
      have ha_in_mine := (hsame a).mp (bestOf_mem cfg _ a hjpp)
      exact hall_good a (List.mem_filter.mp ha_in_mine).1

/-! ## Section 4: Remembered choices (REV 144: `quickPlay.memory`, `streamChoice.choose`, last time's stream)

The owner's beta played 720p for every series after one 720p choice in another: "For each series" fell back to the
last choice made anywhere, and a remembered release or resolution won over Best match whatever its quality. Here a
remembered choice belongs to its own series, lasts 30 days, and may only choose among streams that tie Best match on
every step up to and including resolution (`headKey`): below that (HDR kind, source, size...) it still decides. -/

/-- A remembered choice, as `quickPlay.memory` keeps it: when it was saved (ms since the epoch; 0 = no date, from
    before REV 144). -/
structure MemEntry where
  savedAt : Nat
  deriving Repr, DecidableEq

/-- Remembered choices last 30 days. -/
def memoryTtlMs : Nat := 30 * 86400000

/-- A dated entry no older than the TTL. -/
def fresh (now : Nat) (e : MemEntry) : Bool :=
  decide (0 < e.savedAt) && decide (now - e.savedAt ≤ memoryTtlMs)

/-- `quickPlay.memory(id)`: "For each series" ([everywhere] false) reads only that series' own entry, "Everywhere"
    the last choice made anywhere; either only while fresh. -/
def memoryFor (everywhere : Bool) (series : Nat → Option MemEntry) (global : Option MemEntry) (id now : Nat) :
    Option MemEntry :=
  match (if everywhere then global else series id) with
  | some e => if fresh now e then some e else none
  | none => none

/-- "For each series" never reads another series' choice, nor the last one made anywhere. -/
theorem series_memory_is_own (series : Nat → Option MemEntry) (global : Option MemEntry) (id now : Nat) (e : MemEntry)
    (h : memoryFor false series global id now = some e) :
    series id = some e ∧ 0 < e.savedAt ∧ now - e.savedAt ≤ memoryTtlMs := by
  unfold memoryFor at h
  simp only [Bool.false_eq_true, ite_false] at h
  cases hs : series id with
  | none => simp [hs] at h
  | some x =>
    simp only [hs] at h
    by_cases hf : fresh now x = true
    · simp only [hf, ite_true, Option.some.injEq] at h
      subst h
      simp only [fresh, Bool.and_eq_true, decide_eq_true_eq] at hf
      exact ⟨rfl, hf.1, hf.2⟩
    · simp [hf] at h

/-- A series with no choice of its own has none, whatever was chosen elsewhere. -/
theorem no_memory_without_own_entry (series : Nat → Option MemEntry) (global : Option MemEntry) (id now : Nat)
    (h : series id = none) : memoryFor false series global id now = none := by
  simp [memoryFor, h]

/-- A choice older than 30 days, or with no date, is forgotten. -/
theorem old_memory_forgotten (e : MemEntry) (now : Nat) (h : memoryTtlMs < now - e.savedAt ∨ e.savedAt = 0) :
    fresh now e = false := by
  unfold fresh
  rcases h with h | h
  · have : ¬ (now - e.savedAt ≤ memoryTtlMs) := by omega
    simp [this]
  · simp [h]

/-- The streams a memory may pick: the first rung of [ladder] with any streams that tie [top] on `headKey`
    (`choose`'s ladder, in its order: the same file by info hash, then by name, the same release, the same binge group,
    the same provider and resolution, the same resolution; on a fresh start, the stream that last played this
    episode. A language heard last time isn't a rung: it narrows the list first, `heardPool`). -/
def ladderHits (cfg : Config) (pool : List Stream) (top : Stream) : List (Stream → Bool) → List Stream
  | [] => []
  | p :: ps =>
    let h := pool.filter (fun s => p s && headKey cfg s == headKey cfg top)
    if h.isEmpty then ladderHits cfg pool top ps else h

/-- `streamChoice.choose` with a memory: Just press Play's own pick ([top]), unless a rung of the ladder has streams
    tied with it on `headKey`, then the best of those. [ask]: "If my usual stream is missing: Show me the list" with
    the usual quality not listed at all: no pick (the list opens). -/
def memoryPick (cfg : Config) (xs : List Stream) (ladder : List (Stream → Bool)) (ask : Bool) : Option Stream :=
  match justPressPlay cfg xs with
  | none => none
  | some top =>
    match bestOf cfg (ladderHits cfg (stages cfg (applyPrefer cfg xs)) top ladder) with
    | some h => some h
    | none => if ask then none else some top

theorem ladderHits_mem (cfg : Config) (pool : List Stream) (top : Stream) :
    ∀ (ladder : List (Stream → Bool)) (s : Stream), s ∈ ladderHits cfg pool top ladder →
      s ∈ pool ∧ headKey cfg s = headKey cfg top
  | [], s, h => by simp [ladderHits] at h
  | p :: ps, s, h => by
    simp only [ladderHits] at h
    split at h
    · exact ladderHits_mem cfg pool top ps s h
    · have hm := List.mem_filter.mp h
      simp only [Bool.and_eq_true, beq_iff_eq] at hm
      exact ⟨hm.1, hm.2.2⟩

/-- Theorem 9 (a remembered choice never lowers quality): whatever is remembered, the pick ties Just press Play's
    own on every eligibility step, `lesser` and the target/resolution steps, and is one Play may choose from. -/
theorem memory_pick_ties_top (cfg : Config) (xs : List Stream) (ladder : List (Stream → Bool)) (ask : Bool)
    (top a : Stream) (htop : justPressPlay cfg xs = some top) (h : memoryPick cfg xs ladder ask = some a) :
    headKey cfg a = headKey cfg top ∧ a ∈ stages cfg (applyPrefer cfg xs) := by
  unfold memoryPick at h
  rw [htop] at h
  simp only at h
  cases hb : bestOf cfg (ladderHits cfg (stages cfg (applyPrefer cfg xs)) top ladder) with
  | some b =>
    rw [hb] at h
    simp only [Option.some.injEq] at h
    subst h
    have := ladderHits_mem cfg _ top ladder _ (bestOf_mem cfg _ _ hb)
    exact ⟨this.2, this.1⟩
  | none =>
    rw [hb] at h
    cases ask with
    | true => simp at h
    | false =>
      simp only [Bool.false_eq_true, ite_false, Option.some.injEq] at h
      subst h
      unfold justPressPlay at htop
      exact ⟨rfl, bestOf_mem cfg _ _ htop⟩

/-- Equal target steps mean the same resolution (with or without a target). -/
theorem target_steps_res (t a b : Nat) (hd : targetDist t a = targetDist t b) : a = b := by
  unfold targetDist at hd
  by_cases ht : t = 0
  · simp [ht] at hd; omega
  · have htb : (t != 0) = true := by simp [ht]
    by_cases ha : t < a <;> by_cases hb : t < b <;> simp [htb, ha, hb] at hd <;> omega

theorem headKey_parts (cfg : Config) (a b : Stream) (h : headKey cfg a = headKey cfg b) :
    prefixKey cfg a = prefixKey cfg b ∧ a.lesser = b.lesser ∧ a.res = b.res := by
  unfold headKey at h
  obtain ⟨hp, hs⟩ := List.append_inj h (by rw [prefixKey_length, prefixKey_length])
  simp only [List.cons.injEq] at hs
  refine ⟨hp, ?_, target_steps_res cfg.target a.res b.res hs.2.2.1⟩
  have := b2i_inj hs.1
  cases ha : a.lesser <;> cases hb : b.lesser <;> simp_all

theorem headKey_of_rankKey (cfg : Config) (a b : Stream) (h : rankKey cfg a = rankKey cfg b) :
    headKey cfg a = headKey cfg b := by
  unfold rankKey at h
  obtain ⟨hp, hs⟩ := List.append_inj h (by rw [prefixKey_length, prefixKey_length])
  simp only [suffixKey, List.cons.injEq] at hs
  unfold headKey
  rw [hp, hs.1, hs.2.1, hs.2.2.1, hs.2.2.2.1, hs.2.2.2.2.1]

/-- Theorem 10 (the remembered pick is as good as Best match): with any usable stream listed, whenever a memory
    picks, Best match exists and the pick ties it on `headKey`, so it has the same resolution. -/
theorem memory_pick_ties_best_match (cfg : Config) (xs : List Stream) (ladder : List (Stream → Bool)) (ask : Bool)
    (a : Stream) (hus : ∃ u ∈ xs, isUsable cfg u = true) (h : memoryPick cfg xs ladder ask = some a) :
    ∃ b, bestMatch cfg xs = some b ∧ headKey cfg a = headKey cfg b ∧ a.res = b.res := by
  obtain ⟨bm, jp, hbm, hjp, hk⟩ := bestMatch_eq_justPressPlay_rankKey cfg xs hus
  have ht := (memory_pick_ties_top cfg xs ladder ask jp a hjp h).1
  have hh : headKey cfg a = headKey cfg bm := by rw [ht, headKey_of_rankKey cfg jp bm hk.symm]
  exact ⟨bm, hbm, hh, (headKey_parts cfg a bm hh).2.2⟩

/-- Theorem 11 (memory keeps the language and one-episode guarantees of Theorem 8). -/
theorem memory_pick_lang_single_ep (cfg : Config) (xs : List Stream) (ladder : List (Stream → Bool)) (ask : Bool)
    (a : Stream) (hus : ∃ u ∈ xs, isUsable cfg u = true)
    (hgood : ∃ s ∈ stages cfg xs, s.langTier ≥ 1 ∧ s.multiEp = false)
    (h : memoryPick cfg xs ladder ask = some a) : a.langTier ≥ 1 ∧ a.multiEp = false := by
  obtain ⟨_, jp, _, hjp, _⟩ := bestMatch_eq_justPressPlay_rankKey cfg xs hus
  have htop := final_pick_is_desired_lang_and_single_ep cfg xs hus hgood jp (Or.inr hjp)
  have hp := (headKey_parts cfg a jp (memory_pick_ties_top cfg xs ladder ask jp a hjp h).1).1
  simp only [prefixKey, List.cons.injEq] at hp
  have hl : a.langTier = jp.langTier := by omega
  have hm := b2i_inj hp.2.2.2.2.2.2.2.1
  refine ⟨by omega, ?_⟩
  cases ham : a.multiEp <;> cases hjm : jp.multiEp <;> simp_all

/-- [l] holds only streams of [xs]. -/
def Within (xs l : List Stream) : Prop := ∀ s, s ∈ l → s ∈ xs

theorem within_filter (xs l : List Stream) (p : Stream → Bool) (h : Within xs l) : Within xs (l.filter p) :=
  fun s hs => h s (List.mem_filter.mp hs).1

theorem within_keep (xs l : List Stream) (p : Stream → Bool) (h : Within xs l) : Within xs (keepIfAny p l) := by
  intro s hs
  simp only [keepIfAny] at hs
  split at hs
  · exact h s hs
  · exact h s (List.mem_filter.mp hs).1

theorem within_ite (xs a b : List Stream) (c : Prop) [Decidable c] (ha : Within xs a) (hb : Within xs b) :
    Within xs (if c then a else b) := by
  split
  · exact ha
  · exact hb

/-- Every stage only keeps streams it was given. -/
theorem stages_sub (cfg : Config) (xs : List Stream) (s : Stream) (h : s ∈ stages cfg xs) : s ∈ xs := by
  have hw : Within xs (stages cfg xs) := by
    dsimp only [stages]
    repeat (first | exact fun _ h => h | apply within_keep | apply within_filter | apply within_ite)
  exact hw s h

theorem applyPrefer_sub (cfg : Config) (xs : List Stream) (s : Stream) (h : s ∈ applyPrefer cfg xs) : s ∈ xs := by
  have hw : Within xs (applyPrefer cfg xs) := by
    dsimp only [applyPrefer]
    exact within_ite _ _ _ _ (fun _ h => h) (within_filter _ _ _ (fun t ht => stages_sub cfg xs t ht))
  exact hw s h

/-- A memory naming a language heard last time (`choose`'s `langHits`): the streams in it, when one of them is usable,
    playable here and within the bitrate limit (`heardOk`), else all: the language never trades a stream this device
    plays within the limit for one it can't (`memory_pick_heard_playable`). "Not listed" passes the language tier like a wanted language, so a 4K stream of no stated language would
    otherwise take the place of the Italian 1080p the viewer chose: the language comes before the resolution. -/
def heardOk (cfg : Config) (heard : Stream → Bool) (s : Stream) : Bool :=
  heard s && isUsable cfg s && s.playable && capTier cfg.cap s.rate s.rateEst == 2

def heardPool (cfg : Config) (heard : Stream → Bool) (xs : List Stream) : List Stream :=
  if xs.any (heardOk cfg heard) then xs.filter heard else xs

/-- Theorem 11b (the remembered language is kept): with a stream in the heard language listed, the memory's pick is
    in it, and ties Just press Play's own pick among those streams on `headKey` (so never a lower quality there). -/
theorem memory_pick_heard (cfg : Config) (heard : Stream → Bool) (xs : List Stream)
    (ladder : List (Stream → Bool)) (ask : Bool) (top a : Stream)
    (hany : xs.any (heardOk cfg heard) = true)
    (htop : justPressPlay cfg (heardPool cfg heard xs) = some top)
    (h : memoryPick cfg (heardPool cfg heard xs) ladder ask = some a) :
    heard a = true ∧ headKey cfg a = headKey cfg top := by
  have ⟨hk, hm⟩ := memory_pick_ties_top cfg (heardPool cfg heard xs) ladder ask top a htop h
  have hx := applyPrefer_sub cfg _ a (stages_sub cfg _ a hm)
  simp only [heardPool, hany, ite_true] at hx
  exact ⟨(List.mem_filter.mp hx).2, hk⟩

/-- With a usable, playable stream listed, every stream `stages` keeps is usable and playable. -/
theorem stages_usable_playable (cfg : Config) (xs : List Stream) (w : Stream) (hw : w ∈ xs)
    (hwu : isUsable cfg w = true) (hwp : w.playable = true) :
    ∀ s ∈ stages cfg xs, isUsable cfg s = true ∧ s.playable = true := by
  obtain ⟨_, hmax, _⟩ := stages_exact_prefix_max cfg xs ⟨w, hw, hwu⟩
  intro s hs
  have hne := (hmax s hs).2 w hw
  cases hsu : isUsable cfg s with
  | false => exact absurd (by simp [prefixKey, lexDesc, b2i, hsu, hwu]) hne
  | true =>
    cases hsp : s.playable with
    | false => exact absurd (by simp [prefixKey, lexDesc, b2i, hsu, hwu, hsp, hwp]) hne
    | true => exact ⟨rfl, rfl⟩

/-- (REV 229) Casting: with a usable stream listed that this device decodes and whose sound isn't DTS or TrueHD, Just
    press Play's pick isn't DTS or TrueHD either. [snd], [device]: each stream's sound and what this device decodes. -/
theorem cast_pick_is_heard (cfg : Config) (xs : List Stream) (snd : Stream → Sound) (device : Stream → Bool)
    (hplay : ∀ s ∈ xs, s.playable = playableOn true (device s) (snd s))
    (w a : Stream) (hw : w ∈ xs) (hwu : isUsable cfg w = true) (hwd : device w = true) (hws : snd w ≠ .dts)
    (h : bestOf cfg (stages cfg xs) = some a) : snd a ≠ .dts := by
  have hwp : w.playable = true := by simp [hplay w hw, playableOn, hwd, hws]
  have hm := bestOf_mem cfg _ a h
  have hp := (stages_usable_playable cfg xs w hw hwu hwp a hm).2
  rw [hplay a (stages_sub cfg xs a hm)] at hp
  intro hd
  simp [playableOn, hd] at hp

/-- Nor is its picture one the TV isn't sure to show, whatever this phone ([here]) decodes. -/
theorem cast_pick_is_shown (cfg : Config) (xs : List Stream) (snd : Stream → Sound) (codec : Stream → Codec) (dv here : Stream → Bool)
    (hplay : ∀ s ∈ xs, s.playable = playableOn true (decodesOn true (here s) (codec s) (dv s)) (snd s))
    (w a : Stream) (hw : w ∈ xs) (hwu : isUsable cfg w = true) (hwd : castShows (codec w) (dv w) = true) (hws : snd w ≠ .dts)
    (h : bestOf cfg (stages cfg xs) = some a) : castShows (codec a) (dv a) = true := by
  have hwp : w.playable = true := by simp [hplay w hw, playableOn, decodesOn, hwd, hws]
  have hm := bestOf_mem cfg _ a h
  have hp := (stages_usable_playable cfg xs w hw hwu hwp a hm).2
  rw [hplay a (stages_sub cfg xs a hm)] at hp
  simp only [playableOn, decodesOn, ite_true, Bool.and_eq_true] at hp
  exact hp.1

/-- Theorem 11c (the remembered language never costs a playable stream): when it narrows the list, the pick is
    playable here. -/
theorem memory_pick_heard_playable (cfg : Config) (heard : Stream → Bool) (xs : List Stream)
    (ladder : List (Stream → Bool)) (ask : Bool) (top a : Stream)
    (hany : xs.any (heardOk cfg heard) = true)
    (htop : justPressPlay cfg (heardPool cfg heard xs) = some top)
    (h : memoryPick cfg (heardPool cfg heard xs) ladder ask = some a) : a.playable = true := by
  have hm := (memory_pick_ties_top cfg (heardPool cfg heard xs) ladder ask top a htop h).2
  obtain ⟨w, hwx, hwok⟩ := List.any_eq_true.mp hany
  simp only [heardOk, Bool.and_eq_true, beq_iff_eq] at hwok
  have hwp : w ∈ heardPool cfg heard xs := by
    simp only [heardPool, hany, ite_true]
    exact List.mem_filter.mpr ⟨hwx, hwok.1.1.1⟩
  -- (a stream usable and playable in what Prefer leaves)
  have hw' : ∃ v ∈ applyPrefer cfg (heardPool cfg heard xs), isUsable cfg v = true ∧ v.playable = true := by
    simp only [applyPrefer]
    split
    · exact ⟨w, hwp, hwok.1.1.2, hwok.1.2⟩
    · rename_i hne
      cases hl : (stages cfg (heardPool cfg heard xs)).filter (fun s => s.preferred) with
      | nil => rw [hl] at hne; simp at hne
      | cons v vs =>
        have hvm : v ∈ (stages cfg (heardPool cfg heard xs)).filter (fun s => s.preferred) := by
          rw [hl]; exact List.mem_cons_self ..
        have hv := (List.mem_filter.mp hvm).1
        exact ⟨v, List.mem_cons_self .., stages_usable_playable cfg _ w hwp hwok.1.1.2 hwok.1.2 v hv⟩
  obtain ⟨v, hv, hvu, hvp⟩ := hw'
  exact (stages_usable_playable cfg _ v hv hvu hvp a hm).2

/-! ## Section 5: Kinds of file that fail on this device (REV 144: `veraPick.note`, `failsHere`, `dxbi-tv.js`)

REV 56 marked a single label (`eac3`, `hevc`, `2160p`...) as failing after two failures of any kind, for ever: one
bad run took most good WEB-DLs out of every pick. As Chrome's GPU fallback and decode history do, a kind now needs
three failures of the device's own decoders, is forgiven over time, expires, and starts over with each version. -/

/-- What a player error says about the file's kind (`dxbi-tv.js`'s `isDecoderFailure`): only the device's decoders
    or its audio output refusing it count; a connection, a server, a gone link or one broken file never do. -/
inductive FailKind where
  | decoder | audioOutput | connection | server | link | brokenFile | other
  deriving Repr, DecidableEq

def countsAgainstKind : FailKind → Bool
  | .decoder | .audioOutput => true
  | _ => false

/-- A kind that failed: every trait the failed file's label names but H.264 ([combo]), its failures still counted
    ([fails]) and when the last was counted ([last], ms). -/
structure FailEntry where
  combo : List Trait
  fails : Nat
  last  : Nat
  deriving Repr, DecidableEq

/-- What this device keeps (`vera.playFails2`): the app version it was learned under, and the kinds. -/
structure FailStore where
  ver     : Nat
  entries : List FailEntry
  deriving Repr, DecidableEq

def failThreshold : Nat := 3
/-- One failure is forgiven for every 3 days without one. -/
def forgiveMs : Nat := 3 * 86400000
/-- A kind with no failure for 30 days is forgotten. -/
def failExpireMs : Nat := 30 * 86400000

/-- A kind's failures still counted at [now]. -/
def effFails (e : FailEntry) (now : Nat) : Nat :=
  if failExpireMs < now - e.last then 0 else e.fails - (now - e.last) / forgiveMs

/-- The traits a failure is recorded under: all but H.264, which every device decodes. -/
def comboOf (traits : List Trait) : List Trait := traits.filter isTrackableFailTrait

/-- Every trait of [c] is among [ts]. -/
def within (c ts : List Trait) : Bool := c.all (fun k => ts.contains k)

/-- `veraPick.failsHere`: a stream is skipped when, under this version, a kind it has all the traits of failed at
    least three times still counted. -/
def failsHere (st : FailStore) (ver now : Nat) (traits : List Trait) : Bool :=
  st.ver == ver && st.entries.any (fun e =>
    !e.combo.isEmpty && within e.combo (comboOf traits) && decide (failThreshold ≤ effFails e now))

/-- The store as this version reads it: one learned under another version starts over. -/
def current (st : FailStore) (ver : Nat) : FailStore := if st.ver == ver then st else ⟨ver, []⟩

/-- The traits two kinds share, in [a]'s order. -/
def inter (a b : List Trait) : List Trait := a.filter (fun k => b.contains k)

/-- The most failures still counted of a kind holding every trait of [k] (0 with none): a failure of a file with all
    of [k]'s traits and more is a failure of a file with [k]'s. -/
def credit (live : List FailEntry) (now : Nat) (k : List Trait) : Nat :=
  live.foldl (fun m e => if within k e.combo then Nat.max m (effFails e now) else m) 0

/-- The kinds one failure of [c] counts for: its own, and what it shares with each kind still counted when that is
    two traits or more (REV 77/78's narrowing, kept: three Dolby Vision 4K files with different sound add up to the
    kind they share, `shared_kind_adds_up`). One trait shared is never a kind by itself: DD+ or HEVC alone is on most
    good files. -/
def failKinds (live : List FailEntry) (c : List Trait) : List (List Trait) :=
  c :: live.filterMap (fun e => let i := inter e.combo c; if 2 ≤ i.length then some i else none)

/-- `veraPick.note(traits, true)`: a failure of [kind]. Only the decoders' or audio output's count, and only for a
    file with a trait besides H.264. Each kind it counts for (`failKinds`) gets the most failures still counted of a
    kind with all its traits, plus one; kinds no longer counted are dropped. -/
def recordFailure (st : FailStore) (ver now : Nat) (kind : FailKind) (traits : List Trait) : FailStore :=
  let c := comboOf traits
  if !countsAgainstKind kind || c.isEmpty then st
  else
    let s := current st ver
    let live := s.entries.filter (fun e => decide (0 < effFails e now))
    let ks := failKinds live c
    ⟨ver, ks.map (fun k => ⟨k, credit live now k + 1, now⟩) ++ live.filter (fun e => !ks.contains e.combo)⟩

/-- `veraPick.note(traits, false)`: a stream played two minutes here, so no kind it has all the traits of fails. -/
def recordPlayed (st : FailStore) (ver : Nat) (traits : List Trait) : FailStore :=
  let s := current st ver
  ⟨ver, s.entries.filter (fun e => !within e.combo (comboOf traits))⟩

/-- A file that names nothing but H.264 is never skipped, whatever failed before. -/
theorem h264_only_never_skipped (st : FailStore) (ver now : Nat) (traits : List Trait)
    (h : ∀ k ∈ traits, isTrackableFailTrait k = false) : failsHere st ver now traits = false := by
  have hc : comboOf traits = [] := by
    unfold comboOf
    rw [List.filter_eq_nil_iff]
    intro k hk; simp [h k hk]
  unfold failsHere
  rw [hc]
  simp only [Bool.and_eq_false_iff]
  right
  rw [List.any_eq_false]
  intro e _
  cases hcomb : e.combo with
  | nil => simp
  | cons k ks => simp [within]

/-- A dropped connection, a slow or refusing server, a gone link or a broken file never counts against a kind. -/
theorem other_errors_never_count (st : FailStore) (ver now : Nat) (kind : FailKind) (traits : List Trait)
    (h : countsAgainstKind kind = false) : recordFailure st ver now kind traits = st := by
  simp [recordFailure, h]

/-- A stream that played two minutes here is never skipped for what came before. -/
theorem played_is_not_skipped (st : FailStore) (ver now : Nat) (traits : List Trait) :
    failsHere (recordPlayed st ver traits) ver now traits = false := by
  unfold failsHere recordPlayed
  simp only [Bool.and_eq_false_iff]
  right
  rw [List.any_eq_false]
  intro e he
  have hn := (List.mem_filter.mp he).2
  simp only [Bool.not_eq_true'] at hn
  simp [hn]

theorem effFails_le (e : FailEntry) (now : Nat) : effFails e now ≤ e.fails := by
  unfold effFails
  split
  · exact Nat.zero_le _
  · exact Nat.sub_le _ _

/-- Counts only go down while nothing fails. -/
theorem effFails_antitone (e : FailEntry) (now1 now2 : Nat) (h : now1 ≤ now2) :
    effFails e now2 ≤ effFails e now1 := by
  unfold effFails
  have hage : now1 - e.last ≤ now2 - e.last := by omega
  by_cases h2 : failExpireMs < now2 - e.last
  · simp [h2]
  · have h1 : ¬ failExpireMs < now1 - e.last := by omega
    simp only [h1, h2, ite_false]
    have := Nat.div_le_div_right (c := forgiveMs) hage
    omega

/-- Theorem 12 (forgetting only goes one way): a stream skipped later was skipped earlier too, with nothing new. -/
theorem skipped_later_skipped_earlier (st : FailStore) (ver now1 now2 : Nat) (traits : List Trait)
    (h12 : now1 ≤ now2) (h : failsHere st ver now2 traits = true) : failsHere st ver now1 traits = true := by
  unfold failsHere at h ⊢
  simp only [Bool.and_eq_true, List.any_eq_true, decide_eq_true_eq] at h ⊢
  obtain ⟨hv, e, he, hc, hle⟩ := h
  exact ⟨hv, e, he, hc, Nat.le_trans hle (effFails_antitone e now1 now2 h12)⟩

/-- A kind with no failure for 30 days counts for nothing. -/
theorem failures_expire (e : FailEntry) (now : Nat) (h : failExpireMs < now - e.last) : effFails e now = 0 := by
  simp [effFails, h]

/-- Three days for each failure over two, and a kind no longer skips. -/
theorem failures_forgiven (e : FailEntry) (now : Nat) (h : forgiveMs * (e.fails - 2) ≤ now - e.last) :
    effFails e now < failThreshold := by
  unfold effFails failThreshold
  split
  · omega
  · have : e.fails - 2 ≤ (now - e.last) / forgiveMs := by
      rw [Nat.le_div_iff_mul_le (by decide)]
      rw [Nat.mul_comm]; exact h
    omega

/-- What another version learned is never read: a new version tries every kind again. -/
theorem new_version_starts_over (st : FailStore) (ver now : Nat) (traits : List Trait) (h : st.ver ≠ ver) :
    failsHere st ver now traits = false := by
  simp [failsHere, h]

theorem current_bound (st : FailStore) (ver k : Nat) (hb : ∀ e ∈ st.entries, e.fails ≤ k) :
    ∀ e ∈ (current st ver).entries, e.fails ≤ k := by
  unfold current
  split
  · exact hb
  · intro e he; simp at he

theorem credit_le (live : List FailEntry) (now k : Nat) (kk : List Trait) (hb : ∀ e ∈ live, e.fails ≤ k) :
    credit live now kk ≤ k := by
  unfold credit
  suffices ∀ (l : List FailEntry) (m : Nat), m ≤ k → (∀ e ∈ l, e.fails ≤ k) →
      l.foldl (fun m e => if within kk e.combo then Nat.max m (effFails e now) else m) m ≤ k from
    this live 0 (Nat.zero_le _) hb
  intro l
  induction l with
  | nil => intro m hm _; exact hm
  | cons e es ih =>
    intro m hm hl
    simp only [List.foldl_cons]
    apply ih _ _ (fun x hx => hl x (List.mem_cons_of_mem _ hx))
    split
    · exact Nat.max_le.mpr ⟨hm, Nat.le_trans (effFails_le e now) (hl e (List.mem_cons_self ..))⟩
    · exact hm

theorem credit_ge (live : List FailEntry) (now : Nat) (kk : List Trait) (e : FailEntry) (he : e ∈ live)
    (hw : within kk e.combo = true) : effFails e now ≤ credit live now kk := by
  unfold credit
  suffices ∀ (l : List FailEntry) (m : Nat),
      (e ∈ l → effFails e now ≤ l.foldl (fun m e => if within kk e.combo then Nat.max m (effFails e now) else m) m) ∧
      m ≤ l.foldl (fun m e => if within kk e.combo then Nat.max m (effFails e now) else m) m from
    (this live 0).1 he
  intro l
  induction l with
  | nil => intro m; exact ⟨fun h => absurd h (List.not_mem_nil), Nat.le_refl _⟩
  | cons x xs ih =>
    intro m
    simp only [List.foldl_cons]
    refine ⟨fun hmem => ?_, ?_⟩
    · rcases List.mem_cons.mp hmem with hx | hx
      · subst hx
        refine Nat.le_trans ?_ (ih _).2
        simp only [hw, ite_true]
        exact Nat.le_max_right _ _
      · exact (ih _).1 hx
    · refine Nat.le_trans ?_ (ih _).2
      split
      · exact Nat.le_max_left _ _
      · exact Nat.le_refl _

/-- One failure adds at most one to any kind's count. -/
theorem recordFailure_bound (st : FailStore) (ver now k : Nat) (kind : FailKind) (traits : List Trait)
    (hb : ∀ e ∈ st.entries, e.fails ≤ k) :
    ∀ e ∈ (recordFailure st ver now kind traits).entries, e.fails ≤ k + 1 := by
  have hcb := current_bound st ver k hb
  simp only [recordFailure]
  split
  · intro e he; exact Nat.le_succ_of_le (hb e he)
  · intro e he
    have hlive : ∀ x ∈ (current st ver).entries.filter (fun e => decide (0 < effFails e now)), x.fails ≤ k :=
      fun x hx => hcb x (List.mem_filter.mp hx).1
    rcases List.mem_append.mp he with he | he
    · obtain ⟨kk, _, rfl⟩ := List.mem_map.mp he
      exact Nat.succ_le_succ (credit_le _ now k kk hlive)
    · exact Nat.le_succ_of_le (hlive e (List.mem_filter.mp he).1)

theorem inter_within (a b : List Trait) : within (inter a b) a = true := by
  unfold within inter
  rw [List.all_eq_true]
  intro k hk
  exact List.contains_iff_mem.mpr (List.mem_filter.mp hk).1

/-- Theorem 12b (failures of different files add up to the kind they share): after a failure of a file whose kind
    shares two traits or more with a kind still counted, the store holds the shared kind with that kind's count plus
    one at least. Three Dolby Vision 4K files that fail with DD+, TrueHD or Atmos reach three for 4K Dolby Vision HEVC. -/
theorem shared_kind_adds_up (st : FailStore) (ver now : Nat) (kind : FailKind) (traits : List Trait) (e : FailEntry)
    (hk : countsAgainstKind kind = true) (hc : (comboOf traits).isEmpty = false)
    (he : e ∈ (current st ver).entries) (hlive : 0 < effFails e now)
    (h2 : 2 ≤ (inter e.combo (comboOf traits)).length) :
    ∃ x ∈ (recordFailure st ver now kind traits).entries,
      x.combo = inter e.combo (comboOf traits) ∧ effFails e now + 1 ≤ x.fails := by
  simp only [recordFailure, hk, hc, Bool.not_true, Bool.or_false, Bool.false_eq_true, ite_false]
  have hel : e ∈ (current st ver).entries.filter (fun e => decide (0 < effFails e now)) :=
    List.mem_filter.mpr ⟨he, by simp [hlive]⟩
  refine ⟨⟨inter e.combo (comboOf traits), _, now⟩, List.mem_append_left _ (List.mem_map.mpr ⟨_, ?_, rfl⟩), rfl, ?_⟩
  · unfold failKinds
    apply List.mem_cons_of_mem
    exact List.mem_filterMap.mpr ⟨e, hel, by simp [h2]⟩
  · exact Nat.succ_le_succ (credit_ge _ now _ e hel (inter_within _ _))

/-- The review's case (REV 144): three 4K Dolby Vision HEVC files that fail with DD+, DD+ Atmos and TrueHD sound make
    4K Dolby Vision HEVC skipped, and a plain 4K HEVC file (no Dolby Vision) is not. -/
theorem three_dv_files_skip_dv :
    let s1 := recordFailure ⟨1, []⟩ 1 10 .decoder [.uhd, .dv, .hevc, .eac3]
    let s2 := recordFailure s1 1 20 .decoder [.uhd, .dv, .hevc, .atmos, .eac3]
    let s3 := recordFailure s2 1 30 .decoder [.uhd, .dv, .hevc, .truehd]
    failsHere s3 1 40 [.uhd, .dv, .hevc] = true ∧ failsHere s3 1 40 [.uhd, .hevc, .eac3] = false := by
  decide

/-- Theorem 13 (two failures never skip anything): from nothing, two failures of any kinds, files and times leave
    every stream playable. -/
theorem two_failures_never_skip (ver0 ver now1 now2 now : Nat) (k1 k2 : FailKind) (t1 t2 traits : List Trait) :
    failsHere (recordFailure (recordFailure ⟨ver0, []⟩ ver now1 k1 t1) ver now2 k2 t2) ver now traits = false := by
  have b0 : ∀ e ∈ (⟨ver0, []⟩ : FailStore).entries, e.fails ≤ 0 := by intro e he; simp at he
  have b2 := recordFailure_bound _ ver now2 1 k2 t2 (recordFailure_bound _ ver now1 0 k1 t1 b0)
  unfold failsHere
  simp only [Bool.and_eq_false_iff]
  right
  rw [List.any_eq_false]
  intro e he
  have := Nat.le_trans (effFails_le e now) (b2 e he)
  have hlt : ¬ (failThreshold ≤ effFails e now) := by unfold failThreshold; omega
  simp [hlt]

/-! ## Section 6: A film's trailers, samples and extras (REV 146: `veraRateInfo`'s `clip`, `junkRe`)

  The Odyssey (2026, 173 min) listed three 4K files as the film: `TheOdyssey_IMAX-TLR-2_4K…mkv` (874 MB) and two more
  trailers. AIOStreams stated their real rates (40.5–68.7 Mbit/s: about 2½ minutes each); REV 91 took a stated rate
  more than 2.5 times the size spread over the runtime for a wrong rate and replaced it with that spread (about
  1 Mbit/s), so each trailer looked like a tiny 4K film within every limit, and Best match's "smaller file" tiebreak
  put it first on a screen without HDR. `junkRe` knew "trailer" but not "TLR".

  Three rules, for a film whose runtime is known (a series' episodes vary too much in length):
    1. A trailer's name: `TLR`, `TSR`, `trailer2`, `promo`, `sneak peek`, `TV spot` join the junk words (play.js); the
       file is dropped from the list as "trailer" always was (a word of the title itself never counts).
    2. Too short (`clipShort`): a stated rate believable for the resolution (at most 180 Mbit/s for 4K, 120 below)
       that makes the file run less than a quarter of the film is a clip, not a wrong rate.
    3. Too small (`clipSmall`): a size that, spread over the whole film, comes to less than any real release of
       that resolution has (`clipFloor`: 1.5 Mbit/s for 4K, 0.5 for 1080p/1440p, 0.3 for 720p).
  A clip is not usable, as a CAM isn't (`isUsable`): Play never picks it while a real copy is listed
  (`clip_never_played_with_a_real_copy`), Best match puts every real copy ahead of it (`real_copy_beats_clip`), and it
  stays in the Streams list to play by hand. A file at least a quarter of the film long at its stated rate, and above
  the floor, is never one (`full_length_never_clip`); with no size, nothing is (`unknown_size_never_clip`).
  Units: size in MB (10⁶ bytes), rates in tenths of a Mbit/s, runtime in seconds; a file's length at a stated rate
  is size·80 / rate seconds, the rate a size spread over the film gives is size·80 / runtime. -/

/-- The lowest rate (tenths of a Mbit/s) any real release of a resolution has over the whole film -/
def clipFloor (res : Nat) : Nat :=
  if 2160 ≤ res then 15 else if 1080 ≤ res then 5 else if 720 ≤ res then 3 else 0

/-- The highest stated rate (tenths) believed for a resolution, as `veraRateInfo`'s maxEst -/
def statedMax (res : Nat) : Nat := if 2160 ≤ res then 1800 else 1200

/-- Rule 2: at its stated rate the file runs less than a quarter of the film (size·80/stated < runtime/4). -/
def clipShort (res sizeMB stated runtime : Nat) : Bool :=
  0 < stated && stated ≤ statedMax res && 0 < sizeMB && sizeMB * 320 < stated * runtime

/-- Rule 3: spread over the whole film, the size comes to less than any real release of its resolution. -/
def clipSmall (res sizeMB runtime : Nat) : Bool :=
  0 < sizeMB && sizeMB * 80 < clipFloor res * runtime

/-- `veraRateInfo`'s `clip`: only for a film with a known runtime. -/
def clipOf (film runtimeKnown : Bool) (res sizeMB stated runtime : Nat) : Bool :=
  film && runtimeKnown && 0 < runtime && (clipShort res sizeMB stated runtime || clipSmall res sizeMB runtime)

theorem clip_only_for_films (rk : Bool) (res sz st rt : Nat) : clipOf false rk res sz st rt = false := by
  simp [clipOf]

theorem clip_needs_known_runtime (film : Bool) (res sz st rt : Nat) : clipOf film false res sz st rt = false := by
  simp [clipOf]

theorem unknown_size_never_clip (film rk : Bool) (res st rt : Nat) : clipOf film rk res 0 st rt = false := by
  simp [clipOf, clipShort, clipSmall]

/-- A file that runs at least a quarter of the film at its stated rate (or states none), and whose size over the
    film is at least its resolution's floor, is never a clip. -/
theorem full_length_never_clip (film rk : Bool) (res sz st rt : Nat)
    (hlen : st = 0 ∨ st * rt ≤ sz * 320) (hfloor : clipFloor res * rt ≤ sz * 80) :
    clipOf film rk res sz st rt = false := by
  simp only [clipOf, clipShort, clipSmall, Bool.and_eq_false_iff, Bool.or_eq_false_iff, decide_eq_false_iff_not]
  rcases hlen with h | h
  · right; constructor
    · left; left; left; omega
    · right; omega
  · right; constructor
    · right; omega
    · right; omega

/-- The Odyssey's three trailers are clips (sizes and stated rates as AIOStreams listed them, 173 minutes). -/
theorem odyssey_trailers_are_clips :
    clipOf true true 2160 1320 687 10380 = true ∧ clipOf true true 2160 874 455 10380 = true ∧
    clipOf true true 2160 763 405 10380 = true := by decide

/-- …and its smallest real 4K files, a 1080p WEB-DL and the smallest real releases seen of each resolution are not:
    7.16 GB at 5.53 Mbit/s, 8.18 GB at 6.32, 4.67 GB at 7.24 (1080p), a 1.6 GB 1080p film of 2 hours with no stated
    rate (YTS), a 2.5 GB 4K one, a 600 MB 720p one. -/
theorem odyssey_films_are_not_clips :
    clipOf true true 2160 7160 55 10380 = false ∧ clipOf true true 2160 8180 63 10380 = false ∧
    clipOf true true 1080 4670 72 10380 = false ∧ clipOf true true 1080 1600 0 7200 = false ∧
    clipOf true true 2160 2500 0 7200 = false ∧ clipOf true true 720 600 0 7200 = false := by decide

/-- REV 91's case still stands: a stated rate too LOW for the size (MediaFusion's 3.35 Mbit/s on a 9 GB file) is a
    wrong rate, never a clip. -/
theorem understated_rate_never_clip :
    clipOf true true 1080 9000 33 3600 = false := by decide

theorem clip_unusable (cfg : Config) (s : Stream) (h : s.clip = true) : isUsable cfg s = false := by
  simp [isUsable, h]

/-- Every stream `stages` keeps is usable: so never a clip. -/
theorem stages_all_usable (cfg : Config) (xs : List Stream) (s : Stream) (h : s ∈ stages cfg xs) :
    isUsable cfg s = true := by
  have hw : Within (xs.filter (isUsable cfg)) (stages cfg xs) := by
    dsimp only [stages]
    repeat (first | exact fun _ h => h | apply within_keep | apply within_filter | apply within_ite)
  exact (List.mem_filter.mp (hw s h)).2

/-- Just press Play never plays a clip (it plays nothing it can't use: the list opens instead). -/
theorem clip_never_played_with_a_real_copy (cfg : Config) (xs : List Stream) (a : Stream)
    (h : justPressPlay cfg xs = some a) : a.clip = false := by
  have hu := stages_all_usable cfg _ a (bestOf_mem cfg _ a h)
  cases hc : a.clip
  · rfl
  · rw [clip_unusable cfg a hc] at hu; exact absurd hu (by decide)

/-- Best match ranks every usable real copy ahead of a clip, whatever its resolution, HDR or size. -/
theorem real_copy_beats_clip (cfg : Config) (a b : Stream) (ha : isUsable cfg a = true) (hb : b.clip = true) :
    compareStream cfg a b = .lt := by
  apply prefix_dominates_compare
  simp [prefixKey, ha, clip_unusable cfg b hb, b2i, lexDesc]

/-- (REV 146) The AI backup for a film's unplaced names (play.js, `veraAi.cachedFilmVerdict`): a stream with a cached
    "an extra, not the film" verdict is dropped, unless that would drop every one of the film's streams. -/
def filmAiKeep (bad : Stream → Bool) (xs : List Stream) : List Stream :=
  let ok := xs.filter (fun s => !bad s)
  if ok.isEmpty then xs else ok

/-- A film's list never empties for AI verdicts alone. -/
theorem film_ai_never_empties (bad : Stream → Bool) (xs : List Stream) (h : xs ≠ []) : filmAiKeep bad xs ≠ [] := by
  unfold filmAiKeep
  simp only
  split
  · exact h
  · rename_i hne
    intro he; rw [he] at hne; exact hne rfl

/-- Only the film's own streams, and every one without a cached "extra" verdict, stay. -/
theorem film_ai_keeps_the_rest (bad : Stream → Bool) (xs : List Stream) (s : Stream) (hs : s ∈ xs) (hb : bad s = false) :
    s ∈ filmAiKeep bad xs := by
  unfold filmAiKeep
  simp only
  split
  · exact hs
  · exact List.mem_filter.mpr ⟨hs, by simp [hb]⟩

theorem film_ai_within (bad : Stream → Bool) (xs : List Stream) (s : Stream) (h : s ∈ filmAiKeep bad xs) : s ∈ xs := by
  unfold filmAiKeep at h
  simp only at h
  split at h
  · exact h
  · exact (List.mem_filter.mp h).1

/-! ## Section 7: Movie release-year filter (original + regional release years)

    When a catalog addon reports a regional release year (e.g. Cinemeta reporting 2003 for US release of
    *Spirited Away* `tt0245429`, originally released in Japan in 2001), the picker accepts any filename
    year within ±1 year of ANY verified release year for that exact film ID (the catalog year or the
    authoritative original release year from TMDB / Vera Catalog), while preserving remake protection. -/

def yearClose (a b : Nat) : Bool :=
  Int.natAbs ((a : Int) - (b : Int)) ≤ 1

def movieYearAllowed (acceptedYears fileYears : List Nat) : Bool :=
  acceptedYears.isEmpty || fileYears.isEmpty ||
    fileYears.any (fun fy => acceptedYears.any (fun ay => yearClose fy ay))

theorem movieYear_empty_accepted (fy : List Nat) :
    movieYearAllowed [] fy = true := by
  simp [movieYearAllowed]

theorem movieYear_empty_file (ay : List Nat) :
    movieYearAllowed ay [] = true := by
  simp [movieYearAllowed]

theorem movieYear_monotone (orig : Nat) (ay fy : List Nat)
    (hne : ay ≠ []) (h : movieYearAllowed ay fy = true) :
    movieYearAllowed (orig :: ay) fy = true := by
  unfold movieYearAllowed at h ⊢
  cases ay with
  | nil => contradiction
  | cons a rest =>
    cases fy with
    | nil => simp
    | cons f frest =>
      simp only [List.isEmpty_cons, Bool.false_or] at h ⊢
      rw [List.any_eq_true] at h ⊢
      rcases h with ⟨x, hx, hmatch⟩
      refine ⟨x, hx, ?_⟩
      rw [List.any_eq_true] at hmatch ⊢
      rcases hmatch with ⟨y, hy, hclose⟩
      exact ⟨y, List.mem_cons_of_mem orig hy, hclose⟩

theorem movieYear_single_eq (m : Nat) (f : Nat) (frest : List Nat) :
    movieYearAllowed [m] (f :: frest) = (f :: frest).any (fun y => yearClose y m) := by
  simp [movieYearAllowed]

theorem movieYear_spirited_away :
    movieYearAllowed [2003, 2001] [2001] = true ∧
    movieYearAllowed [2003, 2001] [2002] = true ∧
    movieYearAllowed [2003, 2001] [2003] = true ∧
    movieYearAllowed [2003, 2001] [1995] = false ∧
    movieYearAllowed [2003, 2001] [2010] = false := by
  decide

theorem movieYear_remake_protection :
    movieYearAllowed [2021] [2021] = true ∧
    movieYearAllowed [2021] [1984] = false ∧
    movieYearAllowed [1984] [1984] = true ∧
    movieYearAllowed [1984] [2021] = false ∧
    movieYearAllowed [1994] [1994] = true ∧
    movieYearAllowed [1994] [2019] = false ∧
    movieYearAllowed [2005, 2003] [2003] = true ∧
    movieYearAllowed [2005, 2003] [2005] = true ∧
    movieYearAllowed [2005, 2003] [2013] = false := by
  decide

/-! ## Section 8: Series release-year disambiguation & namesake confirmation

    Extends §7 remake protection from movies to TV series (e.g. Avatar: The Last Airbender 2005–2008 vs
    the 2024 remake, One Piece 1999 vs 2023, The Office 2005 vs 2001), while preserving pilot/broadcast drift
    (e.g. Adventure Time 2008 pilot on 2010 show) and explicit episode-title confirmations.
    Also proves the namesake-confirmation stage (`idTier`) dominance and no-namesake invariance. -/

theorem namesake_confirmed_beats_unconfirmed (cfg : Config) (a b : Stream)
    (hNs       : cfg.hasNamesake = true)
    (hUsable   : isUsable cfg a = isUsable cfg b)
    (hPlayable : a.playable = b.playable)
    (hLang     : a.langTier = b.langTier)
    (hLimit    : limitPair cfg a = limitPair cfg b)
    (hInstant  : a.instant = b.instant)
    (hCap      : capTier cfg.cap a.rate a.rateEst = capTier cfg.cap b.rate b.rateEst)
    (hMulti    : a.multiEp = b.multiEp)
    (haConf    : a.idConfirmed = true)
    (hbUnconf  : b.idConfirmed = false) :
    compareStream cfg a b = .lt := by
  apply prefix_dominates_compare
  simp [prefixKey, idTier, hNs, hUsable, hPlayable, hLang, hLimit, hInstant, hCap, hMulti, haConf, hbUnconf, b2i, lexDesc]

theorem no_namesake_unchanged (cfg : Config) (s : Stream) (c1 c2 : Bool)
    (hNo : cfg.hasNamesake = false) :
    rankKey cfg { s with idConfirmed := c1 } = rankKey cfg { s with idConfirmed := c2 } ∧
    quickStart cfg false false { s with idConfirmed := c1 } = quickStart cfg false false { s with idConfirmed := c2 } := by
  simp [rankKey, prefixKey, suffixKey, idTier, isUsable, limitPair, quickStart, hNo]

theorem final_pick_confirms_namesake (cfg : Config) (xs : List Stream)
    (hNs : cfg.hasNamesake = true)
    (hus : ∃ u ∈ xs, isUsable cfg u = true)
    (hconf : ∃ s ∈ stages cfg xs, s.idConfirmed = true) :
    ∀ a, (bestMatch cfg xs = some a ∨ justPressPlay cfg xs = some a) → a.idConfirmed = true := by
  obtain ⟨_, hst_max, hst_in⟩ := stages_exact_prefix_max cfg xs hus
  have hall_conf : ∀ s ∈ stages cfg xs, s.idConfirmed = true := by
    intro s hs
    obtain ⟨w, hw, hwc⟩ := hconf
    have hge := (hst_max s hs).2 w (hst_max w hw).1
    have hle := (hst_max w hw).2 s (hst_max s hs).1
    have heq_ord : lexDesc (prefixKey cfg s) (prefixKey cfg w) = .eq := by
      cases h : lexDesc (prefixKey cfg s) (prefixKey cfg w) with
      | eq => rfl
      | gt => exact absurd h hge
      | lt =>
        have hrev := lexDesc_antisymm (prefixKey cfg w) (prefixKey cfg s) (by rw [prefixKey_length, prefixKey_length])
        rw [h] at hrev; exact absurd hrev hle
    have hp := (lexDesc_eq_iff _ _ (by rw [prefixKey_length, prefixKey_length])).mp heq_ord
    simp only [prefixKey, idTier, hNs, ite_true, List.cons.injEq] at hp
    have hid_eq := b2i_inj hp.2.2.2.2.2.2.2.2.1
    rw [hid_eq, hwc]
  intro a hpick
  rcases hpick with hbm | hjpp
  · unfold bestMatch at hbm
    cases hmine : ((stages cfg xs).filter (fun s => s.preferred)).isEmpty with
    | true =>
      simp only [hmine, ite_true] at hbm
      have ha_mem := bestOf_mem cfg xs a hbm
      have ha_ge := bestOf_ge_all cfg xs a hbm
      have ha_in_st := hst_in a ha_mem (fun y hy hgt => ha_ge y hy (by
        unfold compareStream rankKey
        rw [lexDesc_append _ _ _ _ (by rw [prefixKey_length, prefixKey_length]), hgt]))
      exact hall_conf a ha_in_st
    | false =>
      simp only [hmine, Bool.false_eq_true, ite_false] at hbm
      exact hall_conf a (List.mem_filter.mp (bestOf_mem cfg _ a hbm)).1
  · unfold justPressPlay applyPrefer at hjpp
    cases hmine : ((stages cfg xs).filter (fun s => s.preferred)).isEmpty with
    | true =>
      simp only [hmine, ite_true] at hjpp
      exact hall_conf a (bestOf_mem cfg _ a hjpp)
    | false =>
      simp only [hmine, Bool.false_eq_true, ite_false] at hjpp
      have hmine_ne : (stages cfg xs).filter (fun s => s.preferred) ≠ [] := by
        intro h; rw [h] at hmine; simp at hmine
      have hsame := stages_on_subset_eq cfg xs _ hus hmine_ne (fun s hs => (List.mem_filter.mp hs).1)
      have ha_in_mine := (hsame a).mp (bestOf_mem cfg _ a hjpp)
      exact hall_conf a (List.mem_filter.mp ha_in_mine).1

def yearNear (tol a b : Nat) : Bool :=
  Int.natAbs ((a : Int) - (b : Int)) ≤ tol

/-- Series release-year filter:
    - Never drops when the filename already confirms the episode's title (`hasWantTitle`).
    - Accepts when either `acceptedYears` or `fileYears` is empty.
    - Otherwise accepts if any file year is:
      (a) within ±1 of an accepted year (show startYear, episode air year, or catalog year), OR
      (b) inside an ended show's run span `[runStart..runEnd]` (when `runStart > 0 && runEnd > runStart`)
          and not colliding within ±1 of a namesake year, OR
      (c) within ±2 of an accepted year (pilot/regional drift like Adventure Time 2008 vs 2010)
          and not colliding within ±1 of a namesake year. -/
def seriesYearAllowed (hasWantTitle : Bool) (acceptedYears namesakeYears fileYears : List Nat)
    (runStart runEnd : Nat := 0) : Bool :=
  hasWantTitle || acceptedYears.isEmpty || fileYears.isEmpty ||
    fileYears.any (fun fy =>
      let closeAccept := acceptedYears.any (fun ay => yearNear 1 fy ay)
      let wideAccept  := acceptedYears.any (fun ay => yearNear 2 fy ay)
      let inRunSpan   := runStart > 0 && runStart < runEnd && runStart ≤ fy && fy ≤ runEnd
      let hitsNamesake := namesakeYears.any (fun ny => yearNear 1 fy ny)
      closeAccept || ((wideAccept || inRunSpan) && !hitsNamesake))

/-- Whether filename years unambiguously confirm the requested title's premiere year (never matching a namesake ±1). -/
def yearConfirmsIdentity (startYears namesakeYears fileYears : List Nat) : Bool :=
  !startYears.isEmpty && !fileYears.isEmpty &&
    fileYears.any (fun fy =>
      startYears.any (fun sy => yearNear 1 fy sy) &&
      !namesakeYears.any (fun ny => yearNear 1 fy ny))

theorem seriesYear_hasWantTitle_always (ay ny fy : List Nat) (rs re : Nat) :
    seriesYearAllowed true ay ny fy rs re = true := by
  simp [seriesYearAllowed]

theorem seriesYear_empty_file (hw : Bool) (ay ny : List Nat) (rs re : Nat) :
    seriesYearAllowed hw ay ny [] rs re = true := by
  simp [seriesYearAllowed]

theorem seriesYear_remake_cases :
    -- Avatar: The Last Airbender (2005–2008) vs the 2024 remake
    seriesYearAllowed false [2005] [2024] [2024] 2005 2008 = false ∧
    seriesYearAllowed false [2005] [] [2024] 2005 2008 = false ∧
    seriesYearAllowed false [2005] [2024] [2005] 2005 2008 = true ∧
    seriesYearAllowed false [2005] [2024] [2007] 2005 2008 = true ∧
    -- One Piece (1999–, ongoing) S01E02 (epYear 1999) vs the 2023 remake
    seriesYearAllowed false [1999] [2023] [2023] 1999 0 = false ∧
    seriesYearAllowed false [1999] [] [2023] 1999 0 = false ∧
    seriesYearAllowed false [1999, 2024] [2023] [2024] 1999 0 = true ∧
    -- Adventure Time (2010–2018) with 2008 pilot year in filename
    seriesYearAllowed false [2010] [] [2008] 2010 2018 = true ∧
    -- The Office US (2005–2013) vs UK (2001)
    seriesYearAllowed false [2005] [2001] [2001] 2005 2013 = false ∧
    seriesYearAllowed false [2005] [2001] [2009] 2005 2013 = true ∧
    -- Close remake: Show A (2020) vs Namesake B (2022)
    seriesYearAllowed false [2020] [2022] [2022] 2020 0 = false ∧
    -- Revival one year after original ended (2008–2013 vs 2014 revival): runEnd stays guarded by !hitsNamesake
    seriesYearAllowed false [2008] [2014] [2014] 2008 2013 = false ∧
    seriesYearAllowed false [2008] [2014] [2013] 2008 2013 = false ∧
    seriesYearAllowed false [2008] [] [2013] 2008 2013 = true ∧
    -- Identity confirmation: unambiguous 2005 confirms; close 2020 vs 2021 does NOT falsely confirm
    yearConfirmsIdentity [2005] [2024] [2005] = true ∧
    yearConfirmsIdentity [2005] [2024] [2024] = false ∧
    yearConfirmsIdentity [2005] [2024] [] = false ∧
    yearConfirmsIdentity [2020] [2021] [2020] = false := by
  decide

/-! ## Section 9: Adult / VR-180 stream safety on non-adult titles -/

/-- Whether a stream is dropped by adult/VR content markers before ranking.
    Viewer 18+ opt-in (`allowAdult`) is intentionally NOT an input: enabling 18+
    browsing never allows pornographic or stereoscopic VR-180 streams to pass on
    non-adult titles (such as `Arrival (2016)`). -/
def dropAdultOrVrStream (titleIsAdult titleIsVr streamHasAdult streamHasVr180 : Bool) : Bool :=
  (!titleIsAdult && streamHasAdult) || (!titleIsVr && streamHasVr180)

theorem non_adult_title_drops_adult_stream (titleIsVr streamHasVr180 : Bool) :
    dropAdultOrVrStream false titleIsVr true streamHasVr180 = true := by
  simp [dropAdultOrVrStream]

theorem non_vr_title_drops_vr180_stream (titleIsAdult streamHasAdult : Bool) :
    dropAdultOrVrStream titleIsAdult false streamHasAdult true = true := by
  simp [dropAdultOrVrStream]

/-- The title gate runs first, including for streams with no file name. -/
def blockStream (optIn titleAdult titleVr adultMarker vrMarker : Bool) : Bool :=
  (titleAdult && !optIn) || dropAdultOrVrStream titleAdult titleVr adultMarker vrMarker

theorem opt_in_never_weakens_normal_titles (optIn titleVr vr : Bool) :
    blockStream optIn false titleVr true vr = true := by
  simp [blockStream, non_adult_title_drops_adult_stream]

theorem adult_title_needs_opt_in (titleVr adult vr : Bool) :
    blockStream false true titleVr adult vr = true := by
  simp [blockStream]

theorem adult_title_allows_non_vr_adult_stream :
    blockStream true true false true false = false := rfl

/-- Film names come before language, instant availability and quality for usable,
    playable copies. Equal name evidence preserves the rest of the old order. -/
def withFilmPlacement (key : List Int) (offTitle : Bool) : List Int :=
  key.take 2 ++ (b2i (!offTitle) :: key.drop 2)

theorem film_name_before_cache (cfg : Config) (a b : Stream)
    (hu : isUsable cfg a = isUsable cfg b) (hp : a.playable = b.playable) :
    lexDesc (withFilmPlacement (rankKey cfg a) false) (withFilmPlacement (rankKey cfg b) true) = .lt ∧
    lexDesc (withFilmPlacement (headKey cfg a) false) (withFilmPlacement (headKey cfg b) true) = .lt := by
  simp [withFilmPlacement, rankKey, headKey, prefixKey, hu, hp, lexDesc, b2i]

theorem film_equal_placement_preserves (a b : Stream) (cfg : Config) (offTitle : Bool) :
    lexDesc (withFilmPlacement (rankKey cfg a) offTitle) (withFilmPlacement (rankKey cfg b) offTitle) =
    compareStream cfg a b := by
  simp [withFilmPlacement, compareStream, rankKey, prefixKey, lexDesc]

/-- Automatic choices must name the film, even when the only alternatives are manual. -/
def filmPool {α : Type} (offTitle : α → Bool) (xs : List α) : List α :=
  xs.filter (fun x => !offTitle x)

theorem film_pool_right_film {α : Type} (offTitle : α → Bool) (xs : List α) :
    ∀ x ∈ filmPool offTitle xs, offTitle x = false := by
  intro x hx
  simpa using (List.mem_filter.mp hx).2

theorem film_pool_solo {α : Type} (offTitle : α → Bool) (x : α) (h : offTitle x = true) :
    filmPool offTitle [x] = [] := by simp [filmPool, h]

/-- (REV 229) `compareHead`'s first steps: usable, decoded here, the right film, then (while casting) a sound the TV
    plays, then the rest of the key. -/
def castFilmKey (cfg : Config) (casting device : Bool) (snd : Sound) (offTitle : Bool) (s : Stream) : List Int :=
  b2i (isUsable cfg s) :: b2i device :: b2i (!offTitle) :: b2i (playableOn casting device snd) :: (rankKey cfg s).drop 2

/-- The right film in DTS comes before another film in AAC. -/
theorem cast_film_before_sound (cfg : Config) (casting d : Bool) (sa sb : Sound) (a b : Stream)
    (hu : isUsable cfg a = isUsable cfg b) :
    lexDesc (castFilmKey cfg casting d sa false a) (castFilmKey cfg casting d sb true b) = .lt := by
  simp [castFilmKey, hu, lexDesc, b2i]

/-- With nothing cast the order is the one from before. -/
theorem cast_film_key_off (cfg : Config) (sa sb : Sound) (oa ob : Bool) (a b : Stream) :
    lexDesc (castFilmKey cfg false a.playable sa oa a) (castFilmKey cfg false b.playable sb ob b) =
    lexDesc (withFilmPlacement (rankKey cfg a) oa) (withFilmPlacement (rankKey cfg b) ob) := by
  cases hp : a.playable <;> cases hq : b.playable <;> cases oa <;> cases ob <;>
    simp [castFilmKey, withFilmPlacement, rankKey, prefixKey, playableOn, lexDesc, b2i, hp, hq]

/-- (REV 229) While casting: the pick from the whole list ([all]) against the one with no torrents, which only play on
    the phone ([tv]). [lang] is `castLang`: 0 another film, then 1 another language, 2 a wanted one, 3 the one
    remembered for the series. [decodes]: what the TV shows (`decodesOn`). -/
def castChoose {α : Type} (decodes : α → Bool) (lang : α → Nat) (all : α) (tv : Option α) : α :=
  match tv with
  | some d => if (decodes d || !decodes all) && decide (lang all ≤ lang d) then d else all
  | none => all

/-- Leaving torrents out never costs the language, nor (language 0) the film. -/
theorem cast_choose_keeps_language {α : Type} (decodes : α → Bool) (lang : α → Nat) (all : α) (tv : Option α) :
    lang all ≤ lang (castChoose decodes lang all tv) := by
  cases tv with
  | none => exact Nat.le_refl _
  | some d =>
    simp only [castChoose]
    split
    · rename_i h
      simp only [Bool.and_eq_true, decide_eq_true_eq] at h
      exact h.2
    · exact Nat.le_refl _

theorem cast_choose_right_film {α : Type} (decodes offTitle : α → Bool) (lang : α → Nat) (all : α) (tv : Option α)
    (hl : ∀ x, lang x = 0 ↔ offTitle x = true) (h : offTitle all = false) :
    offTitle (castChoose decodes lang all tv) = false := by
  have hk := cast_choose_keeps_language decodes lang all tv
  cases hc : offTitle (castChoose decodes lang all tv) with
  | false => rfl
  | true =>
    have h0 := (hl _).mpr hc
    have ha : lang all = 0 := by omega
    simp [(hl all).mp ha] at h

theorem cast_choose_decodes {α : Type} (decodes : α → Bool) (lang : α → Nat) (all : α) (tv : Option α)
    (h : decodes all = true) : decodes (castChoose decodes lang all tv) = true := by
  cases tv with
  | none => exact h
  | some d =>
    simp only [castChoose]
    split
    · rename_i hc
      simp only [h, Bool.not_true, Bool.or_false, Bool.and_eq_true] at hc
      exact hc.1
    · exact h

/-- A stream the TV can reach, no worse in either, is the pick: no torrent takes its place. -/
theorem cast_choose_tv {α : Type} (decodes : α → Bool) (lang : α → Nat) (all d : α)
    (hd : decodes d = true) (hl : lang all ≤ lang d) : castChoose decodes lang all (some d) = d := by
  simp [castChoose, hd, hl]

/-- The quality rows of a cast: what each one plays. [top] is Vera's own pick for the TV, [best] the pick among the streams of that
    quality alone. Vera's pick stands for its own quality. Another quality's is offered only when it costs neither the language
    (`castLang`) nor, when [top] starts at once, the wait for a file the service hasn't got yet. -/
def castQualityPick {α : Type} (res lang : α → Nat) (instant : α → Bool) (q : Nat) (top : α) (best : Option α) : Option α :=
  if res top = q then some top
  else match best with
    | some b => if decide (lang top ≤ lang b) && (instant b || !instant top) then some b else none
    | none => none

theorem cast_quality_keeps_vera {α : Type} (res lang : α → Nat) (instant : α → Bool) (top : α) (best : Option α) :
    castQualityPick res lang instant (res top) top best = some top := by simp [castQualityPick]

/-- A row plays what it says. -/
theorem cast_quality_is_that_quality {α : Type} (res lang : α → Nat) (instant : α → Bool) (q : Nat) (top x : α) (best : Option α)
    (hb : ∀ b, best = some b → res b = q) (h : castQualityPick res lang instant q top best = some x) : res x = q := by
  unfold castQualityPick at h
  split at h
  · simp_all
  · split at h
    · split at h <;> simp_all
    · simp at h

/-- No row costs the language, nor the wait. -/
theorem cast_quality_no_worse {α : Type} (res lang : α → Nat) (instant : α → Bool) (q : Nat) (top x : α) (best : Option α)
    (h : castQualityPick res lang instant q top best = some x) :
    lang top ≤ lang x ∧ (instant top = true → instant x = true) := by
  unfold castQualityPick at h
  split at h
  · simp_all
  · split at h
    · split at h
      · rename_i hc
        simp only [Option.some.injEq] at h
        subst h
        simp only [Bool.and_eq_true, decide_eq_true_eq, Bool.or_eq_true, Bool.not_eq_true'] at hc
        exact ⟨hc.1, fun ht => by simpa [ht] using hc.2⟩
      · simp at h
    · simp at h

/-- The stand-ins for a stream in a tapped quality [q], in the order they're tried ([order]: Best match): first those of that quality
    that are as good a pick ([good]: a picture and sound the TV plays, language and ready), then the others, never one above it. -/
def castStandIns {α : Type} (res : α → Nat) (good : α → Bool) (order : List α → List α) (q : Nat) (pool : List α) : List α :=
  order (pool.filter fun x => res x == q && good x) ++ order (pool.filter fun x => decide (res x ≤ q) && !(res x == q && good x))

theorem cast_stand_ins_never_above {α : Type} (res : α → Nat) (good : α → Bool) (order : List α → List α) (q : Nat) (pool : List α)
    (ho : ∀ l x, x ∈ order l → x ∈ l) : ∀ x ∈ castStandIns res good order q pool, res x ≤ q := by
  intro x hx
  simp only [castStandIns, List.mem_append] at hx
  rcases hx with h | h
  · have := (List.mem_filter.mp (ho _ _ h)).2
    simp only [Bool.and_eq_true, beq_iff_eq] at this
    omega
  · have := (List.mem_filter.mp (ho _ _ h)).2
    simp only [Bool.and_eq_true, decide_eq_true_eq] at this
    exact this.1

/-- Another quality comes first only when nothing as good is left in the one tapped. -/
theorem cast_stand_ins_same_first {α : Type} (res : α → Nat) (good : α → Bool) (order : List α → List α) (q : Nat) (pool : List α)
    (ho : ∀ l x, x ∈ order l ↔ x ∈ l) (y : α) (hy : y ∈ pool) (hq : res y = q) (hg : good y = true) :
    ∃ x rest, castStandIns res good order q pool = x :: rest ∧ res x = q ∧ good x = true := by
  have hm : y ∈ order (pool.filter fun x => res x == q && good x) := (ho _ _).mpr (List.mem_filter.mpr ⟨hy, by simp [hq, hg]⟩)
  cases hl : order (pool.filter fun x => res x == q && good x) with
  | nil => simp [hl] at hm
  | cons x rest =>
    have hx : x ∈ order (pool.filter fun x => res x == q && good x) := by simp [hl]
    have := (List.mem_filter.mp ((ho _ _).mp hx)).2
    simp only [Bool.and_eq_true, beq_iff_eq] at this
    exact ⟨x, rest ++ order (pool.filter fun x => decide (res x ≤ q) && !(res x == q && good x)), by rw [castStandIns, hl]; rfl, this.1, this.2⟩

/-- The next episode on the TV: the quality tapped for this title ([asked]) holds while it's still the one that plays ([now]).
    The viewer's own switch to another stream, or a stand-in in another quality, ends it: 0 is no wish. -/
def castNextQuality (asked now : Nat) : Nat := if asked = now then asked else 0

theorem cast_next_quality_holds (q : Nat) : castNextQuality q q = q := by simp [castNextQuality]

theorem cast_next_quality_ends (asked now : Nat) (h : asked ≠ now) : castNextQuality asked now = 0 := by simp [castNextQuality, h]

def allowFilmCandidate (_hasNamed offTitle _spare : Bool) : Bool := !offTitle

theorem no_off_title_fallback (hasNamed : Bool) :
    allowFilmCandidate hasNamed true true = false := by simp [allowFilmCandidate]

theorem no_off_title_over_named (spare : Bool) :
    allowFilmCandidate true true spare = false := by simp [allowFilmCandidate]

/-- Appending a wrong-file rule never removes an existing rule, even at capacity. -/
def addWrongRule (rules : List String) (rule : String) : Option (List String) :=
  if rule ∈ rules then some rules
  else if rules.length < 40 then some (rules ++ [rule]) else none

theorem wrong_rule_preserves (rules next : List String) (old rule : String)
    (h : old ∈ rules) (added : addWrongRule rules rule = some next) : old ∈ next := by
  unfold addWrongRule at added
  split at added
  · cases added
    exact h
  · split at added
    · cases added
      exact List.mem_append_left _ h
    · contradiction

theorem clean_stream_never_dropped_by_adult_vr (titleIsAdult titleIsVr : Bool) :
    dropAdultOrVrStream titleIsAdult titleIsVr false false = false := by
  simp [dropAdultOrVrStream]

/-! ## Section 10: Dolby Vision (`veraPick.decodesDv`, `VeraDolbyVision.kt`)

A name says "Dolby Vision", seldom which profile. A remux is a disc's Profile 7, whose lower layer is plain HDR10. A name
that says HDR too is mostly Profile 8, also with a plain picture under it. Dolby Vision alone is mostly Profile 5, which
has none: without a decoder for it the colours are wrong. The player shows the plain picture of the first two
(Media3 for Profile 8, `VeraDolbyVision` for Profile 7), so only those are for a device without Dolby Vision. -/

inductive DvProfile where
  | p5 | p7 | p8
  deriving Repr, DecidableEq

/-- What the name of a Dolby Vision stream says besides that: `nameSaysHdr`, `nameSaysRemux`, 2160p. -/
structure DvName where
  hdr   : Bool
  remux : Bool
  uhd   : Bool
  deriving Repr, DecidableEq

/-- `veraDecoders`: [noDv], [noHevc4k] when `dv`, `hevc4k10` are there and false. [profiles]: `dv5`, `dv7`, `dv8`. None from
    an older app, whose player doesn't show Profile 7's plain picture, and from decoders that don't tell their profiles. -/
structure DvDevice where
  noDv     : Bool
  noHevc4k : Bool
  profiles : Option (DvProfile → Bool)

def likelyProfile (s : DvName) : DvProfile :=
  if s.remux then .p7 else if s.hdr then .p8 else .p5

/-- Whether the player shows a file of this profile in its right colours: as Dolby Vision, or the plain picture under it. -/
def dvShown (decodes : DvProfile → Bool) (hevc : Bool) : DvProfile → Bool
  | .p5 => decodes .p5
  | p => decodes p || hevc

/-- `veraPick.decodesDv`, branch by branch. (A list for a TV never asks it: `castShows`) -/
def decodesDv (dev : DvDevice) (s : DvName) : Bool :=
  match dev.profiles with
  | some has =>
    if !s.hdr && !s.remux then has .p5
    else (if s.remux then has .p7 else has .p8) || !(s.uhd && dev.noHevc4k)
  | none => !dev.noDv

/-- A stream is allowed exactly when the player shows what its name most likely is. -/
theorem dv_allowed_iff_shown (dev : DvDevice) (has : DvProfile → Bool) (s : DvName) (h : dev.profiles = some has) :
    decodesDv dev s = dvShown has (!(s.uhd && dev.noHevc4k)) (likelyProfile s) := by
  obtain ⟨hdr, remux, uhd⟩ := s
  cases hdr <;> cases remux <;> simp [decodesDv, likelyProfile, dvShown, h]

/-- An older app, and decoders that don't tell, get the answer from before: only whether there is Dolby Vision at all. -/
theorem dv_without_profiles_as_before (dev : DvDevice) (s : DvName) (h : dev.profiles = none) :
    decodesDv dev s = !dev.noDv := by
  simp [decodesDv, h]

/-- Nothing goes to a TV because this phone shows Dolby Vision, or the plain picture under it. -/
theorem dv_never_first_on_a_tv (dev : DvDevice) (s : DvName) (c : Codec) : decodesOn true (decodesDv dev s) c true = false := by
  simp [decodesOn, castShows]

/-- Without any Dolby Vision, with 4K HEVC: a remux and one that says HDR too are allowed, Dolby Vision alone isn't. -/
theorem dv_on_a_device_without (dev : DvDevice) (s : DvName) (h : dev.profiles = some fun _ => false) (h4k : dev.noHevc4k = false) :
    decodesDv dev s = (s.hdr || s.remux) := by
  obtain ⟨hdr, remux, uhd⟩ := s
  cases hdr <;> cases remux <;> simp [decodesDv, h, h4k]

/-- Dolby Vision alone is only ever allowed with a decoder for Profile 5, whatever else there is. -/
theorem dv_alone_needs_p5 (dev : DvDevice) (has : DvProfile → Bool) (uhd : Bool) (h : dev.profiles = some has) :
    decodesDv dev ⟨false, false, uhd⟩ = has .p5 := by
  simp [decodesDv, h]

/-- The plain picture needs a decoder too: in 4K, none without 4K HEVC. -/
theorem dv_plain_picture_needs_hevc (dev : DvDevice) (s : DvName) (h : dev.profiles = some fun _ => false)
    (h4k : dev.noHevc4k = true) (hs : s.uhd = true) : decodesDv dev s = false := by
  obtain ⟨hdr, remux, uhd⟩ := s
  simp only at hs
  subst hs
  cases hdr <;> cases remux <;> simp [decodesDv, h, h4k]

/-- A decoder more never takes a stream away. -/
theorem dv_more_is_no_less (noDv lack lackLess : Bool) (few more : DvProfile → Bool) (s : DvName)
    (hp : ∀ p, few p = true → more p = true) (hh : lack = false → lackLess = false)
    (h : decodesDv ⟨noDv, lack, some few⟩ s = true) : decodesDv ⟨noDv, lackLess, some more⟩ s = true := by
  have h5 := hp .p5
  have h7 := hp .p7
  have h8 := hp .p8
  obtain ⟨hdr, remux, uhd⟩ := s
  cases hdr <;> cases remux <;> cases uhd <;> cases lack <;> cases lackLess <;> simp_all [decodesDv]

/-- `VeraDolbyVision.shows7`: whether a Profile 7 video is left as it is, for the device's Dolby Vision decoder. [decodes],
    [display]: none when the device doesn't tell. [hevc]: a decoder plays the plain picture, by its profile, level and size. -/
def leftAsDv (decodes display : Option Bool) (hevc : Bool) : Bool :=
  match decodes with
  | none => true
  | some false => false
  | some true => display != some false || !hevc

/-- A device that says it has no decoder for Profile 7 always gets the plain picture. -/
theorem no_p7_decoder_falls_back (display : Option Bool) (hevc : Bool) : leftAsDv (some false) display hevc = false := rfl

/-- One that has it, or doesn't tell, loses Dolby Vision only when its display is known to show none and the plain
    picture is known to play: what works today goes on working. -/
theorem p7_decoder_kept (decodes display : Option Bool) (hevc : Bool) (hd : decodes ≠ some false)
    (h : leftAsDv decodes display hevc = false) : decodes = some true ∧ display = some false ∧ hevc = true := by
  rcases decodes with _ | _ | _ <;> rcases display with _ | _ | _ <;> cases hevc <;> simp_all [leftAsDv]

end VeraPicker

/-! ## Fixture for `vera/test/netbudget-spec.test.mjs`: "Target resolution" between two streams equal in everything else
    (`lean --run vera/proofs/PickerSpec.lean > vera/test/fixtures/picker-target.json`) -/

open VeraPicker in
def main : IO Unit := do
  let ress : List Nat := [0, 480, 720, 1080, 1440, 2160]
  let mut out : Array String := #[]
  for t in [0, 720, 1080, 2160] do
    for a in ress do
      for b in ress do
        let ka := [targetGroup t a, targetDist t a]
        let kb := [targetGroup t b, targetDist t b]
        let ord := match lexDesc ka kb with | .lt => -1 | .gt => 1 | .eq => 0
        out := out.push s!"\{\"target\":{t},\"a\":{a},\"b\":{b},\"order\":{ord}}"
  let mut settled : Array String := #[]
  for t in [0, 720, 1080, 2160] do
    for limit in [480, 720, 1080, 2160, 4320] do
      for res in ress do
        if res ≤ limit then
          settled := settled.push s!"\{\"target\":{t},\"limit\":{limit},\"res\":{res},\"settled\":{settledRes t limit res}}"
  -- quickStart over every combination of the facts it reads (a ready, usable, playable stream within the cap)
  let mut quick : Array String := #[]
  for t in [0, 1080] do
    for limit in [0, 720, 1080] do
      for res in [720, 1080, 2160] do
        for lang in [0, 1] do
          for multi in [false, true] do
            for lesser in [false, true] do
              for rules in [false, true] do
                for pref in [false, true] do
                 for remembered in [false, true] do
                  let cfg : Config := ⟨limit, true, 0, true, t, 0, false⟩
                  let st : Stream := ⟨0, false, false, false, false, true, res, true, 0, false, lang, 0, multi, lesser, 0, 0,
                    false, 0, 0, false, false, 0, pref, false, 2⟩
                  quick := quick.push s!"\{\"target\":{t},\"limit\":{limit},\"res\":{res},\"lang\":{lang},\"multiEp\":{multi},\"lesser\":{lesser},\"rules\":{rules},\"preferred\":{pref},\"remembered\":{remembered},\"quick\":{quickStart cfg remembered rules st}}"
  -- (REV 144) a failed kind's count over time (`effFails`), and whether a remembered choice is still fresh (`fresh`)
  let day : Nat := 86400000
  let ages : List Nat := [0, 1, day, 3 * day - 1, 3 * day, 6 * day, 9 * day, 29 * day, 30 * day, 30 * day + 1, 31 * day]
  let mut fails : Array String := #[]
  for f in [0, 1, 2, 3, 4, 5, 6] do
    for age in ages do
      let e : FailEntry := ⟨[.atmos], f, 1000000000000⟩
      fails := fails.push s!"\{\"fails\":{f},\"age\":{age},\"counted\":{effFails e (1000000000000 + age)}}"
  let mut mem : Array String := #[]
  for saved in [0, 1000000000000] do
    for age in ages do
      mem := mem.push s!"\{\"savedAt\":{saved},\"now\":{1000000000000 + age},\"fresh\":{fresh (1000000000000 + age) ⟨saved⟩}}"
  -- (REV 146) whether a file is a film's clip (`clipOf`), boundaries included: replayed through describeStream
  let mut clips : Array String := #[]
  for film in [false, true] do
    for rk in [false, true] do
      for res in [480, 720, 1080, 1440, 2160] do
        for rt in [0, 600, 7200, 10380] do
          for sz in [0, 1, 300, 405, 540, 763, 874, 1320, 1350, 4670, 7160] do
            for st in [0, 1, 55, 405, 687, 1200, 1201, 1800, 1801] do
              clips := clips.push s!"\{\"film\":{film},\"runtimeKnown\":{rk},\"res\":{res},\"runtime\":{rt},\"sizeMB\":{sz},\"stated\":{st},\"clip\":{clipOf film rk res sz st rt}}"
  -- Dolby Vision by name and device (`decodesDv`), every combination, here and for a TV: replayed through veraPick.decodes
  let mut dvs : Array String := #[]
  let known := (List.range 8).map fun n => some (n % 2 == 1, n / 2 % 2 == 1, n / 4 == 1)
  for casting in [false, true] do
    for noDv in [false, true] do
      for noHevc4k in [false, true] do
        for has in none :: known do
          for hdr in [false, true] do
            for remux in [false, true] do
              for uhd in [false, true] do
                let profiles := has.map fun (p5, p7, p8) => fun | DvProfile.p5 => p5 | .p7 => p7 | .p8 => p8
                let told := match has with | none => "null" | some (p5, p7, p8) => s!"[{p5},{p7},{p8}]"
                dvs := dvs.push s!"\{\"casting\":{casting},\"dv\":{!noDv},\"hevc4k10\":{!noHevc4k},\"profiles\":{told},\"hdr\":{hdr},\"remux\":{remux},\"uhd\":{uhd},\"ok\":{decodesOn casting (decodesDv ⟨noDv, noHevc4k, profiles⟩ ⟨hdr, remux, uhd⟩) .unstated true}}"
  IO.println s!"\{\"spec\":\"vera/proofs/PickerSpec.lean\",\"target\":[{",".intercalate out.toList}],\"settled\":[{",".intercalate settled.toList}],\"quick\":[{",".intercalate quick.toList}],\"fails\":[{",".intercalate fails.toList}],\"memory\":[{",".intercalate mem.toList}],\"clips\":[{",".intercalate clips.toList}],\"dolbyVision\":[{",".intercalate dvs.toList}]}"
