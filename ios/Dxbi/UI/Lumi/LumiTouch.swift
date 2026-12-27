import CoreGraphics
import Foundation
import Observation
import QuartzCore
import SwiftUI
import UIKit
import UIKit.UIGestureRecognizerSubclass

// Shared hit testing, 120Hz physics frame driver, UIKit touch overlay, and cached projector beams
// for the three full-screen Lumi stages (`LumiTouch.kt`, `VeraLumiStage.kt`).

/** Where Lumi and the star are on screen right now, in points. Written by the stage while it draws. */
final class LumiHit {
    var x: Float = 0
    var top: Float = 0
    var rx: Float = 1
    var ry: Float = 1
    /** One artwork unit, in points. */
    var unit: Float = 1
    var starX: Float = 0
    var starY: Float = 0
    /** 0 while there is no star on the tuft or thrown from it. */
    var starR: Float = 0
    /** A tap above Lumi, between here and its head and this far to the side, plays the entrance again. */
    var replayTop: Float = 0
    var replayReach: Float = 0

    func onStar(_ p: CGPoint) -> Bool {
        starR > 0 && hypotf(Float(p.x) - starX, Float(p.y) - starY) <= starR
    }

    func onBody(_ p: CGPoint) -> Bool {
        let px = Float(p.x)
        let py = Float(p.y)
        let dx = (px - x) / (rx * 1.06)
        let dy = (py - (top + ry * 0.62)) / (ry * 0.85)
        return py >= top - ry * 0.06 && dx * dx + dy * dy <= 1.05
    }

    func replays(_ p: CGPoint) -> Bool {
        let px = Float(p.x)
        let py = Float(p.y)
        return py < top && py > replayTop && abs(px - x) <= replayReach
    }

    func across(_ p: CGPoint) -> Float {
        lumiClamp((Float(p.x) - x) / max(rx, 1), -1, 1)
    }
}

/** The curtain's own fade, for the stage's light: `exit` runs 0..1 while the curtain leaves. */
func lumiCurtainFade(_ exit: Float) -> Float {
    exit <= 0 ? 1 : 1 - lumiEaseOutCurve(min(exit, 1))
}

/** Shared stage beam intensity matching `computeStageBeamAlpha` in `VeraLumiStage.kt`. */
func computeStageBeamAlpha(physics: LumiStagePhysics, apertureIntensity: Float, calm: Bool) -> Float {
    if calm { return LumiSpec.calmBeamFactor }
    let breathWave = 0.5 - 0.5 * cosf(physics.clock * (2 * Float.pi / LumiStagePhysics.breathPeriodS))
    let breathPulse = 0.90 + 0.10 * breathWave
    let stageGain = lumiClamp(apertureIntensity, 0.45, 1) * 0.35 + 0.65
    return lumiClamp(physics.beamGain * breathPulse * stageGain, 0, 1)
}

// MARK: - Monotonic 120Hz Stage Frame Driver

/**
 * Drives `LumiStagePhysics` from a `CADisplayLink` and passes its `LumiBuzz` vibrations to UIKit haptics.
 * Stops the display link completely under Reduce Motion / `calm` or `freezePreview` so resting stages ask for zero frames.
 */
@MainActor
@Observable
final class LumiStageDriver {
    private(set) var frameTick: UInt64 = 0

    @ObservationIgnored private(set) var drawCount: UInt64 = 0
    @ObservationIgnored private var lastDrawnTick: UInt64 = 0
    @ObservationIgnored private var physics: LumiStagePhysics?
    @ObservationIgnored private var calm = false
    @ObservationIgnored private var mounted = false
    @ObservationIgnored private var inBackground = false
    @ObservationIgnored nonisolated(unsafe) private var displayLink: CADisplayLink?

    deinit {
        displayLink?.invalidate()
    }

    func noteCanvasDraw(tick: UInt64) {
        lastDrawnTick = tick
        drawCount &+= 1
    }

