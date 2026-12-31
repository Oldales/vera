import Foundation
import MPVKit

/**
 * Pure stream-replacement, error-classification, inline-reconnect, and transition-cover rules for iOS,
 * proved in `vera/proofs/StreamRetrySpec.lean` and matching Android's `PlayerActivity.kt`,
 * `PlaybackHealthEngine.kt`, `PlaybackBus.kt`, and `vera/bridge/playback-session.js`.
 */
enum StreamRetry {
    /** Named libmpv error constants sourced directly from pinned `MPVKit` (`mpv/client.h`). */
    enum MpvError {
        static let loadingFailed: Int32 = Int32(MPV_ERROR_LOADING_FAILED.rawValue)
        static let aoInitFailed: Int32 = Int32(MPV_ERROR_AO_INIT_FAILED.rawValue)
        static let voInitFailed: Int32 = Int32(MPV_ERROR_VO_INIT_FAILED.rawValue)
        static let nothingToPlay: Int32 = Int32(MPV_ERROR_NOTHING_TO_PLAY.rawValue)
        static let unknownFormat: Int32 = Int32(MPV_ERROR_UNKNOWN_FORMAT.rawValue)
        static let unsupported: Int32 = Int32(MPV_ERROR_UNSUPPORTED.rawValue)
        static let generic: Int32 = Int32(MPV_ERROR_GENERIC.rawValue)
    }

    // MARK: - Constants (matching Android RetryEpisodeTracker / PlaybackHealthEngine / PlaybackTransitionCoordinator)

    /** Deadline before first frame while online before handing off to a spare stream (RetryEpisodeTracker.START_MS). */
    static let startupTimeoutSeconds: TimeInterval = 15
    /** Maximum offline wait before giving up without burning spares (RetryEpisodeTracker.OFFLINE_MS). */
    static let offlineWaitLimitMs: Int = 120_000
    /** Cooldown before another inline mid-playback reopen is allowed (PlaybackHealthEngine.REOPEN_COOLDOWN_MS). */
    static let reopenCooldownSeconds: TimeInterval = 60
    /** Hard cap on a seamless in-player transition cover (PlaybackTransitionCoordinator.FALLBACK_EXPIRE_MS). */
    static let transitionTimeoutSeconds: TimeInterval = 15

    // MARK: - Types

    enum FailureKind: Equatable {
        case httpStatus(Int)
        case fileNotFound
        case invalidContentType
        case containerMalformed
        case containerUnsupported
        case manifestMalformed
        case manifestUnsupported
        case videoDecoderFailed
        case videoFormatUnsupported
        case videoOutputInitFailed
        case audioTrackFailed
        case bandwidthStall
        case networkConnectionFailed
        case networkTimeout
        case startupTimeout
        case unknown
    }

    /** Exact Android `PlaybackException` / Vera `ERROR_CODE_*` names consumed by `dxbi-tv.js`. */
    enum RetryCode: String, Equatable, CaseIterable {
        case ioBadHttpStatus = "ERROR_CODE_IO_BAD_HTTP_STATUS"
        case ioFileNotFound = "ERROR_CODE_IO_FILE_NOT_FOUND"
        case ioInvalidHttpContentType = "ERROR_CODE_IO_INVALID_HTTP_CONTENT_TYPE"
        case ioVeraBandwidth = "ERROR_CODE_IO_VERA_BANDWIDTH"
        case parsingContainerMalformed = "ERROR_CODE_PARSING_CONTAINER_MALFORMED"
        case parsingContainerUnsupported = "ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED"
        case parsingManifestMalformed = "ERROR_CODE_PARSING_MANIFEST_MALFORMED"
        case parsingManifestUnsupported = "ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED"
        case decodingFailed = "ERROR_CODE_DECODING_FAILED"
        case decodingFormatUnsupported = "ERROR_CODE_DECODING_FORMAT_UNSUPPORTED"
        case audioTrackInitFailed = "ERROR_CODE_AUDIO_TRACK_INIT_FAILED"
    }

    struct ClassifiedFailure: Equatable {
        let kind: FailureKind
        let retryCode: RetryCode?
        let message: String
        let isTransient: Bool
    }

    enum RecoveryAction: Equatable {
        case reopenNow
        case waitOffline(remainingMs: Int)
        case giveUp
    }

    enum TransitionKind: Equatable {
        case retry
        case qualitySwitch
        case nextEpisode
    }

    struct CloseContext: Equatable {
        var veraFailed: String? = nil
        var veraRendered: Bool = false
        var veraLogCode: Int? = nil
        var creditsAt: Double = 0
        var veraSwitch: String? = nil
        var veraSwitchLabel: String? = nil
        var online: Bool = true
        var guestInParty: Bool = false
        var nextTitle: String? = nil
        var suppressProgress: Bool = false
        /** How long it really played, for the watch diary: the page can have slept meanwhile. nil: nobody counted */
        var playedMs: Int?
    }

