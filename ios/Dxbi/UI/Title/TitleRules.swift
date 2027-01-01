import Foundation
import Network

// The title page's rules, free of any view: when it says its addons can't be reached, what its sheets list, and its words.
// As on Android (VeraDetailAnswer, VeraHeroRules, VeraDetailWords, VeraStreamSort).

/**
 * Whether Stremio's answer is about the title that was asked for. It shows the first addon that answers, also one that
 * took another database's id for another title (TitleIdentitySpec.lean; Android: VeraTitleIdentity.kt)
 */
enum TitleIdentity {
    enum Core: Equatable { case right, wait, other }

    static func core(_ core: Details, own: Details?, ownSettled: Bool, id: String) -> Core {
        guard core.state == .ready, let shown = core.title?.id, !shown.isEmpty, shown != id, !isImdb(id) else { return .right }
        if let own, own.state == .ready { return same(numbers(core), numbers(own)) ? .right : .other }
        return ownSettled ? .right : .wait
    }

    /** What the page goes by: [core], nothing yet, or [own] with the streams Stremio has for it */
    static func shown(_ core: Details, own: Details?, ownSettled: Bool, id: String) -> Details {
        switch self.core(core, own: own, ownSettled: ownSettled, id: id) {
        case .right: return core
        case .wait:
            var d = core
            d.state = .loading
            d.title = nil
            (d.cast, d.directors, d.videos) = ([], [], [])
            (d.resumeVideoId, d.resumeMs, d.durationMs) = (nil, 0, 0)
            return d
        case .other:
            guard var d = own else { return core }
            (d.metaId, d.videoId) = (id, core.videoId)
            d.streamsKey = core.streamsKey
            return d
        }
    }

    /** Whether [own] may fill in what Stremio's page lacks: not when that one is for [id] itself and [own] is another title */
    static func fills(_ core: Details, own: Details, id: String) -> Bool {
        guard core.state == .ready, core.title?.id == id, !isImdb(id) else { return true }
        return own.title?.id == id || own.ids.contains(id) || same(numbers(core), numbers(own))
    }

    private static func isImdb(_ id: String) -> Bool { id.hasPrefix("tt") && Int(id.dropFirst(2)) != nil }

    /** One number in common, and no database where they differ */
    private static func same(_ a: [String: String], _ b: [String: String]) -> Bool {
        let both = a.keys.filter { b[$0] != nil }
        return !both.isEmpty && both.allSatisfy { a[$0] == b[$0] }
    }

    private static func numbers(_ d: Details) -> [String: String] {
        var out: [String: String] = [:]
        for id in [d.title?.id ?? ""] + d.ids {
            let parts = id.split(separator: ":").map(String.init)
            if isImdb(id) { out["imdb"] = out["imdb"] ?? id }
            else if parts.count == 2, bases.contains(parts[0]) { out[parts[0]] = out[parts[0]] ?? parts[1] }
        }
        // (a show whose episodes come from several entries has no one number there)
        var found: [String: Set<String>] = [:]
        for video in d.videos {
            let parts = video.id.split(separator: ":").map(String.init)
            if parts.count > 2, bases.contains(parts[0]) { found[parts[0], default: []].insert(parts[1]) }
        }
        for (base, all) in found where all.count == 1 && out[base] == nil { out[base] = all.first }
        return out
    }

    private static let bases: Set<String> = ["kitsu", "mal", "anilist", "anidb", "tmdb", "tvdb"]
}

/** When a title page shows "Couldn't reach your addons" (DetailAnswerSpec.lean), and what it holds a place for */
enum DetailAnswerRules {
    static let waitSeconds: Double = 8.0
    static let refetchSettleSeconds: Double = 0.8
    static let ratingsWaitSeconds: Double = 0.8

    enum Src: Equatable { case asking, ready, failed }

    static func src(_ load: Load?) -> Src {
        switch load {
        case .ready: .ready
        case .failed: .failed
        default: .asking
        }
    }

    /** True when neither source is ready, and either both failed or one failed after the wait elapsed */
    static func shows(core: Src, own: Src, waited: Bool) -> Bool {
        !(core == .ready || own == .ready)
            && ((core == .failed && own == .failed) || (waited && (core == .failed || own == .failed)))
    }

