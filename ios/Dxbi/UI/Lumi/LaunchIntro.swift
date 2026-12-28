import CoreGraphics
import Foundation
import Observation
import QuartzCore
import SwiftUI
import UIKit

/** Pure visibility and launch-gating rules for `RootView` (tested in `LumiLaunchTests`). */
struct LaunchGateInput: Equatable, Sendable {
    var inside: Bool
    var viewerGateClear: Bool
    var wantsWhoPicker: Bool
    var viewerSettled: Bool
    var launchActive: Bool
    var hasUpdateOffer: Bool
    var hasWhatsNew: Bool
    var hasPlayback: Bool
    var hasSetupWizard: Bool = false
    var openedFromLink: Bool = false
    var openedFromNotification: Bool = false
    var inPictureInPicture: Bool = false
}

struct LaunchGateDecision: Equatable, Sendable {
    /** Skip or dismiss the launch intro when opening directly into a link, notification, or PiP. */
    var skipLaunch: Bool
    /** Mount `tabs` underneath as soon as the viewer gate allows; never true while locked or unclear. */
    var showTabs: Bool
    /** Hold back the `Who's watching?` cover while the launch intro plays. */
    var presentWhoPicker: Bool
    /** Hold back `quiet` notices (What's new, pending addon prompts) while the launch intro plays. */
    var isQuiet: Bool
    /** Hold back the update offer while the launch intro, picker, or What's new is up. */
    var updateWaits: Bool
}

enum LaunchVisibility {
    static func resolve(_ input: LaunchGateInput) -> LaunchGateDecision {
        let skip = input.openedFromLink || input.openedFromNotification || input.inPictureInPicture
        let launchUp = input.launchActive && !skip
        let showTabs = input.inside && input.viewerGateClear
        let presentWho = input.wantsWhoPicker && !launchUp
        let isQuiet = input.inside
            && input.viewerGateClear
            && input.viewerSettled
            && !input.wantsWhoPicker
            && !launchUp
            && !input.hasUpdateOffer
            && !input.hasPlayback
            && !input.hasSetupWizard
        let updateWaits = input.hasWhatsNew || input.wantsWhoPicker || launchUp || input.hasSetupWizard
        return LaunchGateDecision(
            skipLaunch: skip,
            showTabs: showTabs,
            presentWhoPicker: presentWho,
            isQuiet: isQuiet,
            updateWaits: updateWaits
        )
    }
}

/** What an answer to "Who's watching?" does at the start (tested in `LumiLaunchTests`). */
enum StartupWhoGate {
    /**
     * True: the picker shows and the tabs stay closed. False: the tabs open. Nil: nothing changes.
     * Without an answer the app stays closed. Once it's open (15 s without an answer, and the last viewer may open
     * offline), only a real answer that this viewer is locked closes it again: not a missing one, nor "ask each time".
     */
    static func closes(answered: Bool, show: Bool, mustChoose: Bool, alreadyOpen: Bool, sameViewer: Bool) -> Bool? {
        if alreadyOpen { return answered && mustChoose && sameViewer ? true : nil }
        return !answered || show || mustChoose
    }
}

/**
 * Cold-start launch intro coordinator matching `VeraLaunchIntro` (`VeraLaunchIntro.kt`).
 * Claimed once per process in `DxbiApp.init()` and mounted over `RootView`.
 */
@MainActor
@Observable
final class VeraLaunchIntro {
    static let shared = VeraLaunchIntro()

    private var claimed = false
    private var toPlay = false
    private var coverPlayed = false

    private(set) var active = false
    private(set) var wasClaimed = false
    private(set) var didCover = false
    private(set) var lastCompletedDraws: UInt64 = 0
    private(set) var holdsHome = false
    private(set) var holdsPicker = false
    private(set) var openedFromNotification = false
    private(set) var inPictureInPicture = false

    static var fixtureFreezeMs: Double? {
        #if DEBUG && targetEnvironment(simulator)
        guard let fixture = VeraFixture.current,
              fixture.has("dx", method: "vera.launchFreezeMs") else { return nil }
        let value = fixture.answer("dx", ["method": "vera.launchFreezeMs"])
        if let d = value as? Double { return d }
        if let i = value as? Int { return Double(i) }
        return nil
        #else
        return nil
        #endif
    }

    @discardableResult
    func claimIfNeeded(skip shouldSkip: Bool = false) -> Bool {
        if shouldSkip {
            skip()
            return false
        }
        #if DEBUG && targetEnvironment(simulator)
        if let fixture = VeraFixture.current {
            let play = fixture.has("dx", method: "vera.playLaunchIntro")
                && (fixture.answer("dx", ["method": "vera.playLaunchIntro"]) as? Bool) == true
            if !play {
                skip()
                return false
            }
        }
        #endif
        return claim()
    }

    @discardableResult
    func claim() -> Bool {
        guard !claimed else { return false }
        claimed = true
        wasClaimed = true
        toPlay = true
        active = true
        didCover = false
        lastCompletedDraws = 0
        holdsHome = true
        holdsPicker = true
        return true
    }

    func skip() {
        claimed = true
        toPlay = false
        active = false
        holdsHome = false
        holdsPicker = false
    }