    struct CloseTransitionPlan: Equatable {
        let kind: TransitionKind?
        let label: String?
        let emitVeraFailed: String?
        let emitSwitch: String?
        let allocateToken: Bool
    }

    /** Exact 9 format/decoder codes matching `VERA_OFFER_ELSEWHERE` in `PlayerActivity.kt` & `playback-session.js`. */
    static let cantHandleCodes: Set<String> = [
        "ERROR_CODE_DECODER_INIT_FAILED",
        "ERROR_CODE_DECODER_QUERY_FAILED",
        "ERROR_CODE_DECODING_FAILED",
        "ERROR_CODE_DECODING_FORMAT_UNSUPPORTED",
        "ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES",
        "ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED",
        "ERROR_CODE_PARSING_CONTAINER_MALFORMED",
        "ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED",
        "ERROR_CODE_AUDIO_TRACK_INIT_FAILED",
    ]

    /** Exact Android `VERA_TRY_NEXT` codes plus bandwidth retry. */
    static let tryNextCodes: Set<String> = [
        "ERROR_CODE_DECODING_FAILED",
        "ERROR_CODE_DECODER_INIT_FAILED",
        "ERROR_CODE_DECODER_QUERY_FAILED",
        "ERROR_CODE_DECODING_FORMAT_UNSUPPORTED",
        "ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES",
        "ERROR_CODE_AUDIO_TRACK_INIT_FAILED",
        "ERROR_CODE_PARSING_CONTAINER_MALFORMED",
        "ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED",
        "ERROR_CODE_PARSING_MANIFEST_MALFORMED",
        "ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED",
        "ERROR_CODE_IO_BAD_HTTP_STATUS",
        "ERROR_CODE_IO_FILE_NOT_FOUND",
        "ERROR_CODE_IO_INVALID_HTTP_CONTENT_TYPE",
        "ERROR_CODE_IO_VERA_BANDWIDTH",
    ]

    // MARK: - Log sanitization (never keep stream URLs, tokens, or query strings)

    private static let urlRegex = try? NSRegularExpression(
        pattern: #"(?:https?|rtsp|rtmp|file)://\S+"#,
        options: [.caseInsensitive]
    )

    static func sanitizeLogLine(_ line: String) -> String {
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        let range = NSRange(trimmed.startIndex..<trimmed.endIndex, in: trimmed)
        let stripped = urlRegex?.stringByReplacingMatches(in: trimmed, options: [], range: range, withTemplate: "<url>") ?? trimmed
        if stripped.count <= 240 { return stripped }
        return String(stripped.prefix(240))
    }

    // MARK: - Spare detection & external-player offer

    /** Exact Swift mirror of Android `PlayerActivity.hasVeraSpare`. */
    static func hasVeraSpare(in payload: JSON?) -> Bool {
        guard let payload else { return false }
        let candidates = payload.strings("veraNext")
        guard !candidates.isEmpty else { return false }
        var tried: Set<String> = [baseLink(payload.string("hash"))]
        for link in payload.strings("veraTried") {
            tried.insert(baseLink(link))
        }
        return candidates.contains { link in
            link.hasPrefix("#/player/") && !tried.contains(baseLink(link))
        }
    }

    static func baseLink(_ link: String) -> String {
        guard let query = link.firstIndex(of: "?") else { return link }
        return String(link[..<query])
    }

    static func cantHandle(_ veraFailed: String?) -> Bool {
        guard let veraFailed, !veraFailed.isEmpty else { return false }
        return cantHandleCodes.contains(veraFailed)
    }

    /** `StreamRetrySpec.shouldOfferOtherApp`: spares always run before stopping to offer another app; never on kids/torrent/offline. */
    static func shouldOfferOtherApp(
        veraFailed: String?,
        offline: Bool,
        torrent: Bool,
        hasSpare: Bool,
        kids: Bool,
        hasExternalApp: Bool
    ) -> Bool {
        if offline || torrent || hasSpare || kids || !hasExternalApp { return false }
        return cantHandle(veraFailed)
    }

    // MARK: - Failure classification (StreamRetrySpec.classifyRetryCode + Android PlayerActivity.describe)

    private static let httpStatusRegex = try? NSRegularExpression(
        pattern: #"(?:http(?:s)?\s+error|server\s+returned|status(?:\s+code)?\s*[:=]?)\s*([45]\d\d)\b|\b(403|404|410|429|500|502|503|504)\s+(?:forbidden|not\s+found|gone|too\s+many|bad\s+gateway|service\s+unavailable|gateway\s+time|internal\s+server|server\s+error)"#,
        options: [.caseInsensitive]
    )

