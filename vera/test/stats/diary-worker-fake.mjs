// The Worker's /diary API in memory (the contract is in vera/stats/contract.js), so the diary's client can be written
// and tested before the Worker's side exists. It is a stand-in, not the rule: its merge is a small copy of the plan's
// wording (items 15 to 17), and WatchDiarySpec with vera/stats/merge.js decide whenever they differ. It has no rate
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
const higher = (a, b) => (a > b ? 1 : a < b ? -1 : 0);

const newerSession = (a, b) =>
  ((higher(a.serverEditedAt, b.serverEditedAt) || higher(a.editedBy || a.device, b.editedBy || b.device)) >= 0 ? a : b);
const newerOpinion = (a, b) => {
  if (a.opinion == null || b.opinion == null) return a.opinion == null ? b : a;
  const order = higher(a.serverOpinionAt, b.serverOpinionAt)
    || higher(a.opinion === "", b.opinion === "")
    || higher(a.opinionBy || a.device, b.opinionBy || b.device);
  return order >= 0 ? a : b;
};
const OPINION_FIELDS = ["opinion", "opinionAt", "opinionBy", "serverOpinionAt"];
const only = (line, keys) => Object.fromEntries(keys.filter((key) => line[key] != null).map((key) => [key, line[key]]));
const withOpinion = (line, from) => {
  const out = { ...line };
  for (const key of OPINION_FIELDS) delete out[key];
  Object.assign(out, only(from, OPINION_FIELDS));
  if (from.opinion != null && !out.opinionBy && from.device !== line.device) out.opinionBy = from.device;
  return out;
};
const tombstone = (line) => ({ ...only(line, [...contract.TOMBSTONE_FIELDS, "serverOpinionAt", "serverEditedAt"]), deleted: true });
const opinionOnly = (line) => ({
  ...only(line, ["id", "viewer", "titleId", "type", "name", "device", "adult", "editedAt", "editedBy", "serverEditedAt", ...OPINION_FIELDS]),
  source: "opinion", day: "", start: 0, end: 0, seconds: 0, finished: false, serverStart: 0, serverEnd: 0,
});

