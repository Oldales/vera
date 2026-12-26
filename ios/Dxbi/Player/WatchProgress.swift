import Foundation

/**
 * Pure watch-progress and viewer-ownership rules for the iOS player, matching
 * `vera/proofs/PlaybackProgressSpec.lean`.
 */
enum WatchProgress {
    /** Normalize an optional viewer/profile id: `""` counts as absent (`nil`). */
    static func normalize(_ viewerId: String?) -> String? {
        guard let viewerId, !viewerId.isEmpty else { return nil }
        return viewerId
    }

    /** Explicit wire value sent to `engine-rpc.js` (`viewer != null` is always enforced on the bridge). */
    static func wireViewer(_ viewerId: String?) -> String {
        normalize(viewerId) ?? ""
    }

    /** Immutable playback ownership captured once when a stream starts (never re-read from mutable `Stremio.viewer`). */
    struct Owner: Equatable {
        let playbackId: String
        let viewerId: String?
        let offline: Bool

        init(playbackId: String, viewerId: String?, offline: Bool) {
            self.playbackId = playbackId
            self.viewerId = WatchProgress.normalize(viewerId)
            self.offline = offline
        }

        init(payload: JSON, startingViewer: String?) {
            self.init(
                playbackId: payload.string("playbackId"),
                viewerId: WatchProgress.normalize(payload.text("viewer")) ?? WatchProgress.normalize(startingViewer),
                offline: payload.text("offline") != nil
            )
        }
    }

    /** Guard for `play(_ option:)` and `play(link:)`: checks sequence, viewer match, and no switch in flight. */
    static func mayStartPlay(
        requestViewer: String?,
        currentViewer: String?,
        requestSeq: Int,
        currentSeq: Int,
        switching: Bool
    ) -> Bool {
        !switching && requestSeq == currentSeq && normalize(requestViewer) == normalize(currentViewer)
    }

    /** Guard for `adultOn(for:)`: 18+ fallback stays bound to the requesting viewer, never a newly switched one. */
    static func adultAllowed(
        requestViewer: String?,
        currentViewer: String?,
        rulesViewer: String?,
        kids: Bool,
        kidsAge: Int,
        adultContent: Bool
    ) -> Bool {
        guard let req = normalize(requestViewer) else { return false }
        return !kids && kidsAge <= 0 && adultContent
            && normalize(currentViewer) == req
            && normalize(rulesViewer) == req
    }

    /**
     * Guard for `handOver(_:)`: rejects a handoff from another viewer, after sign-out, mid-switch, or
     * carrying a non-zero `nextToken` without an outstanding matching `pendingSeq` (rejecting superseded,
     * timed-out, failed, already-consumed, or forgotten play requests).
     * Autonomous handoffs (`payloadToken == 0`, e.g. Play Next or Quality switch) are accepted for the
     * matching viewer.
     */
    static func acceptHandoff(
        payloadViewer: String?,
        currentViewer: String?,
        switching: Bool,
        payloadToken: Int = 0,
        pendingSeq: Int? = nil
    ) -> Bool {
        !switching
            && normalize(payloadViewer) == normalize(currentViewer)
            && (payloadToken == 0 || pendingSeq == payloadToken)
    }

    /** True only when a non-zero `payloadToken` matches the armed request's sequence and viewer. */
    static func matchesPendingRequest(
        payloadToken: Int,
        payloadViewer: String?,
        pendingSeq: Int,
        pendingViewer: String?
    ) -> Bool {
        payloadToken > 0
            && payloadToken == pendingSeq
            && normalize(payloadViewer) == normalize(pendingViewer)
    }

    /**
     * JS cleanup for a handoff that Swift rejected in `handOver(_:)`: checks whether the bridge's live
     * `session.getActive()` (not stale `partyVideo`) still owns the rejected `playbackId` via
     * `tv.playbackMoved` / `tv.activeTarget`, sparing any newer request preparing on the same route;
     * when it does, parks on `#/dxbi` before calling `playerClosed()` so `closeHandoff` never pops
     * `history.back()` onto an earlier `#/player/...` entry, while preserving any different active
     * playback in `window.__dxbiIos.active` and any prior `pendingClose`.
     */
    static func jsRejectHandoff(payload: JSON, owner: Owner) -> String {
        guard !owner.offline, !owner.playbackId.isEmpty else { return "" }
        let hash = payload.string("hash")
        let close: JSON = [
            "timeMs": 0,
            "durationMs": 0,
            "ended": false,
            "next": false,
            "error": NSNull(),
            "hash": hash,
            "videoId": payload.string("videoId"),
            "playbackId": owner.playbackId,
            "viewer": owner.viewerId ?? "",
        ]
        let pid = Json.quote(owner.playbackId)
        let quotedHash = Json.quote(hash)
        let encoded = Json.quote(Json.encode(close))
        return "(function(){var ios=window.__dxbiIos,tv=window.__dxbiTv;if(!ios)return;var activeId=\"\";try{activeId=(ios.active&&JSON.parse(ios.active).playbackId)||\"\";}catch(_){}if(activeId===\(pid))ios.active=\"\";var owns=false;if(tv&&tv.playbackMoved&&tv.activeTarget){var prevT=tv.activeTarget();tv.playbackMoved(\(pid),\"__veraReject\");owns=tv.activeTarget()===\"__veraReject\";if(owns)tv.playbackMoved(\(pid),prevT);}if(!owns)return;if(\(quotedHash)&&location.hash===\(quotedHash))location.replace(\"#/dxbi\");var prev=ios.pendingClose,c=\(encoded);ios.pendingClose=c;if(tv&&tv.playerClosed)tv.playerClosed();if(ios.pendingClose===c)ios.pendingClose=prev||\"\";else if(prev&&!ios.pendingClose)ios.pendingClose=prev;})();"
    }

