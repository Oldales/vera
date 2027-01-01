import Foundation

/**
 * Pure state machines, per-profile player preferences, gesture math, subtitle ranking,
 * sound-mode filters, quality options, sleep timer, and stream-info formatting for the
 * iOS player (`PlayerControlsSpec.lean` + Android `PhoneControls.kt` / `PlayerGestures.kt` /
 * `VeraPlayerChoices.kt` / `VeraPlayerPrefs.kt` / `VeraGestures.kt` / `VeraPlaySpeed.kt`).
 */
enum PlayerControlsModel {

    // MARK: - Unified settings sheet navigation

    enum SheetPage: Hashable, Equatable {
        case main
        case subtitles
        case subtitlesMore
        case subtitleStyle
        case audio
        case audioMore
        case sound
        case speed
        case quality
        case picture
        case episodes
        case sleepTimer
        case party
        case info

        var title: String {
            switch self {
            case .main: return ""
            case .subtitles: return "Subtitles"
            case .subtitlesMore, .audioMore: return "More languages"
            case .subtitleStyle: return "Size and timing"
            case .audio: return "Audio"
            case .sound: return "Sound"
            case .speed: return "Speed"
            case .quality: return "Quality"
            case .picture: return "Picture"
            case .episodes: return "Episodes"
            case .sleepTimer: return "Sleep timer"
            case .party: return "Watch party"
            case .info: return "Stream info"
            }
        }

        var depth: Int {
            switch self {
            case .main: return 0
            case .subtitlesMore, .subtitleStyle, .audioMore, .sound: return 2
            default: return 1
            }
        }

        var parent: SheetPage? {
            switch self {
            case .main: return nil
            case .subtitlesMore, .subtitleStyle: return .subtitles
            case .audioMore, .sound: return .audio
            default: return .main
            }
        }
    }

    // MARK: - Sound mode (Android SoundMode.kt)

    enum SoundMode: String, CaseIterable, Identifiable, Equatable {
        case normal = "Normal"
        case dialogueBoost = "Dialogue boost"
        case nightMode = "Night mode"

        var id: String { rawValue }
        var label: String { rawValue }

        var detail: String {
            switch self {
            case .normal: return "As it was mixed"
            case .dialogueBoost: return "Voices louder and clearer, deep bass down"
            case .nightMode: return "Loud parts quieter, quiet talking louder: for low volume"
            }
        }

        /**
         * The computer's own filters, word for word (`MPV_SOUND` in dxbi.plugin.js, vera/test/platform/ios-sound.test.mjs):
         * lows down, speech up, then the compressor. MPVKit's FFmpeg is built with a short list of filters, and Vera's
         * build of it adds `lowshelf`, `acompressor` and `alimiter`. MPVTests plays a sound through each mode: a filter
         * that's missing leaves the video silent.
         */
        var mpvAudioFilter: String {
            switch self {
            case .normal:
                return ""
            case .dialogueBoost:
                return "lavfi=[lowshelf=f=200:g=-3,equalizer=f=2500:t=q:w=1:g=5,acompressor=threshold=-26dB:ratio=3:makeup=1.4]"
            case .nightMode:
                return "lavfi=[lowshelf=f=200:g=-6,equalizer=f=2500:t=q:w=1:g=4,acompressor=threshold=-42dB:ratio=8:makeup=2.4,alimiter=limit=0.95]"
            }
        }
    }

    // MARK: - Picture zoom (Android PictureZoom.kt parity)

    enum PictureZoom: String, CaseIterable, Identifiable, Equatable {
        case off = "off"
        /** Black bars that are part of the video (a 2.39:1 film in a 16:9 file) off the screen: `BlackBars` */
        case auto = "auto"
        case z110 = "1.1"
        case z125 = "1.25"
        case z133 = "1.33"

        var id: String { rawValue }

        var label: String {
            switch self {
            case .off: return "Off"
            case .auto: return "Remove black bars"
            case .z110: return "110%"
            case .z125: return "125%"
            case .z133: return "133%"
            }
        }

        var summaryName: String {
            self == .off ? "no zoom" : self == .auto ? "no black bars" : label
        }

        /** [canMeasure]: this mpv can say how wide the bars are (Android's `zoom.canMeasure`) */
        static func choices(canMeasure: Bool) -> [PictureZoom] { allCases.filter { $0 != .auto || canMeasure } }

        /** `auto` goes by the bars instead (`BlackBars.scale`) */
        var scale: Double {
            switch self {
            case .off, .auto: return 1.0
            case .z110: return 1.10
            case .z125: return 1.25
            case .z133: return 1.33
            }
        }
    }

    // MARK: - Remove black bars (`PlayerControlsSpec` Section 9)

    /** What mpv's video output measured, as it says it, and the shape the video is shown in (its pixels may not be square) */
    struct MeasuredBars: Equatable {
        /** Parts of the picture's height above and below, and of its width at each side */
        let upright: Double
        let sideways: Double
        let aspect: Double

        /** [raw]: "<top> <bottom> <left> <right> <width> <height>" in pixels, in the quotes mpv puts around it */
        init?(_ raw: String, aspect: Double) {
            let n = raw.trimmingCharacters(in: CharacterSet(charactersIn: "\"")).split(separator: " ").compactMap { Int($0) }
            guard n.count == 6, n.allSatisfy({ $0 >= 0 }), n[4] > 0, n[5] > 0 else { return nil }
            // (the same on both sides, or it's a dark edge of this picture rather than bars)
            upright = Double(min(n[0], n[1])) / Double(n[5])
            sideways = Double(min(n[2], n[3])) / Double(n[4])
            guard upright < 0.5, sideways < 0.5 else { return nil }
            self.aspect = aspect.isFinite && aspect > 0 ? aspect : Double(n[4]) / Double(n[5])
        }
    }

    /**
     * The bars that are off the screen now. The first ones go at once. A picture that opens up later (IMAX scenes) shows in
     * full at once; wider bars have to stay for a while, as a dark scene can look like them for a moment.
     */
    struct BlackBars: Equatable {
        static let sliver = 0.004
        static let hold: TimeInterval = 4

        /** One way: what is cut, and wider bars that are waited for (how wide at least, since when, and how wide at last) */
        struct Cut: Equatable {
            struct Wider: Equatable { var width: Double; var since: TimeInterval; var last: Double }
            private(set) var width: Double?
            private(set) var waiting: Wider?

            mutating func hear(_ measured: Double, now: TimeInterval) {
                guard let cut = width else { width = measured; return }
                if measured + BlackBars.sliver < cut {
                    width = measured
                    waiting = nil
                } else if cut + BlackBars.sliver < measured {
                    waiting = Wider(width: min(waiting?.width ?? measured, measured), since: waiting?.since ?? now, last: measured)
                } else {
                    waiting = nil
                }
            }

            mutating func settle(now: TimeInterval) {
                guard let waiting, waiting.since + BlackBars.hold <= now else { return }
                width = waiting.width
                // (each width is said once: wider ones still, from later on, are waited for in their turn)
                self.waiting = waiting.width + BlackBars.sliver < waiting.last ? Wider(width: waiting.last, since: now, last: waiting.last) : nil
            }