    func markOpenedFromNotification() {
        openedFromNotification = true
        skip()
    }

    func setInPictureInPicture(_ isActive: Bool) {
        inPictureInPicture = isActive
        if isActive { skip() }
    }

    func takePlay() -> Bool {
        let shouldPlay = toPlay
        toPlay = false
        return shouldPlay
    }

    /** True once `LaunchCover` has already played the launch flight in this process. */
    var hasCoverPlayed: Bool { coverPlayed }

    func markCoverPlayed() {
        coverPlayed = true
    }

    func releaseHome() {
        didCover = true
        if holdsHome { holdsHome = false }
    }

    func releasePicker() {
        releaseHome()
        if holdsPicker { holdsPicker = false }
    }

    func finished(draws: UInt64 = 0) {
        if draws > 0 { lastCompletedDraws = draws }
        active = false
        releasePicker()
    }
}

/**
 * Soft Landing on the v10 launch flight, in points (1 pt == 1 dp on the 180 pt Lumi grid).
 * Exact Swift port of `LaunchIntro` in `VeraLaunchIntro.kt`.
 */
final class LaunchIntro {
    /** How much faster the flight runs than it was drawn. Lumi's own hop keeps its time (`LumiMarkSpec.lean`). */
    static let quick: Double = 1.28

    /** Where the film is `dt` ms after `t`. All other times here are the film's. */
    static func after(_ t: Double, dt: Double, lively: Bool) -> Double {
        if !lively { return t + dt }
        let hop = max(0, land - t)
        return dt <= hop ? t + dt : max(t, land) + (dt - hop) * quick
    }

    /** The inverse: how long the film has run in wall-clock ms at film time `t`. */
    static func ranFor(_ t: Double) -> Double {
        t <= land ? t : land + (t - land) / quick
    }

    static let revealed: Double = 210
    static let u: Double = 7.5 // pt per LumiMark grid unit: 24 units = 180 pt
    static let jump: Double = 64
    static let hold: Double = 160
    static let crouch: Double = 270
    static let lift: Double = 390
    static let apex: Double = 480
    static let land: Double = 650
    static let riseT: Double = 680
    static let launch: Double = 760
    static let pathEnd: Double = 1880
    static let coverT: Double = 2140
    static let dimEnd: Double = 2290
    static let rmMs: Double = 120
    static let maxStep: Double = 50
    static let hop: Double = 400
    static let reactFallback: Double = 1535 // where the star comes back on a 412 x 915 phone
    static let rise: Double = 70
    static let r0: Double = 86
    static let bin: Double = 0.55
    static let a1: Double = 1.15 * .pi
    static let a2: Double = 2.1 * .pi
    static let aEnd: Double = 3.75 * .pi
    static let sizePow: Double = 0.45
    static let kEnd: Double = 2.5
    static let speedPow: Double = 0.55
    static let cover: Double = 110
    static let rampIn: Double = 0.16
    static let spin: Double = 0.22
    static let spinIn: Double = 150
    static let pivotX: Double = 12
    static let pivotY: Double = 7.5
    static let phi: Double = (1 + sqrt(5)) / 2
    static let sb: Double = log(phi) / (.pi / 2)
    static let travelD: Double = rampIn / 2 + (1 - rampIn)

    private static let amberRGB: (Double, Double, Double) = (229, 169, 60)
    private static let emberRGB: (Double, Double, Double) = (128, 62, 20)

    static func clamp(_ v: Double, _ a: Double = 0, _ b: Double = 1) -> Double { min(b, max(a, v)) }
    static func lerp(_ a: Double, _ b: Double, _ p: Double) -> Double { a + (b - a) * p }
    static func win(_ t: Double, _ a: Double, _ b: Double) -> Double { clamp((t - a) / (b - a)) }
    static func eOut(_ p: Double) -> Double { 1 - (1 - p) * (1 - p) }
    static func eIn(_ p: Double) -> Double { p * p }
    static func ss(_ p: Double) -> Double { p * p * (3 - 2 * p) }
    static func ease(_ t: Double, _ a: Double, _ b: Double) -> Double { ss(win(t, a, b)) }
    static func pulse(_ t: Double, _ a: Double, _ b: Double, _ c: Double, _ d: Double) -> Double {
        ease(t, a, b) * (1 - ease(t, c, d))
    }
    static func sInt(_ q: Double) -> Double { q * q * q - q * q * q * q / 2 }
    static func expLerp(_ a: Double, _ b: Double, _ p: Double) -> Double { a * pow(b / a, p) }
    static func pitch(_ a: Double) -> Double {
        if a <= a1 { return sb }
        if a >= a2 { return -bin }
        return lerp(sb, -bin, ss((a - a1) / (a2 - a1)))
    }

    /** Amber -> ember -> black as the tungsten light goes out. */
    static func dimColour(_ q: Double) -> LumiARGB {
        func ch(_ a: Double, _ e: Double) -> UInt32 {
            let v = q < 0.5 ? lerp(a, e, q * 2) : lerp(e, 0, q * 2 - 1)
            return UInt32(max(0, min(255, Int(v.rounded()))))
        }
        let r = ch(amberRGB.0, emberRGB.0)
        let g = ch(amberRGB.1, emberRGB.1)
        let b = ch(amberRGB.2, emberRGB.2)
        return LumiARGB(0xFF00_0000 | (r << 16) | (g << 8) | b)
    }

