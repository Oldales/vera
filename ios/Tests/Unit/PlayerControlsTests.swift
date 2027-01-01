import Observation
import XCTest
@testable import Dxbi

/**
 * Unit tests for PR 3 player controls, gestures, Watch Party speed lock, sleep timer,
 * subtitle ranking/timing/scaling, sound modes, skipping, Up Next, picture zoom, quality options,
 * stream info formatting, overlay mutual exclusion, and per-profile player preferences
 * (`PlayerControlsModel.swift` & `vera/proofs/PlayerControlsSpec.lean`).
 */
final class PlayerControlsTests: XCTestCase {

    // MARK: - Watch Party speed lock (`PlayerControlsSpec` Section 1)

    func testWatchPartySpeedLockForcesNormalAndRestoresSavedSpeed() {
        var lock = PlayerControlsModel.SpeedLock(inParty: false, savedSpeed: 1.5)
        XCTAssertEqual(lock.activeSpeed, 1.5)
        XCTAssertEqual(lock.savedSpeed, 1.5)

        // Joining a party forces 1.0x while preserving 1.5x saved speed.
        XCTAssertEqual(lock.setParty(true), 1.0)
        XCTAssertEqual(lock.activeSpeed, 1.0)
        XCTAssertEqual(lock.savedSpeed, 1.5)

        // Picking or holding speed inside a party is rejected and leaves state untouched.
        XCTAssertFalse(lock.pick(2.0))
        XCTAssertFalse(lock.hold(2.0))
        XCTAssertNil(lock.releaseHold(before: 1.5))
        XCTAssertEqual(lock.activeSpeed, 1.0)
        XCTAssertEqual(lock.savedSpeed, 1.5)

        // Leaving the party restores the viewer's saved 1.5x speed.
        XCTAssertEqual(lock.setParty(false), 1.5)
        XCTAssertEqual(lock.activeSpeed, 1.5)

        // Holding for 2x outside a party never overwrites savedSpeed.
        XCTAssertTrue(lock.hold(2.0))
        XCTAssertEqual(lock.activeSpeed, 2.0)
        XCTAssertEqual(lock.savedSpeed, 1.5)
        XCTAssertEqual(lock.releaseHold(before: 1.5), 1.5)
        XCTAssertEqual(lock.activeSpeed, 1.5)
        XCTAssertEqual(lock.savedSpeed, 1.5)

        // Picking outside a party updates both active and saved speed.
        XCTAssertTrue(lock.pick(1.25))
        XCTAssertEqual(lock.activeSpeed, 1.25)
        XCTAssertEqual(lock.savedSpeed, 1.25)
    }

    // MARK: - Sleep timer (`PlayerControlsSpec` Section 2)

    func testSleepTimerCountdownFiresOnceAndEndOfEpisodeSuppressesUpNext() {
        // Off never fires.
        XCTAssertEqual(
            PlayerControlsModel.tickSleepTimer(.off, playing: true, elapsedSeconds: 10),
            PlayerControlsModel.SleepTickOutcome(next: .off, shouldPause: false)
        )

        // Paused playback does not decrement countdown.
        XCTAssertEqual(
            PlayerControlsModel.tickSleepTimer(.countdown(remainingSeconds: 60), playing: false, elapsedSeconds: 1),
            PlayerControlsModel.SleepTickOutcome(next: .countdown(remainingSeconds: 60), shouldPause: false)
        )

        // Decrements while playing and triggers pause once at zero, resetting to .off.
        let r1 = PlayerControlsModel.tickSleepTimer(.countdown(remainingSeconds: 2), playing: true, elapsedSeconds: 1)
        XCTAssertEqual(r1, PlayerControlsModel.SleepTickOutcome(next: .countdown(remainingSeconds: 1), shouldPause: false))
        let r2 = PlayerControlsModel.tickSleepTimer(r1.next, playing: true, elapsedSeconds: 1)
        XCTAssertEqual(r2, PlayerControlsModel.SleepTickOutcome(next: .off, shouldPause: true))
        let r3 = PlayerControlsModel.tickSleepTimer(r2.next, playing: true, elapsedSeconds: 1)
        XCTAssertEqual(r3, PlayerControlsModel.SleepTickOutcome(next: .off, shouldPause: false))

        // End of episode suppresses Up Next auto-advance and resets to .off.
        XCTAssertEqual(
            PlayerControlsModel.sleepOnEndOfEpisode(.endOfEpisode),
            PlayerControlsModel.SleepEofOutcome(next: .off, suppressUpNext: true)
        )
        XCTAssertEqual(
            PlayerControlsModel.sleepOnEndOfEpisode(.off),
            PlayerControlsModel.SleepEofOutcome(next: .off, suppressUpNext: false)
        )
        XCTAssertEqual(PlayerControlsModel.sleepTimerOptions(episodic: true).last?.mode, .endOfEpisode)
        XCTAssertFalse(PlayerControlsModel.sleepTimerOptions(episodic: false).contains(where: { $0.mode == .endOfEpisode }))
    }

    // MARK: - Gestures & lock gating (`PlayerControlsSpec` Section 3)

