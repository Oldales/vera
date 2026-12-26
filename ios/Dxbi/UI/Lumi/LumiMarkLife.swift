import Foundation

// Little Lumi's autonomous looks, tosses, sighs, finger springs, and hop choreography.
// Mirrors `LumiMarkLife.kt`, `LumiMarkMotion.kt`, and `vera/proofs/LumiMarkSpec.lean`.

private func markEase(_ t: Float, _ a: Float, _ b: Float) -> Float { smoothstep((t - a) / (b - a)) }
private func markPeak(_ t: Float, _ a: Float, _ b: Float, _ c: Float, _ d: Float) -> Float {
    markEase(t, a, b) * (1 - markEase(t, c, d))
}

private let lumiMarkBlinkMs: Float = 190
private func markWink(_ t: Float, _ at: Float) -> Float {
    markPeak(t, at, at + 60, at + 84, at + lumiMarkBlinkMs)
}

/** A rest of `gap`, then where Lumi looks from each moment on (x right, y down). Ends at the front. */
struct LumiMarkLook: Sendable {
    let gap: Float
    private let at: [Float]
    private let xs: [Float]
    private let ys: [Float]
    let blinks: [Float]
    let star: Bool
    let length: Float

    init(gap: Float, at: [Float], x: [Float], y: [Float], blinks: [Float], star: Bool = false) {
        self.gap = gap
        self.at = at
        self.xs = x
        self.ys = y
        self.blinks = blinks
        self.star = star
        self.length = (at.last ?? 300) + 800
    }

    func x(_ u: Float, wait: Float, ms: Float) -> Float { follow(xs, u, wait, ms) }
    func y(_ u: Float, wait: Float, ms: Float) -> Float { follow(ys, u, wait, ms) }

    private func follow(_ to: [Float], _ u: Float, _ wait: Float, _ ms: Float) -> Float {
        var v: Float = 0
        for i in at.indices {
            v = lerpF(v, to[i], markEase(u, at[i] + wait, at[i] + wait + ms))
        }
        return v
    }

    static let around: [LumiMarkLook] = [
        LumiMarkLook(gap: 1800, at: [0, 1150], x: [1, 0], y: [-0.55, 0], blinks: [1130]),
        LumiMarkLook(gap: 3000, at: [0, 1000], x: [-0.9, 0], y: [-0.35, 0], blinks: [30]),
        LumiMarkLook(gap: 2500, at: [0, 1300], x: [0.12, 0], y: [-1.25, 0], blinks: [1290], star: true),
        LumiMarkLook(gap: 4000, at: [], x: [], y: [], blinks: [0, 235]),
        LumiMarkLook(gap: 2700, at: [0, 820, 1650], x: [-1, 0.55, 0], y: [-0.6, -0.45, 0], blinks: [800]),
    ]

    static let search: [LumiMarkLook] = [
        LumiMarkLook(gap: 1500, at: [0, 950, 2000], x: [1, -1, 0], y: [-0.35, -0.35, 0], blinks: [940]),
        LumiMarkLook(gap: 3000, at: [0, 1300], x: [0.12, 0], y: [-1.25, 0], blinks: [1290], star: true),
        LumiMarkLook(gap: 2600, at: [0, 1150], x: [-1, 0], y: [0.35, 0], blinks: [1140]),
        LumiMarkLook(gap: 3800, at: [], x: [], y: [], blinks: [0, 235]),
        LumiMarkLook(gap: 2400, at: [0, 900, 1950], x: [-1, 1, 0], y: [-0.5, 0.2, 0], blinks: [890]),
    ]

    static func of(_ mood: LumiMood) -> [LumiMarkLook] { mood == .empty ? search : around }

    static func cycle(_ looks: [LumiMarkLook]) -> Float {
        var ms: Float = 0
        for look in looks { ms += look.gap + look.length }
        return ms
    }
}

