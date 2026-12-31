// The merge of the diary's lines (vera/stats/merge.js), rule by rule, and that no order of anything changes the outcome
// (WatchDiarySpec: converges, counted_any_order).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { veraDiaryContract as contract } from "../../stats/contract.js";
import { veraDiaryMerge } from "../../stats/merge.js";

const { mergeLines, asOne, overlaps, countOnce } = veraDiaryMerge;
const T = 1_800_000_000_000, M = 60000;
const ID = "a".repeat(64);
// As the Worker keeps it: every part has a server time
const session = (more = {}) => ({
  id: ID, viewer: "main", titleId: "tt1", type: "movie", name: "Film", day: "2027-01-15", start: T, end: T + 90 * M, seconds: 5400, finished: true,
  editedAt: T + 90 * M, device: "phone", source: "vera", adult: "clean", serverStart: T, serverEnd: T + 90 * M, serverEditedAt: T + 90 * M, ...more,
});
const rated = (opinion, at, more = {}) => ({ opinion, opinionAt: at, serverOpinionAt: at, ...more });
const alone = (opinion, at, more = {}) => ({
  id: ID, viewer: "main", titleId: "tt1", type: "movie", name: "Film", day: "", start: 0, end: 0, seconds: 0, finished: false, editedAt: at,
  device: "phone", source: "opinion", adult: "clean", serverStart: 0, serverEnd: 0, serverEditedAt: at, ...rated(opinion, at), ...more,
});
const tombstone = (at, more = {}) => ({ id: ID, viewer: "main", deletedAt: at, serverDeletedAt: at, ...more });
const orders = (list) => (list.length < 2 ? [list] : list.flatMap((one, i) => orders(list.toSpliced(i, 1)).map((rest) => [one, ...rest])));
const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe("two lines on the Worker", () => {
  const join = (a, b, cutOf) => mergeLines(a, b, { cutOf });

  test("the newest session and the newest opinion, each on its own", () => {
    const early = session({ ...rated("dislike", T + 200 * M, { opinionBy: "tv" }) });
    const late = session({ seconds: 6000, editedAt: T + 99 * M, serverEditedAt: T + 99 * M, editedBy: "pc", ...rated("like", T + 100 * M) });
    for (const one of [join(early, late), join(late, early)]) {
      assert.deepEqual([one.seconds, one.editedBy, one.opinion, one.opinionBy], [6000, "pc", "dislike", "tv"]);
      assert.equal(contract.validateLine(one).ok, true);
    }
  });

  test("a delete takes the session for good, a later like brings the line back without it", () => {
    const late = session({ editedAt: T + 999 * M, serverEditedAt: T + 999 * M });
    assert.deepEqual(join(late, tombstone(T + 95 * M)), tombstone(T + 95 * M));
    const back = join(join(tombstone(T + 95 * M), late), alone("like", T + 96 * M, { device: "tv" }));
    assert.deepEqual([back.source, back.start, back.seconds, back.device, back.deletedAt], ["opinion", 0, 0, "tv", T + 95 * M]);
    assert.equal(contract.validateLine(back).ok, true);
    assert.equal(join(tombstone(T + 95 * M), session(rated("like", T + 95 * M))).opinion, undefined, "at the same moment the delete wins");
    // A clear after the delete stays on the tombstone, so an older like can't win later
    const cleared = join(tombstone(T + 95 * M), alone("", T + 97 * M));
    assert.deepEqual(cleared, tombstone(T + 95 * M, { opinion: "", opinionAt: T + 97 * M, serverOpinionAt: T + 97 * M, opinionBy: "phone" }));
    assert.equal(join(cleared, alone("like", T + 96 * M)).opinion, "");
  });

  test("two viewers' lines keep the id with the older Delete all, and the first start", () => {
    const cuts = { main: T - 5 * M, kid: T - 50 * M };
    const moved = session({ madeUnder: "kid", serverStart: T - 20 * M, serverEditedAt: T + 91 * M });
    for (const one of [join(session(), moved, (id) => cuts[id] || 0), join(moved, session(), (id) => cuts[id] || 0)]) {
      assert.deepEqual([one.madeUnder, one.serverStart], ["kid", T - 20 * M], "it stays: the kid's own Delete all was before it");
    }
    const same = join(session(), moved);
    assert.equal("madeUnder" in same, false, "with equal ones it is the kept viewer's");
  });

  test("a start of 0 is none", () => {
    const one = join(alone("like", T + 95 * M), session());
    assert.deepEqual([one.source, one.serverStart, one.opinion], ["vera", T, "like"]);
  });

  test("18+ in either is 18+", () => {
    assert.equal(join(session(), session({ adult: "adult" })).adult, "adult");
    assert.equal(join(session({ adult: "legacy" }), session()).adult, "legacy");
  });

  test("the order lines arrive in never matters, nor one that comes twice", () => {
    const next = random(7), some = (n) => Math.floor(next() * n), pick = (list) => list[some(list.length)];
    let deleted = 0;
    for (let round = 0; round < 3000; round++) {
      const at = () => T + some(6) * M;
      const cut = pick([0, 0, T - M, T + 2 * M]);
      const lines = Array.from({ length: 3 }, () => {
        const when = at(), device = pick(["phone", "tv"]);
        const kind = some(4);
        if (kind === 0) return tombstone(when);
        if (kind === 1) return alone(pick(["like", "dislike", ""]), when, { device });
        const edited = at();
        return session({
          device, seconds: some(3), editedAt: edited, serverEditedAt: edited, serverStart: T + some(4) * M, name: "Film",
          ...(some(2) ? rated(pick(["like", "dislike", ""]), when) : {}),
        });
      });
      const first = (line) => mergeLines(null, line, { cutOf: () => cut });
      const run = (list) => list.map(first).filter(Boolean).reduce((all, line) => (all ? mergeLines(all, line, { cutOf: () => cut }) : line), null);
      // (a deleted line has no session any more, so whether its start is still known depends on what came first, and matters to nothing)
      const told = (line) => (line?.deletedAt && line.titleId ? { ...line, serverStart: 0 } : line);
      const results = orders(lines).map(run).map(told);
      for (const result of results) {
        assert.deepEqual(result, results[0], JSON.stringify({ cut: cut && cut - T, lines }, null, 1));
        if (!result) continue;
        const again = lines.map(first).filter(Boolean).reduce((all, line) => mergeLines(all, line, { cutOf: () => cut }), result);
        assert.deepEqual(told(again), result, "and again");
        assert.equal(contract.validateLine(result).ok, true, JSON.stringify(result));
        deleted += contract.isTombstone(result) ? 1 : 0;
      }
    }
    assert.ok(deleted > 1000);
  });

  test("it leaves what it was given alone", () => {
    const freeze = (line) => Object.freeze({ ...line });
    join(freeze(session(rated("like", T))), freeze(tombstone(T + M)));
    mergeLines(freeze({ ...session(), unsent: Object.freeze(["session"]) }), freeze(session()), { pulled: true, device: "phone" });
  });
});

