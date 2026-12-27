import Foundation
import Observation

/** The library's and downloads' own state (LaneState, Stremio.swift) */
@MainActor
@Observable
final class LibraryLane: LaneState {
    /** Viewer-tagged library items (nil while loading or before first answer) */
    var all: [LibraryItem]?
    /** Load error when Library couldn't be reached */
    var loadError: String?
    /** Whether Library is actively loading or waiting on a profile switch */
    var loading = false
    /** This viewer's categories */
    var categories: [LibraryCategory] = []
    /** Whether categories have loaded at least once for the current viewer */
    var categoriesLoaded = false
    /** Search matches keyed by the trimmed query they belong to */
    var searchQuery: String?
    var searchMatches: [LibraryItem]?
    var searchError: String?
    var searchLoading = false
    /** Viewer-scoped sort / filter / group / showTitles */
    var choice = LibraryChoice()
    /** Selected tab key (All / Films / Series, or a group's tab) */
    var tabKey = "all"
    /** Picking several titles for categories */
    let selection = LibrarySelection()
    /** Pending quality prompt for a film, episode, or whole season */
    var downloadAsk: DownloadAsk?
    /** Progress text while resolving streams for a download or whole season */
    var downloadBusy: String?

    /** Tag ("id:kids") that `all`, `categories` and `searchMatches` belong to */
    @ObservationIgnored var loadedForTag: String?
    /** Whether `all` came from a verified `LibrarySafety` read (only verified lists may be persisted to disk cache) */
    @ObservationIgnored var allVerified = false
    /** Goes up at every title change made on the phone (TitleChanged.swift): an answer asked for before one is asked for again */
    @ObservationIgnored private(set) var changes = 0
    @ObservationIgnored private var loadTask: Task<Void, Never>?
    @ObservationIgnored private var searchTask: Task<Void, Never>?
    @ObservationIgnored private var categoriesTask: Task<Void, Never>?
    @ObservationIgnored private var downloadBatchTask: Task<Void, Never>?
    @ObservationIgnored var loadSeq = 0
    @ObservationIgnored var searchSeq = 0
    /** Monotonic token guarding async download-play launches against viewer switches */
    @ObservationIgnored var downloadPlaySeq = 0
    /** Monotonic token guarding async download-start / season-queue tasks against viewer switches */
    @ObservationIgnored var downloadStartSeq = 0
    /** Generation bumped only on viewer/account switch (`forget()`) to invalidate in-flight redownloads */
    @ObservationIgnored var downloadForgetGen = 0
    /** Per-item redownload tokens so parallel queued redownloads never cancel each other or a season batch */
    @ObservationIgnored var redownloadSeq: [String: Int] = [:]
    /** Never starts over, so a token is never one from before */
    @ObservationIgnored private var redownloadCount = 0
    func nextRedownload(_ id: String) -> Int {
        redownloadCount += 1
        redownloadSeq[id] = redownloadCount
        return redownloadCount
    }

    /** Counts the saves of the categories: only the newest one's answer, or a read begun after it, says what they are now */
    @ObservationIgnored private(set) var categoriesSeq = 0
    func beginCategoriesSave() -> Int {
        categoriesSeq += 1
        return categoriesSeq
    }
    /** Preserved "Choose the source myself" callback while `downloadAsk` sheet is open */
    @ObservationIgnored var downloadOnChoose: ((String) -> Void)?

    func forget() {
        loadSeq += 1
        searchSeq += 1
        downloadPlaySeq += 1
        downloadStartSeq += 1
        downloadForgetGen += 1
        redownloadSeq.removeAll()
        downloadOnChoose = nil
        Downloads.shared.onViewerChanged(kids: Downloads.shared.stremio?.kidsNow ?? false)
        loadTask?.cancel()
        loadTask = nil
        searchTask?.cancel()
        searchTask = nil
        categoriesTask?.cancel()
        categoriesTask = nil
        downloadBatchTask?.cancel()
        downloadBatchTask = nil
        loadedForTag = nil
        allVerified = false
        all = nil
        loadError = nil
        loading = false
        categories = []
        categoriesLoaded = false
        searchQuery = nil
        searchMatches = nil
        searchError = nil
        searchLoading = false
        choice = LibraryChoice()
        tabKey = "all"
        selection.leave()
        downloadAsk = nil
        downloadBusy = nil
    }

    func titleChanged() { changes += 1 }

    /** 18+ was switched: nothing read under the old rule stays, nor may a read that is still under way bring it back */
    func dropTitles() {
        loadSeq += 1
        searchSeq += 1
        loadTask?.cancel()
        loadTask = nil
        searchTask?.cancel()
        searchTask = nil
        all = nil
        allVerified = false
        loading = false
        searchMatches = nil
        searchLoading = false
    }

    func setDownloadBatchTask(_ task: Task<Void, Never>) {
        downloadBatchTask?.cancel()
        downloadBatchTask = task
    }

    func setLoadTask(_ task: Task<Void, Never>) {
        loadTask?.cancel()
        loadTask = task
    }

    func setSearchTask(_ task: Task<Void, Never>) {
        searchTask?.cancel()
        searchTask = task
    }

    func setCategoriesTask(_ task: Task<Void, Never>) {
        categoriesTask?.cancel()
        categoriesTask = task
    }

