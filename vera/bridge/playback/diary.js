// The watch diary's input from the native players (vera/stats/plays.js has the page's side): a playback starts, goes on and
// closes. Nothing in playback waits for it, and none of it decides anything here.
import { veraFinished } from "../playback-session.js";

// Longer between two reports, and the page or the phone slept
const TICK_GAP_MS = 15000;

/** What was played since the last report (WatchDiarySpec.lean, playedSince). moved: how far the place went on. */
export function playedSince({ passed, moved, paused, cast }) {
  const both = Math.max(0, Math.min(passed, moved));
  if (passed >= TICK_GAP_MS) return cast ? both : 0;
  return paused ? both : Math.max(0, passed);
}

export function createPlaybackDiary({ api, now = Date.now } = {}) {
  const tell = (what, about) => {
    try { api.diagnostics[what](about); } catch (err) { console.warn("[Vera] the watch diary", err); }
  };
  const count = (active, timeMs, paused) => {
    const last = active.diary || { ms: 0, playingSince: 0, timeMs };
    const at = now(), passed = last.playingSince ? Math.max(0, at - last.playingSince) : 0;
    const ms = last.ms + playedSince({ passed, moved: timeMs - last.timeMs, paused, cast: active.veraTarget === "Cast" });
    active.diary = { ms, playingSince: paused ? 0 : at, timeMs };
    return ms;
  };

  return {
    /** Handed to the player. state: Stremio's, or the one a prepared episode was started from. */
    started(playback, state) {
      const meta = state?.metaItem?.type === "Ready" ? state.metaItem.content : null;
      tell("diaryStart", { playbackId: playback.playbackId, viewer: playback.viewer, selected: state?.selected, meta });
    },
    progress(active, timeMs, durationMs, paused) {
      tell("diaryProgress", { playbackId: active.playbackId, timeMs, durationMs, playedMs: count(active, timeMs, !!paused) });
    },
    /**
     * The player closed. [closing]: the page's own playback, null when it had let go of it. playerMs: how long the player
     * itself says it played, null when it doesn't say. It is over when it was watched to the end. If not, the same video goes on in the same line
     * for ten minutes: another stream or quality, the TV, or a short break (WatchDiarySpec.lean, joins).
     */
    closed({ closing, playbackId, timeMs, durationMs, ended, error, switched, playerMs = null, creditsAt = [] }) {
      // (the player's own count has what came after the last report; on a TV the page counts)
      const own = playerMs !== null && closing?.veraTarget !== "Cast";
      const pageMs = !closing ? 0 : own ? closing.diary?.ms || 0 : count(closing, timeMs, !closing.diary?.playingSince);
      const longer = (playerMs || 0) > pageMs;
      const finished = !switched && veraFinished(timeMs, durationMs, ended, error, creditsAt);
      tell("diaryClose", {
        playbackId, durationMs, ...(error ? {} : { timeMs }), finished, retry: !finished,
        ...(longer ? { playedMs: playerMs, resumed: true } : closing ? { playedMs: pageMs } : {}),
      });
    },
  };
}
