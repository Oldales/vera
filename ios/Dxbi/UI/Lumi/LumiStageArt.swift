import CoreGraphics
import Foundation

/**
 * Shared stage art and face anchors for the three Lumi loading stages, Launch, and Little Lumi.
 * Mirrors `LumiStageArt` (`LumiAppearance.kt`), `LumiPortrait` (`LumiPortrait.kt`), and `LumiPeekSpark` (`LumiPeek.kt`).
 */
final class LumiStageArt {
    private let bodySize: LumiBodySize
    private let headwear: LumiAccessoryPreset
    private let tiltedHat: Bool
    private let costume: LumiCostume
    private let art: LumiArtwork
    private let cx: Float
    private let playFace = LumiPlayFace()

    let unit: Float
    let baseY: Float
    let bodyHeight: Float
    let crownY: Float
    let eyeY: Float

    init(
        appearance: LumiAppearance,
        width: Float,
        cx: Float,
        height: Float,
        density: Float = 1,
        baseLine: Float? = nil,
        closeUp: Bool = false,
        body: LumiBodyPreset? = nil,
        glint: LumiARGB? = nil
    ) {
        let resolvedBody = body ?? appearance.body
        self.bodySize = appearance.bodySize
        self.headwear = appearance.accessory
        self.tiltedHat = headwear.wickInFront
        self.costume = LumiCostume(look: appearance, body: resolvedBody)
        self.cx = cx
        self.unit = width / 136
        self.art = LumiArtwork(
            ivory: resolvedBody.swatch,
            amber: glint ?? appearance.flame.swatch,
            ink: resolvedBody.eyeInk,
            widthDp: width / density,
            shadow: resolvedBody.shadow,
            rim: resolvedBody.rim,
            showWick: !headwear.coversWick,
            closeUp: closeUp,
            bodySize: bodySize,
            eyes: appearance.eyeId,
            smile: appearance.smileId,
            glasses: appearance.hasGlasses
        )
        self.baseY = baseLine ?? (height - width / 136)
        self.bodyHeight = 81 * unit
        self.crownY = self.baseY - 66 * unit
        self.eyeY = self.baseY - 33 * unit
    }

    private func onFace(_ cg: CGContext, _ draw: () -> Void) {
        cg.saveGState()
        cg.translateBy(x: CGFloat(cx), y: CGFloat(baseY))
        cg.scaleBy(x: CGFloat(unit), y: CGFloat(unit))
        draw()
        cg.restoreGState()
    }

    func drawBody(
        _ cg: CGContext, starPop: Float, calm: Bool,
        sx: Float = 1, sy: Float = 1, motion: Float = 0
    ) {
        cg.saveGState()
        cg.translateBy(x: CGFloat(cx), y: CGFloat(baseY))
        cg.scaleBy(x: CGFloat(unit), y: CGFloat(unit))
        let swing: Float = calm ? 0 : motion
        costume.behind(cg, motion: swing)
        if bodySize == .default {
            art.drawBody(cg, tipAlpha: starPop, tiltedHat: tiltedHat)
        } else {
            art.drawSoftBody(cg, x: 13, y: -81, puff: 1, tipAlpha: starPop, tiltedHat: tiltedHat)
        }
        costume.front(cg, motion: swing, sx: sx, sy: sy)
        if tiltedHat { art.drawFrontWick(cg, x: 13, y: -81, tipAlpha: starPop) }
        if starPop > 0 {
            cg.translateBy(x: CGFloat(LumiSpiralChoreo.restX), y: CGFloat(LumiSpiralChoreo.restY - headwear.liftAt(sy)))
            cg.rotate(by: -6 * .pi / 180)
            let s = CGFloat(0.86 * starPop)
            cg.scaleBy(x: s, y: s)
            art.drawStar(cg)
        }
        cg.restoreGState()
    }

    func drawFace(_ cg: CGContext, showEyes: Bool = true) {
        drawFacePose(cg, cheeks: 0, lids: 0, joy: 0, wonder: 0, gazeX: 0, showEyes: showEyes)
    }

    func drawFlareBody(
        _ cg: CGContext, pose: LumiFlarePose, calm: Bool, faceOffset: Float,
        sx: Float, sy: Float, scene: LumiBodyLight? = nil
    ) {
        let motion: Float = calm ? 0 : pose.flop
        costume.scene = scene
        let markOffset = faceOffset - 5 * pose.cheeks - 1.7 * bodySize.cheeks
        onFace(cg) {
            costume.behind(cg, motion: motion)
            art.drawSoftBody(cg, x: pose.wickX, y: pose.wickY, puff: pose.puff, tipAlpha: pose.tip, tiltedHat: tiltedHat, scene: scene)
            costume.front(cg, motion: motion, sx: sx, sy: sy, markOffset: markOffset)
            if tiltedHat { art.drawFrontWick(cg, x: pose.wickX, y: pose.wickY, tipAlpha: pose.tip, scene: scene) }
        }
    }

