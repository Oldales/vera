import CoreGraphics
import Observation
import QuartzCore
import SwiftUI
import UIKit
import UIKit.UIGestureRecognizerSubclass

/**
 * Clean smiling Lumi + star companion used across empty, loading, error, profile, party, share,
 * and startup states. Mirrors `LumiCompanion` in `VeraLumi.kt`.
 */
struct LumiCompanion: View {
    var mood: LumiMood = .idle
    var size: CGFloat = 112
    var interactive: Bool = true
    var depth: LumiDepth = .page
    var greet: Int = 0
    var appearance: LumiAppearance? = nil

    var body: some View {
        let accent = LumiARGB(rgb: VeraAccent.shared.rgb)
        LumiMark(
            size: size,
            tint: .ivory,
            glintTint: mood == .error ? .errorAmber : accent,
            eyeCutout: .eye,
            mood: mood,
            interactive: interactive,
            depth: depth,
            greet: greet,
            appearance: appearance
        )
    }
}

/**
 * Compact Wick–Porcelain Lumi with dot eyes, a four-point glint, quiet idle life (blinks, curiosity glances,
 * gentle star toss / sigh), and interactive touch reactions (soft hop + happy arcs, rapid-tap star-eye cheer
 * combo, press-and-hold petting). Freezes cleanly to its calm static pose when Reduce Motion or `still` is on,
 * and asks for zero frames while resting or hidden behind a newer Lumi (`LumiOnScreen.swift`).
 */
struct LumiMark: View {
    var size: CGFloat
    var tint: LumiARGB
    var glintTint: LumiARGB
    var useAccentGlint: Bool
    var eyeCutout: LumiARGB
    var mood: LumiMood
    var interactive: Bool
    var still: Bool
    var depth: LumiDepth
    var greet: Int
    var leaving: Bool
    var lively: Bool
    var appearance: LumiAppearance?
    var managed: Bool

    /** Backwards-compatible seam for `EmptyState`, `NoticeSheet` (`SmallLumi`), `PartyView`, `TitleView`, and `ReachFailure`. */
    init(symbol: String, size: CGFloat = 72) {
        self.size = size
        self.eyeCutout = .eye
        self.depth = .page
        self.greet = 0
        self.leaving = false
        self.lively = true
        self.appearance = nil
        self.managed = true
        switch symbol {
        case "wifi.slash":
            // Connection failures ("Couldn't reach your addons"): muted grey dome, 35% dim star, completely still.
            self.tint = .muted
            self.glintTint = .amberDim
            self.useAccentGlint = false
            self.mood = .idle
            self.interactive = false
            self.still = true
        case "person.2.fill", "checkmark":
            self.tint = .ivory
            self.glintTint = .amber
            self.useAccentGlint = true
            self.mood = .party
            self.interactive = true
            self.still = false
        case "sparkles", "arrow.down.circle":
            self.tint = .ivory
            self.glintTint = .amber
            self.useAccentGlint = true
            self.mood = .welcome
            self.interactive = true
            self.still = false
        case "eye.slash", "lock", "lock.fill":
            self.tint = .ivory
            self.glintTint = .errorAmber
            self.useAccentGlint = false
            self.mood = .error
            self.interactive = true
            self.still = false
        default:
            self.tint = .ivory
            self.glintTint = .amber
            self.useAccentGlint = true
            self.mood = .empty
            self.interactive = true
            self.still = false
        }
    }

