import SwiftUI

// What typed results, Browse's grids and Search's first screen have in common: the type tabs, the filter button, the line with the
// count and the order, the choices as chips, and a poster with its name under it.

/** All / Films / Series, with a line under the chosen one */
struct SearchTypeTabs: View {
    var types: [(id: String, label: String)] = SearchGridWords.types
    var chosen: String
    var onChoose: (String) -> Void

    var body: some View {
        ScrollView(.horizontal) {
            // (each tab has its own room at both sides, so the first word stands on the margin, as on Android)
            HStack(spacing: 0) {
                ForEach(types, id: \.id) { type in tab(type.id, type.label) }
            }
            .padding(.leading, VeraSpace.gutter - VeraSpace.md)
            .padding(.trailing, VeraSpace.sm)
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .padding(.top, VeraSpace.xs)
    }

    private func tab(_ id: String, _ label: String) -> some View {
        let on: Bool = id == chosen
        return Button {
            VeraHaptics.tick()
            onChoose(id)
        } label: {
            VStack(spacing: VeraSpace.xs) {
                Text(label)
                    .veraFont(.control)
                    .foregroundStyle(on ? Dx.ivory : Dx.muted)
                    .lineLimit(1)
                Capsule()
                    .fill(on ? Dx.accent : Color.clear)
                    .frame(height: VeraSize.progress)
            }
            .fixedSize()
            .padding(.horizontal, VeraSpace.md)
            .frame(minWidth: VeraSize.touch, minHeight: VeraSize.touch)
            .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle(scale: 0.96))
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/** Opens the filters. How many are on stands at its corner */
struct SearchFilterButton: View {
    var count: Int
    var action: () -> Void

    var body: some View {
        Button {
            VeraHaptics.tick()
            action()
        } label: {
            Image(systemName: "line.3.horizontal.decrease")
                .font(.system(size: VeraSize.icon, weight: .medium))
                .foregroundStyle(Dx.text)
                .frame(width: VeraSize.touch, height: VeraSize.touch)
                .overlay(alignment: .topTrailing) { if count > 0 { number } }
                .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle(scale: 0.94))
        .accessibilityLabel(count > 0 ? "Filter and sort, \(count) on" : "Filter and sort")
    }

    private var number: some View {
        Text("\(count)")
            .veraFont(.micro)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .lineLimit(1)
            .foregroundStyle(Dx.onAccent)
            .frame(minWidth: 18, minHeight: 18)
            .background(Dx.accent, in: .circle)
            .offset(x: -2, y: 2)
    }
}

/** "About 1,200 titles", and the order at the other end, which opens Sort */
struct SearchCountLine: View {
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var count: String
    var sort: String
    /** The order's arrow, turned when it's the other way round; nil: an order without one */
    var reversed: Bool?
    var spoken: String
    var onSort: () -> Void

    var body: some View {
        let line = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: VeraSpace.xs))
            : AnyLayout(HStackLayout(spacing: VeraSpace.sm))
        line {
            Text(count)
                .veraFont(.meta)
                .foregroundStyle(Dx.muted)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                VeraHaptics.tick()
                onSort()
            } label: {
                order
            }
            .buttonStyle(VeraPressStyle(scale: 0.96))
            .accessibilityLabel(spoken)
        }
        .padding(.horizontal, VeraSpace.gutter)
    }

    private var order: some View {
        HStack(spacing: VeraSpace.xs) {
            Text(sort).veraFont(.meta)
            Image(systemName: reversed == nil ? "chevron.down" : "arrow.down")
                .font(.system(size: 11, weight: .semibold))
                .rotationEffect(.degrees(reversed == true ? 180 : 0))
                .animation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui)), value: reversed)
                .accessibilityHidden(true)
        }
        .foregroundStyle(Dx.muted)
        .frame(minHeight: VeraSize.touch)
        .contentShape(.rect)
    }
}

/** The viewer's own choices, each taken off with a tap. Clear all comes with the second */
struct SearchChoiceChips: View {
    /** `id` tells two of them apart, `label` is what they say */
    var chips: [(id: String, label: String)]
    var onRemove: (String) -> Void
    var onClear: () -> Void

