import SwiftUI

/**
 * Shared Search Home artwork & row primitives: vector 24 × 24 Mood/Genre icons (`VeraShared.icon`),
 * tinted Mood disc, Mood row with hold menu, section heads, and 2-column Genre/Studio pair grids.
 */
struct SearchSvgIcon: View {
    var lane: SearchLane
    var name: String
    var color: Color
    var size: CGFloat
    var small: Bool

    var body: some View {
        Group {
            if let icon = lane.cachedIcon(name: name, small: small) {
                Canvas { context, canvasSize in
                    let scale = min(canvasSize.width, canvasSize.height) / 24
                    context.scaleBy(x: scale, y: scale)
                    let lineWidth = CGFloat(small ? 2.0 : max(icon.stroke, 1.5))
                    let strokeStyle = StrokeStyle(lineWidth: lineWidth, lineCap: .round, lineJoin: .round)
                    for d in icon.fill {
                        context.fill(SearchSvgPath.parse(d), with: .color(color.opacity(0.2)))
                    }
                    for d in icon.line {
                        context.stroke(SearchSvgPath.parse(d), with: .color(color), style: strokeStyle)
                    }
                    for d in icon.solid {
                        context.fill(SearchSvgPath.parse(d), with: .color(color), style: FillStyle(eoFill: true))
                    }
                }
                .frame(width: size, height: size)
            } else {
                Image(systemName: SearchMoodCatalog.sfSymbolFallback(for: name))
                    .font(.system(size: size * 0.85, weight: .medium))
                    .foregroundStyle(color)
                    .frame(width: size, height: size)
            }
        }
        .accessibilityHidden(true)
        .onAppear { lane.ensureIcon(name: name, small: small) }
    }
}

/** 36 × 36 tinted radial circle behind a Mood icon (matches Android's `VeraMoodDisc`) */
struct SearchMoodDisc: View {
    var lane: SearchLane
    var mood: SearchMood
    var iconSize: CGFloat = 18

    var body: some View {
        Circle()
            .fill(
                RadialGradient(
                    colors: [mood.tint.opacity(0.16), mood.backdrop],
                    center: .top,
                    startRadius: 2,
                    endRadius: 36
                )
            )
            .background(mood.backdrop, in: .circle)
            .overlay(Circle().strokeBorder(mood.tint.opacity(0.22), lineWidth: 1))
            .overlay {
                SearchSvgIcon(lane: lane, name: mood.icon, color: mood.tint, size: iconSize, small: iconSize <= 18)
            }
            .frame(width: 36, height: 36)
            .accessibilityHidden(true)
    }
}

/** Section header for Search Home (Bricolage header + optional trailing action link or button) */
struct SearchHomeHead<Trailing: View>: View {
    var title: String
    var first = false
    @ViewBuilder var trailing: Trailing

    var body: some View {
        HStack(spacing: VeraSpace.sm) {
            Text(title)
                .veraFont(.header)
                .foregroundStyle(Dx.ivory)
                .accessibilityAddTraits(.isHeader)
                .frame(maxWidth: .infinity, alignment: .leading)
            trailing
        }
        .frame(minHeight: VeraSize.touch)
        .padding(.top, first ? VeraSpace.sm : VeraSpace.xl)
        .padding(.horizontal, VeraSpace.gutter)
    }
}

extension SearchHomeHead where Trailing == EmptyView {
    init(title: String, first: Bool = false) {
        self.init(title: title, first: first) { EmptyView() }
    }
}

/** One Search Home row with a 36 pt leading slot, title + optional subtitle, trailing badge, and inset hairline */
struct SearchHomeRow<Lead: View, End: View>: View {
    var title: String
    var subtitle: String?
    var rule = true
    var minHeight: CGFloat = 60
    @ViewBuilder var lead: Lead
    @ViewBuilder var end: End

