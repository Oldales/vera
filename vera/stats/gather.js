import { veraDiaryContract } from "./contract.js";
import { veraDiaryMerge } from "./merge.js";
import { veraSeriesMerge } from "./series-merge.js";

// What the answers are built from: one viewer's rows, filtered for who is watching now and with splits merged, as summary.js
// names them. And the lookups that make the next answer better, none of which an answer waits for.
//
// createStatsGather(host, parts)
//   read(viewer) -> Promise<raw>           everything that has to be waited for. null: this device can't keep a diary
//   rows(raw) -> input                     as summary.js names it, without year and weekStart. Never waits: the 18+ switch, what is
//                                          hidden and the Kids limit are those of the moment the answer is made
//   hidden(raw) -> [title]                 History's list of what is hidden from stats (contract.js)
//   unknown(raw) -> [{ type, id }]         the titles that nobody has judged yet for this Kids viewer
//   judge(titles, waited?) -> Promise<void>    looks those up, and waits for WAIT_MS at most, less what this answer waited
//                                          already. A lookup that fails leaves a title
//                                          unknown: it stays out, and is asked for again the next time
//   allowed({ type, id, adult }) -> boolean
//   pictured(raw, title) -> title          with its poster, when the id doesn't lead to one
//   better(raw, input, page) -> void       looks up what this answer had to do without: which shows are splits, how many
//                                          episodes of a show that was left came out, and posters (page: their budget)
//   reset() -> void                        account switch
export function createStatsGather(host, parts) {
  const C = veraDiaryContract, S = veraSeriesMerge, { DROPPED_MS } = C.NUMBERS;
  const WAIT_MS = 8000, DAY = 86400000, AIRED_AGAIN = 7 * DAY, POSTER_AGAIN = 30 * DAY, SHOWS_AT_ONCE = 30, AIRED = "aired";
  let era = 0, asked = new Set();

  const live = (row) => !C.isTombstone(row);
  const isShow = (row) => row.type !== "movie";
  const hasPicture = (id) => /^tt\d+$/.test(id);
  const verdict = (type, id) => host.restrict().verdict(type, id) === true;
  const hiddenIds = () => host.storage().get(host.viewers().key("statsHidden"), null) || [];
  const allowed = ({ type, id, adult }) => verdict(type, id) && (!adult || host.search().allowAdult() === true);
  const showOf = (id) => parts.series.known(id)?.parentId || id;
  const titled = (raw) => [...raw.rows, ...raw.legacy].filter((row) => row.titleId);

  const lookUp = (body) => {
    const mine = era;
    body(() => era === mine).catch((error) => host.log("diary: what the stats look up:", error?.name, error?.message));
  };

  const self = {
    async read(viewer) {
      if (!(await parts.store.open())) return null;
      await parts.series.load();
      const rows = await parts.store.lines(viewer);
      const [skew, imports, legacy, legacyDays, aired] = await Promise.all([
        parts.store.meta("skew"), parts.imports.imported(viewer, rows), parts.imports.legacyLines(viewer, rows), parts.imports.legacyDays(viewer), parts.store.meta(AIRED),
      ]);
      const raw = { viewer, skew: skew || 0, rows: rows.filter(live), imports, legacy, legacyDays, aired: aired || {}, posters: new Map() };
      const without = [...new Set(titled(raw).map((row) => showOf(row.titleId)))].filter((id) => !hasPicture(id));
      const saved = await Promise.all(without.map((id) => parts.store.meta(`poster:${id}`)));
      without.forEach((id, i) => { if (saved[i]) raw.posters.set(id, saved[i]); });
      return raw;
    },

    rows(raw) {
      const hidden = new Set(hiddenIds()), adultToo = host.search().allowAdult() === true, known = new Map();
      const may = (type, id) => {
        const key = `${type}:${id}`;
        if (!known.has(key)) known.set(key, !hidden.has(id) && verdict(type, id));
        return known.get(key);
      };
      const shown = (rows) => S.shown(rows, parts.series.known, (id, type, row) => (!adultToo && row.adult !== "clean") || !may(type, id));
      const opinions = raw.rows.filter((row) => row.opinion != null && row.titleId).map((row) => ({
        id: row.titleId, type: row.type, name: row.name, opinion: row.opinion, adult: row.adult,
        opinionAt: veraDiaryMerge.timeOf(row, "opinion", raw.skew) - raw.skew,
      }));
      return {
        lines: shown(raw.rows.filter((row) => row.source === "vera" && row.start > 0)), legacyDays: raw.legacyDays, legacy: shown(raw.legacy),
        imports: shown(raw.imports.counted), covered: shown(raw.imports.covered), opinions: shown(opinions),
        aired: Object.fromEntries(Object.entries(raw.aired).filter(([, one]) => one.count > 0).map(([id, one]) => [id, one.count])),
        now: host.now(),
      };
    },

    hidden(raw) {
      const kids = !!host.search().isKidsViewer(), adultToo = host.search().allowAdult() === true, shows = new Map(), rows = new Map();
      for (const id of hiddenIds()) if (!shows.has(showOf(id))) shows.set(showOf(id), id);
      for (const row of titled(raw)) if (shows.has(showOf(row.titleId))) rows.set(showOf(row.titleId), [...(rows.get(showOf(row.titleId)) || []), row]);
      return [...shows].flatMap(([id, stored]) => {
        const own = rows.get(id) || [], name = parts.series.known(stored)?.parentName || "";
        // (nothing here says that it isn't 18+: its picture alone can be too much)
        if (!own.length) return kids || !adultToo ? [] : [{ id, type: name ? "series" : "movie", name }];
        if (own.some((row) => (!adultToo && row.adult !== "clean") || !verdict(row.type, row.titleId) || !verdict(row.type, id))) return [];
        const named = own.filter((row) => row.name).sort((a, b) => (b.titleId === id) - (a.titleId === id) || b.start - a.start);
        return [{ id, type: own[0].type, name: name || named[0]?.name || "" }];
      });
    },

    unknown(raw) {
      const titles = new Map();
      for (const { type, titleId } of titled(raw)) {
        for (const id of new Set([titleId, showOf(titleId)])) if (host.restrict().verdict(type, id) === null) titles.set(`${type}:${id}`, { type, id });
      }
      return [...titles.values()];
    },
    async judge(titles, waited = 0) {
      if (!titles.length) return;
      const one = async ({ type, id }) => {
        await host.ages().get(type, id);
        if (host.restrict().verdict(type, id) !== null) return;
        // No rating: what it is about decides
        const meta = await parts.metaFetch.meta(type, id, { why: "facts" });
        if (meta) host.restrict().genres.set(`${type}:${id}`, host.genresOf(meta));
      };
      let timer;
      const all = Promise.all(titles.map((title) => one(title).catch((error) => host.log("diary: a title's rating:", error?.name))));
      await Promise.race([all, new Promise((resolve) => { timer = setTimeout(resolve, Math.max(0, WAIT_MS - waited)); })]);
      clearTimeout(timer);
    },
    allowed,

    pictured(raw, title) {
      const { url } = raw.posters.get(title.id) || {};
      return url ? { ...title, poster: url } : title;
    },

    better(raw, input, page) {
      const now = host.now(), shown = [...input.lines, ...input.imports, ...input.covered, ...input.legacy];
      // (only what is known not to be 18+: its name is searched for)
      const shows = new Map(raw.rows.filter((row) => row.titleId && isShow(row) && row.adult === "clean").map((row) => [row.titleId, { id: row.titleId, name: row.name, year: row.year }]));
      lookUp(() => parts.series.resolve([...shows.values()]));

      lookUp(async (alive) => {
        const last = new Map();
        for (const line of input.lines) if (isShow(line)) last.set(line.titleId, { type: line.type, end: Math.max(line.end, last.get(line.titleId)?.end || 0) });
        const due = [...last].filter(([id, { end }]) => now - end >= DROPPED_MS && !asked.has(id) && !(now - raw.aired[id]?.at < AIRED_AGAIN))
          .sort(([, a], [, b]) => b.end - a.end).slice(0, SHOWS_AT_ONCE);
        for (const [id, { type }] of due) {
          asked.add(id);
          const videos = host.watch().videosOf(await parts.metaFetch.meta(type, id, { why: "facts" }));
          if (!alive()) return;
          if (!videos) continue;
          const count = videos.filter((one) => one.s !== 0 && one.t !== null && one.t <= now - DROPPED_MS).length;
          const saved = await parts.store.meta(AIRED);
          if (alive()) await parts.store.setMeta(AIRED, { ...saved, [id]: { at: now, count } }, alive);
        }
      });

      lookUp(async (alive) => {
        const titles = new Map(shown.filter((row) => !hasPicture(row.titleId)).map((row) => [row.titleId, row.type]));
        await Promise.all([...titles].map(async ([id, type]) => {
          const had = raw.posters.get(id);
          if (had && (had.url || now - had.at < POSTER_AGAIN)) return;
          const meta = await parts.metaFetch.meta(type, id, { why: "poster", signal: page });
          if (meta && alive()) await parts.store.setMeta(`poster:${id}`, { at: now, url: /^https:/.test(meta.poster || "") ? meta.poster : "" }, alive);
        }));
      });
    },
    reset() {
      era++;
      asked = new Set();
    },
  };
  return self;
}