    init(
        size: CGFloat = 20,
        tint: LumiARGB = .ivory,
        glintTint: LumiARGB = .amber,
        eyeCutout: LumiARGB = .eye,
        mood: LumiMood = .idle,
        interactive: Bool = true,
        still: Bool = false,
        depth: LumiDepth = .page,
        greet: Int = 0,
        leaving: Bool = false,
        lively: Bool = true,
        appearance: LumiAppearance? = nil,
        managed: Bool = true
    ) {
        self.size = size
        self.tint = tint
        self.glintTint = glintTint
        self.useAccentGlint = false
        self.eyeCutout = eyeCutout
        self.mood = mood
        self.interactive = interactive
        self.still = still
        self.depth = depth
        self.greet = greet
        self.leaving = leaving
        self.lively = lively
        self.appearance = appearance
        self.managed = managed
    }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.inSheet) private var inSheet
    @Environment(\.lumiPages) private var pages

    @State private var driver = LumiMarkDriver()
    @State private var presence = LumiPresence()
    @State private var presenceAlpha: CGFloat = 1
    @State private var lastGreet: Int?

    private var calm: Bool { reduceMotion || still }
    private var look: LumiAppearance { appearance ?? VeraLumiLook.shared.appearance }
    private var effectiveDepth: LumiDepth { inSheet ? .over : depth }
    private var starStays: Bool { effectiveDepth == .frame }

    private var lineupShows: Bool {
        guard managed else { return true }
        guard presence.mounted else { return true }
        guard let spot = presence.spot else { return false }
        return LumiLineup.app.shows(spot)
    }

    private var lineupOnScreen: Bool {
        guard managed else { return true }
        guard presence.mounted else { return true }
        guard let spot = presence.spot else { return false }
        return LumiLineup.app.has(spot)
    }

    var body: some View {
        let currentLook = look
        let isCalm = calm
        let showNow = lineupShows
        let mountedOnScreen = lineupOnScreen
        let alpha = managed ? (presence.mounted ? presenceAlpha : 1) : 1
        let starAlpha: CGFloat = (starStays && mountedOnScreen) ? 1 : alpha
        let resolvedGlint = useAccentGlint ? LumiARGB(rgb: VeraAccent.shared.rgb) : glintTint

        LumiMarkAlphaHost(
            driver: driver,
            look: currentLook,
            tint: tint,
            glintTint: resolvedGlint,
            eyeCutout: eyeCutout,
            mood: mood,
            calm: isCalm,
            lively: lively,
            there: Float(alpha),
            starThere: Float(starAlpha)
        )
        .frame(width: size, height: size)
        .overlay {
            if interactive && !isCalm && showNow {
                LumiMarkTouchOverlay(
                    onPress: { nx in
                        driver.wakeForTouch { $0.onPress(nx) }
                    },
                    onRelease: {
                        driver.wakeForTouch { $0.onRelease() }
                    },
                    onTap: {
                        VeraHaptics.tick()
                        driver.recordTap()
                    },
                    onHoldStart: { nx in
                        VeraHaptics.hold()
                        driver.wakeForTouch { $0.onHoldStart(nx) }
                    },
                    onHoldMove: { nx in
                        driver.wakeForTouch { $0.onHoldMove(nx) }
                    },
                    onHoldEnd: { wasPetted in
                        driver.recordHoldEnd(wasPetted: wasPetted)
                    }
                )
            }
        }
        .modifier(LumiFixtureAccessibility(
            depth: effectiveDepth.rawValue,
            visible: alpha > 0.5,
            taps: driver.tapCount,
            combos: driver.comboCount,
            pets: driver.petCount,
            draws: driver.drawCount
        ))
        .onAppear {
            lastGreet = greet
            driver.setMounted(true)
            driver.setInBackground(scenePhase == .background)
            driver.configure(mood: mood, look: currentLook, calm: isCalm, lively: lively)
            if managed {
                let shows = presence.mount(lineup: .app, depth: effectiveDepth, pages: pages, leaving: leaving)
                presenceAlpha = shows ? 1 : 0
            }
            syncDriver()
        }
        .onDisappear {
            driver.stop()
            presence.unmount()
        }
        .onChange(of: scenePhase, initial: true) { _, phase in
            driver.setInBackground(phase == .background)
        }
        .onGeometryChange(for: LumiGeoBox.self) { proxy in
            let global = proxy.frame(in: .global)
            let inScroll: Bool
            if let scrollBounds = proxy.bounds(of: .scrollView) {
                inScroll = CGRect(origin: .zero, size: proxy.size).intersects(scrollBounds)
            } else {
                inScroll = true
            }
            return LumiGeoBox(global: global, inScroll: inScroll)
        } action: { box in
            guard managed else { return }
            let visible = !box.global.isEmpty && box.inScroll && box.global.intersects(LumiWindowBounds.current)
            if let transition = presence.setGeoVisible(visible) {
                applyTransition(transition)
            }
        }
        .onScrollVisibilityChange(threshold: 0.01) { visible in
            guard managed else { return }
            if let transition = presence.setScrollVisible(visible) {
                applyTransition(transition)
            }
        }
        .onChange(of: leaving) { _, nowLeaving in
            guard managed else { return }
            if let transition = presence.setLeaving(nowLeaving) {
                applyTransition(transition)
            }
        }
        .onChange(of: showNow) { _, nowShows in
            guard managed else { return }
            if let transition = presence.lineupShowsChanged(nowShows) {
                applyTransition(transition)
            }
        }
        .onChange(of: currentLook) { _, next in
            driver.configure(mood: mood, look: next, calm: calm, lively: lively)
            syncDriver()
        }
        .onChange(of: mood) { _, next in
            driver.configure(mood: next, look: look, calm: calm, lively: lively)
            syncDriver()
        }
        .onChange(of: isCalm) { _, nextCalm in
            driver.configure(mood: mood, look: look, calm: nextCalm, lively: lively)
            syncDriver()
        }
        .onChange(of: greet) { _, next in
            guard let prev = lastGreet, next != prev else { lastGreet = next; return }
            lastGreet = next
            guard !calm else { return }
            driver.wakeForTouch { $0.hop() }
        }
    }

    private func applyTransition(_ transition: LumiPresence.Transition) {
        let target: CGFloat = transition.nowShows ? 1 : 0
        if target != presenceAlpha {
            switch transition.action {
            case .snapOff:
                presenceAlpha = 0
            case .snap:
                presenceAlpha = target
            case .animate:
                if calm {
                    presenceAlpha = target
                } else {
                    withAnimation(VeraMotion.out(transition.nowShows ? VeraMotion.ui : VeraMotion.exit)) {
                        presenceAlpha = target
                    }
                }
            }
        }
        syncDriver()
    }

    private func syncDriver() {
        driver.setVisibility(
            here: lineupShows,
            onScreen: lineupOnScreen,
            alpha: Float(managed ? (presence.mounted ? presenceAlpha : 1) : 1),
            starStays: starStays
        )
    }
}