    /** The splash, first hop and reaction share a single pose on the launch surface. */
    final class Motion {
        private let size: LumiBodySize
        private let lively: Bool
        private let pose = LumiSpiralChoreo.Pose()
        private(set) var softness: Float = 0

        init(size: LumiBodySize = .default, lively: Bool = true) {
            self.size = size
            self.lively = lively
        }

        func sample(_ t: Double, react: Double) -> LumiSpiralChoreo.Pose {
            let p = pose
            // The model sheet takes off at 310 ms and lands at 690 ms.
            sampleSpiralHop(Float(t) + 40, out: p, bodySize: size)
            softness = Float(LaunchIntro.ease(t, 95, LaunchIntro.revealed))
            let q = LaunchIntro.win(t, LaunchIntro.crouch, LaunchIntro.land)
            let extraLift = Float(4 * q * (1 - q) * 20.16)
            p.bodyDy = -p.clearance - p.drop * p.sy - extraLift
            p.joy = Float(LaunchIntro.pulse(t, 1620, 1750, 1885, 2010))
            p.lids = max(p.lids, p.joy)
            p.wonder = Float(max(
                LaunchIntro.pulse(t, 370, 438, 443, 510),
                LaunchIntro.pulse(t, 1465, 1550, 1595, 1708)
            ))
            if t >= react && t < react + LaunchIntro.hop { reaction(t - react, p) }
            if lively {
                landing(Float(t - LaunchIntro.land), k: 1, p)
                let back = Float(t - react - 0.82 * LaunchIntro.hop)
                landing(back, k: 0.55, p)
                p.sy -= 0.030 * beat(back, 20, 80, 95, 260)
                p.sx += 0.024 * beat(back, 20, 80, 95, 260)
            }
            return p
        }

        private func beat(_ t: Float, _ a: Float, _ b: Float, _ c: Float, _ d: Float) -> Float {
            smoothstep((t - a) / (b - a)) * (1 - smoothstep((t - c) / (d - c)))
        }

        private func landing(_ ms: Float, k: Float, _ p: LumiSpiralChoreo.Pose) {
            let full = beat(ms, 60, 165, 190, 430)
            p.faceY += k * 2.6 * beat(ms, 35, 120, 140, 330)
            p.cheeks = max(p.cheeks, k * 0.42 * full * size.cheeks / 0.53)
            p.puff += k * 0.30 * full
            p.wickDy += k * (3.2 * beat(ms, 20, 95, 110, 260) - 1.5 * beat(ms, 170, 300, 320, 520))
        }

        private func reaction(_ elapsed: Double, _ p: LumiSpiralChoreo.Pose) {
            let phase = elapsed / LaunchIntro.hop
            let flinch = phase < 0.15 ? LaunchIntro.eOut(phase / 0.15) : 1 - LaunchIntro.eOut(LaunchIntro.win(phase, 0.15, 0.3175))
            let lift = sin(.pi * LaunchIntro.win(phase, 0.15, 0.82))
            let land = sin(.pi * LaunchIntro.win(phase, 0.82, 1.0))
            p.sx = Float(1 + (0.05 * flinch - 0.035 * lift + 0.06 * land) * 2 / 3)
            p.sy = Float(1 + (-0.07 * flinch + 0.05 * lift - 0.08 * land) * 2 / 3)
            p.bodyDy = Float(-16 * lift * 0.94)
            p.round = Float(0.65 * lift)
            p.drop = Float(3 * lift)
            p.cheeks = Float(0.29 * LaunchIntro.pulse(elapsed, 195, 282, 310, 375)) * size.cheeks / 0.53
            p.hatMotion = Float(flinch - lift + land)
        }
    }

    let w: Double
    let h: Double
    let appearance: LumiAppearance
    let calm: Bool
    let lively: Bool

    private let cx: Double
    private let cy: Double
    private let gx: Double
    private let gy: Double
    private(set) var react: Double = .infinity

    private let motion: Motion
    private let tuft = LumiTuft()

    private let startX: Double
    private let startY: Double
    private let hoverY: Double
    private let poleX: Double
    private let poleY: Double

    private let n: Int
    private var px: [Double]
    private var py: [Double]
    private var pr: [Double]
    private var pl: [Double]
    private var pc: [Double]
    private var pu: [Double]
    private var ps: [Double]
    private var cost: Double = 0
    private var lift0Y: Double = 0
    private var liftV: Double = 0

    private let splash: LumiPortrait
    private let saved: LumiPortrait?

