# Vera for Android (Phone & TV)

Single multi-flavor Gradle project building both **Vera** (Android phone & tablet) and **Vera TV** (Android TV, Google TV, and Fire TV). For the codebase map, see the root [AGENTS.md](../AGENTS.md).

## Product Flavors & Application IDs

| Flavor | Release ID | Beta ID (`-PveraBetaBuild`) | Preview ID (`assembleMobilePreview`) |
|---|---|---|---|
| `mobile` (Phone / Tablet) | `com.oldales.vera` | `com.oldales.vera.beta` | `com.oldales.vera.dev` |
| `tv` (Android TV / Fire TV) | `com.oldales.vera.tv` | `com.oldales.vera.tv.beta` | — |

- Release builds load `https://vera-web-cxg.pages.dev/`; beta builds (`BuildConfig.IS_BETA`) isolate onto `https://beta.vera-web-cxg.pages.dev/` and `vera-catalog-beta`.
- Signing uses Vera's own keystore (independent of dx.bi, so Vera installs alongside dx.bi).

## Source Layout (`tv/app/src/`)

- **`main/` (shared):** `MainActivity.kt` (`singleTop`), `Bridge.kt`, `PlayerActivity.kt` (Media3/ExoPlayer + `PlaybackHealthEngine` + `PlaybackTransitionCoordinator` + `PlayerTrackController`), `TorrentEngine.kt`, `Updates.kt`, `VeraCrashLog.kt`, `VeraOpTimes.kt`, `VeraSearchRankingCore.kt`, `VeraTitleMetadata.kt`, and `assets/dxbi-tv.js`. Also what the phone's screens and the TV's native ones share under `phone/`: the hidden page's engine (`Engine.kt`, `Stremio.kt`, `assets/dxbi-engine.js`), native OkHttp/disk-cached Tier-1 networking (`phone/net/`: `VeraCatalogClient`, `VeraTmdbClient`, `VeraAboutClient`, `VeraReviewsClient`, `VeraAddonClient`, `VeraSkipClient`, `VeraAgeLookup`, `VeraCollectionRules`, `VeraRestrict`), models, caches, the theme, fonts and icons. `VeraPlatform.kt` is what this code asks of the device (casting, downloads, the app icon); each flavor answers in its own `DevicePlatform.kt`.
- **`mobile/` (phone & tablet):** Native Jetpack Compose UI (`phone/ui/`: Home, Billboard, Welcome, Film/Series pages, Rating bar, Search, Library, Hold menu, Settings, Share, Who's watching, `VeraTabPager`) over the shared engine, plus downloads and casting.
- **`tv/` (Android TV / Fire TV):** `PhoneHooks` no-op stub and `vera-brand.js`; renders the `vera/tv2/*` D-pad overlay screens inside the WebView. `tvui/` holds the native TV screens, one folder each, shown only when `BuildConfig.NATIVE_TV` is on.
- **`test/` (both flavors) & `testMobile/` (phone only):** Pure JVM JUnit 4 tests covering search ranking (`VeraSearchRankingTest` against 111 real queries in `vera/test/search-set/`), collection rules, crash staging, wire throughput, HTTP probing, and pack-episode parsing.

## Building & Testing

Requires JDK 21, Android SDK (API 35), and root `npm ci` (for `esbuild` bundle generation).

```sh
# Unit tests (phone + TV)
cd tv
./gradlew testMobileDebugUnitTest testTvDebugUnitTest

# Search-set ranking score/miss report
./gradlew testMobileDebugUnitTest -Dvera.searchSetReport=true

# Debug / preview / release APKs (outputs in tv/app/build/outputs/apk/)
./gradlew assembleMobileDebug
./gradlew assembleMobilePreview       # shrunk non-debuggable com.oldales.vera.dev (fast proguard-android.txt)
./gradlew assembleMobileRelease assembleTvRelease
./gradlew assembleTvDebug -PveraNativeTv=true   # the TV app with its native screens
```

`-PveraNativeTv` defaults to on for a TV beta (`-PveraBetaBuild`) and off for every other TV build.

`assembleMobilePreview` and `-PveraBetaBuild` use `proguard-android.txt` by default for faster iteration; `main` releases use full `proguard-android-optimize.txt` (pass `-PveraR8Optimize=true` to test full optimization locally).

## Subtitles That Sync Themselves (phone player, casts and iPhone)

The phone player moves an addon's subtitles to where the voices are, and may show another file in the same language that fits
better. It is the switch *Auto-sync* in the player's *Subtitles → Size and timing*, on by default and kept per profile. Everything happens on
the phone: no sound or text leaves it.

1. `VeraSoundTap` hands over the sound track that plays as the file loads, 50–90 seconds ahead of the picture.
2. `SubtitleSync` decodes it on a background thread, and `SyncEar` cuts it into pieces of 5 seconds, each with how much it sounds
   like speech every 40 ms. The speech detector (`SyncSpeech`) is Silero VAD v6 in plain Kotlin; `tools/speech-weights.py` makes
   its numbers (`src/mobile/assets/speech.bin`).
3. `SyncMatch` weighs every shift up to two minutes and three speeds (as is, and 25 against 23.976 frames a second, either way)
   by everything heard so far and what is loaded ahead. It counts as sure at 95%.
4. `SyncDirector` decides by `SyncRules`: only a sure timing moves the subtitles, and only by more than 0.15 s. After 2, 4 and 8
   minutes of sound it compares up to nine other files in the same language. A file the viewer picked is never swapped, and after
   − or + the timing is theirs until Reset. After ten minutes played it says so when the subtitles seem to belong to another video.
5. `VeraSubtitleLead` (`src/main`) shows the lines at the new timing without a seek or a reload. A video's own subtitles are left alone.

**What it gets right.** The numbers were set on one group of episodes and then tried on seven others, on their real sound and
the files addons gave for them. A line counts as in sync within half a second.

| | Lines in sync |
|---|---|
| First file listed, as it is | 15% |
| Same file, synced | 88% |
| Synced, and another file taken where it fits better | 97% |

- Over all 58 files in five languages: 25% as they were, 93% synced. In 0.6% of the lines it made things worse.
- The first sure timing took about two minutes for half of the files and under eight for nearly all. Until then the file's own
  timing shows.
- Files of another episode were noticed in about 9 of 10 cases, after ten minutes. That rule was set on the same episodes it was
  counted on, so expect somewhat less.
- With files of the right episode in the list, it left the wrong one for a right one in 42 of 42 tries.

**What it can't do.** Streams in parts (HLS, DASH) give no sound to listen to. Subtitles that translate only some of what is said
sync less well. Music and long quiet scenes tell it nothing. It isn't in the TV and Windows apps. The iPhone app runs the same
listener and rules on sound it gets itself: [ios/README.md](../ios/README.md), *Subtitles that sync themselves*.

### While casting

A TV says nothing of the sound it plays, and can't move the lines of a subtitle it has. So:

1. `CastEars` reads the video's own link a second time, only the sound of it, with the reader and decoder of `CastRelay`. When another
   sound is chosen for the TV, it hears that one from there on.
2. `SyncHearing` says which pieces to get. Until the timing is sure that's all of them, up to a minute and a half ahead. Then it's the last 40 seconds
   of every two minutes, more than a minute ahead: the same timing there means nothing changed on the way, another one that the
   rest is listened to after all.
3. `CastSync` runs the same `SyncDirector` and tells `CastRun`, which has the TV show another of the subtitle's copies.
   `CastCopies` are the file that shows, 57 times: a quarter of a second apart up to 4 s either way, and half a second up to 10 s. A switch
   between them doesn't stop the picture. For a timing further away, another speed or another file the video is loaded anew, which it does by itself
   only when the timing was the same for a while, and three times at most for one subtitle.

On the same seven unseen episodes (58 files, 25% in sync as they are): 94% on the TV against 95% on the phone, with about 70% of the
sound listened to. 22 of the 58 files needed no load anew, the others one or two, the first mostly after about three minutes.
These numbers are worked out with the app's own code on the episodes' real sound and the limits of a cast. The switching was tried on
Google's receiver page in a browser.

It is off on a connection that counts its data, since the phone gets about as much of the video as it listens to: the sound sits between the picture in
the file. It stops for the rest of the cast when the TV has to wait for the video twice while the phone reads it too. A phone with its screen off is
kept awake for it while the video plays.

## Audio From Another Copy (phone player and native TV beta)

The player's *Audio* menu also lists the languages the video doesn't have and other streams of the same title say they do. The picture
stays and only the sound comes from the other file when the two fit; otherwise the player asks before it switches files.

1. The page names the languages and up to four copies to try (`vera/playback/borrow-audio.js`), from the streams it has
   already found and may play: the 18+ check, Wrong video, hidden streams and "not cached" all hold here too.
2. `BorrowPool` opens them side by side, only as far as their tracks and index (`BorrowLink`, `BorrowFile`, `BorrowMkv`,
   `BorrowMp4`, combining the trailing index fetch with the multipart probe to save a round trip), with at most 14 requests each, and waits 0.8 s after the first that fits. One fits when it has the language, is as
   long as the video within 500 ms (on the phone within 2 minutes, as it's compared next), and its host sends several pieces of a file in one answer. A copy that turns out not to have
   the language, whatever its name says, isn't switched to either. Of those that fit, one that says it's another region's kind of the
   language comes last. Then the cheapest for its host plays: at most a request a second, one as long as the video, MP4 before MKV, fewer requests, another
   service than the video's, more channels. The expected requests are an estimate from the file's header, set by what the reader
   really needed for test files. The others are closed. Of the second best the index is kept: when the sound is lost, that copy
   takes over, once, after a fresh 18+ and viewer check, while what was loaded plays on. Lost is
   also a host that hasn't answered for 6 s with less than 20 s of sound left, or, without a spare, 10 s of silence. All names of one service share one
   allowance (`BorrowPace`). Times and numbers go to logcat as `VeraBorrow`, on the device only.
   **On the phone it's compared with the video before it's heard**: see *Whether it fits* and *In pieces* below. Then more than one index is kept, for the next to try.
3. `BorrowTrack` measures what's loaded from the current picture and tracks how much video is buffered, even before the
   player starts using the new sound. MP4 indexes each sound sample, starting with an 8-second initial lot and returning audio
   before fetching its matching subtitle track. For MKV, when the film has at least 12.5 seconds buffered and half the measured line
   exceeds 1.5× the donor's bitrate, the reader starts with one bounded first-stretch range request (capped by the cue span, 2.5 s
   at half the line, and 32 MiB on Wi-Fi / 8 MiB on mobile data, stopping early at 5.5 s ahead or 2.5 s elapsed) to avoid per-block
   round trips inside large clusters; otherwise (and for steady-state reading) it starts at a cue and uses cluster lengths to read
   block headers (8 KiB look until ready, then 48 bytes or average frame size + 48) at up to 100 places in one request (hopping), releasing samples in file order
   after checking each boundary. While the host has request allowance (`BorrowPace.RESERVE`), steady-state reading hops so the
   borrowed file does not take half the line from the video. A round looks 8 seconds past the last sound at first and further as more is there. When
   the video has less than 10 seconds buffered, reading pauses with 15 seconds of sound there, or 5.5 when the video is about to stop. Unknown cluster lengths are walked in order and an MKV without usable cues is refused.
   Only when request allowance is low does one HTTP response stream the file whole: until 20 seconds ahead when the video has
   at least 10 seconds buffered, or until 5.5 seconds ahead / 8 seconds elapsed when the video has less. A seek, track change,
   or 40 requests left again cancels that response, and a short response can resume from the last byte received.
   As a last resort, a small MKV (at most 5 Mb/s) on a server that sends one piece at a time is read whole, picture included, in one
   answer that stays open (`BorrowSeqReader`). It's only taken when no copy that sends pieces opens, never for an MP4 or a file of
   unknown size, and only when the line, measured by the film's own loading, holds the film and this file in 70% of it. With 30
   seconds of sound ahead the answer is closed and below 15 it goes on, so that's a request for every 15 seconds of sound; beside a
   film with under 10 seconds loaded it stops at 5.5 seconds. If the line gets slower and such a film gains nothing for 6 seconds,
   the file is given up and the film goes on with its own sound.
   Sound that was heard stays for jumps back, by size: 12 MiB, or 3 MiB on a phone that gives an app under 384 MiB. Each piece of
   sound counts 64 bytes more than it holds, so many small Opus pieces don't take more than that.
4. **On the phone it's mixed in** (`BorrowMixer`, `BorrowDonor`, `BorrowMixSpec.lean`). The player goes on reading the video's own track, so
   nothing in it stops, empties or loads again. Beside it a thread of its own decodes the other copy's sound with FFmpeg, about 2 seconds
   ahead, and gives it the rate and channels of the video's (`MixChange`). Just before the phone's sound output each piece of the
   video's own is faded over to the other one's in 20 ms, and as many samples come out as went in, so the player's clock and the picture
   don't notice. It's heard about half a second after the tap: what the phone had already queued plays first. Where the other copy has
   nothing, the video's own fades back in until it does; a hole of up to 100 ms is silence with soft edges, so a lost piece or two doesn't change the language. A piece that's missing in the file doesn't move
   what follows (`BorrowMixRules.torn`). After a jump the output waits for the other one, 1.2 seconds at most. The one
   that isn't heard any more goes on loading for a minute (10 seconds on mobile data), so going back and forth is as quick.
   Changing the track, as in step 5, is what's left for a TV, for Opus and Vorbis, for sound that goes to a receiver as Dolby or DTS, and
   while the video's own track isn't the one that's on. The thread stops before the player reads the track itself: two readers would each miss what the other took.
   **When the connection stalls** (`BorrowMixRules.backMs`, `BorrowMixSpec.lean` section 11): what arrives while there's still sound decoded goes
   straight to the decoder, so a short stall isn't heard. Once it ran out, the video's own comes in and stays until 8 seconds are loaded,
   or 12 the second time within a minute, so the language doesn't go back and forth. Without a spare the viewer is told after 3 seconds. The spare is
   tried (`BorrowRules.triesSpare`) when it ran out twice within a minute, when nothing came for 3 seconds with less than 6 left, or when it ran out for 3 seconds; if the
   spare can't be had, the first one stays. Each time the video's own sound comes in is in the local log (`VeraBorrow`): `own`, `back`, and `ran-out` or `hole`.
   **Before it's asked for** (`BorrowMixRules.early`): the first of the viewer's languages that another copy has and the video doesn't is opened
   and loaded a little, once per video, after 15 seconds of playing with 30 seconds of video loaded. Only on a connection that doesn't count its data,
   only from the list of streams the page already has, and only copies marked as ready there: nothing is looked up and no download is started for it.
   When the phone goes over to mobile data meanwhile, it stops.
   The viewer's languages are, in this order: this title's own pick, the one they picked last whatever they watched (`VeraPlayerPrefs.lastAudio`, per profile, on this phone only;
   it never chooses what plays), the two audio languages in the settings, and the phone's.
   When three places can't tell whether a copy fits, it goes on listening (below) and loads the first one that does (`hearEarly`, `BorrowMixSpec.lean` section 7). It only reads while 30 seconds
   of video are loaded, and 300 MB of both files at most (`EARLY_BYTES`), and it leaves 60 requests of each host for what they do ask for (`BorrowPace.EARLY`). Nothing is heard, shown or said of it, found or not. A tap meanwhile ends it after the place or the copy it's at and goes on from
   what was found.
5. `BorrowSource` pre-registers standby audio slots (`VeraStandbySlots` + `VeraTrackSelector`, masked from auto-selection),
   so activating or switching a borrowed language (once 3.5 seconds are loaded: 2 to start with, and the rest for the time until the player takes it) applies a `TrackSelectionOverride` in place
   without reloading the video or flushing the video buffer. Switching back to the video's own audio reads straight from
   `VeraAudioTracks` (`AudioKeptSpec.lean`) with no reload either. If the borrowed copy also carries a full text subtitle track
   in that borrowed language (SRT, ASS/SSA, WebVTT, TX3G, MP4VTT, TTML), `BorrowMkv` / `BorrowMp4` extracts its cues alongside
   the audio and serves them through alternating standby text slots (`BorrowSpokenText`, `BorrowAudioSpec.lean` section 10; phone only, off on TV),
   ranked first when picking subtitles in that language (`LanguageMenuSpec.lean`) and falling back to the best non-borrowed track in
   the same language when leaving that dub. On TV with borrow possible, single-audio films also keep their own audio track in
   `VeraAudioTracks` (`BorrowRules.tvRequireMultipleAudio`) so returning from a borrowed dub never reloads the video.
6. After 10 seconds without sound, or when the link is refused, the video goes on with its own sound and says so. Mixed in on the phone and
   without a spare it's 60 seconds: the video's own is heard meanwhile, and the other comes back by itself.
7. The audio preference is kept for that series or film, per profile. The next episode without it can borrow it again.
   Play Next keeps a prepared copy when it already matches the borrowed sound heard at close, or looks for a matching
   copy then. The close only reports sound from the active, selected borrowed slot after playback advanced on it.
   Losing a borrowed copy leaves the viewer's audio preference in place.

**Whether it fits** (phone; `BorrowCompare`, `BorrowFitRules`, `BorrowProver`, `BorrowSyncSpec.lean` section 5). A name and a length don't say that two files
are the same episode and cut. The usual checks compare a few seconds of both at 10, 50 and 85% with `BorrowSyncMatch`.

On a manual pick from the video's own sound, when the phone can mix the dub, it can check an extra 15 seconds at the viewer's position.
It checks a different third first so loading can start. One of the two must be the middle third, and their shifts must agree within 100 ms.
This needs an unmetered connection, 15 seconds of video buffered and request allowance on both hosts. At least 5.5 seconds of the checked stretch must remain to start.
Both hosts must support range requests for multiple pieces. The video must run at least 90 seconds, with two seconds to spare after the sample in both files.
Each fixed sample outside the viewer's third must start at least 15 seconds away. A saved manual nudge leaves the usual checks in charge.
While the remaining checks run, `followPreview` compares the next five seconds of both tracks from memory, without opening another connection.
Each stretch must start where the last one ended and agree within 100 ms of the original timing. When both tracks are quiet, Vera tries ten seconds from the same spot, waiting for buffered sound up to the fade. It still needs a match and extends by only five seconds.
While those ten seconds load, Vera checks for samples without starting either decoder again. It checks the first five seconds of the longer recording for quiet on both tracks, in case the available track changed. One quiet track alone ends the preview at the last verified point.
Once the mixer starts the fade back to the video's own sound, a late match can't bring the dub back before the full verdict. This also applies when a stretch is missing, unclear or out of sync. A seek or new pick cancels the check (`BorrowSyncSpec.lean` sections 7 and 8).
The mixer keeps the decoder on success. Only the full verdict below can be saved or used for the rest of the film.

| What it finds | What happens |
|---|---|
| all three places within 100 ms of each other | it plays, moved by that much, with the viewer's own − and + on top |
| places that disagree: something is cut, or it runs at another speed | the next copy is tried; when none fits as it is, this one is looked at further and plays *in pieces* (below) |
| nothing alike, with a language both files have and sound everywhere | another episode: not played, and not offered as a stream to switch to |
| anything else, also when reading failed | the next copy is tried, then Vera goes on listening: *Syncing…* (below) |

- Both files' original language is compared when the copy has it too (5 s a place), else the dub itself with the video's sound (15 s), where music and noises are what's alike.
- With the same length it looks 2 s either way. With another, or nothing found, 30 s either way in the middle, then at the start. An unclear place is tried again 25 s
  further on, and with two of three found the third gets one wide look. Two places are never enough: episodes share their opening, and a copy with a cut passed with two.
- The video's file is read as well, as the player only has what's around the viewer. A place is read from both files at once, and what was heard of the video is kept for the next copy and for
  the looks after it. An MKV's seconds are read in one request, picture and all, when that's at most 4 s of the
  line and 64 MB (`inOneGo`; 4 MB on mobile data); sound alone took 48 requests for one place. A check is 6 to 9 requests and 4 to 7 s in the emulator.
- The copy's sound begins to load when the first place agrees, not before: that takes dozens of requests, and one spent on a copy that's then left was missing for the next.
- A spare is compared later, once what plays has 15 s loaded and both hosts have 17 requests left. One that wasn't compared never takes over.
- An answer is kept per profile and video, for the two files' sizes, the track and the video's length. *Can't tell* isn't, unless the viewer said yes: then it plays at once the next time, and is still listened to.
  While the player is open what was found of such a copy is, so another tap goes on from there (`BorrowCompare.begun`).

**Listening on** (phone; `BorrowListen`, `BorrowedAudio.listen`, `BorrowSyncSpec.lean` section 6). What three places can't tell, more of them may. The video keeps its own sound, the *Audio* menu says *Syncing…*, and the sound comes on by itself.

- Up to 15 places a copy, 5 when the connection counts its data, three minutes and three copies at the most. The copy with the most alike so far goes first.
- A shift counts once a second place has it within 100 ms, and it has to be found in each third of the video. A shared opening is never enough, however often it's heard. One place alone can be chance: it's left out.
- It looks 2 s around what's known, and 30 s either way in a third where nothing is sure yet: a copy that was cut has another shift there. Shifts that differ, or that grow by a thousandth, make it *in pieces*.
- Whether it's *in pieces* takes dozens of looks and nothing else is found meanwhile, so that's only asked once two places disagree, or when listening ended without an answer, and once a copy
  (`BorrowListen.asksPieces`). Asked first, as it was, it cost a copy that only needed a shift 10 s. What listening found can all be in one part, so here each third of the video needs a shift that
  a second place has too: an opening that two episodes share is never taken for a copy in pieces.
- One look at a time, only when the video has enough loaded and both hosts have requests left. In the emulator a look took 1 to 4 s and 2 to 6 requests.
- *Play anyway* plays it by the best guess at once. Listening goes on, and once it's known the sound moves there and the viewer's own − and + goes back to 0, as it was for want of this. Not mixed in, it starts again at the new place.
- When it can't be told, the sound is left alone: *Couldn't sync*, with *Try again* at other places.
- Measured with this Kotlin on 22 real pairs of old and open films, each with three starts: nine pairs were unsure at first. The two that only needed a shift got it, right to 65 ms, which is how much those two dubs waver themselves. The
  other seven were recut several times, are over 30 s off, too noisy, or have other music, and stayed unsure. No wrong shift, and none of 231 pairs of different films was accepted. No modern show was in it.

**In pieces, or at another speed** (phone; `BorrowPieces`, `BorrowMap`, `BorrowPiecesSpec.lean`). Of 17 real copies of eight episodes six had no one shift: two ran a
thousandth slower (24 pictures a second against 23.976: 2.5 s over an episode), and four lacked three breaks of 2.1 to 2.5 s each.

- **What's known are places with their shift.** Between two of them that agree it's the same shift, and at least every 5 minutes one is looked at. Between two that don't, it looks
  halfway again and again until they're 8 s apart (60 s when nothing in between can be told), and then the sound itself says where the one shift ends and the next begins.
- **What isn't known isn't guessed.** Where the cut can't be found, or could be in several places more than a second apart, the video's own sound is heard for that stretch, and so it is
  where the copy lacks something. A shift nobody found before counts once a second place close by has it too.
- **Another speed** is only tried at a thousandth either way, and needs four places on one line. `MixChange` plays it that much faster or slower, which nobody hears. A PAL copy (4%) is refused: there was none to test with.
- **It begins as soon as it's known around the viewer** and 10 s on. The rest is looked at while it plays, up to 10 minutes ahead (`BorrowedAudio.keep`): one look when the film has 10 s loaded, the
  sound 15 s, and both hosts have 9 requests left. That may go below the 20 kept for what plays: loading then goes on in one stream, and more is allowed a moment later. Copies that fit with one shift are looked at the same way, as a cut can lie outside the three places, and two can cancel each other out.
- **`BorrowTrack` keeps the file's own times**, and `BorrowDonor` puts each bit where the video has it. What the video hasn't got is passed over, with 5 ms of fade where two pieces meet. The copy's subtitles move along within half a second.
- Only where the sound is mixed (step 4) and the connection doesn't count its data. Otherwise such a copy is refused as before. A TV has none of this.
- Numbers, from the same Kotlin on the real episodes' sound: with a language both files have, all six are right to 0.1 s all along, 12 looks in all for another speed and 38 to 40 for three cuts. With the dub alone
  six of eight; two were refused, and one of the 12 cuts found is 7 s early. A Python copy of it was right in 119 of 121 made-up cuts with a shared language and 47 of 50 without, and never took another episode for the right one.

The numbers come from 25 files, two episodes each of four shows (Andor, Arcane, Severance, The Bear), with made-up shifts up to 15 s:

| | right shift found | wrong shift | cut or drifting copy accepted | wrong episode accepted |
|---|---|---|---|---|
| the copy has English too | 176 of 176 | 0 | 0 of 24 | 0 of 200 |
| dub only | 123 of 136, the rest *can't tell* | 0 | 0 of 16 | 0 of 100 |

Films, and shows with other mixes, weren't in it. The TV doesn't compare: there the length within 500 ms decides.

**Earlier and later.** While borrowed sound plays, the *Audio* menu has *Timing* with − and +, 50 ms a step (ten times that after a moment when held) and 30 s at the most, 5 s when it isn't mixed in (`BorrowTiming`). Below it: *Syncing…*, *In sync*, or *Couldn't sync* with *Try again*.
`BorrowShift` does it on decoded sound, first in the player's own line of sound: it puts in silence to have it later and leaves out
sound to have it earlier, to the sample, with 5 ms of fade. The player's clock counts what comes out, so the picture isn't touched, nothing is
asked for again and the decoder goes on. It's heard once the sound the phone had already queued has played, within a second. Earlier needs
sound that is loaded: with less than 2 s left after it, it waits. At a start or a jump the timing goes into the sound's own times instead
(`BorrowTrack.go`), and only what lies before the file's beginning is silence. The timing is kept per profile, video and language, with the
copy's size, its track and the video's length: another file is off by another amount, so there it starts at 0. A spare from the same file goes on
with it.

**Whether it's in time** is measured and only written down (`BorrowSyncCheck`): 10 s after a borrowed sound starts and then once a minute,
20 s of the video's own sound and, once they're loaded too, the same 20 s of the copy's are decoded on a thread of the lowest priority. `BorrowSyncMatch` compares where twelve bands
get louder, 1.5 s either way. Three windows out of five over at least two minutes have to agree within 30 ms; otherwise the reason is written down:
`few`, `near` (too close together), `unclear`, `apart` (they disagree), `quiet`, `outside` (further off than it looks), `form` (a kind of sound it can't
read) or `notloaded` (a very large file's own sound isn't kept once it's off). It makes no request, stops when the video has to wait, and is off
on phones with little memory and for 18+ titles. Most films further than 1.5 s off say `unclear`, not `outside`: only a match right at the edge shows the direction.

The file holds numbers only, no title, link, host, file name, profile, place or day: 200 lines at most. Signing out and *Delete my data* remove it. To get it off a phone:
`adb pull /sdcard/Android/data/com.oldales.vera/files/borrow-sync.jsonl` (another build has another app ID). `copyLaterMs` is how much later the copy
has the same sound, `viewerMs` what the viewer set, and `leftMs` the two together: near 0 when it's right.

**How often a host is asked.** TorBox locks a home address out for an hour at about 300 requests a minute, whatever their size.
`BorrowPace` therefore allows one host 150 at once and then one a second. Never test against a real host without it.

**Subtitles from another copy.** Opening the Subtitles menu reads the start and the index of at most two other MKV copies (2 requests each,
none for one that was opened for its sound) and lists their text subtitles. A tap reads that track's lines in one pass using unique
cluster header-length inference across all 8 lengths (`5..12`, falling back to explicit 12-byte cluster headers only on ambiguity,
`BorrowSubtitleSpec.lean` section 11), coalesces cue ranges within 120 bytes, runs up to 3 range batches concurrently, and overlaps
prefetching `[V4+ Styles]` header fonts with the line reads before posting all fonts to libass ahead of activation. They come from the same allowance, but leave 20 requests of it to the sound. A copy
with another length is only listed while Auto-sync is on and within 10%. Pictures as subtitles (PGS, VobSub) and tracks the file's
index doesn't name can't be read this way. Numbers go to logcat as `VeraBorrowSub`.

**What was measured** (modern episodes, before this was built): all 23 pairs of web releases with the same length lined up as they
are, and the median distance between a dub and the original sound was 10 ms. Of the pairs with other lengths half didn't, which is why those switch. Reading only the
sound took 3 to 17% of the file, least in large ones.

**Android TV (native TV beta).** The same rules, in the player's *Audio* menu. The film's own sound stays as it was: only the slots for
borrowed sound are kept from the TV's decoders and its HDMI output (`VeraMediaCodecAudioRenderer`), and FFmpeg decodes those. A TV app
gets little memory, so `BorrowRules.tvLimits` sets what borrowing may take, all of it at once (`BorrowAudioSpec.lean`, section 9):

| | copies held while choosing | an index | loaded in one go | kept of what was heard | room it needs beside the film |
|---|---|---|---|---|---|
| 1–2 GB boxes, or under 384 MiB for the app | 2 | MP4 8 MiB and 450,000 samples, MKV 3 MiB | 8 MiB | 3 MiB | 72 MiB |
| other TVs | 4 | MP4 8 MiB and a million samples, MKV 3 MiB | 16 MiB | 12 MiB | 160 MiB |

Without that room (an app that gets 128 MiB) it isn't offered. With 192 MiB it just fits. A smaller lot means fewer places of an MKV
read side by side, so more requests: the estimate a copy is chosen by counts that (`BorrowTvLotsTest`). The web TV app never borrows.
When no copy can lend its sound, Vera offers to go on with one of those copies as the video, which starts the player anew. The phone has a
button for it (*Only another stream has Spanish · Tap to switch*) and both menus say so in the language's row: picking it again switches.
The film plays on meanwhile, and after 30 seconds the offer goes away. A copy whose server can't be reached or answers 404 is
never offered: Vera then says the language couldn't be had.
There's no *Timing* on TV yet, so `BorrowShift` isn't in its line of sound, and nothing is measured there (`BorrowSyncCheck` is the phone's).

**What it can't do.** Streams in parts (HLS, DASH), torrents and downloads have no single file to compare. TrueHD, PCM and AC-4 aren't
borrowed. A language is only offered when the stream's name says it. While casting, or in another app, the file's own sound plays. On TV, borrowed sound is decoded by Vera rather than passed through to an HDMI receiver, and subtitles from another copy are phone-only.

### Where the credits start, by their music (phone player)

The Up Next card comes 10 seconds into the credits when their time was looked up. For the rest `EndingEar` listens, and until it knows the card comes a set time before the end.

**How.** The last four minutes of sound (at most 40% of a short video) are taken from what the player has loaded anyway (`VeraAudioTracks.window`), 10 seconds at a time, on a thread of the lowest priority.
Vera's FFmpeg decodes it, or the phone's own decoder when that can't (`EndingDecoder`: Opus and Vorbis). `EndingTune` makes 32 yes-or-no signs of each sixteenth of a second: whether a tone between 300 and 2000 Hz got louder against the one above it. That survives another format, bitrate or loudness. The print is
compared with those of up to three other episodes of the show at every shift. The longest stretch where at most 35% of the signs differ, 8 seconds at a time, and that lasts until 15 seconds before the end of both or later, is
the ending they share. It counts from 15 seconds on, and only when the last 8 seconds of sound before it differ: the same episode once more is alike there too, which says nothing.

**What it's for.** Only the card (`creditsHeardMs`, `veraUpNextAt`). It's kept out of `veraCreditsStart`, which decides "watched" when the player is closed, and what the page is told. Like any Up Next card, it starts the next episode when its countdown runs out, and this one is watched then. Not for films, titles marked 18+ or phones with little memory, and
not while casting. The TV app doesn't have it yet.

**What was measured** (8 kHz, every second episode coded once more, 6 dB quieter and 21 ms off): of 18 shows with several episodes, 9 share an ending of 15 seconds or more. 64 of 70 pairs whose credits were read by eye: from 1 s early to 8 s
late, 88% within 3 s (the other 6 were refused). None of 760 pairs of different shows counted. The mistakes are late ones: a song that starts at another point, or only a last jingle that's the same. Don't tune the limits on these shows.

**Seeing it.** `adb logcat -s VeraEnding` has one line for each episode, and `adb pull /sdcard/Android/data/com.oldales.vera/files/endings.jsonl` the last 200: how many episodes it was compared with, whether it found the credits, how
many seconds off the looked-up time that is (`offS`), how much of the ending was heard, and the processor time. No title and no place. The prints are in the app's own folder (`no_backup/endings`).

### Seek previews (phone player)

Dragging the seek bar shows a small picture above the finger (160×90 dp upright, 192×108 sideways, smaller in a small window), with the time and the
chapter or part under it.

**Where they come from.** The page lists up to four small copies (`vera/playback/seek-preview.js`): 720p and 5 Mbit/s at most, 8-bit, no HDR, marked as
cached, or the film itself when it's that small. The first one whose length is within half a second of the film's is used. `SeekPreviewIndex` reads its
list of keyframes (MP4 `stss`, MKV Cues), and refuses turned videos, files in several cuts and anything the video's own header says is
HDR or larger. One software decoder on a slow background thread makes the pictures; it's given back after 20 seconds without work and off the screen.

**What is loaded.** While nobody drags: one picture a minute, each once, with 30 seconds of film buffered and 80 of the host's 150 requests left. A drag asks
for up to nine places around the finger, down to 40 requests left. Nothing on mobile data, a metered line, a VPN, under 15 Mbit/s, after the film
stalled, while it buffers, or while borrowed sound gets ready: a read under way stops too.

**What is kept.** 8 MB in memory, 24 MB in the app's cache (`vera_seek_thumbs`), per viewer, nothing of 18+ titles. Signing out, Delete my data, deleting a
profile and turning the setting off delete them.
