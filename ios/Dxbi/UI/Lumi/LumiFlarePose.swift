import Foundation

/**
 * First Star landing study (`LumiFlarePose.kt`), classic Peek (`LumiPeek.kt`), and stage physics (`LumiStagePhysics`).
 * Times are seconds. Body offsets are in artwork units, flight coordinates in points.
 * `LumiFlareSpec.lean` keeps the star out of the wick.
 */
final class LumiFlarePose {
    static let reveal: Float = 1.945
    static let drop: Float = 2.23
    static let land: Float = 2.87
    static let beam: Float = 0.20

    /** The star's own small bounce, in seconds after `land`. */
    static let hopStart: Float = 0.125
    static let hopEnd: Float = 0.50
    private static let hopHeight: Float = 9.5
    private static let rad: Float = .pi / 180

    private let bodySize: LumiBodySize

    init(bodySize: LumiBodySize = .default) {
        self.bodySize = bodySize
    }

    private static func ramp(_ t: Float, _ a: Float, _ b: Float) -> Float { smoothstep((t - a) / (b - a)) }
    private static func peak(_ t: Float, _ a: Float, _ b: Float, _ c: Float, _ d: Float) -> Float {
        ramp(t, a, b) * (1 - ramp(t, c, d))
    }

    static func gaze(_ t: Float) -> Float {
        -0.91 + 0.41 * ramp(t, 0.34, 1.31)
            - 0.44 * ramp(t, 1.54, 2.31)
            + 0.63 * ramp(t, 2.48, 2.97)
            + 0.31 * ramp(t, 3.56, 3.84)
    }

    /** How far the eyes are ahead of the face on the way to their next look. */
    static func lead(_ t: Float) -> Float {
        13 * (gaze(t + 0.10) - gaze(t))
    }

    var approach: Float = 0
    var charge: Float = 0
    var emberRadius: Float = 0
    var emberAlpha: Float = 0
    var sx: Float = 1
    var sy: Float = 1
    var tilt: Float = 0
    var dy: Float = 0
    var joy: Float = 0
    var wonder: Float = 0
    var lids: Float = 0
    var faceY: Float = 0
    var bend: Float = 0
    var wickDy: Float = 0
    var wickX: Float { 13 + bend }
    var wickY: Float { -81 + 0.46 * bend + wickDy }
    var tip: Float = 0
    var cheeks: Float = 0
    var puff: Float = 1
    var flop: Float = 0
    var starX: Float = 0
    var starY: Float = 0
    var angle: Float = 0
    var radius: Float = 0
    var stretch: Float = 1
    var flash: Float = 0
    var warmth: Float = 0
    var startled: Float = 0
    var hop: Float = 0
    var litTop: Float = 0
    var litAll: Float = 0
    var litNear: Float = 0
    private var ripple: Float = 0

