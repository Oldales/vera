// The watch diary: POST /diary, and `diary` along with a /sync (the API is in vera/stats/contract.js, the merge of two lines in
// vera/stats/merge.js, the tables in vera/sync/diary.sql). Proved in DiaryStoreSpec.lean: `recent` has the lines that changed
// last, a part the rest, and a job is what is done to every line and reaches a part when it is next opened.
//
// Unpacking and packing is what costs processing time here (10 ms a request on the free plan), so a request opens only so
// many parts, and always one. Lines of the others are answered "later". A save works everything out in memory and goes
// in only when nothing changed since it was read (rev, as in store.js).
const DIARY = veraDiaryContract, DIARY_N = DIARY.NUMBERS;
const DIARY_BODY = 512 * 1024;
const DIARY_OPEN = 32 * 1024; // characters of packed lines a request opens, or one part that has more
const DIARY_UNPACKED = 4 * 1024 * 1024; // a part never holds more
const DIARY_CROWDED = 4 * DIARY_N.RECENT_LINES; // so many recent lines, and the parts that are open take theirs too
const DIARY_TICK = 20; // accounts the hourly job looks at
const DIARY_ALL = JSON.stringify(Array.from({ length: DIARY_N.PARTS }, (_, part) => part));

// ---- What is stored, read ----

const diaryHead = (db, account) => db.prepare("SELECT rev, salt, seq, due, info, recent FROM diary_heads WHERE account = ?").bind(account);
/** The parts in `parts`, as many of them with their lines as fit in `open` (always: the first one does anyway), those that have
 *  waited longest for a job first. With something waiting (due) every part comes, those without their lines. */
const diaryParts = (db, account, parts, open = DIARY_OPEN, always = true) => db.prepare(
  "SELECT part, seq, done, CASE WHEN wanted AND ((before = 0 AND ?5) OR before + LENGTH(lines) <= ?3) THEN lines END AS lines FROM (" +
  "SELECT *, SUM(wanted * LENGTH(lines)) OVER (ORDER BY done, part) - LENGTH(lines) AS before FROM (" +
  "SELECT part, seq, done, lines, part IN (SELECT value FROM json_each(?2)) AS wanted FROM diary_parts WHERE account = ?1 AND part IN (" +
  "SELECT value FROM json_each(CASE WHEN EXISTS (SELECT 1 FROM diary_heads WHERE account = ?1 AND due IS NOT NULL) THEN ?4 ELSE ?2 END)" +
  "))) ORDER BY part",
).bind(account, JSON.stringify(parts), open, DIARY_ALL, always ? 1 : 0);
/** What a pull hands out: the parts from `from` on that were saved past the cursor or have a job waiting. */
const diaryPull = (db, account, { cursor = 0, part = 0 }) => db.prepare(
  "SELECT part, seq, done, CASE WHEN before < ?4 THEN lines END AS lines FROM (" +
  "SELECT part, seq, done, lines, SUM(LENGTH(lines)) OVER (ORDER BY part) - LENGTH(lines) AS before FROM diary_parts " +
  "WHERE account = ?1 AND part >= ?2 AND (seq > ?3 OR EXISTS (SELECT 1 FROM diary_heads WHERE account = ?1 AND due IS NOT NULL))" +
  ") ORDER BY part",
).bind(account, part, cursor, DIARY_N.PULL_BYTES);

// A pack is stored as the JSON of what vera/sync/pack.js makes of it, and goes out as it is
const diaryUnpack = async (text) => {
  const pack = JSON.parse(text);
  return Array.isArray(pack) ? pack : JSON.parse(await syncPack.json(pack, DIARY_UNPACKED));
};
const diaryList = (copies) => [...copies].map(([id, { seq, lines }]) => ({ id, seq, lines }));
const diaryPack = async (copies) => JSON.stringify(await syncPack.pack(diaryList(copies)));
const diaryCopies = async (text) => new Map((await diaryUnpack(text)).map(({ id, seq, lines }) => [id, { seq, lines }]));

const diaryBy = (rows, key) => new Map(rows.map((row) => [key(row), row]));
const diaryMarkKey = (m) => `${m.viewer} ${m.name} ${m.device}`;