    /** Swift-side gate before queuing `onProgress` / `onPartyTick` to WKWebView. */
    static func mayEmitProgress(
        owner: Owner,
        activePlaybackId: String?,
        currentViewer: String?,
        switching: Bool
    ) -> Bool {
        !owner.offline
            && !switching
            && !owner.playbackId.isEmpty
            && activePlaybackId == owner.playbackId
            && normalize(owner.viewerId) == normalize(currentViewer)
    }

    /**
     * Page-side guard prefixed to queued `onProgress` / `onPartyTick` / `videoWatched` JS calls: drops an in-flight
     * save if the hidden page switched profiles before WKWebView evaluated the script.
     */
    static func jsViewerGuard(for viewerId: String?) -> String {
        let expected = Json.quote(wireViewer(viewerId))
        return "if (((window.__dxbi && typeof window.__dxbi.veraViewer === \"function\" && window.__dxbi.veraViewer()) || \"\") === \(expected)) "
    }

    /** Viewer-guarded error log call so a queued close error cannot be attributed to an incoming viewer. */
    static func jsErrorLog(for viewerId: String?) -> String {
        "\(jsViewerGuard(for: viewerId))window.veraLog && window.veraLog.add && window.veraLog.add('player', 'ios')"
    }

    struct ClosePayload: Equatable {
        let playbackId: String
        let viewerId: String?
        let timeMs: Int
        let durationMs: Int
        let ended: Bool
        let next: Bool
        let atZero: Bool
    }

    struct ClosePlan: Equatable {
        let clearNativePlayback: Bool
        let clearJsActive: Bool
        let sameViewer: Bool
        let pendingClose: ClosePayload?
        let showErrorToast: Bool
    }

    /**
     * Decides what `closed(...)` updates for `owner`:
     * - `activePlaybackId == nil`: no native `Playback` is open (`.download` or `.otherApp` closing straight from `handOver`).
     * - `activePlaybackId == owner.playbackId`: the currently open `Playback` is closing.
     * - `activePlaybackId == other`: a newer `Playback` has already replaced `owner` (spare it completely).
     * When closing after a viewer switch, progress/ended/next/atZero/error-toast are suppressed while
     * `pendingClose` still carries `owner.viewerId` so the hidden page cleans up its route safely.
     */
    static func planClose(
        owner: Owner,
        activePlaybackId: String?,
        currentViewer: String?,
        switching: Bool,
        timeMs: Int,
        durationMs: Int,
        ended: Bool,
        next: Bool,
        atZero: Bool,
        hasError: Bool
    ) -> ClosePlan {
        let isCurrent = !owner.playbackId.isEmpty && activePlaybackId == owner.playbackId
        let hasOtherActive = activePlaybackId != nil && activePlaybackId != owner.playbackId
        let sameViewer = !switching && normalize(owner.viewerId) == normalize(currentViewer)
        let viewer = normalize(owner.viewerId)
        let pendingClose: ClosePayload?
        if owner.offline || owner.playbackId.isEmpty || hasOtherActive {
            pendingClose = nil
        } else if sameViewer {
            pendingClose = ClosePayload(
                playbackId: owner.playbackId,
                viewerId: viewer,
                timeMs: max(0, timeMs),
                durationMs: max(0, durationMs),
                ended: ended,
                next: next,
                atZero: atZero
            )
        } else {
            pendingClose = ClosePayload(
                playbackId: owner.playbackId,
                viewerId: viewer,
                timeMs: 0,
                durationMs: 0,
                ended: false,
                next: false,
                atZero: false
            )
        }
        return ClosePlan(
            clearNativePlayback: isCurrent,
            clearJsActive: !hasOtherActive && !owner.offline && !owner.playbackId.isEmpty,
            sameViewer: sameViewer,
            pendingClose: pendingClose,
            showErrorToast: hasError && sameViewer && !hasOtherActive
        )
    }

    /** Guard for `playExternally(_:)`: requires `owner` to still be the active playback owned by the current viewer. */
    static func mayLaunchExternalPlayer(
        owner: Owner,
        activePlaybackId: String?,
        currentViewer: String?,
        switching: Bool
    ) -> Bool {
        !owner.offline
            && !switching
            && !owner.playbackId.isEmpty
            && activePlaybackId == owner.playbackId
            && normalize(owner.viewerId) == normalize(currentViewer)
    }

    /** Guard for `watchedElsewhere`: only marks watched for the viewer who started playback. */
    static func mayMarkWatchedElsewhere(
        owner: Owner,
        currentViewer: String?,
        switching: Bool
    ) -> Bool {
        !owner.offline && !switching && normalize(owner.viewerId) == normalize(currentViewer)
    }
}