    func sample(_ t: Float, fitted: Bool, dip: Float = 0, calm: Bool = false) {
        let p = lumiClamp(t / 1.28, 0, 1)
        approach = p * p * p * (10 + p * (-15 + 6 * p))
        charge = Self.ramp(t, 1.48, 1.665)
        emberRadius = 13.8 - 3.2 * charge + 8 * Self.ramp(t, 1.63, 1.72)
        emberAlpha = 1 - Self.ramp(t, 1.655, 1.74)

        let sec = t - Self.land
        let hit = Self.peak(sec, -0.015, 0.075, 0.095, 0.27)
        let body = Self.peak(sec, 0.015, 0.10, 0.12, 0.30)
        let face = Self.peak(sec, 0.045, 0.145, 0.165, 0.38)
        let soft = Self.peak(sec, 0.07, 0.19, 0.22, 0.48)
        let rebound = Self.peak(sec, 0.13, 0.29, 0.31, 0.58)
        let second = Self.peak(sec, Self.hopEnd - 0.02, Self.hopEnd + 0.055, Self.hopEnd + 0.065, Self.hopEnd + 0.23)
        ripple = (sec >= 0 && sec <= 2.5) ? sinf(28 * sec) * expf(-7.9 * sec) : 0
        if sec >= Self.hopEnd && sec <= 2.5 {
            ripple += 0.55 * sinf(28 * (sec - Self.hopEnd)) * expf(-7 * (sec - Self.hopEnd))
        }
        let enter = easeOutCubic(t / 0.69)
        let hide = Self.peak(t, 1.75, 1.95, 2.15, 2.43)
        let rise = Self.peak(t, 2.08, 2.48, 2.62, 2.86)
        let flinch = Self.peak(t, 1.75, 1.90, 1.94, 2.32)
        let reach = Self.peak(t, 0.72, 1.20, 1.24, 1.46)
        let coil = Self.peak(t, 1.24, 1.50, 1.565, 1.63)
        let jolt = Self.peak(t, 1.568, 1.665, 1.70, 1.83)
        startled = Self.peak(t, 1.568, 1.673, 1.76, 1.875)
        let give = (1 - 0.009 * (bodySize.firmness - 50)) / 1.135
        let force = (body * 0.138 - rebound * 0.052 + second * 0.036) * give
        sx = lerpF(
            1 - 0.035 * (1 - enter) + 0.049 * flinch - 0.016 * rise + force * 0.84
                - 0.020 * reach + 0.052 * coil - 0.036 * jolt,
            0.965, dip
        )
        sy = lerpF(
            1 + 0.014 * (1 - enter) - 0.069 * flinch + 0.019 * rise - force
                + 0.036 * reach - 0.066 * coil + 0.066 * jolt,
            1.014, dip
        )
        tilt = lerpF(
            -3.2 + enter * 1.7 + 1.5 * Self.ramp(t, 1.42, 1.69) - 3.3 * flinch
                + 2.6 * Self.peak(sec, 0.02, 0.15, 0.17, 0.42) - 1.1 * Self.peak(sec, 0.34, 0.50, 0.53, 0.82)
                + 1.5 * reach * (1 - Self.ramp(t, 1.42, 1.6)),
            -3.2, dip
        )
        dy = 81 * lerpF((1 - enter) * 0.89 + hide * 0.27, 0.89, dip)
        joy = Self.peak(sec, 0.064, 0.20, 0.57, 0.94)
        let blink = Self.peak(t, 4.51, 4.58, 4.614, 4.73)
        let shut = max(Self.peak(t, 1.80, 1.875, 2.078, 2.20), Self.peak(sec, -0.061, 0.018, 0.135, 0.229))
        lids = max(joy, max(blink, shut))
        wonder = (Self.peak(t, 0.32, 0.72, 1.71, 1.89) * (0.76 + 0.24 * reach) + Self.peak(t, 2.096, 2.29, 2.71, 2.875)) * (1 - joy)
        bend = fitted ? 0 : -1.3 * rise + 3.57 * ripple - 2.2 * reach + 1.4 * coil
        wickDy = fitted ? 0 : 5.824 * Self.peak(sec, 0, 0.045, 0.06, 0.20) - 1.8 * rebound + 1.8 * second
            + 2.6 * coil - 3.2 * jolt - 1.2 * reach
        tip = Self.ramp(t, 2.70, 2.94) * (1 - dip)
        cheeks = (soft * 0.50 + joy * 0.30 + coil * 0.10) * (bodySize.cheeks / 0.53)
        puff = 1 + (0.483 * soft + 0.30 * coil) * give
        flop = 0.34 * flinch - 0.46 * rise + 1.38 * ripple
        faceY = 3.344 * face - 0.45 * rebound - 2.5 * startled + 0.9 * coil - 1.2 * reach
        stretch = 1 + 0.13 * Self.peak(t, 2.41, 2.76, 2.79, Self.land) - 0.095 * hit + 0.012 * rebound
        let up = lumiClamp((sec - Self.hopStart) / (Self.hopEnd - Self.hopStart), 0, 1)
        hop = Self.hopHeight * 4 * up * (1 - up)
        let keep: Float = calm ? 0 : 1 - dip
        litTop = keep * (
            0.34 * Self.ramp(t, 0.30, 1.26) * (1 - Self.ramp(t, 1.60, 1.70))
                + 0.18 * coil * Self.ramp(t, 1.40, 1.56)
                + 0.40 * Self.peak(t, 1.60, 1.68, 1.70, 1.76)
                + 0.92 * Self.peak(t, 1.70, 1.80, 2.08, 2.40)
        )
        litAll = keep * 0.85 * Self.peak(t, 1.71, 1.81, 2.10, 2.34)
        litNear = keep * 0.62 * Self.peak(t, 2.26, 2.86, 2.95, 3.55)
        flash = Self.peak(t, 1.95, 2.07, 2.11, 2.38)
        warmth = Self.ramp(t, 2.07, 2.36)
    }

    func breathe(empty: Float, ofFace: Float) {
        sx *= 1 + 0.014 * empty
        sy *= 1 - 0.022 * empty
        faceY += 1.5 * ofFace
    }

    func trail(_ tuft: LumiTuft) {
        bend += tuft.x
        wickDy += tuft.y - 0.46 * tuft.x
    }

    func placeStar(
        _ t: Float, cx: Float, apex: Float, scale: Float, unit: Float, lift: Float,
        bodyX: Float, bodyY: Float, bodySX: Float, bodySY: Float, rotation: Float, play: LumiStar? = nil
    ) {
        let tx = wickX * unit * bodySX
        let ty = (wickY - lift) * unit * bodySY
        let c = cosf(rotation * Self.rad)
        let s = sinf(rotation * Self.rad)
        let rest = rotation - 6 + (play?.swing ?? 0)
        let r: Float = 0.86 * unit
        let x = bodyX + tx * c - ty * s + sinf(rest * Self.rad) * 37 * r + (play?.side ?? 0) * unit
        let y = bodyY + tx * s + ty * c - cosf(rest * Self.rad) * 37 * r - (4 + hop + (play?.lift ?? 0)) * unit
        let follow = Self.ramp(t, 2.20, Self.land)
        let d = lumiClamp((t - Self.drop) / (Self.land - Self.drop), 0, 1)
        starX = lerpF(cx, x, follow) - 7.5 * scale * sinf(follow * .pi)
        starY = lerpF(apex - 44 * scale * Self.ramp(t, Self.reveal, Self.drop), y, d * d)
        angle = rest - 90 * (1 - Self.ramp(t, Self.reveal, 2.64))
            + 6 * Self.peak(t, 2.24, 2.57, 2.60, 2.86)
            + 2.8 * ripple + (play?.spin ?? 0)
        radius = r * easeOutBack((t - Self.reveal) / 0.265)
    }
}

/** Classic Lumi (Peek and Catch), in artwork units from the resting base. Mirrors `LumiPeek.kt`. */
final class LumiPeek {
    static let settledS: Float = 1.82
    static let caughtS: Float = 0.957
    static let starScale: Float = 0.86
    private static let eyesFirstMs: Float = 95

    private static func fade(_ t: Float, _ a: Float, _ b: Float) -> Float { smoothstep((t - a) / (b - a)) }
    private static func pulse(_ t: Float, _ a: Float, _ b: Float, _ c: Float, _ d: Float) -> Float {
        fade(t, a, b) * (1 - fade(t, c, d))
    }