    var isRunning: Bool { displayLink != nil }

    func bind(physics: LumiStagePhysics, calm: Bool) {
        self.physics = physics
        self.calm = calm
        self.mounted = true
        if calm {
            stopDisplayLink()
            physics.resetToCalm()
            frameTick &+= 1
            return
        }
        if physics.freezePreview || inBackground {
            stopDisplayLink()
            frameTick &+= 1
            return
        }
        startDisplayLink()
    }

    func setInBackground(_ bg: Bool) {
        inBackground = bg
        if bg {
            stopDisplayLink()
        } else {
            wakeIfNeeded()
        }
    }

    func wakeIfNeeded() {
        guard mounted, !inBackground, !calm, let physics, !physics.freezePreview else { return }
        startDisplayLink()
    }

    func stop() {
        mounted = false
        stopDisplayLink()
    }

    private func stopDisplayLink() {
        displayLink?.invalidate()
        displayLink = nil
    }

    private func startDisplayLink() {
        guard displayLink == nil else { return }
        let proxy = StageLinkProxy(owner: self)
        let link = CADisplayLink(target: proxy, selector: #selector(StageLinkProxy.onFrame(_:)))
        if #available(iOS 15.0, *) {
            link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        }
        link.add(to: .main, forMode: .common)
        displayLink = link
    }

    fileprivate func onFrame(_ link: CADisplayLink) {
        guard mounted, !inBackground, !calm, let physics else {
            stopDisplayLink()
            return
        }
        if physics.freezePreview {
            stopDisplayLink()
            return
        }
        let nowNs = Int64(link.timestamp * 1_000_000_000)
        if physics.advanceTo(nowNs) {
            frameTick &+= 1
        }
        switch physics.takeBuzz() {
        case .none: break
        case .press: UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .tick: VeraHaptics.tick()
        case .hold: VeraHaptics.hold()
        }
    }
}

private final class StageLinkProxy: NSObject {
    weak var owner: LumiStageDriver?
    init(owner: LumiStageDriver) { self.owner = owner }
    @objc @MainActor func onFrame(_ link: CADisplayLink) {
        guard let owner else { link.invalidate(); return }
        owner.onFrame(link)
    }
}

// MARK: - Shared Stage Touch Overlay (`LumiTouch.kt`)

/**
 * Touching Lumi, the same on the three loading screens.
 * Finger squashes on land, tap brings a mood, still hold pets, pull stretches, tap on star throws it,
 * eyes follow the finger, and tapping the space above Lumi replays the entrance.
 */
struct LumiStageTouchOverlay: UIViewRepresentable {
    var physics: LumiStagePhysics
    var hit: LumiHit
    var consumeDrag: Bool
    var onResumeFromFreeze: (() -> Void)? = nil

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.backgroundColor = .clear
        let gesture = LumiStageGestureRecognizer()
        gesture.delegate = context.coordinator
        context.coordinator.gesture = gesture
        context.coordinator.consumeDrag = consumeDrag
        view.addGestureRecognizer(gesture)
        updateGesture(gesture)
        return view
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        context.coordinator.consumeDrag = consumeDrag
        if let gesture = context.coordinator.gesture {
            updateGesture(gesture)
        }
    }

    static func dismantleUIView(_ uiView: UIView, coordinator: Coordinator) {
        coordinator.gesture?.releaseIfActive()
    }

    private func updateGesture(_ gesture: LumiStageGestureRecognizer) {
        gesture.physics = physics
        gesture.hit = hit
        gesture.consumeDrag = consumeDrag
        gesture.onResumeFromFreeze = onResumeFromFreeze
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        fileprivate weak var gesture: LumiStageGestureRecognizer?
        var consumeDrag = false

        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
        ) -> Bool {
            !consumeDrag
        }
    }
}

