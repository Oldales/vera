import XCTest
@testable import Dxbi

/**
 * Unit tests for Downloads (lane 5, part 2):
 * - Account ownership isolation (see / play / pause / resume / retry / delete)
 * - Viewer-switch & Kids guards before/after every await
 * - Zero URLs or headers ever persisted by SavedDownload
 * - Backward compatibility with existing pre-update downloads (legacy item.json)
 * - Pause/resume/waiting/failed status rules, whole-season planning, grouping, auto-delete, and storage breakdown
 */
final class DownloadsTests: XCTestCase {
    private func freshDefaults() -> UserDefaults {
        let suite = "com.oldales.vera.downloads.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
        addTeardownBlock { defaults.removePersistentDomain(forName: suite) }
        return defaults
    }

    // MARK: - SavedDownload never keeps URLs, headers, or magnets

    func testSavedDownloadStripsAddressesHeadersAndMagnetsAndNormalizesFields() {
        let incoming: JSON = [
            "url": "https://secret-debrid.invalid/token123/The.Long.Orbit.2025.1080p.mkv",
            "headers": ["Authorization": "Bearer secret", "Cookie": "sid=abc"],
            "magnet": ["infoHash": "0123456789abcdef0123456789abcdef01234567"],
            "title": "The Long Orbit",
            "subtitle": "S2 E3 · The Night Shift",
            "type": "series",
            "metaId": "tt99999911",
            "videoId": "tt99999911:2:3",
            "season": 2,
            "number": 3,
            "quality": "1080p",
            "provider": "Fixture",
            "size": 1_800_000_000,
            "veraAdult": "clean",
            "subtitles": [
                ["file": "sub0.srt", "lang": "eng", "label": "English", "url": "https://sub.invalid/secret.srt", "headers": ["X-Key": "1"]],
                ["lang": "fra", "url": "https://sub.invalid/unsaved.srt"],
            ],
        ]

        XCTAssertTrue(SavedDownload.needsScrub(incoming))
        let kept = SavedDownload.kept(incoming)
        XCTAssertFalse(SavedDownload.needsScrub(kept))

        // No addresses, headers, or magnet links survive
        XCTAssertNil(kept["url"])
        XCTAssertNil(kept["headers"])
        XCTAssertNil(kept["magnet"])

        // Normalized keys + preserved metadata for Library, Downloads UI, and 18+/Kids checks
        XCTAssertEqual(kept.string("metaType"), "series")
        XCTAssertEqual(kept.string("veraTitle"), "tt99999911")
        XCTAssertEqual(kept.string("videoId"), "tt99999911:2:3")
        XCTAssertEqual(kept.int("season"), 2)
        XCTAssertEqual(kept.int("number"), 3)
        XCTAssertEqual(kept.string("quality"), "1080p")
        XCTAssertEqual(kept.string("provider"), "Fixture")
        XCTAssertEqual(kept.string("filename"), "The.Long.Orbit.2025.1080p.mkv")
        XCTAssertEqual(kept.string("veraAdult"), "clean")

        // Only locally saved subtitles survive, with their remote URLs and headers stripped
        let subs = kept.objects("subtitles")
        XCTAssertEqual(subs.count, 1)
        XCTAssertEqual(subs[0].string("file"), "sub0.srt")
        XCTAssertNil(subs[0]["url"])
        XCTAssertNil(subs[0]["headers"])

        // Serialized JSON has zero secret strings
        let encoded = Json.encode(kept)
        XCTAssertFalse(encoded.contains("secret-debrid"))
        XCTAssertFalse(encoded.contains("Bearer"))
        XCTAssertFalse(encoded.contains("sid=abc"))
        XCTAssertFalse(encoded.contains("sub.invalid"))
    }

    // MARK: - Existing pre-update downloads keep working

