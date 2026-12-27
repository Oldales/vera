import XCTest
@testable import Dxbi

/**
 * Verifies the shared cross-lane title & 18+ change hub (`TitleChanged.swift`):
 * changes made in one lane propagate to Home, Title, Library, Search, and `VeraShared`,
 * roll back cleanly when saving fails, and never touch another viewer's state after a switch or sign-out.
 */
@MainActor
final class TitleChangedTests: XCTestCase {
    private final class SpyEngine: SharedEngine, @unchecked Sendable {
        let isHere = true
        private let lock = NSLock()
        private(set) var told: [(name: String, args: String)] = []

        func ask(_ name: String, _ args: String) async -> String? { nil }
        func listen(_ name: String, _ args: String) -> AsyncStream<String> { AsyncStream { $0.finish() } }
        func tell(_ name: String, _ args: String) {
            lock.withLock { told.append((name, args)) }
        }
    }

    private let trackedKeys = [
        "x.forYou", "x.fresh", "x.moods", "x.homeLimits", "x.homeRules", "x.billboard", "x.billboardViewer",
        "x.adultMarked", "x.cacheViewer", "library.items..main:0", "library.items..v2:1",
    ]
    private var savedDefaults: [String: Any?] = [:]

    override func setUp() {
        super.setUp()
        let defaults = UserDefaults.standard
        savedDefaults = Dictionary(uniqueKeysWithValues: trackedKeys.map { ($0, defaults.object(forKey: $0)) })
    }

    override func tearDown() {
        let defaults = UserDefaults.standard
        for key in trackedKeys {
            if let value = savedDefaults[key] ?? nil {
                defaults.set(value, forKey: key)
            } else {
                defaults.removeObject(forKey: key)
            }
        }
        LibraryLane.clearCached(defaults: defaults)
        super.tearDown()
    }

    private func makeStremio(viewer: Viewer = Viewer(id: "main", name: "Sam")) -> Stremio {
        let stremio = Stremio()
        stremio.viewer = viewer
        stremio.veraCacheViewer = stremio.veraTag(viewer)
        return stremio
    }

    func testWatchedPropagatesAcrossLanesAndSharedAndRollsBack() throws {
        let spy = SpyEngine()
        let shared = VeraShared(spy)
        let stremio = makeStremio()
        let film = Title(id: "tt99999901", type: "movie", name: "Harbour Lights")
        let libItem = LibraryItem(id: film.id, type: film.type, name: film.name, watched: false, started: true, progress: 0.42)
        stremio.libraryLane.all = [libItem]
        stremio.libraryLane.allVerified = true
        stremio.libraryLane.searchQuery = "harbour"
        stremio.libraryLane.searchMatches = [libItem]

        let undo = try XCTUnwrap(stremio.noteTitleWatched(film, watched: true, for: "main", shared: shared))
        XCTAssertTrue(stremio.homeLane.effectiveTitle(film).watched)
        XCTAssertEqual(stremio.libraryLane.all?.first?.watched, true)
        XCTAssertEqual(stremio.libraryLane.all?.first?.started, false)
        XCTAssertEqual(stremio.libraryLane.all?.first?.progress, 0)
        XCTAssertEqual(stremio.libraryLane.searchMatches?.first?.watched, true)
        let cached = LibraryLane.readCached(account: stremio.libraryAccountKey, viewerTag: "main:0", defaults: stremio.cache)
        XCTAssertEqual(cached?.first?.watched, true)
        XCTAssertEqual(spy.told.last?.name, "watched")
        XCTAssertTrue(spy.told.last?.args.contains("\"on\":true") == true)

        // Failed save rollback restores every lane and notifies VeraShared
        undo.undo()
        XCTAssertFalse(stremio.homeLane.effectiveTitle(film).watched)
        XCTAssertNil(stremio.homeLane.watchedOverrides[HomeTitleFilter.key(film)])
        XCTAssertEqual(stremio.libraryLane.all?.first?.watched, false)
        XCTAssertEqual(stremio.libraryLane.all?.first?.started, true)
        XCTAssertEqual(stremio.libraryLane.all?.first?.progress ?? 0, 0.42, accuracy: 0.001)
        XCTAssertEqual(stremio.libraryLane.searchMatches?.first?.watched, false)
        XCTAssertEqual(spy.told.last?.name, "watched")
        XCTAssertTrue(spy.told.last?.args.contains("\"on\":false") == true)

        // Home override does not shadow a newer change from Title or Library
        _ = stremio.noteTitleWatched(film, watched: true, for: "main", shared: shared)
        XCTAssertTrue(stremio.homeLane.effectiveTitle(film).watched)
        _ = stremio.noteTitleWatched(film, watched: false, for: "main", shared: shared)
        XCTAssertFalse(stremio.homeLane.effectiveTitle(film).watched)
        XCTAssertEqual(stremio.libraryLane.all?.first?.watched, false)
    }

