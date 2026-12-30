import Foundation

/** A language the video doesn't have and another copy says it does (`vera/playback/borrow-audio.js`). */
struct BorrowLanguage: Hashable, Equatable, Sendable {
    let name: String
    let code: String
    let region: String

    init(name: String, code: String, region: String = "") {
        self.name = name
        self.code = code
        self.region = region
    }
}

/** A sound track, as far as choosing one goes. */
struct BorrowSpoken: Equatable, Sendable {
    let lang: String?
    let label: String?
    let plays: Bool
    let commentary: Bool
    /** 0: it doesn't say */
    let channels: Int

    init(lang: String?, label: String? = nil, plays: Bool = true, commentary: Bool = false, channels: Int = 0) {
        self.channels = channels
        self.lang = lang
        self.label = label
        self.plays = plays
        self.commentary = commentary
    }
}

/** What opening another copy found. */
struct BorrowFound: Equatable, Sendable {
    let opened: Bool
    let spoken: Bool
    let lengthMs: Int64
    let pieces: Bool
}

/**
 * When the player borrows the sound of another copy, when it plays another copy instead, how often a host may be
 * asked, and what is read next. Pure Foundation, as proved in `vera/proofs/BorrowAudioSpec.lean` and matching
 * Android's `BorrowRules.kt`.
 */
enum BorrowRules {
    /** Copies whose lengths are this close lined up as they are, every one of 23; of the others half didn't. */
    static let closeMs: Int64 = 500
    /** With less sound than this ahead, a host that may hardly be asked any more sends the next stretch of the file whole. */
    static let frontMs: Int64 = 15_000
    /** The player turns to borrowed sound with this much there. */
    static let readyMs: Int64 = 3_500
    /** A stretch read whole brings its picture along: it's only for the first of the sound, up to a little more than that. */
    static let readyMarginMs: Int64 = 5_500
    /** Below this much video loaded, the film must not share the line for long. */
    static let filmLowMs: Int64 = 10_000
    /** With less than this the film is about to stop. */
    static let filmEmptyMs: Int64 = 1_000
    /** With no sound there yet, a round only takes the places this close to what's needed. */
    static let windowMs: Int64 = 8_000
    /** The last episode's sound is looked for once this much of the video is there, or after it played this long. */
    static let resumeBufferMs: Int64 = 5_000
    static let resumeWaitMs: Int64 = 30_000
    static let sideBySide: Int = 100

    /** A borrowed sound picked again, with [aheadMs] of it there for where the video is. */
    static func turnsNow(plays: Bool, aheadMs: Int64) -> Bool { plays || aheadMs >= readyMs }

    /** [leftMs]: of the video, from where it is. [playedMs]: since it started. */
    static func mayResume(videoMs: Int64, aheadMs: Int64, leftMs: Int64, playing: Bool, playedMs: Int64) -> Bool {
        videoMs > 0 && playing && (aheadMs >= min(resumeBufferMs, leftMs) || playedMs >= resumeWaitMs)
    }

    /** Its server can't be reached, or says the file isn't there: it can't be played either. [status]: 0 when there was no answer. */
    static func gone(status: Int, unreachable: Bool) -> Bool {
        unreachable || (400...499).contains(status) && status != 408 && status != 416 && status != 429
    }

    static func sameLength(videoMs: Int64, copyMs: Int64) -> Bool {
        guard videoMs > 0, copyMs > 0 else { return false }
        let diff = videoMs >= copyMs ? videoMs - copyMs : copyMs - videoMs
        return diff <= closeMs
    }

    static func fits(videoMs: Int64, found: BorrowFound) -> Bool {
        found.opened && found.spoken && sameLength(videoMs: videoMs, copyMs: found.lengthMs) && found.pieces
    }

    enum Read: Equatable, Sendable {
        case whole
        case round
        case widen
        case rest
    }