    static func extractHttpStatus(from text: String) -> Int? {
        guard let regex = httpStatusRegex else { return nil }
        let ns = text as NSString
        let matches = regex.matches(in: text, options: [], range: NSRange(location: 0, length: ns.length))
        for match in matches.reversed() {
            for group in 1..<match.numberOfRanges {
                let r = match.range(at: group)
                if r.location != NSNotFound, let code = Int(ns.substring(with: r)), (400...599).contains(code) {
                    return code
                }
            }
        }
        if text.lowercased().contains("5xx server error") {
            return 500
        }
        return nil
    }

    /**
     * Infers a `FailureKind` from mpv's end error code (`mpv_error` enum), error string, and recent sanitized
     * warn/error logs. Priority keeps HTTP status and stream/container errors distinct from decoder errors so
     * link failures never poison codecs (`PickerSpec.isDecoderFailure` / `StreamRetrySpec.decoder_code_only_for_decoder_or_audio`).
     */
    static func inferFailureKind(
        mpvErrorCode: Int32,
        mpvErrorString: String?,
        logs: [String],
        startupTimedOut: Bool = false,
        bandwidthFailed: Bool = false
    ) -> FailureKind {
        if bandwidthFailed { return .bandwidthStall }

        // Scan most-recent logs first with strict priority.
        let recent = logs.reversed()
        let lowerLogs = recent.map { $0.lowercased() }

        // 1. Explicit HTTP 4xx / 5xx status always wins over incidental warnings.
        for line in recent {
            if let status = extractHttpStatus(from: line) {
                return .httpStatus(status)
            }
        }
        if let err = mpvErrorString, let status = extractHttpStatus(from: err) {
            return .httpStatus(status)
        }

        // 2. Explicit mpv init errors (AO / VO / format / nothing to play), using MPVKit's named constants.
        switch mpvErrorCode {
        case MpvError.aoInitFailed:
            return .audioTrackFailed
        case MpvError.voInitFailed:
            return .videoOutputInitFailed
        case MpvError.unsupported, MpvError.unknownFormat:
            return .containerUnsupported
        case MpvError.nothingToPlay:
            return .containerMalformed
        default:
            break
        }

        // 3. Invalid HTTP content type (e.g. HTML error page returned instead of video).
        for line in lowerLogs {
            if line.contains("text/html") || line.contains("invalid content-type") || line.contains("not a media file") {
                return .invalidContentType
            }
        }

        // 4. File not found.
        for line in lowerLogs {
            if line.contains("no such file") || line.contains("file not found") || line.contains("enoent") {
                return .fileNotFound
            }
        }

        // 5. HLS / DASH manifest errors.
        for line in lowerLogs {
            let isManifest = line.contains("[hls]") || line.contains("hls:") || line.contains("m3u8") || line.contains("dash") || line.contains("mpd")
            if isManifest {
                if line.contains("unsupported") { return .manifestUnsupported }
                if line.contains("invalid") || line.contains("malformed") || line.contains("failed to parse") || line.contains("failed to open segment") {
                    return .manifestMalformed
                }
            }
        }

        // 6. Container / demuxer errors (not decoder failures).
        for line in lowerLogs {
            if line.contains("failed to recognize file format") || line.contains("unrecognized file format") {
                return .containerUnsupported
            }
            if line.contains("invalid data found when processing input") || line.contains("moov atom not found") ||
                (line.contains("demux") && (line.contains("malformed") || line.contains("corrupt") || line.contains("error reading"))) {
                return .containerMalformed
            }
        }

        // 7. Network / TLS / timeout errors (checked before decoder warnings so a harmless VideoToolbox fallback
        //    followed by a dropped connection never poisons codec traits).
        for line in lowerLogs {
            if line.contains("timed out") || line.contains("timeout") {
                return .networkTimeout
            }
            if line.contains("connection refused") || line.contains("connection reset") ||
                line.contains("broken pipe") || line.contains("network is unreachable") ||
                line.contains("failed to resolve") || line.contains("could not resolve") ||
                line.contains("name or service not known") || line.contains("nodename nor servname") ||
                line.contains("gnutls") || line.contains("tls fatal") || line.contains("certificate") ||
                line.contains("handshake failed") || line.contains("ssl error") ||
                line.contains("input/output error") || line.contains("i/o error") ||
                line.contains("server closed") || line.contains("end of file") {
                return .networkConnectionFailed
            }
        }

        if startupTimedOut {
            return .startupTimeout
        }

        // 8. Audio / video decoder failures (ignore non-fatal hardware fallback notices).
        for line in lowerLogs {
            if line.contains("falling back") || line.contains("fallback") { continue }
            if (line.contains("[ao]") || line.contains("audio")) &&
                (line.contains("init failed") || line.contains("could not open") || line.contains("failed to initialize") || line.contains("unsupported")) {
                return .audioTrackFailed
            }
            if line.contains("could not open codec") || line.contains("no video decoder") ||
                line.contains("unsupported codec") || line.contains("format not supported") ||
                line.contains("format exceeds") {
                return .videoFormatUnsupported
            }
            if (line.contains("[vd]") || line.contains("[lavc]") || line.contains("decoder")) &&
                (line.contains("failed") || line.contains("error while decoding")) {
                return .videoDecoderFailed
            }
        }

        // 9. Fallback on mpv loading error / error string.
        if mpvErrorCode == MpvError.loadingFailed {
            return .networkConnectionFailed
        }
        if let lowerErr = mpvErrorString?.lowercased() {
            if lowerErr.contains("unrecognized") || lowerErr.contains("unsupported") { return .containerUnsupported }
            if lowerErr.contains("nothing to play") { return .containerMalformed }
            if lowerErr.contains("timed out") || lowerErr.contains("timeout") { return .networkTimeout }
            if lowerErr.contains("loading failed") || lowerErr.contains("connection") { return .networkConnectionFailed }
        }
        return .unknown
    }

