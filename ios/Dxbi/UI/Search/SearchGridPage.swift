import SwiftUI

/**
 * One Browse grid: a list (New releases, a mood, a genre, a studio, a Home row's See all) with its name, its types, the filters
 * and the order, as Android's Browse has them. A tap on the name picks another list.
 */
struct SearchGridPage: View {
    @Environment(Stremio.self) private var stremio
    /** Another one is another list: [start]. While it stays the same, so does what the viewer did here */
    var id: String
    var start: SearchLane.GridTarget

    @State private var model = SearchGridModel()
    @State private var sheet: SearchSheetTab?
    @State private var picking = false
    /** The big name has gone under the bar: the bar says it */
    @State private var headGone = false

    private var lane: SearchLane { stremio.searchLane }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                SearchGridHead(model: model, canPick: canPick) { picking = true }
                typeBar
                SearchGridLines(model: model, watchedHere: watchedHere) { sheet = .sort }
                SearchGridResults(model: model, titles: titles, watchedHere: watchedHere)
            }
            .padding(.bottom, VeraSpace.section)
        }
        .screenBackground()
        .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y + $0.contentInsets.top > 56 } action: { _, gone in
            headGone = gone
        }
        .navigationTitle(model.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { bar }
        .onAppear { ready() }
        .onChange(of: openKey) { ready() }
        .sheet(item: $sheet) { tab in SearchGridSheet(model: model, tab: tab) }
        .sheet(isPresented: $picking) {
            SearchListSheet(lane: lane, shown: model.name) { next in model.change(to: next) }
        }
    }

    private var openKey: String { id + "|" + (stremio.veraCacheViewer ?? "") }
    private var canPick: Bool { !lane.spotlights.isEmpty || !lane.moods.isEmpty }

    private func ready() {
        model.open(start, key: openKey)
        // (from a row on Home: Search may not have been opened yet, and its lists are the ones to pick another from)
        guard let tag = stremio.veraCacheViewer, !lane.homeAsked else { return }
        lane.syncViewer(id: stremio.viewer?.id, tag: tag, stremio: stremio)
        lane.loadHome(stremio: stremio)
    }

    @ToolbarContentBuilder
    private var bar: some ToolbarContent {
        ToolbarItem(placement: .principal) {
            Text(model.name)
                .veraFont(.header)
                .foregroundStyle(Dx.ivory)
                .lineLimit(1)
                .opacity(headGone ? 1 : 0)
                .accessibilityHidden(!headGone)
        }
        if headGone {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Filter and sort", systemImage: "line.3.horizontal.decrease") { sheet = .filter }
            }
        }
    }

    private var typeBar: some View {
        HStack(spacing: 0) {
            SearchTypeTabs(types: SearchGridWords.tabs(model.state?.types ?? []), chosen: model.grid.type) { model.choose(type: $0) }
                .frame(maxWidth: .infinity, alignment: .leading)
            SearchFilterButton(count: model.grid.choiceCount) { sheet = .filter }
                .padding(.trailing, VeraSpace.sm)
        }
    }

    /** Without what was hidden or watched a moment ago, and what the viewer's 18+ choice keeps out */
    private var titles: [Title] {
        let hides: Bool = model.grid.hideWatched
        return allowed.filter { !(hides && $0.watched) }
    }

    /** Marked watched since the list came in, which its own count doesn't know */
    private var watchedHere: Int {
        model.grid.hideWatched ? allowed.filter(\.watched).count : 0
    }

    private var allowed: [Title] {
        let home = stremio.homeLane
        let kept: [Title] = HomeTitleFilter.filter(
            model.state?.titles ?? [],
            rules: home.rules,
            gone: home.gone,
            adultMarkedIds: home.adultMarkedIds,
            kids: stremio.kidsNow
        )
        return kept.map { home.effectiveTitle($0) }
    }
}

// MARK: - The name

private struct SearchGridHead: View {
    @Environment(\.dynamicTypeSize) private var textSize
    var model: SearchGridModel
    /** There are other lists to pick from */
    var canPick: Bool
    var onPick: () -> Void

    private var dot: Color? {
        guard let state = model.state else { return model.list?.dot }
        guard let argb = state.heading.dot, argb != 0 else { return nil }
        return Color(veraArgb: argb)
    }

