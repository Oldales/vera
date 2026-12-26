import XCTest
@testable import Dxbi

/** Browse's grids: the rules for their choices, and a choice showing before the engine has answered it (lane 3) */
@MainActor
final class SearchGridTests: XCTestCase {
    private final class FakeEngine: SharedEngine, @unchecked Sendable {
        let isHere = true
        private let lock = NSLock()
        private let first: [String]
        private var seen: [(name: String, args: JSON)] = []

        init(_ first: [String] = []) { self.first = first }

        var told: [JSON] { lock.withLock { seen.filter { $0.name == "browse" }.map(\.args) } }

        func ask(_ name: String, _ args: String) async -> String? { nil }

        func listen(_ name: String, _ args: String) -> AsyncStream<String> {
            note(name, args)
            return AsyncStream { stream in
                first.forEach { stream.yield($0) }
                stream.finish()
            }
        }

        func tell(_ name: String, _ args: String) { note(name, args) }

        private func note(_ name: String, _ args: String) {
            let read = Json.decode(args) as? JSON ?? [:]
            lock.withLock { seen.append((name, read)) }
        }
    }

    private let known: [(id: String, name: String)] = [(id: "28", name: "Action"), (id: "27", name: "Horror"), (id: "35", name: "Comedy")]

    private func grid(_ more: JSON = [:]) -> BrowseGrid {
        let plain: JSON = ["type": "all", "sort": "votes", "reverse": false, "hideWatched": true, "rating": 0, "length": "any"]
        return BrowseGrid(plain.merging(more) { _, new in new })
    }

    private func state(_ grid: BrowseGrid, _ more: JSON = [:]) -> BrowseState {
        let plain: JSON = [
            "grid": grid.fields, "heading": ["title": "Browse", "line": "Everything"] as JSON, "keyed": true, "types": ["all", "movie", "series"],
            "genres": known.map { ["id": $0.id, "name": $0.name] }, "opened": ["type": "movie", "sort": "votes"] as JSON,
        ]
        return BrowseState(plain.merging(more) { _, new in new })
    }

    private func list(_ grid: BrowseGrid, _ name: String = "New releases") -> SearchLane.GridTarget {
        SearchLane.GridTarget(title: name, line: "", dot: nil, grid: grid)
    }

