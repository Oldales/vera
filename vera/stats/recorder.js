// Turns playback into diary lines. STUB: Stream B writes it, Stream B2 feeds it; until then it keeps nothing.
//
// createDiaryRecorder(host, parts). The first three are window.__dxbi methods too (PLUGIN_PLAYBACK_API.diagnostics).
//   diaryStart({ playbackId, metaId, type, name, videoId, season, episode, viewer, veraAdult, streamMarked, streamStub,
//               streamStubCut })
//     Playback was handed to a player. Saves the open session, so a WebView restart before the first tick can still
//     build the line. viewer is the one it started for, never the current one later on. streamMarked is
//     veraStreamAdultMarked's answer when the title's meta was ready; when it wasn't, streamStub is the stream's name,
//     title and file name (STUB_CHARS) and the line waits as classPending. A name that didn't fit sets streamStubCut: if
//     what was kept has no marker in it, the line stays "legacy". The stub is added to the line's streamStubs, never put
//     over an earlier one: each stream a line was played from is checked, and one marked stream marks the line. More than
//     STUBS of them: the last one kept is marked cut.
//   diaryProgress({ playbackId, timeMs, durationMs, playedMs })
//     Ignored after that playbackId was closed.
//   diaryClose({ playbackId, timeMs, durationMs, playedMs, ended, creditsAt, finished, resumed, streamMarked, retry })
//     finished is veraFinished's answer. retry: a retry or quality switch, so the line stays open JOIN_MS for the next
//     playbackId of the same video and viewer. resumed: restored after a WebView restart.
//   flush() -> void
//     Saves the open session on this device. Never uploads, never throws, and returns before it is saved.
//     When store.patchSession answers false while the account is still the one the session started under, the line is over:
//     it was deleted, found 18+ or taken by a Delete all, here or on another device. Playback goes on, so a new line starts at
//     that moment, for the same playbackId and viewer: its own start and so its own id, only what is played from then on, and
//     the class, streamStubs and labels of the old one. It is saved in open:<playbackId> before anything else, and it too
//     exists from MIN_WATCH_SECONDS on. The same for a line that diaryClose or closeStale saves, but then nothing starts.
//   closeStale() -> Promise<void>
//     At startup: closes open sessions older than JOIN_MS, by their last saved tick.
// A line exists from MIN_WATCH_SECONDS on, joined time included. Its numbers are rounded to whole ones. Nothing is
// recorded while Watch stats is off.
// Answers are always undefined: nothing in playback may wait for the diary.
export function createDiaryRecorder(_host, _parts) {
  return {
    diaryStart(_session) {},
    diaryProgress(_tick) {},
    diaryClose(_end) {},
    flush() {},
    async closeStale() {},
  };
}