    /** A save that fails late takes back its own change, never a newer one of the same title */
    func testAnOlderFailedSaveLeavesTheNewerChange() throws {
        let shared = VeraShared(SpyEngine())
        let stremio = makeStremio()
        let film = Title(id: "tt99999901", type: "movie", name: "Harbour Lights")
        let key = HomeTitleFilter.key(film)
        stremio.libraryLane.all = [LibraryItem(id: film.id, type: film.type, name: film.name, watched: false, started: true, progress: 0.42)]

        let first = try XCTUnwrap(stremio.noteTitleWatched(film, watched: true, for: "main", shared: shared))
        let second = try XCTUnwrap(stremio.noteTitleWatched(film, watched: false, for: "main", shared: shared))
        XCTAssertFalse(first.undo())
        XCTAssertEqual(stremio.homeLane.watchedOverrides[key], false)
        XCTAssertEqual(stremio.libraryLane.all?.first?.watched, false)

        // The newer one fails as well: it's as it was before both
        XCTAssertTrue(second.undo())
        XCTAssertNil(stremio.homeLane.watchedOverrides[key])
        XCTAssertEqual(stremio.libraryLane.all?.first?.progress ?? 0, 0.42, accuracy: 0.001)

        // Another kind of change of the same title is not in the way
        let listed = try XCTUnwrap(stremio.noteTitleInList(film, inList: false, for: "main"))
        _ = try XCTUnwrap(stremio.noteTitleWatched(film, watched: true, for: "main", shared: shared))
        XCTAssertTrue(listed.undo())
        XCTAssertEqual(stremio.libraryLane.all?.map(\.id), [film.id])
        XCTAssertEqual(stremio.homeLane.watchedOverrides[key], true)
    }

    /** Undo on a toast, once the page has taken it back: what failed before it doesn't come into it */
    func testATakenBackChangeStaysAsThePageHasIt() throws {
        let shared = VeraShared(SpyEngine())
        let stremio = makeStremio()
        let film = Title(id: "tt99999901", type: "movie", name: "Harbour Lights")
        let key = HomeTitleFilter.key(film)

        let late = try XCTUnwrap(stremio.noteTitleWatched(film, watched: true, for: "main", shared: shared))
        let kept = try XCTUnwrap(stremio.noteTitleWatched(film, watched: false, for: "main", shared: shared))
        XCTAssertFalse(late.undo())
        XCTAssertTrue(kept.takenBack())
        XCTAssertEqual(stremio.homeLane.watchedOverrides[key], true)

        // Changed again before Undo was tapped: the caller makes a new change of it
        let first = try XCTUnwrap(stremio.noteTitleInList(film, inList: false, for: "main"))
        let second = try XCTUnwrap(stremio.noteTitleInList(film, inList: true, for: "main"))
        XCTAssertFalse(first.takenBack())
        XCTAssertEqual(stremio.homeLane.libraryOverrides[key], true)
        // ... and it's not one that failed
        XCTAssertTrue(second.undo())
        XCTAssertEqual(stremio.homeLane.libraryOverrides[key], false)
    }

    func testMyListPropagatesAcrossHomeBillboardAndLibraryAndRollsBack() throws {
        let stremio = makeStremio()
        let first = Title(id: "tt99999901", type: "movie", name: "Harbour Lights")
        let second = Title(id: "tt99999902", type: "movie", name: "The Long Orbit")
        stremio.billboard = [first, second]
        stremio.libraryLane.all = [LibraryItem(first)]
        stremio.libraryLane.searchQuery = "orbit"
        stremio.libraryLane.searchMatches = []

        // Add in Home/Title -> reflected in Home, Billboard, Library, Search matches, and disk cache
        let undoAdd = try XCTUnwrap(stremio.noteTitleInList(second, inList: true, for: "main"))
        XCTAssertTrue(stremio.homeLane.effectiveTitle(second).inLibrary)
        XCTAssertTrue(stremio.billboard[1].inLibrary)
        XCTAssertEqual(stremio.libraryLane.all?.map(\.id), [second.id, first.id])
        XCTAssertEqual(stremio.libraryLane.searchMatches?.map(\.id), [second.id])

        // Failed add rolls back cleanly
        undoAdd.undo()
        XCTAssertFalse(stremio.homeLane.effectiveTitle(second).inLibrary)
        XCTAssertFalse(stremio.billboard[1].inLibrary)
        XCTAssertEqual(stremio.libraryLane.all?.map(\.id), [first.id])
        XCTAssertTrue(stremio.libraryLane.searchMatches?.isEmpty == true)

        // Remove in Library/Home -> reflected everywhere and rolls back at original index
        let undoRemove = try XCTUnwrap(stremio.noteTitleInList(first, inList: false, for: "main"))
        XCTAssertFalse(stremio.homeLane.effectiveTitle(first).inLibrary)
        XCTAssertFalse(stremio.billboard[0].inLibrary)
        XCTAssertTrue(stremio.libraryLane.all?.isEmpty == true)

        undoRemove.undo()
        XCTAssertEqual(stremio.libraryLane.all?.map(\.id), [first.id])
        XCTAssertNil(stremio.homeLane.libraryOverrides[HomeTitleFilter.key(first)])
    }