describe("a pulled line and the device's row", () => {
  const RAW = "phone:1:tt1";
  const row = (more = {}) => {
    const { serverStart: _a, serverEnd: _b, serverEditedAt: _c, ...own } = session();
    return { ...own, rawId: RAW, unsent: ["session"], ...more };
  };
  const pull = (mine, theirs, more = {}) => mergeLines(mine, theirs, { pulled: true, device: "phone", skew: 0, ...more });

  test("an accepted write gets its times and isn't sent again", () => {
    const one = pull(row(), session({ seq: 4 }));
    assert.deepEqual([one.unsent, one.serverStart, one.serverEditedAt, one.seq, one.rawId], [undefined, T, T + 90 * M, 4, RAW]);
  });

  test("what was written here since stays, and is still to be sent", () => {
    const mine = contract.written(pull(row(), session({ seq: 4 })), "session", { now: T + 95 * M, device: "phone", fields: { end: T + 95 * M, seconds: 5700 } });
    const one = pull(mine, session({ seq: 5, ...rated("like", T + 93 * M, { opinionBy: "tv" }) }));
    assert.deepEqual([one.seconds, one.unsent, one.opinion, one.opinionBy], [5700, ["session"], "like", "tv"]);
  });

  test("a part that isn't waiting takes the Worker's, also when it has none", () => {
    const mine = { ...session(rated("like", T + 91 * M)), rawId: RAW, seq: 3 };
    assert.equal("opinion" in pull(mine, session({ seq: 6 })), false);
    assert.deepEqual(pull(mine, tombstone(T + 99 * M, { seq: 6 })), tombstone(T + 99 * M, { seq: 6, rawId: RAW }));
  });

  test("a delete the server lost is sent again", () => {
    const mine = { ...tombstone(T + 99 * M), rawId: RAW, seq: 3 };
    assert.deepEqual(pull(mine, session({ seq: 1 })).unsent, ["delete"]);
  });

  test("18+ here stays 18+, whatever another device thinks", () => {
    const one = pull(row({ adult: "adult" }), session({ seq: 2 }));
    assert.equal(one.adult, "adult");
    assert.equal(contract.wireLine(one), null);
  });

  test("names left out for space stay, the Worker's label wins", () => {
    const one = pull(row({ cast: ["Someone"], genres: ["Drama"], name: "Mine" }), session({ seq: 2, name: "Theirs", genres: ["Comedy"] }));
    assert.deepEqual([one.cast, one.genres, one.name], [["Someone"], ["Comedy"], "Theirs"]);
  });

  test("a Delete all covers what is here too", () => {
    const cutOf = () => T + 5 * M;
    assert.equal(mergeLines(null, row(), { cutOf }), null);
    assert.equal(mergeLines(null, row(), { cutOf, skew: 10 * M }).seconds, 5400, "in server time it was played after it");
  });

  test("a refusal goes with the last part that was refused", () => {
    const cut = (more, at) => mergeLines(null, row({ rejected: contract.REJECT.VIEWER_DELETED, ...more }), { cutOf: () => at });
    // The session was refused and is covered now: the like that is left was sent long ago
    const like = cut(rated("like", T + 95 * M), T + 5 * M);
    assert.deepEqual([like.source, like.unsent, "rejected" in like], ["opinion", undefined, false]);
    // The like was refused, and is covered while the session isn't (it began after that)
    const played = cut({ ...rated("like", T - 9 * M), unsent: ["opinion"] }, T - 5 * M);
    assert.deepEqual([played.seconds, played.unsent, "rejected" in played], [5400, undefined, false]);
    const both = cut({ ...rated("like", T + 95 * M), unsent: ["session", "opinion"] }, T + 5 * M);
    assert.deepEqual([both.unsent, both.rejected], [["opinion"], contract.REJECT.VIEWER_DELETED]);
    // A delete the server has lost goes out again, whatever was refused after it
    const { serverOpinionAt: _, ...like100 } = alone("like", T + 100 * M);
    const lost = { ...like100, deletedAt: T + 95 * M, serverDeletedAt: T + 95 * M, rawId: RAW, unsent: ["opinion"], rejected: contract.REJECT.BEFORE_DELETE };
    const again = pull(lost, alone("dislike", T + 200 * M, { device: "tablet", seq: 5 }));
    assert.deepEqual([again.opinion, again.unsent, "rejected" in again], ["dislike", ["delete"], false]);
  });
});

