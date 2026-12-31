// Split series, the pure rule: a JS port of tv/app/src/main/java/com/notdxbi/dxbi/tv/ranking/VeraSeriesMerge.kt
// (SeriesMergeSpec.lean). Change the two together: vera/test/fixtures/series-merge/verdicts.json has the answers of both.
//
//   showOf(meta, id) -> { id, name, startYear, eps: [{ id, season, episode, day, title }] }
//     A /meta answer's episodes. day: whole days since 1970, or null. title: its words that say which episode it is, or null.
//   judge(split, parent) -> verdict | null
//     { splitId, parentId, parentName, season, videoId, map: { splitVideoId: parentVideoId } }: the split is one of the
//     parent's seasons. null: they are two shows, or there isn't enough to tell. parentName is parent.name, which the Kotlin
//     verdict doesn't have.
//   isParentCandidate(splitName, splitYear, parentName, parentYear) -> boolean
//   sharesNameWord(a, b) -> boolean
//   shortQueries(name, max = 2) -> string[]     names to search the parent by
//   startYear(meta) -> number | null            of a /meta answer or a search result
//   parentVideoFor(verdict, videoId) -> string
//   onlySeason(split) -> number | undefined     its season, when it has one besides specials. The client keeps it in the verdict
//   asMerged(row, verdict) -> row
//     A copy of a line or an opinion as the merged show's: its id and name, and the video, season and episode it is there. The map has
//     Cinemeta's video ids: one of another addon is found by its season and episode, or its season 1 in the split's only one. An
//     episode the map doesn't have keeps its video, so it still counts as another one, but no season and episode: those of the
//     split are another episode's in the merged show. A special stays one. A line that lost its videoId (wireLine) gets the one
//     it had, or it would be taken for the merged show's own season 1. Its own id (a line's) stays.
//   shown(rows, known, refused) -> rows
//     Lines, imports, old titles or opinions for one viewer, splits merged. A row is out when refused(id, type, row) is true for
//     its own id or for the merged show's (WatchDiarySpec, refused_under_either_id): a Hide from stats made before the show was
//     known to be a split has the one, a later one the other. known: series-merge-client.js.
//   idsOf(ids, id, known) -> ids
//     Those of ids that are the show `id` is, as itself or as a split of it. An answer only has the merged show's id, and
//     what was saved can have any of them. To show a show again all of them go from statsHidden (WatchDiarySpec, shown_again).
// The answers must equal the Kotlin rule's on the shared fixtures. Lines are never rewritten: a merge is read-time only.
import { veraDiaryContract } from "./contract.js";

