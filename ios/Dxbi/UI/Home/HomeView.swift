import SwiftUI

/**
 * Home: Android-matched header & filter pills, rounded billboard card with ambient colour wash and
 * Android's turn rules, Continue Watching, Airing This Week, and unified Home rows with calm updates
 * that never move rows under the finger.
 */
struct HomeView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var party = false
    @State private var kind: String?
    @State private var pastHeader = false
    /** The title tapped on the billboard (a swipe there has to stay a swipe, so it's no link) */
    @State private var opened: TitleRef?
    @State private var seeAllMood: HomeMoodRow?
    @State private var showDownloads = false
    @State private var showCustomiseHome = false
    @State private var pendingPinAction: (@MainActor () -> Void)?
    @State private var ambientColour: Color?
    @State private var billboardEnough = true
    @State private var screenVisible = true
    @State private var failureNowMs = HomeFailure.nowMs()

    private static let topKey = "top"

    private var who: String? {
        stremio.viewer?.id ?? stremio.veraCacheViewer?.split(separator: ":").first.map(String.init)
    }

    private var rulesForViewer: HomeRulesSnapshot? {
        guard let r = stremio.homeLane.rules else { return nil }
        return (who == nil || r.viewerId.isEmpty || r.viewerId == who) ? r : nil
    }

    private var requireSharedAllowed: Bool {
        let kids = stremio.kidsNow || (rulesForViewer?.kidsAge ?? 0) > 0
        return kids && VeraShared.shared.isHere && !stremio.homeLane.allowedFixtureFallback
    }

    private var activeAllowedIds: Set<String>? {
        stremio.homeLane.allowedIds(for: stremio.currentAllowedLimits())
    }

    private func isTitleEligible(_ title: Title) -> Bool {
        HomeTitleFilter.isEligible(
            title,
            rules: rulesForViewer,
            gone: stremio.homeLane.gone,
            allowedIds: activeAllowedIds,
            adultMarkedIds: stremio.homeLane.adultMarkedIds,
            kids: stremio.kidsNow,
            requireAllowed: requireSharedAllowed
        )
    }

    private func filterTitles(_ titles: [Title]) -> [Title] {
        HomeTitleFilter.filter(
            titles,
            rules: rulesForViewer,
            gone: stremio.homeLane.gone,
            allowedIds: activeAllowedIds,
            adultMarkedIds: stremio.homeLane.adultMarkedIds,
            kids: stremio.kidsNow,
            requireAllowed: requireSharedAllowed
        )
    }

    private var filteredAiring: [Airing] {
        HomeTitleFilter.filterAiring(
            stremio.airing,
            rules: rulesForViewer,
            gone: stremio.homeLane.gone,
            allowedIds: activeAllowedIds,
            adultMarkedIds: stremio.homeLane.adultMarkedIds,
            kids: stremio.kidsNow,
            requireAllowed: requireSharedAllowed
        )
    }

    private func fits(_ type: String) -> Bool {
        kind == nil || type == kind
    }

    private var slides: [Title] {
        filterTitles(stremio.billboard).filter { fits($0.type) }
    }

    private var resume: [Continue] {
        let allowed = Set(filterTitles(stremio.continueWatching.map(\.title)).map(HomeTitleFilter.key))
        return stremio.continueWatching.filter {
            stremio.homeLane.showsContinue($0.title.id) &&
                fits($0.title.type) &&
                allowed.contains(HomeTitleFilter.key($0.title))
        }
    }

    private var filteredCatalogs: [Row] {
        stremio.rows.compactMap { row -> Row? in
            guard fits(row.type), row.state != .failed else { return nil }
            guard row.type == "movie" || row.type == "series" || !row.items.isEmpty else { return nil }
            var copy = row
            copy.items = filterTitles(row.items)
            return copy
        }
    }

    private var filteredForYou: (who: String, row: ListRow?)? {
        guard !stremio.kidsNow, let who else { return nil }
        let base: ListRow? = (stremio.homeLane.forYouTagged?.who == who) ? stremio.homeLane.forYouTagged?.row : stremio.forYou
        guard var copy = base else { return nil }
        copy.items = filterTitles(copy.items)
        return (who, copy.items.isEmpty ? nil : copy)
    }

    private var filteredFresh: (who: String, row: ListRow?)? {
        guard !stremio.kidsNow, let who, let fr = stremio.homeLane.fresh, fr.who == who, var copy = fr.row else { return nil }
        copy.items = filterTitles(copy.items)
        return (who, copy.items.isEmpty ? nil : copy)
    }

    private var filteredMoodRows: (who: String, rows: [HomeMoodRow])? {
        guard let who, let md = stremio.homeLane.moodRows, md.who == who else { return nil }
        let rows = md.rows.compactMap { mood -> HomeMoodRow? in
            let items = filterTitles(mood.items)
            guard !items.isEmpty else { return nil }
            var copy = mood
            copy.items = items
            return copy
        }
        return (who, rows)
    }

    private var wantedRows: [HomeRowEntry] {
        HomeRowOrder.build(
            who: who,
            forYou: filteredForYou,
            fresh: filteredFresh,
            moods: filteredMoodRows,
            catalogs: filteredCatalogs,
            layout: stremio.layout,
            fits: fits
        )
    }

    private var displayedRows: [HomeRowEntry] {
        let base = stremio.homeLane.quietHasSettled ? stremio.homeLane.quietRows : wantedRows
        return base.compactMap { entry -> HomeRowEntry? in
            switch entry {
            case .forYouMovie(let items):
                let kept = filterTitles(items)
                return kept.isEmpty ? nil : .forYouMovie(kept)
            case .forYouSeries(let items):
                let kept = filterTitles(items)
                return kept.isEmpty ? nil : .forYouSeries(kept)
            case .newForYou(let name, let items):
                let kept = filterTitles(items)
                return kept.isEmpty ? nil : .newForYou(name: name, items: kept)
            case .moodShelf(let mood, let items):
                let kept = filterTitles(items)
                return kept.isEmpty ? nil : .moodShelf(mood, kept)
            case .catalog(let row):
                guard row.state == .ready else { return .catalog(row) }
                var copy = row
                copy.items = filterTitles(row.items)
                return copy.items.isEmpty ? nil : .catalog(copy)
            }
        }
    }

    private var displayedAiring: [Airing] {
        let base = stremio.homeLane.quietHasSettled ? stremio.homeLane.quietAiring : filteredAiring
        return HomeTitleFilter.filterAiring(
            base,
            rules: rulesForViewer,
            gone: stremio.homeLane.gone,
            allowedIds: activeAllowedIds,
            adultMarkedIds: stremio.homeLane.adultMarkedIds,
            kids: stremio.kidsNow,
            requireAllowed: requireSharedAllowed
        )
    }

    private var ambiguousCatalogNames: Set<String> {
        var counts: [String: Int] = [:]
        for entry in displayedRows {
            if case .catalog(let row) = entry { counts[row.name, default: 0] += 1 }
        }
        return Set(counts.filter { $0.value > 1 }.keys)
    }

    private var waitingForKidsAllowed: Bool {
        requireSharedAllowed && activeAllowedIds == nil
    }

    private var anyLoaded: Bool {
        guard !waitingForKidsAllowed else { return false }
        return stremio.allRows.contains { $0.state == .ready && !$0.items.isEmpty } ||
            (filteredForYou?.row?.items.isEmpty == false) ||
            (filteredFresh?.row?.items.isEmpty == false) ||
            (filteredMoodRows?.rows.isEmpty == false) ||
            !slides.isEmpty
    }

    private var allFailed: Bool {
        (!stremio.allRows.isEmpty && stremio.allRows.allSatisfy { $0.state == .failed }) ||
            (waitingForKidsAllowed && stremio.homeLane.allowedFailed)
    }

    /** Stremio answered with zero catalog rows (no catalog addons installed), distinct from network failure */
    private var isTrulyEmpty: Bool {
        guard !waitingForKidsAllowed else { return false }
        return stremio.ready && stremio.homeLane.billboardReady && stremio.allRows.isEmpty && !anyLoaded && resume.isEmpty
    }

    private var isFailing: Bool {
        guard !isTrulyEmpty else { return false }
        return HomeFailure.shows(stremio.homeLane.failure, nowMs: failureNowMs, allFailed: allFailed, anyLoaded: anyLoaded)
    }

    private var headerTitle: String {
        if kind == "series" { return "Series" }
        if kind == "movie" { return "Films" }
        if let name = stremio.viewer?.name, !name.isEmpty { return "Welcome, \(name)" }
        return "Home"
    }

    private var visitKey: String {
        "\(who ?? "")|\(kind ?? "all")|\(stremio.homeLane.homeTurn)"
    }

    private var allCandidateTitles: [Title] {
        stremio.billboard +
            stremio.continueWatching.map(\.title) +
            stremio.airing.map { Title(id: $0.id, type: "series", name: $0.name) } +
            (stremio.forYou?.items ?? []) +
            (stremio.homeLane.fresh?.row?.items ?? []) +
            (stremio.homeLane.moodRows?.rows.flatMap(\.items) ?? []) +
            stremio.rows.flatMap(\.items)
    }

    private func billboardHeight(in size: CGSize, topInset: CGFloat) -> CGFloat {
        let cardWidth = max(size.width - VeraSpace.gutter * 2, 200)
        if size.width > size.height {
            return min(cardWidth / 3.2, size.height * 0.78)
        }
        if size.width > 600 {
            return min(cardWidth / 2.0, size.height * 0.42)
        }
        let natural = cardWidth / HomeBillboardRules.uprightRatio
        let hasContinue = !resume.isEmpty && !isFailing
        guard hasContinue else { return natural }
        // Trim up to 15% so Continue Watching's play circles sit above the tab bar on first view
        let headerBlock = topInset + 104
        let continueReach = VeraSize.touch + (VeraSize.poster(size.width) * 1.5) * 0.65
        let barTop = size.height - 92
        let cut = HomeBillboardRules.cutFor(
            natural: natural,
            top: headerBlock,
            gap: VeraSpace.billboardGap,
            reach: continueReach,
            barTop: barTop,
            clear: VeraSpace.sm
        )
        return max(natural - cut, 260)
    }

    var body: some View {
        GeometryReader { g in
            let width = g.size.width
            let wide = width > 600 || width > g.size.height
            let cardHeight = billboardHeight(in: g.size, topInset: g.safeAreaInsets.top)
            let showBillboardSlot = !isFailing && (!slides.isEmpty || waitingForKidsAllowed || (!stremio.homeLane.billboardReady && !isTrulyEmpty))

            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    headerSection(topInset: g.safeAreaInsets.top)
                        .trackHomeRow(Self.topKey, lane: stremio.homeLane)

                    if showBillboardSlot {
                        Group {
                            if !slides.isEmpty {
                                Billboard(
                                    props: BillboardProps(
                                        titles: slides,
                                        continueIds: Set(stremio.continueWatching.map(\.title.id)),
                                        height: cardHeight,
                                        showingFraction: billboardEnough ? 1 : 0,
                                        wide: wide,
                                        covered: party || pendingPinAction != nil || !screenVisible || opened != nil || seeAllMood != nil || showDownloads || showCustomiseHome,
                                        isScrolling: { stremio.homeLane.scrollActive },
                                        seconds: stremio.homeLane.billboardSeconds,
                                        isAllowed: isTitleEligible,
                                        onStopRotating: { onDone in
                                            homeGate { scope in
                                                Task {
                                                    await stremio.stopBillboardRotation(scope: scope)
                                                    if stremio.sameHomeViewer(scope) { onDone() }
                                                }
                                            }
                                        }
                                    ),
                                    opened: $opened,
                                    ambientColour: $ambientColour
                                )
                                .id("\(stremio.veraCacheViewer ?? ""):\(kind ?? "all")")
                            } else {
                                HomeBillboardPlaceholder(height: cardHeight)
                            }
                        }
                        .trackHomeRow("billboard", lane: stremio.homeLane)
                        .padding(.bottom, VeraSpace.billboardGap)
                    }

                    if !resume.isEmpty {
                        Shelf(title: "Continue Watching") {
                            ForEach(veraUniqueKeys(resume) { "\($0.title.type):\($0.id)" }) { entry in
                                HomeContinueTile(item: entry.item)
                            }
                        }
                        .padding(.bottom, VeraSpace.rowBottom)
                        .trackHomeRow("continue", lane: stremio.homeLane)
                    }

                    if isFailing {
                        ReachFailure(
                            text: "None of them answered. Check your connection and try again. Downloads still play.",
                            second: stremio.kidsNow ? nil : .init { showDownloads = true }
                        ) {
                            let now = HomeFailure.nowMs()
                            stremio.homeLane.failure = HomeFailure.retry(nowMs: now)
                            failureNowMs = now
                            stremio.retryAllowedCheck(titles: allCandidateTitles)
                            Task { await stremio.pullRefreshHome() }
                        }
                        .frame(minHeight: g.size.height * (resume.isEmpty ? 0.62 : 0.44))
                    }

                    if !isFailing && kind == nil && !displayedAiring.isEmpty {
                        Shelf(title: "Airing This Week", gap: VeraSpace.sm) {
                            ForEach(veraUniqueKeys(displayedAiring) { $0.id }) { entry in
                                let item = entry.item
                                NavigationLink(value: Route.title(TitleRef(type: "series", id: item.id, name: item.name))) {
                                    HomeAiringCard(item: item)
                                        .zoomSource(item.id)
                                }
                                .buttonStyle(VeraPressStyle())
                            }
                        }
                        .padding(.bottom, VeraSpace.rowBottom)
                        .trackHomeRow(QuietHome.airingKey, lane: stremio.homeLane)
                    }

                    if !isFailing && displayedRows.isEmpty {
                        if isTrulyEmpty {
                            EmptyState(
                                symbol: "puzzlepiece.extension",
                                title: "Nothing to show yet",
                                text: "Install addons to fill Home: open Profile, then Addons."
                            )
                        } else {
                            ForEach(0..<3, id: \.self) { _ in
                                ShelfPlaceholder(title: "")
                                    .padding(.bottom, VeraSpace.rowBottom)
                            }
                        }
                    }

                    if !isFailing {
                        let rowsSnapshot = displayedRows
                        let visibleLayoutKeys = rowsSnapshot.map(\.layoutKey)
                        if !rowsSnapshot.isEmpty {
                            LazyVStack(alignment: .leading, spacing: 0) {
                                ForEach(Array(rowsSnapshot.enumerated()), id: \.element.id) { index, entry in
                                    homeRow(entry, index: index, total: rowsSnapshot.count, visibleKeys: visibleLayoutKeys)
                                        .padding(.bottom, VeraSpace.rowBottom)
                                        .trackHomeRow(entry.itemKey, lane: stremio.homeLane)
                                }
                            }
                            HomeEditEnd()
                                .trackHomeRow(QuietHome.editKey, lane: stremio.homeLane)
                        }
                    }
                }
                .padding(.bottom, VeraSpace.xxxl)
                .coordinateSpace(.named("homeScroll"))
                .background(alignment: .top) {
                    ambientBackdrop(height: cardHeight + 280 + g.safeAreaInsets.top)
                }
            }
            .scrollIndicators(.hidden)
            .onScrollGeometryChange(for: ScrollMetrics.self) { geo in
                // (the page goes up under the bar, so its own insets don't count the bar's)
                let y = geo.contentOffset.y
                let topInset = g.safeAreaInsets.top
                let past = y > max(topInset + 36, VeraSize.touch)
                let minB = Int((geo.visibleRect.minY / 48).rounded())
                let maxB = Int((geo.visibleRect.maxY / 48).rounded())
                let visTop = Int(((y + topInset) / 8).rounded()) * 8
                let visBottom = Int((geo.visibleRect.maxY / 8).rounded()) * 8
                return ScrollMetrics(pastHeader: past, visibleTop: visTop, visibleBottom: visBottom, minBucket: minB, maxBucket: maxB)
            } action: { old, next in
                if pastHeader != next.pastHeader { pastHeader = next.pastHeader }
                let enough = HomeBillboardRules.isEnoughVisible(
                    span: stremio.homeLane.rowSpans["billboard"],
                    visibleTop: CGFloat(next.visibleTop),
                    visibleBottom: CGFloat(next.visibleBottom)
                )
                if billboardEnough != enough { billboardEnough = enough }
                let hadRange = stremio.homeLane.visibleRange.maxY > 0
                stremio.homeLane.visibleRange = (CGFloat(next.minBucket * 48), CGFloat(next.maxBucket * 48))
                if hadRange && (old.minBucket != next.minBucket || old.maxBucket != next.maxBucket) {
                    stremio.homeLane.scrollActive = true
                    stremio.homeLane.scrollIdleTask?.cancel()
                    stremio.homeLane.scrollIdleTask = Task { @MainActor in
                        try? await Task.sleep(for: .milliseconds(250))
                        guard !Task.isCancelled else { return }
                        stremio.homeLane.scrollActive = false
                        if stremio.homeLane.quietWaiting {
                            reconcileQuietHome()
                        }
                    }
                }
            }
            .dxScrollEdgeEffectHidden(!pastHeader)
            .ignoresSafeArea(edges: .top)
        }
        .screenBackground()
        .navigationTitle("Home")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackgroundVisibility(.hidden, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Text(kind == nil ? "Home" : headerTitle)
                    .veraFont(.header)
                    .foregroundStyle(Dx.ivory)
                    .lineLimit(1)
                    .opacity(pastHeader ? 1 : 0)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityHidden(!pastHeader)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button { party = true } label: { Image(systemName: "person.2.fill") }
                    .accessibilityLabel("Watch party")
            }
        }
        .navigationDestination(item: $opened) { TitleView(ref: $0) }
        .navigationDestination(item: $seeAllMood) { mood in
            // (Search's own grid, as on Android: its choices, its pages and the place in them are kept there)
            SearchGridPage(id: "home-mood:\(mood.id):\(kind ?? "")", start: HomeMoodGrid.target(mood, kind: kind))
        }
        .navigationDestination(isPresented: $showDownloads) { DownloadsView() }
        .navigationDestination(isPresented: $showCustomiseHome) { CustomiseHomeView() }
        .sheet(isPresented: $party) { PartyView() }
        .sheet(isPresented: Binding(get: { pendingPinAction != nil }, set: { if !$0 { pendingPinAction = nil } })) {
            VeraSheet(title: "Parental PIN", detents: [.medium, .large], done: false) {
                KidsPinGateView(
                    reason: "Settings need the parental PIN.",
                    onUnlocked: {
                        let go = pendingPinAction
                        pendingPinAction = nil
                        go?()
                    },
                    onCancel: { pendingPinAction = nil }
                )
            }
        }
        .refreshable {
            await stremio.pullRefreshHome()
            stremio.retryAllowedCheck(titles: allCandidateTitles)
            stremio.refreshHomeMarks(for: allCandidateTitles.map(\.id))
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                stremio.retryAllowedCheck(titles: allCandidateTitles)
                stremio.refreshHomeMarks(for: allCandidateTitles.map(\.id))
            }
        }
        .onAppear {
            screenVisible = true
            stremio.hydrateHomeCacheIfNeeded()
            stremio.refreshAllowedIfNeeded(titles: allCandidateTitles)
            stremio.refreshHomeMarks(for: allCandidateTitles.map(\.id))
            reconcileQuietHome()
            stremio.homeLane.backHome()
        }
        .onChange(of: stremio.currentHomeViewer) {
            // (at a start the saved Home shows before anybody is known: nothing could be asked for them yet)
            stremio.refreshHomeMarks(for: allCandidateTitles.map(\.id))
        }
        .onDisappear {
            screenVisible = false
            stremio.homeLane.leaveHome()
        }
        .onChange(of: stremio.veraCacheViewer) { oldId, newId in if oldId != nil && oldId != newId { kind = nil; opened = nil; party = false } }
        .onChange(of: stremio.veraCacheViewer) { oldId, newId in
            if oldId != nil && oldId != newId {
                seeAllMood = nil
                showDownloads = false
                showCustomiseHome = false
                pendingPinAction = nil
                ambientColour = nil
                // (the header and the big picture stay where they are, and wouldn't be measured again)
                stremio.homeLane.rowSpans = stremio.homeLane.rowSpans.filter { $0.key == Self.topKey || $0.key == "billboard" }
                stremio.homeLane.scrollActive = false
                stremio.homeLane.scrollIdleTask?.cancel()
                stremio.homeLane.scrollIdleTask = nil
                failureNowMs = HomeFailure.nowMs()
            }
            stremio.hydrateHomeCacheIfNeeded()
            reconcileQuietHome()
        }
        .onChange(of: candidateSignature) { _, _ in
            stremio.scanCachedAdultMarkers()
            stremio.refreshAllowedIfNeeded(titles: allCandidateTitles)
            stremio.refreshHomeMarks(for: allCandidateTitles.map(\.id), unknown: true)
        }
        .onChange(of: reconcileSignature) { _, _ in
            reconcileQuietHome()
        }
        .onChange(of: allFailed, initial: true) { _, failed in
            stremio.homeLane.failure = HomeFailure.observe(stremio.homeLane.failure, allFailed: failed)
        }
        .task(id: "\(stremio.homeLane.failure.sinceMs)-\(anyLoaded)-\(isTrulyEmpty)") {
            guard !anyLoaded && !isTrulyEmpty else { return }
            let leftMs = stremio.homeLane.failure.sinceMs + HomeFailure.waitMs - HomeFailure.nowMs()
            if leftMs > 0 {
                try? await Task.sleep(for: .milliseconds(leftMs))
            }
            if !Task.isCancelled {
                failureNowMs = HomeFailure.nowMs()
            }
        }
    }

    private struct ScrollMetrics: Equatable, Sendable {
        var pastHeader: Bool
        var visibleTop: Int
        var visibleBottom: Int
        var minBucket: Int
        var maxBucket: Int
    }

    private var candidateSignature: String {
        let keys = allCandidateTitles.map(HomeTitleFilter.key).joined(separator: ",")
        return "\(who ?? "")|\(stremio.kidsNow)|\(rulesForViewer?.kidsAge ?? 0)|\(rulesForViewer?.adultContent ?? false)|\(rulesForViewer?.hidden.count ?? 0)|\(keys)"
    }

    private var reconcileSignature: String {
        let rowSig = wantedRows.map { "\($0.itemKey):\($0.isFilled):\($0.titles.map { "\($0.id):\($0.watched):\($0.inLibrary)" }.joined(separator: ","))" }.joined(separator: "|")
        let airingSig = filteredAiring.map { "\($0.id):\($0.season):\($0.episode):\($0.out)" }.joined(separator: ",")
        let allowedSig = activeAllowedIds.map { $0.sorted().joined(separator: ",") } ?? "nil"
        let ruleSig = "\(rulesForViewer?.kidsAge ?? 0):\(rulesForViewer?.adultContent ?? false):\(rulesForViewer?.hidden.count ?? 0):\(stremio.homeLane.gone.count):\(stremio.homeLane.adultMarkedIds.count):\(allowedSig):\(stremio.homeLane.allowedFixtureFallback)"
        return "\(visitKey)#\(stremio.homeLane.pulled)#\(stremio.kidsNow)#\(ruleSig)#\(rowSig)#\(airingSig)#\(stremio.layout.order.joined(separator: ","))#\(stremio.layout.hidden.sorted().joined(separator: ","))"
    }

    /** The parental PIN first, on a locked profile (Android's `veraGate`). What it opens is for whoever asked */
    private func homeGate(_ then: @escaping @MainActor (TitleViewerStamp) -> Void) {
        guard let scope = stremio.homeViewerOrSay() else { return }
        let go: @MainActor () -> Void = { then(scope) }
        Task {
            switch await stremio.veraLocked() {
            case nil:
                if stremio.sameHomeViewer(scope) {
                    stremio.show("Vera isn't ready yet. Try again in a moment.")
                }
            case false:
                if stremio.sameHomeViewer(scope) { go() }
            case true:
                let ok = (await stremio.veraUnlock(nil))?.bool("ok") == true
                guard stremio.sameHomeViewer(scope) else { return }
                if ok { go() } else { pendingPinAction = go }
            }
        }
    }

    private func reconcileQuietHome() {
        let result = stremio.homeLane.quietHome.resolve(
            wanted: wantedRows,
            airing: filteredAiring,
            visit: visitKey,
            pulled: stremio.homeLane.pulled,
            kids: stremio.kidsNow,
            rules: rulesForViewer,
            layout: stremio.layout,
            visibleKeys: stremio.homeLane.visibleKeys,
            isAllowed: isTitleEligible
        )
        stremio.homeLane.quietRows = result.rows
        stremio.homeLane.quietAiring = result.airing
        stremio.homeLane.quietWaiting = stremio.homeLane.quietHome.waiting
        stremio.homeLane.quietHasSettled = true
    }

    @ViewBuilder
    private func ambientBackdrop(height: CGFloat) -> some View {
        if let colour = ambientColour, !slides.isEmpty, !isFailing {
            LinearGradient(
                stops: [
                    .init(color: colour.opacity(0.85), location: 0),
                    .init(color: colour.opacity(0.65), location: 0.45),
                    .init(color: colour.opacity(0.28), location: 0.72),
                    .init(color: colour.opacity(0.08), location: 0.88),
                    .init(color: Color.clear, location: 1),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(maxWidth: .infinity)
            .frame(height: height)
            .allowsHitTesting(false)
        }
    }

    private func headerSection(topInset: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: VeraSpace.sm) {
            Group {
                if kind != nil {
                    Button {
                        VeraHaptics.tick()
                        withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui))) { kind = nil }
                    } label: {
                        Text(headerTitle)
                            .veraFont(.screen)
                            .foregroundStyle(Dx.ivory)
                            .lineLimit(2)
                    }
                    .buttonStyle(VeraPressStyle(scale: 0.96))
                    .accessibilityHint("Show all of Home")
                } else {
                    Text(headerTitle)
                        .veraFont(.screen)
                        .foregroundStyle(Dx.ivory)
                        .lineLimit(2)
                }
            }
            .accessibilityAddTraits(.isHeader)
            .frame(minHeight: VeraSize.touch)
            .opacity(pastHeader ? 0 : 1)
            .accessibilityHidden(pastHeader)
            .padding(.leading, VeraSpace.gutter)
            .padding(.trailing, VeraSpace.gutter + VeraSize.touch)
            .padding(.top, max(topInset - VeraSize.bar, 0))

            filterChips
                .padding(.bottom, VeraSpace.md)
        }
    }

    /** Series · Films · Browse > chips (Android Home top bar) */
    private var filterChips: some View {
        ChipRow {
            if kind != nil {
                Button {
                    VeraHaptics.tick()
                    withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui))) { kind = nil }
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Dx.text)
                        .frame(width: VeraSize.chip, height: VeraSize.chip)
                        .background(Dx.fill, in: .circle)
                        .frame(minWidth: VeraSize.touch, minHeight: VeraSize.touch)
                        .contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle())
                .accessibilityLabel("All")
            }
            if kind == nil || kind == "series" {
                Chip(text: "Series", on: kind == "series") {
                    withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui))) {
                        kind = kind == "series" ? nil : "series"
                    }
                }
            }
            if kind == nil || kind == "movie" {
                Chip(text: "Films", on: kind == "movie") {
                    withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui))) {
                        kind = kind == "movie" ? nil : "movie"
                    }
                }
            }
            NavigationLink(value: Route.discover) {
                HStack(spacing: VeraSpace.xs) {
                    Text("Browse").lineLimit(1)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 11, weight: .semibold))
                        .accessibilityHidden(true)
                }
                .veraFont(.label)
                .foregroundStyle(Dx.text)
                .padding(.horizontal, VeraSpace.md + VeraSpace.hair)
                .frame(minHeight: VeraSize.chip)
                .background(Dx.fill, in: .capsule)
                .frame(minHeight: VeraSize.touch)
                .contentShape(.rect)
            }
            .buttonStyle(VeraPressStyle())
        }
    }

    @ViewBuilder
    private func homeRow(_ entry: HomeRowEntry, index: Int, total: Int, visibleKeys: [String]) -> some View {
        switch entry {
        case .forYouMovie(let items):
            titleRow("Films for you", items, entry: entry, meta: HomeRowOrder.rowMeta(type: "movie", from: "Vera"), index: index, total: total, visibleKeys: visibleKeys)
        case .forYouSeries(let items):
            titleRow("Series for you", items, entry: entry, meta: HomeRowOrder.rowMeta(type: "series", from: "Vera"), index: index, total: total, visibleKeys: visibleKeys)
        case .newForYou(let name, let items):
            titleRow(name, items, entry: entry, meta: HomeRowOrder.rowMeta(type: nil, from: "Vera"), index: index, total: total, visibleKeys: visibleKeys)
        case .moodShelf(let mood, let items):
            let meta = HomeRowOrder.rowMeta(type: mood.filterType, from: "Vera mood")
            HomeMoodShelf(title: mood.name, onSeeAll: { seeAllMood = mood }) {
                // (as on Android, Home's posters don't say what was watched: the menu does)
                ForEach(veraUniqueTitles(Array(items.prefix(30)))) { entry in
                    let title = entry.item
                    NavigationLink(value: Route.title(title.ref)) {
                        PosterCard(title: title)
                            .zoomSource(title.id)
                    }
                    .buttonStyle(VeraPressStyle())
                    .homeTitleMenu(title)
                }
            } more: {
                rowMenu(name: mood.name, meta: meta, entry: entry, index: index, total: total, visibleKeys: visibleKeys)
            }
        case .catalog(let row):
            let title = kind == nil ? row.name + HomeRowOrder.typeSuffix(type: row.type, ambiguous: ambiguousCatalogNames.contains(row.name)) : row.name
            let meta = HomeRowOrder.rowMeta(type: row.type, from: row.addon)
            if row.state == .ready && !row.items.isEmpty {
                titleRow(title, row.items, see: row.discover.map { .browse(link: $0, name: title) }, entry: entry, meta: meta, index: index, total: total, visibleKeys: visibleKeys)
            } else if row.state != .ready {
                ShelfPlaceholder(title: title)
            }
        }
    }

    private func titleRow(_ name: String, _ items: [Title], see: Route? = nil, entry: HomeRowEntry, meta: String?, index: Int, total: Int, visibleKeys: [String]) -> some View {
        Shelf(title: name, see: see) {
            ForEach(veraUniqueTitles(Array(items.prefix(30)))) { entry in
                let title = entry.item
                NavigationLink(value: Route.title(title.ref)) {
                    PosterCard(title: title)
                        .zoomSource(title.id)
                }
                .buttonStyle(VeraPressStyle())
                .homeTitleMenu(title)
            }
        } more: {
            rowMenu(name: name, meta: meta, entry: entry, index: index, total: total, visibleKeys: visibleKeys)
        }
    }

    @ViewBuilder
    private func rowMenu(name: String, meta: String?, entry: HomeRowEntry, index: Int, total: Int, visibleKeys: [String]) -> some View {
        Section([name, meta].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "\n")) {
            if index > 0 {
                Button {
                    VeraHaptics.tick()
                    stremio.moveHomeRow(key: entry.layoutKey, by: -1, visibleKeys: visibleKeys)
                } label: {
                    Label("Move up", systemImage: "arrow.up")
                }
            }
            if index < total - 1 {
                Button {
                    VeraHaptics.tick()
                    stremio.moveHomeRow(key: entry.layoutKey, by: 1, visibleKeys: visibleKeys)
                } label: {
                    Label("Move down", systemImage: "arrow.down")
                }
            }
            Button {
                stremio.hideHomeRow(key: entry.layoutKey, name: name)
            } label: {
                Label("Hide row", systemImage: "eye.slash")
            }
        }
        Divider()
        Button {
            VeraHaptics.tick()
            showCustomiseHome = true
        } label: {
            Label("Edit Home", systemImage: "slider.horizontal.3")
        }
    }
}

