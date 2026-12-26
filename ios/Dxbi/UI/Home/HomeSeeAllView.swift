import SwiftUI

/** Pure rules for `HomeSeeAllView` filter initialization, chip availability, and shared-engine authority. */
enum HomeSeeAllRules {
    static func initialFilter(initialKind: String?, moodFilterType: String) -> String {
        if let initialKind, !initialKind.isEmpty { return initialKind }
        return moodFilterType.isEmpty ? "all" : moodFilterType
    }

    static func browseFields(mood: HomeMoodRow, initialKind: String?, filterType: String) -> JSON {
        var fields = mood.filterJSON
        if fields["preset"] == nil { fields["preset"] = mood.name }
        if initialKind != nil || fields["type"] == nil {
            fields["type"] = filterType
        }
        return fields
    }

    static func availableTypes(browseState: BrowseState?, moodItems: [Title]) -> [String] {
        if let types = browseState?.types, !types.isEmpty {
            return types
        }
        let kinds = Set(moodItems.map(\.type))
        return ["all"] + ["movie", "series"].filter { kinds.contains($0) }
    }

    static func rawTitles(browseState: BrowseState?, moodItems: [Title]) -> [Title] {
        if let state = browseState {
            if !state.loading || state.error != nil {
                return state.titles
            }
            if !state.titles.isEmpty {
                return state.titles
            }
        }
        return moodItems
    }
}

/**
 * See all for a pinned Mood row on Home: shows the mood's description, All / Films / Series filter chips,
 * and a poster wall backed by `VeraShared.shared.browse` when available (falling back to the mood row's
 * filtered items when the shared engine isn't linked yet).
 */
struct HomeSeeAllView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.veraWidth) private var screen
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var mood: HomeMoodRow
    var initialKind: String?

    @State private var filterType: String
    @State private var browseState: BrowseState?
    @State private var session: BrowseSession?
    @State private var loadingShared = false

    init(mood: HomeMoodRow, initialKind: String? = nil) {
        self.mood = mood
        self.initialKind = initialKind
        self._filterType = State(initialValue: HomeSeeAllRules.initialFilter(initialKind: initialKind, moodFilterType: mood.filterType))
    }

    private var rulesForViewer: HomeRulesSnapshot? {
        let who = stremio.viewer?.id ?? stremio.veraCacheViewer?.split(separator: ":").first.map(String.init)
        guard let r = stremio.homeLane.rules else { return nil }
        return (who == nil || r.viewerId.isEmpty || r.viewerId == who) ? r : nil
    }

    private var requireSharedAllowed: Bool {
        let kids = stremio.kidsNow || (rulesForViewer?.kidsAge ?? 0) > 0
        return kids && VeraShared.shared.isHere && !stremio.homeLane.allowedFixtureFallback
    }

    private var items: [Title] {
        let raw = HomeSeeAllRules.rawTitles(browseState: browseState, moodItems: mood.items)
        let filtered = HomeTitleFilter.filter(
            raw,
            rules: rulesForViewer,
            gone: stremio.homeLane.gone,
            allowedIds: stremio.homeLane.allowedIds(for: stremio.currentAllowedLimits()),
            adultMarkedIds: stremio.homeLane.adultMarkedIds,
            kids: stremio.kidsNow,
            requireAllowed: requireSharedAllowed
        )
        return filtered.filter { filterType == "all" || $0.type == filterType }.map(stremio.homeLane.effectiveTitle)
    }

    private var availableTypes: [String] {
        HomeSeeAllRules.availableTypes(browseState: browseState, moodItems: mood.items)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: VeraSpace.lg) {
                if !mood.line.isEmpty {
                    Text(mood.line)
                        .veraFont(.small)
                        .foregroundStyle(Dx.secondary)
                        .padding(.horizontal, VeraSpace.gutter)
                }

                if availableTypes.count > 2 {
                    ChipRow {
                        ForEach(availableTypes, id: \.self) { t in
                            Chip(text: t == "all" ? "All" : t == "movie" ? "Films" : "Series", on: filterType == t) {
                                withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui))) {
                                    filterType = t
                                    session?.type(t)
                                }
                            }
                        }
                    }
                }

                if let count = browseState?.count, !count.isEmpty {
                    Text(count)
                        .veraFont(.meta)
                        .foregroundStyle(Dx.muted)
                        .padding(.horizontal, VeraSpace.gutter)
                }

                if !items.isEmpty {
                    let keyed = veraUniqueTitles(items)
                    LazyVGrid(
                        columns: Array(repeating: GridItem(.flexible(), spacing: VeraSpace.posterGap), count: VeraSize.columns(screen)),
                        spacing: VeraSpace.gridRowGap
                    ) {
                        ForEach(keyed) { entry in
                            let title = entry.item
                            NavigationLink(value: Route.title(title.ref)) {
                                PosterCard(title: title, fills: true)
                                    .zoomSource(title.id)
                            }
                            .buttonStyle(VeraPressStyle())
                            .homeTitleMenu(title)
                            .onAppear {
                                if entry.id == keyed.last?.id, browseState?.more == true {
                                    session?.more()
                                }
                            }
                        }
                    }
                    .padding(.horizontal, VeraSpace.gutter)
                } else if loadingShared || browseState?.loading == true {
                    Loading()
                } else if let err = browseState?.error {
                    ReachFailure(text: err) { session?.retry() }
                } else {
                    EmptyState(symbol: "sparkles", title: "Nothing here", text: "No titles match this mood right now.")
                }

                if browseState?.loading == true && !items.isEmpty {
                    Loading()
                }
            }
            .padding(.top, VeraSpace.sm)
            .padding(.bottom, VeraSpace.section)
        }
        .screenBackground()
        .navigationTitle(mood.name)
        .navigationBarTitleDisplayMode(.inline)
        .task(id: mood.id) {
            guard VeraShared.shared.isHere else { return }
            let fields = HomeSeeAllRules.browseFields(mood: mood, initialKind: initialKind, filterType: filterType)
            let grid = BrowseGrid(fields)
            let browse = VeraShared.shared.browse(grid)
            session = browse
            loadingShared = true
            for await state in browse.states {
                if Task.isCancelled { break }
                browseState = state
                stremio.refreshAllowedIfNeeded(titles: state.titles)
                loadingShared = false
            }
            loadingShared = false
        }
    }
}
