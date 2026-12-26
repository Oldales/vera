import CoreGraphics
import Foundation
import SwiftUI
import XCTest
@testable import Dxbi

/**
 * Mirrors Android's `LumiFlarePoseTest.kt`, `LumiMoodFaceTest.kt`, and `LumiLifeTest.kt`,
 * plus renders Lumi visual verification sheets into `VERA_SHOTS` so every body, star, eye,
 * smile, size, hat, ear/wing, glasses, mood, and stage expression is inspected visually.
 */
@MainActor
final class LumiFlarePoseTests: XCTestCase {
    private let unit: Float = 390 * 0.74 / 136
    private let dt: Float = 1 / 120

    private func frame(_ pose: LumiFlarePose, _ t: Float, accessory: String = "none") {
        let hat = LumiCatalog.accessoryOf(accessory)
        pose.sample(t, fitted: hat.coversWick)
        pose.placeStar(
            t, cx: 195, apex: 267.55, scale: 1, unit: unit, lift: hat.fittedCrownLift,
            bodyX: 195, bodyY: 768 - unit + pose.dy * unit, bodySX: pose.sx, bodySY: pose.sy, rotation: pose.tilt
        )
    }

    // MARK: - LumiFlarePoseTest parity

    func testRoundLightBrakesAndHoldsBeforeBurst() {
        let pose = LumiFlarePose()
        var previous: Float = 0
        for ms in 0...1280 {
            frame(pose, Float(ms) / 1000)
            XCTAssertTrue(pose.approach >= previous - 0.000002)
            previous = pose.approach
        }
        for ms in 1280...1480 {
            frame(pose, Float(ms) / 1000)
            XCTAssertEqual(pose.approach, 1, accuracy: 0)
            XCTAssertEqual(pose.emberRadius, 13.8, accuracy: 0)
            XCTAssertEqual(pose.emberAlpha, 1, accuracy: 0)
        }
        frame(pose, 1.87)
        XCTAssertEqual(pose.emberAlpha, 0, accuracy: 0)
        XCTAssertEqual(pose.dy * unit, 30.0733, accuracy: 0.001)
        XCTAssertEqual(pose.lids, 0.9873, accuracy: 0.001)
        XCTAssertEqual(pose.radius, 0, accuracy: 0.00001)
    }

    func testLumiReachesHoldsItsBreathAndStartsAtTheBurst() {
        let pose = LumiFlarePose()
        func check(_ t: Float, _ sx: Float, _ sy: Float, _ startled: Float, _ lit: Float) {
            frame(pose, t)
            XCTAssertEqual(pose.sx, sx, accuracy: 0.0002)
            XCTAssertEqual(pose.sy, sy, accuracy: 0.0002)
            XCTAssertEqual(pose.startled, startled, accuracy: 0.0002)
            XCTAssertEqual(pose.litTop, lit, accuracy: 0.0002)
        }
        check(1.20, 0.9800, 1.0360, 0, 0.3362)
        check(1.52, 1.0520, 0.9340, 0, 0.4919)
        check(1.68, 0.9640, 1.0660, 1, 0.4354)
        XCTAssertEqual(pose.lids, 0, accuracy: 0, "the eyes stay open for the burst")
        check(1.87, 1.0439, 0.9382, 0.0055, 0.92)
        XCTAssertEqual(pose.litAll, 0.85, accuracy: 0)
    }

    func testTheStarBouncesOnceAndTheLightLeavesNothingBehind() {
        let pose = LumiFlarePose()
        for ms in 2870...4600 {
            pose.sample(Float(ms) / 1000, fitted: false)
            if ms <= 2994 || ms >= 3371 {
                XCTAssertEqual(pose.hop, 0, accuracy: 0.001, "\(ms)")
            } else {
                XCTAssertTrue(pose.hop >= 0, "\(ms)")
            }
        }
        frame(pose, 3.1825)
        XCTAssertEqual(pose.hop, 9.5, accuracy: 0.001)
        frame(pose, 4)
        XCTAssertEqual(pose.litTop + pose.litAll + pose.litNear, 0, accuracy: 0)
        for ms in stride(from: 0, through: 6000, by: 40) {
            pose.sample(Float(ms) / 1000, fitted: false, calm: true)
            XCTAssertEqual(pose.litTop + pose.litAll + pose.litNear, 0, accuracy: 0, "no light in Calm")
        }
    }

