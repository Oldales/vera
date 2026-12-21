// Layer 3 vector search: the rules the builder, the Worker and the evaluation share, 1:1 with
// vera/proofs/CatalogVectorSpec.lean (change the proof first; `vera/test/catalog-vector-spec.test.mjs` replays
// its cases here). Pure JS: no Node-only imports, so the Worker runs the same code.

import { veraGenres } from "../../vera/reco/genres.js";
import { decodeSubgenreMasks, parseTitleId } from "./taxonomy.mjs";

export const VECTOR_SCHEMA = 1;
export const EMBED_MODEL = "@cf/google/embeddinggemma-2";
export const EMBED_DIMS = 768;
/** Raise it when `titleText` or its embedding prefixes change: every title is embedded again. */
export const TEMPLATE_VERSION = 2;
/** Vectorize gives up to 100 matches when no values or metadata are asked for. */
export const VECTOR_TOP_K = 60;
export const RRF_K = 60;
export const RRF_SCALE = 1000000;
export const MIN_COVERAGE_MILLI = 900;
/** Milli cosine. Two titles taken at random are closer than this 5 times in 100 for EmbeddingGemma 2. */
export const NEIGHBOUR_FLOOR = 760;
export const ACTIVE_MANIFEST_KEY = "vectors/active.json";
export const DESCRIPTION_MIN = 3;
export const DESCRIPTION_MAX = 300;
export const DOCUMENT_PREFIX = "title: none | text: ";
export const QUERY_PREFIX = "task: search result | query: ";
export const FORYOU_MAX_SEEDS = 24;
export const FORYOU_MAX_NEG = 16;
export const FORYOU_MAX_CLUSTERS = 3;
export const FORYOU_CLUSTER_FLOOR = 780;
export const FORYOU_NEG_BETA_MILLI = 250;
export const FORYOU_TOP_K = 40;
// Minimum Vectorize approximate (PQ) cosine score for `/v1/for-you/search` matches.
// Live Vectorize v2 PQ scores compress ~0.89 exact cosine to ~0.63 and rank-40 Rocchio matches to ~0.44-0.54;
// 0.40 drops unrelated/orthogonal titles while preserving live top-40 EmbeddingGemma 2 hits.
export const FORYOU_MATCH_FLOOR_MILLI = 400;

/** Asymmetric task prefixes expected by EmbeddingGemma 2. */
export const documentInput = (text) => `${DOCUMENT_PREFIX}${text}`;
export const queryInput = (text) => `${QUERY_PREFIX}${text}`;

/** Workers AI request payload for `@cf/google/embeddinggemma-2`. */
export const embedPayload = (inputs) => ({ input: inputs });

/**
 * Unwraps OpenAI-style `{ data: [{ index, embedding }] }` (returned by `@cf/google/embeddinggemma-2`) into a
 * plain array of vectors ordered by `index`, or returns null when the response shape is unexpected.
 */
export function extractEmbeddings(out) {
  if (!out || !Array.isArray(out.data)) return null;
  if (!out.data.every((item) => item && typeof item === "object" && !Array.isArray(item) && Number.isInteger(item.index) && Array.isArray(item.embedding))) {
    return null;
  }
  const items = [...out.data].sort((a, b) => a.index - b.index);
  if (!items.every((item, i) => item.index === i)) return null;
  return items.map((item) => item.embedding);
}

/**
 * Greedy cluster choice for one incoming seed against existing cluster centroids' milli-cosines
 * (`pickCluster` in vera/proofs/CatalogVectorSpec.lean, section 11).
 */
export function pickCluster(sims, maxClusters = FORYOU_MAX_CLUSTERS, floor = FORYOU_CLUSTER_FLOOR) {
  if (!Array.isArray(sims) || !sims.length) return 0;
  let bestIdx = 0;
  let bestSim = sims[0];
  for (let i = 1; i < sims.length; i++) {
    if (sims[i] > bestSim) {
      bestSim = sims[i];
      bestIdx = i;
    }
  }
  if (bestSim >= floor) return bestIdx;
  if (sims.length < maxClusters) return sims.length;
  return bestIdx;
}