/** One moment of Little Lumi's ambient act, for `LumiMarkPhysics` to layer under touch reactions. */
final class LumiMarkAct {
    static let glanceEnd: Float = 3440
    static let tossMs: Float = 1500
    static let sighMs: Float = 6800
    private static let sighAt: Float = 700
    private static let sighEnd: Float = 4350
    private static let sighBlink: Float = 5600
    private static let tossUp: [Float] = [5, 6, 5, 7.5]
    private static let tossSide: [Float] = [-1, 1, 0.6, -1]

    private(set) var faceX: Float = 0
    private(set) var faceY: Float = 0
    private(set) var turn: Float = 0
    private(set) var eyeX: Float = 0
    private(set) var eyeY: Float = 0
    private(set) var gazeX: Float = 0
    private(set) var wonder: Float = 0
    private(set) var concern: Float = 0
    private(set) var blink: Float = 0
    private(set) var tall: Float = 0
    private(set) var wide: Float = 0
    private(set) var bend: Float = 0
    private(set) var wick: Float = 0
    private(set) var starUp: Float = 0
    private(set) var starSide: Float = 0
    private(set) var starTurn: Float = 0
    private(set) var starSpin: Float = 0
    private(set) var starGrow: Float = 0
    private(set) var starSeen = false

    private var onStar = false
    private var since: Float = 0

    private func clear() {
        faceX = 0; faceY = 0; turn = 0; eyeX = 0; eyeY = 0; gazeX = 0
        wonder = 0; concern = 0; blink = 0; tall = 0; wide = 0; bend = 0; wick = 0
        starUp = 0; starSide = 0; starTurn = 0; starSpin = 0; starGrow = 0; starSeen = false
    }

    func sample(_ mood: LumiMood, ms: Float) {
        clear()
        switch mood {
        case .loading: juggle(max(ms, 0))
        case .error: sigh(max(ms, 0))
        default: look(mood, ms: ms)
        }
    }

    private func look(_ mood: LumiMood, ms: Float) {
        let looks = LumiMarkLook.of(mood)
        let i = indexAt(looks, ms)
        let lk = looks[i]
        let u = since
        let party = mood == .party
        let seen = u >= 0 && lk.star && !party
        starSeen = seen && !onStar
        onStar = seen
        if u < 0 { return }
        for b in lk.blinks { blink = max(blink, markWink(u, b)) }
        if party { return }
        let empty = mood == .empty
        let ex = lk.x(u, wait: 0, ms: 95)
        let ey = lk.y(u, wait: 0, ms: 95)
        let fx = lk.x(u, wait: 75, ms: 270)
        let fy = lk.y(u, wait: 75, ms: 270)
        let bx = lk.x(u, wait: 170, ms: 430)
        faceX = fx * (empty ? 6.2 : 4.9)
        faceY = fy * (empty ? 3.19 : 2.9)
        turn = bx * (empty ? 4.3 : 2.4)
        gazeX = 0.727 * fx
        eyeX = 3.4 * (ex - fx) + 1.5 * fx
        eyeY = 2.8 * (ey - fy) + 1.1 * fy
        if lk.star { tall = 0.013 * max(-lk.y(u, wait: 170, ms: 430), 0) }
        if empty { wonder = 0.96 * min(hypotf(fx, fy), 1) }
    }