describe("the rows of one id, read as one line", () => {
  test("the newest of each part, sent or not, and nothing that is only a row's", () => {
    const kid = { ...session({ viewer: "kid", ...rated("like", T + 95 * M) }), rawId: "raw", seq: 8 };
    const main = { ...session({ seconds: 5500, editedAt: T + 96 * M, serverEditedAt: T + 96 * M }), rawId: null, seq: 9, unsent: ["session"] };
    for (const rows of [[kid, main], [main, kid]]) {
      const one = asOne("main", rows);
      assert.deepEqual([one.viewer, one.seconds, one.opinion, one.rawId], ["main", 5500, "like", "raw"]);
      for (const key of ["seq", "unsent", "local", "rejected", "madeUnder"]) assert.equal(key in one, false, key);
    }
    assert.equal(asOne("main", []), null);
  });

  test("a delete no server hears of hides only its own row", () => {
    const local = { ...tombstone(T + 99 * M), local: true };
    assert.equal(asOne("main", [local, session({ viewer: "kid" })]).seconds, 5400);
    assert.equal(contract.isTombstone(asOne("main", [local])), true);
    assert.equal(contract.isTombstone(asOne("main", [tombstone(T + 99 * M), session({ viewer: "kid" })])), true);
  });
});

describe("overlapping playback", () => {
  const span = (from, to, more = {}) => session({
    id: String(from).padStart(32, "0") + String(to).padStart(32, "0"), start: T + from * M, end: T + to * M, serverStart: T + from * M,
    seconds: (to - from) * 60, finished: false, ...more,
  });

  test("one video, one viewer, and really at the same time", () => {
    assert.equal(overlaps(span(0, 60), span(30, 90)), true);
    assert.equal(overlaps(span(0, 60), span(60, 90)), false, "one after the other");
    assert.equal(overlaps(span(0, 60), span(30, 90, { viewer: "kid" })), false);
    assert.equal(overlaps(span(0, 60), span(30, 90, { titleId: "tt2" })), false);
    assert.equal(overlaps(span(0, 60), alone("like", T + 30 * M)), false);
    // A row no server has seen goes by the guess
    const { serverStart: _, ...unseen } = span(60, 90);
    assert.deepEqual([overlaps(span(0, 60), unseen, 0), overlaps(span(0, 60), unseen, -30 * M)], [false, true]);
  });

  test("counts once, also where only the neighbours touch, in any order", () => {
    const [a, b, c, apart] = [span(0, 60), span(50, 100, { finished: true }), span(90, 150), span(200, 230)];
    for (const lines of orders([a, b, c, apart])) {
      const counted = countOnce(lines).sort((x, y) => x.start - y.start);
      assert.deepEqual(counted.map((l) => [l.id, l.seconds, l.finished]), [[a.id, 150 * 60, true], [apart.id, 30 * 60, false]]);
    }
  });

  test("a pause isn't filled in, and nothing gets shorter than its longest line", () => {
    const [half, inside] = [span(0, 100, { seconds: 3000 }), span(10, 20)];
    assert.deepEqual(countOnce([inside, half]).map((l) => l.seconds), [3000]);
    assert.deepEqual(countOnce([span(0, 100, { seconds: 60 }), inside]).map((l) => l.seconds), [600]);
  });

  test("an estimate, an opinion and a line by itself stay as they are", () => {
    const lines = [alone("like", T), session({ source: "estimated", start: 0, end: 0, serverStart: 0, serverEnd: 0, day: "" }), span(5, 6)];
    assert.deepEqual(countOnce(lines), lines);
  });
});

