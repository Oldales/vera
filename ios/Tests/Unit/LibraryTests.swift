import XCTest
@testable import Dxbi

/**
 * Unit tests for Library rules, categories (shared engine + fallback), tri-state filters,
 * sorts, range selection, search matching, Kids/hidden/18+ read safety, and viewer-guarded download launch.
 */
final class LibraryTests: XCTestCase {
    private final class StubSharedEngine: SharedEngine, @unchecked Sendable {
        let isHere: Bool
        private let lock = NSLock()
        private let responses: [String: String?]
        private var seen: [(name: String, args: JSON)] = []

        init(isHere: Bool = true, responses: [String: String?] = [:]) {
            self.isHere = isHere
            self.responses = responses
        }

        var calls: [(name: String, args: JSON)] { lock.withLock { seen } }

        func ask(_ name: String, _ args: String) async -> String? {
            lock.withLock { seen.append((name, Json.decode(args) as? JSON ?? [:])) }
            return responses[name] ?? nil
        }

        func listen(_ name: String, _ args: String) -> AsyncStream<String> {
            AsyncStream { $0.finish() }
        }

        func tell(_ name: String, _ args: String) {}
    }

    private func freshDefaults() -> UserDefaults {
        let suite = "com.oldales.vera.library.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
        addTeardownBlock { defaults.removePersistentDomain(forName: suite) }
        return defaults
    }

    // MARK: - Categories & VeraShared.categoryProblem

    func testCategoryParsingAndJsonRoundTrip() {
        let raw: [Any] = [
            ["id": "c1", "name": "Rainy days", "ids": ["tt99999901", "", "tt99999902"]],
            ["id": "", "name": "Ignored", "ids": ["tt99999903"]],
            ["id": "c1", "name": "Duplicate id", "ids": ["tt99999904"]],
            ["id": "c2", "name": "   ", "ids": ["tt99999905"]],
        ]
        let cats = LibraryCategory.list(from: raw)
        XCTAssertEqual(cats.count, 2)
        XCTAssertEqual(cats[0], LibraryCategory(id: "c1", name: "Rainy days", ids: ["tt99999901", "tt99999902"]))
        XCTAssertEqual(cats[1], LibraryCategory(id: "c2", name: "Untitled", ids: ["tt99999905"]))

        let encoded = LibraryCategory.json(cats)
        XCTAssertEqual(LibraryCategory.list(from: encoded), cats)
    }

    func testCategoryNameProblemUsesSharedEngineWhenAvailable() async {
        let engine = StubSharedEngine(isHere: true, responses: ["categoryProblem": Json.quote("From shared engine.")])
        let shared = VeraShared(engine)
        let cats = [
            LibraryCategory(id: "c1", name: "Rainy days", ids: []),
            LibraryCategory(id: "c2", name: "Comfort", ids: []),
        ]
        let problem = await LibraryCategory.nameProblem("Comfort", in: cats, renaming: "c1", shared: shared)
        XCTAssertEqual(problem, "From shared engine.")
        XCTAssertEqual(engine.calls.first?.name, "categoryProblem")
        XCTAssertEqual(engine.calls.first?.args.string("name"), "Comfort")
        XCTAssertEqual(engine.calls.first?.args.strings("others"), ["Comfort"])
    }

    func testCategoryNameProblemLocalFallbackMatchesKotlinRules() async {
        let shared = VeraShared(StubSharedEngine(isHere: false))
        let cats = [LibraryCategory(id: "c1", name: "Rainy days", ids: [])]

        let empty = await LibraryCategory.nameProblem("   ", in: cats, shared: shared)
        XCTAssertEqual(empty, "Give it a name.")

        let tooLong = await LibraryCategory.nameProblem(String(repeating: "a", count: 41), in: cats, shared: shared)
        XCTAssertEqual(tooLong, "Use 40 characters or fewer.")

        let reserved = await LibraryCategory.nameProblem("default", in: cats, shared: shared)
        XCTAssertEqual(reserved, "Default is the tab for titles in no category.")

        let dup = await LibraryCategory.nameProblem("RAINY DAYS", in: cats, shared: shared)
        XCTAssertEqual(dup, "You already have “RAINY DAYS”.")

        // Renaming self to same casing/name is allowed
        let selfRename = await LibraryCategory.nameProblem("Rainy days", in: cats, renaming: "c1", shared: shared)
        XCTAssertNil(selfRename)

        let ok = await LibraryCategory.nameProblem("Date night", in: cats, shared: shared)
        XCTAssertNil(ok)
    }