    private func juggle(_ ms: Float) {
        let n = Int(ms / Self.tossMs) % Self.tossSide.count
        let u = ms.truncatingRemainder(dividingBy: Self.tossMs)
        let side = Self.tossSide[n]
        let round = n == Self.tossSide.count - 1
        let q = lumiClamp((u - 190) / 700, 0, 1)
        func up(_ wait: Float, _ take: Float) -> Float {
            markEase(u, 150 + wait, 150 + wait + take) * (1 - markEase(u, 820 + wait, 820 + wait + take))
        }
        let e = up(0, 95)
        let f = up(70, 260)
        starUp = Self.tossUp[n] * 4 * q * (1 - q)
        starSide = 3.2 * side * sinf(.pi * q)
        if round && q < 1 { starSpin = 360 * smoothstep(q) * side }
        if round { wonder = 0.9 * markPeak(u, 250, 430, 640, 860) }
        let crouch = markPeak(u, 0, 150, 165, 260)
        let rise = markPeak(u, 175, 270, 300, 470)
        let land = markPeak(u, 885, 960, 980, 1190)
        tall = -0.034 * crouch + 0.022 * rise - 0.040 * land
        wide = 0.026 * crouch - 0.014 * rise + 0.031 * land
        wick = 1.6 * land
        faceX = 2.4 * side * f
        faceY = -3 * f + 1.6 * markPeak(u, 920, 1010, 1030, 1230)
        turn = 1.9 * side * up(150, 360)
        eyeX = side * (2.2 * (e - f) + f)
        eyeY = -3 * (e - f) - 1.4 * f
        gazeX = 0.3 * side * f
        if n % 2 == 1 { blink = markWink(u, 1240) }
    }

    private func sigh(_ ms: Float) {
        let side: Float = Int(ms / Self.sighMs) % 2 == 1 ? 1 : -1
        let u = ms.truncatingRemainder(dividingBy: Self.sighMs) - Self.sighAt
        let e = markPeak(u, 0, 110, 3000, 3110)
        let f = markPeak(u, 90, 420, 3080, 3420)
        let b = markPeak(u, 170, 620, 3150, Self.sighEnd - Self.sighAt)
        let inn = markPeak(u, 250, 800, 850, 1250)
        let out = markPeak(u, 850, 1700, 2500, 3400)
        concern = 0.62 + 0.38 * f
        tall = 0.016 * inn - 0.034 * out
        wide = -0.008 * inn + 0.024 * out
        wick = 3.4 * out
        faceX = 1.6 * 0.62 + side * 3 * f
        faceY = 1.7 * 0.62 + 2.4 * f + 1.2 * (out - inn)
        turn = -2.35 * 0.62 + side * 2.4 * b
        eyeX = side * (3 * (e - f) + 1.2 * f)
        eyeY = 2.6 * (e - f) + f
        bend = -1.2 * side * b
        blink = max(markWink(u, 2960), markWink(u, Self.sighBlink - Self.sighAt))
    }

    func restMs(_ mood: LumiMood, ms: Float) -> Float {
        switch mood {
        case .loading: return 0
        case .error:
            let t = ms.truncatingRemainder(dividingBy: Self.sighMs)
            if t < Self.sighAt { return Self.sighAt - t }
            if t < Self.sighEnd { return 0 }
            if t < Self.sighBlink { return Self.sighBlink - t }
            if t < Self.sighBlink + lumiMarkBlinkMs { return 0 }
            return Self.sighMs + Self.sighAt - t
        default:
            let looks = LumiMarkLook.of(mood)
            let lk = looks[indexAt(looks, ms)]
            let from: Float = mood == .party ? (lk.blinks.first ?? 0) : 0
            let to: Float = mood == .party ? (lk.blinks.last ?? 0) + lumiMarkBlinkMs : lk.length
            if since < from { return from - since }
            if since < to { return 0 }
            return lk.length - since
        }
    }

    private func indexAt(_ looks: [LumiMarkLook], _ ms: Float) -> Int {
        var u = ms < 0 ? ms : ms.truncatingRemainder(dividingBy: LumiMarkLook.cycle(looks))
        for i in looks.indices {
            let n = looks[i].gap + looks[i].length
            if u < n || i == looks.count - 1 {
                since = u - looks[i].gap
                return i
            }
            u -= n
        }
        return 0
    }

