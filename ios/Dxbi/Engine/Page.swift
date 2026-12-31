import Darwin
import Foundation
import UIKit
import WebKit

/**
 * Stremio's web app, running out of sight: it does Stremio's work (account, addons, library, finding
 * streams, watch progress) with dx.bi's plugin, and the app's screens show it. The same page and the
 * same scripts as the Android apps (dxbi-tv.js, dxbi-engine.js, dxbi.plugin.js).
 *
 * Android gives the page a `DxbiTV` object it can call and get answers from straight away; a
 * WKWebView can only post messages. So the page gets a stand-in `DxbiTV` (below) that answers from
 * what the app wrote into the page (settings, the plugin, the player's state) and posts the rest.
 *
 * To the page: `window.__dxbiEngine.handle({id, op, args})`, run by [send].
 * From it: `{type: "reply", id, ok, data | error}`, `{type: "state", field, data}` for each watched
 * model as it changes, `{type: "event", event, args}` and `{type: "ready"}`.
 */
@MainActor
final class Page: NSObject {

    static let origin = "https://vera-web-cxg.pages.dev"
    static let home = URL(string: "https://vera-web-cxg.pages.dev/")!
    static let parkedHome = URL(string: "https://vera-web-cxg.pages.dev/#/dxbi")!

    struct Failure: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    let webView: WKWebView
    private var ids = 0
    private var pending: [Int: CheckedContinuation<Any?, Error>] = [:]
    private var watched: [String] = []

    /** Stremio's core is up (it starts again with the page) */
    var onReady: (() -> Void)?
    var onGone: (() -> Void)?
    var onState: ((String, JSON?) -> Void)?
    /** Settled addon descriptors snapshot (`type: "addons"` side channel) */
    var onAddons: ((JSON?) -> Void)?
    /** Permanent listener for page events (set once by `Stremio`; never cleared by temporary listeners like `signIn`). */
    var onPageEvent: ((String, JSON?) -> Void)?
    /** Temporary single-slot event listener (e.g. `signIn`); clearing it leaves `onPageEvent` intact. */
    var onEvent: ((String, JSON?) -> Void)?
    /** dxbi-tv.js handing a stream to the player (the play payload), and the watch party steering it */
    var onPlay: ((String) -> Void)?
    var onControl: ((JSON) -> Void)?
    /** What was to play behind the player's cover isn't coming: the cover's own number */
    var onNextEnd: ((Int) -> Void)?
    var onToast: ((String) -> Void)?
    var onServersFound: (() -> Void)?