    func testFirstStudyCoordinatesAndExpressions() {
        let pose = LumiFlarePose()
        func check(_ t: Float, _ x: Float, _ y: Float, _ angle: Float, hat: String = "none") {
            frame(pose, t, accessory: hat)
            XCTAssertEqual(pose.starX, x, accuracy: 0.003)
            XCTAssertEqual(pose.starY, y, accuracy: 0.003)
            XCTAssertEqual(pose.angle, angle, accuracy: 0.003)
        }
        check(2.04, 195, 256.1426, -94.1496)
        XCTAssertEqual(pose.radius, 1.8013, accuracy: 0.001)
        check(2.60, 199.4341, 320.5565, -0.86)
        XCTAssertEqual(pose.wonder, 1, accuracy: 0)
        XCTAssertEqual(pose.litNear, 0.3716, accuracy: 0.001)
        check(2.87, 215.5286, 518.3489, -6)
        check(2.95, 225.9033, 550.8956, -3.6824)
        XCTAssertEqual(pose.wickDy, 5.5014, accuracy: 0.001)
        XCTAssertEqual(pose.sy, 0.8813, accuracy: 0.001)
        check(3.13, 223.5293, 492.2520, -3.8668)
        XCTAssertEqual(pose.hop, 8.7552, accuracy: 0.001)
        XCTAssertEqual(pose.joy, 1, accuracy: 0)
        XCTAssertEqual(pose.lids, 1, accuracy: 0)
        check(3.425, 214.9734, 528.7687, -6.0237)
        check(3.28, 212.7669, 488.5373, -6.5324, hat: "sailor")
        check(3.28, 212.6834, 477.5466, -6.5324, hat: "acorn")
        for hat in ["beret", "nightcap"] { check(2.95, 225.9033, 550.8956, -3.6824, hat: hat) }
    }

    func testRestingTipKeepsClearThroughDragAndCalm() {
        let pose = LumiFlarePose()
        for lift: Float in [0, 4, 9] {
            for rotation: Float in [-8, 0, 8] {
                pose.sample(6, fitted: lift > 0, calm: true)
                pose.placeStar(
                    6, cx: 195, apex: 267.55, scale: 1, unit: unit, lift: lift,
                    bodyX: 188, bodyY: 760, bodySX: 1.07, bodySY: 0.94, rotation: rotation
                )
                let a = rotation * Float.pi / 180
                let wickY = 760 + (13 * 1.07 * sinf(a) - (81 + lift) * 0.94 * cosf(a)) * unit
                let lowerTip = pose.starY + 37 * pose.radius * cosf(pose.angle * Float.pi / 180)
                XCTAssertEqual((wickY - lowerTip) / unit, 4, accuracy: 0.001)
            }
        }
        XCTAssertTrue(0.62 * 0.72 * LumiFlarePose.beam < 0.09)
    }

    func testSlowFramesStayOnTimeAndHandoffCannotCountTheSameFrameTwice() {
        let flare = LumiStagePhysics(flareMode: true)
        let baseline: Int64 = 1_000_000_000
        flare.advanceTo(baseline)
        for i in 1...41 {
            let now = baseline + Int64(i) * 70_000_000
            XCTAssertTrue(flare.advanceTo(now))
            XCTAssertFalse(flare.advanceTo(now))
        }
        XCTAssertEqual(flare.introElapsed, LumiFlarePose.land, accuracy: 0.00001)
        flare.advanceTo(baseline + 5_000_000_000)
        XCTAssertEqual(flare.introElapsed, LumiFlarePose.land + 0.08, accuracy: 0.00001)
        let classic = LumiStagePhysics()
        classic.advanceTo(baseline)
        classic.advanceTo(baseline + 70_000_000)
        XCTAssertEqual(classic.introElapsed, 0.04, accuracy: 0.00001)
    }

    func testReplayStartsWithTheSameBodyAndNoOldStar() {
        let pose = LumiFlarePose()
        let stage = LumiStagePhysics(flareMode: true)
        for _ in 0..<200 { stage.step(0.016) }
        stage.replayIntro()
        pose.sample(stage.introElapsed, fitted: false, dip: 1)
        let start = [pose.dy, pose.sx, pose.sy, pose.tilt, pose.tip]
        for _ in 0..<12 { stage.step(0.016) }
        frame(pose, stage.introElapsed)
        let end = [pose.dy, pose.sx, pose.sy, pose.tilt, pose.tip]
        for i in start.indices {
            XCTAssertEqual(end[i], start[i], accuracy: 0.0001)
        }
        XCTAssertEqual(pose.radius, 0, accuracy: 0.00001)
    }

