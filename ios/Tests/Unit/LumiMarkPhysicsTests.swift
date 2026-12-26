import Foundation
import XCTest
@testable import Dxbi

/**
 * Mirrors Android's `LumiMarkPhysicsTest.kt`, `LumiMarkLifeTest.kt` (mark life tests), and `LumiLineupTest.kt`.
 */
@MainActor
final class LumiMarkPhysicsTests: XCTestCase {
    private let ms: Int64 = 1_000_000
    private let dt: Float = 1 / 120

    // MARK: - LumiMarkPhysicsTest parity

    func testSavedCheeksAndFittedCrownsFollowTheHopEvenWhenTheThirdTapInterruptsIt() {
        for size in LumiBodySize.allCases {
            for id in ["none", "sailor", "acorn"] {
                let look = LumiAppearance(accessoryId: id, sizeId: size.id, eyewearId: "bookworm")
                let mark = LumiMarkPhysics(initialMood: .idle, appearance: look)
                let expected = LumiSpiralChoreo.Pose()
                for i in 0..<3 {
                    mark.onTap(nowNs: Int64(10_000 + i * 290) * ms)
                    for _ in 0..<(i == 2 ? 125 : 29) {
                        mark.step(0.01, mood: .idle)
                        let p = mark.pose
                        let tip = -81 + p.wickDy - look.accessory.liftAt(p.sy)
                        XCTAssertTrue(p.starSize > 0)
                        XCTAssertTrue(p.starY + 37 * p.starSize < tip * p.sy)
                        XCTAssertTrue(67.5 + p.bodyDy + p.starY - 37 * p.starSize >= -look.artworkWidth / 2)
                        if mark.comboTimer > 0 && mark.comboTimer < 1.13 {
                            sampleSpiralHop(p.hopMs, out: expected, bodySize: size)
                            XCTAssertEqual(p.hatMotion, expected.hatMotion, accuracy: 0.0001)
                            XCTAssertEqual(p.puff, expected.puff, accuracy: 0.0001)
                        }
                    }
                }
            }
        }
    }

    func testTripleTapAfterLongIdleSleepIsACombo() {
        let p = LumiMarkPhysics()
        let t0: Int64 = 10_000 * ms
        p.onTap(nowNs: t0)
        p.skipIdle(5)
        p.step(0.016, mood: .idle)
        p.onTap(nowNs: t0 + 200 * ms)
        p.onTap(nowNs: t0 + 400 * ms)
        XCTAssertTrue(p.comboTimer > 0, "third quick tap must start the combo")
    }

    func testTapsFurtherApartThanTheWindowDoNotCombo() {
        let p = LumiMarkPhysics()
        let t0: Int64 = 10_000 * ms
        p.onTap(nowNs: t0)
        p.onTap(nowNs: t0 + 1_500 * ms)
        p.onTap(nowNs: t0 + 3_000 * ms)
        XCTAssertEqual(p.comboTimer, 0, accuracy: 0)
    }

    func testExpressionTimersFollowRealTimeWhenFramesDrop() {
        let p = LumiMarkPhysics()
        p.onTap(nowNs: 10_000 * ms)
        p.onTap(nowNs: 10_100 * ms)
        p.onTap(nowNs: 10_200 * ms)
        XCTAssertTrue(p.comboTimer > 0)
        for _ in 0..<22 { p.step(1 / 15, mood: .idle) }
        XCTAssertEqual(p.comboTimer, 0, accuracy: 0)
    }

