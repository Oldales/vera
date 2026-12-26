import CoreGraphics
import Foundation
import Observation
import SwiftUI

// MARK: - Billboard turn rules (mirrors VeraBillboardPick.kt and vera/proofs/BillboardTurnSpec.lean)

enum HomeBillboardRules {
    /** How the Pause/Play control and VoiceOver left rotation (WCAG 2.2.2) */
    enum Rotation: Equatable { case auto, paused, playing }

    struct Pick: Equatable {
        var shown: Title
        /** Index in slides, or -1 when the title was dropped from the list and stays until the next turn */
        var at: Int
    }

    struct ToggleResult: Equatable {
        var paused: Bool
        var intervalZero: Bool
        var sessionResume: Bool
        var showSessionResumeNotice: Bool
        var choice: Rotation { paused ? .paused : .playing }
    }

    static func key(_ title: Title) -> String { "\(title.type):\(title.id)" }

    /** First slide not already in Continue Watching, or 0 when none match */
    static func freshStart(slides: [Title], continueIds: Set<String>) -> Int {
        guard !slides.isEmpty, !continueIds.isEmpty else { return 0 }
        return slides.firstIndex { !continueIds.contains($0.id) } ?? 0
    }

    /** Keeps the shown title across list replacements; a dropped title stays until the next turn unless excluded by current rules */
    static func pick(
        slides: [Title],
        shownKey: String?,
        anchor: Int,
        seen: [String: Title],
        isAllowed: (Title) -> Bool = { _ in true }
    ) -> Pick {
        precondition(!slides.isEmpty)
        if let shownKey, let at = slides.firstIndex(where: { key($0) == shownKey }) {
            return Pick(shown: slides[at], at: at)
        }
        if let shownKey, let kept = seen[shownKey], isAllowed(kept) {
            return Pick(shown: kept, at: -1)
        }
        let i = mod(anchor, slides.count)
        return Pick(shown: slides[i], at: i)
    }

    /** Next or previous index; a dropped slide sat just before `anchor` */
    static func step(size: Int, at: Int, anchor: Int, step: Int) -> Int {
        precondition(size > 0)
        if at >= 0 { return mod(at + step, size) }
        return step > 0 ? mod(anchor + step - 1, size) : mod(anchor + step, size)
    }

    /** Horizontal swipe outcome: 1 next, -1 previous, 0 snap back */
    static func swipeStep(dx: CGFloat, vx: CGFloat, swipe: CGFloat, flick: CGFloat) -> Int {
        guard dx != 0 else { return 0 }
        let step = dx < 0 ? 1 : -1
        let along = -vx * CGFloat(step)
        if along <= -flick { return 0 }
        if abs(dx) >= swipe || along >= flick { return step }
        return 0
    }

    static func canRotate(
        paused: Bool,
        covered: Bool,
        calm: Bool,
        scrolling: Bool,
        showingFraction: CGFloat,
        slideCount: Int,
        intervalSeconds: Int
    ) -> Bool {
        !paused && !covered && !calm && !scrolling && showingFraction >= 0.5 && slideCount > 1 && intervalSeconds > 0
    }

    static func effectiveInterval(
        rawSeconds: Int,
        sessionResume: Bool,
        lastPositiveSeconds: Int,
        fallbackSeconds: Int = 9
    ) -> Int {
        if rawSeconds > 0 { return rawSeconds }
        if sessionResume { return lastPositiveSeconds > 0 ? lastPositiveSeconds : fallbackSeconds }
        return 0
    }

    /** Seconds to wait before auto-turning; nil means no timer at all (BillboardTurnSpec.lean) */
    static func turnWait(
        turns: Bool,
        slideCount: Int,
        rawSeconds: Int,
        sessionResume: Bool,
        lastPositiveSeconds: Int
    ) -> Int? {
        let wait = effectiveInterval(rawSeconds: rawSeconds, sessionResume: sessionResume, lastPositiveSeconds: lastPositiveSeconds)
        return (turns && slideCount > 1 && wait > 0) ? wait : nil
    }

    static func toggleTransition(currentlyStill: Bool, liveSeconds: Int) -> ToggleResult {
        if currentlyStill {
            let zero = liveSeconds <= 0
            return ToggleResult(paused: false, intervalZero: zero, sessionResume: zero, showSessionResumeNotice: zero)
        }
        return ToggleResult(paused: true, intervalZero: liveSeconds <= 0, sessionResume: false, showSessionResumeNotice: false)
    }

    static func heldStill(choice: Rotation, touchExploration: Bool) -> Bool {
        choice == .paused || (choice == .auto && touchExploration)
    }

    static func turns(choice: Rotation, touchExploration: Bool, focused: Bool, covered: Bool, calm: Bool) -> Bool {
        !focused && !covered && !calm && !heldStill(choice: choice, touchExploration: touchExploration)
    }

    static func isStill(heldStill: Bool, intervalZero: Bool, sessionResume: Bool) -> Bool {
        heldStill || (intervalZero && !sessionResume)
    }

    /** 1-based page number ("2 / 5"), or nil for a single slide or a dropped slide */
    static func page(at: Int, size: Int) -> Int? {
        guard size > 1, at >= 0, at < size else { return nil }
        return at + 1
    }

    /** Upright card height trim (up to 15%) so Continue Watching clears the bottom bar on first view */
    static let uprightRatio: CGFloat = 0.77
    static let mostCut: CGFloat = 0.15

    static func cutFor(natural: CGFloat, top: CGFloat, gap: CGFloat, reach: CGFloat, barTop: CGFloat, clear: CGFloat) -> CGFloat {
        guard reach > 0, barTop > 0 else { return 0 }
        let end = top + natural + gap + reach
        return min(max(end - (barTop - clear), 0), natural * mostCut)
    }

    /**
     * Fraction of the billboard visible inside `[visibleTop, visibleBottom]` in `homeScroll` coordinates.
     * Returns 1 when `span` has not been measured yet so a freshly opened Home starts eligible to turn.
     */
    static func visibleFraction(span: HomeRowSpan?, visibleTop: CGFloat, visibleBottom: CGFloat) -> CGFloat {
        guard let span else { return 1 }
        let height = CGFloat(span.maxY - span.minY)
        guard height > 0 else { return 0 }
        let top = max(CGFloat(span.minY), visibleTop)
        let bottom = min(CGFloat(span.maxY), visibleBottom)
        let visible = max(0, bottom - top)
        return min(max(visible / height, 0), 1)
    }

    static func isEnoughVisible(span: HomeRowSpan?, visibleTop: CGFloat, visibleBottom: CGFloat) -> Bool {
        visibleFraction(span: span, visibleTop: visibleTop, visibleBottom: visibleBottom) >= 0.5
    }

    private static func mod(_ value: Int, _ modulus: Int) -> Int {
        let r = value % modulus
        return r >= 0 ? r : r + modulus
    }
}

// MARK: - Home failure state (mirrors VeraHomeFailure.kt and vera/proofs/HomeFailureSpec.lean)

enum HomeFailure {
    static let waitMs: Int64 = 15_000

    struct State: Equatable {
        var armed: Bool
        var sinceMs: Int64
    }

    static func nowMs() -> Int64 { Int64(ProcessInfo.processInfo.systemUptime * 1000) }

    static func start(nowMs: Int64) -> State { State(armed: true, sinceMs: nowMs) }

    static func observe(_ state: State, allFailed: Bool) -> State {
        allFailed ? state : State(armed: true, sinceMs: state.sinceMs)
    }

    static func retry(nowMs: Int64) -> State { State(armed: false, sinceMs: nowMs) }

    static func shows(_ state: State, nowMs: Int64, allFailed: Bool, anyLoaded: Bool) -> Bool {
        !anyLoaded && (state.sinceMs + waitMs <= nowMs || (state.armed && allFailed))
    }
}

// MARK: - Viewer limits & title filtering (mirrors VeraHomeLimits.kt and HomeQuietSpec.lean)

struct HomeRulesSnapshot: Equatable {
    var viewerId: String
    var kidsAge: Int
    var unlocked: Bool
    var hidden: Set<String>
    var allowed: Set<String>
    var adultContent: Bool

    init(
        viewerId: String = "",
        kidsAge: Int = 0,
        unlocked: Bool = false,
        hidden: Set<String> = [],
        allowed: Set<String> = [],
        adultContent: Bool = false
    ) {
        self.viewerId = viewerId
        self.kidsAge = kidsAge
        self.unlocked = unlocked
        self.hidden = hidden
        self.allowed = allowed
        self.adultContent = adultContent
    }

    init(_ o: JSON) {
        viewerId = o.string("viewerId")
        kidsAge = o.int("kidsAge")
        unlocked = o.bool("unlocked")
        hidden = Set(o.strings("hidden"))
        allowed = Set(o.strings("allowed"))
        adultContent = o.bool("adultContent")
    }
}

final class HomeLimits {
    static let kids = "kids"
    static let adult = "18+"
    static let grown = "grown"

    private var of: (who: String, limits: String)?

    static func of(kids: Bool, rules: HomeRulesSnapshot?) -> String? {
        if kids || (rules?.kidsAge ?? 0) > 0 { return Self.kids }
        guard let rules else { return nil }
        return rules.adultContent ? Self.adult : Self.grown
    }

    func now(who: String) -> String? {
        guard let of, of.who == who else { return nil }
        return of.limits
    }

    func holds(who: String, asked: String?) -> Bool { now(who: who) == asked }

    func take(who: String, limits: String) -> Bool {
        if of == nil { of = (who, limits) }
        return of?.who == who && of?.limits == limits
    }

    func seen(who: String, limits: String) -> Bool {
        let was = of
        of = (who, limits)
        return was != nil && was?.who == who && was?.limits != limits
    }

    func clear() { of = nil }
}

enum HomeTitleFilter {
    private static let adultGenres: Set<String> = ["adult", "hentai", "porn", "xxx"]
    private static let adultCerts: Set<String> = ["xxx", "rx"]

    static func key(_ title: Title) -> String { "\(title.type):\(title.id)" }

    static func isAdultMarked(_ title: Title) -> Bool {
        title.genres.contains { adultGenres.contains($0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()) }
    }