    func testGesturesSingleTapToggleDoubleTapZonesEdgeGuardAndHoldSpeed() {
        // Single tap always toggles controls (never pauses), and locked only reveals unlock.
        XCTAssertEqual(PlayerControlsModel.onSingleTap(locked: false, controlsVisible: false), .showControls)
        XCTAssertEqual(PlayerControlsModel.onSingleTap(locked: false, controlsVisible: true), .hideControls)
        XCTAssertEqual(PlayerControlsModel.onSingleTap(locked: true, controlsVisible: false), .showUnlock)
        XCTAssertEqual(PlayerControlsModel.onSingleTap(locked: true, controlsVisible: true), .showUnlock)

        // Double tap zones: <35% back, [35%, 65%] none, >65% forward; disabled or locked -> none.
        XCTAssertEqual(PlayerControlsModel.doubleTapDirection(locked: false, enabled: true, x: 100, width: 400), .back)
        XCTAssertEqual(PlayerControlsModel.doubleTapDirection(locked: false, enabled: true, x: 200, width: 400), .none)
        XCTAssertEqual(PlayerControlsModel.doubleTapDirection(locked: false, enabled: true, x: 300, width: 400), .forward)
        XCTAssertEqual(PlayerControlsModel.doubleTapDirection(locked: true, enabled: true, x: 300, width: 400), .none)
        XCTAssertEqual(PlayerControlsModel.doubleTapDirection(locked: false, enabled: false, x: 300, width: 400), .none)

        // Vertical 8% edge exclusion protects system gestures.
        XCTAssertFalse(PlayerControlsModel.dragAllowed(locked: false, startY: 20, height: 400))
        XCTAssertFalse(PlayerControlsModel.dragAllowed(locked: false, startY: 380, height: 400))
        XCTAssertTrue(PlayerControlsModel.dragAllowed(locked: false, startY: 200, height: 400))
        XCTAssertFalse(PlayerControlsModel.dragAllowed(locked: true, startY: 200, height: 400))

        // Slide-to-seek uses 180s max span and clamps to [0, duration].
        XCTAssertEqual(PlayerControlsModel.slideSeekTarget(from: 100, dx: 200, width: 400, duration: 3600), 190, accuracy: 0.01)
        XCTAssertEqual(PlayerControlsModel.slideSeekTarget(from: 10, dx: -200, width: 400, duration: 3600), 0, accuracy: 0.01)
        XCTAssertEqual(PlayerControlsModel.slideSeekTarget(from: 100, dx: 400, width: 400, duration: 120), 120, accuracy: 0.01)

        // Hold-for-2x steps by 0.25x per 36pt and clamps to [1.25x, 4.0x].
        XCTAssertEqual(PlayerControlsModel.holdSpeedForDrag(dx: 0), 2.0, accuracy: 0.001)
        XCTAssertEqual(PlayerControlsModel.holdSpeedForDrag(dx: -360), 1.25, accuracy: 0.001)
        XCTAssertEqual(PlayerControlsModel.holdSpeedForDrag(dx: 720), 4.0, accuracy: 0.001)
        XCTAssertEqual(PlayerControlsModel.holdSpeedForDrag(dx: 72), 2.5, accuracy: 0.001)

        // Pinch thresholds (>1.12 fill, <0.88 fit).
        XCTAssertEqual(PlayerControlsModel.pinchOutcome(scale: 1.25), .fill)
        XCTAssertEqual(PlayerControlsModel.pinchOutcome(scale: 0.75), .fit)
        XCTAssertEqual(PlayerControlsModel.pinchOutcome(scale: 1.05), .none)
    }

    // MARK: - Subtitles ranking, grouping, scaling & timing

    func testSubtitleRankingTopThreeAndTiming() throws {
        let all: [PlayerControlsModel.RankedSubtitle] = [
            .init(trackId: 1, lang: "eng", title: "Signs & Songs", forced: false, source: .inFile, selected: false),
            .init(trackId: 2, lang: "en", title: "English Full", forced: false, source: .inFile, selected: true),
            .init(trackId: 3, lang: "eng", title: "English", forced: false, source: .fromAddon, selected: false),
            .init(trackId: 4, lang: "eng", title: "English", forced: false, source: .fromAddon, selected: false),
            .init(trackId: 5, lang: "fre", title: "French", forced: false, source: .withStream, selected: false),
            .init(trackId: 6, lang: "spa", title: "Spanish", forced: false, source: .fromAddon, selected: false),
        ]
        XCTAssertTrue(PlayerControlsModel.isSigns(all[0]))
        XCTAssertFalse(PlayerControlsModel.isSigns(all[1]))

        let langs = PlayerControlsModel.preferredLanguages(["en", "fra"])
        let top = PlayerControlsModel.topSubtitles(all, langs: langs, maxCount: 3)
        // Best English full in-file comes first, then best French, then next English source (addon), never picking Signs over Full.
        XCTAssertEqual(top.map(\.trackId), [2, 3, 5])

        // Timing step clamps to [-60s, +60s] and formats cleanly.
        XCTAssertEqual(PlayerControlsModel.stepSubtitleDelayMs(currentMs: 0, deltaMs: 250), 250)
        XCTAssertEqual(PlayerControlsModel.stepSubtitleDelayMs(currentMs: -60_000, deltaMs: -250), -60_000)
        XCTAssertEqual(PlayerControlsModel.stepSubtitleDelayMs(currentMs: 60_000, deltaMs: 250), 60_000)
        XCTAssertEqual(PlayerControlsModel.formatSubtitleDelay(ms: 0), "+0.00 s")
        XCTAssertEqual(PlayerControlsModel.formatSubtitleDelay(ms: -750), "-0.75 s")

        // Subtitle scale combines base subtitleStyle percentage (clamped 50..300%) with S/M/L/XL factor.
        XCTAssertEqual(PlayerControlsModel.effectiveSubtitleScale(styleSizePercent: 100, factor: 1.3), 1.3, accuracy: 0.001)
        XCTAssertEqual(PlayerControlsModel.effectiveSubtitleScale(styleSizePercent: 500, factor: 1.0), 3.0, accuracy: 0.001)
        XCTAssertEqual(PlayerControlsModel.effectiveSubtitleScale(styleSizePercent: 10, factor: 1.0), 0.5, accuracy: 0.001)
        // A style without a size reads as 0: the normal size, not the smallest.
        XCTAssertEqual(PlayerControlsModel.effectiveSubtitleScale(styleSizePercent: 0, factor: 1.0), 1.0, accuracy: 0.001)
        XCTAssertEqual(PlayerControlsModel.effectiveSubtitleScale(styleSizePercent: nil, factor: 1.0), 1.0, accuracy: 0.001)
    }

    // MARK: - Remove black bars (`PlayerControlsSpec` Section 9)

    private func bars(_ raw: String, aspect: Double = 0) throws -> PlayerControlsModel.MeasuredBars {
        try XCTUnwrap(PlayerControlsModel.MeasuredBars(raw, aspect: aspect), raw)
    }

    func testMeasuredBarsAreReadAsMpvSaysThem() throws {
        let film = try bars("\"138 138 0 0 1920 1080\"")
        XCTAssertEqual(film.upright, 138.0 / 1080, accuracy: 0.0001)
        XCTAssertEqual(film.sideways, 0)
        XCTAssertEqual(film.aspect, 1920.0 / 1080, accuracy: 0.0001)
        // pixels that aren't square: mpv's own shape counts
        XCTAssertEqual(try bars("0 0 0 0 720 480", aspect: 1.7778).aspect, 1.7778)
        // dark on one side only is the picture's own
        XCTAssertEqual(try bars("138 0 40 0 1920 1080").upright, 0)
        for broken in ["", "\"\"", "1 2 3", "0 0 0 0 0 1080", "-1 0 0 0 1920 1080", "540 540 0 0 1920 1080", "null"] {
            XCTAssertNil(PlayerControlsModel.MeasuredBars(broken, aspect: 1), broken)
        }
    }

