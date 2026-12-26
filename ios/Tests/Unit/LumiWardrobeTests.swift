import CoreGraphics
import Foundation
import XCTest
@testable import Dxbi

/**
 * Mirrors Android's `LumiWardrobeTest.kt` and `LumiAppearanceTest.kt`, plus SVG path parser verification.
 */
@MainActor
final class LumiWardrobeTests: XCTestCase {
    func testAllCatalogIdsFollowTheWardrobeSpec() {
        let bare: Set<String> = ["none"]
        let low = bare.union(["airmail"])
        let high = low.union(["axolotl"])
        let sides = high.union(["catnap", "lop", "biscuit", "pip", "hifi", "luna"])
        let allowed: [String: Set<String>] = [
            "none": sides,
            "beret": high, "seedling": high,
            "matinee": low, "marigold": low,
            "sailor": bare, "acorn": bare, "nightcap": bare,
        ]
        XCTAssertEqual(Set(allowed.keys), Set(LumiCatalog.accessories.map(\.id)))
        XCTAssertEqual(sides, Set(LumiCatalog.ears.map(\.id)))
        for (head, matches) in allowed {
            for side in sides {
                XCTAssertEqual(matches.contains(side), LumiAppearance.fits(head: head, sides: side), "\(head) and \(side)")
            }
        }
    }

    func testCompactMarksKeepContextualColoursAndTheSelectedStar() {
        let look = LumiAppearance(bodyId: "sky", flameId: "blue", earsId: "luna")
        let ivory = LumiARGB.ivory
        let muted = LumiARGB.eye.withAlpha(0.6)
        let dim = LumiARGB.amber.withAlpha(0.35)
        XCTAssertEqual(muted, look.markBody(tint: muted, ink: .eye).swatch)
        XCTAssertEqual(dim, look.markGlint(mood: .idle, tint: muted, glint: dim))
        XCTAssertEqual(look.body, look.markBody(tint: ivory, ink: .eye))
        XCTAssertNil(look.markGlint(mood: .idle, tint: ivory, glint: .amber))
        let error = LumiARGB.errorAmber
        XCTAssertEqual(error, look.markGlint(mood: .error, tint: ivory, glint: error))
        var amberLook = look
        amberLook.flameId = "amber"
        XCTAssertEqual(dim, amberLook.markGlint(mood: .welcome, tint: ivory, glint: dim))
        let tap = LumiMarkPhysics(initialMood: .idle, appearance: look)
        tap.onTap()
        tap.step(0.01, mood: .idle)
        XCTAssertEqual(tap.pose.hopStrength, 0.71, accuracy: 0.0001)
    }

    func testOlderLooksKeepTheirMeaningAndTheirEncoding() {
        let base = "sky|blue|cozy|tiny|"
        for id in ["none", "beret", "sailor", "acorn", "nightcap"] {
            let look = LumiAppearance.parse(base + id)
            XCTAssertEqual(base + id, look.serialize())
            XCTAssertEqual(id, look.accessoryId)
            XCTAssertEqual("none", look.earsId)
            XCTAssertFalse(look.hasGlasses)
            XCTAssertEqual(.default, look.bodySize)
        }
        let partial = LumiAppearance.parse(base + "sailor|unknown|lop|glasses")
        XCTAssertEqual("sailor", partial.accessoryId)
        XCTAssertEqual("none", partial.earsId)
        XCTAssertTrue(partial.hasGlasses)
        XCTAssertEqual(.default, partial.bodySize)
        XCTAssertEqual("sky", partial.bodyId)
        XCTAssertEqual("cozy", partial.eyeId)
        XCTAssertFalse(partial.isDefault)
    }

