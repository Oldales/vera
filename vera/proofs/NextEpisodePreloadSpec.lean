/- The next episode, prepared while this one still plays (`vera/bridge/playback/next-prepared.js`, `prepareHandoff` in
   `playback.js`, `closeHandoff` in `retry-close.js`). What takes time is asked ahead; who watches, what they may see and
   whether anything starts at all is decided as it starts. Three rules hold however the moments fall:

   1. Something is prepared only on a yes of the start check, and that yes starts nothing: the check is asked again.
   2. What was prepared counts only for the playback, episode link, viewer and 18+ setting it was made for.
   3. Nothing starts without the close that asks for the next episode and the page's own link for it.

   A prepared episode that no longer counts is not a refusal: the page finds and checks that episode the usual way. -/
namespace NextEpisodePreload

/-- `veraAdultStartVerdict` (AdultSafetySpec Section 12). -/
inductive Verdict where
  | allow | deny | unavailable
  deriving DecidableEq, Repr

/-- What a preparation was made for. -/
structure Prepared where
  playbackId : Nat
  link : Nat
  viewer : Nat
  adultOn : Bool
  at_ : Nat
  deriving DecidableEq, Repr

/-! ## Section 1: preparing (`mayPrepareNext`) -/

/-- [direct]: a plain http(s) stream, which needs no streaming server, torrent or other app. [alone]: no watch party, no
TV it is cast to, no download that follows, not the iPhone app. -/
def mayPrepare (v : Verdict) (direct alone : Bool) : Bool := v == .allow && direct && alone

theorem prepared_only_when_allowed (v : Verdict) (d a : Bool) (h : mayPrepare v d a = true) : v = .allow := by
  cases v <;> simp_all [mayPrepare]

theorem denied_prepares_nothing (d a : Bool) : mayPrepare .deny d a = false := rfl

theorem unchecked_prepares_nothing (d a : Bool) : mayPrepare .unavailable d a = false := rfl

/-! ## Section 2: whether it still counts (`preparedUsable`, and `stillUsable` for the start it was taken for) -/

def ttl : Nat := 45 * 60000

/-- How things are as the next episode is to start. [own]: Stremio's core isn't known to be on another profile
(`mayWrite`, PlaybackProgressSpec section 8). [switched]: it takes another start's place (a restart, a saved file, another
stream). [cast]: it goes to a TV. [party]: a watch party is on. -/
structure Now where
  playbackId : Nat
  link : Nat
  viewer : Nat
  adultOn : Bool
  own : Bool
  clock : Nat
  switched : Bool := false
  cast : Bool := false
  party : Bool := false
  deriving DecidableEq, Repr

def usable (p : Prepared) (n : Now) : Bool :=
  p.playbackId == n.playbackId && p.link == n.link && p.viewer == n.viewer && p.adultOn == n.adultOn && n.own &&
    decide (n.clock < p.at_ + ttl) && !n.switched && !n.cast && !n.party

theorem usable_iff (p : Prepared) (n : Now) : usable p n = true ↔
    p.playbackId = n.playbackId ∧ p.link = n.link ∧ p.viewer = n.viewer ∧ p.adultOn = n.adultOn ∧ n.own = true ∧
      n.clock < p.at_ + ttl ∧ n.switched = false ∧ n.cast = false ∧ n.party = false := by
  simp [usable, and_assoc]

theorem other_playback_never_counts (p : Prepared) (n : Now) (h : p.playbackId ≠ n.playbackId) : usable p n = false := by
  simp [usable, h]

theorem other_episode_never_counts (p : Prepared) (n : Now) (h : p.link ≠ n.link) : usable p n = false := by
  simp [usable, h]

theorem other_viewer_never_counts (p : Prepared) (n : Now) (h : p.viewer ≠ n.viewer) : usable p n = false := by
  simp [usable, h]

