import SwiftUI

/**
 * Typed search results: Top Result, people & genre shortcuts, type tabs, filter & sort bar,
 * active filter chips, results grid, typo help ("Close to"), empty, loading, and ReachFailure.
 */
struct SearchTypedView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.veraWidth) private var screen
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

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
        var name: String
        var icon: String
        var route: Route
        var id: String { name }
    }

    private var visiblePeople: [SearchPersonShortcut] { lane.visiblePeople }
    private var genreShortcuts: [GenreShortcutRowItem] {
        let kinds: [(type: String, label: String, icon: String)] = [(type: "movie", label: "films", icon: "film"), (type: "series", label: "series", icon: "tv")]
        var rows: [GenreShortcutRowItem] = []
        for genre in lane.matchingGenres {
            for kind in kinds {
                let name: String = "\(genre.name) \(kind.label)"
                guard let to = genreRoute(genre.name, type: kind.type, name: name) else { continue }
                rows.append(GenreShortcutRowItem(name: name, icon: kind.icon, route: to))
            }
        }
        return rows
    }

    /** The genre's own grid; without the engine an addon's list with it, if there is one */
    private func genreRoute(_ genre: String, type: String, name: String) -> Route? {
        if VeraShared.shared.isHere { return .mood(id: SearchGenreLink(type: type, name: genre).text) }
        return SearchLane.genreDiscoverLink(from: stremio.allRows, type: type, genre: genre).map { .browse(link: $0, name: name) }
    }

    private var hasShortcuts: Bool { !visiblePeople.isEmpty || !genreShortcuts.isEmpty }

    // (all of it without what was hidden or marked watched a moment ago, here or on another tab)
    private var shownTop: FoundTitle? { page?.top.flatMap { stays($0.title) ? $0 : nil } }
    private var shownTitles: [FoundTitle] { (page?.titles ?? []).filter { stays($0.title) } }
    private var shownCloseTo: [Title] { lane.closeTo.filter { SearchLane.stays($0, in: stremio.homeLane) } }
    private var shownFallbacks: [FoundTitle] {
        lane.fallbackSuggestions.filter { SearchLane.stays($0.title, in: stremio.homeLane) }
    }

    private func stays(_ title: Title) -> Bool {
        SearchLane.stays(title, in: stremio.homeLane, hideWatched: choices.hideWatched)
    }

    /** Hidden because they're watched: by the search's own answer, and those marked since */
    private var hiddenWatched: Int {
        let all: [FoundTitle] = (page?.titles ?? []) + [page?.top].compactMap { $0 }
        let since: Int = all.filter { SearchLane.stays($0.title, in: stremio.homeLane) && !stays($0.title) }.count
        return lane.shownHiddenWatched + since
    }

    private var shownCount: Int { (shownTop == nil ? 0 : 1) + shownTitles.count }
    private var hasActiveFilterOrType: Bool { choices.count > 0 || choices.type != "all" }

    private var isInitialLoading: Bool {
        if lane.sharedPending { return true }
        guard let found else { return true }
        return found.state == .loading && found.titles.isEmpty && !hasShortcuts
    }

    private var isFailed: Bool {
        found?.state == .failed
    }

    private var isAllHiddenOnAllTab: Bool {
        guard let found, found.state == .results, !found.holding, page != nil else { return false }
        return shownCount == 0 && !hasActiveFilterOrType
    }

    private var isTrueEmpty: Bool {
        !hasShortcuts && (found?.state == .empty || isAllHiddenOnAllTab)
    }

    private var isFilteredOut: Bool {
        guard let found, found.state == .results, !found.titles.isEmpty, !found.holding, page != nil else { return false }
        return shownCount == 0 && hasActiveFilterOrType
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
        LazyVStack(alignment: .leading, spacing: 0, pinnedViews: [.sectionHeaders]) {
            if found?.noneMatch == true, !isAllHiddenOnAllTab {
                VStack(alignment: .leading, spacing: VeraSpace.hair) {
                    Text("No titles called “\(words)”")
                        .veraFont(.header)
                        .foregroundStyle(Dx.ivory)
                    Text("Other results from your addons" + (found?.notice.map { " · \($0)" } ?? ""))
                        .veraFont(.meta)
                        .foregroundStyle(Dx.muted)
                }
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.top, VeraSpace.md)
                .padding(.bottom, VeraSpace.xs)
            }

            if let top = shownTop {
                SearchTopResultCard(item: top, onOpen: { onOpenTitle(top.title) })
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.top, VeraSpace.xs)
                    .padding(.bottom, VeraSpace.sm)
            }

            if hasShortcuts {
                VStack(spacing: 0) {
                    ForEach(genreShortcuts) { item in
                        NavigationLink(value: item.route) {
                            SearchShortcutRowContent(
                                title: item.name,
                                subtitle: "Browse all of them",
                                icon: item.icon,
                                person: nil
                            )
                        }
                        .buttonStyle(VeraPressStyle(scale: 0.98))
                        .accessibilityElement(children: .combine)
                    }
                    ForEach(visiblePeople) { person in
                        NavigationLink(value: Route.person(PersonRef(person))) {
                            SearchShortcutRowContent(
                                title: person.name,
                                subtitle: "\(person.role) · Browse titles",
                                icon: "person.fill",
                                person: person
                            )
                        }
                        .buttonStyle(VeraPressStyle(scale: 0.98))
                        .simultaneousGesture(TapGesture().onEnded { onOpenPerson(person) })
                        .accessibilityElement(children: .combine)
                    }
                }
                .padding(.bottom, VeraSpace.xs)
            }

            Section {
                VStack(alignment: .leading, spacing: 0) {
                    if !isFilteredOut {
                        countAndSortRow
                    }

                    activeChips

                    if let missed = found?.missed {
                        SearchMissedBanner(text: missed, onRetry: onRetry)
                    }

                    if let notice = found?.notice, found?.noneMatch != true {
                        Text(notice)
                            .veraFont(.meta)
                            .foregroundStyle(Dx.quiet)
                            .padding(.horizontal, VeraSpace.gutter)
                            .padding(.bottom, VeraSpace.sm)
                    }

                    if hiddenWatched > 0 {
                        SearchHiddenWatchedBanner(count: hiddenWatched) {
                            var next = choices
                            next.hideWatched = false
                            lane.updateChoices(next)
                        }
                    }

                    if isFilteredOut {
                        filteredOutView
                    } else if found?.state == .empty || isAllHiddenOnAllTab {
                        if !shownCloseTo.isEmpty {
                            searchSectionHead("Close to “\(words)”")
                            ForEach(shownCloseTo) { title in
                                SearchTitleRow(title: title, kindLabel: title.type == "movie" ? "Film" : "Series", label: nil) {
                                    onOpenTitle(title)
                                }
                            }
                        }
                    } else if !shownTitles.isEmpty {
                        LazyVGrid(
                            columns: Array(repeating: GridItem(.flexible(), spacing: VeraSpace.posterGap, alignment: .top), count: VeraSize.columns(screen)),
                            spacing: VeraSpace.gridRowGap
                        ) {
                            ForEach(shownTitles) { item in
                                cell(item)
                            }
                        }
                        .padding(.horizontal, VeraSpace.gutter)
                        .padding(.top, VeraSpace.xs)
                    } else if page == nil && found?.state == .results {
                        Loading(text: "Searching…")
                    }

                    if let found, found.waiting, shownCount > 0 {
                        Text(found.aiWaiting ? "AI Search is still looking…" : "Still searching…")
                            .veraFont(.meta)
                            .foregroundStyle(Dx.quiet)
                            .padding(.horizontal, VeraSpace.gutter)
                            .padding(.top, VeraSpace.lg)
                    }
                }
            } header: {
                typeBar
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Dx.ground)
            }
        }
    }

    private func cell(_ item: FoundTitle) -> some View {
        let line: String = [item.label, item.shortYear].compactMap { $0 }.joined(separator: " · ")
        return SearchPosterCell(
            title: stremio.homeLane.effectiveTitle(item.title),
            line: line.isEmpty ? nil : line,
            badge: choices.type == "all" ? item.allTabBadge : nil,
            openVideoId: item.openVideoId
        ) {
            onOpenTitle(item.title)
        }
    }

    // MARK: - Type tabs + Filter button

    private var typeBar: some View {
        HStack(spacing: 0) {
            SearchTypeTabs(types: lane.visibleTypes, chosen: choices.type) { type in
                var next = choices
                next.type = type
                lane.updateChoices(next)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            SearchFilterButton(count: choices.count) { onOpenSheet(.filter) }
                .padding(.trailing, VeraSpace.sm)
        }
    }

    // MARK: - Count + Sort line

    private var countAndSortRow: some View {
        let count: Int = shownCount
        return SearchCountLine(
            count: lane.isSearchingTitles ? "Searching…" : "\(count.formatted()) \(count == 1 ? "title" : "titles")",
            sort: choices.sortLabel,
            spoken: "Sort: \(choices.sortLabel)"
        ) {
            onOpenSheet(.sort)
        }
    }

    // MARK: - Active filter chips

    private var activeChips: some View {
        let on = lane.activeChips
        return SearchChoiceChips(
            chips: on.map { (id: $0.id, label: $0.label) },
            onRemove: { id in
                if let chip = on.first(where: { $0.id == id }) { lane.updateChoices(chip.without) }
            },
            onClear: { lane.updateChoices(choices.withoutFilters) }
        )
    }

    // MARK: - True empty + typo help ("Close to")

    private var emptyView: some View {
        VStack(alignment: .leading, spacing: 0) {
            if found?.noAddons == true {
                EmptyState(
                    symbol: "magnifyingglass",
                    title: "No search addons here.",
                    text: "None of this profile's addons can search."
                )
            } else {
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

                if !shownCloseTo.isEmpty {
                    searchSectionHead("Close to “\(words)”")
                    ForEach(shownCloseTo) { title in
                        SearchTitleRow(title: title, kindLabel: title.type == "movie" ? "Film" : "Series", label: nil) {
                            onOpenTitle(title)
                        }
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

                let loose = shownFallbacks
                if !loose.isEmpty {
                    searchSectionHead("Without these filters")
                    ForEach(loose) { item in
                        SearchTitleRow(title: item.title, kindLabel: item.kindLabel, label: item.label, openVideoId: item.openVideoId) {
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

                let elsewhere = shownFallbacks
                if !elsewhere.isEmpty {
                    searchSectionHead("In other types")
                    ForEach(elsewhere) { item in
                        SearchTitleRow(title: item.title, kindLabel: item.kindLabel, label: item.label, openVideoId: item.openVideoId) {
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
        .zoomSource(title.id)
        .homeTitleMenu(title, videoId: item.ref().videoId, canMarkWatched: item.showsWatchedInHoldMenu)
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder
    private var actionLinks: some View {
        NavigationLink(value: Route.title(item.ref(play: true))) {
            Label("Play", systemImage: "play.fill")
        }
        .buttonStyle(VeraButtonStyle(kind: .primary, wide: true))
        .simultaneousGesture(TapGesture().onEnded { onOpen() })
        .accessibilityLabel("Play \(title.name)")

        NavigationLink(value: Route.title(item.ref())) {
            Label("More Info", systemImage: "info.circle")
        }
        .buttonStyle(VeraButtonStyle(kind: .secondary, wide: true))
        .simultaneousGesture(TapGesture().onEnded { onOpen() })
        .accessibilityLabel("More info: \(title.name)")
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
    var openVideoId: String? = nil
    var onOpen: () -> Void

    private var targetVideoId: String? { openVideoId.flatMap { $0.isEmpty ? nil : $0 } }

    private var targetRef: TitleRef {
        TitleRef(type: title.type, id: title.id, name: title.name, videoId: targetVideoId)
    }

    private var subtitle: String {
        let year = title.year.flatMap { y -> String? in
            let four = String(y.prefix(4))
            return four.count == 4 && four.allSatisfy(\.isNumber) ? four : nil
        }
        return [label ?? year, kindLabel].compactMap { $0 }.joined(separator: " · ")
    }

    var body: some View {
        NavigationLink(value: Route.title(targetRef)) {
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
        .homeTitleMenu(title, videoId: targetVideoId, canMarkWatched: targetVideoId == nil)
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
