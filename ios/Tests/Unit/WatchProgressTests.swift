import JavaScriptCore
import XCTest
@testable import Dxbi

/**
 * Verifies viewer-scoped watch-progress rules (`WatchProgress`, `PlayLane`, `PlaybackProgressSpec.lean`),
 * including in-flight JS evaluation when the hidden page switches viewers before a queued save runs.
 */
final class WatchProgressTests: XCTestCase {

    // MARK: - Ownership capture

    func testOwnerPrefersPayloadViewerAndFallsBackToStartingViewer() {
        let fromPayload = WatchProgress.Owner(
            payload: ["playbackId": "p1", "viewer": "v1"],
            startingViewer: "v2"
        )
        XCTAssertEqual(fromPayload.playbackId, "p1")
        XCTAssertEqual(fromPayload.viewerId, "v1")
        XCTAssertFalse(fromPayload.offline)

        let fromFallback = WatchProgress.Owner(
            payload: ["playbackId": "p2", "viewer": ""],
            startingViewer: "v1"
        )
        XCTAssertEqual(fromFallback.viewerId, "v1")

        let offline = WatchProgress.Owner(
            payload: ["offline": "dl-1", "viewer": "v1"],
            startingViewer: "v1"
        )
        XCTAssertTrue(offline.offline)
        XCTAssertEqual(offline.playbackId, "")
    }

    // MARK: - Play start & adult fallback

    func testPlayStartRejectsViewerSwitchMidSwitchAndForgetEvenAfterSwitchBack() {
        XCTAssertTrue(WatchProgress.mayStartPlay(
            requestViewer: "v1", currentViewer: "v1", requestSeq: 3, currentSeq: 3, switching: false
        ))
        // Viewer switched to v2 before play dispatched
        XCTAssertFalse(WatchProgress.mayStartPlay(
            requestViewer: "v1", currentViewer: "v2", requestSeq: 3, currentSeq: 3, switching: false
        ))
        // Switch in flight
        XCTAssertFalse(WatchProgress.mayStartPlay(
            requestViewer: "v1", currentViewer: "v1", requestSeq: 3, currentSeq: 3, switching: true
        ))
        // Viewer switched v1 -> v2 -> v1 while PlayLane.forget() advanced requestSeq
        XCTAssertFalse(WatchProgress.mayStartPlay(
            requestViewer: "v1", currentViewer: "v1", requestSeq: 3, currentSeq: 4, switching: false
        ))
        // Guest (nil) vs empty string normalize identically
        XCTAssertTrue(WatchProgress.mayStartPlay(
            requestViewer: nil, currentViewer: "", requestSeq: 1, currentSeq: 1, switching: false
        ))
    }

    func testAdultAllowedStaysBoundToRequestingViewer() {
        XCTAssertTrue(WatchProgress.adultAllowed(
            requestViewer: "v1", currentViewer: "v1", rulesViewer: "v1",
            kids: false, kidsAge: 0, adultContent: true
        ))
        // Switched to adult viewer v2 while v1's play() was awaiting rules
        XCTAssertFalse(WatchProgress.adultAllowed(
            requestViewer: "v1", currentViewer: "v2", rulesViewer: "v2",
            kids: false, kidsAge: 0, adultContent: true
        ))
        // Rules snapshot returned another viewer
        XCTAssertFalse(WatchProgress.adultAllowed(
            requestViewer: "v1", currentViewer: "v1", rulesViewer: "v2",
            kids: false, kidsAge: 0, adultContent: true
        ))
        // Kids or missing viewer always denied
        XCTAssertFalse(WatchProgress.adultAllowed(
            requestViewer: "v1", currentViewer: "v1", rulesViewer: "v1",
            kids: true, kidsAge: 0, adultContent: true
        ))
        XCTAssertFalse(WatchProgress.adultAllowed(
            requestViewer: "v1", currentViewer: "v1", rulesViewer: "v1",
            kids: false, kidsAge: 10, adultContent: true
        ))
        XCTAssertFalse(WatchProgress.adultAllowed(
            requestViewer: nil, currentViewer: nil, rulesViewer: nil,
            kids: false, kidsAge: 0, adultContent: true
        ))
    }

    // MARK: - Handoff acceptance

