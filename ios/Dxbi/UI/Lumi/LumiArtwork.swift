import CoreGraphics
import Foundation

/** Stroke of the edge around a dark body and its ears, in artwork units. */
let lumiRimWidth: Float = 1.4

/** Resting dome width, in points/dp. Ignore squash and stretch so the shadow stays steady during a hop. */
func lumiShadowAlpha(_ widthDp: Float) -> Int {
    if widthDp < 96 { return 37 }   // 14.5%
    if widthDp < 200 { return 63 }  // ~24.5%, including the 136 dp splash
    return 76                       // ~30%
}

/**
 * The scene's light on Lumi's own skin, clipped to the body: from above, from all around, and from a star nearby.
 * Gradients are built once; only the amounts change every frame. Mirrors `LumiBodyLight` in `LumiArtwork.kt`.
 */
final class LumiBodyLight {
    var top: Float = 0
    var all: Float = 0
    var near: Float = 0

    private var nearX: CGFloat = 0
    private var nearY: CGFloat = 0

    private let allGrad: CGGradient?
    private let topGrad: CGGradient?
    private let nearGrad: CGGradient?

    init(flame: LumiFlamePreset) {
        let isAmber = flame.id == LumiCatalog.defaultFlame
        func tone(_ argb: UInt32, of color: LumiARGB) -> CGColor {
            let value = isAmber ? LumiARGB(argb) : LumiARGB(rgb: color.rgb, alpha: UInt8((argb >> 24) & 0xFF))
            return value.cgColor
        }
        allGrad = CGGradient(
            colorsSpace: LumiARGB.sRGBSpace,
            colors: [
                tone(0xB3FF_C14A, of: flame.inner),
                tone(0x80F7_A63A, of: flame.outer),
                tone(0x8CC7_6A2C, of: flame.deepGlow),
            ] as CFArray,
            locations: [0, 0.45, 1]
        )
        topGrad = CGGradient(
            colorsSpace: LumiARGB.sRGBSpace,
            colors: [
                tone(0xFFFF_C445, of: flame.inner),
                tone(0xE6FF_C445, of: flame.inner),
                tone(0x66FF_B93A, of: flame.outer),
                tone(0x00F5_A623, of: flame.outer),
            ] as CFArray,
            locations: [0, 0.5, 0.74, 1]
        )
        nearGrad = CGGradient(
            colorsSpace: LumiARGB.sRGBSpace,
            colors: [
                tone(0xFFFF_C650, of: flame.inner),
                tone(0xCCFF_C650, of: flame.inner),
                tone(0x00F5_A623, of: flame.outer),
            ] as CFArray,
            locations: [0, 0.35, 1]
        )
    }

    /** Where the star is, from the bottom centre of the body. */
    func place(x: Float, y: Float) {
        nearX = CGFloat(x)
        nearY = CGFloat(y)
    }

    func draw(_ cg: CGContext, skin: CGPath) {
        if all >= 0.004, let grad = allGrad {
            cg.saveGState()
            cg.addPath(skin)
            cg.clip()
            cg.setAlpha(CGFloat(min(all, 1)))
            cg.drawLinearGradient(
                grad,
                start: CGPoint(x: 0, y: -84),
                end: CGPoint(x: 0, y: 2),
                options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
            )
            cg.restoreGState()
        }
        if top >= 0.004, let grad = topGrad {
            cg.saveGState()
            cg.addPath(skin)
            cg.clip()
            cg.setAlpha(CGFloat(min(top, 1)))
            let center = CGPoint(x: 0, y: -112)
            cg.drawRadialGradient(
                grad,
                startCenter: center, startRadius: 0,
                endCenter: center, endRadius: 88,
                options: [.drawsAfterEndLocation]
            )
            cg.restoreGState()
        }
        if near >= 0.004, let grad = nearGrad {
            cg.saveGState()
            cg.addPath(skin)
            cg.clip()
            cg.setAlpha(CGFloat(min(near, 1)))
            let center = CGPoint(x: nearX, y: nearY)
            cg.drawRadialGradient(
                grad,
                startCenter: center, startRadius: 0,
                endCenter: center, endRadius: 96,
                options: [.drawsAfterEndLocation]
            )
            cg.restoreGState()
        }
    }
}

