import XCTest
@testable import Dxbi

/** The shared engine's front door (ios/Dxbi/Shared): the list keeps its shape, and answers are read as they're meant */
final class SharedTests: XCTestCase {
    /** Answers by function; what it was asked, and which streams were left */
    private final class FakeEngine: SharedEngine, @unchecked Sendable {
        let isHere = true
        private let lock = NSLock()
        private let answers: [String: [String]]
        private let open: Bool
        private var saw: [(name: String, args: JSON)] = []
        private var left: [String] = []

        init(_ answers: [String: [String]] = [:], open: Bool = false) {
            self.answers = answers
            self.open = open
        }

        var asked: [(name: String, args: JSON)] { lock.withLock { saw } }
        var stopped: [String] { lock.withLock { left } }

        private func note(_ name: String, _ args: String) { lock.withLock { saw.append((name, Json.decode(args) as? JSON ?? [:])) } }

        func ask(_ name: String, _ args: String) async -> String? {
            note(name, args)
            return answers[name]?.first
        }

        func listen(_ name: String, _ args: String) -> AsyncStream<String> {
            note(name, args)
            return AsyncStream { stream in
                stream.onTermination = { _ in self.lock.withLock { self.left.append(name) } }
                answers[name]?.forEach { stream.yield($0) }
                if !open { stream.finish() }
            }
        }

        func tell(_ name: String, _ args: String) { note(name, args) }
    }

    /**
     * The list is frozen: this names every function with what it takes and gives. A line that stops compiling is a promise
     * to the screens that would be broken; add lines, don't change them.
     */
    func testTheListIsFrozen() {
        let shared = VeraShared(FakeEngine())
        _ = shared.details as (String, String) -> AsyncStream<Details>
        _ = shared.about as (String, String) async -> TitleAbout?
        _ = shared.reviews as (String, String) -> AsyncStream<Reviews>
        _ = shared.more as (String, String) async -> MoreLike?
        _ = shared.trailers as (String, String) async -> [TitleClip]?
        _ = shared.filled(_:of:) as ([Video], String) async -> [Video]
        _ = shared.pack as ([Video]) async -> [PackFile]?
        _ = shared.split(_:wait:) as (String, Bool) async -> SplitAnswer
        _ = shared.splitEpisode(of:_:) as (String, String) async -> SplitEpisode?
        _ = shared.releaseBadge(_:streams:settled:) as (TitleAbout, [StreamOption]?, Bool) async -> ReleaseBadge?
        _ = shared.coming(_:type:status:about:streams:settled:) as (Details, String, String?, TitleAbout?, [StreamOption]?, Bool) async -> String?
        _ = shared.sorted(_:by:quality:provider:ready:) as ([StreamOption], StreamOrder, String?, String?, Bool) async -> [StreamOption]
        _ = shared.person as (PersonRef) async -> PersonInfo?
        _ = shared.studio(_:id:name:) as (TitleBrand.Kind, Int?, String) async -> StudioInfo?
        _ = shared.search(_:again:aiLists:) as (String, Bool, Bool) -> AsyncStream<SearchFound>
        _ = shared.searchPage as (SearchFound, SearchChoices) async -> SearchPage
        _ = shared.closeTo as (String) async -> [Title]
        _ = shared.browse as (BrowseGrid?) -> BrowseSession
        _ = shared.moods as (JSON?) async -> [SearchMood]
        _ = shared.spotlights as () async -> [SearchSpotlight]
        _ = shared.brands as (String) async -> [SearchBrand]
        _ = shared.icon(_:small:) as (String, Bool) async -> SearchIcon?
        _ = shared.genreIcon as (String) async -> String
        _ = shared.grid(person:name:role:photo:) as (Int?, String, String?, String?) async -> BrowseGrid?
        _ = shared.grid(studio:_:name:logo:country:) as (Int?, TitleBrand.Kind, String, String?, String?) async -> BrowseGrid?
        _ = shared.grid(row:name:addon:) as (String, String, String) async -> BrowseGrid?
        _ = shared.allowed as ([Title]) async -> [Title]
        _ = shared.skipTimes(_:_:videoId:) as (String, String, String) -> AsyncStream<[SkipTime]>
        _ = shared.avatarShows as (String) async -> [AvatarShow]?
        _ = shared.avatarFaces as (AvatarShow) async -> [AvatarFace]?
        _ = shared.categoryProblem(_:others:) as (String, [String]) async -> String?
        _ = shared.subtitleSync as () -> (any SharedSync)?
    }

    func testNothingIsKnownWithoutTheEngine() async {
        let shared = VeraShared(NoEngine())
        XCTAssertFalse(shared.isHere)
        let about = await shared.about("movie", "tt99999901")
        XCTAssertNil(about)
        let split = await shared.split("tt99999902")
        XCTAssertEqual(split, .unknown)
        // (what the caller had stays as it was; what must be checked first doesn't show)
        let videos = await shared.filled([Video(["id": "a:1:1", "title": "One"])], of: "a")
        XCTAssertEqual(videos.map(\.title), ["One"])
        let titles = await shared.allowed([Title(id: "tt99999901", type: "movie", name: "One")])
        XCTAssertTrue(titles.isEmpty)
        var heard = 0
        for await _ in shared.search("one") { heard += 1 }
        XCTAssertEqual(heard, 0)
    }

