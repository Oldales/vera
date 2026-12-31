// Episode tag parsing, wrong-episode/clip filtering, and canonical stream normalization.
// Directly importable as an ES module and synced into dxbi.plugin.js via `node vera/sync-modules.mjs`.
import { TRUSTED_GROUPS, veraRuntimeSec, veraStreamRules } from "./core.js";
import { veraAdultOptIn, veraAdultPass, veraAdultTitleClass, veraAdultTitleMarked, veraAdultVerdict } from "../core/adult-safety.js";

const _VERA_EP_TECH_WORD = /^(?:mkv|mp4|avi|m4v|mov|ts|m2ts|webm|wmv|flv|mpg|mpeg|srt|web|webdl|webrip|web-dl|web-rip|bluray|blu-ray|bdrip|brrip|bdremux|remux|hdtv|hdrip|dvd|dvdrip|uhd|hd|sd|fhd|hdr|hdr10|dv|sdr|x264|x265|h264|h265|hevc|avc|xvid|divx|av1|aac|ac3|eac3|dd|ddp|dts|truehd|atmos|flac|opus|proper|repack|internal|real|amzn|nf|hmax|max|dsnp|atvp|hulu|pcok|pmtp|stan|it|cr|multi|dual|dubbed|subbed|complete|uncut|extended|10bit|8bit)$/i;
const _VERA_EP_TITLE_AFTER = /^[ ._]*(\p{L}[\p{L}\p{N}]*(?:-[\p{L}\p{N}]+)?)/iu;
const _VERA_EP_EXT = /^\.[a-z0-9]{2,5}$/i;
const _VERA_EP_SXX = /(?:^|[^a-z0-9])[st](\d{1,2})[ ._-]?e(?:p(?:isode)?[ ._-]*)?(\d{1,4})((?:[ ._-]*(?:(?:-|to|\+|&)[ ._-]*(?:s\d{1,2}[ ._-]?)?e?|e)[ ._-]*\d{1,3})+(?=$|[^\p{L}\p{N}]))?(?![0-9])/giu;
const _VERA_EP_NXM = /(?:^|[^a-z0-9])(\d{1,2})x(\d{2,3})(([ ._]*(?:-|to|&|\+)[ ._]*)(?:(\d{1,2})x)?(\d{2,3})(?=$|[^\p{L}\p{N}]))?(?![0-9])/giu;
const _VERA_EP_SEASON = /(?:^|[^a-z0-9])(?:season|temporada|saison|staffel|stagione)[ ._-]?(\d{1,2})[ ._,-]+(?:episode|episodio|\u00e9pisode|ep|cap(?:\u00ed|i\u0301?)tulo|cap|folge)[ ._-]?(\d{1,3})((?:[ ._-]*(?:-|to|&|\+)[ ._-]*(?:(?:episode|ep)[ ._-]?)?)(\d{1,3})(?=$|[^\p{L}\p{N}]))?(?![0-9])/giu;
const _VERA_EP_RANGE = /(?:^|[^\p{L}\p{N}])(?:e|ep|episode)[ ._]?(\d{1,3})(([ ._]*(?:-|to|&|\+)[ ._]*)(?:e|ep|episode)?[ ._]?(\d{1,3}))(?=$|[^\p{L}\p{N}])/giu;
// Season names with no episode ("S01", "Season 1", "2nd Season", "Temporada 1"), and spans of them ("S01-S03", "Seasons 1-3")
const _VERA_SEASON_ONLY = /(?:^|[^a-z0-9])(?:s(\d{1,2})(?:[ ._]*(?:-|~|to)[ ._]*s(\d{1,2}))?|(?:seasons|temporadas)[ ._-]?(\d{1,2})[ ._]*(?:-|~|to|a)[ ._]*(\d{1,2})|(?:season|temporada|saison|staffel|stagione)[ ._-]?(\d{1,2})|(\d{1,2})(?:st|nd|rd|th|\u00aa|\u00ba)[ ._-](?:season|temporada))(?![a-z0-9])/i;
// An episode's number with no season: after its word ("EP06", "Cap.103"), after a dash ("- 06", "- 12v2", "- 01-28"),
// or season and episode run together before the quality (".103.720p")
const _VERA_NUM_WORD = /(?:^|[^\p{L}\p{N}])(?:e|(?:ep|eps|episode|episodio|\u00e9pisode|cap(?:\u00ed|i\u0301?)tulo|cap|folge)[ ._]{0,2})(\d{1,4})(?:v\d)?(?:(\s?[-~\u2013]\s?)(\d{1,4}))?(?![\p{L}\p{N}])/giu;
// ("E4" is also a TV network)
const _VERA_NUM_BARE_E = /(?:^|[^\p{L}\p{N}])e[1-9]$/iu;
const _VERA_NUM_DASH = /[\s_.][-\u2013][\s_.]+(\d{1,4})(?:v\d)?(?:(\s?[-~\u2013]\s?)(\d{1,4}))?(?=$|[\s_.[(])/gu;
// (not the codec: "H.264")
const _VERA_NUM_JOINED = /[\s._](?!(?<=(?:^|[^a-z0-9])[hx][\s._])26[3-6])(\d{3})[\s._](?=(?:2160|1080|720|576|480)[pi]|hdtv|web|blu-?ray|bd-?rip|dvd-?rip)/i;
const _VERA_NORM_NON_ASCII = /[^\x00-\x7F]/;
const _VERA_NORM_MARKS = /\p{M}+/gu;
const _VERA_NORM_APOS_ASCII = /['`]+/g;
const _VERA_NORM_APOS_UNI = /['’‘`]+/g;
const _VERA_NORM_AMP = /&/g;
const _VERA_NORM_NON_ALNUM_ASCII = /[^a-z0-9]+/g;
const _VERA_NORM_NON_ALNUM_UNI = /[^\p{L}\p{N}]+/gu;
const _VERA_GENERIC_FILE = /^(?:video|stream|movie|film|file|episode|index|playlist|master)(?:\.[a-z0-9]{2,5})?$/i;
const _VERA_VIDEO_EXT = /\.(?:mkv|mp4|avi|m4v|mov|ts|m2ts|webm|wmv|flv|mpg|mpeg)\b/i;
const _VERA_STATS_LINE = /^[\s\p{Emoji_Presentation}\p{Extended_Pictographic}•·|[\]()\-–—:0-9.,/]+$|^(?:🎞|🎵|📦|🗃|🛠|🔊|👤|💾|⚙|🔥|⚡|🕒|🌐|💬|⭐)/u;
const _VERA_JUNK_RE = /\b(?:samples?|(?:trailers?|teasers?|tlr|tsr)\d*|featurettes?|behind the scenes|deleted scenes?|making of|gag reel|bloopers?|blooper reel|ncop\d*|nced\d*|creditless (?:opening|ending)|bonus features?|promos?|sneak peeks?|tv spots?)\b/gi;
// Release tags often touch a quality or year on either side. Keep one vocabulary for all of these boundaries.
const _VERA_ADULT_WORDS = "xxx|porn|porno|pornography|pornographic|pornographie|pornografia|pornstar|pornstars|pornhub|xvideos|xhamster|xnxx|redtube|youporn|spankbang|onlyfans|chaturbate|camgirl|brazzers|bangbros|naughtyamerica|realitykings|evilangel|blackedraw|vrinasia|wankzvr|badoinkvr|czechvr|sexlikereal|vrporn|pornvr|vrxxx|xxxvr|vrbangers|realjamvr|povr|javhd|caribbeancom|1pondo|hentai|nsfw|gets banged|getting banged|banged by|banged on|fucked|blowjob|handjob|footjob|creampie|cumshot|gangbang|bukkake|deepthroat|milf|stepmom|stepsis|stepsister|threesome|foursome|cuckold|pawg|dildo|pussy|cunt";
const _VERA_RELEASE_TAG = "[48]k|uhd|fhd|hdtv|hdr10|hdr|hd|webdl|webrip|web|bluray|bdrip|dvdrip|remux|x26[45]|hevc|(?:8|10|12)bit";
const _VERA_RELEASE_RE = new RegExp("(?:" + _VERA_RELEASE_TAG + "|[0-9]{4}|[0-9]{3}[pi])", "i");
const _VERA_MIXED_FOLDER_RE = /^[a-z0-9]+$/i;
const _VERA_TOKEN_RE = new RegExp("([0-9])(?:" + _VERA_ADULT_WORDS + ")(?=[0-9])", "gi");
const _VERA_ADULT_STREAM_RE = new RegExp("(?:\\b|(?<=\\d)|(?<=\\d[pi])|(?<=" + _VERA_RELEASE_TAG + "))(?:" +
  _VERA_ADULT_WORDS + ")(?=\\b|\\d|" + _VERA_RELEASE_TAG + ")", "gi");
// (P0-A #1: "LR 180" with a space too; "ou" only joined, since "ou 180" is ordinary French)
const _VERA_VR_STREAM_RE = /(?:^|[\s._\-\[(])(?:(?:lr|rl|tb|sbs|dh)[ ._-]?180°?|ou[._-]?180°?|180°?[ ._-]?(?:lr|rl|tb|sbs|dh)|180°?[._-]?ou|fisheye(?:190|200)|mkx200|vr[ ._-]?(?:180|360)°?)(?=$|[\s._\-\])]|(?:\d{3,4}[pi]|[48]k)\b)/i;
// Site names glued to a release name ("www.1TamilMV.mx - Arrival (2016)"): not words before the film's title.
const _VERA_SITE_TOKEN = /^(?:www\.)?[a-z0-9-]+\.(?:com|net|org|to|mx|cc|xyz|me|io|tv|in|ws|cafe|lol|re|se|nu|info|biz|club|site|pro|li|ms|ag|vip|onl|link|ru|st)(?=\s|$)/i;
const _VERA_VR_TITLE_RE = /(?:^|[\s._\-\[(])(?:vr[ ._-]?(?:180|360)°?|virtual reality)(?=$|[\s._\-\])])/i;
const _VERA_SPLIT_MARKER_RE = /\b(?:only fans|sex like real|vr in asia|x x x|p o r n|x videos|x hamster)(?=[^a-z]|$)/g;
const _VERA_INVISIBLE_RE = /[\u200B-\u200D\u2060\uFEFF]/g;
const _VERA_TITLE_CUT = /(?:^|[\s._\-[\]()])(?:s\d{1,2}[ ._-]?e\d{1,3}|\d{1,2}x\d{2,3}|season[ ._-]?\d{1,2}|(?:19|20)\d\d|2160p|1440p|1080[pi]|720p|576p|480p|360p|4k|uhd|blu-?ray|bd-?rip|br-?rip|web-?dl|web-?rip|web|hd-?tv|hd-?rip|dvd-?rip|remux|x26[45]|h\.?26[45]|hevc)(?=$|[\s._\-[\]()])|\[|\(/i;
const _VERA_MOVIE_EP_TAG = /(?:^|[^a-z0-9])(?:[st]\d{1,2}[ ._-]?e(?:p(?:isode)?[ ._-]*)?\d{1,4}|\d{1,2}x\d{2,3}|season[ ._-]?\d{1,2}[ ._-]+(?:episode|ep)[ ._-]?\d{1,3})(?![a-z0-9])/i;
const _VERA_FILM_TAG = /^(?:(?:19|20)\d\d|\d{3,4}[pi]|4k|uhd|fhd|hd|sd|\d{3,4}x\d{3,4}|blu ?ray|bluray|bd ?rip|br ?rip|bdremux|web|webdl|webrip|dl|rip|hdtv|hdrip|dvdrip|dvd|remux|amzn|nf|dsnp|atvp|hmax|ma|max|x26[45]|h26[45]|h|26[45]|hevc|avc|av1|xvid|divx|10bit|8bit|aac|ac3|eac3|ddp?\d*|dts|hd|truehd|atmos|flac|opus|hdr\d*|dv|dovi|sdr|imax|hybrid|multi|dual|dubbed|subs?|extended|uncut|unrated|remastered|restored|directors|director s|theatrical|final|cut|edition|version|open|matte|criterion|anniversary|special|collectors|proper|repack|internal|limited|complete|eng|english|ita|fre|french|ger|german|spa|spanish|rus|pol|hin|jpn|kor|chi|cz|sk|hun|ukr|lat|latino)$/;
// Words after a film's name that say which copy it is, not which film ("40th Anniversary", "Ultimate Edition", "VFF")
const _VERA_FILM_EXTRA = /^(?:\d+(?:st|nd|rd|th)|ultimate|definitive|deluxe|premium|platinum|diamond|collector|assembly|fanedit|despecialized|workprint|vff|vfq|vf2|vfi|vof|vost|voi|vose|telugu|tamil|malayalam|kannada|bengali|marathi|punjabi|urdu|nordic|turkce|dublaj|altyazili|legendado|full|movie|film|\d+bit|(?:\d?k|hd)light|mhd|usa|digitally|producers?|dvd\d|cd\d|hdr\d*plus|sub(?:ita|eng|esp|fra|fre|ger|rus|por)|digital|subtitled|ntsc|pal|dvdr|dis[ck]\d|retail|mastered|\d+mm|scan|org|audio|h?sbs|h?ou|\p{L}*(?:subbed|dubbed))$/u;
const _VERA_FILM_STOP = new Set(["the", "a", "an", "of", "in", "on", "to", "for", "and", "or", "at", "by", "with", "from", "is", "it", "part", "vol"]);
const _VERA_SEQUEL_NUM = /^(?:[2-9]|1\d|i{2,3}|iv|vi{0,3}|ix|xi{0,3}|xiv|xv)$/;
const _VERA_NUMBER_FORMS = [["1", "i", "one"], ["2", "ii", "two"], ["3", "iii", "three"], ["4", "iv", "four"], ["5", "v", "five"], ["6", "vi", "six"],
  ["7", "vii", "seven"], ["8", "viii", "eight"], ["9", "ix", "nine"], ["10", "x", "ten"]];
// "Part 2", "Vol. 2", "Chapter 4": the word says nothing on its own, the number after it does
const _VERA_PART_WORD = /^(?:part|pt|vol|volume|chapter|episode)$/;
const _VERA_PART_SAID = / (part|pt|vol|volume|chapter|episode)(?: ?0?(\d{1,2})| ([a-z]{1,5}))(?= )/g;
// "Part II", "Pt2", "Vol.02" and "Volume Two" in one spelling
const _veraOnePart = (normed) => normed.replace(_VERA_PART_SAID, (all, word, digits, letters) => {
  const n = digits ? Number(digits) : _VERA_NUMBER_FORMS.findIndex((forms) => forms.includes(letters)) + 1;
  return n > 0 ? ` ${word === "pt" ? "part" : word === "volume" ? "vol" : word} ${n}` : all;
});
// The same before an episode's number: counted from the part's start ("The Final Season Part 2 - 02", "Cour 2 - 01")
const _VERA_LATER_PART = /(?:^|[^\p{L}\p{N}])(?:(?:s\d{1,2})?(?:(?:part|parte|partie|pt|cour|vol|volume)[\s._-]{0,2}(\d{1,2}|i{1,3}|iv|v|one|two|three|four)|p[\s._-]?(\d))|(?:(\d)(?:st|nd|rd|th)|first|(second|third|fourth|latter))[\s._-](?:part|cour|half)|s\d{1,2}(?:a|([b-d]))|(kanketsu[\s._-]?hen|final[\s._-]chapters?))(?![\p{L}\p{N}])/iu;
const _VERA_GENERIC_EP = /^(?:episode|ep|part|pt|chapter|special|ova|oad)\s*\d*$|^(?:pilot|untitled|tba|tbd)$/;
const _VERA_WIDE_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
// Single non-title release/edition/language/network tokens that can sit right after SxxEyy without naming an episode.
const _VERA_SINGLE_TAIL_IGNORE = new Set([
  "nordic", "repack", "proper", "readnfo", "uncensored", "unaired", "custom", "sync", "limited", "raw",
  "final", "bonus", "extra", "extras", "recap", "vostfr", "truefrench", "lektor", "napisy", "dabing",
  "dubbing", "version", "edition", "remaster", "remastered", "restored", "upscale", "upscaled", "hevc",
  "avc", "x264", "x265", "atmos", "multi", "dual", "dubbed", "subbed", "english", "spanish", "french",
  "german", "italian", "polish", "russian", "portuguese", "korean", "japanese", "chinese", "mandarin",
  "cantonese", "ukrainian", "persian", "farsi", "hebrew", "thai", "vietnamese", "indonesian", "malay",
  "tagalog", "greek", "romanian", "hungarian", "bulgarian", "serbian", "croatian", "flemish", "catalan",
  "basque", "galician", "icelandic", "estonian", "latvian", "lithuanian", "slovenian", "albanian",
  "czech", "slovak", "dutch", "swedish", "danish", "finnish", "norwegian", "turkish", "arabic", "hindi",
  "latino", "castellano", "dublado", "complete", "extended", "unrated", "uncut", "hybrid", "internal",
  "real", "original", "theatrical", "directors", "special", "pilot", "episode", "chapter", "part",
  "season", "series", "anime", "netflix", "amazon", "disney", "apple", "hulu", "peacock", "paramount",
  "max", "hbo", "bbc", "itv", "amc", "fx", "showtime", "starz", "nick", "nickelodeon", "cartoon",
  "network", "crunchyroll", "funimation", "hidive", "webrip", "webdl", "bluray", "bdrip", "brrip",
  "bdremux", "hdtv", "dvdrip", "remux", "hdrip", "pdtv", "dsr", "satrip", "telesync", "fhd", "uhd",
  "sdr", "hdr", "dovi", "dolby", "vision", "dirfix", "nfofix", "subfix", "prooffix", "convert", "rerip",
  "openmatte", "widescreen", "fullscreen", "encoded", "fixed", "colorized", "commentary", "proper2",
  "repack2", "repack3", "aac", "eac3", "ddp", "dts", "flac", "opus", "truehd", "multi2",
]);
const _VERA_SINGLE_TAIL_SUFFIX = /(?:sub|subs|dub|dubs|remux|rip|fix)$/i;

// "5.1x264", "7.1x265": channels and a codec, not season 1 episode 264. (Same length, so a tag's place still fits the name)
const _veraNoChannels = (text) => String(text || "").replace(/((?:^|\D)\d[ ._][0-2])x(?=26[45](?!\d))/gi, "$1h");

function _veraNormText(s) {
  const str = String(s || "");
  if (!str) return "  ";
  if (!_VERA_NORM_NON_ASCII.test(str)) {
    return " " + str
      .toLowerCase()
      .replace(_VERA_NORM_APOS_ASCII, "")
      .replace(_VERA_NORM_AMP, " and ")
      .replace(_VERA_NORM_NON_ALNUM_ASCII, " ")
      .trim() + " ";
  }
  return " " + str
    .normalize("NFKD").replace(_VERA_NORM_MARKS, "")
    .toLowerCase()
    .replace(_VERA_NORM_APOS_UNI, "")
    .replace(_VERA_NORM_AMP, " and ")
    .replace(_VERA_NORM_NON_ALNUM_UNI, " ")
    .trim() + " ";
}

// (Track 1) The SxxEyy-style tags a file name carries, each { start, end, s1, e1, s2, e2, eps, multi, whole }: "S04E11",
// "4x11", "Season 4 Episode 11", and ranges of them ("S04E11-E12", "S04E11E12", "S04E11-S04E12", "4x11-12"). whole:
// "S01E0102" read as one number, for a season that has an episode 102 (PickerSpec.lean pairCovers).
export function veraEpTags(file) {
  const tags = [];
  const text = _veraNoChannels(file);
  const techWord = _VERA_EP_TECH_WORD;
  const titleAfter = (pos) => {
    const tail = text.slice(pos);
    const m = _VERA_EP_TITLE_AFTER.exec(tail);
    if (!m) return false;
    const word = m[1];
    if (techWord.test(word) || techWord.test(word.split("-")[0])) return false;
    if (_VERA_EP_EXT.test(tail)) return false;
    return true;
  };
  const trimTail = (tail, tailEnd, seg) => {
    let t = tail, end = tailEnd;
    for (;;) {
      const last = seg.exec(t);
      if (!last || !t) return t;
      const sep = last[1];
      if (/e[ ._-]*$/i.test(sep) || !/[ ._]/.test(sep) || !titleAfter(end)) return t;
      end -= t.length - last.index;
      t = t.slice(0, last.index);
    }
  };
  const add = (m, s1, e1, s2, e2, eps = null) => {
    if (eps && eps.length) {
      const uniq = [...new Set(eps.filter((n) => n > 0 && Math.abs(n - e1) <= 25))];
      const list = uniq.length > 1 ? uniq : null;
      const start = m.index + (m[0].length - m[0].replace(/^[^a-z0-9]/i, "").length);
      const end = m.index + m[0].length;
      tags.push({ start, end, s1, e1, s2: s1, e2: list ? Math.max(...list) : e1, eps: list, multi: !!list });
      return;
    }
    if (s2 === s1 && !(e2 > e1 && e2 - e1 <= 25)) e2 = e1;
    const start = m.index + (m[0].length - m[0].replace(/^[^a-z0-9]/i, "").length);
    const end = m.index + m[0].length;
    tags.push({ start, end, s1, e1, s2, e2, eps: null, multi: s2 !== s1 || e2 !== e1 });
  };
  for (let m of text.matchAll(_VERA_EP_SXX)) {
    const s1 = Number(m[1]), e1 = Number(m[2]);
    // ("S01E0102": episodes 1 and 2)
    if (/^0\d{3}$/.test(m[2])) {
      const a = Number(m[2].slice(0, 2)), b = Number(m[2].slice(2));
      if (b === a + 1) { add(m, s1, a, s1, b); tags[tags.length - 1].whole = e1; continue; }
    }
    let s2 = s1, e2 = e1, eps = null;
    const kept = m[3] ? trimTail(m[3], m.index + m[0].length, /((?:[ ._-]*(?:(?:-|to|\+|&)[ ._-]*(?:s\d{1,2}[ ._-]?)?e?|e)[ ._-]*))(\d{1,3})$/i) : "";
    if (kept !== (m[3] || "")) {
      const cut = m[0].length - (m[3].length - kept.length);
      m = Object.assign([m[0].slice(0, cut), m[1], m[2], kept || undefined], { index: m.index });
    }
    if (m[3]) {
      const isRange = /(?:-|to)/i.test(m[3]);
      const tail = [...m[3].matchAll(/(?:s(\d{1,2})[ ._-]?)?e?[ ._-]*(\d{1,3})/gi)];
      const last = tail[tail.length - 1];
      if (!isRange && tail.every((t) => !t[1] || Number(t[1]) === s1)) {
        eps = [e1, ...tail.map((t) => Number(t[2]))];
      } else if (last) {
        s2 = last[1] ? Number(last[1]) : s1;
        e2 = Number(last[2]);
      }
    }
    add(m, s1, e1, s2, e2, eps);
  }
  for (let m of text.matchAll(_VERA_EP_NXM)) {
    const s1 = Number(m[1]), e1 = Number(m[2]);
    if (m[3] && !m[5] && /[ ._]/.test(m[4]) && titleAfter(m.index + m[0].length)) {
      m = Object.assign([m[0].slice(0, m[0].length - m[3].length), m[1], m[2]], { index: m.index });
    }
    if (!m[3]) { add(m, s1, e1, s1, e1); continue; }
    const s2 = m[5] ? Number(m[5]) : s1, e2 = Number(m[6]);
    if (/[&+]/.test(m[4]) && s2 === s1) add(m, s1, e1, s1, e1, [e1, e2]);
    else add(m, s1, e1, s2, e2);
  }
  for (let m of text.matchAll(_VERA_EP_SEASON)) {
    const s1 = Number(m[1]), e1 = Number(m[2]);
    const sep = m[3] ? m[3].slice(0, m[3].length - m[4].length) : "";
    if (m[3] && !/ep(?:isode)?[ ._-]*$/i.test(sep) && /[ ._]/.test(sep) && titleAfter(m.index + m[0].length)) {
      m = Object.assign([m[0].slice(0, m[0].length - m[3].length), m[1], m[2]], { index: m.index });
    }
    if (m[3] && /[&+]/.test(sep)) add(m, s1, e1, s1, e1, [e1, Number(m[4])]);
    else add(m, s1, e1, s1, m[4] ? Number(m[4]) : e1);
  }
  if (!tags.length) {
    for (let m of text.matchAll(_VERA_EP_RANGE)) {
      const e1 = Number(m[1]), e2 = Number(m[4]);
      const sep = m[3];
      if (!/(?:e|ep|episode)[ ._]?\d{1,3}$/i.test(m[2]) && /[ ._]/.test(sep) && titleAfter(m.index + m[0].length)) continue;
      if (e2 === e1 || Math.abs(e2 - e1) > 25 || (/(?:-|to)/i.test(sep) && e2 < e1)) continue;
      const start = m.index + (m[0].length - m[0].replace(/^[^\p{L}\p{N}]/u, "").length);
      tags.push({ start, end: m.index + m[0].length, s1: null, e1, s2: null, e2: Math.max(e1, e2), eps: [e1, e2], multi: true, seasonless: true });
      break;
    }
  }
  return tags;
}

// (L4) Whether a name's tags name more than one episode apart from a range
export function veraSeparateEps(tags) {
  return tags.some((t) => !t.multi) && new Set(tags.map((t) => `${t.s1}:${t.e1}`)).size > 1;
}

// (Track 1 / L4) Whether a file holds more than one episode
export function veraIsMultiEp(filename, season, episode) {
  const file = String(filename || "").split(/[\\/]/).pop();
  if (!file) return false;
  const tags = veraEpTags(file);
  if (veraSeparateEps(tags)) return true;
  const s = Number(season), e = Number(episode);
  if (season != null && episode != null && s >= 0 && e > 0) {
    if (tags.some((t) => t.whole === e && t.s1 === s)) return false;
    const covering = tags.find((t) => (t.seasonless ? true : t.eps
      ? s === t.s1 && t.eps.includes(e)
      : t.s2 !== t.s1
        ? (s === t.s1 && e === t.e1) || (s === t.s2 && e === t.e2)
        : s === t.s1 && e >= t.e1 && e <= t.e2));
    return !!(covering && covering.multi);
  }
  return tags.some((t) => t.multi);
}

// (M1) A secret's label, then any value of four or more characters
export function veraCredLabelled(text) {
  const re = /\b(?:password|passwd|pwd|passphrase|apikey|api[_ .-]?key|token|access[_ .-]?token|auth[_ .-]?token|refresh[_ .-]?token|client[_ .-]?secret|private[_ .-]?key|secret[_ .-]?key|session[_ .-]?id|bearer)\b(\s*[:=]\s*|[\s._-]+)(?!(?:is|of|to|the|for|in|on|at|and|or|was|with|a|an)\b)([A-Za-z0-9._~+/=-]{4,})/gi;
  return re.test(String(text || ""));
}

// %XX runs decoded as UTF-8 where they make it, else byte by byte
export function veraPercentDecoded(t) {
  return String(t || "").replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try { return decodeURIComponent(run); } catch (_) { return run.replace(/%([0-9a-f]{2})/gi, (_m, h) => String.fromCharCode(parseInt(h, 16))); }
  });
}

// (L7) A standalone run shaped like a key, token or hash under 24 characters
export function veraTokenLike(text) {
  for (const m of String(text || "").matchAll(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{12,}(?![A-Za-z0-9_-])/g)) {
    const v = m[0];
    if (/^s\d{1,2}(?:[_-]?e\d{1,3})+$/i.test(v)) continue;
    for (const h of v.split(/[_-]+/)) if (h.length >= 16 && /^[0-9a-f]+$/i.test(h) && /\d/.test(h) && /[a-f]/i.test(h)) return true;
    const digits = (v.match(/\d/g) || []).length, letters = (v.match(/[A-Za-z]/g) || []).length;
    if (digits < 2 || letters < 2) continue;
    const switches = (v.replace(/[_-]+/g, "").match(/[A-Za-z](?=\d)|\d(?=[A-Za-z])/g) || []).length;
    if (switches >= 4 || (switches >= 3 && /[a-z]/.test(v) && /[A-Z]/.test(v))) return true;
  }
  return false;
}

function _defaultAiAdapter() {
  if (typeof veraStreamCheck !== "undefined" && veraStreamCheck) return veraStreamCheck;
  if (typeof veraAi !== "undefined" && veraAi) return veraAi;
  return null;
}

function _defaultAliasAdapter() {
  if (typeof veraEpisodeAliases !== "undefined" && veraEpisodeAliases) return veraEpisodeAliases;
  if (typeof veraSearch !== "undefined" && veraSearch) return veraSearch;
  return null;
}

// (M1) Whether a raw episode-title slice of a file name must never become the AI check's fragment
export function veraRawFragUnsafe(raw, aiVerdictAdapter = null) {
  const forms = [String(raw || "").normalize("NFKC")];
  for (let i = 0; i < 2 && /%[0-9a-f]{2}/i.test(forms[forms.length - 1]); i++) {
    const next = veraPercentDecoded(forms[forms.length - 1]).normalize("NFKC");
    if (next === forms[forms.length - 1]) break;
    forms.push(next);
  }
  if (forms.some((f) => veraCredLabelled(f) || /:\/\/|www\.|magnet:|[\\/]|@|=/i.test(f))) return true;
  const ai = aiVerdictAdapter || _defaultAiAdapter();
  if (ai && typeof ai.streamCheckSafeText === "function") {
    try { return !ai.streamCheckSafeText(String(raw || ""), 100000); } catch (_) { return true; }
  }
  return false;
}

const veraFilterSeen = new Map();
function veraFilterTrace(info, logFn) {
  try {
    const fn = typeof logFn === "function" ? logFn : (typeof log === "function" ? log : null);
    if (!fn) return;
    const k = String(info.id || "");
    const sig = JSON.stringify(info);
    if (veraFilterSeen.get(k) === sig) return;
    veraFilterSeen.delete(k);
    veraFilterSeen.set(k, sig);
    while (veraFilterSeen.size > 40) veraFilterSeen.delete(veraFilterSeen.keys().next().value);
    fn("[vera:filter]", info);
  } catch (_) { /* a trace never stands in the way */ }
}

// PickerSpec.lean §7: parse a single 4-digit release year (1900..2099), else 0.
function _veraParseYear(raw) {
  const m = /(19\d\d|20\d\d)/.exec(String(raw || ""));
  return m ? Number(m[1]) : 0;
}

function _veraPushYear(out, seen, raw) {
  if (Array.isArray(raw)) {
    for (const v of raw) _veraPushYear(out, seen, v);
    return;
  }
  const y = typeof raw === "number" ? (raw >= 1900 && raw <= 2099 ? Math.trunc(raw) : 0) : _veraParseYear(raw);
  if (y && !seen.has(y)) {
    seen.add(y);
    out.push(y);
  }
}

// PickerSpec.lean §7: accept filename years within ±1 of ANY verified release year for this film ID
// (catalog regional year or authoritative original release year), keeping remake protection intact.
export function veraMovieYearAllowed(acceptedYears, fileYears) {
  if (!Array.isArray(acceptedYears) || !acceptedYears.length || !Array.isArray(fileYears) || !fileYears.length) return true;
  return fileYears.some((fy) => acceptedYears.some((ay) => Math.abs(fy - ay) <= 1));
}

// PickerSpec.lean §8: series release-year filter.
// Never drops when the filename already confirms the episode's title (hasWantTitle).
// Accepts filename years within ±1 of acceptedYears (premiere year, episode air year, catalog year),
// OR inside an ended show's run span [runStart..runEnd] / within ±2 (pilot/regional drift) when not
// colliding within ±1 of a known namesake's premiere year.
export function veraSeriesYearAllowed(hasWantTitle, acceptedYears, namesakeYears, fileYears, runStart = 0, runEnd = 0) {
  if (hasWantTitle) return true;
  if (!Array.isArray(acceptedYears) || !acceptedYears.length || !Array.isArray(fileYears) || !fileYears.length) return true;
  const ns = Array.isArray(namesakeYears) ? namesakeYears : [];
  const rs = Number(runStart) || 0;
  const re = Number(runEnd) || 0;
  return fileYears.some((fy) => {
    if (acceptedYears.some((ay) => Math.abs(fy - ay) <= 1)) return true;
    if (ns.some((ny) => Math.abs(fy - ny) <= 1)) return false;
    if (acceptedYears.some((ay) => Math.abs(fy - ay) <= 2)) return true;
    return rs > 0 && rs < re && fy >= rs && fy <= re;
  });
}

// PickerSpec.lean §8: whether filename years unambiguously confirm this title's premiere year
// (within ±1 of startYears and NOT within ±1 of any namesake's year).
export function veraYearConfirmsIdentity(startYears, namesakeYears, fileYears) {
  if (!Array.isArray(startYears) || !startYears.length || !Array.isArray(fileYears) || !fileYears.length) return false;
  const ns = Array.isArray(namesakeYears) ? namesakeYears : [];
  return fileYears.some((fy) =>
    startYears.some((sy) => Math.abs(fy - sy) <= 1) &&
    !ns.some((ny) => Math.abs(fy - ny) <= 1));
}

function _veraResolveIdentity(meta, state, opts, aliasAdapter) {
  const direct = (meta && meta.veraIdentity && typeof meta.veraIdentity === "object" && meta.veraIdentity) ||
    (state && state.veraIdentity && typeof state.veraIdentity === "object" && state.veraIdentity) ||
    (opts && opts.titleIdentity && typeof opts.titleIdentity === "object" && opts.titleIdentity) || null;
  if (direct) return direct;
  const imdbId = String((meta && meta.id) || "").split(":")[0];
  const adapter = aliasAdapter || _defaultAliasAdapter();
  if (/^tt\d+$/.test(imdbId) && adapter && typeof adapter.cachedTitleIdentity === "function") {
    try { return adapter.cachedTitleIdentity(imdbId) || null; } catch (_) { return null; }
  }
  return null;
}

function _veraNamesakeYears(identity) {
  const out = [];
  const seen = new Set();
  const rawNs = identity && Array.isArray(identity.namesakes) ? identity.namesakes : [];
  for (const n of rawNs) _veraPushYear(out, seen, n && (n.year || n.y));
  return { namesakeYears: out, hasNamesake: rawNs.length > 0 };
}

export function veraSeriesYears(meta, want = null, identity = null) {
  const startYears = [];
  const startSeen = new Set();
  const acceptedYears = [];
  const accSeen = new Set();
  const addStart = (raw) => {
    _veraPushYear(startYears, startSeen, raw);
    _veraPushYear(acceptedYears, accSeen, raw);
  };
  let runStart = 0;
  let runEnd = 0;
  let ongoing = false;
  if (meta && typeof meta === "object") {
    const spanRaw = String(meta.releaseInfo || meta.year || "");
    const span = /(19\d\d|20\d\d)\s*[-–—]\s*(19\d\d|20\d\d)/.exec(spanRaw);
    if (span) {
      const a = Number(span[1]), b = Number(span[2]);
      if (a >= 1900 && b > a && b - a <= 40) {
        runStart = a;
        runEnd = b;
      }
    } else if (/(19\d\d|20\d\d)\s*[-–—]\s*$/.test(spanRaw)) {
      ongoing = true;
    }
    addStart(meta.releaseInfo || meta.year);
    if (meta.year && meta.releaseInfo) addStart(meta.year);
    if (typeof meta.released === "string" && /^(?:19|20)\d\d\b/.test(meta.released.trim())) {
      addStart(meta.released.trim().slice(0, 4));
    }
  }
  if (identity && typeof identity === "object") {
    if (identity.year) addStart(identity.year);
    if (!runEnd && identity.status === "returning") ongoing = true;
  }
  let hasEpYear = false;
  if (want && typeof want === "object") {
    const epDate = String(want.released || want.firstAired || "").trim();
    if (/^(?:19|20)\d\d\b/.test(epDate)) {
      _veraPushYear(acceptedYears, accSeen, epDate.slice(0, 4));
      hasEpYear = true;
    }
  }
  // Ongoing show with no episode air date: allow any year from premiere through current year + 1 via runSpan
  // (still gated by !hitsNamesake in veraSeriesYearAllowed so namesake remakes are rejected).
  if (ongoing && !runEnd && !hasEpYear && startYears.length) {
    const first = Math.min(...startYears);
    const curYear = new Date().getUTCFullYear() + 1;
    if (curYear > first) {
      runStart = first;
      runEnd = curYear;
    }
  }
  const { namesakeYears, hasNamesake } = _veraNamesakeYears(identity);
  return {
    startYears,
    acceptedYears,
    runStart,
    runEnd,
    namesakeYears,
    hasNamesake,
  };
}

// Extract years from a single-show torrent pack/folder line (never multi-title bundles like
// "AVATAR - The Last Airbender 2010 Movie Legend of Korra" or "NF Best Serials 2015-2026").
function _veraSeriesPackYears(x, showWordSets, titleYears, contentWordsFn) {
  const st = x && x.st;
  if (!st || !showWordSets.length) return [];
  const rawLines = [];
  const fn = String((st.behaviorHints && st.behaviorHints.filename) || "").trim();
  if (fn.includes("/") || fn.includes("\\")) {
    const parts = fn.split(/[\\/]+/);
    parts.pop();
    for (const p of parts) if (p.trim()) rawLines.push(p.trim());
  }
  const desc = [st.title, st.description].filter((s) => typeof s === "string" && s.trim()).join("\n");
  if (desc) {
    for (const line of desc.split(/\r?\n/)) {
      const clean = line.trim().replace(/^[🎬📺]\uFE0F?\s*/u, "");
      if (!clean || _VERA_STATS_LINE.test(clean)) continue;
      for (const seg of clean.split(/[\\/]+/)) {
        const s = seg.trim();
        if (s && !_VERA_VIDEO_EXT.test(s)) rawLines.push(s);
      }
    }
  }
  const years = [];
  const seen = new Set();
  const packAfterYear = /^[\s._\-)\]]*(?:[-–—]\s*(?:19|20)?\d{2}[\s._\-)\]]*)?(?:s\d{1,2}\b|season\b|complete\b|2160p|1440p|1080[pi]|720p|480p|4k|uhd|web|blu|bd|hdtv|remux|nf\b|amzn\b|dsnp\b|atvp\b|hmax\b|book\b|$)/i;
  for (const line of rawLines) {
    for (const m of line.matchAll(/(?:^|[^a-z0-9])(19\d\d|20\d\d)(?=$|[^a-z0-9])/gi)) {
      const y = Number(m[1]);
      if (titleYears.has(y)) continue;
      const before = line.slice(0, m.index);
      const after = line.slice(m.index + m[0].length);
      if (!packAfterYear.test(after)) continue;
      const beforeWords = contentWordsFn(_veraNormText(before));
      if (!beforeWords.length) continue;
      // Require the words before the year to match one of the show's title word-sets cleanly
      // (at most 1 extra token such as "US"/"UK"/"TLA") so franchise mega-packs are never misread.
      const cleanMatch = showWordSets.some(([sw]) =>
        sw.every((w) => beforeWords.includes(w)) && beforeWords.length <= sw.length + 1);
      if (cleanMatch && !seen.has(y)) {
        seen.add(y);
        years.push(y);
      }
    }
  }
  return years;
}