    func testHiddenAndUnhiddenPropagateAcrossHomeTitleLibraryAndShared() throws {
        let spy = SpyEngine()
        let shared = VeraShared(spy)
        let stremio = makeStremio()
        let film = Title(id: "tt99999901", type: "movie", name: "Harbour Lights")
        let key = HomeTitleFilter.key(film)
        stremio.homeLane.rules = HomeRulesSnapshot(["viewerId": "main", "hidden": [String]()])
        stremio.libraryLane.all = [LibraryItem(film)]

        // Hide in Home -> reflected in Home gone/rules, Title hidden, Library removed, and VeraShared
        let undoHide = try XCTUnwrap(stremio.noteTitleHidden(film, hidden: true, for: "main", shared: shared))
        XCTAssertTrue(stremio.homeLane.gone.contains(key))
        XCTAssertTrue(stremio.homeLane.rules?.hidden.contains(key) == true)
        XCTAssertTrue(stremio.titleLane.hidden.contains(film.id))
        XCTAssertTrue(stremio.libraryLane.all?.isEmpty == true)
        XCTAssertEqual(spy.told.last?.name, "moodsChanged")

        // Unhide in Title -> clears Home gone + rules + Title hidden (never stuck hidden in Home/Search)
        _ = try XCTUnwrap(stremio.noteTitleHidden(film, hidden: false, for: "main", shared: shared))
        XCTAssertFalse(stremio.homeLane.gone.contains(key))
        XCTAssertFalse(stremio.homeLane.rules?.hidden.contains(key) == true)
        XCTAssertFalse(stremio.titleLane.hidden.contains(film.id))

        // Hide again, then roll back on failed save -> restores Library item and clears all hidden sets
        stremio.libraryLane.all = [LibraryItem(film)]
        let undoFailed = try XCTUnwrap(stremio.noteTitleHidden(film, hidden: true, for: "main", shared: shared))
        undoFailed.undo()
        XCTAssertFalse(stremio.homeLane.gone.contains(key))
        XCTAssertFalse(stremio.homeLane.rules?.hidden.contains(key) == true)
        XCTAssertFalse(stremio.titleLane.hidden.contains(film.id))
        XCTAssertEqual(stremio.libraryLane.all?.map(\.id), [film.id])
        _ = undoHide
    }

    func testAdultContentChangeClearsHomeLibraryAndSharedAndRollsBack() throws {
        let spy = SpyEngine()
        let shared = VeraShared(spy)
        let stremio = makeStremio()
        let film = Title(id: "tt99999901", type: "movie", name: "Harbour Lights")
        let sampleRow = ListRow(["name": "New", "items": [["id": film.id, "type": film.type, "name": film.name] as JSON]])
        stremio.profilesLane.adultOn = true
        stremio.homeLane.rules = HomeRulesSnapshot(["viewerId": "main", "adultContent": true])
        stremio.homeLane.fresh = ("main", sampleRow)
        stremio.homeLane.moodRows = ("main", [])
        stremio.homeLane.allowedIds = [HomeTitleFilter.key(film)]
        stremio.forYou = sampleRow
        stremio.libraryLane.all = [LibraryItem(film)]
        LibraryLane.saveCached([LibraryItem(film)], account: stremio.libraryAccountKey, viewerTag: "main:0", defaults: stremio.cache)
        for key in ["x.forYou", "x.fresh", "x.moods", "x.homeLimits", "x.homeRules", "x.billboard", "x.billboardViewer"] {
            stremio.cache.set("cached", forKey: key)
        }

        let undo = try XCTUnwrap(stremio.noteAdultContentChanged(false, for: "main", shared: shared))
        XCTAssertEqual(stremio.profilesLane.adultOn, false)
        XCTAssertEqual(stremio.homeLane.rules?.adultContent, false)
        XCTAssertNil(stremio.homeLane.fresh)
        XCTAssertNil(stremio.homeLane.moodRows)
        XCTAssertNil(stremio.homeLane.allowedIds)
        XCTAssertNil(stremio.forYou)
        XCTAssertNil(stremio.libraryLane.all)
        XCTAssertNil(LibraryLane.readCached(account: stremio.libraryAccountKey, viewerTag: "main:0", defaults: stremio.cache))
        for key in ["x.forYou", "x.fresh", "x.moods", "x.homeLimits", "x.homeRules", "x.billboard", "x.billboardViewer"] {
            XCTAssertNil(stremio.cache.object(forKey: key), "\(key) must be cleared when 18+ changes")
        }
        XCTAssertEqual(spy.told.last?.name, "moodsChanged")

        undo.undo()
        XCTAssertEqual(stremio.profilesLane.adultOn, true)
        XCTAssertEqual(stremio.homeLane.rules?.adultContent, true)
    }

