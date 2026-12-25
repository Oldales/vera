import Foundation
import Observation

/** The title page's own state (LaneState, Stremio.swift) */
@MainActor
@Observable
final class TitleLane: LaneState {
    func forget() {}
}

/** A title's page and its streams (lane 2) */
extension Stremio {
    private func path(_ resource: String, _ type: String, _ id: String) -> JSON {
        ["resource": resource, "type": type, "id": id, "extra": [Any]()]
    }

    func isCanonicalMovieId(_ type: String, _ id: String) -> Bool {
        guard type == "movie" else { return false }
        return id.wholeMatch(of: /tt\d+/) != nil || id.wholeMatch(of: /tmdb:\d+/) != nil
    }

    /** A title's details, and the streams for [videoId] (a canonical film's streams are its own; others wait for an episode or defaultVideoId) */
    func open(_ type: String, _ id: String, videoId: String? = nil) {
        let streamsFor = videoId ?? (isCanonicalMovieId(type, id) ? id : nil)
        let args: JSON = [
            "metaPath": path("meta", type, id),
            "streamPath": streamsFor.map { path("stream", type, $0) } ?? NSNull(),
            "guessStream": streamsFor == nil && type != "series",
        ]
        Task { await ask("load", ["field": "meta_details", "model": "MetaDetails", "args": args]) }
    }

    func setInLibrary(_ add: Bool) {
        Task {
            await ask("library", ["add": add])
            refreshExtras()
        }
    }

    /** Adds a title that isn't open (Home's +): Stremio wants the whole title, so it's opened first */
    func setInLibrary(_ title: Title, _ add: Bool) {
        open(title.type, title.id)
        Task {
            for _ in 0..<40 where !(details?.metaId == title.id && details?.state == .ready) {
                try? await Task.sleep(for: .milliseconds(150))
            }
            guard details?.metaId == title.id else { return show("Couldn't reach Stremio. Try again.") }
            await ask("library", ["add": add])
            if let i = billboard.firstIndex(where: { $0.id == title.id }) { billboard[i].inLibrary = add }
            refreshExtras()
        }
    }

    func setWatched(_ watched: Bool) { Task { await ask("watched", ["value": watched]) } }

    /** RecSys v3: passive title-page dwell and explicit taste signals (non-kids viewers) */
    func veraNoteDwell(type: String, id: String, name: String, ms: Int) {
        guard let v = viewer, !v.kids, ms >= 400, id.hasPrefix("tt") else { return }
        let vid = v.id
        Task {
            _ = await dx("phone.veraForYouSignal", vid, ["kind": "dwell", "type": type, "id": id, "name": name, "ms": ms])
        }
    }

    func veraNoteSignal(kind: String, type: String, id: String, name: String) {
        guard let v = viewer, !v.kids, id.hasPrefix("tt") else { return }
        let vid = v.id
        Task {
            _ = await dx("phone.veraForYouSignal", vid, ["kind": kind, "type": type, "id": id, "name": name])
        }
    }

    /** The open title's streams, described by dx.bi, with Just press Play's pick */
    func streams(immediate: Bool = false) async -> StreamChoices? {
        let raw = immediate ? await dx("phone.streams", "meta_details", ["direct": true]) : await dx("phone.streams")
        return (raw as? JSON).map(StreamChoices.init)
    }

    func reviews(_ type: String, _ id: String) async -> Reviews? {
        (await ask("dx", ["method": "phone.reviews", "args": [type, id]], timeout: 40) as? JSON).map(Reviews.init)
    }

    /** The cast with their photos (TMDB, with a key in Vera settings), or nil */
    func cast(_ type: String, _ imdb: String, names: [JSON]) async -> [JSON]? {
        (await ask("dx", ["method": "phone.cast", "args": [type, imdb, names]], timeout: 25) as? [Any])?.compactMap { $0 as? JSON }
    }

    /** One video of the open title watched or not (a film: its own id); [upTo]: and the episodes before it in its season */
    func setWatched(video id: String, _ watched: Bool, upTo: Bool = false) {
        Task { await ask("videoWatched", ["id": id, "value": watched, "upTo": upTo]) }
    }
}
