import Foundation
import Observation
import UIKit

/** Active playback handle tracked by `PlayLane` so `forget()` tears down the live player on viewer switch or sign-out. */
@MainActor
protocol PlayLaneActive: AnyObject {
    func stopForViewerSwitch()
}

/** Playing's own state (LaneState, Stremio.swift) */
@MainActor
@Observable
final class PlayLane: LaneState {
    struct PendingRequest: Equatable {
        let seq: Int
        let viewerId: String?
        let target: Stremio.Target
    }

    @ObservationIgnored var requestSeq = 0
    @ObservationIgnored var pendingRequest: PendingRequest?
    @ObservationIgnored weak var activePlayback: (any PlayLaneActive)?

    @discardableResult
    func beginRequest(viewer: String?, target: Stremio.Target) -> Int {
        requestSeq += 1
        pendingRequest = PendingRequest(
            seq: requestSeq,
            viewerId: WatchProgress.normalize(viewer),
            target: target
        )
        return requestSeq
    }

    func clearPending(ifSeq seq: Int) {
        if pendingRequest?.seq == seq { pendingRequest = nil }
    }

    /** Consumes the pending destination only when `token > 0` matches the armed request and viewer. */
    func takeTarget(for viewer: String?, token: Int) -> Stremio.Target {
        guard let pending = pendingRequest,
              WatchProgress.matchesPendingRequest(
                  payloadToken: token,
                  payloadViewer: viewer,
                  pendingSeq: pending.seq,
                  pendingViewer: pending.viewerId
              ) else {
            return .player
        }
        pendingRequest = nil
        return pending.target
    }

    func track(_ playback: any PlayLaneActive) {
        activePlayback = playback
    }

    func untrack(_ playback: any PlayLaneActive) {
        if activePlayback === playback { activePlayback = nil }
    }

    func forget() {
        requestSeq += 1
        pendingRequest = nil
        let open = activePlayback
        activePlayback = nil
        open?.stopForViewerSwitch()
    }
}

/** Playing (lane 6): the page hands a stream over (dxbi-tv.js startHandoff), the player reports back */
extension Stremio {
    private func isCurrentPlayRequest(viewer requestViewer: String?, seq: Int) -> Bool {
        WatchProgress.mayStartPlay(
            requestViewer: requestViewer,
            currentViewer: viewer?.id,
            requestSeq: seq,
            currentSeq: playLane.requestSeq,
            switching: veraSwitchDepth > 0
        )
    }

    /** Plays one of [streams] (dx.bi keeps the next best ready in case it won't play) */
    func play(_ option: StreamOption, in target: Target = .player) {
        guard veraSwitchDepth == 0 else { return }
        let requestViewer = WatchProgress.normalize(viewer?.id)
        let wireViewer = WatchProgress.wireViewer(requestViewer)
        // (another app and Downloads only once the page has said the viewer isn't a kids profile)
        let allowOther = viewer?.kids == false
        let desired: Target = !allowOther && (target == .otherApp || target == .download)
            ? .player
            : (target == .player && allowOther && otherApp != nil ? .otherApp : target)
        let seq = playLane.beginRequest(viewer: requestViewer, target: desired)
        Task {
            let dxArgs: JSON = ["method": "phone.play", "args": [option.index], "viewer": wireViewer]
            // (P0-A: a denial or a failed check never plays; the listed link stands in only with 18+ on)
            let answer = await ask("dx", dxArgs)
            guard isCurrentPlayRequest(viewer: requestViewer, seq: seq) else {
                playLane.clearPending(ifSeq: seq)
                return
            }
            if let link = answer as? String {
                let started = (await ask("play", ["link": link, "viewer": wireViewer, "nextToken": seq]) as? Bool) == true
                if !started { playLane.clearPending(ifSeq: seq) }
                return
            }
            if let denied = answer as? JSON, let kind = denied.text("veraDenied") {
                playLane.clearPending(ifSeq: seq)
                return show(denied.text("message") ?? (kind == "deny" ? Self.adultDenied : Self.adultUnavailable))
            }
            guard await adultOn(for: requestViewer) else {
                playLane.clearPending(ifSeq: seq)
                guard isCurrentPlayRequest(viewer: requestViewer, seq: seq) else { return }
                return show(Self.adultUnavailable)
            }
            guard isCurrentPlayRequest(viewer: requestViewer, seq: seq) else {
                playLane.clearPending(ifSeq: seq)
                return
            }
            let started = (await ask("play", ["link": option.play, "viewer": wireViewer, "nextToken": seq]) as? Bool) == true
            if !started { playLane.clearPending(ifSeq: seq) }
        }
    }