/** An account's diary in memory. head: its row, or none yet. rows: of diaryParts, which was asked for `asked`.
 *  parts: part → null (it has none), { seq, done, text } or, once opened, { done, copies: id → { seq, lines }, had: id → the
 *  lines it had as stored }. One that isn't in there wasn't asked for. opened: the characters of packed lines opened so far. */
async function diaryState(db, account, head, rows, asked) {
  const info = head ? JSON.parse(head.info) : { viewers: [], aliases: [], markers: [], count: 0, jobs: [] };
  const known = !head || head.due !== null ? JSON.parse(DIARY_ALL) : asked;
  const found = new Map(rows.map(({ part, seq, done, lines }) => [part, { seq, done, text: lines }]));
  return {
    db, account, rev: head ? head.rev : null, salt: head ? head.salt : newDiarySalt(), seq: head ? head.seq : 0,
    viewers: diaryBy(info.viewers, (v) => v.viewer), aliases: diaryBy(info.aliases, (a) => a.from), markers: diaryBy(info.markers, diaryMarkKey),
    count: info.count, jobs: info.jobs, recent: head ? await diaryCopies(head.recent) : new Map(),
    parts: new Map(known.map((part) => [part, found.get(part) || null])),
    changed: !head, opened: 0, room: DIARY_OPEN, always: true,
  };
}
const newDiarySalt = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

// ---- Jobs: what is done to the lines of every id ----

const diaryMade = (line) => line.madeUnder || line.viewer;
/** The lines with one more, under a viewer that may have a line there already. */
function diaryPut(lines, line, cutOf) {
  const i = lines.findIndex((one) => one.viewer === line.viewer);
  if (i < 0) return [...lines, line];
  return lines.with(i, veraDiaryMerge.mergeLines(lines[i], line, { cutOf }));
}
const diaryJobs = {
  /** Delete all, for the ids it was pressed for: { wipe: [id], at }. */
  wipe: ({ wipe, at }, lines) => lines.flatMap((line) =>
    (wipe.includes(diaryMade(line)) ? veraDiaryMerge.mergeLines(null, line, { cutOf: () => at }) ?? [] : [line])),
  /** A viewer 30 days after it was hidden: { empty: id }. A tombstone names nothing and stays. */
  empty: ({ empty }, lines) => lines.flatMap((line) =>
    (line.viewer === empty ? veraDiaryMerge.mergeLines(null, line, { cutOf: () => Infinity }) ?? [] : [line])),
  /** One viewer merged into another: { move: id, to, cuts: [[id, its Delete all then]] }. */
  move({ move, to, cuts }, lines) {
    const moved = lines.find((line) => line.viewer === move);
    if (!moved) return lines;
    const at = new Map(cuts);
    const line = { ...moved, viewer: to, ...(DIARY.isTombstone(moved) ? {} : { madeUnder: diaryMade(moved) }) };
    return diaryPut(lines.filter((one) => one !== moved), line, (id) => at.get(id) || 0);
  },
};
function diaryDo(job, copy) {
  const kind = Object.keys(diaryJobs).find((name) => own(job, name));
  const lines = diaryJobs[kind](job, copy.lines);
  return same(lines, copy.lines) ? copy : { seq: job.seq, lines };
}
const diaryWaiting = (state, part) => state.jobs.filter((job) => job.seq > part.done);

/** The next save's number, for all that it changes. */
function diaryNext(state) {
  state.changed = true;
  return ++state.seq;
}
/** One change of every line, now for the recent ones. */
function diarySweep(state, job) {
  for (const [id, copy] of state.recent) {
    const after = diaryDo(job, copy);
    state.count += after.lines.length - copy.lines.length;
    state.recent.set(id, after);
  }
  state.jobs.push(job);
}

// ---- Parts ----

