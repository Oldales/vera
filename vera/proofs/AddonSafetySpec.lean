/- An installed addon's 18+ mark applies before requesting its catalog and survives its answers. -/
namespace AddonSafety

def allowed (sameViewer kids capped optedIn : Bool) :=
  sameViewer && !kids && !capped && optedIn

def selectable (marked permit : Bool) := !marked || permit

def markedAnswer (source item : Bool) := source || item

theorem marked_requires_permission (p : Bool) : selectable true p = p := by simp [selectable]
theorem unknown_rules_denied (kids cap opted : Bool) :
    selectable true (allowed false kids cap opted) = false := rfl
theorem kids_denied (same cap opted : Bool) :
    selectable true (allowed same true cap opted) = false := by simp [selectable, allowed]
theorem opt_out_denied (same kids cap : Bool) :
    selectable true (allowed same kids cap false) = false := by simp [selectable, allowed]
theorem unmarked_source_kept (p : Bool) : selectable false p = true := rfl
theorem marked_source_survives_cache (item : Bool) :
    selectable (markedAnswer true item) false = false := rfl
theorem clean_source_keeps_item_mark (item : Bool) : markedAnswer false item = item := rfl

-- A marked source cannot turn an ordinary film into an adult title.
def play (source item title opt : Bool) :=
  if title then opt else !(markedAnswer source item)

theorem clean_film_no_marked_source (item opt : Bool) :
    play true item false opt = false := rfl

theorem marked_film_needs_opt (source item : Bool) :
    play source item true false = false := rfl

-- A restricted provider is a metadata fallback for its own marked titles only.
def restrictedMeta (permit ordinaryAnswer titleMarked : Bool) :=
  permit && !ordinaryAnswer && titleMarked

theorem restricted_meta_needs_opt (ordinary title : Bool) :
    restrictedMeta false ordinary title = false := rfl
theorem ordinary_meta_preferred (permit title : Bool) :
    restrictedMeta permit true title = false := by simp [restrictedMeta]
theorem provider_alone_cannot_mark_title (permit ordinary : Bool) :
    restrictedMeta permit ordinary false = false := by simp [restrictedMeta]
theorem restricted_title_available :
    restrictedMeta true false true = true := rfl
theorem catalog_flag_enough (provider : Bool) :
    selectable (markedAnswer provider true) false = false := by simp [selectable, markedAnswer]

-- A catalog can lose its flag in a projected row. The matching manifest still counts.
theorem manifest_catalog_flag_enough (provider row : Bool) :
    selectable (markedAnswer provider (markedAnswer row true)) false = false := by
  simp [selectable, markedAnswer]

theorem empty_answer_fallback (atRequest atRead title : Bool) :
    restrictedMeta (atRequest && atRead) false title = (atRequest && atRead && title) := by
  simp [restrictedMeta]

end AddonSafety