    func testCategoryPickApplyAndWords() {
        let cats = [
            LibraryCategory(id: "c1", name: "Rainy days", ids: ["a", "b"]),
            LibraryCategory(id: "c2", name: "Comfort", ids: ["a"]),
            LibraryCategory(id: "c3", name: "Night", ids: ["c"]),
        ]
        // Only c1 contains both "a" and "b"
        let before = LibraryCategory.checkedFor(cats, ids: ["a", "b"])
        XCTAssertEqual(before, ["c1"])

        // Untick c1, tick c2, leave c3 untouched
        let after = LibraryCategory.applyPick(cats, ids: ["a", "b"], before: before, after: ["c2"])
        XCTAssertEqual(after[0].ids, [])
        XCTAssertEqual(after[1].ids, ["a", "b"])
        XCTAssertEqual(after[2].ids, ["c"])

        XCTAssertEqual(LibraryCategory.count(cats[0], in: ["a", "z"]), 1)
        XCTAssertEqual(LibraryCategory.addedWords(count: 1, names: []), "1 title taken out of every category")
        XCTAssertEqual(LibraryCategory.addedWords(count: 3, names: ["Comfort"]), "3 titles added to Comfort")
        XCTAssertEqual(LibraryCategory.addedWords(count: 2, names: ["Comfort", "Night"]), "2 titles added to 2 categories")
        XCTAssertEqual(LibraryCategory.pickWords(name: "Harbour Lights", names: ["Comfort"], joinedList: true), "Harbour Lights added to My List and Comfort")
        XCTAssertEqual(LibraryCategory.pickWords(name: "Harbour Lights", names: ["Comfort", "Night"], joinedList: false), "Harbour Lights added to 2 categories")
        XCTAssertTrue(LibraryCategory.canCategorise(Title(id: "tt99999901", type: "movie", name: "One"), viewerId: "main"))
        XCTAssertFalse(LibraryCategory.canCategorise(Title(id: "tt99999901", type: "channel", name: "One"), viewerId: "main"))
        XCTAssertFalse(LibraryCategory.canCategorise(Title(id: "tt99999901", type: "movie", name: "One"), viewerId: nil))
    }

    // MARK: - Groups, Tabs, Tri-State Filters & Sorts

    func testTabsAndActiveFiltersPerGroup() {
        let cats = [LibraryCategory(id: "c1", name: "Rainy days", ids: ["a"])]

        XCTAssertEqual(LibraryTab.tabs(for: .none, categories: cats).map(\.key), ["all", "movie", "series"])
        XCTAssertEqual(LibraryTab.tabs(for: .status, categories: cats).map(\.key), ["status:started", "status:unwatched", "status:watched"])
        XCTAssertEqual(LibraryTab.tabs(for: .categories, categories: cats).map(\.key), ["c:c1", "default"])

        XCTAssertEqual(LibraryFilterKey.active(for: .none), [.downloaded, .unwatched, .started, .watched])
        XCTAssertEqual(LibraryFilterKey.active(for: .categories), [.movie, .series, .downloaded, .unwatched, .started, .watched])
        XCTAssertEqual(LibraryFilterKey.active(for: .status), [.movie, .series, .downloaded])
    }