const diaryLast = (state) => state.jobs.at(-1)?.seq || 0;
/** A part with its lines, and its jobs done. */
async function diaryOpen(state, n) {
  let part = state.parts.get(n);
  if (part?.copies) return part;
  if (part === undefined || (part && part.text === null)) {
    const { results } = await state.db.prepare("SELECT done, lines AS text FROM diary_parts WHERE account = ? AND part = ?").bind(state.account, n).all();
    part = results[0] || null;
  }
  state.opened += part?.text.length || 0;
  const copies = part ? await diaryCopies(part.text) : new Map();
  const had = new Map([...copies].map(([id, copy]) => [id, copy.lines.length]));
  if (part) {
    const jobs = diaryWaiting(state, part);
    for (const [id, copy] of copies) copies.set(id, jobs.reduce((c, job) => diaryDo(job, c), copy));
  }
  const opened = { done: part ? part.done : 0, copies, had };
  state.parts.set(n, opened);
  return opened;
}
/** The same for a part that the request itself has no use for: null when that would be too much on top of what is open. */
async function diaryMore(state, n) {
  const first = state.always && !state.opened;
  let part = state.parts.get(n);
  if (part === undefined || (part && !part.copies && part.text === null)) {
    const { results: [row] } = await state.db.prepare(
      "SELECT seq, done, CASE WHEN LENGTH(lines) <= ? THEN lines END AS text FROM diary_parts WHERE account = ? AND part = ?",
    ).bind(first ? DIARY_UNPACKED : state.room - state.opened, state.account, n).all();
    state.parts.set(n, part = row || null);
  }
  const fits = !part || part.copies || (part.text !== null && (first || state.opened + part.text.length <= state.room));
  return fits ? diaryOpen(state, n) : null;
}
const diaryOpenNow = (part) => part === null || (part !== undefined && (!!part.copies || part.text !== null));

/** An open part as it is saved: its jobs done, and without what `recent` has, for that copy is an older one. The count of lines
 *  is of what is stored, so it follows here. */
function diaryCatchUp(state, part) {
  for (const [id, copy] of [...part.copies]) {
    if (!state.recent.has(id)) state.count += copy.lines.length - part.had.get(id);
    if (state.recent.has(id) || !copy.lines.length) { part.copies.delete(id); part.had.delete(id); }
    else part.had.set(id, copy.lines.length);
  }
  part.done = diaryLast(state);
  part.save = true;
}
/** The recent lines of a part moved into it. */
function diaryClose(state, n) {
  const part = state.parts.get(n);
  diaryCatchUp(state, part);
  for (const [id, copy] of [...state.recent]) {
    if (DIARY.partOf(id) !== n) continue;
    state.recent.delete(id);
    if (copy.lines.length) { part.copies.set(id, copy); part.had.set(id, copy.lines.length); }
  }
}

/** Before a save. Parts that have a job waiting get it: all that were read, else one. Then `recent` past RECENT_LINES gives the
 *  lines of its fullest part away; far past it, those of every open part. */
async function diaryTidy(state) {
  if (state.jobs.length) {
    const behind = [...state.parts].filter(([, part]) => part && part.done < diaryLast(state))
      .sort(([, a], [, b]) => a.done - b.done).map(([n]) => n);
    const read = behind.filter((n) => diaryOpenNow(state.parts.get(n)));
    for (const n of read.length ? read : behind.slice(0, 1)) {
      const part = await diaryMore(state, n);
      if (part) diaryCatchUp(state, part);
    }
  }
  // (one that a delete left empty stays for the older copy in its part, and takes room too)
  const room = (copy) => Math.max(1, copy.lines.length), lines = () => [...state.recent.values()].reduce((n, copy) => n + room(copy), 0);
  if (lines() > DIARY_N.RECENT_LINES) {
    const fresh = new Map();
    for (const [id, copy] of state.recent) fresh.set(DIARY.partOf(id), (fresh.get(DIARY.partOf(id)) || 0) + room(copy));
    const [fullest] = [...fresh].reduce((a, b) => (b[1] > a[1] ? b : a));
    if (await diaryMore(state, fullest)) diaryClose(state, fullest);
    // (a line only gets into `recent` with its part open, so this holds it there)
    if (lines() > DIARY_CROWDED) for (const [n, part] of state.parts) if (part?.copies) diaryClose(state, n);
  }
  const parts = [...state.parts.values()].filter((part) => part && !(part.save && !part.copies.size));
  state.jobs = state.jobs.filter((job) => parts.some((part) => part.done < job.seq));
}

