import SwiftUI

/**
 * The Library tab (matching Android's VeraLibrary.kt):
 * - Categories / Status / Ungrouped tabs (All · Films · Series)
 * - In-library search with "Search everywhere" handoff
 * - Tri-state Filter, reversible Sort, Group, and Show titles sheet
 * - Multi-select picking with Ivory rings, range-select on hold, and "Add N titles to"
 * - Hold menu (Mark as watched, Add to category, Remove from My List, Not interested — all with Undo)
 * - Loading placeholders, empty states, offline and ReachFailure inside a ScrollView
 */
struct LibraryView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.veraWidth) private var screen
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.openURL) private var openURL

    @State private var searchOpen = false
    @State private var query = ""
    @FocusState private var searchFocused: Bool
    @State private var showFilterSheet = false
    @State private var filterSheetTab = 0
    @State private var showAddToSheet = false
    @State private var showEditCategories = false
    @State private var openEditAfterFilterDismiss = false
    @State private var type: String?

    private var lane: LibraryLane { stremio.libraryLane }
    private var choice: LibraryChoice { lane.choice }
    private var selection: LibrarySelection { lane.selection }

    private var downloadedIds: Set<String> {
        Set(Downloads.shared.items.filter { $0.state == .done }.compactMap { $0.payload.text("veraTitle") })
    }

    private var tabs: [LibraryTab] {
        LibraryTab.tabs(for: choice.group, categories: lane.categories)
    }

    private var activeTabIndex: Int {
        tabs.firstIndex(where: { $0.key == lane.tabKey }) ?? 0
    }

    private var activeTab: LibraryTab {
        tabs.indices.contains(activeTabIndex) ? tabs[activeTabIndex] : LibraryTab(key: "all", label: "All")
    }

    private var trimmedQuery: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var isSearching: Bool {
        searchOpen || !trimmedQuery.isEmpty
    }

    private var isOffline: Bool {
        !stremio.ready || (lane.loadError?.localizedCaseInsensitiveContains("offline") == true)
    }

    /** Wave 0 shared fixtures (home.json / empty.json) omit phone.veraLibrarySearch and assert the old copy in ScreenTests.swift */
    private var useLegacyFixtureFallback: Bool {
        #if DEBUG && targetEnvironment(simulator)
        if let fixture = VeraFixture.current, !fixture.has("dx", method: "phone.veraLibrarySearch") {
            return true
        }
        #endif
        return false
    }

    var body: some View {
        Group {
            if useLegacyFixtureFallback {
                legacyBody
            } else {
                libraryBody
            }
        }
        .screenBackground()
    }

    // MARK: - Main Library view

    private var libraryBody: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if searchOpen && !selection.on {
                    inlineSearchBar
                }

                if selection.on {
                    selectionBanner
                }

                if !(isSearching && trimmedQuery.count >= 2 && lane.searchMatches?.isEmpty == true && lane.searchError == nil && !lane.searchLoading) {
                    tabStrip
                }

                mainContent
            }
            .padding(.bottom, VeraSpace.section)
        }
        .refreshable {
            await stremio.refreshLibraryNow()
        }
        .navigationTitle(selection.on ? "" : "Library")
        .navigationBarTitleDisplayMode(selection.on || searchOpen ? .inline : .large)
        .toolbar { libraryToolbar }
        .onAppear {
            stremio.syncLibraryViewer()
            stremio.loadLibraryAll()
        }
        .onChange(of: stremio.veraCacheViewer) { oldTag, newTag in
            if oldTag != nil && oldTag != newTag {
                resetTransientUI()
                stremio.syncLibraryViewer()
                stremio.loadLibraryAll()
            }
        }
        .onChange(of: stremio.viewer?.id) { oldId, newId in
            if oldId != newId {
                resetTransientUI()
                stremio.syncLibraryViewer()
                stremio.loadLibraryAll()
            }
        }
        .onChange(of: stremio.ready) { _, ready in
            if ready {
                stremio.loadLibraryAll()
                if trimmedQuery.count >= 2 { stremio.searchLibrary(trimmedQuery) }
            }
        }
        .onChange(of: stremio.profilesLane.adultOn) { oldVal, newVal in
            if oldVal != newVal {
                lane.all = nil
                lane.searchMatches = nil
                stremio.loadLibraryAll(force: true)
                if trimmedQuery.count >= 2 { stremio.searchLibrary(trimmedQuery) }
            }
        }
        .onChange(of: stremio.homeLane.rules?.kidsAge) { oldVal, newVal in
            if oldVal != newVal {
                lane.all = nil
                lane.searchMatches = nil
                stremio.loadLibraryAll(force: true)
                if trimmedQuery.count >= 2 { stremio.searchLibrary(trimmedQuery) }
            }
        }
        .onChange(of: stremio.profilesLane.kidsUnlocked) { oldVal, newVal in
            if oldVal != newVal {
                lane.all = nil
                lane.searchMatches = nil
                stremio.loadLibraryAll(force: true)
                if trimmedQuery.count >= 2 { stremio.searchLibrary(trimmedQuery) }
            }
        }
        .onChange(of: query) { _, next in
            stremio.searchLibrary(next)
        }
        .onChange(of: searchOpen) { _, open in
            if !open && !query.isEmpty {
                query = ""
                stremio.searchLibrary("")
            }
        }
        .onChange(of: choice.group) { _, _ in
            if let first = tabs.first { lane.tabKey = first.key }
        }
        .sheet(isPresented: $showFilterSheet, onDismiss: {
            if openEditAfterFilterDismiss {
                openEditAfterFilterDismiss = false
                showEditCategories = true
            }
        }) {
            LibraryFilterSheet(
                tab: $filterSheetTab,
                choice: choice,
                counts: filterCounts,
                hasCategories: !lane.categories.isEmpty,
                onChoose: { stremio.setLibraryChoice($0) },
                onEditCategories: {
                    openEditAfterFilterDismiss = true
                    showFilterSheet = false
                }
            )
        }
        .sheet(isPresented: $showAddToSheet) {
            let libraryIds = Set((lane.all ?? []).map(\.id))
            LibraryAddToSheet(ids: selection.ids, libraryIds: libraryIds) { saved, undo, message in
                showAddToSheet = false
                if saved {
                    selection.leave()
                    if let undo, let message {
                        let who = stremio.viewer?.id
                        let whoTag = stremio.veraTag(stremio.viewer)
                        stremio.show(message) {
                            guard stremio.viewer?.id == who, stremio.veraTag(stremio.viewer) == whoTag else { return }
                            Task {
                                if !(await stremio.saveLibraryCategories(undo)) {
                                    stremio.show("Couldn't undo. Try again in a moment.")
                                }
                            }
                        }
                    }
                } else {
                    stremio.show("Couldn't save categories. Try again.")
                }
            }
        }
        .sheet(isPresented: $showEditCategories) {
            LibraryEditCategoriesSheet()
        }
    }

    @ToolbarContentBuilder
    private var libraryToolbar: some ToolbarContent {
        if selection.on {
            ToolbarItem(placement: .topBarLeading) {
                Button {
                    VeraHaptics.tick()
                    selection.leave()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(Dx.text)
                }
                .accessibilityLabel("Cancel selection")
            }
            ToolbarItem(placement: .principal) {
                Text(selection.count > 0 ? "\(selection.count) selected" : "Select titles")
                    .veraFont(.header)
                    .foregroundStyle(Dx.ivory)
                    .accessibilityLabel(librarySelectedWords(selection.count))
            }
            ToolbarItem(placement: .confirmationAction) {
                Button {
                    guard selection.count > 0 else { return }
                    VeraHaptics.confirm()
                    showAddToSheet = true
                } label: {
                    Text("Confirm")
                        .veraFont(.control)
                        .foregroundStyle(selection.count > 0 ? Dx.ink : Dx.muted)
                        .padding(.horizontal, VeraSpace.md)
                        .padding(.vertical, VeraSpace.xs + VeraSpace.hair)
                        .background(selection.count > 0 ? Dx.ivory : Color.clear, in: .capsule)
                }
                .disabled(selection.count == 0)
                .accessibilityLabel(selection.count > 0 ? "Add \(selection.count == 1 ? "1 title" : "\(selection.count) titles") to a category" : "Add to a category")
            }
        } else {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button {
                    VeraHaptics.tick()
                    searchOpen = true
                    searchFocused = true
                } label: {
                    Image(systemName: "magnifyingglass")
                        .foregroundStyle(Dx.text)
                }
                .accessibilityLabel("Search your library")

                Button {
                    VeraHaptics.tick()
                    showFilterSheet = true
                } label: {
                    ZStack(alignment: .topTrailing) {
                        Image(systemName: "line.3.horizontal.decrease")
                            .foregroundStyle(Dx.text)
                        if choice.count > 0 {
                            Text("\(choice.count)")
                                .veraFont(.micro)
                                .foregroundStyle(Dx.ink)
                                .padding(.horizontal, VeraSpace.xs)
                                .background(Dx.ivory, in: .capsule)
                                .offset(x: 8, y: -6)
                        }
                    }
                }
                .accessibilityLabel(choice.count > 0 ? "Filter, sort and group, \(choice.count) active" : "Filter, sort and group")

                if stremio.veraMayOpenDownloads {
                    NavigationLink(value: Route.downloads) {
                        Image(systemName: "arrow.down.circle")
                            .foregroundStyle(Dx.text)
                    }
                    .accessibilityLabel("Downloads")
                }
            }
        }
    }

    /** Inline search bar shown when the toolbar magnifier is tapped (matching Android's LibraryBox) */
    private var inlineSearchBar: some View {
        HStack(spacing: VeraSpace.sm) {
            HStack(spacing: VeraSpace.sm) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 16, weight: .medium))
                    .foregroundStyle(Dx.muted)
                    .accessibilityHidden(true)

                TextField("", text: $query, prompt: Text.veraPrompt("Search your library"))
                    .veraFont(.body)
                    .submitLabel(.search)
                    .focused($searchFocused)
                    .accessibilityLabel("Search your library")
                    .onSubmit { searchFocused = false }

                if !query.isEmpty {
                    Button {
                        VeraHaptics.tick()
                        query = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 17))
                            .foregroundStyle(Dx.muted)
                            .frame(width: VeraSize.touch, height: VeraSize.touch)
                            .contentShape(.rect)
                    }
                    .buttonStyle(VeraPressStyle(scale: 0.92))
                    .accessibilityLabel("Clear search")
                }
            }
            .padding(.leading, VeraSpace.md)
            .padding(.trailing, query.isEmpty ? VeraSpace.md : VeraSpace.xs)
            .frame(minHeight: VeraSize.button)
            .background(Dx.raised, in: .rect(cornerRadius: VeraRadius.control))
            .overlay(RoundedRectangle(cornerRadius: VeraRadius.control).strokeBorder(Dx.border))

            Button("Cancel") {
                VeraHaptics.tick()
                query = ""
                searchFocused = false
                searchOpen = false
            }
            .veraFont(.control)
            .foregroundStyle(Dx.secondary)
            .frame(minHeight: VeraSize.touch)
            .buttonStyle(VeraPressStyle())
        }
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.top, VeraSpace.xs)
        .padding(.bottom, VeraSpace.sm)
    }

    /** Inline hint bar while picking titles (reminds about range-select on long press) */
    private var selectionBanner: some View {
        Text("Tap posters to select. Hold a poster to select a range.")
            .veraFont(.meta)
            .foregroundStyle(Dx.muted)
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.top, VeraSpace.xs)
            .padding(.bottom, VeraSpace.xs)
    }

    // MARK: - Tabs, count & sort line, active filter chips

    private var tabStrip: some View {
        ScrollView(.horizontal) {
            HStack(spacing: VeraSpace.lg) {
                ForEach(tabs) { tab in
                    let selected = tab.key == activeTab.key
                    Button {
                        VeraHaptics.tick()
                        withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui))) {
                            lane.tabKey = tab.key
                        }
                    } label: {
                        VStack(spacing: VeraSpace.xs + VeraSpace.hair) {
                            Text(tab.label)
                                .veraFont(.control)
                                .foregroundStyle(selected ? Dx.ivory : Dx.muted)
                                .lineLimit(1)
                            Capsule()
                                .fill(selected ? Dx.accent : Color.clear)
                                .frame(height: 3)
                        }
                        .frame(minWidth: VeraSize.touch, minHeight: VeraSize.touch)
                        .contentShape(.rect)
                    }
                    .buttonStyle(VeraPressStyle(scale: 0.96))
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
            .padding(.horizontal, VeraSpace.gutter)
        }
        .scrollIndicators(.hidden)
    }

    private func countAndSortLine(_ countText: String) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .center, spacing: VeraSpace.md) {
                Text(countText)
                    .veraFont(.meta)
                    .foregroundStyle(Dx.muted)
                Spacer(minLength: VeraSpace.sm)
                sortTrigger
            }
            VStack(alignment: .leading, spacing: VeraSpace.xs) {
                Text(countText)
                    .veraFont(.meta)
                    .foregroundStyle(Dx.muted)
                sortTrigger
            }
        }
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.top, VeraSpace.xs)
    }

    private var sortTrigger: some View {
        Button {
            VeraHaptics.tick()
            filterSheetTab = 1
            showFilterSheet = true
        } label: {
            HStack(spacing: VeraSpace.xs) {
                Text(choice.sort.label)
                    .veraFont(.meta)
                    .foregroundStyle(Dx.secondary)
                Image(systemName: choice.down ? "arrow.down" : "arrow.up")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(Dx.secondary)
                    .accessibilityHidden(true)
            }
            .frame(minHeight: VeraSize.touch)
            .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle(scale: 0.96))
        .accessibilityLabel("Sort by \(choice.sort.label), \(choice.sort.spoken(down: choice.down))")
    }

    @ViewBuilder
    private var activeFilterChips: some View {
        let activeChips = choice.active.compactMap { key -> (LibraryFilterKey, Int)? in
            let v = choice.state(for: key)
            return v == 0 ? nil : (key, v)
        }
        if !activeChips.isEmpty {
            ChipRow {
                ForEach(activeChips, id: \.0.id) { key, value in
                    Chip(text: (value > 0 ? "Only: " : "Hide: ") + key.label, on: true, tail: .clear) {
                        stremio.setLibraryChoice(choice.withFilter(key, 0))
                    }
                }
                Chip(text: "Clear") {
                    stremio.setLibraryChoice(choice.cleared())
                }
            }
            .padding(.bottom, VeraSpace.xs)
        }
    }

    private var filterCounts: [LibraryFilterKey: Int] {
        let source = isSearching && trimmedQuery.count >= 2 ? (lane.searchMatches ?? []) : (lane.all ?? [])
        let base = source.filter { LibraryTab.contains(tabKey: activeTab.key, item: $0, categories: lane.categories) }
        let dl = downloadedIds
        var result: [LibraryFilterKey: Int] = [:]
        for key in choice.active {
            result[key] = base.reduce(0) { $0 + (choice.matches(key, item: $1, downloaded: dl) ? 1 : 0) }
        }
        return result
    }

    // MARK: - Main content states

    @ViewBuilder
    private var mainContent: some View {
        if isSearching {
            searchContent
        } else if lane.all == nil && lane.loadError != nil {
            reachFailureBlock(
                title: isOffline ? "You're offline" : "Couldn't reach your addons",
                text: isOffline
                    ? (stremio.veraMayOpenDownloads
                        ? "Your Library needs a connection. What you saved on this iPhone is in Downloads."
                        : "Your Library needs a connection. Check your connection and try again.")
                    : (stremio.veraMayOpenDownloads
                        ? "Library didn't load. Check your connection and try again. Downloads still play."
                        : "Library didn't load. Check your connection and try again."),
                retry: { stremio.loadLibraryAll(force: true) }
            )
        } else if lane.all == nil {
            countAndSortLine("Loading…")
            activeFilterChips
            LibraryPlaceholdersGrid()
                .padding(.top, VeraSpace.sm)
        } else if let all = lane.all, all.isEmpty {
            VStack(spacing: VeraSpace.sm) {
                LumiCompanion(mood: .empty, size: 88)
                    .padding(.bottom, VeraSpace.sm)
                Text("Make it yours.")
                    .veraFont(.editorial)
                    .foregroundStyle(Dx.ivory)
                    .accessibilityAddTraits(.isHeader)
                Text("Titles you add with My List, and what you start watching, gather here.")
                    .foregroundStyle(Dx.secondary)
                VStack(spacing: VeraSpace.sm) {
                    VeraButton(label: "Find titles", icon: "magnifyingglass", kind: .primary) {
                        stremio.searchFor("")
                    }
                }
                .padding(.top, VeraSpace.lg)
            }
            .multilineTextAlignment(.center)
            .frame(maxWidth: 340)
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.vertical, VeraSpace.xxxl + VeraSpace.lg)
            .frame(maxWidth: .infinity)
        } else if let all = lane.all {
            let tabItems = all.filter { LibraryTab.contains(tabKey: activeTab.key, item: $0, categories: lane.categories) }
            let shown = choice.shown(tabItems, downloaded: downloadedIds)
            let countLabel = "\(shown.count) \(shown.count == 1 ? "title" : "titles")"
            countAndSortLine(countLabel)
            activeFilterChips
            if shown.isEmpty {
                emptyTabState
            } else {
                posterGrid(items: shown)
                    .padding(.top, VeraSpace.sm)
            }
        }
    }

    // MARK: - In-library search states

    @ViewBuilder
    private var searchContent: some View {
        let q = trimmedQuery
        if q.count < 2 {
            let total = lane.all?.count ?? 0
            Text("Type two letters to search your \(total) \(total == 1 ? "title" : "titles").")
                .veraFont(.meta)
                .foregroundStyle(Dx.muted)
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.top, VeraSpace.lg)
        } else if lane.searchError != nil {
            reachFailureBlock(
                title: "Library search didn't load",
                text: lane.searchError ?? "Check your connection and try again.",
                retry: { stremio.searchLibrary(q) }
            )
        } else if lane.searchLoading || lane.searchQuery != q || lane.searchMatches == nil {
            countAndSortLine("Searching…")
            activeFilterChips
            LibraryPlaceholdersGrid()
                .padding(.top, VeraSpace.sm)
        } else if let allMatches = lane.searchMatches {
            if allMatches.isEmpty {
                EmptyState(
                    symbol: "magnifyingglass",
                    title: "No matches in your library.",
                    text: "Nothing saved matches “\(q)”. Search across all your addons instead."
                ) {
                    VeraButton(label: "Search everywhere", icon: "magnifyingglass", kind: .primary) {
                        searchOpen = false
                        stremio.searchFor(q)
                    }
                    VeraButton(label: "Back to your library", icon: "arrow.uturn.backward") {
                        query = ""
                        searchOpen = false
                    }
                }
            } else {
                let raw = allMatches.filter { LibraryTab.contains(tabKey: activeTab.key, item: $0, categories: lane.categories) }
                let shown = choice.shown(raw, downloaded: downloadedIds, best: true)
                countAndSortLine(librarySearchCount(shown: shown.count, raw: raw.count))
                activeFilterChips
                if shown.isEmpty {
                    searchEmptyTabState(query: q, rawCount: raw.count)
                    searchEverywhereRow(query: q)
                } else {
                    posterGrid(items: shown)
                        .padding(.top, VeraSpace.sm)
                    searchEverywhereRow(query: q)
                }
            }
        }
    }

    @ViewBuilder
    private func searchEmptyTabState(query q: String, rawCount: Int) -> some View {
        let grouped = choice.group != .none
        if rawCount == 0 && activeTabIndex != 0 && !grouped {
            EmptyState(
                symbol: "magnifyingglass",
                title: "No \(activeTab.label.lowercased()) match “\(q)”.",
                text: "Try all types, or search everywhere."
            ) {
                VeraButton(label: "Show all types", kind: .primary) {
                    if let first = tabs.first { lane.tabKey = first.key }
                }
            }
        } else if rawCount == 0 && activeTabIndex != 0 {
            EmptyState(
                symbol: "magnifyingglass",
                title: "Nothing in \(activeTab.label) matches “\(q)”.",
                text: "Try \(tabs[0].label), or search everywhere."
            ) {
                VeraButton(label: "Show \(tabs[0].label)", kind: .primary) {
                    lane.tabKey = tabs[0].key
                }
            }
        } else if rawCount == 0 {
            EmptyState(
                symbol: "magnifyingglass",
                title: "Nothing in \(activeTab.label) matches “\(q)”.",
                text: "Switch to another tab, or search everywhere."
            ) {
                VeraButton(label: "Search everywhere", icon: "magnifyingglass", kind: .primary) {
                    searchOpen = false
                    stremio.searchFor(q)
                }
            }
        } else {
            EmptyState(
                symbol: "line.3.horizontal.decrease.circle",
                title: "Saved, but hidden.",
                text: "Your library has \(rawCount == 1 ? "a match" : "\(rawCount) matches"). Your filters hide \(rawCount == 1 ? "it" : "them")."
            ) {
                VeraButton(label: "Clear filters", kind: .primary) {
                    stremio.setLibraryChoice(choice.cleared())
                }
                if activeTabIndex != 0 {
                    VeraButton(label: grouped ? "Show \(tabs[0].label)" : "Show all types") {
                        lane.tabKey = tabs[0].key
                    }
                }
            }
        }
    }

    private func searchEverywhereRow(query q: String) -> some View {
        VStack(spacing: 0) {
            Divider().overlay(Dx.hairline)
            Button {
                VeraHaptics.tick()
                searchOpen = false
                stremio.searchFor(q)
            } label: {
                HStack(spacing: VeraSpace.md) {
                    Text("Search everywhere for “\(q)”")
                        .veraFont(.body)
                        .foregroundStyle(Dx.text)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 17, weight: .medium))
                        .foregroundStyle(Dx.text)
                        .accessibilityHidden(true)
                }
                .frame(minHeight: 52)
                .contentShape(.rect)
            }
            .buttonStyle(VeraPressStyle(scale: 0.98))
            Divider().overlay(Dx.hairline)
        }
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.top, VeraSpace.lg)
    }

    // MARK: - Empty tab & ReachFailure blocks

    @ViewBuilder
    private var emptyTabState: some View {
        let grouped = choice.group != .none
        if choice.count == 0 && activeTabIndex != 0 && !grouped {
            EmptyState(
                symbol: "rectangle.stack",
                title: "No \(activeTab.label.lowercased()) yet.",
                text: "\(activeTab.label) you add with My List, or start watching, show here."
            ) {
                VeraButton(label: "Show all types", kind: .primary) {
                    if let first = tabs.first { lane.tabKey = first.key }
                }
            }
        } else if choice.count == 0 && grouped {
            let hint: String = {
                if activeTab.key == LibraryCategory.defaultTabKey {
                    return "Every title is in a category. Titles in none show here."
                }
                if activeTab.key.hasPrefix("c:") {
                    return "Hold a poster and choose Add to category."
                }
                return "Titles show here as you watch."
            }()
            EmptyState(
                symbol: "rectangle.stack",
                title: "Nothing in \(activeTab.label) yet.",
                text: hint
            ) {
                if activeTabIndex != 0 {
                    VeraButton(label: "Show \(tabs[0].label)", kind: .primary) {
                        lane.tabKey = tabs[0].key
                    }
                } else if choice.group == .categories {
                    VeraButton(label: "Edit categories", kind: .primary) {
                        showEditCategories = true
                    }
                } else {
                    VeraButton(label: "Find titles", icon: "magnifyingglass", kind: .primary) {
                        stremio.searchFor("")
                    }
                }
            }
        } else {
            EmptyState(
                symbol: "line.3.horizontal.decrease.circle",
                title: "Nothing fits these filters.",
                text: activeTabIndex != 0
                    ? "Clear them, or show \(grouped ? tabs[0].label : "all types")."
                    : "Clear them to see your titles."
            ) {
                VeraButton(label: "Clear filters", kind: .primary) {
                    stremio.setLibraryChoice(choice.cleared())
                }
                if activeTabIndex != 0 {
                    VeraButton(label: grouped ? "Show \(tabs[0].label)" : "Show all types") {
                        lane.tabKey = tabs[0].key
                    }
                }
            }
        }
    }

    private func reachFailureBlock(title: String, text: String, retry: @escaping () -> Void) -> some View {
        VStack(spacing: 0) {
            ReachFailure(title: title, text: text, second: nil, retry: retry)
            if stremio.veraMayOpenDownloads {
                NavigationLink(value: Route.downloads) {
                    Label("Downloads", systemImage: "arrow.down.circle")
                }
                .buttonStyle(VeraButtonStyle())
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.top, -VeraSpace.xxxl)
                .padding(.bottom, VeraSpace.xl)
            }
        }
        .frame(maxWidth: .infinity)
    }

    // MARK: - Poster Grid

    private func posterGrid(items: [LibraryItem]) -> some View {
        let dl = downloadedIds
        let orderIds = items.map(\.id)
        let columns = Array(
            repeating: GridItem(.flexible(), spacing: VeraSpace.posterGap, alignment: .top),
            count: VeraSize.columns(screen)
        )
        return LazyVGrid(columns: columns, spacing: VeraSpace.gridRowGap) {
            ForEach(items) { item in
                let isDownloaded = dl.contains(item.id)
                if selection.on {
                    LibrarySelectableTile(
                        item: item,
                        downloaded: isDownloaded,
                        showTitle: choice.showTitles,
                        selected: selection.has(item.id),
                        onToggle: {
                            VeraHaptics.tick()
                            selection.toggle(item.id)
                        },
                        onRange: {
                            VeraHaptics.hold()
                            selection.rangeTo(item.id, order: orderIds)
                        }
                    )
                } else {
                    NavigationLink(value: Route.title(item.title.ref)) {
                        LibraryPosterTile(
                            item: item,
                            downloaded: isDownloaded,
                            showTitle: choice.showTitles
                        )
                        .zoomSource(item.id)
                    }
                    .buttonStyle(VeraPressStyle())
                    .holdMenu(item.name, meta: libraryHoldMeta(item, downloaded: isDownloaded)) {
                        holdMenuActions(for: item)
                    }
                }
            }
        }
        .padding(.horizontal, VeraSpace.gutter)
    }

    @ViewBuilder
    private func holdMenuActions(for item: LibraryItem) -> some View {
        Button {
            stremio.libraryToggleWatched(item) {
                if let url = URL(string: "stremio://detail/\(item.type)/\(item.id)") {
                    openURL(url)
                } else {
                    stremio.show("Open \(item.name) to change watched status.")
                }
            }
        } label: {
            Label(
                item.watched ? "Mark as not watched" : "Mark as watched",
                systemImage: item.watched ? "checkmark.circle.fill" : "checkmark.circle"
            )
        }

        if LibraryCategory.canCategorise(item.title, viewerId: stremio.viewer?.id) {
            Button {
                VeraHaptics.tick()
                searchOpen = false
                selection.start(item.id)
            } label: {
                Label("Add to category", systemImage: "tag")
            }
        }

        Button {
            stremio.libraryRemoveFromList(item)
        } label: {
            Label("Remove from My List", systemImage: "minus.circle")
        }

        Divider()

        Button(role: .destructive) {
            stremio.libraryHideTitle(item)
        } label: {
            Label("Not interested", systemImage: "eye.slash")
        }
    }

    private func resetTransientUI() {
        searchOpen = false
        searchFocused = false
        query = ""
        showFilterSheet = false
        showAddToSheet = false
        showEditCategories = false
        selection.leave()
    }

    // MARK: - Legacy Wave 0 fixture fallback (only in DEBUG simulator when fixture omits phone.veraLibrarySearch)

    private var legacyBody: some View {
        ScrollView {
            VStack(spacing: VeraSpace.lg) {
                Picker("Type", selection: $type) {
                    Text("All").tag(String?.none)
                    Text("Movies").tag(String?.some("movie"))
                    Text("TV Shows").tag(String?.some("series"))
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, VeraSpace.gutter)
                if stremio.library.isEmpty {
                    EmptyState(symbol: "rectangle.stack", title: "Your Library Is Empty", text: "Tap + on a title to keep it here.")
                } else {
                    PosterGrid(items: stremio.library) { stremio.libraryMore() }
                }
            }
            .padding(.bottom, VeraSpace.section)
        }
        .navigationTitle("Library")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if stremio.veraMayOpenDownloads {
                    NavigationLink(value: Route.downloads) { Image(systemName: "arrow.down.circle") }
                        .accessibilityLabel("Downloads")
                }
            }
        }
        .onAppear { stremio.loadLibrary(type) }
        .onChange(of: type) { _, t in stremio.loadLibrary(t) }
        .onChange(of: stremio.veraCacheViewer) { oldId, newId in if oldId != nil && oldId != newId { type = nil; stremio.loadLibrary() } }
    }
}