/** Animates OneLumi presence fades (`there`, `starThere`) separately from `@Observable` frame-tick redraws
 * so `Animatable` never suppresses `LumiMarkCanvas`'s per-frame `CADisplayLink` invalidation. */
private struct LumiMarkAlphaHost: View, Animatable {
    var driver: LumiMarkDriver
    var look: LumiAppearance
    var tint: LumiARGB
    var glintTint: LumiARGB
    var eyeCutout: LumiARGB
    var mood: LumiMood
    var calm: Bool
    var lively: Bool
    var there: Float
    var starThere: Float

    var animatableData: AnimatablePair<Double, Double> {
        get { AnimatablePair(Double(there), Double(starThere)) }
        set {
            there = Float(newValue.first)
            starThere = Float(newValue.second)
        }
    }

    var body: some View {
        LumiMarkCanvas(
            driver: driver,
            look: look,
            tint: tint,
            glintTint: glintTint,
            eyeCutout: eyeCutout,
            mood: mood,
            calm: calm,
            lively: lively,
            there: there,
            starThere: starThere
        )
    }
}

/** Drawing subview so `frameTick` invalidates only the vector `Canvas`, never the surrounding view hierarchy. */
private struct LumiMarkCanvas: View {
    var driver: LumiMarkDriver
    var look: LumiAppearance
    var tint: LumiARGB
    var glintTint: LumiARGB
    var eyeCutout: LumiARGB
    var mood: LumiMood
    var calm: Bool
    var lively: Bool
    var there: Float
    var starThere: Float