    /** Maps a `FailureKind` into `veraFailed`, human-readable message, and transient flag (`StreamRetrySpec.classifyRetryCode`). */
    static func classify(
        kind: FailureKind,
        online: Bool,
        hasSpare: Bool,
        rawMessage: String? = nil
    ) -> ClassifiedFailure {
        let code: RetryCode?
        if !online {
            code = nil
        } else {
            switch kind {
            case .httpStatus: code = .ioBadHttpStatus
            case .fileNotFound: code = .ioFileNotFound
            case .invalidContentType: code = .ioInvalidHttpContentType
            case .containerMalformed: code = .parsingContainerMalformed
            case .containerUnsupported: code = .parsingContainerUnsupported
            case .manifestMalformed: code = .parsingManifestMalformed
            case .manifestUnsupported: code = .parsingManifestUnsupported
            case .videoDecoderFailed: code = .decodingFailed
            case .videoFormatUnsupported: code = .decodingFormatUnsupported
            case .videoOutputInitFailed: code = nil
            case .audioTrackFailed: code = .audioTrackInitFailed
            case .bandwidthStall: code = hasSpare ? .ioVeraBandwidth : nil
            case .networkConnectionFailed, .networkTimeout, .startupTimeout, .unknown: code = nil
            }
        }

        let isTransient: Bool
        switch kind {
        case .networkConnectionFailed, .networkTimeout, .startupTimeout:
            isTransient = true
        case .httpStatus(let s):
            isTransient = !online || s == 429 || s >= 500
        case .fileNotFound, .invalidContentType, .containerMalformed, .containerUnsupported,
             .manifestMalformed, .manifestUnsupported, .bandwidthStall, .unknown:
            // Fetching segments/manifests/headers while offline cannot prove the stream is broken.
            isTransient = !online
        case .videoDecoderFailed, .videoFormatUnsupported, .videoOutputInitFailed, .audioTrackFailed:
            isTransient = false
        }

        let message: String
        switch kind {
        case .httpStatus(let s):
            message = "the server refused it (HTTP \(s))"
        case .fileNotFound:
            message = "the file couldn't be found"
        case .invalidContentType:
            message = "the server didn't return a video"
        case .containerUnsupported:
            message = "its file format isn't supported"
        case .containerMalformed:
            message = "its file couldn't be read"
        case .manifestUnsupported:
            message = "its stream format isn't supported"
        case .manifestMalformed:
            message = "its stream playlist couldn't be read"
        case .videoDecoderFailed, .videoFormatUnsupported:
            message = "this iPhone can't decode its picture or sound (Dolby Vision and 4K HEVC often can't play: pick an HDR10 or 1080p release)"
        case .videoOutputInitFailed:
            message = "the video display couldn't start"
        case .audioTrackFailed:
            message = "this iPhone can't play its sound"
        case .bandwidthStall:
            message = "this connection is too slow for this stream"
        case .networkConnectionFailed, .networkTimeout, .startupTimeout:
            message = "the connection failed"
        case .unknown:
            message = (rawMessage?.isEmpty == false ? rawMessage : nil) ?? "it couldn't be played"
        }

        return ClassifiedFailure(kind: kind, retryCode: code, message: message, isTransient: isTransient)
    }

    // MARK: - Inline reconnect, seek preservation, render gating, EOF & offline wait (`StreamRetrySpec.lean`)

    /** Whether the current `MPV.load` has actually rendered a frame (`StreamRetrySpec.hasRenderedCurrentLoad`).
        Stale `vo-configured` or old `position > 0` before `MPV_EVENT_FILE_LOADED` and active decoding never disarms watchdogs. */
    static func hasRenderedCurrentLoad(
        pendingLoads: Int,
        fileLoaded: Bool,
        voConfigured: Bool,
        coreIdle: Bool,
        buffering: Bool,
        hasFreshTimePos: Bool
    ) -> Bool {
        if pendingLoads > 0 || !fileLoaded { return false }
        if hasFreshTimePos && !coreIdle { return true }
        return voConfigured && !coreIdle && !buffering
    }