    func testBlackBarsGoAtOnceAndNeverLeaveAnOpenPictureCut() throws {
        var cut = PlayerControlsModel.BlackBars()
        cut.hear(try bars("138 138 0 0 1920 1080"), now: 100)
        XCTAssertEqual(try XCTUnwrap(cut.upright.width), 138.0 / 1080, accuracy: 0.0001)
        // the picture opens up: shown in full at once
        cut.hear(try bars("0 0 0 0 1920 1080"), now: 200)
        XCTAssertEqual(cut.upright.width, 0)
        // bars again: only once they've stayed
        cut.hear(try bars("138 138 0 0 1920 1080"), now: 300)
        cut.settle(now: 303.9)
        XCTAssertEqual(cut.upright.width, 0)
        // (the narrowest of what was seen meanwhile)
        cut.hear(try bars("150 150 0 0 1920 1080"), now: 303.95)
        cut.settle(now: 304)
        XCTAssertEqual(try XCTUnwrap(cut.upright.width), 138.0 / 1080, accuracy: 0.0001)
        cut.hear(try bars("138 138 0 0 1920 1080"), now: 305)
        cut.settle(now: 310)
        // a dark moment that passes changes nothing
        cut.hear(try bars("300 300 0 0 1920 1080"), now: 400)
        cut.hear(try bars("138 138 0 0 1920 1080"), now: 402)
        cut.settle(now: 500)
        XCTAssertEqual(try XCTUnwrap(cut.upright.width), 138.0 / 1080, accuracy: 0.0001)
        // nor does a pixel or two
        cut.hear(try bars("136 136 0 0 1920 1080"), now: 600)
        XCTAssertEqual(try XCTUnwrap(cut.upright.width), 138.0 / 1080, accuracy: 0.0001)
    }

    /** A dissolve goes by narrower bars on its way. mpv says each width once, so the last one has to be remembered */
    func testBarsThatStayAllGoInTheEnd() throws {
        var cut = PlayerControlsModel.BlackBars()
        cut.hear(try bars("0 0 0 0 1920 1080"), now: 0)
        cut.hear(try bars("20 20 0 0 1920 1080"), now: 10)
        cut.hear(try bars("138 138 0 0 1920 1080"), now: 11)
        cut.settle(now: 14)
        XCTAssertEqual(try XCTUnwrap(cut.upright.width), 20.0 / 1080, accuracy: 0.0001)
        cut.settle(now: 17)
        XCTAssertEqual(try XCTUnwrap(cut.upright.width), 20.0 / 1080, accuracy: 0.0001, "they stay as long as any")
        cut.settle(now: 18)
        XCTAssertEqual(try XCTUnwrap(cut.upright.width), 138.0 / 1080, accuracy: 0.0001)
        XCTAssertNil(cut.upright.waiting)
        // the stream is opened again: what was waited for has its whole wait to do again
        cut.hear(try bars("200 200 0 0 1920 1080"), now: 19)
        cut.waitAnew(now: 22)
        cut.settle(now: 25)
        XCTAssertEqual(try XCTUnwrap(cut.upright.width), 138.0 / 1080, accuracy: 0.0001)
        cut.settle(now: 26)
        XCTAssertEqual(try XCTUnwrap(cut.upright.width), 200.0 / 1080, accuracy: 0.0001)
    }

    func testAPictureThatOpensUpIsShownWholeWhileWiderBarsAreWaitedFor() throws {
        var cut = PlayerControlsModel.BlackBars()
        cut.hear(try bars("138 138 0 0 1920 1080"), now: 0)
        cut.hear(try bars("200 200 0 0 1920 1080"), now: 20)
        cut.hear(try bars("0 0 0 0 1920 1080"), now: 21)
        cut.settle(now: 30)
        XCTAssertEqual(cut.upright.width, 0)
    }

    func testBlackBarsScaleFillsTheScreenWithThePictureOnly() throws {
        let phone = CGSize(width: 852, height: 393)
        func scale(_ raw: String, _ fit: Playback.Fit, on screen: CGSize) throws -> Double {
            var cut = PlayerControlsModel.BlackBars()
            cut.hear(try bars(raw), now: 0)
            return cut.scale(shown: fit.shown(aspect: cut.aspect, on: screen), on: screen)
        }
        // 2.39:1 in a 16:9 file: until it reaches the phone's sides
        XCTAssertEqual(try scale("138 138 0 0 1920 1080", .fit, on: phone), 852 / (393 * 16.0 / 9), accuracy: 0.001)
        // filling the screen it already does
        XCTAssertEqual(try scale("138 138 0 0 1920 1080", .fill, on: phone), 1, accuracy: 0.001)
        // held upright, the sides are the screen's: nothing to gain
        XCTAssertEqual(try scale("138 138 0 0 1920 1080", .fit, on: CGSize(width: 393, height: 852)), 1, accuracy: 0.001)
        // 4:3 in a 16:9 file on an iPad: until the picture fills it
        XCTAssertEqual(try scale("0 0 240 240 1920 1080", .fit, on: CGSize(width: 1024, height: 768)), 4.0 / 3, accuracy: 0.001)
        XCTAssertEqual(try scale("0 0 0 0 1920 1080", .fit, on: phone), 1, accuracy: 0.001)
        XCTAssertEqual(try scale("400 400 700 700 1920 1080", .fit, on: phone), 2, accuracy: 0.001)
        // nothing measured yet
        XCTAssertEqual(PlayerControlsModel.BlackBars().scale(shown: phone, on: phone), 1)
    }