    var body: some View {
        let tick = driver.frameTick
        Canvas(opaque: false, rendersAsynchronously: false) { context, canvasSize in
            let liveTick = driver.frameTick
            driver.noteCanvasDraw(tick: tick &+ liveTick)
            let w = Float(canvasSize.width)
            let h = Float(canvasSize.height)
            let unit = min(w, h) / look.artworkWidth
            guard unit > 0, starThere > 0 else { return }

            let bodyPreset = look.markBody(tint: tint, ink: eyeCutout)
            let glint = look.markGlint(mood: mood, tint: tint, glint: glintTint)
            let art = driver.portrait(look: look, widthDp: 136 * unit, body: bodyPreset, glint: glint)
            let physics = driver.physicsForDraw(mood: mood, look: look, calm: calm, lively: lively)
            let ink = bodyPreset.eyeInk
            let sparks = glint ?? look.flame.swatch
            let p = physics.pose
            let isCombo = physics.comboTimer > 0

            func x(_ v: Float) -> CGFloat { CGFloat(v / 24 * w) }
            func y(_ v: Float) -> CGFloat { CGFloat(v / 24 * h) }

            context.withCGContext { cg in
                func posed(_ draw: (CGContext) -> Void) {
                    cg.saveGState()
                    cg.translateBy(x: CGFloat(w * 0.5), y: CGFloat(h * 0.5 + (67.5 + p.bodyDy) * unit))
                    cg.rotate(by: CGFloat(p.leanDeg) * .pi / 180)
                    cg.scaleBy(x: CGFloat(unit), y: CGFloat(unit))
                    draw(cg)
                    cg.restoreGState()
                }

                func faded(_ alpha: Float, _ draw: (CGContext) -> Void) {
                    if alpha >= 1 {
                        draw(cg)
                        return
                    }
                    cg.saveGState()
                    cg.setAlpha(CGFloat(lumiClamp(alpha, 0, 1)))
                    cg.beginTransparencyLayer(auxiliaryInfo: nil)
                    draw(cg)
                    cg.endTransparencyLayer()
                    cg.restoreGState()
                }

                if there > 0 {
                    faded(there) { _ in
                        posed { c in
                            c.saveGState()
                            c.scaleBy(x: CGFloat(p.sx), y: CGFloat(p.sy))
                            art.body(c, pose: p, calm: calm)

                            c.saveGState()
                            c.translateBy(x: CGFloat(physics.faceX), y: CGFloat(-33 + look.faceOffsetY(p.faceY)))
                            if isCombo {
                                drawMiniStar(c, center: CGPoint(x: -25, y: 0), radius: 10, color: ink.cgColor, rotationDeg: physics.eyeSpin)
                                drawMiniStar(c, center: CGPoint(x: 25, y: 0), radius: 10, color: ink.cgColor, rotationDeg: -physics.eyeSpin)
                                c.saveGState()
                                c.scaleBy(x: look.hasGlasses ? 0.73 : 1, y: 1)
                                c.setFillColor(ink.cgColor)
                                c.addPath(Self.comboMouthPath)
                                c.fillPath()
                                c.addPath(Self.comboMouthPath)
                                c.clip()
                                c.setFillColor(LumiARGB.blush.cgColor)
                                c.fillEllipse(in: CGRect(x: -8, y: 9, width: 16, height: 9))
                                c.restoreGState()
                                art.cheerGlasses(c)
                            } else {
                                c.rotate(by: CGFloat(-p.leanDeg * 0.22) * .pi / 180)
                                art.face(
                                    c, pose: p,
                                    settled: physics.settled,
                                    concern: physics.concern,
                                    curious: mood == .empty,
                                    eyeDx: physics.eyeDx,
                                    eyeDy: physics.eyeDy
                                )
                            }
                            c.restoreGState()
                            c.restoreGState()
                        }
                    }
                }

                faded(starThere) { _ in
                    posed { c in
                        c.saveGState()
                        c.translateBy(x: CGFloat(p.starX), y: CGFloat(p.starY))
                        c.saveGState()
                        c.rotate(by: CGFloat(p.starAngle) * .pi / 180)
                        c.scaleBy(x: CGFloat(p.starSize), y: CGFloat(p.starSize))
                        art.star(c)
                        c.restoreGState()

                        if physics.spark > 0 {
                            let d = physics.sparkProgress
                            for side in [-1, 1] {
                                if side < 0 && mood != .party { continue }
                                let sideF = Float(side)
                                let z = CGFloat(physics.spark * (side > 0 ? 1 : 0.8) / 37)
                                c.saveGState()
                                c.translateBy(
                                    x: CGFloat(sideF * (39 + d * 14)),
                                    y: CGFloat(14 - 17 * d + (side > 0 ? 3 : 0))
                                )
                                c.rotate(by: CGFloat(-6 + sideF * 18 * d) * .pi / 180)
                                c.scaleBy(x: z, y: z)
                                art.star(c)
                                c.restoreGState()
                            }
                        }
                        c.restoreGState()
                    }
                }

                // Three-point burst in screen space during triple-tap cheer.
                if isCombo && there > 0 && physics.sparkProgress < 0.99 {
                    let progress = physics.sparkProgress
                    let easeOut = 1 - (1 - progress) * (1 - progress)
                    let sparkAlpha = lumiClamp(1 - progress * progress, 0, 1) * there
                    let sparkR = x(1.45) * CGFloat(1 - 0.55 * progress)
                    let dx = x(5.8 + 2.6 * easeOut)
                    let dy = y(5.6 - 2.2 * easeOut)
                    let spColor = sparks.withAlpha(sparkAlpha * 0.92).cgColor
                    drawMiniStar(cg, center: CGPoint(x: x(12) - dx, y: dy), radius: sparkR, color: spColor, rotationDeg: 25 * progress)
                    drawMiniStar(cg, center: CGPoint(x: x(12) + dx, y: dy), radius: sparkR * 0.85, color: spColor, rotationDeg: -25 * progress)
                    drawMiniStar(
                        cg,
                        center: CGPoint(x: x(12), y: y(1.6 - 1.4 * easeOut)),
                        radius: sparkR * 0.9,
                        color: LumiARGB.beamCore.withAlpha(sparkAlpha).cgColor,
                        rotationDeg: 45 * progress
                    )
                }
            }
        }
    }

