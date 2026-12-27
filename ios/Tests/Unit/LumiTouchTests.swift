import CoreGraphics
import Foundation
import XCTest
@testable import Dxbi

/** Touch, the star, and the nap on the three loading screens. Exact port of `LumiTouchTest.kt` (`LumiTouchSpec.lean`). */
@MainActor
final class LumiTouchTests: XCTestCase {
    private let styles = ["lumi", "lumi_flare", "lumi_spiral"]
    private let dt: Float = 1 / 120

    private func stage(_ style: String, at: Float? = nil) -> LumiStagePhysics {
        let s = LumiStagePhysics.forStyle(style)
        let ready: Float
        if let at {
            ready = at
        } else if style == "lumi" {
            ready = 3.6
        } else if style == "lumi_flare" {
            ready = 5.6
        } else {
            ready = 3.3
        }
        while s.introElapsed < ready { s.step(dt) }
        return s
    }

    private func run(_ s: LumiStagePhysics, seconds: Float, each: () -> Void = {}) {
        let count = Int(seconds / dt)
        for _ in 0..<count {
            s.step(dt)
            each()
        }
    }

    func testATapSquashesAtOnceAndBringsAMoodOnlyWhenItLifts() {
        for style in styles {
            let s = stage(style)
            s.pressBody(0.5)
            XCTAssertEqual(s.takeBuzz(), .press)
            XCTAssertEqual(s.takeBuzz(), .none, "asked once")
            run(s, seconds: 0.10)
            XCTAssertTrue(s.playSY < 0.95 && s.playSX > 1.03, "\(style) gives under the finger")
            XCTAssertTrue(s.playLean < -0.5 && s.playX < -0.5, "\(style) tips away from the side it is pressed on")
            XCTAssertEqual(s.reaction, .awe)
            s.releaseBody(lifted: true)
            XCTAssertEqual(s.reaction, .happy, style)
            var top: Float = 0
            run(s, seconds: 0.5) { top = max(top, s.playSY) }
            XCTAssertTrue(top > 1.02, "\(style) springs up past its own height")
            run(s, seconds: 3)
            XCTAssertEqual(s.playSY, 1, accuracy: 0.004)
        }
    }

    func testAStillHoldPetsAndNeverPokes() {
        for style in styles {
            let s = stage(style)
            s.pokeDome()
            s.pokeDome()
            run(s, seconds: 0.4)
            XCTAssertEqual(s.reaction, .irritated)
            s.pressBody(0)
            run(s, seconds: 0.36)
            XCTAssertFalse(s.petting.on)
            run(s, seconds: 0.08)
            XCTAssertTrue(s.petting.on, style)
            XCTAssertEqual(s.reaction, .awe, "\(style) is calmed")
            run(s, seconds: 0.5)
            XCTAssertEqual(s.petting.stroke, 1, accuracy: 0)
            XCTAssertEqual(s.petting.settled, 1, accuracy: 0)
            s.releaseBody(lifted: true)
            run(s, seconds: 0.35)
            XCTAssertEqual(s.petting.cheer, 1, accuracy: 0.001, "\(style) is glad of it")
            XCTAssertEqual(s.reaction, .awe)
            run(s, seconds: 1)
            XCTAssertEqual(s.petting.stroke, 0, accuracy: 0)
            XCTAssertEqual(s.petting.cheer, 0, accuracy: 0)
        }
    }

    func testQuickStrokesTickleAndSlowOnesDoNot() {
        func strokes(_ gap: Float) -> Float {
            let s = stage("lumi_flare")
            s.pressBody(-0.4)
            run(s, seconds: 0.5)
            var most: Float = 0
            for i in 0..<6 {
                s.dragBody(i % 2 == 0 ? 0.5 : -0.5, dx: 0, dy: 0, moved: true)
                run(s, seconds: gap) { most = max(most, s.petting.giggle) }
            }
            XCTAssertTrue(s.petting.on, "still petting")
            s.releaseBody(lifted: true)
            run(s, seconds: 1.2)
            XCTAssertEqual(s.petting.giggle, 0, accuracy: 0, "it stops laughing")
            return most
        }
        XCTAssertEqual(strokes(0.3), 1, accuracy: 0.001)
        XCTAssertEqual(strokes(0.9), 0, accuracy: 0)
    }