// Collect all verified release years for a requested movie ID (catalog regional year + ISO released year +
// explicit/cached authoritative original release year). Never mixes in years from other film IDs.
export function veraAcceptedMovieYears(meta, state = null, video = null, opts = null, aliasAdapter = null) {
  const out = [];
  const seen = new Set();
  if (meta && typeof meta === "object") {
    _veraPushYear(out, seen, meta.releaseInfo || meta.year);
    if (meta.year && meta.releaseInfo) _veraPushYear(out, seen, meta.year);
    if (typeof meta.released === "string" && /^(?:19|20)\d\d\b/.test(meta.released.trim())) {
      _veraPushYear(out, seen, meta.released.trim().slice(0, 4));
    }
    _veraPushYear(out, seen, meta.originalYear);
    _veraPushYear(out, seen, meta.veraOriginalYear);
    _veraPushYear(out, seen, meta.veraYears);
  }
  if (state && typeof state === "object") {
    _veraPushYear(out, seen, state.veraOriginalYear);
    _veraPushYear(out, seen, state.veraYears);
  }
  if (video && typeof video === "object") {
    _veraPushYear(out, seen, video.originalYear);
    _veraPushYear(out, seen, video.veraOriginalYear);
    _veraPushYear(out, seen, video.veraYears);
  }
  if (opts && typeof opts === "object") {
    _veraPushYear(out, seen, opts.originalYear);
    _veraPushYear(out, seen, opts.releaseYears);
  }
  const imdbId = String((meta && meta.id) || (video && video.videoId) || "").split(":")[0];
  const adapter = aliasAdapter || _defaultAliasAdapter();
  if (/^tt\d+$/.test(imdbId) && adapter && typeof adapter.cachedFilmYear === "function") {
    try { _veraPushYear(out, seen, adapter.cachedFilmYear(imdbId)); } catch (_) { /* optional cache */ }
  }
  return out;
}

