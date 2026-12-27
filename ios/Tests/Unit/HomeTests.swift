import XCTest
@testable import Dxbi

/** Home's pure rules (Engine/Stremio+Home.swift): billboard turn rules, calm updates, failure state, limits and filtering */
final class HomeTests: XCTestCase {
    private func title(_ id: String, type: String = "movie", name: String? = nil, genres: [String] = [], watched: Bool = false, inLibrary: Bool = false) -> Title {
        var t = Title(id: id, type: type, name: name ?? id)
        t.genres = genres
        t.watched = watched
        t.inLibrary = inLibrary
        return t
    }

    private func row(_ index: Int, _ key: String, name: String? = nil, type: String = "movie", state: String = "Ready", discover: String? = nil, items: [Title] = []) -> Row {
        var r = Row(["index": index, "key": key, "name": name ?? key, "type": type, "addon": "Fixture", "state": state])
        r.discover = discover
        r.items = items
        return r
    }

    // MARK: - Billboard turn rules (BillboardTurnSpec.lean / VeraBillboardPick.kt)

    func testFreshBillboardStartSkipsContinueWatching() {
        let slides = [title("a"), title("b"), title("c")]
        XCTAssertEqual(HomeBillboardRules.freshStart(slides: slides, continueIds: []), 0)
        XCTAssertEqual(HomeBillboardRules.freshStart(slides: slides, continueIds: ["a"]), 1)
        XCTAssertEqual(HomeBillboardRules.freshStart(slides: slides, continueIds: ["a", "b", "c"]), 0)
        XCTAssertEqual(HomeBillboardRules.freshStart(slides: [], continueIds: ["a"]), 0)
    }

    func testBillboardPickAndStepAcrossListReplacement() {
        let a = title("a"), b = title("b"), c = title("c"), d = title("d")
        let seen = [HomeBillboardRules.key(b): b]

        // Same title kept even when it moved to a different index in the new list
        let moved = HomeBillboardRules.pick(slides: [c, d, b], shownKey: HomeBillboardRules.key(b), anchor: 1, seen: seen)
        XCTAssertEqual(moved.shown.id, "b")
        XCTAssertEqual(moved.at, 2)
        XCTAssertEqual(HomeBillboardRules.page(at: moved.at, size: 3), 3)

        // Dropped title stays on screen (at == -1) until the next turn
        let dropped = HomeBillboardRules.pick(slides: [a, c, d], shownKey: HomeBillboardRules.key(b), anchor: 1, seen: seen)
        XCTAssertEqual(dropped.shown.id, "b")
        XCTAssertEqual(dropped.at, -1)
        XCTAssertNil(HomeBillboardRules.page(at: dropped.at, size: 3))

        // Excluded title in seen is NEVER kept or resurrected when current viewer rules exclude it
        let excluded = HomeBillboardRules.pick(slides: [a, c, d], shownKey: HomeBillboardRules.key(b), anchor: 1, seen: seen) { $0.id != "b" }
        XCTAssertEqual(excluded.shown.id, "c")
        XCTAssertEqual(excluded.at, 1)

        // Next turn from a dropped slide goes on from its old anchor
        XCTAssertEqual(HomeBillboardRules.step(size: 3, at: -1, anchor: 1, step: 1), 1)
        XCTAssertEqual(HomeBillboardRules.step(size: 3, at: -1, anchor: 1, step: -1), 0)
        XCTAssertEqual(HomeBillboardRules.step(size: 3, at: 0, anchor: 0, step: -1), 2)
    }

    func testBillboardTurnWaitMatchesSpec() {
        // Off ("Don't rotate") not resumed: no timer
        XCTAssertNil(HomeBillboardRules.turnWait(turns: true, slideCount: 3, rawSeconds: 0, sessionResume: false, lastPositiveSeconds: 9))
        // Held still or single slide: no timer
        XCTAssertNil(HomeBillboardRules.turnWait(turns: false, slideCount: 3, rawSeconds: 9, sessionResume: false, lastPositiveSeconds: 9))
        XCTAssertNil(HomeBillboardRules.turnWait(turns: true, slideCount: 1, rawSeconds: 9, sessionResume: false, lastPositiveSeconds: 9))
        // Turns at the saved setting
        XCTAssertEqual(HomeBillboardRules.turnWait(turns: true, slideCount: 3, rawSeconds: 12, sessionResume: false, lastPositiveSeconds: 0), 12)
        // Resumed for this visit when saved setting is 0: uses last positive or 9s fallback
        XCTAssertEqual(HomeBillboardRules.turnWait(turns: true, slideCount: 3, rawSeconds: 0, sessionResume: true, lastPositiveSeconds: 15), 15)
        XCTAssertEqual(HomeBillboardRules.turnWait(turns: true, slideCount: 3, rawSeconds: 0, sessionResume: true, lastPositiveSeconds: 0), 9)
    }

    func testBillboardRotationAndToggleTransitions() {
        // Auto stays still under VoiceOver; explicit Playing keeps turning
        XCTAssertFalse(HomeBillboardRules.turns(choice: .auto, touchExploration: true, focused: false, covered: false, calm: false))
        XCTAssertTrue(HomeBillboardRules.turns(choice: .playing, touchExploration: true, focused: false, covered: false, calm: false))
        // Covered by sheet, focused, or Reduce Motion: never turns (even after explicit Playing with VoiceOver)
        XCTAssertFalse(HomeBillboardRules.turns(choice: .playing, touchExploration: true, focused: true, covered: false, calm: false))
        XCTAssertFalse(HomeBillboardRules.turns(choice: .playing, touchExploration: false, focused: false, covered: true, calm: false))
        XCTAssertFalse(HomeBillboardRules.turns(choice: .playing, touchExploration: false, focused: false, covered: false, calm: true))

        // Resuming from still when liveSeconds became 0 enables sessionResume in a single tap
        let resumed = HomeBillboardRules.toggleTransition(currentlyStill: true, liveSeconds: 0)
        XCTAssertEqual(resumed.choice, .playing)
        XCTAssertTrue(resumed.sessionResume)
        XCTAssertTrue(resumed.showSessionResumeNotice)

        // Pausing while rotating pauses without showing resume notice
        let paused = HomeBillboardRules.toggleTransition(currentlyStill: false, liveSeconds: 9)
        XCTAssertEqual(paused.choice, .paused)
        XCTAssertFalse(paused.sessionResume)
        XCTAssertFalse(paused.showSessionResumeNotice)
    }

    func testBillboardSwipeAndCut() {
        XCTAssertEqual(HomeBillboardRules.swipeStep(dx: -60, vx: -50, swipe: 50, flick: 180), 1)
        XCTAssertEqual(HomeBillboardRules.swipeStep(dx: 60, vx: 50, swipe: 50, flick: 180), -1)
        XCTAssertEqual(HomeBillboardRules.swipeStep(dx: -20, vx: -200, swipe: 50, flick: 180), 1)
        // Throw back the other way cancels the drag
        XCTAssertEqual(HomeBillboardRules.swipeStep(dx: -60, vx: 200, swipe: 50, flick: 180), 0)

        // Cut capped at 15% of natural height
        let cut = HomeBillboardRules.cutFor(natural: 500, top: 100, gap: 16, reach: 200, barTop: 650, clear: 8)
        XCTAssertEqual(cut, 75, accuracy: 0.5)
        XCTAssertEqual(HomeBillboardRules.cutFor(natural: 500, top: 100, gap: 16, reach: 0, barTop: 650, clear: 8), 0)
    }

    // MARK: - HomeFailure (HomeFailureSpec.lean / VeraHomeFailure.kt)

