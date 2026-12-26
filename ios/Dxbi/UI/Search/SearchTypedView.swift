import SwiftUI

/**
 * Typed search results: Top Result, people & genre shortcuts, type tabs, filter & sort bar,
 * active filter chips, results grid, typo help ("Close to"), empty, loading, and ReachFailure.
 */
struct SearchTypedView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.veraWidth) private var screen
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var textSize

    var lane: SearchLane
    var onOpenTitle: (Title) -> Void
    var onOpenPerson: (SearchPersonShortcut) -> Void
    var onOpenSheet: (SearchSheetTab) -> Void
    var onRetry: () -> Void

    private var found: SearchFound? { lane.found }
    private var page: SearchPage? { lane.page }
    private var choices: SearchChoices { lane.choices }
    private var words: String { lane.activeQuery }

    private struct GenreShortcutRowItem: Identifiable {
        var genre: SearchGenreShortcut
        var type: String
        var label: String
        var icon: String
        var link: String
        var id: String { "\(genre.id):\(type)" }
    }

    private var visiblePeople: [SearchPersonShortcut] { lane.visiblePeople }
    private var genreShortcuts: [GenreShortcutRowItem] {
        lane.matchingGenres.flatMap { genre in
            [("movie", "films", "film"), ("series", "series", "tv")].compactMap { type, label, icon in
                guard let link = SearchLane.genreDiscoverLink(from: stremio.allRows, type: type, genre: genre.name) else { return nil }
                return GenreShortcutRowItem(genre: genre, type: type, label: label, icon: icon, link: link)
            }
        }
    }
    private var hasShortcuts: Bool { !visiblePeople.isEmpty || !genreShortcuts.isEmpty }

    private var isInitialLoading: Bool {
        if lane.sharedPending { return true }
        guard let found else { return true }
        return found.state == .loading && found.titles.isEmpty && !hasShortcuts
    }

    private var isFailed: Bool {
        found?.state == .failed
    }

    private var isTrueEmpty: Bool {
        found?.state == .empty && !hasShortcuts
    }

    private var isFilteredOut: Bool {
        guard let found, found.state == .results, !found.titles.isEmpty, !found.waiting else { return false }
        guard let page else { return false }
        return page.count == 0
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if isInitialLoading {
                typeBar
                activeChips
                Loading(text: "Searching…")
            } else if isFailed {
                typeBar
                activeChips
                ReachFailure(
                    text: lane.isOffline
                        ? "You're offline. Search tries again by itself when you're back online. Downloads still play."
                        : "None of them answered. Check your connection. Search tries again by itself when you're back online.",
                    second: nil,
                    retry: onRetry
                )
                if stremio.veraMayOpenDownloads {
                    NavigationLink(value: Route.downloads) {
                        Label("Downloads", systemImage: "arrow.down.circle")
                    }
                    .buttonStyle(VeraButtonStyle())
                    .frame(maxWidth: .infinity)
                    .padding(.top, -(VeraSpace.xxxl + VeraSpace.sm))
                    .padding(.bottom, VeraSpace.xxxl)
                }
            } else if isTrueEmpty {
                typeBar
                activeChips
                emptyView
            } else {
                resultsBody
            }
        }
        .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui)), value: found?.state)
    }

    // MARK: - Results body

    @ViewBuilder
    private var resultsBody: some View {
        if let top = page?.top {
            SearchTopResultCard(item: top, onOpen: { onOpenTitle(top.title) })
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.top, VeraSpace.xs)
                .padding(.bottom, VeraSpace.sm)
        }

        if hasShortcuts {
            VStack(spacing: 0) {
                ForEach(genreShortcuts) { item in
                    NavigationLink(value: Route.browse(link: item.link, name: "\(item.genre.name) \(item.label)")) {
                        SearchShortcutRowContent(
                            title: "\(item.genre.name) \(item.label)",
                            subtitle: "Browse all of them",
                            icon: item.icon,
                            person: nil
                        )
                    }
                    .buttonStyle(VeraPressStyle(scale: 0.98))
                    .accessibilityElement(children: .combine)
                }
                ForEach(visiblePeople) { person in
                    Button {
                        VeraHaptics.tick()
                        onOpenPerson(person)
                    } label: {
                        SearchShortcutRowContent(
                            title: person.name,
                            subtitle: "\(person.role) · Browse titles",
                            icon: "person.fill",
                            person: person
                        )
                    }
                    .buttonStyle(VeraPressStyle(scale: 0.98))
                    .accessibilityElement(children: .combine)
                }
            }
            .padding(.bottom, VeraSpace.xs)
        }

        typeBar

        if !isFilteredOut {
            countAndSortRow
        }

        activeChips

        if let missed = found?.missed {
            SearchMissedBanner(text: missed, onRetry: onRetry)
        }

        if let notice = found?.notice {
            Text(notice)
                .veraFont(.meta)
                .foregroundStyle(Dx.quiet)
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.bottom, VeraSpace.sm)
        }

        if lane.shownHiddenWatched > 0 {
            SearchHiddenWatchedBanner(count: lane.shownHiddenWatched) {
                var next = choices
                next.hideWatched = false
                lane.updateChoices(next)
            }
        }

        if isFilteredOut {
            filteredOutView
        } else if found?.state == .empty {
            if !lane.closeTo.isEmpty {
                searchSectionHead("Close to “\(words)”")
                ForEach(lane.closeTo) { title in
                    SearchTitleRow(title: title, kindLabel: title.type == "movie" ? "Film" : "Series", label: nil) {
                        onOpenTitle(title)
                    }
                }
            }
        } else if let items = page?.titles, !items.isEmpty {
            LazyVGrid(
                columns: Array(repeating: GridItem(.flexible(), spacing: VeraSpace.posterGap, alignment: .top), count: VeraSize.columns(screen)),
                spacing: VeraSpace.gridRowGap
            ) {
                ForEach(items) { item in
                    SearchTypedPosterCell(
                        item: item,
                        showTypeBadge: choices.type == "all",
                        onOpen: { onOpenTitle(item.title) }
                    )
                }
            }
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.top, VeraSpace.xs)
        } else if page == nil && found?.state == .results {
            Loading(text: "Searching…")
        }

        if found?.waiting == true && (page?.count ?? 0) > 0 {
            Text("Still searching…")
                .veraFont(.meta)
                .foregroundStyle(Dx.quiet)
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.top, VeraSpace.lg)
        }
    }

    // MARK: - Type tabs + Filter button

    private var typeBar: some View {
        HStack(spacing: 0) {
            ScrollView(.horizontal) {
                HStack(spacing: VeraSpace.lg) {
                    ForEach(lane.visibleTypes, id: \.id) { tab in
                        let selected = choices.type == tab.id
                        Button {
                            VeraHaptics.tick()
                            var next = choices
                            next.type = tab.id
                            lane.updateChoices(next)
                        } label: {
                            VStack(spacing: VeraSpace.xs) {
                                Text(tab.label)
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
                }
                .padding(.leading, VeraSpace.gutter)
                .padding(.trailing, VeraSpace.sm)
            }
            .scrollIndicators(.hidden)

            filterButton
                .padding(.trailing, VeraSpace.sm)
        }
        .padding(.top, VeraSpace.xs)
    }

    private var filterButton: some View {
        Button {
            VeraHaptics.tick()
            onOpenSheet(.filter)
        } label: {
            ZStack(alignment: .topTrailing) {
                Image(systemName: "line.3.horizontal.decrease")
                    .font(.system(size: VeraSize.icon, weight: .medium))
                    .foregroundStyle(Dx.text)
                    .frame(width: VeraSize.touch, height: VeraSize.touch)
                if choices.count > 0 {
                    Text("\(choices.count)")
                        .veraFont(.micro)
                        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                        .lineLimit(1)
                        .foregroundStyle(Dx.onAccent)
                        .frame(minWidth: 18, minHeight: 18)
                        .background(Dx.accent, in: .circle)
                        .offset(x: -2, y: 2)
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle(scale: 0.94))
        .accessibilityLabel(choices.count > 0 ? "Filter and sort, \(choices.count) on" : "Filter and sort")
    }

    // MARK: - Count + Sort line

    private var countAndSortRow: some View {
        let count = page?.count ?? 0
        let countText = lane.isSearchingTitles ? "Searching…" : "\(count.formatted()) \(count == 1 ? "title" : "titles")"
        let layout = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: VeraSpace.xs))
            : AnyLayout(HStackLayout(spacing: VeraSpace.sm))

        return layout {
            Text(countText)
                .veraFont(.meta)
                .foregroundStyle(Dx.muted)
                .frame(maxWidth: .infinity, alignment: .leading)

            Button {
                VeraHaptics.tick()
                onOpenSheet(.sort)
            } label: {
                HStack(spacing: VeraSpace.xs) {
                    Text(choices.sortLabel)
                        .veraFont(.meta)
                        .foregroundStyle(Dx.muted)
                    Image(systemName: "chevron.down")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(Dx.muted)
                        .accessibilityHidden(true)
                }
                .frame(minHeight: VeraSize.touch)
                .contentShape(.rect)
            }
            .buttonStyle(VeraPressStyle(scale: 0.96))
            .accessibilityLabel("Sort: \(choices.sortLabel)")
        }
        .padding(.horizontal, VeraSpace.gutter)
    }

    // MARK: - Active filter chips

    @ViewBuilder
    private var activeChips: some View {
        let chips = lane.activeChips
        if !chips.isEmpty {
            ChipRow {
                ForEach(chips) { chip in
                    Chip(text: chip.label, tail: .clear) {
                        lane.updateChoices(chip.without)
                    }
                    .accessibilityLabel("Remove \(chip.label)")
                }
                if chips.count >= 2 {
                    Button {
                        VeraHaptics.tick()
                        lane.updateChoices(choices.withoutFilters)
                    } label: {
                        Text("Clear all")
                            .veraFont(.label)
                            .foregroundStyle(Dx.text)
                            .padding(.horizontal, VeraSpace.sm)
                            .frame(minWidth: VeraSize.touch, minHeight: VeraSize.touch)
                            .contentShape(.rect)
                    }
                    .buttonStyle(VeraPressStyle(scale: 0.96))
                }
            }
            .padding(.bottom, VeraSpace.xs)
        }
    }

    // MARK: - True empty + typo help ("Close to")

    private var emptyView: some View {
        VStack(alignment: .leading, spacing: 0) {
            EmptyState(
                symbol: "magnifyingglass",
                title: "Nothing called “\(words)”.",
                text: "Check the spelling, or try a person or a year."
            )

            if let notice = found?.notice {
                Text(notice)
                    .veraFont(.meta)
                    .foregroundStyle(Dx.quiet)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.bottom, VeraSpace.sm)
            }

            if let missed = found?.missed {
                SearchMissedBanner(text: missed, onRetry: onRetry)
            }

            if !lane.closeTo.isEmpty {
                searchSectionHead("Close to “\(words)”")
                ForEach(lane.closeTo) { title in
                    SearchTitleRow(title: title, kindLabel: title.type == "movie" ? "Film" : "Series", label: nil) {
                        onOpenTitle(title)
                    }
                }
            }
        }
    }

    // MARK: - Filtered-out empty state

    private var filteredOutView: some View {
        VStack(alignment: .leading, spacing: 0) {
            if choices.count > 0 {
                EmptyState(
                    symbol: "line.3.horizontal.decrease.circle",
                    title: "Nothing called “\(words)” with these filters.",
                    text: "Clear filters to see matches for your search."
                ) {
                    VeraButton(label: "Clear filters", kind: .primary) {
                        lane.updateChoices(choices.withoutFilters)
                    }
                }

                let loose = lane.fallbackSuggestions
                if !loose.isEmpty {
                    searchSectionHead("Without these filters")
                    ForEach(loose) { item in
                        SearchTitleRow(title: item.title, kindLabel: item.kindLabel, label: item.label) {
                            onOpenTitle(item.title)
                        }
                    }
                }
            } else {
                let kindWord = choices.type == "movie" ? "films" : choices.type == "series" ? "series" : choices.type
                EmptyState(
                    symbol: "magnifyingglass",
                    title: "Nothing called “\(words)” in \(kindWord).",
                    text: "Switch back to all types to see what matched."
                ) {
                    VeraButton(label: "Show all types", kind: .primary) {
                        var next = choices
                        next.type = "all"
                        lane.updateChoices(next)
                    }
                }

                let elsewhere = lane.fallbackSuggestions
                if !elsewhere.isEmpty {
                    searchSectionHead("In other types")
                    ForEach(elsewhere) { item in
                        SearchTitleRow(title: item.title, kindLabel: item.kindLabel, label: item.label) {
                            onOpenTitle(item.title)
                        }
                    }
                }
            }
        }
    }

    private func searchSectionHead(_ title: String) -> some View {
        Text(title)
            .veraFont(.header)
            .foregroundStyle(Dx.ivory)
            .accessibilityAddTraits(.isHeader)
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.top, VeraSpace.lg)
            .padding(.bottom, VeraSpace.sm)
    }
}

