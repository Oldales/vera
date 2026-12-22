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
//     playbackId of the same video and viewer. That one's entry takes the place of the old open:<playbackId> in one write.
//     resumed: restored after a WebView restart.
//   flush() -> void
//     Saves the open session on this device. Never uploads, never throws, and returns before it is saved.
//     store.patchSession answers:
//       "saved"    open:<playbackId> notes that the line was saved (again), and is only taken away once the line is closed.
//       "refused"  nothing is lost and nothing new starts. The line and its open:<playbackId> stay as they are, and the next
//                  flush saves all of it, since a save always has the whole session. A closed line keeps its entry too, for
//                  the next flush or closeStale. Only when the account isn't the one the session started under any more is
//                  the session dropped.
//       "over"     the line was deleted, found 18+ or taken by a Delete all, here or on another device. Playback goes on, so
//                  a new line starts at that moment, for the same playbackId and viewer: its own start and so its own id,
//                  only what is played from then on, and the streamStubs and labels of the old one. Its class is that of the
//                  row under rawAgain(the old raw id), if there is one (the title was found 18+), else the old one's. It is
//                  saved in open:<playbackId> before anything else, and it too exists from MIN_WATCH_SECONDS on. When
//                  diaryClose or closeStale saved the line, nothing starts, and the entry goes.
//     An answer for a line that was closed or replaced while the save was on its way starts nothing.
//     Accepted: a line that wasn't saved yet when Delete all was pressed is only found to be over at its first save, so what
//     was played until then isn't counted (MIN_WATCH_SECONDS at most, or the time between two flushes).
//     Accepted: when the stream wasn't checked, a lookup that makes the row clean while it still plays is undone by the next
//     save, and the line waits for the next lookup.
//     When a stream turns out to be marked after the line was saved as clean, the save makes the row "legacy" at most
//     (store.js, Class), so the recorder calls store.reclassify after it, with "adult". The next save is "over" then. The
//     entry keeps that the line was marked, so an app killed in between does it at the next flush or closeStale.
//     Accepted: that viewing is then two lines on this device, with the time split between them, and counts as two.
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