    func testAPullStretchesAndIsNotAPoke() {
        for style in styles {
            let s = stage(style)
            s.pressBody(0)
            s.dragBody(0.2, dx: 30, dy: -90, moved: true)
            run(s, seconds: 0.45)
            XCTAssertTrue(s.playSY > 1.10 && s.playSX < 0.96 && s.playLean > 1, "\(style) follows the finger up")
            XCTAssertFalse(s.petting.on)
            s.dragBody(0.2, dx: -30, dy: 4000, moved: true)
            run(s, seconds: 0.45)
            XCTAssertTrue((0.80...0.92).contains(s.playSY), "only so far")
            s.releaseBody(lifted: true)
            XCTAssertEqual(s.reaction, .awe, style)
        }
    }

    func testDuringTheEntranceAPressOnlySquashesLightly() {
        for (style, at) in [("lumi", Float(0.3)), ("lumi_flare", Float(1))] {
            let s = stage(style, at: at)
            s.pressBody(0)
            var low: Float = 1
            run(s, seconds: 0.3) { low = min(low, s.playSY) }
            XCTAssertTrue((0.86...0.97).contains(low), style)
            s.releaseBody(lifted: true)
            XCTAssertEqual(s.reaction, .awe)
        }
        for hold: Float in [0.3, 1.2] {
            let s = stage("lumi_flare", at: 2.9)
            s.pressBody(0)
            _ = s.takeBuzz()
            s.dragBody(0, dx: 0, dy: -90, moved: true)
            run(s, seconds: hold) {
                if !(s.playSY < 1.02) { XCTFail("no stretching") }
            }
            XCTAssertFalse(s.petting.on)
            s.releaseBody(lifted: true)
            XCTAssertEqual(s.takeBuzz(), .none)
            XCTAssertEqual(s.reaction, .awe)
        }
    }

    func testATapOnAStarThatCannotFlyIsStillATapOnTheStar() {
        let s = stage("lumi_spiral", at: 4.4)
        XCTAssertTrue(s.starThere, "the finger finds the star, not the space that starts the scene over")
        s.tapStar(1)
        run(s, seconds: 0.1)
        XCTAssertFalse(s.star.thrown)
        XCTAssertTrue(abs(s.star.swing) > 2, "it sways")
        XCTAssertFalse(stage("lumi_spiral", at: 1.5).starThere)
        for (style, at) in [("lumi", Float(1.2)), ("lumi_flare", Float(3))] {
            let early = stage(style, at: at)
            XCTAssertTrue(early.starThere)
            early.tapStar(1)
            XCTAssertFalse(early.star.thrown)
        }
        XCTAssertFalse(stage("lumi", at: 0.5).starThere)
        XCTAssertFalse(stage("lumi_flare", at: 2.6).starThere)
    }

    func testTheSpiralsLoopNeverSnatchesTheStarFromTheTuft() {
        let s = stage("lumi_spiral", at: 4.8 + 0.300)
        s.pressBody(0)
        var last: Float = 0
        var most: Float = 0
        run(s, seconds: 0.4) {
            if !(last - s.star.lift < 2.6) { XCTFail("\(s.star.lift) after \(last)") }
            last = s.star.lift
            most = max(most, last)
        }
        XCTAssertTrue(most > 1, "the press left it behind (\(most))")
        XCTAssertEqual(s.star.lift, 0, accuracy: 0)
    }

    func testTheTouchThatWakesLumiDoesNotThrowTheStar() {
        let s = stage("lumi_flare")
        run(s, seconds: 18)
        XCTAssertTrue(s.nap.asleep)
        s.tapStar(1)
        XCTAssertFalse(s.star.thrown)
        run(s, seconds: 0.5)
        s.tapStar(1)
        XCTAssertTrue(s.star.thrown)
    }

