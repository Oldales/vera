import { veraFinished } from "./finished.js";

// What plays, as the players tell it, for the recorder (recorder.js).
//
// createDiaryPlays(host, parts)
//   started({ playbackId, viewer, selected, meta })
//     window.__dxbi.diaryStart: a playback was handed to a player. selected: what Stremio's player state has selected (stream,
//     streamRequest, metaRequest). meta: the title's details, null while they aren't there. Details of another title count as
//     none. Stremio's core drops the 18+ marks an addon gave a title, so these details only ever say "adult": that a title is
//     clean comes from the addon's own answer (recorder.js, learn), and until then the line waits (classPending).
//     A stream without a marker needs nothing kept (WatchDiarySpec.lean, unmarked_for_every_title). Of one that has some while
//     the title isn't known, the markers themselves go along: they can be words of the title's own.
//     An 18+ addon marks all it gives, whatever the names say (fromAdult).
//   The page's own video, Windows only (stats in vera/stats/legacy.js tells). mpv inside the app has a stand-in <video>
//     that mirrors it, so this is every video that plays in the window:
//   opens()                              a video at a new address. What is known of it comes later
//   plays({ selected, meta })            what it is
//   played(seconds, video)               counted since the last call, and where the video is
//   ended()                              it played to its end
//   closes()                             it is gone, or another one took its place. Its line stays open like one of the phone's:
//                                        not watched to the end, the same video goes on in it for ten minutes
export function createDiaryPlays(host, parts) {
  const TELL_MS = 5000; // a page video reports four times a second
  let page = null;

  const numbersOf = (video, videoId) => {
    const found = /:(\d{1,5}):(\d{1,5})$/.exec(videoId);
    const [season, episode] = [video?.season, video?.episode].every(Number.isSafeInteger) ? [video.season, video.episode] : (found || []).slice(1).map(Number);
    return { season, episode };
  };
  const judged = (stream, meta, videoId) => {
    const marked = (one, title = null) => !!host.streamAdultMarked(one, title, videoId);
    if (host.adultTitleClass(meta) !== "unknown") return { streamMarked: marked(stream, meta) };
    if (!marked(stream)) return { streamMarked: false };
    if (host.adultTitleClass(stream) === "adult") return { streamMarked: true };
    const found = host.adultMarkers(stream);
    return { streamStub: found.join("\n"), streamStubCut: !found.length };
  };
  // (a promise nobody waits for while Watch stats is off)
  const asked = (urls) => Promise.resolve(host.adultAddons(urls)).catch(() => null);
  const sessionOf = ({ playbackId, viewer, selected, meta }) => {
    const [path, title] = [selected?.streamRequest?.path || {}, selected?.metaRequest?.path || {}];
    const videoId = String(path.id || ""), metaId = String(title.id || meta?.id || ""), type = title.type || path.type || meta?.type || "";
    const own = meta && (!meta.id || meta.id === metaId) ? meta : null;
    const from = [selected?.streamRequest?.base, selected?.metaRequest?.base].filter(Boolean);
    const about = { ...(host.adultTitleClass(own) === "adult" && { veraAdult: true }), ...(from.length && { fromAdult: asked(from) }), ...judged(selected?.stream || {}, own, videoId) };
    return {
      playbackId, viewer, metaId, type, name: String(own?.name || ""), videoId,
      ...numbersOf((Array.isArray(own?.videos) ? own.videos : []).find((one) => one?.id === videoId), videoId), ...about,
    };
  };

  const self = {
    started(play) {
      if (play?.playbackId && play.selected && host.settings()?.watchStats) parts.recorder.diaryStart(sessionOf(play));
    },
    opens() {
      self.closes();
      const id = Array.from(crypto.getRandomValues(new Uint8Array(6)), (n) => n.toString(16).padStart(2, "0")).join("");
      page = { playbackId: `page:${host.now().toString(36)}:${id}`, viewer: host.viewers().current().id, videoId: "", known: false, ended: false, ms: 0, timeMs: 0, durationMs: 0, told: 0 };
    },
    plays({ selected, meta }) {
      if (!page || page.known || !selected) return;
      page.known = true;
      page.videoId = selected.streamRequest?.path?.id || "";
      self.started({ playbackId: page.playbackId, viewer: page.viewer, selected, meta });
    },
    played(seconds, video) {
      if (!page || host.viewers().current().id !== page.viewer) return;
      page.ms += seconds * 1000;
      if (Number.isFinite(video?.currentTime)) page.timeMs = Math.round(video.currentTime * 1000);
      if (video?.duration > 0 && Number.isFinite(video.duration)) page.durationMs = Math.round(video.duration * 1000);
      if (!page.known || host.now() - page.told < TELL_MS) return;
      page.told = host.now();
      parts.recorder.diaryProgress({ playbackId: page.playbackId, timeMs: page.timeMs, durationMs: page.durationMs, playedMs: Math.round(page.ms) });
    },
    ended() { if (page && host.viewers().current().id === page.viewer) page.ended = true; },
    closes() {
      const one = page;
      page = null;
      if (!one?.known) return;
      const finished = veraFinished(one.timeMs, one.durationMs, one.ended, null, [host.creditsAt(one.videoId)]);
      parts.recorder.diaryClose({ playbackId: one.playbackId, timeMs: one.timeMs, durationMs: one.durationMs, playedMs: Math.round(one.ms), finished, retry: !finished });
    },
    reset() { page = null; },
  };
  return self;
}