    func simple(_ mood: LumiMood, t: Float) {
        clear()
        let empty = mood == .empty
        let curious = mood != .error && mood != .loading && mood != .party
        let glance: Float = curious ? markPeak(t, 1720, 2040, 2800, 3280) : 0
        let lean: Float = curious ? markPeak(t, 1860, 2200, 2880, Self.glanceEnd) : 0
        let sway: Float = mood == .loading ? 0.5 - 0.5 * cosf(2 * Float.pi * t / 3200) : 0
        concern = mood == .error ? 0.62 + 0.38 * markPeak(t, 760, 1260, 2090, 2770) : 0
        if empty { wonder = glance * 0.96 }
        else if mood == .loading { wonder = markPeak(t, 670, 1140, 1670, 2110) }
        else { wonder = 0 }
        blink = markPeak(t, 2400, 2472, 2480, 2590)
        turn = lean * (empty ? 4.3 : 2.2) - concern * 2.35
        faceX = glance * (empty ? 6.2 : 4.9) + 1.6 * concern + sway * 2.3
        faceY = -2.7 * glance - 3.6 * sway + 1.7 * concern
        gazeX = glance * (0.04 / 0.055)
        tall = -0.016 * sway
        wide = 0.008 * sway
        bend = lean * 0.8 + sway * 1.4
        wick = -0.9 * sway
        starUp = 4.8 * sway
        starTurn = 8 * sway
        starGrow = 0.02 * sway
    }
}

/** The finger on little Lumi, and what hangs loose on it. Stops asking for frames once `still`. */
final class LumiMarkSprings {
    static let highest: Float = 12

    let wide = LumiSpring(240, 0.42)
    let tall = LumiSpring(240, 0.42)
    let lean = LumiSpring(190, 0.45)
    let tuft = LumiTuft()

    private(set) var swing: Float = 0
    private(set) var lift: Float = 0

    private var clock: Float = 0
    private var swingV: Float = 0
    private var liftV: Float = 0
    private var tipX: Float = .nan
    private var tipH: Float = 0
    private var tipV: Float = 0

    func nudge(_ push: Float) { swingV += push }

    func press(dt: Float, push: Float) {
        let on = !push.isNaN
        let h = min(dt, 0.04)
        wide.step(h, to: on ? 0.075 : 0)
        tall.step(h, to: on ? -0.105 : 0)
        lean.step(h, to: on ? -5 * push : 0)
    }

    func trail(dt: Float, headX: Float, headY: Float) {
        clock += dt
        tuft.follow(now: clock, cx: headX, cy: headY, loose: 0.8)
    }

    func carryStar(dt: Float, x: Float, height: Float, cheer: Bool, resting: Bool) {
        if tipX.isNaN {
            tipX = x
            tipH = height
        }
        let vx = (x - tipX) / dt
        let vh = (height - tipH) / dt
        tipX = x
        tipH = height
        swingV -= 1.5 * (vx - tipV)
        tipV = vx
        let steps = Int(dt * 90) + 1
        let h = dt / Float(steps)
        let drag: Float = 2 * 8.6 * (resting ? 0.5 : 0.17)
        for _ in 0..<steps {
            swingV -= (74 * swing + drag * swingV) * h
            swing = lumiClamp(swing + swingV * h, -22, 22)
            if cheer { continue }
            let before = lift
            liftV -= 640 * h
            lift += (liftV - vh) * h
            if lift >= Self.highest {
                lift = Self.highest
                liftV = min(liftV, vh)
            } else if lift <= 0 {
                let hit = vh - liftV
                lift = 0
                liftV = lumiClamp(vh, 0, 120)
                if before > 0 && hit > 38 {
                    liftV += hit * 0.24
                    tall.v -= min(hit / 110, 1.1)
                    wide.v += min(hit / 150, 0.8)
                }
            }
        }
        if cheer {
            let keep = expf(-dt * 12.6)
            swing *= keep
            swingV *= keep
            lift *= keep
            liftV = 0
        }
    }

    var still: Bool {
        wide.near(0.002) && tall.near(0.002) && lean.near(0.1) && tuft.still && lift < 0.1
            && swing >= -0.5 && swing <= 0.5 && swingV >= -4.3 && swingV <= 4.3
    }

