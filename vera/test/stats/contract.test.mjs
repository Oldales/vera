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
      { shift: 1.5 }, { shift: "1" }, { shift: -T - 1 },
    ]) assert.equal(check(change), REJECT.BAD, JSON.stringify(change));
    for (const change of [{ editedBy: "tv" }, { opinion: "like", opinionAt: T, opinionBy: "tv" }, { titleId: "t".repeat(80) }, { videoId: "v".repeat(120) }, { shift: -5000 }]) {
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
    assert.equal(check({ local: true }, {}), REJECT.BAD, "only a tombstone is marked so");
    const wire = contract.wireLine({ ...LINE, rawId: "r", unsent: ["session"], classPending: true, streamStubs: [{ text: "s" }], rejected: "x", seq: 1, serverStart: LINE.start });
    assert.deepEqual(wire, LINE);
    assert.equal(check({ madeUnder: "old" }, {}), "ok");
    assert.equal(check({ madeUnder: "a b" }, {}), REJECT.BAD);
    assert.deepEqual(contract.wireLine({ ...LINE, madeUnder: "old" }), { ...LINE, viewer: "old" }, "sent under the id it was made under");
  });

  test("server times go out on the clock the device has when it sends", () => {
    const stamps = { serverStart: T - 1000, serverEnd: T, serverEditedAt: T + 5, serverOpinionAt: T + 6 };
    const row = { ...LINE, opinion: "like", opinionAt: 77, ...stamps };
    assert.equal(contract.validateLine(row).ok, true);
    for (const skew of [0, 3600000, -86400000]) {
      const wire = contract.wireLine(row, skew);
      assert.deepEqual([wire.start, wire.end, wire.shift], [LINE.start, LINE.end, -1000 - skew], "the recorder's start is never changed");
      assert.deepEqual([wire.editedAt, wire.opinionAt], [T + 5 - skew, T + 6 - skew]);
      assert.equal(contract.validateLine(wire, { upload: true }).ok, true);
    }
    // Written here since: its own stamps, and only the start is still the server's
    const { serverEditedAt: _, serverEnd: __, serverOpinionAt: ___, ...written } = row;
    const wire = contract.wireLine({ ...written, editedAt: T + 9, opinionAt: T + 8 }, 5000);
    assert.deepEqual([wire.editedAt, wire.opinionAt, wire.shift], [T + 9, T + 8, -6000]);
    const gone = { id: LINE.id, viewer: "main", deletedAt: 5, serverDeletedAt: T, opinion: "", opinionAt: 6, opinionBy: "tv", serverOpinionAt: T + 1 };
    assert.deepEqual(contract.wireLine(gone, 1000), { id: LINE.id, viewer: "main", deletedAt: T - 1000, opinion: "", opinionAt: T - 999, opinionBy: "tv" });
    // No start, no shift; and a clock that is far off still makes a line
    const opinion = { ...row, source: "opinion", start: 0, end: 0, seconds: 0, day: "", finished: false };
    assert.equal(contract.wireLine(opinion, 1000).shift, undefined);
    const far = contract.wireLine(row, 2 * T);
    assert.deepEqual([far.start + far.shift, far.editedAt, contract.validateLine(far, { upload: true }).ok], [1, 1, true]);
    assert.equal(check({ shift: 5 }, {}), REJECT.BAD, "a stored row has none");
  });

  test("a long line is shortened to fit, extras first and the name last", () => {
    const big = { ...LINE, name: "名".repeat(100), cast: ["é".repeat(90), "é".repeat(90), "é".repeat(90)], directors: ["é".repeat(90)] };
    assert.equal(check(big), REJECT.BIG);
    const wire = contract.wireLine(big);
    assert.ok(contract.lineBytes(wire) <= contract.NUMBERS.LINE_BYTES);
    assert.equal(contract.validateLine(wire, { upload: true }).ok, true);
    assert.deepEqual([wire.cast, wire.name], [undefined, big.name]);
    // Every field as long as it may be: still a line that is taken
    const [most, much, by] = [9999999999999, 99999999, "d".repeat(16)];
    const longest = {
      ...LINE, viewer: "v".repeat(40), titleId: "t".repeat(80), videoId: "v".repeat(120), season: much, episode: much, type: "t".repeat(20),
      name: "🎬".repeat(100), start: most, end: most, serverStart: 1, seconds: much, duration: much, year: much, runtime: much, finished: false,
      opinion: "dislike", opinionAt: most, opinionBy: by, editedAt: most, editedBy: by, device: by, source: "estimated",
    };
    for (const one of [longest, { ...longest, source: "opinion", deletedAt: most }]) {
      assert.equal(contract.validateLine(one).ok, true);
      const sent = contract.wireLine(one);
      if (!one.deletedAt) assert.equal(sent.shift, 1 - most);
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

  test("a new opinion is always stamped later than the one it replaces", () => {
    assert.equal(contract.nextOpinionAt(T, 0), T);
    assert.equal(contract.nextOpinionAt(T, T), T + 1);
    assert.equal(contract.nextOpinionAt(T, T + 5000), T + 5001);
  });

  test("the numbers the plan settles", () => {
    const n = contract.NUMBERS;
    assert.deepEqual(
      [n.LINE_BYTES, n.UPLOAD_LINES, n.PULL_LINES, n.HISTORY_ROWS, n.IMPORT_TITLES, n.HIDDEN_TITLES, n.POSTER_LOOKUPS, n.SIDE_ROWS],
      [700, 200, 2000, 200, 300, 2000, 20, 1000],
    );
    assert.deepEqual([n.QUOTA_BYTES, n.PUBLIC_QUOTA_BYTES], [20 * 1024 * 1024, 5 * 1024 * 1024]);
    assert.deepEqual([n.META_AT_ONCE, n.META_PER_MINUTE, n.RECLASSIFY_PER_LAUNCH], [2, 30, 20]);
    assert.deepEqual([n.MIN_WATCH_SECONDS, n.JOIN_MS, n.UPLOAD_EVERY_MS], [300, 600000, 120000]);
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

  test("every answer and edit is there and answers without touching anything", async () => {
    const stats = createVeraStats(untouchable);
    const [answers, edits] = [STATS_DX_METHODS.answers, STATS_DX_METHODS.edits].map((list) => list.map((name) => name.replace("phone.", "")));
    for (const name of answers) {
      assert.equal(await stats[name]({ v: 3, id: "tt1", year: 2026 }), null, name);
      assert.equal(VERA_FILTERED_DX_METHODS.includes(`phone.${name}`), name !== "statsStory", name);
    }
    for (const name of edits) assert.deepEqual(await stats[name]({ id: "tt1" }), { ok: false, reason: "off" }, name);
    const rest = Object.keys(stats).filter((name) => !answers.includes(name) && !edits.includes(name));
    assert.deepEqual(rest.sort(), [
      "accountReady", "accountSwitched", "diaryClose", "diaryProgress", "diaryStart", "endpointChanged", "flushDiary",
      "syncToggled", "viewersMerged", "viewersPurged", "viewersSeen",
    ]);
    for (const name of rest) assert.equal(stats[name](), undefined, name);
  });

  test("so does every module behind them", async () => {
    let methods = 0;
    for (const file of Object.values(STATS_BLOCKS).flat()) {
      if (file.endsWith("/api.js")) continue;
      for (const [name, make] of Object.entries(await import(`../../../${file}`))) {
        if (!name.startsWith("create")) continue;
        const module = make(untouchable, untouchable);
        for (const [method, call] of Object.entries(module)) {
          await call();
          methods++;
        }
      }
    }
    assert.ok(methods > 40, `${methods} methods`);
  });

  test("the pure rules change nothing", () => {
    assert.equal(veraDiaryMerge.mergeLines(LINE, { ...LINE, seconds: 1 }), LINE);
    assert.equal(veraDiaryMerge.overlaps(LINE, LINE), false);
    assert.deepEqual(veraDiaryMerge.countOnce([LINE, LINE]), [LINE, LINE]);
    assert.equal(veraSeriesMerge.judge({}, {}), null);
    assert.equal(veraSeriesMerge.isParentCandidate("a", 1, "a", 1), false);
    assert.equal(veraSeriesMerge.parentVideoFor(null, "tt1:1:1"), "tt1:1:1");
  });
});