    /** After Try again, hold the failure layout until either source is ready, both freshly failed, or wait elapsed */
    static func retryHolds(core: Src, own: Src, fresh: Bool, waited: Bool) -> Bool {
        !(core == .ready || own == .ready) && !waited && !(fresh && core == .failed && own == .failed)
    }

    static func failLayout(core: Src, own: Src, retrying: Bool, fresh: Bool, waited: Bool) -> Bool {
        shows(core: core, own: own, waited: waited) || (retrying && retryHolds(core: core, own: own, fresh: fresh, waited: waited))
    }

    static func ratingsRevealed(aboutAnswered: Bool, scoresAnswered: Bool, timedOut: Bool) -> Bool {
        (aboutAnswered && scoresAnswered) || timedOut
    }

    /** A series page's Cast & Crew waits while seasons are still loading so Cast doesn't jump below Seasons */
    static func seriesCastWaits(isSeries: Bool, details: Details?) -> Bool {
        isSeries && (details == nil || details?.state == .loading) && (details?.seasons.isEmpty ?? true)
    }

    /**
     * Whether the top of the page opens tall, for a picture with no words on it; short, it's the backdrop. Kept while the page
     * is open (VeraHeroRules.veraHeroPortrait). [asks]: there's someone to ask for such a picture
     */
    static func tallHero(asks: Bool, titleWide: Bool, background: String?, about: TitleAbout?) -> Bool {
        if titleWide || !asks { return false }
        return about.map { !$0.heroPosters.isEmpty || background == nil } ?? true
    }
}

/**
 * The title pages on screen, and whose details Stremio was last asked for. It holds one title at a time, so a page that's back
 * after another one asks for its own again: only once it's alone there, or a swipe back that's let go halfway would leave
 * the page on top without its answer.
 */
struct TitlePages: Equatable {
    private var on: [UUID] = []
    private(set) var asked: String?

    mutating func appear(_ page: UUID) { if !on.contains(page) { on.append(page) } }
    mutating func leave(_ page: UUID) { on.removeAll { $0 == page } }
    mutating func ask(_ title: String) { asked = title }
    func mustAsk(_ page: UUID, _ title: String) -> Bool { on == [page] && asked != title }
}

/**
 * What a title's page holds on to while another title is open over it: each answer for the page (viewer and title) it was given
 * for, and never used on another. A kids profile, or nobody yet said to be watching, keeps nothing once the page is left: what
 * they may open can have changed since, so it stays closed until this visit's own answer (rememberVeraSeen in VeraTitlePage.kt)
 */
struct TitleMemory {
    private struct Kept<Value> {
        var page: String
        var value: Value
    }

    private var whole: Kept<Details>?
    private var said: Kept<TitleAccess>?
    /** The episode they were on. It opens nothing by itself, so it's kept for everyone */
    private var video: Kept<String>?

    /** Stremio's whole answer for the page. [kids]: nil while it isn't known who's watching */
    mutating func saw(_ details: Details, page: String, kids: Bool?) {
        video = details.videoId.map { Kept(page: page, value: $0) }
        whole = kids == false ? Kept(page: page, value: details) : nil
    }

    /** What `phone.veraTitle` said on this visit; nil: nothing */
    mutating func heard(_ access: TitleAccess?, page: String) { said = access.map { Kept(page: page, value: $0) } }

    mutating func change(page: String, _ change: (inout TitleAccess) -> Void) {
        guard var now = said, now.page == page else { return }
        change(&now.value)
        said = now
    }

    mutating func left(kids: Bool?) {
        guard kids != false else { return }
        whole = nil
        said = nil
    }

    func details(page: String) -> Details? { whole?.page == page ? whole?.value : nil }
    func access(page: String) -> TitleAccess? { said?.page == page ? said?.value : nil }
    func videoId(page: String) -> String? { video?.page == page ? video?.value : nil }

    /** Whether a page nothing was said about yet stays closed: on a kids profile, and before it's known who's watching */
    static func closed(kids: Bool?, cacheViewer: String?) -> Bool { kids ?? (cacheViewer?.hasSuffix(":0") != true) }
}