    private static let comboMouthPath: CGPath = {
        let p = CGMutablePath()
        p.move(to: CGPoint(x: -12, y: 3))
        p.addLine(to: CGPoint(x: 12, y: 3))
        p.addCurve(to: CGPoint(x: -12, y: 3), control1: CGPoint(x: 12, y: 20), control2: CGPoint(x: -12, y: 20))
        p.closeSubpath()
        return p
    }()
}

private func drawMiniStar(_ cg: CGContext, center: CGPoint, radius: CGFloat, color: CGColor, rotationDeg: Float = 0) {
    let inner = radius * 0.28
    cg.saveGState()
    cg.translateBy(x: center.x, y: center.y)
    cg.rotate(by: CGFloat(rotationDeg) * .pi / 180)
    let p = CGMutablePath()
    p.move(to: CGPoint(x: 0, y: -radius))
    p.addLine(to: CGPoint(x: inner, y: -inner))
    p.addLine(to: CGPoint(x: radius, y: 0))
    p.addLine(to: CGPoint(x: inner, y: inner))
    p.addLine(to: CGPoint(x: 0, y: radius))
    p.addLine(to: CGPoint(x: -inner, y: inner))
    p.addLine(to: CGPoint(x: -radius, y: 0))
    p.addLine(to: CGPoint(x: -inner, y: -inner))
    p.closeSubpath()
    cg.setFillColor(color)
    cg.addPath(p)
    cg.fillPath()
    cg.restoreGState()
}

// MARK: - Zero-frame sleep driver

/**
 * Drives `LumiMarkPhysics` with a `CADisplayLink` that stops completely while resting (`idleWaitS > 0`),
 * in Calm / Reduce Motion, or when hidden behind a newer Lumi (`LumiLineup`).
 */
@MainActor
@Observable
final class LumiMarkDriver {
    private(set) var frameTick: UInt64 = 0
    private(set) var tapCount = 0
    private(set) var comboCount = 0
    private(set) var petCount = 0

    @ObservationIgnored private(set) var drawCount: UInt64 = 0
    @ObservationIgnored private var lastDrawnTick: UInt64 = 0
    @ObservationIgnored private var physics: LumiMarkPhysics?
    @ObservationIgnored private var configKey: ConfigKey?
    @ObservationIgnored private var cachedPortrait: (PortraitKey, LumiPortrait)?

    @ObservationIgnored private var mood: LumiMood = .idle
    @ObservationIgnored private var calm = false
    @ObservationIgnored private var mounted = false
    @ObservationIgnored private var inBackground = false
    @ObservationIgnored private var here = true
    @ObservationIgnored private var onScreen = true
    @ObservationIgnored private var alpha: Float = 1
    @ObservationIgnored private var starStays = false

    @ObservationIgnored nonisolated(unsafe) private var displayLink: CADisplayLink?
    @ObservationIgnored private var lastTimestamp: CFTimeInterval = 0
    @ObservationIgnored nonisolated(unsafe) private var sleepTask: Task<Void, Never>?
    @ObservationIgnored private var sleptFrom: CFTimeInterval?

    var isRunning: Bool { displayLink != nil }
    var hasPendingSleep: Bool { sleepTask != nil }

