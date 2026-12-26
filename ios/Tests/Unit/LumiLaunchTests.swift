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
        XCTAssertTrue(intro.holdsHome)
        XCTAssertTrue(intro.holdsPicker)
        XCTAssertTrue(intro.takePlay())
        XCTAssertFalse(intro.takePlay())
        intro.releaseHome()
        XCTAssertFalse(intro.holdsHome)
        XCTAssertTrue(intro.holdsPicker)
        intro.finished()
        XCTAssertFalse(intro.holdsPicker)
        XCTAssertFalse(intro.hasCoverPlayed)
        intro.markCoverPlayed()
        XCTAssertTrue(intro.hasCoverPlayed)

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