    override init() {
        SavedSettings.moveSecrets()
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        // Nothing in the page plays by itself (its own player, sounds): it would take over the lock
        // screen's Now Playing and play sound nobody asked for. The app's player does the playing
        config.mediaTypesRequiringUserActionForPlayback = .all
        // (nor does its hidden video go into picture in picture or to AirPlay in place of the app's)
        config.allowsPictureInPictureMediaPlayback = false
        config.allowsAirPlayForMediaPlayback = false
        config.websiteDataStore = .default()
        webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 400, height: 800), configuration: config)
        super.init()
        let controller = config.userContentController
        controller.add(WeakHandler(self), name: "dxbi")
        giveStartScript()
        webView.navigationDelegate = self
        VeraShared.shared.engine.join(self, posterPx: Self.posterPx)
        webView.isOpaque = false
        webView.backgroundColor = .black
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        // Stremio's web app is made for a computer's browser. dxbi-tv/ tells dx.bi it runs in the app,
        // as on Android (no intro, the app's own player…)
        webView.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15 dxbi-tv/\(Self.version) dxbi-ios"
        #if DEBUG
        webView.isInspectable = true
        #endif
        #if DEBUG && targetEnvironment(simulator)
        if let fixture = VeraFixture.current {
            fixture.start(self)
            return
        }
        #endif
        webView.load(URLRequest(url: Self.parkedHome))
        // the clock changes (daylight saving, travelling) while the app is away
        NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.js("window.__dxbiIos && (window.__dxbiIos.utcOffset = \(Self.utcOffset))") }
        }
    }

    static var utcOffset: Int { TimeZone.current.secondsFromGMT() / 60 }

    /** The phone's model identifier (iPhone17,1) */
    static var model: String {
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    }

    static var version: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0" }

    // MARK: - What the page is given before it starts

    private func resource(_ name: String) -> String {
        guard let url = Bundle.main.url(forResource: name, withExtension: nil), let text = try? String(contentsOf: url, encoding: .utf8) else { return "" }
        return text
    }

    /** What the page runs before anything of its own, with the settings as they are now */
    private func giveStartScript() {
        let controller = webView.configuration.userContentController
        controller.removeAllUserScripts()
        controller.addUserScript(WKUserScript(source: startScript(), injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    private func startScript() -> String {
        let device: JSON = [
            "app": Self.version,
            // (reports show this: the model, e.g. iPhone17,1, and that it's the iPhone app)
            "device": "\(Self.model) · dx.bi for iPhone",
            "ios": UIDevice.current.systemVersion,
            "phone": true,
        ]
        let shim = """
        (function () {
          if (window.DxbiTV) return;
          // No Web Audio in the page: a page with an audio context makes iOS set the app's sound to
          // "ambient", and an app like that can't be Now Playing (the lock screen and Control Centre
          // said Not Playing). The page has nothing to play on an iPhone anyway: the app's player
          // plays (dx.bi's sound effects and party chimes do without one)
          for (const name of ["AudioContext", "webkitAudioContext", "OfflineAudioContext", "webkitOfflineAudioContext"]) {
            try { Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false }); } catch (_) {}
          }
          const post = (message) => { try { window.webkit.messageHandlers.dxbi.postMessage(message); } catch (_) {} };
          const ios = (window.__dxbiIos = { settings: \(Json.encode(SavedSettings.all())), plugin: \(Json.quote(resource("dxbi.plugin.js"))), active: "", pendingClose: "", utcOffset: \(Self.utcOffset) });
          window.__veraLogApp = /iPad/.test(navigator.userAgent) || navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform) ? "iPad" : "iPhone";
          window.DxbiTV = {
            pluginSource: () => { const p = ios.plugin; ios.plugin = ""; return p || ""; },
            getSettings: (t, plugin) => JSON.stringify(ios.settings[plugin] || {}),
            saveSetting: (t, plugin, key, valueJson) => {
              const all = (ios.settings[plugin] = ios.settings[plugin] || {});
              try { all[key] = JSON.parse(valueJson); } catch (_) { all[key] = valueJson; }
              post({ op: "saveSetting", plugin, key, value: valueJson });
            },
            play: (t, json) => post({ op: "play", json }),
            activePlayback: () => ios.active || "",
            takePendingClose: () => { const c = ios.pendingClose; ios.pendingClose = ""; return c || ""; },
            control: (t, json) => post({ op: "control", json }),
            openExternal: (t, url) => post({ op: "openExternal", url }),
            toast: (t, text) => post({ op: "toast", text }),
            engine: (t, json) => post({ op: "engine", json }),
            findServers: () => post({ op: "findServers" }),
            // Whether the streaming server answers (the page itself isn't allowed to reach an http:// one)
            serverUp: (t, url) => new Promise((resolve) => {
              const id = (ios.asked = (ios.asked || 0) + 1);
              (ios.answers = ios.answers || {})[id] = resolve;
              post({ op: "serverUp", id, url });
              setTimeout(() => { if (ios.answers[id]) { delete ios.answers[id]; resolve(false); } }, 8000);
            }),
            deviceInfo: () => \(Json.quote(Json.encode(device))),
            // minutes ahead of UTC on the phone's own clock (the plugin's deviceClock: times as the phone shows them)
            utcOffset: () => ios.utcOffset,
            isPhone: () => true,
            version: () => \(Json.quote(Self.version)),
            veraProbeStream: (t, id, url, headersJson, timeoutMs) => {
              let headers = {};
              if (typeof headersJson === "string" && headersJson) {
                try { const h = JSON.parse(headersJson); if (h && typeof h === "object") headers = h; } catch (_) {}
              }
              post({ op: "veraProbeStream", id: String(id || ""), url: String(url || ""), headers, timeoutMs: Number(timeoutMs) || 5500 });
            },
            veraCheckUpdates: () => post({ op: "veraCheckUpdates" }),
            veraNextEnd: (t, nextToken) => post({ op: "veraNextEnd", nextToken: Number(nextToken) || 0 }),
            // (no torrentUrl: an iPhone can't download torrents itself; a streaming server plays them)
          };
        })();
        """
        return [shim, resource("dxbi-tv.js"), resource("dxbi-engine.js")].joined(separator: "\n;\n")
    }

    // MARK: - Running things in the page

    func js(_ script: String) {
        // (only ever in Stremio's own page: what's said to it can hold keys, PINs and addresses)
        guard let url = webView.url, Self.isStremioPageURL(url) else { return }
        webView.evaluateJavaScript(script, completionHandler: nil)
    }

    /** Asks the page for something and waits for its answer (a JSON object, array, string, number… or nil) */
    func call(_ op: String, _ args: JSON = [:], timeout: Double = 20) async throws -> Any? {
        #if DEBUG && targetEnvironment(simulator)
        if let fixture = VeraFixture.current { return try await fixture.call(op, args, timeout: timeout) }
        #endif
        ids += 1
        let id = ids
        return try await withCheckedThrowingContinuation { continuation in
            pending[id] = continuation
            send(op, args, id: id)
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(timeout))
                self?.pending.removeValue(forKey: id)?.resume(throwing: Failure(message: "The page didn't answer"))
            }
        }
    }

    /** Fire and forget */
    func send(_ op: String, _ args: JSON = [:], id: Int = 0) {
        let message: JSON = ["id": id, "op": op, "args": args]
        js("window.__dxbiEngine && window.__dxbiEngine.handle(\(Json.encode(message)))")
    }

    /** Keeps [field] coming as it changes (onState) */
    func watch(_ field: String) {
        guard !watched.contains(field) else { return }
        watched.append(field)
        send("watch", ["fields": watched])
    }

    /** Delivers a page event to both the permanent listener (`onPageEvent`) and any active temporary listener (`onEvent`). */
    func dispatchEvent(_ event: String, args: JSON?) {
        onPageEvent?(event, args)
        onEvent?(event, args)
    }

    private func engineMessage(_ text: String) {
        // The shared engine's own, read there and not on the main thread (an account's addons can be a long list)
        if text.hasPrefix(#"{"type":"addons""#) || text.hasPrefix(#"{"type":"rules""#) {
            if text.hasPrefix(#"{"type":"addons""#), let message = Json.decode(text) as? JSON {
                onAddons?(message.object("data"))
            }
            return VeraShared.shared.pageSaid(text)
        }
        guard let message = Json.decode(text) as? JSON else { return }
        switch message.string("type") {
        case "reply":
            guard let answer = pending.removeValue(forKey: message.int("id")) else { return }
            if message.bool("ok") {
                let data = message["data"]
                answer.resume(returning: data is NSNull ? nil : data)
            } else {
                answer.resume(throwing: Failure(message: message.text("error") ?? "the page couldn't do that"))
            }
        case "state":
            if message.string("field") == "ctx" { VeraShared.shared.account(message.object("data")) }
            onState?(message.string("field"), message.object("data"))
        case "ready":
            // a page that started again has forgotten what was watched
            if !watched.isEmpty { send("watch", ["fields": watched]) }
            VeraShared.shared.pageIs(ready: true)
            onReady?()
        case "event":
            dispatchEvent(message.string("event"), args: message.object("args"))
        default:
            break
        }
    }

    private func saveSetting(plugin: String, key: String, valueJson: String) {
        if !SavedSettings.save(plugin: plugin, key: key, value: Json.decode(valueJson)) {
            onToast?("This iPhone couldn't save that API key. It works until Vera closes.")
        }
        if plugin == "dxbi" { VeraShared.shared.settingsChanged() }
    }

    /**
     * Stremio's streaming server at [address] answers (its settings, as Stremio asks for them). Only its own answer
     * counts: a redirect isn't followed, and nothing over 64 KB is read
     */
    nonisolated static func serverAnswers(_ address: String) async -> Bool {
        guard let base = URL(string: address.hasSuffix("/") ? address : address + "/"),
              base.scheme == "http" || base.scheme == "https" else { return false }
        var request = URLRequest(url: base.appending(path: "settings"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 6)
        request.httpMethod = "GET"
        guard let answer = try? await NetLoad.run(request, .init(redirects: nil, limit: 64 * 1024, seconds: 6)),
              (200...299).contains(answer.status),
              let json = (try? JSONSerialization.jsonObject(with: answer.data)) as? [String: Any],
              json["values"] is [String: Any] else { return false }
        return true
    }

    private nonisolated static let allowedExternalSchemes: Set<String> = ["http", "https", "mailto"]

    nonisolated static func isAllowedExternalURL(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), allowedExternalSchemes.contains(scheme) else { return false }
        if scheme == "http" || scheme == "https" {
            guard let host = url.host, !host.isEmpty else { return false }
        }
        return true
    }

    nonisolated static func isStremioPageURL(_ url: URL) -> Bool {
        url.scheme?.lowercased() == "https" &&
            url.host == "vera-web-cxg.pages.dev" &&
            (url.port == nil || url.port == 443)
    }

    enum Going { case stay, outside, nowhere }

    /** Where a link may go: [url] in the page's own window ([mainFrame]) or in something it embeds, like a trailer */
    nonisolated static func going(to url: URL?, mainFrame: Bool) -> Going {
        guard let url, let scheme = url.scheme?.lowercased() else { return .nowhere }
        if mainFrame {
            if isStremioPageURL(url) { return .stay }
            return isAllowedExternalURL(url) ? .outside : .nowhere
        }
        // (about:blank is how an empty frame starts; about:srcdoc is a page written by whoever made the frame)
        if scheme == "about" { return url.absoluteString.lowercased() == "about:blank" ? .stay : .nowhere }
        return ["http", "https", "blob", "data"].contains(scheme) ? .stay : .nowhere
    }

    fileprivate func received(_ message: WKScriptMessage) {
        // Only Stremio's own page over HTTPS, not a trailer or anything else it embeds
        guard message.frameInfo.isMainFrame,
              message.frameInfo.securityOrigin.`protocol`.lowercased() == "https",
              message.frameInfo.securityOrigin.host == "vera-web-cxg.pages.dev",
              (message.frameInfo.securityOrigin.port == 0 || message.frameInfo.securityOrigin.port == 443),
              let body = message.body as? JSON else { return }
        switch body.string("op") {
        case "engine": engineMessage(body.string("json"))
        case "play": onPlay?(body.string("json"))
        case "control": if let c = Json.decode(body.string("json")) as? JSON { onControl?(c) }
        case "veraNextEnd": onNextEnd?(body.int("nextToken"))
        case "saveSetting": saveSetting(plugin: body.string("plugin"), key: body.string("key"), valueJson: body.string("value"))
        case "openExternal":
            if let url = URL(string: body.string("url").trimmingCharacters(in: .whitespacesAndNewlines)),
               Self.isAllowedExternalURL(url) {
                UIApplication.shared.open(url)
            }
        case "toast": onToast?(body.string("text"))
        case "serverUp":
            let id = body.int("id")
            Task { @MainActor in
                let up = await Self.serverAnswers(body.string("url"))
                js("(function (a) { const f = a && a[\(id)]; if (f) { delete a[\(id)]; f(\(up)); } })(window.__dxbiIos && window.__dxbiIos.answers)")
            }
        case "veraProbeStream":
            let id = body.string("id")
            let url = body.string("url")
            let timeoutMs = body.int("timeoutMs", 5500)
            let headers = NetGuard.sanitize(body["headers"] as? JSON)
            Task { @MainActor in
                let json = await Self.probeStream(url, headers: headers, timeoutMs: timeoutMs)
                js("window.__dxbiTv && window.__dxbiTv.probeDone && window.__dxbiTv.probeDone(\(Json.quote(id)), \(Json.quote(json)))")
            }
        case "veraCheckUpdates":
            Task { @MainActor in await Updates.ask { [weak self] in self?.onToast?($0) } }
        case "findServers":
            // (not looked for yet on iPhone: Settings → Streaming server takes an address)
            js("window.__dxbiTv && window.__dxbiTv.serversFound && window.__dxbiTv.serversFound([])")
        default: break
        }
    }
}

