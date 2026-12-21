// Episode progression and Up Next timing helpers (pure, directly importable ES module).
// Synced into dxbi.plugin.js via `node vera/sync-modules.mjs`.

// Out already: not marked upcoming, and no release date in the future
export function veraOut(v) {
  return !v.upcoming && (!v.released || Date.parse(v.released) <= Date.now());
}

// A series picks up where you are: the episode you were on, unless you finished it (90% or more, or
// marked watched and not really started again: under 2%, since Stremio leaves a tiny position after
// the end); then the next episode that is out, among the regular seasons (or, for a show numbered
// without seasons, among those). Caught up: that episode again.
export function veraNextUp(videos, savedId) {
  const cur = videos.find((v) => v.id === savedId);
  if (!cur) return null;
  const p = Number(cur.progress) || 0;
  if (!(p >= 90 || (cur.watched && p < 2))) return null;
  const seasonless = (v) => v.season === undefined || v.season === null;
  const kind = seasonless(cur) ? seasonless : cur.season > 0 ? (v) => v.season > 0 : null;
  if (!kind) return null; // a special (season 0): played again
  const list = videos.filter((v) => kind(v) && veraOut(v))
    .sort((a, b) => (a.season || 0) - (b.season || 0) || (a.episode || 0) - (b.episode || 0) || (Date.parse(a.released) || 0) - (Date.parse(b.released) || 0));
  const at = list.findIndex((v) => v.id === cur.id);
  return at >= 0 && at + 1 < list.length ? list[at + 1] : null;
}

// Never watched (or the saved episode is gone): the first episode that is out
export function veraFirstOut(videos) {
  return videos.filter((v) => v.season > 0 && veraOut(v)).sort((a, b) => a.season - b.season || a.episode - b.episode)[0] || null;
}

// (REV 131) How long before the end the Up next card opens without credit times: the setting's seconds, at most a
// third of the video, and on a short show the countdown plus a twelfth of what runs past 2 minutes, so 30 s - 2:00
// get the countdown alone (10 s), 3:00 15 s, a 7 minute show 35 s and 10 minutes or more the whole 50 s, with no
// cliff between. The phone's PlayerActivity.kt opens its card by the same rule.
export function veraNextCardWindowSec(durSec, cardSec, countdownSec = 10) {
  const d = Number(durSec) || 0;
  const c = Number(cardSec) || 0;
  const cd = Math.max(0, Number(countdownSec) || 0);
  if (!(d >= 30) || !(c > 0)) return 0;
  return Math.min(c, d / 3, cd + Math.max(0, (d - 120) / 12));
}

// Shared pure helper for Play Next timing (REV 128).
// Trigger seconds for next-episode preparation: supports 30 s shorts, 7/11 min cartoons, 22 min sitcoms/anime,
// and 45-60 min dramas, anchored ahead of validated second-half credits and Up Next card opening.
export function veraNextTriggerSec(durSec, creditsAtSec, nextCardSec = 50) {
  if (!(durSec >= 30)) return Infinity;
  if (durSec <= 90) return Math.min(5, durSec * 0.15);
  const cardWindow = veraNextCardWindowSec(durSec, nextCardSec, 10);
  const cardAt = cardWindow > 0 ? durSec - cardWindow : Infinity;
  const credits = creditsAtSec > durSec / 2 && creditsAtSec <= durSec - 5 ? creditsAtSec : Infinity;
  const base = Math.max(durSec - 420, durSec * 0.70);
  return Math.max(15, Math.min(base, credits - 150, cardAt - 90));
}

// Whether a next-episode candidate is literally the file currently playing (never valid for the next episode).
// Handles exact URLs, season-pack torrents with same/missing fileIdx (0 vs 1 distinct via Number.isInteger),
// and identical filenames, while never rejecting debrid HTTP URLs ((hash, null)) for Ep 2.
// (REV 132) In one torrent, explicit file indexes decide before names: two mislabeled entries pointing at
// file 0 are the same file, and one name at file 0 vs file 1 are two files.
export function veraSameFile(x, now, nowHints) {
  if (!x || !x.st || !now) return false;
  if (x.st.url && now.url && x.st.url === now.url) return true;
  const sameHash = !!(x.torrent && !now.url && nowHints && nowHints.infoHash && x.hint && x.hint.infoHash === nowHints.infoHash);
  if (sameHash && Number.isInteger(x.st.fileIdx) && Number.isInteger(now.fileIdx)) return x.st.fileIdx === now.fileIdx;
  const xf = x.hint && x.hint.filename ? String(x.hint.filename).trim().toLowerCase() : "";
  const nf = nowHints && nowHints.filename ? String(nowHints.filename).trim().toLowerCase() : "";
  if (xf && nf) return xf === nf;
  if (sameHash) return Number.isInteger(x.st.fileIdx) ? x.st.fileIdx === now.fileIdx : !Number.isInteger(now.fileIdx);
  return false;
}
