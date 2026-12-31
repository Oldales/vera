import { veraDiaryContract } from "./contract.js";
import { veraSeriesMerge } from "./series-merge.js";

// Finds and remembers which shows are splits, as VeraSeriesMergeClient.kt does on the phone.
//
// createSeriesMergeClient(host, parts)
//   known(id) -> verdict | null | undefined
//     From memory only, never waits. null: known not to be a split. undefined: not looked at yet, and until then it is its
//     own show. A verdict that is due to be looked at again counts until there is a new one, or the numbers would jump.
//   resolve(titles: [{ id, name, year }]) -> Promise<Map<id, verdict | null>>
//     The series among these that aren't known yet, one after the other, through parts.metaFetch (why "series"). It can take
//     minutes: nobody waits for it. A title it couldn't check is left out of the map, and tried again after the next start.
//   load() -> Promise<void>     this account's saved verdicts
//   clear() -> void             account switch
//
// Everything is asked of Cinemeta, whose ids these are, so that every device comes to the same answer. Its search is asked
// for shorter and shorter names of the show. Titles that are watched too are candidates without a search.
// "Not a split" is only kept when every step was answered. Merges are one level deep: one that is a split is nobody's parent
// (SeriesMergeSpec, one_level). Before a show takes a split in it is judged itself, so the order they are looked at in changes
// nothing (any_order). It is judged again when that is due, watched itself or only its splits, and when it turns out to be a split,
// its own splits are at once.
export function createSeriesMergeClient(host, parts) {
  const M = veraSeriesMerge, { META_PER_MINUTE } = veraDiaryContract.NUMBERS;
  const DAY = 86400000, SPLIT = 30 * DAY, NOT_SPLIT = 14 * DAY, SOONER = 3 * DAY, RECENT_DAYS = 60;
  const MOST_PARENTS = 6, SHOWS_KEPT = 4, WAIT_MS = 5000;
  const SAVED = "series-merge", CINEMETA = "https://v3-cinemeta.strem.io";
  const IMDB = /^tt\d+$/, FAILED = Symbol("failed");

  let known = new Map(); // id -> { verdict: verdict | null, until }
  let tried = new Set(), shows = new Map(), era = 0, loading = null, turn = Promise.resolve();

  const usable = (id, one) => IMDB.test(id) && Number.isFinite(one?.until)
    && (one.verdict === null || (one.verdict?.splitId === id && IMDB.test(one.verdict.parentId) && !!one.verdict.map));
  const load = () => loading ??= (async () => {
    const mine = era, saved = await parts.store.meta(SAVED);
    if (era !== mine || !saved || typeof saved !== "object") return;
    for (const [id, one] of Object.entries(saved)) if (!known.has(id) && usable(id, one)) known.set(id, one);
  })().catch((error) => {
    loading = null; // (read again the next time)
    throw error;
  });
  const parentIds = () => new Set([...known.values()].flatMap(({ verdict }) => verdict?.parentId || []));
  let homeless = []; // splits of a show that is one itself by now
  const keep = async (id, verdict, ms) => {
    known.set(id, { verdict, until: host.now() + ms });
    if (verdict) for (const [child, one] of known) if (one.verdict?.parentId === id) { known.delete(child); homeless.push(child); }
    // (not a split, and long due: a show that isn't watched any more, nor has splits that are)
    const parents = parentIds();
    for (const [old, one] of known) if (!one.verdict && !parents.has(old) && host.now() - one.until > SPLIT) known.delete(old);
    await parts.store.setMeta(SAVED, Object.fromEntries(known));
  };

  /** About half of a minute's lookups: posters and what is being recorded wait for the same ones. */
  const room = async (alive) => {
    while (alive() && parts.metaFetch.budget("series") <= META_PER_MINUTE / 2) {
      await new Promise((resolve) => { const timer = setTimeout(resolve, WAIT_MS); timer?.unref?.(); });
    }
    return alive();
  };
  const ask = async (path, alive) => ((await room(alive)) ? parts.metaFetch.json(`${CINEMETA}/${path}.json`, { why: "series" }) : null);
  const showOf = async (id, alive) => {
    if (shows.has(id)) return shows.get(id);
    const answer = await ask(`meta/series/${id}`, alive);
    if (!answer) return FAILED;
    const show = M.showOf(answer.meta, id);
    shows.delete(shows.size >= SHOWS_KEPT ? shows.keys().next().value : null);
    shows.set(id, show);
    return show;
  };
  /** The merged show's name as the viewer's own addons have it, as on its title page. */
  const named = async (verdict, alive) => {
    const own = (await room(alive)) ? await parts.metaFetch.meta("series", verdict.parentId, { why: "series" }) : null;
    return typeof own?.name === "string" && own.name.trim() ? { ...verdict, parentName: own.name.trim() } : verdict;
  };

  /** The show that this one belongs to: itself, or the one it is a split of. FAILED: nobody could say (SeriesMergeSpec, any_order). */
  const rootOf = async (id, near, alive) => {
    if (!tried.has(id) && host.now() >= (known.get(id)?.until ?? -Infinity)) {
      tried.add(id);
      await look(id, near, alive);
    }
    return known.has(id) ? known.get(id).verdict?.parentId || id : FAILED;
  };

  const look = async (id, near, alive) => {
    const split = await showOf(id, alive);
    if (split === FAILED || !alive()) return;
    if (split.eps.filter((ep) => ep.day !== null).length < M.MIN_MATCHED || split.name === id) { await keep(id, null, NOT_SPLIT); return; }
    const seen = new Set([id]);
    let judged = 0, failed = false, capped = false;
    const tryAll = async (candidates) => {
      for (const one of candidates) {
        const parentId = known.get(one.id)?.verdict?.parentId || one.id;
        if (seen.has(parentId) || !IMDB.test(parentId)) continue;
        seen.add(parentId);
        if (judged >= MOST_PARENTS) { capped = true; return null; }
        judged++;
        const parent = await showOf(parentId, alive);
        if (!alive()) return null;
        if (parent === FAILED) { failed = true; continue; }
        const verdict = M.judge(split, parent), root = verdict && await rootOf(parentId, near, alive);
        if (!alive()) return null;
        if (root === FAILED) { failed = true; continue; }
        if (root === parentId) return verdict;
        if (!root) continue;
        // A season of another show itself: that one has this split too, or nobody has
        judged--;
        const whole = await tryAll([{ id: root }]);
        if (whole || !alive()) return whole;
      }
      return null;
    };
    const candidates = (list) => list.filter((one) => M.isParentCandidate(split.name, split.startYear, one.name, one.year)).sort((a, b) => a.year - b.year);
    // Shows that have splits come first: the other seasons of the same one
    const parents = [...parentIds()].sort().map((parentId) => ({ id: parentId, name: [...known.values()].find(({ verdict }) => verdict?.parentId === parentId).verdict.parentName }))
      .filter((one) => M.sharesNameWord(split.name, one.name));
    let verdict = await tryAll(parents) || await tryAll(candidates(near));
    for (const query of verdict ? [] : M.shortQueries(split.name)) {
      if (capped || !alive()) break;
      const answer = await ask(`catalog/series/top/search=${encodeURIComponent(query)}`, alive);
      if (!Array.isArray(answer?.metas)) { failed = true; continue; }
      verdict = await tryAll(candidates(answer.metas.filter((one) => (one?.type ?? "series") === "series").map((one) => ({ id: one.id, name: one.name, year: M.startYear(one) }))));
      if (verdict) break;
    }
    if (!alive()) return;
    if (verdict) {
      const whole = await named(verdict, alive);
      // One that is still on gets more episodes
      const last = split.eps.reduce((day, ep) => Math.max(day, ep.day ?? -Infinity), -Infinity);
      if (alive()) await keep(id, { ...whole, onlySeason: M.onlySeason(split) }, Math.floor(host.now() / DAY) - last <= RECENT_DAYS ? SOONER : SPLIT);
    } else if (!failed) await keep(id, null, capped ? SOONER : NOT_SPLIT);
  };

  const self = {
    known(id) { return known.get(id)?.verdict; },
    resolve(titles) {
      const mine = era, alive = () => era === mine;
      const near = titles.filter((one) => IMDB.test(one?.id)).map(({ id, name, year }) => ({ id, name: name || "", year: Number(year) || null }));
      const all = turn.then(async () => {
        await load();
        for (const { id } of near) {
          if (!alive()) break;
          if (tried.has(id) || host.now() < (known.get(id)?.until ?? -Infinity)) continue;
          tried.add(id);
          await look(id, near, alive);
          while (homeless.length && alive()) {
            const child = homeless.pop();
            if (known.has(child)) continue; // (the one that asked for its parent: it has another by now)
            tried.add(child);
            await look(child, near, alive);
          }
        }
        return new Map(alive() ? near.filter(({ id }) => known.has(id)).map(({ id }) => [id, known.get(id).verdict]) : []);
      });
      turn = all.catch((error) => host.log("diary: split series:", error?.name, error?.message));
      return all.catch(() => new Map());
    },
    load,
    clear() {
      era++;
      [known, tried, shows, loading, turn, homeless] = [new Map(), new Set(), new Map(), null, Promise.resolve(), []];
    },
  };
  return self;
}