    func testTriStateFiltersAndSorting() {
        let a = LibraryItem(id: "1", type: "movie", name: "The Cartographers", watched: true, last: 100, added: 500, times: 3)
        let b = LibraryItem(id: "2", type: "series", name: "Alpha Station", started: true, progress: 0.4, last: 300, added: 200, times: 1)
        let c = LibraryItem(id: "3", type: "movie", name: "Harbour Lights", last: 200, added: 800, times: 0)
        let list = [a, b, c]
        let downloaded: Set<String> = ["1", "3"]

        // Default: Last watched newest first
        let byLast = LibraryChoice().shown(list, downloaded: downloaded)
        XCTAssertEqual(byLast.map(\.id), ["2", "3", "1"])

        // Name A-Z strips leading "The " -> Alpha, Cartographers, Harbour
        var nameChoice = LibraryChoice(sort: .name, down: false)
        XCTAssertEqual(nameChoice.shown(list, downloaded: downloaded).map(\.id), ["2", "1", "3"])
        nameChoice.down = true
        XCTAssertEqual(nameChoice.shown(list, downloaded: downloaded).map(\.id), ["3", "1", "2"])

        // Date added & Times watched
        XCTAssertEqual(LibraryChoice(sort: .added, down: true).shown(list, downloaded: downloaded).map(\.id), ["3", "1", "2"])
        XCTAssertEqual(LibraryChoice(sort: .times, down: true).shown(list, downloaded: downloaded).map(\.id), ["1", "2", "3"])

        // Best preserves input order for default sort
        XCTAssertEqual(LibraryChoice().shown([c, a, b], downloaded: downloaded, best: true).map(\.id), ["3", "1", "2"])

        // Downloaded AND + Watch status OR + Hide
        var filtered = LibraryChoice()
        filtered = filtered.withFilter(.downloaded, 1).withFilter(.watched, -1)
        XCTAssertEqual(filtered.shown(list, downloaded: downloaded).map(\.id), ["3"])

        var multiStatus = LibraryChoice().withFilter(.watched, 1).withFilter(.started, 1)
        XCTAssertEqual(multiStatus.shown(list, downloaded: downloaded).map(\.id), ["2", "1"])

        // Type filter active only when grouped
        var groupedType = LibraryChoice(group: .categories).withFilter(.series, 1)
        XCTAssertEqual(groupedType.shown(list, downloaded: downloaded).map(\.id), ["2"])
    }

    func testChoicePersistenceIsolatesAccountAndViewer() {
        let defaults = freshDefaults()
        let saved = LibraryChoice(sort: .name, down: true, filters: [.watched: 1], showTitles: true, group: .status)
        saved.save(account: "acct-a", viewer: "main", defaults: defaults)

        XCTAssertEqual(LibraryChoice.load(account: "acct-a", viewer: "main", defaults: defaults), saved)
        XCTAssertEqual(LibraryChoice.load(account: "acct-a", viewer: "kids", defaults: defaults), LibraryChoice())
        XCTAssertEqual(LibraryChoice.load(account: "acct-b", viewer: "main", defaults: defaults), LibraryChoice())

        LibraryChoice.clearAll(defaults: defaults)
        XCTAssertEqual(LibraryChoice.load(account: "acct-a", viewer: "main", defaults: defaults), LibraryChoice())
    }

    // MARK: - Range Selection, Search Matching & Hold Meta

    func testRangeSelectionForwardBackwardAndFallback() {
        let order = ["a", "b", "c", "d", "e"]
        XCTAssertEqual(libraryRange(ids: ["b"], held: "d", order: order), ["b", "c", "d"])
        XCTAssertEqual(libraryRange(ids: ["d"], held: "b", order: order), ["d", "c", "b"])
        // Existing selections stay, no duplicates
        XCTAssertEqual(libraryRange(ids: ["b", "e"], held: "d", order: order), ["b", "e", "c", "d"])
        // Anchor outside current tab falls back to adding held
        XCTAssertEqual(libraryRange(ids: ["z"], held: "c", order: order), ["z", "c"])
    }

    func testSearchMatcherAndCountLines() {
        let items = [
            LibraryItem(id: "1", type: "movie", name: "Paper Tigers", last: 10),
            LibraryItem(id: "2", type: "movie", name: "The Paper", last: 50),
            LibraryItem(id: "3", type: "movie", name: "Harbour Paperwork", last: 90),
            LibraryItem(id: "4", type: "movie", name: "Saltwater", last: 100),
        ]
        let matched = LibrarySearchMatch.filter(items, query: "paper")
        // Exact ("The Paper" -> "paper") rank 0, prefix ("Paper Tigers") rank 1, word match ("Harbour Paperwork") rank 2
        XCTAssertEqual(matched.map(\.id), ["2", "1", "3"])

        XCTAssertEqual(librarySearchCount(shown: 0, raw: 0), "In your library · No matches")
        XCTAssertEqual(librarySearchCount(shown: 0, raw: 4), "In your library · 4 hidden by filters")
        XCTAssertEqual(librarySearchCount(shown: 2, raw: 4), "In your library · 2 of 4")
        XCTAssertEqual(librarySearchCount(shown: 4, raw: 4), "In your library · 4")

        let watchedDl = LibraryItem(id: "1", type: "movie", name: "A", watched: true)
        XCTAssertEqual(libraryHoldMeta(watchedDl, downloaded: true), "Film · Watched · Downloaded")
        let zeroProgress = LibraryItem(id: "2", type: "series", name: "B", started: true, progress: 0.0)
        XCTAssertEqual(libraryHoldMeta(zeroProgress, downloaded: false), "Series · In progress")
        let midProgress = LibraryItem(id: "3", type: "series", name: "C", started: true, progress: 0.42)
        XCTAssertEqual(libraryHoldMeta(midProgress, downloaded: false), "Series · 42% in")
    }

