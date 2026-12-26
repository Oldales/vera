import CoreGraphics
import Foundation
import SwiftUI

/**
 * Selectable "Lumi spiral" pre-video loading stage.
 * Lumi stands low on the screen; the star loops above in five varied golden-ratio arcs and lands back on the tuft.
 * Mirrors `VeraLumiSpiralStage` in `VeraLumiSpiralStage.kt`.
 */
struct VeraLumiSpiralStage: View {
    var physics: LumiStagePhysics
    var apertureIntensity: Float = 1
    var appearance: LumiAppearance? = nil
    var consumeDrag: Bool = false
    var coversScreen: Bool = true
    var stillOverride: Bool? = nil
    /** Off for a drawing of the stage: ImageRenderer can't draw the layer that takes the touches */
    var touch: Bool = true
    var hitBox: LumiHit? = nil
    var driverBox: LumiStageDriver? = nil
    var exit: () -> Float = { 0 }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var ownedDriver = LumiStageDriver()
    @State private var ownedHit = LumiHit()
    @State private var cache = LumiSpiralCache()

    private var activeDriver: LumiStageDriver { driverBox ?? ownedDriver }
    private var activeHit: LumiHit { hitBox ?? ownedHit }
    private var calm: Bool { stillOverride ?? reduceMotion }
    private var look: LumiAppearance { appearance ?? VeraLumiLook.shared.appearance }

