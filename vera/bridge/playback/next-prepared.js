// The next episode, prepared while this one still plays: once Vera has picked it (veraNext.ready), what a start waits
// for is asked ahead, so Play Next hands it to the native player without waiting for Stremio's core to load the page.
// Only facts are kept (the stream, its title's details). Who watches, 18+, the viewer's settings and whether anything
// starts are all asked again as it starts (NextEpisodePreloadSpec.lean).

import { hasResponseProxyHeaders, isDirectHttp, linkedStream } from "./stream-resolve.js";

export const NEXT_PREPARED_MS = 45 * 60000; // (as long as the pick itself counts: veraNextApp.peek)
const ASK_AGAIN_MS = 30000;

/** NextEpisodePreloadSpec mayPrepare: [verdict] is the start check's; only its yes prepares anything */
export function mayPrepareNext({ verdict, direct, alone }) {
  return verdict === "allow" && !!direct && !!alone;
}

/** NextEpisodePreloadSpec usable: whether [prepared] still counts, as things are [now] */
export function preparedUsable(prepared, now) {
  return !!prepared && !!now && !!prepared.playbackId && prepared.playbackId === now.playbackId && prepared.hash === now.hash &&
    prepared.viewer === now.viewer && prepared.adultOn === now.adultOn && now.own === true &&
    now.clock < prepared.at + NEXT_PREPARED_MS;
}

/** A stream the player opens by itself: no streaming server, torrent, YouTube or other app in between */
export function playsDirectly(stream) {
  return !!stream && !stream.ytId && !stream.infoHash && isDirectHttp(stream.url) && !hasResponseProxyHeaders(stream);
}

/** The picked episode as Stremio's core gives it once its page is there, as far as a start reads it */
function stateOf(hash, stream, meta) {
  const [addon, metaBase, type, metaId, videoId] = hash.split("?")[0].split("/").slice(3, 8).map((part) => {
    try { return decodeURIComponent(part); } catch (_) { return part; }
  });
  if (!type || !metaId || !videoId || meta?.id !== metaId) return null;
  return {
    selected: {
      stream,
      metaRequest: { base: metaBase, path: { type, id: metaId } },
      streamRequest: { base: addon, path: { type, id: videoId } },
    },
    metaItem: { type: "Ready", content: meta },
    stream: null,
    libraryItem: null,
    nextVideo: null,
    subtitles: [],
  };
}

export function createNextPreparer({
  api,
  session,
  playHash,
  mayWrite,
  adultCheckMs,
  warm = async () => {},
  isPhone,
  win = globalThis,
  now = () => Date.now(),
} = {}) {
  const kept = new WeakMap(); // (the playback -> what comes after it: it goes with the playback)

  // (a watch party, a cast, a downloaded next episode and the iPhone app go on the usual way)
  const alone = (playback) => !win?.__dxbiIos && playback.veraTarget !== "Cast" && !api.party.info() && !api.nextUp.savedNext(playback.hash)?.link;

  const nowFor = (playback, hash) => ({
    playbackId: playback.playbackId,
    hash,
    viewer: api.viewer.current(),
    adultOn: api.streams.adultOn(),
    own: mayWrite(playback),
    clock: now(),
  });

  async function prepare(playback, pick, hash) {
    const { playbackId, viewer, adultOn, clock } = nowFor(playback, hash);
    // (not asked again while it's being asked, nor after an answer that stays: [state], a refusal or a stream of another kind)
    const entry = { playbackId, hash, viewer, adultOn, at: clock, askAgainAt: Infinity, state: null };
    // (a watch party, a cast or the core's profile can be over by the next look)
    const askAtNextLook = () => { entry.askAgainAt = 0; };
    kept.set(playback, entry);
    const stands = () => kept.get(playback) === entry && session.isActive(playback) && !playback.veraClosed &&
      preparedUsable(entry, nowFor(playback, hash));
    try {
      const stream = await linkedStream(hash);
      const state = stateOf(hash, stream, pick.meta);
      const direct = !!state && playsDirectly(stream);
      if (!direct) return;
      if (!stands()) return askAtNextLook();
      const verdict = await api.streams.startVerdict(hash, { meta: pick.meta, ms: adultCheckMs });
      if (verdict === "unavailable") entry.askAgainAt = now() + ASK_AGAIN_MS;
      if (verdict !== "allow") return;
      if (!mayPrepareNext({ verdict, direct, alone: alone(playback) }) || !stands()) return askAtNextLook();
      await warm(pick.meta, state);
      if (!stands()) return askAtNextLook();
      entry.state = state;
    } catch (err) {
      entry.askAgainAt = now() + ASK_AGAIN_MS;
      console.warn("[Vera] couldn't prepare the next episode", err);
    }
  }

  return {
    /** [playback] told its place: prepares the episode Vera has picked by now, once for each pick and 18+ setting */
    look(playback) {
      if (!playback || playback.pending || playback.veraClosed || !api.nextUp.hasPeek(isPhone) || !alone(playback)) return null;
      const pick = api.nextUp.peek(isPhone, playback.playbackId);
      if (!pick?.hash || !pick.meta) return null;
      const hash = playHash(pick.hash);
      const had = kept.get(playback);
      const at = nowFor(playback, hash);
      if (!at.own || (preparedUsable(had, at) && at.clock < had.askAgainAt)) return null;
      return prepare(playback, pick, hash);
    },

    /** What was prepared for [link] as [closing] goes on to it, else null. Asked once: the close ends it. */
    take(closing, link) {
      const entry = kept.get(closing);
      kept.delete(closing);
      return entry?.state && alone(closing) && preparedUsable(entry, nowFor(closing, playHash(link))) ? entry : null;
    },

    /** Whether [entry] still counts for the start it was taken for ([pending]) */
    stillUsable: (entry, pending) => !!entry?.state && !pending.switched && !pending.target && !api.party.info() &&
      preparedUsable(entry, { ...nowFor(pending, pending.hash), playbackId: entry.playbackId }),
  };
}
