import Foundation
import Observation

/** One copy returned by `phone.veraAudioFrom`. */
struct BorrowCopy: Equatable, Sendable {
    let url: String
    let headers: [String: String]
}

/** Reply from `phone.veraAudioFrom`. */
struct BorrowAudioReply: Equatable, Sendable {
    let copies: [BorrowCopy]
    let link: String
}

/**
 * Languages the video doesn't have, from another copy of the same episode or film (`vera/playback/borrow-audio.js`,
 * `vera/proofs/BorrowAudioSpec.lean`). Where a copy is as long as the video within 500 ms and supports multi-range
 * reads, only its sound is read and served into `mpv` over a local loopback audio-only stream (`BorrowServer`);
 * otherwise the player switches to that copy at the same place. Main actor.
 */
@MainActor
@Observable
final class BorrowedAudio {
    static let fixtureTrackFile = "vera:borrowed"

    private static let tickMs: UInt64 = 500
    private static let starvedMs: Int64 = 10_000
    private static let copyTimeoutSec: Double = 20
    private static let allTimeoutSec: Double = 45
    private static let readyUs: Int64 = BorrowRules.readyMs * 1000
    /** The player has this long to take the sound it was given. */
    private static let takenMs: Int64 = 12_000

    /** Only a single-file web stream (not HLS/DASH, torrent, or download) has a length and link to compare. */
    let possible: Bool

    /** What other copies have, for the Audio menu; nil until looked up. */
    private(set) var languages: [BorrowLanguage]?
    private(set) var looking = false
    /** The language currently being fetched/probed. */
    private(set) var getting: BorrowLanguage?
    /** Languages that couldn't be borrowed for this video (keeps the open menu informative). */
    private(set) var failed: Set<BorrowLanguage> = []
    /** The active borrowed language currently attached to the player, if any. */
    private(set) var has: BorrowLanguage?

    @ObservationIgnored private weak var stremio: Stremio?
    @ObservationIgnored private let payload: JSON
    @ObservationIgnored private let viewerId: String?
    @ObservationIgnored private let prefs: PlayerControlsModel.Prefs
    @ObservationIgnored private let turns = BorrowTurns()
    @ObservationIgnored private var asking: Task<Void, Never>?
    @ObservationIgnored private var watchTask: Task<Void, Never>?
    @ObservationIgnored private var track: BorrowTrack?
    @ObservationIgnored private var server: BorrowServer?
    @ObservationIgnored private var trying: BorrowTrack?
    @ObservationIgnored private var trackTurn = 0
    @ObservationIgnored private var activeFormat: BorrowAudioFormat?
    @ObservationIgnored private var ownAudioTrackId: Int?
    @ObservationIgnored private var starvedAccumMs: Int64 = 0
    @ObservationIgnored private var untakenMs: Int64 = 0
    /** The viewer chose, or the last episode's sound was looked for: it isn't any more. */
    @ObservationIgnored private var started = false
    @ObservationIgnored private var loaded = false
    @ObservationIgnored private var playedMs: Int64 = 0
    @ObservationIgnored private var released = false

    @ObservationIgnored private let getPosition: () -> Double
    @ObservationIgnored private let getDuration: () -> Double
    @ObservationIgnored private let getBuffering: () -> Bool
    @ObservationIgnored private let getPaused: () -> Bool
    /** Offline, or the stream is being opened again: that the video waits then says nothing about the sound */
    @ObservationIgnored private let getAway: () -> Bool
    /** How much of the video is loaded from where it is, in seconds */
    @ObservationIgnored private let askLoaded: (@escaping @MainActor (Double) -> Void) -> Void
    @ObservationIgnored private let getTracks: () -> [MPV.Track]
    @ObservationIgnored private let onAttachAudio: (String, String, String, Bool) -> Void
    @ObservationIgnored private let onRemoveAudio: (Int) -> Void
    @ObservationIgnored private let onSelectAudio: (Int) -> Void
    @ObservationIgnored private let onSwitchFile: (String, String) -> Void
    @ObservationIgnored private let onFlash: (String) -> Void