/** False when the account's diary changed since it was read: nothing is saved then. */
async function diarySave(state, now) {
  const { db, account } = state, rev = newRev();
  const times = [
    ...(state.jobs.length ? [now] : []), ...diaryHidden(state.viewers, state.aliases).map((v) => v.stateAt + DIARY_N.HARD_DELETE_MS),
  ];
  const due = times.length ? Math.min(...times) : null;
  const info = JSON.stringify({
    viewers: [...state.viewers.values()], aliases: [...state.aliases.values()], markers: [...state.markers.values()],
    count: state.count, jobs: state.jobs,
  });
  const recent = await diaryPack(state.recent);
  const saves = [state.rev === null
    ? db.prepare("INSERT INTO diary_heads(account, rev, salt, seq, due, info, recent) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(account) DO NOTHING")
      .bind(account, rev, state.salt, state.seq, due, info, recent)
    : db.prepare("UPDATE diary_heads SET rev = ?, seq = ?, due = ?, info = ?, recent = ? WHERE account = ? AND rev = ?")
      .bind(rev, state.seq, due, info, recent, account, state.rev)];
  // A part only together with its head
  const mine = "EXISTS (SELECT 1 FROM diary_heads WHERE account = ?1 AND rev = ?2)";
  for (const [n, part] of state.parts) {
    if (!part?.save) continue;
    if (!part.copies.size) {
      saves.push(db.prepare(`DELETE FROM diary_parts WHERE account = ?1 AND part = ?3 AND ${mine}`).bind(account, rev, n));
      continue;
    }
    const seq = Math.max(...[...part.copies.values()].map((copy) => copy.seq));
    saves.push(db.prepare(
      `INSERT INTO diary_parts(account, part, seq, done, lines) SELECT ?1, ?3, ?4, ?5, ?6 WHERE ${mine} ` +
      "ON CONFLICT(account, part) DO UPDATE SET seq = excluded.seq, done = excluded.done, lines = excluded.lines",
    ).bind(account, rev, n, seq, part.done, await diaryPack(part.copies)));
  }
  const [saved] = await db.batch(saves);
  return Number(saved.meta?.changes) === 1;
}

// ---- The operations ----

const diaryKept = (state, viewer) => state.aliases.get(viewer)?.to ?? viewer;
const diaryCut = (state, viewer) => state.viewers.get(viewer)?.deletedAt || 0;
/** Of these viewer records the hidden ones that still have their lines. (One that was merged away has none to go.) */
const diaryHidden = (viewers, aliases) => [...viewers.values()].filter((v) => v.state === "hidden" && !aliases.has(v.viewer));
const diaryOverdue = (v, now) => now - v.stateAt >= DIARY_N.HARD_DELETE_MS;
const diaryRecord = (state, viewer, change, seq) => state.viewers.set(viewer, { ...state.viewers.get(viewer), viewer, ...change, seq });
const diaryGone = (state, viewer) => ["hidden", "deleted"].includes(state.viewers.get(viewer)?.state);
const diarySide = (state) => state.viewers.size + state.aliases.size + state.markers.size;
/** A time of the sender's in server time (contract.js, Times). */
const diaryPressed = ({ serverAt, at, sentAt }, now) =>
  (serverAt ? Math.min(serverAt, now) : at ? Math.max(0, Math.min(at, sentAt) + now - sentAt) : now);

/** Viewers hidden 30 days ago lose their lines, each in a save's number of its own. */
function diaryEmpty(state, now) {
  for (const { viewer } of diaryHidden(state.viewers, state.aliases).filter((v) => diaryOverdue(v, now))) {
    const seq = diaryNext(state);
    diarySweep(state, { seq, empty: viewer });
    diaryRecord(state, viewer, { state: "deleted", stateAt: now, emptiedSeq: seq }, seq);
  }
}

