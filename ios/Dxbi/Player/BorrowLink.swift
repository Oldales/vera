import Foundation

/** A stretch of a file. */
struct BorrowPiece: Equatable, Sendable {
    let at: Int64
    let length: Int

    var end: Int64 { at + Int64(length) }
}

/** The file's bytes, any of them. One thread at a time. */
protocol BorrowBytes: AnyObject {
    /** Known once something was read. */
    var size: Int64 { get }
    /** [pieces]: in the file's order, none over another. One request for a hundred. */
    func read(pieces: [BorrowPiece]) throws -> [Data]
    /** How many requests may still go out now, in thousandths. */
    var left: Int64 { get }
}

extension BorrowBytes {
    func read(at: Int64, length: Int) throws -> Data {
        guard let first = try read(pieces: [BorrowPiece(at: at, length: length)]).first else {
            throw BorrowIOError("empty read")
        }
        return first
    }

    var left: Int64 { Int64.max }
}

/** The host said no, or the file isn't one its sound can be read from: asking again won't help. */
struct BorrowRefused: LocalizedError, Equatable {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }

    /** What this profile may not play isn't read for its sound either. */
    static let blocked = BorrowRefused(PlayAnswer.deniedMessage)
}

/** Someone else wants the thread. */
struct BorrowStopped: LocalizedError, Equatable {
    var errorDescription: String? { "stopped" }
}