    private static func lookX(_ t: Float) -> Float {
        -0.77 * pulse(t, 90, 365, 675, 952) + 0.28 * fade(t, 770, 957) * (1 - fade(t, 1070, 1320))
    }

    private static func lookY(_ t: Float) -> Float {
        -4.5 * pulse(t, 90, 280, 1060, 1310)
    }

    static func beam(_ seconds: Float) -> Float {
        0.04 + 0.22 * fade(seconds, 0.87, 1.07) - 0.13 * fade(seconds, 1.08, 1.55)
    }

    private let hat: LumiAccessoryPreset
    private let bodySize: LumiBodySize
    let pose = LumiSpiralChoreo.Pose()
    private let catchImpact = LumiCatch()

    private(set) var leadX: Float = 0
    private(set) var leadY: Float = 0
    private(set) var open: Float = 0
    private(set) var alpha: Float = 0
    private(set) var glow: Float = 0

    init(hat: LumiAccessoryPreset = LumiCatalog.accessoryOf(nil), bodySize: LumiBodySize = .default) {
        self.hat = hat
        self.bodySize = bodySize
    }

    func sample(
        _ t: Float, dip: Float = 0, shift: Float = 0, tilt: Float = 0,
        extraSX: Float = 1, extraSY: Float = 1, press: Float = 0, play: LumiStar? = nil,
        face: Float = 0, tuft: LumiTuft? = nil, clock: Float = 0
    ) {
        let p = pose
        sampleSpiralHop(t - 440, out: p, bodySize: bodySize)
        let peek = easeOutCubic(t / 350)
        let ready = Self.fade(t, 520, 770)
        let focus = Self.pulse(t, 90, 365, 675, 952)
        let reach = Self.fade(t, 770, 957)
        catchImpact.sample((t - 957) / 1000, size: bodySize, open: 0.30)
        let soft: Float = hat.coversWick ? 0 : 1
        open = Self.fade(t, 930, 1120)
        p.joy = Self.pulse(t, 1165, 1305, 1575, 1820)
        p.wonder = max(Self.pulse(t, 245, 440, 543, 650), Self.pulse(t, 800, 918, 1065, 1190)) * (1 - catchImpact.shut)
        p.lids = max(p.lids, max(p.joy, catchImpact.shut))
        p.gazeX = Self.lookX(t)
        p.gazeY = Self.lookY(t)
        leadX = 13 * (Self.lookX(t + Self.eyesFirstMs) - p.gazeX) + 1.6 * p.gazeX
        leadY = 1.1 * (Self.lookY(t + Self.eyesFirstMs) - p.gazeY)
        p.sx = lumiClamp((p.sx + catchImpact.sx) * extraSX, 0.8, 1.24)
        p.sy = lumiClamp((p.sy + catchImpact.sy) * extraSY, 0.74, 1.26)
        let lift = lerpF(95, 18, peek) * (1 - ready) - p.clearance - p.drop * p.sy
        p.bodyDy = lerpF(lift, 95, dip)
        p.bodyDx = -3.2 * focus + shift
        p.leanDeg = lumiClamp(-4 * focus + 1.6 * p.flick + catchImpact.tilt + tilt, -14, 14)
        p.wickDy += catchImpact.wick * soft + press
        p.cheeks = max(p.cheeks, catchImpact.cheeks * bodySize.cheeks / 0.53)
        p.puff += 0.9 * catchImpact.cheeks
        p.faceY += catchImpact.face + face
        p.starHop = catchImpact.hop
        if let tuft { p.trail(tuft, clock: clock, loose: 0.8 * soft) }
        p.tipAlpha = open * (1 - dip)

        let rad = p.leanDeg * .pi / 180
        let tx = (13 + p.bend) * p.sx
        let ty = (-81 + p.wickDy - hat.liftAt(p.sy)) * p.sy
        p.starAngle = -6 * open + 7 * sinf(open * .pi)
        if let play { p.starAngle += play.swing * open }
        let angle = p.starAngle * .pi / 180
        if let play { p.starAngle += play.spin * open }
        let radius = lerpF(3.8, 37, open) * Self.starScale
        let anchorX = p.bodyDx + tx * cosf(rad) - ty * sinf(rad) + radius * sinf(angle) + (play?.side ?? 0) * open
        let anchorY = p.bodyDy + ty * cosf(rad) + tx * sinf(rad) - radius * cosf(angle) - 4 - p.starHop - (play?.lift ?? 0) * open
        let remaining = lumiClamp(1 - t / 570, 0, 1)
        let glide = 1 - remaining * remaining
        let x = lerpF(-5, -27, glide) - 10 * sinf(glide * .pi)
        let y = lerpF(-218, -133, glide) - 4 * Self.fade(t, 571, 705)
        p.starX = lerpF(x, anchorX, Self.fade(t, 670, 951))
        p.starY = lerpF(y, anchorY, reach)
        alpha = Self.fade(t, 0, 130) * (1 - dip)
        glow = alpha * max(0.28 + 0.15 * Self.pulse(t, 957, 1024, 1030, 1112) - 0.37 * open, 0.035)
    }
}

/**
 * 120Hz physics & choreography state for the full-screen Lumi stages (`VeraLumiStage.kt`).
 * Uses monotonic `advanceTo` frame timestamps so overlapping windows never double-step.
 */
final class LumiStagePhysics {
    let flareMode: Bool
    let spiralMode: Bool

    init(flareMode: Bool = false, spiralMode: Bool = false) {
        self.flareMode = flareMode
        self.spiralMode = spiralMode
        pos[Self.eyeYIdx] = -0.94
        pos[Self.faceYIdx] = -0.66
        pos[Self.beamGainIdx] = 0.02
        let seed = UInt64(truncatingIfNeeded: DispatchTime.now().uptimeNanoseconds) ^ UInt64(bitPattern: Int64(ObjectIdentifier(self).hashValue))
        let masked = seed & 0xFFFF_FFFF
        self.rngState = masked == 0 ? 19_880_416 : masked
    }