/**
 * Android-matched Home billboard card: rounded poster card with ambient poster colour wash behind it,
 * 1 / N indicator and Pause/Play rotation toggle, logo, genres, Play and More Info buttons, and
 * Android's turn rules (HomeBillboardRules / BillboardTurnSpec.lean).
 */
private struct Billboard: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.scenePhase) private var scenePhase

    var props: BillboardProps
    @Binding var opened: TitleRef?
    @Binding var ambientColour: Color?

    @State private var index = 0
    @State private var drag: CGFloat = 0
    @State private var turn = TurnState()
    @AccessibilityFocusState private var a11yFocused: Bool
    @FocusState private var kbFocused: Bool

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: VeraRadius.hero)
        let title = current
        cardShell(title)
            .background {
                picture(title).id(HomeBillboardRules.key(title))
                    .transition(reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 1.03)))
                    .animation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.slow)), value: HomeBillboardRules.key(title))
            }
            .background(Dx.raised)
            .clipShape(shape)
            .overlay(shape.strokeBorder(Dx.border))
            .offset(x: reduceMotion ? 0 : drag * 0.15)
            .padding(.horizontal, VeraSpace.gutter)
            .contentShape(shape)
            .onTapGesture { opened = title.ref }
            .simultaneousGesture(
                DragGesture(minimumDistance: 20)
                    .onChanged { v in
                        if titles.count > 1 && abs(v.translation.width) > abs(v.translation.height) { turn.isDragging = true }
                        if !reduceMotion && abs(v.translation.width) > abs(v.translation.height) && titles.count > 1 { drag = v.translation.width }
                    }
                    .onEnded { v in finishDrag(v) }
            )
            .accessibilityFocused($a11yFocused)
            .focused($kbFocused)
            .modifier(billboardLifecycle(title))
    }

    private func go(_ i: Int) {
        guard !titles.isEmpty else { return }
        let next = (i + titles.count) % titles.count
        let key = HomeBillboardRules.key(titles[next])
        if reduceMotion { index = next; turn.shownKey = key } else { withAnimation(VeraMotion.standard(VeraMotion.slow)) { index = next; turn.shownKey = key } }
        turn.seenTitles[key] = titles[next]
    }

    private var titles: [Title] { props.titles }
    private var continueIds: Set<String> { props.continueIds }
    private var height: CGFloat { props.height }
    private var showingFraction: CGFloat { props.showingFraction }
    private var wide: Bool { props.wide }
    private var covered: Bool { props.covered }
    private var isScrolling: @MainActor () -> Bool { props.isScrolling }
    private var seconds: Int { props.seconds }
    private var isAllowed: (Title) -> Bool { props.isAllowed }

    private var pick: HomeBillboardRules.Pick {
        HomeBillboardRules.pick(slides: titles, shownKey: turn.shownKey, anchor: index, seen: turn.seenTitles, isAllowed: isAllowed)
    }
    private var current: Title { stremio.homeLane.steady(pick.shown) }

    private func finishDrag(_ v: DragGesture.Value) {
        let dx = v.translation.width
        let vx = v.velocity.width
        if reduceMotion { drag = 0 } else { withAnimation(VeraMotion.out(VeraMotion.ui)) { drag = 0 } }
        turn.isDragging = false
        turn.interactionKey += 1
        guard titles.count > 1, abs(dx) > abs(v.translation.height) else { return }
        let step = HomeBillboardRules.swipeStep(dx: dx, vx: vx, swipe: 50, flick: 600)
        guard step != 0 else { return }
        turn.userMoved = true
        moveBy(step)
    }

    private func cardShell(_ title: Title) -> some View {
        VStack(spacing: 0) {
            HStack { Spacer(minLength: 0); topControls(page: HomeBillboardRules.page(at: pick.at, size: titles.count)) }
            Spacer(minLength: VeraSpace.lg)
            cardWords(title).id(HomeBillboardRules.key(title)).transition(.opacity)
        }
        .frame(maxWidth: .infinity, minHeight: height)
    }

    private func billboardLifecycle(_ title: Title) -> some ViewModifier {
        BillboardLifecycle(
            title: title,
            titles: titles,
            continueIds: continueIds,
            seconds: seconds,
            turnWait: turnWait,
            interactionKey: turn.interactionKey,
            shownKey: turn.shownKey,
            reduceMotion: reduceMotion,
            still: still,
            turns: turns,
            covered: covered,
            isScrolling: { isScrolling() || turn.isDragging },
            showingFraction: showingFraction,
            onAppear: syncInitialSelection,
            onSlidesChanged: syncSlidesChanged,
            onContinueChanged: skipContinueOnFreshStart,
            onSecondsChanged: { next in if next > 0 { turn.lastPositiveWait = next; turn.sessionResume = false } },
            onNext: { turn.userMoved = true; moveBy(1); turn.interactionKey += 1 },
            onPrevious: { turn.userMoved = true; moveBy(-1); turn.interactionKey += 1 },
            onToggleRotation: toggleRotation,
            onAutoTurn: { turn.autoMoved = true; moveBy(1) },
            onTrackTitle: {
                let key = HomeBillboardRules.key(title)
                turn.seenTitles[key] = title
                if turn.seenTitles.count > 64 {
                    let valid = Set(titles.map(HomeBillboardRules.key) + [key])
                    turn.seenTitles = turn.seenTitles.filter { valid.contains($0.key) }
                }
                turn.drawn = true
                let nextColor = await ArtColour.of(pictureURL(for: title))
                if !Task.isCancelled {
                    withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.slow))) { ambientColour = nextColor }
                }
            }
        )
    }

    private var heldStill: Bool { HomeBillboardRules.heldStill(choice: turn.rotation, touchExploration: voiceOver) }
    private var intervalZero: Bool { seconds <= 0 }
    private var turns: Bool { HomeBillboardRules.turns(choice: turn.rotation, touchExploration: voiceOver, focused: a11yFocused || kbFocused, covered: covered, calm: reduceMotion) }
    private var still: Bool { HomeBillboardRules.isStill(heldStill: heldStill, intervalZero: intervalZero, sessionResume: turn.sessionResume) }

    private var turnWait: Int? {
        guard scenePhase == .active, !turn.isDragging, showingFraction >= 0.5 else { return nil }
        return HomeBillboardRules.turnWait(
            turns: turns, slideCount: titles.count, rawSeconds: seconds, sessionResume: turn.sessionResume, lastPositiveSeconds: turn.lastPositiveWait
        )
    }

    private func pictureURL(for title: Title) -> URL? { wide ? title.backdrop : (title.art ?? title.backdrop) }

    private func syncInitialSelection() {
        guard turn.shownKey == nil, !titles.isEmpty else { return }
        let start = HomeBillboardRules.freshStart(slides: titles, continueIds: continueIds)
        index = start
        turn.shownKey = HomeBillboardRules.key(titles[start])
        turn.seenTitles[HomeBillboardRules.key(titles[start])] = titles[start]
    }

    private func syncSlidesChanged() {
        guard !titles.isEmpty else { return }
        turn.seenTitles = turn.seenTitles.filter { isAllowed($0.value) }
        if turn.shownKey == nil { syncInitialSelection(); return }
        let currentPick = HomeBillboardRules.pick(slides: titles, shownKey: turn.shownKey, anchor: index, seen: turn.seenTitles, isAllowed: isAllowed)
        if currentPick.at >= 0 && currentPick.at != index { index = currentPick.at }
        turn.shownKey = HomeBillboardRules.key(currentPick.shown)
    }

    private func skipContinueOnFreshStart() {
        guard !turn.drawn, !turn.userMoved, !turn.autoMoved, !titles.isEmpty, !continueIds.isEmpty else { return }
        let currentPick = HomeBillboardRules.pick(slides: titles, shownKey: turn.shownKey, anchor: index, seen: turn.seenTitles, isAllowed: isAllowed)
        guard continueIds.contains(currentPick.shown.id) else { return }
        let fresh = HomeBillboardRules.freshStart(slides: titles, continueIds: continueIds)
        index = fresh
        turn.shownKey = HomeBillboardRules.key(titles[fresh])
    }

    private func moveBy(_ step: Int) {
        guard !titles.isEmpty else { return }
        let now = HomeBillboardRules.pick(slides: titles, shownKey: turn.shownKey, anchor: index, seen: turn.seenTitles, isAllowed: isAllowed)
        let to = HomeBillboardRules.step(size: titles.count, at: now.at, anchor: index, step: step)
        go(to)
    }

    private func toggleRotation() {
        VeraHaptics.tick()
        let next = HomeBillboardRules.toggleTransition(currentlyStill: still, liveSeconds: seconds)
        turn.rotation = next.choice
        turn.sessionResume = next.sessionResume
        if next.showSessionResumeNotice { stremio.show("Rotating for this visit") }
        turn.interactionKey += 1
    }

    private func picture(_ title: Title) -> some View {
        let end = Dx.ground
        return Color.clear
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .overlay { Art(url: pictureURL(for: title), maxPixelSize: 1024) }
            .clipped()
            .overlay { if let tint = ambientColour { tint.opacity(0.22) } }
            .overlay {
                if wide {
                    LinearGradient(
                        stops: [
                            .init(color: end.opacity(0.94), location: 0),
                            .init(color: end.opacity(0.72), location: 0.28),
                            .init(color: end.opacity(0.32), location: 0.48),
                            .init(color: Color.clear, location: 0.66),
                        ],
                        startPoint: .leading,
                        endPoint: .trailing
                    )
                } else {
                    LinearGradient(
                        stops: [
                            .init(color: Color.clear, location: 0.34),
                            .init(color: end.opacity(0.24), location: 0.54),
                            .init(color: end.opacity(0.62), location: 0.72),
                            .init(color: end.opacity(0.88), location: 0.88),
                            .init(color: end.opacity(0.96), location: 1.0),
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                }
            }
            .allowsHitTesting(false)
    }

    @ViewBuilder
    private func topControls(page: Int?) -> some View {
        if page != nil || (titles.count > 1 && !reduceMotion) {
            HStack(spacing: VeraSpace.xs) {
                if let page {
                    Text("\(page) / \(titles.count)")
                        .veraFont(.label)
                        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
                        .foregroundStyle(Dx.secondary)
                        .padding(.horizontal, VeraSpace.sm)
                        .padding(.vertical, VeraSpace.xs)
                        .background(Dx.surface.opacity(0.82), in: .rect(cornerRadius: VeraRadius.small))
                        .overlay(RoundedRectangle(cornerRadius: VeraRadius.small).strokeBorder(Dx.hairline))
                        .accessibilityLabel("Title \(page) of \(titles.count)")
                }
                if titles.count > 1 && !reduceMotion {
                    Button { toggleRotation() } label: {
                        Image(systemName: still ? "play.fill" : "pause.fill")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(Dx.secondary)
                            .frame(width: 32, height: 32)
                            .background(Dx.surface.opacity(0.86), in: .circle)
                            .overlay(Circle().strokeBorder(Dx.hairline))
                            .frame(width: VeraSize.touch, height: VeraSize.touch)
                            .contentShape(.rect)
                    }
                    .buttonStyle(VeraPressStyle(scale: 0.92))
                    .accessibilityLabel(still ? "Resume rotation" : "Pause rotation")
                    .accessibilityValue(heldStill ? "Paused" : (intervalZero && !turn.sessionResume ? "Rotation off" : "Rotating"))
                    .contextMenu {
                        Button { toggleRotation() } label: {
                            Label(still ? "Resume rotation" : "Pause for now", systemImage: still ? "play.fill" : "pause.fill")
                        }
                        if !intervalZero {
                            Button {
                                props.onStopRotating {
                                    turn.sessionResume = false
                                    turn.rotation = .auto
                                    turn.interactionKey += 1
                                }
                            } label: {
                                Label("Stop rotating", systemImage: "stop.circle")
                            }
                        }
                        NavigationLink(value: Route.settingsPage("Home")) {
                            Label("Billboard settings…", systemImage: "gearshape")
                        }
                    }
                }
            }
            .padding(VeraSpace.sm)
        }
    }

    private func cardWords(_ title: Title) -> some View {
        VStack(alignment: wide ? .leading : .center, spacing: VeraSpace.md) {
            Group {
                TitleLogo(title: title, maxHeight: 92, type: .hero, alignment: wide ? .leading : .center)
                    .frame(maxWidth: wide ? 360 : 280, alignment: wide ? .leading : .center)
                if !title.genres.isEmpty {
                    let shownGenres = Array(title.genres.prefix(3))
                    Text(shownGenres.joined(separator: "  •  "))
                        .veraFont(.small)
                        .foregroundStyle(Dx.text)
                        .multilineTextAlignment(wide ? .leading : .center)
                        .lineLimit(2)
                        .accessibilityLabel(shownGenres.joined(separator: ", "))
                }
            }
            .allowsHitTesting(false)

            ViewThatFits(in: .horizontal) {
                HStack(spacing: VeraSpace.md) { cardButtons(title) }
                VStack(spacing: VeraSpace.sm) { cardButtons(title) }
            }
            .padding(.top, VeraSpace.xs)
        }
        .frame(maxWidth: wide ? 420 : .infinity, alignment: wide ? .leading : .center)
        .padding(VeraSpace.lg)
        .frame(maxWidth: .infinity, alignment: wide ? .bottomLeading : .bottom)
    }

    @ViewBuilder
    private func cardButtons(_ title: Title) -> some View {
        NavigationLink(value: Route.title(TitleRef(type: title.type, id: title.id, name: title.name, play: true))) {
            Label("Play", systemImage: "play.fill")
        }
        .buttonStyle(VeraButtonStyle(kind: .primary, wide: true))

        Button {
            VeraHaptics.tick()
            opened = title.ref
        } label: {
            Label("More Info", systemImage: "info.circle")
        }
        .buttonStyle(VeraButtonStyle(kind: .secondary, wide: true))
    }
}

private struct BillboardProps {
    var titles: [Title]
    var continueIds: Set<String>
    var height: CGFloat
    var showingFraction: CGFloat
    var wide: Bool
    var covered: Bool
    var isScrolling: @MainActor () -> Bool
    var seconds: Int
    var isAllowed: (Title) -> Bool
    var onStopRotating: (@escaping @MainActor () -> Void) -> Void
}

private struct TurnState {
    var shownKey: String?
    var isDragging = false
    var userMoved = false
    var autoMoved = false
    var drawn = false
    var seenTitles: [String: Title] = [:]
    var rotation = HomeBillboardRules.Rotation.auto
    var sessionResume = false
    var lastPositiveWait = 0
    var interactionKey = 0
}

private struct BillboardLifecycle: ViewModifier {
    private struct RotationKey: Equatable {
        var wait: Int?
        var interaction: Int
        var slideKeys: [String]
        var shown: String?
    }

    var title: Title
    var titles: [Title]
    var continueIds: Set<String>
    var seconds: Int
    var turnWait: Int?
    var interactionKey: Int
    var shownKey: String?
    var reduceMotion: Bool
    var still: Bool
    var turns: Bool
    var covered: Bool
    var isScrolling: @MainActor () -> Bool
    var showingFraction: CGFloat
    var onAppear: () -> Void
    var onSlidesChanged: () -> Void
    var onContinueChanged: () -> Void
    var onSecondsChanged: (Int) -> Void
    var onNext: () -> Void
    var onPrevious: () -> Void
    var onToggleRotation: () -> Void
    var onAutoTurn: () -> Void
    var onTrackTitle: @MainActor () async -> Void

    func body(content: Content) -> some View {
        content
            .accessibilityElement(children: .contain)
            .accessibilityActions {
                if titles.count > 1 {
                    Button("Next title", action: onNext)
                    Button("Previous title", action: onPrevious)
                    if !reduceMotion { Button(still ? "Resume rotation" : "Pause rotation", action: onToggleRotation) }
                }
            }
            .onAppear(perform: onAppear)
            .onChange(of: titles.map(HomeBillboardRules.key)) { _, _ in onSlidesChanged() }
            .onChange(of: continueIds) { _, _ in onContinueChanged() }
            .onChange(of: seconds, initial: true) { _, next in onSecondsChanged(next) }
            .task(id: HomeBillboardRules.key(title)) { await onTrackTitle() }
            .task(id: RotationKey(wait: turnWait, interaction: interactionKey, slideKeys: titles.map(HomeBillboardRules.key), shown: shownKey)) {
                guard let wait = turnWait else { return }
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(wait))
                    guard !Task.isCancelled else { return }
                    if isScrolling() { continue }
                    guard HomeBillboardRules.canRotate(
                        paused: !turns, covered: covered, calm: reduceMotion, scrolling: false,
                        showingFraction: showingFraction, slideCount: titles.count, intervalSeconds: wait
                    ) else { return }
                    onAutoTurn()
                    return
                }
            }
    }
}

private extension View {
    func trackHomeRow(_ key: String, lane: HomeLane) -> some View {
        onGeometryChange(for: HomeRowSpan.self) { proxy in
            let r = proxy.frame(in: .named("homeScroll"))
            return HomeRowSpan(minY: Int(r.minY.rounded()), maxY: Int(r.maxY.rounded()))
        } action: { span in
            lane.rowSpans[key] = span
        }
    }
}