    /** With less sound than this a stretch of the file is read whole, a bounded one at a time (`wholeBelow` in the proof). */
    static func wholeBelow(left: Int64, filmBufMs: Int64) -> Int64 {
        filmBufMs < filmLowMs ? readyMs : left < BorrowPace.reserve ? frontMs : readyMarginMs
    }

    /** How far past the last sound a round looks for more: far places together take fewer requests. */
    static func window(aheadMs: Int64) -> Int64 { max(windowMs, 4 * min(aheadMs, 86_400_000)) }

    /** With this much sound the film has the line to itself; sooner when it's about to stop. */
    static func restAt(filmBufMs: Int64) -> Int64 {
        filmBufMs < filmEmptyMs ? readyMarginMs : filmBufMs < filmLowMs ? frontMs : Int64.max
    }

    /**
     * [aheadMs]: sound without a gap from where the video is. [open]: places in the file begun and not finished.
     * [lowMs]: how little ahead starts a new lot. [left]: requests the host may still be sent now, in thousandths.
     * [filmBufMs]: how much of the video itself is loaded.
     */
    static func next(aheadMs: Int64, lowMs: Int64, left: Int64, open: Int, more: Bool, filmBufMs: Int64 = Int64.max) -> Read {
        if aheadMs < wholeBelow(left: left, filmBufMs: filmBufMs) {
            if open > 0 { return .whole }
            return more ? .widen : .rest
        }
        if open > 0 {
            return left < BorrowPace.reserve || aheadMs >= restAt(filmBufMs: filmBufMs) ? .rest : .round
        }
        if more && aheadMs < lowMs {
            return .widen
        }
        return .rest
    }

    /** After a jump the player can still say where it was before: that place says nothing (`staleAfterJump` in the proof). */
    static func stale(placeUs: Int64, soughtUs: Int64, sinceMs: Int64) -> Bool {
        sinceMs < 5_000 && abs(placeUs - soughtUs) > 5_000_000
    }

    /** Names that many share: each home under one is a service of its own. */
    private static let shared: Set<String> = [
        "duckdns.org", "workers.dev", "pages.dev", "amazonaws.com", "github.io", "netlify.app", "vercel.app", "onrender.com",
        "herokuapp.com", "fly.dev", "ngrok.io", "ngrok-free.app", "trycloudflare.com", "web.app", "azurewebsites.net", "hf.space",
        "strem.io", "no-ip.org", "ddns.net", "backblazeb2.com", "r2.dev", "cloudfront.net", "b-cdn.net",
    ]
    private static let general: Set<String> = ["co", "com", "net", "org", "gov", "edu", "ac", "or", "ne", "go", "gob", "nom", "in"]

    /**
     * The names of one service are one host: it counts by who asks, not by the name asked. iOS gives no list of the names that
     * many share, as Android's OkHttp does: the common ones are here, and one that's missed only has its homes wait on each other.
     */
    static func sameServiceKey(_ host: String) -> String {
        var h = host.trimmingCharacters(in: .whitespaces).lowercased()
        while h.hasSuffix(".") { h.removeLast() }
        let labels = h.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        guard labels.count > 2, !h.contains(":"), let last = labels.last, Int(last) == nil, !labels.contains("") else { return h }
        func end(_ n: Int) -> String { labels.suffix(n).joined(separator: ".") }
        if h.hasSuffix(".amazonaws.com") { return h }
        if shared.contains(end(2)) { return end(3) }
        return last.count == 2 && general.contains(labels[labels.count - 2]) ? end(3) : end(2)
    }

