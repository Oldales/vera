// When a device talks to the sync service. Pure rules, in seconds; cloudSync keeps the times and the timers.
// Most accounts have one device: nothing ever comes back for it, so it asks at most once a day while it stays open and
// sends what changed there. One that heard another device lately asks as often as it always did.
// Proved in vera/proofs/SyncPaceSpec.lean (asks_daily, heard_then_quick, goes_within_half_hour,
// goes_within_three_hours).

const DAY_SECONDS = 86400;
const SYNC_ACTIVE_FOR = 1800, SYNC_KNOWN_FOR = 30 * DAY_SECONDS;
// What playing makes waits for the pause or the end, at most this long. On an account's only device nobody waits for it, and
// it is kept on the device all the while, so a whole film goes at once.
const SYNC_HOLD_MAX = 1800, SYNC_HOLD_ALONE = 3 * 3600;

export const syncPace = {
  // "active", "known" or "alone": what this device knows of the account's others. ago: how long ago another one changed
  // something (null: never heard). shared: a setup is shared with this account or by it, so changes come from others too.
  others(ago, shared) {
    if (ago !== null && ago <= SYNC_ACTIVE_FOR) return "active";
    return (ago !== null && ago <= SYNC_KNOWN_FOR) || shared ? "known" : "alone";
  },

  // How long after the last exchange it asks again. moment: "start" (the app starts), "back" (in front again), "open"
  // (it stays open)
  every(others, moment, playing) {
    if (others === "alone") return moment === "start" ? 900 : DAY_SECONDS;
    if (moment !== "open") return others === "active" ? 15 : 300;
    if (others === "active") return playing ? 900 : 180;
    return playing ? 1800 : 900;
  },

  due(others, moment, playing, since) {
    return since >= this.every(others, moment, playing);
  },

  // settings; watching: places, viewing time and watched marks; made: what Vera makes by itself; edit: the rest, which
  // someone did
  kind(key) {
    if (key === "settings") return "settings";
    if (/^(progress|statsShare|watchMarks):/.test(key)) return "watching";
    return /^(forYou|forYouSignals):/.test(key) ? "made" : "edit";
  },

  // How long a change waits after the last one to the same thing (and atMost after the first). null: until something
  // else goes, or the next exchange.
  wait(kind, others, playing) {
    if (kind === "made" && others === "alone") return null;
    if (playing && (kind === "watching" || kind === "made")) return others === "alone" ? SYNC_HOLD_ALONE : SYNC_HOLD_MAX;
    if (others === "alone") return 60;
    return kind === "settings" ? 2 : 20;
  },

  atMost(wait) {
    return Math.max(60, wait);
  },
};
