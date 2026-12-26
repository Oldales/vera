import AVFoundation
import Foundation
import MediaPlayer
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
        var label: String { type == "intro" ? "Skip Intro" : type == "recap" ? "Skip Recap" : "Skip Credits" }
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
    enum Fit: String, CaseIterable {
        case fit = "Fit", fill = "Fill", stretch = "Stretch"
        var gravity: AVLayerVideoGravity { self == .fit ? .resizeAspect : self == .fill ? .resizeAspectFill : .resize }
    }

    let id = UUID()
    let payload: JSON
    let owner: WatchProgress.Owner
    let mpv: MPV
    @ObservationIgnored let pip: PictureInPicture
    @ObservationIgnored private weak var stremio: Stremio?

    let title: String
    let subtitle: String
    let accent: UIColor
    var segments: [Segment]
    let autoSkip: String
    let nextTitle: String?
    let nextArt: URL?
    let upNextSeconds: Int
    var subtitles: [Subtitle]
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
        didSet { mpv.gravity(fit.gravity) }
    }
    var party: (code: String, people: [String])?
    var flash: String?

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
        accent = UIColor(hex: payload.string("accent")) ?? UIColor(red: 0.9, green: 0.04, blue: 0.08, alpha: 1)
        segments = payload.objects("skips").compactMap { o in
            let type = o.string("type")
            guard ["intro", "recap", "credits"].contains(type) else { return nil }
            return Segment(type: type, start: o.double("start"), end: o.isNull("end") ? -1 : o.double("end", -1))
        }
        autoSkip = payload.text("autoSkip") ?? "off"
        let next = payload.object("next")
        nextTitle = next?.text("title")
        nextArt = next?.text("thumbnail").flatMap(URL.init(string:))
        upNextSeconds = next == nil ? 0 : Int(payload.text("upNext") ?? "10") ?? 0
        subtitles = payload.objects("subtitles").compactMap { s in
            guard let url = s.text("url") else { return nil }
            return Subtitle(url: url, label: s.text("label") ?? s.string("lang"), lang: s.string("lang"), source: s.text("source") ?? "addon", start: s.bool("start"))
        }
        subtitleStart = SubtitleStart(
            off: payload.bool("subtitlesStartOff"),
            foreign: payload.bool("subtitlesForeign"),
            language: payload.string("subtitleMenuLanguage"),
            second: payload.string("subtitleLanguage2"),
            original: payload.string("originalLanguage")
        )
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

    private func start() {
        claimSound()
        try? AVAudioSession.sharedInstance().setActive(true)
        watchSound()
        UIApplication.shared.isIdleTimerDisabled = true
        UIApplication.shared.beginReceivingRemoteControlEvents()
        mpv.onChange = { [weak self] in self?.update() }
        mpv.onSeekSettled = { [weak self] position in
            guard let self, !closing, mpv.started, stremio?.ownsActive(self) == true else { return }
            lastReport = Date()
            stremio?.progress(position: position, duration: mpv.duration, paused: mpv.paused, seek: true)
        }
        mpv.onLoaded = { [weak self] in self?.loaded() }
        mpv.onEnd = { [weak self] ended, error in
            guard let self else { return }
            if ended { self.finish(ended: true, next: self.nextTitle != nil && self.upNextSeconds > 0) }
            else { self.finish(ended: false, error: error) }
        }
        if let size = payload.object("subtitleStyle")?.double("size"), size > 0 { mpv.subtitleScale(size / 100) }
        mpv.gravity(fit.gravity)
        open()
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
        remoteCommands()
        nowPlaying()
        loadArtwork()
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
        mpv.load(address, start: payload.double("startMs") / 1000, headers: headers,
                 audioLanguage: payload.text("audioLanguage"), subtitleLanguage: payload.text("subtitleLanguage"))
    }

    /** (a moment later: this is still being made, and nothing shows it yet) */
    private func cantOpen() {
        opening = Task { [weak self] in
            await Task.yield()
            self?.finish(ended: false, error: "its address can't be opened")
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
        if position != mpv.position { position = mpv.position }
        if duration != mpv.duration { duration = mpv.duration }
        if paused != mpv.paused { paused = mpv.paused; nowPlaying() }
        if buffering != mpv.buffering { buffering = mpv.buffering }
        if speed != mpv.speed { speed = mpv.speed; nowPlaying() }
        if startedWith != mpv.tracks { startSubtitles() }
        if tracks != mpv.tracks { settleTracks() }
        pip.refresh()
        autoSkipIfDue()
    }

    private func tick() {
        guard !closing, stremio?.ownsActive(self) == true else { return }
        if !paused { claimSound() }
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
        segments.first { s in position >= s.start && position < (s.end > 0 ? s.end : duration) - 1 && !(s.type == "credits" && nextTitle != nil) }
    }

    func skip() {
        guard let s = segment else { return }
        skipped.insert("\(s.type)\(s.start)")
        if s.end > 0 { mpv.seek(to: s.end) } else { finish(ended: true, next: nextTitle != nil) }
    }

    private func autoSkipIfDue() {
        guard autoSkip != "off", let s = segment, !skipped.contains("\(s.type)\(s.start)") else { return }
        if autoSkip == "all" || (autoSkip == "intro" && s.type != "credits") { skip() }
    }

    /** The end credits of an episode with another after it: Up Next shows (from the credits, or the last seconds) */
    var upNextDue: Bool {
        guard nextTitle != nil, upNextSeconds > 0, duration > 60 else { return false }
        if let credits = segments.first(where: { $0.type == "credits" }) { return position >= credits.start }
        return duration - position <= Double(upNextSeconds) + 20
    }

    func playNext(ended: Bool = false) { finish(ended: ended, next: true) }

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
    func pickSubtitle(_ id: Int?) {
        subtitlesPicked = true
        mpv.select("sub", id)
    }

    var audioTracks: [MPV.Track] { tracks.filter { $0.type == "audio" } }
    var subtitleTracks: [MPV.Track] { tracks.filter { $0.type == "sub" } }

    /** Where a subtitle comes from: in the video, with this stream, or a subtitle addon's guess */
    func source(of track: MPV.Track) -> String {
        guard track.external else { return "video" }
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
        case "party": party = c.bool("on") ? (c.string("code"), c.strings("people")) : nil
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
        artworkTask?.cancel()
        for watch in soundWatch { NotificationCenter.default.removeObserver(watch) }
        soundWatch = []
        let seekTarget = mpv.pendingSeekTarget
        let at = (!ended && error == nil && mpv.started) ? (seekTarget ?? position) : position
        let length = duration
        let atZero = !ended && error == nil && mpv.started && at <= 0
        if seekTarget != nil && mpv.started && error == nil && !ended, stremio?.ownsActive(self) == true {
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
            stremio?.closed(position: at, duration: length, ended: ended, error: error, next: next, payload: payload, atZero: atZero, owner: owner)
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
