import Foundation

/** A subtitle file's timing as Vera found it: at [t] of the video the file is at `speed * (t + shift)` */
struct SubtitleTiming: Equatable {
    var speed = 1.0
    var shift = 0.0
    static let own = SubtitleTiming()

    /** mpv shows the file's place `(t - sub-delay) / sub-speed` (`mpv_shows_the_timing` in SubtitleSyncSpec.lean) */
    var mpvSpeed: Double { 1 / speed }
    /** [viewerMs]: what the viewer added with − and +, on top of Vera's */
    func mpvDelay(viewerMs: Int) -> Double { Double(viewerMs) / 1000 - shift }
}

/**
 * Subtitles that sync themselves, for one video (SubtitleSyncSpec.lean; how it works: tv/README.md). Android's player hears the
 * sound it has loaded; mpv keeps its own to itself, so here the sound is got once more ([SoundEars]), as little as is needed and
 * only while the video plays well: as Android does it while a TV plays.
 *
 * It says what should show; Playback has mpv show it. [look] once a second is all that drives it: when that stops, so does this,
 * and [close] ends what's on its way.
 */
@MainActor
final class SubtitleAutoSync {
    struct File: Equatable {
        /** Its address (its path, for a download's) */
        var id: String
        var lang: String
        /** Where it is on the phone */
        var path: String
    }

    /** The video, as it plays now */
    struct Moment: Sendable {
        var at: Double
        var length: Double
        /** It moves: not paused, and not waiting for the network */
        var plays: Bool
        /** The number of the sound that plays, of the video's own */
        var sound: Int?
        /** A connection that counts what's loaded. Never for a download */
        var counted = false
        /** Seconds the player has loaded ahead; nil: it's all on the phone */
        var ahead: Double?
    }

    /** What should show now */
    private(set) var file: String?
    private(set) var timing = SubtitleTiming.own
    /** Android's words for how it goes, and its name for them */
    private(set) var says = "OFF"
    private(set) var words = SubtitleAutoSync.offWords
    static let offWords = "Matches subtitles to the voices"
    private static let listening = ("LISTENING", "Listening to the voices…")
    private static let held = ("HELD", "You set the timing. Reset gives it back to Vera")

    /** Something above changed */
    var onChange: (() -> Void)?
    /** Once for each file that doesn't match, it seems */
    var onWrong: (() -> Void)?
    /** The app has no engine for it after all */
    private(set) var isHere = true

    private(set) var asked: File?
    private var others: [File] = []
    private var kept: String?
    private var toldOf: String?
    /** Counts what the viewer did, so an answer from before it is dropped */
    private var turn = 0
    private var closed = false
    private var waited = false
    private var movedAt = Date()
    private var stalls = 0
    private let settles: Double
    private let worker: Worker

    /**
     * [engine] and [ears] are asked for once, off the main thread. [spoken]: the language behind a subtitle's tag. [patience]: how
     * long it rests between two parts of the sound, against how long it should (a test has none). [settles]: seconds after a jump
     * or a read in which the video may wait for the network because of it
     */
    init(
        patience: Double = 1, settles: Double = 15, spoken: @escaping @Sendable (String) -> String,
        engine: @escaping @Sendable () -> (any SharedSync)?, ears: @escaping @Sendable () throws -> any SoundHearing
    ) {
        self.settles = settles
        worker = Worker(patience: patience, spoken: spoken, engine: engine, ears: ears)
        worker.answer = { [weak self] turn, asked, step in
            Task { @MainActor in self?.take(turn, asked, step) }
        }
        worker.missing = { [weak self] in
            Task { @MainActor in
                guard let self, !self.closed else { return }
                self.isHere = false
                self.onChange?()
            }
        }
    }

    deinit { worker.close() }

    // MARK: - What the viewer and the player do

