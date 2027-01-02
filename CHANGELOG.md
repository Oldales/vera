# Changelog

Vera's version is the dx.bi base it forks (`vera/UPSTREAM`, now `2.38.4`) plus Vera's own revision (`vera/REV`):
`X.Y.(Z*100+R)`. For dx.bi's own history up to `2.38.4`, see the
[dx.bi repository](https://github.com/notdxbi/dxbi-stremio).

## Unreleased

- **Tapping beside Lumi no longer starts its entrance over (Android phone and tablet, iPhone and iPad):** while a video was loading, a tap in the space above Lumi, also well to the side, played the whole
  entrance again. Now Lumi only looks at your finger there. Tapping Lumi and its star still do what they did, and the preview in *Customise Lumi* keeps its *Replay* button
  (`LumiTouch.kt`, `LumiTouch.swift`, `LumiTouchSpec.lean`).
- **Notices are easier to read (Android phone and tablet):** the short messages at the bottom ("Row hidden", "You have the latest") were see-through bars as wide as the screen, high enough over the tab bar to lie on
  the page's rows, so the words under them read through. They're solid now, only as wide as their words, and right over the tab bar. *Undo* is plain light text instead of a coloured button. *Check for updates* in Profile
  says in its own row how it goes, with a spinner and then a green tick, so nothing covers the row you tapped (`VeraSnackbar.kt`, `VeraUpdatePrompt.check`).
- **Hear a dub while Vera checks the rest (Android phone and tablet).** On an unmetered connection, Vera can start a dub once the scene you're watching and a distant scene agree on the timing. If the full check takes longer than the first 15 seconds, Vera checks the next five seconds at a time using sound already loaded. The dub keeps playing as long as each new stretch matches in time. During quiet scenes, Vera waits for more sound without repeatedly decoding the same section. If you jump away or the timing changes, you hear the video's own sound while Vera works out where the dub fits.

- **Vera knows a show's ending music (Android phone and tablet):** for many shows nobody has looked up when the credits start. While an episode loads, the phone now compares the sound of its last minutes with
  the last episodes you watched of that show. What they both end with is the credits, so the Up Next card comes 10 seconds into them. It needs one earlier episode, works with any source,
  asks nothing of anyone, and stays on the phone. Times that were looked up still win, and only the card goes by it. On 70 pairs of real episodes it found 64, at most 1 second early and mostly within 3, and none of 760
  pairs of other shows matched. A show with other music each time, or none, keeps the set time (`EndingTune.kt`, `EndingEar.kt`, `veraUpNextAt`, `EndingTuneSpec.lean`).
- **The note of how well a borrowed sound fits is written again (Android phone and tablet):** it was meant to be left out for titles marked 18+, but it took every title's own name for that mark, so nothing was
  ever written down. It's numbers only, on the phone only (`BorrowSyncLog.mayWrite`, `BorrowSyncSpec.lean`).
- **The Up Next card keeps off a short episode's ending (all apps):** when nobody knows where the credits start, the card comes a set time before the end. In an 11-minute cartoon that was 50 seconds,
  often the last scene, and the next episode could start before the story was over. Under 20 minutes the card now comes later: about 19 seconds before the end of an 11-minute episode. From 20 minutes on, and
  where the credits are known, nothing changes. Credits said to start before 60% of a video don't count any more (it was half): that is mostly the time of one episode on a file that holds two
  (`veraNextCardWindowSec` and `VERA_CREDITS_FROM` in `vera/core/episodes.js`, `PhoneHooks.kt`, `PlayerControlsModel.swift`, `PlayerControlsSpec.lean`, `WatchDiarySpec.lean`).
- **A "downloading" clip isn't taken for the film any more (Android phone, tablet and TV):** an addon whose debrid service hasn't got a file sends a small clip that says so (AIOStreams' runs
  two minutes). Play already skipped those, but not a stream you tapped yourself, one you went on with from Continue Watching, or one that took over 6 seconds to answer. Such a clip played like the film, and when it
  ended the title was marked watched; going on at 30 minutes landed past its end at once. Now the player stops it before its first picture. Vera's own pick goes to the next stream from the same
  place, a resume looks for another stream, and for one you tapped the list opens again and says why ("your debrid hasn't got it yet"). It goes by the file's size, and by its length only when
  the server doesn't give a size, also when the link has only a clip left after a lost connection. Not for casting or downloads yet (`VeraStandIn.kt`, `StandInSpec.lean`).
- **Another language's sound is ready sooner (Android phone and tablet):** on Wi-Fi, Vera gets the language you're likely to want ready while you watch, now also when it has to listen longer
  to know whether that copy fits. So a tap brings it on in about a second. Which language that is now counts the one you picked last, whatever you watched. Nothing shows or plays until you tap, and it
  reads 300 MB a film at most. A tap nobody saw coming is quicker too: both files are read at once, and a copy that only needs a shift doesn't wait until Vera has checked whether it was cut
  (35 to 19 s and 14.5 to 12.6 s for two test films in the emulator) (`BorrowedAudio.early`, `BorrowListen.asksPieces`, `BorrowCompare.begun`, `VeraPlayerPrefs.lastAudio`, `BorrowMixSpec.lean` section 7,
  `BorrowSyncSpec.lean` section 6).
- **The billboard is yours without a TMDB key (all apps):** Home's billboard only followed the viewer when a TMDB key was set. Its new films and shows now
  come from Vera's own catalog: three lists made once a day (films you can already stream, series, anime), or the live catalog where those can't be used. TMDB is
  only asked with a key, and only when the catalog has fewer than six. Profiles for children keep the plain billboard
  (`vera/reco/billboard.js`, `fetchRecent` in `vera/reco/catalog.js`, `BillboardCatalogSpec.lean`).
- **The billboard goes by what you watch (all apps):** while *Match my taste* is on, titles from the last ten years that are close to what you watched and
  liked join it, and new titles of the same genres move up. It sends what For you already sends: catalog IDs, nothing else. Viewers without a
  TMDB key send them too now. IMDb IDs come from the daily ID list before TMDB is asked.
- **A locked screen no longer cuts an episode short (Android phone and tablet):** the lock hides the Up Next card, but its countdown ran on unseen and
  started the next episode up to 40 seconds early. It now waits while the screen is locked: the episode plays to its end and then goes on to the next one,
  and unlocking before that shows the card at once. The card and its countdown share one rule (`veraUpNextCanShow` in `PhoneHooks.kt`, `PhoneControls.kt`,
  `PlayerActivity.kt`, `PlayerControlsSpec.lean`).

## 2.38.637

- **"Coming Mar 5" instead of Play (all apps):** a film or series that isn't out yet had a Play button that found nothing. The button now says when it
  comes, or only the year when no day is known. Play stays when you've started it, when an addon already has a stream that plays, when one episode is out,
  or when nothing says that it isn't out. *Streams* still works. On Windows and TV an addon's "Not yet aired" doesn't arrive, so a title dated only to
  this year keeps Play there (`comingWhen` in `VeraTitleMetadata.kt` and `vera/core/title-metadata.js`, `TitleMetadataSpec.lean` section 1b).
- **An anime's page no longer waits for an addon that hangs (Android phone and tablet, iPhone and iPad):** when no addon had the anime under its own id,
  the page waited up to 15 seconds for the last one before it trusted an answer under another id. Vera now asks the public anime id list (ARM,
  `arm.haglund.dev`) whether the two ids are the same show, and opens the page right away when they are (`VeraAddonClient.kt`, `VeraTitleIdentity.kt`,
  `TitleIdentitySpec.lean`).
- **An anime's page never mixes in another show (Android phone and tablet, iPhone and iPad):** *The One Piece* opened with Beyblade's logo. An addon had
  taken its MyAnimeList id for another show's, answered first and had more episodes, and the wrong logo was then remembered for two weeks. An answer under
  another id now counts only when it names the same title as the one for the id itself, and logos remembered so far are looked up again
  (`VeraTitleIdentity.kt`, `TitleIdentity` in `TitleRules.swift`, `TitleIdentitySpec.lean`).
- **Anime Airing Now shows what's airing (Android phone and tablet; its *See all* on iPhone and iPad too):** on the first day of a season MyAnimeList's list is mostly titles that
  haven't started, such as *Kaiju No. 8: The Final Mission*, whose page is empty. Rows called "airing" leave those out; *Upcoming* keeps them
  (`VeraAiringNow.kt`, `airingNow` in `vera/search/library.js`, `AiringNowSpec.lean`).
- **Skip intro on long anime (all apps):** Naruto, Bleach, One Piece and others are cut into seasons here, while the site with the skip times counts
  their episodes straight through, so most had no times. Vera now counts through too (Naruto S2 E1 is episode 36), and only when both sides have the same
  number of episodes (`VeraSkipNumbers.kt`, `veraRunOn` in `dxbi.plugin.js`, `SkipNumberSpec.lean`).

## 2.38.636

- **Your stats: a year counts what you finished before the new history (Android phone and tablet, Vera TV Beta):** films and episodes that came
  from your Stremio library had no date, so 2026 said 0 films finished. A film now counts in the year it was last played, and a series when it was
  added and last played in one year. The rest stays in *All time* only, and the page says which hours are an estimate
  (`yearOf` in `vera/stats/import.js`, `vera/stats/summary.js`, `WatchDiarySpec.lean` section 11).
- **Your stats: one genre has one name (all apps):** addons call one genre "Sci-Fi" or "Science Fiction", and TMDB has "Sci-Fi & Fantasy" for
  shows, so its hours were split over several lines. They count together now (`GENRE_NAMES` in `vera/stats/summary.js`).
- **Your year in slides starts with 2027 (Android phone and tablet):** the slides are made of plays with a day and a time, and the new history only has those of
  2026's last days. The first story comes out on 1 December 2027 (`STORY_FIRST` in `vera/stats/contract.js`).

## 2.38.635

- **Your stats: a year has its titles again (all apps):** what was watched in Vera before the new page came counted in a year's hours, but its
  titles, people, genres and decades were only in *All time*, so 2026 looked nearly empty. Vera knew the year of each all along and now uses it.
  How many of them were finished isn't known, so *Films finished* and *Episodes* still count from the new page on
  (`legacyLines` in `vera/stats/import.js`, `vera/stats/summary.js`, `WatchDiarySpec.lean` section 11).
- **Watch stats says that it syncs (Windows, TV, iPhone and iPad):** the setting and the stats page still said that stats stay on the
  device (`dxbi.plugin.js`, `vera/stats/desktop.js`, `StatsView.swift`).
- **Audio from another copy syncs by itself (Android phone and tablet):** when Vera couldn't tell whether another copy's sound fits, it only offered *Play anyway*, and
  the viewer had to move it by hand. Now the video goes on with its own sound, the *Audio* menu says *Syncing…*, and Vera listens to up to 15 more places (5 on mobile data). Once
  the beginning, middle and end agree it moves the sound and fades it in. *Play anyway* stays there meanwhile, and the sound still moves into place after that tap.
  When it can't be told it says *Couldn't sync*, and *Timing* has *Try again*. *Timing*'s − and + go to 30 seconds instead of 5, faster when held
  (`BorrowListen.kt`, `BorrowedAudio.listen`, `BorrowSyncSpec.lean` section 6).
- **A tap on audio or subtitles counts the first time (Android phone and tablet):** the *Subtitles* menu ignored every tap for 0.6 seconds each time a file arrived, also when no row had
  moved. Now only when rows were added. A subtitle file picked while it loads shows once it's there, and another copy's language isn't listed before
  the video's own tracks are known, so a tap on it no longer ends in "Couldn't get it" (`BorrowSubtitleRules.movedAt`, `VeraTextSwitch.kt`, `BorrowedAudio.others`,
  `BorrowSubtitleSpec.lean` section 10).
- **Audio from another copy plays in sync when that copy was cut differently (Android phone and tablet):** a copy that lacks a few seconds here and there, has
  scenes the video hasn't, or runs a thousandth faster or slower was refused. Vera now finds out where the cuts are and moves the sound at each one. Where
  the other copy has nothing, or it can't be told, the video's own sound is heard for that stretch. It starts as soon as it knows the part you're at and checks the
  rest while you watch, also for copies that seemed to fit all along. On Wi-Fi only (`BorrowPieces.kt`, `BorrowMap.kt`, `BorrowDonor.kt`,
  `BorrowPiecesSpec.lean`).
- **Audio from another copy is checked before you hear it (Android phone and tablet):** Vera listens to a few seconds of both files at three
  places far apart and only plays the other sound when all three agree. A copy that starts a few seconds earlier or later is moved into place, so
  copies up to 2 minutes longer or shorter can be used now, not only those of the same length. Another episode's sound isn't played, and the next copy is tried. When it can't tell, it goes on listening (above).
  It takes 4 to 7 seconds the first time, and is remembered for those two files. The spare copy is checked the same way before it may take over
  (`BorrowFit.kt`, `BorrowCompare.kt`, `BorrowProver.kt`, `BorrowSyncSpec.lean` section 5, `BorrowAudioSpec.lean`).
- **Audio from another copy no longer flips back and forth (Android phone and tablet):** on a slow connection the sound could change
  between the two languages every few seconds. A short stall is no longer heard. After a longer one the video's own sound stays until
  8 seconds of the other are loaded (12 the second time within a minute), and a piece that got lost is a tenth of a second of silence at the most
  instead of the other language. The spare copy takes over sooner, and the first one stays when the spare can't be opened
  (`BorrowMixRules.backMs`, `BorrowRules.triesSpare`, `BorrowMixSpec.lean` section 11).
- **Audio from another copy without a hitch (Android phone and tablet):** the other copy's sound is now mixed into the video's own just
  before the speaker instead of replacing the track the player reads, so the picture doesn't stop and there's no gap: a fade of
  20 ms, about half a second after the tap (`BorrowMixer.kt`, `BorrowDonor.kt`, `BorrowMixSpec.lean`). Where the other copy has no sound the video's own
  fades back in. On Wi-Fi the viewer's other language gets ready before they ask, only from streams the title page already has
  and marks as ready. Opus and Vorbis, sound that goes to a receiver as Dolby or DTS, and Android TV still change the track.
- **Asks before it goes on with another stream (Android phone and TV):** when no copy can lend its sound, the player no longer closes by itself to go on with another
  stream. It says that only another stream has the language, and switches when that's tapped, or when the language is picked again
  (`BorrowedAudio.offer`, `BorrowAudioSpec.lean` section 5).
- **Your year in slides (Android phone and tablet):** from December to 15 January, *Your stats* has a card that opens a story of
  your year: up to 13 slides, drawn from everything you played. Every play is one block, and the same blocks build each slide: the
  year itself, your hours as days without a break, your film night, the hour you press play, your top title, your biggest binge,
  your genres, the oldest film, the title you changed your mind about, the show that's still waiting, and the actor and director
  you saw most. A slide about one title or person takes its colours from the artwork. A slide with nothing to say is left out. Your own Lumi comes along and dresses up for a few of them. Tap to go
  on, tap at the left to go back, and hold a slide to share it or save it as a picture. With *Remove animations* on, each slide
  shows its last moment. It needs at least 10 things watched that year (`vera/stats/story.js`, `mobile/.../phone/ui/story/`,
  `VeraStory.kt`, `StorySpec.lean`).
