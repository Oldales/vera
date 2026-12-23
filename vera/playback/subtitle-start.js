// "Subtitles when a video starts": what the setting means for the video that plays (proved in
// vera/proofs/SubtitleAutoSpec.lean, "The setting and the audio that plays"). Shared by Vera's page, the player
// bridge and the desktop's player; the Android and iOS players have the same rule in VeraSubtitleStart.

export function subtitleLabel(lang) {
  // OpenSubtitles' own code, which Intl doesn't recognize.
  if (/^pob$/i.test(lang || "")) return "Portuguese (Brazil)";
  try { return new Intl.DisplayNames(["en"], { type: "language" }).of(lang) || lang; } catch (_) { return lang; }
}

export function sameLanguage(a, b) {
  if (!a || !b) return false;
  const norm = (x) => { x = String(x).toLowerCase(); return /^(pob|pb|pt-br)$/.test(x) ? "por" : x; };
  a = norm(a); b = norm(b);
  return a === b || subtitleLabel(a).toLowerCase() === subtitleLabel(b).toLowerCase();
}

// The spoken language behind a track's tag, without its region: "en-US" and "eng" are both English. "" for a tag
// that doesn't name one (undetermined, several, none).
export function veraSpokenLanguage(tag) {
  const base = String(tag || "").trim().toLowerCase().split(/[-_]/)[0];
  if (!/^[a-z]{2,3}$/.test(base) || /^(und|mul|mis|zxx|xx|q[a-t][a-z])$/.test(base)) return "";
  if (base === "pob" || base === "pb") return "por";
  if (/^(nb|nob|nn|nno|nor)$/.test(base)) return "no";
  if (base === "cn") return "yue"; // TMDB's own code for Cantonese
  return base;
}

// The audio that plays, next to the viewer's subtitle language: "mine", "foreign" or "unknown". A track that doesn't
// say its language counts as the language the title was made in, when that's known.
export function veraAudioKind(subtitleLanguage, trackLanguage, originalLanguage = "") {
  const mine = veraSpokenLanguage(subtitleLanguage);
  const audio = veraSpokenLanguage(trackLanguage) || veraSpokenLanguage(originalLanguage);
  if (!mine || !audio) return "unknown";
  return sameLanguage(mine, audio) ? "mine" : "foreign";
}

// What the setting asks for in this audio: subtitles, none, or neither (the video's own choice stays: no subtitle
// language is set).
export function veraSubtitlesFor(mode, subtitleLanguage, audioKind) {
  if (mode === "off") return "off";
  if (!subtitleLanguage) return "";
  return mode === "always" || audioKind === "foreign" ? "on" : "off";
}

// The setting as the native players take it with a video. "always" names the language every video starts in; for
// "foreign" the player decides, once it knows which audio plays. profile: Stremio's own settings.
export function veraSubtitleStartOf(mode, profile) {
  const language = (profile && profile.subtitlesLanguage) || "";
  const start = mode === "always" ? language : "";
  const foreign = mode === "foreign" && !!language;
  return {
    subtitleLanguage: start,
    subtitleLanguage2: start || foreign ? (profile && profile.secondarySubtitlesLanguage) || "" : "",
    subtitleMenuLanguage: language,
    subtitlesStartOff: mode === "off",
    subtitlesForeign: foreign,
  };
}

// Which of a download's subtitle files starts on its own (languages: theirs, in order), or -1
export function veraSavedStartIndex(start, languages) {
  const first = languages.findIndex((lang) => sameLanguage(lang, start.subtitleLanguage));
  return first >= 0 || !start.subtitleLanguage ? first : languages.findIndex((lang) => sameLanguage(lang, start.subtitleLanguage2));
}

// Signs, songs and foreign lines only, not the dialogue ("Signs & Songs", "English (Forced)"), as in VeraSubtitles.isSigns.
export function veraSignsOnly(label) {
  return /\b(signs?|songs?|forced)\b|\bs\s*&\s*s\b/i.test(label || "") && !/\b(full|dialog(ue)?s?)\b/i.test(label || "");
}

// The desktop, where Stremio picks a subtitle itself: "hide" its pick, "show" the one hidden before, or "" to leave
// things as they are. shown: the subtitle on now ({ lang, label }), or null. Signs in the viewer's language stay
// under audio in their language, and any subtitle in it under audio nobody can name (SubtitleAutoSpec unknown_audio).
export function veraStremioPick(mode, subtitleLanguage, audioKind, shown, hidden) {
  const want = veraSubtitlesFor(mode, subtitleLanguage, audioKind);
  if (want === "on") return !shown && hidden ? "show" : "";
  if (want !== "off" || !shown) return "";
  const stays = mode === "foreign" && (audioKind === "unknown" || (audioKind === "mine" && veraSignsOnly(shown.label)))
    && veraAudioKind(subtitleLanguage, shown.lang) === "mine";
  return stays ? "" : "hide";
}

// The language a title was made in, from its countries as Cinemeta writes them ("Japan", "United Kingdom, United
// States"). "" when a country speaks several, or the countries don't agree. Japan or Korea first decides on its own:
// that's also how Vera picks a title's own audio.
const VERA_COUNTRY_LANGUAGES = {
  japan: "ja", "south korea": "ko", korea: "ko", "north korea": "ko",
  "united states": "en", "united states of america": "en", usa: "en", "united kingdom": "en", uk: "en",
  australia: "en", ireland: "en", "new zealand": "en",
  france: "fr", germany: "de", "west germany": "de", austria: "de", italy: "it",
  spain: "es", mexico: "es", argentina: "es", colombia: "es", chile: "es", peru: "es", venezuela: "es", uruguay: "es",
  brazil: "pt", portugal: "pt", china: "zh", taiwan: "zh", russia: "ru", poland: "pl", sweden: "sv", norway: "no",
  denmark: "da", finland: "fi", iceland: "is", netherlands: "nl", greece: "el", hungary: "hu", romania: "ro",
  "czech republic": "cs", czechia: "cs", turkey: "tr", "türkiye": "tr", iran: "fa", israel: "he",
  thailand: "th", vietnam: "vi", indonesia: "id",
};

export function veraCountryLanguage(country) {
  const languages = String(country || "").split(",").map((part) => part.trim().toLowerCase()).filter(Boolean)
    .map((name) => VERA_COUNTRY_LANGUAGES[name] || "");
  const first = languages[0] || "";
  return first === "ja" || first === "ko" || languages.every((language) => language === first) ? first : "";
}

// The language a title was made in: TMDB's answer, else its country's, else Japanese for an anime catalog's id.
export function veraMadeIn(tmdbLanguage, country, id, type) {
  return veraSpokenLanguage(tmdbLanguage) || veraCountryLanguage(country)
    || (/^(kitsu|mal|anilist|anidb):/.test(String(id || "")) || type === "anime" ? "ja" : "");
}