extension Page: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        // Embedded trailers stay in the page; everything else leaves the app (sign-in pages, links in descriptions…)
        switch Self.going(to: action.request.url, mainFrame: action.targetFrame?.isMainFrame != false) {
        case .stay: return .allow
        case .outside: if let url = action.request.url { await UIApplication.shared.open(url) }
        case .nowhere: break
        }
        return .cancel
    }

    // The page's engine crashed, or iOS took its memory back: start it again
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        for (_, answer) in pending { answer.resume(throwing: Failure(message: "The page restarted")) }
        pending.removeAll()
        VeraShared.shared.pageIs(ready: false)
        onGone?()
        // (the settings as they are now, not as the app started: a PIN or a kids setting made since would be gone)
        giveStartScript()
        webView.load(URLRequest(url: Self.parkedHome))
    }
}

private extension Page {
    nonisolated static let probeRedirectDelegate = ProbeRedirectDelegate()
    nonisolated static let probeSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        cfg.urlCache = nil
        cfg.httpShouldSetCookies = false
        cfg.httpCookieAcceptPolicy = .never
        cfg.timeoutIntervalForResource = 15
        return URLSession(configuration: cfg, delegate: probeRedirectDelegate, delegateQueue: nil)
    }()

    nonisolated static func isBlockedIPv4(_ ip: UInt32) -> Bool {
        let b0 = (ip >> 24) & 0xff
        let b1 = (ip >> 16) & 0xff
        return b0 == 127 || ip == 0 || (b0 == 169 && b1 == 254)
    }

    nonisolated static func isBlockedIPv6(_ v6: in6_addr) -> Bool {
        let b = withUnsafeBytes(of: v6) { Array($0) }
        if b.allSatisfy({ $0 == 0 }) { return true }
        if b.dropLast().allSatisfy({ $0 == 0 }) && b.last == 1 { return true }
        if b[0] == 0xfe && (b[1] & 0xc0) == 0x80 { return true }
        if b[0..<10].allSatisfy({ $0 == 0 }) && b[10] == 0xff && b[11] == 0xff {
            let ip = (UInt32(b[12]) << 24) | (UInt32(b[13]) << 16) | (UInt32(b[14]) << 8) | UInt32(b[15])
            return isBlockedIPv4(ip)
        }
        return false
    }

    nonisolated static func isLoopbackHost(_ host: String) -> Bool {
        var h = host.trimmingCharacters(in: CharacterSet(charactersIn: "[] "))
        if let pct = h.firstIndex(of: "%") { h = String(h[..<pct]) }
        while h.hasSuffix(".") { h.removeLast() }
        h = h.lowercased()
        if h.isEmpty || h == "localhost" || h.hasSuffix(".localhost") { return true }
        if h.range(of: #"^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+)){0,3}$"#, options: .regularExpression) != nil {
            let parts = h.split(separator: ".")
            let standard = parts.count == 4 && parts.allSatisfy { p in
                !p.hasPrefix("0x") && !(p.count > 1 && p.hasPrefix("0"))
            }
            if !standard { return true }
        }
        var v4 = in_addr()
        if inet_pton(AF_INET, h, &v4) == 1 {
            return isBlockedIPv4(UInt32(bigEndian: v4.s_addr))
        }
        var v6 = in6_addr()
        if inet_pton(AF_INET6, h, &v6) == 1 {
            return isBlockedIPv6(v6)
        }
        if h.contains(":") { return true }
        return false
    }

    nonisolated static func resolvesToBlockedAddress(_ host: String) -> Bool {
        if isLoopbackHost(host) { return true }
        var h = host.trimmingCharacters(in: CharacterSet(charactersIn: "[] "))
        if let pct = h.firstIndex(of: "%") { h = String(h[..<pct]) }
        while h.hasSuffix(".") { h.removeLast() }
        h = h.lowercased()
        var v4 = in_addr()
        if inet_pton(AF_INET, h, &v4) == 1 { return false }
        var v6 = in6_addr()
        if inet_pton(AF_INET6, h, &v6) == 1 { return false }

        var hints = addrinfo()
        hints.ai_family = AF_UNSPEC
        hints.ai_socktype = SOCK_STREAM
        var res: UnsafeMutablePointer<addrinfo>?
        guard getaddrinfo(h, nil, &hints, &res) == 0, let first = res else {
            return true
        }
        defer { freeaddrinfo(first) }
        var cursor: UnsafeMutablePointer<addrinfo>? = first
        while let cur = cursor {
            let info = cur.pointee
            if let sa = info.ai_addr {
                if info.ai_family == AF_INET && Int(info.ai_addrlen) >= MemoryLayout<sockaddr_in>.size {
                    let sin = sa.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee }
                    if isBlockedIPv4(UInt32(bigEndian: sin.sin_addr.s_addr)) { return true }
                } else if info.ai_family == AF_INET6 && Int(info.ai_addrlen) >= MemoryLayout<sockaddr_in6>.size {
                    let sin6 = sa.withMemoryRebound(to: sockaddr_in6.self, capacity: 1) { $0.pointee }
                    if isBlockedIPv6(sin6.sin6_addr) { return true }
                }
            }
            cursor = info.ai_next
        }
        return false
    }

    nonisolated static func hostResolvesBlocked(_ host: String) async -> Bool {
        await withCheckedContinuation { cont in
            DispatchQueue.global(qos: .utility).async {
                cont.resume(returning: resolvesToBlockedAddress(host))
            }
        }
    }

    nonisolated static func encodeProbeResult(
        _ reason: String,
        resolvedUrl: String? = nil,
        status: Int = 0,
        total: Int64 = 0,
        type: String = "",
        start: String = ""
    ) -> String {
        let obj: [String: Any] = [
            "reason": reason,
            "resolvedUrl": resolvedUrl ?? NSNull(),
            "status": status,
            "total": total,
            "type": type,
            "start": start,
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: obj),
              let s = String(data: data, encoding: .utf8) else {
            return "{\"reason\":\"\",\"resolvedUrl\":null,\"status\":0,\"total\":0,\"type\":\"\",\"start\":\"\"}"
        }
        return s
    }

    nonisolated static func probeStream(_ rawUrl: String, headers: [String: String], timeoutMs: Int) async -> String {
        let trimmed = rawUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let initial = URL(string: trimmed),
              let scheme = initial.scheme?.lowercased(),
              (scheme == "http" || scheme == "https"),
              let host = initial.host,
              !isLoopbackHost(host) else {
            return encodeProbeResult("")
        }
        if await hostResolvesBlocked(host) {
            return encodeProbeResult("")
        }
        let secs = Double(max(500, min(timeoutMs, 15_000))) / 1000.0
        let deadline = Date().addingTimeInterval(secs)
        return await withTaskGroup(of: String?.self) { group in
            group.addTask {
                await runProbeRequest(initial: initial, headers: headers, secs: secs, deadline: deadline)
            }
            group.addTask {
                try? await Task.sleep(nanoseconds: UInt64(secs * 1_000_000_000))
                return nil
            }
            let first = await group.next() ?? nil
            group.cancelAll()
            return first ?? encodeProbeResult("")
        }
    }

    private nonisolated static func runProbeRequest(initial: URL, headers: [String: String], secs: Double, deadline: Date) async -> String {
        var req = URLRequest(url: initial, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: secs)
        req.httpMethod = "GET"
        for (name, value) in NetGuard.sanitize(headers) { req.setValue(value, forHTTPHeaderField: name) }
        req.setValue("bytes=0-511", forHTTPHeaderField: "Range")
        do {
            let (bytes, response) = try await probeSession.bytes(for: req)
            defer { bytes.task.cancel() }
            guard let http = response as? HTTPURLResponse else {
                return encodeProbeResult("")
            }
            let code = http.statusCode
            let finalUrl = (http.url != nil && http.url != initial) ? http.url?.absoluteString : nil
            if code == 416 {
                return encodeProbeResult("a short clip", status: code)
            }
            let rawCt = http.value(forHTTPHeaderField: "Content-Type") ?? ""
            if (400...599).contains(code) {
                return encodeProbeResult("dead (HTTP \(code))", status: code, type: rawCt)
            }
            if !(200...299).contains(code) {
                return encodeProbeResult("", status: code)
            }

            let ct = rawCt.lowercased()
            if ct.contains("text/html") || ct.contains("application/xhtml+xml") {
                return encodeProbeResult("a page", status: code, type: rawCt)
            }
            let small206 = code == 206 && http.expectedContentLength >= 0 && http.expectedContentLength <= 512
            var head = Data()
            for try await b in bytes {
                if Task.isCancelled || Date() > deadline {
                    return encodeProbeResult("")
                }
                if head.count < 512 { head.append(b) }
                if !small206 && head.count >= 512 {
                    break
                }
            }
            let headText = String(decoding: head, as: UTF8.self)
            let headTrim = headText.trimmingCharacters(in: CharacterSet(charactersIn: "\u{FEFF} \t\r\n"))
            let lower = headTrim.lowercased()
            let path = (http.url ?? initial).path.lowercased()
            let isManifest = ct.contains("mpegurl") || ct.contains("dash+xml") || path.hasSuffix(".m3u8") || path.hasSuffix(".mpd")
                || headTrim.hasPrefix("#EXTM3U") || headTrim.range(of: #"<(?:[\w-]+:)?MPD[\s>]"#, options: .regularExpression) != nil

            let totalSize: Int64?
            if code == 206 {
                if let cr = http.value(forHTTPHeaderField: "Content-Range"), let slash = cr.lastIndex(of: "/"),
                   let parsed = Int64(cr[cr.index(after: slash)...].trimmingCharacters(in: .whitespaces)), parsed >= 0 {
                    totalSize = parsed
                } else {
                    totalSize = nil
                }
            } else if code == 200 && http.expectedContentLength >= 0 {
                totalSize = http.expectedContentLength
            } else {
                totalSize = nil
            }

            let reason: String
            if isManifest {
                reason = ""
            } else if lower.hasPrefix("<!doctype html") || lower.hasPrefix("<html") || lower.hasPrefix("<!doctype")
                        || ct.hasPrefix("text/") || ct.hasPrefix("application/json") || ct.hasPrefix("application/xml") {
                reason = "a page"
            } else if let total = totalSize, total >= 0 && total < 1_048_576 {
                reason = "a short clip"
            } else {
                reason = ""
            }
            return encodeProbeResult(reason, resolvedUrl: reason.isEmpty ? finalUrl : nil, status: code, total: totalSize ?? 0, type: rawCt, start: headText)
        } catch {
            return encodeProbeResult("")
        }
    }
}

