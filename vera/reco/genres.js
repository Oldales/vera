// Vera: genre names, keys, kids-safety tables, and cross-DB sub-genre registry for every recommendation module.
// TMDB_GENRE_NAMES: TMDB's genre ids, as the AI prompts and Home's rows name them. GENRE_KEYS: the genre words
// TMDB, AniList, TheTVDB, TVmaze and metadata addons use, folded to one key each (vera/reco/tags.js caches them).
// SUBGENRES (Mood v2): preserves 36 cross-DB sub-genres/themes across TMDB, AniList, TheTVDB, TVmaze and addons
// without flattening them into 18 coarse buckets.
import { VERIFIED_TMDB_KEYWORDS } from "./tmdb-keywords.js";

const KEYWORDS = VERIFIED_TMDB_KEYWORDS;

export const veraGenres = {
  KIDS_BANNED_FILM_GENRES: [27, 53, 80, 10752, 10749],
  KIDS_BANNED_TV_GENRES: [10768, 80],
  ANILIST_KIDS_BLOCKED_GENRES: ["Ecchi", "Hentai", "Horror", "Thriller", "Psychological"],
  ANILIST_KIDS_BLOCKED_TAGS: ["Gore", "Nudity", "Suicide", "Drugs", "Torture"],

  TMDB_GENRE_NAMES: {
    28: "Action", 12: "Adventure", 16: "Animation", 35: "Comedy", 80: "Crime", 99: "Documentary", 18: "Drama",
    10751: "Family", 14: "Fantasy", 36: "History", 27: "Horror", 10402: "Music", 9648: "Mystery", 10749: "Romance",
    878: "Sci-Fi", 10770: "TV Movie", 53: "Thriller", 10752: "War", 37: "Western", 10759: "Action & Adventure",
    10762: "Kids", 10763: "News", 10764: "Reality", 10765: "Sci-Fi & Fantasy", 10766: "Soap", 10767: "Talk", 10768: "War & Politics",
  },

  GENRE_KEYS: {
    "action": "action", "action & adventure": "action", "martial arts": "action", "superhero": "action",
    "adventure": "adventure", "isekai": "adventure",
    "animation": "animation", "anime": "animation", "donghua": "animation",
    "comedy": "comedy", "sitcom": "comedy", "slice of life": "comedy", "slice-of-life": "comedy", "parody": "comedy", "dark comedy": "comedy",
    "crime": "crime", "film-noir": "crime", "noir": "crime", "detective": "crime", "true crime": "crime", "gangster": "crime",
    "documentary": "documentary", "biography": "documentary", "nature": "documentary", "docuseries": "documentary",
    "drama": "drama", "soap": "drama", "medical": "drama", "legal": "drama", "courtroom": "drama", "political": "drama", "sports": "drama", "melodrama": "drama",
    "family": "family", "kids": "family", "children": "family",
    "fantasy": "fantasy", "supernatural": "fantasy", "dark fantasy": "fantasy", "urban fantasy": "fantasy", "magic": "fantasy", "mythology": "fantasy",
    "history": "history", "historical": "history", "period drama": "history",
    "horror": "horror", "slasher": "horror", "zombie": "horror", "occult": "horror",
    "music": "music", "musical": "music",
    "mystery": "mystery", "whodunit": "mystery", "psychological": "mystery",
    "romance": "romance", "romcom": "romance", "rom-com": "romance", "romantic comedy": "romance", "shoujo": "romance",
    "science fiction": "scifi", "sci-fi": "scifi", "sci-fi & fantasy": "scifi", "cyberpunk": "scifi", "mecha": "scifi", "space opera": "scifi", "dystopia": "scifi", "time travel": "scifi",
    "thriller": "thriller", "espionage": "thriller", "spy": "thriller", "suspense": "thriller", "psychological thriller": "thriller", "survival": "thriller",
    "war": "war", "war & politics": "war", "military": "war",
    "western": "western",
  },

  TMDB_GENRE_KEYS: {
    28: "action", 12: "adventure", 16: "animation", 35: "comedy", 80: "crime", 99: "documentary", 18: "drama",
    10751: "family", 14: "fantasy", 36: "history", 27: "horror", 10402: "music", 9648: "mystery", 10749: "romance",
    878: "scifi", 10770: null, 53: "thriller", 10752: "war", 37: "western", 10759: "action",
    10762: "family", 10763: null, 10764: null, 10765: "scifi", 10766: "drama", 10767: null, 10768: "war",
  },

  // Mood v2 cross-DB sub-genres & themes. REV 173: tmdbKeywords, aliases, anilistTags and anilistDefiningGenres
  // are strong evidence (one is enough to tag a title); `weak` lists concepts (variant words of one idea) that
  // tag a title only when two different ones are present, so one broad cue (a lawyer, a high school, friendship,
  // Philosophy) never does. discoverKeywords and anilistGenres widen Mood retrieval only; they never tag.
  // vera/proofs/SubgenreMatchSpec.lean.
  SUBGENRES: {
    "noir": { label: "Neo-noir", adultOnly: true, tmdbKeywords: [KEYWORDS["neo-noir"], KEYWORDS["film noir"], KEYWORDS["noir"]], discoverKeywords: [KEYWORDS["detective"], KEYWORDS["private detective"]], tmdbGenres: [80, 9648, 53], tvGenres: [80, 9648], anilistGenres: ["Mystery"], anilistTags: ["Noir"], aliases: ["neo-noir", "noir", "film-noir", "hardboiled"], weak: [["private detective", "private eye", "private investigator"], ["femme fatale"], ["police corruption", "corrupt cop", "corrupt police"]] },
    "cozy": { label: "Cozy", adultOnly: false, tmdbKeywords: [KEYWORDS["cozy"], KEYWORDS["wholesome"]], discoverKeywords: [KEYWORDS["heartwarming"], KEYWORDS["friendship"]], tmdbGenres: [35, 10751, 16], tvGenres: [35, 10751, 16], anilistGenres: ["Slice of Life"], anilistTags: ["Iyashikei"], aliases: ["cozy", "wholesome", "comforting", "iyashikei", "cozy mystery"], weak: [["heartwarming"], ["feel good", "feel-good"], ["small town"], ["slice of life", "everyday life"], ["gentle"]] },
    "slice-of-life": { label: "Slice of life", adultOnly: false, tmdbKeywords: [KEYWORDS["slice of life"]], discoverKeywords: [KEYWORDS["coming of age"]], tmdbGenres: [18, 35], tvGenres: [18, 35, 16], anilistGenres: ["Slice of Life"], anilistTags: ["Iyashikei"], anilistDefiningGenres: ["Slice of Life"], aliases: ["slice of life", "slice-of-life", "everyday life", "iyashikei", "daily life"], weak: [["small town"], ["family life", "family relationships"], ["school life"]] },
    "isekai": { label: "Isekai", adultOnly: false, tmdbKeywords: [KEYWORDS["isekai"]], tmdbGenres: [16, 14, 12], tvGenres: [16, 10765, 10759], anilistGenres: ["Fantasy", "Adventure"], anilistTags: ["Isekai"], anime: true, aliases: ["isekai", "another world", "portal fantasy"], weak: [["reincarnation", "reincarnated"], ["video game", "virtual reality"], ["summoning", "summoned"]] },
    "iyashikei": { label: "Iyashikei", adultOnly: false, tmdbKeywords: [KEYWORDS["iyashikei"]], discoverKeywords: [KEYWORDS["slice of life"]], tmdbGenres: [16, 10751], tvGenres: [16, 10751], anilistGenres: ["Slice of Life"], anilistTags: ["Iyashikei"], anime: true, aliases: ["iyashikei", "healing anime", "cozy anime", "chill anime"], weak: [["slice of life"], ["healing"], ["relaxing", "calm"], ["countryside", "rural"]] },
    "mecha": { label: "Mecha", adultOnly: false, tmdbKeywords: [KEYWORDS["mecha"]], discoverKeywords: [KEYWORDS["robot"]], tmdbGenres: [16, 878, 28], tvGenres: [16, 10765, 10759], anilistGenres: ["Mecha", "Sci-Fi"], anilistTags: ["Real Robot", "Super Robot"], anilistDefiningGenres: ["Mecha"], anime: true, aliases: ["mecha", "giant robot", "real robot", "super robot"], weak: [["robot", "robots"], ["pilot"], ["exoskeleton", "powered armor", "power armor"]] },
    "cyberpunk": { label: "Cyberpunk", adultOnly: false, tmdbKeywords: [KEYWORDS["cyberpunk"]], discoverKeywords: [KEYWORDS["dystopia"], KEYWORDS["robot"]], tmdbGenres: [878, 28], tvGenres: [10765, 10759], anilistGenres: ["Sci-Fi"], anilistTags: ["Cyberpunk"], aliases: ["cyberpunk", "tech noir"], weak: [["dystopia", "dystopian"], ["hacker", "hacking", "cyberspace"], ["cyborg", "cybernetics", "cybernetic implant"], ["virtual reality"], ["neon"], ["megacorporation"]] },
    "time-loop": { label: "Time-bending", adultOnly: false, tmdbKeywords: [KEYWORDS["time loop"], KEYWORDS["time travel"]], discoverKeywords: [KEYWORDS["parallel universe"], KEYWORDS["multiverse"]], tmdbGenres: [878, 9648], tvGenres: [10765, 9648], anilistGenres: ["Sci-Fi", "Mystery"], anilistTags: ["Time Manipulation"], aliases: ["time loop", "time-loop", "time travel", "time machine", "time manipulation", "alternate timeline", "groundhog day"], weak: [] },
    "whodunit": { label: "Whodunit", adultOnly: true, tmdbKeywords: [KEYWORDS["whodunit"], KEYWORDS["murder mystery"], KEYWORDS["locked room"]], discoverKeywords: [KEYWORDS["detective"]], tmdbGenres: [9648, 80], tvGenres: [9648, 80], anilistGenres: ["Mystery"], anilistTags: ["Detective"], aliases: ["whodunit", "whodunnit", "locked room", "murder mystery", "cozy mystery", "sleuth"], weak: [["detective", "amateur detective", "private detective", "sleuth", "investigator"], ["murder", "murder investigation", "murder mystery", "mystery"]] },
    "heist": { label: "Heist", adultOnly: true, tmdbKeywords: [KEYWORDS["heist"], KEYWORDS["con artist"], KEYWORDS["caper"]], tmdbGenres: [80, 53, 28], tvGenres: [80, 10759], anilistGenres: ["Action"], anilistTags: ["Heist"], aliases: ["heist", "caper", "con artist", "bank heist"], weak: [["robbery", "bank robbery", "robber", "robbers"], ["thief", "thieves", "burglar", "burglary"], ["con man", "swindle", "swindler", "scam"], ["safecracker", "vault"]] },
    "folk-horror": { label: "Folk horror", adultOnly: true, tmdbKeywords: [KEYWORDS["folk horror"]], discoverKeywords: [KEYWORDS["supernatural horror"]], tmdbGenres: [27, 9648], tvGenres: [9648, 10765], anilistGenres: ["Horror", "Supernatural"], anilistTags: [], aliases: ["folk horror", "folk-horror", "rural horror"], weak: [["horror", "supernatural horror"], ["pagan", "paganism", "folklore", "folk tale"]] },
    "supernatural": { label: "Supernatural", adultOnly: true, tmdbKeywords: [KEYWORDS["supernatural"], KEYWORDS["ghost"], KEYWORDS["haunted house"], KEYWORDS["occult"]], tmdbGenres: [27, 14, 9648], tvGenres: [10765, 9648], anilistGenres: ["Supernatural"], anilistTags: ["Ghost", "Demons"], anilistDefiningGenres: ["Supernatural"], aliases: ["supernatural", "ghost", "ghosts", "occult", "haunting", "paranormal", "vampire", "demons"], weak: [] },
    "dark-comedy": { label: "Dark comedy", adultOnly: true, tmdbKeywords: [KEYWORDS["dark comedy"], KEYWORDS["black comedy"]], tmdbGenres: [35, 80, 18], tvGenres: [35, 80, 18], anilistGenres: ["Comedy"], anilistTags: [], aliases: ["dark comedy", "black comedy", "gallows humor"], weak: [["satire", "satirical"], ["absurdist", "absurdism", "absurd humor"], ["deadpan"], ["morbid", "macabre"]] },
    "slow-burn": { label: "Slow burn", adultOnly: false, tmdbKeywords: [KEYWORDS["slow burn"]], discoverKeywords: [KEYWORDS["atmospheric"]], tmdbGenres: [18, 9648], tvGenres: [18, 9648], anilistGenres: ["Drama"], anilistTags: [], aliases: ["slow burn", "slow-burn", "meditative"], weak: [["atmospheric"], ["character study"], ["melancholy", "melancholic", "contemplative"], ["minimalism", "minimalist"], ["existentialism", "existential"]] },
    "true-crime": { label: "True crime", adultOnly: true, tmdbKeywords: [KEYWORDS["true crime"], KEYWORDS["cold case"]], discoverKeywords: [KEYWORDS["criminal investigation"]], tmdbGenres: [99, 80], tvGenres: [99, 80], anilistGenres: [], anilistTags: [], aliases: ["true crime", "true-crime", "cold case"], weak: [["documentary", "docuseries", "crime documentary", "based on true story", "true story"], ["criminal investigation", "murder investigation", "serial killer", "cold case"]] },
    "procedural": { label: "Procedural", adultOnly: true, tmdbKeywords: [KEYWORDS["police procedural"]], discoverKeywords: [KEYWORDS["criminal investigation"], KEYWORDS["detective"]], tmdbGenres: [80, 9648, 18], tvGenres: [80, 9648, 18], anilistGenres: ["Mystery"], anilistTags: [], aliases: ["procedural", "police procedural", "crime procedural", "detective drama", "forensics", "case of the week"], weak: [["detective", "police detective", "homicide detective", "fbi agent"], ["criminal investigation", "murder investigation", "forensic", "crime scene"]] },
    "miniseries": { label: "Miniseries", adultOnly: false, tmdbKeywords: [KEYWORDS["miniseries"], KEYWORDS["anthology"]], tmdbGenres: [18, 9648], tvGenres: [18, 9648], anilistGenres: [], anilistTags: [], aliases: ["miniseries", "mini-series", "limited series", "anthology", "anthology series"], weak: [] },
    "courtroom": { label: "Courtroom", adultOnly: true, tmdbKeywords: [KEYWORDS["courtroom"], KEYWORDS["courtroom drama"], KEYWORDS["legal drama"]], discoverKeywords: [KEYWORDS["lawyer"]], tmdbGenres: [18, 80], tvGenres: [18, 80], anilistGenres: [], anilistTags: [], aliases: ["courtroom", "legal drama", "legal thriller", "courtroom drama"], weak: [["lawyer", "attorney", "law firm", "prosecutor"], ["trial", "jury", "court case"], ["judge"]] },
    "medical": { label: "Medical", adultOnly: false, tmdbKeywords: [KEYWORDS["medical drama"]], discoverKeywords: [KEYWORDS["hospital"]], tmdbGenres: [18], tvGenres: [18], anilistGenres: ["Drama"], anilistTags: ["Medicine"], aliases: ["medical drama", "hospital drama"], weak: [] },
    "espionage": { label: "Espionage", adultOnly: true, tmdbKeywords: [KEYWORDS["spy"], KEYWORDS["espionage"]], discoverKeywords: [KEYWORDS["undercover"]], tmdbGenres: [53, 28], tvGenres: [10759, 10768, 9648], anilistGenres: ["Action", "Thriller"], anilistTags: ["Espionage"], aliases: ["espionage", "spy", "covert ops", "secret agent", "intelligence agency", "double agent"], weak: [["undercover", "undercover agent"], ["secret mission", "covert operation"], ["cold war"], ["assassin", "assassination"]] },
    "survival": { label: "Survival", adultOnly: false, tmdbKeywords: [KEYWORDS["survival"]], discoverKeywords: [KEYWORDS["wilderness"]], tmdbGenres: [12, 18], tvGenres: [10759, 18], anilistGenres: ["Adventure"], anilistTags: ["Survival"], aliases: ["survival", "castaway", "stranded"], weak: [["wilderness"], ["disaster", "natural disaster"], ["deserted island", "desert island"], ["plane crash", "shipwreck"]] },
    "post-apocalyptic": { label: "Post-apocalyptic", adultOnly: false, tmdbKeywords: [KEYWORDS["post-apocalyptic future"]], discoverKeywords: [KEYWORDS["dystopia"]], tmdbGenres: [878, 12, 18], tvGenres: [10765, 10759, 18], anilistGenres: ["Sci-Fi"], anilistTags: ["Post-Apocalyptic"], aliases: ["post-apocalyptic", "post apocalypse", "apocalyptic", "wasteland"], weak: [["dystopia", "dystopian"], ["end of the world", "apocalypse"], ["survival"], ["nuclear war", "zombie apocalypse"]] },
    "space-opera": { label: "Space opera", adultOnly: false, tmdbKeywords: [KEYWORDS["space opera"]], discoverKeywords: [KEYWORDS["space"]], tmdbGenres: [878, 12], tvGenres: [10765, 10759], anilistGenres: ["Sci-Fi", "Adventure"], anilistTags: ["Space Opera"], aliases: ["space opera", "space western", "galactic empire"], weak: [["space", "outer space", "space travel", "spaceship", "starship", "spacecraft", "space battle"], ["galaxy", "galactic"], ["empire", "rebellion", "space war", "fleet"]] },
    "martial-arts": { label: "Martial arts", adultOnly: false, tmdbKeywords: [KEYWORDS["martial arts"], KEYWORDS["kung fu"], KEYWORDS["samurai"], KEYWORDS["wuxia"]], tmdbGenres: [28, 12], tvGenres: [10759, 16], anilistGenres: ["Action"], anilistTags: ["Martial Arts"], aliases: ["martial arts", "kung fu", "samurai", "wuxia", "hand-to-hand"], weak: [["ninja"], ["tournament", "fighting tournament"], ["karate", "judo", "taekwondo", "kickboxing"]] },
    "sports": { label: "Sports", adultOnly: false, tmdbKeywords: [KEYWORDS["sports"]], discoverKeywords: [KEYWORDS["underdog"]], tmdbGenres: [18, 35], tvGenres: [18, 35, 16], anilistGenres: ["Sports"], anilistTags: [], anilistDefiningGenres: ["Sports"], aliases: ["sports", "boxing", "basketball", "soccer", "athletics", "sports team"], weak: [["underdog"], ["competition", "championship", "tournament"], ["coach", "team"]] },
    "coming-of-age": { label: "Coming of age", adultOnly: false, tmdbKeywords: [KEYWORDS["coming of age"]], discoverKeywords: [KEYWORDS["high school"]], tmdbGenres: [18, 35, 10751], tvGenres: [18, 35, 10751], anilistGenres: ["Drama", "Slice of Life"], anilistTags: ["Coming of Age"], aliases: ["coming of age", "coming-of-age", "growing up", "rite of passage"], weak: [["teenager", "teen", "teenage", "adolescence", "youth"], ["high school", "school", "first love", "first kiss", "summer vacation", "summer camp", "growing up"]] },
    "road-trip": { label: "Road trip", adultOnly: false, tmdbKeywords: [KEYWORDS["road trip"], KEYWORDS["road movie"]], discoverKeywords: [KEYWORDS["buddy comedy"]], tmdbGenres: [12, 35, 18], tvGenres: [10759, 35], anilistGenres: ["Adventure"], anilistTags: [], aliases: ["road trip", "road-trip", "road movie", "cross country"], weak: [["journey", "road", "on the road"], ["car", "van", "motorcycle", "highway"]] },
    "period-piece": { label: "Period piece", adultOnly: false, tmdbKeywords: [KEYWORDS["period drama"], KEYWORDS["historical"], KEYWORDS["historical drama"], KEYWORDS["costume drama"]], tmdbGenres: [36, 18], tvGenres: [18, 10768], anilistGenres: ["Drama"], anilistTags: ["Historical"], aliases: ["period piece", "period drama", "historical", "costume drama"], weak: [["ancient rome", "ancient greece", "ancient egypt", "medieval"], ["19th century", "18th century", "17th century", "victorian era"], ["history"]] },
    "monster": { label: "Creature feature", adultOnly: false, tmdbKeywords: [KEYWORDS["monster"], KEYWORDS["kaiju"], KEYWORDS["giant monster"]], tmdbGenres: [878, 12, 14], tvGenres: [10765, 10759], anilistGenres: ["Action", "Sci-Fi"], anilistTags: ["Kaiju"], aliases: ["kaiju", "creature feature", "giant monster", "monster movie"], weak: [["monster", "monsters", "creature", "creatures"], ["alien", "aliens"], ["giant animal", "dinosaur", "dinosaurs"]] },
    "found-family": { label: "Found family", adultOnly: false, tmdbKeywords: [KEYWORDS["found family"]], discoverKeywords: [KEYWORDS["friendship"]], tmdbGenres: [12, 35, 10751, 18], tvGenres: [10759, 35, 10751, 18], anilistGenres: ["Adventure", "Slice of Life"], anilistTags: ["Found Family"], aliases: ["found family", "chosen family", "unlikely friends", "misfit crew"], weak: [["friendship", "friends"], ["misfits", "misfit", "outcast", "outcasts"], ["ragtag", "crew"]] },
    "psychological": { label: "Psychological", adultOnly: true, tmdbKeywords: [KEYWORDS["psychological"], KEYWORDS["psychological thriller"], KEYWORDS["unreliable narrator"], KEYWORDS["mind-bending"]], tmdbGenres: [53, 9648, 18], tvGenres: [9648, 18], anilistGenres: ["Psychological"], anilistTags: [], anilistDefiningGenres: ["Psychological"], aliases: ["psychological", "mind-bending", "psychological thriller", "unreliable narrator", "mind game", "mind games"], weak: [["paranoia", "psychosis", "mental illness", "delusion"], ["manipulation", "gaslighting"], ["obsession"], ["trauma"]] },
    "satire": { label: "Satire", adultOnly: false, tmdbKeywords: [KEYWORDS["satire"], KEYWORDS["social satire"], KEYWORDS["parody"]], tmdbGenres: [35, 18], tvGenres: [35, 18], anilistGenres: ["Comedy"], anilistTags: ["Satire", "Parody"], aliases: ["satire", "political satire", "social satire"], weak: [["satirical"], ["social commentary"], ["parody", "spoof"], ["politics", "political"], ["class differences", "class struggle", "social class", "anti-capitalist", "capitalism"]] },
    "biopic": { label: "Biopic", adultOnly: false, tmdbKeywords: [KEYWORDS["biography"], KEYWORDS["biopic"]], discoverKeywords: [KEYWORDS["based on true story"]], tmdbGenres: [18, 36, 99], tvGenres: [18, 99], anilistGenres: [], anilistTags: ["Biographical"], aliases: ["biopic", "biography", "biographical"], weak: [["based on true story", "based on a true story", "true story"], ["historical figure", "real person"], ["musician", "singer", "athlete", "politician"]] },
    "nature": { label: "Nature", adultOnly: false, tmdbKeywords: [KEYWORDS["wildlife"]], discoverKeywords: [KEYWORDS["nature"]], tmdbGenres: [99, 10751], tvGenres: [99, 10751], anilistGenres: [], anilistTags: [], aliases: ["wildlife", "nature documentary", "planet earth"], weak: [["nature"], ["animals", "animal"], ["ocean", "sea life", "marine life"], ["outdoors", "outdoor activities"]] },
    "musical": { label: "Musical", adultOnly: false, tmdbKeywords: [KEYWORDS["musical"]], tmdbGenres: [10402, 35, 18], tvGenres: [35, 18], anilistGenres: ["Music"], anilistTags: [], aliases: ["musical", "musical comedy", "musical drama", "jukebox musical", "rock opera"], weak: [["singing", "song and dance"], ["dance", "dancing"], ["broadway", "stage musical"]] },
    "revenge": { label: "Revenge", adultOnly: true, tmdbKeywords: [KEYWORDS["revenge"], KEYWORDS["vigilante"]], tmdbGenres: [53, 28, 80], tvGenres: [10759, 80, 18], anilistGenres: ["Action", "Drama"], anilistTags: ["Revenge"], aliases: ["revenge", "vengeance", "payback", "vigilante"], weak: [] },
  },

  subgenreByKey(key) {
    const k = String(key || "").toLowerCase().trim();
    return Object.prototype.hasOwnProperty.call(veraGenres.SUBGENRES, k) ? veraGenres.SUBGENRES[k] : null;
  },

  // Whole-word test (vera/proofs/SubgenreMatchSpec.lean `aliasHit`): a tag hits a term when they are equal, or
  // when the term has 5+ characters, the tag doesn't start with "based on " (those name the source: "based on play
  // or musical") and the term appears in it as whole words ("legal thriller" hits "legal thriller", "illegal drugs"
  // hits nothing). Boundary characters are read as whole code points.
  termHit(tg, al) {
    if (tg === al) return true;
    if (al.length < 5 || tg.startsWith("based on ")) return false;
    const word = /[\p{L}\p{N}]/u;
    const charBefore = (s, i) => (i >= 2 && /[\uDC00-\uDFFF]/.test(s[i - 1]) && /[\uD800-\uDBFF]/.test(s[i - 2]) ? s.slice(i - 2, i) : s[i - 1]);
    for (let i = tg.indexOf(al); i >= 0; i = tg.indexOf(al, i + 1)) {
      const end = i + al.length;
      if ((i === 0 || !word.test(charBefore(tg, i))) && (end === tg.length || !word.test(String.fromCodePoint(tg.codePointAt(end))))) return true;
    }
    return false;
  },

  // Subgenres the tag strings alone show (SubgenreMatchSpec.lean `subMatches`, strong terms and weak concepts):
  // one tag naming the key, the label or an alias is enough; otherwise two different weak concepts must be hit
  // by two different tags (`weakPair`). Several words of one concept, one word repeated, or one tag that names
  // two concepts ("space war": "space" and "space war") count once.
  matchSubgenres(tagStrings, kwIds = [], kwNames = null) {
    const lowTags = [...new Set((Array.isArray(tagStrings) ? tagStrings : []).map((t) => String(t || "").toLowerCase().trim()).filter(Boolean))];
    const ids = new Set((Array.isArray(kwIds) ? kwIds : []).map(Number).filter((n) => n > 0));
    if (!lowTags.length && !ids.size) return [];
    return Object.keys(veraGenres.SUBGENRES).filter((key) => veraGenres.matchKeyed(key, lowTags, ids, kwNames));
  },

  // One subgenre from distinct lowercase tags and the title's TMDB keyword IDs (a Set). One of the spec's
  // `tmdbKeywords` IDs is a strong hit. The names of its retrieval-only `discoverKeywords` on the title are weak
  // evidence only (SubgenreMatchSpec.lean `weakTags`): TMDB's loose "nature" keyword names Nature's key but must
  // not tag a title by itself. `kwNames` (optional Map id -> TMDB name) adds names the verified table lacks.
  matchKeyed(key, lowTags, ids, kwNames = null) {
    const spec = veraGenres.SUBGENRES[key];
    if (!spec) return false;
    const strongIds = new Set((spec.tmdbKeywords || []).map(Number));
    if ([...strongIds].some((id) => ids.has(id))) return true;
    const weakKeys = new Set();
    for (const raw of spec.discoverKeywords || []) {
      const id = Number(raw);
      if (!ids.has(id) || strongIds.has(id)) continue;
      for (const name of veraGenres.keywordNames(id)) weakKeys.add(veraGenres.tagKey(name));
      if (kwNames && kwNames.get(id)) weakKeys.add(veraGenres.tagKey(kwNames.get(id)));
    }
    const strongTags = weakKeys.size ? lowTags.filter((t) => !weakKeys.has(veraGenres.tagKey(t))) : lowTags;
    return veraGenres.matchSpec(key, strongTags, lowTags);
  },

  // Names the verified keyword table gives a TMDB keyword ID.
  keywordNames(id) {
    if (!veraGenres._kwNames) {
      const m = new Map();
      for (const [name, kid] of Object.entries(KEYWORDS)) {
        const n = Number(kid);
        if (!m.has(n)) m.set(n, []);
        m.get(n).push(name);
      }
      veraGenres._kwNames = m;
    }
    return veraGenres._kwNames.get(Number(id)) || [];
  },
  _kwNames: null,

  // A tag's identity for comparing evidence (SubgenreMatchSpec.lean `tagKey`): its word characters only, so
  // "song and dance!" and "song and dance", or "neo-noir" and "neo noir", are one tag.
  tagKey(t) {
    let out = "";
    for (const ch of String(t || "").toLowerCase()) if (/[\p{L}\p{N}]/u.test(ch)) out += ch;
    return out;
  },

  // One subgenre from distinct lowercase tags. A tag equal to the key or label (by `tagKey`) or hitting an alias
  // (`termHit`, whole words) is strong; the key and label never match inside a longer tag ("human nature" is
  // not Nature). `strongTags` may leave out tags that are only weak evidence for it (`matchKeyed`).
  matchSpec(key, strongTags, allTags) {
    const spec = veraGenres.SUBGENRES[key];
    if (!spec) return false;
    const exact = new Set([veraGenres.tagKey(key), veraGenres.tagKey(spec.label)]);
    const hits = (al) => strongTags.some((tg) => veraGenres.termHit(tg, al));
    return strongTags.some((tg) => exact.has(veraGenres.tagKey(tg))) || (spec.aliases || []).some(hits)
      || veraGenres.weakPair(allTags, spec.weak || []);
  },

  // Two concepts i != j and two different tags (by `tagKey`) with one hitting concept i and the other concept j.
  weakPair(tags, concepts) {
    const by = concepts.map((c) => tags.filter((tg) => c.some((al) => veraGenres.termHit(tg, al))).map((tg) => veraGenres.tagKey(tg)));
    for (let i = 0; i < by.length; i++) {
      for (let j = i + 1; j < by.length; j++) {
        if (by[i].some((a) => by[j].some((b) => a !== b))) return true;
      }
    }
    return false;
  },

  genreKey(name) {
    return veraGenres.GENRE_KEYS[String(name || "").toLowerCase().trim()] || null;
  },
};
