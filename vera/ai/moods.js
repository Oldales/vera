// Vera: Mood AI (v2): reranks a Mood's titles for the viewer (24 h cache, with subgenres, anchor seeds,
// and avoid rubric), and builds rich custom Moods from natural prompts + UI fine-tune overrides
// (Decisions, chat, or offline NLP extractor + live TMDB keyword & seed resolution), strictly kids-safe
// and backward-compatible with v1 clients. OpenRouter only through deps.client (vera/ai/openrouter.js).
import { aiStem, aiCalibrateDecisions, aiAnchoredCalibrate, aiFormatTasteLines } from "./scoring.js";

import { VERIFIED_TMDB_KEYWORDS } from "../reco/tmdb-keywords.js";

export function createMoodAi(deps = {}) {
  const client = deps.client;
  if (!client) throw new Error("createMoodAi: deps.client (vera/ai/openrouter.js) is required");

  const KEYWORDS = VERIFIED_TMDB_KEYWORDS;
  const knownKeywordIds = new Set(Object.values(KEYWORDS));
  const minMoodKeep = (count) => count >= 20 ? 12 : Math.min(count, Math.max(1, Math.ceil(count / 2)));
  const moodFirst = "MOOD FIT COMES FIRST. Score 0 if a title does not match the mood’s vibe, tone or criteria, even if it matches the viewer’s watch history. Only use viewer taste to rank among titles that genuinely fit the mood.";

  const KIDS_FILM_BAN = new Set([27, 53, 80, 10752, 10749]);
  const KIDS_TV_BAN = new Set([10768, 80]);
  const TV_MAP = { 28: 10759, 12: 10759, 878: 10765, 14: 10765, 10752: 10768, 16: 16, 35: 35, 80: 80, 99: 99, 18: 18, 10751: 10751, 9648: 9648, 37: 37 };
  const ALLOWED_LANGS = new Set(["en", "ko", "ja", "zh", "cn", "fr", "es", "it", "de", "hi", "sv", "da", "no", "pl", "pt", "tr", "th", "ru", "ar"]);
  const AL_KIDS_BLOCK_G = new Set(["ecchi", "hentai", "horror", "thriller", "psychological", "erotica"]);
  const AL_KIDS_BLOCK_T = new Set(["gore", "nudity", "suicide", "drugs", "torture", "erotica", "sexual content"]);
  const ADULT_SUBGENRES = new Set(["noir", "whodunit", "heist", "folk-horror", "supernatural", "dark-comedy", "true-crime", "procedural", "courtroom", "espionage", "psychological", "revenge"]);

  const SUBGENRE_HINTS = [
    ["noir", /\b(neo.?noir|film.?noir|noir|hardboiled|detective)\b/],
    ["cozy", /\b(cozy|comfort\w*|warm|wholesome|heartwarming|gentle|bedtime)\b/],
    ["slice-of-life", /\b(slice.?of.?life|everyday\s+life|quiet\s+drama)\b/],
    ["isekai", /\b(isekai|another\s+world|portal\s+fantasy)\b/],
    ["iyashikei", /\b(iyashikei|healing\s+anime|cozy\s+anime|chill\s+anime)\b/],
    ["mecha", /\b(mecha|giant\s+robots?|real\s+robot)\b/],
    ["cyberpunk", /\b(cyberpunk|neon\s+sci.?fi|hackers?|androids?)\b/],
    ["time-loop", /\b(time.?loop|time.?travel|multiverse|parallel\s+universe)\b/],
    ["whodunit", /\b(whodunit|locked.?room|murder\s+mystery|sleuth)\b/],
    ["heist", /\b(heists?|capers?|con.?artist|robbery)\b/],
    ["folk-horror", /\b(folk\s+horror|cult|pagan|folklore\s+horror)\b/],
    ["supernatural", /\b(supernatural|ghosts?|haunt\w*|occult|paranormal|vampires?|demons?)\b/],
    ["dark-comedy", /\b(dark\s+comedy|black\s+comedy|gallows\s+humor)\b/],
    ["slow-burn", /\b(slow.?burn|meditative|atmospheric|character\s+study)\b/],
    ["true-crime", /\b(true.?crime|cold\s+case|criminal\s+investigation)\b/],
    ["procedural", /\b(procedural|forensics|police\s+drama)\b/],
    ["miniseries", /\b(miniseries|mini.?series|limited\s+series|anthology)\b/],
    ["courtroom", /\b(courtroom|legal\s+drama|lawyers?|trial)\b/],
    ["medical", /\b(medical|hospital|doctors?)\b/],
    ["espionage", /\b(espionage|spies|spy|covert\s+ops|secret\s+agent)\b/],
    ["survival", /\b(survival|wilderness|castaway|stranded|disaster)\b/],
    ["post-apocalyptic", /\b(post.?apocalyp\w*|apocalyp\w*|wasteland|dystopi\w*)\b/],
    ["space-opera", /\b(space\s+opera|space\s+exploration|cosmic|interstellar|alien\s+worlds?)\b/],
    ["martial-arts", /\b(martial\s+arts?|kung\s+fu|samurai|wuxia)\b/],
    ["sports", /\b(sports?|underdog|boxing|racing|basketball|soccer)\b/],
    ["coming-of-age", /\b(coming.?of.?age|high\s+school|growing\s+up|teen\s+drama)\b/],
    ["road-trip", /\b(road.?trip|buddy\s+adventure|wanderlust)\b/],
    ["period-piece", /\b(period\s+piece|period\s+drama|costume\s+drama|royal\s+court|ancient\s+world)\b/],
    ["monster", /\b(kaiju|creature\s+feature|giant\s+monsters?)\b/],
    ["found-family", /\b(found\s+family|misfit\s+crew|unlikely\s+friends)\b/],
    ["psychological", /\b(psychological|mind.?bend\w*|mind\s+game|unreliable\s+narrator)\b/],
    ["satire", /\b(satir\w*|parody|social\s+commentary)\b/],
    ["biopic", /\b(biopic|biograph\w*|based\s+on\s+a\s+true\s+story|true\s+story)\b/],
    ["nature", /\b(nature|wildlife|ocean|planet\s+earth|outdoors)\b/],
    ["musical", /\b(musicals?|concert|jazz|band)\b/],
    ["revenge", /\b(revenge|vengeance|payback|vigilante)\b/],
  ];

  const NEGATION_GENRE_MAP = [
    [/\b(horror|scary|creepy|spooky|slasher|gore|gory)\b/i, [27]],
    [/\b(romance|romantic|rom.?com|love\s+story)\b/i, [10749]],
    [/\b(comedy|funny|slapstick|silly|goofy)\b/i, [35]],
    [/\b(action|explosions?|violent|violence)\b/i, [28]],
    [/\b(thriller|stressful|tense)\b/i, [53]],
    [/\b(war|military)\b/i, [10752]],
    [/\b(crime|gangster)\b/i, [80]],
    [/\b(animation|animated|cartoon|anime)\b/i, [16]],
    [/\b(documentary|documentaries)\b/i, [99]],
    [/\b(sci.?fi|science\s+fiction)\b/i, [878]],
    [/\b(fantasy|magic)\b/i, [14]],
    [/\b(musical|musicals)\b/i, [10402]],
    [/\b(western|westerns)\b/i, [37]],
    [/\b(sad|depressing|tragic|heavy\s+drama|tearjerker)\b/i, [18]],
  ];

  const STUDIO_MAP = [
    [/\ba24\b/i, { company: 41077 }],
    [/\b(ghibli|studio\s+ghibli)\b/i, { company: 10342 }],
    [/\bpixar\b/i, { company: 3 }],
    [/\bblumhouse\b/i, { company: 3172 }],
    [/\bdreamworks\b/i, { company: 521 }],
    [/\bdisney\b/i, { company: 2 }],
    [/\bhbo\b/i, { network: 49 }],
    [/\bapple\s*tv\+?\b/i, { network: 2552 }],
    [/\bnetflix\b/i, { network: 213 }],
    [/\bbbc\b/i, { network: 4 }],
    [/\bamc\b/i, { network: 174 }],
  ];

  return {
    MOOD_RANK_TTL: 24 * 3600e3,
    MOOD_RANK_MAX: 60,
    MOOD_AI_POOL: 40,

    // Domain Adapter 5 (Mood v2): Personalized Moods + Rich Custom Mood Builder
    MOOD_GENRES: [
      { id: 28, name: "Action", tv: true },
      { id: 12, name: "Adventure", tv: true },
      { id: 16, name: "Animation", tv: true },
      { id: 35, name: "Comedy", tv: true },
      { id: 80, name: "Crime", tv: true, adultOnly: true },
      { id: 99, name: "Documentary", tv: true },
      { id: 18, name: "Drama", tv: true },
      { id: 10751, name: "Family", tv: true },
      { id: 14, name: "Fantasy", tv: true },
      { id: 36, name: "History", tv: false },
      { id: 27, name: "Horror", tv: false, adultOnly: true },
      { id: 10402, name: "Music", tv: false },
      { id: 9648, name: "Mystery", tv: true },
      { id: 10749, name: "Romance", tv: false, adultOnly: true },
      { id: 878, name: "Science Fiction", tv: true },
      { id: 53, name: "Thriller", tv: false, adultOnly: true },
      { id: 10752, name: "War", tv: true, adultOnly: true },
      { id: 37, name: "Western", tv: true },
    ],
    MOOD_KEYWORDS: {
      noir: { ids: [KEYWORDS["neo-noir"], KEYWORDS["film noir"], KEYWORDS["noir"], KEYWORDS["detective"], KEYWORDS["private detective"]], desc: "Neo-noir, detective, moody night crime, rain-soaked mystery", adultOnly: true },
      revenge: { ids: [KEYWORDS["revenge"], KEYWORDS["vigilante"]], desc: "Revenge, vengeance, payback, vigilante justice", adultOnly: true },
      mindgame: { ids: [KEYWORDS["mind-bending"], KEYWORDS["plot twist"], KEYWORDS["psychological thriller"], KEYWORDS["time loop"], KEYWORDS["unreliable narrator"]], desc: "Mind-bending, psychological twists, unreliable narrators, time loops" },
      cozy: { ids: [KEYWORDS["cozy"], KEYWORDS["heartwarming"], KEYWORDS["wholesome"], KEYWORDS["friendship"]], desc: "Warm, cozy, comforting, coming of age, wholesome friendships" },
      heist: { ids: [KEYWORDS["heist"], KEYWORDS["con artist"], KEYWORDS["caper"]], desc: "Heist, con artist, clever caper, robbery", adultOnly: true },
      survival: { ids: [KEYWORDS["survival"], KEYWORDS["wilderness"], KEYWORDS["post-apocalyptic future"]], desc: "Survival, wilderness, post-apocalyptic, high-stakes escape" },
      space: { ids: [KEYWORDS["space"], KEYWORDS["space opera"]], desc: "Space exploration, cosmic sci-fi, space opera, alien worlds" },
      supernatural: { ids: [KEYWORDS["supernatural"], KEYWORDS["ghost"], KEYWORDS["haunted house"], KEYWORDS["occult"]], desc: "Supernatural, ghosts, occult, folklore, eerie hauntings", adultOnly: true },
      romance: { ids: [KEYWORDS["romantic comedy"], KEYWORDS["romance"], KEYWORDS["slow burn romance"], KEYWORDS["enemies to lovers"], KEYWORDS["falling in love"]], desc: "Slow-burn romance, heartbreak, intimate love story", adultOnly: true },
      underdog: { ids: [KEYWORDS["sports"], KEYWORDS["underdog"]], desc: "Sports, underdog triumph, inspiring competition" },
      cyberpunk: { ids: [KEYWORDS["cyberpunk"], KEYWORDS["dystopia"], KEYWORDS["robot"]], desc: "Cyberpunk, neon sci-fi, hacker, virtual reality, androids" },
      timeloop: { ids: [KEYWORDS["time loop"], KEYWORDS["time travel"], KEYWORDS["parallel universe"], KEYWORDS["multiverse"]], desc: "Time travel, time loop, parallel universe, multiverse" },
      whodunit: { ids: [KEYWORDS["whodunit"], KEYWORDS["murder mystery"], KEYWORDS["locked room"], KEYWORDS["detective"]], desc: "Whodunit, locked-room mystery, murder investigation, clever sleuth", adultOnly: true },
      espionage: { ids: [KEYWORDS["spy"], KEYWORDS["espionage"], KEYWORDS["undercover"]], desc: "Spy thriller, espionage, covert ops, intelligence agency", adultOnly: true },
      political: { ids: [KEYWORDS["politics"], KEYWORDS["political thriller"], KEYWORDS["conspiracy"]], desc: "Political intrigue, conspiracy, political thrillers, power struggles", adultOnly: true },
      martialarts: { ids: [KEYWORDS["martial arts"], KEYWORDS["kung fu"], KEYWORDS["samurai"], KEYWORDS["wuxia"]], desc: "Martial arts, samurai, kung fu, hand-to-hand combat choreography" },
      comingofage: { ids: [KEYWORDS["coming of age"], KEYWORDS["high school"]], desc: "Coming of age, youth, high school, self-discovery, growing up" },
      sliceoflife: { ids: [KEYWORDS["slice of life"], KEYWORDS["coming of age"]], desc: "Slice of life, everyday warmth, gentle human drama, quiet beauty" },
      roadtrip: { ids: [KEYWORDS["road trip"], KEYWORDS["road movie"], KEYWORDS["buddy comedy"]], desc: "Road trip, journey, wanderlust, buddy adventure" },
      folkhorror: { ids: [KEYWORDS["folk horror"], KEYWORDS["supernatural horror"]], desc: "Folk horror, atmospheric dread, cult, rural eerie mystery", adultOnly: true },
      monster: { ids: [KEYWORDS["monster"], KEYWORDS["kaiju"], KEYWORDS["giant monster"]], desc: "Creature feature, kaiju, giant monster, alien threat" },
      historical: { ids: [KEYWORDS["period drama"], KEYWORDS["historical"], KEYWORDS["historical drama"], KEYWORDS["costume drama"]], desc: "Period piece, historical epic, royal court, ancient world" },
    },
    MOOD_PALETTES: {
      amber: { light: "#e7bf67", ground: "#30291b" },
      sky: { light: "#8bc4dc", ground: "#1b2b33" },
      coral: { light: "#efa080", ground: "#35241e" },
      rose: { light: "#e2a5bf", ground: "#32232b" },
      sage: { light: "#c6d28d", ground: "#2b3020" },
      lavender: { light: "#bbb6cf", ground: "#292632" },
      teal: { light: "#9ad5ca", ground: "#192d2b" },
      indigo: { light: "#9eb3ef", ground: "#1d2438" },
    },
    MOOD_ICONS: [
      "feelgood", "mindbending", "adrenaline", "datenight", "cozy", "scary",
      "latenight", "quickwatch", "hiddengems", "emotional", "anime", "truestories",
      "action", "comedy", "drama", "horror", "scifi", "animation", "adventure",
      "crime", "documentary", "family", "fantasy", "history", "music", "mystery",
      "romance", "thriller", "war", "western",
    ],
    TV_COUSIN_GENRE: { 53: 9648, 10749: 18, 27: 9648, 36: 18, 10402: 35 },

    blendMood(candidates, scoredMap, { limit = 40, priors = null } = {}) {
      const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
      const rawEntries = [];
      let maxRaw = 0;
      for (const c of candidates) {
        const ans = scoredMap.get(c.key);
        if (!ans || !client.finiteNum(ans.score)) continue;
        const p0 = clamp(client.finiteNum(ans.p0) ? Number(ans.p0) : 0, 0, 1);
        const rawD = clamp(Number(ans.score) / 3 - 0.15 * p0, 0, 1);
        const conf = clamp(client.finiteNum(ans.conf) ? Number(ans.conf) : 0.75, 0.25, 1);
        if (rawD > maxRaw) maxRaw = rawD;
        rawEntries.push({ id: c.key, rawD, conf, wrongVibe: Number(ans.score) < 0.6 || p0 >= 0.70 });
      }
      if (!rawEntries.length) return { list: candidates.slice(0, limit), applied: false };
      const pctById = aiCalibrateDecisions(rawEntries);
      const rawById = new Map(rawEntries.map((e) => [e.id, e]));
      const pool = candidates.map((c, idx) => {
        const prior = priors?.get(c.key) ?? (1 - idx / Math.max(1, candidates.length));
        const entry = rawById.get(c.key);
        let base;
        if (entry) {
          const dCal = aiAnchoredCalibrate(entry.rawD, pctById.get(c.key) ?? entry.rawD, maxRaw);
          const aiWeight = 0.64 + 0.16 * entry.conf;
          base = aiWeight * dCal + (1 - aiWeight) * prior;
        } else {
          base = 0.10 + 0.14 * prior;
        }
        const gArr = (c.t && Array.isArray(c.t.genre_ids) ? c.t.genre_ids : (Array.isArray(c.genreIds) ? c.genreIds : []));
        return { c, base, entry, stem: aiStem((c.t && (c.t.title || c.t.name)) || c.name || ""), genres: new Set(gArr) };
      });
      const jaccard = (a, b) => {
        if (!a.size || !b.size) return 0;
        let hit = 0;
        for (const g of a) if (b.has(g)) hit++;
        return hit / (a.size + b.size - hit);
      };
      const remaining = pool.filter((r) => !r.entry?.wrongVibe);
      const backfill = pool.filter((r) => r.entry?.wrongVibe).slice(0, Math.max(0, minMoodKeep(candidates.length) - remaining.length));
      const picked = [], pickedMeta = [], stemCounts = new Map();
      while (remaining.length && picked.length < limit) {
        const recent = pickedMeta.slice(-3);
        const hasStrong = remaining.some((r) => r.entry && r.entry.rawD >= 0.666);
        let bestIdx = 0, bestScore = -Infinity;
        for (let i = 0; i < remaining.length; i++) {
          const r = remaining[i];
          if (hasStrong && !r.entry) continue;
          const pen = r.stem ? 0.25 * (stemCounts.get(r.stem) || 0) : 0;
          let maxJ = 0;
          for (const prev of recent) {
            const j = jaccard(r.genres, prev.genres);
            if (j > maxJ) maxJ = j;
          }
          const sc = r.base - pen - 0.06 * maxJ;
          if (sc > bestScore) { bestScore = sc; bestIdx = i; }
        }
        const chosen = remaining.splice(bestIdx, 1)[0];
        picked.push(chosen.c);
        pickedMeta.push(chosen);
        if (chosen.stem) stemCounts.set(chosen.stem, (stemCounts.get(chosen.stem) || 0) + 1);
      }
      return { list: [...picked, ...backfill.map((r) => r.c)].slice(0, limit), applied: true };
    },

    moodRankCacheKey(viewerId, stremioId, moodId, filterHash, kids = false) {
      const kTag = kids ? `:k${typeof kids === "number" ? kids : 1}` : "";
      return `${viewerId || "anon"}:${stremioId || ""}:${moodId || "mood"}:${filterHash || ""}:${client.cacheTag()}${kTag}`;
    },

    async rerankMood(moodInfo, candidates, taste, { viewerId = null, stremioId = null, filterHash = "", poolSize = this.MOOD_AI_POOL, cache = true, deadline = Date.now() + 6000, priority = true, valid = () => true, genreNames = {}, tagFor = null, formatTagHint = null, kids = false } = {}) {
      const rerankOn = typeof client.rerankEnabled === "function" ? client.rerankEnabled() : client.enabled();
      if (!rerankOn || !Array.isArray(candidates) || candidates.length <= 1) {
        return { list: Array.isArray(candidates) ? candidates : [], applied: false, aiFailed: false };
      }
      const effectivePool = Math.min(client.DECISION_BATCH_MAX, Math.max(1, Number(poolSize) || this.MOOD_AI_POOL));
      const head = candidates.slice(0, effectivePool);
      const tail = candidates.slice(effectivePool);
      const moodId = String((moodInfo && (moodInfo.id || moodInfo.name)) || "mood");
      const cacheKey = this.moodRankCacheKey(viewerId, stremioId, moodId, filterHash, kids);
      if (cache) {
        const store = client.readStore("vera.moodRank", 1);
        const cached = store.items[cacheKey];
        if (cached && Array.isArray(cached.considered) && Array.isArray(cached.order) && cached.order.length && Date.now() - Number(cached.at || 0) <= this.MOOD_RANK_TTL) {
          const byKey = new Map(head.map((c) => [c.key, c]));
          const out = [], used = new Set();
          for (const k of cached.order) {
            if (byKey.has(k) && !used.has(k)) { used.add(k); out.push(byKey.get(k)); }
          }
          if (out.length) {
            const considered = new Set(cached.considered);
            for (const c of head) if (!considered.has(c.key)) out.push(c);
            return { list: [...out, ...tail], applied: true, aiFailed: false, cached: true };
          }
        }
      }
      if (!valid() || deadline - Date.now() < 800) return { list: candidates, applied: false, aiFailed: true };
      const key = client.key();
      const model = client.model();
      const startedAt = Date.now();
      const clean = (s) => client.cleanText(s);
      const gNames = (gs) => (Array.isArray(gs) ? gs : []).map((g) => genreNames[g] || (typeof g === "string" ? g : "")).filter(Boolean).slice(0, 3).join("/");
      const isDec = await client.isDecisionModel(model);
      if (!valid() || deadline - Date.now() < 800) return { list: candidates, applied: false, aiFailed: true };

      const moodName = clean((moodInfo && moodInfo.name) || "Mood");
      const moodLine = clean((moodInfo && (moodInfo.line || moodInfo.prompt)) || "");
      const moodSubs = Array.isArray(moodInfo && moodInfo.subgenres) && moodInfo.subgenres.length
        ? moodInfo.subgenres.slice(0, 6).map((s) => clean(s)).filter(Boolean).join(", ")
        : "";
      const moodSeeds = Array.isArray(moodInfo && moodInfo.seeds) && moodInfo.seeds.length
        ? moodInfo.seeds.slice(0, 3).map((s) => clean(s && s.title)).filter(Boolean).join(", ")
        : "";
      const moodAvoid = clean((moodInfo && moodInfo.avoid) || "");
      const tasteLines = aiFormatTasteLines(taste, { compact: true });
      const writeOrder = (ordered) => {
        if (!cache || !valid() || this.moodRankCacheKey(viewerId, stremioId, moodId, filterHash, kids) !== cacheKey) return;
        const latest = client.readStore("vera.moodRank", 1);
        latest.items[cacheKey] = { at: Date.now(), order: ordered.map((c) => c.key), considered: head.map((c) => c.key) };
        client.writeStore("vera.moodRank", latest, this.MOOD_RANK_MAX, this.MOOD_RANK_TTL);
      };
      const tagHintFor = (c) => {
        if (!tagFor || !formatTagHint) return "";
        const t = c.t || c;
        const type = c.media === "tv" || c.type === "series" ? "series" : "movie";
        return t && t.id ? formatTagHint(tagFor(type, t.id)) : "";
      };

      if (isDec) {
        const stateLines = [
          `Score candidates for the "${moodName}" mood shelf for this viewer.`,
          ...(moodLine ? [`MOOD VIBE: ${moodLine}`] : []),
          ...(moodSubs ? [`THEMES / SUB-GENRES: ${moodSubs}`] : []),
          ...(moodSeeds ? [`ANCHOR TITLES (match this tone & vibe): ${moodSeeds}`] : []),
          ...(moodAvoid ? [`AVOID (score 0 if title strongly has these): ${moodAvoid}`] : []),
          ...(kids ? ["IMPORTANT: This is a KIDS profile — score mature, violent, scary, or adult-oriented titles as 0 and strongly prefer family/kid-appropriate titles."] : []),
          moodFirst,
          "RUBRIC (0 to 3):",
          "0 = Wrong vibe or bad fit: clashes with the mood or hits an AVOID item.",
          "1 = Loose match: shares a broad genre tag only, mediocre or generic.",
          "2 = Strong fit: nails the mood’s tone.",
          "3 = Bullseye: iconic, unforgettable match for this exact mood.",
          ...(tasteLines.length ? ["", ...tasteLines] : []),
        ];
        const state = stateLines.join("\n");
        const criteria = ["Wrong vibe", "Loose match", "Strong fit", "Bullseye"];
        const questions = {};
        head.forEach((c, idx) => {
          const t = c.t || c;
          const label = c.media === "tv" || c.type === "series" ? "Series" : "Movie";
          const yr = String(t.release_date || t.first_air_date || c.year || "").slice(0, 4);
          const rating = t.vote_average ? Number(t.vote_average).toFixed(1) : "";
          const th = tagHintFor(c);
          const line = [
            `${label}: ${clean(t.title || t.name || c.name)}${yr ? ` (${yr})` : ""}`,
            gNames(t.genre_ids || c.genres),
            t.original_language || c.lang || "",
            rating,
          ].filter(Boolean).join(" | ");
          const plot = t.overview ? ` — ${clean(t.overview).slice(0, 110)}` : "";
          questions["m_" + idx] = { type: "score", instructions: line + th + plot, criteria };
        });
        const res = await client.decide({ key, model, state, questions, deadline, priority });
        const ms = Date.now() - startedAt;
        if (!valid()) return { list: candidates, applied: false, aiFailed: false };
        if (!res.ok) {
          client.saveStatus({ model, mode: "decisions", ok: false, scored: 0, pool: head.length, ms, reason: res.reason }, "mood");
          return { list: candidates, applied: false, aiFailed: true };
        }
        const scoredMap = new Map();
        head.forEach((c, idx) => {
          const ans = res.answers["m_" + idx];
          if (!ans || ans.type !== "score" || !client.finiteNum(ans.score)) return;
          const p0 = ans.probabilities && client.finiteNum(ans.probabilities["0"]) ? Number(ans.probabilities["0"]) : 0;
          scoredMap.set(c.key, { score: Number(ans.score), p0, conf: ans.confidence });
        });
        const blended = this.blendMood(head, scoredMap, { limit: head.length });
        if (!blended.applied) {
          client.saveStatus({ model, mode: "decisions", ok: false, scored: 0, pool: head.length, ms, reason: "no valid scores" }, "mood");
          return { list: candidates, applied: false, aiFailed: true };
        }
        writeOrder(blended.list);
        client.saveStatus({ model, mode: "decisions", ok: true, scored: scoredMap.size, pool: head.length, ms }, "mood");
        return { list: [...blended.list, ...tail], applied: true, aiFailed: false };
      }

      // Chat-model fallback for Mood reranking
      const candLines = head.map((c, idx) => {
        const t = c.t || c;
        const yr = String(t.release_date || t.first_air_date || c.year || "").slice(0, 4);
        const rating = t.vote_average ? Number(t.vote_average).toFixed(1) : "";
        const th = tagHintFor(c);
        return `${idx}|${c.media === "tv" ? "series" : "movie"}|${clean(t.title || t.name || c.name)} (${yr})|${gNames(t.genre_ids || c.genres)}|${rating}|${t.original_language || ""}${th}|${clean(t.overview || "").slice(0, 100)}`;
      });
      const prompt = [
        `Rank the best titles for the "${moodName}" mood${moodLine ? ` (${moodLine})` : ""} tailored to this viewer.`,
        ...(moodSubs ? [`Themes/sub-genres: ${moodSubs}.`] : []),
        ...(moodSeeds ? [`Anchor titles to match: ${moodSeeds}.`] : []),
        ...(moodAvoid ? [`Avoid: ${moodAvoid}.`] : []),
        ...(kids ? ["IMPORTANT: This is a KIDS profile — exclude mature, violent, scary, or adult titles and pick only kid/family-appropriate titles."] : []),
        moodFirst,
        `Pick up to 30 integer candidate indices (0 to ${head.length - 1}) in best-first order. Avoid sequel clutter and hidden/abandoned vibes.`,
        'Return ONLY compact valid JSON {"picks":[...]}. No prose.',
        ...(tasteLines.length ? ["", ...tasteLines] : []),
        "",
        ...candLines,
      ].join("\n");
      const res = await client.chat({
        key,
        model,
        messages: [{ role: "user", content: prompt }],
        deadline,
        maxTokens: 320,
        temperature: 0.2,
        jsonObject: true,
        lane: /:free$/i.test(model) ? "decisionsFree" : "decisions",
        priority,
      });
      const ms = Date.now() - startedAt;
      if (!valid()) return { list: candidates, applied: false, aiFailed: false };
      const picks = res.ok && res.json && Array.isArray(res.json.picks) ? res.json.picks : null;
      if (!picks) {
        client.saveStatus({ model, mode: "chat", ok: false, scored: 0, pool: head.length, ms, reason: res.ok ? "invalid picks" : res.reason }, "mood");
        return { list: candidates, applied: false, aiFailed: true };
      }
      const validPicks = [], used = new Set(), scoredMap = new Map();
      for (const rawIdx of picks) {
        const idx = Number(rawIdx);
        if (!Number.isInteger(idx) || idx < 0 || idx >= head.length || used.has(idx)) continue;
        used.add(idx);
        validPicks.push(idx);
      }
      if (!validPicks.length) {
        client.saveStatus({ model, mode: "chat", ok: false, scored: 0, pool: head.length, ms, reason: "no valid picks" }, "mood");
        return { list: candidates, applied: false, aiFailed: true };
      }
      const pickedPool = validPicks.map((idx) => head[idx]);
      validPicks.forEach((idx, rank) => {
        const denom = Math.max(1, validPicks.length - 1);
        scoredMap.set(head[idx].key, { score: 3.0 - 1.65 * (rank / denom), p0: 0 });
      });
      const priors = new Map(head.map((c, idx) => [c.key, 1 - idx / head.length]));
      const blended = this.blendMood(pickedPool, scoredMap, { limit: pickedPool.length, priors });
      const backfill = head.filter((_, idx) => !used.has(idx)).slice(0, Math.max(0, minMoodKeep(head.length) - blended.list.length));
      const ordered = [...blended.list, ...backfill];
      writeOrder(ordered);
      client.saveStatus({ model, mode: "chat", ok: true, scored: validPicks.length, pool: head.length, ms }, "mood");
      return { list: [...ordered, ...tail], applied: true, aiFailed: false };
    },

    suggestMoodLabel(prompt, fallbackGenre = "Custom") {
      const stop = new Set(["a", "an", "the", "of", "in", "on", "for", "with", "to", "and", "or", "but", "not", "no", "without", "nothing", "avoid", "movies", "movie", "films", "film", "shows", "show", "series", "tv", "watch", "something", "like", "similar", "vibe", "vibes", "mood", "feel", "feeling", "that", "very", "really", "super", "good", "great"]);
      const words = String(prompt || "").replace(/[^\p{L}\p{N}\s'-]+/gu, " ").trim().split(/\s+/).filter(Boolean);
      const keep = words.filter((w) => !stop.has(w.toLowerCase()));
      const picked = (keep.length ? keep : words).slice(0, 2);
      if (!picked.length) return fallbackGenre;
      const out = picked.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
      return out.length <= 24 ? out : out.slice(0, 24).trim();
    },

    // Deterministic NLP pre-extractor (runs across Offline, Decisions, and Chat):
    // strips negation clauses FIRST so "funny, not scary" never activates Horror,
    // extracts "like <Title>" anchor queries, runtime, obscurity, studios/networks, sub-genres, and keyword terms.
    extractMoodHints(prompt) {
      const raw = String(prompt || "").trim();
      const excludeGenres = [];
      const avoidParts = [];
      let positiveText = raw;

      const negRe = /\b(?:but\s+)?(?:no|not|without|nothing|avoid|skip)\s+(?:(?:too|very|any)\s+)?((?:heavy\s+drama|love\s+story|science\s+fiction|[a-z][a-z'-]*)(?:\s+(?:or|and)\s+(?:heavy\s+drama|love\s+story|science\s+fiction|[a-z][a-z'-]*))*)/gi;
      positiveText = positiveText.replace(negRe, (_, clause) => {
        avoidParts.push(clause);
        for (const [re, gids] of NEGATION_GENRE_MAP) {
          if (re.test(clause)) excludeGenres.push(...gids);
        }
        return " ";
      });

      const seedQueries = [];
      const likeRe = /\b(?:like|similar\s+to|vibes?\s+of)\s+([A-Za-z0-9][A-Za-z0-9\s':&+-]{1,36}?)(?=[,;.]|\b(?:but|with|without|no|not|and\s+(?:no|not|less|more|shorter|darker|lighter))\b|$)/gi;
      positiveText = positiveText.replace(likeRe, (match, chunk, offset, text) => {
        if (/^like\b/i.test(match) && /\b(?:feel|feels|feeling|would|looks?)\s+$/i.test(text.slice(0, offset))) return match;
        const seeds = chunk.trim().split(/\s+(?:\+|and|or)\s+/i).map((part) => part.trim()).filter((part) =>
          part.length >= 2 && !/^(a|an|the|that|this|it|something)$/i.test(part));
        seedQueries.push(...seeds);
        return seeds.length ? " " : match;
      });

      const low = positiveText.toLowerCase();
      const hit = (re) => re.test(low);
      let length = "any";
      if (hit(/\b(short|quick|brief|under\s*90|under\s*100|<90|90\s*min|bite.?sized)\b/)) length = "short";
      else if (hit(/\b(long|epic|3\s*hour|over\s*2\.?5|sprawling)\b/)) length = "long";

      let obscurity = "any";
      if (hit(/\b(hidden\s+gems?|underrated|obscure|indie|under.?the.?radar|lesser.?known|cult)\b/)) obscurity = "gems";
      else if (hit(/\b(mainstream|blockbuster|box\s+office|crowd.?pleaser)\b/)) obscurity = "mainstream";

      const companies = [], networks = [];
      for (const [re, target] of STUDIO_MAP) {
        if (re.test(positiveText)) {
          if (target.company) companies.push(target.company);
          if (target.network) networks.push(target.network);
        }
      }

      const subgenres = [];
      for (const [key, re] of SUBGENRE_HINTS) {
        if (re.test(low)) subgenres.push(key);
      }

      // Extract 1-3 concrete noun/theme phrases for live TMDB /search/keyword resolution
      const stopKw = new Set(["a", "an", "the", "of", "in", "on", "for", "with", "to", "and", "or", "but", "not", "no", "movies", "movie", "films", "film", "shows", "show", "series", "tv", "watch", "something", "like", "similar", "vibe", "vibes", "mood", "feel", "feeling", "good", "great", "best", "top", "new", "recent", "old", "short", "quick", "long", "hidden", "gems", "indie", "rated", "very", "really",
        "dark", "warm", "high", "slow", "fast", "night", "life", "moody", "cozy", "smart", "clever", "funny", "scary", "tension", "action", "comedy", "drama", "horror", "thriller", "mystery", "crime", "romance", "family", "anime", "korean", "japanese", "french", "spanish", "british", "under", "minutes", "minute", "watching", "would", "feels", "looks", "nothing", "heartwarming", "wholesome", "comfort", "comforting", "gentle", "psychological", "adventure", "animation", "fantasy", "documentary", "english", "chinese", "german", "italian", "popular", "emotional", "romantic", "supernatural"]);
      const kwWords = low.replace(/[^a-z0-9\s-]/g, " ").split(/\s+/).filter((w) => w.length >= 4 && !stopKw.has(w) && !/^\d+s?$/.test(w));
      const keywordTerms = [...new Set(kwWords)].slice(0, 3);

      return {
        positiveText: positiveText.replace(/\s+/g, " ").trim(),
        excludeGenres: [...new Set(excludeGenres)],
        avoid: avoidParts.join(", ").slice(0, 80),
        seedQueries: [...new Set(seedQueries)].slice(0, 2),
        length,
        obscurity,
        companies: [...new Set(companies)].slice(0, 2),
        networks: [...new Set(networks)].slice(0, 2),
        subgenres: [...new Set(subgenres)].slice(0, 6),
        keywordTerms,
      };
    },

    // Strict normalizer matching MoodSpec.lean 1:1:
    // - Kids safety dominance (film + TV banned genres, adult sub-genres, AniList blocked genres/tags, safe seeds)
    // - Exclusion precedence (excludeGenres stripped from positive genres; excludeKeywords stripped from keywords)
    // - Non-empty v1 fallback (anyGenres always non-empty for older REV 117-169 clients)
    normalizeCustomMood(raw, prompt, { name = "", type = "all", kids = false, overrides = null } = {}) {
      const ov = overrides && typeof overrides === "object" ? overrides : {};
      const gMod = deps.genres || (typeof veraGenres !== "undefined" ? veraGenres : null);
      const effKids = !!(kids || (raw && raw.kidsSafe) || ov.kidsSafe);
      const cleanPrompt = client.cleanText(prompt).slice(0, 200);
      const allowedGenres = new Set(this.MOOD_GENRES.filter((g) => !effKids || !g.adultOnly).map((g) => g.id));
      const tvGenresAllowed = new Set([...this.MOOD_GENRES.filter((g) => g.tv && (!effKids || !g.adultOnly)).map((g) => TV_MAP[g.id] || g.id), 10759, 10762, 10764, 10765, 10766, 10767]);
      if (effKids) {
        for (const b of KIDS_TV_BAN) tvGenresAllowed.delete(b);
      } else {
        tvGenresAllowed.add(10768);
      }
      const cleanType = (ov.type || type) === "movie" || (ov.type || type) === "series" ? (ov.type || type) : "all";

      const rawGenres = ov.genres ?? raw?.genres;
      const rawExclG = Array.isArray(ov.excludeGenres) ? ov.excludeGenres : (Array.isArray(raw?.excludeGenres) ? raw.excludeGenres : []);
      const requestedExclusions = [...new Set([...rawExclG, ...Object.keys(rawGenres || {}).filter((id) => rawGenres[id] === -1)]
        .map(Number).filter((id) => Number.isInteger(id) && id > 0 && (!effKids || !KIDS_FILM_BAN.has(id))))].slice(0, effKids ? 3 : 8);
      const excludeGenres = [...(effKids ? KIDS_FILM_BAN : []), ...requestedExclusions];
      const exclFilmSet = new Set(excludeGenres);
      const exclTvSet = new Set([
        ...requestedExclusions.map((g) => (g >= 10759 && g <= 10768 ? g : TV_MAP[g])).filter(Boolean),
        ...(effKids ? KIDS_TV_BAN : []),
      ]);

      const rawExclKw = Array.isArray(ov.excludeKeywords) ? ov.excludeKeywords : (Array.isArray(raw && raw.excludeKeywords) ? raw.excludeKeywords : []);
      const excludeKeywords = [...new Set(rawExclKw.map(Number).filter((id) => Number.isInteger(id) && id > 0))].slice(0, 4);
      const exclKwSet = new Set(excludeKeywords);

      // Seeds (strictly validated; kids strips adult/banned-genre seeds)
      const rawSeeds = Array.isArray(ov.seeds) ? ov.seeds : (Array.isArray(raw && raw.seeds) ? raw.seeds : []);
      const seeds = [];
      const seenSeed = new Set();
      for (const s of rawSeeds) {
        if (!s || typeof s !== "object") continue;
        const sid = Number(s.id);
        const media = s.media === "tv" || s.type === "series" ? "tv" : s.media === "movie" || s.type === "movie" ? "movie" : null;
        if (!Number.isInteger(sid) || sid <= 0 || !media || s.adult === true || s.isAdult === true) continue;
        const gids = Array.isArray(s.genreIds) ? s.genreIds.map(Number).filter((n) => Number.isInteger(n) && n > 0) : (Array.isArray(s.genre_ids) ? s.genre_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : []);
        if (effKids) {
          if (!gids.length) continue;
          const ban = media === "tv" ? KIDS_TV_BAN : KIDS_FILM_BAN;
          if (gids.some((g) => ban.has(g))) continue;
        }
        const sk = `${media}:${sid}`;
        if (seenSeed.has(sk)) continue;
        seenSeed.add(sk);
        seeds.push({
          id: sid,
          media,
          title: client.cleanText(s.title || s.name || "").slice(0, 60) || `#${sid}`,
          ...(gids.length ? { genreIds: gids.slice(0, 5) } : {}),
          ...(s.year ? { year: String(s.year).slice(0, 4) } : {}),
        });
        if (seeds.length >= 3) break;
      }

      // Sub-genres (kids strips adult-only sub-genres)
      const rawSubs = Array.isArray(ov.subgenres) ? ov.subgenres : (Array.isArray(raw && raw.subgenres) ? raw.subgenres : []);
      const subgenres = [...new Set(rawSubs.map((s) => String(s || "").toLowerCase().trim()).filter((s) => (gMod ? Object.hasOwn(gMod.SUBGENRES || {}, s) : SUBGENRE_HINTS.some(([key]) => key === s)) && (!effKids || !ADULT_SUBGENRES.has(s))))].slice(0, 6);

      const validFilm = (id) => allowedGenres.has(id) && !exclFilmSet.has(id);
      const cleanFilm = (ids) => [...new Set(ids.map(Number).filter(validFilm))].slice(0, 4);
      const anchors = cleanFilm(Object.keys(rawGenres || {}).filter((id) => rawGenres[id] === 1)).slice(0, 2);
      const genres = Object.fromEntries(anchors.map((g) => [g, 1]));
      const rawAny = Array.isArray(ov.anyGenres) ? ov.anyGenres : (Array.isArray(raw?.anyGenres) ? raw.anyGenres : []);
      const anyGenres = [
        rawAny,
        anchors,
        subgenres.flatMap((key) => gMod?.SUBGENRES[key]?.tmdbGenres || []),
        seeds.filter((seed) => seed.media === "movie").flatMap((seed) => seed.genreIds || []),
        effKids ? [16, 10751, 12] : [18, 9648, 35],
        [...allowedGenres],
      ].map(cleanFilm).find((ids) => ids.length);

      const validTv = (id) => tvGenresAllowed.has(id) && !exclTvSet.has(id);
      const rawTvG = Array.isArray(ov.tvGenres) ? ov.tvGenres : (Array.isArray(raw?.tvGenres) ? raw.tvGenres : []);
      const tvGenres = [...new Set(rawTvG.map(Number).filter(validTv))].slice(0, 4);
      const hasMappedTv = [...anchors, ...anyGenres].some((g) => validTv(TV_MAP[g]));
      if (cleanType !== "movie" && !tvGenres.length && !hasMappedTv) {
        const cousin = this.TV_COUSIN_GENRE[anyGenres[0]] || (effKids ? 10751 : 18);
        if (validTv(cousin)) tvGenres.push(cousin);
      }

      // Keywords (curated + live TMDB /search/keyword IDs, stripped of excludeKeywords and adult-only keywords in kids mode)
      const adultOnlyKw = effKids
        ? new Set(Object.values(this.MOOD_KEYWORDS).filter((k) => k && k.adultOnly).flatMap((k) => k.ids || []))
        : null;
      const rawKw = Array.isArray(ov.keywords) ? ov.keywords : (Array.isArray(raw && raw.keywords) ? raw.keywords : []);
      const keywords = [...new Set(rawKw.map(Number).filter((id) => Number.isInteger(id) && id > 0 && !exclKwSet.has(id) && (!adultOnlyKw || !adultOnlyKw.has(id))))].slice(0, 6);
      const rawTvKw = Array.isArray(ov.tvKeywords) ? ov.tvKeywords : (Array.isArray(raw && raw.tvKeywords) ? raw.tvKeywords : []);
      const tvKeywords = [...new Set(rawTvKw.map(Number).filter((id) => Number.isInteger(id) && id > 0 && !exclKwSet.has(id) && (!adultOnlyKw || !adultOnlyKw.has(id))))].slice(0, 4);

      const rawLangSrc = Array.isArray(ov.languages) ? ov.languages : (Array.isArray(raw && raw.languages) ? raw.languages : []);
      const rawLangs = rawLangSrc.flatMap((l) => {
        const lc = String(l || "").toLowerCase();
        return lc === "zh" ? ["zh", "cn"] : [lc];
      });
      const languages = [...new Set(rawLangs.filter((l) => ALLOWED_LANGS.has(l)))].slice(0, 3);
      const rawDecSrc = Array.isArray(ov.decades) ? ov.decades : (Array.isArray(raw && raw.decades) ? raw.decades : []);
      const decades = [...new Set(rawDecSrc.map(Number).filter((d) => Number.isInteger(d) && d >= 1900 && d <= 2020 && d % 10 === 0))].sort((a, b) => a - b).slice(0, 4);

      const length = ["short", "medium", "long"].includes(ov.length || (raw && raw.length)) ? (ov.length || raw.length) : "any";
      const obscurity = ["gems", "mainstream"].includes(ov.obscurity || (raw && raw.obscurity)) ? (ov.obscurity || raw.obscurity) : "any";
      const rawRating = Number(ov.rating !== undefined ? ov.rating : (raw && raw.rating));
      const rating = rawRating >= 7.3 ? 7.5 : rawRating >= 6.8 ? 7.0 : rawRating >= 6.2 ? 6.5 : (obscurity === "gems" ? 7.0 : 0);

      const companies = [...new Set((Array.isArray(ov.companies) ? ov.companies : (Array.isArray(raw && raw.companies) ? raw.companies : [])).map(Number).filter((id) => Number.isInteger(id) && id > 0))].slice(0, 2);
      const networks = [...new Set((Array.isArray(ov.networks) ? ov.networks : (Array.isArray(raw && raw.networks) ? raw.networks : [])).map(Number).filter((id) => Number.isInteger(id) && id > 0))].slice(0, 2);
      const avoid = client.cleanText(ov.avoid !== undefined ? ov.avoid : (raw && raw.avoid) || "").slice(0, 80);

      // AniList hints (only kept if present; kids strips blocked genres/tags)
      let anilist = null;
      const rawAl = ov.anilist || (raw && raw.anilist);
      if (rawAl && typeof rawAl === "object") {
        const g = [...new Set((Array.isArray(rawAl.genres) ? rawAl.genres : []).map(String).filter((x) => x && (!effKids || !AL_KIDS_BLOCK_G.has(x.trim().toLowerCase()))))].slice(0, 4);
        const t = [...new Set((Array.isArray(rawAl.tags) ? rawAl.tags : []).map(String).filter((x) => x && (!effKids || !AL_KIDS_BLOCK_T.has(x.trim().toLowerCase()))))].slice(0, 4);
        const e = [...new Set((Array.isArray(rawAl.excludeTags) ? rawAl.excludeTags : []).map(String).filter(Boolean))].slice(0, 4);
        if (g.length || t.length) anilist = { genres: g, tags: t, ...(e.length ? { excludeTags: e } : {}) };
      }

      const safeIcons = effKids
        ? this.MOOD_ICONS.filter((i) => !["scary", "horror", "thriller", "crime", "war", "datenight", "romance", "latenight"].includes(i))
        : this.MOOD_ICONS;
      const wantIcon = ov.icon || (raw && raw.icon);
      const icon = safeIcons.includes(wantIcon) ? wantIcon : (effKids ? "family" : "mindbending");
      const wantPal = ov.palette || (raw && raw.palette);
      const palKey = wantPal && this.MOOD_PALETTES[wantPal] ? wantPal : "teal";
      const pal = this.MOOD_PALETTES[palKey];

      const explicitName = client.cleanText(ov.name || name).slice(0, 24);
      const aiName = client.cleanText(raw && raw.name).slice(0, 24);
      const label = explicitName || aiName || this.suggestMoodLabel(cleanPrompt);
      return {
        name: label,
        line: cleanPrompt || label,
        type: cleanType,
        anyGenres,
        ...(anchors.length ? { genres } : {}),
        ...(tvGenres.length ? { tvGenres } : {}),
        ...(excludeGenres.length ? { excludeGenres } : {}),
        keywords,
        ...(tvKeywords.length ? { tvKeywords } : {}),
        ...((ov.keepTvKeywords ?? raw?.keepTvKeywords) ? { keepTvKeywords: true } : {}),
        ...(excludeKeywords.length ? { excludeKeywords } : {}),
        ...(subgenres.length ? { subgenres } : {}),
        ...(anilist ? { anilist } : {}),
        ...(seeds.length ? { seeds } : {}),
        languages,
        decades,
        rating,
        ...(length !== "any" ? { length } : {}),
        ...(obscurity !== "any" ? { obscurity } : {}),
        ...(companies.length ? { companies } : {}),
        ...(networks.length ? { networks } : {}),
        ...(avoid ? { avoid } : {}),
        icon,
        light: pal.light,
        ground: pal.ground,
        palette: palKey,
        custom: true,
        kidsSafe: effKids,
      };
    },

    buildCustomMoodOffline(prompt, { name = "", type = "all", kids = false, overrides = null } = {}) {
      const hints = this.extractMoodHints(prompt);
      const s = hints.positiveText.toLowerCase();
      const anyGenres = [], keywords = [], languages = [], decades = [];
      let rating = 0, icon = "", palette = "";
      let anilist = null;
      const genres = {};
      const hit = (re) => re.test(s);
      if (hit(/\bthriller\b/)) anyGenres.push(53);
      if (hit(/\b(noir|detective|rainy|neon|cyberpunk|hardboiled|mystery|whodunit)\b/)) { anyGenres.push(9648, 80, 53); keywords.push(...[KEYWORDS["neo-noir"], KEYWORDS["film noir"], KEYWORDS["noir"], KEYWORDS["detective"]]); icon = icon || "mystery"; palette = palette || "indigo"; }
      if (hit(/\b(revenge|vengeance|payback|vigilante|gritty|brutal)\b/)) { anyGenres.push(53, 80, 18); keywords.push(...[KEYWORDS["revenge"], KEYWORDS["vigilante"]]); icon = icon || "thriller"; palette = palette || "coral"; }
      if (hit(/\b(cozy|comfort\w*|warm|wholesome|heartwarming|feel.?good|gentle|bedtime)\b/)) { anyGenres.push(35, 10751, 16); keywords.push(...[KEYWORDS["cozy"], KEYWORDS["heartwarming"], KEYWORDS["wholesome"], KEYWORDS["slice of life"]]); icon = icon || "cozy"; palette = palette || "sage"; }
      if (hit(/\b(sci.?fi|space|cosmic|aliens?|future|cyber|dystopi\w*|time.?travel|mind.?bend\w*)\b/)) { anyGenres.push(878, 9648); icon = icon || "scifi"; palette = palette || "sky"; }
      if (hit(/\b(space|cosmic|aliens?)\b/)) keywords.push(KEYWORDS.space, KEYWORDS["space opera"]);
      if (hit(/\bmind.?bend\w*\b/)) keywords.push(KEYWORDS["mind-bending"], KEYWORDS["plot twist"]);
      if (hit(/\btime.?travel\b/)) keywords.push(KEYWORDS["time travel"], KEYWORDS["parallel universe"]);
      if (hit(/\bapocalyp\w*\b/)) keywords.push(KEYWORDS["post-apocalyptic future"]);
      if (hit(/\b(heists?|capers?|con.?artist|robbery|ocean)\b/)) { anyGenres.push(80, 53, 28); keywords.push(...[KEYWORDS["heist"], KEYWORDS["con artist"], KEYWORDS["caper"]]); icon = icon || "crime"; palette = palette || "amber"; }
      if (hit(/\b(horror|scary|creepy|ghosts?|haunt\w*|occult|supernatural|slasher|spooky)\b/)) { anyGenres.push(27, 9648, 53); keywords.push(...[KEYWORDS["supernatural"]]); icon = icon || "scary"; palette = palette || "lavender"; }
      if (hit(/\b(romanc\w*|romantic|love|date|rom.?com|heartbreak|sweet)\b/)) { anyGenres.push(10749, 35, 18); keywords.push(...[KEYWORDS["romantic comedy"], KEYWORDS["romance"], KEYWORDS["slow burn romance"]]); icon = icon || "romance"; palette = palette || "rose"; }
      if (hit(/\b(action|adrenaline|explosive|fast.?paced|fight\w*|martial)\b/)) { anyGenres.push(28, 12, 53); icon = icon || "action"; palette = palette || "coral"; }
      if (hit(/\b(adventure\w*|quest\w*|treasure|epic|journey|explor\w*)\b/)) { anyGenres.push(12, 14, 28); icon = icon || "adventure"; palette = palette || "amber"; }
      if (hit(/\b(fantasy|magic\w*|wizards?|dragons?|myth\w*|fairy)\b/)) { anyGenres.push(14, 12, 16); icon = icon || "fantasy"; palette = palette || "lavender"; }
      if (hit(/\b(comedy|comedies|funny|laugh\w*|hilarious|sitcom|witty)\b/)) { anyGenres.push(35); icon = icon || "comedy"; palette = palette || "amber"; }
      if (hit(/\b(drama\w*|emotional|slow.?burn|prestige|character|tearjerker|melanchol\w*)\b/)) { anyGenres.push(18); icon = icon || "emotional"; palette = palette || "indigo"; }
      if (hit(/\b(anime|isekai|iyashikei|mecha|shonen|seinen|ghibli)\b/)) {
        genres[16] = 1;
        anyGenres.splice(0, anyGenres.length, 16);
        if (hit(/\badventure\w*\b/)) anyGenres.push(12);
        if (hit(/\bfantasy\b/)) anyGenres.push(14);
        languages.push("ja");
        icon = icon || "anime";
        palette = palette || "teal";
        const alG = [], alT = [];
        if (hit(/\b(slice.?of.?life|iyashikei|cozy)\b/)) { alG.push("Slice of Life"); if (hit(/\b(iyashikei|cozy|chill)\b/)) alT.push("Iyashikei"); }
        if (hit(/\bisekai\b/)) { alG.push("Fantasy"); alT.push("Isekai"); }
        if (hit(/\bmecha\b/)) alG.push("Mecha");
        if (hit(/\bcyberpunk\b/)) { alG.push("Sci-Fi"); alT.push("Cyberpunk"); }
        if (alG.length || alT.length) anilist = { genres: alG, tags: alT };
      } else if (hit(/\b(animated|animation|cartoons?|pixar)\b/)) {
        anyGenres.push(16, 12, 14);
        icon = icon || "animation";
        palette = palette || "teal";
      }
      if (hit(/\b(doc|documentar\w*|true.?crime|nature|real.?life|biopic)\b/)) { anyGenres.push(99, 36); icon = icon || "truestories"; palette = palette || "teal"; }
      if (hit(/\b(survival|apocalyp\w*|post.?apocalyp\w*|disaster|wilderness)\b/)) { anyGenres.push(53, 12, 18); keywords.push(...[KEYWORDS["survival"], KEYWORDS["wilderness"]]); icon = icon || "adrenaline"; palette = palette || "coral"; }
      if (hit(/\b(westerns?|cowboys?|frontier)\b/)) { anyGenres.push(37, 18); icon = icon || "western"; palette = palette || "amber"; }
      if (hit(/\b(war|military|battle|soldiers?)\b/)) { anyGenres.push(10752, 18, 36); icon = icon || "war"; palette = palette || "sage"; }
      if (hit(/\b(music|musicals?|band|concert|jazz)\b/)) { anyGenres.push(10402, 18, 35); icon = icon || "music"; palette = palette || "rose"; }
      if (hit(/\b(sports?|underdog|boxing|racing|inspir\w*)\b/)) { anyGenres.push(18, 28); keywords.push(...[KEYWORDS["sports"], KEYWORDS["underdog"]]); icon = icon || "feelgood"; palette = palette || "amber"; }
      if (hit(/\b(family|kids|animals?|magical|robots?)\b/)) { anyGenres.push(10751, 16, 12); icon = icon || "family"; palette = palette || "sage"; }
      if (hints.obscurity === "gems") { icon = icon || "hiddengems"; palette = palette || "coral"; }
      if (hints.length === "short") { icon = icon || "quickwatch"; palette = palette || "sky"; }

      if (hit(/\b(korean|k-?drama|seoul)\b/)) languages.push("ko");
      if (hit(/\b(japanese|japan|tokyo)\b/)) languages.push("ja");
      if (hit(/\b(chinese|hong kong|cantonese|mandarin|wuxia)\b/)) languages.push("zh", "cn");
      if (hit(/\b(french|france|paris)\b/)) languages.push("fr");
      if (hit(/\b(spanish|spain|mexican|latin)\b/)) languages.push("es");
      if (hit(/\b(italian|italy)\b/)) languages.push("it");
      if (hit(/\b(german|germany)\b/)) languages.push("de");
      if (hit(/\b(indian|hindi|bollywood)\b/)) languages.push("hi");
      if (hit(/\b(swedish|nordic|scandinavian)\b/)) languages.push("sv", "da", "no");
      if (hit(/\b(danish|denmark)\b/)) languages.push("da");
      if (hit(/\b(norwegian|norway)\b/)) languages.push("no");
      if (hit(/\b(polish|poland)\b/)) languages.push("pl");
      if (hit(/\b(portuguese|brazilian|brazil)\b/)) languages.push("pt");
      if (hit(/\b(turkish|turkey)\b/)) languages.push("tr");
      if (hit(/\b(thai|thailand)\b/)) languages.push("th");

      if (hit(/\b(2020s|recent|new|modern|latest)\b/)) decades.push(2020);
      if (hit(/\b(2010s)\b/)) decades.push(2010);
      if (hit(/\b(2000s|y2k)\b/)) decades.push(2000);
      if (hit(/\b(90s|1990s)\b/)) decades.push(1990);
      if (hit(/\b(80s|1980s|retro)\b/)) decades.push(1980);
      if (hit(/\b(70s|1970s)\b/)) decades.push(1970);
      if (hit(/\b(classic|vintage|old.?hollywood|golden.?age)\b/)) decades.push(1950, 1960, 1970);

      if (hit(/\b(acclaimed|masterpiece|prestige|critically|top|best|oscar|award)\b/)) rating = 7.5;
      else if (hit(/\b(solid|good|quality|smart|clever)\b/)) rating = 6.5;

      const horror = hit(/\b(horror|slasher|spooky|scary)\b/);
      const documentary = hit(/\b(documentar\w*|docuseries|true.?crime)\b/);
      if (horror) genres[27] = 1;
      if (documentary) genres[99] = 1;
      if (!genres[16] && (horror || documentary)) anyGenres.splice(0, anyGenres.length, ...Object.keys(genres).map(Number));

      return this.normalizeCustomMood({
        genres,
        anyGenres,
        ...(horror ? { tvGenres: [10765, 9648], tvKeywords: [KEYWORDS["supernatural horror"], KEYWORDS.supernatural, KEYWORDS.ghost], keepTvKeywords: true } : {}),
        excludeGenres: hints.excludeGenres,
        keywords,
        subgenres: hints.subgenres,
        anilist,
        languages,
        decades,
        rating,
        length: hints.length,
        obscurity: hints.obscurity,
        companies: hints.companies,
        networks: hints.networks,
        avoid: hints.avoid,
        icon,
        palette,
      }, prompt, { name, type, kids, overrides });
    },

    async buildCustomMood(prompt, { name = "", type = "all", kids = false, deadline = Date.now() + 8000, overrides = null, resolveKeywords = null, resolveSeeds = null } = {}) {
      const cleanPrompt = client.cleanText(prompt).slice(0, 200);
      if (!cleanPrompt && !(overrides && Array.isArray(overrides.seeds) && overrides.seeds.length) && !(overrides && Array.isArray(overrides.subgenres) && overrides.subgenres.length)) {
        throw new Error("Describe a mood first");
      }
      const hints = this.extractMoodHints(cleanPrompt);

      // Run live TMDB keyword resolution & prompt seed lookup in parallel with AI (bounded)
      const liveKwTask = typeof resolveKeywords === "function" && hints.keywordTerms.length
        ? Promise.resolve(resolveKeywords(hints.keywordTerms, Math.min(deadline - 500, Date.now() + 2500))).catch(() => [])
        : Promise.resolve([]);
      const liveSeedTask = typeof resolveSeeds === "function" && hints.seedQueries.length && !Array.isArray(overrides?.seeds)
        ? Promise.resolve(resolveSeeds(hints.seedQueries, !!kids, Math.min(deadline - 500, Date.now() + 2500))).catch(() => [])
        : Promise.resolve([]);

      const offlineBase = this.buildCustomMoodOffline(cleanPrompt, { name, type, kids, overrides });
      const attachLive = async (base, mode) => {
        const [liveKws, liveSeeds] = await Promise.all([liveKwTask, liveSeedTask]);
        const mergedKw = [...new Set([...(Array.isArray(base.keywords) ? base.keywords : []), ...(Array.isArray(liveKws) ? liveKws : [])])];
        const mergedSeeds = (Array.isArray(base.seeds) && base.seeds.length) ? base.seeds : (Array.isArray(liveSeeds) ? liveSeeds : []);
        const out = this.normalizeCustomMood({ ...base, keywords: mergedKw, seeds: mergedSeeds }, cleanPrompt, { name, type, kids, overrides });
        return { ...out, mode };
      };

      if (!client.enabled() || !cleanPrompt) return attachLive(offlineBase, "offline");

      const key = client.key();
      const model = client.model();
      const startedAt = Date.now();
      const isDec = await client.isDecisionModel(model);
      if (deadline - Date.now() < 800) return attachLive(offlineBase, "offline");

      if (isDec) {
        const genres = this.MOOD_GENRES.filter((g) => !kids || !g.adultOnly);
        const state = [
          `Translate this viewer's custom movie/series mood request into TMDB discovery filters.`,
          `USER MOOD REQUEST: "${cleanPrompt}"`,
          `TARGET MEDIA TYPE: ${type === "movie" ? "Films" : type === "series" ? "Series" : "Both films and series"}`,
          hints.avoid ? `EXPLICIT AVOID/EXCLUSION REQUEST: "${hints.avoid}"` : "",
          kids ? "AUDIENCE: Kids profile — strictly family-friendly genres and icons only." : "",
        ].filter(Boolean).join("\n");
        const scoreCriteria = ["Unrelated", "Weak fit", "Good fit", "Core match"];
        const questions = {};
        for (const g of genres) {
          questions[`g_${g.id}`] = { type: "score", instructions: `How strongly does genre "${g.name}" fit this mood? (Score 0 if the user asked to avoid/exclude it.)`, criteria: scoreCriteria };
        }
        for (const [k, info] of Object.entries(this.MOOD_KEYWORDS)) {
          if (kids && info.adultOnly) continue;
          questions[`k_${k}`] = { type: "score", instructions: `How strongly does keyword theme "${info.desc}" fit this mood?`, criteria: scoreCriteria };
        }
        questions.language = {
          type: "choice",
          instructions: "Does the mood specifically request a language/country cinema? Pick 'any' unless explicitly implied.",
          criteria: { any: "Any language", en: "English", ko: "Korean", ja: "Japanese/Anime", zh: "Chinese/Hong Kong", fr: "French", es: "Spanish", it: "Italian", de: "German", hi: "Hindi/Indian" },
        };
        questions.era = {
          type: "choice",
          instructions: "Does the mood request a specific era? Pick 'any' unless explicitly implied.",
          criteria: { any: "Any era", recent: "2020s / modern recent", "2000s": "2000s–2010s", "90s": "1980s–1990s retro", classic: "Classic 1950s–1970s" },
        };
        questions.rating = {
          type: "choice",
          instructions: "Minimum TMDB rating floor for this mood?",
          criteria: { "0": "No strict floor (popcorn/broad)", "6.5": "Solid quality (6.5+)", "7.5": "Prestige / acclaimed (7.5+)" },
        };
        questions.length = {
          type: "choice",
          instructions: "Does the mood specifically request a runtime?",
          criteria: { any: "Any length", short: "Quick / under 90 min", long: "Long epic / over 2.5h" },
        };
        questions.obscurity = {
          type: "choice",
          instructions: "Does the mood specifically ask for hidden gems / indie or mainstream hits?",
          criteria: { any: "Balanced", gems: "Hidden gems / underrated / indie", mainstream: "Mainstream hits" },
        };
        // Match the Mood's meaning across clients even when their artwork differs.
        const iconChoices = kids
          ? { feelgood: "Warm sun", cozy: "Cozy mug", quickwatch: "Quick watch", hiddengems: "Gem", anime: "Anime star", truestories: "Book", adventure: "Adventure and exploration", animation: "Animation", family: "Family house", fantasy: "Fantasy and magic", comedy: "Comedy mask", scifi: "Planet" }
          : { feelgood: "Warm sun", mindbending: "Spiral/mind", adrenaline: "High-energy action", datenight: "Date night and romance", cozy: "Cozy mug", scary: "Ghost/dark", latenight: "Night moon", quickwatch: "Quick watch", hiddengems: "Gem", emotional: "Emotional tearjerker", anime: "Anime star", truestories: "Book" };
        questions.icon = { type: "choice", instructions: "Best icon for this mood circle?", criteria: iconChoices };
        questions.palette = {
          type: "choice",
          instructions: "Best color palette for this mood circle?",
          criteria: { amber: "Warm gold", sky: "Cool cyan/sci-fi", coral: "Fiery orange/thriller", rose: "Soft pink/romance", sage: "Earthy green/cozy", lavender: "Moody violet/dark", teal: "Deep teal/fresh", indigo: "Midnight blue/noir" },
        };
        const res = await client.decide({ key, model, state, questions, deadline, priority: true });
        const ms = Date.now() - startedAt;
        if (!res.ok) {
          client.saveStatus({ model, mode: "decisions", ok: false, scored: 0, pool: Object.keys(questions).length, ms, reason: res.reason }, "moodCreate");
          return attachLive(offlineBase, "offline");
        }
        const a = res.answers;
        const pickedGenres = genres
          .map((g) => ({ id: g.id, s: a[`g_${g.id}`] && client.finiteNum(a[`g_${g.id}`].score) ? Number(a[`g_${g.id}`].score) : 0 }))
          .filter((x) => x.s >= 1.8)
          .sort((x, y) => y.s - x.s)
          .slice(0, 3)
          .map((x) => x.id);
        const pickedKw = Object.entries(this.MOOD_KEYWORDS)
          .map(([k, info]) => ({ ids: info.ids, s: a[`k_${k}`] && client.finiteNum(a[`k_${k}`].score) ? Number(a[`k_${k}`].score) : 0 }))
          .filter((x) => x.s >= 2.0)
          .sort((x, y) => y.s - x.s)
          .slice(0, 2)
          .flatMap((x) => x.ids);
        const langChoice = a.language && a.language.choice;
        const languages = langChoice === "zh" ? ["zh", "cn"] : langChoice && langChoice !== "any" ? [langChoice] : offlineBase.languages;
        const eraChoice = a.era && a.era.choice;
        const eraMap = { recent: [2020], "2000s": [2000, 2010], "90s": [1980, 1990], classic: [1950, 1960, 1970] };
        const decades = eraMap[eraChoice] || offlineBase.decades;
        const rating = a.rating && client.finiteNum(a.rating.choice) ? Number(a.rating.choice) : offlineBase.rating;
        const lengthChoice = a.length && a.length.choice && a.length.choice !== "any" ? a.length.choice : offlineBase.length;
        const obscurityChoice = a.obscurity && a.obscurity.choice && a.obscurity.choice !== "any" ? a.obscurity.choice : offlineBase.obscurity;
        const icon = (a.icon && a.icon.choice) || offlineBase.icon;
        const palette = (a.palette && a.palette.choice) || offlineBase.palette;
        const built = this.normalizeCustomMood({
          ...offlineBase,
          anyGenres: !offlineBase.genres && pickedGenres.length ? pickedGenres : offlineBase.anyGenres,
          keywords: pickedKw.length ? pickedKw : offlineBase.keywords,
          languages: offlineBase.genres?.[16] && offlineBase.languages.includes("ja") ? offlineBase.languages : languages,
          decades,
          rating,
          length: lengthChoice,
          obscurity: obscurityChoice,
          icon,
          palette,
        }, cleanPrompt, { name, type, kids, overrides });
        client.saveStatus({ model, mode: "decisions", ok: true, scored: Object.keys(a).length, pool: Object.keys(questions).length, ms }, "moodCreate");
        return attachLive(built, "decisions");
      }

      // Chat-model path for custom mood builder
      const genreGuide = this.MOOD_GENRES.filter((g) => !kids || !g.adultOnly).map((g) => `${g.id}=${g.name}`).join(", ");
      const kwGuide = Object.entries(this.MOOD_KEYWORDS).filter(([, info]) => !kids || !info.adultOnly).map(([k, info]) => `${k}:[${info.ids.join(",")}]`).join(", ");
      const safeChatIcons = kids ? this.MOOD_ICONS.filter((i) => !["scary", "horror", "thriller", "crime", "war", "datenight", "romance", "latenight"].includes(i)) : this.MOOD_ICONS;
      const chatPrompt = [
        `Convert this movie/series mood into TMDB discovery JSON: "${cleanPrompt}"`,
        `Valid genre IDs: ${genreGuide}`,
        `Optional keyword IDs: ${kwGuide}`,
        `Valid icons: ${safeChatIcons.join(", ")}`,
        `Valid palettes: ${Object.keys(this.MOOD_PALETTES).join(", ")}`,
        kids ? "Kids profile: strictly family-friendly only." : "",
        'Return ONLY compact JSON: {"name":"1-2 word label","anyGenres":[ids],"excludeGenres":[ids],"keywords":[ids],"subgenres":[keys],"languages":["en"|...],"decades":[1990,...],"rating":0|6.5|7.0|7.5,"length":"any"|"short"|"long","obscurity":"any"|"gems"|"mainstream","avoid":"","icon":"...","palette":"..."}. Empty arrays when unspecified. No prose.',
      ].filter(Boolean).join("\n");
      const res = await client.chat({
        key,
        model,
        messages: [{ role: "user", content: chatPrompt }],
        deadline,
        maxTokens: 280,
        temperature: 0.2,
        jsonObject: true,
        lane: /:free$/i.test(model) ? "decisionsFree" : "decisions",
        priority: true,
      });
      const ms = Date.now() - startedAt;
      if (!res.ok || !res.json) {
        client.saveStatus({ model, mode: "chat", ok: false, scored: 0, pool: 1, ms, reason: res.reason || "invalid json" }, "moodCreate");
        return attachLive(offlineBase, "offline");
      }
      const chatFields = { ...res.json };
      for (const key of ["languages", "decades", "companies", "networks", "anilist", "genres", "keywords"]) {
        const value = chatFields[key];
        const populated = value && (typeof value !== "object" || Object.values(value).some((v) => Array.isArray(v) ? v.length : v));
        if (!populated) delete chatFields[key];
      }
      if (Array.isArray(chatFields.keywords)) {
        chatFields.keywords = chatFields.keywords.map(Number).filter((id) => knownKeywordIds.has(id));
        if (!chatFields.keywords.length) delete chatFields.keywords;
      }
      const built = this.normalizeCustomMood({
        ...offlineBase,
        ...chatFields,
        ...(offlineBase.genres ? { genres: offlineBase.genres, anyGenres: offlineBase.anyGenres } : {}),
        ...(offlineBase.genres?.[16] && offlineBase.languages.includes("ja") ? { languages: offlineBase.languages } : {}),
        excludeGenres: [...new Set([...(offlineBase.excludeGenres || []), ...(Array.isArray(res.json.excludeGenres) ? res.json.excludeGenres.filter((id) => !offlineBase.genres?.[id]) : [])])],
        subgenres: [...new Set([...(offlineBase.subgenres || []), ...(Array.isArray(res.json.subgenres) ? res.json.subgenres : [])])],
        avoid: res.json.avoid || offlineBase.avoid,
      }, cleanPrompt, { name, type, kids, overrides });
      client.saveStatus({ model, mode: "chat", ok: true, scored: 1, pool: 1, ms }, "moodCreate");
      return attachLive(built, "chat");
    },
  };
}
