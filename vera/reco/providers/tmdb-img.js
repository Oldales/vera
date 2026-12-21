// Vera: shared TMDB image URL builder (eliminates duplicated image.tmdb.org URL assembly across search & reco).

export var TMDB_IMAGE_BASE = "https://image.tmdb.org/t/p/";

export function tmdbImageUrl(path, size = "w342", { validate = false, empty = null } = {}) {
  const raw = typeof path === "string" ? path : "";
  if (!raw) return empty;
  if (validate && !/^\/[\w.-]+$/.test(raw)) return empty;
  return `${TMDB_IMAGE_BASE}${size}${raw}`;
}
