import Observation
import XCTest
@testable import Dxbi

/**
 * Unit tests for PR 3 player controls, gestures, Watch Party speed lock, sleep timer,
 * subtitle ranking/timing/scaling, sound-mode lavfi filters, picture zoom, quality options,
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

    func testSubtitleRankingTopThreeGroupingDuplicateNumberingAndTiming() throws {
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

        let groups = PlayerControlsModel.subtitlesByLanguage(all, langs: langs)
        let engGroup = try XCTUnwrap(groups.first)
        XCTAssertEqual(engGroup.entries.filter { $0.subtitle.source == .fromAddon }.map(\.suffix), ["", " 2"])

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
    }

    // MARK: - Sound modes, qualities, stats, formatting & overlay mutual exclusion

    func testSoundModesQualitiesStatsFormattingAndOverlayExclusion() {
        XCTAssertEqual(PlayerControlsModel.SoundMode.normal.mpvAudioFilter, "")
        XCTAssertTrue(PlayerControlsModel.SoundMode.dialogueBoost.mpvAudioFilter.contains("acompressor=threshold=-26dB"))
        XCTAssertTrue(PlayerControlsModel.SoundMode.nightMode.mpvAudioFilter.contains("alimiter=limit=0.95"))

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

        let subs = [
            PlayerControlsModel.RankedSubtitle(trackId: 1, lang: "pob", title: "Brazilian", forced: false, source: .fromAddon, selected: false),
            PlayerControlsModel.RankedSubtitle(trackId: 2, lang: "pb", title: "Portuguese", forced: false, source: .inFile, selected: false),
        ]
        let groups = PlayerControlsModel.subtitlesByLanguage(subs, langs: ["por"])
        XCTAssertEqual(groups.count, 1)
        XCTAssertEqual(groups[0].language, "Portuguese")
        XCTAssertEqual(groups[0].entries.count, 2)
    }

    func testSavedSubtitleChoiceRestoreRespectsOffAndLanguage() {
        let tracks = [
            PlayerControlsModel.RankedSubtitle(trackId: 1, lang: "eng", title: "Signs", forced: true, source: .inFile, selected: false),
            PlayerControlsModel.RankedSubtitle(trackId: 2, lang: "eng", title: "English", forced: false, source: .inFile, selected: false),
            PlayerControlsModel.RankedSubtitle(trackId: 3, lang: "por", title: "Portuguese", forced: false, source: .fromAddon, selected: false),
        ]
        XCTAssertEqual(
            PlayerControlsModel.resolveSavedSubtitleChoice(savedChoice: "off", tracks: tracks, waited: false),
            .turnOff
        )
        XCTAssertEqual(
            PlayerControlsModel.resolveSavedSubtitleChoice(savedChoice: "on:eng", tracks: tracks, waited: false),
            .select(2),
            "Should pick full non-forced English track over forced Signs track"
        )
        XCTAssertEqual(
            PlayerControlsModel.resolveSavedSubtitleChoice(savedChoice: "on:pob", tracks: tracks, waited: false),
            .select(3),
            "Canonical language match should map pob -> por"
        )
        XCTAssertEqual(
            PlayerControlsModel.resolveSavedSubtitleChoice(savedChoice: "on:jpn", tracks: tracks, waited: false),
            .wait,
            "Missing saved language waits for late addon subtitles before falling through"
        )
        XCTAssertEqual(
            PlayerControlsModel.resolveSavedSubtitleChoice(savedChoice: "on:jpn", tracks: tracks, waited: true),
            .fallThrough
        )
        XCTAssertEqual(
            PlayerControlsModel.resolveSavedSubtitleChoice(savedChoice: nil, tracks: tracks, waited: false),
            .fallThrough
        )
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
}