- **Casting picks for the TV, not for your phone (Android phone and tablet):** with a TV connected, Vera chose by what the phone's own
  chip plays. A newer phone could send AV1, which most cast devices can't show, and its stand-in could be AV1 as well; a phone
  without 4K HEVC kept 4K from a TV that has it. Now a list for a TV goes by Google's own list for cast devices: H.264 and HEVC
  first; AV1, Dolby Vision, VC-1 and MPEG-2 only when nothing else is there, or when they're all there is of a quality you tap. The
  cast screen's Quality rows, the stand-in and the next episode go by it too. A video that played or failed on the TV
  no longer counts for what the phone itself plays (`castShows` in `vera/picker/core.js`, `cast_pick_is_shown` in `PickerSpec.lean`).
- **Streams are paper tickets (Android phone and tablet):** every stream in the list is a ticket: its quality on the stub, a
  line of holes, and what it is, where it's from and its file name on the half you keep; *Play the best stream* is the amber
  one. Pick one and it rips along the holes: the stub drops away, and your half flies to the loading screen, with the
  film's name on it, until the video plays. The stream starts loading with the tap, not after the rip. Back while it
  starts opens the list again, and a stream that didn't play, Vera's own pick too, has its stub gone and *Retry* in its place. With
  animations off the ticket is just there (`StreamTicket.kt`, `TicketRip.kt`, `VeraTicketPaper.kt`, `VeraTicketFlight.kt`,
  `TicketRipSpec.lean`).
- **The stream list always comes back after a stream that didn't play (Android phone):** on a slow phone its sheet could stop
  opening halfway and stay below the screen, over a page that then took no taps (`DetailScreen.kt`).
- **First-time setup guide (iPhone and iPad):** ported the Android guided setup natively to SwiftUI (`UI/Setup/`):
  checking playable stream addons (with *Use a Share setup code* and *Browse addons*), editing or adding profiles with
  optional Kids age limits and parental PINs, optional free TMDB, TVDB and MDBList API keys (stored via Keychain), and
  customising Lumi. Returning Vera accounts on a new iPhone or iPad see the one-step *Welcome back* summary with
  *Review setup*; notices, What's new, and update offers wait until setup finishes; per-account completion keys are
  SHA-256 hashed on disk; and *Profile → Setup guide* reopens it anytime (gated by the parental PIN on Kids profiles;
  `SetupRules.swift`, `SetupStore.swift`, `SetupWizardView.swift`, `SetupWizardSpec.lean`).
- **Your stats and History on TV (Vera TV Beta):** the same numbers as the phone's new page, made for the remote: the last 30 days as
  bars you walk along (OK opens that day in History, Back returns to the bar), top titles, the ones you liked, people,
  genres, films by decade, your moments and what you dropped, for this year, last year or all time. *History* has the months on the left
  and the days on the right. Hold OK on a title or a line for *Hide from stats* and *Remove from history*, with Undo until the menu closes.
  *Hidden from stats* brings titles back, and *Delete all history* is in Settings → Privacy & sync too. The old stats never
  counted what the TV's own player played, so what you watched on a TV before this only counts as your library's estimates
  (`tvui/stats/`, `TvStatsSpec.lean`).
- **Your stats is a new page, with a History (Android phone and tablet):** this year, last year or all time: hours, films and
  episodes, your streak, a chart of the last 30 days next to last year's, your top titles and the ones you liked, the actors and
  directors you watch most (with their photo when you have a TMDB key; a tap opens them in Search), genres, films by decade with
  the best ones you haven't seen, when you watch, your biggest binge and what you dropped. *History* lists every day: tap
  a row to rate it, open its page, delete it or one of its episodes, or hide the title from your stats, with Undo. What came from
  your Stremio library says so, counts only in All time and can be removed. *Hidden from stats* and *Delete all history* are in its
  menu (`mobile/.../phone/ui/stats/`, `VeraStatsAnswer.kt`, `VeraStatsLines.kt`, `VeraStatsHeld.kt`, `StatsHeldSpec.lean`).
- **Audio from another copy (iPhone and iPad):** the player's Audio menu lists languages the playing video doesn't have, that
  other streams of the same episode or film say they do, among its own, as on Android. When another copy matches the
  video's length within 500 ms and supports multi-range reads, Vera range-reads only its audio track (MKV or MP4) under the
  same per-host `BorrowPace` rate limit and `NetGuard` redirect/header rules, and feeds a seekable audio-only stream into `mpv`
  over local loopback (`audio-add`) without reloading the video. Otherwise it switches to that copy at the same place. If the
  borrowed audio stops loading, playback returns to the video's own track. Remembered per profile and title so the next episode
  borrows automatically without ever switching files automatically (`BorrowedAudio.swift`, `BorrowRules.swift`, `BorrowLink.swift`,
  `BorrowFile.swift`, `BorrowMkv.swift`, `BorrowMp4.swift`, `BorrowTrack.swift`, `LanguageMenu.swift`, `BorrowAudioTests.swift`). Another copy is read by the same 18+ and wrong-video
  checks as the video itself: every address on the way and the name the server gives the file (`MediaDestination`).
- **Subtitles that sync themselves (iPhone and iPad):** the player moves an addon's subtitles to where the voices are, takes another
  file in the same language when that fits better, and says so when they seem to belong to another video, as on Android. The switch
  *Auto-sync* is in the player's *Subtitles → Size and timing*, on for each profile until it's switched off. − and + still work: the timing is then
  yours until *Reset*. The phone reads the video's sound a second time for this, in small parts and only on a connection that
  doesn't count data. Not for torrents and streams in parts (HLS, DASH). Android's own listener runs in both apps now
  (`SyncDirector.kt` and the files next to it moved to `main`, `front/Sync.kt`, `SubtitleAutoSync.swift`, `SoundEars.swift`,
  `SoundBytes.swift`, `SubtitleSyncSpec.lean`).
- **Vera remembers what you watched, for the new stats page (all apps):** with *Watch stats* on, each time you play something for five
  minutes or more is kept as a line of its own: the title and episode, when, how long it really played and whether you finished
  it, with your like or dislike. It syncs with your other devices, waits on the device while there's no internet, and counts a video
  that stopped and went on as one. What you watched before comes from your Stremio library, once, as estimates without a date
  (`vera/stats/import.js`). 18+ titles and streams, and ones Vera isn't sure of, never leave the device. *Your stats* on
  the Android phone app and Vera TV Beta show it (above); elsewhere it looks the same for now. On Android, *Settings → Privacy & sync → Delete all history* clears it
  for the current profile on every device, and the stats with it. [PRIVACY.md](PRIVACY.md) says what is stored
  (`vera/stats/`, `vera/bridge/playback/diary.js`, `WatchDiarySpec.lean`).
- **Night mode, a full Dialogue boost and Remove black bars (iPhone and iPad):** the player's Audio menu has *Night mode*, and
  *Dialogue boost* now evens out loud and quiet speech too: both use the Windows app's own filters. *Remove black bars* in
  Picture enlarges a film whose bars are part of the video until the picture reaches the screen's edges, up to twice the size. When
  the picture opens up (IMAX scenes) it shows in full at once; wider bars have to stay 4 seconds first. Subtitles move
  up by what is cut below the picture, except styled (ASS) and picture ones, which keep the file's place. It's only offered
  when the player can measure the bars. The video layer's clock now runs by itself, as the new mpv build stamps its frames with it,
  and picture in picture gets its place from that clock. Needs Vera's own build of MPVKit
  ([Oldales/MPVKit](https://github.com/Oldales/MPVKit)), which adds the sound filters and the measuring
  (`ios/Dxbi/Player/PlayerControlsModel.swift`, `MPV.swift`, `Playback.swift`, `PictureInPicture.swift`,
  `PlayerControlsSpec.lean` sections 9 and 10, `vera/test/platform/ios-sound.test.mjs`).
- **Faster dub and borrowed-subtitle switching with fewer reloads (Android phone, tablet & TV):**
  - **Fewer audio reloads:** switching between own audio tracks no longer reloads when a kept whole track is silent near the playhead
    or still filling right after a seek (`VeraAudioTracks.kt`, `AudioKeptSpec.lean`), Opus's 80 ms preroll lowers `floorUs` as earlier
    frames arrive, activating a borrowed dub selects its standby slot directly instead of reloading when `currentTracks` is empty
    (`BorrowedAudio.kt`), and single-audio TV films with borrow possible keep their own audio track in `VeraAudioTracks` so returning
    from a borrowed dub never reloads the video (`PlayerActivity.kt`, `BorrowRules.tvRequireMultipleAudio`, `BorrowAudioSpec.lean`).
  - **Faster borrowed dub startup:** MKV donors start with a bounded first-stretch range read (gated on ≥12.5 s video buffer, ≥1.5×
    speed headroom on half the line, 2.5 s clock, 32 MiB Wi-Fi / 8 MiB mobile data, stopping at 5.5 s ahead) and an 8 KiB initial look
    (`BorrowMkv.kt`, `BorrowAudioSpec.lean`); MP4 donors use an 8 s first lot and return audio before fetching `#202` subtitles
    (`BorrowMp4.kt`); MKV/MP4 header open combines the multipart probe with the trailing index fetch (`BorrowLink.confirmedMultipart`);
    and the first fitting copy starts priming during the 0.8 s settle window (`BorrowPool.kt`, `BorrowedAudio.kt`).
  - **Better dub-matching subtitles (`#202`):** leaving a borrowed dub keeps subtitles on in the same language via
    `PlayerTrackController.fallbackForLanguage` instead of disabling them, and borrowed ASS tracks wire `VeraSignLines` into libass
    so signs render instead of only pushing dialogue aside (`BorrowedAudio.kt`, `PlayerActivity.kt`, `BorrowAudioSpec.lean`).
  - **Faster borrowed subtitles from another copy (phone & tablet):** `BorrowSubtitleMkv.text()` drops the upfront cluster-head pass
    via one-pass unique header-length inference across all 8 lengths (`5..12`, falling back to explicit 12-byte cluster headers on
    ambiguity, `BorrowSubtitleSpec.lean` §11), coalesces nearby cue windows within 120 bytes, runs up to 3 range batches in parallel
    (`BorrowPatience.kt`, `BorrowLink.kt`), and overlaps `[V4+ Styles]` header-font prefetching with subtitle line reads while still
    posting all fonts before activation (`BorrowSubtitles.kt`, `BorrowedSubtitles.kt`).
- **Play in your accent colour (Android phone and tablet):** Play and Continue on title pages and on Home's billboard are filled with the
  accent colour instead of ivory, and so are the rating thumbs that slide out of Play. *Restart* next to Continue matches; *Settings →
  Look & sound → Restart button* keeps it dark (`VeraDetailActions.kt`, `VeraRatingBar.kt`, `VeraBillboard.kt`). It was in the betas
  since 2.38.634.343.
- **Sound from another copy, back and forth without a stop (Android phone and tablet):**
  - Going back to the video's own sound no longer loads the video again when that sound is large (Atmos, DTS-HD). Vera keeps the sound
    tracks that are off in at most 32 MB and dropped the largest first, which was mostly the very one you go back to. That one now
    stays, within the limit it has while it plays (`VeraAudioTracks.kt`, `AudioKeptSpec.lean`). The same between the video's own
    sounds: a phone that has the memory for it keeps 64 MB of them, and the one you left last is dropped last.
  - It comes sooner: 0.8 instead of 2 seconds are waited for a better copy once one fits, and a language that carries over is looked for
    with 5 seconds of the video loaded instead of 15 (`BorrowPool.kt`, `BorrowRules.kt`, `BorrowAudioSpec.lean`).
  - When no copy could be reached, Vera tries once more by itself before it says that a language couldn't be had
    (`BorrowRules.triesAgain`, `BorrowAudioSpec.lean`).
  - A language another copy has in DTS or DTS-HD can be borrowed too. Vera didn't see such a track in an MKV and played the other copy
    instead (`BorrowMkv.kt`).
  - A sound from another copy that the player can't play no longer closes the video: it goes on with its own sound. When all of Vera
    closed while one played, it doesn't come back by itself the next time (`BorrowedAudio.failed`, `BorrowRules.comesBack`,
    `VeraExit.kt`). Also on Android TV.
  - A copy whose sound the phone's own output wouldn't take, or that lacks what its decoder needs, is passed over (`BorrowRules.opens`);
    a file with its times out of order, or one that takes too much memory, no longer closes Vera (`BorrowTrack.kt`); Dialogue boost and
    Night mode follow a change in the number of channels at the right moment (`SoundMode.kt`).
- **The Audio menu says when other copies have no other language (Android phone, tablet and Android TV):** it showed nothing then, as when
  the look-up failed. It also looks again each time it opens until it finds one (`BorrowNote`, `LanguageMenuSpec.lean`).
- **Nine more languages are read from a stream's name (every platform):** Tamil, Telugu, Malayalam, Kannada, Bengali, Marathi, Punjabi,
  Gujarati and Urdu. A copy that names one counted as "not listed (usually English)". They can be borrowed from another copy too.
- **Sound that goes from stereo to surround on the way no longer closes Vera:** the decoder for Dolby, DTS, AAC and MP3 sound was set up for
  the first sound it got and read from nowhere when the number of channels changed, in a film's own sound as in one from another copy.
  Vera now has its own version of the step that crashed, which looks at every piece of sound (`cpp/veraffmpeg.c`), and gives each kind a new
  decoder where the file says so (`VeraSoundShape.kt`, `SoundShapeSpec.lean`).
- **Vera Beta says what closed it (Android phone and tablet):** the next start shows where in the app it happened, to copy and send
  (`VeraExit.kt`, `VeraCrashNote.kt`). For a crash below the app's own code it reads the thread that crashed out of Android's own
  record (`VeraTombstone.kt`). Only in the beta, only on the phone: nothing is sent. Each beta's run on GitHub
  keeps the names to read it with for 30 days (`vera-beta-mobile-names`, for R8's `retrace`).

- **Audio from another copy (native Android TV beta):** the TV player's *Audio* menu also lists languages only another copy has, with
  the phone's rules and words, and the video doesn't load again. Vera decodes that sound itself, so it plays on any box; the TV's own
  Dolby and DTS tracks go to the receiver or the TV's decoder as before. It takes a set part of the app's memory, and isn't offered on
  a box without room for that beside the film. Moving it earlier or later is on the phone only for now. The released web TV app is unchanged (`BorrowAudioSpec.lean`, `VeraStandbySlots.kt`,
  `BorrowRules.kt`, `PlayerControls.kt`).

- **A button for a slow start that works (Android phone and tablet):**
  - When a server sends nothing for 6 seconds, or is slow on a connection just measured fast enough, the loading screen offers
    *Try another source*: the same quality from another server, the very same file first. That's offered once. If the next one
    starts slowly too, it offers a lighter copy instead.
  - On a network just measured far too slow for the video, the lighter copy is offered after 2 seconds instead of 5. A speed
    from before the app was opened, or on mobile data or a VPN, only counts for half an hour.
  - Vera asks a copy for its first bytes before it shows a button for it, one copy after the other: 3 at most for a button and
    6 for a start, and only copies that are ready to play. No answer, no button. The button plays the copy it asked, after
    another 18+ check, and your own choice for the title stays.
  - When nothing is light enough: *Lightest available: 720p (3 Mbit/s), may still pause*. The button goes when the video
    begins.
  - Another copy's sound that carries over to the next video waits until that video has 5 seconds loaded, or has played for
    half a minute, so the two don't slow each other down.
    (`PreparedSwitchSpec.lean`, `BorrowAudioSpec.lean`, `VeraSlowStart.kt`, `PlaybackHealthEngine.kt`, `route-health.js`)

- **Blu-ray Dolby Vision plays without Dolby Vision (Android phone, tablet & TV):** a device that can't show Profile 7, the kind in
  copies of UHD Blu-rays, now shows the HDR10 picture under it, from MKV and MP4. Media3 1.9 gave up on such a video, or handed it to
  a decoder for another profile. A device with a Profile 7 decoder keeps Dolby Vision, unless it's known that its display has none and that it
  can decode the plain picture. Profiles 5 and 8 are left to Media3 as before (`VeraDolbyVision.kt`).
  - The picker knows which Dolby Vision profiles the device decodes, and keeps "the name says HDR" and "the name says remux" apart from "the
    name says Dolby Vision". Without Dolby Vision, a copy that says HDR too and a Dolby Vision remux are allowed now; one that only says Dolby
    Vision (mostly Profile 5) still isn't. Apps from before this get the answers they got (`vera/picker/core.js`, `PickerSpec.lean`
    Section 10). The formats that failed on a device are tried once more after this update, since its list of decoders changed.
  - While casting nothing changes for what is picked for a TV. A Profile 7 video this phone showed as HDR10 goes to the TV only through
    the phone, never from its own link; when the phone can't send it, Vera says so and the phone plays on (`CastRun.kt`, `CastLoadSpec.lean`).

- **Dub-matching subtitles (Android phone, tablet & TV, iPhone & iPad):** when the playing audio is a dub (a different
  language than the title's original language, or borrowed from another copy via Borrow Audio on Android phone) and you pick
  subtitles in that same language, Vera ranks dub-matching tracks first: the borrowed copy's own matching full text
  subtitle track (read alongside borrowed audio from MKV/MP4 through reload-free standby text slots, `BorrowSpokenText.kt`,
  `BorrowSource.kt`, `BorrowMkv.kt`, `BorrowMp4.kt`), then explicit dub / CC / SDH / hearing-impaired tracks (using Media3
  caption/SDH `roleFlags`, Matroska `FlagHearingImpaired`, mpv `hearing-impaired`, and track labels), then regular full
  tracks, keeping signs-only tracks last (`LanguageMenuSpec.lean`, `BorrowAudioSpec.lean`). On original-language audio,
  regular full subtitles stay ahead of SDH/CC within each source.
- **Problem logs on the public sync server:** `vera-sync-public` now keeps the problem logs of people who switched on *Send problem
  logs to Vera* (still off by default), for 30 days. It still has room for 20,000 people a day: `LOG_DAILY_ROWS` caps what logs may
  write a day, 15,000 rows there, and when a day is full an app waits for the next one instead of asking again every few minutes
  (`ProblemLogSpec.lean`). An app also checks its account once a login, not at every start. The switch and [PRIVACY.md](PRIVACY.md) section 4 say what an entry holds, and
  `vera/tools/problem-log.mjs --public` reads them. A self-hosted server keeps none unless you turn it on.
- **Faster title-page prefetch, provisional hero picks, coalesced TMDB More-Like-This+Videos bundle, and startup `ids.json` warm:**
  - `VeraPrefetchQueue` tracks the completed level (`PrefetchQueueSpec.lean`), so pressing a card that already finished
    `Seen` on Wi-Fi runs once more at `Pressed` to warm addon meta, static shards, and the coalesced TMDB bundle.
  - Early About marks TMDB posters `heroProvisional` while TVDB is pending (sending wide posters only), and
    `VeraHeroPick` caches a provisional pick only when compared and confirmed distinct (never locking in a matching
    poster for 30 days ahead of TVDB); slow catalog shards still emit early About when they settle before TVDB or
    AniList while preserving the 18+ guard (`VeraAboutClient.kt`, `VeraHeroRules.kt`, `VeraHeroImage.kt`,
    `VeraFilmPage.kt`, `VeraTitlePrefetch.kt`).
  - `VeraTmdbClient.moreDetailBundle` (`REF_COUNTED`, `cancelInFlight = false`) coalesces More Like This, `videosFor`,
    and `videosRaw` into one TMDB request (`append_to_response=keywords,credits,recommendations,similar,videos`),
    falling back to `/videos` if absent or `success: false`; `videosRaw` reads the static ID table for default-audience
    viewers on Android and iOS; and Android Home pre-warms `/s/v1/ids.json` once after settling on unmetered
    connections (`CatalogStaticSpec.lean`, `VeraTmdbClient.kt`, `VeraMoreLikeEngine.kt`, `Stremio.kt`,
    `HomeScreen.kt`, `tv/engine-ios/.../Title.kt`).

- **Faster anime and series title pages (Android phone, tablet & TV, iPhone & iPad, desktop):**
  - **Two-step About & progressive series details:** About emits TMDB metadata and posters early without waiting on TVDB,
    TVMaze, or AniList (reusing early snapshots for prefetch joiners and keeping hero art steady when TMDB has < 2 wide
    posters); AniList studio lookups are cached for 7 days with 429 cooldown and never block disk caching; TVDB starts
    eagerly on static anime hits; and cold series opens render the first fast addon immediately while merging slower
    addons and repaired episode pictures in the background (`VeraAboutClient.kt`, `VeraAddonClient.kt`, `VeraFilmPage.kt`,
    `Stremio.kt`, `tv/engine-ios/.../Title.kt`).
  - **Decoupled C2 & parallel anime collections:** More Like This separates candidate assembly from live collection
    lookups so standalone anime and series with static neighbors skip 16× TMDB discover fan-out while still checking
    collections; TVDB and AniList franchise lookups run in parallel (TVDB keeps priority); already-resolved collections
    survive slow `/external_ids`, discover, or `/videos` waits; and static shard RAM caches hold 64 entries
    (`VeraMoreLikeEngine.kt`, `VeraFranchiseResolver.kt`, `VeraCatalogClient.kt`, `vera/reco/more-like.js`,
    `vera/reco/catalog.js`, `CatalogStaticSpec.lean`).
  - **Native More Like This when AI reranking is off (Android & iOS):** skips the 6.5 s hidden-page detour for default
    semantic More Like This, using `VeraMoreLikeEngine` directly with a 7-day disk cache (`MoreLikeCacheSpec.lean`),
    `:s` cache-key isolation, and one bounded `phone.veraMoreOverlay` RPC (1.2 s) for dismissed titles (with disk
    fallback across cold starts), taste/language ordering, and watched marks (`VeraMoreAnswer.kt`, `vera/search/library.js`,
    `VeraDiskCache.kt`).
  - **Static `mainStudios` & `franchiseChecked` AniList skipping (catalog builder + apps):** full catalog builds emit
    primary-first `mainStudios` and `franchiseChecked` (for non-adult anime evaluated with AniList data and zero
    unresolved AniList relations, excluding crossovers and `PARENT`-unlinked side titles) into static `t` shards with
    zero D1 schema changes; `VeraAboutClient` consumes static `mainStudios` before asking AniList, and More Like This
    skips live AniList collection lookups when `FranchiseEvidence.STATIC_MISS` + `franchiseChecked` + Layer 2 neighbors
    hold (`CatalogStaticSpec.lean`), while still running live TVDB (when configured) and series `created_by` sibling
    checks (`tools/catalog-builder/{build,snapshot-writer,static-assets}.mjs`,
    `tools/catalog-builder/sources/{anime,franchise-graph}.mjs`, `tools/catalog-shared/scoring.mjs`).

- **When a link's server fails, Vera tries the same file on another server first (Android phone and tablet, and the native
  TV screens):** when a server refuses a link, no longer has the file or can't be reached, Vera asks up to three other
  servers that have the very same file (same torrent hash and file name) and goes on where the video was with
  the first that answers. That takes 4 seconds at most, three times per Play; then a different copy follows as before.
  Stremio passes an http link on without its torrent hash, so this only works with addons that write the hash in the link.
  Broken files, decoder failures, slow connections and streams you picked by hand go as they did, and nothing is tried
  while the device itself is offline. Only the link that failed is remembered as failed. iPhone, Windows, casting and the
  web TV app are unchanged.

- **Subtitles on jump back (Android phone, tablet & TV):** with subtitles off, jumping back 10 seconds shows them until you're
  past the place you jumped from, for two minutes of the video at most. They're in one of your own languages (the one you
  turned off before, if any), never signs only or a commentary, and the video never loads again for them. Your saved
  choice stays as it is; picking one in the menu keeps it on. Not on live channels or while casting. Settings → Player →
  *Subtitles on jump back* turns it off (`ReplaySubtitles.kt`, `PlayerTrackController.kt`, `ReplaySubtitlesSpec.lean`).
