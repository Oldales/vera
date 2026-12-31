import AVFoundation
import CoreMedia
import Foundation
import MPVKit
import UIKit

/**
 * mpv (through MPVKit) playing what Apple's player can't (MKV, HEVC, Dolby and DTS sound, ASS
 * subtitles), which is most of what addons find. It draws into an AVSampleBufferDisplayLayer
 * (mpv's avfoundation output), the kind of layer picture in picture can take over.
 */
final class MPV {

    struct Track: Identifiable, Hashable {
        var id: Int
        var type: String
        var title: String
        var lang: String
        var codec: String
        var channels: Int = 0
        var external: Bool
        var forced: Bool
        var file: String
        var selected: Bool
        /** The file marks it as talk about the film */
        var commentary = false
        /** The file marks it as closed captions / hearing-impaired (SDH) */
        var hearingImpaired = false
    }

    /** What the player shows changes: always told on the main thread */
    var onChange: (() -> Void)?
    /** The file ended (true) or couldn't play (the reason) */
    var onEnd: ((Bool, String?) -> Void)?
    /** Detailed end callback with mpv's numeric error code and recent sanitized warn/error logs. */
    var onEndDetail: ((Bool, Int32, String?, [String]) -> Void)?
    var onLoaded: (() -> Void)?
    var onSeekRequested: ((Double) -> Void)?
    var onSeekSettled: ((Double) -> Void)?
    /** About to play again, whoever asked (the screen, the lock screen, picture in picture, a watch party) */
    var beforePlay: (() -> Void)?

    private(set) var position: Double = 0
    private(set) var duration: Double = 0
    /** Position and duration observed strictly for the current `load(...)` (never inherited from a previous load). */
    private(set) var currentLoadPosition: Double = 0
    private(set) var currentLoadDuration: Double = 0
    private(set) var paused = false
    private(set) var buffering = true
    private(set) var speed: Double = 1
    private(set) var tracks: [Track] = []
    /** The black bars in the picture, once measureBars is on */
    private(set) var bars: PlayerControlsModel.MeasuredBars?
    /** This build of mpv can measure them (Vera's MPVKit) */
    private(set) var canMeasureBars = false
    private var measuringBars = false
    private(set) var started = false
    private(set) var rendered = false
    private var voConfigured = false
    private var coreIdle = true
    private var pausedForCache = false
    private var fileLoaded = false
    private var hasFreshTimePos = false
    private var pendingLoads = 0
    /// Non-empty only if mpv rejected a startup option or failed to initialize (checked by unit tests).
    private(set) var initOptionErrors: [String] = []
    private var pendingSeek: (target: Double, requested: Date)?
    var pendingSeekTarget: Double? {
        guard let pendingSeek, Date().timeIntervalSince(pendingSeek.requested) < 5 else { return nil }
        return pendingSeek.target
    }

    let layer = AVSampleBufferDisplayLayer()
    /**
     * The layer's clock: mpv stamps the frames it sends with it, and picture in picture reads it (PiPClock). It runs from
     * the start and is never set again: frames already sent would wait for it, or all show at once.
     */
    private var timebase: CMTimebase?
    var clock: Double { timebase.map { CMTimeGetSeconds(CMTimebaseGetTime($0)) } ?? PiPClock.start }
    /** mpv itself. Both queues ask for it, and quit() takes it away from the main thread: always through the lock */
    private var opened: OpaquePointer?
    private let lock = NSLock()
    private var handle: OpaquePointer? {
        lock.lock()
        defer { lock.unlock() }
        return opened
    }
    /** What mpv's own threads call: they can while the player is going away, so they never hold the player itself */
    private final class Wake { weak var player: MPV? }
    private let wake = Wake()
    private let queue = DispatchQueue(label: "dxbi.mpv", qos: .userInitiated)
    private let logLock = NSLock()
    private var logTracker = StreamRetry.MpvLogTracker()

    static var caBundlePath: String? {
        Bundle.main.path(forResource: "cacert", ofType: "pem")
    }