    /** Consumes `downloadAsk` and `downloadOnChoose`; returns the callback to invoke when `quality == "choose"` */
    func takeDownloadChoose(override: ((String) -> Void)? = nil) -> ((String) -> Void)? {
        let choose = override ?? downloadOnChoose
        downloadAsk = nil
        downloadOnChoose = nil
        return choose
    }

    // MARK: - Disk cache (per account + viewer tag, re-filtered on every read)

    nonisolated private static let cachePrefix = "library.items."

    nonisolated private static func cacheKey(account: String, viewerTag: String) -> String {
        "\(cachePrefix)\(account).\(viewerTag)"
    }

    nonisolated static func saveCached(_ items: [LibraryItem], account: String, viewerTag: String, defaults: UserDefaults = .standard) {
        guard !viewerTag.isEmpty else { return }
        let encoded = Json.encode(items.map(\.diskPayload))
        defaults.set(encoded, forKey: cacheKey(account: account, viewerTag: viewerTag))
    }

    nonisolated static func readCached(account: String, viewerTag: String, defaults: UserDefaults = .standard) -> [LibraryItem]? {
        guard !viewerTag.isEmpty,
              let raw = defaults.string(forKey: cacheKey(account: account, viewerTag: viewerTag)),
              let array = Json.decode(raw) as? [Any] else {
            return nil
        }
        return array.compactMap { ($0 as? JSON).flatMap(LibraryItem.init) }
    }

    nonisolated static func clearCached(defaults: UserDefaults = .standard) {
        for key in defaults.dictionaryRepresentation().keys where key.hasPrefix(cachePrefix) {
            defaults.removeObject(forKey: key)
        }
    }

    // MARK: - Pure viewer-guard rule for launching a saved download

    /**
     * Returns true only when the viewer and account ownership still match what was checked before an `await`.
     * Covers viewer switches, Kids-flag flips (`main:0` -> `main:1`), sign-outs, and offline-to-Kids transitions.
     */
    nonisolated static func mayContinueDownloadPlay(
        startingViewerId: String?,
        startingViewerTag: String?,
        currentViewerId: String?,
        currentViewerTag: String?,
        kidsNow: Bool,
        ownsDownload: Bool
    ) -> Bool {
        guard ownsDownload else { return false }
        if let startingViewerTag {
            return currentViewerTag == startingViewerTag && currentViewerId == startingViewerId
        }
        // Started while offline (viewer not yet reported by page): abort if a Kids viewer is now active
        // or if a specific viewer arrived and doesn't match the offline non-kids assumption.
        if kidsNow { return false }
        return currentViewerId == nil || currentViewerTag?.hasSuffix(":0") == true
    }
}

/** The library, and videos saved on the phone (lane 5) */
extension Stremio {
    var libraryAccountKey: String { account?.accountKey ?? "" }

    private var libraryCachedAllowAdult: Bool {
        !kidsNow && profilesLane.adultOn == true
    }

    /** Authoritative 18+ opt-in check for live Library reads (fail-closed; skips RPC when no adult-marked items are present) */
    private func libraryAllowAdultLive(for who: String?, kids: Bool, items: [LibraryItem]) async -> Bool {
        guard !kids, items.contains(where: \.isAdult) else { return false }
        return await adultOn(for: who)
    }

    // MARK: - Legacy Stremio library model (kept for compatibility when needed)

    func loadLibrary(_ type: String? = nil) {
        Task { await ask("load", ["field": "library", "model": "LibraryWithFilters", "args": ["request": ["type": type ?? NSNull(), "sort": "lastwatched"] as JSON]]) }
    }

    func libraryMore() {
        Task { await ask("dispatch", ["field": "library", "action": ["action": "LibraryWithFilters", "args": ["action": "LoadNextPage"]] as JSON]) }
    }

    // MARK: - Android-matched Library (categories, search, filter, sort, multi-select, hold menu)

    /** Ensures viewer-scoped preferences and remembered Library items are loaded for the current viewer */
    func syncLibraryViewer() {
        let whoTag = veraTag(viewer) ?? veraCacheViewer
        let whoId = viewer?.id
        if libraryLane.loadedForTag != whoTag {
            libraryLane.forget()
            libraryLane.loadedForTag = whoTag
            if kidsNow { Downloads.shared.onViewerChanged(kids: true) }
        }
        libraryLane.choice = LibraryChoice.load(account: libraryAccountKey, viewer: whoId, defaults: cache)
        let validTabs = LibraryTab.tabs(for: libraryLane.choice.group, categories: libraryLane.categories)
        if !validTabs.contains(where: { $0.key == libraryLane.tabKey }) {
            libraryLane.tabKey = validTabs.first?.key ?? "all"
        }
    }

    func setLibraryChoice(_ next: LibraryChoice) {
        libraryLane.choice = next
        next.save(account: libraryAccountKey, viewer: viewer?.id, defaults: cache)
        let validTabs = LibraryTab.tabs(for: next.group, categories: libraryLane.categories)
        if !validTabs.contains(where: { $0.key == libraryLane.tabKey }) {
            libraryLane.tabKey = validTabs.first?.key ?? "all"
        }
    }