- **Subtitles from another copy (Android phone and tablet):** opening the Subtitles menu looks into at most two other
  MKV copies of what plays, and lists the text subtitles they have (SRT, ASS, WebVTT). A tap shows one without the video
  loading again, in the fonts that copy brings. The film and borrowed sound always load first, closing the menu stops the
  look, and nothing is asked before it opens. A copy with a slightly different length is only listed while Auto-sync is on,
  which then sets the timing. Copies that would have to be downloaded first are never opened.
- **More copies can lend their sound, and jumping back in it is instant (Android phone and tablet):** a small MKV (up to 5 Mb/s)
  on a server that sends one piece at a time can now lend its sound too. It's a last resort, and only when your connection has
  room for it and the film; if that changes while you watch, the film goes on with its own sound. Going back in borrowed sound
  you just heard needs nothing from the internet: the last 12 MB of it stay on the phone, 3 MB on one with little memory.
- **Seek previews (Android phone and tablet):** dragging the seek bar shows a small picture of that moment above your finger, with the time and
  the chapter under it. It needs Wi-Fi and a small, cached copy of the same video (or a video that is small itself); without one the bar
  works as before. The film comes first: nothing is loaded while it buffers. The pictures are kept on the phone (24 MB at most, none of 18+
  titles) and go when you sign out, delete your data or turn the setting off: Settings → Player → *Seek previews*.
- **Sound from another copy, earlier or later (Android phone and tablet)** — While a borrowed language plays, *Audio* has a *Timing* row with − and +:
  50 ms a step, up to 5 seconds either way. It's heard within a second, the picture goes on and nothing is loaded again
  (`BorrowShift.kt`, `BorrowTiming.kt`, `BorrowTrack.kt`, `BorrowSyncSpec.lean`). Kept for the profile, the video, the language and
  the file the sound came from; Reset forgets it. A spare that takes over from the same file goes on with it.
  Vera also measures whether a borrowed sound is in time, from what is loaded anyway, and writes numbers to a small file on the
  phone. Nothing is moved by it or sent anywhere, and nothing is written for 18+ titles (`BorrowSyncCheck.kt`, `BorrowSyncMatch.kt`,
  `VeraAudioTracks.kt`, [tv/README.md](tv/README.md)).
- **Audio from another copy (Android phone and tablet)** — The player keeps loading sound from where the picture is and favors small parallel range reads over full-file streaming so switching languages starts sooner without starving the video.
- **Chapters from MKV files (Android phone, tablet & TV):** when an MKV file carries chapters before its first cluster,
  Vera reads them with no extra network request (also on Android 7 / TV without libass, skipping font attachment bytes
  instead of keeping them in memory). Phone and TV cut the seek bar at chapter boundaries and offer a *Chapters* list
  that jumps on a tap; the phone also shows the chapter's name while dragging and beside the timestamp. Files with no
  chapters or a single chapter covering the whole video look unchanged. Explicitly named *Intro*, *Recap* and *Credits*
  chapters can supply skip times as a last choice behind TheIntroDB / AniSkip and Stremio's own times, whatever order
  they arrive in; generic names (*Chapter 02*, *Prologue*, *Epilogue*) never do. A chapter named *Credits* may show the
  Skip credits button (when that setting is on), but never starts Up Next earlier, and credits that run to the end are
  never skipped by themselves: that would mark the episode watched. A long *Opening* (over 3 minutes) is a film's first
  scene, not an intro. Damaged chapters are left out and the video plays as before (`VeraChapters.kt`, `VeraMkv.kt`, `PhoneHooks.kt`,
  `PlayerActivity.kt`, `PlayerControls.kt`, `SeekLine.kt`, `PhoneControls.kt`, `ChaptersSpec.lean`).
- **Films play at their own frame rate on Android TV and Fire TV:** a 24 fps film no longer judders at 60 Hz. The TV changes to
  the film's rate, at the same resolution and with the HDR it had, before the first picture: the screen goes black for a moment,
  and picture and sound wait for it (5 s at most). The next episode at the same rate starts without that, and the TV goes back
  to its own rate when you leave. Coming back to a paused film asks the TV again, and the film waits for it again. It's only on when
  the TV's *Match content frame rate* is on *Always* (Android 12 and newer). Older TVs and Fire TVs can't tell Vera that, so they get
  a switch of their own: *Settings → Player → Match the film's frame rate*, off by default. A file that doesn't say its rate plays
  as before (`VeraFilmMode.kt`, `VeraFilmDisplay.kt`, `VeraMkv.kt`, `TvFrameRateSpec.lean`).
- **Play goes back to the better copy once its link works again (Android phone, tablet & TV, iPhone & iPad):** a link that
  failed once was skipped for that title for ever, so Play stayed on a worse copy. A link the server refused (403, 404, 410) is now
  skipped for a day, a broken file or one the decoder can't play for 30 days. Play Next skips them too, and failing again renews the wait.
  Resuming stays on the copy that was playing. Links already skipped from before count from the title's last play, for a day. A dropped
  connection still clears after 5 minutes. A file that can't be read is no longer taken for a slow connection
  (`veraBlamesConnection` in `PlaybackHealthEngine.kt`, `vera/picker/route-health.js`, `failureKind` in
  `vera/bridge/playback-session.js`, `StreamRetrySpec.lean` section 7).
- **The next episode follows the language you heard (Android phone and tablet):** when borrowed sound played through the
  end, Vera looks for the next episode in that language. Sound that stopped loading or hadn't started yet doesn't count.
  Your saved audio preference still applies when the next copy needs to borrow its sound.

- **Slow connections (Android phone and tablet; the longer waits and the buffer on Android TV too):**
  - A video that is far too heavy for the connection says so on the loading screen after 5 to 9 seconds, with a lighter copy one tap
    away. Before, that took a first picture and several stops. The button names the quality and bitrate you'd get. It doesn't
    show when nothing is arriving, when the video's bitrate isn't known, while offline, or once you've said no.
  - The offer can be a lighter copy of the same resolution, not only a lower one. Vera measures the line and offers the best
    copy that takes at most 70% of it (60% on mobile data and VPN). If that copy's link is dead, nothing heavier takes its place.
  - The switch is for this video only: the next episode, and this one next time, go by the copy you had picked.
  - The loading screen stays up through a switch instead of starting over.
  - After a stop on a connection slower than the video, it goes on with 12 seconds loaded instead of 3, and waits 15 seconds
    at most. So there are fewer, longer stops. On a fast enough connection nothing changes.
  - The last 10 seconds stay loaded for jumping back unless they'd take a quarter of the buffer's memory. That went by the
    release's name before; now it goes by its bitrate when that's known
    (`VeraSlowStart.kt`, `VeraLoadControl.kt`, `PlaybackHealthEngine.kt`, `PhoneControls.kt`, `veraLighterStreams` in
    `vera/bridge/plugin-api.js`, `SlowStartSpec.lean`). Measured on an emulator only, not yet on a phone.
