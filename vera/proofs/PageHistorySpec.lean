/- The hidden Stremio page behind the phone's and TV's screens (vera/bridge/page-history.js). Two things in Stremio's
   own router moved it off the player after Vera had opened it, so an episode didn't start or its place wasn't saved:

   1. A page opened with a view transition is only drawn when the transition's callback runs, some frames later. When
      the player opened in between, the late callback put the older page back over it.
   2. An episode's page opened by its address gets the show's page slipped in under it ("fromVideos" says it's there
      already), by an effect that can also run late, over the player. Back then needed one press more each time. -/
namespace PageHistory

/-! ## The page drawn is the page the address names -/

/-- `address` is where the browser is, `drawn` the page on screen, `waiting` the transitions whose callback is due -/
structure Page (α : Type) where
  address : α
  drawn : α
  waiting : List α

inductive Event (α : Type)
  | goto (p : α)        -- opened without a transition: drawn at once
  | transition (p : α)  -- opened with one: drawn by its callback
  | callback            -- the oldest transition's callback

variable {α : Type} [DecidableEq α]

/-- `guarded`: a callback for a page the browser has left does nothing -/
def step (guarded : Bool) (s : Page α) : Event α → Page α
  | .goto p => { s with address := p, drawn := p }
  | .transition p => { s with address := p, waiting := s.waiting ++ [p] }
  | .callback => match s.waiting with
    | [] => s
    | p :: rest => { s with drawn := if guarded && p ≠ s.address then s.drawn else p, waiting := rest }

def run (guarded : Bool) (s : Page α) (es : List (Event α)) : Page α := es.foldl (step guarded) s

/-- Either the right page is drawn, or its own callback is still due. -/
def Sound (s : Page α) : Prop := s.drawn = s.address ∨ s.address ∈ s.waiting

theorem step_sound (s : Page α) (e : Event α) (h : Sound s) : Sound (step true s e) := by
  cases e with
  | goto p => exact Or.inl rfl
  | transition p => exact Or.inr (by simp [step])
  | callback =>
    unfold Sound step at *
    match hw : s.waiting with
    | [] => simpa [hw] using h
    | p :: rest =>
      by_cases hp : p = s.address
      · exact Or.inl (by simp [hp])
      · rcases h with h | h
        · exact Or.inl (by simp [hp, h])
        · rw [hw] at h
          rcases List.mem_cons.mp h with h | h
          · exact absurd h.symm hp
          · exact Or.inr h

theorem run_sound (es : List (Event α)) (s : Page α) (h : Sound s) : Sound (run true s es) := by
  induction es generalizing s with
  | nil => exact h
  | cons e es ih => exact ih _ (step_sound s e h)

/-- Whatever came before: once no callback is due, the page drawn is the one the address names. -/
theorem settled (es : List (Event α)) (s : Page α) (h : Sound s) (done : (run true s es).waiting = []) :
    (run true s es).drawn = (run true s es).address := by
  rcases run_sound es s h with h | h
  · exact h
  · simp [done] at h

/-- What happened: the next episode's page opened with a transition, then the player, then the callback. -/
theorem withoutTheGuard : (run false ⟨"home", "home", []⟩ [.transition "episode", .goto "player", .callback]).drawn = "episode" := by
  decide

/-! ## An episode's page has one entry in the history -/

inductive Entry | home | title | episode | player
  deriving DecidableEq

/-- Newest entry first. The router's effect, on the entry on top now: the show's page takes its place and the episode
    goes on top. `marked` is "fromVideos" on the episode's entry: the effect then has nothing to do. -/
def insertShow (marked : Bool) (h : List Entry) : List Entry := if marked then h else .episode :: .title :: h.tail

/-- Marked, the effect changes nothing, before the player opens or after. -/
theorem markedStays (h : List Entry) : insertShow true h = h := rfl

/-- Leaving the player and pressing Back once is Home. -/
theorem oneBackAfterPlaying : ((insertShow true [.player, .episode, .home]).drop 2).head? = some .home := rfl

/-- What happened: the effect ran once the player was open, and took it away. -/
theorem withoutTheMark : (insertShow false [.player, .episode, .home]).head? = some .episode ∧
    .player ∉ insertShow false [.player, .episode, .home] := by decide

end PageHistory