    func testTheScreenChangingHandsLetsGoWithoutAMood() {
        let s = stage("lumi_flare")
        s.pressBody(0)
        run(s, seconds: 0.1)
        s.releaseBody(lifted: false)
        XCTAssertEqual(s.reaction, .awe)
        s.pressBody(0)
        run(s, seconds: 0.6)
        XCTAssertTrue(s.petting.on)
        s.releaseBody(lifted: false)
        run(s, seconds: 0.3)
        XCTAssertFalse(s.petting.on)
        XCTAssertEqual(s.petting.cheer, 0, accuracy: 0)
    }

    func testAThrownStarTurnsOnceComesHomeUprightAndNeverSinksIntoTheTuft() {
        for style in styles {
            for side: Float in [-8, 8] {
                for again in [false, true] {
                    let s = stage(style)
                    XCTAssertTrue(s.starReady, style)
                    s.tapStar(side)
                    run(s, seconds: dt * 2)
                    XCTAssertTrue(s.star.thrown)
                    var top: Float = 0
                    var air: Float = 0
                    var ticks = 0
                    run(s, seconds: 0.1) { top = max(top, s.star.lift) }
                    if again { s.tapStar(-side) }
                    while s.star.thrown {
                        s.step(dt)
                        air += dt
                        if s.takeBuzz() == .tick { ticks += 1 }
                        top = max(top, s.star.lift)
                        if !(air < 0.725) { XCTFail("it comes home: \(air)"); return }
                    }
                    XCTAssertTrue((48...92).contains(top), "\(style) up \(top)")
                    XCTAssertEqual(ticks, 1, "caught once")
                    XCTAssertTrue(abs(s.star.spin) < 3, "upright, not \(s.star.spin)")
                    run(s, seconds: 1.4)
                    XCTAssertEqual(s.star.lift, 0, accuracy: 0.01)
                    XCTAssertEqual(s.star.spin, 0, accuracy: 0.01)
                    XCTAssertEqual(s.star.side, 0, accuracy: 0.01)
                }
            }
        }
    }

    func testNoThrowIsLongerThanTheProofAllows() {
        for again in 1...60 {
            for then in [0, 8, 25] {
                let s = stage("lumi_spiral")
                s.tapStar(1)
                run(s, seconds: Float(again) * dt)
                s.tapStar(-1)
                if then > 0 {
                    run(s, seconds: Float(then) * dt)
                    s.tapStar(1)
                }
                var air: Float = 0
                while s.star.thrown {
                    s.step(dt)
                    air += dt
                }
                if !(air <= 0.724) { XCTFail("\(again) \(then): \(air)"); return }
            }
        }
    }

    func testASmileNeverDropsOutInOneFrame() {
        for after in [6, 12, 24, 40] {
            let s = stage("lumi_flare")
            s.tapStar(1)
            while !s.star.caught { s.step(dt) }
            run(s, seconds: 0.2 + Float(after) * dt)
            XCTAssertTrue(s.star.cheer > 0.5)
            var last = s.star.cheer
            s.tapStar(1)
            run(s, seconds: 0.9) {
                if !(last - s.star.cheer < 0.08) { XCTFail("cheer drop") }
                last = s.star.cheer
                if s.star.lift > 50 && last != 0 { XCTFail("eyes on the star") }
            }
        }
        let p = stage("lumi_flare")
        p.pressBody(0)
        run(p, seconds: 0.8)
        p.releaseBody(lifted: true)
        run(p, seconds: 0.3)
        XCTAssertTrue(p.petting.cheer > 0.9)
        var last = p.petting.cheer
        p.pressBody(0)
        run(p, seconds: 0.9) {
            if !(last - p.petting.cheer < 0.08) { XCTFail("petting cheer drop") }
            last = p.petting.cheer
        }
        XCTAssertEqual(last, 0, accuracy: 0)
    }