    var body: some View {
        VStack(spacing: 0) {
            if rule {
                Divider()
                    .overlay(Dx.hairline)
                    .padding(.leading, VeraSpace.gutter + 36 + VeraSpace.md + VeraSpace.hair)
                    .padding(.trailing, VeraSpace.gutter)
            }
            HStack(spacing: VeraSpace.md + VeraSpace.hair) {
                lead
                    .frame(width: 36, height: 36)
                VStack(alignment: .leading, spacing: VeraSpace.hair) {
                    Text(title)
                        .veraFont(.card)
                        .foregroundStyle(Dx.text)
                        .lineLimit(1)
                    if let subtitle, !subtitle.isEmpty {
                        Text(subtitle)
                            .veraFont(.meta)
                            .foregroundStyle(Dx.muted)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                end
            }
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.vertical, VeraSpace.sm)
            .frame(minHeight: minHeight)
            .contentShape(.rect)
        }
    }
}

extension SearchHomeRow where End == EmptyView {
    init(title: String, subtitle: String? = nil, rule: Bool = true, minHeight: CGFloat = 60, @ViewBuilder lead: () -> Lead) {
        self.init(title: title, subtitle: subtitle, rule: rule, minHeight: minHeight, lead: lead) { EmptyView() }
    }
}

/** Mood row with tinted icon disc, favorite/pinned indicators, NavigationLink push, and hold menu */
struct SearchMoodRow: View {
    var lane: SearchLane
    var mood: SearchMood
    var rule = true
    var onEdit: () -> Void
    var onFavorite: () -> Void
    var onPinOptions: () -> Void
    var onUnpin: () -> Void
    var onDelete: () -> Void

    private var accessibilityText: String {
        [mood.name, mood.favorite ? "favorite" : nil, mood.pinned ? "on Home" : nil]
            .compactMap { $0 }
            .joined(separator: ", ")
    }

    var body: some View {
        NavigationLink(value: Route.mood(id: mood.id)) {
            SearchHomeRow(title: mood.name, subtitle: mood.displayLine, rule: rule) {
                SearchMoodDisc(lane: lane, mood: mood)
            } end: {
                if mood.favorite || mood.pinned {
                    HStack(spacing: VeraSpace.sm) {
                        if mood.favorite {
                            Image(systemName: "heart.fill")
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(Dx.muted)
                                .accessibilityHidden(true)
                        }
                        if mood.pinned {
                            Image(systemName: "house")
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(Dx.muted)
                                .accessibilityHidden(true)
                        }
                    }
                }
            }
        }
        .buttonStyle(VeraPressStyle(scale: 0.98))
        .accessibilityElement(children: .combine)
        .accessibilityLabel(accessibilityText)
        .contextMenu {
            if mood.custom && lane.rawCustomMood(id: mood.id) != nil {
                Button {
                    onEdit()
                } label: {
                    Label("Edit mood", systemImage: "pencil")
                }
            }
            Button {
                onFavorite()
            } label: {
                Label(
                    mood.favorite ? "Remove from favorites" : "Favorite",
                    systemImage: mood.favorite ? "heart.slash" : "heart"
                )
            }
            if mood.pinned {
                Button {
                    onPinOptions()
                } label: {
                    Label("Home row options", systemImage: "slider.horizontal.3")
                }
                Button {
                    onUnpin()
                } label: {
                    Label("Remove from Home", systemImage: "house.slash")
                }
            } else {
                Button {
                    onPinOptions()
                } label: {
                    Label("Add to Home", systemImage: "house")
                }
            }
            if mood.custom {
                Divider()
                Button(role: .destructive) {
                    onDelete()
                } label: {
                    Label("Delete mood", systemImage: "trash")
                }
            }
        }
    }
}

/** Dashed-circle "+ Create a mood" row */
struct SearchCreateMoodRow: View {
    var rule = true
    var action: () -> Void

    var body: some View {
        Button {
            VeraHaptics.tick()
            action()
        } label: {
            SearchHomeRow(title: "Create a mood", subtitle: "Say what you're in the mood for", rule: rule) {
                Circle()
                    .strokeBorder(Dx.borderStrong, style: StrokeStyle(lineWidth: 1.5, lineCap: .round, dash: [4, 4]))
                    .overlay {
                        Image(systemName: "plus")
                            .font(.system(size: 16, weight: .medium))
                            .foregroundStyle(Dx.secondary)
                    }
                    .accessibilityHidden(true)
            }
        }
        .buttonStyle(VeraPressStyle(scale: 0.98))
        .accessibilityElement(children: .combine)
    }
}

/** Two-column row grid for Genres and Studios (matches Android's `VeraHomePairs`: 52 pt rows, bottom hairlines) */
struct SearchHomePairs<Item: Identifiable, Cell: View>: View {
    @Environment(\.dynamicTypeSize) private var textSize
    var items: [Item]
    @ViewBuilder var cell: (Item) -> Cell

    private var columns: Int { textSize.isAccessibilitySize ? 1 : 2 }

    var body: some View {
        LazyVGrid(
            columns: Array(repeating: GridItem(.flexible(), spacing: VeraSpace.lg), count: columns),
            spacing: 0
        ) {
            ForEach(items) { item in
                VStack(spacing: 0) {
                    cell(item)
                        .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
                    Divider().overlay(Dx.hairline)
                }
            }
        }
        .padding(.horizontal, VeraSpace.gutter)
    }
}