    func testExistingPreUpdateDownloadItemCompatibility() {
        // Simulates an item.json saved before this update (no watchedAt, no season/number/quality, no veraAdult, account nil)
        let legacyPayload: JSON = [
            "title": "Harbour Lights",
            "subtitle": "",
            "metaType": "movie",
            "veraTitle": "tt99999901",
            "videoId": "tt99999901",
            "filename": "Harbour.Lights.2024.1080p.mkv",
        ]
        let item = Downloads.Item(
            id: "legacy1",
            payload: SavedDownload.kept(legacyPayload),
            state: .done,
            written: 2_100_000_000,
            expected: 2_100_000_000,
            file: "video.mkv",
            account: nil
        )
        XCTAssertEqual(item.metaId, "tt99999901")
        XCTAssertEqual(item.metaType, "movie")
        XCTAssertEqual(item.adultClass, .legacy)
        XCTAssertFalse(item.watched)
        XCTAssertNil(item.season)
        XCTAssertEqual(item.usedBytes, 2_100_000_000)

        // Legacy adult reclassification preserves AdultSafetySpec rules
        XCTAssertEqual(Downloads.AdultClass.reclassify(.legacy, found: .clean), .clean)
        XCTAssertEqual(Downloads.AdultClass.reclassify(.legacy, found: .adult), .adult)
        XCTAssertEqual(Downloads.AdultClass.reclassify(.legacy, found: nil), .legacy)
        XCTAssertEqual(Downloads.AdultClass.reclassify(.clean, found: .adult), .clean)
        XCTAssertEqual(Downloads.AdultClass.reclassify(.adult, found: .clean), .adult)
    }

    // MARK: - Account ownership isolation & viewer-switch guards

    @MainActor
    func testAccountIsolationBlocksListingPlayingPausingResumingAndDeleting() {
        let downloads = Downloads.shared
        downloads.setAccount("acct-a")

        let itemA = Downloads.Item(
            id: "test-acct-a",
            payload: ["title": "Account A Film", "metaType": "movie", "veraTitle": "tt99999901", "videoId": "tt99999901"],
            state: .done,
            written: 1_500_000_000,
            expected: 1_500_000_000,
            file: "video.mkv",
            account: "acct-a"
        )
        let itemB = Downloads.Item(
            id: "test-acct-b",
            payload: ["title": "Account B Film", "metaType": "movie", "veraTitle": "tt99999902", "videoId": "tt99999902"],
            state: .paused,
            written: 500_000_000,
            expected: 1_000_000_000,
            file: nil,
            account: "acct-b"
        )

        XCTAssertTrue(downloads.owns(itemA))
        XCTAssertFalse(downloads.owns(itemB))
        XCTAssertNil(downloads.playback(itemB), "Other account's download must never produce a playback payload")

        downloads.setAccount("acct-b")
        XCTAssertFalse(downloads.owns(itemA))
        XCTAssertTrue(downloads.owns(itemB))
        XCTAssertNil(downloads.playback(itemA), "Previous account's download must never play after account switch")

        downloads.setAccount("")
        XCTAssertFalse(downloads.owns(itemA))
        XCTAssertFalse(downloads.owns(itemB))

        // Pause, resume, retry, setWatched, and remove on unowned items must be safe no-ops
        downloads.pause(itemA)
        downloads.resume(itemB)
        downloads.retry(itemB)
        downloads.setWatched(itemA, true)
        downloads.remove(itemA)
    }

    func testMayStartDownloadRejectsViewerSwitchKidsAndAccountChange() {
        XCTAssertTrue(DownloadRules.mayStartDownload(
            startingViewerId: "main", startingViewerTag: "main:0", startingAccount: "acct-1",
            currentViewerId: "main", currentViewerTag: "main:0", currentAccount: "acct-1",
            kidsNow: false
        ))
        // Switched to another viewer mid-season
        XCTAssertFalse(DownloadRules.mayStartDownload(
            startingViewerId: "main", startingViewerTag: "main:0", startingAccount: "acct-1",
            currentViewerId: "two", currentViewerTag: "two:0", currentAccount: "acct-1",
            kidsNow: false
        ))
        // Kids flag flipped on same viewer
        XCTAssertFalse(DownloadRules.mayStartDownload(
            startingViewerId: "main", startingViewerTag: "main:0", startingAccount: "acct-1",
            currentViewerId: "main", currentViewerTag: "main:1", currentAccount: "acct-1",
            kidsNow: true
        ))
        // Account changed
        XCTAssertFalse(DownloadRules.mayStartDownload(
            startingViewerId: "main", startingViewerTag: "main:0", startingAccount: "acct-1",
            currentViewerId: "main", currentViewerTag: "main:0", currentAccount: "acct-2",
            kidsNow: false
        ))
    }

    // MARK: - Whole season planning, status wording, grouping, storage & auto-delete