            mutating func waitAnew(now: TimeInterval) { waiting?.since = now }
        }

        private(set) var upright = Cut()
        private(set) var sideways = Cut()
        private(set) var aspect: Double = 0

        mutating func hear(_ bars: MeasuredBars, now: TimeInterval) {
            aspect = bars.aspect
            upright.hear(bars.upright, now: now)
            sideways.hear(bars.sideways, now: now)
        }

        /** Asked once a second while the video plays; [now] goes on only then, as a paused picture says nothing about the next */
        mutating func settle(now: TimeInterval) {
            upright.settle(now: now)
            sideways.settle(now: now)
        }

        /** The video goes on from somewhere else: wider bars have their whole wait to do again */
        mutating func waitAnew(now: TimeInterval) {
            upright.waitAnew(now: now)
            sideways.waitAnew(now: now)
        }

        /** How much larger to show the video, which fills [shown] of [screen] with its bars: from 1 to 2 */
        func scale(shown: CGSize, on screen: CGSize) -> Double {
            guard let upright = upright.width, let sideways = sideways.width, shown.width > 0, shown.height > 0 else { return 1 }
            let across = Double(screen.width) / (Double(shown.width) * (1 - 2 * sideways))
            let down = Double(screen.height) / (Double(shown.height) * (1 - 2 * upright))
            return min(max(min(across, down), 1), 2)
        }

        /**
         * How much higher subtitles go (in mpv's 720ths of the picture's height): they're drawn into the picture, so the part
         * that's off the screen below would take them along
         */
        func subtitleLift(shown: CGSize, on screen: CGSize) -> Int {
            let drawn = Double(shown.height) * scale(shown: shown, on: screen)
            guard drawn > Double(screen.height) else { return 0 }
            return Int(((drawn - Double(screen.height)) * 360 / drawn).rounded(.up))
        }
    }

    // MARK: - Subtitle size presets (Android PhoneControls.kt S / M / L / XL)

    struct SubtitleSizeOption: Equatable {
        let factor: Double
        let label: String
        /** For VoiceOver */
        let spoken: String
    }

    static let subtitleSizeOptions: [SubtitleSizeOption] = [
        SubtitleSizeOption(factor: 0.8, label: "S", spoken: "Small"),
        SubtitleSizeOption(factor: 1.0, label: "M", spoken: "Medium"),
        SubtitleSizeOption(factor: 1.3, label: "L", spoken: "Large"),
        SubtitleSizeOption(factor: 1.6, label: "XL", spoken: "Extra large"),
    ]

    static func effectiveSubtitleScale(styleSizePercent: Double?, factor: Double) -> Double {
        // (a style without a size reads as 0)
        let base = styleSizePercent.flatMap { $0 > 0 ? $0 : nil } ?? 100.0
        let clampedBase = min(max(base, 50.0), 300.0) / 100.0
        let clampedFactor = min(max(factor, 0.5), 2.5)
        return clampedBase * clampedFactor
    }

    static let subtitleDelayMinMs = -60_000
    static let subtitleDelayMaxMs = 60_000
    static let subtitleDelayStepMs = 250

    /** Mirrors `PlayerControlsSpec.stepSubtitleDelayMs`. */
    static func stepSubtitleDelayMs(currentMs: Int, deltaMs: Int) -> Int {
        min(max(currentMs + deltaMs, subtitleDelayMinMs), subtitleDelayMaxMs)
    }

    static func formatSubtitleDelay(ms: Int) -> String {
        let seconds = Double(ms) / 1000.0
        if ms == 0 { return "+0.00 s" }
        return String(format: "%+.2f s", seconds)
    }

    // MARK: - Watch Party speed lock (`PlayerControlsSpec` / `VeraPlaySpeed.kt`)

    static let speedChoices: [Double] = [0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0]
    static let partySpeedNote = "Everyone in a watch party watches at normal speed."

    struct SpeedLock: Equatable {
        private(set) var inParty: Bool
        private(set) var savedSpeed: Double
        private(set) var activeSpeed: Double

        init(inParty: Bool, savedSpeed: Double?) {
            let s = (savedSpeed ?? 1.0) > 0 ? (savedSpeed ?? 1.0) : 1.0
            self.inParty = inParty
            self.savedSpeed = s
            self.activeSpeed = inParty ? 1.0 : s
        }

        mutating func setParty(_ on: Bool) -> Double? {
            guard on != inParty else { return nil }
            inParty = on
            activeSpeed = on ? 1.0 : savedSpeed
            return activeSpeed
        }

        mutating func pick(_ rate: Double) -> Bool {
            guard !inParty else { return false }
            savedSpeed = rate
            activeSpeed = rate
            return true
        }

        mutating func hold(_ rate: Double) -> Bool {
            guard !inParty else { return false }
            activeSpeed = rate
            return true
        }

        mutating func releaseHold(before: Double) -> Double? {
            guard !inParty else { return nil }
            activeSpeed = before
            return activeSpeed
        }
    }

    static func formatSpeed(_ speed: Double) -> String {
        if abs(speed - 1.0) < 0.001 { return "Normal" }
        if speed.rounded() == speed { return "\(Int(speed))x" }
        let two = String(format: "%.2f", speed)
        let trimmed = two.hasSuffix("0") ? String(two.dropLast()) : two
        return "\(trimmed)x"
    }

    // MARK: - Sleep timer (`PlayerControlsSpec.SleepTimer`)

    enum SleepTimerMode: Equatable {
        case off
        case countdown(remainingSeconds: Int)
        case endOfEpisode

        var isActive: Bool {
            if case .off = self { return false }
            return true
        }

        var summaryLabel: String {
            switch self {
            case .off: return "Off"
            case .endOfEpisode: return "End of episode"
            case .countdown(let sec): return PlayerControlsModel.formatClock(Double(max(0, sec)))
            }
        }
    }

    struct SleepTimerOption: Identifiable, Equatable {
        let id: String
        let label: String
        let mode: SleepTimerMode
    }

    static func sleepTimerOptions(episodic: Bool) -> [SleepTimerOption] {
        var out: [SleepTimerOption] = [
            SleepTimerOption(id: "off", label: "Off", mode: .off),
            SleepTimerOption(id: "15", label: "15 minutes", mode: .countdown(remainingSeconds: 15 * 60)),
            SleepTimerOption(id: "30", label: "30 minutes", mode: .countdown(remainingSeconds: 30 * 60)),
            SleepTimerOption(id: "45", label: "45 minutes", mode: .countdown(remainingSeconds: 45 * 60)),
            SleepTimerOption(id: "60", label: "60 minutes", mode: .countdown(remainingSeconds: 60 * 60)),
        ]
        if episodic {
            out.append(SleepTimerOption(id: "eoe", label: "End of episode", mode: .endOfEpisode))
        }
        return out
    }