    func testHomeFailureMatchesSpec() {
        let start = HomeFailure.start(nowMs: 1_000)
        // loaded_never_shows
        XCTAssertFalse(HomeFailure.shows(start, nowMs: 100_000, allFailed: true, anyLoaded: true))
        // all_failed_shows_at_start
        XCTAssertTrue(HomeFailure.shows(start, nowMs: 1_000, allFailed: true, anyLoaded: false))
        // loading_waits
        XCTAssertFalse(HomeFailure.shows(start, nowMs: 15_999, allFailed: false, anyLoaded: false))
        // timeout_shows
        XCTAssertTrue(HomeFailure.shows(start, nowMs: 16_000, allFailed: false, anyLoaded: false))

        // retry_hides_at_once & stale_failure_waits
        let retried = HomeFailure.retry(nowMs: 20_000)
        XCTAssertFalse(HomeFailure.shows(retried, nowMs: 20_000, allFailed: true, anyLoaded: false))
        XCTAssertFalse(HomeFailure.shows(retried, nowMs: 34_999, allFailed: true, anyLoaded: false))
        // retry_then_timeout_shows
        XCTAssertTrue(HomeFailure.shows(retried, nowMs: 35_000, allFailed: true, anyLoaded: false))
        // rearmed_failure_shows once a non-all-failed snapshot is seen
        let rearmed = HomeFailure.observe(retried, allFailed: false)
        XCTAssertTrue(HomeFailure.shows(rearmed, nowMs: 21_000, allFailed: true, anyLoaded: false))
    }

    // MARK: - QuietHome (HomeQuietSpec.lean / VeraHomeQuiet.kt)

    func testQuietHomeKeepsVisibleRowsStillWhileOffScreenUpdates() {
        let aOld = HomeRowEntry.catalog(row(0, "a", items: [title("1")]))
        let bOld = HomeRowEntry.catalog(row(1, "b", items: [title("2")]))
        let aNew = HomeRowEntry.catalog(row(0, "a", discover: "#/discover/a", items: [title("1", watched: true), title("9")]))
        let bNew = HomeRowEntry.catalog(row(1, "b", items: [title("8")]))
        let cNew = HomeRowEntry.catalog(row(2, "c", items: [title("7")]))

        let quiet = QuietHome()
        let first = quiet.resolve(wanted: [aOld, bOld], airing: [], visit: "v1|all|0", pulled: false, kids: false, rules: nil, layout: HomeLayout(), visibleKeys: [])
        XCTAssertEqual(first.rows.map(\.itemKey), ["row:a:0", "row:b:1"])
        XCTAssertFalse(quiet.waiting)

        // Row "a" is on screen; new order puts "c" first and replaces titles in "a" and "b".
        // With top pinned, "a" stays first with its title "1" (updating watched mark + discover link), while off-screen "b" and "c" update.
        let second = quiet.resolve(wanted: [cNew, bNew, aNew], airing: [], visit: "v1|all|0", pulled: false, kids: false, rules: nil, layout: HomeLayout(), visibleKeys: ["top", "row:a:0"])
        XCTAssertEqual(second.rows.first?.itemKey, "row:a:0")
        XCTAssertEqual(second.rows.first?.titles.map(\.id), ["1"])
        XCTAssertEqual(second.rows.first?.titles.first?.watched, true)
        if case .catalog(let r) = second.rows.first { XCTAssertEqual(r.discover, "#/discover/a") } else { XCTFail("expected catalog") }
        XCTAssertEqual(second.rows.dropFirst().map(\.itemKey), ["row:c:2", "row:b:1"])
        XCTAssertTrue(quiet.waiting)

        // Pull-to-refresh takes the newest rows whole, whatever is on screen
        let pulled = quiet.resolve(wanted: [cNew, bNew, aNew], airing: [], visit: "v1|all|0", pulled: true, kids: false, rules: nil, layout: HomeLayout(), visibleKeys: ["top", "row:a:0"])
        XCTAssertEqual(pulled.rows.map(\.itemKey), ["row:c:2", "row:b:1", "row:a:0"])
        XCTAssertFalse(quiet.waiting)
    }

    func testQuietHomeAiringPlacement() {
        let ep = Airing(["id": "tt99999912", "name": "Little Robots", "season": 3, "episode": 4])
        // Never inserted between top and a visible filled row
        XCTAssertTrue(HomeQuiet.airingPlace(shown: [], wanted: [ep], onScreen: false, between: true).isEmpty)
        // Stays put while on screen
        XCTAssertEqual(HomeQuiet.airingPlace(shown: [ep], wanted: [], onScreen: true, between: false).map(\.id), ["tt99999912"])
        // Takes new answer when off screen
        XCTAssertEqual(HomeQuiet.airingPlace(shown: [], wanted: [ep], onScreen: false, between: false).map(\.id), ["tt99999912"])

        // Delayed Airing arrival while billboard + a visible shelf are in view does not insert above the shelf; settles once off-screen
        let shelf = HomeRowEntry.catalog(row(0, "a", items: [title("1")]))
        let quiet = QuietHome()
        _ = quiet.resolve(wanted: [shelf], airing: [], visit: "v1|all|0", pulled: false, kids: false, rules: nil, layout: HomeLayout(), visibleKeys: ["billboard", "row:a:0"])
        let delayed = quiet.resolve(wanted: [shelf], airing: [ep], visit: "v1|all|0", pulled: false, kids: false, rules: nil, layout: HomeLayout(), visibleKeys: ["billboard", "row:a:0"])
        XCTAssertTrue(delayed.airing.isEmpty)
        XCTAssertTrue(quiet.waiting)
        let settled = quiet.resolve(wanted: [shelf], airing: [ep], visit: "v1|all|0", pulled: false, kids: false, rules: nil, layout: HomeLayout(), visibleKeys: ["row:b:1"])
        XCTAssertEqual(settled.airing.map(\.id), ["tt99999912"])
        XCTAssertFalse(quiet.waiting)
    }

    func testQuietHomePrunesExcludedTitlesFromHeldRows() {
        let one = title("1"), two = title("2")
        let rowA = HomeRowEntry.catalog(row(0, "a", items: [one, two]))
        let ep = Airing(["id": "tt99999912", "name": "Little Robots", "season": 3, "episode": 4])
        let quiet = QuietHome()
        _ = quiet.resolve(wanted: [rowA], airing: [ep], visit: "v1|all|0", pulled: false, kids: false, rules: nil, layout: HomeLayout(), visibleKeys: [])

        // Title "2" and Airing show become hidden while both are visible on screen: excluded items drop immediately while row "a" stays put
        let pruned = quiet.resolve(
            wanted: [HomeRowEntry.catalog(row(0, "a", items: [one]))],
            airing: [],
            visit: "v1|all|0",
            pulled: false,
            kids: false,
            rules: nil,
            layout: HomeLayout(),
            visibleKeys: ["row:a:0", QuietHome.airingKey],
            isAllowed: { $0.id != "2" && $0.id != "tt99999912" }
        )
        XCTAssertEqual(pruned.rows.first?.titles.map(\.id), ["1"])
        XCTAssertTrue(pruned.airing.isEmpty)
    }

    func testQuietHomeLimitsChangeTakesRowsWhole() {
        let a = HomeRowEntry.catalog(row(0, "a", items: [title("1")]))
        let b = HomeRowEntry.catalog(row(1, "b", items: [title("2")]))
        let quiet = QuietHome()
        let adultRules = HomeRulesSnapshot(viewerId: "main", kidsAge: 0, adultContent: true)
        let grownRules = HomeRulesSnapshot(viewerId: "main", kidsAge: 0, adultContent: false)
        _ = quiet.resolve(wanted: [a], airing: [], visit: "main|all|0", pulled: false, kids: false, rules: adultRules, layout: HomeLayout(), visibleKeys: [])
        let after = quiet.resolve(wanted: [b], airing: [], visit: "main|all|0", pulled: false, kids: false, rules: grownRules, layout: HomeLayout(), visibleKeys: ["row:a:0"])
        XCTAssertEqual(after.rows.map(\.itemKey), ["row:b:1"])
    }

    // MARK: - HomeLimits, filtering, row ordering, and viewer isolation