    /**
     * The player was asked for a track (nil: no subtitles) and says a moment later that it's on. Until then its list is still of
     * before that, and says nothing (SubtitleSyncSpec.lean). Never for long: it may not be able to
     */
    struct Asked: Equatable {
        var id: Int?
        /** What was on before the stream was opened again */
        var back = false
        var until = Date().addingTimeInterval(3)
        /** [on]: the track its list says is on */
        func isOn(_ on: Int?, now: Date = Date()) -> Bool { on == id || now >= until }
    }

    /** What it means that [now] is on. [tapped] by the viewer; [asked] and [file]: what is synced */
    enum Report: Equatable { case picked, new, same }
    nonisolated static func report(_ now: String, tapped: String?, asked: String?, file: String?) -> Report {
        tapped == now ? .picked : now == asked || now == file ? .same : .new
    }

    /**
     * An addon's subtitle, or one next to the stream, is what the player was asked to show. [picked]: the viewer tapped it, so no
     * other takes its place. The same one again only says which [others] there are by now.
     */
    func show(_ new: File, picked: Bool, others: [File]) {
        guard !closed else { return }
        if picked { kept = new.id }
        let isNew = new.id != asked?.id
        guard isNew || picked || others != self.others else { return }
        asked = new
        self.others = others
        if isNew || picked {
            turn += 1
            toldOf = isNew ? nil : toldOf
            set(new.id, .own, Self.listening)
        }
        worker.show(turn, new, picked: picked || isNew && new.id == kept, others: others)
    }

    /** − or +: the timing is the viewer's from now on, and theirs comes on top */
    func press() {
        guard !closed, asked != nil else { return }
        turn += 1
        set(file, timing, Self.held)
        worker.tell(turn) { $0.press() }
        rest()
    }

    /** Reset */
    func again() {
        guard !closed, asked != nil else { return }
        turn += 1
        worker.tell(turn) { $0.again() }
    }

    /** The switch, off: the file as it is. On again starts with [show] */
    func off() {
        turn += 1
        asked = nil
        others = []
        toldOf = nil
        set(nil, .own, ("OFF", Self.offWords))
        worker.tell(turn) { $0.off() }
        rest()
    }

    /** Nothing it could sync shows: what it reads now isn't needed any more */
    func rest() { worker.rest() }

    /** The viewer jumped, or the stream was opened again: that the video waits then is nothing this does */
    func moved() { movedAt = Date() }

    /** Once a second */
    func look(_ now: Moment) {
        guard !closed, asked != nil else { return }
        worker.look(turn, now, busy: stalls >= Self.stallsAllowed)
    }

    /** The video waits for the network, or not any more. Twice while this read from it too, and the video gets it all */
    func waits(_ now: Bool) {
        defer { waited = now }
        guard now, !waited, Date().timeIntervalSince(movedAt) > settles, worker.readLately(settles) else { return }
        stalls += 1
    }

    /** For good. Nothing is left of it: no request, no second player, no file */
    func close() {
        closed = true
        onChange = nil
        onWrong = nil
        worker.close()
    }

    // MARK: - What it says

    private func set(_ file: String?, _ timing: SubtitleTiming, _ says: (String, String)) {
        guard file != self.file || timing != self.timing || says.0 != self.says || says.1 != words else { return }
        self.file = file
        self.timing = timing
        self.says = says.0
        words = says.1
        onChange?()
    }

    private func take(_ turn: Int, _ asked: String, _ step: SyncStep) {
        guard !closed, turn == self.turn, asked == self.asked?.id else { return }
        // (after a press nothing that was still on its way gets there: `onScreen` in SyncRules.kt)
        if step.held {
            set(file, timing, (step.says, step.words))
        } else {
            set(step.file, SubtitleTiming(speed: step.speed, shift: step.shift), (step.says, step.words))
        }
        if step.told, toldOf != step.file {
            toldOf = step.file
            onWrong?()
        }
    }

    private static let stallsAllowed = 2
}