    func testHandoffRejectsOtherViewerSignOutAndMidSwitch() {
        XCTAssertTrue(WatchProgress.acceptHandoff(payloadViewer: "v1", currentViewer: "v1", switching: false))
        XCTAssertTrue(WatchProgress.acceptHandoff(payloadViewer: nil, currentViewer: nil, switching: false))
        XCTAssertTrue(WatchProgress.acceptHandoff(payloadViewer: "", currentViewer: nil, switching: false))
        // Stale v1 handoff arriving after switch to v2
        XCTAssertFalse(WatchProgress.acceptHandoff(payloadViewer: "v1", currentViewer: "v2", switching: false))
        // Stale v1 handoff arriving after sign-out
        XCTAssertFalse(WatchProgress.acceptHandoff(payloadViewer: "v1", currentViewer: nil, switching: false))
        // Guest handoff arriving after signing into v1
        XCTAssertFalse(WatchProgress.acceptHandoff(payloadViewer: nil, currentViewer: "v1", switching: false))
        // Any handoff arriving mid-switch
        XCTAssertFalse(WatchProgress.acceptHandoff(payloadViewer: "v1", currentViewer: "v1", switching: true))
    }

    // MARK: - Progress emission & in-flight JS guard

    func testProgressEmitsOnlyForActiveOwnerAndCurrentViewer() {
        let ownerA = WatchProgress.Owner(playbackId: "pA", viewerId: "v1", offline: false)
        XCTAssertTrue(WatchProgress.mayEmitProgress(
            owner: ownerA, activePlaybackId: "pA", currentViewer: "v1", switching: false
        ))
        // Viewer changed to v2
        XCTAssertFalse(WatchProgress.mayEmitProgress(
            owner: ownerA, activePlaybackId: "pA", currentViewer: "v2", switching: false
        ))
        // Viewer switch in flight
        XCTAssertFalse(WatchProgress.mayEmitProgress(
            owner: ownerA, activePlaybackId: "pA", currentViewer: "v1", switching: true
        ))
        // Replaced by a newer playback pB (repro of mutable self.playback bug)
        XCTAssertFalse(WatchProgress.mayEmitProgress(
            owner: ownerA, activePlaybackId: "pB", currentViewer: "v1", switching: false
        ))
        // Offline downloads never emit page progress
        let offline = WatchProgress.Owner(playbackId: "pOff", viewerId: "v1", offline: true)
        XCTAssertFalse(WatchProgress.mayEmitProgress(
            owner: offline, activePlaybackId: "pOff", currentViewer: "v1", switching: false
        ))
        // Missing playbackId never emits page progress
        let empty = WatchProgress.Owner(playbackId: "", viewerId: "v1", offline: false)
        XCTAssertFalse(WatchProgress.mayEmitProgress(
            owner: empty, activePlaybackId: "", currentViewer: "v1", switching: false
        ))
    }

    func testJsViewerGuardDropsInFlightSaveWhenPageSwitchedViewer() throws {
        let context = try XCTUnwrap(JSContext())
        var jsException: String?
        context.exceptionHandler = { _, exc in jsException = exc?.toString() }

        context.evaluateScript("""
            var window = this;
            var currentViewer = "v1";
            var progressByViewer = { v1: [], v2: [] };
            window.__dxbi = { veraViewer: function () { return currentViewer; } };
            window.__dxbiTv = {
                onProgress: function (timeMs, durationMs, paused, playbackId, creditsAtSec, seek) {
                    (progressByViewer[currentViewer] = progressByViewer[currentViewer] || []).push({
                        timeMs: timeMs, durationMs: durationMs, paused: paused, playbackId: playbackId, seek: seek
                    });
                }
            };
        """)

        // Build the exact script Stremio.progress queues for viewer v1 while v1 is active
        let queuedScript = "\(WatchProgress.jsViewerGuard(for: "v1"))window.__dxbiTv && window.__dxbiTv.onProgress(600000, 3600000, false, \"p1\", 0, false)"

        // Case 1: script runs while page is still on v1 -> writes to v1 only
        context.evaluateScript(queuedScript)
        XCTAssertNil(jsException)
        XCTAssertEqual(context.evaluateScript("progressByViewer.v1.length")?.toInt32(), 1)
        XCTAssertEqual(context.evaluateScript("progressByViewer.v1[0].timeMs")?.toInt32(), 600_000)
        XCTAssertEqual(context.evaluateScript("progressByViewer.v2.length")?.toInt32(), 0)

        // Case 2: page switches to v2 BEFORE the queued WKWebView script executes -> dropped, never leaks to v2
        context.evaluateScript("currentViewer = 'v2';")
        context.evaluateScript(queuedScript)
        XCTAssertNil(jsException)
        XCTAssertEqual(context.evaluateScript("progressByViewer.v1.length")?.toInt32(), 1)
        XCTAssertEqual(context.evaluateScript("progressByViewer.v2.length")?.toInt32(), 0)
    }