/**
 * Wick–Porcelain vector painter in the launch study's 136-unit artwork coordinates.
 * Mirrors `LumiArtwork.kt` exactly.
 */
final class LumiArtwork {
    static let starPathData =
        "M-1.9 -34 Q0 -40 1.9 -34 C7 -12 11 -8 31 -2 Q37 0 31 2 C11 8 7 12 1.9 34 "
        + "Q0 40 -1.9 34 C-7 12 -11 8 -31 2 Q-37 0 -31 -2 C-11 -8 -7 -12 -1.9 -34Z"

    private enum Mouth {
        case simple, cat, bean, tiny

        var rest: [Float] {
            switch self {
            case .simple: return [8.2, 4.428, 6.4, 14.3, 14.4, 5.65, 4.25]
            case .cat: return [10, 6, 6, 12, 12, 6, 3.7]
            case .bean: return [5, 2.6, 7, 10, 10, 7, 6.6]
            case .tiny: return [4.2, 2.2, 7.2, 12.2, 12.3, 6.8, 3.7]
            }
        }

        var happy: [Float] {
            switch self {
            case .simple: return [8.2, 4.428, 6.4, 16.3, 16.4, 5.65, 4.25]
            case .cat: return [10, 6, 6, 13.6, 13.6, 6, 3.7]
            case .bean: return [5.5, 3, 6, 10.8, 10.8, 6, 9]
            case .tiny: return [5.5, 2.9, 6.8, 14.2, 14.3, 6.4, 3.7]
            }
        }

        var settled: [Float] {
            switch self {
            case .simple: return [6.5, 3.1, 7, 12.3, 12.3, 7, 4.25]
            case .cat: return [9, 5.4, 6.6, 10.8, 10.8, 6.6, 3.7]
            case .bean: return [4.4, 2.2, 7.2, 9.4, 9.4, 7.2, 6.2]
            case .tiny: return [4.2, 2, 7.4, 11, 11, 7.4, 3.7]
            }
        }

        var worried: [Float] {
            switch self {
            case .simple: return [6.7, 3.5, 10.6, 5.6, 5.6, 10.6, 4.25]
            case .cat: return [9, 5.4, 8.5, 5, 5, 8.5, 3.7]
            case .bean: return [4.6, 2.4, 10, 7.2, 7.2, 10, 6]
            case .tiny: return [4.2, 2.2, 10.2, 6.6, 6.6, 10.2, 3.7]
            }
        }
    }

    private let size: Float
    private let showWick: Bool
    private let eyes: String
    private let mouth: Mouth
    private let mouthWidth: Float

    private let bodyColor: CGColor
    private let lightColor: CGColor
    private let edgeColor: CGColor?
    private let inkColor: CGColor
    private let baseGrad: CGGradient?
    private let tipGrad: CGGradient?
    private let starPath: CGPath

