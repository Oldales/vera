import Foundation

/**
 * Sends the shared engine's requests, one address at a time. Where a request may go on to, which headers go along and what's
 * kept is decided in the engine (`tv/engine-ios/src/nativeMain/kotlin/vera/VeraHttp.kt`, the same rules as Android's), so
 * nothing here follows a redirect or keeps anything: no cookies, no passwords, no copies.
 */
final class SharedWire: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    struct Ask {
        var url: String
        var headers: [String: String] = [:]
        /** A JSON body; nil: a GET */
        var post: String?
        /** For all of it, from the first byte sent to the last one read */
        var seconds: Double
        /** More than this fails it */
        var limit: Int
        /** The body isn't wanted */
        var statusOnly = false
    }

    struct Answer: Equatable {
        var status: Int
        var body = ""
        var location: String?
        var cacheControl: String?
    }

    /** In the words the engine's problem log uses */
    enum Failure: String, Error {
        case tooLarge = "too large"
        case timedOut = "timed out"
        case noConnection = "no connection"
        case noAnswer = "no answer"
    }

    typealias Done = @Sendable (Result<Answer, Failure>) -> Void

    private final class Load {
        let ask: Ask
        let done: Done
        var head: Answer?
        var charset: String?
        var data = Data()
        var clock: DispatchWorkItem?

        init(_ ask: Ask, _ done: @escaping Done) {
            self.ask = ask
            self.done = done
        }
    }

    private static let work = DispatchQueue(label: "vera.wire", qos: .userInitiated, attributes: .concurrent)

    private let lock = NSLock()
    private var loads: [Int: Load] = [:]
    private var session: URLSession!

    override init() {
        super.init()
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        // (as many at once as Android's: maxRequestsPerHost in its VeraHttp.kt)
        config.httpMaximumConnectionsPerHost = 12
        session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
    }

    /** Lets go of its connections (URLSession keeps its delegate until then) */
    func close() { session.invalidateAndCancel() }

    /** [done] is called once, off the main thread. Call what it returns to stop */
    func send(_ ask: Ask, _ done: @escaping Done) -> @Sendable () -> Void {
        guard let url = NetGuard.webURL(ask.url) else {
            Self.work.async { done(.failure(.noAnswer)) }
            return {}
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: ask.seconds)
        request.httpShouldHandleCookies = false
        for (name, value) in ask.headers { request.setValue(value, forHTTPHeaderField: name) }
        if let post = ask.post {
            request.httpMethod = "POST"
            request.httpBody = Data(post.utf8)
            request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        }
        let task = session.dataTask(with: request)
        let load = Load(ask, done)
        // (its own clock: URLSession's starts again with every byte that comes in)
        let clock = DispatchWorkItem { [weak self] in self?.end(task, .timedOut) }
        load.clock = clock
        lock.withLock { loads[task.taskIdentifier] = load }
        Self.work.asyncAfter(deadline: .now() + ask.seconds, execute: clock)
        task.resume()
        return { [weak self] in self?.end(task, .noAnswer) }
    }

    /** The first end counts. Without a [failure], what was read is the answer */
    private func end(_ task: URLSessionTask, _ failure: Failure? = nil) {
        guard let load = lock.withLock({ loads.removeValue(forKey: task.taskIdentifier) }) else { return }
        load.clock?.cancel()
        if failure != nil || load.ask.statusOnly { task.cancel() }
        // (reading a large answer's text needn't hold up the others')
        Self.work.async {
            if let failure { return load.done(.failure(failure)) }
            guard var answer = load.head else { return load.done(.failure(.noAnswer)) }
            answer.body = Self.text(load.data, load.charset)
            load.done(.success(answer))
        }
    }

    private func load(_ task: URLSessionTask) -> Load? { lock.withLock { loads[task.taskIdentifier] } }

    /** UTF-8 unless the site says otherwise, as OkHttp reads it. (One bad letter mustn't lose the rest) */
    static func text(_ data: Data, _ charset: String?) -> String {
        if let charset, charset.lowercased() != "utf-8" {
            let known = CFStringConvertIANACharSetNameToEncoding(charset as CFString)
            if known != kCFStringEncodingInvalidId,
               let text = String(data: data, encoding: String.Encoding(rawValue: CFStringConvertEncodingToNSStringEncoding(known))) { return text }
        }
        let mark: [UInt8] = [0xEF, 0xBB, 0xBF]
        return String(decoding: data.starts(with: mark) ? data.dropFirst(3) : data, as: UTF8.self)
    }

    // MARK: - Its delegate (URLSession calls these one at a time)

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        // (the redirect itself is then the answer)
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let load = load(dataTask) else { return completionHandler(.cancel) }
        guard let http = response as? HTTPURLResponse else {
            completionHandler(.cancel)
            return end(dataTask, .noAnswer)
        }
        load.head = Answer(status: http.statusCode, location: http.value(forHTTPHeaderField: "Location"), cacheControl: http.value(forHTTPHeaderField: "Cache-Control"))
        load.charset = http.textEncodingName
        if load.ask.statusOnly {
            completionHandler(.cancel)
            return end(dataTask)
        }
        guard http.expectedContentLength <= Int64(load.ask.limit) else {
            completionHandler(.cancel)
            return end(dataTask, .tooLarge)
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let load = load(dataTask) else { return }
        // (counted as it arrives, unpacked: a small gzip can hold a huge file)
        guard load.data.count + data.count <= load.ask.limit else { return end(dataTask, .tooLarge) }
        load.data.append(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let error else { return end(task) }
        end(task, (error as? URLError)?.code == .timedOut ? .timedOut : .noConnection)
    }
}
