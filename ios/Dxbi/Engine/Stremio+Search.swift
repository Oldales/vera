import Foundation
import Network
import Observation

/** A person shortcut above typed results (from TMDB via `phone.veraSearchShortcuts`) */
struct SearchPersonShortcut: Identifiable, Hashable {
    var tmdbId: Int?
    var name: String
    var role: String
    var photo: URL?

    var id: String { tmdbId.map { "p:\($0)" } ?? "n:\(name)" }

    var initials: String {
        let words = name.split(whereSeparator: \.isWhitespace).prefix(2)
        return words.compactMap { $0.first.map { String($0).uppercased() } }.joined()
    }

    init(tmdbId: Int? = nil, name: String, role: String = "Person", photo: URL? = nil) {
        self.tmdbId = tmdbId
        self.name = name
        self.role = role
        self.photo = photo
    }

    init?(_ o: JSON) {
        let name = o.string("name").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { return nil }
        let rawId = o.int("id")
        tmdbId = rawId > 0 ? rawId : nil
        self.name = name.unescaped
        role = o.text("role") ?? "Person"
        photo = o.text("photo").flatMap(URL.init(string:))
    }
}

/** A genre known to Search (from `phone.veraSearchConfig`) */
struct SearchGenreShortcut: Identifiable, Hashable {
    var id: String
    var name: String

    init(id: String, name: String) {
        self.id = id
        self.name = name
    }

    init?(_ o: JSON) {
        let id = o.string("id")
        let name = o.string("name").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty, !name.isEmpty else { return nil }
        self.id = id
        self.name = name
    }
}

/** One saved recent search for the current viewer */
struct SearchRecent: Identifiable, Hashable {
    var query: String
    var poster: String?
    var id: String { query.lowercased() }
}

/** Decade steps for Search's filter slider, matching Android (`SearchSessionReducer.kt`) */
enum SearchDecades {
    enum DragEnd: Equatable { case lo, hi }

    static let all = [1900, 1930, 1940, 1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020]

    static func name(_ decade: Int) -> String { decade <= 1920 ? "Older" : "\(decade)s" }

    static func set(from lo: Int, to hi: Int) -> Set<Int> {
        let a = max(0, min(lo, all.count - 1))
        let b = max(a, min(hi, all.count - 1))
        return (a == 0 && b == all.count - 1) ? [] : Set(all[a...b])
    }

    static func range(of decades: Set<Int>) -> (lo: Int, hi: Int) {
        guard let low = decades.min(), let high = decades.max() else { return (0, all.count - 1) }
        let lo = all.firstIndex(of: low < 1930 ? 1900 : low) ?? 0
        let hi = all.firstIndex(of: high < 1930 ? 1900 : high) ?? (all.count - 1)
        return (min(lo, hi), max(lo, hi))
    }

    /** A drag moves the slider only when it goes sideways: up or down scrolls the sheet the slider is in */
    static func isSlide(_ moved: CGSize) -> Bool { abs(moved.width) > abs(moved.height) }

    /** Picks which thumb a drag should move, even when both thumbs coincide at an edge (e.g. 2020s) */
    static func pickDragEnd(lo: Int, hi: Int, startStep: Int, dragDeltaX: CGFloat) -> DragEnd {
        if lo == hi {
            if lo >= all.count - 1 { return .lo }
            if hi <= 0 { return .hi }
            return dragDeltaX < 0 ? .lo : .hi
        }
        return abs(startStep - lo) <= abs(startStep - hi) ? .lo : .hi
    }

    static func applyDrag(end: DragEnd, lo: Int, hi: Int, step: Int) -> (lo: Int, hi: Int) {
        let clamped = max(0, min(all.count - 1, step))
        switch end {
        case .lo: return (min(clamped, hi), hi)
        case .hi: return (lo, max(clamped, lo))
        }
    }

    /** Chip text: "1990s", "1990s–2010s", "Older–1960s"; nil when any */
    static func chipLabel(for decades: Set<Int>) -> String? {
        guard let low = decades.min(), let high = decades.max() else { return nil }
        let a = name(low)
        let b = name(high)
        return a == b ? a : "\(a)–\(b)"
    }

    /** Slider header value: "Any", "1990s", or "1990s – 2010s" */
    static func sliderLabel(lo: Int, hi: Int) -> String {
        let a = max(0, min(lo, all.count - 1))
        let b = max(a, min(hi, all.count - 1))
        if a == 0 && b == all.count - 1 { return "Any" }
        if a == b { return name(all[a]) }
        return "\(name(all[a])) – \(name(all[b]))"
    }
}

