import SwiftUI
import XCTest
@testable import Dxbi

/** Ports `LumiLaunchTest.kt` and verifies LaunchIntro timing, dimmer, coordinator, and visual keyframe strip. */
@MainActor
final class LumiLaunchTests: XCTestCase {
    private let motion = LaunchIntro.Motion()
    private func at(_ ms: Int) -> LumiSpiralChoreo.Pose { motion.sample(Double(ms), react: 1535) }

    func testAllSavedSizesKeepTheSplashThenUseTheirOwnHopFortyMsAheadOfSpiral() {
        let reference = LumiSpiralChoreo.Pose()
        for size in LumiBodySize.allCases {
            for lively in [true, false] {
                let launch = LaunchIntro.Motion(size: size, lively: lively)
                for ms in 0...1210 {
                    let pose = launch.sample(Double(ms), react: 1535)
                    if ms <= 95 {
                        if launch.softness != 0 || pose.sx != 1 || pose.sy != 1 {
                            XCTFail("\(size) splash hold failed at \(ms)")
                            return
                        }
                    } else if ms >= 210 {
                        if launch.softness != 1 {
                            XCTFail("\(size) softness did not reach 1 at \(ms)")
                            return
                        }
                    }
                    sampleSpiralHop(Float(ms) + 40, out: reference, bodySize: size)
                    if (!lively || ms <= 650) && pose.cheeks != reference.cheeks {
                        XCTFail("\(size) cheeks mismatch at \(ms)")
                        return
                    }
                    if pose.sy != reference.sy {
                        XCTFail("\(size) sy mismatch at \(ms)")
                        return
                    }
                    let bottom = pose.bodyDy + pose.drop * pose.sy
                    if (271...649).contains(ms) {
                        if !(bottom < 0) {
                            XCTFail("\(size) contact at \(ms): \(bottom)")
                            return
                        }
                    } else if abs(bottom) > 0.001 {
                        XCTFail("\(size) floating at \(ms): \(bottom)")
                        return
                    }
                }
            }
        }
    }

    func testSplashAndCalmKeepTheOriginalOutlineEvenAfterSamplingTheFlight() {
        _ = at(1750)
        let p = at(0)
        XCTAssertEqual(motion.softness, 0, accuracy: 0)
        XCTAssertEqual(p.sx, 1, accuracy: 0)
        XCTAssertEqual(p.sy, 1, accuracy: 0)
        XCTAssertEqual(p.bodyDy, 0, accuracy: 0)
        XCTAssertEqual(p.bend, 0, accuracy: 0)
        XCTAssertEqual(p.wickDy, 0, accuracy: 0)
        XCTAssertEqual(p.joy + p.wonder + p.cheeks + p.lids, 0, accuracy: 0)
        _ = at(95)
        XCTAssertEqual(motion.softness, 0, accuracy: 0)
        _ = at(160)
        XCTAssertTrue((0.5...0.7).contains(motion.softness))
        _ = at(210)
        XCTAssertEqual(motion.softness, 1, accuracy: 0)
    }

    func testSoftLandingMatchesTheApprovedLaunchStudy() {
        XCTAssertEqual(at(210).sy, 0.9359, accuracy: 0.0001)
        XCTAssertEqual(at(440).wonder, 1, accuracy: 0)
        let apex = at(480)
        XCTAssertEqual(apex.bodyDy, -64.2167, accuracy: 0.002)
        XCTAssertEqual(apex.drop, 14.852, accuracy: 0.001)
        XCTAssertEqual(apex.bend, -0.4747, accuracy: 0.001)
        XCTAssertEqual(apex.wickDy, -0.3361, accuracy: 0.001)
        XCTAssertEqual(apex.cheeks, 0, accuracy: 0)
        let fall = at(610)
        XCTAssertEqual(fall.cheeks, 0.6409, accuracy: 0.001)
        XCTAssertEqual(fall.bodyDy, -34.7684, accuracy: 0.002)
        XCTAssertEqual(at(650).drop, 15.2495, accuracy: 0.001)
        XCTAssertEqual(at(710).sy, 0.9221, accuracy: 0.0001)
        XCTAssertEqual(at(710).drop, 0, accuracy: 0)
    }

    func testBellyClearsFloorUntilLandingThenSpreadsInPlace() {
        for ms in 0...1210 {
            let p = at(ms)
            let bottom = p.bodyDy + p.drop * p.sy
            if (271...649).contains(ms) {
                if !(bottom < 0) { XCTFail("contact at \(ms)"); return }
            } else if abs(bottom) > 0.001 {
                XCTFail("floating at \(ms)"); return
            }
        }
    }

