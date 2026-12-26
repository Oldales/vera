import AVFoundation
import Foundation
import MediaPlayer
import Network
import Observation
import UIKit

/**
 * One stream playing: what the page handed over (dxbi-tv.js's play payload), the player, and what
 * goes back to the page (watch progress, the watch party, how it closed).
 */
@MainActor
@Observable
final class Playback: Identifiable, PlayLaneActive {

    struct Segment {
        var type: String
        var start: Double
        var end: Double
        func label(hasNext: Bool, duration: Double) -> String {
            switch type {
            case "intro": return "Skip intro"
            case "recap": return "Skip recap"
            case "credits":
                let runsToEnd = end < 0 || (duration > 0 && duration - end <= 15)
                return runsToEnd && hasNext ? "Next episode" : "Skip outro"
            default: return "Skip"
            }
        }
    }

    struct Subtitle {
        var url: String
        var label: String
        var lang: String
        /** "stream": comes with this stream; "addon": a subtitle addon's search by title (may not fit) */
        var source: String
        /** The one to switch on as the video starts (in Stremio's subtitle language) */
        var start = false
    }

    /** How the picture fits the screen */
    enum Fit: String, CaseIterable, Identifiable {
        case fit = "Fit", fill = "Fill", stretch = "Stretch"
        var id: String { rawValue }
        var about: String {
            switch self {
            case .fit: return "The whole picture"
            case .fill: return "Fill the screen"
            case .stretch: return "Stretch to the screen"
            }
        }
        var gravity: AVLayerVideoGravity { self == .fit ? .resizeAspect : self == .fill ? .resizeAspectFill : .resize }
    }

    /** Offer shown when this player can't decode/parse the stream and no untried spares remain. */
    struct OtherAppOffer: Equatable {
        let app: OtherApp
        let reason: String
        let retryCode: String?
    }

    let id = UUID()
    let payload: JSON
    let owner: WatchProgress.Owner
    let mpv: MPV
    @ObservationIgnored let pip: PictureInPicture
    @ObservationIgnored private weak var stremio: Stremio?

    let title: String
    let subtitle: String
    let formattedSubtitle: String
    let episodic: Bool
    let veraTitleId: String
    let currentVideoId: String
    let showClock: Bool
    let qualities: [PlayerControlsModel.QualityOption]
    let currentQualityLabel: String
    let currentProvider: String
    let accent: UIColor
    var segments: [Segment]
    let autoSkip: String
    let nextTitle: String?
    let nextArt: URL?
    let upNextSeconds: Int
    var subtitles: [Subtitle]
    var availableEpisodes: [Video]
    @ObservationIgnored private let prefs: PlayerControlsModel.Prefs
    @ObservationIgnored private var speedLock: PlayerControlsModel.SpeedLock
    @ObservationIgnored private var lastTurnedOffSubtitleId: Int?
    @ObservationIgnored private var fileLoaded = false
    // subtitles from the web: fetched here (SubtitleFetch.swift), a few at a time, into a folder that goes when this closes
    @ObservationIgnored private var subtitleFolder: URL?
    @ObservationIgnored private var subtitleQueue: [Subtitle] = []
    @ObservationIgnored private var subtitleFetches: [UUID: Task<Void, Never>] = [:]
    /** Where each fetched file came from: mpv knows it by its path on the phone */
    @ObservationIgnored private var subtitleSources: [String: String] = [:]
    @ObservationIgnored private let subtitleStart: SubtitleStart
    @ObservationIgnored private var subtitlesPicked = false
    @ObservationIgnored private var subtitlesWaited = false
    @ObservationIgnored private var startedWith: [MPV.Track] = []

    // what the screen shows (copied from mpv as it changes)
    var position: Double = 0
    var duration: Double = 0
    var paused = false
    var buffering = true
    var speed: Double = 1
    var tracks: [MPV.Track] = []
    var fit = Fit.fit {
        didSet {
            mpv.gravity(fit.gravity)
            prefs.fitRaw = fit.rawValue
        }
    }
    var zoom: PlayerControlsModel.PictureZoom = .off {
        didSet { prefs.zoom = zoom }
    }
    var soundMode: PlayerControlsModel.SoundMode = .normal {
        didSet {
            prefs.soundMode = soundMode
            mpv.audioFilter(soundMode.mpvAudioFilter)
        }
    }
    var subtitleSizeFactor: Double = 1.0 {
        didSet {
            prefs.subtitleSizeFactor = subtitleSizeFactor
            applySubtitleScale()
        }
    }
    var subtitleDelayMs: Int = 0
    var autoSubtitles: Bool = true
    var sleepTimer: PlayerControlsModel.SleepTimerMode = .off
    var upNextDismissed: Bool = false
    var upNextRemainingSeconds: Int = 0
    @ObservationIgnored var upNextCardVisible: Bool = false
    var streamStats = PlayerControlsModel.StreamStats()
    var party: (code: String, people: [String])?
    var flash: String?
    #if DEBUG && targetEnvironment(simulator)
    let isFixturePlayback: Bool
    let fixtureSampleSubtitle: String?
    let fixtureInitialSheet: PlayerControlsModel.SheetPage?
    let fixtureInitialLocked: Bool
    let fixtureInitialGuide: Bool
    let fixtureInitialControlsVisible: Bool
    #endif
    /** Connection recovery status shown while reconnecting or waiting offline ("Waiting for the connection…", "Reconnecting…"). */
    var connectionBanner: String?
    /** Non-nil when a decode/format error exhausted all untried spares and an external player is available. */
    var otherAppOffer: OtherAppOffer?

    @ObservationIgnored var closeContext = StreamRetry.CloseContext()
    @ObservationIgnored var suppressProgressOnClose = false
    @ObservationIgnored private var hasEverRendered = false
    @ObservationIgnored private var awaitingReopenFrame = false
    @ObservationIgnored private var savedOfflineSeekTarget: Double?
    @ObservationIgnored private var lastLoadedAddress: String?
    @ObservationIgnored private var lastLoadedHeaders: [String: String] = [:]
    @ObservationIgnored private var pendingSwitch: (link: String, label: String)?
    @ObservationIgnored private var pendingFailureCode: String?
    @ObservationIgnored private var online = true
    @ObservationIgnored private var offlineSince: Date?
    @ObservationIgnored private var reopened = false
    @ObservationIgnored private var waitingForNetwork = false
    @ObservationIgnored private var pendingOfflineFailure: StreamRetry.ClassifiedFailure?
    @ObservationIgnored private var pathMonitor: NWPathMonitor?
    @ObservationIgnored private var startupTask: Task<Void, Never>?
    @ObservationIgnored private var reopenWatchdogTask: Task<Void, Never>?
    @ObservationIgnored private var offlineGiveUpTask: Task<Void, Never>?
    @ObservationIgnored private var reopenCooldownTask: Task<Void, Never>?

    @ObservationIgnored private var timer: Timer?
    @ObservationIgnored private var lastReport: Date = .distantPast
    @ObservationIgnored private var skipped: Set<String> = []
    @ObservationIgnored private var closing = false
    @ObservationIgnored private var artwork: MPMediaItemArtwork?
    @ObservationIgnored private var artworkTask: Task<Void, Never>?
    @ObservationIgnored private var soundWatch: [NSObjectProtocol] = []
    /** A call (or an alarm, Siri) stopped it while it was playing */
    @ObservationIgnored private var cutOff = false
    @ObservationIgnored private var tracksTask: Task<Void, Never>?
    @ObservationIgnored private var opening: Task<Void, Never>?