    /** Subtitles are drawn into the picture: what's cut below it lifts them */
    func testSubtitlesStayOnTheScreenWhenBlackBarsGo() throws {
        func lift(_ raw: String, _ fit: Playback.Fit, on screen: CGSize) throws -> Int {
            var cut = PlayerControlsModel.BlackBars()
            cut.hear(try bars(raw), now: 0)
            return cut.subtitleLift(shown: fit.shown(aspect: cut.aspect, on: screen), on: screen)
        }
        let phone = CGSize(width: 852, height: 393)
        // 2.39:1 in a 16:9 file, 1.219 times as large: 9% of the picture is below the edge
        XCTAssertEqual(try lift("138 138 0 0 1920 1080", .fit, on: phone), 65)
        // filling the screen cuts the same without being enlarged
        XCTAssertEqual(try lift("138 138 0 0 1920 1080", .fill, on: phone), 65)
        // nothing below the edge
        XCTAssertEqual(try lift("138 138 0 0 1920 1080", .fit, on: CGSize(width: 393, height: 852)), 0)
        XCTAssertEqual(try lift("0 0 0 0 1920 1080", .fit, on: phone), 0)
        XCTAssertEqual(PlayerControlsModel.BlackBars().subtitleLift(shown: phone, on: phone), 0)
        XCTAssertEqual(PlayerControlsModel.BlackBars().subtitleLift(shown: .zero, on: .zero), 0)
    }

    func testRemoveBlackBarsIsOfferedWhereItCanBeMeasured() {
        XCTAssertEqual(PlayerControlsModel.PictureZoom.choices(canMeasure: true).map(\.label), ["Off", "Remove black bars", "110%", "125%", "133%"])
        XCTAssertFalse(PlayerControlsModel.PictureZoom.choices(canMeasure: false).contains(.auto))
        XCTAssertEqual(PlayerControlsModel.PictureZoom.auto.summaryName, "no black bars")
    }

    // MARK: - The layer's clock and picture in picture (`PlayerControlsSpec` Section 10)

    func testPictureInPictureFollowsThePlaceOnARunningClock() {
        let start = PiPClock.rangeStart(clock: 100_010, position: 600)
        // it counts on by itself at normal speed
        XCTAssertFalse(PiPClock.needsRange(paused: false, clock: 100_070, rangeStart: start, sentPosition: 600, position: 660))
        // twice as fast, a wait for the network and a jump don't
        XCTAssertTrue(PiPClock.needsRange(paused: false, clock: 100_011, rangeStart: start, sentPosition: 600, position: 602))
        XCTAssertTrue(PiPClock.needsRange(paused: false, clock: 100_011, rangeStart: start, sentPosition: 600, position: 600))
        // paused it holds its place, whatever the clock does
        XCTAssertFalse(PiPClock.needsRange(paused: true, clock: 100_500, rangeStart: start, sentPosition: 600, position: 600))
        XCTAssertTrue(PiPClock.needsRange(paused: true, clock: 100_010, rangeStart: start, sentPosition: 600, position: 630))
    }

    // MARK: - Sound modes, qualities, stats, formatting & overlay mutual exclusion

    func testSoundModesQualitiesStatsFormattingAndOverlayExclusion() {
        XCTAssertEqual(PlayerControlsModel.SoundMode.normal.mpvAudioFilter, "")
        // (MPVTests plays a sound through the filters themselves; the names are saved, and Android's)
        XCTAssertEqual(PlayerControlsModel.SoundMode.allCases.map(\.label), ["Normal", "Dialogue boost", "Night mode"])
        XCTAssertEqual(PlayerControlsModel.SoundMode(rawValue: "Night mode"), .nightMode)

        let payload: JSON = [
            "qualities": [
                ["link": "#/player/4k", "label": "4K", "detail": "Ready to play · 18.2 GB", "current": false, "res": 2160, "mbps": 31.4],
                ["link": "#/player/1080", "label": "1080p", "detail": "First Addon", "current": true, "res": 1080, "mbps": 8.0],
                ["link": "", "label": "Broken"],
            ] as [JSON],
        ]
        let qualities = PlayerControlsModel.parseQualities(from: payload)
        XCTAssertEqual(qualities.count, 2)
        XCTAssertEqual(qualities[0].formattedDetail, "Ready to play · 18.2 GB · 31.4 Mbps")
        XCTAssertEqual(qualities[1].formattedDetail, "First Addon · 8 Mbps")

        let stats = PlayerControlsModel.StreamStats(
            quality: "1080p",
            provider: "First Addon",
            videoWidth: 1920,
            videoHeight: 1080,
            videoCodec: "hevc",
            fps: 23.976,
            videoBitrateBps: 8_400_000,
            hdrFormat: "HDR10",
            audioCodec: "eac3",
            audioChannels: 6,
            bufferedSeconds: 120
        )
        XCTAssertEqual(stats.formattedLines(), [
            "1080p",
            "First Addon",
            "1920 × 1080 · HEVC · HDR10 · 24 fps",
            "EAC3 · 5.1",
            "8.4 Mbps",
            "120 s buffered",
        ])

        // Episode line formatting (short vs >24 chars).
        XCTAssertEqual(PlayerControlsModel.formatEpisodeLine("S1 E3 · The Signal"), "S1 · E3 · The Signal")
        XCTAssertEqual(
            PlayerControlsModel.formatEpisodeLine("S2 E10 · A Very Long Episode Title Beyond Twenty Four"),
            "S2 · E10"
        )

        // Seek bar cuts merge tiny slivers.
        let cuts = PlayerControlsModel.seekBarCuts(
            duration: 1000,
            segments: [(start: 100, end: 105), (start: 108, end: 200)],
            minStep: 0.02
        )
        XCTAssertEqual(cuts, [0.0, 0.1, 0.2, 1.0])

        // The card comes: an open sheet and the controls make way, but nothing moves under a finger on the bar.
        for (controls, sheet) in [(true, false), (true, true), (false, true), (false, false)] {
            let after = PlayerControlsModel.upNextArrives(scrubbing: false, controlsVisible: controls, sheetOpen: sheet)
            XCTAssertTrue(PlayerControlsModel.showUpNextCard(
                upNextDue: true, dismissed: false, controlsVisible: after.controlsVisible, locked: false,
                sheetOpen: after.sheetOpen, guideOpen: false
            ))
            let held = PlayerControlsModel.upNextArrives(scrubbing: true, controlsVisible: controls, sheetOpen: sheet)
            XCTAssertEqual(held.controlsVisible, controls)
            XCTAssertEqual(held.sheetOpen, sheet)
        }

        // The controls go by themselves while it plays with nothing else going on, and never with VoiceOver on.
        for bits in 0..<16 {
            let (paused, scrubbing, sheet, guide) = (bits & 1 != 0, bits & 2 != 0, bits & 4 != 0, bits & 8 != 0)
            XCTAssertEqual(PlayerControlsModel.controlsLeave(
                paused: paused, scrubbing: scrubbing, sheetOpen: sheet, guideOpen: guide, assisted: false
            ), bits == 0)
            XCTAssertFalse(PlayerControlsModel.controlsLeave(
                paused: paused, scrubbing: scrubbing, sheetOpen: sheet, guideOpen: guide, assisted: true
            ))
        }

        // Overlay mutual exclusion (`PlayerControlsSpec` Section 4).
        let upNext = PlayerControlsModel.showUpNextCard(
            upNextDue: true, dismissed: false, controlsVisible: false, locked: false, sheetOpen: false, guideOpen: false
        )
        XCTAssertTrue(upNext)
        XCTAssertFalse(PlayerControlsModel.showSkipPill(
            hasSegment: true, locked: false, sheetOpen: false, guideOpen: false, upNextVisible: upNext
        ))
        XCTAssertFalse(PlayerControlsModel.showUpNextCard(
            upNextDue: true, dismissed: false, controlsVisible: false, locked: true, sheetOpen: false, guideOpen: false
        ))
        XCTAssertFalse(PlayerControlsModel.showSkipPill(
            hasSegment: true, locked: false, sheetOpen: true, guideOpen: false, upNextVisible: false
        ))

        // CSS #RRGGBBAA -> mpv #AARRGGBB color conversion.
        XCTAssertEqual(MPV.mpvColor("#FFFFFF"), "#FFFFFF")
        XCTAssertEqual(MPV.mpvColor("#11223380"), "#80112233")
        XCTAssertNil(MPV.mpvColor("not-a-color"))
    }

