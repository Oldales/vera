import SwiftUI

/** A row's See All */
struct BrowseView: View {
    @Environment(Stremio.self) private var stremio
    var link: String
    var name: String

    var body: some View {
        ScrollView {
            if let d = stremio.discover {
                PosterGrid(items: d.items) { if d.nextPage { stremio.discoverMore() } }
                if d.state == .loading { Loading() }
            }
        }
        .padding(.bottom, VeraSpace.section)
        .screenBackground()
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { stremio.discover(link: link) }
    }
}
