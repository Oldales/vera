import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if canImport(Darwin)
import Darwin
#elseif canImport(Glibc)
import Glibc
#endif

/**
 * The rules for addresses and headers that addons and web pages hand the app: which addresses it opens, which headers go
 * with them, and what a redirect may do. The player, downloads, subtitles, updates and the page (Page.swift) all use
 * these. Only Foundation, so they can be tested off a phone.
 */
enum NetGuard {

    enum Stop: LocalizedError, Equatable {
        case notWeb, downgrade, tooManyRedirects, privateAddress, tooBig, blockedMedia
        var errorDescription: String? {
            switch self {
            case .notWeb: "not a web address"
            case .downgrade: "a secure address led to one that isn't"
            case .tooManyRedirects: "too many redirects"
            case .privateAddress: "the address is on a private network"
            case .tooBig: "the answer is too big"
            case .blockedMedia: "That isn't available on this profile."
            }
        }
    }

    // MARK: - Addresses

    /** http or https (nothing that only starts like it), with a host */
    static func isWeb(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return false }
        return url.host?.isEmpty == false
    }

    /** [text] as a web address, or nil */
    static func webURL(_ text: String?) -> URL? {
        guard let text, let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)), isWeb(url) else { return nil }
        return url
    }

    static func isSameOrigin(_ a: URL, _ b: URL) -> Bool {
        func origin(_ url: URL) -> (String, String, Int) {
            let scheme = url.scheme?.lowercased() ?? ""
            return (scheme, url.host?.lowercased() ?? "", url.port ?? (scheme == "https" ? 443 : 80))
        }
        return origin(a) == origin(b)
    }

    /** From https to anything else */
    static func isDowngrade(from a: URL, to b: URL) -> Bool {
        a.scheme?.lowercased() == "https" && b.scheme?.lowercased() != "https"
    }

    // MARK: - Headers

    /** The connection's own headers: never an addon's to set */
    private static let forbidden: Set<String> = [
        "host", "content-length", "transfer-encoding", "connection", "proxy-connection", "upgrade", "te", "keep-alive",
        "trailer", "expect", "range",
    ]
    /** What may follow a redirect to another site: says what's asking, not who */
    private static let harmless: Set<String> = ["referer", "origin", "user-agent"]
    /** Given to mpv on their own, not in its comma-separated list (MPV.swift), so a comma in them is only a comma */
    private static let commaAllowed: Set<String> = ["referer", "user-agent"]

    /** RFC 7230's token */
    private static func isToken(_ name: String) -> Bool {
        !name.isEmpty && name.utf8.allSatisfy { c in
            (48...57).contains(c) || (65...90).contains(c) || (97...122).contains(c) || "!#$%&'*+-.^_`|~".utf8.contains(c)
        }
    }

    /**
     * An addon's headers, without any that could add another header or steer the connection. (Bytes, not characters: Swift
     * counts "\r\n" as one character that's neither "\r" nor "\n".)
     */
    static func sanitize(_ headers: [String: String]) -> [String: String] {
        var out: [String: String] = [:]
        var seen: Set<String> = []
        // (sorted: of two that differ only in case, always the same one stays)
        for (rawName, rawValue) in headers.sorted(by: { $0.key < $1.key }) {
            guard rawName.utf8.allSatisfy({ $0 >= 32 }), rawValue.utf8.allSatisfy({ (32...126).contains($0) }) else { continue }
            let name = rawName.trimmingCharacters(in: .whitespaces)
            let value = rawValue.trimmingCharacters(in: .whitespaces)
            let key = name.lowercased()
            guard isToken(name), !value.isEmpty, !forbidden.contains(key) else { continue }
            // (a last backslash would swallow the comma after it in mpv's list)
            if !commaAllowed.contains(key), value.contains(",") || value.hasSuffix("\\") { continue }
            guard seen.insert(key).inserted else { continue }
            out[name] = value
        }
        return out
    }

    /** The page's headers object (values that aren't text are dropped), sanitized */
    static func sanitize(_ headers: JSON?) -> [String: String] {
        sanitize((headers ?? [:]).compactMapValues { $0 as? String })
    }

    static func harmlessOnly(_ headers: [String: String]) -> [String: String] {
        headers.filter { harmless.contains($0.key.lowercased()) }
    }

    /** What's left of [headers] once [from] has led to [to]: all on the same site, who's asking stays behind on another,
     * nothing at all when https led to http */
    static func headers(_ headers: [String: String], from: URL, to: URL) -> [String: String] {
        if isDowngrade(from: from, to: to) { return [:] }
        return isSameOrigin(from, to) ? headers : harmlessOnly(headers)
    }

    // MARK: - Private networks

    static func isPrivate(v4 ip: UInt32) -> Bool {
        let nets: [(UInt32, UInt32)] = [
            (0x0000_0000, 8),   // this network
            (0x0A00_0000, 8),   // 10/8
            (0x6440_0000, 10),  // 100.64/10, shared (CGNAT, Tailscale)
            (0x7F00_0000, 8),   // loopback
            (0xA9FE_0000, 16),  // link-local
            (0xAC10_0000, 12),  // 172.16/12
            (0xC000_0000, 24),  // 192.0.0/24
            (0xC0A8_0000, 16),  // 192.168/16
            (0xE000_0000, 4),   // multicast
            (0xF000_0000, 4),   // reserved, broadcast
        ]
        return nets.contains { net, bits in (ip ^ net) >> (32 - bits) == 0 }
    }

    /** [b]: the address's 16 bytes */
    static func isPrivate(v6 b: [UInt8]) -> Bool {
        guard b.count == 16 else { return true }
        func v4(_ at: Int) -> UInt32 { b[at..<(at + 4)].reduce(0) { $0 << 8 | UInt32($1) } }
        if b[0] == 0xFE && b[1] >= 0x80 { return true }     // link-local fe80::/10, old site-local fec0::/10
        if b[0] & 0xFE == 0xFC || b[0] == 0xFF { return true } // unique local fc00::/7, multicast
        // An IPv4 address inside: ::a.b.c.d (:: and ::1 with it) and ::ffff:a.b.c.d
        if b[0..<10].allSatisfy({ $0 == 0 }), (b[10] == 0 && b[11] == 0) || (b[10] == 0xFF && b[11] == 0xFF) { return isPrivate(v4: v4(12)) }
        // 64:ff9b::/96 (how an IPv6-only mobile network reaches IPv4), its private range 64:ff9b:1::/48, and 6to4
        if b[0] == 0, b[1] == 0x64, b[2] == 0xFF, b[3] == 0x9B {
            return b[4..<12].allSatisfy { $0 == 0 } ? isPrivate(v4: v4(12)) : true
        }
        if b[0] == 0x20, b[1] == 0x02 { return isPrivate(v4: v4(2)) }
        return false
    }

    /** What looking up a name says */
    enum Place { case web, own, unknown }

    /**
     * Whether [host] is this phone, or anything on its own network, looked up as a connection would. A name that can't be
     * looked up counts as one. Slow (DNS): never on the main thread
     */
    static func isPrivateHost(_ host: String) -> Bool { place(host) != .web }

    /** [isPrivateHost], telling apart a name that can't be looked up now, as without a connection */
    static func place(_ host: String) -> Place {
        var h = host.trimmingCharacters(in: CharacterSet(charactersIn: "[] ")).lowercased()
        if let zone = h.firstIndex(of: "%") { h = String(h[..<zone]) }
        while h.hasSuffix(".") { h.removeLast() }
        if h.isEmpty || h == "localhost" || h.hasSuffix(".localhost") || h.hasSuffix(".local") { return .own }
        var hints = addrinfo()
        hints.ai_family = AF_UNSPEC
        #if canImport(Glibc)
        hints.ai_socktype = Int32(SOCK_STREAM.rawValue)
        #else
        hints.ai_socktype = SOCK_STREAM
        #endif
        var found: UnsafeMutablePointer<addrinfo>?
        guard getaddrinfo(h, nil, &hints, &found) == 0, let first = found else { return .unknown }
        defer { freeaddrinfo(first) }
        var next: UnsafeMutablePointer<addrinfo>? = first
        while let info = next?.pointee {
            next = info.ai_next
            guard let address = info.ai_addr else { continue }
            let raw = UnsafeRawPointer(address)
            if info.ai_family == AF_INET, Int(info.ai_addrlen) >= MemoryLayout<sockaddr_in>.size {
                if isPrivate(v4: UInt32(bigEndian: raw.loadUnaligned(as: sockaddr_in.self).sin_addr.s_addr)) { return .own }
            } else if info.ai_family == AF_INET6, Int(info.ai_addrlen) >= MemoryLayout<sockaddr_in6>.size {
                let bytes = withUnsafeBytes(of: raw.loadUnaligned(as: sockaddr_in6.self).sin6_addr) { Array($0) }
                if isPrivate(v6: bytes) { return .own }
            }
        }
        return .web
    }

    /** [isPrivateHost], off the caller's thread */
    static func looksPrivate(_ url: URL) async -> Bool {
        guard let host = url.host else { return true }
        return await withCheckedContinuation { answer in
            DispatchQueue.global(qos: .userInitiated).async { answer.resume(returning: isPrivateHost(host)) }
        }
    }

    // MARK: - Following redirects ahead of mpv and iOS's downloads

    /** Where an address leads, and what to ask it with */
    struct Target: Equatable {
        var url: URL
        var headers: [String: String]
    }

    /** Asks an address where it leads: the address its redirect names, or nil when it answers itself */
    typealias Ask = @Sendable (_ request: URLRequest, _ seconds: Double) async throws -> URL?

    /**
     * Follows [url]'s redirects before something that would send every header to every stop of them (mpv, a background
     * download). [headers]: sanitized ones; those that say who's asking are dropped on the way to another site and never
     * come back. When a stop doesn't answer, it's returned with harmless headers only: what's after it isn't known.
     * Throws for a redirect from https to http, one to something that isn't the web, and more than [hops] of them.
     */
    static func follow(_ url: URL, headers: [String: String], hops: Int = 5, within seconds: Double = 15,
                       permits: (@Sendable (URL) -> Bool)? = nil, ask: Ask = NetGuard.ask) async throws -> Target {
        guard isWeb(url) else { throw Stop.notWeb }
        var at = Target(url: url, headers: headers)
        let end = Date().addingTimeInterval(seconds)
        for hop in 0...hops {
            try Task.checkCancellation()
            guard permits?(at.url) != false else { throw Stop.blockedMedia }
            var request = URLRequest(url: at.url)
            for (name, value) in at.headers { request.setValue(value, forHTTPHeaderField: name) }
            // (a byte, not HEAD: many stream servers don't answer HEAD)
            request.setValue("bytes=0-0", forHTTPHeaderField: "Range")
            let next: URL?
            do {
                let left = end.timeIntervalSinceNow
                guard left > 0 else { throw URLError(.timedOut) }
                // Some hosts drop one-byte requests. Retry once without Range, still checking the
                // response headers and any new destination, within the original deadline.
                do {
                    next = try await ask(request, permits == nil ? left : left * 0.6)
                } catch let stop as Stop {
                    throw stop
                } catch {
                    try Task.checkCancellation()
                    let remaining = end.timeIntervalSinceNow
                    guard permits != nil, remaining > 0 else { throw error }
                    request.setValue(nil, forHTTPHeaderField: "Range")
                    next = try await ask(request, remaining)
                }
            } catch let stop as Stop {
                throw stop
            } catch {
                try Task.checkCancellation()
                if permits != nil { throw error }
                print("[dx.bi] a stream's address couldn't be checked: \((error as NSError).domain) \((error as NSError).code)")
                return Target(url: at.url, headers: harmlessOnly(at.headers))
            }
            guard let next else { return at }
            guard hop < hops else { break }
            guard isWeb(next) else { throw Stop.notWeb }
            guard !isDowngrade(from: at.url, to: next) else { throw Stop.downgrade }
            at = Target(url: next, headers: self.headers(at.headers, from: at.url, to: next))
        }
        throw Stop.tooManyRedirects
    }

    static let ask: Ask = mediaAsk { _ in true }

    static func mediaAsk(permitsName: @escaping @Sendable (String) -> Bool) -> Ask {
        { request, seconds in
            let answer = try await NetLoad.run(request, .init(redirects: nil, limit: 0, seconds: seconds))
            if let name = answer.disposition, !permitsName(name) { throw Stop.blockedMedia }
            return [301, 302, 303, 307, 308].contains(answer.status) ? answer.location : nil
        }
    }
}