    // MARK: - Settings → Player → Gestures

    /** Android's rows, order, words and defaults (VeraSettingsCatalog.kt, VeraGestures.kt, VeraSettings.kt) */
    @MainActor
    func testGestureSettingsRowsSaveWhatThePlayerReads() throws {
        let suiteName = "vera.test.gestures.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let gestures = GestureSettings(defaults: defaults)

        let player = try XCTUnwrap(SettingsCatalog.sections.first { $0.name == "Player" })
        let group = try XCTUnwrap(player.groups.first { $0.name == "Gestures" })
        XCTAssertEqual(group.keys, GestureSettings.keys)
        XCTAssertEqual(group.keys.compactMap { gestures.setting($0)?.label }, [
            "Brightness", "Volume", "Double tap to skip", "Slide to seek", "Hold for 2x", "Pinch to fill", "Show the gestures guide",
        ])
        XCTAssertEqual(group.keys.filter { gestures.setting($0)?.isOn == true }, ["gesture.brightness", "gesture.doubleTap", "gesture.hold"])

        // A switch changes what the player asks, and nothing else
        XCTAssertTrue(gestures.save("gesture.volume", on: true))
        XCTAssertTrue(gestures.save("gesture.hold", on: false))
        XCTAssertTrue(PlayerControlsModel.Prefs.gestureOn("volume", defaults: defaults))
        XCTAssertFalse(PlayerControlsModel.Prefs.gestureOn("hold", defaults: defaults))
        XCTAssertFalse(PlayerControlsModel.Prefs.gestureOn("seek", defaults: defaults))
        XCTAssertEqual(gestures.setting("gesture.volume")?.isOn, true)

        // The guide: shown once, then again after its row is tapped
        XCTAssertEqual(gestures.setting("go.gestureGuide")?.description, "It shows with the next video")
        gestures.guideDone()
        XCTAssertTrue(PlayerControlsModel.Prefs.guideSeen(defaults: defaults))
        XCTAssertEqual(gestures.setting("go.gestureGuide")?.description, "Seen on this phone: tap to see it with the next video")
        XCTAssertTrue(gestures.open("go.gestureGuide"))
        XCTAssertFalse(PlayerControlsModel.Prefs.guideSeen(defaults: defaults))

        // Every other row stays with the page
        XCTAssertNil(gestures.setting("quickPlay"))
        XCTAssertNil(gestures.setting("gesture.resumeSame"))
        XCTAssertFalse(gestures.save("quickPlay", on: true))
        XCTAssertFalse(gestures.open("go.forgetFails"))
    }

    /** A row redraws when its switch changes, and when the player has shown the guide */
    @MainActor
    func testGestureSettingsTellTheirRowsToRedraw() throws {
        let suiteName = "vera.test.gestures.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let gestures = GestureSettings(defaults: defaults)

        let switched = expectation(description: "the switch's row redraws")
        withObservationTracking { _ = gestures.setting("gesture.seek") } onChange: { switched.fulfill() }
        XCTAssertTrue(gestures.save("gesture.seek", on: true))

        let seen = expectation(description: "the guide's row redraws")
        withObservationTracking { _ = gestures.setting("go.gestureGuide") } onChange: { seen.fulfill() }
        gestures.guideDone()
        wait(for: [switched, seen], timeout: 1)
    }

    // MARK: - Per-viewer preferences & gesture preservation

    func testPrefsIsolateViewersAndClearViewerPrefsPreservesDeviceGestures() {
        let suiteName = "vera.test.player.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let v1Title = PlayerControlsModel.Prefs(viewer: "v1", title: "tt99999911", defaults: defaults)
        let v2Title = PlayerControlsModel.Prefs(viewer: "v2", title: "tt99999911", defaults: defaults)

        v1Title.speed = 1.5
        v1Title.soundMode = .dialogueBoost
        v1Title.zoom = .z125
        v1Title.subtitleSizeFactor = 1.3
        PlayerControlsModel.Prefs.setGesture("seek", on: true, defaults: defaults)

        XCTAssertEqual(v1Title.speed, 1.5)
        XCTAssertNil(v2Title.speed)
        XCTAssertEqual(v2Title.soundMode, .normal)
        XCTAssertEqual(v2Title.zoom, .off)
        XCTAssertTrue(PlayerControlsModel.Prefs.gestureOn("seek", defaults: defaults))

        // Clearing viewer prefs on sign-out wipes v1/v2 prefs while keeping device-local gestures.
        PlayerControlsModel.Prefs.clearViewerPrefs(defaults: defaults)
        XCTAssertNil(v1Title.speed)
        XCTAssertEqual(v1Title.soundMode, .normal)
        XCTAssertEqual(v1Title.zoom, .off)
        XCTAssertTrue(PlayerControlsModel.Prefs.gestureOn("seek", defaults: defaults))
    }

    // MARK: - Canonical language display, saved subtitle restore & Up Next tick gating

    func testOpenSubtitlesCodesResolveThroughCanonicalLang() {
        XCTAssertEqual(PlayerControlsModel.languageDisplayName("pob"), "Portuguese")
        XCTAssertEqual(PlayerControlsModel.languageDisplayName("pb"), "Portuguese")
    }