/** The top's picture (VeraHeroRules.kt) */
enum TitleHeroRules {
    /** Whether a TMDB poster has words on it (its title, mostly), as About says; nil: not known */
    static func worded(_ poster: URL?, about: TitleAbout?) -> Bool? {
        guard let poster, let file = poster.absoluteString.wholeMatch(of: #/https://image\.tmdb\.org/t/p/[a-z0-9]+/([A-Za-z0-9_.\-]+)/#)?.output.1 else { return nil }
        return about?.wordedPosters[String(file)]
    }

    /** A score's mark at the size there's room for: as tall as the words, and no wider than 40 */
    static func markSize(_ picture: CGSize) -> CGSize {
        guard picture.width > 0, picture.height > 0 else { return .zero }
        let scale = min(40 / picture.width, 16 / picture.height)
        return CGSize(width: picture.width * scale, height: picture.height * scale)
    }
}

/** What the title page's More lists (MoreSheetRows in VeraDetailAnswer.kt). `trailer` and `otherApp` are the iPhone's own */
enum MoreRow: Equatable {
    case watched, rating, category, reviews, trailer, otherApp, allowKids, infoCredits, share, hide
}

enum MoreSheetRules {
    static func rows(rating: Bool = false, canCategorise: Bool, trailer: Bool = false, otherApp: Bool = false, canAllow: Bool, canHide: Bool) -> [MoreRow] {
        var out: [MoreRow] = [.watched]
        if rating { out.append(.rating) }
        if canCategorise { out.append(.category) }
        out.append(.reviews)
        if trailer { out.append(.trailer) }
        if otherApp { out.append(.otherApp) }
        if canAllow { out.append(.allowKids) }
        out.append(.infoCredits)
        out.append(.share)
        if canHide { out.append(.hide) }
        return out
    }

    static func group(_ row: MoreRow) -> Int {
        switch row {
        case .watched, .rating: 0
        case .category, .reviews, .trailer, .otherApp, .allowKids, .infoCredits, .share: 1
        case .hide: 2
        }
    }

    static func dividerBefore(_ rows: [MoreRow], at index: Int) -> Bool {
        index > 0 && group(rows[index]) != group(rows[index - 1])
    }

    static func watchedLabel(_ watched: Bool) -> String {
        watched ? "Mark as not watched" : "Mark as watched"
    }

    static func meta(type: String, year: String?, runtime: String?) -> String {
        let kind: String? = switch type {
        case "movie": "Film"
        case "series": "Series"
        default: nil
        }
        return [
            kind,
            year?.isEmpty == false ? year : nil,
            runtime.flatMap { $0.isEmpty ? nil : TitleWords.shortRuntime($0) },
        ].compactMap { $0 }.joined(separator: " · ")
    }
}

enum TitleOpening {
    /**
     * The episode a page was opened at, for Play too (`veraOpenEpisode` in VeraNav.kt), and only one the show has. It goes before
     * where they left off in the show: it was this season they tapped
     */
    static func episode(_ ref: TitleRef, in videos: [Video]) -> Video? {
        guard let id = ref.videoId else { return nil }
        return videos.first { $0.id == id }
    }

    /** Where they left off in a season that has a series of its own: Continue Watching says it, or else their Library */
    static func savedEpisode(of id: String, watching: [Continue], library: [LibraryItem]?) -> String? {
        watching.first { $0.title.id == id }?.videoId ?? library?.first { $0.id == id }?.savedVideoId
    }
}

/** The page's words (ShortRuntime.kt, VeraDetailWords.kt, VeraLibraryCategoryRules.kt) */
enum TitleWords {
    static let categoryNameMax = 40

    /** "107 min" or "2h 28min" → "1h 47m" / "2h 28m" */
    static func shortRuntime(_ runtime: String) -> String {
        let trimmed = runtime.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        if trimmed.contains("h") {
            return trimmed
                .replacingOccurrences(of: "min", with: "m")
                .replacingOccurrences(of: "  ", with: " ")
                .trimmingCharacters(in: .whitespaces)
        }
        guard let range = trimmed.range(of: #"\d+"#, options: .regularExpression),
              let mins = Int(trimmed[range]) else { return trimmed }
        if mins < 60 { return "\(mins)m" }
        let h = mins / 60
        let m = mins % 60
        return m > 0 ? "\(h)h \(m)m" : "\(h)h"
    }

    /** "2025-07-11T00:00:00Z" → "11 Jul 2025" */
    static func airDate(_ released: String?) -> String? {
        guard let released, released.count >= 10 else { return nil }
        let iso = String(released.prefix(10))
        if let date = isoDateParser.date(from: iso) {
            return displayDateFormatter.string(from: date)
        }
        return released.count >= 4 ? String(released.prefix(4)) : nil
    }

    /** Whether a film came out for home less than half a year ago, or still will: after that it's no news */
    static func recent(_ released: String, now: Date = Date()) -> Bool {
        guard let date = isoDateParser.date(from: String(released.prefix(10))) else { return false }
        return now.timeIntervalSince(date) <= 180 * 86_400
    }

    private static let isoDateParser: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(secondsFromGMT: 0)
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    private static let displayDateFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale.current
        f.timeZone = TimeZone(secondsFromGMT: 0)
        f.dateFormat = "d MMM yyyy"
        return f
    }()

