// Vera TV2: Search ranking, catalog discovery, and text normalization helpers
// Exact JS fallback of VeraSearchRankingCore.kt (for Node tests and older APKs without Bridge.rankSearch)
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
  (() => {
    "use strict";
    if (typeof VERA_TV2 === "undefined" || !VERA_TV2) return;

    const SEARCH_POOL_LIMIT = 6;
    const SEARCH_TIMEOUT_MS = 12000;
    const SEARCH_AI_TIMEOUT_MS = 30000;
    const SEARCH_LATE_MS = 5000;
    const SEARCH_MAX_CATALOGS = 20;

    const SEARCH_JOIN = new Set(["and", "to", "x", "vs", "et", "und", "y"]);
    const SEARCH_ARTICLES = new Set(["the", "a", "an"]);
    const SEARCH_NUMBERS = {
      one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7",
      eight: "8", nine: "9", ten: "10", eleven: "11", twelve: "12", thirteen: "13",
      fourteen: "14", fifteen: "15", sixteen: "16", seventeen: "17", eighteen: "18",
      nineteen: "19", twenty: "20", ii: "2", iii: "3", iv: "4", vi: "6",
      vii: "7", viii: "8", ix: "9", xi: "11", xii: "12", xiii: "13", xiv: "14", xv: "15",
    };
    const SEARCH_PLAIN = new Set([
      "movie", "movies", "film", "films", "show", "shows", "series", "anime",
      "like", "about", "with", "from", "that", "this", "where", "some", "good",
      "best", "the", "and", "for",
    ]);
    const AI_CATALOG_ID = /(^|[._-])(ai|gemini|gpt|openai|llm)([._-]|$)/i;
    const AI_CATALOG_NAME = /\bAI\b/;
    const ADDON_NOTICE_PREFIXES = ["⚠", "❌", "⛔", "🚫", "❗"];
    const HTML_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
    const ACRONYM_SKIP = new Set(["of", "the", "in", "a", "an", "and"]);

    function normalizeText(s) {
      return String(s || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .trim();
    }

    function sanitizeAddonName(raw) {
      const named = String(raw == null ? "" : raw);
      if (named.length <= 40 && named.trim().length > 0 && /^[a-zA-Z0-9 .|&()'+:-]+$/.test(named)) {
        return named;
      }
      return "an addon";
    }

    function decodeHtmlEntities(s) {
      if (s == null) return "";
      const str = String(s);
      if (!str.includes("&")) return str;
      return str.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (all, code) => {
        const k = code.toLowerCase();
        if (!k.startsWith("#")) return Object.prototype.hasOwnProperty.call(HTML_ENTITIES, k) ? HTML_ENTITIES[k] : all;
        const n = k.startsWith("#x") ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
        if (Number.isInteger(n) && n > 0 && n < 0x110000) {
          try { return String.fromCodePoint(n); } catch (_) { return all; }
        }
        return all;
      });
    }

    function veraAiCatalog(id, name) {
      return AI_CATALOG_ID.test(String(id || "")) || AI_CATALOG_NAME.test(String(name || ""));
    }

    function veraAiRow(r) {
      const key = String((r && r.key) || "");
      const slash = key.lastIndexOf("/");
      const id = slash >= 0 ? key.slice(slash + 1) : key;
      return veraAiCatalog(id, String((r && r.name) || ""));
    }

    function veraAddonNotice(t) {
      const n = String((t && t.name) || "").trimStart();
      return ADDON_NOTICE_PREFIXES.some((p) => n.startsWith(p));
    }

    function parseCatalogExtras(c) {
      if (!c || typeof c !== "object") return [];
      if (Array.isArray(c.extra)) {
        return c.extra
          .filter((e) => e && typeof e.name === "string" && e.name.length > 0)
          .map((e) => ({ name: e.name, isRequired: !!e.isRequired }));
      }
      const supported = Array.isArray(c.extraSupported)
        ? c.extraSupported.filter((x) => typeof x === "string" && x.length > 0)
        : [];
      const required = Array.isArray(c.extraRequired)
        ? c.extraRequired.filter((x) => typeof x === "string" && x.length > 0)
        : [];
      const reqSet = new Set(required);
      const out = supported.map((name) => ({ name, isRequired: reqSet.has(name) }));
      for (const name of reqSet) {
        if (!supported.includes(name)) out.push({ name, isRequired: true });
      }
      return out;
    }

    function discoverSearchCatalogs(addons, allowAi = false, limit = SEARCH_MAX_CATALOGS) {
      if (!Array.isArray(addons) || !addons.length) return [];
      const all = [];
      for (const a of addons) {
        if (!a || typeof a !== "object") continue;
        const manifest = (a.manifest && typeof a.manifest === "object") ? a.manifest : a;
        const transportUrl = String(a.transportUrl || manifest.transportUrl || "").trim();
        if (!transportUrl) continue;
        const addonId = String(manifest.id || "");
        const addonName = String(manifest.name || addonId);
        const catalogs = Array.isArray(manifest.catalogs) ? manifest.catalogs : [];
        for (const c of catalogs) {
          if (!c || !c.id || !c.type) continue;
          const extra = parseCatalogExtras(c);
          if (!extra.some((e) => e.name === "search")) continue;
          if (extra.some((e) => e.isRequired && e.name !== "search")) continue;
          const adult = veraAdultTitleMarked(manifest) || veraAdultTitleMarked(c);
          if (adult && !veraAdultOptIn()) continue;
          all.push({
            ...(adult ? { adult: true } : {}),
            addon: { id: addonId, name: addonName, transportUrl },
            catalog: { id: String(c.id), type: String(c.type), name: String(c.name || c.id) },
          });
        }
      }
      const kept = allowAi
        ? all
        : (() => {
            const nonAi = all.filter((ref) => !veraAiCatalog(ref.catalog.id, ref.catalog.name));
            return nonAi.length ? nonAi : all;
          })();
      return kept.slice(0, Math.max(0, limit));
    }

    function buildCatalogSearchUrl(transportUrl, type, catalogId, query) {
      if (!transportUrl || !type || !catalogId) return null;
      const raw = String(transportUrl).trim();
      const extraSeg = `search=${encodeURIComponent(String(query || ""))}`;
      const tail = `/catalog/${encodeURIComponent(String(type))}/${encodeURIComponent(String(catalogId))}/${extraSeg}.json`;
      if (typeof URL === "function") {
        try {
          const u = new URL(raw);
          if (u.protocol !== "http:" && u.protocol !== "https:") return null;
          u.hash = "";
          let prefix = u.pathname || "";
          if (/\/manifest\.json$/i.test(prefix)) prefix = prefix.slice(0, -"/manifest.json".length);
          prefix = prefix.replace(/\/+$/, "");
          u.pathname = `${prefix}${tail}`;
          return u.toString();
        } catch (_) {
          return null;
        }
      }
      const m = /^(https?:\/\/[^/?#]+)([^?#]*)(\?[^#]*)?(?:#.*)?$/i.exec(raw);
      if (!m) return null;
      let prefix = m[2] || "";
      if (/\/manifest\.json$/i.test(prefix)) prefix = prefix.slice(0, -"/manifest.json".length);
      prefix = prefix.replace(/\/+$/, "");
      return `${m[1]}${prefix}${tail}${m[3] || ""}`;
    }

    function foldLeetWord(w) {
      if (w.length < 4) return w;
      let letters = 0, hasDigit = false;
      for (let i = 0; i < w.length; i++) {
        const c = w[i];
        if (c >= "a" && c <= "z") letters++;
        else if (c >= "0" && c <= "9") hasDigit = true;
      }
      if (letters < 2 || !hasDigit) return w;
      const map = { 0: "o", 1: "i", 3: "e", 4: "a", 5: "s", 7: "v" };
      let out = "", i = 0;
      while (i < w.length) {
        if (w[i] >= "0" && w[i] <= "9") {
          const start = i;
          while (i < w.length && w[i] >= "0" && w[i] <= "9") i++;
          const end = i;
          const seg = w.slice(start, end);
          const flanked = start > 0 && end < w.length && w[start - 1] >= "a" && w[start - 1] <= "z" && w[end] >= "a" && w[end] <= "z";
          if (flanked && /^[013457]+$/.test(seg)) {
            for (let k = 0; k < seg.length; k++) out += map[seg[k]];
          } else {
            out += seg;
          }
        } else {
          out += w[i++];
        }
      }
      return out;
    }

    function searchPlainWords(value) {
      return String(value || "")
        .toLowerCase()
        .normalize("NFD")
        .replace(/\p{M}+/gu, "")
        .replace(/['’‘`´]/g, "")
        .replace(/&/g, " and ")
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim()
        .split(" ")
        .filter(Boolean);
    }

    function normalizeCoreToken(raw) {
      const leet = foldLeetWord(raw);
      return Object.prototype.hasOwnProperty.call(SEARCH_NUMBERS, leet) ? SEARCH_NUMBERS[leet] : leet;
    }

    function searchCore(value, joins = false) {
      const words = searchPlainWords(value).map(normalizeCoreToken);
      const kept = words.length > 1 && SEARCH_ARTICLES.has(words[0]) ? words.slice(1) : words;
      return joins ? kept : kept.filter((w) => !SEARCH_JOIN.has(w));
    }

    function parseQueryYear(query) {
      const plain = searchPlainWords(query);
      if (plain.length < 2) return null;
      const isYr = (s) => /^\d{4}$/.test(s) && Number(s) >= 1900 && Number(s) <= 2099;
      if (isYr(plain[plain.length - 1]) && plain.slice(0, -1).some((w) => !isYr(w))) {
        return { year: Number(plain[plain.length - 1]), text: plain.slice(0, -1).join(" ") };
      }
      if (isYr(plain[0]) && plain.slice(1).some((w) => !isYr(w))) {
        return { year: Number(plain[0]), text: plain.slice(1).join(" ") };
      }
      return null;
    }

    function titleYearOf(t) {
      const m = /^(\d{4})/.exec(String((t && t.year) || ""));
      return m ? Number(m[1]) : null;
    }

    function searchExactName(itemOrName, query) {
      const name = typeof itemOrName === "string" ? itemOrName : (itemOrName && itemOrName.name) || "";
      const words = searchCore(query);
      const nameNoSpace = searchCore(name).join("");
      if (words.length > 0 && nameNoSpace === words.join("")) return true;
      const qy = parseQueryYear(query);
      if (qy) {
        const wy = searchCore(qy.text);
        if (wy.length > 0 && nameNoSpace === wy.join("")) {
          const ty = typeof itemOrName === "object" && itemOrName ? titleYearOf(itemOrName) : null;
          return ty == null || ty === qy.year;
        }
      }
      return false;
    }

    function searchOwnWords(query) {
      return [...new Set(searchCore(query).filter((w) => w.length >= 3 && !SEARCH_PLAIN.has(w)))];
    }

    function phoneticKey(w) {
      if (w.length < 4) return w;
      const s = w.replace(/sch/g, "sh").replace(/ph/g, "f").replace(/ck/g, "k").replace(/qu/g, "kw");
      let out = "", prev = "";
      for (let i = 0; i < s.length; i++) {
        if (s[i] !== prev) { out += s[i]; prev = s[i]; }
      }
      return out;
    }

    function dlBounded(a, b, most) {
      if (Math.abs(a.length - b.length) > most) return most + 1;
      const d = Array.from({ length: a.length + 1 }, (_, i) =>
        Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
      );
      for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
          const cost = a[i - 1] === b[j - 1] ? 0 : 1;
          d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
          if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
            d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
          }
        }
      }
      return d[a.length][b.length];
    }

    function isVowelDropSubseq(titleWord, queryWord, minQueryLen) {
      if (queryWord.length < minQueryLen || queryWord.length >= titleWord.length) return false;
      if (titleWord[0] !== queryWord[0] || titleWord[titleWord.length - 1] !== queryWord[queryWord.length - 1]) return false;
      if (queryWord.length * 10 < titleWord.length * 6) return false;
      if (/\d/.test(titleWord) || /\d/.test(queryWord)) return false;
      let qi = 0;
      for (let ti = 0; ti < titleWord.length; ti++) {
        if (qi < queryWord.length && titleWord[ti] === queryWord[qi]) {
          qi++;
        } else if (!/[aeiouy]/.test(titleWord[ti])) {
          return false;
        }
      }
      return qi === queryWord.length;
    }

    function searchSameWord(a, b, multiWord = false, allowSubseq = true) {
      if (a === b) return true;
      if (/\d/.test(a) || /\d/.test(b)) return false;
      const shorter = Math.min(a.length, b.length);
      const longer = Math.max(a.length, b.length);
      if (shorter >= 5) {
        const most = longer >= 9 ? 2 : 1;
        if (dlBounded(a, b, most) <= most) return true;
      }
      if (shorter >= 4) {
        const pa = phoneticKey(a), pb = phoneticKey(b);
        if (pa === pb && Math.min(pa.length, pb.length) >= 4) return true;
        if (Math.min(pa.length, pb.length) >= 7 && dlBounded(pa, pb, 1) <= 1) return true;
      }
      if (allowSubseq && isVowelDropSubseq(a, b, multiWord ? 3 : 4)) return true;
      return false;
    }

    function searchSame(a, b, slips, multiWord = false) {
      return slips ? searchSameWord(a, b, multiWord) : a === b;
    }

    function searchHasAll(name, query, inOrder, slips = true) {
      const multi = query.length >= 2;
      let from = 0;
      for (const w of query) {
        let at = -1;
        for (let i = inOrder ? from : 0; i < name.length; i++) {
          if (searchSame(name[i], w, slips, multi)) { at = i; break; }
        }
        if (at < 0) return false;
        from = at + 1;
      }
      return true;
    }

    function wordPrefixOk(nameWord, queryWord, isLast) {
      if (nameWord === queryWord) return true;
      if (/^\d+$/.test(queryWord)) return false;
      return queryWord.length >= (isLast ? 2 : 3) && nameWord.startsWith(queryWord);
    }

    function searchWordPrefixTier(n, k) {
      if (k.length < 2 || !n.length) return null;
      let from = 0, firstIdx = -1, allOrdered = true;
      for (let qi = 0; qi < k.length; qi++) {
        let found = -1;
        for (let ni = from; ni < n.length; ni++) {
          if (wordPrefixOk(n[ni], k[qi], qi === k.length - 1)) { found = ni; break; }
        }
        if (found < 0) { allOrdered = false; break; }
        if (qi === 0) firstIdx = found;
        from = found + 1;
      }
      if (allOrdered) return firstIdx === 0 ? 1.5 : 2.5;
      const used = new Array(n.length).fill(false);
      for (let qi = 0; qi < k.length; qi++) {
        let found = -1;
        for (let ni = 0; ni < n.length; ni++) {
          if (!used[ni] && wordPrefixOk(n[ni], k[qi], qi === k.length - 1)) { found = ni; break; }
        }
        if (found < 0) return null;
        used[found] = true;
      }
      return 3.02;
    }

    function matchesInitials(words, abbr) {
      if (!/^[a-z]{2,6}$/.test(abbr) || words.length < abbr.length) return false;
      const check = (arr) => arr.length >= abbr.length && [...abbr].every((ch, i) => arr[i] && arr[i][0] === ch);
      if (check(words)) return true;
      return check(words.filter((w) => !ACRONYM_SKIP.has(w)));
    }

    function matchesTrailingAcronym(n, k) {
      if (k.length < 2) return false;
      const abbr = k[k.length - 1];
      if (!/^[a-z]{2,5}$/.test(abbr)) return false;
      const head = k.slice(0, -1);
      if (n.length < head.length + abbr.length) return false;
      for (let i = 0; i < head.length; i++) if (n[i] !== head[i]) return false;
      return matchesInitials(n.slice(head.length), abbr);
    }

    function searchJoined(name, query) {
      if (name.some((word) => word.includes(query))) return true;
      for (let start = 0; start < name.length; start++) {
        let offset = 0;
        for (let i = start; i < name.length; i++) {
          const word = name[i];
          if (!query.startsWith(word, offset)) break;
          offset += word.length;
          if (offset === query.length) return true;
        }
      }
      return false;
    }

    function searchMatchCore(name, query, joins = false, slips = true) {
      const k = searchCore(query, joins);
      if (!k.length) return 4;
      const n = searchCore(name, joins);
      if (!n.length) return 4;
      const nj = n.join(" "), kj = k.join(" ");
      const nNoSpace = n.join(""), kNoSpace = k.join("");
      const multi = k.length >= 2;
      if (nj === kj || nNoSpace === kNoSpace) return 0;
      if (n.length === k.length && n.every((w, i) => searchSame(w, k[i], slips, multi))) return 0;
      if (slips && kNoSpace.length >= 6 && searchSameWord(nNoSpace, kNoSpace, false, false)) return 0;
      if (nj.startsWith(kj)) return 1;
      if (matchesTrailingAcronym(n, k)) return 1;
      if (n.length > k.length && k.every((w, i) => searchSame(n[i], w, slips, multi))) return 1;
      if (` ${nj} `.includes(` ${kj} `)) return 2;
      if (k.length >= 2 && searchHasAll(n, k, true, slips)) return 2;
      if (k.length >= 2 && searchHasAll(n, k, false, slips)) return 3;
      if (searchJoined(n, kNoSpace)) return 3;
      if (k.length === 1 && n.some((w) => searchSame(w, k[0], slips))) return 2;
      return 4;
    }

    function searchWithJoins(name, query) {
      const asTyped = searchMatchCore(name, query, true, false);
      return asTyped < 4 ? asTyped : 4 + searchMatchCore(name, query, true, true);
    }

    function searchShare(name, query) {
      const own = searchOwnWords(query);
      if (!own.length) return 0;
      const words = searchCore(name);
      return own.filter((w, i) => words.some((x) => searchSameWord(x, w, own.length >= 2) || wordPrefixOk(x, w, i === own.length - 1))).length / own.length;
    }

    function searchPlace(t, query, ai) {
      const asTyped = searchMatchCore(t.name, query, false, false);
      if (asTyped < 4) return asTyped;
      const qy = parseQueryYear(query);
      if (qy) {
        const wyTyped = searchMatchCore(t.name, qy.text, false, false);
        const wyFuzzy = wyTyped < 4 ? wyTyped : searchMatchCore(t.name, qy.text, false, true);
        if (wyFuzzy < 4) {
          const matchYr = titleYearOf(t) === qy.year;
          return wyTyped < 4 ? (matchYr ? wyTyped : wyTyped + 1.05) : (matchYr ? 3.05 + 0.05 * wyFuzzy : 3.22);
        }
      }
      const wp = searchWordPrefixTier(searchCore(t.name), searchCore(query));
      if (wp != null) return wp;
      const m = searchMatchCore(t.name, query, false, true);
      if (m < 4) return 3.05 + 0.05 * m;
      const k = searchCore(query);
      if (k.length === 1 && matchesInitials(searchCore(t.name), k[0])) return 3.22;
      const share = searchShare(t.name, query);
      if (share > 0) return 3.25 + 0.2 * (1 - share);
      if (ai.has(`${t.type}:${t.id}`)) return 3.5;
      return 4.0;
    }

    function searchVotes(t, details) {
      if (!t || !String(t.id || "").startsWith("tt") || !details || !Object.prototype.hasOwnProperty.call(details, t.id)) {
        return null;
      }
      const d = details[t.id];
      return d && typeof d.votes === "number" && Number.isFinite(d.votes) && d.votes > 0 ? d.votes : 0;
    }

    function searchLittleKnown(t, details) {
      const v = searchVotes(t, details);
      return v !== null && v < 25;
    }

    function searchWellKnown(t, details) {
      return (searchVotes(t, details) ?? 0) >= 1000;
    }

    function searchTops(list, query, details = {}) {
      const qy = parseQueryYear(query);
      const anyHit = (t, slips) => searchMatchCore(t.name, query, false, slips) < 4
        || (qy && titleYearOf(t) === qy.year && searchMatchCore(t.name, qy.text, false, slips) < 4);
      const topHit = (t, slips) => searchMatchCore(t.name, query, false, slips) === 0
        || (qy && titleYearOf(t) === qy.year && searchMatchCore(t.name, qy.text, false, slips) === 0);
      const hasKnownMatch = list.some((t) => searchWellKnown(t, details) && anyHit(t, true));
      const eligible = hasKnownMatch ? list.filter((t) => !searchLittleKnown(t, details)) : list;
      const asTyped = eligible.some((t) => anyHit(t, false));
      return eligible.filter((t) => topHit(t, !asTyped));
    }

    function isRowPending(stateStr) {
      return stateStr === "Loading" || stateStr === "None";
    }

    function searchWaiting(rows) {
      const pending = rows.filter((r) => isRowPending(r.state));
      if (!pending.length) return false;
      if (pending.some((r) => !veraAiRow(r) && !r.late)) return true;
      return !rows.some((r) => Array.isArray(r.items) && r.items.some((t) => !veraAddonNotice(t)));
    }

    function searchLatePending(rows) {
      return rows.some((r) => !!r.late && !veraAiRow(r) && isRowPending(r.state));
    }

    function searchAiPending(rows) {
      return rows.some((r) => isRowPending(r.state) && veraAiRow(r));
    }

    function searchAiKeys(rows) {
      const set = new Set();
      for (const r of rows) {
        if (!veraAiRow(r) || !Array.isArray(r.items)) continue;
        for (const it of r.items) set.add(`${it.type}:${it.id}`);
      }
      return set;
    }

    function searchRanked(rows, query) {
      const ai = searchAiKeys(rows);
      let maxLen = 0;
      for (const r of rows) {
        if (Array.isArray(r.items) && r.items.length > maxLen) maxLen = r.items.length;
      }
      const flat = [];
      const seen = new Set();
      for (let i = 0; i < maxLen; i++) {
        for (const r of rows) {
          const it = Array.isArray(r.items) ? r.items[i] : null;
          if (!it || veraAddonNotice(it)) continue;
          const key = `${it.type}:${it.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          flat.push(it);
        }
      }
      return flat.sort((a, b) =>
        (searchPlace(a, query, ai) - searchPlace(b, query, ai))
        || (searchWithJoins(a.name, query) - searchWithJoins(b.name, query))
        || (Number(!searchExactName(a, query)) - Number(!searchExactName(b, query)))
      );
    }

    function searchBest(list, query, details = {}, ai = new Set()) {
      const known = (t) => {
        if (!String(t.id || "").startsWith("tt") || !details || !Object.prototype.hasOwnProperty.call(details, t.id)) return 2.5;
        const d = details[t.id];
        if (!d) return 0.5;
        const votes = searchVotes(t, details) ?? 0;
        const pop = typeof d.popularity === "number" && Number.isFinite(d.popularity) && d.popularity > 0 ? d.popularity : 0;
        return Math.log10(votes + 1) + 0.6 * Math.log10(pop + 1);
      };
      const placed = list.map((item, idx) => ({ item, idx, place: searchPlace(item, query, ai) }));
      const hasKnownMatch = placed.some((p) => p.place < 3.25 && searchWellKnown(p.item, details));
      const bestPlace = (p) => (hasKnownMatch && p.place < 3.25 && searchLittleKnown(p.item, details) ? 3.21 : p.place);
      return placed
        .sort((a, b) =>
          (bestPlace(a) - bestPlace(b))
          || (a.place - b.place)
          || (searchWithJoins(a.item.name, query) - searchWithJoins(b.item.name, query))
          || (Number(!searchExactName(a.item, query)) - Number(!searchExactName(b.item, query)))
          || ((known(b.item) + 0.8 / (1 + b.idx / 5)) - (known(a.item) + 0.8 / (1 + a.idx / 5)))
        )
        .map((p) => p.item);
    }

    function rankResultsFallback(query, rowsOrPayload) {
      const isArr = Array.isArray(rowsOrPayload);
      const rawRows = isArr ? rowsOrPayload : (rowsOrPayload && Array.isArray(rowsOrPayload.rows) ? rowsOrPayload.rows : []);
      const details = !isArr && rowsOrPayload && rowsOrPayload.details && typeof rowsOrPayload.details === "object"
        ? rowsOrPayload.details
        : {};
      const rows = rawRows.map((r, ri) => ({
        key: String((r && r.key) || ""),
        name: String((r && r.name) || ""),
        state: r && r.state != null ? String(r.state) : "Ready",
        late: !!(r && r.late),
        items: Array.isArray(r && r.items)
          ? r.items.map((it, ii) => (it && typeof it === "object" ? { ...it, rowIndex: ri, itemIndex: ii } : it))
          : [],
      }));
      const ai = searchAiKeys(rows);
      const kept = searchBest(searchRanked(rows, query), query, details, ai);
      const top = searchTops(kept, query, details)[0] || null;
      const waiting = searchWaiting(rows);
      const latePending = searchLatePending(rows);
      const aiPending = searchAiPending(rows);
      const notices = rows.filter((r) => r.items.some((t) => veraAddonNotice(t))).length;
      const noneMatch = !waiting && !latePending && kept.length > 0 && !kept.some((t) => searchPlace(t, query, ai) < 3.25);
      return { top, rows: kept, noneMatch, waiting, latePending, aiPending, notices };
    }

    function effectiveRowState(r) {
      if (r && r.rawState === "Ready") {
        return (r.undecided && !r.late) ? "Loading" : "Ready";
      }
      return (r && r.state) || "Ready";
    }

    function rankSearch(query, rows, details) {
      const origRows = Array.isArray(rows) ? rows : [];
      const byKey = new Map();
      const payloadRows = origRows.map((r) => {
        const items = Array.isArray(r.items) ? r.items : [];
        for (const it of items) {
          if (it && it.id && it.type) {
            const k = `${it.type}:${it.id}`;
            if (!byKey.has(k)) byKey.set(k, it);
          }
        }
        return {
          key: String(r.key || ""),
          name: String(r.name || ""),
          state: effectiveRowState(r),
          late: !!r.late,
          items: items.map((it) => ({
            id: String(it.id || ""),
            type: String(it.type || ""),
            name: String(it.name || ""),
            year: it.year || null,
            genres: Array.isArray(it.genres) ? it.genres : [],
          })),
        };
      });
      const payload = { rows: payloadRows, details: details || {} };
      const bridgeFn = typeof window !== "undefined" && window.__dxbiTv && typeof window.__dxbiTv.rankSearch === "function"
        ? window.__dxbiTv.rankSearch
        : null;
      let res = null;
      if (bridgeFn) {
        try {
          const out = bridgeFn(query, payload);
          if (out && typeof out === "object" && Array.isArray(out.rows)) {
            res = out;
          }
        } catch (_) {
          res = null;
        }
      }
      if (!res) {
        res = rankResultsFallback(query, payload);
      }
      const hydrate = (it) => {
        if (!it || !it.id) return null;
        if (Number.isInteger(it.rowIndex) && Number.isInteger(it.itemIndex)) {
          const exactRow = origRows[it.rowIndex];
          const exact = exactRow && Array.isArray(exactRow.items) ? exactRow.items[it.itemIndex] : null;
          if (exact && exact.id === it.id && exact.type === it.type) return exact;
        }
        return byKey.get(`${it.type}:${it.id}`) || it;
      };
      return {
        top: hydrate(res.top),
        rows: res.rows.map(hydrate).filter(Boolean),
        noneMatch: !!res.noneMatch,
        waiting: !!res.waiting,
        latePending: !!res.latePending,
        aiPending: !!res.aiPending,
        notices: Number(res.notices) || 0,
      };
    }

    function rankResults(items, query) {
      const normalized = (Array.isArray(items) ? items : []).map((it) => ({
        type: it.type || "movie",
        ...it,
      }));
      return rankResultsFallback(query, [{ key: "local", name: "Local", state: "Ready", items: normalized }]).rows;
    }

    VERA_TV2._parts = VERA_TV2._parts || {};
    VERA_TV2._parts.searchRanking = {
      SEARCH_POOL_LIMIT,
      SEARCH_TIMEOUT_MS,
      SEARCH_AI_TIMEOUT_MS,
      SEARCH_LATE_MS,
      SEARCH_MAX_CATALOGS,
      normalizeText,
      sanitizeAddonName,
      decodeHtmlEntities,
      veraAiCatalog,
      veraAiRow,
      veraAddonNotice,
      parseCatalogExtras,
      discoverSearchCatalogs,
      buildCatalogSearchUrl,
      isRowPending,
      effectiveRowState,
      rankResultsFallback,
      rankSearch,
      rankResults,
    };
  })();
}