    var body: some View {
        if !chips.isEmpty {
            ChipRow {
                ForEach(chips, id: \.id) { chip in
                    Chip(text: chip.label, tail: .clear) { onRemove(chip.id) }
                        .accessibilityLabel("Remove \(chip.label)")
                }
                if chips.count >= 2 { clear }
            }
            .padding(.bottom, VeraSpace.xs)
        }
    }

    private var clear: some View {
        Button {
            VeraHaptics.tick()
            onClear()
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

/** "12 you've watched are hidden · Show" */
struct SearchHiddenWatchedBanner: View {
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
                    .accessibilityHidden(true)
                Text("\(count.formatted()) you've watched \(count == 1 ? "is" : "are") hidden · Show")
                    .veraFont(.meta)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .foregroundStyle(Dx.quiet)
            .padding(.horizontal, VeraSpace.gutter)
            .frame(minHeight: VeraSize.touch)
            .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle(scale: 0.98))
    }
}

/** A poster in Search's grids, with its name and a line under it */
struct SearchPosterCell: View {
    @Environment(\.dynamicTypeSize) private var textSize
    var title: Title
    /** "2024", "Season 7 · 2024" */
    var line: String?
    /** SERIES or ANIME, where films and series are mixed */
    var badge: String?
    /** The day it comes out, when that is still ahead */
    var out: String?
    /** The episode to open at on a merged season card (`FoundTitle.openVideoId`) */
    var openVideoId: String?
    var onOpen: () -> Void = {}

    private var targetVideoId: String? { openVideoId.flatMap { $0.isEmpty ? nil : $0 } }

    private var targetRef: TitleRef {
        TitleRef(type: title.type, id: title.id, name: title.name, videoId: targetVideoId)
    }

    private var spoken: String {
        [title.name, line, badge?.capitalized, out.map { "Out \($0)" }, title.watched ? "Watched" : nil]
            .compactMap { $0 }
            .joined(separator: ", ")
    }

    var body: some View {
        NavigationLink(value: Route.title(targetRef)) {
            VStack(alignment: .leading, spacing: VeraSpace.xs) {
                poster
                words
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .buttonStyle(VeraPressStyle())
        .simultaneousGesture(TapGesture().onEnded { onOpen() })
        .accessibilityLabel(spoken)
        .homeTitleMenu(title, videoId: targetVideoId, canMarkWatched: targetVideoId == nil)
    }

    private var poster: some View {
        PosterCard(title: title, fills: true, showLabels: false)
            .overlay(alignment: .topLeading) {
                if let badge { mark(badge, words: Dx.ivory, back: Dx.ground.opacity(0.75)) }
            }
            .overlay(alignment: .bottomLeading) {
                if let out { mark(out, words: Dx.ink, back: Dx.ivory) }
            }
            .zoomSource(title.id)
    }

    private func mark(_ text: String, words: Color, back: Color) -> some View {
        Text(text)
            .veraFont(.micro)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .lineLimit(1)
            .foregroundStyle(words)
            .padding(.horizontal, VeraSpace.xs + VeraSpace.hair)
            .padding(.vertical, VeraSpace.hair)
            .background(back, in: RoundedRectangle(cornerRadius: VeraRadius.micro))
            .padding(VeraSpace.xs)
            .accessibilityHidden(true)
    }

    @ViewBuilder
    private var words: some View {
        Text(title.name)
            .veraFont(.label)
            .foregroundStyle(Dx.text)
            .dynamicTypeSize(...DynamicTypeSize.accessibility2)
            .lineLimit(1)
            .minimumScaleFactor(textSize.isAccessibilitySize ? 0.72 : 1)
        if let line {
            Text(line)
                .veraFont(.meta)
                .foregroundStyle(Dx.muted)
                .dynamicTypeSize(...DynamicTypeSize.accessibility2)
                .lineLimit(1)
                .minimumScaleFactor(textSize.isAccessibilitySize ? 0.78 : 1)
        }
    }
}