    func testAThrowWhileLumiIsPulledStillLandsUpright() {
        for up: Float in [-90, 60] {
            let s = stage("lumi_flare")
            s.tapStar(1)
            s.pressBody(0)
            s.dragBody(0, dx: 0, dy: up, moved: true)
            var spin: Float = 0
            var gasp: Float = 0
            while s.star.thrown {
                s.step(dt)
                if !(abs(s.star.spin - spin) < 30 || s.star.caught) { XCTFail("no jerk"); return }
                if !(abs(s.star.gasp - gasp) < 0.13) { XCTFail("gasp jump"); return }
                spin = s.star.spin
                gasp = s.star.gasp
            }
            XCTAssertTrue(abs(s.star.spin) < 3, "\(s.star.spin)")
        }
    }

    func testAGiggleComesAndGoesWithoutASnapWhateverTheStrokes() {
        for gap: Float in [0.2, 0.35, 0.5, 0.65, 0.8, 0.95, 1.05] {
            let s = stage("lumi_flare")
            s.pressBody(-0.4)
            run(s, seconds: 0.5)
            var last: Float = 0
            func watch(_ seconds: Float) {
                run(s, seconds: seconds) {
                    if !(abs(s.petting.giggle - last) < 0.10) { XCTFail("\(gap)") }
                    last = s.petting.giggle
                }
            }
            let waits: [Float] = [0.2, 0.2, 0.2, gap, gap, gap, gap]
            for (i, wait) in waits.enumerated() {
                s.dragBody(i % 2 == 0 ? 0.5 : -0.5, dx: 0, dy: 0, moved: true)
                watch(wait)
            }
        }
    }

    func testATouchEndsAGlanceGently() {
        let s = stage("lumi_flare")
        while s.nap.look < 1 { s.step(dt) }
        var last: Float = 1
        _ = s.wake()
        run(s, seconds: 0.3) {
            if !(last - s.nap.look < 0.09) { XCTFail("glance snap") }
            last = s.nap.look
        }
        XCTAssertEqual(last, 0, accuracy: 0)
    }

    func testAHoldThatASlowFrameKeptFromPettingIsNoPoke() {
        let s = stage("lumi_flare")
        s.pressBody(0)
        run(s, seconds: 0.1)
        s.releaseBody(lifted: true, heldMs: 500)
        XCTAssertEqual(s.reaction, .awe)
    }

    func testASpiralReplayLeavesTheStarWhereItIs() {
        let s = stage("lumi_spiral")
        s.pointerActive = true
        s.pointerX = 0
        s.pressBody(0.9)
        run(s, seconds: 0.1)
        s.releaseBody(lifted: false)
        s.replayIntro()
        var swing = s.star.swing
        var most: Float = 0
        run(s, seconds: 0.5) {
            if !(abs(s.star.swing - swing) < 4) { XCTFail("\(swing) to \(s.star.swing)") }
            swing = s.star.swing
            most = max(most, abs(swing))
        }
        XCTAssertTrue(most > 3)
    }

    func testTheSpiralsStarIsHomeBeforeItsLoopHoweverLateTheTap() {
        for at: Float in [3.14, 4.19] {
            let s = stage("lumi_spiral", at: at)
            XCTAssertTrue(s.starReady)
            s.tapStar(1)
            run(s, seconds: 0.16)
            s.tapStar(1)
            while !LumiSpiralChoreo.starAway(s.introElapsed) {
                s.step(dt)
                let c = LumiSpiralChoreo.cycleMs(at: s.introElapsed)
                if (300...365).contains(c) && abs(s.star.lift) > 0.5 {
                    XCTFail("at \(at): lift=\(s.star.lift)")
                    return
                }
            }
        }
        XCTAssertFalse(stage("lumi_spiral", at: 1.5).starReady)
        XCTAssertFalse(stage("lumi_spiral", at: 4.3).starReady)
    }

    func testAPettedSpiralWaitsForTheHandBeforeItHops() {
        let s = stage("lumi_spiral", at: 3.9)
        s.pressBody(0)
        run(s, seconds: 4)
        XCTAssertTrue(s.petting.on)
        XCTAssertEqual(s.introElapsed, 4.79, accuracy: 0.001)
        s.releaseBody(lifted: true)
        run(s, seconds: 0.5)
        XCTAssertEqual(s.introElapsed, 5.29, accuracy: 0.01)
    }