    /** Matches vera/phone/controls-bridge.js adultRow(x) on raw JSON (before Title drops adult/behaviorHints/certification) */
    static func isAdultJSON(_ o: JSON) -> Bool {
        if o.bool("adult") || o.bool("isAdult") { return true }
        if o.object("behaviorHints")?.bool("adult") == true { return true }
        let genres = o.strings("genres") + o.strings("genre")
        if genres.contains(where: { adultGenres.contains($0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()) }) { return true }
        for field in ["certification", "rated"] {
            if let cert = o.text(field)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), adultCerts.contains(cert) {
                return true
            }
        }
        return false
    }

    static func collectAdultIds(from items: [JSON], defaultType: String? = nil) -> Set<String> {
        var out: Set<String> = []
        for o in items where isAdultJSON(o) {
            let id = o.string("id")
            let type = o.text("type") ?? defaultType ?? ""
            if !id.isEmpty, !type.isEmpty { out.insert("\(type):\(id)") }
        }
        return out
    }

    static func collectAdultIds(fromBoard board: JSON?) -> Set<String> {
        guard let board else { return [] }
        var out: Set<String> = []
        for row in board.objects("catalogs") {
            let rowType = row.text("type")
            out.formUnion(collectAdultIds(from: row.objects("items"), defaultType: rowType))
        }
        return out
    }

    static func isEligible(
        _ title: Title,
        rules: HomeRulesSnapshot?,
        gone: Set<String> = [],
        allowedIds: Set<String>? = nil,
        adultMarkedIds: Set<String> = [],
        kids: Bool = false,
        requireAllowed: Bool = false
    ) -> Bool {
        if requireAllowed && allowedIds == nil { return false }
        let allowAdult = !kids && (rules?.kidsAge ?? 0) <= 0 && (rules?.adultContent == true)
        let hidden = rules?.hidden ?? []
        let k = key(title)
        if gone.contains(k) || hidden.contains(k) { return false }
        if !allowAdult && (isAdultMarked(title) || adultMarkedIds.contains(k)) { return false }
        if let allowedIds, !allowedIds.contains(k) { return false }
        return true
    }

    /** Enforces hidden titles, 18+ opt-in, adult JSON markers, and shared-engine Kids/age verdicts on every read (saved copies too) */
    static func filter(
        _ titles: [Title],
        rules: HomeRulesSnapshot?,
        gone: Set<String> = [],
        allowedIds: Set<String>? = nil,
        adultMarkedIds: Set<String> = [],
        kids: Bool = false,
        requireAllowed: Bool = false
    ) -> [Title] {
        titles.filter {
            isEligible($0, rules: rules, gone: gone, allowedIds: allowedIds, adultMarkedIds: adultMarkedIds, kids: kids, requireAllowed: requireAllowed)
        }
    }

    static func filterAiring(
        _ items: [Airing],
        rules: HomeRulesSnapshot?,
        gone: Set<String> = [],
        allowedIds: Set<String>? = nil,
        adultMarkedIds: Set<String> = [],
        kids: Bool = false,
        requireAllowed: Bool = false
    ) -> [Airing] {
        items.filter { item in
            let title = Title(id: item.id, type: "series", name: item.name)
            return isEligible(title, rules: rules, gone: gone, allowedIds: allowedIds, adultMarkedIds: adultMarkedIds, kids: kids, requireAllowed: requireAllowed)
        }
    }
}

// MARK: - Unified Home rows & ordering (mirrors VeraHomeRows.kt)

struct HomeMoodRow: Identifiable, Hashable {
    var id: String
    var name: String
    var line: String
    var light: String
    var filterType: String
    var filterRaw: String
    var items: [Title]

    init(id: String, name: String, line: String = "", light: String = "", filterType: String = "all", filterRaw: String = "{}", items: [Title]) {
        self.id = id
        self.name = name
        self.line = line
        self.light = light
        self.filterType = filterType
        self.filterRaw = filterRaw
        self.items = items
    }

    init?(_ o: JSON) {
        let id = o.string("id")
        let items = o.objects("items").map(Title.init)
        guard !id.isEmpty, !items.isEmpty else { return nil }
        let filter = o.object("filter") ?? [:]
        self.id = id
        self.name = o.string("name")
        self.line = o.string("line")
        self.light = o.string("light")
        self.filterType = filter.text("type") ?? "all"
        self.filterRaw = Json.encode(filter)
        self.items = items
    }

    var filterJSON: JSON { (Json.decode(filterRaw) as? JSON) ?? [:] }
}

/** See all of a pinned Mood's row: the mood as a list for Search's grid, in the type Home shows (Android's `veraMoodGrid`) */
enum HomeMoodGrid {
    static func target(_ mood: HomeMoodRow, kind: String?) -> SearchLane.GridTarget {
        var fields = mood.filterJSON
        if fields["preset"] == nil { fields["preset"] = mood.name }
        fields["type"] = kind ?? mood.filterType
        return SearchLane.GridTarget(title: mood.name, line: mood.line, dot: veraHex(mood.light).map { Color(hex: $0) }, grid: BrowseGrid(fields))
    }
}

enum HomeRowEntry: Identifiable {
    static let forYouMovieKey = "vera:forYou:movie"
    static let forYouSeriesKey = "vera:forYou:series"
    static let newForYouKey = "vera:newForYou"
    static func moodRowKey(_ id: String) -> String { "vera:mood:\(id)" }

    case forYouMovie([Title])
    case forYouSeries([Title])
    case newForYou(name: String, items: [Title])
    case moodShelf(HomeMoodRow, [Title])
    case catalog(Row)

    var layoutKey: String {
        switch self {
        case .forYouMovie: Self.forYouMovieKey
        case .forYouSeries: Self.forYouSeriesKey
        case .newForYou: Self.newForYouKey
        case .moodShelf(let row, _): Self.moodRowKey(row.id)
        case .catalog(let row): row.key
        }
    }

    var itemKey: String {
        switch self {
        case .forYouMovie: "foryou:movie"
        case .forYouSeries: "foryou:series"
        case .newForYou: "verafresh"
        case .moodShelf(let row, _): "veramood:\(row.id)"
        case .catalog(let row): "row:\(row.key):\(row.index)"
        }
    }

    var id: String { itemKey }

    var titles: [Title] {
        switch self {
        case .forYouMovie(let items), .forYouSeries(let items), .newForYou(_, let items), .moodShelf(_, let items): items
        case .catalog(let row): row.items
        }
    }

    var isFilled: Bool {
        switch self {
        case .catalog(let row): row.state == .ready
        default: true
        }
    }
}

