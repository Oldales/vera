import SwiftUI

/**
 * A row's title, 44 pt tall: the words and their chevron open all of it ([see]), and what else the row can do is behind
 * the ⋮ at the right edge ([more], a menu's lines).
 */
struct RowHeader<More: View>: View {
    @Environment(\.dynamicTypeSize) private var textSize
    var title: String
    var see: Route?
    @ViewBuilder var more: More

    var body: some View {
        HStack(spacing: 0) {
            if let see {
                NavigationLink(value: see) { words(chevron: true) }.buttonStyle(VeraPressStyle(scale: 0.98)).accessibilityHint("See all")
            } else {
                words(chevron: false)
            }
            Spacer(minLength: 0)
            if More.self != EmptyView.self {
                Menu { more } label: {
                    // (the dots end on the margin, inside a full-size place to tap)
                    Image(systemName: "ellipsis")
                        .rotationEffect(.degrees(90))
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(Dx.muted)
                        .frame(width: VeraSize.touch, height: VeraSize.touch)
                        .contentShape(.rect)
                }
                .accessibilityLabel("Options for \(title)")
                .padding(.trailing, -VeraSpace.gutter)
            }
        }
        .padding(.horizontal, VeraSpace.gutter)
    }

    private func words(chevron: Bool) -> some View {
        HStack(spacing: VeraSpace.xs) {
            Text(title)
                .veraFont(.header)
                .foregroundStyle(Dx.text)
                .lineLimit(textSize.isAccessibilitySize ? 2 : 1)
                .multilineTextAlignment(.leading)
                .accessibilityAddTraits(.isHeader)
            if chevron { Image(systemName: "chevron.right").font(.system(size: 13, weight: .semibold)).foregroundStyle(Dx.muted).accessibilityHidden(true) }
        }
        .frame(minHeight: VeraSize.touch)
        .contentShape(.rect)
    }
}

extension RowHeader where More == EmptyView {
    init(title: String, see: Route? = nil) { self.init(title: title, see: see) { EmptyView() } }
}

/** A titled row of cards that scrolls sideways, stopping at each */
struct Shelf<Content: View, More: View>: View {
    var title: String
    var see: Route?
    var gap: CGFloat = VeraSpace.posterGap
    @ViewBuilder var content: Content
    @ViewBuilder var more: More

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            RowHeader(title: title, see: see) { more }
            ScrollView(.horizontal) {
                LazyHStack(alignment: .top, spacing: gap) { content }.scrollTargetLayout()
            }
            .contentMargins(.horizontal, VeraSpace.gutter, for: .scrollContent)
            .scrollTargetBehavior(.viewAligned)
            .scrollIndicators(.hidden)
        }
    }
}

extension Shelf where More == EmptyView {
    init(title: String, see: Route? = nil, gap: CGFloat = VeraSpace.posterGap, @ViewBuilder content: () -> Content) {
        self.init(title: title, see: see, gap: gap, content: content) { EmptyView() }
    }
}

/** A row that's still on its way: its title, and posters' places */
struct ShelfPlaceholder: View {
    @Environment(\.veraWidth) private var screen
    var title: String
    var body: some View {
        let count = max(VeraSize.columns(screen) + 1, 4)
        Shelf(title: title) { ForEach(0..<count, id: \.self) { _ in PosterPlaceholder() } }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(title), loading")
    }
}

/** One item with a collision-free identity for `ForEach` (mirrors Android's `veraUniqueKeys` in `VeraLazyKeys.kt`) */
struct VeraKeyed<Item>: Identifiable {
    let id: String
    let item: Item
}

/**
 * Collision-free keys for `items` from `baseKey`: the first item with a non-empty base key keeps it verbatim
 * (preserving scroll and animation identity), while blank keys or duplicates receive a deterministic `#n` suffix.
 */
func veraUniqueKeys<Item>(_ items: [Item], key baseKey: (Item) -> String) -> [VeraKeyed<Item>] {
    guard !items.isEmpty else { return [] }
    var used = Set<String>(minimumCapacity: items.count * 2)
    var counts = Dictionary<String, Int>(minimumCapacity: items.count)
    var out: [VeraKeyed<Item>] = []
    out.reserveCapacity(items.count)
    for (i, item) in items.enumerated() {
        let raw = baseKey(item)
        if !raw.isEmpty, used.insert(raw).inserted {
            counts[raw] = 1
            out.append(VeraKeyed(id: raw, item: item))
        } else {
            var n = counts[raw] ?? (raw.isEmpty ? i : 1)
            var candidate = "\(raw)\u{0}#\(n)"
            while !used.insert(candidate).inserted {
                n += 1
                candidate = "\(raw)\u{0}#\(n)"
            }
            counts[raw] = n + 1
            out.append(VeraKeyed(id: candidate, item: item))
        }
    }
    return out
}

/** Collision-free keys for `[Title]`: keys on `type:id` so movies and series sharing an id never collide, nor duplicates. */
func veraUniqueTitles(_ items: [Title]) -> [VeraKeyed<Title>] {
    veraUniqueKeys(items) { "\($0.type):\($0.id)" }
}

/** Posters in a grid: as many across as Vera has on every phone, tablet and window this wide */
struct PosterGrid: View {
    @Environment(\.veraWidth) private var screen
    var items: [Title]
    var onEnd: (() -> Void)?

    var body: some View {
        let keyed = veraUniqueTitles(items)
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: VeraSpace.posterGap), count: VeraSize.columns(screen)), spacing: VeraSpace.gridRowGap) {
            ForEach(keyed) { entry in
                let title = entry.item
                NavigationLink(value: Route.title(title.ref)) {
                    PosterCard(title: title, fills: true).zoomSource(title.id)
                }
                .buttonStyle(VeraPressStyle())
                .titleMenu(title)
                .onAppear { if entry.id == keyed.last?.id { onEnd?() } }
            }
        }
        .padding(.horizontal, VeraSpace.gutter)
    }
}

/** A group of a VeraList under a small title */
struct VeraSection<Content: View>: View {
    var title: String
    @ViewBuilder var content: Content

    init(_ title: String, @ViewBuilder content: () -> Content) {
        self.title = title
        self.content = content()
    }

    var body: some View {
        Section { content } header: { SectionTitle(title) }
    }
}

struct SectionTitle: View {
    var text: String
    init(_ text: String) { self.text = text }
    var body: some View { Text(text).veraFont(.label).foregroundStyle(Dx.muted).textCase(nil) }
}

/** What stands under a group: a line about it */
struct SectionNote: View {
    var text: String
    init(_ text: String) { self.text = text }
    var body: some View { Text(text).veraFont(.meta).foregroundStyle(Dx.muted) }
}

/**
 * A page of settings or lines: Apple's own grouped list on Vera's ground and surfaces. Everything a List takes goes in it
 */
struct VeraList<Content: View>: View {
    @Environment(\.inSheet) private var inSheet
    @Environment(\.veraSheetMeasure) private var measureSheet
    @ViewBuilder var content: Content
    var body: some View {
        List {
            Group { content }
                .listRowBackground(inSheet ? Dx.raised : Dx.surface)
                .listRowSeparatorTint(Dx.hairline)
        }
        .scrollContentBackground(.hidden)
        .background((inSheet ? Dx.surface : Dx.ground).ignoresSafeArea())
        .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height } action: { _, height in
            if inSheet, height > 0 { measureSheet?(height) }
        }
    }
}