    func testJsViewerGuardHandlesMissingBridgeEmptyViewerAndSpecialCharacters() throws {
        let context = try XCTUnwrap(JSContext())
        var jsException: String?
        context.exceptionHandler = { _, exc in jsException = exc?.toString() }

        context.evaluateScript("var window = this; var called = 0;")

        // Missing window.__dxbi must not throw and must not invoke for a named viewer
        context.evaluateScript("\(WatchProgress.jsViewerGuard(for: "v1"))(called += 1)")
        XCTAssertNil(jsException)
        XCTAssertEqual(context.evaluateScript("called")?.toInt32(), 0)

        // Missing window.__dxbi matches nil/empty guest viewer
        context.evaluateScript("\(WatchProgress.jsViewerGuard(for: nil))(called += 1)")
        XCTAssertNil(jsException)
        XCTAssertEqual(context.evaluateScript("called")?.toInt32(), 1)

        // Special characters in profile id are safely JSON-escaped
        let tricky = "v\"1\\'\n"
        context.evaluateScript("window.__dxbi = { veraViewer: function () { return \(Json.quote(tricky)); } };")
        context.evaluateScript("\(WatchProgress.jsViewerGuard(for: tricky))(called += 1)")
        XCTAssertNil(jsException)
        XCTAssertEqual(context.evaluateScript("called")?.toInt32(), 2)
    }

    // MARK: - Close planning & WebView restart recovery

    func testCloseAlwaysCarriesOwnerViewerAndRecoversOnlyForStarterAfterRestart() {
        let owner = WatchProgress.Owner(playbackId: "p1", viewerId: "v1", offline: false)
        let plan = WatchProgress.planClose(
            owner: owner,
            activePlaybackId: "p1",
            currentViewer: "v1",
            switching: false,
            timeMs: 900_000,
            durationMs: 3_600_000,
            ended: false,
            next: false,
            atZero: false,
            hasError: false
        )
        XCTAssertTrue(plan.clearNativePlayback)
        XCTAssertTrue(plan.clearJsActive)
        XCTAssertTrue(plan.sameViewer)
        XCTAssertFalse(plan.showErrorToast)
        XCTAssertEqual(
            plan.pendingClose,
            WatchProgress.ClosePayload(
                playbackId: "p1",
                viewerId: "v1",
                timeMs: 900_000,
                durationMs: 3_600_000,
                ended: false,
                next: false,
                atZero: false
            )
        )

        // Models dxbi-tv.js resumePlayback() -> closeHandoff() checking closing.viewer === veraViewerAt()
        func recovers(_ close: WatchProgress.ClosePayload?, on pageViewer: String) -> Bool {
            guard let close else { return false }
            return WatchProgress.normalize(close.viewerId) == WatchProgress.normalize(pageViewer) && close.timeMs > 0
        }

        // Counterexample of the previous bug: omitting "viewer" lost v1's own progress on WebView restart
        let legacyWithoutViewer = WatchProgress.ClosePayload(
            playbackId: "p1", viewerId: nil, timeMs: 900_000, durationMs: 3_600_000,
            ended: false, next: false, atZero: false
        )
        XCTAssertFalse(recovers(legacyWithoutViewer, on: "v1"))

        // Fixed close recovers for v1 and never for v2
        XCTAssertTrue(recovers(plan.pendingClose, on: "v1"))
        XCTAssertFalse(recovers(plan.pendingClose, on: "v2"))
    }

    func testCloseAfterSwitchSuppressesProgressNextAtZeroAndErrorToast() {
        let owner = WatchProgress.Owner(playbackId: "p1", viewerId: "v1", offline: false)
        let plan = WatchProgress.planClose(
            owner: owner,
            activePlaybackId: "p1",
            currentViewer: "v2",
            switching: false,
            timeMs: 900_000,
            durationMs: 3_600_000,
            ended: true,
            next: true,
            atZero: true,
            hasError: true
        )
        XCTAssertTrue(plan.clearNativePlayback)
        XCTAssertTrue(plan.clearJsActive)
        XCTAssertFalse(plan.sameViewer)
        XCTAssertFalse(plan.showErrorToast)
        XCTAssertEqual(
            plan.pendingClose,
            WatchProgress.ClosePayload(
                playbackId: "p1",
                viewerId: "v1",
                timeMs: 0,
                durationMs: 0,
                ended: false,
                next: false,
                atZero: false
            )
        )
    }