    func rest() {
        wide.rest()
        tall.rest()
        lean.rest()
        tuft.reset()
        clock = 0
        swing = 0; swingV = 0
        lift = 0; liftV = 0
        tipX = .nan; tipV = 0
    }
}

/**
 * Little Lumi's physics and touch reactions (`LumiMarkMotion.kt`). All event ages are in ms.
 * Sleeping advances only the ambient clock, never a tap that just woke the frame loop.
 */
final class LumiMarkPhysics {
    private static let shapeCount = 11
    private static let uprightMs: Float = 2480
    private static let settledMs: Float = 300

    private let appearance: LumiAppearance
    private let lively: Bool
    private let hat: LumiAccessoryPreset
    private let top: Float

    private var ambient: Float = 0
    private var tapAge: Float = 1250
    private var holdAge: Float = 0
    private var releaseAge: Float = 900
    private var hand: Float = 0
    private var handTarget: Float = 0
    private var petReward = false
    private var taps = 0
    private var lastTapNs: Int64 = 0
    private(set) var holding = false
    private(set) var comboTimer: Float = 0

    private let spin = LumiSpring(155, 0.64)
    private let bounce = LumiSpring(190, 0.54)
    private let pop = LumiSpring(210, 0.58)

    private let act = LumiMarkAct()
    private let springs = LumiMarkSprings()
    private var finger: Float = .nan
    private var pressedHop = false
    private var drawn = [Float](repeating: 0, count: LumiMarkPhysics.shapeCount)
    private var was = [Float](repeating: 0, count: LumiMarkPhysics.shapeCount)
    private var loose: Float = 1
    private var looseBefore: Float = 1
    private var sinceCheer: Float = LumiMarkPhysics.settledMs
    private var turn: Float = 0
    private var mayTurn = true

    let pose = LumiSpiralChoreo.Pose()
    private let hopPose = LumiSpiralChoreo.Pose()
    var faceX: Float = 0
    var settled: Float = 0
    var concern: Float = 0
    var spark: Float = 0
    var sparkProgress: Float = 1
    var eyeSpin: Float = 0
    private(set) var eyeDx: Float = 0
    private(set) var eyeDy: Float = 0

    private var previousY: Float = 0
    private var previousRound: Float = 0
    private var previousDrop: Float = 0
    private var previousJoy: Float = 0

    init(
        initialMood: LumiMood = .idle,
        appearance: LumiAppearance = .default,
        lively: Bool = true
    ) {
        self.appearance = appearance
        self.lively = lively
        self.hat = appearance.accessory
        self.top = 67.5 + appearance.artworkWidth * 0.5 - 2
        sample(initialMood)
    }

    func onPress(_ nx: Float) { finger = nx }
    func onRelease() { finger = .nan }

    func onTap(nowNs: Int64 = Int64(truncatingIfNeeded: DispatchTime.now().uptimeNanoseconds)) {
        holding = false
        releaseAge = 900
        taps = (nowNs - lastTapNs <= 1_400_000_000) ? taps + 1 : 1
        lastTapNs = nowNs
        hop()
        if taps == 3 {
            taps = 0
            comboTimer = 1.25
            looseBefore = loose
            spin.x -= 180
            bounce.v = -26
            pop.v = 4.2
        }
    }

    func hop() {
        previousY = pose.bodyDy
        previousRound = pose.round
        previousDrop = pose.drop
        previousJoy = pose.joy
        was = drawn
        pressedHop = lively && !finger.isNaN
        finger = .nan
        tapAge = 0
    }

    func onHoldStart(_ nx: Float) {
        finger = .nan
        holding = true
        holdAge = 0
        releaseAge = 900
        hand = nx
        handTarget = nx
    }

    func onHoldMove(_ nx: Float) { handTarget = nx }

