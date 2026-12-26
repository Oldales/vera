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
    var onCreateMood: () -> Void
    var onEditMood: (JSON) -> Void
    var onPinMood: (SearchMood) -> Void

    @State private var spotIndex = 0

    private var fanPosters: [Title] {
        let matching = stremio.allRows.filter { lane.homeType == "all" || $0.type == lane.homeType }
        let items = (matching.isEmpty ? stremio.allRows : matching).flatMap(\.items)
        var seen: Set<String> = []
        var picked: [Title] = []
        for t in items where t.art != nil && seen.insert(t.id).inserted {
            picked.append(t)
            if picked.count >= 6 { break }
        }
        return picked
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if lane.hasRichHome {
                homeTypeTabs
            }

            if !lane.recents.isEmpty {
                recentSection
            }

            if !lane.spotlights.isEmpty {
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

            if !lane.hasRichHome {
                hints
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.top, VeraSpace.xxxl)
            }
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
        let spots = lane.spotlights
        let active = spots.isEmpty ? 0 : min(spotIndex, spots.count - 1)
        let cardHeight: CGFloat = textSize.isAccessibilitySize ? 240 : 172

        return VStack(alignment: .leading, spacing: 0) {
            SearchHomeHead(title: "Browse", first: lane.recents.isEmpty)

            TabView(selection: Binding(
                get: { active },
                set: { next in
                    spotIndex = next
                    if next >= 0 && next < spots.count {
                        lane.lastSpotKey = spots[next].id
                    }
                }
            )) {
                ForEach(Array(spots.enumerated()), id: \.element.id) { idx, spot in
                    let offset = idx * 2
                    let posters = rotatedPosters(offset: offset)
                    NavigationLink(value: Route.mood(id: "spot:\(spot.id)")) {
                        SearchBrowseSpotlightCard(spot: spot, posters: posters)
                    }
                    .buttonStyle(VeraPressStyle(scale: 0.98))
                    .padding(.horizontal, VeraSpace.gutter)
                    .tag(idx)
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            .frame(height: cardHeight + VeraSpace.sm)
            .onAppear {
                if let saved = lane.lastSpotKey, let idx = spots.firstIndex(where: { $0.id == saved }) {
                    spotIndex = idx
                }
            }

            if spots.count > 1 {
                HStack(spacing: 6) {
                    ForEach(0..<spots.count, id: \.self) { i in
                        Capsule()
                            .fill(i == active ? Dx.ivory : Dx.borderStrong)
                            .frame(width: i == active ? 16 : 6, height: 6)
                            .animation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui)), value: active)
                    }
                }
                .frame(maxWidth: .infinity)
                .padding(.top, VeraSpace.xs)
                .accessibilityHidden(true)
            }
        }
    }

    private func rotatedPosters(offset: Int) -> [Title] {
        let base = fanPosters
        guard !base.isEmpty else { return [] }
        return (0..<min(3, base.count)).map { base[($0 + offset) % base.count] }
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

            SearchCreateMoodRow(rule: true, action: onCreateMood)

            ForEach(featured) { mood in
                SearchMoodRow(
                    lane: lane,
                    mood: mood,
                    rule: true,
                    onEdit: {
                        if let raw = lane.rawCustomMood(id: mood.id) { onEditMood(raw) }
                    },
                    onFavorite: {
                        Task {
                            let ok = await lane.toggleFavoriteMood(mood, stremio: stremio)
                            if !ok { stremio.show("Couldn't update favorite") }
                        }
                    },
                    onPinOptions: {
                        if !mood.pinned && (lane.moodsState?.pinnedCount ?? 0) >= SearchMoodCatalog.maxPinnedMoods {
                            stremio.show("You can pin up to \(SearchMoodCatalog.maxPinnedMoods) moods on Home")
                        } else {
                            onPinMood(mood)
                        }
                    },
                    onUnpin: {
                        Task {
                            let res = await lane.unpinMood(mood, stremio: stremio)
                            if !res.message.isEmpty { stremio.show(res.message) }
                        }
                    },
                    onDelete: {
                        Task {
                            let res = await lane.deleteMood(mood, stremio: stremio)
                            if res.ok {
                                if let undo = res.undo {
                                    stremio.show("\(mood.name) deleted") {
                                        Task { _ = await lane.restoreMood(undo, expectedViewerTag: res.viewerTag, stremio: stremio) }
                                    }
                                } else {
                                    stremio.show("\(mood.name) deleted")
                                }
                            } else {
                                stremio.show("Couldn't delete mood")
                            }
                        }
                    }
                )
            }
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
            HStack(alignment: .top, spacing: VeraSpace.md) {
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
                    .padding(.top, VeraSpace.lg)
                    .padding(.trailing, VeraSpace.lg)
                    .accessibilityHidden(true)
            }

            VStack(alignment: .leading, spacing: VeraSpace.xs) {
                Text(spot.name)
                    .veraFont(.editorial)
                    .foregroundStyle(Dx.ivory)
                    .lineLimit(2)
                    .frame(maxWidth: textSize.isAccessibilitySize ? .infinity : 176, alignment: .leading)

                Text(spot.line)
                    .veraFont(.small)
                    .foregroundStyle(Dx.secondary)
                    .lineLimit(2)
                    .frame(maxWidth: textSize.isAccessibilitySize ? .infinity : 176, alignment: .leading)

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
        .veraCard(VeraRadius.sheet)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(spot.name). \(spot.line) Open in Browse")
    }

    private var fannedPosters: some View {
        let tilts: [Double] = [7, -1, -8]
        let xOffsets: [CGFloat] = [56, 28, 0]
        let yOffsets: [CGFloat] = [0, 6, 12]
        // Draw right-to-left so the left-most poster sits on top (matching Android's mockup)
        let ordered = Array(posters.prefix(3).enumerated())
        return ZStack(alignment: .topLeading) {
            ForEach(ordered, id: \.offset) { idx, title in
                Color.clear
                    .frame(width: 72, height: 108)
                    .overlay { Art(url: veraGridPoster(title.art), maxPixelSize: 384, name: title.name) }
                    .background(Dx.placeholder)
                    .clipShape(RoundedRectangle(cornerRadius: VeraRadius.poster))
                    .overlay(RoundedRectangle(cornerRadius: VeraRadius.poster).strokeBorder(Dx.hairline))
                    .rotationEffect(.degrees(tilts[idx]))
                    .offset(x: xOffsets[idx], y: yOffsets[idx])
            }
        }
        .frame(width: 136, height: 124, alignment: .topLeading)
    }
}