    /** Loads the viewer's whole Library (with saved-read safety filtering, loading retry, and viewer checks after every await) */
    func loadLibraryAll(force: Bool = false) {
        syncLibraryViewer()
        let who = viewer?.id
        let whoTag = veraTag(viewer) ?? veraCacheViewer
        let acct = libraryAccountKey
        let kids = viewer?.kids ?? kidsNow
        libraryLane.loadSeq += 1
        let seq = libraryLane.loadSeq

        let task = Task { @MainActor [weak self] in
            guard let self else { return }

            // 1. Show verified cached items immediately if we have none in memory yet (never display unverified cache).
            //    Bounded timeout ensures opening Library offline never hangs waiting for Kotlin Front.viewer() rules.
            if !force, self.libraryLane.all == nil, let whoTag,
               let cached = LibraryLane.readCached(account: acct, viewerTag: whoTag, defaults: self.cache) {
                let changes = self.libraryLane.changes
                let outcome = await LibrarySafety.filterReadOutcome(
                    cached,
                    allowAdult: self.libraryCachedAllowAdult,
                    kids: kids,
                    fromCache: true,
                    timeout: self.ready ? .seconds(2) : .milliseconds(400)
                )
                guard !Task.isCancelled, seq == self.libraryLane.loadSeq,
                      (self.veraTag(self.viewer) ?? self.veraCacheViewer) == whoTag else { return }
                if case .verified(let safeCached) = outcome, !safeCached.isEmpty, changes == self.libraryLane.changes {
                    self.libraryLane.all = safeCached
                    self.libraryLane.allVerified = true
                }
            }

            guard self.ready else {
                if self.libraryLane.all == nil {
                    self.libraryLane.loading = false
                    self.libraryLane.loadError = "You're offline."
                }
                return
            }

            if self.libraryLane.all == nil {
                self.libraryLane.loading = true
            }
            self.libraryLane.loadError = nil

            let started = Date()
            var otherViewerHits = 0
            while !Task.isCancelled {
                let changes = self.libraryLane.changes
                let raw: Any?
                do {
                    raw = try await self.dxForViewerThrowing(who, "phone.veraLibrarySearch", "", true)
                } catch {
                    guard !Task.isCancelled, seq == self.libraryLane.loadSeq else { return }
                    guard (self.veraTag(self.viewer) ?? self.veraCacheViewer) == whoTag else { return }
                    self.libraryLane.loading = false
                    if self.libraryLane.all == nil {
                        self.libraryLane.loadError = error.localizedDescription.isEmpty ? "Library did not answer. Try again." : error.localizedDescription
                    }
                    return
                }
                guard !Task.isCancelled, seq == self.libraryLane.loadSeq else { return }
                let nowTag = self.veraTag(self.viewer) ?? self.veraCacheViewer
                guard nowTag == whoTag else { return }

                guard let obj = raw as? JSON else {
                    self.libraryLane.loading = false
                    if self.libraryLane.all == nil {
                        self.libraryLane.loadError = "Library did not answer. Try again."
                    }
                    return
                }
                let answerViewer = obj.string("viewer")
                let forOther = !answerViewer.isEmpty && who != nil && answerViewer != who
                let stillLoading = forOther || (obj.bool("loading") && Date().timeIntervalSince(started) < 60)
                if forOther {
                    otherViewerHits += 1
                    if otherViewerHits % 10 == 3 { self.refreshExtras() }
                }
                if stillLoading {
                    self.libraryLane.loading = true
                    self.libraryLane.loadError = nil
                    try? await Task.sleep(for: .seconds(1))
                    continue
                }

                let parsed = obj.objects("items").compactMap(LibraryItem.init)
                let liveKids = self.viewer?.kids ?? self.kidsNow
                let allowAdult = await self.libraryAllowAdultLive(for: who, kids: liveKids, items: parsed)
                guard !Task.isCancelled, seq == self.libraryLane.loadSeq,
                      (self.veraTag(self.viewer) ?? self.veraCacheViewer) == whoTag else { return }
                let finalKids = self.viewer?.kids ?? self.kidsNow
                let outcome = await LibrarySafety.filterReadOutcome(
                    parsed,
                    allowAdult: allowAdult,
                    kids: finalKids,
                    fromCache: false,
                    timeout: .seconds(10)
                )
                guard !Task.isCancelled, seq == self.libraryLane.loadSeq,
                      (self.veraTag(self.viewer) ?? self.veraCacheViewer) == whoTag else { return }
                // A title changed while this was being read: the answer may still have it the old way
                guard changes == self.libraryLane.changes else { continue }

                switch outcome {
                case .verified(let safeItems):
                    self.libraryLane.all = safeItems
                    self.libraryLane.allVerified = true
                    self.libraryLane.loading = false
                    self.libraryLane.loadError = nil
                    if let whoTag, !finalKids {
                        LibraryLane.saveCached(safeItems, account: acct, viewerTag: whoTag, defaults: self.cache)
                    }
                case .unverified(let fallback):
                    self.libraryLane.loading = false
                    if let fallback {
                        self.libraryLane.all = fallback
                        self.libraryLane.allVerified = false
                        self.libraryLane.loadError = nil
                    } else if self.libraryLane.all == nil {
                        self.libraryLane.loadError = "Library could not verify titles. Try again."
                    }
                }
                return
            }
        }
        libraryLane.setLoadTask(task)
        loadLibraryCategories()
    }

