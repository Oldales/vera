import Foundation
import Observation

// Library's pure model and rules (matching Android's VeraLibraryModel.kt, VeraLibraryCategoryRules.kt and VeraLibraryGroups.kt).

/** One title in the viewer's Library, as phone.veraLibrarySearch returns it */
struct LibraryItem: Identifiable, Hashable {
    var id: String
    var type: String
    var name: String
    var poster: String?
    var background: String?
    var logo: String?
    var wide = false
    var year: String?
    var watched = false
    var started = false
    var progress: Double = 0
    var last: Int64 = 0
    var added: Int64 = 0
    var times: Int = 0
    var savedVideoId: String?
    var isAdult = false

    /** The title's one watch status (watched first, then started), so the status tabs never share a title */
    var status: LibraryStatus {
        if watched { return .watched }
        if started { return .started }
        return .unwatched
    }

    var title: Title {
        var t = Title(id: id, type: type, name: name)
        t.poster = poster
        t.background = background
        t.logo = logo
        t.wide = wide
        t.year = year
        t.inLibrary = true
        t.watched = watched
        return t
    }

    /** Minimal payload for phone.veraSearchWatched / phone.veraSearchList (never holds addon URLs or headers) */
    var bridgePayload: JSON {
        var o: JSON = [
            "id": id,
            "type": type,
            "name": name,
            "shape": wide ? "landscape" : "poster",
            "watched": watched,
            "inLibrary": true,
            "started": started,
            "progress": progress,
            "last": last,
            "added": added,
            "times": times,
        ]
        if let poster { o["poster"] = poster }
        if let year { o["year"] = year }
        if let savedVideoId { o["savedVideoId"] = savedVideoId }
        if isAdult { o["adult"] = true }
        return o
    }

    /** What is kept on disk for fast reload: no stream URLs/headers or credential-bearing artwork URLs, keeps adult flag */
    var diskPayload: JSON {
        var o = bridgePayload
        if let safePoster = Self.safeDiskURL(poster) { o["poster"] = safePoster } else { o.removeValue(forKey: "poster") }
        if let safeBackground = Self.safeDiskURL(background) { o["background"] = safeBackground }
        if let safeLogo = Self.safeDiskURL(logo) { o["logo"] = safeLogo }
        return o
    }

    private static let secretQueryParams: Set<String> = [
        "token", "key", "apikey", "api_key", "auth", "sig", "signature", "password", "passwd", "access_token", "secret",
    ]

    /** Omits any artwork URL that carries embedded userinfo credentials or secret-looking query parameters */
    static func safeDiskURL(_ raw: String?) -> String? {
        guard let raw, !raw.isEmpty else { return nil }
        if raw.hasPrefix("drawn:") { return raw }
        guard let comps = URLComponents(string: raw) else { return nil }
        if comps.user != nil || comps.password != nil { return nil }
        if let items = comps.queryItems, items.contains(where: { secretQueryParams.contains($0.name.lowercased()) }) {
            return nil
        }
        return raw
    }

    init(
        id: String,
        type: String,
        name: String,
        poster: String? = nil,
        background: String? = nil,
        logo: String? = nil,
        wide: Bool = false,
        year: String? = nil,
        watched: Bool = false,
        started: Bool = false,
        progress: Double = 0,
        last: Int64 = 0,
        added: Int64 = 0,
        times: Int = 0,
        savedVideoId: String? = nil,
        isAdult: Bool = false
    ) {
        self.id = id
        self.type = type
        self.name = name
        self.poster = poster
        self.background = background
        self.logo = logo
        self.wide = wide
        self.year = year
        self.watched = watched
        self.started = started
        self.progress = min(max(progress, 0), 1)
        self.last = last
        self.added = added
        self.times = times
        self.savedVideoId = savedVideoId
        self.isAdult = isAdult
    }

