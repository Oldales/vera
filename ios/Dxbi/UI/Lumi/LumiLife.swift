import Foundation

/** Shared calm-mode beam factor referenced by loading stages. */
enum LumiSpec {
    static let calmBeamFactor: Float = 0.75
}

/** Visual mood states shared across Lumi empty, loading, error, party, and welcome slots. */
enum LumiMood: CaseIterable, Hashable, Sendable {
    case idle, welcome, empty, loading, error, party, kids
}

/** Interactive reactions for the full-screen Lumi pre-video stage (cycles Happy -> Irritated -> Sad -> Happy). */
enum LumiStageReaction: CaseIterable, Hashable, Sendable {
    case awe, happy, irritated, sad
}

/** What the stage should pass on as a haptic buzz, with the next frame. */
enum LumiBuzz: Equatable, Sendable {
    case none, press, tick, hold
}

/** The guide's Giggle, Startled and Sleepy (0..1), for whichever face is being drawn. */
final class LumiPlayFace {
    var giggle: Float = 0
    var laugh: Float = 0
    var startled: Float = 0
    var sleepy: Float = 0
    var yawn: Float = 0
}

/**
 * Happy (the guide's Delight), Irritated and Sad from sheet 05 of the character guide, shared by every look.
 * Mirrors `LumiMoodFace.kt` and `vera/proofs/LumiMoodSpec.lean`.
 */
final class LumiMoodFace {
    final class Part {
        private let enterMs: Float
        private let releaseMs: Float

        private(set) var eye: Float = 0
        private(set) var lift: Float = 0
        private(set) var mouth: Float = 0

        private var on = false
        private weak var next: Part?
        private var ms: Float = 0
        private var fromEye: Float = 0
        private var fromLift: Float = 0
        private var fromMouth: Float = 0

        init(enterMs: Float, releaseMs: Float) {
            self.enterMs = enterMs
            self.releaseMs = releaseMs
        }

        func step(active: Bool, dtMs: Float, to: Part? = nil) {
            if active != on || to !== next {
                on = active
                next = to
                ms = 0
                fromEye = eye
                fromLift = lift
                fromMouth = mouth
            }
            ms = min(ms + dtMs, 1000)
            eye = ease(fromEye, 0, to)
            lift = ease(fromLift, LumiMoodFace.liftLag, to)
            mouth = ease(fromMouth, LumiMoodFace.mouthLag, to)
        }

        private func ease(_ from: Float, _ lag: Float, _ to: Part?) -> Float {
            if on { return lerpF(from, 1, arrival(lag)) }
            if let to { return from * (1 - to.arrival(lag)) }
            return from * (1 - smoothstep(ms / releaseMs))
        }

        private func arrival(_ lag: Float) -> Float {
            smoothstep((ms / enterMs - lag) / (1 - lag))
        }

        func set(_ active: Bool) {
            on = active
            next = nil
            ms = 1000
            eye = active ? 1 : 0
            lift = eye
            mouth = eye
            fromEye = eye
            fromLift = eye
            fromMouth = eye
        }
    }

    let happy = Part(enterMs: 185, releaseMs: 265)
    let irritated = Part(enterMs: 145, releaseMs: 280)
    let sad = Part(enterMs: 355, releaseMs: 390)

    var rest: Float { lumiClamp(1 - irritated.eye - sad.eye, 0, 1) }
    var height: Float { lumiClamp(1 - irritated.lift - sad.lift, 0, 1) }
    var drop: Float { irritated.lift + 4 * sad.lift }

    func step(_ reaction: LumiStageReaction, dt: Float) {
        let to: Part? = switch reaction {
        case .happy: happy
        case .irritated: irritated
        case .sad: sad
        case .awe: nil
        }
        to?.step(active: true, dtMs: dt * 1000)
        if to !== happy { happy.step(active: false, dtMs: dt * 1000, to: to) }
        if to !== irritated { irritated.step(active: false, dtMs: dt * 1000, to: to) }
        if to !== sad { sad.step(active: false, dtMs: dt * 1000, to: to) }
    }

    func set(_ reaction: LumiStageReaction) {
        happy.set(reaction == .happy)
        irritated.set(reaction == .irritated)
        sad.set(reaction == .sad)
    }

    static let liftLag: Float = 0.12
    static let mouthLag: Float = 0.28

