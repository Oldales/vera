import Foundation
import Observation
import UIKit

/** Playing's own state (LaneState, Stremio.swift) */
@MainActor
@Observable
final class PlayLane: LaneState {
    func forget() {}
}

/** Playing (lane 6): the page hands a stream over (dxbi-tv.js startHandoff), the player reports back */
extension Stremio {
    /** Plays one of [streams] (dx.bi keeps the next best ready in case it won't play) */
    func play(_ option: StreamOption, in target: Target = .player) {
        // (another app and Downloads only once the page has said the viewer isn't a kids profile)
        let allowOther = viewer?.kids == false
        nextTarget = !allowOther && (target == .otherApp || target == .download) ? .player : (target == .player && allowOther && otherApp != nil ? .otherApp : target)
        Task {
            // (P0-A: a denial or a failed check never plays; the listed link stands in only with 18+ on)
            let answer = await dx("phone.play", option.index)
            if let link = answer as? String { await ask("play", ["link": link]); return }
            if let denied = answer as? JSON, let kind = denied.text("veraDenied") {
                return show(denied.text("message") ?? (kind == "deny" ? Self.adultDenied : Self.adultUnavailable))
            }
            guard await adultOn() else { return show(Self.adultUnavailable) }
            await ask("play", ["link": option.play])
        }
    }

    static let adultDenied = "That isn't available on this profile."
    static let adultUnavailable = "Couldn't check that title. Try again."
    static let adultVerify = "Connect once to verify this download"

    /** 18+ is on for the viewer on screen now (the page's own rules; unreadable means off) */
    func adultOn() async -> Bool {
        guard let rules = await dx("phone.veraRulesSnapshot") as? JSON else { return false }
        return viewer?.kids == false && rules.int("kidsAge") <= 0 && rules.bool("adultContent")
            && rules.string("viewerId") == viewer?.id
    }

    /** Continue Watching: Stremio's own player link for where they left off */
    func play(link: String) {
        nextTarget = viewer?.kids == false && otherApp != nil ? .otherApp : .player
        Task { await ask("play", ["link": link]) }
    }

    func handOver(_ json: String) {
        guard var payload = Json.decode(json) as? JSON else { return }
        // (only Downloads says a video is on the phone: play(download:))
        payload["offline"] = nil
        // (a video still playing ends first: replaced, it would play on with nothing to stop it)
        playback?.finish(ended: false)
        // (a kids profile has neither another app nor Downloads: no buttons for them, and none here either; nor before
        // the page has said who's watching)
        let target = viewer?.kids == false ? nextTarget : .player
        nextTarget = .player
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
                watchedElsewhere(payload)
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

    /** The player's external player button: carries on in another app */
    func playExternally(_ playback: Playback) {
        guard viewer?.kids == false else { return }
        if playback.payload.text("offline") != nil { return playback.show("Downloads play here only") }
        guard let app = OtherApp.find(otherApp), let url = app.link(playback.payload) else {
            show("No external player found: install Infuse, VLC, Outplayer or SenPlayer.")
            return
        }
        watchedElsewhere(playback.payload)
        playback.finish(ended: false)
        UIApplication.shared.open(url)
    }

    /**
     * Played in another app: it keeps no watch progress here, so the episode (or film) counts as
     * watched once it's opened there
     */
    private func watchedElsewhere(_ payload: JSON) {
        guard payload.text("offline") == nil, let video = payload.text("videoId") else { return }
        setWatched(video: video, true)
    }

    func progress(position: Double, duration: Double, paused: Bool, seek: Bool = false) {
        let playbackId = Json.quote(playback?.payload.string("playbackId") ?? "")
        page.js("window.__dxbiTv && window.__dxbiTv.onProgress(\(Int(position * 1000)), \(Int(duration * 1000)), \(paused), \(playbackId), 0, \(seek))")
    }

    func partyTick(position: Double, duration: Double, paused: Bool, buffering: Bool, rate: Double) {
        let playbackId = Json.quote(playback?.payload.string("playbackId") ?? "")
        page.js("window.__dxbiTv && window.__dxbiTv.onPartyTick(\(Int(position * 1000)), \(Int(duration * 1000)), \(paused), \(buffering), \(rate), \(playbackId))")
    }

    /** The player closed: the page records where it got to, and goes on to the next episode when asked */
    func closed(position: Double, duration: Double, ended: Bool, error: String?, next: Bool = false, payload: JSON? = nil, atZero: Bool = false) {
        if error != nil { page.js("window.veraLog?.add('player', 'ios')") }
        let active = payload ?? playback?.payload
        // a download: it keeps its own place (the page didn't hand it over, so there's nothing to tell it)
        if let id = active?.text("offline") {
            Downloads.shared.leftAt(id, ms: position * 1000, ended: ended)
            if let error { show("That download couldn't be played: \(error)") }
            playback = nil
            PlayerHost.hide()
            return
        }
        var close: JSON = [
            "timeMs": Int(position * 1000),
            "durationMs": Int(duration * 1000),
            "ended": ended,
            "next": next,
            "error": error ?? NSNull(),
            "hash": active?.string("hash") ?? "",
            "videoId": active?.string("videoId") ?? "",
            "playbackId": active?.string("playbackId") ?? "",
        ]
        if atZero { close["veraAtZero"] = true }
        page.js("window.__dxbiIos.active = ''; window.__dxbiIos.pendingClose = \(Json.quote(Json.encode(close))); window.__dxbiTv && window.__dxbiTv.playerClosed && window.__dxbiTv.playerClosed()")
        playback = nil
        PlayerHost.hide()
    }
}