    var body: some View {
        let place: String? = model.state?.leaveTo
        // (large text: the way back stands under the name, which needs the whole line)
        let under: Bool = textSize.isAccessibilitySize
        return VStack(alignment: .leading, spacing: VeraSpace.xs) {
            HStack(spacing: VeraSpace.sm) {
                nameButton
                Spacer(minLength: 0)
                if let place, !under { leave(place).fixedSize() }
            }
            if !model.line.isEmpty {
                Text(model.line).veraFont(.small).foregroundStyle(Dx.secondary)
            }
            if let place, under { leave(place) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.top, VeraSpace.xs)
    }

    private var nameButton: some View {
        Button {
            VeraHaptics.tick()
            onPick()
        } label: {
            name
        }
        .buttonStyle(VeraPressStyle(scale: 0.98))
        .disabled(!canPick)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
        .accessibilityHint(canPick ? "Shows the other lists" : "")
    }

    private var name: some View {
        HStack(spacing: VeraSpace.sm) {
            if let dot {
                Circle().fill(dot).frame(width: 10, height: 10).accessibilityHidden(true)
            }
            Text(model.name)
                .veraFont(.screen)
                .foregroundStyle(Dx.ivory)
                .multilineTextAlignment(.leading)
            if canPick {
                Image(systemName: "chevron.down")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Dx.muted)
                    .accessibilityHidden(true)
            }
        }
        .frame(minHeight: VeraSize.touch)
        .contentShape(.rect)
    }

    private func leave(_ place: String) -> some View {
        Button {
            VeraHaptics.tick()
            model.leaveList()
        } label: {
            HStack(spacing: VeraSpace.xs) {
                Image(systemName: "arrow.left").font(.system(size: 12, weight: .semibold)).accessibilityHidden(true)
                Text(place).veraFont(.label)
            }
            .foregroundStyle(Dx.secondary)
            .frame(minHeight: VeraSize.touch)
            .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle(scale: 0.96))
        .accessibilityLabel("Leave \(model.name), to \(place)")
    }
}

// MARK: - The count, the order and the choices

struct SearchGridLines: View {
    var model: SearchGridModel
    /** Hidden since the list came in, because they're watched now */
    var watchedHere = 0
    var onSort: () -> Void

    private var count: String {
        if let count = model.state?.count { return count }
        return model.state?.loading ?? !model.failed ? "Loading…" : " "
    }

    var body: some View {
        let order: (sort: String, reverse: Bool) = model.order
        let sort: SearchGridSort = SearchGridSort.of(order.sort)
        SearchCountLine(
            count: count,
            sort: sort.label,
            reversed: order.reverse,
            spoken: "Sort: \(sort.label), \(sort.way(order.reverse))",
            onSort: onSort
        )
        chips
        if model.hidden + watchedHere > 0 {
            SearchHiddenWatchedBanner(count: model.hidden + watchedHere) { model.change { $0.hideWatched = false } }
        }
    }

    private var chips: some View {
        let on: [SearchGridChip] = model.chips
        return SearchChoiceChips(
            chips: on.map { (id: $0.id, label: $0.label) },
            onRemove: { id in
                if let chip = on.first(where: { $0.id == id }) { model.choose(chip.without) }
            },
            onClear: { model.clear() }
        )
    }
}

// MARK: - The titles

/** When a grid goes on to its next page */
enum SearchGridPaging {
    /** One of the last two rows is on screen */
    static func atEnd(_ keys: [String], seen: Set<String>, columns: Int) -> Bool {
        keys.suffix(columns * 2).contains { seen.contains($0) }
    }
}

struct SearchGridResults: View {
    /** The titles on screen. Not state: it changes with every row that scrolls by, and nothing is drawn from it */
    @MainActor private final class Seen { var keys: Set<String> = [] }

    @Environment(\.veraWidth) private var screen
    var model: SearchGridModel
    var titles: [Title]
    /** Hidden since the list came in, because they're watched now */
    var watchedHere = 0
    @State private var seen = Seen()

    private var mixed: Bool { model.grid.type == "all" }
    private var today: String { SearchGridDay.today() }
    private var loadMoreKey: String {
        "\(model.state?.loading ?? false)|\(model.state?.more ?? false)|\(titles.count)|\(model.state?.error ?? "")"
    }

