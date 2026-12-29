/- Audio from another copy of the same episode or film (phone player: BorrowRules.kt, BorrowedAudio.kt; page:
   vera/playback/borrow-audio.js). The viewer picks a language the video doesn't have. Another copy that does is looked
   at: when its length matches, only its sound is read and played with the picture that's on; otherwise the player
   switches to a copy with that language, as Quality does. The sound is read out of a file that mixes it with the
   picture, in many small pieces, and some hosts lock an address out that asks too often: how often it may ask is
   bounded here. Losing the borrowed sound always goes back to the video's own and never ends the video. -/
namespace BorrowAudio

/-! ## 1. Which copies may lend their sound -/

inductive Verdict | allow | deny | unavailable deriving DecidableEq

structure Copy where
  verdict : Verdict       -- the 18+ check (AdultSafetySpec), asked when the viewer picks
  names : Bool            -- it says it has the language
  web : Bool              -- a plain link to one file (no torrent, no HLS)
  ready : Bool            -- not one a debrid service would first have to download
  rightTitle : Bool       -- it names this title and episode
  cam : Bool              -- filmed in a cinema
  deriving DecidableEq

def lends (c : Copy) : Bool :=
  decide (c.verdict = .allow) && c.names && c.web && c.ready && c.rightTitle && !c.cam

theorem lends_allowed (c : Copy) (h : lends c = true) : c.verdict = .allow := by
  simp [lends] at h; exact h.1.1.1.1.1

theorem never_starts_a_download (c : Copy) (h : c.ready = false) : lends c = false := by simp [lends, h]

/-- Each hop of a range request has to pass both the destination and the response filename check.
    Once blocked, a copy joins the exclusions for a whole-video switch as well as losing its sound. -/
def permitted (hops : List (Bool × Bool)) : Bool := hops.all fun h => h.1 && h.2

def mayUse (eligible : Bool) (hops : List (Bool × Bool)) : Bool := eligible && permitted hops

theorem blocked_hop_excluded (eligible : Bool) (before after : List (Bool × Bool)) (path file : Bool)
    (blocked : path = false ∨ file = false) :
    mayUse eligible (before ++ (path, file) :: after) = false := by
  rcases blocked with h | h <;> simp [mayUse, permitted, h]

theorem blocked_title_not_restored (hops : List (Bool × Bool)) : mayUse false hops = false := rfl

/-- A Viewer may turn 18+ off while a borrowed track is being loaded. -/
def stillAllowed (marked enabled : Bool) := !marked || enabled
theorem revoked_while_loading : stillAllowed true false = false := rfl

/-! ## 2. What opening one found -/

/-- Milliseconds. 23 of 23 web releases whose lengths were this close lined up as they are; of those further apart, half
    didn't (measured 2026-12-27). -/
def closeMs : Nat := 500

def sameLength (video copy : Nat) : Bool :=
  decide (0 < video) && decide (0 < copy) && decide (video ≤ copy + closeMs) && decide (copy ≤ video + closeMs)

theorem sameLength_symm (a b : Nat) : sameLength a b = sameLength b a := by
  unfold sameLength
  cases decide (0 < a) <;> cases decide (0 < b) <;> cases decide (a ≤ b + closeMs) <;> cases decide (b ≤ a + closeMs) <;> rfl

/-- An addon's two-minute "still downloading" video is no copy of an episode. -/
theorem placeholder_never_fits (video : Nat) (h : 130000 ≤ video) : sameLength video 120000 = false := by
  have : ¬ video ≤ 120000 + closeMs := by unfold closeMs; omega
  simp [sameLength, this]

theorem unknown_length_never_fits (n : Nat) : sameLength 0 n = false ∧ sameLength n 0 = false := by
  simp [sameLength]

structure Found where
  opened : Bool           -- its link answered and its tracks could be read
  spoken : Bool           -- a track in the language, of a kind this phone plays, that isn't a commentary
  length : Nat
  pieces : Bool           -- its host sends many small pieces for one request
  deriving DecidableEq

def fits (video : Nat) (f : Found) : Bool := f.opened && f.spoken && sameLength video f.length && f.pieces