    /** Half width, inner handle, start, first handle, second handle, end, stroke: the same order as the smiles. */
    static let irritatedMouth: [Float] = [5.3, 2, 8, 8.6, 8.6, 8, 4.25]
    static let sadMouth: [Float] = [7, 3, 11, 4.5, 4.5, 11, 4.25]
    static let giggleMouth: [Float] = [5.5, 3, 6, 10, 10, 6, 7.15]
}

// MARK: - LumiLife (travelling blow, loose tuft, leading eyes)

private func lifeEase(_ t: Float, _ a: Float, _ b: Float) -> Float { smoothstep((t - a) / (b - a)) }
private func lifePeak(_ t: Float, _ a: Float, _ b: Float, _ c: Float, _ d: Float) -> Float {
    lifeEase(t, a, b) * (1 - lifeEase(t, c, d))
}

/** The star comes down on Peek's and Spiral's Lumi, nearly as heavily as on Flare's: tuft, body, face, then cheeks. */
final class LumiCatch {
    private(set) var sx: Float = 0
    private(set) var sy: Float = 0
    private(set) var wick: Float = 0
    private(set) var tilt: Float = 0
    private(set) var face: Float = 0
    private(set) var cheeks: Float = 0
    private(set) var shut: Float = 0
    private(set) var hop: Float = 0

    func sample(_ s: Float, size: LumiBodySize, open: Float = 0.16) {
        let hit = lifePeak(s, 0.012, 0.095, 0.115, 0.29)
        let back = lifePeak(s, 0.15, 0.30, 0.32, 0.57)
        let second = lifePeak(s, 0.42, 0.495, 0.51, 0.70)
        let give = (1 - 0.009 * (size.firmness - 50)) / 1.135
        sx = (0.095 * hit - 0.032 * back + 0.024 * second) * give
        sy = (-0.122 * hit + 0.044 * back - 0.030 * second) * give
        wick = 5.4 * lifePeak(s, 0, 0.045, 0.06, 0.20) - 1.6 * back + 1.7 * second
        tilt = 2.6 * lifePeak(s, 0.02, 0.15, 0.17, 0.42) - 1.1 * lifePeak(s, 0.34, 0.50, 0.53, 0.82)
        face = 3.2 * lifePeak(s, 0.045, 0.145, 0.165, 0.38) - 0.5 * back
        cheeks = 0.46 * lifePeak(s, 0.07, 0.19, 0.22, 0.48)
        shut = lifePeak(s, -0.045, 0.02, open, open + 0.13)
        let up = lumiClamp((s - 0.11) / 0.33, 0, 1)
        hop = 7.5 * 4 * up * (1 - up)
    }
}

/** The loose tuft. It trails the head, swings past it and settles, and the star rides on it. */
final class LumiTuft {
    static let side: Float = 8
    static let down: Float = 5.5
    private static let k: Float = 150
    private static let drag: Float = 2 * 0.24 * sqrtf(k)
    private static let stepS: Float = 1 / 90
    private static let gapS: Float = 0.25

    private(set) var x: Float = 0
    private(set) var y: Float = 0

    private var clock: Float = .nan
    private var headX: Float = 0
    private var headY: Float = 0
    private var speedX: Float = 0
    private var speedY: Float = 0
    private var bendX: Float = 0
    private var bendY: Float = 0
    private var bendVX: Float = 0
    private var bendVY: Float = 0

    func follow(now: Float, cx: Float, cy: Float, loose: Float) {
        let passed = now - clock
        if clock.isNaN || passed < 0 || passed > Self.gapS {
            headX = cx
            headY = cy
            speedX = 0
            speedY = 0
            clock = now
            if passed > Self.gapS { settle() }
            return
        }
        if passed == 0 { return }
        clock = now
        let toX = (cx - headX) / passed
        let toY = (cy - headY) / passed
        headX = cx
        headY = cy
        let steps = Int(passed / Self.stepS) + 1
        let dt = passed / Float(steps)
        let follow = 1 - expf(-dt * 45)
        for _ in 0..<steps {
            let vx = lerpF(speedX, toX, follow)
            let vy = lerpF(speedY, toY, follow)
            bendVX += -0.95 * loose * (vx - speedX) - (Self.k * bendX + Self.drag * bendVX) * dt
            bendVY += -0.38 * loose * (vy - speedY) - (Self.k * bendY + 1.3 * Self.drag * bendVY) * dt
            bendX += bendVX * dt
            bendY += bendVY * dt
            speedX = vx
            speedY = vy
        }
        x = Self.side * tanhf(bendX / Self.side)
        y = Self.down * tanhf(bendY / Self.down) + 0.10 * abs(x)
    }