    static func seasonName(_ season: Int?) -> String {
        guard let season else { return "Episodes" }
        return season == 0 ? "Specials" : "Season \(season)"
    }

    static func seasonsHeading(_ seasons: [Int]) -> String {
        let regular = seasons.filter { $0 > 0 }.count
        let specials = seasons.contains(0)
        if regular > 0 && specials { return "\(regular) Season\(regular == 1 ? "" : "s") + Specials" }
        if regular > 0 { return "\(regular) Season\(regular == 1 ? "" : "s")" }
        if specials { return "Specials" }
        return "Episodes"
    }

    /** "Ada Moreau" is "AM" */
    static func initials(_ name: String) -> String {
        let words = name.split(separator: " ")
        return [words.first, words.count > 1 ? words.last : nil].compactMap { $0?.first.map(String.init) }.joined().uppercased()
    }

    /** "S1 E2 · Title", without the numbers it doesn't have */
    static func episodeLine(_ v: Video) -> String {
        let code = [v.season.map { "S\($0)" }, v.episode.map { "E\($0)" }].compactMap { $0 }.joined(separator: " ")
        if code.isEmpty { return v.title }
        if v.title.isEmpty { return code }
        return "\(code) · \(v.title)"
    }

    /** Remaining time text ("32m left", "1h 12m left") */
    static func remainingText(resumeMs: Double, durationMs: Double) -> String? {
        guard durationMs > 0, resumeMs > 0 else { return nil }
        let mins = max(1, Int((durationMs - resumeMs) / 60_000))
        return mins >= 60 ? "\(mins / 60)h \(mins % 60)m left" : "\(mins)m left"
    }

    /** Play's words. With the thumbs beside it there's no room for what's left (VeraDetailActions.kt) */
    static func playWords(_ label: String, thumbs: Bool, resuming: Bool) -> String {
        thumbs && resuming ? label.components(separatedBy: " · ").first ?? label : label
    }

    /** Minutes left estimate for an episode using progress fraction and series average runtime */
    static func episodeRemainingText(video: Video, details: Details?, runtime: String?) -> String? {
        if video.id == details?.resumeVideoId, let d = details, d.durationMs > 0, d.resumeMs > 0 {
            return "\(max(1, Int((d.durationMs - d.resumeMs) / 60_000)))m left"
        }
        guard let progress = video.progress, progress > 0,
              let runtime, let range = runtime.range(of: #"\d+"#, options: .regularExpression),
              let total = Int(runtime[range]), total > 0 else { return nil }
        return "\(max(1, Int(Double(total) * (1 - progress))))m left"
    }

    static func canCategorise(_ title: Title, viewerId: String?) -> Bool {
        !title.id.isEmpty && viewerId != nil && (title.type == "movie" || title.type == "series")
    }

    static func categoryNameProblem(_ name: String, existing: [LibraryCategory], renaming: String? = nil) -> String? {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return "Give it a name." }
        if trimmed.count > categoryNameMax { return "Use \(categoryNameMax) characters or fewer." }
        if trimmed.caseInsensitiveCompare("Default") == .orderedSame { return "Default is the tab for titles in no category." }
        if existing.contains(where: { $0.id != renaming && $0.name.caseInsensitiveCompare(trimmed) == .orderedSame }) {
            return "You already have “\(trimmed)”."
        }
        return nil
    }

    static func newCategoryId() -> String {
        let stamp = String(Int64(Date().timeIntervalSince1970 * 1000), radix: 36)
        let rand = Int.random(in: 100...999)
        return "c\(stamp)\(rand)"
    }