inductive Answer
  | borrow (at_ : Nat)    -- the sound of the copy at this place in the list
  | switch                -- play a copy with the language instead
  | stay                  -- nothing found: the video goes on as it was
  deriving DecidableEq

def firstFit (video : Nat) : List Found → Option Nat
  | [] => none
  | f :: rest => if fits video f then some 0 else (firstFit video rest).map (· + 1)

def answer (video : Nat) (found : List Found) (canSwitch : Bool) : Answer :=
  match firstFit video found with
  | some i => .borrow i
  | none => if canSwitch then .switch else .stay

theorem firstFit_fits (video : Nat) : ∀ (l : List Found) (i : Nat), firstFit video l = some i →
    ∃ f, l[i]? = some f ∧ fits video f = true
  | [], i, h => by simp [firstFit] at h
  | f :: rest, i, h => by
    unfold firstFit at h
    split at h
    · rename_i hf; cases h; exact ⟨f, by simp, hf⟩
    · cases hr : firstFit video rest with
      | none => simp [hr] at h
      | some j =>
        simp [hr] at h; subst h
        obtain ⟨g, hg, hfit⟩ := firstFit_fits video rest j hr
        exact ⟨g, by simpa using hg, hfit⟩

/-- Sound is only borrowed from a copy as long as the video. -/
theorem borrowed_lines_up (video : Nat) (l : List Found) (s : Bool) (i : Nat) (h : answer video l s = .borrow i) :
    ∃ f, l[i]? = some f ∧ sameLength video f.length = true ∧ f.spoken = true := by
  unfold answer at h
  split at h
  · rename_i j hj
    cases h
    obtain ⟨f, hf, hfit⟩ := firstFit_fits video l _ hj
    simp [fits] at hfit
    exact ⟨f, hf, hfit.1.2, hfit.1.1.2⟩
  · split at h <;> cases h

theorem firstFit_none (video : Nat) : ∀ l : List Found, firstFit video l = none → ∀ f ∈ l, fits video f = false
  | [], _, f, hf => by simp at hf
  | g :: rest, h, f, hf => by
    unfold firstFit at h
    split at h
    · cases h
    · rename_i hg
      have hr : firstFit video rest = none := by simpa using h
      cases List.mem_cons.mp hf with
      | inl e => subst e; simpa using hg
      | inr m => exact firstFit_none video rest hr f m

/-- The picture is only given up when no copy could lend its sound. -/
theorem switch_is_last (video : Nat) (l : List Found) (s : Bool) (h : answer video l s = .switch) :
    ∀ f ∈ l, fits video f = false := by
  unfold answer at h
  split at h
  · cases h
  · rename_i hn; exact firstFit_none video l hn