    func testOnlyTheThirdTapGetsTheSpinningStarAndBurst() {
        let p = LumiMarkPhysics()
        for i in 0..<2 {
            p.onTap(nowNs: Int64(10_000 + i * 200) * ms)
            for _ in 0..<20 { p.step(0.01, mood: .idle) }
            XCTAssertEqual(p.comboTimer, 0, accuracy: 0)
            XCTAssertTrue(p.pose.starAngle >= -6 && p.pose.starAngle <= 10)
        }
        let height = p.pose.bodyDy
        p.onTap(nowNs: 10_400 * ms)
        p.step(0.01, mood: .idle)
        XCTAssertEqual(p.pose.bodyDy, height, accuracy: 0.5)
        XCTAssertTrue(p.comboTimer > 1.2 && p.sparkProgress < 0.02)
        var maxAngle: Float = 0
        var minY: Float = 0
        for _ in 0..<130 {
            p.step(0.01, mood: .idle)
            let a = p.pose
            maxAngle = max(maxAngle, a.starAngle)
            minY = min(minY, a.bodyDy)
            XCTAssertTrue(67.5 + a.bodyDy + a.starY - 37 * a.starSize >= -90)
            XCTAssertTrue(a.starY + 37 * a.starSize < (-81 + a.wickDy) * a.sy)
        }
        XCTAssertTrue(maxAngle > 175 && minY < -10)
        XCTAssertEqual(p.pose.starAngle, -6, accuracy: 0.1)
        XCTAssertEqual(p.comboTimer, 0, accuracy: 0)
        XCTAssertEqual(p.pose.bodyDy, 0, accuracy: 0.001)
        for _ in 0..<60 { p.step(0.01, mood: .idle) }
        XCTAssertTrue(p.idleWaitS(.idle) > 0)
    }

    func testLumiStaysUprightAfterTheCheerWhereverTheIdleLoopWas() {
        for mood in [LumiMood.idle, .empty, .welcome] {
            for before in 0...41 {
                let p = LumiMarkPhysics(initialMood: mood)
                p.skipIdle(Float(before) * 0.1)
                for i in 0..<3 { p.onTap(nowNs: Int64(10_000 + i * 200) * ms) }
                while p.comboTimer > 0 { p.step(0.01, mood: mood) }
                for _ in 0..<240 {
                    XCTAssertEqual(p.pose.leanDeg, 0, accuracy: 0.001, "\(mood), \(before)")
                    XCTAssertEqual(p.faceX, 0, accuracy: 0.001)
                    p.step(0.01, mood: mood)
                }
                for _ in 0..<70 { p.step(0.01, mood: mood) }
                XCTAssertTrue(p.faceX > 0, "the idle glance still comes back")
            }
        }
        let party = LumiMarkPhysics(initialMood: .party)
        party.skipIdle(5)
        for i in 0..<3 { party.onTap(nowNs: Int64(10_000 + i * 200) * ms) }
        for _ in 0..<200 { party.step(0.01, mood: .party) }
        XCTAssertEqual(party.spark, 0, accuracy: 0)
    }

    func testTapSoftensInFlightAndLandsBeforeTheSmileFades() {
        let p = LumiMarkPhysics()
        p.onTap()
        p.skipIdle(4.2)
        for _ in 0..<29 { p.step(0.01, mood: .idle) }
        XCTAssertTrue(p.pose.round > 0 && p.pose.drop > 0 && p.pose.bodyDy < 0)
        XCTAssertTrue(p.pose.cheeks > 0 && p.pose.joy == 1)
        for _ in 0..<21 { p.step(0.01, mood: .idle) }
        XCTAssertEqual(p.pose.bodyDy + p.pose.drop * p.pose.sy, 0, accuracy: 0.1)
        XCTAssertTrue(p.spark > 0 && p.pose.joy > 0.9)
    }

    func testPetFollowsTheHandAndOnlyRewardsACompletedHold() {
        for success in [false, true] {
            let p = LumiMarkPhysics()
            p.onHoldStart(-1)
            for _ in 0..<40 { p.step(0.01, mood: .idle) }
            XCTAssertTrue(p.pose.leanDeg < -3 && p.settled == 1)
            p.onHoldMove(1)
            for _ in 0..<40 { p.step(0.01, mood: .idle) }
            XCTAssertTrue(p.pose.leanDeg > 3)
            p.onHoldEnd(wasPetted: success)
            for _ in 0..<20 { p.step(0.01, mood: .idle) }
            XCTAssertEqual(success, p.spark > 0)
            XCTAssertEqual(success, p.pose.joy > 0)
            for _ in 0..<80 { p.step(0.01, mood: .idle) }
            XCTAssertEqual(p.pose.leanDeg, 0, accuracy: 0.001)
        }
    }