    @MainActor
    func testHomeLimitsAndFiltering() {
        let limits = HomeLimits()
        XCTAssertEqual(HomeLimits.of(kids: true, rules: nil), HomeLimits.kids)
        XCTAssertEqual(HomeLimits.of(kids: false, rules: HomeRulesSnapshot(adultContent: false)), HomeLimits.grown)
        XCTAssertEqual(HomeLimits.of(kids: false, rules: HomeRulesSnapshot(adultContent: true)), HomeLimits.adult)
        XCTAssertTrue(limits.take(who: "u1", limits: HomeLimits.grown))
        XCTAssertFalse(limits.seen(who: "u1", limits: HomeLimits.grown))
        XCTAssertTrue(limits.seen(who: "u1", limits: HomeLimits.kids))

        let clean = title("tt99999901", genres: ["Drama"])
        let hidden = title("tt99999902", genres: ["Drama"])
        let adult = title("tt99999903", genres: ["Adult"])
        let rules = HomeRulesSnapshot(viewerId: "u1", kidsAge: 0, hidden: ["movie:tt99999902"], adultContent: false)

        let kept = HomeTitleFilter.filter([clean, hidden, adult], rules: rules, gone: [], allowedIds: nil, kids: false)
        XCTAssertEqual(kept.map(\.id), ["tt99999901"])

        // With 18+ explicitly enabled for non-kids, adult-marked title passes while hidden stays out
        let adultOn = HomeRulesSnapshot(viewerId: "u1", kidsAge: 0, hidden: ["movie:tt99999902"], adultContent: true)
        let keptAdult = HomeTitleFilter.filter([clean, hidden, adult], rules: adultOn, gone: [], allowedIds: nil, kids: false)
        XCTAssertEqual(keptAdult.map(\.id), ["tt99999901", "tt99999903"])

        // Kids profile with allowedIds from VeraShared.allowed keeps only allowed titles
        let keptKids = HomeTitleFilter.filter([clean, hidden, adult], rules: adultOn, gone: [], allowedIds: ["movie:tt99999901"], kids: true)
        XCTAssertEqual(keptKids.map(\.id), ["tt99999901"])

        // Kids profile fails closed when VeraShared.allowed is required and hasn't answered yet
        let pendingKids = HomeTitleFilter.filter([clean], rules: nil, gone: [], allowedIds: nil, kids: true, requireAllowed: true)
        XCTAssertTrue(pendingKids.isEmpty)

        // Home's saved rows: none that's marked, however the addon says it, and none from before they were left out
        let named: [JSON] = [
            ["id": "tt99999931", "type": "movie", "name": "B1", "links": [["name": "Adult", "category": "Genres"] as JSON]],
            ["id": "tt99999932", "type": "movie", "name": "B2", "genres": [["id": 1, "name": "Hentai"] as JSON]],
            ["id": "tt99999933", "type": "movie", "name": "B3", "adult": true],
            ["id": "tt99999934", "type": "movie", "name": "Adult", "links": [["name": "Adult", "category": "Cast"] as JSON]],
        ]
        let live: JSON = ["catalogs": [["name": "Row", "discover": "https://addon.test/KEY", "items": named] as JSON]]
        let disk = Stremio.forDisk("board", live)
        XCTAssertEqual(disk.objects("catalogs").first?.objects("items").map { $0.string("id") }, ["tt99999934"])
        XCTAssertNil(disk.objects("catalogs").first?["discover"])
        XCTAssertEqual(Stremio.savedBoard(Json.decode(Json.encode(disk)) as? JSON)?.objects("catalogs").count, 1)
        XCTAssertNil(Stremio.savedBoard(live), "saved by an older version")
        XCTAssertNil(Stremio.savedBoard(nil))

        // Full adult JSON markers (adult, isAdult, behaviorHints.adult, certification XXX, rated RX) survive decoding/cache reads
        let rawItems: [JSON] = [
            ["id": "tt99999921", "type": "movie", "name": "A1", "adult": true],
            ["id": "tt99999922", "type": "movie", "name": "A2", "isAdult": true],
            ["id": "tt99999923", "type": "movie", "name": "A3", "behaviorHints": ["adult": true] as JSON],
            ["id": "tt99999924", "type": "movie", "name": "A4", "certification": "XXX"],
            ["id": "tt99999925", "type": "movie", "name": "A5", "rated": "RX"],
            ["id": "tt99999926", "type": "movie", "name": "Safe", "rated": "PG"],
        ]
        let adultMarked = HomeTitleFilter.collectAdultIds(from: rawItems)
        XCTAssertEqual(adultMarked, ["movie:tt99999921", "movie:tt99999922", "movie:tt99999923", "movie:tt99999924", "movie:tt99999925"])
        let decoded = rawItems.map(Title.init)
        XCTAssertEqual(HomeTitleFilter.filter(decoded, rules: rules, adultMarkedIds: adultMarked, kids: false).map(\.id), ["tt99999926"])
        XCTAssertEqual(HomeTitleFilter.filter(decoded, rules: adultOn, adultMarkedIds: adultMarked, kids: false).count, 6)
        XCTAssertEqual(HomeTitleFilter.filter(decoded, rules: adultOn, adultMarkedIds: adultMarked, kids: true).map(\.id), ["tt99999926"])

        // Airing respects hidden titles, adult markers, and Kids allowedIds
        let airingA = Airing(["id": "tt99999912", "name": "Little Robots", "season": 3, "episode": 4])
        let airingB = Airing(["id": "tt99999914", "name": "Second Kitchen", "season": 2, "episode": 7])
        let airingRules = HomeRulesSnapshot(viewerId: "u1", hidden: ["series:tt99999914"])
        XCTAssertEqual(HomeTitleFilter.filterAiring([airingA, airingB], rules: airingRules).map(\.id), ["tt99999912"])
        XCTAssertTrue(HomeTitleFilter.filterAiring([airingA], rules: nil, kids: true, requireAllowed: true).isEmpty)
    }

    func testHomeRowOrderInterleavesVeraAndCatalogRows() {
        let fy = ListRow(["name": "For you", "items": [["id": "m1", "type": "movie", "name": "M1"], ["id": "s1", "type": "series", "name": "S1"]]])
        let catA = row(0, "catA", name: "Popular", type: "movie", items: [title("m2")])
        let catB = row(1, "catB", name: "Popular", type: "series", items: [title("s2", type: "series")])

        let defaultRows = HomeRowOrder.build(who: "u1", forYou: ("u1", fy), fresh: nil, catalogs: [catA, catB], layout: HomeLayout())
        XCTAssertEqual(defaultRows.map(\.layoutKey), [HomeRowEntry.forYouMovieKey, HomeRowEntry.forYouSeriesKey, "catA", "catB"])

        // Explicit order interleaves catalog above For you, and hides Series for you
        let custom = HomeLayout(["order": ["catB", HomeRowEntry.forYouMovieKey], "hidden": [HomeRowEntry.forYouSeriesKey]])
        let customRows = HomeRowOrder.build(who: "u1", forYou: ("u1", fy), fresh: nil, catalogs: [catA, catB], layout: custom)
        XCTAssertEqual(customRows.map(\.layoutKey), ["catB", HomeRowEntry.forYouMovieKey, "catA"])

        // Wrong viewer's For you never leaks to current viewer
        let otherViewerRows = HomeRowOrder.build(who: "u2", forYou: ("u1", fy), fresh: nil, catalogs: [catA], layout: HomeLayout())
        XCTAssertEqual(otherViewerRows.map(\.layoutKey), ["catA"])
    }

    @MainActor
    func testHomeLaneForgetClearsAllViewerState() {
        let lane = HomeLane()
        lane.rules = HomeRulesSnapshot(viewerId: "u1", kidsAge: 7, hidden: ["movie:tt99999901"])
        lane.billboardReady = true
        lane.billboardSeconds = 15
        lane.gone = ["movie:tt99999902"]
        lane.adultMarkedIds = ["movie:tt99999921"]
        lane.allowedIds = ["movie:tt99999901"]
        lane.allowedFixtureFallback = true
        lane.quietHasSettled = true
        _ = lane.steady(Title(["id": "tt99999901", "type": "movie", "name": "One", "poster": "p1"]))

        lane.forget()

        XCTAssertNil(lane.rules)
        XCTAssertNil(lane.fresh)
        XCTAssertNil(lane.forYouTagged)
        XCTAssertFalse(lane.billboardReady)
        XCTAssertEqual(lane.billboardSeconds, 9)
        XCTAssertTrue(lane.gone.isEmpty)
        XCTAssertTrue(lane.adultMarkedIds.isEmpty)
        XCTAssertNil(lane.allowedIds)
        XCTAssertFalse(lane.allowedFixtureFallback)
        XCTAssertFalse(lane.quietHasSettled)
        XCTAssertTrue(lane.quietRows.isEmpty)
        XCTAssertTrue(lane.steadyPosters.isEmpty)
    }