    init(
        width: Double,
        height: Double,
        appearance: LumiAppearance = .default,
        calm: Bool = false,
        lively: Bool = true
    ) {
        self.w = width
        self.h = height
        self.appearance = appearance
        self.calm = calm
        self.lively = lively
        self.cx = width / 2
        self.cy = height / 2
        self.gx = width / 2 - 12 * Self.u
        self.gy = height / 2 - 12 * Self.u
        self.motion = Motion(size: appearance.bodySize, lively: lively)
        self.startX = self.gx + Self.pivotX * Self.u
        self.startY = self.gy + Self.pivotY * Self.u - Self.jump
        self.hoverY = self.startY - Self.rise
        self.poleX = self.startX
        self.poleY = self.hoverY + Self.r0
        let count = Int((Self.aEnd / 0.002).rounded()) + 1
        self.n = count
        self.px = [Double](repeating: 0, count: count)
        self.py = [Double](repeating: 0, count: count)
        self.pr = [Double](repeating: 0, count: count)
        self.pl = [Double](repeating: 0, count: count)
        self.pc = [Double](repeating: 0, count: count)
        self.pu = [Double](repeating: 0, count: count)
        self.ps = [Double](repeating: 1, count: count)
        self.splash = LumiPortrait(look: .default)
        self.saved = appearance.isDefault ? nil : LumiPortrait(look: appearance)

        let da = 0.002
        var lr = log(Self.r0)
        for i in 0..<count {
            let a = Double(i) * da
            if i > 0 { lr += da * Self.pitch(a - da / 2) }
            let r = exp(lr)
            let ang = -.pi / 2 - a
            px[i] = poleX + r * cos(ang)
            py[i] = poleY + r * sin(ang)
            pr[i] = r
        }
        var len = 0.0
        for i in 1..<count {
            let dl = hypot(px[i] - px[i - 1], py[i] - py[i - 1])
            len += dl
            pl[i] = len
            pc[i] = pc[i - 1] + dl / pow((pr[i] + pr[i - 1]) / 2 / Self.r0, Self.speedPow)
        }
        if len > 0 {
            for i in 0..<count { pu[i] = pl[i] / len }
        }
        cost = pc[count - 1]
        var iMax = 0
        for i in 1..<count where pr[i] > pr[iMax] { iMax = i }
        let sMax = pow(pr[iMax] / Self.r0, Self.sizePow)
        let lPE = atCost(costAt(Self.pathEnd), pl)
        for i in 0..<count {
            if i <= iMax {
                ps[i] = max(1, pow(pr[i] / Self.r0, Self.sizePow))
            } else {
                ps[i] = Self.lerp(sMax, Self.kEnd, Self.ss(Self.clamp((pl[i] - pl[iMax]) / (lPE - pl[iMax]))))
            }
        }
        lift0Y = attachedY(Self.lift)
        liftV = (attachedY(Self.lift) - attachedY(Self.lift - 1)) * (Self.riseT - Self.lift)

        var offA: Double = -1
        var back: Double = -1
        var t = Self.launch
        while t < Self.pathEnd {
            let v = onScreen(posAt(t))
            if !v && offA < 0 { offA = t }
            if v && offA >= 0 && back < 0 { back = t }
            t += 5
        }
        react = back >= 0 ? back : Self.reactFallback
    }

    private func attachedY(_ t: Double) -> Double {
        let dy = -Self.jump * Self.eOut(Self.win(t, Self.crouch, Self.apex))
        let sy: Double
        if t < Self.crouch {
            sy = 1 - 0.16 * Self.eOut(Self.win(t, Self.hold, Self.crouch))
        } else {
            let stretch = Self.lerp(0.84, 1.14, Self.eOut(Self.win(t, Self.crouch, Self.crouch + 60)))
            sy = Self.lerp(stretch, 1.0, Self.eOut(Self.win(t, Self.crouch + 60, Self.apex)))
        }
        return gy + Self.pivotY * Self.u + dy + 8 * (1 - sy) * Self.u * 2 / 3
    }

    private func index(_ c: Double) -> Int {
        var lo = 0
        var hi = n - 1
        while hi - lo > 1 {
            let m = (lo + hi) >> 1
            if pc[m] < c { lo = m } else { hi = m }
        }
        return lo
    }

    private func atCost(_ c: Double, _ arr: [Double]) -> Double {
        let lo = index(c)
        let hi = min(lo + 1, n - 1)
        let k = pc[hi] > pc[lo] ? (c - pc[lo]) / (pc[hi] - pc[lo]) : 0
        return Self.lerp(arr[lo], arr[hi], k)
    }

    private func travel(_ p: Double) -> Double {
        (Self.rampIn * Self.sInt(min(p, Self.rampIn) / Self.rampIn) + Self.clamp(p - Self.rampIn, 0, 1 - Self.rampIn)) / Self.travelD
    }

    private func costAt(_ t: Double) -> Double {
        travel(Self.win(t, Self.launch, Self.coverT)) * cost
    }

    private struct Pos {
        let x: Double
        let y: Double
        let size: Double
        let flying: Bool
    }

    private func posAt(_ t: Double) -> Pos {
        if t < Self.lift { return Pos(x: startX, y: attachedY(t), size: 1, flying: false) }
        if t < Self.launch {
            let p = Self.win(t, Self.lift, Self.riseT)
            let h00 = 2 * p * p * p - 3 * p * p + 1
            let h10 = p * p * p - 2 * p * p + p
            return Pos(x: startX, y: h00 * lift0Y + h10 * liftV + (1 - h00) * hoverY, size: 1, flying: true)
        }
        let c = costAt(t)
        let x = atCost(c, px)
        let y = atCost(c, py)
        if t < Self.pathEnd { return Pos(x: x, y: y, size: atCost(c, ps), flying: true) }
        return Pos(x: x, y: y, size: Self.expLerp(Self.kEnd, Self.cover, Self.eIn(Self.win(t, Self.pathEnd, Self.coverT))), flying: true)
    }