extension SearchChoices {
    /** What the count line calls typed results' order */
    var sortLabel: String { order == .rated && reverse ? "Lowest rated" : order.label }

    /** Direction note beside Highest rated in the Sort tab */
    var ratedDirectionLabel: String { reverse ? "Lowest first" : "Highest first" }

    /** Orders offered in the Sort tab: Highest rated needs TMDB ratings */
    static func orders(tmdb: Bool) -> [Order] {
        Order.allCases.filter { tmdb || $0 != .rated }
    }

    /** Whether Reset in the Filter & Sort sheet has anything to clear */
    var hasSheetChanges: Bool { count > 0 || order != .best || reverse }

    /** Clears filters while keeping the active type tab and sort order */
    var withoutFilters: SearchChoices {
        var next = cleared
        next.order = order
        next.reverse = reverse
        return next
    }

    /** Three-state genre toggle: off -> only -> hidden -> off */
    mutating func toggleGenre(_ name: String) {
        switch genres[name] {
        case nil: genres[name] = .only
        case .only: genres[name] = .hidden
        case .hidden: genres[name] = nil
        }
    }

    /** Selects a sort order; tapping Highest rated again flips direction */
    mutating func selectOrder(_ next: Order) {
        if order == next && next == .rated {
            reverse.toggle()
        } else {
            order = next
            reverse = false
        }
    }

    /** A fresh search from an empty box keeps only sort order and Hide watched */
    mutating func resetForNewQuery(homeType: String = "all") {
        type = homeType
        decades = []
        genres = [:]
        rating = 0
    }
}

extension FoundTitle {
    /** Kind badge/meta label matching Android (`searchKind` / `searchKindLabel`) */
    var kindLabel: String {
        if title.id.hasPrefix("kitsu:") || title.genres.contains("Anime") || genres.contains("Anime") {
            return "Anime"
        }
        return title.type == "movie" ? "Film" : "Series"
    }

    /** Micro badge on the All tab for non-film titles */
    var allTabBadge: String? {
        switch kindLabel {
        case "Anime": "ANIME"
        case "Series": "SERIES"
        default: nil
        }
    }

    /** Genres to show in the Top Result subtitle: TMDB genres first, else addon genres */
    var displayGenres: [String] { genres.isEmpty ? title.genres : genres }

    /** Short year string (e.g. "2024" from "2024" or "2021-") */
    var shortYear: String? {
        guard let y = title.year?.trimmingCharacters(in: .whitespaces), !y.isEmpty else { return nil }
        return y
    }
}

private final class SearchPathWatcher: @unchecked Sendable {
    private let monitor = NWPathMonitor()

    init(onUpdate: @escaping @Sendable (Bool) -> Void) {
        monitor.pathUpdateHandler = { path in
            onUpdate(path.status != .satisfied)
        }
        monitor.start(queue: DispatchQueue(label: "com.oldales.vera.search.net"))
    }

    deinit {
        monitor.cancel()
    }
}

/** Search's own state (LaneState, Stremio.swift) */
@MainActor
@Observable
final class SearchLane: LaneState {
    /** How many recent searches are kept per viewer, newest first */
    static let maxRecents = 10

    /** How many times a search was asked for from another page: the Search tab comes forward, at its first screen */
    fileprivate(set) var asked = 0

    // MARK: - Typed search state (viewer-scoped, cleared in `forget()`)

    private(set) var activeQuery = ""
    private(set) var found: SearchFound?
    private(set) var page: SearchPage?
    /** Relaxed suggestions from `searchPage` when current filters/type leave 0 matches (viewer safety always applied) */
    private(set) var fallbackSuggestions: [FoundTitle] = []
    private(set) var choices = SearchChoices()
    private(set) var closeTo: [Title] = []
    private(set) var people: [SearchPersonShortcut] = []
    private(set) var configGenres: [SearchGenreShortcut] = []
    private(set) var hasTmdb = true
    private(set) var usingShared = false
    private(set) var sharedPending = false
    private(set) var recovering = false
    private(set) var isOffline = false
    private(set) var recents: [SearchRecent] = []
    /** True once a Discover request (such as a genre shortcut) is in flight so `discoverStart()` won't overwrite it */
    var discoverRequested = false
    /** Last Browse route link loaded by `BrowseView` so Back from a title page keeps the list in place */
    var lastBrowseLink: String?