    private func waitUntil(_ condition: @escaping @MainActor () -> Bool) async {
        for _ in 0..<200 {
            if condition() { return }
            try? await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("It never came")
    }

    // MARK: - The rules

    func testEveryChoiceIsAChipThatTakesOnlyItselfOff() {
        let full = grid([
            "genres": ["27": -1, "28": 1], "decades": [1990, 2000, 2010], "languages": ["en", "other"], "rating": 7, "length": "medium",
            "hideWatched": false, "unreleased": true,
        ])
        let chips: [SearchGridChip] = full.chips(known)
        XCTAssertEqual(chips.map(\.label), ["Action", "Not Horror", "1990s–2010s", "English", "Other", "7+", "90–150 min", "Showing watched", "Not out yet"])
        XCTAssertEqual(full.choiceCount, chips.count)
        for chip in chips { XCTAssertEqual(chip.without.choiceCount, full.choiceCount - 1, chip.label) }
        XCTAssertEqual(chips.first { $0.label == "English" }?.without.languages, ["other"])
        XCTAssertEqual(chips.first { $0.label == "Not Horror" }?.without.genres, ["28": 1])
        XCTAssertTrue(grid().chips(known).isEmpty)
        XCTAssertEqual(grid().choiceCount, 0)
    }

    func testAGenreGoesThroughOnlyHiddenAndOff() {
        let only: BrowseGrid = grid().tapped(genre: "27", one: false)
        XCTAssertEqual(only.pick("27"), .only)
        let hidden: BrowseGrid = only.tapped(genre: "27", one: false)
        XCTAssertEqual(hidden.pick("27"), .hidden)
        XCTAssertNil(hidden.tapped(genre: "27", one: false).pick("27"))
        // One at a time
        let first: BrowseGrid = grid().tapped(genre: "Action", one: true)
        XCTAssertEqual(first.tapped(genre: "Mystery", one: true).genres, ["Mystery": 1])
        XCTAssertTrue(first.tapped(genre: "Action", one: true).genres.isEmpty)
        // A catalog picked in Browse goes, a Home row's own list stays
        XCTAssertFalse(grid(["catalog": "x"]).tapped(genre: "27", one: false).addonList)
        XCTAssertTrue(grid(["catalog": "x", "base": ["catalog": "x"] as JSON]).tapped(genre: "Action", one: true).addonList)
    }

    func testGenreWords() {
        XCTAssertEqual(grid().genreLine(known), "Any")
        XCTAssertEqual(grid(["genres": ["27": -1, "28": 1]]).genreLine(known), "Action, not Horror")
        XCTAssertEqual(grid(["genres": ["27": -1]]).genreLine(known), "Not Horror")
        let kids: JSON = ["genres": ["10762": 1], "genreNames": ["10762": "Kids"]]
        XCTAssertEqual(grid(kids).missingGenre(known), "Kids is a series genre: it's on Series")
        XCTAssertEqual(grid(kids).with { $0["type"] = "movie" }.missingGenre(known), "Films have no Kids genre")
        XCTAssertEqual(grid(kids).chips(known).map(\.label), ["Kids"])
        XCTAssertNil(grid(["genres": ["27": 1]]).missingGenre(known))
    }

    func testTheChosenOrderTurnsAround() {
        let turned: BrowseGrid? = grid().tapped(sort: "votes", shown: "votes", keyed: true)
        XCTAssertEqual(turned?.reverse, true)
        let newest: BrowseGrid? = turned?.tapped(sort: "newest", shown: "votes", keyed: true)
        XCTAssertEqual(newest?.sort, "newest")
        XCTAssertEqual(newest?.reverse, false)
        // Not without a key, and not an addon's own list
        XCTAssertNil(grid().tapped(sort: "popular", shown: "popular", keyed: false))
        XCTAssertNil(grid(["catalog": "x"]).tapped(sort: "votes", shown: "votes", keyed: true))
        XCTAssertEqual(SearchGridSort.offered(keyed: false).map(\.id), ["popular", "newest"])
        // An order of the viewer's own takes the place of the one made for them
        let mood = grid(["base": ["mood": ["rankForYou": true, "id": "cozy"] as JSON] as JSON])
        let after: JSON? = mood.tapped(sort: "az", shown: "votes", keyed: true)?.fields.object("base")?.object("mood")
        XCTAssertEqual(after?.text("id"), "cozy")
        XCTAssertNil(after?["rankForYou"])
    }

    func testClearKeepsTheListAndResetAlsoItsTypeAndOrder() {
        let mood = grid(["type": "series", "preset": "Cozy", "base": ["sort": "popular"] as JSON, "sort": "az", "reverse": true, "rating": 8])
        let clear: BrowseGrid = mood.cleared(sort: "popular")
        XCTAssertEqual(clear.name, "Cozy")
        XCTAssertEqual(clear.type, "series")
        XCTAssertEqual(clear.sort, "popular")
        XCTAssertFalse(clear.reverse)
        XCTAssertEqual(clear.choiceCount, 0)
        XCTAssertTrue(clear.changed(from: (type: "all", sort: "popular")))
        XCTAssertFalse(clear.changed(from: (type: "series", sort: "popular")))
    }

    func testAListOpensAtTheTypeThatIsOnUnlessItHasItsOwn() {
        XCTAssertEqual(grid(["preset": "Cozy"]).opened(at: "series").type, "series")
        XCTAssertEqual(grid(["type": "movie", "preset": "Noir", "presetFrom": "all"]).opened(at: "series").type, "movie")
    }

    func testOnlyADayStillAheadIsShown() {
        XCTAssertEqual(SearchGridDay.ahead("2031-03-14T00:00:00.000Z", of: "2026-12-26"), "2031-03-14")
        XCTAssertNil(SearchGridDay.ahead("2026-12-26", of: "2026-12-26"))
        XCTAssertNil(SearchGridDay.ahead("2031", of: "2026-12-26"))
        XCTAssertNil(SearchGridDay.ahead(nil, of: "2026-12-26"))
        XCTAssertEqual(SearchGridDay.today(Date(timeIntervalSince1970: 1_800_000_000)).count, 10)
    }

    func testAGenresLink() {
        XCTAssertEqual(SearchGenreLink("genre:878")?.id, "878")
        XCTAssertNil(SearchGenreLink("genre:878")?.type)
        XCTAssertEqual(SearchGenreLink("genre:series:10765"), SearchGenreLink(type: "series", id: "10765"))
        let named = SearchGenreLink(type: "movie", name: "Science Fiction")
        XCTAssertEqual(named.text, "genre:movie:name:Science Fiction")
        XCTAssertEqual(SearchGenreLink(named.text), named)
        XCTAssertNil(SearchGenreLink("spot:new"))
        XCTAssertNil(SearchGenreLink("genre:"))
    }

    func testWhatAnAnswerSaysAboutTheOrderAndTheWayBack() {
        let old = BrowseState(["grid": ["type": "movie", "sort": "newest", "reverse": true] as JSON])
        XCTAssertEqual(old.order.sort, "newest")
        XCTAssertTrue(old.order.reverse)
        XCTAssertEqual(old.opened.type, "movie")
        XCTAssertNil(old.leaveTo)
        let film: JSON = ["id": "tt99999975", "type": "movie", "name": "Meridian Rising", "released": "2031-03-14"]
        let new = state(grid(), ["order": ["sort": "popular", "reverse": false] as JSON, "leaveTo": "Browse", "titles": [film]])
        XCTAssertEqual(new.order.sort, "popular")
        XCTAssertEqual(new.leaveTo, "Browse")
        XCTAssertEqual(new.released["movie:tt99999975"], "2031-03-14")
    }

    // MARK: - The model

    func testAChoiceShowsAtOnceAndStaysUntilItsAnswer() async {
        let engine = FakeEngine([Json.encode(["grid": grid().fields, "keyed": true, "opened": ["type": "all", "sort": "votes"] as JSON] as JSON)])
        let model = SearchGridModel(shared: VeraShared(engine))
        model.open(list(grid()), key: "a")
        await waitUntil { model.state != nil }
        XCTAssertFalse(model.changed)

        model.change { $0.rating = 7 }
        XCTAssertEqual(model.grid.rating, 7)
        XCTAssertTrue(model.changed)
        XCTAssertEqual(engine.told.last?.string("do"), "show")
        XCTAssertEqual(engine.told.last?.object("grid")?.int("rating"), 7)

        // A page of the grid before it still came
        model.take(state(grid()))
        XCTAssertEqual(model.grid.rating, 7)
        model.take(state(grid(["rating": 7])))
        XCTAssertEqual(model.grid.rating, 7)
        model.take(state(grid(["rating": 6])))
        XCTAssertEqual(model.grid.rating, 6)
    }

    func testTheEngineMayMakeSomethingElseOfAChoice() {
        let model = SearchGridModel(shared: VeraShared(FakeEngine()))
        model.open(list(grid()), key: "a")
        model.take(state(grid(["sort": "popular"]), ["keyed": false]))
        model.change { $0.sort = "votes" }
        XCTAssertEqual(model.order.sort, "votes")
        for _ in 0..<3 { model.take(state(grid(["sort": "popular"]), ["keyed": false])) }
        XCTAssertEqual(model.order.sort, "popular")
    }

    func testAnotherTypeBringsItsOwnGenres() {
        let engine = FakeEngine()
        let model = SearchGridModel(shared: VeraShared(engine))
        model.open(list(grid()), key: "a")
        model.take(state(grid(["genres": ["28": 1]])))
        model.choose(type: "series")
        XCTAssertEqual(model.grid.type, "series")
        XCTAssertEqual(engine.told.last?.string("do"), "type")
        // (Action is another genre on series: the answer is right all the same)
        model.take(state(grid(["type": "series", "genres": ["10759": 1]])))
        XCTAssertEqual(model.grid.genres, ["10759": 1])
    }

    func testResetGoesBackToWhatTheListOpenedWith() {
        let engine = FakeEngine()
        let model = SearchGridModel(shared: VeraShared(engine))
        model.open(list(grid()), key: "a")
        model.take(state(grid(["type": "series", "sort": "az", "rating": 8])))
        XCTAssertTrue(model.changed)
        model.reset()
        XCTAssertEqual(model.grid.type, "movie")
        XCTAssertEqual(model.grid.sort, "votes")
        XCTAssertFalse(model.changed)
        XCTAssertEqual(engine.told.last?.string("do"), "reset")
    }

    func testComingBackKeepsTheListAndAnotherOneKeepsTheType() async {
        let engine = FakeEngine()
        let model = SearchGridModel(shared: VeraShared(engine))
        model.open(list(grid()), key: "a")
        model.take(state(grid(["type": "series"])))
        let before: Int = engine.told.count
        model.open(list(grid()), key: "a")
        XCTAssertEqual(engine.told.count, before)

        model.change(to: list(grid(["preset": "Cozy"]), "Cozy"))
        XCTAssertNil(model.state)
        XCTAssertEqual(model.name, "Cozy")
        XCTAssertEqual(engine.told.last?.object("grid")?.string("type"), "series")
        // (nothing came for it at all)
        await waitUntil { model.failed }
    }
}