    /** Timestamped mpv log entry tagged with its `mpv_wait_event` drain cycle for terminal-EOF filtering. */
    struct TimedLog: Equatable {
        let cycle: UInt64
        let at: Double
        let line: String
    }

    /** Finalized `MPV_EVENT_END_FILE` emitted at `MPV_EVENT_NONE` after all trailing buffered logs have drained. */
    struct DrainedEnd: Equatable {
        let ended: Bool
        let code: Int32
        let error: String?
        let logs: [String]
    }

    /** Ordered main-thread actions finalized at `MPV_EVENT_NONE` so multiple `END_FILE` / `START_FILE`
        transitions in one drain (e.g. `EOF(A) -> START_FILE(B) -> ERROR(B) -> NONE`) execute in exact order
        without dropping an end or letting a successor's reset/error observe the previous file's state. */
    enum DrainAction: Equatable {
        case end(DrainedEnd)
        case startFile
        case mainSlot(Int)
    }

    /**
     * Pure drain-cycle event tracker matching libmpv v0.42.0's `mpv_wait_event` priority order
     * (`player/client.c`: queued events like `END_FILE` -> `PROPERTY_CHANGE` -> buffered `LOG_MESSAGE` -> `NONE`).
     * Used directly by `MPV.readEvents()` and tested directly against out-of-order libmpv delivery sequences.
     */
    struct MpvLogTracker {
        static let maxRecentLogs = 32

        private enum PendingStep {
            case end(ended: Bool, code: Int32, error: String?, progressCycle: UInt64, afterStartInDrain: Bool)
            case startFile
            case mainSlot(Int)
        }

        private(set) var entries: [TimedLog] = []
        /** Dedicated retained slot so bursts of unrelated warnings cannot evict the last recognized error from the 32-line ring. */
        private var lastRecognizedLog: TimedLog?
        private(set) var drainCycle: UInt64 = 1
        private(set) var lastCleanProgressCycle: UInt64 = 0
        private var fileLoaded = false
        private var coreIdle = true
        private var lastTimePos: Double = -1
        private var sawAdvanceInDrain = false
        private var sawRecognizedLogInDrain = false
        private var endCountInDrain = 0
        private var sawStartAfterEndInDrain = false
        private var pendingSteps: [PendingStep] = []

        var isDeferringMain: Bool { endCountInDrain > 0 }

        mutating func resetAll() {
            entries.removeAll(keepingCapacity: true)
            lastRecognizedLog = nil
            drainCycle &+= 1
            lastCleanProgressCycle = 0
            fileLoaded = false
            coreIdle = true
            lastTimePos = -1
            sawAdvanceInDrain = false
            sawRecognizedLogInDrain = false
            endCountInDrain = 0
            sawStartAfterEndInDrain = false
            pendingSteps.removeAll(keepingCapacity: true)
        }

        /** Resets per-file progress for a new `START_FILE`. When an `END_FILE` already occurred in this drain,
            queues `.startFile` strictly after it instead of flushing early before buffered logs arrive.
            Returns `true` when deferred (caller must wait for `finishDrain` to execute the main-thread reset). */
        @discardableResult
        mutating func onStartFile() -> Bool {
            fileLoaded = false
            coreIdle = true
            lastTimePos = -1
            sawAdvanceInDrain = false
            if endCountInDrain == 0 {
                entries.removeAll(keepingCapacity: true)
                lastCleanProgressCycle = 0
                lastRecognizedLog = nil
                return false
            } else {
                sawStartAfterEndInDrain = true
                pendingSteps.append(.startFile)
                return true
            }
        }

        /** Records a deferred main-thread update slot when `isDeferringMain` is true so ordering stays exact. */
        mutating func onDeferredMainSlot(_ slot: Int) {
            pendingSteps.append(.mainSlot(slot))
        }

        mutating func onFileLoaded() {
            fileLoaded = true
        }

        mutating func onCoreIdle(_ idle: Bool) {
            coreIdle = idle
        }

        mutating func onTimePos(_ pos: Double) {
            guard fileLoaded, !coreIdle, pos.isFinite, pos >= 0 else { return }
            if lastTimePos >= 0 && pos > lastTimePos + 0.05 {
                lastTimePos = pos
                sawAdvanceInDrain = true
            } else if lastTimePos < 0 {
                lastTimePos = pos
            }
        }

        mutating func onSeekSettled(_ pos: Double) {
            guard pos.isFinite, pos >= 0 else { return }
            lastTimePos = pos
        }