fileprivate final class LumiStageGestureRecognizer: UIGestureRecognizer {
    weak var physics: LumiStagePhysics?
    weak var hit: LumiHit?
    var consumeDrag = false
    var onResumeFromFreeze: (() -> Void)?

    private let slop: CGFloat = 12
    private weak var activeTouch: UITouch?
    private var downPos: CGPoint = .zero
    private var downTime: TimeInterval = 0
    private var onStar = false
    private var onBody = false
    private var replays = false
    private var moved = false
    private var woke = false

    override init(target: Any?, action: Selector?) {
        super.init(target: target, action: action)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
    }

    private func look(_ p: CGPoint, in view: UIView) {
        guard !onStar, let physics, let hit else { return }
        let w = max(Float(view.bounds.width) * 0.46, 1)
        let h = max(Float(view.bounds.height) * 0.42, 1)
        physics.pointerActive = true
        physics.pointerX = lumiClamp((Float(p.x) - hit.x) / w, -1, 1)
        physics.pointerY = lumiClamp((Float(p.y) - (hit.top + hit.ry * 0.45)) / h, -1, 0.7)
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesBegan(touches, with: event)
        guard activeTouch == nil, let touch = touches.first, let view, let physics, let hit else { return }
        activeTouch = touch
        downPos = touch.location(in: view)
        // (when the finger did it, not when the app got round to it: on a busy phone a quick tap would count as a hold)
        downTime = touch.timestamp
        moved = false
        woke = false

        onStar = hit.onStar(downPos)
        onBody = !onStar && hit.onBody(downPos)
        replays = !onStar && !onBody && !physics.star.thrown && physics.mayReplay && hit.replays(downPos)

        look(downPos, in: view)
        if onStar {
            physics.tapStar(Float(downPos.x) - hit.starX)
        } else if onBody {
            physics.pressBody(hit.across(downPos))
        } else {
            woke = physics.wake()
        }
        if consumeDrag && (onBody || onStar) {
            state = .began
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesMoved(touches, with: event)
        guard let touch = activeTouch, touches.contains(touch), let view, let physics, let hit else { return }
        let p = touch.location(in: view)
        let dx = p.x - downPos.x
        let dy = p.y - downPos.y
        if hypot(dx, dy) > slop { moved = true }
        look(p, in: view)
        if onBody {
            let unit = max(hit.unit, 0.01)
            physics.dragBody(hit.across(p), dx: Float(dx) / unit, dy: Float(dy) / unit, moved: moved)
        }
        if consumeDrag && state == .began {
            state = .changed
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesEnded(touches, with: event)
        guard let touch = activeTouch, touches.contains(touch) else { return }
        let heldMs = Int64(max(0, (touch.timestamp - downTime) * 1000))
        finish(lifted: true, heldMs: heldMs)
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesCancelled(touches, with: event)
        guard activeTouch != nil else { return }
        finish(lifted: false, heldMs: 0)
    }

    override func reset() {
        super.reset()
        releaseIfActive()
    }

    func releaseIfActive() {
        guard activeTouch != nil else { return }
        let wasBody = onBody
        activeTouch = nil
        onStar = false
        onBody = false
        replays = false
        moved = false
        woke = false
        if let physics {
            physics.pointerActive = false
            if wasBody {
                physics.releaseBody(lifted: false, heldMs: 0)
            }
        }
    }

    private func finish(lifted: Bool, heldMs: Int64) {
        let wasBody = onBody
        let wasReplays = replays
        let wasMoved = moved
        let wasWoke = woke
        activeTouch = nil
        onStar = false
        onBody = false
        replays = false
        moved = false
        woke = false

        if let physics {
            physics.pointerActive = false
            if wasBody {
                physics.releaseBody(lifted: lifted, heldMs: heldMs)
            }
            if wasReplays && lifted && !wasMoved && !wasWoke && Float(heldMs) < LumiStagePhysics.petHoldS * 1000 {
                let wasFrozen = physics.freezePreview
                physics.replayIntro()
                if wasFrozen { onResumeFromFreeze?() }
            }
        }
        state = (state == .began || state == .changed) ? (lifted ? .ended : .cancelled) : .failed
    }
}

// MARK: - Cached Blurred Tungsten Projector Beam Layer (`StageBeamLayer` in `VeraLumiStage.kt`)

/**
 * Static GPU-cached blurred beam variant (Normal, Irritated copper, Sad muted).
 * Blurs once per `(variant, flame.id)` via `.drawingGroup()` and cross-fades opacity strictly on the GPU.
 */
struct LumiStageBeamLayer: View {
    var variant: LumiStageReaction
    var flame: LumiFlamePreset
    var alpha: Double

    var body: some View {
        LumiStageBeamArt(variant: variant, flame: flame)
            .blur(radius: 26)
            .drawingGroup()
            .id("\(variant)-\(flame.id)")
            .opacity(min(max(alpha, 0), 1))
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

private struct LumiStageBeamArt: View {
    var variant: LumiStageReaction
    var flame: LumiFlamePreset

    var body: some View {
        Canvas(opaque: false, rendersAsynchronously: false) { context, size in
            let w = Float(size.width)
            let h = Float(size.height)
            guard w > 1, h > 1 else { return }
            let cx = w * 0.5
            let isLandscape = w > h
            let domeW = max(min(w * 0.74, h * (isLandscape ? 0.42 : 0.44), 348), 148)
            let domeH = domeW * (isLandscape ? 0.62 : 0.68)
            let baseY = h + domeH * 0.02
            let crownY = baseY - domeH
            let beamEndY = crownY + domeH * 0.42

            let isDefault = flame.id == LumiCatalog.defaultFlame
            let beamPrimary = isDefault ? LumiARGB.amber : flame.outer
            let beamSecondary = isDefault ? LumiARGB.brandCopper : flame.rim
            let beamCoreCol = isDefault ? LumiARGB.beamCore : flame.core

            context.withCGContext { cg in
                // Radial ambient glow
                let ambientStops: [(CGFloat, LumiARGB)]
                let ambientR: CGFloat
                switch variant {
                case .irritated:
                    ambientStops = [(0, LumiARGB.angerCoral.withAlpha(0.19)), (0.50, LumiARGB.brandCopper.withAlpha(0.09)), (1, LumiARGB.brandCopper.withAlpha(0))]
                    ambientR = CGFloat(max(w * 0.60, h * 0.44))
                case .sad:
                    ambientStops = [(0, LumiARGB.gloomBlue.withAlpha(0.15)), (0.54, LumiARGB.errorCopper.withAlpha(0.05)), (1, LumiARGB.errorCopper.withAlpha(0))]
                    ambientR = CGFloat(max(w * 0.56, h * 0.42))
                default:
                    ambientStops = [(0, beamPrimary.withAlpha(0.23)), (0.48, beamSecondary.withAlpha(0.08)), (1, beamSecondary.withAlpha(0))]
                    ambientR = CGFloat(max(w * 0.60, h * 0.44))
                }
                if let grad = lumiRadialGradient(ambientStops) {
                    let center = CGPoint(x: CGFloat(cx), y: CGFloat(crownY * 0.68))
                    cg.drawRadialGradient(grad, startCenter: center, startRadius: 0, endCenter: center, endRadius: ambientR, options: [])
                }

                func cone(_ topHalf: Float, _ botHalf: Float, _ clipEndY: Float, _ gradEndY: Float, _ stops: [(CGFloat, LumiARGB)]) {
                    let path = CGMutablePath()
                    path.move(to: CGPoint(x: CGFloat(cx - topHalf), y: 0))
                    path.addLine(to: CGPoint(x: CGFloat(cx + topHalf), y: 0))
                    path.addLine(to: CGPoint(x: CGFloat(cx + botHalf), y: CGFloat(clipEndY)))
                    path.addLine(to: CGPoint(x: CGFloat(cx - botHalf), y: CGFloat(clipEndY)))
                    path.closeSubpath()
                    guard let grad = lumiLinearGradient(stops) else { return }
                    cg.saveGState()
                    cg.addPath(path)
                    cg.clip()
                    cg.drawLinearGradient(grad, start: CGPoint(x: 0, y: 0), end: CGPoint(x: 0, y: CGFloat(gradEndY)), options: [])
                    cg.restoreGState()
                }

                let outerStops: [(CGFloat, LumiARGB)]
                let midStops: [(CGFloat, LumiARGB)]
                switch variant {
                case .irritated:
                    outerStops = [(0, LumiARGB.brandCopper.withAlpha(0.05)), (0.24, LumiARGB.brandCopper.withAlpha(0.16)), (0.72, LumiARGB.angerCoral.withAlpha(0.08)), (1, LumiARGB.angerCoral.withAlpha(0))]
                    midStops = [(0, LumiARGB.beamCore.withAlpha(0.07)), (0.28, LumiARGB.brandCopper.withAlpha(0.24)), (0.78, LumiARGB.angerCoral.withAlpha(0.09)), (1, LumiARGB.angerCoral.withAlpha(0))]
                case .sad:
                    outerStops = [(0, LumiARGB.errorAmber.withAlpha(0.04)), (0.28, LumiARGB.errorAmber.withAlpha(0.10)), (0.76, LumiARGB.errorCopper.withAlpha(0.04)), (1, LumiARGB.errorCopper.withAlpha(0))]
                    midStops = [(0, LumiARGB.beamCore.withAlpha(0.05)), (0.30, LumiARGB.errorAmber.withAlpha(0.14)), (0.78, LumiARGB.errorCopper.withAlpha(0.04)), (1, LumiARGB.errorCopper.withAlpha(0))]
                default:
                    outerStops = [(0, beamPrimary.withAlpha(0.06)), (0.24, beamPrimary.withAlpha(0.15)), (0.74, beamSecondary.withAlpha(0.07)), (1, beamSecondary.withAlpha(0))]
                    midStops = [(0, beamCoreCol.withAlpha(0.08)), (0.28, beamPrimary.withAlpha(0.24)), (0.78, beamSecondary.withAlpha(0.08)), (1, beamSecondary.withAlpha(0))]
                }
                let isSad = variant == .sad
                let coreStops: [(CGFloat, LumiARGB)] = [
                    (0, beamCoreCol.withAlpha(isSad ? 0.04 : 0.08)),
                    (0.32, beamCoreCol.withAlpha(isSad ? 0.12 : 0.26)),
                    (0.62, beamPrimary.withAlpha(isSad ? 0.05 : 0.13)),
                    (0.92, beamPrimary.withAlpha(0)),
                ]
                cone(domeW * 0.30, domeW * 0.52, beamEndY, beamEndY, outerStops)
                cone(domeW * 0.21, domeW * 0.40, beamEndY, beamEndY, midStops)
                cone(domeW * 0.12, domeW * 0.26, beamEndY - domeH * 0.06, beamEndY, coreStops)
            }
        }
    }
}

func lumiRadialGradient(_ stops: [(CGFloat, LumiARGB)]) -> CGGradient? {
    let colors = stops.map { $0.1.cgColor } as CFArray
    let locations = stops.map { $0.0 }
    return CGGradient(colorsSpace: LumiARGB.sRGBSpace, colors: colors, locations: locations)
}

func lumiLinearGradient(_ stops: [(CGFloat, LumiARGB)]) -> CGGradient? {
    let colors = stops.map { $0.1.cgColor } as CFArray
    let locations = stops.map { $0.0 }
    return CGGradient(colorsSpace: LumiARGB.sRGBSpace, colors: colors, locations: locations)
}