const diaryOps = {
  async upload(state, { lines, sentAt }, now) {
    const prev = state.seq, cutOf = (viewer) => diaryCut(state, viewer);
    const results = lines.map((line) => ({ id: line?.id, viewer: line?.viewer }));
    const read = async (id) => state.recent.get(id) ?? (await diaryOpen(state, DIARY.partOf(id))).copies.get(id) ?? { seq: 0, lines: [] };
    const good = [];
    for (const [i, sent] of lines.entries()) {
      const answer = (status, reason) => Object.assign(results[i], { status, ...(reason ? { reason } : {}) });
      const checked = DIARY.validateLine(sent, { upload: true });
      if (!checked.ok) { answer("rejected", checked.reason); continue; }
      const viewer = diaryKept(state, sent.viewer), tombstone = DIARY.isTombstone(sent);
      if (state.viewers.get(viewer)?.state === "deleted") { answer("rejected", DIARY.REJECT.VIEWER_DELETED); continue; }
      // One that is new needs its part too, to know how many lines are in it
      const recent = state.recent.get(sent.id)?.lines.some((line) => line.viewer === viewer);
      if (!recent && !diaryOpenNow(state.parts.get(DIARY.partOf(sent.id)))) { answer("later"); continue; }
      const first = (await read(sent.id)).lines.find((line) => line.viewer === viewer)?.serverStart;
      const { id, ...line } = { ...DIARY.stamped(sent, { sentAt, now, first }), viewer };
      if (viewer !== sent.viewer && !tombstone) line.madeUnder = sent.viewer;
      const wiped = cutOf(sent.viewer); // the Delete all of the id the line was made under
      // A start its own clock hadn't reached can't be trusted, unless a server accepted it before
      if (wiped && !first && !sent.serverStart && sent.start > sentAt) line.serverStart = wiped;
      const left = veraDiaryMerge.mergeLines(null, line, { cutOf: () => wiped });
      if (left) good.push({ id, left, result: results[i], sent }); else answer("rejected", DIARY.REJECT.BEFORE_DELETE);
    }
    // Only a line that is new here can be one too many. While a job waits the count can be too high (LINES)
    const changed = new Map(), held = new Map();
    let count = state.count;
    const inPart = async (n) => {
      if (!held.has(n)) {
        const copies = [...(await diaryOpen(state, n)).copies].filter(([id]) => !state.recent.has(id));
        const recent = [...state.recent].filter(([id]) => DIARY.partOf(id) === n);
        held.set(n, [...copies, ...recent].reduce((sum, [, copy]) => sum + copy.lines.length, 0));
      }
      return held.get(n);
    };
    for (const { id, left, result } of good) {
      const before = changed.get(id) ?? (await read(id)).lines, after = diaryPut(before, left, cutOf);
      if (after.length > before.length) {
        const part = DIARY.partOf(id), tombstone = DIARY.isTombstone(left);
        if (count >= DIARY_N.LINES * (tombstone || state.jobs.length ? 2 : 1) || await inPart(part) >= DIARY_N.PART_LINES * (tombstone ? 2 : 1)) {
          result.status = "full";
          continue;
        }
        count++;
        held.set(part, await inPart(part) + 1);
      }
      result.status = "accepted";
      changed.set(id, after);
    }
    for (const [id, after] of changed) if (same(after, (await read(id)).lines)) changed.delete(id);
    if (changed.size) {
      const seq = diaryNext(state);
      for (const [id, after] of changed) {
        // (as stored: a part that has a job waiting still counts what the job takes)
        const stored = state.recent.get(id)?.lines.length ?? state.parts.get(DIARY.partOf(id)).had.get(id) ?? 0;
        state.count += after.length - stored;
        state.recent.set(id, { seq, lines: after });
      }
    }
    for (const { id, result, sent } of good) {
      if (result.status !== "accepted") continue;
      const copy = await read(id), line = { id, ...copy.lines.find((one) => one.viewer === diaryKept(state, sent.viewer)) };
      result.seq = copy.seq;
      if (!same(line, DIARY.stamped(sent, { sentAt, now }))) result.line = { ...line, seq: copy.seq };
    }
    return { results, prev, quota: results.some((one) => one.status === "full") ? "full" : "ok" };
  },
  deleteAll(state, body, now) {
    const at = diaryPressed(body, now), listed = [...new Set(body.viewers)];
    const later = listed.filter((id) => diaryCut(state, id) < at);
    const adds = later.filter((id) => !state.viewers.has(id)).length;
    if (adds && diarySide(state) + adds > 2 * DIARY_N.SIDE_ROWS) return { full: true };
    if (later.length) {
      const seq = diaryNext(state);
      for (const id of later) diaryRecord(state, id, { deletedAt: at }, seq);
      diarySweep(state, { seq, wipe: listed, at });
    }
    return { deletedAt: at };
  },
  rekeyViewer(state, { from, to: asked }, now) {
    const to = diaryKept(state, asked);
    if (state.aliases.has(from) || from === to) return {};
    if (diarySide(state) + 1 > DIARY_N.SIDE_ROWS) return { full: true };
    const seq = diaryNext(state);
    for (const [viewer, alias] of state.aliases) if (alias.to === from) state.aliases.set(viewer, { from: viewer, to, seq });
    state.aliases.set(from, { from, to, seq });
    // By the Delete alls of now, whenever a part gets to it. Only of the ids that a line of these two can be made under
    const ids = [to, ...[...state.aliases.values()].filter((alias) => alias.to === to).map((alias) => alias.from)];
    diarySweep(state, { seq, move: from, to, cuts: ids.map((id) => [id, diaryCut(state, id)]).filter(([, cut]) => cut) });
    // The kept viewer is in use, so a record hiding it is undone
    if (diaryGone(state, to)) diaryRecord(state, to, { state: "restored", stateAt: now }, seq);
    return {};
  },
  hideViewer(state, { viewer }, now) {
    if (state.aliases.has(viewer) || diaryGone(state, viewer)) return {};
    if (!state.viewers.has(viewer) && diarySide(state) + 1 > DIARY_N.SIDE_ROWS) return { full: true };
    diaryRecord(state, viewer, { state: "hidden", stateAt: now }, diaryNext(state));
    return {};
  },
  restoreViewer(state, body, now) {
    const viewer = diaryKept(state, body.viewer);
    if (diaryGone(state, viewer)) diaryRecord(state, viewer, { state: "restored", stateAt: now }, diaryNext(state));
    return {};
  },
  mark(state, body, now) {
    const mark = { viewer: body.viewer, device: body.marker === DIARY.MARKERS.CUTOVER ? body.device || "" : "", name: body.marker };
    const key = diaryMarkKey(mark), first = !state.markers.has(key);
    if (first && diarySide(state) + 1 > DIARY_N.SIDE_ROWS) return { full: true };
    if (first) state.markers.set(key, { ...mark, at: diaryPressed(body, now), seq: diaryNext(state) });
    return { at: state.markers.get(key).at, first };
  },
};
/** Something is done to every line then, so every part is read (as far as DIARY_OPEN goes). */
const DIARY_SWEEPS = ["deleteAll", "rekeyViewer"];
/** The parts that these lines are in. */
const diaryPartsOf = (lines) => [...new Set(lines.filter((line) => typeof line?.id === "string" && /^[0-9a-f]{64}$/.test(line.id)).map((line) => DIARY.partOf(line.id)))];