    init(
        ivory: LumiARGB = .ivory,
        amber: LumiARGB = .amber,
        ink: LumiARGB = .eye,
        widthDp: Float = 136,
        shadow: LumiARGB = LumiARGB(0xFF7B_654F),
        rim: LumiARGB? = nil,
        showWick: Bool = true,
        closeUp: Bool = false,
        bodySize: LumiBodySize = .default,
        eyes: String = LumiCatalog.defaultEye,
        smile: String = LumiCatalog.defaultSmile,
        glasses: Bool = false
    ) {
        self.size = bodySize.cheeks
        self.showWick = showWick
        self.eyes = eyes
        switch smile {
        case "cat": self.mouth = .cat
        case "bean": self.mouth = .bean
        case "tiny": self.mouth = .tiny
        default: self.mouth = .simple
        }
        self.mouthWidth = (self.mouth == .cat && glasses) ? 0.88 : 1

        self.bodyColor = ivory.cgColor
        self.lightColor = amber.cgColor
        self.edgeColor = rim?.cgColor
        self.inkColor = ink.cgColor

        let alpha = closeUp ? 76 : lumiShadowAlpha(widthDp)
        let mid = Int((Float(alpha) * 0.38947).rounded())
        let rgb = shadow.rgb
        self.baseGrad = CGGradient(
            colorsSpace: LumiARGB.sRGBSpace,
            colors: [
                LumiARGB(rgb: rgb, alpha: 0).cgColor,
                LumiARGB(rgb: rgb, alpha: UInt8(mid)).cgColor,
                LumiARGB(rgb: rgb, alpha: UInt8(alpha)).cgColor,
            ] as CFArray,
            locations: [0, 0.72, 1]
        )
        self.tipGrad = CGGradient(
            colorsSpace: LumiARGB.sRGBSpace,
            colors: [
                LumiARGB(rgb: amber.rgb, alpha: 0x29).cgColor,
                LumiARGB(rgb: amber.rgb, alpha: 0).cgColor,
            ] as CFArray,
            locations: [0, 1]
        )
        self.starPath = LumiSVGPath.parse(Self.starPathData)
    }

    func drawStar(_ cg: CGContext) {
        cg.setFillColor(lightColor)
        cg.addPath(starPath)
        cg.fillPath()
    }

    func drawStar(_ cg: CGContext, color: LumiARGB, alpha: Float) {
        cg.setFillColor(color.scaledAlpha(alpha).cgColor)
        cg.addPath(starPath)
        cg.fillPath()
    }

    private func addCrown(to path: CGMutablePath, x: Float, y: Float, flick: Float, visible: Bool) {
        if visible {
            path.addCurve(
                to: CGPoint(x: CGFloat(x - 3), y: CGFloat(y + 1)),
                control1: CGPoint(x: -10, y: -66),
                control2: CGPoint(x: CGFloat(x - 9), y: CGFloat(y + 8))
            )
            path.addQuadCurve(
                to: CGPoint(x: CGFloat(x + 1), y: CGFloat(y + 2)),
                control: CGPoint(x: CGFloat(x + 1), y: CGFloat(y - 3))
            )
            path.addQuadCurve(
                to: CGPoint(x: CGFloat(x - 6 + 8 * flick), y: -66),
                control: CGPoint(x: CGFloat(x + 1), y: CGFloat(y + 11))
            )
        } else {
            path.addCurve(
                to: CGPoint(x: 7, y: -66),
                control1: CGPoint(x: -12, y: -66),
                control2: CGPoint(x: -4, y: -66)
            )
        }
    }

    /** Origin at the bottom centre. */
    func drawBody(_ cg: CGContext, bend: Float = 0, tipAlpha: Float = 1, flick: Float = 0, tiltedHat: Bool = false) {
        let x = 13 + bend
        let y = -81 + bend * 0.46
        let dome = CGMutablePath()
        dome.move(to: CGPoint(x: -68, y: -9))
        dome.addCurve(to: CGPoint(x: -23, y: -64), control1: CGPoint(x: -66, y: -37), control2: CGPoint(x: -49, y: -59))
        addCrown(to: dome, x: x, y: y, flick: flick, visible: showWick && !tiltedHat)
        dome.addCurve(to: CGPoint(x: 68, y: -10), control1: CGPoint(x: 43, y: -64), control2: CGPoint(x: 65, y: -40))
        dome.addQuadCurve(to: CGPoint(x: 59, y: -1), control: CGPoint(x: 69, y: -1))
        dome.addQuadCurve(to: CGPoint(x: -59, y: -1), control: CGPoint(x: 0, y: 2))
        dome.addQuadCurve(to: CGPoint(x: -68, y: -9), control: CGPoint(x: -69, y: -1))
        dome.closeSubpath()
        paintDome(cg, dome: dome, x: x, y: y, tipAlpha: tiltedHat ? 0 : tipAlpha, scene: nil)
    }

