import { veraDiaryContract } from "./contract.js";
import { veraDiaryMerge } from "./merge.js";
import { veraSeriesMerge } from "./series-merge.js";

// Mirrors likes and dislikes into the diary.
//
// createStatsOpinions(host, parts)
//   rated({ viewer, title: { id, type, name }, kind, rating, stamp }) -> void
//     veraSignals.setRatingListener's listener (STATS_RATINGS_WIRING): called after vera/reco/signals.js saved a change. rating is what the title
//     has now ("like", "dislike" or "") and is what the diary gets; kind is only what was pressed, and anything but like,
//     dislike, clearLike and clearDislike is ignored ("Not interested" reports a change too).
//     Written twice with one stamp (one veraDiaryContract.nextStamp over all the rows of both lines): on the title's own row
//     (rawOpinion), which is the rating that lasts, and on the title's latest line, if there is one, as history. The
//     title's opinion is the newest over both (WatchDiarySpec, note). A clear also goes on the line that has the title's
//     newest opinion, when that is newer than the own row's or the own row has none: patchOpinion clears nothing on a row
//     without one, and that like would stay. Older lines keep theirs, as history. Deleting a line never moves its opinion
//     anywhere: the title's row already has it.
//     Both through store.patchOpinion, with the title's id, type and name. A row that is there keeps its class; a new one waits
//     for the title's details (classPending), which are asked for right after, and stays on the device until they are here.
//     A line that was found 18+ lives on under rawAgain: when there is a live row under that id, the rating goes there and
//     not to the id before.
//     Nothing is written when the diary already says so, or while Watch stats is off.
//   copyOnce(viewer) -> Promise<void>
//     The first launch: opinions still in the signal (60 days) go on the titles' own rows with their own old stamps, once per
//     viewer (MARKERS.OPINIONS), on whichever device comes first. None that a Delete all covers (copied_opinion_respects_delete).
//     Called once the diary knows whether another device did it: after a sync, or with Cloud sync off at the start and when
//     something plays.
//   set({ viewer, id, type, name, kind }) -> Promise<{ ok, reason? }>
//     A change made in History: through veraSearch.noteForYouSignal, and straight to the diary for an opinion the 60-day
//     signal has forgotten. Only "tt…" ids can have one. Also while Watch stats is off: what the page shows can be changed.
//     id is the merged show's for a split series, and the opinion that History shows is the newest over all of its ids
//     (veraSeriesMerge.idsOf over the diary's). So it is that one the change is compared with, not the one saved under id. A
//     like or dislike is written on id's own row and the show's latest line. A clear goes to the signal of every one of its
//     ids, and in the diary, with one stamp, for every id that has an opinion on the rows that rated clears for it, and on
//     the show's latest line. On id alone nothing would be written, and a like made on the split would stay, here, on the
//     split's title page and in For You (WatchDiarySpec, clearShow).
//     A clear of what the newest opinion isn't changes nothing.
//   reset() -> void      account switch
//   idle() -> Promise<void>      once everything told so far is done
export function createStatsOpinions(host, parts) {
  const C = veraDiaryContract, KINDS = ["like", "dislike", "clearLike", "clearDislike"];
  let era = 0, told = Promise.resolve(), copied = new Set(), own = false; // own: set() tells the signals, and writes it itself
  const on = () => !!host.settings()?.watchStats;
  const then = (body) => {
    const mine = era, alive = () => era === mine;
    told = told.then(() => (alive() ? body(alive) : null)).catch((error) => host.log("diary: a rating:", error?.name, error?.message));
    return told;
  };
  const live = (row) => !!row && !C.isTombstone(row);

  // The title's own row, by the raw id it lives under
  const ownRow = async (viewer, titleId) => {
    const raw = C.rawOpinion(titleId), again = await parts.store.get(viewer, C.rawAgain(raw));
    return live(again) ? { raw: C.rawAgain(raw), row: again } : { raw, row: await parts.store.get(viewer, raw) };
  };
  const newest = (rows, skew) => rows.filter((row) => row.opinion != null)
    .map((row) => ({ row, at: row.serverOpinionAt ?? row.opinionAt + skew }))
    .sort((a, b) => b.at - a.at || (a.row.opinion === "" ? -1 : b.row.opinion === "" ? 1 : 0))[0]?.row || null;

  const save = async ({ viewer, title, rating, stamp }, alive) => {
    const [own, all, skew] = [await ownRow(viewer, title.id), await parts.store.lines(viewer), await parts.store.meta("skew")];
    const lines = all.filter((row) => row.titleId === title.id && row.source === "vera" && live(row));
    if (!alive()) return;
    const was = newest([own.row, ...lines].filter(Boolean), skew || 0);
    if ((was?.opinion || "") === rating) return;
    const latest = lines.reduce((a, b) => (a && a.start >= b.start ? a : b), null);
    // (each once: the title's own row, its latest line, and for a clear the line whose like would show again)
    const rows = [...new Set([latest, rating === "" && was !== own.row ? was : null].filter(Boolean))];
    const [first, ...others] = [own.row || {}, ...rows];
    const type = title.type || latest?.type || own.row?.type;
    if (!type) { host.log("diary: a rating of a title without a type"); return; }
    const fields = {
      opinion: rating, opinionAt: C.nextStamp(first, "opinion", stamp, others), titleId: title.id, type,
      name: Array.from(title.name || latest?.name || own.row?.name || "").slice(0, C.NUMBERS.NAME_CHARS).join(""),
    };
    await parts.store.patchOpinion(viewer, own.raw, fields);
    for (const row of rows) if (alive()) await parts.store.patchOpinion(viewer, row.rawId || row.id, fields);
    if (alive()) classify(viewer, own.raw, fields);
  };
  // A new row isn't sent before its title is known to be clean. Not waited for: a lookup can take a while
  const classify = async (viewer, raw, { type, titleId }) => {
    const waits = async () => (await parts.store.get(viewer, raw))?.adult === "legacy";
    if (!(await waits())) return;
    const known = host.adultTitleClass(await parts.metaFetch.meta(type, titleId, { why: "record" }));
    if (known !== "unknown") await then(async (alive) => { if (await waits() && alive()) await parts.store.reclassify(viewer, raw, known); });
  };

  const change = async ({ viewer, id, type, name, kind }, alive) => {
    const FAILED = { ok: false, reason: "failed" }, cleared = { clearLike: "like", clearDislike: "dislike" }[kind], rating = cleared ? "" : kind;
    const [all, skew, ownOne] = [await parts.store.lines(viewer), await parts.store.meta("skew"), await ownRow(viewer, id)];
    if (!alive()) return FAILED;
    const rows = all.filter((row) => live(row) && row.titleId), ids = new Set([id, ...veraSeriesMerge.idsOf(rows.map((row) => row.titleId), id, parts.series.known)]);
    const show = rows.filter((row) => ids.has(row.titleId)), was = newest(show, skew || 0)?.opinion || "";
    if (cleared ? was !== cleared : was === rating) return { ok: true };
    // (the split's own like would go on in For You and on its title page)
    own = true;
    try {
      for (const one of cleared ? ids : [id]) if (!host.search().noteForYouSignal(viewer, { kind, type, id: one, name })?.ok) return FAILED;
    } finally { own = false; }
    const latest = show.filter((row) => row.source === "vera").reduce((a, b) => (a && a.start >= b.start ? a : b), null);
    const given = cleared ? [...ids].flatMap((one) => {
      const its = show.filter((row) => row.titleId === one && row.opinion);
      return [...its.filter((row) => row.source === "opinion"), newest(its, skew || 0) || []].flat();
    }) : [];
    const writes = new Map([latest, ...given].filter(Boolean).map((row) => [row.rawId || row.id, row]));
    if (!cleared) writes.set(ownOne.raw, ownOne.row || {});
    if (!writes.size) return { ok: true };
    const [first, ...others] = writes.values(), stamp = C.nextStamp(first, "opinion", host.now(), others);
    let kept = true;
    for (const [raw, row] of writes) {
      kept = alive() && await parts.store.patchOpinion(viewer, raw, {
        opinion: rating, opinionAt: stamp, titleId: row.titleId || id, type: row.type || type,
        name: Array.from(row.name || name || "").slice(0, C.NUMBERS.NAME_CHARS).join(""),
      }) && kept;
    }
    if (alive() && !cleared) classify(viewer, ownOne.raw, { type, titleId: id });
    return kept ? { ok: true } : FAILED;
  };

  const self = {
    rated({ viewer, title, kind, rating, stamp } = {}) {
      if (own || !on() || !KINDS.includes(kind) || !C.OPINIONS.includes(rating) || !viewer || !title?.id) return;
      then((alive) => save({ viewer, title, rating, stamp: Math.max(host.now(), Number(stamp) || 0) }, alive));
    },
    async set({ viewer, id, type, name, kind } = {}) {
      if (!viewer || !KINDS.includes(kind) || !/^tt\d+$/.test(id || "") || !["movie", "series"].includes(type)) return { ok: false, reason: "off" };
      let answer = { ok: false, reason: "failed" };
      await then(async (alive) => { answer = await change({ viewer, id, type, name, kind }, alive); });
      return answer;
    },
    copyOnce(viewer) {
      if (!viewer || copied.has(viewer) || !on()) return told;
      copied.add(viewer);
      const copy = async (alive) => {
        const current = host.viewers().current();
        // (somebody else by now: asked again at this one's next video)
        if (current?.id !== viewer || host.search().isKidsViewer()) { copied.delete(viewer); return; }
        if (await parts.sync.marker(viewer, C.MARKERS.OPINIONS)) return;
        const signals = host.signals().forYouSignalsFor(viewer, current.stremioId || null) || {};
        const [cut, skew] = [await parts.store.cutOf(viewer), await parts.store.meta("skew") || 0];
        let all = true;
        for (const [id, signal] of Object.entries(signals)) {
          const liked = host.taste().tasteIsExplicitLiked(signal), at = Number(liked ? signal.likedAt : signal.dislikedAt) || 0;
          if (!signal.type || !at || at + skew <= cut || (!liked && !host.taste().tasteIsExplicitDisliked(signal))) continue;
          const own = await ownRow(viewer, id);
          if (!alive()) return;
          const gone = (own.row && veraDiaryMerge.timeOf(own.row, "delete", skew)) || 0;
          if (own.row?.opinion != null || gone >= at + skew) continue;
          all = await parts.store.patchOpinion(viewer, own.raw, {
            opinion: liked ? "like" : "dislike", opinionAt: at, titleId: id, type: signal.type, name: String(signal.name || "").slice(0, C.NUMBERS.NAME_CHARS),
          }) && all;
          if (!alive()) return;
        }
        if (!all) { copied.delete(viewer); return; }
        // (last: copied twice is the same row with the same stamp, and an app killed in between copies again)
        // (every id that was merged into this one too: the marker only counts when all of them have it)
        for (const id of await parts.store.family(viewer)) if (alive() && !(await parts.sync.mark(id, C.MARKERS.OPINIONS)).at) copied.delete(viewer);
      };
      return then((alive) => copy(alive).catch((error) => {
        if (alive()) copied.delete(viewer); // (tried again)
        throw error;
      }));
    },
    idle() { return told; },
    reset() {
      era++;
      copied = new Set();
    },
  };
  return self;
}