theorem adult_setting_changed_never_counts (p : Prepared) (n : Now) (h : p.adultOn ≠ n.adultOn) : usable p n = false := by
  simp [usable, h]

theorem core_on_another_profile_never_counts (p : Prepared) (n : Now) (h : n.own = false) : usable p n = false := by
  simp [usable, h]

theorem too_old_never_counts (p : Prepared) (n : Now) (h : p.at_ + ttl ≤ n.clock) : usable p n = false := by
  simp [usable, Nat.not_lt.mpr h]

theorem in_another_starts_place_never_counts (p : Prepared) (n : Now) (h : n.switched = true) : usable p n = false := by
  simp [usable, h]

theorem on_a_tv_never_counts (p : Prepared) (n : Now) (h : n.cast = true) : usable p n = false := by
  simp [usable, h]

theorem in_a_party_never_counts (p : Prepared) (n : Now) (h : n.party = true) : usable p n = false := by
  simp [usable, h]

/-! ## Section 3: the start itself (`closeHandoff`, then `prepareHandoff`) -/

inductive Outcome where
  | stays                                     -- nothing starts
  | refused (v : Verdict)                     -- told to the viewer, as any refused start
  | starts (link : Nat) (from_ : Option Prepared)
  deriving DecidableEq, Repr

/-- [next]: the close asked for the next episode. [approved]: the page's own link for it (`resolveNextEpisode`), none when
it has none or it isn't allowed. [fresh]: the start check, asked now, whatever the preparation was told. -/
def commit (next : Bool) (approved : Option Nat) (fresh : Verdict) (kept : Option Prepared) (n : Now) : Outcome :=
  match next, approved with
  | true, some link => match fresh with
    | .allow => .starts link (kept.filter fun p => usable p { n with link := link })
    | v => .refused v
  | _, _ => .stays

theorem start_needs_a_fresh_yes (next : Bool) (a : Option Nat) (f : Verdict) (k : Option Prepared) (n : Now)
    (l : Nat) (p : Option Prepared) (h : commit next a f k n = .starts l p) : f = .allow ∧ next = true ∧ a = some l := by
  unfold commit at h
  split at h
  · split at h
    · simp only [Outcome.starts.injEq] at h
      exact ⟨rfl, rfl, by rw [h.1]⟩
    · cases h
  · cases h

/-- What was prepared never changes whether something starts, only how soon: with it or without it the answer to a
refusal is the same, and it is told. -/
theorem refusal_is_told (l : Nat) (f : Verdict) (hf : f ≠ .allow) (k : Option Prepared) (n : Now) :
    commit true (some l) f k n = .refused f := by
  cases f <;> simp_all [commit]

theorem never_on_without_being_asked (a : Option Nat) (f : Verdict) (k : Option Prepared) (n : Now) :
    commit false a f k n = .stays := by simp [commit]

theorem never_on_without_the_page (next : Bool) (f : Verdict) (k : Option Prepared) (n : Now) :
    commit next none f k n = .stays := by cases next <;> simp [commit]

/-- One that no longer counts falls back to the usual way for the same episode. -/
theorem unusable_goes_the_usual_way (l : Nat) (p : Prepared) (n : Now) (h : usable p { n with link := l } = false) :
    commit true (some l) .allow (some p) n = .starts l none := by simp [commit, Option.filter, h]

theorem usable_starts_at_once (l : Nat) (p : Prepared) (n : Now) (h : usable p { n with link := l } = true) :
    commit true (some l) .allow (some p) n = .starts l (some p) := by simp [commit, Option.filter, h]

/-! ## Section 4: the page through any run of events -/

structure Page where
  playing : Option Nat := none
  viewer : Nat
  adultOn : Bool
  own : Bool := true
  clock : Nat := 0
  switched : Bool := false
  cast : Bool := false
  party : Bool := false
  kept : Option Prepared := none
  deriving DecidableEq, Repr