    init(payload: JSON, stremio: Stremio) {
        self.payload = payload
        self.owner = WatchProgress.Owner(payload: payload, startingViewer: stremio.viewer?.id)
        self.stremio = stremio
        title = payload.string("title")
        subtitle = payload.string("subtitle")
        formattedSubtitle = PlayerControlsModel.formatEpisodeLine(subtitle)
        episodic = !subtitle.isEmpty || payload.string("metaType") == "series"
        veraTitleId = payload.string("veraTitle").isEmpty ? payload.string("metaId") : payload.string("veraTitle")
        currentVideoId = payload.string("videoId")
        showClock = (payload["clock"] as? Bool) ?? true
        qualities = PlayerControlsModel.parseQualities(from: payload)
        currentQualityLabel = qualities.first(where: \.current)?.label ?? payload.string("quality")
        currentProvider = payload.string("provider")
        accent = UIColor(hex: payload.string("accent")) ?? UIColor(red: 0.9, green: 0.66, blue: 0.24, alpha: 1)
        segments = payload.objects("skips").compactMap { o in
            let type = o.string("type")
            guard ["intro", "recap", "credits"].contains(type) else { return nil }
            return Segment(type: type, start: o.double("start"), end: o.isNull("end") ? -1 : o.double("end", -1))
        }.sorted { $0.start < $1.start }
        autoSkip = payload.text("autoSkip") ?? "off"
        let next = payload.object("next")
        nextTitle = next?.text("title")
        nextArt = next?.text("thumbnail").flatMap(URL.init(string:))
        upNextSeconds = next == nil ? 0 : Int(payload.text("upNext") ?? "10") ?? 0
        upNextRemainingSeconds = upNextSeconds
        subtitles = payload.objects("subtitles").compactMap { s in
            guard let url = s.text("url") else { return nil }
            return Subtitle(url: url, label: s.text("label") ?? s.string("lang"), lang: s.string("lang"), source: s.text("source") ?? "addon", start: s.bool("start"))
        }
        let fixtureEps = payload.objects("episodes").map(Video.init)
        if !fixtureEps.isEmpty {
            availableEpisodes = fixtureEps
        } else if let det = stremio.details, !veraTitleId.isEmpty, det.metaId == veraTitleId, !det.videos.isEmpty {
            availableEpisodes = det.videos
        } else {
            availableEpisodes = []
        }
        let prefsStore = PlayerControlsModel.Prefs(viewer: owner.viewerId, title: veraTitleId)
        prefs = prefsStore
        let inParty = payload.bool("party")
        speedLock = PlayerControlsModel.SpeedLock(inParty: inParty, savedSpeed: prefsStore.speed)
        if inParty {
            party = (payload.string("partyCode"), payload.strings("partyPeople"))
        }
        subtitleStart = SubtitleStart(
            off: payload.bool("subtitlesStartOff"),
            foreign: payload.bool("subtitlesForeign"),
            language: payload.string("subtitleMenuLanguage"),
            second: payload.string("subtitleLanguage2"),
            original: payload.string("originalLanguage")
        )
        #if DEBUG && targetEnvironment(simulator)
        isFixturePlayback = payload.bool("_veraFixture")
        fixtureSampleSubtitle = payload.text("_veraSampleSubtitle")
        fixtureInitialLocked = payload.bool("_veraLocked")
        fixtureInitialGuide = payload.bool("_veraGuide")
        fixtureInitialControlsVisible = (payload["_veraControls"] as? Bool) ?? true
        switch payload.string("_veraSheet") {
        case "main": fixtureInitialSheet = .main
        case "subtitles": fixtureInitialSheet = .subtitles
        case "subtitlesAll": fixtureInitialSheet = .subtitlesAll
        case "audio": fixtureInitialSheet = .audio
        case "speed": fixtureInitialSheet = .speed
        case "quality": fixtureInitialSheet = .quality
        case "picture": fixtureInitialSheet = .picture
        case "episodes": fixtureInitialSheet = .episodes
        case "sleepTimer": fixtureInitialSheet = .sleepTimer
        case "party": fixtureInitialSheet = .party
        case "info": fixtureInitialSheet = .info
        default: fixtureInitialSheet = nil
        }
        #endif
        let player = MPV()
        mpv = player
        pip = PictureInPicture(mpv: player)
        stremio.playLane.track(self)
        start()
    }

    /**
     * The app's sound as a video player's: only then is it Now Playing (lock screen, Control Centre).
     * Checked every second while it plays: the web page underneath can change it (to ambient sound,
     * which mixes with others and isn't Now Playing)
     */
    private func claimSound() {
        let session = AVAudioSession.sharedInstance()
        guard session.category != .playback || session.mode != .moviePlayback || !session.categoryOptions.isEmpty else { return }
        try? session.setCategory(.playback, mode: .moviePlayback, options: [])
        try? session.setActive(true)
    }

