import SwiftUI
import XCTest
@testable import Dxbi

/** Ports `LumiPeekTest.kt` and renders a visual contact sheet of all three Lumi loading stages. */
@MainActor
final class LumiPeekTests: XCTestCase {
    func testWatchCatchOpenSmileAndSettle() {
        let motion = LumiPeek(hat: LumiCatalog.accessoryOf(nil))
        let p = motion.pose
        motion.sample(440)
        XCTAssertTrue(p.gazeX < -0.7 && p.wonder > 0.99 && p.bodyDy > 0)
        motion.sample(940)
        XCTAssertEqual(p.clearance, 29.4781, accuracy: 0.001)
        XCTAssertTrue(motion.open < 0.02)
        motion.sample(908)
        XCTAssertTrue(p.wonder > 0.95 && p.lids < 0.05, "eyes on the star until it touches")
        motion.sample(985)
        XCTAssertEqual(p.lids, 1, accuracy: 0, "then shut")
        motion.sample(1120)
        XCTAssertEqual(motion.open, 1, accuracy: 0)
        XCTAssertTrue(p.cheeks > 0)
        motion.sample(1400)
        XCTAssertTrue(p.lids == 1 && p.joy == 1)
        motion.sample(1820)
        XCTAssertEqual(p.joy, 0, accuracy: 0)
        XCTAssertEqual(p.bodyDy, 0, accuracy: 0.001)
        XCTAssertEqual(LumiPeek.beam(1.82), 0.13, accuracy: 0.001)
    }

    func testSeatedTipTracksWickOrFittedHatThroughOpeningAndLean() {
        for id in ["none", "sailor", "acorn", "beret", "nightcap"] {
            let hat = LumiCatalog.accessoryOf(id)
            let motion = LumiPeek(hat: hat)
            let p = motion.pose
            var lastY: Float = 0
            for ms in 0...1900 {
                motion.sample(Float(ms), shift: 2, tilt: 3, extraSY: 0.96)
                if !p.starX.isFinite || !p.starY.isFinite {
                    XCTFail("\(id) non-finite star at \(ms)")
                    return
                }
                if ms > 0 && !(abs(lastY - p.starY) < 1.5) {
                    XCTFail("\(id) jumped at \(ms): \(lastY) -> \(p.starY)")
                    return
                }
                lastY = p.starY
                if ms < 957 { continue }
                let lean = Double(p.leanDeg) * .pi / 180
                let turn = Double(p.starAngle) * .pi / 180
                let x = Double((13 + p.bend) * p.sx)
                let y = Double((-81 + p.wickDy - hat.liftAt(p.sy)) * p.sy)
                let radius = (3.8 + 33.2 * Double(motion.open)) * 0.86
                let expectX = Double(p.bodyDx) + x * cos(lean) - y * sin(lean)
                let actualX = Double(p.starX) - radius * sin(turn)
                let expectY = Double(p.bodyDy) + y * cos(lean) + x * sin(lean) - 4 - Double(p.starHop)
                let actualY = Double(p.starY) + radius * cos(turn)
                if abs(expectX - actualX) > 0.001 || abs(expectY - actualY) > 0.001 {
                    XCTFail("\(id) star tip drift at \(ms)")
                    return
                }
            }
        }
    }

    func testReplayHidesLightAndStartsBelowFrameWhileCalmIsAlreadySeated() {
        let stage = LumiStagePhysics.forStyle("lumi")
        let motion = LumiPeek(hat: LumiCatalog.accessoryOf(nil))
        stage.resetToCalm()
        motion.sample(stage.introElapsed * 1000)
        XCTAssertEqual(motion.open, 1, accuracy: 0)
        XCTAssertEqual(motion.pose.wonder, 0, accuracy: 0)
        stage.replayIntro()
        XCTAssertTrue(stage.replayDipRemaining > 0)
        motion.sample(stage.introElapsed * 1000, dip: 1)
        XCTAssertEqual(motion.alpha, 0, accuracy: 0)
        XCTAssertEqual(motion.glow, 0, accuracy: 0)
        let hidden = motion.pose.bodyDy
        for _ in 0..<20 { stage.step(0.01) }
        XCTAssertTrue(stage.introElapsed < 0.04)
        motion.sample(0)
        XCTAssertEqual(motion.pose.bodyDy, hidden, accuracy: 0.001)
        XCTAssertEqual(motion.open, 0, accuracy: 0)
    }

    // MARK: - Visual verification sheet of Peek, Flare, and Spiral stages

