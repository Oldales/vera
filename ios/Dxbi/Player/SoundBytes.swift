import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/**
 * A video's own bytes, any part of them in any order, for something that listens along (SoundEars.swift). It reads for one
 * at a time, and waits for the network: never on the main thread. Only [stop], [again] and [opened] may come from elsewhere.
 */
protocol SoundBytes: AnyObject, Sendable {
    func size() throws -> Int64
    /** One byte or more from [at], up to [most]; none at the end */
    func read(at: Int64, most: Int) throws -> Data
    /** The video is open: what is read from now on is its sound, and needn't be kept for the next time */
    func opened()
    /** Ends what waits, and everything after it until [again] */
    func stop()
    func again()
}

enum SoundTrouble: Error, Equatable {
    /** Someone stopped it */
    case stopped
    /** It may work in a while */
    case later(String)
    /** It never will: not one file (HLS), a server that can't jump, an address that isn't allowed */
    case never(String)
}

enum SoundFile {
    /** MKV, WebM or MP4: files with a list of where everything is. Of anything else (HLS, DASH, TS) the sound isn't got */
    static func plays(_ head: Data) -> Bool {
        let b = [UInt8](head.prefix(8))
        guard b.count == 8 else { return false }
        if b[0...3] == [0x1A, 0x45, 0xDF, 0xA3] { return true }
        return ["ftyp", "moov", "mdat", "free", "skip", "wide"].contains(String(decoding: b[4...7], as: UTF8.self))
    }
}

/** A download, on the phone already */
final class SavedSound: SoundBytes, @unchecked Sendable {
    private let file: FileHandle
    private let length: Int64

    init(path: String) throws {
        guard let file = FileHandle(forReadingAtPath: path) else { throw SoundTrouble.never("no such file") }
        self.file = file
        length = Int64(try file.seekToEnd())
        guard SoundFile.plays(try read(at: 0, most: 8)) else { throw SoundTrouble.never("not a file it can listen to") }
    }

    func size() -> Int64 { length }

    func read(at: Int64, most: Int) throws -> Data {
        guard at >= 0, at < length else { return Data() }
        try file.seek(toOffset: UInt64(at))
        return try file.read(upToCount: most) ?? Data()
    }

    func opened() {}
    func stop() {}
    func again() {}
}

/**
 * A stream, read a part at a time from where the player plays it, next to the player's own reading. One request at a time and
 * never in quick succession: a debrid service locks a phone out that asks too often (TorBox at about 300 a minute). The parts
 * get bigger as it reads on, and what it took to open the file is kept, so a next look costs only the sound itself.
 *
 * Every step of the way goes by NetGuard: no redirect from https to http or into the phone's own network, and the stream's
 * headers stay on its site. A server at home is fine when that's where the player plays it from. What the profile may not play
 * isn't asked for either, by the same words the video itself is judged by ([permits], [permitsName]: MediaDestination).
 */
final class WebSound: SoundBytes, @unchecked Sendable {
    typealias Load = @Sendable (URLRequest, NetLoad.Rules) async throws -> NetLoad.Answer

    private let home: NetGuard.Target
    private let load: Load
    private let permits: @Sendable (URL) -> Bool
    private let permitsName: @Sendable (String) -> Bool
    /** Seconds between two requests, and before trying again */
    private let gap: Double
    private let pause: Double

    // (the reader's own)
    /** Where its redirects led */
    private var target: NetGuard.Target
    private var length: Int64?
    private var asked = Date.distantPast
    /** Where the last part ended, and how big it was */
    private var end: Int64 = -1
    private var want = 0

    private struct Part {
        var from: Int64
        var data: Data
        var end: Int64 { from + Int64(data.count) }
    }
    /** What it took to find the way in the file: the one used last is at the end */
    private var kept: [Part] = []
    /** The sound itself: the last two */
    private var recent: [Part] = []

    private let lock = NSLock()
    private var stopped = false
    private var opening = true
    private var waiting: Task<Void, Never>?

    /** [url] and [headers]: what the player itself was given */
    init(
        url: URL, headers: [String: String], gap: Double = 0.3, pause: Double = 10,
        permits: @escaping @Sendable (URL) -> Bool, permitsName: @escaping @Sendable (String) -> Bool,
        load: @escaping Load = { try await NetLoad.run($0, $1) }
    ) {
        home = NetGuard.Target(url: url, headers: headers)
        target = home
        self.gap = gap
        self.pause = pause
        self.load = load
        self.permits = permits
        self.permitsName = permitsName
    }