    /** Only a plain http(s) link to one file (no HLS, DASH, torrent or local download) can lend or be compared. */
    static func isSingleWebFile(url: String?, resolvedUrl: String? = nil, mimeType: String? = nil) -> Bool {
        guard let parsed = NetGuard.webURL(url) else { return false }
        if let mime = mimeType?.lowercased(), !mime.isEmpty {
            if mime.contains("mpegurl") || mime.contains("dash+xml") || mime.contains("vnd.ms-sstr") {
                return false
            }
        }
        for candidate in [url, resolvedUrl].compactMap({ $0 }) {
            let trimmed = candidate.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.range(of: #"\.(?:m3u8|mpd|ism/manifest)(?:[?#]|$)"#, options: [.regularExpression, .caseInsensitive]) != nil {
                return false
            }
        }
        let ext = parsed.pathExtension.lowercased()
        if ext == "m3u8" || ext == "mpd" { return false }
        return true
    }

    private static let latinRegex = try? NSRegularExpression(pattern: #"latin|\blat[ao]m\b|m[eé]xic|\b419\b"#, options: .caseInsensitive)
    private static let brazilRegex = try? NSRegularExpression(pattern: #"bra[sz]il"#, options: .caseInsensitive)
    private static let describedRegex = try? NSRegularExpression(pattern: #"comment|coment|kommentar|descri|\bAD\b"#, options: .caseInsensitive)
    private static let spanishRegionRegex = try? NSRegularExpression(pattern: #"^(es|spa)-(?!es)"#, options: .caseInsensitive)

    private static func matches(_ regex: NSRegularExpression?, _ text: String) -> Bool {
        guard let regex, !text.isEmpty else { return false }
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        return regex.firstMatch(in: text, range: range) != nil
    }

    static func isCommentaryLabel(_ label: String?) -> Bool {
        guard let label, !label.isEmpty else { return false }
        return matches(describedRegex, label)
    }

    /** Whether a track is the kind of the language its region names; nil when the track doesn't say. */
    static func region(_ track: BorrowSpoken) -> String? {
        let tag = (track.lang ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let label = track.label ?? ""
        let code = SubtitleStart.spoken(tag)
        if code == "por" && (tag.contains("-br") || tag.contains("_br") || matches(brazilRegex, label)) {
            return "brazil"
        }
        if code == "spa" && (matches(spanishRegionRegex, tag.replacingOccurrences(of: "_", with: "-")) || matches(latinRegex, label)) {
            return "latin"
        }
        if tag.contains("-") || tag.contains("_") {
            return ""
        }
        return nil
    }

    /** 5.1 and 7.1 first, then three and more, stereo, mono, and what doesn't say (`channelRank` in the proof). */
    static func channelRank(_ channels: Int) -> Int {
        channels >= 6 ? 0 : channels >= 3 ? 1 : channels == 2 ? 2 : channels == 1 ? 3 : 4
    }

    /** The track to borrow, the right kind of the language first, then more channels; -1 when there's none in it. */
    static func track(_ tracks: [BorrowSpoken], want: BorrowLanguage) -> Int {
        let wantCode = SubtitleStart.spoken(want.code)
        guard !wantCode.isEmpty else { return -1 }
        var bestIndex = -1
        var bestRank = (Int.max, Int.max)
        for i in tracks.indices {
            let t = tracks[i]
            guard t.plays, !t.commentary, !matches(describedRegex, t.label ?? "") else { continue }
            guard SubtitleStart.spoken(t.lang ?? "") == wantCode else { continue }
            let r = region(t)
            let rank = (r == want.region ? 0 : (r == nil ? 1 : 2), channelRank(t.channels))
            if rank < bestRank {
                bestRank = rank
                bestIndex = i
            }
        }
        return bestIndex
    }

    /** None of a file's tracks is in this language in a kind the phone plays, whatever its name says. */
    static func lacks(_ tracks: [BorrowSpoken], want: BorrowLanguage) -> Bool {
        let wantCode = SubtitleStart.spoken(want.code)
        return !tracks.contains { t in
            guard t.plays else { return false }
            let spoken = SubtitleStart.spoken(t.lang ?? "")
            return spoken.isEmpty || spoken == wantCode
        }
    }

    /** The video has this language itself. Sound that doesn't name its language counts as [original]. */
    static func has(_ own: [BorrowSpoken], want: BorrowLanguage, original: String) -> Bool {
        let wantCode = SubtitleStart.spoken(want.code)
        guard !wantCode.isEmpty else { return false }
        let fallbackOrig = SubtitleStart.spoken(original)
        let untaggedLang = fallbackOrig.isEmpty ? "eng" : fallbackOrig
        return own.contains { t in
            guard !t.commentary else { return false }
            let spoken = SubtitleStart.spoken(t.lang ?? "")
            let effective = spoken.isEmpty ? untaggedLang : spoken
            guard effective == wantCode else { return false }
            let r = region(t)
            return r == nil || r == want.region
        }
    }
}

/**
 * Whose sound plays (`BorrowAudioSpec.lean` section 5). Each choice of the viewer is a new turn, and what comes
 * for an older one changes nothing.
 */
final class BorrowTurns {
    enum Sound: Equatable {
        case own
        case getting
        case borrowed
    }

    enum Answer: Equatable, CaseIterable {
        case borrow
        case `switch`
        case stay
    }

    private(set) var sound: Sound = .own
    private(set) var turn: Int = 0
    /** The turn whose sound plays. */
    private var plays: Int = 0

    /** A language from another copy; what's borrowed already plays on meanwhile. */
    @discardableResult
    func pick() -> Int {
        turn += 1
        if sound != .borrowed { sound = .getting }
        return turn
    }

    func pickOwn() {
        turn += 1
        sound = .own
    }

    /** Whether to do as [answer] says. */
    @discardableResult
    func found(of: Int, answer: Answer) -> Bool {
        guard of == turn else { return false }
        switch answer {
        case .borrow:
            sound = .borrowed
            plays = of
        case .switch:
            break
        case .stay:
            if sound == .getting { sound = .own }
        }
        return true
    }

    /** Whether that was the sound that plays. */
    @discardableResult
    func lost(of: Int) -> Bool {
        guard sound == .borrowed, plays == of else { return false }
        sound = .own
        return true
    }

    /** What a language that was remembered may do on its own: never change what plays. */
    static func byItself(_ answer: Answer) -> Answer {
        answer == .switch ? .stay : answer
    }
}

/**
 * How often one host may be asked: 150 requests at once, then one a second, so never over 210 in a minute.
 * TorBox locks a home address out for an hour at about 300 (counted by request, whatever its size).
 */
final class BorrowPace: @unchecked Sendable {
    static let one: Int64 = 1000
    static let full: Int64 = 150 * one
    static let reserve: Int64 = 20 * one

    private let lock = NSLock()
    private let nowMs: () -> Int64
    private var bucket: Int64 = BorrowPace.full
    private var at: Int64

    init(nowMs: @escaping () -> Int64 = { Int64(DispatchTime.now().uptimeNanoseconds / 1_000_000) }) {
        self.nowMs = nowMs
        self.at = nowMs()
    }

    private func fillLocked() {
        let now = nowMs()
        let delta = max(0, now - at)
        bucket = min(Self.full, bucket + delta)
        at = now
    }

    /** 0: go ahead, it's counted. Else how long to wait in ms before asking again. */
    func ask() -> Int64 {
        lock.lock()
        defer { lock.unlock() }
        fillLocked()
        if bucket < Self.one { return Self.one - bucket }
        bucket -= Self.one
        return 0
    }

    func left() -> Int64 {
        lock.lock()
        defer { lock.unlock() }
        fillLocked()
        return bucket
    }

    private static let hostsLock = NSLock()
    private static var hosts: [String: BorrowPace] = [:]

    /** One for the whole app: another video, or another try, asks the same host. */
    static func of(host: String) -> BorrowPace {
        let key = BorrowRules.sameServiceKey(host)
        hostsLock.lock()
        defer { hostsLock.unlock() }
        if let existing = hosts[key] { return existing }
        let created = BorrowPace()
        hosts[key] = created
        return created
    }
}