        mutating func onLog(prefix: String, text: String, now: Double) {
            let clean = StreamRetry.sanitizeLogLine(text)
            guard !clean.isEmpty else { return }
            let formatted = "[\(prefix)] \(clean)"
            let entry = TimedLog(cycle: drainCycle, at: now, line: formatted)
            entries.append(entry)
            if entries.count > Self.maxRecentLogs {
                entries.removeFirst(entries.count - Self.maxRecentLogs)
            }
            if StreamRetry.inferFailureKind(mpvErrorCode: 0, mpvErrorString: nil, logs: [formatted]) != .unknown {
                sawRecognizedLogInDrain = true
                lastRecognizedLog = entry
            }
        }

        mutating func onEnd(ended: Bool, code: Int32, error: String?) {
            let progress = sawStartAfterEndInDrain ? drainCycle &- 1 : lastCleanProgressCycle
            endCountInDrain += 1
            pendingSteps.append(.end(
                ended: ended,
                code: code,
                error: error,
                progressCycle: progress,
                afterStartInDrain: sawStartAfterEndInDrain
            ))
        }

        /** Called strictly at `MPV_EVENT_NONE` after queued events, property changes, and buffered logs have drained. */
        mutating func finishDrain(now: Double, windowSeconds: Double = 4.0) -> [DrainAction] {
            if sawAdvanceInDrain && !sawRecognizedLogInDrain && endCountInDrain == 0 {
                lastCleanProgressCycle = drainCycle
            }
            // libmpv log messages carry no playlist entry ID (`StreamRetrySpec.canAttributeCurrentDrainLogs`):
            // when multiple END_FILE events or a successor START_FILE after END_FILE share a drain, current-drain
            // logs are ambiguous across files and must not contaminate either file.
            let includeCurrentDrainLogs = endCountInDrain <= 1 && !sawStartAfterEndInDrain
            var actions: [DrainAction] = []
            for step in pendingSteps {
                switch step {
                case .startFile:
                    actions.append(.startFile)
                case .mainSlot(let idx):
                    actions.append(.mainSlot(idx))
                case .end(let ended, let code, let error, let progressCycle, let afterStartInDrain):
                    let logs = resolveLogs(
                        ended: ended,
                        progressCycle: progressCycle,
                        onlyCurrentDrain: afterStartInDrain,
                        includeCurrentDrainLogs: includeCurrentDrainLogs,
                        now: now,
                        windowSeconds: windowSeconds
                    )
                    actions.append(.end(DrainedEnd(ended: ended, code: code, error: error, logs: logs)))
                }
            }
            if sawStartAfterEndInDrain {
                entries.removeAll(keepingCapacity: true)
                lastCleanProgressCycle = 0
                lastRecognizedLog = nil
            }
            pendingSteps.removeAll(keepingCapacity: true)
            sawAdvanceInDrain = false
            sawRecognizedLogInDrain = false
            endCountInDrain = 0
            sawStartAfterEndInDrain = false
            drainCycle &+= 1
            return actions
        }

        func allLogs() -> [String] {
            var out = entries.map(\.line)
            if let retained = lastRecognizedLog, !out.contains(retained.line) {
                out.append(retained.line)
            }
            return out
        }

        private func resolveLogs(
            ended: Bool,
            progressCycle: UInt64,
            onlyCurrentDrain: Bool,
            includeCurrentDrainLogs: Bool,
            now: Double,
            windowSeconds: Double
        ) -> [String] {
            let eligibleEntries = includeCurrentDrainLogs ? entries : entries.filter { $0.cycle < drainCycle }
            let eligibleRetained = (lastRecognizedLog != nil && (includeCurrentDrainLogs || lastRecognizedLog!.cycle < drainCycle))
                ? lastRecognizedLog
                : nil
            if ended {
                var terminal = StreamRetry.terminalEofLogs(
                    eligibleEntries,
                    lastCleanProgressCycle: progressCycle,
                    now: now,
                    windowSeconds: windowSeconds
                )
                if let retained = eligibleRetained {
                    let retainedEligible = StreamRetry.terminalEofLogs(
                        [retained],
                        lastCleanProgressCycle: progressCycle,
                        now: now,
                        windowSeconds: windowSeconds
                    )
                    if let line = retainedEligible.first, !terminal.contains(line) {
                        terminal.append(line)
                    }
                }
                return terminal
            }
            if onlyCurrentDrain {
                guard includeCurrentDrainLogs else { return [] }
                var current = entries.filter { $0.cycle == drainCycle }.map(\.line)
                if let retained = lastRecognizedLog, retained.cycle == drainCycle, !current.contains(retained.line) {
                    current.append(retained.line)
                }
                return current
            }
            var out = eligibleEntries.map(\.line)
            if let retained = eligibleRetained, !out.contains(retained.line) {
                out.append(retained.line)
            }
            return out
        }
    }