    @ObservationIgnored private let shared: VeraShared
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private var viewerId: String?
    @ObservationIgnored private var viewerTag: String?
    @ObservationIgnored private var lastWords = ""
    @ObservationIgnored private var searchGeneration = 0
    @ObservationIgnored private var pageGeneration = 0
    @ObservationIgnored private var searchTask: Task<Void, Never>?
    @ObservationIgnored private var pageTask: Task<Void, Never>?
    @ObservationIgnored private var closeToTask: Task<Void, Never>?
    @ObservationIgnored private var shortcutsTask: Task<Void, Never>?
    @ObservationIgnored private var configTask: Task<Void, Never>?
    @ObservationIgnored private var pathWatcher: SearchPathWatcher?
    @ObservationIgnored private weak var retryHost: Stremio?
    @ObservationIgnored private var sawReconnectWhileLoading = false

    init(shared: VeraShared = .shared, defaults: UserDefaults = .standard) {
        self.shared = shared
        self.defaults = defaults
    }

    func forget() {
        searchTask?.cancel()
        pageTask?.cancel()
        closeToTask?.cancel()
        shortcutsTask?.cancel()
        configTask?.cancel()
        searchTask = nil
        pageTask = nil
        closeToTask = nil
        shortcutsTask = nil
        configTask = nil
        searchGeneration += 1
        pageGeneration += 1
        activeQuery = ""
        lastWords = ""
        found = nil
        page = nil
        fallbackSuggestions = []
        choices = SearchChoices()
        closeTo = []
        people = []
        configGenres = []
        hasTmdb = true
        usingShared = false
        sharedPending = false
        recovering = false
        sawReconnectWhileLoading = false
        recents = []
        discoverRequested = false
        lastBrowseLink = nil
        viewerId = nil
        viewerTag = nil
    }

    // MARK: - Viewer & config lifecycle

    func syncViewer(id: String?, tag: String?, stremio: Stremio?) {
        if let prev = viewerTag, prev != tag { forget() }
        viewerId = id
        viewerTag = tag
        recents = Self.loadRecents(for: id, from: defaults)
        if let stremio, stremio.ready, id != nil, configGenres.isEmpty {
            loadConfig(stremio: stremio)
        }
    }

    func loadConfig(stremio: Stremio) {
        let whoTag = viewerTag
        configTask?.cancel()
        configTask = Task { [weak self] in
            guard let raw = await stremio.dx("phone.veraSearchConfig", "movie") as? JSON else { return }
            guard let self, !Task.isCancelled, self.viewerTag == whoTag else { return }
            self.applyConfig(raw)
        }
    }

    func applyConfig(_ raw: JSON) {
        if !raw.isNull("keyed") {
            hasTmdb = raw.bool("keyed")
        } else if !raw.isNull("tmdb") {
            hasTmdb = raw.bool("tmdb")
        }
        let parsed = raw.objects("genres").compactMap(SearchGenreShortcut.init)
        if !parsed.isEmpty || !raw.isNull("genres") {
            configGenres = parsed
        }
        if !hasTmdb && choices.order == .rated {
            choices.order = .best
            choices.reverse = false
        }
    }

    // MARK: - Network monitor (auto-retry failed search when back online)

    func startMonitoring(stremio: Stremio) {
        retryHost = stremio
        guard pathWatcher == nil else { return }
        pathWatcher = SearchPathWatcher { [weak self] offline in
            Task { @MainActor [weak self] in
                self?.handleConnectivity(offline: offline)
            }
        }
    }

    func handleConnectivity(offline: Bool, stremio: Stremio? = nil) {
        let wasOffline = isOffline
        isOffline = offline
        guard wasOffline && !offline && !activeQuery.isEmpty else { return }
        if found?.state == .failed {
            sawReconnectWhileLoading = false
            retry(stremio: stremio ?? retryHost)
        } else if (sharedPending || found?.state == .loading) && !recovering {
            sawReconnectWhileLoading = true
        }
    }

    // MARK: - Typed search lifecycle

