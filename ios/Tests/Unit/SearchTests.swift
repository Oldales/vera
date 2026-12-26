import XCTest
@testable import Dxbi

/** Typed search state, filters, recents isolation, offline retry, and shared engine wiring (lane 3) */
@MainActor
final class SearchTests: XCTestCase {
    private final class FakeSearchEngine: SharedEngine, @unchecked Sendable {
        let isHere: Bool
        private let lock = NSLock()
        private var responses: [String: [String]]
        private var seen: [(name: String, args: JSON)] = []

        init(isHere: Bool = true, responses: [String: [String]] = [:]) {
            self.isHere = isHere
            self.responses = responses
        }

        var asked: [(name: String, args: JSON)] { lock.withLock { seen } }

        func setResponses(_ next: [String: [String]]) {
            lock.withLock { responses = next }
        }

        func ask(_ name: String, _ args: String) async -> String? {
            let parsed = Json.decode(args) as? JSON ?? [:]
            return lock.withLock {
                seen.append((name, parsed))
                return responses[name]?.first
            }
        }

        func listen(_ name: String, _ args: String) -> AsyncStream<String> {
            let parsed = Json.decode(args) as? JSON ?? [:]
            let steps: [String] = lock.withLock {
                seen.append((name, parsed))
                return responses[name] ?? []
            }
            return AsyncStream { stream in
                steps.forEach { stream.yield($0) }
                stream.finish()
            }
        }

        func tell(_ name: String, _ args: String) {
            let parsed = Json.decode(args) as? JSON ?? [:]
            lock.withLock { seen.append((name, parsed)) }
        }
    }

    private func freshDefaults() -> UserDefaults {
        let suite = "com.oldales.vera.tests.search.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
        addTeardownBlock { defaults.removePersistentDomain(forName: suite) }
        return defaults
    }

    private func waitUntil(_ condition: @escaping @MainActor () -> Bool) async {
        for _ in 0..<200 {
            if condition() { return }
            try? await Task.sleep(for: .milliseconds(10))
        }
    }

    func testDecadeSliderRules() {
        XCTAssertTrue(SearchDecades.set(from: 0, to: SearchDecades.all.count - 1).isEmpty)
        XCTAssertEqual(SearchDecades.sliderLabel(lo: 0, hi: SearchDecades.all.count - 1), "Any")
        XCTAssertNil(SearchDecades.chipLabel(for: []))

        let nineties = SearchDecades.set(from: 7, to: 7)
        XCTAssertEqual(nineties, [1990])
        XCTAssertEqual(SearchDecades.chipLabel(for: nineties), "1990s")
        XCTAssertEqual(SearchDecades.sliderLabel(lo: 7, hi: 7), "1990s")

        let span = SearchDecades.set(from: 0, to: 4)
        XCTAssertEqual(SearchDecades.chipLabel(for: span), "Older–1960s")
        XCTAssertEqual(SearchDecades.sliderLabel(lo: 0, hi: 4), "Older – 1960s")
        XCTAssertEqual(SearchDecades.range(of: [1915, 1960]).lo, 0)
        XCTAssertEqual(SearchDecades.range(of: [1915, 1960]).hi, 4)
    }

    func testSearchChoicesRules() {
        var choices = SearchChoices()
        XCTAssertEqual(SearchChoices.orders(tmdb: true), [.best, .rated, .newest, .oldest, .az])
        XCTAssertEqual(SearchChoices.orders(tmdb: false), [.best, .newest, .oldest, .az])
        XCTAssertFalse(choices.hasSheetChanges)

        choices.selectOrder(.rated)
        XCTAssertEqual(choices.order, .rated)
        XCTAssertFalse(choices.reverse)
        XCTAssertEqual(choices.sortLabel, "Highest rated")
        XCTAssertEqual(choices.ratedDirectionLabel, "Highest first")

        choices.selectOrder(.rated)
        XCTAssertTrue(choices.reverse)
        XCTAssertEqual(choices.sortLabel, "Lowest rated")
        XCTAssertEqual(choices.ratedDirectionLabel, "Lowest first")

        choices.selectOrder(.newest)
        XCTAssertEqual(choices.order, .newest)
        XCTAssertFalse(choices.reverse)

        choices.toggleGenre("Drama")
        XCTAssertEqual(choices.genres["Drama"], .only)
        choices.toggleGenre("Drama")
        XCTAssertEqual(choices.genres["Drama"], .hidden)
        choices.toggleGenre("Drama")
        XCTAssertNil(choices.genres["Drama"])

        choices.type = "series"
        choices.rating = 7
        choices.hideWatched = true
        choices.decades = [2010, 2020]
        choices.genres = ["Drama": .only]

        let clearedFilters = choices.withoutFilters
        XCTAssertEqual(clearedFilters.type, "series")
        XCTAssertEqual(clearedFilters.order, .newest)
        XCTAssertEqual(clearedFilters.count, 0)

        var fresh = choices
        fresh.resetForNewQuery()
        XCTAssertEqual(fresh.type, "all")
        XCTAssertEqual(fresh.order, .newest)
        XCTAssertTrue(fresh.hideWatched)
        XCTAssertEqual(fresh.rating, 0)
        XCTAssertTrue(fresh.decades.isEmpty)
        XCTAssertTrue(fresh.genres.isEmpty)
    }

