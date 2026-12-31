import { veraDiaryContract } from "./contract.js";
import { veraSeriesMerge } from "./series-merge.js";

// "Before Vera": estimated lines from the viewer's Stremio library, once per viewer, and Vera's own old totals.
//
// createStatsImport(host, parts)
//   importTitles() -> Promise<{ added, done }>
//     The current viewer, at most IMPORT_TITLES a launch, however often it is asked for, carried on at the next. Asked for once the diary knows whether
//     another device did it: after a sync, or with Cloud sync off when the page opens. It reads viewerLibrary.raw(uid):
//     with Stremio profiles on, only with a stremioId; without, raw() narrowed by viewerLibrary.mine(id). It starts
//     only once Stremio's library has finished loading (veraSearch's libraryState and libraryOnItsWay), and an empty library
//     never writes the marker. What it had done is kept in the store's meta, import:<viewer>, after every title.
//     Left out: other types than films and series, and titles with less than MIN_WATCH_SECONDS (marked as watched by hand).
//     A film is one line. A series is one for each episode that Stremio has as watched, with the time of the whole series
//     shared among them, when that is half of an episode or more for each. Else someone marked a season as watched, and it
//     is one line for the title with the time it has, like a series whose episodes aren't known.
//     A title whose details three launches couldn't get is a line without them: "legacy" and classPending, so the recorder looks
//     again later. Offline counts for none: the run ends there. The lines of a title are chosen once and kept in the meta
//     until they are written, so a run that ends halfway can't leave its episodes and a line for the whole title.
//     A Remove ends it, here or, once its marker is pulled, on another device, where what was imported meanwhile goes too.
//     It never writes over a row tombstone. The marker belongs to the viewer it ran for and doesn't move in a merge, so
//     the kept viewer's own library is still imported. After a Delete all nothing is imported any more.
//   imported(viewer, rows?) -> Promise<{ counted: line[], covered: line[] }>      rows: store.lines, when it was read already
//     The imported lines, as they are stored: counted are those that no "vera" line covers (History's banner and its list),
//     covered the others. Two devices can have chosen differently for one series: its episodes count then, and the line for the
//     whole title doesn't (WatchDiarySpec, one_form). Both empty: nothing imported, or removed.
//     A line covers an import of its title when both have the same
//     video (veraDiaryContract.videoOf), or the import has no videoId and no episode, after parts.series put them under one
//     show (series-merge.js, asMerged).
//   remove(viewer) -> Promise<boolean>                the estimated lines go; the markers stay. false: it couldn't be saved.
//     Until it is, nothing is imported here either, and importTitles tries it again
//   legacyDays(viewer) -> Promise<{ "YYYY-MM-DD": seconds }>
//     Vera's old daily totals (stats and statsShare: legacy.js, veraOld) of all devices added up, of each only the days before
//     its own first line, and none up to and with the day of the last Delete all.
//   legacyLines(viewer, rows?) -> Promise<line[]>
//     The old per-title totals as estimated lines, made while reading and never stored, as they were before each device's
//     first line. Ids with a row tombstone are left out, and all titles of a device whose old stats began on the day of
//     deletedAt or before it.
//     The totals don't say what is 18+, so adult is (WatchDiarySpec, oldTitleClass) "adult" when a row of the title here or
//     its details say so, else "clean" when one of those does, else "legacy": with 18+ off such a title is left out, though
//     its days still count. Details of the last kind are looked up for a later answer (parts.metaFetch, why "import", without
//     waiting for them; IMPORT_TITLES a launch, together with the library's) and what they say is kept in the store's meta,
//     old-titles, with the year, cast and genres. A lookup that failed says nothing.
//   tombsForLine(line, last) -> Promise<rawId[]>
//     The estimated ids a deleted line covers, of any source: the import of its video and of its title (their rawAgain too),
//     and with last (the title's last line) the old total. Of a split series also every import here that it covers under the
//     merged show, and the import of the merged show's video. last is then the last line of the whole show, under any of its
//     ids, and the old totals of all of them go (veraSeriesMerge.idsOf, and the merged show's id itself). History deletes them
//     together as one delete of store.remove, the line's own raw id first, or the estimate would come back, here or elsewhere.
//     Totals leave out an import once a "vera" line covers its title or video; an old total is never covered by one, as it
//     holds only days before the cutover.
//   reset() -> void                                   account switch
export function createStatsImport(host, parts) {
  const C = veraDiaryContract, S = veraSeriesMerge, { IMPORT_TITLES, MIN_WATCH_SECONDS, NAME_CHARS } = C.NUMBERS;
  const MOST_EPISODES = 4000; // of one viewer: an account has room for 16,000 lines
  const TRIES = 3, AT_ONCE = 500, OLD_TITLES = "old-titles";
  const CINEMETA = "https://v3-cinemeta.strem.io/manifest.json";
  let era = 0, running = null, runs = "", looking = false, asked = new Set();
  let lookups = 0, failed = new Set(); // of this launch
  const removed = new Set(), cleaned = new Set(); // viewers: Remove was pressed here; nothing of theirs is left

  const live = (row) => !C.isTombstone(row);
  const on = () => !!host.settings()?.watchStats;
  const nameOf = (name) => Array.from(typeof name === "string" ? name : "").slice(0, NAME_CHARS).join("");
  const rawOf = (row) => row.rawId || row.id;
  const markAll = async (viewer, name, alive) => {
    let all = true;
    for (const id of await parts.store.family(viewer)) all = alive() && !!(await parts.sync.mark(id, name)).at && all;
    return all;
  };

  // ---- The library ----

  const secondsOf = (item) => Math.round((Number(item.state?.overallTimeWatched) || 0) / 1000);
  /** What counts of the current viewer's library, the last watched first. null: it isn't here, or not yet. */
  const libraryOf = ({ stremioId }) => {
    const library = host.viewerLibrary(), search = host.search(), own = host.stremio().on();
    if (search.libraryState() !== "ok" || search.libraryOnItsWay() || (own && !stremioId)) return null;
    const items = [...library.raw(own ? stremioId : undefined).values()].filter((item) => own || library.mine(item._id));
    if (!items.length) return null;
    return items.filter((item) => (item.type === "movie" || host.watch().episodic(item)) && secondsOf(item) >= MIN_WATCH_SECONDS)
      .sort((a, b) => (Date.parse(b.state.lastWatched) || 0) - (Date.parse(a.state.lastWatched) || 0));
  };

  /** Seconds in whole parts that add up again (WatchDiarySpec, shares_add_up). */
  const shares = (seconds, count) => Array.from({ length: count }, (_, i) => Math.floor(seconds / count) + (i < seconds % count ? 1 : 0));
  /** The episodes a series is split into, or null: one line for all of it. */
  const episodesOf = (item, meta, room) => {
    const videos = meta && host.watch().videosOf(meta), seen = videos && host.watch().watchedOf(item.state.watched, videos);
    if (!seen?.length || seen.length > room || seen.some((one) => one.s === null || one.e === null)) return null;
    if (new Set(seen.map((one) => `${one.s}:${one.e}`)).size < seen.length) return null; // (two with one number would be one line)
    const length = (Number(item.state.duration) || 0) / 1000 || (parts.metaFetch.facts(meta).runtime || 0) * 60 || MIN_WATCH_SECONDS * 2;
    return secondsOf(item) / seen.length >= length / 2 ? seen : null;
  };
  const linesOf = (item, meta, room) => {
    const id = item._id, seconds = secondsOf(item), film = item.type === "movie", known = meta ? host.adultTitleClass(meta) : "unknown";
    const all = {
      titleId: id, type: item.type, name: nameOf(meta?.name || item.name), day: "", start: 0, end: 0, source: "estimated",
      ...(meta && parts.metaFetch.facts(meta)), adult: known === "unknown" ? "legacy" : known,
    };
    const seen = film ? null : episodesOf(item, meta, room);
    if (!seen) return [[C.rawImport(id), { ...all, seconds, finished: film && Number(item.state.timesWatched) > 0 }]];
    const each = shares(seconds, seen.length);
    return seen.map(({ s: season, e: episode, id: videoId }, i) => [C.rawImport(id, season, episode), {
      ...all, ...(videoId !== `${id}:${season}:${episode}` && { videoId }), season, episode, seconds: each[i], finished: true,
    }]);
  };

  // ---- A run ----

  const run = async (current, alive) => {
    const viewer = current.id, key = `import:${viewer}`, no = { added: 0, done: false };
    if (await parts.sync.marker(viewer, C.MARKERS.IMPORT)) return { added: 0, done: true };
    if (!alive()) return no;
    const cut = await parts.store.cutOf(viewer);
    if (!alive()) return no;
    if (cut) return { added: 0, done: await markAll(viewer, C.MARKERS.IMPORT, alive) };
    const library = libraryOf(current);
    if (!library) return no;
    // title -> "done", how many runs couldn't look it up, or its lines while they are written
    const progress = { ...(await parts.store.meta(key)) }, rows = await parts.store.lines(viewer);
    if (!alive()) return no;
    let room = MOST_EPISODES - rows.filter((row) => row.source === "estimated" && row.episode != null).length;
    let added = 0;
    const save = () => parts.store.setMeta(key, progress, alive);
    // (the marker: another device's Remove, or its import)
    const goesOn = async () => !(await parts.sync.marker(viewer, C.MARKERS.IMPORT)) && alive();
    const write = async (id, lines) => {
      if (!Array.isArray(progress[id])) {
        progress[id] = lines;
        if (!(await save())) return false;
      }
      for (const [raw, fields] of lines) {
        // ("over": its tombstone is there already)
        if (!(await goesOn()) || await parts.store.patchSession(viewer, raw, fields) === "refused") return false;
        if (fields.episode !== undefined) room--;
      }
      progress[id] = "done";
      added++;
      return save();
    };
    // Those that were being written first, those that failed before last
    const turnOf = (id) => (Array.isArray(progress[id]) ? -1 : progress[id] || 0);
    const next = library.filter((item) => progress[item._id] !== "done").sort((a, b) => turnOf(a._id) - turnOf(b._id));
    for (const item of next) {
      const id = item._id, had = progress[id];
      if (Array.isArray(had) || had >= TRIES) {
        if (!(await write(id, Array.isArray(had) ? had : linesOf(item, null, room)))) return { added, done: false };
        continue;
      }
      if (failed.has(id)) continue;
      if (lookups >= IMPORT_TITLES) break;
      lookups++;
      const meta = await parts.metaFetch.meta(item.type, id, { why: "import" });
      if (!alive()) return { added, done: false };
      if (meta) {
        if (!(await write(id, linesOf(item, meta, room)))) return { added, done: false };
        continue;
      }
      lookups++;
      if (!(await parts.metaFetch.json(CINEMETA, { why: "import" })) || !alive()) return { added, done: false };
      failed.add(id);
      progress[id] = (had || 0) + 1;
      if (!(await save())) return { added, done: false };
    }
    // (Stremio can have brought more of it meanwhile)
    const left = libraryOf(current)?.some((item) => progress[item._id] !== "done") ?? true;
    if (left || !(await goesOn()) || !(await markAll(viewer, C.MARKERS.IMPORT, alive))) return { added, done: false };
    await parts.store.setMeta(key, null, alive);
    return { added, done: true };
  };

  const takeAway = async (viewer, alive) => {
    const rows = (await parts.store.lines(viewer)).filter((row) => row.source === "estimated" && live(row));
    let all = true;
    for (let i = 0; i < rows.length; i += AT_ONCE) all = alive() && await parts.store.remove(viewer, ...rows.slice(i, i + AT_ONCE).map((row) => [rawOf(row)])) && all;
    if (all && alive()) await parts.store.setMeta(`import:${viewer}`, null, alive);
    return all;
  };
  /** A run, unless the import was removed, here or on another device: then what is left of it goes, also what this run added. */
  const runOrClean = async (current, alive) => {
    const viewer = current.id, gone = () => parts.sync.marker(viewer, C.MARKERS.REMOVED);
    const out = await gone() ? null : await run(current, alive);
    if (out && (!alive() || !(await gone()))) return out;
    if ((out || !cleaned.has(viewer)) && !(await takeAway(viewer, alive))) return { added: 0, done: false };
    if (alive()) cleaned.add(viewer);
    return { added: 0, done: true };
  };

  // ---- Shows that are splits ----

  const merged = (row) => {
    const verdict = parts.series.known(row.titleId);
    return verdict?.parentId ? S.asMerged(row, verdict) : row;
  };
  const wholeTitle = (row) => !row.videoId && row.episode == null;
  /** The imports whose title has its episodes imported as well: the same time twice. */
  const twice = (imports) => {
    const split = new Set(imports.filter((row) => !wholeTitle(row)).map((row) => row.titleId));
    return new Set(imports.filter((row) => wholeTitle(row) && split.has(row.titleId)));
  };
  /** Whether a "vera" line covers this import: seen, the videos of each title that has lines. */
  const isCovered = (row, seen) => {
    const own = merged(row), videos = seen.get(own.titleId);
    return !!videos && (wholeTitle(row) || videos.has(C.videoOf(own)));
  };
  const seenOf = (lines) => {
    const seen = new Map();
    for (const row of lines.map(merged)) seen.set(row.titleId, (seen.get(row.titleId) || new Set()).add(C.videoOf(row)));
    return seen;
  };

  // ---- The old totals ----

  const oldOf = async (viewer) => {
    const cut = await parts.store.cutOf(viewer), skew = await parts.store.meta("skew") || 0;
    const until = cut ? host.dayKey(new Date(cut - skew)) : "";
    const copies = (await parts.store.family(viewer)).flatMap((id) => host.stats().veraOld(id));
    return { until, copies };
  };
  /** Not waited for: what they say is for a later answer. */
  const lookUpOld = async (titles) => {
    if (looking || !on()) return;
    looking = true;
    const mine = era;
    try {
      for (const { id, type } of titles.filter((one) => !asked.has(one.id))) {
        if (lookups >= IMPORT_TITLES) return;
        lookups++;
        asked.add(id);
        const meta = await parts.metaFetch.meta(type, id, { why: "import" }), adult = meta ? host.adultTitleClass(meta) : "unknown";
        if (era !== mine) return;
        if (adult === "unknown") continue;
        const said = await parts.store.meta(OLD_TITLES);
        if (era !== mine) return;
        await parts.store.setMeta(OLD_TITLES, { ...said, [id]: { adult, ...parts.metaFetch.facts(meta) } });
      }
    } catch (error) { host.log("diary: old titles:", error?.name); } finally { if (era === mine) looking = false; }
  };

  const self = {
    importTitles() {
      const mine = era, current = host.viewers().current();
      // (another viewer's run ends at its next step)
      if (running) return runs === current?.id ? running : running.then(() => (era === mine ? self.importTitles() : { added: 0, done: false }));
      if (!on() || !current?.id) return Promise.resolve({ added: 0, done: false });
      if (removed.has(current.id)) return self.remove(current.id).then((done) => ({ added: 0, done }));
      const alive = () => era === mine && on() && host.viewers().current()?.id === current.id && !removed.has(current.id);
      const one = runOrClean(current, alive).catch((error) => { host.log("diary: the import:", error?.name, error?.message); return { added: 0, done: false }; })
        .finally(() => { if (running === one) running = null; });
      [running, runs] = [one, current.id];
      return one;
    },
    async imported(viewer, rows) {
      const lines = (rows || await parts.store.lines(viewer)).filter(live), seen = seenOf(lines.filter((row) => row.source === "vera"));
      const imports = lines.filter((row) => row.source === "estimated"), again = twice(imports), out = { counted: [], covered: [] };
      for (const row of imports) out[again.has(row) || isCovered(row, seen) ? "covered" : "counted"].push(row);
      return out;
    },
    async remove(viewer) {
      const mine = era, alive = () => era === mine;
      removed.add(viewer);
      // (Remove's own first: with it alone the rest is still done at the next launch)
      for (const name of [C.MARKERS.REMOVED, C.MARKERS.IMPORT]) if (!(await markAll(viewer, name, alive))) return false;
      await running;
      return alive() && await takeAway(viewer, alive);
    },
    async legacyDays(viewer) {
      const { until, copies } = await oldOf(viewer), days = {};
      for (const { days: own, old } of copies) {
        for (const [day, seconds] of Object.entries(own || {})) if (seconds > 0 && day > until && (!old || day < old.day)) days[day] = (days[day] || 0) + Math.round(seconds);
      }
      return days;
    },
    async legacyLines(viewer, given) {
      const { until, copies } = await oldOf(viewer), titles = new Map();
      for (const copy of copies) {
        if (until && host.dayKey(new Date(Number(copy.since) || 0)) <= until) continue;
        for (const [id, said] of Object.entries((copy.old || copy).titles || {})) {
          const { n, type, s } = { ...copy.titles?.[id], ...said }; // (a shared copy has a name once: legacy.js, share)
          if (!type || !(s > 0)) continue;
          const one = titles.get(id) || { id, type, name: "", seconds: 0 };
          titles.set(id, { ...one, name: one.name || nameOf(n), seconds: one.seconds + Math.round(s) });
        }
      }
      const salt = await parts.store.meta("salt") || "", said = await parts.store.meta(OLD_TITLES) || {};
      const rows = given || await parts.store.lines(viewer), gone = new Set(rows.filter((row) => !live(row)).map((row) => row.id)), classes = new Map();
      for (const row of rows) {
        if (live(row) && row.titleId && row.adult !== "legacy" && classes.get(row.titleId) !== "adult") classes.set(row.titleId, row.adult);
      }
      const out = [];
      for (const { id, type, name, seconds } of titles.values()) {
        const rawId = C.rawLegacy(id);
        if (gone.has(await C.opaqueId(salt, rawId))) continue;
        const { adult: found, ...facts } = said[id] || {}, own = classes.get(id);
        out.push({
          id: rawId, rawId, viewer, titleId: id, type, name, ...facts, day: "", start: 0, end: 0, seconds, finished: false, source: "estimated",
          adult: own === "adult" || found === "adult" ? "adult" : own || found || "legacy", editedAt: 0,
        });
      }
      lookUpOld(out.filter((row) => row.adult === "legacy").sort((a, b) => b.seconds - a.seconds).map((row) => ({ id: row.titleId, type: row.type })));
      return out;
    },
    async tombsForLine(line, last) {
      const id = line.titleId, own = merged(line), rows = await parts.store.lines(line.viewer);
      const raws = [line, own].flatMap((row) => [C.rawImport(row.titleId, row.season, row.episode), C.rawImport(row.titleId)]);
      const seen = seenOf([line]);
      for (const row of rows) if (row.source === "estimated" && live(row) && row.titleId && isCovered(row, seen)) raws.push(rawOf(row));
      const again = raws.filter((raw) => raw.startsWith("import:")).map(C.rawAgain);
      if (last) {
        const ids = [...rows.map((row) => row.titleId), ...(await oldOf(line.viewer)).copies.flatMap((copy) => Object.keys({ ...copy.titles, ...copy.old?.titles }))];
        raws.push(...[own.titleId, id, ...S.idsOf(ids.filter(Boolean), id, parts.series.known)].map(C.rawLegacy));
      }
      return [...new Set([...raws, ...again])];
    },
    reset() {
      era++;
      [running, looking, asked, lookups, failed] = [null, false, new Set(), 0, new Set()];
      removed.clear();
      cleaned.clear();
    },
  };
  return self;
}