/** What [SoundEars] does, for the tests to do without a player */
protocol SoundHearing: AnyObject, Sendable {
    func hear(from: Double, to: Double, length: Double, track: Int?, wanted: @Sendable () -> Bool) throws -> SoundEars.Heard
    func close()
}

extension SoundEars: SoundHearing {}

/** The part of [SubtitleAutoSync] that waits and works: the engine on [line], the sound on a thread of its own */
private final class Worker: @unchecked Sendable {
    /** (set before anything else is asked) */
    var answer: ((Int, String, SyncStep) -> Void)?
    var missing: (() -> Void)?

    private let patience: Double
    private let spoken: @Sendable (String) -> String
    private let makeEngine: @Sendable () -> (any SharedSync)?
    private let makeEars: @Sendable () throws -> any SoundHearing

    private let line = DispatchQueue(label: "vera.sync", qos: .utility)
    private let listening = DispatchQueue(label: "vera.sync.ears", qos: .utility)

    private let lock = NSLock()
    private var closed = false
    private var looking = false
    private var read = Date.distantPast
    /** From the network, now */
    private var reading = false
    /** What it hears now is still of use */
    private var wanted = false
    private var ears: (any SoundHearing)?

    // (on [line] only)
    private var engine: (any SharedSync)?
    private var tried = false
    private var turn = 0
    private var asked: String?
    private var paths: [String: String] = [:]
    private var sound: Int?
    private var hears = false
    private var broken = 0
    private var rests = Date.distantPast
    /** This sound can't be heard */
    private var deaf = false

    init(
        patience: Double, spoken: @escaping @Sendable (String) -> String,
        engine: @escaping @Sendable () -> (any SharedSync)?, ears: @escaping @Sendable () throws -> any SoundHearing
    ) {
        self.patience = patience
        self.spoken = spoken
        makeEngine = engine
        makeEars = ears
    }

    private var isClosed: Bool { lock.withLock { closed } }

    func close() {
        let ears = lock.withLock {
            closed = true
            defer { self.ears = nil }
            return self.ears
        }
        ears?.close()
        line.async { self.engine = nil }
    }

    /** Something is read from the network, or was in the last [seconds] */
    func readLately(_ seconds: Double) -> Bool { lock.withLock { reading || Date().timeIntervalSince(read) < seconds } }

    /** Ends what it hears now; the next look may start anew */
    func rest() { line.async { self.lock.withLock { self.wanted = false } } }

    private func started() -> (any SharedSync)? {
        if !tried, !isClosed {
            tried = true
            engine = makeEngine()
            if engine == nil { missing?() }
        }
        return isClosed ? nil : engine
    }

    func tell(_ turn: Int, _ what: @escaping @Sendable (any SharedSync) -> Void) {
        line.async {
            self.turn = turn
            if let engine = self.started() { what(engine) }
        }
    }

    func show(_ turn: Int, _ file: SubtitleAutoSync.File, picked: Bool, others: [SubtitleAutoSync.File]) {
        line.async {
            self.turn = turn
            self.asked = file.id
            for one in others + [file] { self.paths[one.id] = one.path }
            guard let engine = self.started() else { return }
            let args = SyncShow(
                file: file.id, picked: picked, lang: file.lang, spoken: self.spoken(file.lang),
                others: others.map { .init(file: $0.id, lang: $0.lang, spoken: self.spoken($0.lang)) }
            )
            guard let data = try? JSONEncoder().encode(args) else { return }
            engine.show(String(decoding: data, as: UTF8.self))
        }
    }

    func look(_ turn: Int, _ now: SubtitleAutoSync.Moment, busy: Bool) {
        // (a look at the timing can take longer than a second on an old phone: one at a time)
        let goes = lock.withLock {
            defer { looking = true }
            return !looking && !closed
        }
        guard goes else { return }
        line.async {
            defer { self.lock.withLock { self.looking = false } }
            guard let engine = self.started() else { return }
            self.step(engine, now, busy: busy)
        }
    }