    func matchesStyle(_ style: String) -> Bool {
        switch style {
        case "lumi_flare": return flareMode
        case "lumi_spiral": return spiralMode
        case "lumi": return !flareMode && !spiralMode
        default: return false
        }
    }

    static func forStyle(_ style: String) -> LumiStagePhysics {
        LumiStagePhysics(flareMode: style == "lumi_flare", spiralMode: style == "lumi_spiral")
    }

    private static let eyeXIdx = 0
    private static let eyeYIdx = 1
    private static let faceXIdx = 2
    private static let faceYIdx = 3
    private static let leanXIdx = 4
    private static let leanRotIdx = 5
    private static let pokeSXIdx = 6
    private static let pokeSYIdx = 7
    private static let faceLagYIdx = 8
    private static let beamGainIdx = 9
    private static let moodTiltIdx = 10
    private static let pushRotIdx = 11
    private static let pushXIdx = 12
    private static let channels = 13

    static let introDurationS: Float = LumiPeek.settledS
    static let flareTF25: Float = 1.05
    static let flareFps: Float = 18
    static func flareFrameToSec(_ frame: Float) -> Float { flareTF25 + (frame - 25) / flareFps }
    static let flareIntroDurationS: Float = 4.73
    static let flarePokeMinS: Float = LumiFlarePose.land + 0.20
    static let peekPokeMinS: Float = 0.74
    static let reactionCalmS: Float = 4.2
    static let petHoldS: Float = 0.40
    static let replayDipS: Float = 0.18
    static let breathPeriodS: Float = 3.6

    private static let airS: Float = 3.8
    private static let airPettedS: Float = 5.4
    private static let flareLookS: Float = 3.95
    private static let peekLookS: Float = 1.95
    private static let touchEaseS: Float = 0.24

    private static let blinkShutS: Float = 0.060
    private static let blinkLiftS: Float = 0.084
    private static let blinkEndS: Float = 0.190

    private static let eyeK: Float = 460
    private static let eyeZeta: Float = 0.86
    private static let faceK: Float = 65
    private static let faceZeta: Float = 0.86
    private static let bodyK: Float = 28
    private static let bodyZeta: Float = 0.90
    private static let pokeK: Float = 220
    private static let pokeZeta: Float = 0.40
    private static let pushK: Float = 190
    private static let pushRotZeta: Float = 0.42
    private static let pushXZeta: Float = 0.50
    private static let lagK: Float = 140
    private static let lagZeta: Float = 0.66
    private static let beamK: Float = 95
    private static let beamZeta: Float = 0.92
    private static let tiltK: Float = 72
    private static let tiltZeta: Float = 0.88

    private var pos = [Float](repeating: 0, count: LumiStagePhysics.channels)
    private var vel = [Float](repeating: 0, count: LumiStagePhysics.channels)

    var eyeX: Float { pos[Self.eyeXIdx] }
    var eyeY: Float { pos[Self.eyeYIdx] }
    var faceX: Float { pos[Self.faceXIdx] }
    var faceY: Float { pos[Self.faceYIdx] }
    var leanX: Float { pos[Self.leanXIdx] }
    var leanRot: Float { pos[Self.leanRotIdx] }
    var pokeSX: Float { pos[Self.pokeSXIdx] }
    var pokeSY: Float { pos[Self.pokeSYIdx] }
    var faceLagY: Float { pos[Self.faceLagYIdx] }
    var beamGain: Float { pos[Self.beamGainIdx] }
    var moodTiltDeg: Float { pos[Self.moodTiltIdx] }

    let star = LumiStar()
    var starStays: Float = 1
    let petting = LumiPetting()
    let nap = LumiNap()
    let tuft = LumiTuft()
    private let eyes = LumiEyes()
    private var looked = false
    private var breath: Float = 0
    var naps = true

    private var pressed = false
    private var pressAge: Float = 0
    private var pressX: Float = 0
    private var pulled = false
    private var pullX: Float = 0
    private var pullY: Float = 0
    private var woke = false
    private var early = false
    private var buzz: LumiBuzz = .none

    private var pokeMinS: Float { flareMode ? Self.flarePokeMinS : Self.peekPokeMinS }

    private var starSeated: Bool {
        if spiralMode { return !LumiSpiralChoreo.starAway(introElapsed) }
        if flareMode { return introElapsed > LumiFlarePose.land + LumiFlarePose.hopEnd }
        return introElapsed > Self.introDurationS
    }

    var starThere: Bool {
        if spiralMode { return !LumiSpiralChoreo.starAway(introElapsed) }
        if flareMode { return introElapsed >= LumiFlarePose.land }
        return introElapsed >= LumiPeek.caughtS
    }

    var mayReplay: Bool { !(spiralMode && LumiSpiralChoreo.starAway(introElapsed)) }

    var starReady: Bool {
        guard replayDipRemaining <= 0 else { return false }
        if spiralMode { return LumiSpiralChoreo.starTappable(introElapsed) }
        if flareMode { return introElapsed >= LumiFlarePose.land + LumiFlarePose.hopEnd + 0.05 }
        return introElapsed > Self.introDurationS
    }

    /** True once the intro has settled and both body pokes and star tosses are accepted. */
    var isTouchReady: Bool {
        replayDipRemaining <= 0 && introElapsed >= pokeMinS && starReady
    }