    func testAmbientExpressionsAndOnePartyGreetingWhenSimple() {
        func at(_ mood: LumiMood, _ time: Float) -> LumiMarkPhysics {
            let p = LumiMarkPhysics(initialMood: mood, lively: false)
            p.skipIdle(time - 0.01)
            p.step(0.01, mood: mood)
            return p
        }
        let early = at(.idle, 1.85)
        XCTAssertTrue(early.faceX > 0 && early.pose.leanDeg == 0)
        XCTAssertTrue(at(.empty, 2.1).pose.wonder > 0.9)
        let loading = at(.loading, 1.6)
        XCTAssertTrue(loading.pose.faceY < -3 && loading.pose.wonder == 1)
        XCTAssertEqual(loading.idleWaitS(.loading), 0, accuracy: 0)
        XCTAssertEqual(at(.error, 1.5).concern, 1, accuracy: 0)
        XCTAssertTrue(at(.party, 0.8).spark > 0)
        XCTAssertEqual(at(.party, 5).spark, 0, accuracy: 0)
    }

    // MARK: - LumiMarkLifeTest parity

    @discardableResult
    private func run(
        _ p: LumiMarkPhysics, mood: LumiMood, seconds: Float,
        at events: [(Float, () -> Void)] = [],
        each: (Float) -> Void = { _ in }
    ) -> Float {
        run(p, mood: mood, seconds: seconds, at: events, frame: nil, each: each)
    }

    @discardableResult
    private func run(
        _ p: LumiMarkPhysics, mood: LumiMood, seconds: Float,
        at events: [(Float, () -> Void)] = [],
        frame: (() -> Float)?,
        each: (Float) -> Void = { _ in }
    ) -> Float {
        let sorted = events.sorted { $0.0 < $1.0 }
        var idx = 0
        var t: Float = 0
        var awake: Float = 0
        let stepFn = frame ?? { self.dt }
        while t < seconds {
            while idx < sorted.count && sorted[idx].0 <= t {
                sorted[idx].1()
                idx += 1
            }
            let nextEvent = idx < sorted.count ? sorted[idx].0 : seconds
            let wait = min(p.idleWaitS(mood), nextEvent - t)
            if wait > 0 {
                p.skipIdle(wait)
                t += wait
                continue
            }
            let passed = stepFn()
            p.step(passed, mood: mood)
            each(t)
            t += passed
            awake += passed
        }
        return awake / seconds
    }

    private func drawn(_ p: LumiMarkPhysics) -> [Float] {
        [
            p.pose.sx * 68, p.pose.sy * 81, p.pose.bodyDy, p.pose.leanDeg,
            p.faceX + p.eyeDx, p.pose.faceY + p.eyeDy,
            p.pose.starX, p.pose.starY + p.pose.bodyDy, p.pose.starAngle,
            p.pose.bend, p.pose.wickDy, p.pose.puff * 10,
        ]
    }

    private func assertSmooth(
        _ name: String, mood: LumiMood, seconds: Float,
        touches: (LumiMarkPhysics) -> [(Float, () -> Void)]
    ) {
        let p = LumiMarkPhysics(initialMood: mood)
        var last: [Float]?
        run(p, mood: mood, seconds: seconds, at: touches(p)) { t in
            let now = self.drawn(p)
            if let before = last {
                for i in now.indices {
                    var d = abs(now[i] - before[i])
                    if i == 8 {
                        let rem = d.truncatingRemainder(dividingBy: 360)
                        d = min(rem, 360 - rem)
                    }
                    let most: Float = i == 8 ? 8 : 4
                    XCTAssertTrue(d < most, "\(name): part \(i) moves \(d) in the frame at \(t)")
                }
            }
            last = now
        }
    }

    func testLooksRestAndComeHomeBeforeLumiSleeps() {
        for looks in [LumiMarkLook.around, LumiMarkLook.search] {
            for (i, look) in looks.enumerated() {
                let next = looks[(i + 1) % looks.count]
                XCTAssertFalse(
                    look.x(200, wait: 0, ms: 95) == next.x(200, wait: 0, ms: 95)
                        && look.y(200, wait: 0, ms: 95) == next.y(200, wait: 0, ms: 95)
                        && look.blinks == next.blinks,
                    "look \(i) twice"
                )
                XCTAssertEqual(look.x(look.length, wait: 170, ms: 430), 0, accuracy: 0)
                XCTAssertEqual(look.y(look.length, wait: 170, ms: 430), 0, accuracy: 0)
                XCTAssertTrue(look.blinks.allSatisfy { $0 + 190 <= look.length })
                XCTAssertTrue(look.gap >= 1500)
            }
        }
        XCTAssertEqual(LumiMarkLook.cycle(LumiMarkLook.around), 23_400, accuracy: 0)
    }

