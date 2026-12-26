import SwiftUI

/** A list opened by its name: a mood, a spotlight ("spot:new"), a studio ("brand:…") or a genre ("genre:movie:27") */
struct MoodView: View {
    @Environment(Stremio.self) private var stremio
    var id: String

    /** Its list was asked for from here: from then on, no answer is an answer */
    @State private var waited = false

    private var lane: SearchLane { stremio.searchLane }

    var body: some View {
        Group {
            // (opened before Search's lists were in, or after they failed: it starts as soon as this one is there)
            if let list = lane.gridTarget(for: id) {
                if id.hasPrefix("brand:"), let ref = StudioRef(list.grid) {
                    StudioView(ref: ref, grid: list.grid)
                } else {
                    SearchGridPage(id: id, start: list)
                }
            } else {
                missing
            }
        }
        .task(id: id) { await look() }
    }

    private var missing: some View {
        ScrollView {
            if waited && !lane.homeLoading {
                ReachFailure(title: "Couldn't load titles", text: "This list didn't come in. Check your connection, then try again.") {
                    waited = false
                    Task { await look() }
                }
            } else {
                Loading(text: "Loading titles…")
            }
        }
        .screenBackground()
        .navigationTitle("Browse")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func look() async {
        guard lane.gridTarget(for: id) == nil else { return }
        if SearchGenreLink(id)?.name != nil {
            await lane.findGenre(id, stremio: stremio)
        } else if !lane.homeAsked || waited {
            lane.loadHome(stremio: stremio)
        }
        waited = true
    }
}