- **Calmer Subtitles and Audio menus in the player (Android phone, tablet & TV, iPhone & iPad) and while casting:** both list languages now, each once, yours first
  and the rest under *More languages*. A tap plays the language's best version; a tap on the one that plays opens its
  versions (SDH, 5.1, an addon's). Subtitles go on and off with a switch next to the menu's name instead of an *Off* row, *Size and
  timing* and *Sound* have a page of their own, and a language from another copy looks like any other, with a small
  spinner while Vera gets it. *Best match*, *All subtitles* and *Language* are gone. The cast sheet and the TV
  player's menus work the same way; on the TV a pick leaves the menu open, *Timing* is a page of its own, and Back goes a page back
  before it closes the menu. The iPhone's are the
  phone's
  (`VeraLanguageMenu.kt`, `LanguageMenu.swift`, `PlayerSheets.swift`, `PhoneControls.kt`, `CastLanguages.kt`, `PlayerControls.kt`, `LanguageMenuSpec.lean`).

## 2.38.634

- **Stream and profile safety (all devices)** — Vera checks filenames, URL folders and visible redirects before handing off a video. Unrelated releases need manual selection, even when the optional AI check is unavailable. These checks also cover alternate audio and Cast subtitle timing. Vera skips adult providers and catalog options with 18+ off. A saved adult classification survives a metadata refresh. Search, previews, cached extras and marked downloads respect the current Viewer’s 18+ setting.

- **Videos start sooner and jumps show a picture sooner (Android phone, tablet & TV):**
  - ±10 s, the seek bar, a slide and Skip intro land on a keyframe nearby instead of decoding up to the exact place: at most half
    the way off for jumps under a minute, and 5 s for Skip intro, whose button doesn't come back for the rest of the intro. Watch
    parties, resuming and subtitles stay exact, and so is a jump with no keyframe that near, in HLS and DASH too. On the remote's controls,
    dragging the bar moves only the bar until the finger lifts; it used to jump at every move (`VeraSeekMode.kt`,
    `VeraOwnText.kt`, `SeekLine.kt`, `PlayerControls.kt`, `SeekSpec.lean`).
  - The player goes on with the connection of the link check before it. That never worked for real links: the check had a DNS of
    its own, and OkHttp keeps such connections apart. The check still never asks this device's own addresses, and waits
    0.15 s at most for the end of a server's answer once it has what it needs (`VeraHttp.kt`).
  - Opening the player no longer waits for Google Cast's first start (0.15–0.25 s when no title page had started it), which now
    comes 0.25 s after the first picture, when the loading screen has faded, or for the library that draws anime signs, which now loads with the first sign
    (`PhonePlayer.kt`, `Cast.kt`, `CastStart.kt`, `VeraSignStage.kt`, `CastStartSpec.lean`).
  - Audio from another copy starts once 3.5 s of it are loaded, not 8 (`BorrowedAudio.kt`, `BorrowAudioSpec.lean`).
  - Up to four copies are opened side by side for their audio, so one that doesn't answer costs 2 s, not 20. The one that needs the
    fewest requests plays, and the next best takes over once when it's lost, mostly unheard: what was loaded plays on meanwhile. A
    commentary the file marks as one isn't taken for the dialogue (`BorrowPool.kt`, `BorrowRules.kt`, `BorrowFile.kt`,
    `BorrowedAudio.kt`, `BorrowTrack.kt`, `BorrowLog.kt`, `VeraMediaGuard.kt`, `BorrowAudioSpec.lean`).
- **The next episode starts sooner (Android phone, tablet & TV):** once Vera has picked the next episode, the page prepares its
  start while the current one still plays. Play Next then hands it to the player without waiting for Stremio's page to load it,
  nor up to 0.8 s for addon subtitles, which now follow into the player's standby slots. The 18+ check, the viewer and
  their settings are all asked again as it starts; when any changed, the episode is found the usual way
  (`vera/bridge/playback/next-prepared.js`, `NextEpisodePreloadSpec.lean`). Torrents, streams through a streaming server,
  casts, watch parties and the iPhone app start it as before. The page also no longer fetches the next video's first megabyte
  into a browser cache the player never reads (all apps but Windows). Each next episode's wait is written to logcat step by
  step, prepared or not (`VeraPlayTiming.kt`, tag `VeraTiming`); not measured on a real device yet.
- **Instant audio switching & reload-free borrowed audio / late subtitles (Android phone, tablet & TV):** Switching between
  a progressive video's own audio tracks (or back from borrowed audio) now reads directly from a bounded audio buffer
  (`VeraAudioTracks`, 32 MiB inactive / 24 MiB active ahead cap on phone, 12 MiB / 16 MiB on multi-audio non-low-RAM TV, proved in
  `AudioKeptSpec.lean`) instead of cancelling the HTTP connection and flushing the 50–90 s video buffer. Pre-registered
  standby track slots (`VeraStandbySlots` + `VeraTrackSelector`) also activate borrowed audio (`BorrowSource`, `BorrowedAudio`)
  and late addon subtitles (`VeraLateSubs`) in place without rebuilding the player's `MediaItem` or pausing video.
- **Subtitles change and move without a stop (Android phone, tablet & TV):** all of an addon's subtitles now go through the
  standby slots, also those there when the video starts, so changing between them no longer makes the player seek. − and +
  move only the subtitle's lines: the right one shows at once and the picture and the sound go on, where the player used to jump
  to its own place 0.6 s after the last press. Signs in an addon's ASS file that came late are drawn as signs again. When the
  file to start with can't be loaded, another in that language is tried. Videos in parts (HLS, DASH)
  and closed captions still work the old way (`VeraTextSwitch.kt`, `VeraOwnText.kt`, `DelayedText.kt`,
  `PlayerTrackController.kt`, `SubtitleKeptSpec.lean`, `SubtitleAutoSpec.lean`).
- **Lighter picture subtitles (Android phone, tablet & TV):** the picture subtitles of a video (PGS on Blu-ray copies, VobSub, DVB) are
  kept packed and only drawn for the track that is on, on a thread of their own. Media3 used to draw every picture of every track as
  the file loaded. Measured with 30 made-up 1080p PGS tracks: 8.2 MB kept instead of 15.5 MB, and reading them took 0.5 s of processor
  time instead of 4.9 s. The track that is on keeps its unpacked pictures, so going back 10 seconds doesn't draw them all again; a
  picture there is no memory for is left out instead of closing the app; and a DVB file's screen size, often said only once, is
  still known after a jump (`VeraPictures.kt`, `VeraTextTracks.kt`, `SubtitleKeptSpec.lean`).
- **Categorized release notes & real per-build beta notes (all platforms):** Release notes now support `#### New`,
  `#### Improved`, and `#### Fixed` category groupings under each device section (merged across `All devices` and the
  current device in `New → Improved → Fixed` order, proved in `ReleaseNotesSpec.lean`) alongside compact inline
  `- **Area:** description` bullets while keeping backward compatibility with legacy `- **Title** — description` and
  plain bullets inside Vera's existing bottom sheet and update dialogs (`vera/release-notes.mjs`, `ReleaseNotes.kt`,
  `VeraUpdateSheet.kt`, `Updates.kt`, `Updates.swift`, `WhatsNew.swift`, `NoticeSheet.swift`, `UpdateOffer.swift`,
  `Updater.ts`, `updateModal.ts`, `update-modal.html`, `vera/desktop/whats-new.js`). Relaxed per-device caps in
  `vera/release-notes.mjs` (15 bullets / 1800 chars / 220 body chars). Vera Beta builds now generate per-build notes
  from commits since the previous beta or release tag, leaving out those that touch only docs, tests or the iPhone
  install website (`vera/beta-notes.mjs`, `.github/workflows/beta.yml`,
  `vera/build-bundles.mjs`, `ios/source.mjs`), bundle them into `whats-new.md`, and advance What's new per beta build
  on Android and iOS so beta updates show what changed every build.
- **Install guide for iPhone and iPad (a website, on trial; nothing changes in the apps):** an install page and a setup wizard for
  SideStore, with one step per screen, first on the computer and then on the device. Not linked from anywhere yet: nobody has been
  through it on a real iPhone or iPad (`ios/install`, `ios/INSTALL-PLAN.md`, `ios/README.md`).
- **Faster title-page posters, About, and More Like This (all platforms):** Title-page More Like This now blends static
  catalog neighbors (Layer 2 + Layer 3) directly with TMDB `recommendations` + `similar` from the parallel detail call
  when catalog neighbors are available (default audience only; requires TMDB detail), skipping the 16× keyword discover,
  studio, network, and credits fan-out while keeping 0 extra Cloudflare Worker calls — including when AI reranking is on
  (applying cached AI order synchronously or running background `refine()` on top of C2). A single
  non-adult static bidirectional ID map (`/s/v1/ids.json`, ~179 KB Brotli, 24h cache, isolated backoff on 404, stored in
  compact sorted `Int32Array`/`IntArray` tables) lets default-audience title opens skip TMDB `/find` and `/external_ids`
  lookups (`tools/catalog-builder/static-assets.mjs`, `vera/reco/catalog.js`, `vera/reco/more-like.js`,
  `VeraCatalogClient.kt`, `VeraAboutClient.kt`, `VeraMoreLikeEngine.kt`, `VeraHttp.kt` (`okhttp-brotli`), `CatalogStaticSpec.lean`).
- **Catalog rebuilds get past a bad moment (nothing changes in the apps):** the anime list and IMDb's files are asked for up to
  five times over about three minutes when their site answers with an error. One 503 used to stop the whole rebuild
  (`tools/catalog-builder/sources/download.mjs`).

## 2.38.633

- **Audio from another copy (Android phone and tablet):** the player's Audio menu has *More languages*: those the video doesn't
  have and other streams of the same episode or film say they do. When a copy is as long as the video (within half a second),
  Vera reads only its sound and plays it with the picture you have, usually 3 to 17% of that file. When none is, or its host
  can't send only the sound, the player switches to that copy at the same place. If the sound stops loading, the video goes on with
  its own. The next episode borrows the language again by itself, but never switches files by itself. Not for streams in parts
  (HLS, DASH), torrents or downloads; a TV or another app plays the file's own sound (`vera/playback/borrow-audio.js`,
  `BorrowedAudio.kt`, `BorrowTrack.kt`, `BorrowLink.kt`, `BorrowMkv.kt`, `BorrowMp4.kt`, `BorrowAudioSpec.lean`, `tv/README.md`).
- **First-time setup guide (Android phone and tablet):** signing in to a new Vera account (or continuing without one) opens a
  short guided setup: checking whether you have playable stream addons (with *Use a Share setup code* and *Browse addons*),
  editing or adding profiles with optional Kids age limits and parental PINs, optional free TMDB, TVDB and MDBList API keys,
  and customising Lumi. Signing in with an existing Vera account on a new phone shows a one-step *Welcome back* summary
  instead, with a *Review setup* option. Reopenable anytime from *Profile → Setup guide* (gated by the parental PIN on Kids
  profiles; `VeraSetupRules.kt`, `VeraSetupStore.kt`, `VeraSetupWizard.kt`, `SetupWizardSpec.lean`).
- **Subtitles that sync themselves on the TV (Android phone and tablet):** while you cast, Vera now keeps an addon's subtitles
  with the voices as it does on the phone, all through the video. The cast screen's Subtitles page has the same *Auto-sync*
  switch and says how it goes. The phone reads the video's sound from its link for this, next to the TV: until the timing is sure
  all of it, then only parts. That is extra data, so it stays off on a connection that counts yours, and stops
  when the TV has to wait for the video. It can't hear streams in parts (HLS, DASH) (`CastSync.kt`, `CastEars.kt`,
  `SyncHearing.kt`, `SubtitleSyncSpec.lean`, `tv/README.md`).
- **− and + are at once on the TV (Android phone and tablet):** moving subtitles while casting used to load the video anew each
  time. The TV now gets the subtitle 57 times over, each copy a little earlier or later, and switches between them without a
  stop. Only far from where it started, ten seconds at most, it still loads anew (`CastCopies.kt`, `CastSessionSpec.lean`).
- **Hold Back shows it's working (Android phone and tablet):** a ring in your accent colour fills around the arrow while you
  hold it, and you're taken back as it closes. Let go early and it empties, and you go back one title as with a tap. A tap
  shows no ring. The hold takes 0.55 s instead of 0.4 s, so there is time to see it; a longer time set in Android stays
  (`VeraHoldBack.kt`, `HoldBackSpec.lean`).
- **Hold Back, the last edges (Android phone and tablet):** held while a title page is still springing back from a pull, or
  opening with slowed animations, it leaves at once instead of lying over the screen you went to for a moment. The one-time
  tip about it now comes from the arrow itself, so a kids profile's "Not for you" page, which has none, doesn't use it up
  (`VeraTitlePage.kt` `rests`, `VeraHoldBack.kt`).
- **Subtitles that sync themselves (Android phone and tablet):** Vera listens for speech in the sound the player has loaded,
  works out where an addon's subtitles belong and shows them there, without a pause or a reload. When another file in the same
  language clearly fits better it shows that one, unless you picked the file yourself. When a file doesn't seem to match the
  video, it says so after about ten minutes. − and + stay yours: after a press Vera leaves the timing alone until *Reset*. The
  switch *Auto-sync* in the player's Subtitles menu turns it off. It all happens on the phone. It can't hear HLS and DASH streams
  (`SubtitleSync.kt`, `SyncSpeech.kt`, `SyncMatch.kt`, `SyncRules.kt`, `VeraSubtitleLead.kt`,
  `VeraSoundTap.kt`, `SubtitleSyncSpec.lean`, `tv/README.md`).
- **A reminder before Vera stops opening (iPhone and iPad):** Vera installed with SideStore or AltStore is signed for a few days
  at a time, 7 with a free Apple Account. Vera now reads that date and offers once to notify you: the day before, and again a few
  hours before, never at night. *Profile → Keep Vera working* has the date, how to refresh, and the switch. A sheet also says so
  when it runs out within two days (`ios/Dxbi/Engine/RefreshReminder.swift`, `ios/Dxbi/UI/Notices/RefreshView.swift`,
  `RefreshReminderSpec.lean`).
- **Adult titles from addons stay out of the lists with 18+ off (all platforms):** An addon can mark a title adult with a
  flag, a certificate or a genre. Home and Search on phones and native TV, and Search on the web TV app, cut a title down to
  its card before they filtered, which lost the mark, and the phone's filter never looked for one. Such titles showed with
  18+ off, and on a Kids profile when they were also rated low. The mark goes along with the card now, and no such list shows
  a marked title with 18+ off, whatever its rating or a parent's Allow says. On Windows and the web TV app Stremio draws Home
  and Discover itself: marked titles are hidden there as far as its core passes the mark on (always for a genre), also
  in a row that comes in late. Library and Continue Watching stay as they are. Home saved by an older version has no marks, so the first start after the update
  waits for the addons instead of showing it (`VeraRestrict.kt` `titleMarkedAdult`, `VeraAddonUrl.kt`, `Stremio.kt`,
  `dxbi.plugin.js` `restrict.card`, `vera/bridge/views.js`, `vera/tv2/search/fetch.js`, `vera/tv2/browse/data.js`,
  `AdultSafetySpec.lean` section 13).
- **Two more switches in Settings (iPhone and iPad):** *Settings → AI & API keys* has *Moods by description* and *Similar
  stories in More Like This*, as on Android. Both were already at work on the iPhone, but couldn't be switched off there
  (`ios/Dxbi/UI/Settings/VeraSettingsView.swift`).
- **Small player fixes (iPhone and iPad):** Going on to another video in a watch party no longer shows the page behind the
  player for a moment, Restart's list of streams waits for its own answer, turning the phone works again after *Upright*,
  VoiceOver stays in the player's settings and guide while they're open, and a quick tap on Lumi counts as a tap on a busy phone.
- **One change, everywhere (iPhone and iPad):** A title marked as watched, put in My List or hidden shows that way on Home, in
  Search, in Library and on its own page at once, and goes back everywhere when it couldn't be saved. Switching 18+ off, or a
  lower Kids age, also clears what Browse still had open. Signing out, also without a connection, leaves nothing of the last
  account behind in Library or Search (`ios/Dxbi/Engine/TitleChanged.swift`, `tv/engine-ios/src/nativeMain/kotlin/front/`).