// ---- A pull ----

/** The answer as text: packs go out as they are stored. opened: what this request had to open before. */
async function diaryPulled(head, info, rows, { cursor = 0, part: from, upto, plain }, opened) {
  const last = info.jobs.at(-1)?.seq || 0;
  const packs = [], out = async (text) => packs.push(plain ? JSON.stringify(await diaryUnpack(text)) : text);
  const made = async (copies) => packs.push(plain ? JSON.stringify(diaryList(copies)) : await diaryPack(copies));
  let recent, next;
  if (from === undefined) await out(head.recent);
  for (const row of rows) {
    const waits = row.done < last;
    if (!waits && row.seq <= cursor) continue;
    // One with a job waiting has to be opened, and all of them for a device that can't unpack: only so many in an answer
    const opens = waits || plain;
    if (row.lines === null || (opens && opened > 0 && opened + row.lines.length > DIARY_OPEN)) { next = row.part; break; }
    if (opens) opened += row.lines.length;
    if (!waits) { await out(row.lines); continue; }
    recent ??= await diaryCopies(head.recent);
    const jobs = info.jobs.filter((job) => job.seq > row.done);
    const copies = [...await diaryCopies(row.lines)].filter(([id]) => !recent.has(id))
      .map(([id, copy]) => [id, jobs.reduce((c, job) => diaryDo(job, c), copy)]).filter(([, copy]) => copy.lines.length);
    if (copies.some(([, copy]) => copy.seq > cursor)) await made(copies);
  }
  const news = (list) => JSON.stringify(list.filter((one) => one.seq > cursor));
  return `"upto":${Math.min(upto ?? head.seq, head.seq)},"packs":[${packs.join(",")}]` + (next === undefined ? "" : `,"part":${next}`) +
    (from !== undefined ? "" : `,"viewers":${news(info.viewers.map((v) => ({ state: null, stateAt: null, deletedAt: null, emptiedSeq: null, ...v })))}` +
      `,"aliases":${news(info.aliases)},"markers":${news(info.markers)}`);
}