    init(
        stremio: Stremio?,
        payload: JSON,
        viewerId: String?,
        prefs: PlayerControlsModel.Prefs,
        possible: Bool,
        getPosition: @escaping () -> Double,
        getDuration: @escaping () -> Double,
        getBuffering: @escaping () -> Bool,
        getPaused: @escaping () -> Bool,
        getAway: @escaping () -> Bool,
        askLoaded: @escaping (@escaping @MainActor (Double) -> Void) -> Void,
        getTracks: @escaping () -> [MPV.Track],
        onAttachAudio: @escaping (String, String, String, Bool) -> Void,
        onRemoveAudio: @escaping (Int) -> Void,
        onSelectAudio: @escaping (Int) -> Void,
        onSwitchFile: @escaping (String, String) -> Void,
        onFlash: @escaping (String) -> Void
    ) {
        self.stremio = stremio
        self.payload = payload
        self.viewerId = viewerId
        self.prefs = prefs
        self.possible = possible
        self.getPosition = getPosition
        self.getDuration = getDuration
        self.getBuffering = getBuffering
        self.getPaused = getPaused
        self.getAway = getAway
        self.askLoaded = askLoaded
        self.getTracks = getTracks
        self.onAttachAudio = onAttachAudio
        self.onRemoveAudio = onRemoveAudio
        self.onSelectAudio = onSelectAudio
        self.onSwitchFile = onSwitchFile
        self.onFlash = onFlash
        #if DEBUG && targetEnvironment(simulator)
        if payload.bool("_veraFixture"), let rawHas = payload.object("_veraBorrowedHas"),
           let name = rawHas.text("name"), let code = rawHas.text("code") {
            let lang = BorrowLanguage(name: name, code: code, region: rawHas.string("region"))
            self.has = lang
            self.trackTurn = turns.pick()
            turns.found(of: trackTurn, answer: .borrow)
        }
        if payload.bool("_veraFixture"), let rawGetting = payload.object("_veraBorrowedGetting"),
           let name = rawGetting.text("name"), let code = rawGetting.text("code") {
            self.getting = BorrowLanguage(name: name, code: code, region: rawGetting.string("region"))
        }
        if payload.bool("_veraFixture") {
            for item in payload.objects("_veraBorrowedFailed") {
                if let name = item.text("name"), let code = item.text("code") {
                    self.failed.insert(BorrowLanguage(name: name, code: code, region: item.string("region")))
                }
            }
        }
        #endif
    }

    var activeURL: String? { server?.url }

    func owns(file: String) -> Bool {
        guard has != nil, !file.isEmpty else { return false }
        if let active = server?.url, file == active { return true }
        #if DEBUG && targetEnvironment(simulator)
        if file == Self.fixtureTrackFile { return true }
        #endif
        return false
    }