- **Calmer and steadier rows (iPhone and iPad):** Posters, buttons and chips keep still under a finger with *Reduce Motion* on, and
  a row where an addon sends the same title twice no longer mixes the two up (`ios/Dxbi/UI/Base/`).
- **Home closer to Android's (iPhone and iPad):** See all of a pinned Mood opens Browse's own grid, with its filters, order and
  every page. Holding a poster knows what is already watched or in My List, and *Add to category* is there too. A Mood pinned
  or changed in Search shows right on Home, a title removed from Continue Watching comes back once it's watched again, and a
  row just moved stays where it was put. *Stop rotating* asks for the parental PIN on a locked Kids profile, and *Settings →
  Look & sound* has *Poster titles & years* (`ios/Dxbi/UI/Home/`, `ios/Dxbi/Engine/Stremio+Home.swift`).
- **Android-parity player controls, gestures, sheets, and skip overlays (iPhone and iPad):** Rebuilt the in-player
  controls and overlays to match Android (`PhoneControls.kt` / `PlayerGestures.kt`): segmented seek bar split at intro /
  recap / credits cuts with haptic segment crossings, top bar with Back, formatted `S1 · E3` episode subtitle, Settings,
  Lock, and active Sleep timer / Watch party badges, bottom bar with segment label, end-time clock, Next pill, one-tap
  CC toggle with accent underline, and Upright/Sideways orientation toggle (kept, with the player's screen, when
  another stream or episode takes over), unified dark bottom Settings sheet
  (`Subtitles` with `Best match`, S/M/L/XL size, ±0.25 s timing stepper + Reset, and `All subtitles` grouped by
  language; `Audio` with channel/codec labels and `Dialogue boost`; `Speed` locked to
  Normal in Watch Party; `Quality`; `Picture` fit & zoom; `Episodes`; `Sleep timer` with minute countdowns and End of
  episode; `Watch party`; `Stream info`; and `Play in another app` for non-kids profiles), Skip intro/recap/outro
  capsule, Up Next countdown card with `Play next` and `Watch credits`, both by Android's rules (when the card comes, how
  long it counts, the *When credit times aren't known* and *Skip credits button* settings, credits skipped on their own only after the
  episode, a next episode that's known late), a watch party followed as it changes (a guest's player waits at the end for
  the host), the same sound and subtitles after a reconnect, a title's subtitles remembered as on Android, first-time Gestures guide, Android's six gesture
  switches and *Show the gestures guide* in Settings → Player (`ios/Dxbi/Player/GestureSettings.swift`), and per-profile
  player preferences (`ios/Dxbi/Player/PlayerControlsModel.swift`, `ios/Dxbi/Player/PlayerSheets.swift`,
  `ios/Dxbi/Player/PlayerScreen.swift`, `ios/Dxbi/Player/PlayerHost.swift`, `ios/Dxbi/Player/Playback.swift`,
  `ios/Dxbi/Player/MPV.swift`, `vera/proofs/PlayerControlsSpec.lean`, `ios/Tests/Unit/PlayerControlsTests.swift`,
  `ios/Tests/UI/ScreenTests+Player.swift`). The iPhone has no `Night mode` (it needs a compressor, and the FFmpeg in
  MPVKit is built without one; `Dialogue boost` is therefore the tone part only) and no `Remove black bars` picture mode
  (`AVSampleBufferDisplayLayer` does not expose decoded frame pixels to measure letterbox bars, matching Android's
  `zoom.canMeasure` gate). *Show the time in the player*, *When credit times aren't known* and *Skip credits button* are
  in the iPhone's Settings now, with Android's words and defaults, and signing out forgets what each viewer picked in the
  player.
- **Automatic stream replacement, reconnect, and `veraAdultVerdict` checks (iPhone and iPad):** The built-in player now
  classifies mpv startup, HTTP, container/manifest, and decoder failures into Android's `VERA_TRY_NEXT` /
  `VERA_OFFER_ELSEWHERE` codes (keeping video-output init and software-decode fallbacks separate from codec penalties),
  forwards `veraFailed`, `veraRendered`, `creditsAt`, `veraSwitch`, `nextToken`, `veraManual`, `startMs`, `veraFromZero`, and carry-over fields on `pendingClose`,
  holds a seamless transition cover (`Trying another stream…`, `Switching to …`, `Starting …` with Cancel) across
  replacements, enforces a 15 s online startup/reopen deadline gated on current-load frame delivery, treats premature
  connection-drop EOFs (using current-load render/timing and terminal logs) as recoverable instead of completed episodes,
  reopens once mid-playback preserving backward and offline-waited seeks across repeated drops until render confirms,
  waits up to 120 s offline without burning spares (preserving active waits across prior reopens and in-flight segment
  errors), offers an external player after spares run out on unplayable formats, exposes `cancelPendingPlay(_:)` (with
  `@discardableResult play(...) -> Int`) so leaving a title page calls off an in-flight Play silently without touching
  active playback or transition covers, forwards `manual` on `play` RPCs and shows `PlayAnswer.launch` refusal messages
  when `play` is refused while still current, passes `durationMs` to `Downloads.shared.leftAt` so leaving a download
  during its credits counts as watched, and routes `play(_ option:)` (with
  unconditional launch-boundary `veraLinkVerdict` validation) and `play(link:)` through `PlayAnswer` so denials stay
  distinct from failed checks and 18+ off never falls back and closes the *Trying another stream…* / *Starting …* cover as soon as the
  page says nothing more is coming (`veraNextEnd` in `ios/Dxbi/Engine/Page.swift`; `ios/Dxbi/Player/StreamRetry.swift`, `ios/Dxbi/Player/PlayAnswer.swift`, `ios/Dxbi/Player/MPV.swift`,
  `ios/Dxbi/Player/Playback.swift`, `ios/Dxbi/Player/PlayerHost.swift`, `ios/Dxbi/Engine/Stremio+Play.swift`,
  `vera/proofs/StreamRetrySpec.lean`, `ios/Tests/Unit/StreamRetryTests.swift`, `ios/Tests/UI/ScreenTests+Player.swift`).
- **Downloads (iPhone and iPad):** Upgraded Downloads to match Android: pause and resume (with in-memory resume data,
  never persisted to disk), whole-season downloads, waiting/Wi-Fi-only/failed states with retry, quality and auto-delete
  watched settings, iPhone storage breakdown sheet (*By title*, *Delete watched*, *Delete all downloads*), and
  `play(download:fromStart:)` support for restarting downloaded copies offline. Enforces account ownership, viewer/Kids
  re-checks after every async step, and zero stored stream URLs or headers (`ios/Dxbi/Player/Downloads*.swift`,
  `ios/Dxbi/Player/SavedDownload.swift`, `ios/Dxbi/UI/Library/Downloads*.swift`, `ios/Dxbi/Engine/Stremio+Library.swift`).
- **Library tab (iPhone and iPad):** Rebuilt the Library tab to match Android: custom categories (create, rename,
  reorder, delete, *Add N titles to* with Undo), inline search with *Search everywhere* handoff, tri-state filters
  (Films/Series, Downloaded, Not started, In progress, Watched), reversible sorting, grouping by Categories/Status,
  *Show titles* toggle, multi-select picking with long-press range selection, hold menu (*Mark as watched*, *Add to
  category*, *Remove from My List*, *Not interested* with Undo), and loading, empty, offline, and *Couldn't reach your
  addons* states. Kids age caps, hidden titles, and 18+ rules are enforced on live and cached reads
  (`ios/Dxbi/UI/Library/`, `ios/Dxbi/Engine/Stremio+Library.swift`).
- **Profile tab and Settings pages (iPhone and iPad):** Rebuilt the Profile tab and Settings to match the Android phone app's sections, order, names, search, and sheets — reading every setting from what the page sends rather than a separate Swift list. Adds the centered profile header with an expandable inline profile switcher, *Check for updates* (with update badge), sentence-case *Report a problem*, *Support Vera*, searchable language pickers, a live subtitle preview, dependency-aware toggles, and a fail-closed parental PIN gate for Settings and Addons on Kids profiles (`ios/Dxbi/UI/Profiles/`, `ios/Dxbi/UI/Settings/`, `ios/Dxbi/Engine/Stremio+Profiles.swift`).
- **Profile editing, Who's watching?, and Sign in (iPhone and iPad):** Added full *Edit profile* support (name, Stremio, Shows character catalog via `VeraShared`, illustrated with paced retries, colour/emoji, and device photo picture chooser, Kids age levels, parental & Stremio PINs, addon management permission, autoplay, and delete), upgraded *Who's watching?* with Edit mode, hold-to-edit, Kids age/Admin/lock badges, Add profile, and locked-profile recovery, plus Android-parity *Sign in* with password visibility toggle and *Forgot password?* (`ios/Dxbi/UI/Profiles/`, `ios/Dxbi/Engine/Stremio+Profiles.swift`).
- **API keys, sync, encrypted key sync, Share your setup, and Delete my data (iPhone and iPad):** Added the dedicated *AI & API keys* screen, Vera-styled *Sync server* (with HTTPS validation and custom-server session-token warning), *Encrypted API-key sync* (with masked/privacy-sensitive recovery key and local-only expiring copy), *Delete my data* (with post-delete sync refresh), and *Share your setup* v2 (end-to-end encrypted 8-character code and QR code, 6-digit security code verification, explicit owner approval, monotonic update controls, member Disconnect, and zero API-key sharing), all behind fail-closed parental PIN and viewer-session guards (`ios/Dxbi/UI/Settings/`, `ios/Dxbi/UI/Profiles/ProfileView.swift`, `ios/Dxbi/Engine/Stremio+Profiles.swift`).
- **Profiles, settings and sharing hold up better (iPhone and iPad):** An adult alone without a PIN gets to their
  downloads offline again: the start reads `phone.veraProfiles`, as Android does. Switching 18+ clears every kept Home row
  and Search's kept posters. *Show* keeps a key's field editable. A late answer about an old share code no longer changes
  the new one, and the notes on the share screens scroll. A large photo is read small. No answer to a PIN isn't called a
  wrong PIN, and only 4 to 8 digits are sent. *Sync server*, *Encrypted API-key sync*, *Delete my data* and *Addons* have
  *Try again* when they don't load, and a kids profile is locked again when the hidden page restarts
  (`ios/Dxbi/UI/Settings/`, `ios/Dxbi/UI/Profiles/`, `ios/Dxbi/Engine/Stremio+Profiles.swift`).
- **Lumi on iPhone and iPad:** Drew Wick–Porcelain Lumi in SwiftUI from the same model sheet, five sizes, wardrobe
  and physics as Android. Little Lumi now appears on empty screens, Watch party, update and What's new sheets, and
  offline failures, with tap hops, triple-tap star-eye cheers, hold-to-pet, calm Reduce Motion, zero-frame idle sleep,
  and OneLumi keeping one moving Lumi on screen at a time (`ios/Dxbi/UI/Lumi/`, `ios/Dxbi/Engine/Stremio+Lumi.swift`).
- **Launch, Customise Lumi and App logo (iPhone and iPad):** The app opens with Lumi's launch, and *Settings → Look & sound*
  has Android's *Customise Lumi* and *App logo* (13 icons) (`ios/Dxbi/UI/Lumi/`).
- **Video loading screen (iPhone and iPad):** Until a stream's first picture the player shows Android's Cinema backdrop or one
  of Lumi's three stages, with their touch, picked in *Settings → Look & sound → Video loading screen*. The player's controls
  wait for the picture, *Cancel playback* is always there, and Lumi ducks out in the 180 ms the screen takes to fade
  (`PlayerCurtain.swift`).
- **Typed search (iPhone and iPad):** Search now uses the shared search contract (`VeraShared`) with a Top Result card,
  people and genre shortcuts, typo help ("Close to"), live Filter & Sort sheet (minimum rating, decades range slider,
  hide watched, tri-state genres, and Highest/Lowest rated sort), per-viewer recents with Clear/Undo, and offline
  recovery via `ReachFailure`, while keeping legacy addon-row search when the shared engine is not yet bundled
  (`ios/Dxbi/UI/Search`, `ios/Dxbi/Engine/Stremio+Search.swift`). *Addons' AI lists in Search* (Settings → AI & API keys, off
  at first) asks those lists too, as on Android. A title marked not watched comes back in the results and in Browse without a
  new search.
- **Search's first screen and Browse (iPhone and iPad):** Search opens on Browse, Moods, Genres and Studios as on Android, and
  every list opens the same grid: All, Films and Series, a filter sheet (rating, decades, languages, length, watched, not out
  yet, genres to show or hide), an order that turns around, a chip for each choice, names and years under the posters, and
  another list from a tap on the name. See all of a Home row opens it too, on the addon's own list
  (`ios/Dxbi/UI/Search/SearchGridPage.swift`, `SearchHomeView.swift`).
- **Title pages like the Android phone's (iPhone and iPad):** A film or show opens with its white logo, its facts and scores on
  one line each, and My List, Download, Streams and More under Play. Seasons show as posters and open into a list you can
  filter and turn around; an episode has its own menu, also when you hold it. More has Add to category, Allow for kids, Hide
  from lists, Info & Credits and Share. The stream list says when a film is still in theaters, and starts with Vera's pick.
  A title that can't be reached says so and tries again by itself once you're back online. On a Kids profile a title page
  now stays closed until its rating is known, each time it's opened or gone back to. A season some catalogs list as a show of its own opens in its show
  (`ios/Dxbi/UI/Title`, `ios/Dxbi/UI/Streams`).
- **Rate it, and more like it (iPhone and iPad):** Two thumbs come beside Play once you've finished something, and a line
  further down lets you change your answer. Under the cast are its trailers, the collection it's in and More Like This. A
  name or a studio opens a page of its own with who that is and everything of theirs, by type and order. Reviews show each
  source's score, what critics said and what viewers wrote (`ios/Dxbi/UI/Title`).
- **From one title to the next and back (iPhone and iPad):** The poster you tap stays at the top of the page until its own
  picture is there. Going back from another title shows the page as you left it, at once and at the same place, and a swipe
  back you let go of halfway leaves the page on top whole. Holding Back lists the pages you came through
  (`ios/Dxbi/UI/Title`, `ios/Dxbi/Engine/Stremio+Title.swift`).

## 2.38.632

- **Sync server for many more people on the free plan (sync Worker):** Everything an account syncs is now one row of the
  database instead of one row a key, so a save writes one row however many things changed (a day with a film: 1.4 written
  rows instead of 8, three episodes: 3.4 instead of 18, and 2 to 14 rows read instead of 70 to 380). Cloudflare's free plan counts rows, and
  that was the limit reached first. The update moves every account over at once, old apps keep working, and answers
  are the same as before. The last visit is noted once a week instead of once a day; an account is still only cleared after 120
  days without a sync, or up to a week later. A sync server you run yourself needs `npm run deploy`
  (`vera/sync/worker/store.js`, `vera/sync/store.sql`, `tools/profile-sync/migrations/0009_one_row_an_account.sql`,
  `SyncStoreSpec.lean`; the way back is `tools/profile-sync/rollback/0009_rows_again.sql`).
- **Saved downloads reclassified when found adult online (all platforms):** Downloads saved as `"clean"` before genre
  `links` were read are now re-checked online with 18+ off and reclassified to `"adult"` (never back to `"clean"`), so
  they stay refused offline afterward too. On desktop, clean downloads play immediately when offline and cap the online
  re-check at ~4 seconds so slow addons never stall Play (`AdultSafetySpec.lean`, `VeraPlayAnswer.kt`, `Downloads.kt`,
  `dxbi.plugin.js`, `app/src/core/Downloads.ts`, `ios/Dxbi/Player/Downloads.swift`).
