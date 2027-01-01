import { veraDiaryContract } from "./contract.js";
import { createStatsGather } from "./gather.js";
import { createStatsHistory } from "./history.js";
import { createStatsImport } from "./import.js";
import { createStatsLists } from "./lists.js";
import { createStatsMetaFetch } from "./meta-fetch.js";
import { createStatsOpinions } from "./opinions.js";
import { createDiaryPlays } from "./plays.js";
import { createDiaryQueue } from "./queue.js";
import { createDiaryRecorder } from "./recorder.js";
import { veraDiaryMerge } from "./merge.js";
import { veraSeriesMerge } from "./series-merge.js";
import { createSeriesMergeClient } from "./series-merge-client.js";
import { createDiaryStore } from "./store.js";
import { createStatsStory } from "./story.js";
import { createStatsSummary, veraStatsCount } from "./summary.js";
import { createDiarySync } from "./sync.js";

// veraStats: the watch diary's one object, on every target (TV2 and Windows call it directly, the phones through the
// one-line phone.stats… wrappers in phone-bridge.js).
//
// Every module gets the same (host, parts): host is the plugin's globals (STATS_WIRING in manifest.mjs), parts the other
// modules, filled in before any of them is called. So a module may use parts.x in a method, never while it is created.
//
// The answers' shapes are in contract.js. null: it failed, or another viewer or account came while it was made: nothing of
// one viewer is ever in another one's answer. Every method that answers titles filters them for the current viewer itself
// (restrict.verdict; null is "no" for a Kids viewer), because TV2 and Windows never pass through VERA_LISTS.
// An answer never waits for a lookup, but for the ratings of a Kids viewer's titles (gather.js). What it had to do without is
// looked up after it, for the next one. statsV3 without a year is the page opening: the diary is pulled then, too.
//
// What the builds get (gather.js): lines, imports, covered imports, old titles and opinions each go through
// veraSeriesMerge.shown(rows, parts.series.known, refused) first, once parts.series.load() is done. refused(id, type, row) is
// true for an id in statsHidden, for one that restrict.verdict refuses, and with 18+ off for a row whose class (adult, which
// all five kinds of row have) isn't "clean". A missing one isn't.
// A show that known() says undefined about is its own show in this answer; resolve() looks it up for a later one.
// statsHistory's hidden goes through the same filter, only without statsHidden. It has names, and phone.veraKeep can't tell an
// 18+ one: with 18+ off a title is left out when no row says what it is, or any row has another class than "clean". Its name is only ever one that
// such a row has. After shown a show that was hidden under two ids is one entry.
// statsHide and statsSetOpinion get the id of an answer, so the merged show's, while statsHidden and the diary have the ids
// things were saved under: veraSeriesMerge.idsOf finds those.
export function createVeraStats(host) {
  const parts = {};
  parts.store = createDiaryStore(host, parts);
  parts.metaFetch = createStatsMetaFetch(host, parts);
  parts.recorder = createDiaryRecorder(host, parts);
  parts.plays = createDiaryPlays(host, parts);
  parts.queue = createDiaryQueue(host, parts);
  parts.sync = createDiarySync(host, parts);
  parts.series = createSeriesMergeClient(host, parts);
  parts.gather = createStatsGather(host, parts);
  parts.imports = createStatsImport(host, parts);
  parts.lists = createStatsLists(host, parts);
  parts.summary = createStatsSummary(host, parts);
  parts.history = createStatsHistory(host, parts);
  parts.story = createStatsStory(host, parts);
  parts.opinions = createStatsOpinions(host, parts);
  const C = veraDiaryContract, { HIDDEN_TITLES, STORY_FIRST, STORY_FROM, STORY_TO } = C.NUMBERS, ALL = "all";
  const OK = Object.freeze({ ok: true }), FAILED = Object.freeze({ ok: false, reason: "failed" }), FULL = Object.freeze({ ok: false, reason: "full" });
  let era = 0, pulling = false, page = null;

  /** Who asks. still(): it is them that would get the answer. home(): it is still their account. */
  const asker = () => {
    const mine = era, { id: viewer, stremioId } = host.viewers().current();
    return { viewer, home: () => era === mine, still: () => { const now = host.viewers().current(); return era === mine && now?.id === viewer && now.stremioId === stremioId; } };
  };
  const answer = async (make, first) => {
    try {
      first?.();
      const { viewer, still } = asker();
      // (an answer waits once for ratings, however many lists it needs them for)
      let waited = 0;
      const judge = async (titles) => {
        const from = Date.now();
        await parts.gather.judge(titles, waited);
        waited += Date.now() - from;
      };
      let raw = await parts.gather.read(viewer);
      if (!raw || !still()) return null;
      const unknown = parts.gather.unknown(raw);
      if (unknown.length) {
        await judge(unknown);
        if (!still()) return null;
      }
      const made = await make({ raw, input: parts.gather.rows(raw), judge });
      return still() ? made : null;
    } catch (error) {
      host.log("diary: an answer:", error?.name, error?.message);
      return null;
    }
  };
  const edit = async (make) => {
    try {
      const who = asker(), done = await make(who);
      // (after a failed send it waits its turn, unlike the page opening)
      if (done.ok) parts.sync.run({ why: "edit" });
      return done;
    } catch (error) {
      host.log("diary: a change on the page:", error?.name, error?.message);
      return FAILED;
    }
  };
  const hasNothing = (raw) => !raw.rows.length && !raw.legacy.length && !Object.keys(raw.legacyDays).length;
  const stateOf = (raw) => ({
    ...(!host.settings()?.watchStats && { off: true }), ...(pulling && hasNothing(raw) && { loading: true }), ...(parts.sync.state().quotaFull && { full: true }),
  });
  const once = (raw, input) => ({ ...input, lines: veraDiaryMerge.countOnce(input.lines, raw.skew) });
  const yearOf = (year, now) => (year === ALL || Number.isInteger(year) ? year : Number(veraStatsCount.dayOf(now).slice(0, 4)));
  /** The year whose story can be out today, or 0. */
  const storyYear = (now) => {
    const [year, day] = [Number(veraStatsCount.dayOf(now).slice(0, 4)), veraStatsCount.dayOf(now).slice(5)];
    const told = day >= STORY_FROM ? year : day <= STORY_TO ? year - 1 : 0;
    return told >= STORY_FIRST ? told : 0;
  };
  // Without sync no answer of the server says when to copy a profile's likes
  const copyLikes = () => { if (!parts.sync.state().on) parts.opinions.copyOnce(host.viewers().current().id); };
  const opened = () => {
    page?.abort();
    page = new AbortController();
    parts.recorder.flush();
    pulling = true;
    parts.sync.run({ why: "page" }).finally(() => { pulling = false; });
    copyLikes();
    if (!parts.sync.state().on) parts.imports.importTitles();
  };

  return {
    // Answers
    statsV3({ year: wanted, weekStart = 0 } = {}) {
      return answer(({ raw, input: rows }) => {
        const year = yearOf(wanted, rows.now), input = { ...once(raw, rows), year, weekStart }, thisYear = yearOf(undefined, rows.now);
        const model = parts.summary.build(input), told = storyYear(rows.now), picture = (title) => parts.gather.pictured(raw, title);
        const story = told && [told, thisYear].includes(year) && parts.story.build(input, told)?.ready;
        parts.gather.better(raw, input, page?.signal);
        return {
          v: 3, ...stateOf(raw), ...model, ...(story && { story: told }),
          topTitles: model.topTitles.map(picture), liked: model.liked.map(picture), dropped: model.dropped.map(picture),
          genres: model.genres.map((genre) => { const browse = parts.lists.genreLink(genre.name); return { ...genre, ...(browse && { browse }) }; }),
        };
      }, wanted === undefined ? opened : null);
    },
    statsHistory({ before } = {}) {
      return answer(({ raw, input }) => {
        const picture = (title) => parts.gather.pictured(raw, title);
        const built = parts.history.build({ ...input, ratings: !host.search().isKidsViewer() }, { before });
        const out = { ...stateOf(raw), ...built, rows: built.rows.map(picture) };
        if (before) return out;
        const label = veraStatsCount.labels(input), days = [...input.lines.map((line) => line.day), ...Object.keys(input.legacyDays).filter((day) => input.legacyDays[day] > 0)];
        const imported = [...veraStatsCount.groupBy(input.imports, (line) => line.titleId)].map(([id, own]) => ({
          id, type: label(id).type, name: label(id).name, count: own.filter((line) => line.finished).length, seconds: own.reduce((sum, line) => sum + line.seconds, 0),
        })).sort((a, b) => b.seconds - a.seconds || veraStatsCount.byTitle(a, b));
        return {
          ...out, watches: raw.rows.filter((row) => row.source === "vera" && row.start > 0).length, since: days.sort()[0] || "",
          imported: imported.map(picture), hidden: parts.gather.hidden(raw).map(picture),
        };
      });
    },
    statsStory({ year: wanted } = {}) {
      return answer(({ raw, input }) => {
        const year = yearOf(wanted === ALL ? undefined : wanted, input.now), story = parts.story.build({ ...once(raw, input), year, weekStart: 0 }, year);
        return { ...story, titles: story.titles.map((title) => parts.gather.pictured(raw, title)) };
      });
    },
    statsDecadeTitles({ decade } = {}) {
      return answer(async ({ raw, input, judge }) => {
        // (also those that are left out here: what someone hides from their stats, they have seen)
        const seen = new Set([...raw.rows, ...raw.legacy].filter((row) => row.type === "movie").map((row) => row.titleId));
        const found = await parts.lists.decadeTitles(decade, seen);
        if (!found) return null;
        await judge(found.items.filter(({ type, id }) => host.restrict().verdict(type, id) === null));
        // (what the viewer may see is asked again: that took a while)
        const { topTitles } = parts.summary.build({ ...once(raw, parts.gather.rows(raw)), year: ALL, weekStart: 0 }), label = veraStatsCount.labels(input);
        return {
          items: found.items.filter(parts.gather.allowed).map(({ id, type, name, year }) => ({ id, type, name, ...(year && { year }) })),
          seen: topTitles.filter(({ id, type }) => type === "movie" && Math.floor((label(id).year || 0) / 10) * 10 === Number(decade))
            .map(({ id, type, name }) => parts.gather.pictured(raw, { id, type, name })),
        };
      });
    },
    // Edits, all for the current viewer: { ok, reason? }
    statsDeleteLine({ ids } = {}) {
      return edit(async ({ viewer, still }) => {
        await parts.series.load();
        const rows = await parts.store.lines(viewer), wanted = new Set(Array.isArray(ids) ? ids : []);
        const found = rows.filter((row) => wanted.has(row.id));
        if (!still() || !wanted.size || found.length < wanted.size) return FAILED;
        const isLine = (row) => row.source === "vera" && row.start > 0 && !C.isTombstone(row), showOf = (row) => parts.series.known(row.titleId)?.parentId || row.titleId;
        const lines = found.filter(isLine), kept = new Set(rows.filter((row) => isLine(row) && !wanted.has(row.id)).map(showOf));
        const deletes = await Promise.all(lines.map(async (line) => [...new Set([line.rawId || line.id, ...(await parts.imports.tombsForLine(line, !kept.has(showOf(line))))])]));
        return still() && await parts.store.remove(viewer, ...deletes) ? OK : FAILED;
      });
    },
    statsSetOpinion(change) {
      return edit(async ({ viewer }) => (host.search().isKidsViewer() ? { ok: false, reason: "off" } : parts.opinions.set({ ...change, viewer })));
    },
    statsHide({ id, hidden } = {}) {
      return edit(async ({ still }) => {
        await parts.series.load();
        if (!still() || !id || typeof id !== "string") return FAILED;
        const key = host.viewers().key("statsHidden"), list = host.storage().get(key, null) || [];
        const gone = new Set(hidden ? [] : veraSeriesMerge.idsOf(list, id, parts.series.known));
        if (hidden ? list.includes(id) : !gone.size) return OK;
        if (hidden && list.length >= HIDDEN_TITLES) return FULL;
        host.storage().set(key, hidden ? [...list, id] : list.filter((one) => !gone.has(one)));
        return OK;
      });
    },
    // The diary, and the old stats with it, on every device (PLAN, item 15). What plays goes on in a new line
    statsDeleteAll() {
      return edit(async ({ viewer, still, home }) => {
        const family = await parts.store.family(viewer);
        if (!still()) return FAILED;
        if (!(await parts.store.deleteAll(viewer))) return { ok: false, reason: "storage" };
        // ("main" is somebody in every account. What the old stats have from before a Delete all counts nowhere anyway)
        if (!home()) return OK;
        for (const id of family) host.stats().veraForget(id, { everywhere: true });
        await parts.recorder.deleted(family);
        return OK;
      });
    },
    statsRemoveImport() { return edit(async ({ viewer }) => ((await parts.imports.remove(viewer)) ? OK : FAILED)); },
    // What the players tell (window.__dxbi.diaryStart …: vera/bridge/playback/diary.js, and mpv or VLC on Windows), the page's
    // own video on Windows (vera/stats/legacy.js), a like or dislike, and the save stats.flush() starts with
    diaryStart(play) {
      parts.plays.started(play);
      copyLikes();
    },
    diaryProgress(tick) { parts.recorder.diaryProgress(tick); },
    diaryClose(end) { parts.recorder.diaryClose(end); },
    pageVideo(what, ...about) {
      parts.plays[what](...about);
      if (what === "opens") copyLikes();
    },
    rated(change) { parts.opinions.rated(change); },
    flushDiary() { parts.recorder.flush(); },
    // From vera/sync/cloud-sync.js. diaryWaiting: { first, last, retryAt } since when something waits to be sent, or null
    diaryWaiting() { return parts.queue.waits(); },
    diaryAlong() { return parts.sync.along(); },
    diaryHeard(body, answer) { return parts.sync.heard(body, answer); },
    viewersSeen(ids) { parts.sync.viewersSeen(ids); },
    viewersPurged(ids) { parts.sync.viewersPurged(ids); },
    viewersMerged(aliases) { parts.sync.viewersMerged(aliases); },
    endpointChanged() { parts.sync.endpointChanged(); },
    syncToggled(on) { parts.sync.syncToggled(on); },
    accountReady() { parts.sync.accountReady(); },
    // From the app's calls (vera/bridge/engine-rpc.js): lookups wait while Home or Search is loading
    pageLoads(method, work) { parts.metaFetch.pageLoads(method, work); },
    // The account-switch hook: synchronous. What is queued goes before the store closes
    accountSwitched() {
      era++;
      page?.abort();
      page = null;
      parts.queue.clear();
      parts.plays.reset();
      parts.recorder.reset();
      parts.opinions.reset();
      parts.metaFetch.clear();
      parts.sync.reset();
      parts.imports.reset();
      parts.series.clear();
      parts.gather.reset();
      parts.store.reset();
    },
  };
}