    func onHoldEnd(wasPetted: Bool) {
        holding = false
        releaseAge = 0
        petReward = wasPetted
    }

    private func glances(_ mood: LumiMood) -> Bool {
        mood != .error && mood != .loading && mood != .party
    }

    private func period(_ mood: LumiMood) -> Float {
        switch mood {
        case .loading: return 3200
        case .error: return 3970
        default: return 4200
        }
    }

    func idleWaitS(_ mood: LumiMood) -> Float {
        if holding || releaseAge < 900 || tapAge < 950 || comboTimer > 0 || mood == .loading { return 0 }
        if mood == .party && ambient < 1300 { return 0 }
        if lively {
            return (!finger.isNaN || !springs.still || sinceCheer < Self.settledMs) ? 0 : act.restMs(mood, ms: ambient) / 1000
        }
        let p = period(mood)
        let t = ambient.truncatingRemainder(dividingBy: p)
        let start: Float = switch mood {
        case .error: 760
        case .party: 2400
        default: 1720
        }
        let end: Float = switch mood {
        case .error: 2770
        case .party: 2590
        default: LumiMarkAct.glanceEnd
        }
        if t < start { return (start - t) / 1000 }
        if t < end { return 0 }
        return (p - t + start) / 1000
    }

    func skipIdle(_ s: Float) {
        ambient += max(s, 0) * 1000
        springs.rest()
    }

    func step(_ dtRaw: Float, mood: LumiMood) {
        let dt = lumiClamp(dtRaw, 0.001, 0.25)
        ambient += dt * 1000
        tapAge += dt * 1000
        if holding {
            holdAge += dt * 1000
            hand = lerpF(hand, handTarget, 1 - expf(-dt * 15))
        } else {
            releaseAge += dt * 1000
        }
        sinceCheer = min(sinceCheer + dt * 1000, Self.settledMs)
        if comboTimer > 0 {
            comboTimer = max(comboTimer - dt, 0)
            if comboTimer == 0 && glances(mood) {
                ambient = lively ? LumiMarkLook.of(mood)[0].gap - Self.uprightMs : LumiMarkAct.glanceEnd
            }
            if comboTimer == 0 && lively {
                sinceCheer = 0
                if mood == .loading || mood == .error { ambient = 0 }
                tapAge = 1250
            }
            let h = min(dt, 0.04)
            spin.step(h)
            bounce.step(h)
            pop.step(h)
        }
        if lively { springs.press(dt: dt, push: finger) }
        sample(mood, dt: dt)
    }

    private func turnStar(_ dt: Float, _ quiet: Float) {
        if mayTurn && act.starSpin != 0 && quiet > 0.98 {
            turn = act.starSpin
            return
        }
        mayTurn = act.starSpin == 0
        if turn > 180 { turn -= 360 } else if turn < -180 { turn += 360 }
        turn *= expf(-dt * 7)
    }

    private func carry(_ i: Int, _ now: Float, _ rest: Float, _ lift: Float, _ blend: Float) -> Float {
        if !lively { return now }
        let value = lift > 0 ? lerpF(was[i] / lift + rest, now, blend) : now
        drawn[i] = (value - rest) * lift
        return value
    }

