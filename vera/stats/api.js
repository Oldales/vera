import { createStatsHistory } from "./history.js";
import { createStatsImport } from "./import.js";
import { createStatsLists } from "./lists.js";
import { createStatsMetaFetch } from "./meta-fetch.js";
import { createStatsOpinions } from "./opinions.js";
import { createDiaryPlays } from "./plays.js";
import { createDiaryQueue } from "./queue.js";
import { createDiaryRecorder } from "./recorder.js";
import { createSeriesMergeClient } from "./series-merge-client.js";
import { createDiaryStore } from "./store.js";
import { createStatsStory } from "./story.js";
import { createStatsSummary } from "./summary.js";
import { createDiarySync } from "./sync.js";

// veraStats: the watch diary's one object, on every target (TV2 and Windows call it directly, the phones through the
// one-line phone.stats… wrappers in phone-bridge.js). STUB: Stream I writes the answers.
//
// Every module gets the same (host, parts): host is the plugin's globals (STATS_WIRING in manifest.mjs), parts the other
// modules, filled in before any of them is called. So a module may use parts.x in a method, never while it is created.
//
// Answers are null until they are written, which the pages read as "didn't load". Their shapes are in contract.js.
// Every method that answers titles filters them for the current viewer itself (restrict.verdict; null is "no" for a
// Kids viewer), because TV2 and Windows never pass through VERA_LISTS.
//
// What the builds get: lines, imports, covered imports, old titles and opinions each go through
// veraSeriesMerge.shown(rows, parts.series.known, refused) first, once parts.series.load() is done. refused(id, type, row) is
// true for an id in statsHidden, for one that restrict.verdict refuses, and with 18+ off for a row whose class (adult, which
// all five kinds of row have) isn't "clean". A missing one isn't.
// A show that known() says undefined about is its own show in this answer; resolve() looks it up for a later one.
// statsHistory's hidden goes through the same filter, only without statsHidden. It has names, and phone.veraKeep can't tell an
// 18+ one: with 18+ off a title is left out when any row of it has another class than "clean". Its name is only ever one that
// such a row has. After shown a show that was hidden under two ids is one entry.
// statsHide and statsSetOpinion get the id of an answer, so the merged show's, while statsHidden and the diary have the ids
// things were saved under: veraSeriesMerge.idsOf finds those.
export function createVeraStats(host) {
  const parts = {};
  parts.store = createDiaryStore(host, parts);
  parts.metaFetch = createStatsMetaFetch(host, parts);
  parts.recorder = createDiaryRecorder(host, parts);
  parts.plays = createDiaryPlays(host, parts);
  parts.queue = createDiaryQueue(host, parts);
  parts.sync = createDiarySync(host, parts);
  parts.series = createSeriesMergeClient(host, parts);
  parts.imports = createStatsImport(host, parts);
  parts.lists = createStatsLists(host, parts);
  parts.summary = createStatsSummary(host, parts);
  parts.history = createStatsHistory(host, parts);
  parts.story = createStatsStory(host, parts);
  parts.opinions = createStatsOpinions(host, parts);
  const off = () => ({ ok: false, reason: "off" });
  // Without sync no answer of the server says when to copy a profile's likes
  const copyLikes = () => { if (!parts.sync.state().on) parts.opinions.copyOnce(host.viewers().current().id); };

  return {
    // Answers
    async statsV3(_options) { return null; },
    async statsHistory(_options) { return null; },
    async statsStory(_options) { return null; },
    async statsDecadeTitles(_options) { return null; },
    // Edits, all for the current viewer: { ok, reason? }
    async statsDeleteLine(_lines) { return off(); },
    async statsSetOpinion(_change) { return off(); },
    async statsHide(_change) { return off(); },
    // The diary, and the old stats with it, on every device (PLAN, item 15). What plays goes on in a new line
    async statsDeleteAll() {
      const viewer = host.viewers().current().id, family = await parts.store.family(viewer);
      if (!(await parts.store.deleteAll(viewer))) return { ok: false, reason: "storage" };
      for (const id of family) host.stats().veraForget(id, { everywhere: true });
      await parts.recorder.deleted(family);
      return { ok: true };
    },
    async statsRemoveImport() { return off(); },
    // What the players tell (window.__dxbi.diaryStart …: vera/bridge/playback/diary.js, and mpv or VLC on Windows), the page's
    // own video on Windows (vera/stats/legacy.js), a like or dislike, and the save stats.flush() starts with
    diaryStart(play) {
      parts.plays.started(play);
      copyLikes();
    },
    diaryProgress(tick) { parts.recorder.diaryProgress(tick); },
    diaryClose(end) { parts.recorder.diaryClose(end); },
    pageVideo(what, ...about) {
      parts.plays[what](...about);
      if (what === "opens") copyLikes();
    },
    rated(change) { parts.opinions.rated(change); },
    flushDiary() { parts.recorder.flush(); },
    // From vera/sync/cloud-sync.js. diaryWaiting: { first, last, retryAt } since when something waits to be sent, or null
    diaryWaiting() { return parts.queue.waits(); },
    diaryAlong() { return parts.sync.along(); },
    diaryHeard(body, answer) { return parts.sync.heard(body, answer); },
    viewersSeen(ids) { parts.sync.viewersSeen(ids); },
    viewersPurged(ids) { parts.sync.viewersPurged(ids); },
    viewersMerged(aliases) { parts.sync.viewersMerged(aliases); },
    endpointChanged() { parts.sync.endpointChanged(); },
    syncToggled(on) { parts.sync.syncToggled(on); },
    accountReady() { parts.sync.accountReady(); },
    // From the app's calls (vera/bridge/engine-rpc.js): lookups wait while Home or Search is loading
    pageLoads(method, work) { parts.metaFetch.pageLoads(method, work); },
    // The account-switch hook: synchronous. What is queued goes before the store closes
    accountSwitched() {
      parts.queue.clear();
      parts.plays.reset();
      parts.recorder.reset();
      parts.opinions.reset();
      parts.metaFetch.clear();
      parts.sync.reset();
      parts.imports.reset();
      parts.series.clear();
      parts.store.reset();
    },
  };
}