    static let adultDenied = "That isn't available on this profile."
    static let adultUnavailable = "Couldn't check that title. Try again."
    static let adultVerify = "Connect once to verify this download"

    /** 18+ is on for the viewer on screen now (the page's own rules; unreadable means off) */
    func adultOn(for expectedViewer: String? = nil) async -> Bool {
        let targetViewer = WatchProgress.normalize(expectedViewer ?? viewer?.id)
        let args: JSON = ["method": "phone.veraRulesSnapshot", "args": [Any](), "viewer": WatchProgress.wireViewer(targetViewer)]
        guard let rules = await ask("dx", args) as? JSON else { return false }
        return WatchProgress.adultAllowed(
            requestViewer: targetViewer,
            currentViewer: viewer?.id,
            rulesViewer: rules.string("viewerId"),
            kids: viewer?.kids != false,
            kidsAge: rules.int("kidsAge"),
            adultContent: rules.bool("adultContent")
        )
    }

    /** Continue Watching: Stremio's own player link for where they left off */
    func play(link: String) {
        guard veraSwitchDepth == 0 else { return }
        let requestViewer = WatchProgress.normalize(viewer?.id)
        let wireViewer = WatchProgress.wireViewer(requestViewer)
        let desired: Target = viewer?.kids == false && otherApp != nil ? .otherApp : .player
        let seq = playLane.beginRequest(viewer: requestViewer, target: desired)
        Task {
            guard isCurrentPlayRequest(viewer: requestViewer, seq: seq) else {
                playLane.clearPending(ifSeq: seq)
                return
            }
            let started = (await ask("play", ["link": link, "viewer": wireViewer, "nextToken": seq]) as? Bool) == true
            if !started { playLane.clearPending(ifSeq: seq) }
        }
    }

    func handOver(_ json: String) {
        guard var payload = Json.decode(json) as? JSON else { return }
        // (only Downloads says a video is on the phone: play(download:))
        payload["offline"] = nil
        let token = payload.int("nextToken")
        // (PlaybackProgressSpec.lean: reject a handoff from another viewer, after sign-out, mid-switch, or from a stale request token)
        guard WatchProgress.acceptHandoff(
            payloadViewer: payload.text("viewer"),
            currentViewer: viewer?.id,
            switching: veraSwitchDepth > 0,
            payloadToken: token,
            pendingSeq: playLane.pendingRequest?.seq
        ) else {
            let staleOwner = WatchProgress.Owner(payload: payload, startingViewer: payload.text("viewer"))
            let cleanup = WatchProgress.jsRejectHandoff(payload: payload, owner: staleOwner)
            if !cleanup.isEmpty { page.js(cleanup) }
            return
        }
        // (a video still playing ends first: replaced, it would play on with nothing to stop it)
        playback?.finish(ended: false)
        // (a kids profile has neither another app nor Downloads: no buttons for them, and none here either; nor before
        // the page has said who's watching)
        let requestedTarget = playLane.takeTarget(for: viewer?.id, token: token)
        let target = viewer?.kids == false ? requestedTarget : .player
        page.js("window.__dxbiIos.active = \(Json.quote(json))")
        if target == .download {
            Downloads.shared.add(payload)
            // nothing plays: the page goes back to where it was
            closed(position: 0, duration: 0, ended: false, error: nil, payload: payload)
            return
        }
        if target == .otherApp {
            if let app = OtherApp.find(otherApp), let url = app.link(payload) {
                UIApplication.shared.open(url)
                watchedElsewhere(payload, owner: WatchProgress.Owner(payload: payload, startingViewer: viewer?.id))
                closed(position: 0, duration: 0, ended: false, error: nil, payload: payload)
                return
            }
            show("No external player found: install Infuse, VLC, Outplayer or SenPlayer. Playing it here.")
        }
        let playback = Playback(payload: payload, stremio: self)
        self.playback = playback
        // (from here, not from a screen watching for it: the screens under the player don't update
        // while it covers them, so it never closed)
        PlayerHost.show(playback, stremio: self)
    }