    var still: Bool {
        abs(bendX) < 0.25 && abs(bendY) < 0.25 && abs(bendVX) < 3 && abs(bendVY) < 3
    }

    private func settle() {
        x = 0; y = 0
        bendX = 0; bendY = 0
        bendVX = 0; bendVY = 0
    }

    func reset() {
        settle()
        clock = .nan
    }
}

/** Where the eyes sit inside the face. They are ahead of it on the way, a little further out once there, and dart. */
final class LumiEyes {
    static let reachX: Float = 3.8
    static let reachY: Float = 3

    static func limitX(_ x: Float) -> Float { reachX * tanhf(x / reachX) }
    static func limitY(_ y: Float) -> Float { reachY * tanhf(y / reachY) }

    private(set) var dartX: Float = 0
    private(set) var dartY: Float = 0
    private var toX: Float = 0
    private var toY: Float = 0
    private var wait: Float = 0.5

    func step(_ dt: Float) -> Bool {
        let snap = 1 - expf(-dt * 60)
        dartX = lerpF(dartX, toX, snap)
        dartY = lerpF(dartY, toY, snap)
        wait -= dt
        return wait <= 0
    }

    func aim(_ a: Float, _ b: Float, _ c: Float) {
        toX = 2.2 * a - 1.1
        toY = b - 0.5
        wait = 0.45 + 1.05 * c
    }

    func reset() {
        dartX = 0; dartY = 0
        toX = 0; toY = 0
        wait = 0.5
    }
}

final class LumiSpring {
    private let stiffness: Float
    private let drag: Float
    var x: Float = 0
    var v: Float = 0

    init(_ stiffness: Float, _ damping: Float) {
        self.stiffness = stiffness
        self.drag = 2 * damping * sqrtf(stiffness)
    }

    func step(_ dt: Float, to: Float = 0) {
        v -= (stiffness * (x - to) + drag * v) * dt
        x += v * dt
    }

    func near(_ size: Float) -> Bool {
        abs(x) < size && abs(v) < size * sqrtf(stiffness)
    }

    func rest() {
        x = 0
        v = 0
    }
}

// MARK: - LumiStagePlay (star toss, petting, nap, goodbye)

/** The star on its tuft. It leans when the tuft moves, and a tap throws it up for one full turn. */
final class LumiStar {
    static let top: Float = 78
    private static let gravity: Float = 1500
    private static let far: Float = 10_000
    private static let cheerDropS: Float = 0.12
    private static let gaspS: Float = 0.07
    private static let baseReach: Float = 34
    private static let flyingReach: Float = 48

    private(set) var swing: Float = 0
    private(set) var lift: Float = 0
    private(set) var side: Float = 0
    private(set) var spin: Float = 0

    private var swingV: Float = 0
    private var liftV: Float = 0
    private var turn: Float = 1
    private var turnLeft: Float = 0
    private var sideFrom: Float = 0
    private var sideTo: Float = 0
    private var air: Float = 0
    private var flying = false
    private var sinceCatch: Float = LumiStar.far
    private var tuftX: Float = .nan
    private var tuftV: Float = 0
    private var tuftH: Float = 0

    var thrown: Bool { flying }
    private(set) var caught = false
    var reach: Float { thrown ? Self.flyingReach : Self.baseReach }
    private(set) var gasp: Float = 0
    private(set) var cheer: Float = 0

    @discardableResult
    func tap(_ away: Float) -> Bool {
        if lift > Self.top { return false }
        liftV = max(liftV, 0) * 0.25 + (lift > 4 ? 330 : 420)
        turn = away < 0 ? 1 : -1
        turnLeft = 360 - lumiMod(turn * spin, 360)
        if turnLeft < 180 { turnLeft += 360 }
        air = 0
        flying = true
        sideFrom = side
        sideTo = 7 * turn
        return true
    }

