// The Worker's /diary API in memory (the contract is in vera/stats/contract.js), so the diary's client can be written
// and tested before the Worker's side exists. It is a stand-in, not the rule: its merge is a small copy of
// WatchDiarySpec's (join, then norm), and the spec with vera/stats/merge.js decide whenever they differ. It has no rate
// limits and no cap on side rows.
//
//   const server = createDiaryFake({ now: () => clock, quotaBytes, pullLines, salt });
//   server.fetch(url, init)            what the client's transport gets as fetch; the account is the Authorization key
//   server.request(body, account)      the same without HTTP: { status, body }
//   server.lines(viewer, account)      what it holds, tombstones included
//   server.failNext(503)               the next request answers that status; failNext(new Error("offline")) throws
//   server.forget(account)             a pruned account, or another server: nothing kept, a new salt
//   server.requests                    every body received, in order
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
  [l.serverEditedAt, l.editedBy || l.device, l.serverEnd, l.seconds, l.finished, JSON.stringify(INFO.map((key) => l[key] ?? null))]);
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
  // The id with the older Delete all, so no id's Delete all covers more than it was pressed for; then the kept viewer
  const order = (id) => [cutOf(id), id === out.viewer ? 0 : 1, id];
  const [made] = [a, b].filter((line) => !contract.isTombstone(line)).map(madeOf).sort((x, y) => {
    const [p, q] = [order(x), order(y)];
    return p[0] - q[0] || p[1] - q[1] || (p[2] < q[2] ? -1 : 1);
  });
  return { ...without(out, ["madeUnder"]), ...(made && made !== out.viewer ? { madeUnder: made } : {}) };
}

// What a delete covers is taken off. The session: the row's own delete, or a Delete all at or after its start. The
// opinion: unless it is newer than both. null: nothing is left to keep. A deleted row always leaves its tombstone.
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
const unchanged = (a, b) => {
  const text = (line) => JSON.stringify(Object.entries({ ...line, seq: 0 }).sort());
  return text(a) === text(b);
};
const isViewer = (id) => typeof id === "string" && /^[\w-]{1,40}$/.test(id);