/** Excludes every seed, negative title, and library ID from ranked candidates (`excludeForYou`). */
export function excludeForYou(excluded, ranked) {
  const drop = excluded instanceof Set ? excluded : new Set(excluded || []);
  return (ranked || []).filter((pk) => !drop.has(pk));
}

/**
 * Builds up to `maxClusters` unit-length taste centroids from weighted positive title vectors,
 * optionally applying bounded Rocchio repulsion away from negative (dropped/disliked) vectors.
 * @param {{pk:number, w:number, vector:ArrayLike<number>}[]} posEntries
 * @param {ArrayLike<number>[]} [negVectors]
 * @returns {number[][]}
 */
export function buildTasteCentroids(
  posEntries,
  negVectors = [],
  { maxClusters = FORYOU_MAX_CLUSTERS, floor = FORYOU_CLUSTER_FLOOR, negBetaMilli = FORYOU_NEG_BETA_MILLI } = {},
) {
  const validPos = [];
  for (const e of posEntries || []) {
    const w = Number(e && e.w);
    if (!e || !(w > 0) || !Number.isFinite(w) || !validVector(e.vector)) continue;
    const unit = normalizeVector(e.vector);
    if (!unit) continue;
    validPos.push({ pk: Number(e.pk) || 0, w, vector: unit });
  }
  if (!validPos.length) return [];
  validPos.sort((a, b) => b.w - a.w || a.pk - b.pk);

  const dot = (a, b) => {
    let s = 0;
    for (let i = 0; i < EMBED_DIMS; i++) s += a[i] * b[i];
    return s;
  };
  const weightedCentroid = (items) => {
    const sum = new Float64Array(EMBED_DIMS);
    let tw = 0;
    for (const it of items) {
      for (let i = 0; i < EMBED_DIMS; i++) sum[i] += it.vector[i] * it.w;
      tw += it.w;
    }
    if (!(tw > 0)) return null;
    for (let i = 0; i < EMBED_DIMS; i++) sum[i] /= tw;
    return validVector(sum) ? normalizeVector(sum) : null;
  };

  const clusters = [];
  for (const item of validPos) {
    const sims = clusters.map((cl) => Math.max(0, Math.floor(dot(item.vector, cl.centroid) * 1000 + 1e-6)));
    const idx = pickCluster(sims, maxClusters, floor);
    if (idx === clusters.length) {
      clusters.push({ items: [item], centroid: item.vector });
    } else {
      clusters[idx].items.push(item);
      const next = weightedCentroid(clusters[idx].items);
      if (next) clusters[idx].centroid = next;
    }
  }

  const validNeg = [];
  for (const v of negVectors || []) {
    if (!validVector(v)) continue;
    const unit = normalizeVector(v);
    if (unit) validNeg.push(unit);
  }
  let negMean = null;
  if (validNeg.length && negBetaMilli > 0) {
    negMean = new Float64Array(EMBED_DIMS);
    for (const v of validNeg) for (let i = 0; i < EMBED_DIMS; i++) negMean[i] += v[i] / validNeg.length;
  }
  const beta = negBetaMilli / 1000;
  return clusters.map((cl) => {
    let vec = cl.centroid;
    if (negMean) {
      const adj = new Float64Array(EMBED_DIMS);
      for (let i = 0; i < EMBED_DIMS; i++) adj[i] = vec[i] - beta * negMean[i];
      if (validVector(adj)) vec = normalizeVector(adj);
    }
    return Array.from(vec);
  });
}

// ============================================================================
// 1-3. Fusion, hydration
// ============================================================================

/** What one list gives a title at a 1-based rank (`rrfTerm`). */
export function rrfTerm(rank) {
  return rank === null || rank === undefined ? 0 : Math.floor(RRF_SCALE / (RRF_K + rank));
}