    private func sub(
        _ id: Int, _ lang: String, _ title: String, _ source: PlayerControlsModel.SubtitleSource = .inFile, on: Bool = false
    ) -> PlayerControlsModel.RankedSubtitle {
        .init(trackId: id, lang: lang, title: title, forced: false, source: source, selected: on)
    }

    /** Android's form of what a title remembers (`SavedSubtitles` in PlayerTrackController.kt) */
    func testSavedSubtitlesReadAndWriteAndroidsForm() {
        typealias Saved = PlayerControlsModel.SavedSubtitles
        XCTAssertEqual(Saved.on(sub(1, "eng", "English", .fromAddon)), "on:eng|addon")
        XCTAssertEqual(Saved.on(sub(1, "eng", "Signs & Songs")), "on:eng|file|signs")
        XCTAssertEqual(Saved.on(sub(1, "", "Track 1", .withStream)), "on:|stream")
        XCTAssertEqual(Saved.off(shown: sub(1, "fre", "French"), before: nil), "off|on:fre|file")
        XCTAssertEqual(Saved.off(shown: nil, before: "off|on:fre|file"), "off|on:fre|file")
        XCTAssertEqual(Saved.off(shown: sub(1, "", "Track 1"), before: "on:eng|file"), "off")
        XCTAssertEqual(Saved.off(shown: nil, before: nil), "off")

        XCTAssertNil(Saved.parse(nil))
        XCTAssertNil(Saved.parse("something else"))
        XCTAssertEqual(Saved.parse("off"), Saved(off: true))
        XCTAssertEqual(Saved.parse("off|on:fre|file"), Saved(off: true, lang: "fre", source: .inFile))
        XCTAssertEqual(Saved.parse("on:eng|file|signs"), Saved(off: false, lang: "eng", source: .inFile, signs: true))
        XCTAssertEqual(Saved.parse("on:eng"), Saved(off: false, lang: "eng"), "older values have no kind")
        XCTAssertEqual(Saved.parse("on:"), Saved(off: false))
    }

    func testSavedSubtitleChoiceOnlyMovesToABetterFitAndNeverToAnotherLanguage() {
        func resolve(
            _ saved: String?, _ tracks: [PlayerControlsModel.RankedSubtitle], waited: Bool = false, settings: String = ""
        ) -> PlayerControlsModel.SavedSubtitleOutcome {
            PlayerControlsModel.resolveSavedSubtitleChoice(savedChoice: saved, tracks: tracks, waited: waited, settingsLanguage: settings)
        }
        let signs = sub(1, "eng", "Signs"), full = sub(2, "eng", "English"), addon = sub(3, "eng", "English", .fromAddon)
        let portuguese = sub(4, "por", "Portuguese", .fromAddon)

        XCTAssertEqual(resolve(nil, [full]), .fallThrough)
        XCTAssertEqual(resolve("off", [sub(2, "eng", "English", on: true)]), .turnOff)
        XCTAssertEqual(resolve("off|on:eng|file", [full]), .leave)

        XCTAssertEqual(resolve("on:eng", [signs, full, portuguese]), .select(2), "the full one over signs only")
        XCTAssertEqual(resolve("on:eng|file|signs", [signs, full]), .select(1), "signs were what was picked")
        XCTAssertEqual(resolve("on:eng|addon", [full, addon]), .select(3), "from where it was picked")
        XCTAssertEqual(resolve("on:pob", [full, portuguese]), .select(4), "pob is Portuguese")
        XCTAssertEqual(resolve("on:eng|file", [sub(9, "", "English SDH")]), .select(9), "untagged, but named so")

        // The addon's one shows until the file's own turns up; then that one stays.
        XCTAssertEqual(resolve("on:eng|file", [addon]), .select(3))
        XCTAssertEqual(resolve("on:eng|file", [full, sub(3, "eng", "English", .fromAddon, on: true)]), .select(2))
        XCTAssertEqual(resolve("on:eng|file", [sub(2, "eng", "English", on: true), addon]), .leave)

        // Nothing in the language: off, also when mpv turned another one on, and also once they're all here.
        XCTAssertEqual(resolve("on:jpn|addon", [sub(2, "eng", "English", on: true)]), .turnOff)
        XCTAssertEqual(resolve("on:jpn|addon", [full]), .leave)
        XCTAssertEqual(resolve("on:jpn|addon", [full], waited: true), .leave)

        // On, in a language the track didn't say: one like it at once, any only when all had time to come.
        XCTAssertEqual(resolve("on:|stream", [full, sub(5, "", "Track 1", .withStream)]), .select(5))
        XCTAssertEqual(resolve("on:|addon", [full]), .leave)
        XCTAssertEqual(resolve("on:|addon", [full], waited: true), .select(2))
        XCTAssertEqual(resolve("on:|addon", [sub(2, "eng", "English", on: true)]), .leave)
        XCTAssertEqual(resolve("on:|file", [portuguese, full], settings: "eng"), .select(2), "the settings' language when it has none")
    }

    func testCaptionsButtonTurnsOnTheTitlesLanguageThenTheSettingsThenAny() {
        typealias Saved = PlayerControlsModel.SavedSubtitles
        let signs = sub(1, "jpn", "Signs"), english = sub(2, "eng", "English"), french = sub(3, "fre", "French")
        func pick(_ all: [PlayerControlsModel.RankedSubtitle], _ saved: String?, settings: String = "eng") -> Int? {
            PlayerControlsModel.ccPick(all, saved: Saved.parse(saved), settingsLanguage: settings, langs: [settings])?.trackId
        }
        XCTAssertEqual(pick([english, french], "off|on:fre|file"), 3)
        XCTAssertEqual(pick([signs, english], "off|on:jpn|file"), 2, "signs only isn't the language that was picked")
        XCTAssertEqual(pick([english, french], nil), 2)
        XCTAssertEqual(pick([french], nil), 3)
        XCTAssertNil(pick([], nil))

        // The menu's switch: the same, but none in the viewer's languages is nil, and the menu's first row goes on.
        func match(_ all: [PlayerControlsModel.RankedSubtitle], _ saved: String?, settings: String = "eng", langs: [String] = ["eng"]) -> Int? {
            PlayerControlsModel.ccMatch(all, saved: Saved.parse(saved), settingsLanguage: settings, langs: langs)?.trackId
        }
        XCTAssertEqual(match([english, french], "off|on:fre|file"), 3)
        XCTAssertEqual(match([english, french], nil), 2)
        XCTAssertEqual(match([signs, french], nil, settings: "", langs: ["fre"]), 3)
        XCTAssertNil(match([signs, french], nil))
        XCTAssertNil(match([french], nil, settings: "", langs: []))
    }