    func nudge(_ push: Float = 70) {
        swingV += push
    }

    @discardableResult
    func step(dt: Float, x: Float, h: Float, seated: Bool) -> Float {
        if tuftX.isNaN {
            tuftX = x
            tuftH = h
        }
        caught = false
        let vx = (x - tuftX) / dt
        let vh = (h - tuftH) / dt
        tuftX = x
        tuftH = h
        swingV += -2.5 * (vx - tuftV) - (74 * swing + 2 * 0.17 * 8.6 * swingV) * dt
        tuftV = vx
        swing = lumiClamp(swing + swingV * dt, -30, 30)
        sinceCatch = min(sinceCatch + dt * 1000, Self.far)
        cheer = max(thrown ? 0 : lifePeak(sinceCatch, 40, 225, 560, 825), cheer - dt / Self.cheerDropS)
        let keep = expf(-dt * 16)
        if !seated {
            land()
            lift = lift < 0.05 ? 0 : lift * keep
            liftV = 0
            spin *= keep
            side *= keep
            gasp = moveToward(gasp, 0, dt / Self.gaspS)
            return 0
        }
        gasp = moveToward(gasp, thrown ? lumiClamp(lift / 14, 0, 1) : 0, dt / Self.gaspS)
        if thrown {
            let left = max(dt, (liftV + sqrtf(liftV * liftV + 2 * Self.gravity * lift)) / Self.gravity)
            let now = turnLeft * dt / left
            spin += turn * now
            turnLeft -= now
            air += dt
            let p = lumiClamp(air / (air + left - dt), 0, 1)
            side = lerpF(sideFrom, 0, smoothstep(p)) + sideTo * sinf(Float.pi * p)
        } else {
            spin *= keep
            side *= keep
        }
        let before = lift
        var landed: Float = 0
        liftV -= Self.gravity * dt
        lift += (liftV - vh) * dt
        if lift <= 0 {
            let impact = vh - liftV
            lift = 0
            liftV = lumiClamp(vh, 0, 170)
            if before > 0 && impact > 70 {
                landed = min(impact / 330, 1)
                liftV += impact * 0.24
            }
            if before > 0 && thrown {
                land()
                sinceCatch = 0
                caught = true
            }
        }
        return landed
    }

    private func land() {
        guard thrown else { return }
        flying = false
        spin = spin.truncatingRemainder(dividingBy: 360)
        if abs(spin) > 180 {
            spin -= 360 * (spin > 0 ? 1 : -1)
        }
    }

    func reset() {
        toStart()
        cheer = 0
        gasp = 0
    }

    func toStart() {
        swing = 0; lift = 0; side = 0; spin = 0
        swingV = 0; liftV = 0
        flying = false
        sinceCatch = Self.far
        tuftX = .nan
        tuftV = 0
    }
}

/** Petting, on Little Lumi's times, and the guide's Giggle for quick strokes. */
final class LumiPetting {
    private static let far: Float = 100_000

    private(set) var on = false
    private(set) var hand: Float = 0
    private(set) var stroke: Float = 0
    private(set) var settled: Float = 0
    private(set) var giggle: Float = 0
    private(set) var laugh: Float = 0
    private(set) var cheer: Float = 0

    private var finger: Float = 0
    private var held: Float = 0
    private var since: Float = LumiPetting.far
    private var rewarded = false
    private var way: Float = 0
    private var clock: Float = 0
    private var turned: Float = -LumiPetting.far
    private var turnedBefore: Float = -LumiPetting.far
    private var laughing: Float = -1

    func start(_ nx: Float) {
        on = true
        held = 0
        rewarded = false
        hand = nx
        finger = nx
        way = 0
        turned = -Self.far
        turnedBefore = -Self.far
    }

    func move(_ nx: Float) -> Bool {
        let d = nx - finger
        if abs(d) <= 0.05 { return false }
        finger = nx
        let dir: Float = d > 0 ? 1 : -1
        if dir == way { return false }
        way = dir
        let tickles = laughing < 0 && clock - turnedBefore < 1300
        turnedBefore = turned
        turned = clock
        if tickles { laughing = 0 }
        return tickles
    }

    func end(reward: Bool) {
        guard on else { return }
        on = false
        since = 0
        rewarded = reward
    }