    func testTypedSearchLifecycleFiltersAndRefresh() async {
        let engine = FakeSearchEngine(responses: [
            "search": [
                #"{"words":"orbit","state":"loading","waiting":true,"titles":[]}"#,
                #"{"words":"orbit","state":"results","waiting":false,"facts":"done","titles":[{"id":"tt99999902","type":"movie","name":"The Long Orbit","year":"2025"},{"id":"tt99999911","type":"series","name":"North Station","year":"2021-","label":"Season 2"}]}"#,
            ],
            "searchPage": [
                #"{"top":{"id":"tt99999902","type":"movie","name":"The Long Orbit","year":"2025","tmdbGenres":["Science Fiction"]},"titles":[{"id":"tt99999911","type":"series","name":"North Station","year":"2021-","label":"Season 2"}],"hiddenWatched":1,"genres":[{"name":"Science Fiction","count":2},{"name":"Drama","count":1}]}"#,
            ],
        ])
        let lane = SearchLane(shared: VeraShared(engine), defaults: freshDefaults())
        lane.syncViewer(id: "main", tag: "main:0", stremio: nil)
        lane.runTypedSearch("orbit", stremio: nil)

        await waitUntil { lane.page != nil }
        XCTAssertTrue(lane.usingShared)
        XCTAssertEqual(lane.found?.state, .results)
        XCTAssertEqual(lane.page?.top?.title.name, "The Long Orbit")
        XCTAssertEqual(lane.page?.titles.first?.label, "Season 2")
        XCTAssertEqual(lane.page?.hiddenWatched, 1)
        XCTAssertEqual(lane.visibleTypes.map(\.id), ["all", "movie", "series"])

        var updated = lane.choices
        updated.rating = 8
        updated.genres = ["Drama": .hidden]
        updated.hideWatched = true
        lane.updateChoices(updated)
        XCTAssertEqual(lane.activeChips.map(\.label), ["Not Drama", "8+", "Hiding watched"])
        XCTAssertEqual(lane.genresSummary, "Not Drama")

        await waitUntil { engine.asked.filter { $0.name == "searchPage" }.count >= 2 }
        let lastChoices = engine.asked.last(where: { $0.name == "searchPage" })?.args.object("choices")
        XCTAssertEqual(lastChoices?.int("rating"), 8)
        XCTAssertEqual(lastChoices?.bool("hideWatched"), true)
        XCTAssertEqual(lastChoices?.object("genres")?.int("Drama"), -1)

        // Returning from a title page re-reads `searchPage` so hidden/watched/kids rules stay fresh
        lane.refreshPageIfNeeded()
        await waitUntil { engine.asked.filter { $0.name == "searchPage" }.count >= 3 }
        XCTAssertGreaterThanOrEqual(engine.asked.filter { $0.name == "searchPage" }.count, 3)
    }