function _veraMovieFileOf(x) {
  const st = x && x.st;
  if (!st) return "";
  const fn = String((st.behaviorHints && st.behaviorHints.filename) || "").trim();
  const basename = fn.split(/[\\/]/).pop();
  if (basename && !_VERA_GENERIC_FILE.test(basename)) return basename;
  const raw = [st.title, st.description].filter((s) => typeof s === "string" && s.trim()).join("\n");
  if (!raw) return "";
  const lines = raw.split(/\r?\n/).map((l) => l.trim().replace(/^[🎬📺]\uFE0F?\s*/u, ""))
    .filter((l) => l && !_VERA_STATS_LINE.test(l));
  if (!lines.length) return "";
  const withExt = lines.find((l) => _VERA_VIDEO_EXT.test(l));
  return withExt || lines.slice(0, 2).join(" ");
}

function _veraTitleYears(meta) {
  const titleYears = new Set();
  if (meta && meta.name) {
    for (const m of String(meta.name).matchAll(/(?:^|[^a-z0-9])(19\d\d|20\d\d)(?=$|[^a-z0-9])/gi)) {
      titleYears.add(Number(m[1]));
    }
  }
  return titleYears;
}

function _veraExtractFileYears(file, titleYears) {
  const years = [];
  for (const m of String(file || "").matchAll(/(?:^|[^a-z0-9])(19\d\d|20\d\d)(?=$|[^a-z0-9])/gi)) {
    const y = Number(m[1]);
    if (!titleYears.has(y)) years.push(y);
  }
  return years;
}

