// Vera: shared pure title metadata helpers (movie online/digital release status & brand deduplication).
// Formally specified and proved in `vera/proofs/TitleMetadataSpec.lean`; mirrored 1:1 in Kotlin
// (`tv/app/src/main/java/com/notdxbi/dxbi/tv/VeraTitleMetadata.kt`).

export const RECENT_THEATRICAL_DAYS = 90;

export const VERIFIED_DIGITAL_SOURCES = new Set(["Remux", "BluRay", "WEB", "HDTV"]);

/**
 * Classifies an addon stream list into `StreamState` (1:1 with `TitleMetadataSpec.classifyStreamState`).
 * Only verified digital/disc/broadcast sources (`Remux`, `BluRay`, `WEB`, `HDTV`) override TMDB as `hasUsable`;
 * untagged `"Other"` torrents never suppress an upcoming/in-theaters badge and never falsely trigger `camOnly`.
 */
export function classifyStreamState(items, settled = false) {
  if (!Array.isArray(items)) return "pending";
  const nonClips = items.filter((s) => s && !s.clip);
  if (nonClips.some((s) => VERIFIED_DIGITAL_SOURCES.has(s.source) && !s.pending)) return "hasUsable";
  if (!settled) return "pending";
  if (nonClips.some((s) => VERIFIED_DIGITAL_SOURCES.has(s.source))) return "hasUsable";
  if (nonClips.length > 0 && nonClips.every((s) => s.source === "CAM")) return "camOnly";
  return "noStreams";
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function parseIsoDays(iso) {
  if (typeof iso !== "string") return null;
  const s = iso.trim().slice(0, 10);
  if (!ISO_DATE_RE.test(s)) return null;
  const y = Number(s.slice(0, 4)), m = Number(s.slice(5, 7)), d = Number(s.slice(8, 10));
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return Math.floor(dt.getTime() / 86400000);
}

function isoFromDays(days) {
  const dt = new Date(days * 86400000);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function todayIsoUtc(nowMs = Date.now()) {
  const dt = new Date(nowMs);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function cleanIsoDate(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.trim().slice(0, 10);
  return parseIsoDays(s) != null ? s : null;
}

export function formatShortReleaseDate(iso, todayIso = todayIsoUtc()) {
  const s = cleanIsoDate(iso);
  if (!s) return "";
  const y = Number(s.slice(0, 4)), m = Number(s.slice(5, 7)), d = Number(s.slice(8, 10));
  const ty = Number(String(todayIso || "").slice(0, 4)) || y;
  const mon = MONTHS_SHORT[m - 1] || "";
  return y === ty ? `${mon} ${d}` : `${mon} ${d}, ${y}`;
}

export function formatLongReleaseDate(iso) {
  const s = cleanIsoDate(iso);
  if (!s) return "";
  const y = Number(s.slice(0, 4)), m = Number(s.slice(5, 7)), d = Number(s.slice(8, 10));
  return `${MONTHS_SHORT[m - 1] || ""} ${d}, ${y}`;
}

/**
 * Extracts structured movie release dates from a TMDB `/movie/{id}?append_to_response=release_dates`
 * payload (zero extra network calls). Ignores TMDB type 1 (Premiere / festival) so festival screenings
 * never masquerade as theatrical or digital releases.
 * Types 2|3 = theatrical; types 4|5|6 = online/home (Digital, Physical, TV).
 */
export function extractMovieRelease(tmdbInfo, fallbackReleased = null) {
  const status = typeof (tmdbInfo && tmdbInfo.status) === "string" && tmdbInfo.status.trim()
    ? tmdbInfo.status.trim()
    : null;
  let theatrical = null;
  let theatricalConfirmed = false;
  let online = null;
  const takeEarlier = (cur, cand) => (cand && (!cur || cand < cur) ? cand : cur);
  const countries = tmdbInfo && tmdbInfo.release_dates && Array.isArray(tmdbInfo.release_dates.results)
    ? tmdbInfo.release_dates.results
    : [];
  for (const c of countries) {
    const rels = c && Array.isArray(c.release_dates) ? c.release_dates : [];
    for (const r of rels) {
      if (!r) continue;
      const t = Number(r.type);
      const dt = cleanIsoDate(r.release_date);
      if (!dt) continue;
      if (t === 2 || t === 3) {
        theatrical = takeEarlier(theatrical, dt);
        theatricalConfirmed = true;
      } else if (t === 4 || t === 5 || t === 6) {
        online = takeEarlier(online, dt);
      }
    }
  }
  const topRel = cleanIsoDate(tmdbInfo && tmdbInfo.release_date) || cleanIsoDate(fallbackReleased);
  if (!theatrical) {
    theatrical = topRel;
  } else if (topRel) {
    const thDays = parseIsoDays(theatrical);
    const topDays = parseIsoDays(topRel);
    if (thDays != null && topDays != null && thDays - topDays > 1095) {
      theatrical = topRel;
    }
  }
  if (!status && !theatrical && !online) return null;
  return { status, theatricalDate: theatrical, theatricalConfirmed, onlineDate: online };
}

function mapTmdbStatus(status) {
  const low = String(status || "").trim().toLowerCase();
  if (!low) return "unknown";
  if (low === "released") return "released";
  if (low === "canceled" || low === "cancelled") return "canceled";
  if (low === "rumored" || low === "planned" || low === "in production" || low === "post production") {
    return "upcomingStatus";
  }
  return "unknown";
}

/**
 * 1:1 with `TitleMetadataSpec.classifyMovieRelease`.
 * `streamState`: "pending" | "hasUsable" | "camOnly" | "noStreams"
 */
export function classifyMovieRelease(release, { todayIso = todayIsoUtc(), streamState = "pending" } = {}) {
  if (streamState === "hasUsable") {
    return { kind: "online", date: null, camOnly: false };
  }
  const today = parseIsoDays(todayIso);
  if (today == null) {
    return streamState === "camOnly"
      ? { kind: "camOnly", date: null, camOnly: true }
      : { kind: "online", date: null, camOnly: false };
  }
  const status = mapTmdbStatus(release && release.status);
  const td = parseIsoDays(release && release.theatricalDate);
  const tc = !!(release && release.theatricalConfirmed);
  const od = parseIsoDays(release && release.onlineDate);
  const isCam = streamState === "camOnly";

  if (od != null) {
    if (od <= today) return { kind: "online", date: null, camOnly: false };
    if (status === "canceled") return { kind: "canceled", date: null, camOnly: false };
    if (td != null) {
      if (td > today && !isCam) {
        return { kind: "upcoming", date: isoFromDays(td <= od ? td : od), camOnly: false };
      }
      if (today - td <= RECENT_THEATRICAL_DAYS) {
        if (tc || isCam) {
          return { kind: "digitalScheduled", date: isoFromDays(od), camOnly: isCam };
        }
        return { kind: "upcoming", date: isoFromDays(od), camOnly: false };
      }
      return isCam
        ? { kind: "camOnly", date: null, camOnly: true }
        : { kind: "online", date: null, camOnly: false };
    }
    if (status === "upcomingStatus" && !isCam) {
      return { kind: "upcoming", date: isoFromDays(od), camOnly: false };
    }
    return { kind: "digitalScheduled", date: isoFromDays(od), camOnly: isCam };
  }

  if (status === "canceled") return { kind: "canceled", date: null, camOnly: false };

  if (td != null) {
    if (td > today) {
      return isCam
        ? { kind: "inTheaters", date: null, camOnly: true }
        : { kind: "upcoming", date: isoFromDays(td), camOnly: false };
    }
    if (status === "upcomingStatus") {
      return isCam
        ? { kind: "inTheaters", date: null, camOnly: true }
        : { kind: "upcoming", date: null, camOnly: false };
    }
    if (tc && today - td <= RECENT_THEATRICAL_DAYS) {
      return { kind: "inTheaters", date: null, camOnly: isCam };
    }
    return isCam
      ? { kind: "camOnly", date: null, camOnly: true }
      : { kind: "online", date: null, camOnly: false };
  }

  if (status === "upcomingStatus") {
    return isCam
      ? { kind: "camOnly", date: null, camOnly: true }
      : { kind: "upcoming", date: null, camOnly: false };
  }
  return isCam
    ? { kind: "camOnly", date: null, camOnly: true }
    : { kind: "online", date: null, camOnly: false };
}

const NOT_OUT_WORDS = new Set(["not yet aired", "upcoming", "not yet released", "unreleased", "tba"]);

/** Its day in UTC, as today is: "2027-01-02T00:05:00+09:00" is January 1st. null without a date */
function utcDay(raw) {
  const day = cleanIsoDate(raw);
  const at = day && /^.{10}[T ](\d{2}):(\d{2})(?::\d{2}(?:[.,]\d+)?)?([+-])(\d{2}):?(\d{2})$/.exec(raw.trim());
  if (!at) return day;
  const ahead = (Number(at[4]) * 60 + Number(at[5])) * (at[3] === "-" ? -1 : 1);
  return isoFromDays(parseIsoDays(day) + Math.floor((Number(at[1]) * 60 + Number(at[2]) - ahead) / 1440));
}

/** January 1st is what databases write when they only know the year */
function comingLater(released, year, todayIso) {
  const day = utcDay(released);
  const written = day && day > todayIso ? cleanIsoDate(released) : null;
  if (written && !written.endsWith("-01-01")) return day;
  const y = written ? written.slice(0, 4) : (/\d{4}/.exec(String(year || "")) || [])[0];
  return y && y >= todayIso.slice(0, 4) ? y : "";
}

/**
 * A title that isn't out has "Coming Jan 9" where Play is: when it comes, as a day ("2027-01-09"), only a year ("2027")
 * or "" when nobody knows. null: Play stays, also when nothing says that it isn't out. 1:1 with `comingFilm` and
 * `comingShow` in `TitleMetadataSpec.lean` and `VeraTitleMetadata.comingWhen`.
 * `started`: they're in it, have seen it or have it downloaded. `release`: a film's release dates, when they're known.
 */
export function comingWhen({ type, status, released, year, episodes = [], release = null, streamState = "pending", started = false }, todayIso = todayIsoUtc()) {
  if (started || streamState === "hasUsable") return null;
  const said = NOT_OUT_WORDS.has(String(status || "").trim().toLowerCase()) || mapTmdbStatus(status) === "upcomingStatus";
  const own = utcDay(released);
  const ahead = (!!own && own > todayIso) || ((/\d{4}/.exec(String(year || "")) || [""])[0] > todayIso.slice(0, 4));
  if (type === "movie") {
    if (streamState === "camOnly") return null;
    if (!release) return said || ahead ? comingLater(released, year, todayIso) : null;
    const verdict = classifyMovieRelease(release, { todayIso, streamState });
    const confirmed = !!release.theatricalConfirmed || !!release.onlineDate;
    // (a release on the list, over by now: only the status is behind)
    if (verdict.kind === "upcoming" && confirmed && !verdict.date) return null;
    if (verdict.kind === "upcoming") return confirmed && verdict.date ? verdict.date : comingLater(verdict.date || released, year, todayIso);
    return said && !confirmed ? comingLater(released, year, todayIso) : null;
  }
  // (a recap or a trailer among the specials can be out long before the show)
  const shown = episodes.filter((v) => Number(v.season) !== 0 || v.season == null);
  const regular = shown.length ? shown : episodes;
  const days = regular.map((v) => utcDay(v.released));
  if (days.some((d) => d && d <= todayIso)) return null;
  const allToCome = regular.length > 0 && regular.every((v, i) => days[i] || v.upcoming);
  if (!said && !allToCome && !ahead) return null;
  return days.filter(Boolean).sort()[0] || comingLater(released, year, todayIso);
}

/** "Coming Jan 9", "Coming Mar 5, 2028", "Coming 2028" or "Coming soon" */
export function comingLabel(at, todayIso = todayIsoUtc()) {
  return `Coming ${formatShortReleaseDate(at, todayIso) || at || "soon"}`;
}

export function formatReleaseBadge(verdict, todayIso = todayIsoUtc()) {
  if (!verdict || verdict.kind === "online") return null;
  const shortDt = verdict.date ? formatShortReleaseDate(verdict.date, todayIso) : "";
  const longDt = verdict.date ? formatLongReleaseDate(verdict.date) : "";
  switch (verdict.kind) {
    case "canceled":
      return { label: "Canceled", detail: "This movie was canceled.", tone: "neutral", kind: verdict.kind };
    case "upcoming":
      return {
        label: shortDt ? `Coming ${shortDt}` : "Coming soon",
        detail: longDt ? `Not released yet — scheduled for ${longDt}.` : "Not released yet.",
        tone: "neutral",
        kind: verdict.kind,
      };
    case "digitalScheduled":
      return {
        label: verdict.camOnly
          ? (shortDt ? `Digital ${shortDt} · CAM only` : "In theaters · CAM only")
          : (shortDt ? `In theaters · Digital ${shortDt}` : "In theaters"),
        detail: verdict.camOnly
          ? (longDt
            ? `No digital release yet (expected ${longDt}) — only CAM streams are available.`
            : "No digital release yet — only CAM streams are available.")
          : (longDt
            ? `Still in theaters — digital release expected ${longDt}.`
            : "Still in theaters — no digital release yet."),
        tone: "amber",
        kind: verdict.kind,
      };
    case "inTheaters":
      return {
        label: verdict.camOnly ? "In theaters · CAM only" : "In theaters · No digital release",
        detail: verdict.camOnly
          ? "Still in theaters — only CAM streams are available right now."
          : "Still in theaters — no digital release date announced yet.",
        tone: "amber",
        kind: verdict.kind,
      };
    case "camOnly":
      return {
        label: "CAM only · No digital release",
        detail: "Only CAM streams are available right now — no digital release found.",
        tone: "amber",
        kind: verdict.kind,
      };
    default:
      return null;
  }
}

// =============================================================================
// Network & Studio Deduplication / Canonicalization
// =============================================================================

const FEED_PAREN_RE = /\s*\((?:us|u\.s\.|usa|uk|u\.k\.|ca|canada|au|australia|nz|new zealand|ie|ireland|asia|southeast asia|sea|europe|emea|cee|latin america|latam|middle east|mena|africa|nordic|scandinavia|benelux|international|global|worldwide|france|germany|spain|italy|japan|korea|india|brazil|mexico|poland|netherlands|sweden|norway|denmark|finland|portugal|turkey|russia|taiwan|hong kong|philippines|israel|arabic|arabia|espana|españa|italia|deutschland|brasil|mexico|méxico|latinoamerica|latinoamérica|francia|east|west|hd|sd|4k|uhd|\+1|\+2|scotland|wales|northern ireland|london|england)\)\s*$/i;

const FEED_SUFFIX_RE = /(?:(?:\s*[-–—:/]\s*|\s+)(?:east|west|hd|sd|4k|uhd|\+1|\+2|24\/7|on demand|vod|uk|u\.k\.|us|u\.s\.|usa|ca|canada|au|australia|nz|new zealand|ie|ireland|southeast asia|asia|sea|europe|emea|cee|latin america|latam|middle east|mena|africa|nordic|scandinavia|benelux|international|global|worldwide|france|germany|spain|italy|japan|korea|india|brazil|mexico|poland|netherlands|sweden|norway|denmark|finland|portugal|turkey|russia|taiwan|hong kong|philippines|israel|arabic|arabia|españa|espana|italia|deutschland|brasil|méxico|latinoamérica|latinoamerica|francia|northern ireland|scotland|wales|london|england))\s*$/i;

const LEGAL_SUFFIX_RE = /(?:,?\s+(?:inc\.?|incorporated|llc|l\.l\.c\.|ltd\.?|limited|corp\.?|corporation|co\.?|company|gmbh|plc|s\.a\.|s\.r\.l\.|b\.v\.|k\.k\.|a\.g\.|ag|pty\.?))\s*$/i;

const FAMILY_SUFFIX_RE = /(?:(?:\s*[-–—:/]\s*|\s+)(?:studios?|television|tv|entertainment|productions?|pictures|films?|animation|networks?|originals?|channel|media|group|broadcasting|broadcast|home video|interactive|digital|worldwide|distribution|international))\s*$/i;

function collapseSpace(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function stripLoop(raw, patterns) {
  let cur = collapseSpace(raw);
  for (let i = 0; i < 6; i++) {
    let next = cur;
    for (const re of patterns) {
      const cand = next.replace(re, "").trim();
      if (cand.length >= 2 && cand !== next) {
        next = cand;
        break;
      }
    }
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

/** Normalized base key for network regional/feed deduplication ("Cartoon Network East" -> "cartoon network"). */
export function normalizeBrandBase(name) {
  return stripLoop(name, [FEED_PAREN_RE, FEED_SUFFIX_RE]);
}

/** Normalized base key for production companies (strips regional tags + corporate legal suffixes). */
export function normalizeCompanyBase(name) {
  return stripLoop(name, [FEED_PAREN_RE, LEGAL_SUFFIX_RE, FEED_SUFFIX_RE]);
}

/** Brand family key for suppressing studio echoes on the series Network row ("Cartoon Network Studios" -> "cartoon"). */
export function brandFamilyKey(name) {
  let base = stripLoop(name, [FEED_PAREN_RE, LEGAL_SUFFIX_RE, FEED_SUFFIX_RE]);
  if (base.endsWith("+") && base.length >= 3) base = base.slice(0, -1).trim();
  const fam = stripLoop(base, [FAMILY_SUFFIX_RE]);
  return fam.length >= 2 ? fam : base;
}

function brandQualityScore(item, baseKey, originSet) {
  const rawNorm = collapseSpace(item && item.name);
  const unadorned = rawNorm === baseKey ? 1 : 0;
  const cc = String((item && item.country) || "").trim().toUpperCase();
  const matchesOrigin = cc && originSet.has(cc) ? 1 : 0;
  const isUS = cc === "US" ? 1 : 0;
  const hasLogo = item && item.logo ? 1 : 0;
  const hasId = item && Number(item.id) > 0 ? 1 : 0;
  return unadorned * 16 + matchesOrigin * 8 + isUS * 4 + hasLogo * 2 + hasId;
}

/**
 * Deduplicates a list of network or company brand items by canonical base key,
 * keeping the highest-quality representative in first-seen slot order (1:1 with `TitleMetadataSpec.dedupeBrands`).
 */
export function dedupeBrands(items, { originCountries = [], kind = "network" } = {}) {
  if (!Array.isArray(items) || !items.length) return [];
  const originSet = new Set(
    (Array.isArray(originCountries) ? originCountries : String(originCountries || "").split(/[,\s]+/))
      .map((x) => String(x || "").trim().toUpperCase())
      .filter(Boolean)
  );
  const keyFn = kind === "company" ? normalizeCompanyBase : normalizeBrandBase;
  const out = [];
  const scores = [];
  const byKey = new Map();
  const byId = new Map();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || !String(item.name || "").trim()) continue;
    const baseKey = keyFn(item.name);
    if (!baseKey) continue;
    const id = Number(item.id) > 0 ? Number(item.id) : null;
    const score = brandQualityScore(item, baseKey, originSet);
    const existingIdx = byKey.has(baseKey) ? byKey.get(baseKey) : (id != null && byId.has(id) ? byId.get(id) : -1);
    if (existingIdx < 0) {
      const slot = out.length;
      out.push(item);
      scores.push(score);
      byKey.set(baseKey, slot);
      if (id != null) byId.set(id, slot);
    } else if (score > scores[existingIdx]) {
      const prev = out[existingIdx];
      const prevId = Number(prev && prev.id) > 0 ? Number(prev.id) : null;
      if (prevId != null && prevId !== id && byId.get(prevId) === existingIdx) byId.delete(prevId);
      out[existingIdx] = item;
      scores[existingIdx] = score;
      byKey.set(baseKey, existingIdx);
      if (id != null) byId.set(id, existingIdx);
    }
  }
  return out;
}

/**
 * Selects the brand pills for a title page (`movie` -> Production, anime `series` -> Studio,
 * other `series` -> Network + at most 1 non-echo production company, capped at 4).
 */
export function selectBrandPills(type, networks, companies, { anime = false, originCountries = [] } = {}) {
  const cleanNets = dedupeBrands(networks, { originCountries, kind: "network" });
  const cleanCos = dedupeBrands(companies, { originCountries, kind: "company" });
  if (type !== "series") {
    return { heading: "Production", pills: cleanCos.slice(0, 4) };
  }
  if (anime && cleanCos.length) {
    return { heading: "Studio", pills: cleanCos.slice(0, 4) };
  }
  const netFamilies = new Set(cleanNets.map((n) => brandFamilyKey(n.name)).filter(Boolean));
  const netBases = new Set(cleanNets.map((n) => normalizeBrandBase(n.name)).filter(Boolean));
  const extra = cleanCos.filter((c) => {
    const fam = brandFamilyKey(c.name);
    const base = normalizeCompanyBase(c.name);
    return !netFamilies.has(fam) && !netBases.has(base);
  });
  const pills = cleanNets.concat(extra.slice(0, 1)).slice(0, 4);
  return { heading: pills.length > 1 && cleanNets.length > 1 ? "Networks" : "Network", pills };
}