    func testSecondHopFollowsTheReturningStarAndResets() {
        let p = at(1750)
        XCTAssertEqual(p.joy, 1, accuracy: 0)
        XCTAssertEqual(p.drop, 2.9096, accuracy: 0.001)
        XCTAssertEqual(p.sy, 1.0323, accuracy: 0.0001)
        XCTAssertEqual(motion.sample(1750, react: 1800).drop, 0, accuracy: 0)
        XCTAssertEqual(motion.sample(2015, react: 1800).drop, 2.9096, accuracy: 0.001)
        XCTAssertEqual(at(1935).drop, 0, accuracy: 0)
        XCTAssertEqual(at(2010).joy, 0, accuracy: 0)
    }

    func testLaunchClockAccelerationDimmerAndCoordinator() async {
        // Hop keeps 1x time; post-landing flight accelerates by 1.28x when lively.
        XCTAssertEqual(LaunchIntro.after(200, dt: 100, lively: true), 300, accuracy: 0.001)
        XCTAssertEqual(LaunchIntro.after(600, dt: 100, lively: true), 650 + 50 * 1.28, accuracy: 0.001)
        XCTAssertEqual(LaunchIntro.after(700, dt: 100, lively: false), 800, accuracy: 0.001)
        XCTAssertEqual(LaunchIntro.ranFor(650), 650, accuracy: 0.001)
        XCTAssertEqual(LaunchIntro.ranFor(650 + 128), 750, accuracy: 0.001)

        // Tungsten bulb dimmer: Cinema Amber -> Ember -> Black
        XCTAssertEqual(LaunchIntro.dimColour(0), LumiARGB.amber)
        XCTAssertEqual(LaunchIntro.dimColour(0.5), LumiARGB(0xFF80_3E14))
        XCTAssertEqual(LaunchIntro.dimColour(1), LumiARGB.pureBlack)

        // Once-per-process coordinator
        let intro = VeraLaunchIntro()
        XCTAssertTrue(intro.claim())
        XCTAssertFalse(intro.claim())
        XCTAssertTrue(intro.active)
        XCTAssertTrue(intro.wasClaimed)
        XCTAssertTrue(intro.holdsHome)
        XCTAssertTrue(intro.holdsPicker)
        XCTAssertTrue(intro.takePlay())
        XCTAssertFalse(intro.takePlay())
        intro.releaseHome()
        XCTAssertFalse(intro.holdsHome)
        XCTAssertTrue(intro.didCover)
        XCTAssertTrue(intro.holdsPicker)
        intro.finished(draws: 42)
        XCTAssertFalse(intro.active)
        XCTAssertFalse(intro.holdsPicker)
        XCTAssertEqual(intro.lastCompletedDraws, 42)
        XCTAssertFalse(intro.hasCoverPlayed)
        intro.markCoverPlayed()
        XCTAssertTrue(intro.hasCoverPlayed)

        // Skipping clears active and holds immediately (e.g. backgrounding, link, notification, PiP)
        let skipped = VeraLaunchIntro()
        XCTAssertTrue(skipped.claim())
        skipped.skip()
        XCTAssertFalse(skipped.active)
        XCTAssertFalse(skipped.holdsHome)
        XCTAssertFalse(skipped.holdsPicker)
        XCTAssertFalse(skipped.claim())

        // Calm default launch paints without a display-link loop, then settles cleanly; mid-flight Reduce Motion stops cleanly.
        let calmDriver = LaunchIntroDriver()
        var calmDone = false
        calmDriver.start(look: .default, calm: true, onFinished: { _ in calmDone = true })
        XCTAssertFalse(calmDone)
        XCTAssertFalse(calmDriver.isRunning)
        try? await Task.sleep(for: .milliseconds(80))
        XCTAssertTrue(calmDone)
        XCTAssertFalse(calmDriver.isRunning)

        let liveDriver = LaunchIntroDriver()
        var liveDone = false
        liveDriver.start(look: .default, calm: false, onFinished: { _ in liveDone = true })
        liveDriver.setCalm(true)
        XCTAssertTrue(liveDriver.isCalm)
        XCTAssertTrue(liveDone)
        XCTAssertFalse(liveDriver.isRunning)
        liveDriver.stop()
    }

