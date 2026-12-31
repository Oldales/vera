import XCTest
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import Dxbi

/**
 * Subtitles that sync themselves in the iPhone's player: what it asks of the listener and of mpv, and how it reads the sound
 * (SubtitleAutoSync.swift, SoundEars.swift, SoundBytes.swift; the rules: vera/proofs/SubtitleSyncSpec.lean). The listener itself is
 * Android's, with Android's tests.
 */
final class SubtitleAutoSyncTests: XCTestCase {

    // MARK: - mpv's own numbers

    /** `mpv_shows_the_timing`: mpv shows the file's place (t - sub-delay) / sub-speed */
    func testMpvShowsTheTiming() {
        for timing in [SubtitleTiming.own, SubtitleTiming(speed: 1, shift: 3.2), SubtitleTiming(speed: 25025.0 / 24000, shift: -4), SubtitleTiming(speed: 24000.0 / 25025, shift: 12.5)] {
            for t in [0.0, 61.25, 5400] {
                let shown = (t - timing.mpvDelay(viewerMs: 0)) / timing.mpvSpeed
                XCTAssertEqual(shown, timing.speed * (t + timing.shift), accuracy: 0.0005)
                // + makes every line come later, by just that much of the video
                let later = (t + 0.25 - timing.mpvDelay(viewerMs: 250)) / timing.mpvSpeed
                XCTAssertEqual(later, shown, accuracy: 0.0005)
            }
        }
        XCTAssertEqual(SubtitleTiming.own.mpvDelay(viewerMs: 0), 0)
        XCTAssertEqual(SubtitleTiming.own.mpvSpeed, 1)
    }

    func testTheSwitchIsTheViewersOwn() throws {
        let name = "vera.tests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let one = PlayerControlsModel.Prefs(viewer: "one", title: "a", defaults: defaults)
        XCTAssertTrue(one.autoSync, "on until it's switched off")
        one.autoSync = false
        XCTAssertFalse(PlayerControlsModel.Prefs(viewer: "one", title: "b", defaults: defaults).autoSync, "for every title")
        XCTAssertTrue(PlayerControlsModel.Prefs(viewer: "two", title: "a", defaults: defaults).autoSync)
    }

    // MARK: - What shows

    /** Says what it's told to, and keeps what it was asked */
    private final class FakeSync: SharedSync, @unchecked Sendable {
        private let lock = NSLock()
        private var calls: [String] = []
        private var says: SyncStep?
        private var pieces: Range<Int>? = 0..<4
        private var want: [String] = []

        var asked: [String] { lock.withLock { calls } }
        func say(_ step: SyncStep?) { lock.withLock { says = step } }
        func ask(for files: [String]) { lock.withLock { want = files } }
        private func note(_ text: String) { lock.withLock { calls.append(text) } }

        func show(_ args: String) {
            let o = Json.decode(args) as? JSON ?? [:]
            note("show \(o.string("file")) picked:\(o.bool("picked")) \(o.string("spoken")) others:\(o.objects("others").map { $0.string("file") + "/" + $0.string("spoken") })")
        }
        func off() { note("off") }
        func press() { note("press") }
        func again() { note("again") }
        func wanted() -> [String] { lock.withLock { defer { want = [] }; return want } }
        func fetched(_ file: String, _ text: Data?) { note("fetched \(file) \(text.map { String(decoding: $0, as: UTF8.self) } ?? "nothing")") }
        func next(now: Double, pieces: Int, most: Int) -> Range<Int>? {
            note("next of \(pieces)")
            return lock.withLock { defer { self.pieces = nil }; return self.pieces }
        }
        func more(_ next: Range<Int>) { lock.withLock { pieces = next } }
        func hear(_ pieces: Range<Int>, from: Double, rate: Int, samples: Data) { note("hear \(pieces) from \(from) \(samples.count)") }
        func afresh() { note("afresh") }
        func step(now: Double, deaf: Bool, why: String?) -> String? {
            note("step deaf:\(deaf) \(why ?? "-")")
            return lock.withLock { says }.map { s in
                Json.encode(["file": s.file, "speed": s.speed, "shift": s.shift, "held": s.held, "told": s.told, "says": s.says, "words": s.words] as JSON)
            }
        }
    }

    private final class FakeEars: SoundHearing, @unchecked Sendable {
        private let lock = NSLock()
        private var parts: [String] = []
        private var shut = false
        var trouble: SoundTrouble?
        var asked: [String] { lock.withLock { parts } }
        var isClosed: Bool { lock.withLock { shut } }
        /** It takes until nobody wants it any more */
        var takesLong = false
        private var ended = 0
        var stopped: Int { lock.withLock { ended } }
        func hear(from: Double, to: Double, length: Double, track: Int?, wanted: @Sendable () -> Bool) throws -> SoundEars.Heard {
            lock.withLock { parts.append("\(from)-\(to) of \(length) sound \(track ?? 0)") }
            if takesLong {
                while wanted(), !isClosed { Thread.sleep(forTimeInterval: 0.005) }
                lock.withLock { ended += 1 }
                throw SoundTrouble.stopped
            }
            if let trouble { throw trouble }
            return .init(from: from, samples: Data(count: 100))
        }
        func close() { lock.withLock { shut = true } }
    }

