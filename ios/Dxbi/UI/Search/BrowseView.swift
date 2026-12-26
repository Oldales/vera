import SwiftUI

/** A row's See all: Browse's own grid on the addon's list, or the plain one when the engine doesn't know the link */
struct BrowseView: View {
    @Environment(Stremio.self) private var stremio
    var link: String
    var name: String

    @State private var list: SearchLane.GridTarget?
    @State private var plain = false

    var body: some View {
        Group {
            if let list {
                SearchGridPage(id: "row:" + link, start: list)
            } else if plain || !VeraShared.shared.isHere {
                AddonListView(link: link, name: name)
            } else {
                Loading()
                    .frame(maxHeight: .infinity, alignment: .top)
                    .screenBackground()
                    .navigationTitle(name)
                    .navigationBarTitleDisplayMode(.inline)
            }
        }
        .task {
            guard list == nil, !plain, VeraShared.shared.isHere else { return }
            let addon: String = stremio.allRows.first { $0.discover == link }?.addon ?? ""
            let grid: BrowseGrid? = await VeraShared.shared.grid(row: link, name: name, addon: addon)
            guard !Task.isCancelled else { return }
            if let grid {
                list = SearchLane.GridTarget(title: name, line: "", dot: nil, grid: grid)
            } else {
                plain = true
            }
        }
    }
}

/** The addon's list as it is, through Stremio's own page */
private struct AddonListView: View {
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