    private var nod: Float { nap.doze * (0.5 - 0.5 * cosf(clock * 2 * Float.pi / 4.6)) }
    var playSX: Float {
        (1 + pokeSX) * (1 + 0.025 * petting.stroke + 0.011 * nap.sleepy + 0.020 * nod - 0.015 * nap.startled - 0.010 * petting.laugh)
    }
    var playSY: Float {
        (1 + pokeSY) * (1 - 0.048 * petting.stroke - 0.022 * nap.sleepy - 0.030 * nod + 0.030 * nap.startled + 0.022 * petting.laugh + 0.012 * nap.look)
    }
    var playLean: Float { pos[Self.pushRotIdx] + 3.4 * petting.hand * petting.stroke + 3.2 * nap.sleepy + 1.6 * nod }
    var playX: Float { pos[Self.pushXIdx] }
    var playFaceX: Float { 4.2 * petting.hand * petting.stroke }
    var playFaceY: Float { 1.9 * petting.stroke + 2.5 * nap.sleepy - 2.5 * nap.startled - petting.giggle - petting.laugh }
    var playWick: Float { 2.5 * petting.stroke }

    func eyeDx(live: Float, lead: Float = 0) -> Float {
        LumiEyes.limitX((7.5 * (eyeX - faceX) + 1.2 * eyeX + eyes.dartX) * live + lead * (1 - live))
    }

    func eyeDy(live: Float, lead: Float = 0) -> Float {
        LumiEyes.limitY((6 * (eyeY - faceY) + 0.9 * (eyeY + 0.7) + eyes.dartY) * live + lead * (1 - live))
    }

    func empty(late: Float = 0) -> Float {
        let q = lumiMod(breath - late / Self.airS, 1)
        let full = q < 0.40 ? smoothstep(q / 0.40) : 1 - smoothstep((q - 0.40) / 0.52)
        return 1 - full
    }

    var depth: Float { 1 + 0.35 * petting.stroke }
    var airOfFace: Float { (empty(late: 0.20) - 0.5) * depth }

    private(set) var normalBeamW: Float = 1
    private(set) var irritatedBeamW: Float = 0
    private(set) var sadBeamW: Float = 0

    private(set) var clock: Float = 0
    private(set) var introElapsed: Float = 0
    private(set) var replayDipRemaining: Float = 0
    private(set) var reaction: LumiStageReaction = .awe
    private(set) var reactionRemain: Float = 0
    private(set) var shakeTimer: Float = 0
    private(set) var blinkClose: Float = 0
    private(set) var beamFlicker: Float = 1

    var pointerActive = false
    var pointerX: Float = 0
    var pointerY: Float = -0.55

    private var touched: Float = 0
    func live(_ scripted: Float) -> Float { max(scripted, smoothstep(touched)) }

    let mood = LumiMoodFace()
    private(set) var emberDriftPhase: Float = 0
    var freezePreview = false

    private var lastFrameNs: Int64 = 0
    private var rngState: UInt64 = 19_880_416
    private var saccadeTimer: Float = 1.1
    private(set) var saccadeX: Float = 0
    private var saccadeY: Float = -0.62

    private var blinkTimer: Float = 2.2
    private var blinkPhase: Float = -1
    private var doubleBlinkPending = false

    private var flickerTimer: Float = 0.4
    private var flickerDip: Float = 0

    private func nextRand() -> Float {
        rngState = (rngState &* 1_664_525 &+ 1_013_904_223) & 0xFFFF_FFFF
        return Float(rngState) / 4_294_967_296
    }

    private func randRange(_ lo: Float, _ hi: Float) -> Float { lo + (hi - lo) * nextRand() }

    private func stepChannel(_ idx: Int, _ target: Float, _ k: Float, _ zeta: Float, _ dt: Float) {
        let c = 2 * zeta * sqrtf(k)
        let p = pos[idx]
        let v = vel[idx]
        let acc = -k * (p - target) - c * v
        let nv = v + acc * dt
        vel[idx] = nv
        pos[idx] = p + nv * dt
    }

    @discardableResult
    func advanceTo(_ frameTimeNanos: Int64) -> Bool {
        if freezePreview { return false }
        if lastFrameNs == 0 {
            lastFrameNs = frameTimeNanos
            return false
        }
        if frameTimeNanos <= lastFrameNs { return false }
        let dt = Float(frameTimeNanos - lastFrameNs) / 1_000_000_000
        lastFrameNs = frameTimeNanos
        if flareMode && dt > 0.04 {
            let half = min(dt, 0.08) * 0.5
            step(half)
            step(half)
        } else {
            step(dt)
        }
        return true
    }

    func resetToCalm() {
        for i in 0..<Self.channels {
            pos[i] = 0
            vel[i] = 0
        }
        pos[Self.eyeYIdx] = -0.50
        pos[Self.faceYIdx] = -0.32
        pos[Self.beamGainIdx] = LumiSpec.calmBeamFactor
        normalBeamW = 1
        irritatedBeamW = 0
        sadBeamW = 0
        introElapsed = flareMode ? Self.flareIntroDurationS + 0.5 : (spiralMode ? LumiSpiralChoreo.restS : Self.introDurationS + 0.5)
        replayDipRemaining = 0
        reaction = .awe
        reactionRemain = 0
        touched = 0
        pressed = false
        buzz = .none
        star.reset()
        petting.reset()
        nap.reset()
        tuft.reset()
        eyes.reset()
        looked = false
        mood.set(.awe)
        shakeTimer = 0
        blinkClose = 0
        blinkPhase = -1
        beamFlicker = 1
        pointerActive = false
        freezePreview = false
        emberDriftPhase = 2.2
        lastFrameNs = 0
    }