    private func step(_ file: String, shift: Double = 0, speed: Double = 1, held: Bool = false, told: Bool = false, says: String = "FITS") -> SyncStep {
        SyncStep(file: file, speed: speed, shift: shift, held: held, told: told, says: says, words: "words \(says)")
    }

    private func file(_ id: String, _ lang: String = "eng") -> SubtitleAutoSync.File { .init(id: id, lang: lang, path: "/nowhere/\(id)") }

    @MainActor
    private func made(_ engine: FakeSync, _ ears: FakeEars) -> SubtitleAutoSync {
        SubtitleAutoSync(patience: 0, spoken: { String($0.prefix(2)) }, engine: { engine }, ears: { ears })
    }

    private let playing = SubtitleAutoSync.Moment(at: 61, length: 600, plays: true, sound: 1, ahead: 30)

    /** Looks once a second would, only faster, until [done] */
    @MainActor
    private func look(_ sync: SubtitleAutoSync, _ now: SubtitleAutoSync.Moment, until done: () -> Bool, file: StaticString = #filePath, line: UInt = #line) async {
        for _ in 0..<300 {
            sync.look(now)
            try? await Task.sleep(nanoseconds: 10_000_000)
            if done() { return }
        }
        XCTFail("it never came", file: file, line: line)
    }