    func testTheEyesGoFirstThenTheFaceThenTheBody() {
        let p = LumiMarkPhysics()
        var start: [Float] = [-1, -1, -1]
        run(p, mood: .idle, seconds: 3) { t in
            let face = p.faceX / 4.9
            let gone: [Float] = [(p.eyeDx + p.faceX) / 6.4, face, p.pose.leanDeg / 2.4]
            for i in 0...2 where start[i] < 0 && gone[i] > 0.5 { start[i] = t }
        }
        XCTAssertTrue(start[0] >= 1.8 && start[0] <= 1.95 && start[0] < start[1] - 0.05 && start[1] < start[2] - 0.05, "\(start)")
    }

    func testLumiSleepsBetweenItsMovesAndWakesForEveryOne() {
        let most: [(LumiMood, Float)] = [(.idle, 0.5), (.empty, 0.57), (.error, 0.7), (.party, 0.15)]
        for (mood, share) in most {
            let p = LumiMarkPhysics(initialMood: mood)
            var moved = 0
            var before: Float = 0
            let awake = run(p, mood: mood, seconds: 60) { _ in
                let now = abs(p.faceX) + abs(p.pose.faceY) + p.pose.lids
                if before < 0.3 && now >= 0.3 { moved += 1 }
                before = now
            }
            XCTAssertTrue(awake < share, "\(mood) is awake \(awake)")
            XCTAssertTrue(moved >= (mood == .error ? 1 : 12), "\(mood) moved \(moved) times")
        }
        XCTAssertEqual(LumiMarkPhysics(initialMood: .loading).idleWaitS(.loading), 0, accuracy: 0)
    }

    func testLoadingTossesTheStarAndCatchesIt() {
        let p = LumiMarkPhysics(initialMood: .loading)
        var sides: [Bool] = []
        var highest: Float = 0
        var turned: Float = 0
        var restY: Float = .nan
        run(p, mood: .loading, seconds: 6) { t in
            let u = t.truncatingRemainder(dividingBy: 1.5)
            if restY.isNaN { restY = p.pose.starY }
            if abs(u - 0.54) < 0.001 || (u >= 0.54 && u < 0.54 + self.dt) { sides.append(p.pose.starX > 9.67) }
            highest = min(highest, p.pose.starY - restY)
            turned = max(turned, abs(p.pose.starAngle))
            XCTAssertTrue(p.pose.starY + 37 * p.pose.starSize <= (-81 + p.pose.wickDy) * p.pose.sy - 3.9, "\(t)")
        }
        XCTAssertEqual([false, true, true, false], Array(sides.prefix(4)))
        XCTAssertTrue(highest < -7, "\(highest)")
        XCTAssertTrue(turned > 330, "\(turned)")
    }

    func testASighGoesTheOtherWayNextTime() {
        let p = LumiMarkPhysics(initialMood: .error)
        var at: [Float] = [0, 0]
        run(p, mood: .error, seconds: 13) { t in
            if t >= 2.5 && t <= 2.52 { at[0] = p.faceX }
            if t >= 9.3 && t <= 9.32 { at[1] = p.faceX }
        }
        XCTAssertTrue(at[0] < -1.5 && at[1] > 3.5, "\(at)")
        XCTAssertEqual(
            LumiMarkPhysics(initialMood: .error, lively: false).faceX,
            LumiMarkPhysics(initialMood: .error).faceX,
            accuracy: 0
        )
    }

    func testTheBodyGivesAsTheFingerLandsAndComesBackFromAScroll() {
        let p = LumiMarkPhysics()
        p.onPress(1)
        XCTAssertEqual(p.idleWaitS(.idle), 0, accuracy: 0, "a finger wakes it")
        for _ in 0..<8 { p.step(dt, mood: .idle) }
        XCTAssertTrue(p.pose.sy < 0.97 && p.pose.sx > 1.02 && p.pose.leanDeg < -1)
        p.onRelease()
        for _ in 0..<120 {
            p.step(dt, mood: .idle)
            XCTAssertEqual(p.pose.joy, 0, accuracy: 0)
            XCTAssertEqual(p.pose.round, 0, accuracy: 0)
        }
        XCTAssertEqual(p.pose.sy, 1, accuracy: 0.003)
    }