    init?(_ o: JSON) {
        let id = o.string("id")
        let type = o.string("type")
        guard !id.isEmpty, !type.isEmpty else { return nil }
        self.id = id
        self.type = type
        self.name = o.string("name").unescaped
        self.poster = o.text("poster")
        self.background = o.text("background")
        self.logo = o.text("logo")
        self.wide = o.string("shape") == "landscape"
        self.year = o.text("year")
        self.watched = o.bool("watched")
        self.started = o.bool("started")
        self.progress = min(max(o.double("progress"), 0), 1)
        self.last = Self.int64(o["last"])
        self.added = Self.int64(o["added"])
        self.times = o.int("times")
        self.savedVideoId = o.text("savedVideoId")
        self.isAdult = LibrarySafety.isAdult(o)
    }

    init(_ title: Title) {
        self.init(
            id: title.id,
            type: title.type,
            name: title.name,
            poster: title.poster,
            background: title.background,
            logo: title.logo,
            wide: title.wide,
            year: title.year,
            watched: title.watched
        )
    }

    private static func int64(_ value: Any?) -> Int64 {
        if let n = value as? Int64 { return n }
        if let n = value as? Int { return Int64(n) }
        if let n = value as? Double { return Int64(n) }
        if let n = value as? NSNumber { return n.int64Value }
        return 0
    }
}

enum LibraryStatus: String, Hashable {
    case unwatched, started, watched
}

/** Adult, Kids, and hidden-title guards applied to every Library read (live and cached) */
enum LibrarySafety {
    /** Shares HomeTitleFilter.isAdultJSON so Home and Library enforce one identical rule (`genres` + `genre`, flags, ratings) */
    static func isAdult(_ o: JSON) -> Bool {
        HomeTitleFilter.isAdultJSON(o)
    }

    /** Strips adult-marked titles whenever 18+ is off or on a Kids profile */
    static func filterAdult(_ items: [LibraryItem], allowAdult: Bool, kids: Bool) -> [LibraryItem] {
        guard !allowAdult || kids else { return items }
        return items.filter { !$0.isAdult }
    }

    /** Distinguishes a verified engine answer (`[]` means 0 items allowed) from no answer / timeout (`unverified`) */
    enum ReadOutcome: Equatable {
        /// Shared engine answered (or wasn't needed); safe to display and cache.
        case verified([LibraryItem])
        /// Shared engine did not answer: for non-Kids, `fallback` holds adult-filtered items to display without
        /// overwriting disk cache; for Kids, `fallback` is `nil` (fail closed, never empty "Make it yours.").
        case unverified(fallback: [LibraryItem]?)
    }

    /** Thread-safe one-shot race coordinator so a hung `shared.ask("allowed")` never stalls offline Library */
    private final class AllowedRace: @unchecked Sendable {
        private let lock = NSLock()
        private var cont: CheckedContinuation<Set<String>?, Never>?
        private var resolved = false
        private var result: Set<String>?
        private var cancelled = false

        func attach(_ c: CheckedContinuation<Set<String>?, Never>) {
            let immediate: (Bool, Set<String>?) = lock.withLock {
                if resolved { return (true, result) }
                if cancelled { resolved = true; return (true, nil) }
                cont = c
                return (false, nil)
            }
            if immediate.0 { c.resume(returning: immediate.1) }
        }

        func finish(_ value: Set<String>?) {
            let c: CheckedContinuation<Set<String>?, Never>? = lock.withLock {
                guard !resolved else { return nil }
                resolved = true
                result = value
                let current = cont
                cont = nil
                return current
            }
            c?.resume(returning: value)
        }

        func cancel() {
            let c: CheckedContinuation<Set<String>?, Never>? = lock.withLock {
                cancelled = true
                guard !resolved else { return nil }
                resolved = true
                let current = cont
                cont = nil
                return current
            }
            c?.resume(returning: nil)
        }
    }