    static func categoryPickWords(titleName: String, names: [String], joinedList: Bool) -> String {
        switch names.count {
        case 0: return "\(titleName) taken out of every category"
        case 1: return joinedList ? "\(titleName) added to My List and \(names[0])" : "\(titleName) added to \(names[0])"
        default: return joinedList ? "\(titleName) added to My List and \(names.count) categories" : "\(titleName) added to \(names.count) categories"
        }
    }

    /** True if an episode has no real name yet ("", "Episode 12", "Ep. 3") */
    static func episodeUnnamed(_ v: Video) -> Bool {
        let trimmed = v.title.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return true }
        return trimmed.wholeMatch(of: #/(?i)(episode|ep\.?)\s*\d+/#) != nil
    }

    /** [videos] with the names and pictures found for the ones without ([found], by id). What's watched stays as it is now */
    static func filled(_ videos: [Video], with found: [String: Video]) -> [Video] {
        guard !found.isEmpty else { return videos }
        return videos.map { video in
            guard let new = found[video.id] else { return video }
            var video = video
            if episodeUnnamed(video), !new.title.isEmpty { video.title = new.title }
            if video.thumbnail == nil { video.thumbnail = new.thumbnail }
            return video
        }
    }

    /**
     * A season pack's files in the order and the seasons they belong to ([files], AddonFiles.kt). One that isn't in there stays,
     * at the end, and what has no season is in the first
     */
    static func packed(_ videos: [Video], as files: [PackFile]) -> [Video] {
        var left = Dictionary(videos.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var out: [Video] = files.compactMap { file in
            guard var video = left.removeValue(forKey: file.id) else { return nil }
            video.season = file.season ?? 1
            video.episode = file.episode
            return video
        }
        for video in videos {
            guard var video = left.removeValue(forKey: video.id) else { continue }
            video.season = video.season ?? 1
            out.append(video)
        }
        return out
    }

    /** Merge loaded details with preview so the title never flashes back to empty fields */
    static func mergeTitle(loaded: Title?, preview: Title) -> Title {
        guard var t = loaded else { return preview }
        if t.name.isEmpty { t.name = preview.name }
        if t.logo == nil { t.logo = preview.logo }
        if t.poster == nil { t.poster = preview.poster }
        if t.background == nil { t.background = preview.background }
        if t.year == nil { t.year = preview.year }
        if t.runtime == nil { t.runtime = preview.runtime }
        if t.imdb == nil { t.imdb = preview.imdb }
        if t.genres.isEmpty { t.genres = preview.genres }
        if t.description == nil { t.description = preview.description }
        return t
    }
}

/**
 * A Play that waits for its stream. It ends as a whole, so nothing of one Play (from the beginning, or where they left off)
 * is left for a stream picked later (DetailScreen.kt, VeraDetailPlayback.kt)
 */
struct PlayWait: Equatable {
    /** The video Play was pressed for; nil: nothing waits */
    var target: String?
    /** Restart: from the beginning */
    var fromStart = false
    /** Where they left off: last time's stream comes first */
    var resuming = false
    /** It took long enough: the best stream there is will do, also one that comes only now */
    var late = false

    /** How long all the addons are waited for */
    static let lateSeconds: Double = 4

    /** It plays, or was called off. What it was, for the stream that plays */
    @discardableResult
    mutating func end() -> PlayWait {
        let was = self
        self = PlayWait()
        return was
    }

    /** Just press Play: last time's stream plays at once, another one when every addon has answered or it took too long */
    func sure(sameAsLastTime: Bool, settled: Bool) -> Bool {
        target != nil && (sameAsLastTime || settled || late)
    }
}

/** What the page's list of streams was read for. One for a Restart is another list than one for going on (DetailScreen.kt, choicesFromStart) */
struct StreamsRead: Equatable {
    /** The streams there were (`Details.streamsKey`); empty: nothing was read */
    var key = ""
    var fromStart = false

    /** Nothing to ask again: the same streams, nothing waits, and it wasn't read for a Restart that was called off since */
    func stands(key: String, for pressed: PlayWait) -> Bool {
        self.key == key && pressed.target == nil && fits(pressed)
    }

