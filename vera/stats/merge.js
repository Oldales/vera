import { veraDiaryContract } from "./contract.js";

// The one merge the plugin and the sync Worker share. One namespaced object, because the Worker's files are joined as
// plain script (vera/sync/worker/common.js already owns names like `same` and `bytes`).
// Proved in WatchDiarySpec (join, converges, counted_any_order).
//
//   mergeLines(mine | null, theirs, { pulled, cutOf, skew, device }) -> line | null
//     Two copies of one [viewer, id]: on the Worker (its line and one it is sent, or two that a viewer merge brings
//     together), and on a device its row and a pulled line (pulled: true). Never two rows of the device: those stay apart
//     (store.js, THE ROWS OF ONE LINE). First each field group is joined on its own, then what a delete covers goes (null:
//     nothing is left):
//       session fields  the newest editedAt; a tie goes to the higher editedBy || device, then to what was written (end,
//                       seconds, finished, the rest), so two devices never keep different copies
//       opinion fields  the newest opinionAt; a tie goes to the clear (""), then to the device, then to "like"
//       deletedAt       the latest, and it is never taken off again
//       then            a row with a deletedAt has no session, however late one arrives. A like or dislike strictly newer
//                       than the delete makes it an opinion-only line; else it is a tombstone (contract.js, isTombstone),
//                       which keeps a clear newer than the delete
//     An opinion-only line made of a session: source "opinion", device the opinion's writer (so no opinionBy), day "", start,
//     end, seconds and serverEnd 0, finished false, editedAt = opinionAt, serverEditedAt = serverOpinionAt when it has one,
//     serverStart as it was (0 without). It keeps titleId, type, name and adult, and what isn't merged: id, viewer,
//     madeUnder, seq, rawId, local. No other session field stays, and "session" is never unsent.
//     The Delete all of the id the line was made under (madeUnder, else viewer) covers a session when start <= deletedAt,
//     and an opinion when opinionAt <= deletedAt.
//     cutOf(id): that id's own Delete all in server time, 0 when it has none. A tombstone is never checked against one: which
//     id it was made under isn't known. Nor is what a row becomes next to a pulled tombstone: the row was checked before, and
//     the tombstone's clear stays on the Worker.
//     mine null: a pulled line with no row here, or a row whose server time was only learned now (store.js, apply and
//     settle). Nothing is merged, only what a delete covers goes.
//     madeUnder: a pulled line's always, also when it has none; mine stays only next to a pulled tombstone. On the Worker the
//     id with the older Delete all, with equal ones the kept viewer. What the Delete all of that id covers goes.
//     Times are always compared in server time: a part's own, or the guess that contract.js (TIMES) makes for one that has
//     none (on the Worker every part has it). The winner brings its stamps along, all kinds. serverStart is the one accepted
//     first: a pulled line's, else the row's; of two on the Worker the earlier. 0 is none, so a rating without a session never
//     takes the start of one away, and serverEnd follows it. seq is never compared, the answer keeps the higher.
//     pulled: theirs is the Worker's answer, which has merged every part it accepted from here already. First of all
//     mine = veraDiaryContract.settled(mine, theirs, { device, skew }): the answer to an upload can have been lost, and then
//     the guess alone could take this device's older write for the newer one. It also makes sure that what wins here wins
//     on the Worker. Then what a delete covers goes from mine, before anything is joined: with a new skew the guess for a
//     waiting like can fall under a Delete all, and it may not take the place of a clear that the Worker's tombstone still
//     has. After that a session or an opinion is compared only when mine.unsent names it; any other takes theirs,
//     also when theirs has none. Two writes of one device (the same editedBy || device, or opinionBy || device) need no
//     guess: mine wins when its …After is at or past their server time, else the later own stamp does.
//     deletedAt is always compared, or a delete the server lost would be lost here too: when mine is the later one,
//     "delete" is unsent again. The answer's unsent names the parts where mine won.
//     The Worker never calls settled (no device is given): it has every time.
//     adult: the row is "clean" only when both copies are, else "adult" beats "legacy". So a like that has to stay here
//     isn't sent because another device found the title clean. A tombstone has no class: the other copy's counts.
//     classPending and streamStubs stay as mine has them. Nothing is moved to a new id for a class (that is reclassify's).
//     rejected stays while something is still unsent.
//     local goes: a pulled line shows that a server has it. The delete is unsent then, when the row has one that wins.
//     name and type are labels, not merged: the session's, else the opinion's; a device takes the pulled ones. cast,
//     directors, genres and a plain videoId may have been left out to fit LINE_BYTES (wireLine), so a device keeps its own when
//     the pulled session has none.
//   asOne(viewer, rows, skew) -> line | null
//     The rows of one id that a device reads as one line of `viewer`, to show and to count. Never stored and never sent:
//     the Worker's own join of them can still turn out differently. Joined as above, with every part compared, sent or not,
//     and serverStart as on the Worker. What each row's own Delete all covers is gone from it already. A `local` row's delete
//     is only its own: next to another row it counts for nothing but its opinion, or one that no server hears of would hide
//     what the other devices show. The answer has the rows' rawId and no seq, unsent, local, rejected or madeUnder.
//   overlaps(a, b, skew) -> boolean
//     Same viewer, same video (veraDiaryContract.videoOf), and start..end overlap in server time (two devices, or a retry
//     the join missed). A line's end is its start in server time + end - start.
//   countOnce(lines, skew) -> lines
//     The lines to count: overlapping playback of one video by one viewer counts once. Sorted by start, then one sweep
//     that carries the latest end, because pairs alone miss A-B-C where only the neighbours touch. A group
//     comes back as its first line, with the time that all of them played together.
//   timeOf(line, "session" | "opinion" | "delete", skew) -> number | null
//     When that part was written, in server time, or the guess of contract.js (TIMES). null: the line has no such part.
export const veraDiaryMerge = (() => {
  const C = veraDiaryContract;
  const OPINION = ["opinion", "opinionAt", "opinionBy", "serverOpinionAt", "opinionAfter"];
  const DELETE = ["deletedAt", "serverDeletedAt", "deletedAfter"];
  const ROW = ["id", "viewer", "rawId", "seq", "local"]; // what no part owns
  const PARTS = {
    session: ["editedAt", "serverEditedAt", "editedAfter"],
    opinion: ["opinionAt", "serverOpinionAt", "opinionAfter"],
    delete: ["deletedAt", "serverDeletedAt", "deletedAfter"],
  };
  const REST = ["name", "duration", "year", "runtime", "cast", "directors", "genres"]; // breaks the last tie of two sessions
  const MAY_BE_CUT = ["cast", "directors", "genres", "videoId"]; // (wireLine)
  const missing = (v) => v == null;
  const only = (line, keys) => Object.fromEntries(keys.filter((key) => !missing(line[key])).map((key) => [key, line[key]]));
  const without = (line, keys) => Object.fromEntries(Object.entries(line).filter(([key]) => !keys.includes(key)));
  const hasSession = (line) => line.source !== "opinion" && !C.isTombstone(line);
  const hasOpinion = (line) => !missing(line.opinion);
  const hasDelete = (line) => !missing(line.deletedAt);

  // Server time, or the guess of contract.js (TIMES) for a part that has none. The Worker's lines always have it
  const timeOf = (line, part, skew) => {
    const [own, server, after] = PARTS[part];
    if (missing(line[own])) return null;
    return line[server] ?? Math.max(line[own] + skew, missing(line[after]) ? 0 : line[after] + 1);
  };
  const startOf = (line, skew) => line.serverStart || (line.start ? line.start + skew : 0);
  const writerOf = (line, part) => (part === "session" ? line.editedBy : line.opinionBy) || line.device || "";
  const madeOf = (line) => line.madeUnder || line.viewer;

  const RANK = {
    // (serverEnd last: one write can have been stamped twice, the second time when more of it was over)
    session: (l, skew) => [timeOf(l, "session", skew), writerOf(l, "session"), l.end, l.seconds, l.finished,
      JSON.stringify(REST.map((key) => l[key] ?? null)), l.serverEnd || 0],
    opinion: (l, skew) => [timeOf(l, "opinion", skew), l.opinion === "", writerOf(l, "opinion"), l.opinion === "like"],
    delete: (l, skew) => [timeOf(l, "delete", skew)],
  };
  // > 0: a is the later write of this part. The first difference decides
  const compare = (part, a, b, skew) => {
    const [x, y] = [RANK[part](a, skew), RANK[part](b, skew)];
    const i = x.findIndex((value, at) => value !== y[at]);
    return i < 0 ? 0 : x[i] > y[i] ? 1 : -1;
  };
  const latest = (part, rows, skew) => (rows.length ? rows.reduce((a, b) => (compare(part, b, a, skew) > 0 ? b : a)) : null);

  // … and why the server refused those, if it did
  const stillUnsent = (line, parts) => {
    const unsent = (line.unsent || []).filter((part) => parts.includes(part));
    return unsent.length ? { unsent, ...only(line, ["rejected"]) } : {};
  };
  // What a delete covers is taken off: the row's own, and a Delete all at `wiped` (0: none). null: nothing is left
  const strip = (line, wiped, skew) => {
    const dead = hasDelete(line);
    const opinion = hasOpinion(line) && timeOf(line, "opinion", skew) > Math.max(dead ? timeOf(line, "delete", skew) : 0, wiped);
    if (hasSession(line) && !dead && (!wiped || startOf(line, skew) > wiped)) {
      return opinion || !hasOpinion(line) ? line
        : { ...without(line, [...OPINION, "unsent", "rejected"]), ...stillUnsent(line, ["session", "delete"]) };
    }
    if (opinion && (line.opinion || !dead)) {
      return {
        ...only(line, [...ROW, "madeUnder", "titleId", "type", "name", "adult", "classPending", "streamStubs", ...DELETE]),
        ...without(only(line, OPINION), ["opinionBy"]),
        device: line.opinionBy || line.device, source: "opinion", day: "", start: 0, end: 0, seconds: 0, finished: false,
        editedAt: line.opinionAt, ...(missing(line.serverOpinionAt) ? {} : { serverEditedAt: line.serverOpinionAt }),
        serverStart: line.serverStart || 0, serverEnd: 0, ...stillUnsent(line, ["opinion", "delete"]),
      };
    }
    if (!dead) return null;
    return {
      ...only(line, [...ROW, ...DELETE, ...(opinion ? OPINION : [])]),
      ...(opinion ? { opinionBy: line.opinionBy || line.device } : {}),
      ...stillUnsent(line, ["delete", ...(opinion ? ["opinion"] : [])]),
    };
  };
  // … with the Delete all of the id the line was made under. Which one a tombstone was made under isn't known
  const covered = (line, cutOf, skew) => (C.isTombstone(line) ? strip(line, 0, skew) : strip(line, cutOf(madeOf(line)), skew));

  const joinClass = (...classes) => ["adult", "legacy", "clean"].find((one) => classes.includes(one));

  // One line of the parts that won. The session brings its fields and labels, else the opinion does
  const put = (session, opinion, gone) => {
    const out = {
      ...without(session || opinion || gone, [...OPINION, ...DELETE, "unsent"]), ...only(opinion || {}, OPINION), ...only(gone || {}, DELETE),
    };
    // Only named when it isn't the line's own device
    const by = opinion && writerOf(opinion, "opinion");
    if (by && by !== out.device) out.opinionBy = by;
    else delete out.opinionBy;
    return out;
  };
  // The start that was accepted first; 0 is none
  const firstStart = (out, rows) => {
    const starts = rows.map((row) => row.serverStart).filter(Boolean);
    if (starts.length) out.serverStart = Math.min(...starts);
    if (out.serverEnd && out.serverStart) out.serverEnd = Math.min(out.serverEnd, out.serverStart + out.end - out.start);
  };

  // Two lines of the Worker
  const joined = (a, b, cutOf) => {
    const rows = [a, b];
    const out = put(latest("session", rows.filter(hasSession), 0), latest("opinion", rows.filter(hasOpinion), 0), latest("delete", rows.filter(hasDelete), 0));
    const live = rows.filter((row) => !C.isTombstone(row));
    delete out.madeUnder;
    if (live.length) {
      out.serverStart = 0;
      firstStart(out, live);
      out.adult = joinClass(...live.map((row) => row.adult));
      // The id with the older Delete all, so that none covers more than it was pressed for
      const rank = (id) => [cutOf(id), id === out.viewer ? 0 : 1, id];
      const [made] = live.map(madeOf).sort((x, y) => {
        const [p, q] = [rank(x), rank(y)];
        return p[0] - q[0] || p[1] - q[1] || (p[2] < q[2] ? -1 : p[2] > q[2] ? 1 : 0);
      });
      if (made !== out.viewer) out.madeUnder = made;
    }
    if (!missing(a.seq) || !missing(b.seq)) out.seq = Math.max(a.seq || 0, b.seq || 0);
    // A clear that ends up on a tombstone is never asked of a Delete all
    const left = strip(out, 0, 0);
    return left && covered(left, cutOf, 0);
  };

  // A waiting write of this device against a pulled one. Of two of its own writes the stamps tell
  const beats = (part, mine, theirs, skew) => {
    const [own, server, after] = PARTS[part];
    if (part !== "delete" && missing(mine[server]) && writerOf(mine, part) === writerOf(theirs, part)) {
      if (!missing(mine[after]) && mine[after] >= theirs[server]) return true;
      if (mine[own] !== theirs[own]) return mine[own] > theirs[own];
    }
    return compare(part, mine, theirs, skew) > 0;
  };
  // A device's row and the Worker's line
  const taken = (row, theirs, { cutOf, skew, device }) => {
    const mine = C.settled(row, theirs, { device, skew });
    const left = covered(mine, cutOf, skew);
    const unsent = [];
    const choose = (part, there) => {
      const m = left && there(left) && (part === "delete" || left.unsent?.includes(part)) ? left : null;
      const t = there(theirs) ? theirs : null;
      if (!m || (t && !beats(part, m, t, skew))) return t;
      unsent.push(part);
      return m;
    };
    const [session, opinion, gone] = [choose("session", hasSession), choose("opinion", hasOpinion), choose("delete", hasDelete)];
    if (!session && !opinion && !gone) return null;
    const out = {
      ...without(put(session, opinion, gone), ["local", "madeUnder", "rejected", "classPending", "streamStubs"]),
      viewer: row.viewer, rawId: row.rawId ?? theirs.rawId ?? null, seq: Math.max(row.seq || 0, theirs.seq || 0),
      // A refusal was for what waited then, not for a delete that has to go out again
      ...(unsent.length && { unsent }), ...(unsent.some((part) => left.unsent?.includes(part)) && only(left, ["rejected"])),
      ...only(row, ["classPending", "streamStubs"]),
    };
    if (C.isTombstone(out)) return strip(without(out, ["classPending", "streamStubs"]), 0, skew);
    out.adult = joinClass(row.adult, theirs.adult);
    if (!C.isTombstone(theirs)) Object.assign(out, only(theirs, ["name", "type"]));
    if (session === theirs) for (const key of MAY_BE_CUT) if (missing(out[key]) && !missing(row[key])) out[key] = row[key];
    delete out.serverStart;
    if (!missing(theirs.serverStart ?? mine.serverStart)) out.serverStart = theirs.serverStart || mine.serverStart || 0;
    // Whose Delete all counts is the Worker's to say
    const made = C.isTombstone(theirs) ? row.madeUnder : theirs.madeUnder;
    if (made && made !== out.viewer) out.madeUnder = made;
    // Mine was checked before it was joined, and the clear of a tombstone never is
    return C.isTombstone(theirs) ? strip(out, 0, skew) : covered(out, cutOf, skew);
  };

  const mergeLines = (mine, theirs, { pulled = false, cutOf = () => 0, skew = 0, device } = {}) => {
    if (!mine) return covered(theirs, cutOf, skew);
    return pulled ? taken(mine, theirs, { cutOf, skew, device }) : joined(mine, theirs, cutOf);
  };

  const asOne = (viewer, all, skew = 0) => {
    // A delete that no server hears of is only its own row's
    const rows = all.some((row) => !row.local) ? all.map((row) => (row.local ? without(row, DELETE) : row)) : all;
    const named = (row) => !missing(row.titleId);
    const session = latest("session", rows.filter((row) => named(row) && hasSession(row)), skew);
    const opinion = latest("opinion", rows.filter(hasOpinion), skew);
    const gone = latest("delete", rows.filter(hasDelete), skew);
    // (a clear on such a row has nothing to be on by itself)
    if (!session && !gone && !(opinion && named(opinion))) return null;
    const live = rows.filter(named);
    const out = put(session, opinion, gone);
    if (named(out)) {
      firstStart(out, live);
      out.adult = joinClass(...live.map((row) => row.adult));
      if (live.some((row) => row.classPending)) out.classPending = true;
    }
    const line = strip({ ...out, viewer, rawId: rows.find((row) => row.rawId)?.rawId ?? null }, 0, skew);
    return line && without(line, ["seq", "unsent", "local", "rejected", "madeUnder"]);
  };

  const spanOf = (line, skew) => {
    const from = startOf(line, skew);
    return [from, from + Math.max(0, line.end - line.start)];
  };
  const sameVideo = (line) => JSON.stringify([line.viewer, C.videoOf(line)]);
  const overlaps = (a, b, skew = 0) => {
    if (!hasSession(a) || !hasSession(b) || !a.start || !b.start || sameVideo(a) !== sameVideo(b)) return false;
    const [[from, to], [since, until]] = [spanOf(a, skew), spanOf(b, skew)];
    return from < until && since < to;
  };
  // One group of lines that overlap, as WatchDiarySpec's addSpan: each adds only what it played outside the part that is
  // covered already, and a group is never shorter than its longest line. It is shown as its first line
  const asGroup = ({ lines, from, to, played }, skew) => {
    if (lines.length === 1) return lines[0];
    const [first] = lines, opinion = latest("opinion", lines.filter(hasOpinion), skew);
    const by = opinion && writerOf(opinion, "opinion");
    return {
      ...without(first, OPINION), ...without(only(opinion || {}, OPINION), ["opinionBy"]), ...(by && by !== first.device ? { opinionBy: by } : {}), end: first.start + Math.round(to - from),
      seconds: Math.round(played / 1000), finished: lines.some((line) => line.finished),
    };
  };
  const countOnce = (lines, skew = 0) => {
    const videos = new Map(), out = [];
    for (const line of lines) {
      // An estimate or an opinion has no time that could overlap
      if (!hasSession(line) || !line.start) { out.push(line); continue; }
      const key = sameVideo(line);
      if (!videos.has(key)) videos.set(key, []);
      const [from, to] = spanOf(line, skew);
      videos.get(key).push({ line, from, to, played: line.seconds * 1000 });
    }
    for (const spans of videos.values()) {
      spans.sort((a, b) => a.from - b.from || a.to - b.to || a.played - b.played || (a.line.id < b.line.id ? -1 : 1));
      let group = null;
      for (const { line, from, to, played } of spans) {
        if (group && from < group.to) {
          group.lines.push(line);
          group.played = Math.max(group.played + Math.max(0, played - (Math.min(group.to, to) - from)), played);
          group.to = Math.max(group.to, to);
        } else {
          if (group) out.push(asGroup(group, skew));
          group = { lines: [line], from, to, played };
        }
      }
      out.push(asGroup(group, skew));
    }
    return out;
  };

  return Object.freeze({ mergeLines, asOne, overlaps, countOnce, timeOf });
})();