    // MARK: - LumiMoodFaceTest parity

    private func runMood(_ face: LumiMoodFace, _ reaction: LumiStageReaction, ms: Int, each: () -> Void = {}) {
        for _ in 0..<ms {
            face.step(reaction, dt: 0.001)
            each()
        }
    }

    func testEachMoodArrivesAndLeavesOnTheGuidesTimes() {
        let specs: [(LumiStageReaction, Int, Int)] = [(.happy, 185, 265), (.irritated, 145, 280), (.sad, 355, 390)]
        for (reaction, enter, release) in specs {
            let face = LumiMoodFace()
            let part: LumiMoodFace.Part = reaction == .sad ? face.sad : (reaction == .irritated ? face.irritated : face.happy)
            let drop: Float = reaction == .sad ? 4 : (reaction == .irritated ? 1 : 0)
            runMood(face, reaction, ms: enter / 2)
            XCTAssertEqual(part.eye, 0.5, accuracy: 0.01)
            XCTAssertTrue(part.eye > part.lift && part.lift > part.mouth)
            runMood(face, reaction, ms: enter - enter / 2 - 10)
            XCTAssertTrue(part.eye < 1)
            runMood(face, reaction, ms: 11)
            XCTAssertEqual(part.eye, 1, accuracy: 0.0001)
            XCTAssertEqual(part.mouth, 1, accuracy: 0.0001)
            XCTAssertEqual(face.rest, drop == 0 ? 1 : 0, accuracy: 0.0001)
            XCTAssertEqual(face.drop, drop, accuracy: 0.0001)
            runMood(face, reaction, ms: 4000)
            XCTAssertEqual(part.eye, 1, accuracy: 0)
            runMood(face, .awe, ms: release / 2)
            XCTAssertEqual(part.eye, 0.5, accuracy: 0.015)
            XCTAssertEqual(part.eye, part.mouth, accuracy: 0.0001)
            runMood(face, .awe, ms: release / 2 + 1)
            XCTAssertEqual(face.rest, 1, accuracy: 0.0001)
            XCTAssertEqual(face.drop, 0, accuracy: 0.0001)
        }
    }

    func testIrritatedHandsOverToSadWithoutAJump() {
        for held in [20, 60, 100, 145, 900] {
            let face = LumiMoodFace()
            runMood(face, .irritated, ms: held)
            var eyes = face.irritated.eye
            var mouth = face.irritated.mouth
            let smile = 1 - mouth
            runMood(face, .sad, ms: 500) {
                let a = face.irritated
                let b = face.sad
                XCTAssertTrue(a.eye + b.eye <= 1.0001 && a.mouth + b.mouth <= 1.0001)
                XCTAssertTrue(1 - a.mouth - b.mouth <= smile + 0.0001)
                XCTAssertTrue(abs(a.eye - eyes) < 0.02 && abs(a.mouth - mouth) < 0.02)
                eyes = a.eye
                mouth = a.mouth
            }
            XCTAssertEqual(face.irritated.eye, 0, accuracy: 0)
            XCTAssertEqual(face.sad.mouth, 1, accuracy: 0)
        }
    }

    func testPokesCycleTheFacesOnEveryStage() {
        for style in ["lumi", "lumi_flare", "lumi_spiral"] {
            let stage = LumiStagePhysics.forStyle(style)
            stage.setPreviewState(.awe)
            func settle(_ s: Float) { for _ in 0..<Int(s * 100) { stage.step(0.01) } }
            stage.pokeDome()
            XCTAssertEqual(stage.mood.happy.eye, 0, accuracy: 0, style)
            settle(0.5); XCTAssertEqual(stage.mood.happy.eye, 1, accuracy: 0, style)
            stage.pokeDome()
            settle(0.5); XCTAssertEqual(stage.mood.irritated.eye, 1, accuracy: 0, style)
            stage.pokeDome()
            settle(0.5); XCTAssertEqual(stage.mood.sad.eye, 1, accuracy: 0, style)
            XCTAssertEqual(stage.mood.irritated.eye, 0, accuracy: 0, style)
            stage.pokeDome()
            settle(0.5); XCTAssertEqual(stage.mood.happy.eye, 1, accuracy: 0, style)
            XCTAssertEqual(stage.mood.rest, 1, accuracy: 0, style)
            stage.pokeDome()
            settle(5)
            XCTAssertEqual(stage.reaction, .awe, style)
            XCTAssertEqual(stage.mood.rest, 1, accuracy: 0, style)
        }
    }