    func testAPressedLumiLeavesTheGroundSooner() {
        func leaves(_ pressed: Bool) -> Int {
            let p = LumiMarkPhysics()
            if pressed {
                p.onPress(0)
                for _ in 0..<10 { p.step(dt, mood: .idle) }
            }
            p.onTap(nowNs: 10_000 * ms)
            p.onRelease()
            for i in 1...60 {
                p.step(dt, mood: .idle)
                if p.pose.bodyDy + p.pose.drop * p.pose.sy < -1 { return i }
            }
            return -1
        }
        let a = leaves(true), b = leaves(false)
        XCTAssertTrue(a >= 1 && a <= b - 5, "\(a) \(b)")
    }

    func testNoTouchMakesLumiJump() {
        func pressEvents(_ p: LumiMarkPhysics, at: Float, up: Float, x: Float = 0.3) -> [(Float, () -> Void)] {
            let clock = Int64(at * 1000) * ms
            return [
                (at, { p.onPress(x) }),
                (up, { p.onTap(nowNs: 10_000_000_000 + clock); p.onRelease() }),
            ]
        }
        for mood in [LumiMood.idle, .empty, .loading, .error, .party] {
            assertSmooth("\(mood) alone", mood: mood, seconds: 30) { _ in [] }
            for gap in 0...18 {
                assertSmooth("\(mood), again after \(gap * 50) ms", mood: mood, seconds: 5) { p in
                    let first = 1.55 + Float(gap) * 0.11
                    return pressEvents(p, at: first, up: first + 0.08)
                        + pressEvents(p, at: first + 0.1 + Float(gap) * 0.05, up: first + 0.15 + Float(gap) * 0.05, x: -0.5)
                }
            }
            assertSmooth("\(mood), held", mood: mood, seconds: 6) { p in
                [
                    (2.0, { p.onPress(-0.4) }),
                    (2.4, { p.onHoldStart(-0.4) }),
                    (2.9, { p.onHoldMove(0.6) }),
                    (3.4, { p.onHoldEnd(wasPetted: true); p.onRelease() }),
                    (4.1, { p.onPress(0.5) }),
                    (4.2, { p.onRelease() }),
                ]
            }
        }
    }

    func testTheCheerStartsAndEndsWithoutAJump() {
        let gaps: [Float] = (5...27).map { Float($0) * 0.02 } + [1, 1.1, 1.2]
        for mood in LumiMood.allCases {
            for gap in gaps {
                let p = LumiMarkPhysics(initialMood: mood)
                var last: [Float]?
                let touches: [(Float, () -> Void)] = (0...5).map { i in
                    let at = 2 + Float(i) * gap
                    return (at, { p.onPress(0); p.onTap(nowNs: (10_000 + Int64(Float(i) * gap * 1000)) * self.ms); p.onRelease() })
                }
                run(p, mood: mood, seconds: 9, at: touches) { t in
                    let now = self.drawn(p)
                    if let b = last {
                        for i in [0, 1, 2, 3, 4, 5, 9, 10] {
                            if !(abs(now[i] - b[i]) < 4) {
                                XCTFail("\(mood), gap \(gap), part \(i) at \(t)")
                                return
                            }
                        }
                    }
                    last = now
                }
            }
        }
    }

    private func uneven(_ seed: Int) -> () -> Float {
        var state = UInt64(seed + 1) &* 6364136223846793005 &+ 1442695040888963407
        let slow: [Float] = [0.017, 0.025, 0.033, 0.05, 0.1]
        return {
            state = state &* 6364136223846793005 &+ 1442695040888963407
            if (state >> 32) % 12 == 0 {
                state = state &* 6364136223846793005 &+ 1442695040888963407
                return slow[Int((state >> 32) % 5)]
            }
            return self.dt
        }
    }