// MARK: - Top Result hero card

private struct SearchTopResultCard: View {
    var item: FoundTitle
    var onOpen: () -> Void
    @Environment(\.dynamicTypeSize) private var textSize

    private var title: Title { item.title }

    private var metaLine: String {
        let genreText = item.displayGenres.prefix(2).joined(separator: ", ")
        return [item.label, item.shortYear, item.kindLabel, genreText.isEmpty ? nil : genreText]
            .compactMap { $0 }
            .joined(separator: " · ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: VeraSpace.sm) {
            Text("TOP RESULT")
                .veraFont(.micro)
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .lineLimit(1)
                .foregroundStyle(Dx.ivory)
                .padding(.horizontal, VeraSpace.sm)
                .padding(.vertical, VeraSpace.xs)
                .background(Dx.ground.opacity(0.65), in: RoundedRectangle(cornerRadius: VeraRadius.micro))

            Spacer(minLength: VeraSpace.xl)

            TitleLogo(title: title, maxHeight: 52, type: .editorial, alignment: .leading)
                .frame(maxWidth: 240, alignment: .leading)

            if !metaLine.isEmpty {
                Text(metaLine)
                    .veraFont(.meta)
                    .foregroundStyle(Dx.secondary)
                    .lineLimit(textSize.isAccessibilitySize ? 2 : 1)
            }

            ViewThatFits(in: .horizontal) {
                HStack(spacing: VeraSpace.sm) { actionLinks }
                VStack(spacing: VeraSpace.sm) { actionLinks }
            }
            .padding(.top, VeraSpace.xs)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(VeraSpace.lg)
        .frame(minHeight: 220, alignment: .bottomLeading)
        .background {
            Art(url: title.backdrop ?? title.art, maxPixelSize: 1024)
                .overlay { BottomShade(strength: 0.94) }
        }
        .background(Dx.raised)
        .veraCard(VeraRadius.sheet)
        .zoomSource(item.id)
        .titleMenu(title)
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder
    private var actionLinks: some View {
        NavigationLink(value: Route.title(TitleRef(type: title.type, id: title.id, name: title.name, play: true))) {
            Label("Play", systemImage: "play.fill")
        }
        .buttonStyle(VeraButtonStyle(kind: .primary, wide: true))
        .simultaneousGesture(TapGesture().onEnded { onOpen() })
        .accessibilityLabel("Play \(title.name)")

        NavigationLink(value: Route.title(title.ref)) {
            Label("More Info", systemImage: "info.circle")
        }
        .buttonStyle(VeraButtonStyle(kind: .secondary, wide: true))
        .simultaneousGesture(TapGesture().onEnded { onOpen() })
        .accessibilityLabel("More info: \(title.name)")
    }
}

// MARK: - Typed search poster cell (always shows title + year underneath)

private struct SearchTypedPosterCell: View {
    var item: FoundTitle
    var showTypeBadge: Bool
    var onOpen: () -> Void
    @Environment(\.dynamicTypeSize) private var textSize

    private var captionSub: String? {
        [item.label, item.shortYear].compactMap { $0 }.joined(separator: " · ").nilIfEmpty
    }

    var body: some View {
        NavigationLink(value: Route.title(item.title.ref)) {
            VStack(alignment: .leading, spacing: VeraSpace.xs) {
                PosterCard(title: item.title, fills: true)
                    .overlay(alignment: .topLeading) {
                        if showTypeBadge, let badge = item.allTabBadge {
                            Text(badge)
                                .veraFont(.micro)
                                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                                .lineLimit(1)
                                .foregroundStyle(Dx.ivory)
                                .padding(.horizontal, VeraSpace.xs + VeraSpace.hair)
                                .padding(.vertical, VeraSpace.hair)
                                .background(Dx.ground.opacity(0.75), in: RoundedRectangle(cornerRadius: VeraRadius.micro))
                                .padding(VeraSpace.xs)
                                .accessibilityHidden(true)
                        }
                    }
                    .zoomSource(item.id)

                Text(item.title.name)
                    .veraFont(.label)
                    .foregroundStyle(Dx.text)
                    .dynamicTypeSize(...DynamicTypeSize.accessibility2)
                    .lineLimit(1)
                    .minimumScaleFactor(textSize.isAccessibilitySize ? 0.72 : 1)

                if let sub = captionSub {
                    Text(sub)
                        .veraFont(.meta)
                        .foregroundStyle(Dx.muted)
                        .dynamicTypeSize(...DynamicTypeSize.accessibility2)
                        .lineLimit(1)
                        .minimumScaleFactor(textSize.isAccessibilitySize ? 0.78 : 1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .buttonStyle(VeraPressStyle())
        .simultaneousGesture(TapGesture().onEnded { onOpen() })
        .titleMenu(item.title)
    }
}

// MARK: - People & Genre shortcut row content

private struct SearchShortcutRowContent: View {
    var title: String
    var subtitle: String
    var icon: String
    var person: SearchPersonShortcut?

    var body: some View {
        HStack(spacing: VeraSpace.md + VeraSpace.hair) {
            leading
            VStack(alignment: .leading, spacing: VeraSpace.hair) {
                Text(title)
                    .veraFont(.card)
                    .foregroundStyle(Dx.text)
                    .lineLimit(1)
                Text(subtitle)
                    .veraFont(.meta)
                    .foregroundStyle(Dx.muted)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: "chevron.right")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Dx.muted)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.vertical, VeraSpace.sm)
        .frame(minHeight: 56)
        .contentShape(.rect)
    }

    @ViewBuilder
    private var leading: some View {
        if let person {
            Circle()
                .fill(Dx.raised)
                .frame(width: 44, height: 44)
                .overlay {
                    Text(person.initials)
                        .veraFont(.card)
                        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                        .lineLimit(1)
                        .foregroundStyle(Dx.muted)
                }
                .overlay {
                    if let url = person.photo {
                        Art(url: url, maxPixelSize: 384)
                    }
                }
                .clipShape(.circle)
                .overlay(Circle().strokeBorder(Dx.hairline))
                .accessibilityHidden(true)
        } else {
            Image(systemName: icon)
                .font(.system(size: VeraSize.icon, weight: .medium))
                .foregroundStyle(Dx.text)
                .frame(width: 44, height: 44)
                .background(Dx.raised, in: RoundedRectangle(cornerRadius: VeraRadius.control))
                .overlay(RoundedRectangle(cornerRadius: VeraRadius.control).strokeBorder(Dx.hairline))
                .accessibilityHidden(true)
        }
    }
}

// MARK: - Title row for "Close to", "Without these filters", "In other types"

private struct SearchTitleRow: View {
    var title: Title
    var kindLabel: String
    var label: String?
    var onOpen: () -> Void

    private var subtitle: String {
        let year = title.year.flatMap { y -> String? in
            let four = String(y.prefix(4))
            return four.count == 4 && four.allSatisfy(\.isNumber) ? four : nil
        }
        return [label ?? year, kindLabel].compactMap { $0 }.joined(separator: " · ")
    }

    var body: some View {
        NavigationLink(value: Route.title(title.ref)) {
            HStack(spacing: VeraSpace.md + VeraSpace.hair) {
                Color.clear
                    .frame(width: 40, height: 60)
                    .overlay { Art(url: veraGridPoster(title.art), maxPixelSize: 384, name: title.name) }
                    .clipped()
                    .background(Dx.placeholder)
                    .clipShape(RoundedRectangle(cornerRadius: VeraRadius.small))
                    .overlay(RoundedRectangle(cornerRadius: VeraRadius.small).strokeBorder(Dx.hairline))
                    .zoomSource(title.id)

                VStack(alignment: .leading, spacing: VeraSpace.hair) {
                    Text(title.name)
                        .veraFont(.card)
                        .foregroundStyle(Dx.text)
                        .lineLimit(1)
                    if !subtitle.isEmpty {
                        Text(subtitle)
                            .veraFont(.meta)
                            .foregroundStyle(Dx.muted)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                Image(systemName: "chevron.right")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Dx.muted)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.vertical, VeraSpace.sm)
            .frame(minHeight: 76)
            .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle(scale: 0.98))
        .simultaneousGesture(TapGesture().onEnded { onOpen() })
        .titleMenu(title)
    }
}

// MARK: - Quiet status banners

private struct SearchMissedBanner: View {
    var text: String
    var onRetry: () -> Void

    var body: some View {
        HStack(spacing: VeraSpace.sm) {
            Image(systemName: "wifi.slash")
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(Dx.muted)
                .accessibilityHidden(true)
            Text(text)
                .veraFont(.meta)
                .foregroundStyle(Dx.muted)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                VeraHaptics.tick()
                onRetry()
            } label: {
                Text("Try again")
                    .veraFont(.label)
                    .foregroundStyle(Dx.text)
                    .padding(.horizontal, VeraSpace.sm)
                    .frame(minHeight: VeraSize.touch)
                    .contentShape(.rect)
            }
            .buttonStyle(VeraPressStyle(scale: 0.96))
        }
        .padding(.horizontal, VeraSpace.gutter)
    }
}

private struct SearchHiddenWatchedBanner: View {
    var count: Int
    var onShow: () -> Void

    var body: some View {
        Button {
            VeraHaptics.tick()
            onShow()
        } label: {
            HStack(spacing: VeraSpace.sm) {
                Image(systemName: "eye.slash")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(Dx.quiet)
                    .accessibilityHidden(true)
                Text("\(count.formatted()) you've watched \(count == 1 ? "is" : "are") hidden · Show")
                    .veraFont(.meta)
                    .foregroundStyle(Dx.quiet)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, VeraSpace.gutter)
            .frame(minHeight: VeraSize.touch)
            .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle(scale: 0.98))
    }
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