    func testWholeSeasonPlanningSkipsAlreadyDownloadedAndActiveButRetriesFailed() {
        let existing: [Downloads.Item] = [
            Downloads.Item(id: "e1", payload: ["veraTitle": "tt99999911", "videoId": "tt99999911:1:1"], state: .done),
            Downloads.Item(id: "e2", payload: ["veraTitle": "tt99999911", "videoId": "tt99999911:1:2"], state: .downloading),
            Downloads.Item(id: "e3", payload: ["veraTitle": "tt99999911", "videoId": "tt99999911:1:3"], state: .paused),
            Downloads.Item(id: "e4", payload: ["veraTitle": "tt99999911", "videoId": "tt99999911:1:4"], state: .waiting),
            Downloads.Item(id: "e5", payload: ["veraTitle": "tt99999911", "videoId": "tt99999911:1:5"], state: .failed),
        ]
        let season = (1...6).map { "tt99999911:1:\($0)" }
        let pending = DownloadRules.pendingVideoIds(metaId: "tt99999911", videoIds: season, existing: existing)
        XCTAssertEqual(pending, ["tt99999911:1:5", "tt99999911:1:6"])

        XCTAssertEqual(DownloadRules.batchMessage(added: 1, total: 1, firstProblem: nil), "Downloading. See Library → Downloads.")
        XCTAssertEqual(DownloadRules.batchMessage(added: 6, total: 6, firstProblem: nil), "Downloading 6 episodes")
        XCTAssertEqual(DownloadRules.batchMessage(added: 4, total: 6, firstProblem: "No stream"), "Downloading 4 of 6. 2 had no ready stream.")
        XCTAssertEqual(DownloadRules.batchMessage(added: 0, total: 2, firstProblem: "No ready streams"), "No ready streams")
    }

    func testStatusTextCoversAllStates() {
        let doneWatched = Downloads.Item(id: "1", payload: [:], state: .done, written: 1_500_000_000, expected: 1_500_000_000, watchedAt: 1000)
        XCTAssertEqual(DownloadRules.statusText(for: doneWatched, waitingForNetwork: false, wifiOnly: false), "1.5 GB · Watched")

        let active = Downloads.Item(id: "2", payload: [:], state: .downloading, written: 500_000_000, expected: 1_000_000_000)
        XCTAssertEqual(DownloadRules.statusText(for: active, waitingForNetwork: false, wifiOnly: false), "Downloading 50% of 1.0 GB")

        let paused = Downloads.Item(id: "3", payload: [:], state: .paused, written: 420_000_000, expected: 1_000_000_000)
        XCTAssertEqual(DownloadRules.statusText(for: paused, waitingForNetwork: false, wifiOnly: false), "Paused · 42%")

        let waitingWifi = Downloads.Item(id: "4", payload: [:], state: .waiting, written: 200_000_000, expected: 1_000_000_000)
        XCTAssertEqual(DownloadRules.statusText(for: waitingWifi, waitingForNetwork: true, wifiOnly: true), "Waiting for Wi-Fi · 20%")
        XCTAssertEqual(DownloadRules.statusText(for: waitingWifi, waitingForNetwork: true, wifiOnly: false), "Waiting for a connection · 20%")
        XCTAssertEqual(DownloadRules.statusText(for: waitingWifi, waitingForNetwork: false, wifiOnly: false), "Waiting · 20%")

        let failed = Downloads.Item(id: "5", payload: [:], state: .failed)
        XCTAssertTrue(DownloadRules.statusText(for: failed, waitingForNetwork: false, wifiOnly: false).contains("Try again"))
    }