    func testTheStarStaysOnTopOfItsTuftAndInsideItsSlotHoweverUnevenTheFrames() {
        for lively in [false, true] {
            for size in LumiBodySize.allCases {
                for hat in ["none", "sailor", "acorn", "nightcap"] {
                    let look = LumiAppearance(accessoryId: hat, sizeId: size.id)
                    for mood in [LumiMood.idle, .loading, .error] {
                        for seed in 0...11 {
                            let p = LumiMarkPhysics(initialMood: mood, appearance: look, lively: lively)
                            let pace: Float = [0.37, 0.29, 0.21][seed % 3]
                            let apart: Int64 = seed % 2 == 0 ? 1500 : Int64(pace * 1000)
                            let taps: [(Float, () -> Void)] = (0...15).map { i in
                                let at = 1 + Float(i) * pace
                                return (at, {
                                    p.onPress(i % 2 == 0 ? 1 : -1)
                                    p.onTap(nowNs: (10_000 + Int64(i) * apart) * self.ms)
                                    p.onRelease()
                                })
                            }
                            run(p, mood: mood, seconds: 9, at: taps, frame: seed < 3 ? nil : uneven(seed)) { t in
                                let a = p.pose
                                let tip = (-81 + a.wickDy - look.accessory.liftAt(a.sy)) * a.sy
                                if !(a.starSize > 0.45) {
                                    XCTFail("lively \(lively) \(size) \(hat) \(mood) \(seed) at \(t): \(a.starSize)")
                                }
                                if hat == "none" && !(-(tip + a.bodyDy) <= 106) {
                                    XCTFail("lively \(lively) \(size) \(hat) \(mood) \(seed) at \(t): tuft height")
                                }
                                if !(a.starY + 37 * a.starSize < tip) {
                                    XCTFail("lively \(lively) \(size) \(hat) \(mood) \(seed) at \(t): star overlaps tuft")
                                }
                                if !(67.5 + a.bodyDy + a.starY - 37 * a.starSize >= -look.artworkWidth / 2) {
                                    XCTFail("lively \(lively) \(size) \(hat) \(mood) \(seed) at \(t): star clips top")
                                }
                                if !(abs(p.eyeDx) <= 3.8 && abs(p.eyeDy) <= 3) {
                                    XCTFail("lively \(lively) \(size) \(hat) \(mood) \(seed) at \(t): eye offset")
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    func testASlowFrameNeverThrowsTheStar() {
        for slow: Float in [0.017, 0.025, 0.033, 0.05, 0.1] {
            for moment in stride(from: 0, through: 175, by: 5) {
                func highest(_ late: Bool) -> Float {
                    let p = LumiMarkPhysics(initialMood: .loading)
                    var n = 0
                    var most: Float = 0
                    run(p, mood: .loading, seconds: 3, frame: {
                        let cur = n
                        n += 1
                        return (late && cur == 60 + moment) ? slow : self.dt
                    }) { _ in
                        most = max(most, (-81 + p.pose.wickDy) * p.pose.sy - p.pose.starY - 37 * p.pose.starSize)
                    }
                    return most
                }
                XCTAssertEqual(highest(true), highest(false), accuracy: 2.5, "\(slow) after \(moment) frames")
            }
        }
    }

    func testATouchStopsTheTossedStarsTurnTheShortWay() {
        for moment in 0...20 {
            let p = LumiMarkPhysics(initialMood: .loading)
            let down: Float = 4.3 + Float(moment) * 0.055
            var before: Float = .nan
            var after: Float = 0
            run(p, mood: .loading, seconds: 9, at: [(down, { p.onPress(0); p.onHoldStart(0) })]) { t in
                let angle = p.pose.starAngle
                if !before.isNaN {
                    let d = abs(angle - before).truncatingRemainder(dividingBy: 360)
                    XCTAssertTrue(min(d, 360 - d) < 12, "down at \(down): \(d) at \(t)")
                }
                before = angle
                if t > down + 1 { after = max(after, abs(angle + 6)) }
            }
            XCTAssertTrue(after < 6, "still turning under the hand: \(after)")
        }
    }

    func testAFrownIsBackBeforeLumiSleepsAgain() {
        for hat in ["none", "sailor", "acorn"] {
            let p = LumiMarkPhysics(initialMood: .error, appearance: LumiAppearance(accessoryId: hat))
            for i in 0..<3 { p.onTap(nowNs: Int64(10_000 + i * 200) * ms) }
            for _ in 0..<200 {
                p.step(dt, mood: .error)
                if p.idleWaitS(.error) > 0 { XCTAssertEqual(p.concern, 0.62, accuracy: 0.01, hat) }
            }
        }
    }

    func testATapDuringTheCheerLeavesNoHalfAHopBehind() {
        for mood in LumiMood.allCases {
            for late: Float in [0.2, 0.5, 0.8, 0.95, 1.1, 1.2] {
                let p = LumiMarkPhysics(initialMood: mood)
                var touches: [(Float, () -> Void)] = (0...2).map { i in
                    (2 + Float(i) * 0.25, { p.onPress(0); p.onTap(nowNs: Int64(10_000 + i * 250) * self.ms); p.onRelease() })
                }
                touches.append((2.5 + late, { p.onPress(0.3); p.onTap(nowNs: 12_500 * self.ms); p.onRelease() }))
                var last: [Float]?
                run(p, mood: mood, seconds: 6, at: touches) { t in
                    let now = self.drawn(p)
                    if let b = last {
                        for i in [0, 1, 2, 3, 4, 5, 9, 10] {
                            XCTAssertTrue(abs(now[i] - b[i]) < 4, "\(mood), tap \(late) into it, part \(i) at \(t)")
                        }
                    }
                    last = now
                }
            }
        }
    }

    // MARK: - LumiLineupTest parity (`OneLumiSpec.lean`)

    func testOneLumiLineupMatchesSpec() {
        let app = LumiPage(host: "activity", page: "app")
        let home = LumiPage(host: "screen", page: "home")
        let library = LumiPage(host: "screen", page: "library")

        let header = LumiSpot(depth: .frame, pages: [app, home])
        let failed = LumiSpot(depth: .page, pages: [app, home])
        let party = LumiSpot(depth: .over, pages: [app])
        let update = LumiSpot(depth: .over, pages: [app])
        let films = LumiSpot(depth: .page, pages: [app, library, LumiPage(host: "tabs", page: "films")])
        let series = LumiSpot(depth: .page, pages: [app, library, LumiPage(host: "tabs", page: "series")])
        let curtain = LumiSpot(depth: .curtain, pages: [app])
        let stage = LumiSpot(depth: .curtain, pages: [LumiPage(host: "activity", page: "player")])
        let all = [header, failed, party, update, films, series, curtain, stage]

        func line(_ spots: LumiSpot...) -> LumiLineup {
            let l = LumiLineup()
            for s in spots { l.arrive(s) }
            return l
        }
        func shown(_ l: LumiLineup) -> [ObjectIdentifier] {
            all.filter { l.shows($0) }.map(ObjectIdentifier.init)
        }
        func ids(_ spots: LumiSpot...) -> [ObjectIdentifier] {
            spots.map(ObjectIdentifier.init)
        }

        // The latest stays and the one before comes back
        let l1 = line(header)
        XCTAssertEqual(shown(l1), ids(header))
        l1.arrive(failed); XCTAssertEqual(shown(l1), ids(failed))
        l1.arrive(party); XCTAssertEqual(shown(l1), ids(party))
        l1.leave(party); XCTAssertEqual(shown(l1), ids(failed))
        l1.leave(failed); XCTAssertEqual(shown(l1), ids(header))

        // Header never hides a guest laid out first
        XCTAssertEqual(shown(line(failed, header)), ids(failed))
        XCTAssertEqual(shown(line(failed, party, header)), ids(party))

        // Sheet keeps its Lumi when page behind gets one
        let l2 = line(header, party, failed)
        XCTAssertEqual(shown(l2), ids(party))
        l2.leave(party); XCTAssertEqual(shown(l2), ids(failed))
        XCTAssertEqual(shown(line(party, update, failed)), ids(update))

        // Loading curtain keeps its Lumi when page behind gets one
        let l3 = line(header, curtain, failed)
        XCTAssertEqual(shown(l3), ids(curtain))
        l3.leave(curtain); XCTAssertEqual(shown(l3), ids(failed))
        XCTAssertEqual(shown(line(update, curtain)), ids(update))

        // Player and Home leave each other's alone
        XCTAssertEqual(shown(line(header, stage)), ids(header, stage))
        XCTAssertEqual(shown(line(stage, header, failed)), ids(failed, stage))

        // Two pages mid-swipe keep theirs and a sheet hides both
        let l4 = line(films, series)
        XCTAssertEqual(shown(l4), ids(films, series))
        l4.arrive(update); XCTAssertEqual(shown(l4), ids(update))
        l4.leave(update); XCTAssertEqual(shown(l4), ids(films, series))
        XCTAssertEqual(shown(line(header, films)), ids(header, films))

        // Scrolling moves nothing and leaving in middle is forgotten
        let l5 = line(header, failed, party)
        l5.arrive(failed); XCTAssertEqual(shown(l5), ids(party))
        l5.leave(failed); l5.leave(failed); XCTAssertEqual(shown(l5), ids(party))
        l5.leave(party); XCTAssertEqual(shown(l5), ids(header))
        XCTAssertFalse(l5.has(failed))

        // Off-screen never shows
        let empty = LumiLineup()
        XCTAssertFalse(empty.shows(failed))
        let l6 = line(header, party)
        XCTAssertFalse(l6.shows(failed))
        XCTAssertFalse(l6.shows(header))
        l6.leave(header)
        XCTAssertFalse(l6.shows(header))
        XCTAssertEqual(shown(l6), ids(party))

        // Fade actions
        XCTAssertEqual(LumiFadeAction.snapOff, lumiFadeAction(wasOnScreen: true, onScreen: false))
        XCTAssertEqual(LumiFadeAction.snapOff, lumiFadeAction(wasOnScreen: false, onScreen: false))
        XCTAssertEqual(LumiFadeAction.snap, lumiFadeAction(wasOnScreen: false, onScreen: true))
        XCTAssertEqual(LumiFadeAction.animate, lumiFadeAction(wasOnScreen: true, onScreen: true))
    }

    func testClippedSheetMarkFreesLineupAndCancelledLeavingRestoresMark() {
        let lineup = LumiLineup()
        let home = LumiPresence()
        let party = LumiPresence()

        XCTAssertTrue(home.mount(lineup: lineup, depth: .page, pages: [], leaving: false))
        XCTAssertTrue(party.mount(lineup: lineup, depth: .over, pages: [], leaving: false))
        XCTAssertFalse(lineup.shows(home.spot!))
        XCTAssertTrue(lineup.shows(party.spot!))

        // Scrolling the Watch Party mark out of the sheet's viewport leaves the lineup and lets Home's mark show.
        let clipped = party.setScrollVisible(false)
        XCTAssertEqual(clipped, LumiPresence.Transition(action: .snapOff, nowOnScreen: false, nowShows: false))
        XCTAssertFalse(lineup.has(party.spot!))
        XCTAssertTrue(lineup.shows(home.spot!))

        // Scrolling back in re-registers the sheet mark and hides Home's mark again.
        let returned = party.setScrollVisible(true)
        XCTAssertEqual(returned, LumiPresence.Transition(action: .snap, nowOnScreen: true, nowShows: true))
        XCTAssertTrue(lineup.shows(party.spot!))
        XCTAssertFalse(lineup.shows(home.spot!))

        // Explicit leaving: true removes the mark; cancelling back to false restores it without a geometry change.
        let out = party.setLeaving(true)
        XCTAssertEqual(out, LumiPresence.Transition(action: .snapOff, nowOnScreen: false, nowShows: false))
        XCTAssertFalse(lineup.has(party.spot!))
        XCTAssertTrue(lineup.shows(home.spot!))

        let cancelled = party.setLeaving(false)
        XCTAssertEqual(cancelled, LumiPresence.Transition(action: .snap, nowOnScreen: true, nowShows: true))
        XCTAssertTrue(lineup.shows(party.spot!))
        XCTAssertFalse(lineup.shows(home.spot!))

        // If clipped while leaving is false -> true -> false, staying clipped keeps it out of the lineup.
        _ = party.setGeoVisible(false)
        XCTAssertNil(party.setLeaving(true))
        XCTAssertNil(party.setLeaving(false))
        XCTAssertFalse(lineup.has(party.spot!))
        XCTAssertTrue(lineup.shows(home.spot!))

        party.unmount()
        home.unmount()
        XCTAssertTrue(lineup.line.isEmpty)
    }
}
