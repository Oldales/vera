// How a stream is doing in the computer's player, looked at once a second after a Play (vera/proofs/PlayWatchSpec.lean).
// The phone's and the TV's native players say this themselves (dxbi-tv.js).
// Directly importable as an ES module and synced into dxbi.plugin.js via `node vera/sync-modules.mjs`.
const PLAY_WATCH = { PLAYED_MS: 10000, BEGUN_MS: 2000, ERROR_MS: 5000, TAKEOVER_MS: 120000 };

export function createPlayWatch(deps = {}) {
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const started = now();
  let lookedAt = started;
  let lastTime = null; // the video's own clock at the last look, in ms
  let played = 0;
  let errorAt = null;
  return {
    // onPlayer: still in that player; time: the video's clock in seconds (null: no video yet); error: its error is up
    look({ onPlayer, time, error }) {
      const at = now();
      const elapsed = Math.max(0, at - lookedAt);
      lookedAt = at;
      if (!onPlayer) return "left";
      if (Number.isFinite(time)) {
        // (a seek, or a resume far into the film, counts for no more than the time that went by)
        if (lastTime !== null) played += Math.min(Math.max(0, time * 1000 - lastTime), elapsed);
        lastTime = time * 1000;
      }
      if (played >= PLAY_WATCH.PLAYED_MS) return "played";
      if (!error) { errorAt = null; return "wait"; }
      if (errorAt === null) errorAt = at;
      if (at - errorAt <= PLAY_WATCH.ERROR_MS) return "wait";
      return played < PLAY_WATCH.BEGUN_MS && at - started <= PLAY_WATCH.TAKEOVER_MS ? "failed" : "dropped";
    },
  };
}

// What a player address is for: { type, metaId, videoId }, or null
export function playerLinkOf(hash) {
  const parts = String(hash || "").replace(/^#/, "").split("?")[0].split("/")
    .map((p) => { try { return decodeURIComponent(p); } catch (_) { return p; } });
  return parts[1] === "player" && parts[5] && parts[6] && parts[7] ? { type: parts[5], metaId: parts[6], videoId: parts[7] } : null;
}