// Fast check: whether any stream entry for a movie has a filename year outside acceptedYears ±1
// (signals a possible regional-vs-original year mismatch worth warming via TMDB/Catalog).
export function veraMovieHasYearMismatch(entries, meta, state = null, video = null, opts = null, aliasAdapter = null) {
  if (!meta || !Array.isArray(entries) || !entries.length) return false;
  const acceptedYears = veraAcceptedMovieYears(meta, state, video, opts, aliasAdapter);
  if (!acceptedYears.length) return false;
  const titleYears = _veraTitleYears(meta);
  for (const x of entries) {
    const file = _veraMovieFileOf(x);
    if (!file) continue;
    const years = _veraExtractFileYears(file, titleYears);
    if (years.length && !veraMovieYearAllowed(acceptedYears, years)) return true;
  }
  return false;
}

// The localized names a title's streams may use: the caller's copy, else (for an episode) the search module's saved ones
function _veraAliasesOf(meta, videoId, { given = null, isMovie = false, aliasAdapter = null } = {}) {
  const own = given || (meta.veraAliases && typeof meta.veraAliases === "object" ? meta.veraAliases : null);
  if (isMovie) {
    const shows = [own?.shows, meta.originalTitle, meta.original_title, meta.origTitle, meta.alternativeTitles].flatMap(_veraStrs);
    return { ...own, shows: [...new Set(shows)] };
  }
  if (own) return own;
  if (!meta.id || !videoId || !aliasAdapter || typeof aliasAdapter.cachedEpisodeAliases !== "function") return {};
  const ep = Array.isArray(meta.videos) ? meta.videos.find((v) => v && v.id === videoId) : null;
  return (ep && ep.season > 0 && aliasAdapter.cachedEpisodeAliases(meta.id, ep.season, meta.videos)) || {};
}

const _veraStrs = (a) => (Array.isArray(a) ? a : typeof a === "string" ? [a] : []).filter((t) => typeof t === "string" && t.trim());

// (AdultSafetySpec.lean Section 9, forEpisode) The title's own words, which are no marker in a file name: its names,
// and the wanted episode's own title, for that episode only and only on a title known to be clean ("MILF Island").
// One rule for the stream list and for the last check before Play.
function _veraTitleOwnNames(meta, { videoId = "", names = [], aliases = null, aliasAdapter = null } = {}) {
  const isMovie = meta.type === "movie";
  const known = _veraAliasesOf(meta, videoId, { given: aliases, isMovie, aliasAdapter: aliasAdapter || _defaultAliasAdapter() });
  const own = [meta.name, ...names, ..._veraStrs(known.shows)];
  if (!isMovie && videoId && Array.isArray(meta.videos) && veraAdultTitleClass(meta) === "clean") {
    const ep = meta.videos.find((v) => v && v.id === videoId);
    if (ep) own.push(ep.title || ep.name);
    const eps = known.episodes && typeof known.episodes === "object" ? known.episodes : {};
    if (ep && known.aligned !== false && Object.prototype.hasOwnProperty.call(eps, videoId)) own.push(..._veraStrs(eps[videoId]));
  }
  return own.filter((t) => typeof t === "string" && t.trim());
}

// Fold known split spellings in both the release and its title, so X.X.X still matches xXx.
function _veraMarkerWords(text) {
  return _veraNormText(text.replace(_VERA_INVISIBLE_RE, "")).replace(_VERA_SPLIT_MARKER_RE, (word) => word.replace(/ /g, ""));
}

function _veraTitleOwnNorm(meta, opts) {
  return _veraTitleOwnNames(meta, opts).map(_veraMarkerWords).join("");
}

// A redirect discovered by the native player gets the same title and episode exceptions as the picker.
export function veraAdultTitleOf(meta, videoId) {
  return meta ? _veraTitleOwnNames(meta, { videoId }).join("\n") : "";
}