    func testAnswersComeInOrderAndEnd() async {
        let engine = FakeEngine(["reviews": [#"{"imdb":"7.1"}"#]])
        var count = 0
        for await _ in VeraShared(engine).reviews("movie", "tt99999901") { count += 1 }
        XCTAssertEqual(count, 1)
        XCTAssertEqual(engine.asked.first?.args.string("id"), "tt99999901")
    }

    func testLeavingTheLoopStopsTheWork() async {
        let engine = FakeEngine(["search": [#"{"words":"one","state":"loading"}"#]], open: true)
        let reading = Task {
            for await found in VeraShared(engine).search("one") { XCTAssertEqual(found.state, .loading) }
        }
        for _ in 0..<200 where engine.asked.isEmpty { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(engine.stopped, [])
        reading.cancel()
        for _ in 0..<200 where engine.stopped.isEmpty { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(engine.stopped, ["search"])
    }

    func testNullIsNoAnswerAndEmptyIsOne() async {
        let none = await VeraShared(FakeEngine(["trailers": ["null"]])).trailers("movie", "a")
        XCTAssertNil(none)
        let empty = await VeraShared(FakeEngine(["trailers": ["[]"]])).trailers("movie", "a")
        XCTAssertEqual(empty, [])
    }

    func testWhatIsntSaidIsLeftOut() async {
        let engine = FakeEngine()
        _ = await VeraShared(engine).grid(person: nil, name: "Ana Example")
        XCTAssertEqual(engine.asked.first?.name, "personGrid")
        XCTAssertEqual(engine.asked.first?.args.keys.sorted(), ["name"])
    }

    func testASplitSeriesOpensItsShow() async {
        let text = #"{"state":"split","parent":"tt99999911","name":"The Long Show","season":7,"video":"tt99999911:7:1","map":{"tt99999912:1:3":"tt99999911:7:3"}}"#
        let answer = await VeraShared(FakeEngine(["split": [text]])).split("tt99999912")
        guard case .season(let series) = answer else { return XCTFail("\(answer)") }
        XCTAssertEqual(series.season, 7)
        XCTAssertEqual(series.episode(asked: "tt99999912:1:3", saved: nil), "tt99999911:7:3")
        XCTAssertEqual(series.episode(asked: nil, saved: "tt99999912:1:3"), "tt99999911:7:3")
        XCTAssertEqual(series.episode(asked: "tt99999912:1:9", saved: nil), "tt99999911:7:1")
        XCTAssertEqual(SplitAnswer(["state": "own"]), .own)
        // (an answer that isn't whole opens nothing else)
        XCTAssertEqual(SplitAnswer(["state": "split", "parent": "tt99999911"]), .unknown)
    }

    func testAbout() {
        let about = TitleAbout([
            "writers": ["Ana Example"], "certification": "PG-13", "awards": NSNull(), "seasonPosters": ["2": "https://example.com/2.jpg"], "posterText": ["a.jpg": true, "b.jpg": false],
            "cast": [["name": "Bo Example", "character": "Kit", "photo": NSNull(), "id": 5]], "heroPosters": [["url": "https://example.com/h.jpg", "thumb": NSNull()]],
            "brandsHeading": "Network", "brands": [["id": 9, "name": "Example TV", "kind": "network", "logo": NSNull()]],
        ])
        XCTAssertEqual(about.writers, ["Ana Example"])
        XCTAssertNil(about.awards)
        XCTAssertEqual(about.seasonPosters, [2: "https://example.com/2.jpg"])
        XCTAssertEqual(about.wordedPosters, ["a.jpg": true, "b.jpg": false])
        XCTAssertEqual(about.cast.first?.tmdb, 5)
        XCTAssertEqual(about.heroPosters.first?.thumb, "https://example.com/h.jpg")
        XCTAssertEqual(about.brands.first?.kind, .network)
    }

    func testMoreLikeThis() {
        let more = MoreLike([
            "tmdb": false, "like": [["id": "tt99999903", "type": "movie", "name": "Three"]], "videos": [["key": "k", "name": "Trailer", "type": "Trailer"]],
            "collection": ["name": "The Set", "items": [["id": "tt99999901", "type": "movie", "name": "One", "line": "2019", "current": true]]],
        ])
        XCTAssertEqual(more.titles.map(\.id), ["tt99999903"])
        XCTAssertEqual(more.clips.map(\.key), ["k"])
        XCTAssertEqual(more.collection?.name, "The Set")
        XCTAssertEqual(more.collection?.parts.first?.current, true)
        XCTAssertTrue(more.needsKey)
        XCTAssertNil(MoreLike(["collection": NSNull()]).collection)
    }

    func testStreamsComeBackInTheOrderGiven() async {
        let streams = [StreamOption(0, ["veraRank": 1.5]), StreamOption(1, ["veraPrefer": true]), StreamOption(2, ["clip": true])]
        let engine = FakeEngine(["sorted": ["[2,0]"]])
        let sorted = await VeraShared(engine).sorted(streams, by: .match, ready: true)
        XCTAssertEqual(sorted.map(\.index), [2, 0])
        XCTAssertEqual(engine.asked.first?.args.objects("streams").first?.double("veraRank"), 1.5)
        XCTAssertEqual(engine.asked.first?.args.string("by"), "Match")
        let same = await VeraShared(NoEngine()).sorted(streams, by: .seeds)
        XCTAssertEqual(same, streams)
    }

    func testSearchChoices() async {
        var choices = SearchChoices()
        XCTAssertEqual(choices.count, 0)
        choices.type = "movie"
        choices.order = .rated
        XCTAssertEqual(choices.count, 0)
        choices.decades = [1990, 2000]
        choices.genres = ["Drama": .only, "Horror": .hidden]
        choices.hideWatched = true
        XCTAssertEqual(choices.count, 4)
        XCTAssertEqual(choices.cleared.type, "movie")
        XCTAssertEqual(choices.cleared.count, 0)

        let engine = FakeEngine(["searchPage": [#"{"top":{"id":"a","type":"movie","name":"A"},"titles":[{"id":"b","type":"series","name":"B","label":"Season 7"}],"hiddenWatched":2,"genres":[{"name":"Drama","count":3}]}"#]])
        let page = await VeraShared(engine).searchPage(SearchFound(["words": "a", "state": "results", "kept": 1]), choices)
        XCTAssertEqual(page.count, 2)
        XCTAssertEqual(page.titles.first?.label, "Season 7")
        XCTAssertEqual(page.genres.first?.count, 3)
        // (what the engine said of the search goes back whole)
        XCTAssertEqual(engine.asked.first?.args.object("found")?.int("kept"), 1)
        XCTAssertEqual(engine.asked.first?.args.object("choices")?.object("genres")?.int("Horror"), -1)
    }

    func testBrowseGrids() {
        var grid = BrowseGrid(["type": "movie", "sort": "popular", "genres": ["28": 1], "decades": [1990], "preset": NSNull()])
        XCTAssertNil(grid.name)
        XCTAssertTrue(grid.hideWatched)
        XCTAssertEqual(grid, BrowseGrid(["decades": [1990], "genres": ["28": 1], "preset": NSNull(), "sort": "popular", "type": "movie"]))
        let before = grid
        grid.genres["35"] = -1
        XCTAssertEqual(grid.genres, ["28": 1, "35": -1])
        XCTAssertNotEqual(grid, before)
    }

    func testABrowseSpeaksForItself() async {
        let engine = FakeEngine(["browse": [#"{"grid":{"type":"all"},"heading":{"title":"Browse","line":"Films and series","dot":4288337354},"types":["all","movie"],"count":"About 1,200 titles"}"#]])
        let shared = VeraShared(engine)
        let first = shared.browse(), second = shared.browse()
        first.more()
        second.type("series")
        var state: BrowseState?
        for await next in first.states { state = next }
        XCTAssertEqual(state?.heading.name, "Browse")
        XCTAssertEqual(state?.heading.dot, 0xFF9AD5CA)
        XCTAssertEqual(state?.types, ["all", "movie"])
        let sessions = engine.asked.map { $0.args.string("session") }
        XCTAssertEqual(sessions.count, 4)
        XCTAssertEqual(sessions[0], sessions[2])
        XCTAssertEqual(sessions[1], sessions[3])
        XCTAssertNotEqual(sessions[0], sessions[1])
        XCTAssertEqual(engine.asked.last?.args.string("do"), "type")
    }

    func testSkipTimes() {
        XCTAssertEqual(SkipTime(["type": "credits", "start": 2400.5, "end": NSNull()]), SkipTime(["type": "credits", "start": 2400.5]))
        XCTAssertNil(SkipTime(["type": "credits", "start": 1])?.end)
        XCTAssertNil(SkipTime(["type": "intro"]))
    }

    /** The file's answers stand in for the engine's: by the title or words, else the one under "" */
    @MainActor
    func testAFixtureAnswers() {
        let fixture = VeraFixture(answers: ["about": ["tt99999901": ["awards": "One"], "": ["awards": "Any"]], "reviews": ["": [["a": 1], ["a": 2]]]])
        XCTAssertEqual(fixture.shared("about", #"{"id":"tt99999901"}"#, steps: false), [#"{"awards":"One"}"#])
        XCTAssertEqual(fixture.shared("about", #"{"id":"tt99999909"}"#, steps: false), [#"{"awards":"Any"}"#])
        XCTAssertEqual(fixture.shared("reviews", "{}", steps: true).count, 2)
        XCTAssertEqual(fixture.shared("more", "{}", steps: true), [])
    }
}