    /** How many pixels have the yellow (255, 204, 0) ImageRenderer fills a view with that it can't draw (any UIKit view) */
    private func undrawn(_ picture: UIImage) throws -> Int {
        let image = try XCTUnwrap(picture.cgImage)
        let width = image.width, height = image.height
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        try bytes.withUnsafeMutableBytes { buffer in
            let context = try XCTUnwrap(CGContext(
                data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ))
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        }
        return stride(from: 0, to: bytes.count, by: 4).reduce(0) { count, i in
            count + (bytes[i] > 250 && abs(Int(bytes[i + 1]) - 204) < 5 && bytes[i + 2] < 5 ? 1 : 0)
        }
    }

    func testStagesVisualSheet() throws {
        let custom = LumiAppearance(
            bodyId: "sky", flameId: "coral", eyeId: "cozy", smileId: "cat",
            accessoryId: "beret", earsId: "airmail", eyewearId: "bookworm"
        )

        func makeStage(_ style: String, introSec: Float? = nil, reaction: LumiStageReaction? = nil, calm: Bool = false) -> (LumiStagePhysics, Bool) {
            let p = LumiStagePhysics.forStyle(style)
            if let introSec {
                p.setIntroPreviewTime(introSec)
                return (p, false)
            }
            if let reaction {
                p.setPreviewState(reaction)
                p.freezePreview = true
                return (p, false)
            }
            p.resetToCalm()
            return (p, calm)
        }

        let tiles: [(String, String, LumiStagePhysics, Bool, LumiAppearance)] = [
            { let (p, c) = makeStage("lumi", introSec: 0.94); return ("Peek: catch", "lumi", p, c, .default) }(),
            { let (p, c) = makeStage("lumi", reaction: .awe); return ("Peek: awe", "lumi", p, c, .default) }(),
            { let (p, c) = makeStage("lumi", reaction: .happy); return ("Peek: happy", "lumi", p, c, .default) }(),
            { let (p, c) = makeStage("lumi", reaction: .irritated); return ("Peek: cross", "lumi", p, c, .default) }(),
            { let (p, c) = makeStage("lumi_flare", introSec: LumiStagePhysics.flareFrameToSec(35.0)); return ("Flare: burst", "lumi_flare", p, c, .default) }(),
            { let (p, c) = makeStage("lumi_flare", introSec: LumiStagePhysics.flareFrameToSec(41.5)); return ("Flare: flood", "lumi_flare", p, c, .default) }(),
            { let (p, c) = makeStage("lumi_flare", introSec: LumiStagePhysics.flareFrameToSec(47.0)); return ("Flare: blades", "lumi_flare", p, c, .default) }(),
            { let (p, c) = makeStage("lumi_flare", introSec: 2.94); return ("Flare: land", "lumi_flare", p, c, .default) }(),
            { let (p, c) = makeStage("lumi_flare", reaction: .sad); return ("Flare: sad", "lumi_flare", p, c, .default) }(),
            { let (p, c) = makeStage("lumi_spiral", introSec: 0.52); return ("Spiral: hop", "lumi_spiral", p, c, .default) }(),
            { let (p, c) = makeStage("lumi_spiral", introSec: 1.88); return ("Spiral: loop", "lumi_spiral", p, c, .default) }(),
            { let (p, c) = makeStage("lumi_flare", reaction: .awe); return ("Custom flare", "lumi_flare", p, c, custom) }(),
        ]

        let cols = Array(repeating: GridItem(.flexible(), spacing: 6), count: 3)
        let content = VStack(alignment: .leading, spacing: 12) {
            Text("Lumi — Peek, Flare & Spiral Stages").veraFont(.header).foregroundStyle(Dx.ivory)
            LazyVGrid(columns: cols, spacing: 8) {
                ForEach(Array(tiles.enumerated()), id: \.offset) { _, tile in
                    VStack(spacing: 4) {
                        LumiLoadingStage(
                            style: tile.1,
                            physics: tile.2,
                            apertureIntensity: 1,
                            appearance: tile.4,
                            coversScreen: false,
                            stillOverride: tile.3,
                            touch: false
                        )
                        .frame(width: 366, height: 672)
                        .background(Dx.ground)
                        .scaleEffect(122.0 / 366.0)
                        .frame(width: 122, height: 224)
                        .clipped()
                        .clipShape(.rect(cornerRadius: 8))
                        Text(tile.0).veraFont(.micro).foregroundStyle(Dx.secondary).lineLimit(1)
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
        let picture = try XCTUnwrap(renderer.uiImage)
        XCTAssertEqual(try undrawn(picture), 0, "ImageRenderer couldn't draw a stage and put its yellow sign there")
        let png = try XCTUnwrap(picture.pngData())
        XCTAssertGreaterThan(png.count, 4000)
        guard let folder = ProcessInfo.processInfo.environment["VERA_SHOTS"] else { return }
        try png.write(to: URL(fileURLWithPath: folder).appendingPathComponent("lumi-sheet-stages.png"))
    }
}