    func testStaleCloseSparesNewerPlayback() {
        let staleOwner = WatchProgress.Owner(playbackId: "pA", viewerId: "v1", offline: false)
        let plan = WatchProgress.planClose(
            owner: staleOwner,
            activePlaybackId: "pB",
            currentViewer: "v2",
            switching: false,
            timeMs: 120_000,
            durationMs: 3_600_000,
            ended: false,
            next: true,
            atZero: false,
            hasError: true
        )
        XCTAssertFalse(plan.clearNativePlayback)
        XCTAssertFalse(plan.clearJsActive)
        XCTAssertNil(plan.pendingClose)
        XCTAssertFalse(plan.showErrorToast)
    }

    func testHandoffCloseWithoutActivePlaybackStillClearsJsActive() {
        // Mirrors .download / .otherApp / rejected stale handoff closing straight from handOver()
        let owner = WatchProgress.Owner(playbackId: "pDL", viewerId: "v1", offline: false)
        let plan = WatchProgress.planClose(
            owner: owner,
            activePlaybackId: nil,
            currentViewer: "v1",
            switching: false,
            timeMs: 0,
            durationMs: 0,
            ended: false,
            next: false,
            atZero: false,
            hasError: false
        )
        XCTAssertFalse(plan.clearNativePlayback)
        XCTAssertTrue(plan.clearJsActive)
        XCTAssertEqual(plan.pendingClose?.viewerId, "v1")
        XCTAssertEqual(plan.pendingClose?.playbackId, "pDL")
    }

    // MARK: - External player watched mark

    func testWatchedElsewhereAllowedOnlyForStartingViewer() {
        let owner = WatchProgress.Owner(playbackId: "p1", viewerId: "v1", offline: false)
        XCTAssertTrue(WatchProgress.mayMarkWatchedElsewhere(owner: owner, currentViewer: "v1", switching: false))
        XCTAssertFalse(WatchProgress.mayMarkWatchedElsewhere(owner: owner, currentViewer: "v2", switching: false))
        XCTAssertFalse(WatchProgress.mayMarkWatchedElsewhere(owner: owner, currentViewer: "v1", switching: true))
        let offline = WatchProgress.Owner(playbackId: "", viewerId: "v1", offline: true)
        XCTAssertFalse(WatchProgress.mayMarkWatchedElsewhere(owner: offline, currentViewer: "v1", switching: false))
    }

    // MARK: - PlayLane lifecycle

    @MainActor
    func testPlayLaneLifecycleTracksInvalidatesAndResetsTargetOnForget() {
        let lane = PlayLane()
        let seq1 = lane.beginRequest(viewer: "v1", target: .download)
        XCTAssertEqual(seq1, 1)
        // Taking target for another viewer returns .player and clears pendingTarget
        XCTAssertEqual(lane.takeTarget(for: "v2"), .player)
        XCTAssertNil(lane.pendingTarget)

        let seq2 = lane.beginRequest(viewer: "v1", target: .otherApp)
        XCTAssertEqual(seq2, 2)
        XCTAssertEqual(lane.takeTarget(for: "v1"), .otherApp)
        // Consumed once: a later Play Next falls back to .player
        XCTAssertEqual(lane.takeTarget(for: "v1"), .player)

        // forget() advances requestSeq, clears pendingTarget, and notifies active playback teardown
        let seq3 = lane.beginRequest(viewer: "v1", target: .download)
        var forgotCount = 0
        lane.onForgetActive = { forgotCount += 1 }
        lane.forget()
        XCTAssertEqual(forgotCount, 1)
        XCTAssertGreaterThan(lane.requestSeq, seq3)
        XCTAssertNil(lane.pendingTarget)
        XCTAssertFalse(WatchProgress.mayStartPlay(
            requestViewer: "v1", currentViewer: "v1", requestSeq: seq3, currentSeq: lane.requestSeq, switching: false
        ))
    }
}