    func testViewerSwitchBlocksStaleApplyAndStaleRollback() throws {
        let spy = SpyEngine()
        let shared = VeraShared(spy)
        let stremio = makeStremio(viewer: Viewer(id: "main", name: "Sam"))
        let film = Title(id: "tt99999901", type: "movie", name: "Harbour Lights")
        let key = HomeTitleFilter.key(film)
        let oldStamp = stremio.titleViewerStamp()

        let undoWatched = try XCTUnwrap(stremio.noteTitleWatched(film, watched: true, for: "main", stamp: oldStamp, shared: shared))
        let undoList = try XCTUnwrap(stremio.noteTitleInList(film, inList: true, for: "main", stamp: oldStamp))
        let undoHide = try XCTUnwrap(stremio.noteTitleHidden(film, hidden: true, for: "main", stamp: oldStamp, shared: shared))

        // Switch to another viewer and seed their own state
        stremio.veraOnViewerSwitch(to: Viewer(id: "v2", name: "Kid", kids: true))
        stremio.homeLane.watchedOverrides[key] = false
        stremio.homeLane.libraryOverrides[key] = false
        stremio.libraryLane.all = [LibraryItem(film)]
        let tellsAfterSwitch = spy.told.count

        // Stale rollbacks and stale applies from "main" must do nothing to "v2"
        undoWatched.undo()
        undoList.undo()
        undoHide.undo()
        XCTAssertNil(stremio.noteTitleWatched(film, watched: true, for: "main", stamp: oldStamp, shared: shared))
        XCTAssertNil(stremio.noteTitleInList(film, inList: true, for: "main", stamp: oldStamp))
        XCTAssertNil(stremio.noteTitleHidden(film, hidden: true, for: "main", stamp: oldStamp, shared: shared))

        XCTAssertEqual(stremio.homeLane.watchedOverrides[key], false)
        XCTAssertEqual(stremio.homeLane.libraryOverrides[key], false)
        XCTAssertFalse(stremio.homeLane.gone.contains(key))
        XCTAssertFalse(stremio.titleLane.hidden.contains(film.id))
        XCTAssertEqual(stremio.libraryLane.all?.map(\.id), [film.id])
        XCTAssertEqual(spy.told.count, tellsAfterSwitch)
    }

    func testExistingLaneFunctionsRollBackWhenSaveFails() async {
        let stremio = makeStremio()
        let film = Title(id: "tt99999901", type: "movie", name: "Harbour Lights")
        let key = HomeTitleFilter.key(film)
        stremio.libraryLane.all = [LibraryItem(film)]
        stremio.profilesLane.adultOn = true
        stremio.homeLane.rules = HomeRulesSnapshot(["viewerId": "main", "adultContent": true])

        // Under -VeraFixture none, dx(...) returns nil -> each optimistic lane call must fail and roll back everywhere
        let watchedOutcome = await stremio.homeMarkWatched(scope: stremio.currentHomeViewer, title: film, watched: true)
        XCTAssertEqual(watchedOutcome, .failed)
        XCTAssertNil(stremio.homeLane.watchedOverrides[key])
        XCTAssertEqual(stremio.libraryLane.all?.first?.watched, false)

        let listOk = await stremio.homeKeepInList(scope: stremio.currentHomeViewer, title: film, add: false)
        XCTAssertFalse(listOk)
        XCTAssertNil(stremio.homeLane.libraryOverrides[key])
        XCTAssertEqual(stremio.libraryLane.all?.map(\.id), [film.id])

        let hideOk = await stremio.homeHideTitle(scope: stremio.currentHomeViewer, title: film, hidden: true)
        XCTAssertFalse(hideOk)
        XCTAssertFalse(stremio.homeLane.gone.contains(key))
        XCTAssertFalse(stremio.titleLane.hidden.contains(film.id))
        XCTAssertEqual(stremio.libraryLane.all?.map(\.id), [film.id])

        let adultOk = await stremio.saveAdultContent(false)
        XCTAssertFalse(adultOk)
        XCTAssertEqual(stremio.profilesLane.adultOn, true)
        XCTAssertEqual(stremio.homeLane.rules?.adultContent, true)
    }

