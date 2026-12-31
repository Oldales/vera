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

    struct Segment: Equatable {
        var type: String
        var start: Double
        var end: Double
        func label(hasNext: Bool, duration: Double) -> String {
            switch type {
            case "intro": return "Skip intro"
            case "recap": return "Skip recap"
            case "credits":
                return PlayerControlsModel.runsToEnd(self, duration: duration) && hasNext ? "Next episode" : "Skip outro"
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

        /** How large a video of this shape is on [screen], what's past its edges too */
        func shown(aspect: Double, on screen: CGSize) -> CGSize {
            guard self != .stretch, aspect > 0 else { return screen }
            let wide = CGSize(width: screen.width, height: screen.width / CGFloat(aspect))
            let tall = CGSize(width: screen.height * CGFloat(aspect), height: screen.height)
            return (wide.height <= screen.height) == (self == .fit) ? wide : tall
        }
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
    private(set) var borrowed: BorrowedAudio!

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
    /** A Skip button for the credits too (Settings; the intro always has one) */
    let skipCredits: Bool
    /** How long before the end the Up Next card comes when nobody knows where the credits are (0: no card then) */
    let nextCardSeconds: Double
    /** The next episode; "" when it has no name, nil when there is none. The page may only know after the start */
    private(set) var nextTitle: String?
    private(set) var nextArt: URL?
    private(set) var upNextSeconds: Int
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
    @ObservationIgnored private var autoSync: SubtitleAutoSync?
    /** The subtitle the viewer tapped in the menu, until it shows */
    @ObservationIgnored private var tappedSubtitle: String?
    @ObservationIgnored private var subtitleTiming = SubtitleTiming.own
    @ObservationIgnored private var sentDelay = 0.0
    /** The connection counts what's loaded: nothing is read a second time over it */
    @ObservationIgnored private var counted = false
    @ObservationIgnored private let soundSource = SoundSource()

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
            applySubtitleMargin()
        }
    }
    var zoom: PlayerControlsModel.PictureZoom = .off {
        didSet {
            guard zoom != oldValue else { return }
            prefs.zoom = zoom
            mpv.measureBars(measuresBars)
            // (the first ones go at once, so they have to be this picture's: mpv says them anew)
            blackBars = PlayerControlsModel.BlackBars()
            heardBars = nil
            applySubtitleMargin()
        }
    }
    var zoomChoices: [PlayerControlsModel.PictureZoom] { PlayerControlsModel.PictureZoom.choices(canMeasure: mpv.canMeasureBars) }
    /** Remove black bars: what is off the screen now */
    private(set) var blackBars = PlayerControlsModel.BlackBars() {
        didSet { applySubtitleMargin() }
    }
    /** The screen the picture is on */
    @ObservationIgnored var screenSize = CGSize.zero {
        didSet { applySubtitleMargin() }
    }
    @ObservationIgnored private var controlsBar = (visible: false, sideways: false)
    @ObservationIgnored private var heardBars: PlayerControlsModel.MeasuredBars?
    /** Seconds the video has played, for the bars that have to stay a while */
    @ObservationIgnored private var barsClock: TimeInterval = 0
    /** In picture in picture the window shows the whole picture, bars and all */
    @ObservationIgnored private var inWindow = false {
        didSet {
            guard inWindow != oldValue else { return }
            // (what the picture was like before says nothing about it afterwards)
            blackBars = PlayerControlsModel.BlackBars()
            heardBars = nil
            mpv.measureBars(measuresBars)
            applySubtitleMargin()
        }
    }
    private var measuresBars: Bool { zoom == .auto && !inWindow }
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
    /** What the viewer added with − and +. Vera's own timing isn't in it */
    var subtitleDelayMs: Int = 0
    /** Subtitles sync themselves (SubtitleAutoSync.swift): the viewer's switch, whether there's one to sync, and how it goes */
    private(set) var autoSyncOn = true
    private(set) var autoSyncPossible = false
    private(set) var autoSyncWords = SubtitleAutoSync.offWords
    /** The timing is the viewer's until Reset */
    private(set) var autoSyncHeld = false
    var autoSubtitles: Bool = true
    var sleepTimer: PlayerControlsModel.SleepTimerMode = .off
    /** The one picked from the list: its row keeps the tick while the time runs down */
    private(set) var sleepChoice: PlayerControlsModel.SleepTimerMode = .off
    private(set) var upNext = PlayerControlsModel.UpNextState()
    @ObservationIgnored var upNextCardVisible: Bool = false
    var streamStats = PlayerControlsModel.StreamStats()
    var party: (code: String, people: [String])?
    /** In a watch party, and whether this viewer hosts it: as the page last said, not as it was when the video started */
    private(set) var inWatchParty = false
    private(set) var hostsParty = false
    /** A guest's video ended: the player waits here until the host moves on, or the guest leaves */
    private(set) var waitsForHost = false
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
    @ObservationIgnored private var playedSeconds = 0
    @ObservationIgnored var suppressProgressOnClose = false
    /** Its first picture has been on screen: until then the player shows its curtain (UI/Lumi/PlayerCurtain.swift) */
    private(set) var hasEverRendered = false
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
    /** It waits with the video still open: when that plays on after all (from what was loaded), the wait is over */
    @ObservationIgnored private var waitsWithVideo = false
    @ObservationIgnored private var pendingOfflineFailure: StreamRetry.ClassifiedFailure?
    @ObservationIgnored private var pathMonitor: NWPathMonitor?
    @ObservationIgnored private var startupTask: Task<Void, Never>?
    @ObservationIgnored private var reopenWatchdogTask: Task<Void, Never>?
    @ObservationIgnored private var offlineGiveUpTask: Task<Void, Never>?
    @ObservationIgnored private var reopenCooldownTask: Task<Void, Never>?

    @ObservationIgnored private var timer: Timer?
    @ObservationIgnored private var lastReport: Date = .distantPast
    @ObservationIgnored private var skipped: Set<String> = []
    /** The parts whose times are Stremio's own guess: any others take their place */
    @ObservationIgnored private var gapTypes: Set<String> = []
    /** It played before the credits: only then are they skipped on their own */
    @ObservationIgnored private var creditsArmed = false
    @ObservationIgnored private var settling: [MPV.Track] = []
    /** The list as it last was with the video open: mpv's own is empty once the video has gone */
    @ObservationIgnored private var lastTracks: [MPV.Track] = []
    /** What was on when the stream was opened again, until it's on again */
    @ObservationIgnored private var keptAudio: PlayerControlsModel.KeptTrack?
    @ObservationIgnored private var keptSubtitle: KeptSubtitle?
    /** The subtitle mpv was asked for last, until its list says so ([showSubtitle]) */
    @ObservationIgnored private var subtitleAsked: SubtitleAutoSync.Asked?
    @ObservationIgnored private var subtitleWait: Task<Void, Never>?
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
        skipCredits = payload.bool("skipCredits")
        nextCardSeconds = payload.double("nextCardMs", 50_000) / 1000
        let next = payload.object("next")
        nextTitle = next?.string("title")
        nextArt = next?.text("thumbnail").flatMap(URL.init(string:))
        upNextSeconds = next == nil ? 0 : Self.countdown(payload)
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
        inWatchParty = inParty
        hostsParty = inParty && payload.bool("partyHost")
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
        case "subtitlesMore": fixtureInitialSheet = .subtitlesMore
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
        let canBorrow: Bool
        #if DEBUG && targetEnvironment(simulator)
        if payload.bool("_veraFixture") {
            canBorrow = payload.bool("_veraBorrowPossible")
        } else {
            canBorrow = payload.text("offline") == nil && !payload.bool("torrent")
                && BorrowRules.isSingleWebFile(url: payload.text("url"), resolvedUrl: payload.text("resolvedUrl"), mimeType: payload.text("mimeType"))
        }
        #else
        canBorrow = payload.text("offline") == nil && !payload.bool("torrent")
            && BorrowRules.isSingleWebFile(url: payload.text("url"), resolvedUrl: payload.text("resolvedUrl"), mimeType: payload.text("mimeType"))
        #endif
        borrowed = BorrowedAudio(
            stremio: stremio,
            payload: payload,
            viewerId: owner.viewerId,
            prefs: prefsStore,
            possible: canBorrow,
            getPosition: { [weak self] in self?.position ?? 0 },
            getDuration: { [weak self] in self?.duration ?? 0 },
            getBuffering: { [weak self] in self?.buffering ?? false },
            getPaused: { [weak self] in self?.paused ?? false },
            getAway: { [weak self] in
                guard let self else { return true }
                return !online || waitingForNetwork || awaitingReopenFrame
            },
            askLoaded: { [weak self] answer in self?.mpv.loadedAhead(answer) },
            getTracks: { [weak self] in
                guard let self else { return [] }
                return self.mpv.tracks.isEmpty ? self.tracks : self.mpv.tracks
            },
            onAttachAudio: { [weak self] url, title, lang, select in
                self?.mpv.addAudio(url, title: title, lang: lang, select: select)
            },
            onRemoveAudio: { [weak self] id in
                self?.mpv.removeAudio(id)
            },
            onSelectAudio: { [weak self] id in
                self?.mpv.select("audio", id)
            },
            onSwitchFile: { [weak self] link, label in
                self?.switchQuality(to: link, label: label)
            },
            onFlash: { [weak self] text in
                self?.show(text)
            }
        )
        pip.onShows = { [weak self] on in self?.inWindow = on }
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
    var isGuestInParty: Bool { inWatchParty && !hostsParty }
    /** Seconds the Up Next card counts down (Settings; 0: never) */
    private static func countdown(_ payload: JSON) -> Int { Int(payload.text("upNext") ?? "10") ?? 0 }

    private func applySubtitleScale() {
        let base = payload.object("subtitleStyle")?.double("size")
        mpv.subtitleScale(PlayerControlsModel.effectiveSubtitleScale(styleSizePercent: base, factor: subtitleSizeFactor))
    }

    /** Lifts live mpv captions above the transport bar while controls are showing (`PhoneControls.kt:383`). */
    func setControlsBarVisible(_ barVisible: Bool, sideways: Bool) {
        controlsBar = (barVisible, sideways)
        applySubtitleMargin()
    }

    private func applySubtitleMargin() {
        #if DEBUG && targetEnvironment(simulator)
        if isFixturePlayback { return }
        #endif
        let margin = PlayerControlsModel.subtitleMarginY(controlsVisible: controlsBar.visible, sideways: controlsBar.sideways)
        // (what Remove black bars cuts below is part of the picture they're in)
        let lift = measuresBars ? blackBars.subtitleLift(shown: fit.shown(aspect: blackBars.aspect, on: screenSize), on: screenSize) : 0
        mpv.subtitleMarginY(margin + lift)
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
            // (a start whose first picture comes after some seconds)
            let wait = payload.double("_veraStarting")
            buffering = wait > 0
            hasEverRendered = wait == 0
            if wait > 0 {
                Task { [weak self] in
                    try? await Task.sleep(for: .seconds(wait))
                    guard let self, !self.closing else { return }
                    self.buffering = false
                    self.hasEverRendered = true
                }
            }
            connectionBanner = payload.text("_veraBanner")
            lookAtUpNext()
            if let left = payload["_veraUpNextLeft"] as? Int { upNext.left = left }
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
            if let sync = payload.object("_veraAutoSync") {
                autoSyncPossible = true
                autoSyncWords = sync.string("words")
                autoSyncHeld = sync.bool("held")
                subtitleDelayMs = sync.int("delayMs")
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
        startAutoSync()
        mpv.onSeekRequested = { [weak self] target in
            guard let self, !self.closing else { return }
            self.autoSync?.moved()
            self.borrowed.onSeek(to: target)
            if !self.online || self.waitingForNetwork {
                self.savedOfflineSeekTarget = target
            }
        }
        mpv.onSeekSettled = { [weak self] position in
            guard let self, !closing, mpv.started, stremio?.ownsActive(self) == true else { return }
            self.savedOfflineSeekTarget = nil
            keepPlace(position, duration: mpv.duration, paused: mpv.paused || buffering, seek: true)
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
        borrowed.start()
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
            let counted = path.isExpensive || path.isConstrained
            Task { @MainActor [weak self] in
                if counted { self?.autoSync?.rest() }
                self?.counted = counted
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
        // (the video is over: there's nothing to reconnect)
        if waitsForHost {
            offlineSince = available ? nil : Date()
            return
        }
        if !available {
            if offlineSince == nil { offlineSince = Date() }
            snapshotOfflineSeekTarget()
            startupTask?.cancel()
            startupTask = nil
            reopenWatchdogTask?.cancel()
            reopenWatchdogTask = nil
            if !hasEverRendered || awaitingReopenFrame || buffering || waitingForNetwork {
                let offlineFailure = pendingOfflineFailure ?? Self.offlineFailure
                let elapsed = offlineSince.map { max(0, Int(Date().timeIntervalSince($0) * 1000)) } ?? 0
                let remaining = max(1, StreamRetry.offlineWaitLimitMs - elapsed)
                beginOfflineWait(failure: offlineFailure, remainingMs: remaining, videoOpen: hasEverRendered && !awaitingReopenFrame)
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

    private static var offlineFailure: StreamRetry.ClassifiedFailure {
        StreamRetry.classify(kind: .networkConnectionFailed, online: false, hasSpare: false)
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
            if ended { finish(ended: true, next: goesOn) }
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
                let advance = goesOn
                sleepTimer = PlayerControlsModel.sleepOnEndOfEpisode(sleepTimer).next
                if isGuestInParty { return waitForHost() }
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

    /** A guest's video is over: Android's player stays open too, until the host changes the episode or they leave */
    private func waitForHost() {
        waitsForHost = true
        buffering = false
        connectionBanner = "It's over. Waiting for the host…"
        if stremio?.ownsActive(self) == true {
            keepPlace(position, duration: duration, paused: paused, seek: false)
        }
    }

    /** Back into a video that was over: mpv has let go of it, so it's opened again there without unpausing a paused player. */
    private func playAgain(from seconds: Double, preservePause: Bool = true) {
        guard waitsForHost else { return }
        // (the host's own end, or the last moment before it: still over)
        guard duration <= 0 || seconds < duration - 2 else { return }
        waitsForHost = false
        let keepPaused = preservePause && mpv.paused
        if !keepPaused && mpv.paused { mpv.play() }
        reopenCurrentStream(at: max(0, seconds))
        if keepPaused { mpv.pause() }
    }

    /** [at]: from there; nil: where it was */
    private func reopenCurrentStream(at: Double? = nil) {
        guard !closing, let address = lastLoadedAddress else { return }
        connectionBanner = "Reconnecting…"
        awaitingReopenFrame = true
        autoSync?.moved()
        keepTracks()
        // (it may go on at another scene: bars that were waited for have to stay on that one too)
        blackBars.waitAnew(now: barsClock + 1)
        let resumeAt = at ?? StreamRetry.reconnectStartSeconds(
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
            audioLanguage: keptAudio.flatMap { $0.lang.isEmpty ? nil : $0.lang } ?? startAudioLanguage,
            subtitleLanguage: startSubtitleLanguage
        )
        if isStreamingOnline { armReopenWatchdog() }
    }

    private func beginOfflineWait(failure: StreamRetry.ClassifiedFailure, remainingMs: Int = StreamRetry.offlineWaitLimitMs, videoOpen: Bool = false) {
        if offlineSince == nil { offlineSince = Date() }
        snapshotOfflineSeekTarget()
        waitingForNetwork = true
        waitsWithVideo = videoOpen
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

    /** What was loaded has more after all (a jump back into it): no picture is waited for any more */
    private func endOfflineWait() {
        offlineGiveUpTask?.cancel()
        offlineGiveUpTask = nil
        waitingForNetwork = false
        waitsWithVideo = false
        pendingOfflineFailure = nil
        connectionBanner = nil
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
        let policy = MediaDestination(payload)
        guard policy.permits(url), policy.permits(from) else { return cantOpen() }
        opening = Task { [weak self] in
            let target: NetGuard.Target
            do {
                // mpv follows redirects itself even when there are no custom headers.
                target = try await NetGuard.follow(from, headers: headers, permits: { policy.permits($0) },
                    ask: NetGuard.mediaAsk { policy.permitsName($0) })
            } catch {
                guard let self, !self.closing, !Task.isCancelled else { return }
                self.finish(ended: false, error: error as? NetGuard.Stop == .blockedMedia
                    ? PlayAnswer.deniedMessage : "its address can't be checked")
                return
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
        let policy = MediaDestination(payload)
        soundSource.set(isTorrent ? nil : address, headers, permits: { policy.permits($0) }, permitsName: { policy.permitsName($0) })
        mpv.load(address, start: payload.double("startMs") / 1000, headers: headers,
                 audioLanguage: startAudioLanguage, subtitleLanguage: startSubtitleLanguage)
        if isStreamingOnline { armStartupTimeout() }
    }

    /** The languages mpv starts in: the title's own remembered ones, else the settings' */
    private var startAudioLanguage: String? { prefs.audioLanguage ?? payload.text("audioLanguage") }
    private var startSubtitleLanguage: String? {
        guard let saved = PlayerControlsModel.SavedSubtitles.parse(prefs.subtitleChoice) else { return payload.text("subtitleLanguage") }
        if saved.off { return nil }
        return saved.lang.isEmpty ? payload.text("subtitleLanguage") : saved.lang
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
        // (mpv's last words can come after closing: nothing is fetched for it any more)
        guard !closing else { return }
        fileLoaded = true
        addSubtitles(subtitles)
        startSubtitles()
        borrowed.onVideoReloaded()
        // (subtitle files keep coming for a while: only then the second language counts)
        subtitleWait?.cancel()
        subtitleWait = Task { [weak self] in
            try? await Task.sleep(for: .seconds(15))
            guard let self, !Task.isCancelled, !closing else { return }
            subtitlesWaited = true
            startSubtitles()
        }
    }

    /** What was on, to be on again once the same stream is opened anew */
    private enum KeptSubtitle {
        case off
        case on(PlayerControlsModel.KeptTrack)
    }

    private func kept(_ track: MPV.Track) -> PlayerControlsModel.KeptTrack {
        PlayerControlsModel.KeptTrack(
            id: track.id, lang: track.lang, title: track.title,
            address: track.external ? subtitleSources[track.file] ?? track.file : nil
        )
    }

    /**
     * Before the stream is opened again: mpv forgets the subtitle files it was given and numbers them anew, so what's
     * on is kept by what it is. Files on their way are called off: `loaded` adds the whole list again
     */
    private func keepTracks() {
        // (a second drop before the first came back: what was on before that still counts)
        if !lastTracks.isEmpty, keptAudio == nil, keptSubtitle == nil {
            keptAudio = lastTracks.first { $0.type == "audio" && $0.selected && !isBorrowedTrack($0) }.map { kept($0) }
            if let shown = lastTracks.first(where: { $0.type == "sub" && $0.selected }) {
                keptSubtitle = .on(kept(shown))
            } else {
                keptSubtitle = .off
            }
        }
        subtitleAsked = nil
        fileLoaded = false
        subtitlesWaited = false
        lastTurnedOffSubtitleId = nil
        subtitleQueue = []
        for task in subtitleFetches.values { task.cancel() }
        subtitleFetches = [:]
    }

    /** The same sound and subtitles as before the stream was opened again. True while that decides the subtitles */
    private func putBackTracks(_ now: [MPV.Track]) -> Bool {
        if let sound = keptAudio {
            let options = now.filter { $0.type == "audio" }
            if let id = PlayerControlsModel.sameTrack(as: sound, in: options.map { kept($0) }) {
                if options.first(where: { $0.id == id })?.selected != true { mpv.select("audio", id) }
            }
            if !options.isEmpty { keptAudio = nil }
        }
        guard let subtitle = keptSubtitle, !now.isEmpty else { return keptSubtitle != nil }
        let options = now.filter { $0.type == "sub" }
        switch subtitle {
        case .off:
            if options.contains(where: \.selected) { showSubtitle(nil, back: true) }
            // (off when nothing had been picked: one that comes later may still be the one to start with)
            keptSubtitle = nil
            return subtitlesPicked
        case .on(let track):
            if let id = PlayerControlsModel.sameTrack(as: track, in: options.map { kept($0) }) {
                if options.first(where: { $0.id == id })?.selected != true { showSubtitle(id, back: true) }
                keptSubtitle = nil
                return true
            }
            // (an added file comes back a moment later; one that never does leaves it to the usual rules)
            if subtitlesWaited { keptSubtitle = nil }
            return !subtitlesWaited
        }
    }

    private func addSubtitles(_ list: [Subtitle]) {
        guard !closing else { return }
        // a download's own files are on the phone already (Downloads.playback); a path from anywhere else isn't opened
        let saved = payload.text("offline") != nil ? list.filter { $0.url.hasPrefix("/") } : []
        for s in saved { mpv.addSubtitle(s.url, title: s.label, lang: s.lang, start: startsItself(s)) }
        // (fetched before the stream was opened again: still on the phone)
        let fetched = Dictionary(subtitleSources.map { ($0.value, $0.key) }, uniquingKeysWith: { first, _ in first })
        for s in list {
            if let file = fetched[s.url], FileManager.default.fileExists(atPath: file) {
                mpv.addSubtitle(file, title: s.label, lang: s.lang, start: startsItself(s))
            }
        }
        let web = list.filter { !$0.url.hasPrefix("/") && fetched[$0.url] == nil }
        // (the one to switch on first)
        subtitleQueue += web.filter(\.start) + web.filter { !$0.start }
        fetchSubtitles()
    }

    /** The one the page wants on as the video starts, unless the viewer has picked, the title remembers, or it's a reopened stream */
    private func startsItself(_ s: Subtitle) -> Bool {
        s.start && !subtitlesPicked && keptSubtitle == nil && subtitleAsked?.back != true && prefs.subtitleChoice == nil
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
                guard let self, !self.closing, !Task.isCancelled else {
                    // (closed, or called off, while the last of it was being saved: the folder has gone, and this goes too)
                    try? FileManager.default.removeItem(at: file)
                    return
                }
                self.subtitleFetches[id] = nil
                if let problem {
                    print("[dx.bi] a subtitle couldn't be fetched: \(problem.localizedDescription)")
                } else {
                    self.subtitleSources[file.path] = s.url
                    self.mpv.addSubtitle(file.path, title: s.label, lang: s.lang, start: self.startsItself(s))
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
        // (mpv's last words can come after closing)
        guard !closing else { return }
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
                // (picked while it was being opened again, after its tracks had come)
                if keptAudio != nil || keptSubtitle != nil { startSubtitles() }
            }
        }
        if position != mpv.position { position = mpv.position }
        if duration != mpv.duration { duration = mpv.duration }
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
            // (with sound from another copy the video can wait for that, which is nothing the listening does)
            if !borrowed.busy, !borrowed.plays { autoSync?.waits(buffering) }
            if !buffering && connectionBanner == "Reconnecting…" { connectionBanner = nil }
            if !buffering, waitingForNetwork, waitsWithVideo { endOfflineWait() }
        }
        if speed != mpv.speed { speed = mpv.speed; nowPlaying() }
        if startedWith != mpv.tracks {
            followSubtitles()
            startSubtitles()
        }
        // (once for each change: a wait started anew at every frame would never be over while it plays)
        if !mpv.tracks.isEmpty, tracks != mpv.tracks, settling != mpv.tracks || tracks.isEmpty { settleTracks() }
        borrowed.onUpdate(position: position, tracks: mpv.tracks, loaded: fileLoaded)
        hearBars()
        pip.refresh()
        autoSkipIfDue()
        if !closing { lookAtUpNext() }
    }

    private func hearBars() {
        guard measuresBars, let bars = mpv.bars, bars != heardBars else { return }
        heardBars = bars
        // (the second it is in counts from its end)
        blackBars.hear(bars, now: barsClock + 1)
    }

    /** How much larger than its fit the video is drawn on a screen of [size] */
    func pictureScale(on size: CGSize) -> Double {
        guard zoom == .auto else { return zoom.scale }
        return blackBars.scale(shown: fit.shown(aspect: blackBars.aspect, on: size), on: size)
    }

    private func tick() {
        guard !closing, stremio?.ownsActive(self) == true else { return }
        // (nobody measures for the window: bars that were waited for could be long gone)
        if measuresBars, !paused, !buffering {
            barsClock += 1
            if blackBars.upright.waiting != nil || blackBars.sideways.waiting != nil { blackBars.settle(now: barsClock) }
        }
        // (while the video waits for the network mpv has nothing to say, and the window's own count would go on)
        pip.refresh()
        if !paused { claimSound() }
        if !paused, !buffering, mpv.started { playedSeconds += 1 }
        let sleepOutcome = PlayerControlsModel.tickSleepTimer(sleepTimer, playing: !paused && !buffering, elapsedSeconds: 1)
        if sleepOutcome.next != sleepTimer { sleepTimer = sleepOutcome.next }
        if sleepOutcome.shouldPause {
            mpv.pause()
            show("Sleep timer paused playback")
        }
        // (the connection went a while ago, and what was loaded has run out only now: the two minutes start here. Looked at
        // once a second: a jump within what was loaded is over before that)
        if buffering, !paused, isStreamingOnline, !online, hasEverRendered, !awaitingReopenFrame, !waitingForNetwork, !waitsForHost {
            offlineSince = Date()
            beginOfflineWait(failure: Self.offlineFailure, videoOpen: true)
        }
        if upNext.isOpen {
            let step = PlayerControlsModel.tickUpNext(
                cardVisible: upNextCardVisible,
                playing: !paused && !buffering,
                dismissed: upNext.dismissed,
                remainingSeconds: upNext.left
            )
            if step.nextRemaining != upNext.left { upNext.left = step.nextRemaining }
            if step.shouldAdvance {
                playNext(ended: true)
                return
            }
        }
        stremio?.partyTick(position: position, duration: duration, paused: paused, buffering: buffering, rate: speed)
        // Stremio's watch progress, every few seconds (defer while an async seek target is still settling)
        if mpv.pendingSeekTarget == nil, Date().timeIntervalSince(lastReport) > 5, mpv.started {
            // (waiting for the network isn't watching)
            keepPlace(position, duration: duration, paused: paused || buffering, seek: false)
        }
        nowPlaying()
        // (mpv couldn't show the one it was asked for: what it shows instead counts)
        if subtitleAsked != nil, subtitleIsOn() { followSubtitles() }
        lookAtSync()
    }

    /** Where it is now, kept: by the page for a stream, on the phone for a download */
    private func keepPlace(_ at: Double, duration: Double, paused: Bool, seek: Bool) {
        lastReport = Date()
        if let id = payload.text("offline") { return Downloads.shared.reached(id, ms: at * 1000) }
        stremio?.progress(position: at, duration: duration, paused: paused, creditsAt: creditsStart ?? 0, seek: seek)
    }

    /** Flushes the latest position to the viewer who started playback before a profile switch or sign-out, and as the app is left */
    func flushProgress() {
        guard !closing, mpv.started, stremio?.ownsActive(self) == true else { return }
        let at = mpv.pendingSeekTarget ?? position
        keepPlace(at, duration: duration, paused: paused || buffering, seek: true)
    }

    // MARK: - Skip intro, up next

    /** The parts with times that can be right for this video */
    var parts: [Segment] { segments.filter { PlayerControlsModel.validPart($0, duration: duration) } }

    var hasNext: Bool { nextTitle != nil && !isGuestInParty }

    /** The end goes on to the next episode */
    private var goesOn: Bool {
        PlayerControlsModel.goesOn(
            hasNext: nextTitle != nil, guest: isGuestInParty, dismissed: upNext.dismissed, countdown: upNextSeconds, timer: sleepTimer
        )
    }

    /** The intro, recap or credits playing now */
    private var partNow: Segment? {
        PlayerControlsModel.partNow(
            segments, position: position, duration: duration, guest: isGuestInParty,
            upNextOpen: upNext.isOpen, creditsWatched: upNextSeconds > 0 && upNext.dismissed
        )
    }

    /** The one with a Skip button (for credits only when that's on in Settings) */
    var segment: Segment? {
        guard let part = partNow, part.type != "credits" || skipCredits else { return nil }
        return part
    }

    func skip() {
        guard let part = segment else { return }
        skip(part, goesOn: hasNext)
    }

    private func skip(_ part: Segment, goesOn: Bool) {
        skipped.insert("\(part.type)\(part.start)")
        if PlayerControlsModel.runsToEnd(part, duration: duration) { finish(ended: true, next: goesOn) } else { seekTo(part.end) }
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
        if waitsForHost { return playAgain(from: clamped) }
        #if DEBUG && targetEnvironment(simulator)
        if isFixturePlayback {
            position = clamped
            return
        }
        #endif
        mpv.seek(to: clamped)
    }

    func seekBy(_ delta: Double) {
        if waitsForHost { return playAgain(from: position + delta) }
        #if DEBUG && targetEnvironment(simulator)
        if isFixturePlayback {
            seekTo(position + delta)
            return
        }
        #endif
        mpv.seek(by: delta)
    }

    private func autoSkipIfDue() {
        // (in the small window nothing leaves on its own, as on Android)
        guard !closing, !pip.active, duration > 0 else { return }
        if let credits = creditsStart, position < credits - 5 { creditsArmed = true }
        guard let part = partNow, !skipped.contains("\(part.type)\(part.start)"),
              PlayerControlsModel.skipsItself(
                  mode: autoSkip, guest: isGuestInParty, isCredits: part.type == "credits",
                  runsToEnd: PlayerControlsModel.runsToEnd(part, duration: duration), armed: creditsArmed
              ) else { return }
        skip(part, goesOn: goesOn)
    }

    private var creditsStart: Double? { parts.filter { $0.type == "credits" && $0.start > 0 }.map(\.start).min() }

    /** Brings the Up Next card when it's time, and forgets "Watch credits" once the video is well before them again */
    private func lookAtUpNext() {
        guard PlayerControlsModel.upNextEligible(hasNext: nextTitle != nil, guest: isGuestInParty, countdown: upNextSeconds, timer: sleepTimer) else {
            // (the sleep timer only puts the card away: "Watch credits" stays pressed)
            if isGuestInParty || nextTitle == nil {
                if upNext != .init() { upNext = .init() }
            } else if upNext.isOpen {
                upNext.isOpen = false
            }
            return
        }
        guard !pip.active, let at = PlayerControlsModel.upNextAt(
            credits: creditsStart, duration: duration, countdown: upNextSeconds, card: nextCardSeconds, speed: speed
        ) else { return }
        var look = upNext
        _ = look.sync(position: position, at: at, duration: duration, countdown: upNextSeconds, speed: speed)
        if look != upNext { upNext = look }
    }

    func dismissUpNext() {
        upNext.dismiss()
    }

    func playNext(ended: Bool = false) { finish(ended: ended, next: true) }

    // MARK: - Speed, sleep timer, episodes, party, stream info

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
        sleepChoice = mode
        switch mode {
        case .off: show("Sleep timer off")
        case .endOfEpisode: show("Pausing at end of episode")
        case .countdown(let sec): show("Sleep timer: \(sec / 60) min")
        }
    }

    func adjustSubtitleDelay(by deltaMs: Int) {
        subtitleDelayMs = PlayerControlsModel.stepSubtitleDelayMs(currentMs: subtitleDelayMs, deltaMs: deltaMs)
        if autoSyncOn, autoSyncPossible { autoSync?.press() }
        timeSubtitles(subtitleTiming)
    }

    func resetSubtitleDelay() {
        subtitleDelayMs = 0
        timeSubtitles(subtitleTiming)
        guard autoSyncOn, autoSyncPossible else { return }
        autoSync?.again()
        lookAtSync()
    }

    // MARK: - Subtitles that sync themselves

    private func startAutoSync() {
        autoSyncOn = prefs.autoSync
        guard VeraShared.shared.isHere else { return }
        let source = soundSource
        let sync = SubtitleAutoSync(
            spoken: { SubtitleStart.spoken($0) },
            engine: { VeraShared.shared.subtitleSync() },
            ears: { SoundEars(try source.open()) }
        )
        sync.onChange = { [weak self] in self?.autoSyncChanged() }
        sync.onWrong = { [weak self] in
            // (its last look can end just after they were turned off)
            guard let self, autoSyncOn, autoSyncPossible, !closing else { return }
            show("These subtitles don't seem to match this video", seconds: 4)
        }
        autoSync = sync
    }

    /** The switch in the menu */
    func setAutoSync(_ on: Bool) {
        guard on != autoSyncOn else { return }
        autoSyncOn = on
        #if DEBUG && targetEnvironment(simulator)
        if isFixturePlayback { return }
        #endif
        prefs.autoSync = on
        guard let autoSync else { return }
        if on {
            subtitleDelayMs = 0
        } else {
            // (the file it was asked for, as it is)
            let asked = autoSync.asked?.id
            autoSync.off()
            // (one the viewer tapped just now is on its way)
            if autoSyncPossible, tappedSubtitle == nil,
               let track = mpv.tracks.first(where: { $0.type == "sub" && $0.external && address($0) == asked }),
               track.id != (subtitleAsked.map(\.id) ?? shownSubtitle) { showSubtitle(track.id) }
        }
        timeSubtitles(.own)
        followSubtitles()
        lookAtSync()
    }

    /** Where an added subtitle came from: what it's known by, also when the stream is opened anew */
    private func address(_ track: MPV.Track) -> String { subtitleSources[track.file] ?? track.file }

    /** The one that's on, by mpv's own list */
    private var shownSubtitle: Int? { mpv.tracks.first { $0.type == "sub" && $0.selected }?.id }

    /** Asks mpv for a subtitle (nil: off). [back]: it was on before the stream was opened again */
    private func showSubtitle(_ id: Int?, back: Bool = false) {
        subtitleAsked = .init(id: id, back: back)
        mpv.select("sub", id)
    }

    /** mpv's list is about the subtitle it was asked for last, not still of before that */
    private func subtitleIsOn() -> Bool {
        guard let asked = subtitleAsked else { return true }
        guard asked.isOn(shownSubtitle) else { return false }
        subtitleAsked = nil
        return true
    }

    /** Tells the listener which subtitle shows, and has mpv show what it says */
    private func followSubtitles() {
        // (no tracks, or what was on isn't back yet: the stream is being opened again, and all stays as it was)
        guard let autoSync, !closing, !mpv.tracks.isEmpty, keptSubtitle == nil, subtitleIsOn() else { return }
        let added = mpv.tracks.filter { $0.type == "sub" && $0.external }
        func file(_ track: MPV.Track) -> SubtitleAutoSync.File { .init(id: address(track), lang: track.lang, path: track.file) }
        let now = added.first(where: \.selected).map(file)
        let possible = now != nil && autoSync.isHere
        if autoSyncPossible != possible { autoSyncPossible = possible }
        guard possible, let now, autoSyncOn else {
            autoSync.rest()
            return timeSubtitles(.own)
        }
        let report = SubtitleAutoSync.report(now.id, tapped: tappedSubtitle, asked: autoSync.asked?.id, file: autoSync.file)
        tappedSubtitle = nil
        if report != .same {
            subtitleDelayMs = 0
            autoSync.show(now, picked: report == .picked, others: added.map(file).filter { $0.id != now.id })
        } else if let asked = autoSync.asked {
            autoSync.show(asked, picked: false, others: added.map(file).filter { $0.id != asked.id })
        }
        if autoSync.file != now.id, let better = added.first(where: { address($0) == autoSync.file }) {
            showSubtitle(better.id)
        } else {
            timeSubtitles(autoSync.file == now.id ? autoSync.timing : .own)
        }
    }

    private func autoSyncChanged() {
        guard let autoSync, !closing else { return }
        if autoSyncWords != autoSync.words { autoSyncWords = autoSync.words }
        let held = autoSync.says == "HELD"
        if autoSyncHeld != held { autoSyncHeld = held }
        followSubtitles()
    }

    private func timeSubtitles(_ timing: SubtitleTiming) {
        let delay = timing.mpvDelay(viewerMs: subtitleDelayMs)
        guard timing != subtitleTiming || delay != sentDelay else { return }
        if timing.speed != subtitleTiming.speed { mpv.subtitleSpeed(timing.mpvSpeed) }
        subtitleTiming = timing
        sentDelay = delay
        mpv.subtitleDelay(delay)
    }

    /** Once a second while it's on */
    private func lookAtSync() {
        guard let autoSync, autoSyncOn, autoSyncPossible, !closing else { return }
        // (the line is for the sound that's being fetched)
        if borrowed.busy { autoSync.rest() }
        var now = SubtitleAutoSync.Moment(
            at: position, length: duration,
            plays: hasEverRendered && !paused && !buffering && !awaitingReopenFrame && !waitingForNetwork && !waitsForHost && !borrowed.busy,
            sound: mpv.tracks.first { $0.type == "audio" && $0.selected && !$0.external }?.id
        )
        guard !isOfflineDownload else { return autoSync.look(now) }
        now.counted = counted
        mpv.loadedAhead { [weak self] seconds in
            guard let self, autoSyncOn, autoSyncPossible, !closing else { return }
            now.ahead = seconds
            now.plays = now.plays && !self.borrowed.busy
            self.autoSync?.look(now)
        }
    }

    /** The tracks as they were asked for: with a file of Vera's choice on, the one it took the place of counts as on */
    private func asAsked(_ list: [MPV.Track]) -> [MPV.Track] {
        guard let autoSync, let asked = autoSync.asked?.id, let shown = autoSync.file, shown != asked, tappedSubtitle == nil,
              list.contains(where: { $0.type == "sub" && $0.external && $0.selected && address($0) == shown }),
              let mine = list.first(where: { $0.type == "sub" && $0.external && address($0) == asked }) else { return list }
        return list.map { track in
            guard track.type == "sub" else { return track }
            var copy = track
            copy.selected = track.id == mine.id
            return copy
        }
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
        stremio?.page.js("window.__dxbi && window.__dxbi.partyLeave && window.__dxbi.partyLeave()")
        partyChanged(on: false, host: false)
    }

    /** In a party or not, hosting it or not: the page says so a second or so after it changes */
    private func partyChanged(on: Bool, host: Bool) {
        let wasGuest = isGuestInParty
        if inWatchParty != on { inWatchParty = on }
        if hostsParty != (on && host) { hostsParty = on && host }
        if let newSpeed = speedLock.setParty(on) {
            speed = newSpeed
            mpv.setSpeed(newSpeed)
        }
        nextChanged()
        // (it waited at the end for a host there isn't any more)
        if PlayerControlsModel.closesOnPartyChange(wasGuest: wasGuest, isGuest: isGuestInParty, waiting: waitsForHost) {
            finish(ended: true)
        }
    }

    private func nextChanged() {
        MPRemoteCommandCenter.shared().nextTrackCommand.isEnabled = hasNext
        lookAtUpNext()
    }

    func switchEpisode(_ episode: Video) {
        guard PlayerControlsModel.canSwitchEpisode(
            closing: closing,
            isGuest: isGuestInParty,
            upcoming: episode.upcoming,
            isCurrent: episode.id == currentVideoId
        ) else { return }
        let titleId = veraTitleId
        let metaType = payload.string("metaType").isEmpty ? "series" : payload.string("metaType")
        let showName = title
        let epCode: String = {
            if let s = episode.season, let e = episode.episode {
                return PlayerControlsModel.formatEpisodeLine(episode.title.isEmpty ? "S\(s) E\(e)" : "S\(s) E\(e) · \(episode.title)")
            }
            return episode.title.isEmpty ? showName : episode.title
        }()
        guard let stremio, !titleId.isEmpty else { return finish(ended: false) }
        stremio.playEpisode(type: metaType, id: titleId, title: showName, videoId: episode.id, label: epCode, replacing: self)
    }

    // MARK: - Subtitles and sound

    /**
     * The first list straight away; changes after that once they stop coming. Subtitle files arrive one
     * by one for a while after the start, and each change redrew an open subtitle menu, jumping it about
     */
    private func settleTracks() {
        settling = mpv.tracks
        let audioChanged = tracks.filter { $0.type == "audio" } != mpv.tracks.filter { $0.type == "audio" }
        guard !tracks.isEmpty, !audioChanged else {
            tracksTask?.cancel()
            tracks = mpv.tracks
            return
        }
        tracksTask?.cancel()
        tracksTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(1.5))
            // (none while the stream is being opened again: the menus keep what they had)
            guard let self, !Task.isCancelled, !closing, !mpv.tracks.isEmpty else { return }
            tracks = mpv.tracks
        }
    }

    /** The subtitles the video starts with, worked out again when the sound or the list changes, until the viewer picks */
    private func startSubtitles() {
        guard fileLoaded, !closing else { return }
        startedWith = mpv.tracks
        let now = asAsked(mpv.tracks)
        let waited = keptSubtitle != nil
        let settled = putBackTracks(now)
        if waited, keptSubtitle == nil { followSubtitles() }
        // (what was on before a drop is still what counts until it's on again)
        if !now.isEmpty, keptAudio == nil, keptSubtitle == nil, subtitleAsked?.isOn(shownSubtitle) ?? true { lastTracks = now }
        if settled || subtitlesPicked { return }
        switch PlayerControlsModel.resolveSavedSubtitleChoice(
            savedChoice: prefs.subtitleChoice,
            tracks: ranked(now),
            waited: subtitlesWaited,
            settingsLanguage: payload.text("subtitleLanguage") ?? "",
            dubLanguage: dubLanguage(in: now)
        ) {
        case .turnOff:
            autoSubtitles = false
            showSubtitle(nil)
            return
        case .select(let id):
            autoSubtitles = false
            showSubtitle(id)
            return
        case .leave:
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
        case .off: showSubtitle(nil)
        case .show(let id): showSubtitle(id)
        }
    }

    /**
     * The viewer's own choice (nil: off), which stays whatever the sound is changed to. [tapped]: this very one, in the menu,
     * so Vera shows no other in its place
     */
    func pickSubtitle(_ id: Int?, isAuto: Bool = false, tapped: Bool = false) {
        subtitlesPicked = true
        if id != nil { autoSubtitles = isAuto }
        let all = ranked(asAsked(tracks))
        tappedSubtitle = tapped ? tracks.first { $0.type == "sub" && $0.external && $0.id == id }.map { address($0) } : nil
        // (tapped away and back at once: mpv's list is still of before the first tap, and has yet to say that one)
        let pending = subtitleAsked != nil
        subtitleAsked = nil
        let reloading = awaitingReopenFrame || !fileLoaded
        if let id {
            if let picked = all.first(where: { $0.trackId == id }) {
                prefs.subtitleChoice = PlayerControlsModel.SavedSubtitles.on(picked)
            }
            if reloading, let track = tracks.first(where: { $0.type == "sub" && $0.id == id }) {
                keptSubtitle = .on(kept(track))
            } else {
                keptSubtitle = nil
            }
        } else {
            let shown = all.first(where: \.selected)
            if let shown { lastTurnedOffSubtitleId = shown.trackId }
            prefs.subtitleChoice = PlayerControlsModel.SavedSubtitles.off(shown: shown, before: prefs.subtitleChoice)
            keptSubtitle = reloading ? .off : nil
        }
        choose("sub", id, sendToMpv: !reloading)
        // (the one that's on already, or off when none was: mpv has nothing to say then)
        if !reloading, !pending, subtitleIsOn() { followSubtitles() }
    }

    func pickAudio(_ id: Int, lang: String?) {
        let track = tracks.first { $0.type == "audio" && $0.id == id }
        let isBorrowed = track.map(isBorrowedTrack) ?? false
        if isBorrowed {
            // (it's switched to once there's enough of it)
            guard borrowed.pickAgain() else { return }
        } else {
            borrowed.pickOwn()
            prefs.audioLanguage = lang
        }
        let reloading = awaitingReopenFrame || !fileLoaded
        if reloading, let track, !isBorrowed {
            keptAudio = kept(track)
        } else {
            keptAudio = nil
        }
        choose("audio", id, sendToMpv: !reloading)
    }

    func isBorrowedTrack(_ track: MPV.Track) -> Bool {
        track.type == "audio" && track.external && borrowed.owns(file: track.file)
    }

    /** Ticked at once: mpv says so a moment later, and a list that's still filling later still */
    private func choose(_ type: String, _ id: Int?, sendToMpv: Bool = true) {
        func ticked(_ list: [MPV.Track], _ id: Int?) -> [MPV.Track] {
            list.map { track in
                guard track.type == type else { return track }
                var copy = track
                copy.selected = track.id == id
                return copy
            }
        }
        // (just after the stream was opened again the menu still has the old numbers, and an added file may not be back yet)
        var number = id
        var missing: PlayerControlsModel.KeptTrack?
        if sendToMpv, tracks != mpv.tracks, let track = tracks.first(where: { $0.type == type && $0.id == id }) {
            number = PlayerControlsModel.sameTrack(as: kept(track), in: mpv.tracks.filter { $0.type == type }.map { kept($0) })
            if number == nil { missing = kept(track) }
        }
        tracks = ticked(tracks, id)
        if missing == nil { lastTracks = ticked(lastTracks, number) }
        #if DEBUG && targetEnvironment(simulator)
        if isFixturePlayback { return }
        #endif
        guard sendToMpv else { return }
        if let missing {
            // (its old number is another's by now: putBackTracks has it on once it's there)
            if type == "sub" { keptSubtitle = .on(missing) } else { keptAudio = missing }
        } else if type == "sub" {
            showSubtitle(number)
        } else {
            mpv.select(type, number)
        }
        // (what mpv ends up with counts, also when it couldn't)
        settleTracks()
    }

    /** Phone one-tap CC toggle matching Android `PhoneControls.toggleSubtitles()`. */
    func toggleSubtitles() {
        if subtitlesOn {
            pickSubtitle(nil)
            show("Subtitles off")
            return
        }
        guard let pick = subtitleToTurnOn(PlayerControlsModel.ccPick) else {
            show("No subtitles found")
            return
        }
        pickSubtitle(pick.trackId, isAuto: autoSubtitles)
        show("Subtitles on")
    }

    /** The switch in the Subtitles menu, which shows by itself that they're on or off. [first]: the one to show when none is in the
     *  viewer's languages */
    func switchSubtitles(_ on: Bool, first: Int?) {
        if !on {
            pickSubtitle(nil)
        } else if let pick = subtitleToTurnOn(PlayerControlsModel.ccMatch) {
            pickSubtitle(pick.trackId, isAuto: autoSubtitles)
        } else if let first {
            pickSubtitle(first, tapped: true)
        }
    }

    private typealias SubtitlePick = ([PlayerControlsModel.RankedSubtitle], PlayerControlsModel.SavedSubtitles?, String, [String], String?) -> PlayerControlsModel.RankedSubtitle?

    /** What was on before, else what fits the viewer best, by [pick] */
    private func subtitleToTurnOn(_ pick: SubtitlePick) -> PlayerControlsModel.RankedSubtitle? {
        let all = rankedSubtitles
        return lastTurnedOffSubtitleId.flatMap { id in all.first { $0.trackId == id } } ?? pick(
            all,
            PlayerControlsModel.SavedSubtitles.parse(prefs.subtitleChoice),
            payload.text("subtitleLanguage") ?? payload.string("subtitleMenuLanguage"),
            preferredSubtitleLanguages,
            dubLanguage
        )
    }

    var audioTracks: [MPV.Track] {
        tracks.filter { $0.type == "audio" && (!$0.external || isBorrowedTrack($0)) }
    }
    var subtitleTracks: [MPV.Track] { tracks.filter { $0.type == "sub" } }
    var subtitlesOn: Bool { subtitleTracks.contains(where: \.selected) }

    /** Spoken language when the playing audio is a dub (`audio != originalLanguage`); nil otherwise. */
    var dubLanguage: String? { dubLanguage(in: tracks) }

    private func dubLanguage(in list: [MPV.Track]) -> String? {
        PlayerControlsModel.dubLanguage(
            audioLang: list.first { $0.type == "audio" && $0.selected }?.lang,
            originalLanguage: payload.text("originalLanguage")
        )
    }

    private var preferredSubtitleLanguages: [String] {
        PlayerControlsModel.preferredLanguages([PlayerControlsModel.SavedSubtitles.parse(prefs.subtitleChoice)?.lang] + subtitleMenuLanguages)
    }

    /** The viewer's languages for the Subtitles menu: by their settings, never by the last pick, or its rows would move */
    var subtitleMenuLanguages: [String] {
        PlayerControlsModel.preferredLanguages([
            payload.text("subtitleLanguage"),
            payload.text("subtitleMenuLanguage"),
            payload.text("subtitleLanguage2"),
            payload.text("audioLanguage"),
            Locale.current.language.languageCode?.identifier,
        ])
    }

    /** The same for audio: the audio language, the one the title was made in, the phone's, then those the video has */
    var audioMenuLanguages: [String] {
        PlayerControlsModel.preferredLanguages(
            [payload.text("audioLanguage"), payload.text("originalLanguage"), Locale.current.language.languageCode?.identifier] + audioTracks.map(\.lang)
        )
    }

    var rankedSubtitles: [PlayerControlsModel.RankedSubtitle] { ranked(tracks) }

    private func ranked(_ list: [MPV.Track]) -> [PlayerControlsModel.RankedSubtitle] {
        list.filter { $0.type == "sub" }.map { t in
            PlayerControlsModel.RankedSubtitle(
                trackId: t.id,
                lang: t.lang,
                title: t.title,
                forced: t.forced,
                source: PlayerControlsModel.SubtitleSource(sourceString: source(of: t)),
                selected: t.selected,
                caption: t.hearingImpaired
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
            let name = isBorrowedTrack(sel)
                ? (borrowed.has?.name ?? PlayerControlsModel.languageDisplayName(sel.lang, fallback: sel.title.isEmpty ? "Audio" : sel.title))
                : PlayerControlsModel.languageDisplayName(sel.lang, fallback: sel.title.isEmpty ? "Audio" : sel.title)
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
        case "seek": if waitsForHost { playAgain(from: c.double("ms") / 1000) } else { mpv.seek(to: c.double("ms") / 1000) }
        case "rate": mpv.setSpeed(c.double("rate", 1))
        case "close": finish(ended: false)
        case "party":
            let on = c.bool("on")
            party = on ? (c.string("code"), c.strings("people")) : nil
            partyChanged(on: on, host: c.bool("host"))
        // the next episode, known after the player opened (null: there is none)
        case "next":
            let next = c.object("next")
            nextTitle = next?.string("title")
            nextArt = next?.text("thumbnail").flatMap(URL.init(string:))
            if next == nil { upNextSeconds = 0 } else if upNextSeconds <= 0 { upNextSeconds = Self.countdown(payload) }
            nextChanged()
        case "skips":
            let more: [Segment] = c.objects("list").map { o in
                Segment(type: o.string("type"), start: o.double("start"), end: o.isNull("end") ? -1 : o.double("end", -1))
            }
            let fromGaps = c.string("source") == "stremio"
            if let merged = PlayerControlsModel.mergeSkips(have: segments, gapTypes: gapTypes, incoming: more, fromGaps: fromGaps) {
                segments = merged.parts
                if fromGaps { gapTypes.formUnion(merged.types) } else { gapTypes.subtract(merged.types) }
            }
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

    func show(_ text: String, seconds: Double = 2.5) {
        flash = text
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            if let self, flash == text { flash = nil }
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
        center.skipForwardCommand.addTarget { [weak self] e in self?.seekBy((e as? MPSkipIntervalCommandEvent)?.interval ?? 10); return .success }
        center.skipBackwardCommand.addTarget { [weak self] e in self?.seekBy(-((e as? MPSkipIntervalCommandEvent)?.interval ?? 10)); return .success }
        center.changePlaybackPositionCommand.addTarget { [weak self] e in
            if let e = e as? MPChangePlaybackPositionCommandEvent { self?.seekTo(e.positionTime) }
            return .success
        }
        center.nextTrackCommand.addTarget { [weak self] _ in
            guard let self, self.hasNext else { return .noSuchContent }
            self.playNext()
            return .success
        }
        center.nextTrackCommand.isEnabled = hasNext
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
        subtitleWait?.cancel()
        subtitleWait = nil
        tracksTask?.cancel()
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
            in: parts.map { ($0.type, $0.start) },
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
            suppressProgress: suppressProgressOnClose,
            playedMs: playedSeconds * 1000
        )
        if seekTarget != nil && mpv.started && error == nil && !ended && !suppressProgressOnClose, stremio?.ownsActive(self) == true {
            stremio?.progress(position: at, duration: length, paused: true, creditsAt: creditsAt, seek: true)
        }
        pip.end()
        borrowed.release()
        autoSync?.close()
        autoSync = nil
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