// ---- Requests ----

const diaryBad = (body) => {
  const whole = (n) => Number.isSafeInteger(n) && n >= 0, maybe = (n) => n === undefined || whole(n);
  const viewer = (id) => typeof id === "string" && /^[\w-]{1,40}$/.test(id);
  if (!object(body) || body.v !== DIARY.VERSION || !DIARY.OPS.includes(body.op) || !whole(body.sentAt) || !body.sentAt) return true;
  if (!maybe(body.at) || !maybe(body.serverAt)) return true;
  switch (body.op) {
    case "upload": return !Array.isArray(body.lines) || body.lines.length > DIARY_N.UPLOAD_LINES;
    case "pull": return !maybe(body.cursor) || !maybe(body.upto) || !maybe(body.part);
    case "deleteAll": return !Array.isArray(body.viewers) || !body.viewers.length || !body.viewers.every(viewer);
    case "rekeyViewer": return !viewer(body.from) || !viewer(body.to);
    case "mark": return !viewer(body.viewer) || !Object.values(DIARY.MARKERS).includes(body.marker) ||
      !(body.device === undefined || (typeof body.device === "string" && /^[a-z0-9]{1,16}$/.test(body.device)));
    default: return !viewer(body.viewer);
  }
};

/** What nobody has to ask for: viewers to empty, and parts with a job waiting. It opens as many as fit in `room` (always: one at
 *  least), and answers how much that was. */
async function diaryCare(db, account, now, { room = DIARY_OPEN, always = true } = {}) {
  const all = JSON.parse(DIARY_ALL);
  const [{ results: [head] }, { results: rows }] = await db.batch([diaryHead(db, account), diaryParts(db, account, all, room, always)]);
  if (!head) return 0;
  const state = Object.assign(await diaryState(db, account, head, rows, all), { room, always });
  diaryEmpty(state, now);
  await diaryTidy(state);
  // (with jobs waiting for parts that didn't fit there is nothing to save; something else was saved meanwhile: the next time)
  if (state.changed || !state.jobs.length || [...state.parts.values()].some((part) => part?.save)) await diarySave(state, now);
  return state.opened + head.recent.length;
}