    func testRetiredPiecesOpenAsTheirSuccessors() {
        let ids = LumiCatalog.accessories.map(\.id) + LumiCatalog.ears.map(\.id) + LumiCatalog.eyewear.map(\.id)
        for id in ["sprout", "bow", "halo", "cat_ears", "glasses"] {
            XCTAssertFalse(ids.contains(id), id)
        }

        let base = "sky|blue|cozy|tiny|"
        let bare = LumiAppearance(bodyId: "sky", flameId: "blue", eyeId: "cozy", smileId: "tiny")
        let cases: [(String, LumiAppearance)] = [
            ("sprout", LumiAppearance(bodyId: "sky", flameId: "blue", eyeId: "cozy", smileId: "tiny", accessoryId: "seedling")),
            ("bow", LumiAppearance(bodyId: "sky", flameId: "blue", eyeId: "cozy", smileId: "tiny", accessoryId: "matinee")),
            ("halo", bare),
            ("cat_ears", LumiAppearance(bodyId: "sky", flameId: "blue", eyeId: "cozy", smileId: "tiny", earsId: "catnap")),
            ("glasses", LumiAppearance(bodyId: "sky", flameId: "blue", eyeId: "cozy", smileId: "tiny", eyewearId: "bookworm")),
        ]
        for (saved, expected) in cases {
            XCTAssertEqual(expected, LumiAppearance.parse(base + saved), saved)
            XCTAssertEqual(expected, LumiAppearance.parse(expected.serialize()), saved)
        }

        var full = bare
        full.sizeId = "fullest"
        var exp1 = full; exp1.accessoryId = "seedling"; exp1.earsId = "axolotl"; exp1.eyewearId = "bookworm"
        XCTAssertEqual(exp1, LumiAppearance.parse("\(base)sprout|fullest|axolotl|glasses"))
        var exp2 = full; exp2.accessoryId = "matinee"; exp2.earsId = "airmail"
        XCTAssertEqual(exp2, LumiAppearance.parse("\(base)bow|fullest|airmail|none"))
        var exp3 = full; exp3.earsId = "catnap"; exp3.eyewearId = "bookworm"
        XCTAssertEqual(exp3, LumiAppearance.parse("\(base)halo|fullest|cat_ears|glasses"))
        XCTAssertTrue(LumiAppearance.parse("porcelain|amber|dots|simple|halo").isDefault)
    }

    func testTheFirstColoursEyesAndSmilesAreGoneAndOpenAsTheirSuccessors() {
        XCTAssertEqual(
            ["porcelain", "pink", "peach", "honey", "sage", "mint", "sky", "periwinkle", "charcoal"],
            LumiCatalog.bodies.map(\.id)
        )
        XCTAssertEqual(["amber", "coral", "rose", "tangerine", "lemon", "blue"], LumiCatalog.flames.map(\.id))
        XCTAssertEqual(["dots", "cozy", "smug"], LumiCatalog.eyes.map(\.id))
        XCTAssertEqual(["simple", "cat", "bean", "tiny"], LumiCatalog.smiles.map(\.id))

        let base = LumiAppearance(bodyId: "honey", flameId: "coral", eyeId: "cozy", smileId: "bean", accessoryId: "beret", sizeId: "fullest", eyewearId: "bookworm")
        func opens(_ retired: [String: String], set: (inout LumiAppearance, String) -> Void) {
            for (old, now) in retired {
                var exp = base; set(&exp, now)
                var saved = base; set(&saved, old)
                XCTAssertEqual(exp, LumiAppearance.parse(saved.serialize()), old)
            }
        }
        opens(["blossom": "pink", "matcha": "sage", "cloud": "sky", "taro": "periwinkle"]) { $0.bodyId = $1 }
        opens(["sakura": "rose", "glacier": "blue", "aurora": "amber", "amethyst": "amber"]) { $0.flameId = $1 }
        opens(["starry": "dots", "button": "dots", "sparkle": "dots"]) { $0.eyeId = $1 }
        opens(["adventure": "simple"]) { $0.smileId = $1 }

        let offered = LumiCatalog.bodies.map(\.id) + LumiCatalog.flames.map(\.id) + LumiCatalog.eyes.map(\.id)
            + LumiCatalog.smiles.map(\.id) + LumiCatalog.accessories.map(\.id) + LumiCatalog.ears.map(\.id)
            + LumiCatalog.eyewear.map(\.id)
        for id in offered {
            XCTAssertEqual(id, LumiCatalog.currentId(id))
        }
    }

    func testHatsEarsAndEyewearAreIndependentExceptForConflicts() {
        let base = LumiAppearance(bodyId: "pink", flameId: "rose", eyeId: "cozy", smileId: "cat")
        for size in LumiBodySize.allCases {
            for specs in LumiCatalog.eyewear {
                var look = base
                look.sizeId = size.id
                look.eyewearId = specs.id
                for hat in LumiCatalog.accessories {
                    for ears in LumiCatalog.ears {
                        let headLast = look.withEars(ears.id).withHeadwear(hat.id)
                        let earsLast = look.withHeadwear(hat.id).withEars(ears.id)
                        XCTAssertEqual(hat.id, headLast.accessoryId)
                        XCTAssertEqual(ears.id, earsLast.earsId)
                        if LumiAppearance.fits(head: hat.id, sides: ears.id) {
                            XCTAssertEqual(headLast, earsLast)
                        } else {
                            XCTAssertEqual("none", headLast.earsId)
                            XCTAssertEqual("none", earsLast.accessoryId)
                        }
                        for item in [headLast, earsLast] {
                            XCTAssertEqual(look, item.withHeadwear("none").withEars("none"))
                            XCTAssertEqual(item, LumiAppearance.parse(item.serialize()))
                        }
                    }
                }
            }
        }
        XCTAssertTrue(LumiAppearance.fits(head: "seedling", sides: "airmail"))
        XCTAssertFalse(LumiAppearance.fits(head: "acorn", sides: "catnap"))
    }