    // MARK: - Kids, Hidden Titles & 18+ Safety on Every Read (Saved Ones Too)

    func testAdultMarkerDetectionAndFiltering() {
        XCTAssertTrue(LibrarySafety.isAdult(["adult": true]))
        XCTAssertTrue(LibrarySafety.isAdult(["isAdult": true]))
        XCTAssertTrue(LibrarySafety.isAdult(["behaviorHints": ["adult": true]]))
        XCTAssertTrue(LibrarySafety.isAdult(["genres": ["Drama", "Hentai"]]))
        XCTAssertTrue(LibrarySafety.isAdult(["genre": ["Adult"]]))
        XCTAssertTrue(LibrarySafety.isAdult(["certification": "XXX"]))
        XCTAssertTrue(LibrarySafety.isAdult(["rated": "Rx"]))
        XCTAssertFalse(LibrarySafety.isAdult(["genres": ["Sci-Fi"], "certification": "PG-13"]))

        let clean = LibraryItem(id: "1", type: "movie", name: "Clean")
        let adult = LibraryItem(id: "2", type: "movie", name: "Adult", isAdult: true)

        XCTAssertEqual(LibrarySafety.filterAdult([clean, adult], allowAdult: false, kids: false).map(\.id), ["1"])
        XCTAssertEqual(LibrarySafety.filterAdult([clean, adult], allowAdult: true, kids: true).map(\.id), ["1"], "Kids never sees adult titles even if allowAdult is true")
        XCTAssertEqual(LibrarySafety.filterAdult([clean, adult], allowAdult: true, kids: false).map(\.id), ["1", "2"])
    }

    func testSavedAndLiveReadsEnforceKidsHiddenAnd18Plus() async {
        let kidSafe = LibraryItem(id: "tt99999912", type: "series", name: "Little Robots")
        let hiddenOrOld = LibraryItem(id: "tt99999902", type: "movie", name: "The Long Orbit")
        let adult = LibraryItem(id: "tt99999906", type: "movie", name: "Red Line", isAdult: true)

        // With shared engine present: allowed() filters hidden & Kids-age titles on saved reads too
        let allowedJson = Json.encode([["id": "tt99999912", "type": "series", "name": "Little Robots"]])
        let shared = VeraShared(StubSharedEngine(isHere: true, responses: ["allowed": allowedJson]))

        let savedFiltered = await LibrarySafety.filterRead(
            [kidSafe, hiddenOrOld, adult],
            allowAdult: false,
            kids: true,
            fromCache: true,
            shared: shared
        )
        XCTAssertEqual(savedFiltered.map(\.id), ["tt99999912"])

        // Without shared engine (isHere == false): saved reads on Kids fail closed, and 18+ still strips adult
        let noEngine = VeraShared(StubSharedEngine(isHere: false))
        let kidsCachedWithoutEngine = await LibrarySafety.filterRead(
            [kidSafe, adult],
            allowAdult: false,
            kids: true,
            fromCache: true,
            shared: noEngine
        )
        XCTAssertTrue(kidsCachedWithoutEngine.isEmpty, "Cached Kids reads must fail closed when VeraShared is unavailable")

        let adultCachedWithoutEngine = await LibrarySafety.filterRead(
            [kidSafe, adult],
            allowAdult: false,
            kids: false,
            fromCache: true,
            shared: noEngine
        )
        XCTAssertEqual(adultCachedWithoutEngine.map(\.id), ["tt99999912"])

        // When shared engine is present but `allowed` does not answer (returns nil), Kids fails closed (.unverified(nil))
        // while Adult keeps non-adult items visible (.unverified(fallback)) without overwriting cache with [].
        let timedOut = VeraShared(StubSharedEngine(isHere: true, responses: [:]))
        let kidsNoAnswer = await LibrarySafety.filterReadOutcome(
            [kidSafe, adult], allowAdult: false, kids: true, fromCache: false, shared: timedOut
        )
        XCTAssertEqual(kidsNoAnswer, .unverified(fallback: nil))

        let adultNoAnswer = await LibrarySafety.filterReadOutcome(
            [kidSafe, adult], allowAdult: false, kids: false, fromCache: false, shared: timedOut
        )
        XCTAssertEqual(adultNoAnswer, .unverified(fallback: [kidSafe]))

        // Cached reads NEVER display unverified rows when shared.allowed returns nil (even for adults)
        let adultCachedNoAnswer = await LibrarySafety.filterReadOutcome(
            [kidSafe, adult], allowAdult: false, kids: false, fromCache: true, shared: timedOut
        )
        XCTAssertEqual(adultCachedNoAnswer, .unverified(fallback: nil))

        // Distinguish an explicit empty answer `[]` from `nil` (no answer)
        let emptyAnswer = VeraShared(StubSharedEngine(isHere: true, responses: ["allowed": "[]"]))
        let kidsEmpty = await LibrarySafety.filterReadOutcome(
            [kidSafe], allowAdult: false, kids: true, fromCache: false, shared: emptyAnswer
        )
        XCTAssertEqual(kidsEmpty, .verified([]))

        let adultEmpty = await LibrarySafety.filterReadOutcome(
            [kidSafe], allowAdult: false, kids: false, fromCache: false, shared: emptyAnswer
        )
        XCTAssertEqual(adultEmpty, .verified([]))
    }