    // MARK: - LumiLifeTest parity

    private func beat(_ value: (Float) -> Float) -> (Int, Int) {
        var start = -1
        var peak = 0
        var most: Float = 0
        for ms in 0...240 {
            let v = value(Float(ms) / 1000)
            if start < 0 && v > 0.0001 { start = ms }
            if v > most + 1e-6 {
                most = v
                peak = ms
            }
        }
        return (start, peak)
    }

    func testTheBlowGoesFromTheTuftToTheCheeks() {
        let c = LumiCatch()
        let parts = [
            beat { s in c.sample(s, size: .default); return c.wick },
            beat { s in c.sample(s, size: .default); return -c.sy },
            beat { s in c.sample(s, size: .default); return c.face },
            beat { s in c.sample(s, size: .default); return c.cheeks },
        ]
        for i in 0..<(parts.count - 1) {
            XCTAssertTrue(parts[i].0 < parts[i + 1].0)
            XCTAssertTrue(parts[i].1 < parts[i + 1].1)
            XCTAssertTrue(parts[i + 1].0 < parts[i].1)
        }
        let f = LumiFlarePose()
        let flareParts = [
            beat { s in f.sample(LumiFlarePose.land + s, fitted: false); return f.wickDy },
            beat { s in f.sample(LumiFlarePose.land + s, fitted: false); return 1 - f.sy },
            beat { s in f.sample(LumiFlarePose.land + s, fitted: false); return f.faceY },
            beat { s in f.sample(LumiFlarePose.land + s, fitted: false); return f.puff - 1 },
        ]
        for i in 0..<(flareParts.count - 1) {
            XCTAssertTrue(flareParts[i].0 < flareParts[i + 1].0)
            XCTAssertTrue(flareParts[i].1 < flareParts[i + 1].1)
            XCTAssertTrue(flareParts[i + 1].0 < flareParts[i].1)
        }
    }

    func testTheTuftTrailsSwingsPastAndSettles() {
        let t = LumiTuft()
        var now: Float = 0
        var most: Float = 0
        var past: Float = 0
        func run(_ seconds: Float, x: (Float) -> Float) {
            let from = now
            while now < from + seconds {
                now += dt
                t.follow(now: now, cx: x(now - from), cy: -81, loose: 1)
                most = min(most, t.x)
                past = max(past, t.x)
            }
        }
        run(0.1) { _ in 0 }
        XCTAssertEqual(t.x, 0, accuracy: 0)
        run(0.25) { 14 * smoothstep($0 / 0.25) }
        XCTAssertTrue(most < -1, "\(most)")
        run(3) { _ in 14 }
        XCTAssertTrue(past > 0.5, "\(past)")
        XCTAssertEqual(t.x, 0, accuracy: 0.02)
        XCTAssertEqual(t.y, 0, accuracy: 0.02)
    }

    func testNoTwoSpiralLoopsInARowAreAlikeAndEachComesHome() {
        let choreo = LumiSpiralChoreo()
        let p = LumiSpiralChoreo.Pose()
        func trace(_ cycle: Int) -> [Float] {
            let loop = LumiSpiralChoreo.loopAt((Float(cycle) + 0.5) * LumiSpiralChoreo.cycleMs / 1000)
            return [1500, 1875, 2200, LumiSpiralChoreo.home + 300].flatMap { (ms: Float) -> [Float] in
                choreo.pose(ms, out: p, loop: loop)
                return [p.starX, p.starY, p.joy]
            }
        }
        for cycle in 0...11 {
            XCTAssertNotEqual(trace(cycle), trace(cycle + 1))
        }
        XCTAssertEqual(0, LumiSpiralChoreo.loopAt(0))
        let same = LumiSpiralChoreo.Pose()
        for loop in 0...4 {
            for ms: Float in [0, 429, LumiSpiralChoreo.home + 1, LumiSpiralChoreo.home + 900] {
                choreo.pose(ms, out: p, loop: loop)
                choreo.pose(ms, out: same)
                XCTAssertEqual(p.starX, same.starX, accuracy: 0.2)
                XCTAssertEqual(p.starY, same.starY, accuracy: 0.2)
            }
        }
    }

