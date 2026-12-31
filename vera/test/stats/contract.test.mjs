// The diary's contract (vera/stats/contract.js), the file map (manifest.mjs), and the Wave 0b stubs doing nothing.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { STATS_DX_METHODS, VERA_FILTERED_DX_METHODS } from "../../bridge/contract.js";
import { createVeraStats } from "../../stats/api.js";
import { veraDiaryContract as contract } from "../../stats/contract.js";
import { STATS_BLOCKS, STATS_WORKER_FILES, statsAllJsFiles } from "../../stats/manifest.mjs";
import { veraDiaryMerge } from "../../stats/merge.js";
import { veraSeriesMerge } from "../../stats/series-merge.js";
import { repoRoot } from "../repo.mjs";
import { diaryHost, dump } from "./diary-host.mjs";

const read = (rel) => readFileSync(join(repoRoot, rel), "utf8").replace(/\r\n/g, "\n");
const T = Date.UTC(2026, 11, 20, 20);
const LINE = {
  id: "a".repeat(64), viewer: "main", titleId: "tt0386676", videoId: "tt0386676:2:3", season: 2, episode: 3, type: "series",
  name: "The Office", day: "2026-12-20", start: T, end: T + 1200000, seconds: 1200, duration: 1320, year: 2005, runtime: 22,
  cast: ["A", "B", "C"], directors: ["D"], genres: ["Comedy"], finished: true, editedAt: T, device: "ab12", source: "vera", adult: "clean",
};
const check = (change, options = { upload: true }) => {
  const answer = contract.validateLine({ ...LINE, ...change }, options);
  return answer.ok ? "ok" : answer.reason;
};
const { REJECT } = contract;