    func testDiskCachePreservesAdultMarkerAndStoresNoUrlsOrHeaders() {
        let defaults = freshDefaults()
        let item = LibraryItem(
            id: "tt99999906",
            type: "movie",
            name: "Red Line",
            poster: "https://user:secret@cdn.example/poster.jpg",
            background: "https://cdn.example/bg.jpg?token=abc123",
            logo: "drawn:logo-red",
            isAdult: true
        )
        LibraryLane.saveCached([item], account: "acct-1", viewerTag: "main:0", defaults: defaults)

        let raw = defaults.string(forKey: "library.items.acct-1.main:0") ?? ""
        XCTAssertFalse(raw.contains("headers"))
        XCTAssertFalse(raw.contains("secret"))
        XCTAssertFalse(raw.contains("abc123"))

        let readBack = LibraryLane.readCached(account: "acct-1", viewerTag: "main:0", defaults: defaults)
        XCTAssertEqual(readBack?.count, 1)
        XCTAssertEqual(readBack?.first?.isAdult, true)
        XCTAssertNil(readBack?.first?.poster)
        XCTAssertNil(readBack?.first?.background)
        XCTAssertEqual(readBack?.first?.logo, "drawn:logo-red")

        // Turning Kids ON changes viewerTag ("main:0" -> "main:1") so previous cache is never read
        XCTAssertNil(LibraryLane.readCached(account: "acct-1", viewerTag: "main:1", defaults: defaults))
    }

    // MARK: - Viewer Switch & Download Launch Guards

    @MainActor
    func testLibraryLaneForgetClearsAllViewerState() {
        let lane = LibraryLane()
        lane.all = [LibraryItem(id: "1", type: "movie", name: "One")]
        lane.categories = [LibraryCategory(id: "c1", name: "Cat", ids: ["1"])]
        lane.searchQuery = "one"
        lane.searchMatches = lane.all
        lane.selection.start("1")
        lane.tabKey = "c:c1"
        let seqBefore = lane.downloadPlaySeq

        lane.forget()

        XCTAssertNil(lane.all)
        XCTAssertTrue(lane.categories.isEmpty)
        XCTAssertNil(lane.searchQuery)
        XCTAssertNil(lane.searchMatches)
        XCTAssertFalse(lane.selection.on)
        XCTAssertEqual(lane.tabKey, "all")
        XCTAssertGreaterThan(lane.downloadPlaySeq, seqBefore)
    }