// Drop streams whose name clearly contradicts the requested episode or movie from both picking and display,
// tagging kept streams' x.d with epTitled, multiEp, veraTitleFrag / veraFilmFrag.
export function veraOnlyThisEpisode(items, state, video, opts) {
  const allowAiEmpty = !!(opts && opts.allowAiEmpty);
  const aiAdapter = (opts && (opts.aiVerdictAdapter || opts.aiAdapter)) || _defaultAiAdapter();
  const aliasAdapter = (opts && opts.aliasAdapter) || null;
  const logFn = opts && opts.log;
  if (!Array.isArray(items) || !items.length) return;
  const ready = state?.metaItem?.content;
  const meta = ready?.type === "Ready" && ready.content || {};
  const isMovie = (video && video.type === "movie") || meta.type === "movie";
  const givenAliases = (meta.veraAliases && typeof meta.veraAliases === "object" && meta.veraAliases) ||
    (state?.veraAliases && typeof state.veraAliases === "object" && state.veraAliases) ||
    (video && video.aliases && typeof video.aliases === "object" && video.aliases) || null;
  const rawAliases = _veraAliasesOf(meta, video && video.videoId, { given: givenAliases, isMovie, aliasAdapter });
  const strs = _veraStrs;
  const aliasShows = strs(rawAliases.shows);
  const aliasEps = rawAliases.episodes && typeof rawAliases.episodes === "object" ? rawAliases.episodes : {};
  const epAliases = (id) => strs(Object.prototype.hasOwnProperty.call(aliasEps, id) ? aliasEps[id] : null);
  const norm = _veraNormText;
  const genericFile = _VERA_GENERIC_FILE;
  const videoExt = _VERA_VIDEO_EXT;
  const statsLine = _VERA_STATS_LINE;
  const fileOf = (x) => {
    const st = x && x.st;
    if (!st) return "";
    const fn = String((st.behaviorHints && st.behaviorHints.filename) || "").trim();
    const basename = fn.split(/[\\/]/).pop();
    if (basename && !genericFile.test(basename)) return basename;
    const raw = [st.title, st.description].filter((s) => typeof s === "string" && s.trim()).join("\n");
    if (!raw) return "";
    const lines = raw.split(/\r?\n/).map((l) => l.trim().replace(/^[🎬📺]\uFE0F?\s*/u, ""))
      .filter((l) => l && !statsLine.test(l));
    if (!lines.length) return "";
    const withExt = lines.find((l) => videoExt.test(l));
    return withExt || lines.slice(0, 2).join(" ");
  };
  const junkRe = _VERA_JUNK_RE;
  const want = !isMovie && Array.isArray(meta.videos) && video && video.videoId
    ? meta.videos.find((v) => v.id === video.videoId)
    : null;
  const name = (v) => (v && (v.title || v.name)) || "";
  const showNorm = norm(meta.name || "");
  const showNorms = [...new Set([showNorm, ...aliasShows.map(norm)])].filter((t) => t.trim());
  const wantNorm = want ? norm(name(want)) : "";
  const allowedNorm = showNorms.join("") + wantNorm + (want ? epAliases(want.id).map(norm).join("") : "");
  const hasJunk = (f) => [...f.matchAll(junkRe)].some((m) => !allowedNorm.includes(" " + m[0] + " "));
  const nameless = !String(meta.name || "").trim() && !aliasShows.length;
  const titleCut = _VERA_TITLE_CUT;
  const junkIn = (file) => {
    if (!nameless) return hasJunk(norm(file.replace(videoExt, " ")));
    const cut = titleCut.exec(_veraNoChannels(file));
    return cut ? hasJunk(norm(file.slice(cut.index).replace(videoExt, " "))) : false;
  };
  const titleIsAdult = veraAdultTitleMarked(meta);
  const titleIsVr = _VERA_VR_TITLE_RE.test(String(meta.name || ""));
  // A missing viewer, kids cap or disabled opt-in blocks even clean-looking files on adult titles.
  const blockTitle = titleIsAdult && !veraAdultOptIn();
  // (PickerSpec.lean Section 9, blockStream; AdultSafetySpec.lean) Porn or VR-180 on a title that isn't adult or VR
  // is never the title, whatever the viewer's 18+ switch says (veraStreamAdultMarked).
  const ownNorm = _veraTitleOwnNorm(isMovie && meta.type !== "movie" ? { ...meta, type: "movie" } : meta,
    { videoId: (video && video.videoId) || "", aliases: givenAliases, aliasAdapter });
  const adultOrVrIn = (x) => blockTitle || _veraAdultMarkerIn((x && x.st) || {}, { allowedNorm: ownNorm, titleIsAdult, titleIsVr });
  const total = items.length;
  const safe = items.filter((x) => !adultOrVrIn(x));
  const adultDropped = total - safe.length;
  if (adultDropped) items.splice(0, total, ...safe);
  if (!items.length || !ready?.content || ready.type !== "Ready") return;
  const movieEpTag = _VERA_MOVIE_EP_TAG;

  const identity = _veraResolveIdentity(meta, state, opts, aliasAdapter);
  const { namesakeYears, hasNamesake } = _veraNamesakeYears(identity);

  if (isMovie) {
    const acceptedYears = veraAcceptedMovieYears(meta, state, video, opts, aliasAdapter);
    const titleYears = _veraTitleYears(meta);
    const metaHasEpTag = movieEpTag.test(meta.name || "");
    const wrongMovie = (x) => {
      const file = fileOf(x);
      if (!file) return false;
      if (junkIn(file)) return true;
      if (!metaHasEpTag && movieEpTag.test(_veraNoChannels(file))) return true;
      if (acceptedYears.length) {
        const years = _veraExtractFileYears(file, titleYears);
        if (years.length && !veraMovieYearAllowed(acceptedYears, years)) return true;
      }
      return false;
    };
    const kept = items.filter((x) => !wrongMovie(x));
    const filmTag = _VERA_FILM_TAG;
    const filmStop = _VERA_FILM_STOP;
    const isContent = (w) => w.length >= 3 && /\p{L}/u.test(w) && !filmStop.has(w) && !allowedNorm.includes(" " + w + " ");
    const untilTag = (words) => {
      const out = [];
      for (const w of words) {
        if (filmTag.test(w) || /^\d+$/.test(w)) break;
        out.push(w);
      }
      return out;
    };
    // Where the film's name sits in a file name: its exact (or alias) name, else the part before a colon or dash
    // ("Star Wars" for "Star Wars: Episode IV - A New Hope"), else most of its words in a row of the name.
    const shortNorms = [...new Set([meta.name, ...aliasShows].flatMap((t) => {
      const s = String(t || "");
      const m = /^(.{3,}?)\s*(?::|\s[-–—]\s)/.exec(s);
      const bare = /^(?:the|a|an)\s+(.{4,})$/i.exec(s);
      return [...(m ? [norm(m[1])] : []), ...(bare ? [norm(bare[1])] : [])];
    }).filter((t) => t.trim().length >= 4))];
    const isContentTitle = (w) => w.length >= 3 && /\p{L}/u.test(w) && !filmStop.has(w);
    const titleWords = [...new Set(showNorms.flatMap((sn) => sn.trim().split(" ").filter(isContentTitle)))];
    const filmPlace = (f) => {
      let at = -1, len = 0;
      for (const sn of [...showNorms, ...shortNorms].map(_veraOnePart)) {
        const i = f.indexOf(sn);
        if (i >= 0 && (at < 0 || i < at)) { at = i; len = sn.length; }
      }
      if (at >= 0 || titleWords.length < 3) return { at, len };
      const words = f.trim().split(" ");
      const hits = words.map((w, i) => (titleWords.includes(w) ? i : -1)).filter((i) => i >= 0);
      if (new Set(hits.map((i) => words[i])).size < Math.ceil(titleWords.length * 0.6)) return { at: -1, len: 0 };
      const first = hits[0], last = hits[hits.length - 1];
      const start = (" " + words.slice(0, first).join(" ") + " ").length - 1;
      return { at: first ? start : 0, len: (" " + words.slice(first, last + 1).join(" ") + " ").length };
    };
    // (PickerSpec.lean filmOffTitle) With no year to say otherwise: words after the film's name that name another film of
    // its series ("Rocky.II", "Alien.Covenant"), or "The" before a name that has none ("The.Arrival")
    const isOwn = (w) => (_VERA_NUMBER_FORMS.find((forms) => forms.includes(w)) || [w]).some((form) => allowedNorm.includes(" " + form + " "));
    // The number a "part", "vol" or "chapter" at [i] gives, or 0
    const partAt = (words, i) => (_VERA_PART_WORD.test(words[i]) && /^\d{1,2}$/.test(words[i + 1]) ? Number(words[i + 1]) : 0);
    const ownParts = showNorms.flatMap((sn) => _veraOnePart(sn).trim().split(" ").map((_, i, words) => partAt(words, i))).filter(Boolean);
    // (PickerSpec.lean namesOtherPart) "Part 1" for a "Part 2": the first part said from the film's name on, with only
    // the film's own words ("Mockingjay"), numbers and a year before it. Whatever the year is: parts come out a year apart
    const otherPart = (words) => {
      const at = ownParts.length ? words.findIndex((w, i) => partAt(words, i) > 0 || !(isOwn(w) || _VERA_PART_WORD.test(w) || /^\d{1,4}$/.test(w))) : -1;
      const said = at >= 0 ? partAt(words, at) : 0;
      return said > 0 && !ownParts.includes(said);
    };
    const otherFilm = (file, head, after) => {
      if (head.length === 1 && head[0] === "the" && !allowedNorm.includes(" the ")) return true;
      const words = [];
      for (const w of after) { if (filmTag.test(w)) break; words.push(w); }
      const at = words.findIndex((w) => !isOwn(w) && !_VERA_PART_WORD.test(w));
      if (at >= 0 && _VERA_SEQUEL_NUM.test(words[at])) {
        const next = after[at + 1] || "";
        // (not "5.1", "10 bit" or "X.264"; nor a number the film's own words come after: "Mission.Impossible.6.Fallout")
        if (!/^(?:[012]|bit|26[45])$/.test(next) && !words.slice(at + 1).some((w) => isContentTitle(w) && isOwn(w))) return true;
      }
      const group = /(?:-\s*([\p{L}\p{N}]+)|\[([\p{L}\p{N}]+)\])$/u.exec(file.replace(videoExt, "").trim());
      const groupWord = group ? norm(group[1] || group[2]).trim() : "";
      return untilTag(after).some((w) => isContent(w) && !isOwn(w) && w !== "one" && w !== groupWord && !TRUSTED_GROUPS.has(w) &&
        !_VERA_PART_WORD.test(w) && !_VERA_FILM_EXTRA.test(w) && !_VERA_SINGLE_TAIL_IGNORE.has(w) && !_VERA_SINGLE_TAIL_SUFFIX.test(w));
    };
    // A release name for a film starts with the film's name (after a [group] tag or a site's name at most).
    // Words that come before it, or a name that never says it, mean the file may be something else.
    const filmPlacement = (x, file, hasMatchingYear) => {
      const f = _veraOnePart(norm(file.replace(videoExt, " ").replace(_VERA_SITE_TOKEN, " ")));
      const { at, len } = filmPlace(f);
      const st = (x && x.st) || {};
      const fn = String((st.behaviorHints && st.behaviorHints.filename) || "").trim().split(/[\\/]/).pop();
      const releaseName = (!!fn && !_VERA_GENERIC_FILE.test(fn)) || videoExt.test(file) ||
        (hasMatchingYear && /\b(?:\d{3,4}[pi]|[48]k|uhd|blu ?ray|webrip|web dl|x26[45]|hevc)\b/i.test(f));
      if (at < 0) {
        const lead = untilTag(f.trim().split(" ").filter(Boolean)).slice(0, 14);
        return { offTitle: !nameless, head: lead, tail: [] };
      }
      const head = f.slice(0, at).trim().split(" ").filter((w) => w && !filmTag.test(w) && !/^\d+$/.test(w));
      const headContent = head.filter(isContent).length;
      const after = f.slice(at + len).trim().split(" ").filter(Boolean);
      const tail = untilTag(after);
      const offTitle = !releaseName || headContent >= 2 || (headContent === 1 && !hasMatchingYear && tail.some(isContent)) ||
        otherPart(f.slice(at).trim().split(" ")) || (!hasMatchingYear && !headContent && otherFilm(file, head, after));
      return { offTitle, head, tail };
    };
    const filmFragOf = (place) => {
      const tailContent = place.tail.filter(isContent);
      const words = tailContent.length >= 2 && tailContent.join("").length >= 7 && !place.offTitle
        ? place.tail
        : place.offTitle ? [...place.head, ...place.tail].slice(0, 14) : [];
      const content = words.filter(isContent);
      if (content.length < 2 || content.join("").length < 7) return "";
      if (words.some((w) => w.length > 24) || veraTokenLike(words.join(" "))) return "";
      return words.join(" ");
    };
    const filmVerdict = aiAdapter && typeof aiAdapter.cachedFilmVerdict === "function" ? aiAdapter.cachedFilmVerdict.bind(aiAdapter) : null;
    const filmId = String(meta.id || (video && video.videoId) || "");
    const judgedFilms = kept.map((x) => {
      const file = fileOf(x);
      const fileYears = file ? _veraExtractFileYears(file, titleYears) : [];
      const hasMatchingYear = acceptedYears.length > 0 && fileYears.length > 0 && veraMovieYearAllowed(acceptedYears, fileYears);
      const place = file ? filmPlacement(x, file, hasMatchingYear) : null;
      // Validate the original text before folding can erase URL and credential separators.
      const candidate = place ? filmFragOf(place) : "";
      const frag = candidate && !veraRawFragUnsafe(file, aiAdapter) ? candidate : "";
      let aiBad = false;
      if (frag && filmVerdict && filmId) {
        try { aiBad = filmVerdict({ filmId, fragment: frag }) === "bad"; } catch (_) { aiBad = false; }
      }
      const offTitle = place ? place.offTitle : !nameless;
      if (x && x.d && typeof x.d === "object") {
        x.d.veraFilmFrag = frag;
        if (offTitle) x.d.offTitle = true;
        else delete x.d.offTitle;
        const yearConfirmed = veraYearConfirmsIdentity(acceptedYears, namesakeYears, fileYears);
        x.d.hasNamesake = hasNamesake;
        x.d.idConfirmed = hasNamesake && yearConfirmed;
      }
      return [x, aiBad, offTitle];
    });
    const notBad = judgedFilms.filter(([, bad]) => !bad).map(([x]) => x);
    // Even the last-resort fallback may never restore an unrelated release the checker rejected.
    const keep = notBad.length || allowAiEmpty ? notBad : judgedFilms.filter(([, , off]) => !off).map(([x]) => x);
    veraFilterTrace({ id: String((video && video.videoId) || meta.id || "").slice(0, 60), total, kept: keep.length,
      dropped: { film: items.length - kept.length, adult: adultDropped, aiBad: kept.length - keep.length },
      offTitle: judgedFilms.filter(([x]) => x && x.d && x.d.offTitle).length, unplaced: judgedFilms.filter(([x]) => x && x.d && x.d.veraFilmFrag).length }, logFn);
    if (keep.length < items.length) items.splice(0, items.length, ...keep);
    return;
  }

  if (!want || want.season == null || !(want.season >= 0) || !(want.episode > 0)) return;
  const season = Number(want.season), episode = Number(want.episode);
  const genericEp = _VERA_GENERIC_EP;
  const wide = (t) => (!_VERA_NORM_NON_ASCII.test(t) ? t.length : t.length + (t.match(_VERA_WIDE_RE) || []).length);
  const titled = (t) => {
    const tr = norm(t).trim();
    if (!tr || genericEp.test(tr)) return false;
    const words = tr.split(" ");
    const len = wide(tr);
    if (!(len >= 7 || (words.length >= 2 && len >= 6))) return false;
    return !showNorms.some((sn) => sn.includes(" " + tr + " "));
  };
  const titlesOf = (v, localized = true) => [...new Set([name(v), ...(localized ? epAliases(v.id) : [])].filter(titled).map(norm))];
  const aliasesAligned = rawAliases.aligned !== false;
  const wantNorms = titlesOf(want, aliasesAligned);
  const wantTitled = wantNorms.length > 0;
  const others = [...new Set(meta.videos
    .filter((v) => v && v.id !== want.id)
    .flatMap((v) => titlesOf(v, aliasesAligned))
    .filter((t) => !wantNorms.includes(t)))];
  const titledLoose = (t) => {
    const tr = norm(t).trim();
    return !!tr && !genericEp.test(tr) && wide(tr) >= 5 && !showNorms.some((sn) => sn.includes(" " + tr + " "));
  };
  const othersLoose = [...new Set(meta.videos
    .filter((v) => v && v.id !== want.id)
    .flatMap((v) => [name(v), ...(aliasesAligned ? epAliases(v.id) : [])].filter(titledLoose).map(norm))
    .filter((t) => !wantNorms.includes(t)))];

  const stop = new Set([
    "the", "a", "an", "of", "in", "on", "to", "for", "and", "or", "at", "by", "with", "from", "is", "it",
    "part", "pt", "ep", "episode", "vol", "v2", "v3", "pilot", "special", "ova", "oad", "ch", "chapter",
  ]);
  const contentWords = (normStr) => normStr.trim().split(" ").filter((w) => wide(w) >= 3 && /\p{L}/u.test(w) && !stop.has(w));
  const showWordSets = showNorms.map((sn) => [contentWords(sn), sn === showNorm]).filter(([w]) => w.length);
  const wantWords = [...new Set(wantNorms.flatMap(contentWords))];
  const foreignTag = /\b(?:german|ger|deutsch|french|fre|fra|truefrench|subfrench|vostfr|spanish|spa|esp|latino|castellano|italian|ita|polish|pol|pl|pldub|russian|rus|portuguese|por|dublado|dutch|nld|swedish|swe|norwegian|danish|finnish|turkish|arabic|czech|cze|hungarian|hun|romanian|greek|korean|kor|japanese|jpn|chinese|chi|thai|vietnamese|hindi)\b/i;
  const techCut = /(?:^|[\s._\-[\]()])(?:2160p|1440p|1080[pi]|720p|576p|480p|360p|4k|uhd|fhd|hd|sd|1920x1080|1280x720|blu-?ray|bd-?rip|br-?rip|web-?dl|web-?rip|web|hd-?tv|hd-?rip|tv-?rip|pdtv|dsr|satrip|dvd-?rip|remux|amzn|hmax|nf|dsnp|atvp|hulu|pcok|pmtp|max|stan|cr|funi|hidive|bbc|itv|hbo|sho|amc|starz|epix|peacock|paramount|netflix|disney|amazon|apple|x26[45]|h\.?26[45]|hevc|avc|av1|vp9|vc-?1|mpeg\d?|xvid|divx|10bit|8bit|(?:aac|ac3|eac3|ddp?|dts(?:-?hd)?|truehd|atmos|flac|opus|mp3|l?pcm)(?:\d(?:\.\d)?)?|[25678]\.[01]|[268]ch|multi|dual|dub|dubbed|sub|subs|subbed|eng|proper|repack|real|internal|extended|uncut|unrated|remastered|directors|final|complete|hybrid|imax|hdr10\+?|dovi|dolby|dv|sdr|(?:19|20)\d\d)(?=$|[\s._\-[\]()])|\[|\(|(?:\.(?:mkv|mp4|avi|m4v|mov|ts|m2ts|webm|wmv|flv|mpg|mpeg)$)/i;

  const regEps = Array.isArray(meta.videos)
    ? meta.videos.filter((v) => v && Number(v.season) > 0 && Number(v.episode) > 0)
      .sort((a, b) => Number(a.season) - Number(b.season) || Number(a.episode) - Number(b.episode))
    : [];
  const hasSeason = (s) => regEps.some((v) => Number(v.season) === s);
  const hasSeason1 = hasSeason(1);
  // (PickerSpec.lean wholeNumber) The episode's number in the whole show, or 0: the list has a hole before it, or holds
  // only the wanted episode (a player link whose title isn't loaded)
  const absEp = (() => {
    let count = 0, before = 0;
    for (let s = 1; s <= season; s++) {
      const nums = [...new Set(regEps.filter((v) => Number(v.season) === s).map((v) => Number(v.episode)))].filter((n) => s < season || n <= episode);
      if (!nums.length || (nums[0] !== 1 && nums[0] !== before + 1) || nums[nums.length - 1] - nums[0] + 1 !== nums.length) return 0;
      before = nums[nums.length - 1];
      count += nums.length;
    }
    return count;
  })();
  // (Kitsu keeps each season as its own title, whose files may go on counting through the whole show)
  const alone = absEp > 0 && regEps.every((v) => Number(v.season) === season && !v.veraMade);
  const seasonMax = regEps.reduce((n, v) => (Number(v.season) === season ? Math.max(n, Number(v.episode)) : n), 0);
  // (PickerSpec.lean tagCovers) "S21E1071", "S01E33" for S2E5: the episode's number in the whole show, where the season
  // named has no such episode. From 1000 on, whatever the season: "S22E1089" is One Piece's 1089th, in a catalog's one long
  // season too
  const absTag = (t) => !t.multi && ((absEp > 0 && t.e1 === absEp && (t.s1 === season || t.s1 === 1)) || (t.e1 >= 1000 && (t.e1 === absEp || t.e1 === episode))) &&
    !regEps.some((v) => Number(v.season) === t.s1 && Number(v.episode) === t.e1);

  const wholeTag = (t) => {
    const one = t.whole ? { ...t, e1: t.whole, e2: t.whole, multi: false } : null;
    return one && (regEps.some((v) => Number(v.season) === t.s1 && Number(v.episode) === t.whole) || absTag(one)) ? one : t;
  };
  const parseEpTags = (file) => veraEpTags(file).map(wholeTag).map((t) => ({
    start: t.start,
    end: t.end,
    s1: t.s1,
    e1: t.e1,
    multi: t.multi,
    covers: t.seasonless ? true : t.eps
      ? season === t.s1 && t.eps.includes(episode)
      : t.s2 !== t.s1
        ? (season === t.s1 && episode === t.e1) || (season === t.s2 && episode === t.e2)
        : (season === t.s1 && episode >= t.e1 && episode <= t.e2) || absTag(t),
  }));

  const verdictOf = aiAdapter && typeof aiAdapter.cachedStreamVerdict === "function" ? aiAdapter.cachedStreamVerdict.bind(aiAdapter) : null;
  let verdictCtx;
  const verdictContext = () => {
    if (verdictCtx !== undefined) return verdictCtx;
    verdictCtx = null;
    try {
      if (aiAdapter && typeof aiAdapter.streamCheckContext === "function") verdictCtx = aiAdapter.streamCheckContext(meta, want, rawAliases);
    } catch (_) { verdictCtx = null; }
    if (!verdictCtx) {
      verdictCtx = {
        episodeId: want.id, showTitle: meta.name || "", season, episode, episodeTitle: name(want),
        aliases: [...new Set([name(want), ...epAliases(want.id)].filter(Boolean))],
        otherTitles: [...new Set(meta.videos.filter((v) => v && v.id !== want.id && Number(v.season) === season).map(name).filter(Boolean))],
      };
    }
    if (verdictCtx.aliasSig == null) {
      try {
        const aliasSig = aiAdapter && typeof aiAdapter.streamCheckAliasSig === "function" ? aiAdapter.streamCheckAliasSig(verdictCtx.aliases, verdictCtx.otherTitles) : undefined;
        if (aliasSig != null) verdictCtx = { ...verdictCtx, aliasSig };
      } catch (_) { /* cachedStreamVerdict works it out itself */ }
    }
    return verdictCtx;
  };
  const titleStartsNum = (n) => new RegExp(`^\\s*0*${n}(?![0-9])`).test(String(meta.name || "")) || new RegExp(`^\\s*0*${n}(?![0-9])`).test(String(name(want) || ""));

  // The show's name where a file first writes it in full, longest first ("Station 19", "9-1-1")
  const showNameRe = showNorms.length ? new RegExp("(?<![\\p{L}\\p{N}])(?:" + [...showNorms].sort((a, b) => b.length - a.length)
    .map((sn) => sn.trim().split(" ").map((w) => (w === "and" ? "(?:and|&)" : w)).join("[^\\p{L}\\p{N}]+")).join("|") + ")(?![\\p{L}\\p{N}])", "iu") : null;
  const looseStem = (file) => _veraNoChannels(file).replace(videoExt, "").normalize("NFKD").replace(_VERA_NORM_MARKS, "").replace(_VERA_NORM_APOS_UNI, "").trim();
  // (the stem, and what of it was the show's name: a \u00a4 stands there)
  const withoutName = (file) => {
    const stem = looseStem(file), m = showNameRe && showNameRe.exec(stem);
    return m ? { stem: stem.slice(0, m.index) + "\u00a4" + stem.slice(m.index + m[0].length), named: m[0] } : { stem, named: "" };
  };

  // A name's episode number (or span of them) with no season, { n, to, joined, part, word }, or null (part: it's counted
  // from the start of a later part, "Part 2 - 02"; word: said by a word, "EP06"). A number in the show's or the
  // episode's own name, a year, or one that starts a title ("- 3 Brothers") isn't one. (PickerSpec.lean withoutName,
  // spanEnd, readNumber)
  const ownDigits = [...showNorms, ...wantNorms].join("").split(" ").filter((w) => /^\d+$/.test(w));
  const looseNumber = (file) => {
    const { stem, named } = withoutName(file);
    // (once the name is out, its own numbers count again: "Station 19 - 19"; another name's still don't)
    const inName = named ? norm(named) : "";
    const ownNumbers = ownDigits.filter((d) => !inName.includes(" " + d + " "));
    const isNumber = (d) => Number(d) > 0 && !/^(?:19|20)\d\d$/.test(d) && !ownNumbers.includes(String(Number(d))) && !ownNumbers.includes(d);
    const spanEnd = (m, rest) => {
      const last = Number(m[3] || 0), first = Number(m[1]);
      if (last <= first || /^(?:19|20)\d\d$/.test(m[3]) || (/^(?:2160|1080|720|576|540|480)$/.test(m[3]) && last > first + 100)) return 0;
      return !/\s/.test(m[2]) || /^\s*(?:$|[[(])/.test(rest) ? last : 0;
    };
    const laterPart = (at) => {
      const m = _VERA_LATER_PART.exec(stem.slice(0, at));
      const nth = m && m.slice(1).find(Boolean);
      return !!nth && !/^(?:0?1|i|one)$/i.test(nth) && !allowedNorm.includes(norm(m[0]));
    };
    const said = (m, word) => ({ n: Number(m[1]), to: spanEnd(m, stem.slice(m.index + m[0].length)), joined: false, part: laterPart(m.index), word });
    const words = [...stem.matchAll(_VERA_NUM_WORD)].filter((m) => isNumber(m[1]));
    const clear = words.find((m) => !_VERA_NUM_BARE_E.test(m[0]));
    if (clear) return said(clear, true);
    const dashes = [...stem.matchAll(_VERA_NUM_DASH)];
    const dashed = dashes.find((m) => {
      if (!isNumber(m[1])) return false;
      const rest = stem.slice(m.index + m[0].length);
      // ("- 5.1": sound channels)
      if (/^[1-7]$/.test(m[1]) && /^\.[012](?!\d)/.test(rest)) return false;
      // ("- 2.03 -": season and episode)
      if (/^\d{1,2}$/.test(m[1]) && /^\.\d\d(?![\p{L}\p{N}])/u.test(rest)) return false;
      const after = _VERA_EP_TITLE_AFTER.exec(rest);
      return !(after && !/^0\d/.test(m[1]) && !_VERA_EP_TECH_WORD.test(after[1]) && !m[3]);
    });
    if (words.length && !dashes.some((m) => m.index < words[0].index)) return said(words[0], false);
    if (dashed) return said(dashed, false);
    const joined = _VERA_NUM_JOINED.exec(stem);
    return joined && isNumber(joined[1]) ? { n: Number(joined[1]), to: 0, joined: true, part: false, word: false } : null;
  };
  // The seasons a name with no episode tag says, or null
  const looseSeasons = (file) => {
    // ("S03P2", "S2B": season and part)
    const m = _VERA_SEASON_ONLY.exec(file.replace(videoExt, " ").replace(/((?:^|[^a-z0-9])s\d{1,2})(?=(?:p\d|[a-d])(?![a-z0-9]))/i, "$1 "));
    if (!m || allowedNorm.includes(norm(m[0]))) return null;
    const a = Number(m[1] || m[3] || m[5] || m[6]), b = Number(m[2] || m[4] || a);
    return b >= a && b - a <= 60 ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : null;
  };
  // Whether a listed file carries this episode's number in the whole show as counted here; when none does, the addons
  // may count otherwise (specials, double episodes), and a number past the season's last proves nothing
  let absSeen;
  const isAbsSeen = () => {
    if (absSeen === undefined) {
      absSeen = items.some((x) => {
        const file = fileOf(x);
        const tags = veraEpTags(file);
        const num = tags.length ? null : looseNumber(file);
        return tags.some((t) => t.e1 === absEp) || !!(num && num.n === absEp && !num.to);
      });
    }
    return absSeen;
  };
  // ("103" is episode 3 of season 1 where the show has it)
  const isTogether = (n) => seasonMax < 100 && Math.floor(n / 100) === season && n % 100 >= 1 && n % 100 <= seasonMax;
  const unsure = (n) => n > seasonMax && ((season > 1 && !(absEp > 0 && isAbsSeen())) || (alone && !isTogether(n)));
  // (PickerSpec.lean classifyNumber, classifySeasonPack) What a name with no episode tag says: "drop", "multi" or ""
  const looseVerdict = (file) => {
    const seasons = looseSeasons(file);
    const num = looseNumber(file);
    const other = !!seasons && !seasons.includes(season) && seasons.every(hasSeason);
    if (!num || (num.joined && seasons)) return !seasons ? "" : other && season > 0 ? "drop" : "multi";
    if (season === 0) return num.to ? "multi" : "";
    // (its number in the whole show, unless the name says another season that has that episode: "S2 - 05" isn't S1E5)
    const whole = absEp > 0 && !(other && regEps.some((v) => seasons.includes(Number(v.season)) && Number(v.episode) === absEp)) ? absEp : 0;
    if (num.to) {
      const inside = (n) => n > 0 && n >= num.n && n <= num.to;
      if (inside(whole) || (!other && inside(episode)) || (!other && num.part && num.n < episode)) return "multi";
      return !other && unsure(num.to) ? "multi" : "drop";
    }
    const together = num.n >= 100 && num.n > seasonMax && num.n === season * 100 + episode;
    if (num.n === whole || (!other && (num.n === episode || together)) || (!other && num.part && num.n < episode)) return "";
    // (three digits before the quality are an episode only when the show has it)
    if (num.joined) return regEps.some((v) => Number(v.season) * 100 + Number(v.episode) === num.n) ? "drop" : "";
    if (!hasSeason1) return num.n < episode ? "drop" : "";
    return other || !unsure(num.n) ? "drop" : "";
  };

  const seriesYearInfo = veraSeriesYears(meta, want, identity);
  const titleYears = _veraTitleYears(meta);
  const judge = (x) => {
    const ok = { drop: false, epTitled: false, multiEp: false, yearConfirmed: false, frag: "" };
    const file = fileOf(x);
    if (!file) return ok;
    const f = norm(file.replace(videoExt, " "));
    if (junkIn(file)) return { drop: true, why: "junk" };

    const tags = parseEpTags(file);
    let covering = null;
    if (tags.length) {
      covering = tags.find((t) => t.covers) || null;
      if (!covering && !tags.every((t) => t.e1 >= 1000 && unsure(t.e1))) return { drop: true, why: "ep" };
    }
    let multi = !!(covering && (covering.multi || veraSeparateEps(tags)));

    const wantHit = wantTitled ? wantNorms.filter((w) => f.includes(w)) : [];
    const hasWantTitle = wantHit.length > 0;
    const matchedOthers = others.filter((t) => f.includes(t));
    if (matchedOthers.length) {
      if (!hasWantTitle && !multi) return { drop: true, why: "title" };
      if (!multi && hasWantTitle && matchedOthers.some((t) => wantHit.some((w) => t.includes(w)))) return { drop: true, why: "title" };
    }

    // Series release-year disambiguation (PickerSpec.lean §8): inspect show-year prefix before SxxEyy,
    // falling back to clean single-show torrent pack lines when the basename itself omits a year.
    const prefixYears = covering ? _veraExtractFileYears(file.slice(0, covering.start), titleYears) : [];
    const packYears = !prefixYears.length ? _veraSeriesPackYears(x, showWordSets, titleYears, contentWords) : [];
    const seriesFileYears = prefixYears.length ? prefixYears : packYears;
    if (seriesFileYears.length && seriesYearInfo.acceptedYears.length) {
      if (!veraSeriesYearAllowed(
        hasWantTitle,
        seriesYearInfo.acceptedYears,
        seriesYearInfo.namesakeYears,
        seriesFileYears,
        seriesYearInfo.runStart,
        seriesYearInfo.runEnd,
      )) {
        return { drop: true, why: "year" };
      }
    }
    ok.yearConfirmed = veraYearConfirmsIdentity(
      seriesYearInfo.startYears,
      seriesYearInfo.namesakeYears,
      seriesFileYears,
    );

    if (!tags.length && !hasWantTitle) {
      const { stem } = withoutName(file);
      const bare = /^(\d{1,3})(?:\s*[-–—&+]\s*(\d{1,3}))?(?=$|[\s._\-\[(])/.exec(stem);
      if (bare && !/^\d{3,4}[pi]\b/i.test(stem)) {
        const a = Number(bare[1]), b = bare[2] != null ? Number(bare[2]) : null;
        if (a > 0 && !titleStartsNum(a)) {
          if (b != null) {
            if (a === season && b === episode) { /* SS-EE single */ }
            else if (a < b && b - a <= 25 && ((episode >= a && episode <= b) || (absEp > 0 && absEp >= a && absEp <= b))) {
              multi = true;
            } else if (stem === bare[0] || !/[a-z]{3}|\u00a4/i.test(stem.slice(bare[0].length))) {
              return { drop: true, why: "ep" };
            }
          } else if (stem === bare[0] && a !== episode && !(absEp > 0 && a === absEp) && (hasSeason1 || a < episode)) {
            return { drop: true, why: "ep" };
          }
        }
      }
      // (a number the file starts with, before or without the show's name, is left to the rule above unless a word says
      // the episode)
      const said = bare ? looseNumber(file) : null;
      const loose = !bare || (said && said.word) ? looseVerdict(file) : "";
      if (loose === "drop") return { drop: true, why: "ep" };
      if (loose === "multi") multi = true;
    }
    if (hasWantTitle && othersLoose.some((t) => f.includes(t) && wantHit.every((w) => !w.includes(t) && !t.includes(w)))) multi = true;
    ok.epTitled = hasWantTitle;
    ok.multiEp = multi;

    if (covering && !multi && wantTitled && !hasWantTitle && !matchedOthers.length && wantWords.length && showWordSets.length) {
      const preWords = contentWords(norm(file.slice(0, covering.start)));
      const shown = showWordSets.find(([w]) => w.every((sw) => preWords.includes(sw)));
      if (shown) {
        const tail = file.slice(covering.end).replace(/^[\s._\-:]+/, "");
        const cut = techCut.exec(tail);
        const epSlice = cut ? tail.slice(0, cut.index) : tail;
        const tailWords = contentWords(norm(epSlice));
        const tailChars = tailWords.reduce((sum, w) => sum + wide(w), 0);
        const isMultiWord = tailWords.length >= 2 && tailChars >= 7;
        // Never misread a trailing release group right after SxxEyy (`Show.S01E02-GalaxyTV.mkv`) as an episode title.
        const isTrailingGroup = /^-/.test(file.slice(covering.end)) && !!cut && _VERA_VIDEO_EXT.test(tail.slice(cut.index));
        let isCleanSingleWord = false;
        if (!isMultiWord && !isTrailingGroup && tailWords.length === 1 && !/\d/.test(epSlice)) {
          const w = tailWords[0];
          const rawTok = epSlice.replace(/^[._\-\s:]+|[._\-\s:]+$/g, "");
          const isShortAllCaps = rawTok.length <= 4 && rawTok === rawTok.toUpperCase() && rawTok !== rawTok.toLowerCase();
          const minSingleLen = seriesYearInfo.hasNamesake ? 4 : 6;
          isCleanSingleWord = wide(w) >= minSingleLen && !isShortAllCaps &&
            !_VERA_SINGLE_TAIL_IGNORE.has(w) && !_VERA_SINGLE_TAIL_SUFFIX.test(w) &&
            !TRUSTED_GROUPS.has(w) && !foreignTag.test(" " + w + " ");
        }
        if (isMultiWord || isCleanSingleWord) {
          const overlaps = tailWords.some((tw) => wantWords.some((ww) => tw === ww || (tw.length >= 4 && ww.length >= 4 && (tw.startsWith(ww) || ww.startsWith(tw)))));
          if (!overlaps) {
            // Hard-drop only on multi-word mismatches; single-word fragments emit veraTitleFrag for AI Stream
            // Check while namesake collisions are already demoted by the idConfirmed stage (zero release-tag false drops).
            if (shown[1] && !foreignTag.test(f) && isMultiWord) return { drop: true, why: "title" };
            const epNfkc = epSlice.normalize("NFKC");
            const rawUnsafe = veraRawFragUnsafe(epSlice, aiAdapter) || /:\/\/|www\.|magnet:|[\\/]|@|=|\b(?:api[\s._-]?key|access[\s._-]?key|secret[\s._-]?key|auth[\s._-]?token|client[\s._-]?secret|private[\s._-]?key|apikey|passwd|jwt|bearer|basic)\b|\b(?:sk-[a-z0-9_-]{8,}|eyJ[a-z0-9_-]{8,})\b|\b(?:token|secret|password|pwd|auth|session|cookie|cred(?:ential)?s?)[._:=-]+[a-z0-9._-]{3,}/i.test(epNfkc)
              || /[A-Za-z0-9+/=_-]{24,}/.test(epNfkc) || veraTokenLike(epNfkc) || /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/.test(epNfkc)
              || /\b(?:sk|pk|rk|ghp|gho|ghs|ghu|glpat|xox[baprs])[-_][A-Za-z0-9_-]{10,}/.test(epNfkc);
            ok.frag = rawUnsafe ? "" : epSlice.replace(/[._]+/g, " ").replace(/\s+/g, " ").replace(/[\s\-–—:]+$/, "").trim();
          }
        }
      }
    }
    if (ok.frag && verdictOf) {
      let v = "";
      try {
        v = verdictOf({
          ...verdictContext(), fragment: ok.frag,
          videoId: want.id, frag: ok.frag, file, show: meta.name || "", title: name(want),
        });
      } catch (_) { v = ""; }
      if (v === "bad") return { ...ok, aiBad: true };
    }
    return ok;
  };
  const judged = [];
  const dropped = { ep: 0, title: 0, year: 0, junk: 0, adult: adultDropped, aiBad: 0 };
  for (const x of items) {
    const j = judge(x);
    if (!j.drop) judged.push([x, j]);
    else dropped[j.why || "title"]++;
  }
  const nonAiBad = judged.filter(([, j]) => !j.aiBad);
  const chosen = nonAiBad.length || allowAiEmpty ? nonAiBad : judged;
  const keep = chosen.map(([x, j]) => {
    if (x && x.d && typeof x.d === "object") {
      x.d.epTitled = !!j.epTitled;
      x.d.multiEp = !!j.multiEp;
      x.d.yearConfirmed = !!j.yearConfirmed;
      x.d.hasNamesake = seriesYearInfo.hasNamesake;
      x.d.idConfirmed = seriesYearInfo.hasNamesake && (!!j.epTitled || !!j.yearConfirmed);
      x.d.veraTitleFrag = j.frag || "";
    }
    return x;
  });
  dropped.aiBad = judged.length - chosen.length;
  veraFilterTrace({
    id: String(want.id || "").slice(0, 60), total, kept: keep.length, dropped,
    epTitled: chosen.filter(([, j]) => j.epTitled).length, multiEp: chosen.filter(([, j]) => j.multiEp).length,
    frags: chosen.filter(([, j]) => j.frag).length, aliases: aliasesAligned ? "aligned" : "unaligned",
  }, logFn);
  if (keep.length < items.length) items.splice(0, items.length, ...keep);
}

// (P0-A #1, #14) Check folders too, including external player destinations. Strip the authority, query and
// fragment before decoding. Paths can also contain private data: never log this text or send it to AI.
export function veraAdultStreamText(st) {
  if (!st || typeof st !== "object") return "";
  const urlPath = (u) => {
    if (typeof u !== "string" || !u) return "";
    return u.trim().split(/[?#]/, 1)[0].replace(/\\/g, "/").replace(/^(?:[a-z][a-z0-9+.-]*:)?\/\/[^/]*/i, "");
  };
  const ext = st.deepLinks?.externalPlayer;
  const paths = [st.url, st.externalUrl, ext?.web, ext?.href, ext?.download, ext?.streaming, ext?.playlist,
    st.rarUrls, st.zipUrls, st["7zipUrls"], st.tgzUrls, st.tarUrls, st.nzbUrls, st.nzbUrl].flat().map(urlPath);
  const decode = (s) => veraPercentDecoded(veraPercentDecoded(s).normalize("NFKC")).normalize("NFKC");
  // A compact mixed ID in an intermediate folder can contain accidental digit-bounded words.
  // Never discard the file itself, a literal marker folder, a resolution or a year.
  const folder = (s, i, parts) => i < parts.length - 1 && _VERA_MIXED_FOLDER_RE.test(s) && !_VERA_RELEASE_RE.test(s)
    ? s.replace(_VERA_TOKEN_RE, (match, digit, at) => /[a-z]/i.test(s.slice(0, at)) ? digit + " " : match) : s;
  const names = paths.map((s) => decode(s).replace(/\\/g, "/").split("/").filter(Boolean).map(folder).join("/"));
  // A subtitle credit naming the band is not a description of the video. Keep checking every other line.
  const description = typeof st.description === "string"
    ? decode(st.description).replace(/^[ \t]*pussy[ ._-]+riot[ ._-]+(?:fan[ ._-]*)?sub(?:title)?s?(?:[ ._-]+(?:group|team))?[ \t]*$/gim, "") : "";
  return [st.behaviorHints?.filename, st.name, st.title, ext?.fileName, st.fileMustInclude, st.behaviorHints?.fileMustInclude].flat()
    .filter((s) => typeof s === "string" && s.trim()).map(decode).concat(names, description).join("\n").trim();
}

// The words looked for in the whole text at once: a marker can be split over two lines or folders
function _veraMarkersOf(st) {
  const text = veraAdultStreamText(st).replace(_VERA_INVISIBLE_RE, "");
  if (!text) return { vr: [], words: [] };
  const vr = text.split(/\r?\n|[\\/]/).map((l) => _VERA_VR_STREAM_RE.exec(l.replace(_VERA_VIDEO_EXT, " "))?.[0]).filter(Boolean);
  return { vr, words: [..._veraMarkerWords(text.replace(_VERA_VIDEO_EXT, " ")).matchAll(_VERA_ADULT_STREAM_RE)].map((m) => m[0]) };
}

// Each marker in a stream's names and folders, once, whatever its title: as another stream's name they say the same of any
// title (WatchDiarySpec.lean section 17). An addon's own 18+ mark isn't one of them.
export function veraAdultMarkers(st) {
  const { vr, words } = _veraMarkersOf(st);
  return [...new Set([...vr, ...words].map((one) => one.trim().toLowerCase()))];
}

function _veraAdultMarkerIn(st, { allowedNorm = "", titleIsAdult = false, titleIsVr = false } = {}) {
  if (!titleIsAdult && veraAdultTitleMarked(st)) return true;
  const { vr, words } = _veraMarkersOf(st);
  if (!titleIsVr && vr.length) return true;
  return !titleIsAdult && words.some((word) => !allowedNorm.includes(" " + word.toLowerCase() + " "));
}

// (P0-A) Whether a stream carries a porn or VR-180 marker that isn't its title's own (the title's name and aliases
// are exceptions: xXx, Stepmom; and with { videoId }, that episode's title). meta may be null: then nothing is the
// title's own.
export function veraStreamAdultMarked(st, meta = null, opts = null) {
  const m = meta && typeof meta === "object" ? meta : {};
  return _veraAdultMarkerIn(st, {
    allowedNorm: _veraTitleOwnNorm(m, { videoId: (opts && opts.videoId) || "", names: _veraStrs(opts && opts.aliases), aliasAdapter: opts && opts.aliasAdapter }),
    titleIsAdult: veraAdultTitleMarked(m),
    titleIsVr: _VERA_VR_TITLE_RE.test(String(m.name || "")),
  });
}

// (P0-A, AdultSafetySpec.lean verdict) One stream for one title, under the viewer's setting now: "allow" | "deny" |
// "unavailable". allowAdult defaults to the current viewer's opt-in.
export function veraStreamAdultVerdict(st, meta = null, opts = null) {
  const allowAdult = opts && typeof opts.allowAdult === "boolean" ? opts.allowAdult : veraAdultOptIn();
  return veraAdultVerdict({ allowAdult, title: veraAdultTitleClass(meta), marked: veraStreamAdultMarked(st, meta, opts) });
}

// (P0-A) The title details a Stremio state holds once Ready, else null (Loading, Err, nothing)
export function veraReadyMeta(state) {
  const c = state && state.metaItem && state.metaItem.content;
  return c && c.type === "Ready" && c.content && typeof c.content === "object" && !Array.isArray(c.content) ? c.content : null;
}

// Keep off-title streams out of automatic retries and stand-ins.
export function veraNamedPool(list) {
  return list.filter((x) => !x?.d?.offTitle);
}

// (P0-A #8, #12) A listed item as it would play now: the shared verdict under the viewer's setting now, not the
// one it was listed under
export function veraItemAdultVerdict(item, meta, opts = null) {
  if (!item || !item.st || typeof item.st !== "object") return "deny";
  return veraStreamAdultVerdict(item.st, meta, opts);
}

// (P0-A) A player link's route: "#/player/<stream>/<transport>/<meta transport>/<type>/<metaId>/<videoId>"
export function veraPlayerLinkRoute(link) {
  const raw = String(link || "");
  const at = raw.indexOf("#");
  const parts = (at >= 0 ? raw.slice(at) : raw).split("?")[0].split("/");
  const dec = (p) => { try { return decodeURIComponent(p || ""); } catch (_) { return p || ""; } };
  if (parts[1] !== "player" || !parts[2]) return null;
  return { stream: parts[2], transport: dec(parts[3]), type: dec(parts[5]), metaId: dec(parts[6]), videoId: dec(parts[7]) };
}

// (P0-A) The stream a player link carries (base64 of deflated JSON), or null when it can't be read
export async function veraPlayerLinkStream(link) {
  const route = veraPlayerLinkRoute(link);
  if (!route) return null;
  try {
    const bytes = Uint8Array.from(atob(decodeURIComponent(route.stream)), (ch) => ch.charCodeAt(0));
    const st = JSON.parse(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"))).text());
    return st && typeof st === "object" && !Array.isArray(st) ? st : null;
  } catch (_) {
    return null;
  }
}

// (P0-A #3, #6) A title's details for the adult check when no page holds them: the open page's when it's this title,
// else the addons' (downloads.meta). null, or a nameless stub, when the lookup fails: an unknown title, never a clean one.
export async function veraAdultTitleLookup(type, metaId) {
  if (!metaId) return null;
  try {
    if (typeof core === "function") {
      const s = await core().getState("meta_details").catch(() => null);
      const m = veraReadyMeta(s);
      if (m && m.id === metaId) return m;
    }
    if (typeof downloads !== "undefined" && downloads && typeof downloads.meta === "function") {
      const r = await downloads.meta(type || "movie", metaId);
      return r && r.meta && typeof r.meta === "object" ? r.meta : null;
    }
  } catch (_) { /* (an unknown title: the verdict below never allows it with 18+ off) */ }
  return null;
}

// (P0-A #6, #8, #12, AdultSafetySpec playAnswer) One player link checked now: its own stream against its title.
// meta: the caller's copy of the title (used only when it's the link's title); else, when the verdict needs it, the
// title is looked up. An unreadable link is "unavailable". { verdict, st, meta }
// The viewer's 18+ setting is read as each verdict is given, after what was waited for (AdultSafetySpec Section 11).
export async function veraPlayerLinkVerdict(link, { meta = null, lookup = veraAdultTitleLookup, allowAdult, destinations = [] } = {}) {
  const allow = () => allowAdult !== false && veraAdultOptIn(); // (false: as with 18+ off)
  const route = veraPlayerLinkRoute(link);
  const st = route ? await veraPlayerLinkStream(link) : null;
  if (!st) return { verdict: "unavailable", st: null, meta: null };
  let m = meta && typeof meta === "object" && (!route.metaId || !meta.id || meta.id === route.metaId) ? meta : null;
  // A direct player route keeps the transport URL but loses the manifest. Read the installed source again.
  if (route.transport && typeof core === "function") {
    const ctx = await core().getState("ctx").catch(() => null);
    if (!ctx && /^https?:/i.test(route.transport)) return { verdict: "unavailable", st, meta: m };
    const sources = ctx?.profile?.addons;
    if (Array.isArray(sources) && sources.some((a) => a?.transportUrl === route.transport && veraAdultTitleMarked(a.manifest))) {
      st.adult = true;
    }
  }
  const videoId = route.videoId;
  const check = () => {
    const opts = { allowAdult: allow(), videoId };
    if (!opts.allowAdult && st.behaviorHints?.veraStoredAdult === true) return "deny";
    const original = veraStreamAdultVerdict(st, m, opts);
    if (original !== "allow") return original;
    for (const url of destinations) {
      const target = veraStreamAdultVerdict({ url }, m, opts);
      if (target !== "allow") return target;
    }
    return "allow";
  };
  let verdict = check();
  // (a marker may be the title's own word: looked up before a refusal too. AdultSafetySpec lookedUp)
  if (verdict !== "allow" && !m && typeof lookup === "function") {
    m = await Promise.resolve().then(() => lookup(route.type, route.metaId)).catch(() => null);
    verdict = check();
  }
  veraAdultPass(link, verdict, true);
  return { verdict, st, meta: m };
}

// (Track 1 / L1) Whether one stream (a resumed one, decoded from "#/player/...") belongs to [videoId]
export function veraStreamMatchesVideo(st, videoId, meta = null, routeType = "", opts = null) {
  if (!st || typeof st !== "object") return false;
  const id = String(videoId || "");
  const se = /^(tt\d+|tmdb:\d+):(\d{1,4}):(\d{1,4})$/.exec(id);
  const hasMeta = !!(meta && typeof meta === "object");
  const film = !se && (routeType === "movie" || /^tt\d+$/.test(id));
  const type = hasMeta && meta.type ? meta.type : se ? "series" : film ? "movie" : "";
  let m = hasMeta ? meta : { type };
  if (type !== "movie") {
    const videos = m && Array.isArray(m.videos) ? m.videos : [];
    if (!videos.some((v) => v && v.id === id)) {
      if (se) m = { ...(m || {}), type, videos: [...videos, { id, season: Number(se[2]), episode: Number(se[3]), veraMade: true }] };
    }
  }
  const items = [{ st }];
  veraOnlyThisEpisode(items, { metaItem: { content: { type: "Ready", content: m } } }, { videoId: id, type }, { ...(opts || {}), allowAiEmpty: true });
  return items.length === 1;
}

// (P0-A #14) The links a desktop row of one stream can carry: its player route ("/player/..."), and for an external
// stream its own link and the external player's
function _veraRowLinks(st) {
  const dl = st && st.deepLinks;
  const ext = dl && dl.externalPlayer;
  const out = [];
  if (dl && typeof dl.player === "string" && dl.player) out.push(dl.player.replace(/^[^#]*#/, ""));
  for (const u of [st && st.externalUrl, ext && ext.web, ext && ext.href]) if (typeof u === "string" && u) out.push(u);
  return out;
}

// (P0-A #13, #14) The desktop list's rows checked against the page's state: wrong (no listing of the link is this
// episode's: out of the list) and ok (a listing of it is this episode's and allowed for this viewer now). A row in
// neither isn't checked yet (its title's details not loaded, or it arrived after this check): never Best match,
// never offered. External rows are checked like the rest, by their labels and destinations.
export function veraStreamRowCheck(state, opts = null) {
  const adult = veraAdultOptIn();
  const selected = state?.selected;
  const videoId = selected?.streamPath?.id;
  const type = selected?.metaPath?.type;
  const items = (state?.streams || []).flatMap((group) =>
    group?.content?.type === "Ready" && Array.isArray(group.content.content)
      ? group.content.content.filter((st) => st && typeof st === "object" && !st.ytId && _veraRowLinks(st).length).map((st) => ({ st: veraAdultTitleMarked(group.addon?.manifest) ? { ...st, adult: true } : st }))
      : []);
  const kept = items.slice();
  veraOnlyThisEpisode(kept, state, { videoId, type }, opts);
  const meta = veraReadyMeta(state);
  const safe = new Set(kept.flatMap(({ st }) => _veraRowLinks(st)));
  const wrong = new Set(items.flatMap(({ st }) => _veraRowLinks(st)).filter((href) => !safe.has(href)));
  // A desktop anchor identifies only the destination. A flagged listing must veto it even when another
  // listing of the same link has a clean label. Include the rows already dropped by the episode filter.
  for (const { st } of items) {
    if (veraStreamAdultVerdict(st, meta, { videoId }) !== "allow") {
      for (const href of _veraRowLinks(st)) wrong.add(href);
    }
  }
  return { wrong, ok: new Set([...safe].filter((href) => !wrong.has(href))), current: () => adult === veraAdultOptIn() };
}

export function veraWrongStreamLinks(state, opts = null) {
  return veraStreamRowCheck(state, opts).wrong;
}

// Canonical stream normalizer shared by Phone Play, TV Play, TV stream list, and Play Next.
export function veraNormalizeStreams(rawEntries, {
  state = null, meta = null, video = null, type = "", videoId = "",
  keepHidden = true, onlyThisEpisode = true, requirePlayerLink = false,
  describeStream: describeFn = null,
  streamHints: hintsFn = null,
  runtimeSec: runtimeFn = null,
  streamRules: rulesObj = null,
  aliasAdapter = null,
  aiVerdictAdapter = null,
  log: logFn = null,
} = {}) {
  const rtFn = typeof runtimeFn === "function" ? runtimeFn : veraRuntimeSec;
  const descFn = typeof describeFn === "function" ? describeFn : (typeof describeStream === "function" ? describeStream : null);
  const hintFn = typeof hintsFn === "function"
    ? hintsFn
    : (st) => (typeof watchParty !== "undefined" && watchParty && typeof watchParty.streamHints === "function"
        ? watchParty.streamHints(st)
        : { infoHash: st.infoHash || null, filename: (st.behaviorHints && st.behaviorHints.filename) || null, bingeGroup: (st.behaviorHints && st.behaviorHints.bingeGroup) || null });
  const rules = rulesObj || veraStreamRules;
  const rt = typeof rtFn === "function" ? rtFn(meta, video, type) : {};
  const items = [];
  for (const entry of rawEntries || []) {
    const st = entry && entry.st;
    if (!st || typeof st !== "object" || st.ytId) continue;
    if (requirePlayerLink) {
      if (!(st.deepLinks && st.deepLinks.player) || !(st.url || st.infoHash || !st.externalUrl)) continue;
    } else {
      if (st.externalUrl || !((typeof st.url === "string" && /^https?:/.test(st.url)) || typeof st.infoHash === "string")) continue;
    }
    const addonObj = entry.addon;
    const addon = typeof addonObj === "string" ? addonObj : (addonObj && addonObj.manifest && addonObj.manifest.name) || "";
    const transportUrl = entry.transportUrl || (addonObj && addonObj.transportUrl) || "";
    const addonKey = entry.addonKey != null && entry.addonKey !== "" ? String(entry.addonKey) : transportUrl;
    items.push({
      st: veraAdultTitleMarked(entry.providerManifest || addonObj?.manifest) ? { ...st, adult: true } : st,
      addon,
      ...(transportUrl ? { transportUrl } : {}),
      ...(addonKey ? { addonKey } : {}),
      torrent: !!st.infoHash && !st.url,
      hint: hintFn(st),
      d: descFn ? descFn(String(st.name || ""), `${st.name || ""}\n${st.description || st.title || ""}`, { filename: st.behaviorHints && st.behaviorHints.filename, ...rt }) : {},
    });
  }
  if (keepHidden && rules && typeof rules.keep === "function") rules.keep(items, true);
  const epState = state?.metaItem?.content?.type === "Ready" || !meta ? state : { ...state, metaItem: { content: { type: "Ready", content: meta } } };
  if (onlyThisEpisode) {
    let aliases = meta && meta.veraAliases && typeof meta.veraAliases === "object" ? meta.veraAliases : null;
    const effAliasAdapter = aliasAdapter || _defaultAliasAdapter();
    const aliasMetaId = (meta && meta.id) || (state && state.selected && state.selected.metaPath && state.selected.metaPath.id) || "";
    if (!aliases && video && video.season > 0 && aliasMetaId && effAliasAdapter && typeof effAliasAdapter.cachedEpisodeAliases === "function") {
      aliases = effAliasAdapter.cachedEpisodeAliases(aliasMetaId, video.season, meta && meta.videos) || null;
    }
    veraOnlyThisEpisode(
      items,
      epState,
      aliases ? { videoId, type, aliases } : { videoId, type },
      { aliasAdapter: effAliasAdapter, aiVerdictAdapter: aiVerdictAdapter || _defaultAiAdapter(), log: logFn },
    );
  }
  return items;
}