    private func paintDome(_ cg: CGContext, dome: CGPath, x: Float, y: Float, tipAlpha: Float, scene: LumiBodyLight?, drop: Float = 0) {
        cg.setFillColor(bodyColor)
        cg.addPath(dome)
        cg.fillPath()

        if let baseGrad {
            cg.saveGState()
            cg.addPath(dome)
            cg.clip()
            // Match Android LumiArtwork.kt: scale vertical gradient around y = -39 by (1 + drop / 41) -> end y = 2 + drop.
            cg.drawLinearGradient(
                baseGrad,
                start: CGPoint(x: 0, y: -39),
                end: CGPoint(x: 0, y: CGFloat(2 + max(0, drop))),
                options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
            )
            cg.restoreGState()
        }

        scene?.draw(cg, skin: dome)

        if showWick && tipAlpha > 0, let tipGrad {
            cg.saveGState()
            cg.addPath(dome)
            cg.clip()
            cg.setAlpha(CGFloat(min(tipAlpha, 1)))
            let tipCenter = CGPoint(x: CGFloat(x), y: CGFloat(y))
            cg.drawRadialGradient(
                tipGrad,
                startCenter: tipCenter, startRadius: 0,
                endCenter: tipCenter, endRadius: 16,
                options: [.drawsAfterEndLocation]
            )
            cg.restoreGState()
        }

        if let edgeColor {
            cg.saveGState()
            cg.setStrokeColor(edgeColor)
            cg.setLineCap(.round)
            cg.setLineJoin(.round)
            cg.setLineWidth(CGFloat(lumiRimWidth))
            cg.addPath(dome)
            cg.strokePath()
            cg.restoreGState()
        }
    }

    /** Model sheet 11. Only launch blends from the system splash silhouette. */
    func drawSoftBody(
        _ cg: CGContext, x: Float, y: Float, puff: Float, tipAlpha: Float, tiltedHat: Bool,
        round: Float = 0, drop: Float = 0, flick: Float = 0, softness: Float = 1, scene: LumiBodyLight? = nil
    ) {
        if softness == 0 {
            drawBody(cg, tipAlpha: tipAlpha)
            return
        }
        let cheek = 63.5 + size * (7.6 + 1.86 * puff) - 1.2 * round
        let cy = -14.2 - 4 * round - size * (3.4 + 1.05 * puff)
        let joinX = 50 + 3 * size - 5 * round
        let joinY = -1.5 + 0.596 * drop - 0.68 * round
        let dx = 9 + 3 * size + round
        let dy = 2.1 + 3.5 * round
        let bottom = 0.5 + drop
        func blend(_ splash: Float, _ soft: Float) -> CGFloat {
            CGFloat(softness == 1 ? soft : lerpF(splash, soft, softness))
        }
        let dome = CGMutablePath()
        dome.move(to: CGPoint(x: blend(-68, -cheek), y: blend(-9, cy)))
        dome.addCurve(
            to: CGPoint(x: blend(-54.5, -57), y: blend(-45.125, -43)),
            control1: CGPoint(x: blend(-67, -cheek), y: blend(-23, cy - 11)),
            control2: CGPoint(x: blend(-62.25, -64), y: blend(-35.5, -36))
        )
        dome.addCurve(
            to: CGPoint(x: -23, y: -64),
            control1: CGPoint(x: blend(-46.75, -49), y: blend(-54.75, -52)),
            control2: CGPoint(x: blend(-36, -38), y: blend(-61.5, -61))
        )
        addCrown(to: dome, x: x, y: y, flick: flick, visible: showWick && !tiltedHat)
        dome.addCurve(
            to: CGPoint(x: blend(49.875, 57), y: blend(-48.5, -43)),
            control1: CGPoint(x: blend(25, 31), y: -65),
            control2: CGPoint(x: blend(39.5, 48), y: blend(-58.5, -52))
        )
        dome.addCurve(
            to: CGPoint(x: blend(68, cheek), y: blend(-10, cy)),
            control1: CGPoint(x: blend(60.25, 64), y: blend(-38.5, -36)),
            control2: CGPoint(x: blend(66.5, cheek), y: blend(-25, cy - 11))
        )
        dome.addCurve(
            to: CGPoint(x: blend(59, joinX), y: blend(-1, joinY)),
            control1: CGPoint(x: blend(68 + 2.0 / 3.0, cheek), y: blend(-4, cy + 11)),
            control2: CGPoint(x: blend(65 + 2.0 / 3.0, joinX + dx), y: blend(-1, joinY - dy))
        )
        dome.addCurve(
            to: CGPoint(x: 0, y: CGFloat(bottom)),
            control1: CGPoint(x: blend(118.0 / 3.0, joinX - dx), y: blend(0, joinY + dy)),
            control2: CGPoint(x: blend(59.0 / 3.0, 22), y: blend(0.5, bottom))
        )
        dome.addCurve(
            to: CGPoint(x: blend(-59, -joinX), y: blend(-1, joinY)),
            control1: CGPoint(x: blend(-59.0 / 3.0, -22), y: blend(0.5, bottom)),
            control2: CGPoint(x: blend(-118.0 / 3.0, -joinX + dx), y: blend(0, joinY + dy))
        )
        dome.addCurve(
            to: CGPoint(x: blend(-68, -cheek), y: blend(-9, cy)),
            control1: CGPoint(x: blend(-65 - 2.0 / 3.0, -joinX - dx), y: blend(-1, joinY - dy)),
            control2: CGPoint(x: blend(-68 - 2.0 / 3.0, -cheek), y: blend(-11.0 / 3.0, cy + 11))
        )
        dome.closeSubpath()
        paintDome(cg, dome: dome, x: x, y: y, tipAlpha: tiltedHat ? 0 : tipAlpha, scene: scene, drop: drop)
    }