describe("the diary's line", () => {
  test("a session, an opinion, an estimate and a tombstone are lines", () => {
    assert.equal(check({}), "ok");
    assert.equal(check({ source: "opinion", start: 0, end: 0, seconds: 0, day: "", finished: false, opinion: "like", opinionAt: T }), "ok");
    assert.equal(check({ source: "estimated", start: 0, end: 0, day: "" }), "ok");
    const gone = contract.wireLine({ ...LINE, deletedAt: T, opinion: "like", opinionAt: T - 1, rawId: "secret" });
    assert.deepEqual(contract.validateLine(gone, { upload: true }), { ok: true });
    assert.deepEqual(Object.keys(gone).sort(), ["deletedAt", "id", "viewer"]);
    assert.equal(contract.isTombstone(gone), true);
    const cleared = contract.wireLine({ ...LINE, deletedAt: T, opinion: "", opinionAt: T + 1 });
    assert.deepEqual([contract.validateLine(cleared, { upload: true }).ok, cleared.opinion, cleared.opinionBy, cleared.titleId], [true, "", "ab12", undefined]);
    const { opinionBy: _, ...nameless } = cleared;
    assert.equal(contract.validateLine(nameless, { upload: true }).reason, REJECT.BAD, "a clear on a tombstone names its device");
    for (const extra of [{ device: "ab12" }, { source: "vera" }, { adult: "clean" }]) {
      assert.equal(contract.validateLine({ ...gone, ...extra }, { upload: true }).reason, REJECT.BAD, "and it says nothing else");
    }
    assert.equal(contract.validateLine({ ...gone, madeUnder: "old" }).ok, false, "nor which id it was made under");
    assert.equal(contract.wireLine({ ...LINE, deletedAt: T, madeUnder: "old" }).viewer, "main");
  });

  test("an opinion that brought a deleted line back keeps the delete's time", () => {
    const back = { source: "opinion", start: 0, end: 0, seconds: 0, day: "", finished: false, deletedAt: T, opinion: "like", opinionAt: T + 1 };
    assert.equal(check(back), "ok");
    const wire = contract.wireLine({ ...LINE, ...back });
    assert.deepEqual([wire.deletedAt, wire.opinion, wire.titleId, contract.isTombstone(wire)], [T, "like", LINE.titleId, false]);
    assert.equal(check({ ...back, opinion: "" }), REJECT.BAD, "a clear brings nothing back");
    assert.equal(check({ deletedAt: T }), REJECT.BAD, "a deleted session keeps no title");
    const { titleId: _, ...named } = LINE;
    assert.equal(contract.validateLine({ ...named, deletedAt: T }).ok, false, "nor anything that names it");
  });

  test("anything else isn't", () => {
    for (const change of [
      { id: "tt0386676" }, { viewer: "" }, { viewer: "a b" }, { titleId: "" }, { type: "" }, { name: "x".repeat(101) }, { name: null },
      { episode: null }, { season: -1 }, { day: "2026-13-01" }, { day: "20-12-2026" }, { day: "" }, { start: 0, end: 0 }, { end: T - 1 },
      { seconds: -1 }, { seconds: NaN }, { duration: "1320" }, { cast: ["A", "B", "C", "D"] }, { genres: "Comedy" }, { finished: 1 },
      { opinion: "love", opinionAt: T }, { opinion: "like" }, { opinionAt: T }, { source: "opinion" }, { source: "trakt" },
      { device: "" }, { device: "ab:12" }, { adult: "maybe" }, { deletedAt: -1 }, { deleted: true }, { editedAt: undefined }, { extra: 1 },
      { editedBy: "" }, { editedBy: "ab:12" }, { editedBy: "x".repeat(17) }, { opinion: "like", opinionAt: T, opinionBy: "ab:12" }, { opinionBy: "" },
      { titleId: "t".repeat(81) }, { videoId: "v".repeat(121) }, { videoId: "" }, { titleId: "名".repeat(27) }, { seconds: 1.5 }, { start: 1e13, end: 1e13 },
      { serverStart: 1.5 }, { serverEditedAt: "1" }, { serverEditedAt: -1 }, { editedAfter: 1.5 }, { shift: 5 },
      { serverOpinionAt: T }, { opinionAfter: T }, { deletedAfter: T }, { serverDeletedAt: T }, { serverEditedAt: T, editedAfter: T },
    ]) assert.equal(check(change), REJECT.BAD, JSON.stringify(change));
    for (const change of [{ editedBy: "tv" }, { opinion: "like", opinionAt: T, opinionBy: "tv" }, { titleId: "t".repeat(80) }, { videoId: "v".repeat(120) }, { serverStart: T }, { serverEditedAt: T }, { editedAfter: T }]) {
      assert.equal(check(change), "ok", JSON.stringify(change));
    }
    for (const line of [null, undefined, "line", 3, [LINE]]) assert.equal(contract.validateLine(line).ok, false);
  });

  test("only clean lines leave the device, without the fields it keeps to itself", () => {
    for (const adult of ["adult", "legacy"]) {
      assert.equal(check({ adult }), REJECT.NOT_CLEAN);
      assert.equal(check({ adult }, {}), "ok", "but the device may keep it");
      assert.equal(contract.wireLine({ ...LINE, adult }), null, "and has nothing to send");
      assert.deepEqual(Object.keys(contract.wireLine({ ...LINE, adult, deletedAt: T })).sort(), ["deletedAt", "id", "viewer"]);
    }
    for (const key of [...contract.DEVICE_FIELDS, ...contract.SERVER_FIELDS]) assert.equal(check({ [key]: 1 }), REJECT.BAD, key);
    assert.equal(check({ rawId: "ab12:1:tt1", classPending: true, streamStubs: [{ text: "x".repeat(300), cut: true }, { text: "" }], seq: 4 }, {}), "ok");
    for (const streamStubs of ["x", ["x"], [null], [{ text: "x".repeat(301) }], [{ text: "x", cut: 1 }], Array.from({ length: 11 }, () => ({ text: "x" }))]) {
      assert.equal(check({ streamStubs }, {}), REJECT.BAD, JSON.stringify(streamStubs));
    }
    assert.equal(check({ unsent: ["session", "opinion"] }, {}), "ok");
    for (const unsent of ["session", ["all"], ["session", "session"]]) assert.equal(check({ unsent }, {}), REJECT.BAD, JSON.stringify(unsent));
    const gone = { id: LINE.id, viewer: "main", deletedAt: T, rawId: "import:tt1", unsent: ["delete"] };
    assert.equal(contract.validateLine({ ...gone, local: true }).ok, true);
    assert.equal(contract.wireLine({ ...gone, local: true }), null, "the delete of a line no server had");
    assert.deepEqual(contract.wireLine(gone), { id: LINE.id, viewer: "main", deletedAt: T });
    assert.equal(check({ local: true }, {}), REJECT.BAD, "only a deleted row is marked so");
    const back = { source: "opinion", start: 0, end: 0, seconds: 0, day: "", finished: false, deletedAt: T, opinion: "like", opinionAt: T + 1 };
    assert.equal(check({ ...back, adult: "legacy", local: true }, {}), "ok", "or one whose opinion came back and may not be sent");
    assert.equal(check({ ...back, local: true }, {}), REJECT.BAD, "a clean one is sent");
    assert.equal(contract.validateLine({ ...gone, local: false }).ok, false);
    // The delete below an opinion that stays here is still sent, and says nothing about the opinion
    assert.deepEqual(contract.wireLine({ ...LINE, ...back, adult: "adult" }), { id: LINE.id, viewer: "main", deletedAt: T });
    const wire = contract.wireLine({ ...LINE, rawId: "r", unsent: ["session"], classPending: true, streamStubs: [{ text: "s" }], rejected: "x", seq: 1, serverStart: 5, serverEnd: 6 });
    assert.deepEqual(wire, { ...LINE, serverStart: 5 });
    assert.equal(check({ madeUnder: "old" }, {}), "ok");
    assert.equal(check({ madeUnder: "a b" }, {}), REJECT.BAD);
    assert.deepEqual(contract.wireLine({ ...LINE, madeUnder: "old" }), { ...LINE, viewer: "old" }, "sent under the id it was made under");
  });

  test("a line goes out with the times it has, each part's own and the server's", () => {
    const stamps = { serverStart: T - 1000, serverEditedAt: T + 5, serverOpinionAt: T + 6 };
    const row = { ...LINE, opinion: "like", opinionAt: 77, ...stamps, serverEnd: T, seq: 3 };
    assert.equal(contract.validateLine(row).ok, true);
    const wire = contract.wireLine(row);
    assert.deepEqual(wire, { ...LINE, opinion: "like", opinionAt: 77, ...stamps });
    assert.equal(contract.validateLine(wire, { upload: true }).ok, true);
    assert.equal(contract.lineBytes(wire), contract.lineBytes({ ...LINE, opinion: "like", opinionAt: 77 }));
    const gone = { id: LINE.id, viewer: "main", deletedAt: 5, serverDeletedAt: T, opinion: "", opinionAt: 6, opinionBy: "tv", opinionAfter: T };
    assert.deepEqual(contract.wireLine({ ...gone, rawId: "x", seq: 4 }), gone);
    assert.equal(contract.validateLine(gone, { upload: true }).ok, true);
  });

  test("the Worker's times: moved to its clock, never after its now, and later than what a part replaces", () => {
    const [sentAt, now] = [T + 1000, T + 61000]; // the device is a minute behind
    const line = { ...LINE, start: T - 5000, end: T - 1000, editedAt: T - 1000, opinion: "like", opinionAt: T + 9000 };
    const one = contract.stamped(line, { sentAt, now });
    assert.deepEqual([one.serverStart, one.serverEnd, one.serverEditedAt, one.serverOpinionAt], [T + 55000, T + 59000, T + 59000, now]);
    assert.deepEqual([one.start, one.end, one.editedAt, one.opinionAt], [line.start, line.end, line.editedAt, line.opinionAt], "its own stay");
    // A server time that is sent is taken as it is, up to now; the start it has already wins
    const again = contract.stamped({ ...one, serverEditedAt: T + 7, serverOpinionAt: now + 1 }, { sentAt: 5, now, first: T + 3 });
    assert.deepEqual([again.serverStart, again.serverEditedAt, again.serverOpinionAt], [T + 3, T + 7, now]);
    const after = contract.stamped({ ...line, editedAfter: now + 5, opinionAfter: T }, { sentAt, now });
    assert.deepEqual([after.serverEditedAt, after.serverOpinionAt, after.editedAfter, after.opinionAfter], [now + 6, now, undefined, undefined]);
    // An opinion that brought a line back is later than its delete, whatever the clocks say
    const back = { ...LINE, source: "opinion", start: 0, end: 0, day: "", deletedAt: T + 900, deletedAfter: now, opinion: "like", opinionAt: T + 901 };
    const { serverDeletedAt, serverOpinionAt, serverStart, serverEnd } = contract.stamped(back, { sentAt, now });
    assert.deepEqual([serverDeletedAt, serverOpinionAt, serverStart, serverEnd], [now + 1, now + 2, 0, 0]);
    assert.deepEqual(contract.stamped({ id: LINE.id, viewer: "main", deletedAt: T }, { sentAt, now }), { id: LINE.id, viewer: "main", deletedAt: T, serverDeletedAt: T + 60000 });
  });

  test("a long line is shortened to fit, extras first and the name last", () => {
    const big = { ...LINE, name: "名".repeat(100), cast: ["é".repeat(90), "é".repeat(90), "é".repeat(90)], directors: ["é".repeat(90)] };
    assert.equal(check(big), REJECT.BIG);
    const wire = contract.wireLine(big);
    assert.ok(contract.lineBytes(wire) <= contract.NUMBERS.LINE_BYTES);
    assert.equal(contract.validateLine(wire, { upload: true }).ok, true);
    assert.deepEqual([wire.cast, wire.name], [undefined, big.name]);
    // An id that the season and episode don't give stays, and the name gives way, or it would be another episode there
    for (const [titleId, videoId, kept] of [["kitsu:12345", "kitsu:12345:5", true], ["kitsu:12345", "kitsu:12345:1:5", false]]) {
      const row = { ...LINE, titleId, videoId, season: 1, episode: 5, name: "名".repeat(80), type: "t".repeat(20), opinion: "dislike", opinionAt: T, opinionBy: "d".repeat(16) };
      const sent = contract.wireLine(row);
      assert.deepEqual([sent.videoId === videoId, sent.name === row.name, contract.videoOf(sent)], [kept, !kept, videoId]);
      assert.equal(contract.validateLine(sent, { upload: true }).ok, true);
    }
    // Every field as long as it may be: still a line that is taken
    const [most, much, by] = [9999999999999, 99999999, "d".repeat(16)];
    const longest = {
      ...LINE, viewer: "v".repeat(40), titleId: "t".repeat(80), videoId: "v".repeat(120), season: much, episode: much, type: "t".repeat(20),
      name: "🎬".repeat(100), start: most, end: most, serverStart: most, serverEditedAt: most, serverOpinionAt: most, seconds: much, duration: much, year: much, runtime: much, finished: false,
      opinion: "dislike", opinionAt: most, opinionBy: by, editedAt: most, editedBy: by, device: by, source: "estimated",
    };
    for (const one of [longest, { ...longest, source: "opinion", deletedAt: most, serverDeletedAt: most }]) {
      assert.equal(contract.validateLine(one).ok, true);
      const sent = contract.wireLine(one);
      assert.equal(sent.serverEditedAt, most, "the server's times don't count, and are never what is left out");
      assert.deepEqual(contract.validateLine(sent, { upload: true }), { ok: true });
      assert.ok(sent.name.isWellFormed(), "no character cut in half");
    }
  });

  test("a line's id says nothing about its title without the salt, and its raw id can be rebuilt", async () => {
    const raws = {
      vera: contract.rawSession("ab12", T, "tt0386676", 2, 3),
      estimated: contract.rawImport("kitsu:1"),
      opinion: contract.rawOpinion("tt0386676"),
    };
    assert.deepEqual(raws, { vera: `ab12:${T}:tt0386676:2:3`, estimated: "import:kitsu:1", opinion: "opinion:tt0386676" });
    assert.equal(contract.rawLegacy("tt1"), "legacy:tt1");
    const videos = [LINE, { ...LINE, videoId: undefined }, { titleId: "tt1" }, { titleId: "kitsu:1", videoId: "kitsu:1:9", season: 1, episode: 2 }].map(contract.videoOf);
    assert.deepEqual(videos, ["tt0386676:2:3", "tt0386676:2:3", "tt1", "kitsu:1:9"], "a line's video, also without its videoId");
    const id = await contract.opaqueId("salt", raws.vera);
    assert.equal(id, createHash("sha256").update(`salt${raws.vera}`).digest("hex"));
    assert.notEqual(id, await contract.opaqueId("", raws.vera));
    // Each also as the new id of a line that was taken back for its class and is clean after all
    assert.deepEqual(contract.rawIdCandidates({ ...LINE, id }), [raws.vera, `again-${raws.vera}`]);
    assert.deepEqual(contract.rawIdCandidates({ source: "estimated", titleId: "kitsu:1" }), [raws.estimated, "legacy:kitsu:1", "again-import:kitsu:1", "again-legacy:kitsu:1"]);
    assert.deepEqual(contract.rawIdCandidates({ source: "opinion", titleId: "tt0386676" }), [raws.opinion, `again-${raws.opinion}`]);
    assert.equal(contract.rawAgain(raws.vera), `again-${raws.vera}`);
    assert.deepEqual(contract.rawIdCandidates({ deletedAt: T, source: "vera" }), []);
  });

  test("a write here is stamped later than what it replaces, and says so", () => {
    const { nextStamp, written } = contract;
    assert.equal(nextStamp(LINE, "opinion", T), T);
    const liked = { ...LINE, opinion: "like", opinionAt: T };
    assert.deepEqual([nextStamp(liked, "opinion", T), nextStamp(liked, "opinion", T - 5000), nextStamp(liked, "opinion", T + 9)], [T + 1, T + 1, T + 9]);
    // What a server stamped is compared by …After, so a clock that was put right isn't held back by it
    const held = { ...liked, serverOpinionAt: T + 70, rejected: "x", unsent: ["session"] };
    assert.deepEqual([nextStamp(held, "opinion", T - 5000), nextStamp(held, "opinion", T)], [T - 5000, T + 1], "but one stamp is one write");
    const cleared = written(held, "opinion", { now: T - 5000, device: "tv" });
    assert.deepEqual(
      [cleared.opinionAt, cleared.opinionBy, cleared.serverOpinionAt, cleared.opinionAfter, cleared.unsent, cleared.rejected],
      [T - 5000, "tv", undefined, T + 70, ["session", "opinion"], undefined],
    );
    assert.equal(written(cleared, "opinion", { now: T, device: "ab12" }).opinionBy, undefined, "the line's own device needs no name");
    assert.equal(written(cleared, "opinion", { now: T, device: "tv" }).opinionAfter, T + 71, "nothing between them was sent, and it is later still");
    const session = written({ ...LINE, serverStart: 4, serverEnd: 5, serverEditedAt: 6 }, "session", { now: T + 1, device: "ab12" });
    assert.deepEqual([session.serverStart, session.serverEnd, session.serverEditedAt, session.editedAfter], [4, undefined, undefined, 6]);
    // A delete leaves nothing but itself, later than the opinion too; an opinion given after it is later than the delete
    const gone = written({ ...held, rawId: "r", seq: 2, madeUnder: "old" }, "delete", { now: T - 9, device: "tv" });
    assert.deepEqual(gone, { id: LINE.id, viewer: "main", rawId: "r", seq: 2, deletedAt: T - 9, deletedAfter: T + 70, unsent: ["delete"] });
    assert.equal(contract.validateLine(gone).ok, true);
    const back = written(gone, "opinion", { now: T - 20, device: "tv" });
    assert.deepEqual([back.opinionAt, back.opinionAfter, back.deletedAfter, back.unsent], [T - 8, T + 71, T + 70, ["delete", "opinion"]]);
  });

  test("a write on one of the rows that are read as one line beats what is on the others", () => {
    const { nextStamp, written } = contract;
    const other = { ...LINE, viewer: "kid", opinion: "dislike", opinionAt: T + 40 };
    assert.deepEqual([nextStamp(LINE, "opinion", T, [other]), nextStamp(LINE, "opinion", T + 90, [other])], [T + 41, T + 90]);
    const how = { now: T, device: "ab12", fields: { opinion: "like" } };
    const liked = written(LINE, "opinion", { ...how, also: [other] });
    assert.deepEqual([liked.viewer, liked.opinion, liked.opinionAt, liked.opinionAfter], ["main", "like", T + 41, undefined]);
    // What a server stamped there is a floor here, and a delete there is one for an opinion
    const heard = written(LINE, "opinion", { ...how, also: [{ ...other, serverOpinionAt: T + 70 }] });
    assert.deepEqual([heard.opinionAt, heard.opinionAfter], [T, T + 70]);
    const gone = { id: LINE.id, viewer: "kid", deletedAt: T + 5, serverDeletedAt: T + 80 };
    assert.equal(written(LINE, "opinion", { ...how, also: [gone, other] }).opinionAfter, T + 80);
    assert.deepEqual(other, { ...LINE, viewer: "kid", opinion: "dislike", opinionAt: T + 40 }, "the others stay as they are");
  });

  test("a rating brings a deleted line back whole, and clearing it leaves only the tombstone", () => {
    const { written, validateLine } = contract;
    const gone = written({ ...LINE, rawId: "r", seq: 2, serverEditedAt: 7, serverEnd: 5 }, "delete", { now: T, device: "ab12" });
    const { unsent: _, ...whole } = LINE;
    const fields = { ...whole, source: "opinion", day: "", start: 0, end: 0, seconds: 0, finished: false, editedAt: T + 5, opinion: "like" };
    const back = written(gone, "opinion", { now: T + 5, device: "ab12", fields });
    assert.deepEqual([validateLine(back).ok, back.opinion, back.opinionBy, back.unsent], [true, "like", undefined, ["delete", "opinion"]]);
    assert.equal(validateLine({ ...back, unsent: ["session"] }).ok, false, "it has no session that could be waiting");
    assert.equal(validateLine({ ...gone, unsent: ["session"] }).ok, false);
    const heard = { ...back, serverDeletedAt: T + 60, serverOpinionAt: T + 61, serverEditedAt: T + 61, serverStart: 0, serverEnd: 0, unsent: undefined };
    const cleared = written(heard, "opinion", { now: T + 9, device: "ab12", fields: { opinion: "" } });
    assert.deepEqual(cleared, {
      id: LINE.id, viewer: "main", rawId: "r", seq: 2, deletedAt: T, serverDeletedAt: T + 60,
      opinion: "", opinionAt: T + 9, opinionBy: "ab12", opinionAfter: T + 61, unsent: ["opinion"],
    });
    assert.equal(validateLine(cleared).ok, true);
    // A delete that nothing had to know of (local): a clean rating on that line goes out, so its delete does too
    const kept = written({ ...LINE, adult: "legacy" }, "delete", { now: T, device: "ab12" });
    const hidden = { ...kept, local: true };
    const shown = written(hidden, "opinion", { now: T + 5, device: "ab12", fields });
    assert.deepEqual([shown.local, shown.unsent, validateLine(shown).ok], [undefined, ["delete", "opinion"], true]);
    assert.equal(contract.wireLine(shown).opinion, "like");
    const settledDelete = written({ ...hidden, unsent: undefined }, "opinion", { now: T + 5, device: "ab12", fields });
    assert.deepEqual(settledDelete.unsent, ["delete", "opinion"], "also when it wasn't named");
    assert.equal(written(hidden, "opinion", { now: T + 5, device: "ab12", fields: { ...fields, adult: "legacy" } }).local, true);
    // On a line that wasn't deleted a clear takes nothing else away, and a stamp that is given is kept
    const live = written({ ...LINE, opinion: "like", opinionAt: T }, "opinion", { now: T + 1, device: "ab12", fields: { opinion: "", opinionAt: T + 40 } });
    assert.deepEqual([live.titleId, live.opinion, live.opinionAt], [LINE.titleId, "", T + 40]);
  });

  test("an answer settles the write it is about, and tells a newer one what it has to beat", () => {
    const { settled, stamped, written } = contract;
    const times = { sentAt: T + 100, now: T + 20100 };
    const row = { ...LINE, opinion: "like", opinionAt: T, unsent: ["session", "opinion"], rawId: "r" };
    const theirs = stamped(contract.wireLine(row), times);
    const me = { device: "ab12", skew: 0 };
    const done = settled(row, theirs, me);
    assert.deepEqual(done, { ...theirs, rawId: "r" }, "everything it sent is accepted");
    assert.deepEqual(settled(done, theirs, me), done, "hearing it twice changes nothing");
    // Cleared while the like was on its way: that stays unsent, and will be later than the like
    const cleared = written(row, "opinion", { now: T + 50, device: "ab12", fields: { opinion: "" } });
    const waiting = settled(cleared, theirs, me);
    assert.deepEqual([waiting.unsent, waiting.opinion, waiting.opinionAfter, waiting.serverOpinionAt], [["opinion"], "", theirs.serverOpinionAt, undefined]);
    assert.equal(waiting.serverEditedAt, theirs.serverEditedAt);
    assert.ok(stamped(contract.wireLine(waiting), { sentAt: T + 20200, now: T + 20210 }).serverOpinionAt > theirs.serverOpinionAt);
    // Only a waiting part is raised, only by an older write, and never down again
    assert.equal(settled({ ...cleared, unsent: ["session"] }, theirs, me).opinionAfter, undefined);
    assert.equal(settled({ ...cleared, opinionAt: T - 1 }, theirs, me).opinionAfter, undefined);
    assert.equal(settled({ ...cleared, opinionAfter: T + 90000 }, theirs, me).opinionAfter, T + 90000);
    assert.deepEqual(settled(cleared, { ...theirs, opinionBy: "tv", opinionAt: T + 50 }, me).unsent, ["opinion"], "the same moment, another writer");
    // A rating given while the delete below it was on its way: later than that delete, here as well
    const gone = { id: LINE.id, viewer: "main", deletedAt: T + 60, unsent: ["delete"] };
    const back = { ...cleared, source: "opinion", opinion: "like", opinionAt: T + 61, deletedAt: T + 60, unsent: ["delete", "opinion"] };
    const after = settled(back, stamped(contract.wireLine(gone), times), me);
    assert.deepEqual([after.serverDeletedAt, after.opinionAfter, after.unsent], [T + 20060, T + 20060, ["opinion"]]);
    assert.equal(cleared.serverOpinionAt, undefined, "and the rows given are never changed");
  });

  test("a waiting write that is taken for newer than another device's is sent as newer than it", () => {
    const { settled, isTombstone } = contract;
    const skew = 1000;
    const mine = { ...LINE, opinion: "like", opinionAt: T, unsent: ["opinion"] };
    const pulled = (at, more) => ({ ...LINE, opinion: "dislike", opinionAt: 5, opinionBy: "tv", serverOpinionAt: at, ...more });
    const after = (row, theirs) => {
      const { opinionAfter, deletedAfter, editedAfter } = settled(row, theirs, { device: "ab12", skew });
      return [editedAfter, opinionAfter, deletedAfter];
    };
    assert.deepEqual(after(mine, pulled(T + 999)), [undefined, T + 999, undefined]);
    assert.deepEqual(after(mine, pulled(T + 1000)), [undefined, T + 1000, undefined], "a tie goes to the waiting one");
    assert.deepEqual(after(mine, pulled(T + 1001)), [undefined, undefined, undefined], "theirs is newer: the merge takes it");
    assert.deepEqual(after({ ...mine, opinionAfter: T + 2000 }, pulled(T + 2001)), [undefined, T + 2001, undefined], "a known floor counts too");
    // Whoever's clock says what: the writer's own stamp says nothing about another device's
    assert.deepEqual(after(mine, pulled(T + 1001, { opinionAt: T - 9 })), [undefined, undefined, undefined]);
    // A delete and an opinion have to beat each other, a session only a session
    const gone = { id: LINE.id, viewer: "main", deletedAt: T, unsent: ["delete"] };
    assert.deepEqual(after(gone, pulled(T + 900)), [undefined, undefined, T + 900]);
    assert.deepEqual(after(gone, pulled(T + 1001)), [undefined, undefined, undefined]);
    const theirDelete = (at) => ({ id: LINE.id, viewer: "main", deletedAt: 5, serverDeletedAt: at });
    assert.equal(isTombstone(theirDelete(1)), true);
    assert.deepEqual(after(mine, theirDelete(T + 900)), [undefined, T + 900, undefined]);
    assert.deepEqual(after(mine, theirDelete(T + 1001)), [undefined, undefined, undefined], "nor does a delete's own stamp, against an opinion");
    assert.deepEqual(after({ ...gone, deletedAt: T - 5000 }, theirDelete(T - 4100)), [undefined, undefined, T - 4100]);
    const edited = { ...LINE, unsent: ["session"] };
    const theirEdit = { ...LINE, editedAt: 5, editedBy: "tv", serverEditedAt: T + 900, serverEnd: 0 };
    assert.deepEqual(after(edited, theirEdit), [T + 900, undefined, undefined]);
    assert.deepEqual(after(edited, pulled(T + 900)), [undefined, undefined, undefined]);
    // This device's own writes go by its own stamps alone: this one is the later of the two, whatever the guess says
    assert.deepEqual(after(mine, { ...LINE, opinion: "dislike", opinionAt: T + 1, serverOpinionAt: T + 900 }),
      [undefined, undefined, undefined]);
  });

  test("a serverStart of 0 is none", () => {
    const { settled, stamped } = contract;
    const how = { device: "ab12", skew: 0 };
    assert.equal(settled({ ...LINE, serverStart: 0, unsent: ["session"] }, { ...LINE, serverStart: 7 }, how).serverStart, 7);
    assert.equal(settled({ ...LINE, serverStart: 7, unsent: ["session"] }, { ...LINE, serverStart: 0 }, how).serverStart, 7);
    assert.equal(settled({ ...LINE, serverStart: 7, unsent: ["session"] }, { ...LINE, serverStart: 9 }, how).serverStart, 7, "the first one stays");
    assert.equal("serverStart" in settled({ ...LINE, unsent: ["session"] }, { ...LINE, serverStart: 0 }, how), false);
    const at = { sentAt: T + 50, now: T };
    assert.equal(stamped({ ...LINE, serverStart: 0 }, at).serverStart, LINE.start - 50, "turned, as if it had none");
    assert.equal(stamped({ ...LINE, serverStart: 7 }, at).serverStart, 7);
  });

  test("the numbers the plan settles", () => {
    const n = contract.NUMBERS;
    assert.deepEqual(
      [n.LINE_BYTES, n.UPLOAD_LINES, n.ALONG_LINES, n.HISTORY_ROWS, n.IMPORT_TITLES, n.HIDDEN_TITLES, n.POSTER_LOOKUPS],
      [700, 200, 20, 200, 300, 2000, 20],
    );
    assert.deepEqual([n.LINES, n.SIDE_ROWS, n.PARTS, n.RECENT_LINES, n.PULL_BYTES], [16000, 500, 32, 60, 1048576]);
    assert.deepEqual([n.META_AT_ONCE, n.META_PER_MINUTE, n.RECLASSIFY_PER_LAUNCH], [2, 30, 20]);
    assert.deepEqual([n.MIN_WATCH_SECONDS, n.JOIN_MS], [300, 600000]);
    assert.deepEqual([n.GAVE_UP_MS, n.DROPPED_MS, n.HARD_DELETE_MS].map((ms) => ms / 86400000), [7, 30, 30]);
    assert.deepEqual([n.STORY_FROM, n.STORY_TO, n.STORY_MIN_WATCHES], ["12-01", "01-15", 10]);
  });
});