    /** Whether its pick is the one this Play is for */
    func fits(_ pressed: PlayWait) -> Bool { fromStart == pressed.fromStart }
}

/** One line of a list whose own ids can come twice: SwiftUI leaves lines out, or draws the wrong one, when two are the same */
struct TitleLine<Value>: Identifiable {
    var id: String
    var value: Value
}

extension TitleWords {
    /** The first with an id keeps it, so a line stays itself as others come and go (veraUniqueKeys) */
    static func lines<Item: Identifiable>(_ items: [Item]) -> [TitleLine<Item>] where Item.ID == String {
        var taken: Set<String> = []
        return items.map { item in
            var key = item.id
            var number = 1
            while !taken.insert(key).inserted {
                key = item.id + "\u{0}#" + String(number)
                number += 1
            }
            return TitleLine(id: key, value: item)
        }
    }
}

/** The stream list's order and filters while the shared engine isn't there to give them (VeraStreamSort.kt) */
enum StreamListRules {
    static func sort(
        _ streams: [StreamOption],
        by order: StreamOrder,
        quality: String? = nil,
        provider: String? = nil,
        instantOnly: Bool = false
    ) -> [StreamOption] {
        let kept = streams.filter {
            (quality == nil || $0.quality == quality)
                && (provider == nil || $0.provider == provider)
                && (!instantOnly || $0.instant)
        }
        switch order {
        case .match:
            if kept.contains(where: { $0.veraRank != 0 }) {
                return kept.sorted { a, b in
                    if a.veraRank != b.veraRank { return a.veraRank > b.veraRank }
                    return a.index < b.index
                }
            }
            let byBest = kept.sorted(by: StreamOption.best)
            let preferred = byBest.filter(\.veraPrefer)
            if !preferred.isEmpty && (preferred.contains(where: \.instant) || !byBest.contains(where: \.instant)) {
                return preferred + byBest.filter { !$0.veraPrefer }
            }
            return byBest
        case .best:
            return kept.sorted(by: StreamOption.best)
        case .seeds:
            return kept.sorted { $0.seeds > $1.seeds }
        case .largest:
            return kept.sorted { $0.size > $1.size }
        case .smallest:
            return kept.sorted { ($0.size > 0 ? $0.size : .infinity) < ($1.size > 0 ? $1.size : .infinity) }
        case .addon:
            return kept
        }
    }

    static func qualities(_ streams: [StreamOption]) -> [String] {
        var resByQuality: [String: Int] = [:]
        for s in streams where resByQuality[s.quality] == nil { resByQuality[s.quality] = s.res }
        return resByQuality.keys.sorted { (resByQuality[$0] ?? 0) > (resByQuality[$1] ?? 0) }
    }

    static func providers(_ streams: [StreamOption]) -> [String] {
        var seen = Set<String>()
        var out: [String] = []
        for s in streams where !s.provider.isEmpty && seen.insert(s.provider).inserted { out.append(s.provider) }
        return out
    }

    static func facts(_ s: StreamOption) -> [String] {
        let langs = s.langs.filter { !$0.hasPrefix("Not listed") }.joined(separator: ", ")
        return [
            s.sizeText,
            s.seeds >= 0 ? "\(s.seeds) seeds" : nil,
            langs.isEmpty ? nil : langs,
            (!s.addon.isEmpty && s.addon != s.provider) ? s.addon : nil,
        ].compactMap { $0 }.filter { !$0.isEmpty }
    }

    /** Whether a stream has a usable file name that "Wrong video" can hide */
    static func canHideFile(_ s: StreamOption) -> Bool {
        let trimmed = s.filename.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.count >= 4 && !trimmed.contains("\n") && !trimmed.contains("\r")
    }
}

/** Says when the phone is online again, so a page that couldn't reach its addons tries by itself */
@MainActor
final class TitleNetworkWatcher {
    private let monitor = NWPathMonitor()
    private var wasOffline = false

    func start(online: @escaping @MainActor () -> Void) {
        monitor.pathUpdateHandler = { [weak self] path in
            let isOnline = path.status == .satisfied
            Task { @MainActor in
                guard let self else { return }
                if isOnline && self.wasOffline { online() }
                self.wasOffline = !isOnline
            }
        }
        monitor.start(queue: .global(qos: .utility))
    }

    func stop() { monitor.cancel() }
}