describe("what the review of the server found", () => {
  const taken = (mine, theirs, skew = 0) => mergeLines(mine, theirs, { pulled: true, cutOf: () => 0, skew, device: "phone" });

  test("a clear on a tombstone goes with a later delete, whichever side has it", () => {
    const mine = tombstone(T, { ...rated("", T + 5 * M, { opinionBy: "phone" }), unsent: ["opinion"], rawId: "opinion:tt1", seq: 1 });
    delete mine.serverOpinionAt;
    const one = taken(mine, tombstone(T + 9 * M, { seq: 5 }));
    assert.deepEqual(one, tombstone(T + 9 * M, { rawId: "opinion:tt1", seq: 5 }));
    const waiting = { ...tombstone(T + 9 * M, { rawId: "opinion:tt1", seq: 1 }), unsent: ["delete"] };
    delete waiting.serverDeletedAt;
    const other = taken(waiting, tombstone(T, { ...rated("", T + 5 * M, { opinionBy: "tv" }), seq: 5 }));
    assert.deepEqual([other.opinion, other.deletedAt, other.unsent], [undefined, T + 9 * M, ["delete"]]);
    for (const row of [one, other]) assert.equal(contract.validateLine(row).ok, true);
  });

  test("lines counted once show the newest rating by the server's clock, and whose it is", () => {
    const hour = 60 * M;
    const sent = session(rated("like", T + 1000));
    const here = session({ id: "b".repeat(64), device: "tv", opinion: "dislike", opinionAt: T - hour + 2000 });
    for (const key of ["serverStart", "serverEnd", "serverEditedAt"]) delete here[key];
    Object.assign(here, { start: T - hour + M, end: T + 30 * M, editedAt: T + 30 * M });
    const [one, ...more] = countOnce([sent, here], hour);
    assert.deepEqual([more.length, one.opinion, one.opinionBy, one.device], [0, "dislike", "tv", "phone"]);
  });
});