    func testTheStarLeansWithATouchAndSettles() {
        let s = stage("lumi_flare")
        s.naps = false
        s.pointerActive = true
        s.pointerX = 0
        s.pressBody(0.9)
        var most: Float = 0
        run(s, seconds: 0.3) { most = max(most, abs(s.star.swing)) }
        XCTAssertTrue((4...30).contains(most), "\(most)")
        s.releaseBody(lifted: false)
        run(s, seconds: 4)
        XCTAssertTrue(abs(s.star.swing) < 1.5)
    }

    func testALongQuietWaitEndsInADozeAndATouchOnlyWakes() {
        for style in ["lumi", "lumi_flare"] {
            let s = stage(style)
            var glances = 0
            var glancing = false
            var yawned: Float = 0
            run(s, seconds: 13.5) {
                if s.nap.glancing && !glancing { glances += 1 }
                glancing = s.nap.glancing
                yawned = max(yawned, s.nap.yawn)
            }
            XCTAssertEqual(glances, 2)
            XCTAssertEqual(yawned, 1, accuracy: 0)
            XCTAssertFalse(s.nap.doze > 0)
            run(s, seconds: 4)
            XCTAssertEqual(s.nap.doze, 1, accuracy: 0, style)
            s.pressBody(0)
            _ = s.takeBuzz()
            s.dragBody(0, dx: 0, dy: -90, moved: true)
            run(s, seconds: 0.15)
            XCTAssertTrue(s.nap.startled > 0.9)
            run(s, seconds: 0.1)
            s.releaseBody(lifted: true)
            XCTAssertEqual(s.reaction, .awe, "that touch is spent on waking")
            XCTAssertEqual(s.takeBuzz(), .none)
            XCTAssertEqual(s.nap.sleepy, 0, accuracy: 0)
            s.pressBody(0)
            run(s, seconds: 0.1)
            s.releaseBody(lifted: true)
            XCTAssertEqual(s.reaction, .happy)
        }
        let spiral = stage("lumi_spiral")
        run(spiral, seconds: 40) {
            if spiral.nap.sleepy != 0 { XCTFail("spiral must not sleep") }
        }
        let dressing = stage("lumi_flare")
        dressing.naps = false
        run(dressing, seconds: 30) {
            if dressing.nap.doze + dressing.nap.sleepy != 0 { XCTFail("dressing must not sleep") }
        }
    }

    func testWakingNeverJumps() {
        for after: Float in [10.4, 11, 13.7, 14, 16] {
            let s = stage("lumi_flare")
            run(s, seconds: after)
            var sy = s.playSY
            var lid = s.nap.sleepy
            _ = s.wake()
            run(s, seconds: 1) {
                if !(abs(s.playSY - sy) < 0.03 && abs(s.nap.sleepy - lid) < 0.15) { XCTFail("\(after) s") }
                sy = s.playSY
                lid = s.nap.sleepy
            }
        }
    }

    func testCalmAndAReplayPutEverythingBack() {
        let s = stage("lumi_flare")
        s.tapStar(1)
        s.pressBody(0.5)
        run(s, seconds: 0.2)
        s.resetToCalm()
        XCTAssertEqual(s.takeBuzz(), .none)
        for v: Float in [
            s.playSX - 1, s.playSY - 1, s.playLean, s.playX, s.playFaceX, s.playFaceY, s.playWick,
            s.star.swing, s.star.lift, s.star.spin, s.star.side, s.nap.sleepy, s.petting.stroke,
        ] {
            XCTAssertEqual(v, 0, accuracy: 0)
        }

        let r = stage("lumi_flare")
        r.tapStar(1)
        run(r, seconds: 0.1)
        r.replayIntro()
        run(r, seconds: 0.2)
        XCTAssertEqual(r.star.lift, 0, accuracy: 0)
        XCTAssertFalse(r.starReady)
    }