/** Transient network / I/O failure. */
struct BorrowIOError: LocalizedError, Equatable {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

/**
 * `BorrowBytes` over an HTTP(S) link. Many pieces go into one request (`Range: bytes=a-b,c-d,…`), which most
 * file hosts answer with all of them; one that sends just the first is refused. Enforces `NetGuard` redirect
 * and header-isolation rules (no cross-host credential leaks, no https -> http downgrades, private IP blocking
 * unless explicitly allowed for local tests) and `BorrowPace` per-host rate limiting. Every address on the way and the
 * name the server gives the file go by the same words the video itself is judged by ([permits], [permitsName]:
 * `MediaDestination`, as Android's `VeraMediaGuard`).
 */
final class BorrowLink: BorrowBytes, @unchecked Sendable {
    private static let retries = 3
    private static let maxRedirects = 8
    private static let blankSeparator = Data([0x0D, 0x0A, 0x0D, 0x0A])
    private static let rangeRegex = try? NSRegularExpression(pattern: #"bytes (\d+)-(\d+)/(\d+)"#)

    private let initialURL: URL
    private let initialHeaders: [String: String]
    private let agent: String
    private let allowPrivate: Bool
    private let permits: @Sendable (URL) -> Bool
    private let permitsName: @Sendable (String) -> Bool
    private let paceProvider: (String) -> BorrowPace

    /** One for all its requests: a step from sound to sound is short, and a new connection for each would take longer than it. */
    private let session: URLSession
    private let router = RangeRouter()

    private let condition = NSCondition()
    private var activeTask: URLSessionDataTask?
    private var activeDelegate: RangeDelegate?
    private var closed = false
    private var hurried = false
    /** Where the link led: asked first the next time. */
    private var led: URL?
    private var knownSize: Int64 = -1
    private var lastStatus = 0
    private var unreachable = false
    private var blocked = false

    /** The player may not switch to it either: it isn't there, or isn't one it may play. */
    var barred: Bool {
        condition.lock()
        defer { condition.unlock() }
        return blocked || BorrowRules.gone(status: lastStatus, unreachable: unreachable)
    }

    /** Its server can't be reached, or said the file isn't there. */
    var gone: Bool {
        condition.lock()
        defer { condition.unlock() }
        return BorrowRules.gone(status: lastStatus, unreachable: unreachable)
    }

    var size: Int64 {
        condition.lock()
        defer { condition.unlock() }
        return knownSize
    }

    var left: Int64 {
        let host = currentTarget().host ?? ""
        return paceProvider(host).left()
    }

    init(
        url: URL,
        headers: [String: String] = [:],
        agent: String = "Mozilla/5.0 dx.bi",
        allowPrivate: Bool = false,
        permits: @escaping @Sendable (URL) -> Bool,
        permitsName: @escaping @Sendable (String) -> Bool,
        pace: @escaping (String) -> BorrowPace = BorrowPace.of(host:)
    ) {
        self.initialURL = url
        self.initialHeaders = NetGuard.sanitize(headers)
        self.agent = agent
        self.allowPrivate = allowPrivate
        self.permits = permits
        self.permitsName = permitsName
        self.paceProvider = pace
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 12
        config.timeoutIntervalForResource = 30
        session = URLSession(configuration: config, delegate: router, delegateQueue: nil)
    }

    deinit { close() }

    private func currentTarget() -> URL {
        condition.lock()
        defer { condition.unlock() }
        return led ?? initialURL
    }

    func close() {
        condition.lock()
        let already = closed
        closed = true
        condition.unlock()
        stopActive()
        if !already { session.invalidateAndCancel() }
    }

    /** Whoever waits for an answer has one now, also when its request hadn't left yet. */
    private func stopActive() {
        condition.lock()
        let task = activeTask
        let delegate = activeDelegate
        activeTask = nil
        activeDelegate = nil
        condition.broadcast()
        condition.unlock()
        delegate?.finish(.failure(BorrowStopped()))
        task?.cancel()
    }

    /** Whoever reads now stops with `BorrowStopped`, as does whoever tries to until `again()`. */
    func hurry() {
        condition.lock()
        hurried = true
        condition.unlock()
        stopActive()
    }

    func again() {
        condition.lock()
        hurried = false
        condition.unlock()
    }

    private func checkLocked() throws {
        if closed || hurried { throw BorrowStopped() }
    }

    /** Waits [ms] milliseconds unless told to stop. */
    func pause(ms: Int64) throws {
        guard ms > 0 else {
            condition.lock()
            defer { condition.unlock() }
            try checkLocked()
            return
        }
        let deadline = Date().addingTimeInterval(Double(ms) / 1000.0)
        condition.lock()
        defer { condition.unlock() }
        while true {
            try checkLocked()
            let remaining = deadline.timeIntervalSinceNow
            if remaining <= 0 { return }
            condition.wait(until: deadline)
        }
    }

    func read(pieces: [BorrowPiece]) throws -> [Data] {
        guard !pieces.isEmpty else { return [] }
        var out: [Data] = []
        out.reserveCapacity(pieces.count)
        var i = 0
        while i < pieces.count {
            let end = min(i + BorrowRules.sideBySide, pieces.count)
            let batch = Array(pieces[i..<end])
            out.append(contentsOf: try ask(pieces: batch))
            i = end
        }
        return out
    }

    private func ask(pieces: [BorrowPiece]) throws -> [Data] {
        var tries = 0
        while true {
            do {
                return try once(pieces: pieces)
            } catch let refused as BorrowRefused {
                if refused == .blocked { condition.withLock { blocked = true } }
                throw refused
            } catch let stopped as BorrowStopped {
                throw stopped
            } catch {
                condition.lock()
                let stop = closed || hurried
                unreachable = [.cannotFindHost, .cannotConnectToHost, .dnsLookupFailed].contains((error as? URLError)?.code)
                condition.unlock()
                if stop { throw BorrowStopped() }
                tries += 1
                if tries > Self.retries {
                    if let io = error as? BorrowIOError { throw io }
                    throw BorrowIOError(error.localizedDescription)
                }
                let backoffMs = Int64(400) << (2 * tries - 2)
                try pause(ms: backoffMs)
            }
        }
    }

    /** Never the phone's own network. A name that can't be looked up now is asked for again, like any other lost connection. */
    fileprivate static func checkPlace(_ host: String) throws {
        switch NetGuard.place(host) {
        case .web: return
        case .own: throw BorrowRefused("the address is on a private network")
        case .unknown: throw URLError(.cannotFindHost)
        }
    }

    private func once(pieces: [BorrowPiece]) throws -> [Data] {
        let target = currentTarget()
        guard NetGuard.isWeb(target), let host = target.host, !host.isEmpty else {
            throw BorrowRefused("not a web address")
        }
        guard permits(target) else { throw BorrowRefused.blocked }
        if !allowPrivate { try Self.checkPlace(host) }
        let hostPace = paceProvider(host)
        while true {
            let wait = hostPace.ask()
            if wait == 0 { break }
            try pause(ms: wait)
        }

        let rangeHeader = "bytes=" + pieces.map { "\($0.at)-\($0.end - 1)" }.joined(separator: ",")
        let most = pieces.reduce(Int64(0)) { $0 + Int64($1.length) } + Int64(pieces.count) * 1024 + 64 * 1024

        var request = URLRequest(url: target)
        request.httpMethod = "GET"
        let allowedHeaders = NetGuard.headers(initialHeaders, from: initialURL, to: target)
        for (k, v) in allowedHeaders { request.setValue(v, forHTTPHeaderField: k) }
        if request.value(forHTTPHeaderField: "User-Agent") == nil {
            request.setValue(agent, forHTTPHeaderField: "User-Agent")
        }
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        request.setValue(rangeHeader, forHTTPHeaderField: "Range")

        let delegate = RangeDelegate(
            initialURL: target,
            initialHeaders: allowedHeaders,
            agent: agent,
            rangeHeader: rangeHeader,
            allowPrivate: allowPrivate,
            permits: permits,
            permitsName: permitsName,
            pace: paceProvider,
            maxBytes: most,
            maxRedirects: Self.maxRedirects
        )
        // (made while nobody can close it: a closed session takes no more requests)
        condition.lock()
        do {
            try checkLocked()
        } catch {
            condition.unlock()
            throw error
        }
        let task = session.dataTask(with: request)
        router.set(delegate, for: task)
        activeTask = task
        activeDelegate = delegate
        condition.unlock()

        defer {
            condition.lock()
            if activeTask === task {
                activeTask = nil
                activeDelegate = nil
            }
            condition.unlock()
            router.set(nil, for: task)
            task.cancel()
        }

        task.resume()
        let result = delegate.wait()

        condition.lock()
        let stopped = closed || hurried
        condition.unlock()
        if stopped { throw BorrowStopped() }

        let response = try result.get()
        condition.lock()
        lastStatus = response.statusCode
        unreachable = false
        condition.unlock()
        if response.statusCode != 206 {
            try refuse(statusCode: response.statusCode)
        }
        condition.lock()
        led = response.finalURL
        condition.unlock()
        return try take(response: response, pieces: pieces)
    }

    private func refuse(statusCode: Int) throws -> Never {
        // (a link that led somewhere can have run out: the first one leads to a new place)
        condition.lock()
        let hadLed = led != nil
        if hadLed && (400...499).contains(statusCode) && statusCode != 429 {
            led = nil
            condition.unlock()
            throw BorrowIOError("the link answered \(statusCode)")
        }
        condition.unlock()
        if (500...599).contains(statusCode) && statusCode != 503 {
            throw BorrowIOError("the link answered \(statusCode)")
        }
        throw BorrowRefused("the link answered \(statusCode)")
    }

    private func take(response: RangeResponse, pieces: [BorrowPiece]) throws -> [Data] {
        let all = response.data
        let parts: [(range: ClosedRange<Int64>, slice: Range<Int>)]
        if let boundary = Self.multipartBoundary(from: response.contentType) {
            parts = try parseParts(all: all, boundary: boundary)
        } else {
            guard let r = try parseRange(response.contentRange) else {
                throw BorrowRefused("no Content-Range")
            }
            parts = [(r, 0..<all.count)]
        }

        let fileSize = self.size
        guard fileSize > 0 else { throw BorrowRefused("unknown file size") }

        let base = all.startIndex
        return try pieces.map { piece in
            guard let found = parts.first(where: { $0.range.lowerBound <= piece.at && piece.at <= $0.range.upperBound }) else {
                if parts.count < pieces.count {
                    throw BorrowRefused("the link sends one piece at a time")
                }
                throw BorrowIOError("a piece is missing")
            }
            let end = min(piece.end, fileSize)
            guard end >= piece.at else { throw BorrowIOError("a piece was cut off") }
            let from = found.slice.lowerBound + Int(piece.at - found.range.lowerBound)
            let to = from + Int(end - piece.at)
            if from < 0 || to > found.slice.upperBound || end > found.range.upperBound + 1 {
                throw BorrowIOError("a piece was cut off")
            }
            return Data(all[(base + from)..<(base + to)])
        }
    }

    /** Extracts boundary from `multipart/byteranges; boundary=...` (with or without quotes). */
    static func multipartBoundary(from contentType: String?) -> String? {
        guard let ct = contentType, !ct.isEmpty else { return nil }
        let segments = ct.split(separator: ";").map { $0.trimmingCharacters(in: .whitespaces) }
        guard let first = segments.first?.lowercased(), first.hasPrefix("multipart/") else { return nil }
        for seg in segments.dropFirst() {
            let lower = seg.lowercased()
            if lower.hasPrefix("boundary=") {
                var val = String(seg.dropFirst("boundary=".count)).trimmingCharacters(in: .whitespaces)
                if val.count >= 2 && val.hasPrefix("\"") && val.hasSuffix("\"") {
                    val = String(val.dropFirst().dropLast())
                }
                return val.isEmpty ? nil : val
            }
        }
        return nil
    }

    /** `bytes 10-19/200`: which bytes, and the file's size. */
    private func parseRange(_ header: String?) throws -> ClosedRange<Int64>? {
        guard let header, let regex = Self.rangeRegex else { return nil }
        let ns = header as NSString
        guard let m = regex.firstMatch(in: header, range: NSRange(location: 0, length: ns.length)),
              let start = Int64(ns.substring(with: m.range(at: 1))),
              let end = Int64(ns.substring(with: m.range(at: 2))),
              let total = Int64(ns.substring(with: m.range(at: 3))),
              start >= 0, end >= start, end < total else {
            return nil
        }
        condition.lock()
        defer { condition.unlock() }
        // (another file by now: its index says nothing about this one)
        if knownSize >= 0 && knownSize != total { throw BorrowRefused("the link's file size changed") }
        knownSize = total
        return start...end
    }

    /** Each part's bytes in the file, and where they are in [all]. */
    private func parseParts(all: Data, boundary: String) throws -> [(range: ClosedRange<Int64>, slice: Range<Int>)] {
        let mark = Data(("--" + boundary).utf8)
        let bytes = [UInt8](all)
        let markBytes = [UInt8](mark)
        let blankBytes = [UInt8](Self.blankSeparator)
        var found: [(ClosedRange<Int64>, Range<Int>)] = []
        var at = Self.findBytes(in: bytes, what: markBytes, from: 0)
        while at >= 0 {
            let head = at + markBytes.count
            if head + 1 < bytes.count && bytes[head] == 0x2D && bytes[head + 1] == 0x2D { break }
            let textEnd = Self.findBytes(in: bytes, what: blankBytes, from: head)
            if textEnd < 0 { break }
            let headerText = String(bytes: bytes[head..<textEnd], encoding: .isoLatin1) ?? ""
            guard let range = try parseRange(headerText) else {
                throw BorrowIOError("a part without its range")
            }
            let from = textEnd + blankBytes.count
            let partLen = range.upperBound - range.lowerBound + 1
            if partLen < 0 || partLen > Int64(bytes.count - from) {
                throw BorrowIOError("a part was cut off")
            }
            let to = from + Int(partLen)
            found.append((range, from..<to))
            at = Self.findBytes(in: bytes, what: markBytes, from: to)
        }
        return found
    }

    private static func findBytes(in haystack: [UInt8], what: [UInt8], from: Int) -> Int {
        guard !what.isEmpty, from >= 0, haystack.count >= from + what.count else { return -1 }
        let limit = haystack.count - what.count
        let first = what[0]
        for i in from...limit {
            if haystack[i] == first {
                var match = true
                for j in 1..<what.count {
                    if haystack[i + j] != what[j] { match = false; break }
                }
                if match { return i }
            }
        }
        return -1
    }
}

private struct RangeResponse {
    let statusCode: Int
    let finalURL: URL
    let contentType: String?
    let contentRange: String?
    let data: Data
}

/** Hands what a session says about a request to whoever made that one. */
private final class RangeRouter: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var delegates: [Int: RangeDelegate] = [:]

