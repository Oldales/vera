// The Worker's /diary API in memory (the contract is in vera/stats/contract.js), so the diary's client can be written
// and tested before the Worker's side exists. It is a stand-in, not the rule: its merge is a small copy of
// WatchDiarySpec's (join, then norm), and the spec with vera/stats/merge.js decide whenever they differ. It keeps the lines
// the way the Worker does (DiaryStoreSpec): the ones changed last by themselves, the rest in parts that go out as they are
// stored, old copies included, and what is done to every line reaches a part later. It has no rate limits, and no limit for
// one part (PART_LINES).
//
//   const server = createDiaryFake({ now: () => clock, maxLines, sideRows, recentLines, pullBytes, tidy, salt });
//       pullBytes: 0           one part an answer
//       openParts: 1           the lines of so many parts are taken from one upload, the others are "later"
//       tidy(part)             instead of the Worker's own rule: called for every part after every save, "close" moves the
//                              recent lines of that part into it, "catch up" does the jobs it has waiting
//   server.fetch(url, init)            what the client's transport gets as fetch; the account is the Authorization key
//   server.request(body, account)      the same without HTTP: { status, body }
//   server.along(diary, account)       the `diary` of a /sync body: the `diary` of its answer
//   server.lines(viewer, account)      what it holds by id, tombstones included
//   server.failNext(503)               the next request answers that status; failNext(new Error("offline")) throws
//   server.forget(account)             a pruned account, or another server: nothing kept, a new salt
//   server.requests                    every body received, in order
import { deflateSync } from "node:zlib";
import { veraDiaryContract as contract } from "../../stats/contract.js";

const { NUMBERS, REJECT, MARKERS, OPS } = contract;
const copy = (value) => JSON.parse(JSON.stringify(value));

// The later of two rows by a list of values: the first difference decides, and nothing is left open
const later = (order) => (a, b) => {
  const [x, y] = [order(a), order(b)];
  const i = x.findIndex((value, at) => value !== y[at]);
  return i < 0 || x[i] > y[i] ? a : b;
};
const INFO = ["name", "duration", "year", "runtime", "cast", "directors", "genres"];
const newerSession = later((l) =>
  [l.serverEditedAt, l.editedBy || l.device, l.end, l.seconds, l.finished, JSON.stringify(INFO.map((key) => l[key] ?? null)), l.serverEnd]);
const newerOpinion = later((l) => [l.serverOpinionAt, l.opinion === "", l.opinionBy || l.device, l.opinion === "like"]);
const newerDelete = later((l) => [l.serverDeletedAt]);
const OPINION_FIELDS = ["opinion", "opinionAt", "opinionBy", "serverOpinionAt"];
const DELETE_FIELDS = ["deletedAt", "serverDeletedAt"];
const only = (line, keys) => Object.fromEntries(keys.filter((key) => line[key] != null).map((key) => [key, line[key]]));
const without = (line, keys) => Object.fromEntries(Object.entries(line).filter(([key]) => !keys.includes(key)));
const hasSession = (line) => line.source !== "opinion" && !contract.isTombstone(line);
const pick = (rows, newer) => (rows.length ? rows.reduce(newer) : null);
const madeOf = (line) => line.madeUnder || line.viewer;

// Register by register: the session, the opinion and the row's delete. cutOf: a viewer id's own Delete all
function join(a, b, cutOf) {
  const session = pick([a, b].filter(hasSession), newerSession);
  const opinion = pick([a, b].filter((line) => line.opinion != null), newerOpinion);
  const gone = pick([a, b].filter((line) => line.deletedAt != null), newerDelete);
  const base = session || opinion || gone;
  const out = { ...without(base, [...OPINION_FIELDS, ...DELETE_FIELDS]), ...only(opinion || {}, OPINION_FIELDS), ...only(gone || {}, DELETE_FIELDS) };
  if (opinion && !out.opinionBy && opinion.device !== out.device) out.opinionBy = opinion.device;
  if (out.opinionBy === out.device) delete out.opinionBy;
  // The start accepted first; 0 is none
  if (!contract.isTombstone(out)) {
    out.serverStart = Math.min(...[a, b].map((line) => line.serverStart || Infinity));
    if (out.serverStart === Infinity) out.serverStart = 0;
    if (out.serverEnd && out.serverStart) out.serverEnd = Math.min(out.serverEnd, out.serverStart + out.end - out.start);
  }
  // The id with the older Delete all, so no id's Delete all covers more than it was pressed for; then the kept viewer
  const order = (id) => [cutOf(id), id === out.viewer ? 0 : 1, id];
  const [made] = [a, b].filter((line) => !contract.isTombstone(line)).map(madeOf).sort((x, y) => {
    const [p, q] = [order(x), order(y)];
    return p[0] - q[0] || p[1] - q[1] || (p[2] < q[2] ? -1 : 1);
  });
  return { ...without(out, ["madeUnder"]), ...(made && made !== out.viewer ? { madeUnder: made } : {}) };
}