    func testALeaningStarKeepsItsTipOnTheWick() {
        let s = stage("lumi")
        s.pressBody(0.9)
        run(s, seconds: 0.12)
        while s.star.lift > 0 { s.step(dt) }
        XCTAssertTrue(abs(s.star.swing) > 2)
        let rad = Float.pi / 180

        let peek = LumiPeek(hat: LumiCatalog.accessoryOf(nil))
        peek.sample(3000, play: s.star)
        let p = peek.pose
        let lean = p.leanDeg * rad
        let tx = (13 + p.bend) * p.sx
        let ty = (-81 + p.wickDy) * p.sy
        XCTAssertEqual(p.bodyDx + tx * cosf(lean) - ty * sinf(lean), p.starX - 37 * 0.86 * sinf(p.starAngle * rad), accuracy: 0.01)
        XCTAssertEqual(p.bodyDy + ty * cosf(lean) + tx * sinf(lean) - 4, p.starY + 37 * 0.86 * cosf(p.starAngle * rad), accuracy: 0.01)

        let q = LumiSpiralChoreo.Pose()
        LumiSpiralChoreo().pose(4500, out: q, play: s.star)
        XCTAssertEqual(q.starX - 37 * q.starSize * sinf(q.starAngle * rad), 13, accuracy: 0.01)
        XCTAssertEqual(q.starY + 37 * q.starSize * cosf(q.starAngle * rad), -85, accuracy: 0.01)

        let flare = LumiFlarePose()
        flare.sample(6, fitted: false, calm: true)
        flare.placeStar(6, cx: 0, apex: 0, scale: 1, unit: 1, lift: 0, bodyX: 0, bodyY: 0, bodySX: 1, bodySY: 1, rotation: 0, play: s.star)
        XCTAssertEqual(flare.starX - 37 * 0.86 * sinf(flare.angle * rad), 13 + flare.bend, accuracy: 0.02)
        XCTAssertEqual(flare.starY + 37 * 0.86 * cosf(flare.angle * rad), -85, accuracy: 0.02)
    }

    func testASpiralReplayNeverUnwindsTheStarThroughLumi() {
        let choreo = LumiSpiralChoreo()
        let q = LumiSpiralChoreo.Pose()
        for dip in 0...20 {
            choreo.pose(4700, out: q, rest: Float(dip) / 20)
            XCTAssertEqual(q.starAngle, LumiSpiralChoreo.restAngle, accuracy: 0.001)
            XCTAssertEqual(q.starY, LumiSpiralChoreo.restY, accuracy: 0.02)
        }
    }

    func testTheGoodbyeIsOverWithTheCurtainsFade() {
        XCTAssertEqual(LumiGoodbye.ms, 180)
        XCTAssertEqual(LumiGoodbye.duck(58), 0, accuracy: 0)
        XCTAssertEqual(LumiGoodbye.duck(180), 1, accuracy: 0)
        XCTAssertEqual(LumiGoodbye.pop(0) + LumiGoodbye.pop(180) + LumiGoodbye.joy(0), 0, accuracy: 0)
        var last: Float = 0
        for ms in 0...180 {
            let d = LumiGoodbye.duck(Float(ms))
            XCTAssertTrue(d >= last)
            last = d
        }
        XCTAssertEqual(lumiCurtainFade(0), 1, accuracy: 0, "at rest until the video is there")
        XCTAssertEqual(lumiCurtainFade(1), 0, accuracy: 0.0001)
    }

    func testSixtyAndOneTwentyFramesASecondFeelTheSame() {
        func peak(_ stepDt: Float) -> (Float, Float) {
            let s = LumiStagePhysics.forStyle("lumi_flare")
            while s.introElapsed < 4.9 { s.step(stepDt) }
            s.tapStar(1)
            var top: Float = 0
            for _ in 0..<Int(0.6 / stepDt) { s.step(stepDt); top = max(top, s.star.lift) }
            s.pressBody(0)
            var low: Float = 1
            for _ in 0..<Int(0.3 / stepDt) { s.step(stepDt); low = min(low, s.playSY) }
            return (top, low)
        }
        let a = peak(1 / 60)
        let b = peak(1 / 120)
        XCTAssertEqual(a.0, b.0, accuracy: 5)
        XCTAssertEqual(a.1, b.1, accuracy: 0.03)
    }