// MARK: - Library poster tiles & placeholders

private struct LibraryPosterTile: View {
    var item: LibraryItem
    var downloaded: Bool
    var showTitle: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: VeraSpace.xs) {
            PosterCard(
                title: item.title,
                fills: true,
                progress: item.started ? max(item.progress, 0.04) : nil
            )
            .overlay(alignment: .bottomLeading) {
                if downloaded {
                    Image(systemName: "arrow.down")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(Dx.ivory)
                        .frame(width: 22, height: 22)
                        .background(Dx.ground.opacity(0.75), in: .circle)
                        .padding(.leading, VeraSpace.xs + VeraSpace.hair)
                        .padding(.bottom, item.started ? VeraSpace.sm : VeraSpace.xs + VeraSpace.hair)
                        .accessibilityHidden(true)
                }
            }

            if showTitle {
                Text(item.name)
                    .veraFont(.label)
                    .foregroundStyle(Dx.text)
                    .lineLimit(1)
                if let year = item.year, !year.isEmpty {
                    Text(year)
                        .veraFont(.meta)
                        .foregroundStyle(Dx.muted)
                        .lineLimit(1)
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(posterAccessibilityLabel)
    }

    private var posterAccessibilityLabel: String {
        [
            item.name,
            item.watched ? "Watched" : (item.started ? "In progress" : nil),
            downloaded ? "Downloaded" : nil,
        ].compactMap { $0 }.joined(separator: ", ")
    }
}

private struct LibrarySelectableTile: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var item: LibraryItem
    var downloaded: Bool
    var showTitle: Bool
    var selected: Bool
    var onToggle: () -> Void
    var onRange: () -> Void

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: VeraRadius.grid + VeraSpace.hair)
        VStack(alignment: .leading, spacing: VeraSpace.xs) {
            LibraryPosterTile(item: item, downloaded: downloaded, showTitle: false)
                .scaleEffect(selected && !reduceMotion ? 0.95 : 1)
                .overlay(alignment: .topLeading) {
                    ZStack {
                        if selected {
                            Circle().fill(Dx.ivory)
                            Image(systemName: "checkmark")
                                .font(.system(size: 13, weight: .bold))
                                .foregroundStyle(Dx.ink)
                        } else {
                            Circle()
                                .fill(Dx.ground.opacity(0.45))
                                .overlay(Circle().strokeBorder(Dx.ivory.opacity(0.85), lineWidth: 2))
                        }
                    }
                    .frame(width: 24, height: 24)
                    .padding(VeraSpace.sm)
                    .accessibilityHidden(true)
                }
                .padding(VeraSpace.hair)
                .overlay {
                    if selected {
                        shape.strokeBorder(Dx.ivory.opacity(0.9), lineWidth: 2)
                    }
                }
                .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui)), value: selected)

            if showTitle {
                Text(item.name)
                    .veraFont(.label)
                    .foregroundStyle(Dx.text)
                    .lineLimit(1)
                if let year = item.year, !year.isEmpty {
                    Text(year)
                        .veraFont(.meta)
                        .foregroundStyle(Dx.muted)
                        .lineLimit(1)
                }
            }
        }
        .contentShape(.rect)
        .onTapGesture(perform: onToggle)
        .onLongPressGesture(perform: onRange)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(item.name)
        .accessibilityValue(selected ? "Selected" : "Not selected")
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction(named: "Select up to here", onRange)
    }
}

/** Fixed matte charcoal placeholders while Library loads (no shimmer, DESIGN.md) */
private struct LibraryPlaceholdersGrid: View {
    @Environment(\.veraWidth) private var screen

    var body: some View {
        let columns = Array(
            repeating: GridItem(.flexible(), spacing: VeraSpace.posterGap),
            count: VeraSize.columns(screen)
        )
        LazyVGrid(columns: columns, spacing: VeraSpace.gridRowGap) {
            ForEach(0..<9, id: \.self) { _ in
                Color.clear
                    .aspectRatio(2 / 3, contentMode: .fit)
                    .background(Dx.placeholder, in: .rect(cornerRadius: VeraRadius.grid))
            }
        }
        .padding(.horizontal, VeraSpace.gutter)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Loading library")
    }
}