    init() {
        layer.videoGravity = .resizeAspect
        layer.preventsDisplaySleepDuringVideoPlayback = true
        layer.backgroundColor = UIColor.black.cgColor
        if CMTimebaseCreateWithSourceClock(allocator: kCFAllocatorDefault, sourceClock: CMClockGetHostTimeClock(), timebaseOut: &timebase) == noErr, let timebase {
            CMTimebaseSetTime(timebase, time: CMTime(seconds: PiPClock.start, preferredTimescale: 1000))
            CMTimebaseSetRate(timebase, rate: 1)
            layer.controlTimebase = timebase
        }
        guard let mpv = mpv_create() else {
            initOptionErrors.append("mpv_create failed")
            return
        }
        opened = mpv
        option("wid", layer)
        set("vo", "avfoundation")
        // subtitles drawn into the picture, so they show in picture in picture too
        set("avfoundation-composite-osd", "yes")
        set("hwdec", "videotoolbox")
        set("hwdec-software-fallback", "yes")
        set("video-rotate", "no")
        // (the end of a file is reported as its end, for Up Next)
        set("keep-open", "no")
        set("idle", "yes")
        set("subs-fallback", "yes")
        set("cache", "yes")
        set("demuxer-max-bytes", "150MiB")
        set("demuxer-max-back-bytes", "50MiB")
        set("network-timeout", Self.networkLimit)
        set("user-agent", "Mozilla/5.0 dx.bi")
        set("sub-ass-override", "scale")
        // GnuTLS in MPVKit has no access to iOS's system trust store; verify HTTPS against the bundled Mozilla CA roots.
        // Fail closed (keep tls-verify=yes) if the CA file is ever missing from the app bundle.
        set("tls-verify", "yes")
        if let caPath = Self.caBundlePath {
            set("tls-ca-file", caPath)
        } else {
            initOptionErrors.append("tls-ca-file: missing bundled cacert.pem")
        }
        mpv_request_log_messages(mpv, "warn")
        let initStatus = mpv_initialize(mpv)
        if initStatus < 0 {
            initOptionErrors.append("mpv_initialize: \(String(cString: mpv_error_string(initStatus)))")
        }
        for (name, format) in [("time-pos", MPV_FORMAT_DOUBLE), ("duration", MPV_FORMAT_DOUBLE), ("pause", MPV_FORMAT_FLAG),
                               ("paused-for-cache", MPV_FORMAT_FLAG), ("speed", MPV_FORMAT_DOUBLE), ("track-list", MPV_FORMAT_NONE),
                               ("seeking", MPV_FORMAT_FLAG), ("core-idle", MPV_FORMAT_FLAG), ("vo-configured", MPV_FORMAT_FLAG),
                               (Self.barsProperty, MPV_FORMAT_NONE)] {
            mpv_observe_property(mpv, 0, name, format)
        }
        canMeasureBars = string("avfoundation-measure-bars") != nil
        wake.player = self
        mpv_set_wakeup_callback(mpv, { context in
            guard let context else { return }
            Unmanaged<Wake>.fromOpaque(context).takeUnretainedValue().player?.readEvents()
        }, Unmanaged.passUnretained(wake).toOpaque())
    }

    deinit { quit() }

    /** Stops for good (mpv's own thread finishes in the background) */
    func quit() {
        lock.lock()
        let closing = opened
        opened = nil
        lock.unlock()
        guard let mpv = closing else { return }
        mpv_set_wakeup_callback(mpv, nil, nil)
        // (last on both queues: what was already asked of it, then its events being read, both still hold it. Its picture
        // goes to the layer until it has ended, so the layer stays until then too)
        let events = queue
        let picture = layer
        let wake = wake
        control.async {
            events.async {
                withExtendedLifetime(wake) { mpv_terminate_destroy(mpv) }
                DispatchQueue.main.async { _ = picture }
            }
        }
        layer.sampleBufferRenderer.flush(removingDisplayedImage: true, completionHandler: nil)
    }

    // MARK: - Setting up

    private func set(_ name: String, _ value: String) {
        guard let handle else { return }
        let status = mpv_set_option_string(handle, name, value)
        if status < 0 {
            initOptionErrors.append("\(name)=\(value): \(String(cString: mpv_error_string(status)))")
        }
    }