describe("the vera/stats file map", () => {
  test("names every module once", () => {
    const listed = statsAllJsFiles();
    assert.equal(new Set(listed).size, listed.length);
    assert.deepEqual([...listed].sort(), readdirSync(join(repoRoot, "vera/stats")).filter((f) => f.endsWith(".js")).map((f) => `vera/stats/${f}`).sort());
  });

  test("puts the diary before the old stats, which will call it, and leaves both open to every target", () => {
    const plugin = read("dxbi.plugin.js");
    const begins = [...Object.keys(STATS_BLOCKS), "vera/stats/legacy.js"].map((block) => {
      const at = plugin.indexOf(`/* VERA:BEGIN ${block} */`);
      assert.ok(at > 0, block);
      return at;
    });
    assert.deepEqual(begins, [...begins].sort((a, b) => a - b));
    for (const [block, files] of Object.entries(STATS_BLOCKS)) {
      const text = plugin.slice(plugin.indexOf(`/* VERA:BEGIN ${block} */`), plugin.indexOf(`/* VERA:END ${block} */`));
      assert.ok(!text.includes("__VERA_TARGET__"), `${block}: no target is left out`);
      for (const file of files) assert.ok(text.includes(`/* VERA:SUBMODULE ${file} */`), file);
    }
    const worker = read("tools/profile-sync/worker.js");
    const order = [...STATS_WORKER_FILES, "vera/sync/worker/diary.js", "vera/sync/worker/index.js"].map((file) => worker.indexOf(file));
    assert.ok(order.every((at) => at > 0));
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
  });
});

