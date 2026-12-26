// Adult safety (P0-A): the one rule every last playback decision applies (phone Play, Play Next, player retries
// and Quality, saved and new downloads, library files, Watch Party matching, desktop rows). Proved in
// vera/proofs/AdultSafetySpec.lean; change the proof first.
// Directly importable as an ES module and synced into dxbi.plugin.js via `node vera/sync-modules.mjs`.
//
// Interface (for every caller, including Search/Reco lanes composing with it):
//   veraAdultOptIn()                      -> boolean: the current viewer's 18+ opt-in (false for kids, age caps,
//                                            no viewer). Reads veraSearch.allowAdult() at call time, never a copy.
//   veraAdultTitleClass(meta)             -> "adult" | "clean" | "unknown" ("unknown": no details loaded, a stub,
//                                            or the lookup failed; never treated as clean).
//   veraAdultVerdict({ allowAdult, title, marked })
//                                         -> "allow" | "deny" | "unavailable". "deny": explicitly not for this
//                                            viewer; "unavailable": not known yet (look the title up first).
//                                            A "deny" for a title not looked up yet isn't final either: the marker
//                                            may be the title's own word (AdultSafetySpec lookedUp).
//                                            Neither plays. With 18+ off only a clean title's unmarked stream is
//                                            "allow".
//   veraAdultDenial(verdict)              -> { veraDenied: verdict, message } for a native caller to show, or null
//                                            for "allow".
//   veraAdultPass(link)                   -> kept as a link is allowed, in the same moment: for this viewer and their 18+
//                                            setting now. veraAdultPassHolds(link): it still stands, so the link may
//                                            start without another check (AdultSafetySpec Section 12).
//   veraAdultStored(title, marked)        -> "adult" | "clean" | "legacy": what a new download stores (Downloads.kt
//                                            "veraAdult"); offline with 18+ off only "clean" plays.
//   veraAdultFound(title, marked)         -> "adult" | "clean" | null: what phone.veraSavedLink reports online as a
//                                            download's class (AdultSafetySpec foundStored); null when the title
//                                            isn't known, so a legacy download is never reclassified from that.
//   VERA_ADULT_VERIFY_MESSAGE             -> the offline message for a download saved before P0 (no classification).
//
// Stream-level helpers live with the picker (vera/picker/normalize.js) because they read the picker's markers:
//   veraStreamAdultMarked(st, meta, { videoId }) / veraStreamAdultVerdict(st, meta, { videoId, allowAdult })
//                                         (videoId: the episode, whose own title may hold a marker word)
//   veraItemAdultVerdict(item, meta, { videoId })
//                                         -> the verdict for a listed { st, d } item now
//   veraReadyMeta(state)                  -> a Stremio state's Ready title details, else null
//   veraAdultTitleLookup(type, metaId)    -> async: the title's details (open page, else addons), null on failure
//   veraPlayerLinkVerdict(link, { meta, allowAdult })
//                                         -> async { verdict, st, meta } for a "#/player/..." link, by the viewer's
//                                            setting as it answers. allowAdult: false checks as with 18+ off; true
//                                            opens nothing the viewer has off (AdultSafetySpec Section 11)

export const VERA_ADULT_VERIFY_MESSAGE = "Connect once to verify this download";
export const VERA_ADULT_DENIED_MESSAGE = "That isn't available on this profile.";
export const VERA_ADULT_UNAVAILABLE_MESSAGE = "Couldn't check that title. Try again.";

const _VERA_ADULT_GENRE_RE = /^(?:adult|hentai|porn|xxx)$/i;
const _VERA_ADULT_CERT_RE = /^(?:xxx|rx)$/i;

export function veraAdultOptIn() {
  try {
    return typeof veraSearch !== "undefined" && !!veraSearch && typeof veraSearch.allowAdult === "function" && veraSearch.allowAdult() === true;
  } catch (_) {
    return false;
  }
}