/**
 * One request with its own rules: how many redirects (none from https to http, or to anything but the web), how much of an
 * answer, and whether it may reach the phone's own network. It carries no cookies or passwords of the app's, and keeps
 * nothing.
 */
final class NetLoad: NSObject, URLSessionDataDelegate, @unchecked Sendable {

    struct Rules {
        /** nil: not followed, the redirect itself is the answer */
        var redirects: Int?
        /** The most bytes read; more fails it. 0: only the status and headers are wanted */
        var limit: Int
        var blockPrivate = false
        var seconds: Double = 15
        /** Never over mobile data, a hotspot or with Low Data Mode on, not even for the moment it takes to notice the change */
        var freeOnly = false
    }

    struct Answer {
        var status: Int
        /** Who answered, after any redirects */
        var url: URL
        /** Where its redirect leads, when that wasn't followed */
        var location: URL?
        var disposition: String?
        /** Empty unless the status is a good one (200-299) */
        var data = Data()
        /** Which part of the whole this is, as the server says it (`Content-Range`) */
        var range: String?
    }

    private let rules: Rules
    private var request: URLRequest
    private let lock = NSLock()
    private var waiting: CheckedContinuation<Answer, Error>?
    private var session: URLSession?
    private var result: Result<Answer, Error>?
    private var answer: Answer?
    private var hops = 0

