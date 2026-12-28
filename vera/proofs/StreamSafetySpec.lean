/- Checks at the picker, desktop list and preload boundaries, after each
   stream's title exceptions have been resolved by the shared verdict. -/
namespace StreamSafety

def marker (own endOfWord nextDigit : Bool) : Bool :=
  !own && (endOfWord || nextDigit)

theorem resolution_follows (ending : Bool) : marker false ending true = true := by
  cases ending <;> rfl

theorem title_exception (ending digit : Bool) : marker true ending digit = false := by
  rfl

def marked (fields path nested : Bool) : Bool := fields || path || nested

theorem path_counts (fields nested : Bool) : marked fields true nested = true := by
  cases fields <;> rfl

theorem external_player_counts (fields path : Bool) : marked fields path true = true := by
  cases fields <;> cases path <;> rfl

def rowAllowed (seen rejected current : Bool) : Bool := seen && !rejected && current

theorem shared_link_blocked (seen current : Bool) : rowAllowed seen true current = false := by
  cases seen <;> rfl

theorem old_permission_blocked (seen rejected : Bool) : rowAllowed seen rejected false = false := by
  cases seen <;> cases rejected <;> rfl

def filmAllowed (aiBad offTitle fallback : Bool) : Bool := !aiBad || (fallback && !offTitle)

theorem no_rejected_stranger (fallback : Bool) : filmAllowed true true fallback = false := by
  cases fallback <;> rfl

def preload (sameGroup allowed episode : Bool) : Bool := sameGroup && allowed && episode

theorem denied_never_requested (sameGroup episode : Bool) : preload sameGroup false episode = false := by
  cases sameGroup <;> rfl

theorem only_matching_episode (sameGroup allowed : Bool) : preload sameGroup allowed false = false := by
  cases sameGroup <;> cases allowed <;> rfl

-- A clean title is checked at every HTTP hop, including the first one.
def downloadAllowed (adult : Bool) (hops : List Bool) : Bool :=
  adult || hops.all (fun marked => !marked)

theorem marked_redirect_denied (before after : List Bool) :
    downloadAllowed false (before ++ true :: after) = false := by
  simp [downloadAllowed]

theorem clean_chain_allowed (n : Nat) :
    downloadAllowed false (List.replicate n false) = true := by
  simp [downloadAllowed]

def releaseBoundary (word quality opaqueFolder : Bool) := quality || (word && !opaqueFolder)
theorem after_quality (w o : Bool) : releaseBoundary w true o = true := rfl
theorem ignore_opaque_folder (w : Bool) : releaseBoundary w false true = false := by simp [releaseBoundary]

-- Test each marker, never exempt the whole folder. A release tag on either side is evidence.
def skipToken (folder mixed leftDigit rightDigit tag : Bool) :=
  folder && mixed && leftDigit && rightDigit && !tag
theorem prefix_always_checked (f m d t : Bool) : skipToken f m false d t = false := by simp [skipToken]
theorem suffix_always_checked (f m d t : Bool) : skipToken f m d false t = false := by simp [skipToken]
theorem quality_always_checked (f m l r : Bool) : skipToken f m l r true = false := by simp [skipToken]
theorem file_always_checked (m l r t : Bool) : skipToken false m l r t = false := rfl

-- A trailing slash adds no further path component. Only a later real component makes this a folder.
def intermediate (rest : List String) : Bool := rest.any (fun s => s != "")
theorem trailing_slashes_checked (n : Nat) : intermediate (List.replicate n "") = false := by
  simp [intermediate]

def canWarm (allowed redirected : Bool) := allowed && !redirected
theorem no_implicit_redirect (ok : Bool) : canWarm ok true = false := by simp [canWarm]

def cachedTrailer (optedIn : Bool) (parent : Option Bool) := optedIn || parent == some false
theorem bare_pointer_insufficient : cachedTrailer false none = false := by decide
theorem cached_parent_denied : cachedTrailer false (some true) = false := by decide

-- Formatting a known site name with separators leaves its identity and title exception unchanged.
def siteMatch (title : List Nat) (spelling : List (Option Nat)) : Bool :=
  spelling.filterMap id != title
theorem spelling_separators (title : List Nat) (left right : List (Option Nat)) :
    siteMatch title (left ++ none :: right) = siteMatch title (left ++ right) := by
  simp [siteMatch]
theorem spelling_namesake (title : List Nat) : siteMatch title (title.map some) = false := by
  simp [siteMatch]

-- A degree value alone does not establish a VR format. Its paired VR or layout label does.
def vrFormat (layout own : Bool) (angle : Nat) :=
  layout && !own && (angle == 180 || angle == 360)
theorem number_alone (own : Bool) (a : Nat) : vrFormat false own a = false := by simp [vrFormat]
theorem vr_own (a : Nat) : vrFormat true true a = false := by simp [vrFormat]
theorem vr_layout : vrFormat true false 180 = true ∧ vrFormat true false 360 = true := by decide

end StreamSafety