    func testGlassesStayBelowLowBrimsWithoutChangingTheBareGaze() {
        for hat in ["sailor", "acorn", "beret", "nightcap", "matinee", "marigold"] {
            let bare = LumiAppearance(accessoryId: hat)
            var spec = bare
            spec.eyewearId = "bookworm"
            for unit: Float in [0.4, 1, 3.6] {
                for dy in -12...12 {
                    XCTAssertEqual(bare.faceOffsetY(Float(dy) * unit, unit: unit), Float(dy) * unit, accuracy: 0)
                    let fit = spec.faceOffsetY(Float(dy) * unit, unit: unit)
                    XCTAssertTrue(fit >= 3 * unit && fit <= 7 * unit)
                }
            }
        }
    }

    func testEveryRigHasItsOwnCompressionAndTheSameContactFrame() {
        let sizes = LumiBodySize.allCases
        XCTAssertEqual([0.25, 0.39, 0.53, 0.89, 1.25], sizes.map(\.cheeks))
        XCTAssertEqual([89, 62, 35, 22.3, 9.5], sizes.map(\.firmness))
        let hat = LumiCatalog.accessoryOf("acorn")
        var lastSpread: Float = 0
        var flareSpread: Float = 0
        for size in sizes {
            let spiral = LumiSpiralChoreo(hat: hat, bodySize: size)
            let peek = LumiPeek(hat: hat, bodySize: size)
            let pose = LumiSpiralChoreo.Pose()
            var spread: Float = 0
            for ms in 0...1250 {
                spiral.pose(Float(ms), out: pose)
                peek.sample(Float(ms) + 440)
                let gap = -pose.bodyDy - pose.drop * pose.sy
                if ms >= 311 && ms <= 689 {
                    XCTAssertTrue(gap > 0, "\(size) at \(ms)")
                } else {
                    XCTAssertEqual(gap, 0, accuracy: 0.001)
                }
                XCTAssertEqual(pose.drop, peek.pose.drop, accuracy: 0.001)
                if ms < 517 {
                    XCTAssertEqual(pose.sx, peek.pose.sx, accuracy: 0.001)
                    XCTAssertEqual(pose.cheeks, peek.pose.cheeks, accuracy: 0.001)
                }
                spread = max(spread, pose.sx)
            }
            XCTAssertTrue(spread > lastSpread, "\(size) spread \(spread)")
            lastSpread = spread
            let flare = LumiFlarePose(bodySize: size)
            flare.sample(LumiFlarePose.land + 0.09, fitted: true)
            XCTAssertTrue(flare.sx > flareSpread)
            flareSpread = flare.sx
            spiral.pose(770, out: pose, rest: 1)
            XCTAssertEqual(pose.sx, 1, accuracy: 0.0001)
            XCTAssertEqual(pose.cheeks, 0, accuracy: 0.0001)
            XCTAssertEqual(pose.hatMotion, 0, accuracy: 0.0001)
        }
    }

    // MARK: - LumiAppearanceTest parity

    func testSpiralHopUsesTheModelSheetAndLiftsCheeksBeforeContact() {
        let motion = LumiSpiralChoreo()
        let p = LumiSpiralChoreo.Pose()
        motion.pose(250, out: p)
        XCTAssertEqual(p.sy, 0.9359, accuracy: 0.0001)
        motion.pose(380, out: p)
        XCTAssertTrue(p.drop > 17)
        motion.pose(LumiSpiralChoreo.apex, out: p)
        XCTAssertEqual(p.drop, 14.852, accuracy: 0.001)
        XCTAssertEqual(p.clearance, 29.2199, accuracy: 0.001)
        XCTAssertEqual(p.cheeks, 0, accuracy: 0)
        XCTAssertEqual(p.wonder, 1, accuracy: 0)
        motion.pose(650, out: p)
        XCTAssertTrue(p.clearance > 0 && p.cheeks > 0.6)
        motion.pose(LumiSpiralChoreo.land, out: p)
        XCTAssertEqual(p.clearance, 0, accuracy: 0)
        XCTAssertTrue(p.drop > 15)
        motion.pose(770, out: p)
        XCTAssertEqual(p.drop, 0, accuracy: 0)
        XCTAssertTrue(p.puff > 2)
    }