    func start() {
        guard possible, !released else { return }
        watchTask?.cancel()
        watchTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(Int(Self.tickMs)))
                guard let self, !self.released else { return }
                self.watch()
            }
        }
    }

    func release() {
        guard !released else { return }
        released = true
        stop()
        watchTask?.cancel()
        watchTask = nil
        server?.close()
        server = nil
        track?.close()
        track = nil
        activeFormat = nil
    }

    /** Called as tracks and playback position update. */
    func onUpdate(position: Double, tracks: [MPV.Track], loaded: Bool) {
        guard possible, !released else { return }
        track?.setPlaybackPosition(us: Self.us(position))
        if let selectedOwn = tracks.first(where: { $0.type == "audio" && $0.selected && !owns(file: $0.file) }) {
            ownAudioTrackId = selectedOwn.id
        }
        self.loaded = loaded && !tracks.isEmpty
    }

    /** The viewer jumped: the sound is loaded from there on, before the player asks for it. */
    func onSeek(to seconds: Double) {
        guard !released, turns.sound == .borrowed else { return }
        track?.go(timeUs: Self.us(seconds))
    }

    /** Something of it is being fetched, or the video waits on it. */
    var busy: Bool { getting != nil || (turns.sound == .borrowed && track?.starving == true) }
    var plays: Bool { turns.sound == .borrowed }

    private static func us(_ seconds: Double) -> Int64 { Int64(min(max(0, seconds), 10_000_000) * 1_000_000) }

    /** Re-attaches an active borrowed track after `mpv.load(...)` during inline reconnect. */
    func onVideoReloaded() {
        guard possible, !released, let language = has else { return }
        guard turns.sound == .borrowed else {
            // (the player lost it with the old video: in the menu it's a language of another copy again)
            if getting != language { drop() }
            return
        }
        guard let url = server?.url else { return }
        untakenMs = 0
        guard asksAdult else {
            track?.go(timeUs: Self.us(getPosition()))
            return onAttachAudio(url, language.name, Self.mpvLangTag(for: language), true)
        }
        // (18+ may have been turned off since)
        let turn = trackTurn
        Task { [weak self] in
            guard let self else { return }
            let allowed = await self.stillAllowed()
            guard !self.released, self.trackTurn == turn, self.server?.url == url, self.turns.sound == .borrowed else { return }
            if allowed {
                self.track?.go(timeUs: Self.us(self.getPosition()))
                self.onAttachAudio(url, language.name, Self.mpvLangTag(for: language), true)
            } else if let track = self.track {
                self.lost(track, BorrowRefused.blocked)
            }
        }
    }

    /** The video's own sound tracks, without the borrowed one. */
    private func ownSpoken(from tracks: [MPV.Track]) -> [BorrowSpoken] {
        tracks
            .filter { $0.type == "audio" && !owns(file: $0.file) }
            .map { t in
                BorrowSpoken(
                    lang: t.lang.isEmpty ? nil : t.lang,
                    label: t.title.isEmpty ? nil : t.title,
                    plays: true,
                    commentary: BorrowRules.isCommentaryLabel(t.title)
                )
            }
    }

    /** Languages other copies have that neither the video nor the currently borrowed track already covers. */
    func others(tracks: [MPV.Track]) -> [BorrowLanguage] {
        var mine = ownSpoken(from: tracks)
        if has != nil {
            if let fmt = activeFormat {
                mine.append(fmt.spoken)
            } else if let lang = has {
                mine.append(BorrowSpoken(lang: Self.mpvLangTag(for: lang), label: lang.name, plays: true))
            }
        }
        let original = payload.string("originalLanguage")
        return (languages ?? []).filter { lang in
            lang != has && !BorrowRules.has(mine, want: lang, original: original)
        }
    }

    // MARK: - Looking up available languages

    private var whatPayload: JSON {
        [
            "type": payload.string("metaType"),
            "metaId": payload.string("veraTitle").isEmpty ? payload.string("metaId") : payload.string("veraTitle"),
            "videoId": payload.string("videoId"),
            "hash": payload.string("hash"),
        ]
    }

    /** How many languages of other copies the menu shows; nil when there was no list to look in. */
    private var found: Int? { languages == nil ? nil : others(tracks: getTracks()).count + (has == nil ? 0 : 1) }

    /** What the menu says when it has none of [others] to show. */
    var note: String { BorrowNote.of(possible: possible, looking: looking, found: found) }

    /** How a version in the Audio menu is doing. */
    func status(_ version: AudioVersion) -> VersionStatus? {
        let language: BorrowLanguage? = switch version {
        case let .elsewhere(language): language
        case let .track(_, borrowed): borrowed ? has : nil
        }
        guard let language else { return nil }
        return language == getting ? .getting : failed.contains(language) ? .failed : nil
    }

    /** The Audio menu opened: looks until something was found, since copies can still have been coming in. */
    func look() {
        guard possible, !released, BorrowNote.looks(looking: looking, found: found) else { return }
        looking = true
        let what = whatPayload
        let who = viewerId
        Task { [weak self] in
            guard let self else { return }
            let list = await self.stremio?.borrowAudioLanguages(what: what, viewer: who)
            guard !self.released else { return }
            self.languages = list
            self.looking = false
        }
    }

    // MARK: - Choosing

    /** The viewer chose one of the video's own tracks. */
    func pickOwn() {
        started = true
        turns.pickOwn()
        stop()
        prefs.borrowedAudio = nil
        track?.rest()
    }

    /**
     * The viewer chose the borrowed track again. True: it plays at once. Else the video goes on as it is until enough of it is there,
     * as with a first pick, and then it's switched to here.
     */
    func pickAgain() -> Bool {
        guard let language = has else { return true }
        started = true
        let plays = turns.sound == .borrowed
        // (another language on its way is called off, whatever comes of this one)
        stop()
        let turn = turns.pick()
        guard let track else {
            remember(language)
            trackTurn = turn
            turns.found(of: turn, answer: .borrow)
            return true
        }
        let at = Self.us(getPosition())
        if plays || !asksAdult, BorrowRules.turnsNow(plays: plays, aheadMs: track.aheadUs(from: at) / 1000) {
            remember(language)
            trackTurn = turn
            turns.found(of: turn, answer: .borrow)
            track.go(timeUs: at)
            return true
        }
        getting = language
        asking = Task { [weak self] in
            guard let self else { return }
            // (nothing more of it is loaded when it may not play any more)
            var allowed = await self.stillAllowed()
            var ready = false
            if allowed, !Task.isCancelled, !self.released {
                self.remember(language)
                ready = await self.prime(track, until: Date().addingTimeInterval(Self.copyTimeoutSec))
                allowed = await self.stillAllowed()
            }
            guard !Task.isCancelled, !self.released else { return }
            guard allowed else {
                self.getting = nil
                self.turns.found(of: turn, answer: .stay)
                if track === self.track {
                    for id in self.drop() { self.onRemoveAudio(id) }
                }
                self.failed.insert(language)
                return self.onFlash("Couldn't get \(language.name) audio for this one")
            }
            guard ready, !track.over, track === self.track, self.turns.found(of: turn, answer: .borrow) else {
                // (that one is no good any more: like any other language, from whichever copy has it, if any may be asked)
                self.getting = nil
                self.turns.found(of: turn, answer: .stay)
                if track === self.track {
                    for id in self.drop() { self.onRemoveAudio(id) }
                }
                return self.pick(language)
            }
            self.getting = nil
            self.trackTurn = turn
            self.starvedAccumMs = 0
            self.untakenMs = 0
            if let id = self.getTracks().first(where: { $0.type == "audio" && self.owns(file: $0.file) })?.id {
                self.onSelectAudio(id)
            } else if let url = self.server?.url {
                self.onAttachAudio(url, language.name, Self.mpvLangTag(for: language), true)
            }
        }
        return false
    }

    private func stop() {
        // (it was getting ready to be heard again: nobody reads it now)
        if getting != nil, getting == has, turns.sound != .borrowed { track?.rest() }
        asking?.cancel()
        asking = nil
        trying?.close()
        trying = nil
        getting = nil
        starvedAccumMs = 0
    }

    private func remember(_ language: BorrowLanguage) {
        prefs.borrowedAudio = "\(language.name)|\(language.code)|\(language.region)"
        prefs.audioLanguage = language.code
    }

    /** The last episode's sound was borrowed: borrow again automatically when this episode lacks it (never switches files). */
    private func again() {
        guard let raw = prefs.borrowedAudio else { return }
        let parts = raw.split(separator: "|", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 3, !parts[0].isEmpty, !parts[1].isEmpty else { return }
        let language = BorrowLanguage(name: parts[0], code: parts[1], region: parts[2])
        if !BorrowRules.has(ownSpoken(from: getTracks()), want: language, original: payload.string("originalLanguage")) {
            pick(language, byItself: true)
        }
    }

    /** The video only plays with 18+ on. */
    private var asksAdult: Bool { payload["veraAdultAllowed"] as? Bool == true }

    /** The viewer it plays for is still the one here, and 18+ is still on when the video needed that. */
    private func stillAllowed() async -> Bool {
        guard let stremio else { return false }
        if let who = WatchProgress.normalize(viewerId), WatchProgress.normalize(stremio.viewer?.id) != who { return false }
        guard asksAdult else { return true }
        return await stremio.adultOn(for: viewerId)
    }

    /** The video goes on as it is until the other sound is ready (or we switch to that copy). */
    func pick(_ language: BorrowLanguage, byItself: Bool = false) {
        guard possible, !released, getting != language else { return }
        started = true
        stop()
        let turn = turns.pick()
        getting = language
        failed.remove(language)

        let what = whatPayload
        let who = viewerId

        asking = Task { [weak self] in
            guard let self else { return }
            let reply = await self.stremio?.borrowAudioFrom(what: what, name: language.name, without: nil, viewer: who)
            guard !Task.isCancelled, !self.released else { return }
            let allowed = await self.stillAllowed()
            guard !Task.isCancelled, !self.released else { return }
            let copies = allowed ? reply?.copies ?? [] : []
            var link = allowed ? reply?.link ?? "" : ""

            let withoutLock = NSLock()
            var withoutList: [String] = []
            let noteLacking: @Sendable (String) -> Void = { url in
                withoutLock.lock()
                if !withoutList.contains(url) { withoutList.append(url) }
                withoutLock.unlock()
            }

            let found = await self.findBestCopy(copies: copies, language: language, noteLacking: noteLacking)
            guard !Task.isCancelled, !self.released else {
                found?.close()
                return
            }

            let without: [String] = withoutLock.withLock { withoutList }
            if found == nil, !link.isEmpty, !without.isEmpty, !byItself {
                // (without an answer there's none that isn't one of those)
                link = await self.stremio?.borrowAudioFrom(what: what, name: language.name, without: without, viewer: who)?.link ?? ""
            }
            guard !Task.isCancelled, !self.released else {
                found?.close()
                return
            }

            // (asked again after the last wait: it may have been turned off since)
            let mayPlay = await self.stillAllowed()
            guard !Task.isCancelled, !self.released else {
                found?.close()
                return
            }
            if !mayPlay { found?.close() }
            // (it can have stopped loading during that wait: nobody would hear of it any more)
            let stands = found?.over == false
            let rawAnswer: BorrowTurns.Answer = !mayPlay ? .stay : stands ? .borrow : (found == nil && !link.isEmpty ? .switch : .stay)
            let answer = byItself ? BorrowTurns.byItself(rawAnswer) : rawAnswer
            guard self.turns.found(of: turn, answer: answer) else {
                found?.close()
                return
            }

            self.getting = nil
            switch answer {
            case .borrow:
                if let found {
                    self.attach(found, language: language, turn: turn)
                }
            case .switch:
                self.remember(language)
                self.onFlash("Switching to a copy with \(language.name) audio…")
                self.onSwitchFile(link, "\(language.name) audio")
            case .stay:
                self.failed.insert(language)
                self.onFlash("Couldn't get \(language.name) audio for this one")
            }
        }
    }

    private func findBestCopy(
        copies: [BorrowCopy],
        language: BorrowLanguage,
        noteLacking: @escaping @Sendable (String) -> Void
    ) async -> BorrowTrack? {
        guard !copies.isEmpty else { return nil }
        let allDeadline = Date().addingTimeInterval(Self.allTimeoutSec)
        for copy in copies {
            if Task.isCancelled || released { return nil }
            let remaining = allDeadline.timeIntervalSinceNow
            if remaining <= 0 { return nil }
            let budget = min(Self.copyTimeoutSec, remaining)
            if let ready = await borrowCopy(copy, language: language, timeoutSec: budget, noteLacking: noteLacking) {
                return ready
            }
        }
        return nil
    }

    private func borrowCopy(
        _ copy: BorrowCopy,
        language: BorrowLanguage,
        timeoutSec: Double,
        noteLacking: @escaping @Sendable (String) -> Void
    ) async -> BorrowTrack? {
        let videoMs = Int64(max(0, getDuration()) * 1000)
        guard videoMs > 0, let url = NetGuard.webURL(copy.url) else { return nil }
        let agent = "Mozilla/5.0 dx.bi"
        let policy = MediaDestination(payload)
        let link = BorrowLink(url: url, headers: copy.headers, agent: agent, permits: { policy.permits($0) }, permitsName: { policy.permitsName($0) })
        let deadline = Date().addingTimeInterval(timeoutSec)
        var made: BorrowTrack?
        var kept = false

        defer {
            if !kept {
                if let made { made.close() } else { link.close() }
                if trying === made { trying = nil }
            }
        }

        // 1. Open and probe the remote file off the main thread, bounded by copy timeout.
        let opened: BorrowTrack? = await withTaskCancellationHandler {
            await withCheckedContinuation { cont in
                let onceLock = NSLock()
                var resumed = false
                let finish: (BorrowTrack?) -> Void = { value in
                    onceLock.lock()
                    guard !resumed else {
                        onceLock.unlock()
                        value?.close()
                        return
                    }
                    resumed = true
                    onceLock.unlock()
                    cont.resume(returning: value)
                }

                let timer = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
                timer.schedule(deadline: .now() + max(0.1, timeoutSec))
                timer.setEventHandler {
                    link.close()
                    finish(nil)
                }
                timer.resume()

                DispatchQueue.global(qos: .userInitiated).async {
                    defer { timer.cancel() }
                    do {
                        let track = try Self.openTrack(
                            link: link,
                            videoMs: videoMs,
                            language: language,
                            onLacks: { noteLacking(copy.url) },
                            onLost: { [weak self] failedTrack, err in
                                Task { @MainActor [weak self] in
                                    self?.lost(failedTrack, err)
                                }
                            }
                        )
                        finish(track)
                    } catch {
                        // (nor may the player switch to it instead)
                        if link.barred { noteLacking(copy.url) }
                        finish(nil)
                    }
                }
            }
        } onCancel: {
            link.close()
        }

        guard !Task.isCancelled, !released, let track = opened else { return nil }
        made = track
        trying = track
        track.start()

        // 2. Enough of it from where the video is, before mpv gets it.
        guard await prime(track, until: deadline) else {
            if link.barred { noteLacking(copy.url) }
            return nil
        }
        kept = true
        return track
    }

    /** Until enough of its sound is there for where the video is. */
    private func prime(_ track: BorrowTrack, until deadline: Date) async -> Bool {
        var atSec = getPosition()
        track.prime(timeUs: Self.us(atSec))
        while track.aheadUs(from: Self.us(atSec)) < Self.readyUs {
            if Task.isCancelled || released || track.over || Date() >= deadline { return false }
            try? await Task.sleep(for: .milliseconds(200))
            let nowSec = getPosition()
            track.setPlaybackPosition(us: Self.us(nowSec))
            if nowSec < atSec - 0.5 || nowSec > atSec + 5.0 {
                track.prime(timeUs: Self.us(nowSec))
            }
            atSec = nowSec
        }
        return !Task.isCancelled && !released && !track.over
    }

    /** Off the main thread: opens the container, picks the track, checks length & multi-range support. */
    nonisolated private static func openTrack(
        link: BorrowLink,
        videoMs: Int64,
        language: BorrowLanguage,
        onLacks: () -> Void,
        onLost: @escaping (BorrowTrack, Error) -> Void
    ) throws -> BorrowTrack? {
        let file = try BorrowFile.open(bytes: link)
        let at = BorrowRules.track(file.sounds.map(\.spoken), want: language)
        if file.all && BorrowRules.lacks(file.sounds.map(\.spokenIncludingNotAlone), want: language) {
            onLacks()
        }
        let same = BorrowRules.sameLength(videoMs: videoMs, copyMs: file.durationMs)
        let pieces: Bool
        if at >= 0 && same {
            let probe = try link.read(pieces: [BorrowPiece(at: 0, length: 16), BorrowPiece(at: 4096, length: 16)])
            pieces = probe.count == 2
        } else {
            pieces = false
        }
        let found = BorrowFound(opened: true, spoken: at >= 0, lengthMs: file.durationMs, pieces: pieces)
        guard BorrowRules.fits(videoMs: videoMs, found: found) else { return nil }
        let chunkReader = try file.chunkReader(sound: at)
        final class Ref: @unchecked Sendable { weak var track: BorrowTrack? }
        let ref = Ref()
        let track = BorrowTrack(reader: chunkReader, format: file.sounds[at], link: link) { err in
            if let t = ref.track { onLost(t, err) }
        }
        ref.track = track
        return track
    }

    // MARK: - Playing & failure recovery

    private func attach(_ newTrack: BorrowTrack, language: BorrowLanguage, turn: Int) {
        let newServer: BorrowServer
        do {
            newServer = try BorrowServer(track: newTrack)
        } catch {
            newTrack.close()
            failed.insert(language)
            turns.lost(of: turn)
            onFlash("Couldn't get \(language.name) audio for this one")
            return
        }

        let oldBorrowedIds = getTracks().filter { $0.type == "audio" && owns(file: $0.file) }.map(\.id)
        let oldServer = server
        let oldTrack = track

        track = newTrack
        server = newServer
        trying = nil
        trackTurn = turn
        activeFormat = newTrack.format
        starvedAccumMs = 0
        untakenMs = 0
        has = language
        remember(language)

        onAttachAudio(newServer.url, language.name, Self.mpvLangTag(for: language), true)
        for oldId in oldBorrowedIds { onRemoveAudio(oldId) }
        oldServer?.close()
        oldTrack?.close()
        onFlash("\(language.name) audio")
    }

    /** Twice a second */
    private func watch() {
        guard !released else { return }
        if !getPaused() && !getBuffering() && loaded { playedMs += Int64(Self.tickMs) }
        if !started || track != nil || trying != nil {
            askLoaded { [weak self] seconds in self?.heard(filmBufMs: Self.us(seconds) / 1000) }
        }
        guard let current = track, turns.sound == .borrowed else {
            starvedAccumMs = 0
            return
        }
        // It was given to the player, which couldn't open it: it still plays what it did before.
        let taken = getTracks().contains { $0.type == "audio" && owns(file: $0.file) }
        untakenMs = taken || !loaded || getAway() ? 0 : untakenMs + Int64(Self.tickMs)
        if untakenMs >= Self.takenMs {
            if let has { failed.insert(has) }
            return lost(current, BorrowIOError("the player didn't take it"))
        }
        // If the player waits on borrowed sound for 10s, back to the video's own sound without closing.
        let waits = current.starving && getBuffering() && !getPaused() && !getAway()
        starvedAccumMs = waits ? starvedAccumMs + Int64(Self.tickMs) : 0
        if starvedAccumMs >= Self.starvedMs {
            lost(current, BorrowIOError("its sound doesn't keep up"))
        }
    }

    /** How much of the video is loaded, which comes first. The last episode's sound is only looked for once there's some. */
    private func heard(filmBufMs: Int64) {
        guard !released else { return }
        track?.follow(filmBufMs: filmBufMs)
        trying?.follow(filmBufMs: filmBufMs)
        guard !started, loaded else { return }
        let videoMs = Self.us(getDuration()) / 1000
        let left = max(0, videoMs - Self.us(getPosition()) / 1000)
        let playing = !getPaused() && !getBuffering() && !getAway()
        guard BorrowRules.mayResume(videoMs: videoMs, aheadMs: filmBufMs, leftMs: left, playing: playing, playedMs: playedMs) else { return }
        started = true
        again()
    }

    /** The borrowed sound is let go of. Its tracks in the player, for whoever takes them out. */
    @discardableResult
    private func drop() -> [Int] {
        let ids = getTracks().filter { $0.type == "audio" && owns(file: $0.file) }.map(\.id)
        server?.close()
        server = nil
        track?.close()
        track = nil
        activeFormat = nil
        has = nil
        starvedAccumMs = 0
        return ids
    }

    private func lost(_ which: BorrowTrack, _ error: Error) {
        guard !released, which === track else { return }
        let language = has
        let borrowedIds = drop()
        guard turns.lost(of: trackTurn) else {
            // (the video's own sound plays: only the menu had it)
            for id in borrowedIds { onRemoveAudio(id) }
            return
        }

        let fallbackId = ownAudioTrackId
            ?? getTracks().first(where: { $0.type == "audio" && !borrowedIds.contains($0.id) })?.id
        if let fallbackId {
            onSelectAudio(fallbackId)
        }
        for id in borrowedIds { onRemoveAudio(id) }
        let base = "\(language?.name ?? "The") audio stopped loading"
        onFlash(fallbackId != nil ? "\(base). Back to the video's own" : base)
    }

    nonisolated static func mpvLangTag(for language: BorrowLanguage) -> String {
        if language.code == "spa" && language.region == "latin" { return "es-419" }
        if language.code == "por" && language.region == "brazil" { return "pt-BR" }
        return language.code
    }
}