    func clearQuery() {
        searchTask?.cancel()
        pageTask?.cancel()
        closeToTask?.cancel()
        shortcutsTask?.cancel()
        searchGeneration += 1
        pageGeneration += 1
        activeQuery = ""
        lastWords = ""
        found = nil
        page = nil
        fallbackSuggestions = []
        closeTo = []
        people = []
        usingShared = false
        sharedPending = false
        recovering = false
        sawReconnectWhileLoading = false
    }

    func runTypedSearch(_ rawQuery: String, stremio: Stremio?, again: Bool = false, aiLists: Bool = false) {
        let trimmed = rawQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            clearQuery()
            return
        }
        let normalized = trimmed.lowercased()
        let startingFresh = lastWords.count < 2 && normalized.count >= 2
        if startingFresh {
            choices.resetForNewQuery()
        }
        lastWords = normalized
        activeQuery = trimmed

        searchTask?.cancel()
        pageTask?.cancel()
        closeToTask?.cancel()
        shortcutsTask?.cancel()
        searchGeneration += 1
        pageGeneration += 1
        let gen = searchGeneration
        let whoTag = viewerTag
        recovering = again
        sawReconnectWhileLoading = false

        if !again {
            closeTo = []
            people = []
            fallbackSuggestions = []
        }

        if let stremio, trimmed.count >= 2 {
            loadShortcuts(trimmed, stremio: stremio, generation: gen, viewerTag: whoTag)
        }

        guard shared.isHere else {
            usingShared = false
            sharedPending = false
            found = nil
            page = nil
            stremio?.search(trimmed)
            return
        }

        sharedPending = true
        if !again {
            found = nil
            page = nil
        }