    func testSpiralFootStaysOnItsArcUnderExtraScaleAndCalmResetsTheRig() {
        let motion = LumiSpiralChoreo()
        let p = LumiSpiralChoreo.Pose()
        for ms in 0...1250 {
            let time = Float(ms)
            motion.pose(time, out: p)
            XCTAssertTrue(p.sy >= 0.90 && p.sy <= 1.05 && p.sx >= 0.90 && p.sx <= 1.06, "scale at \(ms)")
            let foot = p.bodyDy + p.drop * p.sy
            if time > LumiSpiralChoreo.takeoff && time < LumiSpiralChoreo.land {
                XCTAssertTrue(foot < 0, "airborne at \(ms)")
            } else {
                XCTAssertEqual(foot, 0, accuracy: 0.001, "grounded at \(ms)")
            }
            motion.pose(time, out: p, extraSY: 1.24)
            XCTAssertEqual(p.bodyDy + p.drop * p.sy, foot, accuracy: 0.0001)
            motion.pose(time, out: p, rest: 1)
            XCTAssertEqual(p.drop, 0, accuracy: 0)
            XCTAssertEqual(p.cheeks, 0, accuracy: 0)
            XCTAssertEqual(p.faceY, 0, accuracy: 0)
            XCTAssertEqual(p.puff, 1, accuracy: 0.0001)
        }
    }

    func testLumiShadowTracksRestingDomeWidth() {
        XCTAssertEqual(37, lumiShadowAlpha(20))
        XCTAssertEqual(37, lumiShadowAlpha(95.99))
        XCTAssertEqual(63, lumiShadowAlpha(96))
        XCTAssertEqual(63, lumiShadowAlpha(136))
        XCTAssertEqual(63, lumiShadowAlpha(199.99))
        XCTAssertEqual(76, lumiShadowAlpha(200))
        XCTAssertEqual(76, lumiShadowAlpha(348))
    }

    func testFittedHatsHideTheWickAndRaiseOnlyTheSeatedStar() {
        let expected: [String: Float] = ["sailor": 4, "acorn": 9]
        XCTAssertEqual(Set(expected.keys), Set(LumiCatalog.accessories.filter(\.coversWick).map(\.id)))
        XCTAssertEqual("Director", LumiAppearance.parse("porcelain|amber|dots|simple|beret").accessory.label)
        let bare = LumiSpiralChoreo()
        let plain = LumiSpiralChoreo.Pose()
        let pose = LumiSpiralChoreo.Pose()
        for id in ["sailor", "acorn", "beret", "nightcap", "none"] {
            let lift = expected[id] ?? 0
            let motion = LumiSpiralChoreo(hat: LumiCatalog.accessoryOf(id))
            for t: Float in [0, 3900, LumiSpiralChoreo.cycleMs] {
                motion.pose(t, out: pose)
                XCTAssertEqual(pose.starY, LumiSpiralChoreo.restY - lift, accuracy: 0.02, id)
            }
            motion.pose(LumiSpiralChoreo.apex, out: pose, rest: 1)
            XCTAssertEqual(pose.starY, LumiSpiralChoreo.restY - lift, accuracy: 0.02, id)
            for t in stride(from: 0, through: 4800, by: 5) {
                let tf = Float(t)
                motion.pose(tf, out: pose)
                bare.pose(tf, out: plain)
                if lift == 0 || (tf >= LumiSpiralChoreo.releaseEnd && tf <= LumiSpiralChoreo.loopEnd) {
                    XCTAssertEqual(pose.starX, plain.starX, accuracy: 0.001, "\(id) at \(t)")
                    XCTAssertEqual(pose.starY, plain.starY, accuracy: 0.001, "\(id) at \(t)")
                }
            }
        }
    }

    func testHatsLagTheHopAndCatchThenSettle() {
        let choreo = LumiSpiralChoreo()
        let pose = LumiSpiralChoreo.Pose()
        let points: [(Float, Float)] = [
            (0, 0), (300, -1.466), (400, 1.287), (800, -1.645),
            (1250, 0), (2000, 0), (3050, 0), (3098, 0.268), (4000, 0),
        ]
        for (time, expected) in points {
            choreo.pose(time, out: pose)
            XCTAssertEqual(pose.hatMotion, expected, accuracy: 0.002, "motion at \(time)")
            choreo.pose(time, out: pose, rest: 1)
            XCTAssertEqual(pose.hatMotion, 0, accuracy: 0)
        }
    }