    func testGroupingOrderingStorageBreakdownAndAutoDelete() {
        let ep2 = Downloads.Item(
            id: "s1e2",
            payload: ["title": "North Station", "subtitle": "S1 E2 · Signal", "metaType": "series", "veraTitle": "tt99999911", "season": 1, "number": 2],
            state: .done, written: 800_000_000, expected: 800_000_000, watchedAt: 1_000
        )
        let ep1 = Downloads.Item(
            id: "s1e1",
            payload: ["title": "North Station", "subtitle": "S1 E1 · Arrival", "metaType": "series", "veraTitle": "tt99999911", "season": 1, "number": 1],
            state: .done, written: 700_000_000, expected: 700_000_000, watchedAt: 80_000_000
        )
        let film = Downloads.Item(
            id: "film1",
            payload: ["title": "Harbour Lights", "metaType": "movie", "veraTitle": "tt99999901"],
            state: .done, written: 2_500_000_000, expected: 2_500_000_000
        )

        let groups = DownloadGroup.groups(from: [ep2, film, ep1])
        XCTAssertEqual(groups.count, 2)
        XCTAssertEqual(groups[0].items.map(\.id), ["s1e1", "s1e2"], "Series episodes sorted by (season, number)")

        let summary = DownloadStorageSummary.build(items: [ep2, film, ep1], freeBytes: 20_000_000_000, totalCapacityBytes: 128_000_000_000)
        XCTAssertEqual(summary.usedBytes, 4_000_000_000)
        XCTAssertEqual(summary.watchedCount, 2)
        XCTAssertEqual(summary.watchedBytes, 1_500_000_000)
        XCTAssertEqual(summary.entries.map(\.title), ["Harbour Lights", "North Station"], "Storage view sorted largest first")

        // Auto-delete rules
        let oneDayMs: Int64 = 24 * 3600 * 1000
        XCTAssertTrue(DownloadRules.autoDeleteIds(items: [ep1, ep2, film], mode: "off", nowMs: oneDayMs + 2000).isEmpty)
        XCTAssertEqual(DownloadRules.autoDeleteIds(items: [ep1, ep2, film], mode: "finished", nowMs: oneDayMs + 2000), ["s1e1", "s1e2"])
        XCTAssertEqual(DownloadRules.autoDeleteIds(items: [ep1, ep2, film], mode: "day", nowMs: oneDayMs + 2000), ["s1e2"])
    }

    func testDownloadSettingsPersistenceRoundTrip() {
        let defaults = freshDefaults()
        let saved = DownloadSettings(quality: "1080", autoDelete: "day", wifiOnly: true)
        saved.save(defaults: defaults)
        XCTAssertEqual(DownloadSettings.load(defaults: defaults), saved)
    }

    func testDownloadKeyMatchesAcrossStreamPickerAndPluginDownload() {
        let fromPicker: JSON = [
            "hash": "abc123def456",
            "veraTitle": "tt99999911",
            "videoId": "tt99999911:1:3",
        ]
        let fromPlugin: JSON = [
            "metaId": "tt99999911",
            "videoId": "tt99999911:1:3",
        ]
        XCTAssertEqual(Downloads.keyPart(for: fromPicker), Downloads.keyPart(for: fromPlugin))
        XCTAssertEqual(Downloads.keyPart(for: fromPicker), "tt99999911|tt99999911:1:3")

        // Falls back to hash when metaId/veraTitle is absent
        let hashOnly: JSON = ["hash": "deadbeef", "videoId": "v1"]
        XCTAssertEqual(Downloads.keyPart(for: hashOnly), "deadbeef|v1")
    }

    @MainActor
    func testReplacingPendingAllowsPausedAndWaitingRedownloadAndDeduplicatesInFlight() {
        // Regular add only replaces .failed
        XCTAssertTrue(Downloads.canReplaceExisting(state: .failed, replacingPending: false))
        XCTAssertFalse(Downloads.canReplaceExisting(state: .paused, replacingPending: false))
        XCTAssertFalse(Downloads.canReplaceExisting(state: .waiting, replacingPending: false))
        XCTAssertFalse(Downloads.canReplaceExisting(state: .downloading, replacingPending: false))
        XCTAssertFalse(Downloads.canReplaceExisting(state: .done, replacingPending: false))

        // Post-restart redownload replaces .paused, .waiting, and .failed, never .downloading or .done
        XCTAssertTrue(Downloads.canReplaceExisting(state: .failed, replacingPending: true))
        XCTAssertTrue(Downloads.canReplaceExisting(state: .paused, replacingPending: true))
        XCTAssertTrue(Downloads.canReplaceExisting(state: .waiting, replacingPending: true))
        XCTAssertFalse(Downloads.canReplaceExisting(state: .downloading, replacingPending: true))
        XCTAssertFalse(Downloads.canReplaceExisting(state: .done, replacingPending: true))

        // In-flight redownload guard prevents duplicate pumpQueue launches for the same id
        let downloads = Downloads.shared
        let id = "redl-test-\(UUID().uuidString)"
        XCTAssertTrue(downloads.beginRedownload(id))
        XCTAssertTrue(downloads.isRedownloading(id))
        XCTAssertFalse(downloads.beginRedownload(id), "Second concurrent redownload for same id must be skipped")
        downloads.endRedownload(id)
        XCTAssertFalse(downloads.isRedownloading(id))
        XCTAssertTrue(downloads.beginRedownload(id))
        downloads.endRedownload(id)
    }

