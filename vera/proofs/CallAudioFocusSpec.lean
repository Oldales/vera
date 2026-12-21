/- Phone player only. Android classifies the audio mode, Media3 owns the play flag.
   A player opened during a call may start. An incoming call pauses an existing
   video once, so dropping focus management cannot undo a transient interruption. -/
namespace CallAudioFocus

structure Decision where
  manage : Bool
  pause : Bool
  deriving DecidableEq

def decideMode (previous : Option Bool) (inCall : Bool) : Decision :=
  ⟨!inCall, previous == some false && inCall⟩

theorem startDuringCall : decideMode none true = ⟨false, false⟩ := by decide
theorem incoming : decideMode (some false) true = ⟨false, true⟩ := by decide
theorem stable (b : Bool) : decideMode (some b) b = ⟨!b, false⟩ := by cases b <;> decide
theorem ordinary (prev : Option Bool) : decideMode prev false = ⟨true, false⟩ := by
  cases prev with
  | none => decide
  | some b => cases b <;> decide

def playingAfter (playing : Bool) (d : Decision) := playing && !d.pause

theorem neverResume (prev : Option Bool) (now : Bool) :
    playingAfter false (decideMode prev now) = false := by rfl

theorem manualPlayDuringCall : playingAfter true (decideMode (some true) true) = true := by decide
-- Play samples the current mode first. Once it starts the player, a delayed mode
-- notification samples the same mode and cannot undo the request.
theorem playBeforeNotification (prev : Option Bool) :
    let sampled := decideMode prev true
    sampled.manage = false ∧
      playingAfter true (decideMode (some (!sampled.manage)) true) = true := by
  cases prev with
  | none => decide
  | some b => cases b <;> decide
theorem endCall (playing : Bool) :
    playingAfter playing (decideMode (some true) false) = playing := by cases playing <;> decide

end CallAudioFocus