        searchTask = Task { [weak self] in
            guard let self else { return }
            var receivedAny = false
            for await next in self.shared.search(trimmed, again: again, aiLists: aiLists) {
                guard !Task.isCancelled, gen == self.searchGeneration, self.viewerTag == whoTag else { return }
                receivedAny = true
                self.usingShared = true
                self.sharedPending = false
                self.found = next
                switch next.state {
                case .results:
                    self.closeTo = []
                    self.requestPage(for: next, generation: gen, viewerTag: whoTag)
                case .empty:
                    self.page = nil
                    self.fallbackSuggestions = []
                    self.loadCloseTo(trimmed, generation: gen, viewerTag: whoTag)
                case .failed:
                    self.page = nil
                    self.fallbackSuggestions = []
                    self.closeTo = []
                    self.shortcutsTask?.cancel()
                    self.people = []
                    if self.sawReconnectWhileLoading && !self.isOffline && !again {
                        self.sawReconnectWhileLoading = false
                        self.retry(stremio: stremio ?? self.retryHost)
                        return
                    }
                case .loading:
                    self.page = nil
                    self.fallbackSuggestions = []
                }
            }
            guard !Task.isCancelled, gen == self.searchGeneration, self.viewerTag == whoTag else { return }
            self.sharedPending = false
            if !receivedAny {
                self.usingShared = false
                self.found = nil
                self.page = nil
                self.recovering = false
                stremio?.search(trimmed)
            }
        }
    }

    func retry(stremio: Stremio?) {
        guard !activeQuery.isEmpty else { return }
        runTypedSearch(activeQuery, stremio: stremio, again: true)
    }

    func updateChoices(_ next: SearchChoices) {
        choices = next
        if let current = found, current.state == .results {
            requestPage(for: current, generation: searchGeneration, viewerTag: viewerTag)
        }
    }

    /** Re-runs `searchPage` on return from a title page so hidden/watched/kids rules hold on every read */
    func refreshPageIfNeeded() {
        guard usingShared, let current = found, current.state == .results else { return }
        requestPage(for: current, generation: searchGeneration, viewerTag: viewerTag)
    }

    private func requestPage(for current: SearchFound, generation gen: Int, viewerTag whoTag: String?) {
        pageTask?.cancel()
        pageGeneration += 1
        let pGen = pageGeneration
        let activeChoices = choices
        pageTask = Task { [weak self] in
            guard let self else { return }
            let nextPage = await self.shared.searchPage(current, activeChoices)
            guard !Task.isCancelled, gen == self.searchGeneration, pGen == self.pageGeneration, self.viewerTag == whoTag else { return }

            var relaxedItems: [FoundTitle] = []
            if nextPage.count == 0 && !current.titles.isEmpty && !current.waiting {
                let relaxedChoices: SearchChoices? = if activeChoices.count > 0 {
                    activeChoices.withoutFilters
                } else if activeChoices.type != "all" {
                    {
                        var allTypes = activeChoices
                        allTypes.type = "all"
                        return allTypes
                    }()
                } else {
                    nil
                }
                if let relaxedChoices {
                    let relaxedPage = await self.shared.searchPage(current, relaxedChoices)
                    guard !Task.isCancelled, gen == self.searchGeneration, pGen == self.pageGeneration, self.viewerTag == whoTag else { return }
                    let combined = [relaxedPage.top].compactMap { $0 } + relaxedPage.titles
                    let filtered = activeChoices.count == 0 && activeChoices.type != "all"
                        ? combined.filter { ($0.title.type == "movie" ? "movie" : "series") != activeChoices.type }
                        : combined
                    relaxedItems = Array(filtered.prefix(3))
                }
            }

            self.page = nextPage
            self.fallbackSuggestions = relaxedItems
        }
    }

    private func loadCloseTo(_ words: String, generation gen: Int, viewerTag whoTag: String?) {
        closeToTask?.cancel()
        closeToTask = Task { [weak self] in
            guard let self else { return }
            let near = await self.shared.closeTo(words)
            guard !Task.isCancelled, gen == self.searchGeneration, self.viewerTag == whoTag else { return }
            self.closeTo = Array(near.prefix(3))
        }
    }

    private func loadShortcuts(_ words: String, stremio: Stremio, generation gen: Int, viewerTag whoTag: String?) {
        shortcutsTask?.cancel()
        shortcutsTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(220))
            guard let self, !Task.isCancelled, gen == self.searchGeneration, self.viewerTag == whoTag else { return }
            guard let raw = await stremio.dx("phone.veraSearchShortcuts", words) as? JSON else { return }
            guard !Task.isCancelled, gen == self.searchGeneration, self.viewerTag == whoTag, self.found?.state != .failed else { return }
            self.applyShortcuts(raw, for: words)
        }
    }

    func applyShortcuts(_ raw: JSON, for words: String) {
        let tokens = words.lowercased().split { !$0.isLetter && !$0.isNumber }.map(String.init)
        people = raw.objects("people")
            .compactMap(SearchPersonShortcut.init)
            .filter { person in
                guard !tokens.isEmpty else { return false }
                let nameWords = person.name.lowercased().split { !$0.isLetter && !$0.isNumber }.map(String.init)
                return tokens.allSatisfy { token in nameWords.contains { $0.hasPrefix(token) } }
            }
    }

    // MARK: - Derived UI helpers (no second ranking or filtering)

    /** How many watched titles are hidden right now: always 0 when "Hide what I've watched" is off */
    var shownHiddenWatched: Int {
        choices.hideWatched ? (page?.hiddenWatched ?? 0) : 0
    }

    /** Whether the count line should still say "Searching…" (never true once `found.state == .empty`) */
    var isSearchingTitles: Bool {
        let count = page?.count ?? 0
        guard count == 0 else { return false }
        if sharedPending { return true }
        guard let found else { return true }
        return found.state == .loading || found.waiting || (found.state == .results && page == nil)
    }

    /** Whether `discoverStart()` may load the default catalog without overwriting an explicit Discover request */
    func shouldAutoStartDiscover(hasRequest: Bool) -> Bool {
        !hasRequest && !discoverRequested
    }

    /** Builds a Discover genre link from a matching-type catalog row (never falls back to another type) */
    static func genreDiscoverLink(from rows: [Row], type: String, genre: String) -> String? {
        guard let link = rows.first(where: { $0.type == type && $0.discover != nil })?.discover else { return nil }
        let clean = link.split(separator: "?", maxSplits: 1).first.map(String.init) ?? link
        let encoded = genre.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? genre
        return "\(clean)?genre=\(encoded)"
    }

    var visibleTypes: [(id: String, label: String)] {
        let movies = found?.titles.filter { $0.title.type == "movie" }.count ?? 0
        let series = found?.titles.filter { $0.title.type != "movie" }.count ?? 0
        var tabs: [(String, String)] = [("all", "All")]
        if movies > 0 || choices.type == "movie" { tabs.append(("movie", "Films")) }
        if series > 0 || choices.type == "series" { tabs.append(("series", "Series")) }
        return tabs
    }

    var matchingGenres: [SearchGenreShortcut] {
        let q = activeQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard q.count >= 2 else { return [] }
        return configGenres.filter { $0.name.localizedCaseInsensitiveContains(q) }
    }

    /** People shortcuts still useful to tap: hidden once the search box already holds their full name */
    var visiblePeople: [SearchPersonShortcut] {
        let q = activeQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        return people.filter { $0.name.caseInsensitiveCompare(q) != .orderedSame }
    }

    struct ActiveChip: Identifiable {
        var id: String
        var label: String
        var without: SearchChoices
    }

    var activeChips: [ActiveChip] {
        var list: [ActiveChip] = []
        if let decadeLabel = SearchDecades.chipLabel(for: choices.decades) {
            var without = choices
            without.decades = []
            list.append(ActiveChip(id: "decades", label: decadeLabel, without: without))
        }
        for name in choices.genres.keys.sorted() {
            guard let pick = choices.genres[name] else { continue }
            var without = choices
            without.genres[name] = nil
            let label = pick == .hidden ? "Not \(name)" : name
            list.append(ActiveChip(id: "genre:\(name)", label: label, without: without))
        }
        if choices.rating > 0 {
            var without = choices
            without.rating = 0
            list.append(ActiveChip(id: "rating", label: "\(choices.rating)+", without: without))
        }
        if choices.hideWatched {
            var without = choices
            without.hideWatched = false
            list.append(ActiveChip(id: "watched", label: "Hiding watched", without: without))
        }
        return list
    }

    /** Genres shown inside the Filter sheet's Genres sub-page: engine's genres plus any already chosen */
    var filterGenres: [(name: String, count: Int)] {
        let fromPage = page?.genres ?? []
        var counts: [String: Int] = [:]
        var order: [String] = []
        for item in fromPage {
            if counts[item.name] == nil { order.append(item.name) }
            counts[item.name] = item.count
        }
        for name in choices.genres.keys.sorted() where counts[name] == nil {
            order.append(name)
            counts[name] = 0
        }
        return order.map { ($0, counts[$0] ?? 0) }
    }

    /** Summary text on the Filter sheet's Genres row */
    var genresSummary: String {
        guard !choices.genres.isEmpty else { return "Any" }
        let parts = choices.genres.keys.sorted().compactMap { name -> String? in
            guard let pick = choices.genres[name] else { return nil }
            return pick == .hidden ? "not \(name)" : name
        }
        guard let first = parts.first else { return "Any" }
        let joined = ([first.prefix(1).uppercased() + first.dropFirst()] + parts.dropFirst()).joined(separator: ", ")
        return joined
    }

    // MARK: - Per-viewer Recents (keyed by viewer id; never shared across viewers)

    private static func recentKey(for viewerId: String?) -> String? {
        guard let id = viewerId, !id.isEmpty else { return nil }
        return "recentSearches.\(id)"
    }

    private static func loadRecents(for viewerId: String?, from defaults: UserDefaults) -> [SearchRecent] {
        guard let key = recentKey(for: viewerId), let raw = defaults.string(forKey: key), !raw.isEmpty else { return [] }
        if raw.hasPrefix("["), let array = Json.decode(raw) as? [Any] {
            return array.compactMap { entry -> SearchRecent? in
                guard let o = entry as? JSON else { return nil }
                let q = o.string("q").trimmingCharacters(in: .whitespacesAndNewlines)
                guard q.count >= 2 else { return nil }
                return SearchRecent(query: q, poster: o.text("poster"))
            }.prefix(maxRecents).map { $0 }
        }
        // Backwards compatibility with earlier newline-delimited recents
        return raw.split(separator: "\n")
            .map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { $0.count >= 2 }
            .prefix(maxRecents)
            .map { SearchRecent(query: $0, poster: nil) }
    }

    private func saveRecents(_ list: [SearchRecent], for viewerId: String?) {
        guard let key = Self.recentKey(for: viewerId) else { return }
        if list.isEmpty {
            defaults.removeObject(forKey: key)
            return
        }
        let encoded = list.map { entry -> JSON in
            ["q": entry.query, "poster": entry.poster ?? NSNull()]
        }
        defaults.set(Json.encode(encoded), forKey: key)
    }

    func recordRecent(_ rawQuery: String, opened: Title? = nil) {
        let q = rawQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard q.count >= 2, let id = viewerId, !id.isEmpty else { return }
        let shown = (opened != nil && opened!.name.caseInsensitiveCompare(q) == .orderedSame) ? opened!.name : q
        let next = ([SearchRecent(query: shown, poster: opened?.poster)] + recents.filter { $0.query.caseInsensitiveCompare(q) != .orderedSame })
            .prefix(Self.maxRecents)
        recents = Array(next)
        saveRecents(recents, for: id)
    }

    @discardableResult
    func clearRecents() -> (viewerId: String?, previous: [SearchRecent]) {
        let before = recents
        let id = viewerId
        recents = []
        saveRecents([], for: id)
        return (id, before)
    }

    func restoreRecents(_ previous: [SearchRecent], for expectedViewerId: String?) {
        guard let id = viewerId, id == expectedViewerId else { return }
        recents = Array(previous.prefix(Self.maxRecents))
        saveRecents(recents, for: id)
    }
}