export const veraSeriesMerge = (() => {
  const MIN_MATCHED = 4, MIN_CONFIRMED = 4;

  // ---- Reading an addon's meta ----

  const numbered = (words) => words.split(" ").map((word, i) => [word, String(i + 1)]);
  const DIGITS = new Map([
    ...numbered("i ii iii iv v vi vii viii ix x"),
    ...numbered("one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty"),
  ]);
  const words = (list) => new Set(list.split(" "));
  const TITLE_STOP = words("part pt chapter the a an and of");
  const NAME_STOP = words("the and of a an series show season part new tv");
  const PLACEHOLDER = words("episode episodes ep eps chapter part pt dated date day no nr number show folge episodio capitulo episodi aflevering "
    + "jan january feb february mar march apr april may jun june jul july aug august sep sept september oct october nov november dec december "
    + "mon monday tue tues tuesday wed wednesday thu thur thurs thursday fri friday sat saturday sun sunday");
  const FROM_ID = /:(\d+):(\d+)$/;

  const text = (value) => (value === null || value === undefined ? null : String(value).trim() || null);
  const int = (value) => {
    if (typeof value === "number") return Number.isFinite(value) ? Math.trunc(value) : null;
    return typeof value === "string" && /^\s*[+-]?\d+\s*$/.test(value) ? Number(value) : null;
  };
  const dayOf = (raw) => {
    const [, y, m, d] = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(raw ?? "").trim()) || [];
    if (!y) return null;
    const date = new Date(0);
    date.setUTCFullYear(Number(y), Number(m) - 1, Number(d));
    return date.getUTCMonth() === Number(m) - 1 && date.getUTCDate() === Number(d) ? date.getTime() / 86400000 : null;
  };
  const yearOfDay = (day) => new Date(day * 86400000).getUTCFullYear();
  const fold = (raw) => raw.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase().replace(/&/g, " and ").replace(/['’‘`´]/g, "");
  const parts = (raw) => fold(raw).split(/[^a-z0-9]+/).filter(Boolean);
  const placeholder = (word) => PLACEHOLDER.has(word) || /^\d+(?:st|nd|rd|th)?$/.test(word);
  /** A title's comparable words; null when it says nothing about which episode it is ("Episode 5", a bare date). */
  const normTitle = (raw) => {
    if (typeof raw !== "string" || !raw.trim()) return null;
    const own = parts(raw).map((word) => DIGITS.get(word) ?? (/^\d+$/.test(word) ? word.replace(/^0+(?=\d)/, "") : word)).filter((word) => !TITLE_STOP.has(word));
    return own.every(placeholder) ? null : own;
  };
  const same = (a, b) => a.length === b.length && a.every((word, i) => word === b[i]);
  /** The same words, or at least three quarters of them in common. */
  const titlesAgree = (a, b) => {
    if (same(a, b)) return true;
    const [x, y] = [new Set(a), new Set(b)], both = [...x].filter((word) => y.has(word)).length;
    return both * 4 >= (x.size + y.size - both) * 3;
  };
  const nameWords = (name) => parts(String(name ?? "")).filter((word) => word.length >= 3 && !NAME_STOP.has(word));
  const startYear = (meta) => Number(/\d{4}/.exec(text(meta?.year) ?? text(meta?.releaseInfo) ?? "")?.[0] || 0) || null;
  const showOf = (meta, id) => {
    const eps = [];
    for (const video of Array.isArray(meta?.videos) ? meta.videos : []) {
      const own = text(video?.id);
      if (!own) continue;
      const at = FROM_ID.exec(own);
      const season = int(video.season) ?? (at && Number(at[1])), episode = int(video.episode) ?? int(video.number) ?? (at && Number(at[2]));
      if (season === null || episode === null) continue;
      eps.push({ id: own, season, episode, day: dayOf(text(video.released) ?? text(video.firstAired)), title: normTitle(text(video.title) ?? text(video.name)) });
    }
    const days = eps.map((ep) => ep.day).filter((day) => day !== null);
    return { id, name: text(meta?.name) ?? id, startYear: startYear(meta) ?? (days.length ? yearOfDay(days.reduce((a, b) => Math.min(a, b))) : null), eps };
  };

  // ---- Whether one is a season of the other ----

  /** Pairs [i, j], each episode once (SeriesMerge.matchAll): the best candidates first, then the order of the lists. */
  const matchEpisodes = (split, parent) => {
    const byDay = new Map(), candidates = [];
    parent.forEach(({ day }, j) => { if (day !== null) byDay.set(day, [...(byDay.get(day) || []), j]); });
    split.forEach((s, i) => {
      if (s.day === null) return;
      for (const day of [s.day - 1, s.day, s.day + 1]) for (const j of byDay.get(day) || []) {
        const p = parent[j], today = day === s.day, agree = !!s.title && !!p.title && titlesAgree(s.title, p.title);
        const rank = agree ? (today ? 0 : 2) : !today ? null : s.title && p.title ? 3 : 1;
        if (rank === null) continue;
        candidates.push([rank, s.title && p.title && same(s.title, p.title) ? 0 : 1, (s.season === 0) === (p.season === 0) ? 0 : 1, i, j]);
      }
    });
    const [usedI, usedJ, pairs] = [new Set(), new Set(), []];
    for (const [, , , i, j] of candidates.sort(inOrder)) {
      if (usedI.has(i) || usedJ.has(j)) continue;
      usedI.add(i);
      usedJ.add(j);
      pairs.push([i, j]);
    }
    return pairs;
  };
  const inOrder = (a, b) => { for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return a[k] - b[k]; return 0; };
  /** SeriesMerge.accepts */
  const accepts = ({ splitEps, dated, matched, bothTitled, confirmed, parentEps, sameId }) => !sameId && matched >= MIN_MATCHED
    && dated * 4 <= matched * 5 && splitEps <= dated * 2 && bothTitled <= confirmed * 2 && confirmed >= MIN_CONFIRMED && matched <= confirmed * 2
    && splitEps < parentEps;
  const judge = (split, parent) => {
    if (!split?.eps?.length || !parent?.eps || split.id === parent.id) return null;
    const pairs = matchEpisodes(split.eps, parent.eps);
    const titled = pairs.map(([i, j]) => [split.eps[i].title, parent.eps[j].title]).filter(([a, b]) => a && b);
    if (!accepts({
      splitEps: split.eps.length, dated: split.eps.filter((ep) => ep.day !== null).length, matched: pairs.length, bothTitled: titled.length,
      confirmed: titled.filter(([a, b]) => titlesAgree(a, b)).length, parentEps: parent.eps.length, sameId: false,
    })) return null;
    // Where the split starts: the episode of its first regular one, a special only when there is nothing else
    const place = ([i, j]) => [split.eps[i].season === 0 ? 1 : 0, parent.eps[j].season === 0 ? 1 : 0, split.eps[i].season, split.eps[i].episode];
    const start = parent.eps[pairs.reduce((a, b) => (inOrder(place(b), place(a)) < 0 ? b : a))[1]];
    return {
      splitId: split.id, parentId: parent.id, parentName: parent.name, season: start.season, videoId: start.id,
      map: Object.fromEntries(pairs.map(([i, j]) => [split.eps[i].id, parent.eps[j].id])),
    };
  };

  // ---- Finding the parent ----

  const sharesNameWord = (a, b) => { const own = new Set(nameWords(a)); return nameWords(b).some((word) => own.has(word)); };
  const isParentCandidate = (splitName, splitYear, parentName, parentYear) => !!splitYear && !!parentYear && parentYear < splitYear && sharesNameWord(splitName, parentName);
  const shortQueries = (name, max = 2) => {
    const own = String(name ?? "").match(/[\p{L}\p{N}'’]+/gu) || [], out = [];
    for (let n = own.length - 1; n >= 1 && out.length < max; n--) {
      const last = fold(own[n - 1]);
      if (!NAME_STOP.has(last) && last.length >= 3) out.push(own.slice(0, n).join(" "));
    }
    return out;
  };
  const parentVideoFor = (verdict, videoId) => (verdict ? verdict.map?.[videoId] || verdict.videoId : videoId);

  // ---- Rows ----

  const idKey = (row) => (row.titleId ? "titleId" : "id"); // an opinion has only an id
  // Where it is in the merged show. An addon can have ids of its own, and call a split's only season 1 where Cinemeta has the year
  const thereOf = (own, id, { season, episode }, { map = {}, onlySeason }) => {
    const at = (n) => (n == null || episode == null ? undefined : map[veraDiaryContract.videoOf({ titleId: id, season: n, episode })]);
    return map[own] || at(season) || (season === 1 ? at(onlySeason) : undefined);
  };
  const onlySeason = (split) => {
    const all = [...new Set(split.eps.map((ep) => ep.season))].filter((n) => n !== 0);
    return all.length === 1 && all[0] !== null ? all[0] : undefined;
  };
  const asMerged = (row, verdict) => {
    const id = row[idKey(row)], own = veraDiaryContract.videoOf({ ...row, titleId: id }), there = thereOf(own, id, row, verdict);
    const at = there && FROM_ID.exec(there), merged = { ...row, [idKey(row)]: verdict.parentId, name: verdict.parentName || row.name };
    if (own !== id) merged.videoId = there || own;
    if (at) [merged.season, merged.episode] = [Number(at[1]), Number(at[2])];
    else if (own !== id && row.season !== 0) { delete merged.season; delete merged.episode; }
    return merged;
  };
  const shown = (rows, known, refused) => rows.flatMap((row) => {
    const id = row[idKey(row)];
    if (refused(id, row.type, row)) return [];
    const verdict = known(id);
    if (!verdict || !verdict.parentId || verdict.parentId === id) return [row];
    return refused(verdict.parentId, row.type, row) ? [] : [asMerged(row, verdict)];
  });
  const idsOf = (ids, id, known) => {
    const showId = (x) => known(x)?.parentId || x;
    return ids.filter((x) => showId(x) === showId(id));
  };
  return Object.freeze({
    MIN_MATCHED, showOf, judge, accepts, normTitle, dayOf, matchEpisodes, isParentCandidate, sharesNameWord, shortQueries, startYear, parentVideoFor,
    onlySeason, asMerged, shown, idsOf,
  });
})();