    private struct ConfigKey: Equatable {
        var mood: LumiMood
        var look: LumiAppearance
        var calm: Bool
        var lively: Bool
    }

    private struct PortraitKey: Equatable {
        var look: LumiAppearance
        var widthBucket: Int
        var body: LumiBodyPreset
        var glint: LumiARGB?
    }

    deinit {
        displayLink?.invalidate()
        sleepTask?.cancel()
    }

    func configure(mood: LumiMood, look: LumiAppearance, calm: Bool, lively: Bool) {
        let key = ConfigKey(mood: mood, look: look, calm: calm, lively: lively)
        self.mood = mood
        self.calm = calm
        if configKey != key {
            configKey = key
            physics = LumiMarkPhysics(initialMood: mood, appearance: look, lively: lively)
            stopLoop()
            frameTick &+= 1
        }
        updateSchedule()
    }

    func noteCanvasDraw(tick: UInt64) {
        lastDrawnTick = tick
        drawCount &+= 1
    }

    func physicsForDraw(mood: LumiMood, look: LumiAppearance, calm: Bool, lively: Bool) -> LumiMarkPhysics {
        let key = ConfigKey(mood: mood, look: look, calm: calm, lively: lively)
        if configKey == key, let physics { return physics }
        let created = LumiMarkPhysics(initialMood: mood, appearance: look, lively: lively)
        configKey = key
        physics = created
        return created
    }

    func portrait(look: LumiAppearance, widthDp: Float, body: LumiBodyPreset, glint: LumiARGB?) -> LumiPortrait {
        let key = PortraitKey(look: look, widthBucket: Int((widthDp * 10).rounded()), body: body, glint: glint)
        if let cached = cachedPortrait, cached.0 == key { return cached.1 }
        let created = LumiPortrait(look: look, widthDp: widthDp, body: body, glint: glint)
        cachedPortrait = (key, created)
        return created
    }

    func setMounted(_ isMounted: Bool) {
        mounted = isMounted
        if !isMounted {
            here = false
            onScreen = false
            stopLoop()
        } else {
            updateSchedule()
        }
    }

    func setInBackground(_ bg: Bool) {
        inBackground = bg
        if bg {
            stopLoop()
        } else {
            updateSchedule()
        }
    }

    func setVisibility(here: Bool, onScreen: Bool, alpha: Float, starStays: Bool) {
        self.here = here
        self.onScreen = onScreen
        self.alpha = alpha
        self.starStays = starStays
        updateSchedule()
    }

    func wakeForTouch(_ action: (LumiMarkPhysics) -> Void) {
        guard shouldStayAwake(waitS: 0), let physics else { return }
        flushSleep()
        action(physics)
        startDisplayLink()
    }

    func recordTap() {
        guard shouldStayAwake(waitS: 0), let physics else { return }
        flushSleep()
        let hadCombo = physics.comboTimer > 0
        physics.onTap()
        tapCount += 1
        if !hadCombo && physics.comboTimer > 0 { comboCount += 1 }
        startDisplayLink()
    }

    func recordHoldEnd(wasPetted: Bool) {
        guard shouldStayAwake(waitS: 0), let physics else { return }
        flushSleep()
        physics.onHoldEnd(wasPetted: wasPetted)
        if wasPetted { petCount += 1 }
        startDisplayLink()
    }

    func stop() {
        mounted = false
        here = false
        onScreen = false
        stopLoop()
    }

    private func shouldStayAwake(waitS: Float) -> Bool {
        if calm || !mounted || inBackground { return false }
        if !here && (!onScreen || (alpha <= 0 && (waitS > 0 || !starStays))) { return false }
        return true
    }

    private func updateSchedule() {
        guard !calm, let physics else {
            stopLoop()
            return
        }
        let waitS = physics.idleWaitS(mood)
        guard shouldStayAwake(waitS: waitS) else {
            stopLoop()
            return
        }
        if waitS > 0 {
            stopDisplayLink()
            scheduleSleep(seconds: waitS)
        } else {
            flushSleep()
            startDisplayLink()
        }
    }