    func testHitZonesAndStageDriverZeroFramesInCalmOrFrozenPreview() {
        let hit = LumiHit()
        hit.x = 200; hit.top = 600; hit.rx = 100; hit.ry = 120
        hit.starX = 210; hit.starY = 530; hit.starR = 45
        hit.replayTop = 200; hit.replayReach = 140

        XCTAssertTrue(hit.onStar(CGPoint(x: 210, y: 530)))
        XCTAssertFalse(hit.onStar(CGPoint(x: 300, y: 530)))
        XCTAssertTrue(hit.onBody(CGPoint(x: 200, y: 660)))
        XCTAssertFalse(hit.onBody(CGPoint(x: 200, y: 500)))
        XCTAssertTrue(hit.replays(CGPoint(x: 200, y: 400)))
        XCTAssertFalse(hit.replays(CGPoint(x: 200, y: 150)))
        XCTAssertEqual(hit.across(CGPoint(x: 250, y: 660)), 0.5, accuracy: 0.001)
        XCTAssertEqual(hit.across(CGPoint(x: 500, y: 660)), 1.0, accuracy: 0.001)

        // Calm and frozen preview must never keep a CADisplayLink running.
        let driver = LumiStageDriver()
        let p = LumiStagePhysics.forStyle("lumi_flare")
        driver.bind(physics: p, calm: true)
        XCTAssertFalse(driver.isRunning)

        p.setIntroPreviewTime(1.5)
        driver.bind(physics: p, calm: false)
        XCTAssertFalse(driver.isRunning)

        // Rebinding to a live physics instance starts the driver on the new instance.
        let live = LumiStagePhysics.forStyle("lumi")
        live.setPreviewState(.awe)
        driver.bind(physics: live, calm: false)
        XCTAssertTrue(driver.isRunning)

        // Backgrounding pauses the 120 Hz stage display link and ignores wakeIfNeeded until foregrounded.
        driver.setInBackground(true)
        XCTAssertFalse(driver.isRunning)
        driver.wakeIfNeeded()
        XCTAssertFalse(driver.isRunning)
        driver.setInBackground(false)
        XCTAssertTrue(driver.isRunning)

        // Stopping on disappear clears mounted so late teardown callbacks cannot restart the display link.
        driver.stop()
        XCTAssertFalse(driver.isRunning)
        driver.wakeIfNeeded()
        XCTAssertFalse(driver.isRunning)

        // LumiMarkDriver: late touches/timers after stop() or background never restart CADisplayLink or sleepTask.
        let markDriver = LumiMarkDriver()
        markDriver.setMounted(true)
        markDriver.configure(mood: .loading, look: .default, calm: false, lively: true)
        XCTAssertTrue(markDriver.isRunning)

        markDriver.setInBackground(true)
        XCTAssertFalse(markDriver.isRunning)
        XCTAssertFalse(markDriver.hasPendingSleep)
        markDriver.wakeForTouch { $0.onRelease() }
        markDriver.recordTap()
        markDriver.recordHoldEnd(wasPetted: true)
        XCTAssertFalse(markDriver.isRunning)

        markDriver.setInBackground(false)
        XCTAssertTrue(markDriver.isRunning)

        markDriver.stop()
        XCTAssertFalse(markDriver.isRunning)
        XCTAssertFalse(markDriver.hasPendingSleep)
        markDriver.wakeForTouch { $0.onRelease() }
        markDriver.recordTap()
        markDriver.recordHoldEnd(wasPetted: false)
        XCTAssertFalse(markDriver.isRunning)
        XCTAssertFalse(markDriver.hasPendingSleep)
    }
}