    private static func askAllowedKeys(items: [LibraryItem], shared: VeraShared, timeout: Duration?) async -> Set<String>? {
        func extract(_ raw: Any?) -> Set<String>? {
            guard let kept = raw as? [Any] else { return nil }
            return Set(kept.compactMap { ($0 as? JSON).map { $0.string("type") + ":" + $0.string("id") } })
        }
        let wireEntries = items.map { ($0.id, $0.type, $0.name) }
        guard let timeout else {
            let payload: [JSON] = wireEntries.map { ["id": $0.0, "type": $0.1, "name": $0.2] }
            return extract(await shared.ask("allowed", ["titles": payload]))
        }
        let race = AllowedRace()
        let worker = Task<Set<String>?, Never> {
            let payload: [JSON] = wireEntries.map { ["id": $0.0, "type": $0.1, "name": $0.2] }
            return extract(await shared.ask("allowed", ["titles": payload]))
        }
        let timer = Task<Void, Never> {
            try? await Task.sleep(for: timeout)
        }
        return await withTaskCancellationHandler {
            await withCheckedContinuation { cont in
                race.attach(cont)
                Task {
                    let keys = await worker.value
                    timer.cancel()
                    race.finish(keys)
                }
                Task {
                    await timer.value
                    guard !Task.isCancelled else { return }
                    worker.cancel()
                    race.finish(nil)
                }
            }
        } onCancel: {
            worker.cancel()
            timer.cancel()
            race.cancel()
        }
    }

    /**
     * Applies adult filtering AND, when the shared Kotlin engine is present (`shared.isHere`), calls
     * `shared.ask("allowed", ...)` directly so `nil` (no answer / timeout) stays distinct from `[]` (nothing allowed).
     * When [timeout] is set, returns `.unverified` promptly if the engine does not answer (e.g. offline launch).
     */
    static func filterReadOutcome(
        _ items: [LibraryItem],
        allowAdult: Bool,
        kids: Bool,
        fromCache: Bool,
        timeout: Duration? = nil,
        shared: VeraShared = .shared
    ) async -> ReadOutcome {
        let nonAdult = filterAdult(items, allowAdult: allowAdult, kids: kids)
        guard !nonAdult.isEmpty else { return .verified([]) }
        if shared.isHere {
            guard let allowedKeys = await askAllowedKeys(items: nonAdult, shared: shared, timeout: timeout) else {
                // Never trust disk-cached rows without a verified engine answer (a title may have been hidden
                // or an age cap lowered since the cache was written). On live reads, Kids still fails closed.
                return .unverified(fallback: (kids || fromCache) ? nil : nonAdult)
            }
            return .verified(nonAdult.filter { allowedKeys.contains($0.type + ":" + $0.id) })
        }
        // Without the shared engine, never trust disk-cached items on a Kids profile
        if fromCache && kids { return .unverified(fallback: nil) }
        return .verified(nonAdult)
    }

    /** Convenience wrapper returning allowed items (or fallback / empty on unverified) */
    static func filterRead(
        _ items: [LibraryItem],
        allowAdult: Bool,
        kids: Bool,
        fromCache: Bool,
        timeout: Duration? = nil,
        shared: VeraShared = .shared
    ) async -> [LibraryItem] {
        switch await filterReadOutcome(items, allowAdult: allowAdult, kids: kids, fromCache: fromCache, timeout: timeout, shared: shared) {
        case .verified(let items): return items
        case .unverified(let fallback): return fallback ?? []
        }
    }
}

// MARK: - Categories (VeraLibraryCategoryRules.kt)

/** A viewer's Library category (synced as libraryCategories:<viewer> via the plugin) */
struct LibraryCategory: Identifiable, Hashable {
    static let nameMax = 40
    static let defaultTabKey = "default"

    var id: String
    var name: String
    var ids: [String]

    static func list(from array: [Any]?) -> [LibraryCategory] {
        guard let array else { return [] }
        var seen: Set<String> = []
        return array.compactMap { raw in
            guard let o = raw as? JSON else { return nil }
            let id = o.string("id").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !id.isEmpty, seen.insert(id).inserted else { return nil }
            let rawName = o.string("name").trimmingCharacters(in: .whitespacesAndNewlines)
            let name = rawName.isEmpty ? "Untitled" : rawName
            let ids = o.strings("ids").filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            return LibraryCategory(id: id, name: name, ids: ids)
        }
    }