    func set(_ delegate: RangeDelegate?, for task: URLSessionTask) {
        lock.lock()
        delegates[task.taskIdentifier] = delegate
        lock.unlock()
    }

    private func of(_ task: URLSessionTask) -> RangeDelegate? {
        lock.lock()
        defer { lock.unlock() }
        return delegates[task.taskIdentifier]
    }

    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
    ) {
        guard let one = of(task) else { return completionHandler(nil) }
        one.redirected(response, to: request, completionHandler: completionHandler)
    }

    func urlSession(
        _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        guard let one = of(dataTask) else { return completionHandler(.cancel) }
        one.answered(response, completionHandler: completionHandler)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        if of(dataTask)?.took(data) == false { dataTask.cancel() }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        of(task)?.completed(error)
    }

    func urlSession(_ session: URLSession, didBecomeInvalidWithError error: Error?) {
        lock.lock()
        let left = Array(delegates.values)
        delegates.removeAll()
        lock.unlock()
        for one in left { one.finish(.failure(error ?? BorrowStopped())) }
    }
}

private final class RangeDelegate: @unchecked Sendable {
    private var currentHeaders: [String: String]
    private let agent: String
    private let rangeHeader: String
    private let allowPrivate: Bool
    private let permits: @Sendable (URL) -> Bool
    private let permitsName: @Sendable (String) -> Bool
    private let pace: (String) -> BorrowPace
    private let maxBytes: Int64
    private let maxRedirects: Int