    /** Whether [candidate] is still the live playback owned by the viewer on screen. */
    func ownsActive(_ candidate: Playback) -> Bool {
        guard playback === candidate else { return false }
        if candidate.owner.offline { return veraSwitchDepth == 0 }
        return WatchProgress.mayEmitProgress(
            owner: candidate.owner,
            activePlaybackId: playback?.owner.playbackId,
            currentViewer: viewer?.id,
            switching: veraSwitchDepth > 0
        )
    }

    /**
     * Flushes active playback's position for the outgoing viewer.
     * Call BEFORE incrementing `veraSwitchDepth` (`switching == true` suppresses progress emission).
     */
    func flushPlaybackForSwitch() {
        playback?.flushProgress()
    }

    /** The player's external player button: carries on in another app */
    func playExternally(_ playback: Playback) {
        guard viewer?.kids == false else { return }
        if playback.payload.text("offline") != nil { return playback.show("Downloads play here only") }
        guard ownsActive(playback),
              WatchProgress.mayLaunchExternalPlayer(
                  owner: playback.owner,
                  activePlaybackId: self.playback?.owner.playbackId,
                  currentViewer: viewer?.id,
                  switching: veraSwitchDepth > 0
              ) else { return }
        guard let app = OtherApp.find(otherApp), let url = app.link(playback.payload) else {
            show("No external player found: install Infuse, VLC, Outplayer or SenPlayer.")
            return
        }
        watchedElsewhere(playback.payload, owner: playback.owner)
        playback.finish(ended: false)
        UIApplication.shared.open(url)
    }

    /**
     * Played in another app: it keeps no watch progress here, so the episode (or film) counts as
     * watched once it's opened there
     */
    private func watchedElsewhere(_ payload: JSON, owner: WatchProgress.Owner? = nil) {
        let who = owner ?? WatchProgress.Owner(payload: payload, startingViewer: viewer?.id)
        guard WatchProgress.mayMarkWatchedElsewhere(owner: who, currentViewer: viewer?.id, switching: veraSwitchDepth > 0),
              let video = payload.text("videoId") else { return }
        let args: JSON = ["id": video, "value": true, "upTo": false, "viewer": WatchProgress.wireViewer(who.viewerId)]
        let message: JSON = ["id": 0, "op": "videoWatched", "args": args]
        let viewerGuard = WatchProgress.jsViewerGuard(for: who.viewerId)
        page.js("\(viewerGuard)window.__dxbiEngine && window.__dxbiEngine.handle(\(Json.encode(message)))")
    }

    func progress(position: Double, duration: Double, paused: Bool, seek: Bool = false, owner: WatchProgress.Owner? = nil) {
        guard let expected = owner ?? playback?.owner,
              WatchProgress.mayEmitProgress(
                  owner: expected,
                  activePlaybackId: playback?.owner.playbackId,
                  currentViewer: viewer?.id,
                  switching: veraSwitchDepth > 0
              ) else { return }
        let playbackId = Json.quote(playback?.payload.string("playbackId") ?? "")
        let viewerGuard = WatchProgress.jsViewerGuard(for: expected.viewerId)
        page.js("\(viewerGuard)window.__dxbiTv && window.__dxbiTv.onProgress(\(Int(position * 1000)), \(Int(duration * 1000)), \(paused), \(playbackId), 0, \(seek))")
    }