    private init(_ request: URLRequest, _ rules: Rules) {
        self.request = request
        self.rules = rules
    }

    static func run(_ request: URLRequest, _ rules: Rules) async throws -> Answer {
        guard let url = request.url, NetGuard.isWeb(url) else { throw NetGuard.Stop.notWeb }
        if rules.blockPrivate, await NetGuard.looksPrivate(url) { throw NetGuard.Stop.privateAddress }
        try Task.checkCancellation()
        let load = NetLoad(request, rules)
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { load.start($0) }
        } onCancel: {
            load.finish(.failure(CancellationError()))
        }
    }

    private func start(_ continuation: CheckedContinuation<Answer, Error>) {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = rules.seconds
        config.timeoutIntervalForResource = rules.seconds
        #if canImport(Darwin)
        config.allowsExpensiveNetworkAccess = !rules.freeOnly
        config.allowsConstrainedNetworkAccess = !rules.freeOnly
        #endif
        // (what mpv calls itself: MPV.swift)
        config.httpAdditionalHeaders = ["User-Agent": "Mozilla/5.0 dx.bi"]
        let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        // (cancelled before it began: finish has the result already)
        let early: Result<Answer, Error>? = lock.withLock {
            if result == nil { waiting = continuation; self.session = session }
            return result
        }
        if let early {
            session.invalidateAndCancel()
            return continuation.resume(with: early)
        }
        session.dataTask(with: request).resume()
    }

    /** The first result counts; the request stops there */
    private func finish(_ outcome: Result<Answer, Error>) {
        let (continuation, session): (CheckedContinuation<Answer, Error>?, URLSession?) = lock.withLock {
            guard result == nil else { return (nil, nil) }
            result = outcome
            defer { waiting = nil; self.session = nil }
            return (waiting, self.session)
        }
        session?.invalidateAndCancel()
        continuation?.resume(with: outcome)
    }

    // MARK: - Its delegate (URLSession calls these one at a time)

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        guard let from = request.url, let to = newRequest.url else {
            completionHandler(nil)
            return finish(.failure(NetGuard.Stop.notWeb))
        }
        guard let most = rules.redirects else {
            completionHandler(nil)
            return finish(.success(Answer(status: response.statusCode, url: from, location: to)))
        }
        hops += 1
        let stop: NetGuard.Stop? = !NetGuard.isWeb(to) ? .notWeb
            : NetGuard.isDowngrade(from: from, to: to) ? .downgrade
            : hops > most ? .tooManyRedirects : nil
        if let stop {
            completionHandler(nil)
            return finish(.failure(stop))
        }
        // Its own headers again, not iOS's copy of them: only what may go on from here
        var next = URLRequest(url: to)
        next.httpMethod = newRequest.httpMethod
        for (name, value) in NetGuard.headers(request.allHTTPHeaderFields ?? [:], from: from, to: to) { next.setValue(value, forHTTPHeaderField: name) }
        request = next
        guard rules.blockPrivate else { return completionHandler(next) }
        let onward = next
        DispatchQueue.global(qos: .userInitiated).async {
            if NetGuard.isPrivateHost(to.host ?? "") {
                completionHandler(nil)
                self.finish(.failure(NetGuard.Stop.privateAddress))
            } else {
                completionHandler(onward)
            }
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let http = response as? HTTPURLResponse, let url = http.url ?? request.url else {
            completionHandler(.cancel)
            return finish(.failure(NetGuard.Stop.notWeb))
        }
        let head = Answer(
            status: http.statusCode, url: url, disposition: http.value(forHTTPHeaderField: "Content-Disposition"),
            range: http.value(forHTTPHeaderField: "Content-Range")
        )
        guard rules.limit > 0, (200..<300).contains(http.statusCode) else {
            completionHandler(.cancel)
            return finish(.success(head))
        }
        guard http.expectedContentLength <= Int64(rules.limit) else {
            completionHandler(.cancel)
            return finish(.failure(NetGuard.Stop.tooBig))
        }
        answer = head
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard answer != nil else { return }
        // (counted as it arrives, unpacked: a small gzip can hold a huge file)
        guard (answer?.data.count ?? 0) + data.count <= rules.limit else { return finish(.failure(NetGuard.Stop.tooBig)) }
        answer?.data.append(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let error { return finish(.failure(error)) }
        finish(answer.map { .success($0) } ?? .failure(URLError(.badServerResponse)))
    }
}