    /** Director and Nightcap sit behind the wick. Fitted hats have no exposed tip. */
    func drawFrontWick(
        _ cg: CGContext, x: Float, y: Float, tipAlpha: Float, flick: Float = 0, scene: LumiBodyLight? = nil
    ) {
        let wick = CGMutablePath()
        wick.move(to: CGPoint(x: -15, y: -59))
        wick.addCurve(
            to: CGPoint(x: CGFloat(x - 3), y: CGFloat(y + 1)),
            control1: CGPoint(x: -9, y: -65),
            control2: CGPoint(x: CGFloat(x - 9), y: CGFloat(y + 8))
        )
        wick.addQuadCurve(
            to: CGPoint(x: CGFloat(x + 1), y: CGFloat(y + 2)),
            control: CGPoint(x: CGFloat(x + 1), y: CGFloat(y - 3))
        )
        wick.addQuadCurve(
            to: CGPoint(x: CGFloat(x - 6 + 8 * flick), y: -66),
            control: CGPoint(x: CGFloat(x + 1), y: CGFloat(y + 11))
        )
        wick.addCurve(
            to: CGPoint(x: -15, y: -59),
            control1: CGPoint(x: 3, y: -60),
            control2: CGPoint(x: -8, y: -57)
        )
        wick.closeSubpath()
        paintDome(cg, dome: wick, x: x, y: y, tipAlpha: tipAlpha, scene: scene)
    }

