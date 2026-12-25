import SwiftUI

/** Browse: every catalog the addons have, by type, catalog and genre. Opened from Search, as on Android */
struct DiscoverView: View {
    @Environment(Stremio.self) private var stremio

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: VeraSpace.lg) {
                if let d = stremio.discover {
                    pickers(d)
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
        .navigationTitle("Browse")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { stremio.discoverStart() }
        // (the rows kept from last time have no Discover links: the page's own bring them)
        .onChange(of: stremio.allRows.map(\.discover)) { stremio.discoverStart() }
    }

    private func pickers(_ d: Discover) -> some View {
        VStack(alignment: .leading, spacing: VeraSpace.sm) {
            if d.types.count > 1 {
                Picker("Type", selection: Binding(get: { d.types.first(where: \.selected)?.link ?? "" }, set: { stremio.discover(link: $0) })) {
                    ForEach(d.types) { t in Text(t.name == "movie" ? "Movies" : t.name == "series" ? "TV Shows" : typeName(t.name)).tag(t.link ?? "") }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, VeraSpace.gutter)
            }
            ChipRow {
                Menu {
                    ForEach(d.catalogs) { c in
                        Button { if let l = c.link { stremio.discover(link: l) } } label: {
                            if c.selected { Label(c.name, systemImage: "checkmark") } else { Text(c.name) }
                        }
                    }
                } label: {
                    ChipFace(text: d.catalogs.first(where: \.selected)?.name ?? "Catalog", tail: .menu)
                }
                if !d.genres.isEmpty {
                    Chip(text: "All", on: d.genre == nil) { stremio.discoverGenre(nil) }
                    ForEach(d.genres, id: \.self) { g in Chip(text: g, on: d.genre == g) { stremio.discoverGenre(g) } }
                }
            }
        }
    }
}