    func replayIntro() {
        if freezePreview {
            freezePreview = false
            lastFrameNs = 0
            return
        }
        if replayDipRemaining > 0 || introElapsed < 0.35 { return }
        if !mayReplay { return }
        replayDipRemaining = Self.replayDipS
        reaction = .awe
        reactionRemain = 0
        shakeTimer = 0
    }

    private func kick(_ sx: Float, _ sy: Float) {
        vel[Self.pokeSXIdx] += sx
        vel[Self.pokeSYIdx] += sy
    }

    func takeBuzz() -> LumiBuzz {
        let out = buzz
        buzz = .none
        return out
    }

    func pressBody(_ nx: Float) {
        woke = wake()
        if replayDipRemaining > 0 { return }
        pressed = true
        pressAge = 0
        pressX = nx
        pulled = false
        pullX = 0
        pullY = 0
        early = introElapsed < pokeMinS
        if early { kick(0.8, -1.1) } else { kick(1.3, -1.7) }
        buzz = .press
    }

    func dragBody(_ nx: Float, dx: Float, dy: Float, moved: Bool) {
        if !pressed || early || woke { return }
        if moved { pulled = true }
        pullX = dx
        pullY = dy
        if petting.on {
            if petting.move(nx) { buzz = .tick }
        } else {
            pressX = nx
        }
    }

    func releaseBody(lifted: Bool, heldMs: Int64 = 0) {
        if !pressed { return }
        pressed = false
        if petting.on {
            petting.end(reward: lifted)
            if lifted { kick(0, 0.7) }
        } else if lifted && !pulled && !woke && !early && Float(heldMs) < Self.petHoldS * 1000 {
            pokeDome()
        } else if lifted && pulled {
            buzz = .tick
        }
    }

    func tapStar(_ away: Float) {
        if wake() { return }
        if !starReady {
            if starSeated && replayDipRemaining <= 0 { star.nudge() }
            return
        }
        if !star.tap(away) { return }
        kick(0.6, -0.9)
        buzz = .press
    }

    @discardableResult
    func wake() -> Bool {
        let asleep = nap.disturb()
        if asleep { kick(-1, 1.5) }
        return asleep
    }

    func pokeDome() {
        if replayDipRemaining > 0 || introElapsed < pokeMinS { return }
        reaction = switch reaction {
        case .awe: .happy
        case .happy: .irritated
        case .irritated: .sad
        case .sad: .happy
        }
        reactionRemain = Self.reactionCalmS
        switch reaction {
        case .happy:
            kick(-0.9, 1.2)
            vel[Self.faceLagYIdx] = 1.9
            shakeTimer = 0
        case .irritated:
            kick(-0.9, 1.2)
            vel[Self.faceLagYIdx] = 1.4
            shakeTimer = 0.42
        case .sad:
            kick(-0.35, 0.4)
            vel[Self.faceLagYIdx] = 2.2
            shakeTimer = 0.24
        case .awe:
            break
        }
    }

    func setPreviewState(_ target: LumiStageReaction) {
        introElapsed = flareMode ? Self.flareIntroDurationS + 1.0 : (spiralMode ? LumiSpiralChoreo.restS : Self.introDurationS + 1.0)
        replayDipRemaining = 0
        reaction = target
        reactionRemain = target == .awe ? 0 : Self.reactionCalmS
        touched = target == .awe ? 0 : 1
        mood.set(target)
        normalBeamW = (target == .awe || target == .happy) ? 1 : 0
        irritatedBeamW = target == .irritated ? 1 : 0
        sadBeamW = target == .sad ? 1 : 0
        pos[Self.beamGainIdx] = switch target {
        case .happy: 1.10
        case .irritated: 0.96
        case .sad: 0.44
        case .awe: 1.0
        }
        pos[Self.moodTiltIdx] = target == .sad ? -2.0 : 0
        vel[Self.moodTiltIdx] = 0
        clock = 2.2
        emberDriftPhase = 2.2
        freezePreview = false
    }

    func setIntroPreviewTime(_ introSec: Float) {
        resetToCalm()
        let sec = max(introSec, 0)
        introElapsed = sec
        clock = sec
        emberDriftPhase = sec
        pos[Self.eyeXIdx] = 0
        pos[Self.eyeYIdx] = sparkTrackEyeY(sec)
        pos[Self.faceXIdx] = 0
        pos[Self.faceYIdx] = pos[Self.eyeYIdx] * 0.7
        pos[Self.faceLagYIdx] = introFaceLagTarget(sec)
        pos[Self.beamGainIdx] = introBeamGainTarget(sec)
        freezePreview = true
    }