/**
 * Reciprocal rank fusion with equal weights (`fuse`): every title any list holds, best score first, ties by
 * catalog ID (pk). A title repeated inside one list counts at its first place.
 * @param {number[][]} lists pks, best first
 * @returns {{pk:number, score:number}[]}
 */
export function rrfFuse(lists) {
  const scores = new Map();
  for (const list of lists) {
    const seen = new Set();
    list.forEach((pk, i) => {
      if (seen.has(pk)) return;
      seen.add(pk);
      scores.set(pk, (scores.get(pk) || 0) + rrfTerm(i + 1));
    });
  }
  return [...scores].map(([pk, score]) => ({ pk, score })).sort((a, b) => b.score - a.score || a.pk - b.pk);
}

/** The page: titles whose live row passed every hard filter, in fused order, at most `limit` (`hydrate`). */
export function hydrateRanked(passing, limit, ranked) {
  const out = [];
  for (const pk of ranked) {
    if (out.length >= limit) break;
    if (passing.has(pk)) out.push(pk);
  }
  return out;
}

/** What a search amounts to (`outcome`): only "hybrid" with no rows means that nothing fits. */
export function searchOutcome({ enabled, usable, budget, embedded, vector, keyword, rows }) {
  if (!(enabled && usable && budget && embedded && vector && rows)) return "unavailable";
  return keyword ? "hybrid" : "degraded";
}

/** One more embedding today: the new count when there is room, else null (`spend`). */
export function spendOne(used, cap) {
  return used < cap ? used + 1 : null;
}

// ============================================================================
// 6-7. Embedding work, generations
// ============================================================================

/** What to do with one title's vector (`work`): hashes of its text now and as the slot recorded it. */
export function vectorWork(want, have) {
  const w = want ?? null;
  const h = have ?? null;
  if (w === null) return h === null ? "nothing" : "delete";
  return w === h ? "keep" : "embed";
}

/** The slot a job may write to: never the live one (`buildSlot`). */
export function buildSlot(active) {
  return active && active.slot === "a" ? "b" : "a";
}

/** A build goes live only when every check passed on enough of the catalog (`mayActivate`). */
export function mayActivate({ countsMatch, samplesFound, deletedGone, selfFirst, coverageMilli }) {
  return !!(countsMatch && samplesFound && deletedGone && selfFirst) && coverageMilli >= MIN_COVERAGE_MILLI;
}

const withoutPrevious = (manifest) => {
  if (!manifest) return null;
  const { previous, ...own } = manifest;
  return own;
};

/**
 * Before a job writes to a slot, the manifest stops offering it for a rollback (`beginBuild`): that slot is about
 * to hold half of something else.
 */
export function beginBuild(active) {
  if (!active || !active.previous || active.previous.slot !== buildSlot(active)) return active;
  return { ...active, previous: null };
}

/** The next manifest goes live and keeps the one before it (`activate`). Refused: the live one stays. */
export function activateManifest(active, next, checks) {
  return mayActivate(checks) ? { ...withoutPrevious(next), previous: withoutPrevious(active) } : active;
}

/** Back to the manifest before (`rollback`), which keeps this one in turn. Nothing before: unchanged. */
export function rollbackManifest(active) {
  return active && active.previous ? { ...active.previous, previous: withoutPrevious(active) } : active;
}

/** Can a query embedded with this code's model be compared with that index? */
export function manifestUsable(manifest) {
  if (!manifest || typeof manifest !== "object") return false;
  return manifest.schema === VECTOR_SCHEMA
    && manifest.model === EMBED_MODEL
    && manifest.template === TEMPLATE_VERSION
    && manifest.dims === EMBED_DIMS
    && (manifest.slot === "a" || manifest.slot === "b")
    && typeof manifest.generation === "string" && manifest.generation !== ""
    && Number(manifest.coverageMilli) >= MIN_COVERAGE_MILLI
    && Number(manifest.index?.count) > 0;
}