    func drawStageFace(
        _ cg: CGContext, physics: LumiStagePhysics?,
        cheeks: Float, lids: Float, joy: Float, wonder: Float, blink: Float,
        gazeX: Float = 0, startled: Float = 0, bye: Float = 0, eyeDx: Float = 0, eyeDy: Float = 0
    ) {
        guard let physics else {
            drawFacePose(cg, cheeks: cheeks, lids: max(lids, joy), joy: joy, wonder: wonder * (1 - joy), gazeX: gazeX)
            return
        }
        let mood = physics.mood
        let pet = physics.petting
        let nap = physics.nap
        let star = physics.star
        let own = mood.rest
        let start = max(startled, nap.startled)
        let cheer = max(pet.cheer, max(star.cheer, bye))
        let settled = max(pet.settled, nap.doze * (1 - start) * (1 - bye))
        let glad = max(joy, cheer * (1 - pet.settled)) * own
        playFace.giggle = pet.giggle
        playFace.laugh = pet.laugh
        playFace.startled = start * (1 - bye)
        playFace.sleepy = nap.sleepy * (1 - start) * (1 - bye)
        playFace.yawn = nap.yawn * (1 - start) * (1 - bye)
        drawFacePose(
            cg,
            cheeks: max(cheeks, max(0.47 * pet.stroke, 0.24 * cheer)),
            lids: max(max(lids, max(joy, cheer)) * own, max(blink * (1 - star.gasp), settled)),
            joy: glad,
            wonder: max(wonder, star.gasp * own) * (1 - glad),
            gazeX: gazeX,
            mood: mood,
            settled: settled,
            play: playFace,
            eyeDx: eyeDx,
            eyeDy: eyeDy
        )
    }

    func drawBodyPose(_ cg: CGContext, pose: LumiSpiralChoreo.Pose, calm: Bool, softness: Float = 1) {
        let swing: Float = calm ? 0 : pose.hatMotion
        let x = 13 + pose.bend
        let y = -81 + pose.wickDy
        onFace(cg) {
            let hop = calm ? nil : pose
            costume.behind(cg, motion: swing, hop: hop)
            art.drawSoftBody(
                cg, x: x, y: y, puff: pose.puff, tipAlpha: pose.tipAlpha, tiltedHat: tiltedHat,
                round: pose.round, drop: pose.drop, flick: pose.flick, softness: softness
            )
            costume.front(
                cg, motion: swing, sx: pose.sx, sy: pose.sy,
                markOffset: pose.faceY - 5 * pose.cheeks - 1.7 * bodySize.cheeks, hop: hop
            )
            if tiltedHat { art.drawFrontWick(cg, x: x, y: y, tipAlpha: pose.tipAlpha, flick: pose.flick) }
        }
    }

    func drawFacePose(
        _ cg: CGContext, cheeks: Float, lids: Float, joy: Float, wonder: Float,
        gazeX: Float, mood: LumiMoodFace? = nil,
        settled: Float = 0, concern: Float = 0, curious: Bool = false,
        showEyes: Bool = true, play: LumiPlayFace? = nil, eyeDx: Float = 0, eyeDy: Float = 0
    ) {
        cg.saveGState()
        cg.translateBy(x: CGFloat(cx), y: CGFloat(eyeY))
        cg.scaleBy(x: CGFloat(unit), y: CGFloat(unit))
        art.drawSoftFace(
            cg, poseLids: lids, poseJoy: joy, poseWonder: wonder, cheeks: cheeks, gazeX: gazeX,
            mood: mood, settled: settled, concern: concern, curious: curious,
            showEyes: showEyes, play: play, eyeDx: eyeDx, eyeDy: eyeDy
        )
        cg.restoreGState()
    }

    func drawGlasses(_ cg: CGContext) {
        onFace(cg) { costume.glasses(cg) }
    }

    func drawStarShape(_ cg: CGContext) {
        art.drawStar(cg)
    }

    func drawStarShape(_ cg: CGContext, color: LumiARGB, alpha: Float) {
        art.drawStar(cg, color: color, alpha: alpha)
    }
}