// (AdultSafetySpec Section 12) A short pass between the page resolving a link and the app asking to play it.
const _veraAdultPasses = new Map();
const _veraAdultLinkKey = (link) => String(link || "").replace(/^#/, "");
const _veraAdultScope = () => {
  const dx = typeof window !== "undefined" ? window.__dxbi : null;
  return [dx?.veraViewer?.(), dx?.veraResumeGeneration?.(), typeof settings !== "undefined" ? settings?.veraStreamHide || "" : ""];
};

export function veraAdultPass(link, verdict = "allow") {
  const key = _veraAdultLinkKey(link);
  _veraAdultPasses.delete(key);
  if (verdict !== "allow") return;
  _veraAdultPasses.set(key, { scope: _veraAdultScope(), optIn: veraAdultOptIn(), until: Date.now() + 10000 });
  if (_veraAdultPasses.size > 8) _veraAdultPasses.delete(_veraAdultPasses.keys().next().value);
}

export function veraAdultPassHolds(link) {
  const pass = _veraAdultPasses.get(_veraAdultLinkKey(link));
  if (!pass || Date.now() >= pass.until || (pass.optIn && !veraAdultOptIn())) return false;
  return _veraAdultScope().every((value, i) => value === pass.scope[i]);
}

// Whether a title's own details say it's adult: an explicit flag, an adult genre or an adult certificate.
export function veraAdultTitleMarked(meta) {
  if (!meta || typeof meta !== "object") return false;
  return !!(
    meta.adult === true || meta.isAdult === true ||
    // (an addon's own flag, as Search and Reco read it: vera/reco/host.js, vera/search/index.js)
    (meta.behaviorHints && typeof meta.behaviorHints === "object" && meta.behaviorHints.adult === true) ||
    // (a genre may be { id, name }, as TheTVDB and TMDB give it)
    (Array.isArray(meta.genres) && meta.genres.some((g) => _VERA_ADULT_GENRE_RE.test(String((g && typeof g === "object" ? g.name : g) || "").trim()))) ||
    _VERA_ADULT_CERT_RE.test(String(meta.certification || meta.rated || "").trim())
  );
}

export function veraAdultTitleClass(meta) {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return "unknown";
  if (veraAdultTitleMarked(meta)) return "adult";
  // (a stub such as { id, type, name: "", genres: [] } from a lookup that found nothing says nothing about the title)
  const named = typeof meta.name === "string" && meta.name.trim() !== "";
  const hasGenre = Array.isArray(meta.genres) && meta.genres.some((g) => String(g || "").trim() !== "");
  return named || hasGenre ? "clean" : "unknown";
}

export function veraAdultVerdict({ allowAdult = false, title = "unknown", marked = false } = {}) {
  const allow = allowAdult === true;
  const m = marked === true;
  if (title === "adult") return allow ? "allow" : "deny";
  if (title === "clean") return m ? "deny" : "allow";
  if (allow) return m ? "unavailable" : "allow";
  return m ? "deny" : "unavailable";
}

// (AdultSafetySpec storedAtSave) What a download keeps about itself: "clean" only for a title known clean and a file
// with no marker; "legacy" (nothing known) when the title couldn't be looked up, as for downloads saved before P0.
export function veraAdultStored(title, marked) {
  if (title === "adult") return "adult";
  if (title === "clean") return marked === true ? "adult" : "clean";
  return "legacy";
}

// (AdultSafetySpec foundStored) The class a connected check reports for a download: veraAdultStored's, never "legacy"
export function veraAdultFound(title, marked) {
  const s = veraAdultStored(title, marked);
  return s === "clean" || s === "adult" ? s : null;
}

export function veraAdultDenial(verdict) {
  if (verdict === "allow") return null;
  const v = verdict === "deny" ? "deny" : "unavailable";
  return { veraDenied: v, message: v === "deny" ? VERA_ADULT_DENIED_MESSAGE : VERA_ADULT_UNAVAILABLE_MESSAGE };
}
