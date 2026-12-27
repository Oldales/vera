import SwiftUI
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

    func testScrollingOverTheDecadesIsNoSlide() {
        XCTAssertFalse(SearchDecades.isSlide(CGSize(width: 0, height: -12)))
        XCTAssertFalse(SearchDecades.isSlide(CGSize(width: 8, height: 12)))
        XCTAssertFalse(SearchDecades.isSlide(CGSize(width: 10, height: 10)))
        XCTAssertTrue(SearchDecades.isSlide(CGSize(width: -12, height: 3)))
    }

    func testCoincidentDecadeHandlesCanMoveApartAtEdges() {
        let last = SearchDecades.all.count - 1
        // Stuck-at-2020s regression: both thumbs at last step must pick .lo and move left
        let atRight = SearchDecades.pickDragEnd(lo: last, hi: last, startStep: last, dragDeltaX: -12)
        XCTAssertEqual(atRight, .lo)
        let movedLeft = SearchDecades.applyDrag(end: atRight, lo: last, hi: last, step: last - 2)
        XCTAssertEqual(movedLeft.lo, last - 2)
        XCTAssertEqual(movedLeft.hi, last)

        // Both thumbs at Older (0, 0) must pick .hi and move right
        let atLeft = SearchDecades.pickDragEnd(lo: 0, hi: 0, startStep: 0, dragDeltaX: 12)
        XCTAssertEqual(atLeft, .hi)
        let movedRight = SearchDecades.applyDrag(end: atLeft, lo: 0, hi: 0, step: 3)
        XCTAssertEqual(movedRight.lo, 0)
        XCTAssertEqual(movedRight.hi, 3)

        // Coincident in the middle follows drag direction
        XCTAssertEqual(SearchDecades.pickDragEnd(lo: 5, hi: 5, startStep: 5, dragDeltaX: -6), .lo)
        XCTAssertEqual(SearchDecades.pickDragEnd(lo: 5, hi: 5, startStep: 5, dragDeltaX: 6), .hi)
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

    /** If connectivity returns while a search is still loading and fails afterward, auto-retry still fires once */
    func testReconnectWhileLoadingTriggersAutoRetryWhenFailureArrives() async {
        final class SequencedEngine: SharedEngine, @unchecked Sendable {
            let isHere = true
            private let lock = NSLock()
            private var callCount = 0
            private var finishLoading: (() -> Void)?
            var askedAgain: [Bool] = []

            func ask(_ name: String, _ args: String) async -> String? {
                if name == "searchPage" {
                    return #"{"top":null,"titles":[{"id":"tt99999902","type":"movie","name":"The Long Orbit"}],"hiddenWatched":0,"genres":[]}"#
                }
                return nil
            }

            func listen(_ name: String, _ args: String) -> AsyncStream<String> {
                let parsed = Json.decode(args) as? JSON ?? [:]
                let count: Int = lock.withLock {
                    callCount += 1
                    askedAgain.append(parsed.bool("again"))
                    return callCount
                }
                if count == 1 {
                    return AsyncStream { stream in
                        stream.yield(#"{"words":"orbit","state":"loading","waiting":true,"titles":[]}"#)
                        self.lock.withLock {
                            self.finishLoading = {
                                stream.yield(#"{"words":"orbit","state":"failed","waiting":false,"titles":[]}"#)
                                stream.finish()
                            }
                        }
                    }
                }
                return AsyncStream { stream in
                    stream.yield(#"{"words":"orbit","state":"results","waiting":false,"titles":[{"id":"tt99999902","type":"movie","name":"The Long Orbit"}]}"#)
                    stream.finish()
                }
            }

            func emitFailureNow() {
                let block = lock.withLock { finishLoading }
                block?()
            }

            func tell(_ name: String, _ args: String) {}
        }

        let engine = SequencedEngine()
        let lane = SearchLane(shared: VeraShared(engine), defaults: freshDefaults())
        lane.syncViewer(id: "main", tag: "main:0", stremio: nil)
        lane.handleConnectivity(offline: true)
        lane.runTypedSearch("orbit", stremio: nil)

        await waitUntil { lane.found?.state == .loading }
        // Connectivity returns BEFORE the failed result arrives
        lane.handleConnectivity(offline: false)
        engine.emitFailureNow()

        await waitUntil { lane.found?.state == .results && lane.page != nil }
        XCTAssertEqual(engine.askedAgain, [false, true])
    }

    /** Filtered-empty suggestions come strictly from `searchPage` so hidden/kids/18+ titles in `found.titles` never leak */
    func testFilteredEmptySuggestionsComeFromSearchPage() async {
        final class SafetySearchEngine: SharedEngine, @unchecked Sendable {
            let isHere = true
            private let lock = NSLock()
            var pageCalls: [JSON] = []

            func ask(_ name: String, _ args: String) async -> String? {
                guard name == "searchPage" else { return nil }
                let parsed = Json.decode(args) as? JSON ?? [:]
                let choices = parsed.object("choices") ?? [:]
                lock.withLock { pageCalls.append(choices) }
                // With rating filter active, nothing matches; relaxed call still drops hidden title tt99999999
                if choices.int("rating") > 0 {
                    return #"{"top":null,"titles":[],"hiddenWatched":0,"genres":[]}"#
                }
                return #"{"top":null,"titles":[{"id":"tt99999902","type":"movie","name":"The Long Orbit","year":"2025"}],"hiddenWatched":0,"genres":[]}"#
            }

            func listen(_ name: String, _ args: String) -> AsyncStream<String> {
                AsyncStream { stream in
                    stream.yield(#"{"words":"orbit","state":"results","waiting":false,"titles":[{"id":"tt99999999","type":"movie","name":"Hidden Adult Title"},{"id":"tt99999902","type":"movie","name":"The Long Orbit","year":"2025"}]}"#)
                    stream.finish()
                }
            }

            func tell(_ name: String, _ args: String) {}
        }

        let engine = SafetySearchEngine()
        let lane = SearchLane(shared: VeraShared(engine), defaults: freshDefaults())
        lane.syncViewer(id: "kids", tag: "kids:1", stremio: nil)
        lane.runTypedSearch("orbit", stremio: nil)
        await waitUntil { lane.found?.state == .results }

        // User switches to Films and sets 8+ rating filter after searching
        var filtered = lane.choices
        filtered.type = "movie"
        filtered.rating = 8
        lane.updateChoices(filtered)

        await waitUntil { lane.page?.count == 0 && !lane.fallbackSuggestions.isEmpty }
        XCTAssertEqual(lane.page?.count, 0)
        XCTAssertEqual(lane.fallbackSuggestions.map(\.title.id), ["tt99999902"])
        XCTAssertFalse(lane.fallbackSuggestions.contains(where: { $0.title.id == "tt99999999" }))
        // Relaxed call kept the active Films tab while clearing the rating filter
        XCTAssertEqual(engine.pageCalls.last?.string("type"), "movie")
        XCTAssertEqual(engine.pageCalls.last?.int("rating"), 0)
    }

    func testRecentsIsolationAndUndoAcrossViewers() {
        let defaults = freshDefaults()
        let lane = SearchLane(shared: VeraShared(NoEngine()), defaults: defaults)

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
        let lane = SearchLane(shared: VeraShared(NoEngine()), defaults: defaults)
        lane.syncViewer(id: "main", tag: "main:0", stremio: nil)
        XCTAssertEqual(lane.recents.map(\.query), ["Harbour Lights", "North Station"])
    }

    func testFallbackWhenSharedEngineIsNotHere() {
        let lane = SearchLane(shared: VeraShared(NoEngine()), defaults: freshDefaults())
        lane.syncViewer(id: "main", tag: "main:0", stremio: nil)
        lane.runTypedSearch("orbit", stremio: nil)
        XCTAssertFalse(lane.usingShared)
        XCTAssertFalse(lane.sharedPending)
        XCTAssertNil(lane.found)
    }

    func testConfigWithoutTmdbClearsHighestRatedOrder() {
        let lane = SearchLane(shared: VeraShared(NoEngine()), defaults: freshDefaults())
        var choices = SearchChoices()
        choices.selectOrder(.rated)
        lane.updateChoices(choices)
        XCTAssertEqual(lane.choices.order, .rated)

        lane.applyConfig(["tmdb": false, "keyed": false, "genres": []])
        XCTAssertFalse(lane.hasTmdb)
        XCTAssertEqual(lane.choices.order, .best)
        XCTAssertFalse(lane.choices.reverse)
    }

    /** A person or genre shortcut with 0 titles settles to `.empty` ("0 titles", not "Searching…") and loads Close to */
    func testPersonShortcutWithEmptyTitlesIsNotSearchingAndLoadsCloseTo() async {
        let engine = FakeSearchEngine(responses: [
            "search": [#"{"words":"marta","state":"empty","waiting":false,"titles":[]}"#],
            "closeTo": [#"[{"id":"tt99999911","type":"series","name":"North Station","year":"2021-"}]"#],
        ])
        let lane = SearchLane(shared: VeraShared(engine), defaults: freshDefaults())
        lane.syncViewer(id: "main", tag: "main:0", stremio: nil)
        lane.runTypedSearch("marta", stremio: nil)

        await waitUntil { lane.found?.state == .empty && !lane.closeTo.isEmpty }
        lane.applyShortcuts(["people": [["id": 102, "name": "Marta Lind", "role": "Acting"]]], for: "marta")
        XCTAssertNil(lane.page)
        XCTAssertFalse(lane.isSearchingTitles)
        XCTAssertEqual(lane.visiblePeople.map(\.name), ["Marta Lind"])
        XCTAssertEqual(lane.closeTo.map(\.name), ["North Station"])
    }

    /** Typing a person's full name still shows their shortcut so tapping opens `Route.person` */
    func testVisiblePeopleKeepsExactNameMatchForPersonPage() async {
        let engine = FakeSearchEngine(responses: [
            "search": [#"{"words":"ada","state":"results","waiting":false,"titles":[]}"#],
            "searchPage": [#"{"top":null,"titles":[],"hiddenWatched":0,"genres":[]}"#],
        ])
        let lane = SearchLane(shared: VeraShared(engine), defaults: freshDefaults())
        lane.syncViewer(id: "main", tag: "main:0", stremio: nil)
        lane.runTypedSearch("ada", stremio: nil)
        lane.applyShortcuts(["people": [["id": 101, "name": "Ada Moreau", "role": "Acting"]]], for: "ada")
        XCTAssertEqual(lane.visiblePeople.map(\.name), ["Ada Moreau"])

        lane.runTypedSearch("Ada Moreau", stremio: nil)
        lane.applyShortcuts(["people": [["id": 101, "name": "Ada Moreau", "role": "Acting"]]], for: "Ada Moreau")
        XCTAssertEqual(lane.visiblePeople.map(\.name), ["Ada Moreau"])
        XCTAssertEqual(PersonRef(lane.visiblePeople[0]), PersonRef(name: "Ada Moreau", id: 101))
    }

    /** A merged season card carries `openVideoId` into `TitleRef.videoId` and hides "Mark as watched" in its hold menu */
    func testSeasonCardRefCarriesOpenVideoIdAndHidesMarkWatched() {
        let season = FoundTitle([
            "id": "tt99999911",
            "type": "series",
            "name": "North Station",
            "label": "Season 2",
            "openVideoId": "tt99999911:2:1",
        ])
        XCTAssertEqual(season.ref(), TitleRef(type: "series", id: "tt99999911", name: "North Station", play: false, videoId: "tt99999911:2:1"))
        XCTAssertEqual(season.ref(play: true), TitleRef(type: "series", id: "tt99999911", name: "North Station", play: true, videoId: "tt99999911:2:1"))
        XCTAssertFalse(season.showsWatchedInHoldMenu)

        let plain = FoundTitle([
            "id": "tt99999902",
            "type": "movie",
            "name": "The Long Orbit",
        ])
        XCTAssertEqual(plain.ref(), TitleRef(type: "movie", id: "tt99999902", name: "The Long Orbit", play: false, videoId: nil))
        XCTAssertTrue(plain.showsWatchedInHoldMenu)

        let blank = FoundTitle([
            "id": "tt99999902",
            "type": "movie",
            "name": "The Long Orbit",
            "openVideoId": "",
        ])
        XCTAssertNil(blank.ref().videoId)
        XCTAssertTrue(blank.showsWatchedInHoldMenu)
    }

    /** Genre shortcut Discover link preserves the requested type and prevents `discoverStart()` from overwriting it */
    func testDiscoverGenreLinkAndAutoStartGuard() {
        let movieRow = Row(["index": 0, "key": "popular", "name": "Popular", "type": "movie", "addon": "Fixture", "discover": "#/discover/fixture/movie/popular?genre=Drama", "state": "Ready"])
        let seriesRow = Row(["index": 1, "key": "popular-s", "name": "Popular", "type": "series", "addon": "Fixture", "discover": "#/discover/fixture/series/popular", "state": "Ready"])

        XCTAssertEqual(
            SearchLane.genreDiscoverLink(from: [movieRow, seriesRow], type: "movie", genre: "Science Fiction"),
            "#/discover/fixture/movie/popular?genre=Science%20Fiction"
        )
        XCTAssertEqual(
            SearchLane.genreDiscoverLink(from: [movieRow, seriesRow], type: "series", genre: "Mystery"),
            "#/discover/fixture/series/popular?genre=Mystery"
        )
        // Never falls back to another type's catalog
        XCTAssertNil(SearchLane.genreDiscoverLink(from: [movieRow], type: "series", genre: "Mystery"))

        let lane = SearchLane(shared: VeraShared(NoEngine()), defaults: freshDefaults())
        XCTAssertTrue(lane.shouldAutoStartDiscover(hasRequest: false))
        lane.discoverRequested = true
        XCTAssertFalse(lane.shouldAutoStartDiscover(hasRequest: false))
        lane.forget()
        XCTAssertTrue(lane.shouldAutoStartDiscover(hasRequest: false))
    }

    /** When "Hide what I've watched" is off, the hidden-watched note never shows and nothing is left out */
    func testHiddenWatchedNoteFollowsHideWatchedSwitch() async {
        final class WatchedEngine: SharedEngine, @unchecked Sendable {
            let isHere = true
            func ask(_ name: String, _ args: String) async -> String? {
                guard name == "searchPage" else { return nil }
                let parsed = Json.decode(args) as? JSON ?? [:]
                let hide = parsed.object("choices")?.bool("hideWatched") == true
                if hide {
                    return #"{"top":null,"titles":[{"id":"tt99999902","type":"movie","name":"The Long Orbit","year":"2025"}],"hiddenWatched":1,"genres":[]}"#
                }
                return #"{"top":null,"titles":[{"id":"tt99999901","type":"movie","name":"Harbour Lights","watched":true,"year":"2024"},{"id":"tt99999902","type":"movie","name":"The Long Orbit","year":"2025"}],"hiddenWatched":2,"genres":[]}"#
            }
            func listen(_ name: String, _ args: String) -> AsyncStream<String> {
                AsyncStream { stream in
                    stream.yield(#"{"words":"orbit","state":"results","waiting":false,"titles":[{"id":"tt99999901","type":"movie","name":"Harbour Lights","watched":true},{"id":"tt99999902","type":"movie","name":"The Long Orbit"}]}"#)
                    stream.finish()
                }
            }
            func tell(_ name: String, _ args: String) {}
        }

        let lane = SearchLane(shared: VeraShared(WatchedEngine()), defaults: freshDefaults())
        lane.syncViewer(id: "main", tag: "main:0", stremio: nil)
        lane.runTypedSearch("orbit", stremio: nil)

        await waitUntil { lane.page != nil }
        XCTAssertFalse(lane.choices.hideWatched)
        XCTAssertEqual(lane.shownHiddenWatched, 0)
        XCTAssertEqual(lane.page?.titles.count, 2)

        var next = lane.choices
        next.hideWatched = true
        lane.updateChoices(next)
        await waitUntil { lane.page?.titles.count == 1 }
        XCTAssertEqual(lane.shownHiddenWatched, 1)
    }

    // MARK: - Part 2: Search Home (Moods, Custom Moods, Genres, Studios, SVG Icons)

    func testSvgPathParserHandlesLinesCurvesArcsAndClose() {
        let sun = SearchSvgPath.parse("M12 7a5 5 0 1 0 0 10a5 5 0 1 0 0-10z")
        XCTAssertFalse(sun.isEmpty)
        XCTAssertEqual(sun.boundingRect.minX, 7, accuracy: 0.5)
        XCTAssertEqual(sun.boundingRect.maxX, 17, accuracy: 0.5)
        XCTAssertEqual(sun.boundingRect.minY, 7, accuracy: 0.5)
        XCTAssertEqual(sun.boundingRect.maxY, 17, accuracy: 0.5)

        let complex = SearchSvgPath.parse("M2 2 L10 2 H14 V10 l2 2 h2 v2 C18 16 14 20 12 20 s-4 -2 -6 -4 Q4 14 4 10 t2 -4 Z")
        XCTAssertFalse(complex.isEmpty)
        XCTAssertTrue(SearchSvgPath.parse("").isEmpty)
    }

    func testMoodAdultUiStateRulesMatchAndroid() {
        // Kids profile: never visible, never saves includeAdult
        let kids = SearchMoodAdultState.evaluate(
            kids: true, moodKidsSafe: false, isEdit: false, adultContent: true,
            initialMoodAdultOnly: false, moodAdultOnly: true, moodAdultOnlyTouched: true, creating: false
        )
        XCTAssertFalse(kids.visible)
        XCTAssertFalse(kids.checked)
        XCTAssertNil(kids.includeAdultForSave)

        // Adult profile with adultContent ON creating an 18+-only mood
        let adultCreate = SearchMoodAdultState.evaluate(
            kids: false, moodKidsSafe: false, isEdit: false, adultContent: true,
            initialMoodAdultOnly: false, moodAdultOnly: true, moodAdultOnlyTouched: true, creating: false
        )
        XCTAssertTrue(adultCreate.visible)
        XCTAssertTrue(adultCreate.enabled)
        XCTAssertTrue(adultCreate.checked)
        XCTAssertTrue(adultCreate.countsAsActive)
        XCTAssertEqual(adultCreate.includeAdultForSave, true)

        // Adult profile with adultContent OFF: new mood cannot enable it
        let adultOffCreate = SearchMoodAdultState.evaluate(
            kids: false, moodKidsSafe: false, isEdit: false, adultContent: false,
            initialMoodAdultOnly: false, moodAdultOnly: true, moodAdultOnlyTouched: true, creating: false
        )
        XCTAssertTrue(adultOffCreate.visible)
        XCTAssertFalse(adultOffCreate.enabled)
        XCTAssertFalse(adultOffCreate.checked)
        XCTAssertNil(adultOffCreate.includeAdultForSave)

        // Editing an existing adult-only mood while adultContent is temporarily OFF: can clear it
        let editPaused = SearchMoodAdultState.evaluate(
            kids: false, moodKidsSafe: false, isEdit: true, adultContent: false,
            initialMoodAdultOnly: true, moodAdultOnly: false, moodAdultOnlyTouched: true, creating: false
        )
        XCTAssertTrue(editPaused.visible)
        XCTAssertTrue(editPaused.enabled)
        XCTAssertFalse(editPaused.checked)
        XCTAssertEqual(editPaused.includeAdultForSave, false)
    }

    func testMoodCatalogKidsFilteringAndGenreShortNames() {
        let kidsSub = SearchMoodCatalog.visibleSubgenres(kids: true)
        let adultSub = SearchMoodCatalog.visibleSubgenres(kids: false)
        XCTAssertLessThan(kidsSub.count, adultSub.count)
        XCTAssertFalse(kidsSub.contains(where: \.adultOnly))
        XCTAssertEqual(SearchMoodCatalog.shortGenreName("Science Fiction"), "Sci-Fi")
        XCTAssertEqual(SearchMoodCatalog.shortGenreName("Drama"), "Drama")

        let allGenres = [
            SearchHomeGenre(id: "28", name: "Action"),
            SearchHomeGenre(id: "16", name: "Animation"),
            SearchHomeGenre(id: "10751", name: "Family"),
            SearchHomeGenre(id: "27", name: "Horror"),
        ]
        let kidsDefault = SearchMoodCatalog.defaultHomeGenres(from: allGenres, kids: true)
        XCTAssertEqual(kidsDefault.first?.name, "Animation")
    }

    func testSearchHomeLoadingTypeSwitchGridTargetsAndForget() async {
        let engine = FakeSearchEngine(responses: [
            "spotlights": [#"[{"id":"new","name":"New releases","line":"Just out.","dark":4278921770,"light":4290766556,"grid":{"type":"all","preset":"New releases"}}]"#],
            "moods": [#"[{"id":"feel-good","name":"Feel-good","line":"Warm comedies","icon":"feelgood","light":4293377895,"ground":4281345556,"custom":false,"favorite":true,"pinned":false,"grid":{"type":"all","preset":"Feel-good"}}]"#],
            "brands": [#"[{"id":"c:1:Northstar","name":"Northstar","line":"Films from Northstar","network":false,"logo":"","whiteLogo":true,"ground":4279840043,"light":4288337354,"grid":{"type":"movie","preset":"Northstar"}}]"#],
            "icon": [#"{"fill":[],"line":["M12 2v20"],"solid":[],"stroke":1.8}"#],
            "genreIcon": [#""scifi""#],
        ])
        let lane = SearchLane(shared: VeraShared(engine), defaults: freshDefaults())
        lane.syncViewer(id: "main", tag: "main:0", stremio: nil)
        lane.applyConfig(["tmdb": true, "keyed": true, "genres": [["id": "878", "name": "Science Fiction"]]])
        lane.loadSharedHomeSections()

        await waitUntil { !lane.spotlights.isEmpty && !lane.moods.isEmpty && !lane.brands.isEmpty }
        XCTAssertTrue(lane.hasRichHome)
        XCTAssertEqual(lane.brandsSectionTitle, "Studios & networks")
        XCTAssertEqual(lane.gridTarget(for: "feel-good")?.title, "Feel-good")
        XCTAssertEqual(lane.gridTarget(for: "spot:new")?.title, "New releases")
        XCTAssertEqual(lane.gridTarget(for: "brand:c:1:Northstar")?.title, "Northstar")
        XCTAssertEqual(lane.gridTarget(for: "genre:878")?.title, "Science Fiction")

        lane.setHomeType("movie", stremio: nil)
        XCTAssertEqual(lane.brandsSectionTitle, "Studios")
        lane.setHomeType("series", stremio: nil)
        XCTAssertEqual(lane.brandsSectionTitle, "Networks")

        // Viewer switch wipes all Search Home state
        lane.forget()
        XCTAssertFalse(lane.hasRichHome)
        XCTAssertTrue(lane.moods.isEmpty)
        XCTAssertTrue(lane.spotlights.isEmpty)
        XCTAssertTrue(lane.brands.isEmpty)
        XCTAssertEqual(lane.homeType, "all")
    }

    private func spot(_ id: String) -> SearchSpotlight {
        SearchSpotlight(["id": id, "name": id, "line": "", "grid": ["type": "all", "preset": id]])
    }

    private func title(_ id: String) -> Title { Title(["id": id, "type": "movie", "name": id]) }

    func testBrowseCardsNeverShareATitleAndAnEmptyListHasNone() {
        let spots = [spot("new"), spot("gems"), spot("popular"), spot("rated")]
        let cards = SearchSpotCard.arrange(spots, [
            "new": ["a", "b", "c", "d"].map(title),
            "gems": ["a", "d", "e"].map(title),
            "popular": ["a", "b"].map(title),
        ])
        // ("rated" hasn't come in yet: its card stays, without posters)
        XCTAssertEqual(cards.map(\.id), ["new", "gems", "rated"])
        XCTAssertEqual(cards[0].titles?.map(\.id), ["a", "b", "c"])
        XCTAssertEqual(cards[1].titles?.map(\.id), ["d", "e"])
        XCTAssertNil(cards[2].titles)
    }

    func testSearchOpensFilledInFromLastTimeForThatViewerOnly() async {
        let defaults = freshDefaults()
        let engine = FakeSearchEngine(responses: [
            "spotlights": [#"[{"id":"new","name":"New releases","line":"Just out.","grid":{"type":"all","preset":"New releases","base":{"recentDays":60,"fresh":true,"sort":"popular"},"veraSpot":"new"}}]"#],
            "moods": [#"[{"id":"cozy","name":"Cozy","line":"","icon":"cozy","grid":{"type":"all","preset":"Cozy"}}]"#],
            "brands": [#"[{"id":"c:1:Northstar","name":"Northstar","network":false,"grid":{"type":"movie","preset":"Northstar"}}]"#],
        ])
        let first = SearchLane(shared: VeraShared(engine), defaults: defaults)
        first.syncViewer(id: "main", tag: "main:0", stremio: nil)
        XCTAssertFalse(first.hasRichHome)
        first.loadSharedHomeSections()
        await waitUntil { first.homeAsked && !first.spotlights.isEmpty }
        // (a Browse for the card would call off the grid the viewer has open)
        XCTAssertFalse(engine.asked.map(\.name).contains("browse"))

        // Opened again, before anything answered
        let again = SearchLane(shared: VeraShared(FakeSearchEngine()), defaults: defaults)
        again.syncViewer(id: "main", tag: "main:0", stremio: nil)
        XCTAssertEqual(again.moods.map(\.id), ["cozy"])
        XCTAssertEqual(again.spotlights.map(\.id), ["new"])
        XCTAssertEqual(again.brands.map(\.id), ["c:1:Northstar"])

        // Somebody else, and the same profile as a kids one, start with nothing
        again.syncViewer(id: "guest", tag: "guest:0", stremio: nil)
        XCTAssertFalse(again.hasRichHome)
        again.syncViewer(id: "main", tag: "main:1", stremio: nil)
        XCTAssertFalse(again.hasRichHome)
    }

    /** The Browse card's posters are asked for with the engine's own filter, in the type that is on */
    func testTheBrowseCardAsksWithTheEnginesFilter() {
        let spot = SearchSpotlight([
            "id": "new",
            "grid": ["type": "all", "base": ["recentDays": 60], "veraSpot": "new"],
            "filter": ["recentDays": 60, "fresh": true, "sort": "popular"],
        ])
        let filter: JSON = SearchLane.spotFilter(spot, type: "movie")
        XCTAssertEqual(filter.string("type"), "movie")
        XCTAssertEqual(filter.int("recentDays"), 60)
        XCTAssertTrue(filter.bool("fresh"))
        XCTAssertNil(filter["base"])
        XCTAssertNil(filter["veraSpot"])
    }

    /** Without a TMDB key Popular now shows Home's Popular rows, and never another row's titles */
    func testPopularNowTakesOnlyPopularRows() {
        func row(_ name: String, _ type: String) -> JSON {
            ["name": name, "type": type, "items": [["id": "tt99999941", "type": type, "name": "Glass Meridian"]]]
        }
        let rows: [Row] = Row.list(["catalogs": [row("Popular", "movie"), row("Harbour picks", "movie"), row("Popular", "series"), row("Popular", "channel")]])
        XCTAssertEqual(SearchLane.popularRows(rows, type: "all").map { $0.type }, ["movie", "series"])
        XCTAssertEqual(SearchLane.popularRows(rows, type: "series").map { $0.type }, ["series"])
        XCTAssertTrue(SearchLane.popularRows(rows.filter { $0.name != "Popular" }, type: "all").isEmpty)
    }

    /** Hidden or marked watched on another tab: gone from what was already found */
    func testWhatWasHiddenOrWatchedSinceIsLeftOut() {
        let home = HomeLane()
        let orbit = Title(["id": "tt99999902", "type": "movie", "name": "The Long Orbit"])
        XCTAssertTrue(SearchLane.stays(orbit, in: home, hideWatched: true))
        home.watchedOverrides[HomeTitleFilter.key(orbit)] = true
        XCTAssertFalse(SearchLane.stays(orbit, in: home, hideWatched: true))
        XCTAssertTrue(SearchLane.stays(orbit, in: home))
        home.watchedOverrides[HomeTitleFilter.key(orbit)] = false
        XCTAssertTrue(SearchLane.stays(orbit, in: home, hideWatched: true))
        home.gone.insert(HomeTitleFilter.key(orbit))
        XCTAssertFalse(SearchLane.stays(orbit, in: home))
    }

    /** The next page is asked for from the end of the list as it is now, not from where the end was a page ago */
    func testTheNextPageIsAskedForOnlyAtTheEnd() {
        let first: [String] = (1...9).map { "movie:\($0)" }
        // the whole page fits the screen
        XCTAssertTrue(SearchGridPaging.atEnd(first, seen: Set(first), columns: 3))
        // the page after it came: what was the end is still on screen, and isn't the end any more
        let second: [String] = (1...18).map { "movie:\($0)" }
        XCTAssertFalse(SearchGridPaging.atEnd(second, seen: Set(first), columns: 3))
        XCTAssertTrue(SearchGridPaging.atEnd(second, seen: ["movie:13"], columns: 3))
        XCTAssertFalse(SearchGridPaging.atEnd(first, seen: [], columns: 3))
        XCTAssertFalse(SearchGridPaging.atEnd([], seen: [], columns: 3))
    }

    /** The pinned moods come as a list of ids, with their row options beside it */
    func testMoodStateParsesRealPinnedHomeAndPinnedConfigShape() {
        let info = SearchMoodStateInfo([
            "aiEnabled": true,
            "pinnedHome": ["m1", "m2", "m3", "m4"],
            "pinnedConfig": [
                "m1": ["type": "movie", "sort": "newest"],
                "m2": ["type": "series", "sort": "rated"],
                "m3": ["type": NSNull(), "sort": "popular"],
            ],
        ])
        XCTAssertEqual(info.pinnedCount, 4)
        XCTAssertEqual(info.pinnedById["m1"]?.type, "movie")
        XCTAssertEqual(info.pinnedById["m1"]?.sort, "newest")
        XCTAssertEqual(info.pinnedById["m2"]?.type, "series")
        XCTAssertEqual(info.pinnedById["m2"]?.sort, "rated")
        XCTAssertNil(info.pinnedById["m3"]?.type)
        XCTAssertEqual(info.pinnedById["m3"]?.sort, "popular")
        XCTAssertNil(info.pinnedById["m4"]?.type)
        XCTAssertEqual(info.pinnedById["m4"]?.sort, "popular")
    }

    /** Film-only and series-only moods read `supportsMovies` / `supportsSeries` from the engine */
    func testMoodSupportedTypesAndDefaultType() {
        let filmOnly = SearchMood(["id": "a", "name": "A", "supportsMovies": true, "supportsSeries": false, "grid": ["type": "all"]])
        XCTAssertTrue(filmOnly.supportsMovies)
        XCTAssertFalse(filmOnly.supportsSeries)
        XCTAssertEqual(filmOnly.defaultType, "movie")

        let seriesOnly = SearchMood(["id": "b", "name": "B", "supportsMovies": false, "supportsSeries": true, "grid": ["type": "all"]])
        XCTAssertFalse(seriesOnly.supportsMovies)
        XCTAssertTrue(seriesOnly.supportsSeries)
        XCTAssertEqual(seriesOnly.defaultType, "series")

        let both = SearchMood(["id": "c", "name": "C", "grid": ["type": "all"]])
        XCTAssertTrue(both.supportsMovies)
        XCTAssertTrue(both.supportsSeries)
        XCTAssertEqual(both.defaultType, "all")
    }

    // MARK: - The addons' AI lists

    func testAiListsAreOffUntilSwitchedOnAndAskedForAtEachSearch() async {
        let defaults = freshDefaults()
        let ai = SearchAiLists(defaults: defaults)
        XCTAssertFalse(ai.on)
        let engine = FakeSearchEngine(responses: [
            "search": [#"{"words":"orbit","state":"results","titles":[{"id":"tt99999902","type":"movie","name":"The Long Orbit"}]}"#],
        ])
        let lane = SearchLane(shared: VeraShared(engine), defaults: defaults, aiLists: ai)
        lane.syncViewer(id: "main", tag: "main:0", stremio: nil)
        func asked() -> [Bool] { engine.asked.filter { $0.name == "search" }.map { $0.args.bool("aiLists") } }

        lane.runTypedSearch("orbit", stremio: nil)
        await waitUntil { asked().count == 1 }
        ai.on = true
        lane.runTypedSearch("orbits", stremio: nil)
        await waitUntil { asked().count == 2 }
        lane.retry(stremio: nil)
        await waitUntil { asked().count == 3 }
        ai.on = false
        lane.runTypedSearch("orbit", stremio: nil)
        await waitUntil { asked().count == 4 }
        XCTAssertEqual(asked(), [false, true, true, false])

        // Kept on this device
        ai.on = true
        XCTAssertTrue(SearchAiLists(defaults: defaults).on)
    }

    func testTheAiListsRowIsLastInItsGroupWithAndroidsWords() throws {
        let section = try XCTUnwrap(SettingsCatalog.sections.first { $0.name == "AI & API keys" })
        XCTAssertEqual(section.groups.first { $0.name == "AI" }?.keys.last, "look.searchAi")
        let row = try XCTUnwrap(SettingsCatalog.nativeSetting("look.searchAi", stremio: Stremio()))
        XCTAssertEqual(row.type, "toggle")
        XCTAssertEqual(row.label, "Addons' AI lists in Search")
        XCTAssertEqual(SettingsCatalog.shortDescriptions["look.searchAi"], "Slower: can take 20 seconds or more")
        XCTAssertFalse(SettingsCatalog.needsOpenRouter.contains("look.searchAi"))
    }

    /** Answers when it's told to, by the words that were searched for */
    private final class SlowSearchEngine: SharedEngine, @unchecked Sendable {
        let isHere = true
        private let lock = NSLock()
        private var streams: [String: AsyncStream<String>.Continuation] = [:]

        func ask(_ name: String, _ args: String) async -> String? { nil }
        func tell(_ name: String, _ args: String) {}
        func listen(_ name: String, _ args: String) -> AsyncStream<String> {
            let words: String = (Json.decode(args) as? JSON ?? [:]).string("words")
            return AsyncStream { stream in lock.withLock { streams[words] = stream } }
        }

        func isAsked(_ words: String) -> Bool { lock.withLock { streams[words] != nil } }
        func say(_ words: String, _ id: String, aiWaiting: Bool) {
            let answer: JSON = [
                "words": words, "state": "results", "waiting": aiWaiting, "aiWaiting": aiWaiting,
                "titles": [["id": id, "type": "movie", "name": id] as JSON],
            ]
            _ = lock.withLock { streams[words]?.yield(Json.encode(answer)) }
        }
    }

    func testALateAiAnswerNeverLandsOnTheNextSearchOrTheNextViewer() async {
        let engine = SlowSearchEngine()
        let ai = SearchAiLists(defaults: freshDefaults())
        ai.on = true
        let lane = SearchLane(shared: VeraShared(engine), defaults: freshDefaults(), aiLists: ai)
        lane.syncViewer(id: "main", tag: "main:0", stremio: nil)
        lane.runTypedSearch("orbit", stremio: nil)
        await waitUntil { engine.isAsked("orbit") }
        engine.say("orbit", "tt99999902", aiWaiting: true)
        await waitUntil { lane.found != nil }
        XCTAssertEqual(lane.found?.aiWaiting, true)
        XCTAssertEqual(lane.found?.holding, false)

        lane.runTypedSearch("tigers", stremio: nil)
        await waitUntil { engine.isAsked("tigers") }
        engine.say("orbit", "tt99999999", aiWaiting: false)
        engine.say("tigers", "tt99999903", aiWaiting: true)
        await waitUntil { lane.found != nil }
        XCTAssertEqual(lane.found?.titles.map(\.title.id), ["tt99999903"])

        lane.syncViewer(id: "other", tag: "other:0", stremio: nil)
        engine.say("tigers", "tt99999999", aiWaiting: false)
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertNil(lane.found)
        XCTAssertEqual(lane.activeQuery, "")
    }

    // MARK: - Marked not watched

    /** The engine leaves a watched title out until it's told otherwise: the list is asked for again, not the search */
    func testATitleMarkedNotWatchedComesBackWithoutANewSearch() async {
        let without = #"{"top":null,"titles":[{"id":"tt99999902","type":"movie","name":"The Long Orbit"}],"hiddenWatched":1,"genres":[]}"#
        let with = #"{"top":null,"titles":[{"id":"tt99999901","type":"movie","name":"Harbour Lights"},{"id":"tt99999902","type":"movie","name":"The Long Orbit"}],"hiddenWatched":0,"genres":[]}"#
        let engine = FakeSearchEngine(responses: [
            "search": [#"{"words":"orbit","state":"results","titles":[{"id":"tt99999901","type":"movie","name":"Harbour Lights","watched":true},{"id":"tt99999902","type":"movie","name":"The Long Orbit"}]}"#],
            "searchPage": [without],
        ])
        let lane = SearchLane(shared: VeraShared(engine), defaults: freshDefaults(), aiLists: SearchAiLists(defaults: freshDefaults()))
        lane.syncViewer(id: "main", tag: "main:0", stremio: nil)
        lane.runTypedSearch("orbit", stremio: nil)
        await waitUntil { lane.page != nil }
        var next = lane.choices
        next.hideWatched = true
        lane.updateChoices(next)
        await waitUntil { lane.shownHiddenWatched == 1 }

        engine.setResponses(["searchPage": [with]])
        lane.refreshPageIfNeeded()
        await waitUntil { lane.page?.titles.count == 2 }
        XCTAssertEqual(lane.page?.titles.map(\.title.id), ["tt99999901", "tt99999902"])
        XCTAssertEqual(lane.shownHiddenWatched, 0)
        XCTAssertEqual(engine.asked.filter { $0.name == "search" }.count, 1)
    }

    /** A 1-character search never runs or falls back to legacy search */
    func testOneCharacterSearchStaysIdle() {
        let engine = FakeSearchEngine()
        let lane = SearchLane(shared: VeraShared(engine), defaults: freshDefaults())
        lane.syncViewer(id: "main", tag: "main:0", stremio: nil)
        lane.runTypedSearch("a", stremio: nil)
        XCTAssertEqual(lane.activeQuery, "")
        XCTAssertFalse(lane.usingShared)
        XCTAssertFalse(lane.sharedPending)
        XCTAssertTrue(engine.asked.isEmpty)
    }

    /** `SearchFound` carries `noAddons` and `noneMatch` flags from `Typed.kt` */
    func testSearchFoundParsesNoAddonsAndNoneMatch() {
        let noAddons = SearchFound(["words": "orbit", "state": "empty", "noAddons": true])
        XCTAssertTrue(noAddons.noAddons)
        XCTAssertFalse(noAddons.noneMatch)

        let unrelated = SearchFound(["words": "zebra", "state": "results", "noneMatch": true])
        XCTAssertFalse(unrelated.noAddons)
        XCTAssertTrue(unrelated.noneMatch)
    }

    /** 18+ or a kids profile's age changed: the first screen's lists are asked for again, and what was found is gone through again */
    func testNewLimitsAskForSearchHomeAgain() async {
        let engine = FakeSearchEngine(responses: [
            "spotlights": [#"[{"id":"new","name":"New releases","line":"Just out.","grid":{"type":"all","preset":"New releases"}}]"#],
        ])
        let lane = SearchLane(shared: VeraShared(engine), defaults: freshDefaults())
        lane.syncViewer(id: "main", tag: "main:0", stremio: nil)
        // (Search hasn't been opened: nothing to ask for)
        lane.limitsChanged(stremio: nil)
        XCTAssertFalse(lane.homeLoading)
        lane.loadSharedHomeSections()
        await waitUntil { lane.homeAsked && !lane.homeLoading }
        let before = engine.asked.filter { $0.name == "spotlights" }.count
        lane.limitsChanged(stremio: nil)
        await waitUntil { !lane.homeLoading }
        XCTAssertEqual(engine.asked.filter { $0.name == "spotlights" }.count, before + 1)
        XCTAssertEqual(lane.spotlights.map(\.id), ["new"])
    }

    func testAnOpenedStudioStaysWhenItsListIsAnotherTypes() async {
        let engine = FakeSearchEngine(responses: [
            "brands": [#"[{"id":"c:1:Northstar","name":"Northstar","network":false,"grid":{"type":"movie","preset":"Northstar"}}]"#],
        ])
        let lane = SearchLane(shared: VeraShared(engine), defaults: freshDefaults())
        lane.syncViewer(id: "main", tag: "main:0", stremio: nil)
        XCTAssertNil(lane.gridTarget(for: "brand:c:1:Northstar"))
        lane.loadSharedHomeSections()
        await waitUntil { !lane.brands.isEmpty }
        XCTAssertEqual(lane.gridTarget(for: "brand:c:1:Northstar")?.title, "Northstar")
        engine.setResponses(["brands": ["[]"]])
        lane.setHomeType("series", stremio: nil)
        await waitUntil { lane.homeAsked && !lane.homeLoading }
        XCTAssertTrue(lane.brands.isEmpty)
        XCTAssertEqual(lane.gridTarget(for: "brand:c:1:Northstar")?.title, "Northstar")
        lane.forget()
        XCTAssertNil(lane.gridTarget(for: "brand:c:1:Northstar"))
    }
}