/** Search, and browsing the addons' catalogs (lane 3) */
extension Stremio {
    func search(_ query: String) {
        searchRequestId += 1
        search = []
        searchLoading = true
        let reqId = searchRequestId
        let reqViewer = veraTag(viewer) ?? ""
        Task {
            await ask("load", ["field": "search", "model": "CatalogsWithExtra", "args": ["extra": [["search", query]]], "veraSearchRequest": reqId, "veraSearchViewer": reqViewer])
            guard reqId == searchRequestId, (veraTag(viewer) ?? "") == reqViewer else { return }
            await ask("loadRange", ["field": "search", "start": 0, "end": 20])
        }
    }

    /** A Discover link (a row's See All: #/discover/<addon>/<type>/<catalog>?genre=…) */
    func discover(link: String) {
        guard let m = link.wholeMatch(of: /#\/discover\/([^\/]+)\/([^\/]+)\/([^\/?]+)(?:\?(.*))?/) else { return }
        let decode = { (s: Substring) in String(s).removingPercentEncoding ?? String(s) }
        var extra: [[String]] = []
        for pair in (m.output.4 ?? "").split(separator: "&") where pair.contains("=") {
            let kv = pair.split(separator: "=", maxSplits: 1)
            extra.append([decode(kv[0]), decode(kv[1])])
        }
        discover(base: decode(m.output.1), type: decode(m.output.2), catalog: decode(m.output.3), extra: extra)
    }

    func discover(base: String, type: String, catalog: String, extra: [[String]] = []) {
        searchLane.discoverRequested = true
        let request: JSON = ["base": base, "path": ["resource": "catalog", "type": type, "id": catalog, "extra": extra] as JSON]
        Task { await ask("load", ["field": "discover", "model": "CatalogWithFilters", "args": ["request": request]]) }
    }

    /** The same catalog with another genre (nil: all) */
    func discoverGenre(_ genre: String?) {
        guard let request = discover?.request, let path = request.object("path") else { return }
        var extra = ((path["extra"] as? [Any]) ?? []).compactMap { $0 as? [String] }.filter { $0.first != "genre" }
        if let genre { extra.append(["genre", genre]) }
        discover(base: request.string("base"), type: path.string("type"), catalog: path.string("id"), extra: extra)
    }

    func discoverMore() {
        Task { await ask("dispatch", ["field": "discover", "action": ["action": "CatalogWithFilters", "args": ["action": "LoadNextPage"]] as JSON]) }
    }

    /** Discover opened for the first time: Stremio's first catalog (Popular movies) */
    func discoverStart() {
        guard searchLane.shouldAutoStartDiscover(hasRequest: discover?.request != nil) else { return }
        if let link = allRows.first(where: { $0.type == "movie" })?.discover ?? allRows.first?.discover { discover(link: link) }
    }

    func hasDiscoverCatalog(for type: String) -> Bool {
        allRows.contains { $0.type == type && $0.discover != nil }
    }

    /** Opens a genre in Discover (from a typed search genre shortcut); returns false if no matching-type catalog exists */
    @discardableResult
    func discoverForGenre(type: String, genre: String) -> Bool {
        guard let link = SearchLane.genreDiscoverLink(from: allRows, type: type, genre: genre) else { return false }
        discover(link: link)
        return true
    }

    func searchFor(_ text: String) {
        pendingSearch = text
        searchLane.asked += 1
    }

    /** Notes a title opened from search for For You personalization (fire-and-forget) */
    func noteSearchOpen(_ title: Title) {
        guard let id = viewer?.id, !id.isEmpty else { return }
        Task { await dx("phone.veraNoteSignal", id, "searchOpen", title.type, title.id, title.name) }
    }
}