    /** The face, with its origin between the eyes. Mirrors `LumiArtwork.drawSoftFace`. */
    func drawSoftFace(
        _ cg: CGContext,
        poseLids: Float, poseJoy: Float, poseWonder: Float, cheeks: Float, gazeX: Float,
        mood: LumiMoodFace? = nil, settled: Float = 0, concern: Float = 0, curious: Bool = false,
        showEyes: Bool = true, play: LumiPlayFace? = nil, eyeDx: Float = 0, eyeDy: Float = 0
    ) {
        let delight = mood?.happy.eye ?? 0
        let giggle = play?.giggle ?? 0
        let lids = max(poseLids, max(delight, giggle))
        let own = mood?.rest ?? 1
        let startled = (play?.startled ?? 0) * own
        let sleepy = (play?.sleepy ?? 0) * own
        let joy = delight > 0 ? max(poseJoy, delight / lids) : poseJoy
        let smile = max(poseJoy, mood?.happy.mouth ?? 0)
        let wonder = poseWonder * (1 - delight)
        let lifted = max(wonder, max(1 - own, startled))

        if showEyes {
            for side in [-1, 1] {
                let sideF = Float(side)
                cg.saveGState()
                cg.translateBy(x: CGFloat(25 * sideF), y: 0)
                if gazeX != 0 { cg.scaleBy(x: CGFloat(1 - gazeX * sideF * 0.055), y: 1) }
                if cheeks > 0 {
                    let y = CGFloat(11 - 6 * cheeks)
                    let edge = CGFloat(13 * sideF)
                    let clip = CGMutablePath()
                    clip.move(to: CGPoint(x: -edge, y: -13))
                    clip.addLine(to: CGPoint(x: edge, y: -13))
                    clip.addLine(to: CGPoint(x: edge, y: y))
                    clip.addQuadCurve(to: CGPoint(x: -edge, y: y + 10), control: CGPoint(x: 0, y: y - 2))
                    clip.closeSubpath()
                    cg.addPath(clip)
                    cg.clip()
                }
                if eyeDx != 0 || eyeDy != 0 { cg.translateBy(x: CGFloat(eyeDx), y: CGFloat(eyeDy)) }

                if lids <= 0.62 {
                    let rx = CGFloat(8.35 + 0.7 * startled)
                    let ry = CGFloat((8.35 * (1 + 0.06 * wonder) + 1.5 * startled) * (1 - lids))
                    let closing = lids / 0.62
                    if let mood, mood.rest < 1 {
                        clipMood(cg, mood: mood, side: sideF, open: 1 - closing)
                    }
                    if eyes == "cozy" {
                        let resting = max(1 - max(closing, lifted), 0)
                        let y = CGFloat(-3 - 2 * closing - 12 * lifted)
                        let droop = CGFloat(3 * resting)
                        let edge = CGFloat(12 * sideF)
                        let lid = CGMutablePath()
                        lid.move(to: CGPoint(x: -edge, y: y))
                        lid.addQuadCurve(to: CGPoint(x: edge, y: y + droop), control: CGPoint(x: 0, y: y + droop / 2 - CGFloat(4 * resting)))
                        lid.addLine(to: CGPoint(x: edge, y: 12))
                        lid.addLine(to: CGPoint(x: -edge, y: 12))
                        lid.closeSubpath()
                        cg.addPath(lid)
                        cg.clip()
                    } else if eyes == "smug" {
                        let gone = min(max(closing, lifted / 0.7), 1)
                        let y = CGFloat(lerpF(-1.6, -5.5 * (1 - closing), gone))
                        let reach = CGFloat(lerpF(9.2, 2.5, gone))
                        cg.setStrokeColor(inkColor)
                        cg.setLineCap(.round)
                        cg.setLineWidth(4)
                        cg.move(to: CGPoint(x: -reach, y: y))
                        cg.addLine(to: CGPoint(x: reach, y: y))
                        cg.strokePath()
                        let top = y - CGFloat(4 * gone)
                        cg.clip(to: CGRect(x: -13, y: top, width: 26, height: 13 - top))
                    }
                    if sleepy > 0 {
                        let heavy = sleepy * (1 - closing)
                        let y = CGFloat(-11 + 12 * heavy)
                        let lid = CGMutablePath()
                        lid.move(to: CGPoint(x: -12, y: y))
                        lid.addQuadCurve(to: CGPoint(x: 12, y: y), control: CGPoint(x: 0, y: y + CGFloat(1.7 * heavy)))
                        lid.addLine(to: CGPoint(x: 12, y: 12))
                        lid.addLine(to: CGPoint(x: -12, y: 12))
                        lid.closeSubpath()
                        cg.addPath(lid)
                        cg.clip()
                    }
                    cg.setFillColor(inkColor)
                    cg.fillEllipse(in: CGRect(x: -rx, y: -ry, width: 2 * rx, height: 2 * ry))
                } else {
                    let u = (lids - 0.62) / 0.38
                    let eased = smoothstep(u)
                    let h = lerpF(8.35 * 0.38, 1.95, u)
                    let width = lerpF(7.6, 7.3, giggle)
                    let span = lerpF(0.005, width, eased)
                    let stretch = (lerpF(8.35, width + 1.95, eased) - span) / h
                    cg.translateBy(x: 0, y: CGFloat(lerpF(joy, 1.5, giggle) * eased))
                    cg.scaleBy(x: CGFloat(stretch), y: 1)
                    let arc = CGMutablePath()
                    arc.move(to: CGPoint(x: CGFloat(-span / stretch), y: 0))
                    arc.addQuadCurve(
                        to: CGPoint(x: CGFloat(span / stretch), y: 0),
                        control: CGPoint(x: 0, y: CGFloat(lerpF(-1.8 - 6.7 * joy + 7.6 * settled, -9, giggle) * eased * eased))
                    )
                    cg.setStrokeColor(inkColor)
                    cg.setLineCap(.round)
                    cg.setLineJoin(.round)
                    cg.setLineWidth(CGFloat(2 * h))
                    cg.addPath(arc)
                    cg.strokePath()
                }
                cg.restoreGState()
            }
        }

        // Mouth
        let irritated = mood?.irritated.mouth ?? 0
        let sad = mood?.sad.mouth ?? 0
        func toMood(_ ownVal: Float, _ cross: Float, _ low: Float, _ laugh: Float) -> Float {
            let base = lerpF(ownVal, laugh, giggle)
            return base + irritated * (cross - base) + sad * (low - base)
        }
        func ownVal(_ i: Int) -> Float {
            lerpF(lerpF(lerpF(mouth.rest[i], mouth.happy[i], smile), mouth.settled[i], settled), mouth.worried[i], concern)
        }
        func point(_ i: Int) -> Float {
            toMood(ownVal(i), LumiMoodFace.irritatedMouth[i], LumiMoodFace.sadMouth[i], LumiMoodFace.giggleMouth[i])
        }

        let gape: Float = play != nil ? wonder * (1 - settled) : (settled > 0 ? 0 : wonder)
        let yawn = play?.yawn ?? 0
        let gasp: Float = concern > 0 ? 0 : max(gape, max(yawn, startled)) * max(1 - irritated - sad, 0) * (1 - giggle)
        let all = gape + yawn + startled
        let capW: Float = all > 0 ? ((curious ? 2.95 : 3.9) * gape + 3.6 * yawn + 5.4 * startled) / all : 3.9
        let capH: Float = all > 0 ? ((curious ? 3.15 : 5.15) * gape + 4.8 * yawn + 7.2 * startled) / all : 5.15
        let curl = max(1 - gasp / 0.68, 0)
        let flat = 1 - curl * curl
        let open = smoothstep((gasp - 0.17) / 0.83)
        let width = toMood(mouthWidth, 1, 1, 1)
        let rx = lerpF(point(0) * width, 0.005, gasp)
        let cx = lerpF(point(1) * width, 0.005, gasp)
        let start = lerpF(point(2), 7.8, flat)
        let first = lerpF(point(3), 7.8, flat)

        let mPath = CGMutablePath()
        mPath.move(to: CGPoint(x: CGFloat(-rx), y: CGFloat(start)))
        if mouth == .cat && irritated + sad + giggle > 0 {
            func xVal(_ ownX: Float, _ share: Float) -> Float {
                func line(_ m: [Float]) -> Float { (m[0] + m[1]) * share }
                return lerpF(
                    toMood(ownX * mouthWidth, line(LumiMoodFace.irritatedMouth), line(LumiMoodFace.sadMouth), line(LumiMoodFace.giggleMouth)),
                    0.005, gasp
                )
            }
            func yVal(_ ownY: Float, _ share: Float) -> Float {
                func line(_ m: [Float]) -> Float { lerpF(m[2], m[3], share) }
                return lerpF(
                    toMood(ownY, line(LumiMoodFace.irritatedMouth), line(LumiMoodFace.sadMouth), line(LumiMoodFace.giggleMouth)),
                    7.8, flat
                )
            }
            let dip = lerpF(ownVal(2), ownVal(3), 2.0 / 3.0)
            let outerX = xVal((ownVal(0) + 2 * ownVal(1)) / 3, 0.5)
            let innerX = xVal(2 * ownVal(1) / 3, 0.25)
            let outerY = yVal(dip, 0.5)
            let innerY = yVal(dip, 0.75)
            mPath.addCurve(
                to: CGPoint(x: 0, y: CGFloat(yVal(ownVal(2), 0.75))),
                control1: CGPoint(x: CGFloat(-outerX), y: CGFloat(outerY)),
                control2: CGPoint(x: CGFloat(-innerX), y: CGFloat(innerY))
            )
            mPath.addCurve(
                to: CGPoint(x: CGFloat(rx), y: CGFloat(start)),
                control1: CGPoint(x: CGFloat(innerX), y: CGFloat(innerY)),
                control2: CGPoint(x: CGFloat(outerX), y: CGFloat(outerY))
            )
        } else if mouth == .cat {
            mPath.addQuadCurve(to: CGPoint(x: 0, y: CGFloat(start)), control: CGPoint(x: CGFloat(-cx), y: CGFloat(first)))
            mPath.addQuadCurve(to: CGPoint(x: CGFloat(rx), y: CGFloat(start)), control: CGPoint(x: CGFloat(cx), y: CGFloat(first)))
        } else {
            mPath.addCurve(
                to: CGPoint(x: CGFloat(rx), y: CGFloat(lerpF(point(5), 7.8, flat))),
                control1: CGPoint(x: CGFloat(-cx), y: CGFloat(first)),
                control2: CGPoint(x: CGFloat(cx), y: CGFloat(lerpF(point(4), 7.8, flat)))
            )
        }

        cg.saveGState()
        cg.translateBy(x: 0, y: 7.8)
        cg.scaleBy(x: 1, y: CGFloat(lerpF(1, capH / capW, open)))
        cg.translateBy(x: 0, y: -7.8)
        cg.setStrokeColor(inkColor)
        cg.setLineCap(.round)
        cg.setLineJoin(.round)
        cg.setLineWidth(CGFloat(lerpF(point(6) + 1.9 * (play?.laugh ?? 0), 2 * capW, open)))
        cg.addPath(mPath)
        cg.strokePath()
        cg.restoreGState()
    }

    private func clipMood(_ cg: CGContext, mood: LumiMoodFace, side: Float, open: Float) {
        let irritated = mood.irritated.eye * open
        let sad = mood.sad.eye * open
        let clip = CGMutablePath()
        clip.move(to: CGPoint(x: CGFloat(-12 * side), y: CGFloat(-11 + 14 * irritated + 4 * sad)))
        clip.addQuadCurve(
            to: CGPoint(x: CGFloat(12 * side), y: CGFloat(-11 + 5 * irritated + 14 * sad)),
            control: CGPoint(x: CGFloat(-1 * side), y: CGFloat(-11 + 9.875 * irritated + 12 * sad))
        )
        clip.addLine(to: CGPoint(x: CGFloat(12 * side), y: 12))
        clip.addLine(to: CGPoint(x: CGFloat(-12 * side), y: 12))
        clip.closeSubpath()
        cg.addPath(clip)
        cg.clip()
    }
}