export function createDiaryFake({ now = Date.now, quotaBytes = NUMBERS.QUOTA_BYTES, pullLines = NUMBERS.PULL_LINES, salt = "salt" } = {}) {
  const accounts = new Map();
  const requests = [];
  let salts = 0;
  let failure = null;

  const accountOf = (key) => {
    if (!accounts.has(key)) {
      accounts.set(key, { salt: `${salt}-${++salts}`, seq: 0, lines: new Map(), viewers: new Map(), aliases: new Map(), markers: new Map() });
    }
    return accounts.get(key);
  };

  function handle(account, body, time) {
    const shifted = (t) => (t ? Math.max(0, Math.min(t, body.sentAt) + time - body.sentAt) : 0);
    const pressed = () => (body.serverAt ? Math.min(body.serverAt, time) : body.at ? shifted(body.at) : time);
    const kept = (viewer) => account.aliases.get(viewer)?.to ?? viewer;
    const record = (viewer, change) => account.viewers.set(viewer, { ...account.viewers.get(viewer), viewer, ...change, seq: ++account.seq });
    const cutOf = (viewer) => account.viewers.get(viewer)?.deletedAt || 0;
    const put = (lines, line) => {
      const key = `${line.viewer} ${line.id}`;
      const before = lines.get(key);
      const after = strip(before ? join(before, line, cutOf) : line);
      if (!before || !unchanged(before, after)) lines.set(key, { ...after, seq: ++account.seq });
      return lines.get(key).seq;
    };
    const bytes = (lines) => [...lines.values()].reduce((sum, line) => sum + contract.lineBytes(contract.wireLine(line)), 0);

    const restore = (viewer) => {
      const state = account.viewers.get(viewer)?.state;
      if (state === "hidden" || state === "deleted") record(viewer, { state: "restored", stateAt: time });
      return {};
    };

    // The Worker's daily job
    for (const [viewer, v] of account.viewers) {
      if (v.state !== "hidden" || time - v.stateAt < NUMBERS.HARD_DELETE_MS) continue;
      for (const [key, line] of account.lines) {
        if (line.viewer !== viewer) continue;
        const left = strip(line, Infinity); // a deleted row leaves its tombstone
        if (!left) account.lines.delete(key);
        else if (!unchanged(line, left)) account.lines.set(key, { ...left, seq: ++account.seq });
      }
      record(viewer, { state: "deleted", stateAt: time, emptiedSeq: account.seq + 1 }); // the seq this record gets
    }

    const ops = {
      upload() {
        if (!Array.isArray(body.lines) || body.lines.length > NUMBERS.UPLOAD_LINES) return null;
        const results = body.lines.map((line) => ({ id: line?.id, viewer: line?.viewer }));
        const good = [];
        body.lines.forEach((sent, i) => {
          const refuse = (reason) => Object.assign(results[i], { status: "rejected", reason });
          const checked = contract.validateLine(sent, { upload: true });
          if (!checked.ok) return refuse(checked.reason);
          const viewer = kept(sent.viewer);
          if (account.viewers.get(viewer)?.state === "deleted") return refuse(REJECT.VIEWER_DELETED);
          const first = account.lines.get(`${viewer} ${sent.id}`)?.serverStart;
          const line = { ...contract.stamped(sent, { sentAt: body.sentAt, now: time, first }), viewer };
          if (viewer !== sent.viewer && !contract.isTombstone(sent)) line.madeUnder = sent.viewer;
          const wiped = cutOf(sent.viewer); // the Delete all of the id the line was made under
          // A start its own clock hadn't reached can't be trusted, unless a server accepted it before
          if (wiped && !first && !sent.serverStart && sent.start > body.sentAt) line.serverStart = wiped;
          // Which id a tombstone was made under isn't known, so its clear stays (merge.js, cutOf)
          const left = strip(line, contract.isTombstone(sent) ? 0 : wiped);
          if (!left) return refuse(REJECT.BEFORE_DELETE);
          good.push([left, results[i]]);
        });
        // Deletes first, and never held back by the quota; the rest is one batch, all or nothing
        for (const [line, result] of good) {
          if (contract.isTombstone(line)) Object.assign(result, { status: "accepted", seq: put(account.lines, line) });
        }
        const rest = good.filter(([line]) => !contract.isTombstone(line));
        const lines = new Map(account.lines);
        const seq = account.seq;
        const seqs = rest.map(([line]) => put(lines, line));
        const full = rest.length > 0 && bytes(lines) > quotaBytes;
        if (full) account.seq = seq;
        else account.lines = lines;
        rest.forEach(([, result], i) => Object.assign(result, full ? { status: "full" } : { status: "accepted", seq: seqs[i] }));
        return { results, quota: full ? "full" : "ok" };
      },
      pull() {
        const from = body.cursor || 0;
        const changes = [
          ...[...account.lines.values()].map((line) => ["lines", line]),
          ...[...account.viewers.values()].map((v) => ["viewers", { state: null, stateAt: null, deletedAt: null, emptiedSeq: null, ...v }]),
          ...[...account.aliases.values()].map((alias) => ["aliases", alias]),
          ...[...account.markers.values()].map((marker) => ["markers", marker]),
        ].filter(([, row]) => row.seq > from).sort(([, a], [, b]) => a.seq - b.seq);
        const page = changes.slice(0, pullLines);
        const answer = { lines: [], viewers: [], aliases: [], markers: [], cursor: page.at(-1)?.[1].seq ?? from, more: page.length < changes.length };
        for (const [kind, row] of page) answer[kind].push(row);
        // The page's lines are as they are after every Delete all, also one whose record comes on a later page
        answer.wiped = [...account.viewers.values()].filter((v) => v.deletedAt && v.seq > answer.cursor)
          .map(({ viewer, deletedAt }) => ({ viewer, deletedAt }));
        return answer;
      },
      deleteAll() {
        const { viewers } = body;
        if (!Array.isArray(viewers) || !viewers.length || !viewers.every(isViewer)) return null;
        const at = pressed();
        for (const id of new Set(viewers)) if (cutOf(id) < at) record(id, { deletedAt: at });
        for (const [key, line] of account.lines) {
          if (!viewers.includes(madeOf(line))) continue;
          const left = strip(line, at);
          if (!left) account.lines.delete(key);
          else if (!unchanged(line, left)) account.lines.set(key, { ...left, seq: ++account.seq });
        }
        return { deletedAt: at };
      },
      rekeyViewer() {
        if (!isViewer(body.from) || !isViewer(body.to)) return null;
        const to = kept(body.to);
        if (kept(body.from) !== body.from || body.from === to) return {};
        // A device can still have lines under any of these ids from before `from` was emptied
        const emptied = account.viewers.get(body.from)?.emptiedSeq || 0;
        const point = (from) => account.aliases.set(from, {
          from, to, emptiedSeq: Math.max(account.aliases.get(from)?.emptiedSeq || 0, emptied) || null, seq: ++account.seq,
        });
        for (const [viewer, alias] of account.aliases) if (alias.to === body.from) point(viewer);
        point(body.from);
        // The lines after the alias, each with a new seq, also where a moved one changes nothing: a device has made one row of
        // its two by then, and the server's copy decides
        for (const [key, line] of [...account.lines]) {
          if (line.viewer !== body.from) continue;
          account.lines.delete(key);
          const moved = { ...line, viewer: to, ...(contract.isTombstone(line) ? {} : { madeUnder: madeOf(line) }) };
          const seq = account.seq;
          put(account.lines, moved);
          if (account.seq === seq) account.lines.get(`${to} ${line.id}`).seq = ++account.seq;
        }
        // The kept viewer is in use, so a record hiding it is undone
        return restore(to);
      },
      hideViewer() {
        if (!isViewer(body.viewer)) return null;
        const state = account.viewers.get(body.viewer)?.state;
        if (kept(body.viewer) === body.viewer && state !== "hidden" && state !== "deleted") {
          record(body.viewer, { state: "hidden", stateAt: time });
        }
        return {};
      },
      restoreViewer: () => (isViewer(body.viewer) ? restore(kept(body.viewer)) : null),
      mark() {
        if (!isViewer(body.viewer) || !Object.values(MARKERS).includes(body.marker)) return null;
        const { viewer } = body;
        const device = body.marker === MARKERS.CUTOVER ? body.device || "" : "";
        const key = `${viewer} ${body.marker} ${device}`;
        const first = !account.markers.has(key);
        if (first) account.markers.set(key, { viewer, device, name: body.marker, at: pressed(), seq: ++account.seq });
        return { at: account.markers.get(key).at, first };
      },
    };
    return ops[body.op]();
  }

  function request(sent, key = "account") {
    const body = copy(sent);
    requests.push(body);
    if (failure !== null) {
      const failed = failure;
      failure = null;
      if (typeof failed !== "number") throw failed;
      return { status: failed, body: { error: "The next request was told to fail." } };
    }
    const time = now();
    const known = body?.v === contract.VERSION && OPS.includes(body.op) && Number.isSafeInteger(body.sentAt);
    const account = accountOf(key);
    const answer = known ? handle(account, copy(body), time) : null;
    if (!answer) return { status: 400, body: { error: "Not a diary request." } };
    return { status: 200, body: copy({ ok: true, v: contract.VERSION, now: time, salt: account.salt, ...answer }) };
  }

  return {
    requests,
    request,
    async fetch(url, init = {}) {
      const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
      const [scheme, key] = (new Headers(init.headers).get("Authorization") || "").split(" ");
      if (!new URL(url).pathname.endsWith(contract.PATH) || init.method !== "POST") return answer(404, { error: "Not found." });
      if (scheme !== "Stremio" || !key) return answer(401, { error: "Sign in to Stremio first." });
      const { status, body } = request(JSON.parse(init.body), key);
      return answer(status, body);
    },
    lines: (viewer, key = "account") => copy([...accountOf(key).lines.values()].filter((line) => line.viewer === viewer)),
    failNext(what) { failure = what; },
    forget(key = "account") { accounts.delete(key); },
  };
}