    func testLaunchVisibilityRules() {
        // Fast Home during launch: tabs mount underneath to load, but quiet & update wait until launch ends.
        let fastHome = LaunchVisibility.resolve(LaunchGateInput(
            inside: true, viewerGateClear: true, wantsWhoPicker: false, viewerSettled: true,
            launchActive: true, hasUpdateOffer: false, hasWhatsNew: false, hasPlayback: false
        ))
        XCTAssertFalse(fastHome.skipLaunch)
        XCTAssertTrue(fastHome.showTabs)
        XCTAssertFalse(fastHome.presentWhoPicker)
        XCTAssertFalse(fastHome.isQuiet)
        XCTAssertTrue(fastHome.updateWaits)

        // After launch finishes on Home: tabs stay shown, quiet opens, update no longer held by launch.
        let afterHome = LaunchVisibility.resolve(LaunchGateInput(
            inside: true, viewerGateClear: true, wantsWhoPicker: false, viewerSettled: true,
            launchActive: false, hasUpdateOffer: false, hasWhatsNew: false, hasPlayback: false
        ))
        XCTAssertTrue(afterHome.showTabs)
        XCTAssertTrue(afterHome.isQuiet)
        XCTAssertFalse(afterHome.updateWaits)

        // Fast Who's watching (locked / kids / multi-viewer gate): tabs NEVER mount; picker waits until launch ends.
        let fastWho = LaunchVisibility.resolve(LaunchGateInput(
            inside: true, viewerGateClear: false, wantsWhoPicker: true, viewerSettled: true,
            launchActive: true, hasUpdateOffer: false, hasWhatsNew: false, hasPlayback: false
        ))
        XCTAssertFalse(fastWho.showTabs)
        XCTAssertFalse(fastWho.presentWhoPicker)
        XCTAssertFalse(fastWho.isQuiet)
        XCTAssertTrue(fastWho.updateWaits)

        // Once launch ends with gate still closed: Who's watching presents, tabs still NEVER mount.
        let afterWho = LaunchVisibility.resolve(LaunchGateInput(
            inside: true, viewerGateClear: false, wantsWhoPicker: true, viewerSettled: true,
            launchActive: false, hasUpdateOffer: false, hasWhatsNew: false, hasPlayback: false
        ))
        XCTAssertFalse(afterWho.showTabs)
        XCTAssertTrue(afterWho.presentWhoPicker)
        XCTAssertFalse(afterWho.isQuiet)
        XCTAssertTrue(afterWho.updateWaits)

        // Slow startup (veraWho unanswered): LaunchCover stays underneath after launch ends.
        let slowStart = LaunchVisibility.resolve(LaunchGateInput(
            inside: true, viewerGateClear: false, wantsWhoPicker: false, viewerSettled: false,
            launchActive: false, hasUpdateOffer: false, hasWhatsNew: false, hasPlayback: false
        ))
        XCTAssertFalse(slowStart.showTabs)
        XCTAssertFalse(slowStart.presentWhoPicker)
        XCTAssertFalse(slowStart.isQuiet)
        XCTAssertFalse(slowStart.updateWaits)

        // Signed out: WelcomeView is shown, tabs never mount.
        let signedOut = LaunchVisibility.resolve(LaunchGateInput(
            inside: false, viewerGateClear: true, wantsWhoPicker: false, viewerSettled: true,
            launchActive: true, hasUpdateOffer: false, hasWhatsNew: false, hasPlayback: false
        ))
        XCTAssertFalse(signedOut.showTabs)
        XCTAssertFalse(signedOut.isQuiet)
        XCTAssertTrue(signedOut.updateWaits)

        // Opening from a link, notification, or PiP skips launch immediately while keeping the viewer gate intact.
        for trigger in [
            LaunchGateInput(inside: true, viewerGateClear: false, wantsWhoPicker: true, viewerSettled: true, launchActive: true, hasUpdateOffer: false, hasWhatsNew: false, hasPlayback: false, openedFromLink: true),
            LaunchGateInput(inside: true, viewerGateClear: false, wantsWhoPicker: true, viewerSettled: true, launchActive: true, hasUpdateOffer: false, hasWhatsNew: false, hasPlayback: false, openedFromNotification: true),
            LaunchGateInput(inside: true, viewerGateClear: false, wantsWhoPicker: true, viewerSettled: true, launchActive: true, hasUpdateOffer: false, hasWhatsNew: false, hasPlayback: true, inPictureInPicture: true),
        ] {
            let decision = LaunchVisibility.resolve(trigger)
            XCTAssertTrue(decision.skipLaunch)
            XCTAssertFalse(decision.showTabs)
            XCTAssertTrue(decision.presentWhoPicker)
        }

        // VeraLaunchIntro notification & PiP triggers flip observable flags and skip immediately.
        let notifIntro = VeraLaunchIntro()
        XCTAssertTrue(notifIntro.claim())
        notifIntro.markOpenedFromNotification()
        XCTAssertTrue(notifIntro.openedFromNotification)
        XCTAssertFalse(notifIntro.active)

        let pipIntro = VeraLaunchIntro()
        XCTAssertTrue(pipIntro.claim())
        pipIntro.setInPictureInPicture(true)
        XCTAssertTrue(pipIntro.inPictureInPicture)
        XCTAssertFalse(pipIntro.active)
        pipIntro.setInPictureInPicture(false)
        XCTAssertFalse(pipIntro.inPictureInPicture)
    }