    static func json(_ list: [LibraryCategory]) -> [JSON] {
        list.map { ["id": $0.id, "name": $0.name, "ids": $0.ids] }
    }

    /** Unique category id within what the plugin accepts (/^[\w-]{1,40}$/) */
    static func newId() -> String {
        let ms = Int64(Date().timeIntervalSince1970 * 1000)
        return "c" + String(ms, radix: 36) + String(Int.random(in: 100...999))
    }

    /** Local fallback matching VeraLibraryCategoryRules.libraryCategoryNameProblem when VeraShared.isHere is false */
    static func localNameProblem(_ name: String, in cats: [LibraryCategory], renaming: String? = nil) -> String? {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return "Give it a name." }
        if trimmed.count > nameMax { return "Use \(nameMax) characters or fewer." }
        if trimmed.caseInsensitiveCompare("Default") == .orderedSame {
            return "Default is the tab for titles in no category."
        }
        if cats.contains(where: { $0.id != renaming && $0.name.caseInsensitiveCompare(trimmed) == .orderedSame }) {
            return "You already have “\(trimmed)”."
        }
        return nil
    }

    /** Uses VeraShared.categoryProblem when the shared engine is present; falls back locally when isHere is false */
    static func nameProblem(
        _ name: String,
        in cats: [LibraryCategory],
        renaming: String? = nil,
        shared: VeraShared = .shared
    ) async -> String? {
        if shared.isHere {
            let others = cats.filter { $0.id != renaming }.map(\.name)
            return await shared.categoryProblem(name, others: others)
        }
        return localNameProblem(name, in: cats, renaming: renaming)
    }

    /** How many of a category's titles are in this library now (removed titles stay uncounted) */
    static func count(_ category: LibraryCategory, in libraryIds: Set<String>) -> Int {
        category.ids.reduce(0) { $0 + (libraryIds.contains($1) ? 1 : 0) }
    }

    /** The Add-to sheet's initial ticks: checked when every selected title is already in the category */
    static func checkedFor(_ cats: [LibraryCategory], ids: [String]) -> Set<String> {
        guard !ids.isEmpty else { return [] }
        return Set(cats.filter { c in
            let set = Set(c.ids)
            return ids.allSatisfy { set.contains($0) }
        }.map(\.id))
    }

    /**
     * Categories after Add-to Done: each checked one gains every selected title, each one that was checked on open
     * and isn't now loses them; the rest stay as they were (a title can belong to several categories).
     */
    static func applyPick(
        _ cats: [LibraryCategory],
        ids: [String],
        before: Set<String>,
        after: Set<String>
    ) -> [LibraryCategory] {
        let pickSet = Set(ids)
        return cats.map { c in
            if after.contains(c.id) {
                let existing = Set(c.ids)
                let added = ids.filter { !existing.contains($0) }
                return LibraryCategory(id: c.id, name: c.name, ids: c.ids + added)
            } else if before.contains(c.id) {
                return LibraryCategory(id: c.id, name: c.name, ids: c.ids.filter { !pickSet.contains($0) })
            }
            return c
        }
    }

    /** Toast after Add-to Done in Library */
    static func addedWords(count n: Int, names: [String]) -> String {
        let what = n == 1 ? "1 title" : "\(n) titles"
        switch names.count {
        case 0: return "\(what) taken out of every category"
        case 1: return "\(what) added to \(names[0])"
        default: return "\(what) added to \(names.count) categories"
        }
    }

    /** Toast after Done for one title from outside Library */
    static func pickWords(name: String, names: [String], joinedList: Bool) -> String {
        switch names.count {
        case 0: return "\(name) taken out of every category"
        case 1: return joinedList ? "\(name) added to My List and \(names[0])" : "\(name) added to \(names[0])"
        default: return joinedList ? "\(name) added to My List and \(names.count) categories" : "\(name) added to \(names.count) categories"
        }
    }

    /** Only films and series can be categorised (Stremio's Library and My List take no other kind) */
    static func canCategorise(_ title: Title, viewerId: String?) -> Bool {
        !title.id.isEmpty && viewerId != nil && (title.type == "movie" || title.type == "series")
    }
}