    func testTheSameTrackIsFoundAfterTheStreamIsOpenedAgain() {
        typealias Kept = PlayerControlsModel.KeptTrack
        let before = Kept(id: 6, lang: "eng", title: "English", address: "https://subs.invalid/b")
        // Added files come back in another order, so with other numbers.
        XCTAssertEqual(PlayerControlsModel.sameTrack(as: before, in: [
            Kept(id: 1, lang: "eng", title: "English", address: nil),
            Kept(id: 5, lang: "eng", title: "English", address: "https://subs.invalid/b"),
            Kept(id: 6, lang: "eng", title: "English", address: "https://subs.invalid/a"),
        ]), 5)
        XCTAssertNil(PlayerControlsModel.sameTrack(as: before, in: [Kept(id: 6, lang: "eng", title: "English", address: nil)]),
                     "not another one while it's still on its way")
        // The video's own keep their numbers; if they don't, the same name, then the language.
        let own = Kept(id: 2, lang: "jpn", title: "Stereo", address: nil)
        XCTAssertEqual(PlayerControlsModel.sameTrack(as: own, in: [Kept(id: 1, lang: "jpn", title: "5.1"), own]), 2)
        XCTAssertEqual(PlayerControlsModel.sameTrack(as: own, in: [Kept(id: 1, lang: "jpn", title: "Stereo"), Kept(id: 2, lang: "eng", title: "")]), 1)
        XCTAssertNil(PlayerControlsModel.sameTrack(as: own, in: [Kept(id: 2, lang: "eng", title: "")]))
    }

    // MARK: - Skipping and Up Next (`PlayerControlsSpec` Sections 5 and 6, `PhoneHooks.kt`, `PlayerActivity.kt`)

    func testPartsWithImpossibleTimesNeverCount() {
        func valid(_ type: String, _ start: Double, _ end: Double, of duration: Double = 2400) -> Bool {
            PlayerControlsModel.validPart(.init(type: type, start: start, end: end), duration: duration)
        }
        XCTAssertTrue(valid("intro", 60, 150))
        XCTAssertTrue(valid("credits", 2300, -1))
        XCTAssertFalse(valid("intro", 60, -1), "an intro without an end")
        XCTAssertFalse(valid("intro", 60, 1200), "an intro of half the episode")
        XCTAssertFalse(valid("recap", 10, 10.5))
        XCTAssertFalse(valid("credits", 900, -1), "credits in the first half")
        XCTAssertFalse(PlayerControlsModel.validPart(.init(type: "credits", start: 672, end: 705), duration: 1340), "the first of two episodes in one file")
        XCTAssertFalse(valid("credits", 2397, -1), "credits in the last seconds")
        XCTAssertFalse(valid("intro", 60, 150, of: 0))
    }

    func testLaterSkipTimesReplaceOnlyStremiosOwn() throws {
        let gap = Playback.Segment(type: "intro", start: 50, end: 140), better = Playback.Segment(type: "intro", start: 60, end: 150)
        let first = try XCTUnwrap(PlayerControlsModel.mergeSkips(have: [], gapTypes: [], incoming: [gap], fromGaps: true))
        XCTAssertEqual(first.parts, [gap])
        let second = try XCTUnwrap(PlayerControlsModel.mergeSkips(have: first.parts, gapTypes: first.types, incoming: [better], fromGaps: false))
        XCTAssertEqual(second.parts, [better])
        XCTAssertNil(PlayerControlsModel.mergeSkips(have: [better], gapTypes: [], incoming: [gap], fromGaps: true))
        XCTAssertNil(PlayerControlsModel.mergeSkips(have: [], gapTypes: [], incoming: [.init(type: "preview", start: 1, end: 9)], fromGaps: false))
    }

    func testSkippingOnItsOwnWaitsForTheEpisodeAndNeverMovesAGuest() {
        func skips(_ mode: String, guest: Bool = false, credits: Bool = false, toEnd: Bool = false, armed: Bool = false) -> Bool {
            PlayerControlsModel.skipsItself(mode: mode, guest: guest, isCredits: credits, runsToEnd: toEnd, armed: armed)
        }
        XCTAssertTrue(skips("intro"))
        XCTAssertFalse(skips("intro", credits: true))
        XCTAssertFalse(skips("off"))
        XCTAssertFalse(skips("all", guest: true))
        XCTAssertFalse(skips("all", credits: true, toEnd: true), "opened in its credits")
        XCTAssertTrue(skips("all", credits: true, toEnd: true, armed: true))
        XCTAssertTrue(skips("all", credits: true), "something comes after these")

        let parts = [Playback.Segment(type: "credits", start: 2300, end: -1)]
        func now(guest: Bool = false, open: Bool = false, watched: Bool = false) -> Playback.Segment? {
            PlayerControlsModel.partNow(parts, position: 2310, duration: 2400, guest: guest, upNextOpen: open, creditsWatched: watched)
        }
        XCTAssertNotNil(now())
        XCTAssertNil(now(guest: true))
        XCTAssertNil(now(open: true), "the Up Next card is there instead")
        XCTAssertNil(now(watched: true), "after Watch credits")
    }

    func testTheEndGoesOnUnlessSomethingSaysOtherwise() {
        func goesOn(next: Bool = true, guest: Bool = false, dismissed: Bool = false, countdown: Int = 10, timer: PlayerControlsModel.SleepTimerMode = .off) -> Bool {
            PlayerControlsModel.goesOn(hasNext: next, guest: guest, dismissed: dismissed, countdown: countdown, timer: timer)
        }
        XCTAssertTrue(goesOn())
        XCTAssertFalse(goesOn(next: false))
        XCTAssertFalse(goesOn(guest: true))
        XCTAssertFalse(goesOn(dismissed: true))
        XCTAssertFalse(goesOn(countdown: 0))
        XCTAssertFalse(goesOn(timer: .endOfEpisode))
        XCTAssertTrue(goesOn(timer: .countdown(remainingSeconds: 60)))

        XCTAssertTrue(PlayerControlsModel.closesOnPartyChange(wasGuest: true, isGuest: false, waiting: true))
        XCTAssertFalse(PlayerControlsModel.closesOnPartyChange(wasGuest: true, isGuest: true, waiting: true))
        XCTAssertFalse(PlayerControlsModel.closesOnPartyChange(wasGuest: true, isGuest: false, waiting: false))
    }