    func step(_ dtRaw: Float) {
        let dt = lumiClamp(dtRaw, 0.001, 0.04)
        clock += dt

        if replayDipRemaining > 0 {
            replayDipRemaining = max(replayDipRemaining - dt, 0)
            if replayDipRemaining <= 0 {
                introElapsed = 0
                looked = false
                if !spiralMode { star.toStart() }
            }
        } else {
            introElapsed = (spiralMode && petting.on) ? LumiSpiralChoreo.waitHome(introElapsed, dt: dt) : introElapsed + dt
        }

        if reaction != .awe {
            reactionRemain -= dt
            if reactionRemain <= 0 {
                reaction = .awe
                reactionRemain = 0
            }
        }

        if pressed {
            pressAge += dt
            if !petting.on && !pulled && !woke && !early && pressAge >= Self.petHoldS && replayDipRemaining <= 0 {
                petting.start(pressX)
                buzz = .hold
                reaction = .awe
                reactionRemain = 0
                shakeTimer = 0
            }
        }
        petting.step(dt)
        breath = lumiMod(breath + dt / lerpF(Self.airS, Self.airPettedS, petting.stroke), 1)
        if eyes.step(dt) { eyes.aim(nextRand(), nextRand(), nextRand()) }

        mood.step(reaction, dt: dt)
        let busy = pointerActive || reaction != .awe || petting.on || star.thrown
        touched = moveToward(touched, busy ? 1 : 0, dt / Self.touchEaseS)

        let wRate = dt / 0.24
        normalBeamW = moveToward(normalBeamW, (reaction == .awe || reaction == .happy) ? 1 : 0, wRate)
        irritatedBeamW = moveToward(irritatedBeamW, reaction == .irritated ? 1 : 0, wRate)
        sadBeamW = moveToward(sadBeamW, reaction == .sad ? 1 : 0, wRate)
        emberDriftPhase += dt * (1 - 1.75 * irritatedBeamW)

        if shakeTimer > 0 { shakeTimer = max(shakeTimer - dt, 0) }

        var bigLook = false
        saccadeTimer -= dt
        if saccadeTimer <= 0 {
            saccadeTimer = randRange(0.75, 2.25)
            switch reaction {
            case .sad:
                saccadeX = randRange(-0.24, 0.24)
                saccadeY = randRange(0.32, 0.62)
            case .irritated:
                saccadeX = randRange(-0.45, 0.45)
                saccadeY = randRange(-0.12, 0.14)
            default:
                let was = saccadeX
                saccadeX = randRange(-0.48, 0.48)
                bigLook = reaction == .awe && abs(saccadeX - was) > 0.5
                saccadeY = flareMode ? randRange(-0.96, -0.64) : randRange(-0.82, -0.34)
            }
        }

        let tx: Float
        let ty: Float
        let trackWindow: Float = flareMode ? 3.84 : 0.50
        if star.thrown && reaction != .sad {
            tx = 0.12 + star.side * 0.03
            ty = -1.25
        } else if pointerActive && reaction != .sad {
            tx = lumiClamp(pointerX, -1, 1)
            ty = lumiClamp(pointerY, -1, 0.68)
        } else if !spiralMode && replayDipRemaining <= 0 && introElapsed < trackWindow {
            tx = 0
            ty = sparkTrackEyeY(introElapsed)
        } else if nap.glancing && reaction == .awe {
            tx = 0.16
            ty = -1.25
        } else if nap.doze > 0.05 || nap.sleepy > 0.3 {
            tx = -0.1
            ty = -0.15
        } else {
            tx = saccadeX
            ty = saccadeY
            if bigLook && blinkPhase < 0 && introElapsed > (flareMode ? Self.flareIntroDurationS : Self.introDurationS) {
                blinkPhase = 0
            }
        }

        let eyeSteps = 1 + Int(dt / 0.018)
        let eyeDt = dt / Float(eyeSteps)
        for _ in 0..<eyeSteps {
            stepChannel(Self.eyeXIdx, tx, Self.eyeK, Self.eyeZeta, eyeDt)
            stepChannel(Self.eyeYIdx, ty, Self.eyeK, Self.eyeZeta, eyeDt)
        }
        stepChannel(Self.faceXIdx, tx, Self.faceK, Self.faceZeta, dt)
        stepChannel(Self.faceYIdx, ty, Self.faceK, Self.faceZeta, dt)
        stepChannel(Self.leanXIdx, tx, Self.bodyK, Self.bodyZeta, dt)
        stepChannel(Self.leanRotIdx, tx, Self.bodyK, Self.bodyZeta, dt)

        let moodSX: Float = reaction == .sad ? 0.055 : (reaction == .irritated ? 0.006 : 0)
        let moodSY: Float = reaction == .sad ? -0.065 : (reaction == .irritated ? -0.012 : 0)
        var pushSX: Float = 0
        var pushSY: Float = 0
        var pushRot: Float = 0
        var pushX: Float = 0
        if pressed && !petting.on {
            let light: Float = early ? 0.6 : 1
            if pulled {
                let pull = tanhf(-pullY / 70)
                let turn = tanhf(pullX / 70)
                pushSY = (pull > 0 ? 0.17 : 0.13) * pull
                pushSX = -(pull > 0 ? 0.09 : 0.12) * pull
                pushRot = 7 * turn
                pushX = 5 * turn
            } else {
                let give = light * (reaction == .sad ? 0.6 : 1)
                pushSY = -0.115 * give
                pushSX = 0.082 * give
                pushRot = -7 * pressX * light
                pushX = -5.5 * pressX * light
            }
        }
        stepChannel(Self.pokeSXIdx, moodSX + pushSX, Self.pokeK, Self.pokeZeta, dt)
        stepChannel(Self.pokeSYIdx, moodSY + pushSY, Self.pokeK, Self.pokeZeta, dt)
        stepChannel(Self.pushRotIdx, pushRot, Self.pushK, Self.pushRotZeta, dt)
        stepChannel(Self.pushXIdx, pushX, Self.pushK, Self.pushXZeta, dt)

        let targetLag: Float = replayDipRemaining > 0 ? 0 : introFaceLagTarget(introElapsed)
        stepChannel(Self.faceLagYIdx, targetLag, Self.lagK, Self.lagZeta, dt)

        let targetTiltDeg: Float
        if replayDipRemaining > 0 {
            targetTiltDeg = 0
        } else if reaction == .happy {
            targetTiltDeg = sinf(clock * 5.2) * 2.2
        } else if reaction == .sad {
            targetTiltDeg = -2.0
        } else if reaction == .awe && introElapsed > 6.0 {
            targetTiltDeg = sinf((introElapsed - 6.0) * 0.85) * 2.4 * (1 - nap.doze) * (1 - petting.settled)
        } else {
            targetTiltDeg = 0
        }
        stepChannel(Self.moodTiltIdx, targetTiltDeg, Self.tiltK, Self.tiltZeta, dt)

        let quiet = naps && !spiralMode && introElapsed > (flareMode ? 4.2 : 2.2) && !pointerActive && !pressed
            && !star.thrown && !petting.on && reaction == .awe && replayDipRemaining <= 0
        if nap.step(dt: dt, quiet: quiet) { star.nudge() }

        let lookAt = flareMode ? Self.flareLookS : Self.peekLookS
        if naps && !spiralMode && !looked && introElapsed >= lookAt && replayDipRemaining <= 0 {
            looked = true
            if introElapsed < lookAt + 1 && !pointerActive && !pressed && reaction == .awe {
                nap.glance()
                star.nudge(40)
            }
        }

        let lean = (leanRot * 2.8 + playLean + moodTiltDeg) * (Float.pi / 180)
        let landed = star.step(dt: dt, x: leanX * 5.1 + playX + 81 * sinf(lean), h: 81 * playSY, seated: starSeated)
        if landed > 0 { kick(1.1 * landed, -1.5 * landed) }
        if star.caught { buzz = .tick }

        if reaction == .irritated {
            if flickerDip > 0 {
                flickerDip = max(flickerDip - dt, 0)
                beamFlicker = flickerDip > 0 ? 0.80 : 1
            } else {
                flickerTimer -= dt
                if flickerTimer <= 0 {
                    flickerDip = randRange(0.05, 0.11)
                    flickerTimer = randRange(0.22, 0.68)
                }
                beamFlicker = 1
            }
        } else {
            beamFlicker = 1
        }

        let introBeamTarget: Float
        if spiralMode {
            introBeamTarget = 1
        } else if replayDipRemaining > 0 {
            introBeamTarget = lerpF(0.02, 1.0, replayDipRemaining / Self.replayDipS)
        } else {
            introBeamTarget = introBeamGainTarget(introElapsed)
        }
        let moodBeamTarget: Float = switch reaction {
        case .happy: 1.10
        case .irritated: 0.96 * beamFlicker
        case .sad: 0.44
        case .awe: 1.0
        }
        stepChannel(Self.beamGainIdx, introBeamTarget * moodBeamTarget, Self.beamK, Self.beamZeta, dt)

        if (flareMode && introElapsed < Self.flareIntroDurationS)
            || (replayDipRemaining <= 0 && introElapsed >= 0.26 && introElapsed <= 0.50) {
            blinkClose = 0
            blinkPhase = -1
        } else if blinkPhase >= 0 {
            blinkPhase += dt
            if blinkPhase < Self.blinkEndS {
                blinkClose = smoothstep(blinkPhase / Self.blinkShutS)
                    * (1 - smoothstep((blinkPhase - Self.blinkLiftS) / (Self.blinkEndS - Self.blinkLiftS)))
            } else {
                blinkPhase = -1
                if doubleBlinkPending {
                    doubleBlinkPending = false
                    blinkTimer = 0.13
                } else {
                    blinkTimer = randRange(2.2, 5.2)
                }
                blinkClose = 0
            }
        } else {
            blinkClose = 0
            if reaction != .happy {
                blinkTimer -= dt
                if blinkTimer <= 0 {
                    blinkPhase = 0
                    doubleBlinkPending = nextRand() < 0.18
                }
            }
        }
    }