    struct SleepTickOutcome: Equatable {
        let next: SleepTimerMode
        let shouldPause: Bool
    }

    /** Mirrors `PlayerControlsSpec.tickSleepTimer`. */
    static func tickSleepTimer(_ mode: SleepTimerMode, playing: Bool, elapsedSeconds: Int = 1) -> SleepTickOutcome {
        switch mode {
        case .off:
            return SleepTickOutcome(next: .off, shouldPause: false)
        case .endOfEpisode:
            return SleepTickOutcome(next: .endOfEpisode, shouldPause: false)
        case .countdown(let rem):
            guard playing, elapsedSeconds > 0 else {
                return SleepTickOutcome(next: .countdown(remainingSeconds: rem), shouldPause: false)
            }
            if elapsedSeconds >= rem {
                return SleepTickOutcome(next: .off, shouldPause: true)
            }
            return SleepTickOutcome(next: .countdown(remainingSeconds: rem - elapsedSeconds), shouldPause: false)
        }
    }

    struct SleepEofOutcome: Equatable {
        let next: SleepTimerMode
        let suppressUpNext: Bool
    }

    /** Mirrors `PlayerControlsSpec.sleepOnEndOfEpisode`. */
    static func sleepOnEndOfEpisode(_ mode: SleepTimerMode) -> SleepEofOutcome {
        if case .endOfEpisode = mode {
            return SleepEofOutcome(next: .off, suppressUpNext: true)
        }
        return SleepEofOutcome(next: mode, suppressUpNext: false)
    }

    // MARK: - Quality options (Android VeraQualities.kt parity)

    struct QualityOption: Identifiable, Equatable {
        let link: String
        let label: String
        let detail: String
        let current: Bool
        let res: Int
        let mbps: Double
        let castable: Bool

        var id: String { "\(link)|\(label)" }

        var formattedDetail: String {
            var parts: [String] = []
            let trimmed = detail.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { parts.append(trimmed) }
            if mbps > 0 {
                let s = String(format: "%.1f", mbps)
                let clean = s.hasSuffix(".0") ? String(s.dropLast(2)) : s
                if !trimmed.contains("Mbps") {
                    parts.append("\(clean) Mbps")
                }
            }
            return parts.joined(separator: " · ")
        }
    }

    static func parseQualities(from payload: JSON) -> [QualityOption] {
        payload.objects("qualities").compactMap { o in
            let link = o.string("link")
            let label = o.string("label")
            guard !link.isEmpty, !label.isEmpty else { return nil }
            let rawMbps = o.double("mbps")
            let mbps = rawMbps.isFinite && rawMbps > 0 ? rawMbps : 0
            return QualityOption(
                link: link,
                label: label,
                detail: o.string("detail"),
                current: o.bool("current"),
                res: o.int("res"),
                mbps: mbps,
                castable: o["castable"] as? Bool ?? true
            )
        }
    }

    // MARK: - Subtitle & audio ranking and formatting (Android VeraSubtitles.kt parity)

    enum SubtitleSource: Int, Comparable {
        case inFile = 0
        case withStream = 1
        case fromAddon = 2

        static func < (lhs: SubtitleSource, rhs: SubtitleSource) -> Bool {
            lhs.rawValue < rhs.rawValue
        }

        init(sourceString: String) {
            switch sourceString {
            case "video": self = .inFile
            case "stream": self = .withStream
            default: self = .fromAddon
            }
        }

        var displayName: String {
            switch self {
            case .inFile: return "In the file"
            case .withStream: return "With this stream"
            case .fromAddon: return "From a subtitle addon"
            }
        }
    }

    struct RankedSubtitle: Identifiable, Equatable {
        let trackId: Int
        let lang: String
        let title: String
        let forced: Bool
        let source: SubtitleSource
        let selected: Bool
        let caption: Bool

        init(trackId: Int, lang: String, title: String, forced: Bool, source: SubtitleSource, selected: Bool, caption: Bool = false) {
            self.trackId = trackId
            self.lang = lang
            self.title = title
            self.forced = forced
            self.source = source
            self.selected = selected
            self.caption = caption
        }

        var id: Int { trackId }
    }

    private static let twoCodes: [String: String] = [
        "alb": "sqi", "arm": "hye", "baq": "eus", "bur": "mya", "chi": "zho", "cze": "ces", "dut": "nld",
        "fre": "fra", "geo": "kat", "ger": "deu", "gre": "ell", "ice": "isl", "mac": "mkd", "may": "msa",
        "per": "fas", "rum": "ron", "slo": "slk", "tib": "bod", "wel": "cym",
        "cmn": "zho", "arb": "ara", "pob": "por", "pb": "por",
        "scc": "srp", "scr": "hrv", "nob": "nor", "nno": "nor",
        "en": "eng", "fr": "fra", "es": "spa", "de": "deu", "it": "ita", "pt": "por", "ja": "jpn",
        "ko": "kor", "zh": "zho", "ru": "rus", "ar": "ara", "hi": "hin", "nl": "nld", "pl": "pol",
        "tr": "tur", "sv": "swe", "da": "dan", "fi": "fin", "no": "nor", "nb": "nor", "nn": "nor",
        "cs": "ces", "sk": "slk", "hu": "hun", "ro": "ron", "el": "ell", "he": "heb", "th": "tha",
        "vi": "vie", "id": "ind", "uk": "ukr", "bg": "bul", "hr": "hrv", "sr": "srp", "sl": "slv",
    ]

    static func canonicalLang(_ code: String) -> String {
        let base = code.trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
            .split(whereSeparator: { $0 == "-" || $0 == "_" })
            .first.map(String.init) ?? ""
        return twoCodes[base] ?? base
    }

    static func sameLanguage(_ a: String?, _ b: String?) -> Bool {
        guard let a, !a.isEmpty, let b, !b.isEmpty else { return false }
        return a.caseInsensitiveCompare(b) == .orderedSame || canonicalLang(a) == canonicalLang(b)
    }

    private static func localizedLanguageName(_ lang: String) -> String? {
        let canonical = canonicalLang(lang)
        for code in [canonical, lang] where !code.isEmpty {
            if let name = Locale.current.localizedString(forLanguageCode: code), !name.isEmpty {
                return name.prefix(1).uppercased() + name.dropFirst()
            }
        }
        return nil
    }

    static func languageDisplayName(_ lang: String?, fallback: String? = nil) -> String {
        if let lang, !lang.isEmpty, let name = localizedLanguageName(lang) {
            return name
        }
        if let fallback {
            let trimmed = fallback.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { return trimmed }
        }
        return "Subtitles"
    }

