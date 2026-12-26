import SwiftUI

/**
 * Everything of one person or one company: a card that says who that is, then their titles in a grid, by type and in the order
 * picked (Search's scoped grid on Android). [start] makes the list; [card] is the top.
 */
struct TitleScopeGrid<Card: View>: View {
    @Environment(Stremio.self) private var stremio
    var name: String
    var start: () async -> BrowseGrid?
    @ViewBuilder var card: Card

    @State private var state: BrowseState?
    @State private var session: BrowseSession?
    @State private var failed = false
    @State private var asks = 0

    private static func order(_ sort: String) -> String {
        switch sort {
        case "popular": "Popular"
        case "votes": "Most rated"
        case "newest": "Newest"
        case "rated": "Highest rated"
        case "az": "A–Z"
        default: "Order"
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: VeraSpace.lg) {
                card.padding(.horizontal, VeraSpace.gutter)
                if let state { choices(state) }
                list
            }
            .padding(.vertical, VeraSpace.md)
        }
        .screenBackground()
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
        .task(id: asks) {
            failed = false
            // (back from a title: the same list with the same choices, which it still has)
            var grid = state?.grid
            if grid == nil { grid = await start() }
            guard !Task.isCancelled else { return }
            guard let grid else {
                failed = true
                return
            }
            let session = VeraShared.shared.browse(grid)
            self.session = session
            for await next in session.states {
                if Task.isCancelled { return }
                stremio.titleLane.see(next.titles)
                state = next
            }
            if !Task.isCancelled, state == nil { failed = true }
        }
    }

    private func choices(_ state: BrowseState) -> some View {
        VStack(alignment: .leading, spacing: VeraSpace.sm) {
            if state.types.count > 1 {
                Picker("Type", selection: Binding(get: { state.grid.type }, set: { session?.type($0) })) {
                    ForEach(state.types, id: \.self) { type in
                        Text(type == "movie" ? "Films" : type == "series" ? "Series" : "All").tag(type)
                    }
                }
                .pickerStyle(.segmented)
            }
            HStack {
                Text(state.count ?? " ").veraFont(.meta).foregroundStyle(Dx.muted)
                Spacer(minLength: VeraSpace.md)
                Menu {
                    Picker("Order", selection: Binding(get: { state.grid.sort }, set: { change(\.sort, $0) })) {
                        ForEach(["popular", "rated", "newest", "az"], id: \.self) { Text(Self.order($0)).tag($0) }
                    }
                    Toggle("Hide watched", isOn: Binding(get: { state.grid.hideWatched }, set: { change(\.hideWatched, $0) }))
                } label: {
                    HStack(spacing: VeraSpace.xs) {
                        Text(Self.order(state.grid.sort)).veraFont(.label)
                        Image(systemName: "chevron.down").font(.system(size: 11, weight: .semibold))
                    }
                    .foregroundStyle(Dx.text)
                    .frame(minHeight: VeraSize.touch)
                    .contentShape(.rect)
                }
                .accessibilityLabel("Order and filter")
            }
        }
        .padding(.horizontal, VeraSpace.gutter)
    }

    private func change<Value>(_ choice: WritableKeyPath<BrowseGrid, Value>, _ value: Value) {
        guard var grid = state?.grid else { return }
        grid[keyPath: choice] = value
        session?.show(grid)
    }

    @ViewBuilder
    private var list: some View {
        if failed {
            ReachFailure(title: "Couldn't load these titles", text: "Check your connection, then try again.", retry: { asks += 1 })
        } else if let state {
            let titles = state.titles.filter { !stremio.titleLane.hidden.contains($0.id) }
            if !titles.isEmpty {
                PosterGrid(items: titles) { if state.more && !state.loading { session?.more() } }
            }
            if let error = state.error {
                VStack(spacing: VeraSpace.md) {
                    Text(error).veraFont(.small).foregroundStyle(Dx.muted).multilineTextAlignment(.center)
                    VeraButton(label: "Try again", icon: "arrow.clockwise") { session?.retry() }
                }
                .frame(maxWidth: .infinity)
                .padding(VeraSpace.gutter)
            } else if state.loading {
                Loading()
            } else if titles.isEmpty {
                EmptyState(
                    symbol: "film.stack", title: "Nothing here",
                    text: state.hidden > 0 ? "You've watched all of these. Turn off Hide watched to see them." : "No titles were found for \(name)."
                )
            }
        } else {
            Loading()
        }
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