private final class ProbeRedirectDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var hopCounts: [Int: Int] = [:]

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        guard let initial = task.originalRequest?.url,
              let nextUrl = request.url,
              let scheme = nextUrl.scheme?.lowercased(),
              (scheme == "http" || scheme == "https"),
              let host = nextUrl.host,
              !Page.isLoopbackHost(host),
              // (never from https to http, at any stop on the way)
              !NetGuard.isDowngrade(from: response.url ?? initial, to: nextUrl) else {
            completionHandler(nil)
            return
        }
        let hops: Int = lock.withLock {
            let n = (hopCounts[task.taskIdentifier] ?? 0) + 1
            hopCounts[task.taskIdentifier] = n
            return n
        }
        guard hops <= 8 else {
            completionHandler(nil)
            return
        }
        var req = request
        req.setValue("bytes=0-511", forHTTPHeaderField: "Range")
        if !NetGuard.isSameOrigin(initial, nextUrl) {
            for k in (req.allHTTPHeaderFields ?? [:]).keys where k.lowercased() != "range" {
                req.setValue(nil, forHTTPHeaderField: k)
            }
        }
        let sanitizedReq = req
        DispatchQueue.global(qos: .utility).async {
            let blocked = Page.resolvesToBlockedAddress(host)
            completionHandler(blocked ? nil : sanitizedReq)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.withLock { _ = hopCounts.removeValue(forKey: task.taskIdentifier) }
    }
}

/** WKUserContentController keeps its handlers: this keeps it from keeping the page */
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var page: Page?
    init(_ page: Page) { self.page = page }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        MainActor.assumeIsolated { page?.received(message) }
    }
}