// MARK: - Groups, Tabs, Filters & Sorts (VeraLibraryModel.kt)

enum LibraryGroup: String, CaseIterable, Identifiable {
    case none
    case categories
    case status

    var id: String { rawValue }

    var label: String {
        switch self {
        case .none: "Ungrouped"
        case .categories: "Categories"
        case .status: "Status"
        }
    }

    var symbol: String {
        switch self {
        case .none: "square.grid.2x2"
        case .categories: "tag"
        case .status: "clock"
        }
    }
}

enum LibrarySort: String, CaseIterable, Identifiable {
    case last
    case name
    case added
    case times

    var id: String { rawValue }

    var label: String {
        switch self {
        case .last: "Last watched"
        case .name: "Name"
        case .added: "Date added"
        case .times: "Times watched"
        }
    }

    var defaultDown: Bool {
        switch self {
        case .name: false
        case .last, .added, .times: true
        }
    }

    func words(down: Bool) -> String {
        switch self {
        case .name: down ? "Z–A" : "A–Z"
        case .times: down ? "Most first" : "Least first"
        case .last, .added: down ? "Newest first" : "Oldest first"
        }
    }

    func spoken(down: Bool) -> String {
        words(down: down).replacingOccurrences(of: "–", with: " to ")
    }
}

enum LibraryFilterKey: String, CaseIterable, Identifiable {
    case movie
    case series
    case downloaded
    case unwatched
    case started
    case watched

    var id: String { rawValue }

    var label: String {
        switch self {
        case .movie: "Films"
        case .series: "Series"
        case .downloaded: "Downloaded"
        case .unwatched: "Not started"
        case .started: "In progress"
        case .watched: "Watched"
        }
    }

    var subtitle: String? {
        self == .downloaded ? "Saved on this iPhone, from your library" : nil
    }

    static let watchStatuses: [LibraryFilterKey] = [.unwatched, .started, .watched]
    static let typeFilters: [LibraryFilterKey] = [.movie, .series]

    static func active(for group: LibraryGroup) -> [LibraryFilterKey] {
        var keys: [LibraryFilterKey] = []
        if group != .none { keys += typeFilters }
        keys.append(.downloaded)
        if group != .status { keys += watchStatuses }
        return keys
    }

    static func stateSpoken(_ state: Int) -> String {
        switch state {
        case 1: "Showing only these"
        case -1: "Hiding these"
        default: "Not filtered"
        }
    }

    static func isDimmed(state: Int, count: Int) -> Bool {
        state == 0 && count == 0
    }

    static func nextState(_ state: Int) -> Int {
        switch state {
        case 0: 1
        case 1: -1
        default: 0
        }
    }
}

struct LibraryTab: Identifiable, Hashable {
    var key: String
    var label: String
    var id: String { key }

    static func tabs(for group: LibraryGroup, categories: [LibraryCategory]) -> [LibraryTab] {
        switch group {
        case .status:
            return [
                LibraryTab(key: "status:started", label: "In progress"),
                LibraryTab(key: "status:unwatched", label: "Not started"),
                LibraryTab(key: "status:watched", label: "Watched"),
            ]
        case .categories:
            return categories.map { LibraryTab(key: "c:" + $0.id, label: $0.name) } + [
                LibraryTab(key: LibraryCategory.defaultTabKey, label: "Default"),
            ]
        case .none:
            return [
                LibraryTab(key: "all", label: "All"),
                LibraryTab(key: "movie", label: "Films"),
                LibraryTab(key: "series", label: "Series"),
            ]
        }
    }