    // MARK: - Visual verification sheets (rendered to VERA_SHOTS for side-by-side inspection)

    func testLumiVisualSheets() throws {
        try renderSheet("lumi-sheet-looks", content: looksSheet)
        try renderSheet("lumi-sheet-wardrobe", content: wardrobeSheet)
        try renderSheet("lumi-sheet-moods", content: moodsSheet)
    }

    private func renderSheet<V: View>(_ name: String, content: V) throws {
        let wrapped = content
            .frame(width: 393)
            .padding(.vertical, 16)
            .font(VeraType.body.font)
            .foregroundStyle(Dx.text)
            .background(Dx.ground)
            .environment(\.colorScheme, .dark)
        let renderer = ImageRenderer(content: wrapped)
        renderer.scale = 3
        let png = try XCTUnwrap(renderer.uiImage?.pngData())
        XCTAssertGreaterThan(png.count, 4000, "\(name) rendered empty")
        guard let folder = ProcessInfo.processInfo.environment["VERA_SHOTS"] else { return }
        try png.write(to: URL(fileURLWithPath: folder).appendingPathComponent("\(name).png"))
    }

    private static func cell(_ label: String, look: LumiAppearance, size: CGFloat = 68) -> some View {
        VStack(spacing: 4) {
            LumiMark(size: size, mood: .idle, interactive: false, still: true, appearance: look, managed: false)
            Text(label).veraFont(.micro).foregroundStyle(Dx.secondary).lineLimit(1)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 6)
        .background(Dx.surface, in: .rect(cornerRadius: 8))
    }