    @MainActor
    func testPlaybackFromStartResetsStartMsWithoutErasingSavedPosition() throws {
        let downloads = Downloads.shared
        downloads.setAccount("acct-from-start")
        let id = "dl-from-start-\(UUID().uuidString)"
        let key = "download.at.\(id)"
        UserDefaults.standard.set(420_000.0, forKey: key)
        addTeardownBlock { UserDefaults.standard.removeObject(forKey: key) }

        let item = Downloads.Item(
            id: id,
            payload: ["title": "North Station", "metaType": "series", "veraTitle": "tt99999911", "videoId": "tt99999911:1:1"],
            state: .done,
            written: 1_000_000,
            expected: 1_000_000,
            file: "video.mkv",
            account: "acct-from-start"
        )

        let resumed = try XCTUnwrap(downloads.playback(item))
        XCTAssertEqual(resumed.double("startMs"), 420_000.0, accuracy: 0.1)

        let restarted = try XCTUnwrap(downloads.playback(item, fromStart: true))
        XCTAssertEqual(restarted.double("startMs"), 0.0, accuracy: 0.1)
        XCTAssertEqual(UserDefaults.standard.double(forKey: key), 420_000.0, accuracy: 0.1)
    }

    @MainActor
    func testDeletedDownloadCannotBeRecreatedByStaleRedownload() {
        let downloads = Downloads.shared
        downloads.setAccount("acct-delete-race")
        let missingId = "dl-deleted-\(UUID().uuidString)"
        XCTAssertFalse(downloads.hasLive(missingId))

        let payload: JSON = [
            "url": "https://cdn.example/video.mkv",
            "title": "Ghost Film",
            "metaType": "movie",
            "veraTitle": "tt99999998",
            "videoId": "tt99999998",
        ]
        let recreated = downloads.add(payload, quiet: true, replacingPending: true, requireExistingId: missingId)
        XCTAssertFalse(recreated, "A stale redownload must never recreate a deleted download row")
        XCTAssertFalse(downloads.hasLive(missingId))
    }

    @MainActor
    func testLaunchCommitGuardRejectsSameAccountViewerSwitchOrKidsTransition() {
        let downloads = Downloads.shared
        let genBefore = downloads.viewerGen
        XCTAssertTrue(Downloads.canCommitLaunch(
            ownerAccount: "acct-1", currentAccount: "acct-1",
            ownerViewerGen: genBefore, currentViewerGen: genBefore,
            kidsNow: false, itemStillLive: true
        ))

        downloads.onViewerChanged(kids: true)
        XCTAssertGreaterThan(downloads.viewerGen, genBefore)
        XCTAssertFalse(Downloads.canCommitLaunch(
            ownerAccount: "acct-1", currentAccount: "acct-1",
            ownerViewerGen: genBefore, currentViewerGen: downloads.viewerGen,
            kidsNow: false, itemStillLive: true
        ), "Same-account viewer switch must invalidate in-flight download launch")
        XCTAssertFalse(Downloads.canCommitLaunch(
            ownerAccount: "acct-1", currentAccount: "acct-1",
            ownerViewerGen: downloads.viewerGen, currentViewerGen: downloads.viewerGen,
            kidsNow: true, itemStillLive: true
        ), "Switching to a Kids profile must block download launch")
        XCTAssertFalse(Downloads.canCommitLaunch(
            ownerAccount: "acct-1", currentAccount: "acct-1",
            ownerViewerGen: downloads.viewerGen, currentViewerGen: downloads.viewerGen,
            kidsNow: false, itemStillLive: false
        ), "Deleted row must block download launch")
    }

    @MainActor
    func testChooseSourceMyselfPreservesCallbackThroughAskFlow() {
        let lane = LibraryLane()
        var pickedVideoId: String?
        let ask = DownloadAsk(type: "movie", metaId: "tt99999901", videoIds: ["tt99999901"], title: "Harbour Lights", detail: "Film")
        lane.downloadOnChoose = { pickedVideoId = $0 }
        lane.downloadAsk = ask

        let choose = lane.takeDownloadChoose()
        if let first = ask.videoIds.first { choose?(first) }

        XCTAssertEqual(pickedVideoId, "tt99999901")
        XCTAssertNil(lane.downloadAsk)
        XCTAssertNil(lane.downloadOnChoose)

        // Viewer switch (`forget()`) clears any pending choose callback so it can never fire for another viewer
        lane.downloadOnChoose = { pickedVideoId = $0 }
        lane.downloadAsk = ask
        lane.forget()
        XCTAssertNil(lane.downloadOnChoose)
        XCTAssertNil(lane.downloadAsk)
    }
}