    private func onScreen(_ s: Pos) -> Bool {
        let r = 5.3 * Self.u * s.size
        return s.x > -r && s.x < w + r && s.y > -r && s.y < h + r
    }

    private func spinAt(_ t: Double) -> Double {
        if t < Self.crouch { return 0 }
        return Self.spin * (Self.spinIn * Self.sInt(min(1, (t - Self.crouch) / Self.spinIn)) + max(0, t - Self.crouch - Self.spinIn))
    }

    private struct Star {
        let x: Double
        let y: Double
        let s: Double
        let rot: Double
        let stretch: Double
        let dir: Double
    }

    private func starAt(_ t: Double) -> Star {
        let s = posAt(t)
        var stretch = 1.0
        var dir = 0.0
        if s.flying {
            let q = posAt(t - 16)
            let vx = s.x - q.x
            let vy = s.y - q.y
            let v = hypot(vx, vy) / 16
            stretch = 1 + Self.clamp(v * 0.09, 0, 0.22) * Self.clamp(1 - (s.size - Self.kEnd) / 3)
            dir = atan2(vy, vx) * 180 / .pi
        }
        return Star(x: s.x, y: s.y, s: s.size, rot: spinAt(t), stretch: stretch, dir: dir)
    }

    func draw(_ cg: CGContext, t: Double) {
        let rect = CGRect(x: 0, y: 0, width: w, height: h)
        if t >= Self.coverT {
            cg.setFillColor(LumiARGB.pureBlack.cgColor)
            cg.fill(rect)
            let d = Self.win(t, Self.coverT + 30, Self.dimEnd)
            if d < 1 {
                cg.setFillColor(Self.dimColour(Self.eIn(d)).cgColor)
                cg.fill(rect)
            }
            return
        }
        let clock = calm ? 0 : t
        let star = starAt(clock)
        if t >= Self.pathEnd {
            let farthest = hypot(max(star.x, w - star.x), max(star.y, h - star.y))
            if 16 * star.s / star.stretch >= farthest + 2 {
                cg.setFillColor(LumiARGB.amber.cgColor)
                cg.fill(rect)
                return
            }
        }
        cg.setFillColor(LumiARGB.ground.cgColor)
        cg.fill(rect)
        let reveal = saved == nil ? 0 : Self.ease(t, 95, Self.revealed)
        if reveal < 1 { drawLumi(cg, t: clock, star: star, portrait: splash, isSaved: false) }
        if let saved, reveal > 0 {
            if reveal < 1 {
                cg.saveGState()
                cg.setAlpha(CGFloat(reveal))
                cg.beginTransparencyLayer(in: CGRect(x: w / 2 - 150, y: h / 2 - 140, width: 300, height: 240), auxiliaryInfo: nil)
                cg.setFillColor(LumiARGB.ground.cgColor)
                cg.fill(CGRect(x: w / 2 - 150, y: h / 2 - 140, width: 300, height: 240))
                drawLumi(cg, t: clock, star: star, portrait: saved, isSaved: true)
                cg.endTransparencyLayer()
                cg.restoreGState()
            } else {
                drawLumi(cg, t: clock, star: star, portrait: saved, isSaved: true)
            }
        }
    }

    private func lookX(_ t: Double, late: Double) -> Double {
        Self.clamp((posAt(max(0, t - late)).x - cx) / 140, -1, 1) * Self.ease(t, 545 + late, 725 + late)
    }

    private func lookY(_ t: Double, late: Double) -> Double {
        let to = Self.clamp((posAt(max(0, t - late)).y - (cy + 17.5)) / 145, -1, 1)
        return Self.lerp(-1, to, Self.ease(t, 510, 790)) * Self.ease(t, max(0, 10 + (late - 45) * 0.6), 155 + (late - 45) * 0.8)
    }