    private func step(_ engine: any SharedSync, _ now: SubtitleAutoSync.Moment, busy: Bool) {
        for id in engine.wanted() {
            engine.fetched(id, paths[id].flatMap { FileManager.default.contents(atPath: $0) })
        }
        if let sound = now.sound, sound != self.sound {
            // (what was heard so far still says where the lines go)
            if self.sound != nil { engine.afresh() }
            self.sound = sound
            broken = 0
            deaf = false
        }
        let why = deaf ? nil : now.counted ? "COUNTED" : busy ? "BUSY" : nil
        guard let text = engine.step(now: now.at, deaf: deaf, why: why), let asked,
              let step = try? JSONDecoder().decode(SyncStep.self, from: Data(text.utf8)) else { return }
        answer?(turn, asked, step)
        // (what costs the viewer something, or can't be of use any more, isn't read to its end either)
        if why != nil || step.held || step.told { lock.withLock { wanted = false } }
        guard now.plays, !deaf, why == nil, !step.held, !step.told, !hears, Date() >= rests else { return }
        // (the video comes first: it has some loaded, or all that's left)
        if let ahead = now.ahead, ahead < min(Self.ahead, now.length - now.at - 2) { return }
        let pieces = Int((now.length / Self.piece).rounded(.down))
        guard let next = engine.next(now: now.at, pieces: pieces, most: Self.most) else { return }
        hear(next, now)
    }

    private func hear(_ pieces: Range<Int>, _ now: SubtitleAutoSync.Moment) {
        hears = true
        let began = Date()
        let sound = sound
        // (a little before, for the listener to get used to the voices, and a little after, or the last piece isn't whole)
        let from = max(0, Double(pieces.lowerBound) * Self.piece - 2)
        let to = Double(pieces.upperBound) * Self.piece + 0.3
        lock.withLock {
            wanted = true
            reading = now.ahead != nil
        }
        listening.async {
            let heard = Result {
                try self.mine().hear(from: from, to: to, length: now.length, track: sound) { self.lock.withLock { self.wanted } }
            }
            self.lock.withLock {
                if self.reading { self.read = Date() }
                self.reading = false
            }
            self.line.async {
                self.hears = false
                guard let engine = self.started() else { return }
                self.took(engine, pieces, heard, sound, began)
            }
        }
    }

    private func mine() throws -> any SoundHearing {
        if let ears = lock.withLock({ ears }) { return ears }
        let made = try makeEars()
        let late = lock.withLock {
            if !closed { ears = made }
            return closed
        }
        if late {
            made.close()
            throw SoundTrouble.stopped
        }
        return made
    }

    private func took(_ engine: any SharedSync, _ pieces: Range<Int>, _ heard: Result<SoundEars.Heard, Error>, _ sound: Int?, _ began: Date) {
        // (another sound was chosen meanwhile: this one is still of the same video, but nothing more is got of it)
        switch heard {
        case .success(let heard):
            engine.hear(pieces, from: heard.from, rate: SoundEars.rate, samples: heard.samples)
            broken = 0
            // (twice as fast as it plays is enough)
            rests = began.addingTimeInterval(Double(pieces.count) * Self.piece / 2 * patience)
        case .failure(let error):
            guard sound == self.sound else { return }
            switch error as? SoundTrouble {
            case .stopped: break
            case .never(let why):
                print("[dx.bi] subtitles can't sync themselves: \(why)")
                deaf = true
            default:
                broken += 1
                print("[dx.bi] the sound can't be read (\(broken))")
                if broken >= Self.brokenAllowed { deaf = true }
                rests = Date().addingTimeInterval(Self.pause * patience)
            }
        }
    }

    private static let piece = 5.0
    /** Pieces in one go: each go costs a jump and two seconds more */
    private static let most = 4
    private static let ahead = 10.0
    private static let brokenAllowed = 3
    private static let pause = 10.0
}