    private func scheduleSleep(seconds: Float) {
        guard sleepTask == nil else { return }
        let start = CACurrentMediaTime()
        sleptFrom = start
        let waitMs = max(1, Int((seconds * 1000).rounded(.up)))
        sleepTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(waitMs))
            guard let self, !Task.isCancelled else { return }
            self.flushSleep()
            self.updateSchedule()
        }
    }

    private func flushSleep() {
        sleepTask?.cancel()
        sleepTask = nil
        if let start = sleptFrom, let physics {
            sleptFrom = nil
            let elapsed = Float(max(0, CACurrentMediaTime() - start))
            if elapsed > 0 { physics.skipIdle(elapsed) }
        }
    }

    private func startDisplayLink() {
        guard displayLink == nil else { return }
        lastTimestamp = 0
        let proxy = DisplayLinkProxy(owner: self)
        let link = CADisplayLink(target: proxy, selector: #selector(DisplayLinkProxy.onFrame(_:)))
        link.add(to: .main, forMode: .common)
        displayLink = link
    }

    private func stopDisplayLink() {
        displayLink?.invalidate()
        displayLink = nil
        lastTimestamp = 0
    }

    private func stopLoop() {
        stopDisplayLink()
        sleepTask?.cancel()
        sleepTask = nil
        sleptFrom = nil
    }

    fileprivate func onDisplayLinkFrame(_ link: CADisplayLink) {
        guard !calm, let physics else {
            stopLoop()
            return
        }
        let dt: Float
        if lastTimestamp == 0 {
            dt = 0.016
        } else {
            dt = Float(max(0.001, link.timestamp - lastTimestamp))
        }
        lastTimestamp = link.timestamp
        physics.step(dt, mood: mood)
        frameTick &+= 1

        let waitS = physics.idleWaitS(mood)
        if !shouldStayAwake(waitS: waitS) {
            stopLoop()
        } else if waitS > 0 {
            stopDisplayLink()
            scheduleSleep(seconds: waitS)
        }
    }
}

private final class DisplayLinkProxy: NSObject {
    weak var owner: LumiMarkDriver?
    init(owner: LumiMarkDriver) { self.owner = owner }
    @objc @MainActor func onFrame(_ link: CADisplayLink) {
        guard let owner else {
            link.invalidate()
            return
        }
        owner.onDisplayLinkFrame(link)
    }
}

// MARK: - Non-blocking touch overlay (yields vertical scroll to parent ScrollView / List)

private struct LumiMarkTouchOverlay: UIViewRepresentable {
    var onPress: (Float) -> Void
    var onRelease: () -> Void
    var onTap: () -> Void
    var onHoldStart: (Float) -> Void
    var onHoldMove: (Float) -> Void
    var onHoldEnd: (Bool) -> Void

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.backgroundColor = .clear
        let gesture = LumiMarkGestureRecognizer()
        gesture.delegate = context.coordinator
        context.coordinator.gesture = gesture
        view.addGestureRecognizer(gesture)
        updateCallbacks(gesture)
        return view
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        if let gesture = context.coordinator.gesture {
            updateCallbacks(gesture)
        }
    }

    static func dismantleUIView(_ uiView: UIView, coordinator: Coordinator) {
        coordinator.gesture?.cancelForTeardown()
    }

    private func updateCallbacks(_ gesture: LumiMarkGestureRecognizer) {
        gesture.onPress = onPress
        gesture.onRelease = onRelease
        gesture.onTap = onTap
        gesture.onHoldStart = onHoldStart
        gesture.onHoldMove = onHoldMove
        gesture.onHoldEnd = onHoldEnd
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        weak var gesture: LumiMarkGestureRecognizer?
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            true
        }
    }
}

private final class LumiMarkGestureRecognizer: UIGestureRecognizer {
    var onPress: ((Float) -> Void)?
    var onRelease: (() -> Void)?
    var onTap: (() -> Void)?
    var onHoldStart: ((Float) -> Void)?
    var onHoldMove: ((Float) -> Void)?
    var onHoldEnd: ((Bool) -> Void)?

    private let slop: CGFloat = 12
    private let holdDelay: TimeInterval = 0.40

    private weak var activeTouch: UITouch?
    private var downPos: CGPoint = .zero
    private var lastPos: CGPoint = .zero
    private var petStarted = false
    private var cancelledByDrag = false
    nonisolated(unsafe) private var holdTimer: Timer?

    override init(target: Any?, action: Selector?) {
        super.init(target: target, action: action)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
    }

