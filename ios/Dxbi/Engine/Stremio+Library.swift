import Foundation
import Observation

/** The library's and downloads' own state (LaneState, Stremio.swift) */
@MainActor
@Observable
final class LibraryLane: LaneState {
    func forget() {}
}

/** The library, and videos saved on the phone (lane 5) */
extension Stremio {
    func loadLibrary(_ type: String? = nil) {
        Task { await ask("load", ["field": "library", "model": "LibraryWithFilters", "args": ["request": ["type": type ?? NSNull(), "sort": "lastwatched"] as JSON]]) }
    }

    func libraryMore() {
        Task { await ask("dispatch", ["field": "library", "action": ["action": "LibraryWithFilters", "args": ["action": "LoadNextPage"]] as JSON]) }
    }

    /** The way to Downloads shows: never on a kids profile. Offline the page can't say who's watching, and that's what
        downloads are for: then only when the last viewer was free to open and wasn't a kids one */
    var veraMayOpenDownloads: Bool {
        if let viewer { return !viewer.kids }
        return veraWasOpen && veraCacheViewer?.hasSuffix(":0") == true
    }

    /** What a kids profile sees for a saved title that isn't for it (as on Android, VeraSaved.kt) */
    static let kidsDenied = "This title isn't allowed on a kids profile."

    /** A download, from the phone */
    func play(download item: Downloads.Item) {
        guard var payload = Downloads.shared.playback(item) else { return }
        Task {
            // Vera: a kids profile plays a saved title only when its rating allows it, asked now: it may have been saved by
            // someone else. No answer (offline too) isn't a yes
            let who = viewer?.id
            if kidsNow {
                let type = item.payload.string("metaType")
                let id = item.payload.string("veraTitle")
                guard !type.isEmpty, !id.isEmpty, await dx("phone.veraDecide", type, id) as? Bool == true else {
                    return show(Self.kidsDenied)
                }
            }
            // (P0-A #7: a saved file is checked under the viewer's 18+ setting now, as Play checks a stream. A download
            // keeps its class from when it was saved (the play payload's veraAdult); offline with 18+ off only a clean
            // one plays, and one saved before P0-A waits for one connected check)
            let original = item.payload
            var saved: [String: Any] = [
                "url": SavedDownload.standIn(original), "type": original.string("metaType"), "metaId": original.string("veraTitle"),
                "videoId": original.string("videoId"),
                "filename": original.string("filename"),
            ]
            if item.adultClass != .legacy { saved["veraAdult"] = item.adultClass.rawValue }
            let answer = await dx("phone.veraSavedLink", saved, [Any]())
            let reply = answer as? JSON
            // (P0-A HIGH 1: the class the page found for the title online, never from one it couldn't find; a legacy
            // download takes it, and a stored clean one upgrades to adult if found adult. AdultSafetySpec foundStored, reclassify)
            let found = reply.flatMap { r in r.text("veraDenied") == "unavailable" ? nil : Downloads.AdultClass(rawValue: r.string("veraAdult")) }
            let stored = Downloads.shared.reclassify(item, found: found)
            if let reply = reply, reply.text("veraDenied") == "deny" {
                return show(reply.text("message") ?? Self.adultDenied)
            }
            let allowed = answer is String || reply?["link"] is String
            if !allowed, stored != .clean, !(await adultOn()) {
                return show(stored == .adult ? Self.adultDenied : Self.adultVerify)
            }
            // (the subtitle setting as it is now, not as the download was saved with; the page not answering keeps that)
            var subtitles = payload.objects("subtitles")
            let languages = subtitles.map { $0.string("lang") }
            if let now = await ask("dx", ["method": "phone.veraSubtitleStart", "args": [languages]], timeout: 2) as? JSON {
                for (key, value) in now where key != "start" { payload[key] = value }
                let start = Int(now.double("start", -1))
                for i in subtitles.indices { subtitles[i]["start"] = i == start }
                payload["subtitles"] = subtitles
            }
            // (someone else's turn since it was asked: the checks above were for the viewer before)
            guard viewer?.id == who || (who == nil && !kidsNow), Downloads.shared.owns(item) else { return }
            self.playback?.finish(ended: false)
            let playback = Playback(payload: payload, stremio: self)
            self.playback = playback
            PlayerHost.show(playback, stremio: self)
        }
    }
}
