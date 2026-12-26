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

    /** Guard for `handOver(_:)`: rejects a handoff from another viewer, after sign-out, or mid-switch. */
    static func acceptHandoff(
        payloadViewer: String?,
        currentViewer: String?,
        switching: Bool
    ) -> Bool {
        !switching && normalize(payloadViewer) == normalize(currentViewer)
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
        let expected = Json.quote(normalize(viewerId) ?? "")
        return "if (((window.__dxbi && typeof window.__dxbi.veraViewer === \"function\" && window.__dxbi.veraViewer()) || \"\") === \(expected)) "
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
     * - `activePlaybackId == nil`: no native `Playback` is open (`.download`, `.otherApp`, or rejected handoff).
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

    /** Guard for `watchedElsewhere` / `playExternally`: only marks watched for the viewer who started playback. */
    static func mayMarkWatchedElsewhere(
        owner: Owner,
        currentViewer: String?,
        switching: Bool
    ) -> Bool {
        !owner.offline && !switching && normalize(owner.viewerId) == normalize(currentViewer)
    }
}