    private func drawLumi(_ cg: CGContext, t: Double, star: Star, portrait: LumiPortrait, isSaved: Bool) {
        let p = motion.sample(t, react: react)
        let late: Double = lively ? 85 : 45
        let vx = lookX(t, late: late)
        let vy = lookY(t, late: late)
        let crouch = Self.pulse(t, 145, 215, 220, 270)
        let turn = lively ? lookX(t, late: 170) : vx
        let lean = turn * (lively ? 4.2 : 3.5)
        let x = cx + 4 * turn
        let y = cy + 9 * Self.u + Double(p.bodyDy)
        var eyeX: Float = 0
        var eyeY: Float = 0
        if lively {
            eyeX = LumiEyes.limitX(Float(3.4 * (lookX(t, late: 12) - vx) + 1.4 * vx))
            eyeY = LumiEyes.limitY(Float(3.0 * (lookY(t, late: 12) - vy) + vy))
            if !isSaved || !appearance.accessory.coversWick {
                p.leanDeg = Float(lean)
                p.bodyDx = Float(4 * turn)
                p.trail(tuft, clock: Float(Self.ranFor(t) / 1000), loose: 0.8)
            }
        }
        let wickX = 13 + p.bend
        let wickY = -81 + p.wickDy

        cg.saveGState()
        cg.translateBy(x: CGFloat(x), y: CGFloat(y))
        cg.rotate(by: CGFloat(lean) * .pi / 180)
        cg.scaleBy(x: CGFloat(p.sx), y: CGFloat(p.sy))
        p.gazeX = Float(vx)
        p.gazeY = Float(vy)
        p.tipAlpha = Float(1 - Self.ease(t, 310, 450))
        portrait.body(cg, pose: p, calm: calm, softness: (calm && isSaved) ? 1 : motion.softness)
        let faceDy = Float(vy * 5) + p.faceY
        cg.translateBy(x: CGFloat(vx * 7), y: CGFloat(-33 + (isSaved ? appearance.faceOffsetY(faceDy) : faceDy)))
        cg.rotate(by: CGFloat(-lean * 0.27) * .pi / 180)
        portrait.face(cg, pose: p, eyeDx: eyeX, eyeDy: eyeY)
        cg.restoreGState()

        let tx = Double(wickX * p.sx)
        let crownLift = isSaved ? appearance.accessory.liftAt(p.sy) : 0
        let ty = Double((wickY - crownLift) * p.sy)
        let radians = lean * .pi / 180
        let crownX = x + tx * cos(radians) - ty * sin(radians)
        let crownY = y + tx * sin(radians) + ty * cos(radians)
        let lift = Self.ease(t, 315, 420)
        let size = star.s * Self.lerp(0.86, 1.0, Self.ease(t, 440, 1020)) * (1 - 0.075 * crouch + 0.04 * Double(p.flick))
        let angle = star.rot - 6 * (1 - lift) + crouch * 7
        let tip = 37 * size
        let ax = Self.lerp(crownX + sin(angle * .pi / 180) * tip, star.x, Self.ease(t, 310, 580))
        let attached = crownY - cos(angle * .pi / 180) * tip - 4 - Self.pulse(t, 0, 134, 135, 245) * 4
        let rise = t < Self.riseT ? hoverY + 76 * Self.eIn(1 - Self.win(t, 325, Self.riseT)) : star.y
        let ay = Self.lerp(attached, rise, lift)

        cg.saveGState()
        cg.translateBy(x: CGFloat(ax), y: CGFloat(ay))
        cg.rotate(by: CGFloat(star.dir) * .pi / 180)
        cg.scaleBy(x: CGFloat(star.stretch), y: CGFloat(1 / star.stretch))
        cg.rotate(by: CGFloat(angle - star.dir) * .pi / 180)
        cg.scaleBy(x: CGFloat(size), y: CGFloat(size))
        let amber = (isSaved && appearance.flameId != LumiCatalog.defaultFlame) ? Self.ease(t, 1600, Self.pathEnd) : 0
        if amber < 1 { portrait.star(cg) }
        if amber > 0 {
            if amber < 1 {
                cg.saveGState()
                cg.setAlpha(CGFloat(amber))
                cg.beginTransparencyLayer(in: CGRect(x: -40, y: -40, width: 80, height: 80), auxiliaryInfo: nil)
                splash.star(cg)
                cg.endTransparencyLayer()
                cg.restoreGState()
            } else {
                splash.star(cg)
            }
        }
        cg.restoreGState()
    }
}

// MARK: - Live LaunchIntro SwiftUI View & Zero-Waste Driver

@MainActor
@Observable
final class LaunchIntroDriver {
    private(set) var frameTick: UInt64 = 0
    private(set) var tMs: Double = 0
    private(set) var alpha: Double = 1
    private(set) var isCalm = false
    private(set) var finished = false

    @ObservationIgnored private(set) var drawCount: UInt64 = 0
    @ObservationIgnored private var lastDrawnTick: UInt64 = 0
    @ObservationIgnored private var cachedScene: (CGSize, LumiAppearance, Bool, Bool, LaunchIntro)?

    @ObservationIgnored private var lively = true
    @ObservationIgnored private var fadeOutOnEnd = false
    @ObservationIgnored private var look: LumiAppearance = .default
    @ObservationIgnored private var phase: Phase = .idle
    @ObservationIgnored private var calmFrames = 0
    @ObservationIgnored private var coverSent = false
    @ObservationIgnored private var fadeT: Double = 0
    @ObservationIgnored private var fadeMs: Double = 180
    @ObservationIgnored private var lastTimestamp: CFTimeInterval = 0
    @ObservationIgnored nonisolated(unsafe) private var calmSettleTask: Task<Void, Never>?
    @ObservationIgnored nonisolated(unsafe) private var displayLink: CADisplayLink?
    @ObservationIgnored var onCovered: (() -> Void)?
    @ObservationIgnored var onFinished: ((UInt64) -> Void)?

    private enum Phase { case idle, play, fade, done }

    deinit {
        calmSettleTask?.cancel()
        displayLink?.invalidate()
    }

    func noteCanvasDraw(tick: UInt64) {
        lastDrawnTick = tick
        drawCount &+= 1
    }

    func scene(size: CGSize, look: LumiAppearance, calm: Bool, lively: Bool) -> LaunchIntro {
        if let c = cachedScene, c.0 == size, c.1 == look, c.2 == calm, c.3 == lively { return c.4 }
        let created = LaunchIntro(width: Double(size.width), height: Double(size.height), appearance: look, calm: calm, lively: lively)
        cachedScene = (size, look, calm, lively, created)
        return created
    }

