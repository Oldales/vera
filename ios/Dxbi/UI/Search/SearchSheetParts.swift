import SwiftUI

// The Filter & Sort sheet's parts: typed results' sheet and a Browse grid's are made of the same ones, so they look the same.

/** Which tab of the Filter & Sort sheet is on */
enum SearchSheetTab: String, CaseIterable, Identifiable {
    case filter, sort

    var id: String { rawValue }

    var label: String {
        switch self {
        case .filter: "Filter"
        case .sort: "Sort"
        }
    }
}

/** The sheet around Filter and Sort. Filter has a foot under it, Sort doesn't */
struct SearchChoicesSheet<Filter: View, Sort: View, Foot: View>: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var textSize
    @State var tab: SearchSheetTab
    @ViewBuilder var filter: Filter
    @ViewBuilder var sort: Sort
    @ViewBuilder var foot: Foot

    @State private var height: CGFloat?

    private var fitted: CGFloat? { height.map { $0 + VeraSize.touch + (tab == .filter ? 56 : 0) } }

    var body: some View {
        VeraSheet(
            title: "Filter & Sort",
            detents: textSize.isAccessibilitySize ? [.large] : [.fraction(0.64), .large],
            contentHeight: fitted
        ) {
            VStack(spacing: 0) {
                tabs
                Divider().overlay(Dx.hairline)
                if tab == .filter {
                    SearchSheetScroll(height: $height) { filter }
                    foot
                } else {
                    SearchSheetScroll(height: $height) { sort }
                }
            }
        }
    }

    private var tabs: some View {
        HStack(spacing: 0) {
            ForEach(SearchSheetTab.allCases) { item in button(item) }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func button(_ item: SearchSheetTab) -> some View {
        let on: Bool = tab == item
        return Button {
            VeraHaptics.tick()
            withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui))) { tab = item }
        } label: {
            VStack(spacing: 0) {
                Text(item.label)
                    .veraFont(.control)
                    .foregroundStyle(on ? Dx.ivory : Dx.muted)
                    .frame(maxWidth: .infinity, minHeight: VeraSize.touch)
                Capsule()
                    .fill(on ? Dx.accent : Color.clear)
                    .frame(width: 44, height: VeraSize.progress)
            }
            .frame(maxWidth: .infinity)
            .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle(scale: 0.96))
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/** What scrolls in the sheet, and how tall it is: an iPad's sheet is as high as that */
struct SearchSheetScroll<Content: View>: View {
    @Binding var height: CGFloat?
    @ViewBuilder var content: Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) { content }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.bottom, VeraSpace.md)
        }
        .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height } action: { _, now in
            guard now > 0 else { return }
            let rounded: CGFloat = ceil(now)
            if abs(rounded - (height ?? 0)) >= 2 { height = rounded }
        }
    }
}

/** A choice with a small title over it and, at the end, what it is now */
struct SearchSheetGroup<Content: View>: View {
    var label: String
    var value: String?
    /** Without the line over it */
    var first = false
    @ViewBuilder var content: Content

    var body: some View {
        if !first { Divider().overlay(Dx.hairline) }
        VStack(alignment: .leading, spacing: VeraSpace.sm) {
            HStack {
                Text(label).veraFont(.meta).foregroundStyle(Dx.muted)
                Spacer(minLength: VeraSpace.sm)
                if let value { Text(value).veraFont(.meta).foregroundStyle(Dx.text) }
            }
            content
        }
        .padding(.top, VeraSpace.sm)
        .padding(.bottom, VeraSpace.md)
    }
}

/** Decades: one slider with two ends, ten years a step */
struct SearchDecadesGroup: View {
    var decades: Set<Int>
    var first = false
    var onChange: (Set<Int>) -> Void

    var body: some View {
        let range: (lo: Int, hi: Int) = SearchDecades.range(of: decades)
        SearchSheetGroup(label: "Decades", value: SearchDecades.sliderLabel(lo: range.lo, hi: range.hi), first: first) {
            SearchDecadeRangeSlider(lo: range.lo, hi: range.hi) { lo, hi in onChange(SearchDecades.set(from: lo, to: hi)) }
        }
    }
}

struct SearchSheetSwitch: View {
    var label: String
    var line: String
    var on: Bool
    var onSet: (Bool) -> Void

    private var value: Binding<Bool> {
        Binding(get: { on }, set: { next in
            VeraHaptics.tick()
            onSet(next)
        })
    }

    var body: some View {
        Divider().overlay(Dx.hairline)
        Toggle(isOn: value) {
            VStack(alignment: .leading, spacing: VeraSpace.hair) {
                Text(label).veraFont(.body).foregroundStyle(Dx.text)
                Text(line).veraFont(.meta).foregroundStyle(Dx.muted)
            }
        }
        .tint(Dx.accent)
        .frame(minHeight: 48)
        .padding(.vertical, VeraSpace.xs)
    }
}

/** The line that opens the genres, with those chosen */
struct SearchGenresLine: View {
    var value: String

    var body: some View {
        HStack(spacing: VeraSpace.sm) {
            Text("Genres").veraFont(.body).foregroundStyle(Dx.text)
            Spacer(minLength: VeraSpace.sm)
            Text(value).veraFont(.meta).foregroundStyle(Dx.muted).lineLimit(1)
            Image(systemName: "chevron.right")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Dx.muted)
                .accessibilityHidden(true)
        }
        .frame(minHeight: 48)
        .contentShape(.rect)
    }
}

