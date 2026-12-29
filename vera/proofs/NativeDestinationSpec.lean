/-! The native side of a playback: a link the page checked may later lead elsewhere.
    Every known address, including a second probe and media redirects, must pass. -/
namespace NativeDestination

structure Policy where
  optedIn : Bool
  titleAdult : Bool
  titleVR : Bool

structure Path where
  adult : Bool
  titleWord : Bool
  vr : Bool

def permits (p : Policy) (d : Path) : Bool :=
  (!d.vr || p.titleVR) && (!d.adult || d.titleWord || (p.optedIn && p.titleAdult))

def safe (p : Policy) (path : List Path) : Bool := path.all (permits p)

theorem every_hop (p : Policy) (path : List Path) (d : Path) (h : safe p path)
    (mem : d ∈ path) : permits p d := by
  exact List.all_eq_true.mp h _ mem

theorem unfamiliar_marker (p : Policy) (path : List Path) (d : Path) (h : safe p path)
    (mem : d ∈ path) (adult : d.adult) (foreign : d.titleWord = false) :
    p.optedIn ∧ p.titleAdult := by
  have ok := every_hop p path d h mem
  simp [permits, adult, foreign] at ok
  exact ok.2

theorem vr_stays_separate (p : Policy) (path : List Path) (d : Path) (h : safe p path)
    (mem : d ∈ path) (vr : d.vr) : p.titleVR := by
  have ok := every_hop p path d h mem
  simp [permits, vr] at ok
  exact ok.1

-- The filename supplied by the response is an additional destination, even for an opaque URL.
theorem response_name_checked (p : Policy) (path : List Path) (name : Path)
    (h : safe p (path ++ [name])) : permits p name :=
  every_hop p _ name h (by simp)

-- Cast subtitle timing opens a second connection. A denied hop cannot be retried as a transient read.
def retrySound (p : Policy) (hops : List Path) (transient : Bool) : Bool := safe p hops && transient

theorem refused_sound_stops (p : Policy) (hops : List Path) (d : Path) (t : Bool)
    (mem : d ∈ hops) (denied : permits p d = false) : retrySound p hops t = false := by
  cases h : safe p hops with
  | false => simp [retrySound, h]
  | true => have ok := every_hop p hops d h mem; simp [denied] at ok

end NativeDestination