/**
 * Launch and Little Lumi draw in artwork units, with the origin at the belly.
 * Mirrors `LumiPortrait.kt`.
 */
final class LumiPortrait {
    private let stage: LumiStageArt
    private let glasses: Bool

    init(
        look: LumiAppearance,
        widthDp: Float = 136,
        body: LumiBodyPreset? = nil,
        glint: LumiARGB? = nil
    ) {
        self.stage = LumiStageArt(
            appearance: look,
            width: 136,
            cx: 0,
            height: 0,
            density: 136 / widthDp,
            baseLine: 0,
            body: body,
            glint: glint
        )
        self.glasses = look.hasGlasses
    }

    func body(_ cg: CGContext, pose: LumiSpiralChoreo.Pose, calm: Bool, softness: Float = 1) {
        stage.drawBodyPose(cg, pose: pose, calm: calm, softness: softness)
    }

    func face(
        _ cg: CGContext, pose: LumiSpiralChoreo.Pose,
        settled: Float = 0, concern: Float = 0, curious: Bool = false,
        eyeDx: Float = 0, eyeDy: Float = 0
    ) {
        fromBelly(cg) {
            stage.drawFacePose(
                cg, cheeks: pose.cheeks, lids: pose.lids, joy: pose.joy, wonder: pose.wonder,
                gazeX: pose.gazeX, mood: nil, settled: settled, concern: concern, curious: curious,
                eyeDx: eyeDx, eyeDy: eyeDy
            )
            if glasses { stage.drawGlasses(cg) }
        }
    }

    func cheerGlasses(_ cg: CGContext) {
        if glasses { fromBelly(cg) { stage.drawGlasses(cg) } }
    }

    func star(_ cg: CGContext) {
        stage.drawStarShape(cg)
    }

    private func fromBelly(_ cg: CGContext, _ draw: () -> Void) {
        cg.saveGState()
        cg.translateBy(x: 0, y: CGFloat(-stage.eyeY))
        draw()
        cg.restoreGState()
    }
}

/** One closed contour, from a small round light to the full four-point silhouette (`LumiPeekSpark`). */
final class LumiPeekSpark {
    private let star: LumiARGB
    private let glow: LumiARGB

    init(look: LumiAppearance) {
        self.star = look.flame.swatch
        self.glow = look.flameId == LumiCatalog.defaultFlame ? LumiARGB(0xFFFF_D881) : look.flame.pale
    }

    func draw(_ cg: CGContext, open: Float, alpha: Float) {
        func mix(_ a: Float, _ b: Float) -> CGFloat { CGFloat(lerpF(a, b, open)) }
        let a = mix(3.5, 34), b = mix(3.5, 31)
        let dx = mix(1.45, 1.9), dy = mix(1.45, 2)
        let w = mix(4.1, 37), h = mix(4.1, 40)
        let x1 = mix(2.47, 7), y1 = mix(3.09, 12)
        let x2 = mix(3.09, 11), y2 = mix(2.47, 8)
        let shape = CGMutablePath()
        shape.move(to: CGPoint(x: -dx, y: -a))
        shape.addQuadCurve(to: CGPoint(x: dx, y: -a), control: CGPoint(x: 0, y: -h))
        shape.addCurve(to: CGPoint(x: b, y: -dy), control1: CGPoint(x: x1, y: -y1), control2: CGPoint(x: x2, y: -y2))
        shape.addQuadCurve(to: CGPoint(x: b, y: dy), control: CGPoint(x: w, y: 0))
        shape.addCurve(to: CGPoint(x: dx, y: a), control1: CGPoint(x: x2, y: y2), control2: CGPoint(x: x1, y: y1))
        shape.addQuadCurve(to: CGPoint(x: -dx, y: a), control: CGPoint(x: 0, y: h))
        shape.addCurve(to: CGPoint(x: -b, y: dy), control1: CGPoint(x: -x1, y: y1), control2: CGPoint(x: -x2, y: y2))
        shape.addQuadCurve(to: CGPoint(x: -b, y: -dy), control: CGPoint(x: -w, y: 0))
        shape.addCurve(to: CGPoint(x: -dx, y: -a), control1: CGPoint(x: -x2, y: -y2), control2: CGPoint(x: -x1, y: -y1))
        shape.closeSubpath()

        let mixed = LumiARGB.lerp(glow, star, open).withAlpha(alpha)
        cg.setFillColor(mixed.cgColor)
        cg.addPath(shape)
        cg.fillPath()
    }
}