    func step(_ dt: Float) {
        let ms = dt * 1000
        clock += ms
        if on {
            held += ms
            hand = lerpF(hand, finger, 1 - expf(-dt * 15))
        } else {
            since = min(since + ms, Self.far)
        }
        cheer = max((!on && rewarded) ? lifePeak(since, 40, 270, 450, 740) : 0, cheer - dt / 0.12)
        stroke = lifeEase(held, 0, 340) * (on ? 1 : 1 - lifeEase(since, 0, 310))
        if laughing >= 0 {
            let before = laughing
            laughing += ms
            if before <= 630 && laughing > 630 && on && clock - turned < 550 { laughing -= 420 }
            if laughing > 875 { laughing = -1 }
        }
        giggle = laughing < 0 ? 0 : lifeEase(laughing, 0, 210) * (1 - lifeEase(laughing, 630, 875))
        let beat = sinf(2 * Float.pi * lumiClamp((laughing - 210) / 420, 0, 1))
        laugh = giggle * beat * beat
        settled = lifeEase(held, 70, 380) * (on ? 1 : 1 - lifeEase(since, 15, 270)) * (1 - giggle)
    }

    func reset() {
        on = false
        held = 0
        since = Self.far
        rewarded = false
        cheer = 0
        laughing = -1
        stroke = 0
        settled = 0
        giggle = 0
        laugh = 0
        hand = 0
    }
}

/** A long quiet wait: two glances up at the star, a yawn, heavy lids, then a doze. Any touch wakes Lumi. */
final class LumiNap {
    static let glanceAt: Float = 3400
    static let yawnAt: Float = 10_500
    static let dozeAt: Float = 15_500
    private static let far: Float = 10_000

    private var quietMs: Float = 0
    private var nextGlance: Float = LumiNap.glanceAt
    private var glanced: Float = LumiNap.far
    private var woken: Float = LumiNap.far

    private(set) var sleepy: Float = 0
    private(set) var yawn: Float = 0
    private(set) var doze: Float = 0
    private(set) var look: Float = 0

    var glancing: Bool { glanced < 1500 }
    var asleep: Bool { sleepy > 0.25 || doze > 0.1 }
    var startled: Float { lifePeak(woken, 0, 105, 320, 690) }

    func disturb() -> Bool {
        let woke = asleep
        quietMs = 0
        nextGlance = Self.glanceAt
        glanced = Self.far
        if woke { woken = 0 }
        return woke
    }

    func glance() { glanced = 0 }

    func step(dt: Float, quiet: Bool) -> Bool {
        let ms = dt * 1000
        glanced = min(glanced + ms, Self.far)
        woken = min(woken + ms, Self.far)
        quietMs = quiet ? quietMs + ms : 0
        let drowse = lifeEase(quietMs, Self.dozeAt - 1700, Self.dozeAt - 1180)
        let out = ms / 120
        sleepy = max(lifePeak(quietMs, Self.yawnAt, Self.yawnAt + 520, Self.yawnAt + 1500, Self.yawnAt + 1980), max(0.86 * drowse, sleepy - out))
        yawn = max(lifeEase(quietMs, Self.yawnAt + 291, Self.yawnAt + 520) * (1 - lifeEase(quietMs, Self.yawnAt + 1500, Self.yawnAt + 1980)), yawn - out)
        doze = max(lifeEase(quietMs, Self.dozeAt, Self.dozeAt + 440), doze - out)
        look = max(lifePeak(glanced, 0, 240, 1100, 1500), look - out)
        if !quiet || quietMs < nextGlance || quietMs > Self.yawnAt - 1300 { return false }
        glanced = 0
        nextGlance += 4600
        return true
    }

    func reset() {
        _ = disturb()
        woken = Self.far
        sleepy = 0; yawn = 0; doze = 0; look = 0
    }
}

/** Lumi ducks out as the video starts: a glad little pop, then down and off the screen. */
enum LumiGoodbye {
    static let ms: Float = 180
    static func joy(_ ms: Float) -> Float { smoothstep(ms / 70) }
    static func pop(_ ms: Float) -> Float { smoothstep(ms / 62) * (1 - smoothstep((ms - 62) / 70)) }
    static func duck(_ ms: Float) -> Float {
        let p = lumiClamp((ms - 58) / (Self.ms - 58), 0, 1)
        return p * p
    }
}