// What a delete covers is taken off. The session: the row's own delete, or a Delete all at or after its start. The
// opinion: unless it is newer than both. null: nothing is left to keep. A deleted row always leaves its tombstone. Which id
// a tombstone was made under isn't known, so no Delete all or hard delete is ever asked of one.
function strip(line, wiped = 0) {
  const dead = line.serverDeletedAt || 0;
  const opinion = line.opinion != null && line.serverOpinionAt > Math.max(dead, wiped);
  if (hasSession(line) && !dead && (!wiped || line.serverStart > wiped)) return opinion ? line : without(line, OPINION_FIELDS);
  if (opinion && (line.opinion || !dead)) {
    return {
      ...only(line, ["id", "viewer", "madeUnder", "titleId", "type", "name", "adult", "opinion", "opinionAt", "serverOpinionAt", ...DELETE_FIELDS]),
      device: line.opinionBy || line.device, source: "opinion", day: "", start: 0, end: 0, seconds: 0, finished: false,
      editedAt: line.opinionAt, serverEditedAt: line.serverOpinionAt, serverStart: line.serverStart || 0, serverEnd: 0,
    };
  }
  if (!dead) return null;
  const tombstone = only(opinion ? line : without(line, OPINION_FIELDS), contract.TOMBSTONE_FIELDS);
  return opinion ? { ...tombstone, opinionBy: line.opinionBy || line.device } : tombstone;
}
const text = (line) => JSON.stringify(Object.entries(line).filter(([key]) => key !== "seq").sort());
const unchanged = (a, b) => text(a) === text(b);
const isViewer = (id) => typeof id === "string" && /^[\w-]{1,40}$/.test(id);
const count = (copies) => copies.reduce((sum, copy) => sum + copy.lines.length, 0);
// As vera/sync/pack.js packs a value: a short one stays as it is
const pack = (copies) => {
  const json = JSON.stringify(copies);
  return json.length < 1024 ? copies : { $z: deflateSync(json).toString("base64") };
};

