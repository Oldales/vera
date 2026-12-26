import SwiftUI

/** Every genre available for the current type (All / Films / Series), with vector icons */
struct GenresView: View {
    @Environment(Stremio.self) private var stremio

    private var lane: SearchLane { stremio.searchLane }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                SearchTypeTabs(chosen: lane.homeType) { lane.setHomeType($0, stremio: stremio) }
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

    private func genreRoute(for genre: SearchHomeGenre) -> Route {
        if VeraShared.shared.isHere {
            return .mood(id: SearchGenreLink(type: lane.homeType, id: genre.id).text)
        }
        let type = lane.homeType == "series" ? "series" : "movie"
        if let link = SearchLane.genreDiscoverLink(from: stremio.allRows, type: type, genre: genre.name) {
            return .browse(link: link, name: genre.name)
        }
        return .discover
    }
}