    func testEmptySearchLoadsCloseTo() async {
        let engine = FakeSearchEngine(responses: [
            "search": [#"{"words":"orbt","state":"empty","waiting":false,"titles":[]}"#],
            "closeTo": [#"[{"id":"tt99999902","type":"movie","name":"The Long Orbit","year":"2025"},{"id":"tt99999901","type":"movie","name":"Harbour Lights","year":"2024"},{"id":"tt99999903","type":"movie","name":"Paper Tigers","year":"2023"},{"id":"tt99999904","type":"movie","name":"Saltwater","year":"2022"}]"#],
        ])
        let lane = SearchLane(shared: VeraShared(engine), defaults: freshDefaults())
        lane.syncViewer(id: "main", tag: "main:0", stremio: nil)
        lane.runTypedSearch("orbt", stremio: nil)

        await waitUntil { !lane.closeTo.isEmpty }
        XCTAssertEqual(lane.found?.state, .empty)
        XCTAssertEqual(lane.closeTo.count, 3)
        XCTAssertEqual(lane.closeTo.first?.name, "The Long Orbit")
    }

    func testFailedSearchRetriesAutomaticallyWhenBackOnline() async {
        let engine = FakeSearchEngine(responses: [
            "search": [#"{"words":"orbit","state":"failed","waiting":false,"titles":[]}"#],
        ])
        let lane = SearchLane(shared: VeraShared(engine), defaults: freshDefaults())
        lane.syncViewer(id: "main", tag: "main:0", stremio: nil)
        lane.handleConnectivity(offline: true)
        lane.runTypedSearch("orbit", stremio: nil)

        await waitUntil { lane.found?.state == .failed }
        XCTAssertTrue(lane.isOffline)

        engine.setResponses([
            "search": [#"{"words":"orbit","state":"results","waiting":false,"titles":[{"id":"tt99999902","type":"movie","name":"The Long Orbit"}]}"#],
            "searchPage": [#"{"top":null,"titles":[{"id":"tt99999902","type":"movie","name":"The Long Orbit"}],"hiddenWatched":0,"genres":[]}"#],
        ])
        lane.handleConnectivity(offline: false)

        await waitUntil { lane.found?.state == .results && lane.page != nil }
        let searchCalls = engine.asked.filter { $0.name == "search" }
        XCTAssertEqual(searchCalls.count, 2)
        XCTAssertEqual(searchCalls.last?.args.bool("again"), true)
    }

    func testRecentsIsolationAndUndoAcrossViewers() {
        let defaults = freshDefaults()
        let lane = SearchLane(shared: VeraShared(NoEngineYet()), defaults: defaults)

        lane.syncViewer(id: "adult", tag: "adult:0", stremio: nil)
        lane.recordRecent("a") // too short, ignored
        XCTAssertTrue(lane.recents.isEmpty)

        lane.recordRecent("the long orbit", opened: Title(id: "tt99999902", type: "movie", name: "The Long Orbit"))
        lane.recordRecent("north station")
        lane.recordRecent("THE LONG ORBIT") // deduplicated case-insensitively and moved to top
        XCTAssertEqual(lane.recents.map(\.query), ["THE LONG ORBIT", "north station"])

        for i in 1...12 { lane.recordRecent("query \(i)") }
        XCTAssertEqual(lane.recents.count, SearchLane.maxRecents)

        let cleared = lane.clearRecents()
        XCTAssertTrue(lane.recents.isEmpty)
        lane.restoreRecents(cleared.previous, for: cleared.viewerId)
        XCTAssertEqual(lane.recents.count, SearchLane.maxRecents)

        // Switching to a kids viewer never leaks adult recents or state
        lane.syncViewer(id: "kids", tag: "kids:1", stremio: nil)
        XCTAssertTrue(lane.recents.isEmpty)

        // Undo from the previous viewer cannot write into the new viewer's recents
        lane.restoreRecents(cleared.previous, for: cleared.viewerId)
        XCTAssertTrue(lane.recents.isEmpty)

        // Switching back loads adult's own recents again
        lane.syncViewer(id: "adult", tag: "adult:0", stremio: nil)
        XCTAssertEqual(lane.recents.count, SearchLane.maxRecents)
    }

    func testLegacyNewlineRecentsMigration() {
        let defaults = freshDefaults()
        defaults.set("Harbour Lights\nNorth Station\nx", forKey: "recentSearches.main")
        let lane = SearchLane(shared: VeraShared(NoEngineYet()), defaults: defaults)
        lane.syncViewer(id: "main", tag: "main:0", stremio: nil)
        XCTAssertEqual(lane.recents.map(\.query), ["Harbour Lights", "North Station"])
    }

    func testFallbackWhenSharedEngineIsNotHere() {
        let lane = SearchLane(shared: VeraShared(NoEngineYet()), defaults: freshDefaults())
        lane.syncViewer(id: "main", tag: "main:0", stremio: nil)
        lane.runTypedSearch("orbit", stremio: nil)
        XCTAssertFalse(lane.usingShared)
        XCTAssertFalse(lane.sharedPending)
        XCTAssertNil(lane.found)
    }

    func testConfigWithoutTmdbClearsHighestRatedOrder() {
        let lane = SearchLane(shared: VeraShared(NoEngineYet()), defaults: freshDefaults())
        var choices = SearchChoices()
        choices.selectOrder(.rated)
        lane.updateChoices(choices)
        XCTAssertEqual(lane.choices.order, .rated)

        lane.applyConfig(["tmdb": false, "keyed": false, "genres": []])
        XCTAssertFalse(lane.hasTmdb)
        XCTAssertEqual(lane.choices.order, .best)
        XCTAssertFalse(lane.choices.reverse)
    }
}