    private let done = DispatchSemaphore(value: 0)
    private let lock = NSLock()
    private var outcome: Result<RangeResponse, Error>?
    private var statusCode = 0
    private var finalURL: URL
    private var contentType: String?
    private var contentRange: String?
    private var buffer = Data()
    private var hops = 0

    init(
        initialURL: URL,
        initialHeaders: [String: String],
        agent: String,
        rangeHeader: String,
        allowPrivate: Bool,
        permits: @escaping @Sendable (URL) -> Bool,
        permitsName: @escaping @Sendable (String) -> Bool,
        pace: @escaping (String) -> BorrowPace,
        maxBytes: Int64,
        maxRedirects: Int
    ) {
        self.currentHeaders = initialHeaders
        self.agent = agent
        self.rangeHeader = rangeHeader
        self.allowPrivate = allowPrivate
        self.permits = permits
        self.permitsName = permitsName
        self.pace = pace
        self.maxBytes = maxBytes
        self.maxRedirects = maxRedirects
        self.finalURL = initialURL
    }

    func wait() -> Result<RangeResponse, Error> {
        done.wait()
        lock.lock()
        defer { lock.unlock() }
        return outcome ?? .failure(BorrowIOError("no response"))
    }

    func finish(_ result: Result<RangeResponse, Error>) {
        lock.lock()
        guard outcome == nil else {
            lock.unlock()
            return
        }
        outcome = result
        lock.unlock()
        done.signal()
    }