    /** Returns only log lines emitted within `windowSeconds` of EOF AND strictly after `lastCleanProgressCycle`
        (`StreamRetrySpec.isTerminalEofLog`). Warnings followed by a warning-free progress drain are recovered and ignored. */
    static func terminalEofLogs(
        _ entries: [TimedLog],
        lastCleanProgressCycle: UInt64,
        now: Double,
        windowSeconds: Double = 4.0
    ) -> [String] {
        let cutoff = now - windowSeconds
        return entries.compactMap { entry in
            guard entry.at >= cutoff, entry.cycle > lastCleanProgressCycle else { return nil }
            return entry.line
        }
    }

    /** Whether `MPV_END_FILE_REASON_EOF` on a stream is a premature connection/truncation drop rather than
        genuine episode completion (`StreamRetrySpec.isPrematureEof`). */
    static func isPrematureEof(
        streaming: Bool,
        offlineDownload: Bool,
        online: Bool,
        rendered: Bool,
        hasErrorLog: Bool,
        positionMs: Int,
        durationMs: Int
    ) -> Bool {
        if !streaming || offlineDownload { return false }
        if !online || !rendered || hasErrorLog { return true }
        if durationMs >= 60_000 && positionMs + 30_000 < durationMs && positionMs * 10 < durationMs * 9 {
            return true
        }
        return false
    }

    /** Position in seconds to reopen from (`StreamRetrySpec.reconnectStartMs`): live pending seek target first,
        then saved offline seek target (survives 5 s pending-seek expiry across offline wait),
        then settled position (preserving backward seeks below `initialStartMs`), else initial `startMs`. */
    static func reconnectStartSeconds(
        started: Bool,
        position: Double,
        pendingSeekTarget: Double?,
        savedOfflineSeekTarget: Double? = nil,
        initialStartMs: Double
    ) -> Double {
        if let target = pendingSeekTarget, target.isFinite {
            return max(0, target)
        }
        if let saved = savedOfflineSeekTarget, saved.isFinite {
            return max(0, saved)
        }
        if started, position.isFinite {
            return max(0, position)
        }
        let initial = initialStartMs.isFinite ? initialStartMs / 1000.0 : 0
        return max(0, initial)
    }

    /** Saved seek target kept across a reopen attempt until the reopened load confirms frame delivery or settles the seek (`StreamRetrySpec.savedSeekAfterReopenStart`). */
    static func savedSeekAfterReopenStart(
        pendingSeekTarget: Double?,
        savedOfflineSeekTarget: Double?
    ) -> Double? {
        if let target = pendingSeekTarget, target.isFinite {
            return max(0, target)
        }
        if let saved = savedOfflineSeekTarget, saved.isFinite {
            return max(0, saved)
        }
        return nil
    }

    /** Clears page `quickPlay.spares` before `playerClosed()` on same-viewer offline error closes (`StreamRetrySpec.shouldClearPageSparesOnClose`). */
    static func shouldClearPageSparesOnClose(
        sameViewer: Bool,
        switching: Bool,
        offlineDownload: Bool,
        online: Bool,
        hasError: Bool
    ) -> Bool {
        sameViewer && !switching && !offlineDownload && !online && hasError
    }

    /** Viewer-guarded script clearing `phone.veraCalledOff()` before an offline error close runs `playerClosed()`. */
    static func jsClearPageSpares(for viewerId: String?) -> String {
        let guardJs = WatchProgress.jsViewerGuard(for: viewerId)
        return "\(guardJs)window.__dxbi && window.__dxbi.phone && window.__dxbi.phone.veraCalledOff && window.__dxbi.phone.veraCalledOff(); "
    }

    /** `PlayerHost` must hide whenever neither live playback nor an active transition cover remains (`StreamRetrySpec.shouldHideHost`). */
    static func shouldHideHost(hasPlayback: Bool, hasTransition: Bool) -> Bool {
        !hasPlayback && !hasTransition
    }

    static func decideRecovery(
        streaming: Bool,
        rendered: Bool,
        online: Bool,
        reopened: Bool,
        waitingForNetwork: Bool = false,
        isTransient: Bool,
        offlineElapsedMs: Int
    ) -> RecoveryAction {
        if !streaming { return .giveUp }
        if !online {
            if offlineElapsedMs < offlineWaitLimitMs && (waitingForNetwork || isTransient) {
                return .waitOffline(remainingMs: offlineWaitLimitMs - offlineElapsedMs)
            }
            return .giveUp
        }
        if !isTransient || reopened { return .giveUp }
        return rendered ? .reopenNow : .giveUp
    }

    // MARK: - Close transition planning (`StreamRetrySpec.planCloseTransition`)