function merge(a, b) {
  const opinion = newerOpinion(a, b);
  const dead = [a, b].filter((line) => line.deleted);
  if (dead.length) {
    const last = dead.length === 2 ? newerSession(a, b) : dead[0];
    // Only a strictly newer opinion brings the row back, and only as an opinion
    if (!opinion.deleted && opinion.opinion && opinion.serverOpinionAt > last.serverEditedAt) return opinionOnly(opinion);
    return tombstone(withOpinion(last, opinion));
  }
  // A session write never fills in a row that came back as an opinion
  const back = [a, b].filter((line) => line.source === "opinion");
  return withOpinion(back.length === 1 ? back[0] : newerSession(a, b), opinion);
}
const unchanged = (a, b) => {
  const text = (line) => JSON.stringify(Object.entries({ ...line, seq: 0 }).sort());
  return text(a) === text(b);
};
// When a line happened, for Delete all: an undated one counts from when it was written
const happened = (line) => line.serverStart || Math.max(line.serverEditedAt, line.serverOpinionAt || 0);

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
    const kept = (viewer) => account.aliases.get(viewer)?.to ?? viewer;
    const record = (viewer, change) => account.viewers.set(viewer, { ...account.viewers.get(viewer), viewer, ...change, seq: ++account.seq });
    const put = (lines, line) => {
      const key = `${line.viewer} ${line.id}`;
      const before = lines.get(key);
      const after = before ? merge(before, line) : line.deleted ? tombstone(line) : line;
      if (!before || !unchanged(before, after)) lines.set(key, { ...after, seq: ++account.seq });
      return lines.get(key).seq;
    };
    const bytes = (lines) => [...lines.values()].reduce((sum, line) => sum + contract.lineBytes(contract.wireLine(line)), 0);

    // The Worker's daily job
    for (const [viewer, v] of account.viewers) {
      if (v.state !== "hidden" || time - v.stateAt < NUMBERS.HARD_DELETE_MS) continue;
      for (const [key, line] of account.lines) if (line.viewer === viewer) account.lines.delete(key);
      record(viewer, { state: "deleted", stateAt: time });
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
          const line = { ...sent, viewer: kept(sent.viewer), serverEditedAt: shifted(sent.editedAt) };
          if (!sent.deleted) Object.assign(line, { serverStart: shifted(sent.start), serverEnd: shifted(sent.end) });
          if (sent.opinion != null) line.serverOpinionAt = shifted(sent.opinionAt);
          const viewer = account.viewers.get(line.viewer);
          if (viewer?.state === "deleted") return refuse(REJECT.VIEWER_DELETED);
          if (viewer?.deletedAt && happened(line) < viewer.deletedAt) return refuse(REJECT.BEFORE_DELETE);
          good.push([line, results[i]]);
        });
        // Deletes first, and never held back by the quota; the rest is one batch, all or nothing
        for (const [line, result] of good) if (line.deleted) Object.assign(result, { status: "accepted", seq: put(account.lines, line) });
        const rest = good.filter(([line]) => !line.deleted);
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
          ...[...account.viewers.values()].map((v) => ["viewers", { state: null, stateAt: null, deletedAt: null, ...v }]),
          ...[...account.aliases.values()].map((alias) => ["aliases", alias]),
          ...[...account.markers.values()].map((marker) => ["markers", marker]),
        ].filter(([, row]) => row.seq > from).sort(([, a], [, b]) => a.seq - b.seq);
        const page = changes.slice(0, pullLines);
        const answer = { lines: [], viewers: [], aliases: [], markers: [], cursor: page.at(-1)?.[1].seq ?? from, more: page.length < changes.length };
        for (const [kind, row] of page) answer[kind].push(row);
        return answer;
      },
      deleteAll() {
        const viewer = kept(body.viewer);
        const deletedAt = Math.max(account.viewers.get(viewer)?.deletedAt || 0, body.at ? shifted(body.at) : time);
        for (const [key, line] of account.lines) if (line.viewer === viewer && happened(line) < deletedAt) account.lines.delete(key);
        record(viewer, { deletedAt });
        return { deletedAt };
      },
      rekeyViewer() {
        if (!body.from || !body.to) return null;
        const to = kept(body.to);
        if (body.from === to || kept(body.from) === to) return {};
        for (const [key, line] of [...account.lines]) {
          if (line.viewer !== body.from) continue;
          account.lines.delete(key);
          put(account.lines, { ...line, viewer: to });
        }
        for (const [key, marker] of [...account.markers]) {
          if (marker.viewer !== body.from) continue;
          account.markers.delete(key);
          const moved = `${to} ${marker.name} ${marker.device}`;
          if (!account.markers.has(moved)) account.markers.set(moved, { ...marker, viewer: to, seq: ++account.seq });
        }
        for (const [viewer, alias] of account.aliases) if (alias.to === body.from) account.aliases.set(viewer, { from: viewer, to, seq: ++account.seq });
        account.aliases.set(body.from, { from: body.from, to, seq: ++account.seq });
        return {};
      },
      hideViewer() {
        const state = account.viewers.get(body.viewer)?.state;
        if (state !== "hidden" && state !== "deleted") record(body.viewer, { state: "hidden", stateAt: time });
        return {};
      },
      restoreViewer() {
        const state = account.viewers.get(body.viewer)?.state;
        if (state === "hidden" || state === "deleted") record(body.viewer, { state: "restored", stateAt: time });
        return {};
      },
      mark() {
        if (!Object.values(MARKERS).includes(body.marker)) return null;
        const viewer = kept(body.viewer);
        const device = body.marker === MARKERS.CUTOVER ? body.device || "" : "";
        const key = `${viewer} ${body.marker} ${device}`;
        const first = !account.markers.has(key);
        if (first) account.markers.set(key, { viewer, device, name: body.marker, at: body.at ? shifted(body.at) : time, seq: ++account.seq });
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
