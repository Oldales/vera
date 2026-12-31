import { veraDiaryContract } from "./contract.js";
import { veraDiaryMerge } from "./merge.js";

// The rules of the diary on this device, without IndexedDB: store.js loads the rows and the meta that something can touch,
// calls one of these in its transaction, and writes what changed. So everything here is at once and can be tested by
// itself (D:/vera-stats/fuzz runs it against the Worker). What each does and why is in store.js.
//
// createDiaryRows({ rows, meta, device, now, log }): rows are those loaded, meta a Map of the keys store.js always loads
// (salt, cursor, skew, outbox, alias:, viewer:, marker:).
//   changedRows    Map of "viewer id" -> the row, or null when it goes
//   changedMeta    Map of key -> value, null when it goes
export function createDiaryRows({ rows: loaded = [], meta: stored = new Map(), device, now, log = () => {} }) {
  const C = veraDiaryContract, M = veraDiaryMerge;
  const { NUMBERS, REJECT, isTombstone } = C;
  const keyOf = (viewer, id) => `${viewer} ${id}`;
  const missing = (v) => v == null;
  const without = (row, keys) => Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)));
  const hasSession = (row) => !isTombstone(row) && row.source !== "opinion";
  const joinClass = (...classes) => ["adult", "legacy", "clean"].find((one) => classes.includes(one));
  const madeOf = (row) => row.madeUnder || row.viewer;
  // A server can have the row's line: it was sent, or can be on its way
  const shared = (row) => row.adult === "clean" || !missing(row.seq) || (!missing(row.deletedAt) && !row.local);
  const partsOf = (row) => [
    hasSession(row) && "session", !missing(row.opinion) && "opinion", !missing(row.deletedAt) && "delete",
  ].filter(Boolean);
  const SESSION = ["titleId", "videoId", "season", "episode", "type", "name", "day", "start", "end", "seconds", "duration",
    "year", "runtime", "cast", "directors", "genres", "finished", "source"];

  const rows = new Map();
  const changedRows = new Map(), changedMeta = new Map();
  const add = (list) => { for (const row of list) if (!rows.has(keyOf(row.viewer, row.id)) && !changedRows.has(keyOf(row.viewer, row.id))) rows.set(keyOf(row.viewer, row.id), row); };
  add(loaded);

  const get = (key) => (changedMeta.has(key) ? changedMeta.get(key) : stored.get(key)) ?? null;
  const aliases = new Map(); // from -> { to, heard }: asked for with every row
  const noteAlias = (key, value) => {
    if (!key.startsWith("alias:")) return;
    if (value) aliases.set(key.slice(6), value);
    else aliases.delete(key.slice(6));
  };
  for (const [key, value] of stored) noteAlias(key, value);
  const set = (key, value) => { changedMeta.set(key, value ?? null); noteAlias(key, value); };
  const metaKeys = (prefix) => [...new Set([...stored.keys(), ...changedMeta.keys()])]
    .filter((key) => key.startsWith(prefix) && get(key) !== null).map((key) => key.slice(prefix.length));
  const skew = () => get("skew") || 0;
  const cursor = () => get("cursor") || 0;
  const ops = () => get("outbox") || [];
  const sameOp = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const queue = (list) => set("outbox", list);
  const record = (viewer) => get(`viewer:${viewer}`) || {};
  const alias = (viewer) => aliases.get(viewer);

  // false: the row isn't one the contract knows, and what is there stays
  const put = (viewer, id, row) => {
    const key = keyOf(viewer, id);
    if (!row) {
      if (rows.delete(key)) changedRows.set(key, null);
      return true;
    }
    const valid = C.validateLine(row);
    if (!valid.ok) { log("diary: a row was left as it is:", valid.reason); return false; }
    rows.set(key, row);
    changedRows.set(key, row);
    return true;
  };

  // Every viewer on the way to the kept one, itself first
  const way = (viewer) => {
    const list = [viewer];
    for (let next = alias(viewer); next && !list.includes(next.to); next = alias(next.to)) list.push(next.to);
    return list;
  };
  const kept = (viewer) => way(viewer).pop();
  const heardWay = (viewer) => {
    const list = [viewer];
    for (let next = alias(viewer); next?.heard && !list.includes(next.to); next = alias(next.to)) list.push(next.to);
    return list;
  };
  // The ids that are read together as this viewer. A viewer who was merged into another one meanwhile (what plays keeps the
  // id it started with) is that one
  const family = (viewer) => {
    const own = kept(viewer);
    return [own, ...[...aliases.keys()].filter((from) => from !== own && kept(from) === own)];
  };
  const group = (viewer, id) => family(viewer).map((one) => rows.get(keyOf(one, id))).filter(Boolean);

  // When everything of an id was deleted, in server time; 0: never
  const cutOf = (viewer) => ops().reduce((cut, op) => (op.op === "deleteAll" && op.viewers.includes(viewer)
    ? Math.max(cut, op.serverAt ?? op.at + skew()) : cut), record(viewer).deletedAt || 0);
  const checked = (row) => M.mergeLines(null, row, { cutOf, skew: skew() });

  const addStubs = (row, more) => {
    const list = [...(row.streamStubs || [])];
    for (const stub of more || []) {
      const same = list.findIndex((one) => one.text === stub.text);
      if (same >= 0) { if (stub.cut) list[same] = { ...list[same], cut: true }; }
      else if (list.length < NUMBERS.STUBS) list.push(stub);
      else list[NUMBERS.STUBS - 1] = { ...list[NUMBERS.STUBS - 1], cut: true };
    }
    return list.length ? { ...row, streamStubs: list } : row;
  };

  const write = (row, part, fields = {}, also = []) => C.written(row, part, { now: now(), device, fields, also });
  const labelled = (line) => Object.fromEntries(["titleId", "type", "name"].map((key) => [key, line[key]]));
  // An opinion or a class goes to a row that must stay here first, then to the viewer's own
  const target = (viewer, found) => found.find((row) => !isTombstone(row) && row.adult !== "clean")
    || found.find((row) => row.viewer === viewer);

  const patchSession = (named, id, rawId, given, { again = false } = {}) => {
    const viewer = kept(named);
    const found = group(viewer, id);
    const cut = cutOf(viewer);
    if (found.some((row) => !missing(row.deletedAt))) return "over";
    const played = found.filter(hasSession);
    if (!played.length && (again || (cut && given.start + skew() <= cut))) return "over";
    const row = played.find((one) => one.adult !== "clean") || played[0] || target(viewer, found);
    const fields = Object.fromEntries(SESSION.filter((key) => !missing(given[key])).map((key) => [key, given[key]]));
    const joined = joinClass(...found.map((one) => one.adult), given.adult) || "legacy";
    let out = row ? { ...row } : { id, viewer, adult: joined };
    if (!row && joined === "legacy") out.classPending = true;
    if (row && row.adult === "clean" && joined !== "clean") {
      out.adult = "legacy";
      out.classPending = true;
      out.seq ??= 0;
    }
    if (joined === "adult") delete out.classPending;
    out = addStubs(out, given.streamStubs);
    if (!row || !hasSession(row)) {
      // The rating on it stays its writer's
      if (row && !missing(row.opinion) && !row.opinionBy && row.device !== device) out.opinionBy = row.device;
      if (out.opinionBy === device) delete out.opinionBy;
      Object.assign(fields, { device, source: given.source || "vera", finished: !!given.finished });
    }
    out = write(out, "session", fields, found.filter((one) => one !== row));
    out.rawId ??= rawId;
    return put(out.viewer, id, out) ? "saved" : "refused";
  };

  // rawId null: the row is named by its opaque id
  const patchOpinion = (by, id, named, given) => {
    const viewer = kept(by);
    const found = group(viewer, id);
    const rawId = named || found.find((row) => row.rawId)?.rawId || null;
    if (!found.length && !rawId) return false;
    if (given.opinion === "" && found.every((row) => missing(row.opinion))) return true;
    const live = found.filter((row) => !isTombstone(row));
    const row = target(viewer, found);
    const stamp = missing(given.opinionAt) ? {} : { opinionAt: given.opinionAt };
    const others = found.filter((one) => one !== row);
    let base = row, fields = { opinion: given.opinion, ...stamp };
    if (!row && !rawId) return false;
    if (!row || (isTombstone(row) && given.opinion !== "")) {
      const adult = joinClass(...live.map((one) => one.adult), given.adult) || "legacy";
      const whole = {
        ...labelled(live[0] || given), day: "", start: 0, end: 0, seconds: 0, finished: false, editedAt: now(), device,
        source: "opinion", adult, ...(adult === "legacy" ? { classPending: true } : {}),
      };
      base = row || { id, viewer, ...whole };
      fields = { ...whole, ...fields };
    }
    const out = write(base, "opinion", fields, others);
    out.rawId ??= rawId;
    return put(out.viewer, id, out);
  };

  // lines: [{ id, rawId }], the deleted one first
  const remove = (named, lines) => {
    const viewer = kept(named);
    const known = group(viewer, lines[0].id).some(shared);
    let ok = true;
    lines.forEach(({ id, rawId }, at) => {
      const found = group(viewer, id);
      for (const row of found.length ? found : [{ id, viewer, rawId }]) {
        const { local, ...out } = write(row, "delete", {}, found.filter((one) => one !== row));
        out.rawId ??= rawId;
        if (!shared(row) && !(at && known)) out.local = true;
        if (!put(row.viewer, id, out)) ok = false;
      }
    });
    return ok;
  };

  // again: { id, rawId } of rawAgain, null for a row that has no rawId
  const reclassify = (viewer, id, looked, again) => {
    const live = group(viewer, id).filter((row) => !isTombstone(row));
    if (!live.length) return false;
    // One title: 18+ in one row is 18+ in all of them
    const adult = live.some((row) => row.adult === "adult") ? "adult" : looked;
    // (what plays under a viewer who was merged away meanwhile is on the kept one's row)
    const own = live.some((row) => row.viewer === viewer);
    let ok = true;
    const save = (row) => { if (!put(row.viewer, row.id, row)) ok = false; };
    const known = (row) => row.adult === "clean" || !missing(row.seq);
    // One that only this device has goes along to the other id: beside a delete it would be read as deleted
    const moves = again && live.some(known);
    for (const row of live) {
      const plain = without(row, ["classPending", "streamStubs"]);
      // Looked up, and it stays unknown; or another viewer's, who has a lookup of its own coming
      const settled = row.adult !== "legacy" || !row.classPending
        || (own && row.viewer !== viewer && (adult === "legacy" || !!row.streamStubs));
      if (adult !== "adult" && settled) continue;
      if (adult === "clean") {
        const { local, ...rest } = plain;
        save({ ...rest, adult, ...(local ? { unsent: [...new Set([...(row.unsent || []), "delete"])] } : {}) });
      } else if (adult === "legacy") {
        save(without(row, ["classPending"]));
      } else if (known(row) || (moves && row.rawId && !rows.has(keyOf(row.viewer, again.id)))) {
        // It stays here under another id, without the delete of a rating that had come back
        const copy = without(plain, ["seq", "local", "rejected", "deletedAt", "serverDeletedAt", "deletedAfter"]);
        if (again && row.rawId && !rows.has(keyOf(row.viewer, again.id))) {
          save({ ...copy, ...again, adult, unsent: partsOf(copy) });
        }
        if (known(row)) save(write(row, "delete", {}, live.filter((one) => one !== row)));
        else put(row.viewer, row.id, null);
      } else save({ ...plain, adult });
    }
    return ok;
  };

  // The lines made under that id. waited: something went that was unsent on a row the Worker has a line of, so what that
  // hid has to be pulled again
  const removeBefore = (made, cut) => {
    let count = 0, waited = false;
    for (const row of [...rows.values()]) {
      if (madeOf(row) !== made || isTombstone(row)) continue;
      const left = M.mergeLines(null, row, { cutOf: () => cut, skew: skew() });
      if (left && partsOf(left).length === partsOf(row).length) continue;
      if (!missing(row.seq) && row.unsent?.some((part) => part !== "delete" && !left?.unsent?.includes(part))) waited = true;
      put(row.viewer, row.id, left);
      count++;
    }
    return { count, waited };
  };

  const deleteAll = (viewer) => {
    const own = family(viewer);
    const made = [...rows.values()].filter((row) => row.madeUnder && own.includes(row.viewer)).map((row) => row.madeUnder);
    const viewers = [...new Set([...own, ...made])], at = now();
    queue([...ops(), { op: "deleteAll", viewers, at }]);
    if (viewers.map((one) => removeBefore(one, at + skew())).some((one) => one.waited)) set("cursor", 0);
    return true;
  };

  const merged = (from, to) => {
    if (from === to || alias(from) || way(to).includes(from)) return;
    set(`alias:${from}`, { to, heard: false });
    queue([...ops(), { op: "rekeyViewer", from, to }]);
  };

  const cutNow = ({ viewer, deletedAt }) => {
    if (!deletedAt) return false;
    const had = record(viewer);
    set(`viewer:${viewer}`, { ...had, deletedAt: Math.max(had.deletedAt || 0, deletedAt) });
    return removeBefore(viewer, deletedAt).waited;
  };

  // What stays of a viewer's row once the Worker let go of all it had of them up to emptiedSeq: a delete, or nothing (null)
  const leftOf = (row, emptiedSeq) => {
    if (!emptiedSeq || missing(row.seq) || row.seq > emptiedSeq || row.unsent || isTombstone(row)) return row;
    return missing(row.deletedAt) ? null : M.mergeLines(null, row, { cutOf: () => Infinity, skew: skew() });
  };
  const emptied = ({ viewer, emptiedSeq }) => {
    for (const row of [...rows.values()]) {
      if (row.viewer !== viewer) continue;
      const left = leftOf(row, emptiedSeq);
      if (left !== row) put(viewer, row.id, left);
    }
  };

  // Rows refused for a deleted viewer go again once the viewer they lead to isn't
  const allow = (viewer) => {
    for (const row of [...rows.values()]) {
      if (row.rejected !== REJECT.VIEWER_DELETED) continue;
      const list = heardWay(madeOf(row));
      if (list.includes(viewer) && record(list[list.length - 1]).state !== "deleted") put(row.viewer, row.id, without(row, ["rejected"]));
    }
  };

  const hear = ({ from, to }) => {
    set(`alias:${from}`, { to, heard: true });
    // Merged here the other way round: the Worker's counts
    for (let one = to, seen = new Set(); alias(one) && !seen.has(one); one = alias(one).to) {
      seen.add(one);
      if (alias(one).to === from) { set(`alias:${to}`, null); break; }
    }
    allow(from);
  };

  const pulled = (line, rawIdOf) => {
    const { viewer, id } = line;
    const mine = rows.get(keyOf(viewer, id)) || null;
    // (undefined: store.js hasn't looked it up yet, and starts over)
    const rawId = isTombstone(line) || mine?.rawId ? null
      : metaRaw(id) ?? rawIdOf(line);
    const out = M.mergeLines(mine, { ...line, rawId: rawId ?? null }, { pulled: true, cutOf, skew: skew(), device });
    put(viewer, id, out);
    for (const row of group(kept(viewer), id)) {
      if (row.viewer === viewer || !row.unsent) continue;
      const known = C.settled(row, line, { device, skew: skew() });
      if (!known.unsent) known.seq = Math.max(row.seq || 0, line.seq);
      put(row.viewer, id, known);
    }
  };
  // Another row of the same id knows what it was made from
  const metaRaw = (id) => {
    for (const viewer of linked()) {
      const rawId = rows.get(keyOf(viewer, id))?.rawId;
      if (rawId) return rawId;
    }
    return null;
  };
  // Every id that an alias here names
  const aliasList = () => [...aliases];
  const linked = () => [...new Set([...aliases].flatMap(([from, { to }]) => [from, to]))];

  const homeOf = (row) => { const to = alias(madeOf(row)); return to?.heard ? to.to : madeOf(row); };
  const astray = (row) => homeOf(row) !== row.viewer && !row.unsent && !row.local && !(row.seq > cursor());
  const drop = () => {
    for (const row of [...rows.values()]) {
      if (!astray(row)) continue;
      const home = homeOf(row);
      put(row.viewer, row.id, null);
      const other = rows.get(keyOf(home, row.id));
      // This server never heard of the merge (it went the other way there, or it has no room for it): it has the line
      // where it was made, and said nothing of it because it is as it was sent. Unless it let go of all of that viewer's
      if (!other && !alias(madeOf(row))?.heard) {
        const left = leftOf({ ...without(row, ["madeUnder"]), viewer: home }, record(home).emptiedSeq);
        if (left) put(home, row.id, left);
      }
      if (!other) continue;
      let out = { ...other, rawId: other.rawId ?? row.rawId ?? null };
      if (!isTombstone(other) && !isTombstone(row)) {
        out = addStubs(out, row.streamStubs);
        out.adult = joinClass(other.adult, row.adult);
        if (row.classPending && out.adult === "legacy") out.classPending = true;
        if (out.adult !== "legacy") delete out.classPending;
        if (hasSession(out) && hasSession(row)) {
          for (const key of ["cast", "directors", "genres", "videoId"]) if (missing(out[key]) && !missing(row[key])) out[key] = row[key];
        }
      }
      put(home, row.id, out);
    }
  };

  // rawIdOf(line): what a pulled line was made from, or null
  const apply = ({ lines = [], viewers = [], aliases: heard = [], markers = [], upto, more = false }, rawIdOf) => {
    let redo = false;
    for (const one of viewers) if (cutNow(one)) redo = true;
    for (const one of viewers) emptied(one);
    const order = (kind, list) => list.map((one) => ({ kind, one, seq: one.seq }));
    const all = [...order("alias", heard), ...order("line", lines), ...order("viewer", viewers), ...order("marker", markers)];
    for (const { kind, one } of all.sort((a, b) => a.seq - b.seq)) {
      if (kind === "alias") hear(one);
      else if (kind === "line") pulled(one, rawIdOf);
      else if (kind === "viewer") {
        const { deletedAt } = record(one.viewer);
        set(`viewer:${one.viewer}`, {
          state: one.state ?? null, stateAt: one.stateAt ?? 0, deletedAt: deletedAt || 0, emptiedSeq: one.emptiedSeq || 0,
        });
        if (one.state !== "deleted") allow(one.viewer);
      } else set(markerKey(one), one.at);
    }
    set("cursor", redo ? 0 : upto);
    const again = redo || more;
    if (!again) drop();
    return { changed: changedRows.size, more: again };
  };
  const markerKey = ({ viewer, name, device: by }) => `marker:${viewer}:${name}${by ? `:${by}` : ""}`;

  const OWN = { session: "editedAt", opinion: "opinionAt", delete: "deletedAt" };
  // Something of the row that may be sent and wasn't
  const waits = (row) => {
    if (row.rejected || !row.unsent) return false;
    const line = C.wireLine(row);
    return !!line && row.unsent.some((part) => !missing(line[OWN[part]]));
  };

  const settle = (sent, results, { sentAt, now: at, prev, seq }, rawIdOf) => {
    let redo = false;
    const stamped = sent.map(({ line }) => C.stamped(line, { sentAt, now: at }));
    const added = [];
    queue(ops().flatMap((op) => {
      if (op.op !== "deleteAll" || missing(op.at)) return [op];
      const times = stamped.filter((line, i) => results[i]?.status === "accepted" && op.viewers.includes(line.viewer)).flatMap((line) => [
        line.opinionAt <= op.at ? line.serverOpinionAt : 0, line.start > 0 && line.start <= op.at ? line.serverStart : 0]);
      const serverAt = Math.max(0, ...times.filter(Boolean));
      if (!serverAt) return [op];
      const next = { op: "deleteAll", viewers: op.viewers, serverAt };
      added.push(next);
      return ops().some((one) => sameOp(one, next)) ? [op] : [op, next];
    }));
    for (const op of added) for (const viewer of op.viewers) if (removeBefore(viewer, op.serverAt).waited) redo = true;
    results.forEach((result, i) => {
      if (!result || !sent[i]) return;
      const { viewer, line } = sent[i];
      const row = rows.get(keyOf(viewer, line.id));
      if (!row) return;
      if (result.status === "accepted") {
        const known = { ...C.settled(row, stamped[i], { device, skew: skew() }), seq: result.seq };
        const left = checked(known);
        // What went can have hidden what the Worker's line has
        if (["opinionAt", "start"].some((key) => known[key] && !left?.[key])) redo = true;
        put(viewer, line.id, left);
      } else if (result.status === "rejected") {
        const wire = C.wireLine(row);
        if (Object.values(OWN).every((own) => wire?.[own] === line[own])) put(viewer, line.id, { ...row, rejected: result.reason });
      }
    });
    if (redo) set("cursor", 0);
    else if (cursor() === prev) {
      apply({ lines: results.filter((one) => one?.line).map((one) => one.line), upto: seq }, rawIdOf);
    }
  };

  const HIDING = ["hideViewer", "restoreViewer"];
  const addOp = (op) => {
    // (hidden and back again: only the last of it counts)
    const list = ops().filter((one) => sameOp(one, op) || !(HIDING.includes(op.op) && HIDING.includes(one.op) && one.viewer === op.viewer));
    queue(list.some((one) => sameOp(one, op)) ? list : [...list, op]);
  };
  const opDone = (op, answer) => {
    const at = ops().findIndex((one) => sameOp(one, op));
    if (at >= 0) queue(ops().filter((_, i) => i !== at));
    if (answer.full) return;
    if (op.op === "deleteAll") {
      for (const viewer of op.viewers) cutNow({ viewer, deletedAt: answer.deletedAt });
      set("cursor", 0);
    } else if (op.op === "hideViewer" || op.op === "restoreViewer") {
      set(`viewer:${op.viewer}`, { ...record(op.viewer), state: op.op === "hideViewer" ? "hidden" : "restored", stateAt: answer.now });
    } else if (op.op === "mark") set(markerKey({ viewer: op.viewer, name: op.marker, device: op.device }), answer.at);
  };

  // All rows are loaded. idOf(rawId): its id under the new salt
  const rehash = (salt, idOf) => {
    const fresh = salt !== (get("salt") || "");
    const all = [...rows.values()];
    if (fresh) for (const row of all) put(row.viewer, row.id, null);
    for (const row of all) {
      if (fresh && missing(row.rawId)) continue;
      const next = without(row, ["seq", "rejected", "unsent"]);
      // Another device can send its clean copy of a row that waits here to the new server too
      if (!missing(row.seq) && !isTombstone(row) && row.adult !== "clean") next.seq = 0;
      next.unsent = partsOf(row);
      if (fresh) next.id = idOf(row.rawId);
      put(next.viewer, next.id, next);
    }
    const front = [], queued = ops();
    const ahead = (op) => { if (![...front, ...queued].some((one) => sameOp(one, op))) front.push(op); };
    const viewers = metaKeys("viewer:");
    for (const viewer of viewers) {
      const { emptiedSeq, ...rest } = record(viewer);
      if (rest.deletedAt) ahead({ op: "deleteAll", viewers: [viewer], serverAt: rest.deletedAt });
      set(`viewer:${viewer}`, rest);
    }
    for (const [from, { to }] of [...aliases]) {
      set(`alias:${from}`, { to, heard: false });
      if (!queued.some((op) => op.op === "rekeyViewer" && op.from === from)) ahead({ op: "rekeyViewer", from, to });
    }
    for (const viewer of viewers) if (["hidden", "deleted"].includes(record(viewer).state)) ahead({ op: "hideViewer", viewer });
    for (const key of metaKeys("marker:")) {
      const [viewer, marker, by] = key.split(":");
      ahead({ op: "mark", viewer, marker, ...(by ? { device: by } : {}), serverAt: get(`marker:${key}`) });
    }
    queue([...front, ...queued]);
    set("cursor", 0);
    set("salt", salt);
  };

  // What the pages read
  const read = (viewer, id) => {
    const found = group(viewer, id);
    return found.length ? M.asOne(kept(viewer), found, skew()) : null;
  };
  const readAll = (viewer) => [...new Set(family(viewer).flatMap((one) => [...rows.values()].filter((row) => row.viewer === one).map((row) => row.id)))]
    .map((id) => read(viewer, id)).filter(Boolean);

  return {
    rows, changedRows, changedMeta, add, get, set, ops, skew, cursor, kept, family, linked, aliasList, group, cutOf, waits, homeOf, astray,
    patchSession, patchOpinion, remove, reclassify, removeBefore, deleteAll, merged, apply, settle, addOp, opDone, rehash, read, readAll,
  };
}