    static func contains(tabKey: String, item: LibraryItem, categories: [LibraryCategory]) -> Bool {
        if tabKey == "all" { return true }
        if tabKey == "movie" || tabKey == "series" { return item.type == tabKey }
        if tabKey.hasPrefix("status:") {
            return item.status.rawValue == String(tabKey.dropFirst("status:".count))
        }
        if tabKey.hasPrefix("c:") {
            let catId = String(tabKey.dropFirst(2))
            return categories.first(where: { $0.id == catId })?.ids.contains(item.id) == true
        }
        if tabKey == LibraryCategory.defaultTabKey {
            return !categories.contains { $0.ids.contains(item.id) }
        }
        return false
    }
}

/** This viewer's Library sort, filter, group and poster-title choices */
struct LibraryChoice: Equatable {
    var sort: LibrarySort = .last
    var down: Bool = true
    var filters: [LibraryFilterKey: Int] = Dictionary(uniqueKeysWithValues: LibraryFilterKey.allCases.map { ($0, 0) })
    var showTitles: Bool = false
    var group: LibraryGroup = .none

    init(
        sort: LibrarySort = .last,
        down: Bool = true,
        filters: [LibraryFilterKey: Int] = [:],
        showTitles: Bool = false,
        group: LibraryGroup = .none
    ) {
        self.sort = sort
        self.down = down
        var normalized: [LibraryFilterKey: Int] = [:]
        for k in LibraryFilterKey.allCases {
            normalized[k] = max(-1, min(1, filters[k] ?? 0))
        }
        self.filters = normalized
        self.showTitles = showTitles
        self.group = group
    }

    var active: [LibraryFilterKey] { LibraryFilterKey.active(for: group) }
    var count: Int { active.filter { (filters[$0] ?? 0) != 0 }.count }
    var filtering: Bool { count > 0 }

    func state(for key: LibraryFilterKey) -> Int {
        max(-1, min(1, filters[key] ?? 0))
    }

    func cleared() -> LibraryChoice {
        var copy = self
        copy.filters = Dictionary(uniqueKeysWithValues: LibraryFilterKey.allCases.map { ($0, 0) })
        return copy
    }

    func withFilter(_ key: LibraryFilterKey, _ value: Int) -> LibraryChoice {
        var copy = self
        copy.filters[key] = max(-1, min(1, value))
        return copy
    }

    func matches(_ key: LibraryFilterKey, item: LibraryItem, downloaded: Set<String>) -> Bool {
        switch key {
        case .downloaded: downloaded.contains(item.id)
        case .movie: item.type == "movie"
        case .series: item.type == "series"
        case .watched: item.watched
        case .started: item.started
        case .unwatched: !item.watched && !item.started
        }
    }

    /** Titles that pass active filters, sorted in the chosen order ([best] preserves search relevance for default sort) */
    func shown(_ list: [LibraryItem], downloaded: Set<String>, best: Bool = false) -> [LibraryItem] {
        let activeSet = Set(active)
        func passes(_ keys: [LibraryFilterKey], _ item: LibraryItem) -> Bool {
            let on = keys.filter { activeSet.contains($0) }
            let only = on.filter { state(for: $0) == 1 }
            let passOnly = only.isEmpty || only.contains { matches($0, item: item, downloaded: downloaded) }
            let passHide = !on.contains { state(for: $0) == -1 && matches($0, item: item, downloaded: downloaded) }
            return passOnly && passHide
        }
        let kept = list.filter { item in
            let dl = state(for: .downloaded)
            let passDl = dl == 0 || matches(.downloaded, item: item, downloaded: downloaded) == (dl == 1)
            return passDl && passes(LibraryFilterKey.watchStatuses, item) && passes(LibraryFilterKey.typeFilters, item)
        }
        if best && sort == .last && down { return kept }
        switch sort {
        case .name:
            let keyed = kept.map { item -> (LibraryItem, String) in
                let lower = item.name.lowercased()
                let key = lower.hasPrefix("the ") ? String(lower.dropFirst(4)) : lower
                return (item, key)
            }
            return keyed.sorted { a, b in
                if a.1 == b.1 { return a.0.id < b.0.id }
                return down ? a.1 > b.1 : a.1 < b.1
            }.map(\.0)
        case .added:
            return kept.sorted { a, b in
                if a.added == b.added { return a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending }
                return down ? a.added > b.added : a.added < b.added
            }
        case .times:
            return kept.sorted { a, b in
                if a.times == b.times { return a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending }
                return down ? a.times > b.times : a.times < b.times
            }
        case .last:
            return kept.sorted { a, b in
                if a.last == b.last { return a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending }
                return down ? a.last > b.last : a.last < b.last
            }
        }
    }

