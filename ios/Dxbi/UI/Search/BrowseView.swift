import SwiftUI

/** A row's See All */
struct BrowseView: View {
    @Environment(Stremio.self) private var stremio
    var link: String
    var name: String

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: VeraSpace.lg) {
                if let d = stremio.discover {
                    PosterGrid(items: d.items) { if d.nextPage { stremio.discoverMore() } }
                    if d.state == .loading { Loading() }
                    if d.state == .failed { EmptyState(symbol: "square.grid.2x2", title: "Nothing here", text: "This catalog has nothing for that choice.") }
                } else {
                    Loading()
                }
            }
            .padding(.bottom, VeraSpace.section)
        }
        .screenBackground()
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            if stremio.discover?.request == nil || stremio.searchLane.lastBrowseLink != link {
                stremio.searchLane.lastBrowseLink = link
                stremio.discover(link: link)
            }
        }
    }
}
