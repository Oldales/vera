import SwiftUI

/**
 * Search Home (lane 3, part 2): type tabs (All / Films / Series), Recents with Clear + Undo,
 * swipable Browse Spotlight card with fanned posters, Moods with Create / Edit / Favorite / Pin / Delete,
 * 2-column Genres, and 2-column Studios / Networks. Falls back cleanly to the classic Browse card + hints
 * when the shared engine / fixture has no Search Home catalog data yet.
 */
struct SearchHomeView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var textSize

    var lane: SearchLane
    var onSelectRecent: (String) -> Void
    @Binding var editing: SearchMoodEdit?
    @Binding var pinning: SearchMood?

    /** Nothing came for a while: the plain screen shows until something does */
    @State private var waited = false

    /** The first time a viewer opens Search nothing is kept yet: no other screen shows before theirs */
    private var firstWait: Bool { VeraShared.shared.isHere && !lane.hasRichHome && !lane.homeAsked && !waited }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if lane.hasRichHome {
                homeTypeTabs
            }

            if !lane.recents.isEmpty {
                recentSection
            }

            if firstWait {
                Loading()
            } else if !lane.spotCards.isEmpty {
                browseSpotlightSection
            } else {
                classicBrowseCard
                    .padding(.horizontal, VeraSpace.gutter)
            }

            if lane.hasTmdb && !lane.moods.isEmpty {
                moodsSection
            }

            if !lane.homeGenres.isEmpty {
                genresSection
            }

            if lane.hasTmdb && !lane.brands.isEmpty {
                brandsSection
            }

            if !lane.hasRichHome && !firstWait {
                hints
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.top, VeraSpace.xxxl)
            }
        }
        .task {
            try? await Task.sleep(for: .seconds(8))
            if !Task.isCancelled { waited = true }
        }
    }

    // MARK: - Type tabs (All / Films / Series)

    private var homeTypeTabs: some View {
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

    // MARK: - Recent searches

    private var recentSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            SearchHomeHead(title: "Recent", first: true) {
                Button("Clear") {
                    VeraHaptics.tick()
                    let cleared = lane.clearRecents()
                    stremio.show("Recent searches cleared") {
                        lane.restoreRecents(cleared.previous, for: cleared.viewerId)
                    }
                }
                .veraFont(.label)
                .foregroundStyle(Dx.secondary)
                .frame(minWidth: VeraSize.touch, minHeight: VeraSize.touch, alignment: .trailing)
            }

            ForEach(Array(lane.recents.enumerated()), id: \.element.id) { index, entry in
                Button {
                    VeraHaptics.tick()
                    onSelectRecent(entry.query)
                } label: {
                    SearchHomeRow(title: entry.query, rule: index > 0, minHeight: VeraSize.button) {
                        Image(systemName: "clock.arrow.circlepath")
                            .font(.system(size: VeraSize.icon - 2))
                            .foregroundStyle(Dx.muted)
                            .accessibilityHidden(true)
                    }
                }
                .buttonStyle(VeraPressStyle(scale: 0.98))
                .accessibilityLabel("Search \(entry.query)")
            }
        }
    }

    // MARK: - Browse spotlight carousel

    private var browseSpotlightSection: some View {
        let cards: [SearchSpotCard] = lane.spotCards
        let shown: String = cards.first { $0.id == lane.lastSpotKey }?.id ?? cards.first?.id ?? ""

        return VStack(alignment: .leading, spacing: 0) {
            SearchHomeHead(title: "Browse", first: lane.recents.isEmpty)

            TabView(selection: Binding(get: { shown }, set: { lane.lastSpotKey = $0 })) {
                ForEach(cards) { card in
                    spotPage(card, among: cards).tag(card.id)
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            .frame(height: textSize.isAccessibilitySize ? 240 : 172)

            if cards.count > 1 { spotDots(cards, shown: shown) }
        }
    }

    private func spotPage(_ card: SearchSpotCard, among cards: [SearchSpotCard]) -> some View {
        NavigationLink(value: Route.mood(id: "spot:\(card.id)")) {
            SearchBrowseSpotlightCard(spot: card.spot, posters: card.titles ?? [])
        }
        .buttonStyle(VeraPressStyle(scale: 0.98))
        .padding(.horizontal, VeraSpace.gutter)
        .accessibilityAction(named: "Next list") { turn(from: card, by: 1, among: cards) }
        .accessibilityAction(named: "Previous list") { turn(from: card, by: -1, among: cards) }
    }

    private func turn(from card: SearchSpotCard, by step: Int, among cards: [SearchSpotCard]) {
        guard cards.count > 1, let at = cards.firstIndex(where: { $0.id == card.id }) else { return }
        lane.lastSpotKey = cards[(at + step + cards.count) % cards.count].id
    }

    private func spotDots(_ cards: [SearchSpotCard], shown: String) -> some View {
        HStack(spacing: 6) {
            ForEach(cards) { card in
                let on: Bool = card.id == shown
                Capsule()
                    .fill(on ? Dx.ivory : Dx.borderStrong)
                    .frame(width: on ? 16 : 6, height: 6)
            }
        }
        .animation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui)), value: shown)
        .frame(maxWidth: .infinity)
        .padding(.top, VeraSpace.xs)
        .accessibilityHidden(true)
    }

    // MARK: - Moods section

    private var moodsSection: some View {
        let featured = Array(lane.moods.prefix(SearchMoodCatalog.maxHomeMoods))
        return VStack(alignment: .leading, spacing: 0) {
            SearchHomeHead(title: "Moods") {
                if lane.moods.count > SearchMoodCatalog.maxHomeMoods {
                    NavigationLink(value: Route.moods) {
                        HStack(spacing: VeraSpace.xs) {
                            Text("All moods")
                                .veraFont(.label)
                                .foregroundStyle(Dx.text)
                            Image(systemName: "chevron.right")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(Dx.secondary)
                                .accessibilityHidden(true)
                        }
                        .frame(minHeight: VeraSize.touch)
                        .padding(.horizontal, VeraSpace.xs)
                        .contentShape(.rect)
                    }
                    .buttonStyle(VeraPressStyle(scale: 0.96))
                }
            }

            SearchCreateMoodRow { editing = .create }

            SearchMoodRows(lane: lane, moods: featured, editing: $editing, pinning: $pinning)
        }
    }

    // MARK: - Genres section (2-column pairs + All genres)

    private var genresSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            SearchHomeHead(title: "Genres") {
                NavigationLink(value: Route.genres) {
                    HStack(spacing: VeraSpace.xs) {
                        Text("All genres")
                            .veraFont(.label)
                            .foregroundStyle(Dx.text)
                        Image(systemName: "chevron.right")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(Dx.secondary)
                            .accessibilityHidden(true)
                    }
                    .frame(minHeight: VeraSize.touch)
                    .padding(.horizontal, VeraSpace.xs)
                    .contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle(scale: 0.96))
            }

            SearchHomePairs(items: lane.homeGenres) { genre in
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
                        if genre.fresh {
                            Badge(text: "NEW", tone: .quiet)
                        }
                        Spacer(minLength: 0)
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle(scale: 0.97))
                .accessibilityElement(children: .combine)
            }
        }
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

    // MARK: - Studios / Networks section

    private var brandsSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            SearchHomeHead(title: lane.brandsSectionTitle)

            SearchHomePairs(items: lane.brands) { brand in
                NavigationLink(value: Route.mood(id: "brand:\(brand.id)")) {
                    HStack {
                        Text(brand.name)
                            .veraFont(.card)
                            .foregroundStyle(Dx.text)
                            .lineLimit(1)
                        Spacer(minLength: 0)
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle(scale: 0.97))
                .accessibilityLabel("\(brand.name), \(brand.network ? "Network" : "Studio")")
            }
        }
    }

    // MARK: - Classic Browse card & hints (fallback when shared engine / rich fixture isn't loaded)

    private var classicBrowseCard: some View {
        NavigationLink(value: Route.discover) {
            HStack(spacing: VeraSpace.md) {
                Image(systemName: "square.grid.2x2")
                    .font(.system(size: VeraSize.icon))
                    .foregroundStyle(Dx.secondary)
                    .frame(width: 36)
                VStack(alignment: .leading, spacing: VeraSpace.hair) {
                    Text("Browse").veraFont(.card).foregroundStyle(Dx.text)
                    Text("Every catalog your addons have, by genre").veraFont(.meta).foregroundStyle(Dx.muted)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Dx.muted)
                    .accessibilityHidden(true)
            }
            .padding(VeraSpace.md)
            .background(Dx.surface)
            .veraCard()
        }
        .buttonStyle(VeraPressStyle())
        .padding(.top, VeraSpace.sm)
    }

    private var hints: some View {
        VStack(spacing: VeraSpace.section) {
            Text("You can search anything…").foregroundStyle(Dx.muted)
            // (under each other when the text is large: three beside each other break their words)
            let large: Bool = textSize.isAccessibilitySize
            let row = large
                ? AnyLayout(VStackLayout(spacing: VeraSpace.xl))
                : AnyLayout(HStackLayout(alignment: .top, spacing: VeraSpace.md))
            row {
                ForEach([("film.stack", "Movies, series & anime"), ("person.fill", "Actors, directors & writers"), ("tv", "Channels & TV from your addons")], id: \.0) { icon, label in
                    VStack(spacing: VeraSpace.md) {
                        Image(systemName: icon).font(.system(size: 28)).frame(height: 36)
                        Text(label).veraFont(.meta).multilineTextAlignment(.center)
                    }
                    .foregroundStyle(Dx.muted)
                    .frame(maxWidth: .infinity)
                }
            }
        }
        .frame(maxWidth: .infinity)
    }
}