/-- A copy to play instead, with what opening it found (`none`: it wasn't opened). [lacks]: its tracks were read, and none of
    them is in the language in a kind this phone plays, whatever its name says. -/
structure Instead where
  opened : Bool
  lacks : Bool
  deriving DecidableEq

def maySwitch (c : Instead) : Bool := !(c.opened && c.lacks)

def switchTo (l : List Instead) : Option Instead := l.find? maySwitch

/-- The player never goes on with a file that was just seen not to have the language. -/
theorem never_switches_to_one_without_it (l : List Instead) (c : Instead) (h : switchTo l = some c) :
    (c.opened && c.lacks) = false := by
  have := List.find?_some h
  unfold maySwitch at this
  cases hx : (c.opened && c.lacks) <;> simp_all

/-- And gives up only when that's true of all of them. -/
theorem stays_only_without_any (l : List Instead) (h : switchTo l = none) : ∀ c ∈ l, c.opened = true ∧ c.lacks = true := by
  intro c hc
  have := List.find?_eq_none.mp h c hc
  simpa [maySwitch] using this

/-! ## 3. How often a host is asked

  A bucket of `most` requests that fills by one a second. Times in milliseconds, the bucket in thousandths of a request. -/

def most : Nat := 150
def full : Nat := most * 1000
def one : Nat := 1000

inductive Tick | wait (ms : Nat) | ask deriving DecidableEq

/-- Asking with less than a whole request in the bucket doesn't happen: the reader waits. -/
def tick (left : Nat) : Tick → Nat × Nat    -- what's left, requests sent
  | .wait ms => (min full (left + ms), 0)
  | .ask => if one ≤ left then (left - one, 1) else (left, 0)

def run (left : Nat) : List Tick → Nat × Nat
  | [] => (left, 0)
  | t :: rest => let a := tick left t; let b := run a.1 rest; (b.1, a.2 + b.2)

def lasted : List Tick → Nat
  | [] => 0
  | .wait ms :: rest => ms + lasted rest
  | .ask :: rest => lasted rest

theorem run_bound : ∀ (l : List Tick) (left : Nat), (run left l).1 + one * (run left l).2 ≤ left + lasted l
  | [], left => by simp [run, lasted]
  | .wait ms :: rest, left => by
    have h := run_bound rest (min full (left + ms))
    simp only [run, tick, lasted, one, Nat.zero_add] at *
    omega
  | .ask :: rest, left => by
    simp only [run, tick, lasted]
    split
    · have h := run_bound rest (left - one)
      simp only [one] at *; omega
    · have h := run_bound rest left
      simp only [one] at *; omega

theorem run_full : ∀ (l : List Tick) (left : Nat), left ≤ full → (run left l).1 ≤ full
  | [], _, h => by simpa [run] using h
  | .wait ms :: rest, left, _ => by
    have h : min full (left + ms) ≤ full := Nat.min_le_left _ _
    simpa only [run, tick] using run_full rest (min full (left + ms)) h
  | .ask :: rest, left, h => by
    simp only [run, tick]
    split
    · exact run_full rest (left - one) (Nat.le_trans (Nat.sub_le _ _) h)
    · exact run_full rest left h

theorem from_any_bucket (left : Nat) (minute : List Tick) (hl : left ≤ full) (h : lasted minute ≤ 60000) :
    (run left minute).2 ≤ 210 := by
  have h2 := run_bound minute left
  generalize run left minute = r at *
  unfold full most at hl
  unfold one at h2
  omega

/-- In any minute, whatever was asked before it, at most 210 requests go to one host. TorBox locks an address out at about
    300. -/
theorem under_the_limit (first : Nat) (before minute : List Tick) (hf : first ≤ full) (h : lasted minute ≤ 60000) :
    (run (run first before).1 minute).2 ≤ 210 :=
  from_any_bucket _ minute (run_full before first hf) h

/-! ## 4. What is read next

  An MKV has no index of its sound, so a reader steps from block to block; to make that worth a request, many places in the
  file are read side by side. Whenever little sound is ahead of the picture, the file is read whole from there instead, out of
  one answer that stays open (a stream) until there's enough. -/

def frontMs : Nat := 15000
/-- A stream goes on until there's this much, or it would be opened again a moment later. -/
def enoughMs : Nat := frontMs + 5000
/-- Less than this ahead, and the file is read whole. `streams`: a stream is open. -/
def limit (streams : Bool) : Nat := if streams then enoughMs else frontMs
def sideBySide : Nat := 100
/-- Kept back for the next stretch when it's needed at once. -/
def reserve : Nat := 20 * one

inductive Read | whole | round (places : Nat) | widen | rest deriving DecidableEq

/-- `ahead`: sound without a gap from where the video is. `open_`: places begun and not finished. `low`: how little ahead
    starts a new lot. -/
def next (ahead low left open_ : Nat) (more streams : Bool) : Read :=
  if ahead < limit streams then
    (if open_ = 0 ∧ !more then .rest else if open_ = 0 then .widen else .whole) else
  if open_ > 0 then (if left < reserve then .rest else .round (min open_ sideBySide)) else
  if more ∧ ahead < low then .widen else .rest

theorem front_le (streams : Bool) : frontMs ≤ limit streams := by
  cases streams
  · exact Nat.le_refl _
  · exact Nat.le_add_right _ _

theorem urgent_reads_whole (ahead low left open_ : Nat) (more streams : Bool) (h : ahead < frontMs) (ho : 0 < open_) :
    next ahead low left open_ more streams = .whole := by
  have h1 : open_ ≠ 0 := by omega
  have h2 := Nat.lt_of_lt_of_le h (front_le streams)
  simp [next, h1, h2]

theorem round_is_small (ahead low left open_ n : Nat) (more streams : Bool) (h : next ahead low left open_ more streams = .round n) :
    0 < n ∧ n ≤ 100 ∧ reserve ≤ left := by
  unfold next at h
  split at h
  · split at h
    · cases h
    · split at h <;> cases h
  · split at h
    · split at h
      · cases h
      · cases h; simp only [sideBySide]; refine ⟨?_, ?_, ?_⟩ <;> omega
    · split at h <;> cases h

/-- With sound still to come and little of it ahead, it never rests. -/
theorem never_idle_when_short (ahead low left open_ : Nat) (more streams : Bool) (h : ahead < frontMs) (hm : 0 < open_ ∨ more = true) :
    next ahead low left open_ more streams ≠ .rest := by
  have h2 := Nat.lt_of_lt_of_le h (front_le streams)
  unfold next
  rw [ite_eq_left h2]
  split
  · rename_i hc
    cases hm with
    | inl a => omega
    | inr a => simp [a] at hc
  · split <;> simp

/-! ### How much is ahead

  From where the player is, which it's told apart from what was read: while the sound is only being loaded, nobody reads it,
  and its first stays where it is as the video goes on. Milliseconds. -/

/-- `last`: the end of what's loaded. `first`: the next one the player reads. `place`: where the player is. -/
def ahead (last first place : Nat) : Nat := last - max first place

theorem never_more_than_the_player_has (last first place : Nat) : ahead last first place ≤ last - place := by
  unfold ahead; omega

/-- As long as the player can't turn to the sound yet (`readyMs`, section 7), it's read as fast as it comes. -/
theorem hurries_until_ready (last first place low left open_ : Nat) (more streams : Bool) (h : last - place < 3500) (ho : 0 < open_) :
    next (ahead last first place) low left open_ more streams = .whole := by
  apply urgent_reads_whole _ _ _ _ _ _ _ ho
  have := never_more_than_the_player_has last first place
  unfold frontMs
  omega

/-- Measured from the first one it stopped hurrying: here the player has a second. -/
theorem from_the_first_it_did_not : next (ahead 20000 0 0) 60000 full 3 true false ≠ .whole ∧
    next (ahead 20000 0 19000) 60000 full 3 true false = .whole := by
  constructor
  · have h : ¬ ahead 20000 0 0 < limit false := by show ¬ 20000 - max 0 0 < 15000; omega
    have r : ¬ full < reserve := by show ¬ 150 * 1000 < 20 * 1000; omega
    rw [next, ite_eq_right h, ite_eq_left (by omega), ite_eq_right r]
    exact Read.noConfusion
  · exact hurries_until_ready _ _ _ _ _ _ _ _ (by omega) (by omega)

/-! ### How often a stream is opened

  An open counts as a request like any other (section 3). It also takes a new connection, so it shouldn't happen every moment:
  this model counts buffer-driven opens during uninterrupted loading. Seeks, track changes and HTTP retries are outside it. -/

structure Front where
  ahead : Nat
  streams : Bool
  opens : Nat

inductive Move
  | look                -- the rule is asked, and followed
  | heard (ms : Nat)
  | loaded (ms : Nat)

def move (f : Front) : Move → Front
  | .look =>
    if f.ahead < limit f.streams then ⟨f.ahead, true, f.opens + (if f.streams then 0 else 1)⟩
    else ⟨f.ahead, false, f.opens⟩
  | .heard ms => { f with ahead := f.ahead - ms }
  | .loaded ms => { f with ahead := f.ahead + ms }

def moves (f : Front) (l : List Move) : Front := l.foldl move f

def heardIn : List Move → Nat
  | [] => 0
  | .heard ms :: rest => ms + heardIn rest
  | _ :: rest => heardIn rest

/-- What was already heard toward the next open -/
def toward (f : Front) : Nat := if f.streams then 0 else enoughMs - f.ahead

theorem opens_bound : ∀ (l : List Move) (f : Front), (moves f l).opens * 5000 ≤ f.opens * 5000 + toward f + heardIn l
  | [], f => by simp [moves, heardIn]
  | m :: rest, f => by
    have h := opens_bound rest (move f m)
    have e : moves f (m :: rest) = moves (move f m) rest := rfl
    rw [e]
    refine Nat.le_trans h ?_
    obtain ⟨a, s, o⟩ := f
    have opened : ∀ (front enough heard : Nat), enough = front + 5000 → a < front →
        (o + 1) * 5000 + 0 + heard ≤ o * 5000 + (enough - a) + heard := by omega
    have closed : ∀ (enough heard : Nat), ¬ a < enough → o * 5000 + (enough - a) + heard ≤ o * 5000 + 0 + heard := by omega
    have on : ∀ (enough ms heard : Nat), o * 5000 + (enough - (a - ms)) + heard ≤ o * 5000 + (enough - a) + (ms + heard) := by omega
    have off : ∀ (enough ms heard : Nat), o * 5000 + (enough - (a + ms)) + heard ≤ o * 5000 + (enough - a) + heard := by omega
    cases m with
    | look =>
      by_cases c : a < limit s
      · rw [show move ⟨a, s, o⟩ .look = ⟨a, true, o + (if s then 0 else 1)⟩ from ite_eq_left c]
        cases s
        · exact opened frontMs enoughMs (heardIn rest) rfl c
        · exact Nat.le_refl _
      · rw [show move ⟨a, s, o⟩ .look = ⟨a, false, o⟩ from ite_eq_right c]
        cases s
        · exact Nat.le_refl _
        · exact closed enoughMs (heardIn rest) c
    | heard ms =>
      cases s
      · exact on enoughMs ms (heardIn rest)
      · show o * 5000 + 0 + heardIn rest ≤ o * 5000 + 0 + (ms + heardIn rest)
        exact Nat.add_le_add_left (Nat.le_add_left _ _) _
    | loaded ms =>
      cases s
      · exact off enoughMs ms (heardIn rest)
      · exact Nat.le_refl _

/-- Once the buffer has been filled, each buffer-driven open costs at least another five seconds of playback. -/
theorem seldom_opened (l : List Move) (a : Nat) (h : enoughMs ≤ a) : (moves ⟨a, false, 0⟩ l).opens * 5000 ≤ heardIn l := by
  have b := opens_bound l ⟨a, false, 0⟩
  have t : toward ⟨a, false, 0⟩ = 0 := Nat.sub_eq_zero_of_le h
  rw [t] at b
  simpa only [Nat.zero_mul, Nat.zero_add] using b

/-! ### Stopping an open response

  The loader alone opens and closes bodies. On a seek or deselection the controller cancels the call and marks its state
  for reset. A restart releases that response before reading again, even when a seek uses already buffered samples. -/

inductive Body | waiting | reading | canceled deriving DecidableEq

def stopBody : Body → Body
  | .waiting => .waiting
  | _ => .canceled

def loaderReset : Body → Body
  | .canceled => .waiting
  | b => b

def beginBody : Body → Body
  | .waiting => .reading
  | b => b

theorem stop_prevents_reuse (b : Body) : beginBody (stopBody b) ≠ .reading ↔ b ≠ .waiting := by
  cases b <;> decide

theorem restart_releases_first (b : Body) : loaderReset (stopBody b) = .waiting := by
  cases b <;> rfl

/-! ### From cluster to cluster

  The index only names clusters that begin with a keyframe, and up to ten seconds of others can follow each. The head of a
  cluster says how long it is, so where the next one begins is known before its blocks are gone through, and both are read
  side by side. A length can be wrong, or not be there: the place it leads to is only used when a cluster begins there, and
  what was read from it only when the blocks before it end there exactly.

  `size p`: how far it is from what stands at byte `p` of the file to the next, less one. (For a cluster: to its first part.) -/

/-- Every place a reader comes by that steps from `at_` to `end_` -/
def walk (size : Nat → Nat) (at_ end_ : Nat) : List Nat :=
  if at_ < end_ then at_ :: walk size (at_ + size at_ + 1) end_ else []
termination_by end_ - at_

/-- Where it stands once it's at `hop` or past it -/
def lands (size : Nat → Nat) (at_ hop : Nat) : Nat :=
  if at_ < hop then lands size (at_ + size at_ + 1) hop else at_
termination_by hop - at_

theorem walk_in_two (size : Nat → Nat) (at_ hop end_ : Nat) (h : hop ≤ end_) :
    walk size at_ end_ = walk size at_ hop ++ walk size (lands size at_ hop) end_ := by
  by_cases c : at_ < hop
  · have ih := walk_in_two size (at_ + size at_ + 1) hop end_ h
    have c2 : at_ < end_ := by omega
    rw [walk, ite_eq_left c2, ih]
    conv => rhs; rw [walk, ite_eq_left c, lands, ite_eq_left c]
    rfl
  · conv => rhs; rw [walk, ite_eq_right c, lands, ite_eq_right c]
    rfl
termination_by hop - at_

/-- What the reader hands out, with the lengths' word for where clusters begin (`hops`): each stretch by itself, and on from
    where the one before really ended when that's somewhere else. -/
def lanes (size : Nat → Nat) (at_ end_ : Nat) : List Nat → List Nat
  | [] => walk size at_ end_
  | hop :: rest =>
    if hop < end_ then
      walk size at_ hop ++ (if lands size at_ hop = hop then lanes size hop end_ rest else walk size (lands size at_ hop) end_)
    else walk size at_ end_

/-- Whatever the lengths say, the same blocks come out as without them. -/
theorem lanes_find_the_same (size : Nat → Nat) (end_ : Nat) : ∀ (hops : List Nat) (at_ : Nat),
    lanes size at_ end_ hops = walk size at_ end_
  | [], _ => rfl
  | hop :: rest, at_ => by
    unfold lanes
    split
    · rename_i h
      rw [walk_in_two size at_ hop end_ (Nat.le_of_lt h)]
      split
      · rename_i e; rw [lanes_find_the_same size end_ rest hop, e]
      · rfl
    · rfl

theorem walk_from (size : Nat → Nat) (at_ end_ : Nat) : ∀ p ∈ walk size at_ end_, at_ ≤ p ∧ p < end_ := by
  intro p hp
  rw [walk] at hp
  split at hp
  · rename_i h
    cases List.mem_cons.mp hp with
    | inl e => subst e; exact ⟨Nat.le_refl _, h⟩
    | inr m => have := walk_from size (at_ + size at_ + 1) end_ p m; omega
  · cases hp
termination_by end_ - at_

/-- In the file's order, and none twice. -/
theorem in_order (size : Nat → Nat) (at_ end_ : Nat) (hops : List Nat) : (lanes size at_ end_ hops).Pairwise (· < ·) := by
  rw [lanes_find_the_same]
  exact go at_
where
  go (at_ : Nat) : (walk size at_ end_).Pairwise (· < ·) := by
    rw [walk]
    split
    · refine List.Pairwise.cons ?_ (go (at_ + size at_ + 1))
      intro p hp
      have := walk_from size _ end_ p hp
      omega
    · exact List.Pairwise.nil
  termination_by end_ - at_

/-- Requests to go through clusters of so many blocks: each step of all of them is one, and a cluster is found with the first
    step in the one before. -/
def rounds : List Nat → Nat
  | [] => 0
  | blocks :: rest => max blocks (1 + rounds rest)

/-- About as many as its longest cluster has blocks, not as many as all of them together. -/
theorem rounds_of_the_longest : ∀ (l : List Nat) (most : Nat), (∀ n ∈ l, n ≤ most) → rounds l ≤ l.length + most
  | [], _, _ => by simp [rounds]
  | n :: rest, most, h => by
    have h1 := rounds_of_the_longest rest most (fun x hx => h x (List.mem_cons_of_mem _ hx))
    have h2 := h n (by simp)
    simp only [rounds, List.length_cons]
    omega

theorem never_more_rounds : ∀ l : List Nat, (∀ n ∈ l, 0 < n) → rounds l ≤ l.sum
  | [], _ => by simp [rounds]
  | n :: rest, h => by
    have h1 := never_more_rounds rest (fun x hx => h x (List.mem_cons_of_mem _ hx))
    have h2 := h n (by simp)
    simp only [rounds, List.sum_cons]
    omega

/-! ## 5. The player -/

inductive Sound
  | own                       -- the video's own
  | getting (turn : Nat)      -- the video's own plays on while another copy is looked at
  | borrowed (turn : Nat)
  deriving DecidableEq

structure Player where
  sound : Sound := .own
  turn : Nat := 0
  playing : Bool := true      -- the player is open
  moved : Bool := false       -- it closed to go on with another copy
  deriving DecidableEq

inductive Event
  | pick                      -- a language from another copy
  | pickOwn                   -- one of the video's own tracks
  | found (turn : Nat) (a : Answer)
  | lost (turn : Nat)         -- the other copy's link failed, or its sound didn't keep up
  deriving DecidableEq

def step (p : Player) : Event → Player
  | .pick => { p with sound := match p.sound with | .borrowed t => .borrowed t | _ => .getting (p.turn + 1), turn := p.turn + 1 }
  | .pickOwn => { p with sound := .own, turn := p.turn + 1 }
  | .found t a =>
    if t ≠ p.turn ∨ !p.playing then p else
    match a with
    | .borrow _ => { p with sound := .borrowed t }
    | .switch => { p with playing := false, moved := true }
    | .stay => { p with sound := match p.sound with | .getting _ => .own | s => s }
  | .lost t => match p.sound with
    | .borrowed u => if t = u then { p with sound := .own } else p
    | _ => p

/-- An answer that comes after the viewer chose something else changes nothing. -/
theorem late_answer_ignored (p : Player) (t : Nat) (a : Answer) (h : t ≠ p.turn) : step p (.found t a) = p := by
  simp [step, h]

/-- Losing the borrowed sound never closes the player, and leaves the video's own sound on. -/
theorem lost_goes_on (p : Player) (t : Nat) (h : p.playing = true) :
    (step p (.lost t)).playing = true ∧ (p.sound = .borrowed t → (step p (.lost t)).sound = .own) := by
  constructor
  · simp only [step]; split
    · split <;> simp [h]
    · exact h
  · intro hs; simp [step, hs]

/-- The player only closes for the answer to the viewer's own last pick. -/
theorem closes_only_to_switch (p : Player) (e : Event) (h : p.playing = true) (hc : (step p e).playing = false) :
    e = .found p.turn .switch := by
  cases e with
  | pick => simp [step, h] at hc
  | pickOwn => simp [step, h] at hc
  | found t a =>
    by_cases ht : t = p.turn
    · subst ht
      cases a <;> simp [step, h] at hc ⊢
    · simp [step, ht, h] at hc
  | lost t => have := (lost_goes_on p t h).1; simp [this] at hc

/-- The video's own track is always one tap away. -/
theorem own_always_works (p : Player) : (step p .pickOwn).sound = .own ∧ ∀ a, step (step p .pickOwn) (.found p.turn a) = step p .pickOwn := by
  refine ⟨rfl, fun a => late_answer_ignored _ _ _ ?_⟩
  simp [step]

/-! ## 6. The next episode

  A borrowed language is remembered for the series. The next episode borrows it again on its own, but never switches the
  video on its own. -/

def byItself (a : Answer) : Answer := match a with | .switch => .stay | a => a

theorem never_switches_by_itself (a : Answer) : byItself a ≠ .switch := by cases a <;> simp [byItself]

/-! ## 7. How much is there before it plays

  Milliseconds of sound. The track serves the player once it has `startMs` ahead of it (`BorrowTrack.START_US`), and the
  player only turns to it with `readyMs` there (`BorrowedAudio.READY_US`). Until then the video plays on with its own. -/

def startMs : Nat := 2000
def readyMs : Nat := 3500

def serves (place loaded : Nat) : Bool := decide (startMs ≤ loaded - place)

/-- The video may go on for a second and a half before the player takes the sound, and that still starts without a wait. -/
theorem ready_starts_at_once (place loaded moved : Nat) (h : readyMs ≤ loaded - place) (hm : moved ≤ 1500) :
    serves (place + moved) loaded = true := by
  simp only [serves, decide_eq_true_eq]
  unfold readyMs at h
  unfold startMs
  omega

end BorrowAudio