    var body: some View {
        Group {
            if !titles.isEmpty { posters }
            if let state = model.state {
                after(state)
            } else if model.failed {
                ReachFailure(title: "Couldn't load titles", text: "This list didn't come in. Check your connection, then try again.") { model.retry() }
            } else {
                Loading(text: "Loading titles…")
            }
        }
        // (a page that came while the end was already on screen: no title appears then to ask for the next)
        .onChange(of: loadMoreKey) {
            if SearchGridPaging.atEnd(titles.map(\.gridKey), seen: seen.keys, columns: VeraSize.columns(screen)) { model.more() }
        }
    }

    private var posters: some View {
        let columns: Int = VeraSize.columns(screen)
        let near: Set<String> = Set(titles.suffix(columns * 2).map(\.gridKey))
        let day: String = today
        return LazyVGrid(
            columns: Array(repeating: GridItem(.flexible(), spacing: VeraSpace.posterGap, alignment: .top), count: columns),
            spacing: VeraSpace.gridRowGap
        ) {
            ForEach(titles, id: \.gridKey) { title in
                let key = title.gridKey
                cell(title, day)
                    .onAppear {
                        seen.keys.insert(key)
                        if near.contains(key) { model.more() }
                    }
                    .onDisappear { seen.keys.remove(key) }
            }
        }
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.top, VeraSpace.xs)
    }

    private func cell(_ title: Title, _ day: String) -> some View {
        SearchPosterCell(
            title: title,
            line: title.year,
            badge: mixed && title.type != "movie" ? "SERIES" : nil,
            out: SearchGridDay.ahead(model.state?.released[title.gridKey], of: day)
        )
    }

    @ViewBuilder
    private func after(_ state: BrowseState) -> some View {
        if state.loading {
            Loading(text: titles.isEmpty ? "Loading titles…" : nil)
        } else if let error = state.error {
            if titles.isEmpty {
                ReachFailure(title: "Couldn't load titles", text: error) { model.retry() }
            } else {
                stopped(error)
            }
        } else if titles.isEmpty {
            // (a whole page hidden or watched just now: on to the next one)
            if state.more { Loading().task(id: "\(state.titles.count)|\(state.loading)") { model.more() } } else { nothing }
        } else if state.more {
            VeraButton(label: "Load more", kind: .secondary) { model.more() }
                .frame(maxWidth: .infinity)
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.top, VeraSpace.lg)
        }
    }

    /** The next page didn't come: the titles there already stay */
    private func stopped(_ error: String) -> some View {
        VStack(spacing: VeraSpace.md) {
            Text(error).veraFont(.small).foregroundStyle(Dx.muted).multilineTextAlignment(.center)
            VeraButton(label: "Try again", icon: "arrow.clockwise") { model.retry() }
        }
        .frame(maxWidth: .infinity)
        .padding(VeraSpace.gutter)
    }

    @ViewBuilder
    private var nothing: some View {
        if model.grid.choiceCount > 0 {
            EmptyState(
                symbol: "line.3.horizontal.decrease.circle",
                title: model.grid.missingGenre(model.genres) ?? "Nothing matches all of these",
                text: "Take a filter off to see more titles."
            ) {
                VeraButton(label: "Clear filters", kind: .primary) { model.clear() }
            }
        } else if model.hidden + watchedHere > 0 {
            EmptyState(symbol: "eye.slash", title: "You've watched all of these", text: "Show them again, or pick another list.") {
                VeraButton(label: "Show watched", kind: .primary) { model.change { $0.hideWatched = false } }
            }
        } else {
            EmptyState(symbol: "square.grid.2x2", title: "Nothing here yet", text: "Try another type, or check back later.")
        }
    }
}

/** Days as the catalogs write them, "2027-03-14": the later one is also the greater text */
enum SearchGridDay {
    static func today(_ now: Date = Date()) -> String {
        let day: DateComponents = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day], from: now)
        return String(format: "%04d-%02d-%02d", day.year ?? 0, day.month ?? 0, day.day ?? 0)
    }

    /** [released]'s day when it's still ahead of [today] */
    static func ahead(_ released: String?, of today: String) -> String? {
        guard let released, released.wholeDay else { return nil }
        let day: String = String(released.prefix(10))
        return day > today ? day : nil
    }
}

private extension String {
    /** It starts with a day: four digits, two, two */
    var wholeDay: Bool {
        let parts = prefix(10).split(separator: "-", omittingEmptySubsequences: false)
        return parts.map(\.count) == [4, 2, 2] && parts.allSatisfy { $0.allSatisfy(\.isNumber) }
    }
}