    func testUpNextComesInTheCreditsCountsOnlyWhatsLeftAndRemembersWatchCredits() throws {
        func at(_ credits: Double?, _ duration: Double, card: Double = 50, countdown: Int = 10, speed: Double = 1) -> Double? {
            PlayerControlsModel.upNextAt(credits: credits, duration: duration, countdown: countdown, card: card, speed: speed)
        }
        XCTAssertEqual(at(2300, 2400), 2310)
        XCTAssertEqual(at(2390, 2400), 2390, "short credits: the countdown still has to fit")
        XCTAssertEqual(at(nil, 2400), 2350)
        XCTAssertNil(at(nil, 2400, card: 0), "the card is off")
        XCTAssertEqual(at(2300, 2400, card: 0), 2310)
        XCTAssertEqual(try XCTUnwrap(at(nil, 60)), 50, accuracy: 0.001, "a short one has a shorter wait")
        XCTAssertEqual(try XCTUnwrap(at(nil, 660)), 641, accuracy: 0.001, "a cartoon's credits are shorter than the setting")
        XCTAssertEqual(try XCTUnwrap(at(nil, 1200, card: 60)), 1140, accuracy: 0.001, "20 minutes: the whole setting")
        XCTAssertNil(at(nil, 29))

        var state = PlayerControlsModel.UpNextState()
        func look(_ position: Double, at place: Double = 2310, countdown: Int = 10, speed: Double = 1) -> Bool {
            state.sync(position: position, at: place, duration: 2400, countdown: countdown, speed: speed)
        }
        XCTAssertFalse(look(2305))
        XCTAssertTrue(look(2310))
        XCTAssertEqual(state.left, 10)
        XCTAssertFalse(look(2311), "it comes once")
        state.dismiss()
        XCTAssertFalse(look(2320))
        XCTAssertFalse(look(2309), "a small step back isn't a new start")
        XCTAssertTrue(state.dismissed)
        // Better credits times that arrive later don't bring it back either.
        XCTAssertFalse(look(2312, at: 2350))
        XCTAssertTrue(state.dismissed)
        XCTAssertFalse(look(2200))
        XCTAssertEqual(state, .init())
        XCTAssertTrue(look(2315), "watched up to the credits again")

        state = .init()
        XCTAssertTrue(look(2396))
        XCTAssertEqual(state.total, 4, "never longer than what's left")
        state = .init()
        XCTAssertTrue(look(2384, speed: 2))
        XCTAssertEqual(state.left, 8)
    }

    func testUpNextTickPausesWhileHiddenAndAdvancesWhenVisible() {
        // Hidden card (controls or sheet open) never decrements or advances.
        let hidden = PlayerControlsModel.tickUpNext(cardVisible: false, playing: true, dismissed: false, remainingSeconds: 1)
        XCTAssertEqual(hidden.nextRemaining, 1)
        XCTAssertFalse(hidden.shouldAdvance)

        // Visible card decrements down to 1, then advances on 1 -> 0.
        let step1 = PlayerControlsModel.tickUpNext(cardVisible: true, playing: true, dismissed: false, remainingSeconds: 2)
        XCTAssertEqual(step1.nextRemaining, 1)
        XCTAssertFalse(step1.shouldAdvance)

        let step2 = PlayerControlsModel.tickUpNext(cardVisible: true, playing: true, dismissed: false, remainingSeconds: 1)
        XCTAssertEqual(step2.nextRemaining, 0)
        XCTAssertTrue(step2.shouldAdvance)
    }

    // MARK: - Codex review fixes (`PlayerControlsSpec` Section 8)

    func testEpisodeSwitchBlocksGuestsUpcomingAndCurrentEpisode() {
        XCTAssertTrue(PlayerControlsModel.canSwitchEpisode(closing: false, isGuest: false, upcoming: false, isCurrent: false))
        XCTAssertFalse(PlayerControlsModel.canSwitchEpisode(closing: false, isGuest: true, upcoming: false, isCurrent: false))
        XCTAssertFalse(PlayerControlsModel.canSwitchEpisode(closing: false, isGuest: false, upcoming: true, isCurrent: false))
        XCTAssertFalse(PlayerControlsModel.canSwitchEpisode(closing: false, isGuest: false, upcoming: false, isCurrent: true))
        XCTAssertFalse(PlayerControlsModel.canSwitchEpisode(closing: true, isGuest: false, upcoming: false, isCurrent: false))
    }

    func testPhysicalRotationReleasesMatchingManualHoldOnly() {
        XCTAssertEqual(
            PlayerControlsModel.releaseHeldOrientation(.portrait, devicePortrait: true, deviceLandscape: false),
            .free
        )
        XCTAssertEqual(
            PlayerControlsModel.releaseHeldOrientation(.portrait, devicePortrait: false, deviceLandscape: true),
            .portrait
        )
        XCTAssertEqual(
            PlayerControlsModel.releaseHeldOrientation(.landscape, devicePortrait: false, deviceLandscape: true),
            .free
        )
        XCTAssertEqual(
            PlayerControlsModel.releaseHeldOrientation(.landscape, devicePortrait: true, deviceLandscape: false),
            .landscape
        )
        XCTAssertEqual(
            PlayerControlsModel.releaseHeldOrientation(.free, devicePortrait: true, deviceLandscape: false),
            .free
        )
    }

    func testSubtitleMarginLiftsAboveControlsAndExternalOpenPreservesMidPlaybackProgress() {
        let hidden = PlayerControlsModel.subtitleMarginY(controlsVisible: false, sideways: true)
        let shownLandscape = PlayerControlsModel.subtitleMarginY(controlsVisible: true, sideways: true)
        let shownPortrait = PlayerControlsModel.subtitleMarginY(controlsVisible: true, sideways: false)
        XCTAssertGreaterThan(shownLandscape, hidden)
        XCTAssertGreaterThan(shownPortrait, hidden)

        XCTAssertTrue(PlayerControlsModel.shouldMarkWatchedOnExternalOpen(position: 0))
        XCTAssertFalse(PlayerControlsModel.shouldMarkWatchedOnExternalOpen(position: 42))
    }
}