    private var looksSheet: some View {
        let cols = Array(repeating: GridItem(.flexible(), spacing: 8), count: 4)
        return VStack(alignment: .leading, spacing: 14) {
            Text("Lumi — Bodies, Stars, Eyes, Smiles, Sizes").veraFont(.header).foregroundStyle(Dx.ivory)
            LazyVGrid(columns: cols, spacing: 8) {
                ForEach(LumiCatalog.bodies, id: \.id) { b in
                    Self.cell(b.label, look: LumiAppearance(bodyId: b.id))
                }
            }
            LazyVGrid(columns: cols, spacing: 8) {
                ForEach(LumiCatalog.flames, id: \.id) { f in
                    Self.cell(f.label, look: LumiAppearance(flameId: f.id))
                }
                ForEach(LumiCatalog.eyes, id: \.id) { e in
                    Self.cell("Eye: \(e.label)", look: LumiAppearance(eyeId: e.id))
                }
                ForEach(LumiCatalog.smiles, id: \.id) { s in
                    Self.cell("Mouth: \(s.label)", look: LumiAppearance(smileId: s.id))
                }
            }
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 5), spacing: 6) {
                ForEach(LumiBodySize.allCases, id: \.id) { sz in
                    Self.cell(sz.label, look: LumiAppearance(sizeId: sz.id), size: 58)
                }
            }
        }
        .padding(.horizontal, 14)
    }

    private var wardrobeSheet: some View {
        let cols = Array(repeating: GridItem(.flexible(), spacing: 8), count: 4)
        return VStack(alignment: .leading, spacing: 14) {
            Text("Lumi — Headwear, Ears & Wings, Glasses").veraFont(.header).foregroundStyle(Dx.ivory)
            LazyVGrid(columns: cols, spacing: 8) {
                ForEach(LumiCatalog.accessories, id: \.id) { h in
                    Self.cell(h.label, look: LumiAppearance(accessoryId: h.id))
                }
            }
            LazyVGrid(columns: cols, spacing: 8) {
                ForEach(LumiCatalog.ears.filter { $0.id != "none" }, id: \.id) { e in
                    Self.cell(e.label, look: LumiAppearance(earsId: e.id))
                }
            }
            LazyVGrid(columns: cols, spacing: 8) {
                Self.cell("Bookworm", look: LumiAppearance(eyewearId: "bookworm"))
                Self.cell("Charcoal+Specs", look: LumiAppearance(bodyId: "charcoal", eyewearId: "bookworm"))
                Self.cell("Sailor+Specs", look: LumiAppearance(accessoryId: "sailor", eyewearId: "bookworm"))
                Self.cell("Acorn+Specs", look: LumiAppearance(accessoryId: "acorn", eyewearId: "bookworm"))
                Self.cell("Director+Air", look: LumiAppearance(bodyId: "sky", flameId: "coral", eyeId: "cozy", smileId: "cat", accessoryId: "beret", earsId: "airmail", eyewearId: "bookworm"))
                Self.cell("Seed+Axolotl", look: LumiAppearance(bodyId: "mint", flameId: "lemon", accessoryId: "seedling", earsId: "axolotl"))
                Self.cell("Matinee+Air", look: LumiAppearance(bodyId: "pink", flameId: "rose", accessoryId: "matinee", earsId: "airmail"))
                Self.cell("Luna+Periw.", look: LumiAppearance(bodyId: "periwinkle", flameId: "blue", earsId: "luna"))
            }
        }
        .padding(.horizontal, 14)
    }

    private var moodsSheet: some View {
        let cols = Array(repeating: GridItem(.flexible(), spacing: 8), count: 4)
        return VStack(alignment: .leading, spacing: 14) {
            Text("Lumi — Moods, Faces & Expressions").veraFont(.header).foregroundStyle(Dx.ivory)
            LazyVGrid(columns: cols, spacing: 8) {
                moodCell("Idle", mood: .idle)
                moodCell("Welcome", mood: .welcome)
                moodCell("Empty", mood: .empty)
                moodCell("Loading", mood: .loading)
                moodCell("Error", mood: .error)
                moodCell("Party", mood: .party)
                moodCell("Kids", mood: .kids)
                VStack(spacing: 4) {
                    LumiMark(symbol: "wifi.slash", size: 68)
                    Text("Offline").veraFont(.micro).foregroundStyle(Dx.secondary)
                }
                .frame(maxWidth: .infinity).padding(.vertical, 6).background(Dx.surface, in: .rect(cornerRadius: 8))
            }
            LazyVGrid(columns: cols, spacing: 8) {
                faceExpressionCell("Happy", reaction: .happy)
                faceExpressionCell("Irritated", reaction: .irritated)
                faceExpressionCell("Sad", reaction: .sad)
                faceExpressionCell("Wonder", wonder: 1)
                faceExpressionCell("Giggle", giggle: 1)
                faceExpressionCell("Startled", startled: 1)
                faceExpressionCell("Sleepy", sleepy: 1, yawn: 0.9)
                faceExpressionCell("Settled", settled: 1)
            }
        }
        .padding(.horizontal, 14)
    }

    private func moodCell(_ label: String, mood: LumiMood) -> some View {
        VStack(spacing: 4) {
            LumiMark(
                size: 68,
                glintTint: mood == .error ? .errorAmber : .amber,
                mood: mood,
                interactive: false,
                still: true,
                appearance: .default,
                managed: false
            )
            Text(label).veraFont(.micro).foregroundStyle(Dx.secondary)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 6)
        .background(Dx.surface, in: .rect(cornerRadius: 8))
    }

    private func faceExpressionCell(
        _ label: String,
        reaction: LumiStageReaction? = nil,
        wonder: Float = 0,
        giggle: Float = 0,
        startled: Float = 0,
        sleepy: Float = 0,
        yawn: Float = 0,
        settled: Float = 0
    ) -> some View {
        VStack(spacing: 4) {
            Canvas(opaque: false) { context, size in
                let w = Float(size.width)
                let h = Float(size.height)
                let unit = min(w, h) / 180
                let art = LumiStageArt(appearance: .default, width: 136 * unit, cx: w * 0.5, height: h, density: 1, baseLine: h * 0.86)
                let moodFace = LumiMoodFace()
                if let reaction { moodFace.set(reaction) }
                let play = LumiPlayFace()
                play.giggle = giggle
                play.startled = startled
                play.sleepy = sleepy
                play.yawn = yawn
                context.withCGContext { cg in
                    art.drawBody(cg, starPop: 1, calm: true)
                    art.drawFacePose(
                        cg, cheeks: reaction == .happy ? 0.3 : 0, lids: 0, joy: 0, wonder: wonder, gazeX: 0,
                        mood: reaction == nil ? nil : moodFace, settled: settled, play: play
                    )
                }
            }
            .frame(width: 72, height: 72)
            Text(label).veraFont(.micro).foregroundStyle(Dx.secondary)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 6)
        .background(Dx.surface, in: .rect(cornerRadius: 8))
    }
}