- **Share your setup keeps to what the switch says (all platforms):** When a change under "What they get" couldn't be
  sent, the switch went back but the change stayed saved, so the next code could share Home or settings that looked off.
  The switch now stays where you put it, and people you share with get the change at a later sync. Something switched off
  while an update is going out isn't sent with it (`vera/sync/share.js`, `ShareSetupSpec.lean`).
- **A parental PIN counts for the viewer it was given for (phone):** If the viewer changed while the PIN was being
  checked, it could open the next kids profile's Settings, or allow the title there. Now it opens nothing
  (`vera/phone/controls-bridge.js`, `ViewerSafetySpec.lean`).
- **A refused download leaves nothing behind (Windows):** When the app turned down a download of the streaming server
  or FFmpeg (a wrong address, or an error from the site), its empty file could still appear a moment later, after the
  clean-up. It now waits until the file is closed (`app/src/utils/StreamingServer.ts`).
- **18+ titles known only by their genre (all platforms):** With 18+ off, a title whose only mark is its genre (Adult,
  Hentai, Porn, XXX) could still play. Stremio's core hands an addon's `genres` on as `links`, and the check read only
  `genres`. It reads both now, and Vera's own lists use the same rule (`vera/core/adult-safety.js`,
  `AdultSafetySpec.lean`).
- **Home's welcome after a profile switch (Android phone):** Switching from the Profile tab or the tab bar could leave
  Home saying "Welcome" to the profile before, when that screen closed before the switch was through.
- **Leaner sync cron and bounded per-device keys (all platforms & sync Worker):** Stopped the sync Worker's hourly cron
  from scanning the entire `entries` table every hour (backfilling `account_activity` once in `0008_cron_and_prune.sql`
  and guarding the fallback on empty `account_activity`), gated multi-day retention (logs, share links/envelopes/codes,
  idle accounts) to once per UTC day (`03:00Z`) while keeping short-TTL lock/try cleanup hourly, and added cleanup
  indexes without adding any secondary index on `entries`. On save, the Worker now prunes expired (`>65d`) and surplus
  (`>10` per viewer, active-first) `forYouSignals:*` rows and expired (`>90d`) `'null'` tombstones for `statsShare:*` and
  `watchMarks:*` using only the `(account, k)` primary-key range scan before `vera_sync_limit` (never deleting live watch
  stats or marks). Clients also skip creating empty 0-second `statsShare:*` rows and losslessly fold `>60d` other-device
  `watchMarks:*` in two phases (`vera/sync/worker/`, `vera/reco/watch.js`, `vera/stats/legacy.js`,
  `tools/profile-sync/migrations/0008_cron_and_prune.sql`, `vera/proofs/SyncPruneSpec.lean`).
- **Daily static catalog files (all platforms):** Default-audience title details, More Like This neighbors (including
  semantic neighbors), franchise rosters, and top unfiltered Browse pages now read from daily prebuilt static JSON
  shards on Cloudflare Workers Static Assets (`vera-catalog-static`, `tools/catalog-builder/static-assets.mjs`,
  `CatalogStaticSpec.lean`), cutting most catalog traffic off the dynamic Worker and D1 while failing open seamlessly
  if static files are unavailable. Kids, age-capped, 18+, filtered Browse, Moods, search, and For You stay on the live
  Worker as before, and browser cache TTL on cacheable Worker responses rose from 5 minutes to 1 hour.
- **Profile tab and Settings pages (iPhone and iPad):** Rebuilt the Profile tab and Settings to match the Android phone app's sections, order, names, search, and sheets — reading every setting from what the page sends rather than a separate Swift list. Adds the centered profile header with an expandable inline profile switcher, *Check for updates* (with update badge), sentence-case *Report a problem*, *Support Vera*, searchable language pickers, a live subtitle preview, dependency-aware toggles, and a fail-closed parental PIN gate for Settings and Addons on Kids profiles (`ios/Dxbi/UI/Profiles/`, `ios/Dxbi/UI/Settings/`, `ios/Dxbi/Engine/Stremio+Profiles.swift`).
- **Quieter sync (all platforms):** Vera asks the sync server only when it can have something new. On an account's only
  device that is about once a day while the app stays open, and when it is started again after 15 minutes; with a second
  device about, it asks within 15 seconds to 5 minutes of coming back to the front, as often as before while both are in
  use. What playing changes goes up at the pause, the stop or the close, and at most every half hour in between (three
  hours on an only device). In a simulated day with a film, a phone alone went from 196 requests to 3, and one of two
  devices from 197 to 12. A device added to an account may take up to a day, or until Vera is next opened, to be noticed
  by the first one; opening Vera on it brings everything over at once. The sync answer also says whether a setup is shared with you or by you, so
  an app with neither no longer asks about sharing. The big values (For you, watch stats, places) are compressed before they
  are sent and stored that way, about half the size
  (`vera/sync/pace.js`, `vera/sync/pack.js`, `SyncPaceSpec.lean`). Two devices that change the same Home or the same Library
  categories now keep both changes. Older apps keep working. A sync server you run yourself
  needs `npm run deploy` for all of it; with an older one the app still asks less often and sends values as before.