    func testDownloadLaunchGuardRejectsViewerSwitchKidsFlipAndOwnershipLoss() {
        // Same viewer, owns download -> allowed
        XCTAssertTrue(LibraryLane.mayContinueDownloadPlay(
            startingViewerId: "main", startingViewerTag: "main:0",
            currentViewerId: "main", currentViewerTag: "main:0",
            kidsNow: false, ownsDownload: true
        ))

        // Viewer switched mid-await -> rejected
        XCTAssertFalse(LibraryLane.mayContinueDownloadPlay(
            startingViewerId: "main", startingViewerTag: "main:0",
            currentViewerId: "guest", currentViewerTag: "guest:0",
            kidsNow: false, ownsDownload: true
        ))

        // Same viewer id turned into Kids profile mid-await -> rejected
        XCTAssertFalse(LibraryLane.mayContinueDownloadPlay(
            startingViewerId: "main", startingViewerTag: "main:0",
            currentViewerId: "main", currentViewerTag: "main:1",
            kidsNow: true, ownsDownload: true
        ))

        // Account switched / signed out -> ownership lost -> rejected
        XCTAssertFalse(LibraryLane.mayContinueDownloadPlay(
            startingViewerId: "main", startingViewerTag: "main:0",
            currentViewerId: "main", currentViewerTag: "main:0",
            kidsNow: false, ownsDownload: false
        ))

        // Offline start -> Kids profile detected mid-await -> rejected
        XCTAssertFalse(LibraryLane.mayContinueDownloadPlay(
            startingViewerId: nil, startingViewerTag: nil,
            currentViewerId: "three", currentViewerTag: "three:1",
            kidsNow: true, ownsDownload: true
        ))

        // Offline start -> non-Kids viewer remains open -> allowed
        XCTAssertTrue(LibraryLane.mayContinueDownloadPlay(
            startingViewerId: nil, startingViewerTag: nil,
            currentViewerId: "main", currentViewerTag: "main:0",
            kidsNow: false, ownsDownload: true
        ))
    }

    // MARK: - Review fixes: offline hanging engine timeout & category save failure guards

    private final class HangingSharedEngine: SharedEngine, @unchecked Sendable {
        let isHere = true
        private let lock = NSLock()
        private var pending: [CheckedContinuation<String?, Never>] = []

        deinit {
            let list = lock.withLock { () -> [CheckedContinuation<String?, Never>] in
                let copy = pending
                pending.removeAll()
                return copy
            }
            for c in list { c.resume(returning: nil) }
        }

        func ask(_ name: String, _ args: String) async -> String? {
            // Simulates Kotlin Front.viewer() suspending indefinitely while offline waiting for rules
            await withCheckedContinuation { cont in
                lock.withLock { pending.append(cont) }
            }
        }

        func listen(_ name: String, _ args: String) -> AsyncStream<String> {
            AsyncStream { $0.finish() }
        }

        func tell(_ name: String, _ args: String) {}
    }

    func testOfflineCachedReadTimesOutCleanlyWhenEngineNeverAnswers() async {
        let cached = [
            LibraryItem(id: "tt99999901", type: "movie", name: "Harbour Lights"),
            LibraryItem(id: "tt99999902", type: "movie", name: "The Long Orbit"),
        ]
        let hanging = VeraShared(HangingSharedEngine())
        let start = Date()

        let adultOutcome = await LibrarySafety.filterReadOutcome(
            cached,
            allowAdult: false,
            kids: false,
            fromCache: true,
            timeout: .milliseconds(150),
            shared: hanging
        )
        let elapsed = Date().timeIntervalSince(start)
        XCTAssertEqual(adultOutcome, .unverified(fallback: nil), "Cached read must never show unchecked titles when engine hangs")
        XCTAssertLessThan(elapsed, 2.0, "Offline cached read must time out promptly instead of hanging forever")

        let kidsOutcome = await LibrarySafety.filterReadOutcome(
            cached,
            allowAdult: false,
            kids: true,
            fromCache: false,
            timeout: .milliseconds(150),
            shared: hanging
        )
        XCTAssertEqual(kidsOutcome, .unverified(fallback: nil), "Kids live read must fail closed when engine hangs")
    }

    @MainActor
    func testSaveLibraryCategoriesFailsClosedWhenUnloadedOrOffline() async {
        let stremio = Stremio()
        stremio.viewer = Viewer(id: "main", name: "Sam", kids: false)
        let existing = [LibraryCategory(id: "c1", name: "Rainy days", ids: ["tt99999901"])]
        stremio.libraryLane.categories = existing

        // When categoriesLoaded is false, saving must fail and never overwrite synced categories
        stremio.libraryLane.categoriesLoaded = false
        stremio.ready = true
        let savedUnloaded = await stremio.saveLibraryCategories([LibraryCategory(id: "c2", name: "New", ids: [])])
        XCTAssertFalse(savedUnloaded)
        XCTAssertEqual(stremio.libraryLane.categories, existing)

        // When offline (ready == false), saving must fail immediately and leave categories unchanged
        stremio.libraryLane.categoriesLoaded = true
        stremio.ready = false
        let savedOffline = await stremio.saveLibraryCategories([])
        XCTAssertFalse(savedOffline)
        XCTAssertEqual(stremio.libraryLane.categories, existing)
    }
}