    // MARK: - Per-viewer persistence

    private static let keyPrefix = "library.choice."

    private static func storageKey(account: String, viewer: String) -> String {
        "\(keyPrefix)\(account).\(viewer)"
    }

    static func load(account: String, viewer: String?, defaults: UserDefaults = .standard) -> LibraryChoice {
        guard let viewer, !viewer.isEmpty,
              let raw = defaults.string(forKey: storageKey(account: account, viewer: viewer)),
              let o = Json.decode(raw) as? JSON else {
            return LibraryChoice()
        }
        let sort = LibrarySort(rawValue: o.string("sort")) ?? .last
        let down = (o["down"] as? Bool) ?? sort.defaultDown
        let f = o.object("filters") ?? [:]
        var filters: [LibraryFilterKey: Int] = [:]
        for k in LibraryFilterKey.allCases {
            filters[k] = max(-1, min(1, f.int(k.rawValue)))
        }
        let showTitles = o.bool("showTitles")
        let group = LibraryGroup(rawValue: o.string("group")) ?? .none
        return LibraryChoice(sort: sort, down: down, filters: filters, showTitles: showTitles, group: group)
    }

    func save(account: String, viewer: String?, defaults: UserDefaults = .standard) {
        guard let viewer, !viewer.isEmpty else { return }
        let filterDict: JSON = Dictionary(uniqueKeysWithValues: LibraryFilterKey.allCases.map { ($0.rawValue, state(for: $0)) })
        let o: JSON = [
            "sort": sort.rawValue,
            "down": down,
            "filters": filterDict,
            "showTitles": showTitles,
            "group": group.rawValue,
        ]
        defaults.set(Json.encode(o), forKey: Self.storageKey(account: account, viewer: viewer))
    }

    static func clearAll(defaults: UserDefaults = .standard) {
        for key in defaults.dictionaryRepresentation().keys where key.hasPrefix(keyPrefix) {
            defaults.removeObject(forKey: key)
        }
    }
}

// MARK: - Selection, Search Count & Hold Meta

/** Pure range selection matching Android's libraryRange */
func libraryRange(ids: [String], held: String, order: [String]) -> [String] {
    guard let at = order.firstIndex(of: held) else {
        return ids.contains(held) ? ids : ids + [held]
    }
    let orderSet = Set(order)
    let anchor = ids.first.flatMap { orderSet.contains($0) ? $0 : nil }
        ?? ids.last { orderSet.contains($0) }
    guard let anchor, let from = order.firstIndex(of: anchor) else {
        return ids.contains(held) ? ids : ids + [held]
    }
    let span: [String] = from <= at
        ? Array(order[from...at])
        : Array(order[at...from].reversed())
    var have = Set(ids)
    return ids + span.filter { have.insert($0).inserted }
}

func librarySelectedWords(_ n: Int) -> String {
    switch n {
    case 0: "No titles selected"
    case 1: "1 title selected"
    default: "\(n) titles selected"
    }
}

func librarySearchCount(shown: Int, raw: Int) -> String {
    let tail: String
    if raw == 0 { tail = "No matches" }
    else if shown == 0 { tail = "\(raw) hidden by filters" }
    else if shown != raw { tail = "\(shown) of \(raw)" }
    else { tail = "\(shown)" }
    return "In your library · \(tail)"
}