    deinit {
        holdTimer?.invalidate()
    }

    /** Called from `dismantleUIView`: invalidates any pending hold timer and drops callbacks without waking the driver. */
    func cancelForTeardown() {
        onPress = nil
        onRelease = nil
        onTap = nil
        onHoldStart = nil
        onHoldMove = nil
        onHoldEnd = nil
        cleanup()
    }

    private func normX(_ x: CGFloat) -> Float {
        let w = max(view?.bounds.width ?? 1, 1)
        return lumiClamp(Float((x / w) * 2 - 1), -1, 1)
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesBegan(touches, with: event)
        guard activeTouch == nil, let touch = touches.first, let view else { return }
        activeTouch = touch
        downPos = touch.location(in: view)
        lastPos = downPos
        petStarted = false
        cancelledByDrag = false
        onPress?(normX(downPos.x))
        holdTimer?.invalidate()
        let timer = Timer(timeInterval: holdDelay, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.activeTouch != nil, !self.cancelledByDrag, !self.petStarted else { return }
                self.petStarted = true
                self.onHoldStart?(self.normX(self.lastPos.x))
            }
        }
        RunLoop.main.add(timer, forMode: .common)
        holdTimer = timer
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesMoved(touches, with: event)
        guard let touch = activeTouch, touches.contains(touch), let view else { return }
        let pos = touch.location(in: view)
        lastPos = pos
        let dx = pos.x - downPos.x
        let dy = pos.y - downPos.y
        let pastSlop = dx * dx + dy * dy > slop * slop

        if petStarted {
            onHoldMove?(normX(pos.x))
        }
        if pastSlop && !cancelledByDrag {
            let wasPet = petStarted
            cleanup()
            cancelledByDrag = true
            if wasPet { onHoldEnd?(false) }
            onRelease?()
            state = .failed
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesEnded(touches, with: event)
        guard let touch = activeTouch, touches.contains(touch), let view else { return }
        let pos = touch.location(in: view)
        let dx = pos.x - downPos.x
        let dy = pos.y - downPos.y
        let withinSlop = dx * dx + dy * dy <= slop * slop
        let wasPet = petStarted
        let wasCancelled = cancelledByDrag
        cleanup()
        if !wasCancelled {
            if wasPet {
                onHoldEnd?(true)
            } else if withinSlop {
                onTap?()
            }
        } else if wasPet {
            onHoldEnd?(false)
        }
        onRelease?()
        state = .failed
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesCancelled(touches, with: event)
        guard activeTouch != nil else { return }
        let wasPet = petStarted
        cleanup()
        if wasPet { onHoldEnd?(false) }
        onRelease?()
        state = .failed
    }

    override func reset() {
        super.reset()
        cleanup()
    }

    private func cleanup() {
        holdTimer?.invalidate()
        holdTimer = nil
        activeTouch = nil
        petStarted = false
        cancelledByDrag = false
    }
}

private struct LumiGeoBox: Equatable, Sendable {
    var global: CGRect
    var inScroll: Bool
}

@MainActor
private enum LumiWindowBounds {
    static var current: CGRect {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        if let active = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first {
            if let key = active.windows.first(where: { $0.isKeyWindow }) ?? active.windows.first {
                return key.bounds
            }
            return active.coordinateSpace.bounds
        }
        return CGRect(x: 0, y: 0, width: 1000, height: 2000)
    }
}

/**
 * Keeps Lumi decorative (`accessibilityHidden(true)`) for VoiceOver and real devices;
 * only in debug simulator fixture runs does it expose an unlabeled `"lumi-mark"` probe for UI & motion tests.
 */
private struct LumiFixtureAccessibility: ViewModifier {
    var depth: Int
    var visible: Bool
    var taps: Int
    var combos: Int
    var pets: Int
    var draws: UInt64

    func body(content: Content) -> some View {
        #if DEBUG && targetEnvironment(simulator)
        if VeraFixture.current != nil {
            content
                .accessibilityElement(children: .ignore)
                .accessibilityIdentifier("lumi-mark")
                .accessibilityValue("depth=\(depth),visible=\(visible ? 1 : 0),taps=\(taps),combos=\(combos),pets=\(pets),draws=\(draws)")
        } else {
            content.accessibilityHidden(true)
        }
        #else
        content.accessibilityHidden(true)
        #endif
    }
}