    // MARK: - Shared-engine allowed: nil (no answer) vs [] (none allowed) vs viewer switch

    private final class QueuedAllowedEngine: SharedEngine, @unchecked Sendable {
        let isHere = true
        private let lock = NSLock()
        private var responses: [String?]
        private var delayNs: UInt64
        private(set) var askCount = 0

        init(_ responses: [String?], delayMs: UInt64 = 0) {
            self.responses = responses
            self.delayNs = delayMs * 1_000_000
        }

        func enqueue(_ response: String?) {
            lock.withLock { responses.append(response) }
        }

        func ask(_ name: String, _ args: String) async -> String? {
            if delayNs > 0 { try? await Task.sleep(nanoseconds: delayNs) }
            return lock.withLock {
                askCount += 1
                guard !responses.isEmpty else { return nil }
                return responses.removeFirst()
            }
        }

        func listen(_ name: String, _ args: String) -> AsyncStream<String> { AsyncStream { $0.finish() } }
        func tell(_ name: String, _ args: String) {}
    }

    @MainActor
    func testAllowedNoAnswerThenAnswerForKids() async {
        let lane = HomeLane()
        let one = title("tt99999901"), two = title("tt99999902")
        // All initial retries return nil (no answer)
        let engine = QueuedAllowedEngine([nil, nil])
        let shared = VeraShared(engine)

        await lane.refreshAllowed(titles: [one, two], whoTag: "kid:1", kids: true, using: shared, retryDelaysMs: [0])?.value
        XCTAssertNil(lane.allowedIds)
        XCTAssertTrue(lane.allowedFailed)
        XCTAssertEqual(lane.allowedSignature, "")
        // Kids stays closed while unanswered, and HomeFailure treats allowedFailed as failing (not empty)
        XCTAssertTrue(HomeTitleFilter.filter([one, two], rules: nil, allowedIds: lane.allowedIds, kids: true, requireAllowed: true).isEmpty)
        XCTAssertTrue(HomeFailure.shows(lane.failure, nowMs: HomeFailure.nowMs(), allFailed: true, anyLoaded: false))

        // Next try gets an answer -> Kids opens with only the allowed title
        engine.enqueue(#"[{"id":"tt99999901","type":"movie"}]"#)
        await lane.refreshAllowed(titles: [one, two], whoTag: "kid:1", kids: true, using: shared, retryDelaysMs: [0])?.value
        XCTAssertEqual(lane.allowedIds, ["movie:tt99999901"])
        XCTAssertFalse(lane.allowedFailed)
        XCTAssertEqual(
            HomeTitleFilter.filter([one, two], rules: nil, allowedIds: lane.allowedIds, kids: true, requireAllowed: true).map(\.id),
            ["tt99999901"]
        )
    }

    @MainActor
    func testAllowedNoAnswerThenAnswerForAdultWithHiddenTitle() async {
        let lane = HomeLane()
        let rules = HomeRulesSnapshot(viewerId: "adult", kidsAge: 0, hidden: ["movie:tt99999902"], adultContent: false)
        lane.rules = rules
        let one = title("tt99999901"), hidden = title("tt99999902")
        let engine = QueuedAllowedEngine([nil, nil])
        let shared = VeraShared(engine)

        // No answer: adult keeps their Home (allowedIds stays nil, NOT empty set), hidden title stays out locally
        await lane.refreshAllowed(titles: [one, hidden], whoTag: "adult:0", kids: false, using: shared, retryDelaysMs: [0])?.value
        XCTAssertNil(lane.allowedIds)
        XCTAssertTrue(lane.allowedFailed)
        XCTAssertEqual(lane.allowedSignature, "")
        XCTAssertEqual(
            HomeTitleFilter.filter([one, hidden], rules: rules, allowedIds: lane.allowedIds, kids: false, requireAllowed: false).map(\.id),
            ["tt99999901"]
        )

        // Later answer arrives -> stored and applied
        engine.enqueue(#"[{"id":"tt99999901","type":"movie"}]"#)
        await lane.refreshAllowed(titles: [one, hidden], whoTag: "adult:0", kids: false, using: shared, retryDelaysMs: [0])?.value
        XCTAssertEqual(lane.allowedIds, ["movie:tt99999901"])
        XCTAssertFalse(lane.allowedFailed)
    }

    @MainActor
    func testAllowedEmptyAnswerHidesAllTitles() async {
        let lane = HomeLane()
        let one = title("tt99999901")
        // Explicit "[]" answer means "none allowed" (distinct from nil)
        let engine = QueuedAllowedEngine(["[]"])
        let shared = VeraShared(engine)

        await lane.refreshAllowed(titles: [one], whoTag: "kid:1", kids: true, using: shared, retryDelaysMs: [0])?.value
        XCTAssertEqual(lane.allowedIds, [])
        XCTAssertFalse(lane.allowedFailed)
        XCTAssertTrue(HomeTitleFilter.filter([one], rules: nil, allowedIds: lane.allowedIds, kids: true, requireAllowed: true).isEmpty)
        XCTAssertTrue(HomeTitleFilter.filter([one], rules: nil, allowedIds: lane.allowedIds, kids: false, requireAllowed: false).isEmpty)
    }

    @MainActor
    func testAllowedDropsLateAnswerAfterViewerSwitch() async {
        let lane = HomeLane()
        let one = title("tt99999901")
        let engine = QueuedAllowedEngine([#"[{"id":"tt99999901","type":"movie"}]"#], delayMs: 80)
        let shared = VeraShared(engine)
        var activeViewer = "kidA:1"

        let task = lane.refreshAllowed(titles: [one], whoTag: "kidA:1", kids: true, using: shared, retryDelaysMs: []) {
            activeViewer == "kidA:1"
        }
        // Switch viewer (both forget() and activeViewer change) before the slow engine responds
        activeViewer = "kidB:1"
        lane.forget()
        await task?.value
        XCTAssertNil(lane.allowedIds)
    }

    @MainActor
    func testAllowedDropsOldSetWhenAgeLoweredAndNoAnswer() async {
        let lane = HomeLane()
        let one = title("tt99999901"), two = title("tt99999902")
        let engine = QueuedAllowedEngine([
            #"[{"id":"tt99999901","type":"movie"},{"id":"tt99999902","type":"movie"}]"#,
            nil,
            nil,
        ])
        let shared = VeraShared(engine)

        // Age 12: both titles cleared
        lane.rules = HomeRulesSnapshot(viewerId: "kid", kidsAge: 12, adultContent: false)
        await lane.refreshAllowed(titles: [one, two], whoTag: "kid:1", kids: true, using: shared, retryDelaysMs: [0])?.value
        XCTAssertEqual(lane.allowedIds, ["movie:tt99999901", "movie:tt99999902"])

        // Age lowered 12 -> 7: even before refreshAllowed runs, allowedIds(for:) rejects the age-12 verdict
        lane.rules = HomeRulesSnapshot(viewerId: "kid", kidsAge: 7, adultContent: false)
        let age7 = HomeAllowedLimits(whoTag: "kid:1", kids: true, kidsAge: 7, adultContent: false)
        XCTAssertNil(lane.allowedIds(for: age7))

        // Refresh gets no answer -> old set is dropped and Home stays closed
        await lane.refreshAllowed(titles: [one, two], whoTag: "kid:1", kids: true, using: shared, retryDelaysMs: [0])?.value
        XCTAssertNil(lane.allowedIds)
        XCTAssertNil(lane.allowedLimits)
        XCTAssertTrue(lane.allowedFailed)
        XCTAssertTrue(HomeTitleFilter.filter([one, two], rules: lane.rules, allowedIds: lane.allowedIds(for: age7), kids: true, requireAllowed: true).isEmpty)
    }

    @MainActor
    func testAllowedReplacesSetWhenAgeLoweredAndAnswerArrives() async {
        let lane = HomeLane()
        let one = title("tt99999901"), two = title("tt99999902")
        let engine = QueuedAllowedEngine([
            #"[{"id":"tt99999901","type":"movie"},{"id":"tt99999902","type":"movie"}]"#,
            #"[{"id":"tt99999901","type":"movie"}]"#,
        ])
        let shared = VeraShared(engine)

        lane.rules = HomeRulesSnapshot(viewerId: "kid", kidsAge: 12, adultContent: false)
        await lane.refreshAllowed(titles: [one, two], whoTag: "kid:1", kids: true, using: shared, retryDelaysMs: [0])?.value
        XCTAssertEqual(lane.allowedIds, ["movie:tt99999901", "movie:tt99999902"])

        // Age lowered 12 -> 7 and engine answers with only tt99999901
        lane.rules = HomeRulesSnapshot(viewerId: "kid", kidsAge: 7, adultContent: false)
        let age7 = HomeAllowedLimits(whoTag: "kid:1", kids: true, kidsAge: 7, adultContent: false)
        await lane.refreshAllowed(titles: [one, two], whoTag: "kid:1", kids: true, using: shared, retryDelaysMs: [0])?.value
        XCTAssertEqual(lane.allowedIds(for: age7), ["movie:tt99999901"])
        XCTAssertEqual(lane.allowedLimits, age7)
        XCTAssertFalse(lane.allowedFailed)
        XCTAssertEqual(
            HomeTitleFilter.filter([one, two], rules: lane.rules, allowedIds: lane.allowedIds(for: age7), kids: true, requireAllowed: true).map(\.id),
            ["tt99999901"]
        )
    }

    @MainActor
    func testAllowedDropsOldSetWhenAdultEnablesAgeLimit() async {
        let lane = HomeLane()
        let one = title("tt99999901"), hidden = title("tt99999902")
        let engine = QueuedAllowedEngine([#"[{"id":"tt99999901","type":"movie"}]"#, nil, nil])
        let shared = VeraShared(engine)

        // Adult with a hidden title gets an allowed set under kidsAge = 0
        lane.rules = HomeRulesSnapshot(viewerId: "adult", kidsAge: 0, hidden: ["movie:tt99999902"], adultContent: false)
        await lane.refreshAllowed(titles: [one, hidden], whoTag: "adult:0", kids: false, using: shared, retryDelaysMs: [0])?.value
        XCTAssertEqual(lane.allowedIds, ["movie:tt99999901"])

        // Age limit switched on (kidsAge = 7) and check gets no answer -> old adult set must NOT stay on screen
        lane.rules = HomeRulesSnapshot(viewerId: "adult", kidsAge: 7, hidden: ["movie:tt99999902"], adultContent: false)
        let limited = HomeAllowedLimits(whoTag: "adult:0", kids: false, kidsAge: 7, adultContent: false)
        XCTAssertNil(lane.allowedIds(for: limited))
        await lane.refreshAllowed(titles: [one, hidden], whoTag: "adult:0", kids: false, using: shared, retryDelaysMs: [0])?.value
        XCTAssertNil(lane.allowedIds)
        XCTAssertTrue(HomeTitleFilter.filter([one, hidden], rules: lane.rules, allowedIds: lane.allowedIds(for: limited), kids: false, requireAllowed: true).isEmpty)
    }

    @MainActor
    func testAllowedKeepsClearedTitlesWhenOnlyTitleListGrowsAndCheckFails() async {
        let lane = HomeLane()
        let one = title("tt99999901"), two = title("tt99999902")
        let engine = QueuedAllowedEngine([#"[{"id":"tt99999901","type":"movie"}]"#, nil, nil])
        let shared = VeraShared(engine)

        lane.rules = HomeRulesSnapshot(viewerId: "kid", kidsAge: 7, adultContent: false)
        let age7 = HomeAllowedLimits(whoTag: "kid:1", kids: true, kidsAge: 7, adultContent: false)
        await lane.refreshAllowed(titles: [one], whoTag: "kid:1", kids: true, using: shared, retryDelaysMs: [0])?.value
        XCTAssertEqual(lane.allowedIds(for: age7), ["movie:tt99999901"])

        // New title arrives under the SAME limits, and the follow-up check fails -> already-cleared tt99999901 stays, unverified tt99999902 stays out
        await lane.refreshAllowed(titles: [one, two], whoTag: "kid:1", kids: true, using: shared, retryDelaysMs: [0])?.value
        XCTAssertEqual(lane.allowedIds(for: age7), ["movie:tt99999901"])
        XCTAssertTrue(lane.allowedFailed)
        XCTAssertEqual(
            HomeTitleFilter.filter([one, two], rules: lane.rules, allowedIds: lane.allowedIds(for: age7), kids: true, requireAllowed: true).map(\.id),
            ["tt99999901"]
        )
    }

    func testHomeViewportTracksBillboardAndHoldsDelayedAiring() {
        let first = HomeRowEntry.catalog(row(0, "row-1", items: [title("tt99999901")]))
        let spans: [String: HomeRowSpan] = [
            "top": HomeRowSpan(minY: 0, maxY: 110),
            "billboard": HomeRowSpan(minY: 110, maxY: 560),
            "continue": HomeRowSpan(minY: 580, maxY: 820),
            first.itemKey: HomeRowSpan(minY: 840, maxY: 1080),
        ]
        // Scrolled so billboard's bottom and the first shelf are both in view -> late Airing is between visible slots
        let duringDrag = HomeViewport.visibleKeys(spans: spans, visibleMinY: 500, visibleMaxY: 1000)
        XCTAssertTrue(duringDrag.contains("billboard"))
        XCTAssertTrue(duringDrag.contains(first.itemKey))
        XCTAssertFalse(duringDrag.contains("top"))

        let quiet = QuietHome()
        _ = quiet.resolve(wanted: [first], airing: [], visit: "v1", pulled: false, kids: false, rules: nil, layout: HomeLayout(), visibleKeys: duringDrag)
        let airing = [Airing(["id": "tt99999911", "name": "Little Robots", "season": 1, "episode": 2])]
        let held = quiet.resolve(wanted: [first], airing: airing, visit: "v1", pulled: false, kids: false, rules: nil, layout: HomeLayout(), visibleKeys: duringDrag)
        XCTAssertTrue(held.airing.isEmpty)
        XCTAssertTrue(quiet.waiting)

        // After scroll settles back to top (first shelf off-screen), Airing arrives cleanly
        let atTop = HomeViewport.visibleKeys(spans: spans, visibleMinY: 0, visibleMaxY: 600)
        XCTAssertFalse(atTop.contains(first.itemKey))
        let settled = quiet.resolve(wanted: [first], airing: airing, visit: "v1", pulled: false, kids: false, rules: nil, layout: HomeLayout(), visibleKeys: atTop)
        XCTAssertEqual(settled.airing.map(\.id), ["tt99999911"])
        XCTAssertFalse(quiet.waiting)
    }

    // MARK: - Part 2: Mood rows, row meta, quiet mood shelves, overrides & layout order

    func testHomeMoodRowOrderAndMergeSoFar() {
        let m1 = HomeMoodRow(id: "cozy", name: "Cozy Mystery", line: "Gentle puzzles.", items: [title("tt99999901", type: "movie"), title("tt99999913", type: "series")])
        let m2 = HomeMoodRow(id: "late", name: "Late Night", items: [title("tt99999902", type: "movie")])
        let cat = row(0, "popular", name: "Popular", type: "movie", items: [title("tt99999903", type: "movie")])

        // Default order puts pinned mood rows before catalogs, and type filter filters mood items too
        let all = HomeRowOrder.build(who: "u1", forYou: nil, fresh: nil, moods: ("u1", [m1, m2]), catalogs: [cat], layout: HomeLayout())
        XCTAssertEqual(all.map(\.layoutKey), ["vera:mood:cozy", "vera:mood:late", "popular"])

        let seriesOnly = HomeRowOrder.build(who: "u1", forYou: nil, fresh: nil, moods: ("u1", [m1, m2]), catalogs: [cat], layout: HomeLayout(), fits: { $0 == "series" })
        XCTAssertEqual(seriesOnly.map(\.layoutKey), ["vera:mood:cozy"])
        XCTAssertEqual(seriesOnly.first?.titles.map(\.id), ["tt99999913"])

        // Hidden mood row stays out
        let hiddenLayout = HomeLayout(["order": ["popular", "vera:mood:late"], "hidden": ["vera:mood:cozy"]])
        let arranged = HomeRowOrder.build(who: "u1", forYou: nil, fresh: nil, moods: ("u1", [m1, m2]), catalogs: [cat], layout: hiddenLayout)
        XCTAssertEqual(arranged.map(\.layoutKey), ["popular", "vera:mood:late"])

        // mergeMoodRowsSoFar keeps already-shown mood rows in place while partial refresh updates/appends
        let m2Updated = HomeMoodRow(id: "late", name: "Late Night Updated", items: [title("tt99999904", type: "movie")])
        let m3 = HomeMoodRow(id: "third", name: "Third", items: [title("tt99999905", type: "movie")])
        let merged = HomeRowOrder.mergeMoodRowsSoFar(shown: [m1, m2], built: [m2Updated, m3])
        XCTAssertEqual(merged.map(\.id), ["cozy", "late", "third"])
        XCTAssertEqual(merged[1].name, "Late Night Updated")
    }

    func testHomeRowMetaFormatting() {
        XCTAssertEqual(HomeRowOrder.rowMeta(type: "movie", from: "Fixture"), "Films · Fixture")
        XCTAssertEqual(HomeRowOrder.rowMeta(type: "series", from: "Vera"), "Series · Vera")
        XCTAssertEqual(HomeRowOrder.rowMeta(type: "all", from: "Vera mood"), "Vera mood")
        XCTAssertEqual(HomeRowOrder.rowMeta(type: nil, from: "Vera"), "Vera")
        XCTAssertNil(HomeRowOrder.rowMeta(type: "", from: "  "))
    }

    func testQuietHomeHoldsAndPrunesMoodShelf() {
        let a = title("tt99999901"), b = title("tt99999902")
        let mood = HomeMoodRow(id: "cozy", name: "Cozy", items: [a, b])
        let entry = HomeRowEntry.moodShelf(mood, [a, b])
        let quiet = QuietHome()
        let first = quiet.resolve(wanted: [entry], airing: [], visit: "v1", pulled: false, kids: false, rules: nil, layout: HomeLayout(), visibleKeys: [entry.itemKey])
        XCTAssertEqual(first.rows.first?.titles.map(\.id), ["tt99999901", "tt99999902"])

        // Hiding b must prune it immediately even while the mood shelf is visible on screen
        let pruned = quiet.resolve(
            wanted: [.moodShelf(mood, [a])],
            airing: [],
            visit: "v1",
            pulled: false,
            kids: false,
            rules: nil,
            layout: HomeLayout(),
            visibleKeys: [entry.itemKey],
            isAllowed: { $0.id != "tt99999902" }
        )
        XCTAssertEqual(pruned.rows.first?.titles.map(\.id), ["tt99999901"])
    }

    @MainActor
    func testHomeLaneEffectiveTitleAndForgetClearsPart2State() {
        let lane = HomeLane()
        let t = title("tt99999901", watched: false, inLibrary: false)
        let key = HomeTitleFilter.key(t)
        lane.watchedOverrides[key] = true
        lane.libraryOverrides[key] = true
        lane.liveMarks["tt99999901"] = HomeTitleMark(watched: true, inList: true)
        lane.dismissingContinue.insert("tt99999901")
        lane.moodRows = ("u1", [HomeMoodRow(id: "cozy", name: "Cozy", items: [t])])

        let eff = lane.effectiveTitle(t)
        XCTAssertTrue(eff.watched)
        XCTAssertTrue(eff.inLibrary)

        lane.forget()
        XCTAssertTrue(lane.watchedOverrides.isEmpty)
        XCTAssertTrue(lane.libraryOverrides.isEmpty)
        XCTAssertTrue(lane.liveMarks.isEmpty)
        XCTAssertTrue(lane.dismissingContinue.isEmpty)
        XCTAssertNil(lane.moodRows)
        XCTAssertFalse(lane.effectiveTitle(t).watched)
    }

    func testHomeRowMergeOrderMatchesAndroidAnchorRule() {
        let existing = ["vera:forYou:movie", "vera:forYou:series", "vera:mood:cozy", "popular-movie", "popular-series"]
        // Matches Android's veraMergeHomeOrder (VeraHomeRows.kt): each unshown block stays anchored after its previous visible neighbor
        let merged = HomeRowOrder.mergeOrder(existingOrder: existing, visibleKeys: ["popular-movie", "vera:forYou:movie"])
        XCTAssertEqual(merged, ["popular-movie", "popular-series", "vera:forYou:movie", "vera:forYou:series", "vera:mood:cozy"])

        // Leading unshown block with no previous visible neighbor stays anchored ahead of its next visible neighbor
        let leading = HomeRowOrder.mergeOrder(existingOrder: ["hidden-top", "a", "b"], visibleKeys: ["b", "a"])
        XCTAssertEqual(leading, ["b", "hidden-top", "a"])
    }

    func testCustomiseHomePinLockoutAndWrongPinMessages() {
        XCTAssertEqual(
            CustomiseHomePin.errorMessage(for: ["wrongPin": true, "locked": true, "retryAfterMs": 28_400]),
            "Too many tries. Wait 29 s."
        )
        XCTAssertEqual(
            CustomiseHomePin.errorMessage(for: ["wrongPin": true, "locked": true]),
            "Too many tries. Wait 30 s."
        )
        XCTAssertEqual(
            CustomiseHomePin.errorMessage(for: ["wrongPin": true, "locked": true, "retryAfterMs": 90_000]),
            "Too many tries. Wait 2 min."
        )
        XCTAssertEqual(
            CustomiseHomePin.errorMessage(for: ["wrongPin": true]),
            "That isn't the parental PIN."
        )
        XCTAssertEqual(
            CustomiseHomePin.errorMessage(for: ["error": "Custom pin message"]),
            "Custom pin message"
        )
        XCTAssertEqual(
            CustomiseHomePin.errorMessage(for: nil),
            "That isn't the parental PIN."
        )
    }

    @MainActor
    func testRefreshMoodRowsRetriesNilMergesPartialSavesFinalAndDropsStaleViewerOrLimits() async {
        let lane = HomeLane()
        let existing = HomeMoodRow(id: "old", name: "Old Mood", items: [title("tt99999901")])
        lane.moodRows = ("u1", [existing])

        func moodJSON(_ id: String, _ name: String, itemId: String) -> JSON {
            [
                "id": id,
                "name": name,
                "items": [["id": itemId, "type": "movie", "name": name]],
            ]
        }

        // 1. Transient nil on pass 0 retries, partial on pass 1 preserves existing rows, final on pass 2 replaces and persists
        var answers: [JSON?] = [
            nil,
            ["partial": true, "rows": [moodJSON("cozy", "Cozy Mystery", itemId: "tt99999902")]],
            ["partial": false, "rows": [moodJSON("cozy", "Cozy Mystery", itemId: "tt99999902"), moodJSON("late", "Late Night", itemId: "tt99999903")]],
        ]
        var slept: [UInt64] = []
        var savedFinalIds: [String] = []
        if let task = lane.refreshMoodRows(
            who: "u1",
            ask: { answers.isEmpty ? nil : answers.removeFirst() },
            sleepMs: { slept.append($0) },
            onFinalRows: { rows in savedFinalIds = rows.map { $0.string("id") } }
        ) {
            await task.value
        }
        XCTAssertEqual(slept, [2000, 2500])
        XCTAssertEqual(lane.moodRows?.who, "u1")
        XCTAssertEqual(lane.moodRows?.rows.map(\.id), ["cozy", "late"])
        XCTAssertEqual(savedFinalIds, ["cozy", "late"])

        // 2. Switching viewer clears prior viewer's moodRows immediately and drops a late reply when viewer changes mid-flight
        var active = "u2"
        if let task = lane.refreshMoodRows(
            who: "u2",
            isCurrent: { active == "u2" },
            ask: {
                active = "u3"
                return ["partial": false, "rows": [moodJSON("stale", "Stale", itemId: "tt99999904")]]
            },
            sleepMs: { _ in }
        ) {
            await task.value
        }
        XCTAssertNil(lane.moodRows)

        // 3. Changing viewer limits mid-flight drops the answer from before the limit change
        _ = lane.limits.seen(who: "u3", limits: "12:0")
        if let task = lane.refreshMoodRows(
            who: "u3",
            ask: {
                _ = lane.limits.seen(who: "u3", limits: "7:0")
                return ["partial": false, "rows": [moodJSON("grownup", "Grownup", itemId: "tt99999905")]]
            },
            sleepMs: { _ in }
        ) {
            await task.value
        }
        XCTAssertNil(lane.moodRows)
    }

    // MARK: - Review fixes (4/9, 5, 7, 8, 14, 15, 16, 19)

    @MainActor
    func testPinnedMoodOpensSearchsGridInTheTypeHomeShows() {
        let mood = HomeMoodRow(
            id: "cozy",
            name: "Cozy Mystery",
            line: "Gentle puzzles.",
            light: "#E5A93C",
            filterType: "series",
            filterRaw: Json.encode(["type": "series", "preset": "Cozy Mystery", "sort": "rated"]),
            items: [title("tt99999902", type: "series")]
        )

        let films = HomeMoodGrid.target(mood, kind: "movie")
        XCTAssertEqual(films.title, "Cozy Mystery")
        XCTAssertEqual(films.line, "Gentle puzzles.")
        XCTAssertNotNil(films.dot)
        XCTAssertEqual(films.grid.type, "movie")
        XCTAssertEqual(films.grid.name, "Cozy Mystery")
        XCTAssertEqual(films.grid.sort, "rated")

        // With Home on everything, the mood's own type
        XCTAssertEqual(HomeMoodGrid.target(mood, kind: nil).grid.type, "series")

        // A mood saved without a type or a name still opens as itself
        let bare = HomeMoodRow(id: "late", name: "Late Night", items: [title("tt99999903")])
        XCTAssertEqual(HomeMoodGrid.target(bare, kind: nil).grid.type, "all")
        XCTAssertEqual(HomeMoodGrid.target(bare, kind: nil).grid.name, "Late Night")
    }

    @MainActor
    func testMarksFromThePageAndChangesMadeHere() {
        let lane = HomeLane()
        let poster = title("tt99999901")
        let key = HomeTitleFilter.key(poster)
        func answer(watched: Bool, inList: Bool, askedMs: Int64) -> Bool {
            lane.applyLiveMarks(["marks": ["tt99999901": ["watched": watched, "inList": inList]]], requestedIds: ["tt99999901"], askedMs: askedMs)
        }

        // Nothing answered yet: the menu doesn't guess, also while the library is still coming
        XCTAssertFalse(lane.marksKnown(poster))
        XCTAssertFalse(lane.applyLiveMarks(["marks": [:], "loading": true], requestedIds: ["tt99999901"], askedMs: 500))
        XCTAssertFalse(lane.marksKnown(poster))

        // The page knows it's watched and in My List, though the poster came without that
        XCTAssertTrue(answer(watched: true, inList: true, askedMs: 1_000))
        XCTAssertTrue(lane.marksKnown(poster))
        XCTAssertTrue(lane.effectiveTitle(poster).watched)
        XCTAssertTrue(lane.effectiveTitle(poster).inLibrary)

        // Marked as not watched here: an answer from before, or from while it is saved, doesn't take it back
        lane.watchedOverrides[key] = false
        lane.markChanged("tt99999901", atMs: 10_000)
        _ = answer(watched: true, inList: true, askedMs: 9_000)
        XCTAssertFalse(lane.effectiveTitle(poster).watched)
        _ = answer(watched: true, inList: true, askedMs: 10_500)
        XCTAssertFalse(lane.effectiveTitle(poster).watched)

        // One asked for well after it counts: it may have been changed on another device since
        _ = answer(watched: true, inList: false, askedMs: 10_000 + HomeLane.changeSettlesMs)
        XCTAssertTrue(lane.effectiveTitle(poster).watched)
        XCTAssertFalse(lane.effectiveTitle(poster).inLibrary)
        XCTAssertNil(lane.watchedOverrides[key])
    }

    @MainActor
    func testLeaveHomeResetsQuietHomeSoPinnedAndEditedMoodsShowCanonicalOnReturn() {
        let lane = HomeLane()
        let cat = row(0, "popular", name: "Popular", items: [title("tt99999901")])
        let moodV1 = HomeMoodRow(id: "cozy", name: "Cozy Mystery", items: [title("tt99999902")])

        lane.rowSpans = ["top": HomeRowSpan(minY: 0, maxY: 150), "billboard": HomeRowSpan(minY: 160, maxY: 600), "vera:mood:cozy": HomeRowSpan(minY: 610, maxY: 800)]
        lane.visibleRange = (0, 852)
        XCTAssertEqual(lane.visibleKeys, ["top", "billboard", "vera:mood:cozy"])

        // Initial visit: mood + catalog visible
        let v1 = "u1|all|\(lane.homeTurn)"
        let first = lane.quietHome.resolve(
            wanted: [.moodShelf(moodV1, moodV1.items), .catalog(cat)],
            airing: [],
            visit: v1,
            pulled: false,
            kids: false,
            rules: nil,
            layout: HomeLayout(),
            visibleKeys: ["top", "billboard", HomeRowEntry.catalog(cat).itemKey],
            isAllowed: { _ in true }
        )
        XCTAssertEqual(first.rows.map(\.itemKey), ["veramood:cozy", "row:popular:0"])

        // User switches to Search, renames "Cozy Mystery" -> "Rainy Puzzles" and pins a new mood "Late Night", then returns to Home
        lane.leaveHome()
        XCTAssertTrue(lane.visibleKeys.isEmpty)
        let away = "u1|all|\(lane.homeTurn)"
        // (Home can draw while another tab is in front: that mustn't hold the old rows either)
        _ = lane.quietHome.resolve(
            wanted: [.moodShelf(moodV1, moodV1.items), .catalog(cat)],
            airing: [],
            visit: away,
            pulled: false,
            kids: false,
            rules: nil,
            layout: HomeLayout(),
            visibleKeys: lane.visibleKeys,
            isAllowed: { _ in true }
        )
        let moodV2 = HomeMoodRow(id: "cozy", name: "Rainy Puzzles", items: [title("tt99999903")])
        let moodNew = HomeMoodRow(id: "late", name: "Late Night", items: [title("tt99999904")])
        let v2 = "u1|all|\(lane.homeTurn)"
        let afterReturn = lane.quietHome.resolve(
            wanted: [.moodShelf(moodNew, moodNew.items), .moodShelf(moodV2, moodV2.items), .catalog(cat)],
            airing: [],
            visit: v2,
            pulled: false,
            kids: false,
            rules: nil,
            layout: HomeLayout(),
            visibleKeys: lane.visibleKeys,
            isAllowed: { _ in true }
        )
        XCTAssertEqual(afterReturn.rows.map(\.itemKey), ["veramood:late", "veramood:cozy", "row:popular:0"])
        if case .moodShelf(let updated, let items) = afterReturn.rows[1] {
            XCTAssertEqual(updated.name, "Rainy Puzzles")
            XCTAssertEqual(items.map(\.id), ["tt99999903"])
        } else {
            XCTFail("Expected updated mood shelf at index 1")
        }

        // Back on screen: the places measured before still count, though SwiftUI doesn't report them again
        lane.backHome()
        XCTAssertEqual(lane.visibleKeys, ["top", "billboard", "vera:mood:cozy"])
    }

    func testBillboardVisibleFractionMeasuresSpanAcrossHeaderSizesAndLandscape() {
        // Unmeasured span defaults to visible (1.0)
        XCTAssertEqual(HomeBillboardRules.visibleFraction(span: nil, visibleTop: 100, visibleBottom: 800), 1, accuracy: 0.001)

        // Portrait standard: billboard [160, 650] (height 490)
        let portrait = HomeRowSpan(minY: 160, maxY: 650)
        XCTAssertEqual(HomeBillboardRules.visibleFraction(span: portrait, visibleTop: 108, visibleBottom: 852), 1, accuracy: 0.001)
        XCTAssertTrue(HomeBillboardRules.isEnoughVisible(span: portrait, visibleTop: 108, visibleBottom: 852))

        // Scrolled just past half off under top bar: visibleTop = 406 -> 244/490 < 0.5
        XCTAssertLessThan(HomeBillboardRules.visibleFraction(span: portrait, visibleTop: 406, visibleBottom: 1150), 0.5)
        XCTAssertFalse(HomeBillboardRules.isEnoughVisible(span: portrait, visibleTop: 406, visibleBottom: 1150))

        // AX5 largest text header (260 pt tall): billboard [260, 750], still 100% visible at rest
        let ax5 = HomeRowSpan(minY: 260, maxY: 750)
        XCTAssertEqual(HomeBillboardRules.visibleFraction(span: ax5, visibleTop: 108, visibleBottom: 852), 1, accuracy: 0.001)
        XCTAssertTrue(HomeBillboardRules.isEnoughVisible(span: ax5, visibleTop: 500, visibleBottom: 1244))   // 250/490 > 0.5
        XCTAssertFalse(HomeBillboardRules.isEnoughVisible(span: ax5, visibleTop: 510, visibleBottom: 1254))  // 240/490 < 0.5

        // Landscape short billboard (height 200): [130, 330]
        let landscape = HomeRowSpan(minY: 130, maxY: 330)
        XCTAssertEqual(HomeBillboardRules.visibleFraction(span: landscape, visibleTop: 170, visibleBottom: 393), 0.8, accuracy: 0.001)
        XCTAssertTrue(HomeBillboardRules.isEnoughVisible(span: landscape, visibleTop: 230, visibleBottom: 453))  // 100/200 == 0.5
        XCTAssertFalse(HomeBillboardRules.isEnoughVisible(span: landscape, visibleTop: 231, visibleBottom: 454)) // 99/200 < 0.5

        // Completely off-screen above or zero-height span -> 0
        XCTAssertEqual(HomeBillboardRules.visibleFraction(span: portrait, visibleTop: 700, visibleBottom: 1500), 0, accuracy: 0.001)
        XCTAssertEqual(HomeBillboardRules.visibleFraction(span: HomeRowSpan(minY: 200, maxY: 200), visibleTop: 0, visibleBottom: 800), 0, accuracy: 0.001)
    }

    @MainActor
    func testPosterLabelsYearParsingAndPersistence() {
        XCTAssertEqual(VeraPosterCaption.fourDigitYear("2024"), "2024")
        XCTAssertEqual(VeraPosterCaption.fourDigitYear("2021-"), "2021")
        XCTAssertEqual(VeraPosterCaption.fourDigitYear("2019-2024"), "2019")
        XCTAssertNil(VeraPosterCaption.fourDigitYear("TBA"))
        XCTAssertNil(VeraPosterCaption.fourDigitYear(nil))

        let suiteName = "VeraPosterLabelsTests-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let labels = VeraPosterLabels(defaults: defaults)
        XCTAssertFalse(labels.show)
        labels.show = true
        XCTAssertTrue(VeraPosterLabels(defaults: defaults).show)
    }

    @MainActor
    func testRemovedFromContinueWatchingIsBackOnceWatchedAgain() {
        let lane = HomeLane()
        XCTAssertTrue(lane.showsContinue("tt99999901"))

        // On its way out, an older answer that still has it doesn't bring it back
        lane.dismissStarted("tt99999901")
        XCTAssertFalse(lane.showsContinue("tt99999901"))
        XCTAssertTrue(lane.showsContinue("tt99999902"))

        // Done: watched again, it shows
        lane.dismissEnded("tt99999901")
        XCTAssertTrue(lane.showsContinue("tt99999901"))
    }

    @MainActor
    func testAChangeRejectsNilViewerKidsFlipAndAccountSwitch() async {
        let stremio = Stremio()
        stremio.viewer = nil
        XCTAssertNil(stremio.currentHomeViewer)
        XCTAssertFalse(stremio.sameHomeViewer(nil))

        // Unpopulated viewer refuses actions & dxForViewer
        let watchedOutcome = await stremio.homeMarkWatched(scope: nil, title: title("tt99999901"), watched: true)
        XCTAssertEqual(watchedOutcome, .failed)
        let listOk = await stremio.homeKeepInList(scope: nil, title: title("tt99999901"), add: true)
        XCTAssertFalse(listOk)
        let hideOk = await stremio.homeHideTitle(scope: nil, title: title("tt99999901"), hidden: true)
        XCTAssertFalse(hideOk)
        let cwOk = await stremio.homeRemoveContinue(scope: nil, id: "tt99999901")
        XCTAssertFalse(cwOk)

        // Known viewer produces scope; flipping kids flag or switching viewer invalidates it
        stremio.viewer = Viewer(["id": "main", "name": "Sam", "kids": false, "colour": "#E5A93C"])
        let adultScope = stremio.currentHomeViewer
        XCTAssertNotNil(adultScope)
        XCTAssertTrue(stremio.sameHomeViewer(adultScope))

        // Flipping kids flag ("main:0" -> "main:1") invalidates the old scope
        stremio.viewer = Viewer(["id": "main", "name": "Sam", "kids": true, "colour": "#E5A93C"])
        XCTAssertFalse(stremio.sameHomeViewer(adultScope))

        // Back on them it counts again; another account's viewer with the same id ("main") isn't them
        stremio.viewer = Viewer(["id": "main", "name": "Sam", "kids": false, "colour": "#E5A93C"])
        XCTAssertTrue(stremio.sameHomeViewer(adultScope))
        stremio.veraSignOutSeq += 1
        XCTAssertFalse(stremio.sameHomeViewer(adultScope))
    }

    @MainActor
    func testLayoutRefreshGuardBlocksOlderAnswersWhileSavePendingOrInFlight() {
        let lane = HomeLane()
        let mine = TitleViewerStamp(viewerId: "u1", viewerTag: "u1:0", signOutSeq: 0)
        let next = TitleViewerStamp(viewerId: "u2", viewerTag: "u2:0", signOutSeq: 0)

        // Before any drag: an answer may be used
        let before = lane.layoutSaveGen
        XCTAssertTrue(lane.canApplyLayoutRefresh(startedGen: before, scope: mine))

        // A row is dragged: neither an older answer nor a new one may take the order back while the save waits
        lane.layoutSaveGen += 1
        lane.pendingLayoutSave = (mine, ["order": ["b", "a"]])
        XCTAssertFalse(lane.canApplyLayoutRefresh(startedGen: before, scope: mine))
        XCTAssertFalse(lane.canApplyLayoutRefresh(startedGen: lane.layoutSaveGen, scope: mine))

        // On its way: still not, also with a second save started before the first has answered
        lane.pendingLayoutSave = nil
        lane.layoutSaveStarted(mine)
        lane.layoutSaveStarted(mine)
        XCTAssertFalse(lane.canApplyLayoutRefresh(startedGen: lane.layoutSaveGen, scope: mine))
        lane.layoutSaveEnded(mine)
        XCTAssertFalse(lane.canApplyLayoutRefresh(startedGen: lane.layoutSaveGen, scope: mine))

        // Another viewer on meanwhile gets their own order
        XCTAssertTrue(lane.canApplyLayoutRefresh(startedGen: lane.layoutSaveGen, scope: next))

        // Saved: an answer asked for before the drag is still too old, a new one counts
        lane.layoutSaveEnded(mine)
        XCTAssertFalse(lane.canApplyLayoutRefresh(startedGen: before, scope: mine))
        XCTAssertTrue(lane.canApplyLayoutRefresh(startedGen: lane.layoutSaveGen, scope: mine))
    }
}