/-- Each start, with what was true at that moment. -/
structure Started where
  link : Nat
  from_ : Option Prepared
  fresh : Verdict
  now : Now
  deriving DecidableEq, Repr

inductive Event where
  | plays (playbackId : Nat)                                    -- another playback took the page
  | look (link : Nat) (v : Verdict) (direct alone : Bool)       -- the next episode was picked and checked ahead
  | viewer (v : Nat)
  | adult (on : Bool)
  | core (own : Bool)
  | goes (switched cast party : Bool)                           -- how a start now would go
  | wait (ms : Nat)
  | close (next : Bool) (approved : Option Nat) (fresh : Verdict)

def nowOf (s : Page) (playbackId link : Nat) : Now :=
  ⟨playbackId, link, s.viewer, s.adultOn, s.own, s.clock, s.switched, s.cast, s.party⟩

def step (s : Page) : Event → Page × Option Started
  | .plays id => ({ s with playing := some id, kept := none }, none)
  | .look link v d a => match s.playing with
    | some id => ({ s with kept := if mayPrepare v d a then some ⟨id, link, s.viewer, s.adultOn, s.clock⟩ else none }, none)
    | none => (s, none)
  | .viewer v => ({ s with viewer := v }, none)
  | .adult on => ({ s with adultOn := on }, none)
  | .core own => ({ s with own := own }, none)
  | .goes switched cast party => ({ s with switched := switched, cast := cast, party := party }, none)
  | .wait ms => ({ s with clock := s.clock + ms }, none)
  | .close next approved fresh => match s.playing with
    | some id => ({ s with playing := none, kept := none },
        match commit next approved fresh s.kept (nowOf s id 0) with
        | .starts l p => some ⟨l, p, fresh, nowOf s id l⟩
        | _ => none)
    | none => (s, none)

def run (s : Page) : List Event → List Started
  | [] => []
  | e :: es => (step s e).2.toList ++ run (step s e).1 es

theorem only_a_close_that_asks_starts (s : Page) (e : Event) (x : Started) (h : (step s e).2 = some x) :
    ∃ l f, e = .close true (some l) f ∧ x.link = l := by
  cases e with
  | close next approved fresh =>
    simp only [step] at h
    split at h
    · split at h
      · rename_i l p hc
        obtain ⟨-, hn, ha⟩ := start_needs_a_fresh_yes _ _ _ _ _ _ _ hc
        simp only [Option.some.injEq] at h
        exact ⟨l, fresh, by rw [hn, ha], by rw [← h]⟩
      · cases h
    · cases h
  | look link v d a => simp only [step] at h; split at h <;> cases h
  | _ => simp [step] at h

/-- What one start is held to. -/
def Safe (x : Started) : Prop := x.fresh = .allow ∧ ∀ p, x.from_ = some p → usable p x.now = true

theorem step_safe (s : Page) (e : Event) (x : Started) (h : (step s e).2 = some x) : Safe x := by
  cases e with
  | close next approved fresh =>
    simp only [step] at h
    split at h
    · rename_i id _
      split at h
      · rename_i l p hc
        have hs := start_needs_a_fresh_yes _ _ _ _ _ _ _ hc
        simp only [Option.some.injEq] at h
        subst h
        refine ⟨hs.1, fun q hq => ?_⟩
        obtain ⟨rfl, rfl, rfl⟩ := hs
        simp only [commit, Outcome.starts.injEq, true_and] at hc
        simp only at hq
        rw [hq] at hc
        have := (Option.filter_eq_some_iff.mp hc).2
        simpa [nowOf] using this
      · cases h
    · cases h
  | look link v d a => simp only [step] at h; split at h <;> cases h
  | _ => simp [step] at h

/-- Whatever happened before, each start had a yes of its own, and used a preparation only while it was this playback's,
this episode's, this viewer's and made under this 18+ setting, with no TV, watch party or other start's place in it. -/
theorem every_start_is_safe (es : List Event) (s : Page) (x : Started) (h : x ∈ run s es) : Safe x := by
  induction es generalizing s with
  | nil => cases h
  | cons e es ih =>
    simp only [run, List.mem_append, Option.mem_toList] at h
    rcases h with h | h
    · exact step_safe s e x h
    · exact ih _ h