    func opened() { lock.withLock { opening = false } }

    func stop() {
        let task = lock.withLock {
            stopped = true
            return waiting
        }
        task?.cancel()
    }

    func again() { lock.withLock { stopped = false } }

    func size() throws -> Int64 {
        if let length { return length }
        _ = try read(at: 0, most: 1)
        guard let length else { throw SoundTrouble.never("it doesn't say how big it is") }
        return length
    }

    func read(at: Int64, most: Int) throws -> Data {
        if lock.withLock({ stopped }) { throw SoundTrouble.stopped }
        if let length, at >= length { return Data() }
        let part = try have(at) ?? fetch(at)
        let from = part.data.startIndex + Int(at - part.from)
        return part.data[from..<min(from + most, part.data.endIndex)]
    }

    private func have(_ at: Int64) -> Part? {
        if let i = recent.firstIndex(where: { $0.from <= at && at < $0.end }) { return recent[i] }
        guard let i = kept.firstIndex(where: { $0.from <= at && at < $0.end }) else { return nil }
        let part = kept.remove(at: i)
        kept.append(part)
        return part
    }

    private func fetch(_ at: Int64) throws -> Part {
        // (a small jump ahead, as over the pictures in between: reading on costs less than another request)
        let goesOn = end >= 0 && at >= end && at - end <= Self.skip
        let from = goesOn ? end : at
        want = goesOn ? min(want * 2, Self.most) : Self.first
        let part = Part(from: from, data: try get(from, max(want, Int(at - from) + Self.first)))
        guard part.end > at else { throw SoundTrouble.later("the server sent less than was asked for") }
        end = part.end
        if lock.withLock({ opening }) || !goesOn {
            kept.append(part)
            while kept.count > 1, kept.reduce(0, { $0 + $1.data.count }) > Self.keeps { kept.removeFirst() }
        } else {
            recent.append(part)
            if recent.count > 2 { recent.removeFirst() }
        }
        return part
    }

    private func get(_ from: Int64, _ count: Int) throws -> Data {
        var tries = 0
        while true {
            do {
                return try once(from, count)
            } catch SoundTrouble.later(let why) {
                tries += 1
                guard tries < Self.tries else { throw SoundTrouble.later(why) }
                try wait { try await Task.sleep(nanoseconds: UInt64(self.pause * 1e9)) }
            }
        }
    }

    private func once(_ from: Int64, _ count: Int) throws -> Data {
        var at = target
        var last = from + Int64(count) - 1
        if let length { last = min(last, length - 1) }
        for _ in 0...5 {
            guard permits(at.url) else { throw Self.notAllowed }
            let answer = try ask(at, from, last)
            if let name = answer.disposition, !permitsName(name) { throw Self.notAllowed }
            switch answer.status {
            case 206:
                guard let (start, total) = Self.range(answer.range), start == from else { throw SoundTrouble.never("the server can't jump") }
                if let length, length != total { throw SoundTrouble.never("it's another file by now") }
                return try took(answer.data, total, at)
            case 200:
                // (all of it, though it was asked for a part: fine for a small file, and a big one was too much to take)
                guard from == 0 else { throw SoundTrouble.never("the server can't jump") }
                return try took(answer.data, Int64(answer.data.count), at)
            case 301, 302, 303, 307, 308:
                guard let next = answer.location, NetGuard.isWeb(next) else { throw SoundTrouble.never("a redirect to nowhere") }
                guard !NetGuard.isDowngrade(from: at.url, to: next) else { throw SoundTrouble.never("a secure address led to one that isn't") }
                at = NetGuard.Target(url: next, headers: NetGuard.headers(at.headers, from: at.url, to: next))
            case 401, 403, 404, 410:
                // (where the redirects led is mostly good for a while only: the way there once more)
                guard at != home, target != home else { throw SoundTrouble.never("the server said \(answer.status)") }
                target = home
                at = home
            default:
                throw SoundTrouble.later("the server said \(answer.status)")
            }
        }
        throw SoundTrouble.never("too many redirects")
    }