async function diaryAnswer(db, account, body, now) {
  const about = ({ salt, seq }) => ({ ok: true, v: DIARY.VERSION, now, salt, seq });
  const pull = body.op === "pull", asked = DIARY_SWEEPS.includes(body.op) ? JSON.parse(DIARY_ALL) : diaryPartsOf(body.lines || []);
  let opened = 0;
  for (let attempt = 0; attempt < 8; attempt++) {
    const [{ results: [head] }, { results: rows }] = await batchWithActivity(db, [
      diaryHead(db, account), pull ? diaryPull(db, account, body) : diaryParts(db, account, asked),
    ], account, now, pull);
    if (pull && head) {
      const info = JSON.parse(head.info), aliases = diaryBy(info.aliases, (a) => a.from);
      if (diaryHidden(diaryBy(info.viewers, (v) => v.viewer), aliases).some((v) => diaryOverdue(v, now))) {
        opened += await diaryCare(db, account, now);
        continue;
      }
      return `${JSON.stringify(about(head)).slice(0, -1)},${await diaryPulled(head, info, rows, body, opened)}}`;
    }
    const state = await diaryState(db, account, head, rows, asked);
    if (pull) { // an account's first: it gets its salt
      await diarySave(state, now);
      continue;
    }
    diaryEmpty(state, now);
    const answer = await diaryOps[body.op](state, body, now);
    if (state.changed) await diaryTidy(state);
    if (!state.changed || await diarySave(state, now)) return JSON.stringify({ ...about(state), ...answer });
  }
  return null;
}

async function keepDiary(request, env, account) {
  const parsed = await bodyOf(request, DIARY_BODY);
  if (parsed.status === 413) return reply(request, 413, { error: "Too much at once." });
  if (parsed.status || diaryBad(parsed.body)) return reply(request, 400, { error: "That isn't a Vera diary request." });
  try {
    const answer = await diaryAnswer(env.DB, account, parsed.body, Date.now());
    return answer ? replyText(request, 200, answer) : reply(request, 503, { error: "Too many changes at once: try again." });
  } catch { return reply(request, 503, { error: "The watch diary is unavailable. Try again." }); }
}

// ---- Along with a /sync ----

/** `diary` of a /sync body, as what to read with the sync's own entries (reads) and what makes the answer's `diary` from the
 *  results (answer). It never fails the sync: undefined is no answer. */
function diaryAlong(db, account, sent, now) {
  if (!object(sent)) return null;
  const lines = Array.isArray(sent.lines) ? sent.lines : [];
  const known = sent.v === DIARY.VERSION && Number.isSafeInteger(sent.sentAt) && sent.sentAt > 0 && lines.length <= DIARY_N.ALONG_LINES;
  const asked = known ? diaryPartsOf(lines) : [];
  if (!lines.length || !known) return {
    reads: [db.prepare("SELECT salt, seq FROM diary_heads WHERE account = ?").bind(account)],
    answer: async ([{ results: [head] }]) => ({ v: DIARY.VERSION, now, salt: head?.salt ?? "", seq: head?.seq ?? 0, ...(lines.length ? { behind: true } : {}) }),
  };
  return {
    reads: [diaryHead(db, account), diaryParts(db, account, asked)],
    saving: true,
    async answer([{ results: [head] }, { results: rows }]) {
      const about = { v: DIARY.VERSION, now, salt: head?.salt ?? "", seq: head?.seq ?? 0 };
      if (!head || sent.salt !== head.salt || sent.cursor !== head.seq) return { ...about, behind: true };
      const state = await diaryState(db, account, head, rows, asked);
      diaryEmpty(state, now);
      if (state.seq !== head.seq) return { ...about, behind: true }; // (its pull does that)
      const answer = await diaryOps.upload(state, { lines, sentAt: sent.sentAt }, now);
      if (state.changed) {
        await diaryTidy(state);
        // (then the cursor isn't the newest any more)
        if (!(await diarySave(state, now))) return { ...about, behind: true };
      }
      return { ...about, seq: state.seq, ...answer };
    },
  };
}

// ---- Every hour ----

/** Accounts with something due: the longest waiting first, no more in all than a request may open. A part too big for what is
 *  left waits for the next hour, when its account is first. */
async function diaryTick(db, now) {
  const { results } = await db.prepare("SELECT account FROM diary_heads WHERE due <= ? ORDER BY due LIMIT ?").bind(now, DIARY_TICK).all();
  let room = DIARY_OPEN, always = true;
  for (const { account } of results) {
    if (room <= 0) return;
    // One that can't be read is asked again tomorrow, or it would keep the others waiting
    try {
      room -= await diaryCare(db, account, now, { room, always });
      always = false;
    }
    catch { await db.prepare("UPDATE diary_heads SET due = ? WHERE account = ?").bind(now + 86400000, account).run(); }
  }
}