    private static let signsPattern = try? NSRegularExpression(pattern: #"\b(signs?|songs?|forced)\b|\bs\s*&\s*s\b"#, options: .caseInsensitive)
    private static let fullPattern = try? NSRegularExpression(pattern: #"\b(full|dialog(ue)?s?)\b"#, options: .caseInsensitive)
    private static let dubCaptionPattern = try? NSRegularExpression(pattern: #"\b(sdh|cc|closed\s+captions?|hearing[\s-]+impaired|dub(title|titles|bed)?)\b"#, options: .caseInsensitive)

    static func isSigns(_ sub: RankedSubtitle) -> Bool {
        if sub.forced { return true }
        let range = NSRange(sub.title.startIndex..<sub.title.endIndex, in: sub.title)
        let matchesSigns = signsPattern?.firstMatch(in: sub.title, range: range) != nil
        let matchesFull = fullPattern?.firstMatch(in: sub.title, range: range) != nil
        return matchesSigns && !matchesFull
    }

    /** Explicit dub, closed-caption, SDH or hearing-impaired full subtitle (never signs-only). */
    static func isDubCaption(_ sub: RankedSubtitle) -> Bool {
        if isSigns(sub) { return false }
        if sub.caption { return true }
        let range = NSRange(sub.title.startIndex..<sub.title.endIndex, in: sub.title)
        return dubCaptionPattern?.firstMatch(in: sub.title, range: range) != nil
    }

    /** Spoken language when the playing audio is a dub (`audio != original`); nil when original or unknown (`LanguageMenuSpec.lean`). */
    static func dubLanguage(audioLang: String?, originalLanguage: String?) -> String? {
        let audio = SubtitleStart.spoken(audioLang ?? "")
        let orig = SubtitleStart.spoken(originalLanguage ?? "")
        guard !audio.isEmpty, !orig.isEmpty, audio != orig else { return nil }
        return audio
    }

    /** Distance rank among full subtitles (`LanguageMenuSpec.lean`'s `subFar`). */
    static func subtitleFar(_ sub: RankedSubtitle, dub: Bool) -> Int {
        let cap = isDubCaption(sub)
        if dub {
            return (cap ? 2 : 5) + sub.source.rawValue
        }
        return 2 * sub.source.rawValue + (cap ? 1 : 0)
    }

    static func preferredLanguages(_ candidates: [String?]) -> [String] {
        var out: [String] = []
        for raw in candidates {
            guard let lang = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !lang.isEmpty else { continue }
            if !out.contains(where: { sameLanguage($0, lang) }) {
                out.append(lang)
            }
        }
        return out
    }

    private static func langRank(_ sub: RankedSubtitle, langs: [String]) -> Int {
        langs.firstIndex(where: { sameLanguage(sub.lang, $0) }) ?? langs.count
    }

    /** Top 3 ranked subtitles matching `VeraSubtitles.top`: preferred languages first, full before signs, file before stream before addon, deduplicated by `(language, source)`. */
    static func topSubtitles(_ all: [RankedSubtitle], langs: [String], maxCount: Int = 3, dubLanguage: String? = nil) -> [RankedSubtitle] {
        let dubKey = SubtitleStart.spoken(dubLanguage ?? "")
        let sortedAll = all.sorted { a, b in
            let ra = langRank(a, langs: langs), rb = langRank(b, langs: langs)
            if ra != rb { return ra < rb }
            let sa = isSigns(a) ? 1 : 0, sb = isSigns(b) ? 1 : 0
            if sa != sb { return sa < sb }
            let fa = subtitleFar(a, dub: !dubKey.isEmpty && speaks(a, dubKey))
            let fb = subtitleFar(b, dub: !dubKey.isEmpty && speaks(b, dubKey))
            if fa != fb { return fa < fb }
            return a.trackId < b.trackId
        }
        var seenKeys: Set<String> = []
        let deduped = sortedAll.filter { sub in
            let langKey = sub.lang.isEmpty ? languageDisplayName(sub.lang, fallback: sub.title) : canonicalLang(sub.lang)
            return seenKeys.insert("\(langKey)|\(sub.source.rawValue)").inserted
        }
        var out: [RankedSubtitle] = []
        for idx in langs.indices {
            if out.count < maxCount, let match = deduped.first(where: { langRank($0, langs: langs) == idx }) {
                out.append(match)
            }
        }
        for item in deduped where out.count < maxCount && !out.contains(item) && langRank(item, langs: langs) < langs.count {
            out.append(item)
        }
        if out.isEmpty {
            out.append(contentsOf: deduped.prefix(maxCount))
        }
        return out.sorted { a, b in
            let ra = langRank(a, langs: langs), rb = langRank(b, langs: langs)
            if ra != rb { return ra < rb }
            return (deduped.firstIndex(of: a) ?? 0) < (deduped.firstIndex(of: b) ?? 0)
        }
    }

    static func channelName(_ count: Int) -> String? {
        switch count {
        case 1: return "Mono"
        case 2: return "Stereo"
        case 6: return "5.1"
        case 8: return "7.1"
        default: return count > 2 ? "\(count) ch" : nil
        }
    }

    static func audioDetail(channels: Int, codec: String) -> String {
        var parts: [String] = []
        if let ch = channelName(channels) { parts.append(ch) }
        let cleaned = codec.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        if !cleaned.isEmpty { parts.append(cleaned) }
        return parts.joined(separator: " · ")
    }

    // MARK: - Gesture math, seek cuts & overlay rules (`PlayerControlsSpec` parity)

    enum TapOutcome: Equatable {
        case showUnlock
        case showControls
        case hideControls
    }

    static func onSingleTap(locked: Bool, controlsVisible: Bool) -> TapOutcome {
        if locked { return .showUnlock }
        return controlsVisible ? .hideControls : .showControls
    }

    enum DoubleTapDirection: Equatable {
        case none
        case back
        case forward
    }

    static func doubleTapDirection(locked: Bool, enabled: Bool, x: Double, width: Double) -> DoubleTapDirection {
        guard !locked, enabled, width > 0 else { return .none }
        let frac = x / width
        if frac < 0.35 { return .back }
        if frac > 0.65 { return .forward }
        return .none
    }

    static func dragAllowed(locked: Bool, startY: Double, height: Double) -> Bool {
        guard !locked, height > 0 else { return false }
        let frac = startY / height
        return frac >= 0.08 && frac <= 0.92
    }

    static func slideSeekTarget(from startPos: Double, dx: Double, width: Double, duration: Double) -> Double {
        guard width > 0, duration > 0 else { return max(0, startPos) }
        let span = min(duration, 180.0)
        return min(max(startPos + (dx / width) * span, 0), duration)
    }

    static func holdSpeedForDrag(dx: Double) -> Double {
        let steps = Int((dx / 36.0).rounded())
        let raw = 200 + steps * 25
        let clamped = min(max(raw, 125), 400)
        return Double(clamped) / 100.0
    }

    enum PinchOutcome: Equatable {
        case none
        case fill
        case fit
    }

    static func pinchOutcome(scale: Double) -> PinchOutcome {
        if scale > 1.12 { return .fill }
        if scale < 0.88 { return .fit }
        return .none
    }

    static func showUpNextCard(
        upNextDue: Bool,
        dismissed: Bool,
        controlsVisible: Bool,
        locked: Bool,
        sheetOpen: Bool,
        guideOpen: Bool
    ) -> Bool {
        upNextDue && !dismissed && !controlsVisible && !locked && !sheetOpen && !guideOpen
    }

    /**
     * The controls go by themselves after a while of playing (`PlayerControlsSpec.controlsLeave`). [assisted]: VoiceOver
     * or Switch Control is on. Finding a button takes longer then, and one that goes away takes the place in the list with it
     */
    static func controlsLeave(paused: Bool, scrubbing: Bool, sheetOpen: Bool, guideOpen: Bool, assisted: Bool) -> Bool {
        !paused && !scrubbing && !sheetOpen && !guideOpen && !assisted
    }

    /**
     * As the card comes (`PlayerControlsSpec.upNextArrives`): the controls and an open sheet make way for it, as on
     * Android. Not under a finger on the seek bar. (Nothing in the sheets is typed in: a page that is must stay open)
     */
    static func upNextArrives(
        scrubbing: Bool, controlsVisible: Bool, sheetOpen: Bool
    ) -> (controlsVisible: Bool, sheetOpen: Bool) {
        scrubbing ? (controlsVisible, sheetOpen) : (false, false)
    }

    /**
     * What a title remembers about subtitles, written as Android's `SavedSubtitles` writes it: `"off"`, or `"on:<lang>"`
     * with where the viewer picked one (`file`, `stream`, `addon`) and whether it was signs only: `"on:eng|addon"`,
     * `"on:eng|file|signs"`. Off keeps what showed before, for when they're turned on again: `"off|on:fre|file"`
     */
    struct SavedSubtitles: Equatable {
        var off: Bool
        var lang = ""
        var source: SubtitleSource?
        var signs = false

        private static let kinds = ["file", "stream", "addon"]

        static func parse(_ value: String?) -> SavedSubtitles? {
            guard let value else { return nil }
            if value == "off" { return SavedSubtitles(off: true) }
            if value.hasPrefix("off|") {
                guard var before = parse(String(value.dropFirst(4))) else { return nil }
                before.off = true
                return before
            }
            guard value.hasPrefix("on:") else { return nil }
            let parts = value.dropFirst(3).split(separator: "|", omittingEmptySubsequences: false).map(String.init)
            return SavedSubtitles(
                off: false,
                lang: parts[0],
                source: parts.count > 1 ? kinds.firstIndex(of: parts[1]).flatMap(SubtitleSource.init(rawValue:)) : nil,
                signs: parts.dropFirst(2).contains("signs")
            )
        }

        static func on(_ sub: RankedSubtitle) -> String {
            "on:\(sub.lang)|\(kinds[sub.source.rawValue])" + (PlayerControlsModel.isSigns(sub) ? "|signs" : "")
        }

        /** Turned off while [shown] showed, or, with none, while the title remembered [before] */
        static func off(shown: RankedSubtitle?, before: String?) -> String {
            let on = shown.map(Self.on) ?? before.map { $0.hasPrefix("off|") ? String($0.dropFirst(4)) : $0 }
            guard let on, let lang = parse(on)?.lang, !lang.isEmpty else { return "off" }
            return "off|\(on)"
        }
    }

    /** Tagged with this language, or untagged and named so ("English SDH") */
    private static func speaks(_ sub: RankedSubtitle, _ language: String) -> Bool {
        if sameLanguage(sub.lang, language) { return true }
        return sub.lang.isEmpty && SubtitleStart.speaks(.init(id: sub.trackId, lang: "", label: sub.title), language)
    }

    /** `PlayerControlsSpec.savedFit`: 0 another language, 1 signs only though a full one was picked, 3 the language from elsewhere, 4 just that */
    static func savedFit(_ sub: RankedSubtitle, saved: SavedSubtitles?, target: String) -> Int {
        guard speaks(sub, target) else { return 0 }
        let signs = isSigns(sub), wantsSigns = saved?.signs == true
        if signs && !wantsSigns { return 1 }
        return signs == wantsSigns && (saved?.source == nil || saved?.source == sub.source) ? 4 : 3
    }

    /** Every subtitle with its fit, best first; within a fit: the remembered kind, dub-matching tracks when audio is a dub in that language, then where it came from */
    static func rankedForSaved(_ all: [RankedSubtitle], saved: SavedSubtitles?, target: String, dubLanguage: String? = nil) -> [(sub: RankedSubtitle, fit: Int)] {
        let wantsSigns = saved?.signs == true
        let dubKey = SubtitleStart.spoken(dubLanguage ?? "")
        func order(_ item: (sub: RankedSubtitle, fit: Int)) -> [Int] {
            let dub = !wantsSigns && !dubKey.isEmpty && speaks(item.sub, dubKey)
            return [-item.fit,
                    isSigns(item.sub) == wantsSigns ? 0 : 1,
                    saved?.source == nil || saved?.source == item.sub.source ? 0 : 1,
                    subtitleFar(item.sub, dub: dub),
                    item.sub.trackId]
        }
        let fits = all.map { sub in (sub: sub, fit: savedFit(sub, saved: saved, target: target)) }
        return fits.sorted { order($0).lexicographicallyPrecedes(order($1)) }
    }

    enum SavedSubtitleOutcome: Equatable {
        /** Nothing remembered: the setting decides (SubtitleStart) */
        case fallThrough
        case leave
        case turnOff
        case select(Int)
    }

    /**
     * What the title's remembered choice asks for now (`PlayerControlsSpec.savedStep`): only ever a better fit than
     * the one that's on, and never another language, not even when mpv turned one on itself. Asked again as more subtitles
     * come. [settingsLanguage]: the one subtitles start in anyway ("" when they start off)
     */
    static func resolveSavedSubtitleChoice(
        savedChoice: String?,
        tracks: [RankedSubtitle],
        waited: Bool,
        settingsLanguage: String = "",
        dubLanguage: String? = nil
    ) -> SavedSubtitleOutcome {
        guard let saved = SavedSubtitles.parse(savedChoice) else { return .fallThrough }
        let shown = tracks.first(where: \.selected)
        if saved.off { return shown == nil ? .leave : .turnOff }
        let target = saved.lang.isEmpty ? settingsLanguage : saved.lang
        guard !target.isEmpty else {
            // on, in a language the track didn't say: one like it, or, once all of them are here, whatever CC picks
            if shown != nil { return .leave }
            let untagged = tracks.filter { $0.lang.isEmpty && (saved.source == nil || $0.source == saved.source) }
            if let same = untagged.first(where: { isSigns($0) == saved.signs }) ?? untagged.first { return .select(same.trackId) }
            guard waited || saved.source == .inFile else { return .leave }
            return ccPick(tracks, saved: saved, settingsLanguage: "", langs: [], dubLanguage: dubLanguage).map { .select($0.trackId) } ?? .leave
        }
        let fit = shown.map { savedFit($0, saved: saved, target: target) }
        if let best = rankedForSaved(tracks, saved: saved, target: target, dubLanguage: dubLanguage).first, best.fit > (fit ?? 0) {
            return .select(best.sub.trackId)
        }
        return fit == 0 ? .turnOff : .leave
    }

    /** What the CC button turns on (Android's `ccPick`): the title's language, then the settings' one, then any */
    static func ccPick(_ all: [RankedSubtitle], saved: SavedSubtitles?, settingsLanguage: String, langs: [String], dubLanguage: String? = nil) -> RankedSubtitle? {
        ccMatch(all, saved: saved, settingsLanguage: settingsLanguage, langs: langs, dubLanguage: dubLanguage)
            ?? topSubtitles(all, langs: langs, maxCount: 1, dubLanguage: dubLanguage).first ?? all.first
    }

    /** The same, but nil when none is in a language of the viewer's: the menu's switch then turns on its first row */
    static func ccMatch(_ all: [RankedSubtitle], saved: SavedSubtitles?, settingsLanguage: String, langs: [String], dubLanguage: String? = nil) -> RankedSubtitle? {
        if let saved, !saved.lang.isEmpty,
           let kept = rankedForSaved(all, saved: saved, target: saved.lang, dubLanguage: dubLanguage).first(where: { $0.fit > 1 }) {
            return kept.sub
        }
        if !settingsLanguage.isEmpty,
           let mine = rankedForSaved(all, saved: saved, target: settingsLanguage, dubLanguage: dubLanguage).first(where: { $0.fit > 0 }) {
            return mine.sub
        }
        return topSubtitles(all.filter { langRank($0, langs: langs) < langs.count }, langs: langs, maxCount: 1, dubLanguage: dubLanguage).first
    }

    // MARK: - The same sound and subtitles after a reconnect

    /** A track as it can be found again once the same video is opened anew: mpv numbers added files as they come */
    struct KeptTrack: Equatable {
        var id: Int
        var lang: String
        var title: String
        /** Where an added subtitle file came from; nil: in the video */
        var address: String?
    }

    static func sameTrack(as kept: KeptTrack, in tracks: [KeptTrack]) -> Int? {
        if let address = kept.address { return tracks.first { $0.address == address }?.id }
        let own = tracks.filter { $0.address == nil }
        return (own.first { $0.id == kept.id && $0.lang == kept.lang }
            ?? own.first { $0.lang == kept.lang && $0.title == kept.title }
            ?? own.first { !kept.lang.isEmpty && $0.lang == kept.lang })?.id
    }

    // MARK: - Parts to skip (`PhoneHooks.kt`)

    /** Where a credits time can be, as a share of the video (`VERA_CREDITS_FROM`): the first one's in a file of two episodes is at half */
    static let creditsFrom = 0.6

    /** Whether a part can be right for a video this long (`veraValidSegment`): bogus times never skip or show anything */
    static func validPart(_ part: Playback.Segment, duration: Double) -> Bool {
        guard duration > 0, part.start.isFinite, part.end.isFinite, part.start >= 0, part.start < duration else { return false }
        if part.end >= 0 && part.end <= part.start + 1 { return false }
        if part.type == "credits" { return part.start > duration * creditsFrom && part.start <= duration - 5 }
        return part.end >= 0 && part.end < duration - 5 && part.end - part.start <= duration * 0.4
    }

    /**
     * Times that came after the player opened (`veraMergeSkips`): the first times a part got stay, except Stremio's own
     * ([gapTypes]), which any other replaces. nil when nothing changes
     */
    static func mergeSkips(
        have: [Playback.Segment], gapTypes: Set<String>, incoming: [Playback.Segment], fromGaps: Bool
    ) -> (parts: [Playback.Segment], types: Set<String>)? {
        var kept = Set(have.map(\.type).filter { fromGaps || !gapTypes.contains($0) })
        let more = incoming.filter { ["intro", "recap", "credits"].contains($0.type) && kept.insert($0.type).inserted }
        guard !more.isEmpty else { return nil }
        let types = Set(more.map(\.type))
        return ((have.filter { !types.contains($0.type) } + more).sorted { $0.start < $1.start }, types)
    }

    /** Credits with nothing after them */
    static func runsToEnd(_ part: Playback.Segment, duration: Double) -> Bool {
        part.type == "credits" && (part.end < 0 || part.end >= duration - 3)
    }

    /** The part playing now that could be skipped; the Up Next card, or its "Watch credits", takes the credits over */
    static func partNow(
        _ parts: [Playback.Segment], position: Double, duration: Double, guest: Bool, upNextOpen: Bool, creditsWatched: Bool
    ) -> Playback.Segment? {
        guard !upNextOpen else { return nil }
        return parts.first { part in
            validPart(part, duration: duration) && position >= part.start
                // (not the last second of a part: pressing then would skip nothing)
                && position < (part.end < 0 ? duration : part.end) - 1
                && !(guest && runsToEnd(part, duration: duration))
                && !(part.type == "credits" && creditsWatched)
        }
    }

    /** `PlayerControlsSpec.skipsItself` */
    static func skipsItself(mode: String, guest: Bool, isCredits: Bool, runsToEnd: Bool, armed: Bool) -> Bool {
        !guest && (mode == "all" || (mode == "intro" && !isCredits)) && (!runsToEnd || armed)
    }

    // MARK: - Up Next (`PlayerActivity.updateUpNext`, `PlayerControlsSpec` Section 5)

    static func upNextEligible(hasNext: Bool, guest: Bool, countdown: Int, timer: SleepTimerMode) -> Bool {
        hasNext && !guest && countdown > 0 && timer != .endOfEpisode
    }

    /** Whether the end goes on to the next episode, also with the card itself switched off */
    static func goesOn(hasNext: Bool, guest: Bool, dismissed: Bool, countdown: Int, timer: SleepTimerMode) -> Bool {
        upNextEligible(hasNext: hasNext, guest: guest, countdown: countdown, timer: timer) && !dismissed
    }

    /** How long before the end the card comes when nobody knows where the credits are (`veraUpNextCardWindowMs`): less in a short episode */
    static func upNextWindow(duration: Double, card: Double, countdown: Double) -> Double {
        guard duration >= 30, card > 0 else { return 0 }
        return min(card, duration / 3, max(0, countdown) + max(0, (duration - 120) / 60) + max(0, (duration - 900) / 8))
    }

    /** Where the card comes: 10 s into the credits, with time for the countdown before the end. nil: no card */
    static func upNextAt(credits: Double?, duration: Double, countdown: Int, card: Double, speed: Double) -> Double? {
        guard duration >= 30 else { return nil }
        if let credits { return min(credits + 10, max(credits, duration - Double(countdown + 2))) }
        let window = upNextWindow(duration: duration, card: card, countdown: Double(countdown) * max(speed, 0.1))
        return window > 0 ? duration - window : nil
    }

    /** `PlayerControlsSpec` Section 6: left the party, or hosts it now, with the video over: nobody will move this one on */
    static func closesOnPartyChange(wasGuest: Bool, isGuest: Bool, waiting: Bool) -> Bool {
        wasGuest && !isGuest && waiting
    }

    /** `PlayerControlsSpec` Section 8: only non-guests can switch to another released episode. */
    static func canSwitchEpisode(closing: Bool, isGuest: Bool, upcoming: Bool, isCurrent: Bool) -> Bool {
        !closing && !isGuest && !upcoming && !isCurrent
    }

    /** `PlayerControlsSpec` Section 8: manual upright/sideways hold until the device physically turns that way. */
    enum HeldOrientation: Equatable {
        case free
        case portrait
        case landscape
    }

    static func releaseHeldOrientation(
        _ held: HeldOrientation,
        devicePortrait: Bool,
        deviceLandscape: Bool
    ) -> HeldOrientation {
        switch held {
        case .free: return .free
        case .portrait: return devicePortrait ? .free : .portrait
        case .landscape: return deviceLandscape ? .free : .landscape
        }
    }

    /** Bottom margin (in mpv's 720p-scaled units) lifting live mpv captions above the transport bar (`PhoneControls.kt:383`). */
    static func subtitleMarginY(controlsVisible: Bool, sideways: Bool) -> Int {
        guard controlsVisible else { return 22 }
        return sideways ? 96 : 112
    }

    /** Marks watched on external-player handoff only when starting from 0; mid-playback switches keep Vera's saved place. */
    static func shouldMarkWatchedOnExternalOpen(position: Double) -> Bool {
        position <= 0
    }

    struct UpNextState: Equatable {
        var isOpen = false
        var dismissed = false
        /** Where it came: credits times that arrive later mustn't bring it back after "Watch credits" */
        var openedAt: Double?
        var total = 0
        var left = 0

        /** `PlayerControlsSpec.syncUpNext`. True when the card has just come */
        mutating func sync(position: Double, at: Double, duration: Double, countdown: Int, speed: Double) -> Bool {
            if position < min(at, openedAt ?? at) - 2 {
                if self != UpNextState() { self = UpNextState() }
                return false
            }
            guard position >= at, !dismissed, !isOpen else { return false }
            // (never longer than what's left to play, so the ring empties as the episode ends)
            let playable = max(1, Int((max(0, duration - position) / max(speed, 0.1)).rounded(.down)))
            total = max(1, min(countdown, playable))
            left = total
            openedAt = position
            isOpen = true
            return true
        }

        mutating func dismiss() {
            dismissed = true
            isOpen = false
        }
    }

    /** Pure Up Next countdown step matching `PlayerControlsSpec.tickUpNext`. */
    static func tickUpNext(
        cardVisible: Bool,
        playing: Bool,
        dismissed: Bool,
        remainingSeconds: Int
    ) -> (nextRemaining: Int, shouldAdvance: Bool) {
        guard cardVisible, playing, !dismissed else { return (remainingSeconds, false) }
        if remainingSeconds > 1 { return (remainingSeconds - 1, false) }
        if remainingSeconds == 1 { return (0, true) }
        return (remainingSeconds, false)
    }

    static func showSkipPill(
        hasSegment: Bool,
        locked: Bool,
        sheetOpen: Bool,
        guideOpen: Bool,
        upNextVisible: Bool
    ) -> Bool {
        hasSegment && !locked && !sheetOpen && !guideOpen && !upNextVisible
    }

    /** Formats Android's episode line: `"S1 · E3 · Title"` when name ≤ 24 chars, else `"S1 · E3"`. */
    static func formatEpisodeLine(_ subtitle: String) -> String {
        let trimmed = subtitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        let pattern = try? NSRegularExpression(pattern: #"^S(\d+)\s*(?:·\s*)?E(\d+)(?:\s*·\s*(.+))?$"#)
        let range = NSRange(trimmed.startIndex..<trimmed.endIndex, in: trimmed)
        guard let match = pattern?.firstMatch(in: trimmed, range: range),
              let sRange = Range(match.range(at: 1), in: trimmed),
              let eRange = Range(match.range(at: 2), in: trimmed) else {
            return trimmed
        }
        let prefix = "S\(trimmed[sRange]) · E\(trimmed[eRange])"
        if match.range(at: 3).location != NSNotFound,
           let nameRange = Range(match.range(at: 3), in: trimmed) {
            let name = String(trimmed[nameRange]).trimmingCharacters(in: .whitespacesAndNewlines)
            if !name.isEmpty && name.count <= 24 {
                return "\(prefix) · \(name)"
            }
        }
        return prefix
    }

    static func partLabel(
        position: Double,
        duration: Double,
        segments: [(type: String, start: Double, end: Double)],
        episodic: Bool,
        sideways: Bool
    ) -> String {
        let matched = segments.first { seg in
            let end = seg.end < 0 ? duration : seg.end
            return position >= seg.start && position < end
        }
        switch matched?.type {
        case "intro": return "Intro"
        case "recap": return "Recap"
        case "credits": return "Credits"
        default: return (episodic && sideways) ? "Episode" : ""
        }
    }

    /** Splits `[0, 1]` at segment boundaries, merging cuts closer than `minStep` (`PhoneControls.kt` SeekBar). */
    static func seekBarCuts(
        duration: Double,
        segments: [(start: Double, end: Double)],
        minStep: Double
    ) -> [Double] {
        var cuts: [Double] = [0]
        if duration > 0 {
            let raw = segments.flatMap { seg -> [Double] in
                let a = min(max(seg.start / duration, 0), 1)
                let b = seg.end < 0 ? 1.0 : min(max(seg.end / duration, 0), 1)
                return [a, b]
            }.sorted()
            for c in raw {
                if c - (cuts.last ?? 0) >= minStep && 1.0 - c >= minStep {
                    cuts.append(c)
                }
            }
        }
        cuts.append(1)
        return cuts
    }

    static func formatClock(_ seconds: Double) -> String {
        guard seconds.isFinite else { return "0:00" }
        let s = Int(max(seconds, 0))
        if s >= 3600 {
            return String(format: "%d:%02d:%02d", s / 3600, (s / 60) % 60, s % 60)
        }
        return String(format: "%d:%02d", s / 60, s % 60)
    }

    // MARK: - Stream info formatting (`PhoneControls.kt` stats())

    struct StreamStats: Equatable {
        var quality: String = ""
        var provider: String = ""
        var videoWidth: Int = 0
        var videoHeight: Int = 0
        var videoCodec: String = ""
        var fps: Double = 0
        var videoBitrateBps: Double = 0
        var hdrFormat: String = ""
        var audioCodec: String = ""
        var audioChannels: Int = 0
        var bufferedSeconds: Double = 0

        func formattedLines() -> [String] {
            var lines: [String] = []
            if !quality.isEmpty { lines.append(quality) }
            if !provider.isEmpty { lines.append(provider) }
            if videoWidth > 0 && videoHeight > 0 {
                var vParts = ["\(videoWidth) × \(videoHeight)"]
                let vc = videoCodec.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
                vParts.append(vc.isEmpty ? "—" : vc)
                if !hdrFormat.isEmpty { vParts.append(hdrFormat) }
                if fps > 0 { vParts.append(String(format: "%.0f fps", fps)) }
                lines.append(vParts.joined(separator: " · "))
            }
            let ac = audioCodec.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
            if !ac.isEmpty || audioChannels > 0 {
                var aParts = [ac.isEmpty ? "—" : ac]
                if let ch = PlayerControlsModel.channelName(audioChannels) { aParts.append(ch) }
                lines.append(aParts.joined(separator: " · "))
            }
            if videoBitrateBps > 0 {
                lines.append(String(format: "%.1f Mbps", videoBitrateBps / 1_000_000.0))
            }
            lines.append(String(format: "%.0f s buffered", max(0, bufferedSeconds)))
            return lines
        }
    }

    // MARK: - Per-profile & device-local player preferences (`VeraPlayerPrefs.kt` + `VeraGestures.kt`)

    struct GestureSpec: Identifiable, Equatable {
        let key: String
        let icon: String
        let label: String
        let description: String
        let defaultOn: Bool
        var id: String { key }
    }

    static let allGestures: [GestureSpec] = [
        GestureSpec(key: "brightness", icon: "sun.max", label: "Brightness", description: "Slide up or down on the left of the video.", defaultOn: true),
        GestureSpec(key: "volume", icon: "speaker.wave.2", label: "Volume", description: "Slide up or down on the right of the video.", defaultOn: false),
        GestureSpec(key: "doubleTap", icon: "goforward.10", label: "Double tap to skip", description: "On the left or right of the video, 10 seconds a tap (keep tapping for more).", defaultOn: true),
        GestureSpec(key: "seek", icon: "arrow.left.and.right", label: "Slide to seek", description: "Sideways across the video; where it'll land shows until you let go.", defaultOn: false),
        GestureSpec(key: "hold", icon: "gauge.with.dots.needle.67percent", label: "Hold for 2x", description: "Hold the video to play it at 2x; slide while holding for 1.25x to 4x.", defaultOn: true),
        GestureSpec(key: "pinch", icon: "arrow.up.left.and.arrow.down.right", label: "Pinch to fill", description: "Pinch out to fill the screen, in to see the whole picture.", defaultOn: false),
    ]

    final class Prefs {
        private static let suitePrefix = "vera.player."
        private let defaults: UserDefaults
        private let everywherePrefix: String
        private let titlePrefix: String

        init(viewer: String?, title: String?, defaults: UserDefaults = .standard) {
            self.defaults = defaults
            let v = (viewer?.isEmpty == false ? viewer! : "-")
            let t = (title?.isEmpty == false ? title! : "-")
            self.everywherePrefix = "\(Self.suitePrefix)v:\(v)|"
            self.titlePrefix = "\(Self.suitePrefix)v:\(v)|t:\(t)|"
        }

        var speed: Double? {
            get {
                let raw = defaults.double(forKey: titlePrefix + "speed")
                return raw > 0 ? raw : nil
            }
            set {
                if let newValue, abs(newValue - 1.0) > 0.001 {
                    defaults.set(newValue, forKey: titlePrefix + "speed")
                } else {
                    defaults.removeObject(forKey: titlePrefix + "speed")
                }
            }
        }

        var audioLanguage: String? {
            get { defaults.string(forKey: titlePrefix + "audio") }
            set {
                if let newValue, !newValue.isEmpty { defaults.set(newValue, forKey: titlePrefix + "audio") }
                else { defaults.removeObject(forKey: titlePrefix + "audio") }
            }
        }

        /** The language whose sound comes from another copy (`BorrowedAudio`): `"name|code|region"`. */
        var borrowedAudio: String? {
            get { defaults.string(forKey: titlePrefix + "borrowed") }
            set {
                if let newValue, !newValue.isEmpty { defaults.set(newValue, forKey: titlePrefix + "borrowed") }
                else { defaults.removeObject(forKey: titlePrefix + "borrowed") }
            }
        }

        var subtitleChoice: String? {
            get { defaults.string(forKey: titlePrefix + "subs") }
            set {
                if let newValue, !newValue.isEmpty { defaults.set(newValue, forKey: titlePrefix + "subs") }
                else { defaults.removeObject(forKey: titlePrefix + "subs") }
            }
        }

        var subtitleSizeFactor: Double {
            get {
                let v = defaults.double(forKey: everywherePrefix + "subSize")
                return v > 0 ? v : 1.0
            }
            set { defaults.set(newValue, forKey: everywherePrefix + "subSize") }
        }

        /** Subtitles sync themselves, unless the viewer switched that off */
        var autoSync: Bool {
            get { defaults.object(forKey: everywherePrefix + "autoSync") as? Bool ?? true }
            set { defaults.set(newValue, forKey: everywherePrefix + "autoSync") }
        }

        var soundMode: SoundMode {
            get {
                guard let raw = defaults.string(forKey: everywherePrefix + "sound"),
                      let mode = SoundMode(rawValue: raw) else { return .normal }
                return mode
            }
            set { defaults.set(newValue.rawValue, forKey: everywherePrefix + "sound") }
        }

        var fitRaw: String? {
            get { defaults.string(forKey: everywherePrefix + "fit") }
            set {
                if let newValue { defaults.set(newValue, forKey: everywherePrefix + "fit") }
                else { defaults.removeObject(forKey: everywherePrefix + "fit") }
            }
        }

        var zoom: PictureZoom {
            get {
                guard let raw = defaults.string(forKey: everywherePrefix + "zoom"),
                      let z = PictureZoom(rawValue: raw) else { return .off }
                return z
            }
            set { defaults.set(newValue.rawValue, forKey: everywherePrefix + "zoom") }
        }

        /** Clears only per-viewer (`v:`) preferences on sign-out, preserving device-local gesture prefs. */
        static func clearViewerPrefs(defaults: UserDefaults = .standard) {
            let prefix = "\(suitePrefix)v:"
            for key in defaults.dictionaryRepresentation().keys where key.hasPrefix(prefix) {
                defaults.removeObject(forKey: key)
            }
        }

        static func gestureOn(_ key: String, defaults: UserDefaults = .standard) -> Bool {
            let fullKey = "\(suitePrefix)gesture.\(key)"
            if defaults.object(forKey: fullKey) != nil {
                return defaults.bool(forKey: fullKey)
            }
            return PlayerControlsModel.allGestures.first(where: { $0.key == key })?.defaultOn ?? false
        }

        static func setGesture(_ key: String, on: Bool, defaults: UserDefaults = .standard) {
            defaults.set(on, forKey: "\(suitePrefix)gesture.\(key)")
        }

        static func guideSeen(defaults: UserDefaults = .standard) -> Bool {
            defaults.bool(forKey: "\(suitePrefix)guide.seen")
        }

        static func markGuideSeen(defaults: UserDefaults = .standard) {
            defaults.set(true, forKey: "\(suitePrefix)guide.seen")
        }

        static func resetGuide(defaults: UserDefaults = .standard) {
            defaults.set(false, forKey: "\(suitePrefix)guide.seen")
        }
    }
}