    private func option(_ name: String, _ layer: CALayer) {
        guard let handle else { return }
        var pointer = Int64(Int(bitPattern: Unmanaged.passUnretained(layer).toOpaque()))
        let status = mpv_set_option(handle, name, MPV_FORMAT_INT64, &pointer)
        if status < 0 {
            initOptionErrors.append("\(name): \(String(cString: mpv_error_string(status)))")
        }
    }

    func optionValue(_ name: String) -> String? {
        string(name)
    }

    #if DEBUG
    struct HTTPSProbeResult {
        let loaded: Bool
        let reachedEOF: Bool
        let error: String?
        let logs: [String]
    }

    /// Minimal synchronous TLS probe used by `DxbiTests` to prove GnuTLS + `tls-ca-file` works end to end
    /// for both progressive HTTPS files and multi-segment HTTPS HLS playlists.
    static func probeHTTPS(
        url: String,
        caFile: String,
        waitForEOF: Bool = false,
        extra: [(String, String)] = [],
        timeout: TimeInterval = 25
    ) -> HTTPSProbeResult {
        guard let mpv = mpv_create() else {
            return HTTPSProbeResult(loaded: false, reachedEOF: false, error: "mpv_create failed", logs: [])
        }
        defer { mpv_terminate_destroy(mpv) }
        var options: [(String, String)] = [
            ("config", "no"),
            ("vo", "null"),
            ("ao", "null"),
            ("tls-verify", "yes"),
            ("tls-ca-file", caFile),
            ("network-timeout", String(Int(max(5, timeout)))),
        ]
        if waitForEOF {
            options.append(("speed", "100"))
        }
        options += extra
        for (name, value) in options {
            let status = mpv_set_option_string(mpv, name, value)
            if status < 0 {
                return HTTPSProbeResult(
                    loaded: false,
                    reachedEOF: false,
                    error: "option \(name): \(String(cString: mpv_error_string(status)))",
                    logs: []
                )
            }
        }
        mpv_request_log_messages(mpv, "warn")
        let initStatus = mpv_initialize(mpv)
        if initStatus < 0 {
            return HTTPSProbeResult(
                loaded: false,
                reachedEOF: false,
                error: "mpv_initialize: \(String(cString: mpv_error_string(initStatus)))",
                logs: []
            )
        }
        let cmdStatus = withCArgs(["loadfile", url]) { cargs in
            mpv_command(mpv, &cargs)
        }
        if cmdStatus < 0 {
            return HTTPSProbeResult(
                loaded: false,
                reachedEOF: false,
                error: "loadfile: \(String(cString: mpv_error_string(cmdStatus)))",
                logs: []
            )
        }
        var loaded = false
        var logs: [String] = []
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            guard let event = mpv_wait_event(mpv, 0.5) else { continue }
            switch event.pointee.event_id {
            case MPV_EVENT_LOG_MESSAGE:
                if let msg = event.pointee.data?.assumingMemoryBound(to: mpv_event_log_message.self).pointee,
                   let prefix = msg.prefix, let text = msg.text {
                    logs.append("[\(String(cString: prefix))] \(String(cString: text))")
                }
            case MPV_EVENT_FILE_LOADED:
                loaded = true
                if !waitForEOF {
                    return HTTPSProbeResult(loaded: true, reachedEOF: false, error: nil, logs: logs)
                }
            case MPV_EVENT_END_FILE:
                guard let data = event.pointee.data?.assumingMemoryBound(to: mpv_event_end_file.self).pointee else {
                    return HTTPSProbeResult(loaded: loaded, reachedEOF: false, error: "end_file", logs: logs)
                }
                if data.reason == MPV_END_FILE_REASON_EOF {
                    return HTTPSProbeResult(loaded: true, reachedEOF: true, error: nil, logs: logs)
                }
                return HTTPSProbeResult(
                    loaded: loaded,
                    reachedEOF: false,
                    error: String(cString: mpv_error_string(data.error)),
                    logs: logs
                )
            case MPV_EVENT_SHUTDOWN:
                return HTTPSProbeResult(loaded: loaded, reachedEOF: false, error: "shutdown", logs: logs)
            default:
                break
            }
        }
        return HTTPSProbeResult(loaded: loaded, reachedEOF: false, error: "timed out", logs: logs)
    }
    #endif

    // Everything asked of mpv goes through its own queue: mpv can take a moment to answer (opening a
    // stream, fetching a subtitle file), and waiting on the main thread held up the whole screen
    private let control = DispatchQueue(label: "dxbi.mpv.control", qos: .userInitiated)

    func property(_ name: String, _ value: String) {
        control.async { [weak self] in
            guard let handle = self?.handle else { return }
            mpv_set_property_string(handle, name, value)
        }
    }

    private static func withCArgs(_ args: [String], _ body: (inout [UnsafePointer<CChar>?]) -> Int32) -> Int32 {
        var cargs: [UnsafePointer<CChar>?] = args.map { UnsafePointer(strdup($0)) }
        cargs.append(nil)
        defer { for p in cargs where p != nil { free(UnsafeMutablePointer(mutating: p)) } }
        return body(&cargs)
    }

    /** [wait]: false runs it in mpv's background (subtitle downloads), so nothing queues behind it */
    func command(_ args: [String], wait: Bool = true) {
        control.async { [weak self] in
            guard let handle = self?.handle else { return }
            _ = Self.withCArgs(args) { cargs in
                wait ? mpv_command(handle, &cargs) : mpv_command_async(handle, 0, &cargs)
            }
        }
    }

    private func string(_ name: String) -> String? {
        guard let handle, let c = mpv_get_property_string(handle, name) else { return nil }
        defer { mpv_free(c) }
        return String(cString: c)
    }

    func recentErrorLogs() -> [String] {
        logLock.lock()
        defer { logLock.unlock() }
        return logTracker.allLogs()
    }

    private func clearRecentLogs() {
        logLock.lock()
        logTracker.resetAll()
        logLock.unlock()
    }

    private func applyStartFileResetOnMain() {
        if self.pendingLoads > 0 { self.pendingLoads -= 1 }
        self.fileLoaded = false
        self.hasFreshTimePos = false
        self.currentLoadPosition = 0
        self.currentLoadDuration = 0
        self.coreIdle = true
        self.pausedForCache = false
        self.rendered = false
        self.buffering = true
        self.onChange?()
    }

    private func deliverDrainedEndOnMain(_ drained: StreamRetry.DrainedEnd) {
        guard self.pendingLoads == 0 else { return }
        if drained.ended {
            if let onEndDetail = self.onEndDetail { onEndDetail(true, 0, nil, drained.logs) }
            else { self.onEnd?(true, nil) }
        } else {
            let message = drained.error ?? "it couldn't be opened"
            if let onEndDetail = self.onEndDetail { onEndDetail(false, drained.code, message, drained.logs) }
            else { self.onEnd?(false, message) }
        }
    }

    // MARK: - Playing

    /** [headers]: only the ones [url] itself may get (Playback.open follows its redirects first): mpv sends them with everything
        it opens for the video. They're sanitized here again, whoever calls this */
    func load(_ url: String, start: Double, headers: [String: String], audioLanguage: String?, subtitleLanguage: String? = nil) {
        clearRecentLogs()
        pendingLoads += 1
        fileLoaded = false
        // (the last video's: mpv numbers the added files anew, and the new list may only come after the file has loaded)
        tracks = []
        hasFreshTimePos = false
        currentLoadPosition = 0
        currentLoadDuration = 0
        coreIdle = true
        pausedForCache = false
        started = false
        rendered = false
        voConfigured = false
        buffering = true
        // (mpv's list has commas between the headers, so the two that may have one in them get their own setting)
        var fields: [String] = []
        for (name, value) in NetGuard.sanitize(headers) {
            switch name.lowercased() {
            case "user-agent": property("user-agent", value)
            case "referer": property("referrer", value)
            default: fields.append("\(name): \(value)")
            }
        }
        property("http-header-fields", fields.joined(separator: ","))
        property("start", start > 0 ? String(format: "%.2f", start) : "none")
        if let audioLanguage, !audioLanguage.isEmpty { property("alang", "\(audioLanguage),eng,en") }
        // (a subtitle in the video itself, in Stremio's subtitle language, starts on)
        property("slang", subtitleLanguage ?? "")
        let args = ["loadfile", url, "replace"]
        control.async { [weak self] in
            guard let self, let handle = self.handle else { return }
            let status = Self.withCArgs(args) { cargs in mpv_command(handle, &cargs) }
            if status < 0 {
                let message = String(cString: mpv_error_string(status))
                let logs = self.recentErrorLogs()
                DispatchQueue.main.async {
                    if self.pendingLoads > 0 { self.pendingLoads -= 1 }
                    if let onEndDetail = self.onEndDetail { onEndDetail(false, status, message, logs) }
                    else { self.onEnd?(false, message) }
                }
            }
        }
    }

    /** A subtitle file on the phone (never an address: mpv would send it the stream's headers, set in load; Playback
        fetches those itself), listed but not shown until it's chosen ([start]: shown straight away) */
    func addSubtitle(_ path: String, title: String, lang: String, start: Bool = false) {
        guard path.hasPrefix("/") else { return }
        command(["sub-add", path, start ? "select" : "auto", title, lang], wait: false)
    }

    /** A borrowed audio stream served locally on loopback (`BorrowServer`: never an external URL, so mpv's
        `http-header-fields` never leave this device). */
    func addAudio(_ url: String, title: String, lang: String, select: Bool = true) {
        guard url.hasPrefix("http://127.0.0.1:") else { return }
        let args = ["audio-add", url, select ? "select" : "auto", title, lang]
        // Our own server says nothing while its sound rests during a pause, and mpv would give up on it after a few
        // time limits: the sound would end there. A stream keeps the limit it started with, so it's off just for this
        // opening, until mpv answers (`MPV_EVENT_COMMAND_REPLY`).
        control.async { [weak self] in
            guard let self, let handle = self.handle else { return }
            self.opening += 1
            mpv_set_property_string(handle, "network-timeout", "0")
            if Self.withCArgs(args, { mpv_command_async(handle, Self.audioAdded, &$0) }) < 0 { self.audioOpened() }
        }
    }

    private static let networkLimit = "30"
    private static let audioAdded: UInt64 = 1
    /** The borrowed sounds mpv is opening right now (on `control`) */
    private var opening = 0

    private func audioOpened() {
        opening -= 1
        guard opening == 0, let handle else { return }
        mpv_set_property_string(handle, "network-timeout", Self.networkLimit)
    }

    func removeAudio(_ id: Int) {
        command(["audio-remove", String(id)], wait: false)
    }

    // (shown at once: the button doesn't wait for mpv to say so)
    func play() { beforePlay?(); paused = false; property("pause", "no"); onChange?() }
    func pause() { paused = true; property("pause", "yes"); onChange?() }
    func toggle() { paused ? play() : pause() }
    func seek(to seconds: Double) {
        let target = max(0, duration > 0 ? min(duration, seconds) : seconds)
        guard target != position || pendingSeekTarget != nil else { return }
        pendingSeek = (target, Date())
        onSeekRequested?(target)
        command(["seek", String(format: "%.3f", target), "absolute+exact"])
    }
    func seek(by seconds: Double) {
        seek(to: (pendingSeekTarget ?? position) + seconds)
    }
    func setSpeed(_ rate: Double) { property("speed", String(format: "%.2f", rate)) }
    func select(_ type: String, _ id: Int?) { property(type == "audio" ? "aid" : "sid", id.map(String.init) ?? "no") }
    /** Fit the screen, fill it (cropping the edges) or stretch to it */
    func gravity(_ g: AVLayerVideoGravity) { layer.videoGravity = g }
    func subtitleScale(_ scale: Double) { property("sub-scale", String(format: "%.2f", scale)) }
    func subtitleDelay(_ seconds: Double) { property("sub-delay", String(format: "%.3f", seconds)) }
    /** How fast the file's own times go by: for one made for a faster or a slower video */
    func subtitleSpeed(_ rate: Double) { property("sub-speed", String(format: "%.6f", rate)) }
    /** How many seconds are loaded ahead of what plays */
    func loadedAhead(_ completion: @escaping @MainActor (Double) -> Void) {
        control.async { [weak self] in
            let seconds = Double(self?.string("demuxer-cache-duration") ?? "") ?? 0
            Task { @MainActor in completion(seconds) }
        }
    }
    func subtitleMarginY(_ margin: Int) { property("sub-margin-y", String(max(0, margin))) }
    func audioFilter(_ filter: String) { property("af", filter) }

    private static let barsProperty = "user-data/avfoundation/bars"
    /** The video output looks at a frame about 2.5 times a second, and says so when the bars are others: only while that's used */
    func measureBars(_ on: Bool) {
        // (what it said may not be so any more when it's on again: it says it anew then, paused too)
        measuringBars = on
        if !on { bars = nil }
        if canMeasureBars { property("avfoundation-measure-bars", on ? "yes" : "no") }
    }

    /** Applies Stremio's `subtitleStyle` dictionary (bold, colours, vertical offset) to mpv. */
    func applySubtitleStyle(_ style: JSON) {
        if let bold = style["bold"] as? Bool { property("sub-bold", bold ? "yes" : "no") }
        if let text = Self.mpvColor(style.string("text")) { property("sub-color", text) }
        if let outline = Self.mpvColor(style.string("outline")) { property("sub-border-color", outline) }
        if let back = Self.mpvColor(style.string("background")) { property("sub-back-color", back) }
        let offset = style.double("offset")
        if offset > 0 {
            let pos = Int(min(max(100 - offset, 70), 100))
            property("sub-pos", String(pos))
        }
    }

    /** Converts CSS `#RRGGBB` / `#RRGGBBAA` to mpv's `#RRGGBB` / `#AARRGGBB`. */
    static func mpvColor(_ raw: String) -> String? {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard s.hasPrefix("#") else { return nil }
        let hex = String(s.dropFirst())
        guard hex.allSatisfy(\.isHexDigit) else { return nil }
        if hex.count == 6 { return "#\(hex)" }
        if hex.count == 8 {
            let rgb = hex.prefix(6)
            let alpha = hex.suffix(2)
            return "#\(alpha)\(rgb)"
        }
        return nil
    }

    /** Reads live video/audio codec, resolution, HDR, bitrate and buffer metrics off the main thread. */
    func readStreamStats(
        quality: String,
        provider: String,
        completion: @escaping @MainActor (PlayerControlsModel.StreamStats) -> Void
    ) {
        control.async { [weak self] in
            guard let self else { return }
            var stats = PlayerControlsModel.StreamStats(quality: quality, provider: provider)
            stats.videoWidth = Int(self.string("video-params/w") ?? "0") ?? 0
            stats.videoHeight = Int(self.string("video-params/h") ?? "0") ?? 0
            // ("hevc"; video-codec is a whole sentence about it)
            stats.videoCodec = self.string("video-format") ?? ""
            let vfFps = Double(self.string("estimated-vf-fps") ?? "") ?? 0
            let containerFps = Double(self.string("container-fps") ?? "") ?? 0
            stats.fps = vfFps > 0 ? vfFps : containerFps
            stats.videoBitrateBps = Double(self.string("video-bitrate") ?? "") ?? 0
            let gamma = (self.string("video-params/gamma") ?? "").lowercased()
            if gamma.contains("pq") || gamma.contains("st2084") {
                stats.hdrFormat = "HDR10"
            } else if gamma.contains("hlg") {
                stats.hdrFormat = "HLG"
            }
            stats.audioCodec = self.string("audio-codec-name") ?? ""
            stats.audioChannels = Int(self.string("audio-params/channel-count") ?? "0") ?? 0
            stats.bufferedSeconds = Double(self.string("demuxer-cache-duration") ?? "") ?? 0
            let snapshot = stats
            Task { @MainActor in completion(snapshot) }
        }
    }

    // MARK: - Hearing back

    private func readTracks() -> [Track] {
        let count = Int(string("track-list/count") ?? "0") ?? 0
        return (0..<count).map { i in
            let p = "track-list/\(i)/"
            return Track(
                id: Int(string(p + "id") ?? "0") ?? 0,
                type: string(p + "type") ?? "",
                title: string(p + "title") ?? "",
                lang: string(p + "lang") ?? "",
                codec: string(p + "codec") ?? "",
                channels: Int(string(p + "demux-channel-count") ?? "0") ?? 0,
                external: string(p + "external") == "yes",
                forced: string(p + "forced") == "yes",
                file: string(p + "external-filename") ?? "",
                selected: string(p + "selected") == "yes",
                commentary: string(p + "commentary") == "yes",
                hearingImpaired: string(p + "hearing-impaired") == "yes"
            )
        }
    }

    private func readEvents() {
        queue.async { [weak self] in
            guard let self else { return }
            // Once an END_FILE arrives in a drain, defer all subsequent START_FILE / property / END_FILE actions
            // through `logTracker`'s ordered DrainAction list so every transition executes on main in exact order
            // after trailing buffered logs have arrived at MPV_EVENT_NONE.
            var deferredMainUpdates: [() -> Void] = []
            let onMain: (@escaping () -> Void) -> Void = { block in
                self.logLock.lock()
                let deferring = self.logTracker.isDeferringMain
                if deferring {
                    let slot = deferredMainUpdates.count
                    deferredMainUpdates.append(block)
                    self.logTracker.onDeferredMainSlot(slot)
                }
                self.logLock.unlock()
                if !deferring {
                    DispatchQueue.main.async(execute: block)
                }
            }
            while let handle = self.handle {
                guard let event = mpv_wait_event(handle, 0)?.pointee, event.event_id != MPV_EVENT_NONE else { break }
                switch event.event_id {
                case MPV_EVENT_LOG_MESSAGE:
                    guard let msg = event.data?.assumingMemoryBound(to: mpv_event_log_message.self).pointee,
                          let prefix = msg.prefix, let text = msg.text else { break }
                    let now = Date().timeIntervalSinceReferenceDate
                    self.logLock.lock()
                    self.logTracker.onLog(prefix: String(cString: prefix), text: String(cString: text), now: now)
                    self.logLock.unlock()
                case MPV_EVENT_START_FILE:
                    self.logLock.lock()
                    let deferred = self.logTracker.onStartFile()
                    self.logLock.unlock()
                    if !deferred {
                        DispatchQueue.main.async {
                            self.applyStartFileResetOnMain()
                        }
                    }
                case MPV_EVENT_PROPERTY_CHANGE:
                    guard let property = UnsafePointer<mpv_event_property>(OpaquePointer(event.data))?.pointee else { break }
                    let name = String(cString: property.name)
                    let double = property.format == MPV_FORMAT_DOUBLE ? property.data?.assumingMemoryBound(to: Double.self).pointee : nil
                    let flag = property.format == MPV_FORMAT_FLAG ? (property.data?.assumingMemoryBound(to: Int32.self).pointee ?? 0) != 0 : nil
                    let tracks = name == "track-list" ? self.readTracks() : nil
                    let bars = name == Self.barsProperty ? self.string(name).flatMap {
                        PlayerControlsModel.MeasuredBars($0, aspect: Double(self.string("video-params/aspect") ?? "") ?? 0)
                    } : nil
                    if name == "core-idle", let flag {
                        self.logLock.lock()
                        self.logTracker.onCoreIdle(flag)
                        self.logLock.unlock()
                    } else if name == "time-pos", let double {
                        self.logLock.lock()
                        self.logTracker.onTimePos(double)
                        self.logLock.unlock()
                    }
                    onMain {
                        // (one that was on its way when it was switched off is an old one)
                        if let bars, self.measuringBars { self.bars = bars }
                        if self.pendingLoads > 0 {
                            switch name {
                            case "pause": if let flag { self.paused = flag }
                            case "speed": if let double { self.speed = double }
                            default: break
                            }
                            self.onChange?()
                            return
                        }
                        switch name {
                        case "time-pos":
                            if let double {
                                self.position = double
                                if self.fileLoaded && double >= 0 {
                                    self.currentLoadPosition = double
                                    self.hasFreshTimePos = true
                                    if double > 0 { self.started = true }
                                }
                            }
                        case "duration":
                            if let double {
                                self.duration = double
                                if double > 0 { self.currentLoadDuration = double }
                            }
                        case "pause": if let flag { self.paused = flag }
                        case "paused-for-cache":
                            if let flag {
                                self.pausedForCache = flag
                                self.buffering = flag
                            }
                        case "seeking":
                            // (paused, nothing starts moving after a jump to say that it's there)
                            if let flag { if flag { self.buffering = true } else if self.paused { self.buffering = self.pausedForCache } }
                        case "core-idle":
                            if let flag {
                                self.coreIdle = flag
                                if !flag { self.buffering = false }
                            }
                        case "vo-configured":
                            if let flag { self.voConfigured = flag }
                        case "speed": if let double { self.speed = double }
                        case "track-list": if let tracks { self.tracks = tracks }
                        default: break
                        }
                        if !self.rendered && StreamRetry.hasRenderedCurrentLoad(
                            pendingLoads: self.pendingLoads,
                            fileLoaded: self.fileLoaded,
                            voConfigured: self.voConfigured,
                            coreIdle: self.coreIdle,
                            buffering: self.buffering,
                            hasFreshTimePos: self.hasFreshTimePos
                        ) {
                            self.rendered = true
                            self.started = true
                        }
                        self.onChange?()
                    }
                case MPV_EVENT_FILE_LOADED:
                    self.logLock.lock()
                    self.logTracker.onFileLoaded()
                    self.logLock.unlock()
                    var loadedDuration: Double = 0
                    let gotDuration = mpv_get_property(handle, "duration", MPV_FORMAT_DOUBLE, &loadedDuration) >= 0 && loadedDuration > 0
                    onMain {
                        guard self.pendingLoads == 0 else { return }
                        self.fileLoaded = true
                        self.buffering = false
                        if gotDuration {
                            self.duration = loadedDuration
                            self.currentLoadDuration = loadedDuration
                        }
                        if !self.rendered && StreamRetry.hasRenderedCurrentLoad(
                            pendingLoads: self.pendingLoads,
                            fileLoaded: self.fileLoaded,
                            voConfigured: self.voConfigured,
                            coreIdle: self.coreIdle,
                            buffering: self.buffering,
                            hasFreshTimePos: self.hasFreshTimePos
                        ) {
                            self.rendered = true
                            self.started = true
                        }
                        self.onLoaded?()
                        self.onChange?()
                    }
                case MPV_EVENT_PLAYBACK_RESTART:
                    var time: Double = 0
                    guard mpv_get_property(handle, "time-pos", MPV_FORMAT_DOUBLE, &time) >= 0 else { break }
                    let settled = time
                    self.logLock.lock()
                    self.logTracker.onSeekSettled(settled)
                    self.logLock.unlock()
                    onMain {
                        guard self.pendingLoads == 0 else { return }
                        guard let target = self.pendingSeekTarget, abs(target - settled) < 1 else { return }
                        self.pendingSeek = nil
                        self.position = settled
                        self.onSeekSettled?(settled)
                        self.onChange?()
                    }
                case MPV_EVENT_END_FILE:
                    guard let end = UnsafePointer<mpv_event_end_file>(OpaquePointer(event.data))?.pointee else { break }
                    let reason = end.reason
                    let code = end.error
                    let error = code < 0 ? String(cString: mpv_error_string(code)) : nil
                    if reason == MPV_END_FILE_REASON_EOF {
                        self.logLock.lock()
                        self.logTracker.onEnd(ended: true, code: 0, error: nil)
                        self.logLock.unlock()
                    } else if reason == MPV_END_FILE_REASON_ERROR {
                        self.logLock.lock()
                        self.logTracker.onEnd(ended: false, code: code, error: error ?? "it couldn't be opened")
                        self.logLock.unlock()
                    }
                case MPV_EVENT_COMMAND_REPLY where event.reply_userdata == Self.audioAdded:
                    self.control.async { [weak self] in self?.audioOpened() }
                case MPV_EVENT_SHUTDOWN:
                    return
                default:
                    break
                }
            }
            // Finalize the drain cycle strictly at MPV_EVENT_NONE (after libmpv has delivered queued events,
            // property changes, AND buffered log messages in its priority order).
            let now = Date().timeIntervalSinceReferenceDate
            self.logLock.lock()
            let actions = self.logTracker.finishDrain(now: now)
            self.logLock.unlock()
            let postEnd = deferredMainUpdates
            if !actions.isEmpty {
                DispatchQueue.main.async {
                    for action in actions {
                        switch action {
                        case .end(let drained):
                            self.deliverDrainedEndOnMain(drained)
                        case .startFile:
                            self.applyStartFileResetOnMain()
                        case .mainSlot(let idx):
                            if idx < postEnd.count { postEnd[idx]() }
                        }
                    }
                }
            }
        }
    }
}