    /** Async pull-to-refresh entry point */
    func refreshLibraryNow() async {
        loadLibraryAll(force: true)
        try? await Task.sleep(for: .milliseconds(250))
    }

    /** Searches inside this viewer's Library (debounced, viewer-guarded, adult/Kids-safe) */
    func searchLibrary(_ rawQuery: String) {
        let q = rawQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        libraryLane.searchSeq += 1
        let seq = libraryLane.searchSeq
        libraryLane.searchError = nil
        if q.count < 2 {
            libraryLane.searchQuery = nil
            libraryLane.searchMatches = nil
            libraryLane.searchLoading = false
            libraryLane.setSearchTask(Task {})
            return
        }
        libraryLane.searchQuery = q
        libraryLane.searchLoading = true
        let who = viewer?.id
        let whoTag = veraTag(viewer) ?? veraCacheViewer

        let task = Task { @MainActor [weak self] in
            guard let self else { return }
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled, seq == self.libraryLane.searchSeq else { return }

            guard self.ready else {
                self.libraryLane.searchLoading = false
                self.libraryLane.searchError = "Check your connection and try again."
                return
            }

            var tries = 0
            while !Task.isCancelled {
                let changes = self.libraryLane.changes
                let raw: Any?
                do {
                    raw = try await self.dxForViewerThrowing(who, "phone.veraLibrarySearch", q, false)
                } catch {
                    guard !Task.isCancelled, seq == self.libraryLane.searchSeq else { return }
                    guard (self.veraTag(self.viewer) ?? self.veraCacheViewer) == whoTag else { return }
                    self.libraryLane.searchLoading = false
                    self.libraryLane.searchError = error.localizedDescription.isEmpty ? "Check your connection and try again." : error.localizedDescription
                    return
                }
                guard !Task.isCancelled, seq == self.libraryLane.searchSeq else { return }
                guard (self.veraTag(self.viewer) ?? self.veraCacheViewer) == whoTag else { return }

                guard let obj = raw as? JSON else {
                    self.libraryLane.searchLoading = false
                    self.libraryLane.searchError = "Library search did not answer. Try again."
                    return
                }
                let answerViewer = obj.string("viewer")
                let forOther = !answerViewer.isEmpty && who != nil && answerViewer != who
                if obj.bool("loading") || forOther {
                    tries += 1
                    if tries >= 60 {
                        self.libraryLane.searchLoading = false
                        self.libraryLane.searchError = "Your library is still loading. Try again in a moment."
                        return
                    }
                    try? await Task.sleep(for: .seconds(1))
                    continue
                }

                var parsed = obj.objects("items").compactMap(LibraryItem.init)
                // If a static fixture returned the full library without filtering for `q`, run the exact word-prefix matcher
                if obj.text("query") != q {
                    parsed = LibrarySearchMatch.filter(parsed, query: q)
                }
                let liveKids = self.viewer?.kids ?? self.kidsNow
                let allowAdult = await self.libraryAllowAdultLive(for: who, kids: liveKids, items: parsed)
                guard !Task.isCancelled, seq == self.libraryLane.searchSeq,
                      (self.veraTag(self.viewer) ?? self.veraCacheViewer) == whoTag else { return }
                let outcome = await LibrarySafety.filterReadOutcome(
                    parsed,
                    allowAdult: allowAdult,
                    kids: self.viewer?.kids ?? self.kidsNow,
                    fromCache: false,
                    timeout: .seconds(10)
                )
                guard !Task.isCancelled, seq == self.libraryLane.searchSeq,
                      (self.veraTag(self.viewer) ?? self.veraCacheViewer) == whoTag else { return }
                guard changes == self.libraryLane.changes else { continue }

                self.libraryLane.searchLoading = false
                switch outcome {
                case .verified(let safeMatches):
                    self.libraryLane.searchMatches = safeMatches
                    self.libraryLane.searchError = nil
                case .unverified(let fallback):
                    if let fallback {
                        self.libraryLane.searchMatches = fallback
                        self.libraryLane.searchError = nil
                    } else {
                        self.libraryLane.searchMatches = nil
                        self.libraryLane.searchError = "Could not verify titles. Try again."
                    }
                }
                return
            }
        }
        libraryLane.setSearchTask(task)
    }

    // MARK: - Categories (phone.veraLibraryCategories / phone.veraSaveLibraryCategories)

    func loadLibraryCategories() {
        guard let who = viewer?.id, let whoTag = veraTag(viewer) else { return }
        let task = Task { @MainActor [weak self] in
            guard let self else { return }
            _ = await self.fetchLibraryCategories(for: who, tag: whoTag)
        }
        libraryLane.setCategoriesTask(task)
    }

    @discardableResult
    func fetchLibraryCategories(for who: String, tag whoTag: String) async -> Bool {
        let saves = libraryLane.categoriesSeq
        guard let obj = await dxForViewer(who, "phone.veraLibraryCategories") as? JSON else { return false }
        guard !Task.isCancelled, viewer?.id == who, veraTag(viewer) == whoTag else { return false }
        let answerViewer = obj.string("viewer")
        if !answerViewer.isEmpty && answerViewer != who { return false }
        // (changed since it was asked: what shows now is newer)
        guard saves == libraryLane.categoriesSeq else { return true }
        libraryLane.categories = LibraryCategory.list(from: obj["list"] as? [Any])
        libraryLane.categoriesLoaded = true
        let validTabs = LibraryTab.tabs(for: libraryLane.choice.group, categories: libraryLane.categories)
        if !validTabs.contains(where: { $0.key == libraryLane.tabKey }) {
            libraryLane.tabKey = validTabs.first?.key ?? "all"
        }
        return true
    }