    func testLibrarySafetyAndUnverifiedCacheInTitleChanged() throws {
        let spy = SpyEngine()
        let shared = VeraShared(spy)
        let stremio = makeStremio()
        let clean = Title(id: "tt99999901", type: "movie", name: "Harbour Lights")
        var adult = Title(id: "tt99999999", type: "movie", name: "Late Night")
        adult.genres = ["Adult"]

        // Unverified Library fallback (`allVerified == false`) must never be persisted to disk cache
        stremio.libraryLane.all = [LibraryItem(clean)]
        stremio.libraryLane.allVerified = false
        LibraryLane.saveCached([LibraryItem(clean)], account: stremio.libraryAccountKey, viewerTag: "main:0", defaults: stremio.cache)
        _ = try XCTUnwrap(stremio.noteTitleWatched(clean, watched: true, for: "main", shared: shared))
        XCTAssertEqual(stremio.libraryLane.all?.first?.watched, true)
        XCTAssertNil(LibraryLane.readCached(account: stremio.libraryAccountKey, viewerTag: "main:0", defaults: stremio.cache))

        // With 18+ off, adding an adult-marked title never inserts it into Library memory or cache
        stremio.profilesLane.adultOn = false
        stremio.libraryLane.allVerified = true
        _ = try XCTUnwrap(stremio.noteTitleInList(adult, inList: true, for: "main"))
        XCTAssertFalse(stremio.libraryLane.all?.contains(where: { $0.id == adult.id }) == true)

        // Adding a clean title sets a non-zero `added` timestamp for Recently Added sorting
        let another = Title(id: "tt99999902", type: "movie", name: "The Long Orbit")
        _ = try XCTUnwrap(stremio.noteTitleInList(another, inList: true, for: "main"))
        let inserted = try XCTUnwrap(stremio.libraryLane.all?.first(where: { $0.id == another.id }))
        XCTAssertGreaterThan(inserted.added, 0)

        // Unhiding a title clears cached Library snapshot even when `libraryLane.all` is populated
        LibraryLane.saveCached([LibraryItem(clean)], account: stremio.libraryAccountKey, viewerTag: "main:0", defaults: stremio.cache)
        _ = try XCTUnwrap(stremio.noteTitleHidden(clean, hidden: false, for: "main", shared: shared))
        XCTAssertNil(LibraryLane.readCached(account: stremio.libraryAccountKey, viewerTag: "main:0", defaults: stremio.cache))
    }

    func testALibraryReadUnderWayIsNotTrustedAfterAChange() throws {
        let shared = VeraShared(SpyEngine())
        let stremio = makeStremio()
        let film = Title(id: "tt99999901", type: "movie", name: "Harbour Lights")
        stremio.libraryLane.all = [LibraryItem(film)]

        // Every change and every undo is counted: loadLibraryAll and searchLibrary ask again when the count moved
        var before = stremio.libraryLane.changes
        let watched = try XCTUnwrap(stremio.noteTitleWatched(film, watched: true, for: "main", shared: shared))
        XCTAssertGreaterThan(stremio.libraryLane.changes, before)
        before = stremio.libraryLane.changes
        watched.undo()
        XCTAssertGreaterThan(stremio.libraryLane.changes, before)

        // 18+ switched: a read that began under the old rule has the old number, so it can't put its titles back
        let load = stremio.libraryLane.loadSeq
        let search = stremio.libraryLane.searchSeq
        stremio.libraryLane.loading = true
        stremio.libraryLane.searchMatches = [LibraryItem(film)]
        _ = try XCTUnwrap(stremio.noteAdultContentChanged(false, for: "main", shared: shared))
        XCTAssertNil(stremio.libraryLane.all)
        XCTAssertNil(stremio.libraryLane.searchMatches)
        XCTAssertFalse(stremio.libraryLane.loading)
        XCTAssertGreaterThan(stremio.libraryLane.loadSeq, load)
        XCTAssertGreaterThan(stremio.libraryLane.searchSeq, search)
    }
}