// ============================================================================
// 9. Semantic neighbours
// ============================================================================

/** A milli cosine, or 0 for a pair no closer than chance (`semanticSim`). */
export function semanticSim(cosine) {
  if (cosine === null || cosine === undefined || cosine < NEIGHBOUR_FLOOR) return 0;
  return Math.min(1000, cosine);
}

// ============================================================================
// Vectors
// ============================================================================

/** The right size, finite numbers only, and not all zero. */
export function validVector(values, dims = EMBED_DIMS) {
  if (!values || values.length !== dims) return false;
  let sum = 0;
  for (let i = 0; i < dims; i++) {
    const v = values[i];
    if (typeof v !== "number" || !Number.isFinite(v)) return false;
    sum += v * v;
  }
  return Number.isFinite(sum) && sum > 1e-12;
}

export function normalizeVector(values) {
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i] * values[i];
  const len = Math.sqrt(sum);
  return Float32Array.from(values, (v) => v / len);
}

// ============================================================================
// Texts
// ============================================================================

// How a title feels, as TMDB's and AniList's tags say it. They arrive in the same list as plot keywords, so this
// list is what sends a tag to the feel text. A tag that is in neither list below is plot.
const FEEL_TAGS = new Set(`
absurd|admiring|adoring|affectation|aggressive|ambiguous|ambivalent|amused|angry|angst|antagonistic|anxious
appreciative|approving|arrogant|assertive|atmospheric|audacious|authoritarian|awestruck|baffled|bewildered|bitter
bittersweet|bleak|blunt|bold|brooding|callous|calm|candid|casual|cautionary|celebratory|character study|cheerful|clinical
comforting|commanding|compassionate|complex|complicated|conceited|condescending|confused|contemplative|contemptuous
cozy|critical|cruel|curious|cynical|dark comedy|dark fantasy|dark humor|deadpan|defiant|demeaning|depressing
derisive|desperate|detached|didactic|diffident|disdainful|disgusted|disheartening|disrespectful|disturbed|disturbing|doubtful
dramatic|dreamlike|dreary|dry humor|earnest|ecstatic|eerie|egotistical|empathetic|enchant|enchanting|encouraging
enigmatic|enthusiastic|episodic|euphoric|excited|exhilarated|existentialism|exuberant|familiar|farcical|feel good|feel-good
feelgood|foreboding|forceful|formal|frantic|frightened|frustrated|furious|gentle|gloomy|grand|grim|grimdark|gritty
gothic|harsh|haunting|heart warming|heartbreaking|heartwarming|hilarious|hopeful|horrified|hostile|humorous|hypnotic
impassioned|incredulous|informative|inspirational|inspiring|intense|intimate|introspective|ironic|irreverent|iyashikei
joyful|joyous|light|lighthearted|light-hearted|loving|macabre|matter of fact|meditative|melancholic|melancholy|melodramatic
mischievous|mocking|moody|morbid|mysterious|mystical|neo-noir|noir|nostalgic|ominous|optimistic|ornate|paranoid
parody|pensive|persuasive|pessimistic|philosophical|playful|poetic|powerful|pretentious|provocative|psychedelic|psychological
psychological drama|psychological horror|psychological thriller|quiet|quirky|reflective|relaxed|relaxing|rebellious|reverent
ridiculous|romantic|sarcastic|sardonic|satire|satirical|scary|scathing|sceptical|screwball comedy|sentimental|serene
shocking|slapstick|slapstick comedy|slice of life|slow burn|slow cinema|somber|sombre|soothing|speculative|straightforward
surreal|surreal comedy|surrealism|suspense|suspenseful|sweet|sympathetic|tearjerker|tender|tense|thoughtful|thought-provoking
tragic|tragedy|unassuming|uneasy|unsettling|uplifting|urgent|vibrant|vindictive|violent|whimsical|whimsy|wholesome|wistful
witty|wonder|worried|zealous
`.trim().split(/[|\n]+/).map((s) => s.trim()).filter(Boolean));