    @discardableResult
    func saveLibraryCategories(_ next: [LibraryCategory], as owner: TitleViewerStamp? = nil) async -> Bool {
        // (made from [owner]'s categories: they're nobody else's)
        if let owner, !sameTitleViewer(owner) { return false }
        // Never save while offline or before categories have loaded for this viewer (would overwrite existing synced categories)
        guard ready, libraryLane.categoriesLoaded else { return false }
        guard let who = viewer?.id, let whoTag = veraTag(viewer) else { return false }
        let before = libraryLane.categories
        let mine = libraryLane.beginCategoriesSave()
        libraryLane.categories = next
        let raw = await dxForViewer(who, "phone.veraSaveLibraryCategories", LibraryCategory.json(next))
        guard !Task.isCancelled, viewer?.id == who, veraTag(viewer) == whoTag else { return false }
        // (saved again since, with this change in it: that one's answer counts, and it says so when it fails)
        guard mine == libraryLane.categoriesSeq else { return true }
        if let obj = raw as? JSON, obj.bool("ok") {
            let answerViewer = obj.string("viewer")
            if answerViewer.isEmpty || answerViewer == who {
                if let returned = obj["list"] as? [Any] {
                    libraryLane.categories = LibraryCategory.list(from: returned)
                }
                let validTabs = LibraryTab.tabs(for: libraryLane.choice.group, categories: libraryLane.categories)
                if !validTabs.contains(where: { $0.key == libraryLane.tabKey }) {
                    libraryLane.tabKey = validTabs.first?.key ?? "all"
                }
                return true
            }
        }
        libraryLane.categories = before
        _ = await fetchLibraryCategories(for: who, tag: whoTag)
        return false
    }

    // MARK: - Hold Menu Mutations (with viewer guards and Undo)