    func partyTick(position: Double, duration: Double, paused: Bool, buffering: Bool, rate: Double, owner: WatchProgress.Owner? = nil) {
        guard let expected = owner ?? playback?.owner,
              WatchProgress.mayEmitProgress(
                  owner: expected,
                  activePlaybackId: playback?.owner.playbackId,
                  currentViewer: viewer?.id,
                  switching: veraSwitchDepth > 0
              ) else { return }
        let playbackId = Json.quote(playback?.payload.string("playbackId") ?? "")
        let viewerGuard = WatchProgress.jsViewerGuard(for: expected.viewerId)
        page.js("\(viewerGuard)window.__dxbiTv && window.__dxbiTv.onPartyTick(\(Int(position * 1000)), \(Int(duration * 1000)), \(paused), \(buffering), \(rate), \(playbackId))")
    }

    /** The player closed: the page records where it got to, and goes on to the next episode when asked */
    func closed(
        position: Double,
        duration: Double,
        ended: Bool,
        error: String?,
        next: Bool = false,
        payload: JSON? = nil,
        atZero: Bool = false,
        owner: WatchProgress.Owner? = nil
    ) {
        let active = payload ?? playback?.payload
        // a download: it keeps its own place (the page didn't hand it over, so there's nothing to tell it)
        if let id = active?.text("offline") {
            let isCurrentOffline = playback == nil || playback?.payload.text("offline") == id
            Downloads.shared.leftAt(id, ms: position * 1000, ended: ended)
            if let error, isCurrentOffline { show("That download couldn't be played: \(error)") }
            if isCurrentOffline {
                playback = nil
                PlayerHost.hide()
            }
            return
        }
        let closingOwner = owner
            ?? (payload == nil ? playback?.owner : nil)
            ?? active.map { WatchProgress.Owner(payload: $0, startingViewer: viewer?.id) }
            ?? WatchProgress.Owner(playbackId: "", viewerId: viewer?.id, offline: false)
        let plan = WatchProgress.planClose(
            owner: closingOwner,
            activePlaybackId: playback?.owner.playbackId,
            currentViewer: viewer?.id,
            switching: veraSwitchDepth > 0,
            timeMs: Int(position * 1000),
            durationMs: Int(duration * 1000),
            ended: ended,
            next: next,
            atZero: atZero,
            hasError: error != nil
        )
        if error != nil, plan.showErrorToast { page.js(WatchProgress.jsErrorLog(for: closingOwner.viewerId)) }
        if let pending = plan.pendingClose {
            var close: JSON = [
                "timeMs": pending.timeMs,
                "durationMs": pending.durationMs,
                "ended": pending.ended,
                "next": pending.next,
                "error": plan.sameViewer ? (error ?? NSNull()) : NSNull(),
                "hash": active?.string("hash") ?? "",
                "videoId": active?.string("videoId") ?? "",
                "playbackId": active?.string("playbackId") ?? "",
                "viewer": pending.viewerId ?? "",
            ]
            if let title = active?.text("veraTitle") { close["veraTitle"] = title }
            if plan.sameViewer {
                if atZero { close["veraAtZero"] = true }
            }
            let clearActive = plan.clearJsActive ? "window.__dxbiIos.active = ''; " : ""
            page.js("\(clearActive)window.__dxbiIos.pendingClose = \(Json.quote(Json.encode(close))); window.__dxbiTv && window.__dxbiTv.playerClosed && window.__dxbiTv.playerClosed()")
        } else if plan.clearJsActive {
            page.js("window.__dxbiIos.active = ''")
        }
        if plan.clearNativePlayback {
            playback = nil
            PlayerHost.hide()
        }
    }
}