// Said of how a title was made, cast or sold: neither its story nor its feel.
const META_TAGS = new Set(`
3d animation|2d animation|adult animation|aftercreditsstinger|anime|anthology|black and white|bishounen|box office flop
cgi|color|colour|computer animation|crossover|duringcreditsstinger|east asian lead|edited from tv series|ensemble cast
female protagonist|flashback|full cgi|hand drawn animation|independent film|josei|kids|live action and animation
live action remake|live-action remake|low budget|male protagonist|miniseries|mini-series|multiple perspectives|narration
non-linear narrative|nonlinear timeline|not yet dubbed|pixar|post-credits scene|prequel|reboot|remake|seinen|sequel
short film|shoujo|shounen|silent film|sitcom|spin off|spin-off|stop motion|telenovela|voice over|voiceover|woman director
heterosexual|individual|adventurer|work|matter|family life|urban|school
`.trim().split(/[|\n]+/).map((s) => s.trim()).filter(Boolean));
const META_RE = /^(?:based on |primarily |inspired by |edited from |part of |marvel cinematic|dc extended|dc universe|1?\d{3}s$|20\d0s$)/;

// Only these sources carry words about the title itself: "imdb" repeats the genres, "compiled" is `sub:` and
// "tmdb_kw" is `kw:` IDs.
const WORD_SOURCES = new Set(["tmdb", "anilist", "tvmaze", "prev"]);

/** One spelling for the same text: composed characters, single spaces, no control characters. */
export function normalizeText(raw) {
  return String(raw ?? "").normalize("NFKC").replace(/[\p{Cc}\p{Cf}]+/gu, " ").replace(/\s+/g, " ").trim();
}