    private func took(_ data: Data, _ total: Int64, _ at: NetGuard.Target) throws -> Data {
        guard !data.isEmpty else { throw SoundTrouble.later("an empty answer") }
        if length == nil {
            guard SoundFile.plays(data) else { throw SoundTrouble.never("not a file it can listen to") }
            length = total
        }
        target = at
        return data
    }

    private func ask(_ at: NetGuard.Target, _ from: Int64, _ last: Int64) throws -> NetLoad.Answer {
        var request = URLRequest(url: at.url)
        for (name, value) in at.headers { request.setValue(value, forHTTPHeaderField: name) }
        request.setValue("bytes=\(from)-\(last)", forHTTPHeaderField: "Range")
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        let rules = NetLoad.Rules(
            redirects: nil, limit: Int(last - from) + 1,
            blockPrivate: !NetGuard.isSameOrigin(at.url, home.url), seconds: 60, freeOnly: true
        )
        let rest = gap - Date().timeIntervalSince(asked)
        let load = load
        defer { asked = Date() }
        return try wait { [request] in
            if rest > 0 { try await Task.sleep(nanoseconds: UInt64(min(rest, self.gap) * 1e9)) }
            return try await load(request, rules)
        }
    }

    /** "bytes 0-99/1234": where it starts, and how long it all is */
    static func range(_ text: String?) -> (Int64, Int64)? {
        guard let text, text.lowercased().hasPrefix("bytes ") else { return nil }
        let halves = text.dropFirst(6).split(separator: "/")
        guard halves.count == 2, let total = Int64(halves[1].trimmingCharacters(in: .whitespaces)),
              let from = halves[0].split(separator: "-").first.flatMap({ Int64($0.trimmingCharacters(in: .whitespaces)) }) else { return nil }
        return (from, total)
    }

    private final class Box<T>: @unchecked Sendable { var result: Result<T, Error>? }

    /** Until [work] is done, or [stop] */
    private func wait<T>(_ work: @escaping @Sendable () async throws -> T) throws -> T {
        let box = Box<T>()
        let done = DispatchSemaphore(value: 0)
        let began: Bool = lock.withLock {
            if stopped { return false }
            waiting = Task.detached(priority: .utility) {
                do { box.result = .success(try await work()) } catch { box.result = .failure(error) }
                done.signal()
            }
            return true
        }
        guard began else { throw SoundTrouble.stopped }
        done.wait()
        let over = lock.withLock {
            waiting = nil
            return stopped
        }
        if over { throw SoundTrouble.stopped }
        do {
            return try box.result!.get()
        } catch let trouble as SoundTrouble {
            throw trouble
        } catch let stop as NetGuard.Stop {
            throw SoundTrouble.never(stop == .tooBig ? "the server can't jump" : stop.localizedDescription)
        } catch {
            throw SoundTrouble.later("no answer (\((error as NSError).code))")
        }
    }

    private static let notAllowed = SoundTrouble.never("not a video this profile may play")
    private static let first = 512 << 10
    private static let most = 8 << 20
    private static let skip: Int64 = 1 << 20
    private static let keeps = 16 << 20
    private static let tries = 3
}

/** What the player plays from, for the ears to open once they're needed. nil: nothing they may read a second time (a torrent) */
final class SoundSource: @unchecked Sendable {
    private let lock = NSLock()
    private var address: String?
    private var headers: [String: String] = [:]
    private var permits: @Sendable (URL) -> Bool = { _ in false }
    private var permitsName: @Sendable (String) -> Bool = { _ in false }

    func set(
        _ address: String?, _ headers: [String: String],
        permits: @escaping @Sendable (URL) -> Bool, permitsName: @escaping @Sendable (String) -> Bool
    ) {
        lock.withLock {
            self.address = address
            self.headers = headers
            self.permits = permits
            self.permitsName = permitsName
        }
    }

    func open() throws -> any SoundBytes {
        let (address, headers, permits, permitsName) = lock.withLock { (self.address, self.headers, self.permits, self.permitsName) }
        guard let address else { throw SoundTrouble.never("a torrent") }
        if address.hasPrefix("/") { return try SavedSound(path: address) }
        guard let url = NetGuard.webURL(address) else { throw SoundTrouble.never("not a web address") }
        return WebSound(url: url, headers: NetGuard.sanitize(headers), permits: permits, permitsName: permitsName)
    }
}
