import SwiftUI

/** Every genre available for the current type (All / Films / Series), with vector icons */
struct GenresView: View {
    @Environment(Stremio.self) private var stremio

    private var lane: SearchLane { stremio.searchLane }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                typeTabs
                if lane.allHomeGenres.isEmpty {
                    Loading(text: "Loading genres…")
                } else {
                    SearchHomePairs(items: lane.allHomeGenres) { genre in
                        NavigationLink(value: genreRoute(for: genre)) {
                            HStack(spacing: VeraSpace.md) {
                                SearchSvgIcon(
                                    lane: lane,
                                    name: lane.genreIconName(for: genre.name),
                                    color: Dx.secondary,
                                    size: VeraSize.icon,
                                    small: false
                                )
                                Text(SearchMoodCatalog.shortGenreName(genre.name))
                                    .veraFont(.card)
                                    .foregroundStyle(Dx.text)
                                    .lineLimit(1)
                                Spacer(minLength: 0)
                            }
                            .contentShape(.rect)
                        }
                        .buttonStyle(VeraPressStyle(scale: 0.97))
                        .accessibilityElement(children: .combine)
                    }
                    .padding(.top, VeraSpace.xs)
                }
            }
            .padding(.bottom, VeraSpace.section)
        }
        .screenBackground()
        .navigationTitle("Genres")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            if lane.allHomeGenres.isEmpty { lane.loadHome(stremio: stremio, includeMoods: false) }
        }
    }

    private var typeTabs: some View {
        HStack(spacing: VeraSpace.lg) {
            ForEach([("all", "All"), ("movie", "Films"), ("series", "Series")], id: \.0) { id, label in
                let selected = lane.homeType == id
                Button {
                    VeraHaptics.tick()
                    lane.setHomeType(id, stremio: stremio)
                } label: {
                    VStack(spacing: VeraSpace.xs) {
                        Text(label)
                            .veraFont(.control)
                            .foregroundStyle(selected ? Dx.ivory : Dx.muted)
                            .lineLimit(1)
                        Capsule()
                            .fill(selected ? Dx.accent : Color.clear)
                            .frame(height: VeraSize.progress)
                    }
                    .frame(minWidth: VeraSize.touch, minHeight: VeraSize.touch)
                    .contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle(scale: 0.96))
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.top, VeraSpace.xs)
    }

    private func genreRoute(for genre: SearchHomeGenre) -> Route {
        if VeraShared.shared.isHere {
            return .mood(id: "genre:\(genre.id)")
        }
        let type = lane.homeType == "series" ? "series" : "movie"
        if let link = SearchLane.genreDiscoverLink(from: stremio.allRows, type: type, genre: genre.name) {
            return .browse(link: link, name: genre.name)
        }
        return .discover
    }
}