    static func planCloseTransition(
        sameViewer: Bool,
        switching: Bool,
        offline: Bool,
        online: Bool,
        guestInParty: Bool,
        hasError: Bool,
        ended: Bool,
        next: Bool,
        switchLink: String?,
        switchLabel: String?,
        nextTitle: String?,
        classifiedFailure: String?
    ) -> CloseTransitionPlan {
        if !sameViewer || switching || offline {
            return CloseTransitionPlan(kind: nil, label: nil, emitVeraFailed: nil, emitSwitch: nil, allocateToken: false)
        }
        let goNext = next && !guestInParty && !hasError
        let validSwitch = switchLink.flatMap { $0.hasPrefix("#/player/") ? $0 : nil }
        let doSwitch = validSwitch != nil && !hasError && !ended
        let doRetry = hasError && online

        if goNext {
            let label = (nextTitle?.isEmpty == false) ? "Starting \(nextTitle!)…" : "Starting next episode…"
            return CloseTransitionPlan(kind: .nextEpisode, label: label, emitVeraFailed: nil, emitSwitch: nil, allocateToken: true)
        }
        if doSwitch, let link = validSwitch {
            let label = (switchLabel?.isEmpty == false) ? "Switching to \(switchLabel!)…" : "Switching quality…"
            return CloseTransitionPlan(kind: .qualitySwitch, label: label, emitVeraFailed: nil, emitSwitch: link, allocateToken: true)
        }
        if doRetry {
            return CloseTransitionPlan(kind: .retry, label: "Trying another stream…", emitVeraFailed: classifiedFailure, emitSwitch: nil, allocateToken: true)
        }
        return CloseTransitionPlan(kind: nil, label: nil, emitVeraFailed: nil, emitSwitch: nil, allocateToken: false)
    }

    // MARK: - Credits & pendingClose payload enrichment

    /** Earliest valid credits start time (seconds), matching Android `PlayerActivity.finishWith`. */
    static func creditsStart(in segments: [(type: String, start: Double)], duration: Double, hasError: Bool) -> Double {
        guard !hasError, duration > 0, duration.isFinite else { return 0 }
        return segments
            .filter { $0.type == "credits" && $0.start > 0 && $0.start.isFinite }
            .map(\.start)
            .min() ?? 0
    }

    /**
     * Populates Android `PlaybackBus.closed` retry/switch/diagnostic/carry-over fields onto `close`.
     * Preserves cross-viewer safety (`plan` already zeros out `emitVeraFailed`, `emitSwitch`, and `allocateToken`
     * whenever `!sameViewer || switching`).
     */
    static func enrichPendingClose(
        _ close: inout JSON,
        active: JSON?,
        plan: CloseTransitionPlan,
        context: CloseContext,
        nextToken: Int,
        sameViewer: Bool
    ) {
        close["veraSwitch"] = plan.emitSwitch ?? NSNull()
        close["veraFailed"] = plan.emitVeraFailed ?? NSNull()
        close["veraRendered"] = context.veraRendered
        close["veraLogCode"] = context.veraLogCode ?? NSNull()
        close["creditsAt"] = sameViewer && context.creditsAt > 0 && context.creditsAt.isFinite ? context.creditsAt : 0.0
        if sameViewer && nextToken > 0 {
            close["nextToken"] = nextToken
        }
        if let active {
            close["veraLogRetry"] = active.bool("veraLogRetry")
            close["veraLogAttempt"] = active.string("veraLogAttempt")
            close["veraLogKind"] = active.string("veraLogKind")
            close["veraLogTitle"] = active.string("veraLogTitle")
            close["veraLogAccount"] = active.string("veraLogAccount")
            close["veraRelease"] = active.string("veraRelease")
            if let rawManual = active["veraManual"] {
                if let num = rawManual as? NSNumber, CFGetTypeID(num) == CFBooleanGetTypeID() {
                    close["veraManual"] = num.boolValue
                } else if let flag = rawManual as? Bool {
                    close["veraManual"] = flag
                }
            }
            if let rawStart = active["startMs"] {
                if let i = rawStart as? Int {
                    close["startMs"] = i
                } else if let d = rawStart as? Double, d.isFinite {
                    close["startMs"] = d
                } else if let num = rawStart as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID(), num.doubleValue.isFinite {
                    close["startMs"] = num.doubleValue
                }
            }
            if let rawFromZero = active["veraFromZero"] {
                if let num = rawFromZero as? NSNumber, CFGetTypeID(num) == CFBooleanGetTypeID() {
                    close["veraFromZero"] = num.boolValue
                } else if let flag = rawFromZero as? Bool {
                    close["veraFromZero"] = flag
                }
            }
            if let veraNext = active["veraNext"] as? [Any] { close["veraNext"] = veraNext }
            if let veraTried = active["veraTried"] as? [Any] { close["veraTried"] = veraTried }
            if let qualities = active["qualities"] as? [Any] { close["qualities"] = qualities }
            if let resume = active.object("veraResume") { close["veraResume"] = resume }
        }
    }
}