    func testStartupWhoGateUnansweredAndStaleRetryProtection() {
        // Case A: veraWasOpen == true opens tabs at 15 s and bumps run so a late nil answer cannot re-lock Home.
        let openDecision = StartupWhoGate.unanswered(currentRun: 1, veraWasOpen: true, ready: false, viewersEmpty: false)
        XCTAssertEqual(openDecision.nextRun, 2)
        XCTAssertTrue(openDecision.clearTabs)
        XCTAssertTrue(openDecision.settled)
        XCTAssertFalse(openDecision.showPicker)
        XCTAssertFalse(StartupWhoGate.shouldApplyAnswer(run: 1, currentRun: openDecision.nextRun, alreadyOpen: true))
        XCTAssertFalse(StartupWhoGate.shouldApplyAnswer(run: 2, currentRun: openDecision.nextRun, alreadyOpen: true))

        // Case B: veraWasOpen == false (PIN-locked / Kids / multi-viewer) stays closed and opens picker fail-closed.
        let closedStuck = StartupWhoGate.unanswered(currentRun: 1, veraWasOpen: false, ready: false, viewersEmpty: true)
        XCTAssertEqual(closedStuck.nextRun, 2)
        XCTAssertFalse(closedStuck.clearTabs)
        XCTAssertTrue(closedStuck.showPicker)
        XCTAssertTrue(closedStuck.stuckAtStart)
        XCTAssertFalse(StartupWhoGate.shouldApplyAnswer(run: 1, currentRun: closedStuck.nextRun, alreadyOpen: false))

        // Normal answer while still on the active run and not yet open is applied.
        XCTAssertTrue(StartupWhoGate.shouldApplyAnswer(run: 3, currentRun: 3, alreadyOpen: false))
    }

    // MARK: - Visual keyframe strip (side-by-side against Android launch-frames.png)

    func testLaunchVisualSheet() throws {
        let frames: [(String, Double, LumiAppearance)] = [
            ("0 ms", 0, .default),
            ("210 ms", 210, .default),
            ("480 ms", 480, .default),
            ("650 ms", 650, .default),
            ("900 ms", 900, .default),
            ("1200 ms", 1200, .default),
            ("1550 ms", 1550, .default),
            ("1760 ms", 1760, .default),
            ("1950 ms", 1950, .default),
            ("2140 ms", 2140, .default),
            ("2215 ms", 2215, .default),
            ("Custom 480", 480, LumiAppearance(bodyId: "sky", flameId: "coral", eyeId: "cozy", smileId: "cat", accessoryId: "beret", earsId: "airmail", eyewearId: "bookworm")),
        ]
        let cols = Array(repeating: GridItem(.flexible(), spacing: 6), count: 4)
        let content = VStack(alignment: .leading, spacing: 12) {
            Text("Lumi — Launch Soft Landing & Golden Spiral").veraFont(.header).foregroundStyle(Dx.ivory)
            LazyVGrid(columns: cols, spacing: 6) {
                ForEach(Array(frames.enumerated()), id: \.offset) { _, item in
                    VStack(spacing: 4) {
                        LaunchIntroView(appearance: item.2, coversScreen: false, fixedTimeMs: item.1)
                            .frame(width: 390, height: 806)
                            .scaleEffect(90.0 / 390.0)
                            .frame(width: 90, height: 186)
                            .clipped()
                            .clipShape(.rect(cornerRadius: 8))
                        Text(item.0).veraFont(.micro).foregroundStyle(Dx.secondary).lineLimit(1)
                    }
                }
            }
        }
        .padding(14)
        .frame(width: 406)
        .font(VeraType.body.font)
        .foregroundStyle(Dx.text)
        .background(Dx.ground)
        .environment(\.colorScheme, .dark)

        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let png = try XCTUnwrap(renderer.uiImage?.pngData())
        XCTAssertGreaterThan(png.count, 4000)
        guard let folder = ProcessInfo.processInfo.environment["VERA_SHOTS"] else { return }
        try png.write(to: URL(fileURLWithPath: folder).appendingPathComponent("lumi-sheet-launch.png"))
    }
}