- **Watch progress tagged with the starting viewer (iPhone and iPad):** Playback now captures the starting profile id
  and `playbackId` once at launch, tags play requests with explicit `viewer` and monotonic `nextToken` (requiring an
  outstanding matching request so out-of-order or timed-out handoffs cannot open or take another request's destination),
  tears down open playback on viewer switch or sign-out, parks rejected handoffs without popping prior player history,
  adds page-side Vera viewer guards on queued progress/party/error-log/external-watched calls, and carries `"viewer"` on
  `pendingClose` for WebView-restart recovery (full Core-profile-lag and WebView-termination persistence complete in the
  integrator bridge/Page follow-up; `ios/Dxbi/Player/WatchProgress.swift`, `ios/Dxbi/Engine/Stremio+Play.swift`,
  `ios/Dxbi/Player/Playback.swift`, `vera/proofs/PlaybackProgressSpec.lean`, `ios/Tests/Unit/WatchProgressTests.swift`).
- **Your place stays yours when someone switches profile** — A video's place and watched marks no longer land on the next
  profile while Vera changes over. Marking a season watched stops at a switch.
- **A video that keeps playing keeps its place** — When the next video can't start, the one still playing stays in charge.
  Back on a TV no longer starts an older video.
- **18+ counts when a video starts** — With 18+ off, Vera checks again right before a video, a YouTube trailer or another
  app opens, and says so when it doesn't start one.
- **A stream you picked yourself stays selected** — On Android phone and tablet, Vera opens the stream list again if a stream
  you tapped fails, instead of playing another one.
- **A replacement stream keeps your place** — It goes on where the first one stopped, and at 0:00 after a Restart or when you
  went back to the start. Vera doesn't try another stream while offline.
- **Newer video player on iPhone and iPad:** Upgraded the built-in iOS player (`streamyfin/MPVKit` `1.1.1-av1`) to
  mpv 0.42.0 and FFmpeg 9.1 (LGPL-3.0-or-later), reusing connections across HLS segments, falling back to stereo on
  audio routes whose channel layout mpv cannot use, and verifying HTTPS stream certificates against Mozilla's CA root
  bundle (`ios/Dxbi/Resources/cacert.pem`). Self-signed or incomplete-chain HTTPS servers will no longer play; plain
  `http://` LAN servers (including a local Stremio streaming server on port 11470) are unaffected
  (`ios/Packages/MPVKit/Package.swift`, `ios/Dxbi/Player/MPV.swift`, `ios/Tests/Unit/MPVTests.swift`).
- **mpv and VLC keep the place of whoever opened them (Windows):** When someone switched profile while a video was open in
  another player, its place and watched mark went to the next profile. Vera stops keeping it at a switch now. 18+ and Kids
  are also checked once more right before the other player opens, about whoever Stremio is on at that moment: right after a
  switch to a Kids profile it could still go by the last one. The card with the title goes at a switch, the video opened
  last keeps its place when two are opened quickly, and one still open when a sync joins two copies of a viewer keeps
  saving to the one that stays (`app/src/preload/ui/externalPlayerTracker.ts`, `vera/profiles/stremio.js`,
  `ExternalPlayerSpec.lean`).
- **Filtered streams stay hidden (Windows, TV web):** Picking a filter in the grouped stream list now hides rows that don't
  match instead of letting clean-row styling keep them visible (`dxbi.theme.css`, upstream `dx.bi` `#135`).
- **Android player & image loader updates (Android phone and tablet, TV):** Updated Media3 to `1.9.5` (fixing audio
  timestamp drift across consecutive offloaded transitions while staying on `1.9.x` for Jellyfin's FFmpeg decoder) and
  Coil to `3.1.0` (faster `AsyncImage` with fewer allocations, keeping `compose-bom` `2024.12.01` aligned;
  `tv/app/build.gradle.kts`).
- **Share your setup v2 security overhaul (all platforms & sync Worker):** Replaced plaintext setup sharing with Vaudenay commit-then-reveal end-to-end encrypted (ECDH P-256 + HKDF-SHA256 + AES-GCM) per-link envelopes, client-only 8-character codes (weekly-salted PBKDF2 lookup IDs), 6-digit security code verification (SAS) and explicit owner approval before any setup leaves the device, immutable link scope (`allowHome`/`allowSettings`), monotonic updates (`keep` can only be turned off), member-initiated **Disconnect**, monotonic update revision replay protection, hostname previews, SHA-256 borrowed-addon tracking, strict HTTPS/public-host/manifest addon and settings validation, automatic TV/Desktop share sync, account-switch cleanup, D1 envelope quota triggers and cron TTLs, and full removal of API-key sharing (API keys stay private via **Encrypted API-key sync**). **Migration note:** upgrading the sync server (`0005_share_v2.sql`) stops legacy v1 shares so old borrowed addons are cleaned up on next sync (and purged within 14 days); re-share with a new encrypted v2 code. Proved in `vera/proofs/ShareSetupSpec.lean`.
- **Development (nothing changes in the apps):** Pictures of every screen of the Android phone app, on made-up films, are
  taken again at every change to `main` and kept on the [`screens` branch](https://github.com/Oldales/vera/tree/screens),
  so there is always a current reference for design work (`.github/workflows/android-screens.yml`,
  `tools/android-screens.py`, `tv/app/src/lab`).
- **Watch party, updates and reports (iPhone and iPad):** The watch party sheet now has everything the Android phone's has:
  rejoin your last party, copy or share the code, go back into what the party is watching, and it says when it's
  reconnecting or couldn't load. A new version is offered on a sheet with its size and what's new, and only once nothing
  else is on screen; its button opens the release page. What's new and Report a problem have Vera's look, and a report
  shows all of what it sends before you send it (`ios/Dxbi/UI/Party`, `ios/Dxbi/UI/Notices`).
- **A watch party stays with the viewer who joined it (all platforms):** Choosing another viewer now leaves the party, also
  when it was still being joined, and friends see that person go at once. Before, the next viewer stayed in it under the
  last one's name, and "Rejoin last party" offered them its code. That code, the chat and being its host are now each
  viewer's own; after the update the last party has to be joined once more with its code. Signing out leaves the party
  too (`dxbi.plugin.js`, section 7 of `vera/proofs/PartySpec.lean`, `vera/test/platform/party-viewer.test.mjs`).
- **Watch party, rejoining:** On the TV, "Rejoin" now goes back into the last party; it did nothing before. On iPhone and
  iPad, Join says at once when no stream is found, instead of after 40 seconds, and two videos with the same title are
  told apart (`dxbi.plugin.js`, `vera/tv2/extras/party-stats.js`, `ios/Dxbi/Engine/Stremio+Party.swift`).
- **Lumi on iPhone and iPad:** Drew Wick–Porcelain Lumi in SwiftUI from the same model sheet, five sizes, wardrobe
  and physics as Android. Little Lumi now appears on empty screens, Watch party, update and What's new sheets, and
  offline failures, with tap hops, triple-tap star-eye cheers, hold-to-pet, calm Reduce Motion, zero-frame idle sleep,
  and OneLumi keeping one moving Lumi on screen at a time (`ios/Dxbi/UI/Lumi/`, `ios/Dxbi/Engine/Stremio+Lumi.swift`).
- **Vera's own look (iPhone and iPad):** The app now has Vera's colours, type, buttons, cards and sheets, as on the Android
  phone. The tabs are Home, Search, Library and Profile, with your picture on it; Discover is now **Browse** in Search. For
  development, each part of the app has its own files (`ios/Dxbi/UI/Base`, `ios/README.md`).
- **Development (nothing changes in the apps):** The iPhone app has the Android app's own rules and lookups in it now (search
  order, series merge, More Like This, reviews and the rest), for its next screens to use. The Kotlin files it takes have
  nothing of Android in them any more (`tv/engine-ios/files.txt`), `tv/engine-ios` builds them for the iPhone and runs their
  Android tests there on every pull request, and the screens ask through `ios/Dxbi/Shared` (`ios/README.md`).
- **Lighter servers (all platforms):** Opening a title page no longer makes the catalog server read every film or show to
  find others with the same name; it now reads a few rows, and answers sooner. Apps in a browser window keep "not in the
  catalog" for 6 hours. The sync server does the same work in fewer steps, about a third less processing per sync in a local
  test. What the apps get stays the same (`tools/catalog-worker/README.md`). It also adds up an account's size once a save instead of several times for every item: saving one
  item reads 285 rows instead of 619 on an account with 138 of them, and 19 instead of 87 on one with 5
  (`SyncQuotaSpec.lean`). A sync server you run yourself needs `npm run deploy` for it.
- **Development (nothing changes in the apps):** Pull requests that touch the iPhone app now build it on a Mac, run its first
  tests and take pictures of every screen on two iPhones and an iPad (`.github/workflows/ios.yml`, `ios/Tests`,
  `tools/ios-check.py`).
- **Pick the quality for the TV (Android phone and tablet):** With a TV connected, Play now asks for a quality: 4K, 1080p or
  720p, each with the size of what would play and Vera's own pick marked. Vera takes the best stream in it that keeps your
  language, checks its link and sends your subtitles along. A stand-in is looked for in the same quality first, and the next
  episode stays in it. Tick **Choose the stream myself** under them and a tap opens the stream list in that quality instead,
  with Vera's pick on top; each Play starts without the tick (`CastChooser.kt`, `castQualityPick` in `PickerSpec.lean`,
  `Chooser` in `CastSessionSpec.lean`).
- **Signs look like signs (Android phone and tablet, TV):** Anime subtitles that translate text in the picture (a name on
  a door, a chart) now show it in the size and colours the subtitle file gives it, on its spot, instead of as large as
  the dialogue. What people say moves off a sign it would have covered. Your own subtitle size and colours still
  apply to the dialogue. Signs that move (a scrolling chart, credits, a ticker) move with the picture, and words the
  file hides no longer show. They stay on their place in the picture when paused, and also show right after a jump into
  a scene full of them (`VeraSubtitleLayer.kt`, `VeraFrameClock.kt`, `SubtitleSignSpec.lean`, `SubtitleReadSpec.lean`).
- **Signs exactly as they were made (Android phone and tablet, TV):** Signs are now drawn by libass, as in mpv and VLC, so
  they come in the file's own fonts, tilted, faded, blurred and cut as their maker meant, and the shapes some fan releases
  draw over the Japanese text show too. Each is drawn for its frame of the video, a frame ahead. Official subtitles
  often put an outline far too thick around small signs: that is now a thin, soft edge (`VeraSignStage.kt`, `VeraMkv.kt`,
  `SubtitleStageSpec.lean`). With Fill or zoom, signs stay on their place in the picture. Android 7, and a device that
  can't start libass, draw signs as described above, with the thinner edge.
- **A new look for what people say (Android phone and tablet, TV):** Subtitles are in Inter, with a hairline edge and a soft
  shade in place of the thick outline, both in step with the text's size. The colours, the size and Bold are still yours to
  choose, and no outline is still none (`VeraSubtitleEdge.kt`).
- **Subtitles come back when you turn them on again (Android phone and tablet, TV):** Turned off and on, or changed to another
  language in the same video file, subtitles could stay away for up to a minute and a half. They now show at once, also the
  line being said, and the video doesn't stop for it (`VeraOwnText.kt`, `VeraTextTracks.kt`, `SubtitleKeptSpec.lean`).
- **Subtitles keep the language you picked (Android phone and tablet, TV):** Turned off and on, they come back in the same
  language, also in the next video, and no longer in your first one (`PlayerTrackController.kt`, `SubtitleAutoSpec.lean`).
- **Two people talking, with long lines (Android phone and tablet, TV):** When the lower line had wrapped and ended first,
  the one above it dropped down. It now stays where it is (`VeraSubtitleStack.kt`).

## 2.38.631

- **Vera's own cast screen (Android phone and tablet):** Casting now has a screen of its own in place of Google's: the
  picture, a seek bar cut where the intro and the credits are, when it ends, the TV's volume, and Subtitles, Audio,
  Streams and More under it. It says what it is waiting for and offers a way on when a stream fails: try it again, or pick
  another. In a watch party the speed stays normal. Back folds it into a small bar over the tabs and the TV plays on;
  the bar, the cast button and the notification open it again
  (`phone/ui/cast/`, `CastRulesTest`).
- **What plays on the TV, before you cast (Android phone and tablet):** With a TV connected, Play first asks
  whether to **Let Vera decide** or **Choose a stream**. The list has the best one for the TV on top, how each one's sound will
  play, and which ones only the phone can play. **Play on phone** is one tap away in it, and
  Vera then asks which subtitles to send along. When Vera decides, the subtitles you'd have on the phone go along by themselves, and
  slow ones are waited for a moment (`CastChooser.kt`, `CastSessionSpec.lean`).
- **Every subtitle works on the TV (Android phone and tablet):** The phone now reads SRT, ASS, TTML and WebVTT subtitles and
  hands them to the TV in the one form it understands, so an addon's own server can't keep them out any more. Their
  timing, size and height change from the phone while the video plays, and what you pick goes on in the next episode
  (`CastSubtitleServer.kt`, `CastSubtitleConverter.kt`). Subtitles inside the video file itself don't show on a TV.
- **The TV plays on by itself (Android phone and tablet):** The next episode starts on the TV when you have that on, a
  stream that fails is replaced by the next best one, and another stream or another sound starts from the same moment.
  You no longer have to go back to the title page (`CastLooking.kt`, `CastSessionSpec.lean`).
- **From the phone to the TV and back (Android phone and tablet):** Cast from the player and it goes on where you were,
  with your subtitles and sound. **Watch on phone** brings it back the same way, and disconnects the TV.
- **A cast survives closing Vera (Android phone and tablet):** Open Vera again and its controls come back, and your place
  is saved. A video that needs the phone, for its sound or its subtitles, still needs Vera to stay open or in the
  background. After a short Wi-Fi drop Vera connects again by itself (`CastKept.kt`). There is one notification now,
  Vera's own, with Play/Pause and Stop.
- **Your audio language on the TV (Android phone and tablet):** A TV starts a file's own first sound. A cast now follows
  the audio settings as the phone's player does, **Original Japanese & Korean audio** too: when the file has your language
  and the TV would start another, that sound goes through the phone (`theirLanguage` in `CastRelaySpec.lean`).
- **Films and shows from Japan needn't be animated (all platforms):** With **Original Japanese & Korean audio** on, a
  stream in Japanese now counts as one in your language for these too when Vera picks, as it did for anime.
- **Surround AAC on the TV (Android phone and tablet):** A TV can stay silent for AAC in surround too, so it now goes
  through the phone and comes out in stereo, as Dolby and DTS already did (`CastRelay.kt`, `CastRelaySpec.lean`).
- **Subtitles no longer written over each other (Android phone and tablet, TV):** when two people talk at once, both
  lines were drawn on the same spot. They now go one above the other, and each stays
  where it is until it ends. A sign's glow and shadow, which come as copies of its words, are drawn once
  (`VeraSubtitleStack.kt`, `SubtitleStackSpec.lean`).
- **Hold Back to return to where you started (Android phone and tablet):** titles opened from other titles stack up, and
  Back took one tap for each. Holding a title page's Back arrow now goes straight to the screen the first title was
  opened from (Home, your search results, Library), where you left it. A tap still goes back one title. Vera says so
  once, on the third title deep, and TalkBack offers it on the arrow. Android's own Back still goes one page
  at a time (`VeraHoldBack.kt`, `HoldBackSpec.lean`).
- **Native TV app, step 2: Home, Search and Settings (Vera TV Beta only).** Discover, Library, title pages and the player
  are still empty pages, so this app can't play anything yet. Released TV apps are unchanged.
  - **Home:** the billboard, Continue watching, Airing this week, Moods, My List and your rows in your order. A poster
    widens into its picture when the ring rests on it. Hold OK for the menu; taking a title away can be undone
    (`TvHomeSpec.lean`).
  - **Search:** a keyboard for the remote, and a normal one works too. Results come while you type, in the phone's order,
    with the best match on top. Without internet it says so after 15 s and tries again by itself (`TvSearchSpec.lean`).
  - **Settings:** the phone's settings that do something on a TV. Home rows are hidden with OK, and moved by holding OK.
    Keys, addon links and anything else that has to be typed is done on the phone. The avatar menu is complete, with
    updates and signing out (`TvSettingsSpec.lean`).

## 2.38.630

- **Delete my data (all devices):** Deletes everything the sync server stores for the Stremio account in one transaction
  (`POST /delete`) and turns Cloud sync off on that device. Uploads already on their way finish first, so nothing lands
  after the delete. Once the server has deleted, the addons and API keys of a setup shared by someone else come off too.
  If the server refuses, nothing changes and Cloud sync comes back on. If no answer comes, Cloud sync stays off. The sync
  Worker has to be redeployed first. Only the account's main Stremio profile can use it (`DeleteDataSpec.lean`).
- **Title pages fill in sooner (Android phone and tablet):** the title no longer waits for the big picture: it comes in as
  the poster finishes growing, about half a second to a second earlier when the page wasn't loaded ahead. The title under
  your finger starts loading at once, where it could wait for the posters around it (`PrefetchQueueSpec.lean`). On Wi-Fi
  the page's likeliest picture downloads while Vera checks that it isn't the poster you tapped, and the page uses what
  the tap already started loading (`VeraPrefetchQueue.kt`, `VeraHeroImage.kt`, `TitleFlightSpec.lean`).
- **Screens fade with *Remove animations* on (Android phone and tablet):** switching tabs, opening a screen or a Settings
  section, and Back used to jump. They now fade into each other in 0.12 s, with nothing moving, and Settings no longer
  shows two pages on top of each other for a moment (`VeraCalmFade.kt`, `CalmFadeSpec.lean`). Needs Android 10 or later;
  with the phone on its side, going between a tab and another screen still jumps.
- **Player controls keep the app's timings (Android phone and tablet):** the controls, cards, spinner and menu ticks took
  their own times to come and go; they now use the app's, 50 ms apart at most.
- **Posters open into their title page (Android phone and tablet):** the poster you tap grows into the title page, and
  Back shrinks the page into the same poster. Swipe down from the top of a title page to leave it: the page follows your
  finger, and can be caught and pushed back while it's leaving. Android's back swipe moves the page the same way. Works
  from Home, Search, Library, Stats and More Like This. With *Remove animations* on it only fades, and with the phone on
  its side pages open as before (`TitleFlight.kt`, `VeraTitlePage.kt`, `TitleFlightSpec.lean`). Home's Series, Films and
  Browse chips no longer flash when you come back to a scrolled Home.
- **A profile with a PIN asks for it again (Android phone and tablet):** When Android closed Vera in the background, it
  could come back inside a profile with a PIN without asking for it. It now shows **Who's watching?** first. A profile
  without a PIN still comes back where you left it (`ViewerSafetySpec.lean`).
- **Home's billboard rests when you can't see it (Android phone and tablet):** With Vera in the background on Home, the
  big card at the top went on turning, and with **Don't rotate** on it still woke every 5 seconds to look at the
  setting. It now turns only while Home is on screen, has no timer when there is nothing to turn to, and follows a
  change to **Billboard rotation** at once (`BillboardTurnSpec.lean`).
- **Problem log (nothing changes in the apps):** a title Vera's catalog doesn't have no longer counts as a failed
  request.
- **Sound when casting, for every file (Android phone and tablet):** A video whose sound the TV may not play (Dolby, DTS,
  TrueHD) is now cast through the phone, which leaves the picture as it is and turns the sound into stereo AAC on the way
  (`CastRelay.kt`, `CastRelaySpec.lean`). It starts, skips and subtitles as before. The phone has to stay on the same
  Wi-Fi, and says it's busy in a notification. A video that can't be served like this, or that the TV can't get from the
  phone, is cast straight from its link as before (`CastLoadSpec.lean`), and Vera says its sound may not play.
- **Playing the next episode keeps your place (Android phone and tablet), and the first press on Play works (TV):**
  Stremio's page changes pages a moment late, and could put the title page back over a player that had just opened. The
  next episode's place was then never saved, so the title went back to the start of the one before; on TV the first press
  on Play could do nothing, and Back had to be pressed several times after watching. A page change that comes too late is
  now dropped (`vera/bridge/page-history.js`, `PageHistorySpec.lean`).
- **Lumi feels alive on the loading screens (Android phone and tablet):** in Lumi flare, Lumi leans into the coming
  light, holds its breath and starts at the burst, the light falls on its body, and the star lands with weight and
  bounces once. On all three Lumi screens the body is soft under your finger: press it, pull it, or hold still to pet it
  (quick strokes make it giggle). The star sways, and a tap throws it for a spin. After a long wait Lumi yawns and nods
  off until you touch it (not in Lumi spiral, whose star never stops). When the video is ready Lumi ducks out of the way
  in the same 180 ms the screen always took to fade (`LumiTouch.kt`, `LumiStagePlay.kt`, `LumiTouchSpec.lean`).
- **Lumi moves less in one block (Android phone and tablet):** on the loading screens the star's landing travels through
  Lumi from the tuft to the cheeks, and in Lumi and Lumi spiral it no longer lands like a feather. The tuft trails and
  settles, the eyes move before the face, and Lumi always breathes a little. In Lumi spiral the star's loops change
  direction and size (`LumiLife.kt`, `LumiLifeSpec.lean`).
- **Little Lumi has more to do (Android phone and tablet):** on Home and empty pages it looks around for a reason, never
  the same way twice in a row. While something loads it keeps its star up, and when something went wrong it sighs. It gives
  as soon as your finger lands, and its tuft and star follow a moment later (`LumiMarkLife.kt`, `LumiMarkSpec.lean`).
  A second tap in the middle of a hop no longer makes it snap to another shape.
- **Vera's launch animation is shorter (Android phone and tablet):** 1.9 seconds instead of 2.3. Lumi's hop keeps its time,
  only the star's flight is quicker, and Lumi follows it with its eyes first.
- **Lumi spiral:** playing it again no longer whirls the star through Lumi's face.
- **Lumi's angry and sad faces follow the character guide (Android phone and tablet):** poke Lumi on a loading
  screen and the lids now cut across the eyes, with the guide's small mouths, instead of the first set's eyebrow
  lines, and no tears. All three Lumi loading screens share them, and they ease in and out on the guide's times
  (`LumiMoodFace.kt`, `LumiMoodSpec.lean`).
- **Lumi's happy face and blink follow the character guide too (Android phone and tablet):** on the loading screens the
  happy eyes now ease shut and open instead of snapping, each mood turns straight into the next, and blinks close fast
  and open slower. The hearts, anger mark, steam and gloom lines are gone: the face says it alone.
  Touching Lumi during the Peek or Flare entrance no longer shifts the whole face in one frame.
- **Triple-tap cheer:** Lumi comes down from it upright, without the tilt that could follow straight after.
- **The first title page opens sooner (Android phone and tablet):** the first title opened from a poster or Search after
  starting Vera waited for Google Cast to start. Cast now starts once the page is up, mostly in the background, and its
  button fades in when it's ready: about 0.17 s from tap to page instead of 0.35 s on the test emulator
  (`CastStartSpec.lean`). Titles opened after that were already quick, and stay so.
- **Development (nothing changes in the apps):** `tools/phone-check.py` checks many titles on the phone emulator in one
  app start, Kotlin gets 4 GB when building, and the security tests run on Windows.
- **Native TV app, step 1 (Vera TV Beta only):** The TV's own start, **Sign in** and **Who's watching?** screens, with
  the top bar, the avatar menu, dialogs and messages every later screen uses. Sign in by pointing a phone's camera at a
  code, or type an email and password with the remote or a keyboard. PINs are typed on the TV; adding and editing
  profiles is done on a phone. The selection ring is Vera's own (`TvNavSpec.lean`), so it can't be lost when something on
  the screen changes. Home, Search, Discover and Library are still empty pages. Released TV apps are unchanged.

## 2.38.629

- **Sound when casting (Android phone and tablet):** A TV can show a video and stay silent when it can't decode the
  file's sound. While a TV is connected, Play now leaves DTS and TrueHD for last and, at the same resolution, prefers
  AAC to Dolby (`PickerSpec.lean`, point 12). The stream list marks the sources that may be silent there, and starting
  one says to pick a source with AAC. Files whose name doesn't say what sound they have can't be told apart.

## 2.38.628

- **Subtitles no longer keep a cast from starting (Android phone and tablet):** A Cast device refuses a video with
  subtitles attached when the video's host doesn't allow it (no CORS headers). Vera now sends subtitles only when one is
  on, and tries once more without them if the video doesn't start (`CastLoadSpec.lean`). A load the device refuses
  outright now ends the cast with a message instead of leaving Vera waiting, and failed casts are in the problem log.
- **Cast controls (Android phone and tablet):** Google's controls open once the TV has the video and close when the cast
  is over, a lost connection included.

## 2.38.627

- **Casting no longer crashes (Android phone and tablet):** Vera closed as soon as it connected to a Chromecast or
  Google TV, before the video started. It opened Google's cast controls by a class Android can't create; Vera now has
  its own (`CastControls` in `Cast.kt`), and `ManifestScreensTest` checks every screen in the manifest can be opened.

## 2.38.626

- **Faster after the first time (Android phone and tablet):**
  - Home opens with every row it had last time, posters already drawn, then updates quietly. A row on screen never moves
    or changes under your finger: new rows, Airing This Week and a new order wait until that part is off screen
    (`HomeQuietSpec.lean`). Only Continue Watching and the billboard always show their newest. Pull to refresh doesn't
    wait: everything new shows as soon as it arrives.
  - A title you opened before shows its saved details while newer ones load. Its name shows in plain words before
    the logo only when the logo takes longer than 0.3 seconds. It keeps the same logo whichever card you open it from.
    (If a white logo is slow to arrive on the first visit, you get it from the second.) The wait before a title page
    opens is not clearly shorter.
  - Streams you just looked up are kept for 10 minutes (up to an hour when the addon allows it). The first title in Continue Watching, and one you press, are
    looked up a moment early. Nothing is downloaded or played early, and early lookups stay far below the addons'
    limits: at most 4 a minute and 20 an hour per addon server, none for a while after it says "too many requests"
    (`AheadBudgetSpec.lean`).
  - Getting things ready early is full on Wi-Fi, light on mobile data and off in battery saver.
  - The hidden Stremio page is no longer drawn behind the app.
- **Better pictures (Android phone and tablet):** Posters use full colour, wide-screen phones get a sharper TMDB poster,
  and up to 500 MB of pictures are kept on the device (was 200 MB).
- **White titles instead of a glow (Android phone and tablet):** A dark logo on a title page no longer gets a white glow
  behind it. Vera shows the title's own white logo when TMDB has one (needs a TMDB key). Otherwise a plain dark logo is
  painted white, one with letters in a second colour stays as it is (the red **Into the Spider-Verse**), and a solid dark
  box gives way to the title in white words. Logos you can already read keep their colours (`TitleLogoSpec.lean`).
- **Native TV app, step 0 (TV, nothing visible yet):** The phone's engine, networking, models and theme now sit in shared
  code that the TV app builds too, behind `BuildConfig.NATIVE_TV`: on in Vera TV Beta, off in released TV apps. With it on,
  the TV shows one native test screen. The phone app and the released TV app work as before.
- **Accent colour in Settings (Android phone and tablet):** Consolidated accent colour selection into **Settings → Look & sound → Accent colour** (removing the duplicate picker from **Edit profile**), fixed the save call that reverted Settings' pick back to the profile's previous colour, and added a matching colour swatch next to each accent option.

## 2.38.625

- **Remote fixes (TV):**
  - Stremio's news pop-up no longer takes the selection from **Who's watching?** and Vera's own windows, which left the
    remote dead until the app was restarted.
  - Home selects the billboard's **Play** when it opens, and Back from a title returns to the same poster, or the nearest
    one if the row changed. Another viewer always starts at the top. OK held from the page before no longer presses Play
    (`TvHomeFocusSpec.lean`).
  - A row hidden in **Customise Home**, or by **Video rows only**, now leaves Home. It used to stay on TV. The other rows
    keep their TV order.
  - The avatar menu opens in front of Search, Discover and Library with its first option selected, and closes back to the
    avatar.
  - In Settings, Left goes from any option to the open section, and Right returns to that option.
  - Closing a pop-up returns to the button it was opened from.
- **Signed-out Library (TV):** Stremio's own page no longer shows through. One message and a **Log in** button replace it.
- **Poster colour fades all the way down Search (Android phone and tablet):** With **Poster colour** on **On every
  screen**, the colour no longer stops in a hard line at the first mood when you scroll.

## 2.38.624

- **Security hardening pass (all platforms, Sync & Catalog Workers):** Closed plugin DOM-XSS/CSS-injection sinks and hardened Watch Party replay/state/peer limits, TV2 cross-profile/account state isolation, and case-insensitive AniList kids filters. Added salted PBKDF2 parental PIN hashing (100k iterations, reading legacy hashes while keeping new/changed PINs PBKDF2) with persisted clock-clamped lockout, gated profile creation, `maxAge` switches, Watch Party follow, and Kids/locked routes across Android, iOS, TV, and Windows (`ViewerSafetySpec.lean`). Enforced server-side Share your setup consent (blocking unilateral one-time → ongoing promotion), member disconnect/leave, AI billing exclusions, loopback/SSRF filtering, per-owner key-history isolation, sync 500-row/overhead quotas, catalog query-plan index fixes, and per-IP daily Mood embedding caps. Hardened Android WebView origin/POST checks, 3-tier stream header scoping, download downgrade/SSRF guards, `TorrentEngine` auth/path/bounds, Keystore secret encryption, Desktop mpv/service/download/UNC isolation, and iOS Keychain migration, header/redirect guards, and fail-closed Kids UI.
- **AI & API keys (Android phone and tablet):** Settings has one page for every key, encrypted key sync and the AI
  switches. Each key's row says whether it's added and what it's for. A new **Profile** page holds **Who's watching?**
  and **Include adult (18+)**, so **Home** only has what changes Home. **Forget learned speeds** and **Forget failed
  stream kinds** are at the bottom of **Streams**, and the rating buttons are under **Reviews & ratings**.
- **Clear asks first (Android phone and tablet):** Clearing a key, the AI model or your stream words asks before it
  happens.
- **Plainer setting names (all platforms):** **Highest quality to pick** is now **Maximum quality**, **Target resolution**
  is **Preferred quality**, **For you: similar taste** is **Match my taste**, and **More Like This: similar story** is
  **Similar stories in More Like This**. The keys are just **TMDB key**, **TVDB key**, **MDBList key** and **OpenRouter
  key**. Your choices stay as they were.
- **Keys are hidden while you type (TV, iPhone and iPad):** They show as dots until you press **Show** or the eye.
- **Typed settings are kept (iPhone and iPad):** A key or word is saved when you leave its box, not only on Return.
  **Trailer delay** is gone from the list, since trailers don't play there.
- **Saved (Windows):** A typed setting says **Saved** under its box.
- **Subtitles only for foreign audio (all platforms):** **Subtitles when a video starts** is now the same setting on every
  device: **Only for foreign audio** (the default), **Always** or **Off**. Foreign audio is any language other than your
  subtitle language in Stremio's settings. Switching the audio during a video works the subtitles out again, unless you
  already picked some yourself. A default subtitle track in the file no longer turns itself on over audio in your language.
  Phones and iPhones used to start subtitles every time, TV and Windows never did, so an untouched setting changes on both.
  Downloads follow it too. A phone with **Start subtitles automatically** off stays **Off** (`SubtitleAutoSpec.lean`).
- **Original audio finds the country again (all platforms except Windows):** Japanese and Korean titles start in their own
  audio when TMDB can't be asked for the language: the title's country is looked up instead of being lost on the way.
- **What's new after an update (all platforms):** The first time you open a new version, Vera shows what changed on that
  device, once. The notes come with the app, so it works offline. A fresh install stays quiet (`WhatsNewSpec.lean`).
- **Bullets in the update prompt (Windows):** The list of changes shows its bullets again.
- **Save buttons look right (Android phone and tablet):** The Save button in a settings sheet, like the one for an API key,
  shows its colour as soon as it can be tapped, and dims only while it can't.
- **One Lumi at a time (Android phone and tablet):** When a second Lumi appears (Watch party, "Couldn't reach your
  addons", the update sheet), the earlier one fades out and comes back when the newer one goes. The Home header keeps
  Lumi's star, so the greeting doesn't move (`OneLumiSpec.lean`).
- **Lumi colours, eyes and smiles (Android phone and tablet):** Replaced the first Lumi options with the character guide's.
  Bodies are now Porcelain, Pink, Peach, Honey, Sage, Mint, Sky, Periwinkle and Charcoal; star colours are Tungsten,
  Coral, Rose, Tangerine, Lemon and Blue. The Cat smile uses the Catnap mouth, and Cozy eyes, Soft bean and Tiny were redrawn to match.
  New Smug eyes bring back the flat, heavy lid of the first Cozy. The Flame tab is now called Star. Starry, Button and
  Sparkle eyes and the Adventure smile are gone. Saved looks open with the closest option left.

## 2.38.623

- **Android update reliability & post-update handoff (phone and tablet):** Fixed the automatic update cooldown timestamp bug (and shortened Vera Beta cold-start checks to 2 minutes, warm resumes to 5 minutes, with paginated beta release scanning), added a persistent update indicator dot on the **Profile** tab and **Update** badge on **Check for updates**, prevented the update sheet from colliding with **Who's watching?**, and added post-update notification/relaunch handoff (requesting notification permission once when updating on Android 13+) plus a one-shot `"Updated to Vera …"` confirmation and APK cache cleanup on first launch after updating.
- **Support Vera (Android phone and tablet, GitHub):** Moved **Support Vera** (`https://ko-fi.com/oldales`) out of **Settings** to a centered outlined button with a mini Lumi at the bottom of **Profile** (a kids profile still needs the parental PIN), alongside `.github/FUNDING.yml` (GitHub's **Sponsor** button) and the README's Ko-fi badge and section.
- **Lumi accessories (Android phone and tablet):** Removed the first Sprout, Cat ears, Ribbon, Glasses and Halo. Saved looks
  open with the newer piece instead: Seedling, Catnap, Matinée and Bookworm. Halo has no replacement, so those looks show
  Lumi's star again. The 16 accessories left all match the character guide.
- **Faster title pages (all platforms):** More Like This no longer waits for the AI order: the row shows as soon as it is
  built, and the AI order is worked out in the background and used the next time the title opens, so the row never
  reshuffles while you look at it. IMDb id lookups run 8 at a time instead of 3 (since REV 187 a page can need 30 or more),
  and complete answers are saved on the device for a week (the last 40 titles), so opening a title again is instant even
  after a restart. (Needs a TMDB key. The phone's native fallback, used while the engine is still starting or with both
  AI ranking and similar-story picks off, keeps its finished answers only while the app runs.) Each viewer's own rules still run on every open (`MoreLikeCacheSpec.lean`).
- **Trailers first (Android phone and tablet):** Trailers & Extras load on their own and no longer wait for More Like This
  and the Collection shelf.
- **Luminous Lumi icon option (Android phone and tablet):** Restored the original Lumi-in-the-beam icon (`@mipmap/ic_luminous_lumi`) as **Luminous Lumi** before **Lumi** under **Settings → Look & sound → App logo**, alongside the ticket and roll colour pairs.
- **Custom mood 18+ (Android phone and tablet):** A custom mood's **Fine-tune** now has only that mood's own **Adult (18+) only** switch. The profile-wide **Include adult (18+)** switch is no longer repeated there; it stays under **Settings → Home → This profile**. A saved mood switch is kept, but paused, while the profile has 18+ off.
- **Home and poster spacing (Android phone and tablet):** The Home billboard is a little taller (`0.77`, was `0.80`) and sits `16dp` above Continue Watching (was `32dp`). Posters sit `8dp` apart (was `12dp`), so each one is slightly larger.

## 2.38.622

- **Shared branding refresh (all platforms):** Replaced the legacy 3D red ticket assets across Windows (`.png`, `.ico`, `.icns`, Discord Rich Presence), iOS (`AppIcon`), and Android (`@mipmap/ic_launcher` adaptive, monochrome, and legacy icons) with a native-rendered Cinema Amber (`#E5A93C`) cardstock ticket on Neutral Film Charcoal (`#09090B`), and removed the stale legacy Android mipmap foreground/monochrome PNGs.
- **Lumi icon option (Android phone and tablet):** Moved Lumi into **Settings → Look & sound → App logo** as a selectable option using the current Wick–Porcelain Lumi v10 artwork (`@mipmap/ic_lumi`), keeping all ten single-ticket and connected-roll colour pairs and existing launcher aliases intact across upgrades.
- **TV launcher banner:** Redrew the Android TV / Fire TV `banner.png` (`320×180`) with Wick–Porcelain Lumi and the `Vera.` wordmark in Bricolage Grotesque Bold on `#09090B` (and fixed the `brand-preview.yml` name-check regex).

## 2.38.621

- **In-app update sheet (Android phone):** Replaced the stock update `AlertDialog` with a Vera darkroom bottom sheet
  showing Lumi, a version badge, parsed GitHub release notes, inline download/verification progress, and skip/retry
  controls; updated the update prompt title to `"Update available"` across platforms.
- **Per-device release notes:** Release notes in `vera/notes/<version>.md` now open each GitHub release with
  device-grouped `## What's new` bullets (without the `forked from` header), and Android, Windows, and iOS update
  prompts show only changes for that device.
- **Safer Android updates (phone and TV):** The updater only opens Vera's own GitHub release addresses, redirects
  included, and a download that is damaged, untrusted or not Vera is no longer fetched three times before it stops.

## 2.38.620

- **Desktop security hardening & SLSA provenance:** Enabled Chromium's renderer sandbox (`sandbox: true`, `nodeIntegration: false`) and Same-Origin Policy (`webSecurity: true`) on both the main desktop window and MiniPlayer, moved preload filesystem and Node operations behind origin- and frame-checked main-process IPC handlers, enforced a Content-Security-Policy with targeted CORS for the local streaming server and Stremio addons, hardened the portable updater to resolve and SHA-256-verify releases in an app-private directory before launch, and added SLSA build provenance attestations (`actions/attest-build-provenance`) to release artifacts.

## 2.38.619

- Android phones and tablets can now preview and choose a home screen icon under **Settings → Look & sound → App logo**.
  Keep Lumi or choose one of ten paper ticket designs. The launcher may take a moment to show the change.

## 2.38.618

- Choose from five Lumi sizes and 21 accessories on Android phones and tablets. Glasses work with every look.
  The picker shows which piece will be replaced when a hat and ears or wings overlap. Existing looks keep their
  colours, face and accessories at the default size.
- Little Lumi now wears your look. Tap for a hop, hold to pet, or tap three times for a spinning star and sparks.
  Calm keeps Lumi still.

## 2.38.617

- **Android phone tab bar & title page:** Polished the floating tab bar's quick-switch profile capsule (`VeraBar.kt`) with concentric optical glass lens geometry, independent specular rims, font-scale support, and a closing touch shield; fixed a `Crossfade` crash when opening titles from a Collection shelf and preserved native director/cast credits when core metadata omits them (`DetailsResumeController.kt`, `VeraFilmPage.kt`).
- **Security hardening:** Hardened desktop Electron IPC (`launchExternalPlayer`, `mpv-command`/`mpv-set-prop` allowlists, template HTML escaping, path traversal containment, installer SHA-256 verification, download SSRF guards), Android/iOS external URL scheme allowlists, HTTPS WebView origin checks, APK updater SHA-256 + signing-cert checks, E2EE downgrade protection across all 4 credential keys, Watch Party replay/validation guards, fail-closed adult metadata stub checks (`AdultSafetySpec.lean`), and SHA-pinned CI workflows.

## 2.38.616 — First public release

The first public release of Vera, an unofficial GPL-3.0 fork of dx.bi for Stremio. Vera bundles no media and no stream
scrapers; it plays through the Stremio addons on your account.

- **Apps** for Android phone and tablet, Android TV / Google TV / Fire TV, Windows and iPhone / iPad, each with a
  `SHA256SUMS.txt` on the release page.
- **Just press Play:** a stream picker that weighs language, exact episode, device decode support, bitrate cap and
  quality preferences, and skips dead links and trailers.
- **Safety:** adult and VR releases filtered before ranking; 18+ is opt-in per profile, never for Kids, and any title
  that can't be checked doesn't play while it's off.
- **Subtitles, Play Next and skipping:** subtitles start in your language, next episodes are ready before you reach
  them, and intros and credits can be skipped.
- **Search, Moods and For you:** typo-tolerant search, built-in and custom Moods, franchise shelves, More Like This and
  per-profile recommendations, with optional TMDB, MDBList and OpenRouter keys.
- **Profiles:** isolated viewers with Kids limits and PIN locks, kept in step across devices.
- **Sync you control:** Cloud sync can be turned off, pointed at your own Cloudflare Worker
  (`tools/profile-sync/`), or left on the public server. API keys sync only when you turn on encrypted key sync.
  See [PRIVACY.md](PRIVACY.md).
- **Watch party** and **Share your setup** (one-time codes for addons, Home and settings).