export function createDiaryFake({
  now = Date.now, maxLines = NUMBERS.LINES, sideRows = NUMBERS.SIDE_ROWS, recentLines = NUMBERS.RECENT_LINES,
  pullBytes = NUMBERS.PULL_BYTES, openParts = NUMBERS.PARTS, tidy = null, salt = "salt",
} = {}) {
  const accounts = new Map();
  const requests = [];
  let salts = 0;
  let failure = null;

  // recent, parts: id -> { seq, lines }, every line of that id. jobs: what is done to every id's lines; done: how many of
  // them each part has had
  const accountOf = (key) => {
    if (!accounts.has(key)) {
      accounts.set(key, {
        salt: `${salt}-${++salts}`, seq: 0, viewers: new Map(), aliases: new Map(), markers: new Map(),
        recent: new Map(), parts: Array.from({ length: NUMBERS.PARTS }, () => new Map()), jobs: [], done: Array(NUMBERS.PARTS).fill(0),
      });
    }
    return accounts.get(key);
  };

  // ---- The store ----
  const jobsOf = (account, part) => account.jobs.slice(account.done[part]);
  const run = (jobs, copy) => jobs.reduce((c, job) => job(c), copy);
  const read = (account, id) => {
    const part = contract.partOf(id);
    return account.recent.get(id) ?? run(jobsOf(account, part), account.parts[part].get(id) ?? { seq: 0, lines: [] });
  };
  // A part with its jobs done. What is in recent too is an older copy here
  const opened = (account, part) => {
    const jobs = jobsOf(account, part);
    const left = [...account.parts[part]].filter(([id]) => !account.recent.has(id)).map(([id, copy]) => [id, run(jobs, copy)]);
    return new Map(left.filter(([, copy]) => copy.lines.length));
  };
  const catchUp = (account, part) => {
    account.parts[part] = opened(account, part);
    account.done[part] = account.jobs.length;
  };
  const close = (account, part) => {
    catchUp(account, part);
    for (const [id, copy] of [...account.recent]) {
      if (contract.partOf(id) !== part) continue;
      account.recent.delete(id);
      if (copy.lines.length) account.parts[part].set(id, copy);
    }
  };
  const housekeeping = (account) => {
    const parts = account.parts.map((_, part) => part);
    if (tidy) {
      for (const part of parts) {
        const what = tidy(part);
        if (what === "close") close(account, part);
        else if (what === "catch up") catchUp(account, part);
      }
    } else {
      const fresh = (part) => count([...account.recent].filter(([id]) => contract.partOf(id) === part).map(([, copy]) => copy));
      if (count([...account.recent.values()]) > recentLines) close(account, parts.reduce((a, b) => (fresh(b) > fresh(a) ? b : a)));
      const behind = parts.find((part) => account.done[part] < account.jobs.length);
      if (behind !== undefined) catchUp(account, behind);
    }
    if (account.done.every((n) => n === account.jobs.length)) Object.assign(account, { jobs: [], done: account.done.map(() => 0) });
  };
  // One change of every id's lines, now for the recent ones and later for the parts. `seq` is the number of this save
  const sweep = (account, seq, change) => {
    const job = (copy) => {
      const lines = change(copy.lines);
      return lines.length === copy.lines.length && lines.every((line, i) => unchanged(line, copy.lines[i])) ? copy : { seq, lines };
    };
    for (const [id, copy] of account.recent) account.recent.set(id, job(copy));
    account.jobs.push(job);
  };
  const ids = (account) => new Set([...account.recent.keys(), ...account.parts.flatMap((part) => [...part.keys()])]);
  const all = (account) => [...ids(account)].sort().map((id) => read(account, id));

  function handle(account, body, time) {
    const shifted = (t) => (t ? Math.max(0, Math.min(t, body.sentAt) + time - body.sentAt) : 0);
    const pressed = () => (body.serverAt ? Math.min(body.serverAt, time) : body.at ? shifted(body.at) : time);
    const kept = (viewer) => account.aliases.get(viewer)?.to ?? viewer;
    const record = (viewer, change) => account.viewers.set(viewer, { ...account.viewers.get(viewer), viewer, ...change, seq: account.seq });
    const cutOf = (viewer) => account.viewers.get(viewer)?.deletedAt || 0;
    // Everything one save changes gets the same number
    const save = (change) => {
      account.seq++;
      change();
      housekeeping(account);
    };
    const side = account.viewers.size + account.aliases.size + account.markers.size;
    const full = (adds, most = sideRows) => adds > 0 && side + adds > most;
    // A line put with the others of its id
    const put = (lines, line, cuts) => {
      const i = lines.findIndex((one) => one.viewer === line.viewer);
      if (i < 0) return [...lines, strip(line)];
      // (the first start of the two can be from before the Delete all)
      const one = strip(join(lines[i], line, cuts));
      return lines.with(i, contract.isTombstone(one) ? one : strip(one, cuts(madeOf(one))));
    };
    const restores = (viewer) => ["hidden", "deleted"].includes(account.viewers.get(viewer)?.state);

    // The Worker's hourly job, each a save of its own
    for (const [viewer, v] of account.viewers) {
      // One that was merged away has no lines to go
      if (v.state !== "hidden" || kept(viewer) !== viewer || time - v.stateAt < NUMBERS.HARD_DELETE_MS) continue;
      save(() => {
        sweep(account, account.seq, (lines) => lines.flatMap((line) => {
          if (line.viewer !== viewer || contract.isTombstone(line)) return [line];
          return strip(line, Infinity) ?? []; // a deleted row leaves its tombstone
        }));
        record(viewer, { state: "deleted", stateAt: time, emptiedSeq: account.seq });
      });
    }

    const ops = {
      upload() {
        if (!Array.isArray(body.lines) || body.lines.length > NUMBERS.UPLOAD_LINES) return null;
        const prev = account.seq;
        const results = body.lines.map((line) => ({ id: line?.id, viewer: line?.viewer }));
        const good = [], open = new Set();
        body.lines.forEach((sent, i) => {
          const refuse = (reason) => Object.assign(results[i], { status: "rejected", reason });
          const checked = contract.validateLine(sent, { upload: true });
          if (!checked.ok) return refuse(checked.reason);
          const viewer = kept(sent.viewer);
          if (account.viewers.get(viewer)?.state === "deleted") return refuse(REJECT.VIEWER_DELETED);
          const part = contract.partOf(sent.id);
          if (!account.recent.has(sent.id) && !open.has(part) && open.size >= openParts) { results[i].status = "later"; return undefined; }
          if (!account.recent.has(sent.id)) open.add(part);
          const first = read(account, sent.id).lines.find((line) => line.viewer === viewer)?.serverStart;
          const line = { ...contract.stamped(sent, { sentAt: body.sentAt, now: time, first }), viewer };
          if (viewer !== sent.viewer && !contract.isTombstone(sent)) line.madeUnder = sent.viewer;
          const wiped = cutOf(sent.viewer); // the Delete all of the id the line was made under
          // A start its own clock hadn't reached can't be trusted, unless a server accepted it before
          if (wiped && !first && !sent.serverStart && sent.start > body.sentAt) line.serverStart = wiped;
          const left = strip(line, contract.isTombstone(sent) ? 0 : wiped);
          if (!left) return refuse(REJECT.BEFORE_DELETE);
          good.push([left, results[i], sent]);
          return undefined;
        });
        // Only a line that is new here can be one too many. (The count is always right here: contract.js, LINES)
        const changed = new Map();
        const linesOf = (id) => changed.get(id) ?? read(account, id).lines;
        let held = count(all(account));
        for (const [line, result] of good) {
          const before = linesOf(line.id);
          const after = put(before, line, cutOf);
          const most = contract.isTombstone(line) ? 2 * maxLines : maxLines;
          if (after.length > before.length && held >= most) { result.status = "full"; continue; }
          held += after.length - before.length;
          result.status = "accepted";
          changed.set(line.id, after);
        }
        for (const [id, lines] of changed) {
          const before = read(account, id).lines;
          if (lines.length === before.length && lines.every((line, i) => unchanged(line, before[i]))) changed.delete(id);
        }
        if (changed.size) save(() => { for (const [id, lines] of changed) account.recent.set(id, { seq: account.seq, lines }); });
        for (const [{ id, viewer }, result, sent] of good) {
          if (result.status !== "accepted") continue;
          const copy = read(account, id);
          const line = copy.lines.find((one) => one.viewer === viewer);
          result.seq = copy.seq;
          if (!unchanged(line, contract.stamped(sent, { sentAt: body.sentAt, now: time }))) result.line = { ...line, seq: copy.seq };
        }
        return { results, prev, quota: results.some((one) => one.status === "full") ? "full" : "ok" };
      },
      pull() {
        const { cursor = 0, part: from } = body;
        const upto = body.upto ?? account.seq;
        const out = (copies) => copies.map(([id, { seq, lines }]) => ({ id, seq, lines: lines.map((line) => without(line, ["id"])) }));
        const packed = (copies) => (body.plain ? out(copies) : pack(out(copies)));
        const answer = { upto, packs: [] };
        if (from === undefined) {
          const changes = (rows) => [...rows.values()].filter((row) => row.seq > cursor);
          answer.packs.push(packed([...account.recent]));
          answer.viewers = changes(account.viewers).map((v) => ({ state: null, stateAt: null, deletedAt: null, emptiedSeq: null, ...v }));
          answer.aliases = changes(account.aliases);
          answer.markers = changes(account.markers);
        }
        // A part as it is stored, whatever recent has of it by now. Only one with jobs waiting is opened
        for (let part = from ?? 0; part < NUMBERS.PARTS; part++) {
          const copies = [...(jobsOf(account, part).length ? opened(account, part) : account.parts[part])];
          if (copies.every(([, copy]) => copy.seq <= cursor)) continue;
          const next = packed(copies);
          if (answer.packs.length && JSON.stringify([...answer.packs, next]).length > pullBytes) { answer.part = part; break; }
          answer.packs.push(next);
        }
        return answer;
      },
      deleteAll() {
        const { viewers } = body;
        if (!Array.isArray(viewers) || !viewers.length || !viewers.every(isViewer)) return null;
        const at = pressed();
        const listed = new Set(viewers);
        const later = [...listed].filter((id) => cutOf(id) < at);
        if (full(later.filter((id) => !account.viewers.has(id)).length, 2 * sideRows)) return { full: true };
        if (later.length) save(() => {
          for (const id of later) record(id, { deletedAt: at });
          sweep(account, account.seq, (lines) => lines.flatMap((line) =>
            (listed.has(madeOf(line)) && !contract.isTombstone(line) ? strip(line, at) ?? [] : [line])));
        });
        return { deletedAt: at };
      },
      rekeyViewer() {
        if (!isViewer(body.from) || !isViewer(body.to)) return null;
        const to = kept(body.to);
        if (kept(body.from) !== body.from || body.from === to) return {};
        if (full(1)) return { full: true };
        save(() => {
          const point = (from) => account.aliases.set(from, { from, to, seq: account.seq });
          for (const [viewer, alias] of account.aliases) if (alias.to === body.from) point(viewer);
          point(body.from);
          // By the Delete alls of now, whenever a part gets to it
          const cuts = new Map([...account.viewers.keys()].map((viewer) => [viewer, cutOf(viewer)]));
          sweep(account, account.seq, (lines) => {
            const moved = lines.find((line) => line.viewer === body.from);
            if (!moved) return lines;
            const line = { ...moved, viewer: to, ...(contract.isTombstone(moved) ? {} : { madeUnder: madeOf(moved) }) };
            return put(lines.filter((one) => one !== moved), line, (viewer) => cuts.get(viewer) || 0);
          });
          // The kept viewer is in use, so a record hiding it is undone
          if (restores(to)) record(to, { state: "restored", stateAt: time });
        });
        return {};
      },
      hideViewer() {
        if (!isViewer(body.viewer)) return null;
        const state = account.viewers.get(body.viewer)?.state;
        if (kept(body.viewer) !== body.viewer || state === "hidden" || state === "deleted") return {};
        if (full(account.viewers.has(body.viewer) ? 0 : 1)) return { full: true };
        save(() => record(body.viewer, { state: "hidden", stateAt: time }));
        return {};
      },
      restoreViewer() {
        if (!isViewer(body.viewer)) return null;
        const viewer = kept(body.viewer);
        if (restores(viewer)) save(() => record(viewer, { state: "restored", stateAt: time }));
        return {};
      },
      mark() {
        if (!isViewer(body.viewer) || !Object.values(MARKERS).includes(body.marker)) return null;
        const { viewer } = body;
        const device = body.marker === MARKERS.CUTOVER ? body.device || "" : "";
        const key = `${viewer} ${body.marker} ${device}`;
        const first = !account.markers.has(key);
        if (first && full(1)) return { full: true };
        if (first) save(() => account.markers.set(key, { viewer, device, name: body.marker, at: pressed(), seq: account.seq }));
        return { at: account.markers.get(key).at, first };
      },
    };
    const answer = ops[body.op]?.();
    return answer && { seq: account.seq, ...answer };
  }

  const fail = () => {
    const failed = failure;
    failure = null;
    if (failed !== null && typeof failed !== "number") throw failed;
    return failed;
  };

  function request(sent, key = "account") {
    const body = copy(sent);
    requests.push(body);
    const failed = fail();
    if (failed) return { status: failed, body: { error: "The next request was told to fail." } };
    const time = now();
    const known = body?.v === contract.VERSION && OPS.includes(body.op) && Number.isSafeInteger(body.sentAt);
    const account = accountOf(key);
    const answer = known ? handle(account, copy(body), time) : null;
    if (!answer) return { status: 400, body: { error: "Not a diary request." } };
    return { status: 200, body: copy({ ok: true, v: contract.VERSION, now: time, salt: account.salt, ...answer }) };
  }

  // Takes lines only from a device that has everything: its cursor is the newest seq
  function along(sent, key = "account") {
    const body = copy(sent);
    requests.push(body);
    if (fail()) return undefined;
    const time = now();
    const account = accounts.get(key);
    if (account) handle(account, {}, time); // (the hourly job)
    const head = { v: contract.VERSION, now: time, salt: account?.salt ?? "", seq: account?.seq ?? 0 };
    const { v, salt: theirs, cursor, sentAt, lines = [] } = body;
    if (!lines.length) return head;
    const known = v === contract.VERSION && Number.isSafeInteger(sentAt) && lines.length <= NUMBERS.ALONG_LINES;
    if (!known || !account || theirs !== head.salt || cursor !== head.seq) return { ...head, behind: true };
    return copy({ ...head, ...handle(account, { op: "upload", sentAt, lines }, time) });
  }

  return {
    requests,
    request,
    along,
    async fetch(url, init = {}) {
      const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
      const [scheme, key] = (new Headers(init.headers).get("Authorization") || "").split(" ");
      if (!new URL(url).pathname.endsWith(contract.PATH) || init.method !== "POST") return answer(404, { error: "Not found." });
      if (scheme !== "Stremio" || !key) return answer(401, { error: "Sign in to Stremio first." });
      const { status, body } = request(JSON.parse(init.body), key);
      return answer(status, body);
    },
    lines: (viewer, key = "account") => copy(all(accountOf(key))
      .flatMap(({ seq, lines }) => lines.filter((line) => line.viewer === viewer).map((line) => ({ ...line, seq })))),
    failNext(what) { failure = what; },
    forget(key = "account") { accounts.delete(key); },
  };
}