    /** Long enough for anything on its way to get there */
    @MainActor
    private func aWhile(_ sync: SubtitleAutoSync, _ now: SubtitleAutoSync.Moment) async {
        for _ in 0..<15 {
            sync.look(now)
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
    }

    @MainActor
    func testItShowsWhatTheListenerFinds() async {
        let engine = FakeSync(), ears = FakeEars()
        let sync = made(engine, ears)
        var changes = 0, wrongs = 0
        sync.onChange = { changes += 1 }
        sync.onWrong = { wrongs += 1 }
        XCTAssertEqual(sync.words, "Matches subtitles to the voices")
        sync.show(file("a"), picked: false, others: [file("b"), file("c", "fre")])
        XCTAssertEqual(sync.file, "a")
        XCTAssertEqual(sync.words, "Listening to the voices…")
        engine.say(step("a", shift: 3.2))
        await look(sync, playing) { sync.timing.shift == 3.2 }
        XCTAssertEqual(engine.asked.first, #"show a picked:false en others:["b/en", "c/fr"]"#)
        // the same again changes nothing, and isn't told twice
        let before = changes
        sync.show(file("a"), picked: false, others: [file("b"), file("c", "fre")])
        await aWhile(sync, playing)
        XCTAssertEqual(changes, before)
        XCTAssertEqual(engine.asked.filter { $0.hasPrefix("show") }.count, 1)
        // a file that fits better
        engine.say(step("b", shift: -1, speed: 1.04, says: "SWITCHED"))
        await look(sync, playing) { sync.file == "b" }
        XCTAssertEqual(sync.timing, SubtitleTiming(speed: 1.04, shift: -1))
        XCTAssertEqual(sync.asked?.id, "a")
        // one that doesn't match: said once
        engine.say(step("b", told: true, says: "WRONG"))
        await look(sync, playing) { wrongs > 0 }
        await aWhile(sync, playing)
        XCTAssertEqual(wrongs, 1)
        sync.close()
    }

    /** − or +: what was found until then stays under it, and nothing that comes in later gets there. Reset gives it back */
    @MainActor
    func testTheViewersTimingStaysUntilReset() async {
        let engine = FakeSync()
        let sync = made(engine, FakeEars())
        sync.show(file("a"), picked: false, others: [])
        engine.say(step("a", shift: 2))
        await look(sync, playing) { sync.timing.shift == 2 }
        sync.press()
        XCTAssertEqual(sync.says, "HELD", "at once")
        engine.say(step("b", shift: 9, held: true, says: "HELD"))
        await aWhile(sync, playing)
        XCTAssertEqual(sync.timing.shift, 2)
        XCTAssertEqual(sync.file, "a")
        sync.again()
        engine.say(step("a", shift: 9))
        await look(sync, playing) { sync.timing.shift == 9 }
        XCTAssertEqual(engine.asked.filter { ["press", "again"].contains($0) }, ["press", "again"])
        sync.off()
        XCTAssertNil(sync.file)
        XCTAssertEqual(sync.timing, .own)
        XCTAssertEqual(sync.words, SubtitleAutoSync.offWords)
        sync.close()
    }

    /** What the viewer picked stays theirs, also after Auto-sync was off for a while */
    @MainActor
    func testAPickIsRemembered() async {
        let engine = FakeSync()
        let sync = made(engine, FakeEars())
        sync.show(file("a"), picked: true, others: [])
        sync.off()
        sync.show(file("a"), picked: false, others: [])
        sync.show(file("b"), picked: false, others: [])
        await look(sync, playing) { engine.asked.filter { $0.hasPrefix("show") }.count == 3 }
        XCTAssertEqual(engine.asked.filter { $0.hasPrefix("show") }.map { String($0.prefix(18)) }, ["show a picked:true", "show a picked:true", "show b picked:fals"])
        sync.close()
    }

    @MainActor
    func testFilesAreReadFromThePhone() async throws {
        let engine = FakeSync()
        let sync = made(engine, FakeEars())
        let path = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).srt")
        try Data("lines".utf8).write(to: path)
        defer { try? FileManager.default.removeItem(at: path) }
        engine.ask(for: ["a", "b", "unknown"])
        engine.say(step("a"))
        sync.show(.init(id: "a", lang: "eng", path: path.path), picked: false, others: [file("b")])
        await look(sync, playing) { engine.asked.contains { $0.hasPrefix("fetched unknown") } }
        XCTAssertEqual(engine.asked.filter { $0.hasPrefix("fetched") }, ["fetched a lines", "fetched b nothing", "fetched unknown nothing"])
        sync.close()
    }

    // MARK: - What is listened to

    @MainActor
    func testItGetsThePiecesItsAskedFor() async {
        let engine = FakeSync(), ears = FakeEars()
        let sync = made(engine, ears)
        engine.say(step("a"))
        engine.more(12..<16)
        sync.show(file("a"), picked: false, others: [])
        await look(sync, playing) { engine.asked.contains { $0.hasPrefix("hear") } }
        XCTAssertEqual(ears.asked, ["58.0-80.3 of 600.0 sound 1"], "two seconds before them, a little after")
        XCTAssertTrue(engine.asked.contains("hear 12..<16 from 58.0 100"))
        XCTAssertTrue(engine.asked.contains("next of 120"))
        // another sound plays
        engine.more(0..<1)
        var other = playing
        other.sound = 2
        await look(sync, other) { ears.asked.count == 2 }
        XCTAssertEqual(ears.asked.last, "0.0-5.3 of 600.0 sound 2")
        XCTAssertEqual(engine.asked.filter { $0 == "afresh" }.count, 1)
        sync.close()
        XCTAssertTrue(ears.isClosed)
    }

    /** The video comes first, and so does what the viewer pays for */
    @MainActor
    func testWhenItDoesntListen() async {
        var paused = playing, counted = playing, short = playing
        paused.plays = false
        counted.counted = true
        short.ahead = 3
        for (now, say, why) in [(paused, step("a"), "-"), (counted, step("a", says: "COUNTED"), "COUNTED"), (short, step("a"), "-"), (playing, step("a", held: true), "-"), (playing, step("a", told: true), "-")] {
            let engine = FakeSync(), ears = FakeEars()
            let sync = made(engine, ears)
            engine.say(say)
            sync.show(file("a"), picked: false, others: [])
            await aWhile(sync, now)
            XCTAssertTrue(ears.asked.isEmpty)
            XCTAssertFalse(engine.asked.contains { $0.hasPrefix("next") })
            XCTAssertTrue(engine.asked.contains("step deaf:false \(why)"), "\(engine.asked)")
            sync.close()
        }
        // near the end less is left to load, and a download has it all
        for ahead in [8.5, nil] {
            let engine = FakeSync(), ears = FakeEars()
            let sync = made(engine, ears)
            engine.say(step("a"))
            sync.show(file("a"), picked: false, others: [])
            await look(sync, .init(at: 590, length: 600, plays: true, sound: 1, ahead: ahead)) { !ears.asked.isEmpty }
            sync.close()
        }
    }

    /** What it reads ends with what makes it stop listening, and a next look starts anew */
    @MainActor
    func testItStopsReadingWhatIsntNeeded() async {
        var counted = playing
        counted.counted = true
        let ends: [(String, @MainActor (SubtitleAutoSync, FakeSync) -> Void, SubtitleAutoSync.Moment)] = [
            ("off", { sync, _ in sync.off() }, playing),
            ("no subtitles", { sync, _ in sync.rest() }, playing),
            ("a connection that counts", { _, _ in }, counted),
            ("the viewer's own timing", { sync, engine in
                sync.press()
                engine.say(self.step("a", held: true))
            }, playing),
        ]
        for (what, end, now) in ends {
            let engine = FakeSync(), ears = FakeEars()
            ears.takesLong = true
            let sync = made(engine, ears)
            engine.say(step("a"))
            sync.show(file("a"), picked: false, others: [])
            await look(sync, playing) { !ears.asked.isEmpty }
            await aWhile(sync, playing)
            XCTAssertEqual(ears.stopped, 0, what)
            end(sync, engine)
            await look(sync, now) { ears.stopped == 1 }
            XCTAssertFalse(engine.asked.contains { $0.hasPrefix("step deaf:true") }, what)
            engine.say(step("a"))
            engine.more(4..<8)
            sync.show(file("b"), picked: false, others: [])
            await look(sync, playing) { ears.asked.count == 2 }
            sync.close()
        }
    }

    /** The video waits for the network twice while this reads from it: the video gets it all. A jump or a download is no reason */
    @MainActor
    func testTheVideoComesFirst() async {
        var saved = playing
        saved.ahead = nil
        for (what, now, jumps, why) in [("busy", playing, false, "BUSY"), ("a jump", playing, true, "-"), ("a download", saved, false, "-")] {
            let engine = FakeSync(), ears = FakeEars()
            ears.takesLong = true
            let sync = SubtitleAutoSync(patience: 0, settles: 0.2, spoken: { $0 }, engine: { engine }, ears: { ears })
            engine.say(step("a"))
            sync.show(file("a"), picked: false, others: [])
            await look(sync, now) { !ears.asked.isEmpty }
            // (longer than it takes to forget something it read: it still reads)
            try? await Task.sleep(nanoseconds: 300_000_000)
            for _ in 0..<2 {
                if jumps { sync.moved() }
                sync.waits(true)
                sync.waits(false)
            }
            if why == "BUSY" { await look(sync, now) { ears.stopped == 1 } }
            await aWhile(sync, now)
            XCTAssertEqual(engine.asked.last { $0.hasPrefix("step") }, "step deaf:false \(why)", what)
            XCTAssertEqual(ears.stopped, why == "BUSY" ? 1 : 0, what)
            sync.close()
        }
    }

    /** What the player says too late changes nothing, and it never waits for ever */
    func testAListOfBeforeTheLastChoice() {
        let now = Date()
        for id in [7, nil] {
            let asked = SubtitleAutoSync.Asked(id: id, until: now.addingTimeInterval(3))
            XCTAssertTrue(asked.isOn(id, now: now))
            XCTAssertFalse(asked.isOn(8, now: now))
            XCTAssertFalse(asked.isOn(8, now: now.addingTimeInterval(2.9)))
            XCTAssertTrue(asked.isOn(8, now: now.addingTimeInterval(3)))
        }
        XCTAssertFalse(SubtitleAutoSync.Asked(id: 7).isOn(nil))
        XCTAssertFalse(SubtitleAutoSync.Asked(id: nil).isOn(7))
    }

    func testWhatItMeansThatAFileIsOn() {
        func report(_ now: String, tapped: String? = nil) -> SubtitleAutoSync.Report {
            SubtitleAutoSync.report(now, tapped: tapped, asked: "a", file: "a2")
        }
        XCTAssertEqual(report("a"), .same)
        XCTAssertEqual(report("a2"), .same, "Vera's own swap")
        XCTAssertEqual(report("b"), .new)
        XCTAssertEqual(report("b", tapped: "b"), .picked)
        XCTAssertEqual(report("a", tapped: "a"), .picked, "the one that was on already")
        XCTAssertEqual(report("a", tapped: "b"), .same, "a tap mpv couldn't follow")
        XCTAssertEqual(SubtitleAutoSync.report("a", tapped: nil, asked: nil, file: nil), .new)
    }

    @MainActor
    func testASoundItCantHear() async {
        // never: at once. Later: after three times
        for (trouble, times) in [(SoundTrouble.never("made up"), 1), (.later("made up"), 3)] {
            let engine = FakeSync(), ears = FakeEars()
            ears.trouble = trouble
            let sync = made(engine, ears)
            engine.say(step("a"))
            sync.show(file("a"), picked: false, others: [])
            await look(sync, playing) {
                engine.more(0..<4)
                return engine.asked.contains("step deaf:true -")
            }
            XCTAssertEqual(ears.asked.count, times)
            XCTAssertFalse(engine.asked.contains { $0.hasPrefix("hear") })
            await aWhile(sync, playing)
            XCTAssertEqual(ears.asked.count, times, "and that's it")
            sync.close()
        }
    }

    @MainActor
    func testNothingComesAfterItsClosed() async {
        let engine = FakeSync(), ears = FakeEars()
        let sync = made(engine, ears)
        engine.say(step("a", shift: 5))
        sync.show(file("a"), picked: false, others: [])
        await look(sync, playing) { !ears.asked.isEmpty }
        var changes = 0
        sync.onChange = { changes += 1 }
        sync.close()
        let asked = engine.asked.count
        engine.say(step("a", shift: 7))
        sync.show(file("b"), picked: false, others: [])
        sync.press()
        await aWhile(sync, playing)
        XCTAssertEqual(changes, 0)
        XCTAssertLessThanOrEqual(engine.asked.count, asked + 1, "only what it was in the middle of")
        XCTAssertTrue(ears.isClosed)
    }

    @MainActor
    func testWithoutAnEngineThereIsNothingToSwitch() async {
        let sync = SubtitleAutoSync(spoken: { $0 }, engine: { nil }, ears: { throw SoundTrouble.stopped })
        XCTAssertTrue(sync.isHere)
        sync.show(file("a"), picked: false, others: [])
        await look(sync, playing) { !sync.isHere }
        sync.close()
    }

    // MARK: - The stream, a part at a time

    /** A made-up server with one file of [size] bytes. Each byte says where it is */
    private final class Server: @unchecked Sendable {
        struct Asked { var url: String; var range: String; var headers: [String: String]; var blocks: Bool }
        private let lock = NSLock()
        private var log: [Asked] = []
        private var answers: [(URLRequest) throws -> NetLoad.Answer?] = []
        let size: Int
        let head: [UInt8]
        init(size: Int, head: [UInt8] = [0x1A, 0x45, 0xDF, 0xA3, 0, 0, 0, 0]) { self.size = size; self.head = head }
        var asked: [Asked] { lock.withLock { log } }

        /** What it says to the next one that asks. nil: as it always does */
        func next(_ answer: @escaping (URLRequest) throws -> NetLoad.Answer?) { lock.withLock { answers.append(answer) } }
        static func byte(_ i: Int) -> UInt8 { UInt8(truncatingIfNeeded: i &* 31 &+ i >> 8) }

        func load(_ request: URLRequest, _ rules: NetLoad.Rules) throws -> NetLoad.Answer {
            let range = request.value(forHTTPHeaderField: "Range") ?? ""
            let answer: ((URLRequest) throws -> NetLoad.Answer?)? = lock.withLock {
                log.append(Asked(url: request.url!.absoluteString, range: range, headers: request.allHTTPHeaderFields ?? [:], blocks: rules.blockPrivate))
                return answers.isEmpty ? nil : answers.removeFirst()
            }
            if let answer, let given = try answer(request) { return given }
            let ends = range.dropFirst(6).split(separator: "-").compactMap { Int($0) }
            let to = min(ends[1], size - 1)
            var data = Data((ends[0]...to).map(Self.byte))
            if ends[0] == 0 { data.replaceSubrange(0..<head.count, with: head) }
            XCTAssertLessThanOrEqual(data.count, rules.limit)
            XCTAssertTrue(rules.freeOnly, "never over mobile data")
            return NetLoad.Answer(status: 206, url: request.url!, data: data, range: "bytes \(ends[0])-\(to)/\(size)")
        }
    }

    private func sound(
        _ server: Server, _ url: String = "https://one.example/a.mkv", _ headers: [String: String] = [:],
        permits: @escaping @Sendable (URL) -> Bool = { _ in true }, permitsName: @escaping @Sendable (String) -> Bool = { _ in true }
    ) -> WebSound {
        WebSound(url: URL(string: url)!, headers: headers, gap: 0, pause: 0.01, permits: permits, permitsName: permitsName) { try server.load($0, $1) }
    }

    private func status(_ code: Int, to: String? = nil) -> (URLRequest) -> NetLoad.Answer? {
        { NetLoad.Answer(status: code, url: $0.url!, location: to.flatMap(URL.init(string:))) }
    }

    func testItReadsInPartsThatGrow() throws {
        let server = Server(size: 6 << 20)
        let bytes = sound(server)
        XCTAssertEqual(try bytes.size(), 6 << 20)
        bytes.opened()
        // all of it, in the small bites mpv takes
        var at = 0
        while true {
            let data = try bytes.read(at: Int64(at), most: 200_000)
            if data.isEmpty { break }
            if at >= 8 { XCTAssertEqual(data.first, Server.byte(at)) }
            at += data.count
        }
        XCTAssertEqual(at, 6 << 20)
        XCTAssertEqual(server.asked.map(\.range), ["bytes=0-524287", "bytes=524288-1572863", "bytes=1572864-3670015", "bytes=3670016-6291455"])
        // back to the start, as for the next part of the sound: what opened the file is still here
        _ = try bytes.read(at: 100, most: 10)
        XCTAssertEqual(server.asked.count, 4)
        // a jump starts small again
        _ = try bytes.read(at: 1_000_000, most: 10)
        XCTAssertEqual(server.asked.last?.range, "bytes=1000000-1524287")
    }

    func testAShortJumpReadsOn() throws {
        let server = Server(size: 20 << 20)
        let bytes = sound(server)
        _ = try bytes.size()
        let at: Int64 = 1 << 20
        let data = try bytes.read(at: at, most: 4)
        XCTAssertEqual(data.first, Server.byte(Int(at)))
        XCTAssertEqual(server.asked.map(\.range), ["bytes=0-524287", "bytes=524288-1572863"])
    }

    /** NetGuard's rules hold at every step, also for the parts after the first */
    func testRedirects() throws {
        let server = Server(size: 4 << 20)
        let key = ["Authorization": "secret", "Referer": "https://one.example/"]
        let bytes = sound(server, "https://one.example/a.mkv", key)
        server.next(status(302, to: "https://two.example/b.mkv"))
        _ = try bytes.size()
        XCTAssertEqual(server.asked.map(\.url), ["https://one.example/a.mkv", "https://two.example/b.mkv"])
        XCTAssertEqual(server.asked[0].headers["Authorization"], "secret")
        XCTAssertNil(server.asked[1].headers["Authorization"], "another site gets none of the stream's own")
        XCTAssertEqual(server.asked[1].headers["Referer"], "https://one.example/")
        XCTAssertEqual(server.asked.map(\.blocks), [false, true], "only where the player plays it from may be at home")
        // on from there, without asking the way again; and once that address has run out, from the start
        _ = try bytes.read(at: 600_000, most: 10)
        XCTAssertEqual(server.asked.last?.url, "https://two.example/b.mkv")
        server.next(status(403))
        server.next(status(302, to: "https://three.example/c.mkv"))
        _ = try bytes.read(at: 3_000_000, most: 10)
        XCTAssertEqual(server.asked.suffix(3).map(\.url), ["https://two.example/b.mkv", "https://one.example/a.mkv", "https://three.example/c.mkv"])

        for (to, why) in [("http://two.example/b.mkv", "isn't"), ("file:///etc/hosts", "nowhere")] {
            let server = Server(size: 1 << 20)
            server.next(status(302, to: to))
            XCTAssertThrowsError(try sound(server).size()) { error in
                guard case SoundTrouble.never(let text) = error else { return XCTFail("\(error)") }
                XCTAssertTrue(text.contains(why), text)
            }
            XCTAssertEqual(server.asked.count, 1)
        }
        let round = Server(size: 1 << 20)
        for _ in 0..<20 { round.next(status(302, to: "https://one.example/a.mkv")) }
        XCTAssertThrowsError(try sound(round).size()) { XCTAssertEqual($0 as? SoundTrouble, .never("too many redirects")) }
        XCTAssertEqual(round.asked.count, 6)
    }

    /** What the profile may not play isn't read for its sound either: not the address, not where it leads, not by its name */
    func testItReadsOnlyWhatThePlayerMayPlay() throws {
        func denied(_ bytes: WebSound, _ server: Server, asked: [String]) {
            XCTAssertThrowsError(try bytes.size()) { XCTAssertEqual($0 as? SoundTrouble, .never("not a video this profile may play")) }
            XCTAssertEqual(server.asked.map(\.url), asked)
        }
        let allowed: @Sendable (URL) -> Bool = { !$0.path.contains("denied") }
        let first = Server(size: 1 << 20)
        denied(sound(first, "https://one.example/denied.mkv", permits: allowed), first, asked: [])
        let led = Server(size: 1 << 20)
        led.next(status(302, to: "https://two.example/denied.mkv"))
        denied(sound(led, permits: allowed), led, asked: ["https://one.example/a.mkv"])
        let named = Server(size: 1 << 20)
        named.next {
            NetLoad.Answer(
                status: 206, url: $0.url!, disposition: "attachment; filename=denied.mkv",
                data: Data([0x1A, 0x45, 0xDF, 0xA3, 0, 0, 0, 0]), range: "bytes 0-7/1048576"
            )
        }
        denied(sound(named, permitsName: { !$0.contains("denied") }), named, asked: ["https://one.example/a.mkv"])
    }

    func testAServerThatIsBusyIsAskedAgainLater() throws {
        let server = Server(size: 1 << 20)
        server.next(status(429))
        server.next { _ in throw URLError(.timedOut) }
        XCTAssertEqual(try sound(server).size(), 1 << 20)
        XCTAssertEqual(server.asked.count, 3)
        let down = Server(size: 1 << 20)
        for _ in 0..<9 { down.next(status(503)) }
        XCTAssertThrowsError(try sound(down).size()) { XCTAssertEqual($0 as? SoundTrouble, .later("the server said 503")) }
        XCTAssertEqual(down.asked.count, 3)
    }

    func testWhatItCantListenTo() {
        func never(_ server: Server, _ what: String) {
            XCTAssertThrowsError(try sound(server).size(), what) { error in
                guard case SoundTrouble.never = error else { return XCTFail("\(what): \(error)") }
            }
            XCTAssertEqual(server.asked.count, 1, what)
        }
        never(Server(size: 1 << 20, head: Array("#EXTM3U\n".utf8)), "HLS")
        never(Server(size: 1 << 20, head: Array("<?xml ve".utf8)), "DASH")
        never(Server(size: 1 << 20, head: [0x47, 0x40, 0, 0x10, 0, 0, 0, 0]), "TS")
        let whole = Server(size: 1 << 20)
        whole.next { _ in throw NetGuard.Stop.tooBig }
        never(whole, "a server that sends all of it")
        let home = Server(size: 1 << 20)
        home.next { _ in throw NetGuard.Stop.privateAddress }
        never(home, "an address at home")
        let gone = Server(size: 1 << 20)
        gone.next(status(404))
        never(gone, "gone")
        XCTAssertTrue(SoundFile.plays(Data([0, 0, 0, 0x20]) + Data("ftypisom".utf8)))
        XCTAssertFalse(SoundFile.plays(Data([0x1A, 0x45])))
    }

    func testStoppingEndsAWait() {
        let bytes = WebSound(url: URL(string: "https://one.example/a.mkv")!, headers: [:], gap: 0, permits: { _ in true }, permitsName: { _ in true }) { _, _ in
            try await Task.sleep(nanoseconds: 60_000_000_000)
            throw URLError(.timedOut)
        }
        let over = expectation(description: "over")
        Thread {
            do {
                _ = try bytes.size()
                XCTFail("it had nothing to say")
            } catch {
                XCTAssertEqual(error as? SoundTrouble, .stopped)
            }
            over.fulfill()
        }.start()
        Thread.sleep(forTimeInterval: 0.1)
        bytes.stop()
        wait(for: [over], timeout: 5)
        XCTAssertThrowsError(try bytes.read(at: 0, most: 1)) { XCTAssertEqual($0 as? SoundTrouble, .stopped) }
    }

    func testContentRange() {
        XCTAssertEqual(WebSound.range("bytes 5-99/1234")?.0, 5)
        XCTAssertEqual(WebSound.range("bytes 5-99/1234")?.1, 1234)
        for text in [nil, "", "bytes 5-99/*", "bytes */1234", "items 5-99/1234", "bytes 5-99"] { XCTAssertNil(WebSound.range(text), text ?? "nil") }
    }

    func testADownloadIsReadFromThePhone() throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).mkv")
        try (Data([0x1A, 0x45, 0xDF, 0xA3]) + Data(count: 96) + Data([7])).write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }
        let source = SoundSource()
        XCTAssertThrowsError(try source.open(), "a torrent isn't read twice")
        source.set(file.path, [:], permits: { _ in true }, permitsName: { _ in true })
        let bytes = try source.open()
        XCTAssertTrue(bytes is SavedSound)
        XCTAssertEqual(try bytes.size(), 101)
        XCTAssertEqual(try bytes.read(at: 100, most: 50), Data([7]))
        XCTAssertTrue(try bytes.read(at: 101, most: 50).isEmpty)
        source.set("https://one.example/a.mkv", [:], permits: { _ in false }, permitsName: { _ in true })
        let web = try source.open()
        XCTAssertTrue(web is WebSound)
        // (the player's own check goes with it: refused before anything is asked)
        XCTAssertThrowsError(try web.size()) { XCTAssertEqual($0 as? SoundTrouble, .never("not a video this profile may play")) }
        source.set("rtsp://one.example/a", [:], permits: { _ in true }, permitsName: { _ in true })
        XCTAssertThrowsError(try source.open())
    }

    // MARK: - The ears

    func testWhereTheSoundBelongs() {
        func heard(_ from: Double, _ seconds: Double) -> SoundEars.Heard { .init(from: from, samples: Data(count: Int(seconds * 16_000) * 2)) }
        // all there, or as good as
        XCTAssertEqual(SoundEars.placed(heard(18, 22.3), to: 40.3, length: 600).from, 18)
        XCTAssertEqual(SoundEars.placed(heard(18, 22.1), to: 40.3, length: 600).seconds, 22.1, accuracy: 0.001)
        // it begins half a second into the video
        XCTAssertEqual(SoundEars.placed(heard(0, 19.8), to: 20.3, length: 600).from, 0.5, accuracy: 0.001)
        // a hole in it
        XCTAssertTrue(SoundEars.placed(heard(18, 12), to: 40.3, length: 600).samples.isEmpty)
        // the video's end
        XCTAssertEqual(SoundEars.placed(heard(588, 11), to: 600.3, length: 600).seconds, 11, accuracy: 0.001)
    }

    /** A file without a list of where everything is would be read from its start each time */
    func testAPartCostsNoMoreThanItsShare() {
        let size: Int64 = 8 << 30
        let share = SoundEars.budget(size: size, seconds: 22.3, length: 7200)
        XCTAssertGreaterThan(share, size / 7200 * 22)
        XCTAssertLessThan(share, size / 30)
        XCTAssertEqual(SoundEars.budget(size: 1000, seconds: 22, length: 0), 1000)
    }

    #if canImport(UIKit)
    // MARK: - On the phone

    /** The real listener, with the speech detector that is in the app */
    func testTheRealListenerIsInTheApp() throws {
        let file = try XCTUnwrap(Bundle.main.url(forResource: "speech", withExtension: "bin"), "speech.bin isn't in the app")
        let weights = try Data(contentsOf: file)
        let engine = KotlinEngine()
        XCTAssertNil(engine.subtitleSync(weights.dropLast(100)), "not whole")
        let sync = try XCTUnwrap(engine.subtitleSync(weights))
        XCTAssertNil(sync.step(now: 0, deaf: false, why: nil), "nothing shows yet")
        sync.show(#"{"file":"a","picked":false,"lang":"eng","spoken":"eng","others":[]}"#)
        XCTAssertEqual(sync.wanted(), ["a"])
        XCTAssertNil(sync.next(now: 0, pieces: 100, most: 4), "the file isn't here yet")
        let lines = (0..<100).map { (i: Int) -> String in
            let at = i * 4
            let minute = String(format: "%02d", at / 60)
            let first = String(format: "%02d", at % 60)
            let last = String(format: "%02d", at % 60 + 1)
            return "\(i)\n00:\(minute):\(first),000 --> 00:\(minute):\(last),500\nLine \(i)\n"
        }
        sync.fetched("a", Data(lines.joined(separator: "\n").utf8))
        XCTAssertEqual(sync.next(now: 0, pieces: 100, most: 4), 0..<4)
        sync.hear(0..<4, from: 0, rate: SoundEars.rate, samples: Data(count: SoundEars.rate * 2 * 21))
        XCTAssertEqual(sync.next(now: 0, pieces: 100, most: 4), 4..<8)
        let text = try XCTUnwrap(sync.step(now: 1, deaf: false, why: nil))
        let step = try JSONDecoder().decode(SyncStep.self, from: Data(text.utf8))
        XCTAssertEqual(step.file, "a")
        XCTAssertEqual(step.says, "LISTENING")
        XCTAssertEqual(step.words, "Listening to the voices…")
    }

    /** A made-up account never gets the real one */
    func testAMadeUpAccountHasNoListener() {
        XCTAssertNil(VeraShared(FixtureEngine()).subtitleSync())
        XCTAssertNil(VeraShared(NoEngine()).subtitleSync())
    }

    /** The second player starts with every option it is given, and says so when there's nothing to play */
    func testTheEarsOpen() throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).mkv")
        try (Data([0x1A, 0x45, 0xDF, 0xA3]) + Data(count: 4096)).write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }
        let ears = SoundEars(try SavedSound(path: file.path))
        XCTAssertThrowsError(try ears.hear(from: 0, to: 5.3, length: 60, track: 1, wanted: { true })) { error in
            guard case SoundTrouble.never(let why) = error else { return XCTFail("\(error)") }
            XCTAssertFalse(why.contains("mpv won't take"), why)
        }
        ears.close()
        XCTAssertThrowsError(try ears.hear(from: 0, to: 5.3, length: 60, track: 1, wanted: { true })) { XCTAssertEqual($0 as? SoundTrouble, .stopped) }
    }

    private final class Asked: @unchecked Sendable {
        private let lock = NSLock()
        private var times = 0
        func next() -> Int { lock.withLock { times += 1; return times } }
    }

    /** A real sound through the real second player: two seconds of nothing, then a tone. What it hears is where it belongs */
    func testTheEarsHear() throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).mp4")
        try XCTUnwrap(Data(base64Encoded: SoundTone.mp4, options: .ignoreUnknownCharacters)).write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }
        let ears = SoundEars(try SavedSound(path: file.path))
        defer { ears.close() }
        // (not wanted before it starts, nor just after)
        for after in [0, 1] {
            let asked = Asked()
            XCTAssertThrowsError(try ears.hear(from: 1, to: 3, length: 5, track: 1, wanted: { asked.next() <= after })) { XCTAssertEqual($0 as? SoundTrouble, .stopped) }
        }
        let heard = try ears.hear(from: 1, to: 3, length: 5, track: 1, wanted: { true })
        XCTAssertEqual(heard.from, 1)
        XCTAssertEqual(heard.seconds, 2, accuracy: 0.1)
        let samples = heard.samples.withUnsafeBytes { raw in raw.bindMemory(to: Int16.self).map { Int($0) } }
        let loud = try XCTUnwrap(samples.firstIndex { abs($0) > 500 }, "nothing was heard")
        XCTAssertEqual(Double(loud) / Double(SoundEars.rate), 1, accuracy: 0.15)
    }
    #endif
}