/** How many titles there are now, and Reset */
struct SearchSheetFoot: View {
    @Environment(\.dynamicTypeSize) private var textSize
    var text: String
    var changed: Bool
    var onReset: () -> Void

    var body: some View {
        let large: Bool = textSize.isAccessibilitySize
        let line = large
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: VeraSpace.xs))
            : AnyLayout(HStackLayout(spacing: VeraSpace.md))
        VStack(spacing: 0) {
            Divider().overlay(Dx.hairline)
            line {
                Text(text)
                    .veraFont(.meta)
                    .foregroundStyle(Dx.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                reset(large ? .leading : .trailing)
            }
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.vertical, VeraSpace.xs)
        }
    }

    private func reset(_ side: Alignment) -> some View {
        Button {
            VeraHaptics.tick()
            onReset()
        } label: {
            Text("Reset")
                .veraFont(.control)
                .foregroundStyle(changed ? Dx.ivory : Dx.quiet)
                .frame(minWidth: VeraSize.touch, minHeight: VeraSize.touch, alignment: side)
                .contentShape(.rect)
        }
        .disabled(!changed)
        .buttonStyle(VeraPressStyle(scale: 0.96))
    }
}

/** An order in the Sort tab */
struct SearchSortRow: View {
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var label: String
    var on: Bool
    /** Tapped again it turns around: an arrow stands in for the check */
    var turns: Bool
    var reversed: Bool
    /** "Highest first" */
    var way: String?
    var action: () -> Void

    var body: some View {
        Button {
            VeraHaptics.tick()
            action()
        } label: {
            HStack(spacing: VeraSpace.lg) {
                mark.frame(width: 22).accessibilityHidden(true)
                words
            }
            .frame(minHeight: 56)
            .padding(.vertical, textSize.isAccessibilitySize ? VeraSpace.xs : 0)
            .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle(scale: 0.98))
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityValue(on ? way ?? "" : "")
        .accessibilityHint(on && turns ? "Tap again to turn around" : "")
    }

    @ViewBuilder
    private var mark: some View {
        if on {
            Image(systemName: turns ? "arrow.down" : "checkmark")
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(Dx.accent)
                .rotationEffect(.degrees(turns && reversed ? 180 : 0))
                .animation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui)), value: reversed)
        } else {
            Color.clear.frame(height: 1)
        }
    }

    private var words: some View {
        let line = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: VeraSpace.hair))
            : AnyLayout(HStackLayout(spacing: VeraSpace.sm))
        return line {
            Text(label)
                .veraFont(on ? .control : .body)
                .foregroundStyle(Dx.text)
                .frame(maxWidth: .infinity, alignment: .leading)
            if on, let way { Text(way).veraFont(.meta).foregroundStyle(Dx.muted) }
        }
    }
}

/** A genre in the list: only it, not it, or either. With [one] it's chosen or not */
struct SearchGenreRow: View {
    @Environment(\.dynamicTypeSize) private var textSize
    var name: String
    var pick: SearchChoices.Pick?
    var one = false
    /** "Only · 3" */
    var note: String?
    var action: () -> Void

    private var spoken: String {
        switch pick {
        case .only: one ? "chosen" : "only"
        case .hidden: "hidden"
        case nil: one ? "" : "either"
        }
    }

    private var noteColor: Color {
        switch pick {
        case .only: Dx.accent
        case .hidden: Dx.muted
        case nil: Dx.quiet
        }
    }

    var body: some View {
        Button {
            VeraHaptics.tick()
            action()
        } label: {
            HStack(spacing: VeraSpace.md) {
                words
                if one { check } else { SearchThreeWayBox(pick: pick) }
            }
            .frame(minHeight: 52)
            .padding(.vertical, textSize.isAccessibilitySize ? VeraSpace.xs : 0)
            .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle(scale: 0.98))
        .accessibilityElement(children: .combine)
        .accessibilityValue(spoken)
        Divider().overlay(Dx.hairline)
    }

    private var words: some View {
        let line = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: VeraSpace.hair))
            : AnyLayout(HStackLayout(spacing: VeraSpace.md))
        return line {
            Text(name)
                .veraFont(pick == .only ? .control : .body)
                .foregroundStyle(pick == .hidden ? Dx.muted : Dx.text)
                .strikethrough(pick == .hidden)
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let note { Text(note).veraFont(.meta).foregroundStyle(noteColor) }
        }
    }

    private var check: some View {
        Image(systemName: "checkmark")
            .font(.system(size: 16, weight: .semibold))
            .foregroundStyle(Dx.accent)
            .opacity(pick == .only ? 1 : 0)
            .accessibilityHidden(true)
    }
}

/** Checked, struck out, or empty */
struct SearchThreeWayBox: View {
    var pick: SearchChoices.Pick?

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: VeraRadius.small)
        ZStack {
            switch pick {
            case .only:
                shape.fill(Dx.accent)
                sign("checkmark", Dx.onAccent)
            case .hidden:
                shape.fill(Dx.raised)
                shape.strokeBorder(Dx.borderStrong)
                sign("minus", Dx.muted)
            case nil:
                shape.strokeBorder(Dx.borderStrong)
            }
        }
        .frame(width: 22, height: 22)
        .accessibilityHidden(true)
    }

    private func sign(_ symbol: String, _ color: Color) -> some View {
        Image(systemName: symbol).font(.system(size: 12, weight: .bold)).foregroundStyle(color)
    }
}