    private func introBeamGainTarget(_ t: Float) -> Float {
        if flareMode {
            let f = 25 + (t - Self.flareTF25) * Self.flareFps
            let beamSettleStart = Self.flareFrameToSec(68)
            let beamSettleEnd = beamSettleStart + 0.42
            if t < Self.flareTF25 { return lerpF(0.02, 0.05, easeOutCubic(lumiClamp(t / Self.flareTF25, 0, 1))) }
            if f < 37 { return lerpF(0.05, 0.12, smoothstep((f - 25) / 12)) }
            if f < 58 { return lerpF(0.12, 0.42, smoothstep((f - 37) / 21)) }
            if f < 68 { return lerpF(0.42, 1.16, easeOutCubic((f - 58) / 10)) }
            if t < beamSettleEnd { return lerpF(1.16, 1.0, smoothstep((t - beamSettleStart) / 0.42)) }
            return 1
        }
        if t < 0.28 { return lerpF(0.02, 0.05, easeOutCubic(t / 0.28)) }
        if t < 0.48 { return lerpF(0.05, 0.08, smoothstep((t - 0.28) / 0.20)) }
        if t < 0.74 { return lerpF(0.08, 1.14, easeOutCubic((t - 0.48) / 0.26)) }
        if t < Self.introDurationS { return lerpF(1.14, 1.0, smoothstep((t - 0.74) / (Self.introDurationS - 0.74))) }
        return 1
    }

    private func sparkTrackEyeY(_ t: Float) -> Float {
        if flareMode { return LumiFlarePose.gaze(t) }
        if t < 0.28 { return lerpF(-0.94, -0.58, easeOutCubic(lumiClamp(t / 0.28, 0, 1))) }
        return lerpF(-0.58, -0.68, smoothstep(lumiClamp((t - 0.28) / 0.20, 0, 1)))
    }

    private func introFaceLagTarget(_ t: Float) -> Float {
        if flareMode || spiralMode { return 0 }
        if t < 0.28 { return 0.18 * (1 - t / 0.28) }
        if t < 0.48 { return -0.16 * smoothstep((t - 0.28) / 0.20) }
        if t < 0.74 { return 0.26 * sinf(((t - 0.48) / 0.26) * .pi) }
        return 0
    }
}