    func testWickLayerAndFittedCrownFollowSheetTen() {
        XCTAssertEqual(Set(["beret", "nightcap"]), Set(LumiCatalog.accessories.filter(\.wickInFront).map(\.id)))
        let bare = LumiSpiralChoreo()
        let caught = LumiCatch()
        let a = LumiSpiralChoreo.Pose()
        let b = LumiSpiralChoreo.Pose()
        for id in ["acorn", "sailor"] {
            let hat = LumiCatalog.accessoryOf(id)
            let fitted = LumiSpiralChoreo(hat: hat)
            let k: Double = id == "acorn" ? 0.81 : 0.6
            let height: Float = id == "acorn" ? 22 : 18
            for t: Float in [300, 410, 3050, 3110] {
                bare.pose(t, out: a)
                fitted.pose(t, out: b)
                let scale = Float(pow(Double(a.sy), -k))
                caught.sample((t - LumiSpiralChoreo.home) / 1000, size: .default)
                let lift = (hat.fittedCrownLift + height * (scale - 1) + caught.wick) * a.sy
                let angle = Double(a.leanDeg) * .pi / 180
                XCTAssertEqual(b.starX, a.starX + lift * Float(sin(angle)), accuracy: 0.001)
                XCTAssertEqual(b.starY, a.starY - lift * Float(cos(angle)), accuracy: 0.001)
            }
        }
    }

    func testLumiCustomLooksKeepEverySavedSlot() {
        for accessory in ["none", "beret", "nightcap", "sailor", "acorn", "seedling", "matinee", "marigold"] {
            for eye in LumiCatalog.eyes.map(\.id) {
                for mouth in LumiCatalog.smiles.map(\.id) {
                    let saved = "periwinkle|rose|\(eye)|\(mouth)|\(accessory)"
                    XCTAssertEqual(saved, LumiAppearance.parse(saved).serialize())
                }
            }
        }
    }

    func testSvgPathParserHandlesStarArcsAndRelativeCommands() {
        let star = LumiSVGPath.parse(LumiArtwork.starPathData).boundingBoxOfPath
        XCTAssertEqual(star.minX, -37, accuracy: 4)
        XCTAssertEqual(star.maxX, 37, accuracy: 4)
        XCTAssertEqual(star.minY, -40, accuracy: 4)
        XCTAssertEqual(star.maxY, 40, accuracy: 4)

        // Nightcap moon uses SVG A (elliptical arc)
        let moon = LumiSVGPath.parse("M-41 -85 A6.6 6.6 0 1 0 -31 -78 Q-41 -77 -41 -85Z").boundingBoxOfPath
        XCTAssertFalse(moon.isEmpty)
        XCTAssertTrue(moon.width > 8 && moon.height > 8)

        // Sailor anchor uses V and H
        let anchor = LumiSVGPath.parse("M0 -3 V5 M-4 1 Q0 8 4 1 M-2.5 -1 H2.5").boundingBoxOfPath
        XCTAssertEqual(anchor.minX, -4, accuracy: 0.1)
        XCTAssertEqual(anchor.maxX, 4, accuracy: 0.1)
        XCTAssertEqual(anchor.minY, -3, accuracy: 0.1)

        // Pip cheeks use relative q with joined M
        let pip = LumiSVGPath.parse("M36 -21 q4 4 8 0 q-4 8 -8 0M42 -25 q3 3 6 0 q-3 7 -6 0").boundingBoxOfPath
        XCTAssertEqual(pip.minX, 36, accuracy: 0.1)
        XCTAssertEqual(pip.maxX, 48, accuracy: 0.1)

        // Verify CGAffineTransform concatenation applies scale -> rotate -> translate in order (like Android set/post)
        let t = CGAffineTransform(scaleX: 2, y: 2)
            .concatenating(CGAffineTransform(rotationAngle: .pi / 2))
            .concatenating(CGAffineTransform(translationX: 10, y: 20))
        let moved = CGPoint(x: 1, y: 0).applying(t)
        XCTAssertEqual(moved.x, 10, accuracy: 0.001)
        XCTAssertEqual(moved.y, 22, accuracy: 0.001)
    }
}