    /** Calls and headphones: iOS takes the sound for a call, and unplugged headphones leave it to the speaker */
    private func watchSound() {
        let center = NotificationCenter.default
        let session = AVAudioSession.sharedInstance()
        soundWatch = [
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: .main) { [weak self] note in
                let type = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
                let options = AVAudioSession.InterruptionOptions(rawValue: note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
                let resume = options.contains(.shouldResume)
                MainActor.assumeIsolated {
                    if type == AVAudioSession.InterruptionType.began.rawValue { self?.soundTaken() }
                    if type == AVAudioSession.InterruptionType.ended.rawValue { self?.soundBack(resume: resume) }
                }
            },
            center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: .main) { [weak self] note in
                let reason = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
                guard reason == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue else { return }
                MainActor.assumeIsolated { self?.headphonesGone() }
            },
        ]
        // (iOS switched the app's sound off for the call: on again before anything plays)
        mpv.beforePlay = { [weak self] in
            self?.cutOff = false
            try? AVAudioSession.sharedInstance().setActive(true)
        }
    }

    private func soundTaken() {
        guard !mpv.paused else { return }
        mpv.pause()
        cutOff = true
    }

    /** Carries on only when it was playing before (and nobody has touched it since), and iOS says it should */
    private func soundBack(resume: Bool) {
        let was = cutOff
        cutOff = false
        if was, resume, mpv.paused { mpv.play() }
    }

    private func headphonesGone() {
        if !mpv.paused { mpv.pause() }
    }

    private var isOfflineDownload: Bool { payload.text("offline") != nil }
    private var isTorrent: Bool { payload.bool("torrent") }
    private var isStreamingOnline: Bool { !isOfflineDownload && !isTorrent }
    private var isGuestInParty: Bool { payload.bool("party") && !payload.bool("partyHost") }

    private func applySubtitleScale() {
        let base = payload.object("subtitleStyle")?.double("size")
        mpv.subtitleScale(PlayerControlsModel.effectiveSubtitleScale(styleSizePercent: base, factor: subtitleSizeFactor))
    }

    private func start() {
        // Restore per-viewer and per-title preferences (Android VeraPlayerPrefs parity)
        if let rawFit = prefs.fitRaw, let savedFit = Fit(rawValue: rawFit) { fit = savedFit }
        zoom = prefs.zoom
        soundMode = prefs.soundMode
        subtitleSizeFactor = prefs.subtitleSizeFactor
        speed = speedLock.activeSpeed

        #if DEBUG && targetEnvironment(simulator)
        if isFixturePlayback {
            position = payload.double("_veraPosition", 1101)
            duration = payload.double("_veraDuration", 2880)
            paused = payload.bool("_veraPaused")
            buffering = false
            hasEverRendered = true
            if let rem = payload["_veraUpNextLeft"] as? Int { upNextRemainingSeconds = rem }
            tracks = payload.objects("_veraTracks").enumerated().map { idx, t in
                MPV.Track(
                    id: t.int("id") > 0 ? t.int("id") : idx + 1,
                    type: t.string("type"),
                    title: t.string("title"),
                    lang: t.string("lang"),
                    codec: t.string("codec"),
                    channels: t.int("channels"),
                    external: t.bool("external"),
                    forced: t.bool("forced"),
                    file: t.string("file"),
                    selected: t.bool("selected")
                )
            }
            for t in payload.objects("_veraTracks") {
                if let src = t.text("source"), let file = t.text("file"), !file.isEmpty {
                    subtitleSources[file] = src
                }
            }
            if let st = payload.object("_veraStats") {
                streamStats = PlayerControlsModel.StreamStats(
                    quality: st.text("quality") ?? currentQualityLabel,
                    provider: st.text("provider") ?? currentProvider,
                    videoWidth: st.int("width"),
                    videoHeight: st.int("height"),
                    videoCodec: st.string("videoCodec"),
                    fps: st.double("fps"),
                    videoBitrateBps: st.double("bitrateBps"),
                    hdrFormat: st.string("hdr"),
                    audioCodec: st.string("audioCodec"),
                    audioChannels: st.int("audioChannels"),
                    bufferedSeconds: st.double("bufferedSeconds")
                )
            }
            return
        }
        #endif

        claimSound()
        try? AVAudioSession.sharedInstance().setActive(true)
        watchSound()
        if isStreamingOnline { watchNetwork() }
        UIApplication.shared.isIdleTimerDisabled = true
        UIApplication.shared.beginReceivingRemoteControlEvents()
        mpv.onChange = { [weak self] in self?.update() }
        mpv.onSeekRequested = { [weak self] target in
            guard let self, !self.closing else { return }
            if !self.online || self.waitingForNetwork {
                self.savedOfflineSeekTarget = target
            }
        }
        mpv.onSeekSettled = { [weak self] position in
            guard let self, !closing, mpv.started, stremio?.ownsActive(self) == true else { return }
            self.savedOfflineSeekTarget = nil
            lastReport = Date()
            stremio?.progress(position: position, duration: mpv.duration, paused: mpv.paused, seek: true)
        }
        mpv.onLoaded = { [weak self] in self?.loaded() }
        mpv.onEndDetail = { [weak self] ended, code, error, logs in
            self?.handleEnd(ended: ended, code: code, error: error, logs: logs)
        }
        if let style = payload.object("subtitleStyle") { mpv.applySubtitleStyle(style) }
        applySubtitleScale()
        mpv.audioFilter(soundMode.mpvAudioFilter)
        mpv.setSpeed(speedLock.activeSpeed)
        mpv.gravity(fit.gravity)
        open()
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
        remoteCommands()
        nowPlaying()
        loadArtwork()
    }

    private func watchNetwork() {
        let monitor = NWPathMonitor()
        pathMonitor = monitor
        monitor.pathUpdateHandler = { [weak self] path in
            let available = path.status == .satisfied
            Task { @MainActor [weak self] in
                self?.handleNetwork(available: available)
            }
        }
        monitor.start(queue: DispatchQueue(label: "dxbi.playback.net", qos: .utility))
    }

    private func snapshotOfflineSeekTarget() {
        if let pending = mpv.pendingSeekTarget, pending.isFinite {
            savedOfflineSeekTarget = max(0, pending)
        }
    }

    private func handleNetwork(available: Bool) {
        guard !closing, available != online else { return }
        online = available
        if !available {
            if offlineSince == nil { offlineSince = Date() }
            snapshotOfflineSeekTarget()
            startupTask?.cancel()
            startupTask = nil
            reopenWatchdogTask?.cancel()
            reopenWatchdogTask = nil
            if !hasEverRendered || awaitingReopenFrame || buffering || waitingForNetwork {
                let offlineFailure = pendingOfflineFailure ?? StreamRetry.classify(kind: .networkConnectionFailed, online: false, hasSpare: false)
                let elapsed = offlineSince.map { max(0, Int(Date().timeIntervalSince($0) * 1000)) } ?? 0
                let remaining = max(1, StreamRetry.offlineWaitLimitMs - elapsed)
                beginOfflineWait(failure: offlineFailure, remainingMs: remaining)
            }
        } else {
            offlineSince = nil
            offlineGiveUpTask?.cancel()
            offlineGiveUpTask = nil
            if waitingForNetwork {
                waitingForNetwork = false
                pendingOfflineFailure = nil
                reopened = true
                scheduleReopenCooldown()
                reopenCurrentStream()
            } else {
                connectionBanner = nil
                if awaitingReopenFrame {
                    armReopenWatchdog()
                } else if !hasEverRendered && lastLoadedAddress != nil {
                    armStartupTimeout()
                }
            }
        }
    }

    private func armStartupTimeout() {
        startupTask?.cancel()
        startupTask = nil
        guard !closing, isStreamingOnline, !hasEverRendered, online else { return }
        startupTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(StreamRetry.startupTimeoutSeconds))
            guard let self, !Task.isCancelled, !self.closing else { return }
            self.handleStartupTimeout()
        }
    }

    private func armReopenWatchdog() {
        reopenWatchdogTask?.cancel()
        reopenWatchdogTask = nil
        guard !closing, isStreamingOnline, awaitingReopenFrame, online else { return }
        reopenWatchdogTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(StreamRetry.startupTimeoutSeconds))
            guard let self, !Task.isCancelled, !self.closing else { return }
            self.handleReopenTimeout()
        }
    }

    private func handleStartupTimeout() {
        startupTask = nil
        guard !closing, !hasEverRendered, !mpv.rendered, !mpv.paused else { return }
        if !online {
            let offlineFailure = StreamRetry.classify(kind: .startupTimeout, online: false, hasSpare: false)
            beginOfflineWait(failure: offlineFailure)
            return
        }
        let logs = mpv.recentErrorLogs()
        let kind = StreamRetry.inferFailureKind(
            mpvErrorCode: 0,
            mpvErrorString: "timed out",
            logs: logs,
            startupTimedOut: true
        )
        let classified = StreamRetry.classify(
            kind: kind,
            online: true,
            hasSpare: StreamRetry.hasVeraSpare(in: payload)
        )
        failOrOffer(classified)
    }

    private func handleReopenTimeout() {
        reopenWatchdogTask = nil
        guard !closing, awaitingReopenFrame, !mpv.rendered, !mpv.paused else { return }
        awaitingReopenFrame = false
        if !online {
            let offlineFailure = StreamRetry.classify(kind: .startupTimeout, online: false, hasSpare: false)
            beginOfflineWait(failure: offlineFailure)
            return
        }
        let logs = mpv.recentErrorLogs()
        let kind = StreamRetry.inferFailureKind(
            mpvErrorCode: 0,
            mpvErrorString: "timed out",
            logs: logs,
            startupTimedOut: true
        )
        let classified = StreamRetry.classify(
            kind: kind,
            online: true,
            hasSpare: StreamRetry.hasVeraSpare(in: payload)
        )
        failOrOffer(classified)
    }

    private func handleEnd(ended: Bool, code: Int32, error: String?, logs: [String]) {
        guard !closing else { return }
        startupTask?.cancel()
        startupTask = nil
        reopenWatchdogTask?.cancel()
        reopenWatchdogTask = nil
        awaitingReopenFrame = false
        if isOfflineDownload {
            if ended { finish(ended: true, next: nextTitle != nil && upNextSeconds > 0) }
            else { finish(ended: false, error: error ?? "it couldn't be opened") }
            return
        }
        let hasSpare = StreamRetry.hasVeraSpare(in: payload)
        let kind: StreamRetry.FailureKind
        let effectiveError: String?
        if ended {
            let inferredFromLogs = StreamRetry.inferFailureKind(mpvErrorCode: 0, mpvErrorString: nil, logs: logs)
            let premature = StreamRetry.isPrematureEof(
                streaming: isStreamingOnline,
                offlineDownload: isOfflineDownload,
                online: online,
                rendered: mpv.rendered,
                hasErrorLog: inferredFromLogs != .unknown,
                positionMs: Int(max(0, mpv.currentLoadPosition) * 1000),
                durationMs: Int(max(0, mpv.currentLoadDuration) * 1000)
            )
            if !premature {
                let eofSleep = PlayerControlsModel.sleepOnEndOfEpisode(sleepTimer)
                sleepTimer = eofSleep.next
                let advance = !eofSleep.suppressUpNext && !upNextDismissed && nextTitle != nil && upNextSeconds > 0 && !isGuestInParty
                finish(ended: true, next: advance)
                return
            }
            kind = inferredFromLogs != .unknown ? inferredFromLogs : .networkConnectionFailed
            effectiveError = "connection interrupted"
        } else {
            kind = StreamRetry.inferFailureKind(mpvErrorCode: code, mpvErrorString: error, logs: logs)
            effectiveError = error
        }
        let classified = StreamRetry.classify(kind: kind, online: online, hasSpare: hasSpare, rawMessage: effectiveError)
        let offlineElapsedMs = offlineSince.map { max(0, Int(Date().timeIntervalSince($0) * 1000)) } ?? 0
        switch StreamRetry.decideRecovery(
            streaming: isStreamingOnline,
            rendered: hasEverRendered,
            online: online,
            reopened: reopened,
            waitingForNetwork: waitingForNetwork,
            isTransient: classified.isTransient,
            offlineElapsedMs: offlineElapsedMs
        ) {
        case .reopenNow:
            reopened = true
            scheduleReopenCooldown()
            reopenCurrentStream()
        case .waitOffline(let remainingMs):
            beginOfflineWait(failure: classified, remainingMs: remainingMs)
        case .giveUp:
            failOrOffer(classified)
        }
    }

    private func scheduleReopenCooldown() {
        reopenCooldownTask?.cancel()
        reopenCooldownTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(StreamRetry.reopenCooldownSeconds))
            guard let self, !Task.isCancelled, !self.closing else { return }
            self.reopened = false
        }
    }

    private func reopenCurrentStream() {
        guard !closing, let address = lastLoadedAddress else { return }
        connectionBanner = "Reconnecting…"
        awaitingReopenFrame = true
        let resumeAt = StreamRetry.reconnectStartSeconds(
            started: hasEverRendered || mpv.started,
            position: position,
            pendingSeekTarget: mpv.pendingSeekTarget,
            savedOfflineSeekTarget: savedOfflineSeekTarget,
            initialStartMs: payload.double("startMs")
        )
        // Keep the saved seek target until the reopened load confirms frame delivery or settles the seek,
        // so a second network drop mid-reopen never falls back to the stale position.
        savedOfflineSeekTarget = StreamRetry.savedSeekAfterReopenStart(
            pendingSeekTarget: mpv.pendingSeekTarget,
            savedOfflineSeekTarget: savedOfflineSeekTarget
        )
        mpv.load(
            address,
            start: resumeAt,
            headers: lastLoadedHeaders,
            audioLanguage: payload.text("audioLanguage"),
            subtitleLanguage: payload.text("subtitleLanguage")
        )
        if isStreamingOnline { armReopenWatchdog() }
    }

    private func beginOfflineWait(failure: StreamRetry.ClassifiedFailure, remainingMs: Int = StreamRetry.offlineWaitLimitMs) {
        if offlineSince == nil { offlineSince = Date() }
        snapshotOfflineSeekTarget()
        waitingForNetwork = true
        pendingOfflineFailure = failure
        connectionBanner = "Waiting for the connection…"
        offlineGiveUpTask?.cancel()
        offlineGiveUpTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(max(1, remainingMs)))
            guard let self, !Task.isCancelled, !self.closing, self.waitingForNetwork else { return }
            self.waitingForNetwork = false
            let f = self.pendingOfflineFailure ?? failure
            self.pendingOfflineFailure = nil
            self.pendingFailureCode = nil
            self.finish(ended: false, error: f.message)
        }
    }

    private func failOrOffer(_ classified: StreamRetry.ClassifiedFailure) {
        let kids = stremio?.viewer?.kids != false
        let app = (!kids && !isOfflineDownload && !isTorrent) ? OtherApp.find(stremio?.otherApp) : nil
        if let app, StreamRetry.shouldOfferOtherApp(
            veraFailed: classified.retryCode?.rawValue,
            offline: isOfflineDownload,
            torrent: isTorrent,
            hasSpare: StreamRetry.hasVeraSpare(in: payload),
            kids: kids,
            hasExternalApp: true
        ) {
            otherAppOffer = OtherAppOffer(app: app, reason: classified.message, retryCode: classified.retryCode?.rawValue)
            return
        }
        pendingFailureCode = classified.retryCode?.rawValue
        finish(ended: false, error: classified.message)
    }

    func acceptOtherAppOffer() {
        guard !closing, let offer = otherAppOffer, let stremio else { return }
        otherAppOffer = nil
        stremio.handOffFailedStreamToOtherApp(self, app: offer.app)
    }

    func declineOtherAppOffer() {
        guard !closing, let offer = otherAppOffer else { return }
        otherAppOffer = nil
        pendingFailureCode = offer.retryCode
        finish(ended: false, error: offer.reason)
    }

    /** Switches to another quality's `#/player/...` link from the same position. */
    func switchQuality(to link: String, label: String) {
        guard !closing, link.hasPrefix("#/player/") else { return }
        pendingSwitch = (link, label)
        finish(ended: false)
    }

    /**
     * Gives mpv the video: a download's file, or the stream. A stream with headers of its own (an addon's proxyHeaders:
     * cookies, tokens) has its redirects followed first, because mpv would send them on to every site it's led to
     */
    private func open() {
        if payload.text("offline") != nil {
            let path = payload.string("url")
            guard path.hasPrefix("/") else { return cantOpen() }
            return load(path)
        }
        guard let url = NetGuard.webURL(payload.text("url")) else { return cantOpen() }
        // (the address the page's check of the stream ended at, unless that left https)
        let resolved = NetGuard.webURL(payload.text("resolvedUrl")).flatMap { NetGuard.isDowngrade(from: url, to: $0) ? nil : $0 }
        let address = resolved == nil ? payload.string("url") : payload.string("resolvedUrl")
        let from = resolved ?? url
        let headers = NetGuard.headers(NetGuard.sanitize(payload.object("headers")), from: url, to: from)
        guard !headers.isEmpty else { return load(address) }
        opening = Task { [weak self] in
            var target = NetGuard.Target(url: from, headers: [:])
            do {
                target = try await NetGuard.follow(from, headers: headers)
            } catch {
                // (mpv may still play it, but with nothing to give away)
                print("[dx.bi] the stream opens without its headers: \(error.localizedDescription)")
            }
            guard let self, !self.closing, !Task.isCancelled else { return }
            self.load(target.url == from ? address : target.url.absoluteString, headers: target.headers)
        }
    }

    private func load(_ address: String, headers: [String: String] = [:]) {
        // (as the addon wrote it, unless it has a space or a line break inside: those could end the request's first line early)
        let plain = address.trimmingCharacters(in: .whitespacesAndNewlines)
        let broken = !plain.hasPrefix("/") && plain.utf8.contains { $0 <= 32 || $0 == 127 }
        guard let address = broken ? NetGuard.webURL(plain)?.absoluteString : plain else { return cantOpen() }
        lastLoadedAddress = address
        lastLoadedHeaders = headers
        let initialAudio = prefs.audioLanguage ?? payload.text("audioLanguage")
        let initialSub: String?
        if let savedChoice = prefs.subtitleChoice {
            if savedChoice == "off" {
                initialSub = nil
            } else if savedChoice.hasPrefix("on:") {
                let savedLang = String(savedChoice.dropFirst(3)).trimmingCharacters(in: .whitespacesAndNewlines)
                initialSub = savedLang.isEmpty ? payload.text("subtitleLanguage") : savedLang
            } else {
                initialSub = payload.text("subtitleLanguage")
            }
        } else {
            initialSub = payload.text("subtitleLanguage")
        }
        mpv.load(address, start: payload.double("startMs") / 1000, headers: headers,
                 audioLanguage: initialAudio, subtitleLanguage: initialSub)
        if isStreamingOnline { armStartupTimeout() }
    }

    /** (a moment later: this is still being made, and nothing shows it yet) */
    private func cantOpen() {
        opening = Task { [weak self] in
            await Task.yield()
            guard let self, !self.closing else { return }
            if !self.isOfflineDownload && self.online {
                self.pendingFailureCode = StreamRetry.RetryCode.ioFileNotFound.rawValue
            }
            self.finish(ended: false, error: "its address can't be opened")
        }
    }

    private func loaded() {
        fileLoaded = true
        addSubtitles(subtitles)
        startSubtitles()
        // (subtitle files keep coming for a while: only then the second language counts)
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(15))
            guard let self, !closing else { return }
            subtitlesWaited = true
            startSubtitles()
        }
    }

    private func addSubtitles(_ list: [Subtitle]) {
        guard !closing else { return }
        // a download's own files are on the phone already (Downloads.playback); a path from anywhere else isn't opened
        let saved = payload.text("offline") != nil ? list.filter { $0.url.hasPrefix("/") } : []
        for s in saved { mpv.addSubtitle(s.url, title: s.label, lang: s.lang, start: s.start) }
        let web = list.filter { !$0.url.hasPrefix("/") }
        // (the one to switch on first)
        subtitleQueue += web.filter(\.start) + web.filter { !$0.start }
        fetchSubtitles()
    }

    private func fetchSubtitles() {
        guard !closing else { return }
        while subtitleFetches.count < 4, !subtitleQueue.isEmpty {
            let s = subtitleQueue.removeFirst()
            guard let url = URL(string: s.url) else { continue }
            let folder = subtitleFolder ?? SubtitleFetch.newFolder()
            subtitleFolder = folder
            let id = UUID()
            let file = folder.appendingPathComponent("\(id.uuidString).\(SubtitleFetch.ending(url))")
            let streamOrigin = URL(string: payload.string("url"))
            subtitleFetches[id] = Task { [weak self] in
                var problem: Error?
                do { try await SubtitleFetch.save(url, to: file, sameOriginAs: streamOrigin) } catch { problem = error }
                guard let self, !self.closing else {
                    // (closed while the last of it was being saved: the folder has gone, and this goes too)
                    try? FileManager.default.removeItem(at: file)
                    return
                }
                self.subtitleFetches[id] = nil
                if let problem {
                    print("[dx.bi] a subtitle couldn't be fetched: \(problem.localizedDescription)")
                } else {
                    self.subtitleSources[file.path] = s.url
                    self.mpv.addSubtitle(file.path, title: s.label, lang: s.lang, start: s.start)
                }
                self.fetchSubtitles()
            }
        }
    }

    private func dropSubtitles() {
        subtitleQueue = []
        for task in subtitleFetches.values { task.cancel() }
        subtitleFetches = [:]
        if let folder = subtitleFolder { try? FileManager.default.removeItem(at: folder) }
        subtitleFolder = nil
    }

    private func update() {
        // (only what changed: each change redraws what shows it, open menus included)
        if mpv.rendered {
            if !hasEverRendered {
                hasEverRendered = true
                startupTask?.cancel()
                startupTask = nil
                connectionBanner = nil
                savedOfflineSeekTarget = nil
            }
            if awaitingReopenFrame {
                awaitingReopenFrame = false
                reopenWatchdogTask?.cancel()
                reopenWatchdogTask = nil
                connectionBanner = nil
                savedOfflineSeekTarget = nil
            }
        }
        if position != mpv.position { position = mpv.position }
        if duration != mpv.duration { duration = mpv.duration }
        if !upNextDue {
            if upNextDismissed { upNextDismissed = false }
            if upNextRemainingSeconds != upNextSeconds { upNextRemainingSeconds = upNextSeconds }
        }
        if paused != mpv.paused {
            paused = mpv.paused
            nowPlaying()
            if !paused {
                if awaitingReopenFrame && reopenWatchdogTask == nil {
                    armReopenWatchdog()
                } else if !hasEverRendered && startupTask == nil && lastLoadedAddress != nil {
                    armStartupTimeout()
                }
            }
        }
        if buffering != mpv.buffering {
            buffering = mpv.buffering
            if !buffering && connectionBanner == "Reconnecting…" { connectionBanner = nil }
        }
        if speed != mpv.speed { speed = mpv.speed; nowPlaying() }
        if startedWith != mpv.tracks { startSubtitles() }
        if tracks != mpv.tracks { settleTracks() }
        pip.refresh()
        autoSkipIfDue()
    }

    private func tick() {
        guard !closing, stremio?.ownsActive(self) == true else { return }
        if !paused { claimSound() }
        let sleepOutcome = PlayerControlsModel.tickSleepTimer(sleepTimer, playing: !paused && !buffering, elapsedSeconds: 1)
        if sleepOutcome.next != sleepTimer { sleepTimer = sleepOutcome.next }
        if sleepOutcome.shouldPause {
            mpv.pause()
            show("Sleep timer paused playback")
        }
        if !upNextDue {
            if upNextDismissed { upNextDismissed = false }
            if upNextRemainingSeconds != upNextSeconds { upNextRemainingSeconds = upNextSeconds }
        } else {
            let step = PlayerControlsModel.tickUpNext(
                cardVisible: upNextCardVisible,
                playing: !paused && !buffering,
                dismissed: upNextDismissed,
                remainingSeconds: upNextRemainingSeconds
            )
            if step.nextRemaining != upNextRemainingSeconds {
                upNextRemainingSeconds = step.nextRemaining
            }
            if step.shouldAdvance {
                playNext(ended: true)
                return
            }
        }
        stremio?.partyTick(position: position, duration: duration, paused: paused, buffering: buffering, rate: speed)
        // Stremio's watch progress, every few seconds (defer while an async seek target is still settling)
        if mpv.pendingSeekTarget == nil, Date().timeIntervalSince(lastReport) > 5, mpv.started {
            lastReport = Date()
            stremio?.progress(position: position, duration: duration, paused: paused, seek: false)
        }
        nowPlaying()
    }

    /** Flushes the latest position to the viewer who started playback before a profile switch or sign-out. */
    func flushProgress() {
        guard !closing, mpv.started, stremio?.ownsActive(self) == true else { return }
        let at = mpv.pendingSeekTarget ?? position
        lastReport = Date()
        stremio?.progress(position: at, duration: duration, paused: paused, seek: true)
    }

    // MARK: - Skip intro, up next

    /** The intro, recap or credits playing now */
    var segment: Segment? {
        segments.first { s in
            let end = s.end > 0 ? s.end : duration
            return position >= s.start && position < end - 1 && !(s.type == "credits" && upNextDue)
        }
    }

    func skip() {
        guard let s = segment else { return }
        skipped.insert("\(s.type)\(s.start)")
        if s.end > 0 { seekTo(s.end) } else { finish(ended: true, next: nextTitle != nil && !isGuestInParty) }
    }

    func togglePlayPause() {
        #if DEBUG && targetEnvironment(simulator)
        if isFixturePlayback {
            paused.toggle()
            return
        }
        #endif
        mpv.toggle()
    }

    func seekTo(_ seconds: Double) {
        let clamped = max(0, duration > 0 ? min(duration, seconds) : seconds)
        #if DEBUG && targetEnvironment(simulator)
        if isFixturePlayback {
            position = clamped
            return
        }
        #endif
        mpv.seek(to: clamped)
    }

    func seekBy(_ delta: Double) {
        #if DEBUG && targetEnvironment(simulator)
        if isFixturePlayback {
            seekTo(position + delta)
            return
        }
        #endif
        mpv.seek(by: delta)
    }

    private func autoSkipIfDue() {
        guard autoSkip != "off", let s = segment, !skipped.contains("\(s.type)\(s.start)") else { return }
        if autoSkip == "all" || (autoSkip == "intro" && s.type != "credits") { skip() }
    }

    /** The end credits of an episode with another after it: Up Next shows (from the credits, or the last seconds) */
    var upNextDue: Bool {
        guard nextTitle != nil, upNextSeconds > 0, duration > 60, !isGuestInParty, sleepTimer != .endOfEpisode else { return false }
        if let credits = segments.first(where: { $0.type == "credits" }) { return position >= credits.start }
        return duration - position <= Double(upNextSeconds) + 20
    }

    func dismissUpNext() {
        upNextDismissed = true
    }

    func playNext(ended: Bool = false) { finish(ended: ended, next: true) }

    // MARK: - Speed, sleep timer, episodes, party, stream info

    var inWatchParty: Bool { party != nil || payload.bool("party") }

    func pickSpeed(_ rate: Double) {
        guard speedLock.pick(rate) else { return }
        prefs.speed = rate
        speed = rate
        mpv.setSpeed(rate)
    }

    func beginHoldSpeed(_ rate: Double) -> Bool {
        guard speedLock.hold(rate) else { return false }
        speed = rate
        mpv.setSpeed(rate)
        return true
    }

    func endHoldSpeed(before: Double) {
        if let restored = speedLock.releaseHold(before: before) {
            speed = restored
            mpv.setSpeed(restored)
        }
    }

    func setSleepTimer(_ mode: PlayerControlsModel.SleepTimerMode) {
        sleepTimer = mode
        switch mode {
        case .off: show("Sleep timer off")
        case .endOfEpisode: show("Pausing at end of episode")
        case .countdown(let sec): show("Sleep timer: \(sec / 60) min")
        }
    }

    func adjustSubtitleDelay(by deltaMs: Int) {
        subtitleDelayMs = PlayerControlsModel.stepSubtitleDelayMs(currentMs: subtitleDelayMs, deltaMs: deltaMs)
        mpv.subtitleDelay(Double(subtitleDelayMs) / 1000.0)
    }

    func resetSubtitleDelay() {
        subtitleDelayMs = 0
        mpv.subtitleDelay(0)
    }

    func refreshStreamStats() {
        #if DEBUG && targetEnvironment(simulator)
        if isFixturePlayback { return }
        #endif
        mpv.readStreamStats(quality: currentQualityLabel, provider: currentProvider) { [weak self] stats in
            self?.streamStats = stats
        }
    }

    func leaveParty() {
        party = nil
        if let restored = speedLock.setParty(false) {
            speed = restored
            mpv.setSpeed(restored)
        }
        stremio?.page.js("window.__dxbi && window.__dxbi.partyLeave && window.__dxbi.partyLeave()")
    }

    func switchEpisode(_ episode: Video) {
        guard episode.id != currentVideoId else { return }
        let titleId = veraTitleId
        let metaType = payload.string("metaType").isEmpty ? "series" : payload.string("metaType")
        let showName = title
        let epCode: String = {
            if let s = episode.season, let e = episode.episode {
                return episode.title.isEmpty ? "S\(s), E\(e)" : "S\(s), E\(e) · \(episode.title)"
            }
            return episode.title.isEmpty ? showName : episode.title
        }()
        let targetStremio = stremio
        finish(ended: false)
        if !titleId.isEmpty {
            targetStremio?.playEpisode(type: metaType, id: titleId, title: showName, videoId: episode.id, label: epCode)
        }
    }

    // MARK: - Subtitles and sound

    /**
     * The first list straight away; changes after that once they stop coming. Subtitle files arrive one
     * by one for a while after the start, and each change redrew an open subtitle menu, jumping it about
     */
    private func settleTracks() {
        guard !tracks.isEmpty else { tracks = mpv.tracks; return }
        tracksTask?.cancel()
        tracksTask = Task {
            try? await Task.sleep(for: .seconds(1.5))
            if !Task.isCancelled { tracks = mpv.tracks }
        }
    }

    /** The subtitles the video starts with, worked out again when the sound or the list changes, until the viewer picks */
    private func startSubtitles() {
        guard fileLoaded, !subtitlesPicked, !closing else { return }
        let now = mpv.tracks
        startedWith = now
        let ranked = now.filter { $0.type == "sub" }.map { t in
            PlayerControlsModel.RankedSubtitle(
                trackId: t.id,
                lang: t.lang,
                title: t.title,
                forced: t.forced,
                source: PlayerControlsModel.SubtitleSource(sourceString: source(of: t)),
                selected: t.selected
            )
        }
        switch PlayerControlsModel.resolveSavedSubtitleChoice(
            savedChoice: prefs.subtitleChoice,
            tracks: ranked,
            waited: subtitlesWaited
        ) {
        case .turnOff:
            autoSubtitles = false
            mpv.select("sub", nil)
            return
        case .select(let id):
            autoSubtitles = false
            mpv.select("sub", id)
            return
        case .wait:
            return
        case .fallThrough:
            break
        }
        let order = ["video": 0, "stream": 1]
        let choices = now.filter { $0.type == "sub" }.map { t in
            SubtitleStart.Choice(id: t.id, lang: t.lang, label: t.title, forced: t.forced, source: order[source(of: t)] ?? 2)
        }
        let step = subtitleStart.step(
            audio: now.first { $0.type == "audio" && $0.selected }?.lang ?? "",
            shown: now.first { $0.type == "sub" && $0.selected }?.id,
            choices: choices,
            waited: subtitlesWaited
        )
        switch step {
        case .leave: break
        case .off: mpv.select("sub", nil)
        case .show(let id): mpv.select("sub", id)
        }
    }

    /** The viewer's own choice (nil: off), which stays whatever the sound is changed to */
    func pickSubtitle(_ id: Int?, isAuto: Bool = false) {
        subtitlesPicked = true
        autoSubtitles = isAuto
        if let id {
            if let picked = subtitleTracks.first(where: { $0.id == id }) {
                prefs.subtitleChoice = "on:\(picked.lang)"
            }
            #if DEBUG && targetEnvironment(simulator)
            if isFixturePlayback {
                tracks = tracks.map { t in
                    guard t.type == "sub" else { return t }
                    var copy = t; copy.selected = (t.id == id); return copy
                }
                return
            }
            #endif
        } else {
            if let current = subtitleTracks.first(where: \.selected) {
                lastTurnedOffSubtitleId = current.id
            }
            prefs.subtitleChoice = "off"
            #if DEBUG && targetEnvironment(simulator)
            if isFixturePlayback {
                tracks = tracks.map { t in
                    guard t.type == "sub" else { return t }
                    var copy = t; copy.selected = false; return copy
                }
                return
            }
            #endif
        }
        mpv.select("sub", id)
    }

    func pickAudio(_ id: Int, lang: String?) {
        prefs.audioLanguage = lang
        #if DEBUG && targetEnvironment(simulator)
        if isFixturePlayback {
            tracks = tracks.map { t in
                guard t.type == "audio" else { return t }
                var copy = t; copy.selected = (t.id == id); return copy
            }
            return
        }
        #endif
        mpv.select("audio", id)
    }

    /** Phone one-tap CC toggle matching Android `PhoneControls.toggleSubtitles()`. */
    func toggleSubtitles() {
        if subtitlesOn {
            pickSubtitle(nil)
            show("Subtitles off")
            return
        }
        let all = rankedSubtitles
        guard !all.isEmpty else {
            show("No subtitles found")
            return
        }
        if let prevId = lastTurnedOffSubtitleId, all.contains(where: { $0.trackId == prevId }) {
            pickSubtitle(prevId, isAuto: false)
        } else if let best = PlayerControlsModel.topSubtitles(all, langs: preferredSubtitleLanguages, maxCount: 1).first {
            pickSubtitle(best.trackId, isAuto: true)
        } else {
            pickSubtitle(all[0].trackId, isAuto: false)
        }
        show("Subtitles on")
    }

    var audioTracks: [MPV.Track] { tracks.filter { $0.type == "audio" } }
    var subtitleTracks: [MPV.Track] { tracks.filter { $0.type == "sub" } }
    var subtitlesOn: Bool { subtitleTracks.contains(where: \.selected) }

    var preferredSubtitleLanguages: [String] {
        let savedLang: String? = {
            guard let raw = prefs.subtitleChoice, raw.hasPrefix("on:") else { return nil }
            return String(raw.dropFirst(3)).split(separator: "|").first.map(String.init)
        }()
        return PlayerControlsModel.preferredLanguages([
            savedLang,
            payload.text("subtitleLanguage"),
            payload.text("subtitleMenuLanguage"),
            payload.text("subtitleLanguage2"),
            payload.text("audioLanguage"),
            Locale.current.language.languageCode?.identifier,
        ])
    }

    var rankedSubtitles: [PlayerControlsModel.RankedSubtitle] {
        subtitleTracks.map { t in
            PlayerControlsModel.RankedSubtitle(
                trackId: t.id,
                lang: t.lang,
                title: t.title,
                forced: t.forced,
                source: PlayerControlsModel.SubtitleSource(sourceString: source(of: t)),
                selected: t.selected
            )
        }
    }

    var subtitleSummary: String {
        guard let selected = rankedSubtitles.first(where: \.selected) else { return "Off" }
        let name = PlayerControlsModel.languageDisplayName(selected.lang, fallback: selected.title)
        return (autoSubtitles ? "Auto · " : "") + name
    }

    var audioSummary: String {
        var parts: [String] = []
        if let sel = audioTracks.first(where: \.selected) {
            let name = PlayerControlsModel.languageDisplayName(sel.lang, fallback: sel.title.isEmpty ? "Audio" : sel.title)
            parts.append(name)
            if let ch = PlayerControlsModel.channelName(sel.channels) { parts.append(ch) }
        }
        if soundMode != .normal { parts.append(soundMode.label) }
        return parts.joined(separator: " · ")
    }

    /** Where a subtitle comes from: in the video, with this stream, or a subtitle addon's guess */
    func source(of track: MPV.Track) -> String {
        guard track.external else { return "video" }
        if let direct = subtitleSources[track.file], ["video", "stream", "addon"].contains(direct) {
            return direct
        }
        let url = subtitleSources[track.file] ?? track.file
        return subtitles.first { $0.url == url }?.source ?? "addon"
    }

    // MARK: - From the page's watch party

    func control(_ c: JSON) {
        if let pid = c.text("playbackId"), !pid.isEmpty, pid != payload.string("playbackId") { return }
        if let v = c.text("viewer"), WatchProgress.normalize(v) != owner.viewerId { return }
        switch c.string("cmd") {
        case "play": mpv.play()
        case "pause": mpv.pause()
        case "seek": mpv.seek(to: c.double("ms") / 1000)
        case "rate": mpv.setSpeed(c.double("rate", 1))
        case "close": finish(ended: false)
        case "party":
            let on = c.bool("on")
            party = on ? (c.string("code"), c.strings("people")) : nil
            if let newSpeed = speedLock.setParty(on) {
                speed = newSpeed
                mpv.setSpeed(newSpeed)
            }
        case "skips":
            var have = Set(segments.map(\.type))
            let more: [Segment] = c.objects("list").compactMap { o in
                let type = o.string("type")
                guard ["intro", "recap", "credits"].contains(type), have.insert(type).inserted else { return nil }
                return Segment(type: type, start: o.double("start"), end: o.isNull("end") ? -1 : o.double("end", -1))
            }
            if !more.isEmpty { segments = (segments + more).sorted { $0.start < $1.start } }
        case "subtitles":
            var seen = Set(subtitles.map(\.url))
            let more: [Subtitle] = c.objects("list").compactMap { s in
                guard let raw = s.text("url"), !raw.isEmpty, seen.insert(raw).inserted else { return nil }
                return Subtitle(
                    url: raw,
                    label: s.text("label") ?? s.string("lang"),
                    lang: s.string("lang"),
                    source: s.text("source") ?? "addon",
                    start: false
                )
            }
            if !more.isEmpty {
                subtitles.append(contentsOf: more)
                if fileLoaded { addSubtitles(more) }
            }
        case "toast": show(c.string("text"))
        default: break
        }
    }

    func show(_ text: String) {
        flash = text
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(2.5))
            if flash == text { flash = nil }
        }
    }

    // MARK: - Lock screen and Control Centre

    private func nowPlaying() {
        // (mpv's last word can come after closing: the lock screen would show it again)
        guard !closing else { return }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: subtitle.isEmpty ? title : subtitle,
            MPMediaItemPropertyArtist: subtitle.isEmpty ? "" : title,
            MPMediaItemPropertyPlaybackDuration: duration,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: position,
            MPNowPlayingInfoPropertyPlaybackRate: paused ? 0 : speed,
        ]
        if let artwork { info[MPMediaItemPropertyArtwork] = artwork }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    /** The title's poster, for the lock screen and Control Centre */
    private func loadArtwork() {
        // the poster, else the backdrop (a download's are on the phone)
        let urls = [payload.text("poster"), payload.text("background")].compactMap { $0 }.compactMap { link -> URL? in
            link.hasPrefix("/") ? URL(fileURLWithPath: link) : URL(string: link)
        }
        guard !urls.isEmpty else { return }
        artworkTask = Task { [weak self] in
            for attempt in 0..<2 {
                for url in urls {
                    if let image = await Self.picture(url) {
                        guard let self, !self.closing else { return }
                        self.artwork = Self.artwork(image)
                        self.nowPlaying()
                        return
                    }
                    if Task.isCancelled { return }
                }
                if attempt == 0 { try? await Task.sleep(for: .seconds(3)) }
            }
        }
    }

    /** The picture, at most 1000 pixels across (iOS drops an artwork it finds too big) */
    nonisolated private static func picture(_ url: URL) async -> UIImage? {
        let data: Data
        if url.isFileURL {
            guard let d = try? Data(contentsOf: url) else { return nil }
            data = d
        } else {
            var request = URLRequest(url: url, timeoutInterval: 15)
            request.setValue("image/jpeg,image/png,image/*", forHTTPHeaderField: "Accept")
            guard let (d, response) = try? await URLSession.shared.data(for: request),
                  ((response as? HTTPURLResponse)?.statusCode ?? 200) < 400 else { return nil }
            data = d
        }
        guard let image = UIImage(data: data), image.size.width > 0, image.size.height > 0 else { return nil }
        let scale = min(1, 1000 / max(image.size.width * image.scale, image.size.height * image.scale))
        let size = CGSize(width: (image.size.width * image.scale * scale).rounded(), height: (image.size.height * image.scale * scale).rounded())
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
    }

    /**
     * (iOS asks for the picture from its own thread: the closure mustn't belong to the main one.)
     * Drawn at the size it asks for
     */
    nonisolated private static func artwork(_ image: UIImage) -> MPMediaItemArtwork {
        MPMediaItemArtwork(boundsSize: image.size) { @Sendable asked in
            guard asked.width > 0, asked.height > 0, asked != image.size else { return image }
            let fit = min(asked.width / image.size.width, asked.height / image.size.height)
            let size = CGSize(width: max(1, (image.size.width * fit).rounded()), height: max(1, (image.size.height * fit).rounded()))
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            return UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        }
    }

    private func remoteCommands() {
        let center = MPRemoteCommandCenter.shared()
        for command in [center.playCommand, center.pauseCommand, center.togglePlayPauseCommand, center.skipForwardCommand,
                        center.skipBackwardCommand, center.changePlaybackPositionCommand] {
            command.isEnabled = true
        }
        center.playCommand.addTarget { [weak self] _ in self?.mpv.play(); return .success }
        center.pauseCommand.addTarget { [weak self] _ in self?.mpv.pause(); return .success }
        center.togglePlayPauseCommand.addTarget { [weak self] _ in self?.mpv.toggle(); return .success }
        center.skipForwardCommand.preferredIntervals = [10]
        center.skipBackwardCommand.preferredIntervals = [10]
        center.skipForwardCommand.addTarget { [weak self] e in self?.mpv.seek(by: (e as? MPSkipIntervalCommandEvent)?.interval ?? 10); return .success }
        center.skipBackwardCommand.addTarget { [weak self] e in self?.mpv.seek(by: -((e as? MPSkipIntervalCommandEvent)?.interval ?? 10)); return .success }
        center.changePlaybackPositionCommand.addTarget { [weak self] e in
            if let e = e as? MPChangePlaybackPositionCommandEvent { self?.mpv.seek(to: e.positionTime) }
            return .success
        }
        if nextTitle != nil {
            center.nextTrackCommand.isEnabled = true
            center.nextTrackCommand.addTarget { [weak self] _ in self?.playNext(); return .success }
        }
    }

    private func clearRemoteCommands() {
        let center = MPRemoteCommandCenter.shared()
        for command in [center.playCommand, center.pauseCommand, center.togglePlayPauseCommand, center.skipForwardCommand,
                        center.skipBackwardCommand, center.changePlaybackPositionCommand, center.nextTrackCommand] {
            command.removeTarget(nil)
        }
        center.nextTrackCommand.isEnabled = false
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    // MARK: - Closing

    func stopForViewerSwitch() {
        finish(ended: false)
    }

    func finish(ended: Bool, error: String? = nil, next: Bool = false) {
        guard !closing else { return }
        closing = true
        stremio?.playLane.untrack(self)
        timer?.invalidate()
        opening?.cancel()
        startupTask?.cancel()
        startupTask = nil
        reopenWatchdogTask?.cancel()
        reopenWatchdogTask = nil
        awaitingReopenFrame = false
        offlineGiveUpTask?.cancel()
        offlineGiveUpTask = nil
        reopenCooldownTask?.cancel()
        reopenCooldownTask = nil
        pathMonitor?.cancel()
        pathMonitor = nil
        otherAppOffer = nil
        connectionBanner = nil
        artworkTask?.cancel()
        for watch in soundWatch { NotificationCenter.default.removeObserver(watch) }
        soundWatch = []
        let seekTarget = mpv.pendingSeekTarget
        let at = (!ended && error == nil && mpv.started) ? (seekTarget ?? position) : position
        let length = duration
        let atZero = !ended && error == nil && mpv.started && at <= 0
        let creditsAt = StreamRetry.creditsStart(
            in: segments.map { ($0.type, $0.start) },
            duration: length,
            hasError: error != nil
        )
        closeContext = StreamRetry.CloseContext(
            veraFailed: error != nil ? pendingFailureCode : nil,
            veraRendered: hasEverRendered || mpv.rendered,
            veraLogCode: nil,
            creditsAt: creditsAt,
            veraSwitch: (error == nil && !ended) ? pendingSwitch?.link : nil,
            veraSwitchLabel: (error == nil && !ended) ? pendingSwitch?.label : nil,
            online: online,
            guestInParty: isGuestInParty,
            nextTitle: nextTitle,
            suppressProgress: suppressProgressOnClose
        )
        if seekTarget != nil && mpv.started && error == nil && !ended && !suppressProgressOnClose, stremio?.ownsActive(self) == true {
            stremio?.progress(position: at, duration: length, paused: true, seek: true)
        }
        pip.end()
        mpv.quit()
        dropSubtitles()
        UIApplication.shared.isIdleTimerDisabled = false
        clearRemoteCommands()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        if stremio?.playback === self {
            stremio?.closed(position: at, duration: length, ended: ended, error: error, next: next, atZero: atZero)
        } else {
            stremio?.closed(position: at, duration: length, ended: ended, error: error, next: next, payload: payload, atZero: atZero, owner: owner, closeContext: closeContext)
        }
    }
}

extension UIColor {
    convenience init?(hex: String) {
        var s = hex.trimmingCharacters(in: .whitespaces)
        guard s.hasPrefix("#") else { return nil }
        s.removeFirst()
        guard s.count == 6 || s.count == 8, let v = UInt64(s, radix: 16) else { return nil }
        let rgb = s.count == 8 ? v >> 8 : v
        self.init(red: CGFloat((rgb >> 16) & 0xff) / 255, green: CGFloat((rgb >> 8) & 0xff) / 255, blue: CGFloat(rgb & 0xff) / 255, alpha: 1)
    }
}