// MARK: - Browse Spotlight Card (fanned posters on trailing edge, matching Android's `VeraBrowseCard`)

private struct SearchBrowseSpotlightCard: View {
    @Environment(\.dynamicTypeSize) private var textSize
    var spot: SearchSpotlight
    var posters: [Title]

    var body: some View {
        ZStack(alignment: .topTrailing) {
            if !textSize.isAccessibilitySize && !posters.isEmpty {
                fannedPosters
                    .padding(.top, 26)
                    .padding(.trailing, 14)
                    .accessibilityHidden(true)
            }

            VStack(alignment: .leading, spacing: VeraSpace.xs) {
                Text(spot.name)
                    .veraFont(.editorial)
                    .foregroundStyle(Dx.ivory)
                    .lineLimit(2)
                    .frame(maxWidth: textSize.isAccessibilitySize ? .infinity : 150, alignment: .leading)

                Text(spot.line)
                    .veraFont(.small)
                    .foregroundStyle(Dx.secondary)
                    .lineLimit(2)
                    .frame(maxWidth: textSize.isAccessibilitySize ? .infinity : 150, alignment: .leading)

                Spacer(minLength: VeraSpace.md)

                HStack(spacing: VeraSpace.xs) {
                    Text("Browse")
                        .veraFont(.label)
                        .foregroundStyle(Dx.text)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Dx.text)
                        .accessibilityHidden(true)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .padding(VeraSpace.xl)
        }
        .frame(maxWidth: .infinity, minHeight: 168, maxHeight: textSize.isAccessibilitySize ? 236 : 168)
        .background(Dx.surface)
        .veraCard(VeraRadius.hero)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(spot.name). \(spot.line) Open in Browse")
    }

    /** The first at the end, the third on top of it at the start (sizes: Android's `VeraSize.browseFan…`) */
    private var fannedPosters: some View {
        let shown = Array(posters.prefix(3).enumerated())
        return ZStack(alignment: .topLeading) {
            ForEach(shown, id: \.offset) { place, title in fanned(title, place) }
        }
        .frame(width: 160, height: 120, alignment: .topLeading)
    }

    private func fanned(_ title: Title, _ place: Int) -> some View {
        let tilts: [Double] = [7, -1, -8]
        let starts: [CGFloat] = [92, 48, 4]
        let drops: [CGFloat] = [0, 4, 12]
        let shape = RoundedRectangle(cornerRadius: VeraRadius.poster)
        return Color.clear
            .frame(width: 70, height: 105)
            .overlay { Art(url: veraGridPoster(title.art), maxPixelSize: 384, name: title.name) }
            .background(Dx.placeholder)
            .clipShape(shape)
            .overlay(shape.strokeBorder(Dx.hairline))
            .shadow(color: .black.opacity(0.35), radius: 6, y: 3)
            .rotationEffect(.degrees(tilts[place]))
            .offset(x: starts[place], y: drops[place])
    }
}