// Wave 0b ships the modules empty. The stream that writes a method takes it out of these lists.
describe("the diary's stubs", () => {
  // Reading anything at all from the plugin fails the test: no fetch, no IndexedDB, no settings
  const untouchable = new Proxy({}, { get(_, key) { throw new Error(`the stub used host.${String(key)}`); } });

  test("every answer and edit is there, and those that aren't written yet answer without touching anything", async () => {
    const stats = createVeraStats(untouchable);
    const [answers, edits] = [STATS_DX_METHODS.answers, STATS_DX_METHODS.edits].map((list) => list.map((name) => name.replace("phone.", "")));
    for (const name of answers) {
      assert.equal(await stats[name]({ v: 3, id: "tt1", year: 2026 }), null, name);
      assert.equal(VERA_FILTERED_DX_METHODS.includes(`phone.${name}`), true, name);
    }
    for (const name of edits) if (name !== "statsDeleteAll") assert.deepEqual(await stats[name]({ id: "tt1" }), { ok: false, reason: "off" }, name);
    const rest = Object.keys(stats).filter((name) => !answers.includes(name) && !edits.includes(name));
    assert.deepEqual(rest.sort(), [
      "accountReady", "accountSwitched", "diaryAlong", "diaryClose", "diaryHeard", "diaryProgress", "diaryStart", "diaryWaiting",
      "endpointChanged", "flushDiary", "pageLoads", "pageVideo", "rated", "syncToggled", "viewersMerged", "viewersPurged", "viewersSeen",
    ]);
  });

  test("so does every module behind them that isn't written yet", async () => {
    let methods = 0;
    for (const file of STATS_BLOCKS["vera/stats/engine"].filter((one) => !one.endsWith("series-merge-client.js"))) {
      for (const [name, make] of Object.entries(await import(`../../../${file}`))) {
        if (!name.startsWith("create")) continue;
        const module = make(untouchable, untouchable);
        for (const [method, call] of Object.entries(module)) {
          await call();
          methods++;
        }
      }
    }
    assert.ok(methods > 0, `${methods} methods`);
  });

  test("Delete all: the diary first, then the old stats of every id that is this viewer", async () => {
    const device = diaryHost({
      now: () => 1000, viewers: () => ({ current: () => ({ id: "main" }) }), cloudSync: () => null, search: () => ({ isKidsViewer: () => true }),
      adultTitleClass: () => "clean", streamAdultMarked: () => false,
    }), forgot = [];
    device.host.stats = () => ({ device: () => "phone", veraBefore: () => null, veraForget: (id, how) => forgot.push([id, how]) });
    const stats = createVeraStats(device.host);
    const until = async (done) => { for (const end = Date.now() + 5000; !done(await dump(device.databases)); await new Promise((r) => setTimeout(r, 5))) assert.ok(Date.now() < end, String(done)); };
    stats.viewersMerged({ kid: "main" });
    await until((now) => now?.meta.has("alias:kid"));
    const path = { type: "movie", id: "tt1" };
    stats.diaryStart({ playbackId: "p1", viewer: "kid", selected: { stream: {}, streamRequest: { path }, metaRequest: { path } }, meta: null });
    stats.diaryClose({ playbackId: "p1", timeMs: 5000, durationMs: 6000000, playedMs: 5000, finished: false, retry: true });
    await until((now) => now.meta.get("open:p1")?.retry);
    assert.deepEqual(await stats.statsDeleteAll(), { ok: true });
    assert.deepEqual(forgot, [["main", { everywhere: true }], ["kid", { everywhere: true }]]);
    const { meta } = await dump(device.databases);
    assert.deepEqual([...meta.keys()].filter((key) => key.startsWith("open:")), []);
    assert.deepEqual(meta.get("outbox").filter((op) => op.op === "deleteAll").map((op) => op.viewers), [["main", "kid"]]);
    device.without();
    stats.accountSwitched();
    forgot.length = 0;
    assert.deepEqual([await stats.statsDeleteAll(), forgot], [{ ok: false, reason: "storage" }, []], "nothing goes when the diary couldn't");
    await stats.accountSwitched();
  });

  test("the pure rules of split series change nothing", () => {
    assert.equal(veraSeriesMerge.judge({}, {}), null);
    assert.equal(veraSeriesMerge.isParentCandidate("a", 1, "a", 1), false);
    assert.equal(veraSeriesMerge.parentVideoFor(null, "tt1:1:1"), "tt1:1:1");
  });
});