    var body: some View {
        let currentLook = look
        let isCalm = calm
        let driver = activeDriver
        let hit = activeHit
        ZStack {
            LumiSpiralCanvas(
                driver: driver,
                physics: physics,
                hit: hit,
                cache: cache,
                look: currentLook,
                apertureIntensity: apertureIntensity,
                calm: isCalm,
                exit: exit
            )
            if touch && !isCalm {
                LumiStageTouchOverlay(
                    physics: physics,
                    hit: hit,
                    consumeDrag: consumeDrag,
                    onResumeFromFreeze: { driver.wakeIfNeeded() }
                )
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background { if coversScreen { LumiCoversScreen() } }
        .accessibilityHidden(true)
        .onAppear {
            activeDriver.setInBackground(scenePhase == .background)
            activeDriver.bind(physics: physics, calm: isCalm)
        }
        .onDisappear { activeDriver.stop() }
        .onChange(of: scenePhase, initial: true) { _, phase in activeDriver.setInBackground(phase == .background) }
        .onChange(of: ObjectIdentifier(physics)) { _, _ in activeDriver.bind(physics: physics, calm: isCalm) }
        .onChange(of: isCalm) { _, next in activeDriver.bind(physics: physics, calm: next) }
    }
}

private final class LumiSpiralCache {
    struct Key: Equatable {
        var width: Int
        var height: Int
        var look: LumiAppearance
    }

    var key: Key?
    var art: LumiStageArt?
    var choreo: LumiSpiralChoreo?
    let pose = LumiSpiralChoreo.Pose()
    var unitPx: Float = 1
    var domeW: Float = 136
    var baseY: Float = 0
    var topLimit: Float = 0
    var floorR: Float = 100
    var glowR: Float = 70
    var floorGrad: CGGradient?
    var glowGrad: CGGradient?

    func ensure(width: Float, height: Float, look: LumiAppearance) {
        let nextKey = Key(width: Int((width * 2).rounded()), height: Int((height * 2).rounded()), look: look)
        if key == nextKey, art != nil { return }
        key = nextKey

        let cx = width * 0.5
        let isLandscape = width > height
        let baseLine = height * (isLandscape ? 0.93 : 0.86)
        let topLim = height * (isLandscape ? 0.27 : 0.30)
        let upx = max(
            min(
                (baseLine - topLim) / LumiSpiralChoreo.extentTop,
                (width * 0.5 - 16) / LumiSpiralChoreo.extentHalfW,
                1.5
            ),
            0.45
        )
        let dw = 136 * upx
        let stageArt = LumiStageArt(appearance: look, width: dw, cx: cx, height: height, baseLine: baseLine)
        self.art = stageArt
        self.choreo = LumiSpiralChoreo(hat: look.accessory, bodySize: look.bodySize)
        self.unitPx = upx
        self.domeW = dw
        self.baseY = stageArt.baseY
        self.topLimit = topLim
        self.floorR = dw * 0.95
        self.glowR = LumiSpiralChoreo.starTip * upx * 1.9

        let isDefault = look.flameId == LumiCatalog.defaultFlame
        let light = isDefault ? LumiARGB.amber : look.flame.outer
        let lightCore = isDefault ? LumiARGB.beamCore : look.flame.core
        self.floorGrad = lumiRadialGradient([
            (0, light.withAlpha(0.30)),
            (0.45, light.withAlpha(0.11)),
            (1, light.withAlpha(0)),
        ])
        self.glowGrad = lumiRadialGradient([
            (0, lightCore.withAlpha(0.34)),
            (0.35, light.withAlpha(0.16)),
            (1, light.withAlpha(0)),
        ])
    }
}

private struct LumiSpiralCanvas: View {
    var driver: LumiStageDriver
    var physics: LumiStagePhysics
    var hit: LumiHit
    var cache: LumiSpiralCache
    var look: LumiAppearance
    var apertureIntensity: Float
    var calm: Bool
    var exit: () -> Float

    var body: some View {
        let tick = driver.frameTick
        Canvas(opaque: false, rendersAsynchronously: false) { context, size in
            let liveTick = driver.frameTick
            driver.noteCanvasDraw(tick: tick &+ liveTick)
            let w = Float(size.width)
            let h = Float(size.height)
            guard w > 1, h > 1 else { return }
            let cx = w * 0.5

            cache.ensure(width: w, height: h, look: look)
            guard let art = cache.art, let choreo = cache.choreo else { return }
            let pose = cache.pose
            let unitPx = cache.unitPx
            let domeW = cache.domeW
            let baseY = cache.baseY
            let u = domeW / 320

            let dip: Float = (!calm && physics.replayDipRemaining > 0)
                ? smoothstep(1 - physics.replayDipRemaining / LumiStagePhysics.replayDipS)
                : 0
            let tMs = calm ? LumiSpiralChoreo.restS * 1000 : LumiSpiralChoreo.cycleMs(at: physics.introElapsed)
            let shakePx: Float = (!calm && physics.shakeTimer > 0)
                ? sinf(physics.clock * 58) * 6.5 * u * lumiClamp(physics.shakeTimer / 0.42, 0, 1)
                : 0
            let air: Float = calm ? 0 : physics.empty() * physics.depth
            let exitNow = exit()
            let leaving = exitNow * Float(LumiGoodbye.ms)
            let pop = LumiGoodbye.pop(leaving)
            let fade = lumiCurtainFade(exitNow)
            let extraDx: Float = calm ? 0 : physics.leanX * 7 + shakePx / unitPx + physics.playX
            let extraLean: Float = calm ? 0 : physics.leanRot * 2.2 + physics.moodTiltDeg
            let extraSX: Float = calm ? 1 : physics.playSX * (1 + 0.014 * air) * (1 - 0.040 * pop)
            let extraSY: Float = calm ? 1 : physics.playSY * (1 - 0.022 * air) * (1 + 0.075 * pop)

            choreo.pose(
                tMs,
                out: pose,
                rest: calm ? 1 : dip,
                extraDx: extraDx,
                extraLeanDeg: lumiClamp(lumiClamp(extraLean, -8, 8) + physics.playLean, -14, 14),
                extraSX: lumiClamp(extraSX, 0.80, 1.24),
                extraSY: lumiClamp(extraSY, 0.74, 1.26),
                press: physics.playWick,
                play: physics.star,
                loop: calm ? 0 : LumiSpiralChoreo.loopAt(physics.introElapsed),
                face: calm ? 0 : 1.5 * physics.airOfFace,
                tuft: calm ? nil : physics.tuft,
                clock: physics.clock
            )
            pose.puff += 0.29 * physics.petting.stroke
            let duck = LumiGoodbye.duck(leaving) * (h - baseY + 160 * unitPx)

            let beamAlpha = computeStageBeamAlpha(physics: physics, apertureIntensity: apertureIntensity, calm: calm)
            let sadDim = 1 - 0.45 * (calm ? 0 : physics.sadBeamW)

            let starPxX = cx + pose.starX * unitPx
            let starPxY = baseY + pose.starY * unitPx
                + (duck + LumiGoodbye.duck(leaving) * physics.star.lift * unitPx) * (1 - pose.flight)
            if leaving <= 0 { physics.starStays = 1 - pose.flight }
            let starAlpha = lerpF(fade, 1, physics.starStays)

            let sx = pose.sx
            let sy = pose.sy
            hit.x = cx + pose.bodyDx * unitPx
            hit.top = baseY + pose.bodyDy * unitPx - art.bodyHeight * sy
            hit.rx = domeW * 0.5 * sx
            hit.ry = art.bodyHeight * sy
            hit.unit = unitPx
            hit.starX = starPxX
            hit.starY = starPxY
            hit.starR = (!calm && physics.starThere) ? physics.star.reach * unitPx : 0
            hit.replayTop = cache.topLimit
            hit.replayReach = hit.rx * 1.6

            context.withCGContext { cg in
                // 1. Soft floor light pool
                if let floorGrad = cache.floorGrad {
                    let fa = lumiClamp(0.85 * beamAlpha * sadDim * fade, 0, 1)
                    if fa > 0.005 {
                        cg.saveGState()
                        cg.setAlpha(CGFloat(fa))
                        cg.translateBy(x: CGFloat(cx + pose.bodyDx * unitPx), y: CGFloat(baseY - 2 * unitPx))
                        cg.scaleBy(x: 1, y: 0.22)
                        cg.drawRadialGradient(floorGrad, startCenter: .zero, startRadius: 0, endCenter: .zero, endRadius: CGFloat(cache.floorR), options: [])
                        cg.restoreGState()
                    }
                }

                // 2. Flying star glow (behind body)
                if pose.flight > 0.01, let glowGrad = cache.glowGrad {
                    let g = lumiClamp(pose.flight * beamAlpha * sadDim * fade, 0, 1)
                    if g > 0.005 {
                        cg.saveGState()
                        cg.setAlpha(CGFloat(g))
                        cg.translateBy(x: CGFloat(starPxX), y: CGFloat(starPxY))
                        cg.scaleBy(x: CGFloat(pose.starSize), y: CGFloat(pose.starSize))
                        cg.drawRadialGradient(glowGrad, startCenter: .zero, startRadius: 0, endCenter: .zero, endRadius: CGFloat(cache.glowR), options: [])
                        cg.restoreGState()
                    }
                }

                // 3. Lumi body and face
                cg.saveGState()
                cg.translateBy(x: CGFloat(pose.bodyDx * unitPx), y: CGFloat(pose.bodyDy * unitPx + duck))
                cg.translateBy(x: CGFloat(cx), y: CGFloat(baseY))
                cg.rotate(by: CGFloat(pose.leanDeg) * .pi / 180)
                cg.scaleBy(x: CGFloat(sx), y: CGFloat(sy))
                cg.translateBy(x: CGFloat(-cx), y: CGFloat(-baseY))

                art.drawBodyPose(cg, pose: pose, calm: calm)

                let gw = pose.gazeWeight
                let gazeX = lerpF(calm ? 0 : physics.faceX * 0.8, pose.gazeX, gw)
                let gazeY = lerpF(calm ? -0.4 : physics.faceY * 0.8, pose.gazeY, gw)
                let blink: Float = calm ? 0 : physics.blinkClose * (1 - pose.eyeWeight)
                let mood = calm ? nil : physics.mood
                let faceDx = (gazeX * 7 + physics.playFaceX) * unitPx
                let faceDy = (gazeY * 5 * (1 - (mood?.sad.lift ?? 0)) + pose.faceY + (mood?.drop ?? 0) + physics.playFaceY) * unitPx

                cg.saveGState()
                cg.translateBy(x: CGFloat(faceDx), y: CGFloat(look.faceOffsetY(faceDy, unit: art.unit)))
                cg.translateBy(x: CGFloat(cx), y: CGFloat(art.eyeY))
                cg.rotate(by: CGFloat(-pose.leanDeg * 0.27) * .pi / 180)
                cg.translateBy(x: CGFloat(-cx), y: CGFloat(-art.eyeY))

                art.drawStageFace(
                    cg,
                    physics: calm ? nil : physics,
                    cheeks: pose.cheeks,
                    lids: pose.lids,
                    joy: pose.joy,
                    wonder: pose.wonder,
                    blink: blink,
                    gazeX: gazeX,
                    bye: LumiGoodbye.joy(leaving),
                    eyeDx: calm ? 0 : physics.eyeDx(live: 1 - pose.eyeWeight, lead: 9 * (pose.eyeX - pose.gazeX * gw) + 1.6 * pose.eyeX),
                    eyeDy: calm ? 0 : physics.eyeDy(live: 1 - pose.eyeWeight, lead: 6 * (pose.eyeY - pose.gazeY * gw) + 0.8 * pose.eyeY)
                )
                if look.hasGlasses { art.drawGlasses(cg) }
                cg.restoreGState()
                cg.restoreGState()

                // 4. World-space stretched star
                cg.saveGState()
                cg.translateBy(x: CGFloat(starPxX), y: CGFloat(starPxY))
                cg.rotate(by: CGFloat(pose.stretchDir) * .pi / 180)
                cg.scaleBy(x: CGFloat(pose.stretch), y: CGFloat(1 / pose.stretch))
                cg.rotate(by: CGFloat(pose.starAngle - pose.stretchDir) * .pi / 180)
                let starScale = CGFloat(pose.starSize * unitPx)
                cg.scaleBy(x: starScale, y: starScale)
                art.drawStarShape(cg, color: look.flame.swatch, alpha: starAlpha)
                cg.restoreGState()
            }
        }
    }
}

/**
 * Unified pre-video loading stage switcher for the player curtain and Customise Lumi preview.
 * Dispatches `"lumi"`, `"lumi_flare"`, and `"lumi_spiral"` while sharing `LumiStagePhysics` across handoffs.
 */
struct LumiLoadingStage: View {
    var style: String
    var physics: LumiStagePhysics
    var apertureIntensity: Float = 1
    var appearance: LumiAppearance? = nil
    var consumeDrag: Bool = false
    var coversScreen: Bool = true
    var stillOverride: Bool? = nil
    /** Off for a drawing of the stage: ImageRenderer can't draw the layer that takes the touches */
    var touch: Bool = true
    var hitBox: LumiHit? = nil
    var driverBox: LumiStageDriver? = nil
    var exit: () -> Float = { 0 }

    var body: some View {
        switch style {
        case "lumi_flare":
            VeraLumiFlareStage(
                physics: physics,
                apertureIntensity: apertureIntensity,
                appearance: appearance,
                consumeDrag: consumeDrag,
                coversScreen: coversScreen,
                stillOverride: stillOverride,
                touch: touch,
                hitBox: hitBox,
                driverBox: driverBox,
                exit: exit
            )
        case "lumi_spiral":
            VeraLumiSpiralStage(
                physics: physics,
                apertureIntensity: apertureIntensity,
                appearance: appearance,
                consumeDrag: consumeDrag,
                coversScreen: coversScreen,
                stillOverride: stillOverride,
                touch: touch,
                hitBox: hitBox,
                driverBox: driverBox,
                exit: exit
            )
        default:
            VeraLumiStage(
                physics: physics,
                apertureIntensity: apertureIntensity,
                appearance: appearance,
                consumeDrag: consumeDrag,
                coversScreen: coversScreen,
                stillOverride: stillOverride,
                touch: touch,
                hitBox: hitBox,
                driverBox: driverBox,
                exit: exit
            )
        }
    }
}