    /** Why it isn't followed is said before the session is told: else it hands over the redirect itself as the answer. */
    func redirected(_ response: HTTPURLResponse, to request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        let from = response.url ?? finalURL
        guard let to = request.url, NetGuard.isWeb(to), let host = to.host, !host.isEmpty else {
            finish(.failure(BorrowRefused("not a web address")))
            completionHandler(nil)
            return
        }
        if NetGuard.isDowngrade(from: from, to: to) {
            finish(.failure(BorrowRefused("a secure address led to one that isn't")))
            completionHandler(nil)
            return
        }
        let named = response.value(forHTTPHeaderField: "Content-Disposition")
        guard permits(to), named.map(permitsName) != false else {
            finish(.failure(BorrowRefused.blocked))
            completionHandler(nil)
            return
        }
        hops += 1
        if hops > maxRedirects {
            finish(.failure(BorrowRefused("too many redirects")))
            completionHandler(nil)
            return
        }
        // Headers dropped on a cross-origin hop stay dropped on all subsequent hops (NetGuard invariant).
        currentHeaders = NetGuard.headers(currentHeaders, from: from, to: to)
        var next = URLRequest(url: to)
        next.httpMethod = "GET"
        for (k, v) in currentHeaders { next.setValue(v, forHTTPHeaderField: k) }
        if next.value(forHTTPHeaderField: "User-Agent") == nil {
            next.setValue(agent, forHTTPHeaderField: "User-Agent")
        }
        next.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        next.setValue(rangeHeader, forHTTPHeaderField: "Range")
        finalURL = to
        let onward = next
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                if !self.allowPrivate { try BorrowLink.checkPlace(host) }
            } catch {
                self.finish(.failure(error))
                completionHandler(nil)
                return
            }
            // (a host counts every request, also the ones another led to)
            let hostPace = self.pace(host)
            while !self.over {
                let wait = hostPace.ask()
                if wait == 0 { return completionHandler(onward) }
                Thread.sleep(forTimeInterval: Double(min(wait, 100)) / 1000)
            }
            completionHandler(nil)
        }
    }

    private var over: Bool {
        lock.lock()
        defer { lock.unlock() }
        return outcome != nil
    }

    func answered(_ response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let http = response as? HTTPURLResponse else {
            finish(.failure(BorrowRefused("not an HTTP response")))
            completionHandler(.cancel)
            return
        }
        if let name = http.value(forHTTPHeaderField: "Content-Disposition"), !permitsName(name) {
            finish(.failure(BorrowRefused.blocked))
            completionHandler(.cancel)
            return
        }
        statusCode = http.statusCode
        if let u = http.url { finalURL = u }
        contentType = http.value(forHTTPHeaderField: "Content-Type")
        contentRange = http.value(forHTTPHeaderField: "Content-Range")
        guard statusCode == 206 else {
            finish(.success(RangeResponse(
                statusCode: statusCode,
                finalURL: finalURL,
                contentType: contentType,
                contentRange: contentRange,
                data: Data()
            )))
            completionHandler(.cancel)
            return
        }
        if http.expectedContentLength > maxBytes {
            finish(.failure(BorrowRefused("the link sent more than it was asked for")))
            completionHandler(.cancel)
            return
        }
        completionHandler(.allow)
    }

    /** False: it's more than was asked for. */
    func took(_ data: Data) -> Bool {
        if Int64(buffer.count + data.count) > maxBytes {
            finish(.failure(BorrowRefused("the link sent more than it was asked for")))
            return false
        }
        buffer.append(data)
        return true
    }

    func completed(_ error: Error?) {
        if let error {
            finish(.failure(error))
            return
        }
        finish(.success(RangeResponse(
            statusCode: statusCode,
            finalURL: finalURL,
            contentType: contentType,
            contentRange: contentRange,
            data: buffer
        )))
    }
}