    var isRunning: Bool { displayLink != nil }

    func start(
        look: LumiAppearance,
        calm: Bool,
        lively: Bool = true,
        fadeOutOnEnd: Bool = false,
        onCovered: (() -> Void)? = nil,
        onFinished: ((UInt64) -> Void)? = nil
    ) {
        guard phase == .idle else { return }
        self.look = look
        self.isCalm = calm
        self.lively = lively
        self.fadeOutOnEnd = fadeOutOnEnd
        self.onCovered = onCovered
        self.onFinished = onFinished
        self.phase = .play
        self.tMs = 0
        self.alpha = 1
        self.finished = false
        self.coverSent = false
        self.calmFrames = 0
        self.lastTimestamp = 0
        if calm && look.isDefault && !fadeOutOnEnd {
            // Calm default look needs no display-link loop: let the calm pose paint briefly, then settle cleanly.
            frameTick &+= 1
            calmSettleTask?.cancel()
            calmSettleTask = Task { @MainActor [weak self] in
                try? await Task.sleep(for: .milliseconds(34))
                guard let self, !Task.isCancelled, self.phase == .play else { return }
                self.completePlay()
            }
            return
        }
        startDisplayLink()
    }

    /** Keeps renderer and clock aligned if Reduce Motion toggles mid-flight. */
    func setCalm(_ nextCalm: Bool) {
        guard isCalm != nextCalm else { return }
        isCalm = nextCalm
        if nextCalm && phase == .play {
            tMs = look.isDefault ? 0 : min(tMs, LaunchIntro.revealed)
            frameTick &+= 1
            if look.isDefault || tMs >= LaunchIntro.revealed {
                completePlay()
            }
        }
    }

    func stop() {
        calmSettleTask?.cancel()
        calmSettleTask = nil
        displayLink?.invalidate()
        displayLink = nil
        lastTimestamp = 0
    }

    private func startDisplayLink() {
        guard displayLink == nil else { return }
        let proxy = LaunchLinkProxy(owner: self)
        let link = CADisplayLink(target: proxy, selector: #selector(LaunchLinkProxy.onFrame(_:)))
        link.add(to: .main, forMode: .common)
        displayLink = link
    }

    fileprivate func onFrame(_ link: CADisplayLink) {
        let dtMs: Double
        if lastTimestamp == 0 {
            dtMs = 0
        } else {
            dtMs = min(max((link.timestamp - lastTimestamp) * 1000, 0), LaunchIntro.maxStep)
        }
        lastTimestamp = link.timestamp

        switch phase {
        case .play:
            if isCalm {
                let ready: Bool
                if look.isDefault {
                    calmFrames += 1
                    ready = calmFrames >= 2
                } else {
                    tMs = min(tMs + dtMs, LaunchIntro.revealed)
                    ready = tMs >= LaunchIntro.revealed
                }
                frameTick &+= 1
                if ready { completePlay() }
            } else {
                let next = min(LaunchIntro.after(tMs, dt: dtMs, lively: lively), LaunchIntro.dimEnd)
                tMs = next
                frameTick &+= 1
                if next >= LaunchIntro.coverT && !coverSent {
                    coverSent = true
                    onCovered?()
                }
                if next >= LaunchIntro.dimEnd { completePlay() }
            }
        case .fade:
            fadeT += dtMs
            let p = min(1.0, fadeT / fadeMs)
            alpha = isCalm ? (1 - p) : Double(1 - lumiEaseOutCurve(Float(p)))
            frameTick &+= 1
            if p >= 1 {
                phase = .done
                finished = true
                stop()
                onFinished?(drawCount)
            }
        case .idle, .done:
            stop()
        }
    }

    private func completePlay() {
        if !coverSent {
            coverSent = true
            onCovered?()
        }
        if fadeOutOnEnd {
            fadeMs = isCalm ? LaunchIntro.rmMs : 180
            fadeT = 0
            phase = .fade
            startDisplayLink()
        } else {
            phase = .done
            finished = true
            stop()
            onFinished?(drawCount)
        }
    }
}

private final class LaunchLinkProxy: NSObject {
    weak var owner: LaunchIntroDriver?
    init(owner: LaunchIntroDriver) { self.owner = owner }
    @objc @MainActor func onFrame(_ link: CADisplayLink) {
        guard let owner else { link.invalidate(); return }
        owner.onFrame(link)
    }
}

/** Plays the Soft Landing + golden-spiral launch flight once on appear, then stops its display link cleanly. */
struct LaunchIntroView: View {
    var appearance: LumiAppearance? = nil
    var lively: Bool = true
    var fadeOutOnEnd: Bool = false
    var coversScreen: Bool = true
    var fixedTimeMs: Double? = nil
    var onCovered: (() -> Void)? = nil
    var onFinished: ((UInt64) -> Void)? = nil

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var driver = LaunchIntroDriver()

    private var look: LumiAppearance { appearance ?? VeraLumiLook.shared.appearance }

