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

    struct Transition: Equatable {
        let token: Int
        let kind: StreamRetry.TransitionKind
        let label: String
        let viewerId: String?
    }

    var transition: Transition?
    /** The video that's open ends because another takes its place: the player's screen stays for that one */
    @ObservationIgnored var replacing = false

    @ObservationIgnored var requestSeq = 0
    @ObservationIgnored var pendingRequest: PendingRequest?
    @ObservationIgnored weak var activePlayback: (any PlayLaneActive)?
    @ObservationIgnored var transitionTask: Task<Void, Never>?
    @ObservationIgnored var onCancelTransition: ((Int) -> Void)?

    /**
     * [carrying]: the cover this request belongs to (an episode picked in the player, whose stream was found): the
     * cover stays up and goes on under the request's number (StreamRetrySpec.beginRequest). Any other request drops it
     */
    @discardableResult
    func beginRequest(viewer: String?, target: Stremio.Target, carrying cover: Int? = nil) -> Int {
        if let cover, let mine = transition, mine.token == cover {
            requestSeq += 1
            transition = Transition(token: requestSeq, kind: mine.kind, label: mine.label, viewerId: mine.viewerId)
            pendingRequest = PendingRequest(seq: requestSeq, viewerId: WatchProgress.normalize(viewer), target: target)
            return requestSeq
        }
        if let activeTransition = clearTransition() {
            activeTransition.cancel?(activeTransition.token)
            if StreamRetry.shouldHideHost(hasPlayback: activePlayback != nil, hasTransition: false) {
                PlayerHost.hide()
            }
        }
        requestSeq += 1
        pendingRequest = PendingRequest(
            seq: requestSeq,
            viewerId: WatchProgress.normalize(viewer),
            target: target
        )
        return requestSeq
    }

    /** Allocates a monotonic token from the shared request sequence and holds a seamless transition cover. */
    @discardableResult
    func beginTransition(
        kind: StreamRetry.TransitionKind,
        label: String,
        viewer: String?,
        onCancel: ((Int) -> Void)? = nil
    ) -> Int {
        transitionTask?.cancel()
        transitionTask = nil
        let normalizedViewer = WatchProgress.normalize(viewer)
        requestSeq += 1
        pendingRequest = PendingRequest(
            seq: requestSeq,
            viewerId: normalizedViewer,
            target: .player
        )
        transition = Transition(
            token: requestSeq,
            kind: kind,
            label: label,
            viewerId: normalizedViewer
        )
        onCancelTransition = onCancel
        return requestSeq
    }

    @discardableResult
    func clearTransition(ifToken token: Int? = nil) -> (token: Int, cancel: ((Int) -> Void)?)? {
        guard let current = transition, token == nil || current.token == token else { return nil }
        let cancel = onCancelTransition
        transitionTask?.cancel()
        transitionTask = nil
        transition = nil
        onCancelTransition = nil
        return (current.token, cancel)
    }

    /** The cover was cancelled: the request behind it (`carrying`) may still be asking, and must not start any more */
    func stopRequest(_ token: Int) {
        if requestSeq == token { requestSeq += 1 }
        clearPending(ifSeq: token)
    }

    func clearPending(ifSeq seq: Int) {
        if pendingRequest?.seq == seq { pendingRequest = nil }
    }

    /**
     * Calls off an in-flight Play request started with `seq` (StreamRetrySpec.cancelPendingRequest):
     * raises `requestSeq` and clears `pendingRequest` only when `seq > 0` matches the current pending
     * non-transition request, never touching an active video or transition cover.
     */
    @discardableResult
    func cancelPendingRequest(_ seq: Int) -> PendingRequest? {
        guard seq > 0,
              transition?.token != seq,
              let pending = pendingRequest,
              pending.seq == seq else {
            return nil
        }
        requestSeq += 1
        pendingRequest = nil
        return pending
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
        let abandoned = clearTransition()
        requestSeq += 1
        pendingRequest = nil
        let open = activePlayback
        activePlayback = nil
        open?.stopForViewerSwitch()
        if let abandoned {
            abandoned.cancel?(abandoned.token)
            if open == nil { PlayerHost.hide() }
        }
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

    private func destinationName(for target: Target) -> String {
        switch target {
        case .download: return "Download"
        case .otherApp: return "External"
        case .player: return "Player"
        }
    }

    /** Nothing will play for this request: its cover goes too, and the player's screen when nothing is left on it */
    private func notStarted(_ seq: Int) {
        playLane.clearPending(ifSeq: seq)
        _ = playLane.clearTransition(ifToken: seq)
        if StreamRetry.shouldHideHost(hasPlayback: playback != nil, hasTransition: playLane.transition != nil) {
            PlayerHost.hide()
        }
    }

    private func notifyCalledOff(link: String?, token: Int, wireViewer: String) {
        guard token > 0 else { return }
        let args: JSON = [
            "method": "phone.veraCalledOff",
            "args": [link ?? NSNull(), token] as [Any],
            "viewer": wireViewer,
        ]
        Task { _ = await ask("dx", args) }
    }

    /** Plays one of [streams] (dx.bi keeps the next best ready in case it won't play). Returns the request token (0 if ignored). */
    @discardableResult
    func play(_ option: StreamOption, in target: Target = .player, manual: Bool = false, fromStart: Bool = false, carrying cover: Int? = nil) -> Int {
        guard veraSwitchDepth == 0 else { return 0 }
        let requestViewer = WatchProgress.normalize(viewer?.id)
        let wireViewer = WatchProgress.wireViewer(requestViewer)
        // (another app and Downloads only once the page has said the viewer isn't a kids profile)
        let allowOther = viewer?.kids == false
        let desired: Target = !allowOther && (target == .otherApp || target == .download)
            ? .player
            : (target == .player && allowOther && otherApp != nil ? .otherApp : target)
        let destination = destinationName(for: desired)
        let seq = playLane.beginRequest(viewer: requestViewer, target: desired, carrying: cover)
        if playLane.transition?.token == seq { watchTransition(token: seq, kind: .nextEpisode) }
        let want: JSON = [
            "play": option.play,
            "addon": option.addon,
            "filename": option.filename,
        ]
        Task {
            let dxArgs: JSON = [
                "method": "phone.play",
                "args": [option.index, manual, want, seq, false, destination] as [Any],
                "viewer": wireViewer,
            ]
            // (P0-A: a denial or a failed check never plays; the listed link stands in only on a plain missing answer with 18+ on)
            let rawAnswer = await ask("dx", dxArgs)
            let parsed = PlayAnswer.read(rawAnswer, playerLinksOnly: true)
            guard isCurrentPlayRequest(viewer: requestViewer, seq: seq) else {
                playLane.clearPending(ifSeq: seq)
                let linkForCancel: String?
                if case .link(let l) = parsed { linkForCancel = l } else { linkForCancel = option.play }
                notifyCalledOff(link: linkForCancel, token: seq, wireViewer: wireViewer)
                return
            }
            let isAdult: Bool
            if parsed == .missing {
                isAdult = await adultOn(for: requestViewer)
                guard isCurrentPlayRequest(viewer: requestViewer, seq: seq) else {
                    playLane.clearPending(ifSeq: seq)
                    notifyCalledOff(link: option.play, token: seq, wireViewer: wireViewer)
                    return
                }
            } else {
                isAdult = false
            }
            guard let candidateLink = PlayAnswer.nativeLink(adultOn: isAdult, optionPlay: option.play, answer: parsed),
                  candidateLink.hasPrefix("#/player/") else {
                notStarted(seq)
                show(PlayAnswer.messageOf(parsed))
                return
            }
            // (StreamRetrySpec.resolveLaunchLink: validate the selected link unconditionally at the launch boundary via
            //  window.__dxbi.veraLinkVerdict so any 18+ toggle sequence before/during probing cannot launch a denied title)
            let rawVerdict = await ask("dx", [
                "method": "veraLinkVerdict",
                "args": [candidateLink],
                "viewer": wireViewer,
            ])
            guard isCurrentPlayRequest(viewer: requestViewer, seq: seq) else {
                playLane.clearPending(ifSeq: seq)
                notifyCalledOff(link: candidateLink, token: seq, wireViewer: wireViewer)
                return
            }
            let launchAnswer = PlayAnswer.readLinkVerdict(rawVerdict, link: candidateLink)
            let launchAdult: Bool
            if launchAnswer == .missing {
                launchAdult = await adultOn(for: requestViewer)
                guard isCurrentPlayRequest(viewer: requestViewer, seq: seq) else {
                    playLane.clearPending(ifSeq: seq)
                    notifyCalledOff(link: candidateLink, token: seq, wireViewer: wireViewer)
                    return
                }
            } else {
                launchAdult = false
            }
            guard let link = PlayAnswer.nativeLink(adultOn: launchAdult, optionPlay: candidateLink, answer: launchAnswer),
                  link.hasPrefix("#/player/") else {
                _ = await ask("dx", [
                    "method": "phone.veraCalledOff",
                    "args": [candidateLink, seq] as [Any],
                    "viewer": wireViewer,
                ])
                guard isCurrentPlayRequest(viewer: requestViewer, seq: seq) else {
                    playLane.clearPending(ifSeq: seq)
                    return
                }
                notStarted(seq)
                show(PlayAnswer.messageOf(launchAnswer))
                return
            }
            let launch = PlayAnswer.launch(await ask("play", [
                "link": link,
                "fromStart": fromStart,
                "viewer": wireViewer,
                "nextToken": seq,
                "target": destination,
                "manual": manual,
            ]))
            switch launch {
            case .started:
                // (the page has it now: its own time to answer)
                if playLane.transition?.token == seq { watchTransition(token: seq, kind: .nextEpisode) }
            case .refused(let message):
                notStarted(seq)
                notifyCalledOff(link: link, token: seq, wireViewer: wireViewer)
                if isCurrentPlayRequest(viewer: requestViewer, seq: seq) {
                    show(message)
                }
            case .notStarted:
                #if DEBUG && targetEnvironment(simulator)
                if VeraFixture.current != nil,
                   isCurrentPlayRequest(viewer: requestViewer, seq: seq) {
                    if let playerSpec = await ask("dx", [
                        "method": "phone.veraFixturePlayer",
                        "args": [Any](),
                        "viewer": wireViewer,
                    ]) as? JSON,
                       isCurrentPlayRequest(viewer: requestViewer, seq: seq) {
                        var fixturePayload = playerSpec
                        fixturePayload["_veraFixture"] = true
                        fixturePayload["viewer"] = wireViewer
                        if fixturePayload.text("playbackId") == nil { fixturePayload["playbackId"] = "fixture-playback" }
                        _ = playLane.takeTarget(for: viewer?.id, token: seq)
                        let fixturePlayback = Playback(payload: fixturePayload, stremio: self)
                        self.playback = fixturePlayback
                        PlayerHost.show(fixturePlayback, stremio: self, portrait: fixturePayload.bool("_veraPortrait"))
                        return
                    }
                    if let retrySpec = await ask("dx", [
                        "method": "phone.veraFixtureRetry",
                        "args": [Any](),
                        "viewer": wireViewer,
                    ]) as? JSON,
                       isCurrentPlayRequest(viewer: requestViewer, seq: seq) {
                        let label = retrySpec.text("label") ?? "Trying another stream…"
                        _ = playLane.beginTransition(kind: .retry, label: label, viewer: requestViewer)
                        PlayerHost.showTransition(stremio: self)
                        return
                    }
                }
                #endif
                notStarted(seq)
                notifyCalledOff(link: link, token: seq, wireViewer: wireViewer)
            }
        }
        return seq
    }

    /**
     * Calls off a pending Play started with `request` (e.g. leaving a title page while Play is still
     * probing for its stream). Raises `requestSeq`, clears `pendingRequest`, notifies the page
     * (`phone.veraCalledOff` with that token and the same viewer plus `tv.cancelNext`), shows no message,
     * and never touches an active video, a transition cover, or a newer Play request.
     */
    func cancelPendingPlay(_ request: Int) {
        guard let cancelled = playLane.cancelPendingRequest(request) else { return }
        notifyCalledOff(link: nil, token: request, wireViewer: WatchProgress.wireViewer(cancelled.viewerId))
        page.js("window.__dxbiTv && window.__dxbiTv.cancelNext && window.__dxbiTv.cancelNext(\(request))")
    }

    static let adultDenied = PlayAnswer.deniedMessage
    static let adultUnavailable = PlayAnswer.unavailableMessage
    static let adultVerify = PlayAnswer.verifyMessage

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

    /** Continue Watching: Stremio's own player link for where they left off, checked under `veraAdultVerdict`. Returns the request token (0 if ignored). */
    @discardableResult
    func play(link: String) -> Int {
        guard veraSwitchDepth == 0 else { return 0 }
        guard link.hasPrefix("#/player/") else {
            show(PlayAnswer.unavailableMessage)
            return 0
        }
        let requestViewer = WatchProgress.normalize(viewer?.id)
        let wireViewer = WatchProgress.wireViewer(requestViewer)
        let desired: Target = viewer?.kids == false && otherApp != nil ? .otherApp : .player
        let destination = destinationName(for: desired)
        let seq = playLane.beginRequest(viewer: requestViewer, target: desired)
        Task {
            let checkArgs: JSON = [
                "method": "phone.veraLinkHidden",
                "args": [link],
                "viewer": wireViewer,
            ]
            let rawCheck = await ask("dx", checkArgs)
            guard isCurrentPlayRequest(viewer: requestViewer, seq: seq) else {
                playLane.clearPending(ifSeq: seq)
                return
            }
            let parsed = PlayAnswer.readLinkCheck(rawCheck, link: link)
            let isAdult: Bool
            if parsed == .missing {
                isAdult = await adultOn(for: requestViewer)
                guard isCurrentPlayRequest(viewer: requestViewer, seq: seq) else {
                    playLane.clearPending(ifSeq: seq)
                    return
                }
            } else {
                isAdult = false
            }
            guard let resolved = PlayAnswer.nativeLink(adultOn: isAdult, optionPlay: link, answer: parsed) else {
                playLane.clearPending(ifSeq: seq)
                if StreamRetry.shouldHideHost(hasPlayback: playback != nil, hasTransition: playLane.transition != nil) {
                    PlayerHost.hide()
                }
                show(PlayAnswer.messageOf(parsed))
                return
            }
            let launch = PlayAnswer.launch(await ask("play", [
                "link": resolved,
                "viewer": wireViewer,
                "nextToken": seq,
                "target": destination,
                "manual": false,
            ]))
            switch launch {
            case .started:
                return
            case .refused(let message):
                playLane.clearPending(ifSeq: seq)
                if StreamRetry.shouldHideHost(hasPlayback: playback != nil, hasTransition: playLane.transition != nil) {
                    PlayerHost.hide()
                }
                if isCurrentPlayRequest(viewer: requestViewer, seq: seq) {
                    show(message)
                }
            case .notStarted:
                playLane.clearPending(ifSeq: seq)
                if StreamRetry.shouldHideHost(hasPlayback: playback != nil, hasTransition: playLane.transition != nil) {
                    PlayerHost.hide()
                }
            }
        }
        return seq
    }

    /** Dismisses an in-player transition cover once the page reports no replacement is coming (`veraNextEnd`). */
    func endTransition(_ token: Int) {
        guard token > 0, playLane.transition?.token == token else { return }
        _ = playLane.clearTransition(ifToken: token)
        playLane.clearPending(ifSeq: token)
        if playback == nil { PlayerHost.hide() }
    }

    /** Cancels an active in-player transition cover and tells `dxbi-tv.js` (`tv.cancelNext`) to abort replacement. */
    func cancelTransition(_ token: Int? = nil) {
        guard let activeToken = token ?? playLane.transition?.token, activeToken > 0 else { return }
        _ = playLane.clearTransition(ifToken: activeToken)
        playLane.stopRequest(activeToken)
        page.js("window.__dxbiTv && window.__dxbiTv.cancelNext && window.__dxbiTv.cancelNext(\(activeToken))")
        if playback == nil { PlayerHost.hide() }
    }

    private func watchTransition(token: Int, kind: StreamRetry.TransitionKind) {
        playLane.transitionTask?.cancel()
        playLane.transitionTask = Task { [weak self] in
            let deadline = Date().addingTimeInterval(StreamRetry.transitionTimeoutSeconds)
            if kind == .retry || kind == .qualitySwitch {
                try? await Task.sleep(for: .milliseconds(500))
                while !Task.isCancelled, Date() < deadline {
                    guard let self, self.playLane.transition?.token == token else { return }
                    if let route = await self.ask("route") as? String,
                       !route.isEmpty,
                       !route.hasPrefix("#/player/") {
                        self.endTransition(token)
                        return
                    }
                    try? await Task.sleep(for: .milliseconds(400))
                }
            } else {
                let remaining = max(0, deadline.timeIntervalSinceNow)
                try? await Task.sleep(for: .seconds(remaining))
            }
            guard let self, !Task.isCancelled, self.playLane.transition?.token == token else { return }
            self.cancelTransition(token)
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
        _ = playLane.clearTransition()
        // (a kids profile has neither another app nor Downloads: no buttons for them, and none here either; nor before
        // the page has said who's watching)
        let requestedTarget = playLane.takeTarget(for: viewer?.id, token: token)
        let target = viewer?.kids == false ? requestedTarget : .player
        // (a video still playing ends first: replaced, it would play on with nothing to stop it. The host of a watch party
        // went on to another one, say: the page behind the player isn't shown in between, nor is it turned upright)
        playLane.replacing = target == .player
        playback?.finish(ended: false)
        playLane.replacing = false
        page.js("window.__dxbiIos.active = \(Json.quote(json))")
        if target == .download {
            Downloads.shared.add(payload)
            // nothing plays: the page goes back to where it was
            closed(position: 0, duration: 0, ended: false, error: nil, payload: payload)
            return
        }
        if target == .otherApp {
            if let app = OtherApp.find(otherApp), let url = app.link(payload) {
                let owner = WatchProgress.Owner(payload: payload, startingViewer: viewer?.id)
                UIApplication.shared.open(url, options: [:]) { [weak self] opened in
                    Task { @MainActor [weak self] in
                        guard let self else { return }
                        if opened {
                            self.watchedElsewhere(payload, owner: owner)
                        } else {
                            self.show("Couldn't open \(app.name).")
                        }
                        self.closed(position: 0, duration: 0, ended: false, error: nil, payload: payload)
                    }
                }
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

    /** The player's external player button: pauses, flushes progress, and closes only once iOS confirms the other app opened. */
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
            playback.show("No external player found: install Infuse, VLC, Outplayer or SenPlayer.")
            return
        }
        // iOS external-player URL schemes neither accept nor return a watch position: if the viewer already watched
        // part of this title in Vera, keep their saved position via finish(ended: false) instead of marking it watched.
        let shouldMarkWatched = PlayerControlsModel.shouldMarkWatchedOnExternalOpen(position: playback.position)
        playback.mpv.pause()
        playback.flushProgress()
        UIApplication.shared.open(url, options: [:]) { [weak self] opened in
            Task { @MainActor [weak self] in
                guard let self else { return }
                guard opened else {
                    playback.show("Couldn't open \(app.name)")
                    return
                }
                guard self.ownsActive(playback),
                      WatchProgress.mayLaunchExternalPlayer(
                          owner: playback.owner,
                          activePlaybackId: self.playback?.owner.playbackId,
                          currentViewer: self.viewer?.id,
                          switching: self.veraSwitchDepth > 0
                      ) else { return }
                if shouldMarkWatched {
                    self.watchedElsewhere(playback.payload, owner: playback.owner)
                }
                playback.finish(ended: false)
            }
        }
    }

    /** Hands a stream that failed with a decode/format error (with no spares left) to an external app once iOS confirms it opened. */
    func handOffFailedStreamToOtherApp(_ playback: Playback, app: OtherApp) {
        guard viewer?.kids == false else { return }
        if playback.payload.text("offline") != nil { return playback.show("Downloads play here only") }
        guard ownsActive(playback),
              WatchProgress.mayLaunchExternalPlayer(
                  owner: playback.owner,
                  activePlaybackId: self.playback?.owner.playbackId,
                  currentViewer: viewer?.id,
                  switching: veraSwitchDepth > 0
              ),
              let url = app.link(playback.payload) else {
            playback.finish(ended: false, error: "it couldn't be played")
            return
        }
        UIApplication.shared.open(url, options: [:]) { [weak self] opened in
            Task { @MainActor [weak self] in
                guard let self else { return }
                guard opened else {
                    playback.finish(ended: false, error: "Couldn't open \(app.name)")
                    return
                }
                guard self.ownsActive(playback),
                      WatchProgress.mayLaunchExternalPlayer(
                          owner: playback.owner,
                          activePlaybackId: self.playback?.owner.playbackId,
                          currentViewer: self.viewer?.id,
                          switching: self.veraSwitchDepth > 0
                      ) else { return }
                self.watchedElsewhere(playback.payload, owner: playback.owner)
                playback.suppressProgressOnClose = true
                playback.finish(ended: false)
            }
        }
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

    /** [creditsAt]: where the credits start, in seconds (0: nobody knows). The page gets the next episode ready by it */
    func progress(position: Double, duration: Double, paused: Bool, creditsAt: Double = 0, seek: Bool = false, owner: WatchProgress.Owner? = nil) {
        guard let expected = owner ?? playback?.owner,
              WatchProgress.mayEmitProgress(
                  owner: expected,
                  activePlaybackId: playback?.owner.playbackId,
                  currentViewer: viewer?.id,
                  switching: veraSwitchDepth > 0
              ) else { return }
        let playbackId = Json.quote(playback?.payload.string("playbackId") ?? "")
        let viewerGuard = WatchProgress.jsViewerGuard(for: expected.viewerId)
        page.js("\(viewerGuard)window.__dxbiTv && window.__dxbiTv.onProgress(\(Int(position * 1000)), \(Int(duration * 1000)), \(paused), \(playbackId), \(creditsAt), \(seek))")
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

    /** The player closed: the page records where it got to, and goes on to the next episode or spare stream when asked */
    func closed(
        position: Double,
        duration: Double,
        ended: Bool,
        error: String?,
        next: Bool = false,
        payload: JSON? = nil,
        atZero: Bool = false,
        owner: WatchProgress.Owner? = nil,
        closeContext: StreamRetry.CloseContext? = nil
    ) {
        let active = payload ?? playback?.payload
        let ctx = closeContext ?? (payload == nil ? playback?.closeContext : nil) ?? StreamRetry.CloseContext()
        // a download: it keeps its own place (the page didn't hand it over, so there's nothing to tell it)
        if let id = active?.text("offline") {
            let isCurrentOffline = playback == nil || playback?.payload.text("offline") == id
            if Downloads.knowsPlace(ms: position * 1000, ended: ended, atZero: atZero, rendered: ctx.veraRendered) {
                Downloads.shared.leftAt(id, ms: position * 1000, durationMs: duration * 1000, ended: ended)
            }
            if let error, isCurrentOffline { show("That download couldn't be played: \(error)") }
            if isCurrentOffline {
                playback = nil
                if !playLane.replacing { PlayerHost.hide() }
            }
            return
        }
        let closingOwner = owner
            ?? (payload == nil ? playback?.owner : nil)
            ?? active.map { WatchProgress.Owner(payload: $0, startingViewer: viewer?.id) }
            ?? WatchProgress.Owner(playbackId: "", viewerId: viewer?.id, offline: false)
        let effectiveTimeMs = ctx.suppressProgress ? 0 : Int(position * 1000)
        let effectiveAtZero = ctx.suppressProgress ? false : atZero
        let plan = WatchProgress.planClose(
            owner: closingOwner,
            activePlaybackId: playback?.owner.playbackId,
            currentViewer: viewer?.id,
            switching: veraSwitchDepth > 0,
            timeMs: effectiveTimeMs,
            durationMs: Int(duration * 1000),
            ended: ended,
            next: next,
            atZero: effectiveAtZero,
            hasError: error != nil
        )
        let transitionPlan = StreamRetry.planCloseTransition(
            sameViewer: plan.sameViewer && plan.clearNativePlayback && payload == nil,
            switching: veraSwitchDepth > 0,
            offline: closingOwner.offline,
            online: ctx.online,
            guestInParty: ctx.guestInParty,
            hasError: error != nil,
            ended: ended,
            next: next,
            switchLink: ctx.veraSwitch,
            switchLabel: ctx.veraSwitchLabel,
            nextTitle: ctx.nextTitle,
            classifiedFailure: ctx.veraFailed
        )
        var transitionToken = 0
        if transitionPlan.allocateToken, let kind = transitionPlan.kind, let label = transitionPlan.label {
            transitionToken = playLane.beginTransition(
                kind: kind,
                label: label,
                viewer: closingOwner.viewerId,
                onCancel: { [weak self] cancelledToken in
                    self?.page.js("window.__dxbiTv && window.__dxbiTv.cancelNext && window.__dxbiTv.cancelNext(\(cancelledToken))")
                }
            )
        }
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
                if ctx.suppressProgress { close["veraAtZero"] = nil }
            }
            StreamRetry.enrichPendingClose(
                &close,
                active: active,
                plan: transitionPlan,
                context: ctx,
                nextToken: transitionToken,
                sameViewer: plan.sameViewer
            )
            if let played = ctx.playedMs { close["veraNativePlayedMs"] = played }
            let clearSpares = StreamRetry.shouldClearPageSparesOnClose(
                sameViewer: plan.sameViewer,
                switching: veraSwitchDepth > 0,
                offlineDownload: closingOwner.offline,
                online: ctx.online,
                hasError: error != nil
            ) ? StreamRetry.jsClearPageSpares(for: closingOwner.viewerId) : ""
            let clearActive = plan.clearJsActive ? "window.__dxbiIos.active = ''; " : ""
            page.js("\(clearSpares)\(clearActive)window.__dxbiIos.pendingClose = \(Json.quote(Json.encode(close))); window.__dxbiTv && window.__dxbiTv.playerClosed && window.__dxbiTv.playerClosed()")
        } else if plan.clearJsActive {
            page.js("window.__dxbiIos.active = ''")
        }
        if plan.clearNativePlayback {
            playback = nil
            if transitionToken > 0, let kind = transitionPlan.kind {
                watchTransition(token: transitionToken, kind: kind)
            } else if playLane.transition == nil, !playLane.replacing {
                PlayerHost.hide()
            }
        }
    }

    /** Switches to another episode from the in-player Episodes sheet, keeping a transition cover while resolving its stream. */
    func playEpisode(type: String, id: String, title: String, videoId: String, label: String, replacing current: Playback) {
        let requestViewer = WatchProgress.normalize(viewer?.id)
        let token = playLane.beginTransition(
            kind: .nextEpisode,
            label: "Loading \(label)…",
            viewer: requestViewer
        )
        // (closed once the cover is due: the player's screen stays, and the way round picked with it)
        current.finish(ended: false)
        PlayerHost.showTransition(stremio: self)
        open(type, id, videoId: videoId)
        playLane.transitionTask = Task { [weak self] in
            let deadline = Date().addingTimeInterval(6)
            var fallbackPick: StreamOption?
            while !Task.isCancelled {
                guard let self,
                      self.playLane.transition?.token == token,
                      WatchProgress.normalize(self.viewer?.id) == requestViewer else {
                    return
                }
                if let choices = await self.streams(),
                   choices.videoId == videoId,
                   let pick = choices.picked {
                    fallbackPick = pick
                    if choices.sameAsLastTime || choices.settled || Date() >= deadline {
                        guard self.playLane.transition?.token == token,
                              WatchProgress.normalize(self.viewer?.id) == requestViewer else { return }
                        self.play(pick, carrying: token)
                        return
                    }
                }
                if Date() >= deadline { break }
                try? await Task.sleep(for: .milliseconds(300))
            }
            guard let self,
                  !Task.isCancelled,
                  self.playLane.transition?.token == token,
                  WatchProgress.normalize(self.viewer?.id) == requestViewer else {
                return
            }
            if let pick = fallbackPick {
                self.play(pick, carrying: token)
                return
            }
            _ = self.playLane.clearTransition(ifToken: token)
            self.playLane.clearPending(ifSeq: token)
            if StreamRetry.shouldHideHost(hasPlayback: self.playback != nil, hasTransition: false) {
                PlayerHost.hide()
            }
            self.pendingTitle = TitleRef(type: type, id: id, name: title)
            self.show("Couldn't find a stream for \(label).")
        }
    }

    // MARK: - Borrowed audio from another copy (`vera/playback/borrow-audio.js`)

    /** Languages other copies of the playing episode/film say they have, viewer-scoped on the bridge. */
    func borrowAudioLanguages(what: JSON, viewer: String?) async -> [BorrowLanguage]? {
        let raw: Any?
        if let viewer, !viewer.isEmpty {
            raw = await dxForViewerArray(viewer, "phone.veraAudioElsewhere", [what])
        } else {
            raw = await ask("dx", ["method": "phone.veraAudioElsewhere", "args": [what]])
        }
        guard let list = raw as? [Any] else { return nil }
        return list.compactMap { entry -> BorrowLanguage? in
            guard let obj = entry as? JSON,
                  let name = obj.text("name"),
                  let code = obj.text("code") else { return nil }
            return BorrowLanguage(name: name, code: code, region: obj.string("region"))
        }
    }

    /** Copies to try for [name] and fallback player link when none can lend its sound, viewer-scoped on the bridge. */
    func borrowAudioFrom(what: JSON, name: String, without: [String]? = nil, viewer: String?) async -> BorrowAudioReply? {
        var args: [Any] = [what, name]
        if let without { args.append(without) }
        let raw: Any?
        if let viewer, !viewer.isEmpty {
            raw = await dxForViewerArray(viewer, "phone.veraAudioFrom", args)
        } else {
            raw = await ask("dx", ["method": "phone.veraAudioFrom", "args": args])
        }
        guard let obj = raw as? JSON else { return nil }
        let copies = obj.objects("copies").compactMap { c -> BorrowCopy? in
            guard let url = c.text("url"), !url.isEmpty else { return nil }
            return BorrowCopy(url: url, headers: NetGuard.sanitize(c.object("headers")))
        }
        return BorrowAudioReply(copies: copies, link: obj.string("link"))
    }
}