    func libraryToggleWatched(_ item: LibraryItem, onFallbackOpen: @escaping @MainActor () -> Void) {
        let to = !item.watched
        let who = viewer?.id
        let whoTag = veraTag(viewer)
        let stamp = titleViewerStamp()
        Task { @MainActor [weak self] in
            guard let self else { return }
            let whoArg: Any = who.map { $0 as Any } ?? NSNull()
            let raw = await self.dxForViewer(who, "phone.veraSearchWatched", item.bridgePayload, to, whoArg)
            guard self.sameTitleViewer(stamp), self.viewer?.id == who, self.veraTag(self.viewer) == whoTag else { return }
            guard let obj = raw as? JSON, obj.bool("direct") else {
                onFallbackOpen()
                return
            }
            let undoChange = self.noteTitleWatched(item.title, watched: to, for: who, stamp: stamp)
            VeraHaptics.confirm()
            self.show(to ? "\(item.name) marked as watched" : "\(item.name) marked as not watched") { [weak self] in
                guard let self, self.sameTitleViewer(stamp), self.viewer?.id == who, self.veraTag(self.viewer) == whoTag else { return }
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    let undoRaw = await self.dxForViewer(who, "phone.veraSearchWatched", item.bridgePayload, !to, whoArg, true)
                    guard self.sameTitleViewer(stamp), self.viewer?.id == who, self.veraTag(self.viewer) == whoTag else { return }
                    if (undoRaw as? JSON)?.bool("direct") == true {
                        // (changed again since: the page has this one now all the same)
                        if undoChange?.takenBack() != true { self.noteTitleWatched(item.title, watched: !to, for: who, stamp: stamp) }
                    } else {
                        self.show("Couldn't undo. Try again in a moment.")
                    }
                }
            }
        }
    }

    func libraryRemoveFromList(_ item: LibraryItem) {
        let who = viewer?.id
        let whoTag = veraTag(viewer)
        let stamp = titleViewerStamp()
        Task { @MainActor [weak self] in
            guard let self else { return }
            let whoArg: Any = who.map { $0 as Any } ?? NSNull()
            let raw = await self.dxForViewer(who, "phone.veraSearchList", item.bridgePayload, false, whoArg)
            guard self.sameTitleViewer(stamp), self.viewer?.id == who, self.veraTag(self.viewer) == whoTag else { return }
            guard (raw as? JSON)?.bool("ok") == true else {
                self.show("Couldn't remove from My List")
                return
            }
            let undoChange = self.noteTitleInList(item.title, inList: false, for: who, stamp: stamp)
            VeraHaptics.confirm()
            self.show("\(item.name) removed from My List") { [weak self] in
                guard let self, self.sameTitleViewer(stamp), self.viewer?.id == who, self.veraTag(self.viewer) == whoTag else { return }
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    let undoRaw = await self.dxForViewer(who, "phone.veraSearchList", item.bridgePayload, true, whoArg)
                    guard self.sameTitleViewer(stamp), self.viewer?.id == who, self.veraTag(self.viewer) == whoTag else { return }
                    if (undoRaw as? JSON)?.bool("ok") == true {
                        if undoChange?.takenBack() != true { self.noteTitleInList(item.title, inList: true, for: who, stamp: stamp) }
                    } else {
                        self.show("Couldn't undo. Try again in a moment.")
                    }
                }
            }
        }
    }

    func libraryHideTitle(_ item: LibraryItem) {
        let who = viewer?.id
        let whoTag = veraTag(viewer)
        let stamp = titleViewerStamp()
        Task { @MainActor [weak self] in
            guard let self else { return }
            let raw = await self.dxForViewer(who, "phone.veraHide", item.type, item.id, item.name, item.poster ?? "", true)
            guard self.sameTitleViewer(stamp), self.viewer?.id == who, self.veraTag(self.viewer) == whoTag else { return }
            guard (raw as? JSON)?.bool("hidden") == true else {
                self.show("Couldn't hide the title")
                return
            }
            let undoChange = self.noteTitleHidden(item.title, hidden: true, for: who, stamp: stamp)
            VeraHaptics.confirm()
            self.show("\(item.name) won't show again") { [weak self] in
                guard let self, self.sameTitleViewer(stamp), self.viewer?.id == who, self.veraTag(self.viewer) == whoTag else { return }
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    let undoRaw = await self.dxForViewer(who, "phone.veraHide", item.type, item.id, item.name, item.poster ?? "", false)
                    guard self.sameTitleViewer(stamp), self.viewer?.id == who, self.veraTag(self.viewer) == whoTag else { return }
                    if let obj = undoRaw as? JSON, obj["hidden"] as? Bool == false {
                        if undoChange?.takenBack() != true { self.noteTitleHidden(item.title, hidden: false, for: who, stamp: stamp) }
                    } else {
                        self.show("Couldn't undo. Try again in a moment.")
                    }
                }
            }
        }
    }

    // MARK: - Downloads eligibility & viewer-guarded launch

    /** The way to Downloads shows: never on a kids profile. Offline the page can't say who's watching, and that's what
        downloads are for: then only when the last viewer was free to open and wasn't a kids one */
    var veraMayOpenDownloads: Bool {
        if let viewer { return !viewer.kids }
        return veraWasOpen && veraCacheViewer?.hasSuffix(":0") == true
    }

    /** What a kids profile sees for a saved title that isn't for it (as on Android, VeraSaved.kt) */
    static let kidsDenied = "This title isn't allowed on a kids profile."

    // MARK: - Single-item, whole-season, and fresh-stream downloads (viewer-checked after every await)

    /**
     * Asks to download a film, one episode, or a whole season (`videoIds`).
     * Skips episodes already downloaded or active. Uses saved quality when set, else opens `DownloadQualitySheet`.
     */
    func requestDownload(
        type: String,
        metaId: String,
        videoIds: [String],
        title: String,
        detail: String,
        onChoose: ((String) -> Void)? = nil
    ) {
        guard !kidsNow, veraMayOpenDownloads else {
            show("Downloads aren't available on a kids profile.")
            return
        }
        let todo = DownloadRules.pendingVideoIds(metaId: metaId, videoIds: videoIds, existing: Downloads.shared.items)
        guard !todo.isEmpty else {
            show("Already downloaded")
            return
        }
        let ask = DownloadAsk(type: type, metaId: metaId, videoIds: todo, title: title, detail: detail)
        let savedQuality = Downloads.shared.settings.quality
        if savedQuality != "ask" {
            startDownload(ask, quality: savedQuality, onChoose: onChoose)
        } else {
            libraryLane.downloadOnChoose = onChoose
            libraryLane.downloadAsk = ask
        }
    }

    /**
     * Resolves streams for one film/episode or a whole season in sequence, re-verifying the starting viewer and
     * account after every `await` so a viewer switch never queues a download for the wrong viewer.
     */
    func startDownload(_ ask: DownloadAsk, quality: String, onChoose: ((String) -> Void)? = nil) {
        let choose = libraryLane.takeDownloadChoose(override: onChoose)
        if quality == "choose" {
            if let first = ask.videoIds.first { choose?(first) }
            return
        }
        guard !kidsNow, veraMayOpenDownloads else {
            show("Downloads aren't available on a kids profile.")
            return
        }
        let who = viewer?.id
        let whoTag = veraTag(viewer)
        let acct = libraryAccountKey
        libraryLane.downloadStartSeq += 1
        let startSeq = libraryLane.downloadStartSeq
        // Set synchronously so a rapid second tap sees `downloadBusy` immediately instead of cancelling this batch
        libraryLane.downloadBusy = ask.videoIds.count > 1
            ? "Finding streams… 1 of \(ask.videoIds.count)"
            : "Finding the stream…"

        let task = Task { @MainActor [weak self] in
            guard let self else { return }
            var added = 0
            var firstProblem: String?
            for (index, videoId) in ask.videoIds.enumerated() {
                guard !Task.isCancelled, startSeq == self.libraryLane.downloadStartSeq,
                      DownloadRules.mayStartDownload(
                          startingViewerId: who,
                          startingViewerTag: whoTag,
                          startingAccount: acct,
                          currentViewerId: self.viewer?.id,
                          currentViewerTag: self.veraTag(self.viewer),
                          currentAccount: self.libraryAccountKey,
                          kidsNow: self.kidsNow
                      ) else {
                    if startSeq == self.libraryLane.downloadStartSeq {
                        self.libraryLane.downloadBusy = nil
                    }
                    return
                }
                self.libraryLane.downloadBusy = ask.videoIds.count > 1
                    ? "Finding streams… \(index + 1) of \(ask.videoIds.count)"
                    : "Finding the stream…"
                let result = await self.fetchDownloadStream(type: ask.type, metaId: ask.metaId, videoId: videoId, quality: quality, for: who)
                // Re-check viewer & account AFTER await before adding to Downloads
                guard !Task.isCancelled, startSeq == self.libraryLane.downloadStartSeq,
                      DownloadRules.mayStartDownload(
                          startingViewerId: who,
                          startingViewerTag: whoTag,
                          startingAccount: acct,
                          currentViewerId: self.viewer?.id,
                          currentViewerTag: self.veraTag(self.viewer),
                          currentAccount: self.libraryAccountKey,
                          kidsNow: self.kidsNow
                      ) else {
                    if startSeq == self.libraryLane.downloadStartSeq {
                        self.libraryLane.downloadBusy = nil
                    }
                    return
                }
                switch result {
                case .success(let stream):
                    if NetGuard.webURL(stream.text("url")) == nil {
                        if firstProblem == nil { firstProblem = Downloads.torrentOnlyError }
                    } else if Downloads.shared.add(stream, quiet: true) {
                        added += 1
                    }
                case .failure(let error):
                    if firstProblem == nil { firstProblem = error.localizedDescription }
                }
            }
            guard startSeq == self.libraryLane.downloadStartSeq else { return }
            self.libraryLane.downloadBusy = nil
            guard !self.kidsNow else { return }
            self.show(DownloadRules.batchMessage(added: added, total: ask.videoIds.count, firstProblem: firstProblem))
        }
        libraryLane.setDownloadBatchTask(task)
    }

    /** Invalidates any in-flight `redownload` for [id] (called when the viewer deletes or pauses the row) */
    func cancelRedownload(_ id: String) {
        _ = libraryLane.nextRedownload(id)
    }

    /** Re-fetches a fresh stream for a paused (post-restart) or failed download, viewer-guarded after every await */
    func redownload(_ item: Downloads.Item) {
        guard ready, !kidsNow, veraMayOpenDownloads, Downloads.shared.owns(item), Downloads.shared.hasLive(item.id) else { return }
        let type = item.metaType
        let metaId = item.metaId
        let videoId = item.videoId.isEmpty ? metaId : item.videoId
        guard !type.isEmpty, !metaId.isEmpty else {
            show("Couldn't retry \(item.title). Try downloading it from its title page.")
            Downloads.shared.freshStreamFailed(item.id)
            return
        }
        let quality = Downloads.shared.settings.quality == "ask" ? "best" : Downloads.shared.settings.quality
        guard Downloads.shared.beginRedownload(item.id) else { return }
        let who = viewer?.id
        let whoTag = veraTag(viewer)
        let acct = libraryAccountKey
        let forgetGen = libraryLane.downloadForgetGen
        let itemSeq = libraryLane.nextRedownload(item.id)

        Task { @MainActor [weak self] in
            defer {
                // (paused or deleted meanwhile, it may be looked for again by now: that one isn't over)
                let newest = self?.libraryLane.redownloadSeq[item.id]
                if newest == nil || newest == itemSeq {
                    Downloads.shared.endRedownload(item.id)
                    Downloads.shared.pumpQueue()
                }
            }
            guard let self else { return }
            let result = await self.fetchDownloadStream(type: type, metaId: metaId, videoId: videoId, quality: quality, for: who)
            guard !Task.isCancelled,
                  forgetGen == self.libraryLane.downloadForgetGen,
                  itemSeq == self.libraryLane.redownloadSeq[item.id],
                  Downloads.shared.hasLive(item.id),
                  Downloads.shared.owns(item),
                  DownloadRules.mayStartDownload(
                      startingViewerId: who,
                      startingViewerTag: whoTag,
                      startingAccount: acct,
                      currentViewerId: self.viewer?.id,
                      currentViewerTag: self.veraTag(self.viewer),
                      currentAccount: self.libraryAccountKey,
                      kidsNow: self.kidsNow
                  ) else { return }
            switch result {
            case .success(let stream):
                if NetGuard.webURL(stream.text("url")) == nil {
                    self.show(Downloads.torrentOnlyError)
                    Downloads.shared.freshStreamFailed(item.id)
                } else if !Downloads.shared.add(stream, replacingPending: true, requireExistingId: item.id) {
                    Downloads.shared.freshStreamFailed(item.id)
                }
            case .failure(let error):
                self.show(error.localizedDescription)
                Downloads.shared.freshStreamFailed(item.id)
            }
        }
    }

    private func fetchDownloadStream(
        type: String,
        metaId: String,
        videoId: String,
        quality: String,
        for who: String?
    ) async -> Result<JSON, Page.Failure> {
        guard !kidsNow else { return .failure(Page.Failure(message: "Downloads aren't available on a kids profile.")) }
        guard let answer = await dxForViewer(who, "phone.download", type, metaId, videoId, quality, timeout: 60) as? JSON else {
            return .failure(Page.Failure(message: "Vera didn't answer. Try again."))
        }
        if let stream = answer.object("stream") {
            return .success(stream)
        }
        return .failure(Page.Failure(message: answer.text("error") ?? "Couldn't find a stream to download."))
    }

    #if DEBUG && targetEnvironment(simulator)
    /** Seeds Downloads from a fixture's `dx["phone.veraFixtureDownloads"]` when present */
    func loadFixtureDownloadsIfPresent() async {
        guard let fixture = VeraFixture.current, fixture.has("dx", method: "phone.veraFixtureDownloads") else { return }
        if let raw = await dx("phone.veraFixtureDownloads") as? JSON {
            Downloads.shared.applyFixtureDownloads(raw)
        }
    }
    #endif

    /** A download, from the phone — re-checks the viewer and ownership after every await before launching */
    func play(download item: Downloads.Item, fromStart: Bool = false) {
        guard veraSwitchDepth == 0, var payload = Downloads.shared.playback(item, fromStart: fromStart) else { return }
        let who = viewer?.id
        let whoTag = veraTag(viewer)
        libraryLane.downloadPlaySeq += 1
        let playSeq = libraryLane.downloadPlaySeq
        // (the last thing asked for plays: a stream still being looked for is called off, and a Play after this calls this off)
        let request = playLane.beginRequest(viewer: who, target: .player)
        playLane.clearPending(ifSeq: request)

        func stillValid() -> Bool {
            // (not while the profile is changing: the name on screen is still the one before)
            veraSwitchDepth == 0 && playSeq == libraryLane.downloadPlaySeq && request == playLane.requestSeq && LibraryLane.mayContinueDownloadPlay(
                startingViewerId: who,
                startingViewerTag: whoTag,
                currentViewerId: viewer?.id,
                currentViewerTag: veraTag(viewer),
                kidsNow: kidsNow,
                ownsDownload: Downloads.shared.owns(item)
            )
        }

        Task {
            // Vera: a kids profile plays a saved title only when its rating allows it, asked now: it may have been saved by
            // someone else. No answer (offline too) isn't a yes
            if kidsNow {
                let type = item.payload.string("metaType")
                let id = item.payload.string("veraTitle")
                guard !type.isEmpty, !id.isEmpty, await dxForViewer(who, "phone.veraDecide", type, id) as? Bool == true else {
                    if stillValid() { show(Self.kidsDenied) }
                    return
                }
                guard stillValid() else { return }
            }
            // (P0-A #7: a saved file is checked under the viewer's 18+ setting now, as Play checks a stream. A download
            // keeps its class from when it was saved (the play payload's veraAdult); offline with 18+ off only a clean
            // one plays, and one saved before P0-A waits for one connected check)
            let original = item.payload
            var saved: [String: Any] = [
                "url": SavedDownload.standIn(original), "type": original.string("metaType"), "metaId": original.string("veraTitle"),
                "videoId": original.string("videoId"),
                "filename": original.string("filename"),
            ]
            if item.adultClass != .legacy { saved["veraAdult"] = item.adultClass.rawValue }
            let answer = await dxForViewer(who, "phone.veraSavedLink", saved, [Any]())
            guard stillValid() else { return }
            // (P0-A HIGH 1: the class the page found for the title online, never from one it couldn't find; a legacy
            // download takes it, and a stored clean one upgrades to adult if found adult. AdultSafetySpec foundStored, reclassify)
            let stored = Downloads.shared.reclassify(item, found: PlayAnswer.foundOf(answer))
            let saidNow = PlayAnswer.read(answer)
            var outcome = PlayAnswer.savedOutcome(adultOn: false, stored: stored, answer: saidNow)
            // (18+ only matters for what wouldn't play without it: asking can take a while with no connection)
            if outcome != PlayAnswer.savedOutcome(adultOn: true, stored: stored, answer: saidNow) {
                let adultAllowed = await adultOn(for: who)
                guard stillValid() else { return }
                outcome = PlayAnswer.savedOutcome(adultOn: adultAllowed, stored: stored, answer: saidNow)
            }
            switch outcome {
            case .playOnline: break
            // (a kids profile only plays what was checked now, as on Android: VeraSaved.kt)
            case .playOffline: if kidsNow { return show(Self.adultVerify) }
            case .block(let message): return show(message)
            case .verify: return show(Self.adultVerify)
            }
            // (the subtitle setting as it is now, not as the download was saved with; the page not answering keeps that)
            var subtitles = payload.objects("subtitles")
            let languages = subtitles.map { $0.string("lang") }
            var subArgs: JSON = ["method": "phone.veraSubtitleStart", "args": [languages]]
            if let who, !who.isEmpty { subArgs["viewer"] = who }
            if let now = await ask("dx", subArgs, timeout: 2) as? JSON {
                guard stillValid() else { return }
                for (key, value) in now where key != "start" { payload[key] = value }
                let start = Int(now.double("start", -1))
                for i in subtitles.indices { subtitles[i]["start"] = i == start }
                payload["subtitles"] = subtitles
            }
            // (someone else's turn since it was asked: the checks above were for the viewer before)
            guard stillValid(), Downloads.shared.owns(item) else { return }
            self.playback?.finish(ended: false)
            let playback = Playback(payload: payload, stremio: self)
            self.playback = playback
            PlayerHost.show(playback, stremio: self)
        }
    }
}