enum HomeRowOrder {
    static func arrange<T>(
        _ items: [T],
        layout: HomeLayout,
        keyOf: (T) -> String,
        catalogRankOf: (T, Int) -> Int,
        canonicalVeraOrder: [String],
        filterHidden: Bool = true
    ) -> [T] {
        let visible = filterHidden ? items.filter { !layout.hidden.contains(keyOf($0)) } : items
        let place = Dictionary(layout.order.enumerated().map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
        let veraPos = Dictionary(canonicalVeraOrder.enumerated().map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
        return visible.enumerated().sorted { lhs, rhs in
            let lk = keyOf(lhs.element), rk = keyOf(rhs.element)
            let lp = rank(key: lk, index: lhs.offset, item: lhs.element, layout: layout, place: place, veraPos: veraPos, catalogRankOf: catalogRankOf)
            let rp = rank(key: rk, index: rhs.offset, item: rhs.element, layout: layout, place: place, veraPos: veraPos, catalogRankOf: catalogRankOf)
            return lp != rp ? lp < rp : lhs.offset < rhs.offset
        }.map(\.element)
    }

    private static func rank<T>(
        key: String,
        index: Int,
        item: T,
        layout: HomeLayout,
        place: [String: Int],
        veraPos: [String: Int],
        catalogRankOf: (T, Int) -> Int
    ) -> Int {
        if let explicit = place[key] { return explicit }
        if key.hasPrefix("vera:") { return -1000 + (veraPos[key] ?? index) }
        if layout.order.isEmpty { return catalogRankOf(item, index) }
        return layout.order.count + index
    }

    /** Merges visible row keys into `existingOrder`, anchoring unshown blocks beside their original visible neighbor (matches Android's `veraMergeHomeOrder`) */
    static func mergeOrder(existingOrder: [String], visibleKeys: [String]) -> [String] {
        let visible = unique(visibleKeys)
        let visibleSet = Set(visible)
        let existing = unique(existingOrder)
        var out = visible
        var i = 0
        while i < existing.count {
            if visibleSet.contains(existing[i]) { i += 1; continue }
            let start = i
            while i < existing.count && !visibleSet.contains(existing[i]) { i += 1 }
            let block = Array(existing[start..<i])
            let prevVis = (0..<start).reversed().first { visibleSet.contains(existing[$0]) }.map { existing[$0] }
            let insertAt: Int
            if let prevVis, let idx = out.firstIndex(of: prevVis) {
                insertAt = idx + 1
            } else if let nextVis = (i..<existing.count).first(where: { visibleSet.contains(existing[$0]) }).map({ existing[$0] }),
                      let idx = out.firstIndex(of: nextVis) {
                insertAt = max(idx, 0)
            } else {
                insertAt = prevVis != nil ? out.count : 0
            }
            out.insert(contentsOf: block, at: insertAt)
        }
        return out
    }

    static func build(
        who: String?,
        forYou: (who: String, row: ListRow?)?,
        fresh: (who: String, row: ListRow?)?,
        moods: (who: String, rows: [HomeMoodRow])? = nil,
        catalogs: [Row],
        layout: HomeLayout,
        fits: (String) -> Bool = { _ in true }
    ) -> [HomeRowEntry] {
        var entries: [HomeRowEntry] = []
        if let fy = forYou, let who, fy.who == who, let row = fy.row {
            let films = row.items.filter { $0.type == "movie" && fits($0.type) }
            let series = row.items.filter { $0.type != "movie" && fits($0.type) }
            if !films.isEmpty { entries.append(.forYouMovie(films)) }
            if !series.isEmpty { entries.append(.forYouSeries(series)) }
        }
        if let fr = fresh, let who, fr.who == who, let row = fr.row {
            let items = row.items.filter { fits($0.type) }
            if !items.isEmpty { entries.append(.newForYou(name: row.name, items: items)) }
        }
        if let md = moods, let who, md.who == who {
            for mood in md.rows {
                let items = mood.items.filter { fits($0.type) }
                if !items.isEmpty { entries.append(.moodShelf(mood, items)) }
            }
        }
        for row in catalogs {
            guard fits(row.type) else { continue }
            if row.state != .ready || !row.items.isEmpty {
                entries.append(.catalog(row))
            }
        }
        let canonical = entries.filter { $0.layoutKey.hasPrefix("vera:") }.map(\.layoutKey)
        return arrange(entries, layout: layout, keyOf: \.layoutKey, catalogRankOf: { _, i in i }, canonicalVeraOrder: canonical, filterHidden: true)
    }

    /** Keeps already-shown mood rows in place while a partial refresh is still building the rest */
    static func mergeMoodRowsSoFar(shown: [HomeMoodRow], built: [HomeMoodRow]) -> [HomeMoodRow] {
        guard !shown.isEmpty else { return built }
        let byId = Dictionary(built.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
        var seen: Set<String> = []
        var out: [HomeMoodRow] = []
        for row in shown {
            seen.insert(row.id)
            out.append(byId[row.id] ?? row)
        }
        for row in built where !seen.contains(row.id) {
            out.append(row)
        }
        return out
    }

    /** "Films · Fixture", "Series · Vera" (mirrors veraRowMeta in VeraRowMenu.kt) */
    static func rowMeta(type: String?, from: String?) -> String? {
        let kind: String?
        switch type {
        case "movie": kind = "Films"
        case "series": kind = "Series"
        case nil, "", "all": kind = nil
        default: kind = type?.capitalized
        }
        let source = from?.trimmingCharacters(in: .whitespacesAndNewlines)
        let parts = [kind, (source?.isEmpty == false ? source : nil)].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /** "Popular Films" / "Popular Series" only when two visible catalogs share one name */
    static func typeSuffix(type: String, ambiguous: Bool) -> String {
        guard ambiguous else { return "" }
        switch type {
        case "movie": return " Films"
        case "series": return " Series"
        default: return ""
        }
    }

    private static func unique(_ keys: [String]) -> [String] {
        var seen: Set<String> = []
        return keys.filter { seen.insert($0).inserted }
    }
}

// MARK: - Quiet Home updates (mirrors VeraHomeQuiet.kt and vera/proofs/HomeQuietSpec.lean)

enum HomeQuiet {
    static func settle<T>(
        shown: [T],
        wanted: [T],
        visible: Set<String>,
        pinned: Bool,
        keyOf: (T) -> String,
        filled: (T) -> Bool
    ) -> [T] {
        let held = shown.filter { visible.contains(keyOf($0)) }
        guard held.contains(where: filled) else { return wanted }
        let newByKey = Dictionary(wanted.map { (keyOf($0), $0) }, uniquingKeysWith: { a, _ in a })
        let oldByKey = Dictionary(shown.map { (keyOf($0), $0) }, uniquingKeysWith: { a, _ in a })
        let stay = held.compactMap { filled($0) ? $0 : newByKey[keyOf($0)] }
        let stayKeys = Set(stay.map(keyOf))
        // An off-screen row with titles never reverts to a loading placeholder
        let rest = wanted.map { r -> T in
            if let old = oldByKey[keyOf(r)], filled(old), !filled(r) { return old }
            return r
        }
        let before: [T]
        if pinned || !rest.contains(where: { stayKeys.contains(keyOf($0)) }) {
            before = []
        } else {
            before = Array(rest.prefix { !stayKeys.contains(keyOf($0)) })
        }
        return before + stay + rest.dropFirst(before.count).filter { !stayKeys.contains(keyOf($0)) }
    }

    static func airingPlace<T>(shown: [T], wanted: [T], onScreen: Bool, between: Bool) -> [T] {
        ((shown.isEmpty && between) || (!shown.isEmpty && onScreen)) ? shown : wanted
    }

    static func reorder<T>(
        shown: [T],
        wanted: [T],
        visible: Set<String>,
        keyOf: (T) -> String,
        filled: (T) -> Bool
    ) -> [T] {
        let held = Dictionary(shown.filter { visible.contains(keyOf($0)) && filled($0) }.map { (keyOf($0), $0) }, uniquingKeysWith: { a, _ in a })
        return wanted.map { held[keyOf($0)] ?? $0 }
    }

    static func rowsEqual(_ a: Row, _ b: Row) -> Bool {
        a.index == b.index && a.key == b.key && a.name == b.name && a.type == b.type && a.addon == b.addon &&
            a.discover == b.discover && a.state == b.state && a.items == b.items
    }

    static func entriesEqual(_ a: HomeRowEntry, _ b: HomeRowEntry) -> Bool {
        switch (a, b) {
        case (.forYouMovie(let x), .forYouMovie(let y)): x == y
        case (.forYouSeries(let x), .forYouSeries(let y)): x == y
        case (.newForYou(let xn, let xi), .newForYou(let yn, let yi)): xn == yn && xi == yi
        case (.moodShelf(let xr, let xi), .moodShelf(let yr, let yi)):
            xr.id == yr.id && xr.name == yr.name && xr.line == yr.line && xr.light == yr.light && xr.filterRaw == yr.filterRaw && xi == yi
        case (.catalog(let x), .catalog(let y)): rowsEqual(x, y)
        default: false
        }
    }

    static func airingEqual(_ a: Airing, _ b: Airing) -> Bool {
        a.id == b.id && a.name == b.name && a.background == b.background && a.still == b.still &&
            a.season == b.season && a.episode == b.episode && a.title == b.title && a.more == b.more &&
            a.whenText == b.whenText && a.countdown == b.countdown && a.out == b.out
    }

    static func layoutsEqual(_ a: HomeLayout, _ b: HomeLayout) -> Bool {
        a.order == b.order && a.hidden == b.hidden && a.names == b.names
    }
}

final class QuietHome {
    static let airingKey = "airing"
    static let editKey = "editHome"

    private(set) var shown: [HomeRowEntry] = []
    private var asked: [HomeRowEntry] = []
    private(set) var airing: [Airing] = []
    private var airingAsked: [Airing] = []
    private(set) var waiting = false
    private var visit: String?
    private var wasPulled = false
    private var limits: (kidsAge: Int, adultContent: Bool)?
    private var mine: HomeLayout?

    func arranged(_ layout: HomeLayout) { mine = layout }

    func reset() {
        shown = []
        asked = []
        airing = []
        airingAsked = []
        waiting = false
        visit = nil
        wasPulled = false
        limits = nil
        mine = nil
    }

    @discardableResult
    func resolve(
        wanted: [HomeRowEntry],
        airing wantedAiring: [Airing],
        visit: String,
        pulled: Bool,
        kids: Bool,
        rules: HomeRulesSnapshot?,
        layout: HomeLayout,
        visibleKeys: Set<String>,
        isAllowed: (Title) -> Bool = { _ in true }
    ) -> (rows: [HomeRowEntry], airing: [Airing]) {
        let now = rules.map { (kidsAge: $0.kidsAge, adultContent: $0.adultContent) }
        let limitsChanged = limits != nil && now != nil && (limits?.kidsAge != now?.kidsAge || limits?.adultContent != now?.adultContent)
        if let now { limits = now }
        let whole = kids || (now?.kidsAge ?? 0) > 0 || limitsChanged || visit != self.visit || pulled || wasPulled
        self.visit = visit
        wasPulled = pulled
        let moved = mine.map { HomeQuiet.layoutsEqual($0, layout) } ?? false
        if moved { mine = nil }
        let keys: Set<String> = whole ? [] : visibleKeys
        let eligibleShown = shown.compactMap { Self.filtered($0, isAllowed: isAllowed) }
        let eligibleAiring = airing.filter { isAllowed(Title(id: $0.id, type: "series", name: $0.name)) }
        let heldFilledKeys = Set(eligibleShown.filter(\.isFilled).map(\.itemKey))
        let rowKeys = Set(eligibleShown.map(\.itemKey))
        let between = keys.contains { heldFilledKeys.contains($0) } &&
            keys.contains { $0 != Self.airingKey && $0 != Self.editKey && !rowKeys.contains($0) }
        airing = HomeQuiet.airingPlace(shown: eligibleAiring, wanted: wantedAiring, onScreen: keys.contains(Self.airingKey), between: between)
        airingAsked = wantedAiring

        let next: [HomeRowEntry]
        if whole {
            next = wanted
        } else if moved {
            next = HomeQuiet.reorder(shown: eligibleShown, wanted: wanted, visible: keys, keyOf: \.itemKey, filled: \.isFilled)
        } else {
            let pinned = keys.contains { !rowKeys.contains($0) && $0 != Self.editKey }
            next = HomeQuiet.settle(shown: eligibleShown, wanted: wanted, visible: keys, pinned: pinned, keyOf: \.itemKey, filled: \.isFilled)
        }

        let newByKey = Dictionary(wanted.map { ($0.itemKey, $0) }, uniquingKeysWith: { a, _ in a })
        let oldByKey = Dictionary(eligibleShown.map { ($0.itemKey, $0) }, uniquingKeysWith: { a, _ in a })
        let kept = next.compactMap { entry -> HomeRowEntry? in
            let updated: HomeRowEntry
            if let fresh = newByKey[entry.itemKey], fresh.isFilled, !HomeQuiet.entriesEqual(entry, fresh) {
                updated = Self.marked(held: entry, new: fresh)
            } else {
                updated = entry
            }
            guard let pruned = Self.filtered(updated, isAllowed: isAllowed) else { return nil }
            if let prior = oldByKey[pruned.itemKey], HomeQuiet.entriesEqual(prior, pruned) { return prior }
            return pruned
        }

        if kept.count != shown.count || zip(kept, shown).contains(where: { !HomeQuiet.entriesEqual($0, $1) }) {
            shown = kept
        }
        asked = wanted
        let airingWaiting = airing.count != airingAsked.count || zip(airing, airingAsked).contains { !HomeQuiet.airingEqual($0, $1) }
        let rowsWaiting = shown.count != asked.count || zip(shown, asked).contains { !HomeQuiet.entriesEqual($0, $1) }
        waiting = airingWaiting || rowsWaiting
        return (shown, airing)
    }

    /** Drops any title that became ineligible (hidden, 18+ off, Kids age) even while the row stays held on screen */
    private static func filtered(_ entry: HomeRowEntry, isAllowed: (Title) -> Bool) -> HomeRowEntry? {
        switch entry {
        case .forYouMovie(let items):
            let kept = items.filter(isAllowed)
            return kept.isEmpty ? nil : .forYouMovie(kept)
        case .forYouSeries(let items):
            let kept = items.filter(isAllowed)
            return kept.isEmpty ? nil : .forYouSeries(kept)
        case .newForYou(let name, let items):
            let kept = items.filter(isAllowed)
            return kept.isEmpty ? nil : .newForYou(name: name, items: kept)
        case .moodShelf(let row, let items):
            let kept = items.filter(isAllowed)
            return kept.isEmpty ? nil : .moodShelf(row, kept)
        case .catalog(let row):
            guard row.state == .ready else { return .catalog(row) }
            var copy = row
            copy.items = row.items.filter(isAllowed)
            return copy.items.isEmpty ? nil : .catalog(copy)
        }
    }

    /** A row held on screen keeps its titles while reflecting watched/Library marks and late See all links */
    private static func marked(held: HomeRowEntry, new: HomeRowEntry) -> HomeRowEntry {
        func marks(_ a: [Title], _ b: [Title]) -> [Title] {
            let by = Dictionary(b.map { ("\($0.type):\($0.id)", $0) }, uniquingKeysWith: { x, _ in x })
            return a.map { t -> Title in
                guard let m = by["\(t.type):\(t.id)"], m.watched != t.watched || m.inLibrary != t.inLibrary else { return t }
                var copy = t
                copy.watched = m.watched
                copy.inLibrary = m.inLibrary
                return copy
            }
        }
        switch (held, new) {
        case (.forYouMovie(let a), .forYouMovie(let b)):
            return .forYouMovie(marks(a, b))
        case (.forYouSeries(let a), .forYouSeries(let b)):
            return .forYouSeries(marks(a, b))
        case (.newForYou(let name, let a), .newForYou(_, let b)):
            return .newForYou(name: name, items: marks(a, b))
        case (.moodShelf(let row, let a), .moodShelf(_, let b)):
            return .moodShelf(row, marks(a, b))
        case (.catalog(let a), .catalog(let b)):
            var copy = a
            copy.discover = b.discover ?? a.discover
            copy.items = marks(a.items, b.items)
            return .catalog(copy)
        default:
            return held
        }
    }
}

// MARK: - Viewport visibility (container-level, zero per-row scroll state churn)

struct HomeRowSpan: Equatable, Sendable {
    var minY: Int
    var maxY: Int
}

enum HomeViewport {
    static func visibleKeys(
        spans: [String: HomeRowSpan],
        visibleMinY: CGFloat,
        visibleMaxY: CGFloat,
        threshold: CGFloat = 0.05
    ) -> Set<String> {
        guard visibleMaxY > visibleMinY else { return [] }
        var out: Set<String> = []
        for (key, span) in spans {
            let height = CGFloat(span.maxY - span.minY)
            guard height > 0 else { continue }
            let overlap = min(CGFloat(span.maxY), visibleMaxY) - max(CGFloat(span.minY), visibleMinY)
            if overlap >= height * threshold { out.insert(key) }
        }
        return out
    }
}

// MARK: - Shared-engine allowed check (distinguishes nil = no answer from [] = nothing allowed)

/** Viewer & limit key that an `allowedIds` answer was computed for */
struct HomeAllowedLimits: Equatable, Sendable {
    var whoTag: String
    var kids: Bool
    var kidsAge: Int
    var adultContent: Bool
}

enum HomeAllowed {
    /** Growing retry waits (ms) when the shared engine gives no answer */
    static let retryDelaysMs: [UInt64] = [1_000, 2_000, 4_000]

    /**
     * Asks the shared engine which of `titles` may show for the active viewer.
     * Returns `nil` when the engine gave no answer (timeout/error/unlinked), or a `Set` of `"type:id"` keys
     * (including an empty `Set` when the engine answered `[]`, meaning nothing is allowed).
     */
    static func ask(_ titles: [Title], using shared: VeraShared = .shared) async -> Set<String>? {
        guard !titles.isEmpty else { return [] }
        let payload = titles.map { ["id": $0.id, "type": $0.type, "name": $0.name] as JSON }
        guard let kept = await shared.ask("allowed", ["titles": payload]) as? [Any] else { return nil }
        return Set(kept.compactMap { ($0 as? JSON).map { $0.string("type") + ":" + $0.string("id") } })
    }
}

// MARK: - Home viewer scope & live title marks

/** Snapshot of who owns a Home action or Undo closure: id, kids flag tag ("id:0"/"id:1"), and signed-in account key */
struct HomeViewerScope: Equatable, Sendable {
    var id: String
    var tag: String
    var account: String
}

/** Live watched/library marks fetched from `phone.veraSearchMarks` for a title id */
struct HomeTitleMark: Equatable, Sendable {
    var watched: Bool
    var inList: Bool
}

// MARK: - HomeLane (LaneState, Stremio.swift)

/** Home's own state (LaneState, Stremio.swift) */
@MainActor
@Observable
final class HomeLane: LaneState {
    var rules: HomeRulesSnapshot?
    var fresh: (who: String, row: ListRow?)?
    var forYouTagged: (who: String, row: ListRow?)?
    var moodRows: (who: String, rows: [HomeMoodRow])?
    var billboardReady = false
    var billboardSeconds = 9
    var pulled = false
    var refreshing = false
    var homeTurn = 0
    var boardLoaded = false
    var gone: Set<String> = []
    /** Title ids whose Continue Watching dismissal RPC is currently in flight (cleared once the RPC completes) */
    var dismissingContinue: Set<String> = []
    var watchedOverrides: [String: Bool] = [:]
    var libraryOverrides: [String: Bool] = [:]
    /** Live marks from `phone.veraSearchMarks`, keyed by `Title.id` */
    var liveMarks: [String: HomeTitleMark] = [:]
    /** Adult-marked `"type:id"` keys discovered from raw JSON (adult, isAdult, behaviorHints.adult, certification/rated) */
    var adultMarkedIds: Set<String> = []
    /** Allowed `"type:id"` keys from VeraShared.ask("allowed"), or nil while unanswered / failed */
    var allowedIds: Set<String>?
    /** Viewer & limit snapshot that `allowedIds` was computed for (prevents stale IDs across limit changes) */
    var allowedLimits: HomeAllowedLimits?
    /** True when calm retries of `allowed` all got no answer (nil); cleared on retry, foreground, pull, or answer */
    var allowedFailed = false
    /** True only in simulator fixtures that omit shared.allowed so pre-existing fixtures aren't blanked */
    var allowedFixtureFallback = false
    var quietRows: [HomeRowEntry] = []
    var quietAiring: [Airing] = []
    var quietWaiting = false
    var quietHasSettled = false
    var failure = HomeFailure.start(nowMs: HomeFailure.nowMs())

    @ObservationIgnored let limits = HomeLimits()
    @ObservationIgnored let quietHome = QuietHome()
    @ObservationIgnored var steadyPosters: [String: String] = [:]
    @ObservationIgnored var rowSpans: [String: HomeRowSpan] = [:]
    @ObservationIgnored var visibleRange: (minY: CGFloat, maxY: CGFloat) = (0, 0)
    @ObservationIgnored var scrollActive = false
    @ObservationIgnored var scrollIdleTask: Task<Void, Never>?
    @ObservationIgnored var billboardGen = 0
    /** Another tab or page is in front: nothing of Home is on screen, so no row is held where it was */
    @ObservationIgnored var away = false

    var visibleKeys: Set<String> {
        away ? [] : HomeViewport.visibleKeys(spans: rowSpans, visibleMinY: visibleRange.minY, visibleMaxY: visibleRange.maxY)
    }
    @ObservationIgnored var billboardLaterTask: Task<Void, Never>?
    @ObservationIgnored var billboardUpgradeTask: Task<Void, Never>?
    @ObservationIgnored var moodRowsTask: Task<Void, Never>?
    @ObservationIgnored var moodRowsTaskGen = 0
    @ObservationIgnored var allowedTask: Task<Void, Never>?
    @ObservationIgnored var allowedTaskGen = 0
    @ObservationIgnored var layoutSaveGen = 0
    /** Whose saves are on their way (a new one can start before the last has answered) */
    @ObservationIgnored var layoutSavesInFlight: [HomeViewerScope] = []
    @ObservationIgnored var layoutSaveTask: Task<Void, Never>?
    @ObservationIgnored var pendingLayoutSave: (scope: HomeViewerScope, data: JSON)?
    @ObservationIgnored var marksGen = 0
    @ObservationIgnored var marksMutationGen: [String: Int] = [:]
    @ObservationIgnored var marksFetchedAt: [String: Int64] = [:]
    @ObservationIgnored var pendingMarkIds: Set<String> = []
    @ObservationIgnored var marksBatchTask: Task<Void, Never>?
    @ObservationIgnored var marksRetryTask: Task<Void, Never>?
    @ObservationIgnored var marksRetryCount = 0
    @ObservationIgnored var allowedSignature = ""
    @ObservationIgnored var hydratedCacheTag: String?
    @ObservationIgnored var homeRowsUnsaved = false

    func effectiveTitle(_ title: Title) -> Title {
        let key = HomeTitleFilter.key(title)
        let live = liveMarks[title.id]
        let w = watchedOverrides[key] ?? live?.watched ?? title.watched
        let l = libraryOverrides[key] ?? live?.inList ?? title.inLibrary
        guard w != title.watched || l != title.inLibrary else { return title }
        var copy = title
        copy.watched = w
        copy.inLibrary = l
        return copy
    }

    /** Whether the page has said what the viewer has of [title]: until then a menu doesn't guess */
    func marksKnown(_ title: Title) -> Bool { liveMarks[title.id] != nil }

    /** Records a local mutation so an older in-flight `phone.veraSearchMarks` response cannot overwrite it */
    func noteMarkMutation(id: String, watched: Bool? = nil, inList: Bool? = nil) {
        marksGen += 1
        marksMutationGen[id] = marksGen
        // (what isn't known stays unknown: an override says what was changed)
        guard var mark = liveMarks[id] else { return }
        if let watched { mark.watched = watched }
        if let inList { mark.inList = inList }
        if liveMarks[id] != mark { liveMarks[id] = mark }
    }

    /**
     * Applies a `phone.veraSearchMarks` payload for `requestedIds`.
     * Returns `false` if the bridge reports `{ loading: true }` so the caller can retry once the library finishes loading.
     */
    @discardableResult
    func applyLiveMarks(_ raw: JSON, requestedIds: [String], startedGen: Int, nowMs: Int64) -> Bool {
        if raw.bool("loading") { return false }
        let marks = raw.object("marks") ?? [:]
        for id in requestedIds {
            guard let entry = marks.object(id) else { continue }
            marksFetchedAt[id] = nowMs
            guard (marksMutationGen[id] ?? 0) <= startedGen else { continue }
            let next = HomeTitleMark(watched: entry.bool("watched"), inList: entry.bool("inList"))
            if liveMarks[id] != next { liveMarks[id] = next }
            // (only what is there: each write redraws every poster that reads these)
            for key in ["movie:\(id)", "series:\(id)"] {
                if watchedOverrides[key] != nil { watchedOverrides[key] = nil }
                if libraryOverrides[key] != nil { libraryOverrides[key] = nil }
            }
        }
        return true
    }

    /**
     * True only when [scope] has no layout save waiting or on its way, and nothing was dragged since `phone.layout` was
     * asked. Another viewer's save says nothing about this one's order.
     */
    func canApplyLayoutRefresh(startedGen: Int, scope: HomeViewerScope?) -> Bool {
        guard layoutSaveGen == startedGen else { return false }
        guard let scope else { return true }
        return pendingLayoutSave?.scope != scope && !layoutSavesInFlight.contains(scope)
    }

    func layoutSaveStarted(_ scope: HomeViewerScope) { layoutSavesInFlight.append(scope) }
    func layoutSaveEnded(_ scope: HomeViewerScope) {
        if let at = layoutSavesInFlight.firstIndex(of: scope) { layoutSavesInFlight.remove(at: at) }
    }

    /**
     * Home is left: coming back takes the rows whole, so a mood pinned or changed in Search is in its place (Android's
     * quiet Home lives as long as the page). The measured places stay: SwiftUI only reports one again when it changes.
     */
    func leaveHome() {
        away = true
        homeTurn += 1
        quietHome.reset()
        quietWaiting = false
        scrollActive = false
        scrollIdleTask?.cancel()
        scrollIdleTask = nil
    }

    /** Home is back, with its rows taken: from here on what is on screen stays where it is */
    func backHome() { away = false }

    // (a card is only kept off the row while its removal is on its way: watched again, it's back)
    func dismissStarted(_ id: String) { dismissingContinue.insert(id) }
    func dismissEnded(_ id: String) { dismissingContinue.remove(id) }
    func showsContinue(_ id: String) -> Bool { !dismissingContinue.contains(id) }

    /** Keeps a title's first-shown poster for this opening so 3rd-opening poster rotation never jumps on screen */
    func steady(_ title: Title) -> Title {
        let key = "\(title.type):\(title.id)"
        guard let poster = title.poster else {
            guard let kept = steadyPosters[key] else { return title }
            var copy = title
            copy.poster = kept
            return copy
        }
        let kept = steadyPosters[key] ?? poster
        if steadyPosters[key] == nil { steadyPosters[key] = poster }
        guard kept != poster else { return title }
        var copy = title
        copy.poster = kept
        return copy
    }

    /** Returns `allowedIds` only when they were computed under the exact current viewer/kids/age/adult limits */
    func allowedIds(for limits: HomeAllowedLimits) -> Set<String>? {
        allowedLimits == limits ? allowedIds : nil
    }

    /** Runs shared-engine `allowed` check on this lane, keeping `nil` (no answer) distinct from `[]` (nothing allowed) */
    @discardableResult
    func refreshAllowed(
        titles: [Title],
        whoTag: String,
        kids: Bool,
        force: Bool = false,
        using shared: VeraShared = .shared,
        retryDelaysMs: [UInt64] = HomeAllowed.retryDelaysMs,
        isCurrent: @escaping @MainActor () -> Bool = { true }
    ) -> Task<Void, Never>? {
        guard shared.isHere else {
            if allowedIds != nil { allowedIds = nil }
            if allowedLimits != nil { allowedLimits = nil }
            if allowedFailed { allowedFailed = false }
            allowedSignature = ""
            return nil
        }
        let limitsKey = HomeAllowedLimits(
            whoTag: whoTag,
            kids: kids,
            kidsAge: rules?.kidsAge ?? 0,
            adultContent: rules?.adultContent ?? false
        )
        // Drop cached verdicts immediately whenever viewer/kids/age/adult limits differ;
        // keep already-cleared ids only when just the title list changed.
        if allowedLimits != limitsKey {
            if allowedIds != nil { allowedIds = nil }
            if allowedLimits != nil { allowedLimits = nil }
            allowedTaskGen += 1
            allowedTask?.cancel()
            allowedTask = nil
            allowedSignature = ""
        }
        let isKids = kids || (rules?.kidsAge ?? 0) > 0
        let needsSharedCheck = isKids || !(rules?.hidden.isEmpty ?? true)
        guard needsSharedCheck else {
            if allowedIds != nil { allowedIds = nil }
            if allowedLimits != nil { allowedLimits = nil }
            if allowedFailed { allowedFailed = false }
            allowedTask?.cancel()
            allowedTask = nil
            allowedSignature = ""
            return nil
        }
        var seen: Set<String> = []
        let unique = titles.filter { seen.insert("\($0.type):\($0.id)").inserted }
        guard !unique.isEmpty else { return nil }
        let sig = "\(whoTag)|\(kids)|\(rules?.kidsAge ?? 0)|\(rules?.adultContent ?? false)|" + unique.map { "\($0.type):\($0.id)" }.sorted().joined(separator: ",")
        guard force || sig != allowedSignature else { return allowedTask }
        allowedSignature = sig
        allowedFailed = false
        allowedTaskGen += 1
        let taskGen = allowedTaskGen
        allowedTask?.cancel()
        let task = Task { @MainActor [weak self] in
            for attempt in 0...retryDelaysMs.count {
                if attempt > 0 {
                    let delayMs = retryDelaysMs[attempt - 1]
                    if delayMs > 0 { try? await Task.sleep(for: .milliseconds(delayMs)) }
                }
                guard let self, !Task.isCancelled, self.allowedTaskGen == taskGen, isCurrent() else { return }
                let ids = await HomeAllowed.ask(unique, using: shared)
                guard !Task.isCancelled, self.allowedTaskGen == taskGen, isCurrent() else { return }
                if let ids {
                    self.allowedFixtureFallback = false
                    self.allowedFailed = false
                    self.allowedLimits = limitsKey
                    self.allowedIds = ids
                    return
                }
                #if DEBUG && targetEnvironment(simulator)
                // Pre-existing fixtures (home.json, long.json, etc.) omit shared.allowed; don't sleep-retry in fixture mode
                if VeraFixture.current != nil && shared === VeraShared.shared {
                    self.allowedFixtureFallback = true
                    self.allowedFailed = false
                    return
                }
                #endif
            }
            guard let self, !Task.isCancelled, self.allowedTaskGen == taskGen, isCurrent() else { return }
            // No answer after calm retries: clear signature so next foreground/pull/update tries again;
            // keep Kids closed (or keep only ids cleared under the SAME limits) while keeping an adult's Home open.
            self.allowedSignature = ""
            if !isKids {
                self.allowedIds = nil
                self.allowedLimits = nil
            }
            self.allowedFailed = true
        }
        allowedTask = task
        return task
    }

    /** Reloads pinned Mood rows for `who`, merging partial builds and retrying transient nil replies like Android's `Stremio.refreshMoodRows` */
    @discardableResult
    func refreshMoodRows(
        who: String,
        isCurrent: @escaping @MainActor () -> Bool = { true },
        ask: @escaping @MainActor () async -> JSON?,
        sleepMs: @escaping @MainActor (UInt64) async -> Void = { ms in
            if ms > 0 { try? await Task.sleep(for: .milliseconds(ms)) }
        },
        onRawRows: @escaping @MainActor ([JSON]) -> Void = { _ in },
        onFinalRows: @escaping @MainActor ([JSON]) -> Void = { _ in }
    ) -> Task<Void, Never>? {
        guard !who.isEmpty else { return nil }
        moodRowsTaskGen += 1
        let taskGen = moodRowsTaskGen
        moodRowsTask?.cancel()
        let askedLimits = limits.now(who: who)
        if moodRows?.who != who { moodRows = nil }
        let task = Task { @MainActor [weak self] in
            for pass in 0..<6 {
                guard let self, !Task.isCancelled, self.moodRowsTaskGen == taskGen, isCurrent() else { return }
                let answer = await ask()
                guard !Task.isCancelled, self.moodRowsTaskGen == taskGen, isCurrent() else { return }
                guard self.limits.holds(who: who, asked: askedLimits) else { return }
                guard let answer else {
                    if pass < 2 {
                        await sleepMs(2000)
                        continue
                    }
                    return
                }
                let rawRows = answer.objects("rows")
                onRawRows(rawRows)
                let list = rawRows.compactMap(HomeMoodRow.init)
                let partial = answer.bool("partial")
                let merged = (partial && pass < 5)
                    ? HomeRowOrder.mergeMoodRowsSoFar(shown: self.moodRows?.rows ?? [], built: list)
                    : list
                self.moodRows = (who, merged)
                if !partial {
                    onFinalRows(rawRows)
                    return
                }
                if pass < 5 { await sleepMs(2500) }
            }
        }
        moodRowsTask = task
        return task
    }

    func forget() {
        rules = nil
        fresh = nil
        forYouTagged = nil
        moodRows = nil
        billboardReady = false
        billboardSeconds = 9
        pulled = false
        refreshing = false
        homeTurn += 1
        boardLoaded = false
        gone = []
        dismissingContinue = []
        watchedOverrides = [:]
        libraryOverrides = [:]
        liveMarks = [:]
        adultMarkedIds = []
        allowedIds = nil
        allowedLimits = nil
        allowedFailed = false
        allowedFixtureFallback = false
        allowedTaskGen += 1
        allowedSignature = ""
        quietRows = []
        quietAiring = []
        quietWaiting = false
        quietHasSettled = false
        failure = HomeFailure.start(nowMs: HomeFailure.nowMs())
        limits.clear()
        quietHome.reset()
        steadyPosters = [:]
        rowSpans = [:]
        visibleRange = (0, 0)
        scrollActive = false
        scrollIdleTask?.cancel()
        scrollIdleTask = nil
        billboardGen += 1
        billboardLaterTask?.cancel()
        billboardLaterTask = nil
        billboardUpgradeTask?.cancel()
        billboardUpgradeTask = nil
        moodRowsTaskGen += 1
        moodRowsTask?.cancel()
        moodRowsTask = nil
        allowedTask?.cancel()
        allowedTask = nil
        layoutSaveGen += 1
        layoutSaveTask?.cancel()
        layoutSaveTask = nil
        pendingLayoutSave = nil
        marksGen += 1
        marksMutationGen = [:]
        marksFetchedAt = [:]
        pendingMarkIds = []
        marksBatchTask?.cancel()
        marksBatchTask = nil
        marksRetryTask?.cancel()
        marksRetryTask = nil
        marksRetryCount = 0
        hydratedCacheTag = nil
        homeRowsUnsaved = false
        UserDefaults.standard.removeObject(forKey: "x.fresh")
        UserDefaults.standard.removeObject(forKey: "x.moods")
        UserDefaults.standard.removeObject(forKey: "x.homeLimits")
        UserDefaults.standard.removeObject(forKey: "x.homeRules")
        UserDefaults.standard.removeObject(forKey: "x.adultMarked")
    }
}

// MARK: - Stremio Home bridge & caching

/** Home (lane 1): its rows and billboard, in the viewer's order */
extension Stremio {
    /** Hydrates lane-owned Home caches and enforces Kids/limits isolation on caches Stremio.swift restored at launch */
    func hydrateHomeCacheIfNeeded() {
        guard let cacheTag = veraCacheViewer else { return }
        if homeLane.hydratedCacheTag == cacheTag { return }
        homeLane.hydratedCacheTag = cacheTag

        let savedSeconds = cache.object(forKey: "x.billboardSeconds") as? Int
        if let savedSeconds, savedSeconds >= 0 { homeLane.billboardSeconds = savedSeconds }

        if !billboard.isEmpty { homeLane.billboardReady = true }
        if !allRows.isEmpty { homeLane.boardLoaded = true }

        let who = viewer?.id ?? cacheTag.split(separator: ":").first.map(String.init) ?? ""
        guard !who.isEmpty else { return }

        // Restore viewer-bound rules snapshot so hidden titles and Kids age hold on frame 0 even offline
        if homeLane.rules == nil,
           let savedRules = cache.string(forKey: "x.homeRules").flatMap({ Json.decode($0) as? JSON }),
           savedRules.string("cacheTag") == cacheTag,
           let snapJson = savedRules.object("snapshot") {
            let snap = HomeRulesSnapshot(snapJson)
            if snap.viewerId.isEmpty || snap.viewerId == who {
                homeLane.rules = snap
            }
        }

        // Restore adult markers from persisted set and raw cached JSON blobs (state.board, continue, billboard, forYou, fresh)
        if let savedAdult = cache.string(forKey: "x.adultMarked").flatMap({ Json.decode($0) as? JSON }),
           savedAdult.string("cacheTag") == cacheTag {
            homeLane.adultMarkedIds.formUnion(savedAdult.strings("ids"))
        }
        scanCachedAdultMarkers()

        // A Kids profile's personalized rows are never restored from disk (HomeQuietSpec.lean)
        if kidsNow || (homeLane.rules?.kidsAge ?? 0) > 0 {
            forYou = nil
            homeLane.forYouTagged = nil
            homeLane.fresh = nil
            homeLane.moodRows = nil
            cache.removeObject(forKey: "x.forYou")
            cache.removeObject(forKey: "x.fresh")
            cache.removeObject(forKey: "x.moods")
            cache.removeObject(forKey: "x.homeLimits")
            return
        }

        if let limitsObj = cache.string(forKey: "x.homeLimits").flatMap({ Json.decode($0) as? JSON }),
           limitsObj.string("who") == who,
           let savedLimits = limitsObj.text("limits"),
           savedLimits != HomeLimits.kids {
            if homeLane.limits.take(who: who, limits: savedLimits) {
                if let fy = forYou, !fy.items.isEmpty, homeLane.forYouTagged == nil {
                    homeLane.forYouTagged = (who, fy)
                }
                if homeLane.fresh == nil,
                   let rawFresh = cache.string(forKey: "x.fresh").flatMap({ Json.decode($0) as? JSON }),
                   rawFresh.string("who") == who,
                   rawFresh.string("limits") == savedLimits,
                   let rowJson = rawFresh.object("row") {
                    let row = ListRow(rowJson)
                    if !row.items.isEmpty { homeLane.fresh = (who, row) }
                }
                if homeLane.moodRows == nil,
                   let rawMoods = cache.string(forKey: "x.moods").flatMap({ Json.decode($0) as? JSON }),
                   rawMoods.string("who") == who,
                   rawMoods.string("limits") == savedLimits {
                    let rows = rawMoods.objects("row").compactMap(HomeMoodRow.init)
                    if !rows.isEmpty { homeLane.moodRows = (who, rows) }
                }
            } else if homeLane.limits.now(who: who) != nil {
                forgetSavedHomeRows()
            }
        } else if let fy = forYou, !fy.items.isEmpty, homeLane.forYouTagged == nil {
            // Backward compatibility with caches written before x.homeLimits existed (non-kids only)
            homeLane.forYouTagged = (who, fy)
        }
    }

    func forgetSavedHomeRows() {
        forYou = nil
        homeLane.forYouTagged = nil
        homeLane.fresh = nil
        homeLane.moodRows = nil
        cache.removeObject(forKey: "x.forYou")
        cache.removeObject(forKey: "x.fresh")
        cache.removeObject(forKey: "x.moods")
        cache.removeObject(forKey: "x.homeLimits")
    }

    private func saveHomeRow(key: String, who: String, row: Any?) {
        guard viewer?.id == who else { return }
        let limits = homeLane.limits.now(who: who)
        if limits == nil { homeLane.homeRowsUnsaved = true }
        guard let row, let limits, limits != HomeLimits.kids, viewer?.kids != true else {
            cache.removeObject(forKey: key)
            return
        }
        cache.set(Json.encode(["who": who, "limits": limits] as JSON), forKey: "x.homeLimits")
        if key == "x.forYou" {
            cache.set(Json.encode([row]), forKey: key)
        } else {
            cache.set(Json.encode(["who": who, "limits": limits, "row": row] as JSON), forKey: key)
        }
        if let tag = veraTag(viewer) { cache.set(tag, forKey: "x.cacheViewer") }
    }

    func recordAdultMarkers(from items: [JSON], defaultType: String? = nil) {
        let found = HomeTitleFilter.collectAdultIds(from: items, defaultType: defaultType)
        guard !found.isEmpty else { return }
        let before = homeLane.adultMarkedIds.count
        homeLane.adultMarkedIds.formUnion(found)
        if homeLane.adultMarkedIds.count != before, let tag = veraTag(viewer) ?? veraCacheViewer {
            cache.set(Json.encode(["cacheTag": tag, "ids": Array(homeLane.adultMarkedIds)] as JSON), forKey: "x.adultMarked")
        }
    }

    func scanCachedAdultMarkers() {
        var found: Set<String> = []
        if let boardJson = cache.string(forKey: "state.board").flatMap({ Json.decode($0) as? JSON }) {
            found.formUnion(HomeTitleFilter.collectAdultIds(fromBoard: boardJson))
        }
        if let cwJson = cache.string(forKey: "state.continue_watching_preview").flatMap({ Json.decode($0) as? JSON }) {
            found.formUnion(HomeTitleFilter.collectAdultIds(from: cwJson.objects("items")))
        }
        if let bbList = cache.string(forKey: "x.billboard").flatMap({ Json.decode($0) as? [Any] })?.compactMap({ $0 as? JSON }) {
            found.formUnion(HomeTitleFilter.collectAdultIds(from: bbList))
        }
        if let fyList = cache.string(forKey: "x.forYou").flatMap({ Json.decode($0) as? [Any] })?.compactMap({ $0 as? JSON }) {
            for row in fyList { found.formUnion(HomeTitleFilter.collectAdultIds(from: row.objects("items"))) }
        }
        if let freshObj = cache.string(forKey: "x.fresh").flatMap({ Json.decode($0) as? JSON })?.object("row") {
            found.formUnion(HomeTitleFilter.collectAdultIds(from: freshObj.objects("items")))
        }
        if let moodRows = cache.string(forKey: "x.moods").flatMap({ Json.decode($0) as? JSON })?.objects("row") {
            for row in moodRows { found.formUnion(HomeTitleFilter.collectAdultIds(from: row.objects("items"))) }
        }
        if !found.isEmpty { homeLane.adultMarkedIds.formUnion(found) }
    }

    func refreshHomeRules(gen: Int, whoTag: String?) async {
        guard let raw = await dx("phone.veraRulesSnapshot") as? JSON else { return }
        guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
        let snapshot = HomeRulesSnapshot(raw)
        let who = viewer?.id ?? snapshot.viewerId
        guard !who.isEmpty else { return }
        homeLane.rules = snapshot
        let nextLimits = currentAllowedLimits()
        if homeLane.allowedLimits != nil && homeLane.allowedLimits != nextLimits {
            homeLane.allowedIds = nil
            homeLane.allowedLimits = nil
            homeLane.allowedTaskGen += 1
            homeLane.allowedTask?.cancel()
            homeLane.allowedTask = nil
            homeLane.allowedSignature = ""
        }
        if let whoTag {
            cache.set(Json.encode(["cacheTag": whoTag, "snapshot": raw] as JSON), forKey: "x.homeRules")
        }
        guard let nowLimits = HomeLimits.of(kids: viewer?.kids == true, rules: snapshot) else { return }
        if homeLane.limits.seen(who: who, limits: nowLimits) {
            homeLane.homeRowsUnsaved = false
            forgetSavedHomeRows()
            homeLane.homeTurn += 1
            await refreshForYou(gen: gen, whoTag: whoTag)
            refreshMoodRows(gen: gen, whoTag: whoTag)
        } else if homeLane.homeRowsUnsaved {
            homeLane.homeRowsUnsaved = false
            if nowLimits != HomeLimits.kids {
                await refreshForYou(gen: gen, whoTag: whoTag)
            }
            refreshMoodRows(gen: gen, whoTag: whoTag)
        }
    }

    func refreshBillboardInterval(gen: Int, whoTag: String?) async {
        let list = await settings()
        guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
        guard let setting = list.first(where: { $0.key == "billboardInterval" }) else { return }
        let parsed = Int(setting.textValue.trimmingCharacters(in: .whitespacesAndNewlines))
        if let parsed, parsed >= 0 {
            homeLane.billboardSeconds = parsed
            cache.set(parsed, forKey: "x.billboardSeconds")
        }
    }

    /** Current viewer + limit key used to validate `homeLane.allowedIds` on every read */
    func currentAllowedLimits() -> HomeAllowedLimits {
        let whoTag = veraTag(viewer) ?? veraCacheViewer ?? ""
        let who = viewer?.id ?? veraCacheViewer?.split(separator: ":").first.map(String.init)
        let r = homeLane.rules.flatMap { (who == nil || $0.viewerId.isEmpty || $0.viewerId == who) ? $0 : nil }
        return HomeAllowedLimits(
            whoTag: whoTag,
            kids: kidsNow,
            kidsAge: r?.kidsAge ?? 0,
            adultContent: r?.adultContent ?? false
        )
    }

    /** Runs shared-engine `allowed` check, keeping `nil` (no answer) distinct from `[]` (nothing allowed) */
    @discardableResult
    func refreshAllowedIfNeeded(
        titles: [Title],
        force: Bool = false,
        using shared: VeraShared = .shared,
        retryDelaysMs: [UInt64] = HomeAllowed.retryDelaysMs
    ) -> Task<Void, Never>? {
        let limits = currentAllowedLimits()
        let whoTag = limits.whoTag
        let gen = veraRefreshGen
        return homeLane.refreshAllowed(
            titles: titles,
            whoTag: whoTag,
            kids: limits.kids,
            force: force,
            using: shared,
            retryDelaysMs: retryDelaysMs
        ) { [weak self] in
            guard let self else { return false }
            return self.veraRefreshGen == gen && self.currentAllowedLimits() == limits
        }
    }

    /** Retries a previously unanswered `allowed` check (on foreground return, pull-to-refresh, or Try again) */
    func retryAllowedCheck(titles: [Title], using shared: VeraShared = .shared) {
        guard shared.isHere else { return }
        if homeLane.allowedFailed || homeLane.allowedIds(for: currentAllowedLimits()) == nil {
            homeLane.allowedSignature = ""
            homeLane.allowedFailed = false
            refreshAllowedIfNeeded(titles: titles, force: true, using: shared)
        }
    }

    func refreshLayout(gen: Int, whoTag: String?) async {
        // Also fetch Home rules & billboard interval alongside layout (Stremio.swift calls refreshLayout on every refreshExtras)
        await withTaskGroup(of: Void.self) { group in
            group.addTask { @MainActor [weak self] in
                guard let self else { return }
                let layoutGen = self.homeLane.layoutSaveGen
                if let l = await self.dx("phone.layout") as? JSON {
                    guard !Task.isCancelled, gen == self.veraRefreshGen, self.veraTag(self.viewer) == whoTag, self.homeLane.canApplyLayoutRefresh(startedGen: layoutGen, scope: self.currentHomeViewer) else { return }
                    self.layout = HomeLayout(l)
                    self.rows = self.layout.arrange(self.allRows)
                    self.cache.set(Json.encode(l), forKey: "x.layout")
                    if let whoTag { self.cache.set(whoTag, forKey: "x.cacheViewer") }
                }
            }
            group.addTask { @MainActor [weak self] in await self?.refreshHomeRules(gen: gen, whoTag: whoTag) }
            group.addTask { @MainActor [weak self] in await self?.refreshBillboardInterval(gen: gen, whoTag: whoTag) }
            group.addTask { @MainActor [weak self] in self?.refreshMoodRows(gen: gen, whoTag: whoTag) }
        }
    }

    /** Reloads only Home's pinned Mood rows for the active viewer (called by Search after pinning, editing, deleting, or restoring a mood) */
    func refreshMoodRows() async {
        let gen = veraRefreshGen
        let whoTag = veraTag(viewer)
        let task = startMoodRowsRefresh(gen: gen, whoTag: whoTag)
        await task?.value
    }

    /** Pinned Mood rows on Home (`phone.veraMoodRows`, polling while partial builds finish) */
    func refreshMoodRows(gen: Int, whoTag: String?) {
        _ = startMoodRowsRefresh(gen: gen, whoTag: whoTag)
    }

    @discardableResult
    private func startMoodRowsRefresh(gen: Int, whoTag: String?) -> Task<Void, Never>? {
        let who = viewer?.id ?? ""
        guard !who.isEmpty else { return nil }
        return homeLane.refreshMoodRows(
            who: who,
            isCurrent: { [weak self] in
                guard let self else { return false }
                return self.veraRefreshGen == gen && self.veraTag(self.viewer) == whoTag && self.viewer?.id == who
            },
            ask: { [weak self] in
                guard let self else { return nil }
                return await self.dxForViewer(who, "phone.veraMoodRows") as? JSON
            },
            onRawRows: { [weak self] rawRows in
                guard let self else { return }
                for r in rawRows { self.recordAdultMarkers(from: r.objects("items")) }
            },
            onFinalRows: { [weak self] rawRows in
                guard let self else { return }
                self.saveHomeRow(key: "x.moods", who: who, row: rawRows.isEmpty ? nil : rawRows)
            }
        )
    }

    func refreshMyList(gen: Int, whoTag: String?) async {
        if let list = await dx("phone.myList") as? [Any] {
            guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
            myList = list.compactMap { $0 as? JSON }.map(ListRow.init)
            cache.set(Json.encode(list), forKey: "x.myList")
            if let whoTag { cache.set(whoTag, forKey: "x.cacheViewer") }
        }
    }

    func refreshAiring(gen: Int, whoTag: String?) async {
        if let list = await dx("phone.airing") as? [Any] {
            guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
            airing = list.compactMap { $0 as? JSON }.map(Airing.init)
            cache.set(Json.encode(list), forKey: "x.airing")
            if let whoTag { cache.set(whoTag, forKey: "x.cacheViewer") }
        }
        // Vera: a list still being built (just after a profile switch) comes when it's done (vera/patch.mjs section 29)
        veraAiringTask?.cancel()
        veraAiringTask = Task {
            for _ in 0..<8 {
                if Task.isCancelled || gen != veraRefreshGen || veraTag(viewer) != whoTag { return }
                if let list = await dx("phone.veraAiringLater") as? [Any] {
                    if Task.isCancelled || gen != veraRefreshGen || veraTag(viewer) != whoTag { return }
                    airing = list.compactMap { $0 as? JSON }.map(Airing.init)
                    cache.set(Json.encode(list), forKey: "x.airing")
                    if let whoTag { cache.set(whoTag, forKey: "x.cacheViewer") }
                    return
                }
            }
        }
    }

    func refreshBillboard(gen: Int, whoTag: String?) async {
        // the billboard fetches from the internet: it can take a few seconds
        // Vera (REV 90): always overwrite when viewer or Kids flag changed so Adult billboard never sticks on Kids Home
        if veraBillboardViewer != whoTag {
            billboard = []
            homeLane.billboardReady = false
        }
        var reply: [Any]?
        var disabled = false
        for attempt in 0..<5 {
            guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
            let ans = await dx("phone.billboard") as? [Any]
            guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
            if let ans, !ans.isEmpty {
                reply = ans
                break
            }
            let enabled = await dx("phone.veraBillboardEnabled") as? Bool
            guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
            if enabled == false {
                disabled = true
                reply = ans ?? []
                break
            }
            reply = ans
            // Don't stall when there is no enabled flag (e.g. empty/fixture account with empty billboard)
            if enabled == nil { break }
            if attempt < 4 { try? await Task.sleep(for: .milliseconds(1500)) }
        }
        guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
        guard let list = reply else {
            homeLane.billboardReady = true
            return
        }
        let objects = list.compactMap { $0 as? JSON }
        recordAdultMarkers(from: objects)
        let mapped = objects.map(Title.init)
        if !mapped.isEmpty || billboard.isEmpty || veraBillboardViewer != whoTag || disabled {
            homeLane.billboardGen += 1
            let bGen = homeLane.billboardGen
            homeLane.billboardLaterTask?.cancel()
            billboard = mapped
            veraBillboardViewer = whoTag
            homeLane.billboardReady = true
            cache.set(Json.encode(list), forKey: "x.billboard")
            if let whoTag { cache.set(whoTag, forKey: "x.billboardViewer") }
            if !mapped.isEmpty {
                pollBillboardLater(gen: gen, bGen: bGen, whoTag: whoTag)
            }
        } else {
            homeLane.billboardReady = true
        }
    }

    private func pollBillboardLater(gen: Int, bGen: Int, whoTag: String?) {
        homeLane.billboardLaterTask?.cancel()
        homeLane.billboardLaterTask = Task {
            for _ in 0..<6 {
                guard !Task.isCancelled, gen == veraRefreshGen, homeLane.billboardGen == bGen, veraTag(viewer) == whoTag else { return }
                guard let reply = await dx("phone.veraBillboardLater") as? JSON else { return }
                guard !Task.isCancelled, gen == veraRefreshGen, homeLane.billboardGen == bGen, veraTag(viewer) == whoTag else { return }
                let items = reply.objects("items")
                if !items.isEmpty {
                    recordAdultMarkers(from: items)
                    billboard = items.map(Title.init)
                    veraBillboardViewer = whoTag
                    homeLane.billboardReady = true
                    cache.set(Json.encode(items), forKey: "x.billboard")
                    if let whoTag { cache.set(whoTag, forKey: "x.billboardViewer") }
                }
                if reply.bool("done") { return }
            }
        }
    }

    private func upgradeBillboard(gen: Int, whoTag: String?) {
        homeLane.billboardUpgradeTask?.cancel()
        homeLane.billboardUpgradeTask = Task {
            guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
            guard let list = await dx("phone.veraUpgradeBillboard") as? [Any], !list.isEmpty else { return }
            guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
            let objects = list.compactMap { $0 as? JSON }
            recordAdultMarkers(from: objects)
            let mapped = objects.map(Title.init)
            guard !mapped.isEmpty else { return }
            homeLane.billboardGen += 1
            let bGen = homeLane.billboardGen
            billboard = mapped
            veraBillboardViewer = whoTag
            homeLane.billboardReady = true
            cache.set(Json.encode(list), forKey: "x.billboard")
            if let whoTag { cache.set(whoTag, forKey: "x.billboardViewer") }
            pollBillboardLater(gen: gen, bGen: bGen, whoTag: whoTag)
        }
    }

    func refreshForYou(gen: Int, whoTag: String?) async {
        let who = viewer?.id ?? ""
        let askedLimits = homeLane.limits.now(who: who)
        for _ in 0..<36 {
            if Task.isCancelled || gen != veraRefreshGen || veraTag(viewer) != whoTag { return }
            if let answer = await dx("phone.forYou") as? JSON {
                guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
                guard homeLane.limits.holds(who: who, asked: askedLimits) else { return }
                recordAdultMarkers(from: answer.objects("items"))
                let row = ListRow(answer)
                let kept = row.items.isEmpty ? nil : row
                forYou = kept
                if !who.isEmpty { homeLane.forYouTagged = (who, kept) }
                saveHomeRow(key: "x.forYou", who: who, row: kept != nil ? answer : nil)
                break
            }
            try? await Task.sleep(for: .seconds(1.5))
        }
        guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
        if let freshAnswer = await dx("phone.veraNewForYou") as? JSON {
            guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
            guard homeLane.limits.holds(who: who, asked: askedLimits) else { return }
            recordAdultMarkers(from: freshAnswer.objects("items"))
            let row = ListRow(freshAnswer)
            let kept = row.items.isEmpty ? nil : row
            if !who.isEmpty { homeLane.fresh = (who, kept) }
            saveHomeRow(key: "x.fresh", who: who, row: kept != nil ? freshAnswer : nil)
        } else if !who.isEmpty, homeLane.fresh?.who != who {
            homeLane.fresh = (who, nil)
        }
        upgradeBillboard(gen: gen, whoTag: whoTag)
    }

    /** Pull-to-refresh on Home: clears active profile's Home caches, reloads catalogs, and takes fresh rows whole */
    func pullRefreshHome() async {
        guard !homeLane.refreshing else { return }
        let gen = veraRefreshGen
        let whoTag = veraTag(viewer)
        homeLane.refreshing = true
        homeLane.pulled = true
        homeLane.allowedSignature = ""
        homeLane.allowedFailed = false
        defer {
            if veraRefreshGen == gen {
                homeLane.refreshing = false
                homeLane.pulled = false
            }
        }
        _ = await dx("phone.veraSoftRefresh")
        guard !Task.isCancelled, veraRefreshGen == gen, veraTag(viewer) == whoTag else { return }
        await loadHome()
        refreshExtras()
        // Allow fresh answers to arrive before ending pulled state
        try? await Task.sleep(for: .milliseconds(800))
    }

    func stopBillboardRotation(scope: HomeViewerScope) async {
        guard sameHomeViewer(scope) else { return }
        homeLane.billboardSeconds = 0
        cache.set(0, forKey: "x.billboardSeconds")
        await saveSetting("billboardInterval", json: "0")
        if sameHomeViewer(scope) {
            show("Billboard rotation turned off")
        }
    }

    func removeFromContinue(_ id: String) { Task { await ask("dismiss", ["id": id]) } }

    // MARK: - Home viewer guard, live marks, hold menu, row menu, and quiet layout editing (lane 1, part 2)

    enum HomeWatchedOutcome: Equatable {
        case done
        case openTitle
        case failed
    }

    /** Current viewer scope when known; nil until `viewer` is populated (rejects writes & Undo when nobody is known yet) */
    var currentHomeViewer: HomeViewerScope? {
        guard let v = viewer, !v.id.isEmpty, let tag = veraTag(v) else { return nil }
        return HomeViewerScope(id: v.id, tag: tag, account: account?.accountKey ?? "")
    }

    /** Who a change is for; says so when nobody is known yet, rather than doing nothing */
    func homeViewerOrSay() -> HomeViewerScope? {
        if let scope = currentHomeViewer { return scope }
        show("Vera isn't ready yet. Try again in a moment.")
        return nil
    }

    func sameHomeViewer(_ scope: HomeViewerScope?) -> Bool {
        guard let scope, let cur = currentHomeViewer else { return false }
        return cur == scope
    }

    /** Calls `dx` with a required viewer id so `vera/bridge/engine-rpc.js` enforces `veraProfileSettled()` and rejects stale writes */
    @discardableResult
    func dxForViewer(_ who: String?, _ method: String, _ args: Any...) async -> Any? {
        guard let who, !who.isEmpty else { return nil }
        return await ask("dx", ["method": method, "args": args, "viewer": who])
    }

    /**
     * Queues a title id for batched `phone.veraSearchMarks` lookup (used by Home and Search hold menus). iOS builds a hold
     * menu without waiting, so the marks are asked for as the poster shows, where Android asks as it is held.
     */
    func ensureHomeMarks(for id: String, force: Bool = false) {
        guard !id.isEmpty, currentHomeViewer != nil else { return }
        let now = HomeFailure.nowMs()
        if !force, let fetched = homeLane.marksFetchedAt[id], now - fetched < 3_000 { return }
        homeLane.pendingMarkIds.insert(id)
        scheduleHomeMarksBatch()
    }

    /** A fresh batched `phone.veraSearchMarks` lookup for a set of title ids (e.g. returning to Home); [unknown]: only those never answered */
    func refreshHomeMarks(for ids: [String], unknown: Bool = false) {
        guard currentHomeViewer != nil else { return }
        let unique = ids.filter { !$0.isEmpty && !(unknown && homeLane.liveMarks[$0] != nil) }
        guard !unique.isEmpty else { return }
        homeLane.pendingMarkIds.formUnion(unique)
        scheduleHomeMarksBatch()
    }

    private func scheduleHomeMarksBatch() {
        guard homeLane.marksBatchTask == nil else { return }
        homeLane.marksBatchTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(30))
            guard let self, !Task.isCancelled else { return }
            self.homeLane.marksBatchTask = nil
            let batch = Array(self.homeLane.pendingMarkIds)
            self.homeLane.pendingMarkIds = []
            guard !batch.isEmpty else { return }
            await self.fetchHomeMarks(ids: batch)
        }
    }

    private func fetchHomeMarks(ids: [String]) async {
        guard let scope = currentHomeViewer else { return }
        let startedGen = homeLane.marksGen
        let chunkSize = 80
        // (still loading, or no answer: the page's profile isn't settled yet)
        var again: [String] = []
        for start in stride(from: 0, to: ids.count, by: chunkSize) {
            guard sameHomeViewer(scope), !Task.isCancelled else { return }
            let chunk = Array(ids[start..<min(start + chunkSize, ids.count)])
            guard let raw = await dxForViewer(scope.id, "phone.veraSearchMarks", chunk) as? JSON else {
                again += chunk
                continue
            }
            guard sameHomeViewer(scope), !Task.isCancelled else { return }
            let applied = homeLane.applyLiveMarks(raw, requestedIds: chunk, startedGen: startedGen, nowMs: HomeFailure.nowMs())
            if !applied { again += chunk }
        }
        if !again.isEmpty {
            if homeLane.marksRetryCount < 3 {
                homeLane.marksRetryCount += 1
                // (kept with what else is asked for meanwhile, so a second one waiting doesn't lose the first's)
                homeLane.pendingMarkIds.formUnion(again)
                homeLane.marksRetryTask?.cancel()
                homeLane.marksRetryTask = Task { [weak self] in
                    try? await Task.sleep(for: .milliseconds(1_200))
                    guard let self, !Task.isCancelled, self.sameHomeViewer(scope) else { return }
                    self.scheduleHomeMarksBatch()
                }
            }
        } else {
            homeLane.marksRetryCount = 0
        }
    }

    func homeMarkWatched(scope: HomeViewerScope?, title: Title, watched: Bool, undo: Bool = false) async -> HomeWatchedOutcome {
        guard let scope, sameHomeViewer(scope) else { return .failed }
        let key = HomeTitleFilter.key(title)
        let previous = homeLane.watchedOverrides[key]
        let previousLive = homeLane.liveMarks[title.id]
        homeLane.watchedOverrides[key] = watched
        homeLane.noteMarkMutation(id: title.id, watched: watched)
        let item: JSON = ["id": title.id, "type": title.type, "name": title.name, "poster": title.poster ?? ""]
        let reply = await dxForViewer(scope.id, "phone.veraSearchWatched", item, watched, scope.id, undo) as? JSON
        guard sameHomeViewer(scope) else { return .failed }
        if let reply {
            if reply.bool("direct") {
                // (marks asked for while it was being done may say the old thing)
                homeLane.noteMarkMutation(id: title.id, watched: watched)
                return .done
            }
            if let direct = reply["direct"] as? Bool, !direct {
                if let previous { homeLane.watchedOverrides[key] = previous } else { homeLane.watchedOverrides.removeValue(forKey: key) }
                if let previousLive { homeLane.liveMarks[title.id] = previousLive } else { homeLane.liveMarks.removeValue(forKey: title.id) }
                return .openTitle
            }
        }
        if let previous { homeLane.watchedOverrides[key] = previous } else { homeLane.watchedOverrides.removeValue(forKey: key) }
        if let previousLive { homeLane.liveMarks[title.id] = previousLive } else { homeLane.liveMarks.removeValue(forKey: title.id) }
        return .failed
    }

    func homeKeepInList(scope: HomeViewerScope?, title: Title, add: Bool) async -> Bool {
        guard let scope, sameHomeViewer(scope) else { return false }
        let key = HomeTitleFilter.key(title)
        let previous = homeLane.libraryOverrides[key]
        let previousLive = homeLane.liveMarks[title.id]
        homeLane.libraryOverrides[key] = add
        homeLane.noteMarkMutation(id: title.id, inList: add)
        let item: JSON = [
            "id": title.id,
            "type": title.type,
            "name": title.name,
            "poster": title.poster ?? "",
            "background": title.background ?? "",
        ]
        let reply = await dxForViewer(scope.id, "phone.veraSearchList", item, add, scope.id) as? JSON
        guard sameHomeViewer(scope) else { return false }
        if let reply, reply.bool("ok") {
            homeLane.noteMarkMutation(id: title.id, inList: add)
            return true
        }
        if let previous { homeLane.libraryOverrides[key] = previous } else { homeLane.libraryOverrides.removeValue(forKey: key) }
        if let previousLive { homeLane.liveMarks[title.id] = previousLive } else { homeLane.liveMarks.removeValue(forKey: title.id) }
        return false
    }

    func homeHideTitle(scope: HomeViewerScope?, title: Title, hidden: Bool) async -> Bool {
        guard let scope, sameHomeViewer(scope) else { return false }
        let key = HomeTitleFilter.key(title)
        let wasGone = homeLane.gone.contains(key)
        if hidden { homeLane.gone.insert(key) } else { homeLane.gone.remove(key) }
        let reply = await dxForViewer(scope.id, "phone.veraHide", title.type, title.id, title.name, title.poster ?? "", hidden) as? JSON
        guard sameHomeViewer(scope) else { return false }
        guard let reply, let settled = reply["hidden"] as? Bool, settled == hidden else {
            if wasGone { homeLane.gone.insert(key) } else { homeLane.gone.remove(key) }
            return false
        }
        if var rules = homeLane.rules {
            if hidden { rules.hidden.insert(key) } else { rules.hidden.remove(key) }
            homeLane.rules = rules
        }
        return true
    }

    func homeLikeVibe(scope: HomeViewerScope?, title: Title) {
        guard let scope, sameHomeViewer(scope), !kidsNow, title.id.hasPrefix("tt") else { return }
        veraNoteSignal(kind: "like", type: title.type, id: title.id, name: title.name)
    }

    func homeRemoveContinue(scope: HomeViewerScope?, id: String) async -> Bool {
        guard let scope, sameHomeViewer(scope) else { return false }
        let removed = continueWatching.enumerated().filter { $0.element.title.id == id }
        homeLane.dismissStarted(id)
        continueWatching.removeAll { $0.title.id == id }
        defer { homeLane.dismissEnded(id) }
        let reply = await dxForViewer(scope.id, "phone.veraContinueDismiss", id, scope.id) as? JSON
        guard sameHomeViewer(scope) else { return false }
        if let reply, reply.bool("ok") {
            continueWatching.removeAll { $0.title.id == id }
            return true
        }
        for (index, item) in removed where !continueWatching.contains(where: { $0.title.id == item.title.id }) {
            continueWatching.insert(item, at: min(index, continueWatching.count))
        }
        return false
    }

    func homeLocked() async -> Bool? {
        await dx("phone.veraLocked") as? Bool
    }

    func homeUnlock(pin: String?) async -> JSON? {
        if let pin { return await dx("phone.veraUnlock", pin) as? JSON }
        return await dx("phone.veraUnlock") as? JSON
    }

    func homeMoodsState(who: String? = nil) async -> JSON? {
        await dxForViewer(who ?? viewer?.id, "phone.veraMoodsState") as? JSON
    }

    private func reloadHomeLayoutAfterSaveFailure(scope: HomeViewerScope, gen: Int) async {
        guard homeLane.layoutSaveGen == gen, sameHomeViewer(scope) else { return }
        if let l = await dxForViewer(scope.id, "phone.layout") as? JSON {
            guard homeLane.layoutSaveGen == gen, sameHomeViewer(scope) else { return }
            let restored = HomeLayout(l)
            layout = restored
            rows = restored.arrange(allRows)
            homeLane.quietHome.arranged(restored)
            cache.set(Json.encode(l), forKey: "x.layout")
            cache.set(scope.tag, forKey: "x.cacheViewer")
        }
    }

    /** Optimistically saves Home layout with debounced `phone.veraSaveLayout` (no full Home refetch storm) */
    func saveHomeLayoutQuiet(_ next: HomeLayout, scope: HomeViewerScope? = nil) {
        guard let active = scope ?? currentHomeViewer, sameHomeViewer(active) else { return }
        homeLane.layoutSaveGen += 1
        let gen = homeLane.layoutSaveGen
        layout = next
        rows = next.arrange(allRows)
        homeLane.quietHome.arranged(next)
        let data: JSON = ["order": next.order, "hidden": Array(next.hidden), "names": next.names]
        cache.set(Json.encode(data), forKey: "x.layout")
        cache.set(active.tag, forKey: "x.cacheViewer")
        homeLane.pendingLayoutSave = (active, data)
        homeLane.layoutSaveTask?.cancel()
        homeLane.layoutSaveTask = Task {
            try? await Task.sleep(for: .milliseconds(180))
            guard !Task.isCancelled, homeLane.layoutSaveGen == gen else { return }
            homeLane.pendingLayoutSave = nil
            guard sameHomeViewer(active) else { return }
            homeLane.layoutSaveStarted(active)
            defer { homeLane.layoutSaveEnded(active) }
            let res = await dxForViewer(active.id, "phone.veraSaveLayout", data) as? JSON
            if res?.bool("ok") != true {
                await reloadHomeLayoutAfterSaveFailure(scope: active, gen: gen)
            }
        }
    }

    func flushHomeLayoutSave() {
        guard let pending = homeLane.pendingLayoutSave else { return }
        let gen = homeLane.layoutSaveGen
        homeLane.pendingLayoutSave = nil
        homeLane.layoutSaveTask?.cancel()
        homeLane.layoutSaveTask = nil
        guard sameHomeViewer(pending.scope) else { return }
        homeLane.layoutSaveTask = Task {
            guard homeLane.layoutSaveGen == gen, sameHomeViewer(pending.scope) else { return }
            homeLane.layoutSaveStarted(pending.scope)
            defer { homeLane.layoutSaveEnded(pending.scope) }
            let res = await dxForViewer(pending.scope.id, "phone.veraSaveLayout", pending.data) as? JSON
            if res?.bool("ok") != true {
                await reloadHomeLayoutAfterSaveFailure(scope: pending.scope, gen: gen)
            }
        }
    }

    func moveHomeRow(key: String, by delta: Int, visibleKeys: [String]) {
        guard let scope = homeViewerOrSay() else { return }
        guard let from = visibleKeys.firstIndex(of: key) else { return }
        let to = from + delta
        guard visibleKeys.indices.contains(to) else { return }
        var reordered = visibleKeys
        reordered.insert(reordered.remove(at: from), at: to)
        var next = layout
        next.order = HomeRowOrder.mergeOrder(existingOrder: layout.order, visibleKeys: reordered)
        saveHomeLayoutQuiet(next, scope: scope)
    }

    func hideHomeRow(key: String, name: String) {
        guard let scope = homeViewerOrSay() else { return }
        var next = layout
        next.hidden.insert(key)
        saveHomeLayoutQuiet(next, scope: scope)
        VeraHaptics.confirm()
        show("\(name) hidden") { [weak self] in
            guard let self, self.sameHomeViewer(scope) else { return }
            var back = self.layout
            back.hidden.remove(key)
            self.saveHomeLayoutQuiet(back, scope: scope)
        }
    }

    func saveLayout(_ layout: HomeLayout) {
        saveHomeLayoutQuiet(layout)
    }
}