/** The catalog keeps 280 characters of an overview: drop the word the cut went through. */
export function wholeOverview(raw) {
  const text = normalizeText(raw);
  if (text.length < 278 || /[.!?…"'”’)\]。！？]$/u.test(text)) return text;
  const cut = text.lastIndexOf(" ");
  return cut > 200 ? text.slice(0, cut).replace(/[\s,;:–—-]+$/u, "") : text;
}

const GENRE_WORDS = new Set([
  ...Object.values(veraGenres.TMDB_GENRE_NAMES).map((s) => String(s).toLowerCase()),
  "sci-fi", "sci fi", "science fiction", "animation", "family", "music", "biography", "history", "war", "sport", "short",
]);

/**
 * The tags of a title as words, split by what they say. A row's `tags` are `[{tag, source}]` in the catalog's own
 * order, which this keeps out of the text: the words are sorted, so the same tags always give the same text.
 */
function splitTags(tags) {
  const plot = new Set();
  const feel = new Set();
  for (const t of Array.isArray(tags) ? tags : []) {
    const tag = normalizeText(t && t.tag).toLowerCase();
    if (!tag || !WORD_SOURCES.has(t.source) || tag.includes(":") || /^\d+$/.test(tag)) continue;
    if (META_TAGS.has(tag) || META_RE.test(tag) || GENRE_WORDS.has(tag)) continue;
    (FEEL_TAGS.has(tag) ? feel : plot).add(tag);
  }
  return { plot: [...plot].sort(), feel: [...feel].sort() };
}

/** What happens in it: the overview and its plot keywords. Empty when the catalog holds neither. */
export function storyText(row) {
  const overview = wholeOverview(row.overview);
  const { plot } = splitTags(row.tags);
  return [overview, plot.length ? `Themes: ${plot.join(", ")}.` : ""].filter(Boolean).join(" ");
}

/**
 * What it's like: subgenres, tone words, genres and era. Popularity, votes and ages stay out. The era alone says
 * nothing about a title, so without any of the rest there is no text.
 */
export function feelText(row) {
  const { feel } = splitTags(row.tags);
  const subs = (row.subgenres || []).map((key) => veraGenres.SUBGENRES[key]?.label).filter(Boolean).sort();
  const genres = [...new Set((row.genreIds || []).map((id) => veraGenres.TMDB_GENRE_NAMES[id]).filter(Boolean))].sort();
  if (!feel.length && !subs.length && !genres.length) return "";
  const year = Number(row.year);
  return [
    subs.length ? `Style: ${subs.join(", ")}.` : "",
    feel.length ? `Mood: ${feel.join(", ")}.` : "",
    genres.length ? `Genre: ${genres.join(", ")}.` : "",
    row.isAnime ? "Anime." : "",
    year >= 1880 && year <= 2100 ? `From the ${Math.floor(year / 10) * 10}s.` : "",
  ].filter(Boolean).join(" ");
}

/**
 * What is embedded for a title: its story, its feel and who made it, in one text. Two vectors, one for each half,
 * did worse on the evaluation's prompts (tools/catalog-eval/README.md). Empty when there is nothing but a name.
 */
export function titleText(row) {
  const text = [storyText(row), feelText(row)].filter(Boolean).join(" ");
  const makers = (row.makers || []).map(normalizeText).filter(Boolean);
  return text && makers.length ? `${text} By ${makers.join(", ")}.` : text;
}

const parseJson = (raw, fallback) => {
  if (typeof raw !== "string" || !raw) return fallback;
  return JSON.parse(raw);
};

/** A `titles` row (catalog.sqlite or D1) with its `title_tags`, as the texts above read it. */
export function textRowOf(title, tags) {
  return {
    overview: title.overview,
    year: title.year,
    isAnime: !!title.is_anime,
    genreIds: parseJson(title.genre_ids, []),
    subgenres: decodeSubgenreMasks(title.subgenre_lo, title.subgenre_hi),
    makers: parseJson(title.creators_json, []),
    tags,
  };
}

// ============================================================================
// Metadata kept with each vector, and the filter made from a request
// ============================================================================

/** Facts that rarely change, so that a filter can narrow the search before the 60 best are taken. */
export function vectorMetadata(title) {
  const out = { media: title.media, anime: !!title.is_anime };
  if (Number.isInteger(title.year)) out.year = title.year;
  if (title.lang) out.lang = String(title.lang);
  if (Number.isInteger(title.runtime)) out.runtime = title.runtime;
  return out;
}

export const METADATA_INDEXES = Object.freeze({ media: "string", anime: "boolean", year: "number", lang: "string", runtime: "number" });

/**
 * A Vectorize filter every title allowed by the D1 predicates also passes: it may let more through, never less.
 * D1 decides afterwards, so metadata that went stale can only cost a candidate, not let one past a rule.
 * @param {URLSearchParams} params the same names as `/v1/query`
 */
export function vectorizeFilter(params) {
  const filter = {};
  const media = params.get("media");
  if (media === "movie" || media === "tv") filter.media = { $eq: media };
  const anime = params.get("isAnime");
  if (anime === "1" || anime === "true") filter.anime = { $eq: true };
  else if (anime === "0" || anime === "false") filter.anime = { $eq: false };

  const num = (name) => (params.get(name) ? Number(params.get(name)) : null);
  let from = num("yearMin");
  let to = num("yearMax");
  const decades = (params.get("decades") || "").split(",").filter(Boolean).map(Number)
    .filter((d) => d === 1900 || (Number.isInteger(d) && d >= 1930 && d <= 2090));
  if (decades.length) {
    const lowest = Math.min(...decades.map((d) => (d === 1900 ? -Infinity : d)));
    const highest = Math.max(...decades.map((d) => (d === 1900 ? 1929 : d + 9)));
    if (Number.isFinite(lowest)) from = Math.max(from ?? lowest, lowest);
    to = Math.min(to ?? highest, highest);
  }
  if (from !== null || to !== null) {
    filter.year = { ...(from !== null ? { $gte: from } : {}), ...(to !== null ? { $lte: to } : {}) };
  }

  const langs = (params.get("languages") || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (langs.length && !langs.includes("other")) filter.lang = { $in: langs };
  else if (langs.length === 1) filter.lang = { $nin: ["en", "ja", "ko"] };

  const short = num("runtimeMin");
  const long = num("runtimeMax");
  if (short !== null || long !== null) {
    filter.runtime = { ...(short !== null ? { $gte: short } : {}), ...(long !== null ? { $lte: long } : {}) };
  }
  return Object.keys(filter).length ? filter : null;
}

// ============================================================================
// A viewer's description
// ============================================================================

const plain = (word) => word.normalize("NFD").replace(/\p{M}+/gu, "");

const STOP_WORDS = new Set(`
a about after all also am an and any are as at be been being but by can do does else for from get give going had has have
how i if im in into is it its just kind kinda let like looking lot make makes maybe me more most much my of off on one or
our out please really s set show shows so some someone something sort stuff t than that the their them then there these
they thing things this those to too under up us very want wanna was watch watching way we were what when where which while
who will with would you your film films movie movies series tv title titles story stories
al algo algun alguna algunas algunos ante asi aunque como con cual cuando de del donde el ella en entre era es esa ese eso
esta este esto estos estas fue ha hay la las le lo los mas me mi mucho muy nos o para pelicula peliculas pero por porque que
quiero se ser serie series si sobre son su sus tal tan te tiene toda todo tu un una uno unas unos ver y ya historia historias
au aux avec c ce ces cet cette comme d dans des du elle est et eux il ils j je l leur leurs lui ma mais me mes moi mon n
ne nous on ou par plus pour qu que quelque chose qui s sa se ses si sont sur ta tes toi ton tres trop tu une veux voir vos
votre vous histoire histoires envie
`.trim().split(/\s+/));

// "no gore", "without jump scares", "nothing scary", "sin violencia", "nada de terror", "sans violence", "pas de gore":
// what follows, up to the end of the clause, is what the viewer does not want. A vector can't say "not", and a
// keyword search would look for exactly those titles.
const NEGATION_RE = /(?<![\p{L}\p{N}])(?:without|nothing|none of|not|no|avoid|except|don['’]?t want|sin|nada|ni|sans|pas|rien|aucune?)(?![\p{L}\p{N}]).*?(?=$|[.,;:!?()\n—–]|(?<![\p{L}\p{N}])(?:but|just|only|pero|solo|sólo|mais|seulement)(?![\p{L}\p{N}]))/giu;

/** The description without what it rules out. A description that only rules things out is kept whole. */
export function wantedText(description) {
  const text = normalizeText(description);
  const wanted = text.replace(NEGATION_RE, " ").replace(/\s+([.,;:!?])/g, "$1").replace(/(?:[.,;:]\s*){2,}/g, ", ")
    .replace(/\s+/g, " ").replace(/^[\s.,;:!?]+|[\s,;:]+$/g, "");
  return keywordTerms(wanted).length ? wanted : text;
}

/** The words of a description worth looking up: at most 8, the ones it says first. */
export function keywordTerms(description) {
  const out = [];
  const words = normalizeText(description).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  for (const w of words) {
    const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(w);
    if ((!cjk && w.length < 3) || STOP_WORDS.has(plain(w)) || out.includes(w)) continue;
    out.push(w);
    if (out.length >= 8) break;
  }
  return out;
}

/** pks from Vectorize matches, best first. An ID that isn't a catalog ID is left out. */
export function pksFromMatches(matches) {
  const out = [];
  for (const m of Array.isArray(matches) ? matches : []) {
    const parsed = parseTitleId(m && m.id);
    if (parsed) out.push(parsed.pk);
  }
  return out;
}