/-- A close by hand, a refusal and a start all end what was prepared. -/
theorem close_ends_the_preparation (s : Page) (id : Nat) (hs : s.playing = some id) (n : Bool) (a : Option Nat)
    (f : Verdict) : (step s (.close n a f)).1.kept = none := by simp [step, hs]

theorem another_playback_ends_it (s : Page) (id : Nat) : (step s (.plays id)).1.kept = none := rfl

/-- A next episode found to be refused takes the place of what was prepared before. -/
theorem refused_look_keeps_nothing (s : Page) (id l : Nat) (hs : s.playing = some id) (v : Verdict) (d a : Bool)
    (hv : v ≠ .allow) : (step s (.look l v d a)).1.kept = none := by
  cases v <;> simp_all [step, mayPrepare]

/-! ## Section 5: the yes given while preparing is over by then
AdultSafetySpec's pass lasts ten seconds; a start later than that has none left from the preparation. -/

def passHolds (yesAt now : Nat) : Bool := decide (now < yesAt + 10000)

theorem preparing_pass_is_over (yesAt now : Nat) (h : yesAt + 10000 ≤ now) : passHolds yesAt now = false := by
  simp [passHolds, Nat.not_lt.mpr h]

/-! ## Section 6: the player is ahead of Stremio's core (`coreLate`)
The usual way waits for the core to have the episode; a prepared one plays before that. A place told meanwhile would land
on the episode before, or on none, so it is left out; the next one counts. -/

/-- [late]: started ahead of the core. [has]: the video the core's player has. -/
def mayTell (late : Bool) (has : Option Nat) (video : Nat) : Bool := !late || has == some video

theorem place_lands_on_its_own_episode (has : Option Nat) (video : Nat) (h : mayTell true has video = true) :
    has = some video := by simpa [mayTell] using h

theorem usual_way_unchanged (has : Option Nat) (video : Nat) : mayTell false has video = true := rfl

/-- A close waits up to 4 s for the core and asks then, before each thing it tells (where it stopped, that it is paused,
that it ended). [here]: the page is still that playback's. What isn't the core's (the log, whether the stream played) is
kept as it closes, whatever comes after. -/
def mayTellAtClose (here late : Bool) (has : Option Nat) (video : Nat) : Bool := here && mayTell late has video

theorem close_tells_no_other_episode (here : Bool) (has : Option Nat) (video : Nat) (h : has ≠ some video) :
    mayTellAtClose here true has video = false := by simp [mayTellAtClose, mayTell, h]

theorem another_video_took_the_page_tells_nothing (late : Bool) (has : Option Nat) (video : Nat) :
    mayTellAtClose false late has video = false := rfl

-- Prepared, then 18+ is switched off, or someone else watches: the usual way. Unchanged: at once.
private def page : Page := { viewer := 1, adultOn := true }
example : (run page [.plays 7, .look 70 .allow true true, .adult false, .close true (some 70) .allow]).map (·.from_) = [none] := by decide
example : (run page [.plays 7, .look 70 .allow true true, .viewer 2, .close true (some 70) .allow]).map (·.from_) = [none] := by decide
example : (run page [.plays 7, .look 70 .allow true true, .wait 90000, .close true (some 70) .allow]).map (·.from_.isSome) = [true] := by decide
example : (run page [.plays 7, .look 70 .allow true true, .goes false false true, .close true (some 70) .allow]).map (·.from_) = [none] := by decide
example : run page [.plays 7, .look 70 .allow true true, .close true (some 70) .deny] = [] := by decide
example : run page [.plays 7, .look 70 .allow true true, .close false (some 70) .allow] = [] := by decide

end NextEpisodePreload
