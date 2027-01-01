// Whether a video was watched to its end: one rule for the page's playback (vera/bridge/playback-session.js) and the watch
// diary (recorder.js, plays.js).

export const VERA_CREDITS_SLACK_MS = 10000;

// Vera (REV 140): finished, as a close counts it (marked watched, Continue Watching moves on): played to the end; at
// 90% or more (Stremio's own line: past it, its core starts the episode over next time, so it must be marked too); or
// closed in the credits, or in the 10 s before them (left as they start: the credit times are a few seconds off, and
// the page's and the player's can differ, so either counts). A credits time counts only past 60% and 5 s or
// more before the end (REV 131: an end-of-file marker or one near the start would mark a barely started episode watched, and the
// first one's in a file of two episodes is at half);
// the slack is at most 2% of the video and the close itself past half way, so a short clip isn't watched at its start.
export function veraFinished(timeMs, durationMs, ended, error, creditsAt) {
  if (error) return false;
  if (ended) return true;
  if (!(durationMs > 0) || !(timeMs > 0)) return false;
  if (timeMs >= durationMs * 0.9) return true;
  return (Array.isArray(creditsAt) ? creditsAt : [creditsAt]).some((sec) => {
    const c = Number(sec) * 1000;
    return c > durationMs * 0.6 && c <= durationMs - 5000 && timeMs > durationMs * 0.5 &&
      timeMs >= c - Math.min(VERA_CREDITS_SLACK_MS, durationMs * 0.02);
  });
}
