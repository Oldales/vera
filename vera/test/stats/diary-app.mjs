// What a page of the app has of the watch diary, for tests that play something: vera/stats/plays.js and recorder.js on the
// real store, and window.__dxbi's three calls. The clock is the one the page's own code reads too (pass(ms)).
import { veraAdultStored, veraAdultTitleClass } from "../../core/adult-safety.js";
import { veraAdultMarkers, veraStreamAdultMarked } from "../../picker/normalize.js";
import { veraDiaryContract as C } from "../../stats/contract.js";
import { createStatsMetaFetch } from "../../stats/meta-fetch.js";
import { createDiaryPlays } from "../../stats/plays.js";
import { createDiaryRecorder } from "../../stats/recorder.js";
import { createDiaryStore } from "../../stats/store.js";
import { diaryHost } from "./diary-host.mjs";

/** t: the test's own context: its mock clock ends with it. */
export function testClock(t) {
  const real = Date.now;
  let ahead = 0;
  t.mock.method(Date, "now", () => real() + ahead);
  return { pass: (ms) => { ahead += ms; } };
}

/** titles: id -> what a lookup says of it. adultAddons: the addresses of 18+ addons; null: Stremio's core doesn't answer. */
export function diaryApp({ titles = {}, adultAddons = [], adultAddonsHost, ...more } = {}) {
  const viewer = { id: "v1" };
  const io = diaryHost({
    now: () => Date.now(), viewers: () => ({ current: () => viewer }), creditsAt: () => 0,
    adultTitleClass: veraAdultTitleClass, adultStored: veraAdultStored,
    streamAdultMarked: (stream, meta, videoId) => veraStreamAdultMarked(stream, meta, { videoId }),
    adultMarkers: veraAdultMarkers, adultAddons: adultAddonsHost || (async (urls) => adultAddons && urls.some((url) => adultAddons.includes(url))), ...more,
  });
  const it = {
    ...io, viewer, titles, lookups: [], told: [],
    /** The page starts, or starts again: nothing it had in memory is there any more. */
    start() {
      const parts = { queue: { add() {} } };
      parts.store = createDiaryStore(io.host, parts);
      parts.metaFetch = {
        facts: createStatsMetaFetch(io.host, parts).facts, budget: () => 20,
        async meta(type, id) { it.lookups.push(id); return it.titles[id] || null; },
      };
      parts.recorder = createDiaryRecorder(io.host, parts);
      parts.plays = createDiaryPlays(io.host, parts);
      Object.assign(it, parts, { parts });
      const note = (name, fn) => (about) => { it.told.push([name, about]); fn(about); };
      it.dx = {
        diaryStart: note("start", (play) => parts.plays.started(play)),
        diaryProgress: note("progress", (tick) => parts.recorder.diaryProgress(tick)),
        diaryClose: note("close", (end) => parts.recorder.diaryClose(end)),
      };
      return it;
    },
    async quiet() { for (let i = 0; i < 4; i++) { await it.recorder.idle(); await new Promise((r) => setImmediate(r)); } },
    async lines(id = "v1") {
      await it.quiet();
      return (await it.store.lines(id)).filter((row) => !C.isTombstone(row)).sort((a, b) => a.start - b.start);
    },
    async sessions() { await it.quiet(); return (await it.store.sessions()).filter(([, one]) => !one.gone).map(([key]) => key); },
  };
  return it.start();
}