/** Hold menu subtitle line: "Film · 42% in · Downloaded" (never "0% in") */
func libraryHoldMeta(_ item: LibraryItem, downloaded: Bool) -> String {
    let kind: String = switch item.type {
    case "movie": "Film"
    case "series": "Series"
    default: typeName(item.type)
    }
    var parts: [String] = [kind]
    if item.watched {
        parts.append("Watched")
    } else if item.started {
        let pct = Int((item.progress * 100).rounded())
        parts.append(pct > 0 ? "\(pct)% in" : "In progress")
    }
    if downloaded {
        parts.append("Downloaded")
    }
    return parts.joined(separator: " · ")
}

/**
 * Local word-prefix matcher mirroring vera/search/library.js (_libWords + rank 0/1/2).
 * Used when a static fixture answer doesn't filter by query, or as a client-side helper.
 */
enum LibrarySearchMatch {
    static func words(_ text: String) -> [String] {
        let folded = text.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: .current)
        var out: [String] = []
        var cur = ""
        for scalar in folded.unicodeScalars {
            if CharacterSet.alphanumerics.contains(scalar) {
                cur.unicodeScalars.append(scalar)
            } else if !cur.isEmpty {
                out.append(cur)
                cur = ""
            }
        }
        if !cur.isEmpty { out.append(cur) }
        return out
    }

    static func filter(_ items: [LibraryItem], query: String) -> [LibraryItem] {
        let want = words(query)
        guard !want.isEmpty else { return [] }
        let wholeJoined = want.joined(separator: " ")
        let whole = wholeJoined.hasPrefix("the ") ? String(wholeJoined.dropFirst(4)) : wholeJoined
        var scored: [(rank: Int, last: Int64, item: LibraryItem)] = []
        for item in items {
            let has = words(item.name)
            guard want.allSatisfy({ w in has.contains(where: { $0.hasPrefix(w) }) }) else { continue }
            let joined = has.joined(separator: " ")
            let stripped = joined.hasPrefix("the ") ? String(joined.dropFirst(4)) : joined
            let leadOff = (has.first == "the" && want.first != "the") ? 1 : 0
            let rank: Int
            if stripped == whole {
                rank = 0
            } else {
                var prefix = true
                for (k, w) in want.enumerated() {
                    let idx = k + leadOff
                    if idx >= has.count || !has[idx].hasPrefix(w) { prefix = false; break }
                }
                rank = prefix ? 1 : 2
            }
            scored.append((rank, item.last, item))
        }
        scored.sort { a, b in
            if a.rank != b.rank { return a.rank < b.rank }
            if a.last != b.last { return a.last > b.last }
            return a.item.name.localizedCaseInsensitiveCompare(b.item.name) == .orderedAscending
        }
        return scored.map(\.item)
    }
}

/** Multi-select state for picking titles in Library to add to categories */
@MainActor
@Observable
final class LibrarySelection {
    private(set) var on = false
    private(set) var ids: [String] = []
    private(set) var left: Set<String> = []

    var count: Int { ids.count }

    func start(_ id: String) {
        guard !id.isEmpty else { return }
        on = true
        ids = [id]
        left = []
    }

    func toggle(_ id: String) {
        guard on, !id.isEmpty else { return }
        if let idx = ids.firstIndex(of: id) {
            ids.remove(at: idx)
        } else {
            ids.append(id)
        }
    }

    func rangeTo(_ held: String, order: [String]) {
        guard on else { return }
        ids = libraryRange(ids: ids, held: held, order: order)
    }

    func has(_ id: String) -> Bool {
        on && ids.contains(id)
    }

    func shown(_ id: String) -> Bool {
        on ? ids.contains(id) : left.contains(id)
    }

    func leave() {
        left = Set(ids)
        on = false
        ids = []
    }
}