    private func sample(_ mood: LumiMood, dt: Float = 0) {
        let combo = comboTimer > 0
        let party = mood == .party && ambient < 1300 && tapAge >= 950 && !holding
        let ms: Float
        if combo { ms = (1.25 - comboTimer) * 1000 }
        else if party { ms = ambient - 380 }
        else if pressedHop { ms = tapAge + 62 * markEase(tapAge, 0, 90) }
        else { ms = tapAge }

        let lift: Float
        if combo { lift = 1 }
        else if party { lift = 0.56 }
        else if tapAge < 950 { lift = 0.71 }
        else { lift = 0 }

        sampleSpiralHop(150 + ms * (combo ? 1.1 : 1.27), out: hopPose, bodySize: appearance.bodySize)
        pose.hopMs = hopPose.hopMs
        pose.hopStrength = lift
        let blend = markEase(combo ? ms : tapAge, 0, 115)
        hopPose.sx = carry(0, hopPose.sx, 1, lift, blend)
        hopPose.sy = carry(1, hopPose.sy, 1, lift, blend)
        hopPose.faceY = carry(2, hopPose.faceY, 0, lift, blend)
        hopPose.bend = carry(3, hopPose.bend, 0, lift, blend)
        hopPose.wickDy = carry(4, hopPose.wickDy, 0, lift, blend)
        hopPose.flick = carry(5, hopPose.flick, 0, lift, blend)
        hopPose.lids = carry(6, hopPose.lids, 0, lift, blend)
        hopPose.puff = carry(7, hopPose.puff, 1, lift, blend)
        hopPose.cheeks = carry(8, hopPose.cheeks, 0, lift, blend)
        hopPose.hatMotion = carry(9, hopPose.hatMotion, 0, lift, blend)
        pose.hatMotion = hopPose.hatMotion * lift

        let stroke = markEase(holdAge, 0, 340) * (holding ? 1 : 1 - markEase(releaseAge, 0, 310))
        settled = markEase(holdAge, 70, 380) * (holding ? 1 : 1 - markEase(releaseAge, 15, 270))
        let release = petReward && releaseAge < 900
        let press: Float = release
            ? sinf(releaseAge / 46) * expf(-releaseAge / 145) * (1 - markEase(releaseAge, 580, 870))
            : 0
        let giggle: Float
        if combo {
            let beat = sinf(2 * Float.pi * lumiClamp((ms - 445) / 470, 0, 1))
            giggle = markPeak(ms, 310, 454, 905, 1180) * beat * beat
        } else {
            giggle = 0
        }
        let delight: Float
        if combo { delight = markPeak(ms, 108, 240, 955, 1190) }
        else if lift > 0 { delight = markPeak(ms, 108, 240, 615, 875) }
        else if release { delight = markPeak(releaseAge, 40, 270, 450, 740) }
        else { delight = 0 }

        pose.joy = lerpF(previousJoy, delight, blend) * (1 - settled)
        if !combo { loose = markEase(sinceCheer, 0, Self.settledMs) }
        else if lively { loose = looseBefore * (1 - blend) }
        else { loose = 0 }

        let quiet = (1 - max(pose.joy, max(stroke, settled))) * loose
        if lively { act.sample(mood, ms: ambient) }
        else { act.simple(mood, t: ambient.truncatingRemainder(dividingBy: period(mood))) }
        if act.starSeen { springs.nudge(45) }

        concern = quiet * act.concern
        pose.wonder = quiet * act.wonder
        pose.lids = max(quiet * act.blink, max(settled, max(pose.joy, hopPose.lids * 0.52 * lift)))
        pose.leanDeg = 3.4 * hand * stroke + quiet * act.turn + lift * hopPose.flick * 1.4 + springs.lean.x
        pose.sy = 1 + (hopPose.sy - 1) * lift - 0.048 * stroke + 0.018 * giggle + quiet * act.tall - 0.006 * concern
        pose.sx = (1 + (hopPose.sx - 1) * lift * 0.88) * (1 + 0.025 * stroke - 0.009 * giggle + quiet * act.wide)
        if lively {
            pose.sy = lumiClamp(pose.sy * (1 + springs.tall.x), 0.72, 1.24)
            pose.sx = lumiClamp(pose.sx * (1 + springs.wide.x), 0.82, 1.24)
        }
        faceX = quiet * act.faceX + 4.2 * hand * stroke
        pose.faceY = hopPose.faceY * lift + quiet * act.faceY + 1.9 * stroke - 1.4 * pose.joy - giggle
        pose.gazeX = quiet * act.gazeX
        eyeDx = LumiEyes.limitX(quiet * act.eyeX)
        eyeDy = LumiEyes.limitY(quiet * act.eyeY)
        pose.bend = hopPose.bend * lift * 0.52 + 1.65 * hand * stroke + press * 1.6 + quiet * act.bend
        pose.wickDy = hopPose.wickDy * lift * 0.47 + 2.5 * stroke - 1.6 * press + quiet * act.wick
        pose.flick = hopPose.flick * 0.43 * lift
        pose.round = lerpF(previousRound, hopPose.round * 0.85 * lift, blend)
        pose.drop = lerpF(previousDrop, hopPose.drop * 0.52 * lift, blend)
        pose.puff = 1 + (hopPose.puff - 1) * lift + 0.29 * stroke
        pose.cheeks = max(hopPose.cheeks * lift, max(0.47 * stroke, 0.24 * pose.joy))
        pose.bodyDy = lerpF(previousY, -hopPose.clearance * 0.38 * lift - pose.drop * pose.sy, blend)

        let flex = carry(10, lift > 0 ? markPeak(ms, 87, 240, 360, 530) : 0, 0, 1, blend)
        let headX = 81 * pose.sy * sinf(pose.leanDeg * .pi / 180)
        if lively && dt > 0 && !hat.coversWick {
            springs.trail(dt: dt, headX: headX, headY: pose.bodyDy - 81 * pose.sy)
        }
        pose.bend += springs.tuft.x * loose
        pose.wickDy += springs.tuft.y * loose
        let tip = (-81 + pose.wickDy - hat.liftAt(pose.sy)) * pose.sy
        if lively && dt > 0 {
            springs.carryStar(
                dt: dt,
                x: headX + springs.tuft.x * 0.6 * loose,
                height: -(tip + pose.bodyDy),
                cheer: combo,
                resting: tapAge >= 950 && !holding && act.restMs(mood, ms: ambient) > 0
            )
            turnStar(dt, quiet)
        }
        let swing = springs.swing * loose
        let hang = springs.lift * loose
        if combo {
            pose.starAngle = 174 + spin.x + swing + turn
            pose.starSize = 0.86 * lumiClamp(1 + pop.x * 0.16, 0.84, 1.32)
            pose.starX = (13 + pose.bend) * pose.sx - 3.326096
            let gap = max(4.2 - 7.5 * bounce.x, 1) + hang + quiet * act.starUp
            pose.starSize = min(pose.starSize, (top + pose.bodyDy + tip - gap) / 74)
            pose.starY = tip - gap - 37 * pose.starSize
            if lively {
                pose.starX += 37 * pose.starSize * (sinf((swing - 6) * .pi / 180) - sinf(-6 * .pi / 180)) + quiet * act.starSide
            }
            eyeSpin = sinf(ambient * 0.012) * 14
            sparkProgress = lumiClamp(ms / 580, 0, 1)
            spark = 0
        } else {
            let leaning = -6 + flex * 15 + quiet * act.starTurn + 3 * press + 3 * hand * stroke + swing
            pose.starAngle = leaning
            pose.starSize = 0.86 * (1 - 0.18 * flex + quiet * act.starGrow - 0.035 * stroke)
            let gap = 4.2 + 2.6 * flex + quiet * act.starUp + 1.8 * press + hang
            pose.starSize = min(pose.starSize, (top + pose.bodyDy + tip - gap) / 74)
            let radius = 37 * pose.starSize
            let aside = radius * sinf(leaning * .pi / 180)
            pose.starX = (13 + pose.bend) * pose.sx + (lively ? aside : aside * 0.7 - 1) + flex * 1.5 + quiet * act.starSide
            pose.starY = tip - radius - gap
            pose.starAngle += turn
            let age = release ? releaseAge - 50 : ms - 284
            sparkProgress = lumiClamp(age / 420, 0, 1)
            spark = markPeak(age, 0, 110, 190, 420) * (party ? 7 : 5.6)
        }
    }
}
