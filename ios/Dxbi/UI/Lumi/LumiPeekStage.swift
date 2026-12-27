import CoreGraphics
import Foundation
import SwiftUI

/**
 * The "Lumi" loading screen: Peek and Catch leading into live 120Hz touch reactions.
 * Mirrors `VeraLumiStage` in `VeraLumiStage.kt`.
 */
struct VeraLumiStage: View {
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
    @State private var cache = LumiPeekCache()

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
            LumiPeekBeams(
                driver: driver,
                physics: physics,
                flame: currentLook.flame,
                apertureIntensity: apertureIntensity,
                calm: isCalm,
                exit: exit
            )
            LumiPeekCanvas(
                driver: driver,
                physics: physics,
                hit: hit,
                cache: cache,
                look: currentLook,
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

private func peekDip(_ physics: LumiStagePhysics, calm: Bool) -> Float {
    guard !calm, physics.replayDipRemaining > 0 else { return 0 }
    return smoothstep(1 - physics.replayDipRemaining / LumiStagePhysics.replayDipS)
}

private struct LumiPeekBeams: View {
    var driver: LumiStageDriver
    var physics: LumiStagePhysics
    var flame: LumiFlamePreset
    var apertureIntensity: Float
    var calm: Bool
    var exit: () -> Float

    var body: some View {
        let _ = driver.frameTick
        let elapsed = calm ? LumiPeek.settledS : physics.introElapsed
        let intensity = 0.65 + 0.35 * lumiClamp(apertureIntensity, 0.45, 1)
        let base = Double(lerpF(LumiPeek.beam(elapsed), 0.04, peekDip(physics, calm: calm)) * intensity * lumiCurtainFade(exit()))
        ZStack {
            LumiStageBeamLayer(variant: .awe, flame: flame, alpha: base * Double(calm ? 1 : physics.normalBeamW))
            LumiStageBeamLayer(variant: .irritated, flame: flame, alpha: calm ? 0 : base * Double(physics.irritatedBeamW))
            LumiStageBeamLayer(variant: .sad, flame: flame, alpha: calm ? 0 : base * Double(physics.sadBeamW))
        }
    }
}

private final class LumiPeekCache {
    struct Key: Equatable {
        var width: Int
        var height: Int
        var look: LumiAppearance
    }

    var key: Key?
    var art: LumiStageArt?
    var peek: LumiPeek?
    var spark: LumiPeekSpark?
    var glowGrad: CGGradient?
    var glowR: Float = 0
    var domeW: Float = 0
    var domeH: Float = 0
    var baseY: Float = 0
    var u: Float = 1

    func ensure(width: Float, height: Float, look: LumiAppearance) {
        let nextKey = Key(width: Int((width * 2).rounded()), height: Int((height * 2).rounded()), look: look)
        if key == nextKey, art != nil { return }
        key = nextKey
        let cx = width * 0.5
        let isLandscape = width > height
        let rawDomeW = max(min(width * 0.74, height * (isLandscape ? 0.42 : 0.44), 348), 148)
        let dw = min(rawDomeW, height * 0.56, width * 130 / look.artworkWidth)
        let stageArt = LumiStageArt(appearance: look, width: dw, cx: cx, height: height)
        self.art = stageArt
        self.domeW = dw
        self.domeH = stageArt.bodyHeight
        self.baseY = stageArt.baseY
        self.u = dw / 320
        self.peek = LumiPeek(hat: look.accessory, bodySize: look.bodySize)
        self.spark = LumiPeekSpark(look: look)
        self.glowR = 26 * stageArt.unit
        let light = look.flameId == LumiCatalog.defaultFlame ? LumiARGB(0xFFED_B946) : look.flame.outer
        self.glowGrad = lumiRadialGradient([(0, light), (1, light.withAlpha(0))])
    }
}

private struct LumiPeekCanvas: View {
    var driver: LumiStageDriver
    var physics: LumiStagePhysics
    var hit: LumiHit
    var cache: LumiPeekCache
    var look: LumiAppearance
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
            let isLandscape = w > h

            cache.ensure(width: w, height: h, look: look)
            guard let art = cache.art, let peek = cache.peek, let spark = cache.spark else { return }
            let domeW = cache.domeW
            let domeH = cache.domeH
            let baseY = cache.baseY
            let u = cache.u

            hit.replayTop = h * (isLandscape ? 0.34 : 0.25)
            hit.replayReach = w * 0.36
            hit.unit = art.unit

            let t = calm ? LumiStagePhysics.introDurationS + 1 : physics.introElapsed
            let free: Float = (calm || physics.freezePreview) ? 0 : physics.live(smoothstep((t - 1.575) / 0.245))
            let shake = sinf(physics.clock * 58) * 6.5 * lumiClamp(physics.shakeTimer / 0.42, 0, 1)
            let exitNow = exit()
            let leaving = exitNow * Float(LumiGoodbye.ms)
            let pop = LumiGoodbye.pop(leaving)
            let air: Float = calm ? 0 : physics.empty() * physics.depth * free
            let dip = peekDip(physics, calm: calm)

            peek.sample(
                t * 1000,
                dip: dip,
                shift: free * (physics.leanX * 12 + shake) * u / art.unit + physics.playX,
                tilt: lumiClamp(free * (physics.leanRot * 2.8 + physics.moodTiltDeg), -8, 8) + physics.playLean,
                extraSX: calm ? 1 : (1 + 0.014 * air) * physics.playSX * (1 - 0.040 * pop),
                extraSY: calm ? 1 : (1 - 0.022 * air) * physics.playSY * (1 + 0.075 * pop),
                press: physics.playWick,
                play: physics.star,
                face: calm ? 0 : 1.5 * physics.airOfFace * free,
                tuft: calm ? nil : physics.tuft,
                clock: physics.clock
            )

            let duck = LumiGoodbye.duck(leaving) * 160 * art.unit
            let p = peek.pose
            let totalSX = p.sx
            let totalSY = p.sy
            let rotDeg = p.leanDeg
            let leanXPx = p.bodyDx * art.unit
            let introOffsetY = p.bodyDy * art.unit + duck

            hit.x = cx + leanXPx
            hit.top = baseY - domeH * totalSY + introOffsetY
            hit.rx = domeW * 0.5 * totalSX
            hit.ry = domeH * totalSY
            hit.starX = cx + p.starX * art.unit
            hit.starY = baseY + p.starY * art.unit
            hit.starR = (!calm && physics.starThere) ? physics.star.reach * art.unit : 0

            context.withCGContext { cg in
                cg.saveGState()
                cg.translateBy(x: CGFloat(leanXPx), y: CGFloat(introOffsetY))
                cg.translateBy(x: CGFloat(cx), y: CGFloat(baseY))
                cg.rotate(by: CGFloat(rotDeg) * .pi / 180)
                cg.scaleBy(x: CGFloat(totalSX), y: CGFloat(totalSY))
                cg.translateBy(x: CGFloat(-cx), y: CGFloat(-baseY))

                art.drawBodyPose(cg, pose: p, calm: calm)

                let faceDx = (p.gazeX * 7 + physics.playFaceX) * art.unit + free * physics.faceX * 15 * u
                let faceDy = (p.gazeY + p.faceY) * art.unit
                    + free * (physics.faceY * 10 * (1 - physics.mood.sad.lift) + physics.faceLagY * 14) * u
                    + (calm ? 0 : (physics.mood.drop + physics.playFaceY) * art.unit)

                cg.saveGState()
                cg.translateBy(x: CGFloat(faceDx), y: CGFloat(look.faceOffsetY(faceDy, unit: art.unit)))
                art.drawStageFace(
                    cg,
                    physics: calm ? nil : physics,
                    cheeks: p.cheeks,
                    lids: p.lids,
                    joy: p.joy,
                    wonder: p.wonder,
                    blink: physics.blinkClose * free,
                    gazeX: p.gazeX,
                    bye: LumiGoodbye.joy(leaving),
                    eyeDx: calm ? 0 : physics.eyeDx(live: free, lead: peek.leadX),
                    eyeDy: calm ? 0 : physics.eyeDy(live: free, lead: peek.leadY)
                )
                if look.hasGlasses { art.drawGlasses(cg) }
                cg.restoreGState()
                cg.restoreGState()

                if leaving <= 0 { physics.starStays = peek.open }
                let fade = lumiCurtainFade(exitNow)
                let starAlpha = peek.alpha * lerpF(fade, 1, physics.starStays)
                if starAlpha > 0 {
                    let fall = LumiGoodbye.duck(leaving) * physics.star.lift * art.unit
                    cg.saveGState()
                    cg.translateBy(x: CGFloat(cx + p.starX * art.unit), y: CGFloat(baseY + p.starY * art.unit + duck + fall))
                    if let glowGrad = cache.glowGrad, peek.glow * fade > 0.001 {
                        cg.saveGState()
                        cg.setAlpha(CGFloat(lumiClamp(peek.glow * fade, 0, 1)))
                        cg.drawRadialGradient(
                            glowGrad,
                            startCenter: .zero,
                            startRadius: 0,
                            endCenter: .zero,
                            endRadius: CGFloat(cache.glowR),
                            options: []
                        )
                        cg.restoreGState()
                    }
                    cg.rotate(by: CGFloat(p.starAngle) * .pi / 180)
                    let starScale = CGFloat(art.unit * LumiPeek.starScale)
                    cg.scaleBy(x: starScale, y: starScale)
                    spark.draw(cg, open: peek.open, alpha: starAlpha)
                    cg.restoreGState()
                }
            }
        }
    }
}
