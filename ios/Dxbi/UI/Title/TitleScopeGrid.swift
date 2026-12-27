import SwiftUI

/**
 * Everything of one person or one company: a card that says who that is, then their titles in Browse's own grid (lane 3's parts),
 * with its types, filters and order, as Search's scoped grid on Android. [start] makes the list; [card] is the top.
 */
struct TitleScopeGrid<Card: View>: View {
    @Environment(Stremio.self) private var stremio
    var name: String
    var start: () async -> BrowseGrid?
    @ViewBuilder var card: Card

    @State private var model = SearchGridModel()
    @State private var sheet: SearchSheetTab?
    /** What the list on screen was started for ([openKey]): another viewer never sees the one before's */
    @State private var opened: String?
    @State private var failed = false
    @State private var asks = 0
    @State private var cardHeight: CGFloat = 0
    /** The card has gone under the bar, and the filters soon after it: the bar has them */
    @State private var cardGone = false

    private var openKey: String { "\(asks)|" + (stremio.veraCacheViewer ?? "") }

    var body: some View {
        let edge: CGFloat = max(cardHeight, 56)
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                card
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.top, VeraSpace.md)
                    .padding(.bottom, VeraSpace.sm)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { cardHeight = $0 }
                list
            }
            .padding(.bottom, VeraSpace.section)
        }
        .screenBackground()
        .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y + $0.contentInsets.top > edge } action: { _, gone in
            cardGone = gone
        }
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if cardGone, opened == openKey {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Filter and sort", systemImage: "line.3.horizontal.decrease") { sheet = .filter }
                }
            }
        }
        .sheet(item: $sheet) { tab in SearchGridSheet(model: model, tab: tab) }
        .task(id: openKey) { await open(openKey) }
        // (a title that opens from here has its poster and facts at once)
        .onChange(of: model.state?.titles.map(\.gridKey)) { stremio.titleLane.see(model.state?.titles ?? []) }
    }

    /** Back from a title it's the same list, with the same choices and the same place */
    private func open(_ key: String) async {
        guard opened != key else { return }
        failed = false
        let grid = await start()
        guard !Task.isCancelled else { return }
        guard let grid else {
            failed = true
            return
        }
        model.open(SearchLane.GridTarget(title: name, line: "", dot: nil, grid: grid), key: key)
        opened = key
    }

    @ViewBuilder
    private var list: some View {
        if failed {
            ReachFailure(title: "Couldn't load these titles", text: "Check your connection, then try again.", retry: { asks += 1 })
        } else if opened == openKey {
            types
            SearchGridLines(model: model, watchedHere: watchedHere) { sheet = .sort }
            SearchGridResults(model: model, titles: titles, watchedHere: watchedHere)
        } else {
            Loading(text: "Loading titles…")
        }
    }

    private var types: some View {
        HStack(spacing: 0) {
            SearchTypeTabs(types: SearchGridWords.tabs(model.state?.types ?? []), chosen: model.grid.type) { model.choose(type: $0) }
                .frame(maxWidth: .infinity, alignment: .leading)
            SearchFilterButton(count: model.grid.choiceCount) { sheet = .filter }
                .padding(.trailing, VeraSpace.sm)
        }
    }

    /** Without what was hidden or watched a moment ago, and what the viewer's 18+ choice keeps out: read on every draw */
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
        let hidden: Set<String> = stremio.titleLane.hidden
        let kept: [Title] = HomeTitleFilter.filter(
            model.state?.titles ?? [],
            rules: home.rules,
            gone: home.gone,
            adultMarkedIds: home.adultMarkedIds,
            kids: stremio.kidsNow
        )
        return kept.filter { !hidden.contains($0.id) }.map { home.effectiveTitle($0) }
    }
}

/** Who a grid is about: a picture, the name, a line or two, and their story, which a tap opens and folds */
struct TitleScopeCard<Lead: View>: View {
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var name: String
    var lines: [String]
    var story: String?
    @ViewBuilder var lead: Lead

    @State private var open = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: VeraRadius.control)
        let head = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: VeraSpace.md)) : AnyLayout(HStackLayout(spacing: VeraSpace.md))
        VStack(alignment: .leading, spacing: VeraSpace.md) {
            head {
                lead
                VStack(alignment: .leading, spacing: VeraSpace.hair) {
                    Text(name).veraFont(.header).foregroundStyle(Dx.text).accessibilityAddTraits(.isHeader)
                    ForEach(lines, id: \.self) { Text($0).veraFont(.meta).foregroundStyle(Dx.secondary) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if let story, !story.isEmpty {
                Button {
                    withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui))) { open.toggle() }
                } label: {
                    Text(story)
                        .veraFont(.small)
                        .foregroundStyle(Dx.secondary)
                        .lineLimit(open ? nil : 4)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityHint(open ? "Shows less" : "Shows all of it")
            }
        }
        .padding(VeraSpace.lg)
        .background(Dx.surface, in: shape)
        .overlay(shape.strokeBorder(Dx.border))
    }
}