    var body: some View {
        LaunchIntroCanvas(
            driver: driver,
            look: look,
            calm: fixedTimeMs != nil ? reduceMotion : driver.isCalm,
            lively: lively,
            fixedTimeMs: fixedTimeMs
        )
        .ignoresSafeArea()
        .background { if coversScreen && fixedTimeMs == nil { LumiCoversScreen() } }
        .onAppear { start(scenePhase) }
        .onChange(of: reduceMotion) { _, next in
            guard fixedTimeMs == nil else { return }
            driver.setCalm(next)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { driver.stop() } else { start(phase) }
        }
        .onDisappear {
            driver.stop()
        }
    }

    /** Started by iOS in the background (a finished download), it waits for the app to come to the front.
        (A normal start can say "background" for its first moment too, so that never skips the launch.) */
    private func start(_ phase: ScenePhase) {
        guard fixedTimeMs == nil, phase != .background else { return }
        driver.start(
            look: look,
            calm: reduceMotion,
            lively: lively,
            fadeOutOnEnd: fadeOutOnEnd,
            onCovered: onCovered,
            onFinished: onFinished
        )
    }
}

private struct LaunchIntroCanvas: View {
    var driver: LaunchIntroDriver
    var look: LumiAppearance
    var calm: Bool
    var lively: Bool
    var fixedTimeMs: Double?

    var body: some View {
        let tick = driver.frameTick
        Canvas(opaque: false, rendersAsynchronously: false) { context, size in
            let liveTick = driver.frameTick
            driver.noteCanvasDraw(tick: tick &+ liveTick)
            guard size.width > 0, size.height > 0 else { return }
            let scene = driver.scene(size: size, look: look, calm: calm, lively: lively)
            let t = fixedTimeMs ?? driver.tMs
            let a = fixedTimeMs != nil ? 1.0 : driver.alpha
            guard a > 0 else { return }
            context.withCGContext { cg in
                if a < 1 {
                    cg.saveGState()
                    cg.setAlpha(CGFloat(a))
                    cg.beginTransparencyLayer(auxiliaryInfo: nil)
                    scene.draw(cg, t: t)
                    cg.endTransparencyLayer()
                    cg.restoreGState()
                } else {
                    scene.draw(cg, t: t)
                }
            }
        }
    }
}

/** Once-per-process cold-start overlay matching Android's `VeraLaunchIntroOverlay`. */
struct VeraLaunchIntroOverlay: View {
    var lively: Bool = true
    @Environment(\.scenePhase) private var scenePhase
    @State private var launch = VeraLaunchIntro.shared

    var body: some View {
        ZStack {
            if launch.active {
                LaunchIntroView(
                    lively: lively,
                    fadeOutOnEnd: true,
                    fixedTimeMs: VeraLaunchIntro.fixtureFreezeMs,
                    onCovered: { launch.releaseHome() },
                    onFinished: { draws in launch.finished(draws: draws) }
                )
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .ignoresSafeArea()
                .contentShape(.rect)
                .highPriorityGesture(DragGesture(minimumDistance: 0).onChanged { _ in }.onEnded { _ in })
                .allowsHitTesting(true)
                .modifier(LaunchIntroOverlayAccessibility())
                .onDisappear { launch.finished() }
            }
            #if DEBUG && targetEnvironment(simulator)
            if VeraFixture.current != nil && launch.wasClaimed {
                Color.clear
                    .frame(width: 1, height: 1)
                    .allowsHitTesting(false)
                    .accessibilityElement(children: .ignore)
                    .accessibilityIdentifier("LaunchIntroStatus")
                    .accessibilityLabel("LaunchIntroStatus")
                    .accessibilityValue("active=\(launch.active ? 1 : 0),done=\(launch.active ? 0 : 1),covered=\(launch.didCover ? 1 : 0),draws=\(launch.lastCompletedDraws)")
            }
            #endif
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background && launch.active {
                launch.skip()
            }
        }
    }
}

/**
 * Keeps VoiceOver out of the tabs, their bars too, while the launch plays over them. SwiftUI's own `accessibilityHidden`
 * around a `TabView` doesn't reach its pages: each is a UIKit controller of its own.
 */
struct TabsSilenced: UIViewRepresentable {
    var on: Bool

    func makeUIView(context: Context) -> Probe { Probe() }

    func updateUIView(_ view: Probe, context: Context) {
        view.on = on
        view.apply()
    }

    final class Probe: UIView {
        var on = false

        override func didMoveToWindow() {
            super.didMoveToWindow()
            apply()
        }

        func apply() {
            var at = next
            while let here = at {
                if let tabs = here as? UITabBarController {
                    tabs.view.accessibilityElementsHidden = on
                    return
                }
                at = here.next
            }
        }
    }
}

private struct LaunchIntroOverlayAccessibility: ViewModifier {
    func body(content: Content) -> some View {
        #if DEBUG && targetEnvironment(simulator)
        if VeraFixture.current != nil {
            content
                .accessibilityElement(children: .ignore)
                .accessibilityIdentifier("LaunchIntroOverlay")
                .accessibilityLabel("Launch intro")
                .accessibilityAddTraits(.isModal)
        } else {
            content
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Starting")
                .accessibilityAddTraits(.isModal)
        }
        #else
        content
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Starting")
            .accessibilityAddTraits(.isModal)
        #endif
    }
}
